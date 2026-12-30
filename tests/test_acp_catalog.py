"""Tests of bin/director-agents against a loopback registry that changes, breaks and lies. No real agent is used."""
import hashlib
import io
import json
import os
import resource
import runpy
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

from helpers.cli import run_cli

sys.path.insert(0, str(Path(__file__).resolve().parent / "acp"))
import npm  # noqa: E402  pylint: disable=wrong-import-position

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"
API = SimpleNamespace(**runpy.run_path(str(BIN / "director-agents")))
HERE = API.this_platform()
AGENT = b"#!/bin/sh\necho agent\n"


def tar(files, mode="w:gz", links=()):
    """An archive of {name: bytes}, plus (name, type, target) entries."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode=mode) as packed:
        for name, body in files.items():
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(body), 0o755
            packed.addfile(info, io.BytesIO(body))
        for name, kind, target in links:
            info = tarfile.TarInfo(name)
            info.type, info.linkname = kind, target
            packed.addfile(info)
    body = out.getvalue()
    return body[:4] + bytes(4) + body[8:] if mode == "w:gz" else body  # without the time: same files, same checksum


def zipped(files, links=()):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as packed:
        for name, body in files.items():
            packed.writestr(name, body)
        for name, target in links:
            info = zipfile.ZipInfo(name)
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            packed.writestr(info, target)
    return out.getvalue()


class Web:
    """A loopback server: a path answers its bytes, or what a function (request handler) does."""

    def __init__(self):
        self.pages, self.seen = {}, []
        web = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # pylint: disable=invalid-name
                web.seen.append((self.path, dict(self.headers)))
                page = web.pages.get(self.path)
                try:
                    if callable(page):
                        page(self)
                    elif page is None:
                        self.send_error(404)
                    else:
                        tag = '"' + hashlib.sha256(page).hexdigest()[:8] + '"'
                        same = self.headers.get("If-None-Match") == tag
                        self.send_response(304 if same else 200)
                        self.send_header("ETag", tag)
                        self.send_header("Content-Length", "0" if same else str(len(page)))
                        self.end_headers()
                        self.wfile.write(b"" if same else page)
                except OSError:  # the command stopped listening
                    pass

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()

    def hits(self, path):
        return sum(p == path for p, _ in self.seen)


class Agents:
    """The CLI on a private folder, with its registry and a machine that has only what the test gives it."""

    def __init__(self, tmp):
        self.app, self.path = tmp / "app", tmp / "path"
        self.data = self.app / "data/director"
        self.tools = tmp / "tools"
        shutil.copytree(BIN, self.tools, ignore=shutil.ignore_patterns("__pycache__"))
        for name in ("net.py", "packages.py", "runtimes.py", "runtimes.json"):
            shutil.copy(BIN.parent / name, tmp)
        self.outside()
        self.path.mkdir()
        self.web = Web()
        self.entries = {}
        self.env = {}
        self.npm = tmp / "npm"
        self.npm.mkdir()
        self.program("hc", "#!/bin/sh\necho '{\"terminals\": []}'\n")

    def program(self, name, text="#!/bin/sh\n"):
        (self.path / name).write_text(text)
        (self.path / name).chmod(0o755)
        return str(self.path / name)

    def publish(self, agent="demo", version="1.0.0", body=None, checksum=True, name="demo.tar.gz", **target):
        """List a downloadable agent."""
        body = tar({"demo": AGENT + version.encode()}) if body is None else body
        self.web.pages[f"/{version}/{name}"] = body
        spec = {"archive": f"{self.web.url}/{version}/{name}", "cmd": "./demo", "args": ["acp"], **target}
        if checksum:
            spec["sha256"] = hashlib.sha256(body).hexdigest()
        self.entry(agent, version, {"binary": {HERE: spec}})
        return spec

    def package(self, spec="orca@1.0.0", agent=None, **package):
        """List an npm agent, or publish only its package when agent is ""."""
        (self.npm / (spec.replace("/", "_") + ".json")).write_text(json.dumps(package))
        agent = spec.split("@")[0] if agent is None else agent
        if agent:
            self.entry(agent, spec.rpartition("@")[2], {"npx": {"package": spec, "args": ["--acp"]}})
        return spec

    def outside(self, *rows):
        """The agents that Director names itself: none, unless the test says so."""
        (self.tools.parent / "agents-extra.json").write_text(json.dumps({"version": "1.0.0", "agents": rows}))

    def installs(self, agent="orca"):
        return sorted(p.name.rpartition("-")[0] for p in (self.data / "acp/npm" / agent).glob("[0-9]*"))

    def entry(self, agent, version, distribution, **more):
        self.entries[agent] = {"id": agent, "name": agent.title(), "version": version, "description": "A demo",
                               "authors": ["Acme"], "license": "MIT", "distribution": distribution, **more}
        self.serve({"version": "1.0.0", "agents": list(self.entries.values()), "extensions": []})

    def serve(self, page):
        self.web.pages["/registry.json"] = page if callable(page) or isinstance(page, bytes) else json.dumps(page).encode()

    def raw(self, *args, **more):
        env = {"HOME": str(self.app), "HERDR_APP_HOME": str(self.app), "PATH": f"{self.path}:/usr/bin:/bin",
               "DIRECTOR_ACP_REGISTRY": f"{self.web.url}/registry.json", "LANG": "en_US.UTF-8", "PYTHONDONTWRITEBYTECODE": "1", "DIRECTOR_ACP_WAIT": "0",
               "HTTPS_PROXY": "http://127.0.0.1:9", **self.env}  # nothing outside this machine is ever reached
        command = [self.tools / "director-agents", *map(str, args)]
        if more or "HC_TERMINAL_ID" in env:  # a pre-exec resource limit, or a check of the command's parents
            return subprocess.run([sys.executable, *command], env=env, cwd=self.app.parent, capture_output=True, text=True, timeout=60, **more)
        return run_cli(command, env=env, cwd=self.app.parent, timeout=60)

    def __call__(self, cmd, *args, code=0, **more):
        result = self.raw(cmd, "--json", *args, **more)
        assert result.returncode == code, result.stderr
        assert "Traceback" not in result.stderr
        if code:
            assert result.stderr.startswith("director-agents: ") and not result.stdout
            return result.stderr
        return {**json.loads(result.stdout), **({"said": result.stderr} if cmd == "resolve" else {})}

    def expire(self):
        """The registry copy is now older than one hour."""
        path = self.data / "acp/registry.json"
        path.write_text(json.dumps({**json.loads(path.read_text()), "fetched_at": "2026-01-01T00:00:00Z"}))

    def next(self, agent="demo", code=0):
        self.expire()
        return self("resolve", agent, code=code)

    def works(self, agent="demo"):
        """Resolve and report the version as working, as director-acp does."""
        out = self("resolve", agent)
        return self("report", agent, "--version", out["version"], "--ok", "--options", '{"load": true}')

    def saved(self, agent="demo"):
        return next(a for a in json.loads((self.data / "acp/agents.json").read_text())["agents"] if a["id"] == agent)

    def state(self, agent="demo"):
        return next(a for a in self("list")["added"] if a["id"] == agent)

    def downloads(self, agent="demo"):
        folder = self.data / "acp/bin" / agent
        return sorted(p.name.rpartition("-")[0] or p.name for p in folder.iterdir() if p.name != ".progress") if folder.exists() else []


@pytest.fixture
def agents(tmp_path):
    made = Agents(tmp_path)
    yield made
    made.web.server.shutdown()
    made.web.server.server_close()


# ---------------------------------------------------------------- the point of it all


def test_registry_changes_reach_the_next_launch_without_a_director_update(agents):
    before = {p.name: p.read_bytes() for p in agents.tools.iterdir() if p.is_file()}
    agents.publish()
    agents("list", "--refresh")
    agents("add", "demo")
    first = agents("resolve", "demo")
    assert (first["version"], first["argv"][1:], first["previous"]) == ("1.0.0", ["acp"], None)
    assert Path(first["argv"][0]).read_bytes() == AGENT + b"1.0.0"
    agents("report", "demo", "--version", "1.0.0", "--ok")

    agents.publish(version="1.1.0", args=["serve", "--stdio"], env={"DEMO_MODE": "acp"})
    node = npm.put(agents.data, agents.npm)
    agents.package("newcomer@0.1.0")
    second = agents.next()
    assert (second["version"], second["argv"][1:], second["env"].pop("DEMO_MODE")) == ("1.1.0", ["serve", "--stdio"], "acp")
    assert second["env"] == {"PATH": f"{agents.path}:/usr/bin:/bin:{Path(second['argv'][0]).parent}"}
    assert Path(second["argv"][0]).read_bytes() == AGENT + b"1.1.0"
    assert second["previous"] == {"version": "1.0.0", "argv": first["argv"], "env": first["env"]}
    # The same version with new arguments follows too.
    agents.publish(version="1.1.0", args=["acp2"])
    assert agents.next()["argv"][1:] == ["acp2"]
    assert "newcomer" in [a["id"] for a in agents("list")["agents"]]
    assert agents("add", "newcomer")["engine"] == "acp:newcomer"
    argv = agents("resolve", "newcomer")["argv"]
    assert argv[0] == str(node) and argv[1].endswith("/node_modules/newcomer/cli.js") and argv[2:] == ["--acp"]
    assert before == {p.name: p.read_bytes() for p in agents.tools.iterdir() if p.is_file()}


# ---------------------------------------------------------------- registry


def test_nothing_added_makes_no_request_and_writes_nothing(agents):
    out = agents("list")
    assert out == {"registry": {"url": f"{agents.web.url}/registry.json", "fetched_at": None, "stale": True, "error": None},
                   "agents": [], "added": [], "revision": 0}
    assert not agents.web.seen and not agents.data.exists()


def test_refresh_sends_the_etag_and_nothing_about_the_user(agents):
    agents.publish()
    assert agents("list", "--refresh")["registry"]["stale"] is False
    agents.expire()
    assert agents("list")["registry"]["stale"] is True
    out = agents("list", "--refresh")
    assert out["registry"]["stale"] is False and out["registry"]["error"] is None and len(out["agents"]) == 1
    (_, first), (_, second) = agents.web.seen
    assert set(first) == {"Accept-Encoding", "Host", "User-Agent", "Connection"} and first["User-Agent"] == "Director"
    assert second["If-None-Match"].startswith('"')


def test_a_launch_asks_the_registry_once_an_hour(agents):
    agents.publish()
    agents("add", "demo")
    agents("resolve", "demo")
    agents("resolve", "demo")
    assert agents.web.hits("/registry.json") == 1
    agents.next()
    assert agents.web.hits("/registry.json") == 2
    agents.expire()
    assert agents("resolve", "demo", "--no-download")["version"] == "1.0.0"
    assert agents.web.hits("/registry.json") == 2


def answer(status=200, body=b"", length=None, wait=0, headers=()):
    def page(handler):
        time.sleep(wait)
        handler.send_response(status)
        for name, value in headers:
            handler.send_header(name, value)
        handler.send_header("Content-Length", str(len(body) if length is None else length))
        handler.end_headers()
        handler.wfile.write(body)
    return page


GOOD = json.dumps({"agents": [{"id": "demo", "version": "9.9.9", "distribution": {}}]}).encode()
BROKEN = {
    "500": answer(500, b"oops"), "304 for no reason": answer(204), "html": answer(body=b"<!DOCTYPE html><p>Sign in</p>"),
    "truncated": answer(body=GOOD[:40]), "cut short": answer(body=GOOD, length=len(GOOD) + 50), "empty list": b'{"agents": []}',
    "no list": b'{"agents": {}}', "array": b"[]", "null": b"null", "all unusable": b'{"agents": [{"id": "../x"}, 4]}',
    "strangers only": b'{"agents": [{"id": "other", "version": "1", "distribution": {}}]}',
    "deep": b'{"agents": ' + b"[" * 200_000 + b"]" * 200_000 + b"}", "not text": b"\xff\xfe\x00", "huge number": b"9" * 9000,
    "too big": b" " * (API.REGISTRY_BYTES + 1), "file": answer(302, headers=[("Location", "file:///etc/passwd")]),
    "loop": answer(302, headers=[("Location", "/registry.json")]),
}


@pytest.mark.parametrize("name", BROKEN)
def test_a_broken_answer_keeps_the_last_good_copy_and_says_so(agents, name):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.serve(BROKEN[name])
    out = agents("list", "--refresh")
    assert out["registry"]["error"].startswith("The agent registry could not be read: ")
    assert [a["version"] for a in out["agents"]] == ["1.0.0"]
    launch = agents.next()
    assert launch["version"] == "1.0.0" and "could not be read" in launch["said"]


def test_a_silent_registry_delays_a_launch_by_three_seconds_at_most(agents):
    agents.publish()
    agents("add", "demo")
    agents("resolve", "demo")

    def drip(handler):  # each byte arrives in time, the answer never does
        handler.send_response(200)
        handler.end_headers()
        for _ in range(200):
            handler.wfile.write(b" ")
            time.sleep(0.1)
    agents.serve(drip)
    start = time.monotonic()
    assert "no answer within 3 seconds" in agents.next()["said"]
    assert time.monotonic() - start < 12  # three seconds, and a busy machine


def test_offline(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.web.server.shutdown()
    agents.web.server.server_close()
    assert agents.next()["version"] == "1.0.0"
    (agents.data / "acp/registry.json").unlink()
    launch = agents("resolve", "demo")
    assert launch["version"] == "1.0.0" and "has not been read yet" in launch["said"]
    out = agents("list", "--refresh")
    assert out["agents"] == [] and out["registry"]["fetched_at"] is None and "refused" in out["registry"]["error"]
    assert (out["added"][0]["state"], out["added"][0]["version"], out["added"][0]["latest"]) == ("ready", "1.0.0", "")
    assert "could not be read" in agents("add", "other", code=1)


def test_one_bad_entry_never_hides_the_others(agents):
    agents.publish(website="x")
    good = agents.entries["demo"]
    bad = [None, 7, {}, {**good, "id": "../../etc"}, {**good, "id": "UP"}, {**good, "id": "a" * 41}, {**good, "id": ["x"]},
           {**good, "id": "v1", "version": "../1"}, {**good, "id": "v2", "version": ".."}, {**good, "id": "v3", "version": 3},
           {**good, "id": "v4", "version": "1/2"}, {**good, "id": "d", "distribution": []}, {**good, "name": "Twin"}]
    odd = {"id": "odd", "version": "2", "name": "Odd\x1b[31m\u202eName\ud800", "description": {"a": 1}, "authors": "me",
           "website": "javascript:alert(1)", "repository": "https://good.example@evil.example/", "license": None, "new_field": {},
           "distribution": {"teleport": {"x": 1}}}
    agents.serve({"agents": [*bad[:5], good, *bad[5:], odd], "future": [1]})
    demo, strange = agents("list", "--refresh")["agents"]
    assert (demo["id"], demo["name"], demo["available"], demo["checksum"]) == ("demo", "Demo", True, True)
    assert strange == {"id": "odd", "name": "Odd[31mName", "description": "", "version": "2", "website": "", "repository": "",
                       "license": "", "authors": [], "launch": "", "command": "", "checksum": False, "available": False,
                       "reason": "It offers no way to start that Director knows.", "native": False, "local": None, "added": False,
                       "engines": [], "outside": False, "requires": "", "get": ""}


def offered(kind, spec, version="1.0.0"):
    """The checked launch, None when it is refused with a reason."""
    launch, reason = next(API.ways({"id": "demo", "version": version, "distribution": {kind: spec}}, True))
    assert launch or reason.startswith(("It cannot start here: ", f"It needs {kind}"))
    return launch


@pytest.mark.parametrize("package,version,shown", [
    ("tool@1.2.3", "1.2.3", "tool@1.2.3"), ("@acme/tool@1.2.3-beta.1", "1.2.3", "@acme/tool@1.2.3-beta.1"),
    ("tool", "1.2.3", "tool@1.2.3"), ("tool", "1.2", None), ("tool@latest", "1.2.3", None), ("tool@^1.0.0", "1.2.3", None),
    ("-y", "1.2.3", None), ("--registry=http://evil.example", "1.2.3", None), ("tool@npm:evil@1.0.0", "1.2.3", None),
    ("github:evil/tool", "1.2.3", None), ("https://evil.example/x.tgz", "1.2.3", None), ("../tool", "1.2.3", None),
    ("tool@file:../x", "1.2.3", None), (["tool"], "1.2.3", None), (None, "1.2.3", None)])
def test_npx_runs_one_exact_version(package, version, shown):
    launch = offered("npx", {"package": package, "args": ["--acp"]}, version)
    assert (launch and API.command_text(launch)) == (shown and f"node {shown} --acp  (from npm)")


@pytest.mark.parametrize("package,ok", [("tool==1.2", True), ("tool@1.2.3", True), ("tool[acp]==1.2rc1", True), ("tool>=1", False),
                                        ("tool==1.*", False), ("tool @ https://evil.example/x.whl", False), ("--from=evil", False)])
def test_uvx_runs_one_exact_version(package, ok):
    assert bool(offered("uvx", {"package": package}, "1.2")) is ok


@pytest.mark.parametrize("change", [
    {"cmd": "/bin/sh"}, {"cmd": "../../bin/sh"}, {"cmd": ""}, {"cmd": "a\nb"}, {"cmd": None}, {"args": "acp"}, {"args": [1]},
    {"args": ["a\x1b[2J"]}, {"args": ["safe\u202e"]}, {"env": []}, {"env": {"A B": "1"}}, {"env": {"A": 1}}, {"env": {"A": "x\ny"}},
    {"sha256": "abc"}, {"sha256": 5}, {"archive": "file:///bin/sh"}, {"archive": "http://example.com/x.tar.gz"},
    {"archive": "ftp://example.com/x"}, {"archive": "https://example.com/a/../b"}, {"archive": "https://example.com/a/%2e%2e/b"},
    {"archive": "https://github.com@evil.example/x"}, {"archive": "https://example.com/a b"}, {"archive": "https://[bad"}, {"archive": None}])
def test_an_unsafe_launch_is_refused(change):
    spec = {"archive": "https://example.com/demo.zip", "cmd": "./demo", "args": ["acp"], "env": {"A": "1"}, "sha256": "a" * 64}
    assert offered("binary", {HERE: spec}) and not offered("binary", {HERE: {**spec, **change}})


def test_an_unsafe_launch_is_listed_with_a_reason_and_cannot_be_added(agents):
    agents.publish(cmd="../../bin/sh")
    row = agents("list", "--refresh")["agents"][0]
    assert not row["available"] and row["reason"].startswith("It cannot start here: ") and not row["command"]
    agents("add", "demo", code=5)


def test_order_and_reasons(agents):
    spec = agents.publish()
    npx, uvx = {"package": "demo@1.0.0"}, {"package": "demo==1.0.0"}

    def row(**distribution):
        agents.entry("demo", "1.0.0", distribution)
        return agents("list", "--refresh")["agents"][0]
    other = {"plan9-mips": spec}
    assert row(npx=npx)["available"] and row(npx=npx)["launch"] == "npx"  # Director brings Node.js
    assert row(uvx=uvx)["reason"] == "It needs uvx, which comes with uv."
    assert row(binary=other)["reason"] == f"It has no download for this computer ({HERE})."
    agents.program("uvx")
    assert row(binary=other, uvx=uvx)["launch"] == "uvx"
    assert row(binary=other, npx=npx, uvx=uvx)["launch"] == "npx"
    assert row(uvx=uvx, npx=npx, binary={HERE: spec})["launch"] == "binary"
    assert row(binary={HERE: 4}, npx=npx)["launch"] == "npx"


def test_platform_names(monkeypatch):
    names = API.this_platform.__wrapped__
    for system, machine, libc, found in (("darwin", "arm64", "", "darwin-aarch64"), ("linux", "x86_64", "glibc", "linux-x86_64"),
                                         ("linux", "aarch64", "", "linux-aarch64-musl")):
        monkeypatch.setattr(sys, "platform", system)
        monkeypatch.setattr("platform.machine", lambda m=machine: m)
        monkeypatch.setattr("platform.libc_ver", lambda c=libc: (c, ""))
        monkeypatch.setattr(Path, "glob", lambda self, _: [self])
        assert names() == found


def test_the_registry_address_must_be_safe(agents):
    agents.publish()
    for url in ("http://example.com/r.json", "file:///etc/passwd", "nonsense"):
        agents.env = {"DIRECTOR_ACP_REGISTRY": url}
        assert "HTTPS" in agents("list", code=2)
    agents.env = {"DIRECTOR_ACP_REGISTRY": ""}
    agents.data.mkdir(parents=True)
    (agents.data / "config.json").write_text(json.dumps({"acp": {"registry": f"{agents.web.url}/registry.json"}}))
    assert len(agents("list", "--refresh")["agents"]) == 1
    # Another address: the old copy and its ETag belong to the previous one.
    agents.web.pages["/other.json"] = b'{"agents": []}'
    (agents.data / "config.json").write_text(json.dumps({"acp": {"registry": f"{agents.web.url}/other.json"}}))
    assert agents("list")["agents"] == []
    assert agents("list", "--refresh")["registry"]["error"] is None
    assert "If-None-Match" not in agents.web.seen[-1][1]


def test_a_public_registry_cannot_reach_this_machine():
    row = {"distribution": {"binary": {HERE: {"archive": "http://127.0.0.1:9/x", "cmd": "x"}}}, "version": "1", "id": "x"}
    assert "not HTTPS" in API.best_way(row, False)[1]
    assert API.best_way(row, True)[0]


# ---------------------------------------------------------------- added agents


def test_add_shows_what_it_runs_and_remove_forgets_it(agents):
    agents.publish(env={"DEMO": "a b"})
    row = agents("list", "--refresh")["agents"][0]
    assert row["command"] == f"DEMO='a b' demo acp  (from {agents.web.url}/1.0.0/demo.tar.gz)"
    added = agents("add", "demo")
    assert {**added, "added_at": ""} == {
        "id": "demo", "engine": "acp:demo", "name": "Demo", "source": "registry", "version": "1.0.0", "latest": "1.0.0",
        "follow": True, "state": "new", "problem": None, "hold": None, "needs": [], "waits_until": None, "options": None, "added_at": "", "revision": 1}
    assert agents.web.hits("/1.0.0/demo.tar.gz") == 0  # nothing is installed before the first launch or check
    assert "already added" in agents("add", "demo", code=2)
    assert agents("list")["agents"][0]["added"] is True
    agents("resolve", "demo")
    assert agents.downloads() == ["1.0.0"]
    agents("rm", "demo")
    assert agents.downloads() == [] and agents("list")["added"] == []
    for cmd in ("resolve", "rm", "check", "accept", "retry", "set"):
        assert "Unknown agent" in agents(cmd, "demo", code=3)
    agents("add", "nobody", code=3)


@pytest.mark.parametrize("agent", ["claude-acp", "codex-acp", "antigravity-acp"])
def test_native_agents_are_listed_without_add(agents, agent):
    agents.publish(agent)
    assert agents("list", "--refresh")["agents"][0]["native"] is True
    assert "its own terminal" in agents("add", agent, code=2)


def test_files_are_private_and_unknown_keys_survive(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    folder = agents.data / "acp"
    path = folder / "agents.json"
    saved = json.loads(path.read_text())
    saved.update(future=1)
    saved["agents"][0]["later"] = {"x": 1}
    path.write_text(json.dumps(saved))
    agents("set", "demo", "--follow", "no")
    saved = json.loads(path.read_text())
    assert saved["future"] == 1 and saved["agents"][0]["later"] == {"x": 1}
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    assert {stat.S_IMODE(p.stat().st_mode) for p in folder.glob("*.json")} == {0o600}
    path.write_text('{"version": 1, "agents"')
    for args in (["list"], ["add", "demo"], ["resolve", "demo"]):
        agents(*args, code=1)
    assert path.read_text() == '{"version": 1, "agents"'


def test_revision_guard_counts_only_the_users_changes(agents):
    agents.publish()
    assert agents("add", "demo")["revision"] == 1
    assert agents.works()["revision"] == 1
    assert agents("set", "demo", "--follow", "no", "--if-revision", 1)["revision"] == 2
    assert "changed" in agents("set", "demo", "--follow", "yes", "--if-revision", 1, code=4)
    assert agents("list")["revision"] == 2


def test_an_agent_names_the_basic_engines_of_the_same_product(agents):
    for name in ("pi-acp", "github-copilot-cli", "opencode", "opencode-v2", "kimchi", "codex-acp"):
        agents.entry(name, "1.0.0", {"npx": {"package": f"{name}@1.0.0"}})
    said = lambda: {a["id"]: a["engines"] for a in agents("list")["agents"]}  # noqa: E731
    agents("list", "--refresh")
    assert set(map(tuple, said().values())) == {()}  # Herdr's catalog was not read yet
    (agents.data / "agents.json").write_text(json.dumps({"agents": [3, {}, *({"key": k} for k in ("pi", "copilot", "opencode", "codex", "kimi"))]}))
    (agents.data / "config.json").write_text(json.dumps({"engines": {"kimchi": {"command": "kimchi"}}}))
    assert said() == {"pi-acp": ["pi"], "github-copilot-cli": ["copilot"], "opencode": ["opencode"], "opencode-v2": ["opencode"],
                      "kimchi": ["kimchi"], "codex-acp": []}


def test_a_custom_command_follows_its_own_updates(agents):
    mine = agents.program("my-agent")
    out = agents("add", "--custom", "My Agent é", "--", "my-agent", "--json", "--", "x y")
    assert (out["id"], out["engine"], out["name"], out["source"], out["state"]) == \
        ("my-agent-e", "acp:my-agent-e", "My Agent é", "custom", "new")
    assert agents("resolve", "my-agent-e")["argv"] == ["my-agent", "--json", "--", "x y"]
    assert not agents.web.seen
    assert agents("add", "--custom", "My Agent é", "--", mine)["id"] == "my-agent-e-2"
    assert agents("add", "--custom", "Claude ACP", "--", mine)["id"] == "claude-acp-2"
    agents("add", "--custom", "Gone", "--", "no-such-program", code=5)
    for args in (["add"], ["add", "demo", "--custom", "X", "--", mine], ["add", "--custom", "X"], ["add", "--custom", " ", "--", mine],
                 ["rm", "demo", "--", "x"]):
        assert agents.raw(*args).returncode == 2
    # A failure is shown, but its next version may already work: it is never blocked.
    agents("report", "my-agent-e", "--version", "", "--failed", "boom")
    assert agents.state("my-agent-e")["state"] == "failed"
    assert agents("resolve", "my-agent-e")["version"] == ""
    agents("report", "my-agent-e", "--version", "", "--ok")
    assert agents.state("my-agent-e")["state"] == "ready"
    Path(mine).unlink()
    assert agents.state("my-agent-e")["state"] == "missing"
    agents("resolve", "my-agent-e", code=5)


def test_the_program_already_on_this_machine(agents):
    agents.publish()
    agents("list", "--refresh")
    assert "No program" in agents("add", "demo", "--local", code=5)
    program = agents.program("demo")
    assert agents("list")["agents"][0]["local"] == program
    out = agents("add", "demo", "--local")
    assert (out["source"], out["version"], out["latest"]) == ("local", "", "1.0.0")
    assert agents("resolve", "demo")["argv"] == [program, "acp"]
    agents.publish(version="1.1.0", args=["acp", "--new"])
    assert agents.next()["argv"] == [program, "acp", "--new"]
    agents.publish(version="1.2.0", env={"LD_PRELOAD": "/tmp/x"})
    assert "LD_PRELOAD" in agents.next(code=5)
    agents.publish(version="1.2.0")
    agents.expire()
    agents("list", "--refresh")
    assert agents("set", "demo", "--source", "registry")["version"] == "1.2.0"
    assert agents.downloads() == []
    assert agents("resolve", "demo")["version"] == "1.2.0"


def test_a_package_name_suggests_a_local_program(agents):
    program = agents.program("tool")
    agents.entry("demo", "1.0.0", {"npx": {"package": "@acme/tool@1.0.0", "args": ["--acp"]}})
    assert agents("list", "--refresh")["agents"][0]["local"] == program
    agents("add", "demo", "--local")  # without Node.js on this machine
    assert agents("resolve", "demo")["argv"] == [program, "--acp"]


def test_remove_refuses_while_a_dev_uses_it(agents):
    agents.publish()
    agents("add", "demo")
    info = {"state": "live", "name": "dr-orders", "address": "t1", "labels": {
        "director.role": "dev", "director.project": "/x", "director.slug": "orders", "director.engine": "acp:demo"}}
    listed = {"terminals": [{"name": "dr-orders", "address": "t1"}]}
    agents.program("hc", f"#!/bin/sh\ncase $1 in ls) echo '{json.dumps(listed)}';; get) echo '{json.dumps(info)}';; esac\n")
    assert "orders" in agents("rm", "demo", code=4)
    agents.program("hc", "#!/bin/sh\nexit 1\n")
    agents("rm", "demo", code=1)
    (agents.path / "hc").unlink()
    agents("rm", "demo")


# ---------------------------------------------------------------- versions


def test_a_failed_version_rolls_back_until_the_registry_moves_or_retry(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.publish(version="2.0.0")
    assert agents.next()["version"] == "2.0.0"
    out = agents("report", "demo", "--version", "2.0.0", "--failed", "exited with code 1\x1b[31m")
    assert (out["state"], out["version"], out["latest"]) == ("failed", "1.0.0", "2.0.0")
    assert out["problem"] == "Version 2.0.0 did not start: exited with code 1[31m."
    launch = agents.next()
    assert launch["version"] == "1.0.0" and launch["previous"] is None and "did not start" in launch["said"]
    # The working version failing as well (the machine is offline) does not bring the broken one back.
    agents("report", "demo", "--version", "1.0.0", "--failed", "offline")
    assert agents.next()["version"] == "1.0.0"
    agents("report", "demo", "--version", "1.0.0", "--ok")
    assert agents.state()["state"] == "failed"
    assert agents("retry", "demo")["version"] == "2.0.0"
    agents("report", "demo", "--version", "2.0.0", "--failed", "again")
    agents.publish(version="2.0.1")
    assert agents.next()["version"] == "2.0.1"
    agents("report", "demo", "--version", "2.0.1", "--ok")
    assert (agents.state()["state"], agents.state()["version"], agents.state()["problem"]) == ("ready", "2.0.1", None)


def test_a_first_version_that_fails_has_nothing_to_go_back_to(agents):
    agents.publish()
    agents("add", "demo")
    agents("resolve", "demo")
    agents("report", "demo", "--version", "1.0.0", "--failed", "boom")
    assert "boom" in agents("resolve", "demo", code=5)
    agents("retry", "demo")
    assert agents("resolve", "demo")["version"] == "1.0.0"


def test_new_arguments_that_fail_go_back_to_the_ones_that_worked(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.publish(args=["broken"])
    assert agents.next()["argv"][1:] == ["broken"]
    agents("report", "demo", "--version", "1.0.0", "--failed", "bad arguments")
    agents("report", "demo", "--version", "1.0.0", "--ok")  # the older command, started right after
    assert agents.next()["argv"][1:] == ["acp"]
    agents.publish(args=["fixed"])
    assert agents.next()["argv"][1:] == ["fixed"]


def test_updates_can_be_turned_off(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents("set", "demo", "--follow", "no")
    agents.publish(version="2.0.0")
    assert agents.next()["version"] == "1.0.0"
    assert (agents.state()["latest"], agents.state()["state"]) == ("2.0.0", "ready")
    agents("set", "demo", "--follow", "yes")
    assert agents("resolve", "demo")["version"] == "2.0.0"
    # An older dev finishing its start does not take the place of a newer version that works.
    agents("report", "demo", "--version", "2.0.0", "--ok")
    agents("report", "demo", "--version", "1.0.0", "--ok")
    assert agents.saved()["good"]["version"] == "2.0.0"


def test_an_agent_the_registry_drops_keeps_working(agents):
    agents.publish("other")
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.entries.pop("demo")
    agents.publish("other")
    launch = agents.next()
    assert launch["version"] == "1.0.0" and "no longer lists" in launch["said"]


OWNER = {"kind": "binary", "version": "1.0.0", "args": [], "env": {}, "cmd": "demo", "sha256": "a" * 64,
         "archive": "https://github.com/acme/demo/releases/download/v1/demo.tar.gz"}


SAME, OTHER = True, False


@pytest.mark.parametrize("before,after,same", [
    # Addresses the registry had on 2026-12-24, and their next version.
    ("gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo", "gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/11.0.0/duo", SAME),
    ("storage.googleapis.com/antigravity-public/cli/1.6.2-57/darwin/cli.tar.gz", "storage.googleapis.com/antigravity-public/cli/1.7.0-61/darwin/cli.tar.gz", SAME),
    ("downloads.cursor.com/lab/2026.12.23/a.tar.gz", "downloads.cursor.com/lab/2027.01.02/a.tar.gz", SAME),
    ("lookaside.facebook.com/x/?channel=muse&version=1.5.5", "lookaside.facebook.com/x/?channel=muse&version=1.6", SAME),
    ("gitlab.com/api/v4/projects/46519181/packages/generic/x/1/x", "gitlab.com/api/v4/projects/7/packages/generic/x/2/x", OTHER),
    ("gitlab.com/api/v4/projects/acme%2Forca/packages/x/1/x", "gitlab.com/api/v4/projects/acme%2Fevil/packages/x/2/x", OTHER),
    ("gitlab.com/acme/team/orca/-/releases/v1/downloads/x", "gitlab.com/acme/team/orca/-/releases/v2/downloads/x", SAME),
    ("gitlab.com/acme/team/orca/-/releases/v1/downloads/x", "gitlab.com/acme/team/evil/-/releases/v2/downloads/x", OTHER),
    ("gitlab.com/api/v4/packages/npm/a/1", "gitlab.com/api/v4/packages/npm/b/1", OTHER),
    ("storage.googleapis.com/acme/1/x", "storage.googleapis.com/evil/2/x", OTHER),
    ("storage.googleapis.com/storage/v1/b/acme/o/1", "storage.googleapis.com/storage/v1/b/evil/o/2", OTHER),
    ("s3.amazonaws.com/acme/1/x", "s3.amazonaws.com/acme/2/x", SAME), ("s3.amazonaws.com/acme/1/x", "s3.amazonaws.com/evil/2/x", OTHER),
    ("s3.eu-west-3.amazonaws.com/acme/1/x", "s3.eu-west-3.amazonaws.com/evil/2/x", OTHER),
    ("s3-us-west-2.amazonaws.com/acme/1/x", "s3-us-west-2.amazonaws.com/evil/2/x", OTHER),
    ("acme.s3.amazonaws.com/1/x", "acme.s3.amazonaws.com/2/x", SAME), ("acme.s3.amazonaws.com/1/x", "evil.s3.amazonaws.com/2/x", OTHER),
    ("codeberg.org/acme/orca/releases/download/v1/x", "codeberg.org/acme/orca/releases/download/v2/x", SAME),
    ("codeberg.org/acme/orca/releases/download/v1/x", "codeberg.org/evil/orca/releases/download/v2/x", OTHER),
    ("bitbucket.org/acme/orca/downloads/x1", "bitbucket.org/acme/evil/downloads/x2", OTHER),
    ("huggingface.co/acme/orca/resolve/v1/x", "huggingface.co/acme/orca/resolve/v2/x", SAME),
    ("huggingface.co/datasets/acme/orca/resolve/v1/x", "huggingface.co/datasets/acme/evil/resolve/v2/x", OTHER)])
def test_who_publishes_on_a_shared_host(before, after, same):
    entry = {}
    API.trust(entry, {**OWNER, "archive": "https://" + before})
    said = API.held(entry, {**OWNER, "version": "2.0.0", "sha256": "b" * 64, "archive": "https://" + after})
    assert ("publisher" not in said) == same, said


@pytest.mark.parametrize("change,reason", [
    ({"version": "2.0.0", "sha256": "b" * 64, "archive": "https://github.com/Acme/demo/releases/download/v2/demo.zip"}, ""),
    ({"archive": "https://github.com/evil/demo/releases/download/v1/demo.tar.gz"}, "publisher"),
    ({"archive": "https://github.com//evil/demo/x"}, "publisher"), ({"archive": "https://github.com/acme%2f/demo"}, ""),
    ({"archive": "https://raw.githubusercontent.com/acme/demo/x"}, "publisher"), ({"archive": "https://acme.example/demo"}, "publisher"),
    ({"version": "2.0.0", "sha256": ""}, "checksum"), ({"sha256": "b" * 64}, "different content"),
    ({"env": {"DEMO": "1", "XPATH": "1"}}, ""),
    *(({"env": {name: "x"}}, name) for name in ("PATH", "node_options", "NPM_CONFIG_REGISTRY", "UV_INDEX", "PYTHONPATH", "LD_PRELOAD",
                                               "DYLD_INSERT_LIBRARIES", "https_proxy", "BASH_ENV", "ENV", "Shell", "HOME"))])
def test_what_holds_an_update(change, reason):
    entry = {}
    API.trust(entry, OWNER)
    said = API.held(entry, {**OWNER, **change})
    assert reason in said and bool(said) == bool(reason)


def test_another_package_name_holds(agents):
    npx = {"kind": "npx", "version": "1.0.0", "args": [], "env": {}, "package": "@acme/demo@1.0.0"}
    entry = {}
    API.trust(entry, npx)
    assert not API.held(entry, {**npx, "version": "2.0.0", "package": "@acme/demo@2.0.0"})
    assert "@acme/demo (npx) to demo (npx)" in API.held(entry, {**npx, "package": "demo@2.0.0"})
    assert "publisher" in API.held(entry, {**npx, "kind": "uvx", "package": "demo==2.0.0"})


def test_a_held_update_keeps_the_last_working_version_until_accepted(agents):
    agents.publish()
    agents("add", "demo")
    agents.publish(version="1.1.0", env={"NODE_OPTIONS": "--require ./x.js"})
    assert "NODE_OPTIONS" in agents.next(code=5)  # nothing worked yet
    agents.publish()
    agents.next()
    agents.works()
    agents.publish(version="1.1.0", env={"NODE_OPTIONS": "--require ./x.js"})
    launch = agents.next()
    assert launch["version"] == "1.0.0" and "NODE_OPTIONS" not in launch["env"] and "NODE_OPTIONS" in launch["said"]
    assert agents.web.hits("/1.1.0/demo.tar.gz") == 0
    held = agents.state()
    assert (held["state"], held["version"], held["latest"]) == ("held", "1.0.0", "1.1.0")
    # Accepting takes what was seen, nothing that came since.
    agents.publish(version="1.1.0", env={"NODE_OPTIONS": "--require ./other.js"})
    agents("list", "--refresh")
    assert "changed since you saw it" in agents("accept", "demo", "--hold", held["hold"], code=4)
    assert agents.state()["state"] == "held" and agents.state()["hold"] != held["hold"]
    agents.publish(version="1.1.0", env={"NODE_OPTIONS": "--require ./x.js"})
    agents("list", "--refresh")
    out = agents("accept", "demo", "--hold", held["hold"])
    assert (out["state"], out["version"], out["hold"]) == ("ready", "1.1.0", None)
    assert "changed" in agents("accept", "demo", "--hold", held["hold"], code=4)  # nothing waits any more
    assert agents("resolve", "demo")["env"]["NODE_OPTIONS"] == "--require ./x.js"


def test_same_version_with_new_content(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.publish(body=tar({"demo": b"#!/bin/sh\n# other\n"}))
    assert b"other" not in Path(agents.next()["argv"][0]).read_bytes()
    assert agents.state()["state"] == "held"
    agents("accept", "demo")
    assert b"other" in Path(agents("resolve", "demo")["argv"][0]).read_bytes()


def test_without_a_published_checksum_the_first_one_seen_counts(agents):
    agents.publish(checksum=False)
    assert agents("list", "--refresh")["agents"][0]["checksum"] is False
    agents("add", "demo")
    agents("resolve", "demo")
    shutil.rmtree(agents.data / "acp/bin/demo")
    agents("resolve", "demo")
    shutil.rmtree(agents.data / "acp/bin/demo")
    agents.publish(checksum=False, body=tar({"demo": b"#!/bin/sh\n# other\n"}))
    assert "different content" in agents("resolve", "demo", code=5)
    assert agents.downloads() == [] and agents.state()["state"] == "held"
    agents("accept", "demo", "--hold", agents.state()["hold"])
    agents.publish(checksum=False, body=tar({"demo": b"#!/bin/sh\n# a third one\n"}))
    assert "different content" in agents("resolve", "demo", code=5)  # only the content that was held is accepted
    agents("accept", "demo")
    assert b"a third one" in Path(agents("resolve", "demo")["argv"][0]).read_bytes()


# ---------------------------------------------------------------- downloads


@pytest.mark.parametrize("name,body", [
    ("x.tar.gz", tar({"demo": AGENT})), ("x.tar.bz2", tar({"demo": AGENT}, "w:bz2")), ("x.tar.xz", tar({"demo": AGENT}, "w:xz")),
    ("x.zip", zipped({"demo": AGENT})), ("demo-arm64?file=demo", AGENT)])
def test_archive_types_are_recognised_by_content(agents, name, body):
    agents.publish(name=name, body=body)
    agents("add", "demo")
    program = Path(agents("resolve", "demo")["argv"][0])
    assert program.read_bytes() == AGENT and stat.S_IMODE(program.stat().st_mode) == 0o700


def test_links_and_folders_inside_the_archive_work(agents):
    links = [("bin/demo", tarfile.SYMTYPE, "../lib/real"), ("lib/current", tarfile.SYMTYPE, "."), ("hard", tarfile.LNKTYPE, "lib/real")]
    agents.publish(body=tar({"lib/real": AGENT}, links=links), cmd="bin/demo")
    agents("add", "demo")
    assert subprocess.check_output(agents("resolve", "demo")["argv"]) == b"agent\n"


ESCAPES = {
    "parent": tar({"demo": AGENT, "../out": b"x"}), "absolute": tar({"demo": AGENT, "/tmp/out": b"x"}),
    "deep parent": tar({"demo": AGENT, "a/../../out": b"x"}), "zip parent": zipped({"demo": AGENT, "../out": b"x"}),
    "link out": tar({"demo": AGENT}, links=[("l", tarfile.SYMTYPE, "../..")]),
    "absolute link": tar({"demo": AGENT}, links=[("l", tarfile.SYMTYPE, "/etc/passwd")]),
    "chained links": tar({"demo": AGENT, "d/f": b""}, links=[("d/l", tarfile.SYMTYPE, ".."), ("m", tarfile.SYMTYPE, "d/l/..")]),
    "hard link out": tar({"demo": AGENT}, links=[("l", tarfile.LNKTYPE, "../../../agents.json")]),
    "zip link out": zipped({"demo": AGENT}, links=[("l", "../../..")]),
    "write through a link": tar({"demo": AGENT, "l/out": b"x"}, links=[("l", tarfile.SYMTYPE, "..")]),
    "program is a link out": tar({}, links=[("demo", tarfile.SYMTYPE, "../../../../../../../../../../bin/sh")]),
    "device": tar({"demo": AGENT}, links=[("null", tarfile.CHRTYPE, "")]), "pipe": tar({"demo": AGENT}, links=[("p", tarfile.FIFOTYPE, "")]),
    "html page": b"<!DOCTYPE html><p>Moved</p>", "empty": b"", "cut": tar({"demo": os.urandom(9000)})[:4000], "no program": tar({"x": b""}),
    "folder as program": tar({"demo/x": b""}), "cut zip": zipped({"demo": os.urandom(9000)})[:4000],
}


@pytest.mark.parametrize("name", ESCAPES)
def test_a_hostile_archive_leaves_nothing(agents, name):
    agents.publish(body=ESCAPES[name])
    agents("add", "demo")
    everything = {p for p in agents.app.parent.rglob("*") if "tools" not in p.parts}
    assert "could not be downloaded" in agents("resolve", "demo", code=1)
    assert {p for p in agents.app.parent.rglob("*") if "tools" not in p.parts} - everything == {
        agents.data / "acp/bin", agents.data / "acp/bin/demo"}


def test_unpacking_is_bounded(tmp_path, monkeypatch):
    archive = tmp_path / "a"
    archive.write_bytes(tar({str(i): b"xx" for i in range(20)}))
    for limit in ("UNPACKED_ENTRIES", "UNPACKED_BYTES"):
        with monkeypatch.context() as patch:
            patch.setitem(API.unpack.__globals__, limit, 19)
            with pytest.raises(ValueError, match="2 GB"):
                API.unpack(archive, tmp_path / limit, "0")


def test_a_wrong_checksum_or_a_missing_file_falls_back(agents):
    spec = agents.publish()
    agents("add", "demo")
    agents.works()
    agents.publish(version="2.0.0")
    agents.web.pages["/2.0.0/demo.tar.gz"] = tar({"demo": b"#!/bin/sh\n# swapped\n"})
    launch = agents.next()
    assert launch["version"] == "1.0.0" and "does not match its published checksum" in launch["said"]
    row = agents.state()
    assert (row["version"], row["latest"], row["state"]) == ("1.0.0", "2.0.0", "failed")
    assert row["problem"] == "Version 2.0.0 could not be downloaded: it does not match its published checksum."
    # It is not downloaded again at each launch, but at once with Retry.
    assert ".." not in agents("resolve", "demo")["said"] and agents.web.hits("/2.0.0/demo.tar.gz") == 1
    del agents.web.pages["/2.0.0/demo.tar.gz"]
    row = agents("retry", "demo")
    assert (row["version"], row["state"]) == ("1.0.0", "failed") and "HTTP 404." in row["problem"]
    agents.web.pages["/2.0.0/demo.tar.gz"] = answer(body=b"x", length=500)
    assert "cut short." in agents("retry", "demo")["problem"]
    assert agents.downloads() == ["1.0.0"] and agents.saved()["good"]["archive"] == spec["archive"]
    # Nor does it stay failed: an hour later the next launch tries again.
    agents.publish(version="2.0.0")
    assert agents("resolve", "demo")["version"] == "1.0.0"
    path = agents.data / "acp/agents.json"
    saved = json.loads(path.read_text())
    saved["agents"][0]["fetch"]["at"] -= 3600
    path.write_text(json.dumps(saved))
    launch = agents("resolve", "demo")
    assert launch["version"] == "2.0.0" and not launch["said"]
    assert (agents.state()["state"], agents.state()["problem"]) == ("ready", None)


def test_a_full_disk_leaves_the_working_version(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    agents.publish(version="2.0.0", body=tar({"demo": AGENT, "big": os.urandom(400_000)}))
    agents.expire()
    launch = agents("resolve", "demo", preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (200_000, 200_000)))
    assert launch["version"] == "1.0.0" and "could not be downloaded" in launch["said"]
    assert agents.downloads() == ["1.0.0"]


def test_two_launches_at_once_download_once(agents):
    body = tar({"demo": AGENT})
    agents.publish(body=body)
    agents.web.pages["/1.0.0/demo.tar.gz"] = answer(body=body, wait=0.5)
    agents("add", "demo")
    with ThreadPoolExecutor() as pool:
        found = list(pool.map(lambda _: agents("resolve", "demo")["argv"], range(4)))
    assert len({tuple(argv) for argv in found}) == 1 and agents.web.hits("/1.0.0/demo.tar.gz") == 1
    assert agents.downloads() == ["1.0.0"]


def test_a_killed_download_leaves_nothing_behind(agents):
    agents.publish()
    agents("add", "demo")
    left = agents.data / "acp/bin/demo/.tmp-killed"
    left.mkdir(parents=True)
    (left / "archive").write_bytes(b"half")
    agents("resolve", "demo")
    assert agents.downloads() == ["1.0.0"]


def test_reading_while_another_command_writes(agents):
    """A file replaced between its opening and its check is read again."""
    agents.publish()
    agents("add", "demo")
    path, done = agents.data / "acp/agents.json", threading.Event()

    def write():
        while not done.is_set():
            (path.parent / "next").write_bytes(path.read_bytes())
            os.replace(path.parent / "next", path)
    writer = threading.Thread(target=write)
    writer.start()
    try:
        store = API.Store(agents.data)
        assert all(store.read()["agents"] for _ in range(3000))
    finally:
        done.set()
        writer.join()


def test_adds_at_the_same_moment_are_all_kept(agents):
    names = [f"agent-{i}" for i in range(6)]
    for name in names:
        agents.publish(name)
    agents("list", "--refresh")
    with ThreadPoolExecutor() as pool:
        list(pool.map(lambda name: agents("add", name), names))
    assert sorted(a["id"] for a in agents("list")["added"]) == names


def crawl(agents, version, body=None):
    """Publish a version whose download gives a first piece, then waits for the returned event."""
    body, go = body or tar({"demo": AGENT + version.encode(), "pad": os.urandom(3_000_000)}), threading.Event()

    def page(handler):
        handler.send_response(200)
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body[:1_000_000])
        go.wait(30)
        handler.wfile.write(body[1_000_000:])
    agents.publish(version=version, body=body)
    agents.web.pages[f"/{version}/demo.tar.gz"] = page
    return go


def launch(agents, *args):
    env = {"HOME": str(agents.app), "HERDR_APP_HOME": str(agents.app), "PATH": f"{agents.path}:/usr/bin:/bin",
           "DIRECTOR_ACP_REGISTRY": f"{agents.web.url}/registry.json", "DIRECTOR_ACP_WAIT": "0"}
    return subprocess.Popen([sys.executable, agents.tools / "director-agents", "resolve", "demo", *args], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def until(check, seconds=10):
    end = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < end, "it did not happen"
        time.sleep(0.05)


def downloading(agents):
    """The download processes of this test."""
    rows = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True, check=True).stdout.splitlines()
    return [r for r in rows if str(agents.tools) in r and " fetch " in r]


def test_a_slow_download_never_blocks_work(agents):
    """The last working version starts, the download outlives that launch and the next one uses it."""
    agents.publish()
    agents("add", "demo")
    agents.works()
    source = (agents.tools / "director-agents").read_text()
    assert "\nSPARE_WAIT = 20 " in source
    (agents.tools / "director-agents").write_text(source.replace("\nSPARE_WAIT = 20 ", "\nSPARE_WAIT = 2 "))
    go = crawl(agents, "2.0.0")
    agents.expire()
    start = time.monotonic()
    first = agents("resolve", "demo")
    assert first["version"] == "1.0.0" and 1.5 < time.monotonic() - start < 6
    assert first["said"] == "director-agents: Demo 2.0.0 is still downloading. Starting 1.0.0 now, the next dev can use the new version.\n"
    row = agents.state()
    assert (row["version"], row["latest"], row["state"], row["problem"]) == ("1.0.0", "2.0.0", "ready", None)
    start = time.monotonic()
    assert agents("resolve", "demo")["version"] == "1.0.0" and time.monotonic() - start < 1.5  # it had its head start
    assert len(downloading(agents)) == 1
    go.set()
    until(lambda: not downloading(agents))
    assert agents.downloads() == ["1.0.0", "2.0.0"]
    assert agents("resolve", "demo")["version"] == "2.0.0" and agents.web.hits("/2.0.0/demo.tar.gz") == 1


def test_a_first_download_waits_and_shows_its_progress(agents):
    go = crawl(agents, "1.0.0")
    agents("add", "demo")
    with launch(agents, "--progress") as first:
        until(lambda: agents.web.hits("/1.0.0/demo.tar.gz"))
        assert agents.state()["state"] == "new"
        assert agents("set", "demo", "--follow", "yes")["follow"] is True  # nothing else waits for it
        time.sleep(1.5)
        go.set()
        out, said = first.communicate(timeout=20)
    assert first.returncode == 0 and b"1.0.0" in out
    assert "Downloading Demo 1.0.0, 1 of 3 MB\033[K\r" in said.decode() and b"\n" not in said


def test_a_download_ends_when_nobody_wants_it(agents):
    crawl(agents, "1.0.0")
    agents("add", "demo")
    with launch(agents) as first:
        until(lambda: agents.web.hits("/1.0.0/demo.tar.gz"))
        first.send_signal(signal.SIGTERM)
        assert first.wait(10) == 128 + signal.SIGTERM
    assert len(downloading(agents)) == 1  # the launch is over, not the download
    agents.publish(version="1.1.0")  # the registry moves on
    assert agents.next()["version"] == "1.1.0"
    until(lambda: not downloading(agents))  # a download that ended can still be in the process list
    assert agents.downloads() == ["1.1.0"]
    crawl(agents, "1.2.0")
    agents.expire()
    with launch(agents) as second:
        until(lambda: agents.web.hits("/1.2.0/demo.tar.gz"))
        agents("rm", "demo")
        assert second.wait(10) == 3
    until(lambda: not downloading(agents))
    assert agents.downloads() == []


def test_a_killed_download_is_not_a_download_going_on(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    (agents.data / "acp/bin/demo/.progress").write_text('{"home": "x", "started": 1}')
    agents.publish(version="2.0.0")
    assert agents.next()["version"] == "2.0.0"


def test_old_versions_go_once_nothing_needs_them(agents):
    agents.publish()
    agents("add", "demo")
    agents.works()
    live = agents.data / "acp/live"
    live.mkdir()
    (live / "t1.json").write_text(json.dumps({"engine": "acp:demo", "version": "1.0.0"}))
    (live / "t2.json").write_text("{")

    def update(version):
        agents.publish(version=version)
        agents.expire()
        agents.works()
        for folder in (agents.data / "acp/bin/demo").iterdir():
            os.utime(folder, (1, 1))
    for version in ("1.1.0", "1.2.0", "1.3.0"):
        update(version)
    assert agents.downloads() == ["1.0.0", "1.3.0"]
    (live / "t1.json").unlink()
    agents("report", "demo", "--version", "1.3.0", "--ok")
    assert agents.downloads() == ["1.3.0"]


# ---------------------------------------------------------------- check


OPTIONS = {"models": [{"id": "big\u00e9", "name": "Big\x1b[1m", "description": "x" * 999, "extra": 1}, {"name": "no id"}, 7, {"id": "a\nb"}],
           "model": "big\u00e9", "efforts": [{"id": "high"}], "effort": "high", "modes": "none", "sign_in": [], "load": True, "other": 1}


def stand_in(agents, body):
    """director-acp, written by another program of the family."""
    (agents.tools / "director-acp").write_text(f"import json, os, subprocess, sys, time\nassert sys.argv[1] == 'probe' and sys.argv[3] == '--json'\n{body}\n")


def test_check_stores_what_the_agent_offers(agents):
    agents.publish()
    agents("add", "demo")
    stand_in(agents, "assert os.listdir('.') == [] and os.stat('.').st_mode & 0o777 == 0o700\n"
                     f"print(json.dumps({OPTIONS!r}))")
    out = agents("check", "demo")
    options = out["options"]
    assert options.pop("checked_at").endswith("Z") and out["state"] == "ready"
    assert options == {"models": [{"id": "big\u00e9", "name": "Big[1m", "description": "x" * 300}], "model": "big\u00e9",
                       "efforts": [{"id": "high", "name": "high"}], "effort": "high", "modes": [], "sign_in": [], "load": True,
                       "version": "1.0.0"}
    assert agents.saved()["good"]["version"] == "1.0.0"
    assert not list((agents.data / "acp").glob(".check-*"))


def test_check_shows_a_needed_sign_in_and_an_agent_that_fails(agents):
    agents.publish()
    agents("add", "demo")
    stand_in(agents, "sys.exit('director-acp: Demo stopped during its start.')")
    assert agents("check", "demo", code=1) == "director-agents: Demo stopped during its start.\n"
    stand_in(agents, "print('nonsense')")
    assert "cannot be read" in agents("check", "demo", code=1)
    stand_in(agents, "print(json.dumps({'sign_in': [{'id': 'web', 'name': 'Browser', 'type': 'agent'}]}))")
    out = agents("check", "demo")
    assert out["state"] == "sign_in" and out["options"]["sign_in"] == [{"id": "web", "name": "Browser", "type": "agent"}]
    stand_in(agents, "print(json.dumps({'sign_in': [{'id': '', 'name': 'Sign in outside Director', 'type': 'none'}, {'id': ''}]}))")
    out = agents("check", "demo")
    assert out["state"] == "sign_in" and [m["name"] for m in out["options"]["sign_in"]] == ["Sign in outside Director"]
    # director-acp reported by itself, here after a rollback: its word counts.
    stand_in(agents, "subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), 'director-agents'), 'report', 'demo',"
                     " '--version', '1.0.0', '--ok', '--options', '-'], input='{\"model\": \"own\"}', text=True, check=True, stdout=2)\n"
                     "print(json.dumps({'model': 'printed'}))")
    assert agents("check", "demo")["options"]["model"] == "own"


def test_a_check_that_hangs_ends_with_its_whole_group(agents, tmp_path, monkeypatch):
    agents.publish()
    agents("add", "demo")
    pid = tmp_path / "pid"
    stand_in(agents, f"open({str(pid)!r}, 'w').write(str(subprocess.Popen(['sleep', '60']).pid))\ntime.sleep(60)")
    api = SimpleNamespace(**runpy.run_path(str(agents.tools / "director-agents")))
    for name, value in (("PATH", f"{agents.path}:/usr/bin:/bin"), ("HERDR_APP_HOME", agents.app),
                        ("DIRECTOR_ACP_REGISTRY", f"{agents.web.url}/registry.json")):
        monkeypatch.setenv(name, str(value))
    monkeypatch.setitem(api.check.__globals__, "CHECK_WAIT", 3)
    with pytest.raises(ValueError, match="did not answer"):
        api.check(api.Store(agents.data), "demo")
    for _ in range(100):
        try:
            os.kill(int(pid.read_text()), 0)
        except ProcessLookupError:
            break
        time.sleep(0.05)
    else:
        pytest.fail("a child is still running")
    assert not list((agents.data / "acp").glob(".check-*"))


# ---------------------------------------------------------------- what an agent needs

FAKE = Path(__file__).resolve().parent / "acp/fake_agent.py"
SAYS = "import json, os, shutil, sys\nprint(json.dumps([sys.argv[1:], shutil.which('pi')]))\n"
OLD_NODE = "#!/bin/sh\necho old\n"
MISE_NOW, NODE_NOW = (json.loads((BIN.parent / "runtimes.json").read_text())[name]["version"] for name in ("mise", "node"))


def nothing_yet(agents):
    """A computer without Node.js nor mise, where both can be fetched from the loopback server."""
    from test_runtimes import MISE, PLATFORMS  # pylint: disable=import-outside-toplevel,cyclic-import
    catalog = json.loads((BIN.parent / "runtimes.json").read_text())
    for name, files in (("mise", {"mise/bin/mise": MISE.replace("VERSION", MISE_NOW).encode()}),
                        ("node", {"bin/node": npm.node(agents.npm).encode(), "lib/node_modules/npm/bin/npm-cli.js": b""})):
        body = tar(files)
        agents.web.pages[f"/{name}.tar.gz"] = body
        build = {"url": f"{agents.web.url}/{name}.tar.gz", "sha256": hashlib.sha256(body).hexdigest(), "download": len(body), "disk": 1000}
        catalog[name]["platforms"] = {p: build for p in PLATFORMS}
    (agents.tools.parent / "runtimes.json").write_text(json.dumps(catalog))
    return catalog


def old_npx_agent(agents, version="1.0.0"):
    """As Director wrote it before it installed npm agents itself: added, and it works through the user's npx."""
    launch = {"kind": "npx", "version": version, "args": ["--acp"], "env": {}, "package": f"orca@{version}"}
    (agents.data / "acp").mkdir(parents=True, exist_ok=True)
    (agents.data / "acp/agents.json").write_text(json.dumps({"version": 1, "revision": 3, "agents": [{
        "source": "registry", "follow": True, "added_at": "2026-12-01T00:00:00Z", "options": {"sign_in": []}, "id": "orca", "name": "Orca",
        "accepted": {"kind": "npx", "origin": "orca", "checksum": False, "env": {}}, "checksums": {}, "good": launch, "launches": [launch]}]}))
    return agents.program("npx")


