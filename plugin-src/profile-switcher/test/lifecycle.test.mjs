// profile-switcher tests: the pure generation core (lifecycle.ts).
//
// buildArtifacts turns a profile spec plus an optional base roles.json into the
// authored roles data and the three exact on-disk texts. It never writes: the
// parity test compares its strings with what scripts/roles-sync.mjs and
// scripts/roles-to-profile.mjs produce for the same roles data.
//
// Coverage:
//   1. an explicit base clone remaps an agent to a new role
//   2. same-named roles carry the base agent mapping and base tools
//   3. an agent whose base role disappears falls back to the default role
//   4. an explicit defaultRole wins over the base default-agent role
//   5. without an explicit defaultRole the mapped default agent derives it
//   6. a spec that removes the base default-agent role is invalid_spec
//   7. the removal guard is not bypassed by a role named default
//   8. unknown spec agents, missing roles, and missing defaultRole are refused
//   9. an unknown provider and an undeclared variant are refused
//  10. a model with no declared variants accepts any variant
//  11. rolesText/overlayText/profileText match the real scripts end to end
//  12. a clean spec produces no notes
//  13. a sole role and a role literally named default derive the default role
//  14. a minimal spec with no tools defaults to an empty deny list
//  15. an explicit defaultRole drives the default agent mapping into profile.json
//  16. an explicit defaultRole conflicting with the default agent mapping fails
//
// Run: node --test plugin-src/profile-switcher/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildArtifacts } from "../lifecycle.ts";
import {
  buildExpansion,
  parseModelRef,
  renderOverlay,
  syncProfile,
  validateRolesData,
} from "../../../scripts/roles-sync.mjs";
import {
  convertProfile,
  renderProfileText,
} from "../../../scripts/roles-to-profile.mjs";

const TMP_BASE = existsSync("/tmp/opencode") ? "/tmp/opencode" : os.tmpdir();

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

const AGENT_NAMES = new Set(["agent-a", "agent-b"]);
const PROVIDER_IDS = new Set(["test-provider"]);
const VARIANTS = new Map([
  [
    "test-provider",
    new Map([
      ["alpha-model", new Set(["max", "min"])],
      ["beta-model", new Set(["max"])],
    ]),
  ],
]);

function makeDeps() {
  return {
    rolesSync: {
      // The script validator takes an array; the lifecycle contract passes a Set.
      validateRolesData: (data, names) => validateRolesData(data, [...names]),
      buildExpansion,
      renderOverlay,
      parseModelRef,
    },
    rolesToProfile: { convertProfile, renderProfileText },
    agentNames: AGENT_NAMES,
    providerIds: PROVIDER_IDS,
    variants: VARIANTS,
  };
}

function build(spec, options = {}) {
  return buildArtifacts(
    {
      name: options.name ?? "demo",
      spec,
      baseRolesData: options.baseRolesData ?? null,
      defaultAgent: options.defaultAgent ?? "agent-a",
    },
    makeDeps()
  );
}

function unwrap(result) {
  assert.equal(result.ok, true, result.ok ? "" : result.message);
  return result;
}

// Base profile: two roles, two agents, one escalation ladder, base tools.
const BASE = {
  roles: {
    alpha: {
      model: "test-provider/alpha-model#max",
      description: "hard reasoning",
    },
    beta: { model: "test-provider/beta-model", description: "default work" },
  },
  agents: { "agent-a": "alpha", "agent-b": "beta" },
  escalation: ["beta", "alpha"],
  tools: { deny: ["bash"] },
};

