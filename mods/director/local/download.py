"""Bring a model of the list here, and take it away. The rules: CONTRACT.md, "Local models", "Downloading"."""
from __future__ import annotations

import errno
import hashlib
import http.client
import os
import queue
import shutil
import ssl
import stat
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from collections.abc import Callable
from pathlib import Path

import local
import net

WAITS = (1, 5, 15)  # seconds before each new try after a cut
PROGRESS = 10 ** 7  # bytes: after a try that brought as much, the next cut has all its tries again
SILENCE = 60  # seconds without a byte before it counts as a cut
CHUNK = 1 << 18  # the most that is read at once. Eight of them can wait for the disk
FULL = (errno.ENOSPC, errno.EDQUOT, errno.EFBIG)


class Cut(Exception):
    """The connection ended early. Another try can go on."""


# The bytes of a file, 0 when it is not one.
def there(path: Path) -> int:
    try:
        about = path.lstat()
    except (FileNotFoundError, NotADirectoryError):
        return 0
    return about.st_size if stat.S_ISREG(about.st_mode) else 0


def part_of(path: Path) -> Path:
    return path.with_name(path.name + ".part")


def have(data: Path, model: dict) -> int:
    """The bytes already here, finished or not. All of them when every file is finished and checked."""
    folder = local.model_folder(data, model)
    return sum(min(there(folder / f["name"]) or there(part_of(folder / f["name"])), f["size"]) for f in model["files"])


def fetch(data: Path, model: dict, show: Callable[[dict], object]) -> None:
    """Download what is missing and check it. Goes on from what is there. `show({"done", "total", "rate"})` is called at least
    once a second, in bytes and bytes a second. When it raises, stop, keep what is there and let it through."""
    room(data, model)
    folder, total = local.model_folder(data, model), local.size(model)
    for path in (local.home(data), folder.parent, folder):
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
    tell = progress(lambda: have(data, model), total, show)
    try:
        for f in model["files"]:
            path = folder / f["name"]
            if not there(path):
                bring(local.address(model, f["name"]), part_of(path), f["size"], tell)
                check(part_of(path), f["sha256"], tell)
                os.replace(part_of(path), path)
    except (Cut, OSError) as exc:
        if isinstance(exc, OSError) and exc.errno not in FULL:
            raise
        why = "The disk is full. " if isinstance(exc, OSError) else ""
        raise ValueError(f"{why}The download stopped at {have(data, model) / 1e9:.1f} of {total / 1e9:.1f} GB. What you have is kept.") from exc
    tell(True)


# Refuse to start when the disk would be too full at the end.
def room(data: Path, model: dict) -> None:
    here = have(data, model)
    missing = local.size(model) - here
    free = shutil.disk_usage(next(p for p in (data, *data.parents) if p.exists())).free
    if missing and missing > free - local.KEEP_DISK:
        needed, rest, keep, now = (f"{n / 1e9:.1f}".removesuffix(".0") for n in (missing + local.KEEP_DISK, missing, local.KEEP_DISK, free))
        raise local.CannotRun(f"Needs {needed} GB free: {rest} for {'the rest of ' if here else ''}the model and {keep} for your computer. You have {now}.")


# A function to call often: it calls `show` twice a second, with the speed of the last ten seconds.
def progress(done: Callable[[], int], total: int, show: Callable[[dict], object]) -> Callable[..., None]:
    seen: deque[tuple[float, int]] = deque()

    def tell(always: bool = False) -> None:
        now = time.monotonic()
        if seen and now - seen[-1][0] < 0.5 and not always:
            return
        seen.append((now, done()))
        while now - seen[0][0] > 10 and len(seen) > 2:
            seen.popleft()
        spent, came = now - seen[0][0], seen[-1][1] - seen[0][1]
        show({"done": seen[-1][1], "total": total, "rate": int(came / spent) if spent >= 1 and came >= 0 else None})
    return tell


# ---------------------------------------------------------------- one file


# Fill `part` up to `size` bytes, with new tries when the connection is cut.
def bring(url: str, part: Path, size: int, tell: Callable[[], None]) -> None:
    tries = 0
    while (before := there(part)) != size:
        try:
            tell()
            receive(url, part, size, tell)
            if there(part) != size:
                raise Cut
        except Cut:
            if there(part) - before >= PROGRESS:
                tries = 0
            if tries == len(WAITS):
                raise
            end = time.monotonic() + WAITS[tries]
            tries += 1
            while (left := end - time.monotonic()) > 0:
                tell()
                time.sleep(min(left, 0.25))


