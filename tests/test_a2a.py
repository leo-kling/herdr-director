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

    reads = True  # the lead reads a conversation before it answers. False: a test says itself when it does

    def __init__(self, tmp, monkeypatch, capsys, caplog, beside=None):
        """beside: another Setup, whose services this one shares."""
        self.root, self.data = (tmp / "acme-shop").resolve(), tmp / "app/data/director"
        self.root.mkdir()
        self.data.mkdir(parents=True)
        self.git("init", "-q")
        (self.root / ".gitignore").write_text(".env\n/.director/\n")
        self.world, self.capsys, self.caplog, self.monkeypatch, self.said = beside.world if beside else FAKE.World(), capsys, caplog, monkeypatch, []
        self.server, self.token = beside.server if beside else FAKE.serve(self.world), {}
        monkeypatch.setenv("DIRECTOR_SECRETS", "file")
        for provider in PROVIDERS:
            monkeypatch.setenv(f"DIRECTOR_A2A_{provider.upper()}_URL", f"{self.server.url}/{provider}")
        self.api = SimpleNamespace(**runpy.run_path(str(BIN / "director-a2a")))
        self.globals = self.api.main.__globals__
        self.globals["QUIET"] = 0  # the lead is told at once: tests/test_a2a_wake.py is about the wait

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True, text=True).stdout

    def run(self, who, *args, text=None):
        """(exit code, stdout, stderr)"""
        if who == "lead" and args[0] == "reply" and self.reads and self.unread(args[1]):
            self.run("lead", "read", args[1])
        self.globals["who"] = lambda store: who
        self.monkeypatch.setattr(sys, "stdin", io.StringIO(text or ""))
        self.caplog.clear()
        code = self.api.main(["--root", str(self.root), "--data", str(self.data), *map(str, args)])
        done = self.capsys.readouterr()
        err = "\n".join(self.caplog.messages)
        self.said.append(done.out + done.err + err)
        return code, done.out, err

    def unread(self, ident):
        item = self.saved()["items"].get(ident)
        return bool(item) and item["read"] < len(item["messages"])

    def __call__(self, who, *args, code=0, text=None):
        """The JSON of a command, or its sentence when it is refused."""
        got, out, err = self.run(who, *args, "--json", text=text)
        assert got == code, out + err
        return json.loads(out) if code == 0 else err

    def add(self, provider="discord", *args, code=0, token=True, name="Team", **config):
        config = {"channels": [{"id": ROOM[provider], "name": "general"}], "allowed": [person(provider)], **config}
        private = {"token": self.token.get(provider, FAKE.TOKENS[provider])} if token else {}
        if "instructions" in config:
            private["instructions"] = config.pop("instructions")
        return self("user", "add", provider, "--name", name, "--config", json.dumps(config), *args,
                    *(["--secrets-file", "-"] if private else []), text=json.dumps(private), code=code)

    def fail_send(self, *args, **kwargs):
        """Discord reads and writes at the same path. Fail only the next POST."""
        answer = self.world.answer

        def fail(method, path, *more):
            if method == "POST" and path.endswith(("/messages", "/chat.postMessage", "/sendMessage")):
                self.world.answer = answer
                self.world.fail(*args, **kwargs)
            return answer(method, path, *more)
        self.monkeypatch.setattr(self.world, "answer", fail)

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
        assert set(provider) == {"provider", "label", "hint", "icon", "url", "fields", "rights", "create"}
        assert [f["key"] for f in provider["fields"]] == ["token", "token_env"] and provider["fields"][0]["kind"] == "secret"
        assert all(set(r) == {"name", "why"} for r in provider["rights"])


