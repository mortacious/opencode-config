// subagent-view tests: the in-memory subagent tracker.
//
// Pure unit tests: drive createSubagentTracker directly with the event shapes
// the runtime emits (2.3.2 verified): session.created resolves its info as
// `properties.info ?? data.info ?? data`, run-state and delete events carry
// the session id flat. A fixed clock covers the startedAt fallback chain.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createSubagentTracker, subagentRowFromSession } from "../tracker.ts";

const FIXED_ISO = "2026-01-01T00:00:00.000Z";
const fixedNow = () => new Date(FIXED_ISO);

// Controllable clock for finishedAt transitions.
function makeClock(startMs = 0) {
  let current = startMs;
  return {
    now: () => new Date(current),
    set: (ms) => {
      current = ms;
    },
  };
}

function makeTracker() {
  return createSubagentTracker({ now: fixedNow });
}

// session.created with the legacy nested info object.
function createdProps(id, parentID, extra = {}) {
  return {
    type: "session.created",
    properties: { info: { id, parentID, ...extra } },
  };
}

// session.created with info nested under data.
function createdDataInfo(id, parentID, extra = {}) {
  return {
    type: "session.created",
    data: { info: { id, parentID, ...extra } },
  };
}

// session.created with a flat v2 data object.
function createdFlat(sessionID, parentID, extra = {}) {
  return {
    type: "session.created",
    data: { sessionID, parentID, ...extra },
  };
}

// session.shell.*: session id flat, the shell record under data.shell.id.
function shellStarted(sessionID, shellID) {
  return { type: "session.shell.started", data: { sessionID, shell: { id: shellID } } };
}

function shellEnded(sessionID, shellID) {
  return { type: "session.shell.ended", data: { sessionID, shell: { id: shellID } } };
}

// One experimental.idle background entry (shell kind).
function backgroundEntry(sessionID, command = "npm test") {
  return { kind: "shell", sessionID, shellID: "sh_1", command };
}

test("session.created: all observed shapes produce the same row", () => {
  const tracker = makeTracker();
  tracker.handleEvent(
    createdProps("ses_a", "P", {
      agent: "analyst",
      title: "find X",
      time: { created: 1000 },
    })
  );
  tracker.handleEvent(createdDataInfo("ses_b", "P", { time: { created: 2000 } }));
  tracker.handleEvent(createdFlat("ses_c", "P", { time: { created: 3000 } }));

  assert.deepEqual(tracker.list("P"), [
    {
      sessionID: "ses_c",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:03.000Z",
    },
    {
      sessionID: "ses_b",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:02.000Z",
    },
    {
      sessionID: "ses_a",
      agent: "analyst",
      title: "find X",
      status: "idle",
      startedAt: "1970-01-01T00:00:01.000Z",
    },
  ]);
});

test("session.created: missing session id or parentID is ignored", () => {
  const tracker = makeTracker();
  tracker.handleEvent({ type: "session.created", properties: { info: { parentID: "P" } } });
  tracker.handleEvent({ type: "session.created", properties: { info: { id: "ses_a" } } });
  tracker.handleEvent({ type: "session.created" });
  assert.deepEqual(tracker.list("P"), []);
  assert.deepEqual(tracker.list(""), []);
});

