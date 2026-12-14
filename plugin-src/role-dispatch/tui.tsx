// role-dispatch TUI plugin: the roles slash command.
//
// Default command name is "roles"; the TUI option `command` overrides it when
// the host supplies one (options can arrive through a cli.json entry and may
// be absent). No arguments opens the profile picker; list and current render
// text; use <name> or a bare name switches through the server roles RPC.
//
// The keymap layer must be created inside the host's component tree, so the
// registration runs in an always-mounted "app" slot via onMount, the same
// mechanism as the live profile TUI. Every piece is fail-soft: a missing
// picker degrades to the text list, and a missing command surface degrades to
// one logged warning instead of a setup failure.
//
// The server switch persists and migrates; this half only calls the RPC,
// refreshes the TUI's per-location agent-model cache (so newly created
// sessions pick up the new default-agent model), and reports the result. The
// current session's composer model line follows the server's session model
// switch and its session events; no client-side model write happens here.

import { onMount } from "solid-js";
import { Plugin } from "@opencode/plugin/tui";

import {
  formatProfilePickList,
  formatRolesList,
  parseRolesCommand,
} from "./src/command.js";
import { ROLES_RPC } from "./src/rpc.js";

interface RolesList {
  profiles: string[];
  active: string | null;
}

interface RolesProfile {
  name?: string;
  defaultRole?: string;
  roles?: Record<string, unknown>;
}

interface RolesCurrent {
  active: string | null;
  profile?: RolesProfile;
}

interface AgentUpdated {
  agent: string;
  model: string;
  source: string;
}

interface RolesUseReport {
  name: string;
  profileName: string;
  agentUpdated: AgentUpdated | null;
  migrated: number;
  skipped: number;
  failed: number;
  errors: string[];
}

interface RpcCallOptions {
  headers?: Record<string, string>;
}

interface RolesRpc {
  list: (input: Record<string, unknown>, options?: RpcCallOptions) => Promise<RolesList>;
  current: (
    input: Record<string, unknown>,
    options?: RpcCallOptions,
  ) => Promise<RolesCurrent>;
  use: (
    input: { name: string; directory?: string },
    options?: RpcCallOptions,
  ) => Promise<RolesUseReport>;
}

