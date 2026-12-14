// Server-side profile switching.
//
// switchProfile():
//   1. resolve the profiles directory and load <name>/profile.json, refusing
//      unknown or invalid profiles with the available names;
//   2. persist the selection for the location and the machine-wide record;
//   3. point the default agent at the profile's defaultRole model;
//   4. migrate the sessions in the same directory; a refused switch whose
//      session still exists is busy and gets one one-shot idle retry;
//   5. return a compact report.
//
// The host has no agent-default getter: the agent editor's default(id) is a
// setter, so probing an unknown ctx.agent.default as a getter could corrupt
// the default agent on a future host. The target agent is resolved from
// session and agent-list data, in order: an explicit invoking session id, the
// single mode:"primary" agent (the config's default agent), or the most
// recent session in the location. The chosen source is reported in
// agentUpdated.source.
//
// Busy sessions share one "experimental.idle" hook per ctx. Each session has
// one pending entry; a later switch for the same session replaces its model
// without arming a second hook. The retry migrates with the latest model once,
// then drops the entry; the hook is disposed when the map empties or the
// plugin unloads. The retry updates the report object in memory, so the
// immediate RPC response counts the session as skipped and a caller holding
// the object sees the later update.

import { Model } from "@opencode/plugin";

import { canonicalDirectory } from "./active-profile.js";
import {
  listProfiles,
  loadActiveProfile,
  loadProfile,
  resolvePluginProfilesDir,
  writeActiveName,
} from "./profile-store.js";

const agentRegistrations = new WeakMap();
// ctx -> { registration, sessions: Map<sessionID, { model, report }> }.
// One experimental.idle hook per ctx; entries are the pending busy sessions.
const idleRetries = new WeakMap();

function errorText(error) {
  return error && error.message ? error.message : String(error);
}

// One-line switch record: the console is the only server-side journal this
// plugin has, and a switch is the event worth tracing. Logging must never
// break a switch, so both helpers swallow console failures.
function logInfo(message) {
  try {
    console.info(message);
  } catch {
    // logging is best effort
  }
}

function logWarn(message) {
  try {
    console.warn(message);
  } catch {
    // logging is best effort
  }
}

function sessionIdOf(session) {
  if (!session || typeof session !== "object") return "";
  if (typeof session.id === "string" && session.id !== "") return session.id;
  if (typeof session.sessionID === "string" && session.sessionID !== "") {
    return session.sessionID;
  }
  return "";
}

function agentIdOf(agent) {
  if (typeof agent === "string") return agent;
  if (!agent || typeof agent !== "object") return "";
  if (typeof agent.id === "string" && agent.id !== "") return agent.id;
  if (typeof agent.name === "string" && agent.name !== "") return agent.name;
  return "";
}

function listedData(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && Array.isArray(value.data)) return value.data;
  return [];
}

function updatedAt(session) {
  const time = session && session.time && typeof session.time === "object" ? session.time : {};
  const values = [time.updated, time.created, session && session.updated];
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return 0;
}

async function locationSessions(ctx, locationDir) {
  if (!ctx || !ctx.session || typeof ctx.session.list !== "function") {
    throw new Error("ctx.session.list is unavailable");
  }
  const input = locationDir ? { directory: locationDir } : {};
  const sessions = listedData(await ctx.session.list(input)).filter((session) => {
    if (!session || typeof session !== "object") return false;
    if (sessionIdOf(session) === "") return false;
    const directory =
      session.location && typeof session.location.directory === "string"
        ? session.location.directory
        : "";
    if (locationDir === "" || directory === "") return true;
    return canonicalDirectory(directory) === canonicalDirectory(locationDir);
  });
  return sessions;
}

// Classify a refused switchModel: busy when the session still exists, stale
// when get rejects, failed when get is unavailable (cannot confirm either).
async function classifyRefusal(ctx, sessionID) {
  if (!ctx || !ctx.session || typeof ctx.session.get !== "function") return "failed";
  try {
    await ctx.session.get({ sessionID });
    return "busy";
  } catch {
    return "stale";
  }
}

async function resolveAgentTarget({ ctx, sessionID, sessions }) {
  if (sessionID && ctx && ctx.session && typeof ctx.session.get === "function") {
    try {
      const info = await ctx.session.get({ sessionID });
      if (info && typeof info.agent === "string" && info.agent !== "") {
        return { agent: info.agent, source: "session.get" };
      }
    } catch {
      // Fall through.
    }
  }

  if (ctx && ctx.agent && typeof ctx.agent.list === "function") {
    try {
      const agents = listedData(await ctx.agent.list());
      const primary = agents.filter((agent) => agent && agent.mode === "primary");
      if (primary.length === 1) {
        const agent = agentIdOf(primary[0]);
        if (agent !== "") return { agent, source: "agent.list-primary" };
      }
    } catch {
      // Fall through.
    }
  }

  const withAgent = (sessions || [])
    .filter((session) => session && typeof session.agent === "string" && session.agent !== "")
    .sort((left, right) => updatedAt(right) - updatedAt(left));
  if (withAgent.length > 0) {
    return { agent: withAgent[0].agent, source: "location-session" };
  }
  return null;
}

