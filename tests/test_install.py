"""Install and exercise real Git hooks, with all destinations under tmp_path."""
import json
import os
import shutil
import signal
import subprocess
import tempfile
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
HOOKS = ("post-merge", "post-checkout", "post-rewrite")


def script(path, body):
    path.write_text("#!/bin/sh\n" + body + "\n")
    path.chmod(0o755)


GIT_ENV = dict(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_AUTHOR_NAME="Test",
               GIT_AUTHOR_EMAIL="test@example.org", GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.org")


@pytest.fixture(scope="session")
def repositories(tmp_path_factory):
    """The seed and its clone, made once: each test gets a copy of both."""
    base = tmp_path_factory.mktemp("repositories")
    seed, repo = base / "seed", base / "my clone"

    def git(*args, cwd=repo):  # its maintenance in the background would move files during the copies
        subprocess.run(["git", "-c", "maintenance.auto=false", *args], cwd=cwd, env={**os.environ, **GIT_ENV}, capture_output=True, check=True)

    git("init", "-q", "-b", "main", seed, cwd=base)
    for folder in ("mods", "skill", "hooks", "migration"):
        shutil.copytree(ROOT / folder, seed / folder, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copy2(ROOT / "install.sh", seed)
    shutil.copy2(ROOT / "VERSION", seed)
    git("add", ".", cwd=seed)
    git("commit", "-qm", "base", cwd=seed)
    git("clone", "--no-local", "-q", seed, repo, cwd=base)
    git("checkout", "-qb", "next")
    (repo / "mods/director/main.js").write_text("// updated")
    (repo / "mods/director/lead/LEAD.md").write_text("new lead")
    (repo / "skill/director/SKILL.md").write_text("new skill")
    script(repo / "mods/director/bin/director-new", "echo updated")
    git("add", ".")
    git("commit", "-qm", "update")
    git("checkout", "-q", "main")
    for folder in (seed, repo):
        git("repack", "-adq", cwd=folder)  # few files to copy
    return base


@pytest.fixture
def clone(tmp_path, repositories):
    home = tmp_path / "home"
    home.mkdir()
    app, tools, skills = (home / name for name in ("herdr app", "my bin", "skills"))
    data = app / "data/director"
    data.mkdir(parents=True)
    for name in ("config.json", "state.json"):
        (data / name).write_text('{"keep": true}')
    script(home / "herdr-app", """
        echo "$@" >> "$HOME/checks"
        echo 'check output'
        if [ -e "$HOME/fail" ]; then echo 'check failed' >&2; exit 1; fi
        test "$1" = check && test -f "$2/mod.json"
    """)
    script(home / "hc", "exit 0")
    script(home / "touch", f'echo "$@" >> "$HOME/touches"\nexec "{shutil.which("touch")}" "$@"')
    env = dict(HOME=str(home), PATH=f"{home}:{os.environ['PATH']}", **GIT_ENV)
    repo = tmp_path / "my clone"

    def run(*args, cwd=repo, check=True, **extra):
        return subprocess.run(args, cwd=cwd, env={**env, **extra}, capture_output=True, text=True, check=check)

    def install(*flags, check=True, cwd=repo, **extra):
        # The next Git command won't inherit any of these overrides.
        return run("./install.sh", *flags, cwd=cwd, check=check, HERDR_APP_HOME=str(app), DIRECTOR_BIN=str(tools),
                   CLAUDE_SKILLS=str(skills), **extra)

    def git(*args, **kwargs):
        return run("git", *args, **kwargs)

    seed = tmp_path / "seed"
    for folder in (seed, repo):
        shutil.copytree(repositories / folder.name, folder, symlinks=True)
    git("remote", "set-url", "origin", seed)
    git("update-index", "-q", "--refresh")
    return SimpleNamespace(app=app, tools=tools, skills=skills, data=data, home=home, seed=seed,
                           repo=repo, install=install, git=git, run=run)


def hook_dir(c):
    return c.repo / ".git/hooks"


def manifest(c):
    return json.loads((c.data / "install.json").read_text())


@pytest.mark.parametrize("mode", ["copy", "link", "legacy-link"])
def test_lead_version_after_checkout_changes(clone, mode):
    c = clone
    linked = mode != "copy"
    c.install("--backup", *(["--link"] if linked else []))
    if mode == "legacy-link":
        info = manifest(c)
        del info["source"]
        (c.data / "install.json").write_text(json.dumps(info))
    original = manifest(c)["version"]
    version = c.repo / "VERSION"
    version.write_text("9.1.2\n")
    expected = "9.1.2" if linked else original

    def dev(*args):
        return c.run(c.tools / "director-dev", *args, HERDR_APP_HOME=str(c.app), HC_TERMINAL_ID="t1").stdout

    def entry():
        return json.loads((c.data / "leads.json").read_text())["t1"]

    dev("_lead", "start", c.data, c.repo, "codex")
    assert entry()["version"] == entry()["installed"]["version"] == expected
    version.write_text("9.1.3\n")
    current = "9.1.3" if linked else original
    assert f"current (lead v{expected}, installed v{current})" in dev("lead-sync")
    dev("lead-sync", "--ack")
    assert entry()["version"] == entry()["installed"]["version"] == current
    version.unlink()
    assert json.loads(dev("lead-sync", "--json"))["current_version"] == original
    assert manifest(c)["version"] == original


@pytest.mark.parametrize("flags", [[], ["--link"]])
def test_extra_claude_skills_on_install_and_lead_launch(clone, flags):
    c = clone
    work = c.home / ".claude-work"
    work.mkdir()
    custom = c.home / "other's account"
    existing = custom / "skills/director"
    existing.mkdir(parents=True)
    (existing / "mine").write_text("keep")
    (c.data / "config.json").write_text(json.dumps({"accounts": {
        "claude": ["~/.claude-work", str(custom), "~/missing"], "codex": [str(c.home)]}}))
    c.install("--backup", *flags)
    dest = work / "skills/director"
    issues = work / "skills/director-issues"
    assert issues.readlink() == c.skills / "director-issues"
    assert (custom / "skills/director-issues").readlink() == c.skills / "director-issues"
    assert dest.is_symlink() and dest.readlink() == c.skills / "director"
    assert (dest / "SKILL.md").is_file() and (dest / "LEAD.md").is_file()
    assert not (c.home / "missing").exists()
    for action in ("start", "resume"):
        dest.unlink()
        issues.unlink()
        for folder in (work, custom):
            c.run(c.tools / "director-dev", "_lead", action, c.data, c.repo, "claude",
                  HC_TERMINAL_ID="t1", CLAUDE_CONFIG_DIR=str(folder))
        assert dest.readlink() == c.skills / "director"
        assert issues.readlink() == c.skills / "director-issues"
        assert not existing.is_symlink() and (existing / "mine").read_text() == "keep"
    moved = c.home / "moved skills"
    c.run("./install.sh", *flags, HERDR_APP_HOME=str(c.app), DIRECTOR_BIN=str(c.tools), CLAUDE_SKILLS=str(moved))
    assert dest.readlink() == moved / "director"
    assert issues.readlink() == moved / "director-issues"
    c.install("--uninstall")
    assert not dest.is_symlink() and not issues.is_symlink() and (existing / "mine").read_text() == "keep"


# The hooks that check the guides. What they accept and refuse is in tests/test_docs.py.

GUIDE_HOOKS = {"commit-msg": "commit-msg-docs", "pre-push": "pre-push"}


def test_link_installs_the_hooks_for_every_worktree(clone):
    c = clone
    sibling = c.home / "sibling"
    c.git("worktree", "add", "-q", "--detach", sibling, "main")
    c.install("--link", cwd=sibling)
    for name, source in GUIDE_HOOKS.items():
        assert os.access(hook_dir(c) / name, os.X_OK) and (hook_dir(c) / name).read_bytes() == (ROOT / "hooks" / source).read_bytes()
    # A checkout without the scripts they run, such as this one, commits and pushes as before.
    (sibling / "mods/director/main.js").write_text("changed")
    c.git("commit", "-qam", "Change behavior", cwd=sibling)
    c.git("push", "-q", "origin", "HEAD:refs/heads/other", cwd=sibling)
    c.install("--uninstall", cwd=sibling)
    assert not any((hook_dir(c) / name).exists() for name in GUIDE_HOOKS)


def test_link_replaces_the_hook_of_an_earlier_version(clone):
    c = clone
    old = subprocess.run(["git", "show", "2dfed9d721b9ecb568c37a68b5b8a75909da9231:hooks/commit-msg-docs"], cwd=ROOT, capture_output=True, check=True).stdout
    c.git("rm", "-q", "hooks/commit-msg-docs")
    (c.repo / "hooks").mkdir(exist_ok=True)
    (c.repo / "hooks/commit-msg-docs").write_bytes(old)
    c.git("add", "hooks")
    c.git("commit", "-qm", "the hook as it was")
    (hook_dir(c) / "commit-msg").write_bytes(old)
    shutil.copy2(ROOT / "hooks/commit-msg-docs", c.repo / "hooks")
    c.install("--link")
    assert (hook_dir(c) / "commit-msg").read_bytes() == (ROOT / "hooks/commit-msg-docs").read_bytes()
    assert not (hook_dir(c) / "commit-msg.pre-director").exists()


def test_link_chains_an_existing_push_hook(clone):
    c = clone
    hook = hook_dir(c) / "pre-push"
    script(hook, 'cat >> "$HOME/pushed"\n[ ! -e "$HOME/stop" ]')
    original = hook.read_bytes()
    c.install("--link")
    c.git("push", "-q", "origin", "main:refs/heads/one")
    assert "refs/heads/one" in (c.home / "pushed").read_text()
    (c.home / "stop").touch()
    assert c.git("push", "-q", "origin", "main:refs/heads/two", check=False).returncode
    c.install("--uninstall")
    assert hook.read_bytes() == original and not hook.with_name("pre-push.pre-director").exists()


def test_link_chains_commit_msg_once_and_restores_it(clone):
    c = clone
    hook = hook_dir(c) / "commit-msg"
    script(hook, """
        head -n 1 "$1" >> "$HOME/log"
        if grep -q '^Reject' "$1"; then exit 7; fi
        printf '\\nDocs: internal change\\n' >> "$1"
    """)
    original = hook.read_bytes()
    c.install("--link")
    c.install("--link", "--no-hooks")
    backup = hook.with_suffix(".pre-director")
    assert backup.read_bytes() == original
    c.git("rm", "mods/director/main.js")
    assert c.git("commit", "-qm", "Reject", "-m", "Docs: reason", check=False).returncode
    c.git("commit", "-qm", "Accept")
    assert (c.home / "log").read_text().splitlines() == ["Reject", "Accept"]
    assert "Docs: internal change" in c.git("log", "-1", "--format=%B").stdout
    c.install("--uninstall")
    assert hook.read_bytes() == original and not backup.exists()


# Auto-update (opt-in hooks)

@pytest.mark.parametrize("linked", [False, True])
def test_merge_updates_same_mode_and_destinations(clone, linked):
    c = clone
    mod = c.app / "mods/director"
    c.install("--hooks", *(["--link"] if linked else []))
    assert (hook_dir(c) / "commit-msg").exists() == linked
    assert (mod / "main.js").read_text() != "// updated"
    result = c.git("merge", "-q", "next")
    assert result.stdout == ""
    # One line says what changed; the installer's own output is not shown.
    assert result.stderr.startswith("Director: updating the install (") and len(result.stderr.splitlines()) == 1
    assert "mods/director/bin/director-new, mods/director/lead/LEAD.md, mods/director/main.js, …" in result.stderr
    assert mod.is_symlink() == linked
    assert (mod / "main.js").read_text() == "// updated"
    assert (c.tools / "director-new").is_symlink() == linked
    assert os.access(c.tools / "director-new", os.X_OK)
    assert (c.skills / "director/SKILL.md").read_text() == "new skill"
    assert (c.data / "lead/LEAD.md").read_text() == "new lead"
    for name in ("config.json", "state.json"):
        assert (c.data / name).read_text() == '{"keep": true}'
    info = manifest(c)
    head = c.git("rev-parse", "HEAD").stdout.strip()
    assert info["version"] == (ROOT / "VERSION").read_text().strip() and info["commit"] == head
    assert info["source"] == str(c.repo.resolve())
    assert info["mode"] == ("link" if linked else "copy")
    assert str(c.tools / "director-new") in {e["path"] for e in info["files"]}
    assert len((c.home / "checks").read_text().splitlines()) == 2
    if linked:
        assert (c.home / "touches").read_text().splitlines() == [f"-h {mod}"] * 2
    else:
        assert not (c.home / "touches").exists()


@pytest.mark.parametrize("flags", [[], ["--link"]])
def test_an_update_brings_the_launcher_and_its_kept_code_never_counts_as_a_change(clone, flags):
    c = clone
    mod = c.app / "mods/director"
    c.git("rm", "-q", "mods/director/cached.py")
    c.git("commit", "-qm", "a version from before the launcher")
    c.install(*flags)
    assert not (mod / "cached.py").exists()
    c.git("revert", "--no-edit", "HEAD")
    c.install(*flags)
    assert mod.is_symlink() == bool(flags)
    assert (mod / "cached.py").read_bytes() == (ROOT / "mods/director/cached.py").read_bytes()
    before, cache = payload(c), c.home / "cache"
    for _ in range(2):
        c.run("python3", str(mod / "cached.py"), str(mod / "bin/director-watch"), "--help", XDG_CACHE_HOME=str(cache))
    assert len(list(cache.rglob("director-watch*.pyc"))) == 1
    assert payload(c) == before and c.git("status", "--porcelain").stdout == ""
    again = c.install(*flags)
    assert "backup" not in (again.stdout + again.stderr).lower()
    assert payload(c) == before


def test_default_install_adds_no_hooks(clone):
    c = clone
    result = c.install()
    assert "--hooks" in result.stdout
    assert all(not (hook_dir(c) / name).exists() for name in (*HOOKS, *GUIDE_HOOKS))
    c.git("merge", "-q", "next")
    assert (c.app / "mods/director/main.js").read_text() != "// updated"


def test_pull_new_tool_version(clone):
    c = clone
    c.install("--hooks")
    script(c.seed / "mods/director/bin/director-open", "echo updated")
    c.git("commit", "-qam", "update launcher", cwd=c.seed)
    c.git("pull", "-q", "--ff-only")
    assert (c.tools / "director-open").read_bytes() == (c.seed / "mods/director/bin/director-open").read_bytes()


def test_checkout_skip_and_retry(clone):
    c = clone
    c.install("--hooks")
    checks = c.home / "checks"
    initial = checks.read_text()
    c.git("checkout", "-q", "next", DIRECTOR_NO_AUTO_UPDATE="1")
    c.git("checkout", "-q", "main", DIRECTOR_NO_AUTO_UPDATE="1")
    c.git("checkout", "-q", "next", DIRECTOR_NO_AUTO_UPDATE="1")
    c.git("checkout", "--", "mods/director/main.js")
    assert checks.read_text() == initial
    (c.home / "fail").touch()
    result = c.git("checkout", "-qb", "retry")
    assert result.stderr.splitlines()[-1].startswith("Director: auto-update failed")
    (c.home / "fail").unlink()
    c.git("checkout", "-q", "next")
    assert (c.app / "mods/director/main.js").read_text() == "// updated"
    before = checks.read_text()
    c.git("checkout", "-qb", "docs")
    (c.repo / "README.md").write_text("docs")
    c.git("add", "README.md")
    c.git("commit", "-qm", "docs")
    c.git("checkout", "-q", "next")
    c.git("merge", "-q", "docs")
    assert checks.read_text() == before


def test_changed_installer_is_not_run(clone):
    c = clone
    c.git("checkout", "-qb", "evil", "next")
    (c.repo / "install.sh").write_text('#!/bin/sh\ntouch "$HOME/ran"\n')
    c.git("commit", "-qam", "changed installer")
    c.git("checkout", "-q", "main")
    c.install("--hooks")
    mod = c.app / "mods/director/main.js"
    initial = mod.read_text()
    result = c.git("checkout", "-q", "evil")
    assert "install.sh or hooks/ changed" in result.stderr and "git diff" in result.stderr
    assert not (c.home / "ran").exists() and mod.read_text() == initial
    result = c.git("checkout", "-q", "main")
    assert result.stderr == "" and mod.read_text() == initial


def test_diff_error_does_not_install(clone):
    c = clone
    c.install("--hooks")
    state = c.repo / ".git/director-install"
    fields = state.read_bytes().split(b"\0")
    fields[1] = b"0" * 40  # a commit that does not exist
    state.write_bytes(b"\0".join(fields))
    checks = (c.home / "checks").read_text()
    result = c.git("merge", "-q", "next")
    assert "could not compare" in result.stderr
    assert (c.home / "checks").read_text() == checks


def test_foreign_hooks_get_args_stdin_and_status(clone):
    c = clone
    for name in HOOKS:
        script(hook_dir(c) / name, f'echo "{name} $*" >> "$HOME/log"\ncat >> "$HOME/log"\nexit 7')
    c.install("--hooks")
    c.install("--hooks")
    # post-checkout's status is git checkout's status: the wrapper keeps it, with or without updates.
    result = c.git("checkout", "-qb", "branch", check=False, DIRECTOR_NO_AUTO_UPDATE="1")
    assert result.returncode == 1  # git reports a failing post-checkout as 1
    c.git("merge", "-q", "next")
    before = c.git("rev-parse", "HEAD").stdout.strip()
    (c.repo / "mods/director/main.js").write_text("// amended")
    c.git("commit", "--amend", "-qam", "amended")
    after = c.git("rev-parse", "HEAD").stdout.strip()
    log = (c.home / "log").read_text().splitlines()
    assert log[0].startswith("post-checkout ") and log[0].endswith(" 1")
    assert log[1:] == ["post-merge 0", "post-rewrite amend", f"{before} {after}"]
    assert (c.app / "mods/director/main.js").read_text() == "// amended"
    assert c.git("checkout", "-q", "main", check=False).returncode == 1


def test_existing_backup_keeps_both_hooks_intact(clone):
    c = clone
    hook = hook_dir(c) / "post-merge"
    backup = hook.with_suffix(".pre-director")
    script(hook, "echo original")
    script(backup, "echo backup")
    original = hook.read_bytes(), backup.read_bytes()
    assert "post-merge" in c.install("--hooks").stderr
    assert (hook.read_bytes(), backup.read_bytes()) == original


def test_rebase_and_sibling_worktree(clone):
    c = clone
    c.install("--hooks")
    initial = (c.home / "checks").read_text()
    c.git("worktree", "add", "-q", "--detach", c.home / "sibling", "next")
    assert (c.home / "checks").read_text() == initial
    (c.repo / "mods/director/lead/LEAD.md").write_text("local lead")
    c.git("commit", "-qam", "local")
    c.git("rebase", "-q", "next", "-X", "theirs")
    assert (c.app / "mods/director/main.js").read_text() == "// updated"
    assert (c.data / "lead/LEAD.md").read_text() == "local lead"


def test_no_hooks_restores_wrapped_hooks(clone):
    c = clone
    c.install("--check")
    assert not (c.app / "mods").exists()
    script(hook_dir(c) / "post-merge", "echo original")
    original = (hook_dir(c) / "post-merge").read_bytes()
    c.install("--hooks", "--link")
    assert (hook_dir(c) / "post-merge.pre-director").read_bytes() == original
    c.install("--no-hooks", "--link")
    assert (c.app / "mods/director").is_symlink()
    assert (hook_dir(c) / "post-merge").read_bytes() == original
    assert not (hook_dir(c) / "post-merge.pre-director").exists()
    assert all(not (hook_dir(c) / name).exists() for name in HOOKS if name != "post-merge")
    assert not (c.repo / ".git/director-install").exists()
    c.git("merge", "-q", "next")
    assert (c.app / "mods/director/main.js").read_text() == "// updated"  # linked: the checkout itself
    c.install()
    c.git("checkout", "-q", "main")
    assert (c.app / "mods/director/main.js").read_text() == "// updated"  # copied, no hook: not reinstalled


def test_edited_wrapper_is_left_in_place(clone):
    c = clone
    c.install("--hooks")
    hook = hook_dir(c) / "post-merge"
    hook.write_text(hook.read_text() + "echo mine\n")
    result = c.install("--no-hooks")
    assert "was edited" in result.stderr and hook.exists()
    assert not (hook_dir(c) / "post-checkout").exists()


def test_shared_hooks_stay_while_a_sibling_uses_them(clone):
    c = clone
    sibling = c.home / "sibling"
    c.git("worktree", "add", "-q", "--detach", sibling, "main")
    c.install("--hooks")
    c.install("--hooks", cwd=sibling)
    assert (c.repo / ".git/director-install").exists()
    c.install("--no-hooks")
    assert all((hook_dir(c) / name).exists() for name in HOOKS)
    c.install("--no-hooks", cwd=sibling)
    assert all(not (hook_dir(c) / name).exists() for name in HOOKS)


def test_hooks_from_older_installers_are_turned_off(clone):
    c = clone
    # What installers before opt-in left: their wrapper (a version from this repository's history) and a
    # state of five fields, written without asking.
    for name in HOOKS:
        shutil.copy2(c.repo / "hooks/auto-update", hook_dir(c) / name)
    state = c.repo / ".git/director-install"
    head = c.git("rev-parse", "HEAD").stdout.strip()
    state.write_bytes(b"\0".join(x.encode() for x in (head, "copy", str(c.app), str(c.tools), str(c.skills))) + b"\0")
    result = c.install()
    assert "now opt-in" in result.stdout
    assert not state.exists()
    assert all(not (hook_dir(c) / name).exists() for name in HOOKS)


def test_custom_hooks_path(clone):
    c = clone
    c.git("config", "core.hooksPath", "custom")
    result = c.install("--hooks", "--link")
    assert "core.hooksPath" in result.stderr
    assert not (c.repo / "custom").exists()
    assert all(not (hook_dir(c) / name).exists() for name in (*HOOKS, *GUIDE_HOOKS))
    assert (c.app / "mods/director/main.js").is_file()


# Ownership: the manifest, collisions, backups, pruning, uninstall

def test_preflight_changes_nothing(clone):
    c = clone
    (c.home / "hc").unlink()
    path = ":".join([str(c.home)] + [d for d in os.environ["PATH"].split(":") if d and not os.path.exists(f"{d}/hc")])
    result = c.install(check=False, PATH=path)
    assert result.returncode == 1 and "hc:" in result.stderr and "Nothing was changed" in result.stderr
    assert not (c.app / "mods").exists() and not (c.home / "checks").exists()
    script(c.home / "hc", "exit 0")
    script(c.home / "python3", "exit 1")  # answers the version check like Python 3.8 would
    result = c.install(check=False)
    assert result.returncode == 1 and "Python 3.9" in result.stderr
    assert not (c.app / "mods").exists()


def fake_git(c, version):
    script(c.home / "git", f"""
        if [ "$1" = --version ]; then echo '{version}'; exit 0; fi
        exec "{shutil.which("git")}" "$@"
    """)


@pytest.mark.parametrize("flags", [[], ["--upgrade", "--session", "test"], ["--migrate", "--session", "test"]])
def test_old_git_stops_before_any_change(clone, flags):
    c = clone
    shutil.rmtree(c.app)
    fake_git(c, "git version 2.30.9 (Apple Git-130)")
    result = c.install(*flags, check=False)
    assert result.returncode == 1 and "Nothing was changed" in result.stderr
    assert "2.30.9" in result.stderr and "Git 2.31 or later" in result.stderr
    assert not (c.home / "checks").exists()
    assert not c.app.exists() and not c.tools.exists() and not c.skills.exists()


@pytest.mark.parametrize("version", [
    "git version 2.31.0", "2.31.0.windows.1", "git version 2.39.5 (Apple Git-154)", "git version 3.0.0",
])
def test_supported_git_installs(clone, version):
    fake_git(clone, version)
    clone.install()
    assert manifest(clone)["commit"] == clone.git("rev-parse", "HEAD").stdout.strip()


def test_unknown_git_version_stops_before_install(clone):
    fake_git(clone, "git version unknown")
    result = clone.install(check=False)
    assert result.returncode == 1 and "Git 2.31 or later" in result.stderr
    assert not (clone.home / "checks").exists()


def test_old_git_allows_check_rollback_and_uninstall(clone):
    fake_git(clone, "git version 2.9.0")
    clone.install("--check")
    assert "No previous copy installation" in clone.install("--rollback", check=False).stderr
    clone.install("--uninstall")


def test_help(clone):
    result = clone.install("--help")
    assert "--uninstall" in result.stdout and not (clone.app / "mods").exists()
    assert clone.install("--bogus", check=False).returncode == 1


@pytest.mark.parametrize("engines, advice", [
    ((), "Install one and sign in to it"),
    (("claude",), "Codex CLI not found. Claude Code is enough: in Settings -> Agents, open Claude Code and click Use by default."),
    (("codex",), "Claude Code not found. Codex is enough: in Settings -> Tech lead, choose Codex beside Agent, then click Start lead."),
    (("claude", "codex"), None),
])
def test_engine_advice_and_opening_instructions(clone, engines, advice):
    c = clone
    for tool in ("bash", "dirname", "chmod", "git", "python3"):
        (c.home / tool).symlink_to(shutil.which(tool))
    for engine in engines:
        script(c.home / engine, "exit 1")
    result = c.install(PATH=str(c.home))
    assert result.stdout.splitlines()[-1] == "Open it in Herdr: New tab -> Director (or search Director in the palette)."
    if not engines:
        assert "Neither Claude Code nor the Codex CLI" in result.stdout and advice in result.stdout
    else:
        assert not result.stderr
        if advice:
            assert advice in result.stdout
        else:
            assert "not found" not in result.stdout


def test_unowned_paths_are_refused_or_backed_up(clone):
    c = clone
    mine = c.app / "mods/director/notes.txt"
    mine.parent.mkdir(parents=True)
    mine.write_text("mine")
    c.tools.mkdir()
    script(c.tools / "director-dev", "echo my own director-dev")
    result = c.install(check=False)
    assert result.returncode == 1
    assert str(c.app / "mods/director") in result.stderr and str(c.tools / "director-dev") in result.stderr
    assert "--backup" in result.stderr
    assert mine.read_text() == "mine" and "my own" in (c.tools / "director-dev").read_text()
    assert not (c.tools / "director-open").exists() and not (c.data / "install.json").exists()
    assert not (c.app / "programs.json").exists()
    c.install("--backup")
    saved = list((c.data / "backup").iterdir())
    assert len(saved) == 1
    assert (saved[0] / "mods/director/notes.txt").read_text() == "mine"
    assert "my own" in (c.tools / "director-dev").read_text()
    assert str(c.tools / "director-dev") not in {e["path"] for e in manifest(c)["files"]}
    assert (c.app / "mods/director/mod.json").is_file() and not mine.exists()


def test_identical_unowned_paths_are_adopted(clone):
    c = clone
    c.install("--link")
    (c.data / "install.json").unlink()
    c.install("--link")
    assert str(c.app / "mods/director") in {e["path"] for e in manifest(c)["files"]}


def test_changed_owned_file_is_backed_up(clone):
    c = clone
    c.install()
    playbook = c.data / "lead/LEAD.md"
    playbook.write_text("# my patch\n")
    skill = c.skills / "director/SKILL.md"
    other = c.skills / "director/notes.md"
    other.write_text("mine")
    c.install()
    assert playbook.read_bytes() == (c.repo / "mods/director/lead/LEAD.md").read_bytes()
    saved = list((c.data / "backup").iterdir())
    assert len(saved) == 1 and (saved[0] / "data/director/lead/LEAD.md").read_text() == "# my patch\n"
    assert skill.is_file() and other.read_text() == "mine"  # the skill folder is not wiped


def test_removed_tools_are_pruned(clone):
    c = clone
    c.git("checkout", "-q", "next")
    c.install()
    c.git("checkout", "-q", "main")
    c.install()
    assert not (c.tools / "director-new").exists()
    assert str(c.tools / "director-new") not in {e["path"] for e in manifest(c)["files"]}
    c.git("checkout", "-q", "next")
    c.install()
    (c.tools / "director-new").write_text("# changed")
    c.git("checkout", "-q", "main")
    result = c.install()
    assert (c.tools / "director-new").read_text() == "# changed" and "left in place" in result.stdout


def test_no_bin(clone):
    c = clone
    c.install()
    assert (c.tools / "director-dev").is_file()
    c.install("--no-bin")
    assert not any(c.tools.iterdir())
    assert manifest(c)["options"] == {"bin": False}
    assert (c.app / "mods/director/bin/director-dev").is_file()
    assert all("director" in p.name for p in (c.app / "mods/director/bin").iterdir() if p.is_file())


def test_overlapping_destination_is_refused(clone):
    c = clone
    result = c.run("./install.sh", check=False, HERDR_APP_HOME=str(c.repo), DIRECTOR_BIN=str(c.tools),
                   CLAUDE_SKILLS=str(c.skills))
    assert result.returncode == 1 and "overlaps this checkout" in result.stderr
    assert c.git("status", "--porcelain").stdout == ""


def test_json_is_merged_atomically(clone):
    c = clone
    c.app.mkdir(exist_ok=True)
    real = c.home / "dotfiles/programs.json"
    real.parent.mkdir()
    real.write_text(json.dumps({"theme": "dark", "programs": {
        "other": {"name": "Other", "run": ["x"]},
        "director": {"name": "My Director", "tint": True, "pinned": True}}}))
    real.chmod(0o600)
    (c.app / "programs.json").symlink_to(real)
    (c.app / "keys.json").write_text(json.dumps({"global": {"ctrl-q": "quit"}}))
    c.install()
    assert (c.app / "programs.json").is_symlink()
    data = json.loads(real.read_text())
    assert data["theme"] == "dark" and data["programs"]["other"] == {"name": "Other", "run": ["x"]}
    entry = data["programs"]["director"]
    assert entry["name"] == "My Director" and entry["tint"] is True and entry["pinned"] is True
    assert entry["run"] == [str(c.app / "mods/director/bin/director-open"), "--menu", "--home", str(c.app)]
    assert real.stat().st_mode & 0o777 == 0o600
    keys = json.loads((c.app / "keys.json").read_text())
    assert keys["global"] == {"ctrl-q": "quit"} and keys["mod:director"]["ctrl-s"] == "director.save"
    assert not [p for p in c.app.iterdir() if p.name.startswith(".")]  # no temp file left


def test_invalid_json_stops_before_any_change(clone):
    c = clone
    c.app.mkdir(exist_ok=True)
    (c.app / "keys.json").write_text("{not json")
    result = c.install(check=False)
    assert result.returncode == 1 and "keys.json is not valid JSON" in result.stderr
    assert not (c.app / "mods").exists() and not (c.tools).exists() and not (c.app / "programs.json").exists()
    (c.app / "keys.json").write_text("[]")
    assert c.install(check=False).returncode == 1


def test_default_home_keeps_short_menu_command(clone):
    c = clone
    c.run("./install.sh")
    app = c.home / ".config/herdr-app"
    run = json.loads((app / "programs.json").read_text())["programs"]["director"]["run"]
    assert run == [str(app / "mods/director/bin/director-open"), "--menu"]


def test_menu_targets_installed_home_for_every_call(clone):
    c = clone
    c.install("--link", "--no-bin")
    run = json.loads((c.app / "programs.json").read_text())["programs"]["director"]["run"]
    script(c.home / "herdr-app", """
        echo "$HERDR_APP_HOME ${2:-$1}" >> "$HOME/calls"
        echo '{"spaces":[{"tabs":[{"id":"test","terminals":[{"terminal":"t4"}]}]}]}'
    """)
    c.run(*run, HC_TERMINAL_ID="t4")  # no HERDR_APP_HOME in the menu's terminal
    calls = (c.home / "calls").read_text().splitlines()
    assert calls == [f"{c.app} {cmd}" for cmd in ("ls", "tab.new", "ls", "tab.close")]


@pytest.mark.parametrize("short", [True, False])
def test_older_install_without_manifest_is_adopted(clone, short):
    c = clone
    # What installers before the manifest left: copies, an install.json without "files", the old menu entry.
    c.install()
    info = manifest(c)
    for key in ("files", "json", "options", "created"):
        del info[key]
    (c.data / "install.json").write_text(json.dumps(info))
    (c.app / "mods/director/main.js").write_text("// older")
    data = json.loads((c.app / "programs.json").read_text())
    launcher = str(c.app / "mods/director/bin/director-open")
    data["programs"]["director"].update(name="Director", icon="mods/director/director.svg")
    data["programs"]["director"]["run"] = ["director-open"] if short else [launcher, "--menu"]
    (c.app / "programs.json").write_text(json.dumps(data))
    c.install()
    assert (c.app / "mods/director/main.js").read_bytes() == (c.repo / "mods/director/main.js").read_bytes()
    saved = list((c.data / "backup").iterdir())
    assert (saved[0] / "mods/director/main.js").read_text() == "// older"
    program = json.loads((c.app / "programs.json").read_text())["programs"]["director"]
    assert program["name"] == "Director"
    assert program["icon"] == "mods/director/brand/Director-icon.svg"
    assert (c.app / program["icon"]).is_file()
    assert program["run"] == [launcher, "--menu", "--home", str(c.app)]


@pytest.mark.parametrize("upgrade", [False, True])
def test_previous_manifest_without_created_keeps_files(clone, upgrade):
    c = clone
    c.install()
    info = manifest(c)
    del info["created"]
    program = info["json"]["programs.json"]
    program["run"] = [str(c.app / "mods/director/bin/director-open"), "--menu"]
    (c.data / "install.json").write_text(json.dumps(info))
    (c.app / "programs.json").write_text(json.dumps({"programs": {"director": program}}))
    if upgrade:
        c.install()
        assert manifest(c)["json"]["programs.json"]["run"] == program["run"] + ["--home", str(c.app)]
    c.install("--uninstall")
    for name in ("programs.json", "keys.json"):
        assert json.loads((c.app / name).read_text()) == {}


def test_install_adopts_empty_objects_left_by_old_uninstaller(clone):
    c = clone
    (c.app / "programs.json").write_text("{}")
    (c.app / "keys.json").write_text(" \n{\t }\n")
    c.install()
    assert manifest(c)["created"] == {"programs.json": True, "keys.json": True}
    c.install()
    c.install("--uninstall")
    assert not (c.app / "programs.json").exists()
    assert not (c.app / "keys.json").exists()


@pytest.mark.parametrize("existing, content, remaining", [
    ("programs.json", {"programs": {}}, {}),  # uninstall prunes the empty programs section
    ("keys.json", {"global": {}}, {"global": {}}),
])
def test_uninstall_removes_only_created_empty_files_after_reinstall(clone, existing, content, remaining):
    c = clone
    created = "keys.json" if existing == "programs.json" else "programs.json"
    (c.app / existing).write_text(json.dumps(content))
    c.install()
    c.install()
    assert manifest(c)["created"] == {existing: False, created: True}
    c.install("--uninstall")
    assert json.loads((c.app / existing).read_text()) == remaining
    assert not (c.app / created).exists()


def test_uninstall_keeps_user_additions_in_created_files(clone):
    c = clone
    (c.app / "keys.json").write_text("{}")
    c.install()
    programs = json.loads((c.app / "programs.json").read_text())
    programs["programs"]["director"]["pinned"] = True
    (c.app / "programs.json").write_text(json.dumps(programs))
    keys = json.loads((c.app / "keys.json").read_text())
    keys["global"] = {"ctrl-q": "quit"}
    (c.app / "keys.json").write_text(json.dumps(keys))
    c.install("--uninstall")
    assert json.loads((c.app / "programs.json").read_text()) == programs
    assert json.loads((c.app / "keys.json").read_text()) == {"global": keys["global"]}


def test_install_and_uninstall_write_through_symlinked_json_files(clone):
    c = clone
    paths = [c.app / name for name in ("programs.json", "keys.json")]
    for path in paths:
        target = c.home / path.name
        target.write_text("{}")
        target.chmod(0o600)
        path.symlink_to(target)
    c.install()
    assert manifest(c)["created"] == {"programs.json": False, "keys.json": False}
    assert json.loads((c.home / "programs.json").read_text())["programs"]["director"]["name"] == "Director"
    assert json.loads((c.home / "keys.json").read_text())["mod:director"]["ctrl-s"] == "director.save"
    for path in paths:
        assert path.readlink() == c.home / path.name
        assert path.stat().st_mode & 0o777 == 0o600
    c.install("--uninstall")
    for path in paths:
        assert path.readlink() == c.home / path.name
        assert path.stat().st_mode & 0o777 == 0o600
        assert json.loads(path.read_text()) == {}


def test_broken_json_symlink_stops_before_any_change(clone):
    c = clone
    path = c.app / "keys.json"
    target = c.home / "missing.json"
    path.symlink_to(target)
    result = c.install(check=False)
    assert result.returncode == 1
    assert f"{path} is a broken symlink: fix it, then rerun (nothing was changed)." in result.stderr
    assert path.readlink() == target and not target.exists()
    assert not (c.app / "programs.json").exists() and not (c.app / "mods").exists()


@pytest.mark.parametrize("reinstall", [False, True])
def test_uninstall_keeps_replacement_symlink_and_removes_already_empty_file(clone, reinstall):
    c = clone
    c.install()
    keys = c.app / "keys.json"
    target = keys.rename(c.home / "my-keys.json")
    keys.symlink_to(target)
    if reinstall:
        c.install()
        assert manifest(c)["created"]["keys.json"] is False
    (c.app / "programs.json").write_text("{}")
    c.install("--uninstall")
    assert keys.is_symlink() and json.loads(target.read_text()) == {}
    assert not (c.app / "programs.json").exists()


def test_uninstall_keeps_settings_and_changes(clone):
    c = clone
    c.app.mkdir(exist_ok=True)
    (c.app / "keys.json").write_text(json.dumps({"global": {"ctrl-q": "quit"}}))
    c.install("--hooks")
    (c.skills / "director/LEAD.md").write_text("my notes")
    result = c.install("--uninstall")
    assert not (c.app / "mods/director").exists() and not any(c.tools.iterdir())
    assert not (c.data / "lead").exists() and not (c.data / "install.json").exists()
    assert (c.skills / "director/LEAD.md").read_text() == "my notes" and "left in place" in result.stdout
    assert not (c.skills / "director/SKILL.md").exists()
    for name in ("config.json", "state.json"):
        assert (c.data / name).read_text() == '{"keep": true}'
    assert json.loads((c.app / "keys.json").read_text()) == {"global": {"ctrl-q": "quit"}}
    assert not (c.app / "programs.json").exists()
    assert all(not (hook_dir(c) / name).exists() for name in HOOKS)
    assert not (c.repo / ".git/director-install").exists()
    assert "Nothing to uninstall" in c.install("--uninstall").stdout


def uninstall_while(c, point, body):
    """Uninstall while something else runs `body` at `point`."""
    indent = point[:len(point) - len(point.lstrip())]
    patch_installer(c, point, "".join(f"{indent}{line}\n" for line in body.splitlines()) + point)
    result = c.install("--uninstall")
    c.git("restore", "install.sh")
    return result


def test_uninstall_keeps_what_is_edited_while_it_runs(clone):
    c = clone
    c.install()
    tool, note = c.tools / "director-ticket", c.app / "mods/director/my-file.txt"
    said = uninstall_while(c, "    publish()\n", f"Path({str(tool)!r}).write_text('mine')\nPath({str(note)!r}).write_text('mine')").stdout
    assert tool.read_text() == note.read_text() == "mine"
    for path in (tool, note.parent):
        assert f"{path} has your changes: left in place" in said
    assert [p.name for p in c.tools.iterdir()] == ["director-ticket"] and not (c.data / "lead").exists()
    assert not list(c.data.glob("removed/*/*/director-ticket"))


def test_uninstall_keeps_what_is_edited_during_the_last_look(clone):
    """An editor that holds a file open writes to it wherever it is."""
    c = clone
    c.install()
    tool, note = c.tools / "director-ticket", c.app / "mods/director/my-file.txt"
    uninstall_while(c, "        ours = fingerprint(aside) == expected\n",
                    "if path.name == 'director-ticket': aside.write_text('mine')\n"
                    "if path.name == 'director' and path.parent.name == 'mods': (aside / 'my-file.txt').write_text('mine')")
    assert tool.read_text() == note.read_text() == "mine"
    assert not list(c.data.glob("removed/*/*/director-ticket"))


def test_uninstall_loses_neither_of_two_changes_at_once(clone):
    c = clone
    c.install()
    tool = c.tools / "director-ticket"
    said = uninstall_while(c, "        ours = fingerprint(aside) == expected\n",
                           "if path.name == 'director-ticket':\n    aside.write_text('first')\n    path.write_text('second')").stderr
    kept, = c.data.glob("removed/*/*/director-ticket")
    assert tool.read_text() == "second" and kept.read_text() == "first" and f"kept in {kept}" in said


def a_day_later(c):
    for listed in c.data.glob("removed/*/files.json"):
        os.utime(listed, (listed.stat().st_mtime - 90000,) * 2)


@pytest.mark.parametrize("again", ["install", "--uninstall"])
def test_what_an_uninstall_removed_can_still_be_saved_for_a_day(clone, again):
    """An editor keeps the file open, and saves after the last look."""
    c = clone
    c.install()
    names = {e["label"] for e in manifest(c)["files"] if e["fp"]["kind"] != "link"}
    flags = [] if again == "install" else [again]
    with (c.app / "mods/director/bin/director-accounts").open("r+b", buffering=0) as editor, \
            (c.tools / "director-ticket").open("rb") as reader:
        said = c.install("--uninstall")
        folder, = c.data.glob("removed/*")
        assert payload(c) == {} and str(folder) in said.stderr and str(folder) not in said.stdout
        assert len(json.loads((folder / "files.json").read_text())) == len(names)
        editor.write(b"edit saved")
        c.install(*flags)  # the same day: all of it stays
        assert os.fstat(reader.fileno()).st_nlink == 1
        a_day_later(c)
        said = c.install(*flags).stderr
        edited, = folder.glob("*/director")
        assert (edited / "bin/director-accounts").read_bytes().startswith(b"edit saved") and f"{edited} was edited" in said
        assert os.fstat(reader.fileno()).st_nlink == 0
        assert {p.name for p in folder.iterdir()} == {"files.json", edited.parent.name}
    shutil.rmtree(edited)
    c.install(*flags)
    assert not (c.data / "removed").exists()


def test_an_uninstall_of_links_leaves_nothing_to_delete_later(clone):
    clone.install("--link")
    assert clone.install("--uninstall").stderr == "" and not (clone.data / "removed").exists()


@pytest.mark.skipif(not os.access("/dev/shm", os.W_OK), reason="needs a second disk")
def test_an_uninstall_moves_nothing_to_another_disk(clone, tmp_path):
    c = clone
    if os.stat("/dev/shm").st_dev == tmp_path.stat().st_dev:
        pytest.skip("the same disk")
    with tempfile.TemporaryDirectory(dir="/dev/shm") as other:
        c.tools, c.skills = Path(other) / "bin", Path(other) / "skills"

        def install(*flags):
            return c.run("./install.sh", *flags, HERDR_APP_HOME=str(c.app), DIRECTOR_BIN=str(c.tools), CLAUDE_SKILLS=str(c.skills))
        install()
        said = install("--uninstall").stderr
        for folder in (c.tools, c.skills):
            kept, = folder.iterdir()
            assert kept.name.startswith(".director-") and str(kept) in said
        a_day_later(c)
        install()
        assert not list(Path(other).glob("*/.director-*")) and not (c.data / "removed").exists()
        assert {p.name for p in c.skills.iterdir()} == {"director", "director-issues"}


@pytest.mark.parametrize("name", ["SIGKILL", "SIGTERM"])
def test_uninstall_stopped_while_it_removes_loses_nothing(clone, name):
    c = clone
    c.install()
    tool = c.tools / "director-ticket"
    before = tool.read_bytes()
    interrupt(c, name, "        ours = fingerprint(aside) == expected\n", "--uninstall")
    kept = list(c.data.glob("removed/*/*/*"))
    assert len(kept) == (name == "SIGKILL") and (tool.read_bytes() == before or kept[0].read_bytes() == before)
    said = c.install("--uninstall").stderr
    assert payload(c) == {} and not (c.data / "install.json").exists()
    assert all(p.exists() and str(p.parents[1]) in said for p in kept)


def test_uninstall_keeps_a_changed_menu_entry(clone):
    c = clone
    c.install()
    data = json.loads((c.app / "programs.json").read_text())
    data["programs"]["director"]["name"] = "Mine"
    (c.app / "programs.json").write_text(json.dumps(data))
    result = c.install("--uninstall")
    assert json.loads((c.app / "programs.json").read_text())["programs"]["director"]["name"] == "Mine"
    assert "left in place" in result.stdout


TOOLS = ("herdr-director", *("director-" + name for name in (
    "a2a", "accounts", "acp", "agents", "chat", "connect", "dev", "forge", "github", "issue", "local", "open", "restart-lead", "sign", "status", "statusline", "team", "ticket", "update", "watch", "workflow")))


@pytest.mark.parametrize("flags", [[], ["--link"]])
def test_director_commands_install_rerun_and_remove(clone, flags):
    c = clone
    c.install("--check")
    assert not c.tools.exists()
    c.install(*flags)
    first = manifest(c)["files"]
    c.install(*flags)
    assert manifest(c)["files"] == first
    paths = {e["path"] for e in first}
    for directory in (c.tools, c.app / "mods/director/bin"):
        assert {p.name for p in directory.iterdir() if p.is_file()} == set(TOOLS)
        for cmd in TOOLS:
            tool = directory / cmd
            assert os.access(tool, os.X_OK)
            assert tool.read_bytes() == (c.repo / "mods/director/bin" / tool.name).read_bytes()
            assert str(c.tools / tool.name) in paths
    books = {"director": "LEAD.md", "director-issues": "ISSUES.md"}
    assert {p.name for p in c.skills.iterdir()} == set(books)
    for name, book in books.items():
        skill = c.skills / name / "SKILL.md"
        source = c.repo / "mods/director/lead" / book
        assert f"name: {name}\n" in skill.read_text()
        assert skill.read_bytes() == (c.repo / "skill" / name / "SKILL.md").read_bytes()
        assert skill.is_symlink() == (c.skills / name / book).is_symlink() == bool(flags)
        for folder in (c.skills / name, c.data / "lead", c.app / "mods/director/lead"):
            assert (folder / book).read_bytes() == source.read_bytes()
    c.install("--uninstall")
    assert not any(c.tools.iterdir()) and not any(c.skills.iterdir())


def test_check_validates_bundled_commands_and_skills(clone):
    for name in ("mods/director/bin/director-dev", "mods/director/bin/director-ticket",
                 "mods/director/bin/director-issue", "mods/director/bin/director-github",
                 "skill/director-issues/SKILL.md", "mods/director/lead/ISSUES.md", "mods/director/lead/AWAY.md",
                 "mods/director/lead/REQUESTS.md"):
        path = clone.repo / name
        path.rename(path.with_suffix(".missing"))
        result = clone.install("--check", check=False)
        assert result.returncode and name in result.stderr
        path.with_suffix(".missing").rename(path)


@pytest.mark.parametrize("flags", [[], ["--link"]])
@pytest.mark.parametrize("conflict", ["foreign", "edited"])
@pytest.mark.parametrize("name,doc,other", [("director-issues", "ISSUES.md", "director"),
                                            ("director", "LEAD.md", "director-issues")])
def test_skill_conflict_is_isolated(clone, flags, conflict, name, doc, other):
    c = clone
    primary = c.skills / name
    skill = primary / "SKILL.md"
    book = primary / doc
    if conflict == "foreign":
        primary.mkdir(parents=True)
    else:
        c.install(*flags)
        book.unlink()
        (c.repo / "skill" / name / "SKILL.md").write_text("update")
    book.write_text("my notes")
    account = c.home / ".claude-team"
    account.mkdir()
    (account / ".credentials.json").touch()
    result = c.install("--backup", *flags)
    assert str(primary) in result.stderr and book.read_text() == "my notes"
    if conflict == "foreign":
        assert not skill.exists()
    elif not flags:
        assert skill.read_text() != "update"
    usable = account / "skills" / other
    assert usable.readlink() == c.skills / other
    assert not os.path.lexists(account / "skills" / name)
    usable.unlink()
    c.run(c.tools / "director-dev", "_lead", "start", c.data, c.repo, "claude",
          HC_TERMINAL_ID="t1", CLAUDE_CONFIG_DIR=str(account))
    assert usable.readlink() == c.skills / other
    assert not os.path.lexists(account / "skills" / name)
    c.install("--uninstall")
    assert book.read_text() == "my notes" and not skill.exists()


def test_foreign_command_inside_the_mod_is_not_overwritten(clone):
    c = clone
    c.install()
    tool = c.app / "mods/director/bin/director-dev"
    tool.unlink()
    tool.write_text("foreign")
    result = c.install("--backup", check=False)
    assert result.returncode and str(tool) in result.stderr and tool.read_text() == "foreign"
    # What it advises works.
    assert f"move {c.app / 'mods/director'} out of Herdr's folder" in result.stderr
    (c.app / "mods/director").rename(c.home / "aside")
    c.install()
    assert tool.read_bytes() == (c.repo / "mods/director/bin/director-dev").read_bytes()


def test_bin_alias_conflict_and_foreign_paths(clone):
    c = clone
    alt = c.home / "alt bin"
    alt.mkdir()
    foreign = alt / "director-ticket"
    script(foreign, "echo mine")
    equal = alt / "director-dev"
    equal.symlink_to("custom-dev")
    skill = c.skills / "director"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("mine")
    env = dict(HERDR_APP_HOME=str(c.app), DIRECTOR_BIN=str(alt), CLAUDE_SKILLS=str(c.skills))
    for _ in range(2):
        result = c.run("./install.sh", "--backup", **env)
        assert str(foreign) in result.stderr and str(skill) in result.stderr
        assert (alt / "director-update").is_file() and not c.tools.exists()
        assert not (skill / "LEAD.md").exists()
        assert not {str(equal), str(foreign)}.intersection(e["path"] for e in manifest(c)["files"])
    c.run("./install.sh", **env)
    assert not c.tools.exists()
    edited = alt / "director-status"
    edited.unlink()
    edited.write_text("custom")
    c.run("./install.sh", "--backup", **env)
    c.run("./install.sh", "--uninstall", **env)
    assert "echo mine" in foreign.read_text() and equal.is_symlink() and edited.read_text() == "custom"
    assert (skill / "SKILL.md").read_text() == "mine"


@pytest.mark.parametrize("flags", [[], ["--link"]])
def test_account_link_ownership_and_discovery(clone, flags):
    c = clone
    discovered = c.home / ".claude-team"
    discovered.mkdir()
    (discovered / ".credentials.json").touch()
    (discovered / "skills").mkdir()
    foreign = discovered / "skills/director"
    foreign.symlink_to(c.skills / "director")  # identical but never installed by us
    c.install(*flags)
    assert foreign.is_symlink()
    assert str(foreign) not in {e["path"] for e in manifest(c)["files"]}
    late = c.home / "selected after install"
    other = c.home / "another account"
    late.mkdir()
    other.mkdir()

    def launch(account):
        c.run(c.tools / "director-dev", "_lead", "resume", c.data, c.repo, "claude",
              HC_TERMINAL_ID="t2", CLAUDE_CONFIG_DIR=str(account))

    launch(late)
    launch(other)
    new = late / "skills/director"
    edited = other / "skills/director"
    new_issues = late / "skills/director-issues"
    assert new_issues.readlink() == c.skills / "director-issues"
    assert new.readlink() == edited.readlink() == c.skills / "director"
    edited.unlink()
    edited.symlink_to(c.home / "foreign")
    launch(other)
    assert edited.readlink() == c.home / "foreign"
    moved = c.home / "second skills"
    c.run("./install.sh", *flags, HERDR_APP_HOME=str(c.app), DIRECTOR_BIN=str(c.tools), CLAUDE_SKILLS=str(moved))
    assert new_issues.readlink() == moved / "director-issues"
    assert new.readlink() == moved / "director" and edited.readlink() == c.home / "foreign"
    assert foreign.readlink() == c.skills / "director"
    c.install("--uninstall")
    assert foreign.is_symlink() and edited.is_symlink() and not new.is_symlink()
    assert not new_issues.is_symlink()


def patch_installer(c, match, replacement):
    path = c.repo / "install.sh"
    text = path.read_text()
    assert text.count(match) == 1
    path.write_text(text.replace(match, replacement))


def test_live_exchange_rerun_and_rollback(clone):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    c = clone
    c.install()
    old = manifest(c)
    mod = c.app / "mods/director"
    paths = [mod / "main.js", mod / "mod.json", mod / "bin/director-dev",
             c.data / "lead/LEAD.md", c.skills / "director/LEAD.md"]
    initial = [p.read_bytes() for p in paths]
    c.git("checkout", "-q", "next")
    stop = Event()

    def reader():
        count = 0
        while not stop.is_set():
            for path in paths:
                with path.open("rb") as f:
                    assert f.read(1)
            assert all(p == mod for p in mod.parent.iterdir())
            count += 1
        return count

    with ThreadPoolExecutor(1) as pool:
        reads = pool.submit(reader)
        try:
            c.install()
            assert paths[0].read_text() == "// updated"
            assert (c.tools / "director-new").exists()
            retained = manifest(c)["rollback"]
            c.install()
            assert manifest(c)["rollback"] == retained
            (c.data / "config.json").write_text('{"keep":"new"}')
            c.install("--rollback")
        finally:
            stop.set()
        assert reads.result() > 0
    assert [p.read_bytes() for p in paths] == initial
    assert manifest(c)["commit"] == old["commit"]
    assert not (c.tools / "director-new").exists()
    assert (c.data / "config.json").read_text() == '{"keep":"new"}'
    assert c.install("--rollback", check=False).returncode
    c.install()
    assert paths[0].read_text() == "// updated"


@pytest.mark.parametrize("when", ["before", "after", "manifest"])
def test_failed_exchange_keeps_previous_install(clone, when):
    c = clone
    c.install()
    mod = c.app / "mods/director"
    original = (mod / "main.js").read_bytes()
    old = manifest(c)
    c.git("checkout", "-q", "next")
    marker = {"before": "    publish()", "after": "    for dest in sorted(account_links):",
              "manifest": "    write_atomic(manifest, json.dumps(info, indent=2) + \"\\n\")"}[when]
    patch_installer(c, marker, '    raise OSError("injected")\n' + marker)
    result = c.install(check=False)
    assert result.returncode and "injected" in result.stderr
    assert (mod / "main.js").read_bytes() == original
    assert manifest(c) == old and not (c.tools / "director-new").exists()
    assert (c.data / "lead/LEAD.md").read_bytes() == (mod / "lead/LEAD.md").read_bytes()


@pytest.mark.parametrize("when", ["before", "manifest"])
def test_retry_after_failed_update_adding_skill(clone, when):
    c = clone
    skill = c.skills / "director-issues"
    account = c.home / ".claude-work"
    account.mkdir()
    (account / ".credentials.json").touch()
    link = account / "skills/director-issues"
    # Start with a manifest that owns only the original skill.
    skill.mkdir(parents=True)
    c.install()
    assert not os.path.lexists(link)
    skill.rmdir()
    c.git("checkout", "-q", "next")
    marker = "    publish()" if when == "before" else '    write_atomic(manifest, json.dumps(info, indent=2) + "\\n")'
    patch_installer(c, marker, '    raise OSError("injected")\n' + marker)
    assert "injected" in c.install(check=False).stderr
    assert not skill.exists() and not os.path.lexists(link)
    c.git("restore", "install.sh")
    c.install()
    assert (skill / "SKILL.md").is_file() and link.readlink() == skill


def test_unsupported_exchange_defers_even_if_idle_and_restores_failed_rename(clone):
    c = clone
    c.install()
    c.git("checkout", "-q", "next")
    main = c.app / "mods/director/main.js"
    old = main.read_bytes()
    patch_installer(c, "def exchange(a, b):", "def exchange(a, b):\n    return False")
    script(c.home / "hc", """if [ "$1" = ls ]; then echo '{"terminals":[{"address":"t1"}]}'
else echo '{"address":"t1","state":"live","labels":{"director.role":"dev"},"status":{"state":"idle"}}'; fi""")
    result = c.install(check=False)
    assert result.returncode and "retry when idle" in result.stderr
    assert main.read_bytes() == old
    assert any(p.read_text() == "// updated" for p in c.data.glob(".publish-*/*/main.js"))
    script(c.home / "hc", """echo '{"terminals":[]}'""")
    match = "        os.rename(new, dest)\n    except BaseException:"
    patch_installer(c, match, '        raise OSError("second rename")\n    except BaseException:')
    assert "second rename" in c.install(check=False).stderr
    assert main.read_bytes() == old
    patch_installer(c, '        raise OSError("second rename")\n    except BaseException:', match)
    c.install()
    assert main.read_text() == "// updated"


def test_first_installs_serialize_through_preflight(clone):
    from concurrent.futures import ThreadPoolExecutor

    c = clone
    shutil.rmtree(c.app)
    script(c.home / "herdr-app", """
        mkdir "$HOME/active" || exit 99
        sleep 0.3
        rmdir "$HOME/active"
    """)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: c.install(check=False), range(2)))
    assert all(r.returncode == 0 for r in results), results
    assert manifest(c)["mode"] == "copy"
    assert "rollback" not in manifest(c)


