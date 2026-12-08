// progress wrapper tests: parsing, state, exit, throttle, and pty behavior.
//
// Every test runs the real wrapper (bin/opencode-progress) through python3 in
// a fresh mkdtemp state directory and a throwaway HOME, then inspects stdout
// and the published JSON state file. No mocking: the wrapper is the subject.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WRAPPER = join(HERE, "..", "..", "..", "bin", "opencode-progress");

// One fresh root per test: <root>/state for the wrapper, <root>/home so the
// default ~/.local/state path can be checked for accidental writes.
function freshDirs(t) {
  const root = mkdtempSync(join(tmpdir(), "progress-wrapper-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, stateDir: join(root, "state"), home: join(root, "home") };
}

function runWrapper(dirs, args, sessionID = "ses_test") {
  const res = spawnSync("python3", [WRAPPER, "run", ...args], {
    env: {
      ...process.env,
      HOME: dirs.home,
      OPENCODE_PROGRESS_STATE_DIR: dirs.stateDir,
      OPENCODE_SESSION_ID: sessionID,
    },
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(res.error, undefined, res.error && res.error.message);
  assert.equal(res.signal, null, `wrapper killed by ${res.signal}`);
  return res;
}

function py(script) {
  return ["python3", "-c", script];
}

function stateFiles(stateDir) {
  if (!existsSync(stateDir)) {
    return [];
  }
  return readdirSync(stateDir).filter((name) => name.endsWith(".json"));
}

function readOnlyState(stateDir) {
  const files = stateFiles(stateDir);
  assert.equal(files.length, 1, `expected one state file, got ${files.join(",")}`);
  return JSON.parse(readFileSync(join(stateDir, files[0]), "utf8"));
}

test("default tqdm bar line parses and is suppressed", (t) => {
  const dirs = freshDirs(t);
  const script =
    "import sys\n" +
    'sys.stdout.write(" 60%|#####     | 6/10 [00:10<00:06,  1.00it/s] stage one" + chr(13))\n' +
    "sys.stdout.flush()\n" +
    'print("plain line")\n';
  const res = runWrapper(dirs, ["--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("plain line"));
  assert.ok(!res.stdout.includes("60%|"), "bar line leaked to stdout");
  assert.ok(!res.stdout.includes("[00:10"), "bar suffix leaked to stdout");
  assert.match(
    res.stdout,
    /^progress: job \S+ 60% 6\/10 eta 00:06 rate 1\.00it\/s - stage one$/m,
  );

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.percent, 60);
  assert.equal(state.current, 6);
  assert.equal(state.total, 10);
  assert.equal(state.eta, "00:06");
  assert.equal(state.rate, "1.00it/s");
  assert.equal(state.message, "stage one");
  assert.equal(state.status, "done");
  assert.equal(state.exitCode, 0);
});

test("described tqdm bar line parses and is suppressed", (t) => {
  const dirs = freshDirs(t);
  const script =
    "import sys\n" +
    'sys.stdout.write("Epoch 1: 50%|#####     | 5/10 [00:10<00:06,  1.00it/s]" + chr(13))\n' +
    "sys.stdout.flush()\n" +
    'print("plain line")\n';
  const res = runWrapper(dirs, ["--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("plain line"));
  assert.ok(!res.stdout.includes("50%|"), "bar line leaked to stdout");
  assert.ok(!res.stdout.includes("[00:10"), "bar suffix leaked to stdout");
  assert.match(
    res.stdout,
    /^progress: job \S+ 50% 5\/10 eta 00:06 rate 1\.00it\/s$/m,
  );

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.percent, 50);
  assert.equal(state.current, 5);
  assert.equal(state.total, 10);
  assert.equal(state.eta, "00:06");
  assert.equal(state.rate, "1.00it/s");
  assert.equal(state.status, "done");
});

test("unknown-total tqdm bar line parses with a ? total", (t) => {
  const dirs = freshDirs(t);
  const script =
    "import sys\n" +
    'sys.stdout.write("Epoch 1: |#####     | 1/? [00:01<?, ?it/s]" + chr(13))\n' +
    "sys.stdout.flush()\n" +
    'print("plain line")\n';
  const res = runWrapper(dirs, ["--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("plain line"));
  assert.ok(!res.stdout.includes("|#####"), "bar line leaked to stdout");
  assert.ok(!res.stdout.includes("[00:01"), "bar suffix leaked to stdout");
  assert.equal(res.stdout.includes("\r"), false, "stdout contains a CR");

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.percent, null);
  assert.equal(state.current, 1);
  assert.equal(state.total, "?");
  assert.equal(state.eta, "?");
  assert.equal(state.rate, "?it/s");
  assert.equal(state.status, "done");
});

test("custom --pattern named groups are parsed", (t) => {
  const dirs = freshDirs(t);
  const script = 'print("step progress=42")\n';
  const res = runWrapper(dirs, [
    "--pattern",
    "progress=(?P<percent>\\d+)",
    "--",
    ...py(script),
  ]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(!res.stdout.includes("progress=42"), "matched line leaked");
  assert.match(res.stdout, /^progress: job \S+ 42%$/m);

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.percent, 42);
});

test("::progress lines merge into state and are suppressed", (t) => {
  const dirs = freshDirs(t);
  const script =
    'print("::progress percent=25 current=1 total=4 message=stage one")\n' +
    'print("tail line")\n';
  const res = runWrapper(dirs, ["--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(!res.stdout.includes("::progress"), "control line leaked");
  assert.ok(res.stdout.includes("tail line"));
  assert.match(
    res.stdout,
    /^progress: job \S+ 25% 1\/4 - stage one$/m,
  );

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.percent, 25);
  assert.equal(state.current, 1);
  assert.equal(state.total, 4);
  assert.equal(state.message, "stage one");
});

test("invalid --pattern exits 2 without writing state", (t) => {
  const dirs = freshDirs(t);
  const res = runWrapper(dirs, ["--pattern", "(", "--", ...py('print("x")')]);

  assert.equal(res.status, 2);
  assert.ok(res.stderr.length > 0, "expected an error on stderr");
  assert.match(res.stderr, /invalid pattern/);
  assert.deepEqual(stateFiles(dirs.stateDir), []);
});

test("non-zero child exit is preserved and marks state failed", (t) => {
  const dirs = freshDirs(t);
  const script = "import sys\nsys.exit(3)\n";
  const res = runWrapper(dirs, ["--no-pty", "--", ...py(script)]);

  assert.equal(res.status, 3);
  assert.match(res.stdout, /^progress: job \S+ done \(exit 3\)$/m);

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.status, "failed");
  assert.equal(state.exitCode, 3);
});

test("state file carries the approved field set", (t) => {
  const dirs = freshDirs(t);
  const res = runWrapper(dirs, ["--", ...py('print("ok")\n')]);
  assert.equal(res.status, 0, res.stderr);

  const files = stateFiles(dirs.stateDir);
  assert.equal(files.length, 1);
  const state = readOnlyState(dirs.stateDir);

  assert.deepEqual(
    Object.keys(state).sort(),
    [
      "command",
      "current",
      "eta",
      "exitCode",
      "jobID",
      "message",
      "percent",
      "pid",
      "rate",
      "sessionID",
      "startedAt",
      "status",
      "total",
      "updatedAt",
    ].sort(),
  );
  assert.equal(files[0], state.jobID + ".json");
  assert.equal(state.sessionID, "ses_test");
  assert.equal(typeof state.pid, "number");
  assert.ok(state.pid > 0);
  assert.match(state.command, /python3/);
  assert.match(state.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.match(state.updatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

test("stdout never carries a carriage return", (t) => {
  const dirs = freshDirs(t);
  const script =
    "import sys\n" +
    "for line in [\n" +
    '    " 10%|#         | 1/3 [00:01<00:02, 1.00it/s]",\n' +
    '    " 20%|##        | 2/3 [00:02<00:01, 1.00it/s]",\n' +
    '    " 30%|###       | 3/3 [00:03<00:00, 1.00it/s]",\n' +
    "]:\n" +
    "    sys.stdout.write(line + chr(13))\n" +
    "    sys.stdout.flush()\n" +
    'print("finished")\n';
  const res = runWrapper(dirs, ["--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("finished"));
  assert.equal(res.stdout.includes("\r"), false, "stdout contains a CR");
  assert.equal(readOnlyState(dirs.stateDir).percent, 30);
});

test("--no-pty runs the child and publishes state", (t) => {
  const dirs = freshDirs(t);
  const script = 'print("pipes line")\n';
  const res = runWrapper(dirs, ["--no-pty", "--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("pipes line"));
  assert.match(res.stdout, /^progress: job \S+ started$/m);
  assert.match(res.stdout, /^progress: job \S+ done \(exit 0\)$/m);

  const state = readOnlyState(dirs.stateDir);
  assert.equal(state.status, "done");
  assert.equal(state.exitCode, 0);
});

test("sub-1% repeats emit a single progress line", (t) => {
  const dirs = freshDirs(t);
  const script =
    "import sys\n" +
    "for _ in range(3):\n" +
    '    print("10%")\n' +
    "    sys.stdout.flush()\n";
  const res = runWrapper(dirs, ["--", ...py(script)]);

  assert.equal(res.status, 0, res.stderr);
  const progressLines = res.stdout
    .split("\n")
    .filter((line) => /^progress: job \S+ 10%$/.test(line));
  assert.equal(progressLines.length, 1, res.stdout);
  assert.equal(readOnlyState(dirs.stateDir).percent, 10);
});

test("stale temp and state files are pruned, fresh temp kept", (t) => {
  const dirs = freshDirs(t);
  mkdirSync(dirs.stateDir, { recursive: true });
  const staleJson = join(dirs.stateDir, "oldjob.json");
  const staleTemp = join(dirs.stateDir, ".oldjob.abc123.tmp");
  const freshTemp = join(dirs.stateDir, ".fresh.def456.tmp");
  writeFileSync(staleJson, "{}\n");
  writeFileSync(staleTemp, "partial\n");
  writeFileSync(freshTemp, "partial\n");
  const stale = Date.now() / 1000 - 25 * 60 * 60;
  utimesSync(staleJson, stale, stale);
  utimesSync(staleTemp, stale, stale);

  const res = runWrapper(dirs, ["--no-pty", "--", ...py('print("ok")\n')]);
  assert.equal(res.status, 0, res.stderr);

  assert.equal(existsSync(staleJson), false, "stale state file survived");
  assert.equal(existsSync(staleTemp), false, "stale temp file survived");
  assert.equal(existsSync(freshTemp), true, "fresh temp file was removed");
  assert.equal(stateFiles(dirs.stateDir).length, 1);
});

test("state is confined to OPENCODE_PROGRESS_STATE_DIR", (t) => {
  const dirs = freshDirs(t);
  const res = runWrapper(dirs, ["--", ...py('print("ok")\n')]);
  assert.equal(res.status, 0, res.stderr);

  const state = readOnlyState(dirs.stateDir);
  assert.deepEqual(stateFiles(dirs.stateDir), [state.jobID + ".json"]);
  assert.equal(
    existsSync(join(dirs.home, ".local", "state", "opencode", "progress")),
    false,
    "wrapper wrote under the throwaway HOME default",
  );
});
