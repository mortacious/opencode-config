// repo tooling tests: scripts/roles-sync.mjs (profile model roles -> overlays).
//
// These live under the repo scripts/ test directory because `npm test` runs
// `node --test scripts/test/`; the module under test is the repo-level role
// expander, not a plugin module.
//
// Coverage:
//   1. expansion output shape (GENERATED header, $schema, agent pins,
//      small_model) and idempotent re-sync
//   2. the small_model fallback chain (title -> compaction -> the tiny role)
//   3. --check exits 0 on a synced tree and 1 with named drifts after an edit
//   4. invalid roles.json is rejected (missing/blank/multiline description, bad
//      ref, unknown agent role, mapped role with no model, unknown agent key,
//      bad escalation, bad tools.deny)
//   5. retargeting every role re-pins every agent (a retarget rewrites the
//      roles.json role entries and resyncs; the profile-switcher lifecycle
//      performs that edit and regeneration atomically)
//   6. custom role names are profile data and the file's own order is kept
//   7. the restored guards: a mapped role needs a model, a description is one
//      non-empty line, and every mapped agent is agents/<name>.md or internal
//
// Run: node --test scripts/test/

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  GENERATED_HEADER,
  buildExpansion,
  declaredVariants,
  providerIds,
  readBaseConfig,
  renderOverlay,
} from "../../scripts/roles-sync.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const TOOL = path.join(REPO_ROOT, "scripts", "roles-sync.mjs");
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

const ROLES = {
  roles: {
    alpha: { model: "test-provider/alpha-model#max", description: "hard reasoning" },
    beta: { model: "test-provider/beta-model", description: "default work" },
    gamma: { model: "test-provider/gamma-model", description: "mechanical edits" },
    vision: { model: "test-provider/vision-model", description: "image inspection" },
  },
  agents: {
    orchestrator: "alpha",
    sidekick: "beta",
    analyst: "beta",
    reviewer: "beta",
    title: "gamma",
    compaction: "gamma",
  },
  escalation: ["gamma", "beta", "alpha"],
  tools: { deny: [] },
};

function makeRoot() {
  const root = mkdtempSync(path.join(TMP_BASE, "roles-sync-test-"));
  roots.push(root);
  // The guard checks every mapped agent against agents/<name>.md, so the
  // fixture root carries one file per mapped local agent. title and compaction
  // are internal agents and need none.
  mkdirSync(path.join(root, "agents"), { recursive: true });
  for (const name of Object.keys(ROLES.agents)) {
    if (name === "title" || name === "compaction") continue;
    writeFileSync(path.join(root, "agents", `${name}.md`), "---\nmode: subagent\n---\n");
  }
  mkdirSync(path.join(root, "profiles", "demo"), { recursive: true });
  writeRoles(root, "demo", ROLES);
  return root;
}

function writeRoles(root, profile, data) {
  writeFileSync(
    path.join(root, "profiles", profile, "roles.json"),
    JSON.stringify(data, null, 2) + "\n",
  );
}

function overlayPath(root, profile = "demo") {
  return path.join(root, "profiles", profile, "opencode.jsonc");
}

function run(root, args) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    env: { ...process.env, ROLES_SYNC_ROOT: root },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function readOverlay(root, profile = "demo") {
  const text = readFileSync(overlayPath(root, profile), "utf8");
  return { text, config: JSON.parse(text.replace(/^\/\/[^\n]*\n/, "")) };
}

