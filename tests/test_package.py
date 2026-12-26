"""scripts/package, scripts/publish and the Homebrew formula: the files of a release, from this repository's own code, without network."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tarfile

import pytest

ROOT = Path(__file__).resolve().parents[1]
CLEAN = {**{key: value for key, value in os.environ.items() if not key.startswith("GIT_")}, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
VERSION = "9.8.7"
COMMAND = "mods/director/bin/herdr-director"
FORMULA = ROOT / "packaging/homebrew/Formula/herdr-director.rb"
SPEC = ROOT / "packaging/rpm/herdr-director.spec"
SCRIPT = runpy.run_path(str(ROOT / "scripts/package"), run_name="package")
TAP = runpy.run_path(str(ROOT / "packaging/homebrew/update"), run_name="update")


def run(cwd, *args, ok=True, **env):
    done = subprocess.run([str(arg) for arg in args], cwd=cwd, text=True, capture_output=True, check=False, env={**CLEAN, **env})
    assert (done.returncode == 0) == ok, (args, done.stdout, done.stderr)
    return done


@pytest.fixture(scope="module")
def clone(tmp_path_factory):
    """This repository as it is on disk, with the tag of a version."""
    repo = tmp_path_factory.mktemp("package") / "repo"
    for name in filter(None, run(ROOT, "git", "ls-files", "-zco", "--exclude-standard").stdout.split("\0")):
        if (ROOT / name).is_file():
            (repo / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, repo / name)
    (repo / "VERSION").write_text(f"{VERSION}\n")
    log = (repo / "CHANGELOG.md").read_text()
    (repo / "CHANGELOG.md").write_text(log.replace("\n## [", f"\n## [{VERSION}] - 2026-12-26\n\n- Something new\n\n## [", 1))
    git = ("git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "maintenance.auto=false")
    run(repo, "git", "init", "-q", "-b", "main")
    run(repo, "git", "add", "-A")
    run(repo, *git, "commit", "-qm", f"release: v{VERSION}")
    run(repo, *git, "tag", "-a", f"v{VERSION}", "-m", f"release: v{VERSION}")
    # Neither of them is in the tag, so neither can be in a package.
    (repo / "mods/director/not-released.js").write_text("")
    (repo / "install.sh").write_text("changed since\n")
    return repo


@pytest.fixture(scope="module")
def made(clone):
    run(clone, "scripts/package", VERSION, "dist", "--no-rpm")
    return clone / "dist"


@pytest.fixture
def unpacked(made, tmp_path):
    with tarfile.open(made / f"herdr-director-{VERSION}.tar.gz") as tar:
        tar.extractall(tmp_path)
    return tmp_path / f"herdr-director-{VERSION}"


def test_the_archive_has_the_files_of_the_tag_and_nothing_else(clone, unpacked):
    kept = run(clone, "git", "ls-tree", "-rz", f"v{VERSION}", "--", *SCRIPT["KEPT"]).stdout.split("\0")[:-1]
    wanted = {line.split("\t")[1]: line.split()[0] for line in kept}
    found = {str(path.relative_to(unpacked)): path for path in unpacked.rglob("*") if not path.is_dir() or path.is_symlink()}
    assert set(found) == set(wanted) | {"PACKAGED", "bin/herdr-director"}
    for name, mode in wanted.items():
        assert found[name].read_bytes() == subprocess.check_output(["git", "show", f"v{VERSION}:{name}"], cwd=clone, env=CLEAN), name
        assert bool(found[name].stat().st_mode & 0o100) == (mode == "100755"), name
    assert {"install.sh", "LICENSE", "VERSION", COMMAND} <= set(wanted) and not (unpacked / ".git").exists()
    assert not any(name.startswith(("tests/", "docs/", "scripts/", "packaging/")) for name in found)
    # What mise puts on the PATH: a link, because the command finds its folder through it.
    assert os.readlink(unpacked / "bin/herdr-director") == f"../{COMMAND}"
    assert "herdr-director" in run(unpacked, "bin/herdr-director", "--help").stdout


def test_the_archive_has_one_folder_one_date_and_no_trace_of_who_made_it(clone, made):
    with tarfile.open(made / f"herdr-director-{VERSION}.tar.gz") as tar:
        items = tar.getmembers()
    names = [item.name for item in items]
    assert names[0] == f"herdr-director-{VERSION}" and len(names) == len(set(names))
    assert all(name.startswith(f"herdr-director-{VERSION}/") for name in names[1:])
    date = int(run(clone, "git", "log", "-1", "--format=%ct", f"v{VERSION}").stdout)
    assert {(item.mtime, item.uid, item.gid, item.uname, item.gname) for item in items} == {(date, 0, 0, "root", "root")}


def test_the_same_bytes_twice_and_their_checksums(clone, made, tmp_path):
    run(clone, "scripts/package", VERSION, tmp_path / "again", "--no-rpm", TZ="Asia/Tokyo", LC_ALL="C")
    files = {path.name: path.read_bytes() for path in made.iterdir()}
    assert files == {path.name: path.read_bytes() for path in (tmp_path / "again").iterdir()}
    archive = f"herdr-director-{VERSION}.tar.gz"
    assert files["SHA256SUMS"].decode() == f"{hashlib.sha256(files[archive]).hexdigest()}  {archive}\n"


def test_it_refuses_what_is_not_a_release(clone, tmp_path):
    assert "no tag v9.8.6" in run(clone, "scripts/package", "9.8.6", tmp_path / "a", "--no-rpm", ok=False).stderr
    assert "without a v" in run(clone, "scripts/package", f"v{VERSION}", tmp_path / "a", "--no-rpm", ok=False).stderr
    run(clone, "git", "tag", "v9.9.9", f"v{VERSION}")
    assert "VERSION is not 9.9.9" in run(clone, "scripts/package", "9.9.9", tmp_path / "a", "--no-rpm", ok=False).stderr
    run(clone, "git", "tag", "-d", "v9.9.9")
    (tmp_path / "full").mkdir()
    (tmp_path / "full/mine").write_text("mine")
    assert "not empty" in run(clone, "scripts/package", VERSION, tmp_path / "full", "--no-rpm", ok=False).stderr
    assert sorted(path.name for path in tmp_path.iterdir()) == ["full"]


def test_install_sh_accepts_the_line_of_each_package(unpacked, tmp_path):
    """--link stops before anything else, and only in a folder that PACKAGED makes a package."""
    formula = re.search(r'"PACKAGED"\)\.atomic_write "(.*)\\n"', FORMULA.read_text())[1]
    assert (unpacked / "PACKAGED").read_text() == SCRIPT["MISE"] + "\n"
    for line, tool in ((SCRIPT["MISE"], "mise upgrade "), (SCRIPT["DNF"], "sudo dnf install https://"), (formula, "brew update && brew upgrade ")):
        assert line.startswith(tool) and len(line) <= 200 and line.isprintable()
        (unpacked / "PACKAGED").write_text(line + "\n")
        done = run(unpacked, "bash", "install.sh", "--link", ok=False, HOME=str(tmp_path / "home"), HERDR_APP_HOME=str(tmp_path / "home/herdr"))
        assert "is a package" in done.stderr
        # A good line goes on to the next check: with an empty PATH, the missing tools.
        done = run(unpacked, "/bin/bash", "install.sh", ok=False, HOME=str(tmp_path / "home"), HERDR_APP_HOME=str(tmp_path / "home/herdr"), PATH="/bin")
        assert "must hold one command" not in done.stderr and "Nothing was changed" in done.stdout + done.stderr
    assert not (tmp_path / "home").exists()


def test_the_guides_give_the_commands_of_the_packages():
    formula = re.search(r'"PACKAGED"\)\.atomic_write "(.*)\\n"', FORMULA.read_text())[1]
    updating, start = (ROOT / "docs/updating.md").read_text(), (ROOT / "docs/getting-started.md").read_text()
    for line in (SCRIPT["MISE"], SCRIPT["DNF"], formula):
        assert f"`{line} && herdr-director setup`" in updating and f"`{line}`" in (ROOT / "CONTRACT.md").read_text()
    assert f"{formula} && herdr-director setup" in (ROOT / "packaging/homebrew/README.md").read_text()
    assert SCRIPT["DNF"] in start and start.index("get.sh | sh") < start.index("### With mise, Homebrew or dnf")


def test_the_rpm_follows_the_version_and_never_touches_a_home(clone, tmp_path):
    spec = SPEC.read_text()
    lines = dict(re.findall(r"^(\w+): +(.*)$", spec, re.M))
    assert (lines["Name"], lines["Version"], lines["BuildArch"]) == ("herdr-director", "%{director_version}", "noarch")
    assert re.findall(r"^Requires: +(.*)$", spec, re.M) == ["bash", "git >= 2.31", "python3 >= 3.9"] and lines["AutoReqProv"] == "no"
    assert not re.search(r"^%(pre|post|preun|postun|pretrans|posttrans|trigger\w*|filetrigger\w*|transfiletrigger\w*)\b", spec, re.M)
    assert SCRIPT["DNF"].endswith("/releases/latest/download/" + SCRIPT["RPM"]) and VERSION not in SCRIPT["RPM"]

    # A stand-in for rpmbuild: what it is given, and that its file is one of the release.
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / "rpmbuild").write_text(f"""#!/bin/sh
printf '%s\\n' "$@" > {tmp_path}/said
echo "$SOURCE_DATE_EPOCH" > {tmp_path}/date
top=$(sed -n 's/^_topdir //p' {tmp_path}/said)
cp "$top/SOURCES/herdr-director-{VERSION}.tar.gz" {tmp_path}/source.tar.gz
mkdir -p "$top/RPMS/noarch" && echo rpm > "$top/RPMS/noarch/herdr-director-{VERSION}-1.noarch.rpm"
""")
    (tools / "rpmbuild").chmod(0o755)
    run(clone, "scripts/package", VERSION, tmp_path / "out", PATH=f"{tools}{os.pathsep}{os.environ['PATH']}")
    assert f"director_version {VERSION}" in (tmp_path / "said").read_text().splitlines()
    assert (tmp_path / "date").read_text() == run(clone, "git", "log", "-1", "--format=%ct", f"v{VERSION}").stdout
    with tarfile.open(tmp_path / "source.tar.gz") as tar:
        top = f"herdr-director-{VERSION}"
        assert tar.extractfile(f"{top}/PACKAGED").read().decode() == SCRIPT["DNF"] + "\n" and f"{top}/bin" not in tar.getnames()
    assert sorted(path.name for path in (tmp_path / "out").iterdir()) == ["SHA256SUMS", f"herdr-director-{VERSION}.tar.gz", "herdr-director.noarch.rpm"]
    assert len((tmp_path / "out/SHA256SUMS").read_text().splitlines()) == 2


def test_without_rpmbuild_it_says_so_and_makes_nothing(clone, tmp_path):
    tools = tmp_path / "tools"
    tools.mkdir()
    for name in ("git", "python3"):
        (tools / name).symlink_to(shutil.which(name))
    assert "rpmbuild is missing" in run(clone, "scripts/package", VERSION, tmp_path / "out", ok=False, PATH=str(tools)).stderr
    assert not (tmp_path / "out").exists()


@pytest.mark.skipif(not shutil.which("rpmbuild"), reason="needs rpmbuild")
def test_the_real_rpm_twice(clone, tmp_path):
    for name in ("a", "b"):
        run(clone, "scripts/package", VERSION, tmp_path / name)
    package = tmp_path / "a/herdr-director.noarch.rpm"
    assert package.read_bytes() == (tmp_path / "b/herdr-director.noarch.rpm").read_bytes()
    assert run(clone, "rpm", "-qp", "--qf", "%{VERSION} %{ARCH}", package).stdout == f"{VERSION} noarch"
    assert not run(clone, "rpm", "-qp", "--scripts", package).stdout
    files = run(clone, "rpm", "-qpl", package).stdout.split()
    assert all(name == "/usr/bin/herdr-director" or name.startswith("/usr/share/herdr-director") for name in files)


# ---------------------------------------------------------------- Homebrew

def test_the_formula_follows_the_release(made, monkeypatch, tmp_path, capsys):
    name = f"herdr-director-{VERSION}.tar.gz"
    base, copy = f"{TAP['RELEASES']}/download/v{VERSION}", tmp_path / "herdr-director.rb"
    shutil.copy(FORMULA, copy)
    pages = {f"{base}/{name}": (made / name).read_bytes(), f"{base}/SHA256SUMS": (made / "SHA256SUMS").read_bytes()}

    class Page(io.BytesIO):
        def geturl(self):
            return f"{TAP['RELEASES']}/tag/v{VERSION}"

    monkeypatch.setattr("urllib.request.urlopen", lambda url, timeout: Page(pages.get(url, b"")))
    monkeypatch.setitem(TAP["main"].__globals__, "FORMULA", copy)
    TAP["main"]()
    text, digest = copy.read_text(), hashlib.sha256(pages[f"{base}/{name}"]).hexdigest()
    assert f'  url "{base}/{name}"\n  sha256 "{digest}"\n' in text and text.count("\n") == FORMULA.read_text().count("\n")
    TAP["main"]()
    assert "has the last release" in capsys.readouterr().out and copy.read_text() == text

    # Another file under the same name: nothing is written.
    shutil.copy(FORMULA, copy)
    pages[f"{base}/{name}"] += b"x"
    with pytest.raises(ValueError, match="SHA256SUMS"):
        TAP["main"]()
    assert copy.read_text() == FORMULA.read_text()


def test_the_formula_never_writes_in_a_home_and_says_what_to_do_next():
    text = FORMULA.read_text()
    install = text[text.index("def install"):text.index("def caveats")]
    assert "HOME" not in install and "Dir.home" not in install and "system" not in install and "post_install" not in text
    # Homebrew moves CHANGELOG.md and LICENSE out of libexec.
    assert f'bin.install_symlink pkgshare/"{COMMAND}"' in install and "libexec." not in install
    caveats = text[text.index("def caveats"):text.index("test do")]
    assert caveats.index("brew install --cask herdr-app") < caveats.index("herdr-director setup") < caveats.index("herdr-director uninstall")


# ---------------------------------------------------------------- the release on GitHub

@pytest.fixture
def hub(clone, made, tmp_path):
    """scripts/publish with a stand-in for gh, which keeps the release in a file and can fail at one command."""
    dist = tmp_path / "dist"
    shutil.copytree(made, dist)
    (dist / "herdr-director.noarch.rpm").write_text("rpm")
    with (dist / "SHA256SUMS").open("a") as out:
        out.write(f"{hashlib.sha256(b'rpm').hexdigest()}  herdr-director.noarch.rpm\n")
    tools, state, said = tmp_path / "tools", tmp_path / "release.json", tmp_path / "said"
    tools.mkdir()
    (tools / "gh").write_text(f"""#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
