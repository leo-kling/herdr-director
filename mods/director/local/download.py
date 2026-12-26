"""Bring a model of the list here, and take it away. The rules: CONTRACT.md, "Local models", "Downloading"."""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path


def have(data: Path, model: dict) -> int:
    """The bytes already here, finished or not. All of them when every file is finished and checked."""
    raise NotImplementedError


def fetch(data: Path, model: dict, show: Callable[[dict], object]) -> None:
    """Download what is missing and check it. Goes on from what is there. `show({"done", "total", "rate"})` is called at least
    once a second, in bytes and bytes a second. When it raises, stop, keep what is there and let it through."""
    raise NotImplementedError


def remove(data: Path, keep: list[dict]) -> int:
    """Delete every model in Director's folder except these, finished or not. Returns the bytes that came back."""
    raise NotImplementedError
