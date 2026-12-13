// notebook: inject a capped read-only research notebook snapshot.
//
// Failure this plugin addresses: a session whose project keeps a
// lab-notebook/ directory has no orientation from the owning records unless
// the agent happens to read them, and a full notebook is far too large to
// load on every request. When the session directory contains lab-notebook/
// and the session's agent is listed in <config>/notebook.json injectFor, one
// extra system part is pushed onto the mutable SessionContext (the seam
// ctx.session.hook("context", ...) receives): a short header followed by the
// configured alwaysLoad records, rendered read-only with their owning paths.
//
// Configuration is read fail-soft and fresh: <config>/notebook.json supplies
// alwaysLoad (file names under lab-notebook/), injectFor (agent ids, never a
// roster literal in this file), maxInjectedTokens (default 2000), and the
// guard keys budgets, maxLineLength, and changelogRotateAfterLines. A project
// may override budgets as well as maxInjectedTokens and alwaysLoad through
// <sessionDirectory>/lab-notebook/.notebook.json; unknown keys and invalid
// values are ignored with a debug log so a bad override never disables the
// global config. No config, bad JSON, or a wrong shape means no injection.
//
// The snapshot is capped at tokens ~= characters / 4. When the rendered
// snapshot exceeds the cap, the leading content that fits is injected plus
// "notebook over budget: run consolidation"; the injected text never exceeds
// the cap. Rendered snapshots are cached per session directory and keyed on
// the mtimes (and sizes) of the config files and alwaysLoad files, so an
// unchanged workspace is served from cache and the system prefix stays
// stable; a changed file is re-read on the next request.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Plugin } from "@opencode/plugin";

import {
  countLines,
  createChangelogHintHandler,
  installBudgetGuard,
  loadGuardConfig,
  relativePath,
} from "./lib/budget.js";

const MARKER = "notebook";

// index.js lives at <config>/plugin-src/notebook/index.js, so two levels up is
// the config dir (the same CONFIG_DIR that tool-diet and fusion-bootstrap
// derive).
const CONFIG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const NOTEBOOK_DIR = "lab-notebook";
const PROJECT_CONFIG = ".notebook.json";
const DEFAULT_MAX_TOKENS = 2000;
const CHARS_PER_TOKEN = 4;
const HEADER =
  "Research notebook snapshot (read-only; owning records in lab-notebook/):";
const OVER_BUDGET = "notebook over budget: run consolidation";

// Per-directory rendered-snapshot cache. A bounded map; a session works in one
// directory at a time, so the limit only guards against pathological churn.
const CACHE_LIMIT = 1024;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// A file name under lab-notebook/: relative, non-empty, no traversal segment,
// no absolute path, and no backslash. Keeps alwaysLoad inside the notebook.
export function isSafeNotebookFile(name) {
  if (typeof name !== "string" || name === "") return false;
  if (name.startsWith("/") || name.includes("\\")) return false;
  return !name.split("/").some((part) => part === "" || part === "." || part === "..");
}

function validAlwaysLoad(value) {
  return Array.isArray(value) && value.every((name) => isSafeNotebookFile(name));
}

function validInjectFor(value) {
  return (
    Array.isArray(value) &&
    value.every((id) => typeof id === "string" && id !== "")
  );
}

function validTokenCap(value) {
  return Number.isInteger(value) && value > 0;
}

// Reads <config>/notebook.json fresh. Returns null on any miss (absent file,
// bad JSON, unexpected shape) - fail-soft: no usable config, no injection.
export function loadConfig(configDir) {
  let data;
  try {
    data = JSON.parse(
      fs.readFileSync(join(configDir, "notebook.json"), "utf8"),
    );
  } catch {
    return null;
  }
  if (!isPlainObject(data)) return null;
  const alwaysLoad = data.alwaysLoad === undefined ? [] : data.alwaysLoad;
  const injectFor = data.injectFor === undefined ? [] : data.injectFor;
  const maxTokens =
    data.maxInjectedTokens === undefined
      ? DEFAULT_MAX_TOKENS
      : data.maxInjectedTokens;
  if (!validAlwaysLoad(alwaysLoad)) return null;
  if (!validInjectFor(injectFor)) return null;
  if (!validTokenCap(maxTokens)) return null;
  return { alwaysLoad, injectFor, maxTokens };
}

