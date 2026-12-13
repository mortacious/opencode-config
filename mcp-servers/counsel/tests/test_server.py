import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

import support
from support import ResearchError, StubClaude, StubLumo, TempAgent, config_copy, image_bytes

import server


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.agent = TempAgent()
        self.workspace = self.agent.path / "workspace"
        self.workspace.mkdir()
        self.config = config_copy()
        self.config["backends"]["claude"]["cwd"] = str(self.agent.path / "counsel-cwd")
        self.config["backends"]["lumo"]["cwd"] = str(self.agent.path / "counsel-cwd")
        self.lumo = StubLumo()
        self.claude = StubClaude()
        self.service = self.make_service()

    def tearDown(self):
        self.agent.cleanup()

    def make_service(self, **kwargs):
        return server.ResearchService(
            kwargs.pop("config", self.config),
            self.agent.path,
            workspace=kwargs.pop("workspace", self.workspace),
            lumo_client=kwargs.pop("lumo_client", self.lumo),
            claude_client=kwargs.pop("claude_client", self.claude),
            quota=kwargs.pop("quota", server.QuotaStore()),
            **kwargs,
        )

    # -- basic answers ---------------------------------------------------

    def test_research_header_for_lumo(self):
        text = self.service.research("What is new?", backend="lumo", paths=[])
        self.assertIn("backend: lumo", text)
        self.assertIn("model: lumo-max", text)
        self.assertIn("thinking: on", text)
        self.assertIn("attachments: none", text)
        self.assertIn("quota: unknown", text)
        self.assertNotIn("fallback:", text)
        self.assertIn("\n---\n", text)
        self.assertIn("Sources: https://example.org", text)
        self.assertEqual(len(self.lumo.calls), 1)

    def test_research_header_for_claude(self):
        text = self.service.research("What is new?", backend="claude", thinking=False)
        self.assertIn("backend: claude", text)
        self.assertIn("model: claude-opus-4-6", text)
        self.assertIn("thinking: off", text)
        self.assertEqual(self.claude.calls[0]["dirs"], [])
        self.assertFalse(self.claude.calls[0]["thinking"])

    def test_auto_is_not_a_backend(self):
        text = self.service.research("q", backend="auto", paths=[])
        self.assertIn("error: backend_error", text)
        self.assertIn("backend must be lumo or claude", text)
        self.assertEqual(self.lumo.calls, [])
        self.assertEqual(self.claude.calls, [])

    def test_lumo_not_running_is_reported_without_other_call(self):
        self.lumo.error = ResearchError("not_running", "the lumo binary is not reachable")
        text = self.service.research("q", backend="lumo", paths=[])
        self.assertIn("backend: lumo\nerror: not_running", text)
        self.assertEqual(self.claude.calls, [])

    # -- counsel-only files ---------------------------------------------

    def test_paths_are_not_supported_by_counsel_backends(self):
        for backend in ("lumo", "claude"):
            text = self.service.research("q", backend=backend, paths=[str(self.workspace)])
            self.assertIn("error: files_not_supported", text)
            self.assertIn(f"backend {backend} cannot read files", text)
        self.assertEqual(self.lumo.calls, [])
        self.assertEqual(self.claude.calls, [])

    def test_default_paths_are_empty(self):
        text = self.service.research("q", backend="lumo")
        self.assertIn("backend: lumo", text)
        self.assertEqual(len(self.lumo.calls), 1)

    def test_deny_rules_from_config_are_absolute(self):
        rules = server._deny_rules(self.config, self.agent.path)
        self.assertIn("Read(//**/.env*)", rules)
        self.assertTrue(any(rule.startswith("Read(//") and "secrets" in rule for rule in rules))

    # -- secret check ----------------------------------------------------

    def test_secret_question_refused_without_call(self):
        text = self.service.research("Use sk-" + "a" * 24 + " for this", backend="lumo", paths=[])
        self.assertIn("error: refused_secret", text)
        self.assertIn("the question seems to contain a secret.", text)
        self.assertEqual(self.lumo.calls, [])
        self.assertEqual(self.claude.calls, [])

    def test_secret_in_text_attachment_refused(self):
        secret = self.workspace / "notes.txt"
        secret.write_text("token = 'ghp_" + "a" * 24 + "'", encoding="utf-8")
        text = self.service.research("summarize", backend="claude", paths=[], attachments=[str(secret)])
        self.assertIn("error: refused_secret", text)
        self.assertEqual(self.claude.calls, [])

    # -- profile ---------------------------------------------------------

    def write_profile(self, name: str, deny: list[str]):
        profile_dir = self.agent.path / "profiles" / name
        profile_dir.mkdir(parents=True, exist_ok=True)
        (profile_dir / "roles.json").write_text(
            json.dumps({"tools": {"deny": deny}}), encoding="utf-8"
        )

    def test_profile_denies_matching_tool(self):
        self.write_profile("blocked-profile", ["counsel_*"])
        with mock.patch.object(server, "_profile_name", return_value="blocked-profile"):
            self.assertTrue(server.profile_denies(self.agent.path, self.workspace, "counsel_ask"))
            self.assertFalse(server.profile_denies(self.agent.path, self.workspace, "other_tool"))
            self.assertFalse(server.profile_denies(self.agent.path, None, "counsel_ask"))

    def test_profile_without_deny_allows_tool(self):
        self.write_profile("open-profile", [])
        with mock.patch.object(server, "_profile_name", return_value="open-profile"):
            self.assertFalse(server.profile_denies(self.agent.path, self.workspace, "counsel_ask"))

    def test_profile_lookup_failure_allows_tool(self):
        with mock.patch.object(server, "_profile_name", return_value="missing-profile"):
            self.assertFalse(server.profile_denies(self.agent.path, self.workspace, "counsel_ask"))

    def test_profile_denial_returns_disabled_by_profile(self):
        self.write_profile("blocked-profile", ["counsel_*"])
        with mock.patch.object(server, "_profile_name", return_value="blocked-profile"):
            text = self.service.research("q", backend="lumo", paths=[])
            self.assertIn("error: disabled_by_profile", text)
            self.assertIn("error: disabled_by_profile", self.service.research_compare("q", paths=[]))
            self.assertIn("error: disabled_by_profile", self.service.research_status(refresh=False))
        self.assertEqual(self.lumo.calls, [])
        self.assertEqual(self.claude.calls, [])

    # -- quota -----------------------------------------------------------

    def test_min_headroom_over_100_returns_quota_low_without_call(self):
        text = self.service.research("q", backend="claude", min_headroom_percent=101)
        self.assertIn("error: quota_low", text)
        self.assertEqual(self.claude.calls, [])

    def test_min_headroom_uses_usage_report(self):
        usage = "Current session: 5-hour limit 94% used, resets at 2026-01-01T10:00:00Z; seven day 10% used"
        quota = server.QuotaStore(usage_runner=lambda: usage)
        service = self.make_service(quota=quota)
        text = service.research("q", backend="claude", min_headroom_percent=20)
        self.assertIn("error: quota_low", text)
        self.assertEqual(self.claude.calls, [])

    def test_status_shows_enabled_reachable_and_quota(self):
        quota = server.QuotaStore()
        quota.record_events(
            [
                {
                    "status": "allowed_warning",
                    "utilization": 77,
                    "resetsAt": 1700000000,
                    "rateLimitType": "five_hour",
                }
            ]
        )
        service = self.make_service(quota=quota)
        text = service.research_status(refresh=False)
        self.assertIn("backend: lumo\nenabled: true\nreachable: true", text)
        self.assertIn("backend: claude", text)
        self.assertIn("quota: five_hour 77%", text)

    def test_status_unknown_quota_has_reason(self):
        self.claude._available = False
        self.lumo._available = False
        text = self.service.research_status(refresh=False)
        self.assertIn("backend: lumo\nenabled: true\nreachable: false", text)
        self.assertIn("quota: unknown (no usage data", text)

    def test_quota_parse_usage_text(self):
        windows = server._parse_usage_text(
            "five-hour limit: 12.5% used, resets at 2026-02-03T04:05:06Z\nseven day 40% used"
        )
        self.assertAlmostEqual(windows["five_hour"]["utilization"], 12.5)
        self.assertAlmostEqual(windows["seven_day"]["utilization"], 40.0)
        self.assertIn("resetsAt", windows["five_hour"])

    def test_quota_report_format(self):
        quota = server.QuotaStore(clock=lambda: 1000)
        quota.record_events([{"status": "allowed_warning", "utilization": 55, "rateLimitType": "seven_day"}])
        text, known, _ = quota.report()
        self.assertTrue(known)
        self.assertIn("seven_day 55%", text)
        self.assertIn("source rate_limit_event", text)
        self.assertIn("age 0 minutes", text)

    # -- compare ---------------------------------------------------------

    def test_compare_two_sections(self):
        text = self.service.research_compare("q", paths=[])
        self.assertIn("=== lumo ===", text)
        self.assertIn("=== claude ===", text)
        self.assertIn("Compare the two answers", text)
        self.assertEqual(len(self.lumo.calls), 1)
        self.assertEqual(len(self.claude.calls), 1)

    def test_compare_one_error_returns_answer_and_error_block(self):
        self.claude.error = ResearchError("quota_exhausted", "limit reached")
        text = self.service.research_compare("q", paths=[])
        self.assertIn("=== lumo ===", text)
        self.assertIn("backend: claude\nerror: quota_exhausted", text)
        self.assertIn("Comparison was not possible: claude failed.", text)

    def test_compare_single_enabled_backend(self):
        self.config["backends"]["lumo"]["enabled"] = False
        service = self.make_service(config=self.config)
        text = service.research_compare("q", paths=[])
        self.assertIn("=== claude ===", text)
        self.assertIn("Comparison was not possible: only one backend is enabled.", text)

    # -- attachments -----------------------------------------------------

    def make_text(self, name="notes.txt", value="alpha beta"):
        path = self.workspace / name
        path.write_text(value, encoding="utf-8")
        return path

    def make_image(self, name="figure.png"):
        path = self.workspace / name
        path.write_bytes(image_bytes())
        return path

    def test_text_attachments_for_both_backends(self):
        text_file = self.make_text()
        for backend, stub in (("lumo", self.lumo), ("claude", self.claude)):
            text = self.service.research(
                "describe", backend=backend, paths=[], attachments=[str(text_file)]
            )
            self.assertIn("attachments: 1 text, 0 images", text)
            call = stub.calls[-1]
            self.assertIn("--- attachment:", call["text"])
            self.assertIn("alpha beta", call["text"])
            self.assertIn("--- end attachment ---", call["text"])

    def test_image_attachments_are_not_supported(self):
        image = self.make_image()
        for backend in ("lumo", "claude"):
            text = self.service.research("describe", backend=backend, paths=[], attachments=[str(image)])
            self.assertIn("error: attachment_not_supported", text)
        self.assertEqual(self.lumo.calls, [])
        self.assertEqual(self.claude.calls, [])

    def test_text_sum_over_limit(self):
        self.config["attachments"]["max_text_bytes"] = 10
        service = self.make_service(config=self.config)
        path = self.make_text(value="0123456789abcdef")
        text = service.research("q", backend="lumo", paths=[], attachments=[str(path)])
        self.assertIn("error: attachment_too_large", text)
        self.assertEqual(self.lumo.calls, [])

    # -- system prompt ---------------------------------------------------

    def test_system_prompt_reaches_stubs(self):
        self.service.research("q", backend="lumo", paths=[], system_prompt="ADVISE")
        self.assertEqual(self.lumo.system_prompts[-1], "ADVISE")
        self.service.research("q", backend="claude", paths=[], system_prompt="ADVISE")
        self.assertEqual(self.claude.system_prompts[-1], "ADVISE")
        self.service.research_compare("q", paths=[], system_prompt="ADVISE")
        self.assertEqual(self.lumo.system_prompts[-1], "ADVISE")
        self.assertEqual(self.claude.system_prompts[-1], "ADVISE")
        self.service.research("q", backend="lumo", paths=[])
        self.assertIsNone(self.lumo.system_prompts[-1])

    # -- stance precommit --------------------------------------------------

    def test_stance_reaches_lumo_and_claude_prompts_before_question(self):
        stance = "Ship the smaller change behind a flag."
        for backend, stub in (("lumo", self.lumo), ("claude", self.claude)):
            self.service.research(
                "Should we ship the larger rewrite?", backend=backend, paths=[], stance=stance
            )
            prompt = stub.calls[-1]["text"]
            self.assertIn(
                "The primary's current position (critique it; do not merely agree):\n" + stance,
                prompt,
            )
            self.assertLess(
                prompt.index("The primary's current position"),
                prompt.index("Should we ship the larger rewrite?"),
            )

    def test_stance_reaches_compare_prompts(self):
        stance = "Ship the smaller change behind a flag."
        self.service.research_compare("Should we ship the larger rewrite?", paths=[], stance=stance)
        for stub in (self.lumo, self.claude):
            self.assertIn(stance, stub.calls[-1]["text"])
            self.assertIn("critique it; do not merely agree", stub.calls[-1]["text"])

    def test_stance_is_stripped_in_prompt(self):
        self.service.research("q", backend="lumo", paths=[], stance="  Ship it.  ")
        prompt = self.lumo.calls[-1]["text"]
        self.assertIn("do not merely agree):\nShip it.\n\nq", prompt)