@pytest.mark.parametrize("linked", [True, False])
def test_apply_inherits_lock_and_preserves_legacy_destinations(clone, linked):
    c = clone
    script(c.home / "hc", """echo '{"terminals":[]}'""")
    c.install("--hooks", *(["--link"] if linked else []))
    info = manifest(c)
    del info["destinations"]
    (c.data / "install.json").write_text(json.dumps(info))
    (c.seed / "mods/director/main.js").write_text("// release")
    c.git("commit", "-qam", "release", cwd=c.seed)
    result = c.run(c.tools / "director-update", "apply", "--upstream", HERDR_APP_HOME=str(c.app))
    assert json.loads(result.stdout)["to"] == info["version"]
    assert manifest(c)["destinations"] == {"bin": str(c.tools), "skills": str(c.skills)}
    assert (c.app / "mods/director/main.js").read_text() == "// release"
    assert (c.tools / "director-dev").is_file() and (c.skills / "director/LEAD.md").is_file()
    assert not (c.home / ".local/bin").exists()


def test_rollback_verifies_both_copies_before_publishing(clone):
    c = clone
    c.install()
    c.git("checkout", "-q", "next")
    c.install()
    mod = c.app / "mods/director/main.js"
    current = manifest(c)
    saved = c.data / current["rollback"]
    skill = c.skills / "director/SKILL.md"
    skill.write_text("my edits")
    assert c.install("--rollback", check=False).returncode
    assert skill.read_text() == "my edits" and mod.read_text() == "// updated"
    skill.write_text("new skill")
    next(saved.glob("*/main.js")).write_text("// corrupt")
    result = c.install("--rollback", check=False)
    assert result.returncode and "verification" in result.stderr
    assert mod.read_text() == "// updated" and manifest(c) == current


