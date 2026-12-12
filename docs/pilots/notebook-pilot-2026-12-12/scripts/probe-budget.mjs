#!/usr/bin/env node
// Exercise the live notebook budget guard (plugin-src/notebook/lib/budget.js)
// against the live contract config, without writing notebook files.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const configDir = "/home/figelbrink/.config/opencode";
const budgetUrl = pathToFileURL(
  `${configDir}/plugin-src/notebook/lib/budget.js`,
).href;
const { checkWrite, checkEdit, countLines, loadBudgetConfig } = await import(
  budgetUrl
);

const config = loadBudgetConfig(configDir);
const root = "/tmp/opencode/notebook-pilot/lab-notebook";
const statusText = readFileSync(`${root}/STATUS.md`, "utf8");

const notebookFiles = [
  "STATUS.md",
  "QUESTIONS.md",
  "PRIORITIES.md",
  "CLAIMS.md",
  "CHANGELOG.md",
  "experiments/README.md",
  "findings/README.md",
  "experiments/EXP-001-sorted-latency.md",
];

const lines = [
  `config_dir=${configDir}`,
  `config_loaded=${config !== null}`,
  `config_budgets=${JSON.stringify(config.budgets)}`,
  `status_lines_actual=${countLines(statusText)}`,
];

for (const rel of notebookFiles) {
  const text = readFileSync(`${root}/${rel}`, "utf8");
  const verdict = checkWrite(`lab-notebook/${rel}`, text, config);
  lines.push(`actual_write_${rel}=${verdict === null ? "pass" : verdict}`);
}

lines.push(
  `normal_write_40_lines=${checkWrite("lab-notebook/STATUS.md", "x\n".repeat(40), config)}`,
  `over_budget_41_lines=${checkWrite("lab-notebook/STATUS.md", "x\n".repeat(41), config)}`,
  `over_long_line_201_chars=${checkWrite("lab-notebook/QUESTIONS.md", "x".repeat(201), config)}`,
  `edit_to_41_lines=${checkEdit("lab-notebook/STATUS.md", "x\n", "y\nz\n", "x\n".repeat(40), config)}`,
);

for (const line of lines) console.log(line);
