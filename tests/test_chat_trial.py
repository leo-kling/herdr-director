"""scripts/chat-trial: stand-ins ask, answer and close on a private core."""
import json
import os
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


def test_only_agents_it_knows_can_be_started():
    done = subprocess.run([sys.executable, str(SCRIPT), "--dev", "other --model small"], capture_output=True, text=True, check=False)
    assert done.returncode == 2 and "--dev needs claude or codex" in done.stderr


def test_each_dev_starts_its_own_command(tmp_path):
    """One program for each engine: the folder of the dev says which account and model it has."""
    trial = runpy.run_path(str(SCRIPT))
    (tmp_path / "claude").write_text('#!/bin/sh\nprintf "%s|" "$CLAUDE_CONFIG_DIR" "${PATH%%:*}" "$@"\n')
    (tmp_path / "claude").chmod(0o755)
    path, os.environ["PATH"] = os.environ["PATH"], f"{tmp_path}:{os.environ['PATH']}"
    try:
        text = trial["launch"]({"one": "CLAUDE_CONFIG_DIR=/a claude --model small", "two": "claude"}, "claude", tmp_path / "first")
    finally:
        os.environ["PATH"] = path
    said = {}
    for slug in ("one", "two"):
        (tmp_path / slug).mkdir()
        said[slug] = subprocess.run(["sh", "-c", text, "claude", "--yolo"], cwd=tmp_path / slug, env={"PATH": "/usr/bin:/bin"}, capture_output=True, text=True, check=True).stdout
    apart = "--setting-sources|project|--strict-mcp-config|--yolo|"
    assert said == {"one": f"/a|{tmp_path}/first|--model|small|{apart}", "two": f"|{tmp_path}/first|{apart}"}


def test_no_email_is_kept():
    hide = runpy.run_path(str(SCRIPT))["EMAIL"]
    assert hide.sub("-", "Account: mia.k@mail.acme-shop.test | you@example.com") == "Account: - | you@example.com"


@pytest.mark.skipif(not shutil.which("hc"), reason="needs Herdr")
def test_stand_ins_have_a_whole_exchange(tmp_path):
    done = subprocess.run([sys.executable, str(SCRIPT), "--minutes", "2", "--out", str(tmp_path)], capture_output=True, text=True, timeout=170, check=False)
    assert done.returncode == 0, done.stdout + done.stderr
    found = json.loads((tmp_path / "first.json").read_text())
    assert found["woken"] == ["second", "first"] and [c["exit"] for c in found["refused"]] == [2]
    assert found["chats"][0]["chat"]["status"]["outcome"] == "It is the first one."
    assert "answers #2" in (tmp_path / "first.txt").read_text()
