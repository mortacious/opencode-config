// profile-switcher: profile generation core and profile lifecycle operations.
//
// The generation half is pure. Given a profile spec and (optionally) the roles
// data of the base profile it derives the authored roles.json data, validates
// it with the same helpers the repo scripts use, and renders the three texts a
// profile owns:
//
//   roles.json     authored mapping (roles, agents, escalation, tools)
//   opencode.jsonc GENERATED overlay from roles-sync.mjs
//   profile.json   generic v1 profile from roles-to-profile.mjs
//
// The lifecycle half (createProfile, updateProfile, removeProfile) persists
// those texts atomically under the injected profilesDir only, plus a private
// snapshot directory under os.tmpdir() while an update is in flight. It never
// imports scripts/, never reads process.cwd or the environment at module load,
// and never writes the active-profile marker or touches the switch machinery.
// Callers pass the resolved catalog (agent names, provider ids, declared
// variants) and the active-profile references in env.
//
// All files ASCII only.

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isSafeProfileName } from "../shared/active-profile.js";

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

// ---------------------------------------------------------------------------
// Lifecycle operations: create, update, remove
// ---------------------------------------------------------------------------

export type LifecycleEnv = {
  configDir: string;
  profilesDir: string;
  defaultAgent: string;
  agentNames: Set<string>;
  providerIds: Set<string>;
  variants: Map<string, Map<string, Set<string>>>;
  rolesSync: BuildDeps["rolesSync"];
  rolesToProfile: BuildDeps["rolesToProfile"];
  activeName: string | null;
  references: {
    global: string | null;
    locations: Array<{ directory: string; name: string }>;
  };
};

export type LifecycleSuccess = {
  ok: true;
  action: "create" | "update" | "remove";
  name: string;
  files: string[];
  notes: string[];
  delta?: string[];
  references?: string[];
  roles: string[];
  defaultRole?: string;
  agentMap?: Record<string, string>;
  escalation?: string[];
  base?: string;
};

export type LifecycleErr = {
  ok: false;
  code:
    | "invalid_spec"
    | "invalid_name"
    | "unsafe_name"
    | "exists"
    | "unknown_profile"
    | "unknown_base"
    | "protected"
    | "not_confirmed"
    | "last_profile"
    | "referenced"
    | "write_failed"
    | "rollback_failed";
  message: string;
};

export type LifecycleResult = LifecycleSuccess | LifecycleErr;

type RolesFileResult =
  | { ok: true; data: PlainRecord }
  | { ok: false; message: string };

function lifecycleFail(
  code: LifecycleErr["code"],
  message: string
): LifecycleErr {
  return { ok: false, code, message };
}

function buildDeps(env: LifecycleEnv): BuildDeps {
  return {
    rolesSync: env.rolesSync,
    rolesToProfile: env.rolesToProfile,
    agentNames: env.agentNames,
    providerIds: env.providerIds,
    variants: env.variants,
  };
}

function profileDirectory(env: LifecycleEnv, name: string): string {
  return join(env.profilesDir, name);
}

