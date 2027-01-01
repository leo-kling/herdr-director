"""Tests of bin/director-local, the list of models and the contract. The four modules and runtimes.py are stand-ins: no model, no request."""
import copy
import inspect
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MOD = ROOT / "mods/director"
sys.path.insert(0, str(MOD))
import local  # noqa: E402  pylint: disable=wrong-import-position
from local import catalog, download, server, trial  # noqa: E402  pylint: disable=wrong-import-position

LIST = json.loads((MOD / "local-models.json").read_text(encoding="utf-8"))
FIRST = LIST["models"][0]["id"]
OTHER = LIST["models"][1]["id"]

# Each stand-in reads fake.json, so that a test can change what happens, and notes its calls in calls.txt.
COMMON = '''
import json, time
from pathlib import Path
import local
BASE = Path(local.__file__).resolve().parents[1]
def fake(name, default=None):
    try: return json.loads((BASE / "fake.json").read_text()).get(name, default)
    except OSError: return default
def note(*what):
    with open(BASE / "calls.txt", "a") as f: f.write(" ".join(map(str, what)) + "\\n")
'''
STAND_INS = {
    "local/catalog.py": '''
def computer(data): return {"system": "macos-arm64", "chip": "Apple M2", "memory": 16 * local.GB, "available": 8 * local.GB, "disk": 10 ** 11}
def fits(here, model, have=0): return fake("fit", {"fit": "yes", "context": 65536, "why": None})
def choose(here, listed, today, have):
    return {"models": [{**m, **fits(here, m)} for m in listed["models"]], "recommended": fake("recommended", listed["models"][0]["id"]),
            "reason": "This computer has 16 GB.", "checked": listed["checked"], "old": False}
def found(timeout=1.0): return []
def look(url, name):
    if not fake("yours", True): raise ValueError("Nothing answers at this address.")
    return {"kind": "ollama", "url": url, "model": name, "context": 40000}
def from_file(path):
    return {"id": "file", "title": path.name, "source": "file", "path": str(path), "files": [{"name": path.name, "size": path.stat().st_size}], "memory": {}}
''',
    "local/download.py": '''
def have(data, model): return local.size(model) if (local.model_folder(data, model) / "done").exists() else 0
def fetch(data, model, show):
    note("fetch", model["id"])
    for n in range(fake("chunks", 1)):
        show({"done": n, "total": local.size(model), "rate": 1000})
        time.sleep(0.05)
    if fake("cut"): raise OSError("The download stopped at 2.1 of 5.8 GB. What you have is kept.")
    if fake("join"):
        (BASE / "fake.json").write_text(json.dumps({"users": ["Dev #2"]}))
    local.model_folder(data, model).mkdir(parents=True, exist_ok=True)
    (local.model_folder(data, model) / "done").write_text("x")
def remove(data, keep, only=None):
    note("remove, keep", *(m["id"] for m in keep))
    return 5
''',
    "local/server.py": '''
def ensure(data, watcher, user=None, wait=180):
    note("ensure", user, watcher[-1])
    if fake("dies"): raise RuntimeError("The local model stopped.")
    return {"url": "http://127.0.0.1:5/v1", "model": "local", "context": local.read(data)["context"], "key_file": str(local.home(data) / "key")}
def watch(data, program): note("watch", program)
def status(data): return {"placement": fake("placement"), "state": "ready", "memory": 7, "url": "http://127.0.0.1:5/v1", "problem": None}
def users(data): return fake("users", [])
def stop(data): note("stop")
LOCK, finish = "server.lock", stop
''',
    "local/trial.py": '''
def run(data, connection, show):
    note("trial", connection["model"])
    for n in range(fake("turns", 0)):
        show({"done": n, "total": 200})
        time.sleep(0.05)
    return {"ok": fake("passes", True), "seconds": 42.0, "read": 150, "write": 11, "problem": None if fake("passes", True) else "It was too slow."}
''',
    "runtimes.py": '''
class CannotRun(ValueError): pass
class Stopped(ValueError): pass
def plan(data, names):
    items = [] if (data / "tool").exists() else [{"name": "llama.cpp", "title": "llama.cpp", "version": "b1", "source": "github.com", "url": "https://x", "download": 18, "disk": 44}]
    if fake("no build"): raise CannotRun("There is no llama.cpp for this machine.")
    return {"hash": fake("tool", "t1"), "items": items, "download": 18, "disk": 44, "free": 10 ** 11}
def install(data, names, accepted, show=None):
    note("install", *names); show({"name": "llama.cpp", "done": 1, "total": 18}); (data / "tool").write_text("x")
def where(data, name="node"): return None
def use(data, name, user): note("use", name, user)
def release(data, user): note("release", user)
def listing(data): return [{"disk": 44}] if (data / "tool").exists() else []
def remove(data, only):
    note("remove", only)
    if fake("installing"): raise ValueError("An install is going on. Try again when it is done.")
    (data / "tool").unlink(missing_ok=True)
''',
}


