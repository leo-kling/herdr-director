"""Portable probes and checks reserved for a disposable Apple runner."""
import fcntl
import json
import os
from pathlib import Path
import runpy
import shlex
import socket
import subprocess
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[1]
MOD = ROOT / "mods/director"
hosted_mac = pytest.mark.skipif(sys.platform != "darwin" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted",
                                reason="only on a disposable Mac runner")


@pytest.mark.parametrize("directory", [False, True])
def test_another_process_holds_the_lock_until_exit(tmp_path, directory):
    path = tmp_path / "lock"
    path.mkdir() if directory else path.touch()
    code = """import fcntl, os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
fcntl.flock(fd, fcntl.LOCK_EX)
print('ready', flush=True)
sys.stdin.read()
"""
    fd = os.open(path, os.O_RDONLY)
    try:
        with subprocess.Popen([sys.executable, "-c", code, path], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
            assert child.stdout.readline() == b"ready\n"
            with pytest.raises(BlockingIOError):
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    finally:
        os.close(fd)


def test_an_abandoned_window_socket(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)  # keep the socket path short
    closed = runpy.run_path(str(ROOT / "migration/runtime.py"))["window_closed"]
    with socket.socket(socket.AF_UNIX) as server:
        server.bind("herdr-app.sock")
        server.listen()
        assert not closed(Path("."))
    assert closed(Path("."))


@hosted_mac
def test_apple_memory_runtime_and_program_paths(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(MOD))
    import runtimes
    from local import catalog
    from workflow import n8n

    here = catalog.computer(tmp_path)
    assert here["system"] == "macos-arm64" and runtimes.spec("llama.cpp")["url"]
    assert here["memory"] == int(subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"]))
    monkeypatch.setenv("PATH", "")
    paths = []
    monkeypatch.setattr(n8n.shutil, "which", lambda name, path: paths.extend(path.split(os.pathsep)))
    n8n.docker_program()
    assert "/opt/homebrew/bin" in paths and "/Applications/Docker.app/Contents/Resources/bin" in paths


@hosted_mac
def test_process_identity_and_working_folder(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(MOD))
    import disk
    import local

    folder = tmp_path / "acme-shop été"
    folder.mkdir()
    with subprocess.Popen(["/bin/cat"], cwd=folder, stdin=subprocess.PIPE) as child:
        mark = local.started(child.pid)  # BSD ps
        assert mark and mark.startswith("utc:")
        assert folder.samefile(disk.running()[child.pid])  # proc_pidinfo
        files = subprocess.check_output(["/usr/sbin/lsof", "-a", "-p", str(child.pid), "-d", "cwd", "-Fi"], text=True)
        assert f"i{folder.stat().st_ino}" in files.splitlines()
    assert not local.alive({"pid": child.pid, "mark": mark})


@hosted_mac
@pytest.mark.parametrize("crash", [False, True])
def test_brief_idle_sleep_assertion_ends_with_its_owner(tmp_path, crash):
    name = "awake-" + "0" * 32 + ".lock"
    script = MOD / "awake.py"
    args = [sys.executable, "-IS", script, tmp_path]
    with subprocess.Popen([*args, "hold", name, str(int(time.time()) + 30), str(time.monotonic() + 30)],
                          stdout=subprocess.PIPE) as owner:
        try:
            assert json.loads(owner.stdout.readline()) == {"id": name}
            pid = int(subprocess.check_output(["/usr/bin/pgrep", "-P", str(owner.pid), "caffeinate"]))

            def held():
                return f"pid {pid}(" in subprocess.check_output(["/usr/bin/pmset", "-g", "assertions"], text=True)

            assert held()
            if not crash:
                subprocess.run([*args, "stop", name], check=True, timeout=5)
                assert owner.wait(timeout=5) == 0
        finally:
            if owner.poll() is None:
                owner.kill()
    end = time.monotonic() + 5
    while held():
        assert time.monotonic() < end
        time.sleep(0.1)


@hosted_mac
def test_both_consumers_in_a_disposable_keychain(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(MOD))
    from workflow import n8n

    def security(*args):
        return subprocess.check_output(["/usr/bin/security", *args], text=True, timeout=15)

    chain = str(tmp_path / "test.keychain-db")
    previous = shlex.split(security("list-keychains", "-d", "user"))
    default, = shlex.split(security("default-keychain", "-d", "user"))
    security("create-keychain", "-p", "sample", chain)
    try:
        security("unlock-keychain", "-p", "sample", chain)
        security("list-keychains", "-d", "user", "-s", chain)
        security("default-keychain", "-d", "user", "-s", chain)
        assert shlex.split(security("default-keychain", "-d", "user")) == [chain]
        keys = runpy.run_path(str(MOD / "bin/director-connect"))["Keychain"]()
        entry = {"id": "shop", "key": "sample"}
        monkeypatch.delenv("DIRECTOR_SECRETS", raising=False)
        for value in ("sample-one", "sample-two", None):
            keys.write(entry, {"password": value})
            assert keys.read(entry, "password") == value
            n8n.keep_password(tmp_path, "shop", value)
            assert n8n.read_password(tmp_path, "shop") == value
    finally:
        security("list-keychains", "-d", "user", "-s", *previous)
        security("default-keychain", "-d", "user", "-s", default)
        security("delete-keychain", chain)
