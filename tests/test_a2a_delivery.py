"""What leaves, and what must not: twice, after a right was taken away, or for a question that nobody read."""
import json
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a import OTHER, PROVIDERS, ROOM, Setup, a2a, person  # noqa: E402,F401
from test_a2a_messages import look, pinged, ready, tickets  # noqa: E402
from test_a2a_shared import BOT, CHANNEL, TOKEN, Crash, setting, teams  # noqa: E402,F401

SENDS = {"discord": "/messages", "slack": "/chat.postMessage", "telegram": "/sendMessage"}


def later(monkeypatch, seconds=100):
    clock = time.time
    monkeypatch.setattr(time, "time", lambda: clock() + seconds)


def no_receipt(patch, world, answer=b"{}"):
    """The service takes the message, and its answer does not say so."""
    real = world.answer

    def lost(method, path, *more):
        out = real(method, path, *more)
        return (200, {}, answer) if method == "POST" and path.endswith(tuple(SENDS.values())) else out
    patch.setattr(world, "answer", lost)


def after_first(patch, team, change):
    """Run this as soon as one message has left."""
    service, done = team.api.service("discord").Service, []
    send = service.send

    def sent(self, *args):
        out = send(self, *args)
        if not done:
            done.append(change())
        return out
    patch.setattr(service, "send", sent)


def by_user(team, *args, text=None):
    """A command of the user while another one runs."""
    parsed = team.api.parser().parse_args(["--root", str(team.root), "--data", str(team.data), *args])
    store = team.api.Store(team.data, str(team.root))
    return {"off": team.api.switch, "set": team.api.change}[args[0]](store, parsed)


# ---------------------------------------------------------------- it may have left


@pytest.mark.parametrize("answer", [b"{}", b'{"ok": true, "result": {}}', b'{"ok": true, "ts": null, "id": null, "result": {"message_id": null}}'])
@pytest.mark.parametrize("provider", PROVIDERS)
def test_an_answer_without_a_receipt_is_never_called_unsent(a2a, monkeypatch, provider, answer):
    pinged(a2a, provider, rights={"reply": "on"})
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world, answer if provider != "telegram" or b"ok" in answer else b'{"ok": true, "result": true}')
        said = a2a("lead", "reply", "T-1", "--text", "Hello", code=5)
    assert "may have left" in said and "Nothing was sent" not in said
    assert "--again" in a2a("lead", "reply", "T-1", "--text", "Hello", code=4)
    later(monkeypatch)
    if provider == "telegram":  # it does not give back what a bot wrote
        assert "--again" in a2a("lead", "reply", "T-1", "--text", "Hello", code=4)
    else:
        assert a2a("lead", "reply", "T-1", "--text", "Hello")["result"] == "sent"
        assert tickets(a2a)[0]["a2a"]["state"] == "sent"
    assert len(a2a.world.sent) == 1


def test_another_text_does_not_pass_for_the_one_that_had_left(a2a, monkeypatch):
    pinged(a2a, rights={"reply": "on"})
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world)
        a2a("lead", "reply", "T-1", "--text", "Hello", code=5)
    later(monkeypatch)
    assert "had left after all" in a2a("lead", "reply", "T-1", "--text", "Something else", code=4)
    assert [s["text"] for s in a2a("lead", "read", "T-1")["sent"]] == ["Hello"]


@pytest.mark.parametrize("provider", ["discord", "slack"])
def test_an_answer_that_is_not_there_can_leave_again(a2a, monkeypatch, provider):
    pinged(a2a, provider, rights={"reply": "on"})
    a2a.world.fail(SENDS[provider] + "$", 502)
    a2a("lead", "reply", "T-1", "--text", "Hello", code=5)
    later(monkeypatch)
    a2a("lead", "reply", "T-1", "--text", "Hello, again")
    assert [s["text"] for s in a2a.world.sent] == ["Hello, again"]


def test_words_that_look_changed_are_for_a_person_to_judge(a2a, monkeypatch):
    pinged(a2a, "slack", rights={"reply": "on"})
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world)
        a2a("lead", "reply", "T-1", "--text", "Hello 😀", code=5)
    a2a.world.rooms["slack"][ROOM["slack"]]["messages"][-1]["text"] = "Hello :grinning:"
    later(monkeypatch)
    assert "--again" in a2a("lead", "reply", "T-1", "--text", "Hello 😀", code=4)
    assert len(a2a.world.sent) == 1


@pytest.mark.parametrize("error", ["fatal_error", "internal_error"])
def test_slack_says_that_it_does_not_know(a2a, error):
    pinged(a2a, "slack", rights={"reply": "on"})
    a2a.world.fail("/chat.postMessage$", 200, body={"ok": False, "error": error})
    assert "may have left" in a2a("lead", "reply", "T-1", "--text", "Hello", code=5)


