"""A lead on the short playbook: it merges only after a click on the Board, and failing tests go back to the dev by themselves."""
import json
import os
import re
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent / "helpers"))
from tasks import GOOD, TEST, WRONG, World, dd  # noqa: E402  pylint: disable=wrong-import-position

YES, NO = "--option=Yes, merge it", "--option=Not yet"


@pytest.fixture
def w(tmp_path, monkeypatch, capsys, caplog):
    world = World(tmp_path, monkeypatch, capsys, caplog)
    world.turns["cart"] = [world.work()]
    world.led_by("acp:opencode")
    return world


def asked(w, slug="cart"):
    """The work is shown, and the question is on the Board. The hash."""
    code, said = w.land(slug)
    assert code == 0 and "Nothing is merged yet" in said and "It asks the user on the Board, it does not merge yet" in said, said
    seen = re.search(r"--reviewed ([0-9a-f]{10})", said)[1]
    code, said = w.land(slug, "--reviewed", seen)
    assert code == 0 and "Ask nothing more, end your turn" in said and len([line for line in said.splitlines() if line and "read an older playbook" not in line]) == 1, said
    return seen


def untouched(w, before):
    return w.git("rev-parse", "main") == before and w.tickets()["T-1"]["status"] != "done"


@pytest.mark.parametrize("again", ["plain", "same hash"])
def test_it_merges_only_after_the_click(w, again):
    before = w.git("rev-parse", "main")
    w.give()
    seen = asked(w)
    question, = w.questions()
    assert question["question"] == "Merge Add the discount into main?" and question["linked_tickets"] == ["T-1"] and question["status"] == "open"
    assert "python3 -m unittest -q" in question["why"] and "shop.py" in question["why"] and w.tickets()["T-1"]["status"] == "review"
    for args in ((), ("--reviewed", seen), ()):
        code, said = w.land("cart", *args)
        assert code == 0 and "T-1 waits for the user's yes: D-1 on the Board" in said and "end your turn" in said
    assert len(w.questions()) == 1 and untouched(w, before)
    assert w.board("answer", YES).returncode == 0
    code, said = w.land("cart", *(("--reviewed", seen) if again == "same hash" else ()))
    assert code == 0 and "cart is merged into main" in said and w.tickets()["T-1"]["status"] == "done" and (w.root / "shop.py").read_text() == GOOD


def test_no_command_of_the_lead_gives_the_yes(w):
    before = w.git("rev-parse", "main")
    w.give()
    seen = asked(w)
    for action, args in (("answer", [YES]), ("answer", ["--text", "yes"])):
        result = w.board(action, *args, page=False)
        assert result.returncode == 4 and "Only the user can answer D-1, on the Board" in result.stderr and "end your turn" in result.stderr
    result = w.board("answer", YES, page=False)
    assert result.returncode == 4
    for args in (["take", "D-1", "--revision", "1", "--category", "integration", "--integration", "merge"], ["answer", "D-1", "--revision", "1", YES]):
        with pytest.raises(Exception) as refused:
            w.ticket("decide", *args)
        assert refused.value.returncode == 4
    assert w.questions()[0]["status"] == "open"
    # Its own hand in the checkout is not a click either: a yes there is asked again.
    path = w.root / ".director/tickets.json"
    data = json.loads(path.read_text())
    data["tickets"][0]["decisions"][0].update(status="answered", answer="Yes, merge it", answered_at="2026-01-01T00:00:00Z", revision=2)
    path.write_text(json.dumps(data))
    assert "Nothing is merged yet" in w.land()[1]
    assert "Ask nothing more" in w.land("cart", "--reviewed", seen)[1] and untouched(w, before)


def test_a_yes_is_for_one_code_only(w):
    w.turns["cart"].append(w.work(code=GOOD + "\n\ndef more():\n    return 1\n"))
    before = w.git("rev-parse", "main")
    w.give()
    seen = asked(w)
    assert w.board("answer", YES).returncode == 0
    w.give(goal="One more thing", first=False)
    code, said = w.land()
    assert code == 0 and "+def more" in said and "Nothing is merged yet" in said and untouched(w, before)
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 2 and f"{seen} is not the code to land now" in said
    asked(w)
    assert [d["status"] for d in w.questions()] == ["answered", "open"] and untouched(w, before)
    assert w.board("answer", YES).returncode == 0
    assert "is merged into main" in w.land()[1]


