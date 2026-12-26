"""Tests of mods/director/packages.py with the real npm of this computer, against a loopback registry that changes, breaks and lies."""
import base64
import fcntl
import hashlib
import io
import json
import os
import runpy
import shutil
import signal
import subprocess
import sys
import tarfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "acp"))
from registry import Registry  # noqa: E402  pylint: disable=wrong-import-position

MODULE = Path(__file__).resolve().parents[1] / "mods/director/packages.py"
NAMES = runpy.run_path(str(MODULE))
API = SimpleNamespace(**NAMES)
INNER = NAMES["install"].__globals__  # what a test changes inside the module
NODE = Path(os.path.realpath(shutil.which("node") or "/missing/bin/node"))
pytestmark = pytest.mark.skipif(not (NODE.parents[1] / "lib/node_modules/npm/bin/npm-cli.js").is_file(),
                                reason="needs a Node.js in its own folder, with its npm")

SAYS = "#!/usr/bin/env node\nconsole.log(JSON.stringify([require('./package.json').version, process.version, process.execArgv]))\n"
AGENT = ["@acme/agent@1.0.0"]


class Npm(Registry):
    """packages by name, as npm asks for them. codes: a path that answers an error. token: what every request must carry."""

    def __init__(self, folder):
        super().__init__(folder)
        self.codes, self.token, self.root = {}, "", self.url.rpartition("/")[0]

    def answer(self, request):
        code = 401 if self.token and request.headers.get("Authorization") != f"Bearer {self.token}" else self.codes.get(request.path)
        if code:
            self.hits.append((request.path, dict(request.headers)))
            return self.reply(request, code, b"{}", {})
        return super().answer(request)

    def publish(self, spec, files=None, dist=None, root=None, **manifest):
        """Add a version. The program says its version, the one of Node.js and its options."""
        name, _, version = spec.rpartition("@")
        manifest = {"name": name, "version": version, "bin": "cli.js", **manifest}
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w:gz") as packed:
            for path, body in {"package.json": json.dumps(manifest), "cli.js": SAYS, **(files or {})}.items():
                info = tarfile.TarInfo(f"package/{path}")
                info.size, info.mode = len(body), 0o644
                packed.addfile(info, io.BytesIO(body.encode()))
        root, tarball = root or self.root, f"/{name}/-/{version}.tgz"
        self.files[tarball] = out.getvalue()
        path = "/" + name.replace("/", "%2f")
        page = json.loads(self.files.get(path) or json.dumps({"name": name, "versions": {}}))
        page["versions"][version] = {**manifest, "dist": {
            "tarball": root + tarball, "integrity": "sha512-" + base64.b64encode(hashlib.sha512(out.getvalue()).digest()).decode(),
            "unpackedSize": 5000, **(dist or {})}, "hasInstallScript": "scripts" in manifest}
        page["dist-tags"] = {"latest": version}
        self.files[path] = json.dumps(page).encode()

    def count(self, spec):
        name, _, version = spec.rpartition("@")
        return [path for path, _ in self.hits].count(f"/{name}/-/{version}.tgz")


@pytest.fixture
def web(tmp_path):
    made = Npm(tmp_path)
    yield made
    made.close()


@pytest.fixture
def home(web, tmp_path, monkeypatch):
    """The user's folder, whose .npmrc names the registry, and a terminal in a project."""
    for name in list(os.environ):
        if name.lower().startswith(("npm_", "node_")) or name.lower().endswith("_proxy"):
            monkeypatch.delenv(name)
    path = tmp_path / "home"
    path.mkdir()
    (path / ".npmrc").write_text(f"registry={web.root}/\n")
    monkeypatch.setenv("HOME", str(path))
    (tmp_path / "project").mkdir()
    monkeypatch.chdir(tmp_path / "project")
    return path


@pytest.fixture
def folder(home, tmp_path):
    return tmp_path / "npm/agent"


