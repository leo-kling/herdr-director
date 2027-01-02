"""A2A across worktrees, delays and several connections. All services run on loopback."""
import json
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a import A2A, FAKE, OTHER, ROOM, Setup, a2a  # noqa: E402,F401
from test_a2a_messages import look, pinged, ready  # noqa: E402
from test_worktree import lab, put  # noqa: E402,F401


@pytest.mark.parametrize("where", ["env_file", "private"])
def test_a_dev_copy_omits_every_line_with_the_current_bot_token(lab, monkeypatch, where):
    monkeypatch.setenv("DIRECTOR_SECRETS", "file")
    lab.env["DIRECTOR_SECRETS"] = "file"
    store = A2A.Store(lab.base / "herdr/data/director", str(lab.root))
    conn = {"id": "team", "provider": "discord", "token_env": "DISCORD_BOT_TOKEN", "token_in": where,
            "enabled": False, "channels": [], "allowed": [], "rights": {}, "limits": {}, "key": "k"}
    with store.edit() as box:
        box.data["connections"].append(conn)
    token = FAKE.TOKENS["discord"]
    primary = f"export DISCORD_BOT_TOKEN='{token}'\n"
    if where == "private":
        store.secrets.write(store.entry(conn), {"token": token})
        primary = ""
    keep = "API=1\nAPP_BOT=fake-other-token\n"
    aliases = f"BOT={token}\n# DISCORD_BOT_TOKEN={token}\nHEADER=\"Bot {token}\"\n"
    put(lab.root / ".env", primary + aliases + keep)
    put(lab.root / ".env.local", aliases + keep)
    lab.add("one")
    for name in (".env", ".env.local"):
        assert (lab.copies / "one" / name).read_text() == keep
    if where == "private":
        store.secrets.write(store.entry(conn), {"token": None})
    else:
        put(lab.root / ".env", aliases + keep)
    result = lab.add("two")
    assert result["copied"] == [] and len(result["skipped"]) == 2
    assert all("A2A token" in row["reason"] and token not in row["reason"] for row in result["skipped"])


@pytest.mark.parametrize("provider", ["discord", "slack"])
def test_a_weekend_question_can_be_read_and_answered(a2a, provider):
    ready(a2a, provider, rights={"reply": "on"})
    then = int(time.time()) - 60 * 3600
    if provider == "slack":
        with a2a.api.Store(a2a.data, str(a2a.root)).edit(quiet=True) as box:
            box.data["cursors"]["team"][ROOM[provider]]["after"] = f"{then - 60}.000001"
        a2a.world.say(provider, ROOM[provider], "Friday question", ping=True, ts=f"{then}.000001")
    else:
        a2a.world.say(provider, ROOM[provider], "Friday question", ping=True, timestamp=a2a.api.iso(then))
    assert look(a2a)["received"] == 1
    look(a2a)
    assert "A-1" in a2a.saved(".wake")["wakes"]
    assert a2a("lead", "read", "A-1")["unread"] == 1
    assert a2a("lead", "reply", "A-1", "--text", "Yes")["result"] == "sent"


@pytest.mark.parametrize("draft", [False, True])
def test_unread_and_drafts_close_seven_days_after_receipt(a2a, monkeypatch, draft):
    pinged(a2a)
    got = a2a.saved()["items"]["A-1"]["messages"][0]["got"]
    now = got + 12 * 3600
    monkeypatch.setitem(a2a.globals, "stamp", lambda: now)
    if draft:
        a2a("lead", "reply", "A-1", "--text", "Yes")
    now = got + 7 * 86400 - 1
    look(a2a)
    assert a2a("user", "read", "A-1")["state"] == ("draft" if draft else "new")
    now += 1
    look(a2a)
    assert a2a.saved()["items"]["A-1"]["closed_at"] == now
    assert not a2a("lead", "inbox")["items"]


def test_a_weekend_draft_can_still_leave(a2a, monkeypatch):
    pinged(a2a)
    a2a("lead", "reply", "A-1", "--text", "Yes")
    now = time.time() + 60 * 3600
    monkeypatch.setattr(time, "time", lambda: now)
    look(a2a)
    assert a2a("lead", "list")["connections"][0]["drafts"] == 1
    assert a2a("user", "send", "A-1")["result"] == "sent"


