#!/usr/bin/env node
// Convert profiles/<name>/roles.json to the generic v1 profile.json.
//
// The conversion is lossless for dispatch data: roles become
// {description, model, tags?}, the role mapped to the config's default agent
// (opencode.jsonc default_agent) becomes defaultRole,
// and a valid escalation ladder is copied. Roles with an empty model are
// omitted because the v1 schema requires a model; they were unavailable in the
// roles.json world too. --check verifies existing files without writing.
//
// Usage: node scripts/roles-to-profile.mjs [--check] [--default-role <role>] [profile ...]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { validateProfile } from "../plugin-src/role-dispatch/src/profile-schema.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const USAGE =
  "usage: node scripts/roles-to-profile.mjs [--check] [--default-role <role>] [profile ...]";

// JSONC: strip comments and trailing commas, tracking strings so URLs and
// comma-like text inside values survive. Same approach as validate-config.mjs.
function stripJsoncComments(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      if (i < text.length) out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function stripTrailingCommas(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripJsoncComments(text)));
}

// The default agent named by opencode.jsonc at rootDir (default: this repo).
// Returns "" when the file is missing, does not parse, or names no default,
// so the caller reports the missing mapping.
export function readDefaultAgent(rootDir = ROOT) {
  try {
    const config = parseJsonc(fs.readFileSync(path.join(rootDir, "opencode.jsonc"), "utf8"));
    if (
      config &&
      typeof config.default_agent === "string" &&
      config.default_agent.trim() !== ""
    ) {
      return config.default_agent.trim();
    }
  } catch {
    // Fall through to the empty value; convertProfile reports the missing mapping.
  }
  return "";
}

function profileNames() {
  const dir = path.join(ROOT, "profiles");
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(dir, name, "roles.json")))
    .sort();
}

export function convertProfile(name, data, defaultAgent, override) {
  const notes = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("roles.json is not an object");
  }
  const source =
    data.roles && typeof data.roles === "object" && !Array.isArray(data.roles)
      ? data.roles
      : {};
  const sourceNames = Object.keys(source);
  if (sourceNames.length === 0) throw new Error("roles.json defines no roles");

  const roles = {};
  for (const role of sourceNames) {
    const entry = source[role];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error('role "' + role + '" is not an object');
    }
    const model = typeof entry.model === "string" ? entry.model.trim() : "";
    if (model === "") {
      notes.push('omitted role "' + role + '" (empty model)');
      continue;
    }
    const out = {
      description:
        typeof entry.description === "string" ? entry.description.trim() : "",
      model,
    };
    if (Array.isArray(entry.tags)) out.tags = entry.tags;
    roles[role] = out;
  }

  const available = Object.keys(roles);
  if (available.length === 0) throw new Error("every role has an empty model");

  let defaultRole = override;
  if (!defaultRole) {
    const agents =
      data.agents && typeof data.agents === "object" && !Array.isArray(data.agents)
        ? data.agents
        : {};
    const mapped = agents[defaultAgent];
    if (typeof mapped !== "string" || mapped === "") {
      throw new Error(
        "no agents." +
          defaultAgent +
          " mapping; roles: " +
          available.join(", "),
      );
    }
    defaultRole = mapped;
  }
  if (!Object.hasOwn(roles, defaultRole)) {
    throw new Error(
      'default role "' +
        defaultRole +
        '" is not an available role; roles: ' +
        available.join(", "),
    );
  }

  const profile = { version: 1, name, roles, defaultRole };
  if (Array.isArray(data.escalation)) {
    const unique = new Set(data.escalation);
    const valid =
      data.escalation.every(
        (role) => typeof role === "string" && Object.hasOwn(roles, role),
      ) && unique.size === data.escalation.length;
    if (valid) {
      profile.escalation = data.escalation.slice();
    } else {
      notes.push("omitted escalation (names a role that was not converted or has duplicates)");
    }
  }

  const result = validateProfile(profile);
  if (!result.ok) {
    throw new Error("invalid profile: " + result.errors.join("; "));
  }
  return { profile: result.profile, notes };
}

// The on-disk profile.json text: 2-space JSON plus one trailing newline.
export function renderProfileText(profile) {
  return JSON.stringify(profile, null, 2) + "\n";
}

function main() {
  const argv = process.argv.slice(2);
  let check = false;
  let override;
  const names = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      check = true;
      continue;
    }
    if (arg === "--default-role") {
      override = argv[i + 1];
      i += 1;
      if (!override) {
        console.error("--default-role needs a value");
        process.exit(2);
      }
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      return;
    }
    if (arg.startsWith("--")) {
      console.error("unknown option " + arg + "\n" + USAGE);
      process.exit(2);
    }
    names.push(arg);
  }

  const defaultAgent = readDefaultAgent();
  const available = profileNames();
  const targets = names.length > 0 ? names : available;
  if (targets.length === 0) {
    console.error("no profiles/<name>/roles.json found");
    process.exit(2);
  }

  let failures = 0;
  for (const name of targets) {
    const rolesFile = path.join(ROOT, "profiles", name, "roles.json");
    if (!fs.existsSync(rolesFile)) {
      console.error(name + ": roles.json not found");
      failures += 1;
      continue;
    }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(rolesFile, "utf8"));
    } catch (error) {
      console.error(name + ": roles.json is not valid JSON (" + error.message + ")");
      failures += 1;
      continue;
    }

    let converted;
    try {
      converted = convertProfile(name, data, defaultAgent, override);
    } catch (error) {
      console.error(name + ": " + error.message);
      failures += 1;
      continue;
    }

    const profileFile = path.join(ROOT, "profiles", name, "profile.json");
    const text = renderProfileText(converted.profile);
    const existing = fs.existsSync(profileFile)
      ? fs.readFileSync(profileFile, "utf8")
      : null;
    const matches = existing === text;
    const roleCount = Object.keys(converted.profile.roles).length;
    const ladder = Array.isArray(converted.profile.escalation)
      ? converted.profile.escalation.join(" -> ")
      : "(none)";
    const summary =
      "defaultRole=" +
      converted.profile.defaultRole +
      ", " +
      roleCount +
      " roles, escalation " +
      ladder;

    if (check) {
      if (matches) {
        console.log(name + ": OK (" + summary + ")");
      } else {
        console.log(
          name +
            ": " +
            (existing === null ? "MISSING" : "DIFFERS") +
            " (" +
            summary +
            ")",
        );
        failures += 1;
      }
    } else if (matches) {
      console.log(name + ": unchanged (" + summary + ")");
    } else {
      fs.writeFileSync(profileFile, text);
      console.log(name + ": wrote (" + summary + ")");
    }
    for (const note of converted.notes) console.log("  note: " + note);
  }

  process.exit(failures === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
