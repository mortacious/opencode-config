// fusion-bootstrap injection tests (fake-ctx harness).
//
// The bootstrap injects reminders and the permission brief only; the active
// role table is owned by the role-dispatch plugin, so no test here expects a
// "Roles (" block.
//
// Coverage:
//   1. primary reminder + brief, child contract + brief, neither with a table
//   2. the active profile's roles.json agents mapping gates the primary reminder
//   3. missing or invalid roles.json -> brief only, no throw
//   4. profile resolution via the global record and the session directory
//   5. a session move re-resolves the profile (reminder gating follows it)
//   6. custom primary names and foreign primaries (capability, not a roster)
//   7. permission brief content and its 500-character cap
//   8. fail-soft when agent info is missing
//   9. plugin setup registers a working context hook (real plugin entry)
//
// Run: node --test plugin-src/fusion-bootstrap/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import plugin, { createContextHandler, formatPermissionBrief } from "../index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const TMP_BASE = existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();

const ROLES = {
  roles: {
    alpha: { model: "test-provider/alpha-model#max", description: "hard reasoning" },
    beta: { model: "test-provider/beta-model", description: "default implementation" },
    gamma: { model: "test-provider/gamma-model", description: "mechanical edits" },
    vision: { model: "test-provider/vision-model", description: "image inspection" },
  },
  agents: {
    orchestrator: "alpha",
    sidekick: "beta",
    analyst: "beta",
    reviewer: "beta",
  },
  escalation: ["gamma", "beta", "alpha"],
  tools: { deny: [] },
};

const roots = [];
after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
});

function makeConfigDir({ roles, activeProfile, profiles } = {}) {
  const root = mkdtempSync(path.join(TMP_BASE, "bootstrap-roles-test-"));
  roots.push(root);
  const fixtures = new Map([["demo", roles]]);
  for (const [name, value] of Object.entries(profiles || {})) fixtures.set(name, value);
  for (const [name, value] of fixtures) {
    const dir = path.join(root, "profiles", name);
    mkdirSync(dir, { recursive: true });
    if (value === undefined) continue;
    writeFileSync(
      path.join(dir, "roles.json"),
      typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n",
    );
  }
  if (activeProfile !== undefined) {
    writeFileSync(path.join(root, ".active-profile"), activeProfile);
  }
  return root;
}

function demoEnv(root) {
  return { OPENCODE_CONFIG: path.join(root, "profiles", "demo", "opencode.jsonc") };
}

const SESSIONS = {
  ses_root: { parentID: undefined },
  ses_child: { parentID: "ses_root" },
};

async function getSession({ sessionID }) {
  return SESSIONS[sessionID];
}

// Fake agent domain: the real ctx.agent.get returns { data: Agent.Info }, where
// Info carries the merged permissions array for that agent.
const AGENTS = {
  orchestrator: {
    name: "orchestrator",
    mode: "primary",
    permissions: [
      { action: "read", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "deny" },
      { action: "webfetch", resource: "*", effect: "allow" },
      { action: "web_*", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "sidekick", effect: "allow" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "shell", resource: "rm*", effect: "deny" },
      { action: "shell", resource: "*>*", effect: "deny" },
      { action: "shell", resource: "git commit*", effect: "allow" },
    ],
  },
  sidekick: {
    name: "sidekick",
    mode: "subagent",
    permissions: [
      { action: "read", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "shell", resource: "git commit*", effect: "deny" },
      { action: "shell", resource: "git push*", effect: "deny" },
      { action: "subagent", resource: "*", effect: "deny" },
    ],
  },
  reviewer: {
    name: "reviewer",
    mode: "subagent",
    permissions: [
      { action: "edit", resource: "*", effect: "deny" },
      { action: "webfetch", resource: "*", effect: "deny" },
      { action: "web_*", resource: "*", effect: "deny" },
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "analyst", effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      { action: "shell", resource: "git*", effect: "allow" },
      { action: "shell", resource: "cat*", effect: "allow" },
      { action: "shell", resource: "git commit*", effect: "deny" },
      { action: "shell", resource: "*>*", effect: "deny" },
    ],
  },
  "vault-primary": {
    name: "vault-primary",
    mode: "primary",
    permissions: [
      { action: "read", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "deny" },
    ],
  },
  "alt-agent": {
    name: "alt-agent",
    mode: "primary",
    permissions: [{ action: "read", resource: "*", effect: "allow" }],
  },
  "probe-agent": {
    name: "probe-agent",
    mode: "primary",
    permissions: [{ action: "read", resource: "*", effect: "allow" }],
  },
};

