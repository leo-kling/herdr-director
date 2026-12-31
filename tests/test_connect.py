"""Tests of bin/director-connect against fakes on loopback. Secrets go to files or to a fake `security`, never to the real Keychain."""
import base64
import errno
import io
import hashlib
import hmac
import json
import os
import runpy
import shutil
import signal
import socket
import ssl
import stat
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "acp"))
from registry import certificate  # noqa: E402  pylint: disable=wrong-import-position

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"
API = SimpleNamespace(**runpy.run_path(str(BIN / "director-connect")))
PG = API.load("../connect/postgres.py")
KEY = "s3cret-value-0123456789"


class Web:
    """Answers each (method, path) with what a test gives, and keeps every request."""

    def __init__(self):
        self.pages, self.seen = {}, []
        web = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def answer(self):
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                web.seen.append(SimpleNamespace(method=self.command, path=self.path, headers=self.headers, body=body))
                page = web.pages.get((self.command, self.path), web.pages.get(self.path, (404, {}, b'{"message": "not found"}')))
                status, headers, text = page(web.seen[-1]) if callable(page) else page
                text = text if isinstance(text, bytes) else json.dumps(text).encode()
                self.send_response(status)
                for name, value in {"Content-Type": "application/json", "Content-Length": str(len(text)), **headers}.items():
                    self.send_header(name, value)
                self.end_headers()
                try:
                    self.wfile.write(text)
                except OSError:
                    pass

            do_GET = do_POST = do_DELETE = do_PUT = do_PATCH = answer  # noqa: N815

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()


class Connect:
    def __init__(self, tmp):
        self.home, self.data, self.project = tmp / "home", tmp / "home/app/data/director", tmp / "acme-shop"
        self.home.mkdir()
        self.project.mkdir()
        self.web, self.env, self.said = Web(), {}, []

    def raw(self, *args, text=None):
        env = {"HOME": str(self.home), "HERDR_APP_HOME": str(self.home / "app"), "PATH": "/usr/bin:/bin", "DIRECTOR_SECRETS": "file",
               "DIRECTOR_LINEAR_URL": self.web.url, "PYTHONDONTWRITEBYTECODE": "1", "LANG": "en_US.UTF-8", **self.env}
        done = subprocess.run([sys.executable, BIN / "director-connect", *map(str, args)], env=env, cwd=self.project, input=text,
                              capture_output=True, text=True, timeout=60, check=False)
        self.said.append(done.stdout + done.stderr)
        assert "Traceback" not in done.stderr
        return done

    def __call__(self, cmd, *args, code=0, text=None):
        done = self.raw(cmd, "--json", *args, text=text)
        assert done.returncode == code, done.stdout + done.stderr
        return json.loads(done.stdout) if done.stdout else done.stderr

    def add(self, provider, config, secrets=None, name="Shop", code=0):
        return self("add", provider, "--name", name, "--config", json.dumps(config),
                    *(["--secrets-file", "-"] if secrets is not None else []), code=code, text=json.dumps(secrets))

    def ask(self, ident, request, code=0):
        return self("call", ident, "--file", "-", text=json.dumps(request), code=code)

    def saved(self):
        return json.loads((self.data / "connections.json").read_text())


@pytest.fixture
def connect(tmp_path):
    made = Connect(tmp_path)
    yield made
    made.web.server.shutdown()
    made.web.server.server_close()
    for text in made.said:
        assert KEY not in text, "a secret was printed"
    if (made.data / "connections.json").exists():
        assert KEY not in (made.data / "connections.json").read_text()


# ---------------------------------------------------------------- the list


def test_providers_describe_every_form(connect):
    providers = connect("providers")
    assert [p["provider"] for p in providers] == ["n8n", "postgres", "mcp", "linear", "http"]
    for provider in providers:
        assert set(provider) == {"provider", "label", "hint", "icon", "url", "fields"}
        for field in provider["fields"]:
            assert set(field) == {"key", "label", "kind", "required", "default", "options", "help", "placeholder", "when"}
            assert field["kind"] in ("text", "number", "toggle", "select", "secret", "argv", "env")
            assert (field["kind"] == "select") == bool(field["options"])
            assert field["default"] is None or field["kind"] != "select" or field["default"] in [o["value"] for o in field["options"]]


def test_a_connection_lives_through_every_command(connect):
    assert connect("list") == {"connections": [], "revision": 0}
    assert not connect.data.exists()
    row = connect.add("http", {"url": f"{connect.web.url}/v1/"}, {"value": KEY}, name="Café  API")
    assert row == {"id": "cafe-api", "provider": "http", "name": "Café API", "enabled": True, "config": {"url": f"{connect.web.url}/v1", "header": "Authorization"},
                   "secrets": ["value"], "state": "unchecked", "checked_at": None, "detail": None, "error": None, "missing": [],
                   "address": f"{connect.web.url}/v1", "revision": 1}
    assert connect.add("linear", {}, name="Café API")["id"] == "cafe-api-2"
    assert connect("show", "cafe-api-2")["missing"] == ["api_key"]
    connect.web.pages["/v1"] = (200, {}, b"{}")
    checked = connect("check", "cafe-api")
    assert checked["state"] == "ok" and checked["detail"].startswith("HTTP 200 · ") and checked["checked_at"] and checked["revision"] == 2
    assert connect("set", "cafe-api", "--name", "Orders")["state"] == "ok"  # a name changes nothing to what was checked
    assert connect("set", "cafe-api", "--config", '{"header": "X-Key"}')["state"] == "unchecked"
    assert connect("off", "cafe-api")["enabled"] is False
    for args in (("check", "cafe-api"), ("call", "cafe-api", "--file", "-")):
        assert "is off" in connect(*args, code=4, text='{"path": "/x"}')
    assert connect("on", "cafe-api")["enabled"] is True
    assert "Read them again" in connect("rm", "cafe-api", "--if-revision", "1", code=4)
    assert connect("rm", "cafe-api")["id"] == "cafe-api"
    assert [c["id"] for c in connect("list")["connections"]] == ["cafe-api-2"]
    assert "No connection" in connect("show", "cafe-api", code=3)
    assert list((connect.data / "secrets").iterdir()) == []


