// notebook budget guard tests.
//
// The guard refuses write/edit/patch calls that would push a notebook file
// past its line budget or line-length limit, and the execute.after handler
// appends a CHANGELOG rotation hint without blocking. These tests cover the
// pure line/path helpers, the project budgets override, the wrapper against a
// fake ToolEditor, replay safety, the rotation hint, and the setup wiring, all
// against temp workspaces outside the repo.
//
// Run: node --test plugin-src/notebook/test/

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

import { Error as ToolError } from "@opencode/plugin/promise/tool";

import plugin from "../index.js";
import {
  WRAPPED_MARKER,
  checkEdit,
  checkPatch,
  checkWrite,
  countLines,
  createChangelogHintHandler,
  findLimit,
  installBudgetGuard,
  loadBudgetConfig,
  loadGuardConfig,
  loadProjectBudgets,
  longestLine,
  matchPath,
  parsePatch,
  relativePath,
} from "../lib/budget.js";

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
  const root = mkdtempSync(path.join(TMP_BASE, "notebook-budget-test-"));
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

// The project override lives beside the notebook records; makeProject already
// creates the lab-notebook/ directory for these keys.
function writeProjectOverride(project, value) {
  writeFileSync(
    path.join(project, "lab-notebook", ".notebook.json"),
    typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n",
  );
}

function makeProject(root, name, files = {}) {
  const project = path.join(root, name);
  mkdirSync(project, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(project, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return project;
}

function sessionAt(directory) {
  return async () => ({ location: { directory } });
}

// Minimal ToolEditor: list/get/update over a Map, with update on a missing id
// being a no-op (same silent behavior as the real one).
function makeEditor(tools) {
  const map = new Map(tools.map((tool) => [tool.id, tool]));
  const editor = {
    list: () => Array.from(map.values()),
    get: (id) => map.get(id),
    update: (id, update) => {
      const tool = map.get(id);
      if (!tool) return;
      update(tool);
    },
    add: () => {},
    remove: (id) => {
      map.delete(id);
    },
    namespace: () => {},
  };
  return { editor, map };
}

function fakeTool(execute, id, name = id) {
  return { id, name, input: {}, description: "fake tool", execute };
}

const QUIET = { warn: () => {} };

test("glob matching follows path segments and the most specific pattern wins", () => {
  assert.equal(
    matchPath("lab-notebook/experiments/*.md", "lab-notebook/experiments/EXP-1.md"),
    true,
  );
  assert.equal(
    matchPath("lab-notebook/experiments/*.md", "lab-notebook/experiments/sub/EXP-1.md"),
    false,
  );
  assert.equal(matchPath("lab-notebook/STATUS.md", "lab-notebook/STATUS.md"), true);
  assert.equal(matchPath("lab-notebook/STATUS.md", "lab-notebook/NOTES.md"), false);
  assert.equal(matchPath(".plans/*.md", ".plans/feature.md"), true);
  assert.equal(matchPath(".plans/*.md", "plans/feature.md"), false);

  const limits = { "lab-notebook/*.md": 40, "lab-notebook/STATUS.md": 12 };
  assert.deepEqual(findLimit(limits, "lab-notebook/STATUS.md"), {
    pattern: "lab-notebook/STATUS.md",
    limit: 12,
  });
  assert.deepEqual(findLimit(limits, "lab-notebook/NOTES.md"), {
    pattern: "lab-notebook/*.md",
    limit: 40,
  });
  assert.equal(findLimit(limits, "src/app.js"), null);
});

test("line counting treats a trailing newline as a terminator, not a new line", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\n"), 1);
  assert.equal(countLines("a\nb"), 2);
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines("\n"), 1);
  assert.equal(countLines("a\r\nb\r\n"), 2);
  assert.deepEqual(longestLine("ab\nabcd\nabc"), { number: 2, length: 4 });
  assert.equal(longestLine(""), null);
});

test("relativePath resolves relative and absolute paths inside the project only", () => {
  const directory = path.join(path.sep, "tmp", "opencode", "project");
  assert.equal(
    relativePath(directory, "lab-notebook/STATUS.md"),
    "lab-notebook/STATUS.md",
  );
  assert.equal(
    relativePath(directory, path.join(directory, "lab-notebook", "STATUS.md")),
    "lab-notebook/STATUS.md",
  );
  assert.equal(relativePath(directory, "../outside.md"), null);
  assert.equal(relativePath(directory, "."), null);
  assert.equal(relativePath("", "lab-notebook/STATUS.md"), null);
});

