// role-dispatch: role-aware delegation, a per-request role table, and
// server-side profile switching.
//
// setup() wires everything once:
// - transforms the tool registry: probes the native delegation tool
//   ("subagent" or "task"), captures its execute, and registers "delegate", a
//   thin wrapper that resolves the active role profile per call and injects
//   the selected role's model. The native tool is left untouched.
// - registers the "context" session hook once: appends the active profile's
//   compact role table to the request's system parts, with a metadata marker
//   for dedupe. The hook fails soft (no profile, invalid profile, or store
//   error injects nothing and logs at most once).
// - applies the active profile's defaultRole model to the default agent and
//   registers the roles RPC (list/current/use).
//
// Transforms replay on every registry rebuild, against a fresh base registry,
// so the callback runs again and re-adds "delegate" there. A missing native
// tool warns once and still registers "delegate", whose calls fail with a
// clear tool error instead of a missing-tool message. Missing optional host
// APIs are logged once and disable only their feature; setup never throws.

import { Plugin } from "@opencode/plugin";

import { createDelegateTool } from "./src/delegate-tool.js";
import { injectRoleTable } from "./src/inject.js";
import { findNativeTool } from "./src/native-tool.js";
import { registerRoleRpc } from "./src/rpc.js";
import { applyActiveProfileToAgent, disposeSwitchState } from "./src/switch.js";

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

    // The "profile" option is honored here but is invisible to the profile
    // switcher/sidebar and the bootstrap, which resolve without it. Warn once
    // so a divergence from OC_PROFILE is not silent.
    if (options.profile) {
      console.warn(
        '[role-dispatch] WARNING: the "profile" plugin option is set; it ' +
          "outranks OC_PROFILE for role-dispatch only, while the profile " +
          "switcher/sidebar and bootstrap resolve without it. Prefer " +
          "OC_PROFILE or the /roles picker.",
      );
    }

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

    if (!ctx || !ctx.agent || typeof ctx.agent.transform !== "function") {
      console.warn(
        "[role-dispatch] WARNING: ctx.agent.transform is unavailable; " +
          "profile models will not be applied.",
      );
    } else {
      try {
        await applyActiveProfileToAgent({ ctx, options, env: process.env });
      } catch (error) {
        const reason = error && error.message ? error.message : String(error);
        console.warn(
          "[role-dispatch] WARNING: applying the active profile model failed: " + reason,
        );
      }
    }

    let rpcRegistration = null;
    if (!ctx || !ctx.rpc || typeof ctx.rpc.register !== "function") {
      console.warn(
        "[role-dispatch] WARNING: ctx.rpc.register is unavailable; roles RPC is disabled.",
      );
    } else {
      try {
        rpcRegistration = await registerRoleRpc(ctx, options);
      } catch (error) {
        const reason =
          error && error.stack
            ? error.stack
            : error && error.message
              ? error.message
              : String(error);
        console.warn("[role-dispatch] WARNING: roles RPC registration failed: " + reason);
      }
    }

    if (
      !ctx ||
      !ctx.session ||
      typeof ctx.session.list !== "function" ||
      typeof ctx.session.switchModel !== "function"
    ) {
      console.warn(
        "[role-dispatch] WARNING: ctx.session list/switchModel is unavailable; " +
          "roles.use cannot migrate sessions.",
      );
    }

    if (!registration && !hookRegistration && !rpcRegistration) return;

    let disposed = false;
    return async () => {
      if (disposed) return;
      disposed = true;
      try {
        if (rpcRegistration && typeof rpcRegistration.dispose === "function") {
          await rpcRegistration.dispose();
        }
      } catch {
        // Disposal is best effort.
      }
      try {
        await disposeSwitchState(ctx);
      } catch {
        // Disposal is best effort.
      }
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
