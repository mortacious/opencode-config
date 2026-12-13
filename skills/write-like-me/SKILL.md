---
name: write-like-me
description: Use when writing or editing prose in the user's voice: build a persistent style profile from local samples, check drafts for AI tells, or rewrite toward the profile. Not for agent reports or code.
---

# Write Like Me

A locally taught writing style. Build a profile once, then reuse it unchanged.
Three modes: **build** the profile, **check** a draft, **rewrite** toward the
profile with a preservation gate.

## Lifecycle: taught once, reused forever

- The profile is a persistent artifact, not a per-use computation. `build` once
  (or on an explicit refresh) writes
  `~/.config/opencode/style/profile.<lang>.json` and `.md`; it stays there
  across sessions and projects.
- Every later `check` or `rewrite` loads the existing profile for the target
  text's language and reuses it unchanged. There is no automatic retraining and
  no silent fallback to a generic style.
- No profile for the target language means stop. Run the build command, or tell
  the user the exact command and wait. `check_style.py` exits 2 and prints it.
- Rebuild only when the user explicitly asks to refresh. Without `--force` the
  build refuses and shows the existing `built_at`, `profile_version`,
  `sample_count`, and `samples_sha256`; compare that hash to see whether the
  corpus changed.
- If the draft's language and the profile's language differ, do not apply the
  profile. Use `profile.<draft-lang>.json` if it exists, otherwise build it with
  `--lang <draft-lang>`.

## Privacy model

- Samples live in `~/.config/opencode/style/samples/` as `.md` or `.txt` files.
  Generated profiles live in `~/.config/opencode/style/`. The whole `style/`
  directory is gitignored and must never be committed.
- Never paste samples or whole profile examples into a repo, an issue, a commit,
  or a report. The scripts are stdlib only and never use the network.
- The profile quotes only short snippets (12 words or less): edge snippets such
  as characteristic openings and closings, and recurring 3-5 word phrases.
  Never copy other sentences verbatim from the samples.

## Register rule

Use this skill for user-facing prose only: docs, READMEs, emails, messages the
user sends, release notes written for people.

Do not use it for agent-to-agent reports, plan logs, code comments, terse status
lines, commit messages, or code. Those have their own conventions; the user's
prose voice does not belong there.

## Mode 1: Build (once, or an explicit refresh)

1. Ask the user to put their own texts in
   `~/.config/opencode/style/samples/` (one `.md` or `.txt` per text). More
   samples from the same register beat a few long ones.
2. Run:

   ```bash
   python3 -B ~/.config/opencode/skills/write-like-me/scripts/build_profile.py
   ```

   Options: `--samples DIR`, `--out DIR`, `--lang auto|en|de`, `--force`.
3. The build detects the language per file, aggregates the same metrics as the
   scanner plus recurring 3-5 word phrases and characteristic openings and
   closings, and writes the JSON plus a human-readable draft.
4. It creates missing directories and prints where to drop texts when the
   samples directory is empty. Never write a generic fallback profile.
5. Refresh only on request: `--force` overwrites; without it the command fails
   and prints the existing metadata.

## Mode 2: Check (no rewrite)

1. Detect the target language and pick
   `~/.config/opencode/style/profile.<lang>.json`. If it does not exist, stop
   and print the build command. Do not substitute another language's profile.
2. Raw metrics and AI tells:

   ```bash
   python3 -B ~/.config/opencode/skills/write-like-me/scripts/style_scan.py <file|-> [--json]
   ```

3. Comparison against the taught profile:

   ```bash
   python3 -B ~/.config/opencode/skills/write-like-me/scripts/check_style.py \
     ~/.config/opencode/style/profile.<lang>.json <file|-> [--lang en|de]
   ```

   Exit 0 fits, 1 clearly off, 2 missing or mismatched profile. The output lists
   each deviation with a concrete line example and every AI tell with examples.
4. Report findings concretely. Do not rewrite unless the user asked for mode 3.

## Mode 3: Rewrite toward the profile

Follow this order exactly; style never outranks facts.

1. **Profile**: read `profile.<lang>.md` in full first, then the JSON thresholds.
   The markdown carries the rhythm, lexicon, punctuation, structure, and edge
   habits; the JSON carries the numbers and the corpus hash. Reuse them as-is.
2. **Draft**: rewrite the target text in the target language. Reproduce the
   user's patterns instead of describing them; do not translate the profile or
   force its lexicon into every sentence.
3. **Style check**: run `check_style.py`. Fix strong deviations and AI tells,
   then run it again.
4. **Preservation gate**: run

   ```bash
   python3 -B ~/.config/opencode/skills/write-like-me/scripts/validate_preservation.py \
     <original> <rewritten>
   ```

   It extracts numbers, percentages, currency, dates, URLs, emails, quoted
   strings, capitalized multiword names, and negations. Exit 0 is required. Any
   missing original item means fail: restore the fact, then re-run the style
   check because the edit can disturb rhythm.
5. **Rubric**: score with `references/rubric.md`. The preservation gate is
   pass/fail first; voice is 40 points and fails below 32. Do not deliver a draft
   that misses either gate.

## Language matching

The scanner detects `en` and `de` by stopword ratio. Build one profile per
language; never apply an English profile to German text or the reverse. For short
or mixed drafts, trust the detected language only if the text is clearly in it;
otherwise ask the user which profile to use.

## Pitfalls

- Do not copy sample sentences verbatim. Only the short quoted edge snippets in
  the profile may appear, and even those stay private.
- Never commit, upload, or paste `style/`, its samples, or a generated profile.
- A profile is descriptive, not prescriptive: thresholds are guardrails, not
  rules to satisfy by stuffing phrases.
- Do not silently rebuild to make a check pass. Rebuild only on explicit refresh.
- Do not drop numbers, names, dates, or negations to improve style. Preservation
  fails the whole draft.
- The scripts use only the Python standard library; do not add dependencies.

## Files

- `scripts/style_scan.py`: metrics and AI-tell flags.
- `scripts/build_profile.py`: builds the persistent profile.
- `scripts/check_style.py`: profile comparison and the no-profile gate.
- `scripts/validate_preservation.py`: fact/name/negation preservation gate.
- `references/ai-tells.md`: curated tells and fixes, English and German.
- `references/profile-template.md`: profile sections and how to curate stats.
- `references/rubric.md`: 40-point voice rubric with preservation gate.

## Development

Run the stdlib tests (no network, no bytecode written):

```bash
python3 -B -m unittest discover -s skills/write-like-me/test -v
```

Inspired by theclaymethod/unslop scanner and preservation approach; this is an
independent implementation with its own lists and logic. No code or text was
copied, and nothing is vendored.
