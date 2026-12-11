// tool-diet tests.
//
// The plugin deletes tools listed in the active profile's roles.json
// tools.deny from the mutable context event's tools record. These tests cover
// anchored matching, profile resolution from a fake config dir, the no-op
// paths, and the hook registration/cleanup contract.
//
// Run: node --test plugin-src/tool-diet/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import plugin, {
  applyDeny,
  compileDenyPattern,
  createContextHandler,
  loadDenyPatterns,
} from "../index.js";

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

function makeConfigDir() {
  const root = mkdtempSync(path.join(TMP_BASE, "tool-diet-test-"));
  roots.push(root);
  return root;
}

function makeDir(configDir, name) {
  const dir = path.join(configDir, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeState(configDir, lines) {
  writeFileSync(path.join(configDir, ".active-profile"), lines.join("\n") + "\n");
}

function writeProfileRoles(configDir, name, data) {
  const dir = path.join(configDir, "profiles", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "roles.json"), JSON.stringify(data, null, 2) + "\n");
}

function writeRawProfileRoles(configDir, name, text) {
  const dir = path.join(configDir, "profiles", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "roles.json"), text);
}

function makeTools(ids) {
  const tools = {};
  for (const id of ids) {
    tools[id] = { description: id + " tool", input: { type: "object" } };
  }
  return tools;
}

function sessionAt(directory) {
  return async () => ({ location: { directory } });
}

test("an exact pattern deletes only the exact tool id", () => {
  const tools = makeTools(["counsel", "counsel_ask", "counseling", "read"]);
  const removed = applyDeny({ tools }, ["counsel"]);
  assert.deepEqual(removed, ["counsel"]);
  assert.deepEqual(Object.keys(tools).sort(), ["counsel_ask", "counseling", "read"]);
});

test("a suffix wildcard matches its family and not a longer prefix", () => {
  const tools = makeTools([
    "counsel_ask",
    "counsel_write",
    "counsel",
    "counseling",
    "read",
  ]);
  const removed = applyDeny({ tools }, ["counsel_*"]);
  assert.deepEqual(removed.sort(), ["counsel_ask", "counsel_write"]);
  assert.deepEqual(Object.keys(tools).sort(), ["counsel", "counseling", "read"]);
});

test("an exact pattern is anchored at both ends", () => {
  const tools = makeTools(["counsel_ask", "xcounsel_ask", "counsel_asking"]);
  const removed = applyDeny({ tools }, ["counsel_ask"]);
  assert.deepEqual(removed, ["counsel_ask"]);
  assert.deepEqual(Object.keys(tools).sort(), ["counsel_asking", "xcounsel_ask"]);
});

test("a leading wildcard matches the suffix family", () => {
  const tools = makeTools(["counsel_ask", "my_counsel_ask", "counsel_async"]);
  const removed = applyDeny({ tools }, ["*_ask", "*_ask2"]);
  assert.deepEqual(removed.sort(), ["counsel_ask", "my_counsel_ask"]);
});

test("regex metacharacters in a pattern stay literal", () => {
  const tools = makeTools(["a.b", "axb", "a+b"]);
  assert.deepEqual(applyDeny({ tools }, ["a.b"]), ["a.b"]);
  assert.deepEqual(applyDeny({ tools }, ["a+b"]), ["a+b"]);
  assert.deepEqual(Object.keys(tools), ["axb"]);
});

test("compileDenyPattern anchors the compiled expression", () => {
  assert.ok(compileDenyPattern("counsel_*").test("counsel_ask"));
  assert.ok(!compileDenyPattern("counsel_*").test("counseling"));
  assert.ok(!compileDenyPattern("ask").test("asked"));
});

test("the profile is resolved from the session directory's location record", async () => {
  const configDir = makeConfigDir();
  const work = makeDir(configDir, "work");
  writeProfileRoles(configDir, "deny-family", {
    roles: {},
    agents: {},
    escalation: [],
    tools: { deny: ["counsel_*"] },
  });
  writeState(configDir, ["location\t" + work + "\tdeny-family"]);
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: sessionAt(work),
  });
  const tools = makeTools(["counsel_ask", "counsel_write", "read"]);
  await handler({ sessionID: "ses_test", agent: "orchestrator", tools });
  assert.deepEqual(Object.keys(tools).sort(), ["read"]);
});

