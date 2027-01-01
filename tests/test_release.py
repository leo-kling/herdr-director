"""Exercise scripts/release in temporary repositories without a remote."""
import json
import os
import re
import runpy
import shlex
import struct
import subprocess
from datetime import date
from pathlib import Path

import pytest

RELEASE = Path(__file__).resolve().parents[1] / "scripts/release"
HEADER = "# Changelog\n\nRelease notes.\n\n"
INITIAL = "## [0.1.0] - 2026-12-19\n\n- Initial commit\n"


def run(cwd, *args, exit_code=0):
    result = subprocess.run(args, cwd=cwd, text=True, capture_output=True)
    assert result.returncode == exit_code, (args, result.stdout, result.stderr)
    return result.stderr if exit_code else result.stdout


def git(cwd, *args):
    return run(cwd, "git", *args).strip()


def release(cwd, exit_code=0):
    return run(cwd, RELEASE, exit_code=exit_code)


def commit(cwd, subject):
    git(cwd, "commit", "-qam", subject, "--allow-empty")
    return git(cwd, "rev-parse", "--short", "HEAD")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    for name in list(os.environ):
        if name.startswith("GIT_") or name == "GITHUB_OUTPUT":
            monkeypatch.delenv(name)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_ALLOW_PROTOCOL", "file")
    work = tmp_path / "work"
    git(tmp_path, "init", "-q", "-b", "main", work)
    git(work, "config", "user.name", "Test")
    git(work, "config", "user.email", "test@example.org")
    (work / "VERSION").write_text("0.1.0\n")
    (work / "CHANGELOG.md").write_text(HEADER + INITIAL)
    git(work, "add", "VERSION", "CHANGELOG.md")
    commit(work, "Initial commit")
    git(work, "tag", "-a", "v0.1.0", "-m", "release: v0.1.0")
    return work


def test_patch_release(repo, monkeypatch):
    old = commit(repo, "fix: something")
    new = commit(repo, "docs: explain café")
    output = repo.parent / "step output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    for role in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{role}_NAME", "Release Bot")
        monkeypatch.setenv(f"GIT_{role}_EMAIL", "bot@example.org")

    assert release(repo).splitlines()[-1] == "0.1.1"
    assert output.read_text() == "version=0.1.1\n"
    assert git(repo, "show", "HEAD:VERSION") == "0.1.1"
    assert git(repo, "cat-file", "-t", "refs/tags/v0.1.1") == "tag"
    assert git(repo, "rev-parse", "v0.1.1^{}") == git(repo, "rev-parse", "HEAD")
    assert git(repo, "log", "-1", "--format=%B") == "release: v0.1.1"
    assert git(repo, "log", "-1", "--format=%an %ae %cn %ce") == (
        "Release Bot bot@example.org Release Bot bot@example.org")
    section = (f"## [0.1.1] - {date.today()}\n\n"
               f"- docs: explain café ({new})\n- fix: something ({old})\n\n")
    assert git(repo, "show", "v0.1.1:CHANGELOG.md") == (HEADER + section + INITIAL).strip()
    assert git(repo, "status", "--porcelain") == ""


def test_reachable_version_tag_and_no_merge_or_release_subjects(repo):
    git(repo, "checkout", "-qb", "unmerged")
    commit(repo, "unrelated work")
    git(repo, "tag", "v9.0.0")
    git(repo, "checkout", "-q", "main")
    commit(repo, "first pending change")
    commit(repo, "release: v0.0.9")
    git(repo, "tag", "unrelated")
    git(repo, "checkout", "-qb", "topic")
    commit(repo, "work on topic")
    git(repo, "checkout", "-q", "main")
    git(repo, "merge", "--no-ff", "-m", "merge topic", "topic")
    release(repo)
    section = (repo / "CHANGELOG.md").read_text().removeprefix(HEADER).removesuffix(INITIAL)
    assert "- first pending change (" in section and "- work on topic (" in section
    assert "merge topic" not in section and "release: v" not in section
    assert "Initial commit" not in section and "unrelated work" not in section


@pytest.mark.parametrize("version", ["0.2.0", "1.0.0", "0.1.10"])
def test_manual_version_kept(repo, version):
    (repo / "VERSION").write_text(version + "\n")
    commit(repo, "manual bump")
    release(repo)
    assert git(repo, "show", "HEAD:VERSION") == version
    assert f"## [{version}]" in git(repo, "show", f"v{version}:CHANGELOG.md")
    assert git(repo, "log", "-1", "--format=%s") == f"release: v{version}"


