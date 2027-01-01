"""Cross-engine handoff and preferences. All accounts and projects live in temporary folders."""
import json
import os
import re
import stat
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest

DEV = Path(__file__).resolve().parents[1] / "mods/director/bin/director-dev"


@pytest.fixture
def project(tmp_path):
    root, home, app = (tmp_path.resolve() / name for name in ("my_project.v2", "home", "herdr"))
    data = app / "data/director"
    for folder in (root, home, data):
        folder.mkdir(parents=True)
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "HERDR_APP_HOME": str(app),
           "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1", "GIT_CONFIG_NOSYSTEM": "1"}

    def run(*args, cwd=root, code=0):
        result = subprocess.run(args, cwd=cwd, env=env, text=True, capture_output=True, timeout=10)
        assert result.returncode == code, (result.stderr, result.stdout)
        return result.stdout

    def cli(*args, **kwargs):
        return run(sys.executable, DEV, *args, **kwargs)

    return SimpleNamespace(root=root, home=home, data=data, meta=root / ".director", env=env, run=run, cli=cli)


def put(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_empty_context_and_shows_create_nothing(project):
    p = project
    data = json.loads(p.cli("context", "--json"))
    assert data["state"] is data["memory"] is None
    assert data["instructions"] == data["claude_memory"] == []
    assert p.cli("state", "--show") == p.cli("memory", "show") == ""
    assert all(not list(d.iterdir()) for d in (p.home, p.data, p.root))


@pytest.mark.parametrize("engine,expected", [
    ("claude", ["codex", "agy", "agy-config", "repo-agents"]),
    ("codex", ["claude", "agy", "agy-config", "repo-claude"]),
    ("agy", ["claude", "codex", "repo-claude"]),
    ("custom", ["claude", "codex", "agy", "agy-config", "repo-claude", "repo-agents"]),
])
def test_other_engine_instructions(project, engine, expected):
    p = project
    for path, text in [(p.home / ".claude/CLAUDE.md", "claude"), (p.home / ".codex/AGENTS.md", "codex"),
                       (p.home / ".gemini/GEMINI.md", "agy"), (p.home / ".gemini/config/AGENTS.md", "agy-config"),
                       (p.root / "CLAUDE.md", "repo-claude"), (p.root / "AGENTS.md", "repo-agents")]:
        put(path, text)
    data = json.loads(p.cli("context", "--engine", engine, "--json"))
    assert [part["text"] for part in data["instructions"]] == expected


def test_swapped_lead_reads_both_claude_indexes_and_selected_instructions(project):
    p = project
    account = p.home / "claude work"
    sub = Path("projects") / re.sub("[^A-Za-z0-9]", "-", str(p.root)) / "memory/MEMORY.md"
    indexes = [put(account / sub, "work index"), put(p.home / ".claude" / sub, "default index")]
    instructions = put(account / "CLAUDE.md", "reply in French")
    put(p.home / ".claude/CLAUDE.md", "other profile")
    put(p.home / ".codex/AGENTS.md", "native")
    project_state = {"lead": {"engine": "codex"}, "dev": {"engine": "claude",
                     "agents": {"claude": {"account": str(account)}}}}
    put(p.data / "state.json", json.dumps({"projects": {str(p.root): project_state}}))
    p.cli("memory", "add", "Use local checks")
    p.cli("state", "--file", put(p.home / "handoff", "T-1 waiting"))
    output = p.cli("context")
    parts = ["Handoff state", "engine: codex", "T-1 waiting", "Project memory", "Use local checks",
             "Claude memory index", "work index", "default index", "Other engines", str(instructions),
             "reply in French", "learned.md"]
    assert [output.index(s) for s in parts] == sorted(output.index(s) for s in parts)
    assert "native" not in output and "other profile" not in output
    assert [path.read_text() for path in indexes] == ["work index", "default index"]
    project_state["lead"] = {"engine": "claude", "account": str(account)}
    put(p.data / "state.json", json.dumps({"projects": {str(p.root): project_state}}))
    assert "work index" in p.cli("context", "--engine", "codex")


def test_account_env_and_registered_engine(project):
    p = project
    for key, name, text in [("CLAUDE_CONFIG_DIR", "CLAUDE.md", "custom Claude"),
                            ("CODEX_HOME", "AGENTS.md", "custom Codex")]:
        p.env[key] = str(p.home / key)
        put(p.home / key / name, text)
    put(p.data / "config.json", '{"roles":{"lead":"codex"}}')
    assert "custom Claude" in p.cli("context")
    p.env["HC_TERMINAL_ID"] = "t1"
    put(p.data / "leads.json", '{"t1":{"engine":"claude"}}')
    assert "custom Codex" not in p.cli("context")  # the configured lead unsets inherited values
    put(p.data / "config.json", '{"roles":{"lead":"codex"},"codex":"env CODEX_HOME=~/CODEX_HOME codex"}')
    assert "custom Codex" in p.cli("context")
    assert "custom Claude" in p.cli("context", "--engine", "codex")
    p.cli("state", "--file", put(p.home / "file", "Ready"))
    assert "engine: claude" in p.cli("state", "--show")


def test_a_lead_without_account_folders(own_terminal, project):
    p = project
    p.env["PATH"] = f"{own_terminal}{os.pathsep}{p.env.get('PATH', os.defpath)}"
    put(p.home / ".claude/CLAUDE.md", "claude rules")
    for engine in ("agy", "acp:opencode"):
        put(p.data / "state.json", json.dumps({"projects": {str(p.root): {"lead": {"engine": "agy"}}}}))
        p.env["HC_TERMINAL_ID"] = "t1"
        put(p.data / "leads.json", json.dumps({"t1": {"engine": engine}}))
        assert "claude rules" in p.cli("context")
        p.cli("state", "--file", put(p.home / "file", "Ready"))
        assert f"engine: {engine}" in p.cli("state", "--show")
    del p.env["HC_TERMINAL_ID"]
    p.cli("state", "--file", p.home / "file")
    assert "engine: agy" in p.cli("state", "--show")  # the project's lead
    put(p.data / "state.json", json.dumps({"projects": {str(p.root): {"lead": {"engine": "acp:gone"}}}}))
    p.cli("state", "--file", p.home / "file")
    assert "engine: claude" in p.cli("state", "--show")  # an agent that was removed


def test_override_and_caps(project):
    p = project
    put(p.root / "AGENTS.md", "ignored")
    for path in [p.meta / "lead-state.md", p.meta / "memory.md", p.home / "rules", p.root / "prefs"]:
        put(path, "é" * 10000 + "END")
    paths = ["~/rules", "prefs", "prefs"] + ["missing"] * 9 + ["AGENTS.md"]
    put(p.data / "config.json", json.dumps({"shared_instructions": paths}))
    data = json.loads(p.cli("context", "--json"))
    assert data["instructions_truncated"]
    assert [e["path"] for e in data["instructions"]] == [str(p.home / "rules"), str(p.root / "prefs")]
    for e in [data["state"], data["memory"], *data["instructions"]]:
        assert e["truncated"] and e["text"] == "é" * 4096
    text = p.cli("context")
    assert text.count("truncated") == 5 and "END" not in text and "ignored" not in text
    assert "learned.md" in text.splitlines()[-1]
    put(p.data / "config.json", '{"shared_instructions":[]}')
    assert not json.loads(p.cli("context", "--json"))["instructions"]


def test_memory_updates_are_serialized_and_idempotent(project):
    p = project
    p.cli("memory", "add", "  Français  ")
    p.cli("memory", "add", "Français")
    assert p.cli("memory", "show") == "Français\n"
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda n: p.cli("memory", "add", str(n)), range(8)))
    p.cli("memory", "rm", " Français")
    p.cli("memory", "rm", "Français")
    for bad in (" ", "two\nlines", "é" * 4096):
        p.cli("memory", "add", bad, code=1)
    assert sorted(p.cli("memory", "show").splitlines()) == list("01234567")
    assert stat.S_IMODE((p.meta / "memory.md").stat().st_mode) == 0o600


