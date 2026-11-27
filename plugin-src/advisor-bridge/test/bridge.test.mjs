// advisor-bridge tests: fixed advisor session lifecycle.
//
// The mock context records every session/storage call and exposes forbidden
// clear/compact/remove/delete methods so a test fails if the bridge ever
// tries to end or reset the fixed advisor thread.

import test from "node:test";
import assert from "node:assert/strict";

import plugin from "../index.js";
import { createBridgeModule } from "../lib/bridge.js";

const AGENT = "advisor";
const TITLE_PREFIX = "Advisor: ";

function makeHarness({
  createImpl,
  getImpl,
  listImpl,
  promptImpl,
  syntheticImpl,
  storageImpl,
} = {}) {
  const calls = {
    create: [],
    get: [],
    list: [],
    prompt: [],
    synthetic: [],
    storageGet: [],
    storageSet: [],
    forbidden: [],
  };
  const sessions = new Map();
  const store = new Map();
  let created = 0;

  const ctx = {
    storage: {
      async get(key) {
        calls.storageGet.push(key);
        if (storageImpl && storageImpl.get) {
          return storageImpl.get(key, store);
        }
        return store.get(key);
      },
      async set(key, value) {
        calls.storageSet.push({ key, value: structuredClone(value) });
        if (storageImpl && storageImpl.set) {
          return storageImpl.set(key, value, store);
        }
        store.set(key, structuredClone(value));
      },
      async remove(key) {
        calls.forbidden.push("storage.remove " + key);
        store.delete(key);
      },
    },
    session: {
      async create(input) {
        calls.create.push(input);
        if (createImpl) return createImpl(input, calls);
        created += 1;
        const record = {
          id: "ses_advisor_" + created,
          title: input.title,
          agent: input.agent,
        };
        sessions.set(record.id, record);
        return record;
      },
      async get(input) {
        calls.get.push(input);
        if (getImpl) return getImpl(input, sessions);
        return sessions.get(input.sessionID) ?? null;
      },
      async list(input) {
        calls.list.push(input);
        if (listImpl) return listImpl(input, sessions);
        return { data: Array.from(sessions.values()), cursor: {} };
      },
      async prompt(input) {
        calls.prompt.push(input);
        if (promptImpl) return promptImpl(input, calls);
        return { ok: true };
      },
      async synthetic(input) {
        calls.synthetic.push(input);
        if (syntheticImpl) return syntheticImpl(input, calls);
        return { ok: true };
      },
      async clear() {
        calls.forbidden.push("session.clear");
      },
      async compact() {
        calls.forbidden.push("session.compact");
      },
      async remove() {
        calls.forbidden.push("session.remove");
      },
      async delete() {
        calls.forbidden.push("session.delete");
      },
    },
  };

  const bridge = createBridgeModule({
    ctx,
    options: { agent: AGENT, titlePrefix: TITLE_PREFIX },
  });

  return {
    bridge,
    calls,
    sessions,
    store,
    orchestrator: { sessionID: "ses_orch", agent: "orchestrator" },
    advisor: { sessionID: "ses_advisor_1", agent: AGENT },
    otherAdvisor: { sessionID: "ses_orphan", agent: AGENT },
  };
}

test("exposes the exact direct tool names and strict input schemas", () => {
  const h = makeHarness();
  assert.deepEqual(Object.keys(h.bridge.tools).sort(), [
    "advisor_inform",
    "advisor_start",
  ]);
  for (const tool of Object.values(h.bridge.tools)) {
    assert.equal(tool.options.codemode, false);
    assert.equal(tool.input.type, "object");
    assert.equal(tool.input.additionalProperties, false);
  }
  assert.deepEqual(h.bridge.tools.advisor_start.input.required, [
    "topic",
    "summary",
  ]);
  assert.equal(h.bridge.tools.advisor_inform.name, "advisor_inform");
  assert.deepEqual(h.bridge.tools.advisor_inform.input, {
    type: "object",
    additionalProperties: false,
    properties: {
      report: {
        type: "string",
        description: "The advisor's update for the orchestrating session.",
      },
    },
    required: ["report"],
  });
});

