// Role-table injection into the session context.
//
// Hook: ctx.session.hook("context", handler). The handler receives a mutable
// SessionContext with a system array of text parts; pushing
// {type:"text", text, metadata:{source: ROLE_TABLE_MARKER}} adds an instruction
// for that model request without writing a transcript message. The host calls
// the hook per model request with a fresh system array, so the marker mainly
// protects against duplicate injection within one array (another handler, a
// replay, or a test calling the handler twice): a part already carrying the
// marker wins and the handler skips. The marker is a plain extra metadata key,
// which SystemPart explicitly allows.
//
// Fail-soft: a missing or invalid profile, an unresolvable profiles directory,
// or a store error injects nothing and never fails the request. The failure is
// logged at most once per handler (one per process setup), so a broken profile
// cannot spam the host log; later successful calls still inject.
//
// The whole text (framing, optional escalation rule, table) is capped at 1200
// UTF-8 bytes. The table itself is already capped at 15 lines and 72-character
// descriptions; truncation only matters for wide multi-role profiles.

import {
  loadActiveProfile,
  resolvePluginProfilesDir,
} from "./profile-store.js";
import { renderRoleTable } from "./role-table.js";

export const ROLE_TABLE_MARKER = "role-dispatch.table";

const MAX_TEXT_BYTES = 1200;

function byteLength(text) {
  return Buffer.byteLength(text, "utf8");
}

// Trim at a code-point boundary so a multibyte description cannot end in a
// broken character. The "..." suffix marks the cut.
function truncateUtf8(text, maxBytes) {
  if (byteLength(text) <= maxBytes) return text;
  const suffix = "\n...";
  const budget = Math.max(0, maxBytes - byteLength(suffix));
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (used + size > budget) break;
    out += char;
    used += size;
  }
  return out + suffix;
}

// The text for one request: one framing line, the escalation rule only when
// the profile has a non-empty ladder and more than one role, and the compact
// table. A one-role profile always says to use its default role and never
// prints a ladder, even if an escalation array slipped into the document.
export function buildRoleTableText(profile) {
  if (!profile || typeof profile !== "object") return "";
  const roleNames =
    profile.roles && typeof profile.roles === "object" ? Object.keys(profile.roles) : [];
  if (roleNames.length === 0) return "";
  const ladder = Array.isArray(profile.escalation) ? profile.escalation : [];
  const oneRole = roleNames.length === 1;
  const tableProfile = oneRole ? { ...profile, escalation: [] } : profile;
  const table = renderRoleTable(tableProfile);
  if (table === "") return "";

  const lines = [];
  if (oneRole) {
    lines.push("Role dispatch: use the default role for every delegation.");
  } else {
    lines.push("Role dispatch: delegate with `delegate` and a role.");
  }
  if (!oneRole && ladder.length > 0) {
    lines.push(
      "On a miss, retry exactly one rung up and report " +
        "`Attempt: escalated from <role> because <reason>` together with the " +
        "prior child session id.",
    );
  }
  lines.push(table);
  return truncateUtf8(lines.join("\n"), MAX_TEXT_BYTES);
}

// Handler factory for the "context" hook. options: {profilesDir?, profile?,
// command?}; optional injectables for tests: {log, loadProfile}. The active
// profile is resolved and loaded on every call, so a profile switch or a
// session move takes effect on the next request.
export function injectRoleTable({ ctx, options, log, loadProfile } = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const warn =
    typeof log === "function"
      ? log
      : (message) => console.warn("[role-dispatch] role table not injected: " + message);
  const load = typeof loadProfile === "function" ? loadProfile : loadActiveProfile;
  let warned = false;

  const warnOnce = (message) => {
    if (warned) return;
    warned = true;
    try {
      warn(message);
    } catch {
      // A logger must not fail the request it decorates.
    }
  };

  return async function onContext(input) {
    try {
      if (!input || typeof input !== "object") return;

      const profilesDir = resolvePluginProfilesDir({ optionDir: opts.profilesDir });
      const directory =
        input.location && typeof input.location.directory === "string"
          ? input.location.directory
          : ctx && ctx.location && typeof ctx.location.directory === "string"
            ? ctx.location.directory
            : undefined;

      const active = await load({
        profilesDir,
        optionProfile: opts.profile,
        locationDir: directory,
        env: process.env,
      });
      if (!active || active.ok !== true) {
        const reason =
          active && Array.isArray(active.errors) && active.errors.length > 0
            ? active.errors.join("; ")
            : "unknown profile-load failure";
        warnOnce(reason);
        return;
      }

      const text = buildRoleTableText(active.profile);
      if (text === "") {
        warnOnce('active profile "' + active.name + '" produced an empty role table');
        return;
      }

      if (!Array.isArray(input.system)) input.system = [];
      const already = input.system.some(
        (part) =>
          part &&
          typeof part === "object" &&
          part.metadata &&
          part.metadata.source === ROLE_TABLE_MARKER,
      );
      if (already) return;
      input.system.push({ type: "text", text, metadata: { source: ROLE_TABLE_MARKER } });
    } catch (error) {
      warnOnce(error && error.message ? error.message : String(error));
    }
  };
}
