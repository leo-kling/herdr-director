"""Public issue reporting. A private PATH contains only fixture executables."""
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import time

import pytest

BIN = Path(__file__).parents[1] / "mods/director/bin"
FAKE = '''#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
root = Path(os.environ["HOME"])
mode = (root / "mode").read_text()
assert os.environ["GH_PROMPT_DISABLED"] == "1"
assert sys.argv[1:4] == ["api", "--hostname", "github.com"]
endpoint = sys.argv[4]
with (root / "calls").open("a") as out:
    print(json.dumps(sys.argv[1:]), file=out)
if mode == "slow" and endpoint.startswith("search/"):
    (root / "search").touch()
    while (root / "mode").read_text() == "slow":
        time.sleep(.02)
if mode == "mise":
    sys.exit("mise ERROR No version is set for shim: gh. Run something.")
if mode in ("HTTP 401", "gh auth login", "offline"):
    sys.exit(mode + " private-error")
if endpoint == "user":
    if mode != "unknown":
        print("X-OAuth-Scopes:", "read:user" if mode == "scope" else "public_repo, read:user")
    print("42")
elif endpoint == "repos/leo-kling/herdr-director":
    print(json.dumps(dict(full_name=endpoint[6:], has_issues=mode != "disabled")))
elif endpoint.startswith("search/issues?"):
    assert "is%3Aissue" in endpoint and "is%3Aopen" not in endpoint
    print(json.dumps(dict(total_count=int(mode == "duplicate"), incomplete_results=mode == "incomplete")))
elif endpoint == "repos/leo-kling/herdr-director/issues":
    assert sys.argv[5:] == ["--method", "POST", "--input", "-"]
    if mode == "forbidden":
        sys.exit("HTTP 403")
    with (root / "posts").open("a") as out:
        print(json.dumps(json.load(sys.stdin)), file=out)
    if mode == "lost":
        sys.exit("connection reset")
    print("{}")
else:
    sys.exit(4)
'''


def wait_for(predicate):
    for _ in range(450):
        if predicate():
            return
        time.sleep(.04)
    assert predicate()


class Install:
    def __init__(self, path):
        self.home = path
        self.project = path / "sample-project"
        self.data = path / "data/director"
        self.bin = path / "mods/director/bin"
        self.gh = path / "gh"
        self.queue = self.data / "issue-queue.json"
        self.config = self.data / "auto-issue.json"
        self.manifest = self.data / "install.json"
        self.calls = path / "calls"
        self.posts = path / "posts"
        self.mode = path / "mode"
        self.env = dict(PATH=str(path), HOME=str(path), HERDR_APP_HOME=str(path))
        (path / "python3").symlink_to(sys.executable)
        (path / "git").symlink_to(shutil.which("git"))
        self.gh.write_text(FAKE)
        self.gh.chmod(0o700)
        self.mode.write_text("ok")
        self.data.mkdir(parents=True)
        self.manifest.write_text('{"version":"1.2.3","mode":"copy"}')
        (path / "update-notes.json").write_text('{"last_run":"2.3.4"}')
        shutil.copytree(BIN, self.bin)
        subprocess.run(["git", "init", "-q", "-b", "hidden-branch", self.project], env=self.env, check=True)
        meta = self.project / ".director"
        (meta / "runs/sample-slug").mkdir(parents=True)
        project = hashlib.sha256(str(self.project.resolve()).encode()).hexdigest()
        (self.data / "events").mkdir()
        (self.data / "events" / (project + ".json")).write_text(
            '{"watch":{"devs":{"instance":{"slug":"watched-dev"}}}}')
        (meta / "tickets.json").write_text('{"tickets":[{"title":"Hidden feature","dev":"fake-dev"}]}')

    def run(self, *args, tool="issue", code=0, cwd=None, **env):
        result = subprocess.run([self.bin / ("director-" + tool), *args], env={**self.env, **env},
                                cwd=cwd or self.project, capture_output=True, text=True, timeout=8)
        assert result.returncode == code, result
        return result

    def report(self, text="Board **stops** updating", **opts):
        return self.run("report", "--component", "board", "--summary", text, "--expected",
                        "Refresh the view", "--actual", "Cards disappear", **opts)

    def opt_in(self):
        grant = {"enabled": True, "generation": "fixture"}
        self.config.write_text(json.dumps({"projects": {str(self.project.resolve()): grant}}))

    def enable(self, mode="ok", status="Active"):
        self.mode.write_text(mode)
        self.run("_set", "on")
        self.status(status)

    def status(self, text):
        wait_for(lambda: text in json.loads(self.config.read_text())["status"])
        assert json.loads(self.config.read_text())["projects"][str(self.project.resolve())]["enabled"] is True

    def state(self):
        return json.loads(self.queue.read_text())

    def posted(self, count):
        wait_for(lambda: self.posts.exists() and len(self.posts.read_text().splitlines()) >= count)
        return [json.loads(line) for line in self.posts.read_text().splitlines()]


