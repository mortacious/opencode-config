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
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const VALIDATOR = path.join(REPO_ROOT, "scripts", "validate-config.mjs");

test("validate-config passes 19 checks against this repository", () => {
  const result = spawnSync(process.execPath, [VALIDATOR, REPO_ROOT], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /19 checks, 0 failures/);
  assert.match(result.stdout, /^PASS 7\. .*model-visible skill description.*: 5 model-visible skills/m);
  assert.match(result.stdout, /^PASS 11\. .*model pins resolve to configured providers$/m);
  assert.match(result.stdout, /^PASS 18\. .*exactly one mode:primary agent/m);
  assert.match(result.stdout, /^PASS 19\. .*command files and .* local plugin packages valid$/m);
  assert.match(result.stdout, /mode:all agents are primary-capable but not counted/);
});
