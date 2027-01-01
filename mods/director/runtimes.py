"""Programs that parts of Director need at an exact version, in Director's own folder. The rules: CONTRACT.md, "runtimes.py".

mise fetches each one from the address and the checksum written in runtimes.json. mise itself is the user's when it is
recent enough, else the official one, downloaded here the same way."""
from __future__ import annotations

import errno
import fcntl
import hashlib
import json
import os
import re
import runpy
import shutil
import signal
import subprocess
import tempfile
import time
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from types import ModuleType
from typing import Callable, Iterator

HERE = Path(__file__).resolve().parent
WAIT = 1800
USER = re.compile(r"[a-z0-9][a-z0-9:._-]{0,79}")
# How to reach the network, and nothing else of the user's environment.
NETWORK = {"HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR"}


class Changed(ValueError):
    """What would be installed is not what the user accepted."""


class Stopped(ValueError):
    """The user ended this install."""


class CannotRun(ValueError):
    """There is no such program for this machine."""


@lru_cache(maxsize=1)
def agents() -> ModuleType:
    """The downloader, the unpacker and the platform of director-agents."""
    return runpy.run_path(str(HERE / "cached.py"))["load"](str(HERE / "bin/director-agents"))


@lru_cache(maxsize=1)
def catalog() -> dict:
    return json.loads((HERE / "runtimes.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def machine() -> str:
    """This machine as mise names it."""
    system, _, rest = agents().this_platform().partition("-")
    return f"{ {'darwin': 'macos'}.get(system, system)}-" + rest.replace("aarch64", "arm64").replace("x86_64", "x64")


def rosetta_advice() -> str:
    """Only probe hardware when the Intel build is missing. Keep choosing builds for this Python."""
    if machine() == "macos-x64":
        try:
            chip = subprocess.run(["/usr/sbin/sysctl", "-n", "hw.optional.arm64"], capture_output=True, text=True, timeout=2)
            if chip.returncode == 0 and chip.stdout.strip() == "1":
                return "Python runs under Rosetta on this Mac. Use the arm64 version of python3, then reopen Herdr."
        except (OSError, subprocess.SubprocessError):
            pass
    return ""


def spec(name: str) -> dict:
    """What runtimes.json says of a runtime on this machine."""
    entry = catalog()[name]
    build = entry["platforms"].get(machine())
    if not build:
        raise CannotRun(rosetta_advice() or f"There is no {entry['title']} for this machine ({machine()}).")
    return {"name": name, **{k: v for k, v in entry.items() if k != "platforms"}, **build}


def program(name: str) -> str:
    """Its path inside its folder, which can differ between platforms."""
    return catalog()[name].get("program") or spec(name)["program"]


def order(version: str) -> tuple:
    return tuple(int(n) for n in re.findall(r"\d+", version))


def root(data: Path) -> Path:
    return data / "runtimes"


def home(data: Path, item: dict) -> Path:
    return root(data) / item["name"] / f"{item['version']}-{item['sha256'][:12]}"


def homes(data: Path, name: str) -> list[Path]:
    """Every version installed, the newest first."""
    try:
        found = [p for p in (root(data) / name).iterdir() if (p / program(name)).is_file()]
    except (OSError, CannotRun):
        return []
    return sorted(found, key=lambda p: (order(p.name.rpartition("-")[0]), p.stat().st_mtime), reverse=True)


def where(data: Path, name: str = "node") -> Path | None:
    """The program to start now: the version of runtimes.json, else the newest one there."""
    found = homes(data, name)
    found = [p for p in found if p.name.startswith(catalog()[name]["version"] + "-")] or found
    return (found[0] / program(name)).resolve() if found else None


# ---------------------------------------------------------------- what it would cost


def private(base: Path) -> dict[str, str]:
    """An environment for mise where nothing of the user or of a project counts, but the way to the network."""
    folders = {f"MISE_{key}_DIR": str(base / key.lower()) for key in ("DATA", "CACHE", "STATE", "CONFIG", "TMP")}
    return {**{k: v for k, v in os.environ.items() if k.upper() in NETWORK}, **folders,
            "MISE_SYSTEM_CONFIG_DIR": str(base / "config"), "MISE_CEILING_PATHS": str(base), "MISE_TRUSTED_CONFIG_PATHS": str(base / "run"),
            "MISE_LOCKED": "1", "MISE_YES": "1", "MISE_HIDE_UPDATE_WARNING": "1", "NO_COLOR": "1",
            "HOME": str(base / "home"), "TMPDIR": str(base / "tmp"), "PATH": "/usr/bin:/bin", "LANG": "C"}


@lru_cache(maxsize=1)
def users_mise() -> str | None:
    """The mise of the user, when it is recent enough to check the checksum it is given."""
    path = shutil.which("mise")
    if not path or not os.path.isabs(path):
        return None
    with tempfile.TemporaryDirectory(prefix="director-mise-") as base:
        try:
            said = subprocess.run([path, "--version"], env={**private(Path(base)), "MISE_OFFLINE": "1"}, cwd=base, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, timeout=10, check=True).stdout
        except (OSError, ValueError, subprocess.SubprocessError):
            return None
    version = re.search(r"\b20\d\d\.\d+\.\d+\b", said)
    return path if version and order(version[0]) >= order(catalog()["mise"]["oldest"]) else None


def plan(data: Path, names: list[str]) -> dict:
    """What is missing, in the order to install it. The hash also covers the parts already there, so that a try that
    stopped half way can go on."""
    needed = [spec(name) for name in names]
    if any("backend" in item for item in needed) and "mise" not in names and not users_mise():
        needed.insert(0, spec("mise"))
    missing = [item for item in needed if not (home(data, item) / item["program"]).is_file()]
    if not any(item["name"] in names for item in missing):
        missing = []  # mise alone is of no use
    known = [[item[k] for k in ("name", "version", "url", "sha256")] for item in needed]
    there = next(p for p in (root(data), *root(data).parents) if p.exists())
    return {"hash": hashlib.sha256(json.dumps(known).encode()).hexdigest()[:16],
            "items": [{"name": item["name"], "title": item["title"], "version": item["version"], "source": item["url"].split("/")[2],
                       "url": item["url"], "download": item["download"], "disk": item["disk"]} for item in missing],
            "download": sum(item["download"] for item in missing), "disk": sum(item["disk"] for item in missing),
            "free": shutil.disk_usage(there).free}


# ---------------------------------------------------------------- install


@contextmanager
def lock(data: Path) -> Iterator[int | None]:
    """Held by the one install, and to remove. None when another process has it."""
    root(data).mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(root(data), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            mine = True
        except BlockingIOError:
            mine = False
        yield fd if mine else None
    finally:
        os.close(fd)


def progress(data: Path) -> dict | None:
    """The install going on: {name, title, version, done, total}."""
    try:
        now = json.loads((root(data) / ".progress").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    with lock(data) as free:  # free: that install was killed
        return now if free is None else None


def stop(data: Path) -> None:
    """End the install going on: it watches for the end of this file."""
    (root(data) / ".progress").unlink(missing_ok=True)


def install(data: Path, names: list[str], accepted: str, show: Callable[[dict], object] | None = None) -> None:
    """Install what plan() said, or raise one sentence for the user. An install by another process is waited for."""
    wanted = plan(data, names)
    if wanted["hash"] != accepted:
        raise Changed("What must be installed changed. Look at it again before you accept it.")
    if not wanted["items"]:
        return
    while True:
        with lock(data) as held:
            if held is not None:
                put(data, names, held, show or (lambda now: None))
                return
        now = progress(data)
        if now and show:
            show(now)
        time.sleep(0.25)


def put(data: Path, names: list[str], held: int, show: Callable[[dict], object]) -> None:
    """The install itself, with the lock held."""
    for left in root(data).glob(".tmp-*"):  # with the lock held, these have no owner
        shutil.rmtree(left, ignore_errors=True)
    now = plan(data, names)  # again: another process may have installed a part of it
    needs = now["disk"] + max((item["download"] for item in now["items"]), default=0)
    if needs > now["free"]:
        raise ValueError(f"It needs {needs / 1e6:.0f} MB, {now['free'] / 1e6:.0f} MB are free.")
    stop(data)
    with open(root(data) / ".progress", "x", encoding="utf-8", opener=lambda p, f: os.open(p, f, 0o600)) as note:
        try:
            for item in now["items"]:
                fetch(data, spec(item["name"]), held, note, show)
        finally:
            if os.fstat(note.fileno()).st_nlink:
                stop(data)


def fetch(data: Path, item: dict, held: int, note, show: Callable[[dict], object]) -> None:
    """Prepare one runtime in a temporary folder, then rename it into place."""
    now = {"name": item["name"], "title": item["title"], "version": item["version"], "done": 0, "total": item["download"]}
    tmp = Path(tempfile.mkdtemp(prefix=".tmp-", dir=root(data)))

    def tell(done: int) -> None:
        if not os.fstat(note.fileno()).st_nlink:
            raise Stopped("Stopped.")
        now["done"] = min(done, item["download"])
        note.seek(0)
        note.write(json.dumps(now).ljust(300))
        note.flush()
        show(dict(now))

    try:
        ready = by_mise(data, item, tmp, held, tell) if "backend" in item else directly(item, tmp, tell)
        if not (ready / item["program"]).is_file():
            raise ValueError(f"{item['title']} could not be installed: the download does not contain it.")
        tell(item["download"])
        place = home(data, item)
        place.parent.mkdir(mode=0o700, exist_ok=True)
        if place.exists():
            shutil.rmtree(place)
        os.utime(ready)
        os.rename(ready, place)
        older = [p for p in homes(data, item["name"]) if p != place]
        for old in older[1:]:  # an agent still running may use the version before
            if not running(old):
                shutil.rmtree(old, ignore_errors=True)
    except OSError as exc:
        why = "the disk is full" if exc.errno == errno.ENOSPC else exc.strerror or str(exc)
        raise ValueError(f"{item['title']} could not be installed: {why}.") from exc
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def wrong(item: dict) -> ValueError:
    return ValueError(f"The download of {item['title']} is not the one Director expects. It was deleted.")


def directly(item: dict, tmp: Path, tell: Callable[[int], object]) -> Path:
    """Download and check an archive ourselves: this is how mise arrives."""
    found, size = hashlib.sha256(), [0]
    with open(tmp / "archive", "wb") as out:
        def write(chunk: bytes) -> None:
            found.update(chunk)
            out.write(chunk)
            size[0] += len(chunk)
        try:
            agents().within(WAIT, lambda: agents().read_url(item["url"], write, 2 * item["download"]), lambda: tell(size[0]))
        except Stopped:
            raise
        except OSError as exc:
            if exc.errno == errno.ENOSPC:
                raise
            raise unreachable(item, str(exc)) from exc
        except ValueError as exc:
            raise unreachable(item, str(exc)) from exc
    if found.hexdigest() != item["sha256"]:
        raise wrong(item)
    agents().unpack(tmp / "archive", tmp / "files", item["program"])
    return tmp / "files"


def unreachable(item: dict, why: str) -> ValueError:
    return ValueError(f"{item['title']} could not be downloaded from {item['url'].split('/')[2]}: {agents().clean(why, 200).rstrip('.')}. "
                      "Check the connection. A company network may block this address.")


def by_mise(data: Path, item: dict, tmp: Path, held: int, tell: Callable[[int], object]) -> Path:
    """Let mise fetch it from the address of runtimes.json. With MISE_LOCKED it takes nothing else."""
    mise = users_mise() or home(data, spec("mise")) / program("mise")
    tool = item["backend"].removeprefix("core:")
    for folder in ("run", "home", "tmp"):
        (tmp / folder).mkdir()
    quoted = json.dumps  # the strings of runtimes.json are the same in TOML
    (tmp / "run/mise.toml").write_text(f"[tools]\n{quoted(tool)} = {quoted(item['version'])}\n", encoding="utf-8")
    (tmp / "run/mise.lock").write_text(
        f"lockfile_version = 5\n\n[[tools.{quoted(tool)}]]\nversion = {quoted(item['version'])}\nbackend = {quoted(item['backend'])}\n"
        f"specifiers = [{quoted(item['version'])}]\n\n[tools.{quoted(tool)}.{quoted('platforms.' + machine())}]\n"
        f"checksum = {quoted('sha256:' + item['sha256'])}\nurl = {quoted(item['url'])}\n", encoding="utf-8")
    with open(tmp / "said", "wb") as said:
        # It inherits the lock: if this process is killed, nobody cleans up under it.
        with subprocess.Popen([str(mise), "install", f"{tool}@{item['version']}"], cwd=tmp / "run", env=private(tmp), stdin=subprocess.DEVNULL,
                              stdout=said, stderr=said, start_new_session=True, pass_fds=(held,)) as process:
            try:
                end = time.monotonic() + WAIT
                while process.poll() is None:
                    tell(sum(p.stat().st_size for p in (tmp / "data/downloads").rglob("*") if p.is_file()))
                    if time.monotonic() > end:
                        raise ValueError(f"{item['title']} could not be installed: it took more than {WAIT // 60} minutes.")
                    time.sleep(0.25)
            finally:
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)
    if process.returncode:
        raise failure(item, (tmp / "said").read_text(encoding="utf-8", errors="replace"))
    made = [p for p in (tmp / "data/installs").glob(f"*/{item['version']}") if not p.is_symlink()]
    if len(made) != 1:
        raise ValueError(f"{item['title']} could not be installed: mise did not put it where Director expects it.")
    return made[0]


def failure(item: dict, said: str) -> ValueError:
    """One sentence out of what mise wrote."""
    if re.search(r"checksum mismatch", said, re.I):
        return wrong(item)
    lines = [re.sub(r"^mise ERROR\s+", "", line) for line in said.splitlines() if line.startswith("mise ERROR")]
    why = next((line for line in lines if not re.match(r"Version:|Run with", line)), "mise stopped")
    if re.search(r"error sending request|dns error|connection|timed out|HTTP status", said, re.I):
        return unreachable(item, why.rpartition(": ")[2])
    return ValueError(f"{item['title']} could not be installed: {agents().clean(why, 300).rstrip('.')}.")


# ---------------------------------------------------------------- who uses it, and removal


def use(data: Path, name: str, user: str) -> None:
    if name not in catalog() or not USER.fullmatch(user):
        raise ValueError("not a runtime or not a user")
    path = root(data) / ".users" / name
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    (path / user).touch(mode=0o600)


def release(data: Path, user: str) -> None:
    if USER.fullmatch(user):
        for path in (root(data) / ".users").glob("*/" + user):
            path.unlink(missing_ok=True)


def users(data: Path, name: str) -> list[str]:
    if name == "mise":
        return [other for other in catalog() if "backend" in catalog()[other] and homes(data, other)]
    return sorted(p.name for p in (root(data) / ".users" / name).glob("*"))


def running(path: Path) -> bool:
    """Does a process run a program of this folder?"""
    inside = f"{path.resolve()}/"
    if Path("/proc/self/cmdline").exists():
        for process in Path("/proc").glob("[0-9]*/cmdline"):
            try:
                if inside.encode() in process.read_bytes():
                    return True
            except OSError:  # it ended
                pass
        return False
    try:
        return inside in subprocess.run(["ps", "-axww", "-o", "command="], capture_output=True, text=True, errors="replace", timeout=10, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return True


def listing(data: Path) -> list[dict]:
    """One row per version installed. Only the first of each runtime is given to new launches, so it has the users."""
    rows = []
    for name, entry in catalog().items():
        current = where(data, name)
        for path in homes(data, name):
            disk = sum(p.lstat().st_blocks * 512 for p in path.rglob("*") if not p.is_symlink())
            rows.append({"name": name, "title": entry["title"], "version": path.name.rpartition("-")[0], "latest": entry["version"], "disk": disk,
                         "users": users(data, name) if current == (path / program(name)).resolve() else []})
    return rows


def remove(data: Path, only: str | None = None) -> list[str]:
    """Delete what nobody uses and return it, as "Node.js 24.24.0". With `only`, that program, and mise when it fetched nothing else."""
    gone = []
    if progress(data):
        raise ValueError("An install is going on. Try again when it is done.")
    with lock(data) as held:
        if held is None:
            raise ValueError("Director is busy with its programs. Try again.")
        for name in sorted(catalog() if only is None else {only, "mise"}, key=lambda name: name == "mise"):  # mise last: the others are its users
            keep = where(data, name) if users(data, name) else None
            for path in homes(data, name):
                if keep != (path / program(name)).resolve() and not running(path):
                    shutil.rmtree(path)
                    gone.append(f"{catalog()[name]['title']} {path.name.rpartition('-')[0]}")
    return gone
