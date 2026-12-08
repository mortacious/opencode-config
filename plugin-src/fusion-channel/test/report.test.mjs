// fusion-channel tests: report module (child -> orchestrator channel).
//
// Unit tests with a mocked ctx: drives createReportModule directly, plus one
// plugin-registration test asserting the report tool is the only thing the
// plugin registers.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

// Isolate the plugin log: test runs must never append to the live state
// file (~/.local/state/opencode/fusion-channel.log). lib/log.js reads this
// env var lazily on every log()/logFile() call. The temp dir is removed
// after the suite finishes (top-level after hook).
const TEST_LOG_DIR = mkdtempSync(path.join(os.tmpdir(), "fusion-channel-test-log-"));
process.env.FUSION_CHANNEL_LOG_FILE = path.join(TEST_LOG_DIR, "test.log");
// Report notifications append to the durable channel log; keep every suite on
// a temp file so tests never touch the live fusion-inbox.jsonl.
process.env.FUSION_CHANNEL_INBOX_FILE = path.join(TEST_LOG_DIR, "test-inbox.jsonl");
after(() => {
  try {
    rmSync(TEST_LOG_DIR, { recursive: true, force: true });
  } catch {
    // best effort
  }
});

import { createReportModule } from "../lib/report.js";
import channelPlugin from "../index.js";

function makeCtx(options = {}) {
  const calls = { prompts: [], gets: [] };
  const sessions = options.sessions || new Map();
  const ctx = {
    session: {
      prompt: async (input) => {
        if (options.failPrompt) throw new Error(options.failPrompt);
        calls.prompts.push(input);
      },
      get: async ({ sessionID }) => {
        calls.gets.push(sessionID);
        const info = sessions.get(sessionID);
        if (!info) throw new Error("session not found: " + sessionID);
        return info;
      },
    },
  };
  return { ctx, calls, sessions };
}

function childInfo(id, parentID, agent, time) {
  const info = { id, parentID, agent };
  if (time) info.time = time;
  return info;
}

function inboxDir() {
  return mkdtempSync(path.join(os.tmpdir(), "fusion-inbox-test-"));
}

function inboxLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

test("report tool: writes one inbox line and mirrors live to the parent", async () => {
  const dir = inboxDir();
  const inbox = path.join(dir, "state", "fusion-inbox.jsonl");
  const { ctx, calls, sessions } = makeCtx();
  sessions.set("ses_child", childInfo("ses_child", "ses_parent", "sidekick"));
  const report = createReportModule({ ctx, inboxPath: inbox });
  const res = await report.tools.report.execute(
    { message: "found a blocker: missing credentials", kind: "blocker", priority: "now" },
    { sessionID: "ses_child" },
  );
  assert.equal(calls.prompts.length, 1);
  assert.equal(calls.prompts[0].sessionID, "ses_parent");
  assert.equal(calls.prompts[0].delivery, "steer", "priority now delivers immediately");
  assert.equal(
    calls.prompts[0].text,
    "[report kind=blocker from=sidekick session=ses_child] found a blocker: missing credentials",
  );
  const lines = readFileSync(inbox, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(entry).sort(), [
    "agent",
    "fromSessionID",
    "kind",
    "message",
    "parentSessionID",
    "priority",
    "ts",
  ]);
  assert.equal(entry.parentSessionID, "ses_parent");
  assert.equal(entry.fromSessionID, "ses_child");
  assert.equal(entry.agent, "sidekick");
  assert.equal(entry.kind, "blocker");
  assert.equal(entry.priority, "now");
  assert.equal(entry.message, "found a blocker: missing credentials");
  assert.ok(!Number.isNaN(Date.parse(entry.ts)), "ts is an ISO timestamp");
  assert.deepEqual(res.metadata, {
    parentSessionID: "ses_parent",
    kind: "blocker",
    priority: "now",
    live: true,
  });
  rmSync(dir, { recursive: true, force: true });
});

