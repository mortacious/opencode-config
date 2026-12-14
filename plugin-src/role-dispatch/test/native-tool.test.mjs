// Native tool discovery tests: subagent preference, task fallback, object
// registry tolerance, missing execute, and delegate input stripping.

import { test } from "node:test";
import assert from "node:assert/strict";

import { findNativeTool, stripDelegateInput } from "../src/native-tool.js";

function fakeTool(id, options) {
  return {
    id,
    name: id,
    input: { type: "object" },
    description: "fake " + id,
    ...(options === undefined ? {} : { options }),
    execute: async () => ({ content: "ok" }),
  };
}

test("findNativeTool returns the native options", () => {
  const options = { codemode: false, permission: "subagent" };
  const found = findNativeTool({ list: () => [fakeTool("subagent", options)] });
  assert.equal(found.id, "subagent");
  assert.deepEqual(found.options, options);
});

test("findNativeTool captures the native output schema", () => {
  const schema = {
    type: "object",
    properties: { task_id: { type: "string" } },
  };
  const withOutput = { ...fakeTool("subagent"), output: schema };
  const found = findNativeTool({ list: () => [withOutput] });
  assert.deepEqual(found.output, schema);

  const plain = findNativeTool({ list: () => [fakeTool("subagent")] });
  assert.equal(plain.output, undefined);
});

test("findNativeTool prefers subagent over task", () => {
  const editor = { list: () => [fakeTool("task"), fakeTool("subagent")] };
  const found = findNativeTool(editor);
  assert.equal(found.id, "subagent");
  assert.equal(typeof found.execute, "function");
});

test("findNativeTool falls back to task", () => {
  const found = findNativeTool({ list: () => [fakeTool("other"), fakeTool("task")] });
  assert.equal(found.id, "task");
});

test("findNativeTool returns null when neither exists", () => {
  assert.equal(findNativeTool({ list: () => [fakeTool("other")] }), null);
  assert.equal(findNativeTool({}), null);
  assert.equal(findNativeTool(null), null);
});

test("findNativeTool ignores entries without execute", () => {
  const broken = { id: "subagent", name: "subagent" };
  assert.equal(findNativeTool({ list: () => [broken] }), null);
});

test("findNativeTool tolerates object registry shapes", () => {
  const listed = { task: fakeTool("task") };
  assert.equal(findNativeTool({ list: () => listed }).id, "task");

  const tools = { subagent: fakeTool("subagent"), other: fakeTool("other") };
  assert.equal(findNativeTool({ tools }).id, "subagent");
});

test("stripDelegateInput removes role, unwraps the prompt, and keeps native fields", () => {
  const input = {
    role: "reviewer",
    agent: "worker",
    description: "do the thing",
    prompt: { text: "details" },
    background: true,
    workdir: "/tmp/work",
    sessionID: "ses_1",
    task_id: "task-1",
    extra: { nested: true },
  };
  const clean = stripDelegateInput(input);
  assert.equal("role" in clean, false);
  assert.deepEqual(clean, {
    agent: "worker",
    description: "do the thing",
    prompt: "details",
    background: true,
    workdir: "/tmp/work",
    sessionID: "ses_1",
    task_id: "task-1",
    extra: { nested: true },
  });
  assert.equal(input.role, "reviewer");
});

test("stripDelegateInput unwraps an object prompt and drops role", () => {
  assert.deepEqual(
    stripDelegateInput({ agent: "worker", description: "do", prompt: { text: "go" } }),
    { agent: "worker", description: "do", prompt: "go" },
  );
  assert.deepEqual(
    stripDelegateInput({ role: "reviewer", prompt: { text: "go" } }),
    { prompt: "go" },
  );
});

test("stripDelegateInput tolerates non-objects", () => {
  assert.deepEqual(stripDelegateInput(null), {});
  assert.deepEqual(stripDelegateInput("x"), {});
  assert.deepEqual(stripDelegateInput(["role"]), {});
});
