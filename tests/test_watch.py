"""The event queue survives independent invocations. No real agents or Herdr sockets."""
import hashlib
import json
import os
import runpy
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from helpers.cli import run_cli

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"
OLD, OLD_S = "2024-01-01T00:00:00Z", 1704067200


# A scan uses wall time for the cache and UTC for ticket ages. Move both in the child only.
CLOCK = """
import datetime, runpy, sys, time
at = float(sys.argv[1])
class Clock(datetime.datetime):
    @classmethod
    def now(cls, tz=None):
        return cls.fromtimestamp(at, tz)
datetime.datetime = Clock
time.time = lambda: at
sys.argv = sys.argv[2:]
runpy.run_path(sys.argv[0], run_name="__main__")
"""


def dev(slug="one", state="working", turn=1, instance=None):
    return dict(slug=slug, instance=instance or "instance-" + slug, state=state, turn=turn)


def item(n=1, **fields):
    return dict({"id": f"T-{n}", "updated_at": OLD, "created_at": OLD, "history": [],
                 "dev": "one", "status": "doing", "title": "untrusted title"}, **fields)


@pytest.fixture
def project(tmp_path):
    root, data = tmp_path / "checkout", tmp_path / "private"
    (root / ".director").mkdir(parents=True)
    data.mkdir()

    def save(*items):
        (root / ".director/tickets.json").write_text(json.dumps(dict(version=1, next=100, tickets=items)))

    def run(*devs, cmd="scan", claim=False, token=None, at=None):
        args = [BIN / "director-watch", cmd, "--root", root, "--data", data]
        if token:
            args.extend(["--token", token])
        else:
            args.extend(["--devs", json.dumps(devs)])
        if claim:
            args.append("--claim")
        if at is not None:
            return json.loads(subprocess.check_output([sys.executable, "-c", CLOCK, str(at), *args]))
        result = run_cli([BIN.parent / "cached.py", *args], cwd=Path.cwd())
        result.check_returncode()
        return json.loads(result.stdout)

    def board():
        return json.loads(subprocess.check_output([BIN / "director-ticket", "board", "--root", root,
                                                   "--queue", data / "ticket-queue.json"]))["watch"]

    def path():
        return next((data / "events").glob("*.json"))

    save(item())
    return root, data, save, run, board, path


def test_private_batch_concurrent_claim_crash_replay_and_exact_ack(project):
    root, data, save, run, board, path = project
    save(item(), item(2, dev="two"))
    private = data / "ticket-queue.json"
    private.write_text('{"events": [{"title":"user only"}]}')
    assert run(dev(), dev("two"))["pending"] == 0
    done = [dev(state="done", turn=2), dev("two", state="idle", turn=2)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: run(*done, claim=True), range(4)))
    batch, = [r for r in results if "token" in r]
    assert [(e["id"], e["kind"]) for e in batch["events"]] == [("T-1", "dev-ended"), ("T-2", "dev-ended")]
    assert board() == dict(enabled=True, pending=2, last_woken=None)
    assert path().stat().st_mode & 0o777 == 0o600
    assert "untrusted" not in path().read_text()
    assert not list((root / ".director").glob("*event*"))
    queue = json.loads(path().read_text())
    queue["claim"]["until"] = 0
    path().write_text(json.dumps(queue))
    retry = run(*done, claim=True)
    assert retry["events"] == batch["events"] and retry["token"] != batch["token"]
    assert run(cmd="ack", token=batch["token"])["pending"] == 2
    run(dev(), done[1])
    run(*done)
    assert run(cmd="ack", token=retry["token"])["pending"] == 1
    newer = run(*done, claim=True)
    assert newer["events"][0]["revision"] > 2
    run(cmd="ack", token=newer["token"])
    assert run(*done, claim=True)["pending"] == 0
    assert board()["last_woken"] and len(json.loads(path().read_text())["delivered"]) == 3
    assert private.read_text() == '{"events": [{"title":"user only"}]}'


