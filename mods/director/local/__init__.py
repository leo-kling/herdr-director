"""A model that runs on the user's computer. The rules: CONTRACT.md, "Local models".

This file holds what the four modules share: the errors, the files and the list of models. director-local alone puts the
modules together. They do not call each other."""
from __future__ import annotations

import fcntl
import json
import os
import re
import runpy
import secrets
import subprocess
import time
from collections.abc import Iterator
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from types import ModuleType

HERE = Path(__file__).resolve().parent
PROC = Path("/proc")
GB = 1024 ** 3  # memory, as computers are sold. Disks and downloads count in 10 ** 9
KEEP_MEMORY = 6 * GB  # for the system and the other apps
TRY_MEMORY = 3 * GB  # the least to keep when the user tries a model against our advice
KEEP_DISK = 10 * 10 ** 9
CONTEXTS = (65536, 32768)  # tokens, the first one that fits
SLEEP = 300  # seconds without a request before the model leaves the memory
STOP = 900  # seconds without a dev before the server ends
RUNTIME, RUNTIME_USER = "llama.cpp", "local-model"  # its name in runtimes.json, and ours there
ID = re.compile(r"[a-z0-9][a-z0-9.-]{0,63}")
FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\.gguf")


def shared_env() -> dict[str, str]:
    """The setup worker, watcher and model serve all the devs, even when one dev started them."""
    env = dict(os.environ, DIRECTOR_SHARED="1")
    env.pop("DIRECTOR_JOB", None)
    return env


class Invalid(ValueError):
    """A refused value."""
    code = 2


class Unknown(ValueError):
    """No model has this id."""
    code = 3


class Refused(ValueError):
    """It changed since the user looked, or a dev uses it."""
    code = 4


class CannotRun(ValueError):
    """Not on this computer."""
    code = 5


class NotAccepted(ValueError):
    """Something must be downloaded and the user has not accepted it."""
    code = 6


class Stopped(ValueError):
    """The user paused or cancelled. A `show` raises it: clean up and let it through."""


# ---------------------------------------------------------------- files


@lru_cache(maxsize=1)
def ticket_api() -> ModuleType:
    return runpy.run_path(str(HERE.parent / "cached.py"))["load"](str(HERE.parent / "bin/director-ticket"))


def home(data: Path) -> Path:
    return data / "local"


@contextmanager
def folder(data: Path) -> Iterator:
    """The private folder, locked. Its read() and write() never follow a link."""
    home(data).mkdir(mode=0o700, parents=True, exist_ok=True)
    opened = ticket_api().Folder(os.open(home(data), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW))
    try:
        os.fchmod(opened.fd, 0o700)
        opened.lock()
        yield opened
    finally:
        opened.close()


