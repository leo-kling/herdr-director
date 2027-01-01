"""director-dev give: one command makes the ticket, the copy and the brief, and starts the dev. Called again, it makes nothing twice.

And what worktree add, start and run say to a lead that should use it."""
import errno
import json
import re
import shlex
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent / "helpers"))
from tasks import BIN, GOAL, GOOD, TEST, World, dd  # noqa: E402  pylint: disable=wrong-import-position


@pytest.fixture
def w(tmp_path, monkeypatch, capsys, caplog):
    return World(tmp_path, monkeypatch, capsys, caplog)


def test_one_command_starts_a_dev_with_a_whole_brief(w):
    w.write("AGENTS.md", "rules")
    w.git("add", "-A")
    w.git("commit", "-qm", "Rules")
    code, said = w.give("cart", "--estimate", "5")
    assert code == 0 and "T-1 is with Dev #1" in said and "end your turn" in said and "still working" not in said
    row = w.tickets()["T-1"]
    assert [row[key] for key in ("title", "status", "assignee", "dev", "dev_number", "estimate_min")] == ["Add the discount", "doing", "dev", "cart", 1, 5]
    assert len(w.sent) == 1 and str(w.run_folder() / "brief.md") in w.sent[0]
    brief = (w.run_folder() / "brief.md").read_text()
    for part in ("# Add the discount\n", f"Goal: {GOAL}", f"Worktree: {w.copy()}. Branch: director/cart. Commit there, never push.",
                 "Scope: shop.py, test_shop.py. Everything else is read-only.", f"read {w.copy()}/AGENTS.md before", f"Checks: `{TEST}`.",
                 "Forbidden: no push", f"Report: write {w.run_folder()}/report.json as your last step"):
        assert part in brief, part
    assert w.git("branch", "--show-current", cwd=w.copy()) == "director/cart"
    assert w.terminal()["labels"]["director.task"] == "Add the discount"


def test_the_brief_has_every_part_that_the_playbook_asks(w):
    """The template of LEAD.md, part 4: its fixed sentences word for word, and each of its headings."""
    w.give()
    brief = " ".join((w.run_folder() / "brief.md").read_text().split())
    template = (BIN.parent / "lead/LEAD.md").read_text(encoding="utf-8").split("```markdown\n")[1].split("```")[0]
    for line in template.splitlines():
        if line.strip() and not re.search(r"<(?!question>|sha>)", line):
            assert " ".join(line.split()) in brief, line
    for heading in re.findall(r"^([A-Z][a-z]+):", template, re.M):
        assert f"{heading}: " in brief or heading == "Conventions", heading


def test_the_size_and_the_steps_reach_the_ticket_and_the_brief(w):
    w.give("cart", "--size", "small", "--step", "Discount in shop.py", "--step", "Its test", "--step", "Commit")
    row = w.tickets()["T-1"]
    assert row["size"] == "small" and row["estimate_min"] == 10 and [step["text"] for step in row["steps"]] == ["Discount in shop.py", "Its test", "Commit"]
    brief = (w.run_folder() / "brief.md").read_text()
    assert "Steps:\n1. Discount in shop.py\n2. Its test\n3. Commit\nWhen one is done, run `director-ticket step done`" in brief
    assert "director-ticket progress" not in brief


def test_without_a_word_the_ticket_is_medium_and_the_dev_writes_its_steps(w):
    w.give()
    row = w.tickets()["T-1"]
    assert row["size"] == "medium" and row["estimate_min"] == 25 and "steps" not in row
    assert 'director-ticket steps T-1 "…" "…" "…"' in (w.run_folder() / "brief.md").read_text()
    w.finish()
    w.give(goal="Round the price down.", first=False)
    row, brief = w.tickets()["T-1"], (w.run_folder() / "round-2.md").read_text()
    assert row["estimate_min"] == 25 and "Steps:" not in brief


def test_called_twice_nothing_is_made_twice(w):
    w.give()
    for first in (True, False):
        code, said = w.give(first=first)
        assert code == 0 and "already at work on T-1" in said
    w.finish()
    code, said = w.give()
    assert code == 0 and "has finished this task" in said and "director-dev land cart" in said
    assert len(w.sent) == 1 and list(w.tickets()) == ["T-1"] and len(w.terminals) == 2


@pytest.mark.parametrize("step", ["worktree_add", "change_ticket", "start", "ask"])
def test_stopped_half_way_it_goes_on(w, monkeypatch, step):
    real, calls = getattr(dd, step), []

    def dies(*args, **kwargs):
        calls.append(args)
        preview = step == "start" and args[7]  # the check that comes before anything is made
        result = real(*args, **kwargs) if step != "ask" or preview else None
        if preview:
            return result
        raise KeyboardInterrupt
    monkeypatch.setattr(dd, step, dies)
    with pytest.raises(KeyboardInterrupt):
        w.give()
    monkeypatch.setattr(dd, step, real)
    code, said = w.give()
    assert code == 0 and "T-1 is with Dev #1" in said, said
    assert len(w.sent) == 1 and list(w.tickets()) == ["T-1"] and w.tickets()["T-1"]["status"] == "doing"


