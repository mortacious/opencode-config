// fusion-bootstrap role-injection tests (fake-ctx harness).
//
// Coverage:
//   1. an active profile with roles.json -> the PRIMARY part carries the full
//      role contract (rows, agent defaults, escalation ladder, rules); a child
//      session gets the SKILLS contract and no contract
//   2. missing roles.json -> permission brief only, no reminder, no table
//   3. invalid roles.json -> no throw, no reminder, no table
//   4. profile resolution falls back to the global .active-profile record
//   5. the plugin setup registers a working context hook (real plugin entry)
//   6. the permission brief: sidekick (edit allow, shell allow-with-denies),
//      reviewer (shell deny-by-default listing allowed families), primary
//      (brief plus role table), and missing agent info (no brief, no throw)
//   7. capability detection: any agent whose info reports mode "primary" gets
//      the primary nudge (a custom name proves no roster is hardcoded), and
//      a root session whose agent mode cannot be resolved gets no nudge
//   8. the reminder is gated on the profile's roles agents mapping: a primary
//      it does not list gets the brief (plus table) and no Fusion reminder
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
    beta: {
      model: "test-provider/beta-model",
      description: "default implementation",
    },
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
      { action: "websearch", resource: "*", effect: "allow" },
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
      { action: "websearch", resource: "*", effect: "deny" },
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "analyst", effect: "allow" },
      { action: "shell", resource: "*", effect: "deny" },
      { action: "shell", resource: "git*", effect: "allow" },
      { action: "shell", resource: "cat*", effect: "allow" },
      { action: "shell", resource: "git commit*", effect: "deny" },
      { action: "shell", resource: "*>*", effect: "deny" },
    ],
  },
  // A primary this profile's roles.json does not list: its own project's
  // primary, not a Fusion one.
  "vault-primary": {
    name: "vault-primary",
    mode: "primary",
    permissions: [
      { action: "read", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "deny" },
    ],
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

test("primary carries the active profile's role table; child does not", async () => {
  const root = makeConfigDir({ roles: ROLES });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });

  for (const agent of ["orchestrator"]) {
    const primary = { agent, sessionID: "ses_root", system: [] };
    await handler(primary);
    const text = systemText(primary);
    assert.ok(text.startsWith("Fusion bootstrap:"), agent);
    assert.ok(text.includes("Roles (profile demo):"), agent);
    assert.ok(text.includes("- alpha: test-provider/alpha-model#max - hard reasoning"), agent);
    assert.ok(
      text.includes("- beta: test-provider/beta-model - default implementation"),
      agent,
    );
    assert.ok(
      text.includes("- gamma: test-provider/gamma-model - mechanical edits"),
      agent,
    );
    assert.ok(
      text.includes("- vision: test-provider/vision-model - image inspection"),
      agent,
    );
    assert.ok(
      text.includes("Agent defaults: orchestrator=alpha, sidekick=beta, analyst=beta, reviewer=beta"),
      agent,
    );
    assert.ok(
      text.includes("Escalation ladder: gamma -> beta -> alpha"),
      agent,
    );
    assert.ok(
      text.includes(
        "Rules: pick a role per delegation; pass its literal model id as the subagent model; " +
          "on a miss escalate one rung (skill fusion-delegation-spec).",
      ),
      agent,
    );
  }

  const child = { agent: "analyst", sessionID: "ses_child", system: [] };
  await handler(child);
  const childText = systemText(child);
  assert.ok(childText.includes("SKILLS:"), "child keeps the canary contract");
  assert.ok(!childText.includes("Roles (profile"), "child injection has no role table");
});

