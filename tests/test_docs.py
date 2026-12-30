"""scripts/check-docs, scripts/check-push and the hooks that run them, on a copy of this repository with real Git commands."""
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
DOCS = runpy.run_path(str(ROOT / "scripts/check-docs"), run_name="check_docs")
WHO = dict(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_AUTHOR_NAME="Test", GIT_AUTHOR_EMAIL="test@example.org",
           GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.org")
CLEAN = {key: value for key, value in os.environ.items() if not key.startswith("GIT_") and key != "CLAUDE_PROJECT_DIR"}
CHAT, TICKETS = "mods/director/chat.js", "docs/tickets.md"


@pytest.fixture(scope="session")
def seed(tmp_path_factory):
    """This repository as it is on disk, in one commit that is on origin/main, with the hooks of `./install.sh --link`."""
    base = tmp_path_factory.mktemp("guides")
    repo, origin = base / "repo", base / "origin.git"
    names = subprocess.run(["git", "ls-files", "-zco", "--exclude-standard"], cwd=ROOT, env=CLEAN, stdout=subprocess.PIPE, check=True).stdout.decode()
    for name in filter(None, names.split("\0")):
        if (ROOT / name).is_file():
            (repo / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, repo / name)

    def git(*args, cwd=repo):
        subprocess.run(["git", "-c", "maintenance.auto=false", *args], cwd=cwd, env={**CLEAN, **WHO}, capture_output=True, check=True)
    git("init", "-q", "-b", "main")
    git("add", "-A")
    git("commit", "-qm", "Base")
    git("tag", "v0.0.1")
    git("init", "-q", "--bare", "-b", "main", str(origin), cwd=base)
    git("remote", "add", "origin", "../origin.git")
    git("push", "-q", "-u", "origin", "main")
    git("remote", "set-head", "origin", "main")
    for source, name in (("commit-msg-docs", "commit-msg"), ("pre-push", "pre-push")):
        shutil.copy2(ROOT / "hooks" / source, repo / ".git/hooks" / name)
    return base


@pytest.fixture
def clone(tmp_path, seed):
    shutil.copytree(seed, tmp_path / "work", symlinks=True)
    repo, clock = tmp_path / "work/repo", [1_790_000_000]

    def run(*args, cwd=repo, ok=True, stdin=None, **env):
        clock[0] += 60  # two commits never share a second, as with a person
        result = subprocess.run([str(arg) for arg in args], cwd=cwd, input=stdin, text=True, capture_output=True, check=False,
                                env={**CLEAN, **WHO, "GIT_COMMITTER_DATE": f"@{clock[0]} +0000", **env})
        assert ok is None or (result.returncode == 0) == ok, (args, result.stdout, result.stderr)
        return result

    def git(*args, **kw):
        return run("git", *args, **kw)

    def edit(path, old="", new="\n// changed\n"):
        text = (repo / path).read_text(encoding="utf-8") if (repo / path).exists() else ""
        assert old in text, (path, old)
        (repo / path).parent.mkdir(parents=True, exist_ok=True)
        (repo / path).write_text(text.replace(old, new, 1) if old else text + new, encoding="utf-8")
        git("add", path)

    def commit(message, *flags, ok=True, **kw):
        return git("commit", "-m", message, *flags, ok=ok, GIT_AUTHOR_DATE=f"@{clock[0]} +0000", **kw)

    return SimpleNamespace(repo=repo, origin=tmp_path / "work/origin.git", run=run, git=git, edit=edit, commit=commit,
                           check=lambda *args, **kw: run(sys.executable, "scripts/check-docs", *args, **kw))


# ---------------------------------------------------------------- this repository

def test_the_guides_of_this_repository_match_its_code_in_little_time():
    start = time.monotonic()
    result = subprocess.run([sys.executable, "scripts/check-docs", "--all"], cwd=ROOT, env=CLEAN, text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr
    assert time.monotonic() - start < 10  # under 1 s alone, but the suites share the machine


def test_the_code_gives_the_names_people_meet():
    tree = DOCS["Tree"]("")
    os.chdir(ROOT)
    assert [*DOCS["bar_pages"](tree)] == ["Overview", "Decisions", "Board", "Chat", "Team", "Workflows", "A2A"]
    assert {"General", "Agents", "Changelog"} <= set(DOCS["settings_sections"](tree)) and len(DOCS["settings_sections"](tree)) >= 10
    rows = DOCS["shortcuts"](tree)
    assert ("Everywhere", "⌘K", "Command menu") in rows and ("Lists", "↑ or K", "Move up") in rows and ("Everywhere", "G then O", "Go to Overview") in rows
    # One row for each entry of the list, whatever its form.
    source = tree.text("mods/director/settings.js")
    listed = source[source.index("const SHORTCUTS = ["):source.index("function keyboard")]
    assert len(rows) == len(re.findall(r'\["[^"\[\]]+", "[^"]+"(?:, "[^"]+")?\]', listed))
    assert {"Exit Director", "Restart lead", "Changelog"} <= set(DOCS["menu_commands"](tree))


@pytest.mark.parametrize("name", sorted(path.name for path in (ROOT / "mods/director/bin").iterdir() if path.name.startswith("director-")))
def test_subcommands_are_those_the_command_accepts(name):
    """The script is only read. Its own help says whether it was read right."""
    source = (ROOT / "mods/director/bin" / name).read_text(encoding="utf-8")
    found = DOCS["subcommands"](source, name)
    if "add_parser(" not in source:
        assert found == (["scan", "observe", "ack", "release", "ci", "forge", "a2a", "live"] if name == "director-watch" else [])
        return
    result = subprocess.run([sys.executable, str(ROOT / "mods/director/bin" / name), "--help"], env=CLEAN, text=True, capture_output=True, check=True)
    offered = re.search(r"\{([\w,-]+)\}", result.stdout)
    top = list(dict.fromkeys(text.split()[0] for text in found))
    assert set(top) == ({word for word in offered[1].split(",") if not word.startswith("_")} if offered else set(top)) and top
    if name == "director-ticket":
        assert "decide revert" in found and "decide" not in found


def test_a_subcommand_that_cannot_be_read_is_said():
    assert DOCS["subcommands"]('sub = ap.add_subparsers()\nfor a, b in (("x", 1), ("y", 2)):\n    sub.add_parser(a)', "cmd") == ["x", "y"]
    with pytest.raises(DOCS["Unreadable"], match="line 2"):
        DOCS["subcommands"]("sub = ap.add_subparsers()\nsub.add_parser(name())", "cmd")


# ---------------------------------------------------------------- a change without its guide

def four_novelties(c):
    c.edit("mods/director/settings.js", '["changelog", "Changelog"]]]', '["changelog", "Changelog"], ["billing", "Billing"]]]')
    c.edit("mods/director/settings.js", '["mod-k", "Command menu"]', '["mod-k", "Command menu"], ["mod-j", "Jump back"]')
    c.edit("mods/director/bin/director-ticket", '"implement", "ci"):', '"implement", "ci", "archive"):')
    c.edit("mods/director/workflow/examples/digest.json", new='{"name": "Morning digest", "nodes": []}')


MISSING = ("**Billing**", "| Everywhere | ⌘J | Jump back |", "`director-ticket archive`", "Morning digest")


def test_a_novelty_without_its_guide_is_refused_everywhere_until_it_is_documented(clone):
    c = clone
    c.git("switch", "-qc", "feat/billing")
    four_novelties(c)
    said = c.commit("Add billing", ok=False).stderr
    assert all(words in said for words in MISSING)
    assert "docs/settings.md" in said and "docs/screenshots/settings.png" in said and "Docs: <reason>" in said
    # A reason does not replace the name of something people meet.
    assert "**Billing**" in c.commit("Add billing\n\nDocs: nothing to say", ok=False).stderr

    c.commit("Add billing", "--no-verify")
    ci = ["--since", "origin/main"]
    for refused in (c.git("push", "-q", "origin", "HEAD", ok=False), c.check(*ci, ok=False), c.run("scripts/check-push", ok=False)):
        assert all(words in refused.stderr for words in MISSING) and "Add billing" in refused.stderr
    assert "feat/billing" not in c.git("branch", "-r").stdout

    c.edit("docs/settings.md", "### Changelog\n", "### Billing\n\n**Billing** shows what you pay.\n\n### Changelog\n")
    c.edit("docs/settings.md", "| Everywhere | `⌘K` | Command menu |\n", "| Everywhere | `⌘K` | Command menu |\n| Everywhere | `⌘J` | Jump back |\n")
    c.edit("docs/workflows.md", "| Weekly dependency check |", "| Morning digest | Every day | Nothing |\n| Weekly dependency check |")
    c.edit("CONTRACT.md", "## `director-ticket`\n", "## `director-ticket`\n\n`archive` puts old tickets aside.\n")
    c.git("commit", "-q", "--amend", "--no-edit")
    c.check(*ci)
    c.git("push", "-q", "origin", "HEAD")


def test_code_needs_one_of_its_own_pages_or_a_reason(clone):
    c = clone
    c.edit(CHAT)
    c.edit("docs/away.md", new="\nMore.\n")
    said = c.commit("Change the chat", ok=False).stderr
    assert f"{CHAT} is described in {TICKETS}" in said and "docs/screenshots/chat.png" in said
    for message in ("Docs: as the subject", "Change\n\nDocs:  \t", "Change\n\n# Docs: in a comment"):
        assert c.commit(message, "--cleanup=verbatim", ok=False)
    c.commit("Change the chat\n\nDocs: only moves code\nAssisted-by: Someone")
    c.edit(CHAT, new="// again\n")
    c.edit(TICKETS, new="\nMore.\n")
    c.commit("Change the chat again")
    c.edit("tests/test_chat.py", new="# more\n")
    c.commit("A test needs no guide")
    c.edit("mods/director/net.py", new="# more\n")
    c.commit("Neither does code without a page")
    c.git("push", "-q")


def test_only_what_is_staged_counts(clone):
    c = clone
    c.edit(CHAT)
    (c.repo / TICKETS).write_text("# Tickets\n")  # on disk only
    said = c.commit("Change the chat", ok=False).stderr
    assert TICKETS in said and "has no title" not in said
    c.git("checkout", "-q", TICKETS)
    c.edit(TICKETS, new="\nMore.\n")
    assert CHAT in c.commit("Only one file", "--", CHAT, ok=False).stderr
    c.commit("Both files", "--", CHAT, TICKETS)


# ---------------------------------------------------------------- the other ways to make a commit

def documented(c, message="Change the chat", new="// more\n"):
    c.edit(CHAT, new=new)
    c.edit(TICKETS, new=f"\nMore: {len(new)}.\n")
    c.commit(message)


def test_amend_reads_the_whole_commit(clone):
    c = clone
    documented(c)
    c.edit(CHAT, new="// a detail\n")
    c.git("commit", "-q", "--amend", "--no-edit")
    c.edit(CHAT, new="// another\n")
    c.git("commit", "-q", "--amend", "-m", "Another subject")
    # A new commit right after is not taken for an amended one.
    c.edit(CHAT, new="// new\n")
    c.commit("Something new", ok=False)
    c.git("commit", "-qnm", "Something new")
    c.edit(CHAT, new="// more\n")
    c.git("commit", "-q", "--amend", "--no-edit", ok=False)
    c.edit(TICKETS, new="\nIts guide.\n")
    c.git("commit", "-q", "--amend", "--no-edit")
    c.git("push", "-q")


def test_revert_takes_back_what_the_commit_said(clone):
    c = clone
    documented(c)
    c.git("revert", "--no-edit", "HEAD")
    c.edit(CHAT, new="// quiet\n")
    c.commit("Quiet change\n\nDocs: nothing visible")
    c.git("revert", "--no-edit", "HEAD")
    c.git("revert", "--no-edit", "HEAD")
    c.git("push", "-q")
    c.edit(CHAT, new="// hidden\n")
    c.commit("Hidden change", "--no-verify")
    c.git("revert", "--no-edit", "HEAD", ok=None)
    assert "Hidden change" in c.git("push", "-q", ok=False).stderr


def test_merge_and_rebase(clone):
    c = clone
    c.git("switch", "-qc", "topic")
    documented(c)
    c.edit(CHAT, new="// fix\n")
    c.commit("fixup! Change the chat")  # waits for the push
    assert "fixup! Change the chat" in c.git("push", "-q", "origin", "topic", ok=False).stderr
    c.git("switch", "-q", "main")
    c.edit("mods/director/team.js")
    c.edit("docs/team.md", new="\nMore.\n")
    c.commit("Change the team")
    c.git("push", "-q")
    c.git("switch", "-q", "topic")
    c.git("rebase", "-q", "-i", "--autosquash", "main", GIT_SEQUENCE_EDITOR="true", GIT_EDITOR="true")
    c.git("push", "-q", "origin", "topic")
    c.git("switch", "-q", "main")
    c.git("merge", "-q", "--no-ff", "--no-edit", "topic")
    c.git("push", "-q")


def test_a_program_without_a_terminal_commits_with_the_system_python(clone):
    """Git GUI runs the hook itself, with its message in a file and a short PATH."""
    c = clone
    c.edit(CHAT)
    message = c.repo / ".git/GITGUI_EDITMSG"
    message.write_text("Change the chat\n")
    bare = dict(cwd=c.repo, env={"PATH": "/usr/bin:/bin", "HOME": str(c.repo.parent)}, text=True, capture_output=True, stdin=subprocess.DEVNULL, check=False)
    hook = [str(c.repo / ".git/hooks/commit-msg"), str(message)]
    refused = subprocess.run(hook, **bare)
    assert refused.returncode == 1 and TICKETS in refused.stderr
    message.write_text("Change the chat\n\nDocs: nothing visible\n")
    assert subprocess.run(hook, **bare).returncode == 0


def test_worktrees_and_branches_from_before(clone):
    c = clone
    side = c.repo.parent / "side"
    c.git("worktree", "add", "-q", "-b", "side", side)
    (side / CHAT).write_text("// changed\n")
    assert TICKETS in c.git("commit", "-qam", "Change the chat", cwd=side, ok=False).stderr
    # A branch without these scripts works as before.
    c.git("rm", "-q", "docs/docs.json", "scripts/check-docs", "scripts/check-push", cwd=side)
    c.git("commit", "-qam", "An older layout", cwd=side)
    c.git("push", "-q", "origin", "side", cwd=side)


def test_without_python_nothing_is_blocked_and_it_is_said(clone, tmp_path):
    c = clone
    tools = tmp_path / "tools"
    tools.mkdir()
    for name in ("bash", "git", "cat", "env"):
        (tools / name).symlink_to(shutil.which(name))
    c.edit(CHAT)
    done = c.run(c.repo / ".git/hooks/commit-msg", c.repo / "VERSION", PATH=str(tools))
    assert "python3 was not found" in done.stderr


# ---------------------------------------------------------------- the push

def test_the_push_hook_keeps_the_existing_one_and_skips_tags_and_deletions(clone):
    c = clone
    mine = c.repo / ".git/hooks/pre-push.pre-director"
    mine.write_text('#!/bin/sh\necho "$1" >> ran\ncat >> ran\n[ ! -e stop ]\n')
    mine.chmod(0o755)
    c.edit(CHAT)
    c.commit("Hidden change", "--no-verify")
    c.git("tag", "v9")
    c.git("push", "-q", "origin", "v9")
    assert "refs/tags/v9" in (c.repo / "ran").read_text() and "origin\n" in (c.repo / "ran").read_text()
    c.git("push", "-q", "origin", "HEAD:refs/heads/draft", "--no-verify")
    c.git("push", "-q", "origin", ":draft")
    c.git("reset", "-q", "--hard", "origin/main")
    documented(c)
    (c.repo / "stop").touch()
    c.git("push", "-q", ok=False)
    (c.repo / "stop").unlink()
    c.git("push", "-q")


def test_the_push_reads_the_branch_that_leaves_not_the_files_on_disk(clone):
    c = clone
    c.git("switch", "-qc", "broken")
    c.git("update-index", "--chmod=-x", "scripts/release")
    c.commit("A release script nobody can run")
    c.git("switch", "-qf", "main")
    (c.repo / "docs/tickets.md").write_text("on disk")
    assert "scripts/release" in c.git("push", "-q", "origin", "broken", ok=False).stderr
    c.git("push", "-q", "origin", "main")


def test_a_later_commit_settles_one_that_is_already_on_main(clone):
    c = clone
    c.edit(CHAT)
    c.commit("Hidden change", "--no-verify")
    c.git("push", "-q", "--no-verify")
    since = ["--since", "v0.0.1"]
    assert "Hidden change" in c.check(*since, ok=False).stderr
    sha = c.git("rev-parse", "--short", "HEAD").stdout.strip()
    c.edit(TICKETS, new="\nWhat was missing.\n")
    c.commit(f"Describe the chat\n\nDocs: {sha} described here")
    c.check(*since)


# ---------------------------------------------------------------- the list, the links and the pictures

@pytest.mark.parametrize("path, old, new, said", [
    ("docs/extra.md", "", "# Extra\n", "docs/extra.md is not in docs/docs.json"),
    ("mods/director/extra.js", "", "// new\n", "mods/director/extra.js is described nowhere"),
    ("docs/docs.json", '"mods/director/chat.js", ', "", "mods/director/chat.js is described nowhere"),
    ("docs/docs.json", '"mods/director/connect/**"', '"mods/director/gone/**"', "matches no file"),
    ("docs/docs.json", '"team", "choosing-agents"', '"choosing-agents"', "put team in one section"),
    ("docs/docs.json", "{", "[", "is not valid JSON"),
    ("docs/docs.json", '"covers": ["mods/director/connections.js"', '"covers": "x", "other": ["mods/director/connections.js"', "covers must be a list"),
    ("docs/tickets.md", "", "\n[there](gone.md)\n", "links to gone.md, which does not exist"),
    ("docs/tickets.md", "", "\n[there](team.md#nowhere)\n", "no title for #nowhere"),
    ("docs/tickets.md", "", "\n[there](https://leok.dev/director/docs/nowhere/)\n", "no guide nowhere"),
    ("docs/tickets.md", "", "\n![](screenshots/board.png)\n", "say what the picture"),
    ("docs/tickets.md", "", "\n# Another\n", "one title"),
    ("docs/screenshots/new.png", "", "x", "docs/screenshots/new.png is in no guide"),
    ("docs/README.md", "(team.md)", "(away.md)", "but not team.md"),
])
def test_what_is_wrong_is_said_with_what_to_do(clone, path, old, new, said):
    clone.edit(path, old, new)
    assert said in clone.check("--all", ok=False).stderr


def test_links_as_github_reads_them(clone):
    clone.edit("docs/tickets.md", new="""
## What's *new*: `add` & co
## Twice
## Twice
[a](#whats-new-add--co) [b](#twice-1) [c](../CONTRIBUTING.md#test) [d](screenshots/) `[e](gone.md)` <!-- [f](gone.md) -->
[g](https://leok.dev/director/docs/team/) [h](mailto:you@example.com)
```
[i](gone.md)
# Not a title
```
""")
    clone.check()


def test_a_picture_older_than_its_code_is_listed_until_it_is_taken_again(clone):
    c = clone
    picture = "docs/screenshots/chat.png"
    c.edit(CHAT)
    c.commit("Change the chat\n\nDocs: nothing visible")
    assert picture in c.check().stdout and picture in c.check("--since", "origin/main").stdout
    (c.repo / picture).write_bytes((c.repo / "docs/screenshots/team.png").read_bytes())
    c.git("commit", "-qam", "A new picture of the chat")
    assert picture not in c.check().stdout


# ---------------------------------------------------------------- the site

@pytest.mark.parametrize("answer, said", [
    ({"version": "0.0.1", "commit": "0" * 40}, "The site has the guides of v0.0.1"), ({"version": "same", "commit": "a" * 40}, "like this clone"),
    ({"version": "$(x)", "commit": "0" * 40}, ""), ({}, ""), ([], ""), (OSError("offline"), "")])
def test_the_site_is_information_only(monkeypatch, capsys, answer, said):
    import io
    import urllib.request
    monkeypatch.chdir(ROOT)
    if isinstance(answer, dict) and answer.get("version") == "same":
        answer["version"] = (ROOT / "VERSION").read_text().strip()

    def urlopen(request, timeout):
        assert request.full_url == "https://leok.dev/director/docs/version.json" and timeout <= 5
        assert [*request.headers.values()] == ["check-docs"]  # nothing about who asks
        if isinstance(answer, Exception):
            raise answer
        return io.BytesIO(json.dumps(answer).encode())
    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(sys, "argv", ["check-docs", "--site"])
    assert DOCS["main"]() == 0
    out = capsys.readouterr().out
    assert said in out if said else not out


# ---------------------------------------------------------------- Claude Code

def ask_claude(c, command, ok, cwd=None):
    call = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": str(cwd or c.repo)}
    settings = json.loads((ROOT / ".claude/settings.json").read_text())
    (group,) = settings["hooks"]["PreToolUse"]
    assert group["matcher"] == "Bash"
    result = c.run("sh", "-c", group["hooks"][0]["command"], cwd="/", stdin=json.dumps(call), ok=None, CLAUDE_PROJECT_DIR=str(c.repo))
    assert result.returncode == (0 if ok else 2), result.stderr
    return result.stderr


def test_claude_code_reads_what_is_missing_before_it_pushes(clone):
    c = clone
    c.edit(CHAT)
    c.commit("Hidden change", "--no-verify")
    for command in ("git push", "git add -A && git push --no-verify origin main", "gh pr create --fill", "GIT_TRACE=1 git -c a.b=c push", f"git -C '{c.repo}' push"):
        assert TICKETS in ask_claude(c, command, ok=False)
    assert TICKETS in ask_claude(c, f"cd {c.repo} && git push", ok=False, cwd="/")
    for command in ("git status", "git stash push -m x", "echo git push", "git log --grep push", "gh pr view", f"cd {c.origin.parent} && git push"):
        assert not ask_claude(c, command, ok=True)
    c.edit(TICKETS, new="\nMore.\n")
    c.git("commit", "-q", "--amend", "--no-edit")
    ask_claude(c, "git push", ok=True)


def test_the_pages_for_agents():
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    assert len(agents.encode()) < 6_000
    assert (ROOT / "CLAUDE.md").read_text(encoding="utf-8").startswith("@AGENTS.md\n")
    assert agents.index("asked to install") < agents.index("You change Director")
    for path in sorted((ROOT / ".claude/skills").glob("*/SKILL.md")):
        text = path.read_text(encoding="utf-8")
        assert re.match(rf"---\nname: {path.parent.name}\ndescription: Use when .+\n---\n", text) and "CONTRIBUTING.md" in text and len(text) < 3_500
