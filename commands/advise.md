---
description: Start or continue one round with the fixed advisor session, sending only the plan essentials
agent: orchestrator
---

Start or continue one advisor round. Do not start solving the problem yourself.

1. Summarize only the Plan, Open issues, Next step, and recent Decisions from your current context
   and `.plans/<branch>.md`. Keep it compact; never paste the full plan log or file contents.
2. Call `advisor_start` exactly once with the topic `$ARGUMENTS` (when empty, a short title derived
   from the decision) and the summary from step 1.
3. Tell the user the returned advisor session title and id, and that the fixed advisor tab persists:
   the first creation may auto-focus, later rounds switch to it manually.
4. Do not solve the problem in this session. Wait for the advisor report; when it arrives as a
   queued synthetic message, incorporate it into the plan and continue.
