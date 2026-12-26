"""A dev on the model of this computer: director-acp, director-agents and director-dev with a stand-in server and a stand-in agent."""
import json
import os
import signal
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "helpers"))
from acp_pty import AGENT, REPO, Acp, alive  # noqa: E402  pylint: disable=wrong-import-position
from test_acp_catalog import Agents, tar  # noqa: E402  pylint: disable=wrong-import-position

KEY = "k-3f9c-only-in-a-variable"
# director-local: one line of its calls, then the answer or the error the test wrote.
ENSURE = '''import json, os, sys
home = os.path.dirname(os.path.abspath(__file__))
with open(home + "/ensure.jsonl", "a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\\n")
answer = json.load(open(home + "/ensure.json"))
if "error" in answer:
    sys.stderr.write("director-local: " + answer["error"] + "\\n"); sys.exit(4)
print(json.dumps(answer))
'''


class Local:
    """A computer with a local model: its server, and OpenCode in the agent registry."""

    def __init__(self, tmp, monkeypatch):
        self.tmp, self.asked = tmp, []
        local = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # pylint: disable=invalid-name
                self.rfile.read(int(self.headers["Content-Length"]))
                local.asked.append((self.path, self.headers["Authorization"]))
                body = b"from this computer"
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.agents = Agents(tmp)
        (tmp / "key").write_text(KEY + "\n")
        self.connection = {"url": f"http://127.0.0.1:{self.server.server_port}/v1", "model": "local", "context": 32768, "key_file": str(tmp / "key")}
        self.bin = tmp / "bin"
        self.bin.mkdir()
        (self.bin / "director-local").write_text(ENSURE)
        self.ensure(self.connection)
        monkeypatch.setenv("ACP_LOG", str(tmp / "received.jsonl"))
        monkeypatch.setenv("DIRECTOR_ACP_REGISTRY", f"{self.agents.web.url}/registry.json")
        monkeypatch.setenv("DIRECTOR_DEV", "Dev #2")
        monkeypatch.setenv("OPENCODE_CONFIG", "/of/the/user.json")

    def ensure(self, answer):
        (self.bin / "ensure.json").write_text(json.dumps(answer))

    def ensured(self):
        path = self.bin / "ensure.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def set_up(self, mode="managed"):
        folder = self.agents.data / "local"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "local.json").write_text(json.dumps({"version": 1, "mode": mode}))

    def add(self, *flags):
        script = f"#!/bin/sh\nenv > '{self.tmp}/agent.env'\nexec '{sys.executable}' '{AGENT}' opencode \"$@\"\n"
        self.agents.publish("opencode", "2.6.7", args=["acp", *flags], body=tar({"demo": script.encode()}))
        self.set_up()
        self.agents("list", "--refresh")
        self.agents("add", "local-model")

    def run(self, **more):
        """The dev's terminal, with the real director-agents."""
        real = REPO / "mods/director/bin/director-agents"
        return Acp(self.tmp, agent_id="local-model", cols=200, resolve=f"os.execv(sys.executable, [sys.executable, {str(real)!r}, *sys.argv[1:]])", **more)

    def agent_env(self):
        lines = (self.tmp / "agent.env").read_text().splitlines()
        return dict(line.split("=", 1) for line in lines if "=" in line)


@pytest.fixture
def local(tmp_path, monkeypatch):
    made = Local(tmp_path, monkeypatch)
    yield made
    for server in (made.server, made.agents.web.server):
        server.shutdown()
        server.server_close()


# ---------------------------------------------------------------- the settings


def test_it_is_an_agent_of_its_own_once_a_model_is_set_up(local):
    local.agents.publish("opencode", "2.6.7")
    local.agents("list", "--refresh")
    assert "No local model is set up" in local.agents("add", "local-model", code=5)
    local.set_up()
    row = local.agents("add", "local-model")
    assert (row["engine"], row["name"], row["state"]) == ("acp:local-model", "Local model", "new")
    listed = local.agents("list")
    assert "local-model" not in [a["id"] for a in listed["agents"]]  # the page to add agents shows OpenCode only
    assert not next(a for a in listed["agents"] if a["id"] == "opencode")["added"]
    local.set_up(mode=None)
    row = local.agents.state("local-model")
    assert row["state"] == "missing" and row["problem"] == "No local model is set up on this computer."


