// notebook plugin tests.
//
// The plugin injects a capped read-only snapshot of a project's
// lab-notebook/ records into the system context for the agents listed in
// notebook.json injectFor. These tests cover workspace detection, the
// include/exclude agent gate, the token cap, the mtime cache, the project
// override, malformed-config no-ops, and the hook registration/cleanup
// contract, all against temp workspaces outside the repo.
//
// Run: node --test plugin-src/notebook/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import plugin, {
  capSnapshot,
  createContextHandler,
  isSafeNotebookFile,
  loadConfig,
  renderSnapshot,
} from "../index.js";

const TMP_BASE = existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();

const HEADER =
  "Research notebook snapshot (read-only; owning records in lab-notebook/):";
const OVER_BUDGET = "notebook over budget: run consolidation";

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
  const root = mkdtempSync(path.join(TMP_BASE, "notebook-test-"));
  roots.push(root);
  return root;
}

function writeConfig(configDir, value) {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    path.join(configDir, "notebook.json"),
    typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n",
  );
}

function makeWorkspace(root, name, files = {}) {
  const workspace = path.join(root, name);
  const notebook = path.join(workspace, "lab-notebook");
  mkdirSync(notebook, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(notebook, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return workspace;
}

function sessionAt(directory) {
  return async () => ({ location: { directory } });
}

function makeHandler(root, workspace) {
  writeConfig(root, {
    alwaysLoad: ["STATUS.md"],
    injectFor: ["agent-a"],
    maxInjectedTokens: 2000,
  });
  return createContextHandler({
    configDir: root,
    getSession: sessionAt(workspace),
    log: () => {},
  });
}

test("a workspace with lab-notebook/ injects one read-only snapshot for an included agent", async () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", {
    "STATUS.md": "status body\n",
    "QUESTIONS.md": "question body\n",
  });
  writeConfig(root, {
    alwaysLoad: ["STATUS.md", "QUESTIONS.md"],
    injectFor: ["agent-a"],
  });
  const handler = createContextHandler({
    configDir: root,
    getSession: sessionAt(workspace),
    log: () => {},
  });

  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(event);

  assert.equal(event.system.length, 1);
  const part = event.system[0];
  assert.equal(part.type, "text");
  assert.equal(part.metadata.source, "notebook");
  assert.ok(part.text.startsWith(HEADER));
  assert.ok(part.text.includes("### STATUS.md\nstatus body"));
  assert.ok(part.text.includes("### QUESTIONS.md\nquestion body"));
  assert.ok(
    part.text.indexOf("### STATUS.md") < part.text.indexOf("### QUESTIONS.md"),
    "alwaysLoad order is preserved",
  );
});

test("an agent not listed in injectFor gets nothing", async () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", { "STATUS.md": "status\n" });
  const handler = makeHandler(root, workspace);

  const excluded = { agent: "agent-b", sessionID: "ses_test", system: [] };
  await handler(excluded);
  assert.deepEqual(excluded.system, []);

  const unknown = { agent: "", sessionID: "ses_test", system: [] };
  await handler(unknown);
  assert.deepEqual(unknown.system, []);
});

test("a workspace without lab-notebook/ gets nothing", async () => {
  const root = makeRoot();
  const workspace = path.join(root, "bare");
  mkdirSync(workspace, { recursive: true });
  const handler = makeHandler(root, workspace);

  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(event);
  assert.deepEqual(event.system, []);
});

test("a failed session lookup is a silent no-op", async () => {
  const root = makeRoot();
  writeConfig(root, {
    alwaysLoad: ["STATUS.md"],
    injectFor: ["agent-a"],
  });
  const handler = createContextHandler({
    configDir: root,
    getSession: async () => {
      throw new Error("session lookup failed");
    },
    log: () => {},
  });
  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(event);
  assert.deepEqual(event.system, []);
});

test("content under the cap is injected whole with no over-budget message", async () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", {
    "STATUS.md": "short status\n",
  });
  writeConfig(root, {
    alwaysLoad: ["STATUS.md"],
    injectFor: ["agent-a"],
    maxInjectedTokens: 2000,
  });
  const handler = createContextHandler({
    configDir: root,
    getSession: sessionAt(workspace),
    log: () => {},
  });
  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(event);
  assert.equal(event.system.length, 1);
  assert.ok(event.system[0].text.startsWith(HEADER));
  assert.ok(!event.system[0].text.includes(OVER_BUDGET));
});

test("over-cap content keeps the leading part, adds the marker, and never exceeds the cap", async () => {
  const root = makeRoot();
  const body = "x".repeat(4000) + "\n";
  const workspace = makeWorkspace(root, "project", { "STATUS.md": body });
  writeConfig(root, {
    alwaysLoad: ["STATUS.md"],
    injectFor: ["agent-a"],
    maxInjectedTokens: 40,
  });
  const handler = createContextHandler({
    configDir: root,
    getSession: sessionAt(workspace),
    log: () => {},
  });
  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(event);

  assert.equal(event.system.length, 1);
  const text = event.system[0].text;
  assert.ok(text.length <= 40 * 4, "text length " + text.length + " over cap");
  assert.ok(text.includes(OVER_BUDGET));
  assert.ok(text.startsWith(HEADER.slice(0, 20)), "leading content is kept");
});

test("capSnapshot never exceeds the cap, including a tiny cap", () => {
  const text = HEADER + "\n\n### STATUS.md\n" + "y".repeat(500);
  assert.equal(capSnapshot("small", 100), "small");
  for (const maxChars of [1, 4, 39, 40, 41, 120, 400]) {
    const capped = capSnapshot(text, maxChars);
    assert.ok(capped.length <= maxChars, "maxChars " + maxChars);
  }
});

