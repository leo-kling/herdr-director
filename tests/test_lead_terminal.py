"""Which lead runs a command, when its agent runs commands in a gateway: another process, in another terminal or in none."""
import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"


def load(name):
    loader = importlib.machinery.SourceFileLoader(name.replace("-", "_"), str(BIN / name))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    sys.modules[loader.name] = module
    loader.exec_module(module)
    return module


dev = load("director-dev")
CORE = [(900, "herdr-core"), (901, "hc")]


@pytest.fixture
def place(tmp_path, monkeypatch):
    """A project led by Hermes in t1h. Its gateway runs in t1f, a terminal like any other."""
    root = (tmp_path / "acme-shop").resolve()
    (root / ".director/worktrees/orders").mkdir(parents=True)
    terms, leads = {}, {}

    def term(name, pid, **labels):
        terms[name] = {"address": name, "state": "live", "pid": pid, "cwd": str(root), "labels": labels}

    def lead(name, pid, engine="acp:hermes", project=root, **more):
        term(name, pid, **{"director.marker": f"director-lead-{pid}", "director.project": str(project)})
        leads[name] = {"project": str(project), "engine": engine, **more}
        (tmp_path / "leads.json").write_text(json.dumps(leads))

    def a_dev(name, pid, engine="codex", cwd=root / ".director/worktrees/orders", project=root):
        term(name, pid, **{"director.role": "dev", "director.engine": engine, "director.project": str(project)})
        terms[name]["cwd"] = str(cwd)

    def ask(named, *above, gateway=(), cwd=root):
        """The answer for a command whose parents are these processes, nearest first."""
        monkeypatch.chdir(cwd)
        monkeypatch.setenv("HC_TERMINAL_ID", named)
        monkeypatch.setattr(dev, "ancestors", lambda: [*((pid, "bash") for pid in above), *CORE])
        monkeypatch.setattr(dev, "gateways", lambda pids: set(gateway) & set(pids))
        return dev.lead_terminal(str(root))

    monkeypatch.setattr(dev, "SETTINGS_DIR", tmp_path)
    monkeypatch.setattr(dev, "get", terms.get)
    monkeypatch.setattr(dev, "list_devs", lambda: [t for t in terms.values() if t["labels"].get("director.role") == "dev"])
    lead("t1h", 10)
    term("t1f", 20)
    return SimpleNamespace(root=root, tmp=tmp_path, terms=terms, leads=leads, term=term, lead=lead, dev=a_dev, ask=ask)


def test_the_gateway_leads_back_to_the_only_lead(place):
    assert place.ask("t1f", 55, 50, 20, gateway=[50]) == "t1h"  # a gateway in a terminal of its own
    assert place.ask("t1f", 55, 50, gateway=[50]) == "t1h"  # one that left it
    assert place.ask("", 55, 50, gateway=[50]) == "t1h"  # started at login: no terminal at all
    assert place.ask("t1f", 55) == place.ask("", 55) == "t1h"  # not recognised, but outside every terminal
    assert place.ask("t1h", 55, 10) == "t1h"  # an added agent that runs its commands itself


def test_a_gateway_started_in_the_terminal_of_another_lead(place):
    place.lead("t5", 60, "claude", place.tmp)
    assert place.ask("t5", 55, 50, 60, gateway=[50]) == "t1h"
    assert place.ask("t5", 55, 60) == "t5"  # that lead itself, at work in this project


def test_two_leads_in_two_spaces_of_one_project(place):
    place.lead("t2h", 11, "acp:openclaw")
    for named, above in (("t1f", (55, 50, 20)), ("t1h", (55, 50, 10)), ("", (55, 50))):
        with pytest.raises(dev.NotTheLead, match="This project has 2 leads"):
            place.ask(named, *above, gateway=[50])
    assert place.ask("t2h", 55, 11) == "t2h"  # without a gateway, each terminal speaks for itself
    place.leads["t2h"]["ended_at"] = 1
    place.lead("t3", 12, project=place.tmp)  # one ended, one in another project
    assert place.ask("t1f", 55, 50, 20, gateway=[50]) == "t1h"
    place.lead("t2h", 11, "claude")
    with pytest.raises(dev.NotTheLead, match="2 leads"):
        place.ask("t1f", 55, 50, 20, gateway=[50])