def test_a_new_round_takes_the_question_away(w):
    w.turns["cart"].append(w.work(code=GOOD + "\n\ndef more():\n    return 1\n"))
    w.give()
    asked(w)
    w.give(goal="One more thing", first=False)
    assert [d["status"] for d in w.questions()] == ["dropped"]


def test_a_no_asks_for_new_work_or_another_question(w):
    before = w.git("rev-parse", "main")
    w.give()
    seen = asked(w)
    assert w.board("answer", NO, "--text=Round it up").returncode == 0
    code, said = w.land()
    assert code == 2 and "Not yet · Round it up" in said and "director-dev give cart --goal-file FILE" in said and untouched(w, before)
    assert "Ask nothing more" in w.land("cart", "--reviewed", seen)[1]
    assert [d["status"] for d in w.questions()] == ["answered", "open"] and untouched(w, before)


@pytest.mark.parametrize("engine", ["codex", "claude", "acp:hermes"])
def test_a_refusal_holds_for_the_next_lead(w, engine):
    before = w.git("rev-parse", "main")
    w.give()
    seen = asked(w)
    assert w.board("answer", NO, "--text=Round it up").returncode == 0
    w.led_by(engine)
    code, said = w.land()
    assert code == 2 and "Not yet · Round it up" in said and untouched(w, before)
    assert "Ask nothing more" in w.land("cart", "--reviewed", seen)[1] and untouched(w, before)
    for args in ((), ("--reviewed", seen)):
        assert "waits for the user's yes: D-2" in w.land("cart", *args)[1] and untouched(w, before)
    assert w.board("drop").returncode == 0  # no answer: the first one still holds
    assert "It asks the user on the Board" in w.land()[1]
    w.land("cart", "--reviewed", seen)
    assert w.board("answer", YES).returncode == 0
    assert "is merged into main" in w.land()[1] and w.tickets()["T-1"]["status"] == "done"


def test_a_refusal_outlives_another_test_command_and_an_empty_round(w):
    before = w.git("rev-parse", "main")
    w.turns["cart"].append(lambda slug: True)  # the dev changes nothing
    w.give()
    seen = asked(w)
    w.board("answer", NO)
    w.land("cart", "--check", "true")
    w.led_by("codex")
    assert "Ask nothing more" in w.land("cart", "--reviewed", seen)[1] and untouched(w, before)
    w.give(goal="Round it up", first=False)
    assert "Ask nothing more" in w.land("cart", "--reviewed", seen)[1] and untouched(w, before)


def test_new_code_lifts_a_refusal(w):
    w.turns["cart"].append(w.work(code=GOOD + "\n\ndef more():\n    return 1\n"))
    w.give()
    asked(w)
    w.board("answer", NO)
    w.led_by("codex")
    w.give(goal="Add more", first=False)
    assert "is merged into main" in w.reviewed()[1] and len(w.questions()) == 1


def test_a_dropped_question_is_no_yes(w):
    before = w.git("rev-parse", "main")
    w.give()
    asked(w)
    assert w.board("drop").returncode == 0
    code, said = w.land()
    assert code == 0 and "Nothing is merged yet" in said and untouched(w, before)


def test_during_an_absence_the_question_waits(w):
    w.ticket("add", "Add the discount", "--assignee", "dev")
    mandate = w.away("T-1")["id"]
    w.give("cart", "--ticket", "T-1", "--mandate", mandate)
    _, said = w.land("cart", "--mandate", mandate)
    seen = re.search(r"--reviewed ([0-9a-f]{10})", said)[1]
    assert "Ask nothing more" in w.land("cart", "--reviewed", seen, "--mandate", mandate)[1]
    assert "waits for the user's yes" in w.land("cart", "--mandate", mandate)[1] and w.questions()[0]["status"] == "open"


def test_with_branches_nothing_is_asked(w):
    w.settings(branches=True)
    w.give()
    code, said = w.reviewed()
    assert code == 0 and "ready on the branch feat/t-1-cart" in said and not w.questions()