@pytest.mark.parametrize("change", [None, {"model": ""}, {"model": None}, {"url": "https://example.com/v1"}, {"context": 0}, {"context": "32768"}])
def test_a_launch_that_does_not_name_the_local_model_is_refused(local, change):
    """Without it, the agent takes a model on its maker's servers."""
    local.agents.publish("opencode", "2.6.7")
    local.set_up()
    local.agents("list", "--refresh")
    local.agents("add", "local-model")
    flags = ["--connection", json.dumps({**local.connection, **change})] if change else []
    assert "Its launch must name the local model" in local.agents("resolve", "local-model", *flags, code=2)
    assert not local.agents.downloads("local-model")


def test_its_settings_name_the_server_and_only_the_server(local):
    local.agents.publish("opencode", "2.6.7", args=["acp"], env={"OPENCODE_CONFIG_DIR": "/elsewhere"})
    local.set_up()
    local.agents("list", "--refresh")
    local.agents("add", "local-model")
    local.agents.env["OPENCODE_CONFIG"] = "/of/the/user.json"
    out = local.agents("resolve", "local-model", "--connection", json.dumps(local.connection))
    settings, home = json.loads(out["env"]["OPENCODE_CONFIG_CONTENT"]), str(local.agents.data / "acp/local-model")
    assert out["model"] == settings["model"] == "director/local" and list(settings["providers"]) == ["director"]
    provider = settings["providers"]["director"]
    assert provider["settings"]["baseURL"] == local.connection["url"] and provider["models"]["local"]["limit"]["context"] == 32768
    assert provider["settings"]["headerTimeout"] == provider["settings"]["chunkTimeout"] == 30 * 60 * 1000
    assert [(p["effect"], p["action"], p["resource"]) for p in settings["policies"]] == [
        ("deny", "provider.use", "*"), ("allow", "provider.use", "director"), ("deny", "skill.use", "*"), ("deny", "tool.use", "shell:git push *")]
    rules = (local.agents.data / "acp/local-model/config/AGENTS.md").read_text()  # without it, OpenCode reads the user's ~/.claude/CLAUDE.md
    assert "If the project has an AGENTS.md, read it" in rules and "git push" in rules and "write the report file" in rules
    assert out["env"]["OPENCODE_CONFIG"] is None and out["env"]["OPENCODE_CONFIG_DIR"].startswith(home)
    assert out["env"]["OPENCODE_DB"].startswith(home) and out["env"]["OPENCODE_DISABLE_FREE_MODELS"] == "1"
    assert out["env_files"] == {"DIRECTOR_LOCAL_KEY": local.connection["key_file"]} and KEY not in json.dumps(out)
    out = local.agents("resolve", "local-model", "--connection", json.dumps({**local.connection, "key_file": None}))
    assert out["env_files"] == {} and out["env"]["DIRECTOR_LOCAL_KEY"] == "none"  # a server of the user has no key


def test_the_user_reads_what_is_really_installed(local):
    """The agent is Local model. What comes from the registry is OpenCode, in the plan, while it comes and when it fails."""
    agents = local.agents
    agents.publish("opencode", "2.6.7", args=["acp"])
    agents("list", "--refresh")
    plan = agents("plan", "local-model")  # also before a model is set up: the user accepts everything at once
    assert plan["name"] == "Local model" and [(i["title"], i["version"]) for i in plan["items"]] == [("OpenCode", "2.6.7")]
    local.set_up()
    assert agents("plan", "local-model")["hash"] == plan["hash"]
    page = agents.web.pages.pop("/2.6.7/demo.tar.gz")
    assert "OpenCode 2.6.7 could not be downloaded" in agents("add", "local-model", "--install", plan["hash"], code=1)
    agents.web.pages["/2.6.7/demo.tar.gz"] = page
    said = agents.raw("add", "local-model", "--install", plan["hash"], "--progress", "--json")
    assert said.returncode == 0 and "1 of 1: OpenCode 2.6.7" in said.stderr and "Local model" not in said.stderr
    assert json.loads(said.stdout)["name"] == "Local model" and agents.downloads("local-model") == ["2.6.7"]
    assert agents("plan", "local-model")["items"] == []


# ---------------------------------------------------------------- the terminal


def test_a_dev_works_on_the_local_server_with_its_key(local):
    local.add()
    before = (local.tmp / "work").exists()
    with local.run() as dev:
        dev.see("Starting the local model")
        dev.state("idle")
        dev.turn("model")
        dev.see("from this computer")
        assert local.asked == [("/v1/chat/completions", f"Bearer {KEY}")]
        assert local.ensured() == [["ensure", "--for", "Dev #2", f"--pid={dev.process.pid}", "--json"]]
        env = local.agent_env()
        assert env["DIRECTOR_LOCAL_KEY"] == KEY and "OPENCODE_CONFIG" not in env
        live = [p.read_text() for p in (local.agents.data / "acp").rglob("*.json")]
        assert not alive(KEY) and KEY not in dev.vt.text() + json.dumps(dev.reports()) + "".join(live)
        assert "32768" in env["OPENCODE_CONFIG_CONTENT"] and not before
        dev.kill(signal.SIGTERM)
    assert not alive(str(local.tmp / "app/data"))


