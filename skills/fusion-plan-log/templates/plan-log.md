# Plan Log Template

Copy this shape into `.plans/<branch>.md` when a multi-step plan starts, then keep it current by editing in place. Fill every slot; delete the guidance lines. The whole file stays under 80 lines and 6 KB.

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

## Slot notes

- `<branch>` - the branch this log tracks, matching the file name.
- `Goal` - the outcome the branch must reach, in one to three lines.
- `## Plan` - ordered steps as checkboxes; `<role>` is the specialist that runs the step (`sidekick`, `analyst`, `reviewer`). `- [x]` for closed, `- [ ]` for open; numbering is zero-padded and stable.
- `## Decisions` - append-only, one line per entry: `<what> - <why>; rejected: <alternative>`. Add a line only when a later step depends on the decision.
- `## Open issues` - one line per unresolved question or gap; delete a line when it resolves.
- `## Next step` - exactly one line naming the next action.

## Boundaries

- Closing a step is a tick of its box - no date, outcome sentence, or verification line.
- The executor of the NEXT step ticks the previous box and may add one Decisions line.
- Reference the file path (`path:line`), commit hash, review finding id, or notebook id instead of quoting content.
- No code blocks, pasted output, narratives, research results, or multi-paragraph status.
- Closed steps live only as ticks in `## Plan`; there is no separate per-step history section.
- Append only to `## Decisions`; never rewrite an existing entry.
- The file stays under 80 lines and 6144 bytes; `scripts/validate-config` fails it otherwise.