def test_questions_gone_reuse_and_reports(project):
    root, _, save, run, board, path = project
    asking = dev(state="blocked")
    batch = run(asking, claim=True)
    assert batch["events"][0]["kind"] == "dev-asking"
    run(cmd="release", token=batch["token"])
    assert run(asking, claim=True)["events"] == batch["events"]
    assert run(dev())["pending"] == 0
    run(cmd="release", token=json.loads(path().read_text())["claim"]["token"])
    gone = run(claim=True)
    assert gone["events"][0]["kind"] == "dev-gone"
    assert gone["events"][0]["instance"] == dev()["instance"]
    run(cmd="ack", token=gone["token"])
    assert run()["pending"] == 0
    second = dev(instance="new")
    run(second)
    report = root / ".director/runs/one/report.json"
    report.parent.mkdir(parents=True)
    report.write_text("never send this")
    batch = run(second, claim=True)
    assert batch["events"][0]["kind"] == "dev-ended"
    assert batch["events"][0]["instance"] == "new"
    run(cmd="ack", token=batch["token"])
    assert run(dev(state="done", turn=2, instance="new"))["pending"] == 0
    save(item(status="review"))
    assert run()["pending"] == 0
    assert "never send" not in path().read_text()


def test_ticket_transitions_grace_staleness_and_toggle(project):
    root, data, save, run, board, path = project
    waiting = item(2, status="todo", depends_on=["T-1"])
    save(item(status="canceled"), waiting, item(3, status="todo", paused_at=OLD),
         item(4, status="backlog"), item(5, status="blocked"), item(6, status="todo", updated_at="2099-01-01T00:00:00Z"))
    assert run()["pending"] == 0
    save(item(status="done"), waiting, item(7, status="todo", notify_lead="now"), item(8))
    batch = run(claim=True)
    assert {(e["id"], e["kind"]) for e in batch["events"]} == {
        ("T-2", "unblocked"), ("T-7", "ready"), ("T-8", "dev-gone")}
    run(cmd="release", token=batch["token"])
    state = data / "state.json"
    state.write_text(json.dumps({"projects": {str(root): {"lead": {"watch": False}}}}))
    save(item(status="blocked"), waiting, item(7, status="todo", paused_at=OLD))
    assert run(claim=True) == {"enabled": False}
    assert board() == dict(enabled=False, pending=3, last_woken=None)
    state.unlink()
    assert run(claim=True)["pending"] == 0
    assert board()["enabled"]


def test_ready_wakes_the_lead_once_per_stay_in_todo(project):
    _, _, save, run, _, path = project
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    started = [dict(at=OLD, by="lead", field="status", **{"from": "todo", "to": "doing"}),
               dict(at=OLD, by="lead", field="status", **{"from": "doing", "to": "todo"})]

    def woken():
        batch = run(claim=True)
        if "token" in batch:
            run(cmd="ack", token=batch["token"])
        return [e["kind"] for e in batch.get("events", [])]

    save(item(status="todo"))
    assert woken() == ["ready"]
    # An edit, then two quiet minutes: still the same stay.
    save(item(status="todo", updated_at=now, comments=[dict(at=now, by="lead", text="Plan")]))
    assert woken() == []
    save(item(status="todo", history=[dict(at=OLD, by="lead", field="estimate_min", **{"from": None, "to": 20})]))
    assert woken() == []
    # The state written by the previous version has no stay marker and must not wake the lead again.
    data = json.loads(path().read_text())
    data["watch"]["tickets"]["T-1"].pop("stay", None)
    path().write_text(json.dumps(data))
    assert woken() == []
    # Leaving todo re-arms the hint, even when both moves fall between two scans.
    save(item(status="todo", history=started))
    assert woken() == []  # its own two quiet minutes first
    data = json.loads(path().read_text())
    data["watch"]["tickets"]["T-1"]["since"] = 0
    path().write_text(json.dumps(data))
    assert woken() == ["ready"]
    save(item(status="todo", history=started, paused_at=now))
    assert woken() == []
    save(item(status="todo", history=started))
    assert woken() == ["ready"]


def workflow_news(project, waiting=(), ended=(), root=None):
    where = project[1] / "workflows/lead" / project[5]().name
    where.parent.mkdir(parents=True, exist_ok=True)
    where.write_text(json.dumps(dict(version=1, root=str(root or project[0]), waiting=list(waiting), ended=list(ended))))


def test_a_ticket_a_run_waits_on_does_not_wait_two_minutes(project):
    _, _, save, run, _, _ = project
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    fresh = [item(n, dev=None, status="todo", assignee="lead", updated_at=now) for n in (1, 2)]
    save(*fresh)
    assert run()["pending"] == 0
    workflow_news(project, waiting=["T-1", "T-9"])
    batch = run(claim=True)
    assert [(e["id"], e["kind"]) for e in batch["events"]] == [("T-1", "ready")]
    run(cmd="ack", token=batch["token"])
    assert run()["pending"] == 0
    save(dict(fresh[0], depends_on=["T-2"]), fresh[1])  # it still waits for what it depends on
    workflow_news(project, waiting=[])
    run()
    workflow_news(project, waiting=["T-1"])
    assert run()["pending"] == 0


