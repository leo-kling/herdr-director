"""Free space: what Director empties in the devs' copies, and all it must leave alone. Real Git repositories in temporary folders."""
import fcntl
import json
import os
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from helpers.tasks import World, dd

disk = dd.disk()
TAG = "Signature: 8a477f597d28d172789f06886806bc55\n# made by a test\n"
MB = 1_000_000


@pytest.fixture
def w(tmp_path, monkeypatch, capsys, caplog):
    w = World(tmp_path, monkeypatch, capsys, caplog)
    monkeypatch.setattr(dd, "plan_of", lambda spec: dd.Plan())  # The stand-in dev needs no account.
    w.write(".gitignore", "target/\nnode_modules/\n.venv/\nbuild/\nmixed/*\n!mixed/keep\n")
    w.git("commit", "-qam", "Ignore")
    w.free = 5_000 * MB  # under the 20 GB of the default
    monkeypatch.setattr(disk, "free", lambda path: w.free() if callable(w.free) else w.free)
    return w


def old(folder, hours=2):
    """As if nothing had been written there for a while."""
    then = time.time() - hours * 3600
    for where, folders, files in os.walk(folder, topdown=False):
        for name in (*folders, *files):
            os.utime(os.path.join(where, name), (then, then), follow_symlinks=False)
    os.utime(folder, (then, then))
    return folder


def fill(folder, tag=TAG, size=100_000):
    (folder / "debug").mkdir(parents=True)
    (folder / "debug/app").write_bytes(b"x" * size)
    (folder / "debug/.cargo-lock").touch()
    if tag:
        (folder / "CACHEDIR.TAG").write_text(tag)
    return old(folder)


def copy(w, slug="cart", cache="target", **more):
    if not w.copy(slug).exists():
        dd.worktree_add(w.root, slug)
    return fill(w.copy(slug) / cache, **more) if cache else w.copy(slug)


def names(w, *caches):
    w.settings(dev={"caches": list(caches)})


def clean(w, *args, code=0):
    got, said = w.dev("worktree", "clean", *args)
    assert got == code, said
    return said


def left(w, slug="cart"):
    """Nothing of the cleaning itself stays in the copy, and Git sees no change."""
    return not (w.copy(slug) / ".director").exists() and w.git("status", "--porcelain", cwd=w.copy(slug)) == ""


# ---------------------------------------------------------------- what is emptied


def test_a_tagged_cache_is_emptied_and_the_work_stays(w):
    target = copy(w)
    code = w.copy() / "new.py"
    code.write_text("not committed\n")
    main = fill(w.root / "target")
    data = json.loads(w.dev("worktree", "clean", "--json")[1].splitlines()[0])
    assert [(row["slug"], row["path"]) for row in data["cleaned"]] == [("cart", "target")] and data["cleaned"][0]["size"] >= 100_000
    assert not target.exists() and code.read_text() == "not committed\n" and not (w.copy() / ".director").exists()
    assert main.is_dir(), "never in the main folder"


def test_clean_shows_saved_local_files_separately_and_never_empties_them(w):
    target = copy(w)
    saved = [w.run_folder() / "left", w.run_folder("done") / "left-2"]
    for folder in saved:
        fill(folder / "target")
    fill(w.run_folder() / "left-alone/target")
    (w.run_folder() / "left-3").symlink_to(saved[1])
    said = clean(w, "--dry-run")
    assert all(str(folder) in said for folder in saved) and "left-alone" not in said
    assert target.exists()
    assert str(saved[1]) in clean(w, "done", code=1)
    data = json.loads(clean(w, "--json").splitlines()[0])
    assert data["saved"] == list(map(str, saved)) and not target.exists()
    assert all((folder / "target/debug/app").exists() for folder in saved)


def test_a_cache_in_a_folder_of_the_project_and_with_a_strange_name(w):
    made = copy(w, cache="crates/été 'x'\n%2F:(top)/target")
    clean(w)
    assert not made.exists() and made.parent.is_dir()


