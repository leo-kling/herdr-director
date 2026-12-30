"""Tests of bin/director-a2a against scripts/ui-sandbox-lib/fake-a2a on loopback: no test can reach the real services."""
import io
import json
import os
import runpy
import stat
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO = Path(__file__).resolve().parents[1]
BIN = REPO / "mods/director/bin"
FAKE = SimpleNamespace(**runpy.run_path(str(REPO / "scripts/ui-sandbox-lib/fake-a2a")))
PROVIDERS = ("discord", "slack", "telegram")
ROOM = {"discord": "300000000000000001", "slack": "CGENERAL1", "telegram": "-1001234567890"}
OTHER = {"discord": "300000000000000002", "slack": "CSUPPORT1"}
A2A = SimpleNamespace(**runpy.run_path(str(BIN / "director-a2a")))


def person(provider, name="ada"):
    return {"id": FAKE.PEOPLE[name][provider], "name": FAKE.PEOPLE[name]["name"]}


class Setup:
    """A project, the stand-in services and the command, run in this process as the user, the lead or somebody else."""

    def __init__(self, tmp, monkeypatch, capsys, caplog):
        self.root, self.data = (tmp / "acme-shop").resolve(), tmp / "app/data/director"
        self.root.mkdir()
        self.data.mkdir(parents=True)
        self.git("init", "-q")
        (self.root / ".gitignore").write_text(".env\n/.director/\n")
        self.world, self.capsys, self.caplog, self.monkeypatch, self.said = FAKE.World(), capsys, caplog, monkeypatch, []
        self.server = FAKE.serve(self.world)
        monkeypatch.setenv("DIRECTOR_SECRETS", "file")
        for provider in PROVIDERS:
            monkeypatch.setenv(f"DIRECTOR_A2A_{provider.upper()}_URL", f"{self.server.url}/{provider}")
        self.api = SimpleNamespace(**runpy.run_path(str(BIN / "director-a2a")))
        self.globals = self.api.main.__globals__

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True, text=True).stdout

    def run(self, who, *args, text=None):
        """(exit code, stdout, stderr)"""
        self.globals["who"] = lambda store: who
        self.monkeypatch.setattr(sys, "stdin", io.StringIO(text or ""))
        self.caplog.clear()
        code = self.api.main(["--root", str(self.root), "--data", str(self.data), *map(str, args)])
        done = self.capsys.readouterr()
        err = "\n".join(self.caplog.messages)
        self.said.append(done.out + done.err + err)
        return code, done.out, err

    def __call__(self, who, *args, code=0, text=None):
        """The JSON of a command, or its sentence when it is refused."""
        got, out, err = self.run(who, *args, "--json", text=text)
        assert got == code, out + err
        return json.loads(out) if code == 0 else err

    def add(self, provider="discord", *args, code=0, token=True, name="Team", **config):
        config = {"channels": [{"id": ROOM[provider], "name": "general"}], "allowed": [person(provider)], **config}
        return self("user", "add", provider, "--name", name, "--config", json.dumps(config), *args,
                    *(["--secrets-file", "-"] if token else []), text=json.dumps({"token": FAKE.TOKENS[provider]}), code=code)

    def saved(self, suffix=""):
        return json.loads((self.data / "a2a" / f"{self.api.key_of(str(self.root))}{suffix}.json").read_text())


@pytest.fixture
def a2a(tmp_path, monkeypatch, capsys, caplog):
    made = Setup(tmp_path, monkeypatch, capsys, caplog)
    yield made
    made.server.shutdown()
    made.server.server_close()
    files = [p for p in made.data.rglob("*") if p.is_file() and p.parent.name != "secrets"]
    for text in [*made.said, *(p.read_text() for p in files)]:
        for token in FAKE.TOKENS.values():
            assert token not in text, "a token was written or printed"


# ---------------------------------------------------------------- connections


def test_providers_describe_every_form(a2a):
    found = a2a("lead", "providers")
    assert [p["provider"] for p in found] == list(PROVIDERS)
    for provider in found:
        assert set(provider) == {"provider", "label", "hint", "icon", "url", "fields", "rights"}
        assert [f["key"] for f in provider["fields"]] == ["token", "token_env"] and provider["fields"][0]["kind"] == "secret"
        assert all(set(r) == {"name", "why"} for r in provider["rights"])


