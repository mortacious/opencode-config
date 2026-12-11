"""Web search pool MCP server.

Tools:
  search(queries, limit, recency, mode, providers)
  fetch(url, max_chars)
  status()

The pool ships the ddgs backend plus the remote Parallel and Exa MCP
backends. The remotes are enabled only when their web.json entry sets
"enabled": true, and both work keyless (an optional key comes from apiKeyFile
or an environment variable). Fetch prefers the first enabled provider that
supports it. Search queries and fetched URLs are never written to the shared
state or the usage log.
"""

from __future__ import annotations

import asyncio
import fcntl
import json
import os
import sys
import threading
import time
import urllib.parse
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_DIR = HERE.parents[1]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from mcp.server.fastmcp import FastMCP

from backends import ExaBackend, ParallelBackend, ProviderError, SearchResult
from backends.ddgs_backend import DdgsBackend
from backends.mcp_client import read_api_key

MCP_SERVER_NAME = "web"
RRF_K = 60
MAX_ERROR_CHARS = 300
MAX_EXCERPT_CHARS = 250
MAX_WORKERS = 16


# ---------------------------------------------------------------------------
# configuration and paths


def default_config_path() -> Path:
    return Path(os.environ.get("WEB_CONFIG") or (REPO_DIR / "web.json"))


def load_config(path: Path | None = None) -> dict:
    config_path = Path(path) if path else default_config_path()
    with config_path.open("r", encoding="utf-8") as handle:
        raw = json.load(handle)
    if not isinstance(raw, dict):
        raise ValueError("web.json must contain a mapping")
    providers = raw.get("providers")
    if not isinstance(providers, dict):
        raise ValueError("web.json providers must be a mapping")
    for name, spec in providers.items():
        if not isinstance(spec, dict):
            raise ValueError(f"web.json provider {name} must be a mapping")
    raw.setdefault("timeoutSeconds", 30)
    raw.setdefault("cooldownSeconds", {"default": 60, "max": 900})
    raw.setdefault("maxQueriesPerCall", 6)
    raw.setdefault("maxResultsTotal", 20)
    return raw


def default_state_dir() -> Path:
    return Path(os.path.expanduser(os.environ.get("WEB_STATE_DIR", "~/.local/state/opencode/web")))


def default_usage_log() -> Path:
    value = os.environ.get("WEB_USAGE_LOG")
    return Path(os.path.expanduser(value)) if value else default_state_dir() / "usage.jsonl"


def safe_detail(text, query: str | None = None) -> str:
    """Collapse whitespace, drop query text, and cap at the log limit."""
    value = " ".join(str(text or "").split())
    if query and value:
        value = value.replace(str(query), "[query]")
    return value[:MAX_ERROR_CHARS]


def error_block(code: str, detail: str) -> str:
    return f"error: {code}\ndetail: {safe_detail(detail)}"


@dataclass
class ProviderSpec:
    name: str
    weight: int = 1
    daily_soft_budget: int | None = None


# ---------------------------------------------------------------------------
# shared state (cooldowns, weighted round-robin pointer, day counts)