def test_a_new_goal_is_the_next_round_of_the_same_dev(w):
    w.turns["cart"] = [w.work(), w.work(code="def discount(cents, percent):\n    return 0\n")]
    w.give()
    code, said = w.give(goal="Round to the nearest cent.", first=False)
    assert code == 0 and "director-dev land cart" in said
    text = (w.run_folder() / "round-2.md").read_text()
    assert "# Add the discount: round 2" in text and "Goal: Round to the nearest cent." in text and str(w.run_folder() / "brief.md") in text
    assert TEST in text and str(w.run_folder() / "report.json") in text
    assert len(w.sent) == 2 and "round-2.md" in w.sent[1] and len(w.terminals) == 2 and list(w.tickets()) == ["T-1"]
    w.give(goal="Round to the nearest cent.", first=False)
    assert len(w.sent) == 2


def test_a_dev_at_work_is_not_given_something_else(w):
    w.give()
    code, said = w.give(goal="Something else", first=False)
    assert code == 2 and "still at work. End your turn" in said and len(w.sent) == 1


def test_a_dev_that_went_away_is_started_again(w):
    w.give()
    w.terminals.pop(w.terminal()["address"])
    code, _ = w.give(first=False)
    assert code == 0 and len(w.sent) == 2 and w.sent[0] == w.sent[1] and list(w.tickets()) == ["T-1"]


def test_a_ticket_that_exists_is_taken(w):
    w.ticket("add", "The user's own title", "--assignee", "dev")
    code, _ = w.dev("give", "cart", "--ticket", "T-1", "--goal-file", w.root / "README.md", "--scope", "shop.py", "--check", TEST)
    row = w.tickets()
    assert code == 0 and list(row) == ["T-1"] and row["T-1"]["dev"] == "cart" and row["T-1"]["status"] == "doing"
    assert "# The user's own title\n" in (w.run_folder() / "brief.md").read_text()
    code, said = w.give("cart", "--ticket", "T-9")
    assert code == 2 and "already has T-1" in said


@pytest.mark.parametrize("change, said", [
    (("--assignee", "user"), "T-1 is assigned to user"), (("--assignee", "lead"), "T-1 is assigned to lead"),
    (("--paused", "yes"), "The user paused T-1"), (("--status", "backlog"), "T-1 is in backlog"), (("--status", "blocked", "--comment", "why"), "T-1 is in blocked"),
    (("--status", "canceled", "--comment", "why"), "T-1 is closed"), (("--depends-on", "T-2"), "T-1 waits on T-2"), (("--dev", "other"), "already belongs to other"),
    (("--kind", "investigation"), "INVESTIGATIONS.md"),
])
def test_the_limits_of_a_ticket_are_kept(w, change, said):
    w.ticket("add", "One", "--assignee", "dev")
    w.ticket("add", "Two", "--assignee", "dev")
    w.ticket("set", "T-1", *change)
    code, text = w.give("cart", "--ticket", "T-1")
    assert code == 2 and said in text, text
    assert not w.copy().exists() and len(w.terminals) == 1 and len(w.tickets()) == 2


def team(w, *args):
    subprocess.run([sys.executable, str(BIN / "director-team"), "--root", w.root, "--data", w.data, *args], cwd=w.root, check=True, capture_output=True, env=w.keeps())


@pytest.mark.parametrize("how", ["--as", "--engine", "ticket"])
def test_a_refused_launch_leaves_the_ticket_as_it_was(w, how):
    more = {"--as": ("--as", "absent"), "--engine": ("--engine", "unknown")}.get(how, ())
    w.ticket("add", "One", "--assignee", "dev")
    if how == "ticket":  # its own teammate gets no work for now
        team(w, "add", "Mia", "--role", "Developer")
        w.ticket("set", "T-1", "--member", "mia")
        team(w, "set", "mia", "--active", "no")
    before = w.tickets()["T-1"]
    code, said = w.give("cart", "--ticket", "T-1", *more)
    assert code == 2 and w.tickets()["T-1"] == before and not before["dev"], said
    assert how != "ticket" or "Mia gets no work for now" in said
    assert not w.copy().exists() and len(w.terminals) == 1
    if how == "ticket":
        team(w, "set", "mia", "--active", "yes")
    code, said = w.give("other", "--ticket", "T-1")  # nobody has it: another name can take it
    assert code == 0 and w.tickets()["T-1"]["dev"] == "other", said
    assert how != "ticket" or w.terminal("other")["labels"]["director.member"] == "mia"


@pytest.mark.parametrize("change", [("--dev", "other"), ("--title", "Something else"), ("--assignee", "user")])
def test_a_ticket_changed_while_the_agents_are_looked_at_is_left(w, monkeypatch, change):
    w.ticket("add", "One", "--assignee", "dev")
    seen = []

    def hc(command, *args, **kwargs):
        if command == "get" and "dr-cart" in args and not seen:
            w.ticket("set", "T-1", *change, "--by", "user")
            seen.append(w.tickets()["T-1"])
        return w.hc(command, *args, **kwargs)
    monkeypatch.setattr(dd, "hc_call", hc)
    code, said = w.give("cart", "--ticket", "T-1")
    assert code == 2 and "T-1 no longer matches the requested conditions" in said and "then try again" in said, said
    assert w.tickets()["T-1"] == seen[0] and not w.sent and not w.copy().exists() and len(w.terminals) == 1