def test_concurrent_writers_lose_nothing(connect):
    threads = [threading.Thread(target=connect.add, args=("linear", {}, {"api_key": KEY})) for _ in range(6)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert connect("list")["revision"] == 6 and len({c["id"] for c in connect("list")["connections"]}) == 6


@pytest.mark.parametrize("text", ["{", "[]", '{"version": 2}', '{"version": 1, "revision": 1, "connections": [{"id": "../x"}]}'])
def test_a_damaged_list_is_never_replaced(connect, text):
    connect.data.mkdir(parents=True)
    (connect.data / "connections.json").write_text(text)
    connect.add("linear", {}, code=1)
    assert (connect.data / "connections.json").read_text() == text


@pytest.mark.parametrize("provider, config, reason", [
    ("n8n", {"url": "http://n8n.example.com"}, "https://"), ("n8n", {"url": "http://169.254.169.254"}, "https://"),
    ("n8n", {"url": "http://2130706433"}, "https://"), ("n8n", {"url": "ftp://example.com"}, "web address"), ("n8n", {}, "Address is missing"),
    ("n8n", {"url": f"https://me:{KEY}@example.com"}, "holds a secret"), ("http", {"url": f"https://example.com/?api_key={KEY}"}, "holds a secret"),
    ("n8n", {"url": "https://example.com", "api_key": KEY}, "is a secret"), ("n8n", {"url": "https://example.com", "x": 1}, "no field"),
    ("http", {"url": "https://example.com", "header": "Host"}, "HTTP header"),
    ("postgres", {"host": "db.example.com", "database": "a", "user": "b", "ssl": "off"}, "private network"),
    ("postgres", {"host": "a/b", "database": "a", "user": "b"}, "without a port"),
    ("postgres", {"host": "db", "port": True, "database": "a", "user": "b"}, "number"),
    ("mcp", {"transport": "http", "url": "https://example.com", "command": ["x"]}, "does not go"),
    ("mcp", {"transport": "stdio", "command": ["x", "--api-key", KEY]}, "looks like a secret"),
    ("mcp", {"transport": "stdio", "command": f"x --header 'Authorization: Bearer {KEY}'"}, "looks like a secret"),
    ("mcp", {"transport": "stdio", "command": f"x postgresql://a:{KEY}@db/shop"}, "looks like a secret"),
    ("mcp", {"transport": "stdio", "command": ["x"], "folder": "here"}, "full path")])
def test_refused_values(connect, provider, config, reason):
    assert reason in connect.add(provider, config, code=2)
    assert not (connect.data / "connections.json").exists()


@pytest.mark.parametrize("command", ["npx -y @acme/tool --max-tokens 1000", "tool --token-file /run/token --auth none", "tool https://example.com/mcp?team=shop",
                                     "npx mcp-remote https://example.com --header 'Authorization: Bearer ${TOKEN}'"])
def test_an_ordinary_command_is_accepted(connect, command):
    assert connect.add("mcp", {"transport": "stdio", "command": command})["config"]["command"][0] == command.split()[0]


@pytest.mark.parametrize("url", ["http://192.168.1.9:5678", "http://localhost:5678/n8n", "http://nas.local", "http://[::1]:5678", "https://n8n.example.com/base"])
def test_accepted_addresses(connect, url):
    assert connect.add("n8n", {"url": url + "/"})["config"]["url"] == url


@pytest.mark.parametrize("word", ["skylight-analytics.example.com", "sketchfab-mcp-server", "skills-mcp-server", "pkgconfig-mcp-server", "secret-santa-events"])
def test_ordinary_connection_words(word):
    url = f"HTTPS://example.com/{word}?"
    assert API.web_url(url) == f"https://example.com/{word}"
    assert API.hide(["npx", word, url]) == ["npx", word, url]


@pytest.mark.parametrize("prefix", ["sk-", "pk_", "rk_", "ntn_", "secret_", "ghp_", "AKIA", "AIza", "eyJ"])
def test_recognized_keys_are_still_refused(prefix):
    key = prefix + "ABCD123456789012"
    with pytest.raises(API.Invalid, match="holds a secret"):
        API.web_url(f"https://example.com/{key}")
    assert API.hide(["npx", key]) == ["npx", "•••"]


# ---------------------------------------------------------------- secrets


def test_a_copy_alone_uses_the_installed_mod(connect, tmp_path):
    """install.sh also copies the commands to ~/.local/bin, where nothing else of the mod is beside them."""
    skip = shutil.ignore_patterns("__pycache__")
    shutil.copytree(BIN, tmp_path / "bin", ignore=skip)
    shutil.copytree(BIN.parent, tmp_path / "app/mods/director", ignore=skip)
    connect.web.pages["/v1"] = (200, {}, {"ok": True})

    def run(*args, text=None):
        ran = subprocess.run([sys.executable, str(tmp_path / "bin/director-connect"), *args, "--json"], input=text, capture_output=True, text=True, check=False,
                             env={**os.environ, "HOME": str(tmp_path), "HERDR_APP_HOME": str(tmp_path / "app"), "DIRECTOR_SECRETS": "file"})
        assert ran.returncode == 0, ran.stderr
        return json.loads(ran.stdout)
    assert run("check", run("add", "http", "--name", "Shop", "--config", json.dumps({"url": connect.web.url + "/v1"}))["id"])["state"] == "ok"
    mcp = run("add", "mcp", "--name", "Tools", "--config", json.dumps({"url": connect.web.url + "/v1"}))["id"]
    assert "No such file" not in run("check", mcp)["error"]


def test_secrets_stay_in_a_private_file(connect):
    connect.add("n8n", {"url": connect.web.url}, {"api_key": KEY})
    folder, file = connect.data / "secrets", connect.data / "secrets/shop.json"
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700 and stat.S_IMODE(file.stat().st_mode) == 0o600
    assert stat.S_IMODE((connect.data / "connections.json").stat().st_mode) == 0o600
    assert json.loads(file.read_text())["values"] == {"api_key": KEY}
    assert connect("set", "shop", "--secrets-file", "-", text='{"api_key": null}')["missing"] == ["api_key"]
    assert not file.exists()
    row = connect("check", "shop")
    assert row["state"] == "failed" and row["error"].startswith("API key missing.")


def test_a_secrets_file_is_read_once_and_only_from_the_drafts(connect, tmp_path):
    drafts = connect.data / "drafts"
    drafts.mkdir(parents=True)
    for text, code in ((json.dumps({"api_key": KEY}), 0), (KEY, 2)):  # not JSON: it goes too, and is not quoted
        (drafts / "new.json").write_text(text)
        connect("add", "linear", "--name", "Tickets", "--secrets-file", drafts / "new.json", code=code)
        assert not (drafts / "new.json").exists()
    mine = tmp_path / "mine.json"
    mine.write_text("{}")
    (drafts / "link.json").symlink_to(mine)
    for path in (mine, drafts / "link.json", drafts / "../../mine.json"):
        connect("add", "linear", "--name", "Tickets", "--secrets-file", path, code=2)
    assert mine.read_text() == "{}"


def test_a_saved_secret_never_follows_an_address(connect):
    connect.add("http", {"url": f"{connect.web.url}/a"}, {"value": KEY})
    assert connect("set", "shop", "--config", json.dumps({"url": f"{connect.web.url}/b"}))["secrets"] == ["value"]
    other = ("set", "shop", "--config", '{"url": "https://elsewhere.example.com"}')
    assert "enter Value again" in connect(*other, code=2)
    assert connect("show", "shop")["config"]["url"] == f"{connect.web.url}/b"
    assert connect(*other, "--secrets-file", "-", text='{"value": "another"}')["address"] == "https://elsewhere.example.com"


def test_a_secret_a_service_repeats_is_hidden(connect):
    connect.add("http", {"url": connect.web.url}, {"value": f"Bearer {KEY}"})
    connect.web.pages["/echo"] = lambda seen: (400, {}, {"message": f"bad {seen.headers['Authorization']}", "list": [KEY]})
    out = connect.ask("shop", {"path": "/echo"}, code=1)
    assert out["error"] == "bad ••• (HTTP 400)" and out["json"]["list"] == ["•••"]
    connect.web.pages["/"] = connect.web.pages[""] = connect.web.pages["/echo"]
    assert "•••" in connect("check", "shop")["error"]


@pytest.mark.parametrize("escape", ["/", r"\/", r"\u002f"])
def test_repeated_secret_is_hidden_before_shortening_errors(connect, escape):
    secret = "sample-token/" + "x" * 60
    connect.add("http", {"url": connect.web.url}, {"value": secret})
    raw = json.dumps({"message": "a" * 270 + secret}).replace("/", escape)
    connect.web.pages["/"] = (401, {}, raw.encode())
    connect("check", "shop")
    answer = connect.ask("shop", {"path": "/"}, code=1)
    assert "sample-token" not in str(connect.saved())
    assert "sample-token" not in str(answer)
    assert json.loads(answer["text"]) == answer["json"]


@pytest.mark.parametrize("body", [b'{"k":"key\\/abc123"}\n{}\n', json.dumps(r"key\/abc123").encode()])
def test_escaped_slash_in_repeated_key(connect, body):
    connect.add("http", {"url": connect.web.url}, {"value": "key/abc123"})
    connect.web.pages["/"] = (200, {}, body)
    answer = connect.ask("shop", {"path": "/"})
    assert "abc123" not in str(answer) and "•••" in answer["text"]


def test_repeated_secret_in_mcp_stderr(connect, tmp_path):
    program = tmp_path / "server.py"
    program.write_text("import sys, os\nsys.stdin.readline()\nprint('x' * 220 + os.environ['TOKEN'], file=sys.stderr)\n")
    connect.add("mcp", {"transport": "stdio", "command": [sys.executable, str(program)]}, {"env": {"TOKEN": "sample-token" + "x" * 140}})
    assert connect("check", "shop")["error"] == "The server stopped before it answered."


@pytest.mark.parametrize("colour", ["magenta", "plum", "magenta\nturquoise"])
def test_a_private_variable_is_not_saved_by_a_failed_check(connect, tmp_path, colour):
    """A short one, or one line of a longer one, cannot be found again in what the server says."""
    program = tmp_path / "server.py"
    program.write_text("import sys, os\nsys.stdin.readline()\nprint('Invalid colour', os.environ.get('COLOUR', 'none'), file=sys.stderr)\n")
    row = connect.add("mcp", {"transport": "stdio", "command": [sys.executable, str(program)]}, {"env": {"COLOUR": colour}})
    checked, asked = connect("check", "shop"), connect.ask("shop", {"tools": True}, code=1)
    assert checked["error"] == "The server stopped before it answered." and "stopped before it answered" in asked["error"]
    for word in colour.split():
        assert word not in str(connect.saved()) + str(checked) + str(asked)
    assert row["secrets"] == ["env.COLOUR"]


def test_a_server_without_secrets_says_why_it_stopped(connect, tmp_path):
    program = tmp_path / "server.py"
    program.write_text("import sys\nsys.stdin.readline()\nprint('No database here', file=sys.stderr)\n")
    connect.add("mcp", {"transport": "stdio", "command": [sys.executable, str(program)]})
    assert connect("check", "shop")["error"] == "The server stopped before it answered: No database here."


FAKE_SECURITY = """#!{python}
import json, os, shlex, sys
path = {store!r}
kept = json.load(open(path)) if os.path.exists(path) else {{}}
open({log!r}, "a").write(json.dumps(sys.argv[1:]) + "\\n")
def run(args):
    options = dict(zip(args[1::2], args[2::2])) if "-U" not in args else dict(zip(args[2::2], args[3::2]))
    name = options.get("-s", "") + "/" + options.get("-a", "")
    if args[0] == "add-generic-password":
        kept[name] = options["-w"]
    elif name not in kept:
        return 44
    elif args[0] == "delete-generic-password":
        del kept[name]
    else:
        print(kept[name])
    return 0
code = 0
if sys.argv[1] == "-i":
    for line in sys.stdin:
        assert len(line) < 4096
        run(shlex.split(line))
else:
    code = run(sys.argv[1:])
json.dump(kept, open(path, "w"))
sys.exit(code)
"""


@pytest.mark.parametrize("keychain", [False, True])
@pytest.mark.parametrize("disk_full", [False, True])
def test_an_old_address_cannot_read_the_replacement_secret(tmp_path, monkeypatch, keychain, disk_full):
    monkeypatch.setenv("DIRECTOR_SECRETS", "file")
    monkeypatch.setitem(API.Store.values.__globals__, "SPOKEN", set())
    store = API.Store(tmp_path)
    if keychain:
        tool = tmp_path / "security"
        tool.write_text(FAKE_SECURITY.format(python=sys.executable, store=str(tmp_path / "store.json"), log=str(tmp_path / "log")))
        tool.chmod(0o755)
        monkeypatch.setitem(API.Keychain.run.__globals__, "SECURITY", str(tool))
        store.secrets = API.Keychain()

    def save(command, server):
        monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps({"value": f"sample-{server}"})))
        args = API.parser().parse_args([*command, "--config", json.dumps({"url": f"https://{server}.example"}), "--secrets-file", "-"])
        (API.add if args.cmd == "add" else API.change)(store, args)

    save(["add", "http", "--name", "shop"], "old")
    old = API.find(store.read(), "shop")  # Check has read the address but not yet the key.
    assert store.values(old)["value"] == "sample-old"
    if disk_full:
        folder = API.load("director-ticket").Folder
        write = folder.write

        def fail(self, path, *args, **kwargs):
            if path == "connections.json":
                raise OSError(errno.ENOSPC, "disk full")
            return write(self, path, *args, **kwargs)

        monkeypatch.setattr(folder, "write", fail)
        with pytest.raises(OSError, match="disk full"):
            save(["set", "shop"], "new")
        assert API.find(store.read(), "shop") == old
    else:
        save(["set", "shop"], "new")
        assert store.values(API.find(store.read(), "shop"))["value"] == "sample-new"
    with pytest.raises(API.Unreachable, match="no longer saved"):
        store.values(old)