// Reads <notebook>/.notebook.json and applies the two project-scoped keys on
// top of the global config. "budgets" is recognized but not applied here: the
// budget guard owns it (lib/budget.js). Unknown keys and invalid values are
// logged at debug level and ignored, so a malformed override falls back to the
// global values instead of failing closed.
export function loadProjectConfig(notebookDir, base, log) {
  let text;
  try {
    text = fs.readFileSync(join(notebookDir, PROJECT_CONFIG), "utf8");
  } catch {
    return base;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    log("project override is not valid JSON; ignored");
    return base;
  }
  if (!isPlainObject(data)) {
    log("project override is not an object; ignored");
    return base;
  }
  let alwaysLoad = base.alwaysLoad;
  let maxTokens = base.maxTokens;
  for (const key of Object.keys(data)) {
    if (key === "alwaysLoad") {
      if (validAlwaysLoad(data.alwaysLoad)) {
        alwaysLoad = data.alwaysLoad;
      } else {
        log(
          'project override "alwaysLoad" is not a list of safe ' +
            NOTEBOOK_DIR +
            "/ file names; ignored",
        );
      }
    } else if (key === "maxInjectedTokens") {
      if (validTokenCap(data.maxInjectedTokens)) {
        maxTokens = data.maxInjectedTokens;
      } else {
        log(
          'project override "maxInjectedTokens" is not a positive integer; ignored',
        );
      }
    } else if (key === "budgets") {
      // A recognized key owned by the budget guard (lib/budget.js); not
      // applied here and not logged as unsupported.
    } else {
      log('project override key "' + key + '" is not supported; ignored');
    }
  }
  return { alwaysLoad, injectFor: base.injectFor, maxTokens };
}

function isDirectory(path) {
  try {
    return fs.statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// Cache key for one file: mtime plus size. A missing file is a stable "-", so
// creating it changes the key and forces a re-read.
function fileSignature(path) {
  try {
    const stat = fs.statSync(path);
    return stat.mtimeMs + ":" + stat.size;
  } catch {
    return "-";
  }
}

function filesSignature(notebookDir, names) {
  return names
    .map((name) => name + "@" + fileSignature(join(notebookDir, name)))
    .join("|");
}

// Truncates text to maxChars, keeping the leading content that fits and
// appending the over-budget marker. The result never exceeds maxChars.
export function capSnapshot(text, maxChars) {
  if (text.length <= maxChars) return text;
  // The separator before the marker is part of the cap.
  const budget = maxChars - OVER_BUDGET.length - 1;
  if (budget <= 0) return OVER_BUDGET.slice(0, Math.max(0, maxChars));
  const head = text.slice(0, budget).replace(/\n+$/, "");
  return head + "\n" + OVER_BUDGET;
}

// Renders the configured records under the read-only header, then applies the
// token cap. An absent configured file is skipped. Returns "" when no record
// is readable, so the caller injects nothing rather than a bare header.
export function renderSnapshot(notebookDir, config) {
  const parts = [HEADER];
  for (const name of config.alwaysLoad) {
    let body;
    try {
      body = fs.readFileSync(join(notebookDir, name), "utf8");
    } catch {
      continue;
    }
    const normalized = body.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
    parts.push("### " + name + "\n" + normalized);
  }
  if (parts.length === 1) return "";
  return capSnapshot(parts.join("\n\n"), config.maxTokens * CHARS_PER_TOKEN);
}

function inject(event, text) {
  if (!Array.isArray(event.system)) event.system = [];
  event.system.push({ type: "text", text, metadata: { source: MARKER } });
}

// Testable decision core.
// options: { configDir?, getSession?, log? }
export function createContextHandler(options = {}) {
  const configDir =
    typeof options.configDir === "string" ? options.configDir : CONFIG_DIR;
  const getSession =
    typeof options.getSession === "function" ? options.getSession : null;
  const log =
    typeof options.log === "function"
      ? options.log
      : (message) => console.debug("[notebook] " + message);

  // directory -> { configKey, config, filesKey, text }
  const cache = new Map();

  function remember(directory, entry) {
    if (cache.size >= CACHE_LIMIT && !cache.has(directory)) cache.clear();
    cache.set(directory, entry);
  }

  // The session's own directory, read fresh on every request so a
  // session_move applies on the next one. No fallback: the plugin context's
  // directory is the config location, not a project workspace.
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
      // No directory: nothing to inspect.
    }
    return "";
  }

  return async function onContext(event) {
    try {
      if (!event || typeof event !== "object") return;
      const agent = typeof event.agent === "string" ? event.agent : "";
      if (!agent) return;
      const directory = await sessionDirectory(event.sessionID);
      if (!directory) return;
      const notebookDir = join(directory, NOTEBOOK_DIR);
      if (!isDirectory(notebookDir)) return;

      const configKey =
        fileSignature(join(configDir, "notebook.json")) +
        "|" +
        fileSignature(join(notebookDir, PROJECT_CONFIG));

      let entry = cache.get(directory);
      if (!entry || entry.configKey !== configKey) {
        const base = loadConfig(configDir);
        entry = {
          configKey,
          config: base ? loadProjectConfig(notebookDir, base, log) : null,
          filesKey: null,
          text: "",
        };
        remember(directory, entry);
      }
      if (!entry.config || !entry.config.injectFor.includes(agent)) return;

      const filesKey = filesSignature(notebookDir, entry.config.alwaysLoad);
      if (entry.filesKey === filesKey) {
        if (entry.text) inject(event, entry.text);
        return;
      }
      const text = renderSnapshot(notebookDir, entry.config);
      entry.filesKey = filesKey;
      entry.text = text;
      if (text) inject(event, text);
    } catch {
      // A snapshot must never fail the model request it decorates.
    }
  };
}

