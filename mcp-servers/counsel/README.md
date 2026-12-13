# Counsel MCP

Explicit counsel from two equal larger-model backends: the official Lumo Code
CLI (`lumo -p`) and the official Claude Code CLI (`claude -p`). Both are
optional and independent.

This is not a web-search, retrieval or coding service. The main agent does
search and file reading itself; call this server only when it needs a second
opinion on a research question. Name the backend explicitly, or use `compare`
for both.

Tools:

- `ask(question, stance, backend="lumo"|"claude", thinking=true, attachments, ...)`
- `compare(question, stance, thinking, attachments, ...)`
- `status(refresh=true)`

The MCP tool ids are `counsel_ask`, `counsel_compare` and `counsel_status`.

Both `ask` and `compare` require `stance`: the caller's own current recommendation (non-empty after trim, at most 2000 characters). It is included in the backend prompt with an instruction to critique it rather than agree with it, and the usage log records only its length. Writing the position down first makes disagreement visible and keeps a plausible-sounding answer from becoming the only frame; a position that can be wrong beats an anchor.

## Lumo backend

Calls the unmodified `lumo` CLI in `-p` mode with `--output json`, `--mode plan`,
`--full-replies`, `--no-sync` and an empty work directory. It uses the signed-in
Proton account; no separate API key file is needed. `LUMO_API_KEY` is removed
from the child environment so the CLI does not switch out of the account login.

Session sync is disabled and the one-shot session file is deleted after the
answer. Web search is not enabled. `thinking=true` adds `--reasoning`; optional
`privacy: true` adds `--privacy`. The CLI does not expose a quota endpoint.

## Claude backend

Calls the unmodified `claude` CLI in `-p` mode with stream-json output, read-only
tools, deny settings and an empty working directory. Subscription mode uses the
existing Claude Code login; API-key mode additionally uses `--bare` and
`ANTHROPIC_API_KEY`/`secrets/anthropic-api-key`. WebSearch and WebFetch are
disabled; this backend provides counsel, not retrieval.

## Configuration and tests

`counsel.json` in the repo root configures the two backends, deny rules, text
attachment limits and the research/advise prompt strings. Both backends have
`files: false` and `images: false` in the shipped configuration: pass necessary
excerpts as text attachments or in the question. Secrets stay in `secrets/` or
the environment.

Run the offline unit tests (no live Lumo or Claude calls):

```sh
.venv/bin/python -m unittest discover -s mcp-servers/counsel/tests -v
```