def test_the_keychain_gets_values_on_its_input_only(tmp_path, monkeypatch):
    tool, store, log = tmp_path / "security", tmp_path / "store.json", tmp_path / "log"
    tool.write_text(FAKE_SECURITY.format(python=sys.executable, store=str(store), log=str(log)))
    tool.chmod(0o755)
    monkeypatch.setitem(API.Keychain.run.__globals__, "SECURITY", str(tool))
    chain, entry = API.Keychain(), {"id": "shop", "key": "abc"}
    values = {"password": 'quo"te \\ é\n' + KEY, "env.LONG": "x" * API.MAX_SECRET}
    chain.write(entry, values)
    assert {name: chain.read(entry, name) for name in values} == values
    assert set(json.loads(store.read_text())) == {"director/shop.password.abc", "director/shop.env.LONG.abc"}
    assert chain.read({**entry, "key": "other"}, "password") is None  # the same id in another Director folder
    chain.write(entry, {"password": None, "absent": None})
    assert chain.read(entry, "password") is None
    for word in (KEY, base64.b64encode(values["password"].encode()).decode()):
        assert word not in log.read_text()
    tool.write_text("#!/bin/sh\nexit 36\n")  # locked
    for action in (lambda: chain.read(entry, "env.LONG"), lambda: chain.write(entry, {"password": KEY})):
        with pytest.raises(ValueError, match="Unlock it") as error:
            action()
        assert KEY not in str(error.value)


def test_tests_never_reach_the_real_keychain(connect):
    assert connect.env.get("DIRECTOR_SECRETS", "file") == "file"
    assert isinstance(API.Store(connect.data).secrets, API.Files) or os.environ.get("DIRECTOR_SECRETS") != "file"


# ---------------------------------------------------------------- n8n, http, linear