@pytest.mark.parametrize("gone", ["exited", "shell", "marker", "ended", "project"])
def test_no_lead_to_find(place, gone):
    place.lead("t4", 40, project=place.tmp)
    if gone == "exited":
        del place.terms["t1h"]
    elif gone == "shell":
        place.terms["t1h"]["program"] = {"shell": True}
    elif gone == "marker":
        del place.terms["t1h"]["labels"]["director.marker"]
    elif gone == "ended":
        place.lead("t1h", 10, ended_at=1)
    else:
        place.lead("t1h", 10, project=place.tmp)
    for named in ("t1f", ""):
        with pytest.raises(dev.NotTheLead, match="Director finds no lead of this project"):
            place.ask(named, 55, 50, gateway=[50])
    assert place.ask("", 55) == ""  # a person outside Herdr: a dev without a lead, as before


def test_a_lead_that_needs_no_gateway_is_never_found_by_elimination(place):
    place.lead("t4", 40, project=place.tmp)
    place.lead("t1h", 10, "claude")
    with pytest.raises(dev.NotTheLead):
        place.ask("t1f", 55, 50, 20, gateway=[50])
    assert place.ask("t1h", 55) == "t1h"  # its own command, detached with nohup


@pytest.mark.parametrize("case", ["copy", "below the copy", "gateway in its terminal", "gateway without a terminal", "its variable removed",
                                  "in the main folder"])
def test_a_dev_never_passes_for_the_lead(place, case):
    copy = place.root / ".director/worktrees/orders"
    (copy / "src").mkdir()
    named, above, gateway, cwd = "t1f", (55, 50, 20), [50], place.root
    if case in ("copy", "below the copy"):
        cwd = copy / "src" if "below" in case else copy
    elif case == "in the main folder":
        place.dev("t7", 70, "acp:hermes", place.root)
    else:
        place.dev("t7", 70)
        named, above = {"gateway in its terminal": ("t7", (55, 50, 70)), "gateway without a terminal": ("t7", (55, 50)),
                        "its variable removed": ("", (55, 70))}[case]
        gateway = [] if "variable" in case else [50]
    with pytest.raises(dev.NotTheLead, match="This command comes from a dev"):
        place.ask(named, *above, gateway=gateway, cwd=cwd)
    if case == "gateway in its terminal":
        assert place.ask("t7", 55, 70) == "t7"  # the dev itself: its own terminal, which is no lead


@pytest.mark.parametrize("engine", ["claude", "codex", "agy", None])
def test_nothing_is_looked_up_without_an_added_agent_as_lead(place, monkeypatch, engine):
    place.lead("t1h", 10, engine)
    place.lead("t9", 90, ended_at=1)
    monkeypatch.setattr(dev, "get", lambda term: pytest.fail("asked Herdr"))
    monkeypatch.setattr(dev, "ancestors", lambda: pytest.fail("looked at the processes"))
    for named in ("t1f", "t1h", "t404", ""):
        monkeypatch.setenv("HC_TERMINAL_ID", named)
        assert dev.lead_terminal(str(place.root)) == named


def test_no_guess_when_herdr_does_not_answer(place, monkeypatch):
    def silent(_):
        raise dev.HcFailure("hc get failed")
    monkeypatch.setattr(dev, "get", silent)
    with pytest.raises(dev.NotTheLead, match="Try again"):
        place.ask("t1f", 55, 50, 20, gateway=[50])


def test_the_page_of_director_is_not_a_lead(place, monkeypatch):
    monkeypatch.setattr(dev, "ancestors", lambda: [(50, "herdr")])
    monkeypatch.delenv("HC_TERMINAL_ID", raising=False)
    assert dev.lead_terminal(str(place.root)) == ""


# ---------------------------------------------------------------- real processes

GATEWAY = """import subprocess, sys
sys.exit(subprocess.run(["sh", "-c", sys.argv[-1] + "; exit $?"]).returncode)
"""
HC = """import json, sys
terms = json.load(open(sys.argv[0] + ".json"))
if sys.argv[1] == "ls":
    print(json.dumps({"terminals": list(terms.values())}))
elif sys.argv[1] == "get":
    if sys.argv[2] not in terms: sys.exit(3)
    print(json.dumps(terms[sys.argv[2]]))
else:
    open(sys.argv[0] + ".log", "a").write(json.dumps(sys.argv[1:]) + "\\n")
"""