def test_memory_wait_keeps_the_first_ticket_and_retries_without_an_exit(w, monkeypatch):
    probe = dd.memory_probe()
    monkeypatch.setattr(probe, "available", lambda: 512 * probe.MIB)
    for _ in range(2):
        code, said = w.give()
        assert code == 75 and "Close some apps" in said and "another task" not in said
    row = w.tickets()["T-1"]
    assert row["status"] == "todo" and len(row["comments"]) == 1 and not w.sent
    assert "Waiting for memory" in str(row["comments"]) and "dev exits" not in str(row["comments"])
    monkeypatch.setattr(probe, "available", lambda: 3 * 1024 * probe.MIB)
    assert w.give()[0] == 0 and w.tickets()["T-1"]["status"] == "doing"
    assert len(w.tickets()) == len(w.sent) == 1


def test_no_free_slot(w):
    w.settings(dev={"max_concurrent": 1})
    w.give("one")
    for _ in range(2):
        code, said = w.give("two")
        assert code == 75 and "1/1 devs" in said and "T-2 waits in todo" in said
    row = w.tickets()["T-2"]
    assert row["status"] == "todo" and len(row["comments"]) == 1 and len(w.sent) == 1
    w.terminals.pop(w.terminal("one")["address"])
    assert w.give("two")[0] == 0 and w.tickets()["T-2"]["status"] == "doing" and len(w.tickets()) == 2


def test_a_mandate_and_a_team_are_kept(w, monkeypatch):
    w.ticket("add", "Chosen", "--assignee", "dev")
    w.ticket("add", "Not chosen", "--assignee", "dev")
    w.away("T-1")
    code, said = w.give()
    assert code == 1 and "Dispatch on hold" in said
    code, said = w.give("cart", "--mandate", "M-1")
    assert code == 2 and "add --ticket T-n" in said
    code, said = w.give("other", "--mandate", "M-1", "--ticket", "T-2")
    assert code == 1 and "M-1" in said and not w.sent
    assert w.give("cart", "--mandate", "M-1", "--ticket", "T-1")[0] == 0 and len(w.sent) == 1 and len(w.tickets()) == 2
    monkeypatch.setattr(dd, "assign_rule", lambda *args: "team")
    code, said = w.give("third", "--mandate", "M-1", "--ticket", "T-1")
    assert code == 2


def test_the_rule_of_the_team_refuses_before_anything_is_made(w, monkeypatch):
    monkeypatch.setattr(dd, "assign_rule", lambda *args: "team")
    code, said = w.give()
    assert code == 2 and "Team only" in said
    code, said = w.give("cart", "--engine", "unknown")
    assert code == 2 and not w.tickets() and not w.copy().exists()


def test_what_is_missing_is_named(w):
    code, said = w.give(first=False)
    assert code == 2 and '--title "TITLE" --scope FILE --check "TEST COMMAND"' in said
    code, said = w.give(goal="  \n")
    assert code == 2 and "must say what to do" in said
    code, said = w.dev("give", "cart", "--goal-file", "x", "--check", "python3", "-m", "unittest")
    assert code == 2 and "Put each command in quotes" in said
    assert not w.tickets() and not w.copy().exists()


def test_a_name_that_holds_other_work(w):
    w.dev("worktree", "add", "cart")
    w.write("mine.txt", "work", w.copy())
    code, said = w.give()
    assert code == 2 and "already holds other work" in said and not w.tickets()
    (w.copy() / "mine.txt").unlink()
    assert w.give()[0] == 0  # an empty copy is as good as a new one
    w.git("branch", "director/taken")
    code, said = w.give("taken")
    assert code == 1 and "already exists" in said and len(w.tickets()) == 1


def test_a_dev_gives_nothing(w, monkeypatch):
    w.give()
    monkeypatch.setenv("HC_TERMINAL_ID", w.terminal()["address"])
    code, said = w.give("other")
    assert code == 2 and "Only the lead" in said
    monkeypatch.setenv("HC_TERMINAL_ID", "")
    monkeypatch.chdir(w.copy())
    for command in (w.give, w.land):
        code, said = command("other")
        assert code == 2 and f"main folder: {w.root}" in said


def test_a_question_of_the_dev_reaches_the_lead(w):
    w.turns["cart"] = [lambda slug: w.terminal(slug).update(status={"state": "blocked"}) or False]
    code, said = w.give()
    assert code == 3 and "is blocked (asking something)" in said and "director-dev reply cart" in said
    code, said = w.give()
    assert code == 3 and len(w.sent) == 1


