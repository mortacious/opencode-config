---
name: fusion-plan-log
description: Use when creating or updating a branch plan log (.plans/<branch>.md) after completing a plan step - keeps the file to a compact Goal/Plan/Decisions/Open issues/Next step shape instead of a changelog. Do not use for one-off changes with no plan, or for recording detail that belongs in a commit message or a review finding.
disable-model-invocation: true
---

# Fusion Plan Log

## Overview

The plan log is a control record, not a changelog. It exists so any agent - or the same agent after compaction - knows where the work stands in seconds. Conversation memory does not survive compaction; the log does. A compact log carries the plan and the decisions later steps depend on, nothing else.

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

Five sections, no others. A section with nothing to say keeps its heading and holds no entries, or the line `none`. The ticked boxes in `## Plan` are the progress record.

### What each section holds

- **`Goal`** - one to three lines stating the outcome the branch must reach. Rewritten only if the goal itself changes.
- **`## Plan`** - the ordered steps as checkbox lines. `- [x]` is closed, `- [ ]` is open. The parenthesized `<role>` names the specialist that executes the step (`sidekick`, `analyst`, `reviewer`).
- **`## Decisions`** - append-only, one line per entry, and only when a later step depends on the decision. A decision no later step needs stays out.
- **`## Open issues`** - one line per unresolved question, blocker, or known gap. Delete a line when it resolves; the section never accumulates history.
- **`## Next step`** - exactly one line naming the next action.

## Step Close and Batching

- Closing a step is a tick: change `- [ ]` to `- [x]` on that step's line. It is not an entry, a timestamp, or an outcome sentence.
- Add a `## Decisions` line only when a later step depends on it; a close with no such decision is the tick alone.
- Batch updates: the executor of the NEXT step ticks the previous step's box and adds an optional decision line; the primary rewrites the live sections only when restructuring.
- The todo list is the live progress view; the plan log holds the plan and the decisions, not progress narration. Plan boxes mirror the todo list at step boundaries.
- Append only to `## Decisions`; never rewrite an existing entry.

## Prohibited

- Code blocks of any kind.
- Pasted command output, verification transcripts, or logs.
- Narratives or multi-paragraph status reports.
- Quoted spec text, diff text, or review findings.
- Research results, experiment numbers, or measured data. When `lab-notebook/` exists, link the notebook id (for example `EXP-012`) instead.
- Non-ASCII characters - plain ASCII only, with ` - ` instead of em-dashes.

Reference the file path (`path:line`), the commit hash, the review finding id, or the notebook id instead of reproducing content.

## Size Gate

`scripts/validate-config.mjs` fails any `.plans/*.md` over 80 lines or 6144 bytes, whichever comes first. A log that approaches either ceiling is carrying reproduced detail - cut it back to ticks, decisions, and references, or archive the closed log out of `.plans/`.

## Common Mistakes

- **Writing a changelog.** A per-step outcome sentence with a date and a verification result is history; the ticked box plus `## Next step` is the whole record.
- **Adding a history section.** The five sections are the whole file. The boxes carry progress and `## Decisions` carries the durable choices; anything else belongs in the archive or the commit.
- **Recording a decision no later step needs.** Decisions exist so later steps do not re-litigate; anything else belongs in the commit message or the review.
- **Pasting verification output or research numbers.** Both belong in the command's own log, the commit, or the notebook - never in the plan log.
- **Quoting the spec or the diff.** The log records where the work stands; the spec and diff already record what was asked and what changed.
- **Rewriting Decisions.** It is append-only; rewriting it destroys the audit trail compaction relies on.
- **Leaving `## Next step` stale.** A tick that does not update `## Next step` leaves it pointing at finished work.
- **Growing past the size gate.** Every reproduced detail pushes the file toward the limit that will fail validation.