test("run transitions: execution.started running, idle family idle", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_run", "P", { time: { created: 1000 } }));
  [ "ses_idle", "ses_ok", "ses_fail", "ses_stop" ].forEach((id, index) => {
    tracker.handleEvent(createdProps(id, "P", { time: { created: 2000 + index } }));
  });

  const statusOf = (sessionID) =>
    tracker.list("P").find((row) => row.sessionID === sessionID);

  assert.equal(statusOf("ses_run").status, "idle");

  tracker.handleEvent({
    type: "session.execution.started",
    data: { sessionID: "ses_run" },
  });
  assert.equal(statusOf("ses_run").status, "running");

  tracker.handleEvent({ type: "session.idle", properties: { sessionID: "ses_idle" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_ok" } });
  tracker.handleEvent({ type: "session.succeeded", data: { sessionID: "ses_ok" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_fail" } });
  tracker.handleEvent({ type: "session.failed", data: { sessionID: "ses_fail" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_stop" } });
  tracker.handleEvent({ type: "session.interrupted", data: { sessionID: "ses_stop" } });

  for (const id of ["ses_idle", "ses_ok", "ses_fail", "ses_stop"]) {
    assert.equal(statusOf(id).status, "idle", id + " should be idle");
  }
  assert.equal(statusOf("ses_run").status, "running");
});

test("run transitions: events for untracked sessions are ignored", () => {
  const tracker = makeTracker();
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_x" } });
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_x" } });
  tracker.handleEvent({ type: "session.deleted", data: { sessionID: "ses_x" } });
  assert.deepEqual(tracker.list("P"), []);
});

test("run transitions: terminal execution.* spellings also settle idle", () => {
  const tracker = makeTracker();
  const types = [
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
  ];
  types.forEach((type, index) => {
    const id = "ses_t" + index;
    tracker.handleEvent(createdProps(id, "P", { time: { created: 1000 + index } }));
    tracker.handleEvent({ type: "session.execution.started", data: { sessionID: id } });
    tracker.handleEvent({ type, data: { sessionID: id } });
  });
  for (const row of tracker.list("P")) assert.equal(row.status, "idle");
});

test("shells: a started shell turns an idle execution into waiting", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_shell", "P", { time: { created: 1000 } }));
  const statusOf = () => tracker.list("P")[0].status;

  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_shell" } });
  tracker.handleEvent(shellStarted("ses_shell", "sh_1"));
  assert.equal(statusOf(), "running");
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_shell" } });
  assert.equal(statusOf(), "waiting");
});

test("shells: an ended shell returns the row to idle", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_shell", "P", { time: { created: 1000 } }));
  const statusOf = () => tracker.list("P")[0].status;

  tracker.handleEvent(shellStarted("ses_shell", "sh_1"));
  assert.equal(statusOf(), "waiting");
  tracker.handleEvent(shellEnded("ses_shell", "sh_1"));
  assert.equal(statusOf(), "idle");
});

test("run transitions: execution idle with no shells is idle", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_plain", "P", { time: { created: 1000 } }));
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_plain" } });
  assert.equal(tracker.list("P")[0].status, "running");
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_plain" } });
  assert.equal(tracker.list("P")[0].status, "idle");
});

test("shells: two shells, one ended stays waiting until both end", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_two", "P", { time: { created: 1000 } }));
  tracker.handleEvent(shellStarted("ses_two", "sh_a"));
  tracker.handleEvent(shellStarted("ses_two", "sh_b"));
  assert.equal(tracker.list("P")[0].status, "waiting");
  tracker.handleEvent(shellEnded("ses_two", "sh_a"));
  assert.equal(tracker.list("P")[0].status, "waiting");
  tracker.handleEvent(shellEnded("ses_two", "sh_b"));
  assert.equal(tracker.list("P")[0].status, "idle");
});

test("shells: ending an unknown shell id is a no-op", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_unk", "P", { time: { created: 1000 } }));
  tracker.handleEvent(shellStarted("ses_unk", "sh_known"));
  tracker.handleEvent(shellEnded("ses_unk", "sh_other"));
  assert.equal(tracker.list("P")[0].status, "waiting");
});

test("shells: shell events for an untracked session are dropped", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_live", "P", { time: { created: 1000 } }));
  tracker.handleEvent(shellStarted("ses_ghost", "sh_1"));
  tracker.handleEvent(shellEnded("ses_ghost", "sh_1"));
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_live"]
  );
  assert.equal(tracker.list("P")[0].status, "idle");
});

test("run transitions: execution.started -> shell.started -> shell.ended -> idle", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_seq", "P", { time: { created: 1000 } }));
  const statusOf = () => tracker.list("P")[0].status;

  assert.equal(statusOf(), "idle");
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_seq" } });
  assert.equal(statusOf(), "running");
  tracker.handleEvent(shellStarted("ses_seq", "sh_1"));
  assert.equal(statusOf(), "running");
  tracker.handleEvent(shellEnded("ses_seq", "sh_1"));
  assert.equal(statusOf(), "running");
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_seq" } });
  assert.equal(statusOf(), "idle");
});

