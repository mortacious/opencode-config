---
description: Start or continue one round with the fixed advisor session, sending only the plan essentials
agent: orchestrator
---

Start or continue one advisor round. Do not start solving the problem yourself.

1. Pre-check the advisor configuration. Start from the tier table injected into this session's
   bootstrap context (its header names the active tier-managed profile); the advisor tier is
   optional. Use `opencode-profile current` if you need the active profile's name. When a file read
   is genuinely needed, read `~/.config/opencode/profiles/<active>/tiers.json`; when
   `XDG_CONFIG_HOME` is set, resolve the config dir with a shell command such as
   `cat "$XDG_CONFIG_HOME/opencode/profiles/<active>/tiers.json"` - a read tool does not expand
   `${...}`, so never pass that expression as a literal path. Never use a project-relative
   `profiles/...` path.
   - The table names a tier-managed profile whose `tiers.json` has no `advisor` tier or no
     `agents.advisor` mapping, or the tier's model is empty/unavailable: stop and tell the user the
     advisor is not configured for that profile (name it) and how to enable it.
   - The table lists an `advisor` tier with a non-empty model and the profile's `agents.advisor`
     mapping points the `advisor` agent to that tier: proceed with the round. Both are required; a
     tier without the mapping is not enough.
   - The active profile has no `tiers.json` (no table of its own is injected): resolve the advisor
     from `agents.advisor.model` in the config directory's `opencode.jsonc`
     (`~/.config/opencode/opencode.jsonc`, or `$XDG_CONFIG_HOME/opencode/opencode.jsonc` when
     `XDG_CONFIG_HOME` is set); if that pin is present and resolvable, proceed with the round,
     otherwise refuse with the guidance below.
   To enable the tier, edit that profile's `tiers.json`: add
   `"advisor": { "model": "<provider>/<model>" }` under `tiers` and `"advisor": "advisor"` under
   `agents`. Then run `opencode-profile switch <name>` (it syncs the overlay and applies the
   profile) or, from the config directory, `cd ~/.config/opencode && ./install.sh` (with
   `XDG_CONFIG_HOME` set: `cd "$XDG_CONFIG_HOME/opencode" && ./install.sh`), which regenerates the
   overlay but does not apply the model to the current session (it takes effect on the next launch
   or switch). A bare sync also only regenerates the overlay, so it likewise takes effect on the
   next launch or switch; run it from the config directory
   (`cd ~/.config/opencode && node scripts/tiers-sync.mjs --all`) rather than relying on the
   current working directory. Do not call `advisor_start` and do not create an advisor session on a
   refusal.
2. Summarize only the Plan, Open issues, Next step, and recent Decisions from your current context
   and `.plans/<branch>.md`. Keep it compact; never paste the full plan log or file contents.
3. Call `advisor_start` exactly once with the topic `$ARGUMENTS` (when empty, a short title derived
   from the decision) and the summary from step 2.
4. Tell the user the returned advisor session title and id, and that this fixed advisor session is
   their optional permanent advisor: the first creation may auto-focus, later rounds switch to it
   manually. It persists and can inform again at any point.
5. Do not solve the problem in this session. When the advisor informs you, the update arrives as a
   queued synthetic message; incorporate it into the plan and continue. The advisor can inform
   again later without ending its session.
