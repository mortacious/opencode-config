// profile-switcher: TUI /profile slash routing (pure).
//
// The TUI keymap command owns the interactive slash again. This module maps
// its raw input to one of three actions without touching the runtime:
//   empty                 -> the profile picker dialog;
//   "set <name>" / <name> -> an immediate switch to that profile;
//   "list" / "current"    -> forward the raw text to the server-owned
//                            /profile command (it owns parsing and the
//                            one-line reply), so the two surfaces cannot
//                            drift; malformed commands forward too and get
//                            the server's usage line, and so does a lone
//                            lifecycle verb (`new` / `edit` / `rm`).
//
// Kept free of plugin imports so a plain-node test can import it directly.
// All files ASCII only.

export type ProfileSlashRoute =
  | { action: "picker" }
  | { action: "switch"; name: string }
  | { action: "forward"; text: string };

export function routeProfileSlash(input: string | undefined): ProfileSlashRoute {
  let rest = typeof input === "string" ? input.trim() : "";
  // Accept both the arguments-only form the host passes and a full
  // "/profile ..." prompt when a caller forwards one.
  const leading = /^\/?profile(?=\s|$)/.exec(rest);
  if (leading) rest = rest.slice(leading[0].length).trim();
  if (!rest) return { action: "picker" };
  const parts = rest.split(/\s+/);
  if (parts[0] === "list" && parts.length === 1) {
    return { action: "forward", text: "list" };
  }
  if (parts[0] === "current" && parts.length === 1) {
    return { action: "forward", text: "current" };
  }
  if (parts[0] === "set") {
    if (parts.length === 2) return { action: "switch", name: parts[1] };
    // "set" alone or extra tokens: let the server answer with the usage line.
    return { action: "forward", text: rest };
  }
  // A lone lifecycle verb has no arguments yet: forward it so the server
  // answers with its parse error/usage instead of switching to a profile
  // named "new", "edit", or "rm" (a profile with such a name is still
  // reachable through "set <name>").
  if (
    parts.length === 1 &&
    (parts[0] === "new" || parts[0] === "edit" || parts[0] === "rm")
  ) {
    return { action: "forward", text: parts[0] };
  }
  if (parts.length === 1) return { action: "switch", name: parts[0] };
  // Not a profile name (profile names are one path segment): usage line from
  // the server-owned command.
  return { action: "forward", text: rest };
}