test("session.deleted removes the row; siblings survive", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_a", "P", { time: { created: 1000 } }));
  tracker.handleEvent(createdProps("ses_b", "P", { time: { created: 2000 } }));
  tracker.handleEvent({ type: "session.deleted", data: { sessionID: "ses_a" } });
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_b"]
  );
  // A duplicate/unknown delete is a no-op.
  tracker.handleEvent({ type: "session.deleted", properties: { sessionID: "ses_a" } });
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_b"]
  );
});

test("list: direct children only, running first, then idle by newest start", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_idle_late", "P", { time: { created: 3000 } }));
  tracker.handleEvent(createdProps("ses_idle_early", "P", { time: { created: 1000 } }));
  tracker.handleEvent(createdProps("ses_run_late", "P", { time: { created: 4000 } }));
  tracker.handleEvent(createdProps("ses_run_early", "P", { time: { created: 2000 } }));
  tracker.handleEvent(createdProps("ses_other", "Q", { time: { created: 500 } }));

  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_run_late" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_run_early" } });

  assert.deepEqual(
    tracker.list("P").map((row) => [row.sessionID, row.status]),
    [
      ["ses_run_early", "running"],
      ["ses_run_late", "running"],
      ["ses_idle_late", "idle"],
      ["ses_idle_early", "idle"],
    ]
  );
  assert.deepEqual(
    tracker.list("Q").map((row) => row.sessionID),
    ["ses_other"]
  );
  assert.deepEqual(tracker.list("unknown"), []);
});

test("list: equal startedAt falls back to insertion order", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_b", "P", { time: { created: 1000 } }));
  tracker.handleEvent(createdProps("ses_a", "P", { time: { created: 1000 } }));
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_b", "ses_a"]
  );
});

test("list: returned rows are copies, not live tracker state", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_a", "P", { time: { created: 1000 } }));
  const first = tracker.list("P");
  first[0].status = "running";
  first[0].agent = "mutated";
  assert.deepEqual(tracker.list("P"), [
    {
      sessionID: "ses_a",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:01.000Z",
    },
  ]);
});

test("startedAt: session time.created, then event created, then the clock", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_time", "P", { time: { created: 1234 } }));
  tracker.handleEvent({
    type: "session.created",
    created: 5678,
    properties: { info: { id: "ses_event", parentID: "P" } },
  });
  tracker.handleEvent(createdProps("ses_now", "P"));

  const rows = tracker.list("P");
  const startedAtOf = (sessionID) =>
    rows.find((row) => row.sessionID === sessionID).startedAt;
  assert.equal(startedAtOf("ses_time"), new Date(1234).toISOString());
  assert.equal(startedAtOf("ses_event"), new Date(5678).toISOString());
  assert.equal(startedAtOf("ses_now"), FIXED_ISO);
});

test("malformed events never throw and never mutate state", () => {
  const tracker = makeTracker();
  tracker.handleEvent(null);
  tracker.handleEvent(undefined);
  tracker.handleEvent({});
  tracker.handleEvent({ type: 42 });
  tracker.handleEvent({ type: "session.created", properties: "nope", data: 7 });
  tracker.handleEvent(createdProps("ses_a", "P", { time: { created: "not-a-date" } }));
  const rows = tracker.list("P");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].startedAt, FIXED_ISO);
});

