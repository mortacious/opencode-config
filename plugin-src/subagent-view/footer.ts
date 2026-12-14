// subagent-view: pure formatters for the session background footer.
//
// Input is the entries returned by the subagents.background RPC. The footer
// shows the first entry as one muted line - "* shell: <cmd>", "* agent:
// <agent> - <desc> [<model tail>]", "* image: <path>", or "* job: <jobID>" -
// (the same short "id#variant" form is reused by the row formatter in tui.tsx
// via formatModelLabel),
// with a " +N" count of the remaining entries, or null when nothing runs. A
// subagent entry carries its child session id: the tail is that child's model
// id (plus "#variant") and the segment is clickable in the TUI. Output is
// ASCII, single-line, and capped at MAX_BACKGROUND_LENGTH columns; the
// measured slot width wins when it is narrower.
//
// No TUI imports: the functions are unit-tested directly in
// test/footer.test.mjs.
//
// All files ASCII only.

import type { SubagentBackgroundEntry } from "./tracker.js";

export const MAX_BACKGROUND_LENGTH = 80;

// The SessionInfo.model subset the tail needs.
export interface BackgroundModel {
  id?: string;
  providerID?: string;
  variant?: string;
}

// One rendered piece of the footer line. A subagent segment carries the child
// session id to open on click; the " +N" suffix segment never does.
export interface BackgroundSegment {
  text: string;
  target?: string;
}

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

// Short model tail: the model id, plus "#variant" unless the variant is absent
// or "default". Empty when the model has no id.
export function formatModelTail(model: BackgroundModel | undefined): string {
  if (!model || typeof model.id !== "string" || !model.id) return "";
  const variant =
    typeof model.variant === "string" && model.variant && model.variant !== "default"
      ? model.variant
      : "";
  return model.id + (variant ? "#" + variant : "");
}

// Compact single-line model label for a width-capped slot: the short
// "id#variant" tail truncated to `max` columns. The variant is never the part
// that gets dropped to truncation - the id shrinks around it ("<idPart>...#v")
// and only when even the suffix cannot fit is the suffix itself cut. Empty when
// the model has no id; non-finite or tiny widths clamp to at least 1 column.
export function formatModelLabel(
  model: { id?: string; variant?: string } | undefined,
  max: number
): string {
  if (!model || typeof model.id !== "string" || !model.id) return "";
  const width = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : 1;
  const suffix =
    typeof model.variant === "string" && model.variant && model.variant !== "default"
      ? "#" + model.variant
      : "";
  const full = model.id + suffix;
  if (full.length <= width) return full;
  if (!suffix) return truncate(full, width);
  const idRoom = width - 3 - suffix.length;
  if (idRoom >= 1) return model.id.slice(0, idRoom) + "..." + suffix;
  return truncate(suffix, width);
}

// Clamp a measured width to the footer's 8..80 column range; a non-finite
// width falls back to the cap.
function clampWidth(width: number): number {
  return Number.isFinite(width)
    ? Math.max(8, Math.min(MAX_BACKGROUND_LENGTH, Math.floor(width)))
    : MAX_BACKGROUND_LENGTH;
}

// Segments of the one-line footer: the first entry with its kind prefix, its
// label, and (for a subagent whose child model is known) a " [<tail>]" that
// survives truncation, then the bare " +N" suffix in its own segment so it
// stays non-clickable. Empty when there is no background work.
export function backgroundSegments(
  entries: readonly SubagentBackgroundEntry[] | undefined,
  width: number = MAX_BACKGROUND_LENGTH,
  models?: ReadonlyMap<string, BackgroundModel>
): BackgroundSegment[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const first = entries[0];
  const max = clampWidth(width);
  const label = oneLine(typeof first?.label === "string" ? first.label : "");
  const head = oneLine(prefixFor(first?.kind) + label);
  const others = entries.length - 1;
  const suffix = others > 0 ? " +" + others : "";
  const childSessionID =
    first && first.kind === "subagent" &&
    typeof first.childSessionID === "string" && first.childSessionID
      ? first.childSessionID
      : undefined;
  // Reserve the " [<tail>]" before truncating the label, so a long description
  // cannot hide it; drop the tail when it would leave no label column.
  let tailText = "";
  if (childSessionID) {
    const tail = formatModelTail(models?.get(childSessionID));
    if (tail) tailText = " [" + tail + "]";
  }
  const room = max - suffix.length;
  if (room <= 0) return [{ text: truncate(head, max) }];
  let labelRoom = room;
  if (tailText) {
    if (room - tailText.length >= 1) labelRoom = room - tailText.length;
    else tailText = "";
  }
  const firstSegment: BackgroundSegment = {
    text: truncate(head, labelRoom) + tailText,
  };
  if (childSessionID) firstSegment.target = childSessionID;
  const segments: BackgroundSegment[] = [firstSegment];
  if (suffix) segments.push({ text: suffix });
  return segments;
}

// One-line footer text, or null when there is no background work. `width` is
// the measured slot width; values above the 80-column cap are clamped, and a
// non-finite width falls back to the cap.
export function formatBackgroundLine(
  entries: readonly SubagentBackgroundEntry[] | undefined,
  width: number = MAX_BACKGROUND_LENGTH,
  models?: ReadonlyMap<string, BackgroundModel>
): string | null {
  const segments = backgroundSegments(entries, width, models);
  if (segments.length === 0) return null;
  return segments.map((segment) => segment.text).join("");
}

// The session id a click on the whole footer line opens: set only when the
// line shows exactly one job and that job is a subagent with a child session.
// With several jobs only the first entry's own segment is clickable.
export function backgroundClickTarget(
  entries: readonly SubagentBackgroundEntry[] | undefined
): string | null {
  if (!Array.isArray(entries) || entries.length !== 1) return null;
  const only = entries[0];
  if (!only || only.kind !== "subagent") return null;
  const child = only.childSessionID;
  return typeof child === "string" && child ? child : null;
}