def test_a_run_that_leaves_work_to_review_is_told_once(project):
    root, data, save, run, _, _ = project
    save(item(status="review"), item(2, dev=None), item(3, status="review", paused_at=OLD))
    run()
    over = dict(id="a" * 24, run="12", name="Never typed: rm -rf", tickets=["T-1", "T-2", "T-3"], at=1)
    workflow_news(project, ended=[over])
    batch = run(claim=True)
    [event] = batch["events"]
    assert (event["kind"], event["id"], event["run"], event["name"], event["tickets"]) == ("run-ended", "", "12", over["name"], ["T-1"])
    run(cmd="release", token=batch["token"])
    batch = run(claim=True)
    assert batch["events"] == [event]
    run(cmd="ack", token=batch["token"])
    assert run()["pending"] == 0  # each scan is a new process: this holds after a restart
    workflow_news(project, ended=[over, dict(over, id="b" * 24, run="13", tickets=["T-2"]), dict(over, id="c" * 24, run="14")])
    assert run()["pending"] == 1
    save(item(status="done"))  # handled before the lead was idle
    assert run()["pending"] == 0
    (data / "state.json").write_text(json.dumps({"projects": {str(root): {"lead": {"watch": False}}}}))
    workflow_news(project, ended=[dict(over, id="d" * 24)])
    assert run() == {"enabled": False}
    workflow_news(project, root="/elsewhere")
    (data / "state.json").unlink()
    with pytest.raises(subprocess.CalledProcessError):
        run()


@pytest.mark.parametrize("damaged", ["chat", "news", "queue", "tickets"])
def test_a_damaged_source_stops_only_itself(project, damaged):
    root, data, save, run, _, path = project
    save(item(status="review"))
    run()
    workflow_news(project, ended=[dict(id="a" * 24, run="12", name="Night check", tickets=["T-1"], at=1)])
    wake = data / "chat" / path().stem / "wake.json"
    wake.parent.mkdir(parents=True)
    wake.write_text(json.dumps(dict(version=1, root=str(root), wakes=[dict(to="lead", chat="C-1", n=1, at=1)])))
    broken = {"chat": wake, "news": data / "workflows/lead" / path().name, "queue": data / "ticket-queue.json",
              "tickets": root / ".director/tickets.json"}[damaged]
    broken.write_text('{"ver')
    told = []
    for _ in range(3):  # chat and the rest are never in one batch
        result = subprocess.run([BIN / "director-watch", "scan", "--claim", "--root", root, "--data", data, "--devs", "[]"],
                                capture_output=True, text=True)
        batch = json.loads(result.stdout)
        if not batch.get("token"):
            break
        assert result.returncode == 0
        told += [e["kind"] for e in batch["events"]]
        run(cmd="ack", token=batch["token"])
    lost = {"chat": ["chat"], "news": ["run-ended"], "tickets": ["run-ended"], "queue": []}[damaged]
    assert sorted(told) == [k for k in ("chat", "run-ended") if k not in lost]
    # Nothing left to deliver: Director still shows its warning.
    assert result.returncode == 1 and "cannot read" in result.stderr and "Traceback" not in result.stderr


def test_the_next_question_of_a_dev_wakes_the_lead_too(project):
    _, _, save, run, _, _ = project
    save(item())
    batch = run(dev(state="blocked"), claim=True)
    assert [e["kind"] for e in batch["events"]] == ["dev-asking"]
    run(cmd="ack", token=batch["token"])
    assert run(dev(state="blocked"))["pending"] == 0  # the same one
    assert run(dev(state="blocked", turn=2))["pending"] == 1  # answered and asked again, all between two scans


