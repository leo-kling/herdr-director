"""Private mandate lifecycle, including the real user queue and watcher. No Herdr process."""
import json
import os
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"


@pytest.fixture
def project(tmp_path):
    root, home = tmp_path / "project", tmp_path / "app"
    root.mkdir()
    data = home / "data/director"
    queue = data / "ticket-queue.json"

    def run(*args, cwd=root, fail=False):
        result = subprocess.run([BIN / ("director-" + args[0]), *args[1:]], cwd=cwd,
                                env={**os.environ, "HERDR_APP_HOME": str(home)}, capture_output=True, text=True)
        assert bool(result.returncode) == fail, result
        assert "Traceback" not in result.stderr
        return result.stderr if fail else json.loads(result.stdout)

    def ticket(*args, **kw):
        return run("ticket", *args, "--json", **kw)

    def away(*args, **kw):
        return run("dev", "away", *args, **kw)

    def start(ids="T-1", *extra, **kw):
        return away("start", "--tickets", ids, "--max-concurrent", "2", "--until", str(int(time.time()) + 3600),
                    "--note", "Check A.\nNo release.", *extra, **kw)

    def scan(*args):
        return run("watch", "scan", "--claim", "--data", data, "--root", root, "--devs", "[]", *args)

    ticket("add", "Ship A", "--assignee", "dev")
    return root, queue, run, ticket, away, start, scan


def test_private_scope_snapshot_notices_and_summary(project):
    root, queue, run, ticket, away, start, scan = project
    ticket("add", "Research", "--kind", "investigation")
    ticket("add", "Paused")
    ticket("set", "T-3", "--paused", "yes")
    ticket("add", "Wait", "--depends-on", "T-1")
    ticket("add", "User", "--assignee", "user")
    ticket("add", "Later", "--status", "backlog")
    ticket("add", "Working", "--status", "doing")
    ticket("add", "Choice")
    ticket("decide", "add", "T-8", "Proceed?", "--option", "No", "Delay", "--recommend", "No",
           "--why", "Unsafe", "--wait")
    ready = away("show")["ready"]
    assert [t["id"] for t in ready] == ["T-1", "T-2"]
    for ids in ("", "T-3", "T-1,T-4", "T-5", "T-6", "T-7", "T-8", "T-99", "T-1,T-1"):
        start(ids, fail=True)
    start("T-1", "--until", "1", fail=True)
    start("T-1", "--max-concurrent", "0", fail=True)
    ticket("set", "T-1", "--detail", "New scope")
    start("T-1", "--snapshots", ready[0]["snapshot"], fail=True)
    store = root / ".director/tickets.json"
    before = store.read_bytes()
    m = start("T-1,T-2")
    assert m["status"] == "active" and m["id"] == "M-1" and m["revision"] == 1
    assert m["tickets"] == ["T-1", "T-2"] and m["note"] == "Check A.\nNo release."
    assert store.read_bytes() == before and list(store.parent.iterdir()) == [store]
    assert queue.stat().st_mode & 0o777 == 0o600
    start(fail=True)
    ticket("comment", "T-1", "Comment", "--by", "user", "--queue", queue)
    event = run("ticket", "next", "--queue", queue)
    assert event["kind"] == "away" and event["until"] == m["until"] and "note" not in event
    summary = ("summary", "M-1", "--verified", "T-1 tests passed", "--integrated", "None",
               "--failed", "None", "--decisions", "None")
    away(*summary, "--revision", "1", fail=True)
    away("stop", "M-1", "--revision", "2", fail=True)
    assert away("stop", "M-1", "--revision", "1")["status"] == "stopped"
    assert not run("ticket", "ack", "M-1", "--kind", "away", "--revision", "1", "--queue", queue)["acked"]
    batch = scan()
    assert batch["events"][0]["kind"] == "away-ended"
    run("watch", "release", "--root", root, "--data", queue.parent, "--token", batch["token"])
    away(*summary, "--revision", "1", fail=True)
    final = away(*summary, "--revision", "2")
    assert final["summary"]["verified"] == "T-1 tests passed"
    assert scan()["pending"] == 0
    away(*summary, "--revision", "3", fail=True)
    assert run("ticket", "next", "--queue", queue)["kind"] == "back"
    assert run("ticket", "ack", "M-1", "--kind", "back", "--revision", "2", "--queue", queue)["acked"]
    assert run("ticket", "next", "--queue", queue)["kind"] == "comment"
    assert away("show")["mandates"] == [dict(final, changed=[])]
    ticket("done", "T-2")
    board = run("ticket", "board", "--queue", queue, "--done", "0")
    assert "T-2" in {t["id"] for t in board["tickets"]}
    assert start()["id"] == "M-2"
    away("resume", "M-1", fail=True)


