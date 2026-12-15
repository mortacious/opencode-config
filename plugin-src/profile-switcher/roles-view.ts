// profile-switcher: role table data and sidebar row formatting.
//
// A role-managed profile authors profiles/<name>/roles.json:
//
//   { "roles": { "<role>": { "model": "...", "description": "..." } },
//     "agents": { "<agent>": "<role>" },
//     "escalation": ["<role>", ...] }
//
// This module reads that file into the sidebar bundle and builds every
// width-limited line the sidebar renders from it. It is deliberately free of
// plugin imports and of relative ".js" specifiers so a plain-node test can
// import it directly.
//
// Fail-soft contract: a missing, unreadable, or malformed file returns
// undefined (the sidebar then falls back to the per-agent rows). A role row
// with an empty model (an unavailable role) or an empty description stays in
// the bundle; it never discards the whole table.
//
// All files ASCII only.

import { readFileSync } from "node:fs";

export interface RoleModelEntry {
  role: string;
  model: string;
  description?: string;
}

export interface AgentRoleEntry {
  agent: string;
  role: string;
}

export interface AgentModelEntry {
  agent: string;
  model: string;
}

export interface RoleBundle {
  roles: RoleModelEntry[];
  agentRoles: AgentRoleEntry[];
  escalation: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Read one roles.json into the sidebar bundle. Role order follows the file's
// own key order (the authored display order). Never throws.
export function readRoleBundle(file: string): RoleBundle | undefined {
  let rawText: string;
  try {
    rawText = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed)) return undefined;
  const rolesRaw = parsed.roles;
  if (!isPlainObject(rolesRaw)) return undefined;
  const roles: RoleModelEntry[] = [];
  const roleNames = new Set<string>();
  for (const [role, value] of Object.entries(rolesRaw)) {
    if (!isPlainObject(value)) return undefined;
    const modelRaw = value.model;
    const descriptionRaw = value.description;
    if (modelRaw !== undefined && typeof modelRaw !== "string") {
      return undefined;
    }
    if (descriptionRaw !== undefined && typeof descriptionRaw !== "string") {
      return undefined;
    }
    const model = typeof modelRaw === "string" ? modelRaw.trim() : "";
    const description =
      typeof descriptionRaw === "string" ? descriptionRaw.trim() : "";
    // The description renders as one sidebar line, so an embedded newline is
    // a malformed row rather than something the view has to reflow.
    if (/[\r\n]/.test(description)) return undefined;
    roleNames.add(role);
    roles.push({
      role,
      model,
      ...(description !== "" ? { description } : {}),
    });
  }
  if (roles.length === 0) return undefined;
  // The agent mapping and escalation ladder are optional view extras: a
  // missing or non-object mapping leaves no group lines, and an unknown role
  // in either place is dropped rather than hiding the role table.
  const agentRoles: AgentRoleEntry[] = [];
  if (isPlainObject(parsed.agents)) {
    for (const [agent, role] of Object.entries(parsed.agents)) {
      if (typeof role !== "string" || !roleNames.has(role)) continue;
      agentRoles.push({ agent, role });
    }
  }
  const escalation: string[] = [];
  if (Array.isArray(parsed.escalation)) {
    for (const role of parsed.escalation) {
      if (
        typeof role === "string" &&
        role !== "" &&
        roleNames.has(role)
      ) {
        escalation.push(role);
      }
    }
  }
  return { roles, agentRoles, escalation };
}

// Usable text width for a measured slot width: leave one column for the
// scrollbar, and never go below 8 columns.
export function usableWidth(width: number): number {
  return Math.max(8, width - 1);
}

// The description line only appears when the usable width leaves room for a
// readable one; the default 37-column sidebar omits it.
export const DESCRIPTION_MIN_USABLE_WIDTH = 45;

export function descriptionsVisible(width: number): boolean {
  return usableWidth(width) >= DESCRIPTION_MIN_USABLE_WIDTH;
}

// Graceful single-line truncation (mirrors subagent-view.tui).
function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 3) return value.slice(0, max);
  return value.slice(0, max - 3) + "...";
}

// An empty model means the profile cannot route work to that role; the row
// says so instead of dropping the role from the table.
export function roleModelText(model: string | undefined): string {
  const trimmed = typeof model === "string" ? model.trim() : "";
  return trimmed === "" ? "unavailable" : trimmed;
}

