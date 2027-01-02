"""Shows a Discord bot as online while Director is open (see CONTRACT.md, "The dot of a Discord bot").

Discord shows a bot as online only while it keeps a connection to its Gateway. One small process per bot holds it. It asks for no intent, so it
receives no message: `director-a2a poll` alone reads them. It ends by itself when Director stops renewing its lease.

keep() runs in `director-watch live` and starts it. status() is for a page. main() is the process. What comes from the network is data.
"""
from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import os
import random
import re
import runpy
import signal
import socket
import stat
import struct
import subprocess
import sys
import time
from contextlib import contextmanager, suppress
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

HERE = Path(__file__).resolve()
LEASE, LOOK = 60, 5  # seconds a lease lasts without Director, and between two looks at it
HOLD, UPDATE_GAP = 20, 15  # seconds a new level must hold, minimum between two Gateway presence updates
ANSWER = 20  # seconds to connect, then to be accepted
LONGEST, STEADY = 300, 120  # seconds between two tries at most, and online for this long the count of failures starts again
STARTS, LEFT, GAP, DAY = 200, 100, 5.5, 86400  # new sessions a day, those left to the bot's other programs, seconds between two. Discord allows 1000 a day
BEAT, SPACE = (1, 300), 1  # seconds between two heartbeats that Director accepts, and before one that Discord asks for at once
MOST = 1 << 20  # bytes of one message
ROUTINE, AGAIN = 600, 30  # seconds before director-watch looks at everything again, and at a process it has just started
BOT, TOKEN, SESSION = r"\d{5,20}", r"[\w.-]{8,200}", r"[\w-]{1,200}"
ENDS = {4004: ("token", "Discord refused the token."), 4013: ("intents", "Discord refused what Director asks for (4013)."),
        4014: ("intents", "Discord refused what Director asks for (4014)."), 4010: ("refused", "Discord refused the connection (4010)."),
        4011: ("refused", "This bot is in too many servers for Director (4011)."), 4012: ("refused", "Discord no longer accepts this version of Director (4012).")}
AFRESH = (4003, 4007, 4009)  # the session cannot go on: start another one


class Cut(Exception):
    """This connection is over, and another one may follow. Its text never holds what the network said."""

    def __init__(self, text: str, code: int | None = None, wait: float = 0):
        super().__init__(text)
        self.code, self.wait = code, wait


class End(Exception):
    """The process stops. until: no other one starts with this token before."""

    def __init__(self, why: str, text: str, until: float = 0):
        super().__init__(text)
        self.why, self.until = why, until


# ---------------------------------------------------------------- the private files, in <data>/a2a/live


def home(data: Path) -> Path:
    return data / "a2a" / "live"


@contextmanager
def directory(data: Path, create: bool = False):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    parent = os.open(home(data).parent, flags)
    try:
        if create:
            with suppress(FileExistsError):
                os.mkdir("live", 0o700, dir_fd=parent)
        folder = os.open("live", flags, dir_fd=parent)
    finally:
        os.close(parent)
    try:
        yield folder
    finally:
        os.close(folder)


def regular(data: Path, name: str, flags: int = os.O_RDONLY) -> int:
    with directory(data) as folder:
        fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=folder)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        os.close(fd)
        raise OSError("Expected a regular file without links")
    return fd


def read(data: Path, bot: str) -> dict:
    """What the process of this bot wrote last, or {}."""
    if not re.fullmatch(BOT, bot):
        return {}
    try:
        with os.fdopen(regular(data, f"{bot}.json"), "rb") as file:
            found = json.loads(file.read(1 << 16))
    except (OSError, ValueError, RecursionError):
        return {}
    good = (isinstance(found, dict) and found.get("version") == 1 and found.get("state") in ("connecting", "online", "stopped")
            and all(type(found.get(k)) in (int, float) for k in ("since", "until", "fails", "next_at"))
            and all(isinstance(found.get(k), str) for k in ("why", "text", "salt", "mark"))
            and isinstance(found.get("starts"), list) and all(type(at) is int for at in found["starts"]))
    return found if good else {}