@pytest.mark.parametrize("provider", PROVIDERS)
def test_a_connection_lives_through_every_command(a2a, provider):
    row = a2a.add(provider)
    assert row == {"id": "team", "provider": provider, "name": "Team", "enabled": True, "mode": "check", "token_env": A2A.service(provider).ENV, "token_in": "env_file",
                   "channels": [{"id": ROOM[provider], "name": "general"}], "listen": "mentions", "people": "listed", "allowed": [person(provider)],
                   "rights": {"react": True, "notices": True, "reply": "ask", "post": False, "work": []}, "limits": {"messages_hour": 30, "replies_hour": 20, "requests_open": 1}, "every": 10,
                   "shared": [], "instructions": "", "requests": {"waiting": 0, "why": None}, "pins": ([{"channel": ROOM[provider], "name": "general", "state": "none", "text": "", "accepted": "", "accepted_at": None,
                   "changes": [], "author": None, "url": None, "mark": None}] if provider == "discord" else []), "live": None, "state": "unchecked", "checked_at": None, "detail": None, "error": None, "bot": None, "token": "saved", "waiting": 0, "drafts": 0, "held": 0,
                   "today": {"messages": 0, "replies": 0}, "alone": {"answered": 0, "joined": 0, "notices": 0}, "looked_at": None, "next_at": row["next_at"], "revision": 1,
                   "next": {"step": "unchecked", "text": row["next"]["text"], "link": None, "guide": f"{A2A.GUIDE}#{provider}"}}
    checked = a2a("dev:orders", "check", "team")
    assert (checked["state"], checked["error"], checked["problems"], checked["revision"]) == ("ok", None, [], 1), checked
    assert checked["bot"]["id"] == FAKE.BOTS[provider] and checked["detail"].endswith("· 1 channel")
    rooms = a2a("user", "channels", "team")["channels"]
    if provider != "telegram":
        assert [r["name"] for r in rooms] == ["general", "support"]
    assert "Ada" in [p["name"] for p in a2a("user", "people", "team", *(["--query", "ad"] if provider == "discord" else []))["people"]]
    changed = a2a("user", "set", "team", "--name", "Shop", "--config", '{"rights": {"reply": "on"}, "every": 30}', "--if-revision", 1)
    assert (changed["name"], changed["rights"], changed["every"], changed["revision"], changed["state"]) == (
        "Shop", {"react": True, "notices": True, "reply": "on", "post": False, "work": []}, 30, 2, "ok")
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
    ({"rights": {"work": ["100000000000000009"]}}, "allowed"), ({"limits": {"messages_hour": 0}}, "messages_hour"), ({"limits": {"replies_hour": "9"}}, "replies_hour"),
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
    assert a2a("lead", "env") == {"path": str(path), "state": "ready", "shared": True, "names": ["API", "DISCORD_BOT_TOKEN_OLD", "LAST"],
                                  "fits": {"discord": [], "slack": [], "telegram": []}}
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


# ---------------------------------------------------------------- what to do next


def step(a2a, which="team", who="lead"):
    out = a2a(who, "next", which)
    assert set(out) == {"connection", "provider", "step", "text", "link", "guide"} and out["guide"] == f"{A2A.GUIDE}#{out['provider']}"
    assert out["link"] is None or out["link"]["url"].startswith("https://")
    return out


