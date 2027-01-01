"""Private timers, with stand-ins for both power tools. No change to the host's power state."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "mods/director/awake.py"
spec = importlib.util.spec_from_file_location("awake", SCRIPT)
awake = importlib.util.module_from_spec(spec)
spec.loader.exec_module(awake)
NAME = "awake-" + "0" * 32 + ".lock"


@pytest.fixture
def tools(tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setenv("TRIAL", str(tmp_path))

    def install(body):
        for name in ("caffeinate", "systemd-inhibit"):
            path = tmp_path / name
            path.write_text('#!/bin/sh\necho "$@" > "$TRIAL/args"\n' + body + '\n')
            path.chmod(0o700)

    return install


def wait_for(predicate):
    end = time.monotonic() + 4
    while not predicate():
        assert time.monotonic() < end
        time.sleep(0.03)


def run(data, *args):
    return json.loads(subprocess.check_output([sys.executable, "-IS", SCRIPT, data, *map(str, args)], timeout=8))


def test_two_requests_end_independently(tmp_path, tools):
    tools("exec /bin/cat")
    a, b = [run(tmp_path, "start", int(time.time()) + 900)["id"] for _ in range(2)]
    try:
        assert a != b and (tmp_path / a).stat().st_mode & 0o777 == 0o600
        assert run(tmp_path, "stop", a) == {}
        assert run(tmp_path, "stop", a) == {}
        assert "error" in run(tmp_path, "pulse", a)
        assert run(tmp_path, "pulse", b) == {}
    finally:
        for name in (a, b):
            run(tmp_path, "stop", name)


def test_refused_missing_and_past_leave_nothing_running(tmp_path, tools):
    assert "future" in run(tmp_path, "start", 1)["error"]
    until = int(time.time()) + 30
    assert "missing" in run(tmp_path, "start", until)["error"]
    tools("exit 1")
    assert "could not prevent sleep" in run(tmp_path, "start", until)["error"]
    assert not list(tmp_path.glob("awake-*.lock"))


@pytest.mark.parametrize("platform", ["linux", "darwin"])
def test_tool_arguments_and_owner_loss(tmp_path, tools, platform, monkeypatch):
    tools("exec /bin/cat")
    monkeypatch.setattr(awake.sys, "platform", platform)
    monkeypatch.setattr(awake, "LEASE", 0.1)
    # hold closes its readiness pipe. Give it its own stream.
    with (tmp_path / "reply").open("w") as reply:
        monkeypatch.setattr(awake.sys, "stdout", reply)
        awake.main(tmp_path, "hold", NAME, int(time.time()) + 500, time.monotonic() + 40)
    assert json.loads((tmp_path / "reply").read_text()) == {"id": NAME}
    assert not (tmp_path / NAME).exists()
    args = (tmp_path / "args").read_text().split()
    if platform == "darwin":
        assert args == ["-i", "-t", "40", "-w", str(os.getpid())]
    else:
        assert args[:3] == ["--no-ask-password", "--what=sleep", "--mode=block"]


def test_crash_releases_the_pipe_and_stale_file_cannot_renew(tmp_path, tools):
    tools('/bin/cat\necho done > "$TRIAL/released"')
    with subprocess.Popen([sys.executable, "-IS", SCRIPT, tmp_path, "hold", NAME, str(int(time.time()) + 30),
                           str(time.monotonic() + 30)], stdout=subprocess.PIPE) as child:
        try:
            assert json.loads(child.stdout.readline()) == {"id": NAME}
        finally:
            child.kill()
    wait_for((tmp_path / "released").exists)
    assert "error" in run(tmp_path, "pulse", NAME)
    assert not (tmp_path / NAME).exists()


def test_expiry_and_clock_changes(tmp_path, tools, monkeypatch):
    tools("exec /bin/cat")
    name = run(tmp_path, "start", int(time.time()) + 2)["id"]
    wait_for(lambda: not (tmp_path / name).exists())
    monkeypatch.setattr(awake.time, "monotonic", lambda: 10)
    monkeypatch.setattr(awake.time, "time", lambda: 20)
    assert awake.remaining(15, 11) < 0  # wall clock advanced
    assert awake.remaining(50, 9) < 0   # wall clock went back


def test_no_links_or_paths(tmp_path, tools):
    target = tmp_path / "other"
    target.touch()
    (tmp_path / NAME).symlink_to(target)
    for action in ("stop", "pulse"):
        assert "error" in run(tmp_path, action, NAME)
        assert "error" in run(tmp_path, action, "../other")
    assert (tmp_path / NAME).is_symlink() and target.exists()


def test_on_battery(tmp_path, monkeypatch):
    monkeypatch.setattr(awake.sys, "platform", "linux")
    monkeypatch.setattr(Path, "glob", lambda path, pattern: [tmp_path])
    (tmp_path / "type").write_text("Battery\n")
    for status in ("Discharging", "Charging", "Full"):
        (tmp_path / "status").write_text(status)
        assert awake.battery() == (status == "Discharging")
    (tmp_path / "scope").write_text("Device")
    (tmp_path / "status").write_text("Discharging")
    assert not awake.battery()


def test_mac_battery_does_not_depend_on_the_display(monkeypatch):
    monkeypatch.setattr(awake.sys, "platform", "darwin")

    def power(args, **kw):
        assert args == ["/usr/bin/pmset", "-g", "batt"]
        return b"Now drawing from 'Battery Power'"

    monkeypatch.setattr(subprocess, "check_output", power)
    assert awake.battery()