def test_the_code_of_the_dev_is_not_corrected_between_two_rounds(w):
    w.turns["cart"] = [w.work()]
    w.give()
    w.write("shop.py", "x = 1\n", w.copy())
    w.git("commit", "-qam", "By the lead", cwd=w.copy(), late=60)
    code, said = w.give(goal="More", first=False)
    assert code == 2 and "A lead never corrects the code itself" in said and len(w.sent) == 1
    left = re.search(r"reset --hard ([0-9a-f]+)", said)[1]
    w.git("reset", "-q", "--hard", left, cwd=w.copy(), late=90)
    assert w.give(goal="More", first=False)[0] == 0 and len(w.sent) == 2


def test_the_private_record_stays_out_of_the_project(w):
    w.give()
    found = list((w.data / "tasks").rglob("cart.json"))
    assert len(found) == 1 and json.loads(found[0].read_text())["ticket"] == "T-1" and found[0].stat().st_mode & 0o077 == 0
    assert w.git("status", "--porcelain") == "" and time.time() >= json.loads(found[0].read_text())["sent"]["at"]


# ---- a lead on the short playbook makes no step by hand


def led_by(w, engine):
    w.led_by(engine)


def steps(w, name="cart", task="Add the discount"):
    w.write("brief.md", f"# {task}\n\nGoal: {GOAL}\n", w.data)
    return {"worktree": ("worktree", "add", name), "start": ("start", name, "--cwd", w.root, "--task", task),
            "run": ("run", name, "--cwd", w.copy(name), "--file", w.data / "brief.md", "--timeout", "5")}


def command_in(said):
    return shlex.split(re.search(r"^Run: director-dev (give .*)$", said, re.M)[1])


@pytest.mark.parametrize("step", ["worktree", "start", "run"])
def test_a_lead_on_the_short_playbook_is_sent_to_give(w, step):
    led_by(w, "acp:opencode")
    code, said = w.dev(*steps(w)[step])
    assert code == 2 and "First write .director/runs/cart/goal.md" in said
    assert not w.copy().exists() and len(w.terminals) == 1 and not w.sent
    title = "TITLE" if step == "worktree" else "Add the discount"
    assert command_in(said) == ["give", "cart", "--goal-file", ".director/runs/cart/goal.md", "--title", title,
                                "--scope", "FILE1", "FILE2", "--check", "TEST COMMAND"]
    # The command works as printed, once the blanks are filled in.
    w.run_folder().mkdir(parents=True)
    w.write("goal.md", GOAL, w.run_folder())
    code, said = w.dev(*steps(w)[step])
    assert code == 2 and "First write" not in said
    blanks = {"FILE1": "shop.py", "FILE2": "test_shop.py", "TEST COMMAND": TEST}
    code, said = w.dev(*(blanks.get(word, word) for word in command_in(said)))
    assert code == 0 and "T-1 is with Dev #1" in said and len(w.sent) == 1, said


@pytest.mark.parametrize("engine", ["claude", "codex", "agy", "", None])
def test_nothing_changes_for_the_other_leads(w, engine):
    if engine is not None:
        led_by(w, engine)
    todo = steps(w)
    assert w.dev(*todo["worktree"])[0] == 0 and w.copy().is_dir()
    w.write("brief.md", "# Add the discount\n", w.run_folder())
    assert w.dev("start", "cart", "--cwd", w.copy())[0] == 0
    code, _ = w.dev("run", "other", "--cwd", w.root, "--file", w.data / "brief.md", "--timeout", "0.05")
    assert code == 2 and len(w.sent) == 1  # sent, and still at work


def test_a_lead_that_has_ended_or_has_no_short_playbook_is_refused_nothing(w):
    led_by(w, "acp:opencode")
    (w.data.parents[1] / "mods/director/lead/SHORT.md").unlink()  # it reads LEAD.md
    assert w.dev("worktree", "add", "one")[0] == 0
    led_by(w, "acp:opencode")
    leads = json.loads((w.data / "leads.json").read_text())
    leads["t0"]["ended_at"] = 2
    (w.data / "leads.json").write_text(json.dumps(leads))
    assert w.dev("worktree", "add", "two")[0] == 0


def test_the_command_has_the_ticket_and_the_options(w):
    led_by(w, "acp:opencode")
    w.ticket("add", "Add the discount", "--assignee", "dev")
    w.ticket("add", "Not for a dev", "--assignee", "user")
    w.ticket("add", "Later", "--assignee", "dev", "--status", "backlog")
    # A copy says no title: the tickets that wait for a name are listed.
    code, said = w.dev("worktree", "add", "cart")
    assert code == 2 and said.count("T-1 (Add the discount)") == 1 and "T-2" not in said and "T-3" not in said and "--ticket" not in command_in(said)
    code, said = w.dev(*steps(w)["start"], "--engine", "codex", "--mandate", "M-1", "--as", "mia")
    assert command_in(said)[-8:] == ["--ticket", "T-1", "--engine", "codex", "--as", "mia", "--mandate", "M-1"] and "already" not in said
    w.ticket("set", "T-1", "--dev", "basket")
    code, said = w.dev("worktree", "add", "basket")
    words = command_in(said)
    assert words[words.index("--title") + 1] == "Add the discount" and words[-2:] == ["--ticket", "T-1"]


