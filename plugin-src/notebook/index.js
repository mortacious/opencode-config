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
// roster literal in this file), and maxInjectedTokens (default 2000). A
// project may override maxInjectedTokens and alwaysLoad through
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

import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Plugin } from "@opencode/plugin";

import { createChangelogHintHandler, installBudgetGuard } from "./lib/budget.js";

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
// top of the global config. Unknown keys and invalid values are logged at
// debug level and ignored, so a malformed override falls back to the global
// values instead of failing closed.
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

    return async () => {
      for (const registration of registrations) {
        await registration?.dispose?.();
      }
    };
  },
});
