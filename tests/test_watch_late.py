"""A round that takes too long wakes the lead twice at most, and never against a pause, a wait or the settings."""
import json
import runpy
import time
from pathlib import Path

import pytest

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"
WATCH = runpy.run_path(str(BIN / "director-watch"))


def stamp(minutes_ago):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - minutes_ago * 60))


def job(minutes, **fields):
    return {"id": "T-1", "title": "Export", "assignee": "dev", "dev": "cart", "status": "doing", "created_at": stamp(minutes), "updated_at": stamp(minutes),
            "history": [], "estimate_min": 20, "first_estimate": {"min": 20, "low": 10, "high": 40}, **fields}


@pytest.fixture
def lead():
    data = {"events": [], "next": 1, "delivered": [], "last_woken": None, "watch": {"tickets": {}, "devs": {}}}

    def look(*tickets, deliver=True):
        """What the lead hears of at this look."""
        WATCH["observe_late"](data, 1000, list(tickets))
        batch = WATCH["reserve"](data, 1000, WATCH["KINDS"])
        if batch:
            WATCH["finish"](data, 1000, batch["token"], deliver)
        return [(e["id"], e["kind"]) for e in batch.get("events", [])]
    look.data = data
    return look


LATE = [("T-1", "late")]


def test_twice_for_one_round_and_no_more(lead):
    assert [lead(job(minutes)) for minutes in (5, 21, 29)] == [[], [], []]
    assert [lead(job(minutes)) for minutes in (30, 31, 49)] == [LATE, [], []]
    assert [lead(job(minutes)) for minutes in (50, 51, 500)] == [LATE, [], []]
    # A new estimate that is passed too does not start again.
    assert lead(job(90, estimate_min=60)) == lead(job(200, estimate_min=60)) == []
    # Corrections after a review are another round, planned as a small ticket: 10 minutes.
    def again(minutes):
        return job(300, history=[{"at": stamp(200), "by": "lead", "field": "status", "from": "doing", "to": "review"},
                                 {"at": stamp(minutes), "by": "lead", "field": "status", "from": "review", "to": "doing"}])
    assert [lead(again(minutes)) for minutes in (5, 15, 16, 25, 26)] == [[], LATE, [], LATE, []]
    lead(job(600, status="done"))
    assert lead.data["watch"]["late"] == {}


def test_once_when_both_thresholds_passed_while_director_was_closed(lead):
    assert lead(job(500)) == LATE and lead(job(501)) == []


def test_no_step_for_a_long_time(lead):
    steps = [{"text": text, "done_at": None, "spent_min": None} for text in ("Format", "Export", "Tests", "Guide")]
    assert lead(job(9, steps=steps)) == [] and lead(job(11, steps=steps)) == LATE


@pytest.mark.parametrize("fields", [{"paused_at": stamp(0)}, {"depends_on": ["T-2"]}, {"status": "review"}, {"status": "blocked"}, {"status": "todo"},
                                    {"assignee": "lead"}, {"assignee": "user"}, {"dev": None}, {"estimate_min": None}, {"estimate_min": 400}])
def test_nothing_is_said_when_nobody_can_act(lead, fields):
    if "status" in fields:
        fields = {**fields, "history": [{"at": stamp(0), "by": "lead", "field": "status", "from": "doing", "to": fields["status"]}]}
    assert lead(job(500, **fields)) == []


def test_a_hint_that_was_not_delivered_is_withdrawn_and_said_later(lead):
    assert lead(job(31), deliver=False) == LATE
    assert lead(job(31, paused_at=stamp(0))) == [] and not lead.data["events"]
    assert lead(job(32)) == LATE and lead(job(33)) == []
    assert lead(job(33, paused_at=stamp(0))) == [] and lead(job(34)) == []  # once said, a pause does not repeat it


def test_a_hint_whose_sender_stopped_waits_for_the_end_of_a_pause(lead):
    """Its reservation has ended: a pause withdraws it, as one that nobody took."""
    WATCH["observe_late"](lead.data, 1000, [job(31)])
    assert WATCH["reserve"](lead.data, 1000, WATCH["KINDS"])["events"]
    later = 1001 + WATCH["CLAIM"]
    WATCH["observe_late"](lead.data, later, [job(32, paused_at=stamp(0))])
    assert WATCH["reserve"](lead.data, later, WATCH["KINDS"]) == {}
    WATCH["observe_late"](lead.data, later, [job(33)])
    assert [e["kind"] for e in WATCH["reserve"](lead.data, later, WATCH["KINDS"])["events"]] == ["late"]


def test_a_scan_during_a_pause_leaves_the_hint_for_later(tmp_path):
    import subprocess
    root, data = tmp_path / "shop", tmp_path / "data"
    (root / ".director").mkdir(parents=True)
    data.mkdir()
    dev = {"slug": "cart", "instance": "i", "state": "working", "turn": 1}

    def pending(**fields):
        (root / ".director/tickets.json").write_text(json.dumps({"version": 1, "next": 2, "tickets": [job(32, **fields)]}))
        return json.loads(subprocess.check_output([BIN / "director-watch", "scan", "--root", root, "--data", data, "--devs", json.dumps([dev])]))["pending"]
    assert [pending(), pending(paused_at=stamp(0)), pending()] == [1, 0, 1]


def test_the_scan_obeys_wake_on_events(tmp_path):
    import subprocess
    root, data = tmp_path / "shop", tmp_path / "data"
    (root / ".director").mkdir(parents=True)
    data.mkdir()
    (root / ".director/tickets.json").write_text(json.dumps({"version": 1, "next": 2, "tickets": [job(500)]}))
    dev = {"slug": "cart", "instance": "i", "state": "working", "turn": 1}
    scan = lambda: json.loads(subprocess.check_output([BIN / "director-watch", "scan", "--root", root, "--data", data, "--devs", json.dumps([dev]), "--claim"]))
    (data / "state.json").write_text(json.dumps({"projects": {str(root.resolve()): {"lead": {"watch": False}}}}))
    assert scan() == {"enabled": False}
    (data / "state.json").unlink()
    assert [e["kind"] for e in scan()["events"]] == ["late"]
