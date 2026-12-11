"""Parallel hosted MCP backend (mcp.parallel.ai).

Tools used: ``web_search`` (objective + search_queries) and ``web_fetch``
(urls + full_content). The hosted schema has no date or recency parameter.
The endpoint works keyless; a key, when present, is sent as a bearer token.
"""

from __future__ import annotations

from typing import Any, Callable

from backends.ddgs_backend import ProviderError, SearchResult
from backends.mcp_client import (
    call_tool,
    json_payload,
    map_mcp_error,
    raise_if_tool_error,
    run_sync,
)

DEFAULT_URL = "https://mcp.parallel.ai/mcp"


def _excerpt_text(item: dict) -> str:
    excerpts = item.get("excerpts")
    if not isinstance(excerpts, list):
        return ""
    return "\n\n".join(text for text in excerpts if isinstance(text, str) and text)


class ParallelBackend:
    name = "parallel"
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
        self.headers = (
            {"Authorization": f"Bearer {self.api_key}"} if self.api_key else {}
        )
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
            "web_search", {"objective": query, "search_queries": [query]}
        )
        payload = json_payload(result)
        raw = payload.get("results")
        if not isinstance(raw, list):
            raise ProviderError("protocol", "web_search response has no results list")
        results: list[SearchResult] = []
        for item in raw:
            if not isinstance(item, dict):
                continue
            url = str(item.get("url") or "").strip()
            if not url:
                continue
            results.append(
                SearchResult(
                    title=str(item.get("title") or "").strip(),
                    url=url,
                    body=_excerpt_text(item),
                )
            )
        return results[: max(0, int(limit))]

    def fetch(self, url: str) -> str:
        result = self._invoke("web_fetch", {"urls": [url], "full_content": True})
        payload = json_payload(result)
        raw = payload.get("results")
        if not isinstance(raw, list):
            raise ProviderError("protocol", "web_fetch response has no results list")
        if not raw:
            errors = [
                str(error).strip()
                for error in payload.get("errors") or []
                if str(error).strip()
            ]
            raise ProviderError("unavailable", "; ".join(errors) or "no fetch result")
        for item in raw:
            if not isinstance(item, dict):
                continue
            full_content = item.get("full_content")
            if isinstance(full_content, str) and full_content.strip():
                return full_content
            excerpts = _excerpt_text(item)
            if excerpts:
                return excerpts
        raise ProviderError("empty", "web_fetch returned no content")
