"""Shared error type for counsel backends."""

from __future__ import annotations

ERROR_CODES = {
    "quota_exhausted",
    "quota_low",
    "auth_expired",
    "not_running",
    "timeout",
    "disabled_by_profile",
    "files_not_supported",
    "attachment_not_supported",
    "attachment_too_large",
    "refused_secret",
    "refused_path",
    "backend_error",
}


class ResearchError(Exception):
    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code if code in ERROR_CODES else "backend_error"
        self.detail = _short(detail)


def _short(detail: str) -> str:
    text = " ".join(str(detail or "").split())
    return text[:300]
