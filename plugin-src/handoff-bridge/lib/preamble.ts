// handoff-bridge: first-message preamble for the successor session.
//
// Pure text builder: no runtime imports, so the test suite can exercise it
// directly. The preamble is the only context the successor gets from the
// handoff tool; the summary and the branch plan log are its sources. The old
// session stays open for the user but its transcript is not readable by the
// successor, so the preamble never claims otherwise.
//
// All files ASCII only.

export interface PreambleInput {
  summary: string;
}

export function buildPreamble({ summary }: PreambleInput): string {
  return [
    "You are the successor session. The old session stays open in its own tab for the user;",
    "you cannot read its transcript.",
    "",
    "Your sources are the handoff summary below and the branch plan log. Verify the git state",
    "before acting: every claim here is unverified until you check it.",
    "",
    "Before starting, run:",
    "- git status --short",
    "- git branch --show-current",
    "- git log -1 --oneline",
    "",
    "Then read the branch plan log under .plans/ when it exists (the branch name with / replaced",
    "by -).",
    "",
    "## Handoff summary",
    "",
    summary,
    "",
    "Start from its Resume section; do not repeat completed work.",
  ].join("\n");
}
