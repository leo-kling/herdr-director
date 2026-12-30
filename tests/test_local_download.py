"""Tests of mods/director/local/download.py against a web server on this computer that cuts, lies and stops."""
import errno
import hashlib
import json
import os
import shutil
import sys
import threading
import time
import tracemalloc
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mods/director"))
sys.path.insert(0, str(Path(__file__).resolve().parent / "acp"))
import local  # noqa: E402  pylint: disable=wrong-import-position
from local import download  # noqa: E402  pylint: disable=wrong-import-position
from registry import Registry  # noqa: E402  pylint: disable=wrong-import-position

BODY = bytes(range(256)) * 12000  # 3 MB
KEPT = "The download stopped at 0.0 of 0.0 GB. What you have is kept."


class Web:
    """Serves BODY on every path. `asked` has the Range of each request, the other fields change the next answers."""

    def __init__(self):
        self.body, self.asked, self.agents = BODY, [], []
        self.cuts = []  # for each of the next requests, the bytes to send before the connection is cut
        self.ranges, self.length, self.code = True, True, 200
        self.hold = None  # an event: the answer stops half way until it is set
        self.trickle = True  # let a client close the connection before its buffers fill
        self.gone = threading.Event()  # the client closed the connection
        web = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                web.answer(self)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .02}, daemon=True).start()

    def answer(self, request):
        asked = request.headers.get("Range")
        self.asked.append(asked)
        self.agents.append(dict(request.headers))
        if self.code != 200:
            request.send_error(self.code)
            return
        start = int(asked[6:-1]) if asked and self.ranges else 0
        body = self.body[start:]
        request.send_response(206 if start else 200)
        if start:
            request.send_header("Content-Range", f"bytes {start}-{len(self.body) - 1}/{len(self.body)}")
        if self.length:
            request.send_header("Content-Length", str(len(body)))
        request.end_headers()
        if self.cuts:
            body = body[:self.cuts.pop(0)]
        try:
            half = len(body) // 2 if self.hold else len(body)
            request.wfile.write(body[:half])
            if self.hold:
                self.hold.wait(20)
                if not self.trickle:
                    request.wfile.write(body[half:])
                    return
                for at in range(half, len(body), 1000):
                    request.wfile.write(body[at:at + 1000])
                    self.gone.wait(.01)  # not all at once: it would fit in the system's buffers before the client can close
        except OSError:
            self.gone.set()


@pytest.fixture
def web():
    made = Web()
    yield made
    if made.hold:
        made.hold.set()
    made.server.shutdown()
    made.server.server_close()


