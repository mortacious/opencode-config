# OpenCode context baseline

*Historical snapshot of the pre-roles configuration; numbers below are not current.*

Measured on 2026-12-11 with OpenCode 2.3.2 against the worktree config at
`/home/figelbrink/src/opencode-config-next` (commit `6379449`).

This document records the prompt/context footprint of the shipped agents: the
tokens reported for the first request of a fresh session and for a one-turn
follow-up in that same session. It is a measurement, not a target.

## Environment

- OpenCode: `opencode v2.3.2` (`/home/figelbrink/.local/bin/opencode`).
- Config worktree: `/home/figelbrink/src/opencode-config-next`, HEAD `6379449`.
  The worktree already had four modified files before this measurement
  (`.gitignore`, `install.sh`, `package.json`, `package-lock.json`); they were
  not changed by this task.
- Isolated config root: `/tmp/opencode/oc-next/config`, with
  `opencode` symlinked to the worktree:
  `ln -sfn /home/figelbrink/src/opencode-config-next /tmp/opencode/oc-next/config/opencode`.
- Scratch project: `/tmp/opencode/scratch` with a one-line `README.md`
  containing `Baseline scratch repository.`
- Auth: present in the isolated config (`opencode auth list` showed the
  OpenCode Go credentials, among others). No login was performed.
- Run outputs: `/tmp/opencode/baseline/`.

## Isolation

A probe run with `--print-logs` confirmed that the command started a private
server instead of attaching to the live background service:

```
message="cli starting" version=2.3.2 ... args="[\"serve\",\"--stdio\",\"--port\",\"0\"]" role=cli
message="watcher subscribe" path=/tmp/opencode/oc-next/config/opencode type=directory
```

The watcher path is the isolated config root, the server uses an ephemeral
stdio port (`--port 0`), and each measured run produced a fresh session id
recorded in `/tmp/opencode/baseline/`.

## Run shape

The accepted flag order puts global flags before `run`:

```bash
cd /tmp/opencode/scratch
XDG_CONFIG_HOME=/tmp/opencode/oc-next/config OC_PROFILE=default \
  opencode --standalone run --auto --format json --agent <agent> "<prompt>" \
  > /tmp/opencode/baseline/run-<agent>-<profile>-1.json
```

`--auto` before `run` is rejected (`Unrecognized flag: --auto in command
opencode run`); it belongs after `run`. `--standalone` was used for every run.

Prompts:

- `orchestrator`: `Reply with OK.`
- `sidekick`, `analyst`, `reviewer`: `Report the first line of README.md.`
- second turn in the same session, all agents: `Reply with OK again.`
  (`opencode --standalone run --auto --format json -s <sessionID> ...`).

No `--model` was passed. The profile pins decided the model; the
`providerID/modelID` in the tables comes from
`opencode --standalone session export <sessionID>`, because the JSON stream
does not carry a model field.

### Cheap-local profile deviation

The cheap-local rows were run with the profile overlay applied at launch:

```bash
XDG_CONFIG_HOME=/tmp/opencode/oc-next/config OC_PROFILE=cheap-local \
OPENCODE_CONFIG=/home/figelbrink/src/opencode-config-next/profiles/cheap-local/opencode.jsonc \
  opencode --standalone run --auto --format json --agent <agent> "<prompt>"
```

`OC_PROFILE=cheap-local` alone did not apply the profile's agent pins at
launch: the first assistant message of an orchestrator run was recorded with
`opencode-go/deepseek-v4.1-flash#max` (17001 tokens input), and a sidekick run
started on deepseek (15418 tokens) and only switched to qwen on later
assistant messages. The `OPENCODE_CONFIG` overlay path is the precedence-first
profile launch path described in `AGENTS.md`; with it the first request was
already served by the cheap-local pin. The cheap-local rows therefore measure
the profile configuration, not the bare `OC_PROFILE` environment variable.

## Results

Prompt measurements, in provider-reported tokens. "Req 1" is the first
assistant message of a fresh session; "Req 2" is the first assistant message
of one follow-up turn in the same session.