def test_state_atomic_and_size_includes_header(project):
    p = project
    src = put(p.home / "state", "T-1 waiting\n")
    p.cli("state", "--file", src, "--engine", "agy")
    path = p.meta / "lead-state.md"
    with path.open() as first:
        p.cli("state", "--file", put(src, "T-2 done\n"), "--engine", "codex")
        assert re.fullmatch(r"updated_at: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\nengine: agy\n\nT-1 waiting\n", first.read())
    saved = p.cli("state", "--show")
    assert saved.endswith("engine: codex\n\nT-2 done\n")
    for size in (8192, 100000):
        p.cli("state", "--file", put(src, "a" * size), code=1)
    assert path.read_text() == saved and stat.S_IMODE(path.stat().st_mode) == 0o600


def test_worktree_writes_are_private_and_shared(project):
    p = project
    p.run("git", "init", "-q")
    p.run("git", "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-qm", "base", "--allow-empty")
    work = p.home / "dev"
    p.run("git", "worktree", "add", "-q", "-b", "dev", work)
    p.cli("memory", "add", "local", cwd=work)
    p.cli("state", "--file", put(p.home / "file", "ready"), cwd=work)
    assert not (work / ".director").exists()
    put(p.meta / ".memory.md.123456abcdef.tmp", "interrupted")
    assert p.run("git", "status", "--porcelain") == ""
    assert p.cli("context") == p.cli("context", cwd=work)
    assert "local" in p.cli("context") and "ready" in p.cli("context")
    p.run("git", "add", "-f", ".director/memory.md")
    p.cli("memory", "add", "private", code=1)
    assert p.cli("memory", "show") == "local\n"


