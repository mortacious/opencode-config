// Switch tests: fake agent/session surfaces plus real temp profile dirs.
// The host has no session.active/status; busy is a refused switchModel whose
// session.get still succeeds, stale is a refusal whose get fails, and failed is
// a refusal whose get cannot be consulted. Busy sessions share one idle hook
// per ctx, and a later switch updates the pending model without a second hook.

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

// Keep the switch's one-line journal out of the test output; the write test
// below asserts the info line.
const logLines = { info: [], warn: [] };
const realConsole = { info: console.info, warn: console.warn };
console.info = (message) => logLines.info.push(String(message));
console.warn = (message) => logLines.warn.push(String(message));

const roots = [];
after(() => {
  console.info = realConsole.info;
  console.warn = realConsole.warn;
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
  agentId = "orchestrator",
  agentList,
  getSession,
  switchFail = {},
  failFirst = {},
  getUnavailable = false,
}) {
  const calls = {
    switches: [],
    listInput: null,
    hooks: [],
    transforms: 0,
    transformsDisposed: 0,
    hooksDisposed: 0,
  };
  const failCounts = new Map(Object.entries(failFirst));
  const agents = new Map();
  agents.set(agentId, { id: agentId, name: agentId, mode: "primary", model: null });
  const editor = {
    list: () => [...agents.values()],
    get: (id) => agents.get(id),
    update: (id, update) => {
      const agent = agents.get(id);
      if (agent) update(agent);
    },
  };
  const sessionApi = {
    async list(input) {
      calls.listInput = input;
      return { data: sessions };
    },
    async switchModel({ sessionID, model }) {
      calls.switches.push({ sessionID, model });
      const remaining = failCounts.get(sessionID) || 0;
      if (remaining > 0) {
        failCounts.set(sessionID, remaining - 1);
        throw new Error("busy");
      }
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
  };
  if (!getUnavailable) {
    sessionApi.get = async ({ sessionID }) => {
      if (typeof getSession === "function") return getSession(sessionID);
      const found = sessions.find((entry) => (entry.id || entry.sessionID) === sessionID);
      if (!found) throw new Error("not found");
      return found;
    };
  }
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
    session: sessionApi,
  };
  return { ctx, calls, agents, primary: agents.get(agentId) };
}

function session(id, workDir) {
  return { id, agent: "orchestrator", location: { directory: workDir } };
}

test("unknown profile refuses with the available names", async () => {
  const { root, profilesDir, workDir } = tempProfiles((dir) => {
    putProfile(dir, "solo", soloProfile());
    putProfile(dir, "team", teamProfile());
  });
  const harness = makeHarness({ profilesDir, locationDir: workDir });

  await assert.rejects(
    switchProfile({
      ctx: harness.ctx,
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
  assert.equal(
    logLines.info.at(-1),
    "[role-dispatch] switched team location=" +
      workDir +
      " state=" +
      path.join(root, ".active-profile"),
  );
});

test("an explicit locationDir wins over ctx.location", async () => {
  const { root, profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const otherDir = path.join(root, "other");
  mkdirSync(otherDir, { recursive: true });
  const harness = makeHarness({ profilesDir, locationDir: workDir });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: otherDir,
    env: {},
  });

  assert.equal(report.name, "team");
  assert.deepEqual(harness.calls.listInput, { directory: otherDir });

  const state = parseActiveProfile(root);
  assert.equal(state.global, "team");
  assert.deepEqual(state.locations, [
    { directory: canonicalDirectory(otherDir), name: "team" },
  ]);
  assert.match(
    logLines.info.at(-1),
    new RegExp("^\\[role-dispatch\\] switched team location="),
  );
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

test("a refused switch with a live session is busy and retries once on idle", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_idle", workDir), session("ses_busy", workDir)],
    failFirst: { ses_busy: 1 },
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
  assert.equal(report.failed, 0);
  assert.deepEqual(
    harness.calls.switches.map((entry) => entry.sessionID),
    ["ses_idle", "ses_busy"],
  );
  assert.equal(harness.calls.hooks.length, 1);

  await harness.calls.hooks[0].callback({ sessionID: "ses_busy", background: [] });

  assert.equal(report.migrated, 2);
  assert.equal(harness.calls.switches.length, 3);
  assert.equal(harness.calls.hooksDisposed, 1);

  await harness.calls.hooks[0].callback({ sessionID: "ses_busy", background: [] });
  assert.equal(harness.calls.switches.length, 3);
});

test("a second switch before idle updates the model without a second hook", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) => {
    putProfile(dir, "solo", soloProfile());
    putProfile(dir, "team", teamProfile());
  });
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_busy", workDir)],
    failFirst: { ses_busy: 2 },
  });

  const teamReport = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  assert.equal(teamReport.skipped, 1);
  assert.equal(harness.calls.hooks.length, 1);

  const soloReport = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "solo",
    locationDir: workDir,
    env: {},
  });
  assert.equal(soloReport.skipped, 1);
  assert.equal(harness.calls.hooks.length, 1);
  assert.equal(harness.calls.switches.length, 2);

  await harness.calls.hooks[0].callback({ sessionID: "ses_busy", background: [] });

  assert.equal(harness.calls.switches.length, 3);
  assert.deepEqual(harness.calls.switches[2].model, Model.Ref.parse("test/provider#solo"));
  assert.equal(soloReport.migrated, 1);
  assert.equal(teamReport.migrated, 0);
  assert.equal(harness.calls.hooksDisposed, 1);
});

