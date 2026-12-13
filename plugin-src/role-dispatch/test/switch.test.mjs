// Switch tests: fake agent/session surfaces plus real temp profile dirs.
// Covers refusal with available names, location+global persistence, the agent
// model transform, immediate migration, busy skip with a one-shot idle retry,
// stale versus failed classification, startup application, and disposal.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { Model } from "@opencode/plugin";

import { canonicalDirectory, parseActiveProfile } from "../src/active-profile.js";
import {
  applyActiveProfileToAgent,
  disposeSwitchState,
  switchProfile,
} from "../src/switch.js";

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
  const root = mkdtempSync(path.join(TMP_BASE, "role-dispatch-switch-test-"));
  roots.push(root);
  const profilesDir = path.join(root, "profiles");
  mkdirSync(profilesDir, { recursive: true });
  const workDir = path.join(root, "work");
  mkdirSync(workDir, { recursive: true });
  if (build) build(profilesDir);
  return { root, profilesDir, workDir };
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
      solo: { description: "Does the work.", model: "test/provider#solo" },
    },
    defaultRole: "solo",
  };
}

function teamProfile() {
  return {
    version: 1,
    name: "team",
    roles: {
      builder: { description: "Implements.", model: "test/provider#variant" },
      reviewer: { description: "Reviews.", model: "test/provider#review" },
    },
    defaultRole: "builder",
    escalation: ["builder", "reviewer"],
  };
}

function makeHarness({
  profilesDir,
  locationDir,
  sessions = [],
  running = {},
  agentId = "orchestrator",
  agentList,
  getSession,
  switchFail = {},
}) {
  const calls = {
    switches: [],
    listInput: null,
    hooks: [],
    transforms: 0,
    transformsDisposed: 0,
    hooksDisposed: 0,
  };
  const agents = new Map();
  const primary = { id: agentId, name: agentId, mode: "primary", model: null };
  agents.set(agentId, primary);
  const editor = {
    list: () => [...agents.values()],
    get: (id) => agents.get(id),
    update: (id, update) => {
      const agent = agents.get(id);
      if (agent) update(agent);
    },
  };
  const ctx = {
    location: { directory: locationDir },
    agent: {
      async list() {
        return { data: agentList || [{ id: agentId, name: agentId, mode: "primary" }] };
      },
      async transform(callback) {
        calls.transforms += 1;
        callback(editor);
        return {
          async dispose() {
            calls.transformsDisposed += 1;
          },
        };
      },
    },
    session: {
      async list(input) {
        calls.listInput = input;
        return { data: sessions };
      },
      async active() {
        return running;
      },
      async get({ sessionID }) {
        if (typeof getSession === "function") return getSession(sessionID);
        const found = sessions.find((session) => (session.id || session.sessionID) === sessionID);
        if (!found) throw new Error("not found");
        return found;
      },
      async switchModel({ sessionID, model }) {
        calls.switches.push({ sessionID, model });
        if (switchFail[sessionID]) throw switchFail[sessionID];
      },
      async hook(name, callback) {
        calls.hooks.push({ name, callback });
        return {
          async dispose() {
            calls.hooksDisposed += 1;
          },
        };
      },
    },
  };
  return { ctx, calls, agents, primary };
}

function session(id, workDir) {
  return { id, agent: "orchestrator", location: { directory: workDir } };
}

test("unknown profile refuses with the available names", async () => {
  const { root, profilesDir, workDir } = tempProfiles((dir) => {
    putProfile(dir, "solo", soloProfile());
    putProfile(dir, "team", teamProfile());
  });
  const { ctx } = makeHarness({ profilesDir, locationDir: workDir });

  await assert.rejects(
    switchProfile({
      ctx,
      options: { profilesDir },
      name: "ghost",
      locationDir: workDir,
      env: {},
    }),
    (error) => {
      assert.match(error.message, /unknown profile "ghost"/);
      assert.match(error.message, /solo/);
      assert.match(error.message, /team/);
      return true;
    },
  );
  assert.equal(existsSync(path.join(root, ".active-profile")), false);
});

test("writes the location and global active records", async () => {
  const { root, profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({ profilesDir, locationDir: workDir });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.equal(report.name, "team");
  assert.equal(report.profileName, "team");
  assert.deepEqual(harness.calls.listInput, { directory: workDir });

  const state = parseActiveProfile(root);
  assert.equal(state.global, "team");
  assert.deepEqual(state.locations, [
    { directory: canonicalDirectory(workDir), name: "team" },
  ]);
});

test("sets the default agent model to the defaultRole model", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({ profilesDir, locationDir: workDir });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.deepEqual(report.agentUpdated, {
    agent: "orchestrator",
    model: "test/provider#variant",
    source: "agent.list-primary",
  });
  assert.deepEqual(harness.agents.get("orchestrator").model, Model.Ref.parse("test/provider#variant"));
  assert.equal(harness.calls.transforms, 1);
});

