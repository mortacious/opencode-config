// profile-switcher: pure profile generation core.
//
// Given a profile spec and (optionally) the roles data of the base profile it
// derives the authored roles.json data, validates it with the same helpers the
// repo scripts use, and renders the three texts a profile owns:
//
//   roles.json     authored mapping (roles, agents, escalation, tools)
//   opencode.jsonc GENERATED overlay from roles-sync.mjs
//   profile.json   generic v1 profile from roles-to-profile.mjs
//
// Everything is dependency-injected: this module never imports scripts/, never
// touches the filesystem, process.cwd, or the environment. Callers pass the
// resolved catalog (agent names, provider ids, declared variants) in deps.
//
// All files ASCII only.

export type ProfileRoleSpec = {
  model: string;
  description: string;
  tags?: string[];
};

// The authored input for one profile. roles.json stays the source of the
// mapping; the overlay and profile.json are generated from it.
export type ProfileSpec = {
  name?: string;
  roles: Record<string, ProfileRoleSpec>;
  agents?: Record<string, string>;
  defaultRole?: string;
  escalation?: string[];
  tools?: { deny?: string[] };
};

// The subset of scripts/roles-sync.mjs and scripts/roles-to-profile.mjs this
// module calls, plus the config catalog needed to validate model refs.
export type BuildDeps = {
  rolesSync: {
    validateRolesData: (
      data: unknown,
      agentNames: Set<string>
    ) => { errors?: string[] } | string[] | void;
    buildExpansion: (data: unknown) => unknown;
    renderOverlay: (expansion: unknown) => string;
    parseModelRef: (
      ref: string
    ) => { provider: string; model: string; variant?: string } | null;
  };
  rolesToProfile: {
    convertProfile: (
      name: string,
      data: unknown,
      defaultAgent: string
    ) => { profile: unknown; notes?: string[] };
    renderProfileText: (profile: unknown) => string;
  };
  // Every agent the config can map: local agents/<name>.md plus opencode's
  // internal title/compaction agents.
  agentNames: Set<string>;
  // Provider ids declared by the base config (or auth-only providers).
  providerIds: Set<string>;
  // Declared variant ids per provider/model; a model absent from this map is
  // not variant-constrained.
  variants: Map<string, Map<string, Set<string>>>;
};

export type BuildInput = {
  name: string;
  spec: ProfileSpec;
  // The roles data of the profile this spec derives from, when updating.
  baseRolesData?: object | null;
  // The config's default agent; it is always mapped and derives the default
  // role when the spec names none.
  defaultAgent: string;
};

export type BuildOk = {
  ok: true;
  rolesData: Record<string, unknown>;
  agentMap: Record<string, string>;
  defaultRole: string;
  escalation: string[];
  rolesText: string;
  overlayText: string;
  profileText: string;
  notes: string[];
};

export type BuildErr = {
  ok: false;
  code:
    | "invalid_spec"
    | "invalid_role"
    | "invalid_model"
    | "unknown_provider"
    | "unknown_variant"
    | "unknown_agent"
    | "unknown_role";
  message: string;
};

type PlainRecord = Record<string, unknown>;

