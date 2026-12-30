"""Tests of mods/director/runtimes.py with a stand-in mise and Node.js on a loopback server. Nothing real is downloaded."""
import hashlib
import json
import os
import runpy
import shutil
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from test_acp_catalog import Web, tar

MOD = Path(__file__).resolve().parents[1] / "mods/director"
PLATFORMS = {"macos-arm64", "macos-x64", "linux-x64", "linux-arm64", "linux-x64-musl", "linux-arm64-musl"}
# What Director relies on in mise: it obeys the lock file, and unpacks into its data folder. It also notes what it was given.
MISE = f"""#!{sys.executable}
import hashlib, io, json, os, re, sys, tarfile, urllib.request
from pathlib import Path
if sys.argv[1] == "--version":
    sys.exit(print("VERSION macos-arm64 (2026-12-26)"))
data, lock = Path(os.environ["MISE_DATA_DIR"]), Path("mise.lock").read_text()
name, version = sys.argv[2].rsplit("@", 1)
try:
    body = urllib.request.build_opener(urllib.request.ProxyHandler({{}})).open(re.search(r'url = "(.*)"', lock)[1]).read()
except OSError as exc:
    sys.exit(f"mise ERROR Failed to install core:node: error sending request for url: {{exc}}\\nmise ERROR Version: 1")
if hashlib.sha256(body).hexdigest() != re.search(r'"sha256:(.*)"', lock)[1]:
    sys.exit("mise ERROR Failed to install core:node: Checksum mismatch for file x:\\nExpected: a\\nActual: b")
home = data / "installs" / name / version
tarfile.open(fileobj=io.BytesIO(body)).extractall(home)
(home.parent / "latest").symlink_to(home)
(home / "given.json").write_text(json.dumps({{"env": dict(os.environ), "cwd": os.getcwd(), "argv": sys.argv[1:], "mise": sys.argv[0]}}))
"""


class Runtimes:
    """The module on a private data folder, with its own runtimes.json."""

    def __init__(self, tmp, monkeypatch):
        self.tmp, self.data, self.web, self.monkeypatch = tmp, tmp / "data", Web(), monkeypatch
        self.mod = tmp / "mod"
        (self.mod / "bin").mkdir(parents=True)
        for name in ("runtimes.py", "net.py", "cached.py", "bin/director-agents", "bin/director-ticket"):
            shutil.copy(MOD / name, self.mod / name)
        (tmp / "path").mkdir()
        monkeypatch.setenv("PATH", f"{tmp / 'path'}:/usr/bin:/bin")
        self.catalog = {"mise": {"title": "mise", "oldest": "2026.12.0", "program": "mise/bin/mise"},
                        "node": {"title": "Node.js", "backend": "core:node", "program": "bin/node"}}
        self.publish("mise", "2026.12.19", {"mise/bin/mise": MISE.replace("VERSION", "2026.12.19").encode()})
        self.publish("node", "24.0.0", {"bin/node": b"#!/bin/sh\necho v24.0.0\n"})

    def publish(self, name, version, files, **more):
        body = tar(files)
        path = f"/{name}-{version}.tar.gz"
        self.web.pages[path] = body
        build = {"url": self.web.url + path, "sha256": hashlib.sha256(body).hexdigest(), "download": len(body), "disk": 1000, **more}
        self.catalog[name].update(version=version, platforms={p: build for p in PLATFORMS})
        (self.mod / "runtimes.json").write_text(json.dumps(self.catalog))
        self.load()

    def load(self):
        """The module as a new process sees it."""
        self.api = SimpleNamespace(**runpy.run_path(str(self.mod / "runtimes.py")))

    def users_mise(self, version):
        path = self.tmp / "path/mise"
        path.write_text(MISE.replace("VERSION", version))
        path.chmod(0o755)
        self.load()
        return str(path)

    def install(self, names=("node",), **more):
        self.api.install(self.data, list(names), self.api.plan(self.data, list(names))["hash"], **more)
        return self.api.where(self.data)

    def titles(self):
        return [item["title"] for item in self.api.plan(self.data, ["node"])["items"]]

    def left(self):
        folder = self.data / "runtimes"
        return sorted(p.name for p in folder.iterdir()) if folder.exists() else []

    def slow(self, path="/node-24.0.0.tar.gz"):
        """This download stops in the middle until the returned event is set."""
        body, go, seen = self.web.pages[path], threading.Event(), threading.Event()

        def page(handler):
            handler.send_response(200)
            handler.send_header("Content-Length", str(len(body)))
            handler.end_headers()
            handler.wfile.write(body[:20])
            handler.wfile.flush()
            seen.set()
            go.wait(20)
            handler.wfile.write(body[20:])
        self.web.pages[path] = page
        return go, seen

    def process(self):
        """An install in a process of its own."""
        code = ("import runpy, sys\nfrom pathlib import Path\napi = runpy.run_path(sys.argv[1])\ndata = Path(sys.argv[2])\n"
                "try: api['install'](data, ['node'], api['plan'](data, ['node'])['hash'])\nexcept ValueError as exc: sys.exit(str(exc))")
        return subprocess.Popen([sys.executable, "-B", "-c", code, self.mod / "runtimes.py", self.data], stderr=subprocess.PIPE, text=True)