test("write line counts refuse over the limit and allow at or under it", () => {
  const config = {
    budgets: { "lab-notebook/STATUS.md": 4 },
    maxLineLength: {},
    changelogRotateAfterLines: null,
  };
  const expected =
    "budget: lab-notebook/STATUS.md would have 5 lines (limit 4). Condense, move detail into the owning record, or archive (skill notebook-rules).";
  assert.equal(checkWrite("lab-notebook/STATUS.md", "a\nb\nc\nd\n", config), null);
  // A trailing newline terminates the last line; it does not add one, so both
  // spellings of the same 5-line content give the same refusal.
  assert.equal(checkWrite("lab-notebook/STATUS.md", "a\nb\nc\nd\ne", config), expected);
  assert.equal(checkWrite("lab-notebook/STATUS.md", "a\nb\nc\nd\ne\n", config), expected);
});

test("edit arithmetic is current minus oldString plus newString", () => {
  const config = {
    budgets: { "lab-notebook/STATUS.md": 3 },
    maxLineLength: {},
    changelogRotateAfterLines: null,
  };
  assert.equal(
    checkEdit("lab-notebook/STATUS.md", "b\n", "B\n", "a\nb\nc\n", config),
    null,
    "3 - 1 + 1 = 3 lines",
  );
  assert.equal(
    checkEdit("lab-notebook/STATUS.md", "b\n", "B1\nB2\n", "a\nb\nc\n", config),
    "budget: lab-notebook/STATUS.md would have 4 lines (limit 3). Condense, move detail into the owning record, or archive (skill notebook-rules).",
  );
  assert.equal(
    checkEdit("lab-notebook/STATUS.md", "", "x\ny", "", { ...config, budgets: { "lab-notebook/STATUS.md": 2 } }),
    null,
    "missing file starts at zero lines",
  );
});

test("maxLineLength refuses an introduced over-long line and names file and limit", () => {
  const config = {
    budgets: {},
    maxLineLength: { "lab-notebook/STATUS.md": 20 },
    changelogRotateAfterLines: null,
  };
  assert.equal(checkWrite("lab-notebook/STATUS.md", "short\n", config), null);
  assert.equal(
    checkWrite("lab-notebook/STATUS.md", "x".repeat(21) + "\n", config),
    "budget: lab-notebook/STATUS.md line 1 has 21 characters (limit 20). Condense the line (skill notebook-rules).",
  );
  assert.equal(
    checkEdit("lab-notebook/STATUS.md", "short", "y".repeat(21), "short\n", config),
    "budget: lab-notebook/STATUS.md line 1 has 21 characters (limit 20). Condense the line (skill notebook-rules).",
  );
});

test("installBudgetGuard refuses an over-budget write and passes an unmatched path", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project");
  writeConfig(root, {
    budgets: { "lab-notebook/STATUS.md": 4 },
    maxLineLength: { "lab-notebook/STATUS.md": 20 },
    changelogRotateAfterLines: 5,
  });
  const calls = [];
  const tool = fakeTool(async (input) => {
    calls.push(input);
    return { content: "ok" };
  }, "write");
  const { editor } = makeEditor([tool]);
  const outcome = installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });
  assert.deepEqual(outcome.wrapped, ["write"]);

  await assert.rejects(
    editor
      .get("write")
      .execute(
        { path: "lab-notebook/STATUS.md", content: "a\nb\nc\nd\ne\n" },
        { sessionID: "ses_test" },
      ),
    (err) => {
      assert.ok(err instanceof ToolError, "refusal is Tool.Error");
      assert.equal(
        err.message,
        "budget: lab-notebook/STATUS.md would have 5 lines (limit 4). Condense, move detail into the owning record, or archive (skill notebook-rules).",
      );
      return true;
    },
  );
  assert.equal(calls.length, 0, "the original execute never ran");

  await editor
    .get("write")
    .execute({ path: "src/app.js", content: "x\n".repeat(500) }, { sessionID: "ses_test" });
  assert.equal(calls.length, 1, "an unmatched path passes through");
});

