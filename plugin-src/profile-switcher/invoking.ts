// profile-switcher: immediate migration of the /profile-invoking session.
//
// A server /profile command runs INSIDE the invoking session's turn, so the
// tracked migration in index.ts skips that session as running. This module
// decides and performs that one session's model switch:
//   - consent is the same prior-model gate as the tracked migration (the
//     session's model must match the PREVIOUS target for its agent, or - for
//     an explicit switch - the base-config pin), so a manually chosen model
//     is never overridden;
//   - `running` is deliberately NOT consulted: the switch is attempted even
//     mid-turn;
//   - when the runtime refuses that attempt, the caller's registerIdleRetry
//     is invoked exactly once and the outcome is "deferred", so the caller
//     can retry the same decision when the session goes idle.
//
// Kept free of plugin imports so a plain-node test can import it directly.
// All files ASCII only.

export type InvokingMigrationStatus =
  | "switched"
  | "deferred"
  | "failed"
  | "skipped";

export type InvokingSkipReason =
  | "no-agent"
  | "no-model"
  | "no-target"
  | "off-target"
  | "already-target";

export interface InvokingMigrationOutcome {
  status: InvokingMigrationStatus;
  sessionID: string;
  agent?: string;
  model?: string;
  target?: string;
  reason?: InvokingSkipReason;
  error?: string;
}

export interface InvokingMigrationInput {
  sessionID: string;
  // The session's current agent and normalized model ref. Both come from a
  // fresh ctx.session.get() at the call site; undefined means the runtime did
  // not report them.
  agent?: string;
  model?: string;
  // The model map applied BEFORE this switch (consent source).
  previous: Map<string, string>;
  // The model map applied by this switch.
  next: Map<string, string>;
  // Optional second consent source for an explicit switch: the base-config
  // pins (see migrateSessions' rescue semantics). A session matching EITHER
  // previous or rescueBase may be rewritten.
  rescueBase?: Map<string, string>;
  // Injected runtime call (wrap Model.Ref.parse + ctx.session.switchModel).
  switchModel: (sessionID: string, model: string) => Promise<void>;
  // Registers a ONE-SHOT retry for this session when switchModel refuses the
  // mid-turn attempt. The caller re-fetches the session and calls
  // migrateInvokingSession again WITHOUT registerIdleRetry when it fires.
  registerIdleRetry?: (sessionID: string) => Promise<void>;
}

// Strip the "#variant" suffix: consent is at provider/id granularity, exactly
// like migrateSessions' baseModelRef.
function baseRef(ref: string): string {
  return ref.split("#")[0];
}

export async function migrateInvokingSession(
  input: InvokingMigrationInput
): Promise<InvokingMigrationOutcome> {
  const { sessionID, agent, model } = input;
  const skip = (reason: InvokingSkipReason): InvokingMigrationOutcome => ({
    status: "skipped",
    sessionID,
    ...(agent !== undefined ? { agent } : {}),
    ...(model !== undefined ? { model } : {}),
    reason,
  });
  if (!agent) return skip("no-agent");
  if (model === undefined) return skip("no-model");
  const prevRef = input.previous.get(agent);
  let consent =
    prevRef !== undefined && baseRef(model) === baseRef(prevRef);
  if (!consent && input.rescueBase) {
    const rescueRef = input.rescueBase.get(agent);
    consent = rescueRef !== undefined && baseRef(model) === baseRef(rescueRef);
  }
  if (!consent) return skip("off-target");
  const target = input.next.get(agent);
  if (target === undefined) return skip("no-target");
  // Already at the target: no write. Exact equality, so a variant-carrying
  // session that only matches the target's base is rewritten once.
  if (model === target) return skip("already-target");
  try {
    await input.switchModel(sessionID, target);
    return { status: "switched", sessionID, agent, model, target };
  } catch (err) {
    const error = errorText(err);
    if (!input.registerIdleRetry) {
      return { status: "failed", sessionID, agent, model, target, error };
    }
    try {
      await input.registerIdleRetry(sessionID);
      return { status: "deferred", sessionID, agent, model, target, error };
    } catch (retryErr) {
      return {
        status: "failed",
        sessionID,
        agent,
        model,
        target,
        error: errorText(retryErr),
      };
    }
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