class StateStore:
    """state.json under an exclusive file lock.

    The file holds cooldowns, the round-robin pointer, per-day call counts and
    the last error per provider. It never holds query text or results.
    """

    def __init__(self, state_path: Path | None = None, clock=time.time) -> None:
        self.state_path = Path(state_path) if state_path else default_state_dir() / "state.json"
        self.lock_path = self.state_path.with_name(self.state_path.name + ".lock")
        self._clock = clock
        self._thread_lock = threading.RLock()

    @contextmanager
    def _locked(self):
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        with self._thread_lock:
            with self.lock_path.open("a+", encoding="utf-8") as handle:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    def _read(self) -> dict:
        try:
            raw = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return raw if isinstance(raw, dict) else {}

    def _write(self, data: dict) -> None:
        temp = self.state_path.with_name(self.state_path.name + ".tmp")
        temp.write_text(
            json.dumps(data, sort_keys=True, separators=(",", ":")) + "\n",
            encoding="utf-8",
        )
        os.replace(temp, self.state_path)

    def snapshot(self) -> dict:
        with self._locked():
            return self._read()

    def assign(self, specs: list[ProviderSpec], exclude=()) -> str | None:
        """Weighted round-robin over healthy providers; advances the pointer."""
        excluded = set(exclude)
        with self._locked():
            data = self._read()
            now = self._clock()
            day = datetime.fromtimestamp(now).date().isoformat()
            counts = (data.get("days") or {}).get(day) or {}
            healthy = []
            for spec in specs:
                if spec.name in excluded or spec.weight <= 0:
                    continue
                if cooldown_until(data, spec.name) > now:
                    continue
                healthy.append(spec)
            if not healthy:
                return None
            preferred = [
                spec
                for spec in healthy
                if spec.daily_soft_budget is None
                or int(counts.get(spec.name, 0)) < spec.daily_soft_budget
            ]
            pool = preferred or healthy
            sequence = [spec.name for spec in pool for _ in range(spec.weight)]
            pointer = int(data.get("pointer") or 0)
            name = sequence[pointer % len(sequence)]
            data["pointer"] = (pointer + 1) % 1_000_000
            self._write(data)
            return name

    def record_success(self, name: str) -> None:
        with self._locked():
            data = self._read()
            self._count_call(data, name)
            (data.get("cooldowns") or {}).pop(name, None)
            self._write(data)

    def record_failure(
        self,
        name: str,
        detail: str,
        retry_after: float | None = None,
        default_seconds: float = 60,
        max_seconds: float = 900,
    ) -> None:
        with self._locked():
            data = self._read()
            now = self._clock()
            self._count_call(data, name)
            cooldowns = data.setdefault("cooldowns", {})
            previous = cooldowns.get(name) or {}
            failures = int(previous.get("failures") or 0) + 1
            if retry_after:
                duration = float(retry_after)
            else:
                duration = float(default_seconds) * (2 ** (failures - 1))
            duration = min(duration, float(max_seconds))
            cooldowns[name] = {
                "until": now + duration,
                "failures": failures,
                "detail": safe_detail(detail),
            }
            self._record_error_locked(data, name, detail, now)
            self._write(data)

    def record_error(self, name: str, detail: str) -> None:
        """Record a non-cooldown error (for example a failed page fetch)."""
        with self._locked():
            data = self._read()
            self._record_error_locked(data, name, detail, self._clock())
            self._write(data)

    def _record_error_locked(self, data: dict, name: str, detail: str, now: float) -> None:
        errors = data.setdefault("errors", {})
        errors[name] = {"detail": safe_detail(detail), "at": now}

    def _count_call(self, data: dict, name: str) -> None:
        day = datetime.fromtimestamp(self._clock()).date().isoformat()
        days = data.setdefault("days", {})
        for key in list(days):
            if key != day:
                del days[key]
        bucket = days.setdefault(day, {})
        bucket[name] = int(bucket.get(name, 0)) + 1


def cooldown_until(data: dict, name: str) -> float:
    entry = (data.get("cooldowns") or {}).get(name) or {}
    try:
        return float(entry.get("until") or 0)
    except (TypeError, ValueError):
        return 0.0


def day_count(data: dict, name: str, now: float) -> int:
    day = datetime.fromtimestamp(now).date().isoformat()
    return int(((data.get("days") or {}).get(day) or {}).get(name, 0) or 0)


# ---------------------------------------------------------------------------
# usage log


class UsageLog:
    def __init__(self, path: Path | None = None) -> None:
        self.path = Path(path) if path else default_usage_log()
        self._lock = threading.Lock()

    def record(self, provider: str, mode: str, results: int, error: str | None = None) -> None:
        entry = {
            "date": datetime.now(timezone.utc).isoformat(),
            "provider": provider,
            "mode": mode,
            "results": int(results),
            "error": error or None,
        }
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            line = json.dumps(entry, separators=(",", ":"), sort_keys=True) + "\n"
            with self._lock:
                with self.path.open("a", encoding="utf-8") as handle:
                    handle.write(line)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# URL normalization and reciprocal rank fusion


