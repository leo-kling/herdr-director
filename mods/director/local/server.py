"""Start, watch and stop llama-server. The rules: CONTRACT.md, "Local models", "The server".

Three processes: ensure() runs in a command, starts a watcher that outlives it, and the watcher starts llama-server."""
from __future__ import annotations

import http.client
import json
import os
import re
import signal
import socket
import subprocess
import time
from pathlib import Path

import local

LOCK, NOTE, USERS = "server.lock", "server.json", "users.json"
PORTS = 3  # ports to try when another program takes ours
LOAD = 600  # seconds to load the largest model from a slow disk
GRACE = 5  # seconds between asking a process to end and ending it


# ---------------------------------------------------------------- processes


def end(process: dict | None, grace: float = GRACE) -> None:
    """End a process that we recorded, and wait. Its number alone is never enough: another program can have it now."""
    for number, seconds in ((signal.SIGTERM, grace), (signal.SIGKILL, GRACE)):
        if not local.alive(process):
            return
        try:
            os.kill(process["pid"], number)
        except ProcessLookupError:
            return
        limit = time.monotonic() + seconds
        while local.alive(process) and time.monotonic() < limit:
            time.sleep(0.1)


def record(pid: int) -> dict:
    return {"pid": pid, "started": local.started(pid, legacy=True), "mark": local.started(pid)}


def said(data: Path) -> str:
    """The last line of the log that says something is wrong, for the user. The rest of what llama-server writes says nothing."""
    try:
        with open(local.home(data) / "server.log", "rb") as log:
            start = max(0, log.seek(0, os.SEEK_END) - 20_000)
            log.seek(start)
            lines = log.read().decode("utf-8", errors="replace").splitlines()[1 if start else 0:]  # the first one may be cut
    except OSError:
        return ""
    wrong = [line for line in lines if line.strip() and re.match(r"[\d.]+ E |(?![\d.]+ [A-Z] )", line)]
    # "0.09.276.334 E srv  load_model: failed to load" is the time, the level, the part and the function, then the text.
    text = re.sub(r"^[\d.]+ [A-Z] (?:\S+\s+\w+: )?", "", (wrong or [""])[-1])
    return "".join(c for c in text if c.isprintable())[:200].strip()


def problem(data: Path, what: str) -> str:
    return " ".join(filter(None, [what, said(data)]))


# ---------------------------------------------------------------- what runs


def ask(port: int, path: str, key: str | None = None) -> dict | None:
    """A question that leaves a sleeping model asleep. None when there is no good answer."""
    link = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        link.request("GET", path, headers={"Authorization": f"Bearer {key}"} if key else {})
        answer = link.getresponse()
        found = json.loads(answer.read(1_000_000))
        return found if answer.status == 200 and isinstance(found, dict) else None
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        link.close()


def status(data: Path) -> dict:
    """{state, memory, url, problem}. `state` is `stopped`, `starting`, `ready`, `asleep` or `failed`, `memory` the bytes it holds now.
    It never wakes the model."""
    note = local.read_note(data, NOTE) or {}
    out = {"state": "failed" if note.get("problem") else "stopped", "memory": 0, "url": None, "problem": note.get("problem")}
    process = note.get("server")
    if local.alive(process):
        out.update(state="starting", problem=None, memory=memory(process["pid"]))
        if note.get("ready"):
            now = ask(note["port"], "/props", local.key(data)) or {}
            out.update(state="asleep" if now.get("is_sleeping") else "ready", url=url(note))
    elif local.alive(note.get("watcher")):
        out.update(state="starting", problem=None)
    return out


def memory(pid: int) -> int:
    try:
        done = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True, timeout=5, check=False)
        return int(done.stdout) * 1024
    except (OSError, ValueError, subprocess.SubprocessError):  # it just ended
        return 0


def url(note: dict) -> str:
    return f"http://127.0.0.1:{note['port']}/v1"


def users(data: Path) -> list[str]:
    """The names given to ensure() whose process still runs."""
    return [u["name"] for u in (local.read_note(data, USERS) or {}).get("users", []) if local.alive(u)]


