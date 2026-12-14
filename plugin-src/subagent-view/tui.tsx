// subagent-view: TUI plugin (plugin id "subagent-view.tui").
//
// Restores v1's live subagent token/context display, removed by the v2
// regression (upstream #42367 / #38495), as a "Subagents (n)" section in the
// session sidebar. Mirrors the upstream v2.0.21 built-in sidebar context plugin
// (packages/tui/src/feature-plugins/sidebar/context.tsx): the slot is
// "sidebar.content", whose render input carries the open session's sessionID
// (SlotMap in the installed @opencode/plugin typings), so the section is
// per-open-session and reactive.
//
// Data access:
//   - context.client.rpc(Subagents).list({ parentSessionID }, rpcOptions()) is
//     the tracked-row source: the server's direct children of the root, with
//     agent, title, status ("running" | "waiting" | "idle") and startedAt.
//     The reactive session store's session.list() adds the root's full
//     descendant tree (grandchildren), and session.status() promotes a stale
//     tracked idle row to running; a failed store read falls back to the
//     tracked rows alone.
//   - context.data.location.model.list() gives ModelInfo; a row's model label
//     is resolved by matching ModelInfo.providerID + ModelInfo.id against the
//     SessionInfo.model fetched per row (the same providerID + id match the
//     built-in contextUsage util uses), with ModelInfo.name as the display name
//     and ModelInfo.limit.context as the context window.
//   - The context figure (tokens + percent-of-context) comes from the newest
//     assistant message's tokens for the child session, using the same 5-field
//     formula (input + output + reasoning + cache.read + cache.write) as the
//     built-in context indicator, divided by ModelInfo.limit.context.
//     SessionInfo.tokens is NOT used for the percentage: the v2 server computes
//     it as the session-wide cumulative total across all messages, so it grows
//     without bound and overshoots the context window. SessionInfo.tokens
//     remains only a fallback when no message tokens are obtainable (e.g. a
//     brand-new session before its first assistant message).
//   - SessionInfo.cost gives spend (cumulative, matching OpenCode's own cost
//     display).
//
// Each child renders as two single-line rows in a column box: line 1 is the
// group marker ("*" running/waiting, "-" idle), a muted literal "waiting"
// token for a waiting child, the bold agent name, and the task label (the
// child session's title with a leading "@<agent> subagent" prefix stripped,
// "Child session" when the title is absent or prefix-only); line 2 is
// 3-space indented and carries the short model label (the same "id#variant"
// tail the background footer shows, from formatModelLabel, so the variant
// survives truncation), the usage figure (percent of
// the context window when the model's limit is known, otherwise the compact
// token count - never both), and cost. A waiting row's line 2 is instead the
// waiting reason: "waiting: <reason>" for a pending permission or form ask
// (read from the reactive data store), or "waiting for background work" when
// the tracker reports background work with no ask. Active (running and
// waiting) entries come first; the done (idle) group stays collapsed behind a
// "+ N past" control at the active/past boundary and, when expanded ("- hide
// past"), follows one blank separator line, most recently finished first. All
// rows truncate to the measured sidebar width and never wrap: the
// sidebar.content slot is 37 columns in v2.3.2 (42 minus the 2+2 padding, plus
// the inner paddingRight 1) and carries no width prop, so the root box's ref
// reads its layout-resolved width and onSizeChange keeps that measurement
// current. Titles come from the RPC row or the session store - no transcript fetch.
//
// In a child session view the open session has a parent: the panel lists the
// ROOT's descendants (the child's siblings and their children) instead of the
// child's own, and marks the open session's row with a leading ">" (its agent
// name is already bold). A failed root lookup falls back to the open session
// id.
//
// Ask reads happen on every row-list refresh (the reactive data store, not the
// session store): the first pending permission request on a child makes
// "<action> <resource>" its reason, else the first pending form makes its
// title the reason; any read error counts as no ask. applyAsks() in rows.ts
// turns a row with a reason into "waiting" (even when the tracker still calls
// it running) and splitRows() keeps it active.
//
// A second slot, "session.composer.top" (rendered in the main AND a child
// session view), shows the open session's first background job as one muted
// line: "* shell: <cmd>", "* agent: <agent> - <desc> [<model tail>]",
// "* image: <path>", or "* job: <jobID>", with " +N" for the rest. A subagent
// job carries its child's model id (plus "#variant") in brackets, re-read from
// the session store every poll so the tail never goes stale, and clicking the
// segment (or the whole line when exactly one job exists) opens that child
// session. A blank spacer line separates the indicator from the composer. It
// polls subagents.background every 1000 ms, is capped at 80 columns, and
// renders nothing (spacer included) when the session has no background work,
// the server half is not registered, or the call fails (fail-soft).
//
// A 2s poll calls the RPC for the row list every tick (the RPC pushes nothing,
// so this is how a new child, a title change, or a status change reaches the
// sidebar) and, while at least one row is running, context.client.session.get({
// sessionID }) plus a lightweight context.client.message.list({ sessionID,
// limit: 5, order: "desc", type: "assistant" }) for each running child. Ask
// events ("permission.asked", "permission.replied", the three "form.*" events)
// also trigger a debounced (100 ms) refresh, so an ask appears or clears
// between polls. The fetched session info and newest assistant message tokens
// are held in local maps that take precedence over the per-row cache; a row's
// live entry is dropped once it stops running and the per-row
// session-info/message values stay for line 2.
// The newest assistant row may be an in-progress step with no tokens, so the
// first row carrying tokens is used (preferring a completed step), and the
// poll never falls back to the cumulative SessionInfo.tokens while any
// message-level value is known - that fallback is what made the figure
// oscillate.
// Each poll also writes those message tokens into the shared per-child cache
// (finishedTokens), so a finished child's figure is the last message-level
// value observed during its run rather than the warm-up value fetched at the
// start. A row that has no cached detail fetches session.get plus its last
// assistant message tokens once, cached by child id, when it first appears; a
// running child with no live entry yet also kicks off that same one-shot cached
// fetch so the message-level figure shows within one round-trip instead of
// waiting up to 2s. A fetch that yields no tokens stays retryable. When nothing
// runs, the poll makes no per-row network calls (only the 2s row-list RPC).
//
// context.client.message.list() returns SessionMessagesResponse; with
// limit: 5 / order: "desc" / type: "assistant" the newest assistant messages
// come newest-first in data, and the tokens are read straight from them (no
// transcript download).
//
// Every failure is swallowed: a failed row fetch keeps the previous rows, and
// a failed per-row detail fetch only leaves line 2 on its cached value.
//
// setup() wraps all registration in try/catch and swallows failures (the
// profile-switcher/tui.tsx convention).
//
// All files ASCII only.

