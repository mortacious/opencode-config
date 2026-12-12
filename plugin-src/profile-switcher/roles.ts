// profile-switcher: switch-time role sync.
//
// A role-managed profile (profiles/<name>/roles.json) has a GENERATED overlay:
// scripts/roles-sync.mjs renders profiles/<name>/opencode.jsonc from the
// authored {roles, agents, escalation, tools} mapping. A profile switch and a
// plain/OC_PROFILE launch must run that sync first, so the overlay they apply
// is never stale. The sync is skipped for profiles with no roles.json (legacy
// hand-written overlays). A switch refuses on failure (the caller persists
// nothing); a launch logs and applies the existing overlay because setup
// cannot abort it. Either way it runs BEFORE anything is persisted or applied.
//
// Cost: one dynamic import of a dependency-free ESM script (cached after the
// first switch) plus synchronous file IO - no child process, no event-loop
// blocking beyond that.
//
// Kept free of plugin imports so a plain-node test can import it directly.
//
// All files ASCII only.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface RolesSyncOutcome {
  // False when roles-sync rejected the profile or could not write the overlay.
  ok: boolean;
  // roles-sync's success line, or its error message when ok is false.
  output: string;
}

// The subset of scripts/roles-sync.mjs this module calls.
interface RolesSyncModule {
  syncProfile(
    rootDir: string,
    name: string
  ): { name: string; file: string; changed: boolean };
}

export interface RolesSyncOptions {
  // CONFIG_DIR: owns scripts/roles-sync.mjs, profiles/, and agents/ - the
  // root layout roles-sync expands.
  configDir: string;
  // Profile name (already validated by the caller).
  profile: string;
}

export async function syncProfileRoles(
  opts: RolesSyncOptions
): Promise<RolesSyncOutcome> {
  const rolesFile = join(
    opts.configDir,
    "profiles",
    opts.profile,
    "roles.json"
  );
  if (!existsSync(rolesFile)) {
    return { ok: true, output: "" };
  }
  const script = join(opts.configDir, "scripts", "roles-sync.mjs");
  try {
    const mod = (await import(
      pathToFileURL(script).href
    )) as unknown as RolesSyncModule;
    const result = mod.syncProfile(opts.configDir, opts.profile);
    return {
      ok: true,
      output:
        "roles-sync: profiles/" +
        opts.profile +
        "/opencode.jsonc " +
        (result.changed ? "regenerated" : "up to date"),
    };
  } catch (err) {
    return { ok: false, output: errorText(err) };
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export interface LaunchRoleSyncOptions {
  // CONFIG_DIR (owns scripts/roles-sync.mjs and profiles/).
  configDir: string;
  // Profile name (already validated by the caller).
  profile: string;
  // True when an OPENCODE_CONFIG overlay was launched: that overlay is already
  // merged into the base config, so nothing is regenerated.
  launchSuppressed: boolean;
  // Plugin logger; receives one warn line when the sync fails.
  log: (
    level: "warn",
    message: string,
    extra?: Record<string, unknown>
  ) => void;
}

// Regenerate the resolved profile's overlay before its first application on a
// plain or OC_PROFILE launch. A failed sync only logs: setup cannot abort the
// launch, so the existing overlay is applied as-is. Never writes
// .active-profile.
export async function syncLaunchRoleOverlay<T>(
  opts: LaunchRoleSyncOptions,
  apply: () => Promise<T>
): Promise<T> {
  if (!opts.launchSuppressed) {
    const result = await syncProfileRoles({
      configDir: opts.configDir,
      profile: opts.profile,
    });
    if (!result.ok) {
      opts.log(
        "warn",
        "launch role sync failed; applying the existing overlay",
        { profile: opts.profile, output: result.output }
      );
    }
  }
  return apply();
}
