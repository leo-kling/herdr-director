"""director-dev land: it tests and shows a dev's work, and merges only what its lead was shown. Every refusal leaves main as it was."""
import errno
import json
import re
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent / "helpers"))
from tasks import CHECK, GOOD, TEST, WRONG, World, dd  # noqa: E402  pylint: disable=wrong-import-position


@pytest.fixture
def w(tmp_path, monkeypatch, capsys, caplog):
    world = World(tmp_path, monkeypatch, capsys, caplog)
    world.turns["cart"] = [world.work()]
    return world


def shown(w, *args, slug="cart"):
    """The hash of the work that land has just shown."""
    code, text = w.land(slug, *args)
    assert code == 0 and "Nothing is merged yet" in text, text
    return re.search(r"--reviewed ([0-9a-f]{10})", text)[1]


def during_the_last_tests(w, monkeypatch, act):
    """act() runs once, while the tests run in the main folder."""
    real, done = dd.failed_check, []

    def tests(folder, checks):
        if folder == w.root and not done:
            done.append(act())
        return real(folder, checks)
    monkeypatch.setattr(dd, "failed_check", tests)


def refused(w, said, *args, slug="cart"):
    """land says this, and main, the ticket and the copy are as before."""
    before = w.git("rev-parse", "main")
    code, text = w.land(slug, *args)
    assert code == 2 and said in text, text
    assert w.git("rev-parse", "main") == before and w.tickets()["T-1"]["status"] != "done"
    assert "director-dev" in text or "user" in text or "Leave" in text or "End your turn" in text or "Wait until" in text, text  # each one says what to do next
    return text


def test_the_work_is_shown_then_merged_and_everything_is_closed(w):
    w.give()
    before = w.git("rev-parse", "main")
    code, said = w.land()
    assert code == 0 and "Nothing is merged yet" in said and "+def discount(cents, percent):" in said and "All tests pass" in said
    assert "Green tests do not prove that it is right" in said and w.git("rev-parse", "main") == before and w.tickets()["T-1"]["status"] == "review"
    code, said = w.land("cart", "--reviewed", re.search(r"--reviewed ([0-9a-f]{10})", said)[1])
    assert code == 0 and "cart is merged into main, and the tests pass there. T-1 is done, its dev is closed." in said, said
    assert (w.root / "shop.py").read_text() == GOOD and w.tickets()["T-1"]["status"] == "done"
    assert not w.copy().exists() and not w.terminal() and "director/cart" not in w.git("branch") and w.git("status", "--porcelain") == ""
    assert (w.run_folder() / "log.txt").exists() and "push" not in said
    code, said = w.land()
    assert code == 0 and "is merged into main" in said
    assert w.give()[0] == 0 and list(w.tickets()) == ["T-1", "T-2"]  # the name is free again


def test_a_false_report_is_refused(w):
    w.turns["cart"] = [w.work(code=WRONG), w.work()]
    w.give()
    text = refused(w, "This fails in the copy of cart, whatever its report says")
    assert "`python3 -m unittest -q` failed (exit 1)" in text and "990 != 900" in text and "director-dev give cart --goal-file FILE" in text
    w.give(goal="The price is wrong.", first=False)
    assert w.reviewed()[0] == 0


def test_only_the_code_that_was_shown_is_merged(w):
    w.turns["cart"] = [w.work(), w.work(code=GOOD + "\n\ndef more():\n    return 1\n")]
    w.give()
    assert "0123456789 is not the code to land now" in refused(w, "+def discount", "--reviewed", "0123456789")
    _, said = w.land()
    seen = re.search(r"--reviewed ([0-9a-f]{10})", said)[1]
    w.give(goal="One more thing", first=False)
    assert "+def more" in refused(w, f"{seen} is not the code to land now", "--reviewed", seen)


def test_a_long_diff_names_the_command_that_shows_the_rest(w):
    w.turns["cart"] = [w.work(code=GOOD + "".join(f"\n\ndef f{n}():\n    return {n}\n" for n in range(200)))]
    w.give()
    _, said = w.land()
    found = re.search(r"This is not all of it \((\d+) lines\)\. Read the rest: git -C (\S+) diff (\w+) (\w+)", said)
    assert int(found[1]) > 800 and "f199" not in said and "f199" in w.git("diff", found[3], found[4])


def test_what_the_scope_did_not_name_is_shown_and_nothing_drives_the_terminal(w):
    w.write("other.py", "x = 1\n")
    w.git("add", "-A")
    w.git("commit", "-qm", "Other")

    def turn(slug):
        w.write("other.py", "x = '\x1b]0;hello\x07\x1b[2J'\n", w.copy())
        return w.work(report="partial")(slug)
    w.turns["cart"] = [turn]
    w.give()
    _, said = w.land()
    assert "OUTSIDE THE SCOPE you gave: other.py" in said and "What the dev says (partial)" in said and "\x1b" not in said


def test_not_committed(w):
    w.turns["cart"] = [w.work(commit=False)]
    w.give()
    refused(w, "changes that are not committed: shop.py, test_shop.py")


def test_nothing_committed(w):
    w.turns["cart"] = [w.work(code=None, check=None, commit=False)]
    w.give()
    refused(w, "The dev of cart committed nothing")


@pytest.mark.parametrize("how", ["commit", "amend", "after the review"])
def test_code_that_the_lead_changed_is_refused(w, how):
    w.give()
    seen = re.search(r"--reviewed (\w+)", w.land()[1])[1] if how == "after the review" else "x"
    w.write("shop.py", GOOD + "# corrected\n", w.copy())
    w.git("commit", "-qam", "By the lead", *(["--amend"] if how == "amend" else []), cwd=w.copy(), late=60)
    text = refused(w, "changed after its dev had finished", "--reviewed", seen)
    w.git(*re.search(r"git -C \S+ (reset --hard \w+)", text)[1].split(), cwd=w.copy(), late=90)
    assert w.reviewed()[0] == 0


def test_a_second_look_does_not_move_the_end_of_the_turn(w):
    """hc dates the last change of state: from done to idle when the user looks at the dev."""
    w.give()
    w.land()
    w.write("shop.py", GOOD + "# corrected\n", w.copy())
    w.git("commit", "-qam", "By the lead", cwd=w.copy(), late=1)
    w.terminal()["status_ms"] += 60_000
    refused(w, "changed after its dev had finished")