def normalize_url(url) -> str:
    try:
        parts = urllib.parse.urlsplit(str(url or "").strip())
    except ValueError:
        return ""
    if parts.scheme.lower() not in ("http", "https") or not parts.netloc:
        return ""
    host = parts.netloc.lower()
    path = parts.path.rstrip("/")
    pairs = [
        (key, value)
        for key, value in urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
        if not key.lower().startswith("utm_")
    ]
    query = urllib.parse.urlencode(pairs, doseq=True)
    return urllib.parse.urlunsplit(("https", host, path, query, ""))


def fuse_results(results: list[tuple[int, str, list[SearchResult]]], limit: int) -> list[dict]:
    """Reciprocal rank fusion across providers and queries, deduplicated by URL."""
    entries: dict[str, dict] = {}
    for _query_index, provider, items in results:
        for rank, item in enumerate(items[:limit], start=1):
            url = normalize_url(item.url)
            if not url:
                continue
            entry = entries.get(url)
            if entry is None:
                entry = {
                    "url": url,
                    "title": " ".join(str(item.title or "").split()),
                    "body": " ".join(str(item.body or "").split()),
                    "providers": set(),
                    "score": 0.0,
                    "order": len(entries),
                }
                entries[url] = entry
            entry["providers"].add(provider)
            if len(item.body or "") > len(entry["body"]):
                entry["body"] = " ".join(str(item.body).split())
            if not entry["title"] and item.title:
                entry["title"] = " ".join(str(item.title).split())
            entry["score"] += 1.0 / (RRF_K + rank)
    fused = sorted(entries.values(), key=lambda entry: (-entry["score"], entry["order"]))
    return fused


# ---------------------------------------------------------------------------
# service


