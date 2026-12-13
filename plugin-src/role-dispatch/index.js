// role-dispatch: role-aware delegation on top of the host's native
// delegation tool.
//
// setup() transforms the tool registry once. Inside the transform it probes
// the native delegation tool ("subagent" or "task"), captures its execute,
// and registers "delegate", a thin wrapper that resolves the active role
// profile per call and injects the selected role's model. The native tool is
// left untouched.
//
// Transforms replay on every registry rebuild, against a fresh base registry,
// so the callback runs again and re-adds "delegate" there. A missing native
// tool warns once and still registers "delegate", whose calls fail with a
// clear tool error instead of a missing-tool message.

import { Plugin } from "@opencode/plugin";

import { createDelegateTool } from "./src/delegate-tool.js";
import { findNativeTool } from "./src/native-tool.js";

function normalizeOptions(value) {
  const raw = value && typeof value === "object" ? value : {};
  const options = {};
  if (typeof raw.profilesDir === "string" && raw.profilesDir.trim() !== "") {
    options.profilesDir = raw.profilesDir.trim();
  }
  if (typeof raw.profile === "string" && raw.profile.trim() !== "") {
    options.profile = raw.profile.trim();
  }
  if (typeof raw.command === "string" && raw.command.trim() !== "") {
    options.command = raw.command.trim();
  }
  return options;
}

export default Plugin.define({
  id: "role-dispatch",
  async setup(ctx) {
    const options = normalizeOptions(ctx && ctx.options);
    let warnedMissing = false;

    let registration;
    try {
      registration = await ctx.tool.transform((editor) => {
        const native = findNativeTool(editor);
        if (!native && !warnedMissing) {
          warnedMissing = true;
          console.warn(
            "[role-dispatch] WARNING: no native delegation tool found " +
              '(probed ids "subagent", "task"); the "delegate" tool is ' +
              "registered but will error.",
          );
        }
        // Replays run against a fresh registry, so this lookup normally
        // misses and the add below applies to the fresh base.
        const existing = typeof editor.get === "function" ? editor.get("delegate") : undefined;
        if (existing) return;
        editor.add(createDelegateTool({ ctx, options, native }));
      });
    } catch (error) {
      const reason = error && error.message ? error.message : String(error);
      console.warn(
        "[role-dispatch] WARNING: tool registration failed; delegate is unavailable: " + reason,
      );
      return;
    }

    let disposed = false;
    return async () => {
      if (disposed) return;
      disposed = true;
      try {
        await registration.dispose();
      } catch {
        // Disposal is best effort.
      }
    };
  },
});
