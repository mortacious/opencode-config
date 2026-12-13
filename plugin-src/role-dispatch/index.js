// role-dispatch: role-aware delegation and a per-request role table.
//
// setup() does two things once:
// - transforms the tool registry: probes the native delegation tool
//   ("subagent" or "task"), captures its execute, and registers "delegate", a
//   thin wrapper that resolves the active role profile per call and injects
//   the selected role's model. The native tool is left untouched.
// - registers the "context" session hook once: appends the active profile's
//   compact role table to the request's system parts, with a metadata marker
//   for dedupe. The hook fails soft (no profile, invalid profile, or store
//   error injects nothing and logs at most once).
//
// Transforms replay on every registry rebuild, against a fresh base registry,
// so the callback runs again and re-adds "delegate" there. A missing native
// tool warns once and still registers "delegate", whose calls fail with a
// clear tool error instead of a missing-tool message.

import { Plugin } from "@opencode/plugin";

import { createDelegateTool } from "./src/delegate-tool.js";
import { injectRoleTable } from "./src/inject.js";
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

    let registration = null;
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
    }

    let hookRegistration = null;
    if (ctx && ctx.session && typeof ctx.session.hook === "function") {
      try {
        const onContext = injectRoleTable({ ctx, options });
        hookRegistration = await ctx.session.hook("context", onContext);
      } catch (error) {
        const reason = error && error.message ? error.message : String(error);
        console.warn(
          "[role-dispatch] WARNING: context hook registration failed; " +
            "role table injection is unavailable: " +
            reason,
        );
      }
    }

    if (!registration && !hookRegistration) return;

    let disposed = false;
    return async () => {
      if (disposed) return;
      disposed = true;
      try {
        if (hookRegistration && typeof hookRegistration.dispose === "function") {
          await hookRegistration.dispose();
        }
      } catch {
        // Disposal is best effort.
      }
      try {
        if (registration && typeof registration.dispose === "function") {
          await registration.dispose();
        }
      } catch {
        // Disposal is best effort.
      }
    };
  },
});