def write(data: Path, name: str, text: str) -> None:
    """Replace the whole file. Each one has a single writer, so a file left by a crash is taken again."""
    with directory(data) as folder:
        with suppress(FileNotFoundError):
            os.unlink(f".{name}.tmp", dir_fd=folder)
        fd = os.open(f".{name}.tmp", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=folder)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(text)
        os.replace(f".{name}.tmp", name, src_dir_fd=folder, dst_dir_fd=folder)


def running(data: Path, bot: str) -> bool:
    """Whether a process holds this bot. The system frees the lock however it ended."""
    try:
        fd = regular(data, f"{bot}.lock")
    except FileNotFoundError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
        return False
    except BlockingIOError:
        return True
    finally:
        os.close(fd)


def mark(salt: str, token: str) -> str:
    """Tells two tokens apart, without saying anything about them."""
    return hashlib.sha256(f"{salt}:{token}".encode()).hexdigest()[:16]


def status(data: Path, bot: str) -> dict | None:
    """{state, why, text, since} for a page: `connecting`, `online` or `stopped`. None: it never ran."""
    found = read(data, bot)
    if not found:
        return None
    if found["state"] != "stopped" and found["until"] < time.time():
        return {"state": "stopped", "why": "ended", "text": "It stopped unexpectedly.", "since": int(found["until"])}
    return {"state": found["state"], "why": found["why"] or None, "text": found["text"], "since": int(found["since"])}


# ---------------------------------------------------------------- `director-watch live`


def keep(api: SimpleNamespace, store, enabled: bool = True) -> dict:
    """Hold a lease on each bot of this project that must be online, start its process, and give back the others.

    `api` is director-a2a: it alone knows the connections and reads the tokens. <key>.live.json tells director-watch when to come back."""
    now, name = time.time(), f"{store.name}.live.json"
    if store.load() is None:
        return {"bots": {}}
    old = store.load(".live") or {}
    known = old["bots"] if old.get("root") == store.root and isinstance(old.get("bots"), dict) else {}
    # Before anything is read: what changes from here on brings another look.
    box = {"version": 1, "root": store.root, "stamps": stamps(store.data, store.root, store.name), "revision": None, "bots": {}, "at": now + AGAIN}
    out, trouble = {}, []
    try:
        saved = store.read()
        box["revision"] = saved["revision"]
        wanted: dict[str, list] = {}
        for conn in saved["connections"] if enabled else ():
            bot = str((conn.get("bot") or {}).get("id") or "")  # known once the token was accepted, so none is tried here first
            if conn["provider"] == "discord" and conn["enabled"] and conn.get("proved", "") is not None and not conn.get("stopped") and re.fullmatch(BOT, bot):
                wanted.setdefault(bot, []).append(conn)
        with directory(store.data, create=True) as folder:
            for lease in os.listdir(folder):
                if lease.endswith(f".{store.name}.lease") and lease.partition(".")[0] not in wanted:
                    os.unlink(lease, dir_fd=folder)
        for bot, conns in wanted.items():
            try:
                token = next(filter(None, map(store.token, conns)), "")
            except (OSError, ValueError) as exc:
                token, _ = "", trouble.append(api.clean(exc))
            lease = f"{bot}.{store.name}.lease"
            if not token:
                with directory(store.data) as folder, suppress(FileNotFoundError):
                    os.unlink(lease, dir_fd=folder)
                continue
            with os.fdopen(regular(store.data, lease, os.O_WRONLY | os.O_CREAT), "wb") as file:
                os.utime(file.fileno())
            before = known.get(bot) if isinstance(known.get(bot), dict) else {}
            box["bots"][bot] = {"mark": api.mark_of(conns[0], token), "again": now + AGAIN}
            box["bots"][bot]["again"] = held(store.data, bot, token, now, new=before.get("mark", box["bots"][bot]["mark"]) != box["bots"][bot]["mark"],
                                             asked=old.get("revision") != saved["revision"])
            out[bot] = "running" if running(store.data, bot) else "waiting"
        box["at"] = now + (AGAIN if trouble else ROUTINE)
    finally:
        private = store.folder(create=True)
        try:
            private.write(name, json.dumps(box))
        finally:
            private.close()
    return {"bots": out, **({"trouble": trouble} if trouble else {})}