# One request, written as it comes. The network has a thread of its own, so that `tell` is called also when nothing comes.
# Only this function writes: when it ends, for any reason, nothing changes the file any more.
def receive(url: str, part: Path, size: int, tell: Callable[[], None]) -> None:
    came: queue.Queue = queue.Queue(maxsize=8)
    over = threading.Event()
    with open(part, "ab", buffering=0, opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW, 0o600)) as out:
        if there(part) > size:
            out.truncate(0)
        at = there(part)
        threading.Thread(target=request, args=(url, at, size, came, over), daemon=True).start()
        try:
            last = time.monotonic()
            while True:
                tell()
                try:
                    kind, value = came.get(timeout=0.25)
                except queue.Empty as exc:
                    if time.monotonic() - last > SILENCE:
                        raise Cut from exc
                    continue
                last = time.monotonic()
                if kind == "error":
                    raise value
                if kind == "end":
                    os.fsync(out.fileno())
                    return
                if kind == "from":  # 0 when the server sends the whole file again
                    out.truncate(value)
                    at = value
                    continue
                at += len(value)
                if at > size:
                    part.unlink()
                    raise ValueError("The file is larger than the one we expected. It was deleted.")
                while value:
                    value = value[out.write(value):]
        finally:
            over.set()


class Safe(urllib.request.HTTPRedirectHandler):
    """A redirect goes to HTTPS only."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # pylint: disable=too-many-arguments,too-many-positional-arguments
        if not newurl.lower().startswith("https://"):
            raise ValueError(f"{req.host} sends this download to an address that is not safe. Nothing more was downloaded.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


# Ask for the file from byte `start`, and give ("from", number), ("bytes", chunk)…, ("end", None), or ("error", what to raise).
def request(url: str, start: int, size: int, came: queue.Queue, over: threading.Event) -> None:
    def give(kind: str, value: object = None) -> bool:
        while not over.is_set():
            try:
                came.put((kind, value), timeout=0.25)
                return True
            except queue.Full:
                pass
        return False

    host = url.split("/")[2]
    headers = {"User-Agent": "Director", **({"Range": f"bytes={start}-"} if start else {})}
    try:
        with urllib.request.build_opener(Safe(), net.HTTPS()).open(urllib.request.Request(url, headers=headers), timeout=30) as answer:
            begin = start if answer.status == 206 else 0
            length = answer.headers.get("Content-Length") or ""
            if (answer.status not in (200, 206) or length.isdigit() and begin + int(length) != size
                    or answer.status == 206 and not (answer.headers.get("Content-Range") or "").startswith(f"bytes {start}-")):
                raise ValueError(f"{host} did not send the file we expected. What you have is kept.")
            going = give("from", begin)
            while going and (chunk := answer.read1(CHUNK)):
                going = give("bytes", memoryview(chunk))
        give("end")
    except urllib.error.HTTPError as exc:
        exc.close()
        busy = exc.code in (408, 429) or exc.code >= 500
        give("error", Cut() if busy else ValueError(f"{host} refused the download (HTTP {exc.code}). What you have is kept."))
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, (str, ssl.SSLCertVerificationError)):  # no use to try again
            why = getattr(exc.reason, "verify_message", None) or exc.reason
            give("error", ValueError(f"The connection to {host} is not safe: {why}. A company network may block this address."))
        else:
            give("error", Cut())
    except (OSError, http.client.HTTPException):
        give("error", Cut())
    except ValueError as exc:
        give("error", exc)


# Read the whole file again: a part of it may come from another day.
def check(part: Path, sha256: str, tell: Callable[[], None]) -> None:
    found = hashlib.sha256()
    with open(part, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as opened:
        while chunk := opened.read(1 << 20):
            found.update(chunk)
            tell()
    if found.hexdigest() != sha256:
        part.unlink()
        raise ValueError("The file is not the one we expected. It was deleted.")


# ---------------------------------------------------------------- removal


def remove(data: Path, keep: list[dict], only: dict | None = None) -> int:
    """Delete all but `keep`, or just `only` unless kept. Returns the bytes that came back."""
    folder, freed = local.home(data) / "models", 0
    if folder.is_symlink() or not folder.is_dir():
        return 0
    names = {local.model_folder(data, m).name for m in keep if m["source"] == "list"}
    target = local.model_folder(data, only) if only else None
    for path in sorted(folder.iterdir()):
        if path.name in names or (target and path != target):
            continue
        if path.is_symlink() or not path.is_dir():
            freed += there(path)
            path.unlink()
            continue
        freed += sum(there(Path(base) / name) for base, _, files in os.walk(path) for name in files)
        shutil.rmtree(path)
    return freed