test("expansion writes the generated overlay shape and re-sync is a no-op", () => {
  const root = makeRoot();
  const first = run(root, ["--profile", "demo"]);
  assert.equal(first.status, 0, first.stderr);
  const { text, config } = readOverlay(root);
  assert.ok(text.startsWith(GENERATED_HEADER + "\n"), "GENERATED header is the first line");
  assert.ok(text.endsWith("\n"), "overlay ends with a trailing newline");
  assert.deepEqual(config, {
    $schema: "https://opencode.ai/config.json",
    agents: {
      orchestrator: { model: "test-provider/alpha-model#max" },
      sidekick: { model: "test-provider/beta-model" },
      analyst: { model: "test-provider/beta-model" },
      reviewer: { model: "test-provider/beta-model" },
      title: { model: "test-provider/gamma-model" },
      compaction: { model: "test-provider/gamma-model" },
    },
    small_model: "test-provider/gamma-model",
  });
  assert.match(text, /^ {2}"agents": \{$/m);
  assert.match(text, /^ {4}"orchestrator": \{ "model": "test-provider\/alpha-model#max" \},$/m);
  assert.equal(config.agents.compaction.model, "test-provider/gamma-model");

  const second = run(root, ["--profile", "demo"]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /up to date/);
  assert.equal(readOverlay(root).text, text, "second sync leaves the file byte-identical");
});

test("small_model falls back from title to compaction to the tiny role", () => {
  const root = makeRoot();

  // title unmapped: compaction's role supplies the pin.
  const noTitle = structuredClone(ROLES);
  delete noTitle.agents.title;
  writeRoles(root, "demo", noTitle);
  assert.equal(run(root, ["--profile", "demo"]).status, 0);
  assert.equal(readOverlay(root).config.small_model, "test-provider/gamma-model");

  // title and compaction unmapped: the tiny role supplies the pin.
  const tinyRole = structuredClone(ROLES);
  delete tinyRole.agents.title;
  delete tinyRole.agents.compaction;
  tinyRole.roles.tiny = { model: "test-provider/tiny-model", description: "small work" };
  writeRoles(root, "demo", tinyRole);
  assert.equal(run(root, ["--profile", "demo"]).status, 0);
  assert.equal(readOverlay(root).config.small_model, "test-provider/tiny-model");

  // No small-work role at all: the base pin is kept (small_model omitted).
  const bare = structuredClone(ROLES);
  delete bare.agents.title;
  delete bare.agents.compaction;
  writeRoles(root, "demo", bare);
  assert.equal(run(root, ["--profile", "demo"]).status, 0);
  assert.equal(
    Object.prototype.hasOwnProperty.call(readOverlay(root).config, "small_model"),
    false,
  );
  assert.equal(run(root, ["--check", "--profile", "demo"]).status, 0);
});

test("an empty tiny fallback omits small_model instead of pinning an empty string", () => {
  const root = makeRoot();

  // No title/compaction mapping and tiny unavailable: omit the key so the base
  // pin stays.
  const unavailable = structuredClone(ROLES);
  delete unavailable.agents.title;
  delete unavailable.agents.compaction;
  unavailable.roles.tiny = { model: "", description: "small work unavailable here" };
  writeRoles(root, "demo", unavailable);
  const synced = run(root, ["--profile", "demo"]);
  assert.equal(synced.status, 0, synced.stderr);
  assert.equal(
    Object.prototype.hasOwnProperty.call(readOverlay(root).config, "small_model"),
    false,
    "an empty fallback must not render a small_model pin",
  );
  const checked = run(root, ["--check", "--profile", "demo"]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /0 drift\(s\)/);

  // A mapped title still derives small_model from its role.
  const mapped = structuredClone(unavailable);
  mapped.roles.tiny.model = "test-provider/tiny-model";
  mapped.agents.title = "tiny";
  writeRoles(root, "demo", mapped);
  assert.equal(run(root, ["--profile", "demo"]).status, 0);
  assert.equal(readOverlay(root).config.small_model, "test-provider/tiny-model");
});

test("--check passes when synced and fails with named drifts after an edit", () => {
  const root = makeRoot();
  assert.equal(run(root, ["--all"]).status, 0);
  const clean = run(root, ["--check", "--all"]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /1 profile\(s\) checked, 0 drift\(s\)/);

  const { config } = readOverlay(root);
  config.agents.reviewer.model = "test-provider/alpha-model#max";
  config.small_model = "test-provider/alpha-model#max";
  writeFileSync(overlayPath(root), JSON.stringify(config, null, 2) + "\n");

  const drifted = run(root, ["--check", "--profile", "demo"]);
  assert.equal(drifted.status, 1);
  assert.match(drifted.stderr, /DRIFT profiles\/demo\/opencode\.jsonc: agents\.reviewer\.model is/);
  assert.match(drifted.stderr, /small_model is/);
  assert.match(drifted.stdout, /1 profile\(s\) checked, 2 drift\(s\)/);
});

test("invalid roles.json is rejected with an actionable error", () => {
  const cases = [
    [
      "missing description",
      (data) => {
        delete data.roles.gamma.description;
        return data;
      },
      /role "gamma" description must be a string/,
    ],
    [
      "blank description",
      (data) => {
        data.roles.gamma.description = "";
        return data;
      },
      /role "gamma" description must be a non-empty string/,
    ],
    [
      "whitespace-only description",
      (data) => {
        data.roles.gamma.description = "  ";
        return data;
      },
      /role "gamma" description must be a non-empty string/,
    ],
    [
      "multiline description",
      (data) => {
        data.roles.gamma.description = "a\nb";
        return data;
      },
      /role "gamma" description must be a single line/,
    ],
    [
      "unknown agent key",
      (data) => {
        data.agents.ghost = "beta";
        return data;
      },
      /agents\.ghost has no agents\/ghost\.md and is not an internal agent \(title, compaction\)/,
    ],
    [
      "bad ref",
      (data) => {
        data.roles.vision.model = "no-slash";
        return data;
      },
      /role "vision" model "no-slash" is not <provider>\/<model>\[#variant\]/,
    ],
    [
      "unknown agent role",
      (data) => {
        data.agents.orchestrator = "huge";
        return data;
      },
      /agents\.orchestrator must name an existing role \(got "huge"\)/,
    ],
    [
      "unknown escalation role",
      (data) => {
        data.escalation = ["gamma", "huge"];
        return data;
      },
      /escalation entry "huge" must name an existing role/,
    ],
    [
      "empty escalation model",
      (data) => {
        data.roles.gamma.model = "";
        return data;
      },
      /escalation entry "gamma" has no model in this profile/,
    ],
    [
      "bad tools.deny",
      (data) => {
        data.tools.deny = "counsel_*";
        return data;
      },
      /"tools\.deny" must be an array of strings/,
    ],
  ];
  for (const [label, mutate, pattern] of cases) {
    const root = makeRoot();
    writeRoles(root, "demo", mutate(structuredClone(ROLES)));
    const result = run(root, ["--profile", "demo"]);
    assert.equal(result.status, 1, `${label}: expected exit 1`);
    assert.match(result.stderr, pattern, label);
    assert.equal(existsSync(overlayPath(root)), false, `${label}: no overlay written`);
  }
});

test("retargeting every role re-pins every agent (swap-model roles path)", () => {
  const root = makeRoot();
  assert.equal(run(root, ["--profile", "demo"]).status, 0);
  const data = structuredClone(ROLES);
  for (const key of Object.keys(data.roles)) {
    data.roles[key].model = "next/provider-model#max";
  }
  writeRoles(root, "demo", data);
  const synced = run(root, ["--profile", "demo"]);
  assert.equal(synced.status, 0, synced.stderr);
  const { config } = readOverlay(root);
  for (const name of Object.keys(ROLES.agents)) {
    assert.equal(config.agents[name].model, "next/provider-model#max", name);
  }
  assert.equal(config.small_model, "next/provider-model#max");
});

test("custom role names are profile data: expansion uses the file's own names", () => {
  const root = makeRoot();
  const data = {
    roles: {
      deep: { model: "test-provider/deep-model#max", description: "deep reasoning" },
      quick: { model: "test-provider/quick-model", description: "quick edits" },
    },
    agents: { orchestrator: "deep", sidekick: "quick", title: "quick" },
    escalation: ["quick", "deep"],
    tools: { deny: ["counsel_*"] },
  };
  writeRoles(root, "demo", data);
  const result = run(root, ["--profile", "demo"]);
  assert.equal(result.status, 0, result.stderr);
  const { text, config } = readOverlay(root);
  assert.equal(config.agents.orchestrator.model, "test-provider/deep-model#max");
  assert.equal(config.agents.sidekick.model, "test-provider/quick-model");
  assert.equal(config.small_model, "test-provider/quick-model");
  assert.ok(text.indexOf('"orchestrator"') < text.indexOf('"sidekick"'), "agent order follows the file");
});

test("an empty model is allowed on an unmapped role and does not reach the overlay", () => {
  const root = makeRoot();
  const data = structuredClone(ROLES);
  data.roles.vision.model = "";
  writeRoles(root, "demo", data);
  const synced = run(root, ["--profile", "demo"]);
  assert.equal(synced.status, 0, synced.stderr);
  const { config } = readOverlay(root);
  assert.equal(Object.prototype.hasOwnProperty.call(config.agents, "vision"), false);
  assert.equal(config.agents.orchestrator.model, "test-provider/alpha-model#max");
  const checked = run(root, ["--check", "--profile", "demo"]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /0 drift\(s\)/);
});

test("a mapped role with an empty model fails, an unmapped one still passes", () => {
  const root = makeRoot();
  const mapped = structuredClone(ROLES);
  mapped.escalation = ["alpha"];
  mapped.roles.beta.model = "";
  writeRoles(root, "demo", mapped);
  const rejected = run(root, ["--profile", "demo"]);
  assert.equal(rejected.status, 1, "a mapped empty model is a validation failure");
  assert.match(
    rejected.stderr,
    /role "beta" has no model but agents "sidekick", "analyst", "reviewer" map to it/,
  );
  assert.equal(existsSync(overlayPath(root)), false, "no empty pin is written");

  // The same empty model is fine once nothing maps to the role and it is not
  // escalated: that is the vision-unavailable case in a shipped profile.
  const unmapped = structuredClone(mapped);
  for (const name of ["sidekick", "analyst", "reviewer"]) delete unmapped.agents[name];
  writeRoles(root, "demo", unmapped);
  const synced = run(root, ["--profile", "demo"]);
  assert.equal(synced.status, 0, synced.stderr);
  const { config } = readOverlay(root);
  assert.equal(config.agents.orchestrator.model, "test-provider/alpha-model#max");
  assert.equal(run(root, ["--check", "--profile", "demo"]).status, 0);
});

test("the internal agents title and compaction map without an agents/<name>.md", () => {
  const root = makeRoot();
  const data = {
    roles: {
      alpha: { model: "test-provider/alpha-model#max", description: "hard reasoning" },
      gamma: { model: "test-provider/gamma-model", description: "mechanical edits" },
    },
    agents: { title: "gamma", compaction: "gamma" },
    escalation: ["gamma", "alpha"],
    tools: { deny: [] },
  };
  writeRoles(root, "demo", data);
  const result = run(root, ["--profile", "demo"]);
  assert.equal(result.status, 0, result.stderr);
  const { config } = readOverlay(root);
  assert.deepEqual(Object.keys(config.agents).sort(), ["compaction", "title"]);
  assert.equal(existsSync(path.join(root, "agents", "title.md")), false);
  assert.equal(existsSync(path.join(root, "agents", "compaction.md")), false);
});

// ---------------------------------------------------------------------------
// Exported helpers the plugin consumes (single implementation: the CLI paths
// above and these exports share the same code).
// ---------------------------------------------------------------------------

test("renderOverlay is the single renderer syncProfile writes", () => {
  const root = makeRoot();
  const synced = run(root, ["--profile", "demo"]);
  assert.equal(synced.status, 0, synced.stderr);
  const rendered = renderOverlay(buildExpansion(ROLES));
  assert.equal(readOverlay(root).text, rendered, "syncProfile wrote the exported renderer's text");
  assert.equal(rendered.split("\n")[0], GENERATED_HEADER);
  assert.ok(rendered.endsWith("\n"), "rendered overlay ends with a newline");
  assert.match(rendered, /^ {2}"agents": \{$/m);
  assert.match(rendered, /^ {4}"orchestrator": \{ "model": "test-provider\/alpha-model#max" \},$/m);
});

test("readBaseConfig parses JSONC opencode.jsonc at a root", () => {
  const root = mkdtempSync(path.join(TMP_BASE, "roles-sync-base-"));
  roots.push(root);
  writeFileSync(
    path.join(root, "opencode.jsonc"),
    [
      "// base config header",
      "{",
      '  "$schema": "https://opencode.ai/config.json",',
      '  "default_agent": "orchestrator", // inline comment',
      "  /* block comment */",
      '  "providers": {',
      '    "test-provider": {',
      '      "models": {',
      '        "alpha-model": { "variants": [{ "id": "max" }, { "id": "fast" }] },',
      '        "beta-model": { "name": "Beta" }',
      "      }",
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  const config = readBaseConfig(root);
  assert.equal(config.default_agent, "orchestrator");
  assert.equal(config.$schema, "https://opencode.ai/config.json");
  assert.deepEqual(Object.keys(config.providers), ["test-provider"]);
  assert.throws(() => readBaseConfig(path.join(root, "missing")), /ENOENT/);
});

test("providerIds reads providers, the singular provider block, and auth-only ids", () => {
  const config = {
    provider: { "legacy-provider": { models: {} } },
    providers: {
      "test-provider": { models: {} },
      "auth-provider": {},
    },
  };
  assert.deepEqual([...providerIds(config)].sort(), [
    "auth-provider",
    "claude-agent",
    "legacy-provider",
    "test-provider",
  ]);
  // Auth-only providers have no config block but are still real pin targets.
  assert.deepEqual([...providerIds(null)], ["claude-agent"]);
  assert.deepEqual([...providerIds({ providers: [] })], ["claude-agent"]);
});

test("declaredVariants maps provider -> model -> declared variant ids", () => {
  const config = {
    providers: {
      "test-provider": {
        models: {
          "alpha-model": { variants: [{ id: "max", body: {} }, "fast"] },
          "beta-model": { name: "no variants array" },
          "gamma-model": { variants: [{ id: "xhigh" }] },
        },
      },
      "auth-provider": {},
    },
  };
  const variants = declaredVariants(config);
  assert.deepEqual([...variants.keys()], ["test-provider"]);
  const models = variants.get("test-provider");
  assert.deepEqual([...models.keys()], ["alpha-model", "gamma-model"]);
  assert.deepEqual([...models.get("alpha-model")], ["max", "fast"]);
  assert.deepEqual([...models.get("gamma-model")], ["xhigh"]);
  assert.equal(models.has("beta-model"), false, "a model with no variants array is unconstrained");
  assert.deepEqual([...declaredVariants(null).keys()], []);
});

test("readBaseConfig and the catalog helpers read this repo's base config", () => {
  const config = readBaseConfig();
  assert.equal(typeof config, "object");
  assert.equal(config.default_agent, "orchestrator");
  assert.ok(providerIds(config).has("opencode-go"));
  assert.ok(declaredVariants(config).get("opencode-go").get("deepseek-v4.1-flash").has("max"));
});
