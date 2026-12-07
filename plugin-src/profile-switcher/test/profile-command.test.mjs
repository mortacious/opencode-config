// profile-switcher: server /profile command (pure parsing + formatting).
// Run: node --test plugin-src/profile-switcher/test/

import assert from "node:assert/strict";
import test from "node:test";

import {
  PROFILE_COMMAND_USAGE,
  parseProfileCommand,
  runProfileCommand,
} from "../command.ts";

function makeDeps(overrides = {}) {
  const calls = { list: 0, current: 0, switches: [] };
  const deps = {
    list: async () => {
      calls.list += 1;
      return {
        active: "demo",
        profiles: [
          { name: "alpha", file: "/profiles/alpha/opencode.jsonc" },
          { name: "beta", file: "/profiles/beta/opencode.jsonc" },
        ],
      };
    },
    current: async () => {
      calls.current += 1;
      return {
        active: "demo",
        agents: [
          { agent: "orchestrator", model: "m/one" },
          { agent: "sidekick", model: "m/two" },
        ],
        tiers: [
          { tier: "high", model: "m/one" },
          { tier: "medium", model: "m/two" },
          { tier: "low", model: "m/three" },
        ],
      };
    },
    switchProfile: async (name) => {
      calls.switches.push(name);
      return {
        ok: true,
        result: {
          active: name,
          applied: [
            { agent: "orchestrator", model: "m/one", fallback: false },
            { agent: "sidekick", model: "m/two", fallback: true },
          ],
          warnings: ["one warning"],
        },
      };
    },
    ...overrides,
  };
  return { calls, deps };
}

test("parseProfileCommand strips a leading /profile or profile token", () => {
  assert.deepEqual(parseProfileCommand("/profile list"), { action: "list" });
  assert.deepEqual(parseProfileCommand("profile list"), { action: "list" });
  assert.deepEqual(parseProfileCommand("  /profile   current  "), {
    action: "current",
  });
  assert.deepEqual(parseProfileCommand("/profile set beta"), {
    action: "set",
    name: "beta",
  });
  assert.deepEqual(parseProfileCommand("/profile"), { action: "list" });
  assert.deepEqual(parseProfileCommand(""), { action: "list" });
});

test("parseProfileCommand rejects unknown or extra arguments", () => {
  assert.equal(parseProfileCommand("/profile nope"), undefined);
  assert.equal(parseProfileCommand("/profile list extra"), undefined);
  assert.equal(parseProfileCommand("/profile set"), undefined);
  assert.equal(parseProfileCommand("/profile set a b"), undefined);
  assert.equal(parseProfileCommand("/profile current x"), undefined);
});

test("list reports the active profile and the available names", async () => {
  const { deps } = makeDeps();
  assert.equal(
    await runProfileCommand("/profile list", deps),
    "profile: active=demo; available: alpha, beta"
  );
});

test("current reports agent and tier counts", async () => {
  const { deps } = makeDeps();
  assert.equal(
    await runProfileCommand("/profile current", deps),
    "profile: active=demo; agents=2; tiers=3"
  );
});

test("current reports tiers=none when the profile authors no tiers", async () => {
  const { deps } = makeDeps({
    current: async () => ({ active: "demo", agents: [] }),
  });
  assert.equal(
    await runProfileCommand("/profile current", deps),
    "profile: active=demo; agents=0; tiers=none"
  );
});

test("set switches the profile and reports applied/warning counts", async () => {
  const { calls, deps } = makeDeps();
  assert.equal(
    await runProfileCommand("/profile set beta", deps),
    "profile: switched to beta; applied=2; warnings=1"
  );
  assert.deepEqual(calls.switches, ["beta"]);
});

test("set surfaces the switch failure message", async () => {
  const { deps } = makeDeps({
    switchProfile: async () => ({
      ok: false,
      code: "tiers_sync_failed",
      message: "tier sync failed for beta: invalid tiers.json",
      data: { name: "beta", output: "invalid tiers.json" },
    }),
  });
  assert.equal(
    await runProfileCommand("/profile set beta", deps),
    "profile: tier sync failed for beta: invalid tiers.json"
  );
});

test("unknown profile switch surfaces the RPC error message", async () => {
  const { deps } = makeDeps({
    switchProfile: async () => ({
      ok: false,
      code: "unknown_profile",
      message: "unknown profile: nope",
      data: { name: "nope" },
    }),
  });
  assert.equal(
    await runProfileCommand("/profile set nope", deps),
    "profile: unknown profile: nope"
  );
});

test("unknown or extra arguments return the usage line without side effects", async () => {
  const { calls, deps } = makeDeps();
  for (const text of [
    "/profile nope",
    "/profile set a b",
    "/profile list extra",
  ]) {
    assert.equal(await runProfileCommand(text, deps), PROFILE_COMMAND_USAGE);
  }
  assert.equal(calls.list, 0);
  assert.equal(calls.current, 0);
  assert.equal(calls.switches.length, 0);
});
