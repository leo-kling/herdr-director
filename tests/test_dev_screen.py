"""The helper of a dev shows its screen while somebody looks: text and colors only, and nothing goes back to the dev."""
import fcntl
import json
import os
from pathlib import Path
import pty
import random
import re
import runpy
import select
import signal
import struct
import subprocess
import sys
import termios
import textwrap
import time

import pytest

MODS = Path(__file__).resolve().parents[1] / "mods/director"
SCREEN = runpy.run_path(str(MODS / "dev_screen.py"))
ACTIVITY = runpy.run_path(str(MODS / "activity.py"))
picture, rows, Pane, REPAINT = (SCREEN[name] for name in ("picture", "rows", "Pane", "REPAINT"))

# As hc 0.1.23 writes it: modes, the history pushed up by empty lines, the screen, the cursor, then title and status.
RESET = "\x18\x1b[!p\x1b[?1000l\x1b[?1004h\x1b[?1049l\x1b[H\x1b[2J"
TABS = "\x1b[3g\x1b[9G\x1bH\x1b[17G\x1bH\x1b[H"
SAID = "\x1b]2;dev title\x1b\\\x1b]7501;state=blocked:app=claude\x1b\\"


def paint(screen, history=(), full=None, said=SAID):
    text = RESET
    if history:
        text += "\r\n".join(history) + "\x1b[0m\r\n" + "\n" * 30 + "\x1b[H\x1b[2J"
    text += "\x1b[?25l" + TABS + "\r\n".join(screen) + "\x1b[7;1H\x1b[0m" + said
    if full is not None:
        text += "\x1b[?1049h\x1b[!p\x1b[?1000h" + TABS + "\r\n".join(full) + "\x1b[2;3H\x1b[0m"
    return text.encode()


def plain(lines):
    return [re.sub(r"\x1b\[[0-9:;]*m", "", line) for line in lines]


def test_picture_keeps_text_and_colors_only():
    data = paint(["\x1b[38;5;2mgreen\x1b[0m \x07bell", "", "two  \u4f60", "", ""], history=["old 1", "", "old 3"])
    lines = picture(data + b"\r\x1b[Klater\x1b]9;note\x07", False)
    assert plain(lines) == ["old 1", "", "old 3", "green bell", "", "two  \u4f60"]
    assert "\x1b[38;5;2mgreen\x1b[0m" in lines[3]
    assert not re.search(r"[\x00-\x1a\x1c-\x1f]|\x1b(?!\[[0-9:;]*m)", "".join(lines))


def test_picture_waits_for_its_end_and_prefers_the_full_screen():
    data = paint(["shell"], history=["launch"], full=["TOP", "", "", "", "", "bottom"])
    switch = data.index(b"\x1b[?1049h")
    assert picture(data[:40], True) is None
    # The title, or the first bytes of the switch, can be all that came until now.
    for cut in (switch, switch + 3, switch - 5):
        assert picture(data[:cut], False) is None
    assert plain(picture(data[:switch], True)) == ["launch", "shell"]
    assert picture(data[:switch + 30], True) is None
    assert plain(picture(data, False)) == ["TOP", "", "", "bottom"]


def test_rows_wrap_words_and_cut_rules():
    assert rows("short", 10) == ("short",)
    assert plain(rows("The \x1b[31mexport keeps\x1b[0m rows", 12)) == ["The export ", "keeps rows"]
    assert rows("The \x1b[31mexport keeps\x1b[0m rows", 12)[1].startswith("\x1b[31mkeeps\x1b[0m")
    assert plain(rows("exactly ten more", 11)) == ["exactly ten", "more"]
    assert plain(rows("\x1b[31mabcdefghijkl\x1b[0mmn", 5)) == ["abcde", "fghij", "klmn"]
    assert rows("\x1b[31mabcdefg\x1b[0m", 5)[1].startswith("\x1b[31mfg")
    assert plain(rows("\u2500" * 40, 5)) == ["\u2500" * 5]
    assert plain(rows("\u4f60\u597d\u4f60", 5)) == ["\u4f60\u597d", "\u4f60"]
    assert plain(rows("e\u0301" * 5, 5)) == ["e\u0301" * 5]


class Terminal:
    """Just enough of one to check what Pane writes: rows that leave at the top become history."""

    def __init__(self, height):
        self.height, self.lines, self.top, self.row, self.col = height, [""], 0, 0, 0

    def write(self, text):
        for token in re.findall(r"\x1b\[[?0-9;]*[A-Za-z]|[^\x1b]", text):
            if token == "\r":
                self.col = 0
            elif token == "\n":
                self.row += 1
                if self.row == len(self.lines):
                    self.lines.append("")
                self.top = max(self.top, self.row - self.height + 1)
            elif token[0] != "\x1b":
                line = self.lines[self.row].ljust(self.col)
                self.lines[self.row] = line[:self.col] + token + line[self.col + 1:]
                self.col += 1
            elif token.endswith("A"):
                self.row = max(self.top, self.row - int(token[2:-1]))
            elif token == "\x1b[J":
                self.lines[self.row] = self.lines[self.row][:self.col]
                del self.lines[self.row + 1:]
            elif token == "\x1b[3J":
                self.lines, self.top, self.row, self.col = [""], 0, 0, 0


