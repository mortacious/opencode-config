# opencode-role-dispatch

Role-based delegation, per-request role tables, and profile switching for
OpenCode. Roles are abstract names defined in profile data; this package
contains no provider or model ids.

## What it does

- **`delegate` tool**: resolves the active profile, selects a role, injects
  that role's model, and forwards to the host's native delegation tool. The
  wrapper's `prompt` object `{ text }` is unwrapped to the native prompt string
  before forwarding; the other native arguments (`agent`, `description`,
  `background`, `workdir`, `sessionID`, ...) pass through unchanged. The object
  shape keeps the call row compact:

  ```json
  { "agent": "build", "description": "do it", "prompt": { "text": "..." } }
  ```
- **Per-request role table**: appends a compact, model-free role table (default
  role first, optional escalation ladder) to each model request through the
  session context hook. It is capped at 1200 bytes.
- **Profile switching**: `roles.list`, `roles.current`, and `roles.use` over
  RPC, plus the `/roles` TUI command. A switch persists the active profile,
  points the default agent at the profile's default-role model, and migrates
  the directory's sessions.
- **Profile data is generic**: roles, descriptions, models, a default role,
  and an optional ladder live in `profiles/<name>/profile.json`.

## Install in a config repo

1. Put this directory at `plugin-src/role-dispatch` (or install the package
   from npm once published) and install its dependencies for the TUI half:
   `cd plugin-src/role-dispatch && npm install --no-audit --no-fund` (the
   server half is dependency-free; `install.sh` runs this too).
2. Create a profile store under `profiles/<name>/profile.json` (see the
   example below).
3. Register the server plugin in `opencode.jsonc`:

   ```jsonc
   {
     "plugins": [
       {
         "package": "./plugin-src/role-dispatch",
         "options": { "profilesDir": "profiles" }
       }
     ]
   }
   ```

4. If your host reads TUI plugin options from `cli.json`, the optional command
   name goes there; the default `roles` works with no entry. The exact wrapper
   follows your host version:

   ```jsonc
   {
     "plugins": {
       "role-dispatch.tui": { "command": "roles" }
     }
   }
   ```

5. Restart OpenCode and run `/roles`.

### Where profiles come from

The `profilesDir` option is resolved in this order:

1. the `profilesDir` option;
2. `ROLE_DISPATCH_PROFILES_DIR`;
3. `$XDG_CONFIG_HOME/opencode/profiles`;
4. `~/.config/opencode/profiles`.

A relative option such as `profiles` resolves against the config repo root
derived from the package location (`plugin-src/role-dispatch` -> two levels up)
when that directory contains `opencode.jsonc`. Without a config root, the
relative option falls back to the absolute chain above and logs one warning.
Standalone installs should use an absolute or `~/` path.

## One-role profile

```json
{
  "version": 1,
  "name": "solo",
  "roles": {
    "solo": {
      "description": "Does the work end to end.",
      "model": "provider/model"
    }
  },
  "defaultRole": "solo"
}
```

The full schema is in [docs/profile-v1.md](docs/profile-v1.md). Validate a file
or a directory without installing anything:

```bash
node bin/validate-profile.mjs profiles
node bin/validate-profile.mjs --quiet path/to/profile.json
node bin/validate-profile.mjs --json profiles
```

## Permissions

Grant `delegate` to agents that should delegate:

```yaml
permissions:
  - action: delegate
    resource: "*"
    effect: allow
```

The `delegate` permission is this tool's gate. On hosts whose native delegation
tool exposes no permission field (including the installed host), the wrapper's
internal native execute is not re-checked against `subagent`, so never grant
`delegate` to an agent whose `subagent` action is denied. Agents without the
`delegate` permission do not see or call the tool.

## `/roles`

- `/roles` opens the profile picker.
- `/roles list` and `/roles current` print text.
- `/roles use <name>` and `/roles <name>` switch directly.

The TUI command name defaults to `roles`; set `command` in the TUI plugin
options to change it. Avoid colliding with another plugin's slash command.

### `/roles` versus `/profile`

- `/roles` sets only the default agent's model and migrates the invoked
  directory's sessions. The invoking session is included when it lives in that
  directory; the TUI passes no separate session id. `/profile`
  (profile-switcher) applies the full overlay, including `title` and
  `compaction`. After an external `/roles` switch the sidebar shows the
  resolved profile, but non-default agent pins are not re-applied until a local
  apply.
- A switch writes both the invoking directory's record and the global
  fallback, so directories without their own record follow the latest
  selection.

### The `profile` plugin option

The `profile` plugin option, when set, outranks `OC_PROFILE` for this plugin
only. Other consumers (profile switcher/sidebar, bootstrap) do not see plugin
options and can disagree; prefer `OC_PROFILE` or the picker.

## Limitations

- A running session cannot switch model mid-turn. Role dispatch defers it and
  retries once when the session goes idle; a second failure is reported.
- If the host has no native delegation tool with a known id (`subagent` or
  `task`), the plugin logs once and registers a `delegate` tool that errors
  with the probed ids.
- A missing or invalid profile makes the role table fail soft (nothing is
  injected); `delegate` calls error with the resolution details so the failure
  is visible. Permission briefs and other plugins are unaffected.
- The TUI half needs a live check in the target host. The parser and
  formatters are unit-tested; picker, slash registration, and toasts are
  host-provided surfaces.
- A profile that has only `profile.json` (no `opencode.jsonc` overlay) is
  dispatchable via `/roles` but is not listed by the profile-switcher sidebar
  until the generic cut-over.

## Publishing

`private: true` is intentional: publishing is a user/org decision. Remove the
flag, review the `files` whitelist, and check the package name before packing.
