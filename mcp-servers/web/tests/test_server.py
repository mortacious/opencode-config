import json
import threading
import unittest
from pathlib import Path

import support
from support import FakeBackend, ProviderError, TempEnv, base_config, hit

import server
from backends.ddgs_backend import DdgsBackend, map_error, parse_retry_after


THREE_PROVIDERS = {
    "a": {"enabled": True, "weight": 1, "dailySoftBudget": None},
    "b": {"enabled": True, "weight": 1, "dailySoftBudget": None},
    "c": {"enabled": True, "weight": 1, "dailySoftBudget": None},
}


class SearchTestCase(unittest.TestCase):
    def setUp(self):
        self.env = TempEnv()

    def tearDown(self):
        self.env.cleanup()

    def make_service(self, providers, backends, **config):
        cfg = base_config(providers)
        cfg.update(config)
        return self.env.service(cfg, backends)


class SpreadTests(SearchTestCase):
    def test_spread_assigns_one_provider_per_query_in_parallel(self):
        barrier = threading.Barrier(3)
        backends = {
            "a": FakeBackend("a", {"one": [hit("A", "https://a.example/1")]}, barrier=barrier),
            "b": FakeBackend("b", {"two": [hit("B", "https://b.example/2")]}, barrier=barrier),
            "c": FakeBackend("c", {"three": [hit("C", "https://c.example/3")]}, barrier=barrier),
        }
        service = self.make_service(THREE_PROVIDERS, backends)

        text = service.search(["one", "two", "three"])

        self.assertNotIn("all_providers_failed", text)
        self.assertIn("q1: one -> a", text)
        self.assertIn("q2: two -> b", text)
        self.assertIn("q3: three -> c", text)
        self.assertEqual([call["query"] for call in backends["a"].calls], ["one"])
        self.assertEqual([call["query"] for call in backends["b"].calls], ["two"])
        self.assertEqual([call["query"] for call in backends["c"].calls], ["three"])
        state = json.loads(self.env.state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["pointer"], 3)

    def test_weighted_round_robin_uses_weights(self):
        state = self.env.state()
        specs = [server.ProviderSpec("a", weight=2), server.ProviderSpec("b", weight=1)]
        picks = [state.assign(specs) for _ in range(6)]
        self.assertEqual(picks, ["a", "a", "b", "a", "a", "b"])

    def test_spread_rejects_too_many_queries(self):
        backend = FakeBackend("ddgs")
        service = self.make_service(
            {"ddgs": {"enabled": True, "weight": 1}}, {"ddgs": backend}, maxQueriesPerCall=2
        )
        text = service.search(["one", "two", "three"])
        self.assertIn("error: invalid_request", text)
        self.assertIn("at most 2 queries per call", text)
        self.assertEqual(backend.calls, [])


class WideTests(SearchTestCase):
    def test_wide_sends_each_query_to_every_healthy_provider(self):
        backend = FakeBackend(
            "ddgs",
            {
                "one": [hit("One", "https://example.org/1")],
                "two": [hit("Two", "https://example.org/2")],
            },
        )
        service = self.make_service({"ddgs": {"enabled": True, "weight": 2}}, {"ddgs": backend})

        text = service.search(["one", "two"], mode="wide")

        self.assertEqual(len(backend.calls), 2)
        self.assertEqual({call["query"] for call in backend.calls}, {"one", "two"})
        self.assertIn("q1: one -> ddgs", text)
        self.assertIn("q2: two -> ddgs", text)
        self.assertIn("https://example.org/1", text)


