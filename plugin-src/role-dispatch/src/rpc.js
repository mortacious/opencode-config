// Roles RPC surface: list profiles, show the active one, and switch.
//
// The definition uses plain JSON schemas (the shape the installed Rpc.define
// accepts) and registers on ctx.rpc. Handler failures are reported through
// context.error with a declared error code, so a bad profile or a missing
// store surfaces as an RPC error instead of throwing across the boundary.
//
// The returned registration is owned by the caller (index.js disposes it).

import { Rpc } from "@opencode/plugin/rpc";

import {
  listProfiles,
  loadActiveProfile,
  resolvePluginProfilesDir,
} from "./profile-store.js";
import { switchProfile } from "./switch.js";

const NULLABLE_STRING = { anyOf: [{ type: "string" }, { type: "null" }] };

const ERROR_DATA = {
  type: "object",
  properties: { message: { type: "string" } },
  required: ["message"],
  additionalProperties: false,
};

const AGENT_UPDATED = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        agent: { type: "string" },
        model: { type: "string" },
        source: { type: "string" },
      },
      required: ["agent", "model", "source"],
      additionalProperties: false,
    },
  ],
};

const SWITCH_REPORT = {
  type: "object",
  properties: {
    name: { type: "string" },
    profileName: { type: "string" },
    agentUpdated: AGENT_UPDATED,
    migrated: { type: "number" },
    skipped: { type: "number" },
    failed: { type: "number" },
    errors: { type: "array", items: { type: "string" } },
  },
  required: [
    "name",
    "profileName",
    "agentUpdated",
    "migrated",
    "skipped",
    "failed",
    "errors",
  ],
  additionalProperties: false,
};

export const ROLES_RPC = Rpc.define({
  id: "roles",
  methods: {
    list: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          profiles: { type: "array", items: { type: "string" } },
          active: NULLABLE_STRING,
        },
        required: ["profiles", "active"],
        additionalProperties: false,
      },
      errors: { role_error: ERROR_DATA },
    },
    current: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          active: NULLABLE_STRING,
          profile: { type: "object", additionalProperties: true },
        },
        required: ["active"],
        additionalProperties: false,
      },
      errors: { role_error: ERROR_DATA },
    },
    use: {
      input: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1 },
          directory: { type: "string" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: SWITCH_REPORT,
      errors: { switch_failed: ERROR_DATA },
    },
  },
  events: {},
});

function errorText(error) {
  return error && error.message ? error.message : String(error);
}

function fail(context, code, error) {
  const message = errorText(error);
  if (context && typeof context.error === "function") {
    return context.error(code, message, { message });
  }
  throw new Error(message);
}

function locationOf(ctx) {
  return ctx && ctx.location && typeof ctx.location.directory === "string"
    ? ctx.location.directory
    : undefined;
}

function buildHandlers(ctx, options) {
  const opts = options && typeof options === "object" ? options : {};

  return {
    list: async (input, context) => {
      try {
        const profilesDir = resolvePluginProfilesDir({
          optionDir: opts.profilesDir,
        });
        const profiles = listProfiles(profilesDir);
        const active = loadActiveProfile({
          profilesDir,
          optionProfile: opts.profile,
          locationDir: locationOf(ctx),
          env: process.env,
        });
        return { profiles, active: active.ok ? active.name : null };
      } catch (error) {
        return fail(context, "role_error", error);
      }
    },
    current: async (input, context) => {
      try {
        const profilesDir = resolvePluginProfilesDir({
          optionDir: opts.profilesDir,
        });
        const active = loadActiveProfile({
          profilesDir,
          optionProfile: opts.profile,
          locationDir: locationOf(ctx),
          env: process.env,
        });
        if (!active.ok) return { active: null };
        return { active: active.name, profile: active.profile };
      } catch (error) {
        return fail(context, "role_error", error);
      }
    },
    use: async (input, context) => {
      try {
        const requested =
          input && typeof input.directory === "string" && input.directory.trim() !== ""
            ? input.directory.trim()
            : locationOf(ctx);
        return await switchProfile({
          ctx,
          options: opts,
          name: input && typeof input.name === "string" ? input.name : "",
          locationDir: requested,
          env: process.env,
        });
      } catch (error) {
        return fail(context, "switch_failed", error);
      }
    },
  };
}

// Register the roles RPC on ctx. Returns the RpcRegistration, or null when the
// host has no RPC surface. Throws only if ctx.rpc.register itself throws.
export async function registerRoleRpc(ctx, options) {
  if (!ctx || !ctx.rpc || typeof ctx.rpc.register !== "function") return null;
  return ctx.rpc.register(ROLES_RPC, buildHandlers(ctx, options));
}
