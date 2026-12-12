// subagent-view tests: the pure one-line background footer formatter.
//
// formatBackgroundLine is exercised with plain entry objects (the
// subagents.background RPC shape); no TUI harness is involved.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  backgroundClickTarget,
  backgroundSegments,
  formatBackgroundLine,
  formatModelTail,
  MAX_BACKGROUND_LENGTH,
} from "../footer.ts";

function entry(kind, label, ownerSessionID = "ses_1") {
  return { kind, label, ownerSessionID };
}

function subagentEntry(
  childSessionID,
  label = "analyst - dig",
  ownerSessionID = "ses_parent"
) {
  return { kind: "subagent", label, ownerSessionID, childSessionID };
}

test("footer: empty and missing entries render nothing", () => {
  assert.equal(formatBackgroundLine([]), null);
  assert.equal(formatBackgroundLine(undefined), null);
});

test("footer: each kind gets its own prefix", () => {
  assert.equal(
    formatBackgroundLine([entry("shell", "npm test")]),
    "* shell: npm test"
  );
  assert.equal(
    formatBackgroundLine([entry("subagent", "analyst - dig")]),
    "* agent: analyst - dig"
  );
  assert.equal(
    formatBackgroundLine([entry("image", "/tmp/a.png")]),
    "* image: /tmp/a.png"
  );
  assert.equal(
    formatBackgroundLine([entry("codemode", "job_7")]),
    "* job: job_7"
  );
  assert.equal(formatBackgroundLine([entry("future", "x")]), "* x");
});

test("footer: extra entries become a +N suffix counting the rest", () => {
  const line = formatBackgroundLine([
    entry("shell", "npm test"),
    entry("image", "a"),
    entry("image", "b"),
  ]);
  assert.equal(line, "* shell: npm test +2");
});

test("footer: whitespace collapses so a command stays on one line", () => {
  assert.equal(
    formatBackgroundLine([entry("shell", "npm\n\trun   test")]),
    "* shell: npm run test"
  );
});

test("footer: a long label truncates at the cap", () => {
  const line = formatBackgroundLine([entry("shell", "x".repeat(200))]);
  assert.equal(line.length, MAX_BACKGROUND_LENGTH);
  assert.ok(line.endsWith("..."));
});

test("footer: the +N suffix survives truncation at a narrow width", () => {
  const line = formatBackgroundLine(
    [entry("shell", "x".repeat(200)), entry("image", "b")],
    30
  );
  assert.ok(line.length <= 30);
  assert.ok(line.endsWith(" +1"));
});

test("footer: width clamps to 8..80 and non-finite widths use the cap", () => {
  const narrow = formatBackgroundLine([entry("shell", "x".repeat(200))], 0);
  assert.ok(narrow.length <= 8);
  const wide = formatBackgroundLine([entry("shell", "x".repeat(200))], 1000);
  assert.ok(wide.length <= MAX_BACKGROUND_LENGTH);
  const nan = formatBackgroundLine(
    [entry("shell", "x".repeat(200))],
    Number.NaN
  );
  assert.ok(nan.length <= MAX_BACKGROUND_LENGTH);
});

test("footer: model tail is id plus #variant, default/absent dropped", () => {
  assert.equal(formatModelTail({ id: "max", providerID: "p" }), "max");
  assert.equal(
    formatModelTail({ id: "claude-sonnet-4", variant: "max" }),
    "claude-sonnet-4#max"
  );
  assert.equal(
    formatModelTail({ id: "claude-sonnet-4", variant: "default" }),
    "claude-sonnet-4"
  );
  assert.equal(formatModelTail({ id: "" }), "");
  assert.equal(formatModelTail(undefined), "");
});

test("footer: a subagent line carries its child model tail", () => {
  const models = new Map([
    ["ses_child", { id: "claude-sonnet-4", variant: "max" }],
  ]);
  assert.equal(
    formatBackgroundLine([subagentEntry("ses_child")], 80, models),
    "* agent: analyst - dig [claude-sonnet-4#max]"
  );
});

test("footer: truncation reserves the model tail", () => {
  const models = new Map([["ses_child", { id: "max" }]]);
  const line = formatBackgroundLine(
    [subagentEntry("ses_child", "x".repeat(200))],
    40,
    models
  );
  assert.equal(line.length, 40);
  assert.ok(line.endsWith(" [max]"));
});

test("footer: the model tail is dropped when it would leave no label room", () => {
  const models = new Map([["ses_child", { id: "max" }]]);
  const segments = backgroundSegments(
    [subagentEntry("ses_child", "dig"), entry("shell", "npm test")],
    9,
    models
  );
  assert.equal(segments.length, 2);
  assert.ok(!segments[0].text.includes("[max]"));
  assert.deepEqual(segments[1], { text: " +1" });
});

test("footer: segments carry the child target and keep the suffix separate", () => {
  const models = new Map([["ses_child", { id: "max" }]]);
  const segments = backgroundSegments(
    [subagentEntry("ses_child"), entry("image", "/tmp/a.png")],
    40,
    models
  );
  assert.deepEqual(segments, [
    { text: "* agent: analyst - dig [max]", target: "ses_child" },
    { text: " +1" },
  ]);
});

test("footer: click target is the single subagent job's child only", () => {
  assert.equal(backgroundClickTarget([subagentEntry("ses_child")]), "ses_child");
  assert.equal(
    backgroundClickTarget([subagentEntry("ses_child"), entry("shell", "x")]),
    null
  );
  assert.equal(backgroundClickTarget([entry("shell", "npm test")]), null);
  assert.equal(
    backgroundClickTarget([
      { kind: "subagent", label: "analyst - dig", ownerSessionID: "ses_parent" },
    ]),
    null
  );
  assert.equal(backgroundClickTarget(undefined), null);
});
