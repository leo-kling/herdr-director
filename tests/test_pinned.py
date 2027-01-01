"""scripts/pinned, with stand-ins for every site. Nothing leaves this machine."""
import base64
import hashlib
import importlib.machinery
import importlib.util
import io
import json
import re
import shutil
import tarfile
import time
import urllib.error
from datetime import datetime, timezone
from email.message import Message
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
FILES = ("runtimes.json", "agents-extra.json", "local-models.json", "bin/director-agents", "net.py")


def load():
    loader = importlib.machinery.SourceFileLoader("pinned", str(REPO / "scripts/pinned"))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("pinned", loader))
    loader.exec_module(module)
    return module


class Answer(io.BytesIO):
    def __init__(self, body, length=None):
        super().__init__(body)
        self.headers = {"Content-Length": str(len(body) if length is None else length)}


def day(age):
    return datetime.fromtimestamp(time.time() - age * 86400, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def archive(program):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as packed:
        for name, body in ((program, b"x" * 5000), ("LICENSE", b"MIT")):
            info = tarfile.TarInfo(name)
            info.size = len(body)
            packed.addfile(info, io.BytesIO(body))
    return out.getvalue()


class Sites:
    """Every site that the command may ask. Each pinned program has its present version, 30 days old, until a test publishes more."""

    def __init__(self, pinned, root):
        self.pinned, self.root = pinned, root
        self.pins = {p.name: p for p in pinned.pins()}
        self.published = {name: {} for name in self.pins}
        self.files, self.asked, self.broken = {}, [], {}
        for name, pin in self.pins.items():
            if pin.where != pinned.MODELS:
                self.publish(name, pin.ours, 30)

    def publish(self, name, version, age, digest=True, builds=None, **more):
        """A version of a program, with its files."""
        pin, sums = self.pins[name], {}
        for platform, build in pin.builds.items():
            if builds is None or platform in builds:
                url, inside = (build[k].replace(pin.ours, version) for k in ("url", "inside"))
                self.files[url] = body = archive(inside) if re.search(r"gz$", url) else b"program " + url.encode()
                sums[url] = hashlib.sha256(body).hexdigest() if digest else ""
        self.published[name][version] = {"age": age, "sums": sums, **more}

    def github(self, name):
        pin = self.pins[name]
        tag = pin.source[2]
        return [{"tag_name": tag.replace(pin.ours, v), "published_at": day(r["age"]), "draft": False, "prerelease": r.get("prerelease", False),
                 "assets": [{"name": u.rsplit("/", 1)[1], "digest": s and "sha256:" + s, "updated_at": day(r.get("replaced", r["age"]))} for u, s in r["sums"].items()]}
                for v, r in self.published[name].items()]

    def npm(self, package):
        name = next(n for n, p in self.pins.items() if package in p.source[1:])
        rows = self.published[name]
        full = [v for v in rows if not rows[v].get("ahead")]

        def dist(version):
            body = next((b for u, b in self.files.items() if package in u and version in u), version.encode())
            return {"integrity": "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode()}
        return {"dist-tags": {"latest": max(full, key=self.pinned.order)}, "time": {v: day(r["age"]) for v, r in rows.items()},
                "versions": {v: {"dist": dist(v), "engines": {"node": ">=22"}, **({"deprecated": "bad"} if r.get("deprecated") else {})} for v, r in rows.items()}}

    def node(self, official):
        rows = []
        for version, row in self.published["node"].items():
            mine = [p for p, b in self.pins["node"].builds.items() if ("/dist/" in b["url"]) == official and any(b["url"].replace(self.pins["node"].ours, version) == u for u in row["sums"])]
            rows.append({"version": "v" + version, "date": day(row["age"])[:10], "files": [self.pinned.NODE_BUILDS.get(p, p) for p in mine]})
        return rows

    def open(self, url):
        self.asked.append(url)
        for part, error in self.broken.items():
            if part in url:
                raise error
        if url in self.files:
            return Answer(self.files[url])
        if url.startswith("https://api.github.com/repos/"):
            return self.json(self.github(next(n for n, p in self.pins.items() if len(p.source) > 2 and p.source[1] == url[29:].split("/releases")[0])))
        if url.startswith("https://registry.npmjs.org/"):
            return self.json(self.npm(url[27:].replace("%2f", "/")))
        if url.startswith("https://huggingface.co/api/models/"):
            row = next(p.source[1] for p in self.pins.values() if p.where == self.pinned.MODELS and f"/{p.source[1]['repo']}?" in url)
            return self.json({"sha": row["revision"], "lastModified": day(30), "siblings": [{"rfilename": f["name"], "lfs": {"sha256": f["sha256"]}} for f in row["files"]]})
        if url.endswith("/index.json"):
            return self.json(self.node("/dist/" in url))
        assert url.endswith("/SHASUMS256.txt"), url
        folder = url.rsplit("/", 1)[0]
        sums = {u: s for row in self.published["node"].values() for u, s in row["sums"].items() if u.startswith(folder)}
        return Answer("".join(f"{s}  {u.rsplit('/', 1)[1]}\n" for u, s in sums.items()).encode())

    @staticmethod
    def json(data):
        return Answer(json.dumps(data).encode())

    def texts(self):
        return {name: (self.root / "mods/director" / name).read_text() for name in FILES}


@pytest.fixture
def run(tmp_path, monkeypatch, capsys):
    """The command on a copy of what Director pins."""
    pinned = load()
    for name in FILES:
        (tmp_path / "mods/director/bin").mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / "mods/director" / name, tmp_path / "mods/director" / name)
    monkeypatch.setattr(pinned, "ROOT", tmp_path)
    sites = Sites(pinned, tmp_path)
    monkeypatch.setattr(pinned, "open_url", sites.open)

    def command(*args, code=0):
        monkeypatch.setattr("sys.argv", ["pinned", *args])
        assert pinned.main() == code
        out = capsys.readouterr()
        command.err = out.err
        return out.out
    command.sites, command.pinned, command.root = sites, pinned, tmp_path
    command.row = lambda text, name: next(line for line in text.splitlines() if line.split()[0] == name).split()
    return command


def after(run, name, step=1):
    """A later version of the same shape."""
    ours = run.sites.pins[name].ours
    head, suffix = re.fullmatch(r"(.*?)(-g\w+)?", ours).groups()
    start, last = re.fullmatch(r"(.*?)(\d+)", head).groups()
    return f"{start}{int(last) + step}{suffix or ''}"


def moved(before, now):
    """The lines that changed, and nothing may be added or removed."""
    before, now = before.splitlines(), now.splitlines()
    assert len(before) == len(now)
    return [(a, b) for a, b in zip(before, now) if a != b]


def test_everything_pinned_is_in_the_table(run):
    names = list(run.sites.pins)
    assert {"node", "mise", "llama.cpp", "crush", "omp", "openclaw", "hermes", "pi", "amp"} < set(names) and len(names) == len(set(names))
    for name in ("runtimes.json", "agents-extra.json"):
        text = (REPO / "mods/director" / name).read_text()
        assert text == run.pinned.laid_out(json.loads(text)), f"{name}: update could not write it"
    before = run.sites.texts()
    out = run()
    assert [line.split()[0] for line in out.splitlines()] == ["NAME", *names]
    assert run.row(out, "crush")[1:4] == [run.sites.pins["crush"].ours] * 2 + ["30"]
    assert not [u for u in run.sites.asked if u in run.sites.files], "the table downloads nothing"
    assert run.sites.texts() == before


@pytest.mark.parametrize("name", ["node", "mise", "llama.cpp", "crush", "omp", "openclaw", "pi", "amp"])
def test_a_version_is_taken_after_three_days_and_only_its_lines_change(run, name):
    pin, ripe, young = run.sites.pins[name], after(run, name), after(run, name, 2)
    run.sites.publish(name, young, 1)
    assert "too young" in " ".join(run.row(run(), name))
    assert f"{name} stays at {pin.ours}" in run("update", name)
    run.sites.publish(name, ripe, 5)
    row = run.row(run(code=1), name)
    assert row[1:3] == [pin.ours, young] and row[-2] == ripe
    before = run.sites.texts()
    assert re.search(re.escape(f"{name} {pin.ours} -> {ripe}, published ") + "[56] d ago", run("update", name))  # nodejs.org gives a day, no hour
    now, file = run.sites.texts(), pin.where.replace("mods/director/", "")
    changed = {file}
    if name == "llama.cpp":
        models = json.loads(before["local-models.json"])
        for row in models["models"]:
            if row["tested"]:
                changed.add("local-models.json")
                row["tested"] = None
        assert json.loads(now["local-models.json"]) == models
    assert {f for f in FILES if now[f] != before[f]} == changed
    lines = moved(before[file], now[file])
    assert lines and all(re.search(r'version|url|sha|download|disk|archive|cmd|package|darwin|linux', a) for a, _ in lines)
    new = next(p for p in run.pinned.pins() if p.name == name)
    assert new.ours == ripe and all(pin.ours not in b["url"] and b["url"] in run.sites.files for b in new.builds.values())
    text = now[file]
    for url, checksum in run.sites.published[name][ripe]["sums"].items():
        assert checksum in text, url
    assert run.row(run(), name)[1:3] == [ripe, young]


def test_sizes_are_those_of_the_download(run):
    version = after(run, "mise")
    run.sites.publish("mise", version, 5)
    run("update", "mise")
    for build in json.loads(run.sites.texts()["runtimes.json"])["mise"]["platforms"].values():
        body = run.sites.files[build["url"]]
        assert (build["download"], build["disk"], build["sha256"]) == (len(body), 3 * 4096, hashlib.sha256(body).hexdigest())


def test_the_answer_says_where_each_checksum_comes_from(run):
    for name, digest, said in (("crush", True, "published, and the download has it"), ("omp", True, "published, not downloaded"),
                               ("mise", False, "computed here: the publisher gives none"), ("amp", True, "computed here, from a download that has npm's sha512")):
        run.sites.publish(name, after(run, name), 5, digest=digest)
        out = run("update", name)
        assert out.count(said) == len(run.sites.pins[name].builds), out
    run.sites.publish("openclaw", after(run, "openclaw"), 5)
    out = run("update", "openclaw")
    assert "published by npm, not downloaded" in out and "It asks for Node.js >=22. Director installs " in out


def test_a_version_named_by_the_user_may_be_young_or_older(run):
    young, older = after(run, "crush"), "0.9.0"
    run.sites.publish("crush", young, 0)
    run.sites.publish("crush", older, 90)
    for version in (young, older):
        run("update", "crush", version)
        assert next(p for p in run.pinned.pins() if p.name == "crush").ours == version
    assert "it is that version" in run("update", "crush", older)


def test_node_stays_on_its_major_version(run):
    major = int(run.sites.pins["node"].ours.split(".")[0]) + 2
    run.sites.publish("node", f"{major}.1.0", 30)
    assert run.row(run(), "node")[2] == run.sites.pins["node"].ours
    assert "stays at" in run("update", "node")
    run("update", "node", f"{major}.1.0")
    assert json.loads(run.sites.texts()["runtimes.json"])["node"]["version"] == f"{major}.1.0"


def test_versions_that_are_never_offered(run):
    ours = run.sites.pins["node"].ours
    run.sites.publish("node", after(run, "node"), 30, builds=["macos-arm64", "macos-x64", "linux-x64", "linux-arm64"])  # not built for musl yet
    run.sites.publish("omp", after(run, "omp"), 30, builds=["darwin-aarch64"])
    run.sites.publish("crush", after(run, "crush"), 30, prerelease=True)
    run.sites.publish("mise", after(run, "mise"), 30, replaced=1)  # one of its files was replaced yesterday
    run.sites.publish("openclaw", after(run, "openclaw"), 30, deprecated=True)
    run.sites.publish("openclaw", after(run, "openclaw") + "-beta.1", 30, ahead=True)
    run.sites.publish("pi", after(run, "pi"), 30, ahead=True)  # npm's latest is still ours
    out = run()
    assert run.row(out, "node")[2] == ours and "too young" in " ".join(run.row(out, "mise"))
    for name in ("omp", "crush", "openclaw", "pi"):
        assert run.row(out, name)[2] == run.sites.pins[name].ours, name


def test_a_source_that_does_not_answer_hides_no_other(run):
    run.sites.publish("crush", after(run, "crush"), 5)
    run.sites.broken = {"huggingface.co": urllib.error.URLError("no connection"), "openclaw": TimeoutError("timed out"),
                        "jdx/mise": urllib.error.HTTPError("https://api.github.com/x", 403, "no", Message(), None)}
    out = run(code=3)
    assert run.row(out, "crush")[-2] == after(run, "crush") and run.row(out, "openclaw")[2] == "?"
    assert "openclaw: registry.npmjs.org could not be read: timed out." in run.err and "60 requests an hour" in run.err
    assert run.err.count("huggingface.co could not be read: no connection.") == len(json.loads(run.sites.texts()["local-models.json"])["models"])
    run("update", "mise", code=3)


def test_an_answer_of_another_shape_is_said(run, monkeypatch):
    monkeypatch.setattr(run.pinned, "open_url", lambda url: Answer(b"{}" if "npmjs" in url else b"<html>"))
    out = run(code=3)
    assert run.row(out, "node")[2] == "?" and "something else than expected" in run.err and "Traceback" not in run.err


@pytest.mark.parametrize("wrong", ["content", "program", "cut", "missing"])
def test_a_wrong_download_changes_nothing(run, monkeypatch, wrong):
    version = after(run, "crush")
    run.sites.publish("crush", version, 5)
    pin = run.sites.pins["crush"]
    url = list(pin.builds.values())[-1]["url"].replace(pin.ours, version)
    body = run.sites.files[url]
    if wrong == "missing":
        del run.sites.files[url]
        run.sites.broken = {url: urllib.error.HTTPError(url, 404, "no", Message(), None)}
    elif wrong == "cut":
        monkeypatch.setattr(run.pinned, "open_url", lambda u: Answer(body, len(body) + 1) if u == url else run.sites.open(u))
    else:
        run.sites.files[url] = archive("other/crush" if wrong == "program" else pin.builds["linux-x86_64"]["inside"].replace(pin.ours, version)) + b"more"
    before = run.sites.texts()
    run("update", "crush", code=3)
    said = {"content": "is not the file its publisher describes", "program": "does not hold", "cut": "was cut", "missing": "answered 404"}[wrong]
    assert said in run.err and run.sites.texts() == before


def test_what_the_command_never_writes(run):
    model = next(n for n, p in run.sites.pins.items() if p.where == run.pinned.MODELS)
    for args, said in (((model,), "changed by hand"), (("hermes",), "Try the new one"), (("nobody",), "Nothing pinned is called nobody"),
                       (("crush", "99.0.0"), "no version 99.0.0")):
        assert run("update", *args, code=2) == "" and said in run.err
    version = after(run, "hermes")
    run.sites.publish("hermes", version, 5)
    assert "by hand" in " ".join(run.row(run(code=1), "hermes"))
    before = run.sites.texts()["agents-extra.json"]
    run("update", "hermes", version)
    assert len(moved(before, run.sites.texts()["agents-extra.json"])) == 1


def test_a_model_is_old_only_when_our_files_changed(run, monkeypatch):
    row = next(p.source[1] for p in run.sites.pins.values() if p.where == run.pinned.MODELS)

    def changed(files):
        answer = {"sha": "f" * 40, "lastModified": day(9), "siblings": files}
        monkeypatch.setattr(run.pinned, "open_url", lambda url: Sites.json(answer) if row["repo"] in url else run.sites.open(url))
    changed([{"rfilename": f["name"], "lfs": {"sha256": f["sha256"]}} for f in row["files"]] + [{"rfilename": "README.md"}])
    run()
    changed([{"rfilename": f["name"], "lfs": {"sha256": "0" * 64}} for f in row["files"]])
    assert run.row(run(code=1), row["id"])[2] == "f" * 10


def test_a_redirect_stays_on_https():
    pinned = load()
    with pytest.raises(pinned.Problem, match="without HTTPS"):
        pinned.HttpsOnly().redirect_request(pinned.urllib.request.Request("https://github.com/x"), None, 302, "", {}, "http://evil.example/x")