def test_the_main_folder_must_be_clean_and_on_its_branch(w):
    w.give()
    w.write("draft.txt", "mine")
    refused(w, "The main folder has changes that are not committed: draft.txt")
    (w.root / "draft.txt").unlink()
    w.git("switch", "-qc", "other")
    refused(w, "The main folder is on other, and this work goes into main")
    w.git("switch", "-q", "main")
    (w.root / "__pycache__").mkdir()
    w.write("__pycache__/shop.pyc", "left by the tests")  # nobody's change, in a project without a .gitignore
    assert w.reviewed()[0] == 0


@pytest.mark.parametrize("change, said", [
    (("--paused", "yes"), "The user paused T-1"), (("--depends-on", "T-2"), "T-1 waits on T-2"), (("--assignee", "user"), "T-1 is assigned to user"),
    (("--status", "blocked", "--comment", "why"), "T-1 is in blocked"), (("--status", "canceled", "--comment", "why"), "No open ticket belongs to cart"),
])
def test_the_limits_of_the_user_are_read_at_each_step(w, change, said):
    w.ticket("add", "Zero")
    w.give("other")
    w.finish("other")
    assert list(w.tickets()) == ["T-1", "T-2"]
    w.give()
    seen = re.search(r"--reviewed (\w+)", w.land()[1])[1]
    w.ticket("set", "T-3", *(arg.replace("T-2", "T-1") for arg in change))
    before = w.git("rev-parse", "main")
    code, text = w.land("cart", "--reviewed", seen)
    assert code == 2 and said.replace("T-2", "T-0").replace("T-1", "T-3").replace("T-0", "T-1") in text, text
    assert w.git("rev-parse", "main") == before and w.copy().exists()


def test_a_dev_at_work_asking_or_with_a_note(w):
    w.turns["cart"] = [w.work(ends=False)]
    w.give()
    refused(w, "still at work. End your turn")  # its report is there, and land waited for the end of its turn
    w.finish(state="blocked")
    refused(w, "director-dev reply cart")
    w.finish()
    w.dev("note", "cart", "Check empty carts")
    refused(w, "a note or a message that it has not handled")


def test_a_closed_dev(w):
    """Its commits can only be told apart when Director saw them while it was there."""
    w.give()
    w.give("other")
    address = w.terminal()["address"]
    known = w.terminals.pop(address)
    refused(w, "cannot tell which commits of cart are its dev's")
    w.terminals[address] = known
    _, said = w.land()
    w.terminals.pop(address)
    assert w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])[0] == 0


@pytest.mark.parametrize("unreadable", [False, True])
def test_rollback_requires_a_clean_readable_index(w, monkeypatch, unreadable):
    w.give()
    seen, git_run = shown(w), dd.git_run

    def tests(folder, checks):
        if unreadable:
            def read(cwd, *args, **kwargs):
                if args[:2] == ("diff", "--cached"):
                    return 128, "", "Cannot read the index"
                return git_run(cwd, *args, **kwargs)
            monkeypatch.setattr(dd, "git_run", read)
        else:
            w.write("README.md", "A draft")
            w.git("add", "README.md")
            w.write("README.md", "Another draft")
        return "Test failed"

    monkeypatch.setattr(dd, "failed_check", tests)
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 2 and "The merge stays" in said and "staged" in said, said
    assert (w.root / "shop.py").read_text() == GOOD
    if not unreadable:
        assert w.git("show", ":README.md") == "A draft"
        assert (w.root / "README.md").read_text() == "Another draft"


def test_when_the_tests_fail_after_the_merge_it_is_undone(w):
    w.give()
    w.write("shop_rules.py", "")
    w.write("test_rules.py", "import unittest, os\n\n\nclass T(unittest.TestCase):\n    def test_it(self):\n        self.assertFalse(os.path.exists('shop.py'))\n")
    w.git("add", "-A")
    w.git("commit", "-qm", "Another rule on main")
    _, said = w.land()
    text = refused(w, "This fails once cart is merged. The merge was undone.", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])
    assert "bring main into its branch" in text and w.git("status", "--porcelain") == "" and w.copy().exists() and w.terminal()


@pytest.mark.parametrize("after", ["commit", "work"])
def test_a_merge_is_not_undone_over_what_came_after(w, monkeypatch, after):
    w.give()
    _, said = w.land()
    real = dd.failed_check

    def tests(folder, checks):
        w.write("README.md" if after == "work" else "later.txt", "by the user\n")
        w.write("shop.py", GOOD + "# by the user\n")
        if after == "commit":
            w.git("add", "-A")
            w.git("commit", "-qm", "By the user")
        return "`tests` failed"
    monkeypatch.setattr(dd, "failed_check", tests)
    code, text = w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])
    assert code == 2 and "The merge stays" in text and "tell the user" in text and w.tickets()["T-1"]["status"] == "review"
    assert "by the user" in (w.root / "shop.py").read_text()
    monkeypatch.setattr(dd, "failed_check", real)
    code, text = w.land()  # corrected since: only the tests on main and the closing are left
    assert code == 0 and "T-1 is done" in text and "by the user" in (w.root / "shop.py").read_text()


def test_a_new_round_after_a_merge_that_stayed_is_merged_too(w, monkeypatch):
    w.turns["cart"].append(w.work(code=GOOD + "\n\ndef more():\n    return 1\n"))
    w.give()
    _, said = w.land()
    real = dd.failed_check

    def tests(folder, checks):  # pylint: disable=unused-argument
        w.write("later.txt", "by the user\n")
        w.git("add", "-A")
        w.git("commit", "-qm", "By the user")
        return "`tests` failed"
    monkeypatch.setattr(dd, "failed_check", tests)
    assert w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])[0] == 2
    monkeypatch.setattr(dd, "failed_check", real)
    w.give(goal="More", first=False)
    code, said = w.reviewed()
    assert code == 0 and "T-1 is done" in said and "def more" in (w.root / "shop.py").read_text() and not w.copy().exists()


def test_stopped_during_the_last_tests_it_goes_on(w, monkeypatch):
    w.give()
    _, said = w.land()
    real = dd.failed_check

    def dies(*_):
        raise SystemExit(143)
    monkeypatch.setattr(dd, "failed_check", dies)
    assert w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])[0] == 143
    monkeypatch.setattr(dd, "failed_check", real)
    code, said = w.land()
    assert code == 0 and "T-1 is done" in said and not w.copy().exists()


