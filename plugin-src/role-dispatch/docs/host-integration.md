# Host integration

This page is for hosts and config repos embedding the package. The server half
registers the delegate tool, the context role table, and the roles RPC; the
optional TUI half adds `/roles`.

## Registration

Server plugin (`opencode.jsonc`):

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

TUI command (hosts that read TUI plugin options from `cli.json`; the default
`roles` needs no entry, and the exact wrapper follows the host version):

```jsonc
{
  "plugins": {
    "role-dispatch.tui": { "command": "roles" }
  }
}
```

`profilesDir` is optional. It resolves as: option > 
`ROLE_DISPATCH_PROFILES_DIR` > `$XDG_CONFIG_HOME/opencode/profiles` >
`~/.config/opencode/profiles`. A relative option resolves against the config
repo root derived from the package location when that root has
`opencode.jsonc`; otherwise the absolute chain applies and one warning is
logged. Standalone installs should use an absolute or `~/` path.

## RPC

The package registers the `roles` RPC definition with three methods:

- `roles.list` (input `{}`) -> `{ profiles: string[], active: string | null }`
- `roles.current` (input `{}`) -> `{ active: string | null, profile?: object }`
- `roles.use` (input `{ name: string }`) -> switch report:
  `{ name, profileName, agentUpdated, migrated, skipped, failed, errors }`

`agentUpdated` is `null` or `{ agent, model, source }`; `migrated`, `skipped`,
and `failed` are counts; `errors` is a list of strings. Errors are returned as
RPC errors (`role_error` for store/list failures, `switch_failed` for a refused
switch) with `{ message }` data.

## Hot-switch semantics

`roles.use`:

1. validates and loads the named profile, refusing unknown or invalid ones
  with the available names;
2. writes the active record for the location and the machine-wide record;
3. disposes the previous agent transform and registers a new one that sets the
  default agent's model to the profile's `defaultRole` model;
4. lists the sessions in the same directory and switches their models,
  skipping running sessions;
5. arms one one-shot `experimental.idle` retry for the busy set: the first idle
  event retries once, a failure is classified as stale (the session is gone)
  or failed, and a second idle event never retries again.

The default agent is resolved from session/agent-list data (an explicit
invoking session, then the single `mode: "primary"` agent, then the most recent
session in the location). There is no agent-default getter; the editor
`default(id)` method is a setter and is never probed.

Busy-retry outcomes update the in-memory report after the RPC response, so the
immediate response counts those sessions as skipped. The agent transform is
applied at setup too, so a fresh process starts on the active profile.

## Failure modes

- No native delegation tool id (`subagent` or `task`): one warning; the
  `delegate` tool is still registered and errors with the probed ids.
- Missing optional host APIs (`ctx.agent.transform`, `ctx.rpc.register`,
  `ctx.session.list`/`switchModel`): one warning each; only the affected
  feature is disabled and setup never throws.
- No active profile or an invalid profile: delegate calls and the role table
  fail soft; the rest of the plugin is unaffected.
- A relative `profilesDir` without a config root: the absolute chain is used
  and one warning is logged.

## Manual smoke checklist

1. Run the profile CLI over the store: every file prints `ok`.
2. Start a session and run `/roles list`; the profile names appear.
3. Run `/roles use <name>` and `/roles` (picker); a toast reports the switch.
4. Check that the default agent and a new session use the new model.
5. Call `delegate` with a role; the child uses the role's model.
6. Confirm only one role table appears in the system prompt.
7. Switch while a session is running; check the one idle retry and the report
  counts.
8. Restart; the active profile persists for the directory.
