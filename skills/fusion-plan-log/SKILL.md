---
name: fusion-plan-log
description: Use when creating or updating a branch plan log (.plans/<branch>.md) after completing a plan step - keeps the file to a compact Goal/Plan/Decisions/Open issues/Next step shape instead of a changelog. Do not use for one-off changes with no plan, or for recording detail that belongs in a commit message or a review finding.
disable-model-invocation: true
---

# Fusion Plan Log

## Overview

The plan log is a control record, not a changelog. It exists so any agent - or the same agent after compaction - knows where the work stands in seconds. Conversation memory does not survive compaction; the log does.

## When to Use

- Creating `.plans/<branch>.md` at the start of a multi-step task.
- Ticking a plan step closed.
- Recording a decision that a later step depends on.
- Resuming after compaction and needing the current state.

Do not use a plan log for a one-off change, and do not use it as a place to reproduce specs, diffs, research results, or command output - reference those by path, commit hash, or notebook id instead.

## Core Pattern

### The file shape (required)

```markdown
# <branch>
Goal: <1-3 lines>

## Plan
- [x] 01 <title> (<role>)
- [ ] 02 <title> (<role>)

## Decisions
- <what> - <why>; rejected: <alternative>

## Open issues
- <one line each>

## Next step
<one line>
```

Five sections, no others. A section with nothing to say keeps its heading and holds no entries, or the line `none`. The ticked boxes in `## Plan` are the progress record; there is no separate per-step history section.

### What each section holds

- **`Goal`** - one to three lines stating the outcome the branch must reach. Rewritten only if the goal itself changes.
- **`## Plan`** - the ordered steps as checkbox lines. `- [x]` is closed, `- [ ]` is open. The parenthesized `<role>` names the specialist that executes the step (`sidekick`, `analyst`, `reviewer`). A reader learns current state from the ticks; the log holds the plan and the decisions, not progress narration.
- **`## Decisions`** - append-only, one line per entry, only when a later step depends on the decision. A decision no later step needs is noise and stays out.
- **`## Open issues`** - one line per unresolved question, blocker, or known gap. Delete a line when it resolves; the section never accumulates history.
- **`## Next step`** - exactly one line naming the next action.

### State transitions

- **Closing a step** is a tick: change `- [ ]` to `- [x]` on that step's line. It is not an entry, a timestamp, or an outcome sentence.
- **The executor of the NEXT step** ticks the previous step's box, and may add one Decisions line when that decision is made while executing.
- **The primary** rewrites the live sections (`Goal`, `Open issues`, `Next step`) and adds plan steps only when restructuring; it is the only party that restructures the file.
- **The todo list (step 04) is the live progress view**; the plan log holds the plan and the decisions, not progress narration.

### Prohibited in the log

- Code blocks of any kind.
- Pasted command output, verification transcripts, or logs.
- Narratives or multi-paragraph status reports.
- Quoted spec text, diff text, or review findings.
- Research results, experiment numbers, or measured data - when `lab-notebook/` exists they live there and the log links the id (`EXP-012`); otherwise leave them out.
- Non-ASCII characters - plain ASCII only, with ` - ` instead of em-dashes.

Reference the file path (`path:line`), the commit hash, the review finding id, or the notebook id instead of reproducing content.

### Size gate

`scripts/validate-config.mjs` fails any `.plans/*.md` over 80 lines or 6144 bytes, whichever comes first. A log that approaches either ceiling is carrying reproduced detail - cut it back to ticks, decisions, and references, or archive the closed log out of `.plans/`.

## Common Mistakes

- **Keeping a per-step changelog.** Closed steps live as ticks in `## Plan`; a separate history section duplicates them and pushes the file toward the limit.
- **Recording a decision no later step needs.** Decisions exist so later steps do not re-litigate; anything else belongs in the commit message or the review.
- **Pasting verification output or research numbers.** Both belong in the command's own log, the commit, or the notebook - never in the plan log.
- **Quoting the spec or the diff.** The log records where the work stands; the spec and diff already record what was asked and what changed.
- **Rewriting Decisions.** It is append-only; rewriting it destroys the audit trail compaction relies on.
- **Leaving `## Next step` stale.** A tick that does not update `## Next step` leaves it pointing at finished work.
- **Growing past the size gate.** Every reproduced detail pushes the file toward the limit that will fail validation.
