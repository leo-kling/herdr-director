"""A project, its tickets and a stand-in for Herdr, for director-dev give and land. The devs are functions of the test."""
import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
import time
from pathlib import Path

BIN = Path(__file__).resolve().parents[2] / "mods/director/bin"
_loader = importlib.machinery.SourceFileLoader("director_dev_tasks", str(BIN / "director-dev"))
dd = importlib.util.module_from_spec(importlib.util.spec_from_loader(_loader.name, _loader))
sys.modules[_loader.name] = dd
_loader.exec_module(dd)

# These tests start the command hundreds of times: keep its compiled code. tests/test_commands.py starts it directly.
TICKET = [sys.executable, str(BIN.parent / "cached.py"), str(BIN / "director-ticket")]
TEST = "python3 -m unittest -q"
GOAL = 'discount(1000, 10) in shop.py gives 900, the price after the discount.'
GOOD = "def discount(cents, percent):\n    return cents * (100 - percent) // 100\n"
WRONG = "def discount(cents, percent):\n    return cents - percent\n"
CHECK = "import unittest\nfrom shop import discount\n\n\nclass T(unittest.TestCase):\n    def test_it(self):\n        self.assertEqual(discount(1000, 10), 900)\n"


def as_herdr(folder, command, cwd, env=None):
    """Run a command as Herdr's page does: a program called herdr is its nearest known parent."""
    herdr = Path(folder) / "herdr"
    if not herdr.exists():
        herdr.symlink_to("/bin/bash")
    return subprocess.run([str(herdr), "-c", '"$@"; exit $?', "herdr", *map(str, command)], cwd=cwd, env=env, capture_output=True, text=True, check=False)


