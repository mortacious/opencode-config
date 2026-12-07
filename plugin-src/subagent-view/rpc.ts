// subagent-view: shared RPC definition (rpc id "subagents") used by the
// server plugin (index.ts) and consumed by the TUI sidebar (tui.tsx).
//
// Methods:
//  - list: the tracked active child rows of one parent session, direct
//    children only, running first, then by start time. The server is the
//    single source: the TUI never scans sessions itself.
//
// Schema format: JSON Schema (no validator dependency), per the installed
// @opencode/plugin/rpc typings (both `methods` and `events` are required on
// runtime 2.3.2). JSON Schema values surface as `unknown` in TypeScript, so
// this module also exports the concrete result shape for narrowing at the
// call sites.
//
// All files ASCII only.

import { Rpc } from "@opencode/plugin/rpc";

import type { SubagentRow } from "./tracker.js";

export type { SubagentRow } from "./tracker.js";

export interface SubagentsListResult {
  subagents: SubagentRow[];
}

export const Subagents = Rpc.define({
  id: "subagents",
  methods: {
    list: {
      input: {
        type: "object",
        properties: {
          parentSessionID: { type: "string" },
        },
        required: ["parentSessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          subagents: {
            type: "array",
            items: {
              type: "object",
              properties: {
                sessionID: { type: "string" },
                agent: { type: "string" },
                title: { type: "string" },
                status: { type: "string", enum: ["running", "idle"] },
                startedAt: { type: "string" },
              },
              required: ["sessionID", "agent", "title", "status", "startedAt"],
              additionalProperties: false,
            },
          },
        },
        required: ["subagents"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