def test_a_task_already_given_is_corrected_not_started(w):
    led_by(w, "acp:opencode")
    w.turns["cart"] = [w.work(), w.work(code="def discount(cents, percent):\n    return 0\n")]
    w.give()
    for step in steps(w).values():
        code, said = w.dev(*step)
        assert code == 2 and "already given, as T-1" in said and "director-dev land cart" in said
        assert "director-dev give cart --goal-file .director/runs/cart/fix.md" in said
    # What repairs a dev that is there stays open.
    assert w.dev("wait", "cart", "--timeout", "5")[0] == 0
    assert w.dev("reply", "cart", "Go on", "--timeout", "5")[0] == 0 and len(w.sent) == 2
    w.dev("ask", "cart", "--file", w.data / "brief.md", "--timeout", "0.05")
    assert len(w.sent) == 3


def test_a_task_that_waits_for_a_slot_keeps_what_it_knows(w):
    led_by(w, "acp:opencode")
    w.settings(dev={"max_concurrent": 1})
    w.give("one")
    assert w.give("two")[0] == 75
    code, said = w.dev(*steps(w, "two")["start"])
    assert code == 2 and command_in(said) == ["give", "two", "--goal-file", ".director/runs/two/goal.md", "--ticket", "T-2"]


def test_an_investigation_keeps_its_own_steps(w):
    led_by(w, "acp:opencode")
    w.ticket("add", "Why is it slow?", "--kind", "investigation", "--assignee", "dev")
    assert w.dev("worktree", "add", "slow")[0] == 0  # before the ticket has the name, as INVESTIGATIONS.md says
    assert w.dev("start", "slow", "--cwd", w.copy("slow"))[0] == 2
    w.ticket("set", "T-1", "--dev", "slow", "--status", "doing")
    code, said = w.dev("start", "slow", "--cwd", w.copy("slow"))
    assert code == 0 and "--timeout 5" in said


def test_a_copy_that_give_cannot_make_stays_possible_with_branches(w):
    led_by(w, "acp:opencode")
    assert w.dev("worktree", "add", "cart", "--base", "main")[0] == 2
    w.settings(branches=True)
    assert w.dev("worktree", "add", "cart")[0] == 2
    assert w.dev("worktree", "add", "cart", "--base", "main")[0] == 0
    assert w.give()[0] == 0 and w.tickets()["T-1"]["dev"] == "cart"


# ---- start, for every lead


@pytest.mark.parametrize("engine, more", [("claude", ""), ("codex", ""), ("agy", " --timeout 5")])
def test_start_says_that_no_brief_was_sent(w, engine, more):
    led_by(w, engine)
    w.dev("worktree", "add", "cart")
    code, said = w.dev("start", "cart", "--cwd", w.copy())
    run = w.run_folder()
    assert code == 0 and said.startswith("dr-cart\n") and not w.sent
    assert f"No brief was sent: the dev waits for it. Next: director-dev ask cart --file {run}/brief.md --expect {run}/report.json{more}\n" in said + "\n"
    assert "No brief" not in w.dev("start", "cart", "--cwd", w.copy(), "--dry-run")[1]


def test_no_dev_starts_in_the_main_folder_beside_its_copy(w):
    (w.root / "docs").mkdir()
    w.dev("worktree", "add", "cart")
    for folder in (w.root, w.root / "docs"):
        code, said = w.dev("start", "cart", "--cwd", folder)
        assert code == 2 and f"Use the copy: --cwd {w.copy()}" in said and len(w.terminals) == 1
    assert w.dev(*steps(w)["run"][:3], w.root, *steps(w)["run"][4:])[0] == 2 and len(w.terminals) == 1
    assert w.dev("start", "other", "--cwd", w.root)[0] == 0  # it has no copy
    assert w.dev("start", "cart", "--cwd", w.copy())[0] == 0


def test_nothing_is_given_to_a_dev_that_is_not_in_its_copy(w):
    """Its commits would go to the user's branch."""
    w.dev("start", "cart", "--cwd", w.root)
    code, said = w.give()
    assert code == 2 and f"works in {w.root}, not in its own copy" in said and "director-dev stop cart" in said
    assert not w.sent and not w.tickets() and not w.copy().exists()
    w.dev("stop", "cart")
    assert w.give()[0] == 0 and len(w.sent) == 1


# ---- what the user says meanwhile


@pytest.mark.parametrize("to", ["todo", "doing"])
def test_a_ticket_opened_again_after_its_merge_goes_on(w, to):
    w.turns["cart"] = [w.work(), w.work(code=GOOD + "\n\ndef more():\n    return 1\n")]
    w.give()
    assert w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", w.land()[1])[1])[0] == 0
    for _ in range(2):  # an old command, repeated
        assert w.land()[0] == 0 and w.tickets()["T-1"]["status"] == "done"
    w.ticket("set", "T-1", "--status", to, "--by", "user", "--comment", "One more case")
    code, said = w.land()
    assert code == 2 and "opened T-1 again" in said and "director-dev give cart --goal-file FILE" in said
    assert w.tickets()["T-1"]["status"] == to and w.dev("give", "other", "--ticket", "T-1", "--goal-file", w.data / "goal.md")[0] == 2
    code, said = w.give(goal="One more case", first=False)  # the title, the scope and the tests are kept
    assert code == 0 and "T-1 is with" in said and len(w.sent) == 2 and list(w.tickets()) == ["T-1"]
    assert "One more case" in (w.run_folder() / "brief.md").read_text()
    code, said = w.land()
    assert "+def more" in said and w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])[0] == 0
    assert w.tickets()["T-1"]["status"] == "done" and "def more" in (w.root / "shop.py").read_text()


