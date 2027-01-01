"""get.sh, herdr-director and Director from a package: a private home, stand-ins for Herdr and curl, no network."""
import fcntl
import hashlib
import json
import os
import pty
import runpy
import select
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = "https://github.com/leo-kling/herdr-director.git"
WARNING = "run commands without asking you, and without a sandbox"
HERDR_APP = """case "$1" in
  --version) echo "herdr-app ${HERDR_VERSION:-0.1.21}" ;;
  check) test -f "$2/mod.json" ;;
  "") echo opened >> "$HOME/opened" ;;
esac"""


def script(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n" + body + "\n")
    path.chmod(0o755)


def tree(folder):
    """Every path under it, with what it holds."""
    return {str(p.relative_to(folder)): None if p.is_dir() else p.read_bytes() for p in folder.rglob("*")}


def during_the_download(c, body):
    """Git, which runs `body` first when it clones."""
    (c.tools / "git").unlink()  # a link to the real one: never write through it
    script(c.tools / "git", f"""if [ "$1" = clone ]; then {body}; fi
exec "{shutil.which("git")}" "$@" """)


@pytest.fixture(scope="session")
def published(tmp_path_factory):
    """The repository on GitHub: v0.9.0, from before herdr-director, v1.0.0, v1.0.1, then a commit that no release has yet."""
    seed = tmp_path_factory.mktemp("published") / "herdr-director"
    seed.mkdir()
    env = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_AUTHOR_NAME="Test", GIT_AUTHOR_EMAIL="test@example.org",
               GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.org")

    def git(*args):
        subprocess.run(["git", "-c", "maintenance.auto=false", *args], cwd=seed, env=env, capture_output=True, check=True)

    git("init", "-q", "-b", "main")
    (seed / "mods/director").mkdir(parents=True)
    (seed / "mods/director/mod.json").write_text("{}")
    script(seed / "install.sh", 'echo "a long list of files"; [ ! -e "$HOME/broken" ] || exit 1; touch "$HOME/old-installer"')
    git("add", ".")
    git("commit", "-qm", "0.9.0")
    git("tag", "-a", "v0.9.0", "-m", "0.9.0")
    shutil.rmtree(seed / "mods")
    for name in ("mods", "skill", "hooks", "migration"):
        shutil.copytree(ROOT / name, seed / name, symlinks=True, ignore=shutil.ignore_patterns("__pycache__"))
    for name in ("install.sh", "get.sh", "LICENSE"):
        shutil.copy2(ROOT / name, seed)
    for version in ("1.0.0", "1.0.1"):
        (seed / "VERSION").write_text(version + "\n")
        (seed / "CHANGELOG.md").write_text(f"# Changelog\n\n## [{version}] - 2026-12-26\n\n- Something new\n")
        git("add", ".")
        git("commit", "-qm", version)
        git("tag", "-a", "v" + version, "-m", version)
    (seed / "not-released").write_text("")
    git("add", ".")
    git("commit", "-qm", "later")
    return seed


@pytest.fixture
def computer(tmp_path, published):
    home, tools = tmp_path / "home", tmp_path / "tools"
    home.mkdir()
    tools.mkdir()
    (tools / "python3").symlink_to(sys.executable)
    (tools / "git").symlink_to(shutil.which("git"))
    script(tools / "uname", 'case "$1" in -s) echo "${SYSTEM:-Linux}" ;; -m) echo "${MACHINE:-x86_64}" ;; esac')
    script(tools / "sysctl", "echo ${APPLE_CHIP:-0}")
    script(tools / "sudo", 'echo "$@" >> "$HOME/sudo"')
    # Herdr's own installer, as it leaves things.
    script(tmp_path / "herdr-installer", f"""[ ! -e "$HOME/herdr-fails" ] || {{ echo 'herdr: download failed' >&2; exit 1; }}
[ ! -e "$HOME/herdr-nothing" ] || exit 0
mkdir -p "$HOME/.local/bin"
cp "{tmp_path}/herdr-app" "$HOME/.local/bin/herdr-app"
cat > "$HOME/.local/bin/hc" <<'STUB'
#!/bin/sh
if [ "$1" = ls ]; then echo '{{"terminals":[]}}'; else echo hc 0.1.23; fi
STUB
chmod +x "$HOME/.local/bin/hc" """)
    script(tmp_path / "herdr-app", HERDR_APP)
    script(tools / "curl", f"""echo "$@" >> "$HOME/downloads"
[ ! -e "$HOME/offline" ] || exit 6
[ "$1 $2 $3" = "-fsSL https://releases.herdr.dev/app/install.sh -o" ] && cp "{tmp_path}/herdr-installer" "$4" """)
    settings = tmp_path / "gitconfig"
    settings.write_text(f'[url "{published}"]\n\tinsteadOf = {REPOSITORY}\n')
    env = dict(HOME=str(home), PATH=f"{tools}:/usr/bin:/bin", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=str(settings), TMPDIR=str(tmp_path),
               DIRECTOR_TEST_APPLICATIONS=str(tmp_path / "Applications"), GIT_ALLOW_PROTOCOL="file")

    def run(*command, stdin=None, **extra):
        """Without a terminal at all."""
        return subprocess.run(command, input=stdin, cwd=home, env={**env, **extra}, capture_output=True, text=True, start_new_session=True)

    def talk(command, *answers, stdin=None, **extra):
        """In a terminal, with something else on stdin, as after `curl |`. Each answer waits for a question."""
        terminal, side = pty.openpty()
        file = tmp_path / "stdin"
        file.write_text(stdin or "")
        owner = "import fcntl, os, sys, termios; fcntl.ioctl(1, termios.TIOCSCTTY, 0); os.execvp(sys.argv[1], sys.argv[1:])"
        with file.open() as pipe:
            child = subprocess.Popen([sys.executable, "-c", owner, *command], stdin=pipe, stdout=side, stderr=side, cwd=home,
                                     env={**env, **extra}, start_new_session=True)
        os.close(side)
        said, asked, answers, end = "", 0, list(answers), time.monotonic() + 30
        while time.monotonic() < end:
            if not select.select([terminal], [], [], 0.2)[0]:
                continue
            try:
                chunk = os.read(terminal, 65536)
            except OSError:  # Linux says so when the other side is gone. macOS reads nothing.
                break
            if not chunk:
                break
            said += chunk.decode(errors="replace")
            question = said[asked:].rstrip()
            if question.endswith(("[y/N]", "press Enter here.", "cancel.\n>", "cancel.\r\n>")):
                asked = len(said)
                # The last question is only asked where there is a desktop.
                os.write(terminal, (answers.pop(0) if answers and "Open Herdr now?" not in question else "n").encode() + b"\n")
        else:
            child.kill()
        code = child.wait()
        os.close(terminal)
        assert not answers, said
        return SimpleNamespace(returncode=code, said=said.replace("\r\n", "\n"))

    text = (ROOT / "get.sh").read_text()

    def get(*answers, flags=(), **extra):
        """The line of the guide: the script comes on stdin."""
        file = tmp_path / "piped.sh"
        file.write_text(text)
        if answers:
            return talk(["sh", "-c", f'cat "{file}" | sh -s -- "$@"', "sh", *flags], *answers, **extra)
        done = run("sh", "-s", "--", *flags, stdin=text, **extra)
        return SimpleNamespace(returncode=done.returncode, said=done.stdout + done.stderr)

    app = home / ".config/herdr-app"
    return SimpleNamespace(home=home, tools=tools, app=app, run=run, talk=talk, get=get, tmp=tmp_path, folder=home / ".local/share/herdr-director",
                           manifest=lambda: json.loads((app / "data/director/install.json").read_text()),
                           give_herdr=lambda: run("sh", str(tmp_path / "herdr-installer")).check_returncode())


# ---------------------------------------------------------------- get.sh

def test_from_nothing_one_yes_installs_herdr_then_director(computer):
    c = computer
    done = c.get("y")
    assert done.returncode == 0, done.said
    before, after = done.said.split("Go on? [y/N]")
    assert WARNING in " ".join(before.split()) and "to-be-asked-first" in before
    assert "Herdr            missing" in before and "https://releases.herdr.dev/app/install.sh" in before and str(c.folder) in before
    assert "Installing Herdr" in after and "Director 1.0.1 is installed" in after and "No coding agent yet, and that is fine" in after
    assert "Beside Spaces" in after and "choose Director" in after
    assert (c.home / "downloads").read_text().count("\n") == 1 and not (c.home / "sudo").exists()
    assert c.manifest()["version"] == "1.0.1" and c.manifest()["source"] == str(c.folder.resolve()) and "package" not in c.manifest()
    # The last release, not what main has since, and a clone that can update itself.
    assert not (c.folder / "not-released").exists()
    assert c.run("git", "-C", str(c.folder), "rev-parse", "--abbrev-ref", "HEAD@{upstream}").stdout.strip() == "origin/main"
    assert (c.home / ".local/bin/herdr-director").is_file()
    assert not list(c.tmp.glob("tmp.*"))


@pytest.mark.parametrize("answer", ["n", "", "maybe"])
def test_anything_but_yes_changes_nothing(computer, answer):
    done = computer.get(answer)
    assert done.returncode == 1 and "Nothing was changed." in done.said
    assert tree(computer.home) == {}


def test_without_a_terminal_it_refuses_unless_yes(computer):
    c = computer
    done = c.get()
    assert done.returncode == 1 and "no terminal" in done.said and "--yes" in done.said and tree(c.home) == {}
    done = c.get(flags=["--yes"])
    assert done.returncode == 0 and WARNING in " ".join(done.said.split()), done.said
    assert c.manifest()["version"] == "1.0.1" and not (c.home / "opened").exists()


def test_someone_who_has_herdr_only_gets_director(computer):
    c = computer
    c.give_herdr()
    done = c.get("y")
    assert done.returncode == 0 and "install Herdr" not in done.said and "Herdr            0.1.21" in done.said, done.said
    assert not (c.home / "downloads").exists()


@pytest.mark.parametrize("linked", [True, False])
def test_doctor_reports_a_refused_update_until_it_succeeds(computer, published, linked):
    c = computer
    c.give_herdr()
    c.run("git", "clone", "-q", str(published), str(c.folder)).check_returncode()
    c.run("git", "-C", str(c.folder), "reset", "-q", "--hard", "v1.0.0").check_returncode()
    path = f"{c.home}/.local/bin:{c.tools}:/usr/bin:/bin"
    c.run(str(c.folder / "install.sh"), *(["--link"] if linked else []), PATH=path).check_returncode()
    before = c.manifest()
    host = c.home / ".local/bin/herdr-app"
    script(host, HERDR_APP.replace('test -f "$2/mod.json"', 'echo "unsupported mod" >&2; exit 1'))
    failed = c.run("herdr-director", "update", PATH=path)
    assert failed.returncode == 1 and "unsupported mod" in failed.stderr
    assert c.manifest() == before
    if linked:
        assert c.run("git", "-C", str(c.folder), "rev-parse", "HEAD").stdout.strip() == before["commit"]
        assert (c.app / "mods/director").is_symlink()
    updater(c, "check", "--max-age", "0").check_returncode()
    tool = c.app / "mods/director/bin/director-update"
    original = tool.read_text()
    if linked:  # an older release can lack the new updater helpers
        tool.write_text(original.replace("def install_base(", "def old_base(").replace("def unfinished(", "def old_pending("))
    doctor = c.run("herdr-director", "doctor", PATH=path)
    assert doctor.returncode == 1 and "failed   Director update" in doctor.stdout
    assert ("refused" if linked else "did not finish") in doctor.stdout
    if linked:
        tool.write_text(original)
    script(host, HERDR_APP)
    c.run("herdr-director", "update", PATH=path).check_returncode()
    assert c.manifest()["version"] == "1.0.1"
    assert c.run("herdr-director", "doctor", PATH=path).returncode == 0


def test_a_director_already_there_is_updated_where_it_is(computer, published):
    c = computer
    c.give_herdr()
    mine = c.home / "code/my clone"
    mine.parent.mkdir()
    c.run("git", "clone", "-q", str(published), str(mine)).check_returncode()
    c.run("git", "-C", str(mine), "reset", "-q", "--hard", "v1.0.0").check_returncode()
    c.run("bash", str(mine / "install.sh"), "--no-bin", PATH=f"{c.home}/.local/bin:{c.tools}:/usr/bin:/bin").check_returncode()
    assert c.manifest()["version"] == "1.0.0"
    done = c.get("yes")
    assert done.returncode == 0 and "updated from 1.0.0 to 1.0.1" in done.said and "Director         1.0.0" in done.said, done.said
    assert c.manifest()["source"] == str(mine.resolve()) and c.manifest()["options"] == {"bin": False}
    assert not c.folder.exists()
    assert "up to date: 1.0.1" in c.get("y").said


def older_director(c):
    """The installed commands as they were before --release."""
    info = c.manifest()
    mod = next(entry for entry in info["files"] if entry["label"] == "mods/director")
    for name in ("bin/herdr-director", "bin/director-update"):
        path = Path(mod["path"]) / name
        path.write_text(path.read_text().replace('"--release"', '"--not-yet"'))
        mod["fp"]["files"][name] = hashlib.sha256(path.read_bytes()).hexdigest() + "+x"
    (c.app / "data/director/install.json").write_text(json.dumps(info))


@pytest.mark.parametrize("older", [False, True])
def test_the_line_never_installs_what_no_release_has(computer, older):
    """main has a commit after v1.0.1, as between a merge and its release."""
    c = computer
    c.get("y")
    before = c.manifest()
    if older:
        older_director(c)
    c.run("git", "-C", str(c.folder), "tag", "v1.0.2", "origin/main").check_returncode()  # made here: GitHub does not have it
    done = c.get("y")
    assert done.returncode == 0 and "Director is up to date: 1.0.1." in done.said, done.said
    assert c.manifest()["commit"] == before["commit"] and c.manifest()["files"] == before["files"]  # the release, whole
    assert not (c.folder / "not-released").exists()


@pytest.mark.parametrize("older", [False, True])
def test_a_clone_ahead_of_the_last_release_is_left_as_it_is(computer, older):
    c = computer
    c.get("y")
    c.run("git", "-C", str(c.folder), "merge", "-q", "--ff-only", "origin/main").check_returncode()
    c.run("bash", str(c.folder / "install.sh"), PATH=f"{c.home}/.local/bin:{c.tools}:/usr/bin:/bin").check_returncode()
    if older:
        older_director(c)
    before = c.manifest()
    done = c.get("y")
    assert done.returncode == 0 and f"left as it is: {c.folder} is ahead of the last release, v1.0.1." in done.said, done.said
    assert c.manifest() == before and (c.folder / "not-released").exists()
    # Without Director in Herdr, nothing says that this folder may be installed.
    shutil.rmtree(c.app)
    done = c.get("y")
    assert done.returncode == 1 and "is ahead of the last release, v1.0.1, and was left as it is" in done.said, done.said
    assert not c.app.exists() and (c.folder / "not-released").exists()


def test_an_older_director_says_what_the_line_changed(computer, published):
    c = computer
    c.get("y")
    c.run("git", "-C", str(c.folder), "reset", "-q", "--hard", "v1.0.0").check_returncode()
    c.run("bash", str(c.folder / "install.sh"), PATH=f"{c.home}/.local/bin:{c.tools}:/usr/bin:/bin").check_returncode()
    older_director(c)
    done = c.get("y")
    assert done.returncode == 0 and "Director is updated from 1.0.0 to 1.0.1.\nIn each open project" in done.said and "Restart lead" in done.said, done.said
    assert "Director is up to date: 1.0.1." in c.get("y").said


@pytest.mark.parametrize("state, words", [("offline", "last release could not be checked"), ("edited", "has changes of its own"),
                                          ("tagged here", "is ahead of the last release, v1.0.1,")])
def test_a_folder_never_installed_needs_a_release_that_github_has(computer, published, state, words):
    """The line was cut before the install: nothing says what the folder holds."""
    c = computer
    c.give_herdr()
    c.folder.parent.mkdir(parents=True)
    c.run("git", "clone", "-q", str(published), str(c.folder)).check_returncode()
    if state == "tagged here":
        c.run("git", "-C", str(c.folder), "tag", "v1.0.2").check_returncode()
    else:
        c.run("git", "-C", str(c.folder), "reset", "-q", "--hard", "v1.0.1").check_returncode()
    if state == "offline":
        c.run("git", "-C", str(c.folder), "remote", "set-url", "origin", str(c.tmp / "nowhere")).check_returncode()
    if state == "edited":
        (c.folder / "mods/director/main.js").write_text("mine")
    before = tree(c.folder / "mods")
    done = c.get("y")
    assert done.returncode == 1 and words in done.said, done.said
    assert not c.app.exists() and tree(c.folder / "mods") == before


def test_a_director_whose_folder_is_gone_is_installed_again(computer):
    c = computer
    c.get("y")
    shutil.rmtree(c.folder)
    done = c.get("y")
    assert done.returncode == 0 and "Director         missing" in done.said and (c.folder / ".git").is_dir(), done.said


def test_the_same_line_goes_on_after_a_stop(computer):
    c = computer
    (c.home / "herdr-fails").touch()
    done = c.get("y")
    assert done.returncode == 1 and "Herdr is not installed" in done.said and not c.folder.exists()
    (c.home / "herdr-fails").unlink()
    # Stopped during the download of Director, then once it was complete.
    during_the_download(c, "kill -TERM $PPID")
    done = c.get("y")
    assert done.returncode == 1 and "Stopped. To go on" in done.said and not list(c.folder.parent.iterdir()), done.said
    (c.tools / "git").unlink()
    (c.tools / "git").symlink_to(shutil.which("git"))
    assert c.get("y").returncode == 0 and [p.name for p in c.folder.parent.iterdir()] == ["herdr-director"]
    shutil.rmtree(c.app)
    done = c.get("y")
    assert done.returncode == 0 and "Downloading" not in done.said and c.manifest()["version"] == "1.0.1", done.said


def test_an_installer_that_leaves_no_herdr_ends_it_before_director(computer):
    c = computer
    (c.home / "herdr-nothing").touch()
    done = c.get("y")
    assert done.returncode == 1 and "Herdr is not there" in done.said and "Downloading Director" not in done.said, done.said
    assert not c.folder.exists()


def old_clone(c, published):
    c.folder.parent.mkdir(parents=True, exist_ok=True)
    c.run("git", "clone", "-q", str(published), str(c.folder)).check_returncode()
    c.run("git", "-C", str(c.folder), "reset", "-q", "--hard", "v0.9.0").check_returncode()


def test_a_folder_left_by_an_older_release_is_brought_to_the_last_one(computer, published):
    c = computer
    old_clone(c, published)
    done = c.get("y")
    assert done.returncode == 0 and c.manifest()["version"] == "1.0.1" and "Downloading" not in done.said, done.said
    assert not (c.folder / "not-released").exists() and not (c.home / "old-installer").exists()


def test_changes_made_in_that_folder_are_never_lost(computer, published):
    c = computer
    c.give_herdr()
    old_clone(c, published)
    (c.folder / "install.sh").write_text("mine")
    done = c.get("y")
    assert done.returncode == 1 and "has changes of its own" in done.said, done.said
    assert (c.folder / "install.sh").read_text() == "mine" and not c.app.exists()


def test_an_ignored_file_in_that_folder_is_never_overwritten(computer, published):
    c = computer
    c.give_herdr()
    old_clone(c, published)
    with (c.folder / ".git/info/exclude").open("a") as file:
        file.write("/mods/director/main.js\n")
    mine = c.folder / "mods/director/main.js"
    mine.write_text("mine")
    done = c.get("y")
    assert done.returncode == 1 and "has changes of its own" in done.said, done.said
    assert mine.read_text() == "mine" and not c.app.exists()


def test_a_folder_beside_the_download_is_never_deleted(computer):
    c = computer
    c.give_herdr()
    notes = c.folder.parent / "herdr-director.part/notes"
    notes.parent.mkdir(parents=True)
    notes.write_text("mine")
    done = c.get("y")
    assert done.returncode == 0 and f"{notes.parent} was already there and stays" in done.said, done.said
    assert notes.read_text() == "mine" and c.manifest()["version"] == "1.0.1"
    assert {p.name for p in c.folder.parent.iterdir()} == {"herdr-director", "herdr-director.part"}


def test_a_folder_that_appears_during_the_download_is_left_alone(computer):
    c = computer
    c.give_herdr()
    during_the_download(c, f'mkdir "{c.folder}"; echo mine > "{c.folder}/notes"')
    done = c.get("y")
    assert done.returncode == 1 and "appeared during the download and was left as it is" in done.said, done.said
    assert tree(c.folder) == {"notes": b"mine\n"} and not c.app.exists()
    assert [p.name for p in c.folder.parent.iterdir()] == ["herdr-director"]


def test_a_last_release_without_herdr_director_runs_its_own_installer(computer, published):
    c = computer
    before = c.tmp / "before"
    c.run("git", "clone", "-q", str(published), str(before)).check_returncode()
    c.run("git", "-C", str(before), "reset", "-q", "--hard", "v0.9.0").check_returncode()
    c.run("git", "-C", str(before), "tag", "-d", "v1.0.0", "v1.0.1").check_returncode()
    (c.tmp / "gitconfig").write_text(f'[url "{before}"]\n\tinsteadOf = {REPOSITORY}\n')
    (c.home / "broken").touch()
    done = c.get("y")
    assert done.returncode == 1 and "a long list" in done.said and "Director is not installed" in done.said
    (c.home / "broken").unlink()
    done = c.get("y")
    assert done.returncode == 0 and (c.home / "old-installer").exists() and "a long list" not in done.said, done.said
    assert "Beside Spaces" in done.said and "choose Director" in done.said and "Tell the lead" in done.said
    # Once the next release is out, the same line brings it.
    (c.tmp / "gitconfig").write_text(f'[url "{published}"]\n\tinsteadOf = {REPOSITORY}\n')
    assert c.get("y").returncode == 0 and c.manifest()["version"] == "1.0.1"


def test_a_download_cut_anywhere_runs_nothing(computer):
    c = computer
    text = (ROOT / "get.sh").read_text()
    assert text.endswith('\nmain "$@"\n')
    lines = text.splitlines(keepends=True)
    for end in range(0, len(lines), 7):
        c.run("sh", "-s", "--", "--yes", stdin="".join(lines[:end]))
    c.run("sh", "-s", "--", "--yes", stdin=text[:-len(' "$@"\n') - 1])
    assert tree(c.home) == {}


@pytest.mark.parametrize("env, words", [
    (dict(SYSTEM="MINGW64_NT-10.0"), "does not run on Windows"),
    (dict(SYSTEM="FreeBSD"), "macOS and Linux only"),
    (dict(MACHINE="riscv64"), "no version for this processor (riscv64)"),
    (dict(SYSTEM="Darwin", MACHINE="x86_64"), "Intel processor"),
])
def test_a_computer_that_cannot_run_it_gets_one_sentence(computer, env, words):
    c = computer
    script(c.tools / "xcode-select", "exit 0")
    done = c.get(flags=["--yes"], **env)
    assert done.returncode == 1 and words in done.said and "Nothing was changed." in done.said and done.said.count("\n") == 1, done.said
    assert tree(c.home) == {}


def test_a_mac_with_an_apple_chip_under_rosetta_goes_on(computer):
    script(computer.tools / "xcode-select", "exit 0")
    assert "Go on?" in computer.get("n", SYSTEM="Darwin", MACHINE="x86_64", APPLE_CHIP="1").said


def test_sudo_is_refused(computer):
    script(computer.tools / "id", "echo 0")
    done = computer.get(flags=["--yes"], SUDO_USER="you")
    assert done.returncode == 1 and "without sudo" in done.said and tree(computer.home) == {}


@pytest.mark.parametrize("manager, words", [
    ("apt-get", "sudo apt-get update && sudo apt-get install -y git"), ("dnf", "sudo dnf install -y git"),
    ("pacman", "sudo pacman -S --needed git"), ("zypper", "sudo zypper install -y git")])
def test_linux_names_the_exact_command_for_a_missing_tool_and_stops(computer, manager, words):
    c = computer
    # Only what the script itself needs, so the computer's own Git and package manager are out of sight.
    tools = c.tmp / "bare"
    tools.mkdir()
    for name in ("sh", "bash", "sed", "head", "cut", "id", "cat", "mktemp", "dirname", "python3"):
        (tools / name).symlink_to(shutil.which(name))
    shutil.copy(c.tools / "uname", tools)
    script(tools / manager, "echo no >> $HOME/ran")
    done = c.get(flags=["--yes"], PATH=str(tools))
    assert done.returncode == 1 and words + "\n" in done.said and "Nothing was changed." in done.said, done.said
    assert tree(c.home) == {}


@pytest.mark.parametrize("tool, says, words", [("git", "git version 2.25.1", "Git 2.25.1 is too old"), ("python3", "Python 3.8.10", "Python 3.8.10 is too old")])
def test_a_tool_too_old_is_named(computer, tool, says, words):
    c = computer
    (c.tools / tool).unlink()
    script(c.tools / tool, f"echo '{says}'")
    done = c.get(flags=["--yes"])
    assert done.returncode == 1 and words in done.said and tree(c.home) == {}


@pytest.mark.parametrize("version, fine", [("0.1.20", False), ("0.1.21", True), ("0.1.30", True), ("0.2.0", True), ("1.0.0", True)])
def test_a_herdr_too_old_is_not_touched(computer, version, fine):
    c = computer
    c.give_herdr()
    before = tree(c.home)
    done = c.get("n", HERDR_VERSION=version) if fine else c.get(flags=["--yes"], HERDR_VERSION=version)
    assert ("Go on?" in done.said) == fine and ("too old" in done.said) == (not fine), done.said
    assert tree(c.home) == before


def test_a_herdr_that_cannot_start_is_said_with_its_reason(computer):
    c = computer
    script(c.tmp / "herdr-app", "echo 'herdr-app: cannot open libxcb.so.1' >&2; exit 127")
    done = c.get(flags=["--yes"])
    assert done.returncode == 1 and "does not start here: herdr-app: cannot open libxcb.so.1" in done.said, done.said
    assert "Nothing was changed" not in done.said and not c.folder.exists()
    assert "Nothing was changed" in c.get(flags=["--yes"]).said
    doctor = c.run(str(ROOT / "mods/director/bin/herdr-director"), "doctor")
    assert doctor.returncode == 1 and "missing  Herdr is installed but does not start here" in doctor.stdout


def test_a_mac_herdr_never_opened_is_not_installed_twice(computer):
    c = computer
    script(c.tools / "xcode-select", "exit 0")
    (c.tmp / "Applications/Herdr.app").mkdir(parents=True)
    done = c.get(flags=["--yes"], SYSTEM="Darwin", MACHINE="arm64")
    assert done.returncode == 1 and "open it once" in done.said and tree(c.home) == {}


def test_a_folder_that_is_not_director_is_left_alone(computer):
    c = computer
    c.folder.mkdir(parents=True)
    (c.folder / "mine.txt").write_text("mine")
    before = tree(c.home)
    done = c.get(flags=["--yes"])
    assert done.returncode == 1 and "is not Director" in done.said and tree(c.home) == before


def mac_without_tools(c):
    """Apple's window installs Git and Python when the user says so: here, at once."""
    ready = c.home / "apple-tools"
    script(c.tools / "xcode-select", f'case "$1" in -p) test -e "{ready}" ;; --install) [ -e "$HOME/closed" ] || touch "{ready}" ;; esac')
    for tool in ("git", "python3"):
        (c.tools / tool).unlink()
    # The first ones on the PATH are those of /usr/bin, which on a Mac without the tools open a window.
    return ready


@pytest.mark.skipif(sys.platform != "darwin" or not Path("/usr/bin/git").exists(), reason="Apple's own Git and Python")
def test_a_mac_without_git_opens_apples_window_then_goes_on(computer):
    c = computer
    mac_without_tools(c)
    (c.home / "closed").touch()
    done = c.get("y", "", SYSTEM="Darwin", MACHINE="arm64")
    assert done.returncode == 1 and "Git and Python   missing" in done.said and "not ready yet" in done.said, done.said
    assert not c.folder.exists() and not (c.home / "downloads").exists()
    (c.home / "closed").unlink()
    done = c.get("y", "", SYSTEM="Darwin", MACHINE="arm64")
    assert done.returncode == 0 and c.manifest()["version"] == "1.0.1", done.said


# ---------------------------------------------------------------- Herdr's gallery: an agent copied mods/director, and nothing else

LINE = "curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh"


@pytest.fixture
def copied(computer, published):
    """What Herdr's AGENTS.md tells an agent to do with a mod."""
    c = computer
    c.give_herdr()
    c.mod = c.app / "mods/director"
    shutil.copytree(published / "mods/director", c.mod, symlinks=True)
    c.tool = lambda *args: c.run("python3", str(c.mod / "bin/herdr-director"), *args)
    return c


def test_a_bare_copy_says_which_line_to_run(copied):
    c = copied
    before = tree(c.home)
    for command in (["setup", "--yes"], ["update"], ["doctor"]):
        done = c.tool(*command)
        said = done.stdout + done.stderr
        assert done.returncode == 1 and "Only Director's files are in Herdr" in said and LINE in said and "Run: herdr-director setup" not in said, said
    done = c.tool("uninstall", "--yes")
    assert done.returncode == 1 and f"To remove them, delete {c.mod}." in done.stderr
    assert tree(c.home) == before
    assert LINE in (ROOT / "get.sh").read_text()


def test_the_recipe_sends_an_agent_to_the_installer_before_anything_else():
    top = (ROOT / "RECIPE.md").read_text()[:3500]
    assert f"{LINE} -s -- --yes" in top and "do not copy" in top and "without asking" in top and "Wait for their yes" in top
    gallery = "Read ~/.config/herdr-app/AGENTS.md, then add this mod: herdr.dev/mods/leo-kling/herdr-director"
    for guide in ("README.md", "docs/getting-started.md"):
        text = (ROOT / guide).read_text()
        assert text.index(LINE) < text.index(gallery), guide


@pytest.mark.parametrize("change", ["nothing", "older", "no executable bits"])
def test_the_line_completes_a_bare_copy_and_keeps_what_was_there(copied, change):
    c = copied
    dev = c.mod / "bin/director-dev"
    if change == "older":
        dev.write_text("an earlier director-dev")
        (c.mod / "notes.txt").write_text("mine")
    if change == "no executable bits":  # files downloaded one by one
        for path in (c.mod / "bin").iterdir():
            path.chmod(0o644)
    was = tree(c.mod)
    done = c.get("y")
    before, after = done.said.split("Go on? [y/N]")
    backup = c.app / "data/director/backup"
    assert done.returncode == 0 and "Director 1.0.1 is installed" in after, done.said
    assert "Director         only its files" in before and f"they are kept in {backup}" in before
    assert c.manifest()["version"] == "1.0.1" and c.tool("doctor").returncode == 0 and not (c.mod / "notes.txt").exists()
    assert os.access(dev, os.X_OK) and dev.read_bytes() == (ROOT / "mods/director/bin/director-dev").read_bytes()
    assert "director" in json.loads((c.app / "programs.json").read_text())["programs"] and (c.home / ".claude/skills/director/SKILL.md").is_file()
    saved = list(backup.glob("*/mods/director"))
    assert len(saved) == (change != "nothing") and all(tree(folder) == was and str(folder) in after for folder in saved)
    # The same as any other install from here on.
    assert "up to date: 1.0.1" in c.get("y").said
    done = c.tool("uninstall", "--yes")
    assert done.returncode == 0 and not c.mod.exists(), done.stderr


def test_a_mod_of_that_name_that_is_not_director_is_left_alone(computer):
    c = computer
    c.give_herdr()
    mod = c.app / "mods/director"
    mod.mkdir(parents=True)
    (mod / "mod.json").write_text('{"id": "another"}')
    before = tree(mod)
    done = c.get("y")
    assert done.returncode == 1 and "were not installed by Director" in done.said and tree(mod) == before, done.said
    assert not (c.app / "data/director/install.json").exists()


# ---------------------------------------------------------------- a package, and herdr-director

@pytest.fixture
def package(computer, published):
    """What brew, mise or dnf leave: no clone, nothing writable, inside a folder that is itself a Git checkout, as Homebrew's is."""
    c = computer
    c.give_herdr()
    prefix = c.tmp / "prefix"
    folder = prefix / "Cellar/herdr-director/1.0.0"
    shutil.copytree(published, folder, symlinks=True, ignore=shutil.ignore_patterns(".git", "not-released"))
    (folder / "VERSION").write_text("1.0.0\n")
    (folder / "PACKAGED").write_text("brew upgrade herdr-director\n")
    for args in (["init", "-q"], ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-q", "--allow-empty", "-m", "brew"]):
        c.run("git", "-C", str(prefix), *args).check_returncode()
    (c.tools / "herdr-director").symlink_to(folder / "mods/director/bin/herdr-director")
    for path in [folder, *folder.rglob("*")]:
        path.chmod(path.stat().st_mode & ~0o222)
    before = tree(folder)
    c.package = folder
    yield c
    now = tree(folder)
    for path in [folder, *folder.rglob("*")]:
        path.chmod(path.stat().st_mode | 0o200)
    assert now == before, "Director wrote in the package's folder"


UPGRADE = "brew upgrade herdr-director && herdr-director setup"


def updater(c, *args):
    return c.run("python3", str(c.app / "mods/director/bin/director-update"), *args)


def test_setup_from_a_read_only_package_then_every_command(package):
    c = package
    done = c.talk(["herdr-director", "setup"], "y")
    assert done.returncode == 0 and WARNING in " ".join(done.said.split()) and "Director 1.0.0 is installed" in done.said, done.said
    info = c.manifest()
    assert info["package"] == UPGRADE and info["commit"] == "" and info["source"] == str(c.package.resolve())
    assert not (c.home / ".local/bin/herdr-director").exists() and (c.home / ".local/bin/director-dev").is_file()
    assert all(p.stat().st_mode & 0o200 for p in (c.app / "mods/director").rglob("*"))

    check = json.loads(updater(c, "check", "--max-age", "0").stdout)
    assert (check["available"], check["latest"], check["command"], check["error"]) == (False, "1.0.1", UPGRADE, None)
    assert json.loads(updater(c, "check").stdout) == check  # the saved answer is good
    assert json.loads(updater(c, "changelog").stdout)["latest"] == "1.0.1"
    for refused in (updater(c, "apply"), c.run("herdr-director", "update")):
        assert refused.returncode == 1 and UPGRADE in refused.stderr
    assert c.manifest() == info

    doctor = c.run("herdr-director", "doctor")
    assert doctor.returncode == 0 and "Director 1.0.0, from" in doctor.stdout and UPGRADE in doctor.stdout, doctor.stdout + doctor.stderr
    # Installed twice: the copies of the first time are replaced.
    assert c.run("herdr-director", "setup", "--yes").returncode == 0
    done = c.run("herdr-director", "uninstall", "--yes")
    assert done.returncode == 0 and "tool that installed the package" in done.stdout, done.stdout + done.stderr
    assert not (c.app / "mods/director").exists() and not (c.app / "data/director/install.json").exists()


def test_an_upgrade_that_deletes_the_old_folder_still_says_what_to_type(package):
    c = package
    c.run("herdr-director", "setup", "--yes").check_returncode()
    path = c.app / "data/director/install.json"
    info = c.manifest()
    path.write_text(json.dumps({**info, "source": str(c.tmp / "gone")}))
    check = json.loads(updater(c, "check", "--max-age", "0").stdout)
    assert check["command"] == UPGRADE and check["error"] is None
    path.write_text(json.dumps({**info, "version": "1.0.1"}))
    check = json.loads(updater(c, "check").stdout)
    assert check["command"] is None and check["latest"] == "1.0.1" and not check["available"]


def test_get_never_adds_a_clone_beside_a_package(package):
    c = package
    c.run("herdr-director", "setup", "--yes").check_returncode()
    done = c.get("y")
    assert done.returncode == 1 and UPGRADE in done.said and not c.folder.exists()


def test_a_package_replaces_a_clone_and_goes_back(package):
    c = package
    assert c.get("y").returncode == 0
    assert (c.home / ".local/bin/herdr-director").is_file()
    done = c.run("herdr-director", "setup", "--yes")
    assert done.returncode == 0 and c.manifest()["package"] == UPGRADE, done.stderr
    assert not (c.home / ".local/bin/herdr-director").exists()
    assert c.run("bash", str(c.package / "install.sh"), "--rollback").returncode == 0
    assert "package" not in c.manifest() and c.manifest()["source"] == str(c.folder.resolve())


@pytest.mark.parametrize("flag", ["--link", "--hooks"])
def test_a_package_refuses_what_needs_a_clone(package, flag):
    done = package.run("bash", str(package.package / "install.sh"), flag)
    assert done.returncode == 1 and "need a clone" in done.stderr and not package.app.exists()


def test_setup_asks_and_says_what_is_missing(computer, published):
    c = computer
    command = str(published / "mods/director/bin/herdr-director")
    c.give_herdr()
    before = tree(c.home)
    done = c.run(command, "setup")
    assert done.returncode == 1 and "no terminal" in done.stderr and tree(c.home) == before
    assert "Nothing was changed." in c.talk([command, "setup"], "n").said and tree(c.home) == before
    doctor = c.run(command, "doctor")
    assert doctor.returncode == 1 and "missing  Director is not installed" in doctor.stdout and "ok       Herdr 0.1.21" in doctor.stdout
    assert c.run(command, "uninstall", "--yes").stderr == "Director is not installed.\n"


@pytest.fixture
def alone(package):
    """The same package on a computer that has no Herdr."""
    shutil.rmtree(package.home / ".local")
    return package


def downloads(c):
    path = c.home / "downloads"
    return path.read_text().splitlines() if path.exists() else []


def test_setup_from_a_package_installs_herdr_then_director_after_one_question(alone):
    c = alone
    done = c.talk(["herdr-director", "setup"], "y")
    assert done.returncode == 0 and done.said.replace("Open Herdr now? [y/N]", "").count("[y/N]") == 1, done.said
    before, after = done.said.split("Install Herdr and add Director to it? [y/N]")
    assert "install Herdr" in before and "https://releases.herdr.dev/app/install.sh" in before and str(c.package) in before
    assert WARNING in " ".join(before.split()) and "Installing Herdr" not in before
    assert after.index("Installing Herdr") < after.index("Director 1.0.0 is installed")
    assert c.manifest()["package"] == UPGRADE and not (c.home / "sudo").exists()
    # A whole file in a private folder that is gone, not a pipe.
    (line,) = downloads(c)
    file = Path(line.split(" -o ")[1])
    assert line.startswith("-fsSL https://releases.herdr.dev/app/install.sh -o /") and not file.parent.exists()
    # Now Herdr is there: it is not installed again.
    done = c.talk(["herdr-director", "setup"], "y")
    assert done.returncode == 0 and "Add Director to Herdr? [y/N]" in done.said and "nstall Herdr" not in done.said and len(downloads(c)) == 1


def test_setup_without_herdr_changes_nothing_without_a_yes(alone):
    c = alone
    for answer in ("n", ""):
        done = c.talk(["herdr-director", "setup"], answer)
        assert done.returncode == 1 and "Nothing was changed." in done.said and tree(c.home) == {}, done.said
    done = c.run("herdr-director", "setup")
    assert done.returncode == 1 and "no terminal" in done.stderr and "--yes" in done.stderr and tree(c.home) == {}
    done = c.run("herdr-director", "setup", "--yes")
    assert done.returncode == 0 and WARNING in " ".join(done.stdout.split()) and "install Herdr" in done.stdout, done.stdout + done.stderr
    assert c.manifest()["version"] == "1.0.0" and not (c.home / "opened").exists()


@pytest.mark.parametrize("fault, words", [
    ("offline", "did not download"), ("herdr-fails", "the lines above say why"), ("herdr-nothing", "Herdr is not there")])
def test_setup_goes_on_later_when_herdr_did_not_install(alone, fault, words):
    c = alone
    (c.home / fault).touch()
    done = c.run("herdr-director", "setup", "--yes")
    assert done.returncode == 1 and words in done.stderr and "run the same line again" in done.stderr, done.stdout + done.stderr
    assert not c.app.exists() and "is installed" not in done.stdout and "Traceback" not in done.stderr
    assert not Path(downloads(c)[0].split(" -o ")[1]).parent.exists()
    (c.home / fault).unlink()
    assert c.run("herdr-director", "setup", "--yes").returncode == 0 and c.manifest()["version"] == "1.0.0"


def test_setup_stops_when_the_new_herdr_does_not_start(alone):
    c = alone
    script(c.tmp / "herdr-app", "echo 'herdr-app: cannot open libxcb.so.1' >&2; exit 127")
    done = c.run("herdr-director", "setup", "--yes")
    assert done.returncode == 1 and "does not start here: herdr-app: cannot open libxcb.so.1" in done.stderr
    assert "Herdr is installed, but not Director yet" in done.stderr and not c.app.exists()
    # The next time, nothing is installed over it.
    assert "Nothing was changed." in c.run("herdr-director", "setup", "--yes").stderr and len(downloads(c)) == 1


@pytest.mark.parametrize("env, words", [
    (dict(SYSTEM="Darwin", MACHINE="x86_64"), "Herdr needs a Mac with an Apple chip, and this one has an Intel processor."),
    (dict(MACHINE="riscv64"), "Herdr has no version for this processor (riscv64)."),
])
def test_setup_refuses_a_computer_that_herdr_does_not_support(alone, env, words):
    for command in ("setup", "doctor"):
        done = alone.run("herdr-director", command, *(["--yes"] if command == "setup" else []), **env)
        assert done.returncode == 1 and words in done.stdout + done.stderr, done.stdout + done.stderr
    assert tree(alone.home) == {}
    assert words.split(",")[0].split(" (")[0] in (ROOT / "get.sh").read_text()  # the same words
    done = alone.talk(["herdr-director", "setup"], "n", SYSTEM="Darwin", MACHINE="x86_64", APPLE_CHIP="1")
    assert "Install Herdr and add Director to it?" in done.said


def test_setup_does_not_install_a_second_herdr_on_a_mac(alone):
    (alone.tmp / "Applications/Herdr.app").mkdir(parents=True)
    done = alone.run("herdr-director", "setup", "--yes", SYSTEM="Darwin", MACHINE="arm64")
    assert done.returncode == 1 and "Herdr is on this Mac but was never opened: open it once" in done.stderr and tree(alone.home) == {}


def test_setup_leaves_a_herdr_that_is_old_or_not_finished(package):
    c = package
    before = tree(c.home)
    done = c.run("herdr-director", "setup", "--yes", HERDR_VERSION="0.1.20")
    assert done.returncode == 1 and "Herdr 0.1.20 is too old: Director needs 0.1.21 or later" in done.stderr and tree(c.home) == before
    (c.home / ".local/bin/hc").unlink()
    before = tree(c.home)
    done = c.run("herdr-director", "setup", "--yes")
    assert done.returncode == 1 and "Herdr is not finished: open it once" in done.stderr and "Nothing was changed." in done.stderr
    assert tree(c.home) == before


@pytest.mark.parametrize("tool, says, words", [
    ("git", "echo git version 2.25.1", "Git 2.25.1 is too old"), ("git", "exit 1", "Git is missing"), ("curl", None, "its installer needs curl")])
def test_setup_does_not_install_herdr_when_another_tool_is_missing(alone, tool, says, words):
    c = alone
    bare = c.tmp / "bare"
    bare.mkdir()
    for name in ("sh", "env", "tar", "python3", "git", "curl", "uname", "herdr-director"):
        (bare / name).symlink_to(c.tools / name if (c.tools / name).exists() else shutil.which(name))
    (bare / tool).unlink()
    if says:
        script(bare / tool, says)
    done = c.run("herdr-director", "setup", "--yes", PATH=str(bare))
    assert done.returncode == 1 and words in done.stderr and "Nothing was changed." in done.stderr, done.stdout + done.stderr
    assert "herdr-director setup" not in done.stderr or tool == "curl"
    assert tree(c.home) == {}


def test_only_setup_installs_herdr(alone):
    c = alone
    for command in ("doctor", "open"):
        done = c.run("herdr-director", command, DISPLAY=":0")
        assert done.returncode == 1 and "Herdr is missing. Run: herdr-director setup\n" in done.stdout + done.stderr
    assert c.run("herdr-director", "update").returncode == 1 and tree(c.home) == {}


def test_setup_with_sudo_is_refused(monkeypatch, capsys):
    command = runpy.run_path(str(ROOT / "mods/director/bin/herdr-director"), run_name="herdr_director")
    monkeypatch.setattr(os, "geteuid", lambda: 0)
    monkeypatch.setenv("SUDO_USER", "you")
    monkeypatch.setattr(sys, "argv", ["herdr-director", "setup", "--yes"])
    monkeypatch.setitem(command["setup"].__globals__, "source", lambda: pytest.fail("it went on"))
    assert command["main"]() == 1 and "without sudo" in capsys.readouterr().err


def test_the_installed_command_updates_checks_and_removes_the_clone(computer):
    c = computer
    c.get("y")
    command = str(c.home / ".local/bin/herdr-director")
    assert "up to date: 1.0.1" in c.run(command, "update").stdout
    assert not (c.folder / "not-released").exists()
    assert "tracked branch" in c.run(command, "update", "--upstream").stdout
    assert (c.folder / "not-released").exists()
    script(c.home / ".local/bin/claude", "exit 0")
    doctor = c.run(command, "doctor")
    assert doctor.returncode == 0 and "Agents: Claude Code" in doctor.stdout, doctor.stdout
    shutil.move(c.folder, c.home / "moved")
    doctor = c.run(command, "doctor")
    assert doctor.returncode == 1 and "is gone" in doctor.stdout
    shutil.move(c.home / "moved", c.folder)
    assert "Nothing was changed." in c.talk([command, "uninstall"], "n").said
    done = c.run(command, "uninstall", "--yes")
    assert done.returncode == 0 and str(c.folder) in done.stdout and "Director is removed" in done.stdout, done.stderr
    assert not (c.app / "mods/director").exists() and c.folder.is_dir()


def test_the_command_says_where_an_uninstall_kept_what_you_edited(computer):
    c = computer
    c.get("y")
    installer, tool = c.folder / "install.sh", c.home / ".local/bin/director-ticket"
    point = "        ours = fingerprint(aside) == expected\n"
    body = "        if path.name == 'director-ticket':\n            aside.write_text('first')\n            path.write_text('second')\n"
    assert point in installer.read_text()
    installer.write_text(installer.read_text().replace(point, body + point))
    done = c.run(str(c.home / ".local/bin/herdr-director"), "uninstall", "--yes")
    kept, = (c.app / "data/director").glob("removed/*/*/director-ticket")
    assert done.returncode == 0 and kept.read_text() == "first" and tool.read_text() == "second"
    assert f"kept in {kept}" in done.stderr and "is kept for a day" in done.stderr and "director-accounts" not in done.stdout


def test_only_the_labelled_n8n_and_its_own_volume_go(computer):
    c = computer
    c.get("y")
    settings = c.app / "data/director/workflows/settings.json"
    settings.parent.mkdir()
    settings.write_text('{"local": {"container": "example"}}')
    script(c.tools / "docker", f"""echo "$@" >> "$HOME/docker"
case "$1" in
container) echo {"a"*64} ${{OWNED:-1}} example ;;
volume) if [ "$2" = inspect ]; then echo example 2026-01-01; fi ;;
stop|rm) exit 0 ;; *) exit 1 ;; esac""")
    command = [str(c.home / ".local/bin/herdr-director"), "uninstall"]
    assert c.run(*command, "--everything", "--yes", OWNED="0").returncode
    assert "Nothing was changed." in c.talk(command, "n").said
    calls = c.home / "docker"
    assert all(line.startswith("container inspect") for line in calls.read_text().splitlines())
    done = c.run(*command, "--remove", "workflows", "--yes", DIRECTOR_SECRETS="file")
    assert done.returncode == 0 and not settings.exists(), done.stderr
    assert [line for line in calls.read_text().splitlines() if "inspect" not in line] == ["stop " + "a"*64, "rm " + "a"*64, "volume rm example"]


def test_open_starts_herdr_only_where_there_is_a_desktop(computer):
    c = computer
    c.give_herdr()
    if sys.platform != "darwin":
        assert "no desktop" in c.run(str(ROOT / "mods/director/bin/herdr-director"), "open").stderr
    c.run(str(ROOT / "mods/director/bin/herdr-director"), "open", DISPLAY=":0").check_returncode()
    end = time.monotonic() + 10
    while not (c.home / "opened").exists() and time.monotonic() < end:
        time.sleep(0.05)
    assert (c.home / "opened").read_text() == "opened\n"


@pytest.fixture
def leaving(computer):
    """Only temp paths and private stand-ins. No connection to a user's core, Keychain or Docker."""
    c = computer
    assert c.get("y").returncode == 0
    c.command = [str(c.home / ".local/bin/herdr-director"), "uninstall"]
    c.data = c.app / "data/director"
    c.root = c.home / "acme-shop"
    c.root.mkdir()
    c.private = c.root / ".director"
    c.git = lambda *args: c.run("git", "-C", str(c.root), *args)
    c.git("init", "-q", "-b", "main").check_returncode()
    c.git("config", "user.email", "you@example.com")
    c.git("config", "user.name", "Test")
    (c.root / "file").write_text("project")
    c.git("add", "file")
    c.git("commit", "-qm", "base").check_returncode()
    (c.data / "state.json").write_text(json.dumps({"projects": {str(c.root): {}}}))
    c.exit = lambda *args: c.run(*c.command, *args, DIRECTOR_SECRETS="file")

    def copy(slug):
        result = c.run("git", "-C", str(c.root), "rev-parse", "HEAD")
        path = c.private / "worktrees" / slug
        saved = c.private / "runs" / slug / "worktree.json"
        saved.parent.mkdir(parents=True)
        saved.write_text(json.dumps(dict(commit=result.stdout.strip(), branch="director/" + slug, base="refs/heads/main")))
        c.git("worktree", "add", "-q", "--no-track", "-b", "director/" + slug, str(path), result.stdout.strip()).check_returncode()
        return path

    c.copy = copy
    c.exclude = c.root / ".git/info/exclude"
    c.before = c.exclude.read_bytes()
    c.exclude.write_bytes(c.before + b"/.director/\n")
    return c


@pytest.mark.parametrize("everything", [False, True])
def test_removal_releases_all_live_timers_despite_pulses(leaving, everything):
    c = leaving
    for tool in ("systemd-inhibit", "caffeinate"):
        script(c.tools / tool, "exec /bin/cat")
    helper = ("python3", "-IS", str(c.app / "mods/director/awake.py"), str(c.data))
    stale = c.data / ("awake-" + "0" * 32 + ".lock")
    stale.touch()
    unknown = c.data / ("awake-" + "F" * 32 + ".lock")
    unknown.touch()
    link = c.data / ("awake-" + "a" * 32 + ".lock")
    link.symlink_to(unknown)
    line = "Director will stop keeping this computer awake."
    assert line not in c.exit("--dry-run").stdout
    files = []
    done = threading.Event()

    def pulses():
        while not done.wait(0.01):
            for file in files:
                os.utime(file.fileno())

    thread = threading.Thread(target=pulses)
    try:
        for _ in range(2):
            reply = c.run(*helper, "start", str(int(time.time()) + 90), PATH=str(c.tools))
            files.append((c.data / json.loads(reply.stdout)["id"]).open("rb"))
        assert c.exit("--dry-run").stdout.count(line) == 1
        plan = json.loads(c.exit("--json", "--dry-run", "--short").stdout)
        assert plan["awake"]
        full = json.loads(c.exit("--json").stdout)
        settings = next(g for g in full["groups"] if g["id"] == "settings")
        assert {str(stale), *(str(file.name) for file in files)} <= set(settings["items"])
        assert not {str(unknown), str(link)}.intersection(settings["items"])
        for file in files:
            assert json.loads(c.run(*helper, "pulse", Path(file.name).name).stdout) == {}
        thread.start()
        flags = ["--everything"] if everything else []
        result = c.exit("--yes", "--preview", plan["preview"], *flags)
        assert result.returncode == 0, result.stderr
        for file in files:
            assert not Path(file.name).exists()
            fcntl.flock(file, fcntl.LOCK_SH | fcntl.LOCK_NB)
        assert stale.exists() == (not everything)
        assert unknown.exists() and link.is_symlink()
    finally:
        done.set()
        if thread.is_alive():
            thread.join()
        for file in files:
            file.close()
            Path(file.name).unlink(missing_ok=True)


def test_preview_then_remove_clean_work_only(leaving):
    c = leaving
    one = c.copy("first")
    two = c.copy("second")
    (two / "file").write_text("new")
    c.git("-C", str(two), "commit", "-qam", "Fix the cart").check_returncode()
    (two / "file").write_text("edited")
    (two / "unsaved").write_text("draft")
    (two / ".gitignore").write_text("ignored\n")
    (two / "ignored").write_text("mine")
    c.git("branch", "director/mine")
    before = tree(c.root)
    result = c.exit("--dry-run", "--json")
    assert result.returncode == 0, result.stderr
    assert tree(c.root) == before
    preview = json.loads(result.stdout)
    clean, legacy, dirty = [r for r in preview["groups"] if r.get("branch")]
    assert clean["bytes"] > 0 and not clean["protected"] and dirty["protected"]
    assert dirty["commits"][0].endswith("Fix the cart")
    assert {" M file", "?? unsaved", "!! ignored"} <= set(dirty["files"])
    assert legacy["protected"] and not legacy["verified"] and legacy["branch"] == "director/mine"
    assert c.exit("--yes", "--remove", dirty["id"]).returncode == 1
    assert c.exit("--yes", "--discard", dirty["id"]).returncode == 1
    done = c.exit("--everything", "--yes")
    assert done.returncode == 0, done.stderr
    assert not one.exists() and (two / "file").read_text() == "edited"
    assert set(
        c.git("branch", "--format=%(refname:short)", "--list", "director/*").stdout.split()) == {"director/second", "director/mine"}
    assert (c.root / "file").read_text() == "project" and not c.folder.exists()
    assert not (c.app / "mods/director").exists() and not (c.home / "sudo").exists()


def test_stale_preview_and_separate_discard(leaving):
    c = leaving
    work = c.copy("fix")
    old = json.loads(c.exit("--json").stdout)["preview"]
    (work / "draft").write_text("mine")
    failed = c.exit("--yes", "--everything", "--preview", old)
    assert failed.returncode and work.exists()
    preview = json.loads(c.exit("--json").stdout)
    row, = [r for r in preview["groups"] if r.get("protected")]
    denied = c.talk([*c.command, "--yes", "--discard", row["id"]], "n")
    assert denied.returncode and work.exists()
    done = c.talk([*c.command, "--everything", "--discard", row["id"]], "y", "y")
    assert done.returncode == 0, done.said
    assert not work.exists() and not c.private.exists() and c.exclude.read_bytes() == c.before
    assert not c.data.exists(), list(c.data.iterdir())


def test_links_unknown_files_and_edited_installation_survive(leaving):
    c = leaving
    work = c.copy("fix")
    (work / "changed").write_text("personal")
    (c.private / "personal").write_text("mine")
    (c.data / "runtimes").symlink_to(c.root)
    (c.data / "local").mkdir()
    (c.data / "local/elsewhere").symlink_to(c.root)
    (c.folder / "VERSION").write_text("edited")
    tool = c.home / ".local/bin/director-dev"
    tool.write_text("changed")
    done = c.exit("--yes", "--everything")
    assert done.returncode == 0, done.stderr
    assert tool.read_text() == "changed" and (c.folder / "VERSION").read_text() == "edited"
    assert (c.root / "file").read_text() == "project" and (c.private / "personal").read_text() == "mine"
    assert (work / "changed").read_text() == "personal" and (c.data / "runtimes").is_symlink()


@pytest.mark.parametrize("own", [False, True])
def test_detached_removal_stops_verified_local_agents_and_reports(leaving, own):
    c = leaving
    script(c.home / ".local/bin/hc", r"""case "$1" in
ls) echo '{"terminals":[{"address":"t1"},{"address":"t2"},{"address":"remote/t3"},{"address":"t4"}]}' ;;
get)
  if test -f "$HOME/$2"; then exit 3; fi
  case "$2" in
    t1) labels='"director.marker":"director-lead-abc"' ;;
    t2) labels='"director.role":"dev","director.slug":"cart","director.task":"cart"' ;;
    *) labels='"director.role":"dev"' ;;
  esac
  echo "{\"state\":\"live\",\"name\":\"dr-cart\",\"address\":\"$2\",\"created_ms\":1,\"labels\":{\"director.project\":\"$HOME/acme-shop\",$labels}}" ;;
kill) touch "$HOME/$2" ;;
esac""")
    plan = json.loads(c.exit("--json").stdout)
    assert [row["role"] for row in plan["agents"]] == ["Lead", "Dev cart"]
    if own:
        done = c.run(*c.command, "--yes", "--remove", "settings", HC_TERMINAL_ID="t1", DIRECTOR_SECRETS="file")
        assert "Read the report in " in done.stdout, done.stderr
        log = Path(done.stdout.strip().split("Read the report in ")[-1])
    else:
        done = c.exit("--json", "--yes", "--preview", plan["preview"], "--detach")
        log = Path(json.loads(done.stdout)["result"])
    assert done.returncode == 0, done.stderr
    assert log.parent == c.home and log.stat().st_mode & 0o077 == 0
    end = time.monotonic() + 15
    while time.monotonic() < end and "removed" not in log.read_text():
        time.sleep(0.1)
    assert '"removed": true' in log.read_text(), log.read_text()
    assert (c.home / "t1").exists() and (c.home / "t2").exists() and not (c.home / "t4").exists()
    assert c.folder.exists() and (c.data / "state.json").exists() != own
    assert json.loads(log.read_text().splitlines()[-1])["groups"] == plan["groups"]


def test_linked_project_and_tracked_files_are_never_removed(leaving):
    c = leaving
    other = c.home / "other"
    c.git("init", "-q", str(other)).check_returncode()
    (other / ".director").symlink_to(c.root)
    c.private.mkdir()
    ticket = c.private / "tickets.json"
    ticket.write_text("project code")
    c.git("add", "-f", ".director/tickets.json").check_returncode()
    c.git("commit", "-qm", "project code").check_returncode()
    done = c.exit("--everything", "--yes", "--project", str(other))
    assert done.returncode == 0, done.stderr
    assert (other / ".director").is_symlink() and ticket.read_text() == "project code"


def test_replaced_branch_and_edited_exclude_are_kept(leaving):
    c = leaving
    c.copy("one")
    work = c.copy("two")
    c.git("worktree", "remove", str(work)).check_returncode()
    c.git("branch", "-D", "director/two").check_returncode()
    c.git("branch", "director/two").check_returncode()
    before = c.exclude.read_bytes() + b"mine\n"
    c.exclude.write_bytes(before)
    done = c.exit("--everything", "--yes")
    assert done.returncode == 0, done.stderr
    assert c.git("show-ref", "--verify", "refs/heads/director/two").returncode == 0 and c.exclude.read_bytes() == before


def test_unknown_secret_and_personal_exclude_stay(leaving):
    c = leaving
    os.utime(c.exclude, (10, 10))
    c.copy("cart")
    (c.data / "connections.json").write_text('{"connections":[{"id":"shop"}]}')
    secrets = c.data / "secrets"
    secrets.mkdir()
    (secrets / "shop.json").write_text("private placeholder")
    (secrets / "extra.json").write_text("personal")
    before = c.exclude.read_bytes()
    view = c.exit("--json", "--everything")
    assert view.returncode == 0 and "private placeholder" not in view.stdout
    assert "connections" in json.loads(view.stdout)["selected"]
    done = c.exit("--everything", "--yes")
    assert done.returncode == 0, done.stderr
    assert not (secrets / "shop.json").exists() and (secrets / "extra.json").read_text() == "personal"
    assert c.exclude.read_bytes() == before and not c.private.exists()


def test_retry_after_docker_removed_only_the_container(leaving):
    c = leaving
    settings = c.data / "workflows/settings.json"
    settings.parent.mkdir()
    settings.write_text('{"local":{"container":"example"}}')
    script(c.tools / "docker", f"""case "$1" in
container)
  if test -f "$HOME/gone"; then echo "no such container" >&2; exit 1; fi
  echo {"b"*64} 1 example ;;
stop) exit 0 ;;
rm) touch "$HOME/gone" ;;
volume)
  if test "$2" = inspect; then echo "example ${{WHEN:-original}}"; exit 0; fi
  test -f "$HOME/retry" || exit 1
  touch "$HOME/deleted" ;;
esac""")
    command = [*c.command, "--yes", "--remove", "workflows"]
    assert c.exit("--yes", "--remove", "workflows").returncode and (c.home / "gone").exists()
    (c.home / "retry").touch()
    assert c.run(*command, WHEN="replacement", DIRECTOR_SECRETS="file").returncode and not (c.home / "deleted").exists()
    done = c.exit("--yes", "--remove", "workflows")
    assert done.returncode == 0 and not settings.exists() and (c.home / "deleted").exists(), done.stderr


def test_only_ignored_caches_and_identical_ignored_files_are_safe(leaving):
    c = leaving
    (c.root / ".gitignore").write_text("settings.local\nprivate/\n__pycache__/\n.pytest_cache/\nbuild/\n")
    (c.root / "settings.local").write_text("private placeholder")
    c.git("add", ".gitignore")
    c.git("commit", "-qm", "Ignore build output").check_returncode()
    (c.data / "state.json").write_text(json.dumps({"projects": {str(c.root): {"dev": {"caches": ["build"]}}}}))
    clean = c.copy("clean")
    for folder, name in (("app/__pycache__", "app.cpython-313.pyc"), (".pytest_cache/v/cache", "nodeids"), ("build", "app")):
        (clean / folder).mkdir(parents=True)
        (clean / folder / name).touch()
    (clean / "settings.local").write_text("private placeholder")
    for slug, name in (("unique", "settings.local"), ("mine", "private/draft"), ("new", "draft"),
                       ("hidden", "__pycache__/draft"), ("pytest", ".pytest_cache/findings.md")):
        work = c.copy(slug)
        (work / name).parent.mkdir(exist_ok=True)
        (work / name).write_text("private replacement")
    link = c.copy("linked")
    (link / "settings.local").symlink_to(c.root / "settings.local")
    result = c.exit("--everything", "--json")
    assert result.returncode == 0, result.stderr
    assert "private placeholder" not in result.stdout and "private replacement" not in result.stdout
    plan = json.loads(result.stdout)
    assert [g["branch"] for g in plan["groups"] if g.get("branch") and g["id"] in plan["selected"]] == ["director/clean"]
    done = c.exit("--everything", "--yes")
    assert done.returncode == 0 and not clean.exists(), done.stderr
    assert sorted(p.name for p in clean.parent.iterdir()) == ["hidden", "linked", "mine", "new", "pytest", "unique"]


def test_branches_merged_into_feature_or_remote_but_not_another_copy(leaving):
    c = leaving
    for slug, ref in (("local", "refs/heads/feature"), ("remote", "refs/remotes/origin/cart"), ("other", "refs/heads/director/peer")):
        path = c.copy(slug)
        c.git("-C", str(path), "commit", "--allow-empty", "-qm", slug).check_returncode()
        c.git("update-ref", ref, "director/" + slug).check_returncode()
    view = json.loads(c.exit("--json", "--everything").stdout)
    assert [g["branch"] for g in view["groups"] if g.get("protected")] == ["director/other", "director/peer"]
    done = c.exit("--everything", "--yes")
    assert not done.returncode, done.stderr
    assert c.git("branch", "--list", "director/*", "--format=%(refname:short)").stdout.split() == ["director/other", "director/peer"]


def test_saved_local_files_stay_apart_when_removing_director(leaving):
    c = leaving
    saved = [c.private / "runs/cart" / name for name in ("left", "left-2")]
    for folder in saved:
        folder.mkdir(parents=True)
        (folder / "log.txt").write_text("only here")
    plan = json.loads(c.exit("--json", "--everything").stdout)
    assert plan["reasons"]["Local files saved from a copy."] == list(map(str, saved))
    assert "left/log.txt" not in str(plan["groups"])
    done = c.exit("--everything", "--yes")
    assert done.returncode == 0, done.stderr
    assert all((folder / "log.txt").read_text() == "only here" for folder in saved)


@pytest.mark.parametrize("discard", [False, True])
def test_other_files_in_runs_are_listed_largest_first_and_need_confirmation(leaving, discard):
    c = leaving
    run = c.private / "runs/cart"
    (run / "pictures").mkdir(parents=True)
    for name in ("brief.md", "round-2.md", "answer-123.md", "tests-4.md", "log.txt", "ask.out", "role.md", "report.json"):
        (run / name).touch()
    for name in ("lead-state.md", "memory.md", "dev-number.lock", "disk.json", ".tickets.json.cdef12345678.tmp"):
        (c.private / name).touch()
    for i in range(8):
        (run / f"pictures/{i}.png").write_bytes(b"x" * (i + 1))
        (c.private / f"unknown-{i}").touch()
    (run / "pictures/report.json").touch()
    (run / "elsewhere").symlink_to(c.root)
    (run / "findings.md").write_text("only here")
    plan = json.loads(c.exit("--json", "--everything").stdout)
    other, = [g for g in plan["groups"] if g.get("protected")]
    assert other["count"] == 10 and other["files"][:2] == ["cart/findings.md", "cart/pictures/7.png"]
    assert other["bytes"] > 0 and other["id"] not in plan["selected"] and len(other["items"]) == 10
    assert len(plan["reasons"]["Unknown project file."]) == 8
    preview = c.exit("--dry-run").stdout
    assert "Other files in runs (10)" in preview and "and 5 more" in preview and "cart/pictures/3.png" not in preview
    assert "Unknown project file. (8)" in preview and "unknown-7" not in preview
    args = []
    if discard:
        assert c.exit("--yes", "--discard", other["id"]).returncode != 0
        args = ["--preview", plan["preview"], "--confirm-work", plan["preview"], "--discard", other["id"]]
    done = c.exit("--yes", "--everything", "--json", *args)
    assert done.returncode == 0, done.stderr
    result = json.loads(done.stdout)
    assert other in result["groups"] and "unknown-7" in str(result["kept"])
    assert not (run / "round-2.md").exists() and not (c.private / "memory.md").exists()
    assert (run / "pictures").exists() != discard and (run / "findings.md").exists() != discard
    assert (run / "elsewhere").is_symlink() and (c.root / "file").read_text() == "project"


def test_legacy_copies_and_branches_require_a_separate_choice_and_busy_ones_stay(leaving):
    c = leaving
    for slug in ("old", "locked", "moved", "busy"):
        c.copy(slug)
        (c.private / "runs" / slug / "worktree.json").unlink()
    trees = c.private / "worktrees"
    c.git("worktree", "lock", str(trees / "locked")).check_returncode()
    c.git("worktree", "move", str(trees / "moved"), str(c.home / "away")).check_returncode()
    c.git("branch", "director/orphan").check_returncode()
    busy = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], cwd=trees / "busy")
    try:
        plan = json.loads(c.exit("--json", "--everything").stdout)
        copies = [g for g in plan["groups"] if g.get("branch")]
        assert [g["branch"] for g in copies] == ["director/old", "director/orphan"]
        assert all(g["protected"] and not g["verified"] and g["id"] not in plan["selected"] for g in copies)
        assert "Director cannot prove that it made this branch" in c.exit("--dry-run").stdout
        done = c.exit("--everything", "--yes", "--preview", plan["preview"], "--confirm-work", plan["preview"],
                      "--discard", copies[0]["id"], "--discard", copies[1]["id"])
        assert done.returncode == 0, done.stderr
        assert sorted(p.name for p in trees.iterdir()) == ["busy", "locked"]
        assert (c.home / "away/file").exists() and c.git("show-ref", "--verify", "refs/heads/director/orphan").returncode
    finally:
        busy.terminate()
        busy.wait()


