# opencode config

Personal opencode configuration. Managed as a public git repo for deployment across machines.

## Requirements

- opencode >= 2.3.0 (tested on 2.3.2). The pinned context plugin `opencode-dcp@2.0.5`
  targets the 2.3 API line; `install.sh` aborts early on older versions
  (`SKIP_OPENCODE_VERSION_CHECK=1` bypasses the check, unsupported).
- Node.js >= 22 with npm - for `scripts/` and the plugin packages.
- Python, per environment: the interpreter you point the kernel at needs `ipykernel` (it ships
  `debugpy`), and whichever Python launches the kernel host needs `jupyter_client`. The kernel
  does not create or manage an environment.
- Optional, for C/C++ PID attach only: ptrace permission (`kernel.yama.ptrace_scope=0`). Launch
  mode, Python launch, and Python TCP attach do not need it.

## Deploy to a new machine

1. Install opencode itself (>= 2.3.0; out of scope for this repo).
2. Install Node.js + npm if not present (on Arch: `sudo pacman -S nodejs npm`).
3. Clone this repo directly into your opencode config directory:
   ```
   git clone <repo-url> ~/.config/opencode
   ```
4. Run the bootstrap script:
   ```
   cd ~/.config/opencode
   ./install.sh
   ```
   This installs the local plugin-authoring dependencies (`@opencode-ai/plugin`, `@opencode/plugin`) into `./node_modules` (nothing global), auto-installs the `github-mcp-server` Go binary into `./bin/`, creates three Python venvs with `uv` - `./.venv/` (`mcp-dblp` plus the `counsel` server deps), `./.venv-ddgs/` (`ddgs[mcp]`, retained), and `./.venv-web/` (the `web` pool's `mcp` and `ddgs`) - installs every local plugin package's dependencies, checks that `codegraph` is available on PATH, and reminds you to set `NEURALWATT_API_KEY`.
5. Install `codegraph` yourself if the script warned it is missing (on Arch: `sudo pacman -S codegraph`). The codegraph MCP server configured in `opencode.jsonc` will not start without it.
6. `install.sh` now auto-installs the `github-mcp-server` Go binary into `./bin/` (symlinks a system one if present, otherwise downloads the latest release from GitHub) and creates a self-contained Python venv at `./.venv/` with `mcp-dblp` installed via `uv`. Run `./install.sh` on each deployed machine; re-running is safe.
7. `install.sh` creates empty placeholder files in `secrets/` for the research-API keys. Paste each key into its file (just the key, no `var=` prefix or quotes): `secrets/semantic_scholar_api_key` (optional, https://www.semanticscholar.org/product/api) and `secrets/github_personal_access_token` (recommended, https://github.com/settings/tokens). No shell sourcing needed - opencode reads these files directly at startup.
8. Export `NEURALWATT_API_KEY` in your shell (e.g. add to `~/.bashrc` or `~/.zshrc`).
9. Start opencode. It will resolve `opencode-dcp@2.0.5` and `opencode-models-discovery@2.5.0` (listed in `opencode.jsonc`) on first run; the local plugin package `plugin-src/fusion-audit` is also listed there and its dependencies are installed by `./install.sh`.
10. The local plugin package `plugin-src/profile-switcher` (also listed in `opencode.jsonc`) is installed by `./install.sh` and provides in-session profile switching: `/profile` in the TUI plus a `Profile:` sidebar indicator, hot-swapping agent models without a service restart. Profile state is per opencode window directory in `<CONFIG_DIR>/.active-profile` (format v1: an optional machine-wide `global\t<name>` fallback record plus one `location\t<absDir>\t<name>` record per directory; an explicit per-directory `default` overrides the global fallback; a legacy single-line file is read as the global record). The plugin resolves the active profile when opencode starts (launched `OPENCODE_CONFIG` overlay, then `OC_PROFILE`, then the directory's `location` record, then the last global record, then `default`) and applies it at runtime, so plain `opencode` launches under the directory's profile; for a role-managed profile it first regenerates the overlay from `roles.json` (an `OPENCODE_CONFIG` launch skips that: its overlay is already merged). `/profile set <name>` sets the CURRENT directory's profile (persisted in `.active-profile`) and applies it live; there is no separate profile CLI - management is the in-session `/profile` command and the agent-facing `profile` tool, and `/profile new | edit | rm` author, update, and remove profiles from a spec. The machine-wide `global` fallback record (format v1) is still honored when a directory has no record. Windows in different directories are fully independent, with separate profile records and no cross-window model migration; windows on the same directory share that directory's record and, within one shared service, converge with each other. A live switch rewrites the persisted models of the sessions the switching window currently has open as tabs (plus sessions created in that location afterward) - not the whole history - and only sessions whose model matches the previous profile target for their agent migrate: sessions manually moved to a different model are left alone, other sessions running at switch time pick up the new model once idle, and the session that invoked `/profile` is switched immediately even mid-turn (a refused switch is retried once that session goes idle).
11. The local plugin package `plugin-src/subagent-view` restores the v1-style live subagent model/token sidebar section. Its dependencies are installed by `./install.sh`.
12. The local plugin package `plugin-src/fusion-bootstrap` injects the Fusion skill reminder as an extra system part (primaries get the delegation-template nudge, children get the "task prompt is the full spec" reminder). Its dependencies are installed by `./install.sh`.
13. The local plugin package `plugin-src/fusion-channel` provides the `report` tool (child -> parent notes/questions/blockers, written to a durable inbox log). It has no external dependencies; `./install.sh` installs it like the others.
14. The local plugin package `plugin-src/subagent-cap` caps concurrent subagent spawns per profile (unlimited by default). Its dependencies are installed by `./install.sh`.
15. The local plugin package `plugin-src/handoff-bridge` is deactivated 2026-12-13; the package remains in the tree and installs its deps, but `/handoff` is not registered (kept for a later removal decision).
16. The local plugin package `plugin-src/tool-diet` removes tools the active profile's `tools.deny` list names from every model request. Its dependencies are installed by `./install.sh`.
17. The local plugin package `plugin-src/notebook` injects a capped, read-only `lab-notebook/` snapshot into the configured agents and serves `/notebook status|validate` (see "What runs"). Its dependencies are installed by `./install.sh`.
18. The local plugin package `plugin-src/progress` provides the `progress` tool and job listing over the state files written by `bin/opencode-progress`, plus the TUI footer status line (see "What runs"). Its dependencies are installed by `./install.sh`.
19. The local plugin package `plugin-src/role-dispatch` (also listed in `opencode.jsonc`) provides role-based delegation, the `/roles` picker/switcher, and the model-free role table; it reads the generated `profiles/<name>/profile.json`. Its dependencies are installed by `./install.sh`, and `install.sh` warns if the generated profiles are out of sync (run `node scripts/roles-to-profile.mjs` to regenerate; install never rewrites profiles).
20. The local plugin package `plugin-src/kernel` adds the `kernel` and `kernel_export` tools (one persistent Python kernel per session, plus nbformat 4.5 export); its `opencode.jsonc` entry is currently commented out (temporarily disabled 2026-12-07: the plugin crashes; re-enable by uncommenting), so the `kernel` skill stays denied meanwhile. The `debugger` MCP server (`@debugmcp/mcp-debugger@0.26.0`) is configured and active. Both are covered in "Kernel and debugger" below, and `scripts/check-runtime.sh` reports whether their Python prerequisites are present.

## What runs

- **`counsel`** - local MCP server (`bin/mcp-counsel`, `mcp-servers/counsel/`, configured by
  `counsel.json`): `counsel_ask` / `counsel_compare` / `counsel_status` and `/counsel "<topic>"`.
  It shells out to the local `lumo` and `claude` CLIs, so a logged-in CLI is required and no API
  key is needed; it is a last-resort second opinion, not a retrieval service.
- **`web`** - pooled MCP server (`bin/mcp-web`, `mcp-servers/web/`, configured by `web.json`)
  fronting `web_search` / `web_fetch` / `web_status`. The `ddgs` provider is enabled and needs no
  quota or key; `parallel` and `exa` stay disabled in the shipped config unless their key file or
  `PARALLEL_API_KEY` / `EXA_API_KEY` is present.
- **`notebook`** - plugin (`plugin-src/notebook/`, configured by `notebook.json`) that injects a
  capped, read-only `lab-notebook/` snapshot into `orchestrator` and `analyst` sessions and serves
  `/notebook status|validate` (`/notebook consolidate` is the manual consolidation trigger). The
  `notebook-rules` and `research-lab-notebook` skills define the record; the vendored validator
  takes `--strict` to fail on warnings.

## Kernel and debugger

Two additions cover work that outlives one tool call: a session-scoped Python kernel, and a DAP
debugger for Python and C/C++. The kernel plugin's `opencode.jsonc` entry is commented out for now
(see the install step); the debugger is active.

- **`kernel`** runs one Python cell per call in a persistent Jupyter kernel owned by
  `plugin-src/kernel/` (plugin + `host.py`). State persists across calls and compaction, each
  session has its own kernel, and a subagent never shares the parent's. Arguments: `code`,
  `timeout` (seconds, 30 default, 0 disables, max 3600), `reset`, and `kernel` (an absolute
  Python path or a kernelspec name; empty auto-discovers `KERNEL_PYTHON`, the active venv/conda
  env, the project `.venv`/`venv`, then `python3`, taking the first with `ipykernel`). Inline
  output is capped at 50 KiB with the full text left in a log file; images are saved and returned
  as paths, and each executed cell's result text starts with an `In[n]` label (`Out[n]` marks
  execute results; the cell source stays in the tool input and is not repeated in the result).
  One timeout keeps the kernel when SIGINT is acknowledged and kills it only when the kernel is
  unresponsive, in which case its state is lost. `reset` wipes state on purpose, and is the way to
  switch interpreters.
- **`kernel_export({path, title})`** writes the session journal as an nbformat 4.5 `.ipynb`,
  relative to the project root, adding `.ipynb` when missing and using `notebooks/<topic>.ipynb`
  by convention. It carries full outputs and images, records reset boundaries, and refuses past
  1000 code cells or 2 MiB per cell. `--export-only` also works from a bare `python3`, since the
  journal and metadata are the only inputs; set `PYTHON_EXPORT` to an absolute interpreter path to
  override which Python performs the export (export-only - it does not select the kernel, and the
  export needs only the standard library).
- **`debugger`** is the MCP server configured as
  `npx -y @debugmcp/mcp-debugger@0.26.0 stdio --log-level error`. It creates sessions, sets
  breakpoints, launches or attaches to Python and C/C++ targets, and exposes stack traces,
  scopes, locals, and expression evaluation. Python launch needs `executablePath` pointing at
  the env interpreter (which must have `debugpy`, normally installed with `ipykernel`); C/C++
  launch needs `-g -O0` and the binary as the script path; Python TCP attach needs a target
  started with `python -m debugpy --listen 127.0.0.1:5678` that stays alive; C++ PID attach
  needs ptrace permission. `get_output` reflects DAP output events, not every byte the target
  writes, so read a launched program's own stdout from the terminal.

The transcript is the primary kernel cell view. With `"session": { "verbosity": "medium" }` in
`cli.json`, ordinary tool calls including `kernel` render as their own rows while
read/search exploration calls (`read`, `glob`, `grep`, `webfetch`, `web_search`) still group under
`exploration`. Expanding a `kernel` call shows the source as its input, the executed cell's
`In[n]`-labeled result text, and inline images. `/kernel` remains the optional full-session
panel: syntax-highlighted cells, their outputs, images, and reset dividers
for the current session, updating live through the plugin's `kernel` RPC (`cell` and `reset`
events). It reads the same `meta.json` / `cells.jsonl` as export, so a new session shows an
empty panel instead of an error. The panel renders PNG and JPEG outputs from the journal in
place, up to 3 images per cell. Inline previews of saved image files in the transcript
(PNG/JPEG, 3 per cell, 2 MiB each, 6 MiB total) separately need
`"session": { "image_preview": true }` at the top level of `cli.json`; the saved image
paths stay in the tool metadata either way.

Prerequisites are per environment, not vendored: `ipykernel` in each kernel env,
`jupyter_client` in the host interpreter, and `debugpy` (from `ipykernel`) in each debug launch
env. Run `scripts/check-runtime.sh` to report which are present; pass `--python <path>` to check
a specific interpreter instead of the auto-discovered one. `./install.sh` runs this check as a
hard gate: the bootstrap fails when no selected interpreter has `ipykernel`. The remedy is to
activate a conda/venv env with `ipykernel`, set `KERNEL_PYTHON` to that env's interpreter, or run
`scripts/check-runtime.sh --python <env>/bin/python`. `KERNEL_HOST_PYTHON` is the optional host
interpreter for named kernelspecs and must import `jupyter_client` when set.

The `kernel` and `kernel_export` tools are granted to both `orchestrator` and `sidekick`. They
are a code-execution surface with the same trust as `shell`: a kernel cell runs arbitrary Python
in the selected environment.

State lives in `$XDG_STATE_HOME/opencode/kernel` (or
`~/.local/state/opencode/kernel/<sessionID>` when `XDG_STATE_HOME` is unset): the per-session
journal, metadata, and ephemeral kernelspec. It is safe to delete when no session is running.
Exported notebooks are written under the project, not the state dir.

For existing `.ipynb` files, the community `opencode-ipynb` plugin, if installed, is the right
tool for inspecting, reading, editing, running, cleaning, and LSP-checking notebook files. This
kernel is session-scoped and does not require a notebook file to exist. `kernel_export` writes a
standard nbformat notebook that such a tool, or Jupyter itself, can then open and edit.

## What lives where

See `REPO.md` for the authoritative layout map and `AGENTS.md` for the Fusion delegation pattern that governs how the agents (`orchestrator` as the single entrypoint, then `sidekick` for execution and commits, `analyst` for read-only exploration/research/planning/visual inspection/red-team, and `reviewer` for the audit gate) divide planning from execution.

## Profiles

A home-grown profile system lets you launch opencode under different model/config overlays. Each profile authors `profiles/<name>/roles.json`, which defines the role names, their models, one-line descriptions, a default role per agent, an ordered `escalation` ladder, and a `tools.deny` list of tool-id patterns; a profile may define different or additional roles. `scripts/roles-sync.mjs` expands it into a GENERATED `profiles/<name>/opencode.jsonc`. An empty role model marks that role unavailable in the profile rather than invalid: `cheap-local` ships its vision role unset because its local model has no vision support, and only an unmapped role may be empty. The shipped profiles map the hidden `compaction` agent to the `tiny` role; `default` pins that role to `opencode-go/deepseek-v4.1-flash#high`, and the base `opencode.jsonc` leaves compaction unset, so only an unconfigured profile compacts with the session model. The `role-dispatch` plugin resolves the profile per session directory with the same precedence and injects the generated `profile.json` role table; roles with an empty model are omitted from that table (the roles.json/overlay path still treats them as unavailable). The `profile-switcher` plugin applies the resolved profile's model subset at runtime, so no launcher is needed. Edit `roles.json`, never the generated overlay: a hand-edited `roles.json` is synced on the next `./install.sh` (which runs `scripts/roles-sync.mjs --all`), profile switch, or plain `opencode` launch (the profile-switcher plugin regenerates the resolved profile's overlay at setup; an `OPENCODE_CONFIG` launch skips that because its overlay is already merged). Creating or editing a profile in-session (`/profile new | edit`, or the agent's `profile` tool) writes the authored `roles.json` and regenerates both generated files in one step; `/profile edit` builds all three files from the complete spec it is given, using the existing file only as base data for agents, escalation, tools, and the default role, so a hand edit is replaced rather than synced. Profiles travel with the repo via `git pull`.

### Install

`./install.sh` does not install a profile CLI. Profile management lives inside opencode: `/profile` in the TUI (the `profile-switcher` plugin) for people and the `profile` tool for the agent; plain `opencode` still applies the active profile by itself. The script runs `scripts/roles-sync.mjs --all` to regenerate every role-managed overlay, and ensures `profiles/default/opencode.jsonc` exists; it is tracked and generated from `profiles/default/roles.json`, so a normal checkout already has it. It also symlinks `bin/opencode-progress` into `~/.local/bin/opencode-progress` (or `/usr/local/bin` if that is writable): make sure `~/.local/bin` is on your PATH (add `export PATH="$HOME/.local/bin:$PATH"` to your shell rc if not), otherwise the `progress` tool cannot find the wrapper.

### Use

Plain `opencode` applies the active profile for the current directory - the `profile-switcher` plugin resolves it at startup. For a one-off launch under another profile (not persisted):
```
OC_PROFILE=cheap-local opencode   # cheap-local role models: every agent
OC_PROFILE=default opencode       # deepseek-v4.1-flash roles, vision on glm-5.3-flash
opencode                          # uses .active-profile or 'default'
```
`OC_PROFILE` is a launch-only override: it is never written to `.active-profile`.

Set the profile for this directory (persisted in `.active-profile` and applied live):
```
/profile set cheap-local
```

List profiles (the active one is marked for the current directory):
```
/profile list
```

Print the effective profile for the current directory:
```
/profile current
```

### Create a profile

A profile is spec-driven: the spec carries the same `roles` object the profile authors in `roles.json` (role models and one-line descriptions, an optional agent -> role map, the `escalation` ladder, and `tools.deny`). `--base <profile>` inherits the base profile's agent map, escalation ladder, and tool denials for whatever the spec omits; roles are not inherited, so a spec can start from one role. The lifecycle writes the authored `roles.json` and regenerates `opencode.jsonc` and `profile.json` from it, so the new profile is role-managed from the start:
```
/profile new experimental --base default --spec /tmp/experimental.json
```
The spec may also be passed as inline JSON instead of `--spec <path>`. To retarget an existing profile, point its role entries at the new ids and run `/profile edit <name> (<json>|--spec <path>)`; `--base` applies to creation only. Remove a profile with `/profile rm <name> --yes` (add `--force` when a `.active-profile` record still references it); `default` and the last remaining profile stay protected. The agent-facing `profile` tool exposes the same lifecycle (actions `create`, `update`, `remove`, the last requiring `confirm: true`).

### Install an external project-local bundle

This repo no longer carries a bundle-install command. Clone the bundle into the target project and run the bundle's own setup script, which installs its agents/skills/knowledge/opencode.json into that project (per-project, project-local; the global profile system does NOT carry them):
```
git clone <bundle-url> ~/my-vault/.agentic-vault
~/my-vault/.agentic-vault/setup.sh
```
For `agentic-vault` the result lands in `~/my-vault/.opencode/`.

### Adding a new model for cheap experiments

If the model is not yet registered as a provider model in `opencode.jsonc`, add it under the relevant `provider.<name>.models` block first. Then edit the relevant `profiles/<name>/roles.json` role value (synced by the next `./install.sh`, profile switch, or plain `opencode` launch), or create a profile whose spec points the roles at the new id:
```
/profile new cheap-qwen --base default --spec /tmp/cheap-qwen.json
OC_PROFILE=cheap-qwen opencode
```

## Secret handling

This repo is public. The `Amenable Thor 1` provider block in `opencode.jsonc` reaches a LAN-only server; its API key and base URL are not in the tree - they live in the gitignored `secrets/lan_api_key` and `secrets/lan_base_url` files and are pulled in via `{file:...}` references. The `neuralwatt` provider key is NOT in the repo - it is read from the environment (`NEURALWATT_API_KEY`) and must be set per machine.

The research-API keys (Semantic Scholar, GitHub PAT) live in the gitignored `secrets/` directory as one file per key, referenced from `opencode.jsonc` via `{file:secrets/<name>}` interpolation - opencode reads them directly at startup, so no shell sourcing is needed. `install.sh` creates empty placeholders. Sourcegraph keys (if enabled later) use `{env:SRC_ENDPOINT}`/`{env:SRC_ACCESS_TOKEN}` environment variables instead.

## Updating a deployed machine

```
cd ~/.config/opencode
git pull
./install.sh
```

Restart opencode after pulling - config is loaded once at session start and is not hot-reloaded.
