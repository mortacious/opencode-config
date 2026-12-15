// profile-switcher: TUI plugin (plugin id "profile-switcher.tui").
//
// - Slash command "/profile" (the TUI keymap layer owns it again): with no
//   argument -> ui.dialog.select over rpc list() (current profile marked),
//   then rpc.set. With "set <name>" or a bare profile name -> rpc.set
//   directly. With "list"/"current" (and malformed text) -> forwarded to the
//   server-owned /profile command, which keeps the parser and one-line reply
//   in one place; with no session route it renders that same pure reply
//   locally. The switch result is toasted with the prefix "Profile switched: "
//   including any fallback substitutions and warnings.
// - Session claiming: this window claims ONLY the sessions currently open as
//   tabs, each tagged with a stable per-plugin-load `window` id and the
//   session's OWN location directory (falling back to this TUI's directory
//   when the session's location is unknown). Every populate replaces this
//   window's claim set on the server, so sessions whose tabs closed are pruned
//   and migration stays scoped to this window; an empty list is a valid
//   refresh. Claiming re-runs
//   debounced when the open-tab set changes, once just before a profile
//   switch, and once (empty) at cleanup. With tabs disabled or unreadable it
//   falls back to the reactive session list.
// - Profile indicator slots: "sidebar.content" (session-gated) and
//   "home.footer" (startup/home screen, session-less) both render
//   "Profile: <active>", initialized from rpc current() and kept live by
//   subscribing to the rpc "changed" event, applied only for events from this
//   window's location; the subscription and both slots are unsubscribed in
//   cleanup.
// - Active snapshot refresh: one refreshCurrent() helper re-reads rpc current()
//   from the mount, the rpc "changed" event, and a debounced listener on core
//   agent changes (agent.updated / agent.created) plus an always-running 2s
//   poll, so a switch made by another plugin (role-dispatch's /roles) updates
//   this sidebar without a restart.
//
// Resilience: plugin setup runs OUTSIDE the host's Solid component tree, so
// context.keymap.layer() cannot be called directly (it resolves a
// Keymap.Provider from the owning component and throws otherwise). The keymap
// layer is therefore created inside an always-mounted "app" slot's component
// via onMount. Every registration is individually guarded: a failure degrades
// that one piece (logged, no throw) instead of killing the whole plugin, and
// the sidebar slot + rpc subscription still register.
//
// The shared Profile RPC definition is imported from ./rpc.ts. JSON Schema
// RPC values surface as `unknown`, so the result interfaces exported by
// ./rpc.ts are used to narrow them.
//
// All files ASCII only.

import { createEffect, createSignal, For, onMount, Show } from "solid-js";

import { Plugin } from "@opencode/plugin/tui";
import type { BoxRenderable } from "@opentui/core";

import {
  Profile,
  type ProfileAgentModelEntry,
  type ProfileAgentRoleEntry,
  type ProfileCurrentResult,
  type ProfileListResult,
  type ProfileSetResult,
  type ProfileRoleModelEntry,
} from "./rpc.js";
import { sidebarTable } from "./roles-view.js";
import { runProfileCommand, type ProfileCommandDeps } from "./command.js";
import { routeProfileSlash } from "./slash.js";

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function degrade(what: string, err: unknown): void {
  // Never surface the raw host error text here: a missing keymap provider must
  // not reintroduce its literal message into opencode logs.
  console.warn(
    "[profile-switcher.tui] " + what + " unavailable: " + errorText(err)
  );
}

// The sidebar.content slot is 37 columns wide in opencode v2.3.2. Its render
// input carries no width, so this is the value used until the root box's
// layout measurement lands.
const SIDEBAR_WIDTH_FALLBACK = 37;

// Debounce for the reactive open-tab reclaim (see registerTabsReclaim).
const TAB_RECLAIM_DEBOUNCE_MS = 300;

