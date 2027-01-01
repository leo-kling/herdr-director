"""Only the children of our stand-in terminal may receive a signal."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent / "helpers"))
from tasks import World, dd  # noqa: E402


WRITER = """
import signal, sys, time
if sys.argv[2] == 'stubborn':
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
with open(sys.argv[1], 'ab', buffering=0) as ticks:
    while True:
        ticks.write(b'.')
        time.sleep(.01)
"""
AGENT = """
import json, os, subprocess, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[2])
children = [subprocess.Popen([sys.executable, '-c', sys.argv[1], name, name], start_new_session=name != 'attached')
            for name in ('attached', 'detached', 'stubborn')]
print('ready', flush=True)
for command in sys.stdin:
    if command.startswith('model '):
        from local import server
        data, watcher = json.loads(command[6:])
        print(server.ensure(Path(data), watcher, {"name": "Dev #1", "pid": os.getpid()})["url"], flush=True)
    elif command.startswith('services '):
        import awake
        from workflow import bridge, store
        data, port = json.loads(command[9:])
        os.environ["PATH"] = data
        timer = awake.start(data, int(time.time()) + 60)
        shared = store.Store(Path(data))
        with shared.edit() as settings:
            settings["bridge"] = {"port": port}
        process = bridge.detach(["bridge", "--serve", "--data", data], shared, "bridge.log")
        print(json.dumps([timer["id"], process.pid]), flush=True)
    elif command.startswith("cleanup "):
        awake.main(data, "stop", timer["id"])
        process.terminate()
        process.wait(4)
        print("done", flush=True)
    elif command.strip() == 'wait':
        print([p.wait(3) for p in children], flush=True)
    else:
        break
for p in children:
    if p.poll() is None:
        p.kill()
        p.wait()
