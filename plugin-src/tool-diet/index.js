// tool-diet: remove tools the active profile denies from every model request.
//
// Failure this plugin addresses: agent-level denies with resource: "*" already
// hide tools from the prompt, but the profile-level tools.deny list
// (profiles/<name>/roles.json) has no static permission rule yet, so those
// tool ids would still ride every model request and cost context. This plugin
// deletes matching entries from the mutable SessionContext.tools record that
// ctx.session.hook("context", ...) receives, so a denied tool is neither
// described to the model nor callable.
//
// The session directory and the active profile are read fresh on every call:
// a session_move or a profile switch applies on the next request. Profile
// resolution follows plugin-src/shared/active-profile.js with this consumer's
// usability rule (profiles/<name>/roles.json is a file). Deny loading is
// fail-soft: a missing file, bad JSON, or a non-array deny list removes
// nothing and never throws into the request.

import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Plugin } from "@opencode/plugin";

import { isSafeProfileName, resolveProfile } from "../shared/active-profile.js";

// index.js lives at <config>/plugin-src/tool-diet/index.js, so two levels up is
// the config dir (the same CONFIG_DIR that fusion-bootstrap derives).
const CONFIG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The deny consumer needs profiles/<name>/roles.json: a candidate naming a
// profile without it is stale (deleted, renamed, or overlay-only) and is
// skipped by the shared resolver instead of shadowing the next candidate.
function profileHasRoles(configDir, name) {
  if (!isSafeProfileName(name)) return false;
  try {
    return fs.statSync(join(configDir, "profiles", name, "roles.json")).isFile();
  } catch {
    return false;
  }
}

// Reads profiles/<name>/roles.json fresh and returns tools.deny, keeping only
// string entries. Returns null on any miss (absent file, bad JSON, missing
// tools) and for a non-array deny list; an empty array removes nothing.
export function loadDenyPatterns(configDir, profile) {
  if (!isSafeProfileName(profile)) return null;
  let data;
  try {
    data = JSON.parse(
      fs.readFileSync(join(configDir, "profiles", profile, "roles.json"), "utf8"),
    );
  } catch {
    return null;
  }
  const tools = data && typeof data === "object" ? data.tools : null;
  const deny = tools && typeof tools === "object" ? tools.deny : null;
  if (!Array.isArray(deny)) return null;
  return deny.filter((pattern) => typeof pattern === "string" && pattern !== "");
}

// Anchored wildcard: `*` matches any run of characters and every other
// character is literal. "counsel_*" matches "counsel_ask" and "counsel_write",
// never "counseling".
export function compileDenyPattern(pattern) {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp("^" + source + "$");
}

// Deletes every entry of the mutable event.tools record whose id matches a
// deny pattern; returns the removed ids. A malformed event or pattern list is
// a no-op.
export function applyDeny(event, patterns) {
  if (!event || typeof event !== "object") return [];
  if (!Array.isArray(patterns) || patterns.length === 0) return [];
  const tools = event.tools;
  if (!tools || typeof tools !== "object" || Array.isArray(tools)) return [];
  let matchers;
  try {
    matchers = patterns.map(compileDenyPattern);
  } catch {
    return [];
  }
  const removed = [];
  for (const id of Object.keys(tools)) {
    if (matchers.some((matcher) => matcher.test(id))) {
      delete tools[id];
      removed.push(id);
    }
  }
  return removed;
}

// Testable decision core.
// options: { configDir?, env?, getSession? }
export function createContextHandler(options = {}) {
  const configDir =
    typeof options.configDir === "string" ? options.configDir : CONFIG_DIR;
  const env = options.env && typeof options.env === "object" ? options.env : process.env;
  const getSession =
    typeof options.getSession === "function" ? options.getSession : null;

  // The session's own directory, reread on every request: a session_move
  // changes it, so caching would keep the previous profile's deny list. The
  // plugin context's directory is deliberately not a fallback - that is the
  // config location, not the session's - so a failed lookup resolves the
  // profile from the env overrides and the global record only.
  async function sessionDirectory(sessionID) {
    if (!getSession || typeof sessionID !== "string" || !sessionID) return "";
    try {
      const info = await getSession({ sessionID });
      const location = info && typeof info === "object" ? info.location : null;
      if (
        location &&
        typeof location === "object" &&
        typeof location.directory === "string"
      ) {
        return location.directory;
      }
    } catch {
      // No directory: resolution continues with the env overrides and records.
    }
    return "";
  }

  return async function onContext(event) {
    try {
      if (!event || typeof event !== "object") return;
      const directory = await sessionDirectory(event.sessionID);
      const profile = resolveProfile({
        env,
        configDir,
        directory,
        profileExists: (name) => profileHasRoles(configDir, name),
      });
      const patterns = loadDenyPatterns(configDir, profile);
      if (!patterns) return;
      applyDeny(event, patterns);
    } catch {
      // Tool removal must never fail the model request it decorates.
    }
  };
}

export default Plugin.define({
  id: "tool-diet",
  async setup(ctx) {
    const onContext = createContextHandler({
      configDir: CONFIG_DIR,
      env: process.env,
      getSession: (args) => ctx.session.get(args),
    });

    const registration = await ctx.session.hook("context", onContext);
    console.log(
      "[tool-diet] context hook registered (deny patterns from the active profile's roles.json)",
    );

    return async () => {
      await registration?.dispose?.();
    };
  },
});