| Profile | Agent | provider/model | Req 1 input | Req 1 cache.read | Req 2 input | Req 2 cache.read |
|---|---|---|---|---|---|---|
| default | orchestrator | `opencode-go/deepseek-v4.1-flash#max` | 16736 tokens | 0 tokens | 124 tokens | 16640 tokens |
| default | sidekick | `opencode-go/deepseek-v4.1-flash#max` | 15066 tokens | 0 tokens | 219 tokens | 16000 tokens |
| default | analyst | `opencode-go/deepseek-v4.1-flash#max` | 13082 tokens | 0 tokens | 343 tokens | 14208 tokens |
| default | reviewer | `opencode-go/deepseek-v4.1-flash#max` | 13217 tokens | 0 tokens | 417 tokens | 14208 tokens |
| cheap-local | orchestrator | `Amenable Thor 1/qwen38-flash-next` | 17316 tokens | 0 tokens | 725 tokens | 16640 tokens |
| cheap-local | sidekick | `Amenable Thor 1/qwen38-flash-next` | 745 tokens | 14976 tokens | 197 tokens | 15808 tokens |

Sessions measured (for reproduction):

- default orchestrator: `ses_d9aca5d5dffeE6MfzEGTeiseQE`
- default sidekick: `ses_d9ac9b10effeU6L2JKH5CyIbaf`
- default analyst: `ses_d9ac9393cffecRhG2yJ4SgIk2B`
- default reviewer: `ses_d9ac8a2f2ffesFxR0QIfaFcYKs`
- cheap-local orchestrator: `ses_d9ac2296effe23LNPJh2xkAOmX`
- cheap-local sidekick: `ses_d9ac2d183ffe7yYIzPuZhriKIK`

The tool-using agents produced a tool-call step before their answer, so the
first assistant message is not the final text. Additional run-1 assistant
steps:

- default sidekick: 1053 tokens input, 14976 tokens cache.read
- default analyst: 1241 tokens input, 13056 tokens cache.read
- default reviewer: 1056 tokens input, 13184 tokens cache.read
- cheap-local sidekick: 880 tokens input, 14976 tokens cache.read

Run-1 output tokens for the first assistant message: orchestrator default 3,
sidekick default 81, analyst default 122, reviewer default 64, orchestrator
cheap-local 4, sidekick cheap-local 45.

## Static metrics

| Metric | Value |
|---|---|
| Worktree commit | `6379449` |
| `AGENTS.md` | 127 lines, 10179 bytes |
| Skills (`find skills -maxdepth 2 -name SKILL.md`) | 15 |
| MCP servers in `opencode.jsonc` | 9 local entries, 1 disabled (sourcegraph), 8 active |
| `grep -c 'action:' agents/orchestrator.md` | 95 (permission-rule proxy) |
| `grep -c 'action:' agents/sidekick.md` | 82 (permission-rule proxy) |
| `grep -c 'action:' agents/analyst.md` | 131 (permission-rule proxy) |
| `grep -c 'action:' agents/reviewer.md` | 151 (permission-rule proxy) |
| `grep -c 'action:' agents/advisor.md` | 123 (permission-rule proxy) |

The `action:` counts are a proxy for the size of each agent's permission
arrays; they are not tool counts.

## Caveats

- Blocked cells: none. The cheap-local endpoint responded, and every
  `--agent` launch succeeded (no subagent-mode restriction error).
- The cheap-local rows measure the launch-time profile overlay, not
  `OC_PROFILE` alone; see the deviation note above.
- `cache.read` is provider-side prefix caching and is shared across sessions.
  The cheap-local sidekick first request already had 14976 cached tokens, so
  its uncached prompt cost is not isolated; a genuinely cold first request for
  that model was not observed. The default-profile first requests were the
  first of their model/server generation and reported 0 cache tokens.
- Token counts come from the providers' own tokenizers; default and
  cheap-local numbers are not directly comparable as character counts.
- The reviewer and analyst system prompts include their report contracts, so
  their baselines are larger than sidekick's in the default profile even
  though all four share the same model pin.
- The advisor agent was not measured; the task scoped four agents.
- The scratch project has no `AGENTS.md` or skills, so the numbers reflect the
  config-root instructions and tool definitions, not project-local context.

## Prompt-diet experiments