test("installBudgetGuard applies the edit arithmetic to the current file", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/STATUS.md": "a\nb\nc\n",
  });
  writeConfig(root, {
    budgets: { "lab-notebook/STATUS.md": 3 },
    maxLineLength: {},
  });
  const calls = [];
  const tool = fakeTool(async (input) => {
    calls.push(input);
    return { content: "ok" };
  }, "edit");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  await assert.rejects(
    editor
      .get("edit")
      .execute(
        {
          path: "lab-notebook/STATUS.md",
          oldString: "b\n",
          newString: "B1\nB2\n",
          replaceAll: false,
        },
        { sessionID: "ses_test" },
      ),
    /would have 4 lines \(limit 3\)/,
  );
  await editor
    .get("edit")
    .execute(
      {
        path: "lab-notebook/STATUS.md",
        oldString: "b\n",
        newString: "B\n",
        replaceAll: false,
      },
      { sessionID: "ses_test" },
    );
  assert.equal(calls.length, 1);
});

test("the wrapper is replay-safe: a second install does not stack", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project");
  writeConfig(root, { budgets: { "lab-notebook/STATUS.md": 4 } });
  let calls = 0;
  const tool = fakeTool(async () => {
    calls += 1;
    return { content: "ok" };
  }, "write");
  const { editor } = makeEditor([tool]);

  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  assert.equal(editor.get("write").execute[WRAPPED_MARKER], true);
  await editor
    .get("write")
    .execute({ path: "lab-notebook/STATUS.md", content: "a\nb\n" }, { sessionID: "ses_test" });
  assert.equal(calls, 1, "the original ran once, not once per install");
});

test("patch add-file sections are checked against the line budget", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project");
  writeConfig(root, {
    budgets: { "lab-notebook/experiments/*.md": 3 },
  });
  const tool = fakeTool(async () => ({ content: "ok" }), "patch");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  const patchText = [
    "*** Begin Patch",
    "*** Add File: lab-notebook/experiments/EXP-1.md",
    "+a",
    "+b",
    "+c",
    "+d",
    "*** End Patch",
  ].join("\n");
  await assert.rejects(
    editor.get("patch").execute({ patchText }, { sessionID: "ses_test" }),
    /would have 4 lines \(limit 3\)/,
  );

  const entry = parsePatch(patchText)[0];
  assert.equal(entry.kind, "add");
  assert.deepEqual(entry.content, ["a", "b", "c", "d"]);
  assert.equal(
    checkPatch("lab-notebook/experiments/EXP-1.md", entry, {
      budgets: { "lab-notebook/experiments/*.md": 4 },
      maxLineLength: {},
      changelogRotateAfterLines: null,
    }),
    null,
  );
});

test("execute.after appends a rotation hint to an over-long CHANGELOG", async () => {
  const root = makeRoot();
  const overLong = makeProject(root, "over", {
    "lab-notebook/CHANGELOG.md": "1\n2\n3\n4\n5\n6\n",
  });
  writeConfig(root, { changelogRotateAfterLines: 5 });
  const handler = createChangelogHintHandler({
    configDir: root,
    getSession: sessionAt(overLong),
  });

  const event = {
    tool: "write",
    status: "completed",
    sessionID: "ses_test",
    input: { path: "lab-notebook/CHANGELOG.md" },
    result: { content: "ok" },
  };
  await handler(event);
  assert.ok(event.result.content.startsWith("ok\n\n"));
  assert.ok(event.result.content.includes("rotate after 5"));
  assert.ok(event.result.content.includes("lab-notebook/CHANGELOG.md has 6 lines"));

  const short = makeProject(root, "short", {
    "lab-notebook/CHANGELOG.md": "1\n2\n3\n4\n5\n",
  });
  const shortHandler = createChangelogHintHandler({
    configDir: root,
    getSession: sessionAt(short),
  });
  const shortEvent = {
    tool: "edit",
    status: "completed",
    sessionID: "ses_test",
    input: { path: "lab-notebook/CHANGELOG.md" },
    result: { content: "ok" },
  };
  await shortHandler(shortEvent);
  assert.equal(shortEvent.result.content, "ok");

  // A failed call, another file, or an array result are left without a hint.
  const failed = {
    tool: "write",
    status: "error",
    sessionID: "ses_test",
    input: { path: "lab-notebook/CHANGELOG.md" },
    result: { content: "ok" },
  };
  await handler(failed);
  assert.equal(failed.result.content, "ok");

  const other = {
    tool: "write",
    status: "completed",
    sessionID: "ses_test",
    input: { path: "lab-notebook/STATUS.md" },
    result: { content: "ok" },
  };
  await handler(other);
  assert.equal(other.result.content, "ok");
});

