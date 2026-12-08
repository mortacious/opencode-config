// progress: OpenCode v2 server plugin entry (plugin id "progress").
//
// Server half: the "progress" tool and the "progress" RPC (progress.list)
// over the job state files written by bin/opencode-progress. The tool is the
// agent's on-demand query; the RPC feeds progress clients such as the
// footer. No runtime events are needed: every read reflects the state files
// on disk.
//
// The logging sink mirrors the profile-switcher JSONL pattern (console +
// appendFileSync, lazy mkdir, never-throw) but is kept tiny.
//
// All files ASCII only.

import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Plugin } from "@opencode/plugin";

import { Progress, progressListInputSchema } from "./rpc.js";
import { listJobs } from "./state.js";
import type { ListJobsOptions } from "./state.js";

const SERVICE = "progress";

const LOG_DIR = join(homedir(), ".local", "state", SERVICE);
const LOG_FILE = join(LOG_DIR, SERVICE + ".log");

// Tiny JSONL logger: console AND appended line in LOG_FILE. Never throws.
function log(message: string, level: "info" | "warn" = "info"): void {
  let line: string;
  try {
    line = JSON.stringify({
      ts: new Date().toISOString(),
      service: SERVICE,
      level,
      message,
    });
  } catch {
    return;
  }
  try {
    console.log(line);
  } catch {
    // logging must never break setup
  }
  try {
    appendFileSync(LOG_FILE, line + "\n");
    return;
  } catch {
    // fall through to the dir-creation retry
  }
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(LOG_FILE, line + "\n");
  } catch {
    // best-effort only
  }
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The tool's input is JSON Schema, so TypeScript sees `unknown` here. Accept
// only non-empty string filters and ignore extra keys. The implicit
// fallback session applies to a general listing only: an explicit jobID asks
// for one job by id, so it is not narrowed by the caller's session.
function jobFilter(input: unknown, fallbackSessionID?: string): ListJobsOptions {
  const filter: ListJobsOptions = {};
  if (isRecordObject(input)) {
    if (typeof input.jobID === "string" && input.jobID.length > 0) {
      filter.jobID = input.jobID;
    }
    if (typeof input.sessionID === "string" && input.sessionID.length > 0) {
      filter.sessionID = input.sessionID;
    }
  }
  if (
    filter.jobID === undefined &&
    filter.sessionID === undefined &&
    typeof fallbackSessionID === "string" &&
    fallbackSessionID.length > 0
  ) {
    filter.sessionID = fallbackSessionID;
  }
  return filter;
}

const TOOL_DESCRIPTION =
  "List progress-tracked command jobs. Returns every running job plus the " +
  "five most recently updated finished jobs for the calling session. Pass " +
  "jobID to look up one job, or sessionID to inspect another session.";

export default Plugin.define({
  id: "progress",
  async setup(ctx) {
    const registrations: Array<{ dispose: () => Promise<void> | void }> = [];

    log("progress server entry loaded");

    // The RPC surface: the footer (and any headless client) asks for jobs.
    try {
      if (ctx.rpc && typeof ctx.rpc.register === "function") {
        const registration = await ctx.rpc.register(Progress, {
          list: async (input: unknown) => ({
            jobs: listJobs(jobFilter(input)),
          }),
        });
        if (registration) registrations.push(registration);
        log("progress.list rpc registered");
      } else {
        log("ctx.rpc unavailable; progress.list disabled");
      }
    } catch (err) {
      log("progress.list rpc registration failed: " + String(err));
    }

    // The agent tool: an on-demand query scoped to the calling session unless
    // the caller names a job or another session.
    try {
      if (ctx.tool && typeof ctx.tool.transform === "function") {
        const registration = await ctx.tool.transform((editor) => {
          editor.add({
            name: "progress",
            description: TOOL_DESCRIPTION,
            options: { codemode: false },
            input: progressListInputSchema,
            execute: async (input, context) => {
              const jobs = listJobs(jobFilter(input, context.sessionID));
              return {
                content: JSON.stringify({ jobs }, null, 2),
                metadata: { jobs },
              };
            },
          });
        });
        if (registration) registrations.push(registration);
        log("progress tool registered");
      } else {
        log("ctx.tool unavailable; progress tool disabled");
      }
    } catch (err) {
      log("progress tool registration failed: " + String(err));
    }

    let unloaded = false;
    return async () => {
      if (unloaded) return;
      unloaded = true;
      for (const registration of registrations.splice(0, registrations.length)) {
        try {
          await registration.dispose();
        } catch {
          // ignore
        }
      }
      log("progress server entry unloaded");
    };
  },
});