@pytest.mark.parametrize("allowed, said", [(True, "bring main into its branch and keep both changes"), (False, "Ask the user what to do")])
def test_a_conflict(w, allowed, said):
    w.settings(decisions={"conflicts": allowed})
    w.give()
    w.write("shop.py", "def discount():\n    pass\n")
    w.git("add", "-A")
    w.git("commit", "-qm", "The same file on main")
    _, text = w.land()
    text = refused(w, said, "--reviewed", re.search(r"--reviewed (\w+)", text)[1])
    assert "cart and main change the same lines in shop.py" in text and w.git("status", "--porcelain") == ""


def test_two_tasks_land_one_after_the_other(w):
    w.turns["two"] = [w.work(name="two.py", code="x = 1\n", test="test_two.py", check=CHECK.replace("shop", "two").replace("discount", "x")
                             .replace("x(1000, 10), 900", "x, 1"))]
    w.give()
    w.give("two", "--scope", "two.py")
    assert w.reviewed()[0] == 0 and w.reviewed("two")[0] == 0
    assert (w.root / "two.py").exists() and (w.root / "shop.py").exists() and {row["status"] for row in w.tickets().values()} == {"done"}


def test_with_branches_the_base_is_never_touched(w):
    w.settings(branches=True, integration="push")
    w.write("draft.txt", "of the user, in the way of nothing")
    w.give()
    before = w.git("rev-parse", "main")
    code, said = w.reviewed()
    assert code == 0 and "ready on the branch feat/t-1-cart. Nothing was merged" in said and "BRANCHES.md" in said and "Nothing was pushed" in said
    row = w.tickets()["T-1"]
    assert row["status"] == "review" and "feat/t-1-cart" in row["comments"][-1]["text"] and w.git("rev-parse", "main") == before
    assert w.git("show", "feat/t-1-cart:shop.py") + "\n" == GOOD and not w.copy().exists() and not w.terminal()
    w.land()
    assert len(w.tickets()["T-1"]["comments"]) == len(row["comments"])
    code, said = w.give(goal="More", first=False)
    assert code == 2 and "Use another name" in said


@pytest.mark.parametrize("kept", [True, False])
def test_with_branches_a_ticket_opened_again_after_its_merge_goes_on(w, kept):
    w.settings(branches=True)
    w.turns["cart"] = [w.work(), w.work(code=GOOD + "\n\ndef more():\n    return 1\n")]
    w.give()
    assert w.reviewed()[0] == 0
    w.ticket("set", "T-1", "--status", "todo", "--by", "user", "--comment", "One more case")
    assert w.give(goal="More", first=False)[0] == 2 and len(w.sent) == 1  # the user has not merged it yet
    w.git("merge", "-q", "--ff-only", "feat/t-1-cart")
    if not kept:
        w.git("branch", "-qd", "feat/t-1-cart")
    for status in ("done", "todo"):
        w.ticket("set", "T-1", "--status", status, "--by", "user", "--comment", "One more case")
    code, said = w.land()
    assert code == 2 and "opened T-1 again" in said and w.tickets()["T-1"]["status"] == "todo"
    code, said = w.give(goal="More", first=False)
    assert code == 0 and "T-1 is with" in said and len(w.sent) == 2, said
    branch = "feat/t-1-cart-2" if kept else "feat/t-1-cart"
    code, said = w.reviewed()
    assert code == 0 and f"ready on the branch {branch}." in said and w.tickets()["T-1"]["status"] == "review", said
    assert "def more" in w.git("show", f"{branch}:shop.py") and "def more" not in (w.root / "shop.py").read_text()


@pytest.mark.parametrize("level, said", [("merge", "Do not push."), ("ask", "Ask the user before any push."), ("push", "The user's settings let you push it, once.")])
def test_it_never_pushes_and_says_what_waits(w, tmp_path, level, said):
    w.settings(integration=level)
    w.git("init", "-q", "--bare", str(tmp_path / "remote.git"))
    w.git("remote", "add", "origin", str(tmp_path / "remote.git"))
    w.git("push", "-qu", "origin", "main")
    before = w.git("ls-remote", "origin")
    w.give()
    code, text = w.reviewed()
    assert code == 0 and f"1 commit of main not pushed. {said}" in text and w.git("ls-remote", "origin") == before


def test_an_absence_and_settings_that_cannot_be_read(w):
    w.ticket("add", "Chosen", "--assignee", "dev")
    w.give()
    w.away("T-1")
    code, said = w.land()
    assert code == 1 and "Dispatch on hold" in said and w.copy().exists()
    (w.data / "state.json").write_text("{")
    code, said = w.land()
    assert code == 2 and "cannot read its settings, so nothing is merged" in said


def test_a_dev_started_with_run_lands_too(w):
    w.dev("worktree", "add", "cart")
    w.ticket("add", "By hand", "--assignee", "dev", "--dev", "cart")
    (w.run_folder() / "brief.md").write_text("# By hand\n")
    w.dev("run", "cart", "--cwd", w.copy(), "--file", w.run_folder() / "brief.md", "--expect", w.run_folder() / "report.json", "--keep")
    code, said = w.land()
    assert code == 2 and "Which command runs the tests?" in said
    assert w.reviewed("cart", "--check", "python3 -m unittest -q")[0] == 0 and w.tickets()["T-1"]["status"] == "done"


def test_a_check_that_hangs_is_stopped(w, monkeypatch):
    monkeypatch.setattr(dd, "CHECK_S", 0.3)
    assert "took more than" in dd.failed_check(w.root, ["true", "sleep 30"])
    assert dd.failed_check(w.root, ["true"]) == ""


def test_two_commands_never_land_at_the_same_time(w):
    w.give()
    with dd.task_record(w.root, ".land"):
        refused(w, "Another land is at work in this project")


def test_the_record_does_not_trust_the_project(w):
    """What was given is kept out of the reach of the copy: a dev cannot choose an easier test."""
    w.give()
    (w.run_folder() / "task.json").write_text(json.dumps({"checks": ["true"]}))
    w.write("test_shop.py", CHECK.replace("900", "1"), w.copy())
    w.git("commit", "-qam", "x", cwd=w.copy())
    w.finish()
    refused(w, "This fails in the copy of cart")


# ---- work that nothing else keeps


