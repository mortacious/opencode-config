"""Exa hosted MCP backend (mcp.exa.ai).

Tools used: ``web_search_exa`` (query + objective + numResults) and
``web_fetch_exa`` (urls). The search response is one human-readable text
report (Title / URL / Published / Author / Highlights blocks), not JSON; the
hosted schema has no date or recency parameter. The endpoint works keyless.
"""

from __future__ import annotations

from typing import Any, Callable

from backends.ddgs_backend import ProviderError, SearchResult
from backends.mcp_client import (
    call_tool,
    map_mcp_error,
    raise_if_tool_error,
    run_sync,
    text_blocks,
)

DEFAULT_URL = "https://mcp.exa.ai/mcp"

TITLE = "Title:"
URL = "URL:"
PUBLISHED = "Published:"
AUTHOR = "Author:"
HIGHLIGHTS = "Highlights:"


def parse_report(text: str) -> list[SearchResult]:
    """Parse the Exa text report line by line; records without a URL are skipped."""
    results: list[SearchResult] = []
    record: dict[str, Any] | None = None
    in_body = False

    def flush() -> None:
        nonlocal record
        if record is not None and record["url"]:
            body_lines = record["body"]
            if body_lines and body_lines[-1] == "---":
                body_lines.pop()
            results.append(
                SearchResult(
                    title=record["title"],
                    url=record["url"],
                    body="\n".join(body_lines).strip(),
                )
            )
        record = None

    for raw_line in str(text or "").splitlines():
        line = raw_line.strip()
        if line.startswith(TITLE):
            flush()
            record = {"title": line[len(TITLE):].strip(), "url": "", "body": []}
            in_body = False
            continue
        if line.startswith(URL):
            url = line[len(URL):].strip()
            if record is None or record["url"]:
                flush()
                record = {"title": "", "url": "", "body": []}
            record["url"] = url
            in_body = False
            continue
        if record is None:
            continue
        if line.startswith(PUBLISHED) or line.startswith(AUTHOR):
            continue
        if line.startswith(HIGHLIGHTS):
            in_body = True
            inline = line[len(HIGHLIGHTS):].strip()
            if inline:
                record["body"].append(inline)
            continue
        if in_body:
            record["body"].append(line)
    flush()
    return results


class ExaBackend:
    name = "exa"
    supports_recency = False
    supports_fetch = True

    def __init__(
        self,
        url: str | None = None,
        api_key: str | None = None,
        timeout: float = 30,
        call_factory: Callable[[str, dict], Any] | None = None,
    ) -> None:
        self.url = str(url or DEFAULT_URL)
        self.api_key = api_key or None
        self.timeout = float(timeout)
        self.headers = {"x-api-key": self.api_key} if self.api_key else {}
        self._call_factory = call_factory

    def _call(self, tool: str, arguments: dict) -> Any:
        if self._call_factory is not None:
            return run_sync(
                lambda: self._call_factory(tool, arguments),
                join_timeout=self.timeout + 15,
            )
        return run_sync(
            lambda: call_tool(self.url, self.headers, self.timeout, tool, arguments),
            join_timeout=self.timeout + 15,
        )

    def _invoke(self, tool: str, arguments: dict) -> Any:
        try:
            result = self._call(tool, arguments)
        except ProviderError:
            raise
        except Exception as exc:  # noqa: BLE001 - mapped into a provider failure
            raise map_mcp_error(exc) from exc
        raise_if_tool_error(result, f"{self.name} {tool}")
        return result

    def search(self, query: str, limit: int, recency: str | None = None) -> list[SearchResult]:
        result = self._invoke(
            "web_search_exa",
            {"query": query, "objective": query, "numResults": int(limit)},
        )
        text = "\n".join(text_blocks(result))
        results = parse_report(text)
        if not results and text.strip():
            raise ProviderError("protocol", "web_search_exa returned an unparseable report")
        return results[: max(0, int(limit))]

    def fetch(self, url: str) -> str:
        result = self._invoke("web_fetch_exa", {"urls": [url]})
        text = "\n".join(text_blocks(result)).strip()
        if not text:
            raise ProviderError("empty", "web_fetch_exa returned no text")
        return text