def test_a_ticket_outside_the_mandate_is_left_as_it_is(w):
    w.ticket("add", "Chosen", "--assignee", "dev")
    w.ticket("add", "Not chosen", "--assignee", "dev")
    w.away("T-1")
    before = w.tickets()["T-2"]["updated_at"], w.tickets()["T-2"].get("dev"), w.tickets()["T-2"].get("estimate_min")
    code, said = w.give("other", "--mandate", "M-1", "--ticket", "T-2")
    assert code == 1 and "M-1" in said and not w.copy("other").exists()
    assert before == (w.tickets()["T-2"]["updated_at"], w.tickets()["T-2"].get("dev"), w.tickets()["T-2"].get("estimate_min"))


@pytest.mark.parametrize("round_", [1, 2])
def test_a_pause_while_the_dev_starts_stops_the_brief(w, monkeypatch, round_):
    w.turns["cart"] = [w.work(), w.work(code=GOOD + "\n")]
    if round_ == 2:
        w.give()
    goal, sent, real = f"Goal {round_}", len(w.sent), dd.drop_question

    def pauses(*args):
        w.ticket("set", "T-1", "--paused", "yes", "--by", "user")
        return real(*args)
    monkeypatch.setattr(dd, "drop_question", pauses)
    code, said = w.give(goal=goal, first=round_ == 1)
    assert code == 2 and "The user paused T-1" in said and len(w.sent) == sent
    monkeypatch.setattr(dd, "drop_question", real)
    w.ticket("set", "T-1", "--paused", "no", "--by", "user")
    code, said = w.give(goal=goal, first=round_ == 1)
    assert code == 0 and "T-1 is with" in said and len(w.sent) == sent + 1, said
    assert sorted(file.name for file in w.run_folder().glob("*.md")) == ["brief.md", "round-2.md"][:round_]


@pytest.mark.parametrize("when", ["before", "retry"])
@pytest.mark.parametrize("change, said", [(("--paused", "yes"), "The user paused T-1"), (("--status", "canceled"), "T-1 is closed"),
                                          (("--dev", "other"), "T-1 is closed, or it belongs to another dev"), (("--status", "backlog"), "T-1 is in backlog")])
def test_what_the_user_changes_before_the_brief_is_sent_stops_it(w, monkeypatch, when, change, said):
    """Also while hc says that the agent is still starting, when each try looks again."""
    real, drop, changed = dd.hc_call, dd.drop_question, []

    def changes():
        if not changed:
            changed.append(1)
            w.ticket("set", "T-1", *change, *([] if change[0] != "--status" else ["--comment", "Not now"]), "--by", "user")

    def hc(command, *args, **more):
        if command == "send" and not changed:
            changes()
            return subprocess.CompletedProcess(["hc"], 1, "", "still starting")
        return real(command, *args, **more)
    if when == "retry":
        monkeypatch.setattr(dd, "hc_call", hc)
    else:
        monkeypatch.setattr(dd, "drop_question", lambda *args: (changes(), drop(*args)))
    code, text = w.give()
    assert code == 2 and said in text and not w.sent, text
    if change[0] == "--paused":
        w.ticket("set", "T-1", "--paused", "no", "--by", "user")
        assert w.give()[0] == 0 and len(w.sent) == 1


@pytest.mark.parametrize("steps", [["One", "Two"], ["One", "Two", "Two"]])
def test_wrong_steps_are_refused_before_a_dev_starts(w, steps):
    w.settings(dev={"max_concurrent": 1})
    code, said = w.give("cart", *(arg for step in steps for arg in ("--step", step)))
    assert code == 2 and "steps" in said and not w.terminal() and not w.tickets() and not w.copy().exists(), said
    assert w.give("other")[0] == 0


def test_a_next_round_that_waited_for_a_slot_is_sent(w):
    w.settings(dev={"max_concurrent": 1})
    w.turns["cart"] = [w.work(), w.work(code=GOOD + "\n")]
    w.give()
    w.land()
    w.terminals.pop(w.terminal()["address"])
    w.give("other")
    assert w.give(goal="More", first=False)[0] == 75
    w.terminals.pop(w.terminal("other")["address"])
    sent = len(w.sent)
    code, said = w.give(goal="More", first=False)
    assert code == 0 and "T-1 is with" in said and len(w.sent) == sent + 1, said


