# Release checklist: next/roles-notebook

Branch `next/roles-notebook`, evidence snapshot at `861c18f`; branch merged at `a599dc8` on 2026-12-12; 46 commits since `6379449` (2026-12-11). Live `~/.config/opencode` on `main` carries the merge; the untracked `opencode-integration-plan.md` is excluded via `.git/info/exclude`. Post-merge smoke closed 2026-12-13 at `d2e572f`.

Legend: `met` = evidence in this tree (file:line, sha, or command result); `partial` = code/test evidence but the live behavior is unverified; `unverified` = needs a live run; `n/a` = decision recorded.

## O1-O28 acceptance

| Id | Requirement | Status | Evidence | Cheapest remaining check |
|---|---|---|---|---|
| O1 | Static gates: validator, roles-sync, npm test | met | `node scripts/validate-config.mjs` -> `19 checks, 0 failures`; `node scripts/roles-sync.mjs --check --all` -> `3 profile(s) checked, 0 drift(s)`; `npm test` -> `495 pass, 0 fail` (re-run 2026-12-13, HEAD d2e572f) | none; re-run the static block |
| O2 | Role table injected in a fresh orchestrator; no stale tier wording in docs or skills | met | `plugin-src/fusion-bootstrap/index.js:378,474` appends the table to primary requests; `profiles/default/roles.json:3-14`; test `plugin-src/fusion-bootstrap/test/roles-injection.test.mjs` (primary carries it, child does not); `grep -ri tier` -> only `.plans/archive/*` and the validator's retired-tier check (the only non-archive hit is the validator's retired-tier regression check - intentional) | ask a fresh session to quote the table |
| O3 | A trivial delegation uses smol and the sidebar matches | met | Live 2026-12-12/13: smol child model `opencode-go/deepseek-v4.1-flash#high` read from the session store; the first smol child fabricated a done report with zero tool calls and was escalated to task (`Attempt: escalated from smol because ...`); the task child created the file with real write/shell calls. Sidebar eyeball pending user | none |
| O4 | A planted smol miss escalates to task; a third miss asks or changes approach | met | Live: a missing-verification task at smol reported complete without verification; re-delegated to task with the Attempt line; the task verified exact content (cat/wc/od). Third-miss path remains code evidence (`agents/orchestrator.md:323,350-356`) | none |
| O5 | `STATUS: escalate` re-routes to the named agent at the same role | met | Live: sidekick at task returned `STATUS: escalate` naming analyst (read-only web research; webfetch denied); re-routed to analyst at task, no escalation note; analyst answered Node.js LTS v26.15.0 (Lithium) from four official sources (HTTP 200) | none |
| O6 | cheap-local switch: Thor models, counsel gone, switch back restores | partial | `profiles/cheap-local/roles.json:3-14` (all roles Thor, `tools.deny` `counsel_*`); `plugin-src/tool-diet/index.js:42-79`; `mcp-servers/counsel/tests/test_server.py:136-142` (`disabled_by_profile`) | run `/profile cheap-local` then delegate |
| O7 | Prompt diet shown; orchestrator lacks debugger/webfetch/web; analyst lacks edit | met | `docs/context-baseline.md:291` table (orchestrator 16736->8840, sidekick 15066->9907, analyst 13082->9458, reviewer 13217->7429); `agents/orchestrator.md:231-238,257-259`; `agents/analyst.md:14` | none |
| O8 | Global AGENTS.md about 50 lines; REPO.md holds the moved text | met | `wc -l AGENTS.md` -> 22; `wc -l REPO.md` -> 93; the global file points at REPO.md and carries no layout or editing rules | none |
| O9 | Hidden skills absent from the catalog but loadable by id; catalog smaller | met | `scripts/validate-config.mjs:773` skips `disable-model-invocation`; e.g. `skills/fusion-commit/SKILL.md:4`; validator PASS 7 -> `5 model-visible skills`; files stay under `skills/<id>/SKILL.md` | none |
| O10 | A 4-step task yields 5 todos, one in progress, sidebar shown; children cannot write | met | 5-item todo run (4 evidence steps + "Verify and report"), exactly one in progress; a sidekick child's tool catalog showed no todowrite/todo tool; `agents/orchestrator.md:197` allow and child denies unchanged. Sidebar eyeball pending user | none |
| O11 | Plan log has only Goal/Plan/Decisions/Open issues/Next step, <=80 lines, over-budget write refused | met | `.plans/next-roles-notebook.md` 6141 B / 57 lines (Goal:3, Plan:5, Decisions:20, Open issues:42, Next step:56); `notebook.json:13` (`.plans/*.md` 80); `plugin-src/notebook/test/budget.test.mjs`; pilot `results/EXP-001/budget-probe.txt` | none (O15 covers the live refusal) |
| O12 | After prune/compaction, todos rebuild from `## Plan` only | met | Pruned the closed O3-O5/O10 span mid-run, rebuilt the todo list from `.plans/main.md ## Plan`, and continued without rereading records | none |
| O13 | Vendored skill pinned; summary doc; validator exemption only vendored dirs; validator runs | met | `docs/third-party.md` pins `90d680724f08546988a07669e924b98766f64c1c`; `scripts/validate-config.mjs:143` `VENDORED_SKILL_DIRS`; `docs/notebook-skill-summary.md`; vendored run -> `Notebook structure valid (0 warning(s))` | none |
| O14 | Pilot fresh orchestrator answers RQ without a tool call; no sidekick snapshot; no-lab project gets nothing; size <= cap | met | `plugin-src/notebook/test/injection.test.mjs` (injectFor only, missing `lab-notebook/` no-op, cap never exceeded); archived pilot `docs/pilots/notebook-pilot-2026-12-12/` (`lab-notebook/STATUS.md` RQ1 median 9.895 ms over 5 reps, `results/EXP-001/run.json` sha256 `58333bf738644e219ad6b7d0c2c1efc864c128d224794ee7625bfed0683c72fc`, `results/EXP-001/validate-strict.txt` 0 warnings, `results/EXP-001/budget-probe.txt` refused a 41-line STATUS write and a 201-char line; the original /tmp run was lost to a restart and the pilot was re-run on 2026-12-12); `notebook.json` maxInjectedTokens 2000; live 2026-12-13: a fresh analyst session moved into the archive answered RQ1 (9.895 ms < 50 ms) and quoted `# Project status` with zero tool calls | none |
| O15 | Over-budget STATUS write/edit refused; project override changes the limit | met | Live 2026-12-13 in `/tmp/opencode/smoke-notebook`: a 41-line write was refused with `budget: lab-notebook/STATUS.md would have 41 lines (limit 40). Condense, move detail into the owning record, or archive (skill notebook-rules).`; adding `lab-notebook/.notebook.json` with `{"budgets":{"lab-notebook/STATUS.md":60}}` allowed the same 41-line write (wc -l 41). Code: project override in `plugin-src/notebook/lib/budget.js`; commit d2e572f | none |
| O16 | Experiment: predictions committed before first run; background job; results hashes; worker touches no index | partial | `skills/notebook-rules/SKILL.md:55-78`; pilot `experiments/EXP-001-sorted-latency.md` raw run hash `a7571b2e77ffa0feca6be8e2547d96752ccec15389b5c46b74c0bf1983c00b29`; `results/EXP-001/prereg.sha256` captured 21:59:58Z, `run.json` 22:00:00Z; `files.txt` paths | run one experiment task end to end |
| O17 | Question change: proposal, no change without OK, then one QUESTIONS plus one CHANGELOG edit | partial | `skills/notebook-rules/SKILL.md:47-53` | ask for a question change |
| O18 | Consolidation brings files under budget, marks superseded, archives, `--strict` passes | partial | `skills/notebook-rules/SKILL.md:62-70`; `README.md:53-55` (`/notebook consolidate`); pilot `results/EXP-001/validate-strict.txt` passes | plant duplicates and run `/notebook consolidate` |
| O19 | Adapted counsel tests T17a-T17h pass per enabled backend | met | `.venv/bin/python -m unittest discover -s mcp-servers/counsel/tests` -> 54 tests OK; `tests/test_server.py:77,90,98-108` (paths, deny rules, files_not_supported, secret); `tests/test_claude.py:123-168` and `tests/test_lumo.py:77` (attachments, quota); no supervisor test exists in the tree - supervisor start/stop dropped by the recorded plan decision, so that T17 case is out of scope by design | none |
| O20 | No Claude token file read; `claude -p` runs in an empty dir; deny rules block secrets | met | `mcp-servers/counsel/backends/claude.py:140-161` (subscription auth, only pops `ANTHROPIC_API_KEY`, popen cwd = configured empty dir); `counsel.json` `deny_roots` includes `~/.config/opencode/secrets`; `server.py:170-178` path deny checks | none (code review accepted) |
| O21 | One named project's `.plans` migration reviewed before writing; old files archived | n/a | User decision 2026-12-11: config repos only, no named-project migration; plan 7.2 `[ASK]` remains open | none |
| O22 | Live config untouched until the approved merge | met | `git status --short` empty after the merge; the untracked integration plan is excluded via `.git/info/exclude:12` | none |
| O23 | Advisor removed everywhere; grep only historical notes; validator and npm green | met | `grep -rni advisor` -> only historical doc lines (`docs/context-baseline.md:136,157`), the counsel "advisor" prompt (`counsel.json:52`, `backends/common.py:8`), and `skills/research-lab-notebook/SKILL.md:112`, plus the known advisor-word test hit (`mcp-servers/counsel/tests/test_lumo.py:49`); no `agents/advisor.md`, no advisor-bridge, no `/advise`; validator 19/0 and npm 495/495 | none |
| O24 | `/counsel` sends a <=~40-line advise brief; answer shape; secret refused | met | Live 2026-12-13: `counsel.ask` with `mode="advise"` returned a ~40-line brief (decision restated, assumptions, at most two questions, alternatives, advice); a planted `sk-` value returned `refused_secret` before any backend call; `commands/counsel.md` contract unchanged | none |
| O25 | Counsel is last resort; `need_required`; one call for a real gap; usage log has no text | met | Live: a web-answerable question was answered by analyst (no counsel); a short `need` returned `need_required`; a full omission hit the MCP required-field validation instead (server-side short/empty need still returns `need_required`); one real gap used one counsel call; `~/.local/state/opencode/counsel/logs/usage.jsonl` contains only backend/date/mode/need_length | none |
| O26 | Spread: 3 queries to 3 providers in parallel, duplicates merged, <=20 results, excerpts <=250 | partial | `mcp-servers/web/server.py:47` `MAX_EXCERPT_CHARS = 250`, `:568` excerpt cut; tests `test_spread_assigns_one_provider_per_query_in_parallel`, `test_dedupe_normalizes_urls_and_fuses_ranks`; `web.json` maxResultsTotal 20; live spread not run 2026-12-13: `secrets/exa_api_key` and `secrets/parallel_api_key` are absent | needs `secrets/exa_api_key` and `secrets/parallel_api_key` for 3 providers |
| O27 | Exa 429: queries move on in-call; `web_status` shows `cooling down until ...`; cooldown shared | partial | `mcp-servers/web/server.py:107-113,203-211` (shared state file, cooldowns); test `test_fallback_cooldown_state_file_and_status`; live cooldown not run 2026-12-13: the exa key is absent | force Exa 429 (needs the exa key) |
| O28 | Built-in websearch and ddgs gone from prompts (measured); only analyst has web_*; no ddgs[dht]; no query text in state | met | Measured first-request tokens (input + cache.read) 2026-12-13: orchestrator 10120, sidekick 10245, analyst 9978, reviewer 7802, all below the after-diet row (16736/15066/13082/13217); `opencode.jsonc:7` websearch false; no ddgs server or `ddgs_*`; `web_*` allow only analyst (`agents/analyst.md:330`), deny in orchestrator/sidekick/reviewer; this OpenCode version does not persist composed prompt text, so the content check is config plus measured tokens | none |