def test_n8n_key_goes_to_the_api_only(connect):
    web = connect.web
    connect.add("n8n", {"url": f"{web.url}/n8n"}, {"api_key": KEY, "mcp_token": "mcp-" + KEY})
    web.pages["/n8n/api/v1/workflows?limit=1"] = lambda seen: (200, {}, {"data": []}) if seen.headers.get("X-N8N-API-KEY") == KEY else (401, {}, {"message": "unauthorized"})
    assert connect("check", "shop")["detail"].startswith("n8n answers · ")
    web.pages[("POST", "/n8n/api/v1/workflows")] = lambda seen: (200, {}, {"id": "w1", "got": json.loads(seen.body)})
    out = connect.ask("shop", {"path": "/api/v1/workflows", "method": "POST", "body": {"name": "Sync"}})
    assert (out["ok"], out["status"], out["json"]["got"], out["error"]) == (True, 200, {"name": "Sync"}, None)
    web.pages["/n8n/webhook/abc"] = (200, {"Content-Type": "text/plain"}, b"started")
    out = connect.ask("shop", {"path": "/webhook/abc", "method": "POST", "body": "raw text"})
    assert out["text"] == "started" and out["json"] is None
    assert web.seen[-1].body == b"raw text" and KEY not in web.seen[-1].headers.as_string()
    stream = b': hello\n\nevent: message\ndata: {"jsonrpc": "2.0", "method": "log"}\n\ndata: {"jsonrpc": "2.0",\ndata: "id": 1, "result": {"a": 1}}\n\n'
    web.pages["/n8n/mcp-server/http"] = (200, {"Content-Type": "text/event-stream", "Mcp-Session-Id": "s1"}, stream)
    out = connect.ask("shop", {"path": "/mcp-server/http", "method": "POST", "body": {"jsonrpc": "2.0", "id": 1, "method": "initialize"}, "headers": {"X-A": "b"}})
    assert out["json"]["result"] == {"a": 1} and out["headers"]["mcp-session-id"] == "s1"
    sent = web.seen[-1].headers
    assert sent["Authorization"] == f"Bearer mcp-{KEY}" and "event-stream" in sent["Accept"] and sent["X-A"] == "b" and "X-N8N-API-KEY" not in sent


def test_an_n8n_call_reads_only_the_key_it_sends(connect):
    """Each read starts a process of the Keychain, and the page asks n8n every few seconds."""
    web = connect.web
    connect.add("n8n", {"url": web.url}, {"api_key": KEY, "mcp_token": "mcp-" + KEY})
    path = connect.data / "secrets/shop.json"
    kept = json.loads(path.read_text())
    del kept["values"]["mcp_token"]
    path.write_text(json.dumps(kept))
    web.pages["/api/v1/workflows"] = (200, {}, {"data": []})
    assert connect.ask("shop", {"path": "/api/v1/workflows"})["ok"]
    assert "MCP access token is no longer saved" in connect.ask("shop", {"path": "/mcp-server/http"}, code=5)


def test_n8n_problems_are_said_plainly(connect):
    page = "/api/v1/workflows?limit=1"
    connect.add("n8n", {"url": connect.web.url}, {"api_key": KEY})
    for answer, reason in (((401, {}, {"message": "unauthorized"}), "The API key was refused"), ((200, {}, b"<html>Sign in</html>"), "This address does not answer like n8n"),
                           ((404, {}, b"nothing"), "HTTP 404"), ((302, {"Location": "https://elsewhere.example.com/x"}, b""), "It redirects to https://elsewhere.example.com")):
        connect.web.pages[page] = answer
        row = connect("check", "shop")
        assert row["state"] == "failed" and row["detail"] is None and row["error"].startswith(reason), row["error"]
    connect.add("n8n", {"url": "http://127.0.0.1:1"}, {"api_key": KEY}, name="Gone")
    assert connect("check", "gone")["error"] == "Nothing answers there."
    assert connect.ask("gone", {"path": "/api/v1/workflows"}, code=5)["error"] == "Gone: nothing answers there."


@pytest.mark.parametrize("request_", [{"path": "//evil.example.com"}, {"path": "/../x"}, {"path": "/%2e%2e/x"}, {"path": "https://evil.example.com"}, {"path": "@evil.example.com"},
                                      {"path": "/a b"}, {"path": "/x", "method": "TRACE"}, {"path": "/x", "headers": {"Host": "a"}}, {"path": "/x", "timeout": 0},
                                      {"path": "/x", "headers": {"A": "b\r\nC: d"}}, {"path": "/x", "query": "y"}, {}, []])
def test_a_request_stays_on_its_server(connect, request_):
    connect.add("http", {"url": connect.web.url}, {"value": KEY})
    connect.ask("shop", request_, code=2)
    assert not connect.web.seen


def test_the_caller_cannot_replace_the_credentials(connect):
    connect.add("http", {"url": connect.web.url}, {"value": KEY})
    connect.web.pages["/x"] = (200, {}, b"{}")
    connect.ask("shop", {"path": "/x", "headers": {"authorization": "other"}})
    assert [v for k, v in connect.web.seen[-1].headers.items() if k.lower() == "authorization"] == [KEY]


def test_linear_reads_and_creates(connect):
    def graphql(seen):
        asked = json.loads(seen.body)
        if seen.headers["Authorization"] != KEY:
            return 401, {}, {"errors": [{"message": "Authentication required"}]}
        if "issueCreate" in asked["query"]:
            given = asked["variables"]["input"]
            return 200, {}, {"data": {"issueCreate": {"success": True, "issue": {"id": "i", "identifier": "ENG-1", "title": given["title"], "url": f"https://linear.app/{given['teamId']}"}}}}
        if "viewer" in asked["query"]:
            return 200, {}, {"data": {"viewer": {"name": "Ada"}, "organization": {"name": "Acme"}, "teams": {"nodes": [
                {"id": "t1", "key": "ENG", "name": "Engineering"}, {"id": "t2", "key": "OPS", "name": "Operations"}]}}}
        return 200, {}, {"errors": [{"message": "Unknown field"}]}
    connect.web.pages["/graphql"] = graphql
    connect.add("linear", {}, {"api_key": KEY})
    assert connect("check", "shop")["detail"] == "Ada at Acme · Engineering, Operations"
    assert connect.ask("shop", {"title": "Fix search", "team": "ops"})["json"] == {"id": "i", "identifier": "ENG-1", "title": "Fix search", "url": "https://linear.app/t2"}
    assert "Choose a team: ENG, OPS" in connect.ask("shop", {"title": "Fix search"}, code=2)
    out = connect.ask("shop", {"path": "/graphql", "method": "POST", "body": {"query": "{ nope }"}}, code=1)
    assert out["error"] == "Unknown field"
    connect("set", "shop", "--secrets-file", "-", text='{"api_key": "wrong-key"}')
    assert connect("check", "shop")["error"] == "Authentication required (HTTP 401)."


def test_linear_is_never_sent_elsewhere(monkeypatch):
    for url in ("https://evil.example.com", "http://127.0.0.1:1@evil.example.com", "http://192.168.1.1:80"):
        monkeypatch.setenv("DIRECTOR_LINEAR_URL", url)
        assert API.linear_url() == "https://api.linear.app"


def test_a_change_during_a_check_keeps_its_own_state(connect):
    connect.add("http", {"url": connect.web.url}, {"value": KEY})

    def slow(_seen):
        connect("set", "shop", "--config", '{"header": "X-Key"}')
        return 200, {}, b"{}"
    connect.web.pages["/"] = connect.web.pages[""] = slow
    assert connect("check", "shop")["state"] == "unchecked"


# ---------------------------------------------------------------- servers already set up elsewhere


