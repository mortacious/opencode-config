# Rewrite rubric (40 points)

Score the voice out of 40 after the preservation gate. Fail below 32, and fail
the whole draft regardless of voice score if the preservation gate misses even
one original item. Use concrete evidence from the draft, not impressions.

## Gate 0: preservation (pass/fail, no points)

- Numbers, percentages, currency, dates, URLs, and emails unchanged.
- Quoted strings unchanged.
- Capitalized multiword names unchanged.
- Negations and hedges unchanged (not, never, no, none, cannot, without, kein,
  nicht, nie, ohne).
- Run `validate_preservation.py`; exit 0 is required.
- Any miss: restore the item and re-run style checks. Do not score until pass.

## Voice (40 points)

| Dimension | Points | What earns full marks |
| --- | --- | --- |
| Rhythm | 8 | Sentence length and burstiness sit inside the profile range; short punches and longer sentences alternate naturally. |
| Lexicon | 8 | Word choice and recurring phrases sound like the samples without pasted catchphrases; no AI vocabulary. |
| Punctuation | 6 | Comma, semicolon, colon, dash, question, and quote rates match the profile; punctuation serves clarity. |
| Structure | 6 | Paragraph shape, list use, and heading density match the habits; layout follows the content. |
| Openings and closings | 6 | First and last lines have the profile's edge habits; no summary sandwich, no throat-clearing. |
| Register fit | 6 | The voice fits this audience and occasion; formality, first person, and contractions match the samples. |

## Scoring

- 36-40: deliver; the draft reads like the user on a good day.
- 32-35: deliver after fixing the weakest dimension; note what was adjusted.
- Below 32: revise and rescore; do not deliver.
- Any preservation miss: fail, restore, rescore. Style never outranks facts.

## Evidence rule

For each dimension, cite one line or one measurement from the draft and the
matching profile fact. "Sounds good" is not a score. If the profile has no
evidence for a dimension, do not invent it; score conservatively.
