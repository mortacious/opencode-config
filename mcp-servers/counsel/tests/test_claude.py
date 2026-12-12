import io
import json
import signal
import time
import unittest
from pathlib import Path
from unittest import mock

from support import ResearchError, base_config

from backends.claude import ClaudeClient


class RecordingStdin:
    def __init__(self):
        self.chunks = []

    def write(self, value):
        self.chunks.append(value)
        return len(value)

    def close(self):
        pass

    def getvalue(self):
        return "".join(self.chunks)


class FakeProc:
    def __init__(self, lines, returncode=0, stderr=""):
        self.stdout = list(lines)
        self.stderr = stderr
        self.stdin = RecordingStdin()
        self._declared_returncode = returncode
        self.returncode = returncode if not lines else None
        self.signals = []

    def poll(self):
        return self.returncode

    def send_signal(self, signum):
        self.signals.append(signum)
        self.returncode = -2

    def terminate(self):
        self.signals.append("terminate")
        self.returncode = -15

    def kill(self):
        self.signals.append("kill")
        self.returncode = -9


def event(**payload):
    return json.dumps(payload) + "\n"


def client_for(proc, **kwargs):
    config = base_config()["backends"]["claude"]
    config.update(kwargs)
    return ClaudeClient(
        config,
        Path("/tmp/counsel-cwd"),
        ["Read(//home/u/.ssh)", "Read(//**/.env*)"],
        popen_factory=lambda *a, **kw: proc,
        which=lambda name: "/usr/bin/claude",
    )


