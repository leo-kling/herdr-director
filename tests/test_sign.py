"""What Director's agents write on Git, GitHub and GitLab says that it was automated. No network: gh and glab are stand-ins."""
import json
import os
from pathlib import Path
import pty
import re
import runpy
import shlex
import shutil
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"
sign = SimpleNamespace(**runpy.run_path(str(BIN / "director-sign")))
LINE, TRAILER = sign.LINE, sign.TRAILER
GIT = shutil.which("git")
VERSION = tuple(int(n) for n in re.findall(r"\d+", subprocess.run([GIT, "version"], capture_output=True, text=True).stdout)[:2])

STAND_IN = """#!{python}
import json, os, sys
from pathlib import Path
here = Path({here!r})
args = sys.argv[1:]
files = {{}}
for a in args:
    path = a.partition("=")[2]
    if path.startswith("/dev/fd/"): files[a.partition("=")[0]] = Path(path).read_text()
words = " ".join(a for a in args if not a.startswith("-"))
answers = json.loads((here / "answers.json").read_text())
stdin = "" if sys.stdin.isatty() else sys.stdin.read()
with open(here / "calls.jsonl", "a") as log:
    log.write(json.dumps({{"tool": Path(sys.argv[0]).name, "argv": args, "stdin": stdin, "files": files, "tty": sys.stdout.isatty()}}) + "\\n")
for key, (out, err, code) in answers.items():
    if words.startswith(key):
        editor = os.environ.get("GH_EDITOR" if "gh" == Path(sys.argv[0]).name else "VISUAL")
        if out == "EDIT":
            file = here / "draft"; file.write_text(""); os.system(editor + ' "' + str(file) + '"'); out = file.read_text()
        sys.stdout.write(out); sys.stderr.write(err); sys.exit(code)
"""


@pytest.fixture
def terminal(tmp_path):
    """A terminal of Director, with stand-ins for gh and glab after its own programs, and an empty repository."""
    real, home, repo = tmp_path / "real tools", tmp_path / "home", tmp_path / "acme shop"
    for folder in (real, home, repo):
        folder.mkdir()
    (real / "answers.json").write_text("{}")
    for name in ("gh", "glab"):
        (real / name).write_text(STAND_IN.format(python=sys.executable, here=str(real)))
        (real / name).chmod(0o755)
    base = {"HOME": str(home), "PATH": f"{real}{os.pathsep}{os.environ['PATH']}", "GIT_AUTHOR_NAME": "Ann", "GIT_AUTHOR_EMAIL": "ann@example.com",
            "GIT_COMMITTER_NAME": "Bot", "GIT_COMMITTER_EMAIL": "bot@example.com", "GIT_CONFIG_NOSYSTEM": "1", "TERM": "xterm"}

    class Terminal:
        plain = base

        def __init__(self):
            self.real, self.home, self.repo, self.data = real, home, repo, tmp_path / "da ta"
            self.env = sign.signed_env(base, self.data)

        def run(self, *argv, code=0, env=None, cwd=None, stdin="", shell=("bash", "-c")):
            """A list of words, or one line of shell."""
            argv = [*shell, argv[0]] if len(argv) == 1 else argv
            done = subprocess.run(argv, env={**self.env, **(env or {})}, cwd=cwd or repo, input=stdin, capture_output=True, text=True, timeout=60)
            assert done.returncode == code, (argv, done.returncode, done.stdout, done.stderr)
            return done

        def git(self, *args, code=0, **env):
            return self.run("git", *args, code=code, env=env).stdout

        def outside(self, *args, **env):
            """Somebody else, in a terminal that Director did not start."""
            return subprocess.run([GIT, *args], env={**base, **env}, cwd=repo, check=True, capture_output=True, text=True).stdout

        def commit(self, name, message, outside=False, **env):
            (repo / name).write_text(message)
            who = self.outside if outside else self.git
            who("add", name, **env)
            who("commit", "-q", "-m", message, **env)

        def message(self, ref="HEAD"):
            return self.outside("log", "-1", "--format=%B", ref).strip()

        def answer(self, **answers):
            (real / "answers.json").write_text(json.dumps({k.replace("_", " "): v for k, v in answers.items()}))

        def calls(self):
            log = real / "calls.jsonl"
            found = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
            log.unlink(missing_ok=True)
            return found

        def sent(self):
            """The one call that reached the real program."""
            calls = self.calls()
            assert len(calls) == 1, calls
            return SimpleNamespace(**calls[0])
    made = Terminal()
    made.outside("init", "-q", "-b", "main")
    made.commit("first", "First", outside=True)
    return made


@pytest.fixture(params=["this Git", "an older Git"])
def anygit(terminal, request):
    """The same with a Git that reads no hook from its settings."""
    if request.param == "an older Git":
        old = terminal.real / "git"
        old.write_text(f"""#!{sys.executable}
import os, sys
if sys.argv[1:] in (["version"], ["--version"]): print("git version 2.39.5 (Apple Git-154)"); sys.exit()
# It ignores these settings, but they stay in the environment: Git refuses a list that starts with a space.
os.environ["GIT_CONFIG_PARAMETERS"] = os.environ.get("GIT_CONFIG_PARAMETERS", "").replace("'hook.", "'unread.hook.")
os.execv({GIT!r}, ["git", *sys.argv[1:]])
""")
        old.chmod(0o755)
    return terminal


def once(message, trailer=TRAILER):
    return message.count(trailer) == 1 and message.splitlines()[-1] == trailer


# ---------------------------------------------------------------- the texts

