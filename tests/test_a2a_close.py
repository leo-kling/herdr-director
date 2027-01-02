"""Discord thread ownership, archiving and interrupted replies."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a_delivery import after_first, later, no_receipt  # noqa: E402
from test_a2a_images import REPLY, archive_requests  # noqa: E402
from test_a2a_notices import sent, start  # noqa: E402
from test_a2a_shared import BOT, CHANNEL, TOKEN, teams  # noqa: E402,F401
from test_a2a_wake import edit  # noqa: E402


@pytest.mark.parametrize("cut", [False, True])
def test_message_during_archive_still_reaches_the_lead(teams, monkeypatch, cut):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    patches = archive_requests(team, monkeypatch)
    service = team.api.service("discord").Service
    close = service.close

    def last_word(self, ident):
        teams.world.say("discord", ident, "Wait, the basket is still empty")
        close(self, ident)
        if cut:
            raise KeyboardInterrupt

    monkeypatch.setattr(service, "close", last_word)
    if cut:
        with pytest.raises(KeyboardInterrupt):
            team(*REPLY, "--close")
    else:
        team(*REPLY, "--close")
    assert patches and patches[0][0] == thread
    teams.world.seen.clear()
    teams.look("red", "red")
    assert "A-1" in team.saved(".wake")["wakes"]
    assert sum(path.endswith(f"/{thread}/messages") for method, path, *_ in teams.world.seen if method == "GET") == 1


@pytest.mark.parametrize("legacy", [False, True])
def test_a_replacement_bot_does_not_inherit_the_closed_claim(teams, monkeypatch, legacy):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    archive_requests(team, monkeypatch)
    assert team(*REPLY, "--close")["closed"]
    if legacy:
        with edit(team) as box:
            del box.data["items"]["A-1"]["claim_bot"]
    team("user", "set", "team", "--secrets-file", "-", "--replace", text=json.dumps({"token": TOKEN["blue"]}))
    team("user", "check", "team")
    teams.look("red")
    start(team)
    teams.world.opened[thread]["archived"] = False
    teams.world.say("discord", thread, "Would you try this?", who="lin")
    teams.look("red")
    assert [(s["channel"], s["by"]) for s in teams.world.sent] == [(thread, BOT["red"])]
    assert team.saved()["items"]["A-1"]["claim_bot"] == BOT["red"]
    assert not team.saved(".wake")["wakes"]


def test_unknown_owner_allows_reading_but_no_writes(teams, monkeypatch):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    archive_requests(team, monkeypatch)
    team(*REPLY, "--close")
    with edit(team) as box:
        del box.data["items"]["A-1"]["claim_bot"]
    start(team)
    teams.world.opened[thread].update(archived=False, owner="")
    teams.world.say("discord", thread, "Could you try again?", who="lin")
    teams.world.seen.clear()
    teams.look("red")
    assert "A-1" in team.saved(".wake")["wakes"]
    assert all(method == "GET" for method, *_ in teams.world.seen)
    team(*REPLY, code=4)
    teams.world.opened[thread]["owner"] = BOT["red"]
    teams.look("red")
    assert team.saved()["items"]["A-1"]["claim_bot"] == BOT["red"]


@pytest.mark.parametrize("receipt", ["notice", "reminder", "missing"])
def test_recover_after_notice(teams, monkeypatch, receipt):
    team = teams["red"]
    clock = start(team)
    teams.say()
    teams.look("red")
    assert len(sent(team)) == 1
    if receipt != "notice":
        with edit(team) as box:
            item = box.data["items"]["A-1"]
            number = next(iter(item["notices"].values())).pop("id")
            if receipt == "reminder":
                item["reminder_id"] = number
    archive_requests(team, monkeypatch)
    with monkeypatch.context() as patch:
        no_receipt(patch, teams.world)
        team(*REPLY, "--close", code=5)
    assert sent(team)[-1] == "Here"
    clock["now"] += 90
    if receipt == "missing":
        assert "--again" in team(*REPLY, "--close", code=4)
    else:
        assert team(*REPLY, "--close")["closed"]
    assert sent(team).count("Here") == 1


def test_return_in_original_thread_after_history_limit(teams, monkeypatch):
    thread = teams.say()
    teams.look("red")
    teams["red"]("lead", "give-back", "A-1")
    teams.look("blue")
    team = teams["blue"]
    archive_requests(team, monkeypatch)
    assert team(*REPLY, "--close")["closed"]
    team.globals["CLOSED_KEPT"] = 1
    teams.say("Another request")
    teams.look("blue")
    assert team("lead", "reply", "A-2", "--text", "Done", "--close")["closed"]
    teams.look("blue")
    assert "A-1" not in team.saved()["items"]
    claim = next(iter(team.saved()["archived"]["team"].values()))
    assert claim["claim_bot"] == BOT["blue"]
    assert all(f"{CHANNEL}:{t}" in team.saved()["cursors"]["team"] for t in (thread, claim["thread"]))
    teams.world.say("discord", thread, "Would you try this?")
    teams.look("red", "blue")
    assert "A-1" in team.saved(".wake")["wakes"]
    assert not team.saved()["archived"]["team"]
    assert team.saved()["items"]["A-1"]["thread"] == claim["thread"]


def test_resume_long_reply_with_close(teams, monkeypatch):
    team = teams["red"]
    teams.say()
    teams.look("red")
    archive_requests(team, monkeypatch)
    args = ("lead", "reply", "A-1", "--text", "x" * 1990 + "\n\n" + "y" * 100, "--close")

    def killed():
        raise KeyboardInterrupt

    with monkeypatch.context() as patch, pytest.raises(KeyboardInterrupt):
        after_first(patch, team, killed)
        team(*args)
    assert len(sent(team)) == 1
    later(monkeypatch)
    assert team(*args)["closed"]
    assert len(sent(team)) == 2


@pytest.mark.parametrize("args", [REPLY, ("lead", "skip", "A-1")])
def test_cut_after_answer_before_close(teams, monkeypatch, args):
    team = teams["red"]
    thread = teams.say()
    teams.look("red")
    team("lead", "read", "A-1")
    archive_requests(team, monkeypatch)

    def killed(*args):
        raise KeyboardInterrupt

    with monkeypatch.context() as patch, pytest.raises(KeyboardInterrupt):
        patch.setitem(team.globals, "close", killed)
        team(*args, "--close")
    expected = ["Here"] if args == REPLY else []
    assert sent(team) == expected
    assert team(*args, "--close")["closed"]
    assert sent(team) == expected
    teams.world.opened[thread]["archived"] = False
    teams.world.say("discord", thread, "Please repeat that")
    teams.look("red")
    assert team(*REPLY, "--close")["closed"]
    assert sent(team) == expected + ["Here"]


@pytest.mark.parametrize("delay", [0.2, 10])
def test_only_archive_waits_for_a_notice_and_for_three_seconds_at_most(teams, monkeypatch, delay):
    team = teams["red"]
    teams.say()
    teams.look("red")
    patches = archive_requests(team, monkeypatch)
    now, waits = team.api.stamp(), []
    with edit(team) as box:
        box.data["items"]["A-1"]["notice_at"] = now

    def wait(seconds):
        assert sent(team) == ["Here"] and not patches
        waits.append(seconds)
        if sum(waits) >= delay:
            with edit(team) as box:
                del box.data["items"]["A-1"]["notice_at"]

    team.globals["time"] = SimpleNamespace(monotonic=lambda: sum(waits), sleep=wait, time=lambda: now)
    assert team(*REPLY, "--close")["closed"]
    assert sum(waits) == pytest.approx(min(delay, 3))
