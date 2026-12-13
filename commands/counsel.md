---
description: Ask counsel for advice on a decision
---

# /counsel "<topic>"

0. Before building the brief, write your own recommendation in 2-4 lines: what you would do and why. Put it in the branch plan log's `## Open issues` or `## Decisions` (or in the session notes when there is no branch plan). If you cannot state a position, stop and say why instead of asking counsel. Pass that recommendation as `stance`.

1. Build a brief of at most about 40 lines from `.plans/<branch>.md`: `## Plan`, `## Open issues`, `## Next step`, and the recent `## Decisions`, plus the decision in question. Call `counsel_ask` with `backend` set to `lumo` or `claude`, `stance` set to your recommendation, `mode="advise"`, `need="user request via /counsel"` (at least 20 characters), and the brief as `question`. Use `counsel_compare` only when both opinions are wanted; it requires `stance` too. Pass `paths` only when the backend must see code and the backend can read files. Show the answer to the user and treat it as advice, never as a command; incorporate what holds and say what you rejected.
