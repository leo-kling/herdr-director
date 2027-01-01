"""Run director-update with a local bare origin and a stub installer."""
import json
import os
import shlex
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest

CLI = Path(__file__).resolve().parents[1] / "mods/director/bin/director-update"
INITIAL = """# Changelog

## [1.0.9] - 2026-12-18

- Installed release

## [1.0.0] - 2026-12-17

- Initial release
"""


def git(cwd, *args):  # its maintenance in the background would move files during the copies
    result = subprocess.run(["git", "-c", "maintenance.auto=false", *args], cwd=cwd, capture_output=True, text=True)
    assert result.returncode == 0, (args, result.stderr)
    return result.stdout.strip()


def update(*args, exit_code=0):
    result = subprocess.run([CLI, *args], capture_output=True, text=True)
    assert result.returncode == exit_code, (result.stderr, result.stdout)
    assert "Traceback" not in result.stderr
    if exit_code:
        assert result.stderr and not result.stdout
        return result.stderr
    assert not result.stderr
    return json.loads(result.stdout)


def private_git(monkeypatch):
    """Nothing of the user's Git settings, and the local origin only."""
    for name in list(os.environ):
        if name.startswith("GIT_"):
            monkeypatch.delenv(name)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_ALLOW_PROTOCOL", "file")
    for role in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{role}_NAME", "Test")
        monkeypatch.setenv(f"GIT_{role}_EMAIL", "test@example.org")


@pytest.fixture(scope="session")
def repositories(tmp_path_factory):
    """The seed, its origin and the user's clone, made once: each test gets a copy of the three."""
    base = tmp_path_factory.mktemp("repositories")
    seed, origin, repo = (base / name for name in ("seed", "origin.git", "my clone"))
    with pytest.MonkeyPatch.context() as patch:
        private_git(patch)
        git(base, "init", "-q", "-b", "main", seed)
        (seed / "VERSION").write_text("1.0.9\n")
        (seed / "CHANGELOG.md").write_text(INITIAL)
        installer = seed / "install.sh"
        installer.write_text("""#!/bin/sh
[ "$1" != --check ] || exit 0
echo "installer output"
echo "$*" >> "$HERDR_APP_HOME/calls"
""")
        installer.chmod(0o755)
        git(seed, "add", ".")
        git(seed, "commit", "-qm", "base")
        git(seed, "tag", "-a", "v1.0.9", "-m", "base")
        git(base, "clone", "-q", "--bare", seed, origin)
        git(base, "clone", "-q", origin, repo)
    return base


@pytest.fixture
def clone(tmp_path, monkeypatch, repositories):
    private_git(monkeypatch)
    app = tmp_path / "herdr app"
    data = app / "data/director"
    data.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(tmp_path))
    hc = tmp_path / "hc"
    hc.write_text("""#!/usr/bin/env python3
import json, os, sys
terms = json.loads(os.environ.get("TEST_TERMS", "[]"))
if sys.argv[1] == "ls":
    print(json.dumps({"terminals": [{"address": t["address"]} for t in terms]}))
elif sys.argv[1] == "get":
    print(json.dumps(next(t for t in terms if t["address"] == sys.argv[2])))
else:
    sys.exit(1)
""")
    hc.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    monkeypatch.setenv("HERDR_APP_HOME", str(app))
    seed, origin, repo = (tmp_path / name for name in ("seed", "origin.git", "my clone"))
    for folder in (seed, origin, repo):
        shutil.copytree(repositories / folder.name, folder, symlinks=True)
    git(repo, "remote", "set-url", "origin", origin)
    for folder in (seed, repo):
        git(folder, "update-index", "-q", "--refresh")
    manifest = data / "install.json"
    manifest.write_text(json.dumps({"source": str(repo), "version": "1.0.9", "mode": "copy",
                                    "commit": git(repo, "rev-parse", "--short", "HEAD"), "options": {"bin": True}}))
    return SimpleNamespace(repo=repo, seed=seed, origin=origin, manifest=manifest, cache=data / "update.json",
                           calls=app / "calls")


def release(c, version="1.0.10"):
    (c.seed / "VERSION").write_text(version + "\n")
    notes = c.seed / "CHANGELOG.md"
    section = f"## [{version}] - 2026-12-19\n\n- fix(ui): Fix café (abc1234)\n- ci: run checks\n- Second change\n\n"
    notes.write_text(notes.read_text().replace("## [", section + "## [", 1))
    git(c.seed, "commit", "-qam", version)
    git(c.seed, "tag", "-a", "v" + version, "-m", version)
    git(c.origin, "fetch", "-q", "--tags", str(c.seed), "main:main")


def test_check_semver_and_cache(clone):
    c = clone
    for name in ("v9.0.0-rc1", "v2.0", "v20.0.0.extra", "v3x1x2", "v02.0.0", "vnext"):
        git(c.origin, "tag", name)
    initial = update("check", "--json")
    assert initial == {"current": "1.0.9", "latest": "1.0.9", "source": str(c.repo), "error": None,
                       "checked_at": initial["checked_at"], "available": False}
    assert abs(initial["checked_at"] - time.time()) < 10
    release(c)
    assert update("check") == initial
    c.cache.write_text(json.dumps({**initial, "checked_at": int(time.time()) - 61}))
    latest = update("check", "--max-age", "60")
    assert latest["available"] is True and latest["latest"] == "1.0.10"
    assert json.loads(c.cache.read_text()) == latest
    assert git(c.repo, "tag") == "v1.0.9"  # check does not fetch
    release(c, "2.0.0")
    assert update("check", "--max-age", "0")["latest"] == "2.0.0"


