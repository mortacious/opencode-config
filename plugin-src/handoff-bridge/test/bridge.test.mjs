// handoff-bridge tests: the handoff_start behavior against a fake context.
//
// No network, no real sessions: the fake session domain records every call
// and the tests assert the refusal and success paths, including the exact
// create/prompt inputs and the created session id reported back.

import { test } from "node:test";
import assert from "node:assert/strict";

import { handoffStart } from "../lib/bridge.ts";

const OPTIONS = {
  agent: "handoff",
  successorAgent: "orchestrator",
  titlePrefix: "Handoff: ",
};
const CONTEXT = { sessionID: "ses_old", agent: "handoff" };

function fakeCtx(overrides = {}) {
  const info = overrides.info ?? {
    agent: "handoff",
    location: { directory: "/repo" },
  };
  const calls = { get: [], create: [], prompt: [] };
  const ctx = {
    session: {
      async get(input) {
        calls.get.push(input);
        if (overrides.getError) throw overrides.getError;
        return info;
      },
      async create(input) {
        calls.create.push(input);
        if (overrides.createError) throw overrides.createError;
        return overrides.created ?? { id: "ses_new" };
      },
      async prompt(input) {
        calls.prompt.push(input);
        if (overrides.promptError) throw overrides.promptError;
        return {};
      },
    },
  };
  return { ctx, calls };
}

function run(args = {}) {
  const fake = fakeCtx(args.fake);
  return handoffStart({
    ctx: fake.ctx,
    options: args.options ?? OPTIONS,
    input: args.input ?? { summary: "Work in progress", title: "feat/x" },
    context: args.context ?? CONTEXT,
  }).then((result) => ({ result, calls: fake.calls }));
}

test("refuses a caller whose agent is not the configured agent", async () => {
  const { result, calls } = await run({
    fake: { info: { agent: "sidekick", location: { directory: "/repo" } } },
  });
  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /restricted to the handoff agent/);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.prompt.length, 0);
});

test("refuses without a caller session", async () => {
  const { result, calls } = await run({ context: {} });
  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /requires a session/);
  assert.equal(calls.get.length, 0);
  assert.equal(calls.create.length, 0);
});

test("refuses an empty summary", async () => {
  const { result, calls } = await run({ input: { summary: "   " } });
  assert.equal(result.metadata.ok, false);
  assert.equal(result.metadata.error, "invalid_input");
  assert.equal(calls.create.length, 0);
});

test("refuses a summary over 20000 characters", async () => {
  const { result, calls } = await run({ input: { summary: "x".repeat(20001) } });
  assert.equal(result.metadata.ok, false);
  assert.equal(result.metadata.error, "invalid_input");
  assert.equal(calls.create.length, 0);
});

test("creates a root session with the prefixed title, successor agent, and location", async () => {
  const { result, calls } = await run();
  assert.equal(result.metadata.ok, true);
  assert.equal(result.metadata.sessionID, "ses_new");
  assert.equal(calls.create.length, 1);
  const create = calls.create[0];
  assert.equal(create.title, "Handoff: feat/x");
  assert.equal(create.agent, "orchestrator");
  assert.deepEqual(create.location, { directory: "/repo" });
  assert.equal(Object.prototype.hasOwnProperty.call(create, "parentID"), false);
});

test("fails clearly when create returns no session id", async () => {
  const { result, calls } = await run({ fake: { created: {} } });
  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /session create returned no id/);
  assert.equal(calls.prompt.length, 0);
});

test("does not duplicate the title prefix from the caller title", async () => {
  const { result, calls } = await run({ input: { summary: "s", title: "Handoff: feat/x" } });
  assert.equal(result.metadata.ok, true);
  assert.equal(calls.create[0].title, "Handoff: feat/x");
});

test("falls back to the caller agent when successorAgent is unset", async () => {
  const { result, calls } = await run({
    options: { agent: "handoff", titlePrefix: "Handoff: " },
  });
  assert.equal(result.metadata.ok, true);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].agent, "handoff");
});

test("refuses an empty successor agent", async () => {
  const { result, calls } = await run({
    options: { agent: "handoff", successorAgent: "   ", titlePrefix: "Handoff: " },
  });
  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /cannot determine the successor agent/);
  assert.equal(calls.create.length, 0);
});

test("caps the title at 80 characters", async () => {
  const { result, calls } = await run({ input: { summary: "s", title: "t".repeat(120) } });
  assert.equal(result.metadata.ok, true);
  assert.equal(calls.create[0].title.length, 80);
});

test("queues the preamble as the first message with the summary and branch wording", async () => {
  const { calls } = await run({ input: { summary: "Completed the parser refactor" } });
  assert.equal(calls.prompt.length, 1);
  const prompt = calls.prompt[0];
  assert.equal(prompt.sessionID, "ses_new");
  assert.equal(prompt.delivery, "queue");
  assert.match(prompt.text, /## Handoff summary/);
  assert.match(prompt.text, /Completed the parser refactor/);
  assert.match(prompt.text, /git branch --show-current/);
  assert.match(prompt.text, /\.plans\//);
});

test("reports the created session when the first message fails", async () => {
  const { result } = await run({ fake: { promptError: new Error("inbox full") } });
  assert.equal(result.metadata.ok, false);
  assert.equal(result.metadata.sessionID, "ses_new");
  assert.equal(result.metadata.title, "Handoff: feat/x");
  assert.match(result.content, /created but the first message failed/);
  assert.match(result.content, /inbox full/);
});

test("returns an error when the caller session lookup throws", async () => {
  const { result, calls } = await run({ fake: { getError: new Error("not found") } });
  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /handoff_start failed: not found/);
  assert.equal(calls.create.length, 0);
});

test("reports a create failure without touching the prompt", async () => {
  const { result, calls } = await run({ fake: { createError: new Error("store down") } });
  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /handoff_start failed: store down/);
  assert.equal(calls.prompt.length, 0);
});
