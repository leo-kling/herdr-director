"""Tests of mods/director/local/catalog.py: computers of each size, stand-in model servers and small GGUF files."""
import io
import json
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "mods/director"))
import local  # noqa: E402  pylint: disable=wrong-import-position
import runtimes  # noqa: E402  pylint: disable=wrong-import-position
from local import catalog  # noqa: E402  pylint: disable=wrong-import-position

LIST = {"version": 1, "checked": "2026-12-26", "models": [
    {"id": name, "title": title, "source": "list", "files": [{"name": "a.gguf", "size": size}], "memory": {"65536": large, "32768": small}, "recommend_from": start}
    for name, title, size, large, small, start in (
        ("nine", "Nine 9B", 5841049120, 7900000000, 7300000000, 16), ("big", "Big 35B", 20542732576, 22400000000, 22000000000, 32),
        ("huge", "Huge 35B", 32897838496, 35500000000, 35000000000, 64), ("twelve", "Twelve 12B", 6975879296, 8900000000, 8600000000, None),
        ("four", "Four 4B", 3032091584, 5000000000, 4400000000, None))]}


def computer(memory, disk=10 ** 12):
    return {"system": "macos-arm64", "chip": "Apple M2", "memory": int(memory * local.GB), "available": local.GB, "disk": disk}


def choose(memory, disk=10 ** 12, today="2026-12-26", have=None):
    found = catalog.choose(computer(memory, disk), LIST, today, have or {})
    return SimpleNamespace(**{**found, "models": {m["id"]: m for m in found["models"]}})


# ---------------------------------------------------------------- this computer


def test_this_computer(tmp_path):
    try:
        here = catalog.computer(tmp_path / "not/yet")
    except local.CannotRun:
        pytest.skip("llama.cpp has no build for this computer")
    assert here["system"] == runtimes.machine()
    assert here["chip"] and here["memory"] > local.GB and 0 < here["available"] <= here["memory"] and here["disk"] > 0


def sysctl(monkeypatch, text):
    monkeypatch.setattr(runtimes, "machine", lambda: "macos-arm64")
    monkeypatch.setattr(catalog.subprocess, "run", lambda *args, **more: subprocess.CompletedProcess(args, 0, text, ""))


