# AGENTS.md

Global rules that apply to every project.

## Fusion pattern

- `orchestrator` is the only primary: it owns the plan, ambiguity calls, and final review, and never edits files. Subagents cannot ask the user, so the interactive settle loop stays with the orchestrator.
- `sidekick` executes delegated work, including visual work, and is the only agent that commits or pushes.
- `analyst` is read-only; `reviewer` audits completed work against the plan.

## Invariants

- Only the orchestrator decides what to commit, push, or merge, and it delegates execution to `sidekick` through the `fusion-commit` skill. No other agent runs `git add`, `git commit`, or `git push`. `sidekick` never amends or forces.
- Only the orchestrator creates or removes git worktrees; execution agents never do.
- Output is ASCII only across all agents: ` - ` not em-dashes, straight quotes, `...`.
- Provider credentials and internal endpoints live in gitignored `secrets/` files referenced via `{file:...}` (or the opencode auth store); never commit secret values, including in history.
- Every claim rests on evidence: real command output or a resolved reference. Never report a pass you did not observe.
- Python environments are managed with pixi only: run project commands with `pixi run <task>`; never install with pip, conda, venv, or uv.
- If `lab-notebook/` exists, the notebook is the durable research record; follow the `notebook-rules` skill.
- Branch plan logs follow the `fusion-plan-log` skill: `.plans/<branch>.md`, live sections (`Plan`, `Open issues`, `Next step`) rewritten by the primary, `Decisions` append-only, at most 80 lines and 6 KB, `.plans/` never tracked.
- The `prune` tool's argument format is documented in `REPO.md` (`~/.config/opencode/REPO.md`).
- Working in `~/.config/opencode` itself also means reading `REPO.md`.
