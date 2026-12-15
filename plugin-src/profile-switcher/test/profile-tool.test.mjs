// profile-switcher tests: the model-facing `profile` tool.
//
// The tool is a thin adapter: it normalizes the tool input, builds one
// lifecycle env per call, maps create/update/remove onto lifecycle.ts, and
// turns every rejection into Error("profile <code>: <message>"). Coverage:
//   1. tool definition (name, codemode off, strict input schema, output schema)
//   2. create/update/remove argument mapping and success output
//   3. remove requires confirm: true (checked before any env build)
//   4. spec is required for create/update, checked before any env build
//   5. lifecycle error results are thrown as "profile <code>: <message>"
//   6. invalid action/name and env-build failures are rejected
//   7. env is rebuilt per call and success output is JSON-serializable
//   8. end to end: the tool writes real profile files through createProfile
//
// Run: node --test plugin-src/profile-switcher/test/profile-tool.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createProfileTool,
  profileToolInputSchema,
  profileToolOutputSchema,
} from "../profile-tool.ts";
import {
  createProfile,
  removeProfile,
  updateProfile,
} from "../lifecycle.ts";
import {
  buildExpansion,
  parseModelRef,
  renderOverlay,
  validateRolesData,
} from "../../../scripts/roles-sync.mjs";
import {
  convertProfile,
  renderProfileText,
} from "../../../scripts/roles-to-profile.mjs";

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

const AGENT_NAMES = new Set(["agent-a", "agent-b"]);
const PROVIDER_IDS = new Set(["test-provider"]);
const VARIANTS = new Map([
  [
    "test-provider",
    new Map([
      ["alpha-model", new Set(["max", "min"])],
      ["beta-model", new Set(["max"])],
    ]),
  ],
]);

const ROLES_SYNC = {
  validateRolesData: (data, names) => validateRolesData(data, [...names]),
  buildExpansion,
  renderOverlay,
  parseModelRef,
};
const ROLES_TO_PROFILE = { convertProfile, renderProfileText };

const SPEC = {
  roles: {
    alpha: {
      model: "test-provider/alpha-model#max",
      description: "hard reasoning",
    },
    beta: { model: "test-provider/beta-model", description: "default work" },
  },
  agents: { "agent-a": "alpha", "agent-b": "beta" },
  escalation: ["beta", "alpha"],
};

function success(overrides = {}) {
  return {
    ok: true,
    action: "create",
    name: "work",
    files: ["roles.json", "opencode.jsonc", "profile.json"],
    notes: [],
    roles: ["alpha"],
    defaultRole: "agent-a",
    agentMap: { "agent-a": "alpha" },
    ...overrides,
  };
}

// A harness with recording fakes. buildEnv resolves the same plain marker
// object every call unless a custom builder is supplied; the fake lifecycle
// operations never touch it.
function makeHarness({ result = success(), buildEnv } = {}) {
  const env = { marker: "env" };
  const calls = [];
  const envBuilds = [];
  const lifecycle = {
    create: async (args, receivedEnv) => {
      calls.push({ op: "create", args, env: receivedEnv });
      return result;
    },
    update: async (args, receivedEnv) => {
      calls.push({ op: "update", args, env: receivedEnv });
      return result;
    },
    remove: async (args, receivedEnv) => {
      calls.push({ op: "remove", args, env: receivedEnv });
      return result;
    },
  };
  const tool = createProfileTool({
    buildEnv:
      buildEnv ??
      (async () => {
        envBuilds.push(env);
        return env;
      }),
    lifecycle,
  });
  return { tool, env, calls, envBuilds };
}

function makeRealEnv(root) {
  const configDir = path.join(root, "config");
  const profilesDir = path.join(configDir, "profiles");
  return {
    configDir,
    profilesDir,
    defaultAgent: "agent-a",
    agentNames: AGENT_NAMES,
    providerIds: PROVIDER_IDS,
    variants: VARIANTS,
    rolesSync: ROLES_SYNC,
    rolesToProfile: ROLES_TO_PROFILE,
    activeName: null,
    references: { global: null, locations: [] },
  };
}

test("tool definition: name, codemode off, strict input schema, object output", () => {
  const { tool } = makeHarness();
  assert.equal(tool.name, "profile");
  assert.deepEqual(tool.options, { codemode: false });
  assert.equal(tool.input, profileToolInputSchema);
  assert.equal(tool.output, profileToolOutputSchema);
  assert.equal(profileToolInputSchema.type, "object");
  assert.equal(profileToolInputSchema.additionalProperties, false);
  assert.deepEqual(profileToolInputSchema.required, ["action", "name"]);
  assert.deepEqual(profileToolInputSchema.properties.action.enum, [
    "create",
    "update",
    "remove",
  ]);
  assert.equal(profileToolInputSchema.properties.spec.type, "object");
  assert.equal(profileToolInputSchema.properties.confirm.type, "boolean");
  assert.equal(profileToolInputSchema.properties.force.type, "boolean");
  assert.deepEqual(profileToolOutputSchema, { type: "object" });
  assert.match(tool.description, /confirm: true/);
  assert.match(tool.description, /safe path segment/);
  assert.match(tool.description, /\.active-profile/);
});

