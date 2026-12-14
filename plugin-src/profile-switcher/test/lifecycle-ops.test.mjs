// profile-switcher tests: profile lifecycle operations (create/update/remove).
//
// The operations persist the same three texts buildArtifacts renders, under an
// injected profilesDir only. Coverage:
//   1. create clones the implicit active base and writes exact texts
//   2. create falls back to a from-scratch build when the implicit base is gone
//   3. create refusals: exists, unsafe/invalid name, unknown base, invalid spec
//   4. update rewrites all three files and reports the compact delta
//   5. update of the active profile notes the next-switch behavior
//   6. update upgrades a bare profile that has no roles.json
//   7. update rollback restores a profile byte-identically (snapshot restore)
//   8. update refusals: unknown profile and a mismatched spec name
//   9. remove guards: confirm, protected default, last profile, references/force
//  10. remove deletes only the target directory
//  11. no operation writes .active-profile or a profiles-dir marker
//  12. name safety mirrors the shared profile-store rule
//
// Run: node --test plugin-src/profile-switcher/test/lifecycle-ops.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  buildArtifacts,
  createProfile,
  removeProfile,
  updateProfile,
} from "../lifecycle.ts";
import { isSafeProfileName } from "../../shared/active-profile.js";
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

function makeDeps() {
  return {
    rolesSync: {
      validateRolesData: (data, names) => validateRolesData(data, [...names]),
      buildExpansion,
      renderOverlay,
      parseModelRef,
    },
    rolesToProfile: { convertProfile, renderProfileText },
    agentNames: AGENT_NAMES,
    providerIds: PROVIDER_IDS,
    variants: VARIANTS,
  };
}

function makeEnv(root, overrides = {}) {
  const configDir = path.join(root, "config");
  const profilesDir = path.join(configDir, "profiles");
  mkdirSync(profilesDir, { recursive: true });
  return {
    configDir,
    profilesDir,
    defaultAgent: "agent-a",
    agentNames: AGENT_NAMES,
    providerIds: PROVIDER_IDS,
    variants: VARIANTS,
    rolesSync: {
      validateRolesData: (data, names) => validateRolesData(data, [...names]),
      buildExpansion,
      renderOverlay,
      parseModelRef,
    },
    rolesToProfile: { convertProfile, renderProfileText },
    activeName: null,
    references: { global: null, locations: [] },
    ...overrides,
  };
}

