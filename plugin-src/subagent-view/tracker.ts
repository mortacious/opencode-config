// subagent-view: in-memory tracker of active child sessions.
//
// Pure, event-fed state: the server entry feeds every runtime event in and
// seeds pre-existing children from the session store once per parent; the
// subagents.list RPC reads tracked rows out. No session-store scans happen
// here - rows exist because an event or an explicit seed said so.
//
// Event shapes (runtime 2.3.2, verified): the session info object resolves as
// `properties.info ?? data.info ?? data` (the same hedge fusion-audit uses for
// session.created). The run-state and delete events carry the session id flat
// (`data.sessionID`, or `properties.sessionID` on legacy shapes). Shell events
// carry `data.sessionID` plus the shell record under `data.shell.id`.
//
// Status is derived, not stored: a row reports "running" while its session
// has an active execution, "waiting" when no execution runs but the last
// experimental.idle report carried background work or a tracked shell is
// still open, and "idle" otherwise. Execution-idle events clear the
// execution flag alone, so a child waiting on a background job stays visible.
// The runtime's experimental.idle session hook (2.3.2) feeds the waiting flag
// through noteBackground(); each background entry is normalized to
// { kind, label, ownerSessionID, childSessionID? } (the child session id is
// kept for subagent jobs) and stored twice: as the latest list of the
// hook session and per owning session (the entry's own sessionID when set,
// else the hook session). The shell set stays event-fed.
//
// A pending permission or form ask is NOT tracked here: the server only sees
// background work, and the TUI overlays asks from its reactive data store.
//
// A row that becomes idle stamps finishedAt once (epoch ms) and entering
// running or waiting clears it; rows that start idle (created or seeded) never
// get one.
//
// Row ordering for list(): direct children of the requested parent only,
// running first, then waiting, then idle. Idle rows order by finishedAt
// descending with startedAt descending as fallback; running and waiting rows
// order by startedAt ascending. Insertion order breaks exact ties.
//
// All files ASCII only.

export type SubagentStatus = "running" | "waiting" | "idle";

// A background job still running for a session or one of its descendants, as
// reported by the experimental.idle hook. The label is the human-readable
// handle (shell command, "agent - description", image path, codemode jobID);
// ownerSessionID is the session that owns the job (the entry's own sessionID
// when present, else the hook session).
export type SubagentBackgroundKind = "shell" | "subagent" | "image" | "codemode";

export interface SubagentBackgroundEntry {
  kind: SubagentBackgroundKind;
  label: string;
  ownerSessionID: string;
  // The child session a subagent job belongs to; the footer opens it on click
  // and looks up its model. Present only for kind "subagent".
  childSessionID?: string;
}

export interface SubagentRow {
  sessionID: string;
  agent: string;
  title: string;
  status: SubagentStatus;
  startedAt: string;
  // Epoch ms of the last transition into idle; absent for rows that never ran.
  finishedAt?: number;
}

export interface SubagentTrackerOptions {
  now?: () => Date;
}

// A seed row carries the parent it belongs to: the session store returns one
// flat record per session, while tracker rows keep the parent on the side.
export interface SubagentSeedRow extends SubagentRow {
  parentID: string;
}

export interface SubagentTracker {
  handleEvent(event: unknown): void;
  seed(rows: SubagentSeedRow[]): void;
  list(parentSessionID: string): SubagentRow[];
  // Feed the runtime's experimental.idle report for one session: the row is
  // waiting while the report carries background work, and the normalized
  // entries become the session's background list (per hook session and per
  // owning session; the owner's list clears when a later report drops the
  // entry). Unknown ids are no-ops for the row, but the lists are kept.
  noteBackground(sessionID: string, entries: ReadonlyArray<unknown>): void;
  // The background entries of one session: the hook-session list when this
  // session's own report is present, else the entries owning this session,
  // else empty.
  background(sessionID: string): SubagentBackgroundEntry[];
}

