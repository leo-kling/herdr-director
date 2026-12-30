"""Tests of local/trial.py against a stand-in model: a loopback server that answers what each test decides."""
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

MOD = Path(__file__).resolve().parents[1] / "mods/director"
sys.path.insert(0, str(MOD))
import local  # noqa: E402  pylint: disable=wrong-import-position
from local import trial  # noqa: E402  pylint: disable=wrong-import-position

GOOD = trial.FILES["cart.py"].replace("return result - discount", "return result * (100 - discount) / 100").replace(
    "return total(prices) / len(prices)", "return total(prices) / len(prices) if prices else 0")


def call(name, **given):
    return {"tool_calls": [{"id": "1", "type": "function", "function": {"name": name, "arguments": json.dumps(given)}}]}


class Model:
    """Answers with each of `turns` in order, then the last one again."""

    def __init__(self, tmp):
        self.data, self.turns, self.seen, self.wait, self.timings = tmp / "data", [], [], 0, {"prompt_n": 300, "prompt_ms": 2000, "predicted_n": 20, "predicted_ms": 2000}
        model = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                model.seen.append((self.path, self.headers.get("Authorization"), body))
                time.sleep(model.wait)
                turn = model.turns[min(len(model.seen), len(model.turns)) - 1]
                code, answer = (turn, {}) if isinstance(turn, int) else (200, turn if "choices" in turn else {"choices": [{"message": turn}], "timings": model.timings})
                try:
                    self.send_response(code)
                    self.end_headers()
                    self.wfile.write(json.dumps(answer).encode())
                except OSError:
                    pass

            def log_message(self, *args):
                pass
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.http.daemon_threads = True
        threading.Thread(target=self.http.serve_forever, args=(0.02,), daemon=True).start()
        local.key(self.data)
        self.connection = {"url": f"http://127.0.0.1:{self.http.server_port}/v1", "model": "local", "context": 65536, "key_file": str(self.data / "local/key")}

    def run(self, *turns, show=lambda now: None):
        self.turns = list(turns)
        try:
            return trial.run(self.data, self.connection, show)
        finally:
            assert not (self.data / "local/try").exists()

    def told(self):
        """What the tools answered, as the model saw it last."""
        return [m["content"] for m in self.seen[-1][2]["messages"] if m["role"] == "tool"]


@pytest.fixture
def model(tmp_path):
    made = Model(tmp_path)
    yield made
    made.http.shutdown()
    made.http.server_close()


def test_a_model_that_works(model):
    shown = []
    done = model.run(call("list_files"), call("read_file", path="cart.py"), call("run_tests"),
                     call("edit_file", path="cart.py", old_text="return result - discount", new_text="return result * (100 - discount) / 100"),
                     call("edit_file", path="cart.py", old_text="/ len(prices)", new_text="/ (len(prices) or 1)"), call("run_tests"), show=shown.append)
    assert done["ok"] and done["problem"] is None and done["read"] == 150 and done["write"] == 10 and done["seconds"] > 0
    path, auth, body = model.seen[0]
    assert path == "/v1/chat/completions" and auth == f"Bearer {local.key(model.data)}" and body["model"] == "local"
    assert [t["function"]["name"] for t in body["tools"]] == ["list_files", "read_file", "edit_file", "write_file", "run_tests"]
    told = model.told()
    assert told[0] == "cart.py\ntest_cart.py" and told[1] == trial.FILES["cart.py"] and "FAILED" in told[2] and told[3] == "ok"
    assert shown[0] == {"done": 0, "total": 20} and shown[-1]["done"] == 5


def test_a_server_without_a_key_or_figures(model):
    model.connection["key_file"], model.timings = None, None
    done = model.run(call("write_file", path="cart.py", content=GOOD), call("run_tests"))
    assert done["ok"] and done["read"] is None and done["write"] is None and model.seen[0][1] is None


