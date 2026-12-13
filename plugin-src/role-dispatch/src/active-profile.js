// Active-profile resolution for the generic role-dispatch plugin.
//
// One precedence order is applied everywhere a profile is chosen:
//   launched OPENCODE_CONFIG overlay (profiles/<name>/opencode.jsonc)
//   > explicit option profile (when the profile is usable)
//   > OC_PROFILE launch override (when the profile is usable)
//   > per-directory record for the session directory (canonical match, later wins)
//   > raw per-directory record (later wins)
//   > last usable global record
//   > "default"
//
// Consumers pass profileExists to define "usable": a candidate the callback
// rejects is skipped and resolution continues with the next one, so a stale
// record never shadows a usable profile. A launched overlay is reported as-is.
//
// State file: <configDir>/.active-profile, format v1:
//   global\t<name>
//   location\t<absDir>\t<name>
// A file whose text contains no tab is the legacy single-line global form.
// Later records override earlier ones. Invalid/unsafe names and unparseable
// lines are skipped; reads never rewrite the file. writeActiveProfileRecord is
// the explicit atomic writer.

import fs from "node:fs";
import { dirname, join } from "node:path";

export function isSafeProfileName(name) {
  return (
    typeof name === "string" &&
    name !== "" &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\")
  );
}

// A launched overlay sets OPENCODE_CONFIG=<CONFIG_DIR>/profiles/<name>/
// opencode.jsonc. Returns the profile name, or null when the value is absent
// or shaped differently (base config, another file).
export function detectLaunchedProfile(env = process.env) {
  const raw = env && typeof env.OPENCODE_CONFIG === "string" ? env.OPENCODE_CONFIG : "";
  if (!raw) return null;
  const parts = raw.replace(/\\/g, "/").split("/");
  const file = parts.pop();
  const name = parts.pop();
  const container = parts.pop();
  if (file !== "opencode.jsonc" || container !== "profiles") return null;
  return isSafeProfileName(name) ? name : null;
}

// Parse <configDir>/.active-profile content (format v1) without rewriting it.
export function parseActiveProfileText(text) {
  const state = { global: null, locations: [] };
  if (typeof text !== "string") return state;
  const trimmed = text.trim();
  if (!trimmed) return state;
  if (!text.includes("\t")) {
    if (isSafeProfileName(trimmed)) state.global = trimmed;
    return state;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split("\t");
    if (fields[0] === "global" && fields.length === 2) {
      const name = fields[1].trim();
      if (isSafeProfileName(name)) state.global = name;
      continue;
    }
    if (fields[0] === "location" && fields.length === 3) {
      const directory = fields[1];
      const name = fields[2].trim();
      if (directory === "" || !isSafeProfileName(name)) continue;
      state.locations.push({ directory, name });
    }
  }
  return state;
}

// Reads and parses <configDir>/.active-profile. A missing, empty, or
// unreadable file reads as no records (the normal default state).
export function parseActiveProfile(configDir) {
  if (typeof configDir !== "string" || configDir === "") {
    return { global: null, locations: [] };
  }
  let text;
  try {
    text = fs.readFileSync(join(configDir, ".active-profile"), "utf8");
  } catch {
    return { global: null, locations: [] };
  }
  return parseActiveProfileText(text);
}

export function activeProfilePath(configDir) {
  if (typeof configDir !== "string" || configDir === "") {
    throw new Error("activeProfilePath: configDir must be a non-empty string");
  }
  return join(configDir, ".active-profile");
}

// The physical (symlink-resolved) spelling of a directory, falling back to the
// raw spelling when it cannot be resolved.
export function canonicalDirectory(directory) {
  if (typeof directory !== "string" || directory === "") return "";
  try {
    return fs.realpathSync(directory);
  } catch {
    return directory;
  }
}

