// repo tooling tests: scripts/validate-config.mjs (static config validation).
//
// Runs the validator as a child process against this repository and asserts the
// whole suite passes, including the single mode:primary invariant (mode:all
// agents are primary-capable but not counted) and the model-pin check that
// accepts the auth-only provider.
//
// Run: node --test scripts/test/

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const VALIDATOR = path.join(REPO_ROOT, "scripts", "validate-config.mjs");

test("validate-config passes 23 checks against this repository", () => {
  const result = spawnSync(process.execPath, [VALIDATOR, REPO_ROOT], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /23 checks, 0 failures/);
  assert.match(result.stdout, /^PASS 7\. .*model-visible skill description.*: 6 model-visible skills/m);
  assert.match(result.stdout, /^PASS 11\. .*model pins resolve to configured providers$/m);
  assert.match(result.stdout, /^PASS 18\. .*exactly one mode:primary agent/m);
  assert.match(result.stdout, /^PASS 19\. .*command files and .* local plugin packages valid$/m);
  assert.match(result.stdout, /^PASS 20\. .*profile\.json.*$/m);
  assert.match(result.stdout, /^PASS 21\. .*role-dispatch profilesDir.*$/m);
  assert.match(result.stdout, /^PASS 22\. .*fusion-bootstrap.*no role-table injection found$/m);
  assert.match(result.stdout, /^PASS 23\. .*profile\.json matches the roles\.json conversion/m);
  assert.match(result.stdout, /mode:all agents are primary-capable but not counted/);
});

// Check 8 runs against a synthetic root: Python bytecode caches are skipped
// (test byproducts, gitignored) while real source extensions are still read.
test("validate-config ASCII check skips bytecode caches but still scans source", () => {
  const base = fs.existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();
  const root = fs.mkdtempSync(path.join(base, "validate-ascii-"));
  const demo = path.join(root, "skills", "demo");
  fs.mkdirSync(path.join(demo, "__pycache__"), { recursive: true });
  fs.writeFileSync(path.join(demo, "clean.mjs"), "export const ok = 1;\n");
  fs.writeFileSync(path.join(demo, "src.py"), "VALUE = 1\n");
  fs.writeFileSync(path.join(demo, "__pycache__", "src.cpython-314.pyc"), Buffer.from([0x80, 0x0a]));
  fs.writeFileSync(path.join(demo, "cache.pyo"), Buffer.from([0x80, 0x0a]));
  fs.writeFileSync(path.join(demo, "__pycache__", "note.py"), Buffer.from([0x80, 0x0a]));
  try {
    const clean = spawnSync(process.execPath, [VALIDATOR, root], { encoding: "utf8" });
    assert.match(
      clean.stdout,
      /^PASS 8\. ASCII-only .*: 2 files ASCII-only$/m,
      clean.stdout + clean.stderr,
    );

    fs.writeFileSync(path.join(demo, "bad.mjs"), Buffer.from([0xc3, 0xa4, 0x0a]));
    const dirty = spawnSync(process.execPath, [VALIDATOR, root], { encoding: "utf8" });
    assert.match(dirty.stdout, /^FAIL 8\. ASCII-only .*bad\.mjs:1$/m, dirty.stdout + dirty.stderr);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
