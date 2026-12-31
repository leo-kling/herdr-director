"""A short visit to an MCP server, over streamable HTTP or a child process (see CONTRACT.md, "Connections")."""
from __future__ import annotations

import json
import os
import signal
import subprocess
import tempfile
from collections.abc import Callable, Iterator

PROTOCOL = "2025-06-18"
MAX_BYTES = 10 * 1024 * 1024
PAGES = 20
CLOSED = "the server stopped before it answered"


def events(answer) -> Iterator[bytes]:
    """The data of each server-sent event, as soon as it is complete."""
    data, size = [], 0
    while line := answer.readline(MAX_BYTES + 1):
        size += len(line)
        if size > MAX_BYTES:
            raise ValueError("the answer is too large")
        line = line.rstrip(b"\r\n")
        if line.startswith(b"data:"):
            data.append(line[5:].lstrip(b" "))
        elif not line and data:
            yield b"\n".join(data)
            data = []
    if data:
        yield b"\n".join(data)


def messages(raw: bytes) -> list[dict]:
    try:
        found = json.loads(raw)
    except (ValueError, RecursionError):
        return []
    return [m for m in (found if isinstance(found, list) else [found]) if isinstance(m, dict)]


class Session:
    """What both transports share. exchange sends one message and yields what comes back."""
    count = 0

    def exchange(self, message: dict) -> Iterator[dict]:
        raise NotImplementedError

    def close(self) -> None:
        raise NotImplementedError

    def request(self, method: str, params: dict) -> dict:
        self.count += 1
        for message in self.exchange({"jsonrpc": "2.0", "id": self.count, "method": method, "params": params}):
            if message.get("id") != self.count or "method" in message:
                continue
            if isinstance(message.get("error"), dict):
                raise ValueError(str(message["error"].get("message") or "the server refused the request"))
            if isinstance(message.get("result"), dict):
                return message["result"]
            break
        raise ValueError(CLOSED)

    def start(self) -> dict:
        info = self.request("initialize", {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": "Director", "version": "1"}})
        self.agreed(str(info.get("protocolVersion") or PROTOCOL))
        for _ in self.exchange({"jsonrpc": "2.0", "method": "notifications/initialized"}):
            break
        return info

    def agreed(self, version: str) -> None:
        """The protocol version of the rest of the session."""

    def tools(self) -> list[dict]:
        found, cursor = [], None
        for _ in range(PAGES):
            page = self.request("tools/list", {"cursor": cursor} if cursor else {})
            found += [t for t in page.get("tools") or [] if isinstance(t, dict) and isinstance(t.get("name"), str)]
            cursor = page.get("nextCursor")
            if not cursor:
                break
        return found


class Http(Session):
    """send(method, headers, data) gives an answer with status, headers, read and readline."""

    def __init__(self, send: Callable):
        self.send, self.headers = send, {}

    def agreed(self, version):
        if version.isascii() and version.isprintable():
            self.headers["MCP-Protocol-Version"] = version

    def exchange(self, message):
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **self.headers}
        with self.send("POST", headers, json.dumps(message).encode()) as answer:
            if answer.status in (401, 403):
                raise ValueError(f"the server refused the sign-in (HTTP {answer.status}). It needs a token, and Director cannot sign in through a browser")
            if answer.status >= 400:
                raise ValueError(f"the server answered HTTP {answer.status}")
            session = answer.headers.get("Mcp-Session-Id")
            if session and session.isascii() and session.isprintable():
                self.headers["Mcp-Session-Id"] = session
            if "id" not in message:
                return
            if "text/event-stream" in (answer.headers.get("Content-Type") or ""):
                for data in events(answer):
                    yield from messages(data)
                return
            body = answer.read(MAX_BYTES + 1)
            if len(body) > MAX_BYTES:
                raise ValueError("the answer is too large")
            found = messages(body)
            if not found:
                raise ValueError("this address does not answer like an MCP server")
            yield from found

    def close(self):
        if "Mcp-Session-Id" in self.headers:
            try:
                self.send("DELETE", self.headers, None).close()
            except (OSError, ValueError):
                pass


class Stdio(Session):
    """A child in a group of its own, so that everything it started ends with it."""

    def __init__(self, argv: list[str], env: dict[str, str], cwd: str, private: bool = False):
        self.private = private  # it was given secrets: what it writes as an error can hold a piece of one
        self.errors = tempfile.TemporaryFile()  # pylint: disable=consider-using-with
        try:
            self.child = subprocess.Popen(argv, env=env, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,  # pylint: disable=consider-using-with
                                          stderr=self.errors, start_new_session=True)
        except BaseException:
            self.errors.close()
            raise

    def write(self, message: dict) -> None:
        self.child.stdin.write(json.dumps(message).encode() + b"\n")
        self.child.stdin.flush()

    def exchange(self, message):
        try:
            self.write(message)
            size = 0
            while "id" in message and (line := self.child.stdout.readline(MAX_BYTES + 1)):
                size += len(line)
                if size > MAX_BYTES:
                    raise ValueError("the answer is too large")
                for found in messages(line):  # other lines are logs
                    if "method" in found and "id" in found:  # the server asks: Director offers nothing
                        self.write({"jsonrpc": "2.0", "id": found["id"], **({"result": {}} if found["method"] == "ping" else {
                            "error": {"code": -32601, "message": "Not supported"}})})
                    yield found
        except BrokenPipeError:
            pass
        if "id" in message:
            raise ValueError(CLOSED if self.private else f"{CLOSED}{self.last_words()}")

    def last_words(self) -> str:
        """The last line it wrote as an error."""
        end = self.errors.seek(0, os.SEEK_END)
        self.errors.seek(max(0, end - 4096))
        lines = self.errors.read().decode(errors="replace").split("\n")
        if end > 4096:
            lines = lines[1:]  # the first line could start halfway through a secret
        last = next((line.strip() for line in reversed(lines) if line.strip()), "")
        return f": {last}" if last else ""

    def close(self):
        """Closing its input asks it to leave. The group is ended in any case: a child may have left others behind."""
        try:
            self.child.stdin.close()
        except OSError:
            pass
        for number, wait in ((None, 0.5), (signal.SIGTERM, 2), (signal.SIGKILL, 5)):
            try:
                if number:
                    os.killpg(self.child.pid, number)
            except (ProcessLookupError, PermissionError):
                pass
            try:
                self.child.wait(wait)
            except subprocess.TimeoutExpired:
                pass
        self.errors.close()