@pytest.mark.parametrize("provider", PROVIDERS)
def test_a_connection_lives_through_every_command(a2a, provider):
    row = a2a.add(provider)
    assert row == {"id": "team", "provider": provider, "name": "Team", "enabled": True, "token_env": A2A.service(provider).ENV, "token_in": "env_file",
                   "channels": [{"id": ROOM[provider], "name": "general"}], "listen": "mentions", "people": "listed", "allowed": [person(provider)],
                   "rights": {"react": True, "reply": "ask", "post": False, "work": []}, "limits": {"tickets_hour": 10, "replies_hour": 20}, "every": 10,
                   "state": "unchecked", "checked_at": None, "detail": None, "error": None, "bot": None, "token": "saved", "waiting": 0, "drafts": 0, "held": 0,
                   "today": {"tickets": 0, "replies": 0}, "looked_at": None, "next_at": row["next_at"], "revision": 1}
    checked = a2a("dev:orders", "check", "team")
    assert (checked["state"], checked["error"], checked["problems"], checked["revision"]) == ("ok", None, [], 1), checked
    assert checked["bot"]["id"] == FAKE.BOTS[provider] and checked["detail"].endswith("· 1 channel")
    rooms = a2a("user", "channels", "team")["channels"]
    if provider != "telegram":
        assert [r["name"] for r in rooms] == ["general", "support"]
    assert "Ada" in [p["name"] for p in a2a("user", "people", "team", *(["--query", "ad"] if provider == "discord" else []))["people"]]
    changed = a2a("user", "set", "team", "--name", "Shop", "--config", '{"rights": {"reply": "on"}, "every": 30}', "--if-revision", 1)
    assert (changed["name"], changed["rights"], changed["every"], changed["revision"], changed["state"]) == (
        "Shop", {"react": True, "reply": "on", "post": False, "work": []}, 30, 2, "ok")
    assert "changed (now revision 2)" in a2a("user", "set", "team", "--name", "X", "--if-revision", 1, code=4)
    assert a2a("user", "off", "team")["next_at"] is None
    assert a2a("user", "on", "team")["enabled"]
    assert a2a("user", "rm", "team") == {"id": "team", "revision": 5, "token_left": row["token_env"]}
    assert a2a("lead", "list") == {"connections": [], "revision": 5}
    folder = a2a.data / "a2a"
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700 and all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in folder.iterdir())


def test_only_the_user_changes_a_connection(a2a):
    a2a.add()
    before = a2a.saved()
    for me in ("lead", "dev:orders"):
        for args in (("add", "discord", "--name", "X"), ("set", "team", "--config", '{"rights": {"reply": "on"}}'), ("rm", "team"), ("on", "team"), ("off", "team"),
                     ("channels", "team"), ("people", "team")):
            assert "Only the user" in a2a(me, *args, code=4)
    assert a2a.saved() == before


def test_the_terminal_says_who_runs_it(a2a, monkeypatch):
    """The real way, shared with director-chat: this test runs in no terminal of Director."""
    chat = A2A.sibling("director-chat")
    store = A2A.Store(a2a.data, str(a2a.root))
    monkeypatch.setitem(chat.speaker.__globals__, "ancestors", lambda: [(50, "herdr")])
    monkeypatch.delenv("HC_TERMINAL_ID", raising=False)
    assert A2A.who(store) == "user"
    monkeypatch.setitem(chat.speaker.__globals__, "ancestors", lambda: [(60, "bash"), (50, "herdr-core")])
    with pytest.raises(A2A.Refused, match="Run director-a2a in the terminal"):
        A2A.who(store)


@pytest.mark.parametrize("config, words", [
    ({"listen": "everything"}, "listen"), ({"people": True}, "people"), ({"rights": {"admin": True}}, "rights"), ({"rights": {"reply": True}}, "reply"),
    ({"rights": {"work": ["100000000000000009"]}}, "allowed"), ({"limits": {"tickets_hour": 0}}, "tickets_hour"), ({"limits": {"replies_hour": "9"}}, "replies_hour"),
    ({"every": 1}, "every"), ({"channels": [{"id": "general"}]}, "channels"), ({"allowed": [{"id": "Ada"}]}, "allowed"), ({"token_env": "a b"}, "token_env"),
    ({"token": "x"}, "no setting called token"), ([], "JSON object")])