function freshEnv(overrides = {}) {
  const root = mkdtempSync(path.join(TMP_BASE, "profile-switcher-ops-"));
  roots.push(root);
  return makeEnv(root, overrides);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function profilePaths(env, name) {
  const dir = path.join(env.profilesDir, name);
  return {
    dir,
    roles: path.join(dir, "roles.json"),
    overlay: path.join(dir, "opencode.jsonc"),
    profile: path.join(dir, "profile.json"),
  };
}

// A stable, content-based snapshot of a directory tree.
function treeSnapshot(directory) {
  const entries = [];
  function walk(current, prefix) {
    const names = readdirSync(current, { withFileTypes: true })
      .map((entry) => entry.name)
      .sort();
    for (const name of names) {
      const absolute = path.join(current, name);
      const relative = prefix === "" ? name : prefix + "/" + name;
      const entry = readdirSync(current, { withFileTypes: true }).find(
        (candidate) => candidate.name === name
      );
      if (entry.isDirectory()) {
        entries.push(relative + "/");
        walk(absolute, relative);
      } else {
        entries.push(relative + "=" + readFileSync(absolute, "utf8"));
      }
    }
  }
  walk(directory, "");
  return entries;
}

const BASE_SPEC = {
  roles: {
    alpha: {
      model: "test-provider/alpha-model#max",
      description: "hard reasoning",
    },
    beta: { model: "test-provider/beta-model", description: "default work" },
  },
  agents: { "agent-a": "alpha", "agent-b": "beta" },
  escalation: ["beta", "alpha"],
  tools: { deny: ["bash"] },
};

const CLONE_SPEC = {
  roles: {
    alpha: {
      model: "test-provider/alpha-model#min",
      description: "lighter alpha",
    },
    gamma: { model: "test-provider/beta-model", description: "new work" },
  },
  agents: { "agent-b": "gamma" },
  defaultRole: "alpha",
  escalation: ["gamma", "alpha"],
  tools: { deny: [] },
};

const UPDATE_SPEC = {
  roles: {
    alpha: {
      model: "test-provider/alpha-model#min",
      description: "lighter alpha",
      tags: ["fast"],
    },
    gamma: { model: "test-provider/beta-model#max", description: "gamma work" },
  },
  agents: { "agent-b": "gamma" },
  defaultRole: "gamma",
  escalation: ["gamma", "alpha"],
  tools: { deny: ["bash", "webfetch"] },
};

test("create clones the implicit active base and writes the exact files", async () => {
  const env = freshEnv();

  // No active profile and no default profile: from-scratch build.
  const baseResult = await createProfile({ name: "base", spec: BASE_SPEC }, env);
  assert.equal(baseResult.ok, true, baseResult.message);
  assert.equal(baseResult.action, "create");
  assert.equal(baseResult.base, undefined);
  assert.ok(
    baseResult.notes.some((note) =>
      note.includes('implicit base profile "default"')
    ),
    baseResult.notes.join("\n")
  );
  assert.deepEqual(readdirSync(env.profilesDir).sort(), ["base"]);

  env.activeName = "base";
  const cloneResult = await createProfile(
    { name: "clone", spec: CLONE_SPEC },
    env
  );
  assert.equal(cloneResult.ok, true, cloneResult.message);
  assert.equal(cloneResult.action, "create");
  assert.equal(cloneResult.base, "base");
  assert.deepEqual(cloneResult.roles, ["alpha", "gamma"]);

  const baseRolesData = readJson(profilePaths(env, "base").roles);
  const expected = buildArtifacts(
    {
      name: "clone",
      spec: CLONE_SPEC,
      baseRolesData,
      defaultAgent: "agent-a",
    },
    makeDeps()
  );
  assert.equal(expected.ok, true, expected.message);

  const files = profilePaths(env, "clone");
  assert.deepEqual(cloneResult.files, [
    files.roles,
    files.overlay,
    files.profile,
  ]);
  assert.equal(readFileSync(files.roles, "utf8"), expected.rolesText);
  assert.equal(readFileSync(files.overlay, "utf8"), expected.overlayText);
  assert.equal(readFileSync(files.profile, "utf8"), expected.profileText);
  assert.equal(readJson(files.profile).name, "clone");
  for (const file of [files.roles, files.overlay, files.profile]) {
    const text = readFileSync(file, "utf8");
    assert.ok(text.endsWith("\n"), file + " must end with a newline");
    assert.ok(!/[^\x00-\x7f]/.test(text), file + " must be ASCII");
  }
  assert.deepEqual(readdirSync(env.profilesDir).sort(), ["base", "clone"]);
});

test("create falls back to a from-scratch build when the implicit base is missing", async () => {
  const env = freshEnv({ activeName: "ghost" });

  const result = await createProfile({ name: "fresh", spec: BASE_SPEC }, env);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.base, undefined);
  assert.ok(
    result.notes.some((note) => note.includes('"ghost"')),
    result.notes.join("\n")
  );
  assert.equal(readJson(profilePaths(env, "fresh").profile).name, "fresh");
});

test("create refuses an existing directory without touching it", async () => {
  const env = freshEnv();
  const created = await createProfile({ name: "taken", spec: BASE_SPEC }, env);
  assert.equal(created.ok, true, created.message);
  const before = readFileSync(profilePaths(env, "taken").roles, "utf8");

  const again = await createProfile({ name: "taken", spec: CLONE_SPEC }, env);
  assert.equal(again.ok, false);
  assert.equal(again.code, "exists");
  assert.equal(readFileSync(profilePaths(env, "taken").roles, "utf8"), before);
});

test("create refuses unsafe, invalid, and unknown base names", async () => {
  const env = freshEnv();

  for (const name of [".", "..", "./a", "a/b", "a\\b"]) {
    const result = await createProfile({ name, spec: BASE_SPEC }, env);
    assert.equal(result.ok, false, name);
    assert.equal(result.code, "unsafe_name", name);
  }
  const blank = await createProfile({ name: "", spec: BASE_SPEC }, env);
  assert.equal(blank.code, "invalid_name");

  const badBase = await createProfile(
    { name: "ok", spec: BASE_SPEC, base: "ghost" },
    env
  );
  assert.equal(badBase.ok, false);
  assert.equal(badBase.code, "unknown_base");
  assert.equal(existsSync(path.join(env.profilesDir, "ok")), false);
});

test("create maps an invalid spec to invalid_spec and leaves no partial directory", async () => {
  const env = freshEnv();

  const empty = await createProfile({ name: "broken", spec: { roles: {} } }, env);
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "invalid_spec");
  assert.equal(existsSync(path.join(env.profilesDir, "broken")), false);

  const mismatched = await createProfile(
    { name: "broken", spec: { ...BASE_SPEC, name: "other" } },
    env
  );
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.code, "invalid_spec");
  assert.equal(existsSync(path.join(env.profilesDir, "broken")), false);

  const badModel = await createProfile(
    {
      name: "broken",
      spec: {
        roles: {
          alpha: { model: "mystery/model", description: "nowhere" },
        },
        defaultRole: "alpha",
      },
    },
    env
  );
  assert.equal(badModel.code, "invalid_spec");
  assert.equal(existsSync(path.join(env.profilesDir, "broken")), false);
});

