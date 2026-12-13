// Compact role-table renderer for the generic role-dispatch plugin.
//
// The table never prints model ids or provider names; it is a prompt-friendly
// summary of the active profile: role names, short descriptions, and the
// optional escalation ladder. The default role is always listed first.
//
// Defaults: at most 12 roles, 15 lines, 72 characters per description.
// Overflowing roles collapse into one "+N more roles" line, and lines are
// dropped from the end (trailing non-default roles first) so the result never
// exceeds maxLines. A one-role profile renders no ladder and no escalation
// advice.

const DEFAULTS = { maxRoles: 12, maxLines: 15, maxDescription: 72 };

function intOption(value, fallback, min) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

function truncate(text, max) {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max <= 3) return text.slice(0, max);
  return text.slice(0, max - 3) + "...";
}

// Render the role table as an array of lines (already capped).
export function renderRoleLines(profile, options = {}) {
  if (!profile || typeof profile !== "object") return [];
  const opts = options && typeof options === "object" ? options : {};
  const maxRoles = intOption(opts.maxRoles, DEFAULTS.maxRoles, 1);
  const maxLines = intOption(opts.maxLines, DEFAULTS.maxLines, 0);
  const maxDescription = intOption(opts.maxDescription, DEFAULTS.maxDescription, 0);
  if (maxLines === 0) return [];

  const roleNames =
    profile.roles && typeof profile.roles === "object" ? Object.keys(profile.roles) : [];
  if (roleNames.length === 0) return [];

  let defaultRole =
    typeof profile.defaultRole === "string" && Object.hasOwn(profile.roles, profile.defaultRole)
      ? profile.defaultRole
      : roleNames[0];
  const ordered = [defaultRole, ...roleNames.filter((name) => name !== defaultRole)];

  const header =
    typeof profile.name === "string" && profile.name !== ""
      ? "Roles (profile " + profile.name + "):"
      : "Roles:";
  let ladder =
    Array.isArray(profile.escalation) && profile.escalation.length > 0
      ? "escalation: " + profile.escalation.join(" -> ")
      : "";

  let shown = Math.min(ordered.length, maxRoles);
  let showOverflow = true;

  const assemble = () => {
    const lines = [header];
    for (const roleName of ordered.slice(0, shown)) {
      const entry = profile.roles[roleName] || {};
      const description =
        typeof entry.description === "string"
          ? truncate(entry.description.trim(), maxDescription)
          : "";
      const label = roleName === defaultRole ? roleName + " (default)" : roleName;
      lines.push("- " + label + (description === "" ? "" : ": " + description));
    }
    const hidden = ordered.length - shown;
    if (hidden > 0 && showOverflow) lines.push("+" + hidden + " more roles");
    if (ladder !== "") lines.push(ladder);
    return lines;
  };

  let lines = assemble();
  while (lines.length > maxLines) {
    if (shown > 1) {
      shown -= 1;
    } else if (ladder !== "") {
      ladder = "";
    } else if (showOverflow) {
      showOverflow = false;
    } else if (shown === 1) {
      shown = 0;
    } else {
      lines = [];
      break;
    }
    lines = assemble();
  }
  if (lines.length > maxLines) lines = lines.slice(0, maxLines);
  return lines;
}

// Render the role table as one newline-joined string ("" when empty).
export function renderRoleTable(profile, options = {}) {
  const lines = renderRoleLines(profile, options);
  return lines.length === 0 ? "" : lines.join("\n");
}
