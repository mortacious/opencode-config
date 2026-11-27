// advisor-bridge: shared defaults for both plugin halves.
//
// The server half falls back to this prefix when options.titlePrefix is
// absent, and the TUI half uses the same value to recognize the advisor
// session it should focus. Keeping it in one module prevents the two halves
// from drifting apart.
//
// Everything here is ASCII only.

export const DEFAULT_TITLE_PREFIX = "Advisor: ";