class Local:
    """The real command in a copy of the mod where the other parts are stand-ins."""

    def __init__(self, tmp):
        self.mod, self.data = tmp / "mod", tmp / "data"
        for name in ("bin/director-local", "bin/director-ticket", "bin/director-issue", "cached.py", "local/__init__.py", "local-models.json"):
            (self.mod / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(MOD / name, self.mod / name)
        for name, body in STAND_INS.items():
            (self.mod / name).write_text(COMMON + body)

    def fake(self, **values):
        (self.mod / "fake.json").write_text(json.dumps(values))

    def run(self, *args, code=0):
        done = subprocess.run([sys.executable, str(self.mod / "bin/director-local"), "--data", str(self.data), "--json", *args],
                              capture_output=True, text=True, timeout=60, check=False)
        assert done.returncode == code, done.stderr
        return done.stderr if code else json.loads(done.stdout)

    def setup(self, *args, code=0):
        plan = self.run("plan", *args)
        return self.run("setup", *args, "--accept", plan["hash"], "--wait", code=code)

    def calls(self):
        path = self.mod / "calls.txt"
        return path.read_text().splitlines() if path.exists() else []


@pytest.fixture
def box(tmp_path):
    return Local(tmp_path)


def wait(check):
    end = time.monotonic() + 15
    while not check():
        assert time.monotonic() < end, "waited too long"
        time.sleep(0.05)


# ---------------------------------------------------------------- the list


def test_the_list_is_whole():
    listed = local.listed()
    assert [m["source"] for m in listed["models"]] == ["list"] * len(LIST["models"])
    first = listed["models"][0]
    assert local.address(first, first["files"][0]["name"]).startswith(f"https://huggingface.co/{first['repo']}/resolve/{first['revision']}/")


@pytest.mark.parametrize("change, said", [
    (lambda m: m.pop("revision"), "revision"), (lambda m: m.update(revision="main"), "revision"), (lambda m: m.pop("license"), "license"),
    (lambda m: m["files"][0].pop("sha256"), "sha256"), (lambda m: m["files"][0].pop("size"), "size"), (lambda m: m["files"][0].update(name="../x.gguf"), "plain name"),
    (lambda m: m.update(files=[]), "no file"), (lambda m: m.update(website="http://example.com"), "website"), (lambda m: m["memory"].pop("32768"), "memory"),
    (lambda m: m["memory"].update({"32768": 5}), "memory"), (lambda m: m.pop("tested"), "tested"), (lambda m: m.pop("made_by"), "made_by"),
    (lambda m: m.update(id="../x"), "not an id"), (lambda m: m.update(id=OTHER), "same id")])
def test_an_entry_that_misses_something_is_refused(tmp_path, change, said):
    wrong = copy.deepcopy(LIST)
    change(wrong["models"][0])
    (tmp_path / "list.json").write_text(json.dumps(wrong))
    with pytest.raises(ValueError, match=said):
        local.listed(tmp_path / "list.json")


# ---------------------------------------------------------------- the contract


def test_the_contract_and_the_functions_say_the_same():
    text = (ROOT / "CONTRACT.md").read_text(encoding="utf-8").partition("### Local models\n")[2].partition("### HTTPS certificates\n")[0]
    told = {}
    for module, name, args in re.findall(r"`(local|catalog|download|server|trial)\.(\w+)\(([^)]*)\)`", text):
        told.setdefault(f"{module}.{name}", [a.strip() for a in args.split(",") if a.strip()])
    assert len([full for full in told if not full.startswith("local.")]) == 15
    for full, args in told.items():
        module, _, name = full.partition(".")
        function = getattr({"local": local, "catalog": catalog, "download": download, "server": server, "trial": trial}[module], name)
        if args or module != "local":  # local.key() and the like are mentions
            assert args == list(inspect.signature(function).parameters), full


def test_every_command_is_in_the_contract():
    text = (ROOT / "CONTRACT.md").read_text(encoding="utf-8").partition("#### `director-local ")[2].partition("#### Shared functions")[0]
    shown = subprocess.run([sys.executable, str(MOD / "bin/director-local"), "--help"], capture_output=True, text=True, check=True).stdout
    names = re.findall(r"^    ([a-z]+)  ", shown, re.M)
    assert len(names) == 12
    for name in names:
        assert re.search(rf"`{name}[ `]", text), name


# ---------------------------------------------------------------- the private folder


def test_the_key_is_made_once_and_private(tmp_path):
    first = local.key(tmp_path)
    assert len(first) > 40 and local.key(tmp_path) == first
    assert stat.S_IMODE((tmp_path / "local/key").stat().st_mode) == 0o600 and stat.S_IMODE((tmp_path / "local").stat().st_mode) == 0o700


def test_process_clock_uses_linux_start_ticks_and_boot_id(tmp_path, monkeypatch):
    monkeypatch.setattr(local, "PROC", tmp_path, raising=False)
    pid = os.getpid()
    stat_path = tmp_path / str(pid) / "stat"
    boot = tmp_path / "sys/kernel/random/boot_id"
    for path in (stat_path, boot):
        path.parent.mkdir(parents=True)
    boot.write_text("first")
    stat_path.write_text(f"{pid} (a name) with spaces) S " + "0 " * 18 + "1234 999")
    clock = ["Sun Dec 27 10:00:00 2026"]
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, clock[0]))
    person = server.record(pid)
    assert person["started"] == clock[0]  # a watcher still running the previous version
    clock[0] = "Sun Dec 27 09:59:59 2026"
    assert local.alive(person)
    stat_path.write_text(stat_path.read_text().replace("1234", "1235"))
    assert not local.alive(person)
    person = server.record(pid)
    stat_path.write_text(stat_path.read_text().replace(") S ", ") Z "))
    assert not local.alive(person)  # ended, but not collected yet
    stat_path.write_text(stat_path.read_text().replace(") Z ", ") S "))
    boot.write_text("second")
    assert not local.alive(person)