@pytest.mark.parametrize("damage", [b"", b"[]", b"null", b'{"version": 1, "ev', '{"version": 1, "root": "é'.encode()[:-1]])
def test_a_damaged_event_file_starts_again(project, damage):
    """A power cut can leave it empty or cut anywhere. The project must not stay silent for good."""
    _, data, save, run, _, path = project
    save(item(status="review"))
    run(dev())
    path().write_bytes(damage)
    assert run(dev(state="done", turn=2))["pending"] == 1
    assert path().with_suffix(".bad").exists() and run(dev(state="done", turn=2))["pending"] == 1
    (data / "state.json").write_text("{")
    result = subprocess.run([BIN / "director-watch", "scan", "--root", project[0], "--data", data, "--devs", "[]"],
                            capture_output=True, text=True)
    assert result.returncode and f"cannot read {data / 'state.json'}" in result.stderr


@pytest.fixture
def quiet(project):
    """A project at rest whose saved answer is marked: a scan that gives the mark has read nothing again."""
    root, data, save, run, _, path = project
    save(item(status="review"))
    (root / ".director/runs/one").mkdir(parents=True)
    (root / ".director/runs/one/report.json").write_text("{}")

    past = int(time.time()) - 60

    def rest(*devs, claim=False, at=None):
        for _ in range(2):  # the first scan's own write is too recent to rely on
            for folder in (root, data):
                for file in folder.rglob("*"):
                    os.utime(file, (past, past))
            run(*devs, claim=claim, at=at)
        saved = path().with_suffix(".quiet")
        last = json.loads(saved.read_text())
        saved.write_text(json.dumps(dict(last, answer={"pending": 99, "last_woken": None})))
        return last
    return project, rest


def test_a_scan_at_rest_gives_the_last_answer(quiet):
    (root, data, save, run, _, path), rest = quiet
    last = rest(dev())
    assert run(dev())["pending"] == 99
    assert run(dev(turn=2))["pending"] != 99 and run()["pending"] != 99  # another turn, another dev
    rest(dev())
    assert run(dev(), claim=True)["pending"] != 99  # the lead is idle now
    assert last["until"] - last["at"] <= 60


@pytest.mark.parametrize("left", [
    dict(claim=dict(token="x", until=OLD_S, events=[])), dict(ci={"a" * 40 + " ": dict(next_at=OLD_S, delay=240)}),
    dict(chats=dict(live=["one"], since=OLD_S, next_at=OLD_S))], ids=["claim", "ci", "chats"])
def test_a_date_that_has_passed_does_not_bring_a_full_scan_each_time(quiet, left):
    """A reservation nobody confirmed, the checks of a project that no longer follows them, conversations that are gone."""
    (_, _, _, run, _, path), rest = quiet
    run(dev())
    queue = json.loads(path().read_text())
    queue.update(claim=left["claim"]) if "claim" in left else queue["watch"].update(left)
    path().write_text(json.dumps(queue))
    assert rest(dev())["until"] > time.time()
    assert run(dev())["pending"] == 99


def test_a_change_made_while_a_scan_waits_for_its_turn_is_not_missed(quiet, monkeypatch, capsys):
    """The chat is read before the lock. What is written there while the scan waits is not in its answer."""
    (root, data, _, run, _, path), rest = quiet
    rest(dev())
    path().with_suffix(".quiet").unlink()
    wake = data / "chat" / path().stem / "wake.json"
    wake.parent.mkdir(parents=True)
    monkeypatch.setattr(sys, "argv", ["director-watch", "scan", "--root", str(root), "--data", str(data),
                                      "--devs", json.dumps([dev()])])
    watch = runpy.run_path(str(BIN / "director-watch"))
    queue, clock = watch["ticket"].Queue, time.time

    class Busy(queue):
        def __enter__(self):
            wake.write_text(json.dumps(dict(version=1, root=str(root), wakes=[dict(to="lead", chat="C-1", n=1, at=1)])))
            monkeypatch.setattr(time, "time", lambda: clock() + 5)  # its turn comes five seconds later
            return super().__enter__()

    watch["ticket"].Queue = Busy
    watch["main"]()
    monkeypatch.setattr(time, "time", clock)
    assert json.loads(capsys.readouterr().out)["pending"] == 0
    assert not path().with_suffix(".quiet").exists() and run(dev())["pending"] == 1


@pytest.mark.parametrize("change", ["tickets", "report", "new report", "chat", "news", "settings", "away", "events", "expired",
                                    "clock back", "damaged", "linked runs"])