@pytest.fixture
def app(tmp_path):
    return Install(tmp_path)


def test_off_and_sandbox_skip_even_with_valid_login(app):
    app.report("private/path")
    assert not app.config.exists() and not app.calls.exists()
    app.config.write_text('{"enabled":true,"generation":"legacy"}')
    app.report("private/path")
    app.run("_mod", "board", "TypeError")
    app.run("_check", "--wait")
    assert not app.queue.exists() and not app.calls.exists()
    app.opt_in()
    for key in ("DIRECTOR_UI_SANDBOX", "PYTEST_CURRENT_TEST", "NODE_TEST_CONTEXT", "HC_SESSION"):
        app.report(**{key: "drui-sandbox"})
    app.manifest.write_text('{"version":"1.2.3","mode":"copy","dirty":true}')
    app.report()
    assert not app.queue.exists() and not app.calls.exists()


@pytest.mark.parametrize("text", [
    "File /tmp/example", "~/example", "C:\\private", "demo@example.invalid", "@someone", "https://example.invalid",
    "https://github.com/leo-kling/herdr-director.evil", "github_pat_fixture", "ghp_fixture", "sk-fakevalue",
    "Bearer abcdef", "a" * 241, "SAMPLE project", "Hidden-Branch", "hidden **feature**", "fake-dev",
    "sample-slug", "watched-dev", "Body\n# heading", "／tmp／example", "＠someone",
])
def test_refuse_before_queue_or_gh(app, text):
    app.opt_in()
    result = app.report(text, code=2)
    assert text not in result.stderr
    assert not app.calls.exists() and not app.queue.exists()


@pytest.mark.parametrize(("project", "branch", "summary"), [
    ("Director", "main", "The remaining devs never start"),
    ("Director", "main", "Opening the main view fails"),
    ("Director", "master", "Director fails to load the master view"),
    ("herdr-director", "trunk", "Herdr Director fails on trunk"),
    ("start", "develop", "Develop mode stalls while starting"),
    ("ui", "dev", "The dev fails to build"),
    ("start", "end", "Restarting leaves updates pending"),
])
def test_generic_report_on_default_branches_and_word_boundaries(app, project, branch, summary):
    app.project = app.project.rename(app.home / project)
    subprocess.run(["git", "symbolic-ref", "HEAD", "refs/heads/" + branch], cwd=app.project, env=app.env, check=True)
    app.enable()
    app.report(summary)
    assert summary in app.posted(1)[0]["body"]


def test_a_branch_nobody_works_on_stays_private(app):
    """It is left there after a switch back to main."""
    def git(*args):
        subprocess.run(["git", "-c", "user.name=a", "-c", "user.email=a@example.com", *args], cwd=app.project, env=app.env, check=True)

    git("commit", "-q", "--allow-empty", "-m", "x")
    for name in ("plum-orchard", "client/quince", "fix/board", "test", "team/dev", "main", "feature/release", "v2"):
        git("branch", name)
    app.opt_in()
    for text in ("Board lost plum-orchard", "The PlumOrchard board is empty", "The quince board is empty"):
        result = app.report(text, code=2)
        assert "branch" in result.stderr and text not in result.stderr
    assert not app.calls.exists() and not app.queue.exists()
    app.report("The board of the main dev fails a test after a release of v2")
    assert "a release of v2" in app.posted(1)[0]["body"]


