// subagent-view: OpenCode v2 server plugin entry (plugin id "subagent-view").
//
// Server half: an in-memory tracker of active child sessions plus the
// "subagents" RPC (subagents.list) that the TUI sidebar consumes. Every
// runtime event is fed to the tracker; the first list per parent seeds
// pre-existing children from the session store once, and events keep rows
// current afterwards. The TUI half (tui.tsx) owns the display.
//
// The logging sink mirrors the profile-switcher JSONL pattern (console +
// appendFileSync, lazy mkdir, never-throw) but is kept tiny.
//
// All files ASCII only.

import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Plugin } from "@opencode/plugin";

import { Subagents } from "./rpc.js";
import { createChildSeeder } from "./seed.js";
import { createSubagentTracker, subagentRowFromSession } from "./tracker.js";
import type { SubagentSeedRow } from "./tracker.js";

const SERVICE = "subagent-view";

const STATE_DIR = join(homedir(), ".local", "state", SERVICE);
const LOG_FILE = join(STATE_DIR, SERVICE + ".log");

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
    mkdirSync(STATE_DIR, { recursive: true });
    appendFileSync(LOG_FILE, line + "\n");
  } catch {
    // best-effort only
  }
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The package-local @opencode/plugin types (2.0.21) predate
// SessionDomain.list, while the runtime (2.3.2) exposes it. Isolate the
// version-skew cast in one accessor so the rest of the file stays precisely
// typed.
interface SessionListCall {
  (input?: { parentID?: string; limit?: number; cursor?: string }): Promise<unknown>;
}

function sessionListOf(ctx: { session?: unknown }): SessionListCall | null {
  const session = ctx.session;
  if (!isRecordObject(session) || typeof session.list !== "function") return null;
  return session.list.bind(session) as SessionListCall;
}

// The same package-local typings predate the experimental idle session hook,
// while the runtime (2.3.2) exposes it: SessionHooks["experimental.idle"] is
// SessionIdle { sessionID, background }, where background holds one entry per
// still-running job (kind shell | subagent | image | codemode, each with its
// own id field). Only the list length matters here, so the entry type stays a
// narrow kind-tagged record. Isolate this skew cast like sessionListOf.
type RuntimeIdleBackgroundKind = "shell" | "subagent" | "image" | "codemode";

interface RuntimeIdleBackground {
  readonly kind: RuntimeIdleBackgroundKind;
  readonly [key: string]: unknown;
}

interface RuntimeSessionIdle {
  readonly sessionID: string;
  readonly background: ReadonlyArray<RuntimeIdleBackground>;
}

interface SessionIdleHookRegistration {
  dispose: () => Promise<void> | void;
}

interface SessionIdleHookCall {
  (
    name: "experimental.idle",
    callback: (input: RuntimeSessionIdle) => Promise<void> | void
  ): Promise<SessionIdleHookRegistration | null | undefined>;
}

function sessionIdleHookOf(ctx: { session?: unknown }): SessionIdleHookCall | null {
  const session = ctx.session;
  if (!isRecordObject(session) || typeof session.hook !== "function") return null;
  return session.hook.bind(session) as SessionIdleHookCall;
}

