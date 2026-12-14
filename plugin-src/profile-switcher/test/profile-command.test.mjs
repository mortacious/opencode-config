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
  const calls = { list: 0, current: 0, switches: [], writes: [] };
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
        roles: [
          { role: "high", model: "m/one" },
          { role: "medium", model: "m/two" },
          { role: "low", model: "m/three" },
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
    // Fake lifecycle: records the parsed command and answers with a
    // representative success for the action. Per-test overrides replace it.
    lifecycle: async (parsed) => {
      calls.writes.push(parsed);
      if (parsed.action === "rm") {
        return {
          ok: true,
          action: "remove",
          name: parsed.name,
          files: ["/profiles/demo/roles.json"],
          notes: [],
          roles: [],
        };
      }
      return {
        ok: true,
        action: parsed.action === "new" ? "create" : "update",
        name: parsed.name,
        files: [
          "/profiles/demo/roles.json",
          "/profiles/demo/opencode.jsonc",
          "/profiles/demo/profile.json",
        ],
        notes: [],
        roles: ["high", "low"],
        defaultRole: "high",
        ...(parsed.action === "edit"
          ? { delta: ['role + "high" model'] }
          : {}),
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

test("current reports agent and role counts", async () => {
  const { deps } = makeDeps();
  assert.equal(
    await runProfileCommand("/profile current", deps),
    "profile: active=demo; agents=2; roles=3"
  );
});

test("current reports roles=none when the profile authors no roles", async () => {
  const { deps } = makeDeps({
    current: async () => ({ active: "demo", agents: [] }),
  });
  assert.equal(
    await runProfileCommand("/profile current", deps),
    "profile: active=demo; agents=0; roles=none"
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
      code: "roles_sync_failed",
      message: "role sync failed for beta: invalid roles.json",
      data: { name: "beta", output: "invalid roles.json" },
    }),
  });
  assert.equal(
    await runProfileCommand("/profile set beta", deps),
    "profile: role sync failed for beta: invalid roles.json"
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

test("set forwards the invoking session id to the switch", async () => {
  const seen = [];
  const { deps } = makeDeps({
    switchProfile: async (name, sessionID) => {
      seen.push({ name, sessionID });
      return {
        ok: true,
        result: { active: name, applied: [], warnings: [] },
      };
    },
  });
  assert.equal(
    await runProfileCommand("/profile set beta", deps, "ses_123"),
    "profile: switched to beta; applied=0; warnings=0"
  );
  assert.deepEqual(seen, [{ name: "beta", sessionID: "ses_123" }]);
});

// ---------------------------------------------------------------------------
// Lifecycle subcommands: new | edit | rm (parsing and reply text only).
// ---------------------------------------------------------------------------

function errorMessageOf(text) {
  const parsed = parseProfileCommand(text);
  assert.equal(parsed?.action, "error", "expected a parse error for: " + text);
  assert.equal(typeof parsed.message, "string");
  assert.ok(parsed.message.length > 0, "empty error message for: " + text);
  assert.equal(
    parsed.message.includes("\n"),
    false,
    "error message is not one line: " + text
  );
  return parsed.message;
}

test("new parses an inline JSON spec with an optional base", () => {
  assert.deepEqual(
    parseProfileCommand(
      '/profile new demo --base alpha {"roles":{"high":{"model":"m/one"}}}'
    ),
    {
      action: "new",
      name: "demo",
      base: "alpha",
      spec: {
        source: "inline",
        value: { roles: { high: { model: "m/one" } } },
      },
    }
  );
});

test("new parses a spec whose JSON spans the rest of the line", () => {
  assert.deepEqual(
    parseProfileCommand(
      '/profile new demo { "roles": { "high": { "model": "m/one" } }, "agents": { "orchestrator": "high" } }'
    ),
    {
      action: "new",
      name: "demo",
      spec: {
        source: "inline",
        value: {
          roles: { high: { model: "m/one" } },
          agents: { orchestrator: "high" },
        },
      },
    }
  );
});

test("new parses a --spec path with and without --base", () => {
  assert.deepEqual(
    parseProfileCommand("/profile new demo --spec specs/demo.json"),
    {
      action: "new",
      name: "demo",
      spec: { source: "path", path: "specs/demo.json" },
    }
  );
  assert.deepEqual(
    parseProfileCommand(
      "/profile new demo --base alpha --spec specs/demo.json"
    ),
    {
      action: "new",
      name: "demo",
      base: "alpha",
      spec: { source: "path", path: "specs/demo.json" },
    }
  );
});

test("edit parses inline and --spec forms and rejects --base", () => {
  assert.deepEqual(parseProfileCommand('/profile edit demo {"roles":{}}'), {
    action: "edit",
    name: "demo",
    spec: { source: "inline", value: { roles: {} } },
  });
  assert.deepEqual(
    parseProfileCommand("/profile edit demo --spec /tmp/demo.json"),
    {
      action: "edit",
      name: "demo",
      spec: { source: "path", path: "/tmp/demo.json" },
    }
  );
  assert.match(
    errorMessageOf('/profile edit demo --base alpha {"roles":{}}'),
    /--base/
  );
});

test("rm requires --yes and accepts --force in either order", () => {
  assert.deepEqual(parseProfileCommand("/profile rm demo --yes"), {
    action: "rm",
    name: "demo",
    force: false,
  });
  assert.deepEqual(parseProfileCommand("/profile rm demo --yes --force"), {
    action: "rm",
    name: "demo",
    force: true,
  });
  assert.deepEqual(parseProfileCommand("/profile rm demo --force --yes"), {
    action: "rm",
    name: "demo",
    force: true,
  });
});

test("new/edit parse failures are one-line error commands", () => {
  assert.match(errorMessageOf("/profile new"), /requires a profile name/);
  assert.match(
    errorMessageOf('/profile new ../evil {"roles":{}}'),
    /invalid profile name/
  );
  assert.match(
    errorMessageOf('/profile new a/b {"roles":{}}'),
    /invalid profile name/
  );
  assert.match(errorMessageOf("/profile new demo"), /--spec <path>/);
  assert.match(
    errorMessageOf('/profile new demo --spec /tmp/s.json {"roles":{}}'),
    /not both/
  );
  assert.match(errorMessageOf("/profile new demo --bogus {}"), /unknown flag/);
  assert.match(errorMessageOf("/profile new demo --base"), /--base/);
  assert.match(
    errorMessageOf('/profile new demo --base ../evil {"roles":{}}'),
    /invalid base profile name/
  );
  assert.match(errorMessageOf("/profile new demo --spec"), /--spec/);
  assert.match(
    errorMessageOf('/profile new demo {"roles":'),
    /invalid inline JSON/
  );
  assert.match(errorMessageOf("/profile new demo [1, 2]"), /JSON object/);
  assert.match(errorMessageOf('/profile new demo "text"'), /JSON object/);
  assert.match(errorMessageOf("/profile edit demo"), /--spec <path>/);
  assert.match(
    errorMessageOf('profile edit demo {"roles":'),
    /invalid inline JSON/
  );
});

test("rm parse failures are one-line error commands", () => {
  assert.match(errorMessageOf("/profile rm"), /requires a profile name/);
  assert.match(errorMessageOf("/profile rm ../evil --yes"), /invalid profile name/);
  assert.match(errorMessageOf("/profile rm demo"), /--yes/);
  assert.match(errorMessageOf("/profile rm demo --force"), /--force/);
  assert.match(errorMessageOf("/profile rm demo --yes --bogus"), /unknown flag/);
  assert.match(
    errorMessageOf("/profile rm demo --yes extra"),
    /unexpected argument/
  );
});

test("new, edit, and rm run the lifecycle dep and reply on one line", async () => {
  const { calls, deps } = makeDeps();
  assert.equal(
    await runProfileCommand('/profile new demo --base alpha {"roles":{}}', deps),
    "profile: create demo: roles=2; default=high; files=3"
  );
  assert.equal(
    await runProfileCommand('/profile edit demo {"roles":{}}', deps),
    "profile: update demo: roles=2; default=high; files=3; delta=1"
  );
  assert.equal(
    await runProfileCommand("/profile rm demo --yes --force", deps),
    "profile: removed demo: files=1"
  );
  assert.equal(
    await runProfileCommand("/profile rm demo --yes", deps),
    "profile: removed demo: files=1"
  );
  assert.equal(
    await runProfileCommand("/profile new demo --spec specs/demo.json", deps),
    "profile: create demo: roles=2; default=high; files=3"
  );
  // The parsed command reaches the dep verbatim, and no read/switch path runs.
  assert.deepEqual(calls.writes, [
    {
      action: "new",
      name: "demo",
      base: "alpha",
      spec: { source: "inline", value: { roles: {} } },
    },
    {
      action: "edit",
      name: "demo",
      spec: { source: "inline", value: { roles: {} } },
    },
    { action: "rm", name: "demo", force: true },
    { action: "rm", name: "demo", force: false },
    {
      action: "new",
      name: "demo",
      spec: { source: "path", path: "specs/demo.json" },
    },
  ]);
  assert.equal(calls.list, 0);
  assert.equal(calls.current, 0);
  assert.deepEqual(calls.switches, []);
});

const LIFECYCLE_ERROR_CODES = [
  "invalid_spec",
  "invalid_name",
  "unsafe_name",
  "exists",
  "unknown_profile",
  "unknown_base",
  "protected",
  "not_confirmed",
  "last_profile",
  "referenced",
  "write_failed",
  "rollback_failed",
];

test("every lifecycle error class replies as profile: <code>: <message>", async () => {
  for (const code of LIFECYCLE_ERROR_CODES) {
    const { deps } = makeDeps({
      lifecycle: async () => ({
        ok: false,
        code,
        message: "failure for " + code,
      }),
    });
    assert.equal(
      await runProfileCommand('/profile new demo {"roles":{}}', deps),
      "profile: " + code + ": failure for " + code
    );
  }
});

test("a multi-line lifecycle message collapses into one line", async () => {
  const { deps } = makeDeps({
    lifecycle: async () => ({
      ok: false,
      code: "write_failed",
      message: "could not write\n  profile demo: disk\tfull",
    }),
  });
  const reply = await runProfileCommand('/profile edit demo {"roles":{}}', deps);
  assert.equal(
    reply,
    "profile: write_failed: could not write profile demo: disk full"
  );
  assert.equal(reply.includes("\n"), false);
});

test("create/update replies surface the note count and the first note", async () => {
  const { deps } = makeDeps({
    lifecycle: async (parsed) => ({
      ok: true,
      action: parsed.action === "new" ? "create" : "update",
      name: parsed.name,
      files: [
        "/profiles/demo/roles.json",
        "/profiles/demo/opencode.jsonc",
        "/profiles/demo/profile.json",
      ],
      // A multi-line first note must land on the same reply line; only the
      // first note is shown.
      notes: [
        'implicit base profile "default" has no readable\n  roles.json; built from scratch',
        "second note is not shown",
      ],
      roles: ["high"],
      defaultRole: "high",
    }),
  });
  const created = await runProfileCommand(
    '/profile new demo {"roles":{}}',
    deps
  );
  assert.equal(
    created,
    'profile: create demo: roles=1; default=high; files=3; notes=2; note: implicit base profile "default" has no readable roles.json; built from scratch'
  );
  assert.equal(created.includes("\n"), false);
  const updated = await runProfileCommand(
    '/profile edit demo {"roles":{}}',
    deps
  );
  assert.equal(
    updated,
    'profile: update demo: roles=1; default=high; files=3; notes=2; note: implicit base profile "default" has no readable roles.json; built from scratch'
  );
});

test("update replies keep delta before the note count", async () => {
  const { deps } = makeDeps({
    lifecycle: async (parsed) => ({
      ok: true,
      action: "update",
      name: parsed.name,
      files: ["/profiles/demo/roles.json"],
      notes: ["active profile: the change applies on the next switch"],
      roles: ["high", "low"],
      defaultRole: "high",
      delta: ['role + "high" model'],
    }),
  });
  assert.equal(
    await runProfileCommand('/profile edit demo {"roles":{}}', deps),
    "profile: update demo: roles=2; default=high; files=1; delta=1; notes=1; note: active profile: the change applies on the next switch"
  );
});

test("remove replies keep their formatting even when notes are present", async () => {
  const { deps } = makeDeps({
    lifecycle: async (parsed) => ({
      ok: true,
      action: "remove",
      name: parsed.name,
      files: ["/profiles/demo/roles.json"],
      notes: ["stale .active-profile reference(s) remain: demo"],
      references: ["/profiles/demo"],
      roles: [],
    }),
  });
  assert.equal(
    await runProfileCommand("/profile rm demo --yes", deps),
    "profile: removed demo: files=1; references=1"
  );
});

test("a write with no lifecycle dep replies without throwing", async () => {
  for (const text of [
    '/profile new demo {"roles":{}}',
    '/profile edit demo {"roles":{}}',
    "/profile rm demo --yes",
  ]) {
    const { deps } = makeDeps({ lifecycle: undefined });
    assert.equal(
      await runProfileCommand(text, deps),
      "profile: write_failed: profile writes need an open session"
    );
  }
});

test("every malformed lifecycle line returns a one-line profile: reply", async () => {
  const { calls, deps } = makeDeps();
  const bad = [
    "/profile new",
    "/profile new demo",
    "/profile new demo --base alpha",
    "/profile new demo --bogus {}",
    '/profile edit demo --base alpha {"roles":{}}',
    "/profile rm demo",
    "/profile rm demo --force",
  ];
  for (const text of bad) {
    const reply = await runProfileCommand(text, deps);
    assert.ok(reply.startsWith("profile: "), text + " -> " + reply);
    assert.equal(reply.includes("\n"), false, text);
  }
  assert.equal(calls.list, 0);
  assert.equal(calls.current, 0);
  assert.deepEqual(calls.switches, []);
  assert.deepEqual(calls.writes, []);
});