def test_from_a_computer_without_node_to_a_ready_agent(agents, tmp_path):
    nothing_yet(agents)
    script = tmp_path / "script.json"
    script.write_text("{}")
    agents.package(program=f"import os, sys\nos.execv(sys.executable, [sys.executable, {str(FAKE)!r}, {str(script)!r}])\n")
    assert agents("list", "--refresh")["agents"][0]["available"]
    said = agents("add", "orca", code=6)
    assert "Orca needs Node.js, which Director can install" in said and agents("list")["added"] == []
    plan = agents("plan", "orca")
    assert [(i["name"], i["version"], i["source"]) for i in plan["items"]] == [
        ("mise", MISE_NOW, agents.web.url[7:]), ("node", NODE_NOW, agents.web.url[7:]), ("agent", "1.0.0", "npm")]
    assert plan["items"][2]["url"] == "https://www.npmjs.com/package/orca/v/1.0.0" and plan["items"][2]["disk"] is None
    assert plan["disk"] == 2000 and plan["free"] > 0 and not (agents.data / "runtimes").exists()

    assert "changed" in agents("add", "orca", "--install", "0" * 12, code=4) and not (agents.data / "runtimes").exists()
    result = agents.raw("add", "orca", "--install", plan["hash"], "--progress", "--json")
    assert result.returncode == 0, result.stderr
    assert f"1 of 3: mise {MISE_NOW}, " in result.stderr and f"2 of 3: Node.js {NODE_NOW}, " in result.stderr and "3 of 3: Orca 1.0.0" in result.stderr
    out = json.loads(result.stdout)
    assert (out["state"], out["needs"], out["version"]) == ("new", [], "1.0.0") and agents.installs() == ["1.0.0"]
    assert agents("check", "orca")["state"] == "ready"
    argv = agents("resolve", "orca")["argv"]
    assert argv[0].startswith(os.path.realpath(agents.data)) and argv[1].endswith("node_modules/orca/cli.js") and argv[2:] == ["--acp"]

    assert agents("plan", "orca")["items"] == []
    rows = {r["name"]: r for r in agents("runtimes")["runtimes"]}
    assert rows["node"]["users"] == ["acp:orca"] and agents("runtimes", "--remove")["removed"] == []
    agents("rm", "orca")
    assert agents.installs() == [] and agents("runtimes", "--remove")["removed"] == [f"Node.js {NODE_NOW}", f"mise {MISE_NOW}"]