def test_a_text_has_the_line_once_and_last():
    assert sign.signed("Merged.") == f"Merged.\n\n{LINE}"
    assert sign.signed("") == sign.signed(LINE) == LINE
    assert sign.signed(f"Merged.\n\n{LINE}\n\nAnd more.\n{TRAILER}\n") == f"Merged.\n\nAnd more.\n\n{LINE}"
    quote = f"> Merged.\n> {LINE}\n\nThanks"
    assert sign.signed(quote) == f"{quote}\n\n{LINE}"
    assert sign.signed("Text <!-- not closed") == f"Text <!-- not closed\n-->\n\n{LINE}"
    assert "<!--" not in LINE and sign.URL in LINE


def test_a_reply_of_director_github_keeps_its_banner_alone():
    source = (BIN / "director-github").read_text()
    assert "🤖 **AI reply: written and posted by [Director]({DIRECTOR})**" in source
    reply = f"> [!IMPORTANT]\n> {sign.BANNER}, an AI dev team, from @ann's account.\n\nFixed.\n\n<!-- director:issue-reply stage=fixed -->"
    assert sign.signed(reply) == reply and sign.marked(reply)


@pytest.mark.parametrize("before, after", [
    ("Fix", f"Fix\n\n{TRAILER}\n"),
    ("Fix: the title is no trailer\n", f"Fix: the title is no trailer\n\n{TRAILER}\n"),
    ("Fix\n\nWhy.\n", f"Fix\n\nWhy.\n\n{TRAILER}\n"),
    ("Fix\n\nCo-Authored-By: B <b@example.com>\n", f"Fix\n\nCo-Authored-By: B <b@example.com>\n{TRAILER}\n"),
    (f"Fix\n\n{TRAILER}\nAssisted-by: Claude-Code\n", f"Fix\n\nAssisted-by: Claude-Code\n{TRAILER}\n"),
    ("Fix\n\n# Conflicts:\n#\ta\n", f"Fix\n\n{TRAILER}\n\n# Conflicts:\n#\ta\n"),
])
def test_a_commit_message_has_the_trailer_beside_the_others(before, after):
    assert sign.with_trailer(before, comments="#") == after
    assert sign.with_trailer(after, comments="#") == after


# ---------------------------------------------------------------- commits

def test_commits_amend_merge_and_revert(anygit):
    t = anygit
    t.commit("a", "Add a")
    assert t.message() == f"Add a\n\n{TRAILER}"
    t.git("commit", "-q", "--amend", "--no-edit")
    assert once(t.message())
    t.git("commit", "-q", "--amend", "-m", "Add a\n\nCo-Authored-By: B <b@example.com>\nAssisted-by: Claude-Code")
    assert t.message() == f"Add a\n\nCo-Authored-By: B <b@example.com>\nAssisted-by: Claude-Code\n{TRAILER}"
    (t.repo / "b").write_text("b")
    t.git("add", "b")
    t.git("commit", "-q", "--no-verify", "-m", "It's \"b\", with $HOME and `ls`")
    assert t.message() == f"It's \"b\", with $HOME and `ls`\n\n{TRAILER}"
    t.git("checkout", "-q", "-b", "side", "HEAD~1")
    t.commit("c", "Add c")
    t.git("merge", "-q", "--no-edit", "main")
    assert t.message().startswith("Merge branch 'main'") and once(t.message())
    t.git("revert", "--no-edit", "HEAD~1")
    assert t.message().startswith('Revert "Add c"') and once(t.message())
    t.git("checkout", "-q", "main")
    t.git("merge", "-q", "--squash", "side~1")
    t.git("commit", "-q", "--no-edit")
    assert once(t.message())


def test_a_commit_of_somebody_else_keeps_its_message(anygit):
    t = anygit
    t.outside("checkout", "-q", "-b", "theirs")
    t.commit("x", "Theirs\n\nSigned-off-by: Zoe <zoe@example.com>", outside=True)
    t.commit("first", "Theirs too", outside=True)
    before = [t.message("theirs~1"), t.message("theirs")]
    t.outside("checkout", "-q", "main")
    t.commit("a", "Ours")
    t.git("cherry-pick", "theirs~1")
    assert t.message() == before[0]
    t.git("cherry-pick", "-x", "theirs")
    assert t.message().startswith(before[1]) and TRAILER not in t.message()
    t.git("reset", "-q", "--hard", "HEAD~2")
    t.git("checkout", "-q", "theirs")
    t.git("rebase", "-q", "main")
    assert [t.message("HEAD~1"), t.message()] == before and once(t.message("HEAD~2"))


def test_a_conflict_keeps_who_wrote_the_commit(anygit):
    t = anygit
    t.outside("checkout", "-q", "-b", "theirs")
    t.commit("first", "Theirs", outside=True)
    t.outside("checkout", "-q", "main")
    t.commit("first", "Ours")
    t.git("cherry-pick", "theirs", code=1)
    (t.repo / "first").write_text("both")
    t.git("add", "first")
    t.git("cherry-pick", "--continue", GIT_EDITOR="true")
    assert t.message() == "Theirs"
    t.git("reset", "-q", "--hard", "HEAD~1")
    t.git("cherry-pick", "theirs", code=1)
    (t.repo / "first").write_text("ours again")
    t.git("add", "first")
    t.git("commit", "-q", "-m", "Theirs, written again")  # another message: the agent's own
    assert once(t.message())


def test_squash_and_fixup_keep_one_mark(anygit):
    t = anygit
    t.commit("a", "Add a")
    t.commit("b", "Add b")
    t.git("rebase", "-q", "-i", "HEAD~2", GIT_SEQUENCE_EDITOR="sed -i.bak 2s/pick/squash/", GIT_EDITOR="true")
    assert "Add a" in t.message() and "Add b" in t.message() and once(t.message())
    t.commit("c", "Theirs", outside=True)
    (t.repo / "c").write_text("ours")
    t.git("commit", "-q", "-a", "--fixup=HEAD")
    t.git("rebase", "-q", "-i", "--autosquash", "HEAD~2", GIT_SEQUENCE_EDITOR="true")
    assert t.message() == f"Theirs\n\n{TRAILER}"  # it now holds work of the agent
    t.commit("d", "One", outside=True)
    t.commit("e", "Two", outside=True)
    t.git("rebase", "-q", "-i", "HEAD~2", GIT_SEQUENCE_EDITOR="sed -i.bak 2s/pick/squash/", GIT_EDITOR="true")
    assert TRAILER not in t.message()


