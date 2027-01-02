"""Discord notices, using the local service, the real commands and a clock we can move."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a import FAKE, ROOM, a2a, person  # noqa: E402,F401
from test_a2a_messages import look, ready, ticket_commands  # noqa: E402
from test_a2a_shared import CHANNEL, teams  # noqa: E402,F401
from test_a2a_wake import edit, say  # noqa: E402


def start(team, since=120, **config):
    clock = {"state": "working" if since else "idle", "since": since, "now": team.api.stamp()}
    team.globals.update(stamp=lambda: clock["now"], lead_runs=lambda store: True)
    if hasattr(team.api, "team_load"):
        team.globals["team_load"] = team.api.team_load
    load = team.api.service("load")
    facts = load.facts
    team.monkeypatch.setattr(load, "facts", lambda *args: {**facts(*args), **clock})
    if not hasattr(team, "runs"):
        ready(team, **{"mode": "talk", **config})
    return clock


def sent(team):
    return [s["text"] for s in team.world.sent]


def test_busy_now_and_free_after_a_minute(a2a):
    clock = start(a2a, since=0, people="anyone")
    first = say(a2a, "Can you check this?", ping=True)
    look(a2a)
    clock["now"] += 59
    look(a2a)
    assert not sent(a2a)
    clock["now"] += 1
    look(a2a)
    assert len(sent(a2a)) == 1 and a2a.world.sent[0]["body"]["message_reference"]["message_id"] == first
    clock.update(state="working", since=120)
    say(a2a, "Can you check this too?", ping=True)
    say(a2a, "Bonjour, pouvez-vous regarder ?", ping=True, who="lin")
    look(a2a)
    look(a2a)
    assert len(sent(a2a)) == 2 and "équipe" in sent(a2a)[1]
    item = a2a.saved()["items"]["A-1"]
    assert item["state"] == "new" and item["revision"] == 3 and not item["sent"] and not item["answered"]
    a2a("lead", "reply", "A-1", "--text", "All fixed")
    clock["now"] += 1801
    look(a2a)
    assert len(sent(a2a)) == 3 and sent(a2a)[-1] == "All fixed"


def test_only_requests_get_a_notice(a2a):
    start(a2a, allowed=[person("discord"), person("discord", "otherbot")])
    for text in ("thanks!", "Merci beaucoup 🙏", "OK", "👍", "No reply needed.", "Pas besoin de répondre", "Never mind"):
        say(a2a, text, ping=True)
    say(a2a, "Can you help?", who="otherbot", ping=True)
    look(a2a)
    assert not sent(a2a)
    say(a2a, "Thanks! Could you check again?", ping=True)
    look(a2a)
    assert len(sent(a2a)) == 1


def test_a_pause_and_a_send_in_progress_are_quiet(a2a):
    start(a2a)
    a2a.globals["away"] = lambda store: "away"
    say(a2a, "Why?", ping=True)
    look(a2a)
    a2a.globals.update(away=lambda store: "", lead_runs=lambda store: False)
    look(a2a)
    a2a.globals["lead_runs"] = lambda store: True
    with edit(a2a) as box:
        box.data["items"]["A-1"]["sending"] = {"unknown": None, "at": a2a.globals["stamp"]()}
    look(a2a)
    assert not sent(a2a)
    with edit(a2a) as box:
        box.data["items"]["A-1"].pop("sending")
    look(a2a)
    assert len(sent(a2a)) == 1


def test_a_cut_after_discord_took_it_never_repeats_a_notice(a2a, monkeypatch):
    start(a2a)
    say(a2a, "Can you help?", ping=True)
    service = a2a.api.service("discord").Service
    send = service.send

    def cut(*args):
        send(*args)
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        patch.setattr(service, "send", cut)
        with pytest.raises(KeyboardInterrupt):
            look(a2a)
    look(a2a)
    assert len(sent(a2a)) == 1


def test_notices_share_the_hour_with_help_and_leave_a_reply(a2a):
    start(a2a, people="anyone", limits={"replies_hour": 4})
    say(a2a, "help", ping=True)
    for who in ("ada", "lin", "mallory"):
        say(a2a, "Can you help?", who=who, ping=True)
    look(a2a)
    look(a2a)
    assert len(sent(a2a)) == 2
    a2a("lead", "reply", "A-1", "--text", "Yes")
    assert sent(a2a)[-1] == "Yes"


def test_a_notice_in_a_claim_never_counts_as_a_bot_turn(teams):
    red = teams["red"]
    start(red)
    asked = teams.say("Can you help?")
    teams.look("red", "blue")
    teams.look("red", "blue")
    assert [s["channel"] for s in teams.world.sent] == [asked]
    for team in (red, teams["blue"]):
        assert team.saved()["cursors"]["team"][f"{CHANNEL}:{asked}"]["runs"] == 0
    teams.world.say("discord", asked, "Can you also help?", ping="otherbot")
    teams.look("blue")
    assert len(sent(red)) == 1


def test_three_in_ten_minutes_and_the_oldest_go_first(a2a):
    clock = start(a2a, since=1200, people="anyone")
    requests = []
    for n in range(5):
        who = f"person{n}"
        a2a.world.people[who] = {"name": who, "discord": str(100000000000000010 + n)}
        requests.append(say(a2a, "What happened?", who=who, ping=True))
    look(a2a)
    clock["now"] += 599
    look(a2a)
    assert len(sent(a2a)) == 3 and all("very busy" in text for text in sent(a2a))
    assert "2 requests" in sent(a2a)[2] or "2 other requests" in sent(a2a)[2]
    clock["now"] += 1
    look(a2a)
    assert [s["body"]["message_reference"]["message_id"] for s in a2a.world.sent] == requests


def test_a_second_conversation_does_not_restart_the_person_limit(a2a):
    clock = start(a2a)
    say(a2a, "What happened?", ping=True)
    look(a2a)
    a2a("user", "forget", "A-1")
    say(a2a, "Why?", ping=True)
    look(a2a)
    assert len(sent(a2a)) == 1
    clock["now"] += 600
    look(a2a)
    assert len(sent(a2a)) == 2