test("only matching keys are deleted and other entries keep their values", async () => {
  const configDir = makeConfigDir();
  writeProfileRoles(configDir, "default", {
    roles: {},
    agents: {},
    escalation: [],
    tools: { deny: ["gone_*", "exact"] },
  });
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: sessionAt(""),
  });
  const tools = makeTools(["gone_a", "gone_b", "exact", "kept", "gone"]);
  const kept = tools.kept;
  await handler({ sessionID: "ses_test", tools });
  assert.deepEqual(Object.keys(tools).sort(), ["gone", "kept"]);
  assert.equal(tools.kept, kept);
});

test("a missing roles.json is a silent no-op", async () => {
  const configDir = makeConfigDir();
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: sessionAt(""),
  });
  const tools = makeTools(["counsel_ask", "read"]);
  await handler({ sessionID: "ses_test", tools });
  assert.deepEqual(Object.keys(tools).sort(), ["counsel_ask", "read"]);
  assert.equal(loadDenyPatterns(configDir, "default"), null);
});

test("an empty deny list is a no-op", async () => {
  const configDir = makeConfigDir();
  writeProfileRoles(configDir, "default", {
    roles: {},
    agents: {},
    escalation: [],
    tools: { deny: [] },
  });
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: sessionAt(""),
  });
  const tools = makeTools(["counsel_ask", "read"]);
  await handler({ sessionID: "ses_test", tools });
  assert.deepEqual(Object.keys(tools).sort(), ["counsel_ask", "read"]);
});

test("malformed roles.json is a silent no-op and never throws", async () => {
  const configDir = makeConfigDir();
  writeRawProfileRoles(configDir, "default", "{ this is not json");
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: async () => {
      throw new Error("session lookup failed");
    },
  });
  const tools = makeTools(["counsel_ask", "read"]);
  await handler({ sessionID: "ses_test", tools });
  assert.deepEqual(Object.keys(tools).sort(), ["counsel_ask", "read"]);
  assert.equal(loadDenyPatterns(configDir, "default"), null);
});

test("a non-array deny value is a silent no-op", async () => {
  const configDir = makeConfigDir();
  writeProfileRoles(configDir, "default", {
    roles: {},
    agents: {},
    escalation: [],
    tools: { deny: "counsel_*" },
  });
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: sessionAt(""),
  });
  const tools = makeTools(["counsel_ask", "read"]);
  await handler({ sessionID: "ses_test", tools });
  assert.deepEqual(Object.keys(tools).sort(), ["counsel_ask", "read"]);
});

test("an unknown profile record falls through to the usable default profile", async () => {
  const configDir = makeConfigDir();
  writeProfileRoles(configDir, "default", {
    roles: {},
    agents: {},
    escalation: [],
    tools: { deny: ["gone_*"] },
  });
  writeState(configDir, ["global\tghost"]);
  const handler = createContextHandler({
    configDir,
    env: {},
    getSession: sessionAt(""),
  });
  const tools = makeTools(["gone_a", "kept"]);
  await handler({ sessionID: "ses_test", tools });
  assert.deepEqual(Object.keys(tools), ["kept"]);
});

test("deny entries that are not non-empty strings are ignored", () => {
  const configDir = makeConfigDir();
  writeProfileRoles(configDir, "default", {
    roles: {},
    agents: {},
    escalation: [],
    tools: { deny: ["gone_*", 7, null, ""] },
  });
  assert.deepEqual(loadDenyPatterns(configDir, "default"), ["gone_*"]);
});

test("setup registers one context hook and the cleanup disposes it", async () => {
  const registrations = [];
  let disposed = false;
  const ctx = {
    session: {
      hook: async (name, handler) => {
        registrations.push({ name, handler });
        return {
          dispose: async () => {
            disposed = true;
          },
        };
      },
      get: async () => ({ location: { directory: "" } }),
    },
  };
  const cleanup = await plugin.setup(ctx);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].name, "context");
  assert.equal(typeof registrations[0].handler, "function");
  await cleanup();
  assert.equal(disposed, true);
});