@pytest.mark.parametrize("main_moved", [False, True])
@pytest.mark.parametrize("mine, theirs", [("config.local", "config.local"), ("config.local", "config.local/sample"), ("config.local/mine", "config.local")])
def test_a_file_that_git_ignores_in_the_main_folder_is_never_replaced(w, main_moved, mine, theirs):
    w.write(".gitignore", "config.local\n")
    w.git("commit", "-qam", "Ignore")

    def turn(slug):
        (w.copy() / theirs).parent.mkdir(exist_ok=True)
        w.write(theirs, "sample", w.copy())
        w.git("add", "-f", theirs, cwd=w.copy())
        return w.work()(slug)
    w.turns["cart"] = [turn]
    w.give()
    (w.root / mine).parent.mkdir(exist_ok=True)
    w.write(mine, "only here")
    if main_moved:
        w.write("other", "x")
        w.git("add", "other")
        w.git("commit", "-qm", "Other")
    assert f"The main folder has {mine}, which is not in Git there" in refused(w, "the merge would replace it")
    assert (w.root / mine).read_text() == "only here"
    (w.root / mine).rename(w.data / "mine")
    if "/" in mine:
        (w.root / mine).parent.rmdir()
    assert w.reviewed()[0] == 0 and (w.root / theirs).read_text() == "sample"


@pytest.mark.parametrize("main_moved", [False, True])
@pytest.mark.parametrize("mine, theirs", [("Case.local", "case.local"), ("Conf/a.local", "conf/A.local")])
def test_a_file_that_the_disk_finds_under_another_spelling_is_never_replaced(w, main_moved, mine, theirs):
    if not (w.root / "readme.MD").exists():
        pytest.skip("this disk tells capitals apart")
    w.write(".gitignore", "*.local\n")
    w.git("commit", "-qam", "Ignore")

    def turn(slug):
        (w.copy() / theirs).parent.mkdir(exist_ok=True)
        w.write(theirs, "sample", w.copy())
        w.git("add", "-f", theirs, cwd=w.copy())
        return w.work()(slug)
    w.turns["cart"] = [turn]
    w.give()
    (w.root / mine).parent.mkdir(exist_ok=True)
    w.write(mine, "only here")
    if main_moved:
        w.write("other", "x")
        w.git("add", "other")
        w.git("commit", "-qm", "Other")
    assert f"The main folder has {mine}, which is not in Git there" in refused(w, "the merge would replace it")
    assert (w.root / mine).read_text() == "only here"


@pytest.mark.parametrize("main_moved", [False, True])
def test_undoing_a_merge_never_replaces_a_file_made_since(w, monkeypatch, main_moved):
    """The branch removes a file that Git ignores from now on. The tests in main make a new one."""
    w.write("app.local", "original")
    w.git("add", "-A")
    w.git("commit", "-qm", "Settings")

    def turn(slug):
        w.git("rm", "-q", "app.local", cwd=w.copy())
        w.write(".gitignore", "*.local\n", w.copy())
        return w.work()(slug)
    w.turns["cart"] = [turn]
    w.give()
    if main_moved:
        w.write("other", "x")
        w.git("add", "other")
        w.git("commit", "-qm", "Other")
    _, said = w.land()

    def tests(folder, checks):  # pylint: disable=unused-argument
        w.write("app.local", "only here")
        return "`tests` failed"
    monkeypatch.setattr(dd, "failed_check", tests)
    code, text = w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])
    assert code == 2 and "The merge stays" in text and "app.local" in text and "tell the user" in text, text
    assert (w.root / "app.local").read_text() == "only here"
    (w.root / "app.local").rename(w.data / "mine")
    monkeypatch.setattr(dd, "failed_check", lambda *args: "`tests` failed")
    assert "The merge was undone" in w.land()[1] and (w.root / "app.local").read_text() == "original"


def test_a_file_that_main_stopped_following_does_not_stop_a_merge(w):
    """The branch still has it from before, and changes nothing in it: Git leaves the one of the main folder alone."""
    w.write("config.local", "sample")
    w.git("add", "-A")
    w.git("commit", "-qm", "Sample")
    w.give()
    w.git("rm", "-q", "--cached", "config.local")
    w.write(".gitignore", "config.local\n")
    w.git("commit", "-qam", "Ignore it")
    w.write("config.local", "only here")
    assert w.reviewed()[0] == 0 and (w.root / "config.local").read_text() == "only here"


@pytest.fixture
def lib(w, monkeypatch):
    """The project uses a submodule, and the dev of cart commits in it."""
    monkeypatch.setenv("GIT_ALLOW_PROTOCOL", "file")
    source = w.root.parent / "lib"
    source.mkdir()
    w.git("init", "-qb", "main", cwd=source)
    w.write("data", "one", source)
    w.git("add", "-A", cwd=source)
    w.git("commit", "-qm", "Library", cwd=source)
    w.git("submodule", "add", "-q", source, "lib")
    w.git("commit", "-qm", "Use the library")

    def turn(slug):
        w.git("submodule", "update", "-q", "--init", cwd=w.copy())
        w.write("data", "two", w.copy() / "lib")
        w.git("commit", "-qam", "Work in the library", cwd=w.copy() / "lib")
        return w.work()(slug)
    w.turns["cart"] = [turn]
    return lambda: w.git("push", "-q", "origin", "HEAD:refs/heads/next", cwd=w.copy() / "lib")


@pytest.mark.parametrize("branches", [False, True])
def test_commits_that_only_the_copy_has_in_a_submodule_are_kept(w, lib, branches):
    w.settings(branches=branches)
    w.give()
    assert "commits or a stash that no remote has: lib" in refused(w, "Ask the user to push them")
    lib()
    assert w.reviewed()[0] == 0 and not w.copy().exists()


def test_a_tag_made_by_the_dev_does_not_replace_a_push(w, lib):
    w.give()
    w.git("tag", "v2", cwd=w.copy() / "lib")
    assert "commits or a stash that no remote has: lib" in refused(w, "Ask the user to push them")
    lib()
    assert w.reviewed()[0] == 0 and not w.copy().exists()


@pytest.mark.parametrize("interrupted", [False, True])
def test_a_stash_made_in_a_submodule_during_the_last_tests_keeps_the_copy(w, lib, monkeypatch, interrupted):
    w.give()
    lib()
    _, said = w.land()
    real = dd.failed_check

    def tests(folder, checks):
        w.write("data", "unfinished", w.copy() / "lib")
        w.git("stash", "-q", cwd=w.copy() / "lib")
        if interrupted:
            raise KeyboardInterrupt
        return real(folder, checks)
    monkeypatch.setattr(dd, "failed_check", tests)
    if interrupted:
        with pytest.raises(KeyboardInterrupt):
            w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])
        monkeypatch.setattr(dd, "failed_check", real)
        code, text = w.land()
    else:
        code, text = w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])
    assert code == 0 and "T-1 is done" in text and "Its copy stays" in text and "Tell the user" in text, text
    assert "unfinished" in w.git("stash", "show", "-p", cwd=w.copy() / "lib")