def test_codex_usage_and_layout_lock(leaving):
    c = leaving
    cache = c.home / ".cache/director"
    cache.mkdir(parents=True, exist_ok=True)
    usage = cache / ("codex-usage-" + "0" * 20 + ".json")
    unknown = cache / "codex-usage-personal.json"
    layout = c.data / "layout.lock"
    for path in (usage, unknown, layout):
        path.touch()
    done = c.exit("--yes", "--everything")
    assert done.returncode == 0, done.stderr
    assert not usage.exists() and not layout.exists() and unknown.exists()


def test_branch_survives_when_its_only_merge_target_moves_during_deletion(leaving):
    c = leaving
    path = c.copy("cart")
    c.git("-C", str(path), "commit", "--allow-empty", "-qm", "Check totals").check_returncode()
    c.git("branch", "feature", "director/cart").check_returncode()
    original = c.git("rev-parse", "director/cart").stdout
    git = (c.tools / "git").resolve()
    (c.tools / "git").unlink()
    script(c.tools / "git", f"""case " $* " in
  *" update-ref --no-deref --stdin "*)
    "{git}" -C "$HOME/acme-shop" update-ref refs/heads/feature main || exit 1 ;;
esac
exec "{git}" "$@" """)
    done = c.exit("--everything", "--yes")
    assert done.returncode != 0 and not path.exists()
    assert c.git("rev-parse", "director/cart").stdout == original
    plan = json.loads(c.exit("--json", "--everything").stdout)
    row, = [g for g in plan["groups"] if g.get("branch")]
    assert row["protected"] and row["commits"][0].endswith("Check totals") and row["id"] not in plan["selected"]