def test_a_wrong_setting_changes_nothing(a2a, config, words):
    a2a.add()
    before = a2a.saved()
    assert words in a2a("user", "set", "team", "--config", json.dumps(config), code=2)
    assert a2a.saved() == before


def test_who_leaves_the_list_loses_the_right_to_ask_for_work(a2a):
    a2a.add(allowed=[person("discord"), person("discord", "lin")], rights={"work": [person("discord")["id"]]})
    row = a2a("user", "set", "team", "--config", json.dumps({"allowed": [person("discord", "lin")]}))
    assert row["rights"]["work"] == []


# ---------------------------------------------------------------- the token


def test_the_token_goes_into_env_and_nothing_else_changes(a2a):
    path = a2a.root / ".env"
    path.write_bytes(b"# shop\r\nexport API=1 # one\r\n\r\nDISCORD_BOT_TOKEN_OLD=x\r\nLAST='a b'")
    path.chmod(0o640)
    assert a2a("lead", "env") == {"path": str(path), "state": "ready", "names": ["API", "DISCORD_BOT_TOKEN_OLD", "LAST"]}
    a2a.add()
    assert path.read_bytes() == b"# shop\r\nexport API=1 # one\r\n\r\nDISCORD_BOT_TOKEN_OLD=x\r\nLAST='a b'\r\nDISCORD_BOT_TOKEN=fake-discord-token\r\n"
    assert stat.S_IMODE(path.stat().st_mode) == 0o640


def test_a_new_env_is_private_and_a_name_already_there_is_kept(a2a):
    path = a2a.root / ".env"
    a2a.add()
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    path.write_text("DISCORD_BOT_TOKEN=somebody-elses\n")
    refused = a2a.add(name="Second", code=4)
    assert "already in" in refused and "--replace" in refused and "somebody-elses" not in refused
    assert path.read_text() == "DISCORD_BOT_TOKEN=somebody-elses\n" and len(a2a.saved()["connections"]) == 1
    assert a2a.add(name="Second", token=False)["token"] == "saved"
    a2a.add("discord", "--replace", name="Third")
    assert path.read_text() == "DISCORD_BOT_TOKEN=fake-discord-token\n"


def test_an_env_that_git_could_commit_is_refused(a2a):
    (a2a.root / ".gitignore").write_text("/.director/\n")
    refused = a2a.add(code=4)
    assert "--ignore-env" in refused and not (a2a.root / ".env").exists() and a2a("lead", "env")["state"] == "not_ignored"
    a2a.add("discord", "--ignore-env")
    assert a2a.git("status", "--porcelain").strip() == "?? .gitignore"
    a2a.git("add", "-f", ".env")
    assert "tracked by Git" in a2a("user", "set", "team", "--secrets-file", "-", text='{"token": "fake-other-token"}', code=4)
    a2a.git("rm", "-q", "--cached", ".env")
    (a2a.root / ".env").rename(a2a.root / "elsewhere")
    (a2a.root / ".env").symlink_to("elsewhere")
    assert "a link" in a2a.add(name="Two", code=4) and a2a("lead", "env")["state"] == "link"
    assert a2a("lead", "show", "team")["token"] == "missing"


def test_the_token_can_stay_in_director(a2a):
    a2a.add(token_in="private")
    assert not (a2a.root / ".env").exists() and a2a("lead", "check", "team")["state"] == "ok"
    kept = list((a2a.data / "secrets").iterdir())
    assert len(kept) == 1 and stat.S_IMODE(kept[0].stat().st_mode) == 0o600
    a2a("user", "rm", "team")
    assert not list((a2a.data / "secrets").iterdir())


@pytest.mark.parametrize("line, value", [("T=abc", "abc"), ("export T = 'a b' # c", "a b"), ('T="x#y"', "x#y"), ("T=abc # note", "abc"), ("# T=abc", ""), ("XT=abc", ""),
                                         ("T=one\nT=two", "two"), ("T=", "")])
def test_env_values_are_read_as_other_tools_read_them(line, value):
    assert A2A.env_value(line, "T") == value
    assert A2A.leave_out(f"A=1\n{line}\nB=2", {"T"}) == (f"A=1\n{line}\nB=2" if line in ("# T=abc", "XT=abc") else "A=1\nB=2")