def test_a_folder_without_a_tag_needs_its_name_in_the_list(w):
    build, modules, venv = copy(w, cache="build", tag=""), copy(w, cache="node_modules"), copy(w, cache=".venv")
    (venv / "pyvenv.cfg").touch()
    old(venv)
    clean(w)
    assert build.exists() and modules.exists() and venv.exists(), "a tag does not make these two a cache"
    names(w, "build", "node_modules/")
    clean(w)
    assert not build.exists() and not modules.exists() and venv.exists() and left(w)


@pytest.mark.parametrize("tag", ["Signature: something else\n", "", "x" + TAG])
def test_a_wrong_tag_says_nothing(w, tag):
    target = copy(w, tag=tag)
    clean(w)
    assert target.exists()
    (target / "CACHEDIR.TAG").write_text(TAG)
    old(target)
    clean(w)
    assert not target.exists(), "the right one does"


def test_a_link_as_a_tag_says_nothing(w):
    target = copy(w, tag="")
    (w.root / "tag").write_text(TAG)
    (target / "CACHEDIR.TAG").symlink_to(w.root / "tag")
    old(target)
    clean(w)
    assert target.exists()


# ---------------------------------------------------------------- what is no cache


@pytest.mark.parametrize("staged", [False, True])
def test_a_tracked_file_inside_keeps_the_folder(w, staged):
    target = copy(w)
    (target / "notes.md").write_text("mine\n")
    w.git("add", "-f", "target/notes.md", cwd=w.copy())
    if not staged:
        w.git("commit", "-qm", "Notes", cwd=w.copy())
        w.git("rm", "-q", "--cached", "target/notes.md", cwd=w.copy())  # HEAD still has it
    old(target)
    names(w, "target")
    assert "holds files of the project" in clean(w)
    assert (target / "notes.md").read_text() == "mine\n" and (target / "debug/app").exists()


def test_a_file_git_does_not_ignore_keeps_the_folder(w):
    mixed = copy(w, cache="mixed")
    (mixed / "keep").write_text("mine\n")
    old(mixed)
    loose = copy(w, cache="loose")
    names(w, "mixed", "loose")
    assert clean(w).count("Git does not ignore") == 2
    assert (mixed / "keep").exists() and loose.exists()


def test_links_are_never_followed(w, tmp_path):
    outside = fill(tmp_path / "outside/target")
    copy(w, cache="")
    (w.copy() / "target").symlink_to(outside)
    (w.copy() / "build").symlink_to(outside.parent)
    names(w, "target", "build/target")
    assert clean(w).count("it is a link") == 2
    assert (outside / "debug/app").exists() and (w.copy() / "target").is_symlink()


@pytest.mark.parametrize("inside", ["cart", "."])
def test_a_copy_behind_a_link_is_left_alone(w, tmp_path, inside):
    copy(w)
    link = w.copy().parent / inside
    away = link.rename(tmp_path / "away")
    link.symlink_to(away)
    said = [clean(w), clean(w, "cart")]
    assert (w.copy() / "target/debug/app").exists() and all("it is a link" in words for words in said), said


def test_a_link_inside_a_cache_goes_without_what_it_names(w, tmp_path):
    outside = fill(tmp_path / "outside")
    target = copy(w)
    (target / "link").symlink_to(outside)
    old(target)
    clean(w)
    assert not target.exists() and (outside / "debug/app").exists()


@pytest.mark.parametrize("name", ["..", "../other/target", "target/../../x", "/tmp", "~/x", ".git", "a/.GIT/b", ".", "", ".director", "a\0b"])
def test_a_name_that_leaves_the_copy_is_refused(w, name):
    copy(w, "other")
    target = copy(w)
    names(w, name)
    said = clean(w, "cart")
    assert "is not a folder of the copy" in said and not target.exists(), "the others are still emptied"
    assert (w.copy("other") / "target").exists() and (w.copy() / ".git").exists()


def test_a_git_repository_inside_keeps_the_folder(w):
    target = copy(w)
    (target / "debug/tool/.git").mkdir(parents=True)
    old(target)
    assert "Git repository" in clean(w)
    assert target.exists()


def test_a_folder_that_cannot_be_read_keeps_the_whole(w):
    target = copy(w)
    closed = target / "debug/closed"
    closed.mkdir()
    old(target)
    closed.chmod(0)
    try:
        assert "cannot be read" in clean(w)
        assert (target / "debug/app").exists()
    finally:
        closed.chmod(0o755)