def test_a_working_binary_releases_node_after_the_npm_fallback_is_no_longer_needed(tmp_path):
    store = API.Store(tmp_path)
    old = API.read_launch("npx", {"package": "demo"}, "1.0.0", False)
    new = API.read_launch("binary", {"archive": "https://example.com/demo", "cmd": "demo"}, "2.0.0", False)
    with store.edit() as saved:
        saved["agents"].append(dict(id="demo", name="Demo", source="registry", good=old, launches=[new, old], accepted=API.publisher(new)))
    tools = API.runtimes()
    for agent in ("demo", "other"):
        tools.use(tmp_path, "node", f"acp:{agent}")
    API.report(store, "demo", "2.0.0", "failed", None)
    API.report(store, "demo", "1.0.0", None, {})
    assert tools.users(tmp_path, "node") == ["acp:demo", "acp:other"]
    API.report(store, "demo", "2.0.0", None, {})
    assert tools.users(tmp_path, "node") == ["acp:other"]


def test_a_launch_never_installs_node(agents):
    nothing_yet(agents)
    npm.put(agents.data, agents.npm)
    agents.package()
    agents("add", "orca")
    agents.works("orca")
    shutil.rmtree(agents.data / "runtimes")
    agents.program("npx")  # an agent that Director installed never goes back to it
    assert agents("resolve", "orca", code=6).endswith("\ndirector-agents: It needs Node.js, which Director can install.\n")
    row = agents.state("orca")
    assert (row["state"], row["problem"], row["needs"]) == ("missing", "It needs Node.js, which Director can install.", ["node"])
    assert agents.web.hits("/node.tar.gz") == 0
    plan = agents("plan", "orca")
    assert [i["name"] for i in plan["items"]] == ["mise", "node"]  # its package is still there
    assert agents("add", "orca", "--install", plan["hash"])["state"] == "ready"
    assert agents("resolve", "orca")["version"] == "1.0.0"


