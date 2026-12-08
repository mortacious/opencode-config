// progress: TUI plugin (plugin id "progress.tui").
//
// Adds the "progress" footer status via the "prompt.footer.status" slot: the
// most recently updated running job across all sessions, with a "+N" count of
// the other running jobs, or a brief line for a job that finished within the
// last 10 seconds. The footer is global so jobs started by subagent sessions
// still show up; it never narrows the request by the displayed session. When
// nothing is running and no job finished recently, the slot renders nothing.
//
// Data access: context.client.rpc(Progress).list({}, rpcOptions()) every
// 1000 ms; the server half (progress.list) is the single source. The request
// carries the x-opencode-directory header (the same routing key as
// subagent-view/tui.tsx). One tick at a time: overlapping ticks are skipped.
// Every failure is swallowed and the previous line stays; a slot claim
// failure (an older host without prompt.footer.status) degrades to hidden.
//
// All files ASCII only.

import { createSignal, onCleanup, onMount, Show } from "solid-js";

import { Plugin } from "@opencode/plugin/tui";

import { formatProgressFooter } from "./format.js";
import { Progress, type ProgressListResult } from "./rpc.js";

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function degrade(what: string, err: unknown): void {
  console.warn("[progress.tui] " + what + " unavailable: " + errorText(err));
}

function FooterStatus(props: { context: Plugin.Context; sessionID?: string }) {
  const context = props.context;
  const rpc = context.client.rpc(Progress);
  const [text, setText] = createSignal<string | undefined>(undefined);
  let refreshing = false;

  // Same routing-scope convention as subagent-view/tui.tsx: the verified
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

  async function refresh(): Promise<void> {
    try {
      // Always a general listing: the footer shows jobs from every session.
      const result = (await rpc.list({}, rpcOptions())) as ProgressListResult;
      if (Array.isArray(result?.jobs)) {
        setText(formatProgressFooter(result.jobs, Date.now()));
      }
    } catch {
      // Keep the previous line; the next tick retries.
    }
  }

  // A single guarded tick: a slow RPC never stacks another request on top.
  function tick(): void {
    if (refreshing) return;
    refreshing = true;
    void refresh().finally(() => {
      refreshing = false;
    });
  }

  onMount(() => {
    tick();
    const timer = setInterval(tick, 1000);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <Show when={text()}>
      {(line) => (
        <text fg={context.theme.text.muted} wrapMode="none" truncate>
          {line()}
        </text>
      )}
    </Show>
  );
}

export default Plugin.define({
  id: "progress.tui",
  async setup(context) {
    const disposers: Array<() => void> = [];
    try {
      const removeSlot = context.ui.slot({
        append: "prompt.footer.status",
        render: (props) => (
          <FooterStatus context={context} sessionID={props.sessionID} />
        ),
      });
      disposers.push(removeSlot);
    } catch (err) {
      // An older host without prompt.footer.status: stay hidden, keep the
      // plugin (and the server half) healthy.
      degrade("prompt.footer.status slot", err);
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
