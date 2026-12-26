"""One small task, to see whether a model works on this computer. The rules: CONTRACT.md, "Local models", "Try it"."""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path


def run(data: Path, connection: dict, show: Callable[[dict], object]) -> dict:
    """{ok, seconds, read, write, problem}: whether the example was fixed, how long it took, the tokens a second, and one sentence
    when it was not. `connection` is what ensure() gives. `show({"done", "total"})` is called at least once a second. A model that
    fails is an answer, not an error."""
    raise NotImplementedError