# Interrupted installs

def change_every_tool(c):
    c.git("checkout", "-q", "next")
    for tool in (c.repo / "mods/director/bin").glob("*director*"):
        tool.write_text(tool.read_text() + "\n# next release\n")
    c.git("commit", "-qam", "change every tool")


def interrupt(c, name, point, *flags):
    """Run an install that receives a signal after `point` published paths, or at the marker `point`."""
    code = f'os.kill(os.getpid(), __import__("signal").{name})\n'
    if isinstance(point, int):
        match = "            verify(dest, want)\n"
        patch_installer(c, match, f"{match}            globals()['steps'] = globals().get('steps', 0) + 1\n"
                                  f"            if steps == {point}: {code}")
    else:
        indent = point[:len(point) - len(point.lstrip())]
        patch_installer(c, point, f"{indent}{code}{point}")
    result = c.install(*flags, check=False)
    c.git("restore", "install.sh")
    assert result.returncode
    return result


def payload(c):
    """Every installed file, with its content or link target."""
    files = {}
    for root in (c.app / "mods", c.data / "lead", c.data / "migration", c.tools, c.skills):
        for path in root.rglob("*"):
            if "__pycache__" not in path.parts and (path.is_symlink() or path.is_file()):
                files[path] = os.readlink(path) if path.is_symlink() else path.read_bytes()
    return files


