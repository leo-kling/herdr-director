"""Before the lead wakes: messages that go together, the quiet time, help and status answered by code, and the marks of a ticket."""
import json
import re
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a import FAKE, PROVIDERS, ROOM, Setup, a2a, person  # noqa: E402,F401
from test_a2a_images import outgoing, picture  # noqa: E402
from test_a2a_messages import conversations, look, ready, scan, ticket_commands  # noqa: E402
from test_a2a_shared import BOT, CHANNEL, Crash, teams  # noqa: E402,F401

EYES, TOOL, CHECK = "👀", "🔧", "✅"
LISTED = [person("discord"), person("discord", "lin")]


@pytest.fixture(autouse=True)
def discord_takes_marks_back(monkeypatch):
    """The stand-in service knows no DELETE: a bot that takes its own mark back."""
    serve, answer = FAKE.serve, FAKE.World.on_discord

    def on_discord(world, method, path, query, body, headers):
        before = len(world.marks)
        out = answer(world, method, path, query, body, headers)
        if method == "PUT" and len(world.marks) > before and world.marks[-1] in world.marks[:-1]:
            world.marks.pop()  # the same mark of the same bot is there once
        if method == "DELETE" and len(world.marks) > before:
            mark = world.marks.pop()
            if mark not in world.marks:
                raise FAKE.Refusal(404, {"message": "Unknown Emoji", "code": 10014})
            world.marks.remove(mark)
        return out

    def with_delete(world, port=0):
        server = serve(world, port)
        server.RequestHandlerClass.do_DELETE = server.RequestHandlerClass.handle_one
        return server
    monkeypatch.setattr(FAKE.World, "on_discord", on_discord)
    monkeypatch.setattr(FAKE, "serve", with_delete)


@pytest.fixture(autouse=True)
def the_real_quiet_time(monkeypatch):
    """The other files may turn it off for theirs."""
    default = int(re.search(r"^QUIET = (\d+)", (Path(__file__).parents[1] / "mods/director/bin/director-a2a").read_text(), re.M)[1])
    made = Setup.__init__

    def init(team, *args, **more):
        made(team, *args, **more)
        team.globals["QUIET"] = default
        team.globals["team_load"] = lambda store, saved: {"state": "idle", "since": 0, "waiting": 0}
    monkeypatch.setattr(Setup, "__init__", init)


@pytest.fixture
def clock(monkeypatch):
    """The clock of Director for these tests. The stand-in service keeps the real one."""
    class Clock:
        ahead = 0

        def set(self, *teams):
            for team in teams:
                real = team.globals["stamp"]
                monkeypatch.setitem(team.globals, "stamp", lambda real=real: real() + self.ahead)
    return Clock()


def say(team, text="hello", **more):
    return team.world.say("discord", CHANNEL, text, **more)


def ago(seconds):
    return FAKE.iso(__import__("time").time() - seconds)


def texts(team, ident="A-1"):
    return [m["text"] for m in team("user", "read", ident)["messages"]]


def wakes(team):
    return team.saved(".wake")["wakes"]


def marks(team, message):
    return [mark for _, _, number, mark in team.world.marks if number == message]


def edit(team):
    return team.api.Store(team.data, str(team.root)).edit(quiet=True)


def entries(team, what):
    return [e for e in team("lead", "log")["entries"] if e["what"] == what]


# ---------------------------------------------------------------- one thought, one conversation


def test_what_one_person_writes_in_a_row_is_one_conversation(a2a):
    ready(a2a)
    say(a2a, "my computer is dying", ping=True)
    look(a2a)
    say(a2a, "", files=["screen.png"])
    say(a2a, "did you see?")
    assert look(a2a)["added"] == 2
    row = a2a("user", "read", "A-1")
    assert [m["text"] for m in row["messages"]] == ["@acme-helper my computer is dying", "", "did you see?"] and len(conversations(a2a)) == 1
    assert "joins" not in json.dumps(row)
    assert a2a("lead", "log")["alone"] == {"answered": 0, "joined": 2, "notices": 0}
    assert "2 messages read with an earlier one" in a2a.run("lead", "log")[1]


def test_it_goes_on_after_an_answer_and_after_a_skip(a2a):
    ready(a2a, mode="talk")
    say(a2a, "hello", ping=True)
    look(a2a)
    a2a("lead", "reply", "A-1", "--text", "Hello Ada")
    say(a2a, "and tomorrow?")
    assert look(a2a)["added"] == 1 and conversations(a2a)[0]["state"] == "new", "the answer of the bot itself is not somebody else"
    a2a("lead", "read", "A-1")
    a2a("lead", "skip", "A-1")
    say(a2a, "never mind")
    assert look(a2a)["added"] == 1 and len(conversations(a2a)) == 1


@pytest.mark.parametrize("between, last", [
    ({"who": "lin", "text": "me too"}, {}),  # somebody who is listed
    ({"who": "mallory", "text": "me too"}, {}),  # or not: it still ends the thought
    ({"who": "otherbot", "text": "beep"}, {}),
    (None, {"who": "lin"}), (None, {"who": "mallory"}),
    (None, {"reply_to": "lin"}),  # it answers somebody
    (None, {"ping": "otherbot"}), (None, {"text": "@everyone look"}), (None, {"text": "<@&78> look"}), (None, {"text": "@Lin look"})])
def test_what_does_not_go_on_with_it(a2a, between, last):
    ready(a2a, allowed=LISTED)
    a2a.world.people["mallory"]["name"] = "Ada"
    before = say(a2a, "earlier", who="lin")
    say(a2a, "hello", ping=True)
    if between:
        say(a2a, **between)
    say(a2a, **{"text": "did you see?", **last, **({"reply_to": before} if "reply_to" in last else {})})
    look(a2a)
    say(a2a, "and now?", **({"who": last["who"]} if "who" in last else {}))
    look(a2a)
    assert texts(a2a) == ["@acme-helper hello"]


