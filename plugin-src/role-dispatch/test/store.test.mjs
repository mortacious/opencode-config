// Profile store tests: directory resolution, listing/loading, active-profile
// precedence (launched > option > env > location > global > default), the
// missing-profile fallthrough, and the atomic state write.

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

import { canonicalDirectory, parseActiveProfile } from "../src/active-profile.js";
import {
  listProfiles,
  loadActiveProfile,
  loadProfile,
  profilePath,
  resolvePluginProfilesDir,
  resolveProfilesDir,
  writeActiveName,
} from "../src/profile-store.js";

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

function makeRoot() {
  const root = mkdtempSync(path.join(TMP_BASE, "role-dispatch-store-test-"));
  roots.push(root);
  return root;
}

function profilesDirFor(root) {
  return path.join(root, "profiles");
}

function putProfile(profilesDir, name, overrides = {}) {
  const dir = path.join(profilesDir, name);
  mkdirSync(dir, { recursive: true });
  const profile = {
    version: 1,
    name,
    roles: { worker: { description: "Worker role.", model: "provider/model" } },
    defaultRole: "worker",
    ...overrides,
  };
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify(profile));
  return profile;
}

function writeStateFile(root, text) {
  writeFileSync(path.join(root, ".active-profile"), text);
}

test("resolveProfilesDir: option, XDG, then home", () => {
  assert.equal(
    resolveProfilesDir({
      optionDir: "/opt/generic/profiles",
      env: { XDG_CONFIG_HOME: "/xdg-env" },
      xdg: "/xdg-arg",
      home: "/home/user",
    }),
    "/opt/generic/profiles",
  );
  assert.equal(
    resolveProfilesDir({ optionDir: "~/my-profiles", env: {}, home: "/home/user" }),
    path.join("/home/user", "my-profiles"),
  );
  assert.equal(
    resolveProfilesDir({ env: {}, xdg: "/xdg-arg", home: "/home/user" }),
    path.join("/xdg-arg", "opencode", "profiles"),
  );
  assert.equal(
    resolveProfilesDir({ env: { XDG_CONFIG_HOME: "/xdg-env" }, home: "/home/user" }),
    path.join("/xdg-env", "opencode", "profiles"),
  );
  assert.equal(
    resolveProfilesDir({ env: {}, home: "/home/user" }),
    path.join("/home/user", ".config", "opencode", "profiles"),
  );
});

test("resolveProfilesDir: relative option is rejected", () => {
  assert.throws(
    () => resolveProfilesDir({ optionDir: "relative/profiles", env: {}, home: "/home/user" }),
    /must be absolute or start with/,
  );
});

test("resolveProfilesDir: relative option and env resolve against baseDir", () => {
  assert.equal(
    resolveProfilesDir({ optionDir: "profiles", baseDir: "/repo", env: {}, home: "/home/user" }),
    path.join("/repo", "profiles"),
  );
  assert.equal(
    resolveProfilesDir({
      env: { ROLE_DISPATCH_PROFILES_DIR: "profiles" },
      baseDir: "/repo",
      home: "/home/user",
    }),
    path.join("/repo", "profiles"),
  );
});

test("resolveProfilesDir: env beats XDG and home", () => {
  assert.equal(
    resolveProfilesDir({
      env: {
        ROLE_DISPATCH_PROFILES_DIR: "/env/profiles",
        XDG_CONFIG_HOME: "/xdg-env",
      },
      xdg: "/xdg-arg",
      home: "/home/user",
    }),
    "/env/profiles",
  );
  assert.equal(
    resolveProfilesDir({
      env: { ROLE_DISPATCH_PROFILES_DIR: "~/env-profiles" },
      home: "/home/user",
    }),
    path.join("/home/user", "env-profiles"),
  );
  assert.throws(
    () =>
      resolveProfilesDir({
        env: { ROLE_DISPATCH_PROFILES_DIR: "relative/profiles" },
        home: "/home/user",
      }),
    /must be absolute or start with/,
  );
});

test("resolvePluginProfilesDir: absolute option passes through", () => {
  assert.equal(
    resolvePluginProfilesDir({ optionDir: "/opt/generic/profiles", env: {} }),
    "/opt/generic/profiles",
  );
});

test("profilePath: joins and rejects unsafe names", () => {
  const dir = path.join("/tmp", "profiles");
  assert.equal(profilePath(dir, "team"), path.join(dir, "team", "profile.json"));
  assert.throws(() => profilePath(dir, "../escape"), /invalid profile name/);
});

test("listProfiles: sorted subdirectories with profile.json", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  assert.deepEqual(listProfiles(path.join(root, "missing")), []);
  putProfile(profilesDir, "team");
  putProfile(profilesDir, "solo");
  mkdirSync(path.join(profilesDir, "broken"), { recursive: true });
  writeFileSync(path.join(profilesDir, "not-a-dir"), "x");
  assert.deepEqual(listProfiles(profilesDir), ["solo", "team"]);
});