@pytest.mark.parametrize(("text", "reason"), [
    ("acme-shop crashes", "project name"), ("Acme Shop crashes", "project name"),
    ("AcmeShop crashes", "project name"), ("On ACME_shop", "project name"),
    ("HiddenBranch fails", "branch"), ("The hidden **feature** fails", "ticket title"),
    ("Sample Slug stops", "dev name"), ("FakeDev stops", "dev name"),
    ("File /tmp/example.txt", "path"), ("Mail demo@example.invalid", "email"),
    ("Key ghp_fixture", "secret-like"), ("See example.invalid", "link"),
    ("See https://example.invalid", "link"),
])
def test_refusal_explains_only_the_rule(app, text, reason):
    app.project = app.project.rename(app.home / "acme-shop")
    app.opt_in()
    result = app.report(text, code=2)
    assert reason in result.stderr.lower() and text not in result.stderr
    assert not app.calls.exists() and not app.queue.exists()


@pytest.mark.parametrize(("text", "reason"), [
    ("Zelda stops", "teammate name"), ("Lead Odette stops", "teammate name"),
    ("Umbrella Coder stops", "private agent name"), ("The umbrella-bot stops", "private agent name"),
    ("Umbrella warehouse stops", "connection name"), ("Linear stops", None),
    ("The umbrella orders list is empty", "connection name"), ("Umbrella reader sees nothing", "connection name"),
    ("The umbrella vault never answers", "connection name"), ("The app shows the main page", None),
    ("Odilon stops", "teammate name"), ("Mia stops", "teammate name"),
    ("The umbrella onboarding never closes", "conversation title"), ("Umbrella invoices stops", "workflow name"),
    ("OpenCode as tester stops", None),
])
def test_refuse_names_of_teammates_private_agents_and_connections(app, text, reason):
    app.opt_in()
    data = app.config.parent
    project = hashlib.sha256(str(app.project.resolve()).encode()).hexdigest()
    for folder in ("team", "acp", "chat/" + project, "workflows/lead"):
        (data / folder).mkdir(parents=True)
    (data / "team" / (project + ".json")).write_text(json.dumps(
        {"lead": {"name": "Odette"}, "members": [{"id": "mia", "name": "Zelda"}, {"id": "tester", "name": "Tester"}],
         "retired": [{"id": "odilon", "name": "Odilon"}]}))
    (data / "chat" / project / "index.json").write_text('{"chats": [{"id": "C-1", "title": "Umbrella onboarding"}]}')
    (data / "workflows/lead" / (project + ".json")).write_text('{"ended": [{"id": "1", "name": "Umbrella invoices"}]}')
    (data / "acp/agents.json").write_text(json.dumps({"agents": [
        {"id": "umbrella-bot", "name": "Umbrella Coder", "source": "custom"},
        {"id": "opencode", "name": "OpenCode", "source": "registry"}]}))
    (data / "connections.json").write_text(json.dumps({"connections": [{"id": "umbrella-warehouse", "name": "Umbrella warehouse", "config": {
        "host": "umbrella-vault.example.com", "database": "umbrella_orders", "user": "umbrella-reader"}},
        {"id": "shop", "name": "Postgres", "config": {"host": "127.0.0.1", "database": "main", "user": "app"}},
        {"id": "linear", "name": "Linear"}]}))
    result = app.report(text, code=2 if reason else 0)
    assert (reason or "") in result.stderr and text not in result.stderr


def test_damaged_consent_means_off_and_can_be_given_again(app):
    app.config.write_text('{"pro')
    app.report(code=1)
    assert not app.queue.exists() and app.config.read_text() == '{"pro'  # nothing sent, nothing touched
    app.enable()
    assert (app.data / "auto-issue.json.bad").read_text() == '{"pro'


