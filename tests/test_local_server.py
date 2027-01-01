"""Tests of local/server.py with a stand-in llama-server: a small script that listens, sleeps, crashes or finds its port taken."""
import json
import os
import shutil
import signal
import socket
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

MOD = Path(__file__).resolve().parents[1] / "mods/director"
sys.path.insert(0, str(MOD))
import local  # noqa: E402  pylint: disable=wrong-import-position
from local import server  # noqa: E402  pylint: disable=wrong-import-position

# It keeps how it was started in started.txt, and reads what to do in fake.json, both beside it.
STAND_IN = f"#!{sys.executable}\n" + '''
import json, os, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
here = Path(__file__).resolve().parent
fake = json.loads((here / "fake.json").read_text()) if (here / "fake.json").exists() else {}
with open(here / "started.txt", "a") as f:
    f.write(json.dumps({"argv": sys.argv[1:], "pid": os.getpid(), "env": dict(os.environ)}) + "\\n")
def log(text):
    level = {"I": "info", "E": "error"}[text[0]]
    print(json.dumps({"type": "log", "time": 1002003, "level": level, "msg": text[2:] + "\\n"}), flush=True)
for line in fake.get("messages", []): log("I " + line)
class Answers(BaseHTTPRequestHandler):
    def do_GET(self):
        ours = self.headers.get("Authorization") == "Bearer " + os.environ["LLAMA_API_KEY"]
        code, body = 200, {"status": "ok"}
        if self.path == "/props": code, body = (200, {"is_sleeping": (here / "asleep").exists()}) if ours else (401, {})
        elif self.path == "/wake":
            log("I srv  handle_sleep: server is exiting sleeping state")
            for line in fake.get("wake", []): log("I " + line)
        elif self.path == "/crash":
            log("E srv  update_slots: the graphics card gave up")
            log("I srv  update_slots: some detail")
            os._exit(9)
        self.send_response(code); self.end_headers(); self.wfile.write(json.dumps(body).encode())
    def log_message(self, *args): pass
if fake.get("broken"):
    log("E srv  load_model: failed to load the model"); sys.exit(1)
time.sleep(fake.get("load", 0))
try: found = ThreadingHTTPServer(("127.0.0.1", int(sys.argv[sys.argv.index("--port") + 1])), Answers)
except OSError:
    log("E srv         start: couldn't bind HTTP server socket"); sys.exit(1)
if fake.get("stubborn"):
    import signal; signal.signal(signal.SIGTERM, signal.SIG_IGN)
log("I srv  listening")
found.serve_forever()
'''
WATCHER = '''
import signal, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import local
from local import server
local.STOP = float(sys.argv[4])
signal.signal(signal.SIGTERM, lambda n, _: sys.exit(128 + n))
server.watch(Path(sys.argv[2]), Path(sys.argv[3]))
'''


class Box:
    def __init__(self, tmp):
        self.data, self.program = tmp / "data", tmp / "bin/llama-server"
        self.program.parent.mkdir()
        self.program.write_text(STAND_IN)
        self.program.chmod(0o755)
        (tmp / "my model.gguf").write_text("GGUF")
        self.use("my model.gguf", tmp)
        self.idle = 900

    def use(self, name, tmp, context=65536):
        with local.edit(self.data) as saved:
            saved.update(mode="managed", context=context, model={"id": "file", "title": "Mine", "source": "file", "path": str(tmp / name), "files": []})

    def fake(self, **values):
        (self.program.parent / "fake.json").write_text(json.dumps(values))

    def watcher(self):
        return [sys.executable, "-c", WATCHER, str(MOD), str(self.data), str(self.program), str(self.idle)]

    def ensure(self, user=None, wait=30):
        return server.ensure(self.data, self.watcher(), user, wait)

    def starts(self):
        path = self.program.parent / "started.txt"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def note(self):
        return local.read_note(self.data, "server.json")

    def state(self):
        return server.status(self.data)["state"]


def ended(box):
    """Nothing of ours is left, whatever the notes say."""
    return not [s for s in box.starts() if local.started(s["pid"])]


def wait(check, seconds=20):
    end = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < end, "waited too long"
        time.sleep(0.05)


@pytest.fixture
def box(tmp_path):
    made = Box(tmp_path)
    yield made
    server.stop(made.data)
    wait(lambda: ended(made))