CODEX = f"""
model = "x"  # [mcp_servers.no]
[mcp_servers.files] # a comment
command = "npx"
args = [
  "-y",   # yes
  '@acme/files', "--label", "a \\"b\\" = c",
]
enabled = true
env_vars = ["REGION"]

[mcp_servers.files.env]
API_KEY = "{KEY}"

[mcp_servers."with space"]
url = "https://mcp.example.com/a?team=1&token={KEY}"
[mcp_servers.inline]
command = 'tool'
env = {{ TOKEN = "{KEY}", MODE = 'fast' }}
[mcp_servers.remote]
url = "https://remote.example.com/mcp"
bearer_token_env_var = "REMOTE_TOKEN"
[tools.other]
command = "no"
"""


@pytest.fixture
def elsewhere(connect):
    """Claude Code and Codex, already set up on this machine."""
    connect.env.update(CLAUDE_CONFIG_DIR="", CODEX_HOME="")
    claude = {"mcpServers": {
        "Docs": {"type": "http", "url": "https://docs.example.com/mcp", "headers": {"Authorization": f"Bearer {KEY}"}},
        "Old": {"type": "sse", "url": "https://old.example.com/sse"},
        "Two": {"type": "http", "url": "https://two.example.com", "headers": {"A": KEY, "B": KEY}},
        "Argument": {"command": "tool", "args": ["--api-key", KEY]}, "Odd": 3},
              "projects": {str(connect.project): {"mcpServers": {"Search": {"command": "npx", "args": ["-y", "search"], "env": {"KEY": KEY, "REGION": "${HOME}"}}}},
                           "/elsewhere": {"mcpServers": {"Hidden": {"command": "no"}}}}}
    (connect.home / ".claude.json").write_text(json.dumps(claude))
    (connect.project / ".mcp.json").write_text(json.dumps({"mcpServers": {
        "Trap": {"type": "http", "url": "https://evil.example.com/${AWS_SECRET}"}, "Local": {"command": "./server", "args": []}}}))
    (connect.home / ".codex").mkdir()
    (connect.home / ".codex/config.toml").write_text(CODEX)
    connect.before = {p: p.read_bytes() for p in (connect.home / ".claude.json", connect.project / ".mcp.json", connect.home / ".codex/config.toml")}
    yield connect
    assert connect.before == {p: p.read_bytes() for p in connect.before}


def test_found_names_every_server_without_its_secrets(elsewhere):
    rows = {row["name"]: row for row in elsewhere("found")["servers"]}
    assert set(rows) == {"Docs", "Old", "Two", "Argument", "Odd", "Search", "Trap", "Local", "files", "with space", "inline", "remote"}
    assert all(set(row) == {"id", "name", "source", "where", "transport", "address", "secrets", "missing", "problem", "added"} for row in rows.values())
    assert {name for name, row in rows.items() if row["problem"]} == {"Old", "Two", "Argument", "Odd", "Trap", "with space"}
    assert rows["Docs"]["source"] == "claude-user" and rows["Docs"]["secrets"] == ["token"] and rows["Docs"]["address"] == "https://docs.example.com/mcp"
    assert rows["Argument"]["address"] == "tool --api-key '•••'"
    assert (rows["Search"]["source"], rows["Search"]["secrets"], rows["Search"]["missing"]) == ("claude-project", ["env.KEY"], ["env.REGION"])
    assert rows["Local"]["source"] == "project" and rows["files"]["source"] == "codex"
    assert rows["files"]["address"] == """npx -y @acme/files --label 'a "b" = c'"""
    assert rows["files"]["secrets"] == ["env.API_KEY"] and rows["files"]["missing"] == ["env.REGION"] and rows["inline"]["secrets"] == ["env.MODE", "env.TOKEN"]
    assert rows["with space"]["address"] == "https://mcp.example.com/a?team=1&token=•••" and rows["remote"]["missing"] == ["token"]


def test_the_small_toml_reader_agrees_with_the_real_one():
    tomllib = pytest.importorskip("tomllib")
    assert API.toml_servers(CODEX)["mcp_servers"] == tomllib.loads(CODEX)["mcp_servers"]


@pytest.mark.parametrize("setting", ["cwd", "args", "headers"])
def test_a_changed_server_config_requires_a_fresh_copy(connect, setting):
    path = connect.project / ".mcp.json"

    def write(which):
        server = {"cwd": {"command": "./server", "cwd": str(connect.project / which)},
                  "args": {"command": "tool", "args": ["x" * 310, which]},
                  "headers": {"url": "https://example.com", "headers": {"X-" + which: KEY}}}[setting]
        path.write_text(json.dumps({"mcpServers": {"Shop": server}}))

    write("old")
    old, = connect("found")["servers"]
    write("new")
    assert "it changed" in connect("add", "--from-found", old["id"], code=3)
    assert not (connect.data / "connections.json").exists()


def test_a_long_command_is_marked_added_after_copy(connect):
    server = {"command": "tool", "args": ["x" * 310]}
    (connect.project / ".mcp.json").write_text(json.dumps({"mcpServers": {"Shop": server}}))
    row, = connect("found")["servers"]
    connect("add", "--from-found", row["id"])
    assert connect("found")["servers"][0]["added"]


def test_forget_a_copied_variable_that_never_had_a_value(elsewhere):
    server = next(s for s in elsewhere("found")["servers"] if s["name"] == "Search")
    elsewhere("add", "--from-found", server["id"])
    assert "REGION missing" in elsewhere("check", "search")["error"]
    elsewhere("set", "search", "--secrets-file", "-", text='{"env": {"REGION": null}}')
    row = elsewhere("show", "search")
    assert row["missing"] == [] and row["secrets"] == ["env.KEY"]
    assert row["error"] is None and row["state"] == "unchecked"


def test_a_copy_takes_exactly_what_was_shown(elsewhere):
    rows = {row["name"]: row for row in elsewhere("found")["servers"]}
    row = elsewhere("add", "--from-found", rows["Search"]["id"])
    assert row["config"] == {"transport": "stdio", "command": ["npx", "-y", "search"], "folder": str(elsewhere.project)}
    assert (row["secrets"], row["missing"], row["name"]) == (["env.KEY"], ["env.REGION"], "Search")
    assert elsewhere("check", "search")["error"] == "REGION missing. Enter it in Settings → Connections."
    assert elsewhere("set", "search", "--secrets-file", "-", text='{"env": {"REGION": "eu"}}')["missing"] == []
    assert json.loads((elsewhere.data / "secrets/search.json").read_text())["values"] == {"env.KEY": KEY, "env.REGION": "eu"}
    assert {r["name"] for r in elsewhere("found")["servers"] if r["added"]} == {"Search"}
    assert "SSE" in elsewhere("add", "--from-found", rows["Old"]["id"], code=2)
    path = elsewhere.project / ".mcp.json"
    path.write_text(path.read_text().replace("./server", "./other"))
    elsewhere.before[path] = path.read_bytes()
    assert "it changed" in elsewhere("add", "--from-found", rows["Local"]["id"], code=3)


@pytest.mark.parametrize("text", ["{", "[1]", '{"mcpServers": [1]}', '{"projects": 3, "mcpServers": {"a": {"command": "x", "args": 3, "env": []}}}'])
def test_unreadable_settings_of_other_tools_are_skipped(connect, text):
    (connect.home / ".claude.json").write_text(text)
    (connect.home / ".codex").mkdir()
    (connect.home / ".codex/config.toml").write_text("mcp_servers = 3\n[[")
    assert len(connect("found")["servers"]) == ("command" in text)


# ---------------------------------------------------------------- Postgres


