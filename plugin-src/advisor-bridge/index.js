// advisor-bridge plugin package: server half.
//
// Registers two direct (non-Code-Mode) tools:
//  - advisor_start: the orchestrator starts or continues its fixed advisor
//    session (one root session per orchestrator, history preserved).
//  - advisor_finish: the advisor sends its final report back to the
//    orchestrator without ending the fixed thread.
//
// The TUI half lives in tui.tsx (Step 03). Everything here is ASCII only.

import { Plugin } from "@opencode/plugin";

import { createBridgeModule } from "./lib/bridge.js";
import { DEFAULT_TITLE_PREFIX } from "./lib/defaults.js";

function warn(message, extra) {
  try {
    if (extra) console.warn("[advisor-bridge] " + message, extra);
    else console.warn("[advisor-bridge] " + message);
  } catch {
    // logging must never break plugin setup
  }
}

export default Plugin.define({
  id: "advisor-bridge",
  async setup(ctx) {
    const options =
      ctx && ctx.options && typeof ctx.options === "object" ? ctx.options : {};
    const agent =
      typeof options.agent === "string" ? options.agent.trim() : "";
    const titlePrefix =
      typeof options.titlePrefix === "string" && options.titlePrefix
        ? options.titlePrefix
        : DEFAULT_TITLE_PREFIX;

    if (!agent) {
      warn("options.agent is required; advisor tools were not registered.");
      return async () => {};
    }

    const bridge = createBridgeModule({
      ctx,
      options: { agent, titlePrefix },
      log(entry) {
        if (entry && (entry.level === "error" || entry.level === "warn")) {
          warn(entry.msg || "bridge warning", entry);
        }
      },
    });

    const registrations = [];
    let unloaded = false;

    try {
      const registration = await ctx.tool.transform((editor) => {
        editor.add(bridge.tools.advisor_start);
        editor.add(bridge.tools.advisor_finish);
      });
      if (registration) registrations.push(registration);
    } catch (err) {
      warn("tool registration failed", { error: String(err) });
    }

    return async () => {
      if (unloaded) return;
      unloaded = true;
      for (const registration of registrations.splice(0)) {
        try {
          await registration.dispose();
        } catch {
          // ignore dispose failures
        }
      }
    };
  },
});