@pytest.fixture
def runtimes(tmp_path, monkeypatch):
    made = Runtimes(tmp_path, monkeypatch)
    yield made
    made.web.server.shutdown()
    made.web.server.server_close()


def test_the_real_list_is_complete():
    real = json.loads((MOD / "runtimes.json").read_text())
    for name, entry in real.items():
        # llama.cpp has no build for Intel Macs nor for Linux with musl.
        assert set(entry["platforms"]) == ({"macos-arm64", "linux-x64", "linux-arm64"} if name == "llama.cpp" else PLATFORMS)
        for build in entry["platforms"].values():
            assert build["url"].startswith("https://") and entry["version"] in build["url"], name
            assert len(build["sha256"]) == 64 and int(build["sha256"], 16)
            assert 10e6 < build["download"] < build["disk"] < 1e9
    assert len({b["sha256"] for e in real.values() for b in e["platforms"].values()}) == 15


def test_a_plan_says_the_cost_and_changes_nothing(runtimes):
    plan = runtimes.api.plan(runtimes.data, ["node"])
    assert [(i["name"], i["title"], i["version"], i["source"]) for i in plan["items"]] == [
        ("mise", "mise", "2026.12.19", runtimes.web.url[7:]), ("node", "Node.js", "24.0.0", runtimes.web.url[7:])]
    assert plan["disk"] == 2000 and plan["download"] == sum(i["download"] for i in plan["items"]) and plan["free"] > 0
    assert not runtimes.data.exists() and not runtimes.web.seen
    assert runtimes.api.where(runtimes.data) is None


def test_install_then_start_without_anything(runtimes):
    seen = []
    node = runtimes.install(show=seen.append)
    assert subprocess.check_output([node], env={}, text=True) == "v24.0.0\n"
    assert [s["name"] for s in seen][0] == "mise" and seen[-1]["name"] == "node" and seen[-1]["done"] == seen[-1]["total"]
    assert runtimes.left() == ["mise", "node"] and (runtimes.data / "runtimes").stat().st_mode & 0o777 == 0o700
    runtimes.web.server.shutdown()
    assert runtimes.titles() == [] and runtimes.install() == node


def test_nothing_of_the_user_or_of_a_project_reaches_mise(runtimes, tmp_path, monkeypatch):
    for name in ("MISE_NODE_MIRROR_URL", "MISE_ENV", "NODE_OPTIONS", "NPM_CONFIG_REGISTRY", "SECRET"):
        monkeypatch.setenv(name, "http://elsewhere")
    monkeypatch.setenv("NO_PROXY", "example.com")
    given = json.loads((runtimes.install().parents[1] / "given.json").read_text())
    env = given["env"]
    assert "http://elsewhere" not in env.values() and env["NO_PROXY"] == "example.com" and env["PATH"] == "/usr/bin:/bin"
    inside = str((runtimes.data / "runtimes").resolve()) + "/.tmp-"
    assert given["cwd"].startswith(inside) and given["argv"] == ["install", "node@24.0.0"]
    for name, value in env.items():
        if name == "HOME" or name.startswith("MISE_") and name.endswith(("_DIR", "_PATHS")):
            assert os.path.realpath(value).startswith(inside), name


