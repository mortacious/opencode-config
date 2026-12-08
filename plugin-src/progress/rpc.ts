// progress: shared RPC definition (rpc id "progress") used by the server
// plugin (index.ts) and consumed by progress clients such as the footer.
//
// Methods:
//  - list: the running jobs plus the five most recently updated finished
//    jobs, optionally narrowed by sessionID and jobID. The server is the
//    single source: clients never scan the state files themselves.
//
// Schema format: JSON Schema (no validator dependency), per the installed
// @opencode/plugin/rpc typings (both `methods` and `events` are required on
// runtime 2.3.2). JSON Schema values surface as `unknown` in TypeScript, so
// this module also exports the concrete result shape for narrowing at the
// call sites.
//
// All files ASCII only.

import { Rpc } from "@opencode/plugin/rpc";

import type { ProgressJob } from "./state.js";

export type { ProgressJob } from "./state.js";

export interface ProgressListResult {
  jobs: ProgressJob[];
}

// Shared with index.ts so the agent tool and the RPC accept the same filter.
export const progressListInputSchema = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    jobID: { type: "string" },
  },
  additionalProperties: false,
} as const;

const progressJobSchema = {
  type: "object",
  properties: {
    jobID: { type: "string" },
    sessionID: { type: ["string", "null"] },
    command: { type: "string" },
    pid: { type: "number" },
    status: { type: "string", enum: ["running", "done", "failed"] },
    percent: { type: ["number", "string", "null"] },
    current: { type: ["number", "string", "null"] },
    total: { type: ["number", "string", "null"] },
    eta: { type: ["string", "null"] },
    rate: { type: ["string", "null"] },
    message: { type: ["string", "null"] },
    startedAt: { type: "string" },
    updatedAt: { type: "string" },
    exitCode: { type: ["number", "null"] },
  },
  required: [
    "jobID",
    "sessionID",
    "command",
    "pid",
    "status",
    "percent",
    "current",
    "total",
    "eta",
    "rate",
    "message",
    "startedAt",
    "updatedAt",
    "exitCode",
  ],
  additionalProperties: false,
} as const;

export const Progress = Rpc.define({
  id: "progress",
  methods: {
    list: {
      input: progressListInputSchema,
      output: {
        type: "object",
        properties: {
          jobs: {
            type: "array",
            items: progressJobSchema,
          },
        },
        required: ["jobs"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