import {
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";

import { Plugin } from "@opencode/plugin/tui";
import type { BoxRenderable } from "@opentui/core";
import type {
  ModelInfo,
  ModelRef,
  SessionInfo,
  TokenUsageInfo,
} from "@opencode/client";

import {
  Subagents,
  type SubagentBackgroundEntry,
  type SubagentRow,
  type SubagentsBackgroundResult,
  type SubagentsListResult,
} from "./rpc.js";
import {
  applyAsks,
  contentLines,
  descendantRows,
  pastLabel,
  splitRows,
  viewportLines,
  type DescendantSession,
} from "./rows.js";
import {
  MAX_BACKGROUND_LENGTH,
  backgroundClickTarget,
  backgroundSegments,
  formatModelLabel,
} from "./footer.js";

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function degrade(what: string, err: unknown): void {
  console.warn("[subagent-view.tui] " + what + " unavailable: " + errorText(err));
}

// Compact token count, e.g. 12345 -> "12.3k".
function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 1000000) return (n / 1000).toFixed(1) + "k";
  return (n / 1000000).toFixed(1) + "M";
}

// Graceful single-line truncation.
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 3) return value.slice(0, max);
  return value.slice(0, max - 3) + "...";
}

// The sidebar.content slot is 37 columns wide in opencode v2.3.2. Its render
// input carries no width, so this is the value used until the root box's
// layout measurement lands.
const SIDEBAR_WIDTH_FALLBACK = 37;

// Usable text width for a measured slot width: leave one column for the
// scrollbar, and never go below 8 columns.
function usableWidth(width: number): number {
  return Math.max(8, width - 1);
}

// Resolve a child's model label and context limit. Matched on
// ModelInfo.providerID + ModelInfo.id (the built-in contextUsage util's match).
// The " (#variant)" suffix is appended only when the variant is set and not
// "default". Fallback is "providerID/id".
function resolveModel(
  context: Plugin.Context,
  ref: ModelRef | undefined
): { label: string; contextLimit?: number } {
  if (!ref || typeof ref.providerID !== "string" || typeof ref.id !== "string") {
    return { label: "unknown" };
  }
  const variant =
    typeof ref.variant === "string" && ref.variant && ref.variant !== "default"
      ? ref.variant
      : undefined;
  let models: ModelInfo[] | undefined;
  try {
    models = context.data.location.model.list();
  } catch {
    models = undefined;
  }
  const found = models?.find(
    (model) => model.providerID === ref.providerID && model.id === ref.id
  );
  if (found) {
    return {
      label: found.name + (variant ? " (#" + variant + ")" : ""),
      contextLimit: found.limit?.context,
    };
  }
  return { label: ref.providerID + "/" + ref.id };
}

// v1 token formula: input + output + reasoning + cache.read + cache.write.
function totalTokens(tokens: TokenUsageInfo | undefined): number {
  if (!tokens) return 0;
  return (
    (tokens.input ?? 0) +
    (tokens.output ?? 0) +
    (tokens.reasoning ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0)
  );
}

// Usage column: percent of the context window when the model's limit is known
// ("18%"), otherwise the compact token count. Never both.
function usageText(
  tokens: TokenUsageInfo | undefined,
  contextLimit?: number
): string {
  const count = totalTokens(tokens);
  if (typeof contextLimit === "number" && contextLimit > 0) {
    const percent = Math.min(100, Math.round((count / contextLimit) * 100));
    return percent + "%";
  }
  return formatTokens(count);
}

function costText(cost: number): string {
  if (!Number.isFinite(cost)) return "$0.00";
  // Sub-cent spend is real (e.g. $0.00114) but would round to "$0.00" at 2
  // decimals; show 4 decimals for (0, 0.01) so it is not indistinguishable
  // from zero. Zero and >= 0.01 keep the existing 2-decimal format.
  if (cost > 0 && cost < 0.01) return "$" + cost.toFixed(4);
  return "$" + cost.toFixed(2);
}

// Live per-child usage fetched from the client while a child is running. The
// reactive store's SessionInfo does not update child tokens mid-run, so these
// values take precedence over the store while present (and are dropped once
// the child stops running, falling back to the store's final values).
type LiveUsage = {
  tokens: TokenUsageInfo | undefined;
  cost: number;
  modelRef: ModelRef | undefined;
};

// A child row after pending asks are overlaid: the optional reason is what
// line 2 shows for a waiting row.
type SectionRow = SubagentRow & { readonly reason?: string };