@pytest.mark.parametrize("engine", ["claude", "codex", "agy"])
def test_the_other_leads_merge_as_before(w, engine):
    w.led_by(engine)
    w.turns["cart"] = [w.work(code=WRONG), w.work()]
    w.give()
    code, said = w.land()
    assert code == 2 and "This fails in the copy of cart" in said and "director-dev give cart --goal-file FILE" in said and len(w.sent) == 1
    w.give(goal="The price is wrong.", first=False)
    assert "is merged into main" in w.reviewed()[1] and not w.questions()


# ---- failing tests


def test_failing_tests_go_back_to_the_dev_twice(w):
    before = w.git("rev-parse", "main")
    w.turns["cart"] = [w.work(code=WRONG + "# 1\n"), w.work(code=WRONG + "# 2\n"), w.work(code=WRONG + "# 3\n"), w.work()]
    w.give()
    for number in (1, 2):
        code, said = w.land()
        assert code == 0 and f"correction {number} of 2" in said and "T-1 stays in doing. End your turn" in said and "Give the next task" not in said, said
        assert len(w.sent) == number + 1 and w.tickets()["T-1"]["status"] in ("doing", "review")
        assert "990 != 900" in (w.run_folder() / f"round-{number + 1}.md").read_text()
    code, said = w.land()
    assert code == 2 and "still fail after 2 corrections" in said and "Tell the user what fails" in said and "990 != 900" in said and len(w.sent) == 3
    assert 'director-dev land cart --check "TEST COMMAND"' in said
    assert "Tell the user" in w.ticket("list") and untouched(w, before)
    w.give(goal="The user says: divide by 100.", first=False)
    assert "Nothing is merged yet" in w.land()[1]


@pytest.mark.parametrize("command", ["land", "give"])
def test_a_wrong_test_command_can_be_replaced(w, command):
    """Seen in a real run: the command tested nothing, the lead found the right one, and Director went on with the first."""
    w.turns["cart"] = [w.work(GOOD + f"# {number}\n") for number in range(4)]
    w.give("cart", "--title", "Add the discount", "--scope", "shop.py", "--check", "python3 -m unittest test_nowhere", first=False)
    assert [w.land()[0] for _ in range(3)] == [0, 0, 2]
    sent, right = len(w.sent), ("--check", "python3 -m unittest -q")
    if command == "land":
        assert "Nothing is merged yet" in w.land("cart", *right)[1]
    else:
        assert "Next: director-dev land cart" in w.give("cart", *right, goal=(w.run_folder() / "tests-2.md").read_text(), first=False)[1]
    asked(w)
    why = w.questions()[0]["why"]
    assert "copy: python3 -m unittest -q. The lead replaced its first test command: python3 -m unittest test_nowhere." in why
    assert len(w.sent) == sent and "waits for the user's yes" in w.ticket("list")
    w.board("answer", YES)
    before = w.git("rev-parse", "main")
    assert "Nothing is merged yet" in w.land("cart", "--check", "true")[1] and w.git("rev-parse", "main") == before  # the yes named the other command


# ---- a check added by the lead before this one


OPEN = "! grep -q Closed README.md"


@pytest.fixture
def taken_over(w, monkeypatch):
    """A lead on the full playbook added a check. It passes in the copy and fails on main. Then the short lead comes, at this point."""
    def until(point):
        w.led_by("codex")
        w.turns["cart"] = [w.work(), w.work(GOOD + "# 2\n")]
        w.give()
        w.write("README.md", "Closed\n")
        w.git("commit", "-qam", "Change")
        _, said = w.land("cart", "--check", OPEN)
        seen = re.search(r"--reviewed ([0-9a-f]{10})", said)[1]
        if point == "merged":
            def dies(*_):
                raise SystemExit(143)
            with monkeypatch.context() as patch:
                patch.setattr(dd, "failed_check", dies)
                assert w.land("cart", "--reviewed", seen)[0] == 143
            assert w.git("merge-base", "main", "director/cart") == w.git("rev-parse", "director/cart")
        w.led_by("acp:opencode")
    return until