@pytest.fixture
def person():
    """A process that uses the model."""
    with subprocess.Popen(["sleep", "300"]) as process:
        yield {"name": "Dev #2", "pid": process.pid}
        process.kill()


def test_start_answer_sleep_and_stop(box, monkeypatch):
    monkeypatch.setenv("LLAMA_ARG_HOST", "0.0.0.0")
    monkeypatch.setenv("HF_TOKEN", "not-for-it")
    assert server.status(box.data) == {"state": "stopped", "memory": 0, "url": None, "problem": None}
    found = box.ensure()
    port = box.note()["port"]
    assert found == {"url": f"http://127.0.0.1:{port}/v1", "model": "local", "context": 65536, "key_file": str(box.data / "local/key")}
    now = server.status(box.data)
    assert now["state"] == "ready" and now["memory"] > 10 ** 6 and now["url"] == found["url"]
    (box.program.parent / "asleep").touch()
    assert box.state() == "asleep"
    one, = box.starts()
    argv, secret = one["argv"], local.key(box.data)
    assert argv[argv.index("--host") + 1] == "127.0.0.1" and argv[argv.index("-c") + 1] == "65536" and argv[argv.index("-m") + 1].endswith("my model.gguf")
    contract = (MOD.parents[1] / "CONTRACT.md").read_text(encoding="utf-8").partition("```text\nllama-server ")[2].partition("```")[0].split()
    assert argv == [{"FILE": argv[1], "PORT": str(port)}.get(word, word) for word in contract]
    assert one["env"]["LLAMA_API_KEY"] == secret and not {"LLAMA_ARG_HOST", "HF_TOKEN"} & set(one["env"])
    assert secret not in " ".join(argv) and secret not in json.dumps(box.note()) and secret not in (box.data / "local/server.log").read_text()
    assert all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in (box.data / "local").iterdir() if p.is_file())
    server.stop(box.data)
    assert ended(box) and box.state() == "stopped" and not local.alive(box.note()["watcher"])
    server.stop(box.data)


def test_the_port_comes_back_so_that_a_running_agent_finds_it(box):
    first = box.ensure()["url"]
    server.stop(box.data)
    assert box.ensure()["url"] == first


def test_a_taken_port_is_replaced(box):
    first = box.ensure()["url"]
    server.stop(box.data)
    with socket.socket() as other:
        other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        other.bind(("127.0.0.1", box.note()["port"]))
        other.listen()
        assert box.ensure()["url"] != first
    assert box.state() == "ready"


def test_a_port_taken_at_the_last_moment_is_replaced_too(box, monkeypatch):
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        busy = other.getsockname()[1]
        monkeypatch.setattr(server, "taken", lambda port: False)
        note = {"watcher": None, "port": busy, "model": "m", "context": 1, "server": None, "ready": False, "problem": None}
        local.key(box.data)
        child = server.launched(box.data, box.program, note)
        assert child is not None and note["port"] != busy and len(box.starts()) == 2
        server.close(child)


