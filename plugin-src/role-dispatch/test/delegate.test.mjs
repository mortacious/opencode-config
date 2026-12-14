// Delegate tool tests: fake ctx/editor/native tool. Covers one delegate per
// setup, model injection, default role, role stripping with native field pass
// through, unknown role names, profile load failures, native error decoration,
// and the missing-native fallback.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import plugin from "../index.js";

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

function tempProfiles(build) {
  const root = mkdtempSync(path.join(TMP_BASE, "role-dispatch-delegate-test-"));
  roots.push(root);
  const profilesDir = path.join(root, "profiles");
  mkdirSync(profilesDir, { recursive: true });
  if (build) build(profilesDir);
  return { root, profilesDir };
}

function putProfile(profilesDir, name, profile) {
  const dir = path.join(profilesDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "profile.json"), JSON.stringify(profile));
}

function teamProfile() {
  return {
    version: 1,
    name: "team",
    roles: {
      builder: { description: "Implements the change.", model: "test/provider#variant" },
      reviewer: { description: "Checks the change.", model: "test/provider#review" },
    },
    defaultRole: "builder",
    escalation: ["builder", "reviewer"],
  };
}

function createFakeEditor(tools) {
  const registry = new Map();
  for (const tool of tools) registry.set(tool.id, tool);
  const added = [];
  return {
    added,
    registry,
    list() {
      return [...registry.values()];
    },
    get(id) {
      return registry.get(id);
    },
    add(tool) {
      added.push(tool);
      registry.set(tool.name, tool);
    },
    update(id, update) {
      const tool = registry.get(id);
      if (tool) update(tool);
    },
    remove(id) {
      registry.delete(id);
    },
  };
}

function makeNative(id = "subagent", options = { codemode: false }, outputSchema) {
  const calls = [];
  return {
    calls,
    tool: {
      id,
      name: id,
      input: { type: "object", properties: {}, additionalProperties: true },
      ...(outputSchema === undefined ? {} : { output: outputSchema }),
      description: "fake native " + id,
      options,
      async execute(input, context) {
        calls.push({ input, context });
        return { content: "native-result", metadata: Object.freeze({ native: true }) };
      },
    },
  };
}

async function setup({ profilesDir, tools, directory = "/tmp/role-dispatch-work", options, session }) {
  const editor = createFakeEditor(tools);
  const calls = { transforms: 0, disposals: 0 };
  const ctx = {
    options: options || { profilesDir, profile: "team" },
    location: { directory },
    ...(session ? { session } : {}),
    tool: {
      async transform(callback) {
        calls.transforms += 1;
        callback(editor);
        return {
          async dispose() {
            calls.disposals += 1;
          },
        };
      },
    },
  };
  const dispose = await plugin.setup(ctx);
  return { ctx, editor, calls, dispose, delegate: editor.get("delegate") };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("setup registers one delegate tool and disposes once", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  const { calls, editor, dispose, delegate } = await setup({
    profilesDir,
    tools: [native.tool],
  });

  assert.equal(calls.transforms, 1);
  assert.equal(editor.added.length, 1);
  assert.equal(delegate.name, "delegate");
  assert.equal(delegate.options.codemode, false);

  await dispose();
  await dispose();
  assert.equal(calls.disposals, 1);
});

test("delegate carries the native permission gate", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));

  const plain = makeNative();
  const plainSetup = await setup({ profilesDir, tools: [plain.tool] });
  assert.equal(plainSetup.delegate.options.codemode, false);
  assert.equal("permission" in plainSetup.delegate.options, false);

  const gated = makeNative("subagent", { codemode: false, permission: "subagent" });
  const gatedSetup = await setup({ profilesDir, tools: [gated.tool] });
  assert.equal(gatedSetup.delegate.options.codemode, false);
  assert.equal(gatedSetup.delegate.options.permission, "subagent");
});

test("delegate carries the native output schema", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const schema = {
    type: "object",
    properties: { task_id: { type: "string" } },
  };
  const native = makeNative("subagent", { codemode: false }, schema);
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  assert.deepEqual(delegate.output, schema);
});

test("delegate falls back to a permissive output schema", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  assert.equal(typeof delegate.output, "object");
  assert.ok(delegate.output);
  assert.deepEqual(delegate.output, {});
});

test("execute returns the native structured output", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const schema = { type: "object" };
  const native = makeNative("subagent", { codemode: false }, schema);
  const output = { task_id: "task-1", session_id: "ses_child" };
  native.tool.execute = async () => ({
    content: "native-result",
    metadata: Object.freeze({ native: true }),
    output,
  });
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  const result = await delegate.execute(
    { agent: "worker", description: "do", prompt: { text: "go" } },
    { sessionID: "ses_1" },
  );

  assert.deepEqual(result.output, output);
  assert.deepEqual(result.metadata, {
    native: true,
    role: "builder",
    model: "test/provider#variant",
  });
});

test("delegate resolves the profile from the session directory", async () => {
  const { root, profilesDir } = tempProfiles((dir) =>
    putProfile(dir, "team", teamProfile()),
  );
  const sessionDir = path.join(root, "session-work");
  const pluginDir = path.join(root, "plugin-work");
  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    path.join(root, ".active-profile"),
    "location\t" + sessionDir + "\tteam\n",
  );

  const native = makeNative();
  const { delegate } = await setup({
    profilesDir,
    tools: [native.tool],
    directory: pluginDir,
    options: { profilesDir },
    session: {
      async get({ sessionID }) {
        return { location: { directory: sessionDir } };
      },
    },
  });

  await delegate.execute(
    { agent: "worker", description: "do", prompt: { text: "go" } },
    { sessionID: "ses_1" },
  );
  assert.equal(native.calls[0].input.model, "test/provider#variant");
});