def leftovers(c):
    keep = manifest(c).get("rollback") if (c.data / "install.json").exists() else None
    return [p for p in [*c.data.glob(".publish-*"), *c.home.rglob(".stage-*")]
            if keep is None or keep not in p.relative_to(c.home).parts]


BEFORE_MANIFEST = pytest.param("    for change in changes:\n        verify(Path", id="before-manifest")


@pytest.mark.parametrize("point", [1, 6, 16, BEFORE_MANIFEST])
def test_killed_update_is_finished_by_the_next_install(clone, point):
    c = clone
    (c.home / ".claude-work").mkdir()
    (c.home / ".claude-work/.credentials.json").touch()
    c.install()
    original = payload(c)
    change_every_tool(c)
    interrupt(c, "SIGKILL", point)
    doctor = c.run(c.repo / "mods/director/bin/herdr-director", "doctor", check=False, HERDR_APP_HOME=str(c.app))
    assert doctor.returncode == 1 and "did not finish" in doctor.stdout
    result = c.install()
    assert "skipped" not in result.stderr
    assert {p: v for p, v in payload(c).items() if p.parent == c.tools} == {
        c.tools / p.name: p.read_bytes() for p in (c.repo / "mods/director/bin").glob("*director*")}
    assert (c.skills / "director/LEAD.md").read_text() == "new lead"
    assert not leftovers(c)
    # The previous copy is complete, never a mix of both releases.
    c.install("--rollback")
    assert payload(c) == original
    c.install("--uninstall")
    assert payload(c) == {} and not list(c.skills.iterdir()) and not leftovers(c)