@pytest.fixture
def here(web, tmp_path, monkeypatch):
    """A data folder, a model of one file, and no real wait between two tries."""
    for name in ("http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(download, "WAITS", (0.01, 0.02, 0.03))
    monkeypatch.setattr(local, "address", lambda model, name: f"http://127.0.0.1:{web.server.server_port}/{name}")
    disk = SimpleNamespace(free=10 ** 12)
    monkeypatch.setattr(download.shutil, "disk_usage", lambda path: disk)
    made = SimpleNamespace(data=tmp_path / "data", model=model("one"), shown=[], disk=disk)
    made.folder = local.model_folder(made.data, made.model)
    made.part = made.folder / "a.gguf.part"
    made.fetch = lambda show=made.shown.append: download.fetch(made.data, made.model, show)
    return made


def model(name, *files, revision="a" * 40):
    files = files or ("a.gguf",)
    return {"id": name, "source": "list", "revision": revision,
            "files": [{"name": f, "size": len(BODY), "sha256": hashlib.sha256(BODY).hexdigest()} for f in files]}


def begin(here, size):
    """What an earlier download left."""
    here.folder.mkdir(parents=True)
    here.part.write_bytes(BODY[:size])


def test_a_model_comes_whole_and_private(here, web):
    assert download.have(here.data, here.model) == 0
    here.fetch()
    assert (here.folder / "a.gguf").read_bytes() == BODY
    assert not here.part.exists()
    assert download.have(here.data, here.model) == len(BODY)
    assert (here.folder / "a.gguf").stat().st_mode & 0o777 == 0o600
    assert all(p.stat().st_mode & 0o777 == 0o700 for p in (here.folder, here.folder.parent, local.home(here.data)))
    assert here.shown[0]["done"] == 0
    assert here.shown[-1]["done"] == here.shown[-1]["total"] == len(BODY)
    sent = web.agents[0]
    assert sent["User-Agent"] == "Director"
    assert not {"Cookie", "Authorization", "Range"} & set(sent)
    here.fetch()
    assert len(web.asked) == 1, "nothing is asked again"


def test_every_file_of_a_model_comes_and_a_finished_one_stays(here, web):
    here.model = model("one", "a.gguf", "b.gguf", "c.gguf")
    here.folder.mkdir(parents=True)
    (here.folder / "a.gguf").write_bytes(BODY)
    (here.folder / "b.gguf.part").write_bytes(BODY[:500])
    assert download.have(here.data, here.model) == len(BODY) + 500
    here.fetch()
    assert web.asked == ["bytes=500-", None]
    assert sorted(p.name for p in here.folder.iterdir()) == ["a.gguf", "b.gguf", "c.gguf"]
    assert here.shown[-1] == {"done": 3 * len(BODY), "total": 3 * len(BODY), "rate": here.shown[-1]["rate"]}


def test_a_cut_goes_on_from_what_came(here, web):
    half = len(BODY) // 2
    web.cuts = [half]
    here.fetch()
    assert web.asked == [None, f"bytes={half}-"]
    assert (here.folder / "a.gguf").read_bytes() == BODY


@pytest.mark.parametrize("length", [True, False])
def test_after_four_cuts_it_stops_and_keeps_what_came(here, web, length):
    web.length, web.cuts = length, [1000, 1000, 1000, 1000]
    with pytest.raises(ValueError) as stopped:
        here.fetch()
    assert str(stopped.value) == KEPT
    assert len(web.asked) == 4
    assert here.part.read_bytes() == BODY[:4000]
    assert download.have(here.data, here.model) == 4000
    here.fetch()
    assert web.asked[-1] == "bytes=4000-"
    assert (here.folder / "a.gguf").read_bytes() == BODY


def test_the_tries_start_again_after_a_try_that_brought_much(here, web, monkeypatch):
    monkeypatch.setattr(download, "PROGRESS", 100000)
    web.cuts = [100000] * 8
    here.fetch()
    assert len(web.asked) == 9


def test_the_sentence_says_how_much_came(here, web):
    here.model["files"][0]["size"] = 5841049120
    begin(here, 0)
    os.truncate(here.part, 2100000000)  # a file with a hole: it takes no place
    web.code = 503
    with pytest.raises(ValueError, match=r"^The download stopped at 2\.1 of 5\.8 GB\. What you have is kept\.$"):
        here.fetch()


def test_a_server_that_refuses_a_range_sends_all_again(here, web):
    begin(here, 5000)
    here.part.write_bytes(b"x" * 5000)
    web.ranges = False
    here.fetch()
    assert web.asked == ["bytes=5000-"]
    assert (here.folder / "a.gguf").read_bytes() == BODY


def test_a_part_that_is_already_whole_is_checked_without_a_request(here, web):
    begin(here, len(BODY))
    here.fetch()
    assert not web.asked
    assert (here.folder / "a.gguf").exists()


@pytest.mark.parametrize("kept", [0, 5000])
def test_a_wrong_file_is_deleted(here, web, kept):
    begin(here, kept)
    web.body = BODY[:-1] + b"x"
    with pytest.raises(ValueError, match="^The file is not the one we expected. It was deleted.$"):
        here.fetch()
    assert not list(here.folder.iterdir())
    web.body = BODY
    here.fetch()


def test_too_many_bytes(here, web):
    web.body, web.length = BODY + b"more", False
    with pytest.raises(ValueError, match="larger than the one we expected"):
        here.fetch()
    assert not list(here.folder.iterdir())


def test_another_length_is_refused_before_a_byte_is_written(here, web):
    begin(here, 5000)
    web.body = BODY + b"more"
    with pytest.raises(ValueError, match="did not send the file we expected. What you have is kept."):
        here.fetch()
    assert here.part.read_bytes() == BODY[:5000]


def test_a_missing_file_is_not_asked_again(here, web):
    web.code = 404
    with pytest.raises(ValueError, match=r"refused the download \(HTTP 404\)"):
        here.fetch()
    assert len(web.asked) == 1


def test_a_disk_too_small(here, web):
    here.disk.free = local.KEEP_DISK + len(BODY) - 1
    with pytest.raises(local.CannotRun, match=r"^Needs 10 GB free: 0 for the model and 10 for your computer\. You have 10\.$"):
        here.fetch()
    assert not web.asked and not local.home(here.data).exists()
    begin(here, 5000)  # what is already here does not count
    here.fetch()
    here.disk.free = 0
    here.fetch()


def test_the_disk_gets_full(here, monkeypatch):
    class Full:
        def __init__(self, file):
            self.file, self.left = file, 100000

        def __getattr__(self, name):
            return getattr(self.file, name)

        def __enter__(self):
            return self

        def __exit__(self, *_):
            self.file.close()

        def write(self, chunk):
            if not self.left:
                raise OSError(errno.ENOSPC, "No space left on device")
            wrote = self.file.write(chunk[:self.left])
            self.left -= wrote
            return wrote

    monkeypatch.setattr(download, "open", lambda path, mode, **more: Full(open(path, mode, **more)) if mode == "ab" else open(path, mode, **more), raising=False)
    with pytest.raises(ValueError) as stopped:
        here.fetch()
    assert str(stopped.value) == f"The disk is full. {KEPT}"
    assert here.part.read_bytes() == BODY[:100000]


def test_a_pause_keeps_what_came_closes_the_connection_and_goes_on(here, web):
    web.hold = threading.Event()

    def show(now):
        if now["done"] >= len(BODY) // 2:
            raise local.Stopped("Paused.")
    with pytest.raises(local.Stopped):
        here.fetch(show)
    kept = here.part.stat().st_size
    assert kept == len(BODY) // 2
    web.hold.set()
    assert web.gone.wait(5), "the connection is closed"
    assert here.part.stat().st_size == kept, "nothing is written after the pause"
    web.hold = None
    here.fetch()
    assert web.asked == [None, f"bytes={kept}-"]
    assert (here.folder / "a.gguf").read_bytes() == BODY


def test_a_pause_while_the_file_is_checked(here, monkeypatch):
    begin(here, len(BODY))
    ticks = iter(range(0, 10 ** 6))
    monkeypatch.setattr(download.time, "monotonic", lambda: next(ticks))
    calls = []

    def show(now):
        calls.append(now)
        if len(calls) == 2:
            raise local.Stopped("Paused.")
    with pytest.raises(local.Stopped):
        here.fetch(show)
    assert here.part.stat().st_size == len(BODY)


def test_progress_is_shown_when_nothing_comes(here, web):
    web.hold = threading.Event()
    web.trickle = False  # once progress is shown, finish the transfer at full speed
    times = []

    def show(now):
        times.append((time.monotonic(), now))
        if len(times) == 5:
            web.hold.set()
    here.fetch(show)
    assert max(b[0] - a[0] for a, b in zip(times, times[1:])) < 1
    assert times[3][1]["done"] == len(BODY) // 2
    assert times[3][1]["rate"] > 0


def test_a_long_silence_is_a_cut(here, web, monkeypatch):
    monkeypatch.setattr(download, "SILENCE", 0.3)
    monkeypatch.setattr(download, "WAITS", ())
    web.hold = threading.Event()
    with pytest.raises(ValueError, match="What you have is kept"):
        here.fetch()
    assert here.part.stat().st_size == len(BODY) // 2


def test_the_bytes_are_never_all_in_memory(here, web):
    web.body = BODY * 20  # 61 MB
    here.model["files"][0].update(size=len(web.body), sha256=hashlib.sha256(web.body).hexdigest())
    tracemalloc.start()
    try:
        here.fetch()
        most = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert most < 12 << 20


def test_a_link_in_place_of_the_part_is_not_followed(here, tmp_path):
    (tmp_path / "mine").write_text("mine")
    here.folder.mkdir(parents=True)
    here.part.symlink_to(tmp_path / "mine")
    with pytest.raises(OSError):
        here.fetch()
    assert (tmp_path / "mine").read_text() == "mine"


# ---------------------------------------------------------------- HTTPS


@pytest.fixture
def safe(here, tmp_path, monkeypatch):
    made = Registry(tmp_path)
    made.files["/a.gguf"] = BODY
    monkeypatch.setenv("SSL_CERT_FILE", str(made.cert))
    monkeypatch.setattr(local, "address", lambda model, name: f"{made.https}/start")
    yield made
    made.close()


def test_a_redirect_to_https_is_followed_with_the_range(here, safe):
    safe.moved["/start"] = f"{safe.https}/a.gguf"
    begin(here, 5000)
    here.fetch()
    assert (here.folder / "a.gguf").read_bytes() == BODY
    assert [(path, sent["Range"]) for path, sent in safe.hits] == [("/start", "bytes=5000-"), ("/a.gguf", "bytes=5000-")]


def test_a_redirect_to_http_is_refused(here, safe, web):
    safe.moved["/start"] = f"http://127.0.0.1:{web.server.server_port}/a.gguf"
    with pytest.raises(ValueError, match="an address that is not safe"):
        here.fetch()
    assert not web.asked
    assert len(safe.hits) == 1


def test_a_certificate_that_is_not_trusted(here, safe, monkeypatch):
    monkeypatch.delenv("SSL_CERT_FILE")
    with pytest.raises(ValueError, match="^The connection to localhost:[0-9]+ is not safe"):
        here.fetch()
    assert not safe.hits


# ---------------------------------------------------------------- removal


def test_remove_deletes_all_but_what_is_kept(here, tmp_path):
    others = [model("two"), model("one", revision="b" * 40)]
    here.fetch()
    for other in others:
        folder = local.model_folder(here.data, other)
        folder.mkdir()
        (folder / "a.gguf.part").write_bytes(b"x" * 700)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "mine.gguf").write_text("mine")
    (here.folder.parent / "link").symlink_to(outside)
    (local.model_folder(here.data, others[0]) / "link.gguf").symlink_to(outside / "mine.gguf")
    assert download.remove(here.data, [here.model, {"id": "file", "source": "file", "path": "/x"}]) == 1400
    assert [p.name for p in here.folder.parent.iterdir()] == [here.folder.name]
    assert download.remove(here.data, []) == len(BODY)
    assert not list(here.folder.parent.iterdir())
    assert (outside / "mine.gguf").read_text() == "mine"


