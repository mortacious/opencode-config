// subagent-view tests: pure sidebar grouping and viewport helpers.
//
// splitRows / contentLines / viewportLines / pastLabel are exercised as plain
// functions with fake rows; no TUI harness is involved.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyAsks,
  contentLines,
  descendantRows,
  pastLabel,
  splitRows,
  viewportLines,
} from "../rows.ts";

function row(id, status) {
  return { sessionID: id, title: id, status };
}

function trackedRow(id, status, startedAt, extra = {}) {
  return { sessionID: id, agent: id, title: id, status, startedAt, ...extra };
}

function sessionRecord(id, parentID, startedAt, extra = {}) {
  return { sessionID: id, parentID, startedAt, ...extra };
}

test("splitRows: running and waiting are active, idle is past", () => {
  const rows = [
    row("r1", "running"),
    row("i1", "idle"),
    row("w1", "waiting"),
    row("i2", "idle"),
  ];
  const { active, past } = splitRows(rows);
  assert.deepEqual(
    active.map((r) => r.sessionID),
    ["r1", "w1"]
  );
  assert.deepEqual(
    past.map((r) => r.sessionID),
    ["i1", "i2"]
  );
});

test("splitRows: preserves input order inside both groups", () => {
  const rows = [
    row("w1", "waiting"),
    row("r1", "running"),
    row("w2", "waiting"),
    row("i1", "idle"),
  ];
  const { active, past } = splitRows(rows);
  assert.deepEqual(
    active.map((r) => r.sessionID),
    ["w1", "r1", "w2"]
  );
  assert.deepEqual(
    past.map((r) => r.sessionID),
    ["i1"]
  );
});

test("splitRows: never re-sorts past rows", () => {
  const rows = [row("newest", "idle"), row("middle", "idle"), row("oldest", "idle")];
  assert.deepEqual(
    splitRows(rows).past.map((r) => r.sessionID),
    ["newest", "middle", "oldest"]
  );
});

test("splitRows: empty input and single-group inputs", () => {
  assert.deepEqual(splitRows([]), { active: [], past: [] });
  const allActive = [row("a", "running"), row("b", "waiting")];
  assert.deepEqual(splitRows(allActive).past, []);
  assert.equal(splitRows(allActive).active.length, 2);
  const allPast = [row("a", "idle")];
  assert.deepEqual(splitRows(allPast).active, []);
  assert.equal(splitRows(allPast).past.length, 1);
});

test("splitRows: does not mutate the input array", () => {
  const rows = [row("a", "idle"), row("b", "running")];
  splitRows(rows);
  assert.deepEqual(
    rows.map((r) => r.sessionID),
    ["a", "b"]
  );
});

test("contentLines: collapsed counts the control as the last content line", () => {
  assert.equal(contentLines(3, 5, false), 3 * 2 + 1);
  assert.equal(contentLines(0, 4, false), 1);
  assert.equal(contentLines(1, 0, false), 2);
});

test("contentLines: expanded adds past rows, the control, and one separator", () => {
  assert.equal(contentLines(2, 3, true), 2 * 2 + 1 + 1 + 3 * 2);
  assert.equal(contentLines(1, 1, true), 1 * 2 + 1 + 1 + 1 * 2);
});

test("contentLines: no control and no separator when there is no past row", () => {
  assert.equal(contentLines(2, 0, true), 4);
  assert.equal(contentLines(0, 0, true), 0);
  assert.equal(contentLines(2, 0, false), 4);
});

test("contentLines: separator is counted even with no active row", () => {
  // The control condition is pastCount > 0 and the separator condition is
  // showPast && pastCount > 0; the TUI renders both under the same conditions,
  // so the control line precedes the separator with no active row above it.
  assert.equal(contentLines(0, 2, true), 1 + 1 + 2 * 2);
});

test("contentLines: negative and fractional counts clamp to whole rows", () => {
  assert.equal(contentLines(-1, -1, true), 0);
  assert.equal(contentLines(1.9, 1.2, true), 2 + 1 + 1 + 2);
});