def test_a_submodule_that_the_merge_moved_is_named_with_what_helps(w, lib):
    w.turns["other"] = [w.work(name="b.py", test="test_b.py", code="x = 1\n", check=CHECK.replace("from shop import discount\n", "").replace("discount(1000, 10)", "900"))]
    w.give()
    w.give("other")
    lib()
    assert w.reviewed()[0] == 0
    code, said = w.land("other")
    command = re.search(r"Ask the user to run: git -C \S+ (submodule update --recursive -- lib)", said)
    assert code == 2 and command and "If you made them" not in said, said
    w.write("README.md", "mine\n")
    assert "not committed: README.md, lib. If you made them, undo them" in w.land("other")[1]
    w.git("checkout", "-q", "README.md")
    w.git(*command[1].split())
    assert w.land("other")[0] == 0


def test_a_commit_made_during_the_merge_is_not_merged(w, monkeypatch):
    w.write("before.txt", "x")
    w.give()
    w.git("add", "before.txt")
    w.git("commit", "-qm", "Main moved on")
    _, said = w.land()
    real = dd.merge_task

    def late(*args):
        w.write("late.txt", "not read", w.copy())
        w.git("add", "-A", cwd=w.copy())
        w.git("commit", "-qm", "Late", cwd=w.copy())
        return real(*args)
    monkeypatch.setattr(dd, "merge_task", late)
    code, said = w.land("cart", "--reviewed", re.search(r"--reviewed (\w+)", said)[1])
    assert code == 0 and "Its copy stays" in said and (w.copy() / "late.txt").exists()
    assert (w.root / "shop.py").exists() and not (w.root / "late.txt").exists()
    assert w.git("log", "-1", "--format=%s") == "Merge branch 'director/cart'"


@pytest.mark.parametrize("path", ["__pycache__/draft.py", ".pytest_cache/report.md"])
def test_land_keeps_untracked_work_in_a_cache_folder(w, path):
    w.give()
    (w.copy() / path).parent.mkdir(exist_ok=True)
    w.write(path, "only here", w.copy())
    code, said = w.reviewed()
    assert code == 0 and "Its copy stays" in said and path in said and "only here" not in said, said
    assert (w.copy() / path).read_text() == "only here" and "director/cart" in w.git("branch")


@pytest.mark.parametrize("branches", [False, True])
def test_land_moves_ignored_files_and_tells_the_ticket(w, branches):
    w.settings(branches=branches)
    w.write(".gitignore", "notes/\n.env\nbuild/\n")
    w.git("commit", "-qam", "Ignore local files")
    w.write(".env", "FIRST=1")
    w.give()
    for path in ("notes/ideas.md", ".env", "build/bundle"):
        (w.copy() / path).parent.mkdir(exist_ok=True)
        w.write(path, "only here", w.copy())
    code, said = w.reviewed()
    saved = w.run_folder() / "left"
    assert code == 0 and str(saved) in said and not w.copy().exists(), said
    assert (saved / ".env").read_text() == (saved / "notes/ideas.md").read_text() == "only here"
    assert not (saved / "build").exists() and "only here" not in said
    assert str(saved) in w.tickets()["T-1"]["comments"][-1]["text"]


@pytest.mark.parametrize("done", [False, True])
def test_manual_removal_tells_the_ticket(w, done):
    w.dev("worktree", "add", "cart")
    w.ticket("add", "Cart", "--assignee", "dev", "--dev", "cart")
    if done:
        w.ticket("set", "T-1", "--status", "done")
    w.write("note", "only here", w.copy())
    w.git("config", "core.excludesFile", str(w.root / "ignored"))
    w.write("ignored", "note\n")
    code, said = w.dev("worktree", "remove", "cart")
    saved = w.run_folder() / "left"
    assert code == 0 and str(saved) in said and str(saved) in w.tickets()["T-1"]["comments"][-1]["text"]
    assert (saved / "note").read_text() == "only here"


@pytest.mark.parametrize("failure", ["", "corrupt", "full", "mode"])
def test_saving_local_files_on_another_disk_checks_before_unlinking(w, monkeypatch, failure):
    w.write(".gitignore", "notes/\n")
    w.git("commit", "-qam", "Ignore local notes")
    w.dev("worktree", "add", "cart")
    notes = w.copy() / "notes"
    notes.mkdir()
    original = notes / "ideas"
    original.write_bytes(b"ideas\x00\xff")
    original.chmod(0o640)
    (notes / "link").symlink_to("missing")
    rename = Path.rename

    def across(path, dest):
        if path.parent == notes:
            raise OSError(errno.EXDEV, "another disk")
        return rename(path, dest)

    def interrupted(source, dest, **kwargs):
        if failure == "mode":
            dest.write_bytes(source.read_bytes())
            dest.chmod(0o600)
            return
        dest.write_text("partial")
        dest.chmod(0o640)
        if failure == "full":
            raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(Path, "rename", across)
    if failure:
        monkeypatch.setattr(dd.shutil, "copy2", interrupted)
    code, said = w.dev("worktree", "remove", "cart")
    saved = w.run_folder() / "left/notes"
    if failure:
        assert code == 1 and "Cannot save notes/ideas" in said
        assert ("disk full" if failure == "full" else "does not match") in said
        assert original.read_bytes() == b"ideas\x00\xff" and not (saved / "ideas").exists()
        assert "director/cart" in w.git("branch")
    else:
        assert code == 0 and not notes.exists(), said
        assert (saved / "ideas").read_bytes() == b"ideas\x00\xff"
        assert (saved / "ideas").stat().st_mode & 0o777 == 0o640
        assert (saved / "link").readlink() == Path("missing")


def test_land_removes_a_copy_with_only_caches_and_an_unchanged_local_file(w):
    w.write(".gitignore", ".env\nnode_modules/\n")
    w.git("commit", "-qam", "Ignore dependencies")
    w.write(".env", "FIRST=1")
    w.give()
    for path in ("node_modules/shop/index.js", "__pycache__/shop.pyc", ".pytest_cache/v/cache/nodeids"):
        (w.copy() / path).parent.mkdir(exist_ok=True, parents=True)
        w.write(path, "generated", w.copy())
    assert w.reviewed()[0] == 0
    assert not w.copy().exists()