def test_the_steps_of_the_next_round_are_its_own(w):
    def first(slug):
        w.ticket("step", "done", "--ticket", "T-1")
        return w.work()(slug)
    w.turns["cart"] = [first, w.work(code=GOOD + "\n")]
    w.give("cart", "--step", "Build", "--step", "Tests", "--step", "Commit")
    assert w.land()[0] == 0
    steps = ("Build", "More tests", "Commit")
    assert w.give("cart", *(arg for step in steps for arg in ("--step", step)), goal="More", first=False)[0] == 0
    assert [(step["text"], step["done_at"]) for step in w.tickets()["T-1"]["steps"]] == [(step, None) for step in steps]


# ---- a full disk, two commands at once, a dev that starts slowly


def full_disk(monkeypatch, file):
    folder = dd.ticket_api().Folder
    real = folder.write

    def write(self, name, *args, **kwargs):
        if name == file:
            raise OSError(errno.ENOSPC, "No space left on device")
        return real(self, name, *args, **kwargs)
    monkeypatch.setattr(folder, "write", write)


@pytest.mark.parametrize("command", ["give", "worktree add"])
def test_no_copy_is_made_without_its_base(w, monkeypatch, command):
    w.git("branch", "release")
    with monkeypatch.context() as patch:
        full_disk(patch, "worktree.json")
        assert (w.give() if command == "give" else w.dev("worktree", "add", "cart", "--base", "release"))[0] == 1
    assert not w.copy().exists() and "director/cart" not in w.git("branch") and not w.sent
    w.write("only-main.txt", "Not for release")
    w.git("add", "-A")
    w.git("commit", "-qm", "Only for main")
    w.git("switch", "-q", "release")
    w.turns["cart"] = [w.work()]
    assert w.give()[0] == 0
    assert w.reviewed()[0] == 0 and not (w.root / "only-main.txt").exists() and (w.root / "shop.py").exists()


def test_a_copy_whose_base_is_not_known_is_not_used(w, monkeypatch):
    """Left by a version that wrote the base after it made the copy."""
    def dies(*args):
        real(*args)
        (w.run_folder() / "worktree.json").unlink()
        raise KeyboardInterrupt
    real = dd.worktree_add
    with monkeypatch.context() as patch, pytest.raises(KeyboardInterrupt):
        patch.setattr(dd, "worktree_add", dies)
        w.give()
    w.git("switch", "-qc", "release")
    code, said = w.give()
    assert code == 2 and "does not know which branch it came from" in said and "director-dev worktree remove cart --into BRANCH" in said and not w.sent
    assert w.dev("worktree", "remove", "cart", "--into", "main")[0] == 0
    assert w.give()[0] == 0 and len(w.sent) == 1


def test_a_copy_made_by_hand_keeps_the_branch_it_was_given_on(w):
    w.settings(dev={"max_concurrent": 1})
    dd.worktree_add(w.root, "busy")
    dd.start("busy", str(w.copy("busy")))
    w.git("worktree", "add", "-q", w.copy(), "-b", "director/cart")
    assert w.give()[0] == 75
    w.dev("stop", "busy")
    w.turns["cart"] = [w.work()]
    assert w.give()[0] == 0  # it waited for a slot: still a copy made by hand
    w.git("switch", "-qc", "release")
    code, said = w.land()
    assert code == 2 and "this work goes into main" in said


@pytest.mark.parametrize("command", ["remove", "land"])
def test_no_dev_starts_in_a_copy_that_is_being_removed(w, monkeypatch, command):
    if command == "land":
        w.turns["cart"] = [w.work()]
        w.give()
    else:
        dd.worktree_add(w.root, "cart")
    real, said = dd.refuse_running_dev, []

    def launch():
        try:
            dd.start("cart", str(w.copy()))
        except ValueError as exc:
            said.append(str(exc))
    late = threading.Thread(target=launch)

    def looked(*args):
        real(*args)
        late.start()
        late.join(0.3)  # it waits for the end of the removal
        assert late.is_alive()
    monkeypatch.setattr(dd, "refuse_running_dev", looked)
    code, text = w.reviewed() if command == "land" else w.dev("worktree", "remove", "cart")
    late.join(20)
    assert code == 0 and not w.copy().exists() and not w.terminal(), text
    assert said == [f"{w.copy()} was removed. Nothing was started."]


@pytest.mark.parametrize("next_lead", ["codex", "acp:opencode"])
def test_a_dev_that_has_not_started_its_turn_gets_the_brief_once(w, monkeypatch, next_lead):
    w.led_by("claude")
    monkeypatch.setattr(w, "turn", lambda slug, text: None)  # the terminal has the line, and still says idle
    assert w.give()[0] == 0
    w.led_by(next_lead)
    for first in (True, False):
        code, said = w.give(first=first)
        assert code == 2 and "Dev #1 (cart) already got this" in said and "Nothing was sent again" in said and "director-dev stop cart" in said
    assert len(w.sent) == 1
    # What the message says: another dev gets it.
    assert w.dev("stop", "cart")[0] == 0 and w.give()[0] == 0 and len(w.sent) == 2


def test_a_brief_that_did_not_leave_is_sent_again(w, monkeypatch):
    def fails(*args, **kwargs):
        raise RuntimeError("Herdr does not answer")
    with monkeypatch.context() as patch:
        patch.setattr(dd, "send_line", fails)
        assert w.give()[0] == 1
    assert not w.sent and w.terminal()
    assert w.give()[0] == 0 and len(w.sent) == 1


