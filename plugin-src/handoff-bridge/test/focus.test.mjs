// handoff-bridge tests: the TUI focus predicate.
//
// Pure predicate over the session.created event shapes: root-only, configured
// agent, configured title prefix, and optional directory match.

import { test } from "node:test";
import assert from "node:assert/strict";

import { focusOptions, shouldFocus } from "../lib/focus.ts";

const OPTIONS = {
  agent: "orchestrator",
  titlePrefix: "Handoff: ",
  directory: "/repo",
};

function event(overrides = {}) {
  return {
    type: "session.created",
    agent: "orchestrator",
    title: "Handoff: feat/x",
    location: { directory: "/repo" },
    ...overrides,
  };
}

test("rejects a child session event", () => {
  assert.equal(shouldFocus(event({ parentID: "ses_parent" }), OPTIONS), false);
});

test("rejects a different agent", () => {
  assert.equal(shouldFocus(event({ agent: "sidekick" }), OPTIONS), false);
});

test("rejects a title without the configured prefix", () => {
  assert.equal(shouldFocus(event({ title: "Other: feat/x" }), OPTIONS), false);
});

test("rejects a different workspace directory", () => {
  assert.equal(shouldFocus(event({ location: { directory: "/other" } }), OPTIONS), false);
});

test("focuses a matching root handoff event", () => {
  assert.equal(shouldFocus(event(), OPTIONS), true);
});

test("focuses when neither side carries a directory", () => {
  assert.equal(shouldFocus(event({ location: undefined }), { ...OPTIONS, directory: undefined }), true);
});

test("production options focus the orchestrator successor, not the hidden caller", () => {
  const options = focusOptions(
    { agent: "handoff", successorAgent: "orchestrator", titlePrefix: "Handoff: " },
    "/repo",
  );
  assert.equal(options.agent, "orchestrator");
  assert.equal(options.titlePrefix, "Handoff: ");
  assert.equal(options.directory, "/repo");
  assert.equal(shouldFocus(event(), options), true);
  assert.equal(shouldFocus(event({ agent: "handoff" }), options), false);
});

test("production options fall back to the caller agent when successorAgent is unset", () => {
  const options = focusOptions({ agent: "handoff", titlePrefix: "Handoff: " }, "/repo");
  assert.equal(options.agent, "handoff");
  assert.equal(shouldFocus(event({ agent: "handoff" }), options), true);
});

test("reads the V2 nested event shape", () => {
  const nested = {
    type: "session.created",
    location: { directory: "/repo" },
    data: {
      sessionID: "ses_new",
      agent: "orchestrator",
      title: "Handoff: feat/x",
      location: { directory: "/repo" },
    },
  };
  assert.equal(shouldFocus(nested, OPTIONS), true);
});

test("rejects a nested event whose parentID is set", () => {
  const nested = {
    type: "session.created",
    location: { directory: "/repo" },
    data: {
      sessionID: "ses_child",
      parentID: "ses_parent",
      agent: "orchestrator",
      title: "Handoff: feat/x",
    },
  };
  assert.equal(shouldFocus(nested, OPTIONS), false);
});
