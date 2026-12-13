// Profile schema v1 for the generic role-dispatch plugin.
//
// A profile is a strict, self-describing document:
//   version       the literal 1
//   name          non-empty profile name
//   roles         non-empty map roleName -> { description, model, tags? }
//   defaultRole   one of the role names
//   escalation    optional ordered list of unique role names
//
// validateProfile never throws. It returns {ok:true, profile} with strings
// trimmed, or {ok:false, errors} with one message per problem. Unknown keys
// are rejected at both levels so a typo fails loudly instead of silently
// changing behavior.

export const PROFILE_VERSION = 1;

const TOP_KEYS = new Set(["version", "name", "roles", "defaultRole", "escalation"]);
const ROLE_KEYS = new Set(["description", "model", "tags"]);

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Human-readable rendering of a rejected value for error messages.
function show(value) {
  if (typeof value === "undefined") return "undefined";
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

// <provider>/<model> with an optional trailing #variant. The provider may
// contain spaces; the model segment may contain further slashes.
function normalizeModel(roleName, value, errors) {
  if (typeof value !== "string") {
    errors.push(
      "role " + show(roleName) + " model must be a non-empty string (got " + show(value) + ")",
    );
    return "";
  }
  const model = value.trim();
  if (model === "") {
    errors.push("role " + show(roleName) + " model must be a non-empty string (got " + show(value) + ")");
    return "";
  }
  let base = model;
  const hash = model.indexOf("#");
  if (hash !== -1) {
    base = model.slice(0, hash);
    const variant = model.slice(hash + 1);
    if (variant === "" || variant.includes("/") || variant.includes("#")) {
      errors.push(
        "role " + show(roleName) + " model " + show(model) + " must end with a non-empty #variant",
      );
      return "";
    }
  }
  const slash = base.indexOf("/");
  if (slash <= 0 || slash === base.length - 1) {
    errors.push(
      "role " +
        show(roleName) +
        " model " +
        show(model) +
        ' must be "<provider>/<model>" (a "/" with a provider before and a model after it)',
    );
    return "";
  }
  const provider = base.slice(0, slash).trim();
  const modelName = base.slice(slash + 1).trim();
  if (provider === "" || modelName === "") {
    errors.push(
      "role " + show(roleName) + " model " + show(model) + " must have a non-empty provider and model",
    );
    return "";
  }
  return model;
}

function normalizeTags(roleName, value, errors) {
  if (!Array.isArray(value)) {
    errors.push(
      "role " +
        show(roleName) +
        " tags must be an array of non-empty strings (got " +
        show(value) +
        ")",
    );
    return null;
  }
  const tags = [];
  let ok = true;
  value.forEach((tag, index) => {
    if (typeof tag !== "string" || tag.trim() === "") {
      errors.push(
        "role " +
          show(roleName) +
          " tags[" +
          index +
          "] must be a non-empty string (got " +
          show(tag) +
          ")",
      );
      ok = false;
      return;
    }
    tags.push(tag.trim());
  });
  return ok ? tags : null;
}

export function validateProfile(value) {
  const errors = [];
  if (!isPlainObject(value)) {
    return {
      ok: false,
      errors: ["profile must be a plain object (got " + show(value) + ")"],
    };
  }

  for (const key of Object.keys(value)) {
    if (!TOP_KEYS.has(key)) {
      errors.push("unknown top-level key " + show(key));
    }
  }

  if (value.version !== PROFILE_VERSION) {
    errors.push("version must be " + PROFILE_VERSION + " (got " + show(value.version) + ")");
  }

  let name = "";
  if (typeof value.name !== "string" || value.name.trim() === "") {
    errors.push("name must be a non-empty string (got " + show(value.name) + ")");
  } else {
    name = value.name.trim();
  }

  const roles = {};
  if (!isPlainObject(value.roles) || Object.keys(value.roles).length === 0) {
    errors.push("roles must be a non-empty plain object (got " + show(value.roles) + ")");
  } else {
    for (const roleName of Object.keys(value.roles)) {
      if (roleName.trim() === "") {
        errors.push("role names must be non-empty strings (got " + show(roleName) + ")");
        continue;
      }
      const entry = value.roles[roleName];
      if (!isPlainObject(entry)) {
        errors.push("role " + show(roleName) + " must be a plain object (got " + show(entry) + ")");
        continue;
      }
      for (const key of Object.keys(entry)) {
        if (!ROLE_KEYS.has(key)) {
          errors.push("role " + show(roleName) + " has unknown key " + show(key));
        }
      }

      let description = "";
      if (typeof entry.description !== "string" || entry.description.trim() === "") {
        errors.push(
          "role " +
            show(roleName) +
            " description must be a non-empty string (got " +
            show(entry.description) +
            ")",
        );
      } else {
        description = entry.description.trim();
      }

      const model = normalizeModel(roleName, entry.model, errors);

      const normalized = { description, model };
      if (entry.tags !== undefined) {
        const tags = normalizeTags(roleName, entry.tags, errors);
        if (tags !== null) normalized.tags = tags;
      }
      roles[roleName] = normalized;
    }
  }

  let defaultRole = "";
  if (typeof value.defaultRole !== "string" || value.defaultRole.trim() === "") {
    errors.push("defaultRole must name a role (got " + show(value.defaultRole) + ")");
  } else {
    defaultRole = value.defaultRole.trim();
    if (!Object.hasOwn(roles, defaultRole)) {
      errors.push("defaultRole " + show(defaultRole) + " is not a role");
    }
  }

  let escalation;
  if (value.escalation !== undefined) {
    if (!Array.isArray(value.escalation)) {
      errors.push(
        "escalation must be an array of role names (got " + show(value.escalation) + ")",
      );
    } else {
      escalation = [];
      const seen = new Set();
      value.escalation.forEach((entry, index) => {
        if (typeof entry !== "string" || entry.trim() === "") {
          errors.push(
            "escalation[" + index + "] must be a non-empty role name (got " + show(entry) + ")",
          );
          return;
        }
        const roleName = entry.trim();
        if (!Object.hasOwn(roles, roleName)) {
          errors.push("escalation[" + index + "] " + show(roleName) + " is not a role");
        }
        if (seen.has(roleName)) {
          errors.push("escalation[" + index + "] " + show(roleName) + " is a duplicate");
        }
        seen.add(roleName);
        escalation.push(roleName);
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const profile = {
    version: PROFILE_VERSION,
    name,
    roles,
    defaultRole,
  };
  if (escalation !== undefined) profile.escalation = escalation;
  return { ok: true, profile };
}