# ---------------------------------------------------------------- start and stop


def ensure(data: Path, watcher: list[str], user: dict | None = None, wait: float = 180) -> dict:
    """The connection {url, model, context, key_file} of a server that answers, started if needed with the command `watcher`.
    `user` is {name, pid}: a process that uses it until it ends. ValueError with one sentence when it does not get ready."""
    limit = time.monotonic() + wait
    saved = local.read(data)
    model = str(local.weights(data, saved["model"]))
    if not os.path.isfile(model):
        raise ValueError(f"The file of the model is missing: {model}. Set up the local model again.")
    with local.alone(data, LOCK, wait) as lock:
        if lock is None:
            raise ValueError("The local model is still starting or stopping. Try again in a moment.")
        if local.read(data)["model"] != saved["model"]:
            raise local.Refused("The local model changed. Try again.")
        joined(data, user)
        note = local.read_note(data, NOTE) or {}
        # Without its watcher a server never stops by itself: replace it, unless somebody else works with it.
        others = [name for name in users(data) if not user or name != user["name"]]
        good = local.alive(note.get("watcher")) or (bool(others) and local.alive(note.get("server")))
        if not good or note.get("model") != model or note.get("context") != saved["context"]:
            finish(data)
            started(data, watcher, note.get("port"), model, saved["context"])
    while time.monotonic() < limit:
        note = local.read_note(data, NOTE) or {}
        if note.get("ready") and local.alive(note.get("server")):
            return {"url": url(note), "model": "local", "context": note["context"], "key_file": str(local.home(data) / "key")}
        if note.get("problem"):
            raise ValueError(note["problem"])
        if not local.alive(note.get("watcher")):
            with local.alone(data, LOCK, 15):  # what ended it may still be writing why
                note = local.read_note(data, NOTE) or {}
            if note.get("problem"):
                continue
            if note.get("watcher"):  # it ended without a word
                raise ValueError(problem(data, "The local model did not start."))
            raise ValueError("The local model was stopped.")
        time.sleep(0.2)
    raise ValueError(f"The local model was not ready after {wait:.0f} seconds. It goes on starting: try again in a moment.")


def joined(data: Path, user: dict | None) -> None:
    """Remember who uses it, without those that ended. Written each time: the watcher counts its minutes from there."""
    there = [u for u in (local.read_note(data, USERS) or {}).get("users", []) if local.alive(u)]
    if user:
        new = {"name": user["name"], **record(user["pid"])}
        if new["started"] is None or new["mark"] is None:
            raise local.Invalid(f"There is no process {user['pid']}.")
        there = [u for u in there if u["pid"] != user["pid"]] + [new]
    local.write_note(data, USERS, {"users": there})


def started(data: Path, watcher: list[str], port: int | None, model: str, context: int) -> None:
    """Start the watcher, with the lock held: it waits for its own record before it does anything. It outlives us. If it ends
    first, Python collects it the next time it starts a process, such as the `ps` of local.started()."""
    local.key(data)
    with open(local.home(data) / "server.log", "wb", opener=private) as log:
        process = subprocess.Popen(watcher, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True, cwd="/")  # pylint: disable=consider-using-with
    local.write_note(data, NOTE, {"watcher": record(process.pid), "server": None, "port": port, "model": model, "context": context, "ready": False, "problem": None})


def private(path: str, flags: int) -> int:
    return os.open(path, flags | os.O_NOFOLLOW, 0o600)


def finish(data: Path) -> None:
    """End what runs, with the lock held. The port stays, to take it again."""
    end((local.read_note(data, NOTE) or {}).get("watcher"), 2 * GRACE + 2)  # it ends its server first
    note = local.read_note(data, NOTE)  # again: it may have just started one
    if note:
        end(note.get("server"))
        local.write_note(data, NOTE, {**note, "watcher": None, "server": None, "ready": False, "problem": None})