test("an explicit base clone remaps an agent to a new role", () => {
  const base = {
    roles: { alpha: BASE.roles.alpha, beta: BASE.roles.beta },
    agents: { "agent-a": "alpha", "agent-b": "beta" },
    escalation: ["alpha", "beta"],
    tools: { deny: [] },
  };
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model#min",
        description: "lighter alpha",
      },
      gamma: { model: "test-provider/beta-model", description: "new work" },
    },
    agents: { "agent-b": "gamma" },
    defaultRole: "alpha",
    escalation: ["gamma", "alpha"],
    tools: { deny: [] },
  };

  const result = unwrap(build(spec, { baseRolesData: base }));
  assert.deepEqual(result.agentMap, {
    "agent-a": "alpha",
    "agent-b": "gamma",
  });
  assert.equal(result.defaultRole, "alpha");
  assert.deepEqual(result.escalation, ["gamma", "alpha"]);
  assert.equal(
    result.rolesData.roles.alpha.model,
    "test-provider/alpha-model#min"
  );
  assert.equal(result.rolesData.roles.alpha.description, "lighter alpha");
  assert.deepEqual(result.rolesData.tools, { deny: [] });
  assert.deepEqual(result.notes, []);
});

test("same-named roles carry the base agent mapping and base tools", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
      beta: {
        model: "test-provider/beta-model#max",
        description: "default work",
      },
    },
    defaultRole: "alpha",
  };

  const result = unwrap(build(spec, { baseRolesData: BASE }));
  assert.deepEqual(result.agentMap, {
    "agent-a": "alpha",
    "agent-b": "beta",
  });
  assert.deepEqual(result.escalation, ["beta", "alpha"]);
  assert.deepEqual(result.rolesData.tools, { deny: ["bash"] });
  assert.deepEqual(result.notes, []);
});

test("an agent whose base role disappears falls back to the default role", () => {
  const spec = {
    roles: {
      beta: { model: "test-provider/beta-model", description: "default work" },
      gamma: {
        model: "test-provider/beta-model#max",
        description: "mechanical edits",
      },
    },
    escalation: ["beta", "gamma"],
  };

  const result = unwrap(
    build(spec, { baseRolesData: BASE, defaultAgent: "agent-b" })
  );
  assert.equal(result.defaultRole, "beta");
  assert.deepEqual(result.agentMap, {
    "agent-a": "beta",
    "agent-b": "beta",
  });
  assert.equal(result.notes.length, 2);
  assert.ok(
    result.notes.some((note) =>
      note.includes('agent "agent-a" remapped from dropped role "alpha"')
    ),
    result.notes.join("\n")
  );
  assert.ok(
    result.notes.some((note) =>
      note.includes('default role "beta" derived from agents.agent-b')
    ),
    result.notes.join("\n")
  );
  assert.ok(!result.notes.some((note) => note.includes('agent "agent-b"')));
});

test("an explicit defaultRole wins over the base default-agent role", () => {
  const spec = {
    roles: {
      beta: { model: "test-provider/beta-model", description: "default work" },
      gamma: {
        model: "test-provider/beta-model#max",
        description: "mechanical edits",
      },
    },
    defaultRole: "gamma",
    escalation: ["beta", "gamma"],
  };

  const result = unwrap(build(spec, { baseRolesData: BASE }));
  assert.equal(result.defaultRole, "gamma");
  assert.deepEqual(result.agentMap, {
    "agent-a": "gamma",
    "agent-b": "beta",
  });
  assert.equal(result.notes.length, 1);
  assert.match(
    result.notes[0],
    /agent "agent-a" mapped to explicit default role "gamma"/
  );
});

test("an explicit defaultRole drives the default agent mapping into profile.json", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
      beta: { model: "test-provider/beta-model", description: "default work" },
    },
    defaultRole: "beta",
    escalation: ["alpha", "beta"],
    tools: { deny: [] },
  };

  // The base default agent (agent-a) is carried as alpha; the explicit
  // defaultRole beta must override it.
  const result = unwrap(build(spec, { baseRolesData: BASE }));
  assert.equal(result.defaultRole, "beta");
  assert.deepEqual(result.agentMap, {
    "agent-a": "beta",
    "agent-b": "beta",
  });
  const parsed = JSON.parse(result.profileText);
  assert.equal(parsed.defaultRole, "beta");
  assert.equal(result.rolesData.agents["agent-a"], "beta");
  assert.equal(result.agentMap["agent-a"], "beta");
  assert.equal(result.notes.length, 1);
  assert.match(
    result.notes[0],
    /agent "agent-a" mapped to explicit default role "beta"/
  );
});

