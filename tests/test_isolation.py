"""The tests never write to the project they run from."""
import os
from pathlib import Path
import subprocess
import sys

import pytest


def collect(tmp_path, *args, **env):
    env = {**os.environ, "PYTEST_ADDOPTS": "", **env}
    return subprocess.run([sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider", *args, __file__],
                          env=env, cwd=tmp_path, capture_output=True, text=True, timeout=60)


@pytest.mark.parametrize("linked", [False, True])
@pytest.mark.parametrize("how", ["--basetemp", "PYTEST_DEBUG_TEMPROOT", "TMPDIR"])
def test_a_temporary_folder_in_a_checkout_is_refused(tmp_path, how, linked):
    checkout, inside = tmp_path / "acme-shop", tmp_path / "acme-shop/.scratch/tests"
    inside.mkdir(parents=True)
    if linked:
        (checkout / ".git").write_text("gitdir: elsewhere\n")  # as in the worktree of a dev
    else:
        subprocess.run(["git", "init", "-q", str(checkout)], check=True)
    done = collect(tmp_path, *([f"{how}={inside}"] if how.startswith("-") else []), **({} if how.startswith("-") else {how: str(inside)}))
    assert done.returncode == 4 and f"is in the Git checkout {checkout.resolve()}" in done.stderr, done.stdout + done.stderr
    assert not list(inside.iterdir())


def test_a_temporary_folder_outside_is_accepted(tmp_path):
    done = collect(tmp_path, f"--basetemp={tmp_path / 'own'}")
    assert done.returncode == 0, done.stdout + done.stderr


def test_the_repository_of_a_git_hook_is_not_the_one_of_the_tests():
    assert not {"GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"} & set(os.environ)