def stop(data: Path) -> None:
    """End the server and its watcher, and return when both have ended. Nothing to do is not an error."""
    if not (local.home(data) / NOTE).exists():
        return
    with local.alone(data, LOCK, 30) as lock:
        if lock is None:
            raise ValueError("The local model is still starting or stopping. Try again in a moment.")
        finish(data)


# ---------------------------------------------------------------- the watcher


def watch(data: Path, program: Path) -> None:
    """What `watcher` runs: start `program`, wait, stop it when nobody uses it, record why it ended. Returns when it has ended."""
    with local.alone(data, LOCK, 30) as lock:
        note = local.read_note(data, NOTE) or {}
        if lock is None or (note.get("watcher") or {}).get("pid") != os.getpid():
            raise ValueError("Only `director-local ensure` starts this.")
    child = None
    try:
        child = launched(data, program, note)
        why = None if child is None else live(data, child)
    finally:  # also when we are told to end
        if child is not None:
            close(child)
    if child is not None and why is not None:
        local.write_note(data, NOTE, {**note, "watcher": None, "server": None, "ready": False, "problem": problem(data, why)})


def launched(data: Path, program: Path, note: dict) -> subprocess.Popen | None:
    """A server that answers, or None with the reason in `note`'s file."""
    for _ in range(PORTS):
        if not note["port"] or taken(note["port"]):
            note["port"] = free_port()
        child = None
        try:
            child = start(data, program, note)
            note.update(server=record(child.pid))
            local.write_note(data, NOTE, note)
            limit = time.monotonic() + LOAD
            while child.poll() is None and time.monotonic() < limit:
                if ask(note["port"], "/health") and child.poll() is None:
                    note["ready"] = True
                    local.write_note(data, NOTE, note)
                    return child
                time.sleep(0.2)
        except BaseException:  # also when we are told to end
            if child is not None:
                close(child)
            raise
        close(child)
        if "bind" not in said(data) and not taken(note["port"]):
            break
        note["port"] = None
    local.write_note(data, NOTE, {**note, "watcher": None, "server": None, "problem": problem(data, "The local model did not start.")})
    return None


def start(data: Path, program: Path, note: dict) -> subprocess.Popen:
    argv = [str(program), "-m", note["model"], "--host", "127.0.0.1", "--port", str(note["port"]), "--alias", "local", "-c", str(note["context"]),
            "-np", "1", "-ctk", "q8_0", "-ctv", "q8_0", "--reasoning", "off", "--cache-ram", "512", "--ctx-checkpoints", "8",
            "--cors-origins", "localhost", "--no-ui", "--offline", "--sleep-idle-seconds", str(local.SLEEP)]
    env = {k: v for k, v in os.environ.items() if not k.startswith(("LLAMA_", "HF_", "GGML_"))}
    with open(local.home(data) / "server.log", "wb", opener=private) as log:
        return subprocess.Popen(argv, env={**env, "LLAMA_API_KEY": local.key(data)}, stdin=subprocess.DEVNULL, stdout=log, stderr=log, cwd="/")


def live(data: Path, child: subprocess.Popen) -> str | None:
    """Wait for its end: why it ended by itself, or None once nobody has used it for a while."""
    seen, since = None, time.monotonic()
    while True:
        try:
            child.wait(min(5, local.STOP / 5))
            return "The local model stopped."
        except subprocess.TimeoutExpired:
            pass
        mark = (local.home(data) / USERS).stat().st_mtime_ns  # ensure() writes it each time
        if mark != seen or users(data):
            seen, since = mark, time.monotonic()
        elif time.monotonic() - since > local.STOP:
            with local.alone(data, LOCK) as lock:  # an ensure() that has it will write the file
                if lock is not None and (local.home(data) / USERS).stat().st_mtime_ns == seen:
                    close(child)
                    local.write_note(data, NOTE, {**(local.read_note(data, NOTE) or {}), "watcher": None, "server": None, "ready": False})
                    return None


def close(child: subprocess.Popen) -> None:
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(GRACE)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def taken(port: int) -> bool:
    """Whether another program has it, also one that listens on every address."""
    with socket.socket() as probe:
        probe.settimeout(1)
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return True
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return True
    return False


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]