test("update rewrites roles, overlay, and profile.json and reports the delta", async () => {
  const env = freshEnv();
  const created = await createProfile({ name: "work", spec: BASE_SPEC }, env);
  assert.equal(created.ok, true, created.message);
  const files = profilePaths(env, "work");
  const beforeRoles = readJson(files.roles);

  const result = await updateProfile({ name: "work", spec: UPDATE_SPEC }, env);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.action, "update");
  assert.deepEqual(result.delta, [
    'role + "gamma"',
    'role - "beta"',
    'role ~ "alpha" model',
    'role ~ "alpha" description',
    'role ~ "alpha" tags',
    "defaultRole alpha -> gamma",
    "escalation beta, alpha -> gamma, alpha",
    "agent agent-a: alpha -> gamma",
    "agent agent-b: beta -> gamma",
    "tools.deny bash -> bash, webfetch",
  ]);
  assert.deepEqual(result.agentMap, { "agent-a": "gamma", "agent-b": "gamma" });
  assert.equal(result.defaultRole, "gamma");
  assert.deepEqual(result.roles, ["alpha", "gamma"]);

  const expected = buildArtifacts(
    {
      name: "work",
      spec: UPDATE_SPEC,
      baseRolesData: beforeRoles,
      defaultAgent: "agent-a",
    },
    makeDeps()
  );
  assert.equal(expected.ok, true, expected.message);
  assert.equal(readFileSync(files.roles, "utf8"), expected.rolesText);
  assert.equal(readFileSync(files.overlay, "utf8"), expected.overlayText);
  assert.equal(readFileSync(files.profile, "utf8"), expected.profileText);
  assert.deepEqual(readJson(files.profile), JSON.parse(expected.profileText));
});

test("update of the active profile notes the next-switch behavior", async () => {
  const env = freshEnv();
  const created = await createProfile({ name: "live", spec: BASE_SPEC }, env);
  assert.equal(created.ok, true, created.message);

  env.activeName = "live";
  const result = await updateProfile({ name: "live", spec: UPDATE_SPEC }, env);
  assert.equal(result.ok, true, result.message);
  assert.ok(
    result.notes.some((note) => note.includes("next switch")),
    result.notes.join("\n")
  );
});

test("update upgrades a bare profile that has no roles.json", async () => {
  const env = freshEnv();
  const dir = path.join(env.profilesDir, "bare");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "opencode.jsonc"), "// old overlay\n");

  const result = await updateProfile({ name: "bare", spec: BASE_SPEC }, env);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.action, "update");
  assert.deepEqual(result.roles, ["alpha", "beta"]);
  assert.ok(
    result.delta.some((line) => line === 'role + "alpha"'),
    result.delta.join("\n")
  );

  const files = profilePaths(env, "bare");
  assert.ok(existsSync(files.roles));
  assert.equal(readJson(files.profile).name, "bare");
});

test("update rollback restores a profile byte-identically when profile.json cannot be replaced", async () => {
  const env = freshEnv();
  const created = await createProfile({ name: "roll", spec: BASE_SPEC }, env);
  assert.equal(created.ok, true, created.message);

  const files = profilePaths(env, "roll");
  rmSync(files.profile);
  mkdirSync(files.profile);
  writeFileSync(path.join(files.profile, "keep.txt"), "keep me\n");
  const before = treeSnapshot(files.dir);

  const snapshots = () =>
    readdirSync(TMP_BASE)
      .filter((name) => name.startsWith("profile-lifecycle-snapshot-"))
      .sort();
  const beforeSnapshots = snapshots();

  const result = await updateProfile({ name: "roll", spec: UPDATE_SPEC }, env);
  assert.equal(result.ok, false);
  assert.equal(result.code, "write_failed");
  assert.deepEqual(treeSnapshot(files.dir), before);

  const litter = treeSnapshot(files.dir).filter((entry) =>
    entry.includes(".tmp")
  );
  assert.deepEqual(litter, []);
  assert.deepEqual(readdirSync(env.profilesDir).sort(), ["roll"]);
  assert.deepEqual(snapshots(), beforeSnapshots);
});

test("update refuses unknown profiles and a mismatched spec name", async () => {
  const env = freshEnv();

  const unknown = await updateProfile({ name: "nope", spec: BASE_SPEC }, env);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "unknown_profile");

  const created = await createProfile({ name: "here", spec: BASE_SPEC }, env);
  assert.equal(created.ok, true, created.message);
  const mismatch = await updateProfile(
    { name: "here", spec: { ...UPDATE_SPEC, name: "other" } },
    env
  );
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "invalid_spec");
  assert.equal(readJson(profilePaths(env, "here").profile).name, "here");
});

