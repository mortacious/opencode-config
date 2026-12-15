// repo tooling tests: scripts/roles-to-profile.mjs (roles.json -> profile.json).
//
// These live under the repo scripts/ test directory because `npm test` runs
// `node --test scripts/test/`; the module under test is the repo-level
// converter, not a plugin module.
//
// Coverage:
//   1. renderProfileText is the exact on-disk bytes (2-space JSON, one
//      trailing newline) and matches what the converter writes today
//   2. readDefaultAgent reads default_agent from a root and returns "" when it
//      is absent, blank, non-string, or the file is missing/unparsable
//   3. the shipped profiles/<name>/profile.json files equal
//      renderProfileText(convertProfile(...)), so extracting the renderer left
//      main's output unchanged
//
// Run: node --test scripts/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  convertProfile,
  readDefaultAgent,
  renderProfileText,
} from "../../scripts/roles-to-profile.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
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
  const root = mkdtempSync(path.join(TMP_BASE, "roles-to-profile-test-"));
  roots.push(root);
  return root;
}

test("renderProfileText emits 2-space JSON with exactly one trailing newline", () => {
  const profile = {
    version: 1,
    name: "demo",
    roles: {
      alpha: { description: "hard reasoning", model: "test-provider/alpha-model#max" },
      beta: { description: "default work", model: "test-provider/beta-model", tags: ["fast"] },
    },
    defaultRole: "alpha",
    escalation: ["beta", "alpha"],
  };
  const text = renderProfileText(profile);
  assert.equal(text, JSON.stringify(profile, null, 2) + "\n");
  assert.ok(text.endsWith("\n"), "ends with a newline");
  assert.equal(text.endsWith("\n\n"), false, "exactly one trailing newline");
  const lines = text.split("\n");
  assert.equal(lines[0], "{");
  assert.equal(lines[1], '  "version": 1,');
  assert.equal(lines[2], '  "name": "demo",');
  assert.match(text, /^ {4}"alpha": \{$/m);
  assert.match(text, /^ {6}"description": "hard reasoning",$/m);
  assert.deepEqual(JSON.parse(text), profile, "round-trips without loss");
  assert.notEqual(text, JSON.stringify(profile), "output is indented, not compact");
});

test("readDefaultAgent reads default_agent from a root and trims it", () => {
  const root = makeRoot();
  const file = path.join(root, "opencode.jsonc");
  writeFileSync(file, '// base config\n{\n  "default_agent": "orchestrator"\n}\n');
  assert.equal(readDefaultAgent(root), "orchestrator");

  writeFileSync(file, '// base config\n{\n  "default_agent": "  orchestrator  "\n}\n');
  assert.equal(readDefaultAgent(root), "orchestrator", "the value is trimmed");
});

test("readDefaultAgent returns \"\" when no default agent is declared", () => {
  const root = makeRoot();
  const file = path.join(root, "opencode.jsonc");

  writeFileSync(file, '{\n  "model": "test-provider/model"\n}\n');
  assert.equal(readDefaultAgent(root), "", "absent key");

  writeFileSync(file, '{\n  "default_agent": "   "\n}\n');
  assert.equal(readDefaultAgent(root), "", "blank value");

  writeFileSync(file, '{\n  "default_agent": 7\n}\n');
  assert.equal(readDefaultAgent(root), "", "non-string value");

  writeFileSync(file, '{ not json');
  assert.equal(readDefaultAgent(root), "", "unparsable file does not throw");

  rmSync(file);
  assert.equal(readDefaultAgent(root), "", "missing file does not throw");
});

test("readDefaultAgent defaults to this repo's root", () => {
  const agent = readDefaultAgent();
  assert.equal(typeof agent, "string");
  assert.notEqual(agent, "", "this repo's opencode.jsonc names a default agent");
  assert.equal(agent, agent.trim());
});

test("shipped profile.json files are renderProfileText of the converted roles", () => {
  const defaultAgent = readDefaultAgent();
  const profilesDir = path.join(REPO_ROOT, "profiles");
  const names = readdirSync(profilesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(path.join(profilesDir, name, "roles.json")))
    .sort();
  assert.ok(names.length > 0, "the repo ships at least one roles.json profile");
  for (const name of names) {
    const data = JSON.parse(
      readFileSync(path.join(profilesDir, name, "roles.json"), "utf8"),
    );
    const { profile } = convertProfile(name, data, defaultAgent);
    const text = readFileSync(path.join(profilesDir, name, "profile.json"), "utf8");
    assert.equal(text, renderProfileText(profile), `${name}: profile.json is in sync`);
  }
});
