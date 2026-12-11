// subagent-view tests: the pure one-line background footer formatter.
//
// formatBackgroundLine is exercised with plain entry objects (the
// subagents.background RPC shape); no TUI harness is involved.

import { test } from "node:test";
import assert from "node:assert/strict";

import { formatBackgroundLine, MAX_BACKGROUND_LENGTH } from "../footer.ts";

function entry(kind, label, ownerSessionID = "ses_1") {
  return { kind, label, ownerSessionID };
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
