// RPC tests: fake rpc editor captures the "roles" definition and handlers;
// list/current/use run against real temp profile dirs and a fake agent/session
// surface. Failures return RPC errors instead of throwing.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { canonicalDirectory, parseActiveProfile } from "../src/active-profile.js";
import { ROLES_RPC, registerRoleRpc } from "../src/rpc.js";

const TMP_BASE = existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();

// A successful switch logs one info line; keep the test transcript quiet.
const realConsoleInfo = console.info;
console.info = () => {};

const roots = [];
after(() => {
  console.info = realConsoleInfo;
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
});

function tempProfiles(build) {
  const root = mkdtempSync(path.join(TMP_BASE, "role-dispatch-rpc-test-"));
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

function rpcContext() {
  return {
    signal: new AbortController().signal,
    error(code, message, data) {
      return { error: { code, message, data } };
    },
  };
}

function makeCtx({ profilesDir, locationDir, sessions = [] }) {
  const captured = { definition: null, handlers: null, disposed: 0 };
  const agents = new Map([
    ["orchestrator", { id: "orchestrator", name: "orchestrator", mode: "primary", model: null }],
  ]);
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
    rpc: {
      async register(definition, handlers) {
        captured.definition = definition;
        captured.handlers = handlers;
        return {
          async dispose() {
            captured.disposed += 1;
          },
          events: { async emit() {} },
        };
      },
    },
    agent: {
      async list() {
        return { data: [...agents.values()] };
      },
      async transform(callback) {
        callback(editor);
        return { async dispose() {} };
      },
    },
    session: {
      async list() {
        return { data: sessions };
      },
      async active() {
        return {};
      },
      async get({ sessionID }) {
        const found = sessions.find((entry) => entry.id === sessionID);
        if (!found) throw new Error("not found");
        return found;
      },
      async switchModel() {},
      async hook() {
        return { async dispose() {} };
      },
    },
  };
  return { ctx, captured, agents };
}

test("ROLES_RPC declares the events field and registration receives it", async () => {
  assert.ok(ROLES_RPC.events);
  assert.equal(typeof ROLES_RPC.events, "object");
  assert.deepEqual(ROLES_RPC.events, {});

  const { profilesDir, workDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });
  await registerRoleRpc(ctx, { profilesDir });
  assert.equal(captured.definition.events, ROLES_RPC.events);
});

test("registers roles with list/current/use schemas", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });

  const registration = await registerRoleRpc(ctx, { profilesDir });
  assert.ok(registration);
  assert.equal(captured.definition.id, "roles");
  assert.deepEqual(Object.keys(captured.definition.methods).sort(), ["current", "list", "use"]);
  assert.equal(captured.definition.methods.use.input.properties.name.type, "string");
  assert.equal(captured.definition.methods.list.output.additionalProperties, false);
  assert.equal(captured.definition.methods.current.output.additionalProperties, false);
  assert.equal(captured.definition.methods.use.output.additionalProperties, false);
});

test("list and current report no active profile without a selection", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });
  await registerRoleRpc(ctx, { profilesDir });

  const list = await captured.handlers.list({}, rpcContext());
  assert.deepEqual(list, { profiles: ["team"], active: null });

  const current = await captured.handlers.current({}, rpcContext());
  assert.deepEqual(current, { active: null });
});

test("list and current reflect the option profile", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });
  await registerRoleRpc(ctx, { profilesDir, profile: "team" });

  const list = await captured.handlers.list({}, rpcContext());
  assert.deepEqual(list, { profiles: ["team"], active: "team" });

  const current = await captured.handlers.current({}, rpcContext());
  assert.equal(current.active, "team");
  assert.equal(current.profile.name, "team");
  assert.equal(current.profile.defaultRole, "builder");
});

test("use switches the profile and returns the report", async () => {
  const { root, profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });
  await registerRoleRpc(ctx, { profilesDir });

  const report = await captured.handlers.use({ name: "team" }, rpcContext());
  assert.equal(report.name, "team");
  assert.equal(report.profileName, "team");
  assert.equal(report.agentUpdated.agent, "orchestrator");
  assert.equal(report.migrated, 0);
  assert.equal(report.skipped, 0);
  assert.equal(report.failed, 0);

  const state = parseActiveProfile(root);
  assert.equal(state.global, "team");
  assert.deepEqual(state.locations, [
    { directory: canonicalDirectory(workDir), name: "team" },
  ]);
});

test("use writes the location record for an explicit directory", async () => {
  const { root, profilesDir, workDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const otherDir = path.join(root, "other");
  mkdirSync(otherDir, { recursive: true });
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });
  await registerRoleRpc(ctx, { profilesDir });

  const report = await captured.handlers.use(
    { name: "team", directory: otherDir },
    rpcContext(),
  );
  assert.equal(report.name, "team");
  assert.equal(report.migrated, 0);

  const state = parseActiveProfile(root);
  assert.equal(state.global, "team");
  assert.deepEqual(state.locations, [
    { directory: canonicalDirectory(otherDir), name: "team" },
  ]);
});

test("unknown profile surfaces as an RPC error without throwing", async () => {
  const { profilesDir, workDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: workDir });
  await registerRoleRpc(ctx, { profilesDir });

  const result = await captured.handlers.use({ name: "ghost" }, rpcContext());
  assert.equal(result.error.code, "switch_failed");
  assert.match(result.error.message, /unknown profile "ghost"/);
  assert.deepEqual(result.error.data, { message: result.error.message });
});

test("a relative profilesDir resolves against the config root", async () => {
  const profilesDir = "plugin-src/role-dispatch/examples/profiles";
  const { ctx, captured } = makeCtx({ profilesDir, locationDir: "/tmp" });
  await registerRoleRpc(ctx, { profilesDir });

  const result = await captured.handlers.list({}, rpcContext());
  assert.deepEqual(result, { profiles: ["solo", "team"], active: null });
});

test("registerRoleRpc returns null without an RPC surface", async () => {
  assert.equal(await registerRoleRpc({}, {}), null);
  assert.equal(await registerRoleRpc(null, {}), null);
});
