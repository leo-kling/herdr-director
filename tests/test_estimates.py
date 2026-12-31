"""The size, the steps and the time left of a ticket. See CONTRACT.md, Size, steps and time of a ticket."""
import json
import os
import runpy
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

CLI = Path(__file__).resolve().parents[1] / "mods/director/bin/director-ticket"
API = runpy.run_path(str(CLI))
START = datetime(2026, 1, 5, 9, tzinfo=timezone.utc)


def at(minutes):
    return (START + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")


def moves(*changes):
    """(minute, status) or (minute, field, from, to)."""
    history, status = [], "todo"
    for change in changes:
        if len(change) == 2:
            change = (change[0], "status", status, change[1])
        if change[1] == "status":
            status = change[3]
        history.append({"at": at(change[0]), "by": "lead", "field": change[1], "from": change[2], "to": change[3]})
    return history, status


def item(id_, *changes, **fields):
    history, status = moves(*changes)
    return {"id": id_, "title": id_, "assignee": "dev", "dev": "cart", "status": status, "created_at": at(0), "updated_at": at(0),
            "history": history, **fields}


def steps(*ended, count=5):
    return [{"text": f"Step {n + 1}", "done_at": at(ended[n]) if n < len(ended) else None, "spent_min": None} for n in range(count)]


def pace(ticket, minute, *others):
    return API["TicketIndex"]([ticket, *others], at(minute)).pace(ticket)


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path_factory):
    monkeypatch.delenv("HC_TERMINAL_ID", raising=False)
    monkeypatch.setenv("HERDR_APP_HOME", str(tmp_path_factory.mktemp("app")))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path_factory.getbasetemp() / "cache"))


def run(cwd, *args, code=0):
    result = subprocess.run(["python3", CLI.parents[1] / "cached.py", CLI, *map(str, args)], cwd=cwd, capture_output=True, text=True, env=os.environ)
    assert result.returncode == code, result.stderr
    return result


def stored(cwd):
    return json.loads((cwd / ".director/tickets.json").read_text())["tickets"]


# planned 20 minutes, announced between 10 and 40
@pytest.mark.parametrize("name, spent, steps, ended, since, left, low, high, late", [
    ("start, with steps", 0, 5, 0, 0, 20, 10, 40, 0),
    ("start, without steps", 0, 0, 0, None, 20, 10, 40, 0),
    ("on pace: the range narrows", 12, 5, 3, 0, 8, 6.4, 11.2, 0),
    ("faster than planned", 4, 5, 2, 0, 9.6, 6.72, 15.36, 0),
    ("slower than planned", 20, 5, 2, 0, 19.2, 13.44, 30.72, 1),
    ("inside a step", 14, 5, 3, 2, 6, 4.8, 8.4, 0),
    ("a step that lasts is never almost over", 19, 5, 3, 7, 6, 4.8, 8.4, 0),
    ("over the estimate, without steps", 20, 0, 0, None, 10, 5, 20, 1),
    ("late", 30, 5, 4, 0, 6.8, 6.12, 8.16, 2),
    ("no step for as long as two were planned", 14, 5, 1, 10, 14, 8.4, 25.2, 2),
    ("a short stop is not news", 12, 5, 1, 8, 14, 8.4, 25.2, 0),
    ("far too late", 50, 5, 4, 0, 10.8, 9.72, 12.96, 3),
    ("all steps have ended", 18, 5, 5, 3, 0, 0, 0, 0),
])
def test_forecast(name, spent, steps, ended, since, left, low, high, late):
    seen = API["forecast"](20, 10, 40, spent, steps, ended, since)
    assert [seen["low"], seen["high"], seen["late"]] == [pytest.approx(low, abs=0.01), pytest.approx(high, abs=0.01), late], (name, seen)
    assert seen["left"] == pytest.approx(left, abs=0.01), name