def test_each_missing_step_of_a_discord_bot_in_order(a2a):
    world = a2a.world
    first = step(a2a, "discord")
    assert (first["connection"], first["step"], first["link"]["url"]) == (None, "no_token", "https://discord.com/developers/applications?new_application=true")
    world.invited["discord"], world.flags = False, 0
    a2a.add(channels=[], allowed=[])
    world.tokens["discord"] = "changed"
    assert step(a2a)["step"] == "token_refused"
    world.tokens["discord"] = FAKE.TOKENS["discord"]
    row = step(a2a, "discord")  # the service finds its connection
    assert (row["connection"], row["step"]) == ("team", "not_invited") and "in no server yet" in row["text"]
    assert row["link"] == {"label": "Invite the bot", "url": f"https://discord.com/oauth2/authorize?client_id={FAKE.APP}&scope=bot&permissions={FAKE.EVERYTHING}"}
    assert a2a("user", "channels", "team") == {"channels": [], "hidden": 0}
    world.invited["discord"] = True
    assert step(a2a)["step"] == "intent_off"
    world.flags = 1 << 18
    assert step(a2a)["step"] == "no_channel"
    a2a("user", "set", "team", "--config", json.dumps({"channels": [{"id": ROOM["discord"], "name": "general"}]}))
    assert step(a2a)["step"] == "nobody"
    a2a("user", "set", "team", "--config", json.dumps({"allowed": [person("discord")]}))
    done = step(a2a, who="dev:orders")
    assert done["step"] == "ready" and "mention the bot in #general from an account of the list" in done["text"]
    a2a("user", "off", "team")
    assert step(a2a)["step"] == "off"
    a2a("user", "on", "team")
    (a2a.root / ".env").write_text("OTHER=1\n")
    assert step(a2a)["step"] == "no_token" and "DISCORD_BOT_TOKEN is missing in" in step(a2a)["text"]
    (a2a.root / ".env").write_text("DISCORD_BOT_TOKEN=wrong/shape\n")
    assert step(a2a)["step"] == "token_refused" and "does not look like" in step(a2a)["text"]
    assert "No A2A connection is called irc" in a2a("lead", "next", "irc", code=3)


def test_the_list_says_the_step_that_the_last_check_saw_without_asking_the_service(a2a):
    a2a.world.invited["discord"] = False
    a2a.add(channels=[])
    seen = step(a2a)
    asked = len(a2a.world.seen)
    (row,) = a2a("user", "list")["connections"]
    assert row["next"] == {k: seen[k] for k in ("step", "text", "link", "guide")} and len(a2a.world.seen) == asked
    assert "setup" not in row


def test_the_next_step_when_the_service_is_down_or_closed(a2a):
    a2a.add()
    a2a.world.fail(".", status=503, times=1)
    assert step(a2a)["step"] == "unreachable"
    a2a.world.rooms["discord"][ROOM["discord"]]["closed"] = True
    closed = step(a2a)
    assert closed["step"] == "channel_closed" and "client_id=" in closed["link"]["url"]
    a2a.world.invited["discord"] = False
    assert step(a2a)["step"] == "not_invited", "taken out of the server"


def test_the_next_steps_of_slack(a2a):
    from urllib.parse import parse_qs, urlsplit
    link = urlsplit(step(a2a, "slack")["link"]["url"])
    query = parse_qs(link.query)
    assert (link.netloc, link.path, query["new_app"]) == ("api.slack.com", "/apps", ["1"])
    made = json.loads(query["manifest_json"][0])
    assert made["oauth_config"]["scopes"]["bot"] == FAKE.SCOPES.split(",") and len(made["display_information"]["name"]) <= 35
    guide = (REPO / "docs/a2a.md").read_text(encoding="utf-8")
    assert guide.count("](https://api.slack.com/apps?") == 1 and f"]({A2A.service('slack').CREATE})" in guide, "the guide opens the same app"
    a2a.world.invited["slack"], a2a.world.scopes = False, "chat:write"
    a2a.add("slack", channels=[], allowed=[])
    invited = step(a2a)
    assert invited["step"] == "not_invited" and invited["text"].endswith("write /invite @acme-helper") and invited["link"] is None
    a2a.world.invited["slack"] = True
    assert step(a2a)["step"] == "scopes_missing"
    a2a.world.scopes = FAKE.SCOPES
    assert step(a2a)["step"] == "no_channel"