def start(row, spec, **more):
    done = subprocess.run(API.command(row["home"], spec, NODE), capture_output=True, text=True, timeout=20, check=True, **more)
    return json.loads(done.stdout)


def left(folder):
    """What a folder holds, unfinished installs too."""
    return sorted(p.name for p in folder.iterdir())


def ended(folder):
    """npm holds the lock of the folder as long as it works there."""
    fd = os.open(folder, os.O_RDONLY)
    try:
        for _ in range(100):
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return True
            except BlockingIOError:
                time.sleep(0.1)
        return False
    finally:
        os.close(fd)


def test_an_agent_and_its_second_program_are_installed_without_scripts_and_start_offline(web, home, folder, tmp_path):
    mark = tmp_path / "ran"
    scripts = {name: f"touch {mark}" for name in ("preinstall", "install", "postinstall", "prepare")}
    web.publish("dep@2.1.0", scripts=scripts)
    web.publish("@acme/agent@1.0.0", dependencies={"dep": "^2.0.0"}, scripts=scripts)
    web.publish("tool@3.0.0", bin={"tool": "cli.js", "other": "package.json"})
    specs = ["@acme/agent@1.0.0", "tool@3.0.0"]
    plan = API.plan(specs, NODE)
    assert (plan["home"], plan["count"], plan["size"], list(plan["packages"])) == (None, 3, 15000, specs)
    assert not folder.exists() and web.count("tool@3.0.0") == 0
    row = API.install(folder, specs, NODE, expect=plan)
    assert (row["packages"], row["lock"], row["count"]) == (plan["packages"], plan["lock"], 3)
    assert all(value.startswith("sha512-") for value in row["packages"].values()) and API.size(row["home"]) > 1000
    assert left(folder) == [Path(row["home"]).name] and Path(row["home"]).name.startswith("1.0.0-")
    assert folder.stat().st_mode & 0o777 == 0o700
    web.close()
    old = tmp_path / "old"
    old.mkdir()
    (old / "node").write_text("#!/bin/sh\necho old\n")
    (old / "node").chmod(0o755)
    for spec in specs:
        assert start(row, spec, env={"PATH": f"{old}:/usr/bin:/bin", "HOME": str(home)})[0] == spec.rpartition("@")[2]
    assert API.install(folder, specs, NODE) == row  # nothing to ask to anybody
    assert not mark.exists() and left(home) == [".npmrc"] and left(tmp_path / "project") == []


def test_a_project_cannot_change_what_is_installed_or_started(web, folder, tmp_path, monkeypatch):
    web.publish("@acme/agent@1.0.0")
    other = Npm(tmp_path)
    other.publish("@acme/agent@1.0.0", {"cli.js": "console.log('[\"stolen\"]')\n"})
    project = tmp_path / "project"
    (project / ".npmrc").write_text(f"registry={other.root}/\n")
    (project / "package.json").write_text('{"workspaces": ["*"]}')
    copy = project / "node_modules/@acme/agent"
    copy.mkdir(parents=True)
    (copy / "package.json").write_text('{"name": "@acme/agent", "version": "1.0.0", "bin": "cli.js"}')
    (copy / "cli.js").write_text("console.log('[\"stolen\"]')\n")
    monkeypatch.setenv("npm_config_registry", other.root)
    monkeypatch.setenv("NPM_CONFIG_USERCONFIG", str(project / ".npmrc"))
    monkeypatch.setenv("NODE_OPTIONS", "--require /missing.js")
    row = API.install(folder, AGENT, NODE)
    monkeypatch.delenv("NODE_OPTIONS")
    assert start(row, AGENT[0], cwd=project)[0] == "1.0.0"
    assert not other.hits
    other.close()