def test_every_command_can_be_reported():
    known = runpy.run_path(str(BIN / "director-issue"))["COMMANDS"]
    assert set(known) == {p.name.removeprefix("director-") for p in BIN.glob("director-*")} - {"issue"}


@pytest.mark.parametrize("name", ["chat", "ticket", "agents", "workflow", "acp", "dev", "watch"])
def test_public_subcommands_are_reported_by_name_only(name, monkeypatch):
    known = runpy.run_path(str(BIN / "director-issue"))["COMMANDS"][name].split()
    tool = runpy.run_path(str(BIN / f"director-{name}"))
    if name in ("acp", "watch"):  # their main builds the parser
        parsers = []

        def capture(parser):
            parsers.append(parser)
            raise SystemExit

        monkeypatch.setattr(argparse.ArgumentParser, "parse_args", capture)
        with pytest.raises(SystemExit):
            tool["main"]()
        parser = parsers[0]
    else:
        parser = tool["parser"]()
    commands = next(action.choices for action in parser._actions if isinstance(action, argparse._SubParsersAction) or action.dest == "cmd")
    assert {cmd for cmd in commands if not cmd.startswith("_")} <= set(known)


@pytest.mark.parametrize("file", ["team/{}.json", "acp/agents.json", "connections.json", "chat/{}/index.json",
                                  "workflows/lead/{}.json"])
@pytest.mark.parametrize("damage", ['{"na', "[]"])
def test_a_damaged_private_file_refuses_the_report(app, file, damage):
    """Its names are unknown, so nothing can be checked against them."""
    app.opt_in()
    path = app.data / file.format(hashlib.sha256(str(app.project.resolve()).encode()).hexdigest())
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(damage)
    assert "check project metadata" in app.report(code=2).stderr
    assert not app.queue.exists()


@pytest.mark.parametrize(("mode", "status"), [
    ("HTTP 401", "expired"), ("gh auth login", "Sign in"), ("scope", "Grant"), ("disabled", "unavailable"),
    ("unknown", "unverified"), ("offline", "Temporary"), ("mise", "GitHub CLI is installed but not active, so run mise use -g gh."),
])
def test_access_and_recovery(app, mode, status):
    app.enable(mode, status)
    assert "private-error" not in app.config.read_text()
    app.mode.write_text("ok")
    app.run("_check", "--wait")
    app.status("Active")


def test_off_at_search_time_cancels_the_pending_post_without_waiting(app):
    app.enable("slow")
    app.report()
    wait_for((app.home / "search").exists)
    app.run("_set", "off")
    app.mode.write_text("ok")
    assert not app.state()["pending"]
    app.enable()
    assert not app.posts.exists()


def test_unconfirmed_post_is_not_replayed_even_with_stale_search(app):
    app.enable("lost")
    app.report()
    app.status("did not confirm")
    app.run("_check", "--wait")
    app.report()
    assert len(app.posted(1)) == len(app.state()["seen"]) == 1
    assert not app.state()["pending"]


def test_mod_fault_fingerprint_changes_with_director_version(app):
    app.enable("unknown", "unverified")
    app.run("_mod", "board", "TypeError", "codex")
    first = app.posted(1)[0]
    assert "Engine: codex" in first["body"] and "TypeError" in first["title"]
    app.run("_mod", "board", "TypeError", "codex")
    app.run("_mod", "board", "private-error", code=2)
    app.manifest.write_text('{"version":"1.2.4","mode":"copy"}')
    app.run("_mod", "board", "TypeError", "codex")
    posts = app.posted(2)
    assert posts[0]["body"] != posts[1]["body"].replace("1.2.4", "1.2.3")


def test_non_git_project_keeps_its_name_private_and_accepts_the_public_repo(app):
    app.project = app.home / "standalone"
    app.project.mkdir()
    app.enable()
    app.report("Broken in standalone", code=2)
    app.report("See https://github.com/leo-kling/herdr-director")
    post, = app.posted(1)
    assert "    See https://github.com/leo-kling/herdr-director" in post["body"]


