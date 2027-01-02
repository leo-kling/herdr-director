"""Discord thread ownership, archiving and interrupted replies."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a_images import REPLY, archive_requests  # noqa: E402
from test_a2a_notices import start  # noqa: E402
from test_a2a_shared import BOT, CHANNEL, TOKEN, teams  # noqa: E402,F401
from test_a2a_wake import edit  # noqa: E402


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
