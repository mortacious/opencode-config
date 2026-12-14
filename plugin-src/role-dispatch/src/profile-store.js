// Profile store for the generic role-dispatch plugin.
//
// Directory resolution, in order:
//   explicit optionDir (absolute, "~/" expanded against home, or relative to
//     baseDir when the caller supplies one)
//   > $ROLE_DISPATCH_PROFILES_DIR (same expansion rules)
//   > <xdg>/opencode/profiles      (xdg argument, else $XDG_CONFIG_HOME)
//   > <home>/.config/opencode/profiles
//
// Relative paths only resolve when baseDir is supplied; the plugin passes the
// config repo root derived from its own location. Standalone installs should
// use absolute or "~/" paths.
//
// The active-profile state file lives beside the profiles directory, at
// <profilesDir>/../.active-profile (the config root), using the v1 grammar
// documented in ./active-profile.js. A profile is a directory
// <profilesDir>/<name>/profile.json that validates against
// ./profile-schema.js.
//
// Modules stay dependency-free and side-effect free until a function is
// called; every filesystem error is reported through the result object or a
// thrown Error with the offending path.

import fs from "node:fs";
import os from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  activeProfilePath,
  isSafeProfileName,
  resolveActiveProfile,
  writeActiveProfileRecord,
} from "./active-profile.js";
import { validateProfile } from "./profile-schema.js";

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

let warnedBaseDir = false;

// The config repo root, derived from this module's location:
// plugin-src/role-dispatch/src -> two levels above the package directory.
// Returns undefined (and warns once) when that root has no opencode.jsonc, so
// relative profilesDir paths fall back to the absolute defaults.
export function configBaseDir() {
  try {
    const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
    const root = resolve(packageDir, "..", "..");
    if (isFile(join(root, "opencode.jsonc"))) return root;
  } catch {
    // Fall through to the warning.
  }
  if (!warnedBaseDir) {
    warnedBaseDir = true;
    console.warn(
      "[role-dispatch] WARNING: no opencode.jsonc found above the plugin; " +
        'relative profilesDir paths use the absolute defaults (standalone ' +
        'installs should use an absolute or "~/" path).',
    );
  }
  return undefined;
}

function resolveDir(value, home, baseDir, label) {
  if (value === "~") return home;
  if (value.startsWith("~/")) return join(home, value.slice(2));
  if (isAbsolute(value)) return value;
  if (baseDir) return resolve(baseDir, value);
  throw new Error(
    label +
      ' must be absolute or start with "~/" (got ' +
      JSON.stringify(value) +
      '); standalone installs should use an absolute or "~/" path',
  );
}

export function resolveProfilesDir(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const home =
    typeof opts.home === "string" && opts.home !== "" ? opts.home : os.homedir();
  const baseDir =
    typeof opts.baseDir === "string" && opts.baseDir !== "" ? resolve(opts.baseDir) : "";

  const optionDir = typeof opts.optionDir === "string" ? opts.optionDir.trim() : "";
  if (optionDir !== "") {
    return resolveDir(optionDir, home, baseDir, "profilesDir option");
  }

  const env = opts.env && typeof opts.env === "object" ? opts.env : process.env;
  const envDir =
    typeof env.ROLE_DISPATCH_PROFILES_DIR === "string"
      ? env.ROLE_DISPATCH_PROFILES_DIR.trim()
      : "";
  if (envDir !== "") {
    return resolveDir(envDir, home, baseDir, "ROLE_DISPATCH_PROFILES_DIR");
  }

  const explicitXdg = typeof opts.xdg === "string" ? opts.xdg.trim() : "";
  const envXdg = typeof env.XDG_CONFIG_HOME === "string" ? env.XDG_CONFIG_HOME.trim() : "";
  const xdg = explicitXdg !== "" ? explicitXdg : envXdg;
  if (xdg !== "") return join(xdg, "opencode", "profiles");
  return join(home, ".config", "opencode", "profiles");
}

// Plugin-facing resolution: derive the config repo root from this package's
// location. When no opencode.jsonc exists above it, a relative option cannot
// be anchored, so it is omitted and the env/XDG/home chain applies
// (configBaseDir warns once); an absolute or "~/" option still wins.
export function resolvePluginProfilesDir(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const baseDir = configBaseDir();
  const raw = typeof opts.optionDir === "string" ? opts.optionDir.trim() : "";
  const relative =
    raw !== "" && raw !== "~" && !raw.startsWith("~/") && !isAbsolute(raw);
  return resolveProfilesDir({
    optionDir: baseDir || !relative ? opts.optionDir : undefined,
    baseDir,
    env: opts.env,
  });
}

