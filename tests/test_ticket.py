"""Exercise the installed-style CLI in isolated folders and real Git worktrees."""
import errno
import fcntl
import json
import os
import re
import runpy
import shutil
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from helpers.cli import run_cli

CLI = Path(__file__).resolve().parents[1] / "mods" / "director" / "bin" / "director-ticket"
# This file starts the command about 1,500 times: keep its compiled code, as Director does for its own calls.
RUN = [CLI.parents[1] / "cached.py", CLI]
FILE = Path(".director/tickets.json")
STAMP = r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z"


@pytest.fixture(autouse=True)
def isolate_terminal(monkeypatch, tmp_path_factory):
    monkeypatch.delenv("HC_TERMINAL_ID", raising=False)
    monkeypatch.delenv("HC_INFO", raising=False)
    tools = tmp_path_factory.mktemp("fake-hc")
    # Keep migration records and global Auto issue consent outside the real Herdr home.
    monkeypatch.setenv("HERDR_APP_HOME", str(tools / "app"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path_factory.getbasetemp() / "cache"))
    hc = tools / "hc"
    hc.write_text('#!/bin/sh\nprintf "%s\\n" "$@" >> "$LOG"\n'
                  'if [ "$1" = get ]; then echo "$HC_INFO"; exit 0; fi\necho noise\nexit 1\n')
    hc.chmod(0o700)
    log = tools / "labels"
    monkeypatch.setenv("LOG", str(log))
    monkeypatch.setenv("PATH", f"{tools}:{os.environ['PATH']}")
    return log


def ticket(cwd, *args, exit_code=0):
    result = run_cli([*RUN, *args], cwd=cwd)
    assert result.returncode == exit_code, result.stderr
    if exit_code:
        assert result.stderr and not result.stdout
        assert "Traceback" not in result.stderr
    return result.stdout


def test_empty_project_is_read_only(tmp_path):
    assert ticket(tmp_path, "list") == ""
    assert ticket(tmp_path, "list", "--json") == "[]\n"
    assert ticket(tmp_path, "learned") == ""
    for cmd in ("show", "set", "done"):
        ticket(tmp_path, cmd, "T-1", exit_code=3)
    assert not (tmp_path / ".director").exists()


def test_add_defaults_and_format(tmp_path):
    assert ticket(tmp_path, "add", "Réparer") == "T-1\n"
    text = (tmp_path / FILE).read_text()
    data = json.loads(text)
    stamp = data["tickets"][0]["created_at"]
    assert re.fullmatch(STAMP, stamp)
    assert data == {"version": 1, "next": 2, "tickets": [{
        "id": "T-1", "title": "Réparer", "detail": "", "assignee": "lead", "status": "todo",
        "kind": "change", "dev": None, "activity": None, "created_at": stamp, "updated_at": stamp, "history": [],
    }]}
    assert text == json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    assert ticket(tmp_path, "list") == "T-1  todo    lead  Réparer  time in doing 0m\n"


def without_dependencies(ticket):
    return dict(ticket, spent_min=0, waiting_on=[], blocks=[])


def test_list_show_and_done(tmp_path):
    title = "Devs banner like the lead's"
    detail = "line 1\nline 2"
    assert ticket(tmp_path, "add", title, "--detail", detail, "--status", "doing",
                  "--assignee", "lead", "--dev", "dev-banner") == "T-1\n"
    row = f"T-1  doing   lead  {title}  (dev: dev-banner)  time in doing 0m\n"
    assert ticket(tmp_path, "list") == row
    assert row + detail in ticket(tmp_path, "show", "T-1")
    ticket(tmp_path, "done", "T-1")
    ticket(tmp_path, "done", "T-1")
    assert ticket(tmp_path, "add", "Decide", "--assignee", "user") == "T-2\n"
    tickets = json.loads((tmp_path / FILE).read_text())["tickets"]
    done, todo = [without_dependencies(t) for t in tickets]
    assert done["detail"] == detail and done["status"] == "done"
    assert done["history"] == [{"at": done["updated_at"], "by": "lead", "field": "status",
                                 "from": "doing", "to": "done"}]
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json")) == done
    assert json.loads(ticket(tmp_path, "list", "--json")) == [todo]
    assert json.loads(ticket(tmp_path, "list", "--json", "--all")) == [done, todo]
    assert ticket(tmp_path, "list") == "T-2  todo    user  Decide  time in doing 0m\n"
    assert ticket(tmp_path, "list", "--all") == row.replace("doing", "done ", 1) + "T-2  todo    user  Decide  time in doing 0m\n"


@pytest.mark.parametrize("slug", ["fix/me", "a" * 30, "fix-"])
def test_refuse_ambiguous_slugs(tmp_path, isolate_terminal, slug):
    ticket(tmp_path, "add", "Bad", "--dev", slug, exit_code=2)
    ticket(tmp_path, "add", "Job")
    ticket(tmp_path, "set", "T-1", "--dev", slug, exit_code=2)
    assert not isolate_terminal.exists()


def test_activity_is_transient_and_shown_after_owner(tmp_path):
    queue = tmp_path / "queue.json"
    view(tmp_path, queue, "add", "Job", "--assignee", "dev")
    queued = queue.read_bytes()
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    item = data["tickets"][0]
    del item["activity"]  # existing v1 records
    item["updated_at"] = "2001-01-01T00:00:00Z"
    path.write_text(json.dumps(data))
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["activity"] is None
    for phase in ("preparing", "reviewing", "integrating", "fixing"):
        result = json.loads(ticket(tmp_path, "set", "T-1", "--activity", phase, "--json", "--queue", queue))
        assert result["changed"] and not result["notify"] and not result["queued"]
        activity = result["activity"]
        assert activity == dict(by="lead", phase=phase, at=activity["at"])
        assert re.fullmatch(STAMP, activity["at"])
        assert json.loads(path.read_text())["tickets"] == [dict(item, activity=activity)]
        assert json.loads(ticket(tmp_path, "list", "--json"))[0]["activity"] == activity
        assert json.loads(ticket(tmp_path, "board"))["tickets"][0]["activity"] == activity
        assert f"dev   lead:{phase}  Job" in ticket(tmp_path, "list")
    item["activity"] = dict(activity, at="2001-01-01T00:00:00Z")
    path.write_text(json.dumps(data))
    for args in (["list"], ["show", "T-1"]):
        assert "lead:fixing (stale)" in ticket(tmp_path, *args)
    ticket(tmp_path, "set", "T-1", "--activity", "unknown", exit_code=2)
    ticket(tmp_path, "set", "T-1", "--activity", "none")
    assert json.loads(path.read_text())["tickets"] == [dict(item, activity=None)]
    assert queue.read_bytes() == queued


@pytest.mark.parametrize("status", ["blocked", "canceled", "done"])
def test_activity_clears_on_status_change(tmp_path, status):
    ticket(tmp_path, "add", "Job")
    ticket(tmp_path, "set", "T-1", "--activity", "reviewing")
    if status == "done":
        ticket(tmp_path, "done", "T-1")
    else:
        ticket(tmp_path, "set", "T-1", "--status", status, "--comment", "Stop", "--by", "user")
    saved = json.loads((tmp_path / FILE).read_text())["tickets"][0]
    assert saved["activity"] is None and [e["field"] for e in saved["history"]] == ["status"]


def test_conditional_set_checks_snapshot_before_any_writes(tmp_path):
    ticket(tmp_path, "add", "Job", "--assignee", "dev", "--dev", "x", "--status", "doing")
    revision = json.loads(ticket(tmp_path, "list", "--json", "--with-revision"))[0]["revision"]
    change = ["set", "T-1", "--status", "review", "--comment", "Finished"]
    path = tmp_path / FILE
    before = path.read_bytes()
    ticket(tmp_path, "set", "T-1", "--dev-number", "7", exit_code=4)
    assert path.read_bytes() == before
    for guard in (["--if-dev", "y"], ["--if-status", "todo"], ["--if-assignee", "lead"]):
        ticket(tmp_path, *change, *guard, exit_code=4)
        assert path.read_bytes() == before
    ticket(tmp_path, "set", "T-1", "--activity", "fixing")  # updated_at and history unchanged
    before = path.read_bytes()
    ticket(tmp_path, *change, "--if-revision", revision, exit_code=4)
    assert path.read_bytes() == before
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    before = path.read_bytes()
    ticket(tmp_path, *change, "--if-status", "doing", exit_code=4)
    assert path.read_bytes() == before
    ticket(tmp_path, "set", "T-1", "--paused", "no")
    revision = json.loads(ticket(tmp_path, "show", "T-1", "--json", "--with-revision"))["revision"]
    ticket(tmp_path, *change, "--if-revision", revision, "--if-status", "doing", "--if-dev", "x",
           "--if-assignee", "dev")
    saved = json.loads(path.read_text())["tickets"][0]
    assert saved["status"] == "review" and [c["text"] for c in saved["comments"]] == ["Finished"]


def test_paused_ticket_accepts_current_revision_only_and_keeps_automatic_guards(tmp_path):
    ticket(tmp_path, "add", "Job", "--assignee", "dev", "--dev", "x", "--status", "doing")
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    stale = json.loads(ticket(tmp_path, "show", "T-1", "--json", "--with-revision"))["revision"]
    ticket(tmp_path, "set", "T-1", "--title", "Updated", "--if-revision", stale)
    current = json.loads(ticket(tmp_path, "show", "T-1", "--json", "--with-revision"))["revision"]
    path = tmp_path / FILE
    before = path.read_bytes()
    resume = ["set", "T-1", "--by", "user", "--paused", "no", "--if-revision"]
    ticket(tmp_path, *resume, stale, exit_code=4)
    assert path.read_bytes() == before
    for guard in (["--if-status", "doing"], ["--if-dev", "x"], ["--if-assignee", "dev"], ["--if-ready"]):
        ticket(tmp_path, "set", "T-1", "--status", "review", "--if-revision", current, *guard, exit_code=4)
        assert path.read_bytes() == before
    ticket(tmp_path, *resume, current)
    saved = json.loads(path.read_text())["tickets"][0]
    assert saved["paused_at"] is None and saved["notify_lead"] == "resume"
    assert saved["title"] == "Updated" and saved["status"] == "doing"


def test_conditional_rework_rechecks_other_tickets(tmp_path):
    ticket(tmp_path, "add", "Base", "--status", "done")
    ticket(tmp_path, "add", "Job", "--status", "review", "--depends-on", "T-1")
    revision = json.loads(ticket(tmp_path, "show", "T-2", "--json", "--with-revision"))["revision"]
    ticket(tmp_path, "set", "T-1", "--status", "todo")
    before = (tmp_path / FILE).read_bytes()
    ticket(tmp_path, "set", "T-2", "--status", "doing", "--if-ready", "--if-revision", revision, exit_code=4)
    assert (tmp_path / FILE).read_bytes() == before


@pytest.mark.parametrize("name", ["long-dev-" + "x" * 20, "dr-x"])
def test_set_dev_number_from_live_terminal(tmp_path, monkeypatch, isolate_terminal, name):
    term = "dr-" + name
    labels = {"director.project": str(tmp_path.resolve()), "director.slug": name, "director.role": "dev",
              "director.task": "Job", "director.number": "2"}
    info = {"name": term, "state": "live", "labels": labels}
    ticket(tmp_path, "add", "Job")
    monkeypatch.setenv("HC_INFO", json.dumps(info))
    result = json.loads(ticket(tmp_path, "set", "T-1", "--dev", name, "--json"))
    assert isolate_terminal.read_text().splitlines() == ["get", term, "--json"]
    assert result["dev_number"] == 2 and result["changed"] and not result["notify"]
    for cmd in (["list"], ["show", "T-1"]):
        assert f"(Dev #2 · {name})" in ticket(tmp_path, *cmd)
    assert json.loads(ticket(tmp_path, "board"))["tickets"][0]["dev_number"] == 2
    assert not json.loads(ticket(tmp_path, "set", "T-1", "--dev", name, "--json"))["changed"]
    labels["director.number"] = "3"
    monkeypatch.setenv("HC_INFO", json.dumps(info))
    assert json.loads(ticket(tmp_path, "set", "T-1", "--dev", name, "--json"))["changed"]
    monkeypatch.setenv("HC_INFO", "")
    ticket(tmp_path, "set", "T-1", "--dev", name)
    ticket(tmp_path, "done", "T-1")
    saved = json.loads((tmp_path / FILE).read_text())["tickets"][0]
    assert saved["dev_number"] == 3 and [e["field"] for e in saved["history"]] == ["dev", "status"]
    assert f"(Dev #3 · {name})" in ticket(tmp_path, "list", "--all")
    ticket(tmp_path, "set", "T-1", "--dev", "none")
    saved = json.loads((tmp_path / FILE).read_text())["tickets"][0]
    assert saved["dev"] is None and saved.get("dev_number") is None


@pytest.mark.parametrize("bad", [{"state": "exited"}, {"name": "dr-other"}, {"director.project": "/other"},
                                  {"director.role": "lead"}, {"director.slug": "other"}, {"director.number": "0"},
                                  {"director.number": "x"}, {"director.number": True}, None])
def test_reassignment_never_inherits_a_wrong_number(tmp_path, monkeypatch, bad):
    ticket(tmp_path, "add", "Job", "--dev", "before")
    data = json.loads((tmp_path / FILE).read_text())
    data["tickets"][0]["dev_number"] = 4
    (tmp_path / FILE).write_text(json.dumps(data))
    labels = {"director.project": str(tmp_path.resolve()), "director.slug": "after", "director.role": "dev",
              "director.task": "Job", "director.number": "2"}
    info = {"name": "dr-after", "state": "live", "labels": labels}
    if bad:
        (info if "state" in bad or "name" in bad else labels).update(bad)
    monkeypatch.setenv("HC_INFO", json.dumps(info) if bad else "invalid")
    ticket(tmp_path, "set", "T-1", "--dev", "after")
    saved = json.loads((tmp_path / FILE).read_text())["tickets"][0]
    assert saved["dev"] == "after" and saved.get("dev_number") is None
    assert "(dev: after)" in ticket(tmp_path, "list")


def test_dependencies_follow_status_across_ticket_outputs(tmp_path):
    ticket(tmp_path, "add", "Design", "--status", "backlog")
    ticket(tmp_path, "add", "Review", "--status", "canceled", "--comment", "Skipped")
    ticket(tmp_path, "add", "Setup", "--status", "done")
    added = json.loads(ticket(tmp_path, "add", "Build", "--depends-on", "T-2, T-3,T-1,T-2", "--json"))
    assert added["waiting_on"] == ["T-2", "T-1"] and added["blocks"] == []
    ticket(tmp_path, "add", "Ship", "--depends-on", "T-4,T-1")
    ticket(tmp_path, "set", "T-4", "--priority", "now")
    text = ticket(tmp_path, "list")
    assert text.startswith("T-4  NOW  todo") and "waits on T-2, T-1" in text and "⚠ T-2 canceled" in text
    shown = ticket(tmp_path, "show", "T-4")
    assert "waits on T-2, T-1" in shown and "⚠ T-2 canceled" in shown and "blocks T-5" in shown
    build, design, ship = json.loads(ticket(tmp_path, "list", "--json"))
    assert build["depends_on"] == ["T-2", "T-3", "T-1"] and build["waiting_on"] == added["waiting_on"]
    assert design["blocks"] == ["T-4", "T-5"] and ship["waiting_on"] == ["T-4", "T-1"]
    board = json.loads(ticket(tmp_path, "board", "--done", "0"))
    assert board["omitted_done"] == 2 and len(board["tickets"]) == 3
    assert board["omitted_dependencies"] == {"T-2": {"title": "Review", "status": "canceled"},
                                              "T-3": {"title": "Setup", "status": "done"}}
    for row in [board["tickets"][1], json.loads(ticket(tmp_path, "progress", "10", "--ticket", "T-4", "--json"))[0],
                json.loads(ticket(tmp_path, "comment", "T-4", "Waiting", "--json"))]:
        assert row["waiting_on"] == ["T-2", "T-1"] and row["blocks"] == ["T-5"]
    assert json.loads(ticket(tmp_path, "done", "T-2", "--json"))["blocks"] == ["T-4"]
    ticket(tmp_path, "done", "T-1")
    ready = json.loads(ticket(tmp_path, "show", "T-4", "--json"))
    assert ready["waiting_on"] == [] and ready["status"] == "todo" and "canceled" not in ticket(tmp_path, "list")
    ticket(tmp_path, "set", "T-1", "--status", "todo")
    assert json.loads(ticket(tmp_path, "show", "T-4", "--json"))["waiting_on"] == ["T-1"]
    ticket(tmp_path, "done", "T-4")
    ticket(tmp_path, "set", "T-5", "--status", "canceled", "--comment", "Stopped")
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["blocks"] == []
    for stored in json.loads((tmp_path / FILE).read_text())["tickets"]:
        assert "waiting_on" not in stored and "blocks" not in stored


def test_replace_and_clear_dependencies_with_history_and_no_notification(tmp_path):
    queue = tmp_path / "q.json"
    for name in ("One", "Two", "Three"):
        ticket(tmp_path, "add", name)
    ticket(tmp_path, "set", "T-3", "--depends-on", "T-1,T-2")
    change = view(tmp_path, queue, "set", "T-3", "--depends-on", "T-2")
    assert change["waiting_on"] == ["T-2"] and change["changed"] and not change["notify"]
    assert not view(tmp_path, queue, "set", "T-3", "--depends-on", "T-2")["changed"]
    cleared = view(tmp_path, queue, "set", "T-3", "--depends-on", "none")
    assert cleared["waiting_on"] == [] and not queue.exists()
    saved = json.loads((tmp_path / FILE).read_text())["tickets"][2]
    assert saved["depends_on"] == [] and saved["status"] == "todo"
    assert [(e["field"], e["by"], e["from"], e["to"]) for e in saved["history"]] == [
        ("depends_on", "lead", [], ["T-1", "T-2"]), ("depends_on", "user", ["T-1", "T-2"], ["T-2"]),
        ("depends_on", "user", ["T-2"], [])]


def test_invalid_dependencies_refuse_the_whole_edit(tmp_path):
    ticket(tmp_path, "add", "First")
    ticket(tmp_path, "add", "Second", "--depends-on", "T-1", "--status", "done")
    ticket(tmp_path, "add", "Third", "--depends-on", "T-2")
    original = (tmp_path / FILE).read_bytes()
    for command, target, deps, error in [
        ("add", "Fourth", "T-4", "itself"), ("add", "Fourth", "T-9", "T-9"),
        ("set", "T-3", "T-1,T-9", "T-9"), ("set", "T-1", "T-1", "itself"),
        ("set", "T-1", "T-3", "cycle"), ("set", "T-2", "T-3", "cycle"),
    ]:
        result = subprocess.run([CLI, command, target, "--depends-on", deps, "--comment", "Unsaved", "--json"],
                                cwd=tmp_path, capture_output=True, text=True)
        assert result.returncode == 1 and error in result.stderr and not result.stdout
        assert (tmp_path / FILE).read_bytes() == original


def test_backlog_visible_in_all_and_json(tmp_path):
    ticket(tmp_path, "add", "Later", "--status", "backlog")
    ticket(tmp_path, "add", "Finished", "--status", "done")
    ticket(tmp_path, "add", "First")
    ticket(tmp_path, "set", "T-3", "--priority", "now")
    assert ticket(tmp_path, "list") == "T-3  NOW  todo    lead  First  time in doing 0m\n"
    assert "T-1  backlog  lead  Later  time in doing 0m" in ticket(tmp_path, "list", "--all").splitlines()
    assert ticket(tmp_path, "show", "T-1").startswith("T-1  backlog  lead  Later  time in doing 0m\n")
    later, done, first = [without_dependencies(t) for t in json.loads((tmp_path / FILE).read_text())["tickets"]]
    assert json.loads(ticket(tmp_path, "list", "--json")) == [first, later]
    assert json.loads(ticket(tmp_path, "list", "--all", "--json")) == [first, later, done]
    assert [t["status"] for t in json.loads(ticket(tmp_path, "board", "--done", "0"))["tickets"]] == [
        "backlog", "todo"]