def test_existing_ignore_rules_are_preserved(project):
    p = project
    p.run("git", "init", "-q")
    rules = put(p.meta / ".gitignore", "/memory.md\n")
    p.cli("memory", "add", "local")
    p.cli("state", "--file", put(p.home / "state", "unprotected"), code=1)
    assert rules.read_text() == "/memory.md\n"
    assert not (p.meta / "lead-state.md").exists()


def test_refuse_links_and_skip_non_regular_instructions(project):
    p = project
    p.meta.mkdir()
    target = put(p.home / "target", "sensitive-content")
    (p.meta / "memory.md").symlink_to(target)
    (p.meta / "lead-state.md").symlink_to(target)
    (p.root / "AGENTS.md").symlink_to(target)
    os.mkfifo(p.home / "pipe")
    put(p.data / "config.json", '{"shared_instructions":["AGENTS.md","~/pipe"]}')
    assert "sensitive-content" not in p.cli("context")
    p.cli("memory", "add", "bad", code=1)
    p.cli("state", "--file", target, code=1)
    assert target.read_text() == "sensitive-content"


def test_quick_start_sharing_choice_before_opening_the_tab(project):
    guide = (DEV.parents[3] / "docs/getting-started.md").read_text()
    before = guide.split("## 2. Open Director")[0]
    assert "only reads its own instructions" not in before
    for word in ("handoff", "project memory", "tickets", "devs", "decisions", "away", "other agents", "provider", "MEMORY.md"):
        assert word in before
    config = before.split("```json\n", 1)[1].split("```")[0]
    p = project
    put(p.root / "CLAUDE.md", "Project instructions")
    put(p.home / ".claude/CLAUDE.md", "Other instructions")
    put(p.home / ".claude/projects" / re.sub("[^A-Za-z0-9]", "-", str(p.root)) / "memory/MEMORY.md", "Index")
    put(p.meta / "memory.md", "Project memory")
    put(p.data / "config.json", config)
    data = json.loads(p.cli("context", "--engine", "codex", "--json"))
    assert not data["instructions"]
    assert data["memory"]["text"] == "Project memory"
    assert [entry["text"] for entry in data["claude_memory"]] == ["Index"]