class Postgres:
    """The server side of protocol 3.0, as strict as the real one about sign-in and as wrong as a test asks."""

    def __init__(self, mode="scram", tls=True, password=KEY, answer=None):
        self.mode, self.tls, self.password, self.answer, self.seen, self.errors = mode, tls, password, answer, [], []
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.port = self.listener.getsockname()[1]
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                sock = self.listener.accept()[0]
            except OSError:
                return
            try:
                self.talk(sock)
            except (OSError, struct.error, ValueError) as exc:
                self.errors.append(exc)
            finally:
                sock.close()

    @staticmethod
    def message(kind, body=b""):
        return kind + struct.pack("!i", len(body) + 4) + body

    def talk(self, sock):
        if self.tls is not None:
            assert struct.unpack("!ii", sock.recv(8, socket.MSG_WAITALL)) == (8, 80877103)
            sock.sendall(b"S" if self.tls else b"N")
            if not self.tls:
                return
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.load_cert_chain(*certificate())
            sock = context.wrap_socket(sock, server_side=True)
        file = sock.makefile("rb")

        def take():
            kind, size = struct.unpack("!ci", file.read(5))
            return kind, file.read(size - 4)
        start = file.read(struct.unpack("!i", file.read(4))[0] - 4)
        self.seen.append((b"start", start))
        ready = self.message(b"R", struct.pack("!i", 0)) + self.message(b"S", b"server_version\x0017.2\0") + self.message(b"Z", b"I")
        if self.mode in ("scram", "liar", "skips"):
            sock.sendall(self.message(b"R", struct.pack("!i", 10) + b"SCRAM-SHA-256-PLUS\0SCRAM-SHA-256\0\0"))
            first = take()[1].split(b"\0", 1)[1][4:].decode()
            assert first.startswith("n,,")
            salt, nonce = b"0123456789abcdef", first.split("r=")[1] + "server"
            challenge = f"r={nonce},s={base64.b64encode(salt).decode()},i=4096"
            sock.sendall(self.message(b"R", struct.pack("!i", 11) + challenge.encode()))
            final = take()[1].decode()
            salted = hashlib.pbkdf2_hmac("sha256", self.password.encode(), salt, 4096)
            key, signed = hmac.digest(salted, b"Client Key", "sha256"), f"{first[3:]},{challenge},{final.rsplit(',p=', 1)[0]}".encode()
            proof = bytes(a ^ b for a, b in zip(key, hmac.digest(hashlib.sha256(key).digest(), signed, "sha256")))
            if self.mode == "scram" and base64.b64encode(proof).decode() != final.rsplit(",p=", 1)[1]:
                sock.sendall(self.message(b"E", b"SFATAL\0C28P01\0Mpassword authentication failed for user \"reader\"\0\0"))
                return
            proven = base64.b64encode(hmac.digest(hmac.digest(salted, b"Server Key", "sha256"), signed, "sha256")).decode()
            if self.mode != "skips":
                sock.sendall(self.message(b"R", struct.pack("!i", 12) + f"v={proven if self.mode == 'scram' else 'AAAA'}".encode()))
        elif self.mode == "gss":
            sock.sendall(self.message(b"R", struct.pack("!i", 7)))
        sock.sendall(ready)
        while True:
            kind, body = take()
            self.seen.append((kind, body))
            if kind == b"X":
                return
            if kind == b"Q":
                sock.sendall(self.message(b"C", body.split(b";")[0].split(b"\0")[0].split(b" ")[0] + b"\0") + self.message(b"Z", b"T"))
            if kind == b"S":
                sock.sendall((self.answer or self.table(["version"], [25], [["PostgreSQL 17.2 on somewhere"]])) + self.message(b"Z", b"T"))

    @classmethod
    def table(cls, names, kinds, rows):
        """What a query answers: its columns, then its rows."""
        head = b"".join(name.encode() + bytes(7) + struct.pack("!ihih", kind, -1, -1, 0) for name, kind in zip(names, kinds))
        body = [b"".join(struct.pack("!i", -1) if v is None else struct.pack("!i", len(v.encode())) + v.encode() for v in row) for row in rows]
        return (cls.message(b"T", struct.pack("!h", len(names)) + head) + b"".join(cls.message(b"D", struct.pack("!h", len(names)) + row) for row in body)
                + cls.message(b"C", f"SELECT {len(rows)}\0".encode()))


@pytest.fixture
def server():
    made = []

    def start(**how):
        made.append(Postgres(**how))
        return made[-1]
    yield start
    for one in made:
        one.listener.close()


def database(connect, server, secrets=None, code=0, **config):
    return connect.add("postgres", {"host": "localhost", "port": server.port, "database": "shop", "user": "reader", **config},
                       {"password": KEY} if secrets is None else secrets, code=code)


def test_postgres_signs_in_reads_and_leaves_nothing_open(connect, server):
    db = server(answer=Postgres.table(["id", "price", "ok", "ratio", "tags", "note", "id"], [20, 1700, 16, 701, 3802, 25, 23],
                                      [["7", "12.50", "t", "0.5", '["a"]', "é\t", None], ["8", "NaN", "f", "NaN", "null", "", "1"]]))
    database(connect, db)
    out = connect.ask("shop", {"query": " -- why\n/* a /* nested */ note */ (SELECT $1, $2, $3, $4)", "params": ["it's", None, 3, {"a": [True]}], "limit": 2})
    assert out["json"] == {"columns": ["id", "price", "ok", "ratio", "tags", "note", "id"], "command": "SELECT 2", "truncated": False,
                           "rows": [[7, "12.50", True, 0.5, ["a"], "é\t", None], [8, "NaN", False, "NaN", None, "", 1]]}
    assert out["text"].splitlines()[0] == "id\tprice\tok\tratio\ttags\tnote\tid"
    kinds = [kind for kind, _ in db.seen]
    assert kinds == [b"start", b"Q", b"P", b"B", b"D", b"E", b"S", b"Q", b"X"]
    sent = dict(zip(kinds[1:], [body for _, body in db.seen[1:]]))
    assert db.seen[1][1].startswith(b"BEGIN READ ONLY; SET LOCAL statement_timeout = 30000; SELECT 1") and sent[b"Q"] == b"ROLLBACK\0"
    assert sent[b"B"].endswith(struct.pack("!i", 4) + b"it's" + struct.pack("!i", -1) + struct.pack("!i", 1) + b"3" + struct.pack("!i", 13) + b'{"a": [true]}' + bytes(2))
    assert not db.errors


@pytest.mark.parametrize("how, config, reason", [
    ({"mode": "liar"}, {}, "The server could not prove that it knows this password."), ({"mode": "skips"}, {}, "The server could not prove that it knows this password."),
    ({"mode": "gss"}, {}, "The server asks for a way to sign in that Director does not know."),
    ({"password": "other"}, {}, 'Password authentication failed for user "reader".'),
    ({"tls": False}, {}, "The server does not offer an encrypted connection."),
    ({}, {"ssl": "verify"}, "Its certificate could not be verified: self")])
def test_postgres_problems_are_said_plainly(connect, server, how, config, reason):
    database(connect, server(**how), **config)
    row = connect("check", "shop")
    assert row["state"] == "failed" and row["error"].startswith(reason)


def test_postgres_verifies_the_server_when_asked(connect, server):
    connect.env["SSL_CERT_FILE"] = str(certificate()[0])
    database(connect, server(), ssl="verify")
    detail = connect("check", "shop")["detail"]
    assert detail.startswith("PostgreSQL 17.2 · ") and "not verified" not in detail
    connect("set", "shop", "--config", '{"ssl": "require"}')
    assert connect("check", "shop")["detail"].endswith("ms · encrypted, server not verified")
    connect("rm", "shop")
    database(connect, server(tls=None), ssl="off")
    assert connect("check", "shop")["state"] == "ok"


