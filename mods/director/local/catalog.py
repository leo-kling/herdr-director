"""What this computer can run. The rules: CONTRACT.md, "Local models", "Choosing".

Nothing here changes a file or asks anything outside this computer."""
from __future__ import annotations

from pathlib import Path


def computer(data: Path) -> dict:
    """{system, chip, memory, available, disk}: `macos-arm64`, "Apple M2", and bytes. `available` is the memory that apps
    could get now, `disk` what is free where `data` is. CannotRun where llama.cpp has no build, and when the system does not say its memory."""
    raise NotImplementedError


def fits(here: dict, model: dict, have: int = 0) -> dict:
    """{fit, context, why} for one model on computer(), of which `have` bytes are downloaded. `fit` is `yes`, `try` (against our advice), `memory` or `disk`,
    `context` the largest of CONTEXTS that fits, or None, `why` one sentence when `fit` is not `yes`, else None."""
    raise NotImplementedError


def choose(here: dict, listed: dict, today: str, have: dict[str, int]) -> dict:
    """{models, recommended, reason, checked, old}: the rows of the list with what fits() says, the id of the one to
    propose or None, and one sentence for the user. `today` is `2026-12-26`, `have` the bytes downloaded for each id."""
    raise NotImplementedError


def found(timeout: float = 1.0) -> list[dict]:
    """The model servers already running here, as {kind, title, url, models: [{name, context, problem}]}. It only reads,
    on 127.0.0.1, all at the same time. One that does not answer is left out."""
    raise NotImplementedError


def look(url: str, name: str) -> dict:
    """{kind, url, model, context} for a server that the user runs, `url` ending in /v1. Invalid when the address is not on this
    computer, or when the context is too small. ValueError when nothing answers or the model is not there."""
    raise NotImplementedError


def from_file(path: Path) -> dict:
    """The model row of a GGUF file of the user, read where it is: {id: "file", title, source: "file", path, files: [{name,
    size}], memory}. Invalid when it is not one, or is the second part of a model in several files."""
    raise NotImplementedError