class ClaudeTests(unittest.TestCase):
    def test_command_flags_and_dirs(self):
        client = client_for(FakeProc([]))
        command = client.build_command([Path("/a"), Path("/b"), Path("/a")])
        self.assertIn("-p", command)
        self.assertEqual(command[command.index("--input-format") + 1], "stream-json")
        self.assertEqual(command[command.index("--output-format") + 1], "stream-json")
        self.assertIn("--verbose", command)
        self.assertEqual(command[command.index("--permission-mode") + 1], "dontAsk")
        self.assertNotIn("--allowedTools", command)
        disallowed = command[command.index("--disallowedTools") + 1]
        self.assertIn("Read,Grep,Glob", disallowed)
        self.assertIn("WebSearch,WebFetch", disallowed)
        self.assertIn("Bash,Edit,Write,NotebookEdit", disallowed)
        dirs = [command[index + 1] for index, value in enumerate(command) if value == "--add-dir"]
        self.assertEqual(dirs, ["/a", "/b"])
        settings = json.loads(command[command.index("--settings") + 1])
        self.assertIn("Read(//**/.env*)", settings["permissions"]["deny"])

    def test_success_result_and_model(self):
        proc = FakeProc(
            [
                event(type="system", subtype="init", model="claude-opus-4-6"),
                event(type="result", is_error=False, result="answer with sources"),
            ]
        )
        client = client_for(proc)
        result = client.run("question", [], [], True)
        self.assertEqual(result.text, "answer with sources")
        self.assertEqual(result.model, "claude-opus-4-6")
        sent = json.loads(proc.stdin.getvalue())
        self.assertEqual(sent["type"], "user")
        self.assertEqual(sent["message"]["role"], "user")
        self.assertEqual(sent["message"]["content"][0]["text"], "question")

    def test_images_use_anthropic_image_block(self):
        proc = FakeProc([event(type="result", is_error=False, result="seen")])
        from support import ImagePart

        client_for(proc).run("q", [ImagePart("image/png", b"abc")], [], True)
        sent = json.loads(proc.stdin.getvalue())
        image = sent["message"]["content"][1]
        self.assertEqual(image["type"], "image")
        self.assertEqual(image["source"]["type"], "base64")
        self.assertEqual(image["source"]["media_type"], "image/png")

    def test_stdin_limit(self):
        from support import ImagePart

        with mock.patch("backends.claude.STDIN_LIMIT_BYTES", 1000):
            client = client_for(FakeProc([]))
            with self.assertRaises(ResearchError) as ctx:
                client.run("q", [ImagePart("image/png", b"x" * 2000)], [], True)
        self.assertEqual(ctx.exception.code, "attachment_too_large")

    def test_result_error_rate_limit_is_quota_exhausted(self):
        proc = FakeProc([event(type="result", is_error=True, result="You have reached your usage limit")])
        with self.assertRaises(ResearchError) as ctx:
            client_for(proc).run("q", [], [], True)
        self.assertEqual(ctx.exception.code, "quota_exhausted")

    def test_result_error_auth_is_auth_expired(self):
        proc = FakeProc([event(type="result", is_error=True, result="Please log in to Claude")])
        with self.assertRaises(ResearchError) as ctx:
            client_for(proc).run("q", [], [], True)
        self.assertEqual(ctx.exception.code, "auth_expired")

    def test_rejected_event_is_quota_exhausted(self):
        proc = FakeProc(
            [
                event(
                    type="rate_limit_event",
                    rate_limit_info={"status": "rejected", "utilization": 100, "resetsAt": 1700000000},
                )
            ]
        )
        with self.assertRaises(ResearchError) as ctx:
            client_for(proc).run("q", [], [], True)
        self.assertEqual(ctx.exception.code, "quota_exhausted")
        self.assertIn("100", ctx.exception.detail)

    def test_allowed_warning_stops_with_sigint(self):
        proc = FakeProc(
            [
                event(
                    type="rate_limit_event",
                    rate_limit_info={
                        "status": "allowed_warning",
                        "utilization": 92,
                        "resetsAt": 1700000000,
                        "rateLimitType": "five_hour",
                    },
                ),
                event(type="result", is_error=False, result="late answer"),
            ]
        )
        with self.assertRaises(ResearchError) as ctx:
            client_for(proc).run("q", [], [], True, stop_on_quota_warning=True)
        self.assertEqual(ctx.exception.code, "quota_low")
        self.assertIn("92", ctx.exception.detail)
        self.assertIn(signal.SIGINT, proc.signals)

    def test_allowed_warning_is_kept_without_stop(self):
        proc = FakeProc(
            [
                event(
                    type="rate_limit_event",
                    rate_limit_info={"status": "allowed_warning", "utilization": 80, "rateLimitType": "seven_day"},
                ),
                event(type="result", is_error=False, result="answer"),
            ]
        )
        result = client_for(proc).run("q", [], [], True)
        self.assertEqual(result.text, "answer")
        self.assertEqual(result.rate_limit_events[0]["status"], "allowed_warning")

    def test_exit_without_result_uses_stderr(self):
        proc = FakeProc([], returncode=1, stderr="authentication failed")
        with self.assertRaises(ResearchError) as ctx:
            client_for(proc).run("q", [], [], True)
        self.assertEqual(ctx.exception.code, "auth_expired")

    def test_missing_binary_is_not_running(self):
        config = base_config()["backends"]["claude"]
        client = ClaudeClient(
            config,
            Path("/tmp/counsel-cwd"),
            [],
            popen_factory=lambda *a, **kw: None,
            which=lambda name: None,
        )
        with self.assertRaises(ResearchError) as ctx:
            client.run("q", [], [], True)
        self.assertEqual(ctx.exception.code, "not_running")

    def test_timeout(self):
        class SlowStream:
            def __iter__(self):
                time.sleep(0.5)
                return iter(())

        class SlowProc(FakeProc):
            def __init__(self):
                super().__init__([])
                self.returncode = None
                self.stdout = SlowStream()

        with self.assertRaises(ResearchError) as ctx:
            client_for(SlowProc(), timeout_s=0.1).run("q", [], [], True)
        self.assertEqual(ctx.exception.code, "timeout")


if __name__ == "__main__":
    unittest.main()