test("a missing or malformed config and an unrelated session path are no-ops", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project");
  let calls = 0;
  const tool = fakeTool(async () => {
    calls += 1;
    return { content: "ok" };
  }, "write");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: path.join(root, "no-config"),
    getSession: sessionAt(project),
    logger: QUIET,
  });
  await editor
    .get("write")
    .execute({ path: "lab-notebook/STATUS.md", content: "x\n".repeat(100) }, { sessionID: "ses_test" });
  assert.equal(calls, 1, "no config means no guard");

  writeConfig(root, "{ this is not json");
  assert.equal(loadBudgetConfig(root), null);
  const { editor: editor2 } = makeEditor([tool]);
  installBudgetGuard({
    editor: editor2,
    configDir: root,
    getSession: async () => {
      throw new Error("session lookup failed");
    },
    logger: QUIET,
  });
  await editor2
    .get("write")
    .execute({ path: "lab-notebook/STATUS.md", content: "x\n".repeat(100) }, {});
  assert.equal(calls, 2, "a failed session lookup is a no-op");
});

test("project budget overrides validate entries and keep the whole map", () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: {
        "lab-notebook/STATUS.md": 7,
        "lab-notebook/QUESTIONS.md": 0,
        "lab-notebook/": "many",
      },
      maxInjectedTokens: 500,
    }),
  });
  assert.deepEqual(loadProjectBudgets(project, () => {}), {
    "lab-notebook/STATUS.md": 7,
  });
  assert.equal(loadProjectBudgets(path.join(root, "absent"), () => {}), null);

  const badJson = makeProject(root, "bad-json", {
    "lab-notebook/.notebook.json": "{ not json",
  });
  assert.equal(loadProjectBudgets(badJson, () => {}), null);

  const noValid = makeProject(root, "no-valid", {
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: { "lab-notebook/STATUS.md": -1 },
    }),
  });
  assert.equal(loadProjectBudgets(noValid, () => {}), null);
});

test("the effective guard config keeps global limits and replaces budgets", () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: { "lab-notebook/STATUS.md": 9 },
    }),
  });
  writeConfig(root, {
    budgets: { ".plans/*.md": 3 },
    maxLineLength: { "lab-notebook/STATUS.md": 20 },
    changelogRotateAfterLines: 5,
  });
  assert.deepEqual(loadGuardConfig(root, project, () => {}), {
    budgets: { "lab-notebook/STATUS.md": 9 },
    maxLineLength: { "lab-notebook/STATUS.md": 20 },
    changelogRotateAfterLines: 5,
  });
  assert.deepEqual(loadGuardConfig(root, makeProject(root, "plain"), () => {}), {
    budgets: { ".plans/*.md": 3 },
    maxLineLength: { "lab-notebook/STATUS.md": 20 },
    changelogRotateAfterLines: 5,
  });
});

test("a project budgets override replaces the global map in the guard", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: { "lab-notebook/STATUS.md": 10 },
    }),
  });
  writeConfig(root, {
    budgets: { "lab-notebook/STATUS.md": 4, ".plans/*.md": 2 },
  });
  let calls = 0;
  const tool = fakeTool(async () => {
    calls += 1;
    return { content: "ok" };
  }, "write");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  await editor
    .get("write")
    .execute(
      { path: "lab-notebook/STATUS.md", content: "x\n".repeat(9) },
      { sessionID: "ses_test" },
    );
  assert.equal(calls, 1, "the override raises the limit");

  await editor
    .get("write")
    .execute(
      { path: ".plans/notes.md", content: "x\n".repeat(5) },
      { sessionID: "ses_test" },
    );
  assert.equal(calls, 2, "the override replaces the whole global budgets map");

  await assert.rejects(
    editor
      .get("write")
      .execute(
        { path: "lab-notebook/STATUS.md", content: "x\n".repeat(11) },
        { sessionID: "ses_test" },
      ),
    /would have 11 lines \(limit 10\)/,
  );
  assert.equal(calls, 2);
});

test("a project budgets override raises the edit limit", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/STATUS.md": "a\nb\nc\n",
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: { "lab-notebook/STATUS.md": 4 },
    }),
  });
  writeConfig(root, { budgets: { "lab-notebook/STATUS.md": 2 } });
  let calls = 0;
  const tool = fakeTool(async () => {
    calls += 1;
    return { content: "ok" };
  }, "edit");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  // Under the global limit of 2 this edit (4 lines) would be refused.
  await editor
    .get("edit")
    .execute(
      {
        path: "lab-notebook/STATUS.md",
        oldString: "b\n",
        newString: "B1\nB2\n",
        replaceAll: false,
      },
      { sessionID: "ses_test" },
    );
  assert.equal(calls, 1, "the override raises the edit limit");

  await assert.rejects(
    editor
      .get("edit")
      .execute(
        {
          path: "lab-notebook/STATUS.md",
          oldString: "b\n",
          newString: "B1\nB2\nB3\n",
          replaceAll: false,
        },
        { sessionID: "ses_test" },
      ),
    /would have 5 lines \(limit 4\)/,
  );
  assert.equal(calls, 1);
});