def test_the_next_steps_of_telegram(a2a):
    a2a.world.privacy_off = False
    a2a.add("telegram", channels=[], allowed=[])
    invited = step(a2a)
    assert (invited["step"], invited["link"]["url"]) == ("not_invited", "https://t.me/acme_helper_bot?startgroup")
    a2a.world.webhook = "https://example.com/hook"
    assert step(a2a)["step"] == "webhook_set", "it hides the groups"
    a2a.world.webhook = ""
    a2a.world.say("telegram", ROOM["telegram"], "hello")
    assert step(a2a)["step"] == "privacy_on"
    a2a("user", "set", "team", "--config", json.dumps({"channels": [{"id": ROOM["telegram"], "name": "Acme shop"}]}))
    assert step(a2a)["step"] == "privacy_on"
    a2a.world.member = "administrator"  # sees every message
    assert step(a2a)["step"] == "nobody"
    a2a("user", "set", "team", "--config", '{"people": "anyone"}')
    assert "mention the bot in Acme shop." in step(a2a)["text"]
    a2a.world.webhook = "https://example.com/hook"
    assert step(a2a)["step"] == "webhook_set"


def test_env_names_what_looks_like_a_token_and_never_its_value(a2a):
    real = "M" + "a" * 25 + ".Gabcde." + "b" * 30
    telegram = "123456789:" + "c" * 35
    (a2a.root / ".env").write_text(f"DISCORD_TOKEN=fake-discord-token\nBOT={real}\nDISCORD_CLIENT_ID=123456789012\nPASSWORD=correct-horse\nSLACK={FAKE.TOKENS['slack']}\nTG={telegram}\nlower={real}\nDISCORD_TOKEN_TWO=\n")
    out = a2a("lead", "env")
    assert out["fits"] == {"discord": ["BOT", "DISCORD_TOKEN"], "slack": ["SLACK"], "telegram": ["TG"]}
    said = json.dumps(out)
    assert not any(value in said for value in (real, telegram, "correct-horse"))
    row = step(a2a, "slack")
    assert row["step"] == "no_token" and row["link"] is None and "SLACK is already in" in row["text"]
    a2a.add(token=False, token_env="DISCORD_TOKEN")
    assert step(a2a)["step"] == "ready"


def test_only_channels_that_the_bot_can_read_are_offered(a2a):
    world, (general, support) = a2a.world, (ROOM["discord"], OTHER["discord"])
    world.rooms["discord"][support]["closed"] = True
    world.threads = [{"id": "310", "name": "open", "type": 11, "parent_id": general}, {"id": "311", "name": "in a closed channel", "type": 11, "parent_id": support},
                     {"id": "312", "name": "private", "type": 12, "parent_id": general}, {"id": "313", "name": "private, joined", "type": 12, "parent_id": general, "joined": True},
                     {"id": "314", "name": "of a channel nobody named", "type": 11, "parent_id": "999"}]
    a2a.add(channels=[])
    out = a2a("user", "channels", "team")
    assert ([r["name"] for r in out["channels"]], out["hidden"]) == (["general", "open", "private, joined"], 4)
    world.permissions = 1 << 3  # an administrator reads everything
    assert a2a("user", "channels", "team")["hidden"] == 1
    world.permissions = 1 << 10  # it sees them, without their history
    assert a2a("user", "channels", "team")["channels"] == []


def test_choosing_channels_forgets_what_was_said_without_them(a2a):
    a2a.world.privacy_off = False
    a2a.world.say("telegram", ROOM["telegram"], "hello")
    a2a.add("telegram", channels=[])
    assert step(a2a)["step"] == "privacy_on"
    row = a2a("user", "set", "team", "--config", json.dumps({"channels": [{"id": "1001", "name": "Ada"}]}))
    assert row["next"]["step"] == "ready", "a private chat has no privacy mode"


def test_a_connection_says_whether_its_bot_is_online(a2a):
    """live.py alone writes this file: see tests/test_a2a_live.py."""
    a2a.add("discord")
    a2a("user", "check", "team")
    folder = a2a.data / "a2a/live"
    folder.mkdir(exist_ok=True)
    row = {"version": 1, "bot": FAKE.BOTS["discord"], "state": "online", "why": "", "text": "Online.", "since": 5, "until": 1 << 40, "fails": 0, "next_at": 0, "starts": [], "salt": "", "mark": ""}
    (folder / f"{FAKE.BOTS['discord']}.json").write_text(json.dumps(row))
    assert a2a("lead", "show", "team")["live"]["state"] == "online"
    assert a2a("lead", "list")["connections"][0]["live"]["since"] == 5
    assert a2a("user", "off", "team")["live"] is None


