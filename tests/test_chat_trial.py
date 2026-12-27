"""scripts/chat-trial: stand-ins ask, answer and close on a private core."""
import json
import re
import runpy
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/chat-trial"


def test_the_goals_name_no_command():
    """They say what is needed, not how to ask for it: the brief's own chat line does."""
    for job in runpy.run_path(str(SCRIPT))["JOBS"].values():
        assert len(job) in (2, 3) and not [goal for _, _, goal in job.values() if re.search(r"director|chat|\bask\b|poll|vote", goal, re.I)]


def test_a_real_agent_needs_its_own_home():
    done = subprocess.run([sys.executable, str(SCRIPT), "--real"], capture_output=True, text=True, check=False)
    assert done.returncode == 2 and "--real goes with --home" in done.stderr


@pytest.mark.parametrize("status, good", [
    ('{"loggedIn": true, "configDirectory": "%s/.claude"}', True), ('{"loggedIn": false, "configDirectory": "%s/.claude"}', False),
    ('{"loggedIn": true, "configDirectory": "/elsewhere/.claude"}', False), ("not JSON", False)])
def test_the_sign_in_is_that_of_the_home_given(tmp_path, status, good):
    program = tmp_path / "claude"
    program.write_text(f"#!/bin/sh\n[ \"$HOME\" = '{tmp_path}' ] && [ \"$CLAUDE_CONFIG_DIR\" = '{tmp_path}/.claude' ] && echo '{status.replace('%s', str(tmp_path))}'\n")
    program.chmod(0o755)
    assert runpy.run_path(str(SCRIPT))["signed_in"](str(program), tmp_path) is good


@pytest.mark.skipif(not shutil.which("hc"), reason="needs Herdr")
def test_stand_ins_have_a_whole_exchange(tmp_path):
    done = subprocess.run([sys.executable, str(SCRIPT), "--minutes", "2", "--out", str(tmp_path)], capture_output=True, text=True, timeout=170, check=False)
    assert done.returncode == 0, done.stdout + done.stderr
    found = json.loads((tmp_path / "first.json").read_text())
    assert found["woken"] == ["second", "first"] and [c["exit"] for c in found["refused"]] == [2]
    assert found["chats"][0]["chat"]["status"]["outcome"] == "It is the first one."
    assert "answers #2" in (tmp_path / "first.txt").read_text()
