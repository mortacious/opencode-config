// fusion-channel: report module.
//
// The child -> orchestrator channel: the `report` tool appends one JSON line
// to the durable inbox (~/.local/state/opencode/fusion-inbox.jsonl) and
// mirrors it live to the parent session (delivery "steer" when priority is
// "now", else "queue"). This module is report-only: it tracks no sessions
// and steers nothing.
//
// Structured logging goes to ${HOME}/.local/state/opencode/fusion-channel.log
// (see lib/log.js).

import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { log } from "./log.js";

const DEFAULT_INBOX = path.join(
  homedir(),
  ".local",
  "state",
  "opencode",
  "fusion-inbox.jsonl",
);

// Durable channel-log path. Test seams: createReportModule({inboxPath}) wins,
// else FUSION_CHANNEL_INBOX_FILE (read lazily, like lib/log.js), else the live
// state file. Tests must never append to the live file.
export function inboxFile() {
  const override = process.env.FUSION_CHANNEL_INBOX_FILE;
  if (typeof override === "string" && override.trim()) return override;
  return DEFAULT_INBOX;
}

// Append one JSON line to the inbox. Creates the state dir on demand, and
// prefixes a newline when the existing file does not end with one, so a
// previous (or externally edited) last line is never corrupted. Throws on
// real I/O failure; the caller decides how loud to be.
export function appendInboxLine(file, entry) {
  const target = typeof file === "string" && file.trim() ? file : inboxFile();
  mkdirSync(path.dirname(target), { recursive: true });
  let prefix = "";
  try {
    const st = statSync(target);
    if (st.size > 0) {
      const fd = openSync(target, "r");
      try {
        const buf = Buffer.alloc(1);
        const n = readSync(fd, buf, 0, 1, st.size - 1);
        if (n === 1 && buf[0] !== 0x0a) prefix = "\n";
      } finally {
        closeSync(fd);
      }
    }
  } catch {
    // missing file: plain append below creates it
  }
  // JSON.stringify escapes newlines, so one entry is always exactly one line.
  appendFileSync(target, prefix + JSON.stringify(entry) + "\n");
  return target;
}

const REPORT_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      description: "What the orchestrator should know, in one or two sentences.",
    },
    kind: {
      type: "string",
      enum: ["note", "question", "blocker"],
      description: "note (default) = information; question = needs an answer; blocker = cannot proceed.",
    },
    priority: {
      type: "string",
      enum: ["now", "next"],
      description: "now delivers mid-run with delivery \"steer\"; next (default) queues.",
    },
  },
  required: ["message"],
};

const REPORT_DESCRIPTION =
  "Report an important mid-task discovery to the orchestrating parent session. Durable inbox line plus live delivery (immediate for priority \"now\", queued for \"next\"). Blockers and completion still belong in your final report.";

export function createReportModule({ ctx, inboxPath } = {}) {
  const inbox = typeof inboxPath === "string" && inboxPath.trim() ? inboxPath : inboxFile();

  const reportTool = {
    name: "report",
    description: REPORT_DESCRIPTION,
    options: { codemode: false },
    input: REPORT_INPUT_SCHEMA,
    execute: async (input, context) => {
      try {
        const sessionID = context && context.sessionID;
        if (!sessionID) {
          return { content: "report: no calling session; the message was not sent." };
        }
        const message = input && typeof input.message === "string" ? input.message : "";
        if (!message.trim()) {
          return { content: "report: message is required." };
        }
        const kind =
          input && (input.kind === "question" || input.kind === "blocker")
            ? input.kind
            : "note";
        const priority = input && input.priority === "now" ? "now" : "next";

        let info = null;
        let lookupError = null;
        try {
          info = await ctx.session.get({ sessionID });
        } catch (err) {
          lookupError = err;
        }
        const parentSessionID =
          info && typeof info.parentID === "string" && info.parentID
            ? info.parentID
            : null;
        const agent = info && typeof info.agent === "string" ? info.agent : "unknown";
        if (!parentSessionID) {
          return {
            content:
              "report: this session has no orchestrator parent" +
              (lookupError ? " (parent lookup failed: " + String(lookupError) + ")" : "") +
              "; the message was not sent.",
          };
        }

        // Durable channel first: one JSON line, even if the live mirror fails.
        const entry = {
          ts: new Date().toISOString(),
          parentSessionID,
          fromSessionID: sessionID,
          agent,
          kind,
          priority,
          message,
        };
        let durable = false;
        let inboxError = null;
        try {
          appendInboxLine(inbox, entry);
          durable = true;
        } catch (err) {
          inboxError = err;
          log({
            module: "report",
            level: "error",
            msg: "report inbox append failed",
            fromSessionID: sessionID,
            inbox,
            error: String(err),
          });
        }

        const text =
          "[report kind=" +
          kind +
          " from=" +
          agent +
          " session=" +
          sessionID +
          "] " +
          message;
        const delivery = priority === "now" ? "steer" : "queue";
        try {
          await ctx.session.prompt({ sessionID: parentSessionID, text, delivery });
        } catch (err) {
          log({
            module: "report",
            level: "warn",
            msg: "report live delivery failed (inbox only)",
            fromSessionID: sessionID,
            parentSessionID,
            durable,
            error: String(err),
          });
          return {
            content:
              "report: live delivery to the orchestrator failed (" +
              String(err) +
              "); " +
              (durable
                ? "delivered to the inbox only (" + inbox + ")."
                : "the inbox write also failed" +
                  (inboxError ? " (" + String(inboxError) + ")" : "") +
                  "; the message was lost."),
            metadata: { parentSessionID, kind, priority, live: false },
          };
        }
        log({
          module: "report",
          level: "info",
          msg: "report delivered",
          fromSessionID: sessionID,
          parentSessionID,
          kind,
          priority,
          live: true,
        });
        return {
          content:
            "report delivered to the orchestrator (" +
            parentSessionID +
            ") live via " +
            delivery +
            (durable ? " and recorded in the inbox" : "") +
            ".",
          metadata: { parentSessionID, kind, priority, live: true },
        };
      } catch (err) {
        log({
          module: "report",
          level: "error",
          msg: "report tool failed",
          error: String(err && err.stack ? err.stack : err),
        });
        return { content: "report: failed: " + String(err) };
      }
    },
  };

  return { tools: { report: reportTool } };
}