@pytest.mark.parametrize("mode", ["link", "copy"])
def test_version_after_pull_without_reinstall(clone, mode):
    c = clone
    manifest = json.loads(c.manifest.read_text())
    c.manifest.write_text(json.dumps({**manifest, "mode": mode}))
    release(c)
    assert update("check")["available"]
    git(c.repo, "pull", "--ff-only")
    expected = "1.0.10" if mode == "link" else "1.0.9"
    check = update("check")
    assert check["current"] == expected and check["available"] == (mode == "copy")
    notes = update("changelog")
    assert notes["current"] == expected
    assert [r["version"] for r in notes["releases"] if r["installed"]] == [expected]
    assert update("apply")["from"] == expected
    (c.repo / "VERSION").unlink()
    assert update("check")["current"] == "1.0.9"


def test_reinstall_invalidates_cache(clone):
    c = clone
    release(c)
    assert update("check")["available"]
    manifest = json.loads(c.manifest.read_text())
    c.manifest.write_text(json.dumps({**manifest, "version": "1.0.10"}))
    assert update("check")["available"] is False
    c.manifest.write_text(json.dumps({**manifest, "version": "1.0.10", "source": str(c.repo.parent)}))
    assert update("check")["error"]


def test_invalid_cache_is_replaced(clone):
    clone.cache.write_text("{")
    assert update("check")["latest"] == "1.0.9"
    cached = json.loads(clone.cache.read_text())
    clone.cache.write_text(json.dumps({**cached, "latest": "invalid", "available": True}))
    assert update("check")["available"] is False


@pytest.mark.parametrize("problem", ["no source", "not a clone", "no origin", "offline", "invalid manifest"])
def test_check_unavailable(clone, problem):
    c = clone
    if problem == "no source":
        c.manifest.write_text('{"version":"1.0.9"}')
    elif problem == "not a clone":
        folder = c.repo / "subfolder"
        folder.mkdir()
        c.manifest.write_text(json.dumps({"version": "1.0.9", "source": str(folder)}))
    elif problem == "no origin":
        git(c.repo, "remote", "remove", "origin")
    elif problem == "offline":
        c.origin.rename(c.origin.with_name("offline"))
    else:
        c.manifest.write_text("{")
    result = update("check")
    assert result["available"] is False and result["latest"] is None
    assert isinstance(result["error"], str) and result["error"]
    assert json.loads(c.cache.read_text()) == result


def test_changelog_combines_local_and_remote(clone):
    c = clone
    release(c)
    release(c, "1.1.0")
    local = c.repo / "CHANGELOG.md"
    local.write_text(INITIAL.replace("Initial release", "Local notes"))
    assert [r["version"] for r in update("changelog")["releases"]] == ["1.0.9", "1.0.0"]
    assert update("check")["available"]
    assert update("changelog") == {
        "current": "1.0.9", "latest": "1.1.0", "releases": [
            {"version": v, "date": "2026-12-19", "entries": ["Fix café", "Second change"],
             "new": True, "installed": False} for v in ("1.1.0", "1.0.10")
        ] + [
            {"version": "1.0.9", "date": "2026-12-18", "entries": ["Installed release"],
             "new": False, "installed": True},
            {"version": "1.0.0", "date": "2026-12-17", "entries": ["Local notes"],
             "new": False, "installed": False},
        ]}
    assert (c.repo / "VERSION").read_text().strip() == "1.0.9"
    assert not c.calls.exists()


def test_changelog_cleans_commit_subjects_and_keeps_release_metadata(clone):
    (clone.repo / "CHANGELOG.md").write_text("""## [1.0.9] - 2026-12-18

- ci: switch runner (a96cfbe)
- chore(deps): upgrade packages
- test!: change fixtures
- BUILD(release): bundle assets

## [1.0.0] - 2026-12-17

- feat: check for updates (2e076a3)
- fix(files)!: Restore the selection (ABC12345)
- docs: Explain the main checkout
- Keep the note (macOS) (0123456789abcdef0123456789abcdef01234567)
- Settings: use a custom command (optional)
- Inspect (abc1234) in the editor
- Fix the build: preserve this text
""")
    installed, earlier = update("changelog")["releases"]
    assert installed == {"version": "1.0.9", "date": "2026-12-18", "entries": [], "installed": True, "new": False}
    assert earlier["entries"] == [
        "check for updates", "Restore the selection", "Explain the main checkout", "Keep the note (macOS)",
        "Settings: use a custom command (optional)", "Inspect (abc1234) in the editor", "Fix the build: preserve this text",
    ]


def test_changelog_offline(clone):
    release(clone)
    update("check")
    git(clone.repo, "remote", "remove", "origin")
    notes = update("changelog")
    assert notes["latest"] == "1.0.10"
    assert [r["version"] for r in notes["releases"]] == ["1.0.9", "1.0.0"]