@pytest.mark.parametrize("seed", range(20))
def test_pane_always_ends_on_the_last_picture(seed):
    """Lines are added, changed, removed and pushed out of the history, in panes shorter and taller than the dev."""
    rand, height = random.Random(seed), 4 + seed % 7
    terminal, lines, now = Terminal(height), ["start"], 100.0
    pane = Pane(terminal.write)
    for step in range(80):
        lines = lines + [f"line {step}.{i}" * rand.choice((0, 1, 1, 4)) for i in range(rand.choice((0, 0, 1, 2, 15)))]
        if rand.random() < .5:
            at = max(0, len(lines) - rand.randrange(1, 6))
            lines = lines[:at] + [f"changed {step}"] + lines[at + rand.choice((0, 1, 3)):]
        lines = lines[-rand.choice((40, 40, 12)):]
        now += .5
        whole = pane.draw(lines, "watch only", (height, 20), now)
        expected = [row.rstrip() for line in lines for row in plain(rows(line, 20))] + ["", "watch only"]
        seen = [line.rstrip() for line in terminal.lines]
        shown = min(len(expected), len(seen) - terminal.top)
        assert shown >= min(len(expected), 3) and seen[-shown:] == expected[-shown:]
        if whole:
            assert seen[-len(expected):] == expected
    assert pane.draw(lines, "watch only", (height, 20), now + REPAINT)
    assert [line.rstrip() for line in terminal.lines][-len(expected):] == expected


def test_an_unchanged_picture_writes_nothing_and_a_resize_writes_all():
    written = []
    pane = Pane(written.append)
    pane.draw(["a", "b"], "f", (5, 20), 1)
    pane.draw(["a", "b"], "f", (5, 20), 2)
    assert len(written) == 1
    pane.draw(["a", "b"], "f", (6, 30), 3)
    assert len(written) == 2 and "\x1b[3J" in written[1]


class Helper:
    """The real helper command in a real terminal, with a stand-in hc and a stand-in watcher."""

    def __init__(self, folder, body):
        self.folder, self.out = folder, b""
        self.flag, self.log = folder / "flag", folder / "hc.log"
        (folder / "bin").mkdir()
        hc = folder / "bin/hc"
        hc.write_text(f"#!{sys.executable} -I\nimport os, sys, time\n"
                      f"open({str(self.log)!r}, 'a').write(' '.join(sys.argv[1:]) + chr(10))\n"
                      f"write = lambda b: (sys.stdout.buffer.write(b), sys.stdout.flush())\n" + textwrap.dedent(body))
        hc.chmod(0o755)
        self.watcher = subprocess.Popen(["sleep", "60"])
        path, os.environ["PATH"] = os.environ["PATH"], f"{folder / 'bin'}:{os.environ['PATH']}"
        try:
            spec = ACTIVITY["HelperSpec"](key="t2", lead="t1", base_name="dev1-a", message="Dev #1 (a)", label="Dev #1 (a)")
            command = ACTIVITY["_helper_args"](spec, "dev1-a", "tab", "w1", self.watcher.pid, str(self.flag))
        finally:
            os.environ["PATH"] = path
        self.master, slave = pty.openpty()
        self.resize(120, 200, slave)
        self.process = subprocess.Popen(command[command.index("--") + 1:], stdin=slave, stdout=slave, stderr=slave,
                                        preexec_fn=lambda: (os.setsid(), fcntl.ioctl(0, termios.TIOCSCTTY, 0)))
        os.close(slave)

    def resize(self, height, width, fd=None):
        fcntl.ioctl(self.master if fd is None else fd, termios.TIOCSWINSZ, struct.pack("HHHH", height, width, 0, 0))

    def look(self):
        os.write(self.master, b"\x1b[I")  # as Herdr does: the focus, then the size of the pane
        self.resize(30, 80)

    def read(self, seconds, until=None):
        """What it writes from now, until the text is there."""
        end, out = time.monotonic() + seconds, b""
        while time.monotonic() < end and not (until and until in out):
            if select.select([self.master], [], [], .05)[0]:
                try:
                    out += os.read(self.master, 1 << 16)
                except OSError:
                    break
        assert not until or until in out, out[-2000:]
        self.out += out
        return out

    def calls(self):
        return self.log.read_text().splitlines() if self.log.exists() else []

    def close(self):
        for process in (self.process, self.watcher):
            if process.poll() is None:
                process.kill()
            process.wait()
        os.close(self.master)


