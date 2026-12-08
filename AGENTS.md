# AGENTS.md

This repository is the user's personal OpenCode configuration directory (`~/.config/opencode/`),
not an application. Every file here loads at session start and shapes future sessions. Working in
this repository itself also means reading REPO.md (layout, gitignore policy, editing rules).

## The Fusion pattern

One visible `mode: primary` agent (`orchestrator`) owns the plan, ambiguity calls, and final
review. It cannot edit files; every change is delegated to a `mode: subagent` shell and reviewed
before it is accepted. The roster is three capability shells plus the read-only advisor: `sidekick`
(execution, visual work, and commits), `analyst` (read-only generalist: exploration, research,
planning, visual inspection, red-team), `reviewer` (audit gate), and `advisor` (`mode: all`:
advisory discussion). Method knowledge lives in `skills/`; agent files are thin
capability shells that point at it. Subagents cannot ask the user, so the interactive settle loop
stays with the orchestrator.

This pattern describes this configuration repository and the coding sessions it starts; a project that ships its own agents and project config defines its own default primary and delegation rules.

## Invariants

- In this repository, primaries never edit. `orchestrator` decides when and what to commit, push, or merge, then
  delegates execution to `sidekick` through the `fusion-commit` skill and
  `skills/fusion-delegation-spec/templates/commit-task.md`. No other agent runs `git add`,
  `git commit`, or `git push`, and `sidekick` never amends or forces.
- The built-in `build` and `plan` primaries are disabled in `opencode.jsonc`
  (`agents.build.disabled`, `agents.plan.disabled`); `default_agent` is `orchestrator`, so a bare
  session starts in the single visible primary. `orchestrator` is the only `mode: primary`;
  `advisor` is `mode: all`, primary-capable and read-only, created on demand. `analyst` is not a
  picker entry: the orchestrator dispatches it as a read-only subagent.
- In this repository, the primary's `subagent` allowlist: `sidekick`, `analyst`, `reviewer`. The built-in `general`
  subagent is excluded - do not route to it.
- In this repository, only the orchestrator creates or removes git worktrees; execution agents never do.
- Code never hardcodes the composition: plugins, scripts, and commands discover agents from
  `agents/*.md` (mode and permission arrays), tiers from `profiles/*/tiers.json`, and skills from
  `skills/`. New agent files, tier entries, and skill directories are picked up automatically, and a
  roster-name literal in code is a bug. Agent and skill names in this and other docs are
  illustrative examples, not a registry.
- Primaries follow up with a running or finished child through the built-in `subagent` tool:
  call it again with that child's `sessionID` (plus `agent` and `description`). The follow-up is
  delivered at the child's next step boundary and does not abort in-flight work; only direct
  children can be followed up. Subagents report important mid-task discoveries to the orchestrator
  with the `report` tool (kind `note|question|blocker`) - the durable inbox plus live channel in
  `fusion-channel`.
- Permissions are V2 `permissions` arrays only, evaluated findLast (last matching rule wins):
  write the most general rule first and the specific exceptions last, so a deny-list policy reads
  blanket allow -> denies -> re-allows. Canonical action names are
  `read`, `edit`, `shell`, `subagent`, `skill`, `webfetch`, `websearch`, `external_directory`,
  `execute`, and MCP tool ids such as `ddgs_search_text`. Legacy names (`bash`, `task`, `write`,
  `apply_patch`) are silent no-ops inside an array.
- Frontmatter carries `description`, `mode`, and the V2 `permissions` array. `temperature`,
  `mcps:`, `skills:`, and `model:` are unsupported fields on opencode 2.2.6 and must not
  reappear.
