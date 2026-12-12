// subagent-view: pure row-grouping and viewport-line helpers for the TUI
// sidebar section.
//
// No TUI imports: the functions are unit-tested directly in
// test/rows.test.mjs. The TUI feeds in rows that the server half already
// ordered (running -> waiting -> idle by finishedAt descending) and renders
// the split; nothing here re-sorts, so past rows appear most-recently-finished
// first.
//
// All files ASCII only.

// Structural row shape: only `status` matters for grouping.
export interface StatusRow {
  readonly status: string;
}

export interface RowSplit<T> {
  active: T[];
  past: T[];
}

// Active = running or waiting (anything not idle); past = idle. Both groups
// preserve the input order: this is a stable partition, never a sort.
export function splitRows<T extends StatusRow>(
  rows: readonly T[]
): RowSplit<T> {
  const active: T[] = [];
  const past: T[] = [];
  for (const row of rows) {
    if (row.status === "idle") past.push(row);
    else active.push(row);
  }
  return { active, past };
}

// A row that can carry an ask reason. The sidebar's row shape adds the
// optional `reason` for a pending permission or form ask.
export interface ReasonRow extends StatusRow {
  readonly sessionID: string;
  readonly reason?: string;
}

// Overlay pending permission/form asks onto the server's rows. A row with a
// reason becomes "waiting" and carries the reason, whatever status the
// tracker reported (an ask blocks a child even while its execution is still
// marked running); a row without a reason keeps its status, and a waiting
// row that already carried a reason keeps it. Returns a new array; the input
// rows are never mutated.
export function applyAsks<T extends ReasonRow>(
  rows: readonly T[],
  reasons: ReadonlyMap<string, string>
): Array<T & { readonly reason?: string }> {
  const out: Array<T & { readonly reason?: string }> = [];
  for (const row of rows) {
    const existing = typeof row.reason === "string" && row.reason ? row.reason : undefined;
    const reason = reasons.get(row.sessionID) ?? existing;
    if (reason) {
      out.push({ ...row, status: "waiting", reason });
    } else {
      out.push(row);
    }
  }
  return out;
}

// Rendered content height in lines: two lines per visible row plus the
// single-line past control. The control renders whenever there is a past row:
// collapsed it is the last content line, expanded it sits at the active/past
// boundary with one blank separator line after it. Both the control and the
// separator are counted here so a list that fits is never clipped by one line
// when the viewport cap is applied.
export function contentLines(
  activeCount: number,
  pastCount: number,
  showPast: boolean
): number {
  const active = Math.max(0, Math.floor(activeCount));
  const past = showPast ? Math.max(0, Math.floor(pastCount)) : 0;
  const control = pastCount > 0 ? 1 : 0;
  const separator = showPast && pastCount > 0 ? 1 : 0;
  return active * 2 + control + separator + past * 2;
}

// Viewport height in lines: collapsed caps at 3 to 10 two-line rows (30% of the
// terminal); expanded may grow to 60% of the terminal but never shrinks below
// the collapsed cap. The result is also capped by the content, so a short list
// leaves no empty scroll area and expanding can only grow the viewport.
export function viewportLines(
  contentLines: number,
  showPast: boolean,
  terminalHeight: number
): number {
  const height =
    Number.isFinite(terminalHeight) && terminalHeight > 0
      ? Math.floor(terminalHeight)
      : 0;
  const collapsedCap = Math.max(3, Math.min(10, Math.floor(height * 0.3))) * 2;
  const expandedCap = Math.max(collapsedCap, Math.floor(height * 0.6));
  const cap = showPast ? expandedCap : collapsedCap;
  return Math.min(Math.max(0, Math.floor(contentLines)), cap);
}

// Control label while the past group is collapsed: "+ N past", or an empty
// string when there is no past row to reveal. The expanded label is the
// literal "- hide past" at the call site.
export function pastLabel(pastCount: number): string {
  const count = Math.max(0, Math.floor(pastCount));
  return count > 0 ? "+ " + count + " past" : "";
}
