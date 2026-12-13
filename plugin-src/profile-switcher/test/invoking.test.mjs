// profile-switcher: immediate migration of the /profile-invoking session
// (pure decision + injected runtime switch). The helper deliberately takes no
// `running` flag: this is the mid-turn path that the tracked migration skips.
// Run: node --test plugin-src/profile-switcher/test/

import assert from "node:assert/strict";
import test from "node:test";

import { migrateInvokingSession } from "../invoking.ts";

function makeInput(overrides = {}) {
  const switched = [];
  const retries = [];
  const input = {
    sessionID: "ses_1",
    agent: "orchestrator",
    model: "p/old",
    previous: new Map([["orchestrator", "p/old"]]),
    next: new Map([["orchestrator", "p/new"]]),
    switchModel: async (sessionID, model) => {
      switched.push({ sessionID, model });
    },
    ...overrides,
  };
  return { input, switched, retries };
}

test("a running invoking session whose model matches switches immediately", async () => {
  // No `running` flag is consulted: this is exactly the mid-turn case the
  // tracked migration skips, and the switch must still be attempted.
  const { input, switched } = makeInput();
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "switched");
  assert.equal(outcome.target, "p/new");
  assert.deepEqual(switched, [{ sessionID: "ses_1", model: "p/new" }]);
});

test("base-granularity consent admits a variant-carrying session", async () => {
  const { input, switched } = makeInput({ model: "p/old#max" });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "switched");
  assert.deepEqual(switched, [{ sessionID: "ses_1", model: "p/new" }]);
});

test("a manually picked model off the prior target is left alone", async () => {
  const { input, switched } = makeInput({ model: "p/manual" });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "skipped");
  assert.equal(outcome.reason, "off-target");
  assert.deepEqual(switched, []);
});

test("the base-config pin is a second consent source for an explicit switch", async () => {
  const { input, switched } = makeInput({
    model: "p/base",
    previous: new Map(),
    rescueBase: new Map([["orchestrator", "p/base"]]),
  });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "switched");
  assert.deepEqual(switched, [{ sessionID: "ses_1", model: "p/new" }]);
});

test("an empty previous map alone never overrides a session", async () => {
  const { input, switched } = makeInput({ previous: new Map() });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "skipped");
  assert.equal(outcome.reason, "off-target");
  assert.deepEqual(switched, []);
});

test("a session already at the target is not rewritten", async () => {
  const { input, switched } = makeInput({
    model: "p/new",
    previous: new Map([["orchestrator", "p/new"]]),
  });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "skipped");
  assert.equal(outcome.reason, "already-target");
  assert.deepEqual(switched, []);
});

test("a refused mid-turn switch registers one idle retry", async () => {
  const { input, retries } = makeInput({
    switchModel: async () => {
      throw new Error("session is running");
    },
    registerIdleRetry: async (sessionID) => {
      retries.push(sessionID);
    },
  });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "deferred");
  assert.equal(outcome.error, "session is running");
  assert.deepEqual(retries, ["ses_1"]);
});

test("a refusal without a retry hook is reported as failed", async () => {
  const { input } = makeInput({
    switchModel: async () => {
      throw new Error("session is running");
    },
  });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error, "session is running");
});

test("a retry registration failure is reported as failed", async () => {
  const { input } = makeInput({
    switchModel: async () => {
      throw new Error("session is running");
    },
    registerIdleRetry: async () => {
      throw new Error("no idle hook");
    },
  });
  const outcome = await migrateInvokingSession(input);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error, "no idle hook");
});