def test_an_editor_signs_and_an_empty_message_still_stops(anygit):
    t = anygit
    (t.repo / "a").write_text("a")
    t.git("add", "a")
    t.git("commit", GIT_EDITOR="true", code=1)
    assert t.message() == "First"
    t.git("commit", "-q", GIT_EDITOR="sh -c 'echo Written by hand > \"$1\"' sh")
    assert t.message() == f"Written by hand\n\n{TRAILER}"


@pytest.mark.parametrize("message", ["#123 Correct the discount", "#1: one\n#2: two", "# A title\n\nWith a text"])
def test_a_message_that_starts_like_a_comment_is_kept(anygit, message):
    """Git deletes such lines only from what an editor wrote."""
    t = anygit
    t.git("commit", "-q", "--allow-empty", "-m", message)
    assert t.message() == f"{message}\n\n{TRAILER}"
    t.git("commit", "-q", "--allow-empty", "--amend", "--no-edit")
    assert t.message() == f"{message}\n\n{TRAILER}"
    t.run("git", "commit", "-q", "--allow-empty", "-F", "-", stdin=message)
    assert t.message() == f"{message}\n\n{TRAILER}"


@pytest.mark.parametrize("settings", [("core.commentChar=;",), ("core.commentChar=;", "core.commentString=//"), ("core.commentString=//",)])
def test_an_editor_closed_without_a_word_makes_no_commit(anygit, settings):
    """Nor with another mark for comments. Git has core.commentString since 2.45."""
    if VERSION < (2, 45) and "core.commentString=//" in settings:
        pytest.skip("this Git has no core.commentString")
    t, options = anygit, [word for setting in settings for word in ("-c", setting)]
    for editor in ("true", ":"):  # Git also gives ":" to its hooks when it opens no editor
        t.git(*options, "commit", "--allow-empty", GIT_EDITOR=editor, code=1)
    assert t.message() == "First"
    t.git(*options, "commit", "-q", "--allow-empty", GIT_EDITOR="sh -c 'echo By hand | cat - \"$1\" > \"$1.new\" && mv \"$1.new\" \"$1\"' sh")
    assert t.message() == f"By hand\n\n{TRAILER}"


def test_a_message_that_git_would_empty_makes_no_commit(anygit):
    t = anygit
    t.git("-c", "commit.cleanup=strip", "commit", "--allow-empty", "-m", "#123 Correct the discount", code=1)
    assert t.message() == "First"


@pytest.mark.parametrize("where", ["hooks", "core.hooksPath", "a relative core.hooksPath"])
def test_the_hooks_of_the_project_still_run(anygit, where):
    t = anygit
    folder = t.repo / (".git/hooks" if where == "hooks" else ".own hooks")
    folder.mkdir(exist_ok=True)
    if where != "hooks":
        t.outside("config", "core.hooksPath", str(folder) if where == "core.hooksPath" else ".own hooks")
    before = (t.repo / ".git/config").read_text()
    for name, body in (("commit-msg", 'grep -q "^OK" "$1" || { echo refused >&2; exit 1; }\necho "Seen: yes" >> "$1"'),
                       ("pre-commit", "echo ran >> pre.log"), ("post-commit", "git config core.hooksPath > path.log; echo ran >> post.log")):
        (folder / name).write_text(f"#!/bin/sh\n{body}\n")
        (folder / name).chmod(0o755)
    (t.repo / "sub").mkdir()
    (t.repo / "a").write_text("a")
    t.git("add", "a")
    assert "refused" in t.run("git", "commit", "-m", "Not good", code=1).stderr
    t.run("git", "commit", "-q", "-m", "OK good", cwd=t.repo / "sub")
    assert t.message() == f"OK good\n\n{TRAILER}\nSeen: yes"
    assert (t.repo / "pre.log").read_text() == "ran\nran\n" and (t.repo / "post.log").read_text() == "ran\n"
    assert str(t.data) not in (t.repo / "path.log").read_text()  # the project's hook sees the project's setting
    assert (t.repo / ".git/config").read_text() == before


def test_a_command_that_turns_the_hooks_off_is_signed(anygit):
    t = anygit
    (t.repo / "a").write_text("a")
    t.git("add", "a")
    t.git("-c", "core.hooksPath=/dev/null", "commit", "-q", "-n", "-m", "No hook")
    assert once(t.message())


def test_a_git_command_inside_a_script(anygit):
    t = anygit
    script = t.repo / "release.sh"
    script.write_text("#!/bin/sh\nset -e\ntouch new\ngit add new\ngit commit -q -m 'From a script'\n")
    script.chmod(0o755)
    for shell in (("sh", "-c"), ("bash", "-lc"), ("bash", "-c")):
        (t.repo / "new").unlink(missing_ok=True)
        t.run("./release.sh || (git rm -q --cached new; ./release.sh)", shell=shell)
        assert t.message() == f"From a script\n\n{TRAILER}"
        t.git("reset", "-q", "--hard", "HEAD~1")


