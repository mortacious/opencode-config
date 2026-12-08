// progress footer tests: running metrics, finished window, and the width cap.
//
// formatProgressFooter is pure, so every case passes a fixed `now` and
// hand-built jobs; no filesystem or process state is involved.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MAX_FOOTER_LENGTH, formatProgressFooter } from "../format.ts";

const NOW = Date.UTC(2026, 0, 1, 0, 0, 10);

function iso(offsetMs) {
  return new Date(NOW + offsetMs).toISOString();
}

function running(overrides = {}) {
  return {
    jobID: "job-run",
    sessionID: "ses_1",
    command: "train",
    pid: 1,
    status: "running",
    percent: 42,
    current: null,
    total: null,
    eta: null,
    rate: null,
    message: null,
    startedAt: iso(-5000),
    updatedAt: iso(-1000),
    exitCode: null,
    ...overrides,
  };
}

function finished(status, overrides = {}) {
  return running({
    status,
    percent: null,
    startedAt: iso(-60000),
    updatedAt: iso(-5000),
    exitCode: status === "failed" ? 1 : 0,
    ...overrides,
  });
}

test("running job shows percent and command", () => {
  assert.equal(formatProgressFooter([running()], NOW), "Progress 42% train");
});

test("running job falls back to current/total", () => {
  const job = running({ percent: null, current: 3, total: 10, command: "epoch" });
  assert.equal(formatProgressFooter([job], NOW), "Progress 3/10 epoch");
});

test("running job falls back to elapsed when no progress metric exists", () => {
  const job = running({
    percent: null,
    current: null,
    total: null,
    startedAt: iso(-65000),
  });
  assert.equal(formatProgressFooter([job], NOW), "Progress 1m05s train");
});

test("other running jobs append a +N count", () => {
  const latest = running({ updatedAt: iso(-1000) });
  const other = running({
    jobID: "job-other",
    command: "other",
    percent: 10,
    updatedAt: iso(-2000),
  });
  assert.equal(
    formatProgressFooter([other, latest], NOW),
    "Progress 42% train +1"
  );
});

test("done job inside the 10s window is reported", () => {
  const job = finished("done", { updatedAt: iso(-5000) });
  assert.equal(formatProgressFooter([job], NOW), "Done train");
});

test("failed job inside the 10s window is reported", () => {
  const job = finished("failed", { updatedAt: iso(-5000) });
  assert.equal(formatProgressFooter([job], NOW), "Failed train");
});

test("stale finished job renders nothing", () => {
  const job = finished("done", { updatedAt: iso(-15000) });
  assert.equal(formatProgressFooter([job], NOW), undefined);
});

test("empty input renders nothing", () => {
  assert.equal(formatProgressFooter([], NOW), undefined);
});

test("metric values accept numbers, strings, and null", () => {
  assert.equal(
    formatProgressFooter([running({ percent: 7 })], NOW),
    "Progress 7% train"
  );
  assert.equal(
    formatProgressFooter([running({ percent: "7%" })], NOW),
    "Progress 7% train"
  );
  assert.equal(
    formatProgressFooter([running({ percent: "7" })], NOW),
    "Progress 7% train"
  );
  assert.equal(
    formatProgressFooter([running({ percent: null, current: "3", total: "10" })], NOW),
    "Progress 3/10 train"
  );
  assert.equal(
    formatProgressFooter(
      [running({ percent: null, current: null, total: null })],
      NOW
    ),
    "Progress 5s train"
  );
});

test("footer is capped at 60 characters", () => {
  assert.equal(MAX_FOOTER_LENGTH, 60);
  const job = running({ command: "x".repeat(200) });
  const out = formatProgressFooter([job], NOW);
  assert.equal(out.length, MAX_FOOTER_LENGTH);
  assert.equal(out, "Progress 42% " + "x".repeat(44) + "...");
});