class StanceTests(unittest.TestCase):
    def test_validate_stance_requires_a_non_empty_string(self):
        self.assertEqual(server.validate_stance(None), "invalid_stance")
        self.assertEqual(server.validate_stance(17), "invalid_stance")
        self.assertEqual(server.validate_stance(""), "invalid_stance")
        self.assertEqual(server.validate_stance("   "), "invalid_stance")
        self.assertIsNone(server.validate_stance("ship it"))
        self.assertIsNone(server.validate_stance("  " + "a" * 2000 + "  "))

    def test_validate_stance_rejects_oversized(self):
        self.assertIsNone(server.validate_stance("a" * 2000))
        self.assertEqual(server.validate_stance("a" * 2001), "invalid_stance")

    def test_ask_and_compare_refuse_empty_or_oversized_stance(self):
        import asyncio

        need = "a" * 20
        cases = (
            (server.ask, {"question": "q", "backend": "lumo"}),
            (server.compare, {"question": "q"}),
        )
        for handler, kwargs in cases:
            for bad in ("", "   ", "a" * 2001):
                text = asyncio.run(handler(need=need, stance=bad, **kwargs))
                self.assertIn("error: invalid_stance", text)
                self.assertIn("write your own recommendation first", text)


class NeedTests(unittest.TestCase):
    def test_validate_need_requires_twenty_characters(self):
        self.assertEqual(server.validate_need(None), "need_required")
        self.assertEqual(server.validate_need(17), "need_required")
        self.assertEqual(server.validate_need(""), "need_required")
        self.assertEqual(server.validate_need("   "), "need_required")
        self.assertEqual(server.validate_need("a" * 19), "need_required")
        self.assertIsNone(server.validate_need("a" * 20))
        self.assertIsNone(server.validate_need("  " + "a" * 20 + "  "))