function isRecord(value: unknown): value is PlainRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: PlainRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function fail(code: BuildErr["code"], message: string): BuildErr {
  return { ok: false, code, message };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validationErrors(
  result: { errors?: string[] } | string[] | void
): string[] {
  if (Array.isArray(result)) {
    return result.filter((item): item is string => typeof item === "string");
  }
  if (result && typeof result === "object" && Array.isArray(result.errors)) {
    return result.errors.filter(
      (item): item is string => typeof item === "string"
    );
  }
  return [];
}

// Roles-validator messages are mapped to the closest lifecycle error code:
// an unknown agent, an unknown role, or a malformed document.
function classifyValidationErrors(errors: string[]): BuildErr["code"] {
  if (errors.some((error) => /has no agents\//.test(error))) {
    return "unknown_agent";
  }
  if (errors.some((error) => /must name an existing role/.test(error))) {
    return "unknown_role";
  }
  return "invalid_spec";
}

function modelMessage(role: string, ref: unknown, suffix: string): string {
  return 'role "' + role + '" model ' + JSON.stringify(ref) + " " + suffix;
}

// Derive the authored roles data for a spec, validate it, and render all three
// profile texts. No disk access: the caller persists the returned strings.
export function buildArtifacts(
  input: BuildInput,
  deps: BuildDeps
): BuildOk | BuildErr {
  const { name, spec, defaultAgent } = input;
  if (!isRecord(spec)) {
    return fail("invalid_spec", "spec must be an object");
  }
  if (!isRecord(spec.roles)) {
    return fail("invalid_spec", 'spec must carry a "roles" object');
  }
  const roles = spec.roles;
  const roleNames = Object.keys(roles);
  const hasRole = (role: unknown): role is string =>
    typeof role === "string" && hasOwn(roles, role);

  const base: PlainRecord = isRecord(input.baseRolesData)
    ? input.baseRolesData
    : {};
  const baseAgents: PlainRecord = isRecord(base.agents) ? base.agents : {};
  const hasBaseAgentMap = isRecord(base.agents);

  let specAgents: PlainRecord;
  if (spec.agents === undefined) {
    specAgents = {};
  } else if (isRecord(spec.agents)) {
    specAgents = spec.agents;
  } else {
    return fail("invalid_spec", '"agents" must be an object');
  }

  // Explicit spec mappings are the author's contract: an unknown agent or a
  // role missing from the new spec is refused rather than silently remapped.
  for (const agent of Object.keys(specAgents)) {
    if (!deps.agentNames.has(agent)) {
      return fail("unknown_agent", "agents." + agent + " is not a known agent");
    }
    const mapped = specAgents[agent];
    if (typeof mapped !== "string" || !hasRole(mapped)) {
      return fail(
        "unknown_role",
        "agents." +
          agent +
          " must name a role in the spec (got " +
          JSON.stringify(mapped) +
          ")"
      );
    }
  }

  // The fallback for agents whose mapped role is gone: a role literally named
  // "default", else the sole role when the spec has exactly one.
  const fallbackRole = hasRole("default")
    ? "default"
    : roleNames.length === 1
      ? roleNames[0]
      : undefined;

  const hasExplicitDefaultRole = spec.defaultRole !== undefined;
  let defaultRole: string;
  let defaultNote: string | undefined;
  if (spec.defaultRole !== undefined) {
    const explicit: unknown = spec.defaultRole;
    if (typeof explicit !== "string" || !hasRole(explicit)) {
      return fail(
        "invalid_spec",
        "defaultRole " + JSON.stringify(explicit) + " is not a role in the spec"
      );
    }
    // convertProfile derives the profile default role from agents[defaultAgent],
    // so an explicit default role must agree with an explicit agent mapping.
    const mappedDefault = specAgents[defaultAgent];
    if (typeof mappedDefault === "string" && mappedDefault !== explicit) {
      return fail(
        "invalid_spec",
        'defaultRole "' +
          explicit +
          '" conflicts with agents.' +
          defaultAgent +
          ' = "' +
          mappedDefault +
          '"'
      );
    }
    defaultRole = explicit;
  } else {
    const specMapped = specAgents[defaultAgent];
    const baseMapped = baseAgents[defaultAgent];
    if (typeof specMapped === "string") {
      defaultRole = specMapped;
      defaultNote =
        'default role "' +
        defaultRole +
        '" derived from agents.' +
        defaultAgent;
    } else if (typeof baseMapped === "string") {
      // A base default-agent mapping that the spec drops without a replacement
      // is invalid, not a guessed fallback.
      if (!hasRole(baseMapped)) {
        return fail(
          "invalid_spec",
          'the base profile maps default agent "' +
            defaultAgent +
            '" to role "' +
            baseMapped +
            '", which the spec removes; map the agent or set defaultRole'
        );
      }
      defaultRole = baseMapped;
      defaultNote =
        'default role "' +
        defaultRole +
        '" derived from agents.' +
        defaultAgent;
    } else if (fallbackRole !== undefined) {
      defaultRole = fallbackRole;
      defaultNote =
        fallbackRole === "default"
          ? 'default role "default" derived (role named default)'
          : 'default role "' + fallbackRole + '" derived (only role)';
    } else {
      return fail(
        "invalid_spec",
        'no default role: map default agent "' +
          defaultAgent +
          '" or set defaultRole'
      );
    }
  }

  // The agents carried from the base map (or every known agent when there is
  // no base map), any agents the spec adds, and the config's default agent.
  const orderedAgents: string[] = [];
  const seenAgents = new Set<string>();
  const addAgent = (agent: string): void => {
    if (seenAgents.has(agent)) return;
    seenAgents.add(agent);
    orderedAgents.push(agent);
  };
  if (hasBaseAgentMap) {
    for (const agent of Object.keys(baseAgents)) addAgent(agent);
  } else {
    for (const agent of deps.agentNames) addAgent(agent);
  }
  for (const agent of Object.keys(specAgents)) addAgent(agent);
  addAgent(defaultAgent);

  const agentMap: Record<string, string> = {};
  const derivedNotes: string[] = [];
  for (const agent of orderedAgents) {
    let role: string;
    if (agent === defaultAgent && hasExplicitDefaultRole) {
      // The explicit default role drives the default agent's mapping so the
      // generated profile.json agrees with the returned defaultRole.
      const carried = baseAgents[agent];
      if (
        !hasOwn(specAgents, agent) &&
        (typeof carried !== "string" || carried !== defaultRole)
      ) {
        derivedNotes.push(
          'agent "' +
            agent +
            '" mapped to explicit default role "' +
            defaultRole +
            '"'
        );
      }
      role = defaultRole;
    } else if (hasOwn(specAgents, agent)) {
      role = specAgents[agent] as string;
    } else if (hasBaseAgentMap && hasOwn(baseAgents, agent)) {
      const baseRole = baseAgents[agent];
      if (typeof baseRole === "string" && hasRole(baseRole)) {
        role = baseRole;
      } else if (typeof baseRole === "string") {
        role = defaultRole;
        derivedNotes.push(
          'agent "' +
            agent +
            '" remapped from dropped role "' +
            baseRole +
            '" to role "' +
            defaultRole +
            '"'
        );
      } else {
        role = defaultRole;
        derivedNotes.push(
          'agent "' +
            agent +
            '" has no usable base mapping; mapped to role "' +
            defaultRole +
            '"'
        );
      }
    } else {
      role = defaultRole;
      derivedNotes.push(
        'agent "' + agent + '" has no mapping; mapped to role "' + defaultRole + '"'
      );
    }
    agentMap[agent] = role;
  }
  if (defaultNote !== undefined) derivedNotes.push(defaultNote);

  // Escalation: the spec's ladder, else the base's, else none. Entries are
  // validated after the roles document (which reports them first).
  let escalationValues: unknown[];
  if (spec.escalation !== undefined) {
    if (!Array.isArray(spec.escalation)) {
      return fail("invalid_spec", '"escalation" must be an array of role names');
    }
    escalationValues = spec.escalation as unknown[];
  } else if (Array.isArray(base.escalation)) {
    escalationValues = base.escalation as unknown[];
  } else {
    escalationValues = [];
  }

  // Tools are authored data carried through untouched; a spec with no tools in
  // itself or its base gets the empty deny list the roles validator requires.
  const tools: unknown =
    spec.tools !== undefined
      ? spec.tools
      : base.tools !== undefined
        ? base.tools
        : { deny: [] };
  const rolesData: Record<string, unknown> = {
    roles,
    agents: agentMap,
    escalation: escalationValues,
  };
  if (tools) rolesData.tools = tools;

  // Validation order: the roles document, then each model ref, then the
  // default/escalation checks that the roles validator cannot express.
  const errors = validationErrors(
    deps.rolesSync.validateRolesData(rolesData, deps.agentNames)
  );
  if (errors.length > 0) {
    return fail(classifyValidationErrors(errors), errors.join("; "));
  }

  for (const roleName of roleNames) {
    const entry: unknown = roles[roleName];
    if (!isRecord(entry) || typeof entry.model !== "string") {
      return fail(
        "invalid_model",
        'role "' + roleName + '" model must be a string'
      );
    }
    const ref = entry.model;
    const parsed = deps.rolesSync.parseModelRef(ref);
    if (parsed === null) {
      return fail(
        "invalid_model",
        modelMessage(
          roleName,
          ref,
          "is not <provider>/<model>[#variant]"
        )
      );
    }
    if (!deps.providerIds.has(parsed.provider)) {
      return fail(
        "unknown_provider",
        modelMessage(
          roleName,
          ref,
          'names unknown provider "' + parsed.provider + '"'
        )
      );
    }
    const variant = parsed.variant;
    if (variant !== undefined && variant !== null) {
      const declared = deps.variants
        .get(parsed.provider)
        ?.get(parsed.model);
      if (declared !== undefined && !declared.has(variant)) {
        return fail(
          "unknown_variant",
          modelMessage(
            roleName,
            ref,
            'uses undeclared variant "' + variant + '"'
          )
        );
      }
    }
  }

  for (const entry of escalationValues) {
    if (typeof entry !== "string" || !hasRole(entry)) {
      return fail(
        "unknown_role",
        "escalation entry " +
          JSON.stringify(entry) +
          " is not a role in the spec"
      );
    }
  }
  const escalation = escalationValues as string[];

  let conversion: { profile: unknown; notes?: string[] };
  try {
    conversion = deps.rolesToProfile.convertProfile(
      name,
      rolesData,
      defaultAgent
    );
  } catch (error) {
    return fail("invalid_spec", "profile conversion failed: " + errorText(error));
  }

  const expansion = deps.rolesSync.buildExpansion(rolesData);
  const notes = [...(conversion.notes ?? []), ...derivedNotes];

  return {
    ok: true,
    rolesData,
    agentMap,
    defaultRole,
    escalation,
    rolesText: JSON.stringify(rolesData, null, 2) + "\n",
    overlayText: deps.rolesSync.renderOverlay(expansion),
    profileText: deps.rolesToProfile.renderProfileText(conversion.profile),
    notes,
  };
}