- Model tiers are profile data: each profile authors `profiles/<name>/tiers.json`, which defines
  the tier names, their models, one-line descriptions, and a default tier per agent. A profile may
  define different or additional tiers. `scripts/tiers-sync.mjs` GENERATES the profile's
  `agents.*.model` pins from it - those pins are generated and must not be hand-edited. The sync
  runs at four points: `./install.sh` (which runs `scripts/tiers-sync.mjs --all`), `opencode-profile
  add`, a profile switch, and a plain/`OC_PROFILE` launch - the TUI switch and `opencode-profile
  switch` both sync first and refuse the switch when the sync fails (invalid `tiers.json`,
  unwritable overlay), while the `profile-switcher` plugin syncs the resolved profile's overlay at
  setup and only logs a warning on failure (an `OPENCODE_CONFIG` launch skips it: that overlay is
  already merged). The active profile is resolved with one precedence order everywhere: a launched
  `OPENCODE_CONFIG` overlay first, then `OC_PROFILE`, then the per-directory record in
  `.active-profile`, then the machine-wide fallback, then `default`. `opencode-profile` manages
  profiles (no `oc` launch wrapper remains). A profile with no `tiers.json` falls back to the base
  `opencode.jsonc` pins. The
  orchestrator reads the tier table from the bootstrap injection and chooses a tier per
  delegation. The `agents` mapping names each agent's default tier - a default, not a pin: pick
  the tier by the task's difficulty, and when it differs from the target agent's mapped tier (or
  from the delegating agent's tier for an unmapped agent), state the reason in the spec's Model
  tier section. The chosen tier's literal model id goes in the `subagent` call's `model`
  parameter. No skill or plugin may hardcode a tier name: a modality requirement such as image
  input is whatever a tier's description says. A tier whose model is empty is unavailable: do not
  route work that needs that modality to any model, and tell the user it is unavailable. Agent
  frontmatter never carries a model.
- Skills are advertised session-wide and filtered only by `skill` permission rules. An agent that
  needs a method loads it with the `skill` tool; restrict exposure with `skill` rules if needed.
- Branch plan logs follow the `fusion-plan-log` skill: `.plans/<branch>.md`, live sections
  (`Plan`, `Open issues`, `Next step`) rewritten by the primary, cumulative sections
  (`Decisions`, `Progress log`, `Implemented`) append-only, `.plans/` never tracked.
- `prune` (the DCP tool) takes `{topic, content}` where `content` is an array of
  `{startId, endId, summary}` ranges - never a plain string. A summary carries a previously
  pruned block forward with a `(bN)` placeholder; the `mNNNN`/`bN` boundary ids are renumbered
  every dispatch, so ids copied from an earlier call throw - use the currently visible tags.
- Output is ASCII only across all agents: ` - ` not em-dashes, straight quotes, `...`.
- Provider credentials and internal endpoints live in gitignored `secrets/` files referenced via
  `{file:...}` (or the opencode auth store); never commit secret values. The same advisory applies
  to history.

## Advisor bridge

`advisor` is a read-only `mode: all` agent dedicated to advisory discussion. The `advisor` tier is
optional and generic: each profile that defines it chooses its model and maps the agent to it. The
shipped `default` and `nightsense` profiles define it with `claude-agent/opus`, the Claude Agent
subscription alias; on that model the advisor runs on the logged-in Claude Agent provider
(`claude auth login` or `/connect`), not on the OpenCode provider's credits route. `cheap-local`
leaves the tier unset, so `/advise` refuses and reports that the advisor is not configured for that
profile, while a profile with no `tiers.json` resolves the advisor from the base
`opencode.jsonc` `agents.advisor.model` pin. A profile that defines the tier can choose any provider
and model for it. It is created on demand in an independent root session, either by the user from
the agent picker or by the orchestrator through the `advisor-bridge` plugin
(`plugin-src/advisor-bridge/`), and it never edits files or implements.

- `/advise "<topic>"` (`commands/advise.md`) is the orchestrator entry point: the orchestrator
  prepares only the Plan, Open issues, Next step, and recent Decisions from its context and
  `.plans/<branch>.md`, then calls `advisor_start` once with that topic and summary. It does not
  paste the full plan log and does not solve the problem itself.
- Each orchestrator session has one optional permanent advisor. The first `advisor_start` creates a
  root session and records the mapping; later calls prompt the same session with a new advice round,
  so its conversation history carries forward. An update never ends the advisor session, which is
  recreated only on authoritative absence: a not-found read is confirmed gone; any other failed
  session read leaves the thread and both mappings intact.
- The advisor informs on request. In an orchestrator-started session it calls `advisor_inform`,
  which posts the update to the orchestrator as a queued synthetic message (`session.synthetic`,
  queue and resume) and keeps the advisor session and both mappings alive; the advisor may keep
  discussing and inform again at any point. A user-invoked advisor session has no orchestrator
  mapping, so its report is its reply. An advisor update is advice, not a user command.
- The advisor tab persists after an update. The plugin's TUI half watches root `session.created`
  events and may focus the tab on first creation (best effort) only when both the configured title
  prefix and the configured advisor agent match; later rounds are switched to manually, and a
  disabled tab bar also falls back to a manual switch.
- Permission matrix: `orchestrator` may call `advisor_start`; `advisor` may call `advisor_inform`
  and denies `advisor_start` for itself; every other agent denies both.
- The bridge is the `advisor-bridge` plugin package (server half registers both tools, TUI half
  handles tab focus) plus `commands/advise.md`; `install.sh` installs its dependencies. A live
  smoke spends Claude subscription quota, so run it only after confirming that is acceptable.
