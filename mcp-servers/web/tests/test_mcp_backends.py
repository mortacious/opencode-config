"""Offline unit tests for the remote MCP backends (Parallel and Exa).

Every call goes through an injected async call_factory, so no network or key
is needed. The fakes mimic an mcp CallToolResult: content blocks plus an
optional structuredContent dict and isError flag.
"""

import asyncio
import json
import os
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest import mock

import httpx

import support  # noqa: F401 - puts the server root on sys.path
from support import base_config

import server
from backends import ExaBackend, ParallelBackend, ProviderError
from backends.mcp_client import map_mcp_error, read_api_key, run_sync


def tool_result(payload=None, text=None, is_error=False, structured=True):
    """Build a CallToolResult-like object for a fake MCP tool call."""
    blocks = []
    if text is not None:
        parts = text if isinstance(text, list) else [text]
        blocks.extend(types.SimpleNamespace(text=part) for part in parts)
    if payload is not None:
        blocks.append(types.SimpleNamespace(text=json.dumps(payload)))
    return types.SimpleNamespace(
        content=blocks,
        structuredContent=payload if structured else None,
        isError=is_error,
    )


class RecordingFactory:
    """Async call_factory that records every (tool, arguments) call."""

    def __init__(self, result):
        self.result = result
        self.calls = []

    async def __call__(self, tool, arguments):
        self.calls.append((tool, arguments))
        return self.result


PARALLEL_SEARCH = {
    "results": [
        {
            "url": "https://one.example/a",
            "title": " One ",
            "publish_date": "2026-01-01",
            "excerpts": ["first excerpt", "second excerpt"],
        },
        {"url": "", "title": "dropped", "excerpts": ["no url"]},
        {
            "url": "https://two.example/b",
            "title": "Two",
            "publish_date": None,
            "excerpts": ["third excerpt"],
        },
    ]
}

EXA_REPORT = (
    "Title: First result\n"
    "URL: https://one.example/a\n"
    "Published: 2026-01-01\n"
    "Author: Ann\n"
    "Highlights:\n"
    "alpha body\n"
    "\n"
    "Title: Second result\n"
    "URL: https://two.example/b\n"
    "Highlights:\n"
    "beta body\n"
)

EXA_MESSY_REPORT = (
    "Title: First result\n"
    "URL: https://one.example/a\n"
    "Published: 2026-01-01\n"
    "Highlights: inline alpha\n"
    "alpha continuation\n"
    "\n"
    "URL: https://untitled.example/b\n"
    "Author: Bea\n"
    "Highlights:\n"
    "beta body\n"
    "---\n"
    "Title: Third result\n"
    "URL: https://three.example/c\n"
    "Highlights:\n"
    "gamma body\n"
)


class ParallelBackendTests(unittest.TestCase):
    def test_search_calls_web_search_and_maps_results(self):
        factory = RecordingFactory(tool_result(payload=PARALLEL_SEARCH))
        backend = ParallelBackend(call_factory=factory)

        results = backend.search("the query", limit=1)

        self.assertEqual(factory.calls[0][0], "web_search")
        self.assertEqual(
            factory.calls[0][1],
            {"objective": "the query", "search_queries": ["the query"]},
        )
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0].title, "One")
        self.assertEqual(results[0].url, "https://one.example/a")
        self.assertEqual(results[0].body, "first excerpt\n\nsecond excerpt")
        self.assertFalse(backend.supports_recency)

    def test_search_parses_text_only_json_response(self):
        factory = RecordingFactory(
            tool_result(payload=PARALLEL_SEARCH, structured=False)
        )
        backend = ParallelBackend(call_factory=factory)

        results = backend.search("q", limit=5)

        self.assertEqual([item.url for item in results], [
            "https://one.example/a",
            "https://two.example/b",
        ])
        self.assertEqual(len(factory.calls), 1)

    def test_fetch_calls_web_fetch_with_full_content(self):
        url = "https://example.org/page"
        payload = {
            "results": [
                {
                    "url": url,
                    "title": "Page",
                    "full_content": "full page text",
                    "excerpts": ["fallback"],
                }
            ],
            "errors": [],
        }
        factory = RecordingFactory(tool_result(payload=payload))
        backend = ParallelBackend(call_factory=factory)

        content = backend.fetch(url)

        self.assertEqual(factory.calls[0][0], "web_fetch")
        self.assertEqual(factory.calls[0][1], {"urls": [url], "full_content": True})
        self.assertEqual(content, "full page text")

    def test_fetch_empty_results_raises_unavailable(self):
        payload = {"results": [], "errors": ["upstream exploded"]}
        backend = ParallelBackend(
            call_factory=RecordingFactory(tool_result(payload=payload))
        )

        with self.assertRaises(ProviderError) as caught:
            backend.fetch("https://example.org/page")

        self.assertEqual(caught.exception.kind, "unavailable")
        self.assertIn("upstream exploded", caught.exception.detail)

    def test_search_skips_non_dict_items_and_missing_excerpts(self):
        payload = {
            "results": [
                None,
                "not a result",
                {
                    "url": "https://one.example/a",
                    "title": "One",
                    "excerpts": None,
                },
                {
                    "url": "https://two.example/b",
                    "title": "Two",
                    "excerpts": [None, "kept excerpt"],
                },
            ]
        }
        backend = ParallelBackend(
            call_factory=RecordingFactory(tool_result(payload=payload))
        )

        results = backend.search("q", limit=5)

        self.assertEqual(
            [item.url for item in results],
            ["https://one.example/a", "https://two.example/b"],
        )
        self.assertEqual(results[0].body, "")
        self.assertEqual(results[1].body, "kept excerpt")


