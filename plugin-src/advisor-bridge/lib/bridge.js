// advisor-bridge: server half.
//
// advisor_start (orchestrator -> advisor) maintains ONE fixed advisor session
// per orchestrator session. The first call creates a root session (no
// parentID) with the configured advisor agent and records the mapping in both
// directions. Later calls prompt the SAME session again, so its conversation
// history carries forward across advice rounds. The session is never cleared,
// compacted, deleted, or recreated while it still exists.
//
// advisor_inform (advisor -> orchestrator) posts an advisor update as a
// synthetic message to the orchestrating session. It keeps the advisor
// session and both mappings intact, so repeated inform/advise rounds keep
// using the same thread.
//
// Storage:
//   advisor.fixed.<orchestratorSessionID> = { advisorSessionID, topic, createdAt }
//   advisor.session.<advisorSessionID>   = { orchestratorSessionID, topic, createdAt }
//
// The topic is refreshed on every successful round in both mappings; the
// advisor session id, title, and createdAt stay fixed.

import { DEFAULT_TITLE_PREFIX } from "./defaults.js";

const FIXED_PREFIX = "advisor.fixed.";
const SESSION_PREFIX = "advisor.session.";

const TITLE_MAX = 120;

const START_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    topic: {
      type: "string",
      description:
        "Short name for the advice topic; used in the advisor session title and the update label.",
    },
    summary: {
      type: "string",
      description:
        "The decision or question the advisor should consider, including the current context.",
    },
  },
  required: ["topic", "summary"],
};

const START_DESCRIPTION =
  "Start or continue the fixed advisor session for this orchestrator session. The first call creates one root advisor session; later calls prompt the same session, so its conversation history carries across advice rounds. The advisor is read-only and asks clarifying questions; it informs you at any point with advisor_inform, which does not end its session.";

const INFORM_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    report: {
      type: "string",
      description: "The advisor's update for the orchestrating session.",
    },
  },
  required: ["report"],
};

const INFORM_DESCRIPTION =
  "Advisor only: inform the orchestrating session with an update. Does not end this advisor session; the fixed advisor remains available and may inform again at any point.";

function capTitle(title) {
  const text = String(title == null ? "" : title);
  return text.length > TITLE_MAX ? text.slice(0, TITLE_MAX) : text;
}

function successResult(content, metadata) {
  return { content, metadata: { ok: true, ...metadata } };
}

function errorResult(text, metadata) {
  return { content: text, metadata: { ok: false, ...metadata } };
}

// The opening prompt establishes the fixed thread. Later rounds say so
// explicitly so the advisor keeps every earlier message in the session.
function promptText({ topic, summary, first }) {
  return [
    first
      ? "This is advice round 1 in this fixed advisor session. This session is the ongoing advisory thread; later advice rounds continue here."
      : "This is a new advice round in this fixed advisor session. Continue the ongoing advisory thread and keep all earlier conversation context; do not treat this as a fresh session.",
    "",
    "Topic: " + topic,
    "",
    "Current decision summary:",
    summary,
    "",
    "You are a separate root session and you are read-only: do not edit files or implement.",
    "Ask the user 1-2 focused clarifying questions before giving advice.",
    "When the user asks you to inform or report to the orchestrator, call the advisor_inform tool with your update. Informing does not end this session; keep discussing and inform again whenever asked.",
  ].join("\n");
}