Measured on 2026-12-12 with OpenCode 2.3.2 against a copy of the worktree
config at commit `a8393a2` (the copy was made before `a7e00e9` landed; both
arms of every experiment share that same prompt, so the deltas are unaffected
by the later `AGENTS.md`/`REPO.md` edit). The resolved model for every run was
the default-profile pin `opencode-go/deepseek-v4.1-flash#max`, confirmed with
`opencode --standalone session export`; no `--model` was passed.

These experiments isolate the prompt cost of the tool surface, not of the
agent prompt: each pair differs only by one appended permission rule in the
temporary copy.

### Method

The worktree was copied out of the live config so the measurements could not
touch the worktree or the live config root:

```bash
mkdir -p /tmp/opencode/exp-config /tmp/opencode/oc-exp/config
rsync -a --exclude .git --exclude node_modules --exclude '.venv*' \
  --exclude lumo-tamer --exclude secrets --exclude .plans \
  /home/figelbrink/src/opencode-config-next/ /tmp/opencode/exp-config/
ln -s /home/figelbrink/src/opencode-config-next/node_modules /tmp/opencode/exp-config/node_modules
ln -s /home/figelbrink/src/opencode-config-next/secrets /tmp/opencode/exp-config/secrets
ln -sfn /tmp/opencode/exp-config /tmp/opencode/oc-exp/config/opencode
```

Auth stayed in the default data dir, so no login was performed. Every run used
the baseline launch shape, one fresh session per arm, in the empty scratch
project:

```bash
cd /tmp/opencode/scratch
XDG_CONFIG_HOME=/tmp/opencode/oc-exp/config opencode --standalone run --auto \
  --format json --agent <agent> "Reply with OK." \
  > /tmp/opencode/exp-runs/<run>.json 2> /tmp/opencode/exp-runs/<run>.err
```

The first-request prompt size was parsed from the first `step_finish` event of
the JSON stream:

```bash
node -e '
const fs=require("fs");
const lines=fs.readFileSync(process.argv[1],"utf8").trim().split("\n");
for(const line of lines){const e=JSON.parse(line);
  if(e.type==="step_finish"){console.log(JSON.stringify(e.part.tokens));break}}
' /tmp/opencode/exp-runs/<run>.json
```

`tokens.input` is reported by the provider; `tokens.cache.read` is a prefix
cache hit. Because the provider may serve the same prompt partly from cache,
the table reports `input + cache.read` as the prompt size and shows both
columns; the delta is computed on that total. One debugger-deny run reported
1152 cached tokens and its rerun reported 0, both totalling 13453, so the
total is the stable quantity.

The permission rule was appended to the frontmatter array in the temporary
copy only, before the closing `---`:

- Experiment 1 (`agents/sidekick.md`):
  `{action: "debugger_*", resource: "*", effect: "deny"}`
- Experiment 2 (`agents/orchestrator.md`):
  `{action: "execute", resource: "*", effect: "deny"}`

### How `resource: "*"` differs from a narrower deny

This is confirmed in the installed OpenCode 2.3.2 bundle
(`/home/figelbrink/.local/lib/node_modules/@opencode/cli/bin/opencode.exe`).
`Tool.snapshot` builds the advertised tool definitions and skips a tool when
this predicate is true:

```js
var jc=(e,r)=>{let s=r.findLast((i)=>xw(e,i.action));return s?.resource==="*"&&s.effect==="deny"}
```

The snapshot loop applies it to each tool's permission key and the agent's
permission array (`if(jc(Ce.options?.permission??we,L))continue`). So a `deny`
whose last matching action rule carries `resource: "*"` removes the tool from
the advertised definitions entirely; a narrower deny (a concrete resource, not
`"*"`) is not matched by `jc`, the definition stays advertised, and only the
call is rejected at permission evaluation time. For `execute`, the same
predicate disables Code Mode for the agent (`jc("execute", permissions)`
returns an `ExecutionFailure` before tool execution).

### Results

