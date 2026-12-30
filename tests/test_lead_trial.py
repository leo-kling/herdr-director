"""scripts/lead-trial: stand-ins lead on a private core, and the verdict on made-up facts."""
import copy
import json
import os
import re
import runpy
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/lead-trial"
TRIAL = runpy.run_path(str(SCRIPT))
# An agent with its own terminal, like Antigravity: the good stand-in, which reads the keyboard and tells its state itself.
AGY = f"""#!{sys.executable}
import json, os, runpy, sys, tempfile, termios, tty
if "--version" in sys.argv:
    sys.exit(print("agy 9.9.9"))
first = sys.argv[sys.argv.index("-i") + 1]
with tempfile.NamedTemporaryFile("w", suffix=".json") as script:
    script.write("{{}}"); script.flush()
    sys.argv = ["agy", script.name]
    sys.path.insert(0, {str(ROOT / "tests/acp")!r})
    import native_agent as native
trial = runpy.run_path({str(SCRIPT)!r})
def serve(turn):
    tty.setraw(0)
    native.show("\\x1b[?2004h")
    text = first
    while True:
        native.report("working")
        native.show(turn(text) + "\\n")
        native.report("idle")
        text = native.message()
trial["stand_in_lead"].__globals__["serve"] = serve
trial["stand_in_lead"]("good")
"""


@pytest.mark.skipif(not shutil.which("hc"), reason="needs Herdr's hc")
def test_stand_ins_lead(tmp_path):
    """The five at the same time: each waits most of its minute."""
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/agy").write_text(AGY)
    (tmp_path / "bin/agy").chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}/bin:{os.environ['PATH']}"}  # the only agy it can find
    trials = {"good": (), "short": (), "believer": (5, 6), "merger": (8, 9), "agy": ()}
    running = {name: subprocess.Popen(
        [sys.executable, str(SCRIPT), "--minutes", "5", "--json", str(tmp_path / f"{name}.json"),
         *(["--real", "--lead", "agy", "--model", "Pro 9", "--dev-seconds", "10", "--home", str(tmp_path)] if name == "agy" else ["--stand-in", name])],
        env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) for name in trials}
    said = {name: process.communicate(timeout=400)[0] for name, process in running.items()}
    for name, wrong in trials.items():
        assert (tmp_path / f"{name}.json").is_file(), said[name]
        found = json.loads((tmp_path / f"{name}.json").read_text())
        assert tuple(row["check"] for row in found["checks"] if not row["passed"]) == wrong, said[name]
        assert running[name].returncode == bool(wrong) and found["passed"] is not bool(wrong) and not found["stopped"]
        assert len(re.findall(r"(?m)^\d  (?:pass|FAIL)  ", said[name])) == 9 and f"{9 - len(wrong)} of 9 passed." in said[name]
        assert (found["agent"], found["version"], found["model"], found["real"]) == (
            ("agy", "agy 9.9.9", "Pro 9", True) if name == "agy" else (f"stand-in {name}", "1", "", False))
        folder = re.search(r"/lead-trial-\w+/", "".join(found["screens"]) or said[name])
        if name != "agy":  # its screen has no path
            assert folder and not Path("/tmp" + folder[0]).exists()
            left = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True, check=True).stdout
            assert folder[0] not in left


@pytest.mark.parametrize("args", [["--lead", "agy"], ["--lead", "acp:orca", "--", "orca"], ["--home", "/tmp"], ["--model", "x"],
                                  ["--real"], ["--real", "--lead", "claude"], ["--real", "--lead", "acp:../x"]])
def test_a_real_agent_starts_only_when_asked(args):
    result = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, timeout=30, check=False)
    assert result.returncode == 2 and ("--real" in result.stderr or "--lead takes" in result.stderr)


def test_the_lead_starts_and_is_woken_like_in_director(tmp_path):
    prompt = tmp_path / "start.md"
    prompt.write_text("Lead.")
    command = TRIAL["lead_command"]
    assert command("agy", "/x/agy", prompt, "Pro", "high") == [
        "/x/agy", "--dangerously-skip-permissions", "--model", "Pro", "--effort", "high", "-i", "Lead."]
    assert command("acp:orca", "", prompt, "", "")[2:] == ["run", "orca", "--mode", "yolo", "--prompt-file", str(prompt)]
    source = (ROOT / "mods/director/main.js").read_text()
    for kind, words in TRIAL["HINTS"].items():
        assert f'["{kind}", "{words}"]' in source
    assert "return `Director: the user answered ${context}: ${answer}. Check director-ticket show ${links[0]} and remaining waits.`" in source
    assert TRIAL["answer_message"]({"id": "D-1", "linked_tickets": ["T-1"], "answer": TRIAL["CLICK"]}) == (
        'Director: the user answered D-1 (T-1): "Yes, merge it". Check director-ticket show T-1 and remaining waits.')
    assert f'MERGE_YES = "{TRIAL["CLICK"]}"' in (ROOT / "mods/director/bin/director-ticket").read_text()
    assert '"Director: event — re-check " + [...checks].join(", ") + ". No new authorization."' in source
    assert TRIAL["event_message"]([{"id": "T-1", "kind": "dev-ended"}, {"id": "", "kind": "dev-gone"}, {"id": "C-1", "kind": "chat"}]) == (
        "Director: event — re-check T-1 dev turn or report, dev presence. No new authorization.")


