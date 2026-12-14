// Role-table injection tests: marker dedupe, fail-soft profile failures, the
// one-role versus ladder text, the 1200-byte budget, a throwing store, and the
// index setup registering one context hook whose disposer clears both.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import plugin from "../index.js";
import {
  ROLE_TABLE_MARKER,
  buildRoleTableText,
  injectRoleTable,
} from "../src/inject.js";

const TMP_BASE = existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();

const roots = [];
after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
});

function tempProfiles(build) {
  const root = mkdtempSync(path.join(TMP_BASE, "role-dispatch-inject-test-"));
  roots.push(root);
  const profilesDir = path.join(root, "profiles");
  mkdirSync(profilesDir, { recursive: true });
  if (build) build(profilesDir);
  return { root, profilesDir };
}

function putProfile(profilesDir, name, profile) {
  const dir = path.join(profilesDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify(profile));
}

function soloProfile() {
  return {
    version: 1,
    name: "solo",
    roles: {
      solo: { description: "Does the work end to end.", model: "test/provider#variant" },
    },
    defaultRole: "solo",
  };
}

function teamProfile() {
  return {
    version: 1,
    name: "team",
    roles: {
      builder: { description: "Implements the change.", model: "test/provider#variant" },
      reviewer: { description: "Checks the change.", model: "test/provider#review" },
      planner: { description: "Splits the work.", model: "test/provider#plan" },
    },
    defaultRole: "builder",
    escalation: ["builder", "reviewer", "planner"],
  };
}

function makeHandler({ profilesDir, profile, log, loadProfile }) {
  return injectRoleTable({
    ctx: { location: { directory: "/tmp/role-dispatch-inject-work" } },
    options: { profilesDir, profile },
    log: log || (() => {}),
    loadProfile,
  });
}

test("appends one marked system part", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const handler = makeHandler({ profilesDir, profile: "team" });
  const input = { sessionID: "ses_1", agent: "orchestrator", system: [] };

  await handler(input);
  assert.equal(input.system.length, 1);
  const part = input.system[0];
  assert.equal(part.type, "text");
  assert.equal(part.metadata.source, ROLE_TABLE_MARKER);
  assert.match(part.text, /^Role dispatch: delegate with `delegate` and a role\./);
  assert.match(part.text, /Roles \(profile team\):/);
});

test("a second pass does not duplicate the part", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const handler = makeHandler({ profilesDir, profile: "team" });
  const input = { sessionID: "ses_1", agent: "orchestrator", system: [] };

  await handler(input);
  await handler(input);
  assert.equal(input.system.length, 1);
});

test("creates the system array when the host omits it", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const handler = makeHandler({ profilesDir, profile: "team" });
  const input = { sessionID: "ses_1" };

  await handler(input);
  assert.equal(input.system.length, 1);
});

test("missing profile injects nothing and logs once", async () => {
  const { profilesDir } = tempProfiles();
  const logs = [];
  const handler = makeHandler({
    profilesDir,
    profile: "team",
    log: (message) => logs.push(message),
  });
  const input = { sessionID: "ses_1", system: [] };

  await handler(input);
  await handler(input);
  assert.deepEqual(input.system, []);
  assert.equal(logs.length, 1);
});

test("invalid profile injects nothing", async () => {
  const { profilesDir } = tempProfiles((dir) =>
    putProfile(dir, "team", { version: 1, name: "team", roles: {}, defaultRole: "missing" }),
  );
  const logs = [];
  const handler = makeHandler({
    profilesDir,
    profile: "team",
    log: (message) => logs.push(message),
  });
  const input = { sessionID: "ses_1", system: [] };

  await handler(input);
  assert.deepEqual(input.system, []);
  assert.equal(logs.length, 1);
});

test("one-role text has no ladder and no rung advice", () => {
  const text = buildRoleTableText(soloProfile());
  assert.match(text, /use the default role for every delegation/i);
  assert.equal(/escalat/i.test(text), false);
  assert.equal(/rung/i.test(text), false);
  assert.equal(text.includes("Attempt:"), false);

  const withLadder = buildRoleTableText({ ...soloProfile(), escalation: ["solo"] });
  assert.equal(/escalat/i.test(withLadder), false);
  assert.equal(/rung/i.test(withLadder), false);
});

test("team text carries the ladder and the escalation rule", () => {
  const text = buildRoleTableText(teamProfile());
  assert.match(text, /Roles \(profile team\):/);
  assert.match(text, /escalation: builder -> reviewer -> planner/);
  assert.match(text, /retry exactly one rung up/);
  assert.match(text, /Attempt: escalated from <role> because <reason>/);
  assert.match(text, /prior child session id/);
});

test("text stays within the 1200-byte budget", () => {
  const roles = {};
  for (let index = 0; index < 12; index += 1) {
    roles["role" + index] = {
      description: "x".repeat(72),
      model: "test/provider#variant",
    };
  }
  const text = buildRoleTableText({
    version: 1,
    name: "wide",
    roles,
    defaultRole: "role0",
    escalation: ["role0", "role1"],
  });
  assert.ok(Buffer.byteLength(text, "utf8") <= 1200);
  assert.ok(text.endsWith("..."));
});

test("a throwing store is swallowed and logs once", async () => {
  const logs = [];
  let calls = 0;
  const handler = makeHandler({
    profilesDir: "/tmp/role-dispatch-inject-never-created",
    profile: "team",
    log: (message) => logs.push(message),
    loadProfile: () => {
      calls += 1;
      throw new Error("store exploded");
    },
  });
  const input = { sessionID: "ses_1", system: [] };

  await handler(input);
  await handler(input);
  assert.deepEqual(input.system, []);
  assert.equal(calls, 2);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /store exploded/);
});

test("setup registers one context hook and disposes hook plus tool", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const disposals = { hook: 0, tool: 0 };
  let hookName = "";
  let hookCallback = null;
  const added = [];
  const native = {
    id: "subagent",
    name: "subagent",
    execute: async () => ({ content: "ok" }),
  };
  const editor = {
    list: () => [native],
    get: (id) => added.find((tool) => tool.name === id),
    add: (tool) => {
      added.push(tool);
    },
    update: () => {},
    remove: () => {},
  };
  const ctx = {
    options: { profilesDir, profile: "team" },
    location: { directory: "/tmp/role-dispatch-inject-work" },
    tool: {
      async transform(callback) {
        callback(editor);
        return {
          async dispose() {
            disposals.tool += 1;
          },
        };
      },
    },
    session: {
      async hook(name, callback) {
        hookName = name;
        hookCallback = callback;
        return {
          async dispose() {
            disposals.hook += 1;
          },
        };
      },
    },
  };

  const dispose = await plugin.setup(ctx);
  assert.equal(hookName, "context");
  assert.equal(added.length, 1);

  const input = { sessionID: "ses_1", system: [] };
  await hookCallback(input);
  assert.equal(input.system.length, 1);

  await dispose();
  assert.equal(disposals.hook, 1);
  assert.equal(disposals.tool, 1);
});