class ModeTests(unittest.TestCase):
    def test_mode_prompt_uses_configured_strings(self):
        config = {"modes": {"research": "research prompt", "advise": "advise prompt"}}
        self.assertEqual(server.mode_prompt(config, "research"), "research prompt")
        self.assertEqual(server.mode_prompt(config, "advise"), "advise prompt")

    def test_mode_prompt_returns_none_for_unknown_or_invalid(self):
        self.assertIsNone(server.mode_prompt({"modes": {"research": "p"}}, "unknown"))
        self.assertIsNone(server.mode_prompt({}, "research"))
        self.assertIsNone(server.mode_prompt({"modes": "research"}, "research"))
        self.assertIsNone(server.mode_prompt({"modes": {"research": ""}}, "research"))
        self.assertIsNone(server.mode_prompt({"modes": {"research": "   "}}, "research"))
        self.assertIsNone(server.mode_prompt(None, "research"))


class UsageLogTests(unittest.TestCase):
    def test_record_usage_appends_sanitized_json_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "logs" / "usage.jsonl"
            question = "what did I try and what knowledge am I missing"
            stance = "ship the smaller change behind a flag"
            with mock.patch.object(server, "USAGE_LOG", path):
                server.record_usage("research", "lumo", question, stance)
            lines = path.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 1)
            entry = json.loads(lines[0])
            self.assertEqual(
                set(entry), {"date", "mode", "backend", "need_length", "stance_length"}
            )
            self.assertEqual(entry["mode"], "research")
            self.assertEqual(entry["backend"], "lumo")
            self.assertEqual(entry["need_length"], len(question))
            self.assertEqual(entry["stance_length"], len(stance))
            self.assertNotIn(question, lines[0])
            self.assertNotIn(stance, lines[0])
            self.assertIsNotNone(datetime.fromisoformat(entry["date"]).tzinfo)


