# Research notebook skill summary

Upstream commit `90d680724f08546988a07669e924b98766f64c1c`; vendored copy under `skills/research-lab-notebook/` (provenance: `docs/third-party.md`).

## File catalog

- `SKILL.md` - task router; before/after-write steps, seven human gates, four execution modes, validator invocation.
- `references/setup.md` - create or adopt the smallest notebook, baseline files, compute config, verification checklist.
- `references/notebook-structure.md` - directory layout, optional-file triggers, version-control boundary.
- `references/project-instructions.md` - short agent-facing handoff pointing at the notebook and `RUNNER.md`.
- `references/notebook-discipline.md` - one-owner-per-fact table, placement test, shadow-state ban.
- `references/notebook-files.md` - STATUS, QUESTIONS, PRIORITIES, GLOSSARY, BIBLIOGRAPHY, CHANGELOG formats and indexes.
- `references/notebook-graph.md` - node kinds, edge list, why "informed by" cannot be derived, claim-to-estimand edge.
- `references/experiments.md` - IDs, statuses, duplicate handling, annexes, estimands, Informed by, Decisions, template, Resources, processing.
- `references/findings.md` - when a finding exists, template, supersession instead of silent revision.
- `references/plans.md` - frontmatter, statuses and directories, body, resources, confirmation reserve, decisions, completion report, retraction, index.
- `references/plan-execution.md` - invoke, preview, four execution modes, authorized-scope procedure, results walkthrough (replay).
- `references/publication.md` - CLAIMS.md, PUBLICATION.md, manuscript versus submission packet, Arkheion Typst template.
- `references/spend.md` - units in records, money only in `plans/spend/`, `usd:` markers, AUTHORITY.json, LEDGER.md, headroom.
- `references/research-methodology.md` - instrument checks, durable versus contingent limits, magnitude and dose, planned versus exploratory, nulls, reversals.
- `references/review-ledger.md` - optional REVIEW-LEDGER.md register, open findings, gates, reviewer independence relations.
- `references/job-runners.md` - RUNNER.md contract, seven capabilities, usage and billing sources, tagging, processed state, failure behavior.
- `references/runner-adapters.md` - adapter record and layer maps for Dagu, Pueue, SkyPilot, Slurm, Weft, and local processes.
- `references/processed-job-ledger.md` - `jobs/processed/` JSON records, write protocol, crash recovery, SQLite alternative.
- `references/notebook-schema.json` - schema v7 read by the validator: statuses, patterns, plan, spend, review, ledger fields.
- `assets/lab-notebook/STATUS.md` - snapshot block plus navigation links.
- `assets/lab-notebook/QUESTIONS.md` - RQ1 question stub with status and evidence.
- `assets/lab-notebook/PRIORITIES.md` - current focus, queue, testable-predictions table.
- `assets/lab-notebook/CHANGELOG.md` - newest-first logging instructions, no entries.
- `assets/lab-notebook/CLAIMS.md` - empty six-column claim table.
- `assets/lab-notebook/GLOSSARY.md` - category and term stubs.
- `assets/lab-notebook/BIBLIOGRAPHY.md` - annotated-citation stub.
- `assets/lab-notebook/experiments/README.md` - status-grouped experiment index stub.
- `assets/lab-notebook/findings/README.md` - dated-synthesis stub.
- `assets/lab-notebook/references/README.md` - PDF cache policy and reference inventory note.
- `assets/lab-notebook/RUNNER.md` - runner contract template: layers, seven capabilities, identity, verification.
- `assets/lab-notebook/.gitignore` - ignores `references/**/*.pdf` only.
- `scripts/validate-notebook.py` - stdlib structural validator (1647 lines).
- `agents/openai.yaml` - OpenAI skill-surface display metadata; unused by OpenCode.

Referenced but not vendored: `assets/lab-notebook/papers/paper.typ`, a PUBLICATION.md template, and a REVIEW-LEDGER.md template appear in `setup.md`, `publication.md`, and `notebook-structure.md`, but only `paper.typ` has a named asset path; the other two are layouts described in prose.

## Record schemas