test("advisor_start creates one root session, maps both ways, and prompts", async () => {
  const h = makeHarness();
  const result = await h.bridge.tools.advisor_start.execute(
    {
      topic: "Transport choice",
      summary: "Pick stdio or HTTP for the advisor bridge.",
    },
    h.orchestrator,
  );

  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.calls.create[0], {
    title: "Advisor: Transport choice",
    agent: AGENT,
  });
  assert.equal("parentID" in h.calls.create[0], false);

  assert.equal(h.calls.get.length, 0);
  assert.equal(h.calls.prompt.length, 1);
  assert.equal(h.calls.prompt[0].sessionID, "ses_advisor_1");
  assert.equal(h.calls.prompt[0].delivery, "queue");
  assert.match(h.calls.prompt[0].text, /Transport choice/);
  assert.match(h.calls.prompt[0].text, /Pick stdio or HTTP/);
  assert.match(h.calls.prompt[0].text, /advice round 1 in this fixed advisor session/);
  assert.match(h.calls.prompt[0].text, /advisor_inform/);

  const forward = h.store.get("advisor.fixed.ses_orch");
  assert.equal(forward.advisorSessionID, "ses_advisor_1");
  assert.equal(forward.topic, "Transport choice");
  assert.equal(typeof forward.createdAt, "string");

  const reverse = h.store.get("advisor.session.ses_advisor_1");
  assert.deepEqual(reverse, {
    orchestratorSessionID: "ses_orch",
    topic: "Transport choice",
    createdAt: forward.createdAt,
  });

  assert.equal(result.metadata.ok, true);
  assert.equal(result.metadata.sessionID, "ses_advisor_1");
  assert.equal(result.metadata.title, "Advisor: Transport choice");
  assert.match(result.content, /ses_advisor_1/);
  assert.match(result.content, /created/);
  assert.equal(h.calls.forbidden.length, 0);
});

