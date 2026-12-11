"""Unit tests for the web-pool MCP server (no network)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402

REPO_ROOT = ROOT.parents[1]
STATUS_LINE = "web pool: ddgs=enabled; parallel=disabled; exa=disabled"


class WebPoolStatusTests(unittest.TestCase):
    def test_repo_web_json_parses(self):
        config = json.loads((REPO_ROOT / "web.json").read_text(encoding="utf-8"))
        self.assertEqual(server.load_config(REPO_ROOT / "web.json"), config)
        self.assertEqual(set(config["providers"]), {"ddgs", "parallel", "exa"})
        self.assertTrue(config["providers"]["ddgs"]["enabled"])
        self.assertFalse(config["providers"]["parallel"]["enabled"])
        self.assertFalse(config["providers"]["exa"]["enabled"])
        self.assertEqual(config["timeoutSeconds"], 30)
        self.assertEqual(config["maxQueriesPerCall"], 6)
        self.assertEqual(config["maxResultsTotal"], 20)

    def test_status_reports_enabled_and_disabled(self):
        self.assertEqual(server.status(), STATUS_LINE)

    def test_missing_config_is_fail_soft(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "web.json"
            with mock.patch.object(server, "CONFIG_PATH", missing):
                self.assertEqual(server.status(), "web pool: config unavailable")


if __name__ == "__main__":
    unittest.main()