- Experiment: `experiments/EXP-NNN-topic.md`; first heading `# EXP-NNN: title`; ID matches `^[A-Z][A-Z0-9]*-[A-Z0-9]+[a-z]?$`, is unique, and agrees between filename and heading. The template header is `**Created**`, `**Status**`, `**Research questions**`; status is written `**Status**: token (qualifier)` with the colon outside the bold.
- Experiment statuses: `proposed`, `planned`, `queued`, `running`, `in-progress`, `pilot-complete`, `blocked`, `completed`, `abandoned`. Legacy `complete` and `done` map to `completed`, `cancelled` and `canceled` to `abandoned` (warnings); `closed` is rejected. Path: `proposed -> planned -> queued -> running -> pilot-complete -> completed`, with `abandoned` available from any state.
- Experiment sections: designed statuses require `Hypothesis`, `Method`, `Preregistered predictions (a priori)`, `Decision rule (a priori)`; `queued`, `running`, `pilot-complete`, and `completed` also require `Runs`; `completed` requires `Results`, `Outcomes against preregistered predictions`, `Conclusion`, `Artifacts`. An `## Informed by` section links what was seen at design time; `## Decisions` entries are dated `- **YYYY-MM-DD**`, newest last, and are never edited.
- Annex: `EXP-NNN-topic.annex.md` keeps the parent ID, declares no status, gets no index entry, and must resolve to an existing experiment.
- Estimand: heading matches `^#{2,4}\s+E\d+\b`; the first following `**Registration**:` line is required and must be `registered`, `found`, or `gate` plus one clause. Claims cite `EXP-NNN:E#`, not the whole record; a `found` or `gate` citation draws a validator warning.
- Finding: `findings/YYYY-MM-DD-lowercase-topic.md`; `**Date**` must equal the filename date; `**Status**` is one of `supported`, `provisional`, `blocked`, `refuted`; template fields are `**Research questions**` and `**Experiments**`.
- Finding body: `Claim`, `Evidence`, `Synthesis`, `Scope and threats to validity`, `Consequences`, `Sources` headings are required, as are at least two experiment references and a listing in `findings/README.md`. Findings are immutable: supersede with a new dated finding or add a correction pointer.
- Plan: `plans/YYYY-MM-DD-lowercase-topic.md`; active plans sit at `plans/`, other statuses in the matching subdirectory. Required YAML frontmatter: `status`, `summary`, `next_action`, `created`, `updated`; optional: `owner`, `reviewer`, `current_phase`, `gate`, `revisit_when`, `promote_when`, `superseded_by`, `abandoned_because`.
- Plan statuses: `draft`, `active`, `blocked`, `gated`, `backlog`, `superseded`, `completed`, `abandoned`; aliases `complete -> completed` and `proposed -> draft` warn. `gated` requires `gate` plus one of `revisit_when` or `promote_when`; `backlog` requires one of those two; `superseded` requires `superseded_by`; `abandoned` requires `abandoned_because`. Terminal plans must have an empty, `none`, `null`, or `~` `next_action`; nonterminal plans need one.
- Plan body: `Objective`, `Existing evidence`, `Phases`, `Risks and controls`, `Terminal conditions` are required; terminal plans add `Evidence`, plus `Disposition` unless completed; a completed plan needs a recognized completion-report heading (`Completion report` or a listed legacy name). `## Confirmation reserve` requires both `Held back` and `Decision rule`. `## Decisions` follows the dated, newest-last, never-edit rule.
- Claim: `CLAIMS.md` table columns `ID`, `Role`, `Claim`, `Status`, `Evidence`, `Paper`; ID `C#`; roles `major`, `candidate major`, `supporting`; statuses `supported`, `provisional`, `blocked`, `refuted`, `retired` with aliases `live -> supported`, `withdrawn -> retired`.
- Claim links: `Paper` is required and non-empty; `Evidence` must resolve to at least one `experiments/*.md` record; a finding may accompany it but cannot replace the experiment; paper paths are not evidence sources. Promotion or scope broadening requires human review.
- Question: `QUESTIONS.md` entry `## RQ#. title` with `**Question**`, `**Status**` (`open`, `in-progress`, `answered`, `blocked`, `retired`), a one-line `**Answer**` only when answered, and `**Evidence**` links. Question IDs are exempt from wikilink resolution because they live inside one file.

## Ownership and write rules

