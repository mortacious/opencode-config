"""Shared types and prompt for the counsel backends."""

from __future__ import annotations

from dataclasses import dataclass

SYSTEM_PROMPT = (
    "You are a senior research advisor. Give careful counsel on the research question: "
    "state your assumptions, the strongest alternatives, failure modes, and what evidence "
    "would change your view. Do not browse or retrieve external sources; the main coding "
    "agent handles search. Say clearly when you are unsure."
)


@dataclass
class ImagePart:
    mime: str
    data: bytes


@dataclass
class LumoResult:
    text: str
    model: str