def test_ten_minutes_later_it_is_something_else(a2a):
    ready(a2a)
    say(a2a, "hello", ping=True, timestamp=ago(1500))
    say(a2a, "nine minutes later", timestamp=ago(960))
    say(a2a, "and nine more", timestamp=ago(420))
    look(a2a)
    assert len(texts(a2a)) == 3, "from their last message, not from the first"
    say(a2a, "a slip of the clock", timestamp=ago(3600))
    look(a2a)
    assert len(texts(a2a)) == 3
    with edit(a2a) as box:
        box.data["connections"][0]["lines"][CHANNEL].update(at=a2a.api.stamp() - 601, by=person("discord")["id"], item="A-1")
    say(a2a, "too late")
    look(a2a)
    assert len(texts(a2a)) == 3


def test_a_closed_or_forgotten_conversation_is_not_opened_again(a2a):
    ready(a2a)
    say(a2a, "hello", ping=True)
    look(a2a)
    a2a("user", "forget", "A-1")
    say(a2a, "did you see?")
    assert look(a2a)["received"] == 0 and conversations(a2a) == []


def test_somebody_who_lost_the_right_to_write_does_not_go_on(a2a):
    ready(a2a, allowed=LISTED)
    say(a2a, "hello", ping=True)
    look(a2a)
    a2a("user", "set", "team", "--config", json.dumps({"allowed": [person("discord", "lin")]}))
    say(a2a, "one more thing")
    out = look(a2a)
    assert (out["added"], out["refused"], len(texts(a2a))) == (0, 1, 1)


def test_a_flood_stays_within_the_hour_and_wakes_once(a2a):
    ready(a2a, limits={"messages_hour": 3, "quiet": 0})
    say(a2a, "0", ping=True)
    look(a2a)
    first = wakes(a2a)
    for n in range(1, 120):
        say(a2a, str(n))
    out = look(a2a)
    assert (out["added"], out["held"]) == (2, 98) and wakes(a2a) == first == {"A-1": ["team", 0]}
    a2a("lead", "read", "A-1")
    assert look(a2a, seconds=3700)["added"] == 3 and len(conversations(a2a)) == 1, "what waited comes back in the same conversation"


@pytest.mark.parametrize("provider", ["slack", "telegram"])
def test_the_other_services_keep_what_they_do(a2a, provider):
    ready(a2a, provider, mode="talk")
    a2a.world.say(provider, ROOM[provider], "hello", ping=True)
    a2a.world.say(provider, ROOM[provider], "did you see?")
    a2a.world.say(provider, ROOM[provider], "help", ping=True)
    look(a2a)
    assert a2a.world.sent == [] and sum(len(row["messages"]) for row in conversations(a2a)) == 2


def test_a_picture_waits_for_the_hour_with_the_mention_before_it(a2a):
    """Ada called the bot, then sent a picture without calling it again. Neither fits in this hour."""
    ready(a2a, allowed=LISTED, limits={"messages_hour": 1, "quiet": 0})
    say(a2a, "hello", ping=True, who="lin")
    look(a2a)
    say(a2a, "the lamp is broken", ping=True)
    say(a2a, "", files=["screen.png"])
    assert look(a2a)["held"] == 2
    say(a2a, "did you see?")
    say(a2a, "me too", who="lin")
    say(a2a, "not for the bot")
    assert look(a2a)["held"] == 1
    for _ in range(3):
        look(a2a, seconds=3700)
    assert texts(a2a) == ["@acme-helper hello", "@acme-helper the lamp is broken", "", "did you see?"] and "team" not in a2a.saved()["held"]
    assert entries(a2a, "refused") == []


def test_what_waits_for_the_hour_outlives_its_conversation(a2a):
    ready(a2a, limits={"messages_hour": 1, "quiet": 0})
    say(a2a, "the lamp is broken", ping=True)
    look(a2a)
    say(a2a, "", files=["screen.png"])
    look(a2a)
    a2a("user", "forget", "A-1")
    look(a2a, seconds=3700)
    assert [m["files"][0]["name"] for m in a2a("user", "read", "A-2")["messages"]] == ["screen.png"]


# ---------------------------------------------------------------- the same, in a channel that several teams share


def test_a_shared_channel_opens_one_thread_for_one_thought(teams):
    first = teams.say("my computer is dying")
    teams.look("red")
    teams.say("", files=["screen.png"])
    teams.say("did you see?")
    for _ in range(2):
        teams.look("blue", "green", "red")
    assert teams.took() == {"red": ["A-1"]} and list(teams.world.opened) == [first]
    assert texts(teams["red"]) == ["my computer is dying", "", "did you see?"]
    assert all(not team.saved()["open"].get("team") for team in teams.values()), "nothing waits in the other teams"
    teams["red"]("lead", "reply", "A-1", "--text", "Restart it")
    assert teams.world.sent[-1]["channel"] == first


def test_all_of_it_was_written_before_anybody_looked(teams):
    first, *_ = [teams.say(text) for text in ("my computer is dying", "it smells", "did you see?")]
    teams.look("blue", "red", "green")
    teams.look()
    assert teams.took() == {"blue": ["A-1"]} and list(teams.world.opened) == [first] and len(texts(teams["blue"])) == 3


def test_while_no_team_is_free_all_of_it_waits(teams):
    for team in teams.values():
        team.runs = False
    first = teams.say("my computer is dying")
    teams.look()
    teams.say("did you see?")
    teams.look()
    assert teams.took() == {} and teams.world.opened == {}
    assert "dying" not in json.dumps(teams["red"].saved()), "without its words"
    teams["green"].runs = True
    teams.look()
    teams.look()
    assert teams.took() == {"green": ["A-1"]} and list(teams.world.opened) == [first] and len(texts(teams["green"])) == 2


def test_the_first_message_was_deleted(teams):
    for team in teams.values():
        team.runs = False
    first, second = teams.say("my compter is dying"), teams.say("my computer is dying")
    third = teams.say("did you see?")
    teams.look()
    teams.world.delete("discord", CHANNEL, first)
    for team in teams.values():
        team.runs = True
    teams.look()
    teams.say("hello?")
    teams.look()
    teams.look()
    assert list(teams.world.opened) == [second] and teams.took() == {"red": ["A-1"]} and third
    assert texts(teams["red"]) == ["my computer is dying", "did you see?", "hello?"], "what is left is the request"