test("subagentRowFromSession: maps a store record with fallbacks", () => {
  assert.deepEqual(
    subagentRowFromSession({
      id: "ses_1",
      parentID: "P",
      agent: "analyst",
      title: "find X",
      time: { created: 1000 },
    }),
    {
      sessionID: "ses_1",
      parentID: "P",
      agent: "analyst",
      title: "find X",
      status: "idle",
      startedAt: "1970-01-01T00:00:01.000Z",
    }
  );

  // sessionID field, missing agent/title/time: fallbacks plus the clock.
  assert.deepEqual(
    subagentRowFromSession({ sessionID: "ses_2", parentID: "P" }, { now: fixedNow }),
    {
      sessionID: "ses_2",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: FIXED_ISO,
    }
  );

  // Unusable records never produce a row.
  assert.equal(subagentRowFromSession(null), null);
  assert.equal(subagentRowFromSession("nope"), null);
  assert.equal(subagentRowFromSession({ parentID: "P" }), null);
  assert.equal(subagentRowFromSession({ id: "ses_3" }), null);
});

test("seed: inserts missing rows and preserves an already running row", () => {
  const tracker = makeTracker();
  tracker.handleEvent(
    createdProps("ses_live", "P", {
      agent: "analyst",
      title: "live",
      time: { created: 1000 },
    })
  );
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_live" } });

  tracker.seed([
    {
      sessionID: "ses_live",
      parentID: "P",
      agent: "other",
      title: "stale",
      status: "idle",
      startedAt: "1970-01-01T00:00:00.500Z",
    },
    {
      sessionID: "ses_seeded",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:02.000Z",
    },
  ]);

  const rows = tracker.list("P");
  assert.equal(rows.length, 2);
  const live = rows.find((row) => row.sessionID === "ses_live");
  assert.equal(live.status, "running");
  assert.equal(live.agent, "analyst");
  assert.equal(live.title, "live");
  assert.equal(live.startedAt, "1970-01-01T00:00:01.000Z");
  const seeded = rows.find((row) => row.sessionID === "ses_seeded");
  assert.equal(seeded.status, "idle");
});

test("seed: repeated seeds never multiply or reorder rows", () => {
  const tracker = makeTracker();
  const seededRow = {
    sessionID: "ses_seeded",
    parentID: "P",
    agent: "unknown",
    title: "",
    status: "idle",
    startedAt: "1970-01-01T00:00:02.000Z",
  };
  tracker.seed([seededRow]);
  tracker.seed([
    seededRow,
    { ...seededRow, startedAt: "1970-01-01T00:00:09.000Z", title: "new" },
  ]);
  const rows = tracker.list("P");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].startedAt, "1970-01-01T00:00:02.000Z");
  assert.equal(rows[0].title, "");
});

test("seed: seeded rows order with event rows, running first then idle newest start", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_event_idle", "P", { time: { created: 5000 } }));
  tracker.seed([
    {
      sessionID: "ses_seed_early",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:01.000Z",
    },
    {
      sessionID: "ses_seed_late",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:03.000Z",
    },
  ]);
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_event_idle" } });

  assert.deepEqual(
    tracker.list("P").map((row) => [row.sessionID, row.status]),
    [
      ["ses_event_idle", "running"],
      ["ses_seed_late", "idle"],
      ["ses_seed_early", "idle"],
    ]
  );
});

test("seed: rows for other parents stay out of list()", () => {
  const tracker = makeTracker();
  tracker.seed([
    {
      sessionID: "ses_p",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: FIXED_ISO,
    },
    {
      sessionID: "ses_q",
      parentID: "Q",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: FIXED_ISO,
    },
  ]);
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_p"]
  );
  assert.deepEqual(
    tracker.list("Q").map((row) => row.sessionID),
    ["ses_q"]
  );
});

test("event on a seeded row updates its status", () => {
  const tracker = makeTracker();
  tracker.seed([
    {
      sessionID: "ses_seeded",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: FIXED_ISO,
    },
  ]);
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_seeded" } });
  assert.equal(tracker.list("P")[0].status, "running");
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_seeded" } });
  assert.equal(tracker.list("P")[0].status, "idle");
});