// The profile that applies to one launch/directory plus the layer it came
// from (launched, option, env, location, global, default). profileExists
// (optional) decides whether a candidate can actually be used; candidates it
// rejects are skipped. Never writes.
export function resolveActiveProfile(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const env = opts.env && typeof opts.env === "object" ? opts.env : process.env;
  const configDir = typeof opts.configDir === "string" ? opts.configDir : "";
  const directory = typeof opts.directory === "string" ? opts.directory.trim() : "";
  const optionProfile = typeof opts.option === "string" ? opts.option.trim() : "";
  const profileExists =
    typeof opts.profileExists === "function" ? opts.profileExists : null;

  const usable = (name) =>
    isSafeProfileName(name) && (profileExists === null || Boolean(profileExists(name)));

  const launched = detectLaunchedProfile(env);
  if (launched) return { name: launched, source: "launched" };

  if (optionProfile && usable(optionProfile)) {
    return { name: optionProfile, source: "option" };
  }

  const oneOff = typeof env.OC_PROFILE === "string" ? env.OC_PROFILE.trim() : "";
  if (oneOff && usable(oneOff)) return { name: oneOff, source: "env" };

  const state = parseActiveProfile(configDir);
  if (directory) {
    const canonical = canonicalDirectory(directory);
    let match = null;
    if (canonical) {
      for (const record of state.locations) {
        if (record.directory === canonical && usable(record.name)) {
          match = record.name;
        }
      }
    }
    if (match === null) {
      for (const record of state.locations) {
        if (record.directory === directory && usable(record.name)) {
          match = record.name;
        }
      }
    }
    if (match !== null) return { name: match, source: "location" };
  }
  if (state.global && usable(state.global)) {
    return { name: state.global, source: "global" };
  }
  return { name: "default", source: "default" };
}

// The resolved profile name alone (the common case).
export function resolveProfile(options = {}) {
  return resolveActiveProfile(options).name;
}

// Serialize a parsed state back to format v1 text. Returns "" for empty state.
export function serializeActiveProfile(state) {
  const lines = [];
  if (state && typeof state.global === "string" && state.global !== "") {
    lines.push("global\t" + state.global);
  }
  const locations = state && Array.isArray(state.locations) ? state.locations : [];
  for (const record of locations) {
    if (
      !record ||
      typeof record.directory !== "string" ||
      record.directory === "" ||
      !isSafeProfileName(record.name)
    ) {
      continue;
    }
    lines.push("location\t" + record.directory + "\t" + record.name);
  }
  return lines.length === 0 ? "" : lines.join("\n") + "\n";
}

// Atomically record a profile selection. With locationDir the record is
// upserted as that directory's location entry (canonical spelling when
// resolvable); without it the machine-wide global entry is replaced. Existing
// records are preserved. Writes a temp file beside the target and renames over
// it, so a concurrent reader sees either the old or the new file.
export function writeActiveProfileRecord(configDir, record = {}) {
  const file = activeProfilePath(configDir);
  const opts = record && typeof record === "object" ? record : {};
  const name = typeof opts.name === "string" ? opts.name.trim() : "";
  if (!isSafeProfileName(name)) {
    throw new Error(
      "writeActiveProfileRecord: invalid profile name " + JSON.stringify(opts.name),
    );
  }
  const rawLocation = typeof opts.locationDir === "string" ? opts.locationDir.trim() : "";
  const state = parseActiveProfile(configDir);

  let global = state.global;
  let locations = state.locations.slice();
  if (rawLocation === "") {
    global = name;
  } else {
    const key = canonicalDirectory(rawLocation) || rawLocation;
    locations = locations.filter(
      (entry) => entry.directory !== key && entry.directory !== rawLocation,
    );
    locations.push({ directory: key, name });
  }

  const next = { global, locations };
  const content = serializeActiveProfile(next);
  fs.mkdirSync(dirname(file), { recursive: true });
  if (content === "") {
    fs.rmSync(file, { force: true });
    return next;
  }

  const tmp = file + ".tmp." + process.pid + "." + Date.now();
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best-effort cleanup
    }
    throw error;
  }
  return next;
}
