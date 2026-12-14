#!/usr/bin/env node
// Validate v1 role profiles without dependencies.
//
// Usage: validate-profile [--quiet] [--json] <file|dir> [...]
// A directory is scanned for a direct profile.json and */profile.json.
// Exit 1 when any file is invalid, 0 otherwise; usage errors exit 2.

import fs from "node:fs";
import path from "node:path";

import { validateProfile } from "../src/profile-schema.js";

const USAGE = "usage: validate-profile [--quiet] [--json] <file|dir> [...]";

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function collectDir(dir) {
  const out = [];
  const direct = path.join(dir, "profile.json");
  if (isFile(direct)) out.push(direct);

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    return { out, error };
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, "profile.json");
    if (isFile(file)) out.push(file);
  }
  return { out };
}

function collect(targets) {
  const files = [];
  const errors = [];
  const seen = new Set();

  for (const target of targets) {
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      errors.push({ path: target, ok: false, errors: ["not found"] });
      continue;
    }

    if (stat.isFile()) {
      const key = path.resolve(target);
      if (!seen.has(key)) {
        seen.add(key);
        files.push(target);
      }
      continue;
    }
    if (!stat.isDirectory()) {
      errors.push({ path: target, ok: false, errors: ["not a file or directory"] });
      continue;
    }

    const scanned = collectDir(target);
    if (scanned.error) {
      errors.push({
        path: target,
        ok: false,
        errors: ["cannot read directory: " + scanned.error.message],
      });
      continue;
    }
    if (scanned.out.length === 0) {
      errors.push({ path: target, ok: false, errors: ["no profile.json found"] });
      continue;
    }
    for (const file of scanned.out) {
      const key = path.resolve(file);
      if (!seen.has(key)) {
        seen.add(key);
        files.push(file);
      }
    }
  }

  return { files, errors };
}

function validateFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { path: file, ok: false, errors: ["cannot read: " + error.message] };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { path: file, ok: false, errors: ["invalid JSON: " + error.message] };
  }
  const result = validateProfile(data);
  if (result.ok) return { path: file, ok: true, errors: [] };
  return { path: file, ok: false, errors: result.errors };
}

function main() {
  const argv = process.argv.slice(2);
  let quiet = false;
  let json = false;
  const targets = [];

  for (const arg of argv) {
    if (arg === "--quiet") {
      quiet = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(USAGE);
      return;
    } else if (arg.startsWith("-")) {
      console.error("unknown option " + arg + "\n" + USAGE);
      process.exit(2);
    } else {
      targets.push(arg);
    }
  }

  if (targets.length === 0) {
    console.error(USAGE);
    process.exit(2);
  }

  const collected = collect(targets);
  const results = [...collected.errors, ...collected.files.map(validateFile)].sort(
    (left, right) => left.path.localeCompare(right.path),
  );
  const failures = results.filter((result) => !result.ok).length;

  if (json) {
    console.log(
      JSON.stringify(
        {
          files: results.map((result) => ({
            path: result.path,
            ok: result.ok,
            errors: result.errors,
          })),
        },
        null,
        2,
      ),
    );
  } else {
    for (const result of results) {
      if (result.ok) {
        if (!quiet) console.log("ok " + result.path);
      } else {
        console.log("bad " + result.path + ": " + result.errors.join("; "));
      }
    }
  }

  process.exit(failures === 0 ? 0 : 1);
}

main();