def test_prepared_release_then_next_patch(repo):
    (repo / "VERSION").write_text("1.0.9\n")
    prepared = "## [1.0.9] - 2026-12-19\n\n- Prepared by hand\n\n" + INITIAL
    (repo / "CHANGELOG.md").write_text(HEADER + prepared)
    commit(repo, "prepare release")
    release(repo)
    assert git(repo, "log", "-1", "--format=%s") == "release: v1.0.9"
    assert (repo / "CHANGELOG.md").read_text() == HEADER + prepared
    assert git(repo, "rev-parse", "v1.0.9^{}") == git(repo, "rev-parse", "HEAD")
    assert release(repo).strip() == "nothing to release"
    sha = commit(repo, "next fix")
    release(repo)
    assert git(repo, "show", "HEAD:VERSION") == "1.0.10"
    section = f"## [1.0.10] - {date.today()}\n\n- next fix ({sha})\n\n"
    assert (repo / "CHANGELOG.md").read_text() == HEADER + section + prepared


@pytest.mark.parametrize("release_only", [False, True])
def test_nothing_to_release(repo, monkeypatch, release_only):
    if release_only:
        commit(repo, "release: v0.1.1")
        commit(repo, "release: v0.1.2")
    head = git(repo, "rev-parse", "HEAD")
    output = repo.parent / "output"
    output.touch()
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    assert release(repo).strip() == "nothing to release"
    assert not output.read_text()
    assert git(repo, "rev-parse", "HEAD") == head
    assert git(repo, "tag") == "v0.1.0"
    assert git(repo, "status", "--porcelain") == ""


@pytest.mark.parametrize("version", ["0.2.0-rc", "0.2", "0x2x0", "0.02.0", "0.2.0\n1.0.0", ""])
def test_invalid_version_refused(repo, version):
    (repo / "VERSION").write_text(version + "\n")
    commit(repo, "invalid version")
    assert "X.Y.Z" in release(repo, exit_code=1)
    assert git(repo, "status", "--porcelain") == ""
    assert git(repo, "tag") == "v0.1.0"


@pytest.mark.parametrize("version", ["0.99.99", "1.9.99", "1.10.9"])
def test_lower_version_refused(repo, version):
    (repo / "VERSION").write_text("1.10.10\n")
    commit(repo, "new base")
    git(repo, "tag", "v1.10.10")
    (repo / "VERSION").write_text(version + "\n")
    head = commit(repo, "accidental downgrade")
    assert "lower than v1.10.10" in release(repo, exit_code=1)
    assert git(repo, "rev-parse", "--short", "HEAD") == head
    assert git(repo, "status", "--porcelain") == ""


@pytest.mark.parametrize("staged", [False, True])
def test_dirty_tree_refused(repo, staged):
    commit(repo, "fix")
    (repo / "VERSION").write_text("0.2.0\n")
    if staged:
        git(repo, "add", "VERSION")
    assert "uncommitted" in release(repo, exit_code=1)
    assert (repo / "VERSION").read_text() == "0.2.0\n"


def test_director_distribution_and_residue(repo):
    import json
    root = RELEASE.parents[1]
    # Exercise the exact tracked snapshot, including executable bits and PNGs.
    git(root, "checkout-index", "-a", "-f", "--prefix=" + str(repo) + "/")
    git(repo, "add", ".")
    assert "Director release tree verified" in run(repo, "scripts/check-release")
    baseline = json.loads((repo / "tests/migration/baseline/install.json").read_bytes())
    previous = baseline["labels"][0].split("/")[1]
    with (repo / "README.md").open("a") as out:
        out.write("\n" + previous.upper() + "\n")
    assert "README.md" in run(repo, "scripts/check-release", exit_code=1)
    git(repo, "restore", "README.md")
    git(repo, "update-index", "--chmod=-x", "mods/director/bin/director-ticket")
    assert "director-ticket" in run(repo, "scripts/check-release", exit_code=1)


def test_recipe_fits_in_the_gallery():
    size = (RELEASE.parents[1] / "RECIPE.md").stat().st_size
    assert size <= 60_000, (
        f"RECIPE.md is {size:,} bytes. Herdr's gallery leaves out a mod whose RECIPE.md is above 65,536 bytes, so it stays under "
        "60,000. Move details to a page in docs/, such as docs/DESIGN.md, and leave a link.")


