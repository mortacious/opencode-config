# Web search pool MCP server

`mcp-servers/web/server.py` is a stdio MCP server named `web` exposing three
tools:

- `search`: `queries` (1-6 strings), `limit` (1-20, default 8), `recency`
  (`day`, `week`, `month`, `year`), `mode` (`spread` or `wide`, default
  `spread`), `providers` (optional allow-list of provider names).
- `fetch`: `url` (absolute http/https URL), `max_chars` (default 12000).
- `status`: provider health, cooldowns, calls today and last errors.

opencode exposes the tools as `web_search`, `web_fetch` and `web_status`.

## Search

- `spread` assigns each query to one provider and runs the assignments in
  parallel; `wide` sends every query to every healthy provider.
- A query that returns nothing is retried once on another healthy provider,
  excluding providers already tried for that query.
- Results are deduplicated by normalized URL and fused with reciprocal rank
  fusion, then capped at `maxResultsTotal`.
- A provider in cooldown is skipped. A failure sets a cooldown (default 60
  seconds, capped at 900); a rate limit uses a numeric Retry-After hint when
  the transport supplied one.

## Providers and config

`web.json` is the provider registry (override with `WEB_CONFIG`).

- `ddgs` is enabled (weight 2) and runs in-process `ddgs` metasearch.
- `parallel` (weight 2) and `exa` (weight 1) are remote MCP backends, enabled
  only when their `web.json` entry sets `"enabled": true`; both are disabled
  in the shipped file and both work keyless.
- A remote provider reads an optional key from `apiKeyFile` (relative to the
  repo root) or the `PARALLEL_API_KEY` / `EXA_API_KEY` environment variable,
  which wins over the file.
- Neither hosted schema has a date filter, so `recency` is ignored by the
  remote providers.
- Settings: `timeoutSeconds` (30), `cooldownSeconds` (`default` 60, `max`
  900), `maxQueriesPerCall` (6), `maxResultsTotal` (20), and a per-provider
  `dailySoftBudget` (`null` means no soft budget).

## Fetch

`fetch` tries the enabled providers that set `supports_fetch`: the ddgs page
extraction to markdown or a remote backend's fetch tool, preferring the first
enabled one. Content is truncated at `max_chars` with a note. When no provider
supports fetch, the tool returns `fetch_failed`.

## State and privacy

- Shared state lives in `~/.local/state/opencode/web/state.json` (override
  `WEB_STATE_DIR`) and is guarded by an exclusive file lock.
- The usage log is `usage.jsonl` in the same directory (override
  `WEB_USAGE_LOG`): one JSON line per provider call with date, provider, mode,
  result count and error kind.
- Query text and fetched URLs are never written to the shared state or the
  usage log; error details redact the query as `[query]` and are capped.

## Errors

Tools return `error: <code>` plus a `detail:` line. Codes are
`invalid_request`, `all_providers_failed`, `fetch_failed` and
`internal_error`.

## Install and test

```sh
cd ~/.config/opencode
uv venv .venv-web
uv pip install --python .venv-web/bin/python -r mcp-servers/web/requirements.txt
cd mcp-servers/web && ../../.venv-web/bin/python -m unittest discover -s tests -v
```

- `requirements.txt` pins mcp 1.x (the FastMCP API) and bare ddgs 9.16.1,
  without the optional peer-to-peer extra.
- The suite is offline: it uses fake backends, needs no keys and makes no
  provider calls.
- `bin/mcp-web` runs the server with the repo-local `.venv-web`; opencode
  registers it as `mcp.servers.web`.