- One fact, one owner: `STATUS.md` current orientation; `QUESTIONS.md` questions; `PRIORITIES.md` next work; an experiment record its own design, runs, results, and interpretation; `findings/` multi-source synthesis; `CHANGELOG.md` research events; `plans/` bounded objectives; `CLAIMS.md` claim roles; `PUBLICATION.md` readiness and venues; `plans/spend/` every currency amount.
- Everything else reports by pointer. An index or status page links the owning record instead of copying its conclusion; no second table of running jobs or session state when the runner, version control, or an existing file already answers the question.
- Append-only: `Decisions` entries, `CHANGELOG.md`, spend-ledger rows, review-register rows, processed-job records, and dated finding files. Rewritten freely: plan and experiment bodies, status pages, indexes, and `plans/README.md` (regenerated by `--write-plan-index`).
- Corrections annotate beside the original value, never rewrite it; the same session searches for the superseded value and the experiment ID and adds pointers, supersessions, or retraction notices to whatever relied on it. Preregistration, predictions, decision rules, and raw outputs are never retrofitted.
- A local run has no processed flag and its output may be the only copy, so record its numbers before anything can overwrite them. Version control holds edit history; `CHANGELOG.md` holds research history.

## Human gates

1. Plan review before any phase executes.
2. Experiment design review before preregistration.
3. Preregistration review before outcome inspection.
4. Analysis and interpretation review before synthesis or publication use.
5. Plan review after each executed phase, especially before crossing a gate.
6. Explicit approval of a gated follow-up before submitting more work.
7. Claim-promotion review before strengthening a claim's status or scope.

An agent may prepare review materials but must not record its own output as human approval; the decision and resulting scope go into the owning plan, experiment, or claim. Execution modes (narrated default, stepped, unattended, handoff) change reporting cadence only and never waive these gates. Preview and results walkthrough are read-only, launch nothing, change no state, and disclose missing evidence instead of regenerating it. Without authorization: no real job, spend, publication, external write, or unattended execution loop.

## Validator

- CLI: `python3 <skill-directory>/scripts/validate-notebook.py <project-or-notebook> [--strict] [--format text|json] [--write-plan-index] [--self-test]`. A project path with a `lab-notebook/` child validates the child.
- Dependencies: Python 3 standard library only (`argparse`, `datetime`, `json`, `re`, `tempfile`, `urllib.parse`, `dataclasses`, `pathlib`); no install, network, or paid service. The script reads `../references/notebook-schema.json` relative to itself, so the script and schema must stay together.
- `--strict` treats warnings as failures; exit status is 1 on any error, or on any warning under strict, and 0 otherwise. `--format json` emits schema version, notebook path, validity, counts, and per-issue level/path/message. `--self-test` builds a temporary notebook and checks detection of an invalid status, an unregistered estimand, a short spend row, an authority entry naming no plan, and currency in a record.
- Checks: required files; experiment filename/heading/ID agreement, duplicate IDs, annex parent, status vocabulary and aliases, estimand registration, `Informed by` links, dated decisions, sections by status, index membership; finding filename/date/status, at least two experiment references, sections, index membership.
- Further checks: claim columns, IDs, roles, statuses, paper key, experiment evidence, estimand resolution, and no paper-as-evidence; plan filename, frontmatter, status-directory agreement, dates, summary, `next_action`, status-specific fields, sections, terminal sections, completion report, reserve markers, links, duplicate basenames.
- Further checks: spend authority schema/fields and plan names, ledger columns, row IDs, plan references, outcomes, amounts; currency outside `usd:` markers in experiment records (markers must be well formed, labeled, and closed); review register columns, IDs, relations; processed-job JSON fields, key uniqueness, backend directory, filename encoding, timestamp, and evidence paths that stay inside the notebook.
- Run with plain Python from any directory: `python3 skills/research-lab-notebook/scripts/validate-notebook.py /path/to/project`. This repository's pixi-only rule applies to how that command is launched here, not to the script's dependencies.

## Runner and ledger