function isDirectoryAt(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFileAt(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// The store-wide safety rule: one safe path segment, not "." or "..". The
// invalid_name/unsafe_name split only classifies the shared rule's refusals.
function nameError(name: unknown): LifecycleErr | null {
  if (typeof name !== "string" || name.length === 0) {
    return lifecycleFail(
      "invalid_name",
      "profile name must be a non-empty string"
    );
  }
  if (!isSafeProfileName(name)) {
    return lifecycleFail(
      "unsafe_name",
      "profile name " +
        JSON.stringify(name) +
        " must be a single, safe path segment"
    );
  }
  return null;
}

function specNameError(spec: unknown, name: string): LifecycleErr | null {
  if (!isRecord(spec)) {
    return lifecycleFail("invalid_spec", "spec must be an object");
  }
  if (spec.name !== undefined && spec.name !== name) {
    return lifecycleFail(
      "invalid_spec",
      "spec.name " +
        JSON.stringify(spec.name) +
        " must equal profile name " +
        JSON.stringify(name)
    );
  }
  return null;
}

function readRolesFile(env: LifecycleEnv, name: string): RolesFileResult {
  const file = join(profileDirectory(env, name), "roles.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {
      ok: false,
      message: 'profile "' + name + '" has no readable roles.json',
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return {
      ok: false,
      message: 'profile "' + name + '" roles.json is not valid JSON',
    };
  }
  if (!isRecord(data)) {
    return {
      ok: false,
      message: 'profile "' + name + '" roles.json is not an object',
    };
  }
  return { ok: true, data };
}

function nonAscii(text: string): boolean {
  return /[^\x00-\x7f]/.test(text);
}

let tempSequence = 0;

// Write a sibling temp file, then rename it over the target. A failed rename
// removes the temp file so the profile directory keeps no litter.
function atomicWrite(file: string, text: string): void {
  const temp =
    file + ".tmp." + process.pid + "." + Date.now() + "." + tempSequence;
  tempSequence += 1;
  try {
    writeFileSync(temp, text, { encoding: "utf8" });
    renameSync(temp, file);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // best effort
    }
    throw error;
  }
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (
      !Array.isArray(left) ||
      !Array.isArray(right) ||
      left.length !== right.length
    ) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!deepEqual(left[index], right[index])) {
        return false;
      }
    }
    return true;
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) {
      return false;
    }
    for (const key of leftKeys) {
      if (!hasOwn(right, key) || !deepEqual(left[key], right[key])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function asRecord(value: unknown): PlainRecord {
  return isRecord(value) ? value : {};
}

// Re-read the three files and prove roles.json has no overlay drift and that
// profile.json deep-equals the conversion of the stored roles data.
function verifyArtifacts(
  directory: string,
  name: string,
  defaultAgent: string,
  built: BuildOk,
  deps: BuildDeps
): string | null {
  const rolesFile = join(directory, "roles.json");
  const overlayFile = join(directory, "opencode.jsonc");
  const profileFile = join(directory, "profile.json");

  let rolesText: string;
  try {
    rolesText = readFileSync(rolesFile, "utf8");
  } catch (error) {
    return "roles.json is unreadable: " + errorText(error);
  }
  if (rolesText !== built.rolesText) {
    return "roles.json does not match the generated text";
  }
  let rolesData: unknown;
  try {
    rolesData = JSON.parse(rolesText);
  } catch (error) {
    return "roles.json is not valid JSON after writing: " + errorText(error);
  }
  if (!isRecord(rolesData)) {
    return "roles.json is not an object after writing";
  }

  let overlayText: string;
  try {
    overlayText = readFileSync(overlayFile, "utf8");
  } catch (error) {
    return "opencode.jsonc is unreadable: " + errorText(error);
  }
  let expectedOverlay: string;
  try {
    expectedOverlay = deps.rolesSync.renderOverlay(
      deps.rolesSync.buildExpansion(rolesData)
    );
  } catch (error) {
    return "overlay regeneration failed: " + errorText(error);
  }
  if (overlayText !== expectedOverlay) {
    return "opencode.jsonc drifted from roles.json";
  }

  let profileText: string;
  try {
    profileText = readFileSync(profileFile, "utf8");
  } catch (error) {
    return "profile.json is unreadable: " + errorText(error);
  }
  if (profileText !== built.profileText) {
    return "profile.json does not match the rendered text";
  }
  let profile: unknown;
  try {
    profile = JSON.parse(profileText);
  } catch (error) {
    return "profile.json is not valid JSON after writing: " + errorText(error);
  }
  let conversion: { profile: unknown };
  try {
    conversion = deps.rolesToProfile.convertProfile(
      name,
      rolesData,
      defaultAgent
    );
  } catch (error) {
    return "profile conversion failed while verifying: " + errorText(error);
  }
  if (!deepEqual(profile, conversion.profile)) {
    return "profile.json does not match the conversion";
  }
  return null;
}

function roleNames(rolesData: PlainRecord): string[] {
  return isRecord(rolesData.roles) ? Object.keys(rolesData.roles) : [];
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function textList(values: string[]): string {
  return values.length === 0 ? "none" : values.join(", ");
}

// Compact, human-readable changes between the pre-write roles data and the
// newly built artifacts.
function deltaLines(
  baseData: PlainRecord | null,
  built: BuildOk,
  defaultAgent: string
): string[] {
  const lines: string[] = [];
  const baseRoles = baseData !== null ? asRecord(baseData.roles) : {};
  const nextRoles = asRecord(built.rolesData.roles);

  for (const roleName of Object.keys(nextRoles)) {
    if (!hasOwn(baseRoles, roleName)) {
      lines.push('role + "' + roleName + '"');
    }
  }
  for (const roleName of Object.keys(baseRoles)) {
    if (!hasOwn(nextRoles, roleName)) {
      lines.push('role - "' + roleName + '"');
    }
  }
  for (const roleName of Object.keys(nextRoles)) {
    if (!hasOwn(baseRoles, roleName)) {
      continue;
    }
    const before = asRecord(baseRoles[roleName]);
    const after = asRecord(nextRoles[roleName]);
    if (!deepEqual(before.model, after.model)) {
      lines.push('role ~ "' + roleName + '" model');
    }
    if (!deepEqual(before.description, after.description)) {
      lines.push('role ~ "' + roleName + '" description');
    }
    if (!deepEqual(before.tags, after.tags)) {
      lines.push('role ~ "' + roleName + '" tags');
    }
  }

  const baseAgents = baseData !== null ? asRecord(baseData.agents) : {};
  const previousDefault =
    typeof baseAgents[defaultAgent] === "string"
      ? (baseAgents[defaultAgent] as string)
      : "none";
  if (previousDefault !== built.defaultRole) {
    lines.push("defaultRole " + previousDefault + " -> " + built.defaultRole);
  }

  const baseEscalation =
    baseData !== null ? stringList(baseData.escalation) : [];
  if (!deepEqual(baseEscalation, built.escalation)) {
    lines.push(
      "escalation " +
        textList(baseEscalation) +
        " -> " +
        textList(built.escalation)
    );
  }

  const nextAgents = built.agentMap;
  const agentOrder = Object.keys(baseAgents);
  for (const agentName of Object.keys(nextAgents)) {
    if (!agentOrder.includes(agentName)) {
      agentOrder.push(agentName);
    }
  }
  for (const agentName of agentOrder) {
    const before =
      typeof baseAgents[agentName] === "string"
        ? (baseAgents[agentName] as string)
        : "none";
    const after = hasOwn(nextAgents, agentName)
      ? nextAgents[agentName]
      : "none";
    if (before !== after) {
      lines.push("agent " + agentName + ": " + before + " -> " + after);
    }
  }

  const baseTools = baseData !== null ? asRecord(baseData.tools) : {};
  const nextTools = asRecord(built.rolesData.tools);
  const baseDeny = stringList(baseTools.deny);
  const nextDeny = stringList(nextTools.deny);
  if (!deepEqual(baseDeny, nextDeny)) {
    lines.push(
      "tools.deny " + textList(baseDeny) + " -> " + textList(nextDeny)
    );
  }

  return lines;
}

export async function createProfile(
  args: { name: string; spec: ProfileSpec; base?: string },
  env: LifecycleEnv
): Promise<LifecycleResult> {
  if (!isRecord(args)) {
    return lifecycleFail(
      "invalid_spec",
      "createProfile arguments must be an object"
    );
  }
  const nameIssue = nameError(args.name);
  if (nameIssue !== null) {
    return nameIssue;
  }
  const name = args.name;
  const specIssue = specNameError(args.spec, name);
  if (specIssue !== null) {
    return specIssue;
  }

  const directory = profileDirectory(env, name);
  if (existsSync(directory)) {
    return lifecycleFail(
      "exists",
      'profile "' + name + '" already exists'
    );
  }

  let baseName: string | undefined;
  let baseData: PlainRecord | null = null;
  const notes: string[] = [];
  if (args.base !== undefined) {
    if (typeof args.base !== "string" || !isSafeProfileName(args.base)) {
      return lifecycleFail(
        "unknown_base",
        "base profile " + JSON.stringify(args.base) + " does not exist"
      );
    }
    const loaded = readRolesFile(env, args.base);
    if (!loaded.ok) {
      return lifecycleFail("unknown_base", loaded.message);
    }
    baseName = args.base;
    baseData = loaded.data;
  } else {
    const implicit = env.activeName !== null ? env.activeName : "default";
    const loaded = readRolesFile(env, implicit);
    if (loaded.ok) {
      baseName = implicit;
      baseData = loaded.data;
    } else {
      notes.push(
        'implicit base profile "' +
          implicit +
          '" has no readable roles.json; built from scratch'
      );
    }
  }

  const deps = buildDeps(env);
  const built = buildArtifacts(
    {
      name,
      spec: args.spec,
      baseRolesData: baseData,
      defaultAgent: env.defaultAgent,
    },
    deps
  );
  if (!built.ok) {
    return lifecycleFail("invalid_spec", built.message);
  }
  if (nonAscii(built.rolesText)) {
    return lifecycleFail(
      "invalid_spec",
      "generated roles.json text is not ASCII"
    );
  }
  if (nonAscii(built.overlayText)) {
    return lifecycleFail(
      "invalid_spec",
      "generated opencode.jsonc text is not ASCII"
    );
  }
  if (nonAscii(built.profileText)) {
    return lifecycleFail(
      "invalid_spec",
      "generated profile.json text is not ASCII"
    );
  }

  const rolesFile = join(directory, "roles.json");
  const overlayFile = join(directory, "opencode.jsonc");
  const profileFile = join(directory, "profile.json");
  const files = [rolesFile, overlayFile, profileFile];

  try {
    mkdirSync(directory, { recursive: true });
    atomicWrite(rolesFile, built.rolesText);
    atomicWrite(overlayFile, built.overlayText);
    atomicWrite(profileFile, built.profileText);
    const issue = verifyArtifacts(
      directory,
      name,
      env.defaultAgent,
      built,
      deps
    );
    if (issue !== null) {
      throw new Error(issue);
    }
  } catch (error) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // best effort: only the directory this call created is removed
    }
    return lifecycleFail(
      "write_failed",
      'could not create profile "' + name + '": ' + errorText(error)
    );
  }

  return {
    ok: true,
    action: "create",
    name,
    files,
    notes,
    roles: roleNames(built.rolesData),
    defaultRole: built.defaultRole,
    agentMap: built.agentMap,
    escalation: built.escalation,
    ...(baseName !== undefined ? { base: baseName } : {}),
  };
}

export async function updateProfile(
  args: { name: string; spec: ProfileSpec },
  env: LifecycleEnv
): Promise<LifecycleResult> {
  if (!isRecord(args)) {
    return lifecycleFail(
      "invalid_spec",
      "updateProfile arguments must be an object"
    );
  }
  const nameIssue = nameError(args.name);
  if (nameIssue !== null) {
    return nameIssue;
  }
  const name = args.name;
  const specIssue = specNameError(args.spec, name);
  if (specIssue !== null) {
    return specIssue;
  }

  const directory = profileDirectory(env, name);
  if (!isDirectoryAt(directory)) {
    return lifecycleFail(
      "unknown_profile",
      'unknown profile "' + name + '"'
    );
  }

  const rolesFile = join(directory, "roles.json");
  let baseData: PlainRecord | null = null;
  if (existsSync(rolesFile)) {
    const loaded = readRolesFile(env, name);
    if (!loaded.ok) {
      return lifecycleFail(
        "invalid_spec",
        loaded.message + "; cannot use it as the update base"
      );
    }
    baseData = loaded.data;
  }

  const deps = buildDeps(env);
  const built = buildArtifacts(
    {
      name,
      spec: args.spec,
      baseRolesData: baseData,
      defaultAgent: env.defaultAgent,
    },
    deps
  );
  if (!built.ok) {
    return lifecycleFail("invalid_spec", built.message);
  }
  if (nonAscii(built.rolesText)) {
    return lifecycleFail(
      "invalid_spec",
      "generated roles.json text is not ASCII"
    );
  }
  if (nonAscii(built.overlayText)) {
    return lifecycleFail(
      "invalid_spec",
      "generated opencode.jsonc text is not ASCII"
    );
  }
  if (nonAscii(built.profileText)) {
    return lifecycleFail(
      "invalid_spec",
      "generated profile.json text is not ASCII"
    );
  }

  const delta = deltaLines(baseData, built, env.defaultAgent);
  const notes = [...built.notes];
  if (env.activeName === name) {
    notes.push(
      "active profile: the change applies on the next switch or a same-name /profile set"
    );
  }

  const overlayFile = join(directory, "opencode.jsonc");
  const profileFile = join(directory, "profile.json");
  const files = [rolesFile, overlayFile, profileFile];

  let snapshotRoot: string;
  try {
    snapshotRoot = mkdtempSync(join(tmpdir(), "profile-lifecycle-snapshot-"));
  } catch (error) {
    return lifecycleFail(
      "write_failed",
      'could not snapshot profile "' + name + '": ' + errorText(error)
    );
  }
  const snapshot = join(snapshotRoot, "profile");
  try {
    cpSync(directory, snapshot, { recursive: true });
  } catch (error) {
    try {
      rmSync(snapshotRoot, { recursive: true, force: true });
    } catch {
      // best effort
    }
    return lifecycleFail(
      "write_failed",
      'could not snapshot profile "' + name + '": ' + errorText(error)
    );
  }

  try {
    atomicWrite(rolesFile, built.rolesText);
    atomicWrite(overlayFile, built.overlayText);
    atomicWrite(profileFile, built.profileText);
    const issue = verifyArtifacts(
      directory,
      name,
      env.defaultAgent,
      built,
      deps
    );
    if (issue !== null) {
      throw new Error(issue);
    }
  } catch (error) {
    const writeMessage = errorText(error);
    try {
      rmSync(directory, { recursive: true, force: true });
      cpSync(snapshot, directory, { recursive: true });
    } catch (rollbackError) {
      return lifecycleFail(
        "rollback_failed",
        'could not update profile "' +
          name +
          '": ' +
          writeMessage +
          "; rollback failed: " +
          errorText(rollbackError)
      );
    }
    return lifecycleFail(
      "write_failed",
      'could not update profile "' + name + '": ' + writeMessage
    );
  } finally {
    try {
      rmSync(snapshotRoot, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }

  return {
    ok: true,
    action: "update",
    name,
    files,
    notes,
    delta,
    roles: roleNames(built.rolesData),
    defaultRole: built.defaultRole,
    agentMap: built.agentMap,
    escalation: built.escalation,
  };
}

function countProfiles(profilesDir: string): number {
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = readdirSync(profilesDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (isFileAt(join(profilesDir, entry.name, "profile.json"))) {
      count += 1;
    }
  }
  return count;
}

function staleReferences(
  references: LifecycleEnv["references"],
  name: string
): string[] {
  if (!isRecord(references)) {
    return [];
  }
  const sources: string[] = [];
  if (references.global === name) {
    sources.push("global");
  }
  const locations = Array.isArray(references.locations)
    ? references.locations
    : [];
  for (const location of locations) {
    if (isRecord(location) && location.name === name) {
      sources.push("location:" + String(location.directory));
    }
  }
  return sources;
}

export async function removeProfile(
  args: { name: string; confirm?: boolean; force?: boolean },
  env: LifecycleEnv
): Promise<LifecycleResult> {
  if (!isRecord(args)) {
    return lifecycleFail(
      "invalid_spec",
      "removeProfile arguments must be an object"
    );
  }
  const nameIssue = nameError(args.name);
  if (nameIssue !== null) {
    return nameIssue;
  }
  const name = args.name;
  if (name === "default") {
    return lifecycleFail(
      "protected",
      'profile "default" is protected and cannot be removed'
    );
  }
  if (args.confirm !== true) {
    return lifecycleFail(
      "not_confirmed",
      'removing profile "' + name + '" requires confirm: true'
    );
  }

  const directory = profileDirectory(env, name);
  if (!isDirectoryAt(directory)) {
    return lifecycleFail(
      "unknown_profile",
      'unknown profile "' + name + '"'
    );
  }
  const hasProfileJson = isFileAt(join(directory, "profile.json"));
  if (hasProfileJson && countProfiles(env.profilesDir) <= 1) {
    return lifecycleFail(
      "last_profile",
      'profile "' + name + '" is the last profile with a profile.json'
    );
  }

  const references = staleReferences(env.references, name);
  if (references.length > 0 && args.force !== true) {
    return lifecycleFail(
      "referenced",
      'profile "' +
        name +
        '" is still referenced by: ' +
        references.join(", ") +
        "; pass force: true to remove it anyway"
    );
  }

  const files = ["roles.json", "opencode.jsonc", "profile.json"]
    .map((file) => join(directory, file))
    .filter((file) => isFileAt(file));
  try {
    rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    return lifecycleFail(
      "write_failed",
      'could not remove profile "' + name + '": ' + errorText(error)
    );
  }

  const notes =
    references.length > 0
      ? ["stale .active-profile reference(s) remain: " + references.join(", ")]
      : [];
  return {
    ok: true,
    action: "remove",
    name,
    files,
    notes,
    references,
    roles: [],
  };
}