// The model's informative tail without its provider segment: drop everything
// up to and including the first "/" and keep the rest verbatim, so
// "openrouter/deepseek/deepseek-v4.1-flash-1017#max" renders as
// "deepseek/deepseek-v4.1-flash-1017#max". A model with no "/" is unchanged.
export function shortModelLabel(model: string): string {
  const trimmed = model.trim();
  const slash = trimmed.indexOf("/");
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

// Truncate a "<model>#<variant>" label so the trailing variant survives: the
// variant is the model's informative tail, so it is worth more than the last
// columns of the id. Falls back to a plain end truncation when the label has
// no variant, or when the variant alone cannot fit the budget.
function truncateKeepingVariant(label: string, max: number): string {
  if (label.length <= max) return label;
  const hash = label.lastIndexOf("#");
  if (hash !== -1) {
    const suffix = label.slice(hash);
    if (suffix.length > 1 && suffix.length <= max) {
      // The three reserved columns ARE the ellipsis appended below, so the id
      // is sliced to its budget and marked once; calling truncate() here would
      // append a second ellipsis.
      const idBudget = max - 3 - suffix.length;
      if (idBudget <= 0) return truncate(suffix, max);
      return label.slice(0, hash).slice(0, idBudget) + "..." + suffix;
    }
  }
  return truncate(label, max);
}

export interface RoleRowView {
  // Stable row identity: the untruncated role name (or agent name for a
  // fallback row).
  key: string;
  // Label after the "- " bullet, truncated so the whole row fits.
  role: string;
  // Model segment placed after the two-space gap, already truncated.
  model: string;
  // Full model reference (provider included), untruncated, with the
  // unavailable fallback for an empty model.
  fullModel: string;
  // fullModel wrapped into two-space-indented lines, each at most
  // usableWidth(width) columns; stripping the leading two spaces and joining
  // gives back fullModel.
  fullModelLines: string[];
  // Second line content without its two-space indent; absent when the width
  // is too narrow or the role authors no description.
  description?: string;
}

// Split fullModel into two-space-indented lines no wider than the usable
// width. Line breaks are plain slices so joining the stripped lines
// reconstructs the model ref verbatim.
function wrapFullModel(fullModel: string, width: number): string[] {
  const contentWidth = Math.max(1, usableWidth(width) - 2);
  const lines: string[] = [];
  for (let i = 0; i < fullModel.length; i += contentWidth) {
    lines.push("  " + fullModel.slice(i, i + contentWidth));
  }
  return lines;
}

// Build one "- <role>  <model>" row (and its optional description) for a
// measured width. The model renders without its provider segment and keeps a
// trailing "#variant" when it has to truncate. The sum of the two text
// segments never exceeds the usable width: the role label is truncated first
// so an unavailable model still gets a chance to render.
export function roleRowView(
  entry: { role: string; model: string; description?: string },
  width: number
): RoleRowView {
  const usable = usableWidth(width);
  const role = truncate(entry.role, Math.max(0, usable - 4));
  const fullModel = roleModelText(entry.model);
  const model = truncateKeepingVariant(
    shortModelLabel(fullModel),
    Math.max(0, usable - 2 - role.length - 2)
  );
  const description =
    descriptionsVisible(width) && entry.description !== undefined
      ? truncate(entry.description, Math.max(0, usable - 2))
      : undefined;
  return {
    key: entry.role,
    role,
    model,
    fullModel,
    fullModelLines: wrapFullModel(fullModel, width),
    ...(description !== undefined ? { description } : {}),
  };
}

// "escalation: <a> -> <b> -> <c>", or undefined when the ladder is empty.
export function escalationLine(
  escalation: string[],
  width: number
): string | undefined {
  if (escalation.length === 0) return undefined;
  return truncate(
    "escalation: " + escalation.join(" -> "),
    usableWidth(width)
  );
}

// One line per role that has agents, in the roles table's own order:
// "<agent>/<agent>: <role>". Empty when the profile maps no agents.
export function agentGroupLines(
  roles: Array<{ role: string }>,
  agentRoles: AgentRoleEntry[],
  width: number
): string[] {
  if (agentRoles.length === 0) return [];
  const lines: string[] = [];
  for (const entry of roles) {
    const agents: string[] = [];
    for (const mapping of agentRoles) {
      if (mapping.role === entry.role) agents.push(mapping.agent);
    }
    if (agents.length === 0) continue;
    lines.push(truncate(agents.join("/") + ": " + entry.role, usableWidth(width)));
  }
  return lines;
}

export interface SidebarTable {
  // Roles length when a bundle exists, else the legacy agents length.
  count: number;
  // Role rows, or the legacy agent -> model rows when no bundle exists.
  rows: RoleRowView[];
  escalation?: string;
  groups: string[];
}

// Assemble everything the sidebar's role section renders. With no bundle the
// section falls back to the legacy agent -> model rows (the pre-roles.json
// view); with a bundle the role table wins even when the profile maps no
// agents or authors no escalation ladder.
export function sidebarTable(
  bundle: RoleBundle | undefined,
  agents: AgentModelEntry[],
  width: number
): SidebarTable {
  if (bundle && bundle.roles.length > 0) {
    const table: SidebarTable = {
      count: bundle.roles.length,
      rows: bundle.roles.map((entry) => roleRowView(entry, width)),
      groups: agentGroupLines(bundle.roles, bundle.agentRoles, width),
    };
    const escalation = escalationLine(bundle.escalation, width);
    if (escalation !== undefined) table.escalation = escalation;
    return table;
  }
  return {
    count: agents.length,
    rows: agents.map((entry) =>
      roleRowView({ role: entry.agent, model: entry.model }, width)
    ),
    groups: [],
  };
}