// Internal row state: `status` is not stored - it is derived from the
// execution flag, the waiting flag, and the running-shell ids (rowStatus).
interface TrackedRow {
  sessionID: string;
  parentSessionID: string;
  agent: string;
  title: string;
  startedAt: string;
  // True from session.execution.started until the next execution terminal
  // event (session.idle or a succeeded/failed/interrupted spelling).
  executionActive: boolean;
  // Last experimental.idle report carried background work still running.
  // Execution start clears it; the next report overwrites it.
  waiting: boolean;
  // Ids of running background shells. Added on session.shell.started, removed
  // on session.shell.ended; idle events never touch this set.
  shells: Set<string>;
  // Epoch ms of the last transition into idle; null while running/waiting and
  // for rows that started idle.
  finishedAt: number | null;
  // True while the row is already settled in idle, so a repeated settle does
  // not restamp finishedAt.
  wasIdle: boolean;
  // Insertion order: the deterministic tiebreak for equal startedAt values.
  seq: number;
}

// The derived, exposed status.
function rowStatus(row: TrackedRow): SubagentStatus {
  if (row.executionActive) return "running";
  if (row.waiting || row.shells.size > 0) return "waiting";
  return "idle";
}

// One entry as stored per owning session: the normalized entry plus the hook
// session that reported it, so a later report from the same hook can replace
// exactly that hook's contribution to every owner list.
interface BackgroundOwnerEntry extends SubagentBackgroundEntry {
  hookSessionID: string;
}

// Normalize one experimental.idle background entry. Unknown kinds and
// non-objects map to null. The owner is the entry's own sessionID when set,
// else the session whose hook reported it.
function normalizeBackgroundEntry(
  raw: unknown,
  hookSessionID: string
): SubagentBackgroundEntry | null {
  if (!isRecord(raw)) return null;
  const kind = raw.kind;
  if (kind !== "shell" && kind !== "subagent" && kind !== "image" && kind !== "codemode") {
    return null;
  }
  const ownerSessionID =
    typeof raw.sessionID === "string" && raw.sessionID ? raw.sessionID : hookSessionID;
  let label = "";
  let childSessionID: string | undefined;
  if (kind === "shell") {
    if (typeof raw.command === "string" && raw.command) label = raw.command;
    else if (typeof raw.shellID === "string") label = raw.shellID;
  } else if (kind === "subagent") {
    const agent = typeof raw.agent === "string" ? raw.agent : "";
    const description = typeof raw.description === "string" ? raw.description : "";
    label = [agent, description].filter((part) => part.length > 0).join(" - ");
    if (!label && typeof raw.childSessionID === "string") label = raw.childSessionID;
    // The child session id is the footer's click target and model lookup; the
    // owner stays the reporting parent.
    if (typeof raw.childSessionID === "string" && raw.childSessionID) {
      childSessionID = raw.childSessionID;
    }
  } else if (kind === "image") {
    if (typeof raw.path === "string") label = raw.path;
  } else if (typeof raw.jobID === "string") {
    label = raw.jobID;
  }
  const entry: SubagentBackgroundEntry = { kind, label, ownerSessionID };
  if (childSessionID) entry.childSessionID = childSessionID;
  return entry;
}

// list() group order: running, then waiting, then idle.
const STATUS_ORDER: Record<SubagentStatus, number> = {
  running: 0,
  waiting: 1,
  idle: 2,
};

// Refresh finishedAt after a state change: the first transition into idle
// stamps it, running or waiting clears it. A row that started idle keeps no
// stamp until it runs and settles again.
function settleStatus(row: TrackedRow, now: () => Date): void {
  const status = rowStatus(row);
  if (status === "idle") {
    if (!row.wasIdle) {
      row.finishedAt = now().getTime();
      row.wasIdle = true;
    }
    return;
  }
  row.wasIdle = false;
  row.finishedAt = null;
}

const RUNNING_EVENTS = new Set(["session.execution.started"]);