def test_the_gallery_picture_is_made_from_the_listed_screenshots():
    root = RELEASE.parents[1]
    picture = (root / "preview.png").read_bytes()
    assert struct.unpack(">II", picture[16:24]) == (1920, 1200) and len(picture) < 1_000_000, "make preview.png with scripts/cover"
    page = (root / "assets/brand/Director-cover.html").read_text()
    pieces = set(re.findall(r'src="\.\./\.\./(docs/screenshots/[^"]+)"', page))
    listed = json.loads((root / "docs/docs.json").read_text())["pictures"]["preview.png"]
    assert pieces and pieces == {path for path in listed if path.endswith(".png")}, "docs/docs.json lists the screenshots that preview.png is cut from"
    for path in pieces:  # the page counts in pixels of a picture this wide
        assert struct.unpack(">I", (root / path).read_bytes()[16:20]) == (1600,), f"{path}: correct the pieces in Director-cover.html"


def workflow(name):
    yaml = pytest.importorskip("yaml", reason="needs PyYAML, which GitHub's part has")
    return yaml.safe_load((RELEASE.parents[1] / ".github/workflows" / name).read_text())


def test_each_test_file_runs_in_exactly_one_part_on_github():
    root = RELEASE.parents[1]
    rows = workflow("tests.yml")["jobs"]["test"]["strategy"]["matrix"]["include"]
    parts = {row["part"]: shlex.split(row["run"]) for row in rows if "python" not in row}
    # The oldest Python runs the tests of the commands a second time.
    (oldest,) = [row for row in rows if "python" in row]
    again = [root / word for word in shlex.split(oldest["run"]) if word.startswith("tests/")]
    assert oldest["python"] == "3.9" and len(again) > 10 and all(path.is_file() for path in again)

    def runs(words, path):
        """Whether that command runs the file: named, or in a folder it is given, and not ignored."""
        if words[0] == "node":
            return any(path.match(word) and path.parent == Path(word).parent for word in words if word.endswith(".mjs"))
        if words[0] == "scripts/check-release":
            return False  # the part that checks the guides
        ignored = [Path(word.partition("=")[2]) for word in words if word.startswith("--ignore=")]
        given = [Path(word) for word in words if word.split("/")[0] == "tests"]
        assert given and all((root / name).exists() for name in given + ignored), words
        family = {path, *path.parents}
        return path.suffix == ".py" and bool(family.intersection(given)) and not family.intersection(ignored)

    tests = root / "tests"
    files = {path.relative_to(root) for pattern in ("test_*.py", "*_test.py", "*.test.mjs") for path in tests.rglob(pattern)}
    files |= {path.relative_to(root) for path in tests.glob("*.mjs")}
    assert len(files) > 60
    tomorrow = {Path("tests") / name for name in ("test_new.py", "migration/test_new.py", "new/test_new.py", "new.test.mjs")}
    for path in files | tomorrow:
        found = [part for part, words in parts.items() if runs(words, path)]
        assert len(found) == 1, (path, found)


def test_a_release_waits_for_every_part_and_the_parts_for_nothing():
    tests, release_ = workflow("tests.yml"), workflow("release.yml")
    (job,), needs = tests["jobs"].values(), release_["jobs"]["release"]["needs"]
    assert "needs" not in job and job["timeout-minutes"] <= 15 and job["strategy"]["fail-fast"] is False
    # Otherwise the last part to start would cancel the others.
    assert "${{ matrix.part }}" in job["concurrency"]["group"] and job["concurrency"]["cancel-in-progress"] is True
    assert job["steps"][-1]["run"] == "${{ matrix.run }}" and "workflow_call" in tests["on"]
    assert needs == "tests" and release_["jobs"]["tests"]["uses"] == "./.github/workflows/tests.yml"


def test_a_release_and_a_pull_request_need_their_guides():
    tests = workflow("tests.yml")
    (job,) = tests["jobs"].values()
    (guides,) = [row["run"] for row in job["strategy"]["matrix"]["include"] if "check-docs" in row["run"]]
    assert guides.startswith("scripts/check-release && scripts/check-docs --since ")
    # The commits of the pull request, or those after the last release. A value of the event never becomes part of a command.
    assert job["steps"][-1]["env"] == {"BASE": "${{ github.event.pull_request.base.sha }}"} and "${BASE:-$(git describe " in guides
    assert "pull_request" in tests["on"] and "pull_request_target" not in tests["on"]
    assert tests["permissions"] == {"contents": "read"}
    checkout = job["steps"][0]["with"]
    assert checkout["fetch-depth"] == 0 and checkout["persist-credentials"] is False