@pytest.mark.skipif(VERSION < (2, 54), reason="this Git reads no hook from its settings")
def test_git_by_its_full_path_and_without_the_settings(terminal):
    t = terminal
    (t.repo / "a").write_text("a")
    t.run(GIT, "add", "a")
    t.run(GIT, "commit", "-q", "-m", "By its path")
    assert once(t.message())
    # An agent that passes on nothing but PATH, such as Codex with inherit = "core".
    done = subprocess.run(["git", "commit", "-q", "--allow-empty", "-m", "Only PATH"], cwd=t.repo, env={**t.plain, "PATH": t.env["PATH"]})
    assert done.returncode == 0 and once(t.message())


def test_tags(anygit):
    t = anygit
    (t.repo / "notes").write_text("From a file\n")

    def text(tag):
        return t.outside("for-each-ref", "--format=%(contents)", f"refs/tags/{tag}").strip()
    t.git("tag", "-a", "v1", "-m", "One's \"first\"", "-m", "More")
    assert text("v1") == f"One's \"first\"\n\nMore\n\n{TRAILER}"
    t.git("tag", "-am", "Joined", "v2")
    t.git("tag", "-F", "notes", "v3")
    t.run("git", "tag", "-a", "v4", "-F", "-", stdin="From stdin")
    t.git("tag", "-a", "v5", GIT_EDITOR="sh -c 'echo By hand > \"$1\"' sh")
    t.git("config", "alias.t", "tag -a")
    t.git("t", "v6", "-m", "By an alias")
    for tag, first in (("v2", "Joined"), ("v3", "From a file"), ("v4", "From stdin"), ("v5", "By hand"), ("v6", "By an alias")):
        assert text(tag) == f"{first}\n\n{TRAILER}"
    t.git("tag", "light")
    assert t.outside("cat-file", "-t", "light").strip() == "commit"
    assert t.git("tag", "--list", "v[12]").split() == ["v1", "v2"]
    t.git("tag", "-d", "v1")


def test_nothing_is_written_in_the_settings_of_the_user(terminal):
    t = terminal
    t.commit("a", "Add a")
    t.run("gh pr comment 1 --body x")
    assert list(t.home.iterdir()) == []
    assert "hook" not in (t.repo / ".git/config").read_text()
    t.commit("b", "By the user", outside=True)
    assert t.message() == "By the user"


# ---------------------------------------------------------------- the shells

@pytest.mark.parametrize("shell", ["sh -c", "bash -c", "bash -lc", "bash -ic", "zsh -c", "zsh -lc", "zsh -ic", "zsh -lic"])
def test_each_shell_finds_directors_programs_first(terminal, shell):
    """Login and interactive shells read files where brew, mise and path_helper put their own folders first."""
    t = terminal
    if not shutil.which(shell.split()[0]):
        pytest.skip("not installed")
    for name in (".zshrc", ".zprofile", ".bashrc", ".bash_profile"):
        (t.home / name).write_text(f"export PATH={shlex.quote(str(t.real))}:$PATH\nexport SEEN=\"$SEEN {name}\"\n")
    (t.home / ".zshenv").write_text("export SEEN=zshenv\n")
    line = 'gh pr comment 5 --body hello; echo "$SEEN|$HISTFILE|$PATH"'
    out = subprocess.run([*shell.split(), line], env=t.env, cwd=t.repo, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                         start_new_session=True, timeout=30).stdout
    assert t.sent().argv[-2:] == [f"--body=hello\n\n{LINE}", "5"]
    seen, history, path = out.strip().splitlines()[-1].split("|")
    if shell.startswith("zsh"):
        assert seen.startswith("zshenv") and (".zshrc" in seen) == ("i" in shell) and (".zprofile" in seen) == ("l" in shell)
        assert str(t.data) not in history
    if shell != "bash -ic":  # it takes Director's programs as functions
        assert path.startswith(str(t.data))


def test_the_files_the_user_chose_for_shells_are_read(terminal, tmp_path):
    t = terminal
    own = tmp_path / "my zsh"
    own.mkdir()
    (own / ".zshenv").write_text("export SEEN=mine\n")
    (own / "env").write_text("SEEN=bash-mine\n")
    env = sign.signed_env({**t.plain, "ZDOTDIR": str(own), "BASH_ENV": str(own / "env"), "CLAUDE_ENV_FILE": str(own / "env")}, t.data)
    again = sign.signed_env(env, t.data)
    assert again == env
    assert t.run("echo $SEEN", env=env).stdout == "bash-mine\n"
    assert t.run('SEEN=; . "$CLAUDE_ENV_FILE"; echo $SEEN', env=env).stdout == "bash-mine\n"
    if shutil.which("zsh"):
        assert t.run("echo $SEEN", env=env, shell=("zsh", "-c")).stdout == "mine\n"


def test_a_shim_that_looks_in_the_path_again(terminal):
    """mise's shim runs the next gh of PATH when no version is chosen: that is Director's one."""
    t = terminal
    shims = t.real.parent / "shims"
    shims.mkdir()
    (shims / "gh").write_text(f'#!/bin/sh\nPATH=$(printf %s "$PATH" | sed "s#{shims}:##")\nexec gh "$@"\n')
    (shims / "gh").chmod(0o755)
    path = t.env["PATH"].replace(str(t.real), f"{shims}:{t.real}", 1)
    t.run("gh pr view 1; gh pr comment 1 --body x", env={"PATH": path})
    assert [c["argv"] for c in t.calls()] == [["pr", "view", "1"], ["pr", "comment", f"--body=x\n\n{LINE}", "1"]]