@pytest.mark.parametrize("point", [6, 16, BEFORE_MANIFEST])
def test_killed_first_install_is_finished_by_the_next_one(clone, point):
    c = clone
    work = c.home / ".claude-work"
    work.mkdir()
    (work / ".credentials.json").touch()
    interrupt(c, "SIGKILL", point)
    assert "skipped" not in c.install().stderr
    labels = {e["label"] for e in manifest(c)["files"]}
    assert {"bin/director-dev", "bin/director-watch", "skills/director/LEAD.md", "account/director"} <= labels
    assert not leftovers(c)
    c.install("--uninstall")
    assert payload(c) == {} and not list(c.skills.iterdir()) and not list((work / "skills").iterdir())
    assert "director" not in json.loads((c.app / "programs.json").read_text() if (c.app / "programs.json").exists()
                                        else "{}").get("programs", {})


@pytest.mark.parametrize("name", ["SIGINT", "SIGTERM", "SIGHUP"])
def test_signal_during_an_update_restores_the_previous_install(clone, name):
    c = clone
    c.install()
    original, old = payload(c), manifest(c)
    change_every_tool(c)
    # A test runner started in the background can pass on an ignored SIGINT. Caught ones are reset for the child.
    inherited = signal.signal(getattr(signal, name), lambda *_: None)
    try:
        result = interrupt(c, name, 12)
    finally:
        signal.signal(getattr(signal, name), inherited)
    assert "Install stopped: interrupted" in result.stderr and "Traceback" not in result.stderr
    assert payload(c) == original and manifest(c) == old
    assert not list(c.home.rglob(".stage-*"))
    assert "skipped" not in c.install().stderr
    assert (c.app / "mods/director/main.js").read_text() == "// updated" and not leftovers(c)