@pytest.mark.parametrize("point", ["reviewed", "merged"])
def test_the_next_lead_keeps_an_added_check(w, taken_over, point):
    taken_over(point)
    before = w.git("rev-parse", "main^" if point == "merged" else "main")
    if point == "reviewed":
        asked(w)
        assert OPEN in w.questions()[0]["why"]
        w.board("answer", YES)
    code, said = w.land()
    assert code == 0 and "correction 1 of 2" in said and w.tickets()["T-1"]["status"] != "done"
    assert point == "merged" or w.git("rev-parse", "main") == before
    assert OPEN in (w.run_folder() / "round-2.md").read_text()  # Director sent it back: nobody dropped the check
    assert OPEN in w.land()[1]


@pytest.mark.parametrize("command", ["land", "give"])
def test_the_next_lead_drops_an_added_check_on_purpose(w, taken_over, command):
    taken_over("reviewed")
    if command == "land":
        w.land("cart", "--check", TEST)
    else:
        w.give("cart", "--check", TEST, first=False)
    asked(w)
    why = w.questions()[0]["why"]
    assert f"copy: {TEST}. The lead replaced its first test command: {TEST}, {OPEN}." in why
    w.board("answer", YES)
    assert "is merged into main" in w.land()[1]


def test_land_takes_the_ticket_too(w):
    w.give()
    code, said = w.land("T-1")
    assert code == 0 and "director-dev land cart --reviewed" in said
    assert w.land("T-9")[0]


def test_it_stays_in_doing_while_the_dev_corrects(w):
    w.turns["cart"] = [w.work(code=WRONG), w.work(ends=False)]
    w.give()
    w.land()
    assert w.tickets()["T-1"]["status"] == "doing" and "at work" in w.ticket("list")


def test_a_failure_after_the_merge_goes_back_too(w):
    w.give()
    w.write("test_rules.py", "import unittest, os\n\n\nclass T(unittest.TestCase):\n    def test_it(self):\n        self.assertFalse(os.path.exists('shop.py'))\n")
    w.git("add", "-A")
    w.git("commit", "-qm", "Another rule on main")
    before = w.git("rev-parse", "main")
    asked(w)
    w.board("answer", YES)
    code, said = w.land()
    assert code == 0 and "correction 1 of 2" in said and w.git("rev-parse", "main") == before
    assert "git merge main" in (w.run_folder() / "round-2.md").read_text()


# ---- what to do next


def test_each_open_ticket_has_its_next_command(w):
    w.turns["two"] = [w.work(ends=False)]
    w.give()
    w.give("two")
    w.ticket("add", "Later on", "--assignee", "dev")
    w.ticket("add", "Pay the bill", "--assignee", "user")

    def steps(*args):
        return w.ticket(*args or ("list",)).partition("\nNext:\n")[2].splitlines()
    first, second, third, fourth = steps()
    assert first == "  T-1: director-dev land cart" and "T-2: its dev is at work" in second
    assert "T-3 has no dev yet" in third and "give NAME --ticket T-3" in third and "T-4 is assigned to user" in fourth
    asked(w)
    assert steps()[0] == "  T-1 waits for the user's yes: D-1 on the Board, in Decisions."
    w.board("answer", YES)
    assert steps()[0] == "  T-1: the user answered. Run director-dev land cart" == steps("show", "T-1")[0]
    assert w.land()[0] == 0
    w.ticket("set", "T-1", "--status", "todo", "--by", "user", "--comment", "One more case")
    assert "The user opened T-1 again" in steps("show", "T-1")[0] and "director-dev give cart --goal-file FILE" in steps("show", "T-1")[0]
    assert "Next" not in w.ticket("list", "--json")
    w.led_by("claude")
    assert not steps()


@pytest.fixture(autouse=True)
def herdr_is_a_stand_in(w, tmp_path, monkeypatch):
    """director-ticket asks hc for the state of a dev in a process of its own."""
    hc = tmp_path / "bin/hc"
    hc.parent.mkdir()
    hc.write_text(f"""#!{sys.executable}
import json, sys
terms = json.load(open({str(tmp_path / 'terms.json')!r}))
if sys.argv[1] == "get":
    found = next((t for t in terms if sys.argv[2] in (t["address"], t.get("name"))), None)
    print(json.dumps(found)) if found else sys.exit(3)
elif sys.argv[1] == "ls":
    print(json.dumps({{"terminals": terms}}))
""")
    hc.chmod(0o755)
    monkeypatch.setenv("PATH", f"{hc.parent}:" + os.environ["PATH"])
    run = w.ticket

    def ticket(*args):
        (tmp_path / "terms.json").write_text(json.dumps(list(w.terminals.values())))
        return run(*args)
    monkeypatch.setattr(w, "ticket", ticket)