class MergeTests(SearchTestCase):
    def test_dedupe_normalizes_urls_and_fuses_ranks(self):
        backends = {
            "a": FakeBackend(
                "a",
                {
                    "shared": [
                        hit("Same", "http://Example.com/page/?utm_source=x#frag", "short"),
                        hit("Unique A", "https://a.example/x"),
                    ]
                },
            ),
            "b": FakeBackend(
                "b",
                {"shared": [hit("Same page", "https://example.com/page", "a longer body")]},
            ),
        }
        service = self.make_service(
            {
                "a": {"enabled": True, "weight": 1},
                "b": {"enabled": True, "weight": 1},
            },
            backends,
        )

        text = service.search(["shared"], mode="wide")

        self.assertEqual(text.count("https://example.com/page"), 1)
        self.assertIn("[a, b]", text)
        self.assertIn("a longer body", text)
        self.assertLess(text.index("https://example.com/page"), text.index("https://a.example/x"))

    def test_output_respects_limit_and_max_results_total(self):
        first = [hit(f"One {i}", f"https://cap.example/one/{i}") for i in range(10)]
        second = [hit(f"Two {i}", f"https://cap.example/two/{i}") for i in range(10)]
        backend = FakeBackend("ddgs", {"q1": first, "q2": second})
        service = self.make_service(
            {"ddgs": {"enabled": True, "weight": 2}}, {"ddgs": backend}, maxResultsTotal=3
        )

        text = service.search(["q1", "q2"], limit=2)

        numbered = [
            line for line in text.splitlines() if line[:1].isdigit() and ". " in line
        ]
        self.assertEqual(len(numbered), 3)
        self.assertEqual([call["limit"] for call in backend.calls], [2, 2])

    def test_all_providers_cooling_returns_error_block(self):
        backend = FakeBackend("ddgs", {"q": [hit("Hit", "https://example.org/1")]})
        service = self.make_service({"ddgs": {"enabled": True, "weight": 1}}, {"ddgs": backend})
        service.state.record_failure("ddgs", "rate limited")

        text = service.search(["q"])

        self.assertIn("error: all_providers_failed", text)
        self.assertEqual(backend.calls, [])


class CooldownStatusTests(SearchTestCase):
    def test_fallback_cooldown_state_file_and_status(self):
        backend_a = FakeBackend(
            "a", error=ProviderError("ratelimit", "slow down", retry_after=30)
        )
        backend_b = FakeBackend("b", {"q": [hit("B", "https://b.example/1")]})
        service = self.make_service(
            {
                "a": {"enabled": True, "weight": 1},
                "b": {"enabled": True, "weight": 1},
            },
            {"a": backend_a, "b": backend_b},
        )

        text = service.search(["q"])

        self.assertIn("q1: q -> b", text)
        self.assertIn("[b]", text)
        state = json.loads(self.env.state_path.read_text(encoding="utf-8"))
        self.assertIn("a", state["cooldowns"])
        self.assertAlmostEqual(
            state["cooldowns"]["a"]["until"], self.env.clock.value + 30, delta=0.01
        )
        self.assertEqual(state["days"][list(state["days"])[0]]["a"], 1)

        status = service.status()
        self.assertIn("provider: a", status)
        self.assertIn("health: cooling down until", status)
        self.assertIn("calls_today: 1", status)
        self.assertIn("last_error: slow down", status)
        self.assertIn("provider: b", status)
        self.assertIn("health: healthy", status)

        self.env.clock.advance(31)
        state = service.state.snapshot()
        self.assertLessEqual(server.cooldown_until(state, "a"), self.env.clock.value)
        self.assertIn("health: healthy", service.status())

    def test_disabled_providers_are_reported_but_not_called(self):
        backend = FakeBackend("ddgs", {"q": [hit("Hit", "https://example.org/1")]})
        service = self.make_service(
            {
                "ddgs": {"enabled": True, "weight": 2},
                "parallel": {"enabled": False, "weight": 2, "url": "https://mcp.parallel.ai/mcp"},
            },
            {"ddgs": backend},
        )
        status = service.status()
        self.assertIn("provider: parallel", status)
        self.assertIn("enabled: false", status)
        self.assertIn("health: disabled", status)
        text = service.search(["q"], providers=["parallel"])
        self.assertIn("error: invalid_request", text)
        self.assertEqual(backend.calls, [])


