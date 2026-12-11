# Research lab notebook skill: implementation summary

Source: vendored copy at `skills/research-lab-notebook/` - 128-line `SKILL.md`, 18 files under `references/`, 12 template assets, a 1647-line validator. Facts come from those files; inferences are marked "inferred". No network, paid service, or non-stdlib dependency is required.

## 1. File catalog

Read `SKILL.md` first: it routes each task to one or more of these.

- `SKILL.md` - routing table, before/after-write steps, seven human gates, four execution modes.
- `references/setup.md` - create/adopt the smallest notebook, baseline files, compute config, verify.
- `references/notebook-structure.md` - directory layout, optional-file triggers, version-control boundary.
- `references/project-instructions.md` - AGENTS.md handoff snippet pointing at the notebook and `RUNNER.md`.
- `references/notebook-discipline.md` - one-owner-per-fact table, placement test, shadow-state ban.
- `references/notebook-files.md` - STATUS/QUESTIONS/PRIORITIES/GLOSSARY/BIBLIOGRAPHY/CHANGELOG formats and indexes.
- `references/notebook-graph.md` - node kinds and edge list with write owner and checker; PROV note.
- `references/experiments.md` - statuses, IDs, annexes, estimands, `Informed by`, `Decisions`, template, Resources, processing.
- `references/findings.md` - when a finding exists, template, supersession rule.
- `references/plans.md` - frontmatter, statuses/directories, body sections, reserve, completion report, retraction, index.
- `references/plan-execution.md` - preview vs execute vs walkthrough, modes, 7-step authorized-scope procedure.
- `references/publication.md` - `CLAIMS.md`, `PUBLICATION.md`, manuscript vs packet, Typst arkheion template.
- `references/spend.md` - units-vs-money rule, `usd:` markers, `AUTHORITY.json`, `LEDGER.md`, headroom derivation.
- `references/research-methodology.md` - instrument checks, structural vs contingent limits, magnitude controls, dose ladders.
- `references/review-ledger.md` - `REVIEW-LEDGER.md` register, findings, gates, reviewer-independence relations.
- `references/job-runners.md` - seven required capabilities, `RUNNER.md` contract, billing sources, tagging, processed state.
- `references/runner-adapters.md` - adapter record template and layer maps for Dagu, Pueue, SkyPilot, Slurm, Weft, local.
- `references/processed-job-ledger.md` - `jobs/processed/` JSON ledger, write protocol, crash recovery, SQLite option.
- `references/notebook-schema.json` - schema v7 the validator reads (statuses, patterns, plan/spend/ledger fields).

Templates (copy, replace placeholders, omit optional files until needed):

- `assets/lab-notebook/STATUS.md` - snapshot block plus navigation links.
- `assets/lab-notebook/QUESTIONS.md` - `RQ1` question block stub.
- `assets/lab-notebook/PRIORITIES.md` - focus, queue, testable-predictions table.
- `assets/lab-notebook/CHANGELOG.md` - newest-first instructions, no entries.
- `assets/lab-notebook/CLAIMS.md` - empty six-column claim table.
- `assets/lab-notebook/GLOSSARY.md` - category and term stubs.
- `assets/lab-notebook/BIBLIOGRAPHY.md` - annotated-citation stub.
- `assets/lab-notebook/experiments/README.md` - status-grouped experiment index stub.
- `assets/lab-notebook/findings/README.md` - one-paragraph findings stub.
- `assets/lab-notebook/references/README.md` - documents the replaceable PDF cache.
- `assets/lab-notebook/RUNNER.md` - adapter template: layers, seven capabilities, identity, verification.
- `assets/lab-notebook/.gitignore` - ignores `references/**/*.pdf` only.
- `scripts/validate-notebook.py` - structural validator (stdlib only).
- `agents/openai.yaml` - display name and default prompt for the OpenAI skill surface; unused here.

## 2. Record schemas

Experiment: file `experiments/EXP-NNN-topic.md`, first heading `# EXP-NNN: title`; ID matches `^[A-Z][A-Z0-9]*-[A-Z0-9]+[a-z]?$` (schema; prose omits the optional revision letter), unique, recoverable from filename and heading. Status line `**Status**: token (qualifier)` with the colon outside bold; nine statuses `proposed, planned, queued, running, in-progress, pilot-complete, blocked, completed, abandoned`; aliases `complete/done -> completed`, `cancelled/canceled -> abandoned` warn; `closed` is an error. Sections: `Hypothesis, Method, Estimands, Informed by, Preregistered predictions (a priori), Decision rule (a priori), Decisions, Runs, Results, Conclusion, Follow-ups, Artifacts, Findings`; `Resources` optional. An annex is `EXP-NNN-topic.annex.md`, no status, no index entry.

Estimand: `### E# name` heading, first following line `**Registration**: registered|found|gate` plus one clause; numbering stable once cited; claims cite `EXP-NNN:E#`, not the whole record.

Finding: `findings/YYYY-MM-DD-slug.md`; fields `**Date**`, `**Status**` (supported, provisional, blocked, refuted), `**Research questions**`, `**Experiments**`; durable, superseded by a new finding rather than edited.

Question (`QUESTIONS.md`): `RQ#`, statuses `open, in-progress, answered, blocked, retired`, one-line `Answer` only when answered, `Evidence` links.

Plan: `plans/YYYY-MM-DD-lowercase-topic.md`; required frontmatter `status, summary, next_action, created, updated`; optional `owner, reviewer, current_phase, gate, revisit_when, promote_when, superseded_by, abandoned_because`; statuses `draft, active, blocked, gated, backlog, superseded, completed, abandoned` (aliases `complete -> completed`, `proposed -> draft`); active plans sit in `plans/`, others in the status-named subdirectory; required sections `Objective, Existing evidence, Phases, Risks and controls, Terminal conditions`; terminal plans add `## Evidence` plus a completion report, or `## Disposition` + `## Evidence`; `## Decisions` entries are dated `- **YYYY-MM-DD**`, newest last; `## Confirmation reserve` requires both `Held back` and `Decision rule`.

