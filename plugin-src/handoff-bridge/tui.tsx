// handoff-bridge: TUI half (plugin id "handoff-bridge.tui").
//
// Listens for session.created and focuses the new tab when the event is the
// root handoff session this TUI created: no parent, the configured agent, a
// title starting with the configured prefix, and the same workspace directory.
// Fail-soft: a false focus or a thrown error only logs a warning, never
// breaks the event stream.
//
// All files ASCII only.

import { Plugin } from "@opencode/plugin/tui";

import { focusOptions, shouldFocus } from "./lib/focus.ts";

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function eventSessionID(event: unknown): string | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  const record = event as Record<string, unknown>;
  if (typeof record.sessionID === "string" && record.sessionID !== "") {
    return record.sessionID;
  }
  const data = record.data;
  if (typeof data === "object" && data !== null) {
    const nested = (data as Record<string, unknown>).sessionID;
    if (typeof nested === "string" && nested !== "") return nested;
  }
  return undefined;
}

export default Plugin.define({
  id: "handoff-bridge.tui",
  async setup(context) {
    const disposers: Array<() => void> = [];
    const raw = context.options ?? {};
    const options = focusOptions(raw, context.location?.directory);

    try {
      const remove = context.data.on("session.created", (event) => {
        try {
          if (!shouldFocus(event, options)) return;
          const sessionID = eventSessionID(event);
          if (!sessionID) return;
          const focused = context.ui.tabs.focus(sessionID);
          if (!focused) {
            console.warn(
              "[handoff-bridge.tui] tab focus declined for " +
                sessionID +
                " (session tabs disabled?)",
            );
          }
        } catch (err) {
          console.warn("[handoff-bridge.tui] tab focus failed: " + errorText(err));
        }
      });
      disposers.push(remove);
    } catch (err) {
      console.warn("[handoff-bridge.tui] session.created listener unavailable: " + errorText(err));
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // best-effort cleanup
        }
      }
    };
  },
});
