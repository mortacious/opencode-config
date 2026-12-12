// fusion-bootstrap role table tests.
//
// An empty role model means the role is unavailable in this profile, not that
// the file is invalid: the row stays in the table and renders as "unavailable".
// A role an agent maps to, or the escalation ladder names, must still carry a
// real model ref. The block also carries agent defaults, the ladder, and rules.
//
// Run: node --test plugin-src/fusion-bootstrap/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { formatRoleTable, loadRoleTable } from "../index.js";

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

const ROLES = {
  roles: {
    alpha: { model: "test-provider/alpha-model#max", description: "hard reasoning" },
    beta: { model: "test-provider/beta-model", description: "default work" },
    vision: { model: "", description: "image inspection" },
  },
  agents: {
    orchestrator: "alpha",
    sidekick: "beta",
  },
  escalation: ["beta", "alpha"],
  tools: { deny: [] },
};

function makeConfigDir(roles) {
  const root = mkdtempSync(path.join(TMP_BASE, "bootstrap-roles-test-"));
  roots.push(root);
  mkdirSync(path.join(root, "profiles", "demo"), { recursive: true });
  writeFileSync(
    path.join(root, "profiles", "demo", "roles.json"),
    JSON.stringify(roles, null, 2) + "\n",
  );
  return root;
}

test("loadRoleTable keeps an empty-model role and includes it in the table", () => {
  const configDir = makeConfigDir(structuredClone(ROLES));
  const table = loadRoleTable(configDir, "demo");
  assert.ok(table, "table loads");
  const vision = table.entries.find((entry) => entry.name === "vision");
  assert.deepEqual(vision, { name: "vision", model: "", description: "image inspection" });
  assert.equal(table.mapping.sidekick, "beta");
  assert.deepEqual(table.escalation, ["beta", "alpha"]);
});

test("formatRoleTable keeps an empty model as unavailable and renders the rules line", () => {
  const configDir = makeConfigDir(structuredClone(ROLES));
  const text = formatRoleTable(loadRoleTable(configDir, "demo"));
  assert.match(text, /^Roles \(profile demo\):$/m);
  assert.match(text, /^- vision: unavailable - image inspection$/m);
  assert.match(text, /^Agent defaults: orchestrator=alpha, sidekick=beta$/m);
  assert.match(text, /^Escalation ladder: beta -> alpha$/m);
  assert.match(
    text,
    /^Rules: pick a role per delegation; pass its literal model id as the subagent model; on a miss escalate one rung \(skill fusion-delegation-spec\)\.$/m,
  );
});

test("formatRoleTable has no unavailable row when every role has a model", () => {
  const data = structuredClone(ROLES);
  data.roles.vision.model = "test-provider/vision-model";
  const configDir = makeConfigDir(data);
  const text = formatRoleTable(loadRoleTable(configDir, "demo"));
  assert.match(text, /^- vision: test-provider\/vision-model - image inspection$/m);
  assert.doesNotMatch(text, /: unavailable/);
});

test("loadRoleTable rejects a missing, empty, or unknown escalation ladder", () => {
  for (const escalation of [undefined, [], ["ghost"]]) {
    const data = structuredClone(ROLES);
    if (escalation === undefined) delete data.escalation;
    else data.escalation = escalation;
    const configDir = makeConfigDir(data);
    assert.equal(loadRoleTable(configDir, "demo"), null, JSON.stringify(escalation));
  }
});

test("loadRoleTable rejects an escalation rung whose model is empty", () => {
  const data = structuredClone(ROLES);
  data.escalation = ["beta", "vision"];
  const configDir = makeConfigDir(data);
  assert.equal(loadRoleTable(configDir, "demo"), null);
});

test("loadRoleTable rejects an empty model on a mapped role", () => {
  const data = structuredClone(ROLES);
  data.agents.sidekick = "vision";
  const configDir = makeConfigDir(data);
  assert.equal(loadRoleTable(configDir, "demo"), null);
});

test("loadRoleTable still rejects a missing or non-string model", () => {
  for (const model of [undefined, null, 42]) {
    const data = structuredClone(ROLES);
    if (model === undefined) delete data.roles.vision.model;
    else data.roles.vision.model = model;
    const configDir = makeConfigDir(data);
    assert.equal(loadRoleTable(configDir, "demo"), null, String(model));
  }
});