def test_any_change_brings_a_full_scan(quiet, change):
    (root, data, save, run, _, path), rest = quiet
    rest(dev())
    assert run(dev())["pending"] == 99
    runs, saved = root / ".director/runs", path().with_suffix(".quiet")
    last = json.loads(saved.read_text())
    if change == "tickets":
        save(item(status="review"), item(2))
    elif change == "report":
        (runs / "one/report.json").write_text('{"status": "done"}')
    elif change == "new report":
        (runs / "one/report.json").unlink()
    elif change == "chat":
        (data / "chat" / path().stem).mkdir(parents=True)
        (data / "chat" / path().stem / "wake.json").write_text(json.dumps(dict(version=1, root=str(root), wakes=[])))
    elif change == "news":
        workflow_news(quiet[0], waiting=["T-9"])
    elif change == "settings":
        (data / "state.json").write_text("{}")
    elif change == "away":
        (data / "ticket-queue.json").write_text('{"version": 1, "events": []}')
    elif change == "events":
        run(token="x", cmd="release")
        path().write_text(json.dumps(dict(json.loads(path().read_text()), last_woken=5)))
    elif change == "expired":
        saved.write_text(json.dumps(dict(last, until=int(time.time()))))
    elif change == "clock back":
        saved.write_text(json.dumps(dict(last, at=time.time() + 50, until=time.time() + 100)))
    elif change == "damaged":
        saved.write_text('{"args')
    else:
        runs.rename(root / "elsewhere")
        runs.symlink_to(root / "elsewhere")
    assert run(dev())["pending"] != 99


@pytest.mark.parametrize("fields, kind", [(dict(status="todo", assignee="lead", dev=None), "ready"), (dict(status="doing"), "dev-gone")])
def test_two_minutes_are_not_stretched_by_the_last_answer(quiet, fields, kind):
    (root, data, save, run, _, path), rest = quiet
    (root / ".director/runs/one/report.json").unlink()
    start = int(time.time())
    near = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(start - 112))
    save(item(**dict(fields, updated_at=near)))
    last = rest(at=start)
    assert last["until"] == start + 8
    assert run(at=last["until"] - 0.1)["pending"] == 99
    assert run(at=last["until"] + 0.1)["pending"] == 1 and json.loads(path().read_text())["events"][0]["kind"] == kind


def test_wakes_continue_after_the_clock_moves_back(project):
    """Reservations written under a later clock must not hold until that time returns."""
    _, _, save, run, _, path = project
    day = 86400

    def shift(change):
        data = json.loads(path().read_text())
        change(data)
        path().write_text(json.dumps(data))

    save(item(status="todo"))
    first = run(claim=True)["token"]
    assert "token" not in run(claim=True)  # a current reservation still holds
    shift(lambda data: data["claim"].update(until=data["claim"]["until"] + day))
    second = run(claim=True)
    assert second["token"] != first and [e["kind"] for e in second["events"]] == ["ready"]
    run(cmd="ack", token=second["token"])

    # The quiet period of a ticket seen under the later clock restarts now.
    shift(lambda data: data["watch"]["tickets"]["T-1"].update(ready=False, since=data["watch"]["tickets"]["T-1"]["since"]
                                                             + 100 * 365 * day))
    assert run()["pending"] == 0
    assert json.loads(path().read_text())["watch"]["tickets"]["T-1"]["since"] <= time.time()


def test_a_small_clock_step_back_keeps_a_reservation_in_use(project):
    """Otherwise a second view could send the hints the first one is still sending."""
    _, _, save, run, _, path = project
    save(item(status="todo"))
    first = run(claim=True)
    data = json.loads(path().read_text())
    data["claim"]["until"] += 30  # as if the clock had moved back 30 s since
    path().write_text(json.dumps(data))
    assert [e["kind"] for e in first["events"]] == ["ready"] and "token" not in run(claim=True)
    run(cmd="ack", token=first["token"])
    assert run()["pending"] == 0


def test_an_edit_keeps_an_undelivered_ready_hint(project):
    _, _, save, run, _, _ = project
    save(item(status="todo", history=None))
    assert run()["pending"] == 1
    save(item(status="todo", updated_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())))
    assert run()["pending"] == 1


def test_partial_observation_and_project_isolation(project):
    root, data, save, run, board, path = project
    save(item(), item(2, dev="two"))
    run(dev(), dev("two"))
    run(dev(state="blocked"), cmd="observe")
    assert board()["pending"] == 1
    other = root.parent / "other"
    other.mkdir()
    result = subprocess.check_output([BIN / "director-watch", "scan", "--root", other, "--data", data,
                                      "--devs", "[]", "--claim"])
    assert json.loads(result)["pending"] == 0
    assert len(list((data / "events").glob("*.json"))) == 2
    assert run(dev(state="blocked"), dev("two"))["pending"] == 1