def test_another_team_that_is_named_gets_its_own_thread(teams):
    first = teams.say("my computer is dying")
    teams.look("red")
    second = teams.say("can you help?", ping="otherbot")
    third = teams.say("it is urgent")
    for _ in range(2):
        teams.look("green", "red", "blue")
    assert teams.took() == {"red": ["A-1"], "blue": ["A-1"]} and set(teams.world.opened) == {first, second} and third
    assert (len(texts(teams["red"])), len(texts(teams["blue"]))) == (1, 2), "what follows goes on with the last one"


def test_a_request_given_back_takes_what_follows_with_it(teams):
    first = teams.say("my computer is dying")
    teams.look()
    teams["red"]("lead", "read", "A-1")
    teams["red"]("lead", "give-back", "A-1")
    teams.say("did you see?")
    teams.look("red", "green")
    teams.look()
    assert teams.took() == {"red": ["A-1"], "green": ["A-1"]}
    assert len(teams.claims()) == 2 and texts(teams["green"]) == ["my computer is dying", "did you see?"] and first


@pytest.mark.parametrize("first_look", [True, False])
def test_what_follows_a_request_that_the_named_team_gave_back(teams, first_look):
    """Blue saw the first message as one for Red. The handoff changes that, also for what was written next to it."""
    red, blue = teams["red"], teams["blue"]
    teams.say("my computer is dying", ping=True)
    teams.look()
    red("lead", "read", "A-1")
    red("lead", "give-back", "A-1")
    if first_look:
        blue.runs = teams["green"].runs = False
        teams.look()  # the handoff waits: nobody is free
        blue.runs = True
    teams.say("did you see?", files=["screen.png"])
    for _ in range(3):
        teams.look("red", "blue", "green")
    assert teams.took() == {"red": ["A-1"], "blue": ["A-1"]} and len(teams.claims()) == 2
    row = conversations(blue)[0]
    assert [m["text"] for m in row["messages"]] == ["@acme-helper my computer is dying", "did you see?"] and row["messages"][1]["files"][0]["name"] == "screen.png"
    assert all(not team.saved()["open"].get("team") for team in teams.values())


def test_what_the_named_team_keeps_is_not_for_the_others(teams):
    first = teams.say("my computer is dying", ping=True)
    teams.look()
    teams.say("did you see?")
    for _ in range(2):
        teams.look("blue", "green", "red")
    assert teams.took() == {"red": ["A-1"]} and list(teams.world.opened) == [first] and len(texts(teams["red"])) == 2


@pytest.mark.parametrize("end", ["close", "forget"])
def test_after_a_close_or_a_forget_the_next_message_is_a_request(teams, monkeypatch, end):
    red = teams["red"]
    first = teams.say("my computer is dying")
    teams.look("red", "blue", "green")
    red("lead", "read", "A-1")
    red("lead", "skip", "A-1")
    teams.world.permissions |= 1 << 34
    real, archived = red.api.Call.exchange, (200, {}, json.dumps({"id": first, "thread_metadata": {"archived": True}}).encode())
    monkeypatch.setattr(red.api.Call, "exchange", staticmethod(lambda url, method, *more: archived if method == "PATCH" else real(url, method, *more)))
    red("lead" if end == "close" else "user", end, "A-1")
    second = teams.say("now the lamp", files=["screen.png"])
    teams.say("it is broken")
    for _ in range(3):
        teams.look("blue", "green", "red")
    assert list(teams.world.opened) == [first, second] and "blue" not in teams.took() and "green" not in teams.took()
    assert texts(red, "A-2") == ["now the lamp", "it is broken"] and red("user", "read", "A-2")["messages"][0]["files"]
    if end == "close":
        assert len(texts(red)) == 1, "the first one stays closed"


def test_a_forget_after_a_handoff_opens_no_second_request(teams):
    first = teams.say("my computer is dying")
    teams.look("red", "blue", "green")
    teams["red"]("lead", "read", "A-1")
    teams["red"]("lead", "give-back", "A-1")
    teams.look("blue")
    teams["red"]("user", "forget", "A-1")
    teams.say("did you see?")
    for _ in range(2):
        teams.look("red", "blue", "green")
    assert teams.took() == {"blue": ["A-1"]} and len(texts(teams["blue"])) == 2 and len(teams.claims()) == 2 and first


def test_the_same_bot_called_twice_before_it_looks(teams):
    first = teams.say("my computer is dying", ping=True)
    teams.say("did you see?", ping=True)
    teams.say("it smells")
    teams.say("hello?", ping=True)
    for _ in range(2):
        teams.look("red", "blue", "green")
    assert teams.took() == {"red": ["A-1"]} and list(teams.world.opened) == [first] and len(texts(teams["red"])) == 4
    assert wakes(teams["red"]) == {} and len(teams.claims()) == 1


def test_the_same_bot_called_twice_after_a_request_for_anybody(teams):
    first, second = teams.say("my computer is dying"), teams.say("can you look?", ping=True)
    teams.say("it is urgent", ping=True)
    for _ in range(3):
        teams.look("blue", "red", "green")
    assert teams.took() == {"blue": ["A-1"], "red": ["A-1"]} and set(teams.world.opened) == {first, second} and len(texts(teams["red"])) == 2


@pytest.mark.parametrize("asked", ["", "<@900000000000000002> and you: "])
def test_a_bot_called_after_others_could_take_it_gets_its_own_thread(teams, asked):
    """Another team may take the first message: the second one names Red, which must have it."""
    mentions = [FAKE.World.user(BOT[n], n, True) for n in ("red", "blue")] if asked else []
    first = teams.say(asked + "my computer is dying", mentions=mentions)
    second = teams.say("did you see?", ping=True)
    free, teams["red"].globals["busy"] = teams["red"].globals["busy"], lambda *_: "not now"
    teams.look("red", "blue")
    teams["red"].globals["busy"] = free
    for _ in range(2):
        teams.look("blue", "red", "green")
    assert teams.took() == {"blue": ["A-1"], "red": ["A-1"]} and set(teams.world.opened) == {first, second}


def test_a_mandate_or_a_limit_does_not_stop_what_goes_on(teams):
    teams.say("my computer is dying")
    teams.look("red")
    teams["red"].runs = False  # and requests_open is 1
    teams.say("did you see?")
    teams.look("red")
    assert len(texts(teams["red"])) == 2


