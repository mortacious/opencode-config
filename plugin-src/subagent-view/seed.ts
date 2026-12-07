// subagent-view: first-list session-store seeding.
//
// Extracted from index.ts so its pagination, filtering, dedupe, and failure
// retry paths are unit-testable. The seeder owns the "seed this parent once"
// bookkeeping; the session store is scanned at most once per parent per
// plugin instance (and once per concurrent burst), on the first
// subagents.list call.
//
// The seeder is deliberately dependency-free: it filters pages down to the
// raw records whose parentID matches and hands them to seedRows(). Mapping a
// record to a tracker row stays in the server entry, so this module imports
// nothing and loads under plain Node for node --test (a runtime import of
// "./tracker.js" would only resolve through the plugin loader, not Node).
//
// Response shapes (runtime 2.3.2): { data, cursor: { previous?, next? } }
// with newest-first pages; a bare array is the legacy single-page shape.
// Pagination rules mirror advisor-bridge's session-list walking: 100 per
// page, 200 pages hard cap, a repeated cursor is malformed. A failed page,
// a malformed payload, or a repeated cursor leaves the parent unseeded, so a
// later ensure() retries rather than hiding the failure forever.
//
// All files ASCII only.

export interface SessionListInput {
  parentID: string;
  limit: number;
  cursor?: string;
}

export type ListSessionsCall = (input: SessionListInput) => Promise<unknown>;

export type SeederLog = (message: string, level?: "info" | "warn") => void;

export interface ChildSeederOptions {
  listSessions: ListSessionsCall;
  // Raw session-store records (SessionInfo), already filtered to the parent.
  seedRows: (records: unknown[]) => void;
  log?: SeederLog;
}

export interface ChildSeeder {
  ensure(parentSessionID: string): Promise<void>;
}

const PAGE_LIMIT = 100;
const MAX_PAGES = 200;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pageEntries(listed: unknown): unknown[] | null {
  if (Array.isArray(listed)) return listed;
  if (isRecordObject(listed) && Array.isArray(listed.data)) return listed.data;
  return null;
}

function pageNextCursor(listed: unknown): string | undefined {
  // The legacy array shape is a single final page.
  if (Array.isArray(listed)) return undefined;
  const cursor = isRecordObject(listed) ? listed.cursor : undefined;
  if (cursor === undefined || cursor === null) return undefined;
  if (!isRecordObject(cursor)) {
    throw new Error("ctx.session.list returned a malformed cursor");
  }
  const next = cursor.next;
  if (next === undefined || next === null) return undefined;
  if (typeof next !== "string" || !next) {
    throw new Error("ctx.session.list returned a malformed cursor.next");
  }
  return next;
}

export function createChildSeeder(options: ChildSeederOptions): ChildSeeder {
  if (!options || typeof options.listSessions !== "function") {
    throw new TypeError("createChildSeeder: listSessions must be a function");
  }
  if (typeof options.seedRows !== "function") {
    throw new TypeError("createChildSeeder: seedRows must be a function");
  }
  const log: SeederLog = typeof options.log === "function" ? options.log : () => {};
  const listSessions = options.listSessions;
  const seedRows = options.seedRows;

  // Parents whose scan finished successfully; cleared on failure (never
  // added), so a later poll retries.
  const seededParents = new Set<string>();
  // Concurrent polls for one parent share a single store scan.
  const inFlight = new Map<string, Promise<void>>();

  async function scan(parentSessionID: string): Promise<void> {
    const seen = new Set<string>();
    const records: unknown[] = [];
    let cursor: string | undefined;
    let pageCount = 0;
    let finished = false;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const input: SessionListInput = {
        parentID: parentSessionID,
        limit: PAGE_LIMIT,
      };
      if (cursor !== undefined) input.cursor = cursor;
      let listed: unknown;
      try {
        listed = await listSessions(input);
      } catch (err) {
        throw new Error("session list page " + page + " failed: " + String(err));
      }
      const entries = pageEntries(listed);
      if (!entries) {
        throw new Error("ctx.session.list returned no session data");
      }
      pageCount = page;
      for (const entry of entries) {
        // The store filters by parentID; keep a local guard so a broader
        // page shape can never leak unrelated sessions.
        if (!isRecordObject(entry) || entry.parentID !== parentSessionID) continue;
        records.push(entry);
      }
      const next = pageNextCursor(listed);
      if (next === undefined) {
        finished = true;
        break;
      }
      if (seen.has(next)) {
        throw new Error("ctx.session.list repeated pagination cursor " + next);
      }
      seen.add(next);
      cursor = next;
    }
    if (!finished) {
      throw new Error(
        "session list pagination did not finish within " + MAX_PAGES + " pages"
      );
    }
    seedRows(records);
    log(
      "seeded " + records.length + " child row(s) for " + parentSessionID +
        " across " + pageCount + " page(s)"
    );
  }

  function ensure(parentSessionID: string): Promise<void> {
    if (typeof parentSessionID !== "string" || !parentSessionID) {
      return Promise.resolve();
    }
    if (seededParents.has(parentSessionID)) return Promise.resolve();
    const pendingExisting = inFlight.get(parentSessionID);
    if (pendingExisting) return pendingExisting;
    const pending = (async () => {
      try {
        await scan(parentSessionID);
        seededParents.add(parentSessionID);
      } catch (err) {
        log(
          "warning: seeding children of " + parentSessionID + " failed: " + String(err),
          "warn"
        );
      } finally {
        inFlight.delete(parentSessionID);
      }
    })();
    inFlight.set(parentSessionID, pending);
    return pending;
  }

  return { ensure };
}