async function disposeRegistration(registration) {
  if (!registration || typeof registration.dispose !== "function") return;
  try {
    await registration.dispose();
  } catch {
    // Disposal is best effort.
  }
}

async function registerAgentModel(ctx, agent, model) {
  if (!ctx || !ctx.agent || typeof ctx.agent.transform !== "function") {
    return { ok: false, reason: "ctx.agent.transform is unavailable" };
  }
  let parsed;
  try {
    parsed = Model.Ref.parse(model);
  } catch (error) {
    return { ok: false, reason: "invalid model " + JSON.stringify(model) + ": " + errorText(error) };
  }

  const previous = agentRegistrations.get(ctx);
  if (previous) {
    await disposeRegistration(previous);
    agentRegistrations.delete(ctx);
  }

  let applied = false;
  let registration;
  try {
    registration = await ctx.agent.transform((editor) => {
      if (!editor || typeof editor.get !== "function" || typeof editor.update !== "function") {
        return;
      }
      if (!editor.get(agent)) return;
      editor.update(agent, (info) => {
        info.model = parsed;
      });
      applied = true;
    });
  } catch (error) {
    return { ok: false, reason: "agent transform failed: " + errorText(error) };
  }

  if (registration && typeof registration.dispose === "function") {
    agentRegistrations.set(ctx, registration);
  }
  return {
    ok: applied,
    agent,
    model,
    reason: applied ? undefined : "agent is not in the registry (transform will retry on replay)",
  };
}

async function handleIdleRetry(ctx, state, event) {
  const sessionID = event && typeof event.sessionID === "string" ? event.sessionID : "";
  const entry = state.sessions.get(sessionID);
  if (!entry) return; // unknown session or already retried: no-op
  state.sessions.delete(sessionID);
  try {
    await ctx.session.switchModel({ sessionID, model: entry.model });
    entry.report.migrated += 1;
  } catch (error) {
    const outcome = await classifyRefusal(ctx, sessionID);
    if (outcome === "stale") {
      entry.report.errors.push(
        'session "' + sessionID + '": stale on idle retry (' + errorText(error) + ")",
      );
    } else {
      entry.report.failed += 1;
      entry.report.errors.push(
        'session "' + sessionID + '": failed on idle retry (' + errorText(error) + ")",
      );
    }
  } finally {
    if (state.sessions.size === 0) {
      idleRetries.delete(ctx);
      await disposeRegistration(state.registration);
    }
  }
}

// Arm (or update) the one idle retry for a busy session. One hook serves every
// pending session for this ctx; a later switch for the same session replaces
// its stored model and report without registering a second hook.
async function armIdleRetry({ ctx, sessionID, model, report }) {
  if (!ctx || !ctx.session || typeof ctx.session.hook !== "function") {
    return { ok: false, reason: 'ctx.session.hook("experimental.idle") is unavailable' };
  }

  let state = idleRetries.get(ctx);
  if (state && state.sessions.has(sessionID)) {
    state.sessions.set(sessionID, { model, report });
    return { ok: true };
  }

  if (!state) {
    state = { registration: null, sessions: new Map() };
    const handler = (event) => handleIdleRetry(ctx, state, event);
    try {
      state.registration = await ctx.session.hook("experimental.idle", handler);
    } catch (error) {
      return { ok: false, reason: "idle hook registration failed: " + errorText(error) };
    }
    idleRetries.set(ctx, state);
  }
  state.sessions.set(sessionID, { model, report });
  return { ok: true };
}

// Load the active profile and apply its defaultRole model to the default
// agent. Used at plugin setup so a fresh process starts on the active profile.
// Returns {agent, model, source} or null; never throws.
export async function applyActiveProfileToAgent({ ctx, options, env, log } = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const environment = env && typeof env === "object" ? env : process.env;
  let profilesDir;
  try {
    profilesDir = resolvePluginProfilesDir({
      optionDir: opts.profilesDir,
      env: environment,
    });
  } catch (error) {
    if (typeof log === "function") log(errorText(error));
    return null;
  }
  const active = loadActiveProfile({
    profilesDir,
    optionProfile: opts.profile,
    locationDir: ctx && ctx.location ? ctx.location.directory : undefined,
    env: environment,
  });
  if (!active.ok) return null;
  const role = active.profile.defaultRole;
  const entry = active.profile.roles ? active.profile.roles[role] : undefined;
  const model = entry && typeof entry.model === "string" ? entry.model : "";
  if (model === "") return null;

  const target = await resolveAgentTarget({ ctx, sessions: [] });
  if (!target) return null;
  const updated = await registerAgentModel(ctx, target.agent, model);
  if (!updated.ok) return null;
  return { agent: target.agent, model, source: target.source };
}