// Map one session-store record to the descendant merge's input. time.created
// seeds startedAt; time.updated seeds a synthesized past row's finishedAt so
// its finish order stays stable (tracked rows keep the tracker's exact stamp).
function descendantSession(info: SessionInfo): DescendantSession {
  const time = info.time;
  const created =
    time && typeof time.created === "number" && Number.isFinite(time.created)
      ? new Date(time.created).toISOString()
      : undefined;
  const updated =
    time && typeof time.updated === "number" && Number.isFinite(time.updated)
      ? time.updated
      : undefined;
  return {
    sessionID: info.id,
    parentID: typeof info.parentID === "string" ? info.parentID : undefined,
    agent: typeof info.agent === "string" ? info.agent : undefined,
    title: typeof info.title === "string" ? info.title : undefined,
    startedAt: created,
    finishedAt: updated,
  };
}

function SubagentsSection(props: { context: Plugin.Context; sessionID: string }) {
  const context = props.context;
  const rpc = context.client.rpc(Subagents);

  // Same routing-scope convention as profile-switcher/tui.tsx: the verified
  // routing key is the x-opencode-directory request header.
  function rpcOptions():
    | { headers: { "x-opencode-directory": string } }
    | undefined {
    const directory = context.location?.directory;
    if (typeof directory !== "string" || !directory) return undefined;
    return {
      headers: { "x-opencode-directory": encodeURIComponent(directory) },
    };
  }

  // Section state, persisted (mirrors the built-in MCP sidebar section's
  // context.storage.store("view", ...) call shape): `open` collapses the whole
  // section, `showPast` expands the done children behind the in-list control.
  // Sections with <= 2 children are never collapsible and show no arrow.
  const [view, updateView] = context.storage.store("view", {
    initial: { open: true, showPast: false },
  });
  // Rows merged from the subagents.list RPC and the session store's descendant
  // tree (the store adds grandchildren and reconciles live running status).
  // Refreshed on mount and by the 2s poll below.
  const [rows, setRows] = createSignal<SubagentRow[]>([]);
  // Pending permission/form ask reasons per child, read from the reactive data
  // store after each row-list refresh. applyAsks() overlays them as "waiting";
  // the first permission ask wins ("<action> <resource>"), else the first
  // form's title.
  const [askReasons, setAskReasons] = createSignal<Map<string, string>>(
    new Map()
  );
  // Per-row SessionInfo from the one-shot detail fetch, keyed by child id.
  // Supplies line 2's model, cost, and last-resort token count when a row is
  // not running (a running row's live entry or the message-token cache wins);
  // kept after a row stops so line 2 keeps its last known values.
  const [sessionInfo, setSessionInfo] = createSignal<Map<string, SessionInfo>>(
    new Map()
  );
  const infoRequested = new Set<string>();
  // Live usage for currently-running children, keyed by child id. Refreshed by
  // a 2s poll (below); entries are removed as soon as a child stops running so
  // completed children keep their cached per-row values.
  const [live, setLive] = createSignal<Map<string, LiveUsage>>(new Map());
  // Newest assistant message tokens, keyed by child id. Seeded once when a
  // child's row is first rendered (finished children to restore the per-message
  // figure; a running child as a warm-up before its first poll entry), then
  // kept fresh by the running-child poll so a finished child shows the last
  // message-level value observed during its run. The session's own token total
  // is cumulative, so this avoids showing that overshoot (and avoids refetching
  // on every render).
  const [finishedTokens, setFinishedTokens] = createSignal<
    Map<string, TokenUsageInfo>
  >(new Map());
  const finishedRequested = new Set<string>();
  let refreshing = false;
  // Set when a debounced ask refresh fires while a refresh is already running;
  // the in-flight run consumes it as exactly one extra pass.
  let pendingRefresh = false;
  // Measured width of this section inside the sidebar.content slot, updated by
  // the root box's onSizeChange and seeded once from the ref on mount. 37 (the
  // v2.3.2 slot width) until the first real measurement.
  const [width, setWidth] = createSignal(SIDEBAR_WIDTH_FALLBACK);
  let rootBox: BoxRenderable | undefined;

  // One-shot fetch of the newest assistant message usage for a child session,
  // using the lightweight message.list endpoint (a few newest assistant
  // messages, newest first) instead of downloading the child's whole
  // transcript via session.context(). The newest assistant row can be an
  // in-progress step that carries no tokens, so the first row with tokens is
  // used, preferring a completed step; if the page holds no completed step the
  // newest row that does carry tokens wins.
  async function fetchLatestAssistantTokens(
    id: string
  ): Promise<TokenUsageInfo | undefined> {
    const res = await context.client.message.list({
      sessionID: id,
      limit: 5,
      order: "desc",
      type: "assistant",
    });
    const messages = res?.data ?? [];
    let fallback: TokenUsageInfo | undefined;
    for (const message of messages) {
      if (!message || message.type !== "assistant") continue;
      const tokens = message.tokens;
      if (!tokens) continue;
      if (message.time?.completed !== undefined) return tokens;
      if (!fallback) fallback = tokens;
    }
    return fallback;
  }

  // Store the newest assistant message tokens for a child in the shared cache.
  // Shared by the one-shot fetch and the running-child poll so a finished
  // child's displayed figure is the last message-level value observed during
  // its run, not the warm-up value fetched at the start.
  function cacheFinishedTokens(id: string, tokens: TokenUsageInfo): void {
    setFinishedTokens((prev) => {
      const next = new Map(prev);
      next.set(id, tokens);
      return next;
    });
  }

  // Store the per-row session info fetched by the one-shot detail fetch (and
  // refreshed by the running-child poll).
  function cacheSessionInfo(id: string, info: SessionInfo): void {
    setSessionInfo((prev) => {
      const next = new Map(prev);
      next.set(id, info);
      return next;
    });
  }

  // One-shot (per child) session.get for a row's model, cost, and token
  // fallback. A failed fetch is retried on a later poll; a row already in the
  // cache is never refetched here (running rows refresh through the live poll).
  async function fetchSessionInfo(id: string): Promise<void> {
    try {
      const res = await context.client.session.get({ sessionID: id });
      const info = ((res as { data?: SessionInfo })?.data ?? res) as
        | SessionInfo
        | undefined;
      if (!info || typeof info.id !== "string") {
        infoRequested.delete(id);
        return;
      }
      cacheSessionInfo(id, info);
    } catch {
      // best-effort; line 2 keeps its cached values and a later poll retries
      infoRequested.delete(id);
    }
  }

  // Returns cached session info for a row, kicking off the one-time fetch on
  // first request. Plain Set guards against repeated fetches across renders; a
  // failed fetch drops the guard so a later poll can retry.
  function ensureSessionInfo(id: string): SessionInfo | undefined {
    const cached = sessionInfo().get(id);
    if (cached) return cached;
    if (!infoRequested.has(id)) {
      infoRequested.add(id);
      void fetchSessionInfo(id);
    }
    return undefined;
  }

  // One-shot (per child) fetch of the newest assistant message tokens, cached
  // by child id. Only defined tokens are cached, and a fetch that yields
  // nothing (or fails) is left retryable instead of being marked done
  // permanently.
  async function fetchFinishedTokens(id: string): Promise<void> {
    try {
      const tokens = await fetchLatestAssistantTokens(id);
      if (!tokens) {
        finishedRequested.delete(id);
        return;
      }
      // Do not clobber a fresher value the running-child poll may have cached
      // while this warm-up fetch was in flight.
      if (finishedTokens().has(id)) return;
      cacheFinishedTokens(id, tokens);
    } catch {
      // best-effort; the cached session value covers the rest and a later
      // render retries this child
      finishedRequested.delete(id);
    }
  }

  // Returns cached message tokens for any child, kicking off the one-time fetch
  // on first request. Used for finished children and as a warm-up for a running
  // child that has no live poll entry yet. Plain Set guards against repeated
  // fetches across re-renders; an empty or failed fetch drops the guard above
  // so a later render can retry.
  function ensureFinishedTokens(id: string): TokenUsageInfo | undefined {
    const cached = finishedTokens().get(id);
    if (cached) return cached;
    if (!finishedRequested.has(id)) {
      finishedRequested.add(id);
      void fetchFinishedTokens(id);
    }
    return undefined;
  }

  // The session whose children the panel lists. In a child view the open
  // session has a parent: the panel lists the ROOT's children instead (the
  // child's siblings) and marks the open session's row. A failed root lookup
  // falls back to the open session id.
  function listParentID(): string {
    try {
      const info = context.data.session.get(props.sessionID);
      const parentID =
        info && typeof info.parentID === "string" ? info.parentID : "";
      if (!parentID) return props.sessionID;
      try {
        const root = context.data.session.root(props.sessionID);
        if (typeof root === "string" && root) return root;
      } catch {
        // fall through to the current session id
      }
    } catch {
      // fall through to the current session id
    }
    return props.sessionID;
  }

  // First pending ask of one child as a one-line reason: a permission request
  // renders "<action> <first resource or *>", else a form renders its title.
  // Any read failure counts as no ask.
  function askReasonFor(sessionID: string): string | undefined {
    try {
      const permissions = context.data.session.permission.list(sessionID);
      const first = Array.isArray(permissions) ? permissions[0] : undefined;
      if (first) {
        const action =
          typeof first.action === "string" && first.action ? first.action : "permission";
        const resource =
          Array.isArray(first.resources) && first.resources.length > 0
            ? first.resources[0]
            : "*";
        return action + " " + resource;
      }
    } catch {
      // treat as no ask
    }
    try {
      const forms = context.data.session.form.list(sessionID);
      const first = Array.isArray(forms) ? forms[0] : undefined;
      if (first) {
        const title = typeof first.title === "string" ? first.title.trim() : "";
        return title || "form";
      }
    } catch {
      // treat as no ask
    }
    return undefined;
  }

  // Fetch the server's tracked rows, merge in every descendant of the root
  // from the reactive session store, then overlay each row's pending
  // permission/form ask. The server tracks only direct children:
  // session.list() adds grandchildren and sessions a plugin reload reseeded
  // as idle, and session.status() promotes a tracked idle row that is
  // actually running. Every store read is fail-soft - a failed list/status
  // falls back to the tracked rows and the next tick retries.
  async function refreshRows(): Promise<void> {
    try {
      const rootSessionID = listParentID();
      const result = (await rpc.list(
        { parentSessionID: rootSessionID },
        rpcOptions()
      )) as SubagentsListResult;
      if (!Array.isArray(result?.subagents)) return;
      const candidates = new Set<string>();
      for (const row of result.subagents) candidates.add(row.sessionID);
      let sessions: DescendantSession[] | undefined;
      try {
        const list = context.data.session.list();
        if (Array.isArray(list)) {
          sessions = [];
          for (const info of list) {
            const record = descendantSession(info);
            sessions.push(record);
            candidates.add(record.sessionID);
          }
        }
      } catch {
        // keep the tracked rows only
      }
      const statuses = new Map<string, "idle" | "running">();
      for (const id of candidates) {
        try {
          statuses.set(id, context.data.session.status(id));
        } catch {
          // no live status; the row keeps its tracked status
        }
      }
      const next = descendantRows(
        sessions,
        rootSessionID,
        result.subagents,
        statuses
      );
      setRows(next);
      const reasons = new Map<string, string>();
      for (const row of next) {
        const reason = askReasonFor(row.sessionID);
        if (reason) reasons.set(row.sessionID, reason);
      }
      setAskReasons(reasons);
    } catch {
      // keep the previous rows
    }
  }

  async function refreshLive(): Promise<void> {
    try {
      const running = rows().filter((row) => row.status === "running");
      // Seed line 2 for rows that are not running: the per-row detail fetch
      // (session info and newest assistant message tokens) runs once per row.
      // Running rows refresh theirs in the loop below.
      for (const row of rows()) {
        if (row.status !== "running") ensureSessionInfo(row.sessionID);
      }
      if (running.length === 0) {
        // Nothing running: no per-row network calls; drop stale live entries
        // so completed children keep their cached values.
        if (live().size > 0) setLive(new Map());
        return;
      }
      const previous = live();
      const next = new Map<string, LiveUsage>();
      for (const row of running) {
        const prior = previous.get(row.sessionID);
        try {
          const res = await context.client.session.get({
            sessionID: row.sessionID,
          });
          const info = ((res as { data?: SessionInfo })?.data ?? res) as
            | SessionInfo
            | undefined;
          if (info) cacheSessionInfo(row.sessionID, info);
          // Prefer the newest assistant message's tokens (matches the built-in
          // context indicator); SessionInfo.tokens is the cumulative session
          // total and is used only as a fallback.
          let msgTokens: TokenUsageInfo | undefined;
          try {
            msgTokens = await fetchLatestAssistantTokens(row.sessionID);
          } catch {
            msgTokens = undefined;
          }
          // Never fall back to the cumulative SessionInfo.tokens while a
          // message-level value is known: it is the session-wide total, so it
          // jumps and overshoots every time an in-progress step has no tokens
          // yet. Order: this poll's message tokens, then the previous live
          // value, then the cached message value, and only for a brand-new
          // session with no assistant usage at all the fetched session total.
          const tokens =
            msgTokens ??
            prior?.tokens ??
            finishedTokens().get(row.sessionID) ??
            info?.tokens;
          // Keep the shared cache fresh while running so the value survives the
          // live-entry drop when the child finishes (only message-level tokens,
          // never the cumulative SessionInfo.tokens fallback).
          if (msgTokens) cacheFinishedTokens(row.sessionID, msgTokens);
          next.set(row.sessionID, {
            tokens,
            cost: info?.cost ?? prior?.cost ?? 0,
            modelRef: info?.model,
          });
          if (totalTokens(prior?.tokens) !== totalTokens(tokens)) {
            console.info(
              "[subagent-view.tui] live " +
                JSON.stringify({
                  sessionID: row.sessionID,
                  tokens: totalTokens(tokens),
                  cost: info?.cost,
                })
            );
          }
        } catch {
          // Keep the previous live entry for this child if we had one; the
          // cached per-row detail covers the rest.
          if (prior) next.set(row.sessionID, prior);
        }
      }
      setLive(next);
    } catch {
      // Defensive: the poll must never throw out of the interval callback.
    }
  }

  // One poll tick: refresh the row list, then the per-row details.
  async function refresh(): Promise<void> {
    await refreshRows();
    await refreshLive();
  }

  onMount(() => {
    // The layout is resolved by mount time; onSizeChange covers later resizes.
    // A zero width keeps the 37-column fallback.
    const measured = rootBox?.width;
    if (typeof measured === "number" && measured > 0) setWidth(measured);
    let disposed = false;
    // One refresh at a time. A debounced ask refresh that fires while one is
    // already running is deferred as a single pending pass (never stacked) and
    // run from the in-flight refresh's finally; without this, an ask appearing
    // mid-poll would wait for the next 2s tick.
    function runRefresh(): void {
      if (refreshing) return;
      refreshing = true;
      void refresh()
        .catch(() => {
          // refresh() is fail-soft; this only guards the finally chain.
        })
        .finally(() => {
          refreshing = false;
          if (pendingRefresh) {
            pendingRefresh = false;
            if (!disposed) runRefresh();
          }
        });
    }
    runRefresh();
    const timer = setInterval(runRefresh, 2000);
    // Ask events are the fast path: a pending permission/form ask appears and
    // clears between polls, so any of them schedules a debounced refresh (the
    // 2s poll above stays the fallback). The 100ms window coalesces the burst
    // of events one ask produces.
    let debounce: ReturnType<typeof setTimeout> | undefined;
    function scheduleRefresh(): void {
      if (disposed) return;
      if (debounce !== undefined) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = undefined;
        if (disposed) return;
        if (refreshing) {
          // Defer exactly one rerun to the in-flight refresh's finally.
          pendingRefresh = true;
          return;
        }
        runRefresh();
      }, 100);
    }
    const disposers: Array<() => void> = [];
    try {
      disposers.push(context.data.on("permission.asked", scheduleRefresh));
      disposers.push(context.data.on("permission.replied", scheduleRefresh));
      disposers.push(context.data.on("form.created", scheduleRefresh));
      disposers.push(context.data.on("form.replied", scheduleRefresh));
      disposers.push(context.data.on("form.cancelled", scheduleRefresh));
    } catch {
      // an older host without one of these events keeps the poll fallback
    }
    onCleanup(() => {
      disposed = true;
      pendingRefresh = false;
      clearInterval(timer);
      if (debounce !== undefined) clearTimeout(debounce);
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // best-effort cleanup
        }
      }
    });
  });

  // Merged descendant rows (active by start time descending, then past by
  // finish time descending), with each row's pending permission/form ask
  // overlaid as a waiting status and its reason.
  const children = createMemo<SectionRow[]>(() =>
    applyAsks(rows(), askReasons())
  );

  // Single-line task label for a child row, from the child session's title
  // alone (no transcript fetch). Upstream titles a child "@<agent> subagent
  // <task>"; that prefix is stripped case-insensitively so the row shows the
  // task, and an absent or prefix-only title degrades to "Child session".
  function taskLabel(row: SubagentRow): string {
    const title = typeof row.title === "string" ? row.title.trim() : "";
    if (!title) return "Child session";
    const agent =
      typeof row.agent === "string" && row.agent ? row.agent : "";
    if (agent) {
      const prefix = "@" + agent + " subagent";
      if (title.toLowerCase().startsWith(prefix.toLowerCase())) {
        // Strip one separating ":" or "-" so "@analyst subagent: find X"
        // renders "find X" rather than ": find X".
        const rest = title
          .slice(prefix.length)
          .trim()
          .replace(/^[:\-]\s*/, "")
          .trim();
        return rest || "Child session";
      }
    }
    return title;
  }

  // Two single-line rows per child, rendered as a run of entries:
  //   line 1: an optional leading ">" for the open session in a child view, the
  //           status bullet ("*" running/waiting, "-" idle), the muted
  //           "waiting" token for a waiting child, bold agent, task label,
  //           one gap column between each
  //   line 2: 3-space indent, then either the waiting reason ("waiting: <ask>",
  //           or "waiting for background work") or the short "id#variant"
  //           model tail, usage (percent-of-context, or the token count when
  //           the limit is unknown), and cost
  // Every text is cut to the measured sidebar width and never wraps. Line 1's
  // task label gets the width left after the leading marker, the 1-column
  // bullet, its gap, the waiting token and its gap when present, the agent
  // name, and the agent-to-label gap, so the label carries the ellipsis when
  // space runs out. Line 2 caps the model label first, so the usage and cost
  // columns stay visible on a narrow sidebar.
  function linesFor(row: SectionRow): {
    bullet: string;
    waiting: boolean;
    agent: string;
    title: string;
    line2: string;
    running: boolean;
    current: boolean;
  } {
    const running = row.status === "running";
    const waiting = row.status === "waiting";
    const current = row.sessionID === props.sessionID;
    const id = row.sessionID;
    const liveEntry = live().get(id);
    const detail = sessionInfo().get(id);
    const agent =
      typeof row.agent === "string" && row.agent ? row.agent : "subagent";
    // Line 2 shows the short "id#variant" tail (the footer's form) rather than
    // the display name, so a narrow model column can only cut the id and never
    // the variant; the display name remains the fallback when there is no id.
    const ref = liveEntry?.modelRef ?? detail?.model;
    const model = resolveModel(context, ref);
    // Running children use the poll's newest-assistant-message tokens; until the
    // first poll result arrives they also use the one-shot cached fetch as a
    // warm-up. Finished children use the shared cache, which the poll kept
    // updated while they ran (or the one-shot fetch if they finished at load).
    // The fetched session total is only the fallback when no message tokens are
    // obtainable.
    const tokens = running
      ? (liveEntry?.tokens ?? ensureFinishedTokens(id) ?? detail?.tokens)
      : (ensureFinishedTokens(id) ?? detail?.tokens);
    const max = usableWidth(width());
    // Stage 1 of line 2: the model label may take at most ~45% of the width,
    // so the usage and cost columns survive.
    const modelMax = Math.max(10, Math.floor(width() * 0.45));
    const bullet = running || waiting ? "*" : "-";
    // A waiting child keeps the running bullet and carries a literal token
    // between the bullet and the agent name: 7 columns plus its gap column come
    // out of the task label's width. The leading ">" marker (current view in a
    // child session) costs one more column plus its gap.
    const markerWidth = (waiting ? 8 : 0) + (current ? 2 : 0);
    const title = truncate(
      taskLabel(row),
      Math.max(0, max - agent.length - 3 - markerWidth)
    );
    const reason =
      typeof row.reason === "string" ? row.reason.trim() : "";
    const line2 = waiting
      ? truncate(
          "   " + (reason ? "waiting: " + reason : "waiting for background work"),
          max
        )
      : truncate(
          "   " +
            (formatModelLabel(ref, modelMax) ||
              truncate(model.label, modelMax)) +
            "  " +
            usageText(tokens, model.contextLimit) +
            "  " +
            costText(liveEntry?.cost ?? detail?.cost ?? 0),
          max
        );
    return {
      bullet,
      waiting,
      agent,
      title,
      line2,
      running,
      current,
    };
  }

  // Active entries first (running, then waiting), then the done group; rows()
  // is already ordered by the server, so this stable split never re-sorts and
  // the done rows stay most recently finished first.
  const split = createMemo(() => splitRows(children()));
  const activeRows = createMemo<SubagentRow[]>(() => split().active);
  const pastRows = createMemo<SubagentRow[]>(() => split().past);
  const activeCount = () => activeRows().length;
  const pastCount = () => pastRows().length;
  const totalCount = () => children().length;

  // One entry block: no margin of its own (the only gap is the single spacer
  // between the active and past groups). In a child session view the row of the
  // open session is marked with a leading ">" (its agent name is already bold).
  // A child/subagent session is not tab-openable (tabs are root-session tabs
  // only), so a click navigates instead; best-effort and silent.
  function entry(info: SectionRow) {
    const row = createMemo(() => linesFor(info));
    // Active rows (running and waiting) use the base text color; the waiting
    // token itself stays muted, and idle rows are muted throughout.
    const fg = () =>
      row().running || row().waiting
        ? context.theme.text.base
        : context.theme.text.muted;
    return (
      <box
        flexDirection="column"
        onMouseDown={() => {
          try {
            context.ui.router.navigate({
              type: "session",
              sessionID: info.sessionID,
            });
          } catch {
            // navigation is best-effort
          }
        }}
      >
        <box flexDirection="row" gap={1}>
          <Show when={row().current}>
            <text fg={fg()} wrapMode="none" truncate>
              {">"}
            </text>
          </Show>
          <text fg={fg()} wrapMode="none" truncate>
            {row().bullet}
          </text>
          <Show when={row().waiting}>
            <text fg={context.theme.text.muted} wrapMode="none" truncate>
              waiting
            </text>
          </Show>
          <text fg={fg()} wrapMode="none" truncate>
            <b>{row().agent}</b>
          </text>
          <text fg={fg()} wrapMode="none" truncate>
            {row().title}
          </text>
        </box>
        <text fg={context.theme.text.muted} wrapMode="none" truncate>
          {row().line2}
        </text>
      </box>
    );
  }

  // Rendered content height and capped viewport, from the pure helpers in
  // rows.ts. Collapsed shows the active rows plus the control line and caps at
  // 3 to 10 two-line rows (30% of the terminal); expanded adds the separator
  // and the past rows and may grow to 60% of the terminal, never shrinking
  // below the collapsed viewport. The height is derived from the terminal, not
  // from this box (whose height is whatever it laid out to), so the cap does
  // not chase itself. The scrollbar is the built-in vertical one, which the
  // scrollbox shows only while the content is taller than the viewport.
  const terminalHeight = () => context.renderer?.terminalHeight ?? 40;
  const contentHeight = () =>
    contentLines(activeCount(), pastCount(), view.showPast);
  const viewportHeight = () =>
    viewportLines(contentHeight(), view.showPast, terminalHeight());

  // Every child is rendered, but only the row list scrolls: the rows and the
  // past control sit inside a bounded inner scrollbox (30% of the terminal
  // collapsed, up to 60% expanded) so the outer sidebar keeps its own height
  // instead of growing with the child count. The header stays fixed outside
  // the scrollbox. The inner box is not focusable, so focus stays with
  // the outer sidebar and its j/k keys, and a wheel event is stopped only while
  // the inner list still has room to move; at the top and bottom edges the
  // outer sidebar scrolls instead. The scrollbar is the built-in vertical one:
  // it stays hidden while scrollSize <= viewportSize (the overflow-only case)
  // and is pinned to one thin column; no numeric indicator is drawn.
  return (
    <Show when={totalCount() > 0}>
      <box
        ref={(el) => {
          rootBox = el;
        }}
        onSizeChange={function () {
          // The handler runs with `this` bound to the renderable, so the
          // freshly laid-out width is read here (a stale width would let a row
          // wrap and push the next row down).
          const measured = this.width;
          if (typeof measured === "number" && measured > 0) setWidth(measured);
        }}
      >
        <box
          flexDirection="row"
          gap={1}
          onMouseDown={() => {
            if (totalCount() <= 2) return;
            void updateView((draft) => {
              draft.open = !draft.open;
            });
          }}
        >
          <Show when={totalCount() > 2}>
            <text fg={context.theme.text.base} wrapMode="none" truncate>
              {view.open ? "\u25bc" : "\u25b6"}
            </text>
          </Show>
          <text fg={context.theme.text.base} wrapMode="none" truncate>
            <b>{"Subagents (" + activeCount() + ")"}</b>
          </text>
        </box>
        <Show when={totalCount() <= 2 || view.open}>
          <scrollbox
            maxHeight={viewportHeight()}
            scrollY
            scrollX={false}
            focusable={false}
            scrollbarOptions={{ showArrows: false, width: 1 }}
            onMouseScroll={function (event) {
              if (event.type !== "scroll") return;
              const room = this.scrollHeight - this.viewport.height;
              if (room <= 0) return;
              const dir = event.scroll?.direction;
              if (
                (dir === "down" && this.scrollTop < room) ||
                (dir === "up" && this.scrollTop > 0)
              ) {
                event.stopPropagation();
              }
            }}
          >
            <For each={activeRows()}>{(info) => entry(info)}</For>
            <Show when={pastCount() > 0}>
              <box
                flexDirection="row"
                onMouseDown={(event) => {
                  // The control sits between the two row groups inside the
                  // scrollbox, so it only toggles the past group: it never
                  // navigates to a row and never collapses the section.
                  event.stopPropagation();
                  void updateView((draft) => {
                    draft.showPast = !draft.showPast;
                  });
                }}
              >
                <text fg={context.theme.text.muted} wrapMode="none" truncate>
                  {view.showPast ? "- hide past" : pastLabel(pastCount())}
                </text>
              </box>
            </Show>
            <Show when={view.showPast}>
              <Show when={pastCount() > 0}>
                <box height={1} />
              </Show>
              <For each={pastRows()}>{(info) => entry(info)}</For>
            </Show>
          </scrollbox>
        </Show>
      </box>
    </Show>
  );
}