// Runtime 2.3.2 spells the terminal run events with the
// `session.execution.` prefix; `session.idle` is the plain idle signal. The
// unprefixed succeeded/failed/interrupted spellings are accepted too so a
// shape change degrades to "idle" instead of leaving a row running forever.
// These clear execution activity only - a still-running shell keeps the row
// "waiting".
const IDLE_EVENTS = new Set([
  "session.idle",
  "session.succeeded",
  "session.failed",
  "session.interrupted",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Resolve an event to its session info object across the observed shapes.
function eventInfo(event: Record<string, unknown>): Record<string, unknown> | null {
  const props = isRecord(event.properties) ? event.properties : null;
  if (props && isRecord(props.info)) return props.info;
  const data = isRecord(event.data) ? event.data : null;
  if (data) {
    if (isRecord(data.info)) return data.info;
    return data;
  }
  return null;
}

// Session id across both observed field names and both nesting shapes.
function sessionIDOf(
  event: Record<string, unknown>,
  info: Record<string, unknown> | null
): string | null {
  const candidates: unknown[] = [];
  if (info) candidates.push(info.id, info.sessionID);
  const props = isRecord(event.properties) ? event.properties : null;
  if (props) candidates.push(props.sessionID);
  const data = isRecord(event.data) ? event.data : null;
  if (data) candidates.push(data.sessionID);
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return null;
}

// Shell id of a session.shell.* event: `data.shell.id`, with the
// `properties.shell.id` legacy nesting as a hedge.
function shellIDOf(event: Record<string, unknown>): string | null {
  const data = isRecord(event.data) ? event.data : null;
  if (data) {
    const shell = isRecord(data.shell) ? data.shell : null;
    if (shell && typeof shell.id === "string" && shell.id) return shell.id;
  }
  const props = isRecord(event.properties) ? event.properties : null;
  if (props) {
    const shell = isRecord(props.shell) ? props.shell : null;
    if (shell && typeof shell.id === "string" && shell.id) return shell.id;
  }
  return null;
}

// Epoch milliseconds from a session time value (number, Date, or date string).
function toEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

// Session time.created wins; otherwise the event's top-level `created` epoch
// ms (there is no event.time.created); otherwise the injected clock.
function startedAtOf(
  info: Record<string, unknown> | null,
  event: Record<string, unknown>,
  now: () => Date
): string {
  const time = info && isRecord(info.time) ? info.time : null;
  const fromSession = time ? toEpochMs(time.created) : null;
  if (fromSession !== null) return new Date(fromSession).toISOString();
  const fromEvent = toEpochMs(event.created);
  if (fromEvent !== null) return new Date(fromEvent).toISOString();
  return now().toISOString();
}

// Map one session-store record (SessionInfo: flat id/parentID/agent/title and
// time.created) to a seed row. Records without an id or a parent are not
// usable here and map to null. Seeded rows are always idle: after a restart a
// pre-existing run is no longer running.
export function subagentRowFromSession(
  record: unknown,
  options: SubagentTrackerOptions = {}
): SubagentSeedRow | null {
  if (!isRecord(record)) return null;
  const sessionID =
    typeof record.id === "string" && record.id
      ? record.id
      : typeof record.sessionID === "string" && record.sessionID
        ? record.sessionID
        : null;
  if (!sessionID) return null;
  const parentID =
    typeof record.parentID === "string" && record.parentID ? record.parentID : null;
  if (!parentID) return null;
  const agent =
    typeof record.agent === "string" && record.agent ? record.agent : "unknown";
  const title = typeof record.title === "string" ? record.title : "";
  const time = isRecord(record.time) ? record.time : null;
  const fromSession = time ? toEpochMs(time.created) : null;
  const now = typeof options.now === "function" ? options.now : () => new Date();
  const startedAt =
    fromSession !== null ? new Date(fromSession).toISOString() : now().toISOString();
  return { sessionID, parentID, agent, title, status: "idle", startedAt };
}

export function createSubagentTracker(
  options: SubagentTrackerOptions = {}
): SubagentTracker {
  const now = typeof options.now === "function" ? options.now : () => new Date();
  const rows = new Map<string, TrackedRow>();
  // Latest experimental.idle background list per hook session.
  const hookEntries = new Map<string, SubagentBackgroundEntry[]>();
  // Background entries per owning session, each tagged with the hook that
  // reported it so one hook's next report can replace its own contribution.
  const ownerEntries = new Map<string, BackgroundOwnerEntry[]>();
  let seq = 0;

  function handleEvent(event: unknown): void {
    if (!isRecord(event) || typeof event.type !== "string") return;
    const type = event.type;
    const info = eventInfo(event);

    if (type === "session.created") {
      const sessionID = sessionIDOf(event, info);
      const parentID = info && typeof info.parentID === "string" ? info.parentID : null;
      if (!sessionID || !parentID) return;
      const agent =
        info && typeof info.agent === "string" && info.agent ? info.agent : "unknown";
      const title = info && typeof info.title === "string" ? info.title : "";
      const existing = rows.get(sessionID);
      if (existing) {
        // Replayed/duplicate create: refresh metadata, keep the first start.
        existing.agent = agent;
        existing.title = title;
        existing.parentSessionID = parentID;
        return;
      }
      rows.set(sessionID, {
        sessionID,
        parentSessionID: parentID,
        agent,
        title,
        // A fresh session has not run yet and has no running shells.
        executionActive: false,
        waiting: false,
        shells: new Set(),
        finishedAt: null,
        wasIdle: true,
        startedAt: startedAtOf(info, event, now),
        seq: seq++,
      });
      return;
    }

    if (type === "session.deleted") {
      const sessionID = sessionIDOf(event, info);
      if (sessionID) {
        rows.delete(sessionID);
        // The deleted session's own idle report and every contribution it made
        // to an owner list are gone with it; entries reported by other hooks
        // stay untouched.
        hookEntries.delete(sessionID);
        for (const [ownerSessionID, owned] of ownerEntries) {
          const kept = owned.filter(
            (entry) => entry.hookSessionID !== sessionID
          );
          if (kept.length > 0) ownerEntries.set(ownerSessionID, kept);
          else ownerEntries.delete(ownerSessionID);
        }
      }
      return;
    }

    if (type === "session.shell.started" || type === "session.shell.ended") {
      const sessionID = sessionIDOf(event, info);
      if (!sessionID) return;
      const row = rows.get(sessionID);
      if (!row) return;
      const shellID = shellIDOf(event);
      if (!shellID) return;
      // An end for an unknown shell id is a harmless no-op.
      if (type === "session.shell.started") row.shells.add(shellID);
      else row.shells.delete(shellID);
      settleStatus(row, now);
      return;
    }

    if (RUNNING_EVENTS.has(type) || IDLE_EVENTS.has(type)) {
      const sessionID = sessionIDOf(event, info);
      if (!sessionID) return;
      const row = rows.get(sessionID);
      if (!row) return;
      if (RUNNING_EVENTS.has(type)) {
        // A new execution supersedes any waiting report or idle stamp.
        row.executionActive = true;
        row.waiting = false;
      } else {
        row.executionActive = false;
      }
      settleStatus(row, now);
    }
  }

  // Fill in rows discovered from the session store. Existing rows win: an
  // event-created row may already be running, and a seeded row must never
  // downgrade it or overwrite fresher metadata.
  function seed(input: SubagentSeedRow[]): void {
    if (!Array.isArray(input)) return;
    for (const row of input) {
      if (!row || typeof row !== "object") continue;
      const sessionID = typeof row.sessionID === "string" ? row.sessionID : "";
      const parentID = typeof row.parentID === "string" ? row.parentID : "";
      if (!sessionID || !parentID) continue;
      if (rows.has(sessionID)) continue;
      rows.set(sessionID, {
        sessionID,
        parentSessionID: parentID,
        agent: typeof row.agent === "string" && row.agent ? row.agent : "unknown",
        title: typeof row.title === "string" ? row.title : "",
        // Cold start cannot recover running executions or shells.
        executionActive: false,
        waiting: false,
        shells: new Set(),
        finishedAt: null,
        wasIdle: true,
        startedAt:
          typeof row.startedAt === "string" && row.startedAt
            ? row.startedAt
            : now().toISOString(),
        seq: seq++,
      });
    }
  }

  // The runtime's experimental.idle hook report. The hook session's latest
  // list replaces that hook's contribution to every owner list, so a job that
  // finished since the previous report disappears; other hooks' entries stay.
  // A non-empty list makes a not-running row waiting, an empty one lets it
  // settle idle.
  function noteBackground(sessionID: string, entries: ReadonlyArray<unknown>): void {
    if (typeof sessionID !== "string" || !sessionID) return;
    const list = Array.isArray(entries) ? entries : [];
    const normalized: SubagentBackgroundEntry[] = [];
    for (const raw of list) {
      const entry = normalizeBackgroundEntry(raw, sessionID);
      if (entry) normalized.push(entry);
    }
    const previous = hookEntries.get(sessionID) ?? [];
    // The hook's latest list is authoritative even when empty: the session's
    // own report is "present" from here on, so background() never falls back
    // to another report's entries for it.
    hookEntries.set(sessionID, normalized);
    // Drop this hook's earlier contributions, then re-add the current list.
    // An owner list is rebuilt from the remaining hook entries so a report
    // from another hook still keeps its entries.
    for (const entry of previous) {
      const owned = ownerEntries.get(entry.ownerSessionID);
      if (!owned) continue;
      const kept = owned.filter(
        (candidate) => !(candidate.hookSessionID === sessionID)
      );
      if (kept.length > 0) ownerEntries.set(entry.ownerSessionID, kept);
      else ownerEntries.delete(entry.ownerSessionID);
    }
    for (const entry of normalized) {
      const owned = ownerEntries.get(entry.ownerSessionID) ?? [];
      owned.push({ ...entry, hookSessionID: sessionID });
      ownerEntries.set(entry.ownerSessionID, owned);
    }
    const row = rows.get(sessionID);
    if (!row) return;
    // Waiting keeps the pre-existing semantics: any reported background work
    // (even an unknown future kind) keeps the not-running row waiting.
    row.waiting = list.length > 0;
    settleStatus(row, now);
  }

  // Background entries of one session: when the session's own idle report is
  // present it is authoritative, else fall back to the entries it owns in
  // other sessions' reports (a descendant's shell wakes the descendant, not
  // the ancestor, so an ancestor's list can be stale for the owner), else
  // empty. Callers get copies.
  function background(sessionID: string): SubagentBackgroundEntry[] {
    if (typeof sessionID !== "string" || !sessionID) return [];
    const hook = hookEntries.get(sessionID);
    const source: ReadonlyArray<SubagentBackgroundEntry> | undefined =
      hook ?? ownerEntries.get(sessionID);
    if (!source) return [];
    return source.map((entry) => {
      const view: SubagentBackgroundEntry = {
        kind: entry.kind,
        label: entry.label,
        ownerSessionID: entry.ownerSessionID,
      };
      if (entry.childSessionID) view.childSessionID = entry.childSessionID;
      return view;
    });
  }

  function list(parentSessionID: string): SubagentRow[] {
    if (typeof parentSessionID !== "string" || !parentSessionID) return [];
    const matched: TrackedRow[] = [];
    for (const row of rows.values()) {
      if (row.parentSessionID === parentSessionID) matched.push(row);
    }
    matched.sort((a, b) => {
      const aStatus = rowStatus(a);
      const bStatus = rowStatus(b);
      if (aStatus !== bStatus) return STATUS_ORDER[aStatus] - STATUS_ORDER[bStatus];
      const aStart = Date.parse(a.startedAt);
      const bStart = Date.parse(b.startedAt);
      if (aStatus === "idle") {
        // Most recent finish first; never-finished rows fall back to start
        // time descending behind the stamped ones.
        const aFinish = a.finishedAt;
        const bFinish = b.finishedAt;
        if (aFinish !== bFinish) {
          if (aFinish === null) return 1;
          if (bFinish === null) return -1;
          return bFinish - aFinish;
        }
        if (aStart !== bStart) return bStart - aStart;
        return a.seq - b.seq;
      }
      if (aStart !== bStart) return aStart - bStart;
      return a.seq - b.seq;
    });
    // Copies: callers never hold a live reference into the tracker state.
    return matched.map((row) => {
      const view: SubagentRow = {
        sessionID: row.sessionID,
        agent: row.agent,
        title: row.title,
        status: rowStatus(row),
        startedAt: row.startedAt,
      };
      if (row.finishedAt !== null) view.finishedAt = row.finishedAt;
      return view;
    });
  }

  return { handleEvent, seed, list, noteBackground, background };
}