test("second advise reuses the session, keeps the title and createdAt, and refreshes the topic", async () => {
  const h = makeHarness();
  await h.bridge.tools.advisor_start.execute(
    { topic: "First topic", summary: "First summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const second = await h.bridge.tools.advisor_start.execute(
    { topic: "Second topic", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.get.length, 1);
  assert.equal(h.calls.get[0].sessionID, "ses_advisor_1");
  assert.equal(h.calls.list.length, 0);
  assert.equal(h.calls.prompt.length, 2);
  assert.equal(h.calls.prompt[0].sessionID, "ses_advisor_1");
  assert.equal(h.calls.prompt[1].sessionID, "ses_advisor_1");
  assert.equal(h.calls.prompt[1].sessionID, h.calls.prompt[0].sessionID);
  assert.equal(h.calls.prompt[1].delivery, "queue");
  assert.match(h.calls.prompt[1].text, /Second topic/);
  assert.match(h.calls.prompt[1].text, /Second summary/);
  assert.match(h.calls.prompt[1].text, /new advice round/i);
  assert.match(h.calls.prompt[1].text, /ongoing advisory thread/i);
  assert.match(h.calls.prompt[1].text, /keep all earlier conversation context/i);
  assert.doesNotMatch(h.calls.prompt[1].text, /advice round 1/);

  const forward = h.store.get("advisor.fixed.ses_orch");
  const reverse = h.store.get("advisor.session.ses_advisor_1");
  assert.equal(forward.advisorSessionID, "ses_advisor_1");
  assert.equal(forward.topic, "Second topic");
  assert.equal(forward.createdAt, forwardBefore.createdAt);
  assert.deepEqual(reverse, {
    orchestratorSessionID: "ses_orch",
    topic: "Second topic",
    createdAt: reverseBefore.createdAt,
  });
  assert.equal(second.metadata.ok, true);
  assert.equal(second.metadata.sessionID, "ses_advisor_1");
  assert.equal(second.metadata.title, "Advisor: First topic");
  assert.equal(second.metadata.reused, true);
  assert.equal(h.calls.forbidden.length, 0);
});

test("advisor_start rejects the advisor caller and empty input", async () => {
  const h = makeHarness();
  const advisorCall = await h.bridge.tools.advisor_start.execute(
    { topic: "Topic", summary: "Summary" },
    h.advisor,
  );
  const emptyTopic = await h.bridge.tools.advisor_start.execute(
    { topic: "   ", summary: "Summary" },
    h.orchestrator,
  );
  const emptySummary = await h.bridge.tools.advisor_start.execute(
    { topic: "Topic", summary: "  \n " },
    h.orchestrator,
  );

  assert.equal(advisorCall.metadata.ok, false);
  assert.equal(emptyTopic.metadata.ok, false);
  assert.equal(emptySummary.metadata.ok, false);
  assert.match(emptyTopic.content, /topic/);
  assert.match(emptySummary.content, /summary/);
  assert.equal(h.calls.create.length, 0);
  assert.equal(h.calls.prompt.length, 0);
});

test("a failed opening prompt reports the created session id", async () => {
  const h = makeHarness({
    promptImpl() {
      throw new Error("model unavailable");
    },
  });
  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Topic", summary: "Summary" },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.equal(result.metadata.sessionID, "ses_advisor_1");
  assert.match(result.content, /ses_advisor_1/);
  assert.match(result.content, /model unavailable/);
  assert.match(result.content, /manually/);
  assert.ok(h.store.has("advisor.fixed.ses_orch"));
  assert.ok(h.store.has("advisor.session.ses_advisor_1"));
});

test("a missing/deleted advisor session is recreated on the next advise", async () => {
  const h = makeHarness();
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(h.calls.create.length, 2);
  assert.equal(result.metadata.ok, true);
  assert.equal(result.metadata.sessionID, "ses_advisor_2");
  assert.equal(
    h.store.get("advisor.fixed.ses_orch").advisorSessionID,
    "ses_advisor_2",
  );
  assert.deepEqual(h.store.get("advisor.session.ses_advisor_2"), {
    orchestratorSessionID: "ses_orch",
    topic: "Two",
    createdAt: h.store.get("advisor.fixed.ses_orch").createdAt,
  });
  // The dead session's reverse mapping is left alone; nothing is deleted.
  assert.ok(h.store.has("advisor.session.ses_advisor_1"));
  assert.equal(h.calls.forbidden.length, 0);
});

test("a transient get error with the session present returns an error and does not recreate", async () => {
  const h = makeHarness({
    getImpl() {
      throw new Error("transient storage hiccup");
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /transient storage hiccup/);
  assert.match(result.content, /still exists/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.get.length, 1);
  assert.equal(h.calls.list.length, 1);
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.prompt.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("a confirmed absence after a get error recreates the session", async () => {
  const h = makeHarness({
    getImpl(input, sessions) {
      const found = sessions.get(input.sessionID);
      if (found) return found;
      const err = new Error("session not found");
      err._tag = "SessionNotFoundError";
      throw err;
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(h.calls.get.length, 1);
  assert.equal(h.calls.list.length, 0);
  assert.equal(h.calls.create.length, 2);
  assert.equal(result.metadata.ok, true);
  assert.equal(result.metadata.sessionID, "ses_advisor_2");
  assert.equal(
    h.store.get("advisor.fixed.ses_orch").advisorSessionID,
    "ses_advisor_2",
  );
});

test("a failed absence confirmation returns an error and does not recreate", async () => {
  const h = makeHarness({
    listImpl() {
      throw new Error("session list unavailable");
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /could not confirm/);
  assert.match(result.content, /session list unavailable/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.list.length, 1);
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("a malformed list cursor returns an error and does not recreate", async () => {
  const h = makeHarness({
    getImpl() {
      throw new Error("transient storage hiccup");
    },
    listImpl() {
      return { data: [{ id: "ses_other" }], cursor: { next: 42 } };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /could not confirm/);
  assert.match(result.content, /malformed cursor\.next/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.list.length, 1);
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("a repeated list cursor returns an error and does not recreate", async () => {
  const h = makeHarness({
    getImpl() {
      throw new Error("transient storage hiccup");
    },
    listImpl() {
      return { data: [{ id: "ses_other" }], cursor: { next: "same-page" } };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /could not confirm/);
  assert.match(result.content, /repeated pagination cursor same-page/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.list.length, 2);
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("list pagination that never finishes returns an error and does not recreate", async () => {
  let pages = 0;
  const h = makeHarness({
    getImpl() {
      throw new Error("transient storage hiccup");
    },
    listImpl() {
      pages += 1;
      return {
        data: [{ id: "ses_other_" + pages }],
        cursor: { next: "page-" + (pages + 1) },
      };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /could not confirm/);
  assert.match(result.content, /did not finish within 200 pages/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.list.length, 200);
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("a session found on a later list page is not treated as missing", async () => {
  const h = makeHarness({
    listImpl(input) {
      if (input.cursor === "page-2") {
        return { data: [{ id: "ses_advisor_1" }], cursor: {} };
      }
      return { data: [{ id: "ses_other" }], cursor: { next: "page-2" } };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /still exists/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.list.length, 2);
  assert.equal(h.calls.list[0].cursor, undefined);
  assert.equal(h.calls.list[1].cursor, "page-2");
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.prompt.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("a SessionNotFoundError from get recreates even when the list fails", async () => {
  const h = makeHarness({
    getImpl(input, sessions) {
      const found = sessions.get(input.sessionID);
      if (found) return found;
      const err = new Error("session not found");
      err._tag = "SessionNotFoundError";
      throw err;
    },
    listImpl() {
      throw new Error("session list unavailable");
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, true);
  assert.equal(result.metadata.sessionID, "ses_advisor_2");
  assert.equal(h.calls.get.length, 1);
  assert.equal(h.calls.list.length, 0);
  assert.equal(h.calls.create.length, 2);
  assert.equal(
    h.store.get("advisor.fixed.ses_orch").advisorSessionID,
    "ses_advisor_2",
  );
  assert.deepEqual(h.store.get("advisor.session.ses_advisor_2"), {
    orchestratorSessionID: "ses_orch",
    topic: "Two",
    createdAt: h.store.get("advisor.fixed.ses_orch").createdAt,
  });
});

test("a transient get error with the session on a later page does not recreate", async () => {
  const h = makeHarness({
    getImpl() {
      throw new Error("transient storage hiccup");
    },
    listImpl(input) {
      if (input.cursor === "page-2") {
        return { data: [{ id: "ses_advisor_1" }], cursor: {} };
      }
      return { data: [{ id: "ses_other" }], cursor: { next: "page-2" } };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /transient storage hiccup/);
  assert.match(result.content, /still exists/);
  assert.equal(h.calls.list.length, 2);
  assert.equal(h.calls.list[1].cursor, "page-2");
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
});

test("a failed later list page returns an error and does not recreate", async () => {
  const h = makeHarness({
    listImpl(input) {
      if (input.cursor === "page-2") {
        throw new Error("second page unavailable");
      }
      return { data: [{ id: "ses_other" }], cursor: { next: "page-2" } };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, false);
  assert.match(result.content, /could not confirm/);
  assert.match(result.content, /session list page 2 failed/);
  assert.match(result.content, /second page unavailable/);
  assert.match(result.content, /unchanged/);
  assert.equal(h.calls.list.length, 2);
  assert.equal(h.calls.create.length, 1);
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("page exhaustion without the session recreates it", async () => {
  const h = makeHarness({
    listImpl(input) {
      if (!input.cursor) {
        return { data: [{ id: "ses_other_1" }], cursor: { next: "page-2" } };
      }
      return { data: [{ id: "ses_other_2" }], cursor: {} };
    },
  });
  await h.bridge.tools.advisor_start.execute(
    { topic: "One", summary: "First summary." },
    h.orchestrator,
  );
  h.sessions.delete("ses_advisor_1");

  const result = await h.bridge.tools.advisor_start.execute(
    { topic: "Two", summary: "Second summary." },
    h.orchestrator,
  );

  assert.equal(result.metadata.ok, true);
  assert.equal(result.metadata.sessionID, "ses_advisor_2");
  assert.equal(h.calls.list.length, 2);
  assert.equal(h.calls.create.length, 2);
  assert.equal(
    h.store.get("advisor.fixed.ses_orch").advisorSessionID,
    "ses_advisor_2",
  );
  assert.ok(h.store.has("advisor.session.ses_advisor_2"));
});

test("the server half defaults to the shared title prefix", async () => {
  const created = [];
  const bridge = createBridgeModule({
    ctx: {
      storage: {
        async get() {
          return null;
        },
        async set() {},
      },
      session: {
        async create(input) {
          created.push(input);
          return { id: "ses_default", title: input.title };
        },
        async prompt() {
          return { ok: true };
        },
      },
    },
    options: { agent: AGENT },
  });

  const result = await bridge.tools.advisor_start.execute(
    { topic: "Topic", summary: "Summary." },
    { sessionID: "ses_orch", agent: "orchestrator" },
  );

  assert.equal(created[0].title, "Advisor: Topic");
  assert.equal(result.metadata.title, "Advisor: Topic");
});

test("advisor_inform posts a queued synthetic update and keeps both mappings", async () => {
  const h = makeHarness();
  await h.bridge.tools.advisor_start.execute(
    { topic: "Transport choice", summary: "Summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );

  const result = await h.bridge.tools.advisor_inform.execute(
    { report: "Use stdio; HTTP adds auth surface." },
    h.advisor,
  );

  assert.equal(result.metadata.ok, true);
  assert.equal(h.calls.synthetic.length, 1);
  assert.deepEqual(h.calls.synthetic[0], {
    sessionID: "ses_orch",
    text: "Advisor update (Transport choice):\n\nUse stdio; HTTP adds auth surface.",
    description: "Advisor update",
    delivery: "queue",
    resume: true,
  });
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("advisor_inform rejects the orchestrator caller and a missing mapping", async () => {
  const h = makeHarness();
  const orchestratorCall = await h.bridge.tools.advisor_inform.execute(
    { report: "Report" },
    h.orchestrator,
  );
  const orphanCall = await h.bridge.tools.advisor_inform.execute(
    { report: "Report" },
    h.otherAdvisor,
  );

  assert.equal(orchestratorCall.metadata.ok, false);
  assert.equal(orphanCall.metadata.ok, false);
  assert.match(orphanCall.content, /no orchestrator mapping/);
  assert.equal(h.calls.synthetic.length, 0);
});

test("advisor_inform can run repeatedly and a further advise round still uses the same session", async () => {
  const h = makeHarness();
  await h.bridge.tools.advisor_start.execute(
    { topic: "Topic", summary: "First summary." },
    h.orchestrator,
  );
  const createdAt = h.store.get("advisor.fixed.ses_orch").createdAt;
  await h.bridge.tools.advisor_inform.execute({ report: "first" }, h.advisor);
  await h.bridge.tools.advisor_start.execute(
    { topic: "Follow-up", summary: "Second summary." },
    h.orchestrator,
  );
  const second = await h.bridge.tools.advisor_inform.execute(
    { report: "second" },
    h.advisor,
  );

  assert.equal(second.metadata.ok, true);
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.prompt.length, 2);
  assert.equal(h.calls.prompt[0].sessionID, "ses_advisor_1");
  assert.equal(h.calls.prompt[1].sessionID, "ses_advisor_1");
  assert.equal(h.calls.synthetic.length, 2);
  assert.equal(h.calls.synthetic[0].sessionID, "ses_orch");
  assert.equal(h.calls.synthetic[1].sessionID, "ses_orch");
  assert.match(h.calls.synthetic[0].text, /^Advisor update \(Topic\):/);
  assert.match(h.calls.synthetic[1].text, /^Advisor update \(Follow-up\):/);
  assert.match(h.calls.synthetic[1].text, /second/);
  assert.equal(h.store.get("advisor.fixed.ses_orch").topic, "Follow-up");
  assert.equal(
    h.store.get("advisor.session.ses_advisor_1").topic,
    "Follow-up",
  );
  assert.equal(h.store.get("advisor.fixed.ses_orch").createdAt, createdAt);
  assert.ok(h.store.has("advisor.fixed.ses_orch"));
  assert.ok(h.store.has("advisor.session.ses_advisor_1"));
  assert.equal(h.calls.forbidden.length, 0);
});

test("advisor_inform can be called repeatedly without ending the fixed session", async () => {
  const h = makeHarness();
  await h.bridge.tools.advisor_start.execute(
    { topic: "Topic", summary: "Summary." },
    h.orchestrator,
  );
  const forwardBefore = structuredClone(h.store.get("advisor.fixed.ses_orch"));
  const reverseBefore = structuredClone(
    h.store.get("advisor.session.ses_advisor_1"),
  );
  const first = await h.bridge.tools.advisor_inform.execute(
    { report: "First update." },
    h.advisor,
  );
  const second = await h.bridge.tools.advisor_inform.execute(
    { report: "Second update." },
    h.advisor,
  );

  assert.equal(first.metadata.ok, true);
  assert.equal(second.metadata.ok, true);
  assert.match(second.content, /remains available/);
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.synthetic.length, 2);
  assert.ok(h.sessions.has("ses_advisor_1"));
  assert.deepEqual(h.store.get("advisor.fixed.ses_orch"), forwardBefore);
  assert.deepEqual(
    h.store.get("advisor.session.ses_advisor_1"),
    reverseBefore,
  );
  assert.equal(h.calls.forbidden.length, 0);
});

test("the package registers no tools when options.agent is missing", async () => {
  const originalWarn = console.warn;
  let transforms = 0;
  console.warn = () => {};
  try {
    const ctx = {
      options: { titlePrefix: TITLE_PREFIX },
      tool: {
        async transform() {
          transforms += 1;
          return { async dispose() {} };
        },
      },
    };
    const dispose = await plugin.setup(ctx);
    assert.equal(transforms, 0);
    assert.equal(typeof dispose, "function");
    await dispose();
  } finally {
    console.warn = originalWarn;
  }
});

test("the package registers both tools and disposes them on unload", async () => {
  const added = [];
  let disposed = 0;
  const ctx = {
    options: { agent: AGENT, titlePrefix: TITLE_PREFIX },
    tool: {
      async transform(edit) {
        edit({
          add(tool) {
            added.push(tool.name);
          },
        });
        return {
          async dispose() {
            disposed += 1;
          },
        };
      },
    },
  };
  const dispose = await plugin.setup(ctx);
  assert.deepEqual(added, ["advisor_start", "advisor_inform"]);
  await dispose();
  await dispose();
  assert.equal(disposed, 1);
});