@pytest.mark.parametrize("where", ["claim", "make", "join", "mid"])
def test_a_cut_loses_nothing_and_opens_no_second_thread(teams, monkeypatch, where):
    red, crash = teams["red"], lambda *_, **__: (_ for _ in ()).throw(Crash())
    first = teams.say("my computer is dying")
    teams.say("did you see?")
    with monkeypatch.context() as patch:
        if where == "mid":
            patch.setitem(red.globals, "take", lambda *args, real=red.globals["take"]: crash() if args[2] and args[2][0].get("joins") else real(*args))
        else:
            patch.setattr(red.api.Requests, where, crash) if where != "claim" else patch.setattr(red.api.service("discord").Service, "claim", crash)
        with pytest.raises(Crash):
            look(red)
    for _ in range(3):
        teams.look("red")
    teams.look()
    assert teams.took() == {"red": ["A-1"]} and list(teams.world.opened) == [first] and len(texts(red)) == 2


def test_the_service_fails_while_the_owner_is_asked(teams):
    teams.say("my computer is dying")
    teams.look("red")
    second = teams.say("did you see?")
    teams.world.fail(f"/channels/{teams.world.rooms['discord'][CHANNEL]['messages'][0]['id']}$", status=500)
    teams.look("blue")
    assert second in teams["blue"].saved()["open"]["team"] and teams.took() == {"red": ["A-1"]}, "nobody knows yet: it waits"
    teams.look("blue")
    assert teams["blue"].saved()["open"]["team"] == {} and len(teams.claims()) == 1


# ---------------------------------------------------------------- the quiet time


def test_the_load_counts_a_conversation_even_during_quiet_time(a2a):
    ready(a2a)
    say(a2a, "one", ping=True)
    say(a2a, "two", ping=True)
    look(a2a)
    assert not wakes(a2a) and a2a.saved(".wake")["waiting"] == 1
    a2a("lead", "read", "A-1")
    assert a2a.saved(".wake")["waiting"] == 0


def test_the_lead_is_told_once_it_is_quiet(a2a, clock):
    ready(a2a)
    clock.set(a2a)
    say(a2a, "my computer is dying", ping=True)
    look(a2a)
    got = a2a.saved()["items"]["A-1"]["messages"][0]["got"]
    assert wakes(a2a) == {} and a2a.saved(".wake")["looks"]["*"] == {"at": got + 15, "delay": 60}
    clock.ahead = 10
    say(a2a, "did you see?")
    look(a2a)
    clock.ahead = 20
    look(a2a)
    assert wakes(a2a) == {}, "it was quiet for 10 seconds only"
    clock.ahead = 27
    look(a2a)
    assert wakes(a2a) == {"A-1": ["team", 0]} and "*" not in a2a.saved(".wake")["looks"]
    say(a2a, "hello?")
    look(a2a)
    assert wakes(a2a) == {"A-1": ["team", 0]}, "what was said is not taken back"
    a2a("lead", "read", "A-1")
    assert wakes(a2a) == {}


def test_somebody_who_never_stops_waits_a_minute_at_most(a2a, clock):
    ready(a2a, limits={"messages_hour": 200})
    clock.set(a2a)
    for clock.ahead in range(0, 60, 10):
        say(a2a, "and", ping=True)
        look(a2a)
        assert wakes(a2a) == {}, clock.ahead
    clock.ahead = 61
    say(a2a, "and", ping=True)
    look(a2a)
    assert wakes(a2a) == {"A-1": ["team", 0]}


def test_a_slow_connection_still_tells_the_lead_in_time(a2a, clock):
    """`every` is 5 minutes: the date in the small file, that director-watch reads, does not wait for the next look."""
    ready(a2a, every=300)
    clock.set(a2a)
    say(a2a, ping=True)
    look(a2a)
    watch = scan(a2a)
    assert "a2a_due" not in watch and not watch.get("token")
    clock.ahead = 16
    assert a2a("lead", "poll")["looked"] == 0 and wakes(a2a) == {"A-1": ["team", 0]}, "no service was asked for it"
    assert [e["id"] for e in scan(a2a)["events"]] == ["A-1"]


def test_the_watch_runs_a_look_when_the_date_comes(a2a):
    ready(a2a, every=300)
    say(a2a, ping=True)
    look(a2a)
    path = a2a.data / "a2a" / f"{a2a.api.key_of(str(a2a.root))}.wake.json"
    saved = json.loads(path.read_text())
    saved["looks"]["*"]["at"] = a2a.api.stamp() - 1
    path.write_text(json.dumps(saved))
    assert scan(a2a)["a2a_due"] is True


def test_no_quiet_time_and_wrong_ones(a2a):
    ready(a2a, limits={"quiet": 0})
    say(a2a, ping=True)
    look(a2a)
    assert wakes(a2a) == {"A-1": ["team", 0]} and a2a("lead", "show", "team")["limits"]["quiet"] == 0
    for wrong in (-1, 121, "5", True, None):
        assert "quiet" in a2a("user", "set", "team", "--config", json.dumps({"limits": {"quiet": wrong}}), code=2)
    assert a2a("user", "set", "team", "--config", '{"limits": {"replies_hour": 9}}')["limits"] == {"messages_hour": 30, "replies_hour": 9, "requests_open": 1, "quiet": 0}


def test_a_clock_set_back_does_not_hold_the_lead(a2a, clock):
    ready(a2a)
    say(a2a, ping=True)
    look(a2a)
    clock.set(a2a)
    clock.ahead = -86400
    look(a2a)
    assert wakes(a2a) == {"A-1": ["team", 0]}


@pytest.mark.parametrize("change", ["poll", "set"])
def test_a_reminder_is_never_taken_back_by_a_clock_or_a_setting(a2a, clock, change):
    ready(a2a)
    clock.set(a2a)
    say(a2a, ping=True)
    look(a2a)
    clock.ahead = 16
    look(a2a)
    shown = wakes(a2a)
    clock.ahead = 5
    look(a2a) if change == "poll" else a2a("user", "set", "team", "--config", '{"limits": {"quiet": 60}}')
    assert wakes(a2a) == shown == {"A-1": ["team", 0]}
    a2a("lead", "read", "A-1")
    say(a2a, "one more thing")
    look(a2a)
    assert wakes(a2a) == {}, "another message waits for quiet"