@pytest.mark.parametrize("turn", [1, 2, None])
def test_only_a_proven_new_turn_retires_the_previous_end(project, turn):
    _, _, _, run, _, _ = project
    run(dev())
    assert run(dev(state="idle"))["pending"] == 1
    assert run(dev(turn=turn))["pending"] == (0 if turn == 2 else 1)
    event, = run(dev(state="idle", turn=turn), claim=True)["events"]
    assert event["kind"] == "dev-ended" and event["revision"] == 2


def test_a_whole_second_turn_between_scans_and_automatic_cleanup(project):
    root, data, save, run, board, path = project
    run(dev(state="done"), cmd="observe")
    first = run(dev(state="done"), claim=True)
    run(cmd="ack", token=first["token"])
    assert run(dev(state="idle"))["pending"] == 0
    second = run(dev(state="idle", turn=2), claim=True)
    assert [e["kind"] for e in second["events"]] == ["dev-ended"]
    run(cmd="ack", token=second["token"])
    assert run()["pending"] == 0


def test_late_answer_after_reassignment_is_not_deliverable(project):
    root, data, save, run, board, path = project
    run(dev(state="blocked"))
    save(item(dev="another"))
    assert run(dev(state="blocked"), dev("another"), claim=True)["pending"] == 0


def test_observed_dev_exit_does_not_duplicate_a_missing_ticket(project):
    root, data, save, run, board, path = project
    run(dev(state="gone"), cmd="observe")
    batch = run(claim=True)
    assert [e["kind"] for e in batch["events"]] == ["dev-gone"]
    run(cmd="ack", token=batch["token"])
    assert run()["pending"] == 0


def test_report_and_queue_symlinks_are_never_followed(project):
    root, data, save, run, board, path = project
    run(dev())
    report = root / ".director/runs/one/report.json"
    report.parent.mkdir(parents=True)
    report.symlink_to(root / ".director/tickets.json")
    assert run(dev())["pending"] == 0
    external = root / "forged"
    queue = path()
    queue.rename(external)
    queue.symlink_to(external)
    with pytest.raises(subprocess.CalledProcessError):
        run(dev(state="blocked"))
    assert board() == {"error": True}
    assert not json.loads(external.read_text())["events"]


def test_decision_answer_wakes_only_tickets_with_no_remaining_wait(project):
    root, data, save, run, board, path = project
    save(item(status="todo"), item(2, status="todo", depends_on=["T-3"]), item(3, status="blocked"))
    user_queue = data / "ticket-queue.json"

    def ticket(*args):
        return json.loads(subprocess.check_output([BIN / "director-ticket", "--root", root, *args]))

    ticket("decide", "add", "T-1", "Export format?", "--option", "CSV", "Plain text",
           "--recommend", "CSV", "--why", "Ready", "--link", "T-2", "--wait", "--json")
    before = ticket("board", "--queue", user_queue)
    assert [t["waiting_on"] for t in before["tickets"]] == [["D-1"], ["T-3", "D-1"], []]
    assert run()["pending"] == 0
    ticket("decide", "answer", "D-1", "--revision", "1", "--option", "CSV", "--queue", user_queue, "--json")
    batch = run(claim=True)
    assert [(e["id"], e["kind"]) for e in batch["events"]] == [("T-1", "unblocked")]
    after = ticket("board", "--queue", user_queue)
    assert after["watch"]["pending"] == 1
    assert after["tickets"][0]["decisions"][0]["answer"] == "CSV"
    assert [t["waiting_on"] for t in after["tickets"]] == [[], ["T-3"], []]
    run(cmd="ack", token=batch["token"])
    assert run()["pending"] == 0
    answer = ticket("next", "--queue", user_queue)
    assert (answer["id"], answer["kind"], answer["answer"]) == ("D-1", "answer", "CSV")
    assert "CSV" not in path().read_text()


