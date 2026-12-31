"""Tests of bin/director-accounts: discovery, emails, labels, config extras, robustness, no token ever printed."""
import base64
import importlib.machinery
import importlib.util
import json
import os
import runpy
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

_PATH = Path(__file__).resolve().parent.parent / "mods" / "director" / "bin" / "director-accounts"
_loader = importlib.machinery.SourceFileLoader("director_accounts", str(_PATH))
_spec = importlib.util.spec_from_loader("director_accounts", _loader)
ca = importlib.util.module_from_spec(_spec)
sys.modules["director_accounts"] = ca
_loader.exec_module(ca)

SECRET = "sk-very-secret-refresh-token"


def _jwt(claims: dict) -> str:
    enc = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")  # noqa: E731
    return f"{enc({'alg': 'none'})}.{enc(claims)}.c2lnbmF0dXJl"


def _claude(folder: Path, email=None, creds=True):
    folder.mkdir(parents=True, exist_ok=True)
    if creds:
        (folder / ".credentials.json").write_text(json.dumps({"claudeAiOauth": {"accessToken": SECRET}}))
    if email:
        (folder / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": email}}))


def _codex(folder: Path, claims=None):
    folder.mkdir(parents=True, exist_ok=True)
    tokens = {"access_token": SECRET, "refresh_token": SECRET}
    if claims is not None:
        tokens["id_token"] = _jwt(claims)
    (folder / "auth.json").write_text(json.dumps({"tokens": tokens}))


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A fake $HOME and $HERDR_APP_HOME."""
    h = tmp_path / "home"
    h.mkdir()
    monkeypatch.setenv("HOME", str(h))
    monkeypatch.setenv("HERDR_APP_HOME", str(tmp_path / "app"))
    return h


def _run(home_dir: Path) -> tuple[dict, str]:
    env = {**os.environ, "HOME": str(home_dir)}
    res = subprocess.run([sys.executable, str(_PATH)], capture_output=True, text=True, env=env, check=False)
    assert res.returncode == 0
    return json.loads(res.stdout), res.stdout


def test_discovery_and_exclusion(home):
    """Default always first; .claude-*/.codex-* folders need a marker file; files and other names are skipped."""
    _claude(home / ".claude", creds=False)
    (home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "me@work.com"}}))
    _claude(home / ".claude-personal", "me@example.com")
    _claude(home / ".claude_b", creds=True)
    (home / ".claude-empty").mkdir()                      # no marker: skipped
    (home / ".claude.json.backup").write_text("{}")      # a file: skipped
    _claude(home / ".claudette", "x@y.z")                 # not .claude[-_.]: skipped
    (home / ".codex-2").mkdir()
    (home / ".codex-2" / "config.toml").write_text("")
    (home / ".codexx").mkdir()
    accounts = ca.claude_accounts(str(home), {})
    assert [(a["dir"], a["label"], a["default"]) for a in accounts] == [
        (str(home / ".claude"), "me@work.com", True),
        (str(home / ".claude-personal"), "me@example.com", False),
        (str(home / ".claude_b"), "claude_b", False),
    ]
    codex = ca.codex_accounts(str(home), {})
    assert [(a["dir"], a["label"], a["email"], a["default"]) for a in codex] == [
        (str(home / ".codex"), "default", None, True),   # listed even when missing
        (str(home / ".codex-2"), "codex-2", None, False),
    ]


def test_claude_default_email_locations(home):
    """Default: ~/.claude.json first, then ~/.claude/.claude.json; other folders: <dir>/.claude.json only."""
    _claude(home / ".claude", "inner@x.com")
    assert ca.claude_email(str(home / ".claude"), str(home)) == "inner@x.com"
    (home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "outer@x.com"}}))
    assert ca.claude_email(str(home / ".claude"), str(home)) == "outer@x.com"
    _claude(home / ".claude-w")
    assert ca.claude_email(str(home / ".claude-w"), str(home)) is None  # ~/.claude.json is not its file


def test_codex_email_from_id_token(home):
    """The email claim, else the profile claim; a broken token gives None."""
    _codex(home / ".codex", {"email": "dev@openai.test"})
    assert ca.codex_email(str(home / ".codex")) == "dev@openai.test"
    _codex(home / ".codex-p", {"https://api.openai.com/profile": {"email": "p@openai.test"}})
    assert ca.codex_email(str(home / ".codex-p")) == "p@openai.test"
    (home / ".codex-bad").mkdir()
    (home / ".codex-bad" / "auth.json").write_text(json.dumps({"tokens": {"id_token": "a.!!!.c"}}))
    assert ca.codex_email(str(home / ".codex-bad")) is None
    assert ca.codex_email(str(home / "nowhere")) is None


def test_config_extras(home):
    """config.json accounts.<engine> folders are listed when they exist, even without a marker file."""
    (home / "work-claude").mkdir()
    cfg = {"accounts": {"claude": ["~/work-claude", "~/gone", 3], "codex": "nope"}}
    dirs = [a["dir"] for a in ca.claude_accounts(str(home), cfg)]
    assert dirs == [str(home / ".claude"), str(home / "work-claude")]
    assert len(ca.codex_accounts(str(home), cfg)) == 1


def test_duplicate_labels_are_disambiguated(home):
    """Two folders on the same account: 'label (folder)'."""
    _claude(home / ".claude", "same@x.com")
    _claude(home / ".claude-2", "same@x.com")
    labels = [a["label"] for a in ca.claude_accounts(str(home), {})]
    assert labels == ["same@x.com (claude)", "same@x.com (claude-2)"]


def test_symlink_to_default_is_the_default(home):
    """A folder that resolves to ~/.claude is not listed twice."""
    _claude(home / ".claude", "a@b.c")
    (home / ".claude-link").symlink_to(home / ".claude")
    assert len(ca.claude_accounts(str(home), {})) == 1


def test_cli_output_never_contains_tokens(home):
    """The JSON lists accounts and emails, never a token or the id_token itself."""
    _claude(home / ".claude", "a@b.c")
    _codex(home / ".codex", {"email": "c@d.e", "secret": SECRET})
    _codex(home / ".codex-2", {"email": "f@g.h"})
    (home.parent / "app" / "data" / "director").mkdir(parents=True)
    (home.parent / "app" / "data" / "director" / "config.json").write_text(
        json.dumps({"accounts": {"codex": [str(home / ".codex-2")]}}))
    data, raw = _run(home)
    assert SECRET not in raw and "eyJ" not in raw
    assert [a["label"] for a in data["codex"]] == ["c@d.e", "f@g.h"]
    assert set(data["claude"][0]) == {"dir", "label", "email", "default"}


def test_garbage_files_still_valid_json(home):
    """Broken JSON, a non-object, binary bytes, a bad config: still exit 0 with valid JSON."""
    (home / ".claude").mkdir()
    (home / ".claude.json").write_bytes(b"\xff\xfe\x00garbage")
    (home / ".claude-x").mkdir()
    (home / ".claude-x" / ".claude.json").write_text("[1, 2]")
    (home / ".codex").mkdir()
    (home / ".codex" / "auth.json").write_text('{"tokens": {"id_token": 42}}')
    (home / ".codex-y").mkdir()
    (home / ".codex-y" / "auth.json").write_text("{nope")
    (home.parent / "app" / "data" / "director").mkdir(parents=True)
    (home.parent / "app" / "data" / "director" / "config.json").write_text('{"accounts": [1]}')
    data, _ = _run(home)
    assert [a["label"] for a in data["claude"]] == ["default", "claude-x"]
    assert [a["label"] for a in data["codex"]] == ["default", "codex-y"]


@pytest.mark.parametrize("tool", ["accounts", "status", "statusline", "open", "restart-lead"])
def test_help_and_usage_without_side_effects(home, tool, tmp_path):
    _claude(Path.home() / ".claude", "private@example.org")
    marker = tmp_path / "called"
    for name in ("herdr-app", "hc"):
        stub = tmp_path / name
        stub.write_text(f"#!/bin/sh\ntouch '{marker}'\n")
        stub.chmod(0o755)
    env = dict(os.environ, PATH=f"{tmp_path}:{os.environ['PATH']}", HC_TERMINAL_ID="t4",
               DIRECTOR_USER_STATUSLINE=f"touch '{marker}'")
    for flag, exit_code in [("-h", 0), ("--help", 0), ("--invalid", 2)]:
        result = subprocess.run([_PATH.with_name("director-" + tool), flag], input="{}", env=env,
                                text=True, capture_output=True, timeout=5)
        assert result.returncode == exit_code and "usage:" in result.stdout + result.stderr
        assert "private@example.org" not in result.stdout + result.stderr
        assert not marker.exists() and not list((tmp_path / "app/data/director").glob("*restart*"))


def test_restart_is_atomic_private_and_portable(home, tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    import time
    root = Path(os.environ["HERDR_APP_HOME"]) / "data/director"
    root.mkdir(exist_ok=True, parents=True)
    victim = tmp_path / "victim"
    victim.write_text("unchanged")
    for name in ("restart.json.tmp", "restart-t0.json"):
        (root / name).symlink_to(victim)
    terminals = [f"t{i % 5}" for i in range(10)]
    before = time.time_ns() // 1_000_000

    def request(term):
        subprocess.run([_PATH.with_name("director-restart-lead"), term], check=True, capture_output=True)
        data = json.loads((root / f"restart-{term}.json").read_text())
        assert data["terminal"] == term and before <= data["at"] <= time.time_ns() // 1_000_000

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(request, terminals))
    assert victim.read_text() == "unchanged"
    assert sorted(p.name for p in root.iterdir()) == ["restart-t0.json", "restart-t1.json", "restart-t2.json",
                                                      "restart-t3.json", "restart-t4.json", "restart.json.tmp"]
    for i in range(5):
        path = root / f"restart-t{i}.json"
        assert not path.is_symlink() and path.stat().st_mode & 0o777 == 0o600


def test_restart_requests_of_two_leads_are_both_kept(home):
    """One shared file let the second request replace the first."""
    root = Path(os.environ["HERDR_APP_HOME"]) / "data/director"
    root.mkdir(exist_ok=True, parents=True)
    kept = ["restart.json", "restart-notes.txt", "state.json", "restart-t5.json"]
    old = ["restart-t3.json", "restart-t4.json"]
    for name in kept + old:
        (root / name).write_text("{}")
    for name in old:
        (root / name).write_text(json.dumps({"terminal": name[8:-5], "at": 1}))
    for name in old + kept[:3]:
        os.utime(root / name, (time.time() - 601,) * 2)
    for term in ("t1", "t2b"):
        done = subprocess.run([_PATH.with_name("director-restart-lead"), term], check=True, capture_output=True, text=True)
        assert done.stdout == f"Restart requested for {term}: the lead restarts on its session once its turn ends.\n"
    assert [json.loads((root / f"restart-{t}.json").read_text())["terminal"] for t in ("t1", "t2b")] == ["t1", "t2b"]
    assert sorted(p.name for p in root.iterdir()) == sorted(kept + old + ["restart-t1.json", "restart-t2b.json"])


def test_a_lead_that_cannot_reopen_its_conversation_is_told_to_write_the_handoff(home):
    root = Path(os.environ["HERDR_APP_HOME"]) / "data/director"
    root.mkdir(exist_ok=True, parents=True)
    engines = {"t1": "agy", "t2": "claude", "t3": "acp:opencode", "t4": "gone"}
    (root / "leads.json").write_text(json.dumps({term: {"engine": engine} for term, engine in engines.items()}))
    said = {term: subprocess.run([_PATH.with_name("director-restart-lead"), term], check=True, capture_output=True, text=True).stdout
            for term in (*engines, "t5")}
    assert "with a new conversation" in said["t1"] and "handoff" in said["t1"]
    assert all("restarts on its session" in said[term] for term in ("t2", "t3", "t4", "t5"))
    # The install also puts a copy of the tool in a folder that has no lead/ beside it.
    copy, lead = home / "bin/director-restart-lead", root.parents[1] / "mods/director/lead"
    copy.parent.mkdir()
    lead.mkdir(parents=True)
    for file, source in ((copy, _PATH.with_name(copy.name)), (lead / "engines.json", _PATH.parents[1] / "lead/engines.json")):
        shutil.copy(source, file)
    for term in ("t1", "t2"):
        assert subprocess.run([copy, term], check=True, capture_output=True, text=True).stdout == said[term]


@pytest.mark.parametrize("term", ["../t1", "vps/t3", "t1/", "t 1", "t1\n", ".", "t" * 65, 't"1'])
def test_restart_refuses_a_terminal_that_is_not_a_local_address(home, term):
    root = Path(os.environ["HERDR_APP_HOME"]) / "data/director"
    done = subprocess.run([_PATH.with_name("director-restart-lead"), "--", term], capture_output=True, text=True)
    assert done.returncode == 2 and "terminal" in done.stderr
    assert not root.exists() or not list(root.glob("*restart*"))


def test_restart_says_why_it_cannot_save(home):
    root = Path(os.environ["HERDR_APP_HOME"]) / "data/director"
    root.parent.mkdir(exist_ok=True, parents=True)
    root.write_text("not a folder")
    done = subprocess.run([_PATH.with_name("director-restart-lead"), "t1"], capture_output=True, text=True)
    assert done.returncode == 1 and done.stderr.startswith("director-restart-lead: cannot save the request")
    assert "Traceback" not in done.stderr


def test_open_does_not_wait_forever(home, tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("HC_TERMINAL_ID", "t1")
    api = runpy.run_path(str(_PATH.with_name("director-open")))
    limits = []

    def hang(args, **kwargs):
        limits.append(kwargs.get("timeout"))
        raise subprocess.TimeoutExpired(args, kwargs.get("timeout"))
    monkeypatch.setattr(subprocess, "run", hang)
    monkeypatch.setattr(sys, "argv", ["director-open", "--menu"])
    assert api["main"]() == 1 and "not reachable" in capsys.readouterr().err
    assert len(limits) == 2 and all(limits)


def test_open_from_a_removed_folder(home, tmp_path):
    """The focused tab can still be in the worktree of a finished dev."""
    stub = tmp_path / "herdr-app"
    stub.write_text(f"#!/bin/sh\necho \"$3\" > '{tmp_path}/props'\n")
    stub.chmod(0o755)
    gone = tmp_path / "gone"
    gone.mkdir()
    command = 'cd "$1" && rmdir "$1" && exec "$2" "$3"'
    done = subprocess.run(["/bin/sh", "-c", command, "sh", gone, sys.executable, _PATH.with_name("director-open")],
                          env=dict(os.environ, PATH=f"{tmp_path}:{os.environ['PATH']}"), capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    assert json.loads((tmp_path / "props").read_text()) == {"mod": "director", "name": "Director", "props": {}}


@pytest.mark.parametrize("menu, panes, after, close", [
    (False, ["t4"], ["t4"], False), (True, ["t4", "t5"], ["t4"], False),
    (True, ["t4"], ["t4", "t5"], False), (True, ["t4"], ["t5"], False), (True, ["t4"], ["t4"], True),
])
def test_open_only_closes_verified_launcher(monkeypatch, menu, panes, after, close):
    import runpy
    calls = []
    opened = runpy.run_path(str(_PATH.with_name("director-open")))
    monkeypatch.setenv("HC_TERMINAL_ID", "t4")
    monkeypatch.setattr(sys, "argv", ["director-open"] + (["--menu"] if menu else []))
    monkeypatch.setattr(opened["time"], "sleep", lambda _: None)

    def run(args, **kw):
        calls.append(args)
        terms = after if len(calls) > 1 else panes
        tab = {"id": "test", "terminals": [{"terminal": t} for t in terms]}
        return subprocess.CompletedProcess(args, 0, json.dumps({"spaces": [{"tabs": [tab]}]}))

    monkeypatch.setattr(subprocess, "run", run)
    assert opened["main"]() == 0
    assert sum("tab.new" in c for c in calls) == 1
    assert sum("tab.close" in c for c in calls) == int(close)