def test_changing_time_zone_keeps_a_process_and_old_notes_still_work(tmp_path, monkeypatch):
    monkeypatch.setattr(local, "PROC", tmp_path, raising=False)
    monkeypatch.setenv("TZ", "UTC+2")
    pid = os.getpid()
    old = subprocess.check_output(["ps", "-o", "lstart=", "-p", str(pid)], env={**os.environ, "LC_ALL": "C"}, text=True)
    assert local.alive({"pid": pid, "started": " ".join(old.split())})
    server.joined(tmp_path, {"name": "Dev #2", "pid": pid})
    person, = local.read_note(tmp_path, server.USERS)["users"]
    assert person["started"] == " ".join(old.split())
    monkeypatch.setenv("TZ", "UTC-4")
    assert local.alive(person)


def test_only_the_process_recorded_is_alive():
    me = server.record(os.getpid())
    assert me["started"] and local.alive(me)
    assert not local.alive({**me, "mark": "other process"})
    for other in (None, {}, {"pid": os.getpid()}, {"pid": me["pid"], "started": "Thu Jan 1 00:00:00 1970"}, {**me, "pid": 1}, {**me, "pid": "1"}):
        assert not local.alive(other)


def test_a_damaged_file_is_never_a_guess(tmp_path):
    (tmp_path / "local").mkdir()
    for text in ("{", "[]", '{"version": 2}', '{"version": 1, "mode": "x"}'):
        (tmp_path / "local/local.json").write_text(text)
        with pytest.raises(ValueError):
            local.read(tmp_path)