Claim (`CLAIMS.md` row): `C#`; columns `ID, Role, Claim, Status, Evidence, Paper`; roles `major, candidate major, supporting`; statuses supported, provisional, blocked, refuted, retired (aliases live -> supported, withdrawn -> retired); evidence must cite an experiment (a finding may accompany it), estimand citations preferred; `Paper` required; promotion needs human review.

Other records: review ledger `R###` reviews, `F###` findings, `G#` gates with `silent|loud` severity and four reviewer relations; spend `AUTHORITY.json` keyed by plan stem (required `shared_ceiling_usd, authorized_by, recorded_utc`) and `LEDGER.md` (ten columns, two open and five terminal outcomes, `/provisional` suffix, `-` for no plan); processed-job JSON requires `schema_version, backend, job_id, experiment_id, terminal_status, processed_at, evidence, notebook_revision`.

## 3. Ownership and write rules

Each fact has one owner: `STATUS.md` current orientation, `QUESTIONS.md` questions, `PRIORITIES.md` next work, an experiment record its design/runs/results/interpretation, `findings/` multi-source synthesis, `CHANGELOG.md` research events, `plans/` bounded objectives, `CLAIMS.md` claim roles, `PUBLICATION.md` readiness and venues, `plans/spend/` all money. Other files use pointers.

Every graph edge is written once, by the file whose author creates the fact; reverse edges are computed by search or index, never stored. Append-only: `Decisions` entries, changelog, spend ledger rows (one in-place completion per attempt), review register, processed-job records. Rewritten freely: plan and experiment bodies, status pages, indexes, and `plans/README.md` (regenerated by `--write-plan-index`). Corrections annotate beside the original, sweep the old value and experiment ID in the same session, and never retrofit preregistration.

## 4. Human gates

Seven decision gates, not notifications: plan before execution; experiment design before preregistration; preregistration before outcome inspection; analysis/interpretation before synthesis or publication; plan after each executed phase; gated follow-up before submission; claim promotion. An agent prepares materials but cannot record its own output as approval. Modes (narrated default, stepped, unattended, handoff) change reporting only; preview and walkthrough are read-only and change no state. Without authorization: no job, spend, publish, external write, or unattended loop.

## 5. Validator

`python3 <skill>/scripts/validate-notebook.py <project-or-notebook> [--strict] [--format text|json] [--write-plan-index] [--self-test]`. A project path with a `lab-notebook/` child validates the child. The script loads `../references/notebook-schema.json` relative to itself, so the pair must stay together. Dependencies: Python 3 stdlib only (`argparse, datetime, json, re, tempfile, urllib.parse, dataclasses, pathlib`); any plain `python3` works, no install. Exit 0 valid, 1 errors (or warnings under `--strict`). Checks: required files; experiment filename/heading/ID agreement and duplicates, statuses and aliases, annex parent, links, estimand registration, dated decisions; finding filename/date/status/links; claims columns, roles, statuses, experiment evidence, estimand resolution (found/gate warn), paper; plan frontmatter, status-directory agreement, sections, terminal sections, completion report heading, links, decisions; spend authority/ledger shape and money-in-records `usd:` markers; review register columns; processed-ledger JSON.

## 6. Runner and ledger

`RUNNER.md` is the project's runner contract: submit, status, logs, artifacts, cancel, processed check, processed mark, each run naming project, revision, environment, output path, and experiment ID. Every job carries the experiment tag. `completed` (backend finished) differs from `processed` (evidence durable): mark processed last, after validation and the durable notebook write; prefer a native marker, else the `jobs/processed/<backend>/<job>.json` ledger with an atomic temp-then-rename write, `notebook_revision` naming the evidence revision (crash recovery re-uses it rather than duplicating evidence). Failed jobs may be processed once their failure mode and partial artifacts are recorded; retries get new IDs; reprocessing uses `notes` or a versioned schema, never overwrite. Raw outputs stay immutable; experiments record provenance, location, content hash, and retrieval time, and ledger records may carry `artifacts[].sha256`.

## 7. Conflicts with this setup

1. Human gates vs subagents: the skill assumes the writing session can pause for the user; `sidekick`/`analyst` cannot ask. Overlay: gates become orchestrator turn boundaries; a subagent stops and returns "awaiting gate", never self-approves.
2. Two plan systems: notebook `plans/` (frontmatter, 8 statuses, directories) vs the compact `.plans/<branch>.md` log (80 lines/6 KB, live sections rewritten, never tracked). Overlay must state they are different artifacts, not rename either.
3. Python: upstream says bare `python3`; this repo is pixi-only. Overlay must run the stdlib script as a `pixi run` task (a pixi python suffices; no pip/venv).
4. Git: the skill's durable step is a commit by the writing session; here only `sidekick` commits, under an orchestrator `fusion-commit` spec, and only the orchestrator makes worktrees. Overlay: validation and the notebook write land in the diff; commit is a separate task, and an uncommitted write is not "processed".
5. Missing vendored assets: references cite `assets/lab-notebook/papers/paper.typ`, `PUBLICATION.md`, `REVIEW-LEDGER.md`, and plan templates that are not present, plus a `download-research-references` skill. Overlay must ship its own templates or drop those sections; `notebook.json` (budgets, `injectFor`) is ours and has no upstream counterpart.
6. Counsel MCP: optional review relations ("different model") would use counsel once phase 06 exists; nothing in the skill requires it. The skill needs no network or paid service.