class ExaBackendTests(unittest.TestCase):
    def test_search_calls_web_search_exa_and_parses_report(self):
        factory = RecordingFactory(tool_result(text=EXA_REPORT))
        backend = ExaBackend(call_factory=factory)

        results = backend.search("the query", limit=2)

        self.assertEqual(factory.calls[0][0], "web_search_exa")
        self.assertEqual(
            factory.calls[0][1],
            {"query": "the query", "objective": "the query", "numResults": 2},
        )
        self.assertEqual(len(results), 2)
        self.assertEqual(results[0].title, "First result")
        self.assertEqual(results[0].url, "https://one.example/a")
        self.assertIn("alpha body", results[0].body)
        self.assertEqual(results[1].url, "https://two.example/b")
        self.assertIn("beta body", results[1].body)
        self.assertFalse(backend.supports_recency)

    def test_search_parses_titleless_inline_highlights_and_separator(self):
        factory = RecordingFactory(tool_result(text=EXA_MESSY_REPORT))
        backend = ExaBackend(call_factory=factory)

        results = backend.search("q", limit=5)

        self.assertEqual(
            [item.title for item in results], ["First result", "", "Third result"]
        )
        self.assertEqual(
            [item.url for item in results],
            [
                "https://one.example/a",
                "https://untitled.example/b",
                "https://three.example/c",
            ],
        )
        self.assertEqual(
            results[0].body, "inline alpha\nalpha continuation"
        )
        self.assertNotIn("Highlights:", results[0].body)
        self.assertEqual(results[1].body, "beta body")
        self.assertNotIn("---", results[1].body)
        self.assertEqual(results[2].body, "gamma body")

    def test_headers_send_key_only_when_configured(self):
        self.assertEqual(ExaBackend(api_key="k").headers, {"x-api-key": "k"})
        self.assertEqual(ExaBackend().headers, {})

    def test_search_unparseable_report_raises_protocol(self):
        factory = RecordingFactory(tool_result(text="plain sentence, no fields"))
        backend = ExaBackend(call_factory=factory)

        with self.assertRaises(ProviderError) as caught:
            backend.search("q", limit=3)

        self.assertEqual(caught.exception.kind, "protocol")

    def test_fetch_calls_web_fetch_exa_and_joins_text(self):
        url = "https://example.org/page"
        factory = RecordingFactory(tool_result(text=["alpha text", "beta text"]))
        backend = ExaBackend(call_factory=factory)

        content = backend.fetch(url)

        self.assertEqual(factory.calls[0][0], "web_fetch_exa")
        self.assertEqual(factory.calls[0][1], {"urls": [url]})
        self.assertEqual(content, "alpha text\nbeta text")


