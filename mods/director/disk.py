"""Free space on the disk of the devs' copies: finds the build caches of a copy, measures them and deletes them. Never the code.

A cache is a folder of the copy that Git ignores, without a tracked file, that its tool marked with a CACHEDIR.TAG (https://bford.info/cachedir/)
or that Python or pytest filled with cache files, or that the project names. In doubt it stays: `Keep` says why in a few words.

Deleting takes four steps: look, move the folder to .director/cleaning/ in the same copy, look again, delete. The folder that waits there is called
`moved` until the second look and `delete` after it, so a cleaning that was stopped can be undone or finished.
"""
from __future__ import annotations

import ctypes
import fcntl
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import time
import unicodedata
from collections.abc import Callable, Iterable, Iterator
from contextlib import AbstractContextManager, contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from urllib.parse import quote, unquote_to_bytes

GB = 1_000_000_000
KEEP_FREE = 20  # GB, until the user chooses
QUIET_S = 15 * 60
SIGNATURE = b"Signature: 8a477f597d28d172789f06886806bc55"
ASIDE = ".director/cleaning"
FOLDER = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


class Keep(Exception):
    """This folder, or this copy, is left alone. The text is the reason."""


# ---------------------------------------------------------------- the limit


def keep_free(data: Path) -> int:
    """The user's limit in bytes, 0 when it is off. ValueError for a file that does not say it: then nothing may be deleted."""
    path = data / "disk.json"
    try:
        value = json.loads(path.read_text(encoding="utf-8")).get("keep_free_gb")
    except FileNotFoundError:
        return KEEP_FREE * GB
    except (OSError, ValueError, AttributeError, RecursionError):
        value = None
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError(f"Cannot read the free space to keep in {path}. Nothing is emptied until you choose it again in Settings > Disk.")
    return int(value * GB)


def free(path: Path) -> int:
    return shutil.disk_usage(path).free


def said(size: int) -> str:
    """The unit and the rounding that people see in the Finder: 1 GB is 1,000,000,000 bytes."""
    if size < GB:
        return f"{size / 1_000_000:.0f} MB"
    return f"{size / GB:.1f}".removesuffix(".0") + " GB" if size < 10 * GB else f"{size // GB} GB"


# ---------------------------------------------------------------- one folder of a copy


def valid(name: str) -> str:
    """A name of the project's list as a path in the copy, or ''."""
    parts = PurePosixPath(name).parts
    if not parts or name[0] in "/~" or "\0" in name or parts[0].casefold() == ".director" or any(part == ".." or part.casefold() == ".git" for part in parts):
        return ""
    return str(PurePosixPath(*parts))


@contextmanager
def opened(base: Path, name: str) -> Iterator[int]:
    """A folder reached from base without going through any link."""
    try:
        fd = os.open(base, FOLDER)
        try:
            for part in PurePosixPath(name).parts:
                inner = os.open(part, FOLDER, dir_fd=fd)
                os.close(fd)
                fd = inner
        except OSError:
            os.close(fd)
            raise
    except FileNotFoundError:
        raise Keep("it is gone") from None
    except OSError as exc:
        raise Keep("it is a link, or cannot be opened") from exc
    try:
        yield fd
    finally:
        os.close(fd)


@dataclass
class Size:
    size: int = 0  # bytes on the disk
    files: int = 0
    newest: int = 0  # the last write inside, in nanoseconds
    complete: bool = True
    trouble: str = ""  # why it must not be deleted
    locks: list[str] = field(default_factory=list)


def measure(folder: Path, *, seen: set | None = None, without: Iterable[str] = (), until: float = math.inf) -> Size:
    """What a folder takes, without following a link or entering another disk. A file with several names counts once in `seen`."""
    found, seen, without, me = Size(), set() if seen is None else seen, set(without), os.geteuid()
    try:
        top = os.lstat(folder)
    except FileNotFoundError:
        raise Keep("it is gone") from None
    found.size, todo = top.st_blocks * 512, [str(folder)]

    def trouble(path, words):
        found.trouble = found.trouble or f"{os.path.relpath(path, folder)} {words}"
    while todo:
        if time.monotonic() > until:
            found.complete = False
            break
        here = todo.pop()
        try:
            with os.scandir(here) as listing:
                entries = [(entry, entry.stat(follow_symlinks=False)) for entry in listing if entry.path not in without]
        except FileNotFoundError:  # a tool is at work there
            trouble(here, "changes right now")
            continue
        except OSError:
            found.complete = False
            trouble(here, "cannot be read")
            continue
        for entry, info in entries:
            found.files += 1
            found.newest = max(found.newest, info.st_mtime_ns)
            if entry.name.casefold() == ".git":
                trouble(here, "is a Git repository")
            if stat.S_ISDIR(info.st_mode):
                if info.st_dev != top.st_dev:
                    trouble(entry.path, "is another disk")
                    continue
                if info.st_uid != me or info.st_mode & 0o700 != 0o700:
                    trouble(entry.path, "cannot be read or changed")
                todo.append(entry.path)
            elif info.st_nlink > 1:
                if (info.st_dev, info.st_ino) in seen:
                    continue
                seen.add((info.st_dev, info.st_ino))
            if entry.name.startswith(".cargo") and entry.name.endswith("lock") and stat.S_ISREG(info.st_mode):
                found.locks.append(entry.path)
            found.size += info.st_blocks * 512
    return found


