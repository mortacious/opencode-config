// Native delegation tool discovery and input normalization.
//
// The installed plugin API (v2 promise flavor) exposes a ToolEditor through
// ctx.tool.transform. Its shape is:
//   editor.list() -> array of { id, name, input, description, execute, options }
//   editor.get(id) -> tool | undefined
//   editor.add(tool), editor.update(id, fn), editor.remove(id)
// This module accepts that array listing and, defensively, an object map
// (registry) or an editor.tools map, because the host has shipped both list
// and map shapes across versions.
//
// The built-in delegation tool id is unverified across builds: probe
// "subagent" (upstream v2 source) first, then "task" (older artifacts).

const NATIVE_TOOL_IDS = ["subagent", "task"];

function idOf(tool, fallback) {
  if (tool && typeof tool.id === "string" && tool.id !== "") return tool.id;
  if (tool && typeof tool.name === "string" && tool.name !== "") return tool.name;
  return fallback;
}

function entriesFrom(listed) {
  if (Array.isArray(listed)) {
    return listed
      .filter((tool) => tool && typeof tool === "object")
      .map((tool, index) => ({ id: idOf(tool, String(index)), tool }));
  }
  if (listed && typeof listed === "object") {
    return Object.entries(listed)
      .filter(([, tool]) => tool && typeof tool === "object")
      .map(([id, tool]) => ({ id, tool }));
  }
  return [];
}

function listEntries(editor) {
  if (!editor || typeof editor !== "object") return [];
  let listed;
  if (typeof editor.list === "function") {
    try {
      listed = editor.list();
    } catch {
      listed = undefined;
    }
  }
  let entries = entriesFrom(listed);
  if (entries.length > 0) return entries;
  if (editor.tools !== undefined) entries = entriesFrom(editor.tools);
  if (entries.length > 0) return entries;
  return entriesFrom(editor.registry);
}

// The first existing delegation tool, preferring "subagent" over "task".
// Returns {id, execute, options, output} or null. options is the native tool's
// declarative options object (it carries the permission gate, when present);
// output is the native tool's declared result schema, forwarded unchanged so
// the wrapper's result contract matches the tool it wraps.
export function findNativeTool(editor) {
  const entries = listEntries(editor);
  for (const wanted of NATIVE_TOOL_IDS) {
    for (const entry of entries) {
      const tool = entry.tool;
      if (typeof tool.execute !== "function") continue;
      const name = typeof tool.name === "string" ? tool.name : entry.id;
      if (entry.id === wanted || name === wanted) {
        return {
          id: entry.id,
          execute: tool.execute,
          options: tool.options,
          output: tool.output,
        };
      }
    }
  }
  return null;
}

// Shallow copy without the wrapper-only "role" field. The wrapper's prompt
// object { text } is unwrapped to the native prompt string; every other
// native-only argument (agent, description, background, workdir, sessionID,
// task_id, and any future field) passes through unchanged.
export function stripDelegateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const copy = { ...input };
  const prompt = copy.prompt;
  if (
    prompt &&
    typeof prompt === "object" &&
    !Array.isArray(prompt) &&
    typeof prompt.text === "string"
  ) {
    copy.prompt = prompt.text;
  }
  delete copy.role;
  return copy;
}
