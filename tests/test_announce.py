"""scripts/announce and its job, with a server on this machine in place of Discord. The address of the webhook is a secret: nothing may print it."""
import importlib.machinery
import importlib.util
import json
import os
import re
import socket
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/announce"
TOKEN = "not-a-Real_token"
PATH = f"/api/webhooks/123456/{TOKEN}"
VERSION = "0.1.86"
# The script takes only an address of discord.com. This runs all of it, with that one rule changed.
LOCAL = f"""
import importlib.machinery, importlib.util, sys
loader = importlib.machinery.SourceFileLoader("announce", {str(SCRIPT)!r})
module = importlib.util.module_from_spec(importlib.util.spec_from_loader("announce", loader))
loader.exec_module(module)
module.WEBHOOK = r"http://127\\.0\\.0\\.1:\\d+/api/webhooks/\\d+/[\\w-]+"
module.main()
"""


@pytest.fixture(scope="module")
def announce():
    loader = importlib.machinery.SourceFileLoader("announce", str(SCRIPT))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("announce", loader))
    loader.exec_module(module)
    return module


@pytest.fixture
def discord():
    """A server that answers `status`, and keeps what it gets."""
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            server.got.append((self.command, self.path, self.headers, json.loads(body)))
            if server.status is None:
                self.wfile.write(b"this is not HTTP\r\n\r\n")
                return
            self.send_response(server.status)
            if server.status in (302, 307):
                self.send_header("Location", f"http://127.0.0.1:{server.server_port}/elsewhere/{TOKEN}")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            server.got.append((self.command, self.path, self.headers, None))
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    server.status, server.got = 200, []
    server.address = f"http://127.0.0.1:{server.server_port}{PATH}"
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def run(command, address=None):
    env = {name: value for name, value in os.environ.items() if name != "DISCORD_WEBHOOK" and not name.lower().endswith("_proxy")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    if address is not None:
        env["DISCORD_WEBHOOK"] = address
    result = subprocess.run([sys.executable, *command], env=env, text=True, encoding="utf-8", capture_output=True, timeout=60)
    said = result.stdout + result.stderr
    assert TOKEN not in said and "/webhooks/" not in said and "Traceback" not in said, "the address, or an error as it came"
    return result


def send(address):
    return run(["-c", LOCAL, VERSION], address)


# ---- the message

def test_the_message_has_the_first_sentence_five_changes_and_two_links(announce):
    changes = "\n".join(f"- Change {number} (abc123{number}, def4567)" for number in range(1, 8))
    payload = announce.message(f"# Changelog\n\n## [1.2.3] - 2026-01-02\n\nOne thing.\nAnother.\n\n### Part\n\n{changes}\n\n## [1.2.2] - 2026-01-01\n\n- Old\n", "1.2.3")
    (embed,) = payload["embeds"]
    page = "https://github.com/leo-kling/herdr-director/releases/tag/v1.2.3"
    assert embed["title"] == "Director 1.2.3 is out" and embed["url"] == page
    assert embed["description"] == (
        "One thing. Another.\n\n- Change 1\n- Change 2\n- Change 3\n- Change 4\n- Change 5\n- and 2 more\n\n"
        f"[All the changes]({page}) · [How to update](https://leok.dev/director/docs/updating/)")
    assert payload["allowed_mentions"] == {"parse": []} and payload["flags"] == 4096


@pytest.mark.parametrize("change, line", [
    ("fix: something (abc1234)", "fix: something"),
    ("It does this. It also does that (abc1234)", "It does this"),
    ("It goes on\n  under its first line (abc1234)", "It goes on under its first line"),
    ("Read [the guide](docs/updating.md) first (abc1234)", "Read the guide first"),
    ("**Bold** " + "word " * 60 + "(abc1234)", "Bold " + "word " * 38 + "word…"),
])
def test_a_change_becomes_one_short_line(announce, change, line):
    text = announce.message(f"## [1.2.3] - 2026-01-02\n\n- {change}\n- Next\n", "1.2.3")["embeds"][0]["description"]
    assert text.split("\n")[:2] == [f"- {line}", "- Next"]


def test_a_long_introduction_keeps_the_links(announce):
    text = announce.message("## [1.2.3]\n\n" + "word " * 2000 + "\n\n- Change\n", "1.2.3")["embeds"][0]["description"]
    assert len(text) == 4096 and text.endswith("(https://leok.dev/director/docs/updating/)")


def test_every_version_of_the_changelog_gives_a_message(announce):
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    versions = re.findall(r"^## \[([^\]]+)\]", text, re.M)
    assert VERSION in versions
    for version in versions:
        description = announce.message(text, version)["embeds"][0]["description"]
        assert description.startswith("- ") or "\n- " in description, version
        assert len(description) < 2000 and not re.search(r"\([0-9a-f]{7}[,)]", description), version


# ---- what is sent

def test_show_prints_the_message_and_sends_nothing(discord):
    result = run([SCRIPT, VERSION, "--show"], discord.address)
    assert result.returncode == 0 and json.loads(result.stdout)["embeds"][0]["title"] == f"Director {VERSION} is out"
    assert not discord.got


def test_the_message_is_sent_once(announce, discord):
    result = send(discord.address + "\n")  # a secret pasted with the end of its line
    assert (result.returncode, result.stdout, result.stderr) == (0, f"{VERSION} is announced on Discord.\n", "")
    ((method, path, headers, payload),) = discord.got
    assert (method, path) == ("POST", PATH + "?wait=true")
    assert headers["Content-Type"] == "application/json" and headers["User-Agent"].startswith("DiscordBot (https://")
    assert payload == announce.message((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"), VERSION)


@pytest.mark.parametrize("address", [None, "", " \n"])
def test_without_the_secret_nothing_is_sent_and_nothing_fails(address):
    result = run([SCRIPT, VERSION], address)
    assert result.returncode == 0 and not result.stderr
    assert result.stdout.startswith("::notice::") and "not announced" in result.stdout and result.stdout.count("\n") == 1


@pytest.mark.parametrize("status", [401, 404, 429, 500, 302, 307])
def test_an_answer_that_is_not_2xx_is_an_error(discord, status):
    discord.status = status
    result = send(discord.address)
    assert result.returncode == 1 and not result.stdout and f"Discord answered {status}" in result.stderr
    assert len(discord.got) == 1  # a redirection is not followed


def test_an_answer_that_is_not_http_is_an_error(discord):
    discord.status = None
    result = send(discord.address)
    assert result.returncode == 1 and "cannot be read" in result.stderr


def test_a_server_that_cannot_be_reached_is_an_error():
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    result = send(f"http://127.0.0.1:{port}{PATH}")  # closed: it refuses at once
    assert result.returncode == 1 and "cannot be reached" in result.stderr


@pytest.mark.parametrize("address", [
    f"http://discord.com{PATH}", f"https://discord.com.example.com{PATH}", f"https://discord.com{PATH}/github",
    f"https://discord.com{PATH}\nmore", f"https://discord.com/api/webhooks/{TOKEN}", TOKEN,
])
def test_a_wrong_address_is_refused(address):
    result = run([SCRIPT, VERSION], address)
    assert result.returncode == 1 and "is not the address of a webhook" in result.stderr


@pytest.mark.parametrize("args, why", [
    ([], "give the version"), (["v0.1.86"], "give the version"), (["0.1.86", "0.1.85"], "give the version"), (["999.0.0"], "no section for 999.0.0"),
])
def test_a_wrong_version_is_refused(args, why):
    result = run([SCRIPT, *args])
    assert result.returncode == 1 and why in result.stderr


# ---- the job

def test_the_job_runs_after_publish_only_for_a_push_and_one_step_has_the_secret():
    yaml = pytest.importorskip("yaml", reason="needs PyYAML, which GitHub's part has")
    text = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
    jobs = yaml.safe_load(text)["jobs"]
    job = jobs["announce"]
    assert set(job["needs"]) == {"release", "publish"} and "permissions" not in job

    # The version comes from the job "release", which only a push starts. With "Run workflow" it is empty.
    assert "github.event_name == 'push'" in jobs["release"]["if"] and "inputs." not in json.dumps(job)

    def runs(version, publish):
        condition = job["if"].strip("${} ").replace("!cancelled()", "True").replace("&&", "and")
        condition = condition.replace("needs.release.outputs.version", repr(version)).replace("needs.publish.result", repr(publish))
        return eval(condition, {"__builtins__": {}})

    assert runs("0.1.87", "success")
    assert not runs("", "success")  # Run workflow
    assert not runs("0.1.87", "failure") and not runs("0.1.87", "skipped")

    checkout, say = job["steps"]
    assert checkout["with"] == {"ref": "v${{ needs.release.outputs.version }}", "persist-credentials": False}
    assert say["env"] == {"DISCORD_WEBHOOK": "${{ secrets.DISCORD_WEBHOOK }}"} and say["run"] == 'scripts/announce "$VERSION"'
    # Nowhere else: not in the job, not in another step or job.
    assert text.count("secrets.") == 1 and "secrets: inherit" not in text
    assert os.access(SCRIPT, os.X_OK)
