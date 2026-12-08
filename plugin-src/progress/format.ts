// progress: pure one-line formatter for the TUI footer status.
//
// Input is the ProgressJob[] returned by the progress.list RPC. The footer
// shows the most recently updated running job with a "+N" count of the other
// running jobs; when nothing runs it briefly reports the most recently
// finished job if that job was updated within the last 10 seconds; otherwise
// it renders nothing. Output is ASCII, single-line, and capped at 60 columns.
//
// The running metric prefers percent, then current/total, then elapsed time.
// percent/current/total may be a number, a raw string or null, so both forms
// are normalized here. eta and rate are appended when present, and the
// command (or jobID when the command is empty) is the job label.
//
// All files ASCII only.

import type { ProgressJob } from "./state.js";

export const MAX_FOOTER_LENGTH = 60;
export const DONE_WINDOW_MS = 10_000;

// Graceful single-line truncation.
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 3) return value.slice(0, Math.max(0, max));
  return value.slice(0, max - 3) + "...";
}

// Collapse every whitespace run (including newlines) into one space, so the
// footer is always a single visual line.
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = oneLine(value);
  return trimmed.length > 0 ? trimmed : undefined;
}

// A numeric or raw-string percent as one short label. Strings already
// carrying a "%" keep it; both number and bare strings gain one.
function percentText(value: ProgressJob["percent"]): string | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(Math.round(value)) + "%" : undefined;
  }
  const raw = nonEmptyString(value);
  if (!raw) return undefined;
  return raw.endsWith("%") ? raw : raw + "%";
}

function scalarText(value: ProgressJob["current"]): string | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : undefined;
  }
  return nonEmptyString(value);
}

function ratioText(
  current: ProgressJob["current"],
  total: ProgressJob["total"]
): string | undefined {
  const left = scalarText(current);
  const right = scalarText(total);
  if (!left || !right) return undefined;
  return left + "/" + right;
}

function parseTime(value: string): number | undefined {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

// Compact elapsed label: 12s, 3m05s, 1h02m.
function durationText(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return totalSeconds + "s";
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0
      ? totalMinutes + "m" + String(seconds).padStart(2, "0") + "s"
      : totalMinutes + "m";
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0
    ? hours + "h" + String(minutes).padStart(2, "0") + "m"
    : hours + "h";
}

// Most recently updated job; jobID breaks ties deterministically the same way
// state.ts orders the RPC result.
function latestJob(jobs: readonly ProgressJob[]): ProgressJob | undefined {
  let best: ProgressJob | undefined;
  let bestTime = -Infinity;
  for (const job of jobs) {
    if (!job) continue;
    const time = parseTime(job.updatedAt) ?? -Infinity;
    if (
      !best ||
      time > bestTime ||
      (time === bestTime && job.jobID < best.jobID)
    ) {
      best = job;
      bestTime = time;
    }
  }
  return best;
}

function jobLabel(job: ProgressJob): string {
  return nonEmptyString(job.command) ?? nonEmptyString(job.jobID) ?? "job";
}

// Build the running line while reserving room for the "+N" suffix, so the
// other-running count survives even when the command is long.
function runningLine(
  job: ProgressJob,
  otherRunning: number,
  now: number
): string {
  const head: string[] = ["Progress"];
  const metric =
    percentText(job.percent) ??
    ratioText(job.current, job.total) ??
    (() => {
      const started = parseTime(job.startedAt);
      return started === undefined ? undefined : durationText(now - started);
    })();
  if (metric) head.push(metric);
  const eta = nonEmptyString(job.eta);
  if (eta) head.push("eta " + eta);
  const rate = nonEmptyString(job.rate);
  if (rate) head.push(rate);

  const count = otherRunning > 0 ? "+" + otherRunning : "";
  let line = head.join(" ");
  const countSuffix = count ? " " + count : "";
  // One column separates the head from the label.
  const room = MAX_FOOTER_LENGTH - line.length - countSuffix.length - 1;
  if (room > 0) {
    line += " " + truncate(jobLabel(job), room);
  }
  line += countSuffix;
  return truncate(oneLine(line), MAX_FOOTER_LENGTH);
}

// One-line footer text, or undefined when there is nothing to show.
// `now` is a millisecond timestamp (Date.now() by default) used for the 10s
// done window and the elapsed fallback.
export function formatProgressFooter(
  jobs: readonly ProgressJob[],
  now: number = Date.now()
): string | undefined {
  if (!Array.isArray(jobs) || jobs.length === 0) return undefined;

  const running = jobs.filter((job) => job && job.status === "running");
  if (running.length > 0) {
    const job = latestJob(running);
    if (!job) return undefined;
    return runningLine(job, running.length - 1, now);
  }

  const finished = jobs.filter(
    (job) => job && (job.status === "done" || job.status === "failed")
  );
  const job = latestJob(finished);
  if (!job) return undefined;
  const updated = parseTime(job.updatedAt);
  if (updated === undefined) return undefined;
  if (now - updated > DONE_WINDOW_MS) return undefined;

  const verb = job.status === "failed" ? "Failed " : "Done ";
  return truncate(oneLine(verb + jobLabel(job)), MAX_FOOTER_LENGTH);
}