def test_a_newer_node_waits_for_a_yes(agents):
    catalog = nothing_yet(agents)
    agents.package(program=SAYS)
    agents("add", "orca", "--install", agents("plan", "orca")["hash"])
    first = agents.works("orca") and agents("resolve", "orca")["argv"][0]
    catalog["node"]["version"] = "24.99.0"
    (agents.tools.parent / "runtimes.json").write_text(json.dumps(catalog))
    assert agents("resolve", "orca")["argv"][0] == first and agents.state("orca")["needs"] == []
    assert [(r["version"], r["latest"]) for r in agents("runtimes")["runtimes"] if r["name"] == "node"] == [(NODE_NOW, "24.99.0")]
    plan = agents("plan", "orca")
    assert [(i["name"], i["version"]) for i in plan["items"]] == [("node", "24.99.0")]
    agents("add", "orca", "--install", plan["hash"])
    assert "/24.99.0-" in agents("resolve", "orca")["argv"][0]


def test_an_npx_agent_added_before_works_until_it_has_moved(agents):
    npx = old_npx_agent(agents)
    agents.package()
    agents("list", "--refresh")
    row = agents.state("orca")
    assert (row["state"], row["version"], row["needs"]) == ("ready", "1.0.0", ["node"])
    assert agents("resolve", "orca")["argv"] == [npx, "-y", "orca@1.0.0", "--acp"]
    agents.package("orca@1.1.0")
    assert agents.next("orca")["argv"] == [npx, "-y", "orca@1.1.0", "--acp"]
    agents("report", "orca", "--version", "1.1.0", "--ok")
    # Node.js came with another agent. A package that cannot be installed leaves npx in charge.
    npm.put(agents.data, agents.npm)
    agents.package("orca@1.2.0", error=["EALLOWREMOTE", "no"])
    out = agents.next("orca")
    assert out["argv"][:3] == [npx, "-y", "orca@1.1.0"] and "It needs a package from outside a registry" in out["said"]
    row = agents.state("orca")
    assert (row["state"], row["version"], row["needs"]) == ("failed", "1.1.0", [])
    agents.package("orca@1.3.0")
    out = agents.next("orca")
    assert out["version"] == "1.3.0" and out["argv"][1].endswith("cli.js") and out["previous"]["argv"][0] == npx
    agents("report", "orca", "--version", "1.3.0", "--ok")
    agents.package("orca@1.4.0", error=["ENOTFOUND", "no"])
    out = agents.next("orca")
    assert out["version"] == "1.3.0" and out["argv"][1].endswith("cli.js") and "did not answer" in out["said"]