def test_a_mac(monkeypatch, tmp_path):
    sysctl(monkeypatch, "machdep.cpu.brand_string: Apple M4 Pro\nhw.memsize: 25769803776\nkern.memorystatus_level: 40\nkern.osproductversion: 13.3\n")
    here = catalog.computer(tmp_path)
    assert (here["chip"], here["memory"], here["available"]) == ("Apple M4 Pro", 24 * local.GB, 24 * local.GB * 40 // 100)


@pytest.mark.parametrize("version", ["12.7.6", "13.2.1"])
def test_an_old_macos(monkeypatch, tmp_path, version):
    sysctl(monkeypatch, f"hw.memsize: 17179869184\nkern.osproductversion: {version}\n")
    with pytest.raises(local.CannotRun, match="needs macOS 13.3 or later"):
        catalog.computer(tmp_path)


def test_a_computer_that_does_not_say_its_memory(monkeypatch, tmp_path):
    sysctl(monkeypatch, "")
    with pytest.raises(local.CannotRun, match="does not say how much memory"):
        catalog.computer(tmp_path)


@pytest.mark.parametrize("system", ["linux-x64-musl", "linux-arm64-musl", "linux-riscv64"])
def test_a_computer_without_llama_cpp(monkeypatch, tmp_path, system):
    monkeypatch.setattr(runtimes, "machine", lambda: system)
    with pytest.raises(local.CannotRun, match="needs a Mac with an Apple chip"):
        catalog.computer(tmp_path)


@pytest.mark.parametrize("reply, message", [
    ("1", "Python.*Rosetta.*arm64"), ("0", "needs a Mac with an Apple chip"), ("", "needs a Mac with an Apple chip"),
])
def test_an_intel_python_checks_for_an_apple_chip(monkeypatch, tmp_path, reply, message):
    monkeypatch.setattr(runtimes, "machine", lambda: "macos-x64")

    def hardware(args, **kwargs):
        assert args == ["/usr/sbin/sysctl", "-n", "hw.optional.arm64"]
        if not reply:
            raise OSError("no sysctl")
        return subprocess.CompletedProcess(args, 0, reply + "\n")

    monkeypatch.setattr(subprocess, "run", hardware)
    with pytest.raises(local.CannotRun, match=message):
        catalog.computer(tmp_path)
    if reply == "1":
        with pytest.raises(runtimes.CannotRun, match=message):
            runtimes.spec("llama.cpp")
        assert runtimes.machine() == "macos-x64"


def test_linux(monkeypatch, tmp_path):
    files = {"/proc/meminfo": "MemTotal:       16282192 kB\nMemFree: 1 kB\nMemAvailable:    9000000 kB\n",
             "/proc/cpuinfo": "processor\t: 0\nmodel name\t: AMD Ryzen 7\n\nprocessor\t: 1\nmodel name\t: other\n"}
    monkeypatch.setattr(runtimes, "machine", lambda: "linux-x64")
    monkeypatch.setattr(catalog, "open", lambda name, **_: io.StringIO(files[name]), raising=False)
    monkeypatch.setattr(catalog.shutil, "disk_usage", lambda path: SimpleNamespace(free=10**12))  # Fedora's /tmp is in memory, and small
    here = catalog.computer(tmp_path)
    assert (here["system"], here["chip"], here["memory"], here["available"]) == ("linux-x64", "AMD Ryzen 7", 16282192 * 1024, 9000000 * 1024)
    assert catalog.choose(here, LIST, "2026-12-26", {})["recommended"] == "nine", "it was sold with 16 GB"


# ---------------------------------------------------------------- what fits


@pytest.mark.parametrize("memory, best, fits", [
    (8, None, {"nine": "memory", "big": "memory", "huge": "memory", "twelve": "memory", "four": "try"}),
    (16, "nine", {"nine": "yes", "big": "memory", "huge": "memory", "twelve": "yes", "four": "yes"}),
    (24, "nine", {"nine": "yes", "big": "try", "huge": "memory", "twelve": "yes", "four": "yes"}),
    (32, "big", {"nine": "yes", "big": "yes", "huge": "memory", "twelve": "yes", "four": "yes"}),
    (64, "huge", {"nine": "yes", "big": "yes", "huge": "yes", "twelve": "yes", "four": "yes"})])
def test_each_size_of_memory(memory, best, fits):
    found = choose(memory)
    assert found.recommended == best
    assert {name: m["fit"] for name, m in found.models.items()} == fits
    for m in found.models.values():
        assert (m["why"] is None) == (m["fit"] == "yes")
        assert (m["context"] is None) == (m["fit"] == "memory")
    if best:
        assert found.reason == f"This computer has {memory} GB of memory. {found.models[best]['title']} fits and leaves room for your other apps."


def test_the_real_list_has_a_model_for_each_size():
    found = [catalog.choose(computer(memory), local.listed(), "2026-12-26", {})["recommended"] for memory in (8, 16, 24, 32, 64)]
    assert found[0] is None and all(found[1:])


def test_8_gb_is_told_not_to():
    assert choose(8).reason == ("This computer has 8 GB of memory. A model that can code would leave almost nothing for your other apps. "
                                "We do not recommend it. Use an agent with a plan instead.")
    assert choose(8).models["four"]["why"] == "Needs 10.1 GB of memory: 4.1 for the model and 6 for your other apps. This computer has 8."


def test_a_shorter_context_when_only_that_fits():
    model = LIST["models"][0]
    room = (7300000000 + local.KEEP_MEMORY) / local.GB + 0.01
    assert catalog.fits(computer(room), model) == {"fit": "yes", "context": 32768, "why": None}
    assert catalog.fits(computer(room - 0.1), model)["fit"] == "try"
    assert catalog.fits(computer(room - 0.1), model)["context"] == 65536


def test_a_full_disk():
    found = choose(16, disk=9 * 10 ** 9)
    needs = "Needs 15.8 GB free: 5.8 for the model and 10 for your computer. You have 9."
    assert {k: found.models["nine"][k] for k in ("fit", "context", "why")} == {"fit": "disk", "context": 65536, "why": needs}
    assert found.recommended is None
    assert found.reason == f"There is not enough free disk space. {needs}"


def test_a_disk_with_room_for_a_smaller_one():
    assert choose(32, disk=17 * 10 ** 9).recommended == "nine"


def test_what_is_already_downloaded_does_not_count():
    assert choose(16, disk=13 * 10 ** 9, have={"nine": 2841049120}).recommended == "nine"
    assert choose(16, disk=11 * 10 ** 9, have={"nine": 2841049120}).models["nine"]["why"] == (
        "Needs 13 GB free: 3 for the rest of the model and 10 for your computer. You have 11.")
    assert choose(16, disk=0, have={"nine": 5841049120}).recommended == "nine"


def test_an_old_list():
    assert not choose(16, today="2027-03-26").old  # 90 days
    assert choose(16, today="2027-03-27").old
    assert not choose(16, today="2026-12-01").old
    assert choose(16).checked == "2026-12-26"


# ---------------------------------------------------------------- the servers already here


class Server:
    """pages: {path: an object, an HTTP code, or bytes}. asked: (method, path) of each request."""

    def __init__(self, pages):
        self.pages, self.asked, self.wait = pages, [], 0
        made = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                made.asked.append((self.command, self.path))
                time.sleep(made.wait)
                page = made.pages.get(self.path, 404)
                code = page if isinstance(page, int) else 200
                body = page if isinstance(page, bytes) else json.dumps(page).encode()
                self.send_response(302 if code == 302 else code)
                if code == 302:
                    self.send_header("Location", "/elsewhere")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_POST = do_PUT = do_DELETE = do_GET

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .02}, daemon=True).start()
        self.port = self.server.server_port
        self.url = f"http://127.0.0.1:{self.port}/v1"