@pytest.mark.parametrize("state", ["dirty", "staged", "detached", "diverged"])
def test_apply_refuses_without_installing(clone, state):
    c = clone
    release(c)
    if state == "detached":
        git(c.repo, "checkout", "--detach")
        expected = "detached"
    elif state == "diverged":
        git(c.repo, "commit", "--allow-empty", "-m", "local commit")
        expected = "fast-forward"
    else:
        (c.repo / "CHANGELOG.md").write_text("my edits")
        if state == "staged":
            git(c.repo, "add", "CHANGELOG.md")
        expected = "uncommitted"
    head = git(c.repo, "rev-parse", "HEAD")
    message = update("apply", exit_code=1)
    assert expected in message.lower()
    if state == "diverged":
        assert "1 local commit not on origin, which has 1 new" in message
        assert "Run git pull --rebase there, then ./install.sh" in message and "then update" not in message
    elif state != "detached":
        assert "git stash, then update" in message and "ommit them" not in message
    assert git(c.repo, "rev-parse", "HEAD") == head
    assert not c.calls.exists()


@pytest.mark.parametrize("mode,bin_enabled,flags,changed", [
    ("link", False, "--link --no-bin", True), ("copy", True, "", False),
    ("copy", False, "--no-bin", False), ("link", True, "--link", True),
])
def test_apply_fast_forward(clone, mode, bin_enabled, flags, changed):
    c = clone
    manifest = json.loads(c.manifest.read_text())
    c.manifest.write_text(json.dumps({**manifest, "mode": mode, "options": {"bin": bin_enabled}}))
    if changed:
        installer = c.seed / "install.sh"
        installer.write_text(installer.read_text() + "# revised installer\n")
    release(c)
    assert update("check")["available"]
    (c.repo / "untracked").touch()
    hook = c.repo / ".git/hooks/post-merge"
    hook.write_text('#!/bin/sh\n[ "$DIRECTOR_NO_AUTO_UPDATE" = 1 ] || ./install.sh --duplicate\n')
    hook.chmod(0o755)
    assert update("apply") == {"from": "1.0.9", "to": "1.0.10", "installer_changed": changed,
                               "restart_lead": True}
    assert git(c.repo, "rev-parse", "HEAD") == git(c.seed, "rev-parse", "HEAD")
    assert c.calls.read_text() == flags + "\n"
    assert (c.repo / "untracked").exists()
    cache = json.loads(c.cache.read_text())
    assert cache["current"] == cache["latest"] == "1.0.10"
    assert cache["available"] is False and cache["error"] is None


def test_apply_compares_with_last_install_after_an_earlier_pull(clone, monkeypatch):
    c = clone
    installer = c.seed / "install.sh"
    installer.write_text(installer.read_text() + "# revised installer\n")
    release(c)
    git(c.repo, "pull", "--ff-only")
    # An inherited Git context must not redirect the update to a different repository.
    monkeypatch.setenv("GIT_DIR", str(c.seed / ".git"))
    monkeypatch.setenv("GIT_WORK_TREE", str(c.seed))
    assert update("apply")["installer_changed"] is True
    assert c.calls.read_text() == "\n"


def test_apply_reports_installer_failure(clone):
    c = clone
    (c.seed / "install.sh").write_text("#!/bin/sh\necho 'install stopped' >&2\nexit 1\n")
    release(c)
    assert "install stopped" in update("apply", exit_code=1)
    assert json.loads(c.cache.read_text())["install_pending"]


def terminal(address, argv, *, front=None, status=None, **labels):
    """What `hc get` shows of a live terminal. `front` is another program the terminal's own one started."""
    pid = 100 + int(address[1:])
    return {"address": address, "state": "live", "pid": pid, "argv": argv, "status": status,
            "labels": {f"director.{key}": value for key, value in labels.items()},
            "foreground": {"pid": pid + 1 if front else pid, "argv": front or argv}}


def director_tab():
    """An idle lead, its Dev Team feed, which never reports a status, and a finished dev."""
    lead, feed = "director-lead-123-abc", "director-feed-123-def"
    loop = "trap : INT TERM HUP QUIT TSTP; while :; do hc events --json | python3 -I activity.py; sleep 5; done"
    return SimpleNamespace(
        lead=terminal("t1", ["bash", "-c", "start the agent", lead], front=["bash", "-c", "source lead"],
                      status={"app": "claude-code", "state": "idle"}, marker=lead, project="/shop"),
        feed=terminal("t2", ["bash", "-c", loop, feed], marker=feed),
        dev=terminal("t3", ["python3", "wrapper"], front=["claude"], status={"app": "claude-code", "state": "done"},
                     role="dev", project="/shop"))


def linked(c):
    c.manifest.write_text(json.dumps({**json.loads(c.manifest.read_text()), "mode": "link"}))
    release(c)


def left_by_its_agent(lead):
    """The launcher ends in an interactive shell, in the same process, once the agent has quit."""
    lead.update(status=None, foreground={"pid": lead["pid"], "argv": ["/bin/bash", "-i"]})


def recovered(term, shell="/bin/bash"):
    """A core restart gives a kept terminal back as a plain shell: only the label still names it."""
    term.update(status=None, argv=[shell], foreground={"pid": term["pid"], "argv": [shell]})