test("viewportLines: collapsed cap is 3 to 10 two-line rows at 30%", () => {
  assert.equal(viewportLines(100, false, 40), 20);
  assert.equal(viewportLines(100, false, 20), 12);
  assert.equal(viewportLines(100, false, 10), 6);
  assert.equal(viewportLines(100, false, 100), 20);
  assert.equal(viewportLines(100, false, 0), 6);
});

test("viewportLines: expanded cap is 60% of the terminal", () => {
  assert.equal(viewportLines(100, true, 40), 24);
  assert.equal(viewportLines(100, true, 50), 30);
  assert.equal(viewportLines(100, true, 100), 60);
  // 60% is below the collapsed cap on a very short terminal.
  assert.equal(viewportLines(100, true, 10), 6);
});

test("viewportLines: never exceeds the content", () => {
  assert.equal(viewportLines(5, false, 40), 5);
  assert.equal(viewportLines(5, true, 40), 5);
  assert.equal(viewportLines(0, false, 40), 0);
  assert.equal(viewportLines(0, true, 40), 0);
});

test("viewportLines: expanding never shrinks the viewport", () => {
  const heights = [1, 10, 20, 23, 24, 30, 40, 50, 80, 100, 140];
  for (const height of heights) {
    for (let active = 0; active <= 12; active += 1) {
      for (let past = 0; past <= 6; past += 1) {
        const collapsed = viewportLines(
          contentLines(active, past, false),
          false,
          height
        );
        const expanded = viewportLines(
          contentLines(active, past, true),
          true,
          height
        );
        assert.ok(
          expanded >= collapsed,
          "height " +
            height +
            ", active " +
            active +
            ", past " +
            past +
            ": expanded " +
            expanded +
            " < collapsed " +
            collapsed
        );
      }
    }
  }
});

test("viewportLines: non-finite terminal height falls back to the floor", () => {
  assert.equal(viewportLines(100, false, Number.NaN), 6);
  assert.equal(viewportLines(100, true, Number.POSITIVE_INFINITY), 6);
});

test("pastLabel: empty when there is no past row", () => {
  assert.equal(pastLabel(0), "");
  assert.equal(pastLabel(-3), "");
});

test("pastLabel: + N past otherwise", () => {
  assert.equal(pastLabel(1), "+ 1 past");
  assert.equal(pastLabel(12), "+ 12 past");
  assert.equal(pastLabel(2.9), "+ 2 past");
});

test("applyAsks: a pending ask forces the row to waiting with its reason", () => {
  const rows = [
    { sessionID: "ses_run", status: "running" },
    { sessionID: "ses_ask", status: "running" },
    { sessionID: "ses_idle", status: "idle" },
  ];
  const out = applyAsks(rows, new Map([["ses_ask", "bash rm -rf"]]));
  assert.deepEqual(out, [
    { sessionID: "ses_run", status: "running" },
    { sessionID: "ses_ask", status: "waiting", reason: "bash rm -rf" },
    { sessionID: "ses_idle", status: "idle" },
  ]);
});

test("applyAsks: rows without a pending ask keep their status", () => {
  const rows = [
    { sessionID: "ses_run", status: "running" },
    { sessionID: "ses_wait", status: "waiting" },
  ];
  const out = applyAsks(rows, new Map());
  assert.deepEqual(out, rows);
  assert.equal(out[0], rows[0]);
});

test("applyAsks: an existing reason survives and a new ask wins over it", () => {
  const rows = [{ sessionID: "ses_w", status: "waiting", reason: "old ask" }];
  assert.equal(applyAsks(rows, new Map())[0].reason, "old ask");
  assert.equal(applyAsks(rows, new Map([["ses_w", "new ask"]]))[0].reason, "new ask");
});

test("applyAsks: does not mutate the input rows", () => {
  const rows = [{ sessionID: "ses_a", status: "running" }];
  const out = applyAsks(rows, new Map([["ses_a", "bash x"]]));
  assert.equal(rows[0].status, "running");
  assert.equal(Object.prototype.hasOwnProperty.call(rows[0], "reason"), false);
  assert.notEqual(out[0], rows[0]);
});