@pytest.fixture
def serve(monkeypatch):
    """Start a stand-in, in the place of `kind` for found(). The others have nothing at their port."""
    monkeypatch.setenv("http_proxy", "http://127.0.0.1:9")
    made = []
    ports = {kind: (title, 9) for kind, (title, _) in catalog.SERVERS.items()}
    monkeypatch.setattr(catalog, "SERVERS", ports)

    def start(pages, kind=None):
        made.append(Server(pages))
        if kind:
            ports[kind] = (ports[kind][0], made[-1].port)
        return made[-1]
    yield start
    for one in made:
        one.server.shutdown()
        one.server.server_close()


def ollama(context, name="mimo:9b", family="qwen35"):
    """As Ollama 0.40.26 answers. Without a context, the model is not loaded."""
    model = {"name": name, "model": name, "size": 6203648244, "details": {"format": "gguf", "family": family}}
    cloud = {"name": "gpt-oss:120b-cloud", "remote_model": "gpt-oss:120b", "remote_host": "https://ollama.com:443", "details": {}}
    return {"/api/tags": {"models": [model, cloud]}, "/api/ps": {"models": [{**model, "context_length": context}] if context else []},
            "/v1/models": {"object": "list", "data": [{"id": m, "object": "model", "owned_by": "library"} for m in (name, "gpt-oss:120b-cloud")]}}


def lmstudio(*contexts):
    """As its documentation says."""
    return {"/api/v1/models": {"models": [
        {"type": "llm", "key": "qwen/nine", "loaded_instances": [{"id": f"qwen/nine:{n}", "config": {"context_length": c}} for n, c in enumerate(contexts)],
         "max_context_length": 262144}, {"type": "embedding", "key": "nomic", "loaded_instances": []}]},
        "/v1/models": {"object": "list", "data": [{"id": m, "object": "model", "owned_by": "organization_owner"} for m in ("qwen/nine", "nomic")]}}


def llama(context, *names):
    """As llama.cpp build 13710 answers."""
    names = names or ("local",)
    return {"/v1/models": {"models": [], "object": "list", "data": [{"id": n, "object": "model", "owned_by": "llamacpp"} for n in names]},
            "/props": {"default_generation_settings": {"params": {}, "n_ctx": context}, "is_sleeping": False}}