def test_short_preview_bounds_the_screen_but_checks_and_reports_every_file(leaving):
    c = leaving
    work = c.copy("new")
    for i in range(10):
        (work / f"note-{i}").write_bytes(b"x" * (i + 1))
    runs = c.private / "runs"
    for i in range(100):
        folder = runs / f"cart-{i}" / "pictures"
        folder.mkdir(parents=True)
        for j in range(20):
            (folder / f"frame-{j}.png").write_bytes(b"x" * (j + 1))
        (folder.parent / "log.txt").write_bytes(b"x" * (i + 1))
        (c.private / f"personal-{i}").write_bytes(b"x" * (i + 1))
    nested = runs / "cart-0/nested"
    (nested / ".git").mkdir(parents=True)
    (nested / "code").touch()
    (runs / "link").symlink_to(c.root)
    full = json.loads(c.exit("--json").stdout)
    response = c.exit("--dry-run", "--json", "--short")
    assert response.returncode == 0, response.stderr
    short = json.loads(response.stdout)
    assert len(response.stdout.encode()) < 200_000
    assert short["preview"] == full["preview"] and short["kept"] == len(full["kept"])
    assert all(len(g["items"]) <= 5 for g in [*short["groups"], *short["reasons"].values()])
    changed, = [g for g in short["groups"] if g["id"].startswith("copy-")]
    assert changed["total"] == 10 and changed["items"] == [f"?? note-{i}" for i in range(9, 4, -1)]
    others, = [g for g in short["groups"] if g["id"].startswith("runs-")]
    logs, = [g for g in short["groups"] if g["id"].startswith("notes-")]
    assert others["count"] == others["total"] == 2000 and all(p.endswith("/frame-19.png") for p in others["items"])
    assert logs["total"] == 101 and any(p.endswith("cart-99/log.txt") for p in logs["items"])
    assert short["reasons"]["Unknown project file."]["total"] == 100
    assert short["reasons"]["Unknown project file."]["items"][0].endswith("/personal-99")
    assert "Nested Git repository in runs." in short["reasons"] and "cart-99/pictures/frame-0.png" not in response.stdout
    unseen = runs / "cart-99/pictures/frame-0.png"
    replacement = c.home / "other"
    replacement.write_bytes(b"y")
    replacement.replace(unseen)
    denied = c.exit("--yes", "--everything", "--preview", short["preview"])
    assert denied.returncode and "list changed" in denied.stderr and unseen.exists()
    new = json.loads(c.exit("--json", "--dry-run", "--short").stdout)
    done = c.exit("--json", "--yes", "--detach", "--preview", new["preview"])
    log = Path(json.loads(done.stdout)["result"])
    end = time.monotonic() + 15
    while time.monotonic() < end and not log.read_bytes().endswith(b"}\n"):
        time.sleep(0.1)
    report = json.loads(log.read_text().splitlines()[-1])
    row, = [g for g in report["groups"] if g["id"] == others["id"]]
    assert len(row["files"]) == len(row["items"]) == 2000 and str(unseen) in row["items"]
    assert len(report["reasons"]["Unknown project file."]) == 100


