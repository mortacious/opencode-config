// handoff-bridge tests: the successor preamble text.
//
// Pure text: assert the required sections and instructions without touching
// any session or filesystem state.

import { test } from "node:test";
import assert from "node:assert/strict";

import { buildPreamble } from "../lib/preamble.ts";

test("includes the summary section and the summary verbatim", () => {
  const summary = "## Done\n- shipped the bridge";
  const text = buildPreamble({ summary });
  assert.match(text, /## Handoff summary/);
  assert.ok(text.includes(summary));
  assert.match(text, /Start from its Resume section; do not repeat completed work\./);
});

test("names the git checks and the branch plan log", () => {
  const text = buildPreamble({ summary: "x" });
  assert.match(text, /git status --short/);
  assert.match(text, /git branch --show-current/);
  assert.match(text, /git log -1 --oneline/);
  assert.match(text, /\.plans\//);
  assert.match(text, /replaced\s+by -/);
});

test("states that the claims are unverified and the old session stays open", () => {
  const text = buildPreamble({ summary: "x" });
  assert.match(text, /successor session/);
  assert.match(text, /old session stays open in its own tab for the user/);
  assert.match(text, /cannot read its transcript/);
  assert.doesNotMatch(text, /full transcript/);
  assert.match(text, /unverified until you check it/);
  assert.match(text, /branch plan log/);
});