class ErrorTests(unittest.TestCase):
    def test_tool_error_carries_tool_text(self):
        factory = RecordingFactory(tool_result(text="tool exploded", is_error=True))
        backend = ParallelBackend(call_factory=factory)

        with self.assertRaises(ProviderError) as caught:
            backend.search("q", limit=3)

        self.assertEqual(caught.exception.kind, "error")
        self.assertIn("tool exploded", caught.exception.detail)

    def test_map_mcp_error_http_and_timeout(self):
        request = httpx.Request("POST", "https://mcp.example/mcp")

        limited = httpx.Response(
            429, headers={"Retry-After": "30"}, request=request
        )
        mapped = map_mcp_error(
            httpx.HTTPStatusError("rate limited", request=request, response=limited)
        )
        self.assertEqual(mapped.kind, "ratelimit")
        self.assertEqual(mapped.retry_after, 30.0)

        unauthorized = httpx.Response(401, request=request)
        mapped = map_mcp_error(
            httpx.HTTPStatusError("no", request=request, response=unauthorized)
        )
        self.assertEqual(mapped.kind, "auth")

        mapped = map_mcp_error(TimeoutError("timed out"))
        self.assertEqual(mapped.kind, "timeout")

        broken = httpx.Response(500, request=request)
        mapped = map_mcp_error(
            httpx.HTTPStatusError("boom", request=request, response=broken)
        )
        self.assertEqual(mapped.kind, "unavailable")
        self.assertIn("500", mapped.detail)

        mapped = map_mcp_error(json.JSONDecodeError("bad", "x", 0))
        self.assertEqual(mapped.kind, "protocol")

    def test_map_mcp_error_unwraps_nested_exception_group(self):
        request = httpx.Request("POST", "https://mcp.example/mcp")
        response = httpx.Response(
            429, headers={"Retry-After": "30"}, request=request
        )
        limited = httpx.HTTPStatusError(
            "rate limited", request=request, response=response
        )
        group = ExceptionGroup(
            "unhandled errors in a TaskGroup",
            [
                RuntimeError("noise"),
                ExceptionGroup("inner", [limited]),
            ],
        )

        mapped = map_mcp_error(group)

        self.assertEqual(mapped.kind, "ratelimit")
        self.assertEqual(mapped.retry_after, 30.0)

    def test_map_mcp_error_maps_mcp_timeout(self):
        from mcp.shared.exceptions import McpError
        from mcp.types import ErrorData

        mapped = map_mcp_error(
            McpError(ErrorData(code=408, message="request timed out"))
        )

        self.assertEqual(mapped.kind, "timeout")

    def test_read_api_key_env_wins_and_missing_file_is_none(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            key_file = base / "keys" / "parallel"
            key_file.parent.mkdir()
            key_file.write_text("  file-key \n", encoding="utf-8")

            with mock.patch.dict(os.environ, {"PARALLEL_API_KEY": "env-key"}):
                self.assertEqual(
                    read_api_key("keys/parallel", "PARALLEL_API_KEY", base),
                    "env-key",
                )
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertEqual(
                    read_api_key("keys/parallel", "PARALLEL_API_KEY", base),
                    "file-key",
                )
                self.assertIsNone(
                    read_api_key("keys/missing", "PARALLEL_API_KEY", base)
                )
                self.assertIsNone(read_api_key(None, "PARALLEL_API_KEY", base))


class RunSyncTests(unittest.TestCase):
    def test_join_timeout_returns_while_call_still_runs(self):
        started = time.monotonic()

        with self.assertRaises(ProviderError) as caught:
            run_sync(lambda: asyncio.sleep(0.5), join_timeout=0.05)

        elapsed = time.monotonic() - started
        self.assertEqual(caught.exception.kind, "timeout")
        self.assertLess(elapsed, 0.4)

    def test_value_is_returned_on_normal_completion(self):
        self.assertEqual(run_sync(lambda: asyncio.sleep(0, result=7)), 7)


class NestingTests(unittest.TestCase):
    def test_search_inside_running_event_loop_does_not_deadlock(self):
        payload = {"results": [{"url": "https://one.example/a", "title": "One",
                                "excerpts": ["body"]}]}

        async def outer():
            backend = ParallelBackend(
                call_factory=RecordingFactory(tool_result(payload=payload))
            )
            return backend.search("nested", limit=5)

        results = asyncio.run(outer())

        self.assertEqual([item.url for item in results], ["https://one.example/a"])


class BuildBackendsTests(unittest.TestCase):
    def setUp(self):
        self.env = support.TempEnv()

    def tearDown(self):
        self.env.cleanup()

    def build(self, providers, env):
        with mock.patch.dict(os.environ, env, clear=True):
            service = server.WebService(
                base_config(providers),
                state=self.env.state(),
                usage=self.env.usage(),
                clock=self.env.clock.time,
            )
        return service

    def test_enabled_remote_providers_are_built_with_keys(self):
        providers = {
            "ddgs": {"enabled": False},
            "parallel": {
                "enabled": True,
                "url": "https://mcp.parallel.ai/mcp",
                "apiKeyFile": "secrets/parallel_api_key",
            },
            "exa": {"enabled": True, "url": "https://mcp.exa.ai/mcp"},
        }
        service = self.build(providers, {"PARALLEL_API_KEY": "parallel-key"})

        self.assertEqual(set(service._backends), {"parallel", "exa"})
        self.assertEqual(
            service._backends["parallel"].headers,
            {"Authorization": "Bearer parallel-key"},
        )
        self.assertEqual(service._backends["exa"].headers, {})
        self.assertFalse(service._backends["parallel"].supports_recency)
        self.assertEqual(
            service._backends["parallel"].url, "https://mcp.parallel.ai/mcp"
        )

    def test_disabled_remote_providers_are_not_built(self):
        providers = {
            "parallel": {"enabled": False, "url": "https://mcp.parallel.ai/mcp"},
            "exa": {"enabled": False, "url": "https://mcp.exa.ai/mcp"},
        }
        service = self.build(providers, {})

        self.assertEqual(service._backends, {})


if __name__ == "__main__":
    unittest.main()