def test_two_at_once_start_one_server(box):
    box.fake(load=0.5)
    found = []
    threads = [threading.Thread(target=lambda: found.append(box.ensure()["url"])) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(found) == 4 and len(set(found)) == 1 and len(box.starts()) == 1


def test_a_crash_is_said_and_the_next_ensure_starts_again(box):
    box.ensure()
    server.ask(box.note()["port"], "/crash")
    wait(lambda: box.state() == "failed")
    now = server.status(box.data)
    assert now["problem"] == "The local model stopped. The graphics card stopped responding." and now["url"] is None and now["memory"] == 0
    time.sleep(0.5)
    assert len(box.starts()) == 1  # nobody starts it again by itself
    box.ensure()
    assert box.state() == "ready" and server.status(box.data)["problem"] is None


def test_a_model_that_does_not_load_says_why(box):
    box.fake(broken=True)
    with pytest.raises(ValueError, match="^The local model did not start. The model could not be loaded.$"):
        box.ensure()
    assert box.state() == "failed" and len(box.starts()) == 1


def test_a_watcher_that_cannot_start_says_so(box):
    with pytest.raises(ValueError, match="did not start.*no such thing"):
        server.ensure(box.data, [sys.executable, "-c", "raise SystemExit('no such thing')"], None, 20)


def test_a_missing_file_is_said_before_anything_starts(box, tmp_path):
    (tmp_path / "my model.gguf").unlink()
    with pytest.raises(ValueError, match="Set up the local model again"):
        box.ensure()
    assert not box.starts()


def test_it_stops_when_nobody_uses_it(box, person):
    box.idle = 1
    box.ensure(person)
    time.sleep(2.5)
    assert box.state() == "ready" and server.users(box.data) == ["Dev #2"]
    os.kill(person["pid"], signal.SIGKILL)
    os.waitpid(person["pid"], 0)
    assert server.users(box.data) == []
    wait(lambda: box.state() == "stopped")
    assert ended(box) and box.note()["problem"] is None
    box.ensure()
    assert box.state() == "ready"


def test_a_process_that_does_not_exist_uses_nothing(box):
    with subprocess.Popen(["true"]) as gone:
        pass
    with pytest.raises(local.Invalid):
        box.ensure({"name": "Dev #3", "pid": gone.pid})
    assert not box.starts()


def test_a_pid_used_again_is_never_stopped(box, person):
    box.ensure()
    server.stop(box.data)
    other = {"pid": person["pid"], "started": "Thu Jan 1 00:00:00 1970"}
    local.write_note(box.data, "server.json", {**box.note(), "watcher": other, "server": other, "ready": True})
    assert box.state() == "stopped"
    server.stop(box.data)
    assert local.started(person["pid"])
    box.ensure()
    assert box.state() == "ready" and local.started(person["pid"])


def test_a_line_of_the_log_that_is_cut_is_not_shown(box):
    box.ensure()
    line = "10.25.156.079 W slot create_check: id  0 | task 4740 | erasing old context checkpoint (pos_min = 14833, size = 50.251 MiB)\n"
    with open(box.data / "local/server.log", "a", encoding="utf-8") as log:
        log.write(line * 400)
    os.kill(box.note()["server"]["pid"], signal.SIGKILL)
    wait(lambda: box.state() == "failed")
    assert box.note()["problem"] == "The local model stopped."


def test_a_killed_watcher_leaves_a_server_that_is_still_known(box, person):
    box.ensure(person)
    before = box.note()
    os.kill(before["watcher"]["pid"], signal.SIGKILL)
    wait(lambda: not local.alive(before["watcher"]))
    assert box.state() == "ready"
    box.ensure()  # Dev #2 works with it: it stays
    assert box.note()["server"] == before["server"]
    os.kill(person["pid"], signal.SIGKILL)
    os.waitpid(person["pid"], 0)
    box.ensure()  # nobody does: a new one, with a watcher
    assert not local.alive(before["server"]) and local.alive(box.note()["watcher"]) and len(box.starts()) == 2


def test_a_killed_watcher_does_not_keep_stop_from_working(box):
    box.ensure()
    os.kill(box.note()["watcher"]["pid"], signal.SIGKILL)
    server.stop(box.data)
    assert ended(box) and box.state() == "stopped"


def test_a_server_that_does_not_listen_is_ended_anyway(box):
    box.fake(stubborn=True)
    box.ensure()
    begun = time.monotonic()
    server.stop(box.data)
    assert ended(box) and time.monotonic() - begun < 20


def test_stop_while_it_starts(box):
    box.fake(load=60)
    said = []

    def start():
        try:
            box.ensure()
        except ValueError as exc:
            said.append(str(exc))
    thread = threading.Thread(target=start)
    thread.start()
    wait(box.starts)
    wait(lambda: box.state() == "starting")
    server.stop(box.data)
    thread.join(10)
    assert said == ["The local model was stopped."] and ended(box) and box.state() == "stopped"


def test_another_model_or_context_starts_another_server(box, tmp_path):
    box.ensure()
    (tmp_path / "other.gguf").write_text("GGUF")
    box.use("other.gguf", tmp_path, 32768)
    assert box.ensure()["context"] == 32768
    assert len(box.starts()) == 2 and box.starts()[1]["argv"][1].endswith("other.gguf") and not local.started(box.starts()[0]["pid"])


def test_only_ensure_can_start_the_watcher(box):
    done = subprocess.run(box.watcher(), capture_output=True, text=True, timeout=30, check=False)
    assert done.returncode and "Only `director-local ensure` starts this" in done.stderr and not box.starts()


def test_the_real_command(box, tmp_path):
    """director-local itself, with the stand-in where runtimes.py puts llama.cpp."""
    version = json.loads((MOD / "runtimes.json").read_text())["llama.cpp"]["version"]
    place = box.data / "runtimes/llama.cpp" / f"{version}-0123456789ab"
    place.mkdir(parents=True)
    shutil.copy(box.program, place / "llama-server")

    def run(*args):
        return subprocess.run([sys.executable, str(MOD / "bin/director-local"), "--data", str(box.data), "--json", *args],
                              capture_output=True, text=True, timeout=60, check=False)
    given = json.loads(run("ensure", "--for", "Dev #2", "--pid", str(os.getpid())).stdout)
    assert given["model"] == "local" and json.loads(run("status").stdout)["users"] == ["Dev #2"]
    assert run("stop").returncode == 4
    stopped = run("stop", "--force")
    started = json.loads((place / "started.txt").read_text().splitlines()[0])
    assert json.loads(stopped.stdout)["state"] == "stopped" and not local.started(started["pid"])


# Start messages transcribed from the b13710 emitters. The stand-in supplies the
# numbers and wraps each message as JSONL (common/log.cpp#L99-L112).
# https://github.com/ggml-org/llama.cpp/blob/b13710/src/llama.cpp#L281-L287
# https://github.com/ggml-org/llama.cpp/blob/b13710/src/llama-model.cpp#L2065-L2084
# https://github.com/ggml-org/llama.cpp/blob/b13710/common/fit.cpp#L399-L465
# https://github.com/ggml-org/llama.cpp/blob/b13710/tools/server/server-context.cpp#L1179-L1262
VULKAN = "llama_prepare_model_devices: using device Vulkan0 (Example (RADV)) (0000:03:00.0) - 7168 MiB free"
METAL = "llama_prepare_model_devices: using device MTL0 (Apple M2) (unknown id) - 10240 MiB free"
SHORT = "common_params_fit_impl: cannot meet free memory target of 1024 MiB, need to reduce device memory by 3857 MiB"
HOST = "common_params_fit_impl: projected to use 5200 MiB of host memory vs. 16384 MiB of total host memory"
BUFFER = "load_tensors:          CPU model buffer size =   683.68 MiB"
FULL = "load_tensors: offloaded 33/33 layers to GPU"
PART = "load_tensors: offloaded 20/33 layers to GPU"
ZERO = "load_tensors: offloaded 0/33 layers to GPU"


@pytest.mark.parametrize("lines,kind", [
    ([METAL, FULL, BUFFER], "gpu"), ([SHORT, VULKAN, PART], "partial"), ([VULKAN, ZERO], "cpu"),
    ([HOST, BUFFER], "cpu"), ([BUFFER], "unknown"), ([HOST], "unknown"), ([VULKAN], "unknown"),
    ([FULL], "unknown"), ([VULKAN.replace("Example", "llvmpipe"), FULL], "unknown"),
    ([VULKAN, FULL, PART], "unknown"), ([VULKAN, PART.replace("20", "34")], "unknown"),
    ([VULKAN, "load_tensors: offloading 20 repeating layers to GPU"], "unknown"),
])
def test_placement_needs_proof(lines, kind):
    assert server.placement(lines)["kind"] == kind


def test_new_evidence_after_wake_and_no_trace_on_disk(box):
    box.fake(messages=["srv    load_model: loading model '/private/example.gguf'", SHORT, VULKAN, PART, BUFFER,
                       "metadata\n" + FULL, "x" * 8000 + FULL], wake=[METAL, FULL])
    box.ensure()
    first = server.status(box.data)["placement"]
    assert first == {"kind": "partial", "layers": 20, "total": 33, "short": True,
                     "devices": [{"device": "Vulkan0", "backend": "Vulkan", "free": 7 * local.GB}]}
    for path in ("server.log", "placement.json"):
        text = (box.data / "local" / path).read_text()
        assert "example.gguf" not in text and "Example" not in text and "metadata" not in text
    asleep = box.program.parent / "asleep"
    asleep.touch()
    assert "placement" not in server.status(box.data)
    server.ask(box.note()["port"], "/wake")
    asleep.unlink()
    wait(lambda: server.status(box.data).get("placement", {}).get("kind") == "gpu")
    now = server.status(box.data)["placement"]
    assert now["devices"] == [{"device": "MTL0", "backend": "Metal", "free": 10 * local.GB}]
    assert now["short"] is False
    box.fake(messages=[BUFFER])
    server.stop(box.data)
    box.ensure()
    assert server.status(box.data)["placement"] == {"kind": "unknown"}