// Debounce for the core agent-change refresh: one switch updates several
// agents in a burst, so the listener coalesces them into one rpc current().
const AGENT_REFRESH_DEBOUNCE_MS = 150;

// Guaranteed refresh cadence: the poll runs even when the core agent events
// are available, because a missed event must still converge.
const AGENT_REFRESH_POLL_MS = 2000;

// Structured ModelRef -> the normalized "providerID/id#variant" ref string the
// server tracker uses; the "default" variant is dropped. Undefined when the
// ref is missing providerID or id (un-serializable).
function serializeModel(model: unknown): string | undefined {
  if (!model || typeof model !== "object") return undefined;
  const m = model as { providerID?: unknown; id?: unknown; variant?: unknown };
  if (typeof m.providerID !== "string" || typeof m.id !== "string") {
    return undefined;
  }
  return (
    m.providerID +
    "/" +
    m.id +
    (typeof m.variant === "string" && m.variant && m.variant !== "default"
      ? "#" + m.variant
      : "")
  );
}

interface PopulateEntry {
  sessionID: string;
  agent?: string;
  model?: string;
  parentID?: string;
  // The SESSION's own directory (from session.get), so the server routes the
  // seed to the plugin instance that owns that location. Falls back to this
  // TUI's directory only when the session's own location is unknown. Absent
  // in a degenerate context with neither.
  location?: string;
  // This window's stable claim id (see windowID): the server replaces this
  // window's whole claim set per populate, which is what prunes closed tabs.
  window: string;
}

interface SessionInfoLike {
  id?: unknown;
  agent?: unknown;
  model?: unknown;
  parentID?: unknown;
  time?: { archived?: unknown };
  location?: { directory?: unknown };
}

