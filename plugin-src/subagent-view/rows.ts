// subagent-view: pure row-grouping and viewport-line helpers for the TUI
// sidebar section.
//
// No TUI imports: the functions are unit-tested directly in
// test/rows.test.mjs. splitRows() partitions the merged rows (active first,
// then idle) and preserves their order; descendantRows() builds that merged
// order (active by start time descending, then past by finish time
// descending).
//
// All files ASCII only.

import type { SubagentRow, SubagentStatus } from "./tracker.js";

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

// One session-store record as the descendant merge needs it (the TUI maps
// SessionInfo to this shape). Times are optional so a sparse record still
// merges deterministically.
export interface DescendantSession {
  readonly sessionID: string;
  readonly parentID?: string;
  readonly agent?: string;
  readonly title?: string;
  readonly startedAt?: string;
  readonly finishedAt?: number;
}

// Epoch ms from an ISO timestamp, 0 when absent or unparseable (a stable sort
// fallback, never NaN).
function timeValue(value: string | undefined): number {
  if (typeof value !== "string" || !value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

// Merge the root's full descendant set from the session store with the server
// tracker's rows. Tracked rows win on a shared session id (they carry the live
// status and times); descendants missing from the tracker are synthesized
// from the store record with the live status (default idle). A tracked idle
// row the live status calls running is promoted, unless the tracker already
// finished it (a finished row stays past); a tracked running row is never
// demoted. No idle row is dropped here - splitRows() keeps the past group
// behind the control. Ordering: active by startedAt descending, then past by
// finishedAt descending, session id as the deterministic tiebreak.
export function descendantRows(
  sessions: readonly DescendantSession[] | undefined,
  rootSessionID: string,
  trackedRows: readonly SubagentRow[],
  statuses?: ReadonlyMap<string, SubagentStatus>
): SubagentRow[] {
  const byID = new Map<string, SubagentRow>();
  for (const row of trackedRows) {
    if (!row || typeof row.sessionID !== "string" || !row.sessionID) continue;
    const live = statuses?.get(row.sessionID);
    byID.set(
      row.sessionID,
      live === "running" && row.status === "idle" && row.finishedAt === undefined
        ? { ...row, status: "running" }
        : row
    );
  }
  if (Array.isArray(sessions) && typeof rootSessionID === "string" && rootSessionID) {
    const children = new Map<string, string[]>();
    const records = new Map<string, DescendantSession>();
    for (const session of sessions) {
      if (!session || typeof session.sessionID !== "string" || !session.sessionID) {
        continue;
      }
      records.set(session.sessionID, session);
      const parent = typeof session.parentID === "string" ? session.parentID : "";
      if (!parent) continue;
      const siblings = children.get(parent);
      if (siblings) siblings.push(session.sessionID);
      else children.set(parent, [session.sessionID]);
    }
    // Breadth-first from the root: every session whose parent chain reaches
    // the root. The root itself is not a descendant (a cycle back to the root
    // is ignored).
    const queue: string[] = [rootSessionID];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift() as string;
      const kids = children.get(current);
      if (!kids) continue;
      for (const id of kids) {
        if (id === rootSessionID || visited.has(id)) continue;
        visited.add(id);
        queue.push(id);
      }
    }
    for (const id of visited) {
      if (byID.has(id)) continue;
      const record = records.get(id);
      if (!record) continue;
      const status = statuses?.get(id) ?? "idle";
      const row: SubagentRow = {
        sessionID: id,
        agent:
          typeof record.agent === "string" && record.agent
            ? record.agent
            : "subagent",
        title: typeof record.title === "string" ? record.title : "",
        status,
        startedAt: typeof record.startedAt === "string" ? record.startedAt : "",
      };
      // A synthesized row's store update time is only its finish time once it
      // is idle: a running row must not look finished (the sort, the
      // idle->running promotion guard, and line 2 all read finishedAt).
      if (
        status === "idle" &&
        typeof record.finishedAt === "number" &&
        Number.isFinite(record.finishedAt)
      ) {
        row.finishedAt = record.finishedAt;
      }
      byID.set(id, row);
    }
  }
  const rows = Array.from(byID.values());
  rows.sort((a, b) => {
    const aActive = a.status !== "idle";
    const bActive = b.status !== "idle";
    if (aActive !== bActive) return aActive ? -1 : 1;
    if (aActive) {
      const delta = timeValue(b.startedAt) - timeValue(a.startedAt);
      if (delta !== 0) return delta;
    } else {
      const delta = (b.finishedAt ?? 0) - (a.finishedAt ?? 0);
      if (delta !== 0) return delta;
    }
    if (a.sessionID === b.sessionID) return 0;
    return a.sessionID < b.sessionID ? -1 : 1;
  });
  return rows;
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
