"""Show a dev's screen in its helper terminal, while somebody looks at it. Read only.

`hc attach --observe` never types and never resizes, but it repeats the raw output of the dev: its status, title and
bell would become the helper's, and its cursor moves only fit a pane of the dev's own size. So only the picture that
attach draws first is used, for its text and colors. What comes after it only says that the picture is old.
"""
from functools import lru_cache
import os
import re
import select
import signal
import subprocess
import sys
import time
import unicodedata

HISTORY = 1000       # lines above the dev's screen
REFRESH = 0.5        # seconds between two pictures of a busy dev
RETRY = 1.0          # after a picture that did not come
REPAINT = 10.0       # a repaint brings a reader back to the end: seconds between two of them
QUIET = 0.05         # without output for this long, the first picture is over
LIMIT = 16 << 20

# The first picture: the lines, the place of the cursor, the title and status. A full-screen program has a second one
# after its switch.
END = re.compile(rb"\x1b\[\d+;\d+H\x1b\[0m")
SAID = re.compile(rb"(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))*")
FULL_SCREEN = b"\x1b[?1049h"
CLEAR = b"\x1b[H\x1b[2J"
COLOR = r"\x1b\[[0-9:;]*m"
TOKEN = re.compile(r"(" + COLOR + r")|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[\]PX^_].*?(?:\x07|\x1b\\|$)"
                   r"|\x1b[ -/]*[0-~]?|[\x00-\x1f\x7f-\x9f]")
COLORS = re.compile("(" + COLOR + ")")
RULE = re.compile("[\\s\u2500-\u259f_=-]*")


def picture(data, over):
    """The lines of the first picture, with their colors and nothing else. None while its end is missing."""
    end = END.search(data)
    if not end:
        return None
    after = SAID.match(data, end.end()).end()
    rest = data[after:after + len(FULL_SCREEN)]
    if rest == FULL_SCREEN:
        start = after + len(FULL_SCREEN)
        end = END.search(data, start)
        if not end:
            return None
        data = data[start:end.start()]
    elif not over and (FULL_SCREEN.startswith(rest) or rest.startswith(b"\x1b]")):
        return None  # the switch may still come
    else:
        parts = data[:end.start()].split(CLEAR)
        # A reset, the history with the empty lines that push it up, then the screen.
        history = parts[1].rstrip(b"\n") + b"\n" if len(parts) > 2 else b""
        data = history + parts[-1]
    lines = [TOKEN.sub(lambda m: m.group(1) or "", line) for line in data.decode("utf-8", "replace").split("\n")]
    while lines and not COLORS.sub("", lines[-1]).strip():
        lines.pop()
    if rest == FULL_SCREEN:
        # Nobody gave this dev a pane, so its screen is tall and mostly empty: bring its parts together.
        empty = [not COLORS.sub("", line).strip() for line in lines]
        lines = [line for i, line in enumerate(lines) if i < 2 or not all(empty[i - 2:i + 1])]
    return lines


def cells(char):
    if char < "\u0300":
        return 1
    if unicodedata.category(char) in ("Mn", "Me", "Cf"):
        return 0
    return 2 if unicodedata.east_asian_width(char) in "WF" else 1


@lru_cache(maxsize=8192)
def rows(line, width):
    """A line as rows of the pane, cut at a space when one is near. A rule or a border that goes on is dropped."""
    if "\x1b" not in line and line.isascii() and len(line) <= width:
        return (line,)
    done, row, used, style, space = [], "", 0, "", None
    parts = COLORS.split(line)
    for i, part in enumerate(parts):
        if i % 2:
            style = "" if part in ("\x1b[m", "\x1b[0m") else style + part
            row += part
            continue
        for at, char in enumerate(part):
            size = cells(char)
            if used + size > width:
                if RULE.fullmatch(part[at:] + "".join(parts[i + 2::2])):
                    return (*done, row + "\x1b[0m")
                if char != " " and space and used - space[1] < width // 2:
                    cut, before, then = space
                    done.append(row[:cut] + "\x1b[0m")
                    row, used = then + row[cut:], used - before
                else:
                    done.append(row + "\x1b[0m")
                    row, used = style, 0
                space = None
                if char == " ":
                    continue
            row += char
            used += size
            if char == " ":
                space = (len(row), used, style)
    return (*done, row + "\x1b[0m")