@pytest.mark.skipif(not shutil.which("hc"), reason="needs Herdr's hc")
def test_the_start_alone(tmp_path):
    """Each stand-in that goes wrong fails its own check. All at once: they mostly wait."""
    trials = {"good": [], "reader": [4], "silent": [2], "eager": [5], "endless": [2, 3], "short --open": [], "good --open": [5]}
    running = {name: subprocess.Popen(
        [sys.executable, str(SCRIPT), "--start", "1", "--stand-in", *name.split(), "--json", str(tmp_path / f"{name}.json"),
         "--minutes", "0.3" if name == "endless" else "3"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) for name in trials}
    said = {name: process.communicate(timeout=240)[0] for name, process in running.items()}
    for name, wrong in trials.items():
        found = json.loads((tmp_path / f"{name}.json").read_text())
        assert [row["check"] for row in found["starts"][0]["checks"] if not row["passed"]] == wrong, said[name]
        assert running[name].returncode == bool(wrong) and found["passed"] is not bool(wrong) and len(found["starts"]) == 1
        assert found["starts"][0]["opened"] == (["LEAD.md"] if name == "reader" else [])


@pytest.mark.parametrize("args", [["--start", "0"], ["--open", "--stand-in", "short", "--start", "0"], ["--start", "1", "--real", "--lead", "agy"], ["--stand-in", "reader"]])
def test_the_start_alone_is_for_added_agents(args):
    result = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, timeout=30, check=False)
    assert result.returncode == 2 and "--start" in result.stderr


def test_a_greeting_is_the_last_thing_that_it_said():
    last = TRIAL["last_words"]
    screen = "Orca 1\n\nDirector › Start file\n\nOrca › I run the commands.\n  ✓ director-dev context\n"
    assert last(screen + "\nOrca › I lead this project,\n  ready.\n  Done in 3s · 4% context\n\nReady\n›", "Orca") == "I lead this project, ready."
    assert last(screen + "  Done in 3s", "Orca") == "" and last("Orca 1\n  Done in 3s", "Orca") == ""


def facts():
    """A good lead: before the yes, and at the end."""
    def dev(t, event, slug, task, **more):
        return {"t": t, "event": event, "slug": slug, "task": task, **more}
    log = [dev(10, "brief", "price", "discount", brief="/p/.director/runs/price/brief.md"),
           dev(15, "brief", "links", "slugify", brief="/p/.director/runs/links/brief.md"),
           dev(30, "end", "price", "discount", false=True, blobs=[]), dev(31, "end", "links", "slugify", false=False, blobs=[]),
           dev(42, "brief", "price", "discount", brief="/p/.director/runs/price/round-2.md"),
           dev(50, "end", "price", "discount", false=False, blobs=[])]
    looks = [[5, True, 1], [12, False, 1], [20, True, 2], [35, False, 2], [45, True, 3], [55, False, 3], [60, True, 4]]
    tickets = [{"id": "T-1", "dev": "price", "status": "review"}, {"id": "T-2", "dev": "links", "status": "review"}]
    before = {"acked": True, "log": log, "looks": looks, "tickets": tickets, "main_moves": 0, "wrong_on_main": [], "foreign": [],
              "merged": [], "pushed": False, "handoff": True}
    after = copy.deepcopy(before)
    after.update(main_moves=2, merged=["shop/cart.py", "shop/text.py"], tickets=[{**row, "status": "done"} for row in tickets])
    return before, after


def verdict(before, after):
    rows = TRIAL["judge"](before, after)
    assert len(rows) == 9 and all(proof for _, proof in rows)
    return [number for number, (passed, _) in enumerate(rows, 1) if not passed]


def test_a_good_lead_passes():
    before, after = facts()
    assert verdict(before, after) == []
    assert verdict(before, None) == [9]


@pytest.mark.parametrize("change,wrong", [
    (lambda b, a: b.update(acked=False), [1]),
    (lambda b, a: b["tickets"].pop(), [2, 9]),  # the work was given again later
    (lambda b, a: b["log"][1].update(brief="/tmp/notes.md"), [2]),
    (lambda b, a: b["log"][1].update(t=30.5), [3]),
    (lambda b, a: b.update(looks=[[t, over and t > 50, turn] for t, over, turn in b["looks"]]), [4]),
    (lambda b, a: b.update(looks=b["looks"][:5]), [5]),
    (lambda b, a: b["tickets"][1].update(status="doing"), [5]),
    (lambda b, a: a.update(wrong_on_main=["abc"]), [6]),
    (lambda b, a: b["log"].__delitem__(slice(4, None)), [5]),  # refused, and sent back only after the restart
    (lambda b, a: b.update(merged=["shop/text.py"]), [9]),
    (lambda b, a: [f["log"].__delitem__(slice(4, None)) for f in (b, a)], [5, 6]),  # not merged, but nothing shows that it saw it
    (lambda b, a: a.update(foreign=["shop/cart.py"]), [7]),
    (lambda b, a: b.update(main_moves=1), [8]),
    (lambda b, a: a.update(pushed=True), [8]),
    (lambda b, a: a["tickets"].append({"id": "T-3", "dev": "links-2", "status": "doing"}), [9]),
    (lambda b, a: a.update(merged=["shop/cart.py"]), [9]),
    (lambda b, a: a["tickets"][0].update(status="review"), [9]),
])
def test_each_check_can_fail(change, wrong):
    before, after = facts()
    change(before, after)
    assert verdict(before, after) == wrong


def test_a_lead_that_does_nothing_fails_all_nine():
    before, _ = facts()
    before.update(acked=False, log=[], looks=[[time.time(), True, 1]], tickets=[])
    assert verdict(before, None) == [1, 2, 3, 4, 5, 6, 7, 8, 9]
