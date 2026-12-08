// fusion-channel plugin package.
//
// The one-way Fusion report channel: the `report` tool lets a child write a
// mid-run note/question/blocker to the orchestrator - a durable JSON-lines
// inbox plus live delivery via ctx.session.prompt. This plugin is report-only:
// it registers no commands, no RPC, and tracks no child sessions.
//
// Structured logging goes to ${HOME}/.local/state/opencode/fusion-channel.log
// (see lib/log.js).

import { Plugin } from "@opencode/plugin";

import { log } from "./lib/log.js";
import { createReportModule } from "./lib/report.js";

export default Plugin.define({
  id: "fusion-channel",
  async setup(ctx) {
    log({ module: "channel", level: "info", msg: "setup (load/reload)" });

    // ---------------- report tool ----------------
    // The only registration: the `report` tool (child -> orchestrator).
    const report = createReportModule({ ctx });
    let regReportTools = null;
    try {
      regReportTools = await ctx.tool.transform((editor) => {
        editor.add(report.tools.report);
      });
      log({
        module: "report",
        level: "info",
        msg: "report tool registered",
      });
    } catch (err) {
      log({
        module: "report",
        level: "error",
        msg: "report tool registration failed",
        error: String(err && err.stack ? err.stack : err),
      });
    }

    let unloaded = false;
    return async () => {
      log({ module: "channel", level: "info", msg: "unloaded" });
      if (unloaded) return;
      unloaded = true;
      try {
        if (regReportTools && typeof regReportTools.dispose === "function") {
          await regReportTools.dispose();
        }
      } catch {
        // ignore
      }
      log({ module: "channel", level: "info", msg: "cleanup complete" });
    };
  },
});