test("descendantRows: includes grandchildren of the root", () => {
  const sessions = [
    sessionRecord("ses_a", "P", "1970-01-01T00:00:02.000Z", {
      agent: "analyst",
      title: "alpha",
    }),
    sessionRecord("ses_b", "ses_a", "1970-01-01T00:00:03.000Z", {
      agent: "reviewer",
      title: "beta",
    }),
    sessionRecord("ses_c", "Q", "1970-01-01T00:00:04.000Z"),
  ];
  const rows = descendantRows(sessions, "P", []);
  assert.deepEqual(
    rows.map((r) => r.sessionID),
    ["ses_a", "ses_b"]
  );
  assert.deepEqual(rows[1], {
    sessionID: "ses_b",
    agent: "reviewer",
    title: "beta",
    status: "idle",
    startedAt: "1970-01-01T00:00:03.000Z",
  });
});

test("descendantRows: a tracked row and a synthesized descendant do not duplicate", () => {
  const sessions = [
    sessionRecord("ses_a", "P", "1970-01-01T00:00:02.000Z"),
    sessionRecord("ses_b", "ses_a", "1970-01-01T00:00:03.000Z"),
  ];
  const tracked = [trackedRow("ses_a", "running", "1970-01-01T00:00:02.000Z")];
  const rows = descendantRows(sessions, "P", tracked, new Map());
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((r) => r.sessionID === "ses_a").length, 1);
  assert.equal(rows.find((r) => r.sessionID === "ses_a").status, "running");
  assert.equal(rows.find((r) => r.sessionID === "ses_b").status, "idle");
});

test("descendantRows: promotes a tracked idle row when the live status is running", () => {
  const tracked = [trackedRow("ses_a", "idle", "1970-01-01T00:00:02.000Z")];
  const rows = descendantRows(
    undefined,
    "P",
    tracked,
    new Map([["ses_a", "running"]])
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "running");
});

test("descendantRows: never demotes a running row and keeps a finished row past", () => {
  const tracked = [
    trackedRow("ses_run", "running", "1970-01-01T00:00:01.000Z"),
    trackedRow("ses_done", "idle", "1970-01-01T00:00:02.000Z", {
      finishedAt: 1000,
    }),
  ];
  const rows = descendantRows(
    undefined,
    "P",
    tracked,
    new Map([
      ["ses_run", "idle"],
      ["ses_done", "running"],
    ])
  );
  assert.equal(rows.find((r) => r.sessionID === "ses_run").status, "running");
  assert.equal(rows.find((r) => r.sessionID === "ses_done").status, "idle");
});

test("descendantRows: active by start desc, then past by finish desc, id tiebreak", () => {
  const sessions = [
    sessionRecord("ses_s1", "P", "1970-01-01T00:00:01.000Z"),
    sessionRecord("ses_s2", "P", "1970-01-01T00:00:03.000Z"),
    sessionRecord("ses_s3", "P", "1970-01-01T00:00:02.000Z"),
    sessionRecord("ses_p1", "P", "1970-01-01T00:00:01.000Z", { finishedAt: 1000 }),
    sessionRecord("ses_p2", "P", "1970-01-01T00:00:02.000Z", { finishedAt: 2000 }),
  ];
  const rows = descendantRows(
    sessions,
    "P",
    [],
    new Map([
      ["ses_s1", "running"],
      ["ses_s2", "running"],
    ])
  );
  assert.deepEqual(
    rows.map((r) => r.sessionID),
    ["ses_s2", "ses_s1", "ses_p2", "ses_p1", "ses_s3"]
  );
});