// The background footer: one muted line above the composer in both the main
// and a child session view (the session.composer.top slot), showing the
// session's first still-running background job with a "+N" count of the
// others. A subagent job also shows its child's model (short "#variant" tail)
// and opens the child session on click; a blank spacer line keeps the text
// clear of the composer. Polls subagents.background every 1000 ms; renders
// nothing at all (no spacer) when the session has no background work, the
// server half is not registered, or the call fails (fail-soft). The measured
// slot width caps the line, never above MAX_BACKGROUND_LENGTH columns.
function BackgroundFooter(props: { context: Plugin.Context; sessionID: string }) {
  const context = props.context;
  const rpc = context.client.rpc(Subagents);
  const [entries, setEntries] = createSignal<SubagentBackgroundEntry[]>([]);
  // Child model refs for the subagent jobs on the line, keyed by child session
  // id; re-read from the reactive data store on every poll so the tail never
  // goes stale, and pruned when the job ends.
  const [models, setModels] = createSignal<Map<string, ModelRef>>(new Map());
  const [width, setWidth] = createSignal(MAX_BACKGROUND_LENGTH);
  let refreshing = false;
  let rootBox: BoxRenderable | undefined;

  // Same routing-scope convention as SubagentsSection: the verified routing
  // key is the x-opencode-directory request header.
  function rpcOptions():
    | { headers: { "x-opencode-directory": string } }
    | undefined {
    const directory = context.location?.directory;
    if (typeof directory !== "string" || !directory) return undefined;
    return {
      headers: { "x-opencode-directory": encodeURIComponent(directory) },
    };
  }

  async function refresh(): Promise<void> {
    try {
      const result = (await rpc.background(
        { sessionID: props.sessionID },
        rpcOptions()
      )) as SubagentsBackgroundResult;
      const next = Array.isArray(result?.entries) ? result.entries : [];
      setEntries(next);
      // Re-read every wanted child's model on every poll: the store read is
      // cheap and synchronous, so the tail never goes stale while a job stays
      // on the line. The map is replaced only when a child's id or variant
      // actually changed; children that left the line are dropped.
      const wanted = new Set<string>();
      for (const entry of next) {
        if (
          entry.kind === "subagent" &&
          typeof entry.childSessionID === "string" &&
          entry.childSessionID
        ) {
          wanted.add(entry.childSessionID);
        }
      }
      const nextModels = new Map<string, ModelRef>();
      for (const id of wanted) {
        try {
          const model = context.data.session.get(id)?.model;
          if (model && typeof model.id === "string" && model.id) {
            nextModels.set(id, model);
          }
        } catch {
          // a failed read leaves this child without a tail for one tick
        }
      }
      setModels((prev) => {
        let changed = nextModels.size !== prev.size;
        if (!changed) {
          for (const [id, model] of nextModels) {
            const prior = prev.get(id);
            if (
              !prior ||
              prior.id !== model.id ||
              prior.variant !== model.variant
            ) {
              changed = true;
              break;
            }
          }
        }
        return changed ? nextModels : prev;
      });
    } catch {
      // No server half or a failed call: hide the line.
      setEntries([]);
    }
  }

  function tick(): void {
    if (refreshing) return;
    refreshing = true;
    void refresh().finally(() => {
      refreshing = false;
    });
  }

  onMount(() => {
    const measured = rootBox?.width;
    if (typeof measured === "number" && measured > 0) setWidth(measured);
    tick();
    const timer = setInterval(tick, 1000);
    onCleanup(() => clearInterval(timer));
  });

  // Segments react to entries, width, and the model cache, so a resize or a
  // late model lookup re-truncates without waiting for the next poll.
  const segments = createMemo(() =>
    backgroundSegments(entries(), width(), models())
  );
  // With exactly one subagent job the whole line opens its child; with several
  // jobs only the first entry's own segment is clickable.
  const singleTarget = createMemo(() => backgroundClickTarget(entries()));

  function navigateTo(target: string): void {
    try {
      context.ui.router.navigate({ type: "session", sessionID: target });
    } catch {
      // navigation is best-effort
    }
  }

  return (
    <Show when={segments().length > 0}>
      <box
        flexDirection="column"
        ref={(el) => {
          rootBox = el;
        }}
        onSizeChange={function () {
          const measured = this.width;
          if (typeof measured === "number" && measured > 0) setWidth(measured);
        }}
      >
        <box
          flexDirection="row"
          onMouseDown={
            singleTarget()
              ? () => {
                  const target = singleTarget();
                  if (target) navigateTo(target);
                }
              : undefined
          }
        >
          <For each={segments()}>
            {(segment) => (
              <box
                onMouseDown={
                  singleTarget()
                    ? undefined
                    : () => {
                        const target = segment.target;
                        if (target) navigateTo(target);
                      }
                }
              >
                <text fg={context.theme.text.muted} wrapMode="none" truncate>
                  {segment.text}
                </text>
              </box>
            )}
          </For>
        </box>
        {/* Blank line between the indicator and the composer. */}
        <box height={1} />
      </box>
    </Show>
  );
}

export default Plugin.define({
  id: "subagent-view.tui",
  setup(context) {
    const disposers: Array<() => void> = [];
    try {
      const removeSlot = context.ui.slot({
        append: "sidebar.content",
        render: (props) => (
          <SubagentsSection context={context} sessionID={props.sessionID} />
        ),
      });
      disposers.push(removeSlot);
    } catch (err) {
      degrade("sidebar slot", err);
    }
    // One-line background indicator above the input; renders in both the main
    // and a child session view. An older host without this slot keeps the
    // plugin (and the sidebar section) healthy.
    try {
      const removeFooterSlot = context.ui.slot({
        append: "session.composer.top",
        render: (props) => (
          <BackgroundFooter context={context} sessionID={props.sessionID} />
        ),
      });
      disposers.push(removeFooterSlot);
    } catch (err) {
      degrade("session.composer.top slot", err);
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // best-effort cleanup
        }
      }
    };
  },
});