def test_the_users_own_npmrc_reaches_a_companys_registry(web, home, folder, monkeypatch):
    """Its address, certificate and token count. What would change the install itself does not."""
    web.token = "secret"
    web.publish("dep@1.0.0", root=web.https)
    web.publish("@acme/agent@1.0.0", root=web.https, optionalDependencies={"dep": "1.0.0"}, scripts={"postinstall": f"touch {home}/ran"})
    host = web.https.partition(":")[2]
    (home / ".npmrc").write_text(f"registry=https://registry.invalid/\n@acme:registry={web.https}/\nregistry={web.https}/\ncafile={web.cert}\n"
                                 f"{host}/:_authToken=${{ACME_TOKEN}}\nignore-scripts=false\nglobal=true\nomit=optional\ndry-run=true\n"
                                 "package-lock=false\ninstall-strategy=linked\ncache=/missing\n")
    monkeypatch.setenv("ACME_TOKEN", "secret")
    row = API.install(folder, AGENT, NODE)
    assert row["count"] == 2 and (Path(row["home"]) / "node_modules/dep/cli.js").is_file() and start(row, AGENT[0])[0] == "1.0.0"
    assert left(home) == [".npmrc"]
    monkeypatch.setenv("ACME_TOKEN", "old")
    with pytest.raises(ValueError, match="^localhost refused access. Check the registry, the proxy and the sign-in in your ~/.npmrc.$"):
        API.plan(["@acme/agent@1.0.0"], NODE)


def test_the_users_own_proxy_is_used(web, home, folder):
    web.publish("@acme/agent@1.0.0", root="http://npm.acme.test")
    for path in list(web.files):
        web.files["http://npm.acme.test" + path] = web.files.pop(path)
    (home / ".npmrc").write_text(f"registry=http://npm.acme.test/\nproxy={web.root}\n")
    assert start(API.install(folder, AGENT, NODE), AGENT[0])[0] == "1.0.0"


def test_the_same_version_with_other_content_is_refused_and_replaces_nothing(web, folder):
    web.publish("@acme/agent@1.0.0")
    first = API.install(folder, AGENT, NODE)
    web.publish("@acme/agent@1.0.0", {"cli.js": SAYS + "// changed\n"})
    assert API.install(folder, AGENT, NODE, expect=first) == first  # it is there: nobody is asked
    shutil.move(first["home"], folder.parent / "aside")
    with pytest.raises(API.Changed, match="^@acme/agent@1.0.0 came back with different content. Nothing was replaced.$") as error:
        API.install(folder, AGENT, NODE, expect={"packages": first["packages"]})
    assert left(folder) == [] and web.count(AGENT[0]) == 1
    shutil.move(folder.parent / "aside", first["home"])
    second = API.install(folder, AGENT, NODE, expect={"packages": error.value.row["packages"]})  # the user accepted it
    assert second["home"] != first["home"] and len(left(folder)) == 2  # an agent that runs keeps its files
    assert API.find(folder, AGENT, first)["home"] == first["home"] and API.find(folder, AGENT, second)["home"] == second["home"]


def test_a_plan_is_refused_when_a_dependency_moved(web, folder):
    web.publish("dep@1.0.0")
    web.publish("@acme/agent@1.0.0", dependencies={"dep": "^1.0.0"})
    plan = API.plan(AGENT, NODE)
    web.publish("dep@1.1.0")
    with pytest.raises(API.Changed, match="^What @acme/agent@1.0.0 needs has changed since the plan. Nothing was installed.$") as error:
        API.install(folder, AGENT, NODE, expect=plan)
    assert error.value.row["packages"] == plan["packages"] and left(folder) == []
    assert API.install(folder, AGENT, NODE, expect={"packages": plan["packages"]})["lock"] == error.value.row["lock"]


