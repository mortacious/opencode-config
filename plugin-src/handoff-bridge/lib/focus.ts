// handoff-bridge: should the TUI focus this newly created session?
//
// Pure predicate shared by the TUI listener and its tests. The runtime
// session.created event nests the session fields under `data` (V2 event
// shape), while the bridge contract also allows a flat event, so both shapes
// are read. Fail-soft: anything that is not clearly a matching root handoff
// session returns false.
//
// focusOptions derives the predicate options from the raw plugin options: the
// successor agent (the session actually created) wins over the hidden caller
// agent, so the TUI can match the orchestrator event a handoff agent starts.
//
// All files ASCII only.

export interface FocusOptions {
  agent?: string;
  titlePrefix?: string;
  directory?: string;
}

type EventRecord = Record<string, unknown>;

function asRecord(value: unknown): EventRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as EventRecord;
}

// Derive the focus predicate options from the raw plugin options. Directory
// comes from the TUI context when given, otherwise from the raw options.
export function focusOptions(raw: unknown, directory?: string): FocusOptions {
  const record = asRecord(raw) ?? {};
  const successor = typeof record.successorAgent === "string" ? record.successorAgent.trim() : "";
  const caller = typeof record.agent === "string" ? record.agent.trim() : "";
  const titlePrefix = typeof record.titlePrefix === "string" ? record.titlePrefix : "";
  const rawDirectory = typeof record.directory === "string" ? record.directory : undefined;
  return {
    agent: successor || caller,
    titlePrefix,
    directory: directory ?? rawDirectory,
  };
}

// V2 session.created events carry the fields under `data`; flat test events
// carry them at the top level. The top level wins when both are present.
function field(event: EventRecord, name: string): unknown {
  const top = event[name];
  if (top !== undefined) return top;
  const data = asRecord(event.data);
  if (data) return data[name];
  return undefined;
}

// Directory lives in the top-level `location` of a V2 event and in
// `data.location`; accept either.
function eventDirectory(event: EventRecord): string | undefined {
  const top = asRecord(event.location);
  if (top && typeof top.directory === "string" && top.directory) return top.directory;
  const data = asRecord(event.data);
  const nested = data ? asRecord(data.location) : undefined;
  if (nested && typeof nested.directory === "string" && nested.directory) {
    return nested.directory;
  }
  return undefined;
}

export function shouldFocus(event: unknown, options: FocusOptions): boolean {
  const record = asRecord(event);
  if (!record) return false;
  const agent = options.agent;
  const titlePrefix = options.titlePrefix;
  if (typeof agent !== "string" || agent === "") return false;
  if (typeof titlePrefix !== "string" || titlePrefix === "") return false;

  const parentID = field(record, "parentID");
  if (parentID !== undefined && parentID !== null && parentID !== "") return false;

  if (field(record, "agent") !== agent) return false;

  const title = field(record, "title");
  if (typeof title !== "string" || !title.startsWith(titlePrefix)) return false;

  const directory = eventDirectory(record);
  if (
    typeof directory === "string" &&
    directory !== "" &&
    typeof options.directory === "string" &&
    options.directory !== "" &&
    directory !== options.directory
  ) {
    return false;
  }

  return true;
}
