"""Start, watch and stop llama-server. The rules: CONTRACT.md, "Local models", "The server"."""
from __future__ import annotations

from pathlib import Path


def ensure(data: Path, watcher: list[str], user: dict | None = None, wait: float = 180) -> dict:
    """The connection {url, model, context, key_file} of a server that answers, started if needed with the command `watcher`.
    `user` is {name, pid}: a process that uses it until it ends. ValueError with one sentence when it does not get ready."""
    raise NotImplementedError


def watch(data: Path, program: Path) -> None:
    """What `watcher` runs: start `program`, wait, stop it when nobody uses it, record why it ended. Returns when it has ended."""
    raise NotImplementedError


def status(data: Path) -> dict:
    """{state, memory, url, problem}. `state` is `stopped`, `starting`, `ready`, `asleep` or `failed`, `memory` the bytes it holds now.
    It never wakes the model."""
    raise NotImplementedError


def users(data: Path) -> list[str]:
    """The names given to ensure() whose process still runs."""
    raise NotImplementedError


def stop(data: Path) -> None:
    """End the server and its watcher, and return when both have ended. Nothing to do is not an error."""
    raise NotImplementedError