test("noteBackground: background work makes a non-running row waiting", () => {
  const clock = makeClock(1000);
  const tracker = createSubagentTracker({ now: clock.now });
  tracker.handleEvent(createdProps("ses_bg", "P", { time: { created: 500 } }));
  const row = () => tracker.list("P")[0];

  // Unknown ids and an empty report on a never-run row change nothing.
  tracker.noteBackground("ses_unknown", [backgroundEntry("ses_unknown")]);
  tracker.noteBackground("ses_bg", []);
  assert.equal(row().status, "idle");
  assert.equal(row().finishedAt, undefined);

  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_bg" } });
  tracker.noteBackground("ses_bg", [backgroundEntry("ses_bg")]);
  assert.equal(row().status, "running");
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_bg" } });
  assert.equal(row().status, "waiting");
  assert.equal(row().finishedAt, undefined);

  tracker.noteBackground("ses_bg", []);
  assert.equal(row().status, "idle");
  assert.equal(row().finishedAt, 1000);
});

test("finishedAt: stamped once per idle transition, cleared on re-run", () => {
  const clock = makeClock(1000);
  const tracker = createSubagentTracker({ now: clock.now });
  tracker.handleEvent(createdProps("ses_fin", "P", { time: { created: 500 } }));
  const row = () => tracker.list("P")[0];

  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_fin" } });
  clock.set(2000);
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_fin" } });
  assert.equal(row().status, "idle");
  assert.equal(row().finishedAt, 2000);

  // A second idle-family event does not restamp.
  clock.set(3000);
  tracker.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_fin" } });
  assert.equal(row().finishedAt, 2000);

  // Re-running clears the stamp; so does going waiting.
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_fin" } });
  assert.equal(row().finishedAt, undefined);
  tracker.noteBackground("ses_fin", [backgroundEntry("ses_fin")]);
  assert.equal(row().status, "running");
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_fin" } });
  assert.equal(row().status, "waiting");
  assert.equal(row().finishedAt, undefined);

  clock.set(5000);
  tracker.noteBackground("ses_fin", []);
  assert.equal(row().status, "idle");
  assert.equal(row().finishedAt, 5000);
});

test("finishedAt: absent on created and seeded rows that never ran", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_new", "P", { time: { created: 500 } }));
  tracker.seed([
    {
      sessionID: "ses_seed",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: FIXED_ISO,
    },
  ]);
  for (const row of tracker.list("P")) {
    assert.equal(Object.prototype.hasOwnProperty.call(row, "finishedAt"), false);
  }
});

test("list: running, then waiting, then idle by finishedAt descending", () => {
  const clock = makeClock(1000);
  const tracker = createSubagentTracker({ now: clock.now });
  tracker.handleEvent(createdProps("ses_idle_old", "P", { time: { created: 500 } }));
  tracker.handleEvent(createdProps("ses_idle_new", "P", { time: { created: 700 } }));
  tracker.handleEvent(createdProps("ses_wait_late", "P", { time: { created: 900 } }));
  tracker.handleEvent(createdProps("ses_wait_early", "P", { time: { created: 800 } }));
  tracker.handleEvent(createdProps("ses_run_late", "P", { time: { created: 1100 } }));
  tracker.handleEvent(createdProps("ses_run_early", "P", { time: { created: 1000 } }));

  // The later finish orders first even though that row started earlier.
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_idle_new" } });
  clock.set(2000);
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_idle_new" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_idle_old" } });
  clock.set(3000);
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_idle_old" } });

  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_wait_late" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_wait_early" } });
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_wait_late" } });
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_wait_early" } });
  tracker.noteBackground("ses_wait_late", [backgroundEntry("ses_wait_late")]);
  tracker.noteBackground("ses_wait_early", [backgroundEntry("ses_wait_early")]);

  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_run_late" } });
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_run_early" } });

  assert.deepEqual(
    tracker.list("P").map((row) => [row.sessionID, row.status]),
    [
      ["ses_run_early", "running"],
      ["ses_run_late", "running"],
      ["ses_wait_early", "waiting"],
      ["ses_wait_late", "waiting"],
      ["ses_idle_old", "idle"],
      ["ses_idle_new", "idle"],
    ]
  );
});

