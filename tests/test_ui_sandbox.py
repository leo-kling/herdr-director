"""Exercise the UI sandbox paths without starting Herdr."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/ui-sandbox"


def sandbox_env(folder):
    env = dict(os.environ, DIRECTOR_UI_SANDBOX=str(folder), HC_SESSION="inherited",
               HC_TERMINAL_SOCKET="/inherited/socket", XDG_RUNTIME_DIR="/inherited/run")
    exports = subprocess.check_output([SCRIPT, "env"], env=env, text=True)
    values = subprocess.check_output(["bash", "-c", exports + """
        test -z "${HC_TERMINAL_SOCKET:-}" || exit 1
        printf '%s\\n' "$HOME" "$HERDR_APP_HOME" "$XDG_RUNTIME_DIR" "$HC_SESSION"
    """], env=env, text=True)
    home, app, runtime, session = values.splitlines()
    return Path(home), Path(app), Path(runtime), session


def test_long_sandbox_socket_paths(tmp_path):
    folder = tmp_path / ("long sandbox " + "é" * 60)
    home, app, runtime, session = sandbox_env(folder)
    assert home == folder.resolve() / "userhome"
    assert session != "inherited"
    assert runtime != Path("/inherited/run")
    assert (home, app, runtime, session) == sandbox_env(folder)
    assert runtime != sandbox_env(tmp_path / "other")[2]
    for path in (app / "herdr-app.sock", runtime / "herdr-core" / f"{session}.sock",
                 runtime / "herdr-core" / f"{session}.holder.12345678.sock"):
        assert len(os.fsencode(path)) <= 103
    assert not folder.exists()
    assert not runtime.parent.is_symlink()


def test_stop_only_removes_matching_link(tmp_path):
    folder = tmp_path / "sandbox"
    link = sandbox_env(folder)[2].parent
    env = dict(os.environ, DIRECTOR_UI_SANDBOX=str(folder))
    folder.mkdir()
    link.symlink_to(tmp_path)
    try:
        result = subprocess.run([SCRIPT, "stop"], env=env, capture_output=True, text=True)
        assert result.returncode == 1 and "does not belong" in result.stderr
        assert link.is_symlink() and folder.exists()
        link.unlink()
        link.symlink_to(folder.resolve())
        subprocess.run([SCRIPT, "stop"], env=env, check=True)
        assert not link.is_symlink() and not folder.exists()
    finally:
        link.unlink(missing_ok=True)


def test_director_sandbox_env(tmp_path):
    new = tmp_path / "new"
    env = dict(os.environ, DIRECTOR_UI_SANDBOX=str(new), DIRECTOR_CODEX="wrong", DIRECTOR_BIN="/wrong")
    out = subprocess.check_output([SCRIPT, "env"], env=env, text=True)
    assert f"export HOME={new.resolve()}/userhome" in out and "unset DIRECTOR_CODEX" in out
    assert f"export DIRECTOR_BIN={new.resolve()}/bin" in out


def start_without_herdr(tmp_path, check):
    """Run start with a stand-in Herdr: no window opens, so start always stops there at the latest."""
    stubs = tmp_path / "stubs"
    stubs.mkdir()
    for name, body in (("herdr-app", f'case "${{1:-}}" in check) {check} ;; esac'), ("hc", "exit 0")):
        (stubs / name).write_text(f"#!/bin/sh\n{body}\n")
        (stubs / name).chmod(0o755)
    folder = tmp_path / "sandbox"
    env = dict(os.environ, DIRECTOR_UI_SANDBOX=str(folder), PATH=f"{stubs}:{os.environ['PATH']}")

    def sandbox(*args):
        return subprocess.run([SCRIPT, *args], env=env, capture_output=True, text=True, timeout=120)

    first = sandbox("start", "--no-devs")
    assert first.returncode
    return folder, sandbox, first


def test_start_after_a_failed_start_points_to_stop(tmp_path):
    folder, sandbox, first = start_without_herdr(tmp_path, "exit 1")
    try:
        assert "install failed" in first.stderr
        again = sandbox("start", "--no-devs")
        assert again.returncode and "scripts/ui-sandbox stop" in again.stderr
        assert "choose an unused" not in again.stderr
    finally:
        assert sandbox("stop").returncode == 0
    assert not folder.exists()
    folder.mkdir()  # not a sandbox: nothing to stop
    assert "choose an unused" in sandbox("start").stderr


@pytest.fixture(scope="module")
def started(tmp_path_factory):
    """One start for the tests that only look at what it leaves. It takes most of their time."""
    folder, sandbox, first = start_without_herdr(tmp_path_factory.mktemp("started"), "exit 0")
    yield folder, sandbox, first
    assert sandbox("stop").returncode == 0


def test_sandbox_offers_the_newer_release(started):
    folder, _, first = started
    assert "could not confirm the window" in first.stderr, first.stderr
    env = dict(os.environ, HOME=str(folder / "userhome"), HERDR_APP_HOME=str((folder / "home").resolve()))
    update = SCRIPT.parents[1] / "mods/director/bin/director-update"
    result = json.loads(subprocess.check_output([update, "check", "--max-age", "0"], env=env, text=True))
    assert result["current"] == (SCRIPT.parents[1] / "VERSION").read_text().strip()
    assert result["available"] and result["error"] is None
    team = subprocess.check_output([update.with_name("director-team"), "--root", folder / "acme-shop", "list", "--json"],
                                   env=env, text=True)
    connect = [update.with_name("director-connect"), "--json"]
    rows = json.loads(subprocess.check_output([*connect, "list"], env=env, text=True))["connections"]
    assert [(r["provider"], r["state"], r["enabled"]) for r in rows] == [
        ("n8n", "ok", True), ("postgres", "failed", True), ("mcp", "ok", True), ("mcp", "unchecked", True), ("linear", "unchecked", True), ("http", "ok", False)]
    assert (folder / "home/data/director/secrets/shop-automations.json").exists()
    env.update(DIRECTOR_SECRETS="file", CODEX_HOME="", CLAUDE_CONFIG_DIR="", PATH=f"{folder / 'fakebin'}:{os.environ['PATH']}")
    assert "/" not in next(r for r in rows if r["id"] == "local-catalog")["address"], "pictures show no path of this machine"
    assert json.loads(subprocess.check_output([*connect, "check", "local-catalog"], env=env, text=True))["detail"].startswith("Shop tools 2.4.0 · 3 tools")
    found = json.loads(subprocess.check_output([*connect, "found"], env=env, text=True, cwd=folder / "acme-shop"))["servers"]
    assert [(r["name"], bool(r["problem"])) for r in found] == [("catalog", False), ("orders", False), ("reports", True)]
    members = json.loads(team)["members"]
    assert [m["active"] for m in members] == [True, True, True, False]
    assert [[a["engine"] for a in m["agents"]] for m in members] == [["claude", "acp:opencode", "codex"], ["claude"], [], ["agy"]]


def test_outside_messages_in_every_state(started):
    folder, sandbox, _ = started
    names = dict(re.findall(r"export (DIRECTOR_A2A_\w+)=(\S+)", sandbox("env").stdout))
    assert len(names) == 3 and all(url.strip("'").startswith("http://127.0.0.1:") for url in names.values()), "no real service"
    env = dict(os.environ, HOME=str(folder / "userhome"), HERDR_APP_HOME=str((folder / "home").resolve()), DIRECTOR_SECRETS="file", **names)
    rows = json.loads(subprocess.check_output([SCRIPT.parents[1] / "mods/director/bin/director-a2a", "--root", folder / "acme-shop", "list", "--json"], env=env, text=True))["connections"]
    assert [(r["provider"], r["state"], r["waiting"], r["drafts"]) for r in rows] == [("discord", "ok", 1, 1), ("slack", "ok", 0, 0), ("telegram", "failed", 0, 0)]
    saved = json.loads((folder / "acme-shop/.director/tickets.json").read_text())["tickets"]
    assert all("a2a" not in t for t in saved)
    assert rows[0]["next"]["step"] == "rules_wait" and {pin["state"] for pin in rows[0]["pins"]} == {"new", "other", "none"}
    folder = folder / "home/data/director/a2a"
    state = next(json.loads(p.read_text()) for p in folder.glob("*.json") if len(p.stem) == 64)
    assert sorted(i["state"] for i in state["items"].values()) == ["answered", "closed", "draft", "new"]
    assert any(e["what"] == "refused" for e in json.loads(next(folder.glob("*.log.json")).read_text())["entries"])


def test_the_window_opens_on_a_folder(started):
    folder, _, _ = started  # Herdr keeps reading the code where a link led when the tab first opened
    mod = folder / "home/mods/director"
    assert mod.is_dir() and not mod.is_symlink() and (mod / "main.js").is_file()
    assert (folder / "linked").read_text().strip() == str(SCRIPT.parents[1] / "mods/director")


def test_a_saved_file_touches_the_link(tmp_path):
    mods, clone, other = tmp_path / "mods", tmp_path / "clone", tmp_path / "other"
    for made in (mods, clone, other):
        made.mkdir()
        (made / "chat.js").write_text("one")
    link = mods / "director"
    link.symlink_to(clone)

    def touched(within):
        os.utime(link, (1, 1), follow_symlinks=False)
        yield
        end = time.monotonic() + within
        while time.monotonic() < end and link.lstat().st_mtime == 1:
            time.sleep(0.05)
        yield link.lstat().st_mtime != 1

    def after(change, within):
        look = touched(within)
        next(look)
        change()
        return next(look)

    def install(target):
        new = tmp_path / "new"
        new.symlink_to(target)
        os.utime(new, (1, 1), follow_symlinks=False)
        os.replace(new, link)

    watch = subprocess.Popen([sys.executable, SCRIPT.parent / "ui-sandbox-lib/reload-linked", link])
    try:
        time.sleep(1)
        assert after(lambda: (clone / "chat.js").write_text("two words"), 10)
        assert not after(lambda: (clone / "herdr.d.ts").write_text("written by Herdr"), 1.5)
        assert not after(lambda: install(other), 1.5), "Herdr sees an install by itself"
        assert after(lambda: (other / "chat.js").write_text("two words"), 10)
        assert watch.poll() is None
        link.unlink()
        (mods / "chat.js").unlink()
        mods.rmdir()
        assert watch.wait(10) == 0, "it ends with the sandbox"
    finally:
        watch.kill()
        watch.wait()


def test_view_reaches_the_side_panel_and_the_pages(started):
    folder, sandbox, _ = started
    root, stores = str(folder.resolve() / "acme-shop"), folder.resolve() / "home/data/director"
    (folder / "space.id").write_text("sp1")
    bar = stores / "store-0000000000000001.json"  # another copy's: view leaves it alone
    bar.write_text('{"director.layout": "x"}')

    def saved():
        found = {path.stem: json.loads(path.read_text()) for path in stores.glob("store-*.json") if path != bar}
        panel = [name for name, data in found.items() if "director.files.view" in data]
        assert len(found) == 2 and len(panel) == 1
        return found, panel[0]

    sandbox("view", "files", "--worktree", "auth", "--uncommitted", "--all-files")
    found, panel = saved()
    assert found[panel]["director.files.tab.sp1"] == "files"
    assert json.loads(found[panel]["director.files.view"]) == {
        root: {"sel": f"{root}/.director/worktrees/auth", "filter": "all", "base": "head"}}
    if sys.version_info >= (3, 11):  # without a seed, Python hashes bytes the way Herdr names its stores
        props = [json.dumps({"folder": root, **part, "space": "sp1"}, separators=(",", ":"), ensure_ascii=False)
                 for part in ({"part": "files"}, {})]
        out = subprocess.check_output([sys.executable, "-c", "import sys\nfor p in sys.argv[1:]:"
                                       "print(f'store-{hash(p.encode() + bytes([255])) % 2 ** 64:016x}')", *props],
                                      env=dict(os.environ, PYTHONHASHSEED="0"), text=True).split()
        assert out[0] == panel and set(out) == set(found)
    sandbox("view", "list", "--done")
    found, panel = saved()
    assert found[panel]["director.files.tab.sp1"] == "tickets"
    for data in found.values():
        view = json.loads(data[f"director.tickets.view.{root}"])
        assert view["showDone"] and not view["board"] and "done" in view["columns"]
    assert json.loads(bar.read_text()) == {"director.layout": "x"}


@pytest.mark.parametrize("linked", [False, True])
def test_empty_refuses_a_git_ancestor_before_creating_anything(tmp_path, linked):
    repo = tmp_path / "outer"
    repo.mkdir()
    if linked:
        (repo / ".git").write_text("gitdir: ../elsewhere\n")
    else:
        subprocess.run(["git", "init", "-q", repo], check=True)
    alias = tmp_path / "alias"
    alias.symlink_to(repo, target_is_directory=True)
    folder = alias / "new" / "sandbox"
    # No app or installer can run even if the guard disappears.
    tools = tmp_path / "tools"
    tools.mkdir()
    for name in ("bash", "dirname", "python3"):
        (tools / name).symlink_to(shutil.which(name))
    env = dict(os.environ, DIRECTOR_UI_SANDBOX=str(folder), GIT_CEILING_DIRECTORIES=str(repo), PATH=str(tools))
    result = subprocess.run([SCRIPT, "start", "--up-to-date", "--empty"], env=env, capture_output=True, text=True)
    assert result.returncode == 1
    assert "--empty" in result.stderr and "outside a Git checkout" in result.stderr
    assert not folder.parent.exists()