test("never calls a ctx.agent.default getter", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({ profilesDir, locationDir: workDir });
  let defaultCalls = 0;
  harness.ctx.agent.default = () => {
    defaultCalls += 1;
    return "wrong-agent";
  };

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.equal(defaultCalls, 0);
  assert.deepEqual(report.agentUpdated, {
    agent: "orchestrator",
    model: "test/provider#variant",
    source: "agent.list-primary",
  });
  assert.deepEqual(harness.agents.get("orchestrator").model, Model.Ref.parse("test/provider#variant"));
});

test("re-applying a profile disposes the previous agent transform", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) => {
    putProfile(dir, "solo", soloProfile());
    putProfile(dir, "team", teamProfile());
  });
  const harness = makeHarness({ profilesDir, locationDir: workDir });

  await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "solo",
    locationDir: workDir,
    env: {},
  });

  assert.equal(harness.calls.transforms, 2);
  assert.equal(harness.calls.transformsDisposed, 1);
  assert.deepEqual(harness.agents.get("orchestrator").model, Model.Ref.parse("test/provider#solo"));
});

test("busy session is skipped and migrated once on idle", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_idle", workDir), session("ses_busy", workDir)],
    running: { ses_busy: { type: "running" } },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.equal(report.migrated, 1);
  assert.equal(report.skipped, 1);
  assert.deepEqual(
    harness.calls.switches.map((entry) => entry.sessionID),
    ["ses_idle"],
  );

  const idleHook = harness.calls.hooks.find((hook) => hook.name === "experimental.idle");
  assert.ok(idleHook);
  await idleHook.callback({ sessionID: "ses_busy", background: [] });

  assert.deepEqual(
    harness.calls.switches.map((entry) => entry.sessionID).sort(),
    ["ses_busy", "ses_idle"],
  );
  assert.equal(report.migrated, 2);
  assert.equal(report.failed, 0);
  assert.equal(harness.calls.hooksDisposed, 1);

  await idleHook.callback({ sessionID: "ses_busy", background: [] });
  assert.equal(harness.calls.switches.length, 2);
});

test("a failed idle retry is classified once and not retried", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_busy", workDir)],
    running: { ses_busy: { type: "running" } },
    switchFail: { ses_busy: new Error("still busy") },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  const idleHook = harness.calls.hooks.find((hook) => hook.name === "experimental.idle");
  await idleHook.callback({ sessionID: "ses_busy", background: [] });

  assert.equal(report.migrated, 0);
  assert.equal(report.skipped, 1);
  assert.equal(report.failed, 1);
  assert.match(report.errors.join("\n"), /failed on idle retry/);

  await idleHook.callback({ sessionID: "ses_busy", background: [] });
  assert.equal(harness.calls.switches.length, 1);
  assert.equal(report.failed, 1);
});

test("classifies stale and failed migrations from the error", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const sessions = [session("ses_stale", workDir), session("ses_failed", workDir)];
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions,
    switchFail: {
      ses_stale: new Error("gone"),
      ses_failed: new Error("busy"),
    },
    getSession: (sessionID) => {
      if (sessionID === "ses_stale") throw new Error("not found");
      const found = sessions.find((entry) => entry.id === sessionID);
      if (!found) throw new Error("not found");
      return found;
    },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.equal(report.migrated, 0);
  assert.equal(report.failed, 1);
  const errors = report.errors.join("\n");
  assert.match(errors, /ses_stale.*stale/);
  assert.match(errors, /ses_failed.*failed/);
});

test("startup application loads the active profile and sets the agent", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({ profilesDir, locationDir: workDir });

  const applied = await applyActiveProfileToAgent({
    ctx: harness.ctx,
    options: { profilesDir, profile: "team" },
    env: {},
  });

  assert.deepEqual(applied, {
    agent: "orchestrator",
    model: "test/provider#variant",
    source: "agent.list-primary",
  });
  assert.deepEqual(harness.agents.get("orchestrator").model, Model.Ref.parse("test/provider#variant"));
});

test("disposeSwitchState disposes the agent transform and idle hook", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_busy", workDir)],
    running: { ses_busy: { type: "running" } },
  });

  await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  await disposeSwitchState(harness.ctx);
  await disposeSwitchState(harness.ctx);

  assert.equal(harness.calls.transformsDisposed, 1);
  assert.equal(harness.calls.hooksDisposed, 1);
});