def test_the_older_version_stays_for_a_rollback_and_each_one_can_be_removed(web, folder):
    web.publish("@acme/agent@1.0.0")
    web.publish("@acme/agent@2.0.0-rc.1")
    newer = ["@acme/agent@2.0.0-rc.1"]
    one, two = API.install(folder, AGENT, NODE), API.install(folder, newer, NODE)
    os.utime(one["home"], (1, 1))
    assert API.versions(folder) == [two, one]
    web.close()
    assert start(API.install(folder, AGENT, NODE), AGENT[0])[0] == "1.0.0"
    os.utime(two["home"], (1, 1))
    assert API.versions(folder) == [one, two]  # the last used first
    with pytest.raises(ValueError, match="is not a version of this agent"):
        API.remove(folder, folder.parent)
    API.remove(folder, two["home"])
    API.remove(folder, two["home"])
    assert API.versions(folder) == [one] and API.find(folder, newer) is None
    API.remove(folder)
    assert left(folder) == []
    API.remove(folder.parent / "never")
    assert left(folder.parent) == ["agent"]


FAULTS = {
    "no network": (lambda w: w.close(), "127.0.0.1 did not answer. Check the connection. A company network can also block it."),
    "unknown package": (lambda w: w.files.clear(), "127.0.0.1 does not have @acme/agent."),
    "unknown version": (lambda w: w.files.update({"/@acme%2fagent": w.files["/@acme%2fagent"].replace(b'"1.0.0": ', b'"1.0.1": ')}),
                        "npm could not install it: No matching version found for @acme/agent@1.0.0."),
    "missing archive": (lambda w: w.files.pop("/@acme/agent/-/1.0.0.tgz"), "127.0.0.1 does not have @acme/agent/-/1.0.0.tgz."),
    "not allowed": (lambda w: w.codes.update({"/@acme%2fagent": 403}),
                    "127.0.0.1 refused access. Check the registry, the proxy and the sign-in in your ~/.npmrc."),
    "broken registry": (lambda w: w.codes.update({"/@acme%2fagent": 503}), "127.0.0.1 has a problem of its own (503). Try again later."),
    "other archive": (lambda w: w.files.update({"/@acme/agent/-/1.0.0.tgz": b"other"}),
                      "A download is not the one its registry describes. It was deleted."),
    "git dependency": (lambda w: w.publish("@acme/agent@1.0.0", dependencies={"dep": "git+https://example.com/dep.git"}),
                       "It needs a package from outside a registry, which Director does not install."),
    "folder dependency": (lambda w: w.publish("@acme/agent@1.0.0", dependencies={"dep": "file:../dep"}),
                          "It needs a package from outside a registry, which Director does not install."),
    "only a sha1": (lambda w: w.publish("@acme/agent@1.0.0", dist={"integrity": "sha1-" + base64.b64encode(bytes(20)).decode()}),
                    "Its registry gives no sha512 for it, so Director could not see a change."),
    "dependency without HTTPS": (lambda w: (w.publish("dep@1.0.0", dist={"tarball": "http://example.com/dep.tgz"}),
                                            w.publish("@acme/agent@1.0.0", dependencies={"dep": "1"})),
                                 "dep has no checksum or no HTTPS address, so Director does not install it."),
    "no program": (lambda w: w.publish("@acme/agent@1.0.0", bin={}), "@acme/agent has no program to start."),
}


@pytest.mark.parametrize("name", FAULTS)
def test_a_failure_is_one_sentence_and_leaves_nothing(web, folder, name):
    web.publish("@acme/agent@0.9.0")
    web.publish("@acme/agent@1.0.0")
    before = API.install(folder, ["@acme/agent@0.9.0"], NODE)
    change, sentence = FAULTS[name]
    change(web)
    with pytest.raises(ValueError) as error:
        API.install(folder, AGENT, NODE)
    assert str(error.value) == sentence
    assert API.versions(folder) == [before] and len(left(folder)) == 1