export default Plugin.define({
  id: "subagent-view",
  async setup(ctx) {
    const tracker = createSubagentTracker({ now: () => new Date() });
    const registrations: Array<{ dispose: () => Promise<void> | void }> = [];
    let closing = false;
    let eventIterator: AsyncIterator<unknown> | null = null;

    log("subagent-view server entry loaded");

    // Seeding: the first list call per parent scans the session store once so
    // children created before this plugin (re)loaded still appear. Later
    // calls read the tracker only; events keep rows current. The helper owns
    // the one-time guard and the in-flight dedupe across concurrent polls.
    const sessionList = sessionListOf(ctx);
    const seeder = createChildSeeder({
      listSessions: async (input) => {
        if (!sessionList) throw new Error("ctx.session.list is unavailable");
        return sessionList(input);
      },
      // The seeder filters by parent; mapping stays here so seed.ts imports
      // nothing and still loads under plain Node for its tests.
      seedRows: (records) => {
        const rows: SubagentSeedRow[] = [];
        for (const record of records) {
          const row = subagentRowFromSession(record);
          if (row) rows.push(row);
        }
        tracker.seed(rows);
      },
      log,
    });

    // The RPC surface: the sidebar (and any headless client) asks for the
    // tracked rows of one parent session, and the footer for one session's
    // background jobs.
    try {
      if (ctx.rpc && typeof ctx.rpc.register === "function") {
        const registration = await ctx.rpc.register(Subagents, {
          list: async (input: unknown) => {
            const parentSessionID =
              input && typeof (input as { parentSessionID?: unknown }).parentSessionID === "string"
                ? (input as { parentSessionID: string }).parentSessionID
                : "";
            if (parentSessionID) {
              await seeder.ensure(parentSessionID);
            }
            return { subagents: tracker.list(parentSessionID) };
          },
          background: async (input: unknown) => {
            const sessionID =
              input && typeof (input as { sessionID?: unknown }).sessionID === "string"
                ? (input as { sessionID: string }).sessionID
                : "";
            return { entries: tracker.background(sessionID) };
          },
        });
        if (registration) registrations.push(registration);
        log("subagents rpc registered");
      } else {
        log("ctx.rpc unavailable; subagents.list disabled");
      }
    } catch (err) {
      log("subagents rpc registration failed: " + String(err));
    }

    // The 2.3.2 experimental.idle hook reports background work still running
    // when a session goes idle (a live shell, subagent, image, or codemode
    // job). A non-empty list is what keeps a child with a background job
    // visible as "waiting" instead of dropping it to idle, and the normalized
    // entries are what the footer's subagents.background call serves. The hook
    // also runs again when the job finishes, which is the signal that clears
    // the entry.
    const idleHook = sessionIdleHookOf(ctx);
    if (idleHook) {
      try {
        const registration = await idleHook("experimental.idle", (input) => {
          if (closing) return;
          try {
            const sessionID =
              input && typeof input.sessionID === "string" ? input.sessionID : "";
            const background =
              input && Array.isArray(input.background) ? input.background : [];
            tracker.noteBackground(sessionID, background);
          } catch (err) {
            log("idle hook handler failed: " + String(err));
          }
        });
        if (registration && typeof registration.dispose === "function") {
          registrations.push(registration);
          log("experimental.idle hook registered");
        } else {
          log("experimental.idle hook returned no registration; waiting stays shell-fed");
        }
      } catch (err) {
        log("experimental.idle hook registration failed: " + String(err));
      }
    } else {
      log("ctx.session.hook unavailable; experimental.idle waiting state disabled");
    }

    // Every event goes to the tracker. A handler failure must only skip that
    // event, never kill the subscription.
    async function handleEvent(event: unknown): Promise<void> {
      if (closing) return;
      try {
        tracker.handleEvent(event);
      } catch (err) {
        log("event handler failed: " + String(err));
      }
    }

    void (async () => {
      try {
        const stream = ctx.event.subscribe();
        eventIterator = stream[Symbol.asyncIterator]();
        while (!closing) {
          const { value, done } = await eventIterator.next();
          if (done || closing) break;
          void handleEvent(value);
        }
      } catch (err) {
        if (!closing) {
          log("event subscription ended with error: " + String(err));
        }
      }
      try {
        if (eventIterator && typeof eventIterator.return === "function") {
          await eventIterator.return();
        }
      } catch {
        // ignore
      }
    })();

    let unloaded = false;
    return async () => {
      if (unloaded) return;
      unloaded = true;
      closing = true;
      for (const registration of registrations.splice(0, registrations.length)) {
        try {
          await registration.dispose();
        } catch {
          // ignore
        }
      }
      try {
        if (eventIterator && typeof eventIterator.return === "function") {
          await eventIterator.return();
          eventIterator = null;
        }
      } catch {
        // ignore
      }
      log("subagent-view server entry unloaded");
    };
  },
});
