"""director-dev give: one command makes the ticket, the copy and the brief, and starts the dev. Called again, it makes nothing twice."""
import json
import re
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent / "helpers"))
from tasks import BIN, GOAL, TEST, World, dd  # noqa: E402  pylint: disable=wrong-import-position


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
        if line.strip() and not re.search(r"<(?!0-100>|question>|sha>)", line):
            assert " ".join(line.split()) in brief, line
    for heading in re.findall(r"^([A-Z][a-z]+):", template, re.M):
        assert f"{heading}: " in brief or heading == "Conventions", heading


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