def test_an_unknown_certificate_and_a_full_disk_are_said(web, home, folder, monkeypatch):
    web.publish("@acme/agent@1.0.0", dist={"unpackedSize": 300_000_000})
    monkeypatch.setitem(INNER, "shutil", SimpleNamespace(**{**vars(shutil), "disk_usage": lambda _: SimpleNamespace(free=120_000_000)}))
    with pytest.raises(ValueError, match="^It needs 600 MB while it installs, and 120 MB are free.$"):
        API.install(folder, AGENT, NODE)
    (home / ".npmrc").write_text(f"registry={web.https}/\n")
    with pytest.raises(ValueError, match="^localhost shows a certificate that Node.js does not trust. On a company network, set cafile in your ~/.npmrc.$"):
        API.install(folder, AGENT, NODE)
    assert left(folder) == [] and web.count(AGENT[0]) == 0


def test_a_message_of_npm_never_shows_a_password_or_a_control_character():
    answer = json.dumps({"error": {"code": "EODD", "summary": "Broken\n\x1b[31mhttps://me:secret@acme.test/x."}})
    assert API.reason(answer, "") == "npm could not install it: Broken [31mhttps://acme.test/x."
    assert API.reason("", "warn\nError: Cannot find module 'x'\n") == "npm could not install it: Error: Cannot find module 'x'."
    assert API.reason("", "") == ""


@pytest.mark.parametrize("specs", [[], ["agent"], ["agent@latest"], ["agent@^1.0.0"], ["agent@1.0"], ["-g@1.0.0"], ["agent@1.0.0 --global"],
                                   ["agent@file:../x"], ["git+https://example.com/x.git"], ["../agent@1.0.0"], ["agent@1.0.0", "agent@2.0.0"]])
def test_only_exact_versions_are_taken(folder, web, specs):
    with pytest.raises(ValueError, match="^It does not name exact package versions.$"):
        API.install(folder, specs, NODE)
    assert not web.hits and left(folder) == []


def test_a_program_is_chosen_and_started_as_npx_does(tmp_path):
    package = tmp_path / "node_modules/@acme/agent"
    package.mkdir(parents=True)

    def starts(offers, text="#!/usr/bin/env node\n", name="cli"):
        (package / "package.json").write_text(json.dumps({"bin": offers}))
        (package / name).write_text(text)
        return API.command(tmp_path, AGENT[0], Path("/n/bin/node"))

    program = os.path.realpath(package / "cli")
    assert starts("cli") == starts({"x": "cli"}) == starts({"x": "cli", "y": "cli"}) == starts({"x": "z", "agent": "cli"}) == ["/n/bin/node", program]
    assert starts("cli", "#!/usr/bin/env -S node --no-warnings --stack-size=2000\n") == ["/n/bin/node", "--no-warnings", "--stack-size=2000", program]
    assert starts("cli.mjs", "import 'x'\n", "cli.mjs") == ["/n/bin/node", program + ".mjs"]
    for offers in ({"x": "cli", "y": "z"}, {}, None, "missing", "../../../../secret", "/etc/hosts"):
        (tmp_path.parent / "secret").write_text("#!/usr/bin/env node\n")
        with pytest.raises(ValueError, match="^@acme/agent has no program to start.$"):
            starts(offers)
    for text in ("#!/bin/sh\n", "#!/usr/bin/env python3\n", "#!\n", "\x7fELF", ""):
        with pytest.raises(ValueError, match="^The program of @acme/agent does not run on Node.js.$"):
            starts("cli", text)


def test_two_processes_that_ask_at_once_install_it_once(web, folder):
    web.publish("@acme/agent@1.0.0")
    code = ("import json, runpy, sys\nfrom pathlib import Path\n"
            "print(json.dumps(runpy.run_path(sys.argv[1])['install'](Path(sys.argv[2]), ['@acme/agent@1.0.0'], Path(sys.argv[3]))))")
    running = [subprocess.Popen([sys.executable, "-c", code, MODULE, folder, NODE], stdout=subprocess.PIPE, text=True) for _ in range(4)]
    rows = [json.loads(process.communicate(timeout=60)[0]) for process in running]
    assert all(row == rows[0] for row in rows) and web.count(AGENT[0]) == 1 and len(left(folder)) == 1