@pytest.mark.parametrize("instructions", ["-----BEGIN PRIVATE KEY-----", "use fake-discord-token"])
def test_check_instructions_before_writing_a_token(a2a, instructions):
    a2a.add(instructions=instructions, code=2)
    assert not (a2a.root / ".env").exists()
    assert a2a.api.tokens_for_copy(a2a.data, str(a2a.root)) == (set(), ())


@pytest.mark.parametrize("change", [False, True])
def test_an_interrupted_save_leaves_only_the_token_name(a2a, monkeypatch, change):
    if change:
        a2a.add(token=False)
    before = a2a.saved()["connections"] if change else []
    write = a2a.api.ticket.Folder.write

    def stop_after_env(folder, name, *args, **kwargs):
        write(folder, name, *args, **kwargs)
        if name == ".env":
            raise OSError("interrupted")

    monkeypatch.setattr(a2a.api.ticket.Folder, "write", stop_after_env)
    if change:
        a2a("user", "set", "team", "--name", "Other", "--config", '{"token_env":"NEW"}', "--secrets-file", "-", text='{"token":"fake-discord-token"}', code=1)
    else:
        a2a.add(token_env="NEW", code=1)
    assert "NEW" in a2a.api.token_names(a2a.saved(), str(a2a.root))
    assert a2a.saved()["connections"] == before


def test_only_the_user_and_lead_get_the_private_text(a2a):
    words = "Ask for the order number."
    a2a.add(instructions=words)
    for who in ("dev:orders", "lead", "user"):
        for args in (("list",), ("show", "team"), ("check", "team")):
            out = a2a(who, *args)
            row = out["connections"][0] if "connections" in out else out
            if who == "dev:orders":
                assert words not in json.dumps(out) and row["has_instructions"]
            else:
                assert row["instructions"] == words
    assert "--secrets-file" in a2a("user", "set", "team", "--config", '{"instructions":"in arguments"}', code=2)
    a2a("user", "set", "team", "--secrets-file", "-", text='{"instructions":""}')
    assert not a2a("dev:orders", "show", "team")["has_instructions"]


@pytest.mark.parametrize("linked", ["info", "exclude"])
def test_ignore_env_never_appends_through_a_link(a2a, linked):
    (a2a.root / ".gitignore").write_text("")
    path = a2a.root / ".git/info"
    if linked == "exclude":
        path = path / "exclude"
    target = a2a.root / "elsewhere"
    path.rename(target)
    path.symlink_to(target)
    exclude = a2a.root / ".git/info/exclude"
    before = exclude.read_bytes()
    a2a.add("discord", "--ignore-env", code=4)
    assert exclude.read_bytes() == before and not (a2a.root / ".env").exists()


@pytest.mark.parametrize("linked", ["worktrees", "copy", ".env"])
def test_check_never_reads_a_link_in_a_dev_copy(a2a, linked):
    a2a.add()
    path = a2a.root / ".director/worktrees/copy/.env"
    path.parent.mkdir(parents=True)
    path.write_text("DISCORD_BOT_TOKEN=stand-in")
    assert "copy" in str(a2a("lead", "check", "team")["problems"])
    link = next(p for p in (path, *path.parents) if p.name == linked)
    target = a2a.root / "elsewhere"
    link.rename(target)
    link.symlink_to(target)
    assert not a2a("lead", "check", "team")["problems"]


