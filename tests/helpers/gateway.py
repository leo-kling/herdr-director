"""A stand-in for the Gateway of Discord on loopback: GET …/gateway/bot and the websocket behind it. It calls nobody.

`plan` holds what each connection does, in order, as functions of a Socket. Without one, a connection does what Discord does: serve()."""
import base64
import hashlib
import json
import struct
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN, BOT, SESSION = "fake-discord-token", "900000000000000001", "session-1"


class Socket:
    """One connection, seen from the server."""

    def __init__(self, gateway, handler):
        self.gateway, self.read, self.sock = gateway, handler.rfile.read, handler.connection

    def raw(self, data):
        self.sock.sendall(data)

    def frame(self, body, kind=1, last=True):
        size = len(body)
        head = bytes([size]) if size < 126 else b"\x7e" + struct.pack(">H", size) if size < 1 << 16 else b"\x7f" + struct.pack(">Q", size)
        self.raw(bytes([(0x80 if last else 0) | kind]) + head + body)

    def say(self, op, data=None, **more):
        self.frame(json.dumps({"op": op, "d": data, **more}).encode())

    def hear(self):
        """The next message, or None once the other side has gone. Its close code goes to gateway.closed."""
        while True:
            head = self.read(2)
            if len(head) < 2:
                self.gateway.closed.append(None)
                return None
            assert head[1] & 0x80, "a client masks what it sends"
            size = head[1] & 127
            if size == 126:
                size = struct.unpack(">H", self.read(2))[0]
            key, body = self.read(4), self.read(size)
            body = bytes(b ^ key[i % 4] for i, b in enumerate(body))
            if head[0] & 15 == 8:
                self.gateway.closed.append(struct.unpack(">H", body)[0])
                return None
            if head[0] & 15 == 10:
                self.gateway.pongs.append(body)
                continue
            assert size <= 4096, "Discord refuses more"
            said = json.loads(body)
            self.gateway.heard.append(said)
            return said

    def close(self, code):
        self.frame(struct.pack(">H", code), 8)

    def hello(self, every=None):
        self.say(10, {"heartbeat_interval": every or self.gateway.every})

    def welcome(self, **more):
        """Hello, then the answer to who comes in."""
        self.hello()
        said = self.hear()
        if said and said["op"] == 2:
            self.say(0, {"v": 10, "user": {"id": BOT}, "session_id": SESSION, "resume_gateway_url": self.gateway.wss, "guilds": [], **more}, s=1, t="READY")
        elif said:
            self.say(0, {}, s=said["d"]["seq"] + 1, t="RESUMED")
        return said

    def serve(self):
        if not self.welcome():
            return
        while said := self.hear():
            if said["op"] == 1:
                self.say(11)


class Gateway:
    def __init__(self, every=40000, tls=None):
        self.every, self.plan, self.heard, self.closed, self.pongs, self.asked, self.opened = every, [], [], [], [], 0, 0
        self.limit = {"total": 1000, "remaining": 999, "reset_after": 3600_000, "max_concurrency": 1}
        self.rest = []  # (status, headers, body) of the next answers to GET /gateway/bot
        self.answer, self.wss, gateway = None, "", self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):  # noqa: N802
                if self.headers.get("Upgrade"):
                    return self.upgrade()
                assert self.path.endswith("/gateway/bot") and self.headers["Authorization"] == f"Bot {TOKEN}"
                gateway.asked += 1
                status, headers, body = gateway.rest.pop(0) if gateway.rest else (200, {}, {"url": gateway.wss, "shards": 1, "session_start_limit": gateway.limit})
                text = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(status)
                for name, value in {"Content-Length": str(len(text)), **headers}.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(text)

            def upgrade(self):
                self.close_connection = True
                assert self.path == "/?v=10&encoding=json" and "Authorization" not in self.headers
                proof = base64.b64encode(hashlib.sha1((self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
                self.connection.sendall((gateway.answer or "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n")
                                        .replace("{}", proof).encode())
                gateway.opened += 1
                socket = Socket(gateway, self)
                try:
                    (gateway.plan.pop(0) if gateway.plan else Socket.serve)(socket)
                except OSError:
                    pass

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        if tls:  # an ssl.SSLContext of a server
            self.server.socket = tls.wrap_socket(self.server.socket, server_side=True)
        self.url, self.wss = (f"{scheme}://127.0.0.1:{self.server.server_port}" for scheme in ("http", "ws"))
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()

    def sent(self, op):
        return [said["d"] for said in self.heard if said["op"] == op]

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