def test_no_local_model_says_so_and_starts_nothing(local):
    local.add()
    local.ensure({"error": "No local model is set up."})
    with local.run() as dev:
        dev.state("error")
        dev.see("Local model is not running: No local model is set up.")
        local.ensure(local.connection)
        dev.send("model")  # a message tries again
        dev.see("from this computer")
        assert dev.prompts() == ["model"]


def test_an_agent_on_another_model_gets_no_message(local):
    local.add("stray")
    with local.run() as dev:
        dev.state("error", 30)
        dev.see("it did not take the local model, so Director stopped it")
        assert not dev.prompts() and not local.asked


def test_an_agent_that_changes_its_model_is_stopped(local):
    local.add()
    with local.run() as dev:
        dev.state("idle")
        dev.turn("drift")
        dev.state("error")
        dev.see("It changed to another model than the local one: Director stopped it.")
        assert not alive(str(local.tmp / "app/data"))


def test_a_model_that_ends_during_the_work_is_said_plainly_and_starts_again(local):
    local.add("load")
    with local.run() as dev:
        dev.state("idle")
        dev.turn("lost")
        dev.state("error")
        dev.see("The local model stopped answering. The work so far is kept. Send a message to go on")
        assert "ECONN" not in dev.vt.text() and len(local.ensured()) == 1
        dev.turn("model")
        dev.see("from this computer")
        assert len(local.ensured()) == 2


@pytest.mark.parametrize("circle, why", [
    ("repeat 5 git push", "Stopped: it did the same thing 5 times in a row (git push)."),
    ("repeat 5 cd /a/folder/with/a/long/name && make test", "Stopped: it did the same thing 5 times in a row (make test)."),
    ("repeat 12 git config,git push", "Stopped: it kept doing the same few things (git config, git push)."),
    ("repeat 12 git add,git config,git push", "Stopped: it kept doing the same few things (git add, git config, git push)."),
])
def test_an_agent_that_goes_in_circles_is_stopped(local, circle, why):
    local.add()
    with local.run() as dev:
        dev.state("idle")
        dev.turn(circle)
        dev.state("error")
        dev.see(f"{why} Its work is kept. Nothing starts again by itself.")
        dev.pump(1)
        assert dev.prompts() == [circle] and dev.vt.states[-1] == "error"
        assert len(dev.received("session/cancel")) == 1 and len(dev.received("initialize")) == 1
        dev.turn("next")  # a person, or the lead, decides
        dev.see("echo: next")


@pytest.mark.parametrize("work", [
    "repeat 4 git push", "repeat 11 git config,git push", "repeat 24 ls,git status,git diff,make test",
    "repeat 24 edit,make test", "repeat 24 edit-diff,make test",  # change the code, run the test
])
def test_work_that_goes_on_is_not_stopped(local, work):
    local.add()
    with local.run() as dev:
        dev.state("idle")
        dev.send(work)
        dev.see("I go on")
        dev.pump(0.5)
        assert dev.vt.states[-1] == "working" and "Stopped" not in dev.vt.text() and not dev.received("session/cancel")


@pytest.mark.parametrize("turn", ["wait", "hang"])
def test_a_turn_ends_at_its_limit(local, turn):
    """Also with an agent that ignores the interruption. A message that waits is not sent by itself."""
    local.add()
    with local.run(patch={"TURN_S": 2, "CANCEL_S": 1}) as dev:
        dev.state("idle")
        dev.send(turn)
        dev.send("next")
        dev.see("the limit for one turn on the local model. Its work is kept. Nothing starts again by itself.")
        dev.state("error")
        dev.pump(1)
        assert dev.vt.states[-1] == "error" and dev.prompts() == [turn]


def test_another_agent_has_none_of_these_limits(tmp_path):
    with Acp(tmp_path, patch={"TURN_S": 0}) as dev:
        dev.state("idle")
        dev.send("repeat 13 git push")
        dev.see("I go on")
        dev.pump(1)
        assert dev.vt.states[-1] == "working" and not (tmp_path / "bin/ensure.jsonl").exists()


def test_the_check_of_the_agent_uses_the_local_model_too(local):
    local.add("stray")
    with local.run(command="probe") as dev:
        dev.until(lambda: dev.code is not None, 20)
        assert dev.code == 1 and "it did not take the local model" in dev.vt.text()
    assert os.path.exists(local.bin / "ensure.jsonl")
