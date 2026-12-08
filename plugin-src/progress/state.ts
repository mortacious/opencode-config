// progress: state-file reader for `opencode-progress` jobs.
//
// The wrapper (bin/opencode-progress) writes one atomically replaced
// <jobID>.json per job into $OPENCODE_PROGRESS_STATE_DIR, defaulting to
// ~/.local/state/opencode/progress. This module is the only place that
// knows the file layout: it parses what it can, skips malformed files, and
// returns the running jobs plus the five most recently updated finished
// jobs, running first.
//
// All files ASCII only.

import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type ProgressStatus = "running" | "done" | "failed";

export interface ProgressJob {
  jobID: string;
  sessionID: string | null;
  command: string;
  pid: number;
  status: ProgressStatus;
  // percent/current/total hold whatever the wrapper parsed: a finite
  // number when the value was numeric, otherwise the raw string.
  percent: number | string | null;
  current: number | string | null;
  total: number | string | null;
  eta: string | null;
  rate: string | null;
  message: string | null;
  startedAt: string;
  updatedAt: string;
  exitCode: number | null;
}

export interface ListJobsOptions {
  sessionID?: string;
  jobID?: string;
}

const FINISHED_LIMIT = 5;

// The wrapper resolves its state dir with os.path.expanduser(), so a leading
// "~" or "~/" in the override means the user's home directory. ("~user" is
// not expanded, matching the practical use of the override.)
function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

// State dir precedence: the wrapper's env override, then the wrapper default.
export function progressStateDir(): string {
  const override = process.env.OPENCODE_PROGRESS_STATE_DIR;
  if (typeof override === "string" && override.length > 0) {
    return expandHome(override);
  }
  return join(homedir(), ".local", "state", "opencode", "progress");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function asNullableString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function asNumberOrString(value: unknown): number | string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  if (isFiniteNumber(value)) return value;
  return undefined;
}

function asNullableNumber(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return isFiniteNumber(value) ? value : undefined;
}

// One parsed state file, or null when any field has an unexpected type.
// Missing nullable fields are treated as null so older partial writers still
// surface a job.
function parseJob(raw: unknown): ProgressJob | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.jobID !== "string" || raw.jobID.length === 0) return null;
  if (typeof raw.command !== "string") return null;
  if (!isFiniteNumber(raw.pid)) return null;
  if (raw.status !== "running" && raw.status !== "done" && raw.status !== "failed") {
    return null;
  }
  if (typeof raw.startedAt !== "string" || typeof raw.updatedAt !== "string") {
    return null;
  }

  const sessionID = asNullableString(raw.sessionID);
  if (sessionID === undefined) return null;
  const percent = asNumberOrString(raw.percent);
  if (percent === undefined) return null;
  const current = asNumberOrString(raw.current);
  if (current === undefined) return null;
  const total = asNumberOrString(raw.total);
  if (total === undefined) return null;
  const eta = asNullableString(raw.eta);
  if (eta === undefined) return null;
  const rate = asNullableString(raw.rate);
  if (rate === undefined) return null;
  const message = asNullableString(raw.message);
  if (message === undefined) return null;
  const exitCode = asNullableNumber(raw.exitCode);
  if (exitCode === undefined) return null;

  return {
    jobID: raw.jobID,
    sessionID,
    command: raw.command,
    pid: raw.pid,
    status: raw.status,
    percent,
    current,
    total,
    eta,
    rate,
    message,
    startedAt: raw.startedAt,
    updatedAt: raw.updatedAt,
    exitCode,
  };
}

function readJobFile(path: string): ProgressJob | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return parseJob(value);
}

// Updated timestamps are ISO-8601 UTC strings, so lexical order is time
// order; jobID breaks ties deterministically.
function byUpdatedAtDescending(a: ProgressJob, b: ProgressJob): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  if (a.jobID !== b.jobID) return a.jobID < b.jobID ? -1 : 1;
  return 0;
}

// Liveness probe for a state file's pid: kill(pid, 0) succeeds while the
// process exists, throws ESRCH once it is gone, and throws EPERM when the
// process exists but is not signalable - which still counts as alive. A pid
// that is not a positive integer can never be alive.
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== "ESRCH";
  }
}

// A running job whose process is gone is reported as failed. The derivation
// lives in memory only: the state file is never rewritten here.
function withDerivedStatus(job: ProgressJob): ProgressJob {
  if (job.status !== "running" || isPidAlive(job.pid)) return job;
  return { ...job, status: "failed" };
}

// Returns every running job matching the filter plus the five most recently
// updated finished jobs matching it. Running jobs come first; each group is
// ordered by updatedAt descending. A missing or unreadable state dir yields
// an empty list.
export function listJobs(options: ListJobsOptions = {}): ProgressJob[] {
  const dir = progressStateDir();
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }

  const jobs: ProgressJob[] = [];
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    const parsed = readJobFile(join(dir, name));
    if (!parsed) continue;
    const job = withDerivedStatus(parsed);
    if (options.sessionID !== undefined && job.sessionID !== options.sessionID) {
      continue;
    }
    if (options.jobID !== undefined && job.jobID !== options.jobID) continue;
    jobs.push(job);
  }

  const running: ProgressJob[] = [];
  const finished: ProgressJob[] = [];
  for (const job of jobs) {
    if (job.status === "running") running.push(job);
    else finished.push(job);
  }
  running.sort(byUpdatedAtDescending);
  finished.sort(byUpdatedAtDescending);
  return running.concat(finished.slice(0, FINISHED_LIMIT));
}