// Switch the active profile for a location and the machine, then align the
// default agent and the location's sessions. Throws only for profile-store or
// argument failures; session and agent problems land in report.errors.
export async function switchProfile({
  ctx,
  options,
  name,
  locationDir,
  env,
  sessionID,
} = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const environment = env && typeof env === "object" ? env : process.env;
  const requested = typeof name === "string" ? name.trim() : "";
  if (requested === "") throw new Error("switchProfile: a profile name is required");

  const profilesDir = resolvePluginProfilesDir({
    optionDir: opts.profilesDir,
    env: environment,
  });
  const available = listProfiles(profilesDir);
  if (!available.includes(requested)) {
    throw new Error(
      'unknown profile "' +
        requested +
        '"; available profiles: ' +
        (available.length > 0 ? available.join(", ") : "(none)"),
    );
  }
  const loaded = loadProfile(profilesDir, requested);
  if (!loaded.ok) {
    throw new Error('invalid profile "' + requested + '": ' + loaded.errors.join("; "));
  }
  const profile = loaded.profile;
  const role = profile.defaultRole;
  const entry = profile.roles ? profile.roles[role] : undefined;
  const model = entry && typeof entry.model === "string" ? entry.model : "";
  if (model === "") {
    throw new Error(
      'profile "' + requested + '" has no usable model for default role "' + role + '"',
    );
  }
  let parsedModel;
  try {
    parsedModel = Model.Ref.parse(model);
  } catch (error) {
    throw new Error(
      'profile "' + requested + '" model "' + model + '" is invalid: ' + errorText(error),
    );
  }

  const location =
    typeof locationDir === "string" && locationDir !== ""
      ? locationDir
      : ctx && ctx.location && typeof ctx.location.directory === "string"
        ? ctx.location.directory
        : "";

  let statePath = "";
  try {
    // The dual write is intentional: the location record scopes the switch to
    // this directory, and the global record is the fallback for directories
    // without their own record.
    if (location !== "") {
      writeActiveName({ profilesDir, locationDir: location, name: requested });
    }
    const written = writeActiveName({ profilesDir, name: requested });
    statePath = written && typeof written.path === "string" ? written.path : "";
  } catch (error) {
    logWarn(
      "[role-dispatch] switch write failed for " +
        requested +
        " location=" +
        (location || "global") +
        ": " +
        errorText(error),
    );
    throw error;
  }
  logInfo(
    "[role-dispatch] switched " +
      requested +
      " location=" +
      (location || "global") +
      " state=" +
      statePath,
  );

  const report = {
    name: requested,
    profileName: profile.name,
    agentUpdated: null,
    migrated: 0,
    skipped: 0,
    failed: 0,
    errors: [],
  };

  let sessions = [];
  let listError = null;
  try {
    sessions = await locationSessions(ctx, location);
  } catch (error) {
    listError = error;
  }

  const target = await resolveAgentTarget({ ctx, sessionID, sessions });
  if (target) {
    const updated = await registerAgentModel(ctx, target.agent, model);
    if (updated.ok) {
      report.agentUpdated = {
        agent: target.agent,
        model,
        source: target.source,
      };
    } else {
      report.errors.push('agent "' + target.agent + '": ' + updated.reason);
    }
  } else {
    report.errors.push("no default agent found; agent model not updated");
  }

  if (listError) {
    report.errors.push("session list failed: " + errorText(listError));
    return report;
  }
  if (!ctx || !ctx.session || typeof ctx.session.switchModel !== "function") {
    report.errors.push("ctx.session.switchModel is unavailable; sessions not migrated");
    return report;
  }

  for (const session of sessions) {
    const currentID = sessionIdOf(session);
    if (currentID === "") continue;
    try {
      await ctx.session.switchModel({ sessionID: currentID, model: parsedModel });
      report.migrated += 1;
    } catch (error) {
      const outcome = await classifyRefusal(ctx, currentID);
      if (outcome === "busy") {
        report.skipped += 1;
        const armed = await armIdleRetry({
          ctx,
          sessionID: currentID,
          model: parsedModel,
          report,
        });
        if (!armed.ok) report.errors.push(armed.reason);
      } else if (outcome === "stale") {
        report.errors.push(
          'session "' + currentID + '": stale (' + errorText(error) + ")",
        );
      } else {
        report.failed += 1;
        report.errors.push(
          'session "' + currentID + '": failed (' + errorText(error) + ")",
        );
      }
    }
  }

  return report;
}

// Dispose the agent transform registration and the idle retry hook owned by
// this plugin instance. Safe to call more than once.
export async function disposeSwitchState(ctx) {
  if (!ctx || typeof ctx !== "object") return;
  const idle = idleRetries.get(ctx);
  idleRetries.delete(ctx);
  if (idle) await disposeRegistration(idle.registration);

  const agent = agentRegistrations.get(ctx);
  agentRegistrations.delete(ctx);
  await disposeRegistration(agent);
}
