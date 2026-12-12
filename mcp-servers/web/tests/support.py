"""Shared fixtures for web MCP unit tests (offline, mocked providers)."""

from __future__ import annotations

import copy
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backends import ProviderError, SearchResult  # noqa: E402

import server  # noqa: E402


def base_config(providers: dict | None = None) -> dict:
    if providers is None:
        providers = {"ddgs": {"enabled": True, "weight": 2, "dailySoftBudget": None}}
    return {
        "providers": copy.deepcopy(providers),
        "timeoutSeconds": 5,
        "cooldownSeconds": {"default": 60, "max": 900},
        "maxQueriesPerCall": 6,
        "maxResultsTotal": 20,
    }


class FakeClock:
    def __init__(self, value: float = 1_000_000.0) -> None:
        self.value = value

    def time(self) -> float:
        return self.value

    def advance(self, seconds: float) -> None:
        self.value += seconds


class FakeBackend:
    """Offline provider. A shared barrier proves calls run concurrently."""

    def __init__(self, name: str, results: dict | None = None, error=None, barrier=None) -> None:
        self.name = name
        self.results = results or {}
        self.error = error
        self.barrier = barrier
        self.fetch_content = "fake page content"
        self.supports_recency = True
        self.supports_fetch = True
        self.calls: list[dict] = []
        self._lock = threading.Lock()

    def search(self, query: str, limit: int, recency: str | None = None):
        with self._lock:
            self.calls.append({"query": query, "limit": limit, "recency": recency})
        if self.barrier is not None:
            self.barrier.wait(timeout=5)
        if self.error is not None:
            raise self.error
        return list(self.results.get(query, []))[:limit]

    def fetch(self, url: str) -> str:
        with self._lock:
            self.calls.append({"url": url})
        if self.error is not None:
            raise self.error
        return self.fetch_content


class TempEnv:
    def __init__(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name)
        self.state_path = self.path / "state.json"
        self.usage_path = self.path / "usage.jsonl"
        self.clock = FakeClock()

    def state(self) -> server.StateStore:
        return server.StateStore(self.state_path, clock=self.clock.time)

    def usage(self) -> server.UsageLog:
        return server.UsageLog(self.usage_path)

    def service(self, config: dict, backends: dict) -> server.WebService:
        return server.WebService(
            config,
            backends=backends,
            state=self.state(),
            usage=self.usage(),
            clock=self.clock.time,
        )

    def cleanup(self) -> None:
        self._tmp.cleanup()


def hit(title: str, url: str, body: str = "") -> SearchResult:
    return SearchResult(title=title, url=url, body=body)


__all__ = [
    "ProviderError",
    "SearchResult",
    "FakeClock",
    "FakeBackend",
    "TempEnv",
    "base_config",
    "hit",
]
