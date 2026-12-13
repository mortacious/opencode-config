// Profile store for the generic role-dispatch plugin.
//
// Directory resolution, in order:
//   explicit optionDir (absolute, or "~/" expanded against home)
//   > <xdg>/opencode/profiles      (xdg argument, else $XDG_CONFIG_HOME)
//   > <home>/.config/opencode/profiles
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
import { dirname, isAbsolute, join } from "node:path";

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

export function resolveProfilesDir(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const home =
    typeof opts.home === "string" && opts.home !== "" ? opts.home : os.homedir();
  const optionDir = typeof opts.optionDir === "string" ? opts.optionDir.trim() : "";
  if (optionDir !== "") {
    if (optionDir === "~") return home;
    if (optionDir.startsWith("~/")) return join(home, optionDir.slice(2));
    if (isAbsolute(optionDir)) return optionDir;
    throw new Error(
      'profilesDir option must be absolute or start with "~/" (got ' +
        JSON.stringify(opts.optionDir) +
        ")",
    );
  }

  const env = opts.env && typeof opts.env === "object" ? opts.env : process.env;
  const explicitXdg = typeof opts.xdg === "string" ? opts.xdg.trim() : "";
  const envXdg = typeof env.XDG_CONFIG_HOME === "string" ? env.XDG_CONFIG_HOME.trim() : "";
  const xdg = explicitXdg !== "" ? explicitXdg : envXdg;
  if (xdg !== "") return join(xdg, "opencode", "profiles");
  return join(home, ".config", "opencode", "profiles");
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