export default Plugin.define({
  id: "profile-switcher.tui",
  async setup(context) {
    const disposers: Array<() => void> = [];
    let keymapRegistered = false;

    const [active, setActive] = createSignal("default");
    const [agents, setAgents] = createSignal<ProfileAgentModelEntry[]>([]);
    // The active profile's authored role rows, empty when the profile authors
    // no readable roles.json (the legacy per-agent fallback).
    const [roles, setRoles] = createSignal<ProfileRoleModelEntry[]>([]);
    // The role table's supporting lines: the agent -> role defaults and the
    // escalation ladder. Empty when the profile authors no roles.json.
    const [agentRoles, setAgentRoles] = createSignal<ProfileAgentRoleEntry[]>([]);
    const [escalation, setEscalation] = createSignal<string[]>([]);

    const rpc = context.client.rpc(Profile);

    // Per-call location scope for EVERY Profile RPC. The generated client
    // forwards caller-supplied routing verbatim, and the live-verified routing
    // key is the `x-opencode-directory` request header: an
    // `opencode api ... -H 'x-opencode-directory: %2Ftmp'` call is served by
    // the /tmp instance while an un-scoped one is served by the default
    // instance. The client's typed `location?: { directory }` option was
    // verified to serialize instead to the `location[directory]` QUERY PARAM -
    // a different shape from the verified header - so it is deliberately NOT
    // sent; the header is. Unknown TUI directory -> undefined -> today's
    // un-scoped call.
    function rpcOptions():
      | { headers: { "x-opencode-directory": string } }
      | undefined {
      const directory = context.location?.directory;
      if (typeof directory !== "string" || !directory) return undefined;
      return {
        headers: { "x-opencode-directory": encodeURIComponent(directory) },
      };
    }

    // The one active-snapshot refresh path: fetch rpc current() and apply all
    // five signals. Throws only on an RPC failure; each caller owns its error
    // policy (the mount toasts, background refreshes stay silent).
    async function refreshCurrent(): Promise<void> {
      const current = (await rpc.current(
        {},
        rpcOptions()
      )) as ProfileCurrentResult;
      setActive(current.active);
      setAgents(current.agents ?? []);
      setRoles(current.roles ?? []);
      setAgentRoles(current.agentRoles ?? []);
      setEscalation(current.escalation ?? []);
    }

    // Best-effort refresh of the TUI's own per-location agent-model cache. The
    // core TUI derives each new session's model from this cache, which it
    // refreshes only on an `agent.updated` event that carries a location; the
    // profile transform's events carry none, so without this a switch leaves
    // the TUI serving stale models to newly created sessions. Never throws.
    async function refreshAgentCache(): Promise<void> {
      try {
        const directory = context.location?.directory;
        if (typeof directory !== "string" || !directory) return;
        const collection = context.data?.location?.agent;
        if (!collection) return;
        collection.invalidate({ directory });
        await collection.sync({ directory });
      } catch (err) {
        degrade("agent cache refresh", err);
      }
    }

    // Stable claim id for THIS plugin load (one TUI window): random ASCII
    // matching the server's window schema ^[A-Za-z0-9_-]{1,64}$. crypto is the
    // preferred entropy source; the fallback is still ASCII and unique enough
    // for a single process.
    const windowID = (() => {
      try {
        const id = crypto.randomUUID().replace(/-/g, "");
        if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) return id;
      } catch {
        // fall through to the entropy fallback
      }
      let id = "";
      for (let index = 0; index < 32; index++) {
        id += Math.floor(Math.random() * 36).toString(36);
      }
      return id;
    })();

    // Candidate session ids for this window's claim. The open session tabs are
    // authoritative; when tabs are disabled or the tab read fails, fall back
    // to the reactive data store's session list (best-effort), keeping only
    // sessions that live in this TUI's own directory when that is known.
    // Throws only when NEITHER source is readable - the caller then skips the
    // populate rather than sending an empty list, which would drop live
    // claims.
    function collectCandidateSessionIDs(
      ownDirectory: string | undefined
    ): string[] {
      let tabsEnabled = false;
      try {
        tabsEnabled = context.ui.tabs.enabled();
      } catch {
        tabsEnabled = false;
      }
      if (tabsEnabled) {
        try {
          const ids: string[] = [];
          for (const tab of context.ui.tabs.list()) {
            if (typeof tab?.sessionID === "string") ids.push(tab.sessionID);
          }
          return ids;
        } catch {
          // The reactive fallback below covers an unreadable tab list.
        }
      }
      const ids: string[] = [];
      for (const info of context.data.session.list()) {
        if (typeof info?.id !== "string") continue;
        // The fallback source is the GLOBAL session list, not this window's
        // tabs. When this TUI's directory is known, keep only sessions whose
        // OWN location directory equals it; lenient when the session's own
        // directory is unknown (accept). Unknown TUI directory -> the prior
        // unfiltered behavior.
        if (ownDirectory !== undefined) {
          const sessionDirectory = info.location?.directory;
          if (
            typeof sessionDirectory === "string" &&
            sessionDirectory !== ownDirectory
          ) {
            continue;
          }
        }
        ids.push(info.id);
      }
      return ids;
    }

    // Claim only the sessions open as tabs in THIS window. Every call replaces
    // this window's claim set on the server, so an empty list is a meaningful
    // refresh that prunes sessions whose tabs closed. Returns true when a
    // populate call was issued (even with zero entries); false when a
    // transient failure prevented assembling a candidate list at all, in
    // which case no populate is sent so live claims are not wiped. Never
    // throws.
    async function populateTracker(): Promise<boolean> {
      try {
        const directory = context.location?.directory;
        const ownDirectory =
          typeof directory === "string" && directory ? directory : undefined;
        let candidateIDs: string[];
        try {
          candidateIDs = collectCandidateSessionIDs(ownDirectory);
        } catch {
          // Nothing was assembled: a spurious empty populate here would drop
          // this window's live claims.
          return false;
        }
        const entries: PopulateEntry[] = [];
        const seen = new Set<string>();
        for (const id of candidateIDs) {
          if (entries.length >= 200) break;
          if (seen.has(id)) continue;
          seen.add(id);
          try {
            // One session.get per candidate resolves the authoritative
            // agent/model/parentID/archived state.
            const info = (await context.client.session.get({
              sessionID: id,
            })) as SessionInfoLike;
            if (info?.time?.archived !== undefined) continue;
            // Children never migrate: excluded from claiming.
            if (typeof info.parentID === "string" && info.parentID) continue;
            const model = serializeModel(info?.model);
            if (model === undefined) continue;
            const sessionDirectory = info?.location?.directory;
            const entry: PopulateEntry = {
              sessionID: id,
              model,
              window: windowID,
            };
            if (typeof info.agent === "string") entry.agent = info.agent;
            // Stamp the SESSION's OWN directory so the server routes the seed
            // to the instance that owns it; fall back to this TUI's directory
            // only when the session's own location is unknown.
            if (typeof sessionDirectory === "string" && sessionDirectory) {
              entry.location = sessionDirectory;
            } else if (ownDirectory !== undefined) {
              entry.location = ownDirectory;
            }
            entries.push(entry);
          } catch {
            // skip this entry only
          }
        }
        try {
          // The populate input schema caps sessions at 200. Always carry the
          // top-level window so even an empty refresh replaces this window's
          // claim set (prunes closed tabs); the top-level location routes it to
          // the instance owning this directory when the context knows it.
          await rpc.populate(
            {
              sessions: entries.slice(0, 200),
              window: windowID,
              ...(ownDirectory !== undefined
                ? { location: ownDirectory }
                : {}),
            },
            rpcOptions()
          );
          return true;
        } catch {
          // populate is best-effort; never break setup
          return false;
        }
      } catch {
        // never throw out of populateTracker
        return false;
      }
    }
    void populateTracker();

    try {
      await refreshCurrent();
      // A window opened while another window already switched (or launched
      // with `oc <profile>`) starts with a stale cache; refresh it once here
      // so its first new session sees the active profile's models.
      void refreshAgentCache();
    } catch (err) {
      context.ui.toast.show({
        message:
          "profile-switcher: cannot read active profile: " + errorText(err),
        variant: "error",
      });
    }

    try {
      const unsubscribe = rpc.events.on("changed", (event) => {
        // Follow only switches originating from this window's location; a
        // foreign window's switch must not update this sidebar. Lenient when
        // this context has no directory.
        const ownDirectory = context.location?.directory;
        const eventDirectory = event.location?.directory;
        // Lenient like the server's locationMismatch: skip only when BOTH
        // sides name a directory and they differ; a directory-less event
        // applies.
        if (
          ownDirectory !== undefined &&
          eventDirectory !== undefined &&
          eventDirectory !== ownDirectory
        ) {
          return;
        }
        // The event only says "something changed"; rpc current() is the
        // authoritative snapshot (and the same path the mount uses), so
        // re-read it instead of trusting the payload shape.
        void refreshCurrent().catch(() => {
          // best-effort: keep the last known snapshot
        });
        // A sibling window in the SAME location just switched; this window's
        // TUI agent cache is equally stale, so refresh it too (fire-and-forget:
        // the handler must not block the event bus).
        void refreshAgentCache();
      });
      disposers.push(unsubscribe);
    } catch (err) {
      degrade("changed subscription", err);
    }

    // Core agent-model changes are the second refresh source: a switch made by
    // another plugin (role-dispatch's /roles) updates the active record and the
    // agent models but never emits profile-switcher's "changed" event, so this
    // sidebar would keep the old profile's rows. Any core agent update re-reads
    // the active snapshot through the same rpc current() path, debounced to
    // coalesce a switch's burst of updates. The handler runs on the host event
    // bus and must never throw.
    let agentRefreshDisposed = false;
    let agentRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    function scheduleCurrentRefresh(): void {
      if (agentRefreshDisposed) return;
      if (agentRefreshTimer !== undefined) clearTimeout(agentRefreshTimer);
      agentRefreshTimer = setTimeout(() => {
        agentRefreshTimer = undefined;
        if (agentRefreshDisposed) return;
        void refreshCurrent().catch(() => {
          // best-effort: keep the last known snapshot
        });
      }, AGENT_REFRESH_DEBOUNCE_MS);
    }
    disposers.push(() => {
      agentRefreshDisposed = true;
      if (agentRefreshTimer !== undefined) clearTimeout(agentRefreshTimer);
      agentRefreshTimer = undefined;
    });

    // Subscribe to each agent event independently for immediacy. The 2s poll
    // below still runs ALWAYS: a missed event (no data bus, a partial
    // subscription, a switch whose agent update never fires) must not leave
    // the sidebar stale, so the poll is a guarantee, not a fallback.
    try {
      if (!context.data) throw new Error("no data bus");
      const subscribe = context.data.on.bind(context.data) as unknown as (
        type: string,
        handler: () => void
      ) => () => void;
      try {
        disposers.push(subscribe("agent.updated", scheduleCurrentRefresh));
      } catch (err) {
        degrade("agent.updated subscription", err);
      }
      try {
        disposers.push(subscribe("agent.created", scheduleCurrentRefresh));
      } catch (err) {
        degrade("agent.created subscription", err);
      }
    } catch (err) {
      degrade("agent change subscription", err);
    }

    // Exactly one interval per plugin load; the disposed flag is set by the
    // disposer registered above, so a tick racing cleanup does nothing.
    const poll = setInterval(() => {
      if (agentRefreshDisposed) return;
      void refreshCurrent().catch(() => {
        // best-effort: keep the last known snapshot
      });
    }, AGENT_REFRESH_POLL_MS);
    disposers.push(() => clearInterval(poll));

    async function switchTo(name: string): Promise<void> {
      try {
        // Fresh claims for this window right before the switch: migration is
        // scoped to the sessions this window currently holds. Best effort.
        await populateTracker();
        const result = (await rpc.set(
          { name },
          rpcOptions()
        )) as ProfileSetResult;
        // Apply the result immediately: the location-stamped "changed" event
        // may be filtered or lost, and this window's sidebar must still show
        // the switch. The agent list follows from a background refresh.
        setActive(result.active);
        // The server registry now carries the new models; refresh this TUI's
        // stale per-location agent cache so the next prompt-created session
        // already sees them. Awaited so it lands before the user's next prompt
        // is likely to create a session.
        await refreshAgentCache();
        // Background snapshot refresh is best-effort; the sidebar already
        // shows the switch result above.
        void refreshCurrent().catch(() => {
          // background refresh is best-effort
        });
        let message = "Profile switched: " + result.active;
        const fallbacks = result.applied.filter((entry) => entry.fallback);
        if (fallbacks.length > 0) {
          message +=
            " (fallback: " +
            fallbacks
              .map((entry) => entry.agent + " -> " + entry.model)
              .join(", ") +
            ")";
        }
        if (result.warnings.length > 0) {
          message += "; warnings: " + result.warnings.join("; ");
        }
        context.ui.toast.show({
          message,
          variant: result.warnings.length > 0 ? "warning" : "success",
        });
      } catch (err) {
        context.ui.toast.show({
          message: "Profile switch failed: " + errorText(err),
          variant: "error",
        });
      }
    }

    // Local fallback for the forwarded list/current commands when the TUI has
    // no session route to dispatch the server command in. Reuses the same pure
    // parser/formatter as the server; the switch route handles every parsable
    // name, so switchProfile is unreachable here by construction.
    function localCommandDeps(): ProfileCommandDeps {
      return {
        list: async () =>
          (await rpc.list({}, rpcOptions())) as ProfileListResult,
        current: async () =>
          (await rpc.current({}, rpcOptions())) as ProfileCurrentResult,
        switchProfile: async () => {
          throw new Error("unreachable: the switch route handles profile names");
        },
      };
    }

    function registerKeymapLayer(): void {
      if (keymapRegistered) return;
      try {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "profile-switcher.switch",
              title: "Switch opencode profile",
              group: "Profile",
              palette: true,
              // The TUI owns the interactive slash again. It runs before the
              // server-owned command (upstream argumentSlash), so /profile
              // gets the picker/direct switch here while headless clients keep
              // the server command.
              slash: { name: "profile", arguments: true },
              run: async (input) => {
                const route = routeProfileSlash(input);
                if (route.action === "picker") {
                  try {
                    const list = (await rpc.list(
                      {},
                      rpcOptions()
                    )) as ProfileListResult;
                    const choice = await context.ui.dialog.select({
                      title: "Switch profile",
                      current: list.active,
                      options: list.profiles.map((entry) => ({
                        title: entry.name,
                        value: entry.name,
                      })),
                    });
                    if (choice === undefined) return;
                    await switchTo(choice);
                  } catch (err) {
                    context.ui.toast.show({
                      message: "Profile switch failed: " + errorText(err),
                      variant: "error",
                    });
                  }
                  return;
                }
                if (route.action === "switch") {
                  await switchTo(route.name);
                  return;
                }
                // list/current (and malformed text that should get the usage
                // line): forward the raw text to the server-owned /profile
                // command so parsing and the one-line reply stay in one place.
                // It answers with a synthetic session message. With no session
                // route (home screen) render the same pure command locally.
                let sessionID: string | undefined;
                try {
                  const currentRoute = context.ui.router.current();
                  if (currentRoute.type === "session") {
                    sessionID = currentRoute.sessionID;
                  }
                } catch {
                  sessionID = undefined;
                }
                if (sessionID !== undefined) {
                  try {
                    await context.client.session.command({
                      sessionID,
                      name: "profile",
                      text: route.text,
                    });
                    return;
                  } catch (err) {
                    degrade("profile command forward", err);
                  }
                }
                try {
                  const reply = await runProfileCommand(
                    route.text,
                    localCommandDeps()
                  );
                  context.ui.toast.show({ message: reply, variant: "success" });
                } catch (err) {
                  context.ui.toast.show({
                    message: "Profile command failed: " + errorText(err),
                    variant: "error",
                  });
                }
              },
            },
          ],
        }));
        keymapRegistered = true;
      } catch (err) {
        degrade("/profile command", err);
      }
    }

    // Reactive re-claim: the always-mounted app slot observes the open-tab id
    // set and, when it changes, schedules a debounced fire-and-forget
    // populateTracker() so opening/closing tabs immediately refreshes this
    // window's claims. Registered once; the timer is cleaned up with the slot.
    let tabsReclaimRegistered = false;
    function registerTabsReclaim(): void {
      if (tabsReclaimRegistered) return;
      try {
        let lastTabKey: string | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        createEffect(() => {
          let tabKey = "";
          try {
            // Sorted join = a stable key over the open-tab id SET (tab order
            // does not matter).
            tabKey = context.ui.tabs
              .list()
              .map((tab) => tab.sessionID)
              .sort()
              .join("\n");
          } catch {
            tabKey = "";
          }
          if (lastTabKey === undefined) {
            // First reactive read: the initial populateTracker() already ran
            // during setup, so only later changes schedule a re-claim.
            lastTabKey = tabKey;
            return;
          }
          if (tabKey === lastTabKey) return;
          lastTabKey = tabKey;
          if (timer !== undefined) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = undefined;
            void populateTracker();
          }, TAB_RECLAIM_DEBOUNCE_MS);
        });
        disposers.push(() => {
          if (timer !== undefined) clearTimeout(timer);
          timer = undefined;
        });
        tabsReclaimRegistered = true;
      } catch (err) {
        degrade("tab reclaim effect", err);
      }
    }

    // The always-mounted app slot exists only to run our component body:
    // onMount fires inside the hosted component tree where the keymap
    // provider IS in scope, so the layer can be registered there. The same
    // component registers the reactive open-tab reclaim effect.
    try {
      const removeKeymapSlot = context.ui.slot({
        append: "app",
        render: () => {
          registerTabsReclaim();
          onMount(() => registerKeymapLayer());
          return null;
        },
      });
      disposers.push(removeKeymapSlot);
    } catch (err) {
      degrade("keymap bootstrap slot", err);
    }

    // Collapsible sidebar section: header "Profile: <active> (n)" with an
    // arrow, and (when expanded) the active profile's authored role table
    // (roles.json): one "<role>  <model>" row per role with "unavailable" in
    // place of an empty model, a description line only when the measured width
    // leaves room for one, then the escalation ladder ("a -> b -> c") and one
    // line per agent group ("<agents>: <role>"). A profile that authors no
    // readable role table falls back to one "<agent>  <model>" row per agent.
    // Every line is truncated to the measured width by the row builder.
    // Clicking a role row toggles an expanded view that shows the full model
    // reference (provider included) wrapped to the sidebar width; clicking the
    // expanded row collapses it again.
    // Storage key "sidebar", default collapsed, durable. With no known roles
    // or agents it degrades to the original static "Profile: <active>" line.
    function ProfileSection() {
      const [view, updateView] = context.storage.store("sidebar", {
        initial: { open: false },
      });
      // Measured width of this section inside the sidebar.content slot,
      // updated by the root box's onSizeChange and seeded once from the ref on
      // mount. 37 (the v2.3.2 slot width) until the first real measurement.
      const [width, setWidth] = createSignal(SIDEBAR_WIDTH_FALLBACK);
      // Per-row expanded state keyed by the row's stable key: clicking a role
      // row reveals its full model reference, clicking again collapses it.
      const [expandedRows, setExpandedRows] = createSignal<
        Record<string, boolean>
      >({});
      function toggleRow(key: string): void {
        try {
          setExpandedRows((prev) => {
            const next: Record<string, boolean> = { ...prev };
            if (next[key]) delete next[key];
            else next[key] = true;
            return next;
          });
        } catch {
          // toggle is best-effort: never break the sidebar
        }
      }
      let rootBox: BoxRenderable | undefined;
      onMount(() => {
        // The layout is resolved by mount time; onSizeChange covers later
        // resizes. A zero width keeps the 37-column fallback.
        const measured = rootBox?.width;
        if (typeof measured === "number" && measured > 0) setWidth(measured);
      });
      // Single source of the rendered rows, header count, escalation line,
      // and agent groups. The bundle exists only when the active profile
      // authors a readable roles.json; otherwise the table carries the legacy
      // agent -> model rows. The width-aware row builder truncates every line.
      function table() {
        return sidebarTable(
          roles().length > 0
            ? {
                roles: roles(),
                agentRoles: agentRoles(),
                escalation: escalation(),
              }
            : undefined,
          agents(),
          width()
        );
      }
      return (
        <Show
          when={table().rows.length > 0}
          fallback={
            <text fg={context.theme.text.base} wrapMode="none" truncate>
              Profile: {active()}
            </text>
          }
        >
          <box
            ref={(el) => {
              rootBox = el;
            }}
            onSizeChange={function () {
              // The handler runs with `this` bound to the renderable, so the
              // freshly laid-out width is read here (a stale width would let a
              // row wrap and push the next row down).
              const measured = this.width;
              if (typeof measured === "number" && measured > 0) {
                setWidth(measured);
              }
            }}
          >
            <box
              flexDirection="row"
              gap={1}
              onMouseDown={() => {
                try {
                  void updateView((draft) => {
                    draft.open = !draft.open;
                  });
                } catch {
                  // toggle is best-effort: never break the sidebar
                }
              }}
            >
              <text fg={context.theme.text.base} wrapMode="none" truncate>
                {view.open ? "\u25bc" : "\u25b6"}
              </text>
              <text fg={context.theme.text.base} wrapMode="none" truncate>
                <b>
                  {"Profile: " + active() + " (" + table().count + ")"}
                </b>
              </text>
            </box>
            <Show when={view.open}>
              <For each={table().rows}>
                {(row) => (
                  <box
                    flexDirection="column"
                    onMouseDown={() => {
                      toggleRow(row.key);
                    }}
                  >
                    <box flexDirection="row">
                      <text
                        fg={context.theme.text.muted}
                        wrapMode="none"
                        truncate
                      >
                        {"- "}
                      </text>
                      <text
                        fg={context.theme.text.base}
                        wrapMode="none"
                        truncate
                      >
                        <b>{row.role}</b>
                      </text>
                      <text
                        fg={context.theme.text.muted}
                        wrapMode="none"
                        truncate
                      >
                        {"  " + row.model}
                      </text>
                    </box>
                    <Show when={expandedRows()[row.key]}>
                      <For each={row.fullModelLines}>
                        {(line) => (
                          <text
                            fg={context.theme.text.muted}
                            wrapMode="none"
                            truncate
                          >
                            {line}
                          </text>
                        )}
                      </For>
                    </Show>
                    <Show when={row.description !== undefined}>
                      <text
                        fg={context.theme.text.muted}
                        wrapMode="none"
                        truncate
                      >
                        {"  " + (row.description ?? "")}
                      </text>
                    </Show>
                  </box>
                )}
              </For>
              <Show when={table().escalation !== undefined}>
                <text fg={context.theme.text.muted} wrapMode="none" truncate>
                  {table().escalation ?? ""}
                </text>
              </Show>
              <For each={table().groups}>
                {(line) => (
                  <text fg={context.theme.text.muted} wrapMode="none" truncate>
                    {line}
                  </text>
                )}
              </For>
            </Show>
          </box>
        </Show>
      );
    }

    try {
      const removeSlot = context.ui.slot({
        append: "sidebar.content",
        render: () => <ProfileSection />,
      });
      disposers.push(removeSlot);
    } catch (err) {
      degrade("sidebar slot", err);
    }

    // The home.footer slot is session-less, so it is a passive,
    // name-only reminder of the active profile on the startup/home screen:
    // a static "Profile: <active>" line, with no agent list and no
    // expand/collapse. Sessions get the full detail view in the sidebar
    // (sidebar.content / ProfileSection), which shares its own expand state;
    // this slot must not claim that storage or toggle state. Registered and
    // degraded independently so a failure here never breaks the sidebar claim
    // above.
    try {
      const removeHomeSlot = context.ui.slot({
        append: "home.footer",
        render: () => (
          <text fg={context.theme.text.base}>Profile: {active()}</text>
        ),
      });
      disposers.push(removeHomeSlot);
    } catch (err) {
      degrade("home footer slot", err);
    }

    // No post-setup "not registered" warning here: keymap registration is
    // deferred to this slot's onMount (see above), so at setup time the flag
    // is legitimately still false; a failure is reported by degrade() from
    // registerKeymapLayer's own try/catch.

    return () => {
      // Best-effort final claim refresh for this window id: zero sessions with
      // this window id and (when known) this directory, so a closed/reloaded
      // window stops holding claims. Fire-and-forget: never awaited, never
      // throws.
      const directory = context.location?.directory;
      try {
        void rpc
          .populate(
            {
              sessions: [],
              window: windowID,
              ...(typeof directory === "string" && directory
                ? { location: directory }
                : {}),
            },
            rpcOptions()
          )
          .catch(() => {
            // cleanup must never reject
          });
      } catch {
        // never break cleanup
      }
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