def test_another_disk_keeps_the_folder(w, monkeypatch):
    target = copy(w)
    real = os.lstat

    def elsewhere(path, **more):
        info = real(path, **more)
        if str(path).endswith("/cart"):  # the cache is a disk of its own
            return SimpleNamespace(**{**{name: getattr(info, name) for name in dir(info) if name.startswith("st_")}, "st_dev": info.st_dev + 1})
        return info
    monkeypatch.setattr(disk.os, "lstat", elsewhere)
    assert "it is on another disk" in clean(w)
    assert target.exists()


# ---------------------------------------------------------------- which copies


def test_a_copy_with_a_live_dev_is_left_alone(w):
    copy(w)
    w.hc("run", "--name", "dr-cart", "--cwd", str(w.copy()), *[part for label in ("role=dev", f"project={w.root}", "slug=cart", "task=x")
                                                               for part in ("--label", "director." + label)])
    assert "a dev runs there" in clean(w)
    assert (w.copy() / "target").exists()


def test_without_an_answer_from_herdr_everything_stays(w, monkeypatch):
    copy(w)
    monkeypatch.setattr(dd, "hc_call", lambda *args, timeout=2: subprocess.CompletedProcess(["hc"], 1, "", ""))
    assert "cannot tell whether a dev runs there" in clean(w)
    assert (w.copy() / "target").exists()


@pytest.mark.parametrize("change, said", [(["pause", "T-1"], "paused"), (["set", "T-1", "--activity", "reviewing"], "the lead is at work")])
def test_a_paused_ticket_or_a_lead_at_review_keeps_the_copy(w, change, said):
    copy(w)
    w.ticket("add", "Cart", "--assignee", "dev", "--dev", "cart")
    if change[0] == "pause":
        path = w.root / ".director/tickets.json"
        data = json.loads(path.read_text())
        data["tickets"][0].update(paused_at="2026-12-26T10:00:00Z", paused_by="user")
        path.write_text(json.dumps(data))
    else:
        w.ticket(*change)
    assert said in clean(w)
    assert (w.copy() / "target").exists()


def test_tickets_that_cannot_be_read_keep_the_copy(w):
    copy(w)
    (w.root / ".director/tickets.json").write_text("{")
    assert "cannot read the tickets" in clean(w)
    assert (w.copy() / "target").exists()


