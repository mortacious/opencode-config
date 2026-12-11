"""Shared fixtures for counsel MCP unit tests (no network, no subprocesses)."""

from __future__ import annotations

import copy
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backends.common import ImagePart, LumoResult  # noqa: E402
from backends.errors import ResearchError  # noqa: E402


def base_config() -> dict:
    return {
        "backends": {
            "lumo": {
                "enabled": True,
                "provider": "lumo",
                "model": "lumo-max",
                "cwd": "/nonexistent/counsel-cwd",
                "timeout_s": 600,
            },
            "claude": {
                "enabled": True,
                "auth": "subscription",
                "model": "opus",
                "cwd": "/nonexistent/counsel-cwd",
                "timeout_s": 600,
            },
        },
        "files": {
            "deny_roots": [],
            "deny_globs": ["**/.env*", "**/*.pem", "**/*id_rsa*", "**/secrets/**", "**/.ssh/**"],
        },
        "capabilities": {
            "lumo": {"files": False, "images": False},
            "claude": {"files": False, "images": False},
        },
        "attachments": {
            "max_text_bytes": 400000,
            "max_image_bytes": 4000000,
            "max_images": 10,
            "image_types": ["png", "jpg", "jpeg", "webp", "gif"],
        },
    }


def config_copy() -> dict:
    return copy.deepcopy(base_config())


class StubLumo:
    def __init__(
        self,
        result: LumoResult | None = None,
        error: ResearchError | None = None,
        available: bool = True,
    ) -> None:
        self.result = result or LumoResult(text="lumo answer\nSources: https://example.org", model="lumo-max")
        self.error = error
        self._available = available
        self.calls: list[dict] = []
        self.system_prompts: list = []

    def run(self, user_text, thinking, system_prompt=None):
        self.calls.append({"text": user_text, "thinking": thinking, "system_prompt": system_prompt})
        self.system_prompts.append(system_prompt)
        if self.error is not None:
            raise self.error
        return self.result

    def available(self) -> bool:
        return self._available

    def check_version(self) -> bool:
        return self._available


class StubClaude:
    def __init__(self, text: str = "claude answer\nSources: https://example.org", error=None, events=None) -> None:
        from backends.claude import ClaudeResult

        self.result = ClaudeResult(text=text, model="claude-opus-4-6", rate_limit_events=list(events or []))
        self.error = error
        self.calls: list[dict] = []
        self._available = True
        self.system_prompts: list = []

    def run(self, user_text, images, add_dirs, thinking, stop_on_quota_warning=False, system_prompt=None):
        self.calls.append(
            {
                "text": user_text,
                "images": list(images),
                "dirs": [str(path) for path in add_dirs],
                "thinking": thinking,
                "stop": stop_on_quota_warning,
                "system_prompt": system_prompt,
            }
        )
        self.system_prompts.append(system_prompt)
        if self.error is not None:
            raise self.error
        return self.result

    def available(self) -> bool:
        return self._available

    def check_version(self) -> bool:
        return self._available


class FakeTime:
    def __init__(self) -> None:
        self.value = 0.0

    def monotonic(self) -> float:
        return self.value

    def sleep(self, seconds: float) -> None:
        self.value += seconds

    def time(self) -> float:
        return 1000000.0 + self.value


class TempAgent:
    def __init__(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.path = Path(self._tmp.name)
        (self.path / "state").mkdir()
        (self.path / "profiles").mkdir()
        (self.path / "secrets").mkdir()
        (self.path / "counsel-cwd").mkdir()
        (self.path / "run").mkdir()
        (self.path / "logs").mkdir()

    def cleanup(self) -> None:
        self._tmp.cleanup()


def image_bytes() -> bytes:
    return b"\x89PNG\r\n\x1a\n" + b"0" * 16


__all__ = [
    "ROOT",
    "ResearchError",
    "ImagePart",
    "LumoResult",
    "base_config",
    "config_copy",
    "StubLumo",
    "StubClaude",
    "FakeTime",
    "TempAgent",
    "image_bytes",
]
