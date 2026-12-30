"""Start each CLI in a fresh process, with Python and its standard library already loaded."""
import multiprocessing
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import threading


# Fork a single-threaded interpreter, never pytest (xdist and some fixtures use threads).
# Load no Director code until after the fork: each command gets its own settings, caches and locks.
_context = multiprocessing.get_context("forkserver")
_context.set_forkserver_preload(["argparse", "datetime", "graphlib", "hashlib", "json", "logging", "pathlib",
                                 "secrets", "subprocess", "tarfile", "unicodedata", "urllib.request", "zipfile"])


def _start(command, cwd, env, folder):
    for fd, name in ((1, "stdout"), (2, "stderr")):
        with (folder / name).open("wb") as stream:
            os.dup2(stream.fileno(), fd)
    os.chdir(cwd)
    os.environ.clear()
    os.environ.update(env)
    sys.dont_write_bytecode = bool(env.get("PYTHONDONTWRITEBYTECODE"))
    sys.argv = command
    # A copied command must not find a missing sibling on pytest's import path.
    repo = Path(__file__).resolve().parents[2]
    sys.path[:] = [os.path.dirname(command[0]), *(p for p in sys.path if not Path(p).absolute().is_relative_to(repo))]
    runpy.run_path(command[0], run_name="__main__")


def run_cli(command, *, cwd, env=None, timeout=None):
    """Like subprocess.run([python, *command], capture_output=True, text=True)."""
    command = list(map(str, command))
    # Starting a multiprocessing child polls the others. Two threads can then read the same
    # exit status. Keep concurrent writers on subprocess, also used for long Unix socket paths.
    if threading.current_thread() is not threading.main_thread() or len(os.fsencode(tempfile.gettempdir())) > 70:
        return subprocess.run([sys.executable, *command], cwd=cwd, env=env, timeout=timeout, capture_output=True, text=True)
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        child = _context.Process(target=_start, args=(command, cwd, dict(os.environ if env is None else env), folder))
        child.start()
        try:
            child.join(timeout)
            if child.is_alive():
                raise subprocess.TimeoutExpired(command, timeout)
        finally:
            if child.is_alive():
                child.kill()
                child.join()
        return subprocess.CompletedProcess(command, child.exitcode, (folder / "stdout").read_text(), (folder / "stderr").read_text())
