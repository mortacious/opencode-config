# Notebook Task Template

Copy this into a `subagent` delegation to `sidekick` for one approved notebook index update or consolidation. Every section is required: fill it, or write "none" with a reason. Delete the guidance comment lines before sending.

## Objective

<!-- One approved index update or one consolidation: which proposal id or scope, and what the notebook must show afterwards. No research conclusions. -->

_Apply approved notebook <proposal id | consolidation scope>: <what changes, observed how>._

## Files

<!-- Exact notebook paths to edit, one per line, plus the approved proposal id or consolidation scope. No directories, no globs. -->

- Update: `lab-notebook/<path>`
- Read for context: `lab-notebook/<record or results path>`
- Approved proposal id or consolidation scope: `<id or scope>`

## Interfaces

<!-- The exact edits: entries to add, merge, mark superseded, or archive. Include the per-file budget from notebook.json and what must not change. -->

- Edits: `<exact entries or lines to add, merge, replace, or archive>`
- Budget: `<per-file line budget and maxLineLength from notebook.json>`; when a write is refused or would exceed the budget, condense, move detail into the owning record, or archive - never split a file to dodge the budget.
- Must not change: `<schemas, question text, claims, or records outside the approved scope>`

## Constraints

- ASCII only. Bullets, numbers with units, links to the owning record; no progress narration, step logs, or tool output.
- Do not restate schemas or formats from the vendored skill; follow them as written.
- Do not create new records, edit experiment records, or add research conclusions - this task applies one approved index change only.
- Do not touch: `<out-of-scope paths>`.

## Verification

```bash
python3 skills/research-lab-notebook/scripts/validate-notebook.py <project> --strict
```

_Expected: validator exits 0 and reports the notebook valid, with no budget warning._

## Skills to load

- `notebook-rules`

## Role

<!-- REQUIRED: a role from the injected role table. Default: the target agent's mapped role. Use the role whose description fits the work; an image input needs a role whose description covers it. -->

- Role: <role name from the table>
- Model: <literal model id of that role from the table>
- Attempt: <1 | escalated from <role> because <one-line gap>>

## Report contract

<!-- What the executor must return. Summaries without real command output do not count. -->

Condensed report - this is input for an expensive orchestrator; no bulk output.

- **SKILLS**: comma-separated ids of the skills you loaded before starting, or "none"
- **STATUS**: complete | partial | blocked | escalate
- **CHANGES**: one line per notebook file actually modified, from the real diff
- **VERIFIED**: the validator command and its real result, including the budget check
- **GAPS**: anything unfinished, any ambiguity hit, or "none" - max 5

## Stop conditions

<!-- Stop and escalate instead of guessing. -->

- The proposal id or consolidation scope does not match the notebook's current content.
- The edit would exceed a budget and cannot be resolved within the approved scope.
- The change would create a record, edit an experiment record, or add a research conclusion.
- The validator fails for a reason outside the approved edit.
- The work outgrows one index update. Stop and report partial instead of expanding scope silently.