test("a project budgets override applies without global guard keys", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: { "lab-notebook/STATUS.md": 2 },
    }),
  });
  writeConfig(root, { alwaysLoad: [], injectFor: ["orchestrator"] });
  const tool = fakeTool(async () => ({ content: "ok" }), "write");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  await assert.rejects(
    editor
      .get("write")
      .execute(
        { path: "lab-notebook/STATUS.md", content: "a\nb\nc\n" },
        { sessionID: "ses_test" },
      ),
    /would have 3 lines \(limit 2\)/,
  );
});

test("a malformed project override falls back to the global budgets", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/.notebook.json": "{ not json",
  });
  writeConfig(root, { budgets: { "lab-notebook/STATUS.md": 2 } });
  let calls = 0;
  const tool = fakeTool(async () => {
    calls += 1;
    return { content: "ok" };
  }, "write");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  const overBudget = () =>
    editor
      .get("write")
      .execute(
        { path: "lab-notebook/STATUS.md", content: "a\nb\nc\n" },
        { sessionID: "ses_test" },
      );

  await assert.rejects(overBudget(), /would have 3 lines \(limit 2\)/);
  writeProjectOverride(project, { budgets: [] });
  await assert.rejects(overBudget(), /would have 3 lines \(limit 2\)/);
  writeProjectOverride(project, {
    budgets: { "lab-notebook/STATUS.md": "two" },
  });
  await assert.rejects(overBudget(), /would have 3 lines \(limit 2\)/);
  assert.equal(calls, 0, "the global map stays in force");
});

test("invalid entries in a project override are skipped", async () => {
  const root = makeRoot();
  const project = makeProject(root, "project", {
    "lab-notebook/.notebook.json": JSON.stringify({
      budgets: {
        "lab-notebook/STATUS.md": 6,
        "lab-notebook/QUESTIONS.md": 0,
        "lab-notebook/CLAIMS.md": "none",
      },
    }),
  });
  writeConfig(root, { budgets: { "lab-notebook/STATUS.md": 2 } });
  const tool = fakeTool(async () => ({ content: "ok" }), "write");
  const { editor } = makeEditor([tool]);
  installBudgetGuard({
    editor,
    configDir: root,
    getSession: sessionAt(project),
    logger: QUIET,
  });

  await editor
    .get("write")
    .execute(
      { path: "lab-notebook/STATUS.md", content: "x\n".repeat(5) },
      { sessionID: "ses_test" },
    );
  await editor
    .get("write")
    .execute(
      { path: "lab-notebook/QUESTIONS.md", content: "x\n".repeat(50) },
      { sessionID: "ses_test" },
    );
  await assert.rejects(
    editor
      .get("write")
      .execute(
        { path: "lab-notebook/STATUS.md", content: "x\n".repeat(7) },
        { sessionID: "ses_test" },
      ),
    /would have 7 lines \(limit 6\)/,
  );
});

test("setup registers the context hook, budget transform, and execute.after hint", async () => {
  const registrations = [];
  let disposed = 0;
  const registration = () => ({
    dispose: async () => {
      disposed += 1;
    },
  });
  const ctx = {
    session: {
      hook: async (name, handler) => {
        registrations.push({ kind: "session.hook", name, handler });
        return registration();
      },
      get: async () => ({ location: { directory: "" } }),
    },
    tool: {
      transform: async (callback) => {
        registrations.push({ kind: "tool.transform", callback });
        return registration();
      },
      hook: async (name, handler) => {
        registrations.push({ kind: "tool.hook", name, handler });
        return registration();
      },
    },
  };

  const cleanup = await plugin.setup(ctx);
  assert.equal(registrations.length, 3);
  assert.equal(registrations[0].name, "context");
  assert.equal(typeof registrations[1].callback, "function");
  assert.equal(registrations[2].kind, "tool.hook");
  assert.equal(registrations[2].name, "execute.after");
  assert.equal(typeof registrations[2].handler, "function");

  await cleanup();
  assert.equal(disposed, 3);
});
