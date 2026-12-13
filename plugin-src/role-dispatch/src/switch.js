// Server-side profile switching.
//
// switchProfile():
//   1. resolve the profiles directory and load <name>/profile.json, refusing
//      unknown or invalid profiles with the available names;
//   2. persist the selection for the location and the machine-wide record;
//   3. point the default agent at the profile's defaultRole model;
//   4. migrate the sessions in the same directory, skipping running ones and
//      arming one one-shot "experimental.idle" retry for the busy set;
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
// Busy sessions are retried exactly once when they next go idle. The retry
// updates the same report object in memory (migrated/failed/errors), but the
// immediate RPC response necessarily counts them as skipped; a caller that
// keeps the object sees the later update.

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
const idleRegistrations = new WeakMap();

function errorText(error) {
  return error && error.message ? error.message : String(error);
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

async function runningSessionIds(ctx) {
  if (!ctx || !ctx.session || typeof ctx.session.active !== "function") return new Set();
  try {
    const active = await ctx.session.active();
    const ids = new Set();
    if (active && typeof active === "object") {
      for (const [sessionID, state] of Object.entries(active)) {
        if (state === true || (state && state.type === "running")) ids.add(sessionID);
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

async function isStaleSession(ctx, sessionID) {
  if (!ctx || !ctx.session || typeof ctx.session.get !== "function") return false;
  try {
    await ctx.session.get({ sessionID });
    return false;
  } catch {
    return true;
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

async function releaseIdleRegistration(ctx, registration) {
  if (registration) {
    const tracked = idleRegistrations.get(ctx);
    if (tracked) {
      tracked.delete(registration);
      if (tracked.size === 0) idleRegistrations.delete(ctx);
    }
  }
  await disposeRegistration(registration);
}

async function armIdleRetry({ ctx, sessionIDs, model, report }) {
  if (!ctx || !ctx.session || typeof ctx.session.hook !== "function") {
    return { ok: false, reason: 'ctx.session.hook("experimental.idle") is unavailable' };
  }
  const pending = new Set(sessionIDs);
  let registration = null;

  const handler = async (event) => {
    const sessionID = event && typeof event.sessionID === "string" ? event.sessionID : "";
    if (!pending.has(sessionID)) return; // second idle event for the same session: no retry
    pending.delete(sessionID);
    try {
      await ctx.session.switchModel({ sessionID, model });
      report.migrated += 1;
    } catch (error) {
      if (await isStaleSession(ctx, sessionID)) {
        report.errors.push(
          'session "' + sessionID + '": stale on idle retry (' + errorText(error) + ")",
        );
      } else {
        report.failed += 1;
        report.errors.push(
          'session "' + sessionID + '": failed on idle retry (' + errorText(error) + ")",
        );
      }
    } finally {
      if (pending.size === 0) await releaseIdleRegistration(ctx, registration);
    }
  };

  try {
    registration = await ctx.session.hook("experimental.idle", handler);
  } catch (error) {
    return { ok: false, reason: "idle hook registration failed: " + errorText(error) };
  }
  if (registration) {
    const tracked = idleRegistrations.get(ctx) || new Set();
    tracked.add(registration);
    idleRegistrations.set(ctx, tracked);
  }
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
// `now` is accepted for callers that want deterministic timing; this path is
// event-driven (the one-shot idle retry), so no clock is read.
export async function switchProfile({
  ctx,
  options,
  name,
  locationDir,
  env,
  now,
  sessionID,
} = {}) {
  void now;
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

  if (location !== "") {
    writeActiveName({ profilesDir, locationDir: location, name: requested });
  }
  writeActiveName({ profilesDir, name: requested });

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

  const running = await runningSessionIds(ctx);
  const busy = [];
  for (const session of sessions) {
    const currentID = sessionIdOf(session);
    if (currentID === "") continue;
    if (running.has(currentID) || session.status === "running") {
      busy.push(currentID);
      report.skipped += 1;
      continue;
    }
    try {
      await ctx.session.switchModel({ sessionID: currentID, model: parsedModel });
      report.migrated += 1;
    } catch (error) {
      if (await isStaleSession(ctx, currentID)) {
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

  if (busy.length > 0) {
    const armed = await armIdleRetry({
      ctx,
      sessionIDs: busy,
      model: parsedModel,
      report,
    });
    if (!armed.ok) report.errors.push(armed.reason);
  }

  return report;
}

// Dispose the agent transform registration and any idle retry hooks owned by
// this plugin instance. Safe to call more than once.
export async function disposeSwitchState(ctx) {
  if (!ctx || typeof ctx !== "object") return;
  const idle = idleRegistrations.get(ctx);
  const idleList = idle ? [...idle] : [];
  idleRegistrations.delete(ctx);
  for (const registration of idleList) await disposeRegistration(registration);

  const agent = agentRegistrations.get(ctx);
  agentRegistrations.delete(ctx);
  await disposeRegistration(agent);
}