test("input schema rejects a misspelled top-level spec key", () => {
  const specSchema = profileToolInputSchema.properties.spec;
  assert.equal(specSchema.type, "object");
  assert.equal(specSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(specSchema.properties).sort(), [
    "agents",
    "defaultRole",
    "escalation",
    "name",
    "roles",
    "tools",
  ]);
  // Minimal JSON Schema check for the subset this schema uses: object property
  // whitelisting (additionalProperties: false), the type tags above, and
  // arrays of one item type.
  const accepts = (schema, value) => {
    if (schema.type === "object") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
      }
      const properties = schema.properties ?? {};
      for (const [key, child] of Object.entries(value)) {
        const property = properties[key];
        if (property === undefined) {
          if (schema.additionalProperties === false) return false;
          continue;
        }
        if (!accepts(property, child)) return false;
      }
      return true;
    }
    if (schema.type === "string") return typeof value === "string";
    if (schema.type === "array") {
      return (
        Array.isArray(value) &&
        value.every((item) => accepts(schema.items, item))
      );
    }
    return true;
  };
  // The correctly spelled spec is accepted, including `name` and free-form
  // role entries...
  assert.equal(
    accepts(profileToolInputSchema, {
      action: "create",
      name: "work",
      spec: {
        name: "work",
        roles: { high: { model: "p/m", description: "d", tags: ["x"] } },
        agents: { orchestrator: "high" },
        defaultRole: "high",
        escalation: ["high"],
        tools: { deny: ["bash"] },
      },
    }),
    true
  );
  // ...while a misspelled or mistyped top-level key is rejected.
  for (const spec of [
    { roles: {}, defaultrole: "high" },
    { roles: {}, escalations: ["high"] },
    { agents: {}, role: "high" },
    { roles: {}, escalation: "high" },
  ]) {
    assert.equal(
      accepts(profileToolInputSchema, {
        action: "create",
        name: "work",
        spec,
      }),
      false,
      JSON.stringify(spec)
    );
  }
});