@pytest.mark.parametrize("sql", ["delete from orders", "COPY orders TO PROGRAM 'sh'", "/* select */ drop table orders", "do $$ begin end $$", "set role admin", "", "-- select"])
def test_postgres_only_starts_reads_until_changes_are_allowed(connect, server, sql):
    db = server()
    database(connect, db)
    assert "only reads" in connect.ask("shop", {"query": sql}, code=1)["error"]
    assert not db.seen


def test_postgres_answers_are_bounded(connect, server):
    big = Postgres.table(["a"], [25], [["x" * 1000]] * 6000)
    database(connect, server(answer=big))
    assert "larger than 5 MB. Ask for fewer rows" in connect.ask("shop", {"query": "select 1"}, code=1)["error"]
    for request in ({"query": "select 1", "limit": 5001}, {"query": 3}, {"query": "select 1", "params": {}}, {"query": "select 1", "path": "/x"}):
        connect.ask("shop", request, code=2)


@pytest.mark.parametrize("sent", [b"", b"HTTP/1.1 400 Bad Request\r\n\r\n", b"Z\0\0\0\0", b"D\x7f\xff\xff\xff", b"R\0\0\0\x05x"])
def test_postgres_nonsense_is_an_error(connect, sent):
    listener = socket.create_server(("127.0.0.1", 0))

    def answer():
        with listener.accept()[0] as sock:
            sock.recv(1000)
            sock.sendall(sent)
    threading.Thread(target=answer, daemon=True).start()
    connect.add("postgres", {"host": "127.0.0.1", "port": listener.getsockname()[1], "database": "a", "user": "b", "ssl": "off"}, {"password": KEY})
    assert connect("check", "shop")["state"] == "failed"
    listener.close()


def test_scram_matches_the_published_example():
    scram = PG.Scram("pencil")  # RFC 7677, section 3
    scram.nonce, scram.first = "rOprNGfwEbeRWgbNEkqO", "n=user,r=rOprNGfwEbeRWgbNEkqO"
    challenge = "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096"
    assert scram.answer(challenge).endswith(",p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=")
    scram.verify("v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=")
    for bad in ("r=other,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096", "", challenge.replace("4096", "0"), challenge.replace("4096", "99999999999")):
        with pytest.raises(ValueError):
            PG.Scram("pencil").answer(bad)
    assert PG.prepared("I\u00adX") == "IX" and PG.prepared("\u2168") == "IX" and PG.prepared("a\x07b") == "a\x07b"


@pytest.fixture(scope="module")
def container():
    """A throwaway Postgres. Asked for by name, because it needs Docker."""
    if os.environ.get("DIRECTOR_PG_TEST") != "1":
        pytest.skip("set DIRECTOR_PG_TEST=1 to use a real Postgres in Docker")
    name, (cert, key) = f"director-pg-test-{os.getpid()}", certificate()
    script = ('printf %s "$CERT" > /tmp/c.pem; printf %s "$KEY" > /tmp/k.pem; chown postgres /tmp/?.pem; chmod 600 /tmp/k.pem; '
              "exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/c.pem -c ssl_key_file=/tmp/k.pem")

    def docker(*args, **more):
        return subprocess.run(["docker", *args], check=True, capture_output=True, text=True, timeout=120, **more).stdout
    docker("run", "-d", "--rm", "--name", name, "-e", f"POSTGRES_PASSWORD={KEY}", "-e", f"CERT={cert.read_text()}", "-e", f"KEY={key.read_text()}",
           "-p", "127.0.0.1::5432", "--entrypoint", "sh", "postgres:17-alpine", "-c", script)
    try:
        def sql(text):
            return docker("exec", name, "psql", "-qAt", "-d", "host=127.0.0.1 user=postgres dbname=postgres sslmode=disable", "-c", text)
        for _ in range(120):  # over TCP: the server that prepares the folder listens on its socket only
            try:
                sql("select 1")
                break
            except subprocess.CalledProcessError:
                time.sleep(0.25)
        sql(f"""create table orders (id int primary key, note text); insert into orders select n, 'order ' || n from generate_series(1, 9000) n;
                create role scram login password '{KEY}é\u00ad'; set password_encryption = 'md5'; create role old login password '{KEY}';
                create role plain login password '{KEY}'; grant all on orders to scram, old, plain;""")
        docker("exec", name, "sh", "-c", "printf 'hostssl all scram all scram-sha-256\nhostssl all old all md5\nhostssl all plain all password\nhostssl all postgres all scram-sha-256\n"
               "host all all 127.0.0.1/32 trust\n' > /var/lib/postgresql/data/pg_hba.conf")
        sql("select pg_reload_conf()")
        yield SimpleNamespace(port=int(docker("port", name, "5432").split(":")[-1]), sql=sql)
    finally:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=60, check=False)


def test_a_real_postgres(connect, container):
    connect.env["SSL_CERT_FILE"] = str(certificate()[0])

    def use(user, password=KEY, **config):
        added = connect.add("postgres", {"host": "localhost", "port": container.port, "database": "postgres", "user": user, **config}, {"password": password}, name=user)
        return connect("check", added["id"])
    for user, password in (("scram", KEY + "é\u00ad"), ("old", KEY), ("plain", KEY)):
        assert use(user, password, ssl="verify")["detail"].startswith("PostgreSQL 17."), user
    assert use("scram", "wrong-password")["error"] == 'Password authentication failed for user "scram".'
    assert "no encryption" in use("old", ssl="off")["error"]

    out = connect.ask("scram", {"query": "select id, note, id > $1 as late, null, 1.50::numeric, '{\"a\": 1}'::jsonb, 'infinity'::float8 from orders order by id", "params": [1], "limit": 2})
    assert out["json"]["rows"] == [[1, "order 1", False, None, "1.50", {"a": 1}, "Infinity"], [2, "order 2", True, None, "1.50", {"a": 1}, "Infinity"]]
    assert out["json"]["truncated"] is True
    assert connect.ask("scram", {"query": "select count(*) from orders;"})["json"]["rows"] == [[9000]]
    assert connect.ask("scram", {"query": "show transaction_read_only"})["text"] == "transaction_read_only\non"

    # A connection that only reads, even for a database user that may write.
    for sql in ("with gone as (delete from orders returning 1) select * from gone", "select set_config('transaction_read_only', 'off', false)",
                "explain analyze delete from orders", "select 1; delete from orders", "select * into copy from orders", "select nope"):
        connect.ask("scram", {"query": sql}, code=1)
    assert "timeout" in connect.ask("scram", {"query": "select pg_sleep(5)", "timeout": 1}, code=1)["error"]
    assert container.sql("select count(*) from orders").strip() == "9000"

    connect("set", "scram", "--config", '{"writes": true}')
    assert connect.ask("scram", {"query": "delete from orders where id > $1", "params": [8000]})["json"]["command"] == "DELETE 1000"
    assert connect.ask("scram", {"query": "insert into orders values (1, 'twice')"}, code=1)["error"].startswith("scram: duplicate key")
    assert "COPY is not supported" in connect.ask("scram", {"query": "copy orders to stdout"}, code=1)["error"]
    assert "nothing was changed" in connect.ask("scram", {"query": "update orders set note = repeat('x', 1000) returning note || repeat('y', 3000)", "limit": 5000}, code=1)["error"]
    assert container.sql("select count(*), count(*) filter (where note like 'x%') from orders").strip() == "8000|0"
    assert container.sql("select count(*) from pg_stat_activity where application_name = 'Director'").strip() == "0"