test("descendantRows: equal times break ties by sessionID ascending", () => {
  const sessions = [
    sessionRecord("ses_d", "P", "1970-01-01T00:00:02.000Z", { finishedAt: 1000 }),
    sessionRecord("ses_c", "P", "1970-01-01T00:00:02.000Z", { finishedAt: 500 }),
    sessionRecord("ses_b", "P", "1970-01-01T00:00:01.000Z", { finishedAt: 2000 }),
    sessionRecord("ses_a", "P", "1970-01-01T00:00:01.000Z", { finishedAt: 1500 }),
  ];
  // Active rows sharing startedAt sort by sessionID ascending.
  const active = descendantRows(
    sessions,
    "P",
    [],
    new Map([
      ["ses_d", "running"],
      ["ses_c", "running"],
      ["ses_b", "running"],
      ["ses_a", "running"],
    ])
  );
  assert.deepEqual(
    active.map((r) => r.sessionID),
    ["ses_c", "ses_d", "ses_a", "ses_b"]
  );
  // Past rows sharing finishedAt sort by sessionID ascending.
  const past = descendantRows(
    sessions,
    "P",
    [],
    new Map([
      ["ses_d", "idle"],
      ["ses_c", "idle"],
      ["ses_b", "idle"],
      ["ses_a", "idle"],
    ])
  );
  assert.deepEqual(
    past.map((r) => r.sessionID),
    ["ses_b", "ses_a", "ses_d", "ses_c"]
  );
});

test("descendantRows: a cycle back to the root terminates without including the root", () => {
  // R is the root; A is its child, B is A's child, and R's own record points
  // back at B, so the parent chain R -> A -> B -> R is a cycle.
  const sessions = [
    sessionRecord("ses_a", "R", "1970-01-01T00:00:01.000Z"),
    sessionRecord("ses_b", "ses_a", "1970-01-01T00:00:02.000Z"),
    sessionRecord("R", "ses_b", "1970-01-01T00:00:00.000Z"),
  ];
  const rows = descendantRows(sessions, "R", []);
  assert.deepEqual(
    rows.map((r) => r.sessionID),
    ["ses_a", "ses_b"]
  );
});

test("descendantRows: a self-parent record does not loop and is not included", () => {
  const sessions = [
    sessionRecord("R", "R", "1970-01-01T00:00:00.000Z"),
    sessionRecord("ses_a", "R", "1970-01-01T00:00:01.000Z"),
    sessionRecord("ses_self", "ses_self", "1970-01-01T00:00:02.000Z"),
  ];
  const rows = descendantRows(sessions, "R", []);
  assert.deepEqual(
    rows.map((r) => r.sessionID),
    ["ses_a"]
  );
});

test("descendantRows: unknown or empty session list falls back to tracked rows", () => {
  const tracked = [
    trackedRow("ses_run", "running", "1970-01-01T00:00:02.000Z"),
    trackedRow("ses_idle", "idle", "1970-01-01T00:00:01.000Z"),
  ];
  for (const sessions of [undefined, []]) {
    const rows = descendantRows(sessions, "P", tracked);
    assert.deepEqual(
      rows.map((r) => r.sessionID),
      ["ses_run", "ses_idle"]
    );
  }
});

test("descendantRows: a running descendant omits finishedAt and sorts active", () => {
  const sessions = [
    sessionRecord("ses_a", "P", "1970-01-01T00:00:01.000Z", { finishedAt: 5000 }),
    sessionRecord("ses_past", "P", "1970-01-01T00:00:02.000Z", {
      finishedAt: 6000,
    }),
  ];
  const active = descendantRows(
    sessions,
    "P",
    [],
    new Map([["ses_a", "running"]])
  );
  // The running descendant leads the active group and carries no finish time
  // even though the store's update time is present.
  assert.deepEqual(
    active.map((r) => r.sessionID),
    ["ses_a", "ses_past"]
  );
  assert.equal(active[0].status, "running");
  assert.equal(active[0].finishedAt, undefined);
  assert.equal(active[1].finishedAt, 6000);

  // The same session once idle keeps the store's update time as its finish
  // time and sorts into the past group.
  const past = descendantRows(
    sessions,
    "P",
    [],
    new Map([
      ["ses_a", "idle"],
      ["ses_past", "idle"],
    ])
  );
  assert.deepEqual(
    past.map((r) => r.sessionID),
    ["ses_past", "ses_a"]
  );
  assert.equal(past[1].status, "idle");
  assert.equal(past[1].finishedAt, 5000);
});