def test_pace_counts_only_the_time_of_the_dev():
    first = {"min": 20, "low": 10, "high": 40}
    plain = dict(estimate_min=20, first_estimate=first)
    working = item("T-1", (0, "doing"), **plain, steps=steps(4, 8))
    seen = pace(working, 9)
    assert seen == {"round": 1, "step": 3, "steps": 5, "text": "Step 3", "left_min": [10, 20], "total_min": 20, "first_min": 20, "late": 0}
    # Paused after 9 minutes: an hour later nothing has moved.
    paused = item("T-1", (0, "doing"), (9, "paused", None, at(9)), **plain, steps=steps(4, 8), paused_at=at(9))
    assert pace(paused, 69) == seen
    # It waited for the user from 9 to 69.
    asked = {"id": "D-1", "question": "Which?", "options": [{"label": "A", "cost": "-"}], "recommended": "A", "why": "-", "linked_tickets": ["T-1"],
             "wait": True, "kind": "user_choice", "revision": 1, "answer": None, "answer_text": None, "answered_at": None, "defer_until": None, "created_at": at(9)}
    for state in ({"status": "open"}, {"status": "answered", "answer": "A", "answered_at": at(69)}, {"status": "dropped", "dropped_at": at(69)}):
        assert pace(dict(working, decisions=[{**asked, **state}]), 69) == seen, state
    # The lead took the question at 69: the time before it stays a wait.
    old = {"revision": 1, "status": "open", "wait": True, "why": "-", "defer_until": None}
    taken = {**asked, "status": "decided_by_lead", "wait": False, "revision": 2, "answer": "A", "created_at": at(69), "answered_at": at(69)}
    for state in ({"history": [{**old, "created_at": at(9)}]}, {"history": [{**old, "created_at": at(9)}], "status": "reverted"}):
        assert pace(dict(working, decisions=[{**taken, **state}]), 69) == seen, state
    # It waited for nobody, or it was taken before Director kept the time of the question.
    for state in ({"history": [{**old, "wait": False, "created_at": at(9)}]}, {"history": [old]}):
        assert pace(dict(working, decisions=[{**taken, **state}]), 69)["late"] == 3, state
    # It waited for T-2, which was done at 69, or still is not.
    waits = dict(working, depends_on=["T-2"], history=[*working["history"], {"at": at(9), "by": "lead", "field": "depends_on", "from": [], "to": ["T-2"]}])
    assert pace(waits, 69, item("T-2", (0, "doing"), (69, "done"))) == pace(waits, 500, item("T-2", (0, "doing"))) == seen
    # Blocked: the clock is stopped, and the steps stay.
    assert pace(item("T-1", (0, "doing"), (9, "blocked"), **plain, steps=steps(4, 8)), 500) == seen


def link(minute, *now, before=()):
    return {"at": at(minute), "by": "lead", "field": "depends_on", "from": list(before), "to": list(now)}


def test_a_wait_still_counts_as_one_after_its_link_is_gone():
    def spent(minute, *history, now=(), others=()):
        ticket = item("T-1", (0, "doing"), depends_on=list(now))
        ticket["history"] += history
        return API["TicketIndex"]([ticket, *others], at(minute)).spent(ticket)
    waits, free = link(2, "T-2"), link(20, before=["T-2"])
    canceled = item("T-2", (10, "canceled"))
    assert spent(20, waits, now=["T-2"], others=[canceled]) == spent(20, waits, free, others=[canceled]) == 2
    assert spent(30, waits, free, others=[canceled]) == spent(30, waits, free) == 12
    # T-2 was done at 10, then the link was removed: only 2 to 10 was a wait.
    assert spent(30, waits, free, others=[item("T-2", (10, "done"))]) == 22
    # Two links over the same time are one wait, and a link that comes back is another.
    both = [link(2, "T-2", "T-3"), link(20, "T-3", before=["T-2", "T-3"]), link(25, before=["T-3"])]
    assert spent(30, *both, others=[item("T-2"), item("T-3")]) == 7
    assert spent(30, waits, free, link(25, "T-2"), now=["T-2"], others=[item("T-2")]) == 7


def test_many_waits_are_counted_at_once():
    others = [item(f"T-{n}", (n, "done")) for n in range(2, 62)]
    ticket = item("T-1", (0, "doing"), depends_on=[other["id"] for other in others])
    assert API["TicketIndex"]([ticket, *others], at(70)).spent(ticket) == 9  # after the last one was done, at 61


def test_a_later_round_is_planned_as_a_small_ticket():
    first = {"min": 40, "low": 20, "high": 80}
    again = item("T-1", (0, "doing"), (60, "review"), (90, "doing"), estimate_min=40, first_estimate=first)
    assert pace(again, 90) == {"round": 2, "step": 0, "steps": 0, "text": "", "left_min": [5, 20], "total_min": 75, "first_min": 40, "late": 0}
    assert [pace(again, 90 + spent)["late"] for spent in (9, 10, 15, 25)] == [0, 1, 2, 3]
    # An estimate given during the round is for the whole ticket: 80 minutes, 60 of them gone.
    given = item("T-1", (0, "doing"), (60, "review"), (90, "doing"), (91, "estimate_min", 40, 80), estimate_min=80, first_estimate=first)
    assert pace(given, 90 + 19)["late"] == 0 and pace(given, 90 + 20)["late"] == 1