def test_remove_with_nothing_there_or_a_link_in_place_of_the_folder(here, tmp_path):
    assert download.remove(here.data, []) == 0
    outside = tmp_path / "outside"
    (outside / "one").mkdir(parents=True)
    local.home(here.data).mkdir(parents=True)
    (local.home(here.data) / "models").symlink_to(outside)
    assert download.remove(here.data, []) == 0
    assert (outside / "one").is_dir()
    shutil.rmtree(outside)


# ---------------------------------------------------------------- the whole command


@pytest.fixture
def box(tmp_path, web):
    """director-local with the real catalog.py and download.py, a small model on the stand-in server, and no llama.cpp."""
    import test_local  # pylint: disable=import-outside-toplevel
    made = test_local.Local(tmp_path)
    mod = test_local.MOD
    for name in ("local/catalog.py", "local/download.py", "net.py"):
        shutil.copy(mod / name, made.mod / name)
    with open(made.mod / "runtimes.py", "a", encoding="utf-8") as out:
        out.write('def machine(): return "linux-x64"\n')
    with open(made.mod / "local/catalog.py", "a", encoding="utf-8") as out:
        out.write('SERVERS = {}\ndef linux(): return "A chip", 16 * local.GB, 8 * local.GB\n')
    with open(made.mod / "local/download.py", "a", encoding="utf-8") as out:
        out.write("WAITS = (0.01, 0.02, 0.03)\n")
    with open(made.mod / "local/__init__.py", "a", encoding="utf-8") as out:
        out.write(f'KEEP_DISK = 0\ndef address(model, name): return "http://127.0.0.1:{web.server.server_port}/" + name\n')
    listed = json.loads((mod / "local-models.json").read_text(encoding="utf-8"))
    listed["models"] = listed["models"][:1]
    listed["models"][0]["files"] = model("one")["files"]
    (made.mod / "local-models.json").write_text(json.dumps(listed))
    return made