@pytest.mark.parametrize("times", [1, 99])
def test_a_disk_that_refuses_after_the_message_left(a2a, monkeypatch, times):
    pinged(a2a, "telegram", rights={"reply": "on"})
    folder, left = a2a.api.ticket.Folder, [times]
    write = folder.write

    def refuse(self, *args, **more):
        if a2a.world.sent and left[0]:
            left[0] -= 1
            raise OSError("no space left")
        return write(self, *args, **more)
    with monkeypatch.context() as patch:
        patch.setattr(folder, "write", refuse)
        if times == 1:
            assert a2a("lead", "reply", "T-1", "--text", "Hello")["result"] == "sent"
        else:
            said = a2a("lead", "reply", "T-1", "--text", "Hello", code=1)
            assert "could not save" in said and "Nothing was sent" not in said
    assert len(a2a.saved()["items"]["T-1"]["sent"]) == (times == 1)
    if times > 1:
        later(monkeypatch)
        assert "--again" in a2a("lead", "reply", "T-1", "--text", "Hello", code=4)
    assert len(a2a.world.sent) == 1


def test_a_kill_after_the_first_part_leaves_the_rest_as_a_draft(a2a, monkeypatch):
    pinged(a2a, rights={"reply": "on"})
    text = "x" * 1990 + "\n\n" + "y" * 100

    def killed():
        raise Crash
    with monkeypatch.context() as patch, pytest.raises(Crash):
        after_first(patch, a2a, killed)
        a2a("lead", "reply", "T-1", "--text", text)
    later(monkeypatch)
    assert "1 of 2 parts" in a2a("lead", "reply", "T-1", "--text", text, code=4)
    a2a("user", "send", "T-1")
    assert [s["text"][0] for s in a2a.world.sent] == ["x", "y"]


def test_a_message_that_the_lead_starts_is_not_doubled(a2a, monkeypatch):
    ready(a2a, rights={"post": True})
    args = ("lead", "post", "team", "--channel", "general", "--file", "-")
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world)
        assert "may have left" in a2a(*args, text="News", code=5)
    assert "--again" in a2a(*args, text="News", code=4) and len(a2a.world.sent) == 1
    a2a(*args, "--again", text="News")
    a2a(*args, text="News")
    assert len(a2a.world.sent) == 3, "once its end is known, the same words can be said again"


def test_one_bot_in_two_projects_sends_two_messages(a2a, tmp_path, monkeypatch, capsys, caplog):
    folder = tmp_path / "second"
    folder.mkdir()
    second = Setup(folder, monkeypatch, capsys, caplog, a2a)
    for project, room in ((a2a, CHANNEL), (second, OTHER["discord"])):
        ready(project, channels=[{"id": room}], rights={"reply": "on"})
        project.world.say("discord", room, "Question", ping=True)
        look(project)
        project("lead", "reply", "T-1", "--text", "Thanks", "--done")
    assert [s["channel"] for s in a2a.world.sent] == [CHANNEL, OTHER["discord"]]


# ---------------------------------------------------------------- a right that was taken away


@pytest.mark.parametrize("change, words", [
    (("off", "team"), "is off"), (("set", "team", "--config", '{"rights": {"reply": "off"}}'), "Answers are off"), (("set", "team", "--config", '{"rights": {"reply": "ask"}}'), "The user sends"),
    (("set", "team", "--config", '{"channels": []}'), "no longer a channel"), (("set", "team", "--config", '{"allowed": []}'), "no longer hears"),
    (("set", "team", "--config", '{"token_env": "OTHER_BOT"}'), "was not checked")])
def test_the_next_part_stays_when_the_user_changes_their_mind(a2a, monkeypatch, change, words):
    pinged(a2a, rights={"reply": "on"})
    with monkeypatch.context() as patch:
        after_first(patch, a2a, lambda: by_user(a2a, *change))
        said = a2a("lead", "reply", "T-1", "--text", "x" * 1990 + "\n\nthe end of it", code=4)
    assert words in said and "1 of 2 parts left" in said and len(a2a.world.sent) == 1
    assert a2a.saved()["items"]["T-1"]["draft"]["text"] == "the end of it"


def test_a_second_try_asks_again_whether_it_may(a2a, monkeypatch):
    pinged(a2a, rights={"reply": "on"})
    a2a.world.fail(r"/messages$", 429, {"Retry-After": "1"}, {"retry_after": 1})
    monkeypatch.setattr(a2a.api.time, "sleep", lambda _: by_user(a2a, "off", "team"))
    assert "is off" in a2a("lead", "reply", "T-1", "--text", "Hello", code=4) and a2a.world.sent == []


def test_a_channel_that_is_no_longer_shared_closes_its_threads(teams):
    teams.say()
    teams.look("red")
    red = teams["red"]
    red.world.marks.clear()
    with red.api.Store(red.data, str(red.root)).edit(quiet=True) as box:
        item = box.data["items"]["T-1"]
        item["messages"].append({**item["messages"][0], "id": "5", "thread": item["thread"]})
        item["marks"].append({"id": "5", "mark": "seen", "tries": 0})
    setting(red, shared=[])
    assert "no longer shared" in red("lead", "reply", "T-1", "--text", "Reply", code=4)
    assert "no longer shared" in red("lead", "give-back", "T-1", code=4)
    look(red)
    assert teams.world.sent == [] and teams.world.marks == [] and red.saved()["items"]["T-1"]["marks"] == []