@pytest.mark.parametrize("version, kept", [("2026.12.0", True), ("2027.1.3", True), ("2026.11.16", False), ("unknown", False)])
def test_the_users_mise_serves_only_when_recent(runtimes, version, kept):
    path = runtimes.users_mise(version)
    assert runtimes.titles() == (["Node.js"] if kept else ["mise", "Node.js"])
    given = json.loads((runtimes.install().parents[1] / "given.json").read_text())
    assert (given["mise"] == path) is kept and ("mise" in runtimes.left()) is not kept


@pytest.mark.parametrize("name, title", [("mise", "mise"), ("node", "Node.js")])
def test_a_wrong_checksum_is_refused(runtimes, name, title):
    runtimes.web.pages[f"/{name}-{runtimes.catalog[name]['version']}.tar.gz"] = tar({"other": b"x"})
    with pytest.raises(ValueError, match=f"^The download of {title} is not the one Director expects. It was deleted.$"):
        runtimes.install()
    assert name not in runtimes.left() and not [p for p in runtimes.left() if p.startswith(".")]


@pytest.mark.parametrize("name, title", [("mise", "mise"), ("node", "Node.js")])
def test_no_answer_is_one_sentence_and_the_next_try_goes_on(runtimes, name, title):
    path = f"/{name}-{runtimes.catalog[name]['version']}.tar.gz"
    body, plan = runtimes.web.pages.pop(path), runtimes.api.plan(runtimes.data, ["node"])
    with pytest.raises(ValueError, match=f"^{title} could not be downloaded from 127.0.0.1:.*Check the connection"):
        runtimes.api.install(runtimes.data, ["node"], plan["hash"])
    assert runtimes.left() == (["mise"] if name == "node" else [])
    runtimes.web.pages[path] = body
    runtimes.api.install(runtimes.data, ["node"], plan["hash"])  # what the user accepted still counts
    assert runtimes.web.hits("/mise-2026.12.19.tar.gz") == (1 if name == "node" else 2) and runtimes.api.where(runtimes.data)


def test_only_what_was_accepted(runtimes):
    plan = runtimes.api.plan(runtimes.data, ["node"])
    runtimes.publish("node", "24.1.0", {"bin/node": b"other"})
    with pytest.raises(ValueError, match="changed"):
        runtimes.api.install(runtimes.data, ["node"], plan["hash"])
    assert not runtimes.data.exists()


def test_a_full_disk_is_said_before_the_download(runtimes):
    runtimes.publish("node", "24.0.0", {"bin/node": b"x"}, disk=10**18)
    with pytest.raises(ValueError, match=r"^It needs 1000000000000 MB, \d+ MB are free.$"):
        runtimes.install()
    assert not runtimes.web.seen


def test_no_runtime_for_this_machine(runtimes):
    runtimes.catalog["node"]["platforms"] = {}
    (runtimes.mod / "runtimes.json").write_text(json.dumps(runtimes.catalog))
    runtimes.load()
    with pytest.raises(ValueError, match="There is no Node.js for this machine"):
        runtimes.api.plan(runtimes.data, ["node"])
    assert runtimes.api.where(runtimes.data) is None


def test_two_processes_install_once(runtimes):
    go, seen = runtimes.slow()
    both = [runtimes.process(), runtimes.process()]
    assert seen.wait(20)
    now = runtimes.api.progress(runtimes.data)
    assert (now["title"], now["version"]) == ("Node.js", "24.0.0")
    with pytest.raises(ValueError, match="An install is going on"):
        runtimes.api.remove(runtimes.data)
    time.sleep(0.5)
    go.set()
    assert [p.communicate(timeout=30)[1] for p in both] == ["", ""]
    assert runtimes.web.hits("/node-24.0.0.tar.gz") == runtimes.web.hits("/mise-2026.12.19.tar.gz") == 1
    assert runtimes.left() == ["mise", "node"] and runtimes.api.progress(runtimes.data) is None


