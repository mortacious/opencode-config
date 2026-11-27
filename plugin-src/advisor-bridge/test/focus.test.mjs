// advisor-bridge tests: pure focus filter for the TUI half.
//
// The filter decides whether a session.created event should focus the fixed
// advisor tab. Tests feed plain event payloads; no TUI imports are involved.

import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_TITLE_PREFIX } from "../lib/defaults.js";
import { shouldFocusSession } from "../lib/focus.js";

const TITLE_PREFIX = "Advisor: ";
const AGENT = "advisor";

function createdEvent({ type = "session.created", data } = {}) {
  return {
    id: "evt_1",
    created: 1,
    type,
    durable: { aggregateID: "ses_advisor_1", seq: 1, version: 1 },
    data: {
      sessionID: "ses_advisor_1",
      projectID: "proj_1",
      location: { directory: "/tmp/project" },
      slug: "advisor-transport-choice",
      title: "Advisor: Transport choice",
      agent: "advisor",
      version: "1",
      ...data,
    },
  };
}

test("a root session with the matching title prefix and agent passes", () => {
  assert.equal(shouldFocusSession(createdEvent(), TITLE_PREFIX, AGENT), true);
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { parentID: null } }),
      TITLE_PREFIX,
      AGENT,
    ),
    true,
  );
});

test("a child session never passes", () => {
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { parentID: "ses_parent" } }),
      TITLE_PREFIX,
      AGENT,
    ),
    false,
  );
});

test("a title with another prefix fails", () => {
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { title: "Orchestrator: Transport choice" } }),
      TITLE_PREFIX,
      AGENT,
    ),
    false,
  );
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { title: undefined } }),
      TITLE_PREFIX,
      AGENT,
    ),
    false,
  );
});

test("a different or missing agent fails", () => {
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { agent: "sidekick" } }),
      TITLE_PREFIX,
      AGENT,
    ),
    false,
  );
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { agent: undefined } }),
      TITLE_PREFIX,
      AGENT,
    ),
    false,
  );
  assert.equal(
    shouldFocusSession(createdEvent(), TITLE_PREFIX, "sidekick"),
    false,
  );
  assert.equal(shouldFocusSession(createdEvent(), TITLE_PREFIX, ""), false);
});

test("the shared default title prefix matches the filter", () => {
  assert.equal(DEFAULT_TITLE_PREFIX, "Advisor: ");
  assert.equal(
    shouldFocusSession(
      createdEvent({ data: { title: DEFAULT_TITLE_PREFIX + "Transport choice" } }),
      DEFAULT_TITLE_PREFIX,
      AGENT,
    ),
    true,
  );
});

test("a non-session.created event fails", () => {
  assert.equal(
    shouldFocusSession(
      createdEvent({ type: "session.updated" }),
      TITLE_PREFIX,
      AGENT,
    ),
    false,
  );
  assert.equal(shouldFocusSession(null, TITLE_PREFIX, AGENT), false);
  assert.equal(shouldFocusSession({ data: {} }, TITLE_PREFIX, AGENT), false);
});
