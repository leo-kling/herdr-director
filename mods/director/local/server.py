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
import threading
import time
from contextlib import suppress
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


# llama.cpp b13710 sends device selection and actual layer counts at verbosity 4.
# Keep only these facts. In particular, never persist trace text, GGUF metadata or
# the device description. The fit probes themselves are silent at this level.
DEVICE = re.compile(r"llama_prepare_model_devices: using device (Vulkan\d{1,2}|MTL\d{1,2}) \((.+)\) \(.*\) - (\d{1,9}) MiB free")
LAYERS = re.compile(r"load_tensors: offloaded (\d{1,5})/(\d{1,5}) layers to GPU")
HOST = re.compile(r"common_params_fit_impl: projected to use \d+ MiB of host memory vs\. \d+ MiB of total host memory")
CPU = re.compile(r"load_tensors:\s+CPU(?:_Mapped)? model buffer size =\s+\d+\.\d+ MiB")
SHORT = re.compile(r"common_params_fit_impl: cannot meet free memory target of \d+ MiB, need to reduce device memory by \d+ MiB")


def placement(lines) -> dict:
    """Evidence from one load only. Even a CPU buffer can accompany full offload."""
    devices, counts = {}, []
    host = cpu = short = unsupported = False
    for line in lines:
        if line.startswith("llama_prepare_model_devices: using device "):
            card = DEVICE.fullmatch(line)
            if not card or re.search("llvmpipe|lavapipe|swiftshader|software|cpu", card[2], re.I):
                unsupported = True
            else:
                devices[card[1]] = int(card[3]) << 20
        elif line.startswith("load_tensors: offloaded "):
            layers = LAYERS.fullmatch(line)
            if not layers or counts:
                return {"kind": "unknown"}
            counts = [int(layers[1]), int(layers[2])]
        elif HOST.fullmatch(line):
            host = True  # common/fit.cpp prints this only with zero devices
        elif CPU.fullmatch(line):
            cpu = True
        elif SHORT.fullmatch(line):
            short = True
    if unsupported or host and devices:
        return {"kind": "unknown"}
    if not counts:
        return {"kind": "cpu" if host and cpu else "unknown"}
    used, total = counts
    if not total or used > total or used and not devices:
        return {"kind": "unknown"}
    result = {"kind": "gpu" if used == total else "partial" if used else "cpu", "layers": used, "total": total}
    if devices:
        result["devices"] = [{"device": name, "backend": "Metal" if name.startswith("MTL") else "Vulkan", "free": free}
                             for name, free in devices.items()]
        result["short"] = short
    return result


def diagnostics(data: Path, child: subprocess.Popen, log) -> None:
    """Drain trace output throughout sleep and wake. Only a small, fixed vocabulary reaches disk."""
    facts = []
    with child.stdout, log:
        cut = False
        while raw := child.stdout.readline(4096):
            skip, cut = cut, not raw.endswith(b"\n")
            if skip or cut:
                continue
            try:
                entry = json.loads(raw)
            except (ValueError, RecursionError):
                continue
            if not isinstance(entry, dict) or entry.get("type") != "log" or not isinstance(entry.get("msg"), str):
                continue
            line = entry["msg"].rstrip()
            if entry.get("level") == "error":
                message = line.lower()
                for word, reason in (("bind", "Could not bind the server port."), ("out of memory", "There was not enough memory."),
                                     ("failed to load", "The model could not be loaded."), ("graphics card", "The graphics card stopped responding.")):
                    if word in message:
                        with suppress(OSError):
                            log.write((reason + "\n").encode())
                        break
                continue
            if entry.get("level") != "info":
                continue
            if re.match(r"srv\s+(load_model: loading model |handle_sleep: server is )", line):
                facts = []
            elif line.startswith(("llama_prepare_model_devices: using device ", "load_tensors: offloaded ")) or any(
                    pattern.fullmatch(line) for pattern in (HOST, CPU, SHORT)):
                if len(facts) <= 24:
                    facts.append(line)
            else:
                continue
            try:
                result = placement(facts) if len(facts) <= 24 else {"kind": "unknown"}
                local.write_note(data, "placement.json", {"pid": child.pid, **result})
            except OSError:
                pass  # never block the server if saving a diagnostic fails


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
    """{state, memory, url, problem, placement?}. `state` is `stopped`, `starting`, `ready`, `asleep` or `failed`, `memory` the bytes it holds now.
    It never wakes the model."""
    note = local.read_note(data, NOTE) or {}
    out = {"state": "failed" if note.get("problem") else "stopped", "memory": 0, "url": None, "problem": note.get("problem")}
    process = note.get("server")
    if local.alive(process):
        out.update(state="starting", problem=None, memory=memory(process["pid"]))
        if note.get("ready"):
            now = ask(note["port"], "/props", local.key(data)) or {}
            out.update(state="asleep" if now.get("is_sleeping") else "ready", url=url(note))
            if now.get("is_sleeping") is False:
                found = local.read_note(data, "placement.json") or {}
                if found.pop("pid", None) == process["pid"]:
                    out["placement"] = found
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
        process = subprocess.Popen(watcher, env=local.shared_env(), stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                   start_new_session=True, cwd="/")  # pylint: disable=consider-using-with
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
            "--cors-origins", "localhost", "--no-ui", "--offline", "--verbosity", "4", "--log-jsonl", "--sleep-idle-seconds", str(local.SLEEP)]
    env = {k: v for k, v in local.shared_env().items() if not k.startswith(("LLAMA_", "HF_", "GGML_"))}
    (local.home(data) / "placement.json").unlink(missing_ok=True)
    log = open(local.home(data) / "server.log", "wb", buffering=0, opener=private)
    try:
        child = subprocess.Popen(argv, env={**env, "LLAMA_API_KEY": local.key(data)}, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd="/")
    except BaseException:
        log.close()
        raise
    child.reader = threading.Thread(target=diagnostics, args=(data, child, log), daemon=True)
    child.reader.start()
    return child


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
    child.reader.join(timeout=1)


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
