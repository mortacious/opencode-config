// The "delegate" tool: resolve the active role profile, inject the role's
// model, and forward to the captured native delegation execute.
//
// This is a thin wrapper. It does not open sessions, manage child lifecycles,
// or reinterpret native arguments; unknown native fields pass through. The
// profile lookup happens per call, so a profile switch takes effect on the
// next delegate call without a server restart.
//
// Errors are Tool.Error instances (the host's tool failure type) so the
// calling agent sees a self-describing result instead of a generic crash.

import { Error as ToolError } from "@opencode/plugin/promise/tool";

import {
  loadActiveProfile,
  resolvePluginProfilesDir,
} from "./profile-store.js";
import { stripDelegateInput } from "./native-tool.js";

const DELEGATE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    role: {
      type: "string",
      description: "Role name from the active profile; defaults to its defaultRole.",
    },
    agent: {
      type: "string",
      description: "Native agent to launch.",
    },
    description: {
      type: "string",
      description: "Short task description.",
    },
    prompt: {
      type: "object",
      description:
        'Task prompt for the delegate, passed as { "text": "..." } so the call ' +
        "row stays compact.",
      properties: {
        text: {
          type: "string",
          description: "The full task prompt for the delegate.",
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  required: ["agent", "description", "prompt"],
  additionalProperties: true,
};

// The wrapper forwards the native structured result unchanged, so it accepts
// any structured output. The host requires a declared schema whenever a tool
// result carries `output`; this fallback satisfies that contract for hosts
// whose native delegation tool exposes no output schema.
const DELEGATE_OUTPUT_SCHEMA = {};

function toolError(message) {
  return new ToolError({ message, metadata: { roleDispatch: message } });
}

// Resolve the directory that scopes the profile: the session's own location
// when the host can supply it, otherwise the plugin's location.
async function sessionDirectory(ctx, sessionID) {
  if (
    ctx &&
    ctx.session &&
    typeof ctx.session.get === "function" &&
    typeof sessionID === "string" &&
    sessionID !== ""
  ) {
    try {
      const info = await ctx.session.get({ sessionID });
      const directory =
        info && info.location && typeof info.location.directory === "string"
          ? info.location.directory
          : "";
      if (directory !== "") return directory;
    } catch {
      // Fall back to the plugin location.
    }
  }
  return ctx && ctx.location && typeof ctx.location.directory === "string"
    ? ctx.location.directory
    : undefined;
}

async function profileForCall(options, ctx, sessionID) {
  let profilesDir;
  try {
    profilesDir = resolvePluginProfilesDir({ optionDir: options.profilesDir });
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    throw toolError("delegate cannot resolve the profiles directory: " + reason);
  }
  const active = loadActiveProfile({
    profilesDir,
    optionProfile: options.profile,
    locationDir: await sessionDirectory(ctx, sessionID),
    env: process.env,
  });
  if (!active.ok) {
    throw toolError(
      'delegate cannot load the active role profile from "' +
        profilesDir +
        '": ' +
        active.errors.join("; "),
    );
  }
  return active.profile;
}

// Prefix the native message with the role and model while keeping the original
// error object (and therefore its type) whenever its message is writable.
function decorateNativeError(error, role, model) {
  const prefix = 'delegate role "' + role + '" (' + model + ") failed: ";
  if (error instanceof Error) {
    try {
      error.message = prefix + error.message;
      return error;
    } catch {
      const wrapped = new Error(prefix + error.message);
      wrapped.cause = error;
      return wrapped;
    }
  }
  return new Error(prefix + String(error));
}

// Merge role/model into a fresh metadata object; the native metadata is never
// mutated.
function withRoleMetadata(result, role, model) {
  const base =
    result && typeof result === "object" && !Array.isArray(result)
      ? result
      : { content: String(result) };
  const nativeMetadata =
    base.metadata && typeof base.metadata === "object" && !Array.isArray(base.metadata)
      ? base.metadata
      : {};
  return { ...base, metadata: { ...nativeMetadata, role, model } };
}

export function createDelegateTool({ ctx, options, native }) {
  const opts = options && typeof options === "object" ? options : {};
  const nativeOptions =
    native && native.options && typeof native.options === "object" ? native.options : {};
  const toolOptions = { codemode: false };
  // Carry a declarative native permission gate when the host exposes one.
  // The installed native subagent tool's options are {codemode:false}, so on
  // this host there is no permission field to copy; the native execute is the
  // gate. Keep the copy for hosts that do expose one.
  if (nativeOptions.permission !== undefined) {
    toolOptions.permission = nativeOptions.permission;
  }
  return {
    name: "delegate",
    description:
      "Delegate work to a subagent using a role from the active role profile. " +
      "role defaults to the profile's defaultRole and selects the model injected " +
      "into the native delegation call. The prompt is passed as { \"text\": \"...\" } " +
      "and unwrapped to the native prompt string before forwarding; native-only " +
      "arguments (background, workdir, sessionID, task_id, ...) pass through " +
      "unchanged.",
    options: toolOptions,
    input: DELEGATE_INPUT_SCHEMA,
    output:
      native && native.output !== undefined ? native.output : DELEGATE_OUTPUT_SCHEMA,
    execute: async (input, context) => {
      if (!native || typeof native.execute !== "function") {
        throw toolError(
          'no native delegation tool is available (probed ids "subagent", "task"); ' +
            "delegate cannot forward",
        );
      }

      const profile = await profileForCall(
        opts,
        ctx,
        context && typeof context.sessionID === "string" ? context.sessionID : undefined,
      );
      const requested =
        input && typeof input === "object" && typeof input.role === "string"
          ? input.role.trim()
          : "";
      const role = requested !== "" ? requested : profile.defaultRole;
      if (!Object.hasOwn(profile.roles, role)) {
        throw toolError(
          'unknown role "' + role + '"; roles: ' + Object.keys(profile.roles).join(", "),
        );
      }

      const model = profile.roles[role].model;
      if (typeof model !== "string" || model.trim() === "" || !model.includes("/")) {
        throw toolError(
          'role "' + role + '" has no usable model (expected "<provider>/<model>")',
        );
      }

      const clean = stripDelegateInput(input);
      let result;
      try {
        result = await native.execute({ ...clean, model }, context);
      } catch (error) {
        throw decorateNativeError(error, role, model);
      }
      return withRoleMetadata(result, role, model);
    },
  };
}