def test_a_dev_that_is_only_open_wakes_nobody(project):
    """Opening a dev ends in an idle terminal, seconds before its first brief."""
    root, data, save, run, _, path = project
    started = int(time.time() * 1000) - 5000
    one = lambda state, turn: dict(dev(state=state, turn=turn), started=started)
    assert run(one("working", 0))["pending"] == 0
    assert run(one("idle", 1))["pending"] == run(one("idle", 1))["pending"] == 0
    sent = data / "inboxes" / hashlib.sha256(str(root).encode()).hexdigest() / "one.lock"
    sent.parent.mkdir(parents=True)
    sent.write_text("1 0")
    assert run(one("working", 1))["pending"] == 0
    assert run(one("idle", 2), claim=True)["events"][0]["kind"] == "dev-ended"


@pytest.mark.parametrize("last", ["gone", "error", "blocked", "by hand", "report"])
def test_what_an_open_dev_without_a_brief_still_says(project, last):
    root, _, _, run, _, _ = project
    started = int(time.time() * 1000) - 5000
    one = lambda state, turn: dict(dev(state=state, turn=turn), started=started)
    run(one("working", 0))
    run(one("idle", 1))
    if last == "report":
        report = root / ".director/runs/one/report.json"
        report.parent.mkdir(parents=True)
        report.write_text("{}")
    then = {"gone": [], "error": [one("error", 1)], "blocked": [one("blocked", 1)], "by hand": [one("idle", 2)], "report": [one("idle", 1)]}[last]
    kind = {"gone": "dev-gone", "blocked": "dev-asking"}.get(last, "dev-ended")
    assert run(*then, claim=True)["events"][0]["kind"] == kind


def test_a_dev_opened_again_after_an_earlier_brief(project):
    root, data, _, run, _, _ = project
    sent = data / "inboxes" / hashlib.sha256(str(root).encode()).hexdigest() / "one.lock"
    sent.parent.mkdir(parents=True)
    sent.write_text("1 0")
    os.utime(sent, (time.time() - 100,) * 2)
    later = dict(dev(state="idle", turn=1, instance="new"), started=int(time.time() * 1000) - 5000)
    run(dict(later, state="working", turn=0))
    assert run(later)["pending"] == 0


@pytest.mark.parametrize("beside", [None, {"open": False}])
def test_the_settings_saved_under_a_link_count(project, tmp_path, beside):
    root, data, save, run, board, _ = project
    link, state = tmp_path / "link", data / "state.json"
    link.symlink_to(root)
    save(item(assignee="dev", ci={"revision": "a" * 40, "pr": None, "due_at": 1, "final": None}))

    def settings(**lead):
        state.write_text(json.dumps({"projects": {str(link): {"lead": lead}, **({str(root): beside} if beside else {})}}))
    settings(watch=False)
    assert run(dev(state="blocked")) == {"enabled": False} and board()["enabled"] is False
    settings(watch=True)
    assert run(dev(state="blocked"))["pending"] == 1 and board()["enabled"] is True
    api = runpy.run_path(str(BIN / "director-ticket"))
    for lead, follows in (({"follow_ci": True}, True), ({}, False), ({"follow_ci": True, "watch": False}, False)):
        settings(**lead)
        assert api["ci_enabled"](data, str(root)) is follows


def test_ten_thousand_ready_tickets_are_seen_at_once(project):
    """The page stops a scan after 5 seconds, and then nothing would ever wake the lead."""
    root, data, *_ = project
    rows = [item(n, dev=None, assignee="lead", status="todo") for n in range(1, 10_001)]
    (root / ".director/tickets.json").write_text(json.dumps({"version": 1, "next": 10_001, "tickets": rows}))
    watch = runpy.run_path(str(BIN / "director-watch"))
    state = {"root": str(root.resolve()), "watch": {"tickets": {}, "devs": {}}, "events": [], "next": 1}
    for _ in range(2):
        start = time.process_time()
        watch["scan"](state, OLD_S + 1000, [], True, None, data)
        assert time.process_time() - start < 2  # a tenth of it is enough. It was 4 and 11 when each ticket searched all the events
        assert [event["id"] for event in state["events"]] == [f"T-{n}" for n in range(1, 10_001)]


def test_an_event_that_comes_again_replaces_the_first_one():
    watch = runpy.run_path(str(BIN / "director-watch"))
    data, there = {"events": [], "next": 1}, set()
    for at, id_ in enumerate(("T-1", "T-2", "T-1")):
        watch["enqueue"](data, at, "ready", id_, there=there)
    assert [(event["id"], event["at"], event["revision"]) for event in data["events"]] == [("T-2", 1, 2), ("T-1", 2, 3)]