def test_models_plan_and_a_setup_that_is_paused(box, web):
    found = box.run("models")
    ident = found["recommended"]
    assert ident and found["models"][0]["fit"] == "yes" and found["found"] == []
    plan = box.run("plan")
    assert plan["model"]["context"] == 65536
    assert plan["items"][-1]["download"] == len(BODY)
    web.hold = threading.Event()
    box.run("setup", "--accept", plan["hash"])
    end = time.monotonic() + 15
    while not (box.run("status")["setup"] or {}).get("done") == len(BODY) // 2:
        assert time.monotonic() < end
        time.sleep(0.05)
    assert box.run("pause")["setup"]["state"] == "paused"
    after = box.run("plan")
    assert (after["hash"], after["items"][-1]["download"]) == (plan["hash"], len(BODY) - len(BODY) // 2)
    web.hold.set()
    web.hold = None
    now = box.run("resume", "--wait")
    assert (now["state"], now["model"]["id"], now["disk"]) == ("ready", ident, len(BODY))
    assert web.asked == [None, f"bytes={len(BODY) // 2}-"]


def test_a_cancelled_setup_leaves_nothing(box, web):
    web.cuts = [1000] * 4
    assert "What you have is kept" in box.setup(code=1)
    assert box.run("status")["disk"] == 4000
    now = box.run("cancel")
    assert (now["disk"], now["setup"]) == (0, None)
