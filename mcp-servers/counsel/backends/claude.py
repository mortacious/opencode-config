"""Subprocess client for the official Claude Code CLI (claude -p)."""

from __future__ import annotations

import json
import os
import queue
import shutil
import signal
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .common import ImagePart, SYSTEM_PROMPT
from .errors import ResearchError

ALLOWED_TOOLS = ""
DISALLOWED_TOOLS = "Read,Grep,Glob,WebSearch,WebFetch,Bash,Edit,Write,NotebookEdit"
STDIN_LIMIT_BYTES = 10 * 1024 * 1024


@dataclass
class ClaudeResult:
    text: str
    model: str
    rate_limit_events: list[dict] = field(default_factory=list)


class ClaudeClient:
    def __init__(
        self,
        config: dict,
        cwd: Path,
        deny_rules: list[str],
        api_key: str | None = None,
        popen_factory: Callable | None = None,
        which: Callable[[str], str | None] = shutil.which,
        timeout_s: float | None = None,
        version_runner: Callable | None = None,
    ) -> None:
        self.config = config
        self.cwd = Path(cwd)
        self.deny_rules = deny_rules
        self.model = str(config.get("model") or "opus")
        self.auth = str(config.get("auth") or "subscription")
        self.timeout_s = float(timeout_s if timeout_s is not None else config.get("timeout_s") or 600)
        self.api_key = api_key or ""
        self._popen = popen_factory or subprocess.Popen
        self._which = which
        self._version_runner = version_runner or _run_version
        self._stderr = ""

    def available(self) -> bool:
        return self._which("claude") is not None

    def check_version(self) -> bool:
        if not self.available():
            return False
        try:
            return bool(self._version_runner())
        except Exception:
            return False

    def build_command(self, add_dirs: list[Path], system_prompt: str | None = None) -> list[str]:
        settings = {"permissions": {"deny": list(self.deny_rules)}}
        command = [
            "claude",
            "-p",
            "",
            "--input-format",
            "stream-json",
            "--model",
            self.model,
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "dontAsk",
        ]
        if ALLOWED_TOOLS:
            command.extend(["--allowedTools", ALLOWED_TOOLS])
        command.extend(["--disallowedTools", DISALLOWED_TOOLS])
        for directory in _dedupe(add_dirs):
            command.extend(["--add-dir", str(directory)])
        command.extend(
            [
                "--settings",
                json.dumps(settings, separators=(",", ":")),
                "--append-system-prompt",
                system_prompt or SYSTEM_PROMPT,
            ]
        )
        if self.auth == "api_key":
            command.append("--bare")
        return command

    def _build_input(self, user_text: str, images: list[ImagePart]) -> bytes:
        content: list[dict] = [{"type": "text", "text": user_text}]
        import base64

        for image in images:
            content.append(
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": image.mime,
                        "data": base64.b64encode(image.data).decode("ascii"),
                    },
                }
            )
        message = {
            "type": "user",
            "message": {"role": "user", "content": content},
            "parent_tool_use_id": None,
            "session_id": "",
        }
        raw = (json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8")
        if len(raw) > STDIN_LIMIT_BYTES:
            raise ResearchError(
                "attachment_too_large",
                f"Claude stream-json input is {len(raw)} bytes, over the 10 MB stdin limit",
            )
        return raw

    def run(
        self,
        user_text: str,
        images: list[ImagePart],
        add_dirs: list[Path],
        thinking: bool,
        stop_on_quota_warning: bool = False,
        system_prompt: str | None = None,
    ) -> ClaudeResult:
        if not self.available():
            raise ResearchError("not_running", "the claude binary was not found in PATH")
        if self.auth == "api_key" and not self.api_key:
            raise ResearchError(
                "auth_expired",
                "Anthropic API key is missing - write ~/.omp/agent/secrets/anthropic-api-key",
            )
        payload = self._build_input(user_text, images)
        try:
            self.cwd.mkdir(parents=True, exist_ok=True)
            os.chmod(self.cwd, 0o700)
        except OSError:
            pass
        env = os.environ.copy()
        if self.auth == "api_key":
            env["ANTHROPIC_API_KEY"] = self.api_key
        else:
            # subscription mode must use the CLI's own login, not a stray API key
            env.pop("ANTHROPIC_API_KEY", None)
        command = self.build_command(add_dirs, system_prompt)
        try:
            process = self._popen(
                command,
                cwd=str(self.cwd),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=True,
                env=env,
            )
        except FileNotFoundError:
            raise ResearchError("not_running", "the claude binary was not found in PATH")
        except OSError as exc:
            raise ResearchError("backend_error", f"could not start claude: {exc}")

        events: queue.Queue = queue.Queue()
        self._stderr = ""
        reader = threading.Thread(target=_read_stdout, args=(process, events), daemon=True)
        err_reader = threading.Thread(target=_read_stderr, args=(process, self), daemon=True)
        reader.start()
        err_reader.start()
        try:
            process.stdin.write(payload.decode("utf-8"))
            process.stdin.close()
        except (BrokenPipeError, OSError):
            pass

        try:
            deadline = time.monotonic() + self.timeout_s
            model = "unknown"
            rate_events: list[dict] = []
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    self._stop(process, graceful=False)
                    raise ResearchError("timeout", f"claude did not answer within {int(self.timeout_s)}s")
                try:
                    line = events.get(timeout=min(remaining, 0.2))
                except queue.Empty:
                    if process.poll() is not None:
                        try:
                            line = events.get_nowait()
                        except queue.Empty:
                            line = None
                    else:
                        continue
                if line is None:
                    deadline_exit = time.monotonic() + 2.0
                    while process.poll() is None and time.monotonic() < deadline_exit:
                        time.sleep(0.05)
                    code = process.poll()
                    err_reader.join(timeout=0.5)
                    detail = (self._stderr or "").strip()
                    if code is not None and code != 0:
                        raise _classify_failure(detail or f"claude exited with code {code}")
                    raise ResearchError("backend_error", detail or "claude produced no result")
                event = _parse_json(line)
                if event is None:
                    continue
                kind = event.get("type")
                if kind == "system" and event.get("subtype") == "init":
                    reported = event.get("model")
                    if isinstance(reported, str) and reported:
                        model = reported
                elif kind == "assistant":
                    message = event.get("message")
                    if isinstance(message, dict):
                        reported = message.get("model")
                        if isinstance(reported, str) and reported:
                            model = reported
                elif kind == "rate_limit_event":
                    info = _rate_info(event)
                    if info:
                        rate_events.append(info)
                        if info.get("status") == "rejected":
                            self._stop(process, graceful=True)
                            raise ResearchError(
                                "quota_exhausted",
                                _quota_detail("Claude usage limit reached", info),
                            )
                        if info.get("status") == "allowed_warning" and stop_on_quota_warning:
                            self._stop(process, graceful=True)
                            raise ResearchError(
                                "quota_low",
                                _quota_detail("Claude quota warning", info),
                            )
                elif kind == "result":
                    reported = event.get("model")
                    if isinstance(reported, str) and reported:
                        model = reported
                    usage = event.get("modelUsage")
                    if model == "unknown" and isinstance(usage, dict) and usage:
                        first = next(iter(usage))
                        if isinstance(first, str):
                            model = first
                    if event.get("is_error"):
                        text = str(event.get("result") or event.get("error") or "")
                        raise _classify_failure(text)
                    answer = event.get("result")
                    if not isinstance(answer, str) or not answer.strip():
                        message = event.get("message")
                        if isinstance(message, dict):
                            content = message.get("content")
                            if isinstance(content, list):
                                answer = "".join(
                                    part.get("text", "") for part in content if isinstance(part, dict)
                                )
                    if not isinstance(answer, str) or not answer.strip():
                        raise ResearchError("backend_error", "claude returned an empty result")
                    self._stop(process, graceful=False, wait_after=True)
                    return ClaudeResult(text=answer, model=model, rate_limit_events=rate_events)
        finally:
            if process.poll() is None:
                self._stop(process, graceful=False)

    def _stop(self, process, graceful: bool, wait_after: bool = False) -> None:
        if process.poll() is not None:
            return
        try:
            if graceful:
                process.send_signal(signal.SIGINT)
            else:
                process.terminate()
        except (OSError, ValueError):
            pass
        deadline = time.monotonic() + (2.0 if wait_after else 1.5)
        while time.monotonic() < deadline:
            if process.poll() is not None:
                return
            time.sleep(0.05)
        try:
            process.kill()
        except (OSError, ValueError):
            pass


def _run_version() -> bool:
    result = subprocess.run(
        ["claude", "--version"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=10,
    )
    return result.returncode == 0


def _read_stdout(process, events: queue.Queue) -> None:
    try:
        for line in process.stdout:
            events.put(line)
    except (ValueError, OSError):
        pass
    finally:
        events.put(None)


def _read_stderr(process, client: ClaudeClient) -> None:
    try:
        stream = process.stderr
        if stream is None:
            return
        if isinstance(stream, str):
            client._stderr = stream[-8000:]
        else:
            client._stderr = (stream.read() or "")[-8000:]
    except (ValueError, OSError):
        pass


def _parse_json(line: str) -> dict | None:
    text = line.strip()
    if not text:
        return None
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _rate_info(event: dict) -> dict | None:
    info = event.get("rate_limit_info")
    if not isinstance(info, dict):
        info = event.get("rate_limit")
    if not isinstance(info, dict):
        info = {}
    result = dict(info)
    status = result.get("status") or event.get("status")
    if not isinstance(status, str):
        return None
    result["status"] = status
    if "utilization" not in result and isinstance(event.get("utilization"), (int, float)):
        result["utilization"] = event["utilization"]
    if "resetsAt" not in result and event.get("resetsAt") is not None:
        result["resetsAt"] = event.get("resetsAt")
    return result


def _quota_detail(prefix: str, info: dict) -> str:
    parts = [prefix]
    utilization = info.get("utilization")
    if isinstance(utilization, (int, float)):
        parts.append(f"utilization {utilization}%")
    reset = info.get("resetsAt") or info.get("resets_at")
    if reset is not None:
        parts.append(f"resets {reset}")
    return ", ".join(parts)


def _classify_failure(text: str) -> ResearchError:
    lowered = text.lower().replace("_", " ")
    quota_markers = ("usage limit", "rate limit", "quota", "credit balance", "out of credit", "limit reached")
    auth_markers = (
        "log in",
        "login",
        "logged in",
        "authenticate",
        "authentication",
        "not signed in",
        "not logged in",
        "invalid api key",
        "unauthorized",
        "oauth",
    )
    if any(marker in lowered for marker in quota_markers):
        return ResearchError("quota_exhausted", text or "Claude usage limit reached")
    if any(marker in lowered for marker in auth_markers):
        return ResearchError("auth_expired", "Claude CLI is not signed in - run `claude` and log in")
    return ResearchError("backend_error", text or "claude failed")


def _dedupe(paths: list[Path]) -> list[Path]:
    seen: set[str] = set()
    result: list[Path] = []
    for path in paths:
        key = str(path)
        if key in seen:
            continue
        seen.add(key)
        result.append(path)
    return result
