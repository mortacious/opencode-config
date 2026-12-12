"""Remote MCP tool client for the hosted search backends.

The web service calls backends synchronously (from a worker thread), so
``run_sync`` gives each remote call its own thread and event loop instead of
touching whatever loop the caller might already be running. The ``mcp``
package is imported lazily so importing the backends stays cheap.
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
from datetime import timedelta
from pathlib import Path
from typing import Any, Awaitable, Callable, TypeVar

import httpx

from backends.ddgs_backend import ProviderError, parse_retry_after

T = TypeVar("T")


def run_sync(
    coro_factory: Callable[[], Awaitable[T]], join_timeout: float | None = None
) -> T:
    """Run a coroutine on a fresh thread that owns its own event loop.

    A fresh thread is safe even when the caller is already inside a running
    event loop, where ``asyncio.run`` in the caller thread would fail.
    Exceptions are re-raised on the caller thread. When ``join_timeout`` is
    supplied the caller is never blocked past it: a still-running call raises
    ``ProviderError("timeout", ...)`` and its daemon thread finishes on its own.
    """
    outcome: dict[str, Any] = {}

    def runner() -> None:
        try:
            outcome["value"] = asyncio.run(coro_factory())
        except BaseException as exc:  # noqa: BLE001 - re-raised in the caller thread
            outcome["error"] = exc

    thread = threading.Thread(target=runner, name="web-mcp-call", daemon=True)
    thread.start()
    thread.join(join_timeout)
    if thread.is_alive():
        raise ProviderError("timeout", "remote call did not return")
    if "error" in outcome:
        raise outcome["error"]
    return outcome["value"]


async def call_tool(
    url: str,
    headers: dict[str, str] | None,
    timeout: float,
    tool: str,
    arguments: dict[str, Any],
) -> Any:
    """Initialize one streamable-HTTP MCP session and call one tool.

    The whole session is bounded by the configured timeout plus a small
    teardown allowance, so a stalled peer cannot pin the worker thread.
    """
    from mcp import ClientSession
    from mcp.client.streamable_http import streamablehttp_client

    async def one_call() -> Any:
        async with streamablehttp_client(
            url,
            headers=headers or None,
            timeout=timeout,
            sse_read_timeout=timeout,
        ) as (read, write, _):
            async with ClientSession(
                read, write, read_timeout_seconds=timedelta(seconds=timeout)
            ) as session:
                await session.initialize()
                return await session.call_tool(
                    tool,
                    arguments,
                    read_timeout_seconds=timedelta(seconds=timeout),
                )

    return await asyncio.wait_for(one_call(), timeout=timeout + 10)


def text_blocks(result: Any) -> list[str]:
    """Return the text of every text content block, in order."""
    blocks: list[str] = []
    for block in getattr(result, "content", None) or []:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            blocks.append(text)
    return blocks


def json_payload(result: Any) -> dict[str, Any]:
    """Return a tool's JSON payload.

    The structuredContent dict wins; otherwise the text blocks are joined and
    parsed as JSON. A response that is neither is a protocol failure.
    """
    structured = getattr(result, "structuredContent", None)
    if isinstance(structured, dict) and structured:
        return structured
    text = "\n".join(text_blocks(result))
    try:
        payload = json.loads(text)
    except (TypeError, ValueError) as exc:
        raise ProviderError("protocol", f"tool response is not JSON: {exc}") from exc
    if not isinstance(payload, dict):
        raise ProviderError("protocol", "tool response is not a JSON object")
    return payload


def raise_if_tool_error(result: Any, label: str) -> None:
    """Turn an MCP ``isError`` result into a ProviderError carrying its text."""
    if not getattr(result, "isError", False):
        return
    detail = "\n".join(text_blocks(result)).strip()
    raise ProviderError("error", detail or f"{label} failed")


def _flatten_exceptions(exc: BaseException) -> list[BaseException]:
    """Flatten nested exception groups depth-first into a plain list."""
    if isinstance(exc, BaseExceptionGroup):
        flat: list[BaseException] = []
        for item in exc.exceptions:
            flat.extend(_flatten_exceptions(item))
        return flat
    return [exc]


def _mcp_error_code(error: Any) -> Any:
    """Return an McpError code, whichever shape the SDK exposes it in."""
    code = getattr(error, "code", None)
    if code is None:
        code = getattr(getattr(error, "error", None), "code", None)
    return code


def _mcp_error_message(error: Any) -> str:
    message = getattr(error, "message", None)
    if message is None:
        message = getattr(getattr(error, "error", None), "message", None)
    return str(message or error)


def _retry_after_header(response: httpx.Response) -> float | None:
    header = response.headers.get("retry-after")
    if header is None:
        return None
    try:
        return float(header)
    except ValueError:
        return None


def map_mcp_error(exc: Exception) -> ProviderError:
    """Map an MCP transport or protocol failure to a ProviderError.

    anyio task groups wrap real transport failures in an ExceptionGroup, so
    the flattened list is searched for the first error of a known type.
    """
    if isinstance(exc, ProviderError):
        return exc
    from mcp.shared.exceptions import McpError

    text = str(exc) or type(exc).__name__
    for error in _flatten_exceptions(exc):
        if isinstance(error, httpx.HTTPStatusError):
            response = error.response
            status = response.status_code
            if status == 429:
                return ProviderError(
                    "ratelimit",
                    f"HTTP 429: {error}",
                    _retry_after_header(response),
                )
            if status in (401, 403):
                return ProviderError("auth", f"HTTP {status}: {error}")
            return ProviderError("unavailable", f"HTTP {status}: {error}")
        if isinstance(error, McpError):
            code = _mcp_error_code(error)
            message = _mcp_error_message(error)
            if code == 408:
                return ProviderError("timeout", message)
            if code == 429:
                return ProviderError(
                    "ratelimit", message, parse_retry_after(message)
                )
            if code in (401, 403):
                return ProviderError("auth", message)
            return ProviderError("error", message)
        if isinstance(error, (TimeoutError, httpx.TimeoutException)):
            return ProviderError("timeout", str(error) or text)
        if isinstance(error, json.JSONDecodeError):
            return ProviderError("protocol", f"invalid JSON: {error}")
    return ProviderError("error", text)


def read_api_key(path: Any, env_name: str, base_dir: Path) -> str | None:
    """Resolve an optional API key: the environment variable wins over the file.

    The file path is expanded (``~``) and relative paths resolve against
    ``base_dir``; a missing or empty file means keyless access.
    """
    if env_name:
        value = os.environ.get(env_name)
        if value and value.strip():
            return value.strip()
    if not path:
        return None
    candidate = Path(os.path.expanduser(str(path)))
    if not candidate.is_absolute():
        candidate = Path(base_dir) / candidate
    try:
        value = candidate.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return value or None