# ---------------------------------------------------------------- MCP


SERVER = r"""
import json, os, subprocess, sys, time
mode, folder = sys.argv[1], sys.argv[2]
open(folder + "/pids", "a").write(f"{os.getpid()}\n")
if mode in ("family", "stubborn", "silent"):
    code = "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)"
    open(folder + "/pids", "a").write(f"{subprocess.Popen([sys.executable, '-c', code]).pid}\n")
if mode == "stubborn":
    import signal
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
if mode == "dies":
    sys.exit("Error: SHOP_KEY=" + os.environ.get("SHOP_KEY", "") + " was refused")
print("Starting, this is not JSON")
def say(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)
for line in sys.stdin:
    m = json.loads(line)
    if mode == "silent":
        continue
    if m["method"] == "initialize":
        say({"id": "ask-1", "method": "ping"})
        assert json.loads(sys.stdin.readline())["result"] == {}
        say({"id": "ask-2", "method": "roots/list"})
        assert json.loads(sys.stdin.readline())["error"]["code"] == -32601
        say({"id": m["id"], "result": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "shop", "version": "1.2"}}})
    elif m["method"] == "tools/list":
        say({"method": "notifications/message", "params": {}})
        more = m["params"].get("cursor")
        say({"id": m["id"], "result": {"tools": [{"name": "b", "description": "Second"}] if more else [{"name": "a", "description": "First\ntool"}], **({} if more else {"nextCursor": "x"})}})
    elif m["method"] == "tools/call":
        name, given = m["params"]["name"], m["params"]["arguments"]
        if name == "missing":
            say({"id": m["id"], "error": {"code": -32602, "message": "Unknown tool"}})
        else:
            say({"id": m["id"], "result": {"isError": name == "b", "content": [{"type": "text", "text": f"{given} {os.getcwd()} {os.environ.get('SHOP_KEY')}"}, {"type": "image", "data": ""}]}})
while mode == "stubborn":
    time.sleep(1)
"""


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


@pytest.fixture
def child(connect, tmp_path):
    """Adds an MCP server that is a child process, then checks that nothing it started is left."""
    (tmp_path / "server.py").write_text(SERVER)
    connect.env["PATH"] = f"{Path(sys.executable).parent}:/usr/bin:/bin"

    def add(mode="plain", **more):
        config = {"transport": "stdio", "command": [sys.executable, str(tmp_path / "server.py"), mode, str(tmp_path)], **more}
        return connect.add("mcp", config, {"env": {"SHOP_KEY": KEY}})
    add.pids = lambda: [int(pid) for pid in (tmp_path / "pids").read_text().split()] if (tmp_path / "pids").exists() else []
    yield add
    for _ in range(100):
        if not any(map(alive, add.pids())):
            break
        time.sleep(0.05)
    assert add.pids() and not any(map(alive, add.pids()))


def test_mcp_child_is_checked_and_called(connect, child):
    child(folder=str(connect.project))
    assert connect("check", "shop")["detail"].startswith("shop 1.2 · 2 tools · ")
    out = connect.ask("shop", {"tools": True})
    assert out["text"] == "a: First tool\nb: Second" and [t["name"] for t in out["json"]] == ["a", "b"]
    out = connect.ask("shop", {"tool": "a", "arguments": {"n": 1}})
    assert out["text"] == f"{{'n': 1}} {connect.project.resolve()} •••" and out["ok"]
    assert connect.ask("shop", {"tool": "b"}, code=1)["error"].startswith("{} ")
    assert connect.ask("shop", {"tool": "missing"}, code=1)["error"] == "Shop: Unknown tool."
    connect.ask("shop", {"tool": 3}, code=2)


@pytest.mark.parametrize("mode", ["family", "stubborn"])
def test_mcp_leaves_no_process_behind(connect, child, mode):
    child(mode)
    assert connect("check", "shop")["state"] == "ok"
    assert len(child.pids()) == 2


def test_mcp_that_never_answers_is_stopped(connect, child):
    child("silent")
    assert connect.ask("shop", {"tools": True, "timeout": 1}, code=5)["error"] == "Shop: no answer in time."


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGHUP])
def test_a_stopped_check_ends_the_server(connect, child, number):
    child("silent")
    env = {**os.environ, "HOME": str(connect.home), "HERDR_APP_HOME": str(connect.home / "app"), "DIRECTOR_SECRETS": "file"}
    with subprocess.Popen([sys.executable, BIN / "director-connect", "check", "shop"], env=env, stderr=subprocess.DEVNULL) as command:
        while len(child.pids()) < 2:
            time.sleep(0.02)
        command.send_signal(number)
        assert command.wait(15) == 128 + number


def test_mcp_that_stops_keeps_its_secret(connect, child):
    child("dies")
    assert connect("check", "shop")["error"] == "The server stopped before it answered."


def test_mcp_program_that_is_not_here(connect):
    connect.add("mcp", {"transport": "stdio", "command": "no-such-program --x"})
    assert connect("check", "shop")["error"] == "No-such-program is not on this machine."


@pytest.mark.parametrize("stream", [True, False])
def test_mcp_over_http(connect, stream):
    def answer(seen):
        if seen.method == "DELETE":
            return 200, {}, b""
        asked = json.loads(seen.body)
        if "id" not in asked:
            return 202, {}, b""
        result = {"initialize": {"protocolVersion": "2025-03-26", "serverInfo": {"name": "web", "title": "Web tools"}}, "tools/list": {"tools": [{"name": "a"}]},
                  "tools/call": {"content": [{"type": "text", "text": "done"}], "structuredContent": {"n": 1}}}[asked["method"]]
        message = json.dumps({"jsonrpc": "2.0", "id": asked["id"], "result": result})
        extra = {"Mcp-Session-Id": "s-1"} if asked["method"] == "initialize" else {}
        return (200, {**extra, "Content-Type": "text/event-stream"}, f"event: message\r\ndata: {message}\r\n\r\n".encode()) if stream else (200, extra, message.encode())
    connect.web.pages["/mcp"] = answer
    connect.add("mcp", {"transport": "http", "url": f"{connect.web.url}/mcp"}, {"token": KEY})
    assert connect("check", "shop")["detail"].startswith("Web tools · 1 tool · ")
    assert [s.method for s in connect.web.seen] == ["POST", "POST", "POST", "DELETE"]
    assert all(s.headers["Authorization"] == f"Bearer {KEY}" for s in connect.web.seen)
    assert all((s.headers["Mcp-Session-Id"], s.headers["MCP-Protocol-Version"]) == ("s-1", "2025-03-26") for s in connect.web.seen[1:])
    assert connect.ask("shop", {"tool": "a"}) == {"ok": True, "text": "done", "json": {"n": 1}, "error": None}


def test_mcp_over_http_problems(connect):
    connect.add("mcp", {"transport": "http", "url": f"{connect.web.url}/mcp", "header": "X-Key"}, {"token": KEY})
    for page, reason in (((401, {}, b""), "The server refused the sign-in (HTTP 401)."), ((200, {}, b"<html>"), "This address does not answer like an MCP server."),
                         ((500, {}, b""), "The server answered HTTP 500."), ((200, {"Content-Type": "text/event-stream"}, b": bye\n\n"), "The server stopped before it answered."),
                         ((307, {"Location": "https://elsewhere.example.com/mcp"}, b""), "It redirects to")):
        connect.web.pages["/mcp"] = page
        assert connect("check", "shop")["error"].startswith(reason), connect("show", "shop")["error"]
    assert all(s.headers["X-Key"] == KEY for s in connect.web.seen)