def test_a_refusal_does_not_use_the_limit(a2a):
    pinged(a2a, rights={"reply": "on"}, limits={"replies_hour": 1})
    for _ in range(2):
        a2a.world.fail("/messages$", 403, body={"code": 50013})
        assert "Nothing was sent" in a2a("lead", "reply", "T-1", "--text", "Hello", code=1)
    a2a.world.fail("/messages$", 502)
    a2a("lead", "reply", "T-1", "--text", "Hello", code=5)
    assert "limit" in a2a("lead", "reply", "T-1", "--text", "Hello", "--again", code=75), "it may have left, so it counts"


def test_a_clock_set_back_does_not_block_for_longer_than_an_hour(a2a, monkeypatch):
    pinged(a2a, limits={"replies_hour": 1}, rights={"reply": "on"})
    a2a("lead", "reply", "T-1", "--text", "First")
    now = int(time.time())
    monkeypatch.setitem(a2a.globals, "stamp", lambda: now - 7200)
    assert "limit" in a2a("lead", "reply", "T-1", "--text", "Again", code=75)
    monkeypatch.setitem(a2a.globals, "stamp", lambda: now - 3500)
    a2a("lead", "reply", "T-1", "--text", "Again")


# ---------------------------------------------------------------- give back


def test_a_give_back_follows_the_rules_of_a_reply(teams):
    red = teams["red"]
    teams.say()
    teams.look("red")
    setting(red, rights={"reply": "off"})
    assert "Answers are off" in red("lead", "give-back", "T-1", code=4)
    setting(red, rights={"reply": "ask"}, limits={"replies_hour": 1})
    teams.world.fail(f"{CHANNEL}/messages$", 403, body={"code": 50013})
    red("lead", "give-back", "T-1", code=1)
    assert teams.world.sent == [] and tickets(red)[0]["status"] == "todo"
    red("lead", "give-back", "T-1")  # one fixed sentence: no Send
    assert len(teams.world.sent) == 1 and len(red.saved()["counts"]["team"]["replies"]) == 1
    teams.say("Another one", ping=True)
    teams.look("red")
    assert "limit" in red("lead", "give-back", "T-2", code=75)


def test_a_give_back_without_a_receipt_leaves_one_team_with_the_request(teams, monkeypatch):
    red = teams["red"]
    teams.say()
    teams.look("red")
    with monkeypatch.context() as patch:
        no_receipt(patch, teams.world)
        assert "Nothing was sent" not in red("lead", "give-back", "T-1", code=5)
    teams.look("blue", "green", "red")
    red("lead", "reply", "T-1", "--text", "red", code=4)
    teams["blue"]("lead", "reply", "T-1", "--text", "blue")
    later(monkeypatch)
    teams.look("red")
    assert tickets(red)[0]["status"] == "canceled" and len(teams.world.sent) == 2


@pytest.mark.parametrize("change", [{"channels": [{"id": OTHER["discord"]}], "shared": [OTHER["discord"]]}, {"shared": []}, {"rights": {"reply": "off"}}])
@pytest.mark.parametrize("left", [False, True])
def test_what_a_crash_left_is_finished_only_with_the_rights_of_now(teams, monkeypatch, change, left):
    red = teams["red"]
    teams.say()
    teams.look("red")
    service = red.api.service("discord").Service
    send = service.send

    def crash(*args):
        if left:
            send(*args)
        raise Crash
    with monkeypatch.context() as patch:
        patch.setattr(service, "send", crash)
        with pytest.raises(Crash):
            red("lead", "give-back", "T-1")
    setting(red, **change)
    later(monkeypatch)
    teams.look("red")
    assert len(teams.world.sent) == left, "nothing new leaves"
    assert tickets(red)[0]["status"] == ("canceled" if left else "todo"), "and the request has one team"


def test_a_give_back_that_nobody_can_look_for_stays_open(teams, monkeypatch):
    red = teams["red"]
    teams.say()
    teams.look("red")
    with monkeypatch.context() as patch:
        no_receipt(patch, teams.world)
        red("lead", "give-back", "T-1", code=5)
    later(monkeypatch)
    real = teams.world.answer
    with monkeypatch.context() as patch:
        patch.setattr(teams.world, "answer", lambda method, path, query, *more: (403, {}, b'{"code": 50001}')
                      if path.endswith(f"{CHANNEL}/messages") and query.get("after") == red.saved()["items"]["T-1"]["request"] else real(method, path, query, *more))
        teams.look("red")
    assert red.saved()["items"]["T-1"]["giving"], "not known is not unsent"
    teams.look("red")
    assert tickets(red)[0]["status"] == "canceled"