def test_missing_cli_offline_queued_then_public_post_and_no_duplicates(app):
    app.gh.rename(app.home / "missing")
    app.enable("ok", "Install GitHub CLI")
    app.report()
    assert app.queue.stat().st_mode & 0o777 == 0o600
    assert len(app.state()["pending"]) == 1
    (app.home / "missing").rename(app.gh)
    app.run("_check", "--wait")
    post, = app.posted(1)
    assert "    Board **stops** updating" in post["body"] and "Herdr 2.3.4" in post["body"]
    key = post["body"].split("fingerprint: ")[1].split()[0]
    assert key in app.calls.read_text() and "Cards disappear" not in app.calls.read_text()
    assert app.state()["seen"] == [key] and not app.state()["pending"]
    app.report()
    app.mode.write_text("duplicate")
    app.report("Another symptom")
    wait_for(lambda: len(app.state()["seen"]) == 2)
    assert app.posted(1) == [post]


def test_pause_after_refused_post_or_incomplete_search_and_clear_on_opt_out(app):
    app.enable("forbidden")
    app.report()
    app.status("Grant")
    assert len(app.state()["pending"]) == 1
    app.mode.write_text("incomplete")
    app.run("_check", "--wait")
    app.status("Temporary")
    assert not app.posts.exists() and len(app.state()["pending"]) == 1
    app.run("_set", "off")
    assert not app.state()["pending"] and "Cards" not in app.queue.read_text()
    app.run("_check", "--wait")
    assert not app.posts.exists()


def test_concurrent_queue_is_bounded_and_cap_survives_reenable(app):
    app.enable("offline", "Temporary")
    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        list(pool.map(lambda n: app.report(f"Symptom {n % 22}"), range(26)))
    assert len(app.state()["pending"]) == 20
    app.mode.write_text("ok")
    app.run("_check", "--wait")
    posts = app.posted(3)
    app.run("_set", "off")
    app.enable()
    app.report("A new symptom")
    app.run("_check", "--wait")
    assert len(app.state()["posts"]) == len(posts) == len(app.posted(3)) == 3
    assert len({p["body"] for p in posts}) == 3


def test_crash_allowlist_and_original_exit_survive_reporting_failure(app):
    app.enable()
    command = app.bin / "director-ticket"
    source = command.read_text()

    def inject(error):
        command.write_text(source.replace("sys.exit(main(sys.argv[1:]))", f'raise {error}("private-error")'))
        result = app.run("list", "secret-argument", tool="ticket", code=1)
        assert error + ": private-error" in result.stderr

    app.run("--invalid", tool="ticket", code=2)
    inject("TimeoutError")
    assert not app.queue.exists()
    inject("AssertionError")
    post, = app.posted(1)
    assert "director-ticket list" in post["title"] and "AssertionError" in post["title"]
    assert "bin/director-ticket:" in post["body"]
    for value in ("private-error", "secret-argument", str(app.home), "sample-project", "hidden-branch"):
        assert value not in str(post) + app.queue.read_text() + app.calls.read_text()
    (app.bin / "director-issue").write_text("raise SystemExit(75)")
    inject("RuntimeError")
    assert app.posted(1) == [post]


def test_disabled_and_unresolvable_projects_skip_collection_and_access(app):
    app.opt_in()
    other = app.home / "other"
    other.mkdir()
    app.report("private/path", cwd=other)
    app.run("_mod", "board", "TypeError", "--root", str(other.resolve()))
    app.run("_check", "--wait", cwd=other)
    # A broken checkout must not fall back to the enabled folder.
    (app.project / ".git").rename(app.project / "metadata")
    (app.project / ".git").write_text("gitdir: missing")
    app.report("private/path")
    app.run("_mod", "board", "TypeError")
    app.run("_check", "--wait")
    assert not app.queue.exists() and not app.calls.exists()


