#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isSafeProfileName, resolveProfile } from "../plugin-src/shared/active-profile.js";

const configDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = process.argv[2] || process.cwd();

function profileExists(name) {
  if (!isSafeProfileName(name)) return false;
  try {
    return fs.statSync(path.join(configDir, "profiles", name, "roles.json")).isFile();
  } catch {
    return false;
  }
}

process.stdout.write(
  resolveProfile({ env: process.env, configDir, directory, profileExists }) + "\n",
);