@pytest.mark.parametrize("endpoint, field", [("users", "username"), ("applications", "id")])
def test_a_token_echo_is_never_saved(a2a, endpoint, field):
    marker = "sample-identifier-only"
    a2a.world.tokens["discord"] = a2a.token["discord"] = marker
    a2a.add()
    a2a.world.fail(f"/{endpoint}/@me$", 200, body={"id": FAKE.BOTS["discord"], field: marker})
    a2a("lead", "check", "team")
    assert marker not in json.dumps(a2a.saved())


def test_pins_are_read_immediately_in_ordinary_channels_and_stay_private(a2a):
    channel = ROOM["discord"]
    world = a2a.world
    pinned = world.say("discord", channel, "Keep replies short", who="lin")
    world.pin(channel, pinned)
    row = a2a.add()
    assert row["pins"][0]["state"] == "other" and row["pins"][0]["author"] == "Lin"
    assert not row["pins"][0]["mark"]
    row = a2a("user", "set", "team", "--config", '{"people":"anyone"}')
    assert row["pins"][0]["text"] == "Keep replies short"
    assert a2a.saved()["connections"][0]["rules_wait"] == 1
    assert a2a("lead", "check", "team")["next"]["step"] == "rules_wait"
    a2a("user", "pin", "team", "--channel", channel, "--accept", row["pins"][0]["mark"])
    assert a2a.saved()["connections"][0]["rules_wait"] == 0
    world.edit(channel, pinned, "Use short words")
    changed = a2a("user", "check", "team")
    assert changed["pins"][0]["state"] == "changed" and changed["pins"][0]["accepted"] == "Keep replies short"
    for public in (a2a("dev:orders", "list")["connections"][0], a2a("dev:orders", "show", "team"), a2a("dev:orders", "check", "team")):
        assert public["pins"] == [{"state": "changed"}]
    a2a("user", "off", "team")
    assert a2a.saved()["connections"][0]["rules_wait"] == 0
    world.pins.clear()
    world.pin(channel, world.say("discord", channel, "Bot rules", who="otherbot"))
    assert a2a("user", "on", "team")["pins"][0]["state"] == "other"


@pytest.mark.parametrize("kind", [1, 3])
def test_direct_messages_are_never_read(a2a, kind):
    channel = ROOM["discord"]
    a2a.add()
    a2a("lead", "poll")
    a2a.world.rooms["discord"][channel]["type"] = kind
    a2a.world.seen.clear()
    assert a2a("user", "check", "team")["state"] == "failed"
    a2a("user", "people", "team", code=1)
    store = a2a.api.Store(a2a.data, str(a2a.root))
    with store.edit(quiet=True) as box:
        a2a.api.schedule(store, box, {"team": {"at": 0}})
    assert a2a("lead", "poll")["received"] == 0
    assert not any("/messages" in path for _, path, *_ in a2a.world.seen)


def test_discord_points_to_the_current_choice_for_a_channel_that_cannot_be_shared(a2a):
    channel = ROOM["discord"]
    a2a.world.rooms["discord"][channel]["type"] = 11
    a2a.add(shared=[channel])
    assert "choose Your team replies" in " ".join(a2a("user", "check", "team")["problems"])


def test_discord_check_reports_only_needed_rights_and_non_blocking_notices(a2a):
    world = a2a.world
    world.permissions, world.public = 1 << 10 | 1 << 16, True
    a2a.add(mode="read")
    (a2a.root / ".env").chmod(0o644)
    assert a2a("user", "env")["shared"]
    row = a2a("user", "check", "team")
    assert row["state"] == "ok" and row["next"]["step"] == "ready"
    assert len(row["problems"]) == 2 and "Public Bot" in row["problems"][0] and "chmod 600 .env" in row["problems"][1]
    world.permissions = 1 << 10
    assert a2a("user", "check", "team")["pins"][0]["state"] == "unreadable"
    world.invited["discord"], world.public = False, False
    invite = a2a("user", "next", "team")
    assert invite["step"] == "not_invited" and "scope=bot" in invite["link"]["url"]