@pytest.mark.parametrize("rest", ["open", "agent quit", "core restarted", "feed restarted", "hidden lead"])
def test_link_updates_while_a_director_tab_is_at_rest(clone, monkeypatch, rest):
    c, tab = clone, director_tab()
    linked(c)
    if rest == "agent quit":
        left_by_its_agent(tab.lead)
    elif rest in ("core restarted", "feed restarted"):
        monkeypatch.setenv("SHELL", "/opt/bin/zsh")
        recovered(tab.lead, "/opt/bin/zsh")
        recovered(tab.feed)
        if rest == "feed restarted":  # Director then starts the loop again from that shell
            tab.feed["foreground"]["argv"] = ["bash", "-c", "while :; do hc events; done"]
    elif rest == "hidden lead":  # known by leads.json alone
        left_by_its_agent(tab.lead)
        tab.lead.update(argv=["/bin/bash"], labels={})
        (c.manifest.parent / "leads.json").write_text('{"t1": {}}')
    monkeypatch.setenv("TEST_TERMS", json.dumps(list(vars(tab).values())))
    assert update("apply")["to"] == "1.0.10"
    assert c.calls.read_text() == "--link\n"


@pytest.mark.parametrize("case", ["lead starting", "command in the lead shell", "no program in front", "status without state",
                                  "other shell", "command in the feed", "agent in the feed", "pending send to the feed",
                                  "dev at a shell", "dev in a feed"])
def test_link_defers_when_a_terminal_without_a_status_may_be_working(clone, monkeypatch, case):
    c, tab = clone, director_tab()
    linked(c)
    if case.startswith("dev"):
        recovered(tab.dev)
        if case == "dev in a feed":
            tab.dev["labels"]["director.marker"] = "director-feed-1"
    elif case.endswith("feed"):
        recovered(tab.feed)
        if case == "command in the feed":
            tab.feed["foreground"] = {"pid": 999, "argv": ["bash", "-c", "make"]}
        elif case == "agent in the feed":
            tab.feed["foreground"]["argv"] = ["codex"]
        else:
            tab.feed["pending_send"] = True
    else:
        left_by_its_agent(tab.lead)
        if case == "lead starting":
            tab.lead["foreground"]["argv"] = tab.lead["argv"]
        elif case == "command in the lead shell":
            tab.lead["foreground"] = {"pid": 999, "argv": ["bash"]}
        elif case == "no program in front":
            tab.lead["foreground"] = None
        elif case == "status without state":
            tab.lead["status"] = {"app": "claude-code"}
        else:
            monkeypatch.setenv("SHELL", "/bin/zsh")
            tab.lead["foreground"]["argv"] = ["fish", "-i"]
    monkeypatch.setenv("TEST_TERMS", json.dumps(list(vars(tab).values())))
    assert "deferred, retry when idle (a Director session is busy)" in update("apply", exit_code=1)
    assert (c.repo / "VERSION").read_text() == "1.0.9\n" and not c.calls.exists()


@pytest.mark.parametrize("only", ["lead", "feed", "dev"])
def test_no_sessions_refuses_every_live_session_even_at_rest(clone, monkeypatch, only):
    import runpy
    tab = director_tab()
    left_by_its_agent(tab.lead)
    monkeypatch.setenv("TEST_TERMS", json.dumps([getattr(tab, only)]))
    idle = runpy.run_path(str(CLI))["require_idle"]
    with pytest.raises(ValueError, match="a Director session is running"):
        idle(clone.manifest.parent, no_sessions=True)


@pytest.mark.parametrize("busy", ["dev", "lead", "feed", "queue", "claim", "pending", "unknown"])
def test_link_defers_before_touching_checkout(clone, monkeypatch, busy):
    c, tab = clone, director_tab()
    linked(c)
    data, lead, dev = c.manifest.parent, tab.lead, tab.dev
    if busy in ("dev", "lead"):
        (dev if busy == "dev" else lead)["status"]["state"] = "working"
    elif busy == "feed":
        tab.feed.update(labels={}, status={"state": "working"})  # the report of an older feed
    elif busy == "pending":
        lead["pending_send"] = True
    elif busy == "queue":
        (data / "ticket-queue.json").write_text('{"events":[{"root":"/other"}]}')
    elif busy == "claim":
        (data / "events").mkdir()
        (data / "events/test.json").write_text(json.dumps({"claim": {"until": time.time() + 120}}))
    else:
        dev.pop("status")
    monkeypatch.setenv("TEST_TERMS", json.dumps([lead, tab.feed, dev]))
    before = git(c.repo, "rev-parse", "HEAD")
    assert "deferred, retry when idle" in update("apply", exit_code=1)
    assert git(c.repo, "rev-parse", "HEAD") == git(c.repo, "rev-parse", "origin/main") == before
    assert (c.repo / "VERSION").read_text() == "1.0.9\n"
    assert not c.calls.exists()
    if busy == "dev":
        dev["status"]["state"] = "idle"
        monkeypatch.setenv("TEST_TERMS", json.dumps([lead, tab.feed, dev]))
        assert update("apply")["to"] == "1.0.10"