def test_a_full_disk_leaves_no_half_copy(clone):
    c = clone
    c.install()
    original, old = payload(c), manifest(c)
    change_every_tool(c)
    kept = set(c.data.glob(".publish-*"))
    point = "            verify(new, want)\n"
    patch_installer(c, point, "            (new / 'main.js').write_text('half')\n            raise OSError(28, 'No space left on device')\n")
    result = c.install(check=False)
    assert result.returncode and "No space left" in result.stderr and "Staging retained" not in result.stderr
    assert payload(c) == original and manifest(c) == old and set(c.data.glob(".publish-*")) == kept


@pytest.mark.parametrize("action", ["--uninstall", "--rollback"])
def test_uninstall_and_rollback_after_a_killed_update(clone, action):
    c = clone
    c.install()
    first = payload(c)
    change_every_tool(c)
    c.install()
    (c.repo / "mods/director/main.js").write_text("// third")
    for tool in (c.repo / "mods/director/bin").glob("*director*"):
        tool.write_text(tool.read_text() + "\n# third release\n")
    c.git("commit", "-qam", "third")
    interrupt(c, "SIGKILL", 6)
    c.install(action)
    assert payload(c) == ({} if action == "--uninstall" else first)
    assert not leftovers(c)


def test_foreign_folder_in_place_of_an_account_link_never_blocks(clone):
    c = clone
    account = c.home / ".claude-work"
    account.mkdir()
    (account / ".credentials.json").touch()
    c.install()
    change_every_tool(c)
    interrupt(c, "SIGKILL", BEFORE_MANIFEST.values[0])
    link = account / "skills/director"
    link.unlink()
    link.mkdir()
    (link / "mine").mkdir(mode=0)
    try:
        assert "command skipped" not in c.install().stderr
        assert (link / "mine").is_dir() and str(link) not in {e["path"] for e in manifest(c)["files"]}
    finally:
        (link / "mine").chmod(0o700)