# ---------------------------------------------------------------- what Git says


def git(work: Path, *args: str, ok: tuple[int, ...] = (0,)) -> tuple[int, str]:
    res = subprocess.run(["git", "-C", str(work), *args], stdin=subprocess.DEVNULL, capture_output=True, check=False)
    if res.returncode not in ok:
        raise Keep("Git cannot tell what it holds")
    return res.returncode, os.fsdecode(res.stdout)


def fold(path: str) -> str:
    """The same name for a disk that ignores case and accents' form, as on a Mac."""
    return unicodedata.normalize("NFC", path).casefold()


def ignored_folders(work: Path) -> list[str]:
    """The folders where Git ignores everything, the outer one of each."""
    listed = git(work, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory")[1].split("\0")
    return [path[:-1] for path in listed if path.endswith("/")]


def check_git(work: Path, name: str, moved: bool | Path = False) -> None:
    """Git cannot show a file again inside a folder that it ignores itself, so the folder answers for all it holds."""
    want = fold(name)
    tracked = git(work, "ls-files", "-z")[1] + git(work, "ls-tree", "-r", "-z", "--name-only", "HEAD")[1]
    if any(path == want or path.startswith(want + "/") or want.startswith(path + "/") for path in map(fold, tracked.split("\0")) if path):
        raise Keep("it holds files of the project")
    # While the folder is away, only the last slash says that the name is one.
    if git(work, "check-ignore", "-q", "--", f"./{name}" + "/" * bool(moved), ok=(0, 1))[0]:
        # pytest normally ignores everything from inside the directory. Its rule moves with it.
        if Path(name).name == ".pytest_cache" and pytest_ignored(moved if isinstance(moved, Path) else work / name):
            return
        raise Keep("Git does not ignore it")


def pytest_ignored(folder: Path) -> bool:
    try:
        with opened(folder, "") as fd:
            with open(os.open(".gitignore", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), "rb") as rules:
                info = os.fstat(rules.fileno())
                return stat.S_ISREG(info.st_mode) and info.st_size < 1024 and [
                    line for line in rules.read(1024).splitlines() if line and not line.startswith(b"#")] == [b"*"]
    except (Keep, OSError):
        return False


def python_cache(folder: Path) -> bool:
    """A familiar directory name alone is not enough to discard its contents."""
    def matches(fd, prefix=""):
        for name in os.listdir(fd):
            mode = os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode
            path = prefix + name
            if folder.name == "__pycache__":
                if not stat.S_ISREG(mode) or not name.endswith((".pyc", ".pyo")):
                    return False
            elif stat.S_ISDIR(mode) and path in ("v", "v/cache"):
                child = os.open(name, FOLDER, dir_fd=fd)
                try:
                    if not matches(child, path + "/"):
                        return False
                finally:
                    os.close(child)
            elif not stat.S_ISREG(mode) or path not in (
                    "CACHEDIR.TAG", ".gitignore", "README.md", "v/cache/nodeids", "v/cache/lastfailed", "v/cache/stepwise"):
                return False
        return True

    try:
        with opened(folder, "") as fd:
            return matches(fd)
    except (Keep, OSError):
        return False


def tagged(folder: Path) -> bool:
    """Marked by its tool. Python and Node.js environments are not caches: a build does not make them again."""
    if folder.name == "node_modules" or os.path.lexists(folder / "pyvenv.cfg"):
        return False
    if folder.name in ("__pycache__", ".pytest_cache"):
        return python_cache(folder)
    try:
        with open(os.open(folder / "CACHEDIR.TAG", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as tag:
            return stat.S_ISREG(os.fstat(tag.fileno()).st_mode) and tag.read(len(SIGNATURE)) == SIGNATURE
    except OSError:
        return False


# Only when removing a whole copy. Cleaning caches in a live project has stricter rules.
BUILD_FOLDERS = {"node_modules", ".venv", "dist", "build", "out", "target", "coverage", ".next", ".nuxt",
                 ".turbo", ".cache", ".gradle", ".mypy_cache", ".ruff_cache"}


def build_output(folder: Path) -> bool:
    if folder.name in BUILD_FOLDERS or tagged(folder):
        return True
    try:
        return stat.S_ISREG((folder / "pyvenv.cfg").lstat().st_mode)
    except OSError:
        return False


def saved_work(name: str) -> bool:
    return bool(re.fullmatch(r"left(?:-[0-9]+)?", name))


def saved_folders(root: Path, slugs: list[str]) -> list[str]:
    """Only for an explicit clean. Never enter a folder of saved work."""
    runs = ".director/runs"
    saved = []
    with suppress(Keep, OSError), opened(root, runs) as fd:
        for slug in slugs or sorted(os.listdir(fd)):
            with suppress(Keep, OSError), opened(root, f"{runs}/{slug}") as run:
                for name in sorted(os.listdir(run)):
                    if saved_work(name) and stat.S_ISDIR(os.stat(name, dir_fd=run, follow_symlinks=False).st_mode):
                        saved.append(str(root / runs / slug / name))
    return saved


def find(work: Path, names: list[str]) -> tuple[list[str], list[tuple[str, str]]]:
    """The caches of a copy, and what the list names that is none, with the reason."""
    kept = [(name, "it is not a folder of the copy") for name in names if not valid(name)]
    named = [valid(name) for name in names if valid(name) and os.path.lexists(work / valid(name))]
    found = []
    for name in dict.fromkeys([*named, *(path for path in ignored_folders(work) if valid(path) and tagged(work / path))]):
        try:
            with opened(work, name):
                check_git(work, name)
            found.append(name)
        except Keep as exc:
            kept.append((name, str(exc)))
    return [name for name in found if not any(name.startswith(other + "/") for other in found)], kept


# ---------------------------------------------------------------- the programs of this computer


def running() -> dict[int, str]:
    """The folder that each program of this user is in, by process. Those of other users are not told."""
    if sys.platform != "darwin":
        found = {}
        for name in filter(str.isdigit, os.listdir("/proc")):
            with suppress(OSError):
                found[int(name)] = os.readlink(f"/proc/{name}/cwd")
        return found
    # proc_pidinfo(PROC_PIDVNODEPATHINFO): two structures of 152 bytes and a path of 1024, the first for the folder. lsof changes the accents.
    lib, info, found = ctypes.CDLL(None), ctypes.create_string_buffer(2352), {}
    pids = (ctypes.c_int * (lib.proc_listallpids(None, 0) + 200))()
    for pid in pids[:max(0, lib.proc_listallpids(pids, ctypes.sizeof(pids)))]:
        if lib.proc_pidinfo(pid, 9, ctypes.c_uint64(0), info, len(info)) == len(info):
            found[pid] = os.fsdecode(info.raw[152:152 + 1024].split(b"\0")[0])
    return found


def check_programs(work: Path, *, snapshot: dict[int, str] | None = None) -> None:
    try:
        found = running() if snapshot is None else snapshot
    except (OSError, AttributeError):
        found = {}
    if os.getpid() not in found:  # the one whose folder is known
        raise Keep("Director cannot tell whether a program runs there")
    home = fold(os.path.realpath(work))
    inside = next((pid for pid, folder in found.items() if pid != os.getpid() and (fold(folder) + "/").startswith(home + "/")), None)
    if inside:
        raise Keep(f"a program runs there (process {inside})")


@contextmanager
def held(locks: list[str]) -> Iterator[None]:
    """Cargo's own locks, so that no build starts or goes on meanwhile."""
    taken = []
    try:
        for path in locks:
            try:
                taken.append(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK))
                fcntl.flock(taken[-1], fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise Keep("a build holds it") from None
        yield
    finally:
        for fd in taken:
            os.close(fd)


# ---------------------------------------------------------------- deleting


def look(work: Path, name: str) -> Size:
    """The size of a cache that may go now."""
    found = measure(work / name)
    if found.trouble:
        raise Keep(found.trouble)
    top = os.lstat(work / name)
    if top.st_dev != os.lstat(work).st_dev:
        raise Keep("it is on another disk")
    if max(found.newest, top.st_mtime_ns) > (time.time() - QUIET_S) * 1e9:
        raise Keep(f"something was written in the last {QUIET_S // 60} minutes")
    with held(found.locks):
        return found


def move_aside(work: Path, name: str) -> Path:
    aside = f"{ASIDE}/{quote(os.fsencode(name), safe='')}"
    if len(aside) - len(ASIDE) > 255:
        raise Keep("its path is too long")
    check_aside(work)
    try:
        (work / aside).mkdir(parents=True)
    except FileExistsError:
        raise Keep(f"what an earlier cleaning left is still in {ASIDE}") from None
    parent, _, last = name.rpartition("/")
    with opened(work, parent) as source, opened(work, aside) as dest:
        os.rename(last, "moved", src_dir_fd=source, dst_dir_fd=dest)
    return work / aside / "moved"


def check_aside(work: Path) -> None:
    """The folder put aside must not look like a change to commit, nor be reached through a link."""
    try:
        check_git(work, ASIDE, moved=True)
    except Keep:
        raise Keep("Git does not ignore .director/ in this copy") from None
    for path in (".director", ASIDE):
        if os.path.lexists(work / path):
            with opened(work, path):
                pass


def look_again(work: Path, name: str, moved: Path, before: Size, identity: tuple[int, int]) -> None:
    top, now = os.lstat(moved), measure(moved)
    if (top.st_dev, top.st_ino) != identity or now.trouble or (now.files, now.newest, now.size) != (before.files, before.newest, before.size):
        raise Keep("it changed meanwhile")
    check_git(work, name, moved=moved)
    check_programs(work)


def put_back(work: Path, name: str, moved: Path) -> None:
    """Its place may be taken by a new one: then it waits for the next cleaning."""
    parent, _, last = name.rpartition("/")
    with opened(work, parent) as dest:
        try:
            os.rename(moved, last, dst_dir_fd=dest)
        except OSError:
            raise Keep(f"a tool made a new one meanwhile. The old one is in {ASIDE} until the next cleaning") from None


def delete(folder: Path) -> None:
    try:
        shutil.rmtree(folder)
    except OSError as exc:
        raise Keep(f"it could not be deleted in full ({exc.strerror or exc}). The next cleaning tries again") from exc


def tidy(work: Path) -> None:
    """The folders of the cleaning itself, once they are empty."""
    with suppress(OSError):
        for aside in (work / ASIDE).iterdir():
            with suppress(OSError):
                aside.rmdir()
        (work / ASIDE).rmdir()
        (work / ".director").rmdir()


def empty(work: Path, name: str, guard: Callable[[], AbstractContextManager]) -> int:
    """Delete one cache, and return what it took. guard() holds off the devs and commands of Director while the folder moves."""
    try:
        before = look(work, name)
        with guard(), held(before.locks):
            check_programs(work)
            check_git(work, name)
            top = os.lstat(work / name)
            moved = move_aside(work, name)
            try:
                look_again(work, name, moved, before, (top.st_dev, top.st_ino))
            except (Keep, OSError):
                put_back(work, name, moved)
                raise
            os.rename(moved, moved.with_name("delete"))
        delete(moved.with_name("delete"))
    except FileNotFoundError:
        raise Keep("it is gone") from None
    except OSError as exc:
        raise Keep(f"it could not be moved ({exc.strerror or exc})") from exc
    finally:
        tidy(work)
    return before.size


def finish(work: Path, kept: list[tuple[str, str]]) -> None:
    """Undo or finish a cleaning that was stopped."""
    if not os.path.lexists(work / ASIDE):
        return
    try:
        check_aside(work)
        for aside in sorted((work / ASIDE).iterdir()):
            name, moved = valid(os.fsdecode(unquote_to_bytes(aside.name))), aside / "moved"
            try:
                if not name:
                    raise Keep("Director did not put it there")
                with opened(work, f"{ASIDE}/{aside.name}"):
                    pass
                if moved.exists():
                    try:
                        put_back(work, name, moved)
                    except Keep:  # its place is taken: it is an old cache now
                        if measure(moved).trouble:
                            raise
                        check_git(work, name)
                        moved.rename(aside / "delete")
                if (aside / "delete").exists():
                    delete(aside / "delete")
            except Keep as exc:
                kept.append((f"{ASIDE}/{aside.name}", str(exc)))
    except (Keep, OSError) as exc:
        kept.append((ASIDE, str(exc)))
    finally:
        tidy(work)