@pytest.mark.parametrize("provider", PROVIDERS)
def test_an_upgrade_takes_no_reminder_back(a2a, provider):
    """Version 0.1.91 told the lead at once."""
    ready(a2a, provider)
    a2a.world.say(provider, ROOM[provider], "hello", ping=True)
    a2a.globals["QUIET"], quiet = 0, a2a.globals["QUIET"]
    look(a2a)
    a2a.globals["QUIET"] = quiet
    look(a2a)
    assert quiet == 15 and wakes(a2a) == {"A-1": ["team", 0]}


@pytest.mark.parametrize("provider", PROVIDERS)
def test_every_service_waits_for_quiet(a2a, provider):
    ready(a2a, provider)
    a2a.world.say(provider, ROOM[provider], "hello", ping=True)
    look(a2a)
    assert wakes(a2a) == {} and a2a.saved(".wake")["looks"]["*"]["at"] == a2a.saved()["items"]["A-1"]["messages"][0]["got"] + 15


def test_a_draft_that_is_out_of_date_waits_for_quiet_too(a2a, clock):
    ready(a2a)
    clock.set(a2a)
    say(a2a, "my computer is dying", ping=True)
    look(a2a)
    clock.ahead = 100
    a2a("lead", "reply", "A-1", "--text", "Restart it")
    say(a2a, "it smells")
    look(a2a)
    assert conversations(a2a)[0]["draft"]["stale"] and wakes(a2a) == {}
    clock.ahead = 116
    look(a2a)
    assert list(wakes(a2a)) == ["A-1"]
    a2a("lead", "reply", "A-1", "--text", "Unplug it")
    a2a("user", "discard", "A-1", "--if-revision", conversations(a2a)[0]["revision"])
    assert list(wakes(a2a)) == ["A-1"], "nothing new to wait for"


def test_messages_that_waited_for_the_hour_are_told_at_once(a2a, clock):
    ready(a2a, limits={"messages_hour": 1})
    clock.set(a2a)
    say(a2a, "one", ping=True)
    look(a2a)
    say(a2a, "two")
    look(a2a)
    a2a("lead", "read", "A-1")
    clock.ahead = 3700
    look(a2a)
    assert len(texts(a2a)) == 2 and list(wakes(a2a)) == ["A-1"]


# ---------------------------------------------------------------- help and status


@pytest.mark.parametrize("words, starts", [("help", "Ask a question"), ("Aide !", "Posez une question"), ("status?", "The team is online."), ("STATUT", "L’équipe est en ligne.")])
def test_one_word_is_answered_by_code(a2a, words, starts):
    a2a.globals["lead_runs"] = lambda store: True
    ready(a2a, mode="talk")
    asked = say(a2a, words, ping=True)
    out = look(a2a)
    look(a2a)
    (sent,) = a2a.world.sent
    assert sent["text"].startswith(starts) and sent["body"]["message_reference"]["message_id"] == asked and sent["body"]["allowed_mentions"] == {"parse": [], "replied_user": False}
    assert (out["received"], conversations(a2a), wakes(a2a), a2a.world.marks) == (0, [], {}, [])
    assert [(e["what"], e["who"], e["why"]) for e in a2a("lead", "log")["entries"]] == [("code", "Ada", "help" if starts[0] in "AP" else "status")]
    assert a2a("lead", "log")["alone"] == {"answered": 1, "joined": 0, "notices": 0} and a2a("lead", "show", "team")["today"] == {"messages": 0, "replies": 1}


def test_the_names_of_a_bot(a2a):
    """Its text has the name that the bot shows. The one of its token can be another."""
    word = a2a.api.quick.word
    def said(text, **more):
        return word({"text": text, "author": {"bot": False}, "reply_to": "", "files": [], "ping": True, "others": False, **more}, ["shop-agent", "Shop  Agent Inc."])
    assert [said(t) for t in ("@Shop Agent Inc. help", "@shop-agent : statut ?", "aide @SHOP agent inc", "@shop-agent\n/status")] == ["help", "statut", "aide", "status"]
    assert [said(t) for t in ("@Shop help", "@shop-agent helps", "@shop-agenthelp", "@shop-agent", "help", "@shop-agent status @Lin", "@shop-agent what is your status", "@shop-agent aider")] == [""] * 8
    assert said("<@&77> help", ping=False, others=True) == "help" and said("@shop-agent help", ping=False) == ""
    start = __import__("time").monotonic()
    assert said("@" + "," * 4000 + "help") == said("@a " * 60 + "help") == ""
    assert __import__("time").monotonic() - start < 0.2


def test_help_says_what_this_person_may_ask(a2a):
    ready(a2a, allowed=LISTED, mode="work", rights={"work": [person("discord")["id"]]})
    say(a2a, "help", ping=True)
    look(a2a)
    with edit(a2a) as box:
        box.data["connections"][0]["quick"]["at"] = {}
    say(a2a, "help", ping=True, who="lin")
    look(a2a)
    ada, lin = (s["text"] for s in a2a.world.sent)
    assert "ask for a change" in ada and "changes nothing" in lin and len(ada.split("\n")) == len(lin.split("\n")) == 3


@pytest.mark.parametrize("words", [{"text": "help me"}, {"text": "help", "ping": False, "reply_to": True}, {"text": "help", "files": ["a.png"]}, {"text": "helpful"}, {"text": "help status"},
                                   {"text": "help", "who": "otherbot"}])
def test_what_is_a_message_for_the_lead(a2a, words):
    """A bot too: two of them could go on for ever."""
    ready(a2a, mode="talk", allowed=[person("discord"), {**person("discord", "otherbot"), "bot": True}])
    say(a2a, "hello", ping=True)
    look(a2a)
    a2a("lead", "reply", "A-1", "--text", "Hello")
    say(a2a, **{"ping": True, **words, **({"reply_to": a2a.world.sent[0]["id"]} if "reply_to" in words else {})})
    look(a2a)
    assert len(a2a.world.sent) == 1 and len(texts(a2a)) == 2


@pytest.mark.parametrize("mode", ["check", "read"])
def test_code_answers_only_where_the_lead_may(a2a, mode):
    ready(a2a, mode=mode)
    say(a2a, "help", ping=True)
    look(a2a)
    assert a2a.world.sent == [] and texts(a2a) == ["@acme-helper help"]


