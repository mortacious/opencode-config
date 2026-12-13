---
description: Hand off this session to a fresh root session
agent: handoff
subagent: true
---
You cannot see the parent session's transcript; that is expected. Build the summary from the repository.

1. Run `git branch --show-current`, `git log -8 --oneline`, and `git status --short`.
2. Read the branch plan log at `.plans/<branch name, slashes replaced by dashes>.md` when it exists; say if it is absent. Optionally run `git diff --stat` for the in-flight shape.
3. Write the outline (at most 80 lines) with exactly these sections: `## Branch/HEAD`, `## Done`, `## In flight`, `## Open decisions`, `## Remaining`, `## Resume`. Be concrete: paths, commands, hashes; no narrative.
4. Call `handoff_start` exactly once with `summary` set to that outline and `title` set to the branch name. Do not write any file.
5. Report the returned session id and title. The parent session stays open.