class UsageStatePrivacyTests(SearchTestCase):
    def test_state_and_usage_contain_no_query_text(self):
        token = "zebra-unicorn-4242"
        backend = FakeBackend("ddgs", {token: [hit("Hit", "https://example.org/x")]})
        service = self.make_service({"ddgs": {"enabled": True, "weight": 1}}, {"ddgs": backend})

        service.search([token])

        state_text = self.env.state_path.read_text(encoding="utf-8")
        usage_text = self.env.usage_path.read_text(encoding="utf-8")
        self.assertNotIn(token, state_text)
        self.assertNotIn(token, usage_text)
        entry = json.loads(usage_text.strip().splitlines()[-1])
        self.assertEqual(set(entry), {"date", "provider", "mode", "results", "error"})
        self.assertEqual(entry["provider"], "ddgs")
        self.assertEqual(entry["mode"], "spread")
        self.assertEqual(entry["results"], 1)
        self.assertIsNone(entry["error"])

    def test_failure_detail_is_sanitized_in_state_and_log(self):
        token = "secret-query-token"
        backend = FakeBackend(
            "ddgs", error=ProviderError("error", f"provider rejected {token}")
        )
        service = self.make_service({"ddgs": {"enabled": True, "weight": 1}}, {"ddgs": backend})

        service.search([token])

        state_text = self.env.state_path.read_text(encoding="utf-8")
        usage_text = self.env.usage_path.read_text(encoding="utf-8")
        self.assertNotIn(token, state_text)
        self.assertNotIn(token, usage_text)
        self.assertIn("[query]", state_text)
        self.assertIn("[query]", usage_text)


class FetchTests(SearchTestCase):
    def test_fetch_error_path(self):
        backend = FakeBackend("ddgs", error=ProviderError("error", "blocked by site"))
        service = self.make_service({"ddgs": {"enabled": True, "weight": 1}}, {"ddgs": backend})

        text = service.fetch("https://example.org/page")

        self.assertIn("error: fetch_failed", text)
        self.assertIn("blocked by site", text)
        entry = json.loads(self.env.usage_path.read_text(encoding="utf-8").strip().splitlines()[-1])
        self.assertEqual(entry["mode"], "fetch")
        self.assertEqual(entry["results"], 0)
        self.assertIn("blocked by site", entry["error"])

    def test_fetch_truncates_with_note(self):
        backend = FakeBackend("ddgs")
        backend.fetch_content = "x" * 100
        service = self.make_service({"ddgs": {"enabled": True, "weight": 1}}, {"ddgs": backend})

        text = service.fetch("https://example.org/page", max_chars=10)

        self.assertIn("provider: ddgs", text)
        self.assertIn("x" * 10, text)
        self.assertNotIn("x" * 11, text)
        self.assertIn("[truncated at 10 characters]", text)


class DdgsBackendTests(unittest.TestCase):
    def test_search_maps_results_and_passes_options(self):
        class Client:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def text(self, query, **kwargs):
                self.calls.append((query, kwargs))
                return [{"title": " T ", "href": "https://example.org/1", "body": " body "}]

        client = Client()
        backend = DdgsBackend(timeout=7, client_factory=lambda: client)

        results = backend.search("q", 3, "week")

        self.assertEqual(client.calls[0][0], "q")
        self.assertEqual(client.calls[0][1]["max_results"], 3)
        self.assertEqual(client.calls[0][1]["backend"], "auto")
        self.assertEqual(client.calls[0][1]["timelimit"], "w")
        self.assertEqual(results[0].title, "T")
        self.assertEqual(results[0].url, "https://example.org/1")

    def test_http_429_maps_to_ratelimit_with_retry_after(self):
        error = map_error(RuntimeError("HTTP 429: retry after 42 seconds"))
        self.assertEqual(error.kind, "ratelimit")
        self.assertEqual(error.retry_after, 42.0)

    def test_timeout_maps_to_timeout(self):
        error = map_error(TimeoutError("timed out"))
        self.assertEqual(error.kind, "timeout")

    def test_parse_retry_after(self):
        self.assertEqual(parse_retry_after("Retry-After: 12"), 12.0)
        self.assertEqual(parse_retry_after("retry after 1.5"), 1.5)
        self.assertIsNone(parse_retry_after("no hint here"))

    def test_requirements_do_not_enable_dht(self):
        requirements = (Path(__file__).resolve().parents[1] / "requirements.txt").read_text(
            encoding="utf-8"
        )
        self.assertIn("ddgs", requirements)
        self.assertNotIn("dht", requirements.lower())


if __name__ == "__main__":
    unittest.main()
