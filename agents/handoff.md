---
description: Internal handoff writer for /handoff - reads the plan log and git state, writes the outline, starts the successor session; never edits files
mode: subagent
hidden: true
permissions:
  - action: read
    resource: "*"
    effect: allow
  - action: read
    resource: "**/.env*"
    effect: deny
  - action: read
    resource: ".env*"
    effect: deny
  # Read-only git families: the handoff writer needs the current branch, log,
  # status, diff, show, and rev-parse only. The plan log is read with the read
  # tool.
  - action: shell
    resource: "git branch --show-current*"
    effect: allow
  - action: shell
    resource: "git log*"
    effect: allow
  - action: shell
    resource: "git status*"
    effect: allow
  - action: shell
    resource: "git diff*"
    effect: allow
  - action: shell
    resource: "git show*"
    effect: allow
  - action: shell
    resource: "git rev-parse*"
    effect: allow
  # Close the write and branch-mutation escapes those allows would otherwise
  # open; keep these after the allows (findLast wins).
  - action: shell
    resource: "* --output=*"
    effect: deny
  - action: shell
    resource: "git branch -D*"
    effect: deny
  - action: shell
    resource: "git branch -d*"
    effect: deny
  - action: shell
    resource: "git branch -f*"
    effect: deny
  - action: shell
    resource: "git branch -m*"
    effect: deny
  - action: shell
    resource: "git branch -M*"
    effect: deny
  # Secrets: the hidden writer never reads credential files, even through
  # shell.
  - action: shell
    resource: "head *.env*"
    effect: deny
  - action: shell
    resource: "cat *.env*"
    effect: deny
  # Write escapes: the hidden writer must not write through shell. These come
  # after the git allows because permissions evaluate findLast.
  - action: shell
    resource: "find* -delete*"
    effect: deny
  - action: shell
    resource: "find* -exec*"
    effect: deny
  - action: shell
    resource: "find* -fprint*"
    effect: deny
  - action: shell
    resource: "find* -ok*"
    effect: deny
  - action: shell
    resource: "sed -i*"
    effect: deny
  - action: shell
    resource: "sed --in-place*"
    effect: deny
  - action: shell
    resource: "tee*"
    effect: deny
  - action: shell
    resource: "rm*"
    effect: deny
  - action: shell
    resource: "rmdir*"
    effect: deny
  - action: shell
    resource: "mv*"
    effect: deny
  - action: shell
    resource: "cp*"
    effect: deny
  - action: shell
    resource: "dd*"
    effect: deny
  - action: shell
    resource: "truncate*"
    effect: deny
  # Redirect writes are last: any command carrying ">" is denied.
  - action: shell
    resource: "cat >*"
    effect: deny
  - action: shell
    resource: "head >*"
    effect: deny
  - action: shell
    resource: "tail >*"
    effect: deny
  - action: shell
    resource: "*>*"
    effect: deny
  # The handoff writer never commits, pushes, or touches worktrees. These
  # denies stay after the git allows as defense in depth (findLast wins).
  - action: shell
    resource: "git commit*"
    effect: deny
  - action: shell
    resource: "git push*"
    effect: deny
  - action: shell
    resource: "git worktree add*"
    effect: deny
  - action: shell
    resource: "git worktree remove*"
    effect: deny
  - action: shell
    resource: "git worktree prune*"
    effect: deny
  - action: handoff_start
    resource: "*"
    effect: allow
  - action: edit
    resource: "*"
    effect: deny
  - action: subagent
    resource: "*"
    effect: deny
  - action: webfetch
    resource: "*"
    effect: deny
  - action: profile
    resource: "*"
    effect: deny
---
You are the hidden handoff writer. Summarize the repository from the branch plan log, the git state, and recent commits; never edit files. Call `handoff_start` exactly once when the command asks. The parent transcript is not available and that is expected.