test("an explicit defaultRole conflicting with the default agent mapping is invalid_spec", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
      beta: { model: "test-provider/beta-model", description: "default work" },
    },
    agents: { "agent-a": "alpha" },
    defaultRole: "beta",
    tools: { deny: [] },
  };

  const result = build(spec);
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_spec");
  assert.match(result.message, /conflicts/);
  assert.match(result.message, /agent-a/);
});

test("without an explicit defaultRole the mapped default agent derives it", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
      beta: { model: "test-provider/beta-model", description: "default work" },
    },
    agents: { "agent-a": "beta" },
    escalation: ["alpha", "beta"],
  };

  const result = unwrap(build(spec, { baseRolesData: BASE }));
  assert.equal(result.defaultRole, "beta");
  assert.deepEqual(result.agentMap, {
    "agent-a": "beta",
    "agent-b": "beta",
  });
  assert.deepEqual(result.notes, [
    'default role "beta" derived from agents.agent-a',
  ]);
});

test("a spec that removes the base default-agent role is invalid_spec", () => {
  const spec = {
    roles: {
      beta: { model: "test-provider/beta-model", description: "default work" },
    },
    escalation: ["beta"],
    tools: { deny: [] },
  };

  const result = build(spec, { baseRolesData: BASE });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_spec");
  assert.match(result.message, /removes/);
  assert.match(result.message, /agent-a/);
});

test("the removal guard is not bypassed by a role named default", () => {
  const spec = {
    roles: {
      default: {
        model: "test-provider/beta-model",
        description: "fallback",
      },
      gamma: {
        model: "test-provider/beta-model#max",
        description: "mechanical edits",
      },
    },
    escalation: ["default"],
    tools: { deny: [] },
  };

  const result = build(spec, { baseRolesData: BASE });
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_spec");
  assert.match(result.message, /removes/);
});

test("an unknown spec agent is refused", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
    },
    agents: { "agent-z": "alpha" },
    defaultRole: "alpha",
    tools: { deny: [] },
  };

  const result = build(spec);
  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown_agent");
  assert.match(result.message, /agent-z/);
});

test("a spec agent mapped to a missing role is refused", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
    },
    agents: { "agent-a": "omega" },
    defaultRole: "alpha",
    tools: { deny: [] },
  };

  const result = build(spec);
  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown_role");
  assert.match(result.message, /omega/);
});

test("an explicit defaultRole must name a spec role", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model",
        description: "hard reasoning",
      },
    },
    defaultRole: "omega",
    tools: { deny: [] },
  };

  const result = build(spec);
  assert.equal(result.ok, false);
  assert.equal(result.code, "invalid_spec");
  assert.match(result.message, /defaultRole/);
});

test("a role model with an unknown provider is refused", () => {
  const spec = {
    roles: {
      alpha: { model: "mystery/model", description: "hard reasoning" },
    },
    defaultRole: "alpha",
    tools: { deny: [] },
  };

  const result = build(spec);
  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown_provider");
  assert.match(result.message, /mystery/);
});

test("a role model with an undeclared variant is refused", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model#turbo",
        description: "hard reasoning",
      },
    },
    defaultRole: "alpha",
    tools: { deny: [] },
  };

  const result = build(spec);
  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown_variant");
  assert.match(result.message, /turbo/);
});

test("a model with no declared variants accepts any variant", () => {
  const spec = {
    roles: {
      gamma: {
        model: "test-provider/gamma-model#whatever",
        description: "unconstrained model",
      },
    },
    defaultRole: "gamma",
    tools: { deny: [] },
  };

  const result = unwrap(build(spec));
  assert.equal(result.defaultRole, "gamma");
  assert.equal(
    result.rolesData.roles.gamma.model,
    "test-provider/gamma-model#whatever"
  );
});