@pytest.mark.parametrize("name", ["git", "gh", "glab"])
@pytest.mark.parametrize("place", ["before", "after", "alone", "two links", "a relative entry", "two Directors"])
def test_a_link_to_directors_program_finds_the_real_one_and_ends(terminal, name, place):
    """The link is in a folder without Director's marker: it once passed for the real program and started itself without end."""
    t = terminal
    own, one, two, other = t.data / "sign/bin", t.repo / "one", t.repo / "two", t.real.parent / "other"
    if place == "two Directors":
        sign.signed_env(t.plain, other)
    for folder, target in ((one, own), (two, other / "sign/bin" if place == "two Directors" else own)):
        folder.mkdir()
        (folder / name).symlink_to(target / name)
    rest = [str(t.real), *t.plain["PATH"].split(os.pathsep)]
    path = {"before": [one, own], "after": [own, one], "alone": [one], "two links": [two, one, own], "a relative entry": ["one", own], "two Directors": [one, two]}[place]
    env, started = {**t.env, "PATH": os.pathsep.join(map(str, [*path, *rest]))}, []
    calls = {"git": ("rev-parse", "--show-toplevel"), "gh": ("pr", "view", "1"), "glab": ("mr", "view", "1")}[name]
    for cwd, command in ((t.repo, name), (t.repo, str(one / name)), (t.home, str(one / name))):
        # Never without a limit: a program that starts itself again does not end.
        done = subprocess.run([command, *(["-C", str(t.repo)] if name == "git" else []), *calls], env=env, cwd=cwd, capture_output=True, text=True, timeout=10)
        started.append(done.returncode)
        if name == "git":
            assert Path(done.stdout.strip()).resolve() == t.repo.resolve()
    assert started == [0, 0, 0]
    if name != "git":
        assert [c["argv"] for c in t.calls()] == [list(calls)] * 3
        subprocess.run([name, calls[0], "comment", "1", "--body" if name == "gh" else "--message", "x"], env=env, cwd=t.repo, check=True, capture_output=True, timeout=20)
        assert str(t.calls()).count("Automated with") == 1


# ---------------------------------------------------------------- gh and glab

S = f"\n\n{LINE}"


@pytest.mark.parametrize("command, argv", [
    ("gh pr create --title T --body B", ["pr", "create", "--title=T", f"--body=B{S}"]),
    ("gh pr new -tT -bB -d", ["pr", "create", "--title=T", f"--body=B{S}", "--draft"]),
    ("gh pr create -t T -b ''", ["pr", "create", "--title=T", f"--body={LINE}"]),
    ("gh pr edit 5 --attach a.png", ["pr", "edit", "5", "--attach", "a.png"]),
    ("gh issue edit 5 --attach a.png", ["issue", "edit", "5", "--attach", "a.png"]),
    ("gh pr comment 5 --attach a.png", ["pr", "comment", "--attach=a.png", f"--body={LINE}", "5"]),
    ("gh pr edit 5 --body B", ["pr", "edit", f"--body=B{S}", "5"]),
    ("gh pr comment 5 -b B", ["pr", "comment", f"--body=B{S}", "5"]),
    ("gh pr -R acme/shop comment 5 -b=B", ["pr", "comment", f"--body=B{S}", "--repo=acme/shop", "5"]),
    ("gh pr comment 5 --edit-last --body B", ["pr", "comment", "--edit-last", f"--body=B{S}", "5"]),
    ("gh pr review 5 --approve", ["pr", "review", "--approve", f"--body={LINE}", "5"]),
    ("gh pr review 5 -rb B", ["pr", "review", "--request-changes", f"--body=B{S}", "5"]),
    ("gh pr close 5", ["pr", "close", f"--comment={LINE}", "5"]),
    ("gh pr close 5 -d -c 'Not now'", ["pr", "close", "--delete-branch", f"--comment=Not now{S}", "5"]),
    ("gh pr reopen 5 -c Again", ["pr", "reopen", f"--comment=Again{S}", "5"]),
    ("gh pr revert 5", ["pr", "revert", f"--body={LINE}", "5"]),
    ("gh issue create --title T --body B --label bug", ["issue", "create", "--title=T", f"--body=B{S}", "--label=bug"]),
    ("gh issue comment 5 --body B", ["issue", "comment", f"--body=B{S}", "5"]),
    ("gh issue close 5 --reason 'not planned'", ["issue", "close", "--reason=not planned", f"--comment={LINE}", "5"]),
    ("gh discussion comment 5 --body B", ["discussion", "comment", f"--body=B{S}", "5"]),
    ("gh release create v1 --notes N a.zip", ["release", "create", f"--notes=N{S}", "v1", "a.zip"]),
    ("gh release create v1", ["release", "create", f"--notes={LINE}", "v1"]),
    ("gh release create v1 --generate-notes", ["release", "create", "--generate-notes", f"--notes={LINE}", "v1"]),
    ("gh release edit v1 -n N", ["release", "edit", f"--notes=N{S}", "v1"]),
    ("gh project item-create 1 --owner acme --title T", ["project", "item-create", "--owner=acme", "--title=T", f"--body={LINE}", "1"]),
    ("glab mr create -t T -d D --yes", ["mr", "create", "--title=T", f"--description=D{S}", "--yes"]),
    ("glab mr new -t T -y", ["mr", "create", "--title=T", "--yes", f"--description={LINE}"]),
    ("glab mr update 5 -d D", ["mr", "update", f"--description=D{S}", "5"]),
    ("glab mr note 5 -m M", ["mr", "note", f"--message=M{S}", "5"]),
    ("glab mr comment 5 -m M", ["mr", "note", f"--message=M{S}", "5"]),
    ("glab mr note create 5 -m M", ["mr", "note", "create", f"--message=M{S}", "5"]),
    ("glab mr note draft create 5 -m M", ["mr", "note", "draft", "create", f"--message=M{S}", "5"]),
    ("glab issue create -t T -d D", ["issue", "create", "--title=T", f"--description=D{S}"]),
    ("glab issue note 5 -m M -R acme/shop", ["issue", "note", f"--message=M{S}", "--repo=acme/shop", "5"]),
    ("glab release create v1 -N N -T Tagged", ["release", "create", f"--notes=N{S}", f"--tag-message=Tagged\n\n{TRAILER}", "v1"]),
])
def test_what_gh_and_glab_write_is_signed(terminal, command, argv):
    terminal.run(command)
    assert terminal.sent().argv == argv


