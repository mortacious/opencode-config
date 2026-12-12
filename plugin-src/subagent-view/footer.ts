// subagent-view: pure one-line formatter for the session background footer.
//
// Input is the entries returned by the subagents.background RPC. The footer
// shows the first entry as one muted line - "* shell: <cmd>", "* agent:
// <agent> - <desc>", "* image: <path>", or "* job: <jobID>" - with a " +N"
// count of the remaining entries, or null when nothing runs. Output is ASCII,
// single-line, and capped at MAX_BACKGROUND_LENGTH columns; the measured
// slot width wins when it is narrower.
//
// No TUI imports: the function is unit-tested directly in
// test/footer.test.mjs.
//
// All files ASCII only.

import type { SubagentBackgroundEntry } from "./tracker.js";

export const MAX_BACKGROUND_LENGTH = 80;

// Graceful single-line truncation.
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 3) return value.slice(0, Math.max(0, max));
  return value.slice(0, max - 3) + "...";
}

// Collapse every whitespace run (including newlines) into one space, so a
// shell command never breaks the footer into two lines.
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function prefixFor(kind: string): string {
  if (kind === "shell") return "* shell: ";
  if (kind === "subagent") return "* agent: ";
  if (kind === "image") return "* image: ";
  if (kind === "codemode") return "* job: ";
  return "* ";
}

// One-line footer text, or null when there is no background work. `width` is
// the measured slot width; values above the 80-column cap are clamped, and a
// non-finite width falls back to the cap.
export function formatBackgroundLine(
  entries: readonly SubagentBackgroundEntry[] | undefined,
  width: number = MAX_BACKGROUND_LENGTH
): string | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const first = entries[0];
  const label = oneLine(typeof first?.label === "string" ? first.label : "");
  const max = Number.isFinite(width)
    ? Math.max(8, Math.min(MAX_BACKGROUND_LENGTH, Math.floor(width)))
    : MAX_BACKGROUND_LENGTH;
  const head = oneLine(prefixFor(first?.kind) + label);
  const others = entries.length - 1;
  const suffix = others > 0 ? " +" + others : "";
  // Reserve room for the "+N" count so it survives a long command.
  const room = max - suffix.length;
  if (room <= 0) return truncate(head, max);
  return truncate(head, room) + suffix;
}