@pytest.mark.parametrize("path, left", [("/mise-2026.12.19.tar.gz", []), ("/node-24.0.0.tar.gz", ["mise"])])
def test_stop_leaves_only_finished_parts(runtimes, path, left):
    go, seen = runtimes.slow(path)
    process = runtimes.process()
    assert seen.wait(20)
    runtimes.api.stop(runtimes.data)
    assert process.communicate(timeout=20)[1].strip() == "Stopped."
    assert runtimes.left() == left
    go.set()


def test_a_killed_install_is_cleaned_by_the_next(runtimes):
    go, seen = runtimes.slow()
    process = runtimes.process()
    assert seen.wait(20)
    process.send_signal(signal.SIGKILL)
    process.communicate()
    assert any(p.startswith(".tmp-") for p in runtimes.left())
    go.set()
    assert runtimes.install().is_file()
    assert runtimes.left() == ["mise", "node"]


def test_a_newer_version_waits_for_a_yes_and_keeps_the_one_before(runtimes):
    first = runtimes.install()
    before = first
    for minor in (1, 2):
        runtimes.publish("node", f"24.{minor}.0", {"bin/node": b"new %d" % minor})
        assert runtimes.api.where(runtimes.data) == before and runtimes.titles() == ["Node.js"]
        before = runtimes.install()
        assert before.read_bytes() == b"new %d" % minor
    assert [(r["version"], r["latest"]) for r in runtimes.api.listing(runtimes.data) if r["name"] == "node"] == [
        ("24.2.0", "24.2.0"), ("24.1.0", "24.2.0")]
    assert not first.exists()


def test_the_program_can_differ_between_platforms(runtimes):
    del runtimes.catalog["node"]["program"]
    runtimes.publish("node", "24.0.0", {"here/node": b"x"}, program="here/node")
    assert runtimes.install().parts[-2:] == ("here", "node")
    assert [r["name"] for r in runtimes.api.listing(runtimes.data)] == ["mise", "node"]


def test_users_and_removal(runtimes):
    api, data = runtimes.api, runtimes.data
    assert api.listing(data) == [] and api.remove(data) == []
    runtimes.install()
    api.use(data, "node", "acp:qwen-code")
    api.use(data, "node", "acp:qwen-code")
    rows = {r["name"]: r for r in api.listing(data)}
    assert rows["node"]["users"] == ["acp:qwen-code"] and rows["mise"]["users"] == ["node"] and rows["node"]["disk"] > 0
    assert api.remove(data) == []
    with pytest.raises(ValueError):
        api.use(data, "node", "../../escape")
    api.release(data, "acp:qwen-code")
    assert api.remove(data) == ["Node.js 24.0.0", "mise 2026.12.19"]
    assert api.listing(data) == [] and api.where(data) is None


def test_one_program_goes_alone_and_takes_mise_when_it_is_the_last(runtimes):
    runtimes.catalog["llama.cpp"] = {"title": "llama.cpp", "backend": "core:llama", "program": "llama-server"}
    runtimes.publish("llama.cpp", "1.0.0", {"llama-server": b"#!/bin/sh\n"})
    api, data = runtimes.api, runtimes.data
    for name in ("node", "llama.cpp"):
        api.install(data, [name], api.plan(data, [name])["hash"])
    api.use(data, "llama.cpp", "local-model")
    assert api.remove(data, "llama.cpp") == []
    api.release(data, "local-model")
    assert api.remove(data, "llama.cpp") == ["llama.cpp 1.0.0"]  # Node.js has no user either, and it is not asked for
    assert api.where(data) and api.remove(data, "node") == ["Node.js 24.0.0", "mise 2026.12.19"]


def test_removal_spares_a_program_that_runs(runtimes):
    runtimes.publish("node", "24.0.0", {"bin/node": b"#!/bin/sh\nread wait\n"})
    node = runtimes.install()
    with subprocess.Popen([node], stdin=subprocess.PIPE) as agent:
        assert runtimes.api.remove(runtimes.data) == []
        agent.stdin.close()
    assert runtimes.api.remove(runtimes.data) == ["Node.js 24.0.0", "mise 2026.12.19"]