// ---- /notebook command --------------------------------------------------
// The server-side /notebook command reports each budgeted notebook file's
// line count against its limit (status) or runs the vendored structural
// validator (validate). The reply is posted as a synthetic session message,
// the same shape the profile-switcher command uses. Everything here is
// fail-soft: a missing notebook, a missing config, or an internal error
// returns a short message instead of throwing into the session.

export const NOTEBOOK_COMMAND_USAGE = "usage: /notebook status|validate";

const VALIDATOR_SCRIPT = "skills/research-lab-notebook/scripts/validate-notebook.py";
const VALIDATOR_TIMEOUT_MS = 60000;
const VALIDATOR_OUTPUT_MAX = 2000;
const WALK_SKIP_DIRS = new Set(["node_modules", ".git"]);

function errorText(err) {
  if (err && typeof err.message === "string" && err.message !== "") {
    return err.message;
  }
  return String(err);
}

// The server may hand over the whole prompt or only its arguments, and this
// OpenCode version wraps the text in a Prompt object; accept both.
function promptText(prompt) {
  if (typeof prompt === "string") return prompt;
  if (prompt && typeof prompt === "object" && typeof prompt.text === "string") {
    return prompt.text;
  }
  return "";
}

// Accepts "status" and "validate", with or without a leading "/notebook".
// A bare command defaults to status; anything else returns null, which the
// caller answers with the usage line.
export function parseNotebookCommand(text) {
  if (typeof text !== "string") return null;
  let rest = text.trim();
  const leading = /^\/?notebook(?=\s|$)/.exec(rest);
  if (leading) rest = rest.slice(leading[0].length).trim();
  if (rest === "") return "status";
  if (rest === "status" || rest === "validate") return rest;
  return null;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchSegment(pattern, segment) {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return pattern === segment;
  const source = pattern
    .split("*")
    .map(escapeRegExp)
    .join("[^/]*");
  return new RegExp("^" + source + "$").test(segment);
}

function matchSegments(patternParts, pathParts) {
  if (patternParts.length === 0) return pathParts.length === 0;
  const head = patternParts[0];
  const rest = patternParts.slice(1);
  if (head === "**") {
    for (let index = 0; index <= pathParts.length; index += 1) {
      if (matchSegments(rest, pathParts.slice(index))) return true;
    }
    return false;
  }
  if (pathParts.length === 0) return false;
  return (
    matchSegment(head, pathParts[0]) &&
    matchSegments(rest, pathParts.slice(1))
  );
}

// One budget pattern against one project-relative path. Supports "*" inside a
// segment and "**" as any number of whole segments, so both "lab-notebook/**"
// and ".plans/*.md" expand.
export function matchGlob(pattern, relPath) {
  if (typeof pattern !== "string" || typeof relPath !== "string") return false;
  return matchSegments(pattern.split("/"), relPath.split("/"));
}

function walkFiles(baseDir, onFile) {
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(baseDir, entry.name);
    if (entry.isDirectory()) {
      if (WALK_SKIP_DIRS.has(entry.name)) continue;
      walkFiles(full, onFile);
    } else if (entry.isFile()) {
      onFile(full);
    }
  }
}