def test_a_stranger_gets_nothing(a2a):
    ready(a2a, mode="talk")
    say(a2a, "status", ping=True, who="mallory")
    assert look(a2a)["refused"] == 1 and a2a.world.sent == [] and entries(a2a, "refused")[0]["why"] == "not in the list"


def test_the_words_are_no_way_to_use_up_the_replies(a2a, clock):
    ready(a2a, mode="talk", limits={"replies_hour": 6})
    clock.set(a2a)
    for clock.ahead in range(0, 400, 10):
        say(a2a, "help", ping=True)
        look(a2a)
    assert len(a2a.world.sent) == 3, "half of them stay for the lead"
    assert {e["why"] for e in entries(a2a, "refused")} == {"asked again within 30 seconds", "half of the 6 replies of this hour, the rest is for your lead"}
    assert conversations(a2a) == [] and wakes(a2a) == {}
    say(a2a, "hello", ping=True)
    look(a2a)
    assert a2a("lead", "reply", "A-1", "--text", "Hello")["result"] == "sent"


def test_a_guest_has_five_an_hour(a2a, clock):
    ready(a2a, mode="talk", people="anyone", limits={"replies_hour": 100})
    clock.set(a2a)
    for clock.ahead in range(0, 400, 31):
        say(a2a, "help", ping=True, who="mallory")
        look(a2a)
    assert len(a2a.world.sent) == 5


def requests(a2a, monkeypatch):
    """Five requests of a shared channel in five states."""
    command = ticket_commands(a2a, monkeypatch)
    a2a.globals["lead_runs"] = lambda store: True
    ready(a2a, mode="work", allowed=LISTED, rights={"work": [p["id"] for p in LISTED]}, shared=[CHANNEL], limits={"requests_open": 20, "quiet": 0})
    asked = {}
    for n, name in enumerate(("done", "doing", "review", "answered", "waiting"), 1):
        asked[name] = say(a2a, f"Request {name}: the **lamp** page [is](https://evil.example) broken @everyone and it goes on and on", who=("ada", "lin")[n % 2])
        look(a2a)
        if n < 5:
            a2a("lead", "read", f"A-{n}")
        if n < 4:
            assert command("add", f"SECRET TITLE {n}", "--from", f"A-{n}", "--message", "1") == 0
            a2a.capsys.readouterr()
    for args in (("done", "T-1"), ("set", "T-2", "--status", "doing"), ("set", "T-3", "--status", "review")):
        assert command(*args) == 0
        a2a.capsys.readouterr()
    for n in (1, 2, 4):
        a2a("lead", "reply", f"A-{n}", "--text", "Noted")
    a2a.world.sent.clear()
    return asked


def test_a_status_names_the_last_requests_by_their_own_words(a2a, monkeypatch):
    asked = requests(a2a, monkeypatch)
    say(a2a, "status", ping=True)
    look(a2a)
    (sent,) = a2a.world.sent
    head, last, *rows = sent["text"].split("\n")
    assert (head, last, len(rows)) == ("The team is online.", "The last requests here:", 5)
    assert [re.match(r"- ([\w ]+) · Request (\w+) ", row).groups() for row in rows] == [
        ("waiting", "waiting"), ("answered", "answered"), ("to be reviewed", "review"), ("being done", "doing"), ("done", "done")]
    for row, name in zip(rows, reversed(list(asked))):
        words, url = row.split(" · ")[1:]
        assert url.endswith(f"/{CHANNEL}/{asked[name]}") and len(words) <= 60
        assert not re.search(r"[*\[\]()@]|https?:", words), "their words make no link, no mention and no style"
    assert "SECRET" not in sent["text"] and "T-1" not in sent["text"] and sent["body"]["flags"] == 4


def test_a_status_says_nothing_of_what_was_taken_back(a2a, monkeypatch):
    asked = requests(a2a, monkeypatch)
    a2a.world.delete("discord", CHANNEL, asked["answered"])
    a2a.world.edit(CHANNEL, asked["doing"], "Better words")
    a2a("user", "set", "team", "--config", json.dumps({"allowed": LISTED[1:]}))  # Ada left the list
    say(a2a, "statut", ping=True, who="lin")
    look(a2a)
    rows = a2a.world.sent[0]["text"].split("\n")[2:]
    kept = [name for n, name in enumerate(asked) if (n + 1) % 2 and name != "answered"]
    assert len(rows) == len(kept) and "Request answered" not in str(rows)
    assert not any(f"Request {name}" in str(rows) for name in set(asked) - set(kept))


def test_words_that_cannot_leave_do_not_stop_the_status(a2a):
    a2a.globals["lead_runs"] = lambda store: True
    ready(a2a, mode="talk")
    with (a2a.root / ".env").open("a") as env:
        env.write("SHOP_PASSWORD=lamp-page\n")
    say(a2a, "what is lamp-page?", ping=True)
    look(a2a)
    say(a2a, "status", ping=True)
    look(a2a)
    assert "- waiting · not shown · https://" in a2a.world.sent[0]["text"] and "lamp-page" not in a2a.world.sent[0]["text"]


def test_a_status_says_nothing_of_a_thread(teams):
    """A thread can be private. The channel is not the place to repeat it."""
    first = teams.say("my computer is dying")
    teams.look("red")
    teams.world.say("discord", first, "the code of the door is 1234", ping="otherbot")
    teams.look("blue")
    assert teams.took() == {"red": ["A-1"], "blue": ["A-1"]}
    teams.say("status", ping="otherbot", who="lin")
    teams.look("blue")
    assert "No request here yet." in teams.world.sent[-1]["text"] and "door" not in str(teams.world.sent)


def test_a_word_is_known_without_asking_whose_name_it_is(teams):
    """The message itself says which bots it mentions."""
    asked = [teams.say("status", ping="otherbot"), teams.say("<@&77> help"), teams.say("help me", ping="otherbot", who="lin")]
    teams.world.rooms["discord"][CHANNEL]["messages"][1]["mention_roles"] = ["77"]  # each stand-in bot sees this role as its own
    teams.world.seen.clear()
    teams.look("blue")
    assert [s["body"]["message_reference"]["message_id"] for s in teams.world.sent] == asked[:1] and list(teams.world.opened) == asked[2:]
    assert [path for _, path, *_ in teams.world.seen if "/users/" in path] == [f"/discord/users/{BOT['blue']}"], "only to write the answer"
    assert entries(teams["blue"], "refused")[0]["why"] == "asked again within 30 seconds", "by the role too"


