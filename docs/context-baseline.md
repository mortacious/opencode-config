# OpenCode context baseline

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