@pytest.mark.parametrize("late", ["file", "edit", "commit", "tests"])
def test_what_is_saved_in_the_copy_at_the_last_moment_is_kept(w, monkeypatch, late):
    """The last look at Herdr is slow: an editor can save in the copy meanwhile."""
    w.give()
    seen, saved = shown(w), []

    def hc(command, *args, **kwargs):
        if command == "ls" and not w.terminal() and not saved:
            if late == "tests":  # what tests leave behind is nobody's work
                (w.copy() / "__pycache__").mkdir()
            name = {"edit": "shop.py", "tests": "__pycache__/shop.pyc"}.get(late, "late.txt")
            w.write(name, "only here", w.copy())
            if late == "commit":
                w.git("add", "-A", cwd=w.copy())
                w.git("commit", "-qm", "Late", cwd=w.copy())
            saved.append(name)
        return w.hc(command, *args, **kwargs)
    monkeypatch.setattr(dd, "hc_call", hc)
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 0 and saved and "T-1 is done" in said, said
    if late == "tests":
        assert not w.copy().exists() and "Its copy stays" not in said
        return
    assert f"Its copy stays: {w.copy()}." in said and "Tell the user." in said
    assert saved[0] in said or late == "commit"
    assert (w.copy() / saved[0]).read_text() == "only here" and "director/cart" in w.git("branch")


def test_a_commit_made_while_git_removes_the_copy_stays_on_its_branch(w, monkeypatch):
    w.give()
    seen, real = shown(w), dd.git_out

    def git_out(cwd, *args, **kwargs):
        if args[:2] == ("worktree", "remove"):
            w.git("commit", "-q", "--allow-empty", "-m", "Late", cwd=w.copy())
        return real(cwd, *args, **kwargs)
    monkeypatch.setattr(dd, "git_out", git_out)
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 0 and "The branch director/cart stays" in said and "Its copy stays" not in said, said
    assert w.git("log", "-1", "--format=%s", "director/cart") == "Late"


def test_a_copy_stays_when_herdr_cannot_say_who_works_there(w, monkeypatch):
    w.give()
    seen = shown(w)

    def hc(command, *args, **kwargs):
        if command == "ls" and not w.terminal():
            raise OSError("no answer")
        return w.hc(command, *args, **kwargs)
    monkeypatch.setattr(dd, "hc_call", hc)
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 0 and "Its copy stays" in said and "Cannot check whether a dev runs there" in said and w.copy().exists(), said


# ---- a check added to land holds for this code


NO_OFFER = "! grep -q 'Discounts disabled' README.md"


def test_the_command_that_land_prints_keeps_an_added_check(w):
    w.turns["cart"].append(w.work(code=GOOD + "\n\ndef more():\n    return 1\n"))
    w.give()
    w.write("README.md", "Acme shop. Discounts disabled.\n")
    w.git("commit", "-qam", "Another rule on main")
    seen = shown(w, "--check", NO_OFFER)
    for _ in range(2):  # and once more, for a lead that runs the same command again
        text = refused(w, "This fails once cart is merged. The merge was undone.", "--reviewed", seen)
        assert f"`{NO_OFFER}` failed (exit 1)" in text and w.copy().exists()
        assert NO_OFFER in w.land()[1]
    w.give(goal="Add more", first=False)  # new work: the lead chooses again
    assert NO_OFFER not in w.land()[1]
    assert w.reviewed()[0] == 0


def test_an_added_check_is_kept_after_an_interruption(w, monkeypatch):
    w.give()
    seen = shown(w, "--check", "true")

    def dies(*_):
        raise SystemExit(143)
    with monkeypatch.context() as patch:
        patch.setattr(dd, "failed_check", dies)
        assert w.land("cart", "--reviewed", seen)[0] == 143
    real, ran = dd.failed_check, []
    monkeypatch.setattr(dd, "failed_check", lambda folder, checks: ran.append((folder, checks)) or real(folder, checks))
    assert w.land()[0] == 0 and ran == [(w.root, [TEST, "true"])]


def test_an_added_check_that_failed_is_not_kept(w):
    w.give()
    refused(w, "`false` failed", "--check", "false")
    assert w.reviewed()[0] == 0


# ---- a name that serves again


def test_a_dev_started_with_run_on_a_name_that_served_is_reviewed_too(w):
    w.give()
    assert w.reviewed()[0] == 0
    w.dev("worktree", "add", "cart")
    w.ticket("add", "New work", "--assignee", "dev", "--dev", "cart", "--status", "doing")
    w.turns["cart"] = [w.work(name="second.py", code="x = 2\n", check=None)]
    w.write("brief.md", "# New work\n", w.run_folder())
    w.dev("run", "cart", "--cwd", w.copy(), "--file", w.run_folder() / "brief.md", "--expect", w.run_folder() / "report.json", "--keep")
    assert "Which command runs the tests?" in w.land()[1] and w.terminal()  # nothing of the old task counts
    seen = shown(w, "--check", TEST)
    assert w.terminal() and w.tickets()["T-2"]["status"] == "review" and not (w.root / "second.py").exists()
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 0 and "T-2 is done" in said and (w.root / "second.py").exists() and not w.copy().exists(), said


def test_a_dev_without_a_ticket_on_a_name_that_served_is_not_stopped(w):
    w.give()
    assert w.reviewed()[0] == 0
    w.dev("worktree", "add", "cart")
    w.dev("start", "cart", "--cwd", w.copy())
    code, said = w.land("cart", "--check", TEST)
    assert code == 2 and "No open ticket belongs to cart" in said and w.terminal() and w.copy().exists(), said


@pytest.mark.parametrize("branches", [False, True])
def test_a_ticket_added_before_the_end_of_a_landing_stops_it(w, monkeypatch, branches):
    w.settings(branches=branches)
    w.give()
    seen = shown(w)

    def dies(*_):
        raise SystemExit(143)
    with monkeypatch.context() as patch:
        patch.setattr(dd, "close_task", dies)
        assert w.land("cart", "--reviewed", seen)[0] == 143
    w.ticket("add", "New work", "--assignee", "dev", "--dev", "cart", "--status", "doing")
    code, said = w.land()
    assert code == 2 and "T-2 has the same dev since. Nothing was changed." in said and w.terminal() and w.copy().exists(), said
    assert w.tickets()["T-2"]["status"] == "doing"
    w.ticket(*re.search(r"director-ticket (set T-2 --dev none)", said)[1].split())
    code, said = w.land()
    assert code == 0 and not w.copy().exists() and w.tickets()["T-1"]["status"] == ("review" if branches else "done"), said


# ---- a ticket that somebody took back during the last tests