def test_a_linked_folder_is_refused(tmp_path):
    (tmp_path / "else").mkdir()
    (tmp_path / "local").symlink_to(tmp_path / "else")
    with pytest.raises(OSError):
        local.key(tmp_path)
    assert not list((tmp_path / "else").iterdir())


def test_a_lock_is_waited_for_and_ends_with_its_last_holder(tmp_path):
    with local.alone(tmp_path, "x.lock") as first:
        child = subprocess.Popen(["sleep", "2"], pass_fds=(first,))  # pylint: disable=consider-using-with
    with local.alone(tmp_path, "x.lock", 0.1) as second:
        assert second is None
    with local.alone(tmp_path, "x.lock", 30) as third:
        assert third is not None
    child.wait()


# ---------------------------------------------------------------- the command


def test_nothing_is_set_up_and_status_changes_nothing(tmp_path):
    done = subprocess.run([sys.executable, str(MOD / "bin/director-local"), "--data", str(tmp_path / "data"), "status", "--json"],
                          capture_output=True, text=True, check=True)
    now = json.loads(done.stdout)
    assert now["state"] == "none" and now["experimental"] is True and now["model"] is now["setup"] is None
    assert not (tmp_path / "data").exists()


def test_set_up_use_and_remove(box):
    plan = box.run("plan")
    assert [i["name"] for i in plan["items"]] == ["llama.cpp", "model"] and plan["model"]["id"] == FIRST
    assert plan["download"] == 18 + sum(f["size"] for f in LIST["models"][0]["files"])
    assert "--accept" in box.run("setup", code=6) and box.calls() == []
    box.run("setup", "--accept", "0" * 16, code=4)
    now = box.run("setup", "--accept", plan["hash"], "--wait")
    assert (now["state"], now["model"]["id"], now["context"], now["setup"]) == ("ready", FIRST, 65536, None)
    assert now["trial"]["ok"] and now["trial"]["at"]
    assert box.calls() == ["install llama.cpp", "use llama.cpp local-model", f"fetch {FIRST}", "stop", "ensure None watch", "trial local", f"remove, keep {FIRST}"]
    after = box.run("plan")
    assert after["items"] == [] and after["hash"] == plan["hash"]
    given = box.run("ensure", "--for", "Dev #2", "--pid", str(os.getpid()))
    assert given["url"].startswith("http://127.0.0.1:") and set(given) == {"url", "model", "context", "key_file"}
    assert box.run("rm")["freed"] == 5 + 44
    assert box.calls()[-4:] == ["stop", "remove, keep", "release local-model", "remove llama.cpp"] and box.run("status")["state"] == "none"


def test_removal_does_not_fail_when_another_install_is_going_on(box):
    box.setup()
    box.fake(installing=True)
    assert box.run("rm")["freed"] == 5 and box.run("status")["state"] == "none"