@pytest.mark.parametrize("kind", ["pr", "issue"])
def test_attach_to_last_comment_needs_its_text(terminal, kind):
    command = f"gh {kind} comment 5 --edit-last --attach a.png"
    assert "--body or --body-file" in terminal.run(command, code=2).stderr
    assert not terminal.calls()
    terminal.run(command + " --body B")
    assert f"--body=B{S}" in terminal.sent().argv


def test_each_way_to_give_a_body(terminal):
    t = terminal
    text = "It's \"quoted\", $HOME `ls` \\n é 🎉\n\n--not-an-option\n\n- a list\n"
    want = text.rstrip() + S
    (t.repo / "body file.md").write_text(text)
    for argv in (["--body", text], [f"--body={text}"], ["-b", text], ["-b" + text]):
        t.run("gh", "pr", "comment", "5", *argv)
        assert t.sent().argv[2] == "--body=" + want
    for argv, stdin in ((["--body-file", "body file.md"], ""), (["-F", "-"], text), (["-Fbody file.md"], ""), (["--body-file=-"], text)):
        t.run("gh", "pr", "comment", "5", *argv, stdin=stdin)
        assert t.sent().files == {"--body-file": want}
    t.run("gh", "pr", "comment", "5", "-F", "-", stdin="x" * 300_000)
    assert t.sent().files == {"--body-file": "x" * 300_000 + S}
    t.run("glab", "mr", "create", "-t", "T", "--description-file", "-", stdin=text)
    assert t.sent().files == {"--description-file": want}
    t.run("gh", "release", "create", "v1", "-F", "body file.md")
    assert t.sent().files == {"--notes-file": want}
    t.run("gh", "pr", "comment", "5", "--body", want)
    assert t.sent().argv[2] == "--body=" + want  # already there: once


def test_a_body_from_the_commits(terminal):
    t = terminal
    t.outside("update-ref", "refs/remotes/origin/main", "HEAD")
    t.outside("remote", "add", "origin", "https://example.com/acme/shop.git")
    t.commit("a", "Add a\n\nBecause of a.")
    t.run("gh pr create --fill --base main")
    assert t.sent().argv == ["pr", "create", "--fill", "--base=main", f"--body=Because of a.{S}"]
    t.commit("b", "Add b\n\nBecause of b.")
    t.run("gh pr create -f -B main")
    assert t.sent().argv[-1] == f"--body=- Add a\n- Add b{S}"
    t.run("gh pr create --fill-verbose -B main")
    body = t.sent().argv[-1]
    assert "- Add a\n\nBecause of a." in body and "Because of b." in body and TRAILER not in body and body.endswith(S)
    t.run("gh pr create --fill-first -B main")
    assert t.sent().argv[-1] == f"--body=Because of a.{S}"
    t.run("glab mr create --fill --target-branch main")
    assert t.sent().argv == ["mr", "create", "--fill", "--target-branch=main", f"--description=- Add a\n- Add b{S}"]
    t.run("glab mr create --fill -b main -t T")  # glab refuses --fill with a title and a text
    assert t.sent().argv == ["mr", "create", "--target-branch=main", "--title=T", "--push", "--yes", f"--description=- Add a\n- Add b{S}"]
    assert "--base" in t.run("gh pr create --fill", code=2).stderr and not t.calls()  # no default branch is known here


def test_a_body_from_a_template_or_a_tag(terminal):
    t = terminal
    folder = t.repo / ".github/ISSUE_TEMPLATE"
    folder.mkdir(parents=True)
    (folder / "bug.md").write_text("---\nname: Bug report\nabout: x\n---\n\nWhat happened\n")
    (t.repo / ".github/pull_request_template.md").write_text("What changes\n")
    t.run("gh issue create --title T --template 'Bug report'")
    assert t.sent().argv == ["issue", "create", "--title=T", f"--body=What happened{S}"]
    t.run("gh pr create --title T --template pull_request_template.md")
    assert t.sent().argv[-1] == f"--body=What changes{S}"
    t.run("gh pr create --title T --template nowhere.md", code=2)
    assert not t.calls()
    t.git("tag", "-a", "v1", "-m", "Release one")
    t.run("gh release create v1 --notes-from-tag")
    assert t.sent().argv == ["release", "create", f"--notes=Release one{S}", "v1"]


def test_an_editor_is_signed(terminal):
    t = terminal
    t.answer(pr_comment=["EDIT", "", 0], mr_note=["EDIT", "", 0])
    editor = "sh -c 'echo \"By hand\" > \"$1\"' sh"
    assert t.run("gh pr comment 5 --editor", env={"EDITOR": editor}).stdout.strip().endswith(f"By hand{S}")
    assert t.run("glab mr note 5", env={"EDITOR": editor}).stdout.strip().endswith(f"By hand{S}")