"""


def eventually(check):
    end = time.monotonic() + 4
    while not check():
        assert time.monotonic() < end
        time.sleep(.02)


@pytest.fixture
def jobs(tmp_path, monkeypatch, capsys, caplog):
    w = World(tmp_path, monkeypatch, capsys, caplog)
    assert w.give()[0] == 0
    term = w.terminal()
    marker = term["labels"]["director.instance"]
    command = [sys.executable, "-c", AGENT, WRITER, str(Path(dd.__file__).resolve().parents[1])]
    agent = subprocess.Popen(command, env={**os.environ, "DIRECTOR_JOB": marker},
                             cwd=w.copy(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True)
    other = subprocess.Popen([sys.executable, "-c", WRITER, "other", "other"], cwd=w.copy(), start_new_session=True)
    try:
        assert agent.stdout.readline().strip() == "ready"
        term["pid"] = agent.pid
        api = dd.ticket_api()
        monkeypatch.setattr(api, "dev_tool", lambda: vars(dd))

        def hc(command, *args, **kw):
            if command == "interrupt":
                w.finish()
                return subprocess.CompletedProcess(["hc"], 0, '{"outcome":"stopped"}', "")
            return w.hc(command, *args, **kw)
        monkeypatch.setattr(dd, "hc_call", hc)

        def action(*args):
            capsys.readouterr()
            assert api.main(["set", "T-1", *args, "--by", "user", "--json", "--queue", str(w.data / "ticket-queue.json")]) == 0
            return json.loads(capsys.readouterr().out)

        w.action, w.other, w.agent = action, other, agent
        w.counts = lambda: [(w.copy() / f).stat().st_size for f in ("attached", "detached", "stubborn", "other")]
        eventually(lambda: all((w.copy() / f).exists() for f in ("attached", "detached", "stubborn", "other")))
        yield w
        assert other.poll() is None
        before = w.counts()[-1]
        eventually(lambda: w.counts()[-1] > before)
    finally:
        other.kill()
        other.wait()
        agent.communicate(timeout=6)


def test_pause_resume_and_cancel(jobs):
    w = jobs
    out = w.action("--paused", "yes")
    before = w.counts()
    time.sleep(.15)
    assert w.counts()[:3] == before[:3] and w.counts()[3] > before[3]
    assert "1 background command may still run" in out["background"]
    assert out["background"] in w.dev("ls")[1] and w.tickets()["T-1"]["background"] == out["background"]
    assert json.loads((w.data / "ticket-queue.json").read_text())["events"][0]["background"] == out["background"]
    w.action("--paused", "no")
    eventually(lambda: all(a > b for a, b in zip(w.counts(), before)))
    w.turns["cart"] = [lambda slug: False]
    w.dev("reply", "cart", "Continue", "--timeout", ".05")
    assert dd.state(w.terminal()) == "working"
    assert "1 background command may still run" in w.action("--status", "canceled", "--comment", "Finished")["background"]
    before = w.counts()
    time.sleep(.1)
    assert w.counts()[:3] == before[:3]


@pytest.mark.parametrize("how", ["stop", "cancel", "uninstall", "restart", "other-project"])
def test_a_new_command_can_end_an_old_pause(jobs, how):
    w = jobs
    w.action("--paused", "yes")
    if how == "uninstall":
        dd.stop_held(w.data)
    elif how == "cancel":
        w.action("--status", "canceled", "--comment", "Enough")
    else:
        if how == "restart":
            w.terminals.pop(w.terminal()["address"])
        elif how == "other-project":
            w.terminal()["labels"]["director.project"] = str(w.data)
        assert w.dev(*(["ls"] if how != "stop" else ["stop", "cart"]))[0] == 0
    before = w.counts()
    time.sleep(.1)
    assert w.counts()[:3] == before[:3]
    w.agent.stdin.write("wait\n")
    w.agent.stdin.flush()
    assert w.agent.stdout.readline().strip() == "[-15, -15, -9]"
    assert not any(json.loads(path.read_text()).get("held") for path in (w.data / "background").glob("*.json"))


def test_status_after_each_verified_action(jobs, monkeypatch):
    w = jobs
    monkeypatch.setattr(dd.disk(), "running", lambda: {})
    assert w.action("--paused", "yes")["background"] == "Background commands paused"
    assert w.action("--paused", "no")["background"] == "Background commands resumed"
    assert w.action("--status", "canceled", "--comment", "Finished")["background"] == "Background commands stopped"
    assert "Background commands stopped" in w.dev("ls")[1]


def test_pid_reuse_and_a_different_launch_are_never_signaled(jobs, monkeypatch):
    w = jobs
    monkeypatch.setattr(dd, "job_signal", lambda *args: pytest.fail(str(args)))
    w.terminal()["labels"]["director.instance"] = "0" * 32
    assert "may still run" in w.action("--paused", "yes")["background"]
    assert dd.signal_jobs({w.other.pid: "older process"}, "stop") == []


def test_mac_process_birth_and_status(monkeypatch):
    import struct

    class Mac:
        @staticmethod
        def proc_pidinfo(pid, flavor, arg, data, size):
            assert flavor == 3 and size == 136
            struct.pack_into("=6I", data, 0, 0, 4, 0, pid, 120, os.geteuid())
            struct.pack_into("=2Q", data, 120, 123, 456)
            return size

    monkeypatch.setattr(dd.sys, "platform", "darwin")
    monkeypatch.setattr(dd, "mac_processes", Mac)
    assert dd.process_row(1234) == (120, struct.pack("=2Q", 123, 456).hex(), True)


def test_mac_launch_marker_must_be_in_the_environment(monkeypatch):
    import ctypes
    import struct

    class Mac:
        @staticmethod
        def sysctl(keys, count, data, size, _, length):
            assert list(keys) == [1, 49, 1234]
            raw = struct.pack("=i", 2) + b"/bin/agent\0\0agent\0DIRECTOR_JOB=argument\0DIRECTOR_JOB=actual\0"
            ctypes.memmove(data, raw, len(raw))
            size._obj.value = len(raw)
            return 0

    monkeypatch.setattr(dd.sys, "platform", "darwin")
    monkeypatch.setattr(dd, "mac_processes", Mac)
    assert dd.inherited_job(1234, "actual")
    assert not dd.inherited_job(1234, "argument")
    assert not dd.inherited_job(1234, "act")


def test_a_fork_during_stop_gets_a_second_pass(jobs, monkeypatch):
    w = jobs
    original = dd.find_jobs
    passes = []

    def discover(*args):
        found, unknown, verified = original(*args)
        if not passes:
            passes.append(found.popitem())  # invisible until after the first signals
        return found, unknown, verified

    monkeypatch.setattr(dd, "find_jobs", discover)
    assert w.dev("stop", "cart")[0] == 0
    assert passes and not dd.live_jobs(dict(passes))


def test_a_full_disk_never_leaves_an_unrecorded_suspension(jobs, monkeypatch):
    w = jobs
    write = dd.ticket_api().Folder.write

    def full(self, name, *args, **kwargs):
        if kwargs.get("durable"):
            raise OSError(28, "Disk full")
        return write(self, name, *args, **kwargs)

    monkeypatch.setattr(dd.ticket_api().Folder, "write", full)
    assert "may still run" in w.action("--paused", "yes")["background"]
    before = w.counts()
    eventually(lambda: all(a > b for a, b in zip(w.counts(), before)))


def test_resume_during_interrupt_does_not_leave_a_late_pause(jobs, monkeypatch):
    w = jobs
    real = dd.hc_call

    def resume(command, *args, **kwargs):
        answer = real(command, *args, **kwargs)
        if command == "interrupt":
            w.action("--paused", "no")
        return answer

    monkeypatch.setattr(dd, "hc_call", resume)
    w.action("--paused", "yes")
    assert not w.tickets()["T-1"].get("paused_at")
    assert not any(json.loads(path.read_text()).get("held") for path in (w.data / "background").glob("*.json"))


def test_a_reparented_command_keeps_its_launch_marker(jobs, monkeypatch):
    w = jobs
    rows = dd.job_rows()
    real = dd.job_rows
    children = dd.descendants(rows, {w.agent.pid})
    assert len(children) == 3

    def adopted():
        snapshot = real()
        for pid in children & snapshot.keys():
            snapshot[pid] = (1, *snapshot[pid][1:])
        return snapshot

    monkeypatch.setattr(dd, "job_rows", adopted)
    w.action("--paused", "yes")
    assert all(dd.process_row(pid)[2] for pid in children)
    w.action("--paused", "no")
    assert all(not dd.process_row(pid)[2] for pid in children)


def request(w, command, *args):
    w.agent.stdin.write(command + " " + json.dumps(args) + "\n")
    w.agent.stdin.flush()
    return w.agent.stdout.readline().strip()


def control(w, action):
    if action == "pause":
        w.action("--paused", "yes")
    elif action == "cancel":
        w.action("--status", "canceled", "--comment", "Finished")
    else:
        assert w.dev("stop", "cart")[0] == 0
    before = w.counts()
    time.sleep(.1)
    assert w.counts()[:3] == before[:3] and w.counts()[3] > before[3]


@pytest.mark.parametrize("action", ["pause", "cancel", "stop"])
def test_a_second_dev_can_still_use_the_first_devs_model(jobs, tmp_path, action):
    from test_local_server import Box, server

    w = jobs
    box = Box(tmp_path)
    try:
        first = request(w, "model", str(box.data), box.watcher())
        second = box.ensure({"name": "Dev #2", "pid": w.other.pid})
        assert first == second["url"] and len(box.starts()) == 1
        note = box.note()
        assert dd.process_row(note["watcher"]["pid"])[0] == w.agent.pid
        control(w, action)
        assert server.ask(note["port"], "/health") == {"status": "ok"}
        assert not dd.process_row(note["watcher"]["pid"])[2]
        assert "DIRECTOR_JOB" not in box.starts()[0]["env"]
    finally:
        if action == "pause":
            w.action("--paused", "no")
        server.stop(box.data)


@pytest.mark.parametrize("action", ["pause", "cancel", "stop"])
def test_a_devs_timer_and_workflow_bridge_stay_available(jobs, tmp_path, monkeypatch, action):
    import socket
    monkeypatch.syspath_prepend(str(Path(dd.__file__).resolve().parents[1]))
    import awake
    from workflow import bridge, store

    w = jobs
    for name in ("systemd-inhibit", "caffeinate"):
        tool = tmp_path / name
        tool.write_text('#!/bin/sh\necho "$PPID $$" > "$PATH/power-pids"\nexec /bin/cat\n')
        tool.chmod(0o700)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    instance = w.terminal()["labels"]["director.instance"]
    timer, pid = json.loads(request(w, "services", str(tmp_path), port))
    shared = store.Store(tmp_path)
    try:
        eventually(lambda: bridge.answers(shared, port))
        control(w, action)
        assert bridge.answers(shared, port)
        assert awake.main(tmp_path, "pulse", timer) == {}
        owner, power = map(int, (tmp_path / "power-pids").read_text().split())
        for shared_pid in (pid, owner, power):
            assert not dd.process_row(shared_pid)[2]
            assert not dd.inherited_job(shared_pid, instance)
    finally:
        if action == "pause":
            w.action("--paused", "no")
        assert request(w, "cleanup") == "done"


def test_conflicting_markers_warn_and_protect_the_whole_branch(jobs, monkeypatch):
    w = jobs
    rows = dd.job_rows()
    parent, child, own = sorted(dd.descendants(rows, {w.agent.pid}))
    # Simulate one marked command whose child cleared the environment.
    rows[child] = (parent, *rows[child][1:])
    monkeypatch.setattr(dd, "job_rows", lambda: rows)
    real = dd.job_environment

    def env(pid):
        if pid == child:
            return b""
        return real(pid) + (b"DIRECTOR_SHARED=1\0" if pid == parent else b"")

    monkeypatch.setattr(dd, "job_environment", env)
    out = w.action("--paused", "yes")
    assert str(parent) in out["background"] and "may still run" in out["background"]
    assert not dd.process_row(parent)[2] and not dd.process_row(child)[2] and dd.process_row(own)[2]
    w.action("--paused", "no")