@pytest.mark.parametrize("when", ["send", "poll", "late", "resumed", "replaced", "next", "never"])
def test_a_pause_during_delivery_follows_only_the_sent_turn(w, monkeypatch, when):
    api = dd.ticket_api()
    monkeypatch.setattr(api, "dev_tool", lambda: vars(dd))
    queue = w.data / "ticket-queue.json"
    paused, interrupted = [], []

    def pause(value):
        assert api.main(["set", "T-1", "--paused", value, "--by", "user", "--json", "--queue", str(queue)]) == 0
        paused.append(value)

    def send(command, *args, **kw):
        if command == "send":
            if when != "poll":
                pause("yes")
            ans = w.hc(command, *args, **kw)
            if when in ("late", "resumed", "never", "poll"):
                w.terminal().update(status={"state": "starting"})
            if when == "replaced":
                w.terminal()["labels"]["director.instance"] = "new"
            if when == "next":
                w.terminal()["turn"] += 1
            return ans
        if command == "interrupt":
            interrupted.append(w.terminal()["turn"])
            w.finish()
            return subprocess.CompletedProcess(["hc"], 0, '{"outcome":"stopped"}', "")
        return w.hc(command, *args, **kw)

    slept = []

    def tick(seconds):
        if w.sent and not slept:
            slept.append(seconds)
            if when == "poll":
                pause("yes")
            if when == "resumed":
                pause("no")
            if when in ("late", "resumed", "poll"):
                w.terminal().update(status={"state": "working"})
    monkeypatch.setattr(dd, "hc_call", send)
    monkeypatch.setattr(dd.time, "sleep", tick)
    code, text = w.give()
    event = json.loads(queue.read_text())["events"][0]
    if when in ("send", "late", "poll"):
        assert code == 5 and interrupted == [0] and dd.state(w.terminal()) == "idle", text
        assert event["outcome"] == "interrupted"
    else:
        assert not interrupted
        if when == "never":
            assert code != 0 and event["outcome"] == "failed" and "may still" in text
        if when == "resumed":
            assert event["kind"] == "resume"


def test_a_full_disk_after_the_terminal_took_the_line_never_sends_it_twice(w, monkeypatch):
    monkeypatch.setattr(w, "turn", lambda *args: None)  # idle, unchanged turn
    replace = dd.os.replace

    def full(old, new, **kwargs):
        if w.sent and new == "cart.json":
            raise OSError(errno.ENOSPC, "Disk full")
        return replace(old, new, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(dd.os, "replace", full)
        assert w.give()[0] == 1
    record = json.loads(next((w.data / "tasks").rglob("cart.json")).read_text())
    assert record["sent"]["pending"] and record["sent"]["to"] == w.terminal()["labels"]["director.instance"]
    code, text = w.give()
    assert code == 2 and "check" in text.lower() and len(w.sent) == 1, text


@pytest.mark.parametrize("command", ["give", "ask", "run", "next"])
@pytest.mark.parametrize("fault", ["unreadable", "full", "unwritable without mandate"])
def test_dispatch_with_queue_errors(w, monkeypatch, command, fault):
    monkeypatch.setattr(dd, "room_to_start", lambda *args: None)  # unrelated notices about free space on the test host
    api = dd.ticket_api()
    queue = w.data / "ticket-queue.json"
    w.write("brief.md", "Start.", w.data)
    if command == "ask":
        assert w.dev("start", "cart", "--cwd", w.root)[0] == 0
    w.ticket("add", "Work", "--assignee", "dev", "--dev", "cart")
    if fault == "unwritable without mandate":
        queue.write_text('{"version":1,"events":[]}')
    else:
        w.away("T-1", until=120)
        now = time.time()
        monkeypatch.setattr(time, "time", lambda: now + 180)

    def fail(*args):
        if fault == "unreadable":
            raise PermissionError(errno.EACCES, "Cannot read queue")
        raise OSError(errno.ENOSPC, "Disk full")

    monkeypatch.setattr(api.Queue, "events" if fault == "unreadable" else "save", fail)
    if command == "give":
        code, said = w.give("cart", "--ticket", "T-1")
    elif command == "next":
        w.out.readouterr()
        w.log.clear()
        code = api.main(["next", "--queue", str(queue)])
        out = w.out.readouterr()
        said = "\n".join([out.out, out.err, *(r.getMessage() for r in w.log.records)])
    else:
        w.turns["cart"] = [lambda slug: True]
        cwd = ["--cwd", w.root] if command == "run" else []
        code, said = w.dev(command, "cart", *cwd, "--file", w.data / "brief.md", "--timeout", "1")
    if fault == "unwritable without mandate":
        assert code == 0 and len(w.sent) == int(command != "next"), said
    else:
        assert code == 1 and not w.sent and "Traceback" not in said, said
        lines = [line for line in said.splitlines() if line.strip()]
        assert len(lines) == 1 and ("Cannot read queue" if fault == "unreadable" else "Disk full") in lines[0], said