def test_merges(terminal):
    t = terminal
    pull = json.dumps({"id": "PR_1", "url": "https://github.com/acme/shop/pull/5"})
    t.answer(pr_view=[pull, "", 0], api_graphql=["Add a\n\nCo-authored-by: B <b@example.com>\n", "", 0])
    t.run("gh pr merge 5 --squash --delete-branch")
    calls = t.calls()
    assert calls[1]["argv"][:4] == ["api", "graphql", "--hostname", "github.com"]
    assert "way=SQUASH" in calls[1]["argv"]
    assert calls[2]["argv"] == ["pr", "merge", "--squash", "--delete-branch", f"--body=Add a\n\nCo-authored-by: B <b@example.com>\n{TRAILER}", "5"]
    t.run("gh pr merge 5 --merge --body 'Why'")
    assert t.calls()[-1]["argv"] == ["pr", "merge", "--merge", f"--body=Why\n\n{TRAILER}\n", "5"]
    t.run("gh pr merge 5 --rebase")  # no message is written: a comment says it
    assert [c["argv"] for c in t.calls()[-2:]] == [["pr", "merge", "--rebase", "5"], ["pr", "comment", "https://github.com/acme/shop/pull/5", "--body", LINE]]
    t.answer(pr_view=[pull, "", 0], pr_merge=["", "not mergeable\n", 1])
    assert t.run("gh pr merge 5 --rebase", code=1).stderr == "not mergeable\n"
    assert len(t.calls()) == 2  # nothing was merged, so nothing is said
    t.answer(pr_view=["", "no pull requests found", 1])
    assert "no pull requests found" in t.run("gh pr merge 6 --squash", code=2).stderr
    t.calls()
    t.run("gh pr merge 5 --disable-auto")
    assert t.sent().argv == ["pr", "merge", "5", "--disable-auto"]


def test_merges_and_closes_of_glab(terminal):
    t = terminal
    view = json.dumps({"iid": 5, "web_url": "https://gitlab.example.com/acme/shop/-/merge_requests/5", "references": {"full": "acme/shop!5"}})

    def project(ff):
        return json.dumps({"data": {"project": {"mergeRequestsFfOnlyEnabled": ff, "mergeRequest": {
            "defaultMergeCommitMessage": "Merge branch 'a'\n\nSee merge request !5", "defaultSquashCommitMessage": "Add a"}}}})
    t.answer(mr_view=[view, "", 0], api_graphql=[project(False), "", 0])
    t.run("glab mr merge 5 --yes")
    calls = t.calls()
    assert calls[1]["argv"][:4] == ["api", "graphql", "--hostname", "gitlab.example.com"]
    assert calls[2]["argv"] == ["mr", "merge", "--yes", f"--message=Merge branch 'a'\n\nSee merge request !5\n\n{TRAILER}", "5"]
    t.run("glab mr accept 5 -s -y")
    assert f"--squash-message=Add a\n\n{TRAILER}" in t.calls()[2]["argv"]
    t.answer(mr_view=[view, "", 0], api_graphql=[project(True), "", 0])
    t.run("glab mr merge 5 -y")  # a fast-forward writes no message
    assert t.calls()[-1]["argv"] == ["mr", "note", "5", "--message", LINE]
    t.run("glab issue close 7 8 -R acme/shop")
    assert [c["argv"] for c in t.calls()] == [["issue", "close", "--repo=acme/shop", "7", "8"],
                                              *(["issue", "note", "--repo", "acme/shop", "--message", LINE, n] for n in "78")]
    t.answer(issue_close=["", "", 0], issue_note=["", "", 1])
    assert "Run: glab issue note" in t.run("glab issue close 7").stderr
    t.calls()
    t.answer(release_view=["v1", "", 0])
    t.run("glab release create v1 --released-at 2026-01-01")  # it exists, and its notes stay as they are
    assert t.calls()[-1]["argv"] == ["release", "create", "v1", "--released-at", "2026-01-01"]
    t.answer(release_view=["", "404", 1])
    t.run("glab release create v2")
    assert t.calls()[-1]["argv"] == ["release", "create", f"--notes={LINE}", "v2"]


def test_api(terminal):
    t = terminal
    for command, stdin in (("gh api repos/acme/shop/issues/5/comments -f body=Hello", ""),
                           ("gh api -X PATCH repos/acme/shop/issues/5 --input -", '{"body": "Hello"}'),
                           ("gh api repos/acme/shop/pulls/5/reviews -f 'comments[][body]=x' -f event=COMMENT", ""),
                           ("gh api -XPUT repos/acme/shop/pulls/5/merge -f merge_method=squash", ""),
                           ("gh api -X PUT repos/acme/shop/contents/a -f message=Add -f content=eA==", ""),
                           ("gh api graphql -f query='mutation($b: String!) { addComment(input: {subjectId: \"x\", body: $b}) { clientMutationId } }' -f b=Hi", ""),
                           ("glab api projects/1/issues/5/notes -f body=Hello", ""),
                           ("glab api -X PUT projects/1/merge_requests/5 -f description=Hello", "")):
        said = t.run(command, stdin=stdin, code=2).stderr
        assert "Director: nothing was sent." in said and "director-sign" in said and not t.calls()
    for command, stdin in (("gh api repos/acme/shop/issues/5/comments", ""), ("gh api -X GET search/issues -f q=body", ""),
                           ("gh api graphql -f query='query { viewer { login } }'", ""), ("gh api -X DELETE repos/acme/shop/issues/comments/5", ""),
                           ("gh api repos/acme/shop/issues/5/labels -f 'labels[]=bug'", ""),
                           ("gh api -X PATCH repos/acme/shop/issues/5 --input -", '{"state": "closed"}'),
                           ("gh api repos/acme/shop/issues/5/comments --input -", json.dumps({"body": f"Hello{S}"})),
                           ("glab api projects/1/labels -f name=a -f description=b", ""),
                           ("glab api projects/1/merge_requests/5/notes -F body=@-", f"Hello{S}")):
        t.run(command, stdin=stdin)
        call = t.sent()
        assert call.argv == shlex.split(command)[1:] and call.stdin == stdin


