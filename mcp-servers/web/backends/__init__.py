"""Backends for the web search pool."""

from backends.ddgs_backend import ProviderError, SearchResult
from backends.exa_backend import ExaBackend
from backends.parallel_backend import ParallelBackend

__all__ = ["ProviderError", "SearchResult", "ParallelBackend", "ExaBackend"]