def test_expiry_without_user_return_survives_reload_and_disabled_wakes(project):
    root, queue, run, ticket, away, start, scan = project
    start()
    private = json.loads(queue.read_text())
    private["away"][str(root)][0]["until"] = private["events"][0]["until"] = 1
    queue.write_text(json.dumps(private))
    assert away("show")["mandates"][0]["status"] == "expired"
    assert run("ticket", "next", "--queue", queue) is None
    data = queue.parent
    (data / "state.json").write_text(json.dumps({"projects": {str(root): {"lead": {"watch": False}}}}))
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: scan(), range(2)))
    batch, = [r for r in results if r.get("token")]
    event, = batch["events"]
    assert event["kind"] == "away-ended" and event["id"] == "M-1"
    run("watch", "ack", "--root", root, "--data", data, "--token", batch["token"])
    assert not scan()["pending"]
    assert away("resume", "M-1")["returned_at"]
    assert start()["id"] == "M-2"
    assert len(away("show")["mandates"]) == 2  # still waiting for M-1's summary


@pytest.mark.parametrize("seen_by", ["show", "scan", "start", "summary"])
def test_a_clock_set_back_does_not_start_a_mandate_again(project, seen_by, monkeypatch):
    root, queue, run, ticket, away, start, scan = project
    start()

    def until(seconds):
        """The end moves instead of the clock: the same for Director."""
        private = json.loads(queue.read_text())
        private["away"][str(root)][0]["until"] = int(time.time()) + seconds
        queue.write_text(json.dumps(private))
    until(-60)
    if seen_by == "show":
        assert away("show")["mandates"][0]["status"] == "expired"
    elif seen_by == "scan":
        assert scan()["events"][0]["kind"] == "away-ended"
    elif seen_by == "start":
        for name in ("hc", "codex"):  # stand-ins: a computer without an agent refuses before it looks at the mandate
            (root.parent / name).write_text("#!/bin/sh\n[ \"$1\" = get ] && exit 3\necho '{\"terminals\": []}'\n")
            (root.parent / name).chmod(0o755)
        monkeypatch.setenv("PATH", f"{root.parent}:{os.environ['PATH']}")
        assert "Dispatch on hold" in run("dev", "start", "ship", "--engine", "codex", "--cwd", root, "--mandate", "M-1", fail=True)
    else:
        away("summary", "M-1", "--revision", "1", *(word for name in ("verified", "integrated", "failed", "decisions") for word in ("--" + name, "None")))
        private = json.loads(queue.read_text())
        private["away"][str(root)][0].pop("ended_at")  # a summary written by an earlier version
        queue.write_text(json.dumps(private))
    until(3600)
    mandate, = away("show")["mandates"]
    assert mandate["status"] == "expired" and mandate["stopped_at"] is None  # the user did not stop it
    run("dev", "start", "ship", "--cwd", root, "--mandate", "M-1", fail=True)
    away("stop", "M-1", "--revision", str(mandate["revision"]), fail=True)
    assert away("resume", "M-1")["returned_at"] and start()["id"] == "M-2"