export function createBridgeModule({ ctx, options, log = () => {} } = {}) {
  const agent =
    options && typeof options.agent === "string" ? options.agent.trim() : "";
  const titlePrefix =
    options && typeof options.titlePrefix === "string" && options.titlePrefix
      ? options.titlePrefix
      : DEFAULT_TITLE_PREFIX;

  function titleFor(existing, mapping) {
    if (existing && typeof existing.title === "string" && existing.title.trim()) {
      return existing.title;
    }
    const topic =
      mapping && typeof mapping.topic === "string" ? mapping.topic : "";
    return capTitle(titlePrefix + topic);
  }

  // The installed protocol returns { data, cursor: { previous?, next? } } and
  // defaults to the newest 50 sessions, so one page is not the whole list.
  // A bare array is the legacy shape and counts as a single final page.
  const LIST_PAGE_LIMIT = 100;
  const MAX_LIST_PAGES = 200;

  function pageEntries(listed) {
    if (Array.isArray(listed)) return listed;
    if (listed && typeof listed === "object" && Array.isArray(listed.data)) {
      return listed.data;
    }
    return null;
  }

  function pageNextCursor(listed) {
    if (Array.isArray(listed)) return undefined;
    const cursor =
      listed && typeof listed === "object" ? listed.cursor : undefined;
    if (cursor === undefined || cursor === null) return undefined;
    if (typeof cursor !== "object" || Array.isArray(cursor)) {
      throw new Error("ctx.session.list returned a malformed cursor");
    }
    const next = cursor.next;
    if (next === undefined || next === null) return undefined;
    if (typeof next !== "string" || !next) {
      throw new Error("ctx.session.list returned a malformed cursor.next");
    }
    return next;
  }

  // A failed ctx.session.get is not proof that the session is gone. The
  // session list is the authority: return true only when every page was
  // fetched successfully and none contains the id. Any list failure or
  // malformed page throws, and a matching entry returns false, so neither
  // case recreates the fixed thread.
  async function confirmSessionAbsent(sessionID) {
    if (!ctx.session || typeof ctx.session.list !== "function") {
      throw new Error("ctx.session.list is unavailable");
    }
    const seen = new Set();
    let cursor;
    for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
      const input = { limit: LIST_PAGE_LIMIT };
      if (cursor !== undefined) input.cursor = cursor;
      let listed;
      try {
        listed = await ctx.session.list(input);
      } catch (err) {
        throw new Error("session list page " + page + " failed: " + String(err));
      }
      const entries = pageEntries(listed);
      if (!entries) {
        throw new Error("ctx.session.list returned no session data");
      }
      const found = entries.some(
        (entry) =>
          entry &&
          typeof entry === "object" &&
          (entry.id === sessionID || entry.sessionID === sessionID),
      );
      if (found) return false;
      const next = pageNextCursor(listed);
      if (next === undefined) return true;
      if (seen.has(next)) {
        throw new Error("ctx.session.list repeated pagination cursor " + next);
      }
      seen.add(next);
      cursor = next;
    }
    throw new Error(
      "session list pagination did not finish within " +
        MAX_LIST_PAGES +
        " pages",
    );
  }

  // A SessionNotFoundError from ctx.session.get is authoritative absence: the
  // session is recreated even when the list is unavailable or disagrees.
  function isSessionNotFoundError(err) {
    if (!err || typeof err !== "object") return false;
    if (err._tag === "SessionNotFoundError") return true;
    if (err.name === "SessionNotFoundError") return true;
    const ctor = err.constructor;
    return Boolean(ctor && ctor.name === "SessionNotFoundError");
  }

  async function advisorStart(input, context) {
    try {
      const orchestratorSessionID = context && context.sessionID;
      if (!orchestratorSessionID) {
        return errorResult(
          "advisor_start: no calling session; no advisor was started.",
        );
      }
      if (agent && context.agent === agent) {
        return errorResult(
          "advisor_start: the advisor cannot start another advisor session; ask the orchestrator to do that.",
        );
      }
      const topic =
        input && typeof input.topic === "string" ? input.topic.trim() : "";
      const summary =
        input && typeof input.summary === "string" ? input.summary.trim() : "";
      if (!topic) {
        return errorResult("advisor_start: topic is required.");
      }
      if (!summary) {
        return errorResult("advisor_start: summary is required.");
      }

      const fixedKey = FIXED_PREFIX + orchestratorSessionID;
      let mapping = null;
      try {
        mapping = await ctx.storage.get(fixedKey);
      } catch (err) {
        log({
          level: "error",
          msg: "fixed advisor mapping lookup failed",
          orchestratorSessionID,
          error: String(err),
        });
        return errorResult(
          "advisor_start: could not read the fixed advisor mapping: " +
            String(err) +
            "; no advisor was started.",
        );
      }

      if (
        mapping &&
        typeof mapping === "object" &&
        typeof mapping.advisorSessionID === "string" &&
        mapping.advisorSessionID
      ) {
        let existing = null;
        let lookupError = null;
        try {
          existing = await ctx.session.get({
            sessionID: mapping.advisorSessionID,
          });
        } catch (err) {
          lookupError = err;
        }

        if (existing) {
          const advisorSessionID = mapping.advisorSessionID;
          const title = titleFor(existing, mapping);
          // The same advisor session keeps its title and history; only the
          // topic is refreshed so the next update header names this round.
          try {
            await ctx.session.prompt({
              sessionID: advisorSessionID,
              text: promptText({ topic, summary, first: false }),
              delivery: "queue",
            });
          } catch (err) {
            log({
              level: "warn",
              msg: "fixed advisor prompt failed",
              orchestratorSessionID,
              advisorSessionID,
              error: String(err),
            });
            return errorResult(
              "advisor_start: the fixed advisor session (" +
                advisorSessionID +
                ", " +
                title +
                ") could not be prompted: " +
                String(err) +
                ". The session and its history are unchanged; try again.",
              { sessionID: advisorSessionID, title },
            );
          }

          const createdAt =
            typeof mapping.createdAt === "string" && mapping.createdAt
              ? mapping.createdAt
              : new Date().toISOString();
          let topicStored = true;
          try {
            await ctx.storage.set(fixedKey, {
              advisorSessionID,
              topic,
              createdAt,
            });
            await ctx.storage.set(SESSION_PREFIX + advisorSessionID, {
              orchestratorSessionID,
              topic,
              createdAt,
            });
          } catch (err) {
            topicStored = false;
            log({
              level: "error",
              msg: "advisor topic refresh failed",
              orchestratorSessionID,
              advisorSessionID,
              error: String(err),
            });
          }

          log({
            level: "info",
            msg: "fixed advisor session reused",
            orchestratorSessionID,
            advisorSessionID,
          });
          return successResult(
            "Advisor session " +
              advisorSessionID +
              " resumed: " +
              title +
              " (new advice round in the same thread)." +
              (topicStored
                ? ""
                : " The round topic could not be stored; the next update header may name the previous topic."),
            { sessionID: advisorSessionID, title, reused: true },
          );
        }

        // A failed get is not proof that the session is gone. A not-found
        // error is authoritative absence; any other failure must be confirmed
        // against the full paged session list before replacing the fixed
        // thread: a list failure or a matching entry keeps the session and
        // both mappings.
        const notFound = isSessionNotFoundError(lookupError);
        let absent = false;
        let confirmFailure = null;
        if (notFound) {
          // A not-found get is authoritative absence; the paged list check is
          // skipped entirely.
          absent = true;
        } else {
          try {
            absent = await confirmSessionAbsent(mapping.advisorSessionID);
          } catch (err) {
            confirmFailure = err;
          }
        }
        if (!absent && confirmFailure) {
          log({
            level: "error",
            msg: "fixed advisor session absence could not be confirmed",
            orchestratorSessionID,
            advisorSessionID: mapping.advisorSessionID,
            lookupError: String(lookupError),
            error: String(confirmFailure),
          });
          return errorResult(
            "advisor_start: could not read the fixed advisor session " +
              mapping.advisorSessionID +
              " (" +
              (lookupError ? String(lookupError) : "no session returned") +
              ") and could not confirm whether it still exists: " +
              String(confirmFailure) +
              ". The session and its mappings are unchanged; try again.",
            { sessionID: mapping.advisorSessionID },
          );
        }
        if (!absent) {
          log({
            level: "warn",
            msg: "fixed advisor session lookup failed but the session still exists",
            orchestratorSessionID,
            advisorSessionID: mapping.advisorSessionID,
            error: String(lookupError),
          });
          return errorResult(
            "advisor_start: could not read the fixed advisor session " +
              mapping.advisorSessionID +
              " (" +
              (lookupError ? String(lookupError) : "no session returned") +
              ") but it still exists. The session and its mappings are unchanged; try again.",
            { sessionID: mapping.advisorSessionID },
          );
        }

        log({
          level: "info",
          msg: "fixed advisor session is gone; creating a replacement",
          orchestratorSessionID,
          advisorSessionID: mapping.advisorSessionID,
        });
      }

      const title = capTitle(titlePrefix + topic);
      let created = null;
      try {
        created = await ctx.session.create({ title, agent });
      } catch (err) {
        log({
          level: "error",
          msg: "advisor session create failed",
          orchestratorSessionID,
          error: String(err),
        });
        return errorResult(
          "advisor_start: could not create the advisor session: " +
            String(err) +
            "; no advisor is available.",
        );
      }
      const advisorSessionID =
        created && (created.id ?? created.sessionID);
      if (typeof advisorSessionID !== "string" || !advisorSessionID) {
        return errorResult(
          "advisor_start: session create returned no session id; no advisor is available.",
        );
      }
      const createdAt = new Date().toISOString();

      try {
        await ctx.storage.set(fixedKey, {
          advisorSessionID,
          topic,
          createdAt,
        });
        await ctx.storage.set(SESSION_PREFIX + advisorSessionID, {
          orchestratorSessionID,
          topic,
          createdAt,
        });
      } catch (err) {
        log({
          level: "error",
          msg: "advisor mapping store failed",
          orchestratorSessionID,
          advisorSessionID,
          error: String(err),
        });
        return errorResult(
          "advisor_start: advisor session " +
            advisorSessionID +
            " (" +
            title +
            ") was created but its mappings could not be stored: " +
            String(err) +
            ". Switch to it manually; advisor_inform will not find it.",
          { sessionID: advisorSessionID, title },
        );
      }

      try {
        await ctx.session.prompt({
          sessionID: advisorSessionID,
          text: promptText({ topic, summary, first: true }),
          delivery: "queue",
        });
      } catch (err) {
        log({
          level: "warn",
          msg: "opening advisor prompt failed",
          orchestratorSessionID,
          advisorSessionID,
          error: String(err),
        });
        return errorResult(
          "advisor_start: advisor session " +
            advisorSessionID +
            " (" +
            title +
            ") was created but the opening prompt failed: " +
            String(err) +
            ". Switch to it manually; the session and mappings are intact.",
          { sessionID: advisorSessionID, title },
        );
      }

      log({
        level: "info",
        msg: "fixed advisor session created",
        orchestratorSessionID,
        advisorSessionID,
      });
      return successResult(
        "Advisor session " + advisorSessionID + " created: " + title + ".",
        { sessionID: advisorSessionID, title, reused: false },
      );
    } catch (err) {
      log({
        level: "error",
        msg: "advisor_start failed",
        error: String(err && err.stack ? err.stack : err),
      });
      return errorResult("advisor_start: failed: " + String(err));
    }
  }

  async function advisorInform(input, context) {
    try {
      const advisorSessionID = context && context.sessionID;
      if (!advisorSessionID) {
        return errorResult(
          "advisor_inform: no calling session; the update was not sent.",
        );
      }
      if (!agent || context.agent !== agent) {
        return errorResult(
          "advisor_inform: only the configured advisor agent can inform; the update was not sent.",
        );
      }
      const report =
        input && typeof input.report === "string" ? input.report : "";
      if (!report.trim()) {
        return errorResult(
          "advisor_inform: report is required; nothing was sent.",
        );
      }

      const reverseKey = SESSION_PREFIX + advisorSessionID;
      let mapping = null;
      try {
        mapping = await ctx.storage.get(reverseKey);
      } catch (err) {
        log({
          level: "error",
          msg: "advisor mapping lookup failed",
          advisorSessionID,
          error: String(err),
        });
        return errorResult(
          "advisor_inform: could not read the advisor mapping: " +
            String(err) +
            "; the update was not sent.",
        );
      }
      if (
        !mapping ||
        typeof mapping !== "object" ||
        typeof mapping.orchestratorSessionID !== "string" ||
        !mapping.orchestratorSessionID
      ) {
        return errorResult(
          "advisor_inform: this session has no orchestrator mapping (was it started with advisor_start?); the update was not sent.",
        );
      }

      const topic =
        typeof mapping.topic === "string" && mapping.topic
          ? mapping.topic
          : "advisor";
      const text = "Advisor update (" + topic + "):\n\n" + report.trim();
      try {
        await ctx.session.synthetic({
          sessionID: mapping.orchestratorSessionID,
          text,
          description: "Advisor update",
          delivery: "queue",
          resume: true,
        });
      } catch (err) {
        log({
          level: "warn",
          msg: "advisor update delivery failed",
          advisorSessionID,
          orchestratorSessionID: mapping.orchestratorSessionID,
          error: String(err),
        });
        return errorResult(
          "advisor_inform: could not deliver the update to " +
            mapping.orchestratorSessionID +
            ": " +
            String(err) +
            "; the advisor session and mappings are intact.",
          { orchestratorSessionID: mapping.orchestratorSessionID },
        );
      }

      // Both mappings and the advisor session stay untouched: the fixed
      // thread can be advised again and inform again at any point.
      log({
        level: "info",
        msg: "advisor update delivered",
        advisorSessionID,
        orchestratorSessionID: mapping.orchestratorSessionID,
      });
      return successResult(
        "Advisor update delivered to the orchestrator (" +
          mapping.orchestratorSessionID +
          "). The advisor session remains available and may inform again at any point.",
        { orchestratorSessionID: mapping.orchestratorSessionID },
      );
    } catch (err) {
      log({
        level: "error",
        msg: "advisor_inform failed",
        error: String(err && err.stack ? err.stack : err),
      });
      return errorResult("advisor_inform: failed: " + String(err));
    }
  }

  return {
    tools: {
      advisor_start: {
        name: "advisor_start",
        description: START_DESCRIPTION,
        options: { codemode: false },
        input: START_INPUT_SCHEMA,
        execute: advisorStart,
      },
      advisor_inform: {
        name: "advisor_inform",
        description: INFORM_DESCRIPTION,
        options: { codemode: false },
        input: INFORM_INPUT_SCHEMA,
        execute: advisorInform,
      },
    },
  };
}