def every_workflow():
    folder = RELEASE.parents[1] / ".github/workflows"
    return {path.name: (path.read_text(), workflow(path.name)) for path in sorted(folder.glob("*.y*ml"))}


def test_every_workflow_calls_fixed_actions_and_keeps_no_token():
    found = every_workflow()
    assert {"release.yml", "security.yml", "tests.yml"} <= set(found)
    for name, (text, flow) in found.items():
        for use in re.findall(r"uses: (.+)", text):
            # A tag can move to other code. The comment is what Dependabot and people read.
            assert use.startswith("./.github/") or re.fullmatch(r"[\w.-]+(/[\w.-]+)+@[0-9a-f]{40} # v\d+\.\d+\.\d+", use), (name, use)
        assert flow["permissions"] == {"contents": "read"}, name
        assert not {"pull_request_target", "workflow_run", "issue_comment"} & set(flow["on"]), name
        for job in flow["jobs"].values():
            for step in job.get("steps", []):
                if step.get("uses", "").startswith("actions/checkout@"):
                    assert step["with"]["persist-credentials"] is False, name


def test_the_security_checks_hold_back_no_release_and_have_no_secret():
    text, flow = every_workflow()["security.yml"]
    assert "security" not in json.dumps(workflow("release.yml")["jobs"]["release"]["needs"])
    assert set(flow["on"]) == {"push", "pull_request", "schedule", "workflow_dispatch"} and "secrets." not in text
    assert not any("permissions" in job for job in flow["jobs"].values())  # read only, from the top of the file
    # Another group than the tests: a check never stops a run of the release.
    assert flow["concurrency"]["group"].startswith("security-")
    # Everybody can read the log of a public repository.
    (scan,) = [step["run"] for step in flow["jobs"]["secrets"]["steps"] if "run" in step]
    assert "--redact" in scan and "sha256sum --check" in scan


@pytest.mark.parametrize("moved", [False, True])
def test_the_workflow_publishes_the_branch_and_the_tag_together_or_nothing(repo, moved):
    """The step of release.yml itself. Only GitHub's address is replaced, by a repository on disk."""
    (step,) = [step for step in workflow("release.yml")["jobs"]["release"]["steps"] if step.get("id") == "publish"]
    assert step["env"]["TOKEN"] == "${{ github.token }}"
    remote, output = repo.parent / "remote.git", repo.parent / "output"
    git(repo.parent, "init", "-q", "--bare", "-b", "main", remote)
    git(repo, "remote", "add", "origin", remote)
    commit(repo, "a change")
    git(repo, "push", "-q", "origin", "main", "--follow-tags")
    before = git(repo, "rev-parse", "HEAD")
    if moved:
        commit(repo, "somebody was faster")
        git(repo, "push", "-q", "origin", "main")
        git(repo, "reset", "-q", "--hard", before)
        before = git(remote, "rev-parse", "main")
    release(repo)
    output.touch()
    env = {**os.environ, "TOKEN": "t0ken", "GITHUB_REPOSITORY": "acme/shop", "GITHUB_OUTPUT": str(output), "VERSION": "0.1.1",
           "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": f"url.{remote}.insteadOf", "GIT_CONFIG_VALUE_0": "https://x-access-token:t0ken@github.com/acme/shop"}
    done = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", step["run"]], cwd=repo, env=env, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    tags = git(remote, "tag").split()
    if moved:
        assert "main moved during release" in done.stdout and not output.read_text()
        assert git(remote, "rev-parse", "main") == before and tags == ["v0.1.0"]
    else:
        assert output.read_text() == "version=0.1.1\n" and tags == ["v0.1.0", "v0.1.1"]
        assert git(remote, "rev-parse", "main") == git(repo, "rev-parse", "v0.1.1^{}") != before
    assert "t0ken" not in (repo / ".git/config").read_text()


