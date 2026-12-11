// subagent-view tests: pure sidebar grouping and viewport helpers.
//
// splitRows / contentLines / viewportLines / pastLabel are exercised as plain
// functions with fake rows; no TUI harness is involved.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyAsks,
  contentLines,
  pastLabel,
  splitRows,
  viewportLines,
} from "../rows.ts";

function row(id, status) {
  return { sessionID: id, title: id, status };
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