def test_ordinary_local_settings_can_be_used_in_sentences(a2a):
    pinged(a2a, rights={"reply": "on"})
    with (a2a.root / ".env").open("a") as env:
        env.write("DB_PASSWORD='root'\nPOSTGRES_PASSWORD=postgres\nADMIN_PASSWORD=admin\nDB_PASS=test\nAUTH=enabled\n")
    text = "The admin test is enabled at the root of the postgresql project."
    assert a2a("lead", "reply", "A-1", "--text", text)["result"] == "sent"


@pytest.mark.parametrize("name,value", [
    ("API_TOKEN", "test"), ("accessKey", "root"), ("session_secret", "enabled"),
    ("DB_PASSWORD", "Root"), ("DB_PASSWORD", "root1234"), ("AUTH", "http://localhost:3000")])
def test_a_refusal_names_the_setting_without_its_value(a2a, name, value):
    pinged(a2a, rights={"reply": "on"})
    with (a2a.root / ".env").open("a") as env:
        env.write(f"{name}={value}\n")
    reason = a2a("lead", "reply", "A-1", "--file", "-", text=f"Here is {value}.", code=2)
    assert name in reason and value not in reason and not a2a.world.sent


@pytest.mark.parametrize("provider", ["discord", "telegram"])
@pytest.mark.parametrize("limit", [6, 30])
def test_only_the_connection_limit_holds_back_every_answer(a2a, provider, limit):
    ready(a2a, provider, people="anyone", rights={"reply": "on"}, limits={"messages_hour": limit})
    a2a.world.say(provider, ROOM[provider], "Where is the guide?", ping=True)
    for n in range(6):
        a2a.world.say(provider, ROOM[provider], str(n), who="lin", ping=True)
    assert look(a2a)["held"] == 1
    a2a("lead", "read", "A-1")
    look(a2a)
    reply = ("lead", "reply", "A-1", "--text", "In the shop.")
    if limit == 6:
        assert "next hour" in a2a(*reply, code=4)
        assert not a2a.world.sent
    else:
        assert a2a(*reply)["result"] == "sent"
    assert look(a2a, seconds=3601)["received"] == 1


@pytest.mark.parametrize("provider,hint", [("discord", "Discord Markdown"), ("telegram", "plain text"), ("slack", "*bold* with one star")])
def test_read_says_how_to_format_an_answer(a2a, provider, hint):
    pinged(a2a, provider)
    code, text, _ = a2a.run("lead", "read", "A-1")
    assert code == 0 and hint in text.split("--- end of outside text")[-1]


@pytest.mark.parametrize("provider", ["discord", "slack"])
def test_check_warns_about_two_local_readers_of_one_channel(a2a, provider, tmp_path, monkeypatch, capsys, caplog):
    ready(a2a, provider)
    folder = tmp_path / "beside"
    folder.mkdir()
    other = Setup(folder, monkeypatch, capsys, caplog, a2a)
    other.data = a2a.data
    other.add(provider, channels=[{"id": OTHER[provider]}])
    assert not other("user", "check", "team")["problems"]
    other("user", "set", "team", "--config", json.dumps({"channels": [{"id": ROOM[provider]}]}))
    for project in (other, a2a):
        checked = project("user", "check", "team")
        assert checked["state"] == "ok" and not checked["error"]
        assert any("two answers" in problem for problem in checked["problems"])
    other("user", "off", "team")
    assert not a2a("user", "check", "team")["problems"]
    a2a.add(provider, name="Second", token=False)
    assert any("two answers" in p for p in a2a("user", "check", "second")["problems"])


@pytest.mark.parametrize("fails", [False, True])
def test_a_slow_service_cannot_keep_the_next_one_waiting(a2a, monkeypatch, fails):
    ready(a2a, "discord")
    a2a.add("slack", name="Second")
    look(a2a)
    from threading import Event
    real, fast = a2a.globals["look_at"], Event()
    a2a.world.say("slack", ROOM["slack"], "hello", ping=True)

    def slow(store, saved, conn, plan, until, out):
        if conn["provider"] == "discord":
            assert fast.wait(3), "Slack must publish while Discord is still waiting"
            assert a2a.saved(".wake")["wakes"] == {"A-1": ["second", 0]}
            if fails:
                a2a.world.fail("/messages", 500)
        real(store, saved, conn, plan, until, out)
        if conn["provider"] == "slack":
            fast.set()

    monkeypatch.setitem(a2a.globals, "look_at", slow)
    out = look(a2a)
    assert (out["looked"], out["failed"], out["received"]) == (2, int(fails), 1)


