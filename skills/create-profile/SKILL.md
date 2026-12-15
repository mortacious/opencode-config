---
name: create-profile
description: Use when creating, editing, or deleting an opencode profile under profiles/ via the profile tool or /profile - not for hand-editing the generated overlays.
---

# Create / edit / delete opencode profiles

A profile lives in `profiles/<name>/`. Three files are written together:

- `roles.json` - the authored source. Shape: `{"roles": {"<role>": {"model": "<provider>/<model>[#variant]", "description": "<one line>", "tags": [...]?}}, "agents": {"<agent>": "<role>"}, "escalation": ["<role>", ...], "tools": {"deny": ["<pattern>", ...]}}`.
- `opencode.jsonc` - the generated overlay OpenCode deep-merges on top of the base config.
- `profile.json` - the generated generic v1 profile.

`roles.json` is the only file you author. Never hand-edit `opencode.jsonc` or `profile.json`; both are regenerated from `roles.json` on every create/update. A profile ships only these three files - per-profile `agents/`, `skills/`, and `knowledge/` do not exist (those are repo-root or project-local).

## Lifecycle surface

- Agent tool `profile` (orchestrator only): `{action: create|update|remove, name, spec, base?, confirm?, force?}`. `spec` is the `roles.json` shape above (a `name` field may appear but must equal `name`); it is required for create and update. `create` optionally takes `base`; it defaults to the active profile when readable, else builds from scratch. `update` reads the current `roles.json` and applies the spec. `remove` requires `confirm: true` and takes `force` to remove a profile `.active-profile` still references.
- Command form, same pipeline, one-line reply starting `profile:`:
  - `/profile new <name> [--base <profile>] (<json> | --spec <path>)`
  - `/profile edit <name> (<json> | --spec <path>)`
  - `/profile rm <name> --yes [--force]`
  - `/profile list | current | set <name>` are unchanged.
- Guards: the spec is validated before anything is written, the name must be one safe path segment, `default` can never be removed, the last remaining profile cannot be removed, and a profile still referenced by `.active-profile` is refused without `force`.
- Failure is atomic: a rejected create leaves no directory, and a failed update restores the previous three files. Success returns `files`, `roles`, `defaultRole`, `agentMap`, `notes`, and `delta` when present.

## Workflow

1. Collect the brief before calling anything: profile name, base profile (create only), each role with its literal model and a one-line description, the default role, the escalation ladder, and `tools.deny`. Include the hidden `compaction` and `title` agents' target role when the user cares where summaries run (the shipped profiles map them to `tiny`).
2. For an edit, read `profiles/<name>/roles.json` first. The tool takes a complete spec, not a patch: apply the requested delta and carry every untouched role, agent, escalation entry, and deny pattern into the spec unchanged.
3. Resolve every model to a literal `<provider>/<model-key>[#variant]`, where the model key is registered under `provider.<name>.models` in `opencode.jsonc` (not the display name). When the host model catalog is available (the `models` tool), use it to resolve a vague intent like "the fast cheap one"; otherwise ask for exact ids. The repository validator is the final authority.
4. Derive the agent map and show it before you write: an explicit `agents` map in the spec wins; otherwise each agent carries the base's role when that role still exists, else falls back to the default role. New agents and any agent without a usable mapping land on the default role. List the resulting `agent -> role` pairs in the summary and let the user correct them.
5. For a delete, confirm the target in conversation first, then pass `confirm: true` (or `--yes`). Use `force: true` only after the user accepts that `.active-profile` still references it.
6. Call the tool (or the equivalent command) once. Do not call it speculatively and do not retry a rejected call without changing the input.
7. Verify: the three files exist under `profiles/<name>/`, `roles.json` matches the brief, and `node scripts/validate-config.mjs` passes. The user can then confirm with `/profile list`.
8. Report files written, role names, the default role, the agent map, and the tool's `notes` (and `delta` for an update).

## Finish

Creating or editing never switches the active profile and never commits. Editing the active profile takes effect on the next switch, or immediately with `/profile set <same-name>`; otherwise offer a switch as a separate step (a launched `OPENCODE_CONFIG` overlay wins, then `OC_PROFILE`, then the per-directory `.active-profile`, then the machine-wide fallback, then `default`). A name change is not supported: create the new name and remove the old one.

## Constraints

- ASCII only in all profile JSON and skill text.
- Never hand-edit a generated `opencode.jsonc` or `profile.json`; change the profile through the tool (create/update). The generated files are never edited.
- Never remove `default`, and never remove the last remaining profile.
