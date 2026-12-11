import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from support import ResearchError, base_config

from backends.lumo import LumoClient


def completed(code=0, stdout="", stderr=""):
    return subprocess.CompletedProcess([], code, stdout=stdout, stderr=stderr)


class RecordingRunner:
    def __init__(self, result=None, error=None):
        self.result = result if result is not None else completed(stdout='{"ok":true,"text":"answer"}')
        self.error = error
        self.calls = []

    def __call__(self, command, **kwargs):
        self.calls.append({"command": command, "kwargs": kwargs})
        if self.error is not None:
            raise self.error
        return self.result


def client_for(runner, **overrides):
    config = base_config()["backends"]["lumo"]
    config.update(overrides)
    return LumoClient(
        config,
        Path("/tmp/counsel-cwd"),
        runner=runner,
        which=lambda name: "/usr/bin/lumo",
    )


class LumoCodeTests(unittest.TestCase):
    def test_command_is_counsel_only(self):
        runner = RecordingRunner()
        command = client_for(runner).build_command("question", thinking=True)
        self.assertEqual(command[0], "lumo")
        self.assertIn("-p", command)
        prompt = command[command.index("-p") + 1]
        self.assertIn("senior research advisor", prompt)
        self.assertIn("question", prompt)
        self.assertEqual(command[command.index("--output") + 1], "json")
        self.assertEqual(command[command.index("--mode") + 1], "plan")
        self.assertEqual(command[command.index("--provider") + 1], "lumo")
        self.assertEqual(command[command.index("--model") + 1], "lumo-max")
        self.assertIn("--full-replies", command)
        self.assertIn("--no-sync", command)
        self.assertIn("--reasoning", command)
        self.assertNotIn("--web-search", command)
        self.assertIn("--cwd", command)
        self.assertEqual(command[command.index("--cwd") + 1], "/tmp/counsel-cwd")

    def test_success_parses_json_and_removes_api_key_env(self):
        runner = RecordingRunner(completed(stdout='{"ok":true,"text":"counsel","session_id":"s","session_path":""}'))
        with mock.patch.dict(os.environ, {"LUMO_API_KEY": "must-not-be-used"}):
            result = client_for(runner).run("question", thinking=False)
        self.assertEqual(result.text, "counsel")
        self.assertEqual(result.model, "lumo-max")
        self.assertNotIn("--reasoning", runner.calls[0]["command"])
        self.assertNotIn("LUMO_API_KEY", runner.calls[0]["kwargs"]["env"])
        self.assertEqual(runner.calls[0]["kwargs"]["stdin"], subprocess.DEVNULL)
        self.assertEqual(runner.calls[0]["kwargs"]["timeout"], 600)

    def test_json_error_is_classified(self):
        runner = RecordingRunner(completed(stdout='{"ok":false,"text":"rate limit reached"}'))
        with self.assertRaises(ResearchError) as ctx:
            client_for(runner).run("q", True)
        self.assertEqual(ctx.exception.code, "quota_exhausted")

    def test_auth_error_is_classified(self):
        runner = RecordingRunner(completed(code=1, stderr="please log in to Lumo"))
        with self.assertRaises(ResearchError) as ctx:
            client_for(runner).run("q", True)
        self.assertEqual(ctx.exception.code, "auth_expired")
        self.assertIn("lumo login", ctx.exception.detail)

    def test_malformed_output_is_backend_error(self):
        runner = RecordingRunner(completed(stdout="not json"))
        with self.assertRaises(ResearchError) as ctx:
            client_for(runner).run("q", True)
        self.assertEqual(ctx.exception.code, "backend_error")

    def test_empty_text_is_backend_error(self):
        runner = RecordingRunner(completed(stdout='{"ok":true,"text":""}'))
        with self.assertRaises(ResearchError) as ctx:
            client_for(runner).run("q", True)
        self.assertEqual(ctx.exception.code, "backend_error")

    def test_missing_binary_is_not_running(self):
        client = LumoClient(
            base_config()["backends"]["lumo"],
            Path("/tmp"),
            runner=RecordingRunner(),
            which=lambda name: None,
        )
        with self.assertRaises(ResearchError) as ctx:
            client.run("q", True)
        self.assertEqual(ctx.exception.code, "not_running")

    def test_timeout(self):
        runner = RecordingRunner(error=subprocess.TimeoutExpired(["lumo"], 600))
        with self.assertRaises(ResearchError) as ctx:
            client_for(runner, timeout_s=0.1).run("q", True)
        self.assertEqual(ctx.exception.code, "timeout")

    def test_privacy_and_cleanup(self):
        with tempfile.TemporaryDirectory() as home:
            sessions = Path(home) / "sessions"
            sessions.mkdir()
            session_file = sessions / "session.jsonl"
            session_file.write_text("{}", encoding="utf-8")
            runner = RecordingRunner(
                completed(stdout=json.dumps({"ok": True, "text": "answer", "session_path": str(session_file)}))
            )
            with mock.patch.dict(os.environ, {"LUMO_HOME": home}):
                client = client_for(runner, privacy=True)
                command = client.build_command("q", True)
                self.assertIn("--privacy", command)
                client.run("q", True)
            self.assertFalse(session_file.exists())

    def test_check_version(self):
        runner = RecordingRunner(completed(stdout="lumo 0.6.4"))
        self.assertTrue(client_for(runner).check_version())
        self.assertEqual(runner.calls[0]["command"], ["lumo", "--version"])


if __name__ == "__main__":
    unittest.main()