state, words = Path({str(state)!r}), sys.argv[2:]
with open({str(said)!r}, "a") as out: out.write(" ".join(words) + "\\n")
if os.environ.get("FAIL") == words[0]: sys.exit("no answer")
release = json.loads(state.read_text()) if state.exists() else None
if release is None and words[0] != "create": sys.exit("release not found")
if words[0] == "view": print(json.dumps(release))
if words[0] == "create": release = {{"isDraft": True, "assets": [], "notes": sys.stdin.read()}}
if words[0] == "upload":
    names = {{Path(w).name for w in words[2:] if w != "--clobber"}} | {{a["name"] for a in release["assets"]}}
    release["assets"] = [{{"name": name, "state": "uploaded"}} for name in sorted(names)]
if words[0] == "edit": release.update(isDraft=False, latest="--latest=true" in words, notes=sys.stdin.read())
state.write_text(json.dumps(release))
""")
    (tools / "gh").chmod(0o755)

    def publish(ok=True, **env):
        said.write_text("")
        done = run(clone, "scripts/publish", VERSION, dist, ok=ok, PATH=f"{tools}{os.pathsep}{os.environ['PATH']}", **env)
        done.release, done.said = json.loads(state.read_text()) if state.exists() else None, said.read_text().splitlines()
        return done
    publish.dist, publish.state = dist, state
    return publish


def test_a_release_is_out_only_with_all_its_files(hub):
    release = hub().release
    assert (release["isDraft"], release["latest"], release["notes"]) == (False, True, "- Something new\n")
    assert [asset["name"] for asset in release["assets"]] == ["SHA256SUMS", f"herdr-director-{VERSION}.tar.gz", "herdr-director.noarch.rpm"]
    again = hub()
    assert "Nothing was changed" in again.stdout and [line.split()[0] for line in again.said] == ["view"]


@pytest.mark.parametrize("step", ["create", "upload", "edit"])
def test_a_run_that_stopped_leaves_a_draft_and_the_next_one_finishes(hub, step):
    stopped = hub(ok=False, FAIL=step)
    assert "no answer" in stopped.stderr and (stopped.release is None or stopped.release["isDraft"])
    done = hub()
    assert not done.release["isDraft"] and len(done.release["assets"]) == 3
    assert sum(line.startswith("create") for line in done.said) == (step == "create")  # never two drafts


def test_a_file_that_is_missing_comes_back_and_an_old_version_is_not_the_latest(clone, hub):
    hub()
    release = json.loads(hub.state.read_text())
    hub.state.write_text(json.dumps({**release, "assets": release["assets"][:1]}))
    run(clone, "git", "tag", "v9.10.0", f"v{VERSION}")
    try:
        done = hub()
    finally:
        run(clone, "git", "tag", "-d", "v9.10.0")
    assert len(done.release["assets"]) == 3 and done.release["latest"] is False


def test_nothing_is_sent_when_github_does_not_answer_or_a_file_is_wrong(hub):
    assert "did not say" in hub(ok=False, FAIL="view").stderr and hub(ok=False, FAIL="view").release is None
    (hub.dist / "herdr-director.noarch.rpm").write_text("another")
    assert "not the file of SHA256SUMS" in hub(ok=False).stderr
    (hub.dist / "herdr-director.noarch.rpm").unlink()
    wrong = hub(ok=False)
    assert "does not hold the files" in wrong.stderr and wrong.said == []


def yaml_of(path):
    yaml = pytest.importorskip("yaml", reason="needs PyYAML, which GitHub's part has")
    return yaml.safe_load((ROOT / path).read_text())


def test_the_workflow_adds_the_files_after_the_version_and_only_one_job_can_write():
    text = (ROOT / ".github/workflows/release.yml").read_text()
    flow = yaml_of(".github/workflows/release.yml")
    jobs = flow["jobs"]
    assert flow["permissions"] == {"contents": "read"} and list(flow["on"]) == ["push", "workflow_dispatch"]
    assert {name: job["permissions"] for name, job in jobs.items() if "permissions" in job} == {
        "release": {"contents": "write"}, "publish": {"contents": "write"}}
    # By hand, a version that is out gets its files: no test, no new version.
    assert all("github.event_name == 'push'" in jobs[name]["if"] for name in ("tests", "release"))
    assert jobs["files"]["needs"] == "release" and "files" in jobs["publish"]["needs"] and "!= 'success'" in jobs["missing"]["if"]
    commands = "\n".join(step["run"] for job in jobs.values() for step in job.get("steps", []) if "run" in step)
    assert "${{" not in commands and 'scripts/package "$VERSION" dist' in commands and 'scripts/publish "$VERSION" dist' in commands
    for name in ("files", "publish"):
        (checkout,) = [step["with"] for step in jobs[name]["steps"] if step.get("uses", "").startswith("actions/checkout@")]
        assert checkout == {"fetch-depth": 0, "persist-credentials": False}
    assert all(re.fullmatch(r"\S+@v\d+(\.\d+)*", use) for use in re.findall(r"uses: (\S+@\S+)", text))


def test_the_tap_tests_a_formula_before_it_pushes_and_only_that_step_has_the_token():
    flow = yaml_of("packaging/homebrew/.github/workflows/update.yml")
    (job,) = flow["jobs"].values()
    assert flow["permissions"] == {"contents": "read"} and job["permissions"] == {"contents": "write"}
    assert set(flow["on"]) == {"schedule", "workflow_dispatch"} and job["steps"][0]["with"]["persist-credentials"] is False
    runs = [step.get("run", "") for step in job["steps"]]
    assert "python3 update" in runs[1] and "brew test" in runs[2] and "git push" in runs[3] and len(runs) == 4
    assert [bool(re.search("token", json.dumps(step.get("env", {})), re.I)) for step in job["steps"]] == [False, False, False, True]
    assert "secrets." not in (ROOT / "packaging/homebrew/.github/workflows/update.yml").read_text()