class World:
    def __init__(self, tmp_path, monkeypatch, capsys, caplog):
        self.out, self.log, self.patch = capsys, caplog, monkeypatch
        self.root, self.data = tmp_path / "acme-shop", tmp_path / "app/data/director"
        self.root.mkdir()
        self.data.mkdir(parents=True)
        self.root = self.root.resolve()
        monkeypatch.setenv("HERDR_APP_HOME", str(tmp_path / "app"))
        monkeypatch.setenv("HC_TERMINAL_ID", "t0")
        monkeypatch.setenv("PYTHONDONTWRITEBYTECODE", "1")
        for key, value in {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_AUTHOR_NAME": "Acme", "GIT_AUTHOR_EMAIL": "you@example.com",
                           "GIT_COMMITTER_NAME": "Acme", "GIT_COMMITTER_EMAIL": "you@example.com"}.items():
            monkeypatch.setenv(key, value)
        for name, value in {"SETTINGS_DIR": self.data, "CONFIG": self.data / "config.json", "STATE": self.data / "state.json",
                            "AGENTS": self.data / "agents.json", "POLL_S": 0.01, "GIVE_S": 0.05, "REPORT_S": 0.5, "hc_call": self.hc, "ancestors": lambda: [],
                            "statusline_command": lambda: "", "spread_options": lambda *args: {}}.items():
            monkeypatch.setattr(dd, name, value)
        (self.data / "config.json").write_text('{"codex": "codex"}')
        self.settings()
        self.terminals, self.sent, self.turns = {"t0": {"address": "t0", "state": "live", "labels": {"director.marker": "director-lead-x"}}}, [], {}
        self.git("init", "-qb", "main")
        self.write(".gitignore", "")
        self.write("README.md", "Acme shop\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "Start")
        monkeypatch.chdir(self.root)

    # ---- the project

    def git(self, *args, cwd=None, late=0):
        env = {**os.environ, "GIT_COMMITTER_DATE": f"{int(time.time()) + late} +0000"} if late else None
        return subprocess.run(["git", "-C", str(cwd or self.root), *args], check=True, capture_output=True, text=True, env=env).stdout.strip()

    def write(self, name, text, folder=None):
        (folder or self.root).joinpath(name).write_text(text)

    def copy(self, slug="cart"):
        return self.root / ".director/worktrees" / slug

    def run_folder(self, slug="cart"):
        return self.root / ".director/runs" / slug

    def settings(self, dev=None, **lead):
        (self.data / "state.json").write_text(json.dumps({"projects": {str(self.root): {"lead": lead, "dev": dev or {}}}}))

    def ticket(self, *args):
        return subprocess.run([*TICKET, *args], cwd=self.root, check=True, capture_output=True, text=True, env=self.keeps()).stdout

    def keeps(self):
        """The project's own tests must leave no compiled file. The launcher keeps its own elsewhere."""
        return {**os.environ, "PYTHONDONTWRITEBYTECODE": ""}

    def tickets(self):
        return {row["id"]: row for row in json.loads(self.ticket("list", "--all", "--json"))}

    def away(self, *tickets, until=3600):
        return dd.away_command(dd.parser().parse_args(["away", "start", "--tickets", ",".join(tickets), "--until", str(int(time.time()) + until),
                                                       "--max-concurrent", "2"]))

    def led_by(self, engine):
        """The lead of this project runs on this engine, with the playbooks that its Director has."""
        lead = self.data.parents[1] / "mods/director/lead"
        lead.mkdir(parents=True, exist_ok=True)
        for name in ("LEAD.md", "SHORT.md"):
            (lead / name).write_text(name)
        (self.data / "leads.json").write_text(json.dumps({"t0": {"project": str(self.root), "engine": engine, "started_at": 1}}))
        self.terminals["t0"]["pid"] = 4190002  # its own shell runs the commands
        self.patch.setattr(dd, "ancestors", lambda: [(4190001, "bash"), (4190002, "opencode"), (4190003, "herdr-core")])

    def questions(self):
        return [d for row in self.tickets().values() for d in row.get("decisions", [])]

    def board(self, action, *args, page=True, ident=None):
        """What a click on the Board runs. page=False: the same command from a terminal."""
        question = next(d for d in self.questions() if d["id"] == ident) if ident else self.questions()[-1]
        command = [*TICKET, "decide", action, question["id"], "--revision", question["revision"], "--queue", self.data / "ticket-queue.json", *args]
        return as_herdr(self.data, command, self.root, self.keeps()) if page else subprocess.run(
            [str(word) for word in command], cwd=self.root, capture_output=True, text=True, check=False, env=self.keeps())

    # ---- the commands

    def dev(self, *args):
        """(exit code, everything it said)"""
        self.out.readouterr()
        self.log.clear()
        self.log.set_level("INFO")
        try:
            code = dd.main([str(arg) for arg in args])
        except SystemExit as end:
            code = end.code
        said = self.out.readouterr()
        return code, "\n".join([said.out, said.err, *(record.getMessage() for record in self.log.records)])

    def give(self, slug="cart", *more, goal=GOAL, first=True):
        self.write("goal.md", goal, self.data)
        new = ["--title", "Add the discount", "--scope", "shop.py", "test_shop.py", "--check", TEST] if first else []
        return self.dev("give", slug, "--goal-file", self.data / "goal.md", *new, *more)

    def land(self, slug="cart", *more):
        return self.dev("land", slug, *more)

    def reviewed(self, slug="cart", *more):
        """Both steps of a lead that read the code."""
        code, said = self.land(slug, *more)
        assert code == 0 and "Nothing is merged yet" in said, said
        return self.land(slug, "--reviewed", said.split("--reviewed ")[1].split()[0], *more)

    # ---- the devs

    def work(self, code=GOOD, check=CHECK, name="shop.py", test="test_shop.py", commit=True, report="done", ends=True):
        """A turn of a dev: these files, a commit and a report."""
        def turn(slug):
            copy = self.copy(slug)
            for file, text in ((name, code), (test, check)):
                if text is not None:
                    self.write(file, text, copy)
            if commit:
                self.git("add", "-A", cwd=copy)
                self.git("commit", "-qm", "Work", cwd=copy)
            if report:
                (self.run_folder(slug) / "report.json").write_text(json.dumps({"status": report, "summary": "All tests pass"}))
            return ends
        return turn

    def terminal(self, slug="cart"):
        return next((t for t in self.terminals.values() if t.get("name") == "dr-" + slug), None)

    def turn(self, slug, text):
        found = self.terminal(slug)
        found.update(status={"state": "working"}, status_ms=int(time.time() * 1000))
        queue = self.turns.get(slug)
        if queue and queue.pop(0)(slug):
            self.finish(slug)

    def finish(self, slug="cart", state="idle"):
        found = self.terminal(slug)
        found.update(status={"state": state}, turn=found["turn"] + 1, status_ms=int(time.time() * 1000))

    def hc(self, command, *args, timeout=2):  # pylint: disable=unused-argument
        args = [arg for arg in args if arg != "--json"]

        def answer(value, code=0):
            return subprocess.CompletedProcess(["hc"], code, json.dumps(value) if value is not None else "", "")
        if command == "ls":
            return answer({"terminals": [{"name": t.get("name"), "address": t["address"]} for t in self.terminals.values()]})
        if command == "run":
            labels = dict(args[i + 1].split("=", 1) for i, arg in enumerate(args) if arg == "--label")
            address, now = f"t{len(self.sent) + len(self.terminals) + 1}", int(time.time() * 1000)
            self.terminals[address] = {"address": address, "name": args[args.index("--name") + 1], "cwd": args[args.index("--cwd") + 1], "state": "live",
                                       "labels": labels, "turn": 0, "status": {"state": "idle"}, "status_ms": now, "created_ms": now, "pid": 1}
            return answer({"address": address})
        found = next((t for t in self.terminals.values() if args[0] in (t["address"], t.get("name"))), None)
        if not found:
            return answer(None, 3)
        if command == "get":
            return answer(found)
        if command == "label":
            found["labels"].update(arg.split("=", 1) for arg in args[1:])
        elif command == "send":
            self.sent.append(args[-1])
            self.turn(found["name"][3:], args[-1])
        elif command in ("kill", "rm"):
            self.terminals.pop(found["address"], None)
        elif command == "read":
            return subprocess.CompletedProcess(["hc"], 0, "the screen", "")
        return answer({})