test("delegate forwards to the preferred native tool", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const subagent = makeNative("subagent");
  const task = makeNative("task");
  const { delegate } = await setup({ profilesDir, tools: [task.tool, subagent.tool] });

  await delegate.execute({ agent: "worker", description: "do", prompt: { text: "go" } }, { sessionID: "ses_1" });
  assert.equal(subagent.calls.length, 1);
  assert.equal(task.calls.length, 0);
});

test("delegate injects the default role model and merges metadata", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  const result = await delegate.execute(
    { agent: "worker", description: "do", prompt: { text: "go" } },
    { sessionID: "ses_1" },
  );

  const sent = native.calls[0].input;
  assert.equal(sent.model, "test/provider#variant");
  assert.equal(sent.role, undefined);
  assert.equal(sent.agent, "worker");
  assert.equal(native.calls[0].context.sessionID, "ses_1");
  assert.deepEqual(result.metadata, {
    native: true,
    role: "builder",
    model: "test/provider#variant",
  });
  assert.equal(result.content, "native-result");
});

test("explicit role selects that role's model", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  const result = await delegate.execute(
    { role: "reviewer", agent: "worker", description: "do", prompt: { text: "go" } },
    {},
  );
  assert.equal(native.calls[0].input.model, "test/provider#review");
  assert.equal(result.metadata.role, "reviewer");
});

test("role is stripped while native-only fields pass through", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  const input = {
    role: "reviewer",
    agent: "worker",
    description: "do",
    prompt: { text: "go" },
    background: true,
    workdir: "/tmp/elsewhere",
    sessionID: "ses_9",
    task_id: "task-1",
  };
  await delegate.execute(input, {});

  const sent = native.calls[0].input;
  assert.equal("role" in sent, false);
  assert.equal(sent.prompt, "go");
  assert.equal(sent.background, true);
  assert.equal(sent.workdir, "/tmp/elsewhere");
  assert.equal(sent.sessionID, "ses_9");
  assert.equal(sent.task_id, "task-1");
  assert.equal(sent.model, "test/provider#review");
  assert.equal(input.role, "reviewer");
});

test("unknown role lists role names only", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  await assert.rejects(
    delegate.execute({ role: "ghost", agent: "worker", description: "do", prompt: { text: "go" } }, {}),
    (error) => {
      const message = error && error.message ? error.message : String(error);
      assert.match(message, /unknown role "ghost"/);
      assert.match(message, /builder/);
      assert.match(message, /reviewer/);
      assert.equal(message.includes("test/provider"), false);
      return true;
    },
  );
  assert.equal(native.calls.length, 0);
});

test("missing active profile reports the profile path", async () => {
  const { profilesDir } = tempProfiles();
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  await assert.rejects(
    delegate.execute({ agent: "worker", description: "do", prompt: { text: "go" } }, {}),
    (error) => {
      const message = error && error.message ? error.message : String(error);
      assert.match(message, /cannot load the active role profile/);
      assert.match(message, new RegExp(escapeRegExp(profilesDir)));
      assert.match(message, /profile\.json/);
      return true;
    },
  );
  assert.equal(native.calls.length, 0);
});

test("invalid active profile reports the validation error", async () => {
  const { profilesDir } = tempProfiles((dir) =>
    putProfile(dir, "default", {
      version: 1,
      name: "default",
      roles: {},
      defaultRole: "missing",
    }),
  );
  const native = makeNative();
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  await assert.rejects(
    delegate.execute({ agent: "worker", description: "do", prompt: { text: "go" } }, {}),
    (error) => {
      const message = error && error.message ? error.message : String(error);
      assert.match(message, /cannot load the active role profile/);
      assert.match(message, /roles must be a non-empty plain object/);
      return true;
    },
  );
});

test("native execute failure keeps its type and adds role and model", async () => {
  class NativeFailure extends Error {}
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const native = makeNative();
  native.tool.execute = async () => {
    throw new NativeFailure("boom");
  };
  const { delegate } = await setup({ profilesDir, tools: [native.tool] });

  await assert.rejects(
    delegate.execute({ agent: "worker", description: "do", prompt: { text: "go" } }, {}),
    (error) => {
      assert.equal(error instanceof NativeFailure, true);
      assert.match(error.message, /boom/);
      assert.match(error.message, /role "builder"/);
      assert.match(error.message, /test\/provider#variant/);
      return true;
    },
  );
});

test("missing native tool warns once and the delegate errors loudly", async () => {
  const { profilesDir } = tempProfiles((dir) => putProfile(dir, "team", teamProfile()));
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.join(" "));
  };
  try {
    const { delegate } = await setup({ profilesDir, tools: [] });
    assert.ok(delegate);
    assert.equal(
      warnings.filter((line) => line.includes("no native delegation tool")).length,
      1,
    );
    await assert.rejects(
      delegate.execute({ agent: "worker", description: "do", prompt: { text: "go" } }, {}),
      /native delegation tool/,
    );
  } finally {
    console.warn = originalWarn;
  }
});