@pytest.mark.parametrize("by_role", [False, True])
@pytest.mark.parametrize("cmd", ["reply", "send"])
def test_a_word_just_before_a_reply_does_not_stop_it(a2a, cmd, by_role):
    a2a.globals["lead_runs"] = lambda store: True
    ready(a2a, mode="talk")
    say(a2a, "is it open on Saturday?", ping=True)
    look(a2a)
    a2a("lead", "read", "A-1")
    if cmd == "send":
        a2a("lead", "reply", "A-1", "--text", "Yes", "--image", picture(a2a))
    say(a2a, "<@&77> status", mention_roles=["77"]) if by_role else say(a2a, "status", ping=True)
    a2a("user", "send", "A-1") if cmd == "send" else a2a("lead", "reply", "A-1", "--text", "Yes")
    assert conversations(a2a)[0]["state"] == "answered" and wakes(a2a) == {} and len(texts(a2a)) == 1
    look(a2a)
    first, second = a2a.world.sent
    assert first["text"] == "Yes" and bool(first["body"].get("attachments")) == (cmd == "send") and second["text"].startswith("The team is online.")


def test_online_or_away(a2a, clock):
    ready(a2a, mode="talk")
    clock.set(a2a)
    for clock.ahead, runs, away, said in ((0, True, "", "The team is online."), (31, False, "", "The team is away"), (62, True, "you are away (M-3)", "The team is away")):
        a2a.globals.update(lead_runs=lambda store, runs=runs: runs, away=lambda store, away=away: away)
        say(a2a, "status", ping=True)
        look(a2a)
        assert a2a.world.sent[-1]["text"].startswith(said) and "No request here yet." in a2a.world.sent[-1]["text"] and "M-3" not in a2a.world.sent[-1]["text"]
    assert len(a2a.world.sent) == 3


@pytest.mark.parametrize("where, sent", [("before", 1), ("after", 1), ("noted", 0)])
def test_a_cut_never_sends_an_answer_of_code_twice(a2a, monkeypatch, where, sent):
    ready(a2a, mode="talk")
    say(a2a, "help", ping=True)
    api, send = a2a.api.service("discord").Service, a2a.api.service("discord").Service.send

    def crash(*args, **more):
        if where == "after":
            send(*args, **more)
        raise Crash
    with monkeypatch.context() as patch:
        if where == "before":
            patch.setitem(a2a.globals, "answer_code", crash)
        else:
            patch.setattr(api, "send", crash)
        try:
            look(a2a)
        except Crash:
            pass
    look(a2a)
    look(a2a)
    assert len(a2a.world.sent) == sent and conversations(a2a) == [] and a2a.saved()["connections"][0]["quick"]["ask"] == []


@pytest.mark.parametrize("status, body, again, counted", [(500, "", 0, 1), (403, {"message": "Missing Permissions", "code": 50013}, 0, 0), (429, {"message": "wait", "retry_after": 1}, 0, 0)])
def test_the_service_fails_when_the_answer_leaves(a2a, status, body, again, counted):
    ready(a2a, mode="talk")
    say(a2a, "help", ping=True)
    a2a.fail_send("/messages$", status=status, body=body)
    look(a2a)
    look(a2a)
    assert len(a2a.world.sent) == again and entries(a2a, "failed")[0]["why"].startswith("help: ")
    assert len(a2a.saved()["counts"]["team"]["replies"]) == counted, "what may have left keeps its place"
    assert a2a("lead", "log")["alone"]["answered"] == 0


def test_the_service_fails_while_a_status_is_written(a2a):
    a2a.globals["lead_runs"] = lambda store: True
    ready(a2a, mode="talk")
    first = say(a2a, "hello", ping=True)
    look(a2a)
    say(a2a, "status", ping=True)
    a2a.world.fail(f"/messages/{first}$", status=500)
    look(a2a)
    assert a2a.world.sent == []
    look(a2a)
    assert len(a2a.world.sent) == 1, "nothing had left: the next look answers"


def test_a_right_that_was_taken_back_meanwhile(a2a, monkeypatch):
    ready(a2a, mode="talk")
    say(a2a, "help", ping=True)
    with monkeypatch.context() as patch:
        patch.setitem(a2a.globals, "answer_code", lambda *_: None)
        look(a2a)
    a2a("user", "set", "team", "--config", '{"mode": "check"}')
    look(a2a)
    assert a2a.world.sent == [] and "no longer answers" in entries(a2a, "failed")[0]["why"]


def test_nobody_waits_for_an_answer_after_an_hour(a2a):
    ready(a2a, mode="talk")
    say(a2a, "help", ping=True, timestamp=ago(3700))
    look(a2a)
    assert a2a.world.sent == [] and conversations(a2a) == [] and entries(a2a, "refused")[0]["why"] == "asked while Director was closed"


def test_in_a_shared_channel_the_team_that_is_named_answers(teams):
    asked = teams.say("status", ping="otherbot")
    for _ in range(2):
        teams.look("red", "green", "blue")
    assert [(s["by"], s["channel"]) for s in teams.world.sent] == [(BOT["blue"], CHANNEL)] and teams.took() == {} and teams.world.opened == {} and asked
    request = teams.say("my computer is dying")
    teams.look("red", "blue", "green")
    teams.look()
    assert teams.took() == {"red": ["A-1"]} and list(teams.world.opened) == [request], "a word for code begins nothing"
    teams.say("help", ping="otherbot")
    teams.say("did you see?")
    teams.look("blue", "green", "red")
    teams.look()
    assert teams.took() == {"red": ["A-1"]} and len(texts(teams["red"])) == 2, "and ends nothing"


# ---------------------------------------------------------------- the marks tell the progress


def asked_for(a2a, monkeypatch, provider="discord"):
    """A change that Ada asked for, with its ticket and the command that moves it."""
    command = ticket_commands(a2a, monkeypatch)
    ready(a2a, provider, mode="work", rights={"work": [person(provider)["id"]]})
    asked = a2a.world.say(provider, ROOM[provider], "Fix the lamp page", ping=True)
    look(a2a)
    a2a("lead", "read", "A-1")

    def move(*args):
        a2a.globals["who"] = lambda store: "lead"
        assert command(*args) == 0
        a2a.capsys.readouterr()
        look(a2a)
    move("add", "Lamp page", "--from", "A-1", "--message", "1")
    return asked, move