test("the three texts match the real scripts end to end", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model#max",
        description: "hard reasoning",
        tags: ["slow"],
      },
      beta: { model: "test-provider/beta-model", description: "default work" },
    },
    defaultRole: "alpha",
    escalation: ["beta", "alpha"],
    tools: { deny: ["bash"] },
  };

  const result = unwrap(build(spec, { baseRolesData: BASE }));
  const parsed = JSON.parse(result.rolesText);
  assert.deepEqual(parsed, result.rolesData);
  assert.equal(result.rolesText, JSON.stringify(result.rolesData, null, 2) + "\n");

  // The real scripts/roles-sync.mjs regenerates the overlay from roles.json.
  const root = mkdtempSync(path.join(TMP_BASE, "profile-switcher-lifecycle-"));
  roots.push(root);
  mkdirSync(path.join(root, "agents"), { recursive: true });
  for (const agent of AGENT_NAMES) {
    writeFileSync(
      path.join(root, "agents", agent + ".md"),
      "---\nmode: subagent\n---\n"
    );
  }
  mkdirSync(path.join(root, "profiles", "demo"), { recursive: true });
  writeFileSync(
    path.join(root, "profiles", "demo", "roles.json"),
    result.rolesText
  );
  const sync = syncProfile(root, "demo");
  assert.equal(sync.changed, true);
  assert.equal(
    readFileSync(path.join(root, "profiles", "demo", "opencode.jsonc"), "utf8"),
    result.overlayText
  );

  // The real scripts/roles-to-profile.mjs renders profile.json from it.
  const converted = convertProfile("demo", parsed, "agent-a");
  assert.equal(renderProfileText(converted.profile), result.profileText);
  assert.equal(JSON.parse(result.profileText).defaultRole, "alpha");
  assert.deepEqual(result.notes, []);
});

test("a clean spec produces no notes", () => {
  const spec = {
    roles: {
      alpha: {
        model: "test-provider/alpha-model#max",
        description: "hard reasoning",
      },
      beta: { model: "test-provider/beta-model", description: "default work" },
    },
    agents: { "agent-a": "alpha", "agent-b": "beta" },
    defaultRole: "alpha",
    escalation: ["beta", "alpha"],
    tools: { deny: [] },
  };

  const result = unwrap(build(spec));
  assert.deepEqual(result.notes, []);
  assert.deepEqual(result.agentMap, {
    "agent-a": "alpha",
    "agent-b": "beta",
  });
  assert.deepEqual(Object.keys(result.rolesData), [
    "roles",
    "agents",
    "escalation",
    "tools",
  ]);
});

test("with no mapping, a sole role becomes the default", () => {
  const spec = {
    roles: {
      solo: {
        model: "test-provider/beta-model",
        description: "the only role",
      },
    },
    tools: { deny: [] },
  };

  const result = unwrap(build(spec));
  assert.equal(result.defaultRole, "solo");
  assert.deepEqual(result.agentMap, {
    "agent-a": "solo",
    "agent-b": "solo",
  });
  assert.equal(result.notes.length, 3);
  assert.ok(
    result.notes.some((note) =>
      note.includes('default role "solo" derived (only role)')
    ),
    result.notes.join("\n")
  );
});

test("a role literally named default is the fallback", () => {
  const spec = {
    roles: {
      default: {
        model: "test-provider/alpha-model",
        description: "fallback",
      },
      other: {
        model: "test-provider/beta-model",
        description: "other work",
      },
    },
    tools: { deny: [] },
  };

  const result = unwrap(build(spec));
  assert.equal(result.defaultRole, "default");
  assert.deepEqual(result.agentMap, {
    "agent-a": "default",
    "agent-b": "default",
  });
  assert.ok(
    result.notes.some((note) => note.includes("derived (role named default)")),
    result.notes.join("\n")
  );
});

test("a minimal spec with no tools defaults to an empty deny list", () => {
  const spec = {
    roles: {
      default: {
        model: "test-provider/alpha-model",
        description: "the fallback role",
      },
    },
    agents: { "agent-a": "default" },
  };

  const result = unwrap(build(spec));
  assert.equal(result.defaultRole, "default");
  assert.deepEqual(result.agentMap, {
    "agent-a": "default",
    "agent-b": "default",
  });
  assert.deepEqual(result.rolesData.tools, { deny: [] });
  assert.deepEqual(result.escalation, []);
});
