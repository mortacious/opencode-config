// profile-switcher: server-side `/profile` command.
//
// The TUI keymap layer owns the interactive slash again and forwards
// `list`/`current` (and malformed text) to this command; this module turns the
// raw prompt text into a profile action and formats the one-line reply.
// Parsing and formatting are pure so they can be unit-tested without the
// runtime; index.ts injects the RPC-backed dependencies.
//
// All files ASCII only.

import { isSafeProfileName } from "../shared/active-profile.js";

import type { LifecycleResult } from "./lifecycle.js";
import type {
  ProfileCurrentResult,
  ProfileListResult,
  ProfileSetResult,
} from "./rpc.js";

export type ProfileCommandAction =
  | "list"
  | "current"
  | "set"
  | "new"
  | "edit"
  | "rm";

// A lifecycle spec arrives either inline (the rest of the command line is the
// JSON object) or as a path handed to --spec that the lifecycle step reads.
// Parsing rejects a line that supplies both or neither.
export type ParsedProfileSpec =
  | { source: "inline"; value: Record<string, unknown> }
  | { source: "path"; path: string };

export type ParsedProfileCommand =
  | { action: "list" }
  | { action: "current" }
  | { action: "set"; name: string }
  | { action: "new"; name: string; base?: string; spec: ParsedProfileSpec }
  | { action: "edit"; name: string; spec: ParsedProfileSpec }
  | { action: "rm"; name: string; force: boolean }
  // A malformed new/edit/rm line. Carried through the union so the reply is a
  // one-line `profile:` message instead of a throw.
  | { action: "error"; message: string };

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
  // Create/update/remove a profile WITHOUT switching: the lifecycle operation
  // touches the profile directory only, never .active-profile, so the active
  // profile never changes. Optional because the TUI's local list/current
  // fallback constructs these deps and only runs on the home screen with no
  // session route, where no server-side write context exists; the server
  // command always supplies it.
  lifecycle?: (
    parsed:
      | { action: "new"; name: string; base?: string; spec: ParsedProfileSpec }
      | { action: "edit"; name: string; spec: ParsedProfileSpec }
      | { action: "rm"; name: string; force: boolean }
  ) => Promise<LifecycleResult>;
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
  "profile: usage - /profile list | current | set <name> | new <name> " +
  "[--base <profile>] (<json> | --spec <path>) | edit <name> " +
  "(<json> | --spec <path>) | rm <name> --yes [--force]";

// Split one whitespace-delimited token off the front of the text. `rest` keeps
// the remainder verbatim apart from surrounding whitespace, which matters for
// inline JSON because spaces inside it are part of the object.
function splitFirstToken(text: string): { head: string; rest: string } {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  if (match === null) return { head: "", rest: "" };
  return { head: match[1], rest: (match[2] ?? "").trim() };
}

function commandError(message: string): ParsedProfileCommand {
  return { action: "error", message };
}

// JSON.parse messages are usually one line already; collapse any whitespace so
// the reply stays a single line regardless of the runtime's wording.
function oneLineError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.replace(/\s+/g, " ").trim();
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeCommand(
  action: "new" | "edit",
  name: string,
  base: string | undefined,
  spec: ParsedProfileSpec
): ParsedProfileCommand {
  if (action === "new" && base !== undefined) {
    return { action: "new", name, base, spec };
  }
  return action === "new"
    ? { action: "new", name, spec }
    : { action: "edit", name, spec };
}

// Parse `new <name> [--base <profile>] (<json-object> | --spec <path>)` and
// `edit <name> (<json-object> | --spec <path>)`. Flags are read only before
// the spec; the first token that is not a known flag starts the inline JSON
// and the whole remainder of the line is that JSON.
function parseWriteCommand(
  action: "new" | "edit",
  text: string
): ParsedProfileCommand {
  if (!text) return commandError(action + " requires a profile name");
  const nameSplit = splitFirstToken(text);
  if (nameSplit.head.startsWith("-")) {
    return commandError(action + " requires a profile name before any flags");
  }
  if (!isSafeProfileName(nameSplit.head)) {
    return commandError(
      "invalid profile name: " + JSON.stringify(nameSplit.head)
    );
  }
  const name = nameSplit.head;
  let rest = nameSplit.rest;
  let base: string | undefined;
  let specPath: string | undefined;
  let inlineText: string | undefined;
  while (rest) {
    const token = splitFirstToken(rest);
    if (token.head === "--base") {
      if (action !== "new") {
        return commandError('unknown flag "--base" for ' + action);
      }
      if (base !== undefined) return commandError('duplicate flag "--base"');
      if (!token.rest) return commandError('"--base" requires a profile name');
      const next = splitFirstToken(token.rest);
      if (next.head.startsWith("-") || !isSafeProfileName(next.head)) {
        return commandError(
          "invalid base profile name: " + JSON.stringify(next.head)
        );
      }
      base = next.head;
      rest = next.rest;
      continue;
    }
    if (token.head === "--spec") {
      if (specPath !== undefined) return commandError('duplicate flag "--spec"');
      if (!token.rest) return commandError('"--spec" requires a path');
      const next = splitFirstToken(token.rest);
      if (next.head.startsWith("--")) {
        return commandError('"--spec" requires a path');
      }
      specPath = next.head;
      rest = next.rest;
      continue;
    }
    if (token.head.startsWith("--")) {
      return commandError(
        'unknown flag "' + token.head + '" for ' + action
      );
    }
    inlineText = rest;
    break;
  }
  if (inlineText !== undefined && specPath !== undefined) {
    return commandError("use either --spec <path> or inline JSON, not both");
  }
  if (inlineText === undefined && specPath === undefined) {
    return commandError(
      action + " requires --spec <path> or an inline JSON object"
    );
  }
  if (specPath !== undefined) {
    return writeCommand(action, name, base, { source: "path", path: specPath });
  }
  let value: unknown;
  try {
    value = JSON.parse(inlineText as string);
  } catch (err) {
    return commandError("invalid inline JSON: " + oneLineError(err));
  }
  if (!isJsonObject(value)) {
    return commandError("inline spec must be a JSON object");
  }
  return writeCommand(action, name, base, { source: "inline", value });
}

