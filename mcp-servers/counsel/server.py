"""Counsel MCP server.

Tools:
  ask(question, stance, backend, thinking, paths, attachments, ...)
  compare(question, stance, thinking, paths, attachments, ...)
  status(refresh)

Two equal counsel backends: the official Lumo Code CLI and the official Claude
Code CLI. The caller must name one, or use compare for both. This is
not a web-search service: the main agent retrieves facts; these backends advise
on research questions. Calls are stateless and never log questions, answers or
secrets.
"""

from __future__ import annotations

import asyncio
import fnmatch
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from mcp.server.fastmcp import Context, FastMCP

from backends.claude import ClaudeClient
from backends.common import ImagePart
from backends.errors import ResearchError
from backends.lumo import LumoClient

AGENT_DIR = Path(os.environ.get("COUNSEL_AGENT_DIR") or HERE.parents[1])
CONFIG_PATH = Path(os.environ.get("COUNSEL_CONFIG") or (AGENT_DIR / "counsel.json"))
MCP_SERVER_NAME = "counsel"
ATTACHMENT_BEGIN = "--- attachment: {path} ---"
ATTACHMENT_END = "--- end attachment ---"


# ---------------------------------------------------------------------------
# configuration


def _expanded(value) -> str:
    return os.path.expandvars(os.path.expanduser(str(value)))


def load_config(path: Path | None = None) -> dict:
    config_path = Path(path) if path else CONFIG_PATH
    with config_path.open("r", encoding="utf-8") as handle:
        raw = json.load(handle)
    if not isinstance(raw, dict):
        raise ValueError("counsel.json must contain a mapping")
    backends = raw.setdefault("backends", {})
    if not isinstance(backends, dict):
        raise ValueError("counsel.json backends must be a mapping")
    lumo = backends.setdefault("lumo", {})
    claude = backends.setdefault("claude", {})
    if not isinstance(lumo, dict) or not isinstance(claude, dict):
        raise ValueError("counsel.json backend entries must be mappings")
    if lumo.get("cwd"):
        lumo["cwd"] = _expanded(lumo["cwd"])
    if claude.get("cwd"):
        claude["cwd"] = _expanded(claude["cwd"])
    raw.setdefault("files", {})
    files = raw["files"]
    files["deny_roots"] = [_expanded(item) for item in files.get("deny_roots") or []]
    files["deny_globs"] = [str(item) for item in files.get("deny_globs") or []]
    raw.setdefault("capabilities", {})
    raw.setdefault("attachments", {})
    return raw


def _backend_enabled(config: dict, name: str) -> bool:
    return bool((config.get("backends") or {}).get(name, {}).get("enabled"))


def _capability(config: dict, backend: str, key: str) -> bool:
    return bool(((config.get("capabilities") or {}).get(backend) or {}).get(key))


# ---------------------------------------------------------------------------
# need, mode, and usage log

USAGE_LOG = Path(
    os.environ.get("COUNSEL_USAGE_LOG", "~/.local/state/opencode/counsel/logs/usage.jsonl")
).expanduser()


def validate_need(need) -> str | None:
    if not isinstance(need, str) or len(need.strip()) < 20:
        return "need_required"
    return None


STANCE_MAX_CHARS = 2000


def validate_stance(stance) -> str | None:
    if not isinstance(stance, str) or not stance.strip():
        return "invalid_stance"
    if len(stance.strip()) > STANCE_MAX_CHARS:
        return "invalid_stance"
    return None


def mode_prompt(config: dict, mode: str) -> str | None:
    modes = config.get("modes") if isinstance(config, dict) else None
    if isinstance(modes, dict) and mode in ("research", "advise"):
        value = modes.get(mode)
        if isinstance(value, str) and value.strip():
            return value
    return None


def record_usage(mode: str, backend: str, need: str, stance) -> None:
    try:
        USAGE_LOG.parent.mkdir(parents=True, exist_ok=True)
        entry = {
            "date": datetime.now(timezone.utc).isoformat(),
            "mode": mode,
            "backend": backend,
            "need_length": len(need) if isinstance(need, str) else 0,
            "stance_length": len(stance) if isinstance(stance, str) else 0,
        }
        with USAGE_LOG.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
    except OSError:
        pass


# ---------------------------------------------------------------------------
# secrets and paths

