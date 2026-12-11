---
name: notebook-rules
description: Use with research-lab-notebook in this Fusion setup: who writes what, the write threshold, budgets, consolidation, and research-question changes.
disable-model-invocation: true
---

# Notebook Rules

Local overlay for the vendored `research-lab-notebook` skill. The vendored skill defines the schemas; this file defines who writes, when, and under which Fusion gates. Read `docs/notebook-skill-summary.md` for the file catalog and schemas.

## Who writes

- The orchestrator decides every notebook change and runs the human gates. It never writes files.
- `sidekick` writes the notebook from an explicit spec: the target files, the exact change, the validation command.
- `analyst` and `reviewer` read the notebook and return proposals; they never write it.
- An experiment's own record (`experiments/EXP-<id>.md`) is written by the sidekick that runs it.
- Index files (`STATUS.md`, `QUESTIONS.md`, `PRIORITIES.md`, `CHANGELOG.md`, `findings/`, `CLAIMS.md`, `plans/`) change only through a delegation whose spec says "notebook index update", after the user gate when the upstream skill requires one.

## Write threshold

Record: results, decisions with the rejected option, failures that change direction, consolidations, publication milestones.
Never record: progress narration, step logs, tool output, or a restatement of the plan.
Test before writing: "Would a fresh session decide differently, or repeat work, without this?" If no, do not write.

## Style

- The change, not a story.
- Bullets; numbers with units.
- Link to the owning record or the raw output; do not restate it.
- Raw tables stay in result files; the notebook holds the interpretation.

## Budgets

`notebook.json` sets per-file line budgets, `maxLineLength`, and changelog rotation. The `notebook` plugin refuses a write that would exceed a budget.
When it refuses: condense, move detail into the owning record, or archive. Never split a file just to dodge the budget.

## Research question changes

1. The orchestrator shows a proposal block to the user: the old question, the new question, and the evidence ids that motivate the change.
2. The user says OK.
3. A delegated write updates `QUESTIONS.md` plus one `CHANGELOG.md` line.

History stays in git; the file has no history section.

## Preregistration

Write the design, predictions, and decision rule first, then COMMIT that one file through a narrow `fusion-commit` spec, then run. Git order proves the predictions predate the results. Never retrofit a preregistration.

## Consolidation

Trigger: end of a plan phase, the same file hit its budget twice, or `/notebook consolidate`.

1. Merge duplicate findings.
2. Mark replaced records `superseded by <id>`; never delete them.
3. Move closed questions and old changelog entries to `lab-notebook/archive/`.
4. Cut `STATUS.md` down to pointers.
5. Run the vendored validator with `--strict`.
6. Commit the consolidation.

## Runner

- Local pixi tasks, started as background shell jobs; long jobs through `opencode-progress run`.
- Job identity: the command plus `git rev-parse HEAD` plus the progress job id.
- Raw outputs follow the project convention, otherwise `results/<EXP-id>/`.
- Record output paths and hashes in the experiment record; mark a job processed only after the notebook write is durable.

## Sources

- Literature follows `fusion-research-methodology`.
- A counsel answer enters the notebook only when it informs a decision, as a source entry with date and backend.