@pytest.fixture
def helper(tmp_path):
    made = []

    def make(body):
        made.append(Helper(tmp_path, body))
        return made[-1]
    yield make
    for one in made:
        one.close()


def show(data, then="time.sleep(60)"):
    return f"write({data!r})\n{then}\n"


def test_helper_watches_only_while_somebody_looks(helper):
    one = helper(show(paint(["\x1b[38;5;2mhello\x1b[0m"], history=["before"])))
    one.read(2.5, until=b"state=idle:app=director")
    one.read(1.5)
    assert one.calls() == []

    one.look()
    seen = one.read(10, until=b"Watch only.")
    assert b"before" in seen and b"hello" in seen
    assert one.calls()[0].split()[:3] == ["attach", "--observe", "--history"] and one.calls()[0].endswith(" t2")
    # A quiet dev is asked for once, and what is typed goes nowhere.
    os.write(one.master, b"rm -rf\r\x03\x04\x1a\x1c")
    typed = one.read(1.5)
    assert typed == b"" and len(one.calls()) == 1 and one.process.poll() is None

    one.flag.touch()
    one.read(5, until=b"state=working:app=director")
    one.resize(120, 200)
    left = one.read(5, until=b"state=working:app=director")
    assert b"\x1b[3JDev #1 (a)" in left
    one.read(1.2)
    assert len(one.calls()) == 1
    # Nothing of the dev's status, title, bell or modes came through.
    assert not re.search(rb"blocked|dev title|\?1000|\?1049", one.out)
    assert set(re.findall(rb"\x1b\][^\x07\x1b]*", one.out)) == {
        b"\x1b]7501;state=idle:app=director", b"\x1b]7501;state=working:app=director"}

    one.look()
    one.read(10, until=b"hello")
    assert len(one.calls()) == 2


def test_helper_follows_a_busy_dev(helper):
    count = "n = len(open(sys.argv[0].replace('bin/hc', 'hc.log')).readlines())\n"
    one = helper(count + f"write({paint(['turn NN'])!r}.replace(b'NN', str(n).encode()))\n"
                 "while True: time.sleep(.02); write(b'\\r\\x1b[Kspinner\\x07')\n")
    one.read(5, until=b"state=idle")
    one.look()
    seen = one.read(10, until=b"turn 4")
    assert b"turn 1" in seen and b"spinner" not in seen and b"\x07\x07" not in seen
    before = len(one.calls())
    one.read(2)
    assert len(one.calls()) - before <= 5  # two pictures a second at most


@pytest.mark.parametrize("body", [
    "sys.stderr.write('error: unexpected argument --observe'); sys.exit(2)",
    "sys.stderr.write('{\"error\": {\"kind\": \"not_found\"}}'); sys.exit(3)",
    "write(b'another format'); time.sleep(60)",
])
def test_no_picture_leaves_the_line_and_no_error(helper, body):
    one = helper(body)
    one.read(5, until=b"state=idle")
    one.look()
    one.read(2.5)
    assert b"error" not in one.out and b"another" not in one.out
    assert one.out.count(b"Dev #1 (a)") == 1 and one.process.poll() is None
    assert 1 <= len(one.calls()) <= 4


def test_the_last_picture_stays_when_the_dev_ends(helper):
    one = helper("if len(open(sys.argv[0].replace('bin/hc', 'hc.log')).readlines()) > 1:\n"
                 "    sys.stderr.write('not_found'); sys.exit(3)\n" + show(paint(["last words"]), "sys.exit(0)"))
    one.read(5, until=b"state=idle")
    one.look()
    one.read(10, until=b"last words")
    assert one.read(1.8) == b""


@pytest.mark.parametrize("how", ["watcher", "hangup"])
def test_helper_and_its_observer_end(helper, how):
    one = helper(f"open(sys.argv[0].replace('bin/hc', 'pid'), 'w').write(str(os.getpid()))\n" + show(paint(["hello"])))
    one.read(5, until=b"state=idle")
    one.look()
    one.read(10, until=b"hello")
    observer = int((one.folder / "pid").read_text())
    began = time.monotonic()
    if how == "watcher":
        one.watcher.kill()
        one.watcher.wait()
    else:
        os.killpg(one.process.pid, signal.SIGHUP)
    one.read(5)
    one.process.wait(timeout=5)
    assert time.monotonic() - began < 2 + 5
    with pytest.raises(ProcessLookupError):
        for _ in range(20):
            os.kill(observer, 0)
            time.sleep(.1)