async function getAgent({ agentID }) {
  const agent = AGENTS[agentID];
  return agent ? { data: agent } : undefined;
}

function systemText(input) {
  assert.equal(input.system.length, 1, "exactly one bootstrap part");
  return input.system[0].text;
}

function assertNoTable(text) {
  assert.equal(text.includes("Roles ("), false, "no role table is injected");
}

test("primary reminder and child contract carry no role table", async () => {
  const root = makeConfigDir({ roles: ROLES });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });

  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const primaryText = systemText(primary);
  assert.ok(primaryText.startsWith("Fusion bootstrap:"));
  assert.ok(primaryText.includes("check the skill catalog"));
  assert.ok(primaryText.includes('Fusion permissions for agent "orchestrator"'));
  assertNoTable(primaryText);

  const child = { agent: "sidekick", sessionID: "ses_child", system: [] };
  await handler(child);
  const childText = systemText(child);
  assert.ok(childText.includes("SKILLS:"), "child keeps the canary contract");
  assert.ok(childText.includes('Fusion permissions for agent "sidekick"'));
  assertNoTable(childText);
});

test("the profile's agent mapping gates the reminder", async () => {
  const custom = {
    roles: {
      deep: { model: "test-provider/deep-model#max", description: "deep reasoning" },
      quick: { model: "test-provider/quick-model", description: "quick edits" },
    },
    agents: { orchestrator: "deep", sidekick: "quick" },
    escalation: ["quick", "deep"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({ roles: custom });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });

  const mapped = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(mapped);
  const mappedText = systemText(mapped);
  assert.ok(mappedText.includes("check the skill catalog"));
  assertNoTable(mappedText);

  // vault-primary resolves to primary mode but the profile does not map it.
  const foreign = { agent: "vault-primary", sessionID: "ses_root", system: [] };
  await handler(foreign);
  const foreignText = systemText(foreign);
  assert.ok(!foreignText.includes("check the skill catalog"), "no Fusion reminder");
  assert.ok(foreignText.includes('Fusion permissions for agent "vault-primary"'));
  assertNoTable(foreignText);
});

test("missing roles.json injects the brief only", async () => {
  const root = makeConfigDir();
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Fusion permissions for agent "orchestrator"'));
  assert.ok(!text.includes("check the skill catalog"), "no reminder without a mapping");
  assertNoTable(text);
});

test("invalid roles.json does not throw and injects the brief only", async () => {
  const root = makeConfigDir({ roles: '{ "roles": ' });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Fusion permissions for agent "orchestrator"'));
  assert.ok(!text.includes("check the skill catalog"), "no reminder without a mapping");
  assertNoTable(text);
});

test("profile resolution falls back to the global record", async () => {
  const root = makeConfigDir({ roles: ROLES, activeProfile: "global\tdemo\n" });
  const handler = createContextHandler({ configDir: root, env: {}, getSession, getAgent });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes("check the skill catalog"));
  assertNoTable(text);
});