def recent(starts: list[int], now: float) -> list[int]:
    """A clock that went back cannot give the bot more starts."""
    return [min(at, int(now)) for at in starts if now - DAY < at]


def held(data: Path, bot: str, token: str, now: float, *, new: bool, asked: bool) -> float:
    """Start the process of this bot unless it runs or must wait. Returns when to look again if it does not run.

    new: this project's token changed. asked: the user changed a connection, so what Discord refused may be tried once more."""
    found = read(data, bot)
    same = bool(found) and found["mark"] == mark(found["salt"], token)
    if running(data, bot):
        # Another project may still have the token from before: it must not replace a connection that works.
        if same or not found or (found["state"] == "online" and not new):
            return now + AGAIN
        write(data, f"{bot}.stop", found["mark"])
        limit = time.monotonic() + LOOK + 5
        while running(data, bot) and time.monotonic() < limit:
            time.sleep(0.1)
        if running(data, bot):
            return now
    if found and found["state"] == "stopped" and now < found["next_at"] and (found["why"] == "limit" or (same and not asked)):
        if found["next_at"] > now + DAY:  # bound the wait once, also for the next window
            lock = alone(data, bot)
            if lock is None:
                return now + AGAIN
            try:
                if read(data, bot) != found:
                    return now + AGAIN
                found.update(next_at=int(now) + DAY, starts=recent(found["starts"], now))
                write(data, f"{bot}.json", json.dumps(found))
            finally:
                os.close(lock)
        return found["next_at"]
    start(data, bot, token)
    return now + AGAIN


def start(data: Path, bot: str, token: str) -> None:
    """The process outlives this command. The token goes through a pipe: arguments and variables can be read by others."""
    keys = ("HOME", "XDG_CACHE_HOME", "SSL_CERT_FILE", "SSL_CERT_DIR", "DIRECTOR_A2A_DISCORD_URL")
    env = {key: os.environ[key] for key in keys if key in os.environ}
    env["DIRECTOR_SHARED"] = "1"
    if env.get("DIRECTOR_A2A_DISCORD_URL") and "LIVE_CLOCK" in os.environ:
        env["LIVE_CLOCK"] = os.environ["LIVE_CLOCK"]
    process = subprocess.Popen([*command(), "--data", str(data), "--bot", bot], stdin=subprocess.PIPE,  # pylint: disable=consider-using-with
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, cwd="/", env=env)
    with suppress(BrokenPipeError), process.stdin as pipe:
        pipe.write(token.encode())


def command() -> list[str]:
    return [sys.executable, str(HERE.parents[1] / "cached.py"), str(HERE)]


def stamps(data: Path, root: str, name: str) -> list:
    """What moves when a connection or a token of .env changes. director-watch compares them: only stat, nothing is read."""
    found = []
    for path in (data / "a2a" / f"{name}.json", Path(root) / ".env"):
        try:
            info = os.lstat(path)
            found.append([info.st_ino, info.st_size, info.st_mtime_ns])
        except OSError:
            found.append(None)
    return found


# ---------------------------------------------------------------- a small websocket client (RFC 6455)


def load(name: str):
    """Another part of Director from its kept compiled code."""
    return runpy.run_path(str(HERE.parents[1] / "cached.py"))["load"](str(HERE.parents[1] / name))


def why(exc: BaseException) -> str:
    """A network error in our own words."""
    if isinstance(exc, socket.gaierror):
        return "this name cannot be found"
    if isinstance(exc, ConnectionRefusedError):
        return "nothing answers there"
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return "no answer in time"
    return "its certificate could not be verified" if type(exc).__name__ == "SSLCertVerificationError" else "the connection was cut"


def place(url: object, local: bool) -> tuple[str, int]:
    """The token goes to this address: only Discord's own, or this machine in a test."""
    shape = r"ws://(127\.0\.0\.1|localhost):(\d{1,5})/?" if local else r"wss://((?:[a-z0-9-]{1,63}\.){0,4}discord\.gg)(?::(443))?/?"
    found = re.fullmatch(shape, url) if isinstance(url, str) else None
    if not found:
        raise Cut("the answer cannot be read")
    return found[1], int(found[2] or 443)