test("a refused switch whose session.get fails is stale", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_stale", workDir)],
    switchFail: { ses_stale: new Error("refused") },
    getSession: () => {
      throw new Error("not found");
    },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.equal(report.skipped, 0);
  assert.equal(report.failed, 0);
  assert.match(report.errors.join("\n"), /ses_stale.*stale/);
  assert.equal(harness.calls.hooks.length, 0);
});

test("a refused switch without session.get is failed", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_failed", workDir)],
    switchFail: { ses_failed: new Error("refused") },
    getUnavailable: true,
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });

  assert.equal(report.skipped, 0);
  assert.equal(report.failed, 1);
  assert.match(report.errors.join("\n"), /ses_failed.*failed/);
});

test("a failed idle retry is classified once and not retried", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_busy", workDir)],
    failFirst: { ses_busy: 1 },
    switchFail: { ses_busy: new Error("still refused") },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  await harness.calls.hooks[0].callback({ sessionID: "ses_busy", background: [] });

  assert.equal(report.migrated, 0);
  assert.equal(report.skipped, 1);
  assert.equal(report.failed, 1);
  assert.match(report.errors.join("\n"), /failed on idle retry/);

  await harness.calls.hooks[0].callback({ sessionID: "ses_busy", background: [] });
  assert.equal(harness.calls.switches.length, 2);
  assert.equal(report.failed, 1);
});

test("an idle event for an unknown session is a no-op", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_busy", workDir)],
    failFirst: { ses_busy: 1 },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  const hook = harness.calls.hooks[0];

  await hook.callback({ sessionID: "ses_other", background: [] });
  assert.equal(report.migrated, 0);
  assert.equal(harness.calls.switches.length, 1);

  await hook.callback({ sessionID: "ses_busy", background: [] });
  assert.equal(report.migrated, 1);
  assert.equal(harness.calls.switches.length, 2);
});

test("two busy sessions share one hook and migrate independently", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const harness = makeHarness({
    profilesDir,
    locationDir: workDir,
    sessions: [session("ses_a", workDir), session("ses_b", workDir)],
    failFirst: { ses_a: 1, ses_b: 1 },
  });

  const report = await switchProfile({
    ctx: harness.ctx,
    options: { profilesDir },
    name: "team",
    locationDir: workDir,
    env: {},
  });
  assert.equal(report.skipped, 2);
  assert.equal(harness.calls.hooks.length, 1);

  const hook = harness.calls.hooks[0];
  await hook.callback({ sessionID: "ses_a", background: [] });
  assert.equal(report.migrated, 1);
  assert.equal(harness.calls.hooksDisposed, 0);

  await hook.callback({ sessionID: "ses_b", background: [] });
  assert.equal(report.migrated, 2);
  assert.equal(harness.calls.hooksDisposed, 1);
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
    failFirst: { ses_busy: 1 },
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