def test_github_mise_and_the_contributing_guide_use_the_same_tools_and_commands():
    tomllib = pytest.importorskip("tomllib", reason="needs Python 3.11")
    root = RELEASE.parents[1]
    mise = tomllib.loads((root / "mise.toml").read_text())
    (job,) = workflow("tests.yml")["jobs"].values()
    setup = {step["uses"].split("@")[0]: step.get("with", {}) for step in job["steps"] if "uses" in step}
    uv = setup["astral-sh/setup-uv"]
    python = re.fullmatch(r"\$\{\{ matrix\.python \|\| '([\d.]+)' }}", uv["python-version"])[1]
    assert mise["tools"] == {"python": python, "uv": uv["version"], "node": setup["actions/setup-node"]["node-version"]}

    tasks, guide = mise["tasks"], (root / "CONTRIBUTING.md").read_text()
    commands = {name: [task["run"]] if isinstance(task["run"], str) else task["run"] for name, task in tasks.items() if "run" in task}
    for name, lines in commands.items():
        assert tasks[name]["description"] and all(line in guide for line in lines), name
    assert {"test", "test:node", "test:python", "check", "docs", "sandbox", "pictures", "link", "ready"} <= set(tasks)
    ready, todo = set(), ["ready"]
    while todo:
        name = todo.pop()
        ready.add(name)
        todo += tasks[name].get("depends", [])

    parts = [row["run"] for row in job["strategy"]["matrix"]["include"]]
    flags = {word for part in parts if part.startswith("uv ") for word in re.findall(r"--with (\S+)", part)}
    (python,), (node,) = commands["test:python"], commands["test:node"]
    assert set(re.findall(r"--with (\S+)", python)) == flags and python.endswith(" tests")
    assert [part.replace(" --test-concurrency=2", "") for part in parts if part.startswith("node ")] == [node]
    # `mise run ready` has everything GitHub runs.
    everything = " ".join(line for name in ready for line in commands.get(name, []))
    assert all(script in everything for script in ("check-release", "check-docs", "check-push", python, node))


def test_mac_checks_run_independently_on_apple_silicon():
    text, flow = every_workflow()["macos.yml"]
    assert flow["on"] == {"pull_request": None, "push": {"branches": ["main"]}, "workflow_dispatch": None}
    assert "macos.yml" not in json.dumps(workflow("release.yml"))
    assert "secrets." not in text and "github.token" not in text
    job, = flow["jobs"].values()
    assert job["runs-on"] == "macos-15" and job["timeout-minutes"] <= 15 and "permissions" not in job
    setup = {step["uses"].split("@")[0]: step["with"] for step in job["steps"] if "uses" in step}
    assert setup["actions/checkout"]["fetch-depth"] == 0
    assert setup["astral-sh/setup-uv"]["enable-cache"] is False
    assert setup["actions/setup-node"]["package-manager-cache"] is False
    for required in ("uname -m", "arm64", "RUNNER_TEMP", "HOME", "TMPDIR", "test_macos.py", "test_dev_jobs.py", "test_update.py",
                     "test_live_exchange_rerun_and_rollback", "test_macos_gives_its_roots", "editor_files.test.mjs"):
        assert required in text


@pytest.mark.parametrize("change", ["repo", "revision", "file", "runtime", "build"])
def test_a_release_cannot_reuse_a_model_score_for_different_inputs(repo, change, monkeypatch):
    monkeypatch.chdir(repo)
    check = runpy.run_path(str(RELEASE.with_name("check-release")))["check_model_trials"]
    models = repo / "mods/director/local-models.json"
    models.parent.mkdir(parents=True)
    pins = models.with_name("runtimes.json")
    runtime = {"version": "b1", "platforms": {"macos-arm64": {"sha256": "a" * 64}}}
    row = {"id": "sample", "repo": "acme-shop/sample", "revision": "b" * 40, "files": [{"sha256": "a" * 64}],
           "tested": {"date": "2026-12-01", "runtime": "b1", "computer": "Mac", "passed": 10, "tries": 10}}

    def write():
        models.write_text(json.dumps({"models": [row]}))
        pins.write_text(json.dumps({"llama.cpp": runtime}))

    write()
    git(repo, "add", ".")
    commit(repo, "Publish the tested model")
    git(repo, "tag", "v1.0.0")
    check()
    if change == "repo":
        row["repo"] = "acme-shop/model"
    elif change == "revision":
        row["revision"] = "a" * 40
    elif change == "file":
        row["files"][0]["sha256"] = "b" * 64
    elif change == "runtime":
        runtime["version"] = "b99999"
    else:
        runtime["platforms"]["macos-arm64"]["sha256"] = "c" * 64
    write()
    commit(repo, "Change a model input")
    with pytest.raises(SystemExit, match=row["id"]):
        check()
    row["tested"] = None
    write()
    check()