def test_no_estimate_says_the_step_and_no_time():
    assert pace(item("T-1", (0, "doing"), steps=steps(4)), 300) == {
        "round": 1, "step": 2, "steps": 5, "text": "Step 2", "left_min": None, "total_min": None, "first_min": None, "late": 0}
    assert pace(item("T-1", (0, "doing")), 300) is None
    assert pace(item("T-1", estimate_min=20), 300) is None  # it has not started
    assert pace(item("T-1", (0, "doing"), estimate_min=20, steps="broken"), 5)["steps"] == 0


def test_an_older_ticket_has_a_size_and_a_first_estimate_without_a_rewrite():
    old = item("T-1", (0, "doing"), (5, "estimate_min", 15, 50), estimate_min=50)
    assert API["first_estimate"](old) == {"min": 15} and API["size_of"](old) == "medium"
    assert [API["size_for"](minutes) for minutes in (1, 12, 13, 40, 41)] == ["small", "small", "medium", "medium", "large"]
    seen = pace(old, 10)
    assert seen["first_min"] == 15 and seen["total_min"] == 50 and "first_estimate" not in old


def test_the_time_of_a_size_comes_from_the_last_thirty():
    assert API["plan"]("small", [3, 5, 8, 40]) == {"min": 10, "low": 3, "high": 20}  # four are not a history
    assert API["plan"]("small", [10, 20, 30, 40, 50]) == {"min": 30, "low": 14, "high": 46}
    assert API["plan"]("small", [10, 20, 30, 40, 50], 60) == {"min": 60, "low": 28, "high": 92}
    done = [item(f"T-{n}", (0, "doing"), (5 if n <= 10 else 20, "done"), size="small") for n in range(1, 41)]
    for n, ticket in enumerate(done):
        ticket["history"][-1]["at"] = at((5 if n < 10 else 20) + n / 60)  # the order in which they ended
    past = API["TicketIndex"](done, at(1000)).past("small")
    assert len(past) == 30 and set(past) == {20}


def test_size_and_first_estimate(tmp_path):
    run(tmp_path, "add", "Export", "--size", "medium")
    first = {"min": 25, "low": 8, "high": 50}
    ticket = stored(tmp_path)[0]
    assert [ticket[key] for key in ("size", "estimate_min", "first_estimate")] == ["medium", 25, first]
    run(tmp_path, "set", "T-1", "--estimate", "40", "--comment", "The tests need a real database")
    ticket = stored(tmp_path)[0]
    assert ticket["estimate_min"] == 40 and ticket["first_estimate"] == first and ticket["estimate_why"]["text"] == "The tests need a real database"
    run(tmp_path, "set", "T-1", "--size", "large")
    ticket = stored(tmp_path)[0]
    assert ticket["size"] == "large" and ticket["estimate_min"] == 45 and ticket["first_estimate"] == first
    said = run(tmp_path, "add", "Everything", "--estimate", "120")
    assert said.stdout == "T-2\n" and "Split it" in said.stderr
    assert "Split it" not in run(tmp_path, "add", "Large", "--size", "large").stderr
    run(tmp_path, "set", "T-2", "--size", "small", "--estimate", "none", code=1)


def test_steps_give_the_percent(tmp_path):
    run(tmp_path, "add", "Export", "--assignee", "dev", "--dev", "cart", "--size", "medium")
    run(tmp_path, "step", "done", "--ticket", "T-1", code=4)  # no steps yet
    run(tmp_path, "steps", "T-1", "One", "Two", code=1)
    run(tmp_path, "steps", "T-1", "One", "Two", "Two", code=1)
    run(tmp_path, "steps", "T-1", "One", "Two", "x" * 81, code=1)
    assert run(tmp_path, "steps", "T-1", "Format", "Export", "Tests", "Guide").stdout == "T-1: 4 steps\n"
    run(tmp_path, "set", "T-1", "--status", "doing")
    board = lambda: json.loads(run(tmp_path, "board").stdout)["tickets"][0]
    assert board()["progress"] == 0 and board()["pace"]["text"] == "Format"
    said = run(tmp_path, "step", "done", "--ticket", "T-1").stdout
    assert said == "T-1: next is step 2 of 4, Export. 5 to 25 min left.\n"
    row = board()
    assert row["progress"] == 20 and row["progress_dev"] == "cart" and row["progress_round"] == row.get("dev_round", 1)
    assert stored(tmp_path)[0]["progress"] == 20  # an older Director reads it
    before = stored(tmp_path)
    run(tmp_path, "step", "done", "1", "--ticket", "T-1")
    run(tmp_path, "step", "done", "5", "--ticket", "T-1", code=1)
    run(tmp_path, "progress", "90", "--ticket", "T-1", code=4)
    assert stored(tmp_path) == before
    assert "progress 20% · step 2 of 4: Export · 5 to 25 min left" in run(tmp_path, "list").stdout
    # Another list keeps the end of a step that keeps its words.
    run(tmp_path, "steps", "T-1", "Format", "Export as CSV", "Tests")
    assert [bool(step["done_at"]) for step in stored(tmp_path)[0]["steps"]] == [True, False, False]
    # Blocked and back is the same round, with the same steps.
    run(tmp_path, "set", "T-1", "--status", "blocked", "--comment", "No access")
    run(tmp_path, "set", "T-1", "--status", "doing")
    assert board()["progress"] == 26 and board()["pace"]["round"] == 1
    for _ in range(2):
        said = run(tmp_path, "step", "done", "--ticket", "T-1").stdout
    assert said == "T-1: all 3 steps are done.\n" and board()["progress"] == 80
    run(tmp_path, "set", "T-1", "--status", "review")
    assert board()["progress"] == 80 and "pace" not in board()
    run(tmp_path, "set", "T-1", "--activity", "integrating")
    assert board()["progress"] == 90
    # Back to its dev: that work was handed in.
    run(tmp_path, "set", "T-1", "--status", "doing")
    assert "steps" not in stored(tmp_path)[0] and "progress" not in board() and board()["pace"]["round"] == 2