type RolesCommand =
  | { kind: "pick" }
  | { kind: "list" }
  | { kind: "current" }
  | { kind: "use"; name: string }
  | { kind: "error"; message: string; names?: string[] };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default Plugin.define({
  id: "role-dispatch.tui",
  async setup(context) {
    let warned = false;
    function warnOnce(message: string): void {
      if (warned) return;
      warned = true;
      console.warn("[role-dispatch.tui] " + message);
    }

    const configured = context.options ? context.options.command : undefined;
    const commandName = (() => {
      if (typeof configured !== "string") return "roles";
      const name = configured.trim().replace(/^\/+/, "");
      return /^[A-Za-z0-9_-]+$/.test(name) ? name : "roles";
    })();

    // The shared server contract is a plain JSON-schema definition; the
    // generated client's portable-definition type is narrower than the JS
    // module's inferred type, so bridge the two here (runtime shape is the
    // same definition the server registers).
    const rpc = context.client.rpc(ROLES_RPC as never) as unknown as RolesRpc;

    // Routing key verified for this host: the directory travels as the
    // x-opencode-directory header, not as the typed location option.
    function rpcOptions(): RpcCallOptions | undefined {
      const directory = context.location?.directory;
      if (typeof directory !== "string" || directory === "") return undefined;
      return { headers: { "x-opencode-directory": encodeURIComponent(directory) } };
    }

    function toast(
      message: string,
      variant: "success" | "warning" | "error" = "success",
    ): void {
      try {
        context.ui.toast.show({ message, variant });
      } catch (error) {
        warnOnce("toast unavailable: " + errorText(error));
      }
    }

    // The TUI keeps its own per-location agent-model cache. The server switch
    // updates the registry, but the TUI only refreshes that cache on an
    // agent.updated event carrying a location, so refresh it explicitly here.
    async function refreshAgentCache(): Promise<void> {
      try {
        const directory = context.location?.directory;
        if (typeof directory !== "string" || directory === "") return;
        const data = context.data as unknown as {
          location?: {
            agent?: {
              invalidate?: (input: { directory: string }) => void;
              sync?: (input: { directory: string }) => Promise<void>;
            };
          };
        };
        const collection = data.location ? data.location.agent : undefined;
        if (!collection) return;
        if (typeof collection.invalidate === "function") {
          collection.invalidate({ directory });
        }
        if (typeof collection.sync === "function") {
          await collection.sync({ directory });
        }
      } catch {
        // Best effort: a stale TUI cache must not fail the switch.
      }
    }

    async function fetchList(): Promise<RolesList> {
      return await rpc.list({}, rpcOptions());
    }

    async function switchTo(name: string): Promise<void> {
      try {
        // Send this window's directory explicitly: the server falls back to
        // its own ctx.location, which can differ from the shell that ran the
        // command, and the location record must land on THIS workspace.
        const directory = context.location?.directory;
        const report = await rpc.use(
          typeof directory === "string" ? { name, directory } : { name },
          rpcOptions(),
        );
        await refreshAgentCache();
        let message = "Role profile: " + report.profileName;
        if (report.agentUpdated) {
          message += " (agent " + report.agentUpdated.agent + ")";
        }
        const counts: string[] = [];
        if (report.migrated > 0) counts.push(report.migrated + " migrated");
        if (report.skipped > 0) counts.push(report.skipped + " busy, retry on idle");
        if (report.failed > 0) counts.push(report.failed + " failed");
        if (counts.length > 0) message += "; " + counts.join(", ");
        if (report.errors.length > 0) message += " | " + report.errors.join("; ");
        toast(
          message,
          report.failed > 0 || report.errors.length > 0 ? "warning" : "success",
        );
      } catch (error) {
        toast("Roles switch failed: " + errorText(error), "error");
      }
    }

    async function showList(): Promise<void> {
      try {
        const list = await fetchList();
        toast(formatRolesList(list.profiles, list.active), "success");
      } catch (error) {
        toast("Roles: " + errorText(error), "error");
      }
    }

    async function showCurrent(): Promise<void> {
      try {
        const current = await rpc.current({}, rpcOptions());
        if (!current.active) {
          toast("No active role profile", "warning");
          return;
        }
        const profile = current.profile || {};
        const role =
          typeof profile.defaultRole === "string" ? profile.defaultRole : "unknown";
        const count =
          profile.roles && typeof profile.roles === "object"
            ? Object.keys(profile.roles).length
            : 0;
        toast(
          "Active profile: " +
            current.active +
            " (default role: " +
            role +
            ", roles: " +
            count +
            ")",
          "success",
        );
      } catch (error) {
        toast("Roles: " + errorText(error), "error");
      }
    }

    async function showParseError(message: string): Promise<void> {
      let suffix = "";
      try {
        const list = await fetchList();
        if (list.profiles.length > 0) {
          suffix = " Profiles: " + list.profiles.join(", ") + ".";
        }
      } catch {
        // Names only decorate the parser message.
      }
      toast("Roles: " + message + suffix, "error");
    }

    async function openPicker(): Promise<void> {
      const dialog = context.ui ? context.ui.dialog : undefined;
      if (!dialog || typeof dialog.select !== "function") {
        warnOnce(
          "picker unavailable; use /" + commandName + " list or use <name>",
        );
        await showList();
        return;
      }
      try {
        const list = await fetchList();
        if (list.profiles.length === 0) {
          toast("No role profiles found", "warning");
          return;
        }
        const lines = formatProfilePickList(list.profiles, list.active, 48);
        const choice = await dialog.select<string>({
          title: "Switch role profile",
          current: list.active === null ? undefined : list.active,
          options: list.profiles.map((name, index) => ({
            title: lines[index],
            value: name,
          })),
        });
        if (choice === undefined) return;
        await switchTo(choice);
      } catch (error) {
        toast("Roles: " + errorText(error), "error");
      }
    }

    async function runRoles(raw: string): Promise<void> {
      const parsed = parseRolesCommand(raw) as RolesCommand;
      if (parsed.kind === "pick") return openPicker();
      if (parsed.kind === "list") return showList();
      if (parsed.kind === "current") return showCurrent();
      if (parsed.kind === "use") return switchTo(parsed.name);
      return showParseError(parsed.message);
    }

    function registerCommand(): void {
      try {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "role-dispatch.roles",
              title: "Switch role profile",
              group: "Role dispatch",
              palette: true,
              slash: { name: commandName, arguments: true },
              run: async (input) => {
                await runRoles(typeof input === "string" ? input : "");
              },
            },
          ],
        }));
      } catch (error) {
        warnOnce("slash command registration failed: " + errorText(error));
      }
    }

    const disposers: Array<() => void> = [];
    try {
      const remove = context.ui.slot({
        append: "app",
        render: () => {
          onMount(() => registerCommand());
          return null;
        },
      });
      disposers.push(remove);
    } catch (error) {
      warnOnce("app slot unavailable; trying direct registration: " + errorText(error));
      registerCommand();
    }

    return async () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // best effort
        }
      }
    };
  },
});