def test_no_server(serve):
    assert catalog.found() == []


def test_the_three_servers_at_the_same_time(serve):
    all_three = [serve(ollama(65536, family="gemma4"), "ollama"), serve(lmstudio(40000), "lmstudio"), serve(llama(65536), "llama")]
    for one in all_three:
        one.wait = 0.3
    start = time.monotonic()
    found = catalog.found(2)
    assert time.monotonic() - start < 1.2
    assert found == [
        {"kind": "ollama", "title": "Ollama", "url": all_three[0].url, "models": [{"name": "mimo:9b", "context": 65536, "problem": None}]},
        {"kind": "lmstudio", "title": "LM Studio", "url": all_three[1].url, "models": [{"name": "qwen/nine", "context": 40000, "problem": None}]},
        {"kind": "llama", "title": "Llama app", "url": all_three[2].url, "models": [{"name": "local", "context": 65536, "problem": None}]}]
    asked = [each for one in all_three for each in one.asked]
    assert {method for method, _ in asked} == {"GET"}
    assert {path for _, path in asked} == {"/api/tags", "/api/ps", "/api/v1/models", "/v1/models", "/props"}


def problem(serve, kind, pages):
    serve(pages, kind)
    return catalog.found()[0]["models"][0]


def test_ollama_at_4096_tokens(serve):
    assert problem(serve, "ollama", ollama(4096)) == {
        "name": "mimo:9b", "context": 4096,
        "problem": "Ollama gives this model 4,096 tokens and an agent needs 32,768, so raise the context length in its settings."}


def test_ollama_with_a_model_that_is_not_loaded(serve):
    row = problem(serve, "ollama", ollama(None))
    assert row["context"] is None
    assert "4,096 tokens by default on small computers" in row["problem"] and "lose tool calls" in row["problem"]


@pytest.mark.parametrize("shown, version, memory, context", [
    ({"serving_context_length": 40000}, "0.40.26", 16, 40000), ({"serving_context_length": 8192}, "0.40.26", 64, 8192), ({}, "0.40.26", 16, 4096),
    ({}, "0.40.26", 32, None), ({}, "0.40.10", 16, None), (404, "0.40.26", 16, None), ({}, "?", 16, None)])
def test_ollama_says_the_context_before_the_model_is_loaded(serve, monkeypatch, shown, version, memory, context):
    monkeypatch.setattr(catalog.runtimes, "machine", lambda: "macos-arm64")
    monkeypatch.setattr(catalog, "mac", lambda: ("Apple M2", memory * local.GB, 0))
    one = serve({**ollama(None, family="gemma4"), "/api/show": shown, "/api/version": {"version": version}}, "ollama")
    row, = catalog.found(4)[0]["models"]
    assert row["context"] == context and ("POST", "/api/show") in one.asked
    assert {path for method, path in one.asked if method == "POST"} == {"/api/show"}
    if context and context < 32768:
        assert f"{context:,} tokens" in row["problem"] and "raise the context length" in row["problem"]
        with pytest.raises(local.Invalid, match=f"{context:,} tokens"):
            catalog.look(one.url, "mimo:9b")
    else:
        assert catalog.look(one.url, "mimo:9b")["context"] == (context or 32768)


def test_ollama_with_a_long_list_is_not_left_out(serve):
    pages = ollama(None)
    pages["/api/tags"]["models"] = [{**pages["/api/tags"]["models"][0], "name": f"m{n}"} for n in range(40)]
    one = serve(pages, "ollama")
    one.wait = 0.05
    assert len(catalog.found(1)[0]["models"]) == 40


def test_ollama_with_a_model_whose_tool_calls_get_lost(serve):
    assert problem(serve, "ollama", ollama(65536))["problem"] == "Ollama can lose tool calls of this model, so an agent may stop before the end."


def test_lm_studio_with_a_short_context_or_none(serve):
    assert "load it again with a longer context" in problem(serve, "lmstudio", lmstudio(65536, 4096))["problem"]
    assert problem(serve, "lmstudio", lmstudio()) == {"name": "qwen/nine", "context": None, "problem": None}


