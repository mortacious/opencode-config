// advisor-bridge: pure focus filter for the TUI half.
//
// Decides whether a TUI event is the creation of a root advisor session -
// the only moment the TUI half focuses the fixed advisor tab. Kept free of
// TUI imports so it can be unit-tested with plain node.
//
// Event payload shape: @opencode/schema session-event.d.ts
// (type "session.created", data { sessionID, parentID?, title?, agent? }).
// Everything here is ASCII only.

export function shouldFocusSession(event, prefix, agent) {
  if (!event || typeof event !== "object") return false;
  if (event.type !== "session.created") return false;

  const data = event.data;
  if (!data || typeof data !== "object") return false;

  // Root sessions only: child sessions carry a parentID.
  if (data.parentID !== undefined && data.parentID !== null) return false;

  // Only the configured advisor agent's sessions qualify; a title prefix
  // alone could match a different agent that happens to use the same one.
  if (typeof agent !== "string" || agent.length === 0) return false;
  if (data.agent !== agent) return false;

  if (typeof data.title !== "string") return false;
  if (typeof prefix !== "string" || prefix.length === 0) return false;

  return data.title.startsWith(prefix);
}