def read_note(data: Path, name: str) -> dict | None:
    """server.json, users.json or setup.json. None when it is missing or damaged: these can be made again."""
    try:
        found = json.loads((home(data) / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return found if isinstance(found, dict) else None


def write_note(data: Path, name: str, value: dict) -> None:
    with folder(data) as opened:
        opened.write(name, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def read(data: Path) -> dict:
    """local.json. A damaged one is an error, never a guess."""
    path = home(data) / "local.json"
    saved = {"version": 1, "revision": 0, "mode": None, "model": None, "context": None, "yours": None, "trial": None}
    try:
        found = ticket_api().load(path.read_text(encoding="utf-8"), path)
    except FileNotFoundError:
        return saved
    if not isinstance(found, dict) or found.get("version") != 1 or found.get("mode") not in (None, "managed", "yours"):
        raise ValueError(f"cannot use {path}: unexpected content")
    return {**saved, **found}


@contextmanager
def edit(data: Path) -> Iterator[dict]:
    """Lock, read, change, replace."""
    with folder(data) as opened:
        saved = read(data)
        before = json.dumps(saved)
        yield saved
        if json.dumps(saved) != before:
            saved["revision"] += 1
            opened.write("local.json", json.dumps(saved, ensure_ascii=False, indent=2) + "\n", durable=True)


@contextmanager
def alone(data: Path, name: str, wait: float = 0) -> Iterator[int | None]:
    """A lock that ends with its last holder, even killed. None when somebody still has it after `wait` seconds: `status` takes
    it for an instant. The number can go to a child."""
    home(data).mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(home(data) / name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        end = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                mine = True
            except BlockingIOError:
                mine = False
            if mine or time.monotonic() >= end:
                break
            time.sleep(0.02)
        yield fd if mine else None
    finally:
        os.close(fd)


def key(data: Path) -> str:
    """What a program must send to use the server. Made once. Give it by variable, never in a command, a log or an answer."""
    with folder(data) as opened:
        found = opened.read("key")
        if not found:
            found = secrets.token_urlsafe(32)
            opened.write("key", found, durable=True)
        return found


def weights(data: Path, model: dict) -> Path:
    """The file to give to the server: the user's own, or the first one of a download."""
    return Path(model["path"]) if model["source"] == "file" else model_folder(data, model) / model["files"][0]["name"]


def model_folder(data: Path, model: dict) -> Path:
    """Where Director downloads it. Another revision has another folder."""
    return home(data) / "models" / f"{model['id']}-{model['revision'][:12]}"


def started(pid: int, *, legacy: bool = False) -> str | None:
    """When this process started, or None. With its number it names one process: numbers are used again."""
    if type(pid) is not int or pid <= 1:
        return None
    env = {**os.environ, "LC_ALL": "C"}
    if not legacy:
        try:
            # Linux start ticks (field 22) are relative to this boot. The process name can itself contain ')'.
            boot = (PROC / "sys/kernel/random/boot_id").read_text(encoding="ascii").strip()
            fields = (PROC / str(pid) / "stat").read_bytes().rsplit(b")", 1)[1].split()
            if fields[0] == b"Z":  # it has ended, and its parent has not collected it yet
                return None
            ticks = fields[19]
            if boot and ticks.isdigit():
                return f"proc:{boot}:{int(ticks)}"
        except (OSError, ValueError, IndexError):
            pass
        env["TZ"] = "UTC0"
    try:
        said = subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], env=env, capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    stamp = " ".join(said.stdout.split())
    return (stamp if legacy else f"utc:{stamp}") if stamp else None


def alive(process: dict | None) -> bool:
    """Use the stable mark when present. Earlier watchers only know the local start time."""
    stamp = process and process.get("mark", process.get("started"))
    if not isinstance(stamp, str) or not stamp:
        return False
    return started(process.get("pid"), legacy="mark" not in process) == stamp


# ---------------------------------------------------------------- the list


def listed(path: Path = HERE.parent / "local-models.json") -> dict:
    """The models that Director knows, checked: a wrong entry is a fault of ours, never skipped."""
    found = json.loads(path.read_text(encoding="utf-8"))

    def need(ok: object, what: str) -> None:
        if not ok:
            raise ValueError(f"{path.name}: {what}")

    need(found["version"] == 1 and re.fullmatch(r"\d{4}-\d\d-\d\d", found["checked"]), "version 1 and a date are needed")
    for m in found["models"]:
        name = m.get("id")
        need(isinstance(name, str) and ID.fullmatch(name), f"{name!r} is not an id")
        need(re.fullmatch(r"[\w.-]+/[\w.-]+", m.get("repo", "")), f"{name} has no repository")
        need(re.fullmatch(r"[0-9a-f]{40}", m.get("revision", "")), f"{name} has no exact revision")
        need(m.get("files"), f"{name} has no file")
        for f in m["files"]:
            need(FILE.fullmatch(f.get("name", "")), f"{name} has a file without a plain name")
            need(type(f.get("size")) is int and f["size"] > 0, f"{name} has a file without a size")
            need(re.fullmatch(r"[0-9a-f]{64}", f.get("sha256", "")), f"{name} has a file without a sha256")
        for field in ("title", "publisher", "made_by", "license"):
            need(isinstance(m.get(field), str) and m[field], f"{name} has no {field}")
        need(m.get("website", "").startswith("https://"), f"{name} has no website")
        needs = m.get("memory") or {}
        need(set(needs) == {str(c) for c in CONTEXTS} and all(type(v) is int and v > size(m) for v in needs.values()), f"{name} has no memory for each context")
        need("recommend_from" in m and (m["recommend_from"] is None or type(m["recommend_from"]) is int), f"{name} does not say from which memory it is recommended")
        need("tested" in m and (m["tested"] is None or set(m["tested"]) == {"date", "runtime", "computer", "passed", "tries"}), f"{name} does not say how it was tested")
    names = [m["id"] for m in found["models"]]
    need(len(names) == len(set(names)), "two models have the same id")
    return {**found, "models": [{**m, "source": "list"} for m in found["models"]]}


def size(model: dict) -> int:
    return sum(f["size"] for f in model["files"])


def address(model: dict, name: str) -> str:
    return f"https://huggingface.co/{model['repo']}/resolve/{model['revision']}/{name}"