@pytest.fixture
def real(tmp_path):
    """The commands as an agent runs them. This test is the terminal t1f, where a stand-in for a gateway can run."""
    root, app, tools = (tmp_path / "acme-shop").resolve(), tmp_path / "app", tmp_path / "tools"
    data = app / "data/director"
    for folder in (root, data, tools):
        folder.mkdir(parents=True)
    subprocess.run(["git", "init", "-qb", "main", str(root)], check=True)
    (tools / "hc").write_text(f"#!{sys.executable}\n{HC}")
    (tools / "hc").chmod(0o755)
    (tools / "hermes").write_text(GATEWAY)
    marks = {"director.marker": "director-lead-1", "director.project": str(root)}
    terms = {"t1h": {"address": "t1h", "state": "live", "pid": 1, "cwd": str(root), "labels": marks, "status": {"state": "idle"}},
             "t1f": {"address": "t1f", "state": "live", "pid": os.getpid(), "cwd": str(root), "labels": {}}}
    (tools / "hc.json").write_text(json.dumps(terms))
    (data / "leads.json").write_text(json.dumps({"t1h": {"project": str(root), "engine": "acp:hermes", "started_at": 1}}))
    env = {**os.environ, "HERDR_APP_HOME": str(app), "HC_TERMINAL_ID": "t1f", "PATH": f"{tools}:{os.environ['PATH']}"}

    def run(tool, *args, gateway=True, cwd=root):
        line = subprocess.list2cmdline([sys.executable, str(BIN / tool), *args])
        words = [sys.executable, str(tools / "hermes"), "gateway", "run"] if gateway else [sys.executable, str(tools / "hermes"), "chat"]
        return subprocess.run([*words, line], env=env, cwd=cwd, capture_output=True, text=True, check=False, timeout=60)
    return SimpleNamespace(run=run, root=root, data=data, tools=tools)


def test_the_commands_of_a_lead_behind_a_gateway(real):
    synced = real.run("director-dev", "lead-sync", "--json")
    assert json.loads(synced.stdout)["terminal"] == "t1h" and json.loads(synced.stdout)["known"], synced.stderr
    shown = real.run("director-dev", "start", "orders", "--dry-run", "--engine", "codex")
    assert "director.lead=t1h" in shown.stdout, shown.stderr
    assert real.run("director-ticket", "add", "Orders").returncode == 0
    assert json.loads((real.tools / "hc.log").read_text()) == ["label", "t1h", f"director.project={real.root}"]
    said = real.run("director-chat", "open", "Prices", "--with", "user", "--text", "Which one?", "--json")
    assert said.returncode == 0 and '"lead"' in said.stdout, said.stderr
    asked = real.run("director-restart-lead")
    assert "Restart requested for t1h" in asked.stdout and (real.data / "restart-t1h.json").exists(), asked.stderr


def test_the_same_terminal_without_the_gateway_is_only_itself(real):
    shown = real.run("director-dev", "start", "orders", "--dry-run", "--engine", "codex", gateway=False)
    assert "director.lead=t1f" in shown.stdout, shown.stderr
    assert real.run("director-dev", "lead-sync", gateway=False).returncode == 2
    said = real.run("director-chat", "open", "Prices", "--with", "user", "--text", "Which one?", gateway=False)
    assert said.returncode == 4 and "not the lead or a dev" in said.stderr


def test_a_refusal_is_one_sentence_and_changes_nothing(real):
    copy = real.root / ".director/worktrees/orders"
    copy.mkdir(parents=True)
    for tool, args, code in (("director-dev", ["start", "orders", "--cwd", str(real.root), "--engine", "codex"], 2), ("director-dev", ["lead-sync", "--ack"], 2),
                             ("director-restart-lead", [], 2), ("director-chat", ["open", "x", "--with", "user", "--text", "y"], 4)):
        refused = real.run(tool, *args, cwd=copy)
        assert refused.returncode == code and "This command comes from a dev" in refused.stderr, (tool, refused.stderr)
        assert "Traceback" not in refused.stderr
    assert not (real.tools / "hc.log").exists() and not list(real.data.glob("restart-*"))
    assert json.loads((real.data / "leads.json").read_text())["t1h"].get("acked_at") is None


@pytest.mark.parametrize("words, found", [
    ("python3 /x/bin/hermes gateway run", True), ("/x/python -m hermes_cli.main gateway run --replace", True), ("node /x/openclaw.mjs gateway --port 1", True),
    ("openclaw-gateway", True), ("zsh -c cd gateway && director-dev start", False), ("-bash gateway", False),
    ("claude --resume x", False), ("node /src/gateway/cli.js", False), ("python3 a b c d e gateway", False),
])
def test_what_a_gateway_looks_like(monkeypatch, words, found):
    monkeypatch.setattr(dev.Path, "is_file", lambda self: False)
    monkeypatch.setattr(dev.subprocess, "run", lambda *a, **k: SimpleNamespace(stdout=f"  77 {words}\n"))
    assert dev.gateways([77]) == ({77} if found else set())
    assert dev.gateways([]) == set()
