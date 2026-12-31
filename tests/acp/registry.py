"""An ACP registry on loopback that can change, slow down, lie and break, with an HTTPS side for downloads."""
import atexit
import bz2
import functools
import gzip
import hashlib
import io
import json
import lzma
import platform
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PLATFORM = f"{'darwin' if sys.platform == 'darwin' else 'linux'}-{'aarch64' if platform.machine() in ('arm64', 'aarch64') else 'x86_64'}"


@functools.lru_cache
def certificate():
    """One for all the registries of this process."""
    folder = Path(tempfile.mkdtemp(prefix="acp-battle-"))
    atexit.register(shutil.rmtree, folder, True)
    cert, key = folder / "cert.pem", folder / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
                    "-keyout", key, "-out", cert, "-config", "/dev/stdin", "-extensions", "v3"], check=True, capture_output=True,
                   text=True, input="[req]\ndistinguished_name=dn\n[dn]\n[v3]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n"
                                    "basicConstraints=critical,CA:TRUE\n")
    return cert, key


class Registry:
    """mode: ok, 500, html, empty, huge, slow, cut, stuck or redirect. hits: every request as (path, headers)."""

    def __init__(self, folder):
        self.agents, self.files, self.moved, self.hits, self.mode, self.body = [], {}, {}, [], "ok", None
        cert, key = certificate()
        self.cert = cert
        self.plain, self.safe = self.serve(), self.serve()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(cert, key)
        self.safe.socket = context.wrap_socket(self.safe.socket, server_side=True)
        self.url = f"http://127.0.0.1:{self.plain.server_port}/registry.json"
        self.https = f"https://localhost:{self.safe.server_port}"

    def serve(self):
        registry = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                registry.answer(self)

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .05}, daemon=True).start()
        return server

    def close(self):
        self.mode = "ok"
        for server in (self.plain, self.safe):
            if server.socket.fileno() >= 0:
                server.shutdown()
                server.server_close()

    def fetches(self):
        return [headers for path, headers in self.hits if path == "/registry.json"]

    def answer(self, request):
        path = request.path
        self.hits.append((path, dict(request.headers)))
        if path != "/registry.json":
            if path in self.moved:
                return self.reply(request, 302, b"", {"Location": self.moved[path]})
            found = self.files.get(path)
            body, code = (found, 200) if found is not None else (b"missing", 404)
            if callable(body):
                body = body()
            if isinstance(body, list):  # sent one piece a second
                return self.trickle(request, body)
            return self.reply(request, code, body, {})
        body = self.body if self.body is not None else json.dumps({"version": "1.0.0", "agents": self.agents}).encode()
        code, extra = 200, {}
        if self.mode == "500":
            code, body = 500, b"broken"
        elif self.mode == "html":
            body = b"<html>Sign in to this Wi-Fi</html>"
        elif self.mode == "empty":
            body = b'{"version": "1.0.0", "agents": []}'
        elif self.mode == "huge":
            body = body[:-1] + b', "pad": "' + b"x" * (11 << 20) + b'"}'
        elif self.mode == "slow":
            time.sleep(6)
        elif self.mode == "redirect":
            code, extra = 302, {"Location": "http://example.invalid/registry.json"}
        elif self.mode == "stuck":  # one byte a second, which resets a naive timeout each time
            return self.trickle(request, [bytes([byte]) for byte in body])
        etag = '"' + hashlib.sha256(body).hexdigest()[:16] + '"'
        if code == 200 and self.mode != "cut" and request.headers.get("If-None-Match") == etag:
            return self.reply(request, 304, b"", {"ETag": etag})
        self.reply(request, code, body, {"ETag": etag, **extra}, cut=self.mode == "cut")

    @staticmethod
    def trickle(request, pieces):
        request.send_response(200)
        request.send_header("Content-Length", str(sum(map(len, pieces))))
        request.end_headers()
        try:
            for piece in pieces:
                request.wfile.write(piece)
                request.wfile.flush()
                time.sleep(1)
        except OSError:
            pass

    @staticmethod
    def reply(request, code, body, headers, cut=False):
        try:
            request.send_response(code)
            for name, value in {"Content-Length": str(len(body)), **headers}.items():
                request.send_header(name, value)
            request.end_headers()
            request.wfile.write(body[:len(body) // 2] if cut else body)
        except OSError:
            pass

    # Entries
    def put(self, ident, version="1.0.0", **distribution):
        """Add or replace an entry, in the shape the real registry uses."""
        entry = {"id": ident, "name": ident.title(), "version": version, "description": f"{ident} for tests",
                 "authors": ["Acme"], "license": "MIT", "distribution": distribution}
        self.agents = [agent for agent in self.agents if agent["id"] != ident] + [entry]
        return entry

    def npx(self, ident, version="1.0.0", package=None, args=("--acp",), env=None):
        spec = {"package": f"{package or '@acme/' + ident}@{version}", "args": list(args)}
        return self.put(ident, version, npx={**spec, **({"env": env} if env else {})})

    def binary(self, ident, version, data, name="agent.tar.gz", cmd="./agent", sha=True, args=("acp",), host=None):
        path = f"/{ident}/releases/download/v{version}/{name}"
        self.files[path] = data
        spec = {"archive": (host or self.https) + path, "cmd": cmd, "args": list(args)}
        if sha:
            spec["sha256"] = sha if isinstance(sha, str) else hashlib.sha256(data).hexdigest()
        return self.put(ident, version, binary={PLATFORM: spec})


def tar(files, kind="gz"):
    """files: {path: text, or a TarInfo to add as is}."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as archive:
        for path, content in files.items():
            if isinstance(content, tarfile.TarInfo):
                archive.addfile(content)
                continue
            info = tarfile.TarInfo(path)
            info.size, info.mode = len(content.encode()), 0o755
            archive.addfile(info, io.BytesIO(content.encode()))
    pack = {"gz": lambda data: gzip.compress(data, mtime=0), "bz2": bz2.compress, "xz": lzma.compress}[kind]
    return pack(out.getvalue())


def link(path, target, kind=tarfile.SYMTYPE):
    info = tarfile.TarInfo(path)
    info.type, info.linkname = kind, target
    return info


def zipped(files, mode=0o755):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for path, content in files.items():
            info = zipfile.ZipInfo(path)
            info.create_system, info.external_attr = 3, (0o100000 | mode) << 16
            archive.writestr(info, content)
    return out.getvalue()