def test_list_puts_now_first_in_file_order(tmp_path):
    ticket(tmp_path, "add", "First")
    ticket(tmp_path, "add", "Urgent", "--status", "doing", "--assignee", "dev")
    ticket(tmp_path, "add", "Third")
    ticket(tmp_path, "add", "Also urgent")
    ticket(tmp_path, "set", "T-4", "--priority", "now")
    ticket(tmp_path, "set", "T-2", "--priority", "now")
    assert ticket(tmp_path, "list").splitlines() == [
        "T-2  NOW  doing   dev   Urgent  time in doing 0m",
        "T-4  NOW  todo    lead  Also urgent  time in doing 0m",
        "T-1  todo    lead  First  time in doing 0m",
        "T-3  todo    lead  Third  time in doing 0m",
    ]
    ticket(tmp_path, "done", "T-2")
    first, urgent, third, other = [without_dependencies(t) for t in json.loads((tmp_path / FILE).read_text())["tickets"]]
    assert "notify_lead" not in other
    assert json.loads(ticket(tmp_path, "list", "--json")) == [other, first, third]
    assert json.loads(ticket(tmp_path, "list", "--json", "--all")) == [urgent, other, first, third]


@pytest.mark.parametrize("pending", ["new", "now", "close", "reopen"])
def test_priority_history_and_view_fields(tmp_path, pending):
    ticket(tmp_path, "add", "Request")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    old = "2020-01-01T00:00:00Z"
    data["tickets"][0].update(created_by="user", notify_lead=pending, notified_at=old, updated_at=old)
    path.write_text(json.dumps(data))
    ticket(tmp_path, "set", "T-1", "--priority", "none")
    assert json.loads(path.read_text()) == data
    ticket(tmp_path, "set", "T-1", "--priority", "now")
    forced = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    stamp = forced["updated_at"]
    assert stamp != old and re.fullmatch(STAMP, stamp)
    assert forced["priority"] == "now" and forced["notify_lead"] == pending
    assert forced["history"] == [{"at": stamp, "by": "lead", "field": "priority",
                                  "from": None, "to": "now"}]
    lines = ticket(tmp_path, "show", "T-1").splitlines()
    assert "created_by: user" in lines and "priority: now" in lines and f"notified_at: {old}" in lines
    ticket(tmp_path, "set", "T-1", "--priority", "now")
    assert forced.pop("spent_min") == 0
    assert forced.pop("waiting_on") == forced.pop("blocks") == []
    assert json.loads(path.read_text())["tickets"][0] == forced
    ticket(tmp_path, "set", "T-1", "--priority", "none")
    cleared = json.loads(path.read_text())["tickets"][0]
    assert cleared["priority"] is None and cleared["notify_lead"] == pending
    assert cleared["history"] == forced["history"] + [
        {"at": cleared["updated_at"], "by": "lead", "field": "priority", "from": "now", "to": None}]
    assert ticket(tmp_path, "list") == "T-1  todo    lead  Request  time in doing 0m\n"
    assert not any(line.startswith("priority:") for line in ticket(tmp_path, "show", "T-1").splitlines())


def saved_ticket(root, index=0):
    return json.loads((root / FILE).read_text())["tickets"][index]