test("create maps name/spec/base to lifecycle.create and returns output", async () => {
  const { tool, calls, env, envBuilds } = makeHarness();
  const spec = { roles: { alpha: { model: "p/m", description: "d" } } };
  const result = await tool.execute({
    action: "create",
    name: "work",
    spec,
    base: "default",
  });
  assert.deepEqual(Object.keys(result), ["output"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, "create");
  assert.deepEqual(calls[0].args, { name: "work", spec, base: "default" });
  assert.equal(calls[0].env, env);
  assert.equal(envBuilds.length, 1);
  assert.deepEqual(result.output, {
    ok: true,
    action: "create",
    name: "work",
    files: ["roles.json", "opencode.jsonc", "profile.json"],
    notes: [],
    roles: ["alpha"],
    defaultRole: "agent-a",
    agentMap: { "agent-a": "alpha" },
  });
});

test("update maps name/spec and passes delta through", async () => {
  const { tool, calls } = makeHarness({
    result: success({ action: "update", delta: ["roles.json"] }),
  });
  const spec = { roles: { alpha: { model: "p/m#min", description: "d" } } };
  const { output } = await tool.execute({
    action: "update",
    name: "work",
    spec,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, "update");
  assert.deepEqual(calls[0].args, { name: "work", spec });
  assert.deepEqual(output.delta, ["roles.json"]);
});

test("remove maps confirm/force and omits absent success fields", async () => {
  const { tool, calls } = makeHarness({
    result: {
      ok: true,
      action: "remove",
      name: "work",
      files: ["roles.json", "opencode.jsonc", "profile.json"],
      notes: [],
      references: [],
      roles: [],
    },
  });
  const { output } = await tool.execute({
    action: "remove",
    name: "work",
    confirm: true,
    force: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, "remove");
  assert.deepEqual(calls[0].args, {
    name: "work",
    confirm: true,
    force: true,
  });
  assert.deepEqual(output.references, []);
  assert.equal("defaultRole" in output, false);
  assert.equal("agentMap" in output, false);
  assert.equal("delta" in output, false);
});

test("remove requires confirm exactly true, before any env build", async () => {
  for (const confirm of [undefined, false, "true", 1, null]) {
    const { tool, calls, envBuilds } = makeHarness();
    await assert.rejects(
      tool.execute({
        action: "remove",
        name: "work",
        ...(confirm !== undefined ? { confirm } : {}),
      }),
      (err) =>
        err instanceof Error &&
        err.message ===
          'profile not_confirmed: removing profile "work" requires confirm: true'
    );
    assert.equal(calls.length, 0);
    assert.equal(envBuilds.length, 0);
  }
});

test("spec is required for create/update, before any env build", async () => {
  for (const action of ["create", "update"]) {
    const { tool, calls, envBuilds } = makeHarness();
    await assert.rejects(
      tool.execute({ action, name: "work" }),
      new RegExp(
        "^Error: profile invalid_spec: spec is required for " + action + "$"
      )
    );
    await assert.rejects(
      tool.execute({ action, name: "work", spec: "nope" }),
      /^Error: profile invalid_spec: spec must be an object$/
    );
    assert.equal(calls.length, 0);
    assert.equal(envBuilds.length, 0);
  }
});

test("lifecycle failures throw profile <code>: <one-line message>", async () => {
  const { tool } = makeHarness({
    result: {
      ok: false,
      code: "exists",
      message: 'profile "work" already exists\n  try update instead',
    },
  });
  await assert.rejects(
    tool.execute({ action: "create", name: "work", spec: {} }),
    /^Error: profile exists: profile "work" already exists try update instead$/
  );
  const guarded = makeHarness({
    result: { ok: false, code: "last_profile", message: "cannot remove the last profile" },
  });
  await assert.rejects(
    guarded.tool.execute({ action: "remove", name: "work", confirm: true }),
    /^Error: profile last_profile: cannot remove the last profile$/
  );
});

test("invalid action/name and env-build failures are rejected", async () => {
  const { tool } = makeHarness();
  await assert.rejects(
    tool.execute({ action: "switch", name: "work", spec: {} }),
    /^Error: profile invalid_spec: action must be/
  );
  await assert.rejects(
    tool.execute({ action: "create", name: 7, spec: {} }),
    /^Error: profile invalid_name: name must be a non-empty string$/
  );
  await assert.rejects(
    tool.execute({ action: "create", name: "  ", spec: {} }),
    /^Error: profile invalid_name: name must be a non-empty string$/
  );
  const failing = makeHarness({
    buildEnv: async () => {
      throw new Error("scripts missing\nboom");
    },
  });
  await assert.rejects(
    failing.tool.execute({ action: "create", name: "work", spec: {} }),
    /^Error: profile write_failed: scripts missing boom$/
  );
  assert.equal(failing.calls.length, 0);
});

test("env is rebuilt per call; success output is JSON-serializable", async () => {
  const { tool, calls, envBuilds } = makeHarness();
  const first = await tool.execute({
    action: "create",
    name: "one",
    spec: { roles: {} },
  });
  const second = await tool.execute({
    action: "update",
    name: "two",
    spec: { roles: {} },
  });
  assert.equal(envBuilds.length, 2);
  assert.equal(calls.length, 2);
  for (const result of [first, second]) {
    assert.deepEqual(JSON.parse(JSON.stringify(result.output)), result.output);
  }
});

test("end to end: the tool writes profile files through createProfile", async () => {
  const root = mkdtempSync(path.join(TMP_BASE, "profile-tool-"));
  roots.push(root);
  const env = makeRealEnv(root);
  const tool = createProfileTool({
    buildEnv: async () => env,
    lifecycle: {
      create: createProfile,
      update: updateProfile,
      remove: removeProfile,
    },
  });

  const created = await tool.execute({
    action: "create",
    name: "work",
    spec: SPEC,
  });
  const output = created.output;
  assert.equal(output.ok, true);
  assert.equal(output.action, "create");
  assert.equal(output.name, "work");
  assert.deepEqual(output.roles.slice().sort(), ["alpha", "beta"]);
  assert.equal(output.defaultRole, "alpha");
  assert.deepEqual(output.agentMap, { "agent-a": "alpha", "agent-b": "beta" });
  assert.equal(output.delta, undefined);
  assert.equal(output.files.length, 3);
  for (const file of output.files) {
    assert.equal(existsSync(file), true, file);
  }

  const updatedSpec = {
    ...SPEC,
    roles: {
      ...SPEC.roles,
      alpha: {
        model: "test-provider/alpha-model#min",
        description: "lighter alpha",
      },
    },
  };
  const updated = await tool.execute({
    action: "update",
    name: "work",
    spec: updatedSpec,
  });
  assert.equal(updated.output.ok, true);
  assert.equal(updated.output.action, "update");
  assert.deepEqual(updated.output.delta, [
    'role ~ "alpha" model',
    'role ~ "alpha" description',
  ]);
  for (const file of updated.output.files) {
    assert.equal(existsSync(file), true, file);
  }
});