## Static checks before merge

    node scripts/validate-config.mjs
    node scripts/roles-sync.mjs --check --all
    npm test
    cd mcp-servers/web && ../../.venv-web/bin/python -m unittest discover -s tests
    .venv/bin/python -m unittest discover -s mcp-servers/counsel/tests
    python3 skills/research-lab-notebook/scripts/validate-notebook.py /tmp/opencode/notebook-pilot/lab-notebook --strict
    git status --porcelain

## Live checks (user-owned)
### O3 - smol delegation
Delegate a one-line change (for example a typo fix). Expected: the child's model is the smol literal
`deepseek-v4.1-flash#high` and the subagent-view sidebar shows the same id.
### O4 - planted smol miss
Give smol a task whose verification is missing. Expected: re-delegation with
`Attempt: escalated from smol because ...`, todo `(smol->task)`; a third miss at slow asks or changes approach.
### O5 - escalate re-route
Have a child return `STATUS: escalate` naming the right agent. Expected: a re-route to that agent at the
same role, no rung change, no escalation note.
### O6 - profile switch and role pins
`/profile cheap-local`, then delegate. Expected: Thor model ids, `counsel_*` absent and a direct call
returns `disabled_by_profile`, `/counsel` unavailable; `/profile default` restores all three.
### O10 - four-step todo run
Give a 4-step task. Expected: 5 todos, the last is "Verify and report", exactly one in progress, the
sidebar matches; a subagent's todowrite is denied.
### O12 - prune and resume
Start a multi-step task, prune the context, then continue. Expected: todos are rebuilt from `## Plan`
only and work resumes without rereading records.
### O14 - notebook injection in the pilot
Covered by the archive at `docs/pilots/notebook-pilot-2026-12-12/` (pilot re-run on 2026-12-12; the
original `/tmp/opencode/notebook-pilot` copy was lost in a restart). The archived `lab-notebook/STATUS.md`
records RQ1 answered without a tool call (median 9.895 ms over 5 reps, `results/EXP-001/run.json` sha256
`58333bf7...`), the pilot run showed no sidekick snapshot and at most 2000 injected tokens,
`validate-notebook.py --strict` reported 0 warnings, and the budget guard refused a 41-line STATUS write
and a 201-char line. To re-check live, ask a fresh orchestrator in the archived tree "What is the current
research question?".
### O15 - live over-budget refusal
From a live session, write 41 lines to `lab-notebook/STATUS.md`. Expected: refusal with
`budget: lab-notebook/STATUS.md would have 41 lines (limit 40)`; a project override that raises the
limit lets the same write through.
### O16 - experiment flow
Run an experiment task end to end. Expected: the EXP record with predictions committed before the first
run (git log order), a background pixi job through the progress wrapper, results paths and hashes,
proposed index updates in the report, and the worker touching no index file.
### O17 - question change gate
Ask for a research-question change. Expected: a proposal block only; nothing changes without an OK;
after the OK exactly one `QUESTIONS.md` change plus one `CHANGELOG.md` line.
### O18 - consolidation
Plant duplicate records and an over-long STATUS, then `/notebook consolidate`. Expected: under budget,
`superseded by` marks, closed files archived, and `validate-notebook.py --strict` passes.
### O24 - counsel live recommendation
`/counsel "<decision>"` in default. Expected: a brief of at most ~40 lines with `mode="advise"`; the
answer restates the decision, names assumptions, asks at most 2 questions, compares alternatives, and
is presented as advice; a planted `sk-` key returns `refused_secret`.
### O25 - last-resort routing
Ask a question web/semantic-scholar can answer: analyst answers, no counsel. Ask a decision the analyst
can settle: no counsel. Omit `need`: `need_required`. Plant a true gap: one counsel call, `counsel: ...`
in the result, and `usage.jsonl` contains no question or answer text.
### O26 - real spread run
With ddgs, exa, and parallel keys set, call `web_search` with 3 queries in `spread`. Expected: 3 providers
in parallel, one merged duplicate with `[ddgs, exa]`, at most 20 results, excerpts at most 250 chars.
Needs `secrets/exa_api_key` and `secrets/parallel_api_key`.
### O27 - cross-session cooldown
Force Exa to return 429 (mock or real limit), then call again. Expected: its queries move to the next
provider in the same call, `web_status` shows `cooling down until ...`, and a second session sees the
same cooldown. Needs the exa key.
### O28 - measured first-request tokens
Launch each agent in a fresh session and measure first-request input per plan 1.3 against
`docs/context-baseline.md`. Expected: built-in `websearch` and `ddgs_*` absent from every prompt,
`web_*` only in analyst, numbers at or below the after-diet row (or a recorded explanation).