test("remove requires confirm and protects the default profile", async () => {
  const env = freshEnv();
  await createProfile({ name: "keep", spec: BASE_SPEC }, env);

  const unconfirmed = await removeProfile({ name: "keep" }, env);
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, "not_confirmed");
  assert.ok(existsSync(path.join(env.profilesDir, "keep", "profile.json")));

  const protectedDefault = await removeProfile(
    { name: "default", confirm: true },
    env
  );
  assert.equal(protectedDefault.ok, false);
  assert.equal(protectedDefault.code, "protected");
});

test("remove refuses the last profile that has a profile.json", async () => {
  const env = freshEnv();
  await createProfile({ name: "only", spec: BASE_SPEC }, env);

  const result = await removeProfile({ name: "only", confirm: true }, env);
  assert.equal(result.ok, false);
  assert.equal(result.code, "last_profile");
  assert.ok(existsSync(path.join(env.profilesDir, "only", "profile.json")));
});

test("remove refuses stale references unless forced and reports them", async () => {
  const env = freshEnv();
  await createProfile({ name: "gone", spec: BASE_SPEC }, env);
  await createProfile({ name: "keep", spec: BASE_SPEC }, env);

  env.references = {
    global: "gone",
    locations: [
      { directory: "/work/app", name: "gone" },
      { directory: "/work/other", name: "keep" },
    ],
  };
  const refused = await removeProfile({ name: "gone", confirm: true }, env);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "referenced");
  assert.ok(existsSync(path.join(env.profilesDir, "gone")));

  const forced = await removeProfile(
    { name: "gone", confirm: true, force: true },
    env
  );
  assert.equal(forced.ok, true, forced.message);
  assert.deepEqual(forced.references, ["global", "location:/work/app"]);
  assert.ok(
    forced.notes.some((note) => note.includes("global")),
    forced.notes.join("\n")
  );
  assert.deepEqual(readdirSync(env.profilesDir).sort(), ["keep"]);
});

test("remove deletes only the target directory", async () => {
  const env = freshEnv();
  await createProfile({ name: "keep", spec: BASE_SPEC }, env);
  await createProfile({ name: "gone", spec: BASE_SPEC }, env);
  const keepDir = path.join(env.profilesDir, "keep");
  const keepBefore = treeSnapshot(keepDir);

  const result = await removeProfile({ name: "gone", confirm: true }, env);
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(result.references, []);
  assert.deepEqual(readdirSync(env.profilesDir).sort(), ["keep"]);
  assert.deepEqual(treeSnapshot(keepDir), keepBefore);

  const missing = await removeProfile({ name: "gone", confirm: true }, env);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "unknown_profile");
});

test("no lifecycle operation writes .active-profile or a profiles-dir marker", async () => {
  const env = freshEnv();
  const marker = path.join(env.configDir, ".active-profile");
  const markerText = "global\tbase\nlocation\t/work/app\tbase\n";
  writeFileSync(marker, markerText);

  const base = await createProfile({ name: "base", spec: BASE_SPEC }, env);
  assert.equal(base.ok, true, base.message);
  const next = await createProfile({ name: "next", spec: BASE_SPEC }, env);
  assert.equal(next.ok, true, next.message);

  env.activeName = "base";
  const updated = await updateProfile({ name: "base", spec: UPDATE_SPEC }, env);
  assert.equal(updated.ok, true, updated.message);
  const removed = await removeProfile({ name: "next", confirm: true }, env);
  assert.equal(removed.ok, true, removed.message);

  assert.equal(readFileSync(marker, "utf8"), markerText);
  assert.equal(
    existsSync(path.join(env.profilesDir, ".active-profile")),
    false
  );
  assert.deepEqual(readdirSync(env.profilesDir).sort(), ["base"]);
});

test("name safety mirrors the shared profile-store rule", async () => {
  const env = freshEnv();
  const unsafe = [".", "..", "./a", "a/b", "a\\b", "a/.."];
  const safe = ["alpha", "a-b", "a.b", "a b", "   ", "_x", "x1"];

  for (const name of unsafe) {
    assert.equal(isSafeProfileName(name), false, name);
    const created = await createProfile({ name, spec: BASE_SPEC }, env);
    assert.equal(created.code, "unsafe_name", name);
    const removed = await removeProfile({ name, confirm: true }, env);
    assert.equal(removed.code, "unsafe_name", name);
  }
  for (const name of safe) {
    assert.equal(isSafeProfileName(name), true, name);
    const removed = await removeProfile({ name, confirm: true }, env);
    assert.equal(removed.code, "unknown_profile", name);
  }

  const numeric = await createProfile({ name: 42, spec: BASE_SPEC }, env);
  assert.equal(numeric.code, "invalid_name");
  const blank = await removeProfile({ name: "", confirm: true }, env);
  assert.equal(blank.code, "invalid_name");
});