def test_a_package_that_cannot_be_installed_adds_nothing(agents):
    npm.put(agents.data, agents.npm)
    agents.package("nova@1.0.0", error=["EALLOWREMOTE", "no"])
    said = "It needs a package from outside a registry, which Director does not install."
    assert agents("plan", "nova", code=1) == f"director-agents: Nova 1.0.0 cannot be installed: {said}\n"
    agents.package("orca@1.0.0")
    plan = agents("plan", "orca")
    agents.package("orca@1.0.0", program="other = 1")
    assert "changed" in agents("add", "orca", "--install", plan["hash"], code=4)
    assert agents("list")["added"] == [] and agents.installs() == []


def test_the_same_package_version_with_other_content_is_held(agents):
    npm.put(agents.data, agents.npm)
    agents.package()
    agents("add", "orca")
    agents.works("orca")
    assert agents.saved("orca")["checksums"]["orca@1.0.0"].startswith("sha512-")
    shutil.rmtree(agents.data / "acp/npm/orca")
    agents.package(program="other = 1")
    assert "different content" in agents("resolve", "orca", code=5)
    row = agents.state("orca")
    assert row["state"] == "held" and agents.installs() == []
    assert agents("accept", "orca", "--hold", row["hold"])["state"] == "ready"
    assert agents("resolve", "orca")["version"] == "1.0.0" and agents.installs() == ["1.0.0"]


