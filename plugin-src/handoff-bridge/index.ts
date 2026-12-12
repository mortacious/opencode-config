// handoff-bridge: OpenCode v2 server plugin entry (plugin id "handoff-bridge").
//
// Registers the "handoff_start" tool for the hidden handoff agent: the caller
// passes a compact summary and the tool creates a focused root successor
// session (agent = options.successorAgent, defaulting to the caller) in the
// caller's workspace directory, queues the summary preamble as its first
// message, and reports the new session id. The old session stays open.
//
// The tool is registered only when options.agent names an agent; the
// per-agent permission matrix restricts the tool to that agent.
//
// All files ASCII only.

import { Plugin } from "@opencode/plugin";

import { handoffStart } from "./lib/bridge.ts";
import type { HandoffInputLike } from "./lib/bridge.ts";

const handoffInputSchema = {
  type: "object",
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 20000 },
    title: { type: "string" },
  },
  required: ["summary"],
  additionalProperties: false,
} as const;

const TOOL_DESCRIPTION =
  "Start a fresh root session focused on a compact handoff of this session. " +
  "Creates the session in the caller's workspace directory, queues a preamble " +
  "with the summary as its first message, and returns the new session id. The " +
  "old session stays open. Pass a summary of at most 20000 characters and an " +
  "optional title.";

export default Plugin.define({
  id: "handoff-bridge",
  async setup(ctx) {
    const rawAgent = ctx.options ? ctx.options.agent : undefined;
    const agent = typeof rawAgent === "string" ? rawAgent.trim() : "";
    if (agent === "") {
      console.warn("[handoff-bridge] options.agent is not set; handoff_start is disabled");
      return;
    }
    const rawPrefix = ctx.options ? ctx.options.titlePrefix : undefined;
    const titlePrefix = typeof rawPrefix === "string" ? rawPrefix : "";
    const rawSuccessor = ctx.options ? ctx.options.successorAgent : undefined;
    const successor = typeof rawSuccessor === "string" ? rawSuccessor.trim() : "";

    const registrations: Array<{ dispose: () => Promise<void> | void }> = [];

    try {
      if (ctx.tool && typeof ctx.tool.transform === "function") {
        const registration = await ctx.tool.transform((editor) => {
          editor.add({
            name: "handoff_start",
            description: TOOL_DESCRIPTION,
            options: { codemode: false },
            input: handoffInputSchema,
            execute: async (input, context) =>
              handoffStart({
                ctx,
                options: {
                  agent,
                  successorAgent: successor === "" ? undefined : successor,
                  titlePrefix,
                },
                input: input as HandoffInputLike,
                context,
              }),
          });
        });
        if (registration) registrations.push(registration);
      } else {
        console.warn("[handoff-bridge] ctx.tool unavailable; handoff_start is disabled");
      }
    } catch (err) {
      console.warn("[handoff-bridge] handoff_start registration failed: " + String(err));
    }

    let unloaded = false;
    return async () => {
      if (unloaded) return;
      unloaded = true;
      for (const registration of registrations.splice(0, registrations.length)) {
        try {
          await registration.dispose();
        } catch {
          // ignore
        }
      }
    };
  },
});