| Experiment | Agent (default pin) | Permission appended | Req 1 input | Req 1 cache.read | Prompt total | Delta |
|---|---|---|---|---|---|---|
| 1. Deny hides tools | sidekick | none (as-is) | 14683, 14683 | 0, 0 | 14683 | - |
| 1. Deny hides tools | sidekick | `debugger_*` deny on `"*"` | 12301 / 13453 | 1152 / 0 | 13453 | -1230 |
| 2. Code Mode | orchestrator | none (as-is) | 16058, 16058 | 0, 0 | 16058 | - |
| 2. Code Mode | orchestrator | `execute` deny on `"*"` | 43948, 43948, 43948 | 0, 0, 0 | 43948 | +27890 |
| 3. Debugger family cost | sidekick | (experiment 1 delta) | - | - | 1230 | vs 1500 threshold |

Experiment 1: hiding the debugger tool family saves 1230 tokens (14683 as-is
minus 13453 with the deny), measured twice per arm. Experiment 3 uses the same
number against the plan's 1500-token threshold: the debugger family is 270
tokens below the threshold.

Experiment 2: denying Code Mode raises the orchestrator prompt from 16058 to
43948 tokens, so Code Mode is worth 27890 tokens of prompt for this agent -
the largest single lever found. The run still succeeded: exit code 0, output
`OK`. Three deny runs (with `--print-logs` at info, debug, and trace) all
reported 43948 input tokens with no cache read.

### Tool-list exposure

The JSON stream and `--print-logs` (info, debug, and trace) do not expose the
per-request advertised tool definitions; the logs only report MCP connection
counts (github 23, codegraph 1, dblp 7, semantic-scholar 9, debugger 29,
ddgs 6, arxiv 4, pdf-mcp 13). The token deltas above are therefore the
measured evidence, and the bundle predicate quoted above is the source
confirmation of the mechanism. No API for listing the advertised definitions
was available.

### Runs

| Arm | Session |
|---|---|
| 1 sidekick as-is | `ses_d9a6b4e04ffeeB2LfTKcbONRSv`, `ses_d9a674198ffeldGuVpVxV8eEH3` |
| 1 sidekick debugger deny | `ses_d9a6a72beffe1vpHx9zuwjTMp3`, `ses_d9a66fdbbffeSZOFvXHuZxqxmW` |
| 2 orchestrator as-is | `ses_d9a6bea4affeaG0ogo1AAu2UI0`, `ses_d9a694b1cffeqXJhCifGksqIOr` |
| 2 orchestrator execute deny | `ses_d9a699465ffeqK0GtcTmkF0zNn`, `ses_d9a680213ffePSWTWpE3dffWeR`, `ses_d9a67ba5fffeMhEHoc433plSQd` |

Two orchestrator as-is sessions are listed because the probe and a
`--print-logs` rerun were both 16058 tokens; the table uses one of them. No
blocked cells: every launch exited 0 and answered `OK`.

## After the prompt diet (0ecae75)

| Agent | Before input | After input | Delta | After cache read |
|---|---|---|---|---|
| orchestrator | 16736 | 8840 | -7896 | 0 |
| sidekick | 15066 | 9907 | -5159 | 0 |
| analyst | 13082 | 9458 | -3624 | 0 |
| reviewer | 13217 | 7429 | -5788 | 0 |

Method: isolated XDG config copied from 0ecae75; same scratch project and prompts as the baseline. Visible skills: 5 (10 hidden by disable-model-invocation). Permission brief: 6 lines. Tool matrix: resource-"*" denies hide unneeded families; `execute` stays allowed.
Caveats: no blocked cell. Profile difference: the copied `.active-profile` resolves `/tmp/opencode/scratch` to `cheap-local` (no global record), so the orchestrator's injected role table used cheap-local model names; the runs still used the base `opencode.jsonc` pins (`opencode-go/deepseek-v4.1-flash#max`) and no `OC_PROFILE` was set.
The tool matrix removed the most context: the `resource: "*"` denies stop unneeded MCP tool families from being advertised, and tool definitions were the dominant block in the baseline. The slimmer `AGENTS.md` (127 -> 22 lines) and the 5-entry visible skill catalog account for the rest; the same-session follow-up still caches (orchestrator 36 input / 8832 cache read, sidekick 1739 / 9856, analyst 759 / 9344, reviewer 825 / 7424).