def test_a_llama_app_with_several_models_does_not_say_their_context(serve):
    serve(llama(0, "one", "two"), "llama")
    assert catalog.found()[0]["models"] == [{"name": n, "context": None, "problem": None} for n in ("one", "two")]


@pytest.mark.parametrize("pages", [{}, {"/api/tags": b"<html>", "/api/ps": b"<html>"}, {"/api/tags": [], "/api/ps": []}, {"/api/ps": {"models": 5}},
                                   {"/api/tags": 302, "/api/ps": 302}, {"/api/tags": 401, "/api/ps": 401}, {"/api/tags": b"[" * 100000, "/api/ps": b"[" * 100000}])
def test_another_program_at_the_same_port(serve, pages):
    one = serve({**pages, "/elsewhere": {"models": []}}, "ollama")
    assert catalog.found() == []
    assert ("GET", "/elsewhere") not in one.asked


def test_a_server_that_does_not_answer_in_time(serve):
    serve(ollama(65536), "ollama").wait = 3
    serve(lmstudio(), "lmstudio")
    start = time.monotonic()
    assert [one["kind"] for one in catalog.found(0.4)] == ["lmstudio"]
    assert time.monotonic() - start < 1


@pytest.mark.parametrize("pages, name, answer", [
    (ollama(40000), "mimo:9b", ("ollama", "mimo:9b", 40000)), (ollama(None, "mimo:latest"), "mimo", ("ollama", "mimo:latest", 32768)),
    (lmstudio(65536), "qwen/nine", ("lmstudio", "qwen/nine", 65536)), (llama(65536), "local", ("llama", "local", 65536)),
    ({"/v1/models": {"data": [{"id": "m"}]}}, "m", ("other", "m", 32768))])
def test_look(serve, pages, name, answer):
    one = serve(pages)
    for url in (one.url, one.url + "/", one.url[:-3]):
        found = catalog.look(url, name)
        assert found["url"] == one.url
        assert (found["kind"], found["model"], found["context"]) == answer
    assert {path for method, path in one.asked if method != "GET"} <= {"/api/show"}


def test_look_refuses_a_short_context(serve):
    for pages, name in ((ollama(4096), "mimo:9b"), (lmstudio(4096), "qwen/nine"), (llama(4096), "local")):
        with pytest.raises(local.Invalid, match="4,096 tokens and an agent needs 32,768"):
            catalog.look(serve(pages).url, name)


def test_look_refuses_a_key(serve):
    for pages in ({"/v1/models": 401}, {**llama(65536), "/props": 401}, {**lmstudio(65536), "/api/v1/models": 403}):
        with pytest.raises(local.Invalid, match="asks for a key"):
            catalog.look(serve(pages).url, "local")


def test_look_says_what_is_there(serve):
    one = serve(ollama(65536))
    with pytest.raises(ValueError, match="no model other on this computer. It has mimo:9b"):
        catalog.look(one.url, "other")
    with pytest.raises(ValueError, match="no model gpt-oss:120b-cloud on this computer"):
        catalog.look(one.url, "gpt-oss:120b-cloud")  # it would send the code to Ollama's servers
    with pytest.raises(ValueError, match="Nothing answers at http://127.0.0.1:9. Start your model server"):
        catalog.look("http://127.0.0.1:9/v1", "x")


@pytest.mark.parametrize("name", ["sample:cloud", "sample:9b-cloud"])
def test_look_refuses_a_cloud_name_when_tags_are_unavailable(serve, name):
    one = serve({"/v1/models": {"data": [{"id": name}, {"id": "local"}]}, "/api/tags": 503})
    with pytest.raises(ValueError, match="It has local"):
        catalog.look(one.url, name)


def test_look_does_not_follow_a_redirect(serve):
    one = serve({"/v1/models": 302, "/elsewhere": {"data": [{"id": "m"}]}})
    with pytest.raises(ValueError, match="not a model server"):
        catalog.look(one.url, "m")
    assert ("GET", "/elsewhere") not in one.asked