// Parse `rm <name> --yes [--force]`. --force alone is refused so a destructive
// removal always needs the explicit confirmation flag.
function parseRemoveCommand(text: string): ParsedProfileCommand {
  if (!text) return commandError("rm requires a profile name");
  const nameSplit = splitFirstToken(text);
  if (nameSplit.head.startsWith("-")) {
    return commandError("rm requires a profile name before any flags");
  }
  if (!isSafeProfileName(nameSplit.head)) {
    return commandError(
      "invalid profile name: " + JSON.stringify(nameSplit.head)
    );
  }
  const name = nameSplit.head;
  let rest = nameSplit.rest;
  let confirmed = false;
  let force = false;
  while (rest) {
    const token = splitFirstToken(rest);
    if (token.head === "--yes") {
      if (confirmed) return commandError('duplicate flag "--yes"');
      confirmed = true;
    } else if (token.head === "--force") {
      if (force) return commandError('duplicate flag "--force"');
      force = true;
    } else if (token.head.startsWith("--")) {
      return commandError('unknown flag "' + token.head + '" for rm');
    } else {
      return commandError(
        'unexpected argument for rm: ' + JSON.stringify(token.head)
      );
    }
    rest = token.rest;
  }
  if (!confirmed) {
    if (force) return commandError('"--force" requires "--yes"');
    return commandError('rm requires "--yes" to confirm');
  }
  return { action: "rm", name, force };
}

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
  if (parts[0] === "new" || parts[0] === "edit") {
    return parseWriteCommand(parts[0], rest.slice(parts[0].length).trim());
  }
  if (parts[0] === "rm") {
    return parseRemoveCommand(rest.slice(parts[0].length).trim());
  }
  return undefined;
}

// Collapse every whitespace run so a lifecycle message (or a value built from
// one) renders as exactly one line.
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// One reply line for a lifecycle result: a create/update success lists the
// role count, the default role, the file count (plus the delta line count
// when the operation reports a delta), the lifecycle note count, and the
// first lifecycle note when there is one; a remove success lists the file
// count and any leftover references; a failure is `profile: <code>: <message>`.
function lifecycleReply(result: LifecycleResult): string {
  if (!result.ok) {
    return oneLine("profile: " + result.code + ": " + result.message);
  }
  // Removal has no roles or default role: only the deleted files and, when
  // the lifecycle result reports them, the stale references it left behind.
  if (result.action === "remove") {
    const fields = ["files=" + result.files.length];
    if (result.references !== undefined) {
      fields.push("references=" + result.references.length);
    }
    return oneLine(
      "profile: removed " + result.name + ": " + fields.join("; ")
    );
  }
  const fields = [
    "roles=" + result.roles.length,
    "default=" + (result.defaultRole ?? "none"),
    "files=" + result.files.length,
  ];
  if (result.delta !== undefined) {
    fields.push("delta=" + result.delta.length);
  }
  if (result.notes.length > 0) {
    fields.push("notes=" + result.notes.length);
  }
  let reply =
    "profile: " + result.action + " " + result.name + ": " + fields.join("; ");
  if (result.notes.length > 0) {
    reply += "; note: " + result.notes[0];
  }
  return oneLine(reply);
}

export async function runProfileCommand(
  text: string,
  deps: ProfileCommandDeps,
  sessionID?: string
): Promise<string> {
  const parsed = parseProfileCommand(text);
  if (!parsed) return PROFILE_COMMAND_USAGE;
  if (parsed.action === "error") return "profile: " + parsed.message;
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
  if (
    parsed.action === "new" ||
    parsed.action === "edit" ||
    parsed.action === "rm"
  ) {
    const lifecycle = deps.lifecycle;
    if (lifecycle === undefined) {
      // No writable server context: the only caller without the dep is the
      // TUI's home-screen fallback, which has no session to route a write to.
      return "profile: write_failed: profile writes need an open session";
    }
    return lifecycleReply(await lifecycle(parsed));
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