def test_linked_worktree_shares_consent_and_private_context(app):
    linked = app.home / "linked-tree"
    for args in (["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                  "commit", "-qm", "base", "--allow-empty"], ["worktree", "add", "-q", "--detach", linked]):
        subprocess.run(["git", *args], env=app.env, cwd=app.project, check=True)
    nested = linked / "nested"
    nested.mkdir()
    app.run("_set", "on", cwd=nested)
    app.status("Active")
    app.report("Hidden feature disappears", cwd=nested, code=2)
    app.report("Linked tree disappears", cwd=nested, code=2)
    app.report(cwd=nested)
    post, = app.posted(1)
    generation = json.loads(app.config.read_text())["projects"][str(app.project.resolve())]["generation"]
    for word in (generation, "sample-project", "linked-tree", str(app.home)):
        assert word not in str(post) + app.calls.read_text()
    app.run("_set", "off", cwd=linked)
    app.report("private/path")


@pytest.mark.parametrize(("tool", "command", "option", "entry"), [
    ("ticket", "list", "--root", "sys.exit(main(sys.argv[1:]))"),
    ("watch", "scan", "--root", "main()"),
    ("dev", "start", "--cwd", "cli()"),
    ("chat", "list", "--root", "sys.exit(main())"),
    ("connect", "found", "--root", "sys.exit(main(sys.argv[1:]))"),
    ("workflow", "list", "--root", "sys.exit(main(sys.argv[1:]))"),
])
def test_only_the_target_projects_crashes_are_reported(app, tool, command, option, entry):
    shutil.copytree(BIN.parent / "workflow", app.bin.parent / "workflow")
    other = app.home / "other"
    other.mkdir()
    app.opt_in()
    script = app.bin / ("director-" + tool)
    script.write_text(script.read_text().replace("        " + entry + "\n", "        raise AssertionError()\n"))
    app.run(command, option, other, tool=tool, code=1)
    app.run(command, option + "=missing", tool=tool, code=1)
    app.run(command, tool=tool, cwd=other, code=1)
    assert not app.calls.exists() and not app.queue.exists()
    app.run(command, option, app.project, tool=tool, cwd=other, code=1)
    post, = app.posted(1)
    assert f"director-{tool} {command}" in post["title"]


def test_revoking_one_project_during_search_keeps_the_other_pending(app):
    other = app.home / "other"
    other.mkdir()
    app.enable("slow")
    app.report("First symptom")
    wait_for((app.home / "search").exists)
    app.run("_set", "on", "--root", str(other.resolve()))
    app.run("_mod", "--root", str(other.resolve()), "settings", "TypeError")
    assert len(app.state()["pending"]) == 2
    app.run("_set", "off")
    assert len(app.state()["pending"]) == 1 and "First symptom" not in app.queue.read_text()
    app.run("_set", "on")
    app.mode.write_text("ok")
    app.run("_check", "--wait")
    post, = app.posted(1)
    assert "settings" in post["title"] and not app.state()["pending"]
    assert len(app.state()["seen"]) == len(app.state()["posts"]) == 1


def test_legacy_queue_is_discarded_and_dedup_and_daily_limit_span_projects(app):
    other = app.home / "other"
    other.mkdir()
    app.config.write_text('{"enabled":true,"generation":"legacy"}')
    app.queue.write_text('{"pending":{"stale":{"text":["legacy"]}},"seen":["known"],"posts":[]}')
    app.enable()
    assert app.state() == {"pending": {}, "seen": ["known"], "posts": []}
    app.run("_set", "on", cwd=other)
    app.report()
    app.posted(1)
    app.report(cwd=other)
    app.report("Another symptom", cwd=other)
    app.report("Third symptom")
    app.run("_check", "--wait", cwd=other)
    app.report("Fourth symptom", cwd=other)
    app.run("_check", "--wait")
    assert len(app.posted(3)) == len(app.state()["posts"]) == 3
    assert len(app.state()["pending"]) == 1 and "Fourth symptom" in app.queue.read_text()


def test_moving_a_grant_cannot_authorize_another_projects_pending_report(app):
    other = app.home / "other"
    other.mkdir()
    app.enable("slow")
    app.report()
    wait_for((app.home / "search").exists)
    # Simulate a settings restore that changes the project while a worker is searching.
    prefs = json.loads(app.config.read_text())
    prefs["projects"][str(other.resolve())] = prefs["projects"].pop(str(app.project.resolve()))
    app.config.write_text(json.dumps(prefs))
    app.mode.write_text("ok")
    app.run("_check", "--wait", cwd=other)
    assert not app.posts.exists() and not app.state()["pending"] and not app.state()["seen"]


def identify(app, **config):
    for key, value in config.items():
        subprocess.run(["git", "config", "--add", key.replace("__", "."), value], cwd=app.project, env=app.env, check=True)


@pytest.mark.parametrize("text", [
    "Jane Roe cannot open the board", "JaneRoe sees an empty board", "The board of j-roe-work is empty",
    "The Example Corp board is empty", "example-corp sees no card", "web_store never loads", "The tools group is empty",
    "mirror-store never loads", "The Umbrella board is empty", "Case 12345678 stays open",
])
def test_refuse_names_of_the_user_and_their_organization(app, text):
    identify(app, user__name="Jane Roe", user__email="mail+j-roe-work@example.invalid",
             remote__origin__url="git@example.invalid:example-corp/tools/web-store.git",
             remote__mirror__url="/srv/shared/mirror-store.git",
             remote__origin__pushurl="git@example.invalid:umbrella/web-store.git")
    app.opt_in()
    result = app.report(text, code=2)
    assert "report refused" in result.stderr.lower() and text not in result.stderr
    assert not app.queue.exists()


def test_generic_identities_never_block_a_report(app):
    """Short, common or public names would refuse ordinary wording."""
    identify(app, user__name="Al", user__email="contact@example.invalid",
             remote__origin__url="https://token@github.com/leo-kling/herdr-director",
             remote__copy__url="../shared/Director.git")
    app.enable()
    app.report("All contact cards of the shared Director board vanish after 1234567 ms")
    assert "vanish" in app.posted(1)[0]["body"]


@pytest.mark.parametrize("host", ["github", "GitLab"])
def test_a_git_host_in_a_plus_address_does_not_block_reports(app, host):
    identify(app, user__name="Jane Roe", user__email=f"j-roe-work+{host}@example.invalid")
    app.enable()
    app.report(f"The {host} issues list never loads")
    assert "never loads" in app.posted(1)[0]["body"]
    app.report("The board of j-roe-work is empty", code=2)
    app.report("Jane Roe sees an empty board", code=2)


def test_an_untracked_file_in_a_linked_clone_does_not_pause_reports(app):
    source = app.home / "source"
    subprocess.run(["git", "init", "-q", source], env=app.env, check=True)
    (source / "VERSION").write_text("1.2.3\n")
    for args in (["add", "."], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base"]):
        subprocess.run(["git", *args], cwd=source, env=app.env, check=True)
    app.manifest.write_text(json.dumps({"version": "1.2.3", "mode": "link", "source": str(source)}))
    (source / "notes.txt").write_text("mine")
    app.enable()
    (source / "VERSION").write_text("1.2.4\n")  # a changed file still does
    app.run("_check", "--wait")
    app.status("Modified Director installation")


@pytest.mark.parametrize("damage", ['{"pend', "[]", '{"pending":[],"seen":[],"posts":[]}', '{"pending":{}}',
                                    '{"pending":{"key":1},"seen":[],"posts":[]}'])
def test_a_damaged_queue_is_set_aside_without_lifting_the_daily_limit(app, damage):
    app.enable()
    app.queue.write_text(damage)
    app.report()
    wait_for(lambda: len(app.state()["pending"]) == 1)
    app.run("_check", "--wait")
    app.status("Active")
    assert not app.posts.exists()  # how many were posted today is unknown
    assert app.queue.with_name("issue-queue.json.bad").read_text() == damage
    state = app.state()
    app.queue.write_text(json.dumps({**state, "posts": [t - 86401 for t in state["posts"]]}))
    app.run("_check", "--wait")
    assert len(app.posted(1)) == 1
