"""One small task, to see whether a model works on this computer. The rules: CONTRACT.md, "Local models", "Try it"."""
from __future__ import annotations

import http.client
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from urllib.parse import urlsplit

import local

TURNS = 20
LIMIT = 300  # seconds for the whole task
TEST_LIMIT = 10
FILES = {"cart.py": '''def total(prices, discount=0):
    """Sum of the prices, minus a discount in percent."""
    result = 0
    for price in prices:
        result += price
    return result - discount


def average(prices):
    return total(prices) / len(prices)
''', "test_cart.py": '''import unittest
from cart import total, average


class CartTest(unittest.TestCase):
    def test_discount_is_a_percentage(self):
        self.assertEqual(total([50, 150], 10), 180)

    def test_average_of_nothing_is_zero(self):
        self.assertEqual(average([]), 0)

    def test_average(self):
        self.assertEqual(average([1, 3]), 2)
'''}
SYSTEM = ("You are a coding agent. You work in a small Python project with the tools you are given. Use the tools to act. "
          "Never guess the content of a file: read it first.")
TASK = ("The tests of this project fail. Read the files, fix cart.py, and run the tests until they pass. Do not change the tests. "
        "Then say in one sentence what you changed.")
# The files of the example come last, so that none can take the place of a module of Python.
RUN_TEST = '''import resource, sys, unittest
resource.setrlimit(resource.RLIMIT_CPU, (10, 10))
resource.setrlimit(resource.RLIMIT_FSIZE, (1_000_000, 1_000_000))
sys.path.append(".")
unittest.main(module="test_cart", argv=["test"])
'''


def tool(name: str, about: str, **fields: str) -> dict:
    return {"type": "function", "function": {"name": name, "description": about, "parameters": {
        "type": "object", "properties": {k: {"type": "string", "description": v} for k, v in fields.items()}, "required": list(fields)}}}


TOOLS = [tool("list_files", "List the files of the project."),
         tool("read_file", "Read a file of the project.", path="Name of the file"),
         tool("edit_file", "Replace one exact piece of text in a file. old_text must occur exactly once.", path="Name of the file",
              old_text="Exact text to replace", new_text="Text to put in its place"),
         tool("write_file", "Create a file or replace all its content.", path="Name of the file", content="The whole content"),
         tool("run_tests", "Run all the tests of the project and return the output.")]


class Late(Exception):
    """The time is over."""


class Gone(Exception):
    """The server does not answer. Not an OSError: `show` can raise one, and that one goes through."""


def run(data: Path, connection: dict, show: Callable[[dict], object]) -> dict:
    """{ok, seconds, read, write, problem}: whether the example was fixed, how long it took, the tokens a second, and one sentence
    when it was not. `connection` is what ensure() gives. `show({"done", "total"})` is called at least once a second. A model that
    fails is an answer, not an error."""
    folder = local.home(data) / "try"
    key = Path(connection["key_file"]).read_text(encoding="utf-8").strip() if connection["key_file"] else None
    with local.alone(data, "try.lock") as lock:
        if lock is None:
            raise local.Refused("The model is already being tried.")
        shutil.rmtree(folder, ignore_errors=True)  # of a try that was killed
        folder.mkdir(mode=0o700)
        try:
            for name, text in FILES.items():
                (folder / name).write_text(text, encoding="utf-8")
            begun = time.monotonic()
            speed = {"prompt": [0, 0], "predicted": [0, 0]}  # tokens, milliseconds
            why = attempt(folder, connection, key, show, speed)
            return {"ok": why is None, "seconds": round(time.monotonic() - begun, 1), "read": rate(speed["prompt"]), "write": rate(speed["predicted"]), "problem": why}
        finally:
            shutil.rmtree(folder, ignore_errors=True)


def rate(count: list) -> float | None:
    return round(count[0] / count[1] * 1000, 1) if count[1] else None