test("custom role names render from the file with nothing hardcoded", async () => {
  const custom = {
    roles: {
      deep: { model: "test-provider/deep-model#max", description: "deep reasoning" },
      quick: { model: "test-provider/quick-model", description: "quick mechanical edits" },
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
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes("- deep: test-provider/deep-model#max - deep reasoning"));
  assert.ok(text.includes("- quick: test-provider/quick-model - quick mechanical edits"));
  assert.ok(text.includes("Agent defaults: orchestrator=deep, sidekick=quick"));
  assert.ok(text.includes("Escalation ladder: quick -> deep"));
  assert.ok(
    !/(^|\n)- (alpha|beta|gamma|vision): /.test(text),
    "no hardcoded role names leak into the block",
  );
  assert.ok(text.indexOf("- deep:") < text.indexOf("- quick:"), "file order is preserved");
});

test("the primary block renders the exact role contract shape and order", async () => {
  const single = {
    roles: {
      solo: { model: "test-provider/solo-model#max", description: "solo work" },
    },
    agents: { orchestrator: "solo" },
    escalation: ["solo"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({ roles: single });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const expected = [
    "Roles (profile demo):",
    "- solo: test-provider/solo-model#max - solo work",
    "Agent defaults: orchestrator=solo",
    "Escalation ladder: solo",
    "Rules: pick a role per delegation; pass its literal model id as the subagent model; " +
      "on a miss escalate one rung (skill fusion-delegation-spec).",
  ].join("\n");
  assert.ok(systemText(primary).endsWith(expected), "contract text and order are exact");
});

test("an empty role model renders unavailable in the injected table", async () => {
  const data = {
    roles: {
      alpha: { model: "test-provider/alpha-model", description: "hard reasoning" },
      vision: { model: "", description: "image inspection" },
    },
    agents: { orchestrator: "alpha" },
    escalation: ["alpha"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({ roles: data });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  assert.ok(
    systemText(primary).includes("- vision: unavailable - image inspection"),
    "an empty model is rendered, not dropped",
  );
});

test("an overlong role table collapses and the block stays within 15 lines", async () => {
  const roles = {};
  for (let i = 1; i <= 20; i += 1) {
    const name = "role" + String(i).padStart(2, "0");
    roles[name] = { model: "test-provider/model-" + i, description: "role number " + i };
  }
  const many = {
    roles,
    agents: { orchestrator: "role01" },
    escalation: ["role01"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({ roles: many });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  const block = text.slice(text.indexOf("Roles (profile demo):"));
  const lines = block.split("\n");
  assert.ok(lines.length <= 15, "role contract length " + lines.length);
  assert.ok(lines.includes("- ... 10 more"), "overflow marker counts the omitted roles");
  assert.ok(!block.includes("role11:"), "roles past the cap are omitted");
});

test("a role without a description renders no description segment", async () => {
  const sparse = {
    roles: {
      alpha: { model: "test-provider/alpha-model#max", description: "hard reasoning" },
      beta: { model: "test-provider/beta-model" },
    },
    agents: { orchestrator: "alpha", sidekick: "beta" },
    escalation: ["beta", "alpha"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({ roles: sparse });
  const handler = createContextHandler({
    configDir: root,
    env: demoEnv(root),
    getSession,
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Roles (profile demo)'));
  assert.ok(text.includes("- alpha: test-provider/alpha-model#max - hard reasoning"));
  assert.ok(text.includes("\n- beta: test-provider/beta-model\n"), "no trailing segment");
});

test("missing roles.json injects the brief only, without a reminder or role table", async () => {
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
  assert.ok(!text.includes("check the skill catalog"), "no reminder without a role table");
  assert.ok(!text.includes("Roles (profile"));
});

test("invalid roles.json does not throw and injects no reminder or role table", async () => {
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
  assert.ok(!text.includes("check the skill catalog"), "no reminder without a role table");
  assert.ok(!text.includes("Roles (profile"));
});

test("profile resolution falls back to the .active-profile global record", async () => {
  const root = makeConfigDir({ roles: ROLES, activeProfile: "global\tdemo\n" });
  const handler = createContextHandler({ configDir: root, env: {}, getSession, getAgent });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  assert.ok(systemText(primary).includes('Roles (profile demo)'));
});

test("profile resolution follows the session directory (wiring)", async () => {
  const probeDir = mkdtempSync(path.join(TMP_BASE, "bootstrap-probe-dir-"));
  roots.push(probeDir);
  const probeRoles = {
    roles: { probe: { model: "test-provider/probe-model", description: "probe role" } },
    agents: { orchestrator: "probe" },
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
    getSession: async ({ sessionID }) => ({ location: { directory: probeDir } }),
    getAgent,
  });
  const primary = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(primary);
  const text = systemText(primary);
  assert.ok(text.includes('Roles (profile probe)'), "wired directory names the probe profile");
  assert.ok(text.includes("- probe: test-provider/probe-model - probe role"));
});

test("a session move re-resolves the directory on the next request (no stale profile)", async () => {
  const dirA = mkdtempSync(path.join(TMP_BASE, "bootstrap-move-a-"));
  const dirB = mkdtempSync(path.join(TMP_BASE, "bootstrap-move-b-"));
  roots.push(dirA, dirB);
  const altRoles = {
    roles: { alt: { model: "test-provider/alt-model", description: "alt role" } },
    agents: { orchestrator: "alt" },
    escalation: ["alt"],
    tools: { deny: [] },
  };
  const root = makeConfigDir({
    roles: ROLES,
    activeProfile: ["location\t" + dirA + "\tdemo", "location\t" + dirB + "\talt"].join("\n") + "\n",
    profiles: { alt: altRoles },
  });
  let directory = dirA;
  const handler = createContextHandler({
    configDir: root,
    env: {},
    getSession: async ({ sessionID }) => ({ location: { directory } }),
    getAgent,
  });
  const first = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(first);
  assert.ok(systemText(first).includes('Roles (profile demo)'));
  assert.ok(systemText(first).includes("- alpha: test-provider/alpha-model#max - hard reasoning"));

  directory = dirB;
  const second = { agent: "orchestrator", sessionID: "ses_root", system: [] };
  await handler(second);
  assert.ok(
    systemText(second).includes('Roles (profile alt)'),
    "the moved session follows its new directory",
  );
  assert.ok(!systemText(second).includes("Roles (profile demo)"), "no stale profile after the move");
});

test("a custom primary name gets the primary nudge (no hardcoded roster)", async () => {
  const custom = {
    roles: {
      deep: { model: "test-provider/deep-model#max", description: "deep reasoning" },
      quick: { model: "test-provider/quick-model", description: "quick mechanical edits" },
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
  assert.ok(text.includes('Roles (profile demo)'));
  assert.ok(text.includes("Agent defaults: lead=deep, helper=quick"));
});

test("a primary outside the role mapping gets the brief and role table but no reminder", async () => {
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
  assert.ok(text.includes('Roles (profile demo)'));
  assert.ok(!text.includes("load the fusion-workflow skill"), "no Fusion reminder");
  assert.ok(!text.startsWith("Fusion bootstrap:"), "the reminder stays off a foreign primary");
});

test("a primary with no resolvable role table gets the brief only", async () => {
  // The fixture keeps a roles.json that maps orchestrator, but no launched or
  // recorded profile names it, so the resolved profile ("default") has no
  // roles file and the table is null. The brief proves the handler ran; the
  // only reason no reminder appears is the missing table, not the mapping.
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
  assert.ok(!text.includes("Roles (profile"));
  assert.ok(!text.includes("load the fusion-workflow skill"), "no Fusion reminder");
  assert.ok(!text.includes("Fusion bootstrap:"), "no reminder without a role table");
});

test("a root session without a resolved primary mode gets no nudge (fail-soft)", async () => {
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

test("child receives the permission brief: sidekick edit allow, shell allow-with-denies", async () => {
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
  assert.ok(!text.includes("Roles (profile"), "child still has no role table");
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
  assert.ok(text.includes("- webfetch: deny; websearch: deny"));
  assert.ok(text.includes("- subagent: deny (allowed: analyst)"));
});

test("the permission brief stays within its 500-character target", () => {
  const brief = formatPermissionBrief("reviewer", AGENTS.reviewer.permissions);
  assert.ok(brief.length > 0);
  assert.ok(brief.length <= 500, "brief length " + brief.length);
  const sidekick = formatPermissionBrief("sidekick", AGENTS.sidekick.permissions);
  assert.ok(sidekick.length <= 500, "brief length " + sidekick.length);
});

test("primary receives the permission brief plus the role block", async () => {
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
  assert.ok(text.includes('Roles (profile demo)'));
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

test("plugin setup registers a hook that injects the real default-profile roles", async () => {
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
    assert.ok(text.includes('Roles (profile default)'));
    assert.ok(text.includes("opencode-go/glm-5.3-flash"));

    const child = { agent: "sidekick", sessionID: "ses_child", system: [] };
    await handler(child);
    assert.ok(!systemText(child).includes("Roles (profile"));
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