@pytest.mark.parametrize("url", ["https://127.0.0.1:1/v1", "http://192.168.1.5:11434/v1", "http://example.com/v1", "http://127.0.0.1.example.com/v1",
                                 "http://localhost@example.com/v1", "http://me:pass@127.0.0.1/v1", "http://0.0.0.0:1/v1", "http://127.0.0.1:99999/v1",
                                 "http://127.0.0.1:1/api", "http://127.0.0.1:1/v1?a=b", "127.0.0.1:11434", "http://[::1", "file:///etc/hosts", ""])
def test_look_refuses_an_address_that_is_not_on_this_computer(url):
    with pytest.raises(local.Invalid, match="Only a server on this computer"):
        catalog.look(url, "m")


def test_the_addresses_of_this_computer():
    assert [catalog.loopback(url) for url in ("http://LOCALHOST:5/v1", "http://[::1]:5", "http://127.0.0.1/v1/")] == [
        "http://localhost:5", "http://[::1]:5", "http://127.0.0.1"]


# ---------------------------------------------------------------- a file of the user


def gguf(path, version=3, magic=b"GGUF", **values):
    """A header with these values, `__` for a dot, then a little data."""
    def pack(value):
        if isinstance(value, bool):
            return 7, struct.pack("<?", value)
        if isinstance(value, int):
            return 4, struct.pack("<I", value)
        if isinstance(value, float):
            return 6, struct.pack("<f", value)
        if isinstance(value, str):
            return 8, struct.pack("<Q", len(value.encode())) + value.encode()
        packed = [pack(v) for v in value]
        return 9, struct.pack("<IQ", packed[0][0], len(packed)) + b"".join(body for _, body in packed)
    out = magic + struct.pack("<IQQ", version, 0, len(values))
    for name, value in values.items():
        kind, body = pack(value)
        out += pack(name.replace("__", "."))[1] + struct.pack("<I", kind) + body
    path.write_bytes(out + bytes(1000))
    return path


NINE = {"general__architecture": "qwen35", "general__name": "Nine  9B", "qwen35__block_count": 32, "qwen35__context_length": 262144,
        "qwen35__embedding_length": 4096, "qwen35__attention__head_count": 16, "qwen35__attention__head_count_kv": 4, "qwen35__attention__key_length": 256,
        "qwen35__attention__value_length": 256, "qwen35__attention__recurrent_layers": [n % 4 != 3 for n in range(32)],
        "tokenizer__tokens": ["word"] * 20000, "tokenizer__scores": [0.5] * 20000, "tokenizer__long": "x" * 5000}
PLAIN = {"general__architecture": "llama", "llama__block_count": 10, "llama__embedding_length": 1024, "llama__attention__head_count": 8}


def context_of(path, tokens=65536):
    """The memory of a file without the file itself and what the server needs."""
    row = catalog.from_file(path)
    return row["memory"][str(tokens)] - path.stat().st_size - 10 ** 9


def test_a_file_of_the_user(tmp_path):
    path = gguf(tmp_path / "nine.gguf", **NINE)
    before = path.read_bytes()
    row = catalog.from_file(path)
    size = len(before)
    one = 8 * 4 * 512 * 34 // 32  # 8 layers of 32 keep the context
    assert row == {"id": "file", "title": "Nine 9B", "source": "file", "path": str(path), "files": [{"name": "nine.gguf", "size": size}],
                   "memory": {"65536": size + one * 65536 + 10 ** 9, "32768": size + one * 32768 + 10 ** 9}}
    assert path.read_bytes() == before
    assert catalog.fits(computer(16, disk=0), row) == {"fit": "yes", "context": 65536, "why": None}, "nothing to download"