def test_a_migrated_group_warns_without_adding_it_or_stopping_the_others(a2a):
    old, new, other = ROOM["telegram"], "-1009999999999", "-1008888888888"
    for room in (new, other):
        a2a.world.rooms["telegram"][room] = {"name": "another", "messages": []}
    ready(a2a, "telegram", channels=[{"id": old}, {"id": other}], listen="all")
    a2a.world.say("telegram", new, "", migrate_to_chat_id=-1007777777777)
    look(a2a)
    assert not a2a("lead", "show", "team")["error"]
    a2a.world.say("telegram", old, "", migrate_to_chat_id=int(new))
    a2a.world.say("telegram", new, "Outside the list", ping=True)
    a2a.world.say("telegram", other, "Still here", ping=True)
    assert look(a2a)["received"] == 1
    assert a2a("lead", "read", "A-1")["channel"] == other
    look(a2a)
    row = a2a("lead", "list")["connections"][0]
    assert old in row["error"] and "new ID" in row["error"] and "Channels" in row["error"]
    assert {room["id"] for room in row["channels"]} == {old, other}
    assert "new ID" in a2a("user", "check", "team")["error"]
    a2a("user", "set", "team", "--config", json.dumps({"channels": [{"id": new}, {"id": other}]}))
    look(a2a)
    assert not a2a("lead", "show", "team")["error"]
    a2a.world.say("telegram", new, "Now listed", ping=True)
    assert look(a2a)["received"] == 1


@pytest.mark.parametrize("restart", ["acknowledged", "closed", "legacy"])
def test_telegram_update_numbers_can_restart_lower_after_a_quiet_week(a2a, monkeypatch, restart):
    ready(a2a, "telegram")
    room = ROOM["telegram"]
    a2a.world.say("telegram", room, "First", ping=True)
    assert look(a2a)["received"] == 1
    if restart == "acknowledged":
        assert look(a2a)["received"] == 0
        assert not a2a.world.updates
        assert a2a.saved()["cursors"]["team"]["*"]["after"] == "0"
    elif restart == "legacy":
        with a2a.api.Store(a2a.data, str(a2a.root)).edit(quiet=True) as box:
            cursor = box.data["cursors"]["team"]["*"]
            box.data["cursors"]["team"]["*"] = {k: cursor[k] for k in ("after", "rooms")}
    later = time.time() + 8 * 86400
    monkeypatch.setattr(time, "time", lambda: later)
    a2a.world.updates.clear()  # Telegram keeps only a day
    a2a.world.say("telegram", room, "Back", ping=True)
    a2a.world.updates[-1]["update_id"] = 40
    assert look(a2a)["received"] == 1
    assert look(a2a)["received"] == 0


def test_a_crash_during_telegram_confirmation_does_not_repeat_messages(a2a):
    ready(a2a, "telegram")
    a2a.world.say("telegram", ROOM["telegram"], "First", ping=True)
    assert look(a2a)["received"] == 1
    saved = a2a.saved()["cursors"]["team"]["*"]
    a2a.world.say("telegram", ROOM["telegram"], "Next", ping=True)
    store = a2a.api.Store(a2a.data, str(a2a.root))
    service = store.service(a2a.saved()["connections"][0], 5)
    assert len(service.look({"rooms": saved["rooms"]}, saved)["messages"]) == 1  # killed before saving
    assert look(a2a)["received"] == 1
    assert look(a2a)["received"] == 0
    assert len(a2a.saved()["items"]["A-1"]["messages"]) == 2


@pytest.mark.parametrize("count,expected", [(200, "100"), (950, "At least 800")])
def test_slack_reports_a_minimum_only_when_history_has_more_pages(a2a, count, expected):
    ready(a2a, "slack")
    for n in range(count):
        a2a.world.say("slack", ROOM["slack"], str(n))
    out = look(a2a)
    assert out["skipped"] == min(count, 900) - 100
    assert out.get("skipped_at_least", False) == (count > 900)
    entries = a2a("user", "log", "--limit", "300")["entries"]
    assert [row["why"] for row in entries if row["what"] == "skipped"] == [f"{expected} older messages were left out after a pause"]