# ---- two at once


def test_a_second_land_waits_for_the_first(w, monkeypatch):
    w.give()
    home = dd.task_home(w.root)
    lock = threading.Event()

    def other():
        with dd.only_one(home / ".land.lock", "busy"):
            lock.set()
            time.sleep(0.5)
    thread = threading.Thread(target=other)
    thread.start()
    lock.wait(5)
    code, said = w.land()
    thread.join()
    assert code == 0 and "Nothing is merged yet" in said
    monkeypatch.setattr(dd, "LAND_WAIT_S", 0.3)
    with dd.only_one(home / ".land.lock", "busy"):
        code, said = w.land()
    assert code == 2 and "Another land is at work in this project" in said


# ---- Git by hand


@pytest.mark.parametrize("command, verb", [
    ("git merge b33d76e -m \"Add discount\"", "merge"), ("cd /x/acme-shop && git merge --ff-only director/cart", "merge"), ("git -C /x push origin main", "push"),
    ("git -C '/x y' -c user.name=a merge x", "merge"), ("git status; git pull", "pull"), ("GIT_EDITOR=true git rebase main", "rebase"), ("/usr/bin/git push", "push"),
    ("git log | cat\ngit cherry-pick abc", "cherry-pick"), ("gh pr merge 4", "merge"),
    ("git merge-base main x", ""), ("git diff main", ""), ("git log --grep 'git merge x'", ""), ("director-dev give a --title \"Fix; git push\"", ""),
    ("echo git merge", ""), ("director-dev land cart", ""), ("git -C /x reset --hard abc", ""), ("", ""),
])
def test_what_it_may_not_do_with_git(w, command, verb):
    assert dd.git_by_hand(command, str(w.root)) == verb


def test_an_unfinished_git_command_does_not_hold_up_the_next_one(w):
    options = "git " + "--git-dir=repo " * 18
    start = time.process_time()
    assert dd.git_by_hand(options, str(w.root)) == ""
    assert time.process_time() - start < 0.25
    assert dd.git_by_hand(options + "; A=1 B=2 /usr/bin/git -C 'my repo' -c a=b --no-pager push && gh pr merge 2", str(w.root)) == "push"


def test_the_settings_of_the_user_open_git(w):
    w.settings(integration="push")
    assert dd.git_by_hand("git push", str(w.root)) == "" and dd.git_by_hand("git merge x", str(w.root)) == "merge"
    w.settings(branches=True)
    assert dd.git_by_hand("git push -u origin feat/x", str(w.root)) == dd.git_by_hand("git cherry-pick a", str(w.root)) == ""
    assert dd.git_by_hand("git merge x", str(w.root)) == "merge"


def test_a_check_that_fails_does_not_open_the_merge(w, monkeypatch):
    """What only warns a lead hides its errors. land must not take one for another kind of lead."""
    before = w.git("rev-parse", "main")
    w.give()
    _, said = w.land()
    monkeypatch.setattr(dd, "warn_this_lead", lambda: None)
    code, said = w.land("cart", "--reviewed", re.search(r"--reviewed ([0-9a-f]{10})", said)[1])
    assert code == 0 and "Ask nothing more" in said and untouched(w, before)


@pytest.mark.parametrize("line, asks", [
    ("/usr/bin/python3 /x/mods/director/bin/director-acp run opencode --mode yolo", True), ("bash -c python3 /x/director-acp run opencode", False), ("claude", False)])
def test_a_lead_that_ends_its_own_entry_still_asks(w, monkeypatch, line, asks):
    before = w.git("rev-parse", "main")
    w.give()
    dd.mod_lead("end", str(w.data), str(w.root), "acp:opencode")  # director-dev _lead end
    assert not dd.open_leads(w.data)
    monkeypatch.setattr(dd, "command_lines", lambda pids: {pids[-1]: line})
    code, said = w.reviewed()
    assert code == 0 and ("Ask nothing more" in said) == asks == untouched(w, before)