test("the snapshot is cached per directory and re-read only when an mtime changes", async () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", {
    "STATUS.md": "version-one\n",
  });
  const handler = makeHandler(root, workspace);
  const statusFile = path.join(workspace, "lab-notebook", "STATUS.md");

  const first = { agent: "agent-a", sessionID: "ses_test", system: [] };
  // Pin the mtime to a deterministic instant so the cache key can be restored
  // exactly after a same-length rewrite below.
  const pinned = new Date(1700000000000);
  utimesSync(statusFile, pinned, pinned);
  await handler(first);
  assert.ok(first.system[0].text.includes("version-one"));

  // Same-length rewrite with the original mtime restored: the cache key is
  // unchanged, so the stale snapshot is served without a re-read.
  writeFileSync(statusFile, "version-two\n");
  utimesSync(statusFile, pinned, pinned);
  const second = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(second);
  assert.ok(second.system[0].text.includes("version-one"));
  assert.ok(!second.system[0].text.includes("version-two"));

  // A new mtime changes the key and forces a fresh read.
  writeFileSync(statusFile, "version-three\n");
  const changed = new Date(pinned.getTime() + 1000);
  utimesSync(statusFile, changed, changed);
  const third = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(third);
  assert.ok(third.system[0].text.includes("version-three"));
});

test("malformed config is a silent no-op", async () => {
  const cases = [
    "{ this is not json",
    JSON.stringify({ alwaysLoad: 7, injectFor: ["agent-a"] }),
    JSON.stringify({ alwaysLoad: ["../escape.md"], injectFor: ["agent-a"] }),
    JSON.stringify({ alwaysLoad: ["STATUS.md"], injectFor: "agent-a" }),
    JSON.stringify({ alwaysLoad: ["STATUS.md"], injectFor: ["agent-a"], maxInjectedTokens: 0 }),
  ];
  for (const config of cases) {
    const root = makeRoot();
    const workspace = makeWorkspace(root, "project", {
      "STATUS.md": "status\n",
    });
    writeConfig(root, config);
    const handler = createContextHandler({
      configDir: root,
      getSession: sessionAt(workspace),
      log: () => {},
    });
    const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
    await handler(event);
    assert.deepEqual(event.system, [], "config case: " + config);
    assert.equal(loadConfig(root), null);
  }
});

test("a project override replaces maxInjectedTokens and alwaysLoad and ignores unknown keys", async () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", {
    "STATUS.md": "global status\n",
    "QUESTIONS.md": "z".repeat(2000) + "\n",
  });
  writeConfig(root, {
    alwaysLoad: ["STATUS.md"],
    injectFor: ["agent-a"],
    maxInjectedTokens: 2000,
  });
  const overrideFile = path.join(workspace, "lab-notebook", ".notebook.json");
  writeFileSync(
    overrideFile,
    JSON.stringify({
      alwaysLoad: ["QUESTIONS.md"],
      maxInjectedTokens: 40,
      budgets: { "STATUS.md": 10 },
    }),
  );
  const logs = [];
  const handler = createContextHandler({
    configDir: root,
    getSession: sessionAt(workspace),
    log: (message) => logs.push(message),
  });

  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(event);
  assert.equal(event.system.length, 1);
  const text = event.system[0].text;
  assert.ok(text.includes("### QUESTIONS.md"));
  assert.ok(!text.includes("### STATUS.md"));
  assert.ok(text.length <= 40 * 4);
  assert.ok(text.includes(OVER_BUDGET));
  assert.ok(
    logs.some((line) => line.includes('key "budgets" is not supported')),
    "unknown override keys are logged",
  );
});

test("a malformed project override falls back to the global config", async () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", {
    "STATUS.md": "global status\n",
  });
  const handler = makeHandler(root, workspace);
  writeFileSync(
    path.join(workspace, "lab-notebook", ".notebook.json"),
    "{ broken",
  );
  const logs = [];
  const withLogs = createContextHandler({
    configDir: root,
    getSession: sessionAt(workspace),
    log: (message) => logs.push(message),
  });
  const event = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await withLogs(event);
  assert.equal(event.system.length, 1);
  assert.ok(event.system[0].text.includes("global status"));
  assert.ok(logs.some((line) => line.includes("not valid JSON")));

  // The first handler's cache is per instance, so the same setup without a
  // logger behaves identically.
  const quiet = { agent: "agent-a", sessionID: "ses_test", system: [] };
  await handler(quiet);
  assert.equal(quiet.system.length, 1);
});

test("isSafeNotebookFile keeps alwaysLoad inside lab-notebook/", () => {
  for (const name of [
    "STATUS.md",
    "findings/2026-01-01-result.md",
    "experiments/EXP-001-topic.md",
  ]) {
    assert.equal(isSafeNotebookFile(name), true, name);
  }
  for (const name of [
    "",
    "/etc/passwd",
    "../escape.md",
    "a/../b.md",
    "a/./b.md",
    "a//b.md",
    "a\\b.md",
    ".",
    7,
    null,
  ]) {
    assert.equal(isSafeNotebookFile(name), false, String(name));
  }
});

test("renderSnapshot skips missing files and returns empty when nothing is readable", () => {
  const root = makeRoot();
  const workspace = makeWorkspace(root, "project", {
    "STATUS.md": "status\n",
  });
  const notebook = path.join(workspace, "lab-notebook");
  const text = renderSnapshot(notebook, {
    alwaysLoad: ["MISSING.md", "STATUS.md"],
    maxTokens: 2000,
  });
  assert.ok(text.startsWith(HEADER));
  assert.ok(text.includes("### STATUS.md"));
  assert.ok(!text.includes("MISSING.md"));
  assert.equal(
    renderSnapshot(notebook, { alwaysLoad: ["MISSING.md"], maxTokens: 2000 }),
    "",
  );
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