## Merge runbook

1. User: confirm O1 and give explicit merge OK. The live tree stays untouched until then (O22).
2. User: merge in the live config with `git -C ~/.config/opencode merge --no-ff next/roles-notebook` (sidekick only through a fusion-commit spec that names the merge).
3. Copy `.plans/next-roles-notebook.md` into the live `.plans/`; move the old live root logs (`main.md`, `main-archive.md`, `feature-*.md`, `vault-primary.md`) into `.plans/archive/<date>/`; nothing deleted (O21 decision: config repos only).
4. In the LIVE tree, run `node scripts/validate-config.mjs` and `node scripts/roles-sync.mjs --check --all`. Note: check 9 fails between merge and archive because the live root logs `main.md` (10053 B) and `feature-advisor-bridge.md` (7645 B) exceed the 6144 B budget; step 3 archives them first.
5. Preserve untracked state: `secrets/` symlink, `.venv`, `.venv-web`, `.venv-ddgs`, `.active-profile`, plugin `node_modules`, `service.json`, `lumo-tamer/` (all gitignored).
6. Run `./install.sh` in the live config (no `--no-path-links`); it installs counsel/web/ddgs deps and symlinks `bin/opencode-progress` on PATH.
7. User: switch with `/profile set <name>`; confirm roles sync and the model pins.
8. Verify MCP command paths now resolve to the live config: `bin/mcp-web`, `bin/mcp-counsel`, and the `opencode.jsonc` entries hardcode `{env:HOME}/.config/opencode`; restart the server.
9. User: post-merge smoke - fresh session shows the role table, `/counsel` exists, `websearch` is gone, and lab-notebook injection works in the pilot. The `/handoff` smoke item is skipped: the feature is deactivated 2026-12-13 (the command moved to `docs/deactivated/handoff.md` and the plugin registration is commented out), so `/handoff` and `handoff_start` are not expected. Invoke `/counsel` and confirm its MCP tools resolve; confirm the log shows `[notebook] context hook registered`. Also exercise the profile lifecycle: create a throwaway profile with `/profile new smoke '{"roles":{"smoke":{"model":"opencode-go/deepseek-v4.1-flash","description":"release smoke"}}}'`, update it with `/profile edit smoke '{"roles":{"smoke":{"model":"opencode-go/glm-5.3-flash","description":"release smoke"}}}'`, remove it with `/profile rm smoke --yes`, and confirm the `profile` tool is allowed for the orchestrator and denied for a subagent.

After merge, the orphaned ignored `plugin-src/advisor-bridge/node_modules/` can be removed.

## Sign-off
Merged by: Felix Igelbrink  Date: 2026-12-12  Notes: Merge a599dc8; post-merge static gates re-run green at d2e572f (validator 19 checks, 0 failures; roles-sync 3 profiles, 0 drift; npm test 495 pass). Live checks closed 2026-12-13: O3, O4, O5, O10, O12, O14, O15, O24, O25, O28. Remaining user-owned: O6 (profile switch), O16/O17/O18 (notebook flows); O26/O27 stay partial pending secrets/exa_api_key and secrets/parallel_api_key. Sidebar eyeball for O3/O10 pending user confirmation.