class Pane:
    """The helper's own terminal. Rows that leave at the top stay in its history, where Herdr scrolls."""

    def __init__(self, write):
        self.write = write
        self.shown = []
        self.top = 0          # index of the shown row at the top of the pane
        self.size = None
        self.repainted = 0.0

    def draw(self, lines, footer, size, now):
        """Return False when the history is left as it was for a later repaint."""
        height, width = size
        new = [row for line in lines for row in rows(line, width)]
        new += ["", *(f"\x1b[2m{row}\x1b[0m" for row in rows(footer, width))]
        gone = self._gone(new) if size == self.size else None
        if gone is None:
            # A full-screen program changes rows above a small pane all the time. Do not move a reader each time.
            if size == self.size and now - self.repainted < REPAINT:
                new = self.shown[:self.top] + new[-height:]
                self._write_from(self.top, new)
                self.shown = new
                return False
            self._write("\x1b[0m\x1b[H\x1b[2J\x1b[3J" + "\r\n".join(new))
            self.shown, self.top, self.size, self.repainted = new, max(0, len(new) - height), size, now
            return True
        self.shown, self.top = self.shown[gone:], self.top - gone
        if new != self.shown:
            same = (i for i, (a, b) in enumerate(zip(self.shown, new)) if a != b)
            self._write_from(next(same, min(len(new) - 1, len(self.shown))), new)
        self.shown, self.top = new, max(self.top, len(new) - height)
        return True

    def _gone(self, new):
        """How many of the oldest rows the new picture no longer has. None if a row above the pane changed."""
        for gone, row in enumerate(self.shown[:self.top + 1]):
            kept = self.top - gone
            if (not kept or row == new[0]) and len(new) > kept and self.shown[gone:self.top] == new[:kept]:
                return gone
        return None

    def _write_from(self, first, new):
        up = len(self.shown) - 1 - first  # the cursor is on the last row
        self._write("\r" + (f"\x1b[{up}A" if up > 0 else "\r\n" * -up) + "\x1b[J" + "\r\n".join(new[first:]))

    def _write(self, text):
        # Shown in one go. Rows never wrap by themselves, so counting them stays right.
        self.write("\x1b[?2026h\x1b[?25l\x1b[?7l" + text + "\x1b[?2026l")


class Observer:
    """One `hc attach --observe`: its first picture, then whether the dev wrote since."""

    def __init__(self, hc, dev, now):
        self.data, self.lines = b"", None
        self.calm = self.old = self.ended = False
        self.began = self.last = now
        self.process = subprocess.Popen([hc, "attach", "--observe", "--history", str(HISTORY), dev],
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.fd = self.process.stdout.fileno()

    @property
    def over(self):
        return self.old or self.ended

    def read(self, now):
        chunk = os.read(self.fd, 1 << 18)
        self.last = now
        self.ended = not chunk
        self.old = self.calm
        if self.lines is None:
            self.data += chunk

    def settle(self, now):
        """True once, when the first picture is there."""
        quiet = self.ended or now - self.last >= QUIET
        fresh = False
        if self.lines is None and self.data:
            self.lines = picture(self.data, quiet)
            fresh = self.lines is not None
            if fresh or len(self.data) > LIMIT:
                self.data = b""
        # Its title and status follow the picture at once. Without a pause after them, the dev is busy.
        if self.lines is not None and not self.calm:
            self.calm = quiet
            self.old = not quiet and now - self.began >= REFRESH
        return fresh

    def close(self):
        self.process.kill()
        self.process.stdout.close()
        self.process.wait()


def watch(hc, dev, footer, watcher, flag, unseen, out=1, keys=0):
    """Until nobody looks (the terminal is back at its `unseen` size) or the watcher is gone."""
    def write(text):
        data = text.encode("utf-8", "replace")
        while data:
            data = data[os.write(out, data):]

    woken, wake = os.pipe()
    os.set_blocking(wake, False)
    signal.set_wakeup_fd(wake, warn_on_full_buffer=False)
    signal.signal(signal.SIGWINCH, lambda *_: None)
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: sys.exit(0))
    pane, observer, lines, state = Pane(write), None, None, None
    start, complete = 0.0, True  # when the next picture may be asked for, and whether the pane shows all of the last one
    try:
        while True:
            try:
                os.kill(watcher, 0)
            except ProcessLookupError:
                return
            except PermissionError:
                pass
            now, columns = time.monotonic(), os.get_terminal_size(out)
            size = (columns.lines, columns.columns)
            if size == unseen:
                return
            told, state = state, "working" if os.path.exists(flag) else "idle"
            if state != told:
                write(f"\x1b]7501;state={state}:app=director\x07")

            fresh = observer is not None and observer.settle(now)
            if fresh:
                lines = observer.lines
            if lines is not None and (fresh or size != pane.size or not complete and now - pane.repainted >= REPAINT):
                complete = pane.draw(lines, footer, size, now)
            if observer and observer.over:
                start = max(start, observer.last + RETRY) if observer.ended else start
                if now >= start:
                    observer.close()
                    observer = None
            if observer is None and now >= start:
                observer, start = Observer(hc, dev, now), now + REFRESH

            wait = 1.0
            reads = [woken] + ([keys] if keys is not None else [])
            if observer.over:
                wait = min(wait, max(0.0, start - now))
            else:
                reads.append(observer.fd)
                if not observer.calm:
                    wait = QUIET
            for fd in select.select(reads, [], [], wait)[0]:
                if fd == observer.fd:
                    observer.read(time.monotonic())
                elif not os.read(fd, 4096) and fd == keys:  # what is typed here goes nowhere
                    keys = None
    finally:
        if observer:
            observer.close()


if __name__ == "__main__":
    HC, DEV, FOOTER, WATCHER, FLAG, UNSEEN = sys.argv[1:]
    HEIGHT, WIDTH = map(int, UNSEEN.split())
    watch(HC, DEV, FOOTER, int(WATCHER), FLAG, (HEIGHT, WIDTH))