class WebService:
    def __init__(self, config: dict, backends: dict | None = None, state: StateStore | None = None,
                 usage: UsageLog | None = None, clock=time.time) -> None:
        self.config = config
        self._clock = clock
        self._usage = usage or UsageLog()
        self._state = state or StateStore(clock=clock)
        self._backends = dict(backends) if backends is not None else self._build_backends()
        timeout = int(config.get("timeoutSeconds") or 30)
        self.timeout = max(1.0, float(timeout))
        cooldowns = config.get("cooldownSeconds") or {}
        self.cooldown_default = float(cooldowns.get("default") or 60)
        self.cooldown_max = float(cooldowns.get("max") or 900)
        self.max_queries = int(config.get("maxQueriesPerCall") or 6)
        self.max_results_total = int(config.get("maxResultsTotal") or 20)

    @property
    def state(self) -> StateStore:
        return self._state

    @property
    def usage(self) -> UsageLog:
        return self._usage

    def _build_backends(self) -> dict:
        built = {}
        timeout = int(self.config.get("timeoutSeconds") or 30)
        providers = self.config.get("providers") or {}
        for name, spec in providers.items():
            if not spec.get("enabled"):
                continue
            if name == "ddgs":
                built[name] = DdgsBackend(timeout=timeout)
        parallel = providers.get("parallel")
        if isinstance(parallel, dict) and parallel.get("enabled"):
            built["parallel"] = ParallelBackend(
                url=parallel.get("url"),
                api_key=read_api_key(
                    parallel.get("apiKeyFile"), "PARALLEL_API_KEY", REPO_DIR
                ),
                timeout=timeout,
            )
        exa = providers.get("exa")
        if isinstance(exa, dict) and exa.get("enabled"):
            built["exa"] = ExaBackend(
                url=exa.get("url"),
                api_key=read_api_key(exa.get("apiKeyFile"), "EXA_API_KEY", REPO_DIR),
                timeout=timeout,
            )
        return built

    def candidate_specs(self, restrict: list[str] | None = None) -> list[ProviderSpec]:
        requested = set(restrict) if restrict else None
        specs: list[ProviderSpec] = []
        for name, spec in (self.config.get("providers") or {}).items():
            if requested is not None and name not in requested:
                continue
            if not spec.get("enabled"):
                continue
            if name not in self._backends:
                continue
            specs.append(
                ProviderSpec(
                    name=name,
                    weight=max(1, int(spec.get("weight") or 1)),
                    daily_soft_budget=spec.get("dailySoftBudget"),
                )
            )
        return specs

    # -- search ---------------------------------------------------------

    def search(self, queries, limit: int = 8, recency: str | None = None,
               mode: str = "spread", providers: list[str] | None = None) -> str:
        try:
            queries = self._validated_queries(queries)
            limit = max(1, min(int(limit), self.max_results_total))
            if mode not in ("spread", "wide"):
                raise ValueError("mode must be spread or wide")
            if recency not in (None, "day", "week", "month", "year"):
                raise ValueError("recency must be day, week, month, year or null")
            if providers is not None and not isinstance(providers, list):
                raise ValueError("providers must be a list of names or null")
            specs = self.candidate_specs(providers)
            if not specs:
                raise ValueError("no enabled provider matches the request")
        except (TypeError, ValueError) as exc:
            return error_block("invalid_request", str(exc))

        if mode == "wide":
            snapshot = self._state.snapshot()
            now = self._clock()
            healthy = [spec for spec in specs if cooldown_until(snapshot, spec.name) <= now]
            if not healthy:
                return error_block("all_providers_failed", "every provider is cooling down")
            jobs = [(index, query, spec.name) for index, query in enumerate(queries) for spec in healthy]
        else:
            jobs = []
            for index, query in enumerate(queries):
                name = self._state.assign(specs)
                if name is not None:
                    jobs.append((index, query, name))

        results, failures, attempted = self._run_jobs(jobs, limit, recency, mode)

        # One fallback attempt per query that produced nothing.
        fallback_jobs = []
        for index, query in enumerate(queries):
            if any(query_index == index for query_index, _name, _items in results):
                continue
            name = self._state.assign(specs, exclude=attempted.get(index, set()))
            if name is not None:
                fallback_jobs.append((index, query, name))
        if fallback_jobs:
            more_results, more_failures, more_attempted = self._run_jobs(
                fallback_jobs, limit, recency, mode
            )
            results.extend(more_results)
            failures.extend(more_failures)
            for index, names in more_attempted.items():
                attempted.setdefault(index, set()).update(names)

        return self._render(queries, results, failures, limit, recency)

    def _validated_queries(self, queries) -> list[str]:
        if isinstance(queries, str):
            queries = [queries]
        if not isinstance(queries, list):
            raise ValueError("queries must be a list of strings")
        cleaned = []
        for query in queries:
            if not isinstance(query, str) or not query.strip():
                raise ValueError("every query must be a non-empty string")
            cleaned.append(query.strip())
        if not cleaned:
            raise ValueError("at least one query is required")
        if len(cleaned) > self.max_queries:
            raise ValueError(f"at most {self.max_queries} queries per call")
        return cleaned

    def _call_backend(self, name: str, query: str, limit: int, recency: str | None):
        backend = self._backends.get(name)
        if backend is None:
            raise ProviderError("unavailable", f"provider {name} is not installed")
        return backend.search(query, limit=limit, recency=recency)

    def _run_jobs(self, jobs, limit: int, recency: str | None, mode: str):
        results: list[tuple[int, str, list[SearchResult]]] = []
        failures: list[tuple[int, str, ProviderError]] = []
        attempted: dict[int, set[str]] = {}
        if not jobs:
            return results, failures, attempted
        workers = max(1, min(len(jobs), MAX_WORKERS))
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures: dict[Future, tuple[int, str, str]] = {}
            for index, query, name in jobs:
                attempted.setdefault(index, set()).add(name)
                futures[executor.submit(self._call_backend, name, query, limit, recency)] = (
                    index,
                    query,
                    name,
                )
            for future, (index, query, name) in futures.items():
                try:
                    value = future.result(timeout=self.timeout)
                    if not value:
                        raise ProviderError("empty", "no results")
                    results.append((index, name, list(value)))
                    self._state.record_success(name)
                    self._usage.record(name, mode, len(value))
                except FutureTimeout:
                    error = ProviderError("timeout", f"provider call exceeded {self.timeout:g} seconds")
                    self._record_failure(index, name, query, error, mode, failures)
                except Exception as exc:
                    error = exc if isinstance(exc, ProviderError) else ProviderError(
                        "error", safe_detail(str(exc) or type(exc).__name__, query)
                    )
                    self._record_failure(index, name, query, error, mode, failures)
        return results, failures, attempted

    def _record_failure(self, index: int, name: str, query: str, error: ProviderError,
                        mode: str, failures: list) -> None:
        detail = safe_detail(error.detail, query)
        self._state.record_failure(
            name,
            detail,
            retry_after=error.retry_after,
            default_seconds=self.cooldown_default,
            max_seconds=self.cooldown_max,
        )
        self._usage.record(name, mode, 0, error=f"{error.kind}: {detail}")
        failures.append((index, name, ProviderError(error.kind, detail, error.retry_after)))

    def _render(self, queries: list[str], results, failures, limit: int,
                recency: str | None) -> str:
        used: dict[int, list[str]] = {}
        for index, name, _items in results:
            names = used.setdefault(index, [])
            if name not in names:
                names.append(name)
        reasons: dict[int, list[str]] = {}
        for index, name, error in failures:
            reasons.setdefault(index, []).append(f"{name}: {error.kind}: {error.detail}")

        lines = []
        for index, query in enumerate(queries):
            names = used.get(index)
            if names:
                lines.append(f"q{index + 1}: {query} -> {', '.join(names)}")
            else:
                detail = "; ".join(reasons.get(index) or ["no healthy provider"])
                lines.append(f"q{index + 1}: {query} -> failed ({detail})")
        ignored = sorted(
            {
                name
                for _index, name, _items in results
                if not getattr(self._backends.get(name), "supports_recency", False)
            }
        )
        if recency and ignored:
            lines.append(f"note: recency ignored by {', '.join(ignored)}")
        if not results:
            detail = "; ".join(
                f"q{index + 1} {reason}" for index, entries in reasons.items() for reason in entries
            ) or "no provider returned results"
            return error_block("all_providers_failed", detail)

        fused = fuse_results(results, limit)
        lines.append("---")
        for number, entry in enumerate(fused[: self.max_results_total], start=1):
            title = entry["title"] or "(no title)"
            providers = ", ".join(sorted(entry["providers"]))
            lines.append(f"{number}. {title} - {entry['url']} [{providers}]")
            excerpt = entry["body"][:MAX_EXCERPT_CHARS]
            if excerpt:
                lines.append(f"   {excerpt}")
        return "\n".join(lines)

    # -- fetch ----------------------------------------------------------

    def fetch(self, url: str, max_chars: int = 12000) -> str:
        try:
            target = str(url or "").strip()
            parts = urllib.parse.urlsplit(target)
            if parts.scheme.lower() not in ("http", "https") or not parts.netloc:
                raise ValueError("url must be an absolute http(s) URL")
            max_chars = int(max_chars)
            if max_chars < 1:
                raise ValueError("max_chars must be positive")
        except (TypeError, ValueError) as exc:
            return error_block("invalid_request", str(exc))

        errors = []
        for spec in self.candidate_specs():
            backend = self._backends.get(spec.name)
            if backend is None or not getattr(backend, "supports_fetch", False):
                continue
            try:
                with ThreadPoolExecutor(max_workers=1) as executor:
                    content = executor.submit(backend.fetch, target).result(timeout=self.timeout)
                if not str(content).strip():
                    raise ProviderError("empty", "no content")
                self._usage.record(spec.name, "fetch", 1)
                text = str(content)
                note = ""
                if len(text) > max_chars:
                    text = text[:max_chars]
                    note = f"\n\n[truncated at {max_chars} characters]"
                return f"provider: {spec.name}\nurl: {target}\n---\n{text}{note}"
            except FutureTimeout:
                error = ProviderError("timeout", f"fetch exceeded {self.timeout:g} seconds")
            except Exception as exc:
                error = exc if isinstance(exc, ProviderError) else ProviderError(
                    "error", safe_detail(str(exc) or type(exc).__name__, target)
                )
            detail = safe_detail(error.detail, target)
            self._state.record_error(spec.name, detail)
            self._usage.record(spec.name, "fetch", 0, error=f"{error.kind}: {detail}")
            errors.append(f"{spec.name}: {error.kind}: {detail}")
        return error_block("fetch_failed", "; ".join(errors) or "no provider supports fetch")

    # -- status ---------------------------------------------------------

    def status(self) -> str:
        snapshot = self._state.snapshot()
        now = self._clock()
        blocks = []
        for name, spec in (self.config.get("providers") or {}).items():
            lines = [f"provider: {name}", f"enabled: {'true' if spec.get('enabled') else 'false'}"]
            if not spec.get("enabled"):
                lines.append("health: disabled")
            else:
                until = cooldown_until(snapshot, name)
                if until > now:
                    stamp = datetime.fromtimestamp(until).strftime("%Y-%m-%d %H:%M:%S")
                    lines.append(f"health: cooling down until {stamp}")
                else:
                    lines.append("health: healthy")
                if name not in self._backends:
                    lines.append("backend: unavailable")
                lines.append(f"calls_today: {day_count(snapshot, name, now)}")
                error = ((snapshot.get("errors") or {}).get(name) or {}).get("detail")
                lines.append(f"last_error: {error or 'none'}")
            blocks.append("\n".join(lines))
        return "\n\n".join(blocks)