class Wire:
    """One websocket. Everything that arrives is bounded and checked. tls is a context that verifies, or None on this machine."""

    def __init__(self, host: str, port: int, tls, agent: str):
        self.buffer, self.parts, self.sock = bytearray(), None, None
        try:
            self.sock = socket.create_connection((host, port), timeout=ANSWER)
            if tls:
                self.sock = tls.wrap_socket(self.sock, server_hostname=host)
            self.shake(host if tls else f"{host}:{port}", agent)
        except OSError as exc:
            self.drop()
            raise Cut(why(exc)) from None
        except BaseException:
            self.drop()
            raise

    def shake(self, host: str, agent: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall("\r\n".join(["GET /?v=10&encoding=json HTTP/1.1", f"Host: {host}", "Upgrade: websocket", "Connection: Upgrade",
                                       f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13", f"User-Agent: {agent}", "", ""]).encode())
        until = time.monotonic() + ANSWER
        while b"\r\n\r\n" not in self.buffer:
            if len(self.buffer) > 1 << 14 or time.monotonic() > until:
                raise Cut("the answer cannot be read")
            self.fill(until - time.monotonic())
        head, _, rest = bytes(self.buffer).partition(b"\r\n\r\n")
        self.buffer = bytearray(rest)
        first, *lines = head.decode("latin-1").split("\r\n")
        said = re.fullmatch(r"HTTP/1\.1 (\d{3})(?: .*)?", first)
        fields = {name.strip().lower(): value.strip() for name, _, value in (line.partition(":") for line in lines)}
        if not said or said[1] != "101":
            raise Cut(f"HTTP {said[1]}" if said else "the answer cannot be read")
        proof = base64.b64encode(hashlib.sha1(f"{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11".encode()).digest()).decode()  # the RFC asks for SHA-1
        if (fields.get("upgrade", "").lower() != "websocket" or "upgrade" not in fields.get("connection", "").lower()
                or fields.get("sec-websocket-accept") != proof or "sec-websocket-extensions" in fields):
            raise Cut("the answer cannot be read")

    def fill(self, seconds: float) -> None:
        """Wait this long at most for more bytes."""
        try:
            self.sock.settimeout(max(seconds, 0.001))
            got = self.sock.recv(1 << 16)
        except socket.timeout:
            return
        except OSError as exc:
            raise Cut(why(exc)) from None
        if not got:
            raise Cut("the connection was cut")
        self.buffer += got

    def receive(self, seconds: float) -> str | None:
        """The next whole message, or None when none came in this time."""
        until = time.monotonic() + seconds
        while True:
            frame = self.frame()
            text = self.take(*frame) if frame else None
            if text is not None:
                return text
            left = until - time.monotonic()
            if left <= 0:
                return None
            if not frame:
                self.fill(left)

    def frame(self) -> tuple[bool, int, bytes] | None:
        data = self.buffer
        if len(data) < 2:
            return None
        last, kind, size, at = data[0] >> 7 == 1, data[0] & 15, data[1] & 127, 2
        if data[0] & 0x70 or data[1] & 0x80 or kind not in (0, 1, 8, 9, 10) or (kind > 7 and (not last or size > 125)):
            raise Cut("the answer cannot be read")
        if size > 125:
            at = 4 if size == 126 else 10
            if len(data) < at:
                return None
            size = int.from_bytes(data[2:at], "big")
        if size + len(self.parts or b"") > MOST:
            raise Cut("a message is too large")
        if len(data) < at + size:
            return None
        body = bytes(data[at:at + size])
        del data[:at + size]
        return last, kind, body

    def take(self, last: bool, kind: int, body: bytes) -> str | None:
        if kind == 8:
            raise Cut("Discord ended the connection", int.from_bytes(body[:2], "big") if len(body) > 1 else None)
        if kind == 9:
            self.send(body, 10)
        if kind > 8:
            return None
        if (kind == 0) != (self.parts is not None):
            raise Cut("the answer cannot be read")
        self.parts = (self.parts or bytearray()) + body
        if not last:
            return None
        whole, self.parts = self.parts, None
        try:
            return whole.decode("utf-8")
        except UnicodeDecodeError:
            raise Cut("the answer cannot be read") from None

    def send(self, body: bytes, kind: int = 1) -> None:
        size, key = len(body), os.urandom(4)
        head = bytes([0x80 | kind, 0x80 | size]) if size < 126 else bytes([0x80 | kind, 0x80 | 126]) + struct.pack(">H", size)
        mask = (key * (size // 4 + 1))[:size]
        try:
            self.sock.settimeout(10)
            self.sock.sendall(head + key + (int.from_bytes(body, "big") ^ int.from_bytes(mask, "big")).to_bytes(size, "big"))
        except OSError as exc:
            raise Cut(why(exc)) from None

    def close(self, code: int) -> None:
        """1000 ends the session: the bot is offline at once, if Discord reads it before the connection is gone. Any other code keeps it."""
        with suppress(Cut, OSError):
            self.send(struct.pack(">H", code), 8)
            until = time.monotonic() + 2
            while code == 1000 and time.monotonic() < until:
                self.buffer.clear()
                self.fill(until - time.monotonic())
        self.drop()

    def drop(self) -> None:
        if self.sock:
            with suppress(OSError):
                self.sock.close()


# ---------------------------------------------------------------- the process of one bot


def presence(level: str) -> dict:
    """Discord Gateway, Update Presence and Activity Types. Only these fixed words can leave."""
    status, text = {"free": ("online", ""), "busy": ("idle", "Busy, answers take longer"),
                    "very_busy": ("dnd", "Very busy, answers take a while")}[level]
    activities = [{"name": "Custom Status", "type": 4, "state": text}] if text else []
    return {"since": int(time.time() * 1000) if status == "idle" else None, "activities": activities, "status": status, "afk": False}


class Live:
    def __init__(self, data: Path, bot: str, token: str, base: str = "", api=None):
        self.data, self.bot, self.token, self.base, self.api = data, bot, token, base, api or load("a2a/discord.py")
        self.local, self.tls = bool(base), None
        self.session = self.url = self.seq = None  # what Discord needs to go on with a session
        old, now = read(data, bot), time.time()
        self.starts = recent(old.get("starts", []), now)
        crashed = bool(old) and old["state"] != "stopped"
        self.fails = min(max(old["fails"], 0), 20) + 1 if crashed else 0  # each crash waits longer than the one before
        self.first = min(LONGEST, 2 ** self.fails) if crashed else 0
        self.salt = os.urandom(8).hex()
        self.state, self.said, self.since = "connecting", ("", ""), now
        self.measure = load("a2a/load.py")
        self.level = self.shown = "free"
        self.changed = self.updated = float("-inf")
        self.leases: dict[str, tuple[int, float]] = {}
        self.up = self.last = None  # when this connection was accepted, when the last session was asked for
        self.next_look = 0.0
        self.code = self.version()

    @staticmethod
    def version() -> tuple | None:
        try:
            info = os.stat(HERE)
            return info.st_ino, info.st_size, info.st_mtime_ns
        except OSError:
            return None

    # -------- what the page reads

    def say(self, state: str, reason: str = "", text: str = "", *, lasts: float = ANSWER + 60, next_at: float = 0) -> None:
        now = time.time()
        if (state, reason) != (self.state, self.said[0]):
            self.since = now
        self.state, self.said = state, (reason, text)
        write(self.data, f"{self.bot}.json", json.dumps({
            "version": 1, "bot": self.bot, "state": state, "why": reason, "text": text, "since": int(self.since), "until": int(now + lasts),
            "fails": self.fails, "next_at": int(next_at), "starts": self.starts, "salt": self.salt, "mark": mark(self.salt, self.token)}))

    # -------- is it still wanted

    def look(self, *, force=False) -> None:
        """Every few seconds. The time a lease lasts is counted here, so neither a computer that slept nor a clock that moved ends it."""
        now = time.monotonic()
        if not force and now < self.next_look:
            return
        self.next_look = now + LOOK
        seen = {}
        with directory(self.data) as folder, os.scandir(folder) as entries:
            for entry in entries:
                if re.fullmatch(rf"{self.bot}\.[0-9a-f]{{64}}\.lease", entry.name):
                    with suppress(FileNotFoundError):
                        if not entry.is_file(follow_symlinks=False):
                            continue
                        stamp = entry.stat(follow_symlinks=False).st_mtime_ns
                        old = self.leases.get(entry.name)
                        seen[entry.name] = old if old and old[0] == stamp else (stamp, now)
        for name in [name for name, (_, at) in seen.items() if now - at > LEASE]:
            del seen[name]
            with directory(self.data) as folder, suppress(FileNotFoundError):
                os.unlink(name, dir_fd=folder)
        self.leases = seen
        if not seen:
            raise End("closed", "No open project uses this bot.")
        level = self.busiest()
        if level != self.level:
            self.level, self.changed = level, now
        stop = f"{self.bot}.stop"
        with suppress(OSError), os.fdopen(regular(self.data, stop), "rb") as file:
            if file.read(100) == mark(self.salt, self.token).encode():
                with directory(self.data) as folder:
                    os.unlink(stop, dir_fd=folder)
                raise End("replaced", "The token changed.")
        if self.version() != self.code:
            raise End("updated", "Director was updated.")

    def busiest(self) -> str:
        """A project that stopped renewing its lease no longer sets the shared dot."""
        now, highest = int(time.time()), "free"
        for name, (stamp, _) in self.leases.items():
            if not 0 <= now - stamp // 10**9 <= 30:
                continue
            saved = self.measure.snapshot(self.data, name.split(".")[1])
            turn, waiting = self.measure.turn(saved, now), saved.get("waiting")
            if turn["state"] in ("unknown", "stopped") or type(waiting) is not int or waiting < 0:
                continue
            level = self.measure.level(dict(turn, waiting=waiting))
            if level == "very_busy":
                return level
            if level == "busy":
                highest = level
        return highest

    def update_presence(self, wire: Wire, *, resumed=False) -> None:
        """A resumed session keeps its old dot. Catch it up without a second settling period."""
        if resumed:
            self.look(force=True)
            self.changed = float("-inf")
        now = time.monotonic()
        if self.level != self.shown and now - self.changed >= HOLD and now - self.updated >= UPDATE_GAP:
            wire.send(json.dumps({"op": 3, "d": presence(self.level)}).encode())
            self.shown, self.updated = self.level, time.monotonic()

    def pause(self, seconds: float) -> None:
        until = time.monotonic() + seconds
        while (left := until - time.monotonic()) > 0:
            self.look()
            time.sleep(max(0, min(left, self.next_look - time.monotonic())))

    # -------- the connection

    def run(self) -> None:
        self.say("connecting", lasts=self.first + 60)
        self.pause(self.first)
        while True:
            self.look()
            try:
                self.connection()
            except Cut as cut:
                self.again(cut)

    def again(self, cut: Cut) -> None:
        """Wait before the next try: longer each time, with chance in it so that many computers do not come back together."""
        if cut.code in ENDS:
            reason, text = ENDS[cut.code]
            raise End(reason, text, time.time() + DAY)
        self.fails = 0 if self.up and time.monotonic() - self.up > STEADY else min(self.fails + 1, 20)
        self.up = None
        if cut.code in AFRESH or self.fails > 2:
            self.forget()
        wait = max(min(cut.wait, 3600), min(LONGEST, 2 ** self.fails) * random.uniform(0.5, 1))
        self.say("connecting", "network", f"Discord: {cut}. Director tries again.", lasts=wait + 60, next_at=time.time() + wait)
        self.pause(wait)

    def forget(self) -> None:
        self.session = self.url = self.seq = None

    def connection(self) -> None:
        wire = None
        try:
            # A name lookup or an answer sent one byte at a time must not hold the process: the whole of it has a limit.
            signal.setitimer(signal.ITIMER_REAL, 2 * ANSWER)
            try:
                if not self.local and not self.tls:
                    self.tls = self.trusted()
                host, port = place(self.url if self.session else self.gateway(), self.local)
                wire = Wire(host, port, self.tls, self.api.prepare("", "")[1]["User-Agent"])
            finally:
                signal.setitimer(signal.ITIMER_REAL, 0)
            self.talk(wire)
        except End:
            if wire:
                wire.close(1000)
            raise
        except Cut as cut:
            if wire and cut.code is None:
                wire.close(4000)
            raise
        finally:
            if wire:
                wire.drop()

    @staticmethod
    def trusted():
        try:
            return load("net.py").context()
        except OSError:
            raise Cut("the certificates of this computer cannot be read") from None

    def gateway(self) -> str:
        """Where to connect, once it is sure that one more session is allowed today."""
        now = time.time()
        self.starts = recent(self.starts, now)
        if len(self.starts) >= STARTS:
            raise End("limit", "The bot connected too many times today. Director waits.", self.starts[-STARTS] + DAY)
        import http.client  # pylint: disable=import-outside-toplevel  # director-watch never needs it from here
        url = urlsplit(self.base or self.api.URL)
        link = (http.client.HTTPConnection(url.hostname, url.port, timeout=ANSWER) if self.local
                else http.client.HTTPSConnection(url.hostname, timeout=ANSWER, context=self.tls))
        try:
            path, headers = self.api.prepare(self.token, "/gateway/bot")
            link.request("GET", url.path.rstrip("/") + path, headers=headers)
            answer = link.getresponse()
            code, said, retry = answer.status, answer.read(1 << 16), answer.headers.get("Retry-After")
        except (OSError, http.client.HTTPException, ValueError) as exc:  # http.client can quote a header in its error
            raise Cut(why(exc)) from None
        finally:
            link.close()
        if code == 401:
            raise End("token", "Discord refused the token.", time.time() + DAY)
        if code != 200:
            raise Cut(f"HTTP {code}", wait=float(retry) if re.fullmatch(r"\d{1,6}(\.\d+)?", retry or "") else 0)
        said = self.data_of(said)
        limit = said.get("session_start_limit")
        left, reset = (limit.get("remaining"), limit.get("reset_after")) if isinstance(limit, dict) else (None, None)
        if type(left) is not int or type(reset) is not int:
            raise Cut("the answer cannot be read")
        if left <= LEFT:
            raise End("limit", "The bot connected too many times today. Director waits.", time.time() + min(max(reset / 1000, 60), DAY))
        return said.get("url")

    @staticmethod
    def data_of(text: str | bytes) -> dict:
        try:
            found = json.loads(text)
        except (ValueError, RecursionError):
            found = None
        if not isinstance(found, dict):
            raise Cut("the answer cannot be read")
        return found

    def introduce(self, wire: Wire) -> None:
        """Go on with the session, or ask for a new one: it is counted before it is asked."""
        if self.session:
            asked = {"op": 6, "d": {"token": self.token, "session_id": self.session, "seq": self.seq}}
        else:
            if self.last is not None:
                self.pause(self.last + GAP - time.monotonic())
            self.look(force=True)
            self.shown = self.level
            self.last = time.monotonic()
            self.starts.append(int(time.time()))
            self.say(self.state, *self.said)
            asked = {"op": 2, "d": {"token": self.token, "intents": 0, "properties": {"os": sys.platform, "browser": "director", "device": "director"},
                                    "presence": presence(self.shown)}}
        wire.send(json.dumps(asked).encode())

    def talk(self, wire: Wire) -> None:
        until = time.monotonic() + ANSWER
        while (text := wire.receive(min(until, self.next_look) - time.monotonic())) is None:
            self.look()
            if time.monotonic() > until:
                raise Cut("no answer in time")
        hello = self.data_of(text)
        every = hello["d"].get("heartbeat_interval") if hello.get("op") == 10 and isinstance(hello.get("d"), dict) else None
        if type(every) not in (int, float) or not BEAT[0] <= every / 1000 <= BEAT[1]:
            raise Cut("the answer cannot be read")
        every /= 1000
        self.introduce(wire)
        now = time.monotonic()
        beat_at, until, heard, sent = now + every * random.random(), now + ANSWER, True, 0.0
        while True:
            self.look()
            if self.up:
                self.update_presence(wire)
            now = time.monotonic()
            if now >= beat_at:
                if not heard:
                    raise Cut("Discord stopped answering")
                wire.send(json.dumps({"op": 1, "d": self.seq}).encode())
                beat_at, heard, sent = now + every, False, now
            if not self.up and now >= until:
                raise Cut("no answer in time")
            text = wire.receive(min([beat_at, self.next_look] + ([] if self.up else [until])) - time.monotonic())
            if text is None:
                continue
            said = self.data_of(text)
            kind = said.get("op")
            if kind == 0:
                resumed = not self.up and said.get("t") == "RESUMED"
                self.dispatch(said, every)
                if resumed:
                    self.update_presence(wire, resumed=True)
            elif kind == 1 and time.monotonic() - sent >= SPACE:  # more often would pass the limit of Discord
                beat_at, heard = time.monotonic(), True
            elif kind == 7:
                raise Cut("Discord asked to connect again")
            elif kind == 9:
                if said.get("d") is not True:
                    self.forget()
                raise Cut("Discord ended the session")
            elif kind == 11:
                heard = True
                if self.up:
                    self.say("online", lasts=2 * every + 30)

    def dispatch(self, said: dict, every: float) -> None:
        if type(said.get("s")) is int and 0 <= said["s"] < 1 << 53:
            self.seq = said["s"]
        kind = said.get("t")
        if kind == "READY":
            data = said.get("d") if isinstance(said.get("d"), dict) else {}
            user, session = data.get("user"), data.get("session_id")
            if not isinstance(user, dict) or not isinstance(session, str) or not re.fullmatch(SESSION, session):
                raise Cut("the answer cannot be read")
            if user.get("id") != self.bot:
                raise End("other_bot", "The token is now the one of another bot. Check the connection.", time.time() + DAY)
            place(data.get("resume_gateway_url"), self.local)
            self.session, self.url = session, data["resume_gateway_url"]
        if kind in ("READY", "RESUMED") and not self.up:
            self.up = time.monotonic()
            self.say("online", lasts=2 * every + 30)


def alone(data: Path, bot: str) -> int | None:
    """The lock of this bot, held until the process ends. director-watch takes it for an instant to see whether somebody has it: try again."""
    fd = regular(data, f"{bot}.lock", os.O_RDWR | os.O_CREAT)
    for _ in range(5):
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            time.sleep(0.02)
    os.close(fd)
    return None


def main(argv: list[str]) -> int:
    """--data DIR --bot ID, with the token on standard input."""
    if len(argv) != 4 or argv[0] != "--data" or argv[2] != "--bot" or not re.fullmatch(BOT, argv[3]):
        sys.exit("Only `director-watch live` starts this.")
    data, bot, token = Path(argv[1]), argv[3], sys.stdin.buffer.read(1000).decode("ascii", "replace")
    base = os.environ.get("DIRECTOR_A2A_DISCORD_URL", "")  # the same rule as in director-a2a: tests only, on this machine
    if not re.fullmatch(TOKEN, token) or (base and not re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):\d+(?:/[a-z0-9/]*)?", base)):
        return 2
    lock = alone(data, bot)
    if lock is None:
        return 0  # another window was first

    def told(number, _):
        if number == signal.SIGALRM:
            raise Cut("no answer in time")
        raise End("ended", "The computer stopped it.")
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGALRM):
        signal.signal(number, told)
    live = Live(data, bot, token, base)
    try:
        live.run()
    except End as end:
        for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(number, signal.SIG_IGN)  # it is ending already
        live.fails = 0
        live.say("stopped", end.why, str(end), next_at=end.until)
    except Exception as exc:  # pylint: disable=broad-except  # its text could quote what was sent: only its name is kept
        live.say("stopped", "crash", f"Director stopped on an error ({type(exc).__name__}).", next_at=time.time() + ROUTINE)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