@pytest.mark.parametrize("given", ["not json", "[]", '{"key": "x"}', '{"token": "with space"}', '{"token": "x\\ny"}'])
def test_a_wrong_secret_is_refused_without_being_repeated(a2a, given):
    err = a2a("user", "add", "discord", "--name", "Team", "--secrets-file", "-", text=given, code=2)
    assert "with space" not in err


# ---------------------------------------------------------------- check


def test_check_says_each_problem_in_a_sentence(a2a):
    world = a2a.world
    world.flags, world.permissions = 0, 1 << 10
    world.rooms["discord"][OTHER["discord"]]["closed"] = True
    a2a.add(channels=[{"id": ROOM["discord"]}, {"id": OTHER["discord"], "name": "support"}])
    row = a2a("lead", "check", "team")
    assert row["state"] == "failed" and row["error"] == "The bot can read none of the channels."
    assert row["problems"][0].startswith("Message Content Intent is off") and "general: the bot lacks Read Message History, Send Messages, Add Reactions" in row["problems"][1]
    assert row["problems"][2] == "#support: the bot cannot see this channel."
    world.permissions = FAKE.EVERYTHING
    world.rooms["discord"][ROOM["discord"]]["overwrites"] = [{"id": "77", "allow": "0", "deny": str(1 << 11)}]
    row = a2a("lead", "check", "team")
    assert row["state"] == "ok" and row["channels"][0]["name"] == "general" and "#general: the bot lacks Send Messages." in row["problems"]


def test_check_of_slack_and_telegram(a2a):
    a2a.world.scopes = "chat:write,channels:read"
    a2a.world.rooms["slack"]["CGENERAL1"]["closed"] = True
    a2a.add("slack", name="S")
    row = a2a("lead", "check", "s")
    assert "lacks channels:history, groups:read, groups:history, users:read, reactions:write" in row["problems"][0] and "invite it" in row["problems"][1]
    a2a.world.privacy_off, a2a.world.webhook = False, "https://example.com/hook"
    a2a.add("telegram", name="T")
    row = a2a("lead", "check", "t")
    assert "webhook" in row["problems"][0] and "Group Privacy is on" in row["problems"][1]


@pytest.mark.parametrize("provider", PROVIDERS)
def test_a_refused_token_is_a_result(a2a, provider):
    a2a.add(provider)
    a2a.world.tokens[provider] = "changed"
    row = a2a("lead", "check", "team")
    assert row["state"] == "failed" and row["error"] == f"{A2A.service(provider).LABEL} refused the token."


@pytest.mark.parametrize("answer, words", [(dict(status=503), "HTTP 503"), (dict(status=200, body="<html>"), "cannot be read"), (dict(status=200, body="[1]"), "cannot be read"),
                                           (dict(status=429, headers={"Retry-After": "7"}), "asks to wait")])
def test_a_service_in_trouble_is_said(a2a, answer, words):
    a2a.add()
    a2a.world.fail(".", times=9, **answer)
    assert words in a2a("lead", "check", "team")["error"]


def test_nothing_answers(a2a):
    a2a.add()
    a2a.monkeypatch.setenv("DIRECTOR_A2A_DISCORD_URL", "http://127.0.0.1:9/discord")
    assert a2a("lead", "check", "team")["error"] == "Discord: nothing answers there."
    assert "nothing answers" in a2a("user", "channels", "team", code=5)
    a2a.monkeypatch.setenv("DIRECTOR_A2A_DISCORD_URL", "https://example.com")
    assert "must be an address on this machine" in a2a("lead", "check", "team")["error"]
    a2a.monkeypatch.delenv("DIRECTOR_A2A_DISCORD_URL")
    (a2a.root / ".env").unlink()
    assert "is missing in" in a2a("lead", "check", "team")["error"]
    assert "Enter the token again" in a2a("user", "channels", "team", code=5)


def test_the_command_runs_alone(a2a):
    done = subprocess.run([sys.executable, BIN / "director-a2a", "list", "--root", a2a.root, "--data", a2a.data], env=os.environ, capture_output=True, text=True, check=False)
    assert done.returncode == 0 and "No A2A connection yet" in done.stdout, done.stderr
