"""Keep both imported tools and their subprocesses away from the caller's Herdr home."""
import json
import os
from pathlib import Path
import shutil
import tempfile

import pytest


def pytest_configure(config):
    outside_git(config.getoption("basetemp") or os.environ.get("PYTEST_DEBUG_TEMPROOT"), tempfile.gettempdir())
    # director-dev binds its settings paths at import, before fixtures run.
    home = tempfile.TemporaryDirectory(prefix="director-tests-")
    config.add_cleanup(home.cleanup)
    env = pytest.MonkeyPatch()
    config.add_cleanup(env.undo)
    kept = unsigned(os.environ)
    for name in set(os.environ) - set(kept):
        env.delenv(name)
    for name in ("GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):  # a hook of Git has them: they name the real repository
        env.delenv(name, raising=False)
    env.setenv("PATH", kept["PATH"])
    env.setenv("HERDR_APP_HOME", home.name)
    env.setenv("XDG_CACHE_HOME", home.name + "/cache")  # compiled code too (cached.py)


def outside_git(*folders):
    """Stop before the first test. In a checkout, a test's project would be that checkout: its tickets went to the real Board."""
    for folder in filter(None, folders):
        folder = Path(folder).resolve()
        checkout = next((p for p in (folder, *folder.parents) if os.path.lexists(p / ".git")), None)
        if checkout:
            raise pytest.UsageError(f"The temporary folder {folder} is in the Git checkout {checkout}, so the tests would write to that project. "
                                    "Use a folder outside: see --basetemp and TMPDIR.")


@pytest.fixture(autouse=True)
def _no_inherited_terminal(monkeypatch, tmp_path):
    monkeypatch.setenv("HERDR_APP_HOME", str(tmp_path / "herdr-test-home"))
    # Run from a Director lead or dev terminal, these would make the tools label the real terminal through hc.
    # Tests that need an identity set their own.
    for key in ("CLAUDE", "CODEX", "AGY", "BIN", "USER_STATUSLINE", "DEBUG", "NO_AUTO_UPDATE", "UI_SANDBOX"):
        monkeypatch.delenv("DIRECTOR_" + key, raising=False)
    for name in ("HC_TERMINAL_ID", "HC_SCOPE"):
        monkeypatch.delenv(name, raising=False)


def unsigned(env):
    """The environment without what a Director terminal adds: there, each commit of a test would get Director's trailer."""
    names = ("GIT_CONFIG_PARAMETERS", "BASH_ENV", "ZDOTDIR", "CLAUDE_ENV_FILE")
    kept = {k: v for k, v in env.items() if not (k in names and ("/sign/" in v or "hook.director-" in v) or k.startswith(("DIRECTOR_SIGN_", "BASH_FUNC_")))}
    kept["PATH"] = os.pathsep.join(p for p in env.get("PATH", os.defpath).split(os.pathsep) if not os.path.exists(os.path.join(p, ".director-sign")))
    return kept


@pytest.fixture
def own_terminal(monkeypatch, tmp_path_factory):
    """A stand-in for hc, first in PATH: the test's own process is the terminal t1, so nothing asks the real Herdr."""
    tools = tmp_path_factory.mktemp("hc")
    info = json.dumps({"address": "t1", "state": "live", "pid": os.getpid(), "labels": {}})
    (tools / "hc").write_text(f"""#!/bin/sh
case $1 in ls) echo '{{"terminals": []}}';; get) echo '{info}';; esac
""")
    (tools / "hc").chmod(0o755)
    monkeypatch.setenv("PATH", f"{tools}{os.pathsep}{os.environ['PATH']}")
    return tools


@pytest.fixture
def installed_runtime(monkeypatch, tmp_path_factory):
    """Install the real first-use helper with a disposable post-upgrade generation."""
    app = tmp_path_factory.mktemp("upgraded").resolve()
    monkeypatch.setenv("HERDR_APP_HOME", str(app))
    data = app / "data"
    shutil.copytree(Path(__file__).resolve().parents[1] / "migration", data / "director/migration",
                    ignore=shutil.ignore_patterns("__pycache__"))
    (data / ".director-install.lock").touch()
    state = data / ".director-migration"
    generation = "generation-" + "0" * 32
    (state / generation / "projects").mkdir(parents=True)
    info = app.stat()
    (state / "current").write_text(json.dumps({
        "version": 1, "generation": generation, "home": {"dev": info.st_dev, "ino": info.st_ino},
        "session": "test", "core": "test",
    }))
    return app