# ---------------------------------------------------------------------------
# MCP wiring


_service: WebService | None = None
_service_error: str | None = None
_service_lock = threading.Lock()


def get_service() -> WebService:
    global _service, _service_error
    with _service_lock:
        if _service is not None:
            return _service
        if _service_error is not None:
            raise RuntimeError(_service_error)
        try:
            _service = WebService(load_config())
        except Exception as exc:
            _service_error = str(exc)
            raise RuntimeError(_service_error)
        return _service


def reset_service_for_tests() -> None:
    global _service, _service_error
    with _service_lock:
        _service = None
        _service_error = None


mcp = FastMCP(
    "web",
    instructions=(
        "Search the web through the pool (ddgs and, when enabled, Parallel or Exa) with "
        "2-4 differently angled queries in one spread call; use wide only for hard or "
        "disputed questions. Then read the best sources with webfetch or fetch. On "
        "all_providers_failed, report it and do not loop."
    ),
)


@mcp.tool()
async def search(queries: list[str], limit: int = 8, recency: str | None = None,
                 mode: str = "spread", providers: list[str] | None = None) -> str:
    """Run 1-6 queries in parallel across the pool and return merged results.

    mode=spread sends each query to one provider; mode=wide sends every query
    to every healthy provider.
    """
    try:
        service = get_service()
        return await asyncio.to_thread(
            service.search, queries, limit, recency, mode, providers
        )
    except Exception as exc:
        return error_block("internal_error", str(exc))


@mcp.tool()
async def fetch(url: str, max_chars: int = 12000) -> str:
    """Fetch one URL as markdown when the built-in webfetch fails."""
    try:
        service = get_service()
        return await asyncio.to_thread(service.fetch, url, max_chars)
    except Exception as exc:
        return error_block("internal_error", str(exc))


@mcp.tool()
async def status() -> str:
    """Show provider health, cooldowns, calls today and last errors."""
    try:
        service = get_service()
        return await asyncio.to_thread(service.status)
    except Exception as exc:
        return error_block("internal_error", str(exc))


def main() -> None:
    mcp.run("stdio")


if __name__ == "__main__":
    main()