@pytest.mark.parametrize("change, now", [
    (("--status", "todo", "--assignee", "user"), "in todo, for user"), (("--assignee", "lead"), "in review, for lead"), (("--dev", "other"), "in review, for other"),
    (("--status", "backlog"), None), (("--status", "doing"), None),
])
def test_a_ticket_taken_back_during_the_last_tests_is_left(w, monkeypatch, change, now):
    w.give()
    seen = shown(w)
    during_the_last_tests(w, monkeypatch, lambda: w.ticket("set", "T-1", *change, "--by", "user", "--comment", "I need to finish this"))
    code, said = w.land("cart", "--reviewed", seen)
    row = w.tickets()["T-1"]
    wanted = dict(zip(change[::2], change[1::2]))
    assert code == 0 and "cart is merged into main, and the tests pass there." in said and "T-1 is done" not in said, said
    assert all(row[key[2:]] == value for key, value in wanted.items()) and row["status"] != "done" and (w.root / "shop.py").exists()
    assert "T-1 was changed since this work was read, so it stays as it is" in said and "tell the user that this work is merged" in said
    if now:  # it left this dev, whose work is merged
        assert now in said and not w.terminal() and not w.copy().exists() and "Its dev is closed" in said
    else:  # the user gave it back to the same dev
        assert "Its dev and its copy stay, for T-1." in said and w.terminal() and w.copy().exists()
    before = w.tickets()["T-1"]
    assert w.land()[0] == 2 and w.tickets()["T-1"] == before


def test_a_ticket_given_back_to_its_dev_goes_on_in_the_same_copy(w, monkeypatch):
    w.turns["cart"].append(w.work(code=GOOD + "\n\ndef more():\n    return 1\n"))
    w.give()
    seen = shown(w)
    during_the_last_tests(w, monkeypatch, lambda: w.ticket("set", "T-1", "--status", "todo", "--by", "user", "--comment", "One more case"))
    assert w.land("cart", "--reviewed", seen)[0] == 0
    code, said = w.give(goal="More", first=False)
    assert code == 0 and len(w.sent) == 2, said
    code, said = w.reviewed()
    assert code == 0 and "T-1 is done" in said and "def more" in (w.root / "shop.py").read_text() and not w.copy().exists()


@pytest.mark.parametrize("late", ["working", "finished", "replacement", "note", "sending", "logging"])
def test_land_leaves_a_dev_with_new_work_alone(w, monkeypatch, late):
    w.give()
    seen = shown(w)
    dev = dd.DevTerminal("cart", str(w.root))

    def other_turn():
        if late == "replacement":
            w.terminal()["labels"]["director.instance"] = "new"
        elif late == "note":
            w.dev("note", "cart", "One more thing")
        elif late == "sending":
            return
        else:
            w.turn("cart", "Continue")
            if late == "finished":
                w.finish()

    if late == "logging":
        monkeypatch.setattr(dd, "keep_log", lambda *args: other_turn())
    else:
        during_the_last_tests(w, monkeypatch, other_turn)
    if late == "sending":
        with dd.sole_sender(dev):
            code, said = w.land("cart", "--reviewed", seen)
    else:
        code, said = w.land("cart", "--reviewed", seen)
    assert code == 2 and "merged into main" in said and "stays open" in said, said
    assert "dev is closed" not in said and w.terminal() and w.copy().exists()
    assert w.tickets()["T-1"]["status"] == "review"
    assert (w.root / "shop.py").read_text() == GOOD


def test_land_checks_the_turn_again_after_the_ticket_write(w, monkeypatch):
    w.give()
    seen, close = shown(w), dd.close_tickets

    def close_then_continue(*args):
        taken = close(*args)
        w.turn("cart", "Continue")
        w.finish()
        return taken

    monkeypatch.setattr(dd, "close_tickets", close_then_continue)
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 2 and "stays open" in said and w.terminal() and w.copy().exists()
    assert w.land()[0] == 2 and w.terminal() and w.copy().exists()


def test_a_ticket_paused_during_the_last_tests_keeps_its_dev(w, monkeypatch):
    w.give()
    seen = shown(w)
    during_the_last_tests(w, monkeypatch, lambda: w.ticket("set", "T-1", "--paused", "yes", "--by", "user"))
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 2 and "is merged into main, and the tests pass there. The user paused T-1 since, so nothing was closed." in said, said
    assert w.terminal() and w.copy().exists() and w.tickets()["T-1"]["status"] == "review"
    w.ticket("set", "T-1", "--paused", "no", "--by", "user")
    code, said = w.land()
    assert code == 0 and "T-1 is done, its dev is closed." in said and not w.copy().exists()


def test_a_ticket_that_was_in_todo_is_closed_too(w, monkeypatch):
    w.give()
    w.ticket("add", "In the same work", "--assignee", "dev", "--dev", "cart")
    seen = shown(w)

    def dies(*_):
        raise SystemExit(143)
    with monkeypatch.context() as patch:
        patch.setattr(dd, "close_task", dies)
        assert w.land("cart", "--reviewed", seen)[0] == 143
    code, said = w.land()
    assert code == 0 and "T-1, T-2 is done" in said and {row["status"] for row in w.tickets().values()} == {"done"}, said


def test_a_ticket_added_during_the_last_tests_keeps_the_dev(w, monkeypatch):
    w.give()
    seen = shown(w)
    during_the_last_tests(w, monkeypatch, lambda: w.ticket("add", "Next", "--assignee", "dev", "--dev", "cart", "--status", "doing"))
    code, said = w.land("cart", "--reviewed", seen)
    assert code == 0 and "T-1 is done.\nIts dev and its copy stay, for T-2." in said and w.terminal() and w.copy().exists(), said
    assert w.tickets()["T-2"]["status"] == "doing"


def test_with_branches_a_ticket_taken_back_is_left_too(w, monkeypatch):
    w.settings(branches=True)
    w.give()
    seen, real = shown(w), dd.feature_branch

    def branch(*args):
        w.ticket("set", "T-1", "--status", "todo", "--assignee", "user", "--by", "user")
        return real(*args)
    monkeypatch.setattr(dd, "feature_branch", branch)
    code, said = w.land("cart", "--reviewed", seen)
    row = w.tickets()["T-1"]
    assert code == 0 and "cart is ready on the branch feat/t-1-cart" in said and "tell the user that this work is ready" in said, said
    assert (row["status"], row["assignee"]) == ("todo", "user") and "stays in review" not in said and not w.copy().exists()


# ---- the tests count only on the branch that has the merge


