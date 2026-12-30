"""The shell and mod run the same scripts, with isolated settings and no Herdr connection."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys

import pytest

BIN = Path(__file__).parents[1] / "mods/director/bin"


def run(home, name, *args, python=False, **overrides):
    env = dict(HOME=str(home), HERDR_APP_HOME=str(home / "app"), PATH=os.environ["PATH"], **overrides)
    command = [sys.executable, BIN / name] if python else [BIN / name]
    return subprocess.run([*command, *args], env=env, cwd=home, input="{}", text=True,
                          capture_output=True, timeout=10)


TOOLS = ("a2a", "accounts", "acp", "agents", "chat", "connect", "dev", "forge", "github", "issue", "local", "open", "restart-lead", "sign", "status",
         "statusline", "team", "ticket", "update", "watch", "workflow")


def test_standalone_source_commands_and_skills():
    scripts = {p for p in BIN.iterdir() if p.is_file() or p.is_symlink()}
    assert scripts == {BIN / "herdr-director", *(BIN / ("director-" + name) for name in TOOLS)}
    for path in scripts:
        assert not path.is_symlink() and os.access(path, os.X_OK)
        assert path.read_bytes().startswith(b"#!/usr/bin/env python3\n")
    root = BIN.parents[2]
    assert [p for p in (root / "mods").iterdir() if p.is_dir()] == [root / "mods/director"]
    assert set((root / "skill").rglob("SKILL.md")) == {
        root / "skill/director/SKILL.md", root / "skill/director-issues/SKILL.md"}


@pytest.mark.parametrize("tool", [*("director-" + name for name in TOOLS), "herdr-director"])
def test_help_and_exit_codes(tmp_path, tool):
    # director-github and director-forge group all invalid input under exit 1, including parser errors.
    for flag, code in [("--help", 0), ("--invalid", 1 if tool in ("director-github", "director-forge") else 2)]:
        results = [run(tmp_path, tool, flag, python=py) for py in (True, False)]
        assert [r.returncode for r in results] == [code, code]
        for field in ("stdout", "stderr"):
            a, b = [getattr(r, field) for r in results]
            assert a.split() == b.split()


@pytest.mark.parametrize("args", [("ticket", "list", "--json"), ("dev", "decisions", "--json"),
                                  ("dev", "name", "t-100"), ("team", "list", "--json"), ("accounts",), ("update", "changelog")])
def test_same_data_and_output(tmp_path, args):
    results = [run(tmp_path, "director-" + args[0], *args[1:], python=py) for py in (True, False)]
    assert all(r.returncode == 0 for r in results)
    assert results[0].stdout == results[1].stdout and results[0].stderr == results[1].stderr


def test_statusline_suppression_and_self_reference(tmp_path):
    def line(command):
        return run(tmp_path, "director-statusline", DIRECTOR_USER_STATUSLINE=command)

    assert line("echo new").stdout.strip() == "new"
    for cmd in ("", "echo director-statusline", f"echo {BIN / 'director-statusline'}"):
        result = line(cmd)
        assert result.stdout.strip() == "Claude" and result.stderr == ""


@pytest.mark.parametrize("value", ["", "1"])
def test_debug_preserves_stdout(tmp_path, value):
    r = run(tmp_path, "director-ticket", "list", "--json", DIRECTOR_DEBUG=value)
    assert r.returncode == 0 and not r.stderr and r.stdout.strip() == "[]"


def test_kept_compiled_code_follows_the_command(tmp_path):
    """Same arguments, exit code, module globals and folder as a direct start. The installed folder stays untouched."""
    command = tmp_path / "bin/director-sample"
    command.parent.mkdir()
    source = ("import json, sys, sibling, graphlib\nfrom pathlib import Path\nif __name__ == '__main__':\n"
              "    print(json.dumps([{}, sys.argv, str(Path(__file__).name), sibling.X, graphlib.__cached__]))\n    sys.exit(3)\n")
    (command.parent / "sibling.py").write_text("X = 7\n")
    env = {**os.environ, "XDG_CACHE_HOME": str(tmp_path / "cache"), "PYTHONDONTWRITEBYTECODE": ""}
    env.pop("PYTHONPYCACHEPREFIX", None)

    def run():
        done = subprocess.run([sys.executable, str(BIN.parent / "cached.py"), str(command), "a", "--b"], env=env,
                              capture_output=True, text=True)
        assert done.returncode == 3, done.stderr
        return json.loads(done.stdout)
    for version in (1, 1, 22):
        command.write_text(source.format(version))
        found = run()
        assert found[:4] == [version, [str(command), "a", "--b"], "director-sample", 7]
        assert "compiled" not in found[4]  # the standard library keeps its own
    assert len([p for p in (tmp_path / "cache/director/compiled").rglob("*.pyc")]) == 1
    (tmp_path / "cache/director").rename(tmp_path / "old")
    (tmp_path / "cache").chmod(0o500)  # nowhere to keep it: it still runs
    try:
        assert run()[0] == 22
    finally:
        (tmp_path / "cache").chmod(0o700)


def test_director_dev_reads_another_command_once():
    """It asks for its functions dozens of times in one start."""
    dev = runpy.run_path(str(BIN / "director-dev"))
    assert dev["sibling"]("director-ticket") is dev["sibling"]("director-ticket")


def in_a_lead_terminal(tmp_path):
    """The environment of a known lead, whose ticket commands also read director-dev."""
    data = tmp_path / "app/data/director"
    data.mkdir(parents=True)
    (data / "leads.json").write_text(json.dumps({"t0": {"project": str(tmp_path), "engine": "claude", "started_at": 1}}))
    return {**os.environ, "HERDR_APP_HOME": str(tmp_path / "app"), "XDG_CACHE_HOME": str(tmp_path / "cache"), "HC_TERMINAL_ID": "t0"}, data


@pytest.mark.parametrize("command, args, used", [
    ("director-dev", ["note", "orders", "hello"], ["director-ticket"]), ("director-ticket", ["list"], ["director-dev"]),
    ("director-watch", ["scan", "--devs", "[]"], ["director-ticket"])])
def test_a_command_keeps_the_compiled_code_of_the_ones_it_uses(tmp_path, command, args, used):
    env, data = in_a_lead_terminal(tmp_path)
    place = ["--root", str(tmp_path), "--data", str(data)] if command == "director-watch" else []
    subprocess.run([sys.executable, str(BIN / command), *args, *place], env=env, cwd=tmp_path, check=True)
    assert [p.name.partition("cpython")[0].rstrip(".") for p in (tmp_path / "cache/director/compiled").rglob("*.pyc")] == used


def test_an_empty_home_variable_is_the_usual_home(tmp_path):
    """Else private notes land in the current folder."""
    home, shop = tmp_path / "home", tmp_path / "shop"
    data = home / ".config/herdr-app/data/director"
    data.mkdir(parents=True)
    shop.mkdir()
    (data / "leads.json").write_text(json.dumps({"t0": {"project": str(shop), "engine": "acp:x", "started_at": 1}}))
    (data / "state.json").write_text(json.dumps({"projects": {str(shop): {"lead": {"follow_ci": True}}}}))
    env = {**os.environ, "HOME": str(home), "HERDR_APP_HOME": "", "XDG_CACHE_HOME": str(tmp_path / "cache")}
    subprocess.run([sys.executable, str(BIN / "director-dev"), "note", "orders", "hello"], env=env, cwd=shop, check=True)
    assert list(data.glob("inboxes/*/orders.json")) and not list(shop.iterdir())
    code = ("import runpy, sys\nticket = runpy.run_path(sys.argv[1])\nprint(ticket['added_lead'](), ticket['local_ci_enabled'](sys.argv[2]))")
    said = subprocess.run([sys.executable, "-c", code, str(BIN / "director-ticket"), str(shop)], env=env, cwd=shop, capture_output=True, text=True)
    assert said.stdout.split() == ["True", "True"], said.stderr


def private(tmp_path):
    return {**os.environ, "HOME": str(tmp_path), "HERDR_APP_HOME": str(tmp_path / "app"), "XDG_CACHE_HOME": str(tmp_path / "cache"),
            "PYTHONDONTWRITEBYTECODE": ""}


@pytest.mark.parametrize("words, used", [
    (["director-team", "list"], {"director-ticket"}), (["director-agents", "list"], {"director-ticket"}), (["director-connect", "list"], {"director-ticket"}),
    (["director-github", "--help"], {"director-issue", "director-ticket"}),
    (["director-forge", "--help"], {"director-github", "director-issue", "director-sign", "director-ticket", "director-watch"}),
    # Without n8n or a model, these two answer before they need another command.
    (["-c", "from workflow import n8n, store; store.ticket_api(); n8n.tool('director-connect', 'list')"], {"director-connect", "director-ticket"}),
    (["-c", "import local; local.ticket_api()"], {"director-ticket"}), (["-c", "import runtimes; runtimes.agents()"], {"director-agents"})])
def test_the_commands_of_the_pages_keep_the_compiled_code_of_the_ones_they_use(tmp_path, words, used):
    """They start again and again while their page is open."""
    words = words if words[0] == "-c" else [str(BIN / words[0]), *words[1:]]
    subprocess.run([sys.executable, *words], env={**private(tmp_path), "PYTHONPATH": str(BIN.parent)}, cwd=tmp_path, capture_output=True, check=True)
    assert {p.name.partition("cpython")[0].rstrip(".") for p in (tmp_path / "cache/director/compiled").rglob("*.pyc")} == used


def test_commands_copied_alone_still_find_the_others(tmp_path):
    """install.sh also copies the commands to ~/.local/bin, where nothing else of the mod is beside them."""
    copies, mod = tmp_path / "bin", tmp_path / "app/mods/director"
    shutil.copytree(BIN, copies, ignore=shutil.ignore_patterns("__pycache__"))
    mod.mkdir(parents=True)
    shutil.copy(BIN.parent / "net.py", mod)
    env, data = in_a_lead_terminal(tmp_path)
    env["DIRECTOR_ACP_REGISTRY"] = "http://127.0.0.1:9/registry.json"

    def run(*args):
        return subprocess.run([sys.executable, str(copies / args[0]), *args[1:]], env=env, capture_output=True, text=True,
                              cwd=tmp_path, check=False)
    ran = run("director-dev", "note", "orders", "hello")
    assert (ran.returncode, ran.stderr) == (0, "")
    for command in (["director-ticket", "list"], ["director-watch", "scan", "--root", tmp_path, "--data", data, "--devs", "[]"],
                    ["director-team", "list"], ["director-connect", "list"], ["director-github", "--help"]):
        ran = run(*command)
        assert (ran.returncode, ran.stderr) == (0, "")
    assert not (tmp_path / "cache/director/compiled").exists()
    ran = run("director-agents", "list", "--refresh")
    assert "could not be read" in ran.stderr and "No such file" not in ran.stderr