def test_levels_other_than_now_only_sort(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Low", "--priority", "low")
    ticket(tmp_path, "add", "High", "--priority", "high")
    ticket(tmp_path, "add", "Plain", "--priority", "none")
    assert "priority" not in saved_ticket(tmp_path, 2) and saved_ticket(tmp_path)["history"] == []
    assert ticket(tmp_path, "list").splitlines() == [
        "T-1  todo    lead  Low  time in doing 0m · priority low",
        "T-2  todo    lead  High  time in doing 0m · priority high",
        "T-3  todo    lead  Plain  time in doing 0m"]
    out = view(tmp_path, queue, "set", "T-3", "--priority", "medium")
    assert out["changed"] and out["notify"] is None and not queue.exists()
    assert saved_ticket(tmp_path, 2)["history"][0]["to"] == "medium"
    ticket(tmp_path, "set", "T-3", "--priority", "now")
    assert ticket(tmp_path, "list").startswith("T-3  NOW  todo    lead  Plain  time in doing 0m\nT-1  todo")
    listed = lambda *args: [t["id"] for t in json.loads(ticket(tmp_path, "list", "--json", *args))]
    assert listed("--priority", "high") == ["T-2"] and listed("--priority", "now") == ["T-3"]
    assert listed("--priority", "none") == []


def test_force_now_and_back_to_the_level_before(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Job", "--priority", "high")
    assert view(tmp_path, queue, "set", "T-1", "--priority", "now")["notify"]["kind"] == "now"
    assert "priority: high → now" in ticket(tmp_path, "show", "T-1")
    ticket(tmp_path, "set", "T-1", "--priority", "high")
    assert [(h["from"], h["to"]) for h in saved_ticket(tmp_path)["history"]] == [("high", "now"), ("now", "high")]
    assert view(tmp_path, queue, "set", "T-1", "--priority", "now")["notify"] == {"kind": "now", "revision": 2}


@pytest.mark.parametrize("status, comment, kind", [("todo", None, "new"), ("doing", None, None), ("doing", "Later is fine", "comment")])
def test_lowering_now_before_the_lead_heard_of_it(tmp_path, status, comment, kind):
    """It is no longer urgent. A ticket still to do stays announced: "now" may have replaced its first notice."""
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Job", "--assignee", "lead", "--status", status)
    assert view(tmp_path, queue, "set", "T-1", "--priority", "now")["notify"]["kind"] == "now"
    view(tmp_path, queue, "set", "T-1", "--priority", "low", *(["--comment", comment] if comment else []))
    assert [e["kind"] for e in json.loads(queue.read_text())["events"]] == ([kind] if kind else [])
    assert saved_ticket(tmp_path)["notify_lead"] == kind


@pytest.mark.parametrize("args", [("--status", "backlog"), ("--status", "blocked", "--comment", "Why"),
                                  ("--status", "canceled", "--comment", "Why"), ("--status", "done")])
def test_leaving_the_queue_clears_only_now(tmp_path, args):
    ticket(tmp_path, "add", "Level", "--priority", "medium")
    ticket(tmp_path, "add", "Forced", "--priority", "now")
    ticket(tmp_path, "add", "Both", "--priority", "now")
    ticket(tmp_path, "set", "T-1", *args)
    assert saved_ticket(tmp_path)["priority"] == "medium"
    ticket(tmp_path, "set", "T-1", "--comment", "Still here")
    assert saved_ticket(tmp_path)["priority"] == "medium"
    ticket(tmp_path, "set", "T-2", *args)
    assert saved_ticket(tmp_path, 1)["priority"] == ("now" if "done" in args else None)
    ticket(tmp_path, "set", "T-3", *args, "--priority", "low")
    assert saved_ticket(tmp_path, 2)["priority"] == "low"
    ticket(tmp_path, "add", "Never", *args, "--priority", "now", exit_code=4)


def test_a_ticket_the_user_adds_with_now_is_forced(tmp_path):
    queue = tmp_path / "q.json"
    assert view(tmp_path, queue, "add", "Fire", "--priority", "now")["notify"] == {"kind": "now", "revision": 1}
    event = pending(tmp_path, queue)
    assert (event["kind"], event["title"]) == ("now", "Fire") and ack(tmp_path, queue, event)["acked"]
    assert view(tmp_path, queue, "add", "Later", "--priority", "high")["notify"]["kind"] == "new"


def test_labels_replace_the_list_and_keep_their_colors(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "One", "--label", "Bug:#d73a4a", "--label", "area:ui")
    bug, area = saved_ticket(tmp_path)["labels"]
    assert bug == {"name": "Bug", "color": "#D73A4A"} and re.fullmatch(r"#[0-9A-F]{6}", area["color"])
    ticket(tmp_path, "add", "Two", "--label", "bug", "--label", " AREA:UI ")
    assert saved_ticket(tmp_path, 1)["labels"] == [{"name": "bug", "color": "#D73A4A"}, {"name": "AREA:UI", "color": area["color"]}]
    other = tmp_path / "other"
    other.mkdir()
    ticket(other, "add", "Alone", "--label", "area:ui")
    assert saved_ticket(other)["labels"] == [area], "the same color in every project"
    ticket(tmp_path, "set", "T-1", "--label", "Bug:#000000")
    ticket(tmp_path, "set", "T-1", "--label", "Bug")  # its own color comes before another ticket's
    assert saved_ticket(tmp_path)["labels"] == [{"name": "Bug", "color": "#000000"}] and saved_ticket(tmp_path)["history"] == []
    before = (tmp_path / FILE).read_bytes()
    out = view(tmp_path, queue, "set", "T-1", "--label", "Bug")
    assert not out["changed"] and (tmp_path / FILE).read_bytes() == before
    out = view(tmp_path, queue, "set", "T-1", "--label", "Docs")
    assert out["changed"] and out["notify"] is None and not queue.exists()
    assert ticket(tmp_path, "list", "--label", "DOCS") == "T-1  todo    lead  One  time in doing 0m · labels Docs\n"
    assert [t["id"] for t in json.loads(ticket(tmp_path, "list", "--json", "--label", "Area:UI"))] == ["T-2"]
    ticket(tmp_path, "set", "T-1", "--label", "none")
    assert saved_ticket(tmp_path)["labels"] == [] and "labels" not in ticket(tmp_path, "show", "T-1")


@pytest.mark.parametrize("args, code", [
    (("",), 2), (("x" * 25,), 2), (("a\nb",), 2), (("a\x1b[1m",), 2), (("Bug:#12",), 2), ((":#D73A4A",), 2),
    (("Bug", "bug"), 1), (("none", "Bug"), 1), (tuple("abcdefghijk"), 1),
])
def test_invalid_labels_change_nothing(tmp_path, args, code):
    ticket(tmp_path, "add", "One")
    before = (tmp_path / FILE).read_bytes()
    flags = [part for name in args for part in ("--label", name)]
    ticket(tmp_path, "set", "T-1", *flags, exit_code=code)
    ticket(tmp_path, "add", "Two", *flags, exit_code=code)
    assert (tmp_path / FILE).read_bytes() == before


LINK = {"provider": "linear", "id": "a1b2", "key": "ENG-12", "url": "https://linear.app/acme-shop/issue/ENG-12"}


def test_external_links_a_ticket_to_one_copy(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "One")
    ticket(tmp_path, "add", "Two", "--status", "done")
    data = json.loads((tmp_path / FILE).read_text())
    data["tickets"][0]["updated_at"] = old = "2020-01-01T00:00:00Z"
    (tmp_path / FILE).write_text(json.dumps(data))
    out = view(tmp_path, queue, "set", "T-1", "--external", json.dumps(LINK))
    saved = saved_ticket(tmp_path)
    assert out["changed"] and out["notify"] is None and not queue.exists()
    assert saved["external"] == {**LINK, "synced_at": None} and saved["updated_at"] == old and saved["history"] == []
    ticket(tmp_path, "set", "T-2", "--external", json.dumps(LINK), exit_code=1)
    ticket(tmp_path, "set", "T-2", "--external", json.dumps({**LINK, "provider": "jira"}))
    synced = {**LINK, "synced_at": "2026-12-25T10:00:00Z"}
    ticket(tmp_path, "set", "T-1", "--external", json.dumps(synced))
    assert saved_ticket(tmp_path)["external"] == synced
    assert f"external: linear ENG-12 {LINK['url']}\n" in ticket(tmp_path, "show", "T-1")
    ticket(tmp_path, "set", "T-1", "--external", "none")
    assert saved_ticket(tmp_path)["external"] is None and "external" not in ticket(tmp_path, "show", "T-1")
    ticket(tmp_path, "set", "T-1", "--external", json.dumps(LINK))


@pytest.mark.parametrize("change", [
    {"url": "http://linear.app/x"}, {"url": "https://"}, {"url": "https://me@linear.app/x"}, {"url": "https://a b"},
    {"url": "https://[x/"}, {"provider": "Linear"}, {"id": ""}, {"id": 3}, {"key": "a\nb"}, {"synced_at": "today"}, {"role": "admin"},
])
def test_invalid_external_links_exit_2(tmp_path, change):
    ticket(tmp_path, "add", "One")
    before = (tmp_path / FILE).read_bytes()
    for value in (json.dumps({**LINK, **change}), "{", "[]", json.dumps({"provider": "linear"})):
        ticket(tmp_path, "set", "T-1", "--external", value, exit_code=2)
    assert (tmp_path / FILE).read_bytes() == before


def test_broken_labels_and_links_never_reach_the_board_or_the_terminal(tmp_path):
    ticket(tmp_path, "add", "One")
    data = json.loads((tmp_path / FILE).read_text())
    data["tickets"][0].update(priority=["now"], external={**LINK, "url": "javascript:alert(1)"}, labels=[
        {"name": "Bug", "color": "#D73A4A"}, {"name": "bug", "color": "#000000"}, {"name": "x\x1b[1m", "color": "#000000"},
        {"name": "red", "color": "red"}, {"name": 1, "color": "#000000"}, "Bug", None])
    (tmp_path / FILE).write_text(json.dumps(data))
    (item,) = json.loads(ticket(tmp_path, "board"))["tickets"]
    assert item["labels"] == [{"name": "Bug", "color": "#D73A4A"}] and item["external"] is None
    assert ticket(tmp_path, "list") == "T-1  todo    lead  One  time in doing 0m · labels Bug\n"
    assert "javascript" not in ticket(tmp_path, "show", "T-1")
    assert json.loads(ticket(tmp_path, "list", "--json"))[0]["labels"] == data["tickets"][0]["labels"]


def test_files_without_the_new_fields_are_not_rewritten_for_them(tmp_path):
    ticket(tmp_path, "add", "Old")
    path = tmp_path / FILE
    before = path.read_bytes()
    for args in (("list",), ("list", "--json"), ("show", "T-1"), ("board",),
                 ("set", "T-1", "--label", "none", "--external", "none", "--priority", "none")):
        ticket(tmp_path, *args)
        assert path.read_bytes() == before
    ticket(tmp_path, "set", "T-1", "--title", "New")
    assert not {"labels", "external", "priority"} & set(saved_ticket(tmp_path))


@pytest.mark.parametrize("pending", [None, "new", "now", "pause", "resume"])
def test_pause_resume_history_and_notifications(tmp_path, pending):
    ticket(tmp_path, "add", "Request", "--status", "doing", "--dev", "worker")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    if pending:
        data["tickets"][0]["notify_lead"] = pending
        path.write_text(json.dumps(data))
    ticket(tmp_path, "set", "T-1", "--paused", "no")
    assert json.loads(path.read_text()) == data
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    paused = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    stamp = paused["paused_at"]
    assert stamp == paused["updated_at"] and re.fullmatch(STAMP, stamp)
    assert paused["history"] == [{"at": stamp, "by": "lead", "field": "paused", "from": None, "to": stamp}]
    assert paused.get("notify_lead") == pending
    assert ticket(tmp_path, "list").startswith("T-1  PAUSED  doing")
    assert f"paused_at: {stamp}" in ticket(tmp_path, "show", "T-1").splitlines()
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    assert json.loads(ticket(tmp_path, "list", "--json")) == [paused]
    ticket(tmp_path, "set", "T-1", "--priority", "now")
    assert ticket(tmp_path, "list").startswith("T-1  NOW  PAUSED  doing")
    ticket(tmp_path, "set", "T-1", "--paused", "no")
    resumed = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert resumed["paused_at"] is None and resumed.get("notify_lead") == pending
    assert resumed["history"][-1] == {"at": resumed["updated_at"], "by": "lead", "field": "resumed",
                                      "from": stamp, "to": None}
    assert ticket(tmp_path, "list").startswith("T-1  NOW  doing")
    ticket(tmp_path, "set", "T-1", "--paused", "no")
    assert json.loads(ticket(tmp_path, "list", "--json")) == [resumed]


def test_set_preserves_user_history_and_unknown_keys(tmp_path):
    ticket(tmp_path, "add", "Original", "--detail", "old", "--assignee", "dev")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    data.update(next=8, extra={"key": [1, 2]})
    old = "2020-01-01T00:00:00Z"
    event = {"at": old, "by": "user", "field": "assignee", "from": "lead", "to": "dev", "extra": 1}
    data["tickets"][0].update(history=[event], updated_at=old, color="blue")
    path.write_text(json.dumps(data))
    with path.open() as previous:
        ticket(tmp_path, "set", "T-1", "--title", "New", "--detail", "", "--assignee", "user",
               "--status", "review", "--dev", "fix-1")
        assert json.load(previous) == data  # The old inode was left intact.
    updated = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    stamp = updated["updated_at"]
    assert stamp != old and re.fullmatch(STAMP, stamp)
    assert updated["title"] == "New" and updated["detail"] == ""
    assert updated["created_at"] == data["tickets"][0]["created_at"]
    assert updated["history"] == [
        event,
        {"at": stamp, "by": "lead", "field": "assignee", "from": "dev", "to": "user"},
        {"at": stamp, "by": "lead", "field": "status", "from": "todo", "to": "review"},
        {"at": stamp, "by": "lead", "field": "dev", "from": None, "to": "fix-1"},
    ]
    ticket(tmp_path, "set", "T-1", "--status", "review", "--dev", "none")
    assert ticket(tmp_path, "add", "Next") == "T-8\n"
    saved = json.loads(path.read_text())
    assert saved["extra"] == data["extra"] and saved["next"] == 9
    first = saved["tickets"][0]
    assert first["dev"] is None and first["color"] == "blue"
    assert first["assignee"] == "user" and first["status"] == "review"
    assert first["history"] == updated["history"] + [
        {"at": first["updated_at"], "by": "lead", "field": "dev", "from": "fix-1", "to": None}]
    assert not (tmp_path / ".director/learned.md").exists()


def test_text_changes_update_time_without_history(tmp_path):
    ticket(tmp_path, "add", "Original")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    old = "2020-01-01T00:00:00Z"
    data["tickets"][0]["updated_at"] = old
    path.write_text(json.dumps(data))
    ticket(tmp_path, "set", "T-1", "--assignee", "lead", "--dev", "none")
    assert json.loads(path.read_text()) == data
    ticket(tmp_path, "set", "T-1", "--detail", "New detail")
    updated = json.loads(path.read_text())["tickets"][0]
    assert updated["updated_at"] != old and updated["detail"] == "New detail"
    assert updated["history"] == []


@pytest.mark.parametrize("empty", [{}, {"history": None, "comments": None}])
def test_a_hand_edited_ticket_can_still_be_changed(tmp_path, empty):
    ticket(tmp_path, "add", "Edited")
    data = json.loads((tmp_path / FILE).read_text())
    for field in ("history", "comments"):
        data["tickets"][0].pop(field, None)
    data["tickets"][0].update(empty)
    (tmp_path / FILE).write_text(json.dumps(data))
    ticket(tmp_path, "show", "T-1")
    ticket(tmp_path, "set", "T-1", "--status", "doing")
    ticket(tmp_path, "comment", "T-1", "Started")
    saved = json.loads((tmp_path / FILE).read_text())["tickets"][0]
    assert [h["to"] for h in saved["history"]] == ["doing"] and [c["text"] for c in saved["comments"]] == ["Started"]


@pytest.mark.parametrize("field", ["title", "assignee", "status", "dev_round"])  # the last one is null
def test_the_user_can_repair_a_ticket_that_lost_a_field(tmp_path, field):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Job", "--assignee", "dev", "--dev", "one", "--status", "doing")
    data = json.loads((tmp_path / FILE).read_text())
    data["tickets"][0].update({"progress": 40, "dev_round": None})
    if field != "dev_round":
        del data["tickets"][0][field]
    (tmp_path / FILE).write_text(json.dumps(data))
    ticket(tmp_path, "ci", "T-1", "--revision", "a" * 40)
    ticket(tmp_path, "comment", "T-1", "Seen", "--by", "user", "--queue", str(queue))
    changed = view(tmp_path, queue, "set", "T-1", "--title", "Job", "--assignee", "lead", "--status", "todo", "--comment", "Fixed")
    assert changed["changed"] and saved_ticket(tmp_path)["title"] == "Job" and saved_ticket(tmp_path)["assignee"] == "lead"


def test_worktree_and_root_share_main_checkout(tmp_path):
    main = tmp_path / "main checkout"
    work = main / ".director/worktrees/dev"
    subprocess.run(["git", "init", "-q", main], check=True)
    subprocess.run(["git", "-C", main, "-c", "user.name=Test", "-c", "user.email=test@example.org",
                    "commit", "-qm", "base", "--allow-empty"], check=True)
    subprocess.run(["git", "-C", main, "worktree", "add", "-q", "--detach", work], check=True)
    sub = work / "sub"
    sub.mkdir()
    ticket(tmp_path, "--root", main, "add", "Shared")
    ticket(sub, "set", "T-1", "--assignee", "dev")
    assert ticket(main, "list") == "T-1  todo    dev   Shared  time in doing 0m\n"
    learned = '# What Director learned\n\n- 2026-12-17 · "Shared": lead → dev (set by the user)\n'
    (main / ".director/learned.md").write_text(learned)
    assert ticket(tmp_path, "learned", "--root", sub) == learned
    assert ticket(tmp_path, "add", "Two", "--root", work) == "T-2\n"
    assert len(json.loads((main / FILE).read_text())["tickets"]) == 2
    assert not any((d / FILE).exists() for d in (tmp_path, work, sub))


@pytest.mark.parametrize("args", [
    ("add",), ("add", "Bad", "--assignee", "admin"), ("set", "T-1", "--status", "open"),
    ("set", "T-1", "--dev", "two words"), ("list", "--title", "Bad"), ("show",),
    ("set", "T-1", "--priority", "urgent"), ("add", "Bad", "--priority", "1"),
    ("set", "T-1", "--paused", "true"), ("add", "Bad", "--paused", "yes"),
    ("add", "Bad", "--estimate", "0"), ("set", "T-1", "--estimate", "-1"),
    ("set", "T-1", "--estimate", "1.5"), ("progress", "half"), ("comment", "T-1", "Hi", "--by", "other"),
])
def test_usage_errors(tmp_path, args):
    ticket(tmp_path, *args, exit_code=2)
    assert not (tmp_path / FILE).exists()


def test_invalid_file_is_never_reset(tmp_path):
    path = tmp_path / FILE
    path.parent.mkdir()
    for text in ("{", "{}", '{"version": 1, "next": 0, "tickets": []}'):
        path.write_text(text)
        ticket(tmp_path, "add", "New", exit_code=1)
        assert path.read_text() == text


@pytest.mark.parametrize("field, everywhere", [
    ("dev", True), ("assignee", True), ("title", True), ("status", True),
    ("detail", False), ("history", False), ("created_at", False), ("updated_at", False)])
def test_list_and_show_survive_a_hand_edited_ticket(tmp_path, field, everywhere):
    """Board and set already accept these files. Text output must too, naming what to repair."""
    for title in ("Edited", "Intact"):
        ticket(tmp_path, "add", title)
    data = json.loads((tmp_path / FILE).read_text())

    def run(*args):
        result = subprocess.run([CLI, *args], cwd=tmp_path, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr
        return result

    del data["tickets"][0][field]
    for _ in range(2):
        (tmp_path / FILE).write_text(json.dumps(data))
        warning = f"director-ticket: T-1 in {tmp_path / FILE} has no {field}\n"
        listed, shown = run("list"), run("show", "T-1")
        assert "T-1  " in listed.stdout and "Intact" in listed.stdout and shown.stdout.startswith("T-1  ")
        assert listed.stderr == (warning if everywhere else "") and shown.stderr == warning
        assert run("show", "T-2").stderr == ""
        # JSON keeps the stored record as it is.
        for args in (("list",), ("show", "T-1")):
            result = run(*args, "--json")
            row = json.loads(result.stdout)
            assert not (row[0] if args == ("list",) else row).get(field) and not result.stderr
        assert json.loads((tmp_path / FILE).read_text()) == data
        if field == "dev":  # null is its normal empty value
            break
        data["tickets"][0][field] = None


def test_unreadable_files_are_named(tmp_path):
    ticket(tmp_path, "add", "One")
    queue = tmp_path / "ticket-queue.json"
    queue.write_text("")
    args = ["comment", "T-1", "Hi", "--by", "user", "--queue", queue]
    result = subprocess.run([CLI, *args], cwd=tmp_path, capture_output=True, text=True)
    assert result.returncode == 1 and str(queue) in result.stderr
    for text in ("", '{"version": 1, "next": 2, "tickets": [{"title": "No ID"}]}'):
        (tmp_path / FILE).write_text(text)
        for args in (["list"], ["show", "T-1"], ["board"]):
            result = subprocess.run([CLI, *args], cwd=tmp_path, capture_output=True, text=True)
            assert result.returncode == 1 and str(tmp_path / FILE) in result.stderr
    assert ticket(tmp_path, "decide", "list", "--json") == "[]\n"  # needs no ticket ID


def test_a_deleted_current_folder_is_explained(tmp_path):
    gone = tmp_path / "gone"
    gone.mkdir()
    ticket(tmp_path, "add", "One")
    script = 'cd "$1" && rmdir "$1" && shift && exec "$@"'
    result = subprocess.run(["bash", "-c", script, "x", gone, CLI, "list"], capture_output=True, text=True)
    assert result.returncode == 1 and "Traceback" not in result.stderr and "--root" in result.stderr
    gone.mkdir()
    result = subprocess.run(["bash", "-c", script, "x", gone, CLI, "list", "--root", tmp_path], capture_output=True, text=True)
    assert result.returncode == 0 and result.stdout.startswith("T-1")


def test_concurrent_adds(tmp_path, installed_runtime):
    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = list(pool.map(lambda i: ticket(tmp_path, "add", str(i)).strip(), range(8)))
    saved = json.loads((tmp_path / FILE).read_text())
    assert saved["next"] == 9
    assert [t["id"] for t in saved["tickets"]] == [f"T-{n}" for n in range(1, 9)]
    assert {t["id"]: t["title"] for t in saved["tickets"]} == {key: str(i) for i, key in enumerate(ids)}


# ---------------------------------------------------------------- integrity of the file and its folder


def test_lead_close_clears_pause_and_keeps_notification(tmp_path):
    ticket(tmp_path, "add", "Request", "--status", "doing")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    data["tickets"][0]["notify_lead"] = "pause"
    path.write_text(json.dumps(data))
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    ticket(tmp_path, "done", "T-1")
    closed = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert closed["paused_at"] is None and closed["notify_lead"] == "pause"
    assert [e["field"] for e in closed["history"]] == ["paused", "status", "resumed"]
    ticket(tmp_path, "set", "T-1", "--status", "todo")
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["paused_at"] is None
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    ticket(tmp_path, "set", "T-1", "--status", "done")
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["paused_at"] is None


@pytest.mark.parametrize("ids,next_id", [(["T-1"], 1), (["T-1", "T-1"], 5), (["T-2", "T-3"], 3), (["X-1"], 9)])
def test_inconsistent_ids_are_never_written(tmp_path, ids, next_id):
    path = tmp_path / FILE
    path.parent.mkdir()
    stamp = "2020-01-01T00:00:00Z"
    text = json.dumps({"version": 1, "next": next_id, "tickets": [
        {"id": i, "title": i, "detail": "", "assignee": "lead", "status": "todo", "dev": None,
         "created_at": stamp, "updated_at": stamp, "history": []} for i in ids]})
    path.write_text(text)
    ticket(tmp_path, "add", "New", exit_code=1)
    ticket(tmp_path, "set", ids[0], "--status", "doing", exit_code=1)
    ticket(tmp_path, "add", "New", "--by", "user", "--json", exit_code=1)
    assert path.read_text() == text
    assert ticket(tmp_path, "list").count("\n") == len(ids)  # reading still works


def test_linked_metadata_is_refused(tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "learned.md").write_text("secret")
    project = tmp_path / "project"
    project.mkdir()
    (project / ".director").symlink_to(outside)
    for args in (("add", "X"), ("list",), ("learned",), ("set", "T-1", "--status", "done"),
                 ("board",), ("next", "--queue", str(tmp_path / "q.json"))):
        ticket(project, *args, exit_code=1)
    assert sorted(p.name for p in outside.iterdir()) == ["learned.md"]

    (project / ".director").unlink()
    (project / ".director").mkdir()
    ticket(project, "add", "Real")
    (outside / "tickets.json").write_text((project / FILE).read_text())
    (project / FILE).unlink()
    (project / FILE).symlink_to(outside / "tickets.json")
    before = (outside / "tickets.json").read_text()
    ticket(project, "set", "T-1", "--status", "done", exit_code=1)
    ticket(project, "list", exit_code=1)
    assert (outside / "tickets.json").read_text() == before
    (project / ".director/learned.md").symlink_to(outside / "learned.md")
    ticket(project, "learned", exit_code=1)


def git(*args):
    subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", *args],
                   check=True, capture_output=True)


def test_spent_sums_doing_before_rounding_and_is_never_saved(tmp_path):
    out = json.loads(ticket(tmp_path, "add", "Job", "--assignee", "dev", "--status", "doing",
                            "--estimate", "20", "--json"))
    assert out["spent_min"] == 0
    ticket(tmp_path, "set", "T-1", "--status", "blocked", "--comment", "Waiting")
    ticket(tmp_path, "set", "T-1", "--status", "doing")
    ticket(tmp_path, "set", "T-1", "--dev", "worker")
    ticket(tmp_path, "set", "T-1", "--status", "review")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    job = data["tickets"][0]
    job["created_at"] = "2020-01-01T10:00:00Z"
    for entry, time in zip(job["history"], ("10:00:40", "11:00:00", "11:10:00", "11:13:25")):
        entry["at"] = f"2020-01-01T{time}Z"
    path.write_text(json.dumps(data))
    out = json.loads(ticket(tmp_path, "set", "T-1", "--detail", "Ready", "--json"))
    assert out["spent_min"] == 14
    progress = json.loads(ticket(tmp_path, "progress", "40", "--ticket", "T-1", "--json"))
    assert progress[0]["spent_min"] == 14
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["spent_min"] == 14
    assert json.loads(ticket(tmp_path, "list", "--json"))[0]["spent_min"] == 14
    board = json.loads(ticket(tmp_path, "board"))["tickets"][0]
    assert board["spent_min"] == 14 and board["progress"] == 80 and "history" not in board
    for cmd in (("list",), ("show", "T-1")):
        assert "est 20m · time in doing 14m · progress 80%" in ticket(tmp_path, *cmd)
    ticket(tmp_path, "set", "T-1", "--estimate", "none")
    saved = json.loads(path.read_text())["tickets"][0]
    assert "spent_min" not in saved and saved["estimate_min"] is None
    assert saved["history"][-1] == {"at": saved["updated_at"], "by": "lead", "field": "estimate_min",
                                    "from": 20, "to": None}


def test_stats_empty_is_read_only(tmp_path):
    assert json.loads(ticket(tmp_path, "stats", "--json")) == {
        "tickets": [],
        "sizes": {size: {"count": 0, "min": minutes, "low": low, "high": high, "announced": 0, "in_range": 0}
                  for size, minutes, low, high in (("small", 10, 3, 20), ("medium", 25, 8, 50), ("large", 45, 15, 90))},
        "summary": {"count": 0, "median_ratio": None, "multiplier": 1,
                                   "flow": {"count": 0, "median_lead_min": None, "p90_lead_min": None,
                                            "median_queue_min": None, "median_review_min": None,
                                            "review_share": None, "rework_count": 0, "rework_rate": None}}}
    assert ticket(tmp_path, "stats").splitlines() == [
        "Count 0 · median ratio n/a · suggested multiplier 1.00",
        "Flow · no done tickets"]
    assert not (tmp_path / ".director").exists()


def test_time_in_doing_excludes_pauses_across_status_changes_and_stats(tmp_path):
    ticket(tmp_path, "add", "Work", "--status", "doing", "--estimate", "2")
    for option, value in [("--paused", "yes"), ("--status", "review"), ("--status", "doing"),
                          ("--paused", "no"), ("--paused", "yes")]:
        ticket(tmp_path, "set", "T-1", option, value)
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    job = data["tickets"][0]
    job["created_at"] = "2020-01-01T10:00:00Z"
    for entry, time in zip(job["history"], ("00:40", "01:00", "03:00", "05:00", "05:30")):
        entry["at"] = f"2020-01-01T10:{time}Z"
        if entry["field"] == "paused":
            job["paused_at"] = entry["to"] = entry["at"]
        elif entry["field"] == "resumed":
            entry["from"] = job["paused_at"]
    path.write_text(json.dumps(data))
    assert json.loads(ticket(tmp_path, "board"))["tickets"][0]["spent_min"] == 1
    assert "time in doing 1m" in ticket(tmp_path, "show", "T-1")
    ticket(tmp_path, "done", "T-1")
    data = json.loads(path.read_text())
    for entry in data["tickets"][0]["history"][-2:]:
        entry["at"] = "2020-01-01T10:15:00Z"
    path.write_text(json.dumps(data))
    stats = json.loads(ticket(tmp_path, "stats", "--json"))
    assert stats["tickets"][0]["spent_min"] == 1
    assert stats["summary"]["multiplier"] == 0.5
    assert stats["tickets"][0]["lead_min"] == 15 and stats["tickets"][0]["review_min"] == 2


def test_board_reports_the_next_running_minute(tmp_path):
    ticket(tmp_path, "add", "Work", "--status", "doing")
    item = saved_ticket(tmp_path)
    start = datetime.fromisoformat(item["created_at"].replace("Z", "+00:00")).timestamp()
    assert json.loads(ticket(tmp_path, "board"))["next_minute"] == (start + 60) * 1000
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    assert "next_minute" not in json.loads(ticket(tmp_path, "board"))


def test_time_in_doing_stops_at_paused_at_without_history(tmp_path):
    ticket(tmp_path, "add", "Work", "--status", "doing")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    data["tickets"][0].update(created_at="2020-01-01T10:00:00Z", paused_at="2020-01-01T10:12:30Z")
    path.write_text(json.dumps(data))
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["spent_min"] == 12


def test_stats_ignores_missing_and_subminute_doing_intervals_for_ratios(tmp_path):
    ticket(tmp_path, "add", "Lead", "--estimate", "10")
    ticket(tmp_path, "done", "T-1")
    ticket(tmp_path, "add", "Quick", "--estimate", "5", "--status", "doing")
    ticket(tmp_path, "done", "T-2")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    for job in data["tickets"]:
        job["created_at"] = "2020-01-01T10:00:00Z"
        job["history"][-1]["at"] = "2020-01-01T10:00:59Z"
    path.write_text(json.dumps(data))
    result = json.loads(ticket(tmp_path, "stats", "--json"))
    assert [row["ratio"] for row in result["tickets"]] == [None, None]
    assert [row["queue_min"] for row in result["tickets"]] == [None, 0]
    flow = result["summary"].pop("flow")
    assert result["summary"] == {"count": 0, "median_ratio": None, "multiplier": 1}
    assert flow["count"] == 2 and flow["median_lead_min"] == 0 and flow["review_share"] is None


def test_stats_uses_only_completed_estimates_for_ratios(tmp_path):
    ticket(tmp_path, "add", "First", "--estimate", "10", "--status", "doing")
    ticket(tmp_path, "add", "Second", "--estimate", "none", "--status", "doing")
    ticket(tmp_path, "set", "T-2", "--estimate", "4")
    ticket(tmp_path, "add", "Open", "--estimate", "1")
    ticket(tmp_path, "add", "Dropped", "--estimate", "1", "--status", "canceled", "--comment", "Duplicate")
    ticket(tmp_path, "add", "No estimate", "--status", "done")
    ticket(tmp_path, "add", "No time", "--status", "done", "--estimate", "1")
    ticket(tmp_path, "done", "T-1")
    ticket(tmp_path, "done", "T-2")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    for job, end in zip(data["tickets"], ("05", "08")):
        job["created_at"] = "2020-01-01T10:00:00Z"
        job["history"][-1]["at"] = f"2020-01-01T10:{end}:00Z"
    path.write_text(json.dumps(data))
    result = json.loads(ticket(tmp_path, "stats", "--json"))
    assert [row["id"] for row in result["tickets"]] == ["T-1", "T-2", "T-5", "T-6"]
    assert [row["ratio"] for row in result["tickets"]] == [0.5, 2, None, None]
    assert result["summary"].pop("flow") == {
        "count": 4, "median_lead_min": 2, "p90_lead_min": None, "median_queue_min": 0,
        "median_review_min": 0, "review_share": 0, "rework_count": 0, "rework_rate": 0}
    assert result["summary"] == {"count": 2, "median_ratio": 1.25, "multiplier": 1.25}
    text = ticket(tmp_path, "stats")
    assert "T-1  First  est 10m · time in doing 5m · ratio 0.50 · lead 5m" in text
    assert "Count 2 · median ratio 1.25 · suggested multiplier 1.25" in text
    assert "p90" not in text


def set_status_history(job, changes):
    job["created_at"] = "2020-01-01T10:00:00Z"
    for time, status in changes:
        job["updated_at"] = f"2020-01-01T10:{time}Z"
        job["history"].append({"field": "status", "from": job["status"], "to": status,
                               "by": "lead", "at": job["updated_at"]})
        job["status"] = status


def test_stats_sums_reviews_before_rounding_without_an_estimate(tmp_path):
    ticket(tmp_path, "add", "Rounds")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    job = data["tickets"][0]
    set_status_history(job, [("03:55", "doing"), ("12:00", "review"), ("17:40", "doing"),
                             ("27:40", "review"), ("34:17", "done")])
    job["history"].insert(2, {"field": "dev", "from": "a", "to": "b", "at": "2020-01-01T10:16:00Z"})
    path.write_text(json.dumps(data))
    result = json.loads(ticket(tmp_path, "stats", "--json"))
    assert result["tickets"] == [{"id": "T-1", "title": "Rounds", "estimate_min": None, "spent_min": 18,
                                  "ratio": None, "lead_min": 34, "queue_min": 3, "review_min": 12, "rework": 1}]
    assert result["summary"]["count"] == 0
    assert result["summary"]["flow"] == {
        "count": 1, "median_lead_min": 34, "p90_lead_min": None, "median_queue_min": 3,
        "median_review_min": 12, "review_share": 12 / 34, "rework_count": 1, "rework_rate": 1}
    assert ticket(tmp_path, "stats").splitlines() == [
        "T-1  Rounds  est n/a · time in doing 18m · ratio n/a · lead 34m · queue 3m · review wait 12m · rework 1",
        "Count 0 · median ratio n/a · suggested multiplier 1.00",
        "Flow · median lead 34m · queue 3m · review wait 12m · 35% of lead time · rework 1/1 (100%)"]
    assert json.loads(path.read_text()) == data


def test_stats_last_done_counts_reworked_tickets_once_and_shows_p90(tmp_path):
    ticket(tmp_path, "add", "Reopened", "--status", "backlog")
    for i in range(4):
        ticket(tmp_path, "add", f"Other {i}", "--status", "done")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    set_status_history(data["tickets"][0], [
        ("02:00", "todo"), ("06:00", "doing"), ("08:00", "review"), ("10:00", "todo"),
        ("14:00", "doing"), ("16:00", "review"), ("20:00", "doing"), ("23:00", "done"),
        ("26:00", "doing"), ("30:00", "done")])
    path.write_text(json.dumps(data))
    result = json.loads(ticket(tmp_path, "stats", "--json"))
    first = result["tickets"][0]
    assert first["lead_min"] == 30 and first["queue_min"] == 4
    assert first["review_min"] == 6 and first["rework"] == 2
    assert result["summary"]["flow"] == {
        "count": 5, "median_lead_min": 0, "p90_lead_min": 30, "median_queue_min": 4,
        "median_review_min": 0, "review_share": None, "rework_count": 1, "rework_rate": 0.2}
    text = ticket(tmp_path, "stats")
    assert "p90 30m" in text and "rework 1/5 (20%)" in text


@pytest.mark.parametrize("slug", ["fix", "dr-fix"])
def test_progress_from_worktree_updates_only_matching_doing_tickets(tmp_path, slug, installed_runtime):
    main, work = tmp_path / "main", tmp_path / "dev"
    git("init", "-q", main)
    git("-C", main, "commit", "-qm", "base", "--allow-empty")
    git("-C", main, "worktree", "add", "-qb", f"director/{slug}", work)
    if slug == "dr-fix":
        git("-C", main, "worktree", "lock", work)  # No move or branch rename is needed.
    ticket(main, "progress", "50", exit_code=1)
    ticket(work, "progress", "50", exit_code=1)
    assert not (main / FILE).exists()
    for status, dev in (("doing", slug), ("doing", "fix-other"), ("review", slug), ("doing", slug)):
        ticket(main, "add", "Job", "--dev", dev, "--status", status, "--by", "user")
    path = main / FILE
    data = json.loads(path.read_text())
    start = datetime.now(timezone.utc) - timedelta(minutes=7, seconds=5)
    data["tickets"][0].update(created_at=start.strftime("%Y-%m-%dT%H:%M:%SZ"), updated_at="2000-01-01T00:00:00Z")
    path.write_text(json.dumps(data))
    sub = work / "sub"
    sub.mkdir()
    # A committed binding needs no migration preflight during an ordinary Git operation.
    (main / ".git/index.lock").touch()
    out = json.loads(ticket(sub, "progress", "105", "--json"))
    (main / ".git/index.lock").unlink()
    assert [t["id"] for t in out] == ["T-1", "T-4"] and out[0]["spent_min"] == 7
    stamp = out[0]["progress_at"]
    assert re.fullmatch(STAMP, stamp)
    for i in (0, 3):
        data["tickets"][i].update(progress=100, progress_at=stamp, progress_by="dev", progress_dev=slug,
                                  progress_round=1)
    assert json.loads(path.read_text()) == data  # no reordering, history, notifications or persisted spent_min
    ticket(work, "progress", "98", "--ticket", "T-2", exit_code=4)
    assert json.loads(path.read_text()) == data
    row = json.loads(ticket(work, "progress", "99", "--ticket", "T-1", "--json"))[0]
    assert row["progress_by"] == "dev" and row["progress_dev"] == slug
    ticket(tmp_path, "progress", "-5", "--ticket", "T-1", "--root", main)
    assert json.loads(path.read_text())["tickets"][0]["progress"] == 0
    ticket(main, "progress", "10", "--ticket", "T-9", exit_code=3)
    for i in (1, 4):
        ticket(main, "done", f"T-{i}")
    before = path.read_text()
    ticket(tmp_path, "progress", "50", "--root", work, exit_code=1)
    assert path.read_text() == before and not (work / FILE).exists()


@pytest.mark.parametrize("handoff", [("--dev", "next"), ("--dev", "none"), ("--assignee", "lead"),
                                     ("--status", "doing"), ("--status", "todo")])
def test_progress_belongs_to_one_dev_and_round(tmp_path, handoff):
    ticket(tmp_path, "add", "Job", "--assignee", "dev", "--dev", "fix", "--status", "doing")
    ticket(tmp_path, "progress", "100", "--ticket", "T-1")
    ticket(tmp_path, "set", "T-1", "--paused", "yes")
    ticket(tmp_path, "set", "T-1", "--paused", "no", "--dev", "fix")
    row = json.loads(ticket(tmp_path, "board"))["tickets"][0]
    assert row["progress"] == 80 and row["progress_dev"] == "fix" and row["progress_by"] == "lead"
    ticket(tmp_path, "set", "T-1", "--status", "review")
    ticket(tmp_path, "set", "T-1", *handoff)
    stored = json.loads((tmp_path / FILE).read_text())["tickets"][0]
    assert not any(key.startswith("progress") for key in stored)
    assert "progress" not in ticket(tmp_path, "show", "T-1")
    new = json.loads(ticket(tmp_path, "progress", "0", "--ticket", "T-1", "--json"))[0]
    assert new["progress_round"] == new["dev_round"] == 2
    assert new["progress_dev"] == new["dev"]


def test_board_hides_legacy_and_mismatched_progress_from_dev_cards(tmp_path):
    ticket(tmp_path, "add", "Job", "--assignee", "dev", "--dev", "fix", "--status", "doing")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    for fields in [{}, dict(progress_by="dev", progress_dev="old", progress_round=1),
                   dict(progress_by="dev", progress_dev="fix", progress_round=1, dev_round=2)]:
        data["tickets"][0].update(progress=100, **fields)
        path.write_text(json.dumps(data))
        assert "progress" not in json.loads(ticket(tmp_path, "board"))["tickets"][0]


def test_lead_writes_label_main_checkout_without_requiring_hc(tmp_path, monkeypatch, isolate_terminal):
    repo, work = tmp_path / "main checkout", tmp_path / "linked"
    git("init", "-q", repo)
    git("-C", repo, "commit", "-qm", "base", "--allow-empty")
    git("-C", repo, "worktree", "add", "-q", "--detach", work)
    log = isolate_terminal
    ticket(repo, "add", "No terminal")
    monkeypatch.setenv("HC_TERMINAL_ID", "t7")
    monkeypatch.setenv("HC_INFO", '{"labels":{"director.marker":"director-lead-1"}}')
    ticket(work, "list")
    ticket(work, "board")
    ticket(work, "add", "View", "--by", "user")
    ticket(work, "done", "T-99", exit_code=3)
    ticket(tmp_path, "add", "Outside Git")
    assert not log.exists()
    assert ticket(tmp_path, "add", "Lead", "--root", work) == "T-3\n"
    ticket(work, "set", "T-3", "--status", "doing")
    assert json.loads(ticket(repo, "done", "T-3", "--json"))["changed"]
    lookup = ["get", "t7", "--json"]
    assert log.read_text().splitlines() == (lookup + ["label", "t7", f"director.project={repo.resolve()}"]) * 3

    log.unlink()
    monkeypatch.setenv("HC_INFO", '{"labels":{"director.role":"dev","director.marker":"director-lead-1"}}')
    assert ticket(tmp_path, "add", "Scratch", "--root", work) == "T-4\n"
    ticket(work, "progress", "50", "--ticket", "T-4")
    monkeypatch.setenv("HC_INFO", '{"labels":{"director.marker":"director-lead-1"},"program":{"shell":true}}')
    ticket(work, "set", "T-4", "--title", "From a shell")
    monkeypatch.setenv("HC_INFO", '{"labels":{}}')
    ticket(work, "set", "T-4", "--status", "doing")
    monkeypatch.setenv("HC_INFO", "invalid json")
    ticket(work, "done", "T-4")
    assert log.read_text().splitlines() == lookup * 4


def test_separate_git_dir_and_submodule_use_their_own_checkout(tmp_path):
    main = tmp_path / "main"
    git("init", "-q", main)
    git("-C", main, "commit", "-qm", "base", "--allow-empty")
    source = tmp_path / "lib-source"
    git("init", "-q", source)
    git("-C", source, "commit", "-qm", "lib", "--allow-empty")
    git("-C", main, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "lib")
    lib = main / "lib"
    other = main / "other"
    git("init", "-q", "--separate-git-dir", main / ".git/modules/other", other)
    ticket(lib, "add", "Lib")
    ticket(other, "add", "Other")
    assert ticket(lib, "list") == "T-1  todo    lead  Lib  time in doing 0m\n"
    assert ticket(other, "list") == "T-1  todo    lead  Other  time in doing 0m\n"
    assert (lib / FILE).exists() and (other / FILE).exists()
    assert not (main / ".git/modules/.director").exists() and not (main / FILE).exists()
    work = tmp_path / "lib-work"
    git("-C", lib, "worktree", "add", "-q", "--detach", work)
    assert ticket(work, "list") == "T-1  todo    lead  Lib  time in doing 0m\n"


def test_project_folder_from_every_git_layout_with_one_process(tmp_path, monkeypatch):
    main, bare, plain = tmp_path / "main checkout", tmp_path / "store/bare.git", tmp_path / "plain"
    git("init", "-q", main)
    git("-C", main, "commit", "-qm", "base", "--allow-empty")
    git("init", "-q", "--bare", bare)
    git("init", "-q", "--separate-git-dir", tmp_path / "elsewhere", tmp_path / "separate")
    (main / "sub").mkdir()
    plain.mkdir()
    cli = runpy.run_path(str(CLI))
    calls, run = [], subprocess.run
    monkeypatch.setattr(subprocess, "run", lambda args, **kw: calls.append(args) or run(args, **kw))
    for folder, expected, processes in (
            (main, main, 1), (main / "sub", main, 1), (main / ".git", main, 1), (tmp_path / "separate", tmp_path / "separate", 1),
            (bare, bare.parent, 1), (plain, plain, 1)):
        calls.clear()
        assert cli["main_checkout"](folder) == expected.resolve()
        assert len(calls) == processes


# ---------------------------------------------------------------- the user's notifications and the private queue


def view(cwd, queue, *args, exit_code=0):
    out = ticket(cwd, *args, "--by", "user", "--queue", str(queue), "--json", exit_code=exit_code)
    return json.loads(out) if out else None


def pending(cwd, queue):
    return json.loads(ticket(cwd, "next", "--queue", str(queue)))


def ack(cwd, queue, event):
    return json.loads(ticket(cwd, "ack", event["id"], "--kind", event["kind"],
                             "--revision", str(event["revision"]), "--queue", str(queue)))


def test_comments_are_trimmed_and_only_the_current_user_action_is_quoted(tmp_path):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Job", "--comment", "  Start here  ")
    assert pending(tmp_path, queue)["comment"] == "Start here"
    view(tmp_path, queue, "set", "T-1", "--comment", "  Why?  ")
    question = pending(tmp_path, queue)
    assert question["kind"] == "new" and question["comment"] == "Why?"
    ticket(tmp_path, "comment", "T-1", "Because", "it matters")
    out = json.loads(ticket(tmp_path, "comment", "T-1", "  All good  ", "--by", "dev", "--json"))
    assert out["changed"] and not out["notify"] and out["spent_min"] == 0
    assert pending(tmp_path, queue) == question
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["history"] == [] and saved["comments"][-1]["at"] == saved["updated_at"]
    assert [(c["by"], c["text"]) for c in saved["comments"]] == [
        ("user", "Start here"), ("user", "Why?"), ("lead", "Because it matters"), ("dev", "All good")]
    assert all(re.fullmatch(STAMP, c["at"]) for c in saved["comments"])
    text = ticket(tmp_path, "show", "T-1")
    assert text.index("Start here") < text.index("Why?") < text.index("Because it matters") < text.index("All good")
    assert "Why?" not in ticket(tmp_path, "list")
    view(tmp_path, queue, "set", "T-1", "--priority", "now")
    assert "comment" not in pending(tmp_path, queue)
    view(tmp_path, queue, "comment", "T-1", "  " + "é" * 4000)
    assert pending(tmp_path, queue)["comment"] == "é" * 4000
    before = (tmp_path / FILE).read_text()
    view(tmp_path, queue, "comment", "T-1", "a" * 4001, exit_code=1)
    ticket(tmp_path, "set", "T-1", "--comment", "  ", exit_code=1)
    assert (tmp_path / FILE).read_text() == before


@pytest.mark.parametrize("status,kind", [("blocked", "blocked"), ("canceled", "cancel")])
def test_block_and_cancel_require_a_reason_and_clear_priority_and_pause(tmp_path, status, kind):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Bad", "--status", status, exit_code=1)
    ticket(tmp_path, "add", "Job", "--status", "doing", "--dev", "worker", "--comment", "Old")
    ticket(tmp_path, "set", "T-1", "--priority", "now", "--paused", "yes")
    before = (tmp_path / FILE).read_text()
    view(tmp_path, queue, "set", "T-1", "--status", status, exit_code=1)
    view(tmp_path, queue, "set", "T-1", "--status", status, "--comment", "  ", exit_code=1)
    assert (tmp_path / FILE).read_text() == before and not queue.exists()
    out = view(tmp_path, queue, "set", "T-1", "--status", status, "--comment", "  Reason  ")
    assert out["notify"] == {"kind": kind, "revision": 1}
    event = pending(tmp_path, queue)
    assert event["kind"] == kind and event["comment"] == "Reason"
    assert json.loads(queue.read_text())["events"][0]["comment"] == "Reason"
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["dev"] == "worker" and saved["priority"] is None and saved["paused_at"] is None
    assert [e["field"] for e in saved["history"][-3:]] == ["status", "priority", "resumed"]
    assert saved["comments"][-1] == {"at": saved["history"][-3]["at"], "by": "user", "text": "Reason"}
    ticket(tmp_path, "set", "T-1", "--priority", "now", exit_code=4)
    view(tmp_path, queue, "set", "T-1", "--paused", "yes", exit_code=4)
    assert ack(tmp_path, queue, event)["acked"]
    if status == "canceled":
        assert ticket(tmp_path, "list") == "" and ticket(tmp_path, "list", "--json") == "[]\n"
        assert "canceled" in ticket(tmp_path, "list", "--all")
        assert json.loads(ticket(tmp_path, "board", "--done", "0"))["omitted_done"] == 1
        view(tmp_path, queue, "set", "T-1", "--priority", "now", exit_code=4)
        assert view(tmp_path, queue, "comment", "T-1", "Question")["notify"]["kind"] == "comment"
        assert view(tmp_path, queue, "set", "T-1", "--status", "todo")["notify"]["kind"] == "reopen"
    else:
        assert "blocked" in ticket(tmp_path, "list")
        assert view(tmp_path, queue, "set", "T-1", "--priority", "now")["notify"]["kind"] == "now"
        active = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
        assert active["status"] == "todo" and active["priority"] == "now"


@pytest.mark.parametrize("target", ["todo", "doing"])
def test_unblocking_resumes_and_backlog_comments_stay_silent(tmp_path, target):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Later", "--status", "backlog", "--comment", "Wait")
    assert not view(tmp_path, queue, "comment", "T-1", "Still waiting")["notify"]
    assert pending(tmp_path, queue) is None
    view(tmp_path, queue, "set", "T-1", "--status", "blocked", "--comment", "Need access")
    blocked = pending(tmp_path, queue)
    view(tmp_path, queue, "set", "T-1", "--status", target, "--comment", "Granted")
    assert not ack(tmp_path, queue, blocked)["acked"]
    event = pending(tmp_path, queue)
    assert event["kind"] == "resume" and event["comment"] == "Granted"
    ticket(tmp_path, "set", "T-1", "--status", "blocked", "--comment", "Still missing")
    assert pending(tmp_path, queue) is None


@pytest.mark.parametrize("status", ["blocked", "canceled"])
def test_lead_reactivation_suppresses_stale_user_event(tmp_path, status):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Job", "--status", status, "--comment", "Reason")
    assert pending(tmp_path, queue)["comment"] == "Reason"
    ticket(tmp_path, "set", "T-1", "--status", "todo")
    assert pending(tmp_path, queue) is None


def test_queue_priority_including_comments_and_status_reasons(tmp_path):
    queue = tmp_path / "q.json"
    actions = [
        ("new", "todo", ()), ("comment", "done", ()), ("reopen", "done", ("--status", "todo")),
        ("resume", "blocked", ("--status", "doing")), ("close", "doing", ("--status", "done")),
        ("blocked", "todo", ("--status", "blocked")), ("pause", "todo", ("--paused", "yes")),
        ("cancel", "doing", ("--status", "canceled")), ("now", "todo", ("--priority", "now")),
    ]
    for i, (kind, initial, args) in enumerate(actions, 1):
        if kind == "new":
            view(tmp_path, queue, "add", "Job", "--comment", kind)
        else:
            ticket(tmp_path, "add", "Job", "--status", initial, "--comment", "Initial")
            view(tmp_path, queue, "set", f"T-{i}", *args, "--comment", kind)
    for kind, _, _ in reversed(actions):
        event = pending(tmp_path, queue)
        assert event["kind"] == event["comment"] == kind
        view(tmp_path, queue, "comment", event["id"], "One detail")
        assert not ack(tmp_path, queue, event)["acked"]
        event = pending(tmp_path, queue)
        assert event["kind"] == kind and event["comment"] == "One detail"
        assert ack(tmp_path, queue, event)["acked"]
    assert pending(tmp_path, queue) is None


def test_backlog_add_is_silent_until_promoted(tmp_path):
    queue = tmp_path / "q.json"
    added = view(tmp_path, queue, "add", "Later", "--status", "backlog", "--assignee", "dev")
    assert added["notify"] is None and not added["queued"]
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["created_by"] == "user" and saved["history"] == [] and not saved.get("notify_lead")
    assert pending(tmp_path, queue) is None
    assert view(tmp_path, queue, "set", "T-1", "--title", "Ready")["notify"] is None
    promoted = view(tmp_path, queue, "set", "T-1", "--status", "todo")
    assert promoted["notify"] == {"kind": "new", "revision": 1} and promoted["queued"]
    event = pending(tmp_path, queue)
    assert event == {"id": "T-1", "kind": "new", "revision": 1, "title": "Ready", "assignee": "dev",
                     "outcome": None}
    assert ack(tmp_path, queue, event) == {"acked": True}
    assert not view(tmp_path, queue, "set", "T-1", "--status", "todo")["changed"]
    assert pending(tmp_path, queue) is None


def test_parking_after_pickup_and_promotion_replaces_pause(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Job", "--status", "doing", "--dev", "worker")
    view(tmp_path, queue, "set", "T-1", "--priority", "now")
    assert ack(tmp_path, queue, pending(tmp_path, queue))["acked"]
    parked = view(tmp_path, queue, "set", "T-1", "--status", "backlog")
    assert parked["notify"] == {"kind": "pause", "revision": 2} and parked["queued"]
    stop = pending(tmp_path, queue)
    assert stop["kind"] == "pause" and stop["outcome"] is None
    assert not view(tmp_path, queue, "set", "T-1", "--status", "backlog")["changed"]
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["priority"] is None and not saved.get("paused_at") and saved["dev"] == "worker"
    assert saved["history"][-2:] == [
        {"at": saved["updated_at"], "by": "user", "field": "status", "from": "doing", "to": "backlog"},
        {"at": saved["updated_at"], "by": "user", "field": "priority", "from": "now", "to": None}]
    view(tmp_path, queue, "set", "T-1", "--status", "todo")
    assert ack(tmp_path, queue, stop) == {"acked": False}
    assert pending(tmp_path, queue)["kind"] == "new"


def test_lead_parking_suppresses_queued_work_and_clears_pause(tmp_path):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Job")
    ticket(tmp_path, "set", "T-1", "--priority", "now", "--paused", "yes")
    out = json.loads(ticket(tmp_path, "set", "T-1", "--status", "backlog", "--json"))
    assert out["notify"] is None and pending(tmp_path, queue) is None
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["priority"] is None and saved["paused_at"] is None
    assert [e["field"] for e in saved["history"][-3:]] == ["status", "priority", "resumed"]
    assert ticket(tmp_path, "list") == ""


@pytest.mark.parametrize("change, code, said", [
    (dict(title=5), 0, "T-1 in {} has no title"), (dict(status="deferred"), 1, "invalid defer_until for D-1"),
    (dict(status="deferred", defer_until="soon"), 1, "invalid defer_until for D-1")])
def test_a_file_changed_by_hand_says_what_is_wrong(tmp_path, change, code, said):
    ticket(tmp_path, "add", "Export")
    ask(tmp_path, "--wait")
    raw = json.loads((tmp_path / FILE).read_text())
    item = raw["tickets"][0]
    (item if "title" in change else item["decisions"][0]).update(change)
    (tmp_path / FILE).write_text(json.dumps(raw))
    for args in (["list"], ["show", "T-1"]):
        result = subprocess.run(["python3", *RUN, *args], cwd=tmp_path, capture_output=True, text=True)
        assert result.returncode == code and said.format(tmp_path / FILE) in result.stderr and "Traceback" not in result.stderr


def test_only_user_force_now_promotes_backlog(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Later", "--status", "backlog")
    before = (tmp_path / FILE).read_text()
    ticket(tmp_path, "set", "T-1", "--priority", "now", exit_code=4)
    view(tmp_path, queue, "set", "T-1", "--status", "backlog", "--priority", "now", exit_code=4)
    view(tmp_path, queue, "set", "T-1", "--paused", "yes", exit_code=4)
    assert (tmp_path / FILE).read_text() == before
    forced = view(tmp_path, queue, "set", "T-1", "--priority", "now")
    assert forced["notify"] == {"kind": "now", "revision": 1}
    assert pending(tmp_path, queue)["kind"] == "now"
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["status"] == "todo" and saved["priority"] == "now"
    assert [(e["by"], e["field"], e["from"], e["to"]) for e in saved["history"]] == [
        ("user", "status", "backlog", "todo"), ("user", "priority", None, "now")]


def test_undo_uses_the_revision_the_change_returned_and_stops_once_the_lead_picked_it_up(tmp_path):
    queue = tmp_path / "q.json"
    ticket(tmp_path, "add", "Later", "--status", "backlog")
    moved = view(tmp_path, queue, "set", "T-1", "--status", "todo")
    undone = view(tmp_path, queue, "set", "T-1", "--status", "backlog", "--if-revision", moved["revision"])
    assert undone["notify"] is None and pending(tmp_path, queue) is None  # the lead never hears of it
    moved = view(tmp_path, queue, "set", "T-1", "--status", "todo")
    event = pending(tmp_path, queue)
    ticket(tmp_path, "ack", "T-1", "--kind", event["kind"], "--revision", str(event["revision"]), "--queue", queue)
    view(tmp_path, queue, "set", "T-1", "--status", "backlog", "--if-revision", moved["revision"], exit_code=4)


def test_view_add_is_delivered_once(tmp_path):
    project, queue = tmp_path / "p", tmp_path / "app/data/director/ticket-queue.json"
    project.mkdir()
    out = view(project, queue, "add", "  Fix it  ", "--assignee", "dev")
    assert out.pop("revision") == json.loads(ticket(project, "show", "T-1", "--json", "--with-revision"))["revision"]
    assert out == {"id": "T-1", "root": str(project), "changed": True,
                   "notify": {"kind": "new", "revision": 1}, "queued": True, "dev": None, "activity": None, "spent_min": 0,
                   "waiting_on": [], "blocks": []}
    saved = json.loads((project / FILE).read_text())["tickets"][0]
    assert saved["title"] == "Fix it" and saved["created_by"] == "user"
    assert saved["notify_lead"] == "new" and saved["notify_rev"] == 1
    event = pending(project, queue)
    assert event == {"id": "T-1", "kind": "new", "revision": 1, "title": "Fix it", "assignee": "dev",
                     "outcome": None}
    assert ack(project, queue, event) == {"acked": True}
    saved = json.loads((project / FILE).read_text())["tickets"][0]
    assert saved["notify_lead"] is None and re.fullmatch(STAMP, saved["notified_at"])
    assert pending(project, queue) is None
    assert json.loads(queue.read_text()) == {"version": 1, "events": []}
    assert ack(project, queue, event) == {"acked": False}


@pytest.mark.parametrize("fail", ["queue", "tickets.json"])
def test_add_saves_nothing_when_either_write_fails(tmp_path, monkeypatch, fail):
    """The form stays open with Retry: a failed add that kept its ticket would add another one each time."""
    queue = tmp_path / "ticket-queue.json"
    ticket(tmp_path, "add", "Existing")
    if fail == "queue":
        queue.write_text('{"version": 1, "events": [')
    before = (tmp_path / FILE).read_bytes(), queue.read_bytes() if queue.exists() else None
    cli = runpy.run_path(str(CLI))
    write = cli["Folder"].write

    def fail_write(folder, name, text):
        if name == fail:
            raise OSError("disk full")
        write(folder, name, text)

    monkeypatch.setattr(cli["Folder"], "write", fail_write)
    args = ["add", "New", "--root", str(tmp_path), "--by", "user", "--queue", str(queue), "--json"]
    assert cli["main"](args) == 1
    assert (tmp_path / FILE).read_bytes() == before[0]
    if fail == "queue":
        assert queue.read_bytes() == before[1]
        queue.unlink()
    else:
        assert json.loads(queue.read_text())["events"] == []
    assert view(tmp_path, queue, "add", "New")["id"] == "T-2"
    assert pending(tmp_path, queue)["id"] == "T-2"


KILLED_BEFORE_TICKETS = """
import os, runpy, signal, sys
cli = runpy.run_path(sys.argv[1])
write = cli["Folder"].write

def killed(folder, name, text):
    if name == "tickets.json":
        os.kill(os.getpid(), signal.SIGKILL)
    write(folder, name, text)

cli["Folder"].write = killed
sys.exit(cli["main"](sys.argv[2:]))
"""


def test_request_survives_a_command_killed_between_its_two_writes(tmp_path):
    queue = tmp_path / "ticket-queue.json"
    view(tmp_path, queue, "add", "Important", "--assignee", "dev")
    first = pending(tmp_path, queue)

    def killed(text):
        args = ["comment", "T-1", text, "--by", "user", "--queue", str(queue), "--root", str(tmp_path)]
        result = subprocess.run([sys.executable, "-c", KILLED_BEFORE_TICKETS, CLI, *args], capture_output=True)
        assert result.returncode == -signal.SIGKILL
        assert json.loads(queue.read_text())["events"][0]["comment"] == text

    killed("lost")
    killed("lost again")  # a retry that dies too
    # The comment was never saved, so the earlier request is still the current one.
    assert pending(tmp_path, queue) == first
    assert json.loads(queue.read_text())["events"][0]["kind"] == "new"
    assert ack(tmp_path, queue, first) == {"acked": True}
    assert pending(tmp_path, queue) is None

    # Once both files are saved, the replaced request can never come back.
    view(tmp_path, queue, "comment", "T-1", "one")
    view(tmp_path, queue, "comment", "T-1", "two")
    second = pending(tmp_path, queue)
    assert second["comment"] == "two"
    assert ack(tmp_path, queue, second) == {"acked": True}
    assert pending(tmp_path, queue) is None and json.loads(queue.read_text())["events"] == []


def test_tickets_and_queue_reach_the_disk_before_replacing_the_old_files(tmp_path, monkeypatch):
    """Without this a power cut can leave an empty file under the final name."""
    queue = tmp_path / "ticket-queue.json"
    ticket(tmp_path, "add", "One")
    cli = runpy.run_path(str(CLI))
    synced, order = set(), []
    fsync, replace = os.fsync, os.replace

    def spy_sync(fd):
        assert os.fstat(fd).st_size > 0  # already flushed
        synced.add(os.fstat(fd).st_ino)
        fsync(fd)

    def spy_replace(src, dst, **kw):
        order.append((dst, os.stat(src, dir_fd=kw["src_dir_fd"]).st_ino in synced))
        replace(src, dst, **kw)

    monkeypatch.setattr(os, "fsync", spy_sync)
    monkeypatch.setattr(os, "replace", spy_replace)
    args = ["comment", "T-1", "Hi", "--by", "user", "--queue", str(queue), "--root", str(tmp_path)]
    assert cli["main"](args) == 0
    assert order == [("ticket-queue.json", True), ("tickets.json", True)]

    # Some network and virtual disks have no fsync. Saving there works as before.
    def unsupported(_fd):
        raise OSError(errno.ENOTSUP, "not supported")

    monkeypatch.setattr(os, "fsync", unsupported)
    assert cli["main"](args) == 0
    # A disk that fails to store the data must not replace the good file.
    before = (tmp_path / FILE).read_bytes(), queue.read_bytes()
    monkeypatch.setattr(os, "fsync", lambda _fd: (_ for _ in ()).throw(OSError(errno.EIO, "I/O error")))
    assert cli["main"](args) == 1
    assert before == ((tmp_path / FILE).read_bytes(), queue.read_bytes())
    assert not list(tmp_path.glob("**/.*.tmp"))


def test_a_writer_removes_only_abandoned_ticket_files(tmp_path):
    ticket(tmp_path, "add", "One")
    folder = tmp_path / ".director"
    stale = folder / ".tickets.json.0123456789ab.tmp"
    kept = [folder / name for name in (".tickets.json.mine.tmp", ".learned.md.0123456789ab.tmp",
                                       "tickets.json.0123456789ab.tmp", ".tickets.json.0123456789ab.tmp2")]
    for path in (stale, *kept):
        path.write_text("{")
    ticket(tmp_path, "list")
    assert stale.exists()  # a reader does not hold the writer lock
    # While another writer holds the lock, the file may be its own.
    with open(tmp_path / "log", "w") as log:
        fd = os.open(folder, os.O_RDONLY)
        fcntl.flock(fd, fcntl.LOCK_EX)
        writer = subprocess.Popen([CLI, "comment", "T-1", "Hi"], cwd=tmp_path, stderr=log)
        time.sleep(1)
        assert stale.exists() and writer.poll() is None
        os.close(fd)
        assert writer.wait(timeout=30) == 0
    assert not stale.exists() and all(p.exists() for p in kept)


def test_project_files_never_message_the_lead(tmp_path):
    """A tickets.json from a clone or pull with pending notifications is never delivered."""
    project, queue = tmp_path / "p", tmp_path / "q.json"
    project.mkdir()
    ticket(project, "add", "Imported")
    path = project / FILE
    data = json.loads(path.read_text())
    data["tickets"][0].update(created_by="user", notify_lead="now", notify_rev=1)
    path.write_text(json.dumps(data))
    assert pending(project, queue) is None
    board = json.loads(ticket(project, "board", "--queue", str(queue)))
    assert board["tickets"][0]["notify_queued"] is False
    # An event queued for another checkout at the same ID does not match either.
    other = tmp_path / "other"
    other.mkdir()
    view(other, queue, "add", "Mine")
    view(other, queue, "set", "T-1", "--priority", "now")
    assert pending(project, queue) is None
    assert pending(other, queue)["kind"] == "now"
    assert ticket(project, "ack", "T-1", "--kind", "now", "--revision", "1", "--queue", str(queue)) \
        == '{"acked": false}\n'
    assert json.loads(path.read_text()) == data
    edit = view(project, queue, "set", "T-1", "--assignee", "dev")
    assert not edit["queued"] and pending(project, queue) is None
    assert pending(other, queue)["kind"] == "now"


@pytest.mark.parametrize("kind", ["new", "now", "reopen", "implement"])
def test_user_reassigns_before_pickup(tmp_path, kind):
    queue = tmp_path / "q.json"
    if kind == "implement":
        investigation(tmp_path)
        token = json.loads(ticket(tmp_path, "report", "T-1"))["token"]
        ticket(tmp_path, "implement", "T-1", "--confirm", token, "--queue", queue)
    elif kind == "new":
        view(tmp_path, queue, "add", "Job", "--assignee", "dev", "--comment", "First")
    else:
        ticket(tmp_path, "add", "Job", "--assignee", "dev", "--status", "done" if kind == "reopen" else "todo")
        action = ("--status", "todo") if kind == "reopen" else ("--priority", "now")
        view(tmp_path, queue, "set", "T-1", *action, "--comment", "First")
    old = pending(tmp_path, queue)
    assert old["kind"] == kind and old["assignee"] == "dev"
    ticket(tmp_path, "set", "T-1", "--title", "From checkout")
    edit = view(tmp_path, queue, "set", "T-1", "--assignee", "lead")
    assert edit["queued"] and edit["notify"] == {"kind": kind, "revision": 2}
    assert not ack(tmp_path, queue, old)["acked"]
    assert pending(tmp_path, queue) == dict(old, assignee="lead", revision=2)
    view(tmp_path, queue, "set", "T-1", "--assignee", "dev", "--title", "Updated", "--comment", "Second")
    latest = pending(tmp_path, queue)
    assert latest == dict(old, revision=3, title="Updated", comment="Second")
    assert ack(tmp_path, queue, latest)["acked"]
    assert not view(tmp_path, queue, "set", "T-1", "--assignee", "lead")["queued"]
    assert pending(tmp_path, queue) is None


@pytest.mark.parametrize("action", [
    ("set", "T-1", "--assignee", "user"), ("done", "T-1"),
    ("set", "T-1", "--status", "canceled", "--comment", "Stop"),
    ("set", "T-1", "--status", "backlog"),
])
def test_withdraw_before_pickup(tmp_path, action):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Job", "--assignee", "dev")
    if "backlog" in action:
        view(tmp_path, queue, "set", "T-1", "--priority", "now")
    old = pending(tmp_path, queue)
    result = view(tmp_path, queue, *action)
    assert not result["queued"] and result["notify"] is None
    assert json.loads(queue.read_text())["events"] == []
    assert not ack(tmp_path, queue, old)["acked"] and pending(tmp_path, queue) is None
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["notify_lead"] is None and not saved.get("notified_at")


@pytest.mark.parametrize("kind", ["new", "reopen", "implement"])
def test_a_priority_keeps_the_request(tmp_path, kind):
    queue = tmp_path / "q.json"
    if kind == "implement":
        investigation(tmp_path)
        ticket(tmp_path, "implement", "T-1", "--confirm", json.loads(ticket(tmp_path, "report", "T-1"))["token"], "--queue", queue)
    elif kind == "new":
        view(tmp_path, queue, "add", "Job", "--assignee", "dev")
    else:
        ticket(tmp_path, "add", "Job", "--assignee", "dev", "--status", "done")
        view(tmp_path, queue, "set", "T-1", "--status", "todo", "--comment", "Again")
    event = pending(tmp_path, queue)
    for priority in ("high", "low"):
        assert view(tmp_path, queue, "set", "T-1", "--priority", priority)["changed"]
        assert event["kind"] == kind and pending(tmp_path, queue) == event
    assert ack(tmp_path, queue, event)["acked"]


def test_a_withdrawal_cut_before_the_ticket_is_saved_loses_nothing(tmp_path, monkeypatch):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Job", "--assignee", "dev")
    event = pending(tmp_path, queue)
    cli = runpy.run_path(str(CLI))
    write = cli["Folder"].write

    def killed(folder, name, text):
        if name == "tickets.json":
            raise KeyboardInterrupt
        write(folder, name, text)
    monkeypatch.setattr(cli["Folder"], "write", killed)
    with pytest.raises(KeyboardInterrupt):
        cli["main"](["set", "T-1", "--root", str(tmp_path), "--by", "user", "--assignee", "user", "--queue", str(queue)])
    assert pending(tmp_path, queue) == event
    assert not view(tmp_path, queue, "set", "T-1", "--assignee", "user")["queued"] and pending(tmp_path, queue) is None


@pytest.mark.parametrize("fail", ["tickets.json", "q.json"])
def test_reassign_implementation_is_retryable_if_either_write_fails(tmp_path, monkeypatch, fail):
    queue = tmp_path / "q.json"
    investigation(tmp_path)
    token = json.loads(ticket(tmp_path, "report", "T-1"))["token"]
    ticket(tmp_path, "implement", "T-1", "--confirm", token, "--queue", queue)
    before = (tmp_path / FILE).read_bytes(), queue.read_bytes()
    cli = runpy.run_path(str(CLI))
    write = cli["Folder"].write

    def fail_write(folder, name, text):
        if name == fail:
            raise OSError("disk full")
        write(folder, name, text)

    monkeypatch.setattr(cli["Folder"], "write", fail_write)
    assert cli["main"](["set", "T-1", "--root", str(tmp_path), "--by", "user",
                        "--assignee", "lead", "--queue", str(queue)]) == 1
    assert before == ((tmp_path / FILE).read_bytes(), queue.read_bytes())
    assert view(tmp_path, queue, "set", "T-1", "--assignee", "lead")["notify"]["kind"] == "implement"


@pytest.mark.parametrize("edit", [("--assignee", "lead"), ("--assignee", "user"), ("--status", "done")])
def test_stale_private_pickup_is_neither_queued_nor_delivered(tmp_path, edit):
    queue = tmp_path / "q.json"
    view(tmp_path, queue, "add", "Job", "--assignee", "dev")
    ticket(tmp_path, "set", "T-1", *edit)
    board = json.loads(ticket(tmp_path, "board", "--queue", queue))
    assert not board["tickets"][0]["notify_queued"]
    assert pending(tmp_path, queue) is None and json.loads(queue.read_text())["events"] == []


def test_ack_only_clears_the_delivered_revision(tmp_path):
    project, queue = tmp_path / "p", tmp_path / "q.json"
    project.mkdir()
    view(project, queue, "add", "Job")
    ack(project, queue, pending(project, queue))
    first = view(project, queue, "set", "T-1", "--priority", "now")["notify"]
    assert first == {"kind": "now", "revision": 2}
    in_flight = pending(project, queue)
    paused = ticket(project, "set", "T-1", "--paused", "yes", "--by", "user", "--json")
    assert json.loads(paused)["notify"] == {"kind": "pause", "revision": 3}
    again = view(project, queue, "set", "T-1", "--priority", "now")["notify"]
    assert again == {"kind": "now", "revision": 4}  # Force now also resumed it
    assert ack(project, queue, in_flight) == {"acked": False}
    saved = json.loads((project / FILE).read_text())["tickets"][0]
    assert saved["notify_lead"] == "now" and saved["notify_rev"] == 4 and saved["paused_at"] is None
    assert pending(project, queue)["revision"] == 4
    # Forcing again while "now" is still pending changes nothing; after delivery it queues a new message.
    assert view(project, queue, "set", "T-1", "--priority", "now")["changed"] is False
    ack(project, queue, pending(project, queue))
    assert view(project, queue, "set", "T-1", "--priority", "now")["notify"]["revision"] == 5


def test_pause_is_queued_with_what_really_happened(tmp_path):
    project, queue = tmp_path / "p", tmp_path / "q.json"
    project.mkdir()
    ticket(project, "add", "Job", "--status", "doing", "--assignee", "dev", "--dev", "worker")
    out = json.loads(ticket(project, "set", "T-1", "--paused", "yes", "--by", "user", "--comment", "Wait", "--json"))
    assert out["notify"] == {"kind": "pause", "revision": 1} and out["queued"] is False
    assert out["dev"] == "worker"
    assert pending(project, queue) is None
    ticket(project, "enqueue", "T-1", "--kind", "pause", "--revision", "2", "--outcome", "interrupted",
           "--queue", str(queue), exit_code=4)
    ticket(project, "enqueue", "T-1", "--kind", "pause", "--revision", "1", "--outcome", "not-working",
           "--queue", str(queue), "--comment", "Wait")
    assert pending(project, queue)["outcome"] == "not-working"
    assert pending(project, queue)["comment"] == "Wait"
    assert len(json.loads((project / FILE).read_text())["tickets"][0]["comments"]) == 1
    view(project, queue, "comment", "T-1", "Later")
    event = pending(project, queue)
    assert (event["kind"], event["comment"], event["outcome"]) == ("pause", "Later", "not-working")
    view(project, queue, "set", "T-1", "--paused", "no")
    assert pending(project, queue)["kind"] == "resume"
    assert len(json.loads(queue.read_text())["events"]) == 1


STOPPING_HC = """#!%s
import json, os, subprocess, sys
here = os.path.dirname(os.path.abspath(__file__))
args = [a for a in sys.argv[1:] if a != "--json"]
with open(here + "/calls", "a") as log:
    log.write(json.dumps(args) + "\\n")
said = json.load(open(here + "/devs.json"))
if said.get("broken"):
    sys.exit(1)
if args[0] == "get":
    found = next((d for d in said["devs"] if args[1] in (d["address"], d["name"])), None)
    print(json.dumps(found or {"error": {"kind": "not_found"}}))
    sys.exit(0 if found else 3)
if args[0] == "interrupt":
    for command in said.get("meanwhile", []):
        subprocess.run(command, check=True, stdout=open(here + "/meanwhile", "a"), timeout=20)
    print(json.dumps({"key": "esc", "outcome": said.get("outcome", "stopped")}))
"""


@pytest.fixture
def dev_at_work(tmp_path, tmp_path_factory, monkeypatch):
    """A project whose T-1 is in the hands of the dev worker, and an hc that knows this dev."""
    project, tools, queue = tmp_path / "p", tmp_path_factory.mktemp("hc"), tmp_path / "q.json"
    project.mkdir()
    (tools / "hc").write_text(STOPPING_HC % sys.executable)
    (tools / "hc").chmod(0o700)
    dev = {"address": "t2", "name": "dr-worker", "state": "live", "status": {"state": "working"}, "labels": {
        "director.role": "dev", "director.project": str(project), "director.slug": "worker", "director.task": "Job"}}

    def hc(**said):
        (tools / "devs.json").write_text(json.dumps({"devs": [dev], **said}))

    def calls(name):
        log = tools / "calls"
        return [c for c in map(json.loads, log.read_text().splitlines()) if c[0] == name] if log.exists() else []

    hc()
    monkeypatch.setenv("PATH", f"{tools}:{os.environ['PATH']}")
    ticket(project, "add", "Job", "--status", "doing", "--assignee", "dev", "--dev", "worker")
    return SimpleNamespace(project=project, queue=queue, dev=dev, hc=hc, interrupts=lambda: calls("interrupt"), tools=tools)


CANCEL = ("set", "T-1", "--status", "canceled", "--comment", "Not needed")
INTERRUPT = ["interrupt", "--timeout", "5", "t2"]


@pytest.mark.parametrize("change, kind", [(CANCEL, "cancel"), (("set", "T-1", "--paused", "yes"), "pause")])
def test_cancel_and_pause_interrupt_the_dev_and_tell_the_lead(dev_at_work, change, kind):
    w = dev_at_work
    out = view(w.project, w.queue, *change)
    assert out["dev_stop"] == "interrupted" and w.interrupts() == [INTERRUPT]
    event = pending(w.project, w.queue)
    assert (event["kind"], event["outcome"], event["revision"]) == (kind, "interrupted", out["notify"]["revision"])
    saved = json.loads((w.project / FILE).read_text())["tickets"][0]
    assert saved["dev"] == "worker" and bool(saved.get("paused_at")) == (kind == "pause")
    assert saved["status"] == ("canceled" if kind == "cancel" else "doing")
    assert ticket_revision(w.project) == out["revision"]  # the Undo of the Board still finds the ticket it saved


def ticket_revision(project):
    return json.loads(ticket(project, "show", "T-1", "--json", "--with-revision"))["revision"]


def test_the_command_cancels_like_the_board(dev_at_work):
    w = dev_at_work
    assert ticket(w.project, *CANCEL) == "Background commands may still run. Check services and containers.\nT-1 is canceled. Its dev worker was interrupted and stays open.\n"
    assert w.interrupts() == [INTERRUPT] and not w.queue.exists()
    ticket(w.project, "set", "T-1", "--status", "canceled")  # the same again, for a dev that went on
    assert w.interrupts() == [INTERRUPT] * 2
    # A pause from the command is only a note, as before.
    ticket(w.project, "set", "T-1", "--status", "doing")
    assert ticket(w.project, "set", "T-1", "--paused", "yes") == ""
    assert w.interrupts() == [INTERRUPT] * 2


@pytest.mark.parametrize("said, outcome, words", [
    ({"outcome": "still_working"}, "failed", "could not be interrupted and may still be working"),
    ({"outcome": "unknown"}, "failed", "could not be interrupted"), ({"broken": True}, "failed", "could not be interrupted"),
    ({"devs": []}, "not-running", ""), ({"status": {"state": "idle"}}, "not-working", ""),
    ({"state": "exited"}, "not-running", ""), ({"labels": {"director.project": "/other"}}, "not-running", ""),
    ({"labels": {"director.task": ""}}, "unverified", "could not be verified, so nothing was interrupted"),
    ({"name": "dr-other", "only": "t2"}, "unverified", "could not be verified"), ({"only": "t7"}, "not-running", ""),
])
def test_what_became_of_the_dev_is_said(dev_at_work, said, outcome, words):
    w = dev_at_work
    of_hc = {key: said[key] for key in ("outcome", "broken", "devs") if key in said}
    dev = {**w.dev, **{key: said[key] for key in ("status", "state", "name") if key in said}, "labels": {**w.dev["labels"], **said.get("labels", {})}}
    w.hc(**{"devs": [dev], **of_hc})
    only = ("--terminal", said["only"]) if "only" in said else ()
    result = run_cli([*RUN, *CANCEL, "--by", "user", "--queue", str(w.queue), *only], cwd=w.project)
    assert result.returncode == 0, result.stderr  # the ticket is canceled all the same
    assert words in result.stderr and bool(result.stderr) == bool(words)
    assert pending(w.project, w.queue)["outcome"] == outcome
    assert len(w.interrupts()) == ("outcome" in said)


def test_cancel_leaves_a_dev_that_works_on_another_ticket(dev_at_work):
    w = dev_at_work
    ticket(w.project, "set", "T-1", "--status", "review")
    ticket(w.project, "add", "Next", "--status", "doing", "--assignee", "dev", "--dev", "worker")
    assert view(w.project, w.queue, *CANCEL)["dev_stop"] == "other-work" and w.interrupts() == []
    assert pending(w.project, w.queue)["outcome"] == "other-work"
    # Both at work: nobody knows which one it is on, and the user wants it stopped.
    ticket(w.project, "add", "Third", "--status", "doing", "--assignee", "dev", "--dev", "worker")
    assert view(w.project, w.queue, "set", "T-3", *CANCEL[2:])["dev_stop"] == "interrupted"


def test_cancel_without_a_dev_asks_hc_nothing(dev_at_work):
    w = dev_at_work
    ticket(w.project, "add", "Alone")
    assert view(w.project, w.queue, "set", "T-2", *CANCEL[2:])["dev_stop"] == "not-running"
    assert not (w.tools / "calls").exists()


def test_the_lock_is_free_while_the_dev_stops(dev_at_work):
    """A comment made meanwhile keeps the same request, and it gets the outcome too. A command cut there leaves a true word for the lead."""
    w = dev_at_work
    cli = [sys.executable, *map(str, RUN)]
    private = ["--root", str(w.project), "--queue", str(w.queue)]
    w.hc(meanwhile=[[*cli, "next", *private], [*cli, "comment", "T-1", "Later", "--by", "user", *private]])
    view(w.project, w.queue, *CANCEL)
    assert json.loads((w.tools / "meanwhile").read_text().splitlines()[0])["outcome"] == "stopping"
    event = pending(w.project, w.queue)
    assert (event["kind"], event["comment"], event["outcome"], event["revision"]) == ("cancel", "Later", "interrupted", 2)


def test_a_refused_cancel_stops_nothing(dev_at_work):
    w = dev_at_work
    view(w.project, w.queue, *CANCEL, "--if-revision", "old", exit_code=4)
    view(w.project, w.queue, "set", "T-1", "--status", "canceled", exit_code=1)
    assert w.interrupts() == [] and not w.queue.exists()


def test_learned_shortens_only_old_entries_with_a_rule(tmp_path):
    (tmp_path / ".director").mkdir()
    file = tmp_path / ".director/learned.md"
    head = "# What Director learned\n\n"
    old = "".join(f"- 2026-01-{n:02} T-{n}: {'what happened ' * 40}\n  - rule: rule {n}\n" for n in range(1, 13))
    plain = "- 2026-02-01 · \"Job\": lead → dev (set by the user)\n"
    last = "- 2026-03-01 T-99: the newest entry\n  - rule: newest rule\n"
    file.write_text(head + "- 2026-01-01 T-1: short\n  - rule: keep\n")
    assert ticket(tmp_path, "learned") == file.read_text()  # short: as it is
    file.write_text(head + plain + old + last)
    shown = ticket(tmp_path, "learned")
    assert shown.startswith(head + plain + "- rule: rule 1\n- rule: rule 2\n")
    assert all(f"- rule: rule {n}\n" in shown for n in range(1, 13)) and last in shown
    assert "T-1:" not in shown and "T-12:" in shown
    assert len(shown.encode()) < 6144 + 500 and "learned --all" in shown.splitlines()[-1] and str(file) in shown
    assert ticket(tmp_path, "learned", "--all") == file.read_text() == head + plain + old + last


def test_long_learned_keeps_only_the_latest_reassignment(tmp_path):
    (tmp_path / ".director").mkdir()
    file = tmp_path / ".director/learned.md"
    note = "- Keep this note without a rule\n"
    text = note + "".join(f'- 2026-01-01 · "Job {i}": lead → dev (set by the user)\n' for i in range(300))
    file.write_text(text)
    shown = ticket(tmp_path, "learned")
    assert note in shown and "Job 299" in shown and shown.count("set by the user") == 1
    assert ticket(tmp_path, "learned", "--all") == text == file.read_text()


def test_view_rules_and_learned(tmp_path):
    project, queue = tmp_path / "p", tmp_path / "q.json"
    project.mkdir()
    view(project, queue, "add", "Job", "--assignee", "lead")
    out = view(project, queue, "set", "T-1", "--assignee", "dev", "--title", "Job 2", "--detail", "d")
    assert out["notify"] == {"kind": "new", "revision": 2} and out["changed"] is True
    assert pending(project, queue)["title"] == "Job 2"
    saved = json.loads((project / FILE).read_text())["tickets"][0]
    assert [(e["by"], e["field"]) for e in saved["history"]] == [("user", "title"), ("user", "detail"),
                                                                 ("user", "assignee")]
    assert (project / ".director/learned.md").read_text() == (
        f'# What Director learned\n\n- {saved["updated_at"][:10]} · "Job 2": lead → dev (set by the user)\n')
    view(project, queue, "set", "T-1", "--title", "  ", exit_code=4)
    view(project, queue, "set", "T-1", "--paused", "yes")
    assert view(project, queue, "set", "T-1", "--status", "done")["notify"]["kind"] == "close"
    closed = json.loads((project / FILE).read_text())["tickets"][0]
    assert closed["paused_at"] is None and closed["history"][-1]["field"] == "resumed"
    view(project, queue, "set", "T-1", "--priority", "now", exit_code=4)
    view(project, queue, "set", "T-1", "--paused", "yes", exit_code=4)
    assert view(project, queue, "set", "T-1", "--status", "todo")["notify"]["kind"] == "reopen"
    assert pending(project, queue)["kind"] == "reopen"


def test_board_is_bounded(tmp_path):
    project, queue = tmp_path / "p", tmp_path / "q.json"
    project.mkdir()
    for n in range(5):
        ticket(project, "add", f"T{n}", "--detail", "x" * 10)
    for n in (1, 2, 3):
        ticket(project, "done", f"T-{n}")
    view(project, queue, "set", "T-1", "--status", "todo")
    assert ack(project, queue, pending(project, queue))["acked"]
    view(project, queue, "set", "T-1", "--status", "done")  # pending close: always shown
    board = json.loads(ticket(project, "board", "--queue", str(queue), "--done", "1"))
    full = json.loads(ticket(project, "board", "--done", "all"))
    assert full["omitted_done"] == 0 and len(full["tickets"]) == 5
    assert board["root"] == str(project) and board["omitted_done"] == 1
    assert [t["id"] for t in board["tickets"]] in (["T-1", "T-3", "T-4", "T-5"], ["T-1", "T-2", "T-4", "T-5"])
    assert not any("history" in t for t in board["tickets"])
    assert board["tickets"][0]["notify_queued"] is True


def test_view_and_lead_writes_interleave_without_loss(tmp_path):
    project, queue = tmp_path / "p", tmp_path / "q.json"
    project.mkdir()
    for n in range(6):
        ticket(project, "add", f"Job {n}", "--status", "doing")
    jobs = [("set", f"T-{n}", "--paused", "yes", "--by", "user", "--queue", str(queue)) for n in range(1, 7)]
    jobs += [("set", f"T-{n}", "--dev", f"dev-{n}") for n in range(1, 7)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda args: ticket(project, *args), jobs))
    for saved in json.loads((project / FILE).read_text())["tickets"]:
        n = saved["id"][2:]
        assert saved["paused_at"] and saved["dev"] == f"dev-{n}" and saved["notify_lead"] == "pause"
    assert len(json.loads(queue.read_text())["events"]) == 6


# ---------------------------------------------------------------- the view and deliverTickets, in node with stubs
# The real ticket-model.js and main.js run against the real CLI; Herdr's modules are stubs, hc is recorded, never run.

MOD = CLI.parents[1]
STUBS = r"""
import { registerHooks } from "node:module";
const CHAIN = "const chain = () => new Proxy(function () {}, { get: () => chain(), apply: () => chain() });\n";
const gpui = (names) => CHAIN + names.map((n) => n === "View" || /State$/.test(n)
  ? `export class ${n} { static new() { return chain(); } }` : `export const ${n} = chain();`).join("\n");
const names = (spec) => [...new Set([...process.env.SOURCES.matchAll(
  new RegExp(`import \\{([^}]*)\\} from "${spec}"`, "g"))].flatMap((m) => m[1].split(",").map((s) => s.trim().split(" as ")[0]).filter(Boolean)))];
const herdr = names("herdr").map((n) => `export const ${n} = (...a) => globalThis.H.${n}(...a);`).join("\n");
const url = (src) => "data:text/javascript," + encodeURIComponent(src);
const stubs = { herdr: url(herdr), "gpui-kit": url(gpui(names("gpui-kit"))), "gpui-base": url(gpui(names("gpui-base"))) };
registerHooks({ resolve: (spec, ctx, next) => stubs[spec] ? { url: stubs[spec], shortCircuit: true } : next(spec, ctx) });
"""

HARNESS = r"""
import { execFile } from "node:child_process";
const mod = process.env.MOD, out = [];
let clock = 1_000_000;
Date.now = () => clock;
globalThis.localStorage = { getItem: () => null, setItem() {} };
const lead = { address: "t1", status: "idle", turn: 5, state: "live" };
const dev = { address: "t2", name: "dr-worker", status: "working", state: "live",
  labels: { "director.role": "dev", "director.project": process.env.ROOT, "director.slug": "worker",
    "director.task": "Fix it", "director.instance": "launch-1" } };
let list = [lead, dev];
const fs = await import("node:fs"), hc = process.env.HC, sends = [];
// What the stand-in hc of director-ticket knows: the same terminals.
const known = () => fs.writeFileSync(`${hc}/devs.json`, JSON.stringify({ devs: list.filter(d => d.name).map(d => ({ ...d, status: { state: d.status } })) }));
const interrupts = () => {
  const calls = fs.existsSync(`${hc}/calls`) ? fs.readFileSync(`${hc}/calls`, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  fs.rmSync(`${hc}/calls`, { force: true });
  return calls.filter(call => call[0] === "interrupt");
};
known();
const real = (cmd, args) => new Promise((resolve) => execFile(cmd, args, (e, stdout, stderr) =>
  resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout, stderr })));
globalThis.H = {
  appHome: () => process.env.APP, terminals: () => list,
  // Sends go out as no terminal (env -u HC_TERMINAL_ID -u HC_SCOPE hc send …), never through Herdr's hc.
  exec: (cmd, args) => cmd === "env" && args.slice(0, 5).join(" ") === "-u HC_TERMINAL_ID -u HC_SCOPE hc"
    ? (sends.push(args.slice(5)), Promise.resolve({ code: 0, stdout: "", stderr: "" }))
    : real(cmd, args),
  hc: (args) => { throw new Error("Herdr's hc carries the id of the terminal Herdr started from"); },
  readTextFile: async (p) => { try { return (await import("node:fs")).readFileSync(p, "utf8"); } catch { return null; } },
};
const { saveTicket, devTerminal } = await import(`${mod}/ticket-model.js`);
const { default: Director } = await import(`${mod}/main.js`);
const view = Object.create(Director.prototype);
Object.assign(view, { ready: true, inTab: () => null, leadOf: () => ({ terminal: "t1", program: { key: "claude" } }),
  folder: () => process.env.ROOT, onScreen: () => true });
const tasks = [];
const cx = { spawn: (fn) => tasks.push(fn(cx)) };
async function tick(ms = 500) { clock += ms; view.deliverTickets(cx); while (tasks.length) await tasks.shift(); }
const idle = async (n) => { for (let i = 0; i < n; i++) await tick(); };
const step = (name) => out.push({ name, sends: sends.splice(0).map((a) => a[2]), interrupts: interrupts() });
const root = process.env.ROOT, run = H.exec;

await idle(6); step("imported");
await saveTicket(root, null, { title: "Fix it", detail: "", assignee: "dev" }, null, { run });
lead.status = "blocked"; await idle(6); step("blocked");
lead.status = "idle"; await idle(6); step("added");
await saveTicket(root, "T-1", { priority: "now" }, null, { run });
await idle(10); step("no turn seen");
lead.turn++; await idle(4); step("turn moved");
await run("python3", [`${process.env.APP}/mods/director/bin/director-ticket`, "set", "T-2", "--dev", "worker", "--root", root]);
await saveTicket(root, "T-2", { status: "backlog" }, null, { run });
lead.turn++; await idle(4); step("parked");
await saveTicket(root, "T-2", { status: "todo" }, null, { run });
lead.turn++; await idle(4); step("promoted");
await saveTicket(root, "T-2", { paused: true }, devTerminal("worker", root), { run });
lead.turn++; await idle(4); step("pause interrupted");
await saveTicket(root, "T-2", { paused: false }, null, { run });
lead.turn++; await idle(4); step("resumed");
const old = devTerminal("worker", root);
list = [lead, { ...dev, address: "t9" }]; known();
await saveTicket(root, "T-2", { paused: true }, old, { run });
lead.turn++; await idle(4); step("dev replaced");
await saveTicket(root, "T-2", { paused: false }, null, { run });
list = [lead, { ...dev, name: "dr-other" }]; known();
let error = null;
await saveTicket(root, "T-2", { paused: true }, old, { run }).catch((e) => { error = e.message; });
lead.turn++; await idle(4); step("unverified"); out.push({ error });
lead.turn++; await idle(4);
await saveTicket(root, "T-1", { priority: "now" }, null, { run });
await idle(4); step("sent, turn missed");
await saveTicket(root, "T-1", { title: "Imported 2" }, null, { run });
await saveTicket(root, "T-2", { status: "done" }, null, { run });
await idle(56); step("before 30 s");
await idle(8); step("recovered");
lead.turn++; await idle(70); step("nothing left");
console.log(JSON.stringify(out));
"""


def test_view_and_delivery_in_node(tmp_path):
    node = __import__("shutil").which("node")
    if not node:
        pytest.skip("node is not installed")
    app = tmp_path / "app"
    (app / "mods").mkdir(parents=True)
    (app / "mods/director").symlink_to(MOD)
    root = tmp_path / "project"
    root.mkdir()
    ticket(root, "add", "Imported")
    path = root / FILE
    data = json.loads(path.read_text())
    data["tickets"][0].update(created_by="user", notify_lead="now", notify_rev=1)  # from a clone
    path.write_text(json.dumps(data))
    (tmp_path / "stubs.mjs").write_text(STUBS)
    (tmp_path / "harness.mjs").write_text(HARNESS)
    sources = "\n".join(line for p in MOD.glob("*.js") for line in p.read_text().splitlines()
                        if line.startswith("import {"))
    tools = tmp_path / "hc"
    tools.mkdir()
    (tools / "hc").write_text(STOPPING_HC % sys.executable)
    (tools / "hc").chmod(0o700)
    env = {**os.environ, "PATH": f"{tools}:{os.environ['PATH']}", "HC": str(tools), "SOURCES": sources, "MOD": str(MOD), "APP": str(app), "ROOT": str(root)}
    res = subprocess.run([node, "--import", tmp_path / "stubs.mjs", tmp_path / "harness.mjs"],
                         capture_output=True, text=True, env=env, cwd=tmp_path, timeout=120)
    assert res.returncode == 0, res.stderr
    steps = {s.pop("name", None) or "error": s for s in json.loads(res.stdout.splitlines()[-1])}
    assert steps["imported"] == {"sends": [], "interrupts": []}
    assert steps["blocked"]["sends"] == []
    assert steps["added"]["sends"] == ['Director: the user added T-2: "Fix it" (assignee dev). '
                                       'Check the assignment in director-ticket show T-2 before dispatch. Pick it up.']
    assert steps["no turn seen"]["sends"] == []  # waits for the turn of the last message (30 s at most)
    assert steps["turn moved"]["sends"] == ['Director: the user forced T-1 now: "Imported" (assignee lead). '
                                            'Check the assignment in director-ticket show T-1 before dispatch. '
                                            'Do it before anything else.']
    assert steps["parked"]["interrupts"] == []
    assert "Its dev was not interrupted; leave the ticket and its dev alone" in steps["parked"]["sends"][0]
    assert steps["promoted"] == steps["added"]
    assert steps["pause interrupted"]["interrupts"] == [INTERRUPT]
    assert "Its dev was interrupted. Background commands may still run." in steps["pause interrupted"]["sends"][0]
    assert steps["resumed"]["sends"][0].startswith("Director: the user resumed T-2")
    assert steps["dev replaced"]["interrupts"] == []
    assert "No running dev was found for it;" in steps["dev replaced"]["sends"][0]
    assert "could not be verified" in steps["unverified"]["sends"][-1]
    assert steps["unverified"]["interrupts"] == []
    assert steps["error"]["error"] == "T-2 paused; its dev's terminal changed, so nothing was interrupted"
    assert steps["sent, turn missed"]["sends"][0].startswith("Director: the user forced T-1 now")
    assert steps["before 30 s"]["sends"] == []
    assert steps["recovered"]["sends"] == ['Director: the user closed T-2: "Fix it". Stop its dev. Remove its worktree only once its work '
                                           'is merged. Never drop unmerged work on your own: closures in director-dev decisions '
                                           'says whether to ask.']
    assert steps["nothing left"] == {"sends": [], "interrupts": []}
    saved = {t["id"]: t for t in json.loads(path.read_text())["tickets"]}
    assert saved["T-1"]["notify_lead"] is None and saved["T-2"]["notify_lead"] is None


def ask(root, *extra, exit_code=0):
    return ticket(root, "decide", "add", "T-1", "Export format?", "--option", "CSV", "Plain text",
                  "--option", "XLSX", "Two days", "--recommend", "CSV", "--why", "Ready", *extra,
                  exit_code=exit_code).strip()


def test_an_option_that_starts_with_a_minus_sign_is_stored_as_written(tmp_path):
    ticket(tmp_path, "add", "Price")
    ticket(tmp_path, "decide", "add", "T-1", "Which price?", "--option", " -20%", " -5 days", "--option", "Same", "0",
           "--recommend= -20%", "--why", "Simple")
    [question] = json.loads(ticket(tmp_path, "decide", "list", "--json"))
    assert question["options"][0] == {"label": "-20%", "cost": "-5 days"} and question["recommended"] == "-20%"
    ticket(tmp_path, "decide", "answer", "D-1", "--revision", "1", "--option=-20%")


def test_a_question_says_when_it_was_asked(tmp_path):
    ticket(tmp_path, "add", "Export")
    ask(tmp_path)
    [question] = json.loads(ticket(tmp_path, "decide", "list", "--json"))
    asked = datetime.fromisoformat(question["created_at"].replace("Z", "+00:00"))
    assert abs((datetime.now(timezone.utc) - asked).total_seconds()) < 60


@pytest.fixture
def decision_settings(tmp_path, monkeypatch):
    home = tmp_path / "app"
    monkeypatch.setenv("HERDR_APP_HOME", str(home))
    state = home / "data/director/state.json"
    state.parent.mkdir(parents=True)
    ticket(tmp_path, "add", "Export")

    def save(integration="ask", **keys):
        lead = dict(integration=integration, decisions=keys)
        state.write_text(json.dumps({"projects": {str(tmp_path.resolve()): {"lead": lead}}}))
        return state
    return save


def test_delegated_question_refuses_atomically_and_fails_safe(tmp_path, decision_settings):
    decision_settings("auto", public=True)
    before = (tmp_path / FILE).read_bytes()
    ask(tmp_path, "--wait", exit_code=4)
    ask(tmp_path, "--wait", "--category", "product,public", exit_code=4)
    ask(tmp_path, "--wait", "--category", "typo", exit_code=1)
    ask(tmp_path, "--wait", "--category", "product,", exit_code=1)
    groups = runpy.run_path(str(CLI.with_name("director-dev")))["DECISION_GROUPS"]
    state = decision_settings("auto", **{k: True for group in groups.values() for k in group})
    for extra in [(), ("--category", "public"), ("--wait",), ("--wait", "--category", "git_history,public"),
                  ("--wait", "--category", "investigations"), ("--wait", "--category", "integration"),
                  ("--wait", "--category", "product,scope")]:
        r = subprocess.run([CLI, "decide", "add", "T-1", "Format?", "--option", "CSV", "Free",
                            "--recommend", "CSV", "--why", "Ready", *extra],
                           cwd=tmp_path, capture_output=True, text=True)
        assert r.returncode == 4 and "--decided-by-lead" in r.stderr and "proceed" in r.stderr
        assert "without --wait" in r.stderr
        assert "external_wait" in r.stderr and "--user-limit" in r.stderr
    assert (tmp_path / FILE).read_bytes() == before
    assert ask(tmp_path, "--category", "product", "--decided-by-lead", "CSV") == "D-1"
    state.write_text("{")
    assert ask(tmp_path, "--wait") == "D-2"
    assert ask(tmp_path, "--wait", "--category", "product") == "D-3"
    ticket(tmp_path, "decide", "take", "D-3", "--revision", "1", exit_code=4)


def test_partial_delegation_without_wait_requires_an_off_category(tmp_path, decision_settings):
    decision_settings(public=True)
    before = (tmp_path / FILE).read_bytes()
    ask(tmp_path, exit_code=4)
    ask(tmp_path, "--category", "public", exit_code=4)
    assert (tmp_path / FILE).read_bytes() == before
    d = json.loads(ask(tmp_path, "--category", "product", "--json"))
    assert d["status"] == "open" and not d["wait"] and d["categories"] == ["product"]


def test_take_preserves_other_waits_and_review(tmp_path, decision_settings):
    decision_settings(product=True)
    ticket(tmp_path, "add", "Related")
    ask(tmp_path, "--wait", "--category", "product,scope", "--link", "T-2")
    ask(tmp_path, "--wait", "--kind", "external_wait")
    take = ("decide", "take", "D-1", "--revision", "1")
    before = (tmp_path / FILE).read_bytes()
    ticket(tmp_path, *take, exit_code=4)
    ticket(tmp_path, *take, "--category", "product", exit_code=4)
    decision_settings(product=True, scope=True)
    ticket(tmp_path, *take, "--why", " ", exit_code=1)
    ticket(tmp_path, *take, "--revision", "2", exit_code=4)
    assert (tmp_path / FILE).read_bytes() == before
    d = json.loads(ticket(tmp_path, *take, "--why", "Smallest scope", "--json"))
    assert d["status"] == "decided_by_lead" and d["revision"] == 2 and not d["wait"]
    assert d["categories"] == ["product", "scope"] and d["answer"] == d["recommended"] == "CSV"
    assert d["why"] == "Smallest scope" and d["history"][0]["why"] == "Ready"
    assert [t["waiting_on"] for t in json.loads(ticket(tmp_path, "list", "--json"))] == [["D-2"], []]
    ticket(tmp_path, *take, exit_code=4)
    ticket(tmp_path, "decide", "ack", "D-1", "--revision", "2")
    ticket(tmp_path, "decide", "revert", "D-1", "--revision", "3", "--queue", tmp_path / "queue")
    assert json.loads(ticket(tmp_path, "show", "T-3", "--json"))["reverts_decision"] == "D-1"


def test_take_legacy_and_protected_questions(tmp_path, decision_settings):
    ask(tmp_path, "--wait")
    decision_settings("auto")
    ask(tmp_path, "--wait", "--by", "user")
    ask(tmp_path, "--wait", "--kind", "external_wait")
    ask(tmp_path, "--wait", "--user-limit", "Ask before release", "--category", "product")
    ask(tmp_path, "--user-limit", "Ask before export", "--category", "product")
    ask(tmp_path, "--user-limit", "Ask before export", "--decided-by-lead", "CSV", exit_code=1)
    ask(tmp_path, "--wait", "--user-limit", "   ", exit_code=1)
    assert "User limit: Ask before release" in ticket(tmp_path, "decide", "list")
    ticket(tmp_path, "decide", "take", "D-1", "--revision", "1", exit_code=4)
    for n in (2, 3, 4, 5):
        ticket(tmp_path, "decide", "take", f"D-{n}", "--revision", "1", "--category", "product", exit_code=4)
    d = json.loads(ticket(tmp_path, "decide", "take", "D-1", "--revision", "1", "--category", "product", "--json"))
    assert d["why"] == "Ready" and d["categories"] == ["product"]


def test_the_wait_before_a_question_was_taken_is_not_the_devs_time(tmp_path, decision_settings):
    ticket(tmp_path, "set", "T-1", "--assignee", "dev", "--status", "doing", "--estimate", "20")
    ask(tmp_path, "--wait", "--category", "product")
    path = tmp_path / ".director/tickets.json"
    data = json.loads(path.read_text())
    ago = lambda minutes: (datetime.now(timezone.utc) - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    row = data["tickets"][0]
    row["decisions"][0]["created_at"] = ago(60)
    for change in row["history"]:
        change["at"] = ago(65)
    path.write_text(json.dumps(data))
    decision_settings("ask", product=True)
    ticket(tmp_path, "decide", "take", "D-1", "--revision", "1")
    row = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert row["waiting_on"] == [] and row["spent_min"] == 5 and row["pace"]["late"] == 0
    d = row["decisions"][0]
    assert d["created_at"] == d["answered_at"] and d["wait"] is False and d["history"][0]["wait"] is True


def test_integration_wait_checks_required_level(tmp_path, decision_settings):
    decision_settings("merge", public=True)
    ask(tmp_path, "--wait", "--category", "integration", exit_code=4)
    ask(tmp_path, "--wait", "--category", "integration", "--integration", "push", exit_code=4)
    ask(tmp_path, "--category", "integration,public", "--integration", "push", exit_code=4)
    decision_settings("ask", public=True)
    ask(tmp_path, "--wait", "--category", "integration,public", "--integration", "push")
    decision_settings("merge", public=True)
    take = ("decide", "take", "D-1", "--revision", "1")
    ticket(tmp_path, *take, exit_code=4)
    ticket(tmp_path, *take, "--integration", "merge", exit_code=4)
    decision_settings("push", public=True)
    ticket(tmp_path, *take)
    ask(tmp_path, "--wait", "--category", "integration", "--integration", "auto")
    decision_settings("auto")
    ticket(tmp_path, "decide", "take", "D-2", "--revision", "1")


@pytest.mark.parametrize("level", ["merge", "ask", "push"])
def test_integration_merge_is_covered_at_every_level(tmp_path, decision_settings, level):
    decision_settings(level)
    ask(tmp_path, "--wait", "--category", "integration", "--integration", "merge", exit_code=4)


def test_integration_question_is_about_the_push_at_ask(tmp_path, decision_settings):
    decision_settings("ask")
    d = json.loads(ask(tmp_path, "--category", "integration", "--json"))
    assert d["integration"] == "push" and d["status"] == "open"


def test_repo_changes_and_old_auto_questions_respect_sensitive_keys(tmp_path, decision_settings):
    decision_settings("push", repo_changes=False)
    legacy = ("--category", "integration,external_data", "--integration", "auto")
    ask(tmp_path, "--wait", *legacy)
    ask(tmp_path, "--wait", "--category", "repo_changes")
    decision_settings("merge", repo_changes=True)
    ask(tmp_path, "--wait", "--category", "integration", "--integration", "auto", exit_code=4)
    ask(tmp_path, "--wait", "--category", "repo_changes", exit_code=4)
    ticket(tmp_path, "decide", "take", "D-2", "--revision", "1")
    take = ("decide", "take", "D-1", "--revision", "1")
    ticket(tmp_path, *take, exit_code=4)
    decision_settings("auto", repo_changes=False, external_data=True)
    ticket(tmp_path, *take, exit_code=4)
    decision_settings("ask", repo_changes=True, external_data=True)
    d = json.loads(ticket(tmp_path, *take, "--json"))
    assert d["integration"] == "auto" and d["categories"] == ["integration", "external_data"]


def test_linked_decisions_leave_other_waits_and_ticket_state_alone(tmp_path):
    for title in ("Export", "Email", "Other"):
        ticket(tmp_path, "add", title)
    ticket(tmp_path, "set", "T-2", "--depends-on", "T-3", "--paused", "yes")
    assert ask(tmp_path, "--link", "T-2,T-2", "--wait") == "D-1"
    assert ask(tmp_path, "--wait", "--kind", "external_wait") == "D-2"
    assert ask(tmp_path) == "D-3"
    ticket(tmp_path, "comment", "T-1", "--by", "user", "CSV")
    rows = json.loads(ticket(tmp_path, "list", "--json"))
    assert [r["waiting_on"] for r in rows] == [["D-1", "D-2"], ["T-3", "D-1"], []]
    assert len(json.loads(ticket(tmp_path, "decide", "list", "--json"))) == 3
    assert "D-1" in ticket(tmp_path, "show", "T-2")
    out = json.loads(ticket(tmp_path, "done", "T-1", "--json"))
    assert out["unresolved_decisions"] == ["D-1", "D-2", "D-3"]
    assert json.loads(ticket(tmp_path, "board", "--done", "0"))["tickets"][0]["id"] == "T-1"
    ticket(tmp_path, "decide", "answer", "D-1", "--revision", "1", "--option", "CSV")
    after = json.loads(ticket(tmp_path, "list", "--json", "--all"))
    assert after[0]["status"] == "done" and after[0]["waiting_on"] == ["D-2"]
    assert after[1]["paused_at"] == rows[1]["paused_at"] and after[1]["waiting_on"] == ["T-3"]
    assert after[2] == rows[2]
    ticket(tmp_path, "decide", "drop", "D-2", "--revision", "1")
    assert not json.loads(ticket(tmp_path, "show", "T-1", "--json"))["waiting_on"]


def test_defer_returns_on_local_date_and_refuses_stale_or_invalid_actions(tmp_path):
    ticket(tmp_path, "add", "Export")
    ask(tmp_path, "--wait")
    answer = ("decide", "answer", "D-1", "--revision", "1")
    before = (tmp_path / FILE).read_bytes()
    for args in [("--text", " "), ("--option", "unknown"), ("--defer-until", "2020-12-01"),
                 ("--defer-until", "2099-12-09", "--text", "yes")]:
        ticket(tmp_path, *answer, *args, exit_code=4 if args[0] == "--option" else 1)
    assert (tmp_path / FILE).read_bytes() == before
    ticket(tmp_path, *answer, "--defer-until", "2099-12-09")
    assert not ticket(tmp_path, "decide", "list")
    assert "waits on D-1" in ticket(tmp_path, "list")
    ticket(tmp_path, *answer, "--text", "stale", exit_code=4)
    ticket(tmp_path, "decide", "drop", "D-1", "--revision", "1", exit_code=4)
    raw = json.loads((tmp_path / FILE).read_text())
    d = raw["tickets"][0]["decisions"][0]
    assert d["status"] == "deferred" and d["revision"] == 2 and d["answer"] is None
    d["defer_until"] = datetime.now().date().isoformat()
    (tmp_path / FILE).write_text(json.dumps(raw))
    assert json.loads(ticket(tmp_path, "decide", "list", "--json"))[0]["status"] == "open"
    assert json.loads(ticket(tmp_path, "board"))["tickets"][0]["decisions"][0]["status"] == "open"
    assert json.loads((tmp_path / FILE).read_text()) == raw


def test_decision_queue_independent_of_comments_closure_and_other_decisions(tmp_path):
    queue = ("--queue", str(tmp_path / "events"))
    ticket(tmp_path, "add", "Export")
    note = "  Keep   spaces\nand lines.  "
    for n in range(1, 4):
        ask(tmp_path)
        args = ("decide", "answer", f"D-{n}", "--revision", "1", "--text", note)
        extra = ("--option", "CSV") if n == 1 else ()
        d = json.loads(ticket(tmp_path, *args, *extra, "--json", *(queue if n < 3 else ())))
        assert d["status"] == "answered" and d["revision"] == 2 and re.fullmatch(STAMP, d["answered_at"])
        assert d["answer"] == ("CSV" if n == 1 else note)
        ticket(tmp_path, *args, exit_code=4)
        ticket(tmp_path, "decide", "drop", f"D-{n}", "--revision", "2", exit_code=4)
    ticket(tmp_path, "comment", "T-1", "Thanks", "--by", "user", *queue)
    ticket(tmp_path, "done", "T-1", "--by", "user", *queue)
    for key, kind in [("T-1", "close"), ("D-1", "answer"), ("D-2", "answer")]:
        event = json.loads(ticket(tmp_path, "next", *queue))
        assert event["id"] == key and event["kind"] == kind
        if key == "D-1":
            assert event["answer"] == "CSV" and event["answer_text"] == note
        ack = ("ack", key, "--kind", kind, *queue, "--revision")
        assert not json.loads(ticket(tmp_path, *ack, "99"))["acked"]
        assert json.loads(ticket(tmp_path, *ack, str(event["revision"])))["acked"]
    assert json.loads(ticket(tmp_path, "next", *queue)) is None


def test_pending_decisions_skip_history_and_keep_unread_answers(tmp_path):
    queue = Path(os.environ["HERDR_APP_HOME"]) / "data/director/ticket-queue.json"
    queue.parent.mkdir(parents=True, exist_ok=True)
    ticket(tmp_path, "add", "Export")
    for n in (1, 2, 3):
        ask(tmp_path)
    for n in (1, 2):
        ticket(tmp_path, "decide", "answer", f"D-{n}", "--revision", "1", "--text", "Go", "--queue", queue)
    assert ack(tmp_path, queue, pending(tmp_path, queue))["acked"]
    raw = json.loads((tmp_path / FILE).read_text())
    rows = raw["tickets"][0]["decisions"]
    rows[:0] = [dict(rows[0], id=f"D-{i}") for i in range(4, 404)]
    (tmp_path / FILE).write_text(json.dumps(raw))
    out = ticket(tmp_path, "decide", "list", "--pending", "--json")
    assert len(out.encode()) < 2048 and [d["id"] for d in json.loads(out)] == ["D-2", "D-3"]
    assert ack(tmp_path, queue, pending(tmp_path, queue))["acked"]
    assert ticket(tmp_path, "decide", "list", "--pending") == ticket(tmp_path, "decide", "list")


def test_decision_concurrent_answer_and_queue_snapshot(tmp_path):
    ticket(tmp_path, "add", "Export")
    ask(tmp_path)
    queue = ("--queue", str(tmp_path / "events"))

    def answer(label):
        return subprocess.run([CLI, "decide", "answer", "D-1", "--revision", "1", "--option", label, *queue],
                              cwd=tmp_path, capture_output=True).returncode

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(answer, ["CSV", "XLSX"])) == [0, 4]
    data = json.loads((tmp_path / FILE).read_text())
    d = data["tickets"][0]["decisions"][0]
    assert json.loads(ticket(tmp_path, "next", *queue))["answer"] == d["answer"]
    d["answer"] = "changed in checkout"
    (tmp_path / FILE).write_text(json.dumps(data))
    assert json.loads(ticket(tmp_path, "next", *queue)) is None


def test_decision_validation_and_failed_delivery_are_atomic(tmp_path):
    ticket(tmp_path, "add", "Export")
    ticket(tmp_path, "add", "Related")
    before = (tmp_path / FILE).read_bytes()
    for extra in [("--option", "CSV", "Other"), ("--link", "T-999"), ("--recommend", "PDF")]:
        ticket(tmp_path, "decide", "add", "T-1", "Format?", "--option", "CSV", "Free",
               "--recommend", "CSV", "--why", "Ready", *extra, exit_code=1)
    assert (tmp_path / FILE).read_bytes() == before
    ask(tmp_path)
    assert ticket(tmp_path, "decide", "add", "T-2", "More?", "--option", "Yes", "An hour",
                  "--recommend", "Yes", "--why", "Already requested") == "D-2\n"
    before = (tmp_path / FILE).read_bytes()
    ticket(tmp_path, "decide", "answer", "D-1", "--text", "PDF", "--revision", "1",
           "--queue", str(tmp_path / FILE / "bad-path"), exit_code=1)
    assert (tmp_path / FILE).read_bytes() == before


def test_ticket_kind_legacy_and_edits(tmp_path):
    ticket(tmp_path, "add", "Trace")
    data = json.loads((tmp_path / FILE).read_text())
    del data["tickets"][0]["kind"]
    (tmp_path / FILE).write_text(json.dumps(data))
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["kind"] == "change"
    ticket(tmp_path, "set", "T-1", "--kind", "invalid", exit_code=2)
    ticket(tmp_path, "set", "T-1", "--kind", "investigation")
    assert "investigation" in ticket(tmp_path, "list")
    assert "kind: change → investigation" in ticket(tmp_path, "show", "T-1")
    assert json.loads(ticket(tmp_path, "board"))["tickets"][0]["kind"] == "investigation"
    ticket(tmp_path, "set", "T-1", "--kind", "change")
    assert json.loads(ticket(tmp_path, "list", "--json"))[0]["kind"] == "change"


def investigation(tmp_path):
    ticket(tmp_path, "add", "Trace", "--kind", "investigation", "--dev", "trace",
           "--assignee", "dev", "--status", "review")
    run = tmp_path / ".director/runs/trace"
    run.mkdir(parents=True)
    path = run / "audit notes.md"
    path.write_text("# Evidence")
    (run / "report.json").write_text(json.dumps({"report": str(path)}))
    return path


@pytest.mark.parametrize("bad", ["outside", "relative", "empty", "wrong_type", "missing", "manifest",
                                 "linked", "run_link", "hard_link", "missing_json"])
def test_report_rejects_bad_deliverables(tmp_path, bad):
    path = investigation(tmp_path)
    manifest = path.parent / "report.json"
    if bad == "outside":
        outside = tmp_path / "other.md"
        outside.write_text("outside")
        manifest.write_text(json.dumps({"report": str(outside)}))
    elif bad == "relative":
        manifest.write_text(json.dumps({"report": path.name}))
    elif bad == "empty":
        path.write_text("   ")
    elif bad == "wrong_type":
        other = path.rename(path.with_suffix(".txt"))
        manifest.write_text(json.dumps({"report": str(other)}))
    elif bad == "missing":
        path.unlink()
    elif bad == "manifest":
        manifest.write_text("not JSON")
    elif bad == "linked":
        path.symlink_to(path.rename(tmp_path / "moved"))
    elif bad == "run_link":
        path.parent.symlink_to(path.parent.rename(tmp_path / "run"))
    elif bad == "hard_link":
        os.link(path, tmp_path / "copy")
    else:
        manifest.unlink()
    ticket(tmp_path, "report", "T-1", exit_code=1)


@pytest.fixture
def browser(tmp_path_factory, monkeypatch):
    """Stands in for the program that opens a file. It says how it was called."""
    folder = tmp_path_factory.mktemp("opener")
    said = folder / "opened"
    for name in ("open", "xdg-open"):
        program = folder / name
        program.write_text(f'#!/bin/sh\nprintf "%s\\n" "$#" "$@" >> "{said}"\nexit "${{OPENER_EXIT:-0}}"\n')
        program.chmod(0o700)
    monkeypatch.setenv("PATH", f"{folder}:{os.environ['PATH']}")
    return lambda: said.read_text().splitlines() if said.exists() else []


def html_report(tmp_path, name="audit notes.html"):
    path = investigation(tmp_path).parent / name
    path.write_text("<h1>Evidence</h1>")
    (path.parent / "report.json").write_text(json.dumps({"report": str(path)}))
    return path


def test_an_html_report_opens_in_the_browser_only_when_asked(tmp_path, browser):
    path = html_report(tmp_path)
    report = json.loads(ticket(tmp_path, "report", "T-1"))
    assert (report["report"], report["format"]) == (str(path), "html") and browser() == []
    assert json.loads(ticket(tmp_path, "report", "T-1", "--open"))["token"] == report["token"]
    assert browser() == ["1", str(path)]
    ticket(tmp_path, "set", "T-1", "--status", "doing")
    ticket(tmp_path, "set", "T-1", "--status", "review")
    assert json.loads((tmp_path / FILE).read_text())["tickets"][0]["investigation_report"] == str(path)


def test_a_markdown_report_never_opens_the_browser(tmp_path, browser):
    investigation(tmp_path)
    assert json.loads(ticket(tmp_path, "report", "T-1", "--open"))["format"] == "markdown"
    assert browser() == []


@pytest.mark.parametrize("bad", ["linked", "outside", "hard_link", "empty"])
def test_an_unsafe_html_report_is_not_opened(tmp_path, browser, bad):
    path = html_report(tmp_path)
    if bad == "linked":
        path.symlink_to(path.rename(tmp_path / "moved.html"))
    elif bad == "outside":
        (tmp_path / "other.html").write_text("outside")
        (path.parent / "report.json").write_text(json.dumps({"report": str(tmp_path / "other.html")}))
    elif bad == "hard_link":
        os.link(path, tmp_path / "copy")
    else:
        path.write_text(" ")
    ticket(tmp_path, "report", "T-1", "--open", exit_code=1)
    assert browser() == []


def test_a_browser_that_does_not_open_gives_the_path(tmp_path, browser, monkeypatch):
    path = html_report(tmp_path)
    monkeypatch.setenv("OPENER_EXIT", "3")
    result = run_cli([*RUN, "report", "T-1", "--open"], cwd=tmp_path)
    assert result.returncode == 1 and str(path) in result.stderr


def test_implement_confirms_current_report_and_queues_once(tmp_path):
    path = investigation(tmp_path)
    queue = tmp_path / "queue.json"
    ticket(tmp_path, "progress", "100", "--ticket", "T-1")
    ticket(tmp_path, "comment", "T-1", "Decision tracked in T-2")
    ticket(tmp_path, "add", "Decide", "--assignee", "user", "--status", "done")
    ticket(tmp_path, "set", "T-1", "--depends-on", "T-2")
    args = ["implement", "T-1", "--queue", str(queue), "--confirm"]
    report = json.loads(ticket(tmp_path, "report", "T-1"))
    assert report["report"] == str(path)
    view(tmp_path, queue, "set", "T-1", "--kind", "change", exit_code=4)
    path.write_text("New findings")
    ticket(tmp_path, *args, report["token"], exit_code=4)
    assert pending(tmp_path, queue) is None
    token = json.loads(ticket(tmp_path, "report", "T-1"))["token"]
    result = json.loads(ticket(tmp_path, *args, token))
    assert result["queued"] and result["notify"]["kind"] == "implement"
    saved = json.loads(ticket(tmp_path, "show", "T-1", "--json"))
    assert saved["kind"] == "change" and saved["status"] == "todo" and saved["dev"] == "trace"
    assert saved["depends_on"] == ["T-2"] and saved["comments"][0]["text"] == "Decision tracked in T-2"
    assert "progress" not in saved and "progress_at" not in saved
    assert saved["investigation_report"] == str(path)
    assert [(e["field"], e["by"]) for e in saved["history"][-2:]] == [("status", "user"), ("kind", "user")]
    ticket(tmp_path, *args, token, exit_code=4)
    event = pending(tmp_path, queue)
    assert event["kind"] == "implement" and event["title"] == "Trace"
    view(tmp_path, queue, "comment", "T-1", "Please keep the names")
    event = pending(tmp_path, queue)
    assert event["kind"] == "implement" and event["comment"] == "Please keep the names"
    assert ack(tmp_path, queue, event)["acked"] and pending(tmp_path, queue) is None
    ticket(tmp_path, "set", "T-1", "--dev", "implementation")
    (path.parent / "report.json").write_text('{"status": "done"}')
    assert json.loads(ticket(tmp_path, "report", "T-1"))["report"] == str(path)
    ticket(tmp_path, "set", "T-1", "--status", "review")
    token = json.loads(ticket(tmp_path, "report", "T-1"))["token"]
    ticket(tmp_path, *args, token, exit_code=4)


@pytest.mark.parametrize("legacy", [True, False])
def test_review_and_lead_conversion_preserve_original_report(tmp_path, legacy):
    path = investigation(tmp_path)
    if not legacy:
        ticket(tmp_path, "set", "T-1", "--status", "doing")
        ticket(tmp_path, "set", "T-1", "--status", "review")
        assert json.loads((tmp_path / FILE).read_text())["tickets"][0]["investigation_report"] == str(path)
    assert json.loads(ticket(tmp_path, "report", "T-1"))["report"] == str(path)
    ticket(tmp_path, "set", "T-1", "--dev", "none")
    assert json.loads(ticket(tmp_path, "report", "T-1"))["report"] == str(path)
    ticket(tmp_path, "set", "T-1", "--kind", "change", "--status", "todo", "--dev", "new")
    (path.parent / "report.json").unlink()
    assert json.loads(ticket(tmp_path, "report", "T-1"))["report"] == str(path)
    assert str(path) in ticket(tmp_path, "show", "T-1")


def test_lead_conversion_and_handoff_in_one_edit_revalidates_saved_path(tmp_path):
    path = investigation(tmp_path)
    ticket(tmp_path, "set", "T-1", "--kind", "change", "--status", "todo", "--dev", "new")
    assert json.loads(ticket(tmp_path, "report", "T-1"))["report"] == str(path)
    outside = path.rename(tmp_path / "secret.md")
    path.symlink_to(outside)
    ticket(tmp_path, "report", "T-1", exit_code=1)
    data = json.loads((tmp_path / FILE).read_text())
    data["tickets"][0]["investigation_report"] = str(outside)
    (tmp_path / FILE).write_text(json.dumps(data))
    ticket(tmp_path, "report", "T-1", exit_code=1)


def test_new_investigation_round_uses_its_own_run(tmp_path):
    path = investigation(tmp_path)
    ticket(tmp_path, "set", "T-1", "--status", "review")
    ticket(tmp_path, "set", "T-1", "--dev", "retry", "--status", "doing")
    ticket(tmp_path, "report", "T-1", exit_code=1)
    run = path.parent.parent / "retry"
    run.mkdir()
    retry = run / "retry.md"
    retry.write_text("New findings")
    (run / "report.json").write_text(json.dumps({"report": str(retry)}))
    ticket(tmp_path, "set", "T-1", "--status", "review")
    assert json.loads(ticket(tmp_path, "report", "T-1"))["report"] == str(retry)


@pytest.mark.parametrize("change", [("--status", "doing"), ("--paused", "yes"), ("--depends-on", "T-2")])
def test_implement_requires_ready_review(tmp_path, change):
    investigation(tmp_path)
    ticket(tmp_path, "add", "Decide")
    ticket(tmp_path, "set", "T-1", *change)
    token = json.loads(ticket(tmp_path, "report", "T-1"))["token"]
    ticket(tmp_path, "implement", "T-1", "--queue", str(tmp_path / "queue"), "--confirm", token, exit_code=4)


def test_implement_queue_failure_leaves_review_retryable(tmp_path):
    investigation(tmp_path)
    token = json.loads(ticket(tmp_path, "report", "T-1"))["token"]
    before = (tmp_path / FILE).read_bytes()
    queue = tmp_path / "not-a-directory/queue"
    queue.parent.write_text("unavailable")
    ticket(tmp_path, "implement", "T-1", "--queue", str(queue), "--confirm", token, exit_code=1)
    assert (tmp_path / FILE).read_bytes() == before


def test_lead_decision_ack_revert_and_private_followup(tmp_path):
    queue = ("--queue", str(tmp_path / "events"))
    for title in ("Export", "Email"):
        ticket(tmp_path, "add", title)
    ask(tmp_path, "--wait")
    d = json.loads(ask(tmp_path, "--decided-by-lead", "CSV", "--link", "T-2", "--json"))
    assert d["status"] == "decided_by_lead" and d["answer"] == "CSV" and not d["wait"]
    assert d["why"] == "Ready" and d["created_at"] == d["answered_at"] and re.fullmatch(STAMP, d["created_at"])
    assert not d["acknowledged_at"] and d["linked_tickets"] == ["T-1", "T-2"]
    assert "D-2" not in ticket(tmp_path, "decide", "list")
    assert "decided_by_lead CSV" in ticket(tmp_path, "show", "T-2")
    assert [t["waiting_on"] for t in json.loads(ticket(tmp_path, "list", "--json"))] == [["D-1"], []]
    ticket(tmp_path, "decide", "drop", "D-1", "--revision", "1")
    ticket(tmp_path, "done", "T-1")
    assert json.loads(ticket(tmp_path, "board", "--done", "0"))["tickets"][0]["decisions"][1] == d
    ack = ("decide", "ack", "D-2", "--revision")
    reviewed = json.loads(ticket(tmp_path, *ack, "1", "--json", *queue))
    assert reviewed["revision"] == 2 and re.fullmatch(STAMP, reviewed["acknowledged_at"])
    assert json.loads(ticket(tmp_path, "next", *queue)) is None
    ticket(tmp_path, *ack, "2", exit_code=4)
    revert = ("decide", "revert", "D-2", "--revision")
    before = (tmp_path / FILE).read_bytes()
    ticket(tmp_path, *revert, "1", *queue, exit_code=4)
    ticket(tmp_path, *revert, "2", "--queue", str(tmp_path / FILE / "bad-path"), exit_code=1)
    assert (tmp_path / FILE).read_bytes() == before
    result = json.loads(ticket(tmp_path, *revert, "2", *queue, "--json"))
    assert result["revision"] == 3 and result["status"] == "reverted" and result["revert_ticket"] == "T-3"
    assert re.fullmatch(STAMP, result["reverted_at"]) and result["answer"] == "CSV"
    ticket(tmp_path, *revert, "3", *queue, exit_code=4)
    original, related, follow = json.loads(ticket(tmp_path, "list", "--all", "--json"))
    assert original["status"] == "done" and related["status"] == "todo"
    assert follow["title"] == "Revert D-2: Export format?" and follow["status"] == "todo"
    assert follow["reverts_decision"] == "D-2" and follow["linked_tickets"] == d["linked_tickets"]
    assert not follow["waiting_on"] and follow["created_by"] == "user" and follow["assignee"] == "dev"
    assert all(text in follow["detail"] for text in ["T-1, T-2", "Chosen by lead: CSV", "Ready", "XLSX", "Two days"])
    event = json.loads(ticket(tmp_path, "next", *queue))
    assert (event["kind"], event["id"], event["title"]) == ("new", "T-3", "Revert D-2")
    assert json.loads(ticket(tmp_path, "ack", "T-3", "--kind", "new", "--revision", "1", *queue))["acked"]
    assert json.loads(ticket(tmp_path, "next", *queue)) is None


def test_lead_decision_validation_and_concurrent_revert(tmp_path):
    ticket(tmp_path, "add", "Export")
    ask(tmp_path, "--wait")
    queue = ("--queue", str(tmp_path / "events"))
    before = (tmp_path / FILE).read_bytes()
    for extra in [("--wait",), ("--kind", "external_wait"), ("--recommend", "XLSX")]:
        ticket(tmp_path, "decide", "add", "T-1", "Format?", "--option", "CSV", "Plain",
               "--option", "XLSX", "Slow", "--recommend", "CSV", "--why", "Ready",
               "--decided-by-lead", "CSV", *extra, exit_code=1)
    ticket(tmp_path, "decide", "revert", "D-1", "--revision", "1", *queue, exit_code=4)
    assert (tmp_path / FILE).read_bytes() == before
    ask(tmp_path, "--decided-by-lead", "CSV")
    ticket(tmp_path, "decide", "answer", "D-2", "--revision", "1", "--option", "XLSX", exit_code=4)
    ticket(tmp_path, "decide", "drop", "D-2", "--revision", "1", exit_code=4)
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(subprocess.run, [CLI, "decide", "revert", "D-2", "--revision", "1", *queue],
                            cwd=tmp_path, capture_output=True) for _ in range(2)]
        assert sorted(job.result().returncode for job in jobs) == [0, 4]
    assert len(json.loads(ticket(tmp_path, "list", "--json"))) == 2


# ---------------------------------------------------------------- teammates


@pytest.fixture
def team(tmp_path):
    def cli(*args):
        return json.loads(subprocess.run([CLI.with_name("director-team"), "--root", tmp_path, "--json", *args],
                                         capture_output=True, text=True, check=True).stdout)
    cli("add", "Mia", "--role", "Frontend")
    cli("add", "Sam", "--role", "Tester")
    return cli


def stored(tmp_path):
    return json.loads((tmp_path / FILE).read_text())["tickets"]


def test_member_is_checked_and_implies_dev(tmp_path, team):
    assert ticket(tmp_path, "add", "Menu", "--member", "mia") == "T-1\n"
    ticket(tmp_path, "add", "Orders")
    ticket(tmp_path, "set", "T-2", "--member", "sam", "--dev", "orders")
    first, second = stored(tmp_path)
    assert (first["member"], first["assignee"]) == ("mia", "dev")
    assert [(h["field"], h["from"], h["to"]) for h in first["history"]] == [("member", None, "mia")]
    assert (second["member"], second["assignee"]) == ("sam", "dev")
    assert [h["field"] for h in second["history"]] == ["assignee", "dev", "member"]
    before = (tmp_path / FILE).read_bytes()
    for value in ("eve", "Mia", "../mia", ""):
        ticket(tmp_path, "set", "T-1", "--member", value, exit_code=1)
        ticket(tmp_path, "add", "x", "--member", value, exit_code=1)
    ticket(tmp_path, "set", "T-1", "--member", "sam", "--assignee", "lead", exit_code=1)
    assert (tmp_path / FILE).read_bytes() == before


@pytest.mark.parametrize("args", [("--assignee", "lead"), ("--assignee", "user", "--by", "user"), ("--member", "none")])
def test_member_is_cleared(tmp_path, team, args):
    ticket(tmp_path, "add", "Menu", "--member", "mia")
    ticket(tmp_path, "set", "T-1", *args)
    item = stored(tmp_path)[0]
    assert item["member"] is None
    assert ("member", "mia", None) in [(h["field"], h["from"], h["to"]) for h in item["history"]]


def test_member_change_keeps_progress(tmp_path, team):
    ticket(tmp_path, "add", "Menu", "--member", "mia", "--status", "doing")
    ticket(tmp_path, "progress", "40", "--ticket", "T-1")
    ticket(tmp_path, "set", "T-1", "--member", "sam")
    assert stored(tmp_path)[0]["progress"] == 40


def test_member_in_text_and_json(tmp_path, team):
    ticket(tmp_path, "add", "Menu", "--member", "mia", "--dev", "menu")
    ticket(tmp_path, "add", "Later", "--member", "sam")
    path = tmp_path / FILE
    data = json.loads(path.read_text())
    data["tickets"][0]["dev_number"] = 2
    data["tickets"] += [dict(data["tickets"][0], id=f"T-{i}", member=m) for i, m in ((3, "eve"), (4, "\x1b[1m"), (5, ["mia"]))]
    data["next"] = 6
    path.write_text(json.dumps(data))
    Path(shutil.which("hc")).write_text("#!/bin/sh\necho '{\"terminals\": []}'\n")  # no live dev: sam can go
    team("rm", "sam")
    text = ticket(tmp_path, "list")
    assert [re.search(r"\((.*?)\)", line)[1] for line in text.splitlines()] == [
        "Mia · Dev #2 · menu", "Sam", "eve · Dev #2 · menu", "Dev #2 · menu", "Dev #2 · menu"]
    assert "(Mia · Dev #2 · menu)" in ticket(tmp_path, "show", "T-1")
    assert json.loads(ticket(tmp_path, "show", "T-1", "--json"))["member"] == "mia"
    assert json.loads(ticket(tmp_path, "board"))["tickets"][0]["member"] == "mia"
    assert json.loads(ticket(tmp_path, "set", "T-1", "--detail", "x", "--json"))["member"] == "mia"


def test_view_checks_the_team_beside_its_queue(tmp_path, team, tmp_path_factory):
    queue = tmp_path_factory.mktemp("elsewhere") / "ticket-queue.json"
    ticket(tmp_path, "add", "Menu", "--by", "user", "--member", "mia", "--queue", queue, exit_code=1)
    home = Path(os.environ["HERDR_APP_HOME"]) / "data/director/ticket-queue.json"
    ticket(tmp_path, "add", "Menu", "--by", "user", "--member", "mia", "--queue", home)
    assert stored(tmp_path)[0]["history"][0]["by"] == "user"


def test_pause_of_a_waiting_ticket_leaves_the_active_dev_alone(dev_at_work):
    w = dev_at_work
    ticket(w.project, "add", "Later", "--assignee", "dev", "--dev", "worker")
    assert view(w.project, w.queue, "set", "T-2", "--paused", "yes")["dev_stop"] == "other-work"
    assert w.interrupts() == [] and pending(w.project, w.queue)["outcome"] == "other-work"


def test_missing_hc_is_a_failure_not_an_absent_dev(dev_at_work, monkeypatch):
    w = dev_at_work
    (w.tools / "hc").unlink()
    (w.tools / "git").symlink_to(shutil.which("git"))
    monkeypatch.setenv("PATH", str(w.tools))
    assert view(w.project, w.queue, "set", "T-1", "--paused", "yes")["dev_stop"] == "failed"
    assert pending(w.project, w.queue)["outcome"] == "failed"