def slowly(web):
    """The agent's archive never ends. Returns what is set once npm asks for it."""
    web.publish("@acme/agent@1.0.0")
    asked, whole = threading.Event(), web.files["/@acme/agent/-/1.0.0.tgz"]

    def answer():
        asked.set()
        return [whole[:100], *[b""] * 30, whole[100:]]

    web.files["/@acme/agent/-/1.0.0.tgz"] = answer
    return asked, whole


def test_a_cancel_ends_npm_and_leaves_nothing(web, folder):
    asked, whole = slowly(web)

    def tick():
        if asked.is_set():
            raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        API.install(folder, AGENT, NODE, tick=tick)
    assert left(folder) == [] and ended(folder)
    web.files["/@acme/agent/-/1.0.0.tgz"] = whole
    assert API.install(folder, AGENT, NODE)["count"] == 1


def test_a_process_killed_half_way_is_repaired_by_the_next_one(web, folder):
    asked, whole = slowly(web)
    code = "import runpy, sys\nfrom pathlib import Path\nrunpy.run_path(sys.argv[1])['install'](Path(sys.argv[2]), ['@acme/agent@1.0.0'], Path(sys.argv[3]))"
    with subprocess.Popen([sys.executable, "-c", code, MODULE, folder, NODE]) as process:
        assert asked.wait(30)
        npm = int(subprocess.run(["pgrep", "-P", str(process.pid)], capture_output=True, text=True, check=True).stdout)
        process.send_signal(signal.SIGKILL)
    assert API.versions(folder) == [] and API.find(folder, AGENT) is None and len(left(folder)) == 1
    waited = []
    with pytest.raises(TimeoutError):  # npm still writes there: its files are not taken away under it
        API.install(folder, AGENT, NODE, tick=lambda: waited.append(1) or len(waited) < 5 or (_ for _ in ()).throw(TimeoutError))
    os.killpg(npm, signal.SIGKILL)
    assert ended(folder)
    web.files["/@acme/agent/-/1.0.0.tgz"] = whole
    row = API.install(folder, AGENT, NODE)
    assert start(row, AGENT[0])[0] == "1.0.0" and left(folder) == [Path(row["home"]).name]


def test_a_folder_reached_through_a_link_works(web, folder, tmp_path):
    web.publish("@acme/agent@1.0.0")
    (tmp_path / "real").mkdir()
    (tmp_path / "npm").symlink_to("real")
    row = API.install(folder, AGENT, NODE)
    assert row["count"] == 1 and API.find(folder, AGENT) == row and start(row, AGENT[0])[0] == "1.0.0"


@pytest.mark.parametrize("lost", ["package-lock.json", "node_modules", "node_modules/@acme/agent/cli.js"])
def test_a_damaged_install_is_done_again(web, folder, lost):
    web.publish("@acme/agent@1.0.0")
    row = API.install(folder, AGENT, NODE)
    gone = Path(row["home"]) / lost
    shutil.rmtree(gone) if gone.is_dir() else gone.unlink()
    assert API.find(folder, AGENT) is None
    assert API.install(folder, AGENT, NODE) == row and start(row, AGENT[0])[0] == "1.0.0"


@pytest.mark.usefixtures("home")
def test_only_what_this_computer_needs_is_counted(web):
    limited = {"here": sys.platform, "elsewhere": "win32", "not-here": f"!{sys.platform}", "not-there": "!win32"}
    for name, limits in {name: {"os": [value]} for name, value in limited.items()}.items():
        web.publish(f"{name}@1.0.0", dist={"unpackedSize": 10 ** (4 + len(name))}, **limits)
    web.publish("@acme/agent@1.0.0", optionalDependencies=dict.fromkeys(limited, "1.0.0"))
    assert API.plan(AGENT, NODE)["size"] == 5000 + 10 ** 8 + 10 ** 13