@pytest.mark.parametrize("turns, said", [
    ([{"content": "I'll start by exploring the project."}], "It did not call the tools correctly."),
    ([{"content": ""}], "It did not call the tools correctly."),
    ([call("read_file", path="cart.py"), {"content": "Done!"}], "It stopped before the end."),
    ([call("no_such_tool"), {"content": "Done!"}], "It did not call the tools correctly."),
    ([call("run_tests")], "It did not finish in 20 steps."),
    ([call("write_file", path="test_cart.py", content="import unittest\nclass T(unittest.TestCase):\n    def test(self): pass\n"), call("run_tests")],
     "It changed the test instead of the function."),
    ([500], "error 500"), ([{"choices": []}], "cannot read"), ([{"choices": [{"message": "text"}]}], "cannot read")])
def test_a_model_that_fails_is_an_answer(model, turns, said):
    done = model.run(*turns)
    assert done["ok"] is False and said in done["problem"]


@pytest.mark.parametrize("wrong, said", [
    (call("read_file", path="../key"), "plain name"), (call("read_file", path="/etc/hosts"), "plain name"), (call("write_file", path="x/../../a.py", content=""), "plain name"),
    (call("read_file", path="other.py"), "No such file"), (call("read_file"), "path"), (call("read_file", path=5), "error"), (call("write_file", path="cart.py", content=["x"]), "error"),
    (call("edit_file", path="cart.py", old_text="result", new_text="x"), "occurs 3 times"), (call("edit_file", path="cart.py", old_text="", new_text="x"), "0 times"),
    (call("write_file", path="cart.py", content="x" * 100_001), "too long"),
    ({"tool_calls": [{"id": "1", "function": {"name": "read_file", "arguments": "{not json"}}]}, "error"), ({"tool_calls": ["text"]}, "error")])
def test_a_wrong_call_is_explained_and_the_model_can_go_on(model, wrong, said):
    done = model.run(wrong, call("write_file", path="cart.py", content=GOOD), call("run_tests"))
    assert done["ok"] and said in model.told()[0]


def test_code_that_never_ends_or_says_too_much_is_stopped(model, monkeypatch):
    monkeypatch.setattr(trial, "TEST_LIMIT", 1)
    model.run(call("write_file", path="cart.py", content="while True: pass"), call("run_tests"), {"content": ""})
    assert "did not end after 1 seconds" in model.told()[1]
    model.seen.clear()
    monkeypatch.setattr(trial, "TEST_LIMIT", 10)
    done = model.run(call("write_file", path="cart.py", content="while True: print('x' * 1000)"), call("run_tests"), {"content": ""})
    assert not done["ok"] and len(model.told()[1]) <= 2500


def test_the_code_of_the_model_gets_nothing_of_the_user(model, monkeypatch):
    monkeypatch.setenv("SECRET_OF_THE_USER", "s3cret")
    model.run(call("write_file", path="cart.py", content="import os\nraise ValueError(sorted(os.environ))"), call("run_tests"), {"content": ""})
    assert "SECRET_OF_THE_USER" not in model.told()[1] and "PATH" in model.told()[1]


def test_too_slow(model, monkeypatch):
    monkeypatch.setattr(trial, "LIMIT", 1)
    model.wait = 60
    begun = time.monotonic()
    done = model.run(call("run_tests"))
    assert "It was too slow" in done["problem"] and time.monotonic() - begun < 30


def test_the_user_can_end_it_during_an_answer(model):
    model.wait, times = 60, []

    def show(now):
        times.append(time.monotonic())
        if len(times) == 5:
            raise local.Stopped("Paused.")
    begun = time.monotonic()
    with pytest.raises(local.Stopped):
        model.run(call("run_tests"), show=show)
    assert time.monotonic() - begun < 30 and len(times) == 5


def test_a_server_that_is_gone(model):
    model.http.shutdown()
    model.http.server_close()
    assert model.run({})["problem"] == "The model stopped answering."


def test_one_try_at_a_time_and_nothing_left_of_a_killed_one(model):
    (model.data / "local/try").mkdir()
    (model.data / "local/try/old.py").write_text("x")
    assert model.run(call("list_files"), call("write_file", path="cart.py", content=GOOD), call("run_tests"))["ok"]
    assert "old.py" not in model.told()[0]
    with local.alone(model.data, "try.lock"):
        with pytest.raises(local.Refused):
            trial.run(model.data, model.connection, lambda now: None)