def test_a_program_in_the_copy_keeps_it(w):
    copy(w)
    inside = w.copy() / "src été"
    inside.mkdir()
    with subprocess.Popen([sys.executable, "-c", "print(1, flush=True); input()"], cwd=inside, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as program:
        program.stdout.readline()
        assert f"a program runs there (process {program.pid})" in clean(w)
        program.communicate(b"\n")
    assert (w.copy() / "target").exists()
    clean(w)
    assert not (w.copy() / "target").exists()


def test_programs_that_cannot_be_listed_keep_the_copy(w, monkeypatch):
    copy(w)
    monkeypatch.setattr(disk, "running", dict)
    assert "cannot tell whether a program runs there" in clean(w)
    assert (w.copy() / "target").exists()


def test_a_lock_that_is_held_keeps_the_cache(w):
    target = copy(w)
    with open(target / "debug/.cargo-lock", "rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert "a build holds it" in clean(w)
    assert target.exists()
    clean(w)
    assert not target.exists()


def test_a_recent_write_keeps_the_cache(w):
    target = copy(w)
    os.utime(target / "debug/app", (time.time() - 600,) * 2)
    assert "written in the last 15 minutes" in clean(w)
    assert target.exists()


def test_another_command_at_work_on_the_copy_keeps_it(w):
    copy(w)
    with dd.task_record(w.root, "cart"):
        assert "a command works on it" in clean(w)
    assert (w.copy() / "target").exists()


def test_a_worktree_elsewhere_is_not_a_copy(w, tmp_path):
    w.git("worktree", "add", "-q", "-b", "mine", str(tmp_path / "mine"))
    target = fill(tmp_path / "mine/target")
    clean(w)
    assert "No copy named mine" in clean(w, "mine", code=1)
    assert target.exists()


def test_a_copy_replaced_by_a_link_is_left_alone(w, tmp_path):
    copy(w)
    w.copy().rename(tmp_path / "moved")
    w.copy().symlink_to(tmp_path / "moved")
    clean(w)
    assert (tmp_path / "moved/target").exists()


# ---------------------------------------------------------------- while it works


def test_a_folder_that_vanishes_is_no_error(w, monkeypatch):
    target, real = copy(w), disk.measure

    def vanish(folder, **more):
        size = real(folder, **more)
        disk.shutil.rmtree(target, ignore_errors=True)
        return size
    monkeypatch.setattr(disk, "measure", vanish)
    assert "is gone" in clean(w) and left(w)


@pytest.mark.parametrize("change, said", [("write", "it changed meanwhile"), ("track", "holds files of the project"), ("program", "a program runs there")])
def test_a_change_after_the_move_puts_the_cache_back(w, monkeypatch, change, said):
    target, real, started = copy(w), disk.move_aside, []

    def meanwhile(*args):
        moved = real(*args)
        if change == "write":
            (moved / "debug/new").touch()
        elif change == "track":
            blob = w.git("hash-object", "-w", "README.md")
            w.git("update-index", "--add", "--cacheinfo", f"100644,{blob},target/mine", cwd=w.copy())
        else:
            started.append(subprocess.Popen(["sleep", "60"], cwd=w.copy()))
        return moved
    monkeypatch.setattr(disk, "move_aside", meanwhile)
    try:
        assert said in clean(w)
    finally:
        for program in started:
            program.kill()
            program.wait()
    assert (target / "debug/app").exists() and not (w.copy() / ".director").exists()


def test_a_tool_that_made_a_new_cache_meanwhile_keeps_it(w, monkeypatch):
    target, real = copy(w), disk.move_aside

    def meanwhile(*args):
        moved = real(*args)
        (moved / "debug/new").touch()
        target.mkdir()
        (target / "fresh").touch()
        return moved
    monkeypatch.setattr(disk, "move_aside", meanwhile)
    clean(w)
    assert (target / "fresh").exists() and (w.copy() / ".director/cleaning").exists()
    monkeypatch.undo()
    old(w.copy() / ".director/cleaning")
    disk.finish(w.copy(), [])
    assert (target / "fresh").exists() and left(w), "the next one deletes what was moved"


@pytest.mark.parametrize("step, back", [("look_again", True), ("delete", False)])
def test_a_cleaning_that_was_stopped_is_put_right_by_the_next(w, monkeypatch, step, back):
    target = copy(w)
    with monkeypatch.context() as stopped:
        def stop(*args, **more):
            raise KeyboardInterrupt
        stopped.setattr(disk, step, stop)
        with pytest.raises(KeyboardInterrupt):
            w.dev("worktree", "clean")
    assert not target.exists() and (w.copy() / ".director/cleaning").is_dir()
    assert w.git("status", "--porcelain", cwd=w.copy()) == "", "what waits there is no change to commit"
    disk.finish(w.copy(), [])
    assert target.exists() is back and left(w)
    if back:
        assert (target / "debug/app").exists()
        clean(w)
        assert not target.exists()


def test_a_deletion_stopped_half_way_is_finished(w, monkeypatch):
    target = copy(w)
    with monkeypatch.context() as broken:
        broken.setattr(disk.shutil, "rmtree", lambda path: (_ for _ in ()).throw(PermissionError(1, "Operation not permitted")))
        assert "could not be deleted" in clean(w)
    assert not target.exists()
    w.free = 30_000 * MB
    clean(w, "cart")
    assert left(w)


def test_where_git_would_show_the_folder_put_aside_nothing_is_done(w):
    w.write(".gitignore", "target/\n!/.director/\n")
    w.git("commit", "-qam", "Bring it back")
    work = w.root / ".director/worktrees/cart"
    w.git("worktree", "add", "-q", "-b", "director/cart", str(work))
    target = fill(work / "target")
    assert "Git does not ignore .director/" in clean(w)
    assert target.exists() and not (work / ".director").exists()


# ---------------------------------------------------------------- the limit


def keep_free(w, text):
    (w.data / "disk.json").write_text(text)


def test_above_the_limit_only_a_copy_named_is_emptied(w):
    w.free = 25_000 * MB
    target = copy(w)
    assert "25 GB free" in clean(w) and target.exists()
    keep_free(w, '{"keep_free_gb": 30}')
    w.free = 25_000 * MB
    clean(w)
    assert not target.exists()
    w.free = 90_000 * MB
    copy(w)
    clean(w, "cart")
    assert not target.exists()


def test_a_limit_of_zero_turns_it_off(w):
    keep_free(w, '{"keep_free_gb": 0}')
    w.free = 1
    target = copy(w)
    copy(w, "other", cache="")
    assert "off" in clean(w)
    code, said = w.dev("start", "other", "--cwd", w.copy("other"), "--task", "x")
    assert code == 0 and "free" not in said and target.exists()


@pytest.mark.parametrize("text", ["{", "[]", '{"keep_free_gb": "20"}', '{"keep_free_gb": true}', '{"keep_free_gb": -1}', '{"keep_free_gb": NaN}', '{"keep_free_gb": null}'])
def test_a_broken_limit_empties_nothing(w, text):
    keep_free(w, text)
    target = copy(w)
    copy(w, "other", cache="")
    for args in ((), ("cart",)):
        assert "disk.json" in clean(w, *args, code=1)
    code, said = w.dev("start", "other", "--cwd", w.copy("other"), "--task", "x")
    assert code == 0 and "disk.json" in said and target.exists()


@pytest.mark.parametrize("state", ["{", {"caches": "build"}, {"caches": [1]}])
def test_a_broken_list_empties_nothing(w, state):
    target = copy(w)
    if state == "{":
        (w.data / "state.json").write_text(state)
    else:
        w.settings(dev=state)
    assert "state.json" in clean(w, "cart", code=1) and target.exists()


def test_the_oldest_work_goes_first_and_it_stops_when_there_is_room(w):
    for slug in ("new", "old", "middle"):
        copy(w, slug)
    for slug, hours in (("new", 1), ("middle", 5), ("old", 9)):
        git = w.git("rev-parse", "--absolute-git-dir", cwd=w.copy(slug))
        for name in ("logs/HEAD", "index"):
            os.utime(f"{git}/{name}", (time.time() - hours * 3600,) * 2)
    w.free = lambda: (15_000 + 3_000 * sum(not (w.copy(slug) / "target").exists() for slug in ("new", "middle", "old"))) * MB
    clean(w)
    assert [(w.copy(slug) / "target").exists() for slug in ("old", "middle", "new")] == [False, False, True]


def test_a_dry_run_changes_nothing(w):
    target = copy(w)
    w.ticket("add", "Cart", "--assignee", "dev", "--dev", "cart")
    said = clean(w, "--dry-run")
    assert "Would empty target in cart" in said and target.exists() and left(w)
    assert not next(iter(w.tickets().values())).get("comments")


def test_two_cleanings_do_not_meet(w):
    target = copy(w)
    with dd.only_one(w.data / "disk.lock", ""):
        assert "Another cleaning is at work" in clean(w, code=2)
    assert target.exists()


# ---------------------------------------------------------------- before a dev starts


def notice(w):
    path = w.root / ".director/disk.json"
    return json.loads(path.read_text()) if path.exists() else None


def test_a_start_makes_room_and_leaves_a_trace(w):
    target, mine = copy(w), copy(w, "other")
    w.ticket("add", "Cart", "--assignee", "dev", "--dev", "cart")
    w.free = lambda: (5_000 if target.exists() else 50_000) * MB
    code, said = w.dev("start", "other", "--cwd", w.copy("other"), "--task", "x")
    assert code == 0 and "Emptied target in cart" in said
    assert not target.exists() and mine.exists(), "the copy of the dev that starts keeps its cache"
    comments = json.dumps(next(iter(w.tickets().values())))
    assert "emptied target" in comments and "code was not touched" in comments
    assert notice(w) is None


def test_the_copy_where_the_dev_starts_keeps_its_cache_under_any_name(w):
    target = copy(w)
    code, _ = w.dev("start", "helper", "--cwd", w.copy(), "--task", "x")
    assert code == 0 and target.exists()


def test_a_dry_start_makes_no_room(w):
    target = copy(w)
    w.dev("start", "other", "--cwd", w.root, "--task", "x", "--dry-run")
    assert target.exists()


def test_give_makes_room_too(w):
    target = copy(w, "old")
    w.free = lambda: (5_000 if target.exists() else 50_000) * MB
    w.turns["cart"] = [w.work()]
    code, said = w.give()
    assert code == 0, said
    assert not target.exists()


def test_a_disk_that_stays_full_never_stops_a_dev(w):
    copy(w)
    copy(w, "other", cache="")
    code, said = w.dev("start", "other", "--cwd", w.copy("other"), "--task", "x")
    assert code == 0 and w.terminal("other")
    line = next(line for line in said.splitlines() if line.startswith("Only "))
    assert line.startswith("Only 5 GB free") and "20 GB" in line and "elsewhere" in line
    first = notice(w)
    assert first["text"].startswith("Only 5 GB free")
    dd.stop("other")
    w.dev("start", "other", "--cwd", w.copy("other"), "--task", "x")
    assert notice(w)["at"] == first["at"], "the same trouble is told once"
    dd.stop("other")
    w.free = 50_000 * MB
    w.dev("start", "other", "--cwd", w.copy("other"), "--task", "x")
    assert notice(w) is None


def test_what_takes_the_most_room_is_named(w, monkeypatch):
    copy(w)
    copy(w, "large", size=3 * MB)
    monkeypatch.setattr(disk, "running", dict)  # nothing can be emptied
    w.free = 19_999 * MB
    _, said = w.dev("worktree", "clean")
    assert "the copy large takes the most room" in said and "elsewhere" not in said


@pytest.mark.parametrize("error", [OSError("no"), ValueError("no"), RuntimeError("no"), subprocess.TimeoutExpired("git", 1)])
def test_a_fault_while_making_room_never_stops_a_dev(w, monkeypatch, error):
    copy(w)
    monkeypatch.setattr(disk, "find", lambda *args: (_ for _ in ()).throw(error))
    code, said = w.dev("start", "other", "--cwd", copy(w, "other", cache=""), "--task", "x")
    assert code == 0 and "Director could not make room" in said


# ---------------------------------------------------------------- sizes


def test_ls_shows_sizes_only_when_asked(w):
    target = copy(w, size=1 * MB)
    os.link(target / "debug/app", target / "debug/again")
    os.link(target / "debug/app", w.copy() / "outside")
    plain = json.loads(w.dev("worktree", "ls", "--json")[1])
    assert "size" not in plain[0] and "GB" not in w.dev("worktree", "ls")[1]
    row = json.loads(w.dev("worktree", "ls", "--size", "--json")[1])[0]
    assert {**row, **plain[0]} == row
    assert [cache["path"] for cache in row["caches"]] == ["target"] and MB <= row["caches"][0]["size"] <= 1.2 * MB
    assert row["caches"][0]["size"] <= row["size"] < 2 * MB, "three names, one file"
    assert row["size_complete"] is True
    assert "MB in caches" in w.dev("worktree", "ls", "--size")[1]


def test_sizes_say_when_a_folder_could_not_be_read(w):
    closed = copy(w) / "closed"
    closed.mkdir(0)
    try:
        assert json.loads(w.dev("worktree", "ls", "--size", "--json")[1])[0]["size_complete"] is False
        assert "at least" in w.dev("worktree", "ls", "--size")[1]
    finally:
        closed.chmod(0o755)


def test_python_and_pytest_caches_need_only_generated_files(w):
    w.write(".gitignore", "__pycache__/\napp/.pytest_cache/\n")
    w.git("commit", "-qam", "Ignore test output")
    work = copy(w, cache="")
    for path in ("app/__pycache__/main.cpython-312.pyc", ".pytest_cache/v/cache/nodeids",
                 "__pycache__/draft.py", "app/.pytest_cache/report.md"):
        (work / path).parent.mkdir(parents=True, exist_ok=True)
        (work / path).touch()
    (work / ".pytest_cache/.gitignore").write_text("# Created by pytest automatically.\n*\n")
    old(work)
    clean(w)
    assert not (work / "app/__pycache__").exists() and not (work / ".pytest_cache").exists()
    assert (work / "__pycache__/draft.py").exists() and (work / "app/.pytest_cache/report.md").exists()