@pytest.fixture
def ssh(clone, tmp_path, monkeypatch):
    """An SSH origin and three programs that record their arguments and environment, then fail."""
    log = tmp_path / "ssh.log"
    for name in ("ssh", "my ssh", "plink"):
        (tmp_path / name).write_text(f'#!/bin/sh\necho "{name}|$SSH_ASKPASS_REQUIRE|$*" >> "{log}"\nexit 255\n')
        (tmp_path / name).chmod(0o755)
    for name in ("GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("GIT_ALLOW_PROTOCOL", "ssh")
    git(clone.repo, "remote", "set-url", "origin", "ssh://git@example.invalid/x.git")

    def calls():
        assert update("check", "--max-age", "0")["error"].startswith("Could not read release tags")
        lines = log.read_text().splitlines()
        log.unlink()
        return [line.split("|") for line in lines]
    return calls


def test_check_uses_the_ssh_command_git_would_use(clone, ssh, tmp_path, monkeypatch):
    def used():
        name, askpass, args = ssh()[-1]
        assert askpass == "force"  # never a passphrase or host key dialog, whatever the program
        return name, "BatchMode=yes" in args
    assert used() == ("ssh", True)
    monkeypatch.setenv("GIT_SSH", str(tmp_path / "my ssh"))
    assert used()[0] == "my ssh"
    git(clone.repo, "config", "core.sshCommand", f"'{tmp_path / 'ssh'}' -i key")
    name, _, args = ssh()[-1]
    assert name == "ssh" and args.startswith("-i key ") and "BatchMode=yes" in args
    git(clone.repo, "config", "core.sshCommand", f"'{tmp_path / 'my ssh'}'")
    assert used()[0] == "my ssh"
    # A program without OpenSSH's options never receives one.
    monkeypatch.setenv("GIT_SSH_COMMAND", shlex.quote(str(tmp_path / "plink")))
    assert used() == ("plink", False)
    monkeypatch.setenv("GIT_SSH_COMMAND", shlex.quote(str(tmp_path / "ssh")))
    monkeypatch.setenv("GIT_SSH_VARIANT", "simple")
    assert used() == ("ssh", False)


@pytest.mark.parametrize("command", ["check", "changelog"])
def test_a_lookup_never_closes_projects_but_still_excludes_an_installation(clone, ssh, tmp_path, command):
    """migration/runtime.py refuses a project at once while the home lock is exclusive."""
    clone.cache.write_text(json.dumps({"checked_at": int(time.time()), "current": "1.0.9", "latest": "1.0.10",
                                       "available": True, "source": str(clone.repo), "error": None}))
    seen = tmp_path / "locks"
    (tmp_path / "ssh").write_text(f"""#!/usr/bin/env python3
import fcntl, os, sys
for mode in (fcntl.LOCK_SH, fcntl.LOCK_EX):
    fd = os.open({str(clone.manifest.parents[1] / ".director-install.lock")!r}, os.O_RDONLY)
    try:
        fcntl.flock(fd, mode | fcntl.LOCK_NB)
        print("free", file=open({str(seen)!r}, "a"))
    except BlockingIOError:
        print("held", file=open({str(seen)!r}, "a"))
    os.close(fd)
sys.exit(255)
""")
    update(*([command, "--max-age", "0"] if command == "check" else [command]))
    assert seen.read_text().split() == ["free", "held"]


@pytest.mark.parametrize("command", ["check", "changelog"])
def test_two_windows_can_look_at_once(clone, command):
    """Each git holds its ref locks for a moment here: a second fetch at that time fails, and its notes were lost."""
    release(clone)
    assert update("check")["available"]
    hook = clone.repo / ".git/hooks/reference-transaction"
    hook.parent.mkdir(exist_ok=True)
    hook.write_text('#!/bin/sh\ncat >/dev/null\n[ "$1" != prepared ] || sleep 0.5\n')
    hook.chmod(0o755)
    args = [command, "--max-age", "0"] if command == "check" else [command]
    with ThreadPoolExecutor(3) as pool:
        found = list(pool.map(lambda _: update(*args), range(3)))
    if command == "check":
        assert all(r["latest"] == "1.0.10" and r["available"] and not r["error"] for r in found)
        assert json.loads(clone.cache.read_text()) in found
    else:
        assert [r["releases"][0]["version"] for r in found] == ["1.0.10"] * 3


@pytest.mark.parametrize("branch", ["side", "main"])
def test_apply_refuses_a_branch_without_the_offered_release(clone, branch):
    c = clone
    if branch == "side":
        git(c.repo, "checkout", "-q", "-b", "side")
        git(c.repo, "push", "-q", "-u", "origin", "side")
        release(c)
    else:  # tagged, but not on main yet
        head = git(c.seed, "rev-parse", "HEAD")
        release(c)
        git(c.origin, "update-ref", "refs/heads/main", head)
    assert update("check")["latest"] == "1.0.10"
    message = update("apply", exit_code=1)
    assert ("side" in message and "does not contain v1.0.10" in message and "main" in message
            if branch == "side" else "v1.0.10 is not on main yet" in message)
    assert not c.calls.exists()


def test_apply_never_substitutes_an_intermediate_release(clone):
    c = clone
    release(c)
    head = git(c.seed, "rev-parse", "HEAD")
    release(c, "1.0.11")
    git(c.origin, "update-ref", "refs/heads/main", head)
    assert update("check")["latest"] == "1.0.11"
    assert "v1.0.11 is not on main" in update("apply", exit_code=1)
    assert not c.calls.exists()


@pytest.mark.parametrize("change", ["new release", "moved tag", "other window", "deleted tag"])
def test_apply_checks_the_exact_offer_before_moving_the_clone(clone, change):
    c = clone
    release(c)
    head = git(c.repo, "rev-parse", "HEAD")
    offer = update("check")
    commit = git(c.seed, "rev-parse", "HEAD")
    args = []
    if change in ("new release", "other window"):
        release(c, "1.0.11")
        if change == "other window":
            assert update("check", "--max-age", "0")["latest"] == "1.0.11"
            args = ["--offer", offer["latest"], commit]
    elif change == "moved tag":
        git(c.seed, "commit", "--allow-empty", "-m", "replacement")
        git(c.origin, "fetch", "-q", str(c.seed), "main:main")
        git(c.origin, "tag", "-f", "v1.0.10", "main")
    else:
        git(c.origin, "tag", "-d", "v1.0.10")
    assert "release changed" in update("apply", *args, exit_code=1)
    assert git(c.repo, "rev-parse", "HEAD") == head and not c.calls.exists()


def test_apply_checks_version_before_moving_the_clone(clone):
    c = clone
    release(c)
    git(c.origin, "tag", "v2.0.0")
    update("check")
    assert "VERSION" in update("apply", exit_code=1)
    assert (c.repo / "VERSION").read_text().strip() == "1.0.9" and not c.calls.exists()


def test_apply_release_stops_at_the_last_release(clone):
    c = clone
    release(c)
    tagged = git(c.seed, "rev-parse", "HEAD")
    git(c.seed, "commit", "--allow-empty", "-m", "not released")
    git(c.origin, "fetch", "-q", str(c.seed), "main:main")
    assert update("check")["commit"] == tagged
    assert update("apply")["to"] == "1.0.10"
    assert git(c.repo, "rev-parse", "HEAD") == tagged
    assert update("apply", "--release") == {"from": "1.0.9", "to": "1.0.10", "installer_changed": False, "restart_lead": True}
    calls = c.calls.read_text()
    update("apply", "--upstream")
    head = git(c.repo, "rev-parse", "HEAD")
    assert head == git(c.seed, "rev-parse", "HEAD") and c.calls.read_text() == calls + "\n"
    assert update("apply", "--release") == {"from": "1.0.9", "to": "1.0.9", "installer_changed": False, "restart_lead": False,
                                            "ahead": "v1.0.10"}
    assert git(c.repo, "rev-parse", "HEAD") == head and c.calls.read_text() == calls + "\n"


@pytest.mark.parametrize("tag", ["v1.0.11", "v1.0.10", "v1.0.11-test"])
def test_apply_release_believes_the_tags_of_the_remote_only(clone, tag):
    """A tag made in the clone, on a commit of main that no release has."""
    c = clone
    release(c)
    tagged = git(c.seed, "rev-parse", "HEAD")
    git(c.seed, "commit", "--allow-empty", "-m", "not released")
    git(c.origin, "fetch", "-q", str(c.seed), "main:main")
    git(c.repo, "fetch", "-q", "origin")
    git(c.repo, "tag", "-f", tag, "origin/main")
    assert update("apply", "--release")["to"] == "1.0.10" and git(c.repo, "rev-parse", "HEAD") == tagged


def test_apply_release_keeps_the_other_checks(clone):
    c = clone
    git(c.repo, "commit", "--allow-empty", "-m", "local")
    release(c)
    assert "Cannot fast-forward" in update("apply", "--release", exit_code=1)
    git(c.repo, "reset", "-q", "--hard", "HEAD~1")
    git(c.origin, "tag", "-d", "v1.0.9", "v1.0.10")
    git(c.repo, "tag", "-f", "v1.0.10", "origin/main")
    assert "No release found" in update("apply", "--release", exit_code=1)
    assert not c.calls.exists()


def test_a_message_nobody_can_receive_defers_nothing(clone, monkeypatch):
    """The lead of a project was closed, or its folder removed, with a message still waiting for it."""
    c, tab = clone, director_tab()
    linked(c)
    data = c.manifest.parent
    (data / "ticket-queue.json").write_text('{"events": [{"root": "/closed"}]}')
    (data / "leads.json").write_text(json.dumps({tab.lead["address"]: {"project": "/open"}}))
    monkeypatch.setenv("TEST_TERMS", json.dumps(list(vars(tab).values())))
    assert update("apply")["to"] == "1.0.10"
    (data / "ticket-queue.json").write_text('{"events": [{"root": "/open"}]}')
    assert "a send is pending" in update("apply", exit_code=1)


@pytest.mark.parametrize("name, age, deferred", [("events/old.json", 3600, False), ("events/new.json", 0, True),
                                                  ("ticket-queue.json", 3600, True)])
def test_a_damaged_private_file_is_named_and_an_old_one_defers_nothing(clone, name, age, deferred):
    """A send holds its claim 130 s. What was written long before cannot hold one, whatever it says."""
    c = clone
    linked(c)
    path = c.manifest.parent / name
    path.parent.mkdir(exist_ok=True)
    path.write_text('{"cla')
    os.utime(path, (time.time() - age,) * 2)
    result = update("apply", exit_code=1 if deferred else 0)
    assert (f"cannot read {path}" in result) if deferred else result["to"] == "1.0.10"


@pytest.fixture
def broken(clone):
    """A linked clone whose next release has an installer that fails while `broken` exists."""
    c = clone
    info = json.loads(c.manifest.read_text())
    c.manifest.write_text(json.dumps({**info, "mode": "link", "installed_at": 100}))
    (c.repo.parent / "broken").touch()
    (c.seed / "install.sh").write_text(f"#!/bin/sh\n[ \"$1\" != --check ] || exit 0\n[ ! -e '{c.repo.parent}/broken' ] || {{ echo boom >&2; exit 3; }}\n"
                                       'echo "$*" >> "$HERDR_APP_HOME/calls"\n')
    release(c)
    return c


def test_link_offers_a_failed_install_again(broken):
    c = broken
    assert "available" in update("check") and "boom" in update("apply", exit_code=1)
    assert (c.repo / "VERSION").read_text() == "1.0.10\n"
    for args in ((), (), ("--max-age", "0"), ()):
        result = update("check", *args)
        assert result["available"] is True and result["install_pending"] is True
        assert result["current"] == result["latest"] == "1.0.10" and result["error"] is None
    assert "boom" in update("apply", exit_code=1)
    assert update("check")["available"] is True
    (c.repo.parent / "broken").unlink()
    assert update("apply")["to"] == "1.0.10" and c.calls.read_text() == "--link\n"
    for args in ((), ("--max-age", "0")):
        result = update("check", *args)
        assert result["available"] is False and "install_pending" not in result


@pytest.mark.parametrize("repair", ["install", "release"])
def test_link_forgets_a_failed_install_after_a_manual_one(broken, repair):
    c = broken
    update("apply", exit_code=1)
    if repair == "install":  # ./install.sh by hand rewrites the manifest
        info = json.loads(c.manifest.read_text())
        c.manifest.write_text(json.dumps({**info, "installed_at": 200}))
        assert update("check")["available"] is False
    else:
        release(c, "1.0.11")
        result = update("check", "--max-age", "0")
        assert result["available"] is True and result["latest"] == "1.0.11"


def test_link_manual_pull_is_never_an_unfinished_install(broken):
    """The checkout moves without an installer run: normal in link mode, nothing to offer."""
    c = broken
    git(c.repo, "pull", "-q", "--ff-only")
    for args in ((), ("--max-age", "0"), ()):
        result = update("check", *args)
        assert result["current"] == "1.0.10" and result["available"] is False
        assert "install_pending" not in result


def test_link_unfinished_install_survives_an_offline_check(broken):
    c = broken
    update("apply", exit_code=1)
    away = c.origin.with_name("offline")
    c.origin.rename(away)
    assert update("check", "--max-age", "0")["error"]
    away.rename(c.origin)
    assert update("check", "--max-age", "0")["available"] is True


def test_a_failed_check_is_retried_after_ten_minutes(clone):
    release(clone)
    away = clone.origin.with_name("offline")
    clone.origin.rename(away)
    failed = update("check")
    away.rename(clone.origin)
    assert update("check") == failed
    clone.cache.write_text(json.dumps({**failed, "checked_at": int(time.time()) - 601}))
    assert update("check", "--max-age", "300")["available"] is True
    clone.cache.write_text(json.dumps({**failed, "checked_at": int(time.time()) - 601}))
    fresh = update("check")
    assert fresh["available"] is True and fresh["error"] is None
    old = {**fresh, "checked_at": int(time.time()) - 3500}  # other windows share an answer for an hour
    clone.cache.write_text(json.dumps(old))
    assert update("check") == old
    release(clone, "1.0.11")
    clone.cache.write_text(json.dumps({**old, "checked_at": int(time.time()) - 3601}))
    assert update("check")["latest"] == "1.0.11"


def test_apply_says_what_blocks_it(clone):
    c = clone
    git(c.repo, "commit", "--allow-empty", "-m", "local")
    message = update("apply", exit_code=1)
    assert "Nothing to update" in message and "1 local commit" in message
    git(c.repo, "reset", "-q", "--hard", "HEAD~1")
    for name in ("new.txt", "other.txt"):
        (c.seed / name).write_text("theirs")
        git(c.seed, "add", name)
    release(c)
    (c.repo / "new.txt").write_text("mine")
    message = update("apply", exit_code=1)
    assert "new.txt" in message and "other.txt" not in message and "untracked" in message
    assert (c.repo / "new.txt").read_text() == "mine" and not c.calls.exists()
    (c.repo / "new.txt").unlink()
    away = c.origin.with_name("offline")
    c.origin.rename(away)
    message = update("apply", exit_code=1)
    assert "Could not fetch" in message and str(c.repo) not in message and str(c.origin) not in message


def test_what_a_refusal_says_to_do_works(clone):
    """The guide says the same."""
    c = clone
    edit = c.repo / "install.sh"
    edit.write_text(edit.read_text() + "# mine\n")
    release(c)
    assert "git stash, then update" in update("apply", exit_code=1)
    git(c.repo, "stash")
    assert update("apply")["to"] == "1.0.10"
    git(c.repo, "stash", "pop")
    git(c.repo, "commit", "-qam", "mine")
    release(c, "1.0.11")
    assert "git pull --rebase there, then ./install.sh" in update("apply", exit_code=1)
    git(c.repo, "pull", "-q", "--rebase")
    # An update is still refused there, so nothing sends to it any more.
    message = update("apply", exit_code=1)
    assert "1 local commit. To install what it holds, run ./install.sh there" in message
    calls = c.calls.read_text()
    subprocess.run(["./install.sh"], cwd=c.repo, check=True, capture_output=True)
    assert c.calls.read_text() == calls + "\n" and (c.repo / "VERSION").read_text() == "1.0.11\n"
    guide = (CLI.parents[3] / "docs/updating.md").read_text()
    assert "git pull --rebase && ./install.sh" in guide and "git pull --rebase` there, then update" not in guide


def test_only_apply_has_more_time_to_fetch(clone, monkeypatch):
    import runpy
    tool = runpy.run_path(str(CLI))
    real = subprocess.run

    def slow(args, **kw):
        if "fetch" in args and kw["timeout"] < 16:
            raise subprocess.TimeoutExpired(args, kw["timeout"])
        assert kw["timeout"] < 180
        return real(args, **kw)

    monkeypatch.setitem(tool["git"].__globals__, "subprocess", SimpleNamespace(
        run=slow, DEVNULL=subprocess.DEVNULL, TimeoutExpired=subprocess.TimeoutExpired))
    with pytest.raises(tool["TimedOut"]):
        tool["git"](str(clone.repo), "fetch", "--quiet", "origin", "main", "--tags")
    assert tool["target_commit"](str(clone.repo))[0] == git(clone.repo, "rev-parse", "@{upstream}")


def test_a_git_timeout_never_shows_the_command(clone, monkeypatch):
    import runpy
    tool = runpy.run_path(str(CLI))
    scope = tool["check"].__globals__
    real = subprocess.run

    def run(args, **kw):
        if "ls-remote" in args or "fetch" in args:
            raise subprocess.TimeoutExpired(args, 15)
        return real(args, **kw)
    monkeypatch.setitem(scope, "subprocess", SimpleNamespace(run=run, DEVNULL=subprocess.DEVNULL,
                                                             TimeoutExpired=subprocess.TimeoutExpired))
    error = tool["check"](clone.cache, str(clone.repo), "1.0.9", 0)["error"]
    assert error == "Could not read release tags from origin. Check the remote and connection."
    with pytest.raises(ValueError, match="Could not fetch"):
        tool["target_commit"](str(clone.repo))


def cut_merge(clone, monkeypatch, during):
    """Run `apply` with a merge that passes its time limit, after `during` did what Git had time to do."""
    import runpy
    tool = runpy.run_path(str(CLI))
    real = subprocess.run

    def run(args, **kw):
        if "merge" in args:
            during(lambda: real(args, **kw))
            raise subprocess.TimeoutExpired(args, 15)
        return real(args, **kw)
    monkeypatch.setitem(tool["apply"].__globals__, "subprocess", SimpleNamespace(
        run=run, DEVNULL=subprocess.DEVNULL, TimeoutExpired=subprocess.TimeoutExpired))
    fds = tool["installation_locks"](clone.manifest.parent)
    try:
        return tool["apply"](clone.cache, str(clone.repo), "1.0.9", json.loads(clone.manifest.read_text()), *fds)
    finally:
        for fd in fds:
            os.close(fd)


def test_a_merge_cut_while_writing_files_does_not_blame_them(clone, monkeypatch):
    c = clone
    (c.seed / "new.txt").write_text("theirs")
    git(c.seed, "add", "new.txt")
    release(c)
    with pytest.raises(ValueError) as error:
        cut_merge(c, monkeypatch, lambda merge: (c.repo / "new.txt").write_text("theirs"))
    message = str(error.value)
    assert "15 seconds" in message and "git pull" in message
    assert "new.txt" not in message and "in the way" not in message and str(c.repo) not in message
    assert not c.calls.exists()


@pytest.mark.parametrize("mode", ["link", "copy"])
def test_a_merge_cut_after_the_clone_moved_is_still_installed(clone, monkeypatch, mode):
    """A post-merge hook of the user's own can outlast the limit once Git is done with the files."""
    c = clone
    c.manifest.write_text(json.dumps({**json.loads(c.manifest.read_text()), "mode": mode}))
    release(c)
    result = cut_merge(c, monkeypatch, lambda merge: merge())
    assert result["to"] == "1.0.10" and c.calls.read_text() == ("--link\n" if mode == "link" else "\n")


def test_a_failed_install_after_a_cut_merge_is_offered_again(broken, monkeypatch):
    c = broken
    with pytest.raises(ValueError, match="boom"):
        cut_merge(c, monkeypatch, lambda merge: merge())
    result = update("check", "--max-age", "0")
    assert result["available"] is True and result["install_pending"] is True and result["current"] == "1.0.10"