// Expands a pattern against the project by walking only the literal prefix
// before the first wildcard segment, then matching every file below it.
export function expandPattern(directory, pattern) {
  if (typeof pattern !== "string" || pattern === "") return [];
  const segments = pattern.split("/");
  let base = directory;
  let index = 0;
  while (index < segments.length && !segments[index].includes("*")) {
    base = join(base, segments[index]);
    index += 1;
  }
  if (index === segments.length) {
    try {
      if (fs.statSync(base).isFile()) {
        const relPath = relativePath(directory, base);
        return relPath ? [relPath] : [];
      }
    } catch {
      // missing exact path: no match
    }
    return [];
  }
  if (!isDirectory(base)) return [];
  const matches = [];
  walkFiles(base, (full) => {
    const relPath = relativePath(directory, full);
    if (!relPath) return;
    if (matchGlob(pattern, relPath)) matches.push(relPath);
  });
  return matches;
}

// Budget lookup with the same glob semantics as expansion: the longest
// matching pattern wins, so a specific key overrides a looser wildcard.
function findBudgetLimit(budgets, relPath) {
  let best = null;
  for (const [pattern, limit] of Object.entries(budgets)) {
    if (!matchGlob(pattern, relPath)) continue;
    if (best === null || pattern.length > best.pattern.length) {
      best = { pattern, limit };
    }
  }
  return best;
}

function statusReply(directory, configDir) {
  const config = loadGuardConfig(configDir, directory);
  if (!config || Object.keys(config.budgets).length === 0) {
    return 'notebook: no budgets configured; add "budgets" to notebook.json';
  }
  const matched = new Set();
  for (const pattern of Object.keys(config.budgets)) {
    for (const relPath of expandPattern(directory, pattern)) {
      matched.add(relPath);
    }
  }
  const report = [];
  for (const relPath of Array.from(matched).sort()) {
    const limit = findBudgetLimit(config.budgets, relPath);
    if (!limit) continue;
    let text;
    try {
      text = fs.readFileSync(join(directory, relPath), "utf8");
    } catch {
      continue;
    }
    const lines = countLines(text);
    report.push(
      relPath +
        ": " +
        lines +
        "/" +
        limit.limit +
        " lines" +
        (lines > limit.limit ? " OVER" : ""),
    );
  }
  if (report.length === 0) {
    report.push("notebook: no files matched the configured budgets");
  }
  report.push("run /notebook validate for structure");
  return report.join("\n");
}

function clampValidatorOutput(text) {
  if (text.length <= VALIDATOR_OUTPUT_MAX) return text;
  return text.slice(0, VALIDATOR_OUTPUT_MAX - 3) + "...";
}

function validateReply(directory, configDir) {
  const script = join(configDir, VALIDATOR_SCRIPT);
  if (!fs.existsSync(script)) {
    return "notebook validate: validator script not found at " + script;
  }
  const result = spawnSync("python3", [script, directory, "--strict"], {
    timeout: VALIDATOR_TIMEOUT_MS,
    encoding: "utf8",
  });
  if (result.error) {
    if (result.error.code === "ENOENT") {
      return "notebook validate: python3 not found; cannot run the validator";
    }
    if (result.error.code === "ETIMEDOUT") {
      return (
        "notebook validate: timed out after " +
        Math.round(VALIDATOR_TIMEOUT_MS / 1000) +
        " s"
      );
    }
    return "notebook validate: " + errorText(result.error);
  }
  const code = result.status === null ? "unknown" : result.status;
  const combined = clampValidatorOutput(
    (String(result.stdout || "") + String(result.stderr || "")).trim(),
  );
  return "notebook validate: exit " + code + (combined ? "\n" + combined : "");
}

// The session's own project directory, read fresh; the same lookup the
// context handler and the budget guard use.
async function projectDirectory(getSession, sessionID) {
  if (typeof getSession !== "function") return "";
  if (typeof sessionID !== "string" || sessionID === "") return "";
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
    // No directory: nothing to inspect.
  }
  return "";
}