def test_pause_go_on_and_cancel(box):
    box.fake(chunks=200)
    box.run("setup", "--accept", box.run("plan")["hash"])
    wait(lambda: (box.run("status")["setup"] or {}).get("step") == "model")
    box.run("setup", "--accept", box.run("plan")["hash"], code=4)
    assert box.run("pause")["setup"]["state"] == "paused"
    box.fake()
    now = box.run("resume", "--wait")
    assert now["setup"] is None and now["state"] == "ready"
    box.fake(chunks=200)
    box.run("setup", OTHER, "--accept", box.run("plan", OTHER)["hash"])
    now = box.run("cancel")
    assert now["setup"] is None and now["model"]["id"] == FIRST and box.calls()[-1] == f"remove, keep {FIRST}"
    box.run("resume", code=4)


@pytest.mark.parametrize("prior", ["first setup", "model", "file", "server"])
def test_cancel_during_the_trial_restores_the_choice_and_only_deletes_the_new_download(box, tmp_path, prior):
    shutil.copy(MOD / "local/download.py", box.mod / "local/real_download.py")
    shutil.copy(MOD / "net.py", box.mod / "net.py")
    with (box.mod / "local/download.py").open("a") as out:
        out.write("from local.real_download import remove\n")
    mine = tmp_path / "mine.gguf"
    mine.write_text("GGUF")
    if prior in ("model", "server"):
        box.setup()
    if prior == "server":
        box.run("use", "http://127.0.0.1:11434/v1", "--model", "qwen")
    if prior == "file":
        box.setup("--file", str(mine))
    before = local.read(box.data)
    disk = box.run("status")["disk"]
    box.fake(turns=200)
    box.run("setup", OTHER, "--accept", box.run("plan", OTHER)["hash"])
    wait(lambda: (box.run("status")["setup"] or {}).get("step") == "try")
    assert box.run("status")["disk"] > disk
    now = box.run("cancel")
    assert now["setup"] is None and now["disk"] == disk and box.calls()[-1] == "stop"
    assert now["revision"] > before["revision"]
    assert local.read(box.data) == {**before, "revision": now["revision"]}
    assert mine.read_text() == "GGUF"


def test_cancel_after_failed_start_and_resume_waits_for_the_dev(box):
    before = box.setup()
    box.fake(dies=True)
    box.setup(OTHER, code=1)
    box.run("resume", "--wait", code=1)
    box.fake(users=["Dev #2"])
    calls = box.calls()
    assert "Dev #2" in box.run("cancel", code=4)
    assert box.calls() == calls and box.run("status")["model"]["id"] == OTHER
    box.fake()
    now = box.run("cancel")
    assert now["model"] == before["model"] and now["trial"] == before["trial"]
    assert box.calls()[-1] == f"remove, keep {FIRST}"


def test_a_cut_download_says_so_and_goes_on(box):
    box.fake(cut=True)
    assert "What you have is kept" in box.setup(code=1)
    now = box.run("status")
    assert now["state"] == "none" and now["setup"]["state"] == "failed" and "2.1 of 5.8" in now["setup"]["problem"]
    box.fake()
    assert box.run("resume", "--wait")["state"] == "ready"


def test_a_killed_setup_is_not_running_for_ever(box):
    box.fake(chunks=400)
    box.run("setup", "--accept", box.run("plan")["hash"])
    wait(lambda: (box.run("status")["setup"] or {}).get("step") == "model")
    found = subprocess.run(["pgrep", "-f", f"{box.data} work"], capture_output=True, text=True, check=True).stdout.split()
    os.kill(int(found[0]), 9)
    wait(lambda: box.run("status")["setup"]["state"] == "failed")


def test_the_model_before_stays_when_the_new_one_fails_the_task(box):
    box.setup()
    box.fake(passes=False)
    now = box.setup(OTHER)
    assert now["model"]["id"] == OTHER and now["trial"]["ok"] is False
    assert box.calls().count(f"remove, keep {OTHER}") == 0
    assert box.run("plan", FIRST)["items"] == []


