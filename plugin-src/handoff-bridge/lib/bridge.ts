// handoff-bridge: the handoff_start tool implementation.
//
// Pure and testable: the caller passes the plugin context, the plugin options,
// the tool input, and the tool execution context. Nothing here reaches the
// network or creates a session on its own; the fake context in the tests
// drives every refusal and success path.
//
// Flow: validate the caller session and agent, validate the summary, resolve
// the caller's workspace directory, create a root session in that directory,
// queue the preamble as its first message, and report the new session id.
// The old session is never closed or modified.
//
// All files ASCII only.

import { buildPreamble } from "./preamble.ts";

const SUMMARY_LIMIT = 20000;
const TITLE_LIMIT = 80;

export interface HandoffOptions {
  agent?: string;
  successorAgent?: string;
  titlePrefix?: string;
}

interface SessionLocation {
  directory?: string;
}

interface SessionInfoLike {
  agent?: string;
  location?: SessionLocation;
}

interface CreateInputLike {
  title: string;
  agent: string;
  location: { directory: string };
}

interface PromptInputLike {
  sessionID: string;
  text: string;
  delivery: "queue";
}

interface SessionDomainLike {
  get: (input: { sessionID: string }) => Promise<SessionInfoLike>;
  create: (input: CreateInputLike) => Promise<{ id: string }>;
  prompt: (input: PromptInputLike) => Promise<unknown>;
}

export interface HandoffPluginContextLike {
  session: SessionDomainLike;
}

export interface HandoffToolContextLike {
  sessionID?: string;
  agent?: string;
  location?: SessionLocation;
}

export interface HandoffInputLike {
  summary?: unknown;
  title?: unknown;
}

export interface HandoffResult {
  content: string;
  metadata: Record<string, unknown>;
}

export interface HandoffStartArgs {
  ctx: HandoffPluginContextLike;
  options: HandoffOptions;
  input: HandoffInputLike;
  context: HandoffToolContextLike;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export async function handoffStart({
  ctx,
  options,
  input,
  context,
}: HandoffStartArgs): Promise<HandoffResult> {
  const caller = context && typeof context === "object" ? context : {};
  const sessionID = typeof caller.sessionID === "string" ? caller.sessionID : "";
  if (sessionID === "") {
    return {
      content: "handoff_start requires a session",
      metadata: { ok: false },
    };
  }

  if (!ctx || !ctx.session) {
    return {
      content: "handoff_start failed: session API unavailable",
      metadata: { ok: false },
    };
  }

  let info: SessionInfoLike;
  try {
    info = await ctx.session.get({ sessionID });
  } catch (err) {
    return {
      content: "handoff_start failed: " + errorText(err),
      metadata: { ok: false },
    };
  }

  const callerAgent = (info && info.agent) ?? caller.agent;
  if (typeof callerAgent !== "string" || callerAgent === "" || callerAgent !== options.agent) {
    return {
      content: "handoff_start is restricted to the " + String(options.agent) + " agent",
      metadata: { ok: false },
    };
  }

  const successorSource =
    typeof options.successorAgent === "string" ? options.successorAgent : callerAgent;
  const successorAgent = successorSource.trim();
  if (successorAgent === "") {
    return {
      content: "handoff_start cannot determine the successor agent",
      metadata: { ok: false },
    };
  }

  const summary = typeof input?.summary === "string" ? input.summary.trim() : "";
  if (summary === "" || summary.length > SUMMARY_LIMIT) {
    return {
      content:
        "handoff_start requires a non-empty summary of at most " +
        SUMMARY_LIMIT +
        " characters",
      metadata: { ok: false, error: "invalid_input" },
    };
  }

  const infoDirectory = info && info.location ? info.location.directory : undefined;
  const callerDirectory = caller.location ? caller.location.directory : undefined;
  const directory = infoDirectory ?? callerDirectory;
  if (typeof directory !== "string" || directory === "") {
    return {
      content: "handoff_start cannot determine the caller's workspace directory",
      metadata: { ok: false },
    };
  }

  const titleText = typeof input?.title === "string" ? input.title.trim() : "";
  const titlePrefix = typeof options.titlePrefix === "string" ? options.titlePrefix : "";
  const unprefixed =
    titlePrefix !== "" && titleText.startsWith(titlePrefix)
      ? titleText.slice(titlePrefix.length).trim()
      : titleText;
  const title = (titlePrefix + (unprefixed || "session")).slice(0, TITLE_LIMIT);

  let created: { id: string };
  try {
    created = await ctx.session.create({ title, agent: successorAgent, location: { directory } });
  } catch (err) {
    return {
      content: "handoff_start failed: " + errorText(err),
      metadata: { ok: false },
    };
  }

  const createdID = created && typeof created.id === "string" ? created.id : "";
  if (createdID === "") {
    return {
      content: "handoff_start failed: session create returned no id",
      metadata: { ok: false },
    };
  }

  try {
    await ctx.session.prompt({
      sessionID: createdID,
      text: buildPreamble({ summary }),
      delivery: "queue",
    });
  } catch (err) {
    return {
      content:
        "handoff session " +
        createdID +
        " created but the first message failed: " +
        errorText(err),
      metadata: { ok: false, sessionID: createdID, title },
    };
  }

  return {
    content:
      "Handoff started in session " + createdID + " (" + title + "). The old session stays open.",
    metadata: { ok: true, sessionID: createdID, title },
  };
}