def test_steps_written_before_the_next_round_stay(tmp_path):
    run(tmp_path, "add", "Export", "--assignee", "dev", "--dev", "cart", "--status", "review")
    run(tmp_path, "steps", "T-1", "Names", "Tests", "Guide")
    run(tmp_path, "set", "T-1", "--status", "doing")
    run(tmp_path, "step", "done", "--ticket", "T-1")
    assert len(stored(tmp_path)[0]["steps"]) == 3
    run(tmp_path, "set", "T-1", "--dev", "other")  # another copy of the project: nothing is done there
    assert not any(step["done_at"] for step in stored(tmp_path)[0]["steps"])
    run(tmp_path, "steps", "T-1", "none")
    assert "steps" not in stored(tmp_path)[0]


def test_a_dev_over_the_estimate_is_asked_what_takes_the_time(tmp_path, monkeypatch):
    for args in (["init", "-q", "-b", "director/cart", str(tmp_path)],):
        subprocess.run(["git", *args], check=True, capture_output=True)
    run(tmp_path, "step", "done", code=1)
    run(tmp_path, "add", "Export", "--assignee", "dev", "--dev", "cart", "--estimate", "10", "--status", "doing")
    run(tmp_path, "step", "done", code=1)
    run(tmp_path, "steps", "T-1", "Format", "Export", "Tests")
    path = tmp_path / ".director/tickets.json"
    data = json.loads(path.read_text())
    data["tickets"][0]["created_at"] = (datetime.now(timezone.utc) - timedelta(minutes=12)).strftime("%Y-%m-%dT%H:%M:%SZ")
    path.write_text(json.dumps(data))
    said = run(tmp_path, "step", "done").stdout.splitlines()
    assert len(said) == 2 and 'director-ticket step why "…"' in said[1] and "first 10" in said[1]
    assert run(tmp_path, "step", "why", "The fixtures", "are missing").stdout == "T-1: noted\n"
    assert stored(tmp_path)[0]["estimate_why"]["by"] == "dev"
    assert len(run(tmp_path, "step", "done").stdout.splitlines()) == 1
    run(tmp_path, "add", "Another", "--assignee", "dev", "--dev", "cart", "--status", "doing")
    run(tmp_path, "steps", "T-2", "One", "Two", "Three")
    assert "T-1, T-2" in run(tmp_path, "step", "done", code=1).stderr


def test_stats_say_how_often_the_range_was_right(tmp_path):
    first = {"min": 10, "low": 5, "high": 20}
    tickets = [item(f"T-{n}", (0, "doing"), (n * 5, "done"), estimate_min=10, **({"first_estimate": first} if n > 1 else {})) for n in range(1, 7)]
    (tmp_path / ".director").mkdir()
    (tmp_path / ".director/tickets.json").write_text(json.dumps({"version": 1, "next": 7, "tickets": tickets}))
    small = json.loads(run(tmp_path, "stats", "--json").stdout)["sizes"]["small"]
    assert small == {"count": 6, "min": 18, "low": 8, "high": 28, "announced": 5, "in_range": 3}
    assert "Small · last 6 · median 18m, 8 of 10 between 8m and 28m · 3 of 5 in the range announced" in run(tmp_path, "stats").stdout
