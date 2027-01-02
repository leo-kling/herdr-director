"""Discord notices, using the local service, the real commands and a clock we can move."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a import FAKE, a2a, person  # noqa: E402,F401
from test_a2a_delivery import after_first  # noqa: E402
from test_a2a_images import REPLY, archive_requests  # noqa: E402
from test_a2a_messages import look, ready, ticket_commands  # noqa: E402
from test_a2a_shared import CHANNEL, mandate, setting, teams  # noqa: E402,F401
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
    assert [path.split("/")[-1] for method, path, *_ in a2a.world.seen
            if method == "GET" and "/messages/" in path and path.split("/")[-1] in requests] == requests[:3]
    assert "2 requests" in sent(a2a)[2] or "2 other requests" in sent(a2a)[2]
    clock["now"] += 1
    look(a2a)
    assert [s["body"]["message_reference"]["message_id"] for s in a2a.world.sent] == requests


def test_everybody_with_their_own_thread_gets_a_notice(teams):
    red = teams["red"]
    start(red, since=1200)
    setting(red, people="anyone", limits={"requests_open": 9})
    asked = []
    for n in range(5):
        who = f"person{n}"
        red.world.people[who] = {"name": who, "discord": str(100000000000000010 + n)}
        asked.append(teams.say("Is it ready?", who=who))
    for _ in range(3):
        teams.look("red")
    assert sorted(s["channel"] for s in teams.world.sent) == sorted(asked)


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


def ticket(team, monkeypatch, number=1):
    # The local service already knows how to edit a message. Give the bot its PATCH route.
    handler = team.server.RequestHandlerClass
    monkeypatch.setattr(handler, "do_PATCH", handler.handle_one, raising=False)
    answer = team.world.on_discord

    def on_discord(method, path, query, body, headers):
        if method != "PATCH":
            return answer(method, path, query, body, headers)
        row = answer("GET", path, query, None, headers)
        assert row["author"]["id"] == FAKE.BOTS["discord"]
        team.world.edit(row["channel_id"], row["id"], body["content"])
        return row

    monkeypatch.setattr(team.world, "on_discord", on_discord)
    command = ticket_commands(team, monkeypatch)
    team("lead", "read", "A-1")
    assert command("add", "Private description", "--from", "A-1", "--message", str(number)) == 0
    team.capsys.readouterr()


@pytest.mark.parametrize("busy", [True, False])
def test_ticket_replaces_a_notice_or_replies_to_the_source(a2a, monkeypatch, busy):
    start(a2a, since=120 if busy else 0, mode="work", rights={"work": [person("discord")["id"]], "react": False})
    first = say(a2a, "Pouvez-vous corriger le panier ?", ping=True)
    look(a2a)
    ticket(a2a, monkeypatch)
    look(a2a)
    look(a2a)
    messages = a2a.world.place("discord", CHANNEL)["messages"]
    assert len(messages) == 2 and messages[1]["message_reference"]["message_id"] == first
    assert "ticket" in messages[1]["content"] and "ici" in messages[1]["content"]
    assert "Private" not in str(messages) and "T-1" not in str(messages) and not a2a.world.marks
    edits = [(path, body) for method, path, _, body in a2a.world.seen if method == "PATCH"]
    assert len(edits) == int(busy)
    if busy:
        assert edits[0][0].endswith("/messages/" + messages[1]["id"])
        assert edits[0][1]["allowed_mentions"] == {"parse": [], "replied_user": False}
    assert a2a.saved()["items"]["A-1"]["sent"] == []
    a2a("lead", "reply", "A-1", "--text", "Fixed")
    assert sent(a2a)[-1] == "Fixed"


def test_ticket_on_a_follow_up_targets_the_right_person(a2a, monkeypatch):
    start(a2a, since=0, mode="work", allowed=[person("discord"), person("discord", "lin")], rights={"work": [person("discord", "lin")["id"]]})
    say(a2a, "Can you check this?", ping=True)
    source = say(a2a, "Fix the basket", who="lin", ping=True)
    look(a2a)
    ticket(a2a, monkeypatch, 2)
    look(a2a)
    assert len(sent(a2a)) == 1 and "ticket" in sent(a2a)[0]
    assert a2a.world.sent[0]["body"]["message_reference"]["message_id"] == source


def test_one_reminder_per_conversation_with_no_draft_change(a2a):
    clock = start(a2a, people="anyone")
    first = say(a2a, "What happened?", ping=True)
    say(a2a, "Can you help me?", ping=True, who="lin")
    look(a2a)
    a2a("user", "set", "team", "--config", '{"mode":"check"}')
    a2a("lead", "reply", "A-1", "--text", "The draft")
    a2a("user", "set", "team", "--config", '{"mode":"talk"}')
    before = a2a("user", "read", "A-1")
    clock["now"] += 1799
    look(a2a)
    assert len(sent(a2a)) == 2
    clock["now"] += 1
    look(a2a)
    clock["now"] += 1800
    look(a2a)
    assert len(sent(a2a)) == 3 and "still" in sent(a2a)[-1]
    assert a2a.world.sent[-1]["body"]["message_reference"]["message_id"] == first
    assert a2a("user", "read", "A-1") == before


def test_old_connection_defaults_and_two_independent_switches(a2a):
    start(a2a)
    with edit(a2a) as box:
        box.data["connections"][0]["rights"].pop("notices", None)
    assert a2a("lead", "show", "team")["rights"]["notices"] is True
    assert a2a("user", "set", "team", "--config", '{"rights":{"notices":1}}', code=2)
    a2a("user", "set", "team", "--config", '{"rights":{"notices":false}}')
    a2a("user", "set", "team", "--config", '{"mode":"talk","rights":{"post":true}}')
    for verb in ("check", "off", "on", "show"):
        assert a2a("user", verb, "team")["rights"]["notices"] is False
    look(a2a)
    say(a2a, "What happened?", ping=True)
    look(a2a)
    assert len(a2a.world.marks) == 1 and not sent(a2a)
    a2a("user", "set", "team", "--config", '{"rights":{"react":false,"notices":true}}')
    first = say(a2a, "Can you help?", ping=True)
    look(a2a)
    assert len(a2a.world.marks) == 1 and len(sent(a2a)) == 1
    assert a2a.world.sent[0]["body"]["message_reference"]["message_id"] == first
    a2a("lead", "reply", "A-1", "--text", "Yes 👍")
    assert sent(a2a)[-1] == "Yes 👍"


def test_status_and_log_count_only_notices_that_left(a2a):
    clock = start(a2a, people="anyone")
    say(a2a, "What happened?", ping=True)
    look(a2a)
    say(a2a, "status", ping=True)
    look(a2a)
    assert sent(a2a)[-1].startswith("The team is busy.")
    clock.update(since=1000, now=clock["now"] + 31)
    say(a2a, "statut", ping=True)
    look(a2a)
    assert sent(a2a)[-1].startswith("L’équipe est très occupée.")
    a2a.fail_send("/messages$", status=403, body={"code": 50013})
    say(a2a, "Can you help me?", ping=True, who="lin")
    look(a2a)
    look(a2a)
    assert len(sent(a2a)) == 3
    assert a2a("lead", "log")["alone"]["notices"] == 1
    assert a2a("lead", "show", "team")["alone"]["notices"] == 1
    assert "1 notice" in a2a.run("lead", "log")[1]
    clock["now"] += 86400
    assert a2a("lead", "log", "--connection", "team")["alone"]["notices"] == 0


def test_long_poll_interval_still_checks_the_minute_and_ticket(a2a, monkeypatch):
    clock = start(a2a, since=0, every=300, mode="work", rights={"work": [person("discord")["id"]]})
    say(a2a, "Fix the basket", ping=True)
    look(a2a)
    clock["now"] += 60
    assert a2a("lead", "poll")["looked"] == 1
    assert len(sent(a2a)) == 1
    ticket(a2a, monkeypatch)
    assert a2a("lead", "poll")["looked"] == 1
    assert "ticket" in a2a.world.place("discord", CHANNEL)["messages"][-1]["content"]


def test_simple_thanks_are_quiet_even_with_a_bot_name_of_several_words(a2a):
    start(a2a)
    for words in ("Thank you very much!", "Merci encore", "Thanks again!", "No response necessary", "FYI"):
        say(a2a, words, ping=True)
        a2a.world.place("discord", CHANNEL)["messages"][-1]["mentions"][0]["global_name"] = "Shop bot"
    look(a2a)
    assert not sent(a2a)
    say(a2a, "Why is it late?", ping=True)
    look(a2a)
    assert len(sent(a2a)) == 1


def test_notice_variants_use_more_than_the_last_bit_of_the_discord_id(a2a):
    quick = a2a.api.quick
    for language in ("en", "fr"):
        for kind in ("busy", "very_busy", "ticket", "reminder"):
            lines = {quick.notice_text(kind, language, str(n << 22), 5) for n in range(1000, 1050)}
            assert len(lines) > 1 and all(quick.is_notice(line) for line in lines)


def test_delayed_notice_cannot_follow_a_final_answer_and_archive(teams, monkeypatch):
    team = teams["red"]
    start(team)
    thread = teams.say()
    patches = archive_requests(team, monkeypatch)
    send = team.globals["send_notice"]

    def delayed(*args):
        # The poll chose a notice. A second command runs before the final check.
        assert team(*REPLY, "--close")["closed"]
        return send(*args)

    monkeypatch.setitem(team.globals, "send_notice", delayed)
    teams.look("red")
    assert patches == [(thread, {"archived": True}, 1)]
    assert sent(team) == ["Here"]


@pytest.mark.parametrize("reason", ["archived", "locked", "owner"])
def test_moderator_archive_stops_a_delayed_notice(teams, monkeypatch, reason):
    team = teams["red"]
    clock = start(team, since=0)
    thread = teams.say()
    teams.look("red")
    teams.world.opened[thread]["archived"] = reason == "archived"
    if reason == "owner":
        teams.world.opened[thread]["owner"] = person("discord")["id"]
    room = teams.world.thread
    state = {"archived": reason == "archived", "locked": reason == "locked"}
    monkeypatch.setattr(teams.world, "thread", lambda ident: {**room(ident), "thread_metadata": state})
    clock["now"] += 61
    teams.look("red")
    assert not sent(team)
    message, = next(iter(team.saved()["items"].values()))["messages"]
    assert "notice_language" not in message, "each look would ask Discord about it again"


def test_notice_obeys_discord_retry_after(a2a):
    clock = start(a2a, people="anyone", rights={"react": False})
    say(a2a, "What happened?", ping=True)
    a2a.fail_send("/messages$", status=429, body={"retry_after": 120, "global": True})
    look(a2a)
    assert not sent(a2a)
    clock["now"] += 11
    say(a2a, "Any news?", ping=True, who="lin")
    a2a("lead", "poll")
    assert not sent(a2a)


def test_ticket_after_half_an_hour_still_updates_the_first_notice(a2a, monkeypatch):
    clock = start(a2a, mode="work", rights={"work": [person("discord")["id"]]})
    say(a2a, "Fix the basket", ping=True)
    look(a2a)
    clock["now"] += 1801
    look(a2a)
    assert len(sent(a2a)) == 2
    assert a2a.saved()["items"]["A-1"]["reminder_id"] == a2a.world.sent[-1]["id"]
    ticket(a2a, monkeypatch)
    look(a2a)
    assert len(sent(a2a)) == 2
    assert "ticket" in a2a.world.place("discord", CHANNEL)["messages"][1]["content"]


@pytest.mark.parametrize("change", ["delete", "edit"])
def test_a_withdrawn_request_gets_no_notice(a2a, change):
    clock = start(a2a, since=0)
    message = say(a2a, "Can you check this?", ping=True)
    look(a2a)
    if change == "delete":
        a2a.world.delete("discord", CHANNEL, message)
    else:
        a2a.world.edit(CHANNEL, message, "No reply needed.")
    clock["now"] += 60
    look(a2a)
    a2a.world.seen.clear()
    clock["now"] += 1800
    look(a2a)
    assert not any(path.endswith("/messages/" + message) for _, path, *_ in a2a.world.seen)
    assert not sent(a2a)


def test_stopping_the_lead_stops_the_rest_of_the_batch(a2a, monkeypatch):
    start(a2a, people="anyone")

    def stopped():
        a2a.globals["lead_runs"] = lambda store: False

    after_first(monkeypatch, a2a, stopped)
    for who in ("ada", "lin"):
        say(a2a, "What happened?", ping=True, who=who)
    look(a2a)
    assert len(sent(a2a)) == 1


@pytest.mark.parametrize("reply", ["off", "ask", "away", "no notices"])
def test_downgrade_between_reservation_and_send(a2a, monkeypatch, reply):
    start(a2a)
    send = a2a.globals["send_notice"]

    def changed(*args):
        if reply == "away":
            mandate(a2a)
        elif reply == "no notices":
            setting(a2a, rights={"notices": False})
        else:
            setting(a2a, rights={"reply": reply})
        return send(*args)

    monkeypatch.setitem(a2a.globals, "send_notice", changed)
    say(a2a, "What happened?", ping=True)
    look(a2a)
    assert not sent(a2a)


def test_rate_limited_notice_leaves_help_and_marks_queued(a2a):
    clock = start(a2a)
    say(a2a, "What happened?", ping=True)
    say(a2a, "help", ping=True)
    a2a.fail_send("/messages$", status=429, body={"retry_after": 120, "global": True})
    look(a2a)
    assert not sent(a2a) and not a2a.world.marks
    clock["now"] += 119
    assert a2a("lead", "poll")["looked"] == 0
    clock["now"] += 1
    assert a2a("lead", "poll")["looked"] == 1
    assert len(sent(a2a)) == 1 and "Ask a question" in sent(a2a)[0] and a2a.world.marks


def test_a_source_lost_at_dispatch_is_quiet_and_never_retried(a2a):
    start(a2a)
    source = say(a2a, "Is it ready?", ping=True)
    a2a.fail_send("/messages$", status=404, body={"code": 10008})
    look(a2a)
    look(a2a)
    attempts = [body for method, path, _, body in a2a.world.seen if method == "POST" and path.endswith("/messages")]
    assert [b["message_reference"] for b in attempts] == [{"message_id": source, "fail_if_not_exists": True}]
    assert not sent(a2a) and not any(row["what"] == "failed" for row in a2a("lead", "log")["entries"])
    a2a("lead", "reply", "A-1", "--text", attempts[0]["content"])
    assert a2a.world.sent[-1]["body"]["message_reference"]["fail_if_not_exists"] is False


def test_only_the_notice_in_flight_has_a_timestamp(a2a, monkeypatch):
    clock = start(a2a)
    say(a2a, "Can you check this?", ping=True)
    during = []
    after_first(monkeypatch, a2a, lambda: during.append(a2a.saved()["items"]["A-1"]["notice_at"]))
    look(a2a)
    assert during == [clock["now"]]
    assert "notice_at" not in a2a.saved()["items"]["A-1"]


def test_an_archived_thread_listed_as_a_channel_gets_no_notice(a2a, monkeypatch):
    thread = "300000000000000099"
    a2a.world.opened[thread] = {"name": "Basket", "parent": CHANNEL, "owner": person("discord")["id"], "messages": []}
    clock = start(a2a, since=0, channels=[{"id": thread, "name": "Basket"}])
    a2a.world.say("discord", thread, "Is it ready?", ping=True)
    look(a2a)
    room = a2a.world.thread
    monkeypatch.setattr(a2a.world, "thread", lambda ident: {**room(ident), "thread_metadata": {"archived": True, "locked": False}})
    clock["now"] += 61
    look(a2a)
    assert not sent(a2a)
