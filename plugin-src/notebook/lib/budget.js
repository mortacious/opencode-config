// notebook budget guard: refuse write/edit calls that would push a notebook
// file past its line budget or line-length limit, and hint when a CHANGELOG
// grows past the rotation threshold.
//
// Configuration is <config>/notebook.json (budgets, maxLineLength,
// changelogRotateAfterLines), read fresh and fail-soft: a missing or malformed
// key disables only that guard, and a target path that no budget pattern
// matches is a no-op. Reads are never touched.
//
// Paths are matched against the patterns relative to the session's project
// directory. A pattern is a "/"-separated list of segments; "*" matches any
// one segment (for example "lab-notebook/experiments/*.md"). The most
// specific matching pattern (longest) supplies the limit.
//
// Line rule: a trailing newline terminates the last line, it does not start a
// new one, so "a\n" is one line and "" is zero lines.

import fs from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import { Error as ToolError } from "@opencode/plugin/promise/tool";

// Own-property marker on the wrapped execute function. Symbol.for keeps the
// marker stable across module instances; the registry replays transforms on
// every rebuild, so an already-wrapped execute is left alone.
export const WRAPPED_MARKER = Symbol.for("notebook.budget.wrapped");

const GUARDED_TOOLS = new Set(["write", "edit", "patch"]);
const CHANGELOG_NAME = "CHANGELOG.md";

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validLimitMap(value) {
  const limits = {};
  if (!isPlainObject(value)) return limits;
  for (const [pattern, limit] of Object.entries(value)) {
    if (typeof pattern === "string" && pattern !== "") {
      if (Number.isInteger(limit) && limit > 0) limits[pattern] = limit;
    }
  }
  return limits;
}

// Reads the guard keys of <config>/notebook.json fresh. Any miss (absent file,
// bad JSON, no usable guard key) returns null, which makes every guard a no-op.
export function loadBudgetConfig(configDir) {
  let data;
  try {
    data = JSON.parse(
      fs.readFileSync(join(configDir, "notebook.json"), "utf8"),
    );
  } catch {
    return null;
  }
  if (!isPlainObject(data)) return null;
  const budgets = validLimitMap(data.budgets);
  const maxLineLength = validLimitMap(data.maxLineLength);
  const changelogRotateAfterLines =
    Number.isInteger(data.changelogRotateAfterLines) &&
    data.changelogRotateAfterLines > 0
      ? data.changelogRotateAfterLines
      : null;
  if (
    Object.keys(budgets).length === 0 &&
    Object.keys(maxLineLength).length === 0 &&
    changelogRotateAfterLines === null
  ) {
    return null;
  }
  return { budgets, maxLineLength, changelogRotateAfterLines };
}

// Normalizes CRLF so a Windows line break counts as one line terminator.
function normalize(text) {
  return text.replace(/\r\n?/g, "\n");
}

