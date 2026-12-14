// Slash-command parsing and compact text formatting for the roles command.
// Pure and dependency-free; the caller supplies profile names when it wants to
// decorate an error message.

const USAGE = "usage: list | current | use <name> | <name>";

export function parseRolesCommand(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") return { kind: "pick" };
  const parts = text.split(/\s+/);
  const head = parts[0];

  if (head === "list" || head === "current") {
    if (parts.length === 1) return { kind: head };
    return { kind: "error", message: head + " takes no arguments; " + USAGE };
  }

  if (head === "use") {
    if (parts.length === 1) return { kind: "error", message: "missing profile name; " + USAGE };
    if (parts.length > 2) {
      return { kind: "error", message: "use takes one profile name; " + USAGE };
    }
    return { kind: "use", name: parts[1] };
  }

  if (parts.length > 1) return { kind: "error", message: "too many arguments; " + USAGE };
  return { kind: "use", name: head };
}

function widthOf(width, fallback) {
  return typeof width === "number" && Number.isFinite(width) && width > 0
    ? Math.floor(width)
    : fallback;
}

function fit(text, width) {
  if (text.length <= width) return text;
  if (width <= 3) return text.slice(0, width);
  return text.slice(0, width - 3) + "...";
}

function normalize(profiles) {
  if (!Array.isArray(profiles)) return [];
  const seen = new Set();
  const names = [];
  for (const value of profiles) {
    if (typeof value !== "string") continue;
    const name = value.trim();
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

// One picker line per profile, the active one first-marked with "*" and
// "(active)"; every line is truncated to width.
export function formatProfilePickList(profiles, active, width = 48) {
  const names = normalize(profiles);
  const max = widthOf(width, 48);
  if (names.length === 0) return [fit("(no profiles)", max)];
  return names.map((name) =>
    fit((name === active ? "* " : "  ") + name + (name === active ? " (active)" : ""), max),
  );
}

// A single compact line for list output, truncated to width.
export function formatRolesList(profiles, active, width = 80) {
  const names = normalize(profiles);
  const max = widthOf(width, 80);
  if (names.length === 0) return fit("Profiles: (none)", max);
  const text =
    "Profiles: " +
    names.map((name) => (name === active ? name + " (active)" : name)).join(", ");
  return fit(text, max);
}