test("profile resolution follows the session directory", async () => {
  const probeDir = mkdtempSync(path.join(TMP_BASE, "bootstrap-probe-dir-"));
  roots.push(probeDir);
  const probeRoles = {
    roles: { probe: { model: "test-provider/probe-model", description: "probe role" } },
    agents: { "probe-agent": "probe" },
    escalation: ["probe"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({
    activeProfile: "location\t" + probeDir + "\tprobe\n",
    profiles: { probe: probeRoles },
  });
  const handler = createContextHandler({
    configDir: root,
    env: {},
    getSession: async () => ({ location: { directory: probeDir } }),
    getAgent,
  });
  // orchestrator is not mapped by the probe profile; probe-agent is, so a
  // reminder here proves the directory-selected profile was used.
  const primary = { agent: "probe-agent", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes("check the skill catalog"));
  assertNoTable(text);
});

test("a session move re-resolves the profile for reminder gating", async () => {
  const dirA = mkdtempSync(path.join(TMP_BASE, "bootstrap-move-a-"));
  const dirB = mkdtempSync(path.join(TMP_BASE, "bootstrap-move-b-"));
  roots.push(dirA, dirB);
  const altRoles = {
    roles: { alt: { model: "test-provider/alt-model", description: "alt role" } },
    agents: { "alt-agent": "alt" },
    escalation: ["alt"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({
    roles: ROLES,
    activeProfile:
      ["location\t" + dirA + "\tdemo", "location\t" + dirB + "\talt"].join("\n") + "\n",
    profiles: { alt: altRoles },
  });
  let directory = dirA;
  const handler = createContextHandler({
    configDir: root,
    env: {},
    getSession: async () => ({ location: { directory } }),
    getAgent,
  });

  const first = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(first);
  assert.ok(systemText(first).includes("check the skill catalog"));
  assertNoTable(systemText(first));

  directory = dirB;
  const second = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(second);
  assert.ok(
    !systemText(second).includes("check the skill catalog"),
    "the alt profile does not map orchestrator",
  );
  assertNoTable(systemText(second));

  const third = { agent: "alt-agent", sessionID: "ses_root", system: [] };
  await handler(third);
  assert.ok(
    systemText(third).includes("check the skill catalog"),
    "the alt profile maps alt-agent",
  );
  assertNoTable(systemText(third));
});

test("a custom primary name gets the reminder", async () => {
  const custom = {
    roles: {
      deep: { model: "test-provider/deep-model#max", description: "deep reasoning" },
      quick: { model: "test-provider/quick-model", description: "quick edits" },
    },
    agents: { lead: "deep", helper: "quick" },
    escalation: ["quick", "deep"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({ roles: custom });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent: async ({ agentID }) =>
      agentID === "lead"
        ? {
            data: {
              name: "lead",
              mode: "primary",
              permissions: [
                { action: "read", resource: "*", effect: "allow" },
                { action: "shell", resource: "*", effect: "allow" },
                { action: "shell", resource: "git commit*", effect: "deny" },
              ],
            },
          }
        : undefined,
  });
  const primary = { agent: "lead", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.startsWith("Fusion bootstrap:"));
  assert.ok(text.includes("check the skill catalog"));
  assert.ok(text.includes('Fusion permissions for agent "lead"'));
  assertNoTable(text);
});

test("a primary outside the mapping gets the brief only", async () => {
  const root = makeConfigDir({ roles: ROLES });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "vault-primary", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Fusion permissions for agent "vault-primary"'));
  assert.ok(!text.includes("check the skill catalog"), "no Fusion reminder");
  assert.ok(!text.startsWith("Fusion bootstrap:"), "reminder stays off a foreign primary");
  assertNoTable(text);
});

test("a primary with no resolvable roles.json gets the brief only", async () => {
  const root = makeConfigDir({ roles: ROLES });
  const handler = createContextHandler({
    configDir: root,
    env: {},
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Fusion permissions for agent "orchestrator"'));
  assert.ok(!text.includes("check the skill catalog"), "no reminder without a mapping");
  assertNoTable(text);
});

test("a root session without a resolved primary mode gets no nudge", async () => {
  const root = makeConfigDir({ roles: ROLES });
  const variants = [
    {},
    { getAgent: async () => undefined },
    { getAgent: async () => ({ data: { name: "ghost" } }) },
    {
      getAgent: async () => {
        throw new Error("agent lookup failed");
      },
    },
  ];
  for (const extra of variants) {
    const handler = createContextHandler({
      configDir: root,
      env: demoEnv(root),
      getSession,
      ...extra,
    });
    const session = { agent: "lead", sessionID: "ses_root", system: [] };
    await handler(session);
    assert.equal(session.system.length, 0, "no part without a resolved primary mode");
  }

  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const subagentOnRoot = { agent: "reviewer", sessionID: "ses_root", system: [] };
  await handler(subagentOnRoot);
  assert.equal(subagentOnRoot.system.length, 0, "subagent mode is not a primary");
});

test("child permission brief: sidekick edit allow, shell allow-with-denies", async () => {
  const root = makeConfigDir();
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const child = { agent: "sidekick", sessionID: "ses_child", system: [] };
  await handler(child);
  const text = systemText(child);
  assert.ok(text.startsWith("Fusion bootstrap:"), "child contract stays first");
  assert.ok(text.includes("SKILLS:"), "child keeps the canary contract");
  assert.ok(text.includes('Fusion permissions for agent "sidekick"'));
  assert.ok(text.includes("- edit: allow"));
  assert.ok(text.includes("- shell: allow by default with 2 deny rules"));
  assert.ok(text.includes("- subagent: deny"));
  assert.ok(
    text.includes("Unmatched calls fall back to the profile default effect (often ask)."),
  );
  assertNoTable(text);
});

test("child permission brief: reviewer is shell deny-by-default listing families", async () => {
  const root = makeConfigDir();
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const child = { agent: "reviewer", sessionID: "ses_child", system: [] };
  await handler(child);
  const text = systemText(child);
  assert.ok(text.includes('Fusion permissions for agent "reviewer"'));
  assert.ok(text.includes("- edit: deny (no file writes)"));
  assert.ok(text.includes("- shell: deny by default; allowed: git, cat"));
  assert.ok(text.includes("- webfetch: deny; web_* tools: deny"));
  assert.ok(text.includes("- subagent: deny (allowed: analyst)"));
});

test("the permission brief stays within its 500-character target", () => {
  const brief = formatPermissionBrief("reviewer", AGENTS.reviewer.permissions);
  assert.ok(brief.length > 0);
  assert.ok(brief.length <= 500, "brief length " + brief.length);
  const sidekick = formatPermissionBrief("sidekick", AGENTS.sidekick.permissions);
  assert.ok(sidekick.length <= 500, "brief length " + sidekick.length);
});

test("primary receives the permission brief and the reminder", async () => {
  const root = makeConfigDir({ roles: ROLES });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Fusion permissions for agent "orchestrator"'));
  assert.ok(text.includes("- edit: deny (no file writes)"));
  assert.ok(text.includes("- shell: allow by default with 2 deny rules"));
  assert.ok(text.includes("- subagent: deny (allowed: sidekick)"));
  assert.ok(text.includes("check the skill catalog"));
  assertNoTable(text);
});

test("missing agent info injects no brief and never throws", async () => {
  const root = makeConfigDir();
  const throwing = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent: async () => {
      throw new Error("agent lookup failed");
    },
  });
  const child = { agent: "ghost", sessionID: "ses_child", system: [] };
  await throwing(child);
  assert.ok(!systemText(child).includes("Fusion permissions"));

  const undefinedInfo = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent: async () => undefined,
  });
  const other = { agent: "ghost", sessionID: "ses_child", system: [] };
  await undefinedInfo(other);
  assert.ok(!systemText(other).includes("Fusion permissions"));

  const bare = createContextHandler({ configDir: root, env: demoEnv(root), getSession });
  const plain = { agent: "sidekick", sessionID: "ses_child", system: [] };
  await bare(plain);
  assert.ok(!systemText(plain).includes("Fusion permissions"));
});

test("plugin setup registers a hook and injects no role table", async () => {
  const savedConfig = process.env.OPENCODE_CONFIG;
  const savedLog = console.log;
  let handler;
  const ctx = {
    session: {
      get: async ({ sessionID }) => SESSIONS[sessionID],
      hook: async (name, fn) => {
        assert.equal(name, "context");
        handler = fn;
        return { dispose() {} };
      },
    },
    agent: { get: getAgent },
  };
  try {
    process.env.OPENCODE_CONFIG = path.join(
      REPO_ROOT,
      "profiles",
      "default",
      "opencode.jsonc",
    );
    console.log = () => {};
    const dispose = await plugin.setup(ctx);
    assert.equal(typeof handler, "function", "setup registers the context handler");

    const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
    await handler(primary);
    const text = systemText(primary);
    assert.ok(text.includes("check the skill catalog"));
    assert.ok(text.includes('Fusion permissions for agent "orchestrator"'));
    assertNoTable(text);

    const child = { agent: "sidekick", sessionID: "ses_child", system: [] };
    await handler(child);
    assertNoTable(systemText(child));
    assert.ok(
      systemText(child).includes('Fusion permissions for agent "sidekick"'),
      "plugin wiring passes the agent domain through to the brief",
    );

    await dispose();
  } finally {
    console.log = savedLog;
    if (savedConfig === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = savedConfig;
  }
});
