# Style profile template

The generated `profile.<lang>.json` is the machine-readable source; the `.md`
next to it is the human draft to load before writing. Both are private and
gitignored. This file explains the sections and how to turn statistics into
usable rules without overfitting.

## Sections

- **Register**: who the prose is for, first-person and contraction habits.
- **Rhythm**: mean, median, and spread of sentence length; burstiness
  (stdev/mean); paragraph length. Prefer the range over a single target.
- **Lexicon**: recurring 3-5 word phrases from the samples. Evidence of habit,
  not a checklist to paste in.
- **Punctuation**: rates per 100 words for comma, semicolon, colon, dash,
  question, exclamation, and quotes.
- **Structure**: list lines, heading lines, and paragraphs per sample.
- **Openings and closings**: the first and last sentence of each sample, cut to
  12 words. The only sample sentences the profile may quote.
- **Examples**: the same short snippets, duplicated for quick reading. File
  names are removed on purpose.

## From numbers to rules

1. Read the md first. It is the shape of the voice; the JSON is the guardrail.
2. Turn each range into one sentence: "Sentences usually run 8-20 words with a
   few short punches; do not flatten them into a constant 15."
3. Treat the comma, contraction, and first-person rates as floors or ceilings,
   never as quotas to stuff.
4. Use list and heading shares to decide layout, not to pad the draft.
5. Use the opening and closing snippets as rhythm references only.

## Curation rules

- A profile is descriptive, not prescriptive. If a draft is clear and human but
  sits outside a threshold, the draft wins; note the drift instead of mangling
  the sentence.
- Never invent style facts that are not in the samples. If a section is empty,
  leave it empty rather than filling it with generic advice.
- Keep examples short and private. Never copy a whole paragraph from a sample,
  and never commit the profile or the samples.
- Rebuild only on an explicit refresh. Compare `samples_sha256` and `built_at`
  to tell whether the corpus changed since the last build.
- Language-specific profiles are separate. Do not merge an English and a German
  corpus into one voice.