- `RUNNER.md` is the project-specific contract: backend and experiment tag, layers (provisioning, queue, workflow, artifact storage, processed state), and procedures for submit, status, logs, artifacts, cancel, processed check, and processed mark. Submit returns a stable job ID; logs and artifacts are read-only; cancellation is targeted and authorized.
- Every job carries the experiment ID as the primary join key and the project ID when a runner spans projects; optional context includes host, accelerator, image, start/end time, exit code, runtime, cost, parent job, retry, and artifact hashes.
- `completed` means the backend finished; `processed` means outputs were checked and incorporated into durable evidence. Write the processed mark last, after artifact validation, notebook update, validator pass, and the durable write. Prefer a native, durable, queryable, namespaced marker; otherwise use the processed-job ledger.
- Ledger path `jobs/processed/<normalized-backend>/<encoded-job-id>.json`; one record per job; required fields `schema_version`, `backend`, `job_id`, `experiment_id`, `terminal_status`, `processed_at`, `evidence`, `notebook_revision`. Recommended `artifacts[]` entries carry `uri` and `sha256`.
- Write protocol: check for an existing record, retrieve and verify outputs, update the experiment and indexes, validate, make the notebook update durable, write a temporary file in the same directory, atomically rename it, then commit the record. `notebook_revision` names the revision that made the evidence durable, not the later ledger commit.
- Crash recovery between the two writes: confirm the record is absent, inspect the candidate revision for this job and outputs, do not add evidence twice, write the record with that revision, validate and commit. An existing record is an idempotency signal to verify, not overwrite.
- Failed jobs may be marked processed after their failure mode and useful partial artifacts are recorded; retries get new job IDs and link the original. Reprocessing edits linked evidence and adds a `reprocessed` note, or uses a versioned schema; never overwrite. Use SQLite instead of files only for many writers, transactional queries, or millions of jobs, keeping the same `(backend, job_id)` key and write ordering.
- Preserve raw outputs immutably. Experiment records keep provenance, location, content hash, retrieval date, and per-attempt resource evidence in units (compute, elapsed time, calls/tokens, retained bytes); money lives in `plans/spend/LEDGER.md`, keyed by the same attempt identity, with ceilings in `AUTHORITY.json`.

## Conflicts with this setup

1. Fusion agents: the skill assumes the writing session can pause for the user and record approval; in this setup only the orchestrator talks to the user, subagents cannot ask, and the orchestrator owns ambiguity calls and final review. Inferred overlay: each gate becomes an orchestrator turn boundary; sidekick prepares the review packet and returns "awaiting gate", never self-approves, and the orchestrator dispatches the next bounded step.
2. Compact `.plans/` log: the notebook plan (`plans/YYYY-MM-DD-topic.md` with YAML frontmatter, eight statuses, status directories, and validator checks) and the Fusion branch log (`.plans/<branch>.md`, at most 80 lines and 6 KB, live sections rewritten, `Decisions` append-only, never tracked) are different artifacts with conflicting lifecycles. Inferred overlay: keep both, never rename or merge them, and validate only notebook plans under `lab-notebook/plans/`; the branch log links the notebook plan path instead of restating it.
3. Counsel MCP: nothing in the skill requires an MCP server, network, or paid service, so the dependency is none. The only adjacent concept is the optional review-ledger relation "different model", which counsel could supply once it exists; counselor output is review evidence, not human approval, and the skill's gates still apply.
4. pixi-only Python: upstream runs the stdlib validator with bare `python3`, while this repository forbids pip, conda, venv, and uv and routes project commands through `pixi run`. Inferred overlay: expose the validator as a pixi task that invokes the script with the pixi-managed interpreter; there is no package to install and no upstream change needed.
5. Git: the skill treats a commit in the notebook's version-control boundary as the durable step and marks a job processed only after it; here only sidekick commits, only under an orchestrator `fusion-commit` spec, and only the orchestrator creates worktrees. Inferred overlay: an execution task writes and validates the notebook, the commit is a separate delegated task, and an uncommitted notebook update is not durable and cannot justify a processed mark. `.plans/` stays untracked either way.
6. Vendored-copy gap: `setup.md` and `publication.md` tell a project to copy `assets/lab-notebook/papers/paper.typ`, but no `papers/` asset is vendored, and no PUBLICATION.md or REVIEW-LEDGER.md template exists. Inferred overlay: author those templates in this repository or drop the copy instructions from the adapted workflow; do not edit the vendored files.