def test_edits_made_after_a_killed_update_are_kept(clone):
    c = clone
    c.install()
    change_every_tool(c)
    interrupt(c, "SIGKILL", 12)
    edited = c.tools / "director-accounts"
    edited.write_text("my edits")
    result = c.install()
    assert result.stderr.count("skipped") == 1 and f"{edited} already exists or was edited" in result.stderr
    assert edited.read_text() == "my edits"
    assert "bin/director-dev" in {e["label"] for e in manifest(c)["files"]}


def test_only_proven_leftovers_are_removed(clone):
    c = clone
    c.install()
    change_every_tool(c)
    interrupt(c, "SIGKILL", 12)
    # A folder from an earlier installer has a random name. Its content is what proves it.
    stages = sorted(c.tools.glob(".stage-*"))
    match = next(p for p in stages if list(p.iterdir()))
    old_name = match.rename(c.tools / ".stage-ab12cd34")
    foreign = c.tools / ".stage-mystuff1"
    foreign.mkdir()
    (foreign / "payload").write_text("mine")
    other = c.data / ".publish-mine"
    other.mkdir()
    (other / "notes").write_text("mine")
    edited = next(c.data.glob(".publish-*/0"))
    (edited / "added.txt").write_text("mine")
    c.install()
    assert not old_name.exists() and list(c.tools.glob(".stage-*")) == [foreign]
    assert (other / "notes").read_text() == "mine" and (foreign / "payload").read_text() == "mine"
    assert any(p.read_text() == "mine" for p in c.data.glob(".publish-*/0/added.txt"))