_PRIVATE_KEY_RE = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_TOKEN_RES = [
    re.compile(r"\bsk-[A-Za-z0-9_-]{16,}"),
    re.compile(r"\bghp_[A-Za-z0-9]{20,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"(?i)\b(api[_-]?key|access[_-]?token|secret|password|passwd)\b\s*[:=]\s*['\"]?[A-Za-z0-9+/=_-]{20,}"),
]


def contains_secret(text: str) -> bool:
    if not text:
        return False
    if _PRIVATE_KEY_RE.search(text):
        return True
    return any(pattern.search(text) for pattern in _TOKEN_RES)


def _glob_match(path: str, pattern: str) -> bool:
    normalized = path.replace(os.sep, "/")
    if fnmatch.fnmatch(normalized, pattern):
        return True
    parts = [part for part in normalized.split("/") if part]
    stripped = pattern[3:] if pattern.startswith("**/") else pattern
    for index in range(len(parts)):
        suffix = "/".join(parts[index:])
        if fnmatch.fnmatch(suffix, pattern) or fnmatch.fnmatch(suffix, stripped):
            return True
    if fnmatch.fnmatch(parts[-1] if parts else "", stripped):
        return True
    return False


def path_is_denied(path: Path, config: dict) -> bool:
    files = config.get("files") or {}
    resolved = Path(path)
    for root in files.get("deny_roots") or []:
        try:
            root_path = Path(_expanded(root)).resolve()
        except (TypeError, ValueError):
            continue
        if resolved == root_path or root_path in resolved.parents:
            return True
    text = str(resolved)
    return any(_glob_match(text, pattern) for pattern in files.get("deny_globs") or [])


@dataclass
class Access:
    dirs: list[Path] = field(default_factory=list)
    named_files: list[Path] = field(default_factory=list)


def _refused(detail: str) -> ResearchError:
    return ResearchError("refused_path", detail)


def resolve_access(paths, workspace: Path | None, config: dict, backend: str) -> Access:
    if paths is not None and not isinstance(paths, list):
        raise _refused("paths must be a list of directories/files or null")
    if paths is None:
        if not _capability(config, backend, "files"):
            raise ResearchError(
                "files_not_supported",
                f"backend {backend} cannot read files; call again with paths=[] and pass the needed "
                "files as attachments or put short excerpts into the question",
            )
        if workspace is None:
            raise _refused("no workspace known - pass paths explicitly")
        target = Path(workspace).expanduser().resolve()
        access = Access(dirs=[target])
        _validate_access_paths(access, config)
        return access
    if paths == []:
        return Access()
    if not _capability(config, backend, "files"):
        raise ResearchError(
            "files_not_supported",
            f"backend {backend} cannot read files; call again with paths=[] and pass the needed "
            "files as attachments or put short excerpts into the question",
        )
    base = Path(workspace).resolve() if workspace is not None else Path.cwd()
    access = Access()
    for item in paths:
        if not isinstance(item, str) or not item.strip():
            raise _refused("path entries must be non-empty strings")
        candidate = Path(_expanded(item))
        if not candidate.is_absolute():
            candidate = base / candidate
        candidate = candidate.resolve()
        if not candidate.exists():
            raise _refused(f"path does not exist: {candidate}")
        access_path = candidate if candidate.is_dir() else candidate.parent
        if candidate.is_file():
            access.named_files.append(candidate)
        if access_path not in access.dirs:
            access.dirs.append(access_path)
    _validate_access_paths(access, config)
    return access


def _validate_access_paths(access: Access, config: dict) -> None:
    checked = list(access.dirs) + list(access.named_files)
    for path in checked:
        if path.parent == path:
            raise _refused("a filesystem root cannot be used as the counsel path; name a more specific directory")
        if path == Path.home():
            raise _refused("the home directory itself cannot be used as the counsel path; name a more specific directory")
        if path_is_denied(path, config):
            raise _refused(f"path is denied by counsel.json: {path}")
    for directory in access.dirs:
        if directory.parent == directory:
            raise _refused("a filesystem root cannot be used as the counsel path; name a more specific directory")


# ---------------------------------------------------------------------------
# attachments


@dataclass
class Attachments:
    texts: list[tuple[Path, str]] = field(default_factory=list)
    images: list[ImagePart] = field(default_factory=list)
    image_paths: list[Path] = field(default_factory=list)
    total_bytes: int = 0
    text_bytes: int = 0
    image_bytes: int = 0

    def summary(self) -> str:
        if not self.texts and not self.images:
            return "none"
        return f"{len(self.texts)} text, {len(self.images)} images, {self.total_bytes} bytes"

    def text(self) -> str:
        blocks = []
        for path, value in self.texts:
            blocks.append(ATTACHMENT_BEGIN.format(path=path))
            blocks.append(value)
            blocks.append(ATTACHMENT_END)
        return "\n".join(blocks)


def load_attachments(items, config: dict, backend: str) -> Attachments:
    if not items:
        return Attachments()
    if not isinstance(items, list):
        raise ResearchError("attachment_not_supported", "attachments must be a list of files")
    limits = config.get("attachments") or {}
    max_text = int(limits.get("max_text_bytes") or 400000)
    max_image = int(limits.get("max_image_bytes") or 4000000)
    max_images = int(limits.get("max_images") or 10)
    image_types = {str(ext).lower().lstrip(".") for ext in limits.get("image_types") or ["png", "jpg", "jpeg", "webp", "gif"]}
    attachments = Attachments()
    for item in items:
        if not isinstance(item, str) or not item.strip():
            raise ResearchError("attachment_not_supported", "attachment entries must be file paths")
        path = Path(_expanded(item))
        if not path.is_absolute():
            path = Path.cwd() / path
        try:
            path = path.resolve()
        except OSError:
            raise _refused(f"attachment path cannot be resolved: {item}")
        if not path.exists():
            raise _refused(f"attachment does not exist: {path}")
        if not path.is_file():
            raise ResearchError("attachment_not_supported", f"attachment is not a regular file: {path}")
        if path_is_denied(path, config):
            raise _refused(f"attachment is denied by counsel.json: {path}")
        suffix = path.suffix.lower().lstrip(".")
        if suffix in image_types:
            if not _capability(config, backend, "images"):
                raise ResearchError("attachment_not_supported", f"backend {backend} cannot take image attachments")
            data = path.read_bytes()
            if len(data) > max_image:
                raise ResearchError(
                    "attachment_too_large",
                    f"image {path} is {len(data)} bytes, max is {max_image} bytes",
                )
            if len(attachments.images) + 1 > max_images:
                raise ResearchError(
                    "attachment_too_large",
                    f"{len(attachments.images) + 1} images, max is {max_images} per request",
                )
            mime = _image_mime(suffix)
            attachments.images.append(ImagePart(mime=mime, data=data))
            attachments.image_paths.append(path)
            attachments.image_bytes += len(data)
            attachments.total_bytes += len(data)
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            raise ResearchError(
                "attachment_not_supported",
                "convert to text first (for example with the read tool) or use paths with a file-reading backend",
            )
        except OSError as exc:
            raise ResearchError("attachment_not_supported", f"could not read attachment {path}: {exc}")
        if attachments.text_bytes + len(text.encode("utf-8")) > max_text:
            raise ResearchError(
                "attachment_too_large",
                f"text attachments exceed {max_text} bytes (already {attachments.text_bytes})",
            )
        attachments.texts.append((path, text))
        encoded_len = len(text.encode("utf-8"))
        attachments.text_bytes += encoded_len
        attachments.total_bytes += encoded_len
    return attachments


def _image_mime(suffix: str) -> str:
    if suffix == "jpg":
        suffix = "jpeg"
    return f"image/{suffix}"


def stance_block(stance: str) -> str:
    return (
        "The primary's current position (critique it; do not merely agree):\n"
        + stance.strip()
    )


def build_user_text(
    question: str, attachments: Attachments, access: Access, stance: str | None = None
) -> str:
    text = question.strip()
    if isinstance(stance, str) and stance.strip():
        text = stance_block(stance) + "\n\n" + text
    if access.dirs:
        text += "\n\nLocal directories available for reading: " + ", ".join(str(path) for path in access.dirs)
    if access.named_files:
        text += "\nNamed files: " + ", ".join(str(path) for path in access.named_files)
    if attachments.texts:
        text += "\n\n" + attachments.text()
    return text


# ---------------------------------------------------------------------------
# profile check (defense in depth; no profile names in code)


def _profile_name(config_dir: Path, workspace: Path | None) -> str | None:
    if workspace is None:
        return None
    script = Path(config_dir) / "scripts" / "active-profile.mjs"
    try:
        result = subprocess.run(
            ["node", str(script), str(workspace)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    name = (result.stdout or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]+", name) or name in (".", ".."):
        return None
    return name


def _glob_to_regex(pattern: str):
    escaped = re.escape(str(pattern))
    escaped = escaped.replace(r"\*\*", "\x00").replace(r"\*", ".*").replace(r"\?", ".")
    return re.compile("^" + escaped.replace("\x00", ".*") + "$")


def profile_denies(config_dir: Path, workspace: Path | None, tool_id: str) -> bool:
    if workspace is None:
        return False
    name = _profile_name(Path(config_dir), Path(workspace))
    if name is None:
        return False
    path = Path(config_dir) / "profiles" / name / "roles.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    tools = data.get("tools") if isinstance(data, dict) else None
    deny = tools.get("deny") if isinstance(tools, dict) else None
    if not isinstance(deny, list):
        return False
    return any(_glob_to_regex(pattern).match(tool_id) for pattern in deny)


# ---------------------------------------------------------------------------
# quota information

_WINDOW_ALIASES = {
    "five_hour": ("five_hour", "five-hour", "five hour", "5h", "5-hour", "5 hour"),
    "seven_day": ("seven_day", "seven-day", "seven day", "7d", "7-day", "7 day", "weekly"),
}


def _normalize_window(value) -> str | None:
    if not isinstance(value, str):
        return None
    lowered = value.lower().replace("-", "_").replace(" ", "_")
    if lowered in ("five_hour", "5h", "5_hour", "fivehour"):
        return "five_hour"
    if lowered in ("seven_day", "7d", "7_day", "sevenday", "weekly"):
        return "seven_day"
    if "five" in lowered or "5h" in lowered:
        return "five_hour"
    if "seven" in lowered or "7d" in lowered or "week" in lowered:
        return "seven_day"
    return None


def _format_reset(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(float(value)).strftime("%Y-%m-%d %H:%M")
        except (OverflowError, OSError, ValueError):
            return str(value)
    text = str(value).strip()
    if not text:
        return ""
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return parsed.astimezone().strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return text[:60]


def _parse_usage_text(text: str) -> dict:
    windows: dict[str, dict] = {}
    if not text:
        return windows
    for window, aliases in _WINDOW_ALIASES.items():
        for alias in aliases:
            pattern = re.compile(
                re.escape(alias) + r"[^\n%]{0,100}?(\d{1,3}(?:\.\d+)?)\s*%",
                re.IGNORECASE,
            )
            match = pattern.search(text)
            if not match:
                continue
            utilization = float(match.group(1))
            entry = windows.setdefault(window, {})
            entry["utilization"] = utilization
            tail = text[match.end(): match.end() + 200]
            reset = re.search(
                r"(?:reset[s]?(?:\s+at|\s+in)?[:\s]+)([^\n,;)]{1,80})",
                tail,
                re.IGNORECASE,
            )
            if reset:
                entry["resetsAt"] = reset.group(1).strip()
            break
    return windows


def parse_usage_json(payload) -> dict:
    windows: dict[str, dict] = {}

    def walk(node) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                window = _normalize_window(key) if isinstance(key, str) else None
                if window and isinstance(value, dict):
                    entry = windows.setdefault(window, {})
                    if isinstance(value.get("utilization"), (int, float)):
                        entry["utilization"] = float(value["utilization"])
                    reset = value.get("resets_at", value.get("resetsAt"))
                    if reset is not None:
                        entry["resetsAt"] = reset
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(payload)
    return windows


class QuotaStore:
    def __init__(self, usage_runner: Callable[[], str | None] | None = None, clock: Callable[[], float] = time.time):
        self._usage_runner = usage_runner
        self._clock = clock
        self._usage: dict[str, dict] = {}
        self._usage_time: float | None = None
        self._usage_source: str | None = None
        self._events: dict[str, dict] = {}

    def record_events(self, events: list[dict]) -> None:
        for event in events:
            if not isinstance(event, dict):
                continue
            window = _normalize_window(event.get("rateLimitType") or event.get("rate_limit_type") or event.get("window"))
            if window is None:
                window = "five_hour" if event.get("status") in ("allowed_warning", "rejected") else None
            if window is None:
                continue
            entry: dict = {}
            utilization = event.get("utilization")
            if isinstance(utilization, (int, float)):
                entry["utilization"] = float(utilization)
            elif isinstance(utilization, str):
                try:
                    entry["utilization"] = float(utilization.rstrip("%"))
                except ValueError:
                    pass
            reset = event.get("resetsAt", event.get("resets_at"))
            if reset is not None:
                entry["resetsAt"] = reset
            self._events[window] = {"data": entry, "time": self._clock()}

    def _refresh_usage(self) -> None:
        if self._usage_runner is None:
            return
        if self._usage_time is not None and self._clock() - self._usage_time < 300:
            return
        try:
            text = self._usage_runner()
        except Exception:
            return
        if not text:
            return
        windows = {}
        try:
            payload = json.loads(text)
        except (ValueError, TypeError):
            payload = None
        if isinstance(payload, dict):
            windows = parse_usage_json(payload)
        if not windows:
            windows = _parse_usage_text(text)
        if windows:
            self._usage = windows
            self._usage_time = self._clock()
            self._usage_source = "usage"

    def report(self, refresh: bool = False) -> tuple[str, bool, dict]:
        if refresh:
            self._refresh_usage()
        source = None
        timestamp = None
        windows: dict[str, dict] = {}
        if self._usage and self._usage_time is not None and self._clock() - self._usage_time < 300:
            windows.update(self._usage)
            source = self._usage_source
            timestamp = self._usage_time
        for window, item in self._events.items():
            if window not in windows:
                windows[window] = item["data"]
                if timestamp is None or item["time"] > timestamp:
                    timestamp = item["time"]
                source = "rate_limit_event"
        parts = []
        for window in ("five_hour", "seven_day"):
            data = windows.get(window)
            if not data or "utilization" not in data:
                continue
            utilization = data["utilization"]
            utilization_text = f"{utilization:g}"
            reset = _format_reset(data.get("resetsAt"))
            if reset:
                parts.append(f"{window} {utilization_text}% (resets {reset})")
            else:
                parts.append(f"{window} {utilization_text}%")
        if not parts:
            return "unknown", False, windows
        if source and timestamp is not None:
            age = max(0, int((self._clock() - timestamp) // 60))
            parts.append(f"source {source}, age {age} minutes")
        return ", ".join(parts), True, windows

    def headroom_below(self, minimum: int, refresh: bool = True) -> str | None:
        if minimum > 100:
            return f"requested headroom {minimum}% exceeds any possible headroom"
        report, known, windows = self.report(refresh=refresh)
        if not known:
            return None
        for window in ("five_hour", "seven_day"):
            data = windows.get(window)
            if not data or "utilization" not in data:
                continue
            if 100 - float(data["utilization"]) < minimum:
                reset = _format_reset(data.get("resetsAt"))
                detail = f"{window} utilization {data['utilization']:g}%"
                if reset:
                    detail += f", resets {reset}"
                return detail
        return None


# ---------------------------------------------------------------------------
# service


@dataclass
class BackendReply:
    text: str
    model: str
    quota: str
    quota_known: bool


class ResearchService:
    def __init__(
        self,
        config: dict,
        agent_dir: Path,
        workspace: Path | None = None,
        lumo_client: LumoClient | None = None,
        claude_client: ClaudeClient | None = None,
        quota: QuotaStore | None = None,
    ) -> None:
        self.config = config
        self.agent_dir = Path(agent_dir)
        self.workspace = Path(workspace).resolve() if workspace else None
        lumo_cfg = (config.get("backends") or {}).get("lumo") or {}
        lumo_cwd = Path(lumo_cfg.get("cwd") or self.agent_dir / "counsel-cwd")
        self.lumo = lumo_client or LumoClient(lumo_cfg, lumo_cwd)
        claude_cfg = (config.get("backends") or {}).get("claude") or {}
        cwd = Path(claude_cfg.get("cwd") or self.agent_dir / "counsel-cwd")
        claude_key = _read_secret(self.agent_dir, "secrets/anthropic-api-key", "ANTHROPIC_API_KEY")
        self.claude = claude_client or ClaudeClient(
            claude_cfg,
            cwd,
            _deny_rules(config, self.agent_dir),
            api_key=claude_key if claude_cfg.get("auth") == "api_key" else None,
        )
        self.quota = quota or QuotaStore(self._run_claude_usage)

    # -- helpers --------------------------------------------------------

    def set_workspace(self, workspace: Path | None) -> None:
        self.workspace = Path(workspace).resolve() if workspace else None

    def _profile_denied(self, tool: str) -> bool:
        return profile_denies(self.agent_dir, self.workspace, f"{MCP_SERVER_NAME}_{tool}")

    def _run_claude_usage(self) -> str | None:
        cfg = (self.config.get("backends") or {}).get("claude") or {}
        cwd = Path(cfg.get("cwd") or self.agent_dir / "counsel-cwd")
        try:
            cwd.mkdir(parents=True, exist_ok=True)
            result = subprocess.run(
                ["claude", "-p", "/usage", "--output-format", "json"],
                cwd=str(cwd),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=20,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if result.returncode != 0:
            return None
        output = (result.stdout or "").strip()
        if not output:
            return None
        try:
            payload = json.loads(output)
        except ValueError:
            return output
        if isinstance(payload, dict):
            answer = payload.get("result")
            if isinstance(answer, str) and answer.strip():
                return answer
        return output

    def _require_backend(self, backend: str) -> str:
        if backend not in ("lumo", "claude"):
            raise ResearchError("backend_error", "backend must be lumo or claude; use compare for both")
        if not _backend_enabled(self.config, backend):
            raise ResearchError("backend_error", f"backend {backend} is disabled in counsel.json")
        return backend

    def _call_lumo(
        self,
        user_text: str,
        thinking: bool,
        system_prompt: str | None = None,
    ) -> BackendReply:
        result = self.lumo.run(user_text, thinking, system_prompt=system_prompt)
        return BackendReply(result.text, result.model, "unknown", False)

    def _call_claude(
        self,
        user_text: str,
        attachments: Attachments,
        access: Access,
        thinking: bool,
        stop_on_quota_warning: bool,
        system_prompt: str | None = None,
    ) -> BackendReply:
        result = self.claude.run(
            user_text,
            attachments.images,
            access.dirs,
            thinking,
            stop_on_quota_warning=stop_on_quota_warning,
            system_prompt=system_prompt,
        )
        self.quota.record_events(result.rate_limit_events)
        quota_text, known, _ = self.quota.report(refresh=False)
        return BackendReply(result.text, result.model, quota_text, known)

    def _prepare(
        self,
        question: str,
        backend: str,
        paths,
        attachments: list[str],
        tool: str,
        stance: str | None = None,
    ) -> tuple[str, Access, Attachments, str]:
        if self._profile_denied(tool):
            raise ResearchError("disabled_by_profile", "this tool is denied by the workspace profile")
        if not isinstance(question, str) or not question.strip():
            raise ResearchError("backend_error", "question must not be empty")
        if contains_secret(question):
            raise ResearchError("refused_secret", "the question seems to contain a secret.")
        chosen = self._require_backend(backend)
        access = resolve_access(paths, self.workspace, self.config, chosen)
        loaded = load_attachments(attachments, self.config, chosen)
        for _, text in loaded.texts:
            if contains_secret(text):
                raise ResearchError("refused_secret", "an attachment seems to contain a secret.")
        user_text = build_user_text(question, loaded, access, stance)
        return chosen, access, loaded, user_text

    def _execute(
        self,
        chosen: str,
        user_text: str,
        access: Access,
        loaded: Attachments,
        thinking: bool,
        stop_on_quota_warning: bool,
        system_prompt: str | None = None,
    ) -> BackendReply:
        if chosen == "lumo":
            return self._call_lumo(user_text, thinking, system_prompt)
        return self._call_claude(user_text, loaded, access, thinking, stop_on_quota_warning, system_prompt)

    # -- tools ----------------------------------------------------------

    def research(
        self,
        question: str,
        backend: str,
        thinking: bool = True,
        paths=None,
        attachments: list[str] | None = None,
        min_headroom_percent: int | None = None,
        stop_on_quota_warning: bool = False,
        system_prompt: str | None = None,
        stance: str | None = None,
    ) -> str:
        try:
            chosen, access, loaded, user_text = self._prepare(
                question, backend, [] if paths is None else paths, attachments or [], "ask", stance=stance
            )
            if min_headroom_percent is not None and chosen == "claude":
                low = self.quota.headroom_below(int(min_headroom_percent), refresh=True)
                if low is not None:
                    raise ResearchError("quota_low", low)
            reply = self._execute(
                chosen, user_text, access, loaded, thinking, stop_on_quota_warning, system_prompt
            )
            return format_answer(chosen, reply, thinking, loaded.summary())
        except ResearchError as exc:
            return error_block(backend if backend in ("lumo", "claude") else "lumo", exc.code, exc.detail)

    def research_compare(
        self,
        question: str,
        thinking: bool = True,
        paths=None,
        attachments: list[str] | None = None,
        min_headroom_percent: int | None = None,
        stop_on_quota_warning: bool = False,
        system_prompt: str | None = None,
        stance: str | None = None,
    ) -> str:
        try:
            if self._profile_denied("compare"):
                raise ResearchError("disabled_by_profile", "this tool is denied by the workspace profile")
            if not isinstance(question, str) or not question.strip():
                raise ResearchError("backend_error", "question must not be empty")
            if contains_secret(question):
                raise ResearchError("refused_secret", "the question seems to contain a secret.")
            names = [name for name in ("lumo", "claude") if _backend_enabled(self.config, name)]
            if not names:
                raise ResearchError("backend_error", "no counsel backend is enabled in counsel.json")
        except ResearchError as exc:
            return error_block("lumo", exc.code, exc.detail)

        def run_one(name: str) -> tuple[str, str]:
            try:
                access = resolve_access([] if paths is None else paths, self.workspace, self.config, name)
                loaded = load_attachments(attachments or [], self.config, name)
                for _, text in loaded.texts:
                    if contains_secret(text):
                        raise ResearchError("refused_secret", "an attachment seems to contain a secret.")
                if min_headroom_percent is not None and name == "claude":
                    low = self.quota.headroom_below(int(min_headroom_percent), refresh=True)
                    if low is not None:
                        raise ResearchError("quota_low", low)
                user_text = build_user_text(question, loaded, access, stance)
                reply = self._execute(
                    name, user_text, access, loaded, thinking, stop_on_quota_warning, system_prompt
                )
                return format_answer(name, reply, thinking, loaded.summary()), ""
            except ResearchError as exc:
                return error_block(name, exc.code, exc.detail), exc.code

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(run_one, names))
        sections = [f"=== {name} ===\n{text}" for name, (text, _) in zip(names, results)]
        failures = [name for name, (_, code) in zip(names, results) if code]
        body = "\n\n".join(sections)
        if failures:
            return body + f"\n\nComparison was not possible: {failures[0]} failed."
        if len(names) < 2:
            return body + "\n\nComparison was not possible: only one backend is enabled."
        return body + "\n\nCompare the two answers; claims that only one backend makes need extra checking."

    def research_status(self, refresh: bool = True) -> str:
        try:
            if self._profile_denied("status"):
                raise ResearchError("disabled_by_profile", "this tool is denied by the workspace profile")
        except ResearchError as exc:
            return error_block("lumo", exc.code, exc.detail)
        lines: list[str] = []
        lumo_enabled = _backend_enabled(self.config, "lumo")
        if lumo_enabled:
            reachable = self.lumo.check_version() if refresh else self.lumo.available()
            lines.extend(
                [
                    "backend: lumo",
                    "enabled: true",
                    f"reachable: {'true' if reachable else 'false'}",
                    "quota: unknown (Lumo Code does not expose a quota endpoint)",
                ]
            )
        else:
            lines.extend(["backend: lumo", "enabled: false", "reachable: false", "quota: unknown"])
        if lines:
            lines.append("")
        claude_enabled = _backend_enabled(self.config, "claude")
        if claude_enabled:
            reachable = self.claude.check_version() if refresh else self.claude.available()
            quota_text, known, _ = self.quota.report(refresh=refresh)
            if not known:
                quota_text = "unknown (no usage data from /usage and no rate_limit_event yet)"
            lines.extend(
                [
                    "backend: claude",
                    "enabled: true",
                    f"reachable: {'true' if reachable else 'false'}",
                    f"quota: {quota_text}",
                ]
            )
        else:
            lines.extend(["backend: claude", "enabled: false", "reachable: false", "quota: unknown"])
        return "\n".join(lines)

def _read_secret(agent_dir: Path, spec: str, env_name: str) -> str | None:
    value = os.environ.get(env_name)
    if value:
        return value.strip()
    path = Path(_expanded(spec))
    if not path.is_absolute():
        path = agent_dir / path
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return None


def _deny_rules(config: dict, agent_dir: Path) -> list[str]:
    files = config.get("files") or {}
    roots = [_expanded(item) for item in files.get("deny_roots") or []]
    roots.append(str(agent_dir / "secrets"))
    rules: list[str] = []
    for root in roots:
        normalized = os.path.abspath(root).replace(os.sep, "/")
        rules.append(f"Read(//{normalized.lstrip('/')})")
        rules.append(f"Read(//{normalized.lstrip('/')}/**)")
    for pattern in files.get("deny_globs") or []:
        normalized = str(pattern).replace(os.sep, "/")
        rules.append(f"Read(//{normalized.lstrip('/')})")
    return list(dict.fromkeys(rules))


# ---------------------------------------------------------------------------
# output formatting


def format_answer(backend: str, reply: BackendReply, thinking: bool, attachments: str) -> str:
    quota = reply.quota if reply.quota_known else "unknown"
    header = [
        f"backend: {backend}",
        f"model: {reply.model or 'unknown'}",
        f"thinking: {'on' if thinking else 'off'}",
        f"attachments: {attachments}",
        f"quota: {quota}",
        "---",
    ]
    return "\n".join(header) + "\n" + reply.text


def error_block(backend: str, code: str, detail: str) -> str:
    safe_detail = " ".join(str(detail or "").split())[:300]
    return f"backend: {backend}\nerror: {code}\ndetail: {safe_detail}"


# ---------------------------------------------------------------------------
# MCP wiring

_service: ResearchService | None = None
_service_error: str | None = None
_service_lock = threading.Lock()


def get_service() -> ResearchService:
    global _service, _service_error
    with _service_lock:
        if _service is not None:
            return _service
        if _service_error is not None:
            raise RuntimeError(_service_error)
        try:
            config = load_config()
            _service = ResearchService(config, AGENT_DIR, workspace=Path.cwd())
        except Exception as exc:
            _service_error = str(exc)
            raise RuntimeError(_service_error)
        return _service


def reset_service_for_tests() -> None:
    global _service, _service_error
    with _service_lock:
        _service = None
        _service_error = None


async def resolve_workspace(ctx: Context | None) -> Path | None:
    if ctx is not None:
        try:
            roots = await ctx.session.list_roots()
            for root in roots.roots:
                uri = root.uri
                parsed = urllib.parse.urlparse(str(uri))
                if parsed.scheme == "file":
                    path = urllib.parse.unquote(parsed.path)
                    if path:
                        return Path(path).resolve()
        except Exception:
            pass
    try:
        return Path.cwd().resolve()
    except OSError:
        return None


def _tool_error(backend: str, exc: Exception) -> str:
    if isinstance(exc, ResearchError):
        return error_block(backend, exc.code, exc.detail)
    return error_block(backend, "backend_error", "internal error in the counsel server")


mcp = FastMCP(
    "counsel",
    instructions=(
        "Use this only for explicit counsel from a larger model on a research question, "
        "not for web search, small lookups or routine coding. Name lumo or claude, or use "
        "compare when both opinions are wanted. The main agent retrieves facts."
    ),
)


@mcp.tool()
async def ask(
    question: str,
    backend: str,
    need: str,
    stance: str,
    mode: str = "research",
    thinking: bool = True,
    paths: list[str] | None = None,
    attachments: list[str] | None = None,
    min_headroom_percent: int | None = None,
    stop_on_quota_warning: bool = False,
    ctx: Context | None = None,
) -> str:
    """Last resort: use only when your own tools and the analyst could not answer; state what was tried in need.

    Ask the explicitly selected counsel backend one research question. Pass your
    own current recommendation as stance; the backend is told to critique it.
    """
    chosen = backend if backend in ("lumo", "claude") else "lumo"
    try:
        if validate_need(need):
            return error_block(chosen, "need_required", "state what you tried and the missing knowledge (at least 20 characters)")
        if validate_stance(stance):
            return error_block(
                chosen,
                "invalid_stance",
                "write your own recommendation first (2-4 lines, at most 2000 characters) and pass it as stance; "
                "if you cannot state a position, do not ask",
            )
        if contains_secret(stance):
            return error_block(chosen, "refused_secret", "the stance seems to contain a secret.")
        prompt = mode_prompt(load_config(), mode)
        if prompt is None:
            return error_block(chosen, "backend_error", "mode must be research or advise")
        record_usage(mode, chosen, need, stance)
        service = get_service()
        service.set_workspace(await resolve_workspace(ctx))
        return await asyncio.to_thread(
            service.research,
            question,
            backend,
            thinking,
            paths,
            attachments or [],
            min_headroom_percent,
            stop_on_quota_warning,
            system_prompt=prompt,
            stance=stance,
        )
    except Exception as exc:
        return _tool_error(chosen, exc)


@mcp.tool()
async def compare(
    question: str,
    need: str,
    stance: str,
    mode: str = "research",
    thinking: bool = True,
    paths: list[str] | None = None,
    attachments: list[str] | None = None,
    min_headroom_percent: int | None = None,
    stop_on_quota_warning: bool = False,
    ctx: Context | None = None,
) -> str:
    """Last resort: use only when your own tools and the analyst could not answer; state what was tried in need.

    Ask both enabled counsel backends and return two separated answers. Pass your
    own current recommendation as stance; the backends are told to critique it.
    """
    try:
        if validate_need(need):
            return error_block("lumo", "need_required", "state what you tried and the missing knowledge (at least 20 characters)")
        if validate_stance(stance):
            return error_block(
                "lumo",
                "invalid_stance",
                "write your own recommendation first (2-4 lines, at most 2000 characters) and pass it as stance; "
                "if you cannot state a position, do not ask",
            )
        if contains_secret(stance):
            return error_block("lumo", "refused_secret", "the stance seems to contain a secret.")
        prompt = mode_prompt(load_config(), mode)
        if prompt is None:
            return error_block("lumo", "backend_error", "mode must be research or advise")
        record_usage(mode, "compare", need, stance)
        service = get_service()
        service.set_workspace(await resolve_workspace(ctx))
        return await asyncio.to_thread(
            service.research_compare,
            question,
            thinking,
            paths,
            attachments or [],
            min_headroom_percent,
            stop_on_quota_warning,
            system_prompt=prompt,
            stance=stance,
        )
    except Exception as exc:
        return _tool_error("lumo", exc)


@mcp.tool()
async def status(refresh: bool = True, ctx: Context | None = None) -> str:
    """Show backend reachability and quota information."""
    try:
        service = get_service()
        service.set_workspace(await resolve_workspace(ctx))
        return await asyncio.to_thread(service.research_status, refresh)
    except Exception as exc:
        return _tool_error("lumo", exc)


def main() -> None:
    mcp.run("stdio")


if __name__ == "__main__":
    main()
