// profile-switcher: server-side `/profile` command.
//
// The TUI keymap layer owns the interactive slash again and forwards
// `list`/`current` (and malformed text) to this command; this module turns the
// raw prompt text into a profile action and formats the one-line reply.
// Parsing and formatting are pure so they can be unit-tested without the
// runtime; index.ts injects the RPC-backed dependencies.
//
// All files ASCII only.

import type {
  ProfileCurrentResult,
  ProfileListResult,
  ProfileSetResult,
} from "./rpc.js";

export type ProfileCommandAction = "list" | "current" | "set";

export type ParsedProfileCommand =
  | { action: "list" }
  | { action: "current" }
  | { action: "set"; name: string };

export interface ProfileCommandDeps {
  list: () => Promise<ProfileListResult>;
  current: () => Promise<ProfileCurrentResult>;
  switchProfile: (
    name: string,
    // The session that invoked /profile, when the server command knows it.
    // Passed through so a switch can rewrite that (running) session's model
    // immediately instead of waiting for the tracked migration.
    sessionID?: string
  ) => Promise<ProfileSwitchOutcome>;
}

export type ProfileSwitchOutcome =
  | { ok: true; result: ProfileSetResult }
  | {
      ok: false;
      code: "unknown_profile" | "roles_sync_failed";
      message: string;
      data: { name: string } | { name: string; output: string };
    };

export const PROFILE_COMMAND_USAGE =
  "profile: usage - /profile list | current | set <name>";

// Strip one leading `/profile` or `profile` token (the server may hand over
// either the whole prompt or only its arguments). Anything else is treated as
// arguments to `/profile`.
export function parseProfileCommand(
  text: string
): ParsedProfileCommand | undefined {
  let rest = typeof text === "string" ? text.trim() : "";
  const leading = /^\/?profile(?=\s|$)/.exec(rest);
  if (leading) rest = rest.slice(leading[0].length).trim();
  if (!rest) return { action: "list" };
  const parts = rest.split(/\s+/);
  if (parts[0] === "list" && parts.length === 1) return { action: "list" };
  if (parts[0] === "current" && parts.length === 1) {
    return { action: "current" };
  }
  if (parts[0] === "set" && parts.length === 2) {
    return { action: "set", name: parts[1] };
  }
  return undefined;
}

export async function runProfileCommand(
  text: string,
  deps: ProfileCommandDeps,
  sessionID?: string
): Promise<string> {
  const parsed = parseProfileCommand(text);
  if (!parsed) return PROFILE_COMMAND_USAGE;
  if (parsed.action === "list") {
    const list = await deps.list();
    const names = list.profiles.map((entry) => entry.name).join(", ");
    return "profile: active=" + list.active + "; available: " + names;
  }
  if (parsed.action === "current") {
    const current = await deps.current();
    const agents = current.agents?.length ?? 0;
    const roles =
      current.roles && current.roles.length > 0
        ? String(current.roles.length)
        : "none";
    return (
      "profile: active=" +
      current.active +
      "; agents=" +
      agents +
      "; roles=" +
      roles
    );
  }
  const outcome = await deps.switchProfile(parsed.name, sessionID);
  if (!outcome.ok) return "profile: " + outcome.message;
  return (
    "profile: switched to " +
    outcome.result.active +
    "; applied=" +
    outcome.result.applied.length +
    "; warnings=" +
    outcome.result.warnings.length
  );
}