def test_private_project_isolation_and_concurrent_start(project):
    root, queue, run, ticket, away, start, scan = project
    other = root.parent / "other"
    other.mkdir()
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(subprocess.run, [BIN / "director-dev", "away", "start", "--tickets", "T-1",
                "--max-concurrent", "1", "--until", "4102444800"], cwd=root,
                env={**os.environ, "HERDR_APP_HOME": str(queue.parents[2])}, capture_output=True) for _ in range(2)]
        assert sorted(job.result().returncode for job in jobs) == [0, 1]
    ticket("add", "Other", cwd=other)
    (other / ".director/ticket-queue.json").write_bytes(queue.read_bytes())
    assert away("show", cwd=other)["mandates"] == []
    assert run("ticket", "next", "--queue", queue, cwd=other) is None
    start(cwd=other)
    (root / ".director/tickets.json").write_text("broken")
    assert away("show")["error"]
    away("stop", "M-1", "--revision", "1")
    assert run("ticket", "next", "--queue", queue)["kind"] == "back"
    assert away("show", cwd=other)["mandates"][0]["status"] == "active"


def test_return_card_collects_only_new_lead_flags_in_scope(project):
    root, queue, run, ticket, away, start, scan = project
    ticket("add", "Outside")
    ticket("comment", "T-1", "Flagged: Earlier change")
    start()
    ticket("comment", "T-2", "Flagged: Outside")
    ticket("comment", "T-1", "Flagged: Other author", "--by", "user")
    ticket("comment", "T-1", "Regular comment")
    ticket("comment", "T-1", "Flagged: Removed old.js")
    ticket("comment", "T-1", "Flagged: Updated CI")
    ticket("done", "T-1")
    away("stop", "M-1", "--revision", "1")
    ticket("comment", "T-1", "Flagged: After Stop")
    away("summary", "M-1", "--revision", "2", "--verified", "T-1 passed", "--integrated", "None",
         "--failed", "None", "--decisions", "None")
    assert away("show")["mandates"][0]["summary"]["flagged"] == "T-1 · Removed old.js\nT-1 · Updated CI"


def test_revert_creates_a_user_request_outside_the_mandate(project):
    root, queue, run, ticket, away, start, scan = project
    start()
    ticket("decide", "add", "T-1", "Format?", "--option", "CSV", "Plain", "--recommend", "CSV",
           "--why", "Supported", "--decided-by-lead", "CSV")
    ticket("decide", "revert", "D-1", "--revision", "1", "--queue", queue)
    m, = away("show")["mandates"]
    assert m["status"] == "active" and m["tickets"] == ["T-1"] and not m["changed"]
    assert run("ticket", "ack", "M-1", "--kind", "away", "--revision", "1", "--queue", queue)["acked"]
    assert run("ticket", "next", "--queue", queue)["id"] == "T-2"


@pytest.mark.parametrize("first", ["show", "dispatch"])
def test_failed_expiry_save_does_not_restore_permission_after_clock_correction(tmp_path, monkeypatch, capsys, caplog, first):
    import sys
    sys.path.insert(0, str(Path(__file__).parent / "helpers"))
    from tasks import World, dd

    w = World(tmp_path, monkeypatch, capsys, caplog)
    w.ticket("add", "Work", "--assignee", "dev", "--dev", "cart")
    w.away("T-1", until=120)
    dev = dd.DevTerminal("cart", str(w.root))
    show = dd.parser().parse_args(["away", "show"])
    dd.check_dispatch(dev, "M-1")

    def full(*args):
        raise OSError(28, "Disk full")

    now = time.time()
    with monkeypatch.context() as patch:
        patch.setattr(time, "time", lambda: now + 180)
        patch.setattr(dd.ticket_api().Queue, "save", full)
        if first == "show":
            view = dd.away_command(show)
            assert view["mandates"][0]["status"] == "expired" and "Disk full" in view["error"]
        else:
            with pytest.raises(ValueError, match="on hold.*Disk full"):
                dd.check_dispatch(dev, "M-1")
    with pytest.raises(ValueError, match="on hold"):
        dd.check_dispatch(dev, "M-1")
    assert dd.away_command(show)["mandates"][0]["status"] == "expired"
