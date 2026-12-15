// profile-tool: the model-facing `profile` tool (plugin "profile-switcher").
//
// The tool is a thin adapter over lifecycle.ts - it creates, updates, or
// removes a profile spec and returns the lifecycle result as structured
// output. It never switches the active profile and never writes
// .active-profile; the permission gate (action "profile") and the lifecycle
// guards are the only authorization paths.
//
// Error contract: every rejection is thrown as
//   Error("profile <code>: <one-line message>")
// using the lifecycle error codes (invalid_spec, invalid_name, not_confirmed,
// exists, unknown_profile, ...). A missing spec for create/update and a
// remove without confirm: true are rejected before any environment read.
//
// All files ASCII only.

import type {
  LifecycleEnv,
  LifecycleResult,
  ProfileSpec,
} from "./lifecycle.js";

// The lifecycle operations the tool calls. Injected so tests (and the plugin)
// can exercise the mapping without importing the engine's filesystem paths.
export type ProfileToolLifecycle = {
  create: (
    args: { name: string; spec: ProfileSpec; base?: string },
    env: LifecycleEnv
  ) => Promise<LifecycleResult>;
  update: (
    args: { name: string; spec: ProfileSpec },
    env: LifecycleEnv
  ) => Promise<LifecycleResult>;
  remove: (
    args: { name: string; confirm?: boolean; force?: boolean },
    env: LifecycleEnv
  ) => Promise<LifecycleResult>;
};

export type ProfileToolDeps = {
  // Builds a fresh lifecycle environment per call (the plugin re-reads the
  // active profile and the config catalog on every invocation).
  buildEnv: () => Promise<LifecycleEnv>;
  lifecycle: ProfileToolLifecycle;
};

export type ProfileToolAction = "create" | "update" | "remove";

// Raw tool input after normalization. `spec` is carried as a record for
// create/update; lifecycle.ts validates its shape.
export type ProfileToolInput = {
  action: ProfileToolAction;
  name: string;
  spec?: Record<string, unknown>;
  base?: string;
  confirm?: boolean;
  force?: boolean;
};

// JSON schema for the tool input. `spec` is required at execute time for
// create/update (the schema cannot express that condition), and `confirm` must
// be exactly true for remove.
export const profileToolInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["action", "name"],
  properties: {
    action: {
      type: "string",
      enum: ["create", "update", "remove"],
      description:
        "create a new profile, update an existing profile, or remove a profile.",
    },
    name: {
      type: "string",
      description: "Profile name (one safe path segment).",
    },
    spec: {
      type: "object",
      description:
        "Profile spec (roles, agents, defaultRole, escalation, tools); " +
        "required for create and update, ignored for remove.",
      additionalProperties: false,
      properties: {
        name: { type: "string" },
        roles: { type: "object" },
        agents: { type: "object" },
        defaultRole: { type: "string" },
        escalation: { type: "array", items: { type: "string" } },
        tools: { type: "object" },
      },
    },
    base: {
      type: "string",
      description:
        "Existing profile to base a create on (create only; defaults to " +
        "the active profile when readable, else built from scratch).",
    },
    confirm: {
      type: "boolean",
      description:
        "Must be exactly true to remove a profile; remove without it is " +
        "rejected with not_confirmed.",
    },
    force: {
      type: "boolean",
      description:
        "Remove only: allow removing a profile that .active-profile still " +
        "references.",
    },
  },
} as const;

// The host requires a declared output schema when a result carries `output`.
export const profileToolOutputSchema = { type: "object" } as const;

export const profileToolDescription =
  "Create, update, or remove an opencode profile spec. create writes " +
  'profiles/<name>/roles.json, opencode.jsonc, and profile.json from a spec ' +
  "(optionally based on an existing profile); update regenerates those three " +
  "files for an existing profile; remove deletes the profile directory. " +
  "Guards: the spec is validated before anything is written, the name must be " +
  'a safe path segment, "default" is protected from removal, the last ' +
  "remaining profile cannot be removed, and remove requires confirm: true " +
  "(pass force: true to remove a profile that .active-profile still " +
  "references). No action switches the active profile or writes " +
  ".active-profile.";