// Decision core: returns the reply text. Never throws; any failure becomes a
// short "notebook: ..." message.
export async function runNotebookCommand(prompt, options = {}) {
  try {
    const action = parseNotebookCommand(promptText(prompt));
    if (!action) return NOTEBOOK_COMMAND_USAGE;
    const directory = await projectDirectory(
      options.getSession,
      options.sessionID,
    );
    if (!directory || !isDirectory(join(directory, NOTEBOOK_DIR))) {
      return "no lab-notebook/ in this project";
    }
    if (action === "status") {
      return statusReply(directory, options.configDir || CONFIG_DIR);
    }
    return validateReply(directory, options.configDir || CONFIG_DIR);
  } catch (err) {
    return "notebook: " + errorText(err);
  }
}

// Command handler: runs the core and posts the reply as a synthetic session
// message (the same shape the profile-switcher command uses). A reply failure
// is logged, never raised.
export function createNotebookCommand(options = {}) {
  const configDir =
    typeof options.configDir === "string" ? options.configDir : CONFIG_DIR;
  const getSession =
    typeof options.getSession === "function" ? options.getSession : null;
  const reply = typeof options.reply === "function" ? options.reply : null;
  const log =
    typeof options.log === "function"
      ? options.log
      : (message) => console.warn("[notebook] " + message);

  return async function execute(input) {
    const sessionID =
      input && typeof input.sessionID === "string" ? input.sessionID : "";
    let text;
    try {
      text = await runNotebookCommand(input ? input.prompt : "", {
        configDir,
        getSession,
        sessionID,
      });
    } catch (err) {
      log("command failed: " + errorText(err));
      text = "notebook: " + errorText(err);
    }
    if (!reply) return;
    try {
      await reply({ sessionID, text });
    } catch (err) {
      log("command feedback failed: " + errorText(err));
    }
  };
}

export default Plugin.define({
  id: "notebook",
  async setup(ctx) {
    const onContext = createContextHandler({
      configDir: CONFIG_DIR,
      getSession: (args) => ctx.session.get(args),
    });

    const registrations = [];
    const contextRegistration = await ctx.session.hook("context", onContext);
    registrations.push(contextRegistration);
    console.log(
      "[notebook] context hook registered (lab-notebook/ snapshot for the configured agents)",
    );

    const getSession = (args) => ctx.session.get(args);

    // Budget guard: wrap write/edit/patch so a notebook file cannot grow past
    // its configured line budget or line length. The guard checks the target
    // path relative to the session's project directory, so it applies to any
    // session editing a notebook path, not only to injected agents.
    if (ctx.tool && typeof ctx.tool.transform === "function") {
      registrations.push(
        await ctx.tool.transform((editor) =>
          installBudgetGuard({ editor, configDir: CONFIG_DIR, getSession }),
        ),
      );
    } else {
      console.warn(
        "[notebook] tool transform unavailable; the notebook budget guard is not active",
      );
    }

    // Rotation hint: after a successful write/edit of an over-long
    // CHANGELOG.md, append a hint to the tool result (never block the call).
    if (ctx.tool && typeof ctx.tool.hook === "function") {
      registrations.push(
        await ctx.tool.hook(
          "execute.after",
          createChangelogHintHandler({ configDir: CONFIG_DIR, getSession }),
        ),
      );
    }

    // Server-side /notebook command: "status" reports budgeted line counts,
    // "validate" runs the vendored structural validator. The reply goes out as
    // a synthetic session message, so it works from any session in a project
    // with lab-notebook/.
    if (ctx.command && typeof ctx.command.transform === "function") {
      registrations.push(
        await ctx.command.transform((editor) => {
          editor.add({
            name: "notebook",
            description: "Notebook status and structural validation.",
            execute: createNotebookCommand({
              configDir: CONFIG_DIR,
              getSession,
              reply: (message) =>
                ctx.session.synthetic({
                  sessionID: message.sessionID,
                  text: message.text,
                  description: "notebook command",
                  resume: false,
                }),
            }),
          });
        }),
      );
    } else {
      console.warn("[notebook] command transform unavailable; /notebook disabled");
    }

    return async () => {
      for (const registration of registrations) {
        await registration?.dispose?.();
      }
    };
  },
});