@pytest.mark.parametrize("person, linger", [(False, False), (True, False), (False, True)])
def test_idle_dev_and_its_children_will_stop_but_an_independent_shell_keeps_the_copy(leaving, person, linger):
    c = leaving
    work = c.copy("cart")
    # Both the terminal and its child occupy the copy. Give the child time to finish after hc kill.
    terminal = subprocess.Popen(["sh", "-c", '''
        (while [ ! -e "$1" ]; do sleep 0.05; done; sleep 0.4) &
        echo ready
        wait
    ''', "dev", str(c.home / ("release" if linger else "stopped"))], stdout=subprocess.PIPE, cwd=work)
    shell = subprocess.Popen(["sh", "-c", "read answer"], stdin=subprocess.PIPE, cwd=work) if person else None
    try:
        assert terminal.stdout.readline() == b"ready\n"
        script(c.home / ".local/bin/hc", f'''case "$1" in
ls) echo '{{"terminals":[{{"address":"t1"}}]}}' ;;
get)
  if test -f "$HOME/stopped"; then exit 3; fi
  echo '{{"state":"live","address":"t1","name":"dr-cart","pid":{terminal.pid},"labels":{{"director.project":"{c.root}","director.slug":"cart","director.task":"cart","director.role":"dev"}}}}' ;;
kill) touch "$HOME/stopped" ;;
esac''')
        plan = json.loads(c.exit("--json", "--everything").stdout)
        copies = [g for g in plan["groups"] if g.get("branch")]
        if person:
            assert not copies and "a program runs there" in str(plan["kept"])
        else:
            assert len(copies) == 1 and copies[0]["id"] in plan["selected"]
        done = c.exit("--yes", "--everything", "--preview", plan["preview"])
        assert bool(done.returncode) == linger, done.stderr
        if linger:
            assert "a program runs there" in done.stderr
        assert (c.home / "stopped").exists() and work.exists() == (person or linger)
    finally:
        (c.home / "release").touch()
        (c.home / "stopped").touch()
        terminal.wait(timeout=5)
        if shell:
            shell.communicate(timeout=5)


@pytest.mark.parametrize("tools,only", [(("claude",), "Claude Code"), (("codex",), "Codex"), (("codex", "claude"), None)])
def test_setup_explains_one_agent_without_running_it(computer, tools, only):
    c = computer
    for tool in tools:
        script(c.tools / tool, 'touch "$HOME/ran"')
    done = c.get("y")
    assert done.returncode == 0 and not (c.home / "ran").exists()
    if only:
        assert f"New projects use {only} for the lead and devs. Open {only} to sign in." in done.said
    else:
        assert "New projects use" not in done.said
