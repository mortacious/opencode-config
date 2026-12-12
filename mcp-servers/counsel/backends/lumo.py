"""Subprocess client for the official Lumo Code CLI (`lumo -p`)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Callable

from .common import LumoResult, SYSTEM_PROMPT
from .errors import ResearchError

MAX_PROMPT_BYTES = 1_500_000


class LumoClient:
    def __init__(
        self,
        config: dict,
        cwd: Path,
        runner: Callable | None = None,
        which: Callable[[str], str | None] = shutil.which,
        timeout_s: float | None = None,
    ) -> None:
        self.config = config
        self.cwd = Path(cwd)
        self.binary = str(config.get("binary") or "lumo")
        self.provider = str(config.get("provider") or "lumo")
        self.model = str(config.get("model") or "lumo-max")
        self.timeout_s = float(timeout_s if timeout_s is not None else config.get("timeout_s") or 600)
        self.cleanup_session = config.get("cleanup_session", True) is not False
        self.privacy = config.get("privacy") is True
        self._run = runner or subprocess.run
        self._which = which

    def available(self) -> bool:
        return self._which(self.binary) is not None

    def check_version(self) -> bool:
        if not self.available():
            return False
        try:
            result = self._run(
                [self.binary, "--version"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=10,
            )
        except (OSError, subprocess.SubprocessError):
            return False
        return result.returncode == 0

    def build_command(self, user_text: str, thinking: bool, system_prompt: str | None = None) -> list[str]:
        prompt = f"{system_prompt or SYSTEM_PROMPT}\n\n{user_text}"
        if len(prompt.encode("utf-8")) > MAX_PROMPT_BYTES:
            raise ResearchError(
                "attachment_too_large",
                f"Lumo Code prompt is over the {MAX_PROMPT_BYTES} byte command-line limit",
            )
        command = [
            self.binary,
            "-p",
            prompt,
            "--output",
            "json",
            "--mode",
            "plan",
            "--provider",
            self.provider,
            "--model",
            self.model,
            "--full-replies",
            "--no-sync",
            "--cwd",
            str(self.cwd),
        ]
        if self.privacy:
            command.append("--privacy")
        if thinking:
            command.append("--reasoning")
        return command

    def run(self, user_text: str, thinking: bool, system_prompt: str | None = None) -> LumoResult:
        if not self.available():
            raise ResearchError("not_running", "the lumo binary was not found in PATH")
        command = self.build_command(user_text, thinking, system_prompt)
        try:
            self.cwd.mkdir(parents=True, exist_ok=True)
            os.chmod(self.cwd, 0o700)
        except OSError:
            pass
        env = os.environ.copy()
        # A LUMO_API_KEY from the MCP wrapper would switch the CLI out of the
        # signed-in account mode. Counsel should use the user's Lumo Code login.
        env.pop("LUMO_API_KEY", None)
        try:
            result = self._run(
                command,
                cwd=str(self.cwd),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=self.timeout_s,
                env=env,
            )
        except subprocess.TimeoutExpired:
            raise ResearchError("timeout", f"lumo did not answer within {int(self.timeout_s)}s")
        except FileNotFoundError:
            raise ResearchError("not_running", "the lumo binary was not found in PATH")
        except OSError as exc:
            raise ResearchError("backend_error", f"could not start lumo: {exc}")

        payload = _parse_payload(result.stdout or "")
        if payload is not None and payload.get("ok") is False:
            detail = _payload_detail(payload) or (result.stderr or "").strip()
            raise _classify_failure(detail or "lumo returned an error")
        if payload is None:
            detail = (result.stderr or result.stdout or "").strip()
            if result.returncode != 0:
                raise _classify_failure(detail or f"lumo exited with code {result.returncode}")
            raise ResearchError("backend_error", detail or "lumo returned an unreadable response")
        text = payload.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ResearchError("backend_error", "lumo returned an empty result")
        source_path = payload.get("session_path")
        if isinstance(source_path, str) and source_path:
            _cleanup_session(source_path, self.cleanup_session)
        return LumoResult(text=text.strip(), model=self.model)


def _parse_payload(stdout: str) -> dict | None:
    text = stdout.strip()
    if not text:
        return None
    try:
        value = json.loads(text)
    except ValueError:
        value = None
    if isinstance(value, dict):
        return value
    for line in reversed(text.splitlines()):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if isinstance(value, dict):
            return value
    return None


def _payload_detail(payload: dict) -> str:
    for key in ("error", "text", "detail", "message"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, dict):
            for nested in ("message", "detail", "type"):
                if isinstance(value.get(nested), str) and value[nested].strip():
                    return value[nested].strip()
    return ""


def _classify_failure(text: str) -> ResearchError:
    lowered = text.lower().replace("_", " ")
    quota_markers = ("usage limit", "rate limit", "quota", "credit", "limit reached", "429")
    auth_markers = (
        "log in",
        "login",
        "sign in",
        "signed in",
        "authenticate",
        "authentication",
        "unauthorized",
        "api key",
        "401",
        "403",
    )
    if any(marker in lowered for marker in quota_markers):
        return ResearchError("quota_exhausted", text or "Lumo usage limit reached")
    if any(marker in lowered for marker in auth_markers):
        return ResearchError("auth_expired", "Lumo Code is not signed in - run `lumo login`")
    return ResearchError("backend_error", text or "lumo failed")


def _cleanup_session(source_path: str, enabled: bool) -> None:
    if not enabled:
        return
    try:
        home = Path(os.environ.get("LUMO_HOME") or (Path.home() / ".lumo"))
        sessions = (home / "sessions").resolve()
        target = Path(source_path).resolve()
        if target == sessions or sessions not in target.parents:
            return
        target.unlink(missing_ok=True)
    except OSError:
        pass