// A trailing newline terminates the last line; it does not open a new one.
export function countLines(text) {
  if (typeof text !== "string" || text === "") return 0;
  const lines = normalize(text).split("\n");
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

// Longest line of a text block, as { number, length }, or null for no text.
// Used to find a line a write/edit introduces past maxLineLength.
export function longestLine(text) {
  if (typeof text !== "string" || text === "") return null;
  const lines = normalize(text).split("\n");
  let best = null;
  for (let index = 0; index < lines.length; index += 1) {
    const length = lines[index].length;
    if (best === null || length > best.length) {
      best = { number: index + 1, length };
    }
  }
  return best;
}

// One-segment glob match over "/"-separated patterns. A pattern and a path
// must have the same number of segments; a segment is literal or contains
// "*" wildcards, each matching any run of characters inside that segment
// (so "experiments/*.md" matches "experiments/EXP-1.md").
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchSegment(pattern, segment) {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return pattern === segment;
  const source = pattern
    .split("*")
    .map((part) => escapeRegExp(part))
    .join("[^/]*");
  return new RegExp("^" + source + "$").test(segment);
}

export function matchPath(pattern, path) {
  if (typeof pattern !== "string" || typeof path !== "string") return false;
  const patternParts = pattern.split("/");
  const pathParts = path.split("/");
  if (patternParts.length !== pathParts.length) return false;
  for (let index = 0; index < patternParts.length; index += 1) {
    if (!matchSegment(patternParts[index], pathParts[index])) return false;
  }
  return true;
}

// The limit for a path: the longest matching pattern wins, so a specific key
// can override a looser wildcard. Returns { pattern, limit } or null.
export function findLimit(limits, path) {
  let best = null;
  for (const [pattern, limit] of Object.entries(limits)) {
    if (!matchPath(pattern, path)) continue;
    if (best === null || pattern.length > best.pattern.length) {
      best = { pattern, limit };
    }
  }
  return best;
}

// The target path relative to the project directory with forward slashes, or
// null when the target is that directory itself or lies outside it.
export function relativePath(directory, filePath) {
  if (typeof directory !== "string" || directory === "") return null;
  if (typeof filePath !== "string" || filePath === "") return null;
  const absolute = isAbsolute(filePath)
    ? resolve(filePath)
    : resolve(directory, filePath);
  const rel = relative(directory, absolute);
  if (rel === "" || rel === ".." || rel.startsWith(".." + sep)) return null;
  if (isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

function budgetMessage(relPath, lines, limit) {
  return (
    "budget: " +
    relPath +
    " would have " +
    lines +
    " lines (limit " +
    limit +
    "). Condense, move detail into the owning record, or archive (skill notebook-rules)."
  );
}

function lengthMessage(relPath, line, length, limit) {
  return (
    "budget: " +
    relPath +
    " line " +
    line +
    " has " +
    length +
    " characters (limit " +
    limit +
    "). Condense the line (skill notebook-rules)."
  );
}

function budgetRefusal(relPath, lines, config) {
  const budget = findLimit(config.budgets, relPath);
  if (budget && lines > budget.limit) {
    return budgetMessage(relPath, lines, budget.limit);
  }
  return null;
}

function lengthRefusal(relPath, text, config) {
  const limit = findLimit(config.maxLineLength, relPath);
  if (!limit) return null;
  const line = longestLine(text);
  if (!line || line.length <= limit.limit) return null;
  return lengthMessage(relPath, line.number, line.length, limit.limit);
}

// Checks a write: the new content is the whole file.
export function checkWrite(relPath, content, config) {
  if (typeof content !== "string") return null;
  const refusal = budgetRefusal(relPath, countLines(content), config);
  if (refusal) return refusal;
  return lengthRefusal(relPath, content, config);
}

// Checks an edit with the specified arithmetic: current lines minus oldString
// lines plus newString lines (a missing file has zero current lines).
// replaceAll multiplicity is intentionally not counted; one replacement is the
// specified unit.
export function checkEdit(relPath, oldString, newString, currentText, config) {
  if (typeof oldString !== "string" || typeof newString !== "string") {
    return null;
  }
  const nextLines = Math.max(
    0,
    countLines(typeof currentText === "string" ? currentText : "") -
      countLines(oldString) +
      countLines(newString),
  );
  const refusal = budgetRefusal(relPath, nextLines, config);
  if (refusal) return refusal;
  return lengthRefusal(relPath, newString, config);
}

// Parses the file sections of a patch patchText. Only the pieces the guard
// needs are kept: path, kind, the inserted lines (for maxLineLength), and, for
// a new file, the file content lines (for the line budget).
export function parsePatch(patchText) {
  const entries = [];
  if (typeof patchText !== "string") return entries;
  let current = null;
  for (const line of normalize(patchText).split("\n")) {
    if (line.startsWith("*** Add File: ")) {
      current = {
        kind: "add",
        path: line.slice("*** Add File: ".length).trim(),
        added: [],
        content: [],
      };
      entries.push(current);
    } else if (line.startsWith("*** Update File: ")) {
      current = {
        kind: "update",
        path: line.slice("*** Update File: ".length).trim(),
        added: [],
        content: [],
      };
      entries.push(current);
    } else if (line.startsWith("*** Delete File: ")) {
      current = {
        kind: "delete",
        path: line.slice("*** Delete File: ".length).trim(),
        added: [],
        content: [],
      };
      entries.push(current);
    } else if (line.startsWith("*** End Patch")) {
      current = null;
    } else if (line.startsWith("*** ")) {
      // *** Move to: / *** End of File: directives stay inside the section.
    } else if (current && line.startsWith("+")) {
      const inserted = line.slice(1);
      current.added.push(inserted);
      if (current.kind === "add") current.content.push(inserted);
    }
  }
  return entries;
}

// Checks one parsed patch section. An updated file's final line count is not
// knowable from the patch alone, so only a new file is checked against the
// line budget; every kind is checked for an over-long inserted line.
export function checkPatch(relPath, entry, config) {
  if (!entry) return null;
  if (entry.kind === "add") {
    const refusal = budgetRefusal(
      relPath,
      countLines(entry.content.join("\n")),
      config,
    );
    if (refusal) return refusal;
  }
  let longest = null;
  let longestNumber = 0;
  for (let index = 0; index < entry.added.length; index += 1) {
    const length = entry.added[index].length;
    if (longest === null || length > longest) {
      longest = length;
      longestNumber = index + 1;
    }
  }
  const limit = findLimit(config.maxLineLength, relPath);
  if (limit && longest !== null && longest > limit.limit) {
    return lengthMessage(relPath, longestNumber, longest, limit.limit);
  }
  return null;
}

// The file path of a guarded tool call. This OpenCode version names the field
// "path"; "filePath" is accepted as a fallback so a schema rename cannot turn
// the guard into a silent no-op.
export function toolInputPath(input) {
  if (!isPlainObject(input)) return null;
  if (typeof input.path === "string" && input.path !== "") return input.path;
  if (typeof input.filePath === "string" && input.filePath !== "") {
    return input.filePath;
  }
  return null;
}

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
    // No directory: nothing to guard.
  }
  return "";
}

function readCurrentText(directory, relPath) {
  try {
    return fs.readFileSync(join(directory, relPath), "utf8");
  } catch {
    return "";
  }
}

// Decision core for one tool call: returns a refusal message or null. Any
// bookkeeping failure is a no-op; only a computed refusal is returned.
async function refusalForCall({ toolName, input, context, configDir, getSession }) {
  try {
    const config = loadBudgetConfig(configDir);
    if (!config) return null;
    const directory = await projectDirectory(getSession, context && context.sessionID);
    if (!directory) return null;

    if (!GUARDED_TOOLS.has(toolName)) return null;

    if (toolName === "patch") {
      if (!isPlainObject(input) || typeof input.patchText !== "string") {
        return null;
      }
      for (const entry of parsePatch(input.patchText)) {
        const relPath = relativePath(directory, entry.path);
        if (!relPath) continue;
        const refusal = checkPatch(relPath, entry, config);
        if (refusal) return refusal;
      }
      return null;
    }

    const filePath = toolInputPath(input);
    if (!filePath) return null;
    const relPath = relativePath(directory, filePath);
    if (!relPath) return null;

    if (toolName === "write") {
      return checkWrite(relPath, input.content, config);
    }
    return checkEdit(
      relPath,
      input.oldString,
      input.newString,
      readCurrentText(directory, relPath),
      config,
    );
  } catch {
    return null;
  }
}

// Installs the wrapper on every exposed write/edit/patch tool. Replay-safe:
// the wrapped execute carries WRAPPED_MARKER and is never wrapped twice.
export function installBudgetGuard({
  editor,
  configDir,
  getSession,
  logger = console,
}) {
  const wrapped = [];
  for (const tool of editor.list()) {
    const name = typeof tool.name === "string" ? tool.name : tool.id;
    if (!GUARDED_TOOLS.has(name)) continue;
    editor.update(tool.id, (live) => {
      const original = live.execute;
      if (typeof original !== "function") return;
      if (original[WRAPPED_MARKER]) return; // replay: already wrapped
      const wrappedExecute = async (input, context) => {
        const refusal = await refusalForCall({
          toolName: name,
          input,
          context,
          configDir,
          getSession,
        });
        if (refusal) {
          throw new ToolError({
            message: refusal,
            metadata: { notebookBudget: refusal },
          });
        }
        return original(input, context);
      };
      wrappedExecute[WRAPPED_MARKER] = true;
      live.execute = wrappedExecute;
    });
    wrapped.push(tool.id);
  }
  if (wrapped.length === 0 && logger && typeof logger.warn === "function") {
    logger.warn(
      "[notebook] no write/edit/patch tool found; the notebook budget guard is not active",
    );
  }
  return { wrapped };
}

// Appends the rotation hint to the completed tool result the model receives.
// The hook payload's result object is read back after execute.after, so
// mutating its content delivers the hint without failing the call.
export function appendResultHint(result, text) {
  if (!result || typeof result !== "object") return;
  const content = result.content;
  if (typeof content === "string") {
    result.content = content === "" ? text : content + "\n\n" + text;
    return;
  }
  if (Array.isArray(content)) {
    content.push({ type: "text", text });
    return;
  }
  result.content = text;
}

function rotationHint(relPath, lines, limit) {
  return (
    "changelog: " +
    relPath +
    " has " +
    lines +
    " lines (rotate after " +
    limit +
    "). Archive closed entries (skill notebook-rules)."
  );
}

// execute.after handler: after a successful write/edit of a CHANGELOG.md, if
// the file is over changelogRotateAfterLines, append a rotation hint to the
// result. Never throws and never blocks the call.
export function createChangelogHintHandler({ configDir, getSession }) {
  return async function onExecuteAfter(event) {
    try {
      if (!event || typeof event !== "object") return;
      if (event.status !== "completed") return;
      if (event.tool !== "write" && event.tool !== "edit") return;
      const config = loadBudgetConfig(configDir);
      if (!config || config.changelogRotateAfterLines === null) return;
      const filePath = toolInputPath(event.input);
      if (!filePath) return;
      const directory = await projectDirectory(getSession, event.sessionID);
      if (!directory) return;
      const relPath = relativePath(directory, filePath);
      if (!relPath || basename(relPath) !== CHANGELOG_NAME) return;
      const lines = countLines(readCurrentText(directory, relPath));
      if (lines <= config.changelogRotateAfterLines) return;
      appendResultHint(
        event.result,
        rotationHint(relPath, lines, config.changelogRotateAfterLines),
      );
    } catch {
      // A hint must never fail the tool call it describes.
    }
  };
}
