"""director-dev worktree and the project commands of director-dev context, on real Git repositories."""
import json
import os
import runpy
import shutil
import stat
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

DEV = Path(__file__).resolve().parents[1] / "mods/director/bin/director-dev"
FAKE_HC = """#!{python}
import json, os, sys
devs = json.loads(os.environ.get("FAKE_DEVS", "[]"))
if os.environ.get("HC_DOWN"):
    sys.exit(1)
if sys.argv[1] == "ls":
    print(json.dumps({{"terminals": [{{"name": d["name"], "address": d["address"]}} for d in devs]}}))
else:
    found = [d for d in devs if d["name"] == sys.argv[2]]
    print(json.dumps(found[0]) if found else "")
    sys.exit(0 if found else 3)
"""


def put(path, text="x\n", mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(mode)
    return path


@pytest.fixture
def lab(tmp_path):
    base = tmp_path.resolve()
    root, home, bins = base / "Boutique été acme-shop", base / "home", base / "bin"
    for folder in (root, home, bins):
        folder.mkdir()
    put(bins / "hc", FAKE_HC.format(python=sys.executable), 0o755)
    # Only Git and the fakes: no mise, whatever this computer has.
    git = shutil.which("git")
    env = {"PATH": f"{bins}:{os.defpath}", "HOME": str(home), "HERDR_APP_HOME": str(base / "herdr"), "PYTHONUTF8": "1",
           "PYTHONDONTWRITEBYTECODE": "1", "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "Sam",
           "GIT_AUTHOR_EMAIL": "you@example.com", "GIT_COMMITTER_NAME": "Sam", "GIT_COMMITTER_EMAIL": "you@example.com",
           "GIT_ALLOW_PROTOCOL": "file"}

    def run(*args, cwd=root, code=0):
        result = subprocess.run([str(a) for a in args], cwd=cwd, env=env, text=True, capture_output=True, timeout=30)
        assert result.returncode == code, (result.stderr, result.stdout)
        return result.stdout if not code else result.stderr

    def commit(cwd=root, message="Change", **files):
        for name, text in files.items():
            put(cwd / name.replace("__", "."), text)
        run(git, "add", "-A", cwd=cwd)
        run(git, "commit", "-q", "--allow-empty", "-m", message, cwd=cwd)
        return run(git, "rev-parse", "HEAD", cwd=cwd).strip()

    p = SimpleNamespace(root=root, home=home, bins=bins, env=env, run=run, commit=commit, base=base,
                        copies=root / ".director/worktrees", runs=root / ".director/runs",
                        git=lambda *a, **k: run(git, *a, **k),
                        cli=lambda *a, **k: run(sys.executable, DEV, *a, **k))
    p.add = lambda slug, *a, **k: json.loads(p.cli("worktree", "add", slug, *a, "--json", **k))
    p.git("init", "-q", "-b", "trunk")
    commit(readme="acme-shop\n", __gitignore=".env*\n!.env.example\nmise.local.toml\nsecrets/\nnode_modules/\nvendor/\n.venv/\n")
    return p


# ---------------------------------------------------------------- add


def test_add_makes_the_copy_the_branch_and_the_run_folder(lab):
    put(lab.root / ".env", "KEY=s3cret\n", 0o600)
    put(lab.root / ".env.local", "OTHER=s3cret\n")
    put(lab.root / "mise.local.toml", "[env]\n")
    put(lab.root / "app/.env", "not at the root\n")
    text = lab.cli("worktree", "add", "fix-cart")
    work = lab.copies / "fix-cart"
    head = lab.git("rev-parse", "HEAD").strip()
    assert text.splitlines() == [f"Copy: {work}", "Branch: director/fix-cart", f"Base: trunk at {head}",
                                 f"Run folder: {lab.runs / 'fix-cart'}", "Copied: .env, .env.local, mise.local.toml"]
    assert "s3cret" not in text
    assert lab.git("branch", "--show-current", cwd=work).strip() == "director/fix-cart"
    assert (work / ".env").read_text() == "KEY=s3cret\n" and stat.S_IMODE((work / ".env").stat().st_mode) == 0o600
    assert not (work / "app/.env").exists()
    # .director/ stays out of Git without touching the project's .gitignore, and once only.
    lab.add("second")
    assert lab.git("status", "--porcelain") == ""
    assert (lab.root / ".git/info/exclude").read_text().count("/.director/") == 1


def test_add_from_a_copy_or_a_subfolder_uses_the_main_checkout(lab):
    lab.git("switch", "-q", "-c", "feature/été")
    lab.add("one")
    lab.commit(cwd=lab.copies / "one", new="one\n")
    data = lab.add("two", cwd=lab.copies / "one")
    assert data["path"] == str(lab.copies / "two") and data["base"] == "feature/été"
    assert data["commit"] == lab.git("rev-parse", "HEAD").strip()
    put(lab.root / "src/a.js")
    assert lab.add("three", cwd=lab.root / "src")["path"] == str(lab.copies / "three")


def test_add_refuses_what_exists(lab):
    lab.add("one")
    assert "already exists" in lab.cli("worktree", "add", "one", code=1)
    lab.git("branch", "director/two")
    assert "director/two already exists" in lab.cli("worktree", "add", "two", code=1)
    assert "already exists" in lab.cli("worktree", "add", "three", "--branch", "trunk", code=1)
    assert "Not a branch name" in lab.cli("worktree", "add", "three", "--branch", "a..b", code=1)
    assert "slug" in lab.cli("worktree", "add", "Not/A Slug", code=1)
    put(lab.copies / "four/file")
    assert "already exists" in lab.cli("worktree", "add", "four", code=1)
    # A folder deleted by hand is still registered in Git.
    shutil.rmtree(lab.copies / "one")
    lab.git("branch", "-m", "director/one", "kept")
    assert "worktree remove one" in lab.cli("worktree", "add", "one", code=1)
    assert sorted(p.name for p in lab.copies.iterdir()) == ["four"]


def test_add_refuses_an_unfinished_merge_or_rebase(lab):
    lab.git("switch", "-q", "-c", "side")
    lab.commit(readme="side\n")
    lab.git("switch", "-q", "trunk")
    lab.commit(readme="trunk\n")
    lab.git("merge", "side", code=1)
    assert "middle of a merge" in lab.cli("worktree", "add", "one", code=1)
    lab.git("merge", "--abort")
    lab.git("rebase", "side", code=1)
    assert "middle of a rebase" in lab.cli("worktree", "add", "one", code=1)
    assert not lab.copies.exists()
    lab.git("rebase", "--abort")
    lab.add("one")


def test_add_on_a_detached_head_needs_a_base(lab):
    lab.commit(message="Second")
    lab.git("switch", "-q", "--detach", "HEAD~1")
    assert "--base" in lab.cli("worktree", "add", "one", code=1)
    data = lab.add("one", "--base", "HEAD")
    assert data["base"] == data["commit"] == lab.git("rev-parse", "HEAD").strip()
    assert lab.add("two", "--base", "trunk")["base"] == "trunk"
    assert "No such commit" in lab.cli("worktree", "add", "three", "--base", "nowhere", code=1)
    assert "Removed" in lab.cli("worktree", "remove", "one")


def test_add_outside_git_in_a_bare_repository_or_without_commit(lab):
    plain = lab.base / "plain"
    plain.mkdir()
    assert "not a Git checkout" in lab.cli("worktree", "add", "one", cwd=plain, code=1)
    lab.git("init", "-q", "--bare", "shop.git", cwd=plain)
    assert "not a Git checkout" in lab.cli("worktree", "add", "one", cwd=plain / "shop.git", code=1)
    lab.git("init", "-q", cwd=plain)
    assert "no commit yet" in lab.cli("worktree", "add", "one", cwd=plain, code=1)


def test_add_from_a_remote_branch_sets_no_upstream(lab):
    lab.git("clone", "-q", "--bare", lab.root, lab.base / "origin.git")
    lab.git("remote", "add", "origin", lab.base / "origin.git")
    lab.git("fetch", "-q", "origin")
    assert lab.add("one", "--base", "origin/trunk")["base"] == "origin/trunk"
    assert "no upstream" in lab.git("rev-parse", "--abbrev-ref", "@{upstream}", cwd=lab.copies / "one", code=128)


def test_add_refuses_a_linked_director_folder(lab):
    outside = lab.base / "outside"
    outside.mkdir()
    (lab.root / ".director").mkdir()
    (lab.root / ".director/worktrees").symlink_to(outside)
    assert "is a link" in lab.cli("worktree", "add", "one", code=1)
    assert not list(outside.iterdir())


def test_add_says_when_the_project_brings_director_back_into_git(lab):
    lab.commit(__gitignore="!/.director/\n")
    assert "does not ignore .director/" in lab.cli("worktree", "add", "one", code=1)
    assert not lab.git("branch", "--list", "director/*")


def test_the_run_folder_can_hold_a_brief(lab):
    put(lab.runs / "one/brief.md")
    assert "(already holds brief.md)" in lab.cli("worktree", "add", "one")
    assert (lab.runs / "one/brief.md").read_text() == "x\n"


# ---------------------------------------------------------------- local files


def test_links_never_lead_out_of_the_project(lab):
    put(lab.base / "shared.env", "s3cret\n")
    (lab.root / ".env").symlink_to("../shared.env")
    (lab.root / ".env.gone").symlink_to("nowhere")
    put(lab.root / "secrets/dev.env", "inside\n")
    (lab.root / ".env.in").symlink_to("secrets/dev.env")
    (lab.root / ".env.absolute").symlink_to(lab.root / "secrets/dev.env")
    data = lab.add("one")
    work = lab.copies / "one"
    assert {row["name"]: row["reason"] for row in data["skipped"]} == {
        ".env": "a link out of the project", ".env.gone": "a broken link"}
    assert not os.path.lexists(work / ".env")
    for name in (".env.in", ".env.absolute"):  # their target is not in the copy: a file of its own
        assert not (work / name).is_symlink() and (work / name).read_text() == "inside\n"


def test_a_dev_never_gets_the_token_of_a_chat_bot(lab):
    a2a = SimpleNamespace(**runpy.run_path(str(DEV.with_name("director-a2a"))))
    data = lab.base / "herdr/data/director"
    data.mkdir(parents=True)
    store = a2a.Store(data, str(lab.root))
    conn = {"id": "team", "provider": "discord", "token_env": "DISCORD_BOT_TOKEN", "token_in": "env_file", "enabled": False, "channels": [], "allowed": [], "rights": {}, "limits": {}, "key": "k"}
    with store.edit() as box:
        box.data["connections"].append(conn)
        a2a.left_behind(box.data, {**conn, "token_env": "OLD_BOT"})  # its name before, still in .env
    text = "# shop\r\nAPI=1\r\nexport DISCORD_BOT_TOKEN='fake-token'\r\nOLD_BOT=fake-old\r\nNOTE=caf\u00e9"
    put(lab.root / ".env", text, 0o600)
    (lab.root / ".env").write_bytes(text.encode("latin-1"))
    put(lab.root / ".env.local", "DISCORD_BOT_TOKEN=fake-token\nB=2\n")
    put(lab.root / "secrets/dev.env", "DISCORD_BOT_TOKEN=fake-token\nC=3\n")
    (lab.root / ".env.in").symlink_to("secrets/dev.env")
    assert sorted(lab.add("one")["copied"]) == [".env", ".env.in", ".env.local"]
    work = lab.copies / "one"
    assert (work / ".env").read_bytes() == b"# shop\r\nAPI=1\r\nNOTE=caf\xe9" and stat.S_IMODE((work / ".env").stat().st_mode) == 0o600
    assert (work / ".env.local").read_text() == "B=2\n" and (work / ".env.in").read_text() == "C=3\n"
    assert "fake-token" in (lab.root / ".env").read_text("latin-1")
    (data / "a2a" / f"{a2a.key_of(str(lab.root))}.json").write_text("{broken")
    data = lab.add("two")
    assert data["copied"] == [] and all("may hold an A2A token" in row["reason"] for row in data["skipped"]) and len(data["skipped"]) == 3


def test_worktreeinclude_chooses_the_files(lab):
    lab.commit(__worktreeinclude="# local\n.env\n**/token.json\nnode_modules/\nvendor/**/config.json\nreadme\nnotes.txt\n")
    put(lab.root / ".env")
    put(lab.root / ".env.local")
    put(lab.root / "app/.env")
    put(lab.root / "notes.txt")  # matched, but not ignored: Git would offer to commit it
    put(lab.root / "secrets/token.json")  # inside an ignored folder no pattern names
    put(lab.root / "node_modules/eslint/run.js", mode=0o755)
    put(lab.root / "node_modules/.bin/keep")
    (lab.root / "node_modules/.bin/eslint").symlink_to("../eslint/run.js")
    put(lab.root / "vendor/pay/config.json")
    put(lab.root / "vendor/pay/big.bin")
    data = lab.add("one")
    work = lab.copies / "one"
    assert sorted(data["copied"]) == [".env", "app/.env", "node_modules/", "vendor/pay/config.json"]
    assert data["skipped"] == []
    assert os.readlink(work / "node_modules/.bin/eslint") == "../eslint/run.js"
    assert os.access(work / "node_modules/eslint/run.js", os.X_OK)
    assert not any((work / name).exists() for name in (".env.local", "notes.txt", "secrets", "vendor/pay/big.bin"))
    assert lab.git("status", "--porcelain", cwd=work) == ""


def test_a_pattern_for_everything_never_copies_director_itself(lab):
    lab.commit(__worktreeinclude="*\n")
    put(lab.root / ".env")
    lab.add("one")
    assert ".director" not in {p.name for p in (lab.copies / "one").iterdir()}
    assert lab.add("two")["copied"] == [".env"]


def test_a_copy_is_never_overwritten_and_never_shows_a_secret_to_git(lab):
    old = lab.git("rev-parse", "HEAD").strip()
    lab.git("switch", "-q", "-c", "old")
    lab.git("rm", "-q", "--cached", ".gitignore")
    lab.git("add", "-f", ".gitignore")
    put(lab.root / ".gitignore", "node_modules/\n")
    put(lab.root / ".env.local", "tracked\n")
    lab.commit(message="Another set of rules")
    lab.git("switch", "-q", "trunk")
    assert lab.git("rev-parse", "HEAD").strip() == old
    put(lab.root / ".env", "s3cret\n")
    put(lab.root / ".env.local", "s3cret\n")
    data = lab.add("one", "--base", "old")
    assert data["copied"] == []
    assert {row["name"]: row["reason"] for row in data["skipped"]} == {
        ".env": "Git does not ignore it on this branch", ".env.local": "already in the copy"}
    assert (lab.copies / "one/.env.local").read_text() == "tracked\n"


def test_a_folder_that_is_a_link_on_the_base_is_left_alone(lab):
    outside = lab.base / "outside"
    outside.mkdir()
    lab.git("switch", "-q", "-c", "linked")
    (lab.root / "conf").symlink_to(outside)
    lab.commit(message="A linked folder")
    lab.git("switch", "-q", "trunk")
    lab.commit(__worktreeinclude="conf/.env\n")
    put(lab.root / "conf/.env", "s3cret\n")
    data = lab.add("one", "--base", "linked")
    assert data["skipped"] == [{"name": "conf/.env", "reason": "its folder is a link in the copy"}]
    assert not list(outside.iterdir())


def test_missing_parts_come_with_a_command(lab):
    lab.commit(package__json='{"devDependencies": {"a": "1"}}', uv__lock="")
    assert lab.add("one")["missing"] == [{"name": "node_modules", "command": "npm install"},
                                         {"name": ".venv", "command": "uv sync"}]
    lab.commit(**{"pnpm-lock__yaml": ""})
    assert lab.add("two")["missing"][0]["command"] == "pnpm install"
    lab.commit(Makefile="setup: ## Get everything\n\ttrue\n")
    assert "Missing: node_modules. Get it in the copy with: make setup" in lab.cli("worktree", "add", "three")


# ---------------------------------------------------------------- remove and ls


def test_remove_moves_ignored_files_and_changes_to_copied_files(lab):
    put(lab.root / ".env", "FIRST=1")
    lab.add("one")
    work, run = lab.copies / "one", lab.runs / "one"
    put(run / "left/secrets/notes.txt", "previous")
    put(work / "secrets/notes.txt", "only here", 0o640)
    (work / "secrets").chmod(0o750)
    put(work / ".env", "OTHER=2", 0o600)
    target = put(lab.base / "other", "outside")
    (work / "secrets/link").symlink_to(target)
    inode = (work / ".env").stat().st_ino
    said = lab.cli("worktree", "remove", "one")
    saved = run / "left-2"
    assert str(saved) in said and "OTHER" not in said and not work.exists()
    assert (saved / ".env").read_text() == "OTHER=2" and (saved / ".env").stat().st_ino == inode
    assert (saved / "secrets/notes.txt").read_text() == "only here"
    assert stat.S_IMODE((saved / "secrets").stat().st_mode) == 0o750
    assert stat.S_IMODE((saved / "secrets/notes.txt").stat().st_mode) == 0o640
    assert (saved / "secrets/link").readlink() == target and target.read_text() == "outside"
    assert (run / "left/secrets/notes.txt").read_text() == "previous"


def test_remove_recognizes_the_original_copy_including_links(lab):
    put(lab.root / ".env", "FIRST=1")
    (lab.root / ".env.local").symlink_to(".env")
    lab.add("one")
    lab.add("two")
    put(lab.root / ".env", "SECOND=2")
    link = lab.copies / "one/.env.local"
    link.unlink()
    link.symlink_to("readme")
    lab.cli("worktree", "remove", "one")
    assert (lab.runs / "one/left/.env.local").readlink() == Path("readme")
    assert not (lab.runs / "one/left/.env").exists()
    lab.cli("worktree", "remove", "two")
    assert not (lab.runs / "two/left").exists()


def test_force_still_saves_an_edited_local_file_inside_a_dependency(lab):
    lab.commit(__worktreeinclude="node_modules/\n")
    put(lab.root / "node_modules/shop/config", "original")
    lab.add("one")
    put(lab.copies / "one/node_modules/shop/config", "edited")
    lab.cli("worktree", "remove", "one", "--force")
    assert (lab.runs / "one/left/node_modules/shop/config").read_text() == "edited"


def test_ignored_build_folders_go_but_the_log_stays(lab):
    names = ("node_modules", ".venv", "dist", "build", "out", "target", "coverage", ".next", ".nuxt", ".turbo", ".cache", ".gradle")
    lab.commit(__gitignore="temp/\n")
    lab.add("one")
    work = lab.copies / "one"
    for name in names:
        put(work / "temp" / name / "file")
    put(work / "temp/my-env/pyvenv.cfg")
    put(work / "temp/my-env/lib/thing")
    put(work / "temp/objects/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55\n")
    put(work / "temp/build.log", "log")
    put(work / "temp/__pycache__/draft.py", "mine")
    lab.cli("worktree", "remove", "one")
    saved = lab.runs / "one/left/temp"
    assert sorted(p.name for p in saved.iterdir()) == ["__pycache__", "build.log"]
    assert (saved / "__pycache__/draft.py").read_text() == "mine"


def test_untracked_work_blocks_removal_before_any_ignored_file_moves(lab):
    lab.add("one")
    work = lab.copies / "one"
    put(work / "secrets/note")
    put(work / "build/source.py")
    assert "build/source.py" in lab.cli("worktree", "remove", "one", code=1)
    assert (work / "secrets/note").exists() and not (lab.runs / "one/left").exists()


def test_remove_waits_for_the_work_to_be_merged(lab):
    lab.add("one")
    work = lab.copies / "one"
    put(work / "new file")
    assert "1 uncommitted change: " in lab.cli("worktree", "remove", "one", code=1)
    lab.commit(cwd=work, message="Add a file")
    error = lab.cli("worktree", "remove", "one", code=1)
    assert "1 commit not in trunk" in error and "Add a file" in error and work.exists()
    lab.git("merge", "-q", "--ff-only", "director/one")
    assert "You are in" in lab.cli("worktree", "remove", "one", cwd=work, code=1)
    text = lab.cli("worktree", "remove", "one")
    assert text == f"Removed the copy {work} and the branch director/one.\n"
    assert not work.exists() and not lab.git("branch", "--list", "director/one")
    assert (lab.runs / "one").is_dir()
    assert "No copy named one" in lab.cli("worktree", "remove", "one", code=1)
    lab.add("one")  # the same slug again


def test_uncommitted_names_are_shown_as_they_are_written(lab):
    lab.add("one")
    put(lab.copies / "one/été.txt")
    assert "1 uncommitted change: été.txt." in lab.cli("worktree", "remove", "one", code=1)
    if sys.platform == "linux":  # macOS refuses such a name
        put(Path(os.fsdecode(os.fsencode(lab.copies / "one") + b"/caf\xe9")))
        assert "2 uncommitted changes: caf\N{REPLACEMENT CHARACTER}, été.txt." in lab.cli("worktree", "remove", "one", code=1)


def test_remove_accepts_a_cherry_pick_and_keeps_a_feature_branch(lab):
    lab.add("one")
    lab.commit(cwd=lab.copies / "one", message="Fix", fix="1\n")
    assert lab.add("ship", "--branch", "feat/ship")["branch"] == "feat/ship"
    lab.commit(cwd=lab.copies / "ship", message="Before", other="1\n")
    lab.git("cherry-pick", "director/one", cwd=lab.copies / "ship")
    assert "1 commit not in trunk" in lab.cli("worktree", "remove", "one", code=1)
    assert "Removed" in lab.cli("worktree", "remove", "one", "--into", "feat/ship")
    assert "not in trunk" in lab.cli("worktree", "remove", "ship", code=1)
    assert "needs a branch" in lab.cli("worktree", "remove", "ship", "--into", "HEAD~1", code=1)
    assert "The branch feat/ship stays" in lab.cli("worktree", "remove", "ship", "--into", "feat/ship")
    assert lab.git("branch", "--list", "feat/ship") and not (lab.copies / "ship").exists()


@pytest.mark.parametrize("kind", ["binary", "mode", "rename", "empty"])
def test_remove_compares_the_whole_patch_after_a_cherry_pick(lab, kind):
    lab.add("one")
    work = lab.copies / "one"
    if kind == "binary":
        (work / "photo").write_bytes(b"\0a\xffb")
    elif kind == "mode":
        (work / "readme").chmod(0o755)
    elif kind == "rename":
        (work / "readme").rename(work / "new name")
    tip = lab.commit(cwd=work, message="Work")
    lab.commit(other="Something else")
    lab.git("cherry-pick", "--allow-empty", tip)
    if kind == "empty":
        assert "Work" in lab.cli("worktree", "remove", "one", code=1)
    else:
        assert "Removed" in lab.cli("worktree", "remove", "one")


def test_remove_accepts_a_clean_rebase(lab):
    lab.add("one")
    lab.commit(cwd=lab.copies / "one", fix="fix\n")
    lab.git("branch", "ship", "director/one")
    lab.commit(extra="another file")
    lab.git("rebase", "trunk", "ship")
    lab.git("switch", "trunk")
    assert "Removed" in lab.cli("worktree", "remove", "one", "--into", "ship")


@pytest.mark.parametrize("other", ["one \ntwo\n", "one\r\ntwo\r\n", "one\ntwo", "one\ntwo\n "])
def test_remove_refuses_different_whitespace_and_line_endings(lab, other):
    lab.add("one")
    lab.commit(cwd=lab.copies / "one", fix="one\ntwo\n")
    lab.commit(fix=other)
    assert "1 commit not in trunk" in lab.cli("worktree", "remove", "one", code=1)


def test_remove_needs_the_same_patch_context(lab):
    lab.commit(fix="before\nold\n")
    lab.add("one")
    lab.commit(cwd=lab.copies / "one", fix="before\nnew\n")
    lab.commit(fix="before \nold\n")
    lab.commit(fix="before \nnew\n")
    assert lab.git("cherry", "trunk", "director/one").startswith("-")
    assert "1 commit not in trunk" in lab.cli("worktree", "remove", "one", code=1)


def test_remove_keeps_an_indentation_fix_that_git_cherry_misses(lab):
    lab.add("one")
    fixed = "def price(x):\n    if x:\n        return 3\n    return 2\n"
    tip = lab.commit(cwd=lab.copies / "one", message="Handle zero", price__py=fixed)
    lab.commit(price__py=fixed.replace("    return 2", "        return 2"))
    assert lab.git("cherry", "trunk", "director/one").startswith("-")
    assert "Handle zero" in lab.cli("worktree", "remove", "one", code=1)
    assert lab.git("rev-parse", "director/one").strip() == tip
    assert (lab.copies / "one/price.py").read_text() == fixed


def test_remove_sees_work_outside_the_branch(lab):
    lab.add("one")
    work = lab.copies / "one"
    lab.git("switch", "-q", "--detach", cwd=work)
    lab.commit(cwd=work, message="On no branch", lost="1\n")
    assert "On no branch" in lab.cli("worktree", "remove", "one", code=1)
    lab.git("switch", "-q", "director/one", cwd=work)
    lab.git("switch", "-q", "-c", "mine", cwd=work)
    lab.commit(cwd=work, message="On another branch", lost="1\n")
    assert "The branch mine stays" in lab.cli("worktree", "remove", "one")
    assert lab.git("branch", "--list", "mine") and not lab.git("branch", "--list", "director/one")


def test_remove_counts_a_merge_the_base_does_not_have(lab):
    lab.add("one")
    work = lab.copies / "one"
    lab.git("switch", "-q", "-c", "side")
    lab.commit(message="Side", side="1\n")
    lab.git("switch", "-q", "trunk")
    lab.git("merge", "-q", "--ff-only", "side")
    lab.git("merge", "-q", "--no-ff", "-m", "Merge with a repair", "side", cwd=work)
    assert "Merge with a repair" in lab.cli("worktree", "remove", "one", code=1)


def test_remove_sees_a_commit_made_while_it_asks_herdr(lab):
    lab.add("one")
    hc = lab.bins / "hc"
    put(hc, hc.read_text().replace("import", f"import subprocess\nsubprocess.run(['git', '-C', {str(lab.copies / 'one')!r}, 'commit', '-q', '--allow-empty', '-m', 'Late'])\nimport", 1), 0o755)
    assert "Late" in lab.cli("worktree", "remove", "one", code=1)
    assert (lab.copies / "one").exists() and lab.git("branch", "--list", "director/one")


def test_remove_after_the_base_is_gone(lab):
    lab.git("branch", "step")
    lab.add("one", "--base", "step")
    lab.git("branch", "-D", "step")
    assert "--into" in lab.cli("worktree", "remove", "one", code=1)
    lab.cli("worktree", "remove", "one", "--into", "trunk")


def test_force_loses_the_work_but_never_a_running_dev(lab):
    lab.add("one")
    work = lab.copies / "one"
    put(work / "new")
    dev = {"name": "dr-other", "address": "t9", "state": "live", "cwd": str(work), "status": {"state": "working"},
           "labels": {"director.role": "dev", "director.project": str(lab.root), "director.slug": "other",
                      "director.task": "Fix"}}
    lab.env["FAKE_DEVS"] = json.dumps([dev])
    assert "director-dev stop other" in lab.cli("worktree", "remove", "one", "--force", code=1)
    assert json.loads(lab.cli("worktree", "ls", "--json"))[0]["dev"] == "working"
    lab.env["FAKE_DEVS"] = "[]"
    lab.env["HC_DOWN"] = "1"
    assert "Cannot check" in lab.cli("worktree", "remove", "one", code=1) and work.exists()
    lab.cli("worktree", "remove", "one", "--force")
    assert not work.exists() and not lab.git("branch", "--list", "director/one")


def test_remove_sees_a_live_dev_after_the_project_was_moved(lab):
    lab.add("one")
    work, old = lab.copies / "one", lab.base / "before"
    old.mkdir()

    def dev(slug, cwd):
        lab.env["FAKE_DEVS"] = json.dumps([{"name": f"dr-{slug}", "address": "t9", "state": "live", "cwd": str(cwd), "status": {"state": "idle"},
                                            "labels": {"director.role": "dev", "director.project": str(old), "director.slug": slug}}])
    dev("other", work)  # its terminal is there
    assert "hc kill dr-other" in lab.cli("worktree", "remove", "one", code=1)
    dev("one", old / "one")  # the dev of another project, with the same name
    assert json.loads(lab.cli("worktree", "ls", "--json"))[0]["dev"] == "none"
    old.rmdir()  # that project is gone: it may be this one
    assert "hc kill dr-one" in lab.cli("worktree", "remove", "one", code=1) and work.exists()
    lab.env["FAKE_DEVS"] = "[]"
    lab.cli("worktree", "remove", "one")


def test_remove_a_copy_made_by_hand_or_deleted_by_hand(lab):
    lab.git("worktree", "add", "-q", lab.copies / "old", "-b", "director/old")
    lab.cli("worktree", "remove", "old")
    lab.add("gone")
    shutil.rmtree(lab.copies / "gone")
    assert "folder missing" in lab.cli("worktree", "ls")
    lab.cli("worktree", "remove", "gone")
    assert lab.cli("worktree", "ls") == "" and not lab.git("branch", "--list", "director/*")
    put(lab.copies / "folder/file")
    assert "not a worktree" in lab.cli("worktree", "remove", "folder", "--force", code=1)
    assert (lab.copies / "folder/file").exists()


def test_ls_resolves_shared_branches_and_counts_once_per_listing(lab):
    for name in ("a", "b", "c"):
        lab.git("worktree", "add", "-q", "-b", "director/" + name, lab.copies / name)
    lab.add("recorded")
    calls = lab.base / "calls"
    put(lab.bins / "git", f'#!/bin/sh\necho "$3 $4 $5" >> "{calls}"\nexec "{shutil.which("git")}" "$@"\n', 0o755)
    first = json.loads(lab.cli("worktree", "ls", "--json"))
    assert len(first) == 4 and all(row["commits"] == 0 for row in first)
    assert calls.read_text().count("rev-parse --verify") <= 2
    assert calls.read_text().count("rev-list") <= 1
    lab.git("switch", "-qc", "next")
    lab.commit(cwd=lab.copies / "a", new="1")
    rows = {row["slug"]: row for row in json.loads(lab.cli("worktree", "ls", "--json"))}
    assert rows["a"]["base"] == "next" and rows["a"]["commits"] == 1
    assert rows["recorded"]["base"] == "trunk"


def test_ls_shows_each_state(lab):
    lab.add("clean")
    lab.add("busy")
    lab.commit(cwd=lab.copies / "busy", new="1\n")
    put(lab.copies / "busy/other")
    lab.git("worktree", "add", "-q", lab.base / "elsewhere", "-b", "elsewhere")
    rows = [line.split("\t") for line in lab.cli("worktree", "ls").splitlines()]
    assert sorted(rows) == [
        ["busy", "dev none", "1 uncommitted", "1 not in trunk", "director/busy", str(lab.copies / "busy")],
        ["clean", "dev none", "clean", "all in trunk", "director/clean", str(lab.copies / "clean")]]


def test_submodules(lab):
    lib = lab.base / "lib"
    lib.mkdir()
    lab.git("init", "-q", "-b", "main", cwd=lib)
    lab.commit(cwd=lib, lib="1\n")
    lab.git("submodule", "add", "-q", lib, "libs/pay")
    lab.commit(message="Use pay")
    data = lab.add("one")
    assert data["missing"] == [{"name": "submodules", "command": "git submodule update --init --recursive"}]
    work = lab.copies / "one"
    lab.git("submodule", "update", "-q", "--init", cwd=work)
    lab.git("switch", "-q", "--detach", cwd=work / "libs/pay")
    lab.commit(cwd=work / "libs/pay", message="Only here", lib="2\n")
    assert "uncommitted" in lab.cli("worktree", "remove", "one", code=1)
    lab.commit(cwd=work, message="Newer pay")
    lab.git("merge", "-q", "--ff-only", "director/one")
    assert "exist only in this copy: libs/pay" in lab.cli("worktree", "remove", "one", code=1)
    lab.git("push", "-q", "origin", "HEAD:refs/heads/newer", cwd=work / "libs/pay")
    note = put(work / "libs/pay/notes/draft.md")
    lab.git("config", "core.excludesFile", put(lab.base / "ignored", "notes/\n"), cwd=work / "libs/pay")
    lab.cli("worktree", "remove", "one")
    assert not note.exists() and (lab.runs / "one/left/libs/pay/notes/draft.md").read_text() == "x\n"
    lab.add("draft")
    lab.git("submodule", "update", "-q", "--init", cwd=lab.copies / "draft")
    # A version that the remote has under a tag, on none of its branches.
    lab.git("switch", "-q", "--detach", cwd=lib)
    lab.commit(cwd=lib, message="Version 3", lib="3\n")
    lab.git("tag", "v3", cwd=lib)
    lab.git("switch", "-q", "main", cwd=lib)
    lab.add("tagged")
    lab.git("submodule", "update", "-q", "--init", cwd=lab.copies / "tagged")
    lab.git("fetch", "-q", "--tags", "origin", cwd=lab.copies / "tagged/libs/pay")
    lab.git("switch", "-q", "--detach", "v3", cwd=lab.copies / "tagged/libs/pay")
    lab.commit(cwd=lab.copies / "tagged", message="Pay 3")
    lab.git("merge", "-q", "--ff-only", "director/tagged")
    lab.cli("worktree", "remove", "tagged")
    put(lab.copies / "draft/libs/pay/lib", "draft\n")
    lab.git("stash", "-q", cwd=lab.copies / "draft/libs/pay")
    assert "exist only in this copy: libs/pay" in lab.cli("worktree", "remove", "draft", code=1)
    lab.git("stash", "drop", "-q", cwd=lab.copies / "draft/libs/pay")
    lab.cli("worktree", "remove", "draft")
    # From inside a submodule, the project is the submodule.
    inside = lab.add("two", cwd=lab.root / "libs/pay")
    assert inside["path"] == str(lab.root / "libs/pay/.director/worktrees/two")
    assert lab.git("status", "--porcelain", "--ignore-submodules=none", cwd=lab.root / "libs/pay") == ""


# ---------------------------------------------------------------- project commands


def fake_mise(lab, body):
    put(lab.bins / "mise", f"#!{sys.executable}\nimport json, os, sys, time, subprocess\n" + body, 0o755)
    put(lab.root / "mise.toml", "[tasks]\n")


def commands(lab):
    return json.loads(lab.cli("context", "--json"))["commands"]


def test_mise_tasks_of_the_project_only(lab):
    fake_mise(lab, f"""
assert sys.argv[1:] == ["tasks", "--json", "--no-global"] and os.environ["MISE_YES"] == "0" and "CI" not in os.environ
rows = [("zeta", "Last"), ("test", "Run  the\\ntests"), ("check", "")]
print(json.dumps([{{"name": n, "description": d, "source": {str(lab.root / "mise.toml")!r}}} for n, d in rows]
      + [{{"name": "mine", "description": "", "source": {str(lab.base / "mise.toml")!r}}}]))
print("a warning", file=sys.stderr)
""")
    lab.env |= {"MISE_YES": "1", "CI": "1"}
    put(lab.root / "Makefile", "other:\n")
    assert commands(lab) == {"groups": [{"source": "mise", "run": "mise run", "all": "mise tasks", "more": 0, "commands": [
        {"name": "test", "description": "Run the tests"}, {"name": "check", "description": ""},
        {"name": "zeta", "description": "Last"}]}], "note": ""}
    text = lab.cli("context")
    assert "## Project commands\n- mise run test: Run the tests\n- mise run check\n- mise run zeta: Last\n" in text


@pytest.mark.parametrize("body, note", [
    ('sys.exit("mise ERROR Config files in mise.toml are not trusted.")', "does not trust"),
    ('print("oops")', "could not list"), ("sys.exit(3)", "could not list"),
    ('subprocess.Popen(["sleep", "20"]); time.sleep(20)', "in time")])
def test_mise_without_an_answer_leaves_the_other_commands(lab, body, note):
    fake_mise(lab, body)
    put(lab.root / "Makefile", "test:\n\ttrue\n")
    found = commands(lab)
    assert note in found["note"] and [g["source"] for g in found["groups"]] == ["Makefile"]


def test_commands_without_mise(lab):
    assert "Project commands" not in lab.cli("context")
    put(lab.root / "package.json", json.dumps({"packageManager": "pnpm@9", "scripts": {
        "pretest": "lint", "test": "vitest " + "x" * 200, "bad": 1}}))
    put(lab.root / "Makefile", "CC := gcc\nX ::= 1\n.PHONY: test \\\n  ship\nout/a.o: a.c\n\tcc\nnotphony:\n"
        "test: out/a.o ## Run the tests\n\ttrue\nship:: test\n%.o: %.c\n")
    put(lab.root / "justfile", 'set shell := ["sh"]\nalias t := test\n# Run the tests\ntest filter="a:b": build\n    true\n'
        "[private]\nhelper:\n    true\n_hidden:\n    true\nbuild:\n    true\n")
    groups = {g["source"]: (g["run"], [(c["name"], c["description"]) for c in g["commands"]]) for g in commands(lab)["groups"]}
    assert groups["Makefile"] == ("make", [("test", "Run the tests"), ("ship", "")])
    assert groups["justfile"] == ("just", [("test", "Run the tests"), ("build", "")])
    run, [(name, body)] = groups["package.json"]
    assert (run, name, len(body)) == ("pnpm run", "test", 100)


def test_a_large_project_stays_short(lab):
    names = [f"job-{n}" for n in range(200)] + ["test:unit"]
    put(lab.root / "package.json", json.dumps({"scripts": dict.fromkeys(names, "true")}))
    [group] = commands(lab)["groups"]
    assert group["commands"][0]["name"] == "test:unit" and len(group["commands"]) == 15 and group["more"] == 186
    assert "[186 more in package.json]" in lab.cli("context")


@pytest.mark.skipif(not shutil.which("mise"), reason="needs mise")
def test_reading_tasks_never_trusts_a_file(lab, tmp_path):
    """The real mise, with its own folders. MISE_YES would make it trust the file it reads."""
    lab.env |= {"PATH": f"{lab.bins}:{Path(shutil.which('mise')).parent}:{os.defpath}", "MISE_YES": "1", "CI": "1",
                "MISE_OFFLINE": "1", **{f"MISE_{k}_DIR": str(tmp_path / f"mise-{k}") for k in ("STATE", "DATA", "CACHE", "CONFIG")}}
    config = '[env]\nMODE = "test"\n[tasks.test]\ndescription = "Run the tests"\nrun = "echo $MODE"\n'
    lab.commit(mise__toml=config)
    assert "does not trust" in commands(lab)["note"]
    del lab.env["MISE_YES"], lab.env["CI"]
    assert "untrusted" in lab.run("mise", "trust", "--show")
    lab.add("one")
    assert "untrusted" in lab.run("mise", "trust", "--show", cwd=lab.copies / "one")
    assert "test" in lab.run("mise", "run", "test")  # trusts it, and with it the copies
    assert "untrusted" not in lab.run("mise", "trust", "--show", cwd=lab.copies / "one")
    assert commands(lab)["groups"][0]["commands"] == [{"name": "test", "description": "Run the tests"}]


def test_long_files_show_their_start_and_path(lab):
    rules = put(lab.home / ".codex/AGENTS.md", "First rule\n" + "A longer rule for every project\n" * 150 + "Last rule\n")
    put(lab.root / ".director/lead-state.md", "Handoff\n" + "x\n" * 3000 + "Handoff end\n")
    text = lab.cli("context", "--engine", "claude")
    assert "First rule" in text and "Last rule" not in text and "Handoff end" in text
    assert f"every project\n[truncated: this is only the start. Read the rest in {rules}]" in text
    part = json.loads(lab.cli("context", "--engine", "claude", "--json"))["instructions"][0]
    assert part["text"].endswith("Last rule\n") and not part["truncated"]


def test_a_token_written_while_a_dev_copy_starts_stays_out(lab, monkeypatch):
    dev = runpy.run_path(str(DEV))
    a2a = runpy.run_path(str(DEV.with_name("director-a2a")))
    monkeypatch.setenv("HERDR_APP_HOME", lab.env["HERDR_APP_HOME"])
    store = a2a["Store"](lab.base / "herdr/data/director", str(lab.root))
    put(lab.root / ".env", "OTHER=1\n")
    work = lab.base / "copy"
    lab.git("worktree", "add", "-q", "--detach", work)
    copy = dev["copy_file"]

    def add_then_copy(*args):
        with store.edit() as box:
            box.data["names"] = ["NEW"]
        put(lab.root / ".env", "OTHER=1\nNEW=fake-token\n")
        copy(*args)

    monkeypatch.setitem(dev["copy_local_files"].__globals__, "copy_file", add_then_copy)
    assert dev["copy_local_files"](lab.root, work) == ([".env"], [])
    assert (work / ".env").read_text() == "OTHER=1\n"