test("report tool: defaults to note/next, queues, and never corrupts an existing inbox line", async () => {
  const dir = inboxDir();
  const inbox = path.join(dir, "fusion-inbox.jsonl");
  writeFileSync(inbox, '{"legacy":true}'); // deliberately no trailing newline
  const { ctx, calls, sessions } = makeCtx();
  sessions.set("ses_child", childInfo("ses_child", "ses_parent", "analyst"));
  const report = createReportModule({ ctx, inboxPath: inbox });
  const res = await report.tools.report.execute(
    { message: "the API was renamed" },
    { sessionID: "ses_child" },
  );
  assert.equal(calls.prompts[0].delivery, "queue", "priority next queues");
  assert.match(calls.prompts[0].text, /^\[report kind=note from=analyst session=ses_child\] /);
  assert.equal(res.metadata.kind, "note");
  assert.equal(res.metadata.priority, "next");
  const lines = readFileSync(inbox, "utf8").split("\n");
  assert.equal(lines[lines.length - 1], "", "file still ends with a newline");
  const entries = lines.filter((l) => l !== "");
  assert.equal(entries.length, 2);
  assert.deepEqual(JSON.parse(entries[0]), { legacy: true }, "existing line intact");
  const entry = JSON.parse(entries[1]);
  assert.equal(entry.kind, "note");
  assert.equal(entry.priority, "next");
  assert.equal(entry.agent, "analyst");
  rmSync(dir, { recursive: true, force: true });
});

test("report tool: a root session is told there is no orchestrator and nothing is sent", async () => {
  const dir = inboxDir();
  const inbox = path.join(dir, "fusion-inbox.jsonl");
  const { ctx, calls, sessions } = makeCtx();
  sessions.set("ses_root", { id: "ses_root", agent: "reviewer" });
  const report = createReportModule({ ctx, inboxPath: inbox });
  const res = await report.tools.report.execute(
    { message: "context" },
    { sessionID: "ses_root" },
  );
  assert.equal(calls.prompts.length, 0);
  assert.match(res.content, /no orchestrator parent/);
  assert.match(res.content, /not sent/);
  assert.equal(existsSync(inbox), false, "no inbox line without an orchestrator");
  rmSync(dir, { recursive: true, force: true });
});

test("report tool: live failure keeps the inbox line and reports inbox-only delivery", async () => {
  const dir = inboxDir();
  const inbox = path.join(dir, "fusion-inbox.jsonl");
  const { ctx, sessions } = makeCtx({ failPrompt: "parent session busy" });
  sessions.set("ses_child", childInfo("ses_child", "ses_parent", "sidekick"));
  const report = createReportModule({ ctx, inboxPath: inbox });
  const res = await report.tools.report.execute(
    { message: "still going", kind: "question", priority: "now" },
    { sessionID: "ses_child" },
  );
  assert.equal(res.metadata.live, false);
  assert.match(res.content, /inbox only/);
  assert.match(res.content, /parent session busy/);
  const lines = readFileSync(inbox, "utf8").trim().split("\n");
  assert.equal(lines.length, 1, "durable line survives the live failure");
  assert.equal(JSON.parse(lines[0]).kind, "question");
  rmSync(dir, { recursive: true, force: true });
});

// -------------------------------------------------- plugin registration

test("plugin registration: the report tool is the only registration", async () => {
  const commands = [];
  const disposed = [];
  const rpcRegistrations = [];
  const { ctx } = makeCtx();
  ctx.rpc = {
    register: async (definition, handlers) => {
      rpcRegistrations.push({ definition, handlers });
      return { dispose: async () => disposed.push("rpc") };
    },
  };
  ctx.command = {
    transform: async (callback) => {
      callback({ add: (definition) => commands.push(definition) });
      return { dispose: async () => disposed.push("command") };
    },
  };
  const tools = [];
  ctx.tool = {
    transform: async (callback) => {
      callback({ add: (definition) => tools.push(definition) });
      return { dispose: async () => disposed.push("tool") };
    },
  };

  const cleanup = await channelPlugin.setup(ctx);

  assert.deepEqual(tools.map((tool) => tool.name), ["report"], "exactly one tool");
  assert.equal(commands.length, 0, "no server command is registered");
  assert.equal(rpcRegistrations.length, 0, "no RPC is registered");

  await cleanup();
  assert.deepEqual(disposed, ["tool"], "the tool registration is disposed on teardown");
});
