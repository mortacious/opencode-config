// Validator CLI tests: spawn the dependency-free bin/validate-profile.mjs on
// temporary valid, invalid, malformed, and empty inputs.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "..", "bin", "validate-profile.mjs");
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

function tempRoot() {
  const root = mkdtempSync(path.join(TMP_BASE, "role-dispatch-cli-test-"));
  roots.push(root);
  return root;
}

function writeProfile(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

const SOLO = {
  version: 1,
  name: "solo",
  roles: {
    solo: { description: "Does the work.", model: "provider/model" },
  },
  defaultRole: "solo",
};

const TEAM = {
  version: 1,
  name: "team",
  roles: {
    builder: { description: "Builds.", model: "provider/model#variant" },
    reviewer: { description: "Reviews.", model: "provider/other" },
  },
  defaultRole: "builder",
  escalation: ["builder", "reviewer"],
};

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("valid directory and direct file pass", () => {
  const root = tempRoot();
  const profiles = path.join(root, "profiles");
  writeProfile(path.join(profiles, "solo", "profile.json"), SOLO);
  writeProfile(path.join(profiles, "team", "profile.json"), TEAM);

  const dir = run([profiles]);
  assert.equal(dir.status, 0, dir.stdout + dir.stderr);
  assert.match(dir.stdout, /^ok .*solo[/\\]profile\.json$/m);
  assert.match(dir.stdout, /^ok .*team[/\\]profile\.json$/m);
  assert.equal(dir.stderr, "");

  const file = run([path.join(profiles, "team", "profile.json")]);
  assert.equal(file.status, 0, file.stdout + file.stderr);
  assert.match(file.stdout, /^ok .*team[/\\]profile\.json$/m);
});

test("an invalid profile fails with schema errors", () => {
  const root = tempRoot();
  const file = path.join(root, "bad", "profile.json");
  writeProfile(file, {
    version: 1,
    name: "bad",
    roles: { worker: { description: "Does.", model: "model-only" } },
    defaultRole: "worker",
  });

  const result = run([path.join(root, "bad")]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^bad .*profile\.json: /m);
  assert.match(result.stdout, /must be "<provider>\/<model>"/);
});

test("malformed JSON and a missing path fail", () => {
  const root = tempRoot();
  const broken = path.join(root, "broken", "profile.json");
  mkdirSync(path.dirname(broken), { recursive: true });
  writeFileSync(broken, "{");
  const missing = path.join(root, "missing");

  const result = run([broken, missing]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /invalid JSON/);
  assert.match(result.stdout, /not found/);
});

test("--quiet prints only failures", () => {
  const root = tempRoot();
  writeProfile(path.join(root, "good", "profile.json"), SOLO);
  writeProfile(path.join(root, "bad", "profile.json"), {
    ...SOLO,
    name: "bad",
    roles: { worker: { description: "Does.", model: "" } },
    defaultRole: "worker",
  });

  const result = run(["--quiet", root]);
  assert.equal(result.status, 1);
  assert.equal(/^ok /m.test(result.stdout), false);
  assert.match(result.stdout, /^bad /m);
});

test("--json reports every file with ok and errors", () => {
  const root = tempRoot();
  writeProfile(path.join(root, "good", "profile.json"), SOLO);
  writeProfile(path.join(root, "bad", "profile.json"), { version: 1 });

  const result = run(["--json", root]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(Array.isArray(parsed.files), true);
  assert.equal(parsed.files.length, 2);
  const good = parsed.files.find((entry) => entry.path.includes("good"));
  const bad = parsed.files.find((entry) => entry.path.includes("bad"));
  assert.equal(good.ok, true);
  assert.deepEqual(good.errors, []);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length > 0);
});

test("a directory without profile.json fails", () => {
  const root = tempRoot();
  const empty = path.join(root, "empty");
  mkdirSync(empty, { recursive: true });
  const result = run([empty]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no profile\.json found/);
});