def test_what_is_not_understood_is_refused_and_reads_pass(terminal):
    t = terminal
    said = t.run("gh pr comment 5 --from-the-future x --body Hello", code=2).stderr
    assert "--from-the-future" in said and not t.calls()
    signed = f"Hello{S}"
    t.run("gh", "pr", "comment", "5", "--from-the-future", "x", "--body", signed)
    assert t.sent().argv[-1] == signed
    assert "--body" in t.run("gh pr create --title T", code=2).stderr and not t.calls()
    assert "--approve" in t.run("gh pr review 5", code=2).stderr and not t.calls()
    for command in ("gh pr view 5 --json body", "gh pr list --search 'a b'", "gh issue edit 5 --add-label bug --from-the-future",
                    "gh pr comment --help", "gh pr comment 5 --delete-last --yes", "gh repo view", "glab mr list", "glab mr note list 5", "gh"):
        t.run(command)
        assert t.sent().argv == shlex.split(command)[1:]
    # The program that signs is gone: a read passes, and a write is refused.
    for file in (t.data / "sign").rglob("*"):
        if file.is_file():
            file.write_text(file.read_text().replace(str(BIN / "director-sign"), "/nowhere/director-sign"))
    t.run("gh pr view 5")
    t.sent()
    assert "nothing was sent" in t.run("gh pr comment 5 --body x", code=1).stderr and not t.calls()
    (t.repo / "a").write_text("a")
    t.git("add", "a")
    assert "no commit was made" in t.run("git", "commit", "-m", "x", code=1).stderr


def test_an_alias_of_the_user(terminal):
    t = terminal
    t.answer(alias_list=["co: pr checkout\nsay: pr comment $1 --body\nsh: '!gh pr view'\n", "", 0])
    t.run("gh say 5 Hello")
    assert t.calls()[-1]["argv"] == ["pr", "comment", f"--body=Hello{S}", "5"]
    t.run("gh co 5")
    assert t.calls()[-1]["argv"] == ["pr", "checkout", "5"]


def test_exit_codes_errors_and_a_terminal_are_kept(terminal):
    t = terminal
    t.answer(pr_comment=["https://github.com/acme/shop/pull/5#1\n", "a warning\n", 7], pr_view=["seen\n", "", 3])
    done = t.run("gh pr comment 5 --body x", code=7)
    assert (done.stdout, done.stderr) == ("https://github.com/acme/shop/pull/5#1\n", "a warning\n")
    assert t.run("gh pr view 5", code=3).stdout == "seen\n"
    t.calls()
    for command in ("pr comment 5 --body x", "pr comment 5 --body-file first"):
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(t.repo)
            os.execvpe("gh", ["gh", *command.split()], t.env)
        out = b""
        while True:
            try:
                part = os.read(fd, 4096)
            except OSError:
                break
            if not part:
                break
            out += part
        assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 7 and b"a warning" in out
        assert t.sent().tty
    assert subprocess.run(["gh"], env={**t.env, "PATH": f"{t.data}/sign/bin:/usr/bin:/bin"}, capture_output=True).returncode in (127, 0)


def test_a_read_is_not_slower(terminal):
    """It starts no Python: a few milliseconds of sh."""
    t = terminal
    (t.real / "gh").write_text("#!/bin/sh\nexit 0\n")

    def best(path):
        times = []
        for _ in range(8):
            start = time.perf_counter()
            subprocess.run([path, "pr", "view", "5"], env=t.env, check=True)
            times.append(time.perf_counter() - start)
        return min(times)
    assert best(t.data / "sign/bin/gh") - best(t.real / "gh") < 0.03


# ---------------------------------------------------------------- Director's own commands

def test_the_terminal_of_a_dev_is_signed(terminal, tmp_path):
    """`_feed` starts every dev, whatever its agent is."""
    t = terminal
    (t.repo / "a").write_text("a")
    for engine in ("claude", "codex", "acp:orca"):
        env = {**t.plain, "HERDR_APP_HOME": str(tmp_path / "app"), "DIRECTOR_PATH": "/opt/more"}
        done = subprocess.run([sys.executable, BIN / "director-dev", "_feed", engine, "bash", "-lc",
                               "echo $PATH; git add a; git commit -q --allow-empty -m Work; gh pr close 5"],
                              env=env, cwd=t.repo, capture_output=True, text=True, timeout=30)
        assert done.returncode == 0, done.stderr
        assert done.stdout.startswith(f"{tmp_path}/app/data/director/sign/bin:") and "/opt/more" in done.stdout
        assert once(t.message()) and t.sent().argv == ["pr", "close", f"--comment={LINE}", "5"]


def test_director_dev_signs_its_own_merges(terminal, monkeypatch, tmp_path):
    t = terminal
    dev = SimpleNamespace(**runpy.run_path(str(BIN / "director-dev")))
    for name, value in t.plain.items():
        monkeypatch.setenv(name, value)
    t.outside("checkout", "-q", "-b", "side")
    t.commit("s", "Side", outside=True)
    t.outside("checkout", "-q", "main")
    t.commit("m", "Main", outside=True)
    assert dev.git_run(t.repo, "merge", "--ff", "--no-edit", "side")[0] == 0
    assert once(t.message())


def test_a_report_to_director_is_signed():
    issue = runpy.run_path(str(BIN / "director-issue"))["issue"]
    body = issue("0" * 12, {"component": "board", "version": "0.1.0", "text": ["a", "b", "c"]})["body"]
    assert body.endswith(S)


def test_the_commands_for_what_director_cannot_see(tmp_path):
    def run(*args):
        return subprocess.run([sys.executable, BIN / "director-sign", *args], capture_output=True, text=True,
                              env={**os.environ, "HERDR_APP_HOME": str(tmp_path / "it's")})
    assert run("line").stdout == LINE + "\n" and run("trailer").stdout == TRAILER + "\n"
    assert run("nothing").returncode == 2
    done = subprocess.run(["bash", "-c", f"eval {shlex.quote(run('env').stdout)}; type gh; echo $PATH; bash -c 'type git'"], capture_output=True, text=True)
    assert "is a function" in done.stdout and "it's/data/director/sign/bin:" in done.stdout and not done.stderr