class WiringTests(unittest.TestCase):
    def test_tools_registered_and_backend_is_required(self):
        import asyncio

        tools = asyncio.run(server.mcp.list_tools())
        self.assertEqual({tool.name for tool in tools}, {"ask", "compare", "status"})
        ask_tool = next(tool for tool in tools if tool.name == "ask")
        compare_tool = next(tool for tool in tools if tool.name == "compare")
        properties = ask_tool.inputSchema["properties"]
        self.assertIn("backend", properties)
        self.assertIn("backend", ask_tool.inputSchema.get("required", []))
        for name, tool in (("ask", ask_tool), ("compare", compare_tool)):
            self.assertIn("stance", tool.inputSchema["properties"], name)
            self.assertIn("stance", tool.inputSchema.get("required", []), name)
        self.assertNotIn("depth", properties)
        self.assertNotIn("ctx", properties)

    def test_shipped_config(self):
        config = server.load_config(support.ROOT.parents[1] / "counsel.json")
        self.assertTrue(config["backends"]["lumo"]["enabled"])
        self.assertTrue(config["backends"]["claude"]["enabled"])
        self.assertEqual(config["backends"]["lumo"]["provider"], "lumo")
        self.assertEqual(config["backends"]["lumo"]["model"], "lumo-max")
        self.assertNotIn("base_url", config["backends"]["lumo"])
        self.assertNotIn("api_key_file", config["backends"]["lumo"])
        self.assertFalse(config["capabilities"]["lumo"]["files"])
        self.assertFalse(config["capabilities"]["claude"]["files"])
        self.assertIn("research", config["modes"])
        self.assertIn("advise", config["modes"])
        self.assertNotIn("routing", config)


if __name__ == "__main__":
    unittest.main()
