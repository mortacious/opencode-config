// subagent-view: shared RPC definition (rpc id "subagents") used by the
// server plugin (index.ts) and consumed by the TUI sidebar (tui.tsx).
//
// Methods:
//  - list: the tracked child rows of one parent session, direct
//    children only, running first, then waiting, then idle; idle rows carry
//    their finishedAt. The server is the single source: the TUI never scans
//    sessions itself.
//  - background: the background jobs still running for one session (the
//    experimental.idle report of that session when known, else the entries it
//    owns in an ancestor's report). The TUI footer reads this; the server
//    tracker is the single source.
//
// Schema format: JSON Schema (no validator dependency), per the installed
// @opencode/plugin/rpc typings (both `methods` and `events` are required on
// runtime 2.3.2). JSON Schema values surface as `unknown` in TypeScript, so
// this module also exports the concrete result shape for narrowing at the
// call sites.
//
// All files ASCII only.

import { Rpc } from "@opencode/plugin/rpc";

import type { SubagentBackgroundEntry, SubagentRow } from "./tracker.js";

export type { SubagentBackgroundEntry, SubagentRow } from "./tracker.js";

export interface SubagentsListResult {
  subagents: SubagentRow[];
}

export interface SubagentsBackgroundResult {
  entries: SubagentBackgroundEntry[];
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
                status: { type: "string", enum: ["running", "waiting", "idle"] },
                startedAt: { type: "string" },
                // Epoch ms of the last transition into idle; absent while
                // running/waiting and for rows that never ran.
                finishedAt: { type: "number" },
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
    background: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                kind: {
                  type: "string",
                  enum: ["shell", "subagent", "image", "codemode"],
                },
                label: { type: "string" },
                ownerSessionID: { type: "string" },
                // Present for kind "subagent": the child session to open and
                // whose model the footer shows.
                childSessionID: { type: "string" },
              },
              required: ["kind", "label", "ownerSessionID"],
              additionalProperties: false,
            },
          },
        },
        required: ["entries"],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