def stopped_after_the_merge(w, monkeypatch):
    """A rule on main refuses the work, and land is stopped before it knows."""
    w.give()
    w.write("test_rules.py", "import os\nimport unittest\n\n\nclass T(unittest.TestCase):\n    def test_it(self):\n        self.assertFalse(os.path.exists('shop.py'))\n")
    w.git("add", "-A")
    w.git("commit", "-qm", "A rule on main")
    seen = shown(w)

    def dies(*_):
        raise SystemExit(143)
    with monkeypatch.context() as patch:
        patch.setattr(dd, "failed_check", dies)
        assert w.land("cart", "--reviewed", seen)[0] == 143


def test_a_merge_is_not_tested_on_another_branch(w, monkeypatch):
    stopped_after_the_merge(w, monkeypatch)
    w.git("switch", "-qc", "other", "director/cart")  # it has the work, and not the rule
    text = refused(w, "cart is merged into main, and the main folder is on other now. Nothing was closed. Ask the user to go back to main")
    assert "director-dev land cart again" in text and w.copy().exists() and w.terminal() and w.git("branch", "--show-current") == "other"
    w.git("switch", "-q", "main")
    code, text = w.land()
    assert code == 2 and "This fails once cart is merged. The merge was undone." in text and w.copy().exists()


@pytest.mark.parametrize("passes", [True, False])
def test_a_branch_changed_during_the_last_tests_proves_nothing(w, monkeypatch, passes):
    w.give()
    seen = shown(w)

    def tests(folder, checks):  # pylint: disable=unused-argument
        w.git("switch", "-qc", "other")
        return "" if passes else "`tests` failed"
    with monkeypatch.context() as patch:
        patch.setattr(dd, "failed_check", tests)
        code, text = w.land("cart", "--reviewed", seen)
    assert code == 2 and "the main folder is on other now" in text and w.tickets()["T-1"]["status"] == "review" and w.copy().exists(), text
    w.git("switch", "-q", "main")
    assert w.land()[0] == 0 and w.tickets()["T-1"]["status"] == "done"


def test_a_commit_made_on_main_during_the_last_tests_is_tested_too(w, monkeypatch):
    w.give()
    seen = shown(w)
    during_the_last_tests(w, monkeypatch, lambda: w.git("commit", "-q", "--allow-empty", "-m", "By the user"))
    code, text = w.land("cart", "--reviewed", seen)
    assert code == 2 and "main changed while the tests of cart ran there" in text and w.tickets()["T-1"]["status"] == "review" and w.copy().exists(), text
    assert w.land()[0] == 0 and w.tickets()["T-1"]["status"] == "done"


def test_branches_turned_on_during_the_tests_stop_the_merge(w, monkeypatch):
    w.give()
    _, said = w.land()
    real = dd.failed_check

    def tests(folder, checks):
        w.settings(branches=True)
        return real(folder, checks)
    monkeypatch.setattr(dd, "failed_check", tests)
    seen = re.search(r"--reviewed (\w+)", said)[1]
    refused(w, "The settings changed in the meantime. Nothing was merged.", "--reviewed", seen, "--check", "true")
    code, said = w.land("cart", "--reviewed", seen, "--check", "true")
    assert code == 0 and "ready on the branch feat/t-1-cart" in said


# ---- a mandate that ends in the last moments


@pytest.fixture
def away(w):
    w.ticket("add", "Add the discount", "--assignee", "dev")
    return w.away("T-1", until=1800)


def at(monkeypatch, seconds):
    monkeypatch.setattr(time, "time", lambda: seconds)
    monkeypatch.setattr(time, "time_ns", lambda: int(seconds * 10**9))


@pytest.mark.parametrize("how", ["time", "stop"])
@pytest.mark.parametrize("branches", [False, True])
def test_nothing_is_merged_once_the_mandate_has_ended(w, away, monkeypatch, how, branches):
    w.settings(branches=branches)
    w.give("cart", "--ticket", "T-1", "--mandate", "M-1")
    seen, real, calls = shown(w, "--mandate", "M-1"), dd.submodule_commits, []

    def slow(work):
        calls.append(work)
        if len(calls) == 2:
            if how == "time":
                at(monkeypatch, away["until"] + 1)
            else:
                dd.away_command(dd.parser().parse_args(["away", "stop", "M-1", "--revision", "1"]))
        return real(work)
    monkeypatch.setattr(dd, "submodule_commits", slow)
    before = w.git("rev-parse", "main")
    code, said = w.land("cart", "--reviewed", seen, "--mandate", "M-1")
    assert code and "Dispatch on hold" in said and len(calls) == 2
    assert w.git("rev-parse", "main") == before and w.tickets()["T-1"]["status"] == "review" and "feat/" not in w.git("branch")


def test_a_merge_that_began_is_finished_after_the_mandate(w, away, monkeypatch):
    w.give("cart", "--ticket", "T-1", "--mandate", "M-1")
    seen = shown(w, "--mandate", "M-1")
    during_the_last_tests(w, monkeypatch, lambda: at(monkeypatch, away["until"] + 1))
    assert "is merged into main" in w.land("cart", "--reviewed", seen, "--mandate", "M-1")[1] and w.tickets()["T-1"]["status"] == "done"


@pytest.mark.parametrize("how", ["time", "stop"])
def test_no_reminder_is_sent_once_the_mandate_has_ended(w, away, monkeypatch, how):
    w.give("cart", "--ticket", "T-1", "--mandate", "M-1")
    w.dev("note", "cart", "Check this")
    dev, sent = w.terminal(), len(w.sent)
    target = json.dumps({"instance": dev["labels"]["director.instance"], **{key: dev[key] for key in ("address", "created_ms", "turn")}})
    real = time.time()

    def prompt(_):
        if how == "time":
            at(monkeypatch, away["until"] + 1)
        else:
            dd.away_command(dd.parser().parse_args(["away", "stop", "M-1", "--revision", "1"]))
        return False
    monkeypatch.setattr(dd, "holds_draft", prompt)
    code, said = w.dev("inbox", "cart", "--deliver", target, "--mandate", "M-1")
    assert code == 0 and '"sent": false' in said and len(w.sent) == sent
    box = json.loads(next((w.data / "inboxes").glob("*/cart.json")).read_text())
    assert box["notes"][0] == {**box["notes"][0], "state": "pending", "reminded": False, "attempts": 0} and "last_send" not in box
    # The user is back: the same reminder leaves.
    at(monkeypatch, real)
    dd.away_command(dd.parser().parse_args(["away", "resume", "M-1"]))
    monkeypatch.setattr(dd, "holds_draft", lambda _: False)
    assert '"sent": true' in w.dev("inbox", "cart", "--deliver", target)[1] and len(w.sent) == sent + 1