def test_what_the_context_takes(tmp_path):
    every = 10 * 8 * 256 * 65536 * 34 // 32
    assert context_of(gguf(tmp_path / "a.gguf", **PLAIN)) == every
    assert context_of(gguf(tmp_path / "b.gguf", **PLAIN, llama__attention__head_count_kv=2)) == every // 4
    assert context_of(gguf(tmp_path / "c.gguf", **PLAIN, llama__attention__head_count_kv=[8, 0] * 5)) == every // 2
    assert context_of(gguf(tmp_path / "d.gguf", **PLAIN, llama__full_attention_interval=5)) == every // 5
    slides = context_of(gguf(tmp_path / "e.gguf", **PLAIN, llama__attention__sliding_window=1024, llama__attention__sliding_window_pattern=[True, False] * 5))
    assert every // 2 < slides < every * 0.6


def test_a_link_and_a_file_without_a_name(tmp_path):
    gguf(tmp_path / "real.gguf", **PLAIN)
    (tmp_path / "link.gguf").symlink_to(tmp_path / "real.gguf")
    row = catalog.from_file(tmp_path / "link.gguf")
    assert (row["title"], row["path"]) == ("link", str(tmp_path / "link.gguf"))


def test_a_model_made_for_a_shorter_context(tmp_path):
    row = catalog.from_file(gguf(tmp_path / "a.gguf", **PLAIN, llama__context_length=40960))
    assert set(row["memory"]) == {"32768"}
    assert catalog.fits(computer(64), row)["context"] == 32768
    with pytest.raises(local.Invalid, match="made for 8,192 tokens and an agent needs 32,768"):
        catalog.from_file(gguf(tmp_path / "b.gguf", **PLAIN, llama__context_length=8192))


def test_a_model_in_several_files(tmp_path):
    first = gguf(tmp_path / "m-00001-of-00002.gguf", **PLAIN, split__no=0, split__count=2)
    with pytest.raises(local.Invalid, match="m-00002-of-00002.gguf is missing"):
        catalog.from_file(first)
    second = gguf(tmp_path / "m-00002-of-00002.gguf", split__no=1, split__count=2)
    row = catalog.from_file(first)
    assert [f["name"] for f in row["files"]] == [first.name, second.name]
    assert row["memory"]["65536"] > first.stat().st_size + second.stat().st_size + 10 ** 9
    for part in (second, gguf(tmp_path / "renamed.gguf", split__no=1, split__count=2)):
        with pytest.raises(local.Invalid, match="not the first part"):
            catalog.from_file(part)
    with pytest.raises(local.Invalid, match="names of the parts were changed"):
        catalog.from_file(gguf(tmp_path / "other.gguf", **PLAIN, split__no=0, split__count=2))


def test_what_is_not_a_model(tmp_path):
    (tmp_path / "text.gguf").write_text("Hello, I am not a model at all")
    (tmp_path / "empty.gguf").touch()
    whole = gguf(tmp_path / "whole.gguf", **NINE).read_bytes()
    (tmp_path / "cut.gguf").write_bytes(whole[:3000])
    (tmp_path / "liar.gguf").write_bytes(whole[:24] + struct.pack("<Q", 1 << 60) + whole[32:])
    (tmp_path / "count.gguf").write_bytes(whole[:16] + struct.pack("<Q", 1 << 60) + whole[24:])
    for name, why in (("text.gguf", "not a model file"), ("empty.gguf", "not a model file"), ("cut.gguf", "damaged"), ("liar.gguf", "damaged"),
                      ("count.gguf", "damaged"), ("absent.gguf", "There is no file"), (".", "is not a file")):
        with pytest.raises(local.Invalid, match=why):
            catalog.from_file(tmp_path / name)
    with pytest.raises(local.Invalid, match="whole path"):
        catalog.from_file(Path("whole.gguf"))
    with pytest.raises(local.Invalid, match="cannot read this kind"):
        catalog.from_file(gguf(tmp_path / "v9.gguf", version=9, **PLAIN))
    for more in ({"general__type": "adapter"}, {"general__type": "mmproj"}):
        with pytest.raises(local.Invalid, match="not a whole model"):
            catalog.from_file(gguf(tmp_path / "part.gguf", **PLAIN, **more))
    with pytest.raises(local.Invalid, match="does not say how much memory"):
        catalog.from_file(gguf(tmp_path / "poor.gguf", general__architecture="llama", llama__block_count=3))
