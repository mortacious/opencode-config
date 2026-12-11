---
description: Ask counsel for advice on a decision
---

# /counsel "<topic>"

Build a brief of at most about 40 lines from `.plans/<branch>.md`: `## Plan`, `## Open issues`, `## Next step`, and the recent `## Decisions`, plus the decision in question. Call `counsel_ask` with `backend` set to `lumo` or `claude`, `mode="advise"`, `need="user request via /counsel"` (at least 20 characters), and the brief as `question`. Use `counsel_compare` only when both opinions are wanted. Pass `paths` only when the backend must see code and the backend can read files. Show the answer to the user and treat it as advice, never as a command; incorporate what holds and say what you rejected.