@pytest.mark.parametrize("when", ["before resume", "during download"])
def test_changing_models_waits_for_a_dev(box, when):
    box.setup()
    before = box.calls().count("stop")
    if when == "before resume":
        box.fake(cut=True)
        box.setup(OTHER, code=1)
        box.fake(users=["Dev #2"])
        assert "Dev #2" in box.run("resume", "--wait", code=4)
    else:
        box.fake(join=True)
        assert "Dev #2" in box.setup(OTHER, code=1)
    assert box.calls().count("stop") == before
    assert box.run("status")["model"]["id"] == FIRST
    box.fake()
    assert box.run("resume", "--wait")["model"]["id"] == OTHER


def test_a_dev_that_uses_it_is_not_cut(box):
    box.setup()
    box.fake(users=["Dev #2"])
    for args in (["rm"], ["stop"], ["use", "http://127.0.0.1:11434/v1", "--model", "x"], ["setup", "--accept", box.run("plan")["hash"]]):
        assert "Dev #2" in box.run(*args, code=4)
    before = box.calls().count("stop")
    box.run("stop", "--force")
    assert box.calls().count("stop") == before + 1


def test_a_server_of_the_user_is_never_stopped(box):
    now = box.run("use", "http://127.0.0.1:11434/v1", "--model", "qwen")
    assert (now["mode"], now["state"], now["model"], now["context"]) == ("yours", "ready", None, 40000)
    assert box.run("ensure")["key_file"] is None
    box.run("stop")
    assert box.calls() == []
    box.fake(yours=False)
    now = box.run("status")
    assert now["state"] == "failed" and "Nothing answers" in now["problem"]


def test_a_file_of_the_user_is_not_downloaded(box, tmp_path):
    (tmp_path / "mine.gguf").write_text("GGUF")
    now = box.setup("--file", str(tmp_path / "mine.gguf"))
    assert "mine.gguf" not in json.dumps(now)
    assert now["model"]["source"] == "file" and not [c for c in box.calls() if c.startswith("fetch")]
    assert box.calls()[-1] == "remove, keep" and (tmp_path / "mine.gguf").exists()


def test_what_this_computer_cannot_do(box):
    box.run("plan", "no-such-model", code=3)
    box.fake(recommended=None)
    assert "16 GB" in box.run("plan", code=5)
    box.fake(fit={"fit": "memory", "context": None, "why": "Needs 22 GB of memory. You have 16."})
    assert "Needs 22 GB" in box.run("setup", FIRST, "--accept", "x", code=5)
    box.fake(**{"no build": True})
    assert "no llama.cpp" in box.run("plan", code=5)


def test_the_key_is_never_in_an_answer(box):
    box.setup()
    secret = local.key(box.data)
    for args in (["status"], ["ensure"], ["plan"], ["models"]):
        assert secret not in json.dumps(box.run(*args))
    assert secret not in (box.data / "local/setup.log").read_text()


def test_status_names_a_smaller_model_only_when_it_fits(box):
    box.setup(OTHER)
    place = {"kind": "partial", "layers": 20, "total": 33, "short": True,
             "devices": [{"device": "Vulkan0", "backend": "Vulkan", "free": 7 * local.GB}]}
    box.fake(placement=place)
    shown = box.run("status")["placement"]
    assert shown["label"] == "Partly on the graphics card (20 of 33 layers)"
    assert "Vulkan" in shown["details"] and "7.0 GB free at load time" in shown["details"]
    assert "Qwen3.5 4B" in shown["advice"]
    text = subprocess.check_output([sys.executable, str(box.mod / "bin/director-local"), "--data", str(box.data), "status"], text=True)
    assert all(shown[k] in text for k in ("label", "details", "advice"))
    box.fake(placement={**place, "short": False})
    assert box.run("status")["placement"]["advice"] is None
    place["devices"][0]["free"] = 4 * local.GB
    box.fake(placement={**place, "kind": "cpu", "layers": 0})
    shown = box.run("status")["placement"]
    assert shown["label"] == "On the processor" and "too little" in shown["advice"] and "try" not in shown["advice"]
