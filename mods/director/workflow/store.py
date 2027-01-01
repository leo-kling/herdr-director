"""What Director remembers about workflows, in its private folder: which n8n, which projects, which bridge calls."""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import runpy
import secrets
import time
from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from types import ModuleType

from .n8n import BIN

CALL_ID = re.compile(r"[0-9a-f]{24}")
TEST_ID = re.compile(r"[0-9a-f]{12}")
TESTS = 10  # kept for each workflow
SETUP = 2400  # the longest step of a setup, the download, is given up after 30 minutes
KEEP = 7 * 86400  # finished calls stay this long, so a late repeat is still recognised
CANCELED = "The workflow run was canceled."


@lru_cache(maxsize=1)
def ticket_api() -> ModuleType:
    return runpy.run_path(str(BIN.parent / "cached.py"))["load"](str(BIN / "director-ticket"))


def project_key(root: str) -> str:
    return hashlib.sha256(root.encode()).hexdigest()


def project_tag(root: str) -> str:
    """At most 24 characters, n8n's limit for a tag."""
    name = re.sub(r"[^A-Za-z0-9._-]+", "-", os.path.basename(root)).strip("-")[:8] or "project"
    return f"director:{name}-{project_key(root)[:6]}"


class Store:
    """`<data>/workflows/`: settings.json, one file per bridge call, and the bridge's own files."""

    def __init__(self, data: Path):
        self.data, self.path = data, data / "workflows"

    def folder(self):
        self.path.mkdir(mode=0o700, parents=True, exist_ok=True)
        found = ticket_api().Folder(os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW))
        os.fchmod(found.fd, 0o700)
        return found

    def read(self) -> dict:
        try:
            saved = json.loads((self.path / "settings.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            saved = {}
        if not isinstance(saved, dict) or saved.get("version", 1) != 1:
            raise ValueError(f"cannot use {self.path / 'settings.json'}")
        return {"version": 1, "connection": None, "n8n": None, "local": None, "bridge": {}, "projects": {}, **saved}

    @contextmanager
    def edit(self) -> Iterator[dict]:
        """Lock, read, change, replace."""
        folder = self.folder()
        try:
            folder.lock()
            folder.sweep("settings.json")
            settings = self.read()
            before = json.dumps(settings)
            yield settings
            if json.dumps(settings) != before:
                folder.write("settings.json", json.dumps(settings, ensure_ascii=False, indent=2) + "\n", durable=True)
        finally:
            folder.close()

    @contextmanager
    def alone(self) -> Iterator[None]:
        """Two saves at once must not each make this project's token or its tag."""
        self.folder().close()
        fd = os.open(self.path / "n8n.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)

    # ---- a setup in progress, read by status

    def progress(self) -> dict | None:
        """{text, error}, or None. A setup that died without a word says so."""
        try:
            found = json.loads((self.path / "setup.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        # After a restart of the machine, another program can have its number.
        if not found.get("error") and (not alive(found.get("pid")) or time.time() - found.get("at", 0) > SETUP):
            found["error"] = "The setup stopped before it finished. Start it again."
        return found

    def say(self, text: str | None, error: str | None = None) -> None:
        folder = self.folder()
        try:
            if text is None and error is None:
                (self.path / "setup.json").unlink(missing_ok=True)
            else:
                folder.write("setup.json", json.dumps({"pid": os.getpid(), "at": time.time(), "text": text, "error": error}))
        finally:
            folder.close()

    # ---- bridge calls

    @property
    def calls(self) -> Path:
        return self.path / "calls"

    def save_call(self, call: dict) -> None:
        self.write(self.calls, call)

    def write(self, place: Path, call: dict) -> None:
        self.folder().close()
        place.mkdir(mode=0o700, exist_ok=True)
        tmp = place / f".{call['id']}.{secrets.token_hex(6)}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(call, f, ensure_ascii=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, place / f"{call['id']}.json")
        except OSError:  # a full disk
            tmp.unlink(missing_ok=True)
            raise

    # ---- test runs: what the bridge answers for each, then what each one showed

    @property
    def trials(self) -> Path:
        return self.path / "tests"

    def save_test(self, test: dict) -> None:
        self.write(self.trials, test)

    def read_test(self, test_id: str) -> dict | None:
        return self.read_call(test_id, self.trials) if TEST_ID.fullmatch(test_id) else None

    def tests(self) -> list[dict]:
        """Newest first."""
        rows = (self.read_test(p.stem) for p in self.trials.glob("*.json"))
        return sorted((r for r in rows if r), key=lambda r: r.get("at", 0), reverse=True)

    def forget_tests(self) -> None:
        """Keep the last ones of each workflow, for a week. One whose copy is still in n8n stays, so that it can be removed."""
        count: dict[tuple, int] = {}
        for test in self.tests():
            key = test.get("connection"), test.get("workflow")
            count[key] = count.get(key, 0) + 1
            if not test.get("copy") and (count[key] > TESTS or time.time() - test.get("at", 0) > KEEP):
                (self.trials / f"{test['id']}.json").unlink(missing_ok=True)

    def read_call(self, call_id: str, place: Path | None = None) -> dict | None:
        try:
            found = json.loads(((place or self.calls) / f"{call_id}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return found if isinstance(found, dict) and found.get("id") == call_id else None

    def all_calls(self) -> list[dict]:
        """Oldest first."""
        rows = (self.read_call(p.stem) for p in self.calls.glob("*.json") if CALL_ID.fullmatch(p.stem))
        return sorted((r for r in rows if r), key=lambda r: r.get("at", 0))

    def open_calls(self) -> list[dict]:
        """Unfinished calls."""
        return [c for c in self.all_calls() if c.get("state") != "done"]

    def left_calls(self) -> list[dict]:
        """Finished dev calls whose run may still use the branch."""
        return [c for c in self.all_calls() if c.get("state") == "done" and c.get("follow")]

    # ---- what the lead's wake-ups need to know, read by director-watch

    def tell_lead(self, root: str, waiting: list[str], ended: dict | None = None) -> None:
        """The lead's tickets a run waits on, and the runs that ended with work to review."""
        self.folder().close()
        folder = self.path / "lead"
        folder.mkdir(mode=0o700, exist_ok=True)
        path = folder / f"{project_key(root)}.json"
        try:
            old = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            old = {}
        rows = [r for r in old.get("ended") or [] if r["at"] > time.time() - KEEP and r["id"] != (ended or {}).get("id")]
        new = {"version": 1, "root": root, "waiting": sorted(waiting), "ended": rows + ([ended] if ended else [])}
        if new == old or (not old and not waiting and not ended):
            return
        tmp = folder / f".{path.name}.{secrets.token_hex(6)}.tmp"
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
            json.dump(new, f, ensure_ascii=False)
        os.replace(tmp, path)

    def cancel(self, call_id: str, why: str) -> None:
        """The bridge owns a call's file, so a cancellation is a file beside it."""
        fd = os.open(self.calls / f"{call_id}.cancel", os.O_WRONLY | os.O_CREAT, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(why)

    def canceled(self, call_id: str) -> str:
        """Why the run no longer wants an answer, else empty."""
        try:
            return (self.calls / f"{call_id}.cancel").read_text(encoding="utf-8") or CANCELED
        except OSError:
            return ""

    def bridge_running(self) -> bool:
        """The bridge holds its lock for as long as it lives, so this is never wrong about a dead one."""
        try:
            fd = os.open(self.path / "bridge.lock", os.O_RDWR)
        except OSError:
            return False
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return False
        except BlockingIOError:
            return True
        finally:
            os.close(fd)


def alive(pid: object) -> bool:
    try:
        os.kill(int(pid), 0)
        return True
    except (ProcessLookupError, TypeError, ValueError):
        return False
    except PermissionError:
        return True