export function profilePath(dir, name) {
  if (typeof dir !== "string" || dir === "") {
    throw new Error("profilePath: profiles directory must be a non-empty string");
  }
  if (!isSafeProfileName(name)) {
    throw new Error("profilePath: invalid profile name " + JSON.stringify(name));
  }
  return join(dir, name, "profile.json");
}

// Profile names that have a profile.json in dir, sorted. A missing or
// unreadable directory lists nothing.
export function listProfiles(dir) {
  if (typeof dir !== "string" || dir === "") return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!isSafeProfileName(entry.name)) continue;
    let stat;
    try {
      stat = fs.statSync(join(dir, entry.name));
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    if (!isFile(profilePath(dir, entry.name))) continue;
    names.push(entry.name);
  }
  return names.sort();
}

// Load and validate one profile. Returns {ok:true, name, profile} or
// {ok:false, errors}; never throws for missing files or bad content.
export function loadProfile(dir, name) {
  if (!isSafeProfileName(name)) {
    return { ok: false, errors: ["invalid profile name " + JSON.stringify(name)] };
  }
  const file = profilePath(dir, name);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const reason = error && error.code ? error.code : "read error";
    return {
      ok: false,
      errors: ['profile "' + name + '" is not readable at ' + file + " (" + reason + ")"],
    };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    return {
      ok: false,
      errors: ['profile "' + name + '" at ' + file + " is not valid JSON (" + reason + ")"],
    };
  }
  const result = validateProfile(data);
  if (!result.ok) {
    return {
      ok: false,
      errors: result.errors.map((message) => 'profile "' + name + '": ' + message),
    };
  }
  return { ok: true, name, profile: result.profile };
}

// Resolve the active profile and load it. A profile is usable when its
// profile.json exists; unusable candidates are skipped using the precedence
// in ./active-profile.js. Returns {ok:true, profile, name, source} or
// {ok:false, errors}.
export function loadActiveProfile(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const profilesDir = typeof opts.profilesDir === "string" ? opts.profilesDir : "";
  if (profilesDir === "") {
    return { ok: false, errors: ["loadActiveProfile: profilesDir must be a non-empty string"] };
  }
  const configDir = dirname(profilesDir);
  const resolution = resolveActiveProfile({
    configDir,
    directory: opts.locationDir,
    option: opts.optionProfile,
    env: opts.env,
    profileExists: (name) => isFile(profilePath(profilesDir, name)),
  });
  const loaded = loadProfile(profilesDir, resolution.name);
  if (loaded.ok) {
    return {
      ok: true,
      profile: loaded.profile,
      name: resolution.name,
      source: resolution.source,
    };
  }
  return {
    ok: false,
    errors: [
      'no usable profile resolved from "' +
        profilesDir +
        '" (name "' +
        resolution.name +
        '" via ' +
        resolution.source +
        "): " +
        loaded.errors.join("; "),
    ],
  };
}

// Persist a selection. The profile must exist; name is validated before any
// write. With locationDir the selection is scoped to that directory, without
// it the machine-wide global record is replaced. Returns {path, state}.
export function writeActiveName(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const profilesDir = typeof opts.profilesDir === "string" ? opts.profilesDir : "";
  if (profilesDir === "") {
    throw new Error("writeActiveName: profilesDir must be a non-empty string");
  }
  const name = typeof opts.name === "string" ? opts.name.trim() : "";
  if (!isSafeProfileName(name)) {
    throw new Error("writeActiveName: invalid profile name " + JSON.stringify(opts.name));
  }
  if (!isFile(profilePath(profilesDir, name))) {
    throw new Error(
      'writeActiveName: profile "' + name + '" does not exist in "' + profilesDir + '"',
    );
  }
  const configDir = dirname(profilesDir);
  const locationDir = typeof opts.locationDir === "string" ? opts.locationDir.trim() : "";
  const state = writeActiveProfileRecord(configDir, { name, locationDir });
  return { path: activeProfilePath(configDir), state };
}
