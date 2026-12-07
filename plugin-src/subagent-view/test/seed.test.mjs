// subagent-view tests: the first-list child seeder.
//
// Pure unit tests with a fake session-store callback: pagination (both
// response shapes), the local parentID guard, one-time-per-parent behavior
// with in-flight dedupe, and failure retry. seedRows() receives the raw
// records already filtered to the parent; record-to-row mapping is covered
// in tracker.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createChildSeeder } from "../seed.ts";

// A session-store record as SessionInfo carries it: flat, id + parentID.
function rec(id, parentID, extra = {}) {
  return { id, parentID, ...extra };
}

function makeSeeder(handlers = {}) {
  const calls = [];
  const seedCalls = [];
  const seeded = [];
  const logs = [];
  const seeder = createChildSeeder({
    listSessions: async (input) => {
      calls.push(input);
      if (typeof handlers.listSessions === "function") {
        return handlers.listSessions(input, calls.length);
      }
      return { data: [], cursor: {} };
    },
    seedRows: (records) => {
      seedCalls.push(records);
      seeded.push(...records);
    },
    log: (message, level) => {
      logs.push({ message, level: level || "info" });
    },
  });
  return { seeder, calls, seedCalls, seeded, logs };
}

test("two pages merge into one seedRows call", async () => {
  const { seeder, calls, seedCalls, seeded, logs } = makeSeeder({
    listSessions: async (input) =>
      input.cursor === "c2"
        ? { data: [rec("ses_c", "P", { time: { created: 3000 } })], cursor: {} }
        : {
            data: [
              rec("ses_a", "P", { time: { created: 1000 } }),
              rec("ses_b", "P", { time: { created: 2000 } }),
            ],
            cursor: { next: "c2" },
          },
  });

  await seeder.ensure("P");

  assert.deepEqual(calls, [
    { parentID: "P", limit: 100 },
    { parentID: "P", limit: 100, cursor: "c2" },
  ]);
  assert.equal(seedCalls.length, 1);
  assert.deepEqual(
    seeded.map((record) => record.id),
    ["ses_a", "ses_b", "ses_c"]
  );
  assert.ok(
    logs.some((entry) =>
      entry.message.includes("seeded 3 child row(s) for P across 2 page(s)")
    )
  );
});

test("legacy array response is a single final page", async () => {
  const { seeder, calls, seeded } = makeSeeder({
    listSessions: async () => [rec("ses_a", "P")],
  });

  await seeder.ensure("P");

  assert.deepEqual(calls, [{ parentID: "P", limit: 100 }]);
  assert.deepEqual(
    seeded.map((record) => record.id),
    ["ses_a"]
  );
});

test("foreign-parent entries and non-objects are excluded", async () => {
  const { seeder, seeded } = makeSeeder({
    listSessions: async () => [
      rec("ses_p", "P"),
      rec("ses_q", "Q"),
      { id: "ses_no_parent" },
      null,
    ],
  });

  await seeder.ensure("P");

  assert.deepEqual(
    seeded.map((record) => record.id),
    ["ses_p"]
  );
});

test("a failed first scan is retried on the next ensure", async () => {
  let attempt = 0;
  const { seeder, calls, seeded, logs } = makeSeeder({
    listSessions: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("store unavailable");
      return { data: [rec("ses_a", "P")], cursor: {} };
    },
  });

  await seeder.ensure("P");
  assert.equal(calls.length, 1);
  assert.equal(seeded.length, 0);
  assert.ok(
    logs.some((entry) => entry.level === "warn" && entry.message.includes("failed"))
  );

  await seeder.ensure("P");
  assert.equal(calls.length, 2);
  assert.deepEqual(
    seeded.map((record) => record.id),
    ["ses_a"]
  );
});

test("a second ensure makes no additional list call", async () => {
  const { seeder, calls, seeded } = makeSeeder({
    listSessions: async () => ({ data: [rec("ses_a", "P")], cursor: {} }),
  });

  await seeder.ensure("P");
  await seeder.ensure("P");
  await seeder.ensure("P");

  assert.equal(calls.length, 1);
  assert.equal(seeded.length, 1);
});

test("concurrent ensures for one parent share a single scan", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { seeder, calls, seeded } = makeSeeder({
    listSessions: async () => {
      await gate;
      return { data: [rec("ses_a", "P")], cursor: {} };
    },
  });

  const first = seeder.ensure("P");
  const second = seeder.ensure("P");
  release();
  await Promise.all([first, second]);

  assert.equal(calls.length, 1);
  assert.equal(seeded.length, 1);
});

test("a repeated pagination cursor aborts and leaves the parent retryable", async () => {
  let attempt = 0;
  const { seeder, calls, seeded, logs } = makeSeeder({
    listSessions: async () => {
      attempt += 1;
      if (attempt <= 2) return { data: [], cursor: { next: "same" } };
      return { data: [rec("ses_a", "P")], cursor: {} };
    },
  });

  await seeder.ensure("P");
  assert.equal(calls.length, 2);
  assert.equal(seeded.length, 0);
  assert.ok(
    logs.some(
      (entry) =>
        entry.level === "warn" && entry.message.includes("repeated pagination cursor")
    )
  );

  await seeder.ensure("P");
  assert.equal(calls.length, 3);
  assert.deepEqual(
    seeded.map((record) => record.id),
    ["ses_a"]
  );
});

test("a malformed page warns and does not seed", async () => {
  const { seeder, seeded, logs } = makeSeeder({
    listSessions: async () => ({ nope: true }),
  });

  await seeder.ensure("P");

  assert.equal(seeded.length, 0);
  assert.ok(
    logs.some(
      (entry) => entry.level === "warn" && entry.message.includes("no session data")
    )
  );
});

test("an empty parent id does not scan", async () => {
  const { seeder, calls } = makeSeeder();
  await seeder.ensure("");
  await seeder.ensure(undefined);
  assert.equal(calls.length, 0);
});