def test_the_marks_follow_the_ticket(a2a, monkeypatch):
    asked, move = asked_for(a2a, monkeypatch)
    assert marks(a2a, asked) == [EYES, TOOL]
    a2a("lead", "reply", "A-1", "--text", "Noted")
    look(a2a)
    assert marks(a2a, asked) == [EYES, TOOL], "an answer is not the end of the work"
    move("set", "T-1", "--status", "review")
    assert marks(a2a, asked) == [EYES, TOOL]
    move("done", "T-1")
    assert marks(a2a, asked) == [EYES, CHECK]
    a2a.world.seen.clear()
    look(a2a)
    assert not [s for s in a2a.world.seen if "/reactions/" in s[1]], "said once"
    move("set", "T-1", "--status", "doing")
    assert marks(a2a, asked) == [EYES, TOOL], "opened again"
    assert all(s[1].endswith("/@me") for s in a2a.world.seen if "/reactions/" in s[1]), "its own marks only"


def test_the_last_ticket_counts_and_one_that_was_canceled_is_not_done(a2a, monkeypatch):
    asked, move = asked_for(a2a, monkeypatch)
    move("add", "Lamp page, again", "--from", "A-1", "--message", "1")
    move("done", "T-1")
    assert marks(a2a, asked) == [EYES, TOOL]
    move("set", "T-2", "--status", "canceled", "--comment", "no")
    assert marks(a2a, asked) == [EYES, CHECK]


@pytest.mark.parametrize("answered", [True, False])
def test_only_a_canceled_ticket(a2a, monkeypatch, answered):
    asked, move = asked_for(a2a, monkeypatch)
    if answered:
        a2a("lead", "reply", "A-1", "--text", "We will not do it")
    move("set", "T-1", "--status", "canceled", "--comment", "no")
    assert marks(a2a, asked) == ([EYES, CHECK] if answered else [EYES])


def test_a_check_mark_makes_room_for_the_tool(a2a, monkeypatch):
    asked, move = asked_for(a2a, monkeypatch)
    move("done", "T-1")
    a2a("lead", "reply", "A-1", "--text", "Done")
    look(a2a)
    assert marks(a2a, asked) == [EYES, CHECK]
    move("add", "One more", "--from", "A-1", "--message", "1")
    assert marks(a2a, asked) == [EYES, TOOL]


def test_a_ticket_that_ended_while_director_was_closed(a2a, monkeypatch, clock):
    asked, move = asked_for(a2a, monkeypatch)
    command = ticket_commands(a2a, monkeypatch)
    assert command("done", "T-1") == 0
    a2a.capsys.readouterr()
    clock.set(a2a)
    clock.ahead = 3 * 86400
    look(a2a)
    assert conversations(a2a)[0]["state"] == "closed" and marks(a2a, asked) == [EYES, CHECK] and move


def test_tickets_that_cannot_be_read_change_nothing(a2a, monkeypatch):
    asked, move = asked_for(a2a, monkeypatch)
    path = a2a.root / ".director/tickets.json"
    good = path.read_text()
    path.write_text("{")
    assert look(a2a)["failed"] == 0 and marks(a2a, asked) == [EYES, TOOL]
    data = json.loads(good)
    data["tickets"] = []
    path.write_text(json.dumps(data))
    look(a2a)
    assert marks(a2a, asked) == [EYES] and move, "a ticket that is gone is worked on by nobody"


@pytest.mark.parametrize("status, body", [(404, {"message": "Unknown Emoji", "code": 10014}), (500, "")])
def test_a_mark_that_cannot_be_taken_back(a2a, monkeypatch, status, body):
    asked, move = asked_for(a2a, monkeypatch)
    a2a.world.fail("/reactions/", status=status, body=body)
    move("done", "T-1")
    look(a2a)
    assert CHECK in marks(a2a, asked) and a2a.saved()["items"]["A-1"]["marks"] == []
    assert (TOOL in marks(a2a, asked)) == (status == 404), "refused: given up. Down: tried again"


@pytest.mark.parametrize("provider", ["slack", "telegram"])
def test_the_other_services_have_two_marks(a2a, monkeypatch, provider):
    asked, move = asked_for(a2a, monkeypatch, provider)
    assert len(marks(a2a, asked)) == 1
    a2a("lead", "reply", "A-1", "--text", "Noted")
    move("done", "T-1")
    assert len(marks(a2a, asked)) == 2


def test_no_mark_when_the_user_wants_none(a2a, monkeypatch):
    asked, move = asked_for(a2a, monkeypatch)
    a2a("user", "set", "team", "--config", '{"rights": {"react": false}}')
    a2a.world.seen.clear()
    move("done", "T-1")
    assert not [s for s in a2a.world.seen if "/reactions/" in s[1]] and asked


# ---------------------------------------------------------------- an old state


@pytest.mark.parametrize("provider", PROVIDERS)
def test_an_old_state_still_opens(a2a, monkeypatch, provider):
    """What this version adds is optional: a state without it is read, answered and written."""
    asked, move = asked_for(a2a, monkeypatch, provider)
    a2a.world.say(provider, ROOM[provider], "one more", ping=True)
    look(a2a)
    path = a2a.data / "a2a" / f"{a2a.api.key_of(str(a2a.root))}.json"
    saved = json.loads(path.read_text())
    assert saved["version"] == 2
    for conn in saved["connections"]:
        for name in ("lines", "quick"):
            conn.pop(name, None)
        assert "quiet" not in conn["limits"]
    for item in saved["items"].values():
        for name in ("work", "seen"):
            item.pop(name, None)
        for message in item["messages"]:
            message.pop("joins", None)
    saved["counts"]["team"].pop("joined", None)
    path.write_text(json.dumps(saved))
    look(a2a)
    assert a2a("lead", "log")["alone"] == {"answered": 0, "joined": 0, "notices": 0}
    last = list(a2a.saved()["items"])[-1]
    assert a2a("lead", "reply", last, "--text", "Hello")["result"] == "sent" and asked and move
