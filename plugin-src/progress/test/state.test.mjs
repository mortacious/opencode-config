// progress state reader tests: ordering, finished cap, filters, and resilience.
//
// Each test points OPENCODE_PROGRESS_STATE_DIR at a fresh mkdtemp directory and
// writes state files by hand, so the reader is exercised without the wrapper.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { listJobs, progressStateDir } from "../state.ts";

const BASE_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

function iso(offsetSeconds) {
  return new Date(BASE_MS + offsetSeconds * 1000).toISOString();
}

// One complete state file; tests override only the fields they exercise.
// The default pid is the test runner's own, so a default "running" job is
// genuinely alive for the liveness derivation.
function job(overrides = {}) {
  return {
    jobID: "job-1",
    sessionID: "ses_1",
    command: "python3 train.py",
    pid: process.pid,
    status: "running",
    percent: null,
    current: null,
    total: null,
    eta: null,
    rate: null,
    message: null,
    startedAt: iso(0),
    updatedAt: iso(10),
    exitCode: null,
    ...overrides,
  };
}

// A pid the OS has already reaped: spawn a short-lived node and take its pid.
function deadPid() {
  const child = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(child.status, 0);
  assert.equal(typeof child.pid, "number");
  return child.pid;
}

// Fresh state directory per test, exposed through the wrapper's env override;
// the original env value is restored and the tree removed afterwards.
function freshStateDir(t) {
  const root = mkdtempSync(join(tmpdir(), "progress-state-"));
  const previous = process.env.OPENCODE_PROGRESS_STATE_DIR;
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true });
  process.env.OPENCODE_PROGRESS_STATE_DIR = stateDir;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.OPENCODE_PROGRESS_STATE_DIR;
    } else {
      process.env.OPENCODE_PROGRESS_STATE_DIR = previous;
    }
    rmSync(root, { recursive: true, force: true });
  });
  return stateDir;
}

function writeStateFile(stateDir, value, name = value.jobID) {
  writeFileSync(join(stateDir, name + ".json"), JSON.stringify(value));
}

function ids(jobs) {
  return jobs.map((entry) => entry.jobID);
}

test("running jobs come first, each group newest first", (t) => {
  const dir = freshStateDir(t);
  writeStateFile(dir, job({ jobID: "fin-b", status: "done", updatedAt: iso(20) }));
  writeStateFile(dir, job({ jobID: "run-old", updatedAt: iso(5) }));
  writeStateFile(dir, job({ jobID: "fin-a", status: "failed", updatedAt: iso(30) }));
  writeStateFile(dir, job({ jobID: "run-new", updatedAt: iso(40) }));

  assert.deepEqual(ids(listJobs()), ["run-new", "run-old", "fin-a", "fin-b"]);
});

test("only the five most recently updated finished jobs are returned", (t) => {
  const dir = freshStateDir(t);
  for (let index = 1; index <= 7; index += 1) {
    writeStateFile(
      dir,
      job({ jobID: "fin-" + index, status: "done", updatedAt: iso(index) })
    );
  }
  writeStateFile(dir, job({ jobID: "run-1", updatedAt: iso(0) }));

  assert.deepEqual(ids(listJobs()), [
    "run-1",
    "fin-7",
    "fin-6",
    "fin-5",
    "fin-4",
    "fin-3",
  ]);
});

test("sessionID filter keeps only matching jobs", (t) => {
  const dir = freshStateDir(t);
  writeStateFile(dir, job({ jobID: "a-run", sessionID: "ses_a" }));
  writeStateFile(dir, job({ jobID: "b-run", sessionID: "ses_b" }));
  writeStateFile(
    dir,
    job({
      jobID: "a-done",
      sessionID: "ses_a",
      status: "done",
      updatedAt: iso(20),
    })
  );

  assert.deepEqual(ids(listJobs({ sessionID: "ses_a" })), ["a-run", "a-done"]);
  assert.deepEqual(ids(listJobs({ sessionID: "ses_b" })), ["b-run"]);
  assert.deepEqual(ids(listJobs({ sessionID: "ses_none" })), []);
});

test("jobID filter keeps only the named job", (t) => {
  const dir = freshStateDir(t);
  writeStateFile(dir, job({ jobID: "a-run" }));
  writeStateFile(dir, job({ jobID: "b-run", updatedAt: iso(20) }));

  assert.deepEqual(ids(listJobs({ jobID: "a-run" })), ["a-run"]);
  assert.deepEqual(ids(listJobs({ jobID: "missing" })), []);
});

test("malformed and non-json files are skipped", (t) => {
  const dir = freshStateDir(t);
  writeFileSync(join(dir, "broken.json"), "{not json");
  writeFileSync(join(dir, "array.json"), JSON.stringify([job({ jobID: "array" })]));
  writeFileSync(
    join(dir, "bad-status.json"),
    JSON.stringify(job({ jobID: "bad-status", status: "queued" }))
  );
  writeFileSync(join(dir, "notes.txt"), JSON.stringify(job({ jobID: "ignored" })));
  writeStateFile(dir, job({ jobID: "good" }));

  assert.deepEqual(ids(listJobs()), ["good"]);
});

test("a missing state directory returns an empty list", (t) => {
  const stateDir = freshStateDir(t);
  process.env.OPENCODE_PROGRESS_STATE_DIR = join(stateDir, "absent");

  assert.deepEqual(listJobs(), []);
});

test("updatedAt orders jobs newest first with jobID as the tie-break", (t) => {
  const dir = freshStateDir(t);
  writeStateFile(dir, job({ jobID: "b", updatedAt: iso(15) }));
  writeStateFile(dir, job({ jobID: "a", updatedAt: iso(15) }));
  writeStateFile(dir, job({ jobID: "c", updatedAt: iso(9) }));

  assert.deepEqual(ids(listJobs()), ["a", "b", "c"]);
});

test("a running job whose pid is gone is reported as failed", (t) => {
  const dir = freshStateDir(t);
  writeStateFile(dir, job({ jobID: "stale", status: "running", pid: deadPid() }));

  const jobs = listJobs();
  assert.deepEqual(ids(jobs), ["stale"]);
  assert.equal(jobs[0].status, "failed");

  // The derivation is in memory only: the state file still says running.
  const onDisk = JSON.parse(readFileSync(join(dir, "stale.json"), "utf8"));
  assert.equal(onDisk.status, "running");
});

test("a running job with an alive pid stays running", (t) => {
  const dir = freshStateDir(t);
  writeStateFile(dir, job({ jobID: "alive", status: "running", pid: process.pid }));

  const jobs = listJobs();
  assert.deepEqual(ids(jobs), ["alive"]);
  assert.equal(jobs[0].status, "running");
});

test("a ~/ state-dir override expands against the home directory", (t) => {
  const previous = process.env.OPENCODE_PROGRESS_STATE_DIR;
  process.env.OPENCODE_PROGRESS_STATE_DIR = "~/progress-state-under-test";
  t.after(() => {
    if (previous === undefined) {
      delete process.env.OPENCODE_PROGRESS_STATE_DIR;
    } else {
      process.env.OPENCODE_PROGRESS_STATE_DIR = previous;
    }
  });

  assert.equal(
    progressStateDir(),
    join(homedir(), "progress-state-under-test")
  );
});