function failure(code: string, message: string): Error {
  const oneLine = message.replace(/\s+/g, " ").trim();
  return new Error("profile " + code + ": " + oneLine);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeInput(raw: unknown): ProfileToolInput {
  const input = asRecord(raw);
  const action = input?.action;
  if (action !== "create" && action !== "update" && action !== "remove") {
    throw failure(
      "invalid_spec",
      'action must be "create", "update", or "remove"'
    );
  }
  const name = input?.name;
  if (typeof name !== "string" || name.trim() === "") {
    throw failure("invalid_name", "name must be a non-empty string");
  }
  const spec = input?.spec;
  if (spec !== undefined && asRecord(spec) === undefined) {
    throw failure("invalid_spec", "spec must be an object");
  }
  if (action !== "remove" && spec === undefined) {
    throw failure("invalid_spec", "spec is required for " + action);
  }
  const base = input?.base;
  if (base !== undefined && typeof base !== "string") {
    throw failure("invalid_spec", "base must be a string");
  }
  const confirm = input?.confirm;
  if (action === "remove" && confirm !== true) {
    throw failure(
      "not_confirmed",
      'removing profile "' + name + '" requires confirm: true'
    );
  }
  const force = input?.force;
  if (force !== undefined && typeof force !== "boolean") {
    throw failure("invalid_spec", "force must be a boolean");
  }
  return {
    action,
    name,
    ...(spec !== undefined
      ? { spec: spec as Record<string, unknown> }
      : {}),
    ...(base !== undefined ? { base } : {}),
    ...(typeof confirm === "boolean" ? { confirm } : {}),
    ...(force !== undefined ? { force } : {}),
  };
}

// Map a LifecycleSuccess to the plain, JSON-serializable tool output. Fields
// that only some operations produce (delta, base, references, ...) are
// included only when present.
function successOutput(
  result: Extract<LifecycleResult, { ok: true }>
): Record<string, unknown> {
  const output: Record<string, unknown> = {
    ok: true,
    action: result.action,
    name: result.name,
    files: result.files,
    notes: result.notes,
    roles: result.roles,
  };
  if (result.defaultRole !== undefined) output.defaultRole = result.defaultRole;
  if (result.agentMap !== undefined) output.agentMap = result.agentMap;
  if (result.escalation !== undefined) output.escalation = result.escalation;
  if (result.base !== undefined) output.base = result.base;
  if (result.references !== undefined) output.references = result.references;
  if (result.delta !== undefined) output.delta = result.delta;
  return output;
}

export function createProfileTool(deps: ProfileToolDeps) {
  return {
    name: "profile",
    description: profileToolDescription,
    options: { codemode: false },
    input: profileToolInputSchema,
    output: profileToolOutputSchema,
    execute: async (raw: unknown) => {
      const input = normalizeInput(raw);
      let env: LifecycleEnv;
      try {
        env = await deps.buildEnv();
      } catch (err) {
        // Same fallback as the command path: an env build failure is a
        // one-line write_failed rejection, never an escaping raw error.
        throw failure(
          "write_failed",
          err instanceof Error ? err.message : String(err)
        );
      }
      let result: LifecycleResult;
      if (input.action === "create") {
        result = await deps.lifecycle.create(
          {
            name: input.name,
            spec: input.spec as ProfileSpec,
            ...(input.base !== undefined ? { base: input.base } : {}),
          },
          env
        );
      } else if (input.action === "update") {
        result = await deps.lifecycle.update(
          { name: input.name, spec: input.spec as ProfileSpec },
          env
        );
      } else {
        result = await deps.lifecycle.remove(
          {
            name: input.name,
            confirm: input.confirm === true,
            force: input.force === true,
          },
          env
        );
      }
      if (!result.ok) {
        throw failure(result.code, result.message);
      }
      return { output: successOutput(result) };
    },
  };
}
