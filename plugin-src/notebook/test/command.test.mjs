// notebook /notebook command tests.
//
// The command parses "status" and "validate", reports each budgeted notebook
// file's line count (status), and runs the vendored structural validator
// (validate); the handler posts the reply as a synthetic session message and
// never raises. These tests cover the parser, the glob matcher and pattern
// expansion, the decision core against temp workspaces outside the repo, and
// the reply wrapper.
//
// Run: node --test plugin-src/notebook/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import plugin, {
  NOTEBOOK_COMMAND_USAGE,
  createNotebookCommand,
  expandPattern,
  matchGlob,
  parseNotebookCommand,
  runNotebookCommand,
} from "../index.js";

const TMP_BASE = existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();

// test -> notebook -> plugin-src -> config repo. The vendored validator lives
// under <config>/skills/, which is what the command reads in production.
const CONFIG_DIR = fileURLToPath(new URL("../../../", import.meta.url));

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
  const root = mkdtempSync(path.join(TMP_BASE, "notebook-command-test-"));
  roots.push(root);
  return root;
}

function writeFileAt(base, relPath, content) {
  const full = path.join(base, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function writeConfig(configDir, value) {
  writeFileAt(
    configDir,
    "notebook.json",
    typeof value === "string"
      ? value
      : JSON.stringify(value, null, 2) + "\n",
  );
}

function sessionAt(directory) {
  return async () => ({ location: { directory } });
}

// A project whose notebook has one over-budget and one within-budget file,
// plus the config that budgets them. The wildcard keys exercise the same
// expansion path as the shipped notebook.json while keeping the expected
// status reply independent of exact-path expansion.
function makeStatusProject(root) {
  const project = path.join(root, "project");
  writeFileAt(project, "lab-notebook/STATUS.md", "a\nb\nc\nd\ne\n");
  writeFileAt(project, "lab-notebook/experiments/EXP-001.md", "x\ny\nz\n");
  const configDir = path.join(root, "config");
  writeConfig(configDir, {
    budgets: {
      "lab-notebook/*.md": 4,
      "lab-notebook/experiments/*.md": 10,
    },
  });
  const expected = [
    "lab-notebook/STATUS.md: 5/4 lines OVER",
    "lab-notebook/experiments/EXP-001.md: 3/10 lines",
    "run /notebook validate for structure",
  ].join("\n");
  return { project, configDir, expected };
}

// A minimal notebook that passes the vendored validator under --strict: the
// required files, an empty claims table, and one completed experiment that the
// experiments README lists.
function makeValidProject(root) {
  const project = path.join(root, "project");
  for (const relative of [
    "lab-notebook/STATUS.md",
    "lab-notebook/QUESTIONS.md",
    "lab-notebook/PRIORITIES.md",
    "lab-notebook/CHANGELOG.md",
  ]) {
    writeFileAt(project, relative, "# Placeholder\n");
  }
  writeFileAt(
    project,
    "lab-notebook/CLAIMS.md",
    "# Publication claims\n\n" +
      "| ID | Role | Claim | Status | Evidence | Paper |\n" +
      "|---|---|---|---|---|---|\n",
  );
  writeFileAt(project, "lab-notebook/findings/README.md", "# Findings\n");
  writeFileAt(project, "lab-notebook/experiments/README.md", "# Experiments\n\n- [[EXP-001-example]]\n");
  writeFileAt(
    project,
    "lab-notebook/experiments/EXP-001-example.md",
    [
      "# EXP-001: Example",
      "",
      "**Status**: completed",
      "",
      "## Hypothesis",
      "",
      "Example.",
      "",
      "## Method",
      "",
      "Example.",
      "",
      "## Preregistered predictions (a priori)",
      "",
      "- **P1**: Example.",
      "",
      "## Decision rule (a priori)",
      "",
      "- **If P1 holds**: Continue.",
      "",
      "## Runs",
      "",
      "| Backend | Job ID |",
      "|---|---|",
      "| local | synthetic |",
      "",
      "## Results",
      "",
      "Example.",
      "",
      "### Outcomes against preregistered predictions",
      "",
      "| Prediction | Verdict |",
      "|---|---|",
      "| P1 | confirmed |",
      "",
      "## Conclusion",
      "",
      "Example.",
      "",
      "## Artifacts",
      "",
      "- `results/example.json`",
      "",
    ].join("\n"),
  );
  return project;
}

function python3Available() {
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("parseNotebookCommand accepts status and validate with or without the command name", () => {
  assert.equal(parseNotebookCommand("status"), "status");
  assert.equal(parseNotebookCommand("validate"), "validate");
  assert.equal(parseNotebookCommand("/notebook status"), "status");
  assert.equal(parseNotebookCommand("  /notebook validate  "), "validate");
  assert.equal(parseNotebookCommand("notebook validate"), "validate");

  for (const value of ["help", "/notebook open", "/notebook bogus"]) {
    assert.equal(parseNotebookCommand(value), null, value);
  }
});

test("matchGlob supports exact paths, **, and segment wildcards that never cross /", () => {
  assert.equal(matchGlob("lab-notebook/STATUS.md", "lab-notebook/STATUS.md"), true);
  assert.equal(matchGlob("lab-notebook/STATUS.md", "lab-notebook/NOTES.md"), false);

  assert.equal(matchGlob("lab-notebook/**", "lab-notebook/STATUS.md"), true);
  assert.equal(
    matchGlob("lab-notebook/**", "lab-notebook/experiments/EXP-001.md"),
    true,
  );
  assert.equal(matchGlob("lab-notebook/**", "src/STATUS.md"), false);

  assert.equal(matchGlob(".plans/*.md", ".plans/feature.md"), true);
  assert.equal(matchGlob(".plans/*.md", ".plans/sub/feature.md"), false);

  assert.equal(matchGlob("*", "STATUS.md"), true);
  assert.equal(matchGlob("*", "lab-notebook/STATUS.md"), false);
  assert.equal(
    matchGlob("lab-notebook/*.md", "lab-notebook/experiments/EXP-001.md"),
    false,
  );
});

test("expandPattern expands the literal prefix and returns matching relative paths", () => {
  const root = makeRoot();
  const project = path.join(root, "project");
  writeFileAt(project, "lab-notebook/STATUS.md", "status\n");
  writeFileAt(project, "lab-notebook/experiments/EXP-001.md", "experiment\n");

  assert.deepEqual(expandPattern(project, "lab-notebook/**").sort(), [
    "lab-notebook/STATUS.md",
    "lab-notebook/experiments/EXP-001.md",
  ]);
  assert.deepEqual(expandPattern(project, "lab-notebook/*.md"), [
    "lab-notebook/STATUS.md",
  ]);
  assert.deepEqual(expandPattern(project, "lab-notebook/experiments/*.md"), [
    "lab-notebook/experiments/EXP-001.md",
  ]);
  assert.deepEqual(expandPattern(project, "missing/**"), []);
});

test("status reports budgeted line counts and marks an over-budget file", async () => {
  const root = makeRoot();
  const { project, configDir, expected } = makeStatusProject(root);

  const text = await runNotebookCommand("status", {
    configDir,
    getSession: sessionAt(project),
    sessionID: "ses_test",
  });

  assert.equal(text, expected);
  assert.ok(text.includes("lab-notebook/STATUS.md: 5/4 lines OVER"));
  assert.ok(text.endsWith("run /notebook validate for structure"));
});

test("a missing notebook or an unknown action returns a short message", async () => {
  const root = makeRoot();
  const bare = path.join(root, "bare");
  mkdirSync(bare, { recursive: true });

  assert.equal(
    await runNotebookCommand("status", {
      configDir: path.join(root, "config"),
      getSession: sessionAt(bare),
      sessionID: "ses_test",
    }),
    "no lab-notebook/ in this project",
  );

  assert.equal(
    await runNotebookCommand("/notebook open", {
      configDir: path.join(root, "config"),
      getSession: sessionAt(bare),
      sessionID: "ses_test",
    }),
    NOTEBOOK_COMMAND_USAGE,
  );
});

test("validate runs the vendored validator on a valid notebook", async (t) => {
  if (!python3Available()) {
    t.skip("python3 unavailable; skipping the validate execution case");
    return;
  }
  const root = makeRoot();
  const project = makeValidProject(root);

  const text = await runNotebookCommand("validate", {
    configDir: CONFIG_DIR,
    getSession: sessionAt(project),
    sessionID: "ses_test",
  });

  assert.match(text, /^notebook validate: exit 0/);
  assert.ok(text.includes("Notebook structure valid"));
});

test("createNotebookCommand replies with the synthetic message and swallows a reply failure", async () => {
  const root = makeRoot();
  const { project, configDir, expected } = makeStatusProject(root);

  const replies = [];
  const execute = createNotebookCommand({
    configDir,
    getSession: sessionAt(project),
    reply: async (message) => {
      replies.push(message);
    },
    log: () => {},
  });
  await execute({ sessionID: "ses_test", prompt: { text: "status" } });
  assert.deepEqual(replies, [{ sessionID: "ses_test", text: expected }]);

  const logs = [];
  const failing = createNotebookCommand({
    configDir,
    getSession: sessionAt(project),
    reply: async () => {
      throw new Error("synthetic injection failed");
    },
    log: (message) => logs.push(message),
  });
  await failing({ sessionID: "ses_test", prompt: { text: "status" } });
  assert.deepEqual(logs, ["command feedback failed: synthetic injection failed"]);
});

test("setup registers /notebook through the command transform and cleanup disposes it", async () => {
  const root = makeRoot();
  const project = path.join(root, "bare");
  mkdirSync(project, { recursive: true });
  const added = [];
  const synthetic = [];
  let disposed = 0;
  const registration = () => ({
    dispose: async () => {
      disposed += 1;
    },
  });
  const ctx = {
    session: {
      hook: async () => registration(),
      get: async () => ({ location: { directory: project } }),
      synthetic: async (message) => {
        synthetic.push(message);
      },
    },
    tool: {
      transform: async () => registration(),
      hook: async () => registration(),
    },
    command: {
      transform: async (callback) => {
        callback({ add: (definition) => added.push(definition) });
        return registration();
      },
    },
  };

  const cleanup = await plugin.setup(ctx);
  assert.equal(added.length, 1);
  const command = added[0];
  assert.equal(command.name, "notebook");
  assert.equal(command.description, "Notebook status and structural validation.");
  assert.equal(typeof command.execute, "function");

  await command.execute({
    sessionID: "ses_test",
    prompt: { text: "/notebook status" },
    delivery: {},
  });
  assert.deepEqual(synthetic, [
    {
      sessionID: "ses_test",
      text: "no lab-notebook/ in this project",
      description: "notebook command",
      resume: false,
    },
  ]);

  await cleanup();
  assert.equal(disposed, 4);
});
