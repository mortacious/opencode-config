// advisor-bridge: TUI half.
//
// Best-effort focus of the newly created fixed advisor tab. The server half
// creates one root advisor session on the first advise round; this half
// watches session.created and, when the new root session belongs to the
// configured advisor agent and its title starts with the configured prefix,
// opens and focuses its tab via ui.tabs.focus().
//
// Later advise rounds reuse the same session, so no further focus happens
// here: the advisor tab persists after an update and is switched to manually.
// Every failure is caught and logged; when focus returns false (tabs
// disabled) the user switches manually.
//
// Everything here is ASCII only.

import { Plugin } from "@opencode/plugin/tui";

import { DEFAULT_TITLE_PREFIX } from "./lib/defaults.js";
import { shouldFocusSession } from "./lib/focus.js";

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export default Plugin.define({
  id: "advisor-bridge.tui",
  async setup(context) {
    const options =
      context && context.options && typeof context.options === "object"
        ? context.options
        : {};
    const titlePrefix =
      typeof options.titlePrefix === "string" && options.titlePrefix
        ? options.titlePrefix
        : DEFAULT_TITLE_PREFIX;
    const agent =
      typeof options.agent === "string" ? options.agent.trim() : "";

    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = context.data.on("session.created", (event) => {
        if (!shouldFocusSession(event, titlePrefix, agent)) return;
        const sessionID = event.data.sessionID;
        try {
          const focused = context.ui.tabs.focus(sessionID);
          if (!focused) {
            console.warn(
              "[advisor-bridge.tui] session tabs are disabled; switch to " +
                sessionID +
                " manually",
            );
          }
        } catch (err) {
          console.warn(
            "[advisor-bridge.tui] focusing the advisor tab failed; switch to " +
              sessionID +
              " manually: " +
              errorText(err),
          );
        }
      });
    } catch (err) {
      console.warn(
        "[advisor-bridge.tui] session.created subscription unavailable: " +
          errorText(err),
      );
      return async () => {};
    }

    return () => {
      try {
        unsubscribe();
      } catch {
        // best-effort cleanup
      }
    };
  },
});