def attempt(folder: Path, connection: dict, key: str | None, show: Callable[[dict], object], speed: dict) -> str | None:
    """Work until the test passes: None, or what went wrong in one sentence."""
    messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": TASK}]
    end, wrong = time.monotonic() + LIMIT, True
    for turn in range(TURNS):
        def tick(turn=turn) -> None:
            show({"done": turn, "total": TURNS})
            if time.monotonic() > end:
                raise Late
        try:
            status, text = ask(connection, key, {"model": connection["model"], "messages": messages, "tools": TOOLS, "max_tokens": 4096, "stream": False}, tick)
        except Late:
            return f"It was too slow: {LIMIT // 60} minutes were not enough."
        except Gone:
            return "The model stopped answering."
        if status != 200:
            return f"The server of the model answered with error {status}."
        try:
            answer = json.loads(text)
            message = answer["choices"][0]["message"]
            calls = message.get("tool_calls") or []
            for name, count in speed.items():
                times = answer.get("timings") or {}
                count[0] += times.get(f"{name}_n") or 0
                count[1] += times.get(f"{name}_ms") or 0
        except (ValueError, LookupError, TypeError, AttributeError):
            return "The model gave an answer that Director cannot read."
        if not calls:
            return "It did not call the tools correctly." if wrong else "It stopped before the end."
        messages.append({"role": "assistant", "content": message.get("content") or "", "tool_calls": calls})
        wrong = False
        for call in calls:
            try:
                name, given = call["function"]["name"], json.loads(call["function"].get("arguments") or "{}")
                passed, text = use(folder, name, given)
            except (ValueError, LookupError, TypeError, AttributeError, OSError) as exc:
                passed, text, wrong = False, f"error: {exc}", True
            if passed:
                return None if (folder / "test_cart.py").read_text(encoding="utf-8") == FILES["test_cart.py"] else "It changed the test instead of the function."
            messages.append({"role": "tool", "tool_call_id": call.get("id", "") if isinstance(call, dict) else "", "content": text})
    return f"It did not finish in {TURNS} steps."


def use(folder: Path, name: str, given: dict) -> tuple[bool, str]:
    """What a tool does: whether the test passed, and the text for the model."""
    if name == "list_files":
        return False, "\n".join(sorted(p.name for p in folder.glob("*.py")))
    if name == "run_tests":
        return test(folder)
    if name not in ("read_file", "edit_file", "write_file"):
        raise ValueError(f"there is no tool {name}")
    if not re.fullmatch(r"\w[\w-]*\.py", given["path"]):
        raise ValueError("use the plain name of a Python file of this project")
    path = folder / given["path"]
    if path.is_symlink():
        raise ValueError("this file is a link")
    if name == "read_file":
        return False, path.read_text(encoding="utf-8")[:20_000]
    if name == "edit_file":
        text, found = path.read_text(encoding="utf-8"), given["old_text"]
        if not found or text.count(found) != 1:
            raise ValueError(f"old_text occurs {text.count(found) if found else 0} times, not once")
        text = text.replace(found, given["new_text"])
    else:
        text = given["content"]
    if len(text) > 100_000:
        raise ValueError("this file is too long")
    path.write_text(text, encoding="utf-8")
    return False, "ok"


def test(folder: Path) -> tuple[bool, str]:
    """Run the test of the example. It runs what the model wrote, so without the user's variables and not for long."""
    with open(folder / "output", "w+b") as out:
        with subprocess.Popen([sys.executable, "-I", "-B", "-c", RUN_TEST], cwd=folder, env={"PATH": "/usr/bin:/bin", "HOME": str(folder), "LANG": "C.UTF-8"},
                              stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True) as process:
            try:
                process.wait(TEST_LIMIT)
            except subprocess.TimeoutExpired:
                return False, f"The tests did not end after {TEST_LIMIT} seconds."
            finally:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
        out.seek(max(0, out.seek(0, os.SEEK_END) - 2500))
        return process.returncode == 0, out.read().decode("utf-8", errors="replace")


def ask(connection: dict, key: str | None, body: dict, tick: Callable[[], object]) -> tuple[int, bytes]:
    """One request, in a thread so that the user can end it: closing the connection makes the server stop."""
    place = urlsplit(connection["url"])
    link = http.client.HTTPConnection(place.hostname, place.port or 80, timeout=LIMIT)
    box: list = []

    def work() -> None:
        try:
            link.request("POST", place.path.rstrip("/") + "/chat/completions", json.dumps(body).encode(),
                         {"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if key else {})})
            answer = link.getresponse()
            box.append((answer.status, answer.read(10_000_000)))
        except (OSError, ValueError, http.client.HTTPException):  # ValueError: closed under it
            pass

    thread = threading.Thread(target=work, daemon=True)
    try:
        tick()
        thread.start()
        while thread.is_alive():
            thread.join(0.25)
            tick()
    finally:
        if link.sock is not None:
            try:
                link.sock.shutdown(2)
            except OSError:
                pass
        link.close()
    if not box:
        raise Gone
    return box[0]