def test_commands_dropped_by_an_earlier_installer_are_managed_again(clone):
    c = clone
    c.install()
    change_every_tool(c)
    interrupt(c, "SIGKILL", 12)
    # That installer skipped the replaced commands on the next run and forgot them.
    info = manifest(c)
    info["files"] = [e for e in info["files"] if not e["label"].startswith("bin/")
                     or "# next release" not in Path(e["path"]).read_text()]
    assert "bin/director-accounts" not in {e["label"] for e in info["files"]}
    (c.data / "install.json").write_text(json.dumps(info))
    assert "skipped" not in c.install().stderr
    assert {"bin/director-accounts", "bin/director-dev"} <= {e["label"] for e in manifest(c)["files"]}


@pytest.mark.parametrize("flags", [["--link"], []])
def test_killed_switch_between_copy_and_link(clone, flags):
    c = clone
    c.install(*([] if flags else ["--link"]))
    interrupt(c, "SIGKILL", 6, *flags)
    assert "skipped" not in c.install(*flags).stderr
    assert manifest(c)["mode"] == ("link" if flags else "copy")
    assert (c.app / "mods/director").is_symlink() == bool(flags) and not leftovers(c)
    c.install("--uninstall")
    assert payload(c) == {} and not leftovers(c)


def test_python_files_in_the_current_folder_are_not_imported(clone):
    c = clone
    other = c.home / "é project"
    other.mkdir()
    (other / "json.py").write_text("raise SystemExit(7)\n")
    env = dict(HERDR_APP_HOME=str(c.app), DIRECTOR_BIN=str(c.tools), CLAUDE_SKILLS=str(c.skills), LC_ALL="C")
    for flags in ([], [], ["--uninstall"]):  # the second run also reads the saved destinations
        result = c.run(c.repo / "install.sh", *flags, cwd=other, check=False, **env)
        assert result.returncode == 0, result.stderr
    assert payload(c) == {}


@pytest.mark.parametrize("flag, name", [("--hooks", "post-merge"), ("--link", "commit-msg"), ("--link", "pre-push")])
@pytest.mark.parametrize("next_step", ["install", "uninstall"])
def test_hook_left_aside_by_an_interrupted_install_runs_again(clone, flag, name, next_step):
    c = clone
    hook = hook_dir(c) / name
    script(hook, 'echo mine >> "$HOME/ran"')
    original = hook.read_bytes()
    c.install()
    # Stopped between moving the user's hook aside and putting the wrapper in its place.
    hook.rename(hook.with_name(name + ".pre-director"))
    if next_step == "install":
        assert "Cannot safely chain" not in c.install(flag).stderr
        assert hook.read_bytes() != original
        c.git("commit", "--allow-empty", "-qm", "release: v9.9.9")
        c.git("merge", "-q", "next", "-m", "release: v9.9.10")
        c.git("push", "-q", "origin", "HEAD:refs/heads/other")
        assert "mine" in (c.home / "ran").read_text()
    c.install("--uninstall")
    assert hook.read_bytes() == original and not hook.with_name(name + ".pre-director").exists()


@pytest.mark.parametrize("terminal", [True, False])
def test_waiting_for_another_install_is_announced_in_a_terminal(clone, terminal):
    import fcntl
    import pty
    import select
    import time

    c = clone
    c.install()
    helper = c.repo / "migration/upgrade.py"
    reader, writer = pty.openpty() if terminal else os.pipe()
    message = "Waiting for another Director installation to finish…"
    with (c.app / "data/.director-install.lock").open() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        proc = subprocess.Popen(["python3", "-B", helper, "--guard", "install", c.app], stderr=writer,
                                stdout=subprocess.PIPE, env={**os.environ, "HOME": str(c.home)})
        os.close(writer)
        if terminal:
            ready = select.select([reader], [], [], 30)[0]
            if not ready:
                proc.kill()
            assert ready and message in os.read(reader, 4096).decode()
        else:
            time.sleep(1)
        assert proc.poll() is None
    out, _ = proc.communicate(timeout=60)
    assert proc.returncode == 0 and out == b""
    if not terminal:
        assert os.read(reader, 4096) == b""  # programs read this text as an error message
    os.close(reader)


def test_plain_reinstall_says_what_it_changes(clone):
    c = clone
    assert "link mode" not in c.install("--link", "--no-bin").stdout
    out = c.install().stdout
    assert "Switched from link mode to a copy" in out and "./install.sh --link" in out
    assert f"added to {c.tools}" in out and "--no-bin" in out
    again = c.install().stdout
    assert "Switched" not in again and "added to" not in again


BEFORE_JSON = "    for p, raw, new in json_plan:\n"
BETWEEN_JSON = "        if raw is None:\n            created[p.name] = True\n"


@pytest.mark.parametrize("name", ["SIGINT", "SIGTERM"])
@pytest.mark.parametrize("point", [BEFORE_JSON, BETWEEN_JSON])
def test_stopped_uninstall_is_finished_by_the_next_one(clone, name, point):
    c = clone
    for file in ("programs.json", "keys.json"):  # the user's own entries keep both files
        (c.app / file).write_text('{"mine": {"a": 1}}')
    c.install()
    inherited = signal.signal(getattr(signal, name), lambda *_: None)  # a background test run may ignore it
    try:
        interrupt(c, name, point, "--uninstall")
    finally:
        signal.signal(getattr(signal, name), inherited)
    assert payload(c) == {} and manifest(c)["files"] == []
    assert "Nothing to uninstall" not in c.install("--uninstall").stdout
    for file in ("programs.json", "keys.json"):
        assert json.loads((c.app / file).read_text()) == {"mine": {"a": 1}}
    assert not (c.data / "install.json").exists() and not leftovers(c)


@pytest.mark.parametrize("name", ["SIGKILL", "SIGTERM"])
def test_links_into_a_new_account_are_recorded_first(clone, name):
    c = clone
    c.install()
    original = payload(c)
    change_every_tool(c)
    c.install()
    current, rollback = payload(c), manifest(c)["rollback"]
    links = c.home / ".claude-work/skills"
    links.parent.mkdir()
    (links.parent / ".credentials.json").touch()
    interrupt(c, name, BEFORE_MANIFEST.values[0])  # nothing else to do in this run
    assert payload(c) == current and (name == "SIGKILL") == bool(list(links.iterdir()))
    assert "left in place" not in c.install().stdout
    assert {"account/director", "account/director-issues"} <= {e["label"] for e in manifest(c)["files"]}
    assert manifest(c)["rollback"] == rollback and not leftovers(c)
    assert c.install().returncode == 0 and not leftovers(c)  # nothing to do at all
    c.install("--rollback")
    assert payload(c) == original
    c.install("--uninstall")
    assert not list(links.iterdir())


@pytest.mark.skipif(os.getuid() == 0, reason="root reads every folder")
@pytest.mark.parametrize("update", [False, True])
def test_unreadable_account_folder_never_blocks(clone, update):
    c = clone
    c.install()
    links = c.home / ".claude-work/skills"
    links.mkdir(parents=True)
    (links.parent / ".credentials.json").touch()
    if update:
        change_every_tool(c)
    links.chmod(0)
    try:
        result = c.install(check=False)
    finally:
        links.chmod(0o755)
    assert result.returncode == 0 and "Could not link" in result.stderr, result.stderr


@pytest.mark.parametrize("before", [None, '{"mine":  {"a": "\u00e9"}}'])
def test_stopped_install_restores_the_menu_and_the_keys(clone, before):
    c = clone
    files = [c.app / "programs.json", c.app / "keys.json"]
    for file in files if before else []:
        file.write_text(before, encoding="utf-8")
    interrupt(c, "SIGTERM", BEFORE_MANIFEST.values[0])
    assert payload(c) == {}
    assert [f.read_text(encoding="utf-8") if f.exists() else None for f in files] == [before] * 2


def test_stopped_install_keeps_a_menu_edited_meanwhile(clone):
    c = clone
    point = BEFORE_MANIFEST.values[0]
    patch_installer(c, point, "    (herdr / 'programs.json').write_text('{}')\n    os.kill(os.getpid(), signal.SIGTERM)\n" + point)
    result = c.install(check=False)
    assert result.returncode and "programs.json: it changed during the install" in result.stderr
    assert (c.app / "programs.json").read_text() == "{}" and not (c.app / "keys.json").exists()


def test_old_attempt_never_takes_a_command_after_no_bin(clone):
    c = clone
    c.install()
    change_every_tool(c)
    interrupt(c, "SIGKILL", BEFORE_MANIFEST.values[0])
    attempt = next(p for p in c.data.glob(".publish-*"))
    saved = c.home / "saved"
    shutil.copytree(attempt, saved, symlinks=True)
    c.install("--no-bin")
    assert not list(c.tools.glob("*director*"))
    shutil.copytree(saved, attempt, symlinks=True)  # an earlier installer kept it after a failure
    mine = c.tools / "director-dev"
    shutil.copy2(c.repo / "mods/director/bin/director-dev", mine)
    content = mine.read_bytes()
    c.install("--no-bin")
    assert mine.read_bytes() == content and not leftovers(c)


@pytest.mark.parametrize("flags", [[], ["--no-bin"]])
def test_killed_return_of_the_commands_is_finished_or_undone(clone, flags):
    c = clone
    c.install("--no-bin")
    interrupt(c, "SIGKILL", 6)
    assert list(c.tools.glob("*director*"))
    assert "skipped" not in c.install(*flags).stderr
    assert bool(list(c.tools.glob("*director*"))) is not bool(flags) and not leftovers(c)


def test_commands_are_announced_only_if_one_was_added(clone):
    c = clone
    c.install("--no-bin")
    c.tools.mkdir(exist_ok=True)
    tools = [c.tools / p.name for p in (c.repo / "mods/director/bin").glob("*director*")]
    for tool in tools:
        tool.write_text("mine")
    assert "commands were added" not in c.install().stdout
    c.install("--no-bin")
    tools[0].unlink()
    assert "commands were added" in c.install().stdout