test("background: reports are stored per hook session and returned as copies", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_hook", [backgroundEntry("ses_hook", "npm test")]);
  assert.deepEqual(tracker.background("ses_hook"), [
    { kind: "shell", label: "npm test", ownerSessionID: "ses_hook" },
  ]);
  // Callers never hold a live reference into the stored lists.
  const first = tracker.background("ses_hook");
  first[0].label = "mutated";
  first.push({ kind: "image", label: "x", ownerSessionID: "ses_hook" });
  assert.deepEqual(tracker.background("ses_hook"), [
    { kind: "shell", label: "npm test", ownerSessionID: "ses_hook" },
  ]);
});

test("background: entries are indexed by their owning session", () => {
  const tracker = makeTracker();
  // The entry's own sessionID wins over the hook that reported it.
  tracker.noteBackground("ses_parent", [
    { kind: "shell", sessionID: "ses_child", shellID: "sh_9", command: "make" },
  ]);
  assert.deepEqual(tracker.background("ses_child"), [
    { kind: "shell", label: "make", ownerSessionID: "ses_child" },
  ]);
  // The hook's own list carries everything it reported.
  assert.deepEqual(tracker.background("ses_parent"), [
    { kind: "shell", label: "make", ownerSessionID: "ses_child" },
  ]);
});

test("background: labels fall back to ids when the human fields are missing", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_hook", [
    { kind: "shell", shellID: "sh_fallback" },
    { kind: "subagent", childSessionID: "ses_child" },
    { kind: "image", path: "/tmp/a.png" },
    { kind: "codemode", jobID: "job_7" },
    { kind: "bogus", sessionID: "ses_none" },
    null,
  ]);
  assert.deepEqual(tracker.background("ses_hook"), [
    { kind: "shell", label: "sh_fallback", ownerSessionID: "ses_hook" },
    {
      kind: "subagent",
      label: "ses_child",
      ownerSessionID: "ses_hook",
      childSessionID: "ses_child",
    },
    { kind: "image", label: "/tmp/a.png", ownerSessionID: "ses_hook" },
    { kind: "codemode", label: "job_7", ownerSessionID: "ses_hook" },
  ]);
});

test("background: a subagent entry keeps its child session id", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_parent", [
    {
      kind: "subagent",
      sessionID: "ses_parent",
      childSessionID: "ses_child",
      agent: "analyst",
      description: "dig",
    },
  ]);
  assert.deepEqual(tracker.background("ses_parent"), [
    {
      kind: "subagent",
      label: "analyst - dig",
      ownerSessionID: "ses_parent",
      childSessionID: "ses_child",
    },
  ]);
});

test("background: a later report replaces the hook's earlier contribution", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_hook", [
    { kind: "shell", sessionID: "ses_a", shellID: "sh_1", command: "npm test" },
  ]);
  tracker.noteBackground("ses_hook", [
    {
      kind: "subagent",
      sessionID: "ses_b",
      childSessionID: "ses_c",
      agent: "analyst",
      description: "dig",
    },
  ]);
  assert.deepEqual(tracker.background("ses_a"), []);
  assert.deepEqual(tracker.background("ses_b"), [
    {
      kind: "subagent",
      label: "analyst - dig",
      ownerSessionID: "ses_b",
      childSessionID: "ses_c",
    },
  ]);
  assert.deepEqual(tracker.background("ses_hook"), [
    {
      kind: "subagent",
      label: "analyst - dig",
      ownerSessionID: "ses_b",
      childSessionID: "ses_c",
    },
  ]);
});

test("background: an empty report clears the hook and its owner lists", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_hook", [
    { kind: "image", sessionID: "ses_img", path: "/tmp/out.png" },
  ]);
  tracker.noteBackground("ses_hook", []);
  assert.deepEqual(tracker.background("ses_hook"), []);
  assert.deepEqual(tracker.background("ses_img"), []);
});