test("loadProfile: valid, missing, malformed, and schema-invalid", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  putProfile(profilesDir, "solo");

  const ok = loadProfile(profilesDir, "solo");
  assert.equal(ok.ok, true);
  assert.equal(ok.name, "solo");
  assert.equal(ok.profile.roles.worker.model, "provider/model");

  const missing = loadProfile(profilesDir, "ghost");
  assert.equal(missing.ok, false);
  assert.match(missing.errors[0], /is not readable/);

  mkdirSync(path.join(profilesDir, "bad-json"), { recursive: true });
  writeFileSync(path.join(profilesDir, "bad-json", "profile.json"), "{");
  const badJson = loadProfile(profilesDir, "bad-json");
  assert.equal(badJson.ok, false);
  assert.match(badJson.errors[0], /is not valid JSON/);

  putProfile(profilesDir, "bad-schema", { roles: {} });
  const badSchema = loadProfile(profilesDir, "bad-schema");
  assert.equal(badSchema.ok, false);
  assert.match(badSchema.errors[0], /profile "bad-schema": roles/);
});

test("loadActiveProfile: launched > option > env > location > global > default", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  for (const name of ["default", "global-pro", "env-pro", "loc-pro", "opt-pro", "launched"]) {
    putProfile(profilesDir, name);
  }
  const locDir = path.join(root, "work", "repo");
  mkdirSync(locDir, { recursive: true });
  writeStateFile(
    root,
    "global\tglobal-pro\nlocation\t" + canonicalDirectory(locDir) + "\tloc-pro\n",
  );
  const base = { profilesDir, locationDir: locDir };

  let result = loadActiveProfile({
    ...base,
    optionProfile: "opt-pro",
    env: {
      OC_PROFILE: "env-pro",
      OPENCODE_CONFIG: path.join(profilesDir, "launched", "opencode.jsonc"),
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.name, "launched");
  assert.equal(result.source, "launched");

  result = loadActiveProfile({ ...base, optionProfile: "opt-pro", env: { OC_PROFILE: "env-pro" } });
  assert.equal(result.name, "opt-pro");
  assert.equal(result.source, "option");

  result = loadActiveProfile({ ...base, env: { OC_PROFILE: "env-pro" } });
  assert.equal(result.name, "env-pro");
  assert.equal(result.source, "env");

  result = loadActiveProfile({ ...base, env: {} });
  assert.equal(result.name, "loc-pro");
  assert.equal(result.source, "location");

  result = loadActiveProfile({ profilesDir, locationDir: path.join(root, "elsewhere"), env: {} });
  assert.equal(result.name, "global-pro");
  assert.equal(result.source, "global");

  rmSync(path.join(root, ".active-profile"), { force: true });
  result = loadActiveProfile({ ...base, env: {} });
  assert.equal(result.name, "default");
  assert.equal(result.source, "default");
  assert.equal(result.ok, true);
});

test("loadActiveProfile: missing candidates fall through, empty store reports errors", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  putProfile(profilesDir, "default");
  putProfile(profilesDir, "global-pro");
  writeStateFile(root, "global\tglobal-pro\n");

  const result = loadActiveProfile({
    profilesDir,
    optionProfile: "ghost",
    env: { OC_PROFILE: "also-ghost" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.name, "global-pro");
  assert.equal(result.source, "global");

  const emptyRoot = makeRoot();
  const emptyDir = profilesDirFor(emptyRoot);
  const empty = loadActiveProfile({ profilesDir: emptyDir, optionProfile: "ghost", env: {} });
  assert.equal(empty.ok, false);
  assert.match(empty.errors[0], /no usable profile resolved/);
});

test("writeActiveName: location record round-trips atomically", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  putProfile(profilesDir, "team");
  putProfile(profilesDir, "solo");
  const locDir = path.join(root, "work", "repo");
  mkdirSync(locDir, { recursive: true });

  const write = writeActiveName({ profilesDir, locationDir: locDir, name: "team" });
  assert.equal(write.path, path.join(root, ".active-profile"));
  assert.equal(
    readFileSync(write.path, "utf8"),
    "location\t" + canonicalDirectory(locDir) + "\tteam\n",
  );

  const result = loadActiveProfile({ profilesDir, locationDir: locDir, env: {} });
  assert.equal(result.ok, true);
  assert.equal(result.name, "team");
  assert.equal(result.source, "location");

  writeActiveName({ profilesDir, locationDir: locDir, name: "solo" });
  const state = parseActiveProfile(root);
  assert.deepEqual(state.locations, [{ directory: canonicalDirectory(locDir), name: "solo" }]);
  assert.equal(state.global, null);
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith(".active-profile.tmp")),
    [],
  );
});

test("writeActiveName: global write preserves location records", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  putProfile(profilesDir, "global-pro");
  putProfile(profilesDir, "loc-pro");
  const locDir = path.join(root, "work");
  mkdirSync(locDir, { recursive: true });

  writeActiveName({ profilesDir, locationDir: locDir, name: "loc-pro" });
  writeActiveName({ profilesDir, name: "global-pro" });

  const state = parseActiveProfile(root);
  assert.equal(state.global, "global-pro");
  assert.deepEqual(state.locations, [{ directory: canonicalDirectory(locDir), name: "loc-pro" }]);

  const result = loadActiveProfile({ profilesDir, env: {} });
  assert.equal(result.name, "global-pro");
  assert.equal(result.source, "global");
});

test("writeActiveName: rejects unknown and unsafe names", () => {
  const root = makeRoot();
  const profilesDir = profilesDirFor(root);
  putProfile(profilesDir, "solo");
  assert.throws(
    () => writeActiveName({ profilesDir, name: "ghost" }),
    /does not exist/,
  );
  assert.throws(
    () => writeActiveName({ profilesDir, name: "../escape" }),
    /invalid profile name/,
  );
});
