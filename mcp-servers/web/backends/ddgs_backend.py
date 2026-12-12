"""ddgs backend: in-process metasearch and page extraction.

The ddgs package is imported lazily so the server, its status tool and the
offline tests work without the package installed. The optional peer-to-peer
extra of ddgs is never requested: search results stay local.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Callable

DEFAULT_TIMEOUT = 30
RETRY_AFTER = re.compile(r"retry[-\s]?after\s*:?\s*(\d+(?:\.\d+)?)", re.IGNORECASE)

RECENCY_TO_TIMELIMIT = {
    "day": "d",
    "week": "w",
    "month": "m",
    "year": "y",
}


@dataclass(frozen=True)
class SearchResult:
    title: str
    url: str
    body: str


class ProviderError(Exception):
    """A provider call failed in a way the caller can fall back from."""

    def __init__(self, kind: str, detail: str, retry_after: float | None = None) -> None:
        self.kind = kind
        self.detail = str(detail or kind)
        self.retry_after = retry_after
        super().__init__(self.detail)


def parse_retry_after(text: Any) -> float | None:
    match = RETRY_AFTER.search(str(text or ""))
    if match is None:
        return None
    try:
        return float(match.group(1))
    except ValueError:
        return None


def map_error(exc: Exception) -> ProviderError:
    """Map a ddgs or transport failure to a ProviderError.

    Rate limits carry the parsed Retry-After hint so the server can cool the
    provider down for that long instead of the default backoff.
    """
    if isinstance(exc, ProviderError):
        return exc
    text = str(exc) or type(exc).__name__
    name = type(exc).__name__
    if isinstance(exc, TimeoutError) or name in ("TimeoutException", "TimeoutError"):
        return ProviderError("timeout", text)
    retry_after = parse_retry_after(text)
    if retry_after is not None or name == "RatelimitException" or "429" in text:
        return ProviderError("ratelimit", text, retry_after)
    return ProviderError("error", text)


class DdgsBackend:
    """ddgs metasearch; one client per call, closed by its context manager."""

    name = "ddgs"
    supports_recency = True
    supports_fetch = True

    def __init__(
        self,
        timeout: float = DEFAULT_TIMEOUT,
        client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.timeout = float(timeout)
        self._client_factory = client_factory

    def _client(self) -> Any:
        if self._client_factory is not None:
            return self._client_factory()
        from ddgs import DDGS  # lazy: only needed for a real provider call

        return DDGS(timeout=self.timeout)

    def search(self, query: str, limit: int, recency: str | None = None) -> list[SearchResult]:
        options: dict[str, Any] = {"max_results": int(limit), "backend": "auto"}
        timelimit = RECENCY_TO_TIMELIMIT.get(recency or "")
        if timelimit:
            options["timelimit"] = timelimit
        try:
            with self._client() as client:
                raw = client.text(query, **options)
        except ProviderError:
            raise
        except Exception as exc:  # noqa: BLE001 - mapped into a provider failure
            raise map_error(exc) from exc
        results: list[SearchResult] = []
        for item in raw or []:
            if not isinstance(item, dict):
                continue
            url = str(item.get("href") or item.get("url") or "").strip()
            if not url:
                continue
            results.append(
                SearchResult(
                    title=str(item.get("title") or "").strip(),
                    url=url,
                    body=str(item.get("body") or "").strip(),
                )
            )
        return results

    def fetch(self, url: str) -> str:
        try:
            with self._client() as client:
                raw = client.extract(url)
        except ProviderError:
            raise
        except Exception as exc:  # noqa: BLE001 - mapped into a provider failure
            raise map_error(exc) from exc
        if isinstance(raw, dict):
            raw = raw.get("content")
        if isinstance(raw, bytes):
            return raw.decode("utf-8", "replace")
        return str(raw or "")
