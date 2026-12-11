// fusion-bootstrap role table tests.
//
// An empty role model means the role is unavailable in this profile, not that
// the file is invalid: the row stays in the table, renders as "unavailable",
// and the primary is told not to route that modality to any model. A role an
// agent maps to must still carry a real model ref.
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
});

test("formatRoleTable renders an empty model as unavailable and warns the primary", () => {
  const configDir = makeConfigDir(structuredClone(ROLES));
  const text = formatRoleTable(loadRoleTable(configDir, "demo"));
  assert.match(text, /^Roles \(profile "demo"\):$/m);
  assert.match(text, /^- vision: unavailable - image inspection$/m);
  assert.match(
    text,
    /A role marked unavailable has no model in this profile; do not route work that needs it to any model, and tell the user it is unavailable\./,
  );
});

test("formatRoleTable omits the unavailable sentence when every role has a model", () => {
  const data = structuredClone(ROLES);
  data.roles.vision.model = "test-provider/vision-model";
  const configDir = makeConfigDir(data);
  const text = formatRoleTable(loadRoleTable(configDir, "demo"));
  assert.match(text, /^- vision: test-provider\/vision-model - image inspection$/m);
  assert.doesNotMatch(text, /marked unavailable/);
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