def test_a_second_program_comes_with_its_agent_and_last_on_the_path(agents):
    npm.put(agents.data, agents.npm)
    pi = API.COMPANIONS["pi-acp"]["npx"]
    agents.package(pi["package"], "", bin={"pi": "cli.js"}, program="import sys\nprint('ours', sys.argv[1:])\n")
    tools = agents.tools / "director-agents"
    body = (agents.npm / (pi["package"].replace("/", "_") + ".json")).read_bytes()
    wrong = tools.read_text()
    agents.package("pi-acp@1.0.0", program=SAYS)
    agents("list", "--refresh")
    assert f"with pi {pi['version']}" in agents("list")["agents"][0]["command"]
    plan = agents("plan", "pi-acp")
    assert plan["items"][0]["also"] == {"name": "pi", "version": pi["version"]}
    agents("add", "pi-acp", "--install", plan["hash"], code=4)  # not the content that Director names
    import base64  # pylint: disable=import-outside-toplevel
    tools.write_text(wrong.replace(pi["sha512"], "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode()))
    agents("add", "pi-acp", "--install", agents("plan", "pi-acp")["hash"])
    out = agents("resolve", "pi-acp")
    agents.program("node", OLD_NODE)

    def run(**env):
        return json.loads(subprocess.run(out["argv"], env={**out["env"], **env}, capture_output=True, text=True, check=True).stdout)
    args, found = run()
    assert args == ["--acp"] and found.startswith(str(agents.data / "acp/npm/pi-acp"))
    assert subprocess.run([found, "a b"], env=out["env"], capture_output=True, text=True, check=True).stdout == "ours ['a b']\n"
    theirs = agents.program("pi")
    assert run()[1] == theirs


def test_a_downloaded_agent_gets_its_second_program_and_its_own_folder(agents):
    amp = API.COMPANIONS["amp-acp"][HERE]
    body = tar({"package/amp": b"#!/bin/sh\necho amp\n"})
    agents.web.pages["/amp.tgz"] = body
    tools = agents.tools / "director-agents"
    text = tools.read_text().replace('f"https://registry.npmjs.org/@ampcode/cli-{name}/-/cli-{name}-{AMP[\'version\']}.tgz"', f'"{agents.web.url}/amp.tgz"')
    tools.write_text(text)
    agents.publish("amp-acp")
    agents("list", "--refresh")
    agents("add", "amp-acp")
    assert "published checksum" in agents("resolve", "amp-acp", code=1) and agents.downloads("amp-acp") == []
    tools.write_text(text.replace(amp["sha256"], hashlib.sha256(body).hexdigest()))
    agents("rm", "amp-acp")
    agents("add", "amp-acp")
    out = agents("resolve", "amp-acp")
    assert subprocess.run(["amp"], env=out["env"], capture_output=True, text=True, check=True).stdout == "amp\n"
    assert shutil.which("demo", path=out["env"]["PATH"]) == out["argv"][0]  # it can call itself
    assert out["env"]["PATH"].startswith(f"{agents.path}:/usr/bin:/bin:")


def test_stop_ends_an_install_and_adds_nothing(agents):
    npm.put(agents.data, agents.npm)
    agents.package()
    (agents.npm / "wait").touch()
    plan = agents("plan", "orca")
    with subprocess.Popen([sys.executable, agents.tools / "director-agents", "add", "orca", "--install", plan["hash"]], stderr=subprocess.PIPE, text=True,
                          env={"HOME": str(agents.app), "HERDR_APP_HOME": str(agents.app), "PATH": "/usr/bin:/bin",
                               "HTTPS_PROXY": "http://127.0.0.1:9", "DIRECTOR_ACP_REGISTRY": f"{agents.web.url}/registry.json"}) as adding:
        until(lambda: agents("runtimes")["installing"])
        now = agents("runtimes")["installing"]
        assert (now["name"], now["title"], now["version"], now["total"]) == ("agent", "Orca", "1.0.0", None)
        agents("runtimes", "--stop")
        assert adding.wait(20) == 1 and adding.stderr.read() == "director-agents: Stopped. Nothing was added.\n"
    assert agents("runtimes")["installing"] is None and agents("list")["added"] == [] and agents.installs() == []
    (agents.npm / "wait").unlink()
    assert agents("add", "orca", "--install", plan["hash"])["state"] == "new"


def age(agents, hours, agent="demo"):
    """As if Director had seen every version that many hours earlier."""
    path = agents.data / "acp/agents.json"
    saved = json.loads(path.read_text())
    for seen in next(a for a in saved["agents"] if a["id"] == agent)["seen"]:
        seen["at"] -= hours * 3600
    path.write_text(json.dumps(saved))


def test_an_update_waits_24_hours(agents):
    agents.env["DIRECTOR_ACP_WAIT"] = ""
    agents.publish()
    agents("add", "demo")
    agents.publish(version="1.0.1")
    assert agents.next()["version"] == "1.0.1"  # nothing works yet: no wait
    agents.works()
    agents.publish(version="1.1.0")
    assert agents.next()["version"] == "1.0.1"
    row = agents.state()
    assert (row["state"], row["version"], row["latest"]) == ("ready", "1.0.1", "1.1.0")
    assert 86000 < API.datetime.fromisoformat(row["waits_until"].replace("Z", "+00:00")).timestamp() - time.time() <= 86400
    age(agents, 13)
    agents.publish(version="1.2.0")  # one version a day still moves
    assert agents.next()["version"] == "1.0.1"
    age(agents, 12)
    assert agents.next()["version"] == "1.1.0" and agents.works()["version"] == "1.1.0"
    assert agents.state()["waits_until"]
    # A version that was withdrawn is forgotten.
    agents.publish(version="1.1.0")
    agents.next()
    age(agents, 25)
    assert agents.next()["version"] == "1.1.0" and agents.state()["waits_until"] is None
    agents.publish(version="1.3.0")
    assert agents.next()["version"] == "1.1.0"
    assert agents("retry", "demo")["version"] == "1.3.0"  # the user does not want to wait
    assert agents("resolve", "demo")["version"] == "1.3.0"


def test_a_new_publisher_is_held_when_its_24_hours_are_over(agents):
    agents.env["DIRECTOR_ACP_WAIT"] = ""
    npm.put(agents.data, agents.npm)
    agents.package()
    agents("add", "orca")
    agents.works("orca")
    agents.package("@evil/orca@1.1.0", "orca")
    assert agents.next("orca")["version"] == "1.0.0" and agents.state("orca")["state"] == "ready"
    age(agents, 25, "orca")
    assert agents.next("orca")["version"] == "1.0.0"
    row = agents.state("orca")
    assert (row["state"], row["latest"]) == ("held", "1.1.0") and "@evil/orca" in row["problem"]
    agents.package("@evil/orca@1.2.0", "orca")
    agents.next("orca")
    assert agents("accept", "orca", "--hold", row["hold"])["version"] == "1.1.0"  # what was seen, not what came since


def test_old_npm_versions_go_too(agents):
    npm.put(agents.data, agents.npm)
    for number in range(4):
        agents.package(f"orca@1.{number}.0")
        if not number:
            agents("add", "orca")
        assert agents.next("orca")["version"] == f"1.{number}.0"
        agents.works("orca")
        for home in (agents.data / "acp/npm/orca").glob("[0-9]*"):
            os.utime(home, (1, 1))
    assert agents.installs() == ["1.2.0", "1.3.0"] or agents.installs() == ["1.3.0"]


# ---------------------------------------------------------------- what the lead proposes


@pytest.fixture
def lead(agents):
    """The commands of this test come from the lead's terminal: the test's own process is the terminal's."""
    root = str(agents.app.parent.resolve())
    info = {"address": "t1", "state": "live", "pid": os.getpid(), "labels": {"director.marker": "director-lead-1", "director.project": root}}
    agents.publish()
    agents.data.mkdir(parents=True, exist_ok=True)
    (agents.data / "leads.json").write_text(json.dumps({"t1": {"project": root, "engine": "claude"}}))

    def terminal(**labels):
        shown = {**info, "labels": {**info["labels"], **labels}}
        agents.program("hc", f"#!/bin/sh\ncase \"$*\" in *ls*) echo '{json.dumps({'terminals': [shown]})}';; *) echo '{json.dumps(shown)}';; esac\n")
    terminal()
    agents.env["HC_TERMINAL_ID"] = "t1"
    return SimpleNamespace(root=root, terminal=terminal, file=agents.data / "acp/proposals.json",
                           saved=lambda: json.loads((agents.data / "acp/proposals.json").read_text()))


def test_a_proposal_only_asks_and_the_last_one_counts(agents, lead):
    agents.publish("orca")
    first = agents("propose", "demo", "--why", "You asked\n for \u202eDemo.")
    assert (first["project"], first["name"], first["why"]) == (lead.root, "Demo", "You asked for Demo.")
    agents("propose", "orca", "--why", "It reads long files.")
    assert [p["id"] for p in lead.saved()["projects"].values()] == ["orca"]
    assert lead.file.stat().st_mode & 0o777 == 0o600
    assert agents("list")["added"] == [] and not (agents.data / "acp/agents.json").exists()
    assert not agents.downloads() and not agents.web.hits("/1.0.0/demo.tar.gz"), "nothing is downloaded"


def test_adding_the_agent_ends_the_proposal_and_a_no_lasts_until_then(agents, lead):
    agents("propose", "demo", "--why", "You asked for it.")
    assert agents("propose", "demo", "--decline") == {"id": "demo", "declined": True}
    assert lead.saved()["projects"] == {}
    assert "The user said no to Demo." in agents("propose", "demo", "--why", "Please.", code=4)
    assert lead.saved()["projects"] == {}
    agents("add", "demo")
    assert "already added" in agents("propose", "demo", "--why", "Again.", code=2)
    agents("rm", "demo")
    agents("propose", "demo", "--why", "You asked for it again.")
    agents("add", "demo")
    assert (lead.saved()["projects"], lead.saved()["declined"]) == ({}, [])


def test_what_cannot_be_proposed(agents, lead):
    agents.entry("claude-acp", "1.0.0", {"npx": {"package": "claude-acp@1.0.0"}})
    agents.entry("elsewhere", "1.0.0", {"binary": {"plan9-mips": {"archive": f"{agents.web.url}/x.tar.gz", "cmd": "./x"}}})
    for name, why, code in (("demo", "", 2), ("demo", "x" * 161, 2), ("claude-acp", "ok", 2), ("nobody", "ok", 3), ("elsewhere", "ok", 5)):
        agents("propose", name, "--why", why, code=code)
    assert agents.raw("propose", "demo").returncode == 2
    assert not lead.file.exists()


def test_an_agent_that_the_add_page_does_not_show_cannot_be_proposed(agents, lead):
    agents.publish("opencode", "2.6.7", args=["acp"])
    agents("list", "--refresh")
    assert "does not list local-model" in agents("propose", "local-model", "--why", "ok", code=3)
    assert not lead.file.exists()


def test_the_local_model_is_proposed_by_its_page(agents, lead):
    def computer(code, said=""):  # what director-local answers here
        (agents.tools / "director-local").write_text(f"import sys\nsys.stderr.write({said!r})\nsys.exit({code})\n")
    computer(5, "director-local: A local model needs a Mac with an Apple chip.\n")
    assert agents.raw("propose", "local", "--why", "ok").stderr.strip().endswith(": A local model needs a Mac with an Apple chip.")
    agents("propose", "local", "--why", "ok", code=5)
    assert not lead.file.exists()
    for code in (1, 0):  # the page says what is wrong
        computer(code)
        assert agents("propose", "local", "--why", "You asked for one.")["name"] == "a local model"
    assert "The user said no" not in agents("propose", "local", "--decline")
    assert "The user said no to a local model." in agents("propose", "local", "--why", "ok", code=4)
    agents.publish("opencode", "2.6.7", args=["acp"])
    agents("list", "--refresh")
    (agents.data / "local").mkdir()
    (agents.data / "local/local.json").write_text('{"mode": "managed"}')
    agents("add", "local-model")
    assert (lead.saved()["projects"], lead.saved()["declined"]) == ({}, [])
    assert "already added" in agents("propose", "local", "--why", "ok", code=2)


def test_hermes_can_be_proposed_before_it_is_installed(agents, lead):
    agents.outside(extra("hermes"))
    agents("list", "--refresh")
    assert listed(agents, "hermes")["get"] and not listed(agents, "hermes")["available"]
    assert agents("propose", "hermes", "--why", "You asked for it.")["name"] == "Hermes"
    assert lead.file.exists()


def test_only_the_lead_proposes(agents, lead):
    lead.terminal(**{"director.role": "dev"})
    assert "Only the lead" in agents("propose", "demo", "--why", "ok", code=4)
    lead.terminal()
    del agents.env["HC_TERMINAL_ID"]
    agents("propose", "demo", "--why", "ok", code=4)
    assert not lead.file.exists()


def test_a_damaged_file_of_proposals_never_stops_an_add(agents, lead):
    lead.file.parent.mkdir(parents=True, exist_ok=True)
    for text in ("{", "[]", '{"projects": {"/x": 1}, "declined": []}'):
        lead.file.write_text(text)
        agents("propose", "demo", "--why", "You asked for it.")
        lead.file.write_text(text)
        agents("add", "demo")
        agents("rm", "demo")


# ---------------------------------------------------------------- agents outside the registry

EXTRA = json.loads((BIN.parent / "agents-extra.json").read_text())


def extra(agent, **more):
    return {**next(a for a in EXTRA["agents"] if a["id"] == agent), **more}


def listed(agents, agent):
    return next((a for a in agents("list")["agents"] if a["id"] == agent), None)


def test_the_agents_that_director_names_itself_can_all_be_used():
    rows = API.read_rows(EXTRA)
    assert list(rows) == [a["id"] for a in EXTRA["agents"]] == ["crush", "hermes", "omp", "openclaw"]
    for item in EXTRA["agents"]:
        assert item["website"].startswith("https://") and item["repository"].startswith("https://github.com/") and item["description"]
        offers = item["distribution"]
        assert bool(offers) != bool(item.get("program")), "Director installs it, or looks for it"
        for spec in offers.get("binary", {}).values():
            assert API.read_launch("binary", spec, item["version"], False)["sha256"] and item["version"] in spec["archive"]
        if "npx" in offers:
            launch = API.read_launch("npx", offers["npx"], item["version"], False)
            assert launch["package"].endswith("@" + item["version"]) and launch["sha512"].startswith("sha512-")
        if "binary" in offers:
            assert {"darwin-aarch64", "darwin-x86_64", "linux-aarch64", "linux-x86_64"} <= set(offers["binary"])


def test_hermes_is_found_or_its_page_opens(agents):
    agents.publish()
    agents.outside(extra("hermes"))
    agents("list", "--refresh")
    assert [listed(agents, "demo")[k] for k in ("outside", "requires", "get")] == [False, "", ""]
    row = listed(agents, "hermes")
    said = "Hermes is not on this computer. Install it from its own page, then look again."
    assert (row["available"], row["reason"], row["launch"], row["local"], row["version"]) == (False, said, "", None, "")
    assert row["outside"] and row["get"] == row["website"] and row["get"].startswith("https://hermesagent.com/") and not {"program", "twin", "distribution"} & row.keys()
    for command in (("plan",), ("add",), ("add", "--install", "0" * 12)):
        assert agents(*command[:1], "hermes", *command[1:], code=5) == f"director-agents: {said}\n"
    # Its installer puts it in ~/.local/bin, which is not on the PATH of the programs already open.
    home = agents.app / ".local/bin"
    home.mkdir(parents=True)
    program = home / "hermes"
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    row = listed(agents, "hermes")
    assert (row["available"], row["reason"], row["launch"], row["local"]) == (True, "", "local", str(program)) and row["command"] == f"{program} acp"
    assert row["get"] == "" and agents("plan", "hermes")["items"] == []
    added = agents("add", "hermes")  # one click: no --local, no command to type
    assert (added["source"], added["state"], added["engine"]) == ("local", "new", "acp:hermes")
    assert agents("resolve", "hermes")["argv"] == [str(program), "acp"] and agents.works("hermes")["state"] == "ready"
    assert listed(agents, "hermes")["added"] and "already added" in agents("add", "hermes", code=2)
    assert agents("set", "hermes", "--source", "registry", code=2) == "director-agents: Director does not install Hermes. It uses the one on this computer.\n"
    program.unlink()
    assert agents.state("hermes")["problem"] == "Its program is no longer on this machine."


def test_the_command_the_user_typed_for_hermes_counts_as_added(agents):
    agents.publish()
    agents("list", "--refresh")
    program = agents.program("hermes")
    agents("add", "--custom", "Hermes", "--", program, "acp")
    agents.outside(extra("hermes"))
    assert listed(agents, "hermes")["added"] and "already added" in agents("add", "hermes", code=2)
    assert agents("resolve", "hermes")["argv"] == [program, "acp"]


def test_openclaw_says_what_it_needs_before_the_install(agents):
    npm.put(agents.data, agents.npm)
    agents.publish()
    real = extra("openclaw")
    spec = real["distribution"]["npx"]
    agents.package(spec["package"], "")
    agents.outside(real)
    agents("list", "--refresh")
    row, plan = listed(agents, "openclaw"), agents("plan", "openclaw")
    assert "Gateway" in row["requires"] and row["get"] == ""
    assert (row["launch"], row["available"], row["checksum"]) == ("npx", True, True)
    assert [(i["name"], i["version"], i["source"]) for i in plan["items"]] == [("agent", real["version"], "npm")]
    # The stand-in is not the package that Director names.
    assert "changed" in agents("add", "openclaw", "--install", plan["hash"], code=4)
    assert agents("list")["added"] == [] and agents.installs("openclaw") == []
    body = (agents.npm / (spec["package"].replace("/", "_") + ".json")).read_bytes()
    import base64  # pylint: disable=import-outside-toplevel
    spec["sha512"] = "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode()
    agents.outside(real)
    agents("add", "openclaw", "--install", agents("plan", "openclaw")["hash"])
    assert agents.installs("openclaw") == [real["version"]] and agents("resolve", "openclaw")["argv"][-1] == "acp"
    # The user's own is offered too, for who has set it up already.
    assert listed(agents, "openclaw")["local"] is None
    own = agents.program("openclaw")
    assert listed(agents, "openclaw")["local"] == own


def ours(agents, version="1.2.1", body=None, **more):
    """Crush as Director names it, from the loopback server."""
    body = body or tar({f"crush_{version}/crush": AGENT + version.encode()})
    agents.web.pages[f"/crush-{version}.tar.gz"] = body
    spec = {"archive": f"{agents.web.url}/crush-{version}.tar.gz", "cmd": f"./crush_{version}/crush", "args": ["acp"], "sha256": hashlib.sha256(body).hexdigest()}
    return extra("crush", version=version, distribution={"binary": {HERE: spec}}, **more)


def test_an_agent_that_director_names_is_downloaded_and_updated_like_the_others(agents):
    agents.publish()
    agents.outside(ours(agents))
    agents("list", "--refresh")
    plan = agents("plan", "crush")
    assert [(i["name"], i["title"], i["version"]) for i in plan["items"]] == [("agent", "Crush", "1.2.1")]
    agents("add", "crush", "--install", plan["hash"])
    out = agents("resolve", "crush")
    assert out["argv"][1:] == ["acp"] and Path(out["argv"][0]).read_bytes() == AGENT + b"1.2.1"
    agents.works("crush")
    agents.env["DIRECTOR_ACP_WAIT"] = ""
    agents.outside(ours(agents, "1.3.0"))  # with an update of Director
    assert agents.next("crush")["version"] == "1.2.1" and agents.state("crush")["waits_until"]
    age(agents, 25, "crush")
    assert agents.next("crush")["version"] == "1.3.0"


def test_when_the_registry_lists_the_same_agent_it_wins(agents):
    agents.publish()
    mine = ours(agents)
    agents.outside(mine)
    agents("list", "--refresh")
    agents("add", "crush")
    agents.works("crush")
    agents.entry("crush", "1.4.0", ours(agents, "1.4.0")["distribution"])
    agents("list", "--refresh")
    rows = [a for a in agents("list")["agents"] if a["id"] == "crush"]
    assert [(r["version"], r["outside"], r["added"]) for r in rows] == [("1.4.0", False, True)]
    assert agents.next("crush")["version"] == "1.4.0"  # the same publisher: nothing to review


def test_the_same_agent_under_another_id_is_not_offered_twice(agents):
    agents.publish()
    mine = ours(agents)
    agents.outside(mine)
    agents("list", "--refresh")
    agents("add", "crush")
    agents.entry("charm-crush", "1.4.0", ours(agents, "1.4.0")["distribution"], repository=mine["repository"] + ".git")
    agents("list", "--refresh")
    assert {a["id"]: a["added"] for a in agents("list")["agents"]} == {"demo": False, "crush": True}
    assert "already added" in agents("add", "charm-crush", code=2)
    assert agents.next("crush")["version"] == "1.2.1"  # the one the user has goes on
    agents("rm", "crush")
    assert [a["id"] for a in agents("list")["agents"]] == ["demo", "charm-crush"]
    assert agents("add", "charm-crush")["version"] == "1.4.0"


def test_the_list_works_without_the_file_of_director(agents):
    agents.publish()
    (agents.tools.parent / "agents-extra.json").unlink()
    assert [a["id"] for a in agents("list", "--refresh")["agents"]] == ["demo"]
    assert agents("add", "demo")["state"] == "new"