test("background: two hooks reporting one owner both contribute", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_h1", [
    { kind: "shell", sessionID: "ses_owner", shellID: "sh_1", command: "one" },
  ]);
  tracker.noteBackground("ses_h2", [
    { kind: "shell", sessionID: "ses_owner", shellID: "sh_2", command: "two" },
  ]);
  assert.deepEqual(
    tracker.background("ses_owner").map((entry) => entry.label),
    ["one", "two"]
  );
  // One hook's next report drops only its own entry.
  tracker.noteBackground("ses_h1", []);
  assert.deepEqual(tracker.background("ses_owner"), [
    { kind: "shell", label: "two", ownerSessionID: "ses_owner" },
  ]);
});

test("background: unknown or empty session ids return an empty list", () => {
  const tracker = makeTracker();
  tracker.noteBackground("ses_hook", [backgroundEntry("ses_hook")]);
  assert.deepEqual(tracker.background("ses_missing"), []);
  assert.deepEqual(tracker.background(""), []);
});

test("noteBackground: unknown kinds are dropped from background() but still keep the row waiting", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_row", "P", { time: { created: 1000 } }));
  tracker.noteBackground("ses_row", [{ kind: "future-kind", sessionID: "ses_row" }]);
  assert.deepEqual(tracker.background("ses_row"), []);
  // The raw report counted background work even though it normalized away.
  assert.equal(tracker.list("P")[0].status, "waiting");
});

test("list: idle rows fall back to startedAt descending without a finish stamp", () => {
  const clock = makeClock(1000);
  const tracker = createSubagentTracker({ now: clock.now });
  tracker.seed([
    {
      sessionID: "ses_seed_early",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:01.000Z",
    },
    {
      sessionID: "ses_seed_late",
      parentID: "P",
      agent: "unknown",
      title: "",
      status: "idle",
      startedAt: "1970-01-01T00:00:03.000Z",
    },
  ]);
  tracker.handleEvent(createdProps("ses_ran", "P", { time: { created: 5000 } }));
  tracker.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_ran" } });
  clock.set(2500);
  tracker.handleEvent({ type: "session.idle", data: { sessionID: "ses_ran" } });

  // The stamped row leads; never-run seeds order newest start first.
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_ran", "ses_seed_late", "ses_seed_early"]
  );
});

test("session.deleted: a deleted hook's owner contributions are removed, another hook's stay", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_hook_a", "P", { time: { created: 1000 } }));
  tracker.handleEvent(createdProps("ses_hook_b", "P", { time: { created: 2000 } }));
  // Two hooks report jobs owned by the same child session.
  tracker.noteBackground("ses_hook_a", [
    { kind: "shell", sessionID: "ses_owner", shellID: "sh_a", command: "one" },
  ]);
  tracker.noteBackground("ses_hook_b", [
    { kind: "shell", sessionID: "ses_owner", shellID: "sh_b", command: "two" },
  ]);
  assert.deepEqual(
    tracker.background("ses_owner").map((entry) => entry.label),
    ["one", "two"]
  );

  tracker.handleEvent({ type: "session.deleted", data: { sessionID: "ses_hook_a" } });

  // The deleted hook's own list is gone and its contribution to the owner is
  // filtered; the other hook's entry survives untouched.
  assert.deepEqual(tracker.background("ses_hook_a"), []);
  assert.deepEqual(tracker.background("ses_owner"), [
    { kind: "shell", label: "two", ownerSessionID: "ses_owner" },
  ]);
  assert.deepEqual(tracker.background("ses_hook_b"), [
    { kind: "shell", label: "two", ownerSessionID: "ses_owner" },
  ]);
});

test("session.deleted: deleting a non-hook owner session still removes its row", () => {
  const tracker = makeTracker();
  tracker.handleEvent(createdProps("ses_owner", "P", { time: { created: 1000 } }));
  tracker.handleEvent(createdProps("ses_other", "P", { time: { created: 2000 } }));
  tracker.handleEvent({ type: "session.deleted", data: { sessionID: "ses_owner" } });
  assert.deepEqual(
    tracker.list("P").map((row) => row.sessionID),
    ["ses_other"]
  );
});
