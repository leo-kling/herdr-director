"""Tests of bin/director-status and bin/director-statusline (synthetic transcripts, rollouts and snapshots)."""
from __future__ import annotations

import contextlib
import importlib.machinery
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

BIN = Path(__file__).resolve().parent.parent / "mods" / "director" / "bin"


def _load(name, file):
    loader = importlib.machinery.SourceFileLoader(name, str(BIN / file))
    spec = importlib.util.spec_from_loader(name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


cs = _load("director_status", "director-status")
sl = _load("director_statusline", "director-statusline")

NOW_MS = int(time.time() * 1000)
RESET_5H, RESET_WEEK = NOW_MS // 1000 + 3600, NOW_MS // 1000 + 4 * 86400  # still to come


def _jsonl(path: Path, entries) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(e, separators=(",", ":")) + "\n" for e in entries), encoding="utf-8")
    return path


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Isolated HOME / XDG cache, no real hc nor /proc."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("HERDR_APP_HOME", str(tmp_path / "herdr"))
    cs.basic_names.cache_clear()
    monkeypatch.setattr(cs, "mise_bin", lambda: None)  # never ask the real mise; agy lookup tests put it back
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    for var in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTHROPIC_MODEL", "HC_TERMINAL_ID", "DIRECTOR_USER_STATUSLINE",
                "DIRECTOR_AGY"):
        monkeypatch.delenv(var, raising=False)
    terms: dict = {}
    procs: dict = {}
    monkeypatch.setattr(cs, "hc_get", lambda addr: terms.get(addr))
    monkeypatch.setattr(cs, "process_tree", lambda pid: procs.get(pid, []))
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: str(home) if key == "HOME" else "")
    starts: dict = {}
    monkeypatch.setattr(cs, "_proc_start", lambda pid: starts.get(pid))
    monkeypatch.setattr(cs, "_ask_agent", lambda *args: None)  # never the real agents; the sign-in tests answer
    monkeypatch.setattr(cs, "_agent_program", lambda engine: None)  # no background Codex in a test
    parents: dict = {}
    monkeypatch.setattr(cs, "_proc_ppid", lambda pid: parents.get(pid))
    return {"starts": starts, "parents": parents, "home": home, "cache": tmp_path / "cache", "terms": terms, "procs": procs, "tmp": tmp_path}


def _run_status(*addrs):
    """main() output as a dict."""
    import io
    import contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        assert cs.main(list(addrs)) == 0
    return json.loads(buf.getvalue())


def _assistant(mid, model="claude-opus-5-5", inp=2, read=0, creation=0, out=10, skill=None, effort=None,
               sidechain=False):
    content = [{"type": "text", "text": "ok"}]
    if skill:
        content.append({"type": "tool_use", "id": "toolu_1", "name": "Skill", "input": {"skill": skill}})
    entry = {"type": "assistant", "isSidechain": sidechain, "timestamp": "2026-12-17T08:00:00Z",
             "message": {"id": mid, "model": model, "role": "assistant", "content": content,
                         "usage": {"input_tokens": inp, "cache_read_input_tokens": read,
                                   "cache_creation_input_tokens": creation, "output_tokens": out}}}
    if effort:
        entry["effort"] = effort
    return entry


def _claude_term(env, addr="t1", cwd="/work/app", pid=100, labels=None, argv=None):
    env["terms"][addr] = {"address": addr, "cwd": cwd, "created_ms": NOW_MS - 60_000, "pid": pid,
                          "labels": labels or {}, "status": {"app": "claude-code", "state": "working"},
                          "foreground": {"argv": ["bash"], "pid": pid}, "argv": ["bash"]}
    env["procs"][pid] = [(pid, ["bash"]), (pid + 1, argv or ["claude", "--dangerously-skip-permissions"])]


@pytest.mark.parametrize("engine,check,forwarded", [
    ("claude", "system", ["--append-system-prompt", "instructions"]),
    ("claude", "system", ["--append-system-prompt-file", "/data/lead-prompts/s.md"]),
    ("claude", "resume", ["--resume=previous"]),
    ("codex", "resume", ["resume", "previous"]),
    ("codex", "playbook", ["Read the playbook and run director-dev lead-sync"]),
    ("codex", "playbook", ["Read", "the", "playbook", "and", "run", "director-dev", "lead-sync"]),
])
def test_lead_wrapper_uses_running_engine_and_current_launch(env, engine, check, forwarded):
    root = cs._herdr_data()
    root.mkdir(parents=True)
    entry = {"started_at": NOW_MS, "engine": engine, "launcher_pid": 101, "wrapper": check + ":mise run lead"}
    registry = root / "leads.json"
    registry.write_text(json.dumps({"t1": entry}))
    _claude_term(env)
    info = env["terms"]["t1"]
    info["status"]["app"] = engine
    actual = ["node", "/bin/" + engine, "--profile", "local"]
    env["procs"][100] = [(100, ["bash"]), (101, ["bash"]), (102, ["mise", "run", "lead", *forwarded]),
                         (103, actual)]
    assert _run_status("t1")["t1"]["dropped_args"] == "mise run lead"
    actual.extend(forwarded)
    assert "dropped_args" not in _run_status("t1")["t1"]
    del actual[:]
    assert "dropped_args" not in _run_status("t1")["t1"]  # no readable CLI
    actual.append(engine)
    for changed in ({"ended_at": NOW_MS}, {"launcher_pid": 99}, {"started_at": 1}, {"wrapper": None}):
        registry.write_text(json.dumps({"t1": {**entry, **changed}}))
        assert "dropped_args" not in _run_status("t1")["t1"]


@pytest.mark.parametrize("engine,check,forwarded", [
    ("claude", "model", ["--model=other"]),
    ("claude", "effort", ["--effort", "high"]),
    ("codex", "trust", ["-c", 'projects={"work"={trust_level="trusted"}}']),
    ("agy", "settings", ["--settings", "{}"]),
])
def test_dev_wrapper_only_checks_stamped_options(engine, check, forwarded):
    labels = {"director.role": "dev"}
    info = {"labels": labels}
    procs = [(1, ["launch"]), (2, [engine])]
    assert cs.dropped_args("t1", info, procs, engine) is None
    labels["director.wrapper"] = check + ":launch"
    assert cs.dropped_args("t1", info, [(3, [engine, "--version"])], engine) is None
    assert cs.dropped_args("t1", info, procs, engine) == "launch"
    procs[1][1].extend(forwarded)
    assert cs.dropped_args("t1", info, procs, engine) is None


# ---------------------------------------------------------------- Claude


def test_claude_with_snapshot(env):
    """The statusline snapshot gives model, cost, context, limits, effort; the transcript gives the skill."""
    tr = _jsonl(env["tmp"] / "tr.jsonl", [
        {"type": "user", "message": {"role": "user", "content": "<command-name>/model</command-name>"}},
        _assistant("m1", skill="director", read=1000),
        {"type": "permission-mode", "permissionMode": "bypassPermissions"},
    ])
    _claude_term(env, labels={"director.role": "dev", "director.wrapper": "model:launch"},
                 argv=["claude", "--model", "sonnet", "--effort", "low"])
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    (snap_dir / "t1.json").write_text(json.dumps({
        "session_id": "s-1", "transcript_path": str(tr), "saved_at": time.time(),
        "model": {"id": "claude-opus-5-5[1m]", "display_name": "Opus 5.5 (1M context)"},
        "cost": {"total_cost_usd": 1.6},
        "effort": {"level": "high"},
        "context_window": {"context_window_size": 1_000_000, "used_percentage": 9.2,
                           "current_usage": {"input_tokens": 2000, "cache_read_input_tokens": 90000,
                                             "cache_creation_input_tokens": 0, "output_tokens": 50}},
        "rate_limits": {"five_hour": {"used_percentage": 17, "resets_at": RESET_5H},
                        "seven_day": {"used_percentage": 26.04, "resets_at": RESET_WEEK}},
    }))
    st = _run_status("t1")["t1"]
    assert st["engine"] == "claude" and st["session_id"] == "s-1"
    assert "dropped_args" not in st  # /model and /effort changed after launch
    assert st["model"] == "claude-opus-5-5[1m]" and st["model_label"] == "Opus 5.5 (1M context)"
    assert st["context"] == {"used": 92000, "window": 1_000_000, "percent": 9.2}
    assert st["cost_usd"] == 1.6 and st["effort"] == "high"
    assert st["mode"] == "yolo"  # from the transcript's permission-mode, argv has no flag
    assert _windows(st["limits"]) == [("5h", 17.0, RESET_5H), ("week", 26.0, RESET_WEEK)]
    assert st["skill"] == "director"  # /model is a built-in, not a skill
    assert st["state"] == "working" and isinstance(st["updated_at"], int)


def test_claude_without_snapshot_uses_session_file_and_transcript(env):
    """No snapshot: <config>/sessions/<pid>.json → transcript → context, tokens, model, effort, skill."""
    config = env["home"] / ".claude"
    _claude_term(env, cwd="/work/my.app", pid=200)
    (config / "sessions").mkdir(parents=True)
    (config / "sessions" / "201.json").write_text(json.dumps({"pid": 201, "sessionId": "abc-123",
                                                               "cwd": "/work/my.app"}))
    (config / "settings.json").write_text(json.dumps({"effortLevel": "xhigh", "model": "opus"}))
    _jsonl(config / "projects" / "-work-my-app" / "abc-123.jsonl", [
        {"type": "user", "message": {"role": "user", "content": "<command-name>/linear</command-name>"}},
        _assistant("m1", inp=5, read=100, creation=50, out=7),
        _assistant("m1", inp=5, read=100, creation=50, out=7),  # same API message, second content block
        _assistant("m2", model="claude-sonnet-4-5", inp=3, read=150_000, creation=1000, out=20, effort="high"),
        _assistant("side", inp=1, read=999_999, sidechain=True),  # subagent: ignored
    ])
    st = _run_status("t1")["t1"]
    assert st["session_id"] == "abc-123"
    assert st["model"] == "claude-sonnet-4-5" and st["model_label"] == "Sonnet 4.5"  # the last model used
    assert st["context"] == {"used": 151_003, "window": 200_000, "percent": 75.5}
    assert st["tokens"] == {"input": 151_158, "output": 27, "cached": 151_150, "total": 151_185}
    assert st["effort"] == "high"  # per-turn effort of the transcript beats the settings
    assert st["skill"] == "linear"
    assert st["mode"] == "yolo"  # --dangerously-skip-permissions
    assert st["cost_usd"] is None and st["limits"] is None


@pytest.mark.parametrize("model, overrides, expected", [
    ("claude-opus-5-5", {"claude-opus-5-5": {"effortLevel": "high"}}, "high"),
    ("claude-opus-5-5[1m]", {"claude-opus-5-5": {"effortLevel": "high"}}, "high"),
    ("claude-opus-5-5[1m]", {"claude-opus-5-5": {"effortLevel": "high"},
                             "claude-opus-5-5[1m]": {"effortLevel": "low"}}, "low"),
    ("claude-sonnet-4-5", {"claude-opus-5-5": {"effortLevel": "high"}}, "xhigh"),
    ("claude-opus-5-5", {"claude-opus-5-5": None}, "xhigh"),
    ("claude-opus-5-5", [], "xhigh"),
])
def test_claude_effort_from_snapshot_model(env, model, overrides, expected):
    """Without reported effort, use the running model even if the configured model differs."""
    _claude_term(env)
    config = env["home"] / ".claude"
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "model": "opus", "effortLevel": "xhigh", "modelSettings": overrides,
    }))
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    (snap_dir / "t1.json").write_text(json.dumps({"model": {"id": model}, "saved_at": time.time()}))
    assert _run_status("t1")["t1"]["effort"] == expected


def test_claude_effort_before_first_turn(env):
    _claude_term(env)
    assert _run_status("t1")["t1"]["effort"] == "default"
    config = env["home"] / ".claude"
    (config / "sessions").mkdir(parents=True)
    (config / "settings.json").write_text(json.dumps({
        "effortLevel": "xhigh", "modelSettings": {"claude-opus-5-5": {"effortLevel": "high"}},
    }))
    session = config / "sessions" / "101.json"
    data = {"sessionId": "current", "model": "claude-opus-5-5"}
    session.write_text(json.dumps(data))
    assert _run_status("t1")["t1"]["effort"] == "high"
    session.write_text(json.dumps({**data, "effortLevel": "medium"}))
    assert _run_status("t1")["t1"]["effort"] == "medium"
    _claude_term(env, argv=["claude", "--effort", "max"])
    assert _run_status("t1")["t1"]["effort"] == "max"


def test_claude_effort_only_from_matching_session(env):
    _claude_term(env)
    config = env["home"] / ".claude"
    (config / "sessions").mkdir(parents=True)
    (config / "sessions" / "101.json").write_text(json.dumps({"sessionId": "current", "effort": "medium"}))
    (config / "settings.json").write_text(json.dumps({"effortLevel": "xhigh"}))
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    snap = snap_dir / "t1.json"
    snap.write_text(json.dumps({"session_id": "other", "saved_at": time.time()}))
    assert _run_status("t1")["t1"]["effort"] == "xhigh"
    snap.write_text(json.dumps({"session_id": "current", "saved_at": time.time()}))
    assert _run_status("t1")["t1"]["effort"] == "medium"
    snap.write_text(json.dumps({"session_id": "current", "saved_at": time.time(), "effort": {"level": "low"}}))
    assert _run_status("t1")["t1"]["effort"] == "low"


def test_claude_transcript_is_parsed_incrementally(env):
    """A second call only reads what was appended (the cached offset moves) and keeps the totals right."""
    cache = cs.Cache()
    path = _jsonl(env["tmp"] / "t.jsonl", [_assistant("a", inp=10, out=1)])
    first = cs.parse_transcript(str(path), cache)
    assert first["offset"] == path.stat().st_size
    with path.open("a") as fh:
        fh.write(json.dumps(_assistant("b", inp=20, out=2, skill="deploy")) + "\n")
        fh.write('{"type":"assistant","partial')  # line being written: not consumed yet
    second = cs.parse_transcript(str(path), cache)
    assert second["committed"]["input"] == 10 and second["last_usage"]["input"] == 20
    assert second["skill"] == "deploy"
    assert second["offset"] < path.stat().st_size


def test_a_very_long_transcript_is_read_in_several_calls(env, monkeypatch):
    """Each call is cut after five seconds: what it read must be kept, and a line longer than a step must not stop it."""
    monkeypatch.setattr(cs, "READ_STEP", 1000)
    long_line = {"type": "user", "message": {"content": "x" * 5000}}
    path = _jsonl(env["tmp"] / "t.jsonl", [_assistant(f"m{n}", inp=1, out=1) for n in range(8)] + [long_line, _assistant("last", inp=7, out=1)])
    seen = []
    for _ in range(20):
        cache = cs.Cache()  # as in a new call
        state = cs.parse_transcript(str(path), cache)
        cache.save()
        seen.append(state["offset"])
    assert 0 < seen[0] <= 1000 and seen == sorted(seen) and seen[-1] == path.stat().st_size
    assert state["committed"]["input"] == 8 and state["last_usage"]["input"] == 7


def test_a_history_without_effort_is_not_read_to_its_start(env, monkeypatch):
    monkeypatch.setattr(cs, "EFFORT_BYTES", 3000)
    monkeypatch.setattr(cs, "TAIL_CHUNK", 500)
    old, filler = _assistant("old", effort="high"), [{"type": "user", "message": {"content": "x" * 400}}] * 20
    path = _jsonl(env["tmp"] / "t.jsonl", [old, *filler, _assistant("new", model="claude-haiku-5-5")])
    read = []
    lines = cs._tail_lines
    monkeypatch.setattr(cs, "_tail_lines", lambda *a: (read.append(len(line)) or line for line in lines(*a)))
    assert cs._last_claude_turn(path) == ("claude-haiku-5-5", None) and sum(read) < 4000
    path = _jsonl(path, [old, *filler])  # the model itself is looked for as far as needed
    assert cs._last_claude_turn(path) == ("claude-opus-5-5", "high")


def test_a_line_or_count_that_cannot_be_read_never_stops_the_transcript(env):
    cache = cs.Cache()
    path = env["tmp"] / "t.jsonl"
    path.write_text('{"type":"user","x":' + "[" * 200_000 + "]" * 200_000 + "}\n" + json.dumps(_assistant("a", inp=10)) + "\n")
    assert cs.parse_transcript(str(path), cache)["last_usage"]["input"] == 10
    cache.files[f"claude:{path}"].update(committed={"input": "x", "read": 7}, last_usage=[3])
    state = cs.parse_transcript(str(path), cache)
    assert state["committed"] == {"input": 0, "output": 0, "read": 7, "creation": 0} and state["last_usage"]["input"] == 0


@pytest.mark.parametrize("used, percent, limit", [
    (227430, 57, 400_000), (67027, 17, 400_000), (365918, 91, 400_000), (483_500, 50, 970_000),
    (92000, 9.2, None), (313395, 31, None),  # the window itself, up to rounding
    (4000, 1, None),  # too coarse to tell
    (227430, None, None), (0, 0, None), (0, 57, None),
])
def test_claude_context_names_the_limit_its_percentage_is_measured_against(env, used, percent, limit):
    """Claude Code can report a share of a smaller limit than the window: say which one, without touching the rest."""
    _claude_term(env, argv=["claude"])
    folder = env["cache"] / "director" / "claude"
    folder.mkdir(parents=True)
    (folder / "t1.json").write_text(json.dumps({"saved_at": time.time(), "session_id": "s", "context_window": {
        "context_window_size": 1_000_000, "used_percentage": percent,
        "current_usage": {"input_tokens": used, "cache_read_input_tokens": 0}}}))
    ctx = _run_status("t1")["t1"]["context"]
    assert ctx.get("limit") == limit and ("limit" in ctx) == (limit is not None)
    assert ctx["used"] == used and ctx["window"] == 1_000_000
    assert ctx["percent"] == (round(used / 10_000, 1) if percent is None else percent)


def test_claude_context_shrinks_as_soon_as_the_session_is_compacted(env):
    """Until the next answer, the statusline has no usage and the last one in the transcript predates the compaction."""
    marker = {"type": "system", "subtype": "compact_boundary", "compactMetadata": {"trigger": "auto", "postTokens": 54_000}}
    entries = [_assistant("m1", read=360_000)]
    tr = _jsonl(env["tmp"] / "t.jsonl", entries)
    folder = env["cache"] / "director/claude"
    folder.mkdir(parents=True)
    _claude_term(env, argv=["claude"])
    (folder / "t1.json").write_text(json.dumps({"saved_at": time.time(), "session_id": "s", "transcript_path": str(tr),
        "context_window": {"context_window_size": 1_000_000, "used_percentage": None, "current_usage": None}}))
    before = _run_status("t1")["t1"]
    assert before["context"]["used"] == 360_002
    for metadata in ({}, None, {"postTokens": "many"}):  # nothing usable: the last known size stays
        entries.append({**marker, "compactMetadata": metadata})
    _jsonl(tr, entries)
    assert _run_status("t1")["t1"]["context"]["used"] == 360_002
    _jsonl(tr, entries + [marker])
    after = _run_status("t1")["t1"]
    assert after["context"] == {"used": 54_000, "window": 1_000_000, "percent": 5.4}
    assert after["tokens"] == before["tokens"]
    _jsonl(tr, entries + [marker, _assistant("m2", read=60_000)])
    assert _run_status("t1")["t1"]["context"]["used"] == 60_002


def test_claude_window_priority():
    """Snapshot, explicit context suffix, account catalog, then a legacy estimate."""
    assert cs.claude_window("claude-sonnet-4-5", "Sonnet 4.5", 1000) == 200_000
    assert cs.claude_window("next", "Next", 1000, catalog_size=800_000) == 800_000
    assert cs.claude_window("next[1m]", None, 1000, catalog_size=800_000) == 1_000_000
    assert cs.claude_window("next", None, 1000, size=64000, catalog_size=800_000) == 64000
    assert cs.claude_window("claude-opus-4-6", None, 1000) == 200_000
    assert cs.claude_window("claude-sonnet-4-5[1m]", None, 1000) == 1_000_000
    assert cs.claude_window("x", "Sonnet 5 (1M context)", 1000) == 1_000_000
    assert cs.claude_window("claude-haiku-4-5", None, 250_000) == 1_000_000
    assert cs.claude_window("claude-opus-5-5", None, 10, size=500_000) == 500_000


@pytest.mark.parametrize("model, label", [
    ("claude-opus-5-5", "Opus 5.5"), ("claude-sonnet-4-5-20250929", "Sonnet 4.5"),
    ("claude-3-5-sonnet-20241022", "Sonnet 3.5"), ("claude-haiku-5-5[1m]", "Haiku 5.5 (1M)"),
    ("opus", "Opus"), ("weird/model", "weird/model"), (None, None),
])
def test_claude_label(model, label):
    assert cs.claude_label(model) == label


def test_claude_fresh_session_real_schema(env):
    """Turn 0 snapshot as Claude Code 2.1.349 sends it: current_usage null → an empty 1M window, not unknown."""
    _claude_term(env, argv=["claude"])
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    (snap_dir / "t1.json").write_text(json.dumps({
        "session_id": "e9df", "transcript_path": str(env["tmp"] / "none.jsonl"), "cwd": "/work/app",
        "effort": {"level": "high"}, "model": {"id": "claude-opus-5-5", "display_name": "Opus 5.5"},
        "workspace": {"current_dir": "/work/app", "project_dir": "/work/app", "added_dirs": []},
        "version": "2.1.349", "output_style": {"name": "default"},
        "cost": {"total_cost_usd": 0, "total_duration_ms": 10418},
        "context_window": {"total_input_tokens": 0, "total_output_tokens": 0, "context_window_size": 1000000,
                           "current_usage": None, "used_percentage": None, "remaining_percentage": None},
        "exceeds_200k_tokens": False, "fast_mode": False, "thinking": {"enabled": True},
        "rate_limits": {"five_hour": {"used_percentage": 27, "resets_at": 1797512400},
                        "seven_day": {"used_percentage": 28, "resets_at": 1798020000}},
        "saved_at": time.time(),
    }))
    st = _run_status("t1")["t1"]
    assert st["context"] == {"used": 0, "window": 1_000_000, "percent": 0.0}
    assert st["cost_usd"] == 0.0 and st["effort"] == "high" and st["mode"] == "safe"
    assert [lim["label"] for lim in st["limits"]] == ["5h", "week"]


def test_claude_safe_mode_and_stale_snapshot(env):
    """A snapshot older than the terminal is ignored; no bypass anywhere means safe."""
    _claude_term(env, argv=["claude", "--model", "sonnet"])
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    (snap_dir / "t1.json").write_text(json.dumps({"saved_at": time.time() - 3600, "session_id": "old",
                                                  "cost": {"total_cost_usd": 9}}))
    st = _run_status("t1")["t1"]
    assert st["session_id"] is None and st["cost_usd"] is None
    assert st["mode"] == "safe" and st["model"] == "sonnet" and st["model_label"] == "Sonnet"


def test_claude_snapshot_of_an_earlier_session_in_the_same_terminal(env):
    """The lead's shell outlives its Claude sessions: a snapshot saved before the running Claude started is ignored."""
    _claude_term(env, argv=["claude"])
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    (snap_dir / "t1.json").write_text(json.dumps({"saved_at": time.time() - 30, "session_id": "old",
                                                  "rate_limits": {"five_hour": {"used_percentage": 3}}}))
    env["starts"][101] = time.time() - 5
    st = _run_status("t1")["t1"]
    assert st["session_id"] is None and st["limits"] is None
    env["starts"][101] = time.time() - 60  # the same snapshot, written by the running process: kept
    st = _run_status("t1")["t1"]
    assert st["session_id"] == "old" and st["limits"][0]["label"] == "5h"


def _limits_snapshot(env, addr, config: Path, age_s=0.0, response_s=None, **windows):
    """A statusline snapshot of the account in `config`, written `age_s` ago; windows: name=(percent, resets_at).
    `response_s`: its session's last API response was that long ago (None: unknown)."""
    folder = env["cache"] / "director" / "claude"
    folder.mkdir(parents=True, exist_ok=True)
    path, at = folder / f"{addr}.json", time.time() - age_s
    cached = {} if response_s is None else {"prompt_cache": {"ttl": "1h", "expires_at": time.time() - response_s + 3600}}
    path.write_text(json.dumps({"transcript_path": str(config / "projects" / "-work" / f"{addr}.jsonl"),
                                "saved_at": at, **cached,
                                "rate_limits": {k: {"used_percentage": p, "resets_at": r}
                                                for k, (p, r) in windows.items()}}))
    os.utime(path, (at, at))
    cs._recent_limits.cache_clear()


def _windows(limits):
    return [(l["label"], l["percent"], l["resets_at"]) for l in limits or []]


def test_claude_limits_keep_the_best_value_of_each_window(env):
    """An idle session's later week-only, lower snapshot neither hides the 5h window nor lowers the week."""
    config = env["home"] / ".claude"
    now = int(time.time())
    soon, later = now + 3600, now + 86400
    _limits_snapshot(env, "t1", config, age_s=60, five_hour=(12, soon), seven_day=(40, later))
    _limits_snapshot(env, "t9", config, seven_day=(33, later))
    want = [("5h", 12.0, soon), ("week", 40.0, later)]
    assert _windows(_run_status("--profile", "claude")["limits"]) == want
    _claude_term(env, addr="t9", argv=["claude"])
    assert _windows(_run_status("t9")["t9"]["limits"]) == want
    # a new window (later reset) replaces a higher percent of the previous one
    _limits_snapshot(env, "t3", config, five_hour=(1, soon + 18000), seven_day=(2, later + 604800))
    assert _windows(_run_status("--profile", "claude")["limits"]) == [("5h", 1.0, soon + 18000),
                                                                      ("week", 2.0, later + 604800)]


def _week(env):
    return [l["percent"] for l in _run_status("--profile", "claude")["limits"] if l["label"] == "week"]


def test_claude_limits_follow_an_early_reset(env):
    """Same resets_at, much lower percent: the live session's next response wins, whatever the idle one rewrites."""
    config, later = env["home"] / ".claude", int(time.time()) + 86400
    _limits_snapshot(env, "idle", config, age_s=900, response_s=900, seven_day=(79, later))
    _limits_snapshot(env, "live", config, age_s=600, response_s=600, seven_day=(79, later))
    assert _week(env) == [79.0]
    _limits_snapshot(env, "live", config, age_s=300, response_s=300, seven_day=(3, later))
    assert _week(env) == [3.0]
    _limits_snapshot(env, "idle", config, response_s=900, seven_day=(79, later))  # written last, received first
    assert _week(env) == [3.0]
    _claude_term(env, addr="idle", argv=["claude"])
    assert [l["percent"] for l in _run_status("idle")["idle"]["limits"]] == [3.0]
    _limits_snapshot(env, "idle", config, response_s=0, seven_day=(4, later))  # its next response
    assert _week(env) == [4.0]


def test_claude_limits_keep_an_early_reset_from_the_cache_alone(env):
    config, later = env["home"] / ".claude", int(time.time()) + 86400
    _limits_snapshot(env, "live", config, response_s=60, seven_day=(3, later))
    assert _week(env) == [3.0]
    (env["cache"] / "director" / "claude" / "live.json").unlink()
    cs._recent_limits.cache_clear()
    assert _week(env) == [3.0]
    _limits_snapshot(env, "idle", config, response_s=900, seven_day=(79, later))
    assert _week(env) == [3.0]


@pytest.mark.parametrize("response_s,want", [(60, 3.0), (7200, 79.0)])
def test_claude_limits_saved_by_an_earlier_release(env, response_s, want):
    """A remembered window without `at` gives way to what was received after it was last seen, nothing older."""
    config, now = env["home"] / ".claude", int(time.time())
    memory = env["cache"] / "director" / "claude-limits.json"
    _limits_snapshot(env, "live", config, response_s=response_s, seven_day=(3, now + 86400))
    memory.write_text(json.dumps({str(config.resolve()): {"windows": {
        "week": {"percent": 79.0, "resets_at": now + 86400, "seen": now - 3600}}}}))
    assert _week(env) == [want]


def test_claude_limits_ignore_a_small_step_back(env):
    """A late session or rounding: the percent stays, also when several small steps add up."""
    config, later = env["home"] / ".claude", int(time.time()) + 86400
    _limits_snapshot(env, "t1", config, response_s=90, seven_day=(40, later))
    for response_s, percent in ((60, 37), (40, 35), (20, 38)):
        _limits_snapshot(env, "t2", config, response_s=response_s, seven_day=(percent, later))
        assert _week(env) == [40.0]
    _limits_snapshot(env, "t2", config, response_s=10, seven_day=(34, later))
    assert _week(env) == [34.0]


def test_claude_limits_response_time_from_transcripts(env):
    """Without prompt cache data the transcript tells it; a subagent's response counts, a re-emission never does."""
    config, now = env["home"] / ".claude", int(time.time())
    later = now + 86400
    project = config / "projects" / "-work"

    def answered(addr, age_s):
        _jsonl(project / f"{addr}.jsonl", [{**_assistant("m1"), "timestamp": _iso(now - age_s)},
                                           {**_assistant("m2", model="<synthetic>"), "timestamp": _iso(now)}])

    answered("idle", 900)
    answered("live", 300)
    _limits_snapshot(env, "live", config, seven_day=(3, later))
    _limits_snapshot(env, "idle", config, seven_day=(79, later))
    assert _week(env) == [3.0]
    _limits_snapshot(env, "idle", config, response_s=900, seven_day=(20, later))  # waits for its subagent
    tool_result = {"type": "user", "timestamp": _iso(now), "message": {"role": "user", "content": [{"type": "tool_result"}]}}
    _jsonl(project / "idle" / "subagents" / "agent-1.jsonl", [tool_result])
    cs._recent_limits.cache_clear()
    assert _week(env) == [3.0]  # a tool ended: that is no response, and its limits are still the old ones
    _jsonl(project / "idle" / "subagents" / "agent-2.jsonl", [{**_assistant("m3"), "timestamp": _iso(now - 100)}, tool_result])
    os.utime(project / "idle" / "subagents" / "agent-2.jsonl", (now - 50, now - 50))  # agent-1 wrote last
    cs._recent_limits.cache_clear()
    assert _week(env) == [20.0]
    _limits_snapshot(env, "live", config, response_s=200, seven_day=(12, later))  # before the subagent's
    assert _week(env) == [20.0]


def test_claude_limits_tell_two_responses_of_the_same_second_apart(env):
    config, second = env["home"] / ".claude", int(time.time()) - 20
    ago, later = (lambda at: time.time() - at), second + 86400
    _limits_snapshot(env, "live", config, response_s=ago(second + 0.8), seven_day=(3, later))
    assert _week(env) == [3.0]
    (env["cache"] / "director" / "claude" / "live.json").unlink()
    _limits_snapshot(env, "idle", config, response_s=ago(second + 0.1), seven_day=(79, later))
    assert _week(env) == [3.0]


def test_claude_limits_are_not_dated_by_a_later_response(env):
    """The transcript has it at once, the snapshot a little later: until then its limits are the ones of the response before."""
    config, now = env["home"] / ".claude", int(time.time())
    agent = config / "projects" / "-work" / "idle" / "subagents" / "agent-1.jsonl"
    entry = lambda at: {**_assistant(f"m{at}"), "timestamp": _iso(at)}
    _limits_snapshot(env, "live", config, response_s=60, seven_day=(3, now + 86400))
    _limits_snapshot(env, "idle", config, age_s=30, response_s=900, seven_day=(79, now + 86400))
    _jsonl(agent, [entry(now - 300), entry(now - 10)])
    cs._recent_limits.cache_clear()
    assert _week(env) == [3.0]
    _jsonl(config / "projects" / "-work" / "idle.jsonl", [entry(now - 300), entry(now - 10)])
    _limits_snapshot(env, "idle", config, age_s=30, seven_day=(79, now + 86400))  # no prompt cache: the transcript tells it
    assert _week(env) == [3.0]
    _limits_snapshot(env, "idle", config, seven_day=(20, now + 86400))  # its limits came with the last one
    assert _week(env) == [20.0]


def test_claude_limits_of_a_slower_call_do_not_replace_newer_ones(env, monkeypatch):
    """The batch and a profile run together: the one that read first may save last."""
    config, later, lock = env["home"] / ".claude", int(time.time()) + 86400, cs._cache_lock
    _limits_snapshot(env, "live", config, response_s=900, seven_day=(79, later))

    @contextlib.contextmanager
    def busy():
        monkeypatch.setattr(cs, "_cache_lock", lock)
        _limits_snapshot(env, "live", config, response_s=60, seven_day=(3, later))
        assert _week(env) == [3.0]
        with lock() as held:
            yield held

    monkeypatch.setattr(cs, "_cache_lock", busy)
    cs.account_limits(config)
    _limits_snapshot(env, "live", config, response_s=60, five_hour=(1, later))  # it reports the week no more
    assert _week(env) == [3.0]


def test_claude_limits_remember_a_window_its_only_snapshot_dropped(env):
    """One terminal, one file: the window it stops reporting stays, at 0 % once reset, until it is too old."""
    config = env["home"] / ".claude"
    now = int(time.time())
    _limits_snapshot(env, "t1", config, five_hour=(70, now - 5), seven_day=(40, now + 86400))
    assert _windows(cs.profile_of("claude", "", None)["limits"])[0] == ("5h", 0.0, None)
    _limits_snapshot(env, "t1", config, seven_day=(41, now + 86400))
    assert _windows(cs.profile_of("claude", "", None)["limits"]) == [("5h", 0.0, None), ("week", 41.0, now + 86400)]
    memory = env["cache"] / "director" / "claude-limits.json"
    saved = memory.stat().st_mtime_ns
    cs.profile_of("claude", "", None)
    assert memory.stat().st_mtime_ns == saved  # nothing new: not rewritten
    data = json.loads(memory.read_text())
    data[str(config.resolve())]["windows"]["5h"]["seen"] = now - cs.LIMITS_MAX_AGE_S - 60
    memory.write_text(json.dumps(data))
    assert _windows(cs.profile_of("claude", "", None)["limits"]) == [("week", 41.0, now + 86400)]
    assert "5h" not in json.loads(memory.read_text())[str(config.resolve())]["windows"]


def test_claude_limits_recover_after_a_clock_correction(env, monkeypatch):
    config, now = env["home"] / ".claude", time.time()
    _claude_term(env)
    with monkeypatch.context() as clock:
        clock.setattr(time, "time", lambda: now + 3600)
        _limits_snapshot(env, "t1", config, age_s=5, response_s=5, seven_day=(20, RESET_WEEK))
        assert _week(env) == [20]
    assert _run_status("t1")["t1"]["limits"] is None
    _limits_snapshot(env, "t2", config, response_s=-3600, seven_day=(30, RESET_WEEK))
    assert _profile("claude")[1] is None
    _limits_snapshot(env, "t3", config, response_s=60, seven_day=(97, RESET_WEEK))
    assert _week(env) == [97]


def test_claude_limits_ignore_old_snapshots(env):
    config = env["home"] / ".claude"
    _limits_snapshot(env, "t1", config, age_s=cs.LIMITS_MAX_AGE_S + 60, five_hour=(70, int(time.time()) + 3600))
    assert cs.profile_of("claude", "", None)["limits"] is None
    _claude_term(env, argv=["claude"])
    env["terms"]["t1"]["created_ms"] = 0
    assert _run_status("t1")["t1"]["limits"] is None


def test_claude_limits_read_an_idle_snapshot_once(env, monkeypatch):
    config, later = env["home"] / ".claude", int(time.time()) + 86400
    for i in range(3):
        _limits_snapshot(env, f"old{i}", config, age_s=600 + i, response_s=900, seven_day=(40 + i, later))
    _limits_snapshot(env, "live", config, response_s=60, seven_day=(43, later))
    read, read_json = [], cs._read_json
    monkeypatch.setattr(cs, "_read_json", lambda p: read.append(Path(p).name) or read_json(p))
    snapshots = lambda: sorted(n for n in read if n[:3] in ("old", "liv"))
    assert _week(env) == [43.0] and len(snapshots()) == 4
    read.clear()
    assert _week(env) == [43.0] and snapshots() == ["live.json"]
    _limits_snapshot(env, "old1", config, age_s=300, response_s=30, seven_day=(45, later))
    read.clear()
    assert _week(env) == [45.0] and snapshots() == ["live.json", "old1.json"]


def test_one_status_call_keeps_terminals_and_profiles_of_each_account_apart(env):
    default, work = env["home"] / ".claude", env["home"] / "work account"
    default.mkdir()
    work.mkdir()
    _claude_term(env)
    later = int(time.time()) + 3600
    _limits_snapshot(env, "t1", default, five_hour=(10, later))
    _limits_snapshot(env, "t2", work, seven_day=(90, later))
    profiles = json.dumps([["claude", str(work)], ["claude", "default"]])
    for addresses in (["t1"], []):
        batch = _run_status(*addresses, "--profiles", profiles)
        assert list(batch["status"]) == addresses
        if addresses:
            assert batch["status"]["t1"]["engine"] == "claude"
            assert batch["status"]["t1"]["account"]["dir"] == str(default)
        first, second = batch["profiles"]
        assert [row["account"]["dir"] for row in (first, second)] == [str(work), str(default)]
        assert _windows(first["limits"]) == [("week", 90.0, later)]
        assert _windows(second["limits"]) == [("5h", 10.0, later)]


def test_profile_lookups_and_the_terminal_start_together(env, monkeypatch):
    from threading import Barrier
    started = Barrier(3)

    def profile(engine, account, cache, refresh):
        started.wait(timeout=3)
        return {"engine": engine}

    def terminal(addr):
        started.wait(timeout=3)
        return {"labels": {"director.engine": "gemini"}, "status": {"state": "idle"}}

    monkeypatch.setattr(cs, "profile_of", profile)
    monkeypatch.setattr(cs, "hc_get", terminal)
    batch = _run_status("t1", "--profiles", '[["codex","default"],["claude","default"]]')
    assert batch["status"]["t1"]["engine"] == "gemini"
    assert [row["engine"] for row in batch["profiles"]] == ["codex", "claude"]


def test_a_failed_profile_does_not_hide_the_others_or_the_terminal(env, monkeypatch):
    _claude_term(env)

    def profile(engine, account, cache, refresh):
        if engine == "codex":
            raise OSError("unavailable")
        return {"engine": engine, "refresh": refresh}
    monkeypatch.setattr(cs, "profile_of", profile)
    batch = _run_status("t1", "--profiles", '[["codex","default"],["claude","default"]]', "--refresh")
    assert batch["status"]["t1"]["engine"] == "claude"
    assert batch["profiles"] == [{"engine": None, "account": None, "limits": None}, {"engine": "claude", "refresh": True}]


@pytest.mark.parametrize("profiles", ["{", "{}", "[[]]", '[["codex",null]]'])
def test_bad_profiles_are_usage_errors(env, profiles):
    assert cs.main(["t1", "--profiles", profiles]) == 2


def test_claude_limits_never_mix_accounts(env):
    """Per config folder, also when two accounts share one `projects` folder through a symlink."""
    default, work = env["home"] / ".claude", env["home"] / ".claude-work"
    (default / "projects").mkdir(parents=True)
    work.mkdir()
    (work / "projects").symlink_to(default / "projects")
    later = int(time.time()) + 3600
    _limits_snapshot(env, "t1", default, five_hour=(10, later))
    _limits_snapshot(env, "t2", work, seven_day=(90, later))
    for _ in range(2):  # from the snapshots, then from memory
        assert _windows(cs.profile_of("claude", "", None)["limits"]) == [("5h", 10.0, later)]
        assert _windows(cs.profile_of("claude", str(work), None)["limits"]) == [("week", 90.0, later)]


def _sign_in(env, uuid):
    email = f"{uuid}@example.org"
    (env["home"] / ".claude.json").write_text(json.dumps({"oauthAccount": {
        "emailAddress": email, "accountUuid": uuid, "organizationUuid": "org"}, "pad": uuid * 2}))


def test_claude_limits_forget_the_previous_account(env):
    """Another sign-in in the same folder: the old 100 % and 5h window never come back, not even rewritten."""
    config = env["home"] / ".claude"
    now = int(time.time())
    old = {"five_hour": (100, now + 3600), "seven_day": (100, now + 86400)}
    _sign_in(env, "first")
    _limits_snapshot(env, "t1", config, age_s=60, **old)
    assert [l["percent"] for l in cs.profile_of("claude", "", None)["limits"]] == [100.0, 100.0]
    memory = env["cache"] / "director" / "claude-limits.json"
    assert "example.org" not in memory.read_text() and "first" not in memory.read_text()

    (env["home"] / ".claude.json").write_text("{")  # unreadable: nothing changes
    assert len(cs.profile_of("claude", "", None)["limits"]) == 2

    _sign_in(env, "second")
    _claude_term(env, argv=["claude"])
    env["terms"]["t1"]["created_ms"] = 0
    assert _run_status("t1")["t1"]["limits"] is None  # its own snapshot is the previous account's
    _limits_snapshot(env, "t1", config, **old)  # re-emitted before the session's next response
    assert _run_status("t1")["t1"]["limits"] is None
    _limits_snapshot(env, "t2", config, seven_day=(7, now + 7200))  # an earlier reset than the old account's
    want = [("week", 7.0, now + 7200)]
    assert _windows(_run_status("t1")["t1"]["limits"]) == want
    assert _windows(_run_status("--profile", "claude")["limits"]) == want


# ---------------------------------------------------------------- Codex


def _rollout(home: Path, name: str, cwd: str, start_iso: str, entries, mtime: float | None = None) -> Path:
    path = home / ".codex" / "sessions" / "2026" / "12" / "17" / name
    meta = {"timestamp": start_iso, "type": "session_meta",
            "payload": {"id": name.removesuffix(".jsonl"), "timestamp": start_iso, "cwd": cwd, "base_instructions": {"text": "x" * 5000}}}
    _jsonl(path, [meta] + entries)
    if mtime:
        os.utime(path, (mtime, mtime))
    auth = home / ".codex" / "auth.json"  # signed in, long before
    if not auth.exists():
        auth.write_text("{}")
        os.utime(auth, (1, 1))
    return path


def _iso(ts: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(ts))


def _token_count(inp, cached, out, last_inp, window=258400, primary=None, secondary=None, info=True):
    payload = {"type": "token_count", "info": None, "rate_limits": None}
    if info:
        payload["info"] = {"total_token_usage": {"input_tokens": inp, "cached_input_tokens": cached,
                                                 "output_tokens": out, "total_tokens": inp + out},
                           "last_token_usage": {"input_tokens": last_inp, "cached_input_tokens": 0,
                                                "output_tokens": 5, "total_tokens": last_inp + 5},
                           "model_context_window": window}
    if primary or secondary:
        payload["rate_limits"] = {"primary": primary, "secondary": secondary}
    return {"type": "event_msg", "payload": payload}


def _turn(model="gpt-6.3-astra", effort="low", approval="never", sandbox="danger-full-access"):
    return {"type": "turn_context", "payload": {"model": model, "effort": effort, "approval_policy": approval,
                                                "sandbox_policy": {"type": sandbox}}}


def _codex_term(env, addr="t2", cwd="/work/wt", created_ms=None, argv=None):
    env["procs"][300] = [(300, argv or ["codex"])]
    env["terms"][addr] = {"address": addr, "cwd": cwd, "created_ms": created_ms or NOW_MS - 600_000, "pid": 300,
                          "labels": {"director.engine": "codex", "director.role": "dev"},
                          "status": {"app": "codex", "state": "idle"},
                          "foreground": {"argv": argv or ["mise", "codex"], "pid": 300}, "argv": argv or ["mise", "codex"]}


def test_codex_rollout_selection_by_cwd_and_time(env):
    """Ambiguous until an explicit ID is verified. Other folders and stale files are skipped."""
    created = NOW_MS / 1000 - 600
    _codex_term(env)
    _rollout(env["home"], "rollout-a-before0001.jsonl", "/work/wt", _iso(created - 3600),
             [_turn(model="old-model")], mtime=created - 3000)  # finished before the terminal
    _rollout(env["home"], "rollout-b-othercwd01.jsonl", "/elsewhere", _iso(created + 120),  # newest, wrong cwd
             [_turn(model="other-cwd")])
    _rollout(env["home"], "rollout-c-first00001.jsonl", "/work/wt", _iso(created + 5), [_turn(model="first")])
    _rollout(env["home"], "rollout-d-newest0001.jsonl", "/work/wt", _iso(created + 60),
             [_turn(), _token_count(1000, 800, 50, 400)])
    st = _run_status("t2")["t2"]
    assert st["session_id"] is None and st["model"] is None
    env["terms"]["t2"]["status"]["session_id"] = "rollout-d-newest0001"
    assert _run_status("t2")["t2"]["model_label"] == "GPT-6.3 Astra"
    env["procs"][300] = [(301, ["codex", "resume", "rollout-c-first00001"])]
    st = _run_status("t2")["t2"]
    assert st["model"] == "first" and st["session_id"] == "rollout-c-first00001"
    env["procs"][300] = [(301, ["codex", "resume", "missing"])]
    assert _run_status("t2")["t2"]["session_id"] is None


@pytest.mark.parametrize("words, want", [
    ("codex resume named", "named"), ("node /x/codex.js --yolo -m gpt resume named", "named"),
    ("codex --yolo Please resume work now", "live"), ("codex then resume work", "live"),  # ps splits a prompt
    ("codex -c projects={/my app={}} resume 0199f0aa-1111-7222-8333-444455556666", "0199f0aa-1111-7222-8333-444455556666"),
])
def test_codex_session_is_not_a_word_of_the_prompt(words, want):
    assert cs._codex_session({"session_id": "live"}, [words.split()]) == want


def test_codex_terminals_share_one_scan_of_the_rollouts(env, monkeypatch):
    for i in range(3):
        _codex_term(env, addr=f"c{i}", cwd=f"/work/{i}")
        _rollout(env["home"], f"rollout-{i}-shared00001.jsonl", f"/work/{i}", _iso(time.time()), [_turn(model=f"m{i}")])
    scans, scandir, by_mtime = [], os.scandir, cs._by_mtime
    monkeypatch.setattr(cs, "_by_mtime", lambda *groups: scans.append("all") or by_mtime(*groups))
    monkeypatch.setattr(os, "scandir", lambda path=".": scans.append(str(path)) or scandir(path))
    out = _run_status("c0", "c1", "c2")
    assert [st["model"] for st in out.values()] == ["m0", "m1", "m2"]
    assert scans.count("all") == 1 and max(map(scans.count, scans)) == 1


def test_an_idle_codex_forgets_a_window_that_has_reset(env):
    created = NOW_MS / 1000 - 600
    _codex_term(env)
    _rollout(env["home"], "rollout-t-tokens0002.jsonl", "/work/wt", _iso(created + 1), [
        _token_count(1, 0, 1, 1, primary={"used_percent": 90, "window_minutes": 300, "resets_at": int(time.time()) - 5},
                     secondary={"used_percent": 30, "window_minutes": 10080, "resets_at": RESET_WEEK})])
    assert _windows(_run_status("t2")["t2"]["limits"]) == [("5h", 0.0, None), ("week", 30.0, RESET_WEEK)]


def test_codex_resumed_session_falls_back_to_latest_modified(env):
    """A session started before the terminal but written since (codex resume) is still found."""
    created = NOW_MS / 1000 - 600
    _codex_term(env)
    _rollout(env["home"], "rollout-r-resumed001.jsonl", "/work/wt", _iso(created - 86400), [_turn(model="resumed")])
    assert _run_status("t2")["t2"]["model"] == "resumed"


def test_codex_token_count_and_limits(env):
    """token_count: totals, context from last_token_usage input, window, 5h + week limits; last values win."""
    created = NOW_MS / 1000 - 600
    _codex_term(env)
    _rollout(env["home"], "rollout-t-tokens0001.jsonl", "/work/wt", _iso(created + 1), [
        _turn(effort="medium"),
        _token_count(10, 0, 1, 10, primary={"used_percent": 1, "window_minutes": 300, "resets_at": 1}),
        _turn(effort="high"),
        _token_count(108837, 102006, 738, 16669,
                     primary={"used_percent": 17.0, "window_minutes": 300, "resets_at": RESET_5H},
                     secondary={"used_percent": 29.04, "window_minutes": 10080, "resets_at": RESET_WEEK}),
        _token_count(0, 0, 0, 0, info=False),  # rate-limit only event without info: info stays the last one
    ])
    st = _run_status("t2")["t2"]
    assert st["effort"] == "high" and st["mode"] == "yolo"
    assert st["context"] == {"used": 16669, "window": 258400, "percent": 6.5}
    assert st["tokens"] == {"input": 108837, "output": 738, "cached": 102006, "total": 109575}
    assert _windows(st["limits"]) == [("5h", 17.0, RESET_5H), ("week", 29.0, RESET_WEEK)]
    assert st["skill"] is None and st["cost_usd"] is None and st["state"] == "idle"


def test_codex_safe_mode_and_tail_across_chunks(env, monkeypatch):
    """Approvals on → safe; the backwards reader stitches lines split across chunks."""
    monkeypatch.setattr(cs, "TAIL_CHUNK", 64)
    created = NOW_MS / 1000 - 600
    _codex_term(env)
    _rollout(env["home"], "rollout-s-safe000001.jsonl", "/work/wt", _iso(created + 1),
             [_turn(approval="on-request", sandbox="workspace-write"), _token_count(5, 0, 1, 5)]
             + [{"type": "response_item", "payload": {"type": "message", "text": "y" * 300}}] * 5)
    st = _run_status("t2")["t2"]
    assert st["mode"] == "safe" and st["tokens"]["input"] == 5


def test_codex_no_rollout_uses_argv(env):
    """No rollout yet: mode and effort come from the command line."""
    _codex_term(env, argv=["codex", "--dangerously-bypass-approvals-and-sandbox", "-c", 'model_reasoning_effort="xhigh"'])
    st = _run_status("t2")["t2"]
    assert st["engine"] == "codex" and st["mode"] == "yolo" and st["effort"] == "xhigh"
    assert st["context"] is None and st["session_id"] is None


@pytest.mark.parametrize("minutes, label", [(300, "5h"), (10080, "week"), (1440, "day"), (90, "90m"),
                                            (2880, "2d"), (None, "?")])
def test_limit_label(minutes, label):
    assert cs.limit_label(minutes) == label


# ---------------------------------------------------------------- engine detection and robustness


def test_engine_detection_order(env):
    """Label first, then hc's agent, then argv; nothing known → null engine."""
    info = {"labels": {"director.engine": "codex"}, "status": {"app": "claude-code"}}
    assert cs.detect_engine(info, []) == "codex"
    assert cs.detect_engine({"status": {"app": "claude-code"}}, []) == "claude"
    assert cs.detect_engine({"foreground": {"argv": ["mise", "codex"]}}, []) == "codex"
    assert cs.detect_engine({}, [(1, ["bash"]), (2, ["/usr/bin/claude", "-c"])]) == "claude"
    assert cs.detect_engine({"argv": ["bash"]}, []) is None
    assert cs.detect_engine({"status": {"app": "gemini"}}, []) == "gemini"


def test_basic_status_and_profile_skip_accounts(env, monkeypatch):
    folder = env["tmp"] / "herdr/data/director"
    folder.mkdir(parents=True)
    agent = {"key": "cursor", "name": "Cursor", "run": ["agent"], "installed": True}
    (folder / "agents.json").write_text(json.dumps({"agents": [agent, None]}))
    # A wrapper or the underlying app must never override the selected engine label.
    _claude_term(env, labels={"director.engine": "cursor"})
    monkeypatch.setattr(cs, "process_tree", lambda pid: pytest.fail("no process inspection for basic engines"))
    st = _run_status("t1")["t1"]
    assert (st["engine"], st["engine_name"], st["state"]) == ("cursor", "Cursor", "working")
    assert all(st[k] is None for k in ("account", "limits", "model", "effort", "mode"))
    assert st["place"]["cwd"] == "/work/app"
    (folder / "config.json").write_text(json.dumps({"engines": {"cursor": {"name": "Work Cursor"}}}))
    assert _run_status("--profile", "cursor", "--account", "/other") == {
        "engine": "cursor", "engine_name": "Work Cursor", "account": None, "limits": None}
    (folder / "agents.json").write_text("oops")
    assert _run_status("t1")["t1"]["engine_name"] == "cursor"


def test_acp_status_reads_what_the_session_reports(env, monkeypatch):
    acp = env["tmp"] / "herdr/data/director/acp"
    (acp / "live").mkdir(parents=True)
    (acp / "agents.json").write_text(json.dumps({"agents": [{"id": "opencode", "name": "OpenCode", "options": {
        "models": [{"id": "local/qwen", "name": "Qwen"}], "efforts": [{"id": "high", "name": "High"}]}}, None]}))
    _claude_term(env, labels={"director.engine": "acp:opencode"})
    env["terms"]["t1"]["argv"] = ["python3", "director-acp", "run", "opencode", "--effort", "high", "--mode", "safe"]
    monkeypatch.setattr(cs, "process_tree", lambda pid: pytest.fail("no process inspection for added agents"))
    st = _run_status("t1")["t1"]
    assert (st["engine"], st["engine_name"], st["state"], st["mode"]) == ("acp:opencode", "OpenCode", "working", "safe")
    assert all(st[k] is None for k in ("model", "effort", "context", "cost_usd", "limits", "account"))
    live = {"engine": "acp:opencode", "version": "1.2.0", "model": "local/qwen", "context": {"used": 50, "size": 200},
            "cost": {"amount": 0.5, "currency": "USD"}, "session": "s1"}
    (acp / "live/t1.json").write_text(json.dumps(live))
    st = _run_status("t1")["t1"]
    assert (st["model"], st["model_label"], st["effort"], st["session_id"]) == ("local/qwen", "Qwen", "high", "s1")
    assert st["context"] == {"used": 50, "window": 200, "percent": 25.0} and st["cost_usd"] == 0.5
    for odd in ({**live, "model": 3, "context": [], "cost": {"amount": 4, "currency": "credits"}, "session": None},
                {**live, "engine": "acp:goose"}, []):
        (acp / "live/t1.json").write_text(json.dumps(odd))
        st = _run_status("t1")["t1"]
        assert all(st[k] is None for k in ("model", "context", "cost_usd", "session_id"))
    assert _run_status("--profile", "acp:opencode") == {
        "engine": "acp:opencode", "engine_name": "OpenCode", "account": None, "limits": None}


def test_an_added_agent_that_leads_is_named_by_its_registration(env, monkeypatch):
    data = env["tmp"] / "herdr/data/director"
    (data / "acp/live").mkdir(parents=True)
    (data / "acp/agents.json").write_text(json.dumps({"agents": [{"id": "opencode", "name": "OpenCode"}]}))
    (data / "acp/live/t1.json").write_text(json.dumps({"engine": "acp:opencode", "model": "local/qwen", "session": "s1"}))
    monkeypatch.setattr(cs, "process_tree", lambda pid: pytest.fail("no process inspection for added agents"))
    _claude_term(env, labels={})
    term = env["terms"]["t1"]
    term["status"] = {"app": "director-acp", "state": "idle"}
    term["argv"] = ["bash", "-i"]
    term["foreground"] = {**(term.get("foreground") or {}), "argv": ["python3", "/x/director-acp", "run", "opencode", "--mode", "safe"]}
    entry = {"engine": "acp:opencode", "started_at": term["created_ms"] + 5}

    def status(entry):
        (data / "leads.json").write_text(json.dumps({"t1": entry}))
        return _run_status("t1")["t1"]
    st = status(entry)
    assert (st["engine"], st["engine_name"], st["model"], st["mode"], st["session_id"]) == ("acp:opencode", "OpenCode", "local/qwen", "safe", "s1")
    # A lead that ended, another terminal with the same address, or an entry that is no added agent: never a guess.
    for odd in ({**entry, "ended_at": 5}, {**entry, "started_at": 1}, {**entry, "engine": "claude"}, {**entry, "engine": 3}, []):
        assert status(odd)["engine"] == "director-acp"


def test_engine_proc_skips_wrappers():
    """`mise claude` is a wrapper: the claude process is the one below it."""
    procs = [(1, ["bash", "-c", "mise claude"]), (2, ["mise", "claude"]), (3, ["claude", "--effort", "high"])]
    assert cs.engine_proc(procs, "claude") == (3, ["claude", "--effort", "high"])
    assert cs.engine_proc([(4, ["node", "/x/bin/codex.js"])], "codex")[0] == 4


def test_never_fails_on_garbage(env):
    """Unknown terminals, garbage files and a broken cache still give a full JSON answer."""
    cache_dir = env["cache"] / "director"
    (cache_dir / "claude").mkdir(parents=True)
    (cache_dir / "status-cache.json").write_text("{not json")
    (cache_dir / "claude" / "t1.json").write_text("[1, 2")
    tr = env["tmp"] / "bad.jsonl"
    tr.write_bytes(b'\x00\xff garbage\n{"type":"assistant","message":"nope"}\n[1]\n{"type":"permission-mode"}\n')
    _claude_term(env)
    (env["home"] / ".claude" / "sessions").mkdir(parents=True)
    (env["home"] / ".claude" / "sessions" / "101.json").write_text('{"sessionId": 5}')
    _codex_term(env)
    sessions = env["home"] / ".codex" / "sessions" / "2026" / "12" / "17"
    sessions.mkdir(parents=True)
    (sessions / "rollout-x.jsonl").write_bytes(b"\xff\xfe not json\n")
    env["terms"]["t3"] = {"labels": "nope", "status": None, "pid": "x", "created_ms": "y"}
    out = _run_status("t1", "t2", "t3", "missing")
    assert set(out) == {"t1", "t2", "t3", "missing"}
    for st in out.values():
        assert set(st) == set(cs.empty_status())
    assert out["missing"]["engine"] is None
    assert cs.parse_transcript(str(tr), cs.Cache()).get("last_usage") is None


def test_terminals_are_looked_up_together(env, monkeypatch):
    """A slow hc costs one wait, not one per terminal: the mod gives the whole batch five seconds."""
    from threading import Barrier
    together = Barrier(8)

    def hc_get(addr):
        together.wait(timeout=10)  # breaks unless all eight are asked at once
        return {"cwd": addr, "labels": {"director.engine": "gemini"}, "status": {"state": "idle"}}
    monkeypatch.setattr(cs, "hc_get", hc_get)
    addrs = [f"t{i}" for i in range(8)]
    out = _run_status(*addrs)
    assert list(out) == addrs
    assert [st["place"]["cwd"] for st in out.values()] == addrs


def test_late_answers_are_told_apart_from_unknown_values(env, monkeypatch):
    """`late` marks a status whose hc or ps did not answer in time. Otherwise the field is absent."""
    real = subprocess.run
    slow = set()

    def run(args, **kw):
        kind = args[0] if args[0] == "hc" else args[1]
        if kind in slow:
            raise subprocess.TimeoutExpired(args, 1)
        if args[0] == "hc":
            return subprocess.CompletedProcess(args, 0, json.dumps({
                "pid": 20, "cwd": "/work", "labels": {"director.engine": "gemini" if args[2] == "basic" else "claude"}}))
        if kind == "eww":
            return subprocess.CompletedProcess(args, 0, "")
        return subprocess.CompletedProcess(args, 0, " 20 1 Thu Dec 17 10:11:12 2026 claude\n") if args[0] == "ps" else real(args, **kw)
    fresh = _load("director_status_late", "director-status")
    monkeypatch.setattr(fresh, "HAS_PROC", False)
    monkeypatch.setattr(fresh.subprocess, "run", run)
    monkeypatch.setitem(globals(), "cs", fresh)
    assert "late" not in _run_status("t1")["t1"]  # readable but empty: unknown, not late
    slow.add("eww")
    assert _run_status("t1")["t1"]["late"] is True
    slow.add("-ww")
    out = _run_status("t1", "t2", "basic")
    assert [st.get("late") for st in out.values()] == [True, True, None]
    slow.add("hc")
    st = _run_status("t1")["t1"]
    assert st["late"] is True and st["engine"] is None
    slow.clear()
    assert "late" not in _run_status("t1")["t1"]


def test_never_fails_when_engine_code_raises(env, monkeypatch):
    """An exception inside an engine reader leaves nulls but keeps the engine and state."""
    _claude_term(env)
    monkeypatch.setattr(cs, "claude_status", lambda *a: 1 / 0)
    st = _run_status("t1")["t1"]
    assert st["engine"] == "claude" and st["state"] == "working" and st["model"] is None


def test_cli_runs_as_script(tmp_path):
    """The executable itself prints JSON and exits 0, even for terminals hc does not know."""
    env = dict(os.environ, XDG_CACHE_HOME=str(tmp_path), PATH=str(tmp_path))
    res = subprocess.run([sys.executable, str(BIN / "director-status"), "no-such-terminal-zz"],
                         capture_output=True, text=True, env=env, timeout=10, check=False)
    assert res.returncode == 0
    assert json.loads(res.stdout)["no-such-terminal-zz"]["engine"] is None


def test_status_starts_without_what_it_does_not_use(tmp_path):
    """It runs every few seconds: these modules took longer to load than the rest of a quiet call."""
    code = ("import runpy, sys\ntry:\n    runpy.run_path(sys.argv.pop(1), run_name='__main__')\nexcept SystemExit: pass\n"
            "print(sorted({'base64', 'shlex', 'shutil', 'tomllib', 'datetime', '_strptime'} & set(sys.modules)))")
    for name, text in {"hc": 'echo \'{"pid": 20, "cwd": "/", "labels": {"director.engine": "claude"}}\'',
                       "ps": "echo ' 20 1 Thu Dec 17 10:11:12 2026 claude'"}.items():
        (tmp_path / name).write_text(f"#!/bin/sh\n{text}\n")
        (tmp_path / name).chmod(0o755)
    env = {**os.environ, "HOME": str(tmp_path), "XDG_CACHE_HOME": str(tmp_path / "cache"), "PATH": f"{tmp_path}:/bin",
           "HERDR_APP_HOME": str(tmp_path / "herdr")}
    res = subprocess.run([sys.executable, "-S", "-c", code, str(BIN / "director-status"), "t1"], env=env,
                         capture_output=True, text=True, timeout=30)
    status, loaded = res.stdout.splitlines()
    assert json.loads(status)["t1"]["engine"] == "claude" and loaded == "[]", res


# ---------------------------------------------------------------- director-statusline

STATUS_JSON = {
    "hook_event_name": "Status", "session_id": "s-9", "transcript_path": "/tmp/x.jsonl", "cwd": "/nowhere",
    "model": {"id": "claude-opus-5-5", "display_name": "Opus 5.5"},
    "workspace": {"current_dir": "/nowhere", "project_dir": "/nowhere"},
    "cost": {"total_cost_usd": 1.6},
    "context_window": {"context_window_size": 200000, "used_percentage": 9.4},
}


def _statusline(tmp_path, stdin: bytes, **extra):
    home = tmp_path / "home"
    (home / ".claude").mkdir(parents=True, exist_ok=True)
    env = {"HOME": str(home), "XDG_CACHE_HOME": str(tmp_path / "cache"), "PATH": os.environ.get("PATH", "")}
    env.update(extra)
    start = time.monotonic()
    res = subprocess.run([sys.executable, str(BIN / "director-statusline")], input=stdin, capture_output=True,
                         env=env, timeout=20, check=False)
    return res, time.monotonic() - start, home


def test_statusline_saves_snapshot_and_passes_through(tmp_path):
    """The user's command gets the same stdin; its output is printed as is; the snapshot is saved."""
    home = tmp_path / "home"
    (home / ".claude").mkdir(parents=True)
    script = tmp_path / "mine.sh"
    script.write_text('#!/bin/sh\nprintf "MINE:"; wc -c | tr -d " "\n')
    script.chmod(0o755)
    (home / ".claude" / "settings.json").write_text(json.dumps({"statusLine": {"type": "command", "command": str(script)}}))
    raw = json.dumps(STATUS_JSON).encode()
    res, _, _ = _statusline(tmp_path, raw, HC_TERMINAL_ID="t42")
    assert res.returncode == 0
    assert res.stdout.decode().strip() == f"MINE:{len(raw)}"
    snap = json.loads((tmp_path / "cache" / "director" / "claude" / "t42.json").read_text())
    assert snap["session_id"] == "s-9" and abs(snap["saved_at"] - time.time()) < 30
    assert not list((tmp_path / "cache" / "director" / "claude").glob(".*tmp"))


def test_basic_statusline_skips_claude(tmp_path):
    data = dict(STATUS_JSON, engine="gemini", engine_name="Gemini", state="blocked")
    res, _, _ = _statusline(tmp_path, json.dumps(data).encode(), HC_TERMINAL_ID="t4",
                            DIRECTOR_USER_STATUSLINE="echo unexpected")
    assert res.returncode == 0 and res.stdout.decode().strip() == "Gemini · blocked"
    assert not (tmp_path / "cache" / "director" / "claude").exists()
    assert sl.compact_line({"engine": "agy"}) == "agy"


def test_statusline_config_dir_and_self_reference(tmp_path):
    """$CLAUDE_CONFIG_DIR settings are used; a statusLine that is director-statusline itself is ignored."""
    conf = tmp_path / "conf"
    conf.mkdir()
    (conf / "settings.json").write_text(json.dumps({"statusLine": {"command": "director-statusline"}}))
    res, _, _ = _statusline(tmp_path, json.dumps(STATUS_JSON).encode(), CLAUDE_CONFIG_DIR=str(conf))
    assert res.stdout.decode().strip() == "Opus 5.5 · ctx 9% · $1.60"
    (conf / "settings.json").write_text(json.dumps({"statusLine": {"command": "echo from-conf"}}))
    res, _, _ = _statusline(tmp_path, json.dumps(STATUS_JSON).encode(), CLAUDE_CONFIG_DIR=str(conf))
    assert res.stdout.decode().strip() == "from-conf"


def test_statusline_fallback_line_and_no_terminal(tmp_path):
    """No user command → compact line; no HC_TERMINAL_ID → nothing saved; fast."""
    data = dict(STATUS_JSON)
    data.pop("context_window")
    data["context_window"] = {"context_window_size": 1_000_000,
                              "current_usage": {"input_tokens": 1000, "cache_read_input_tokens": 91000}}
    res, elapsed, _ = _statusline(tmp_path, json.dumps(data).encode())
    assert res.returncode == 0
    assert res.stdout.decode().strip() == "Opus 5.5 · ctx 9% · $1.60"
    assert not (tmp_path / "cache" / "director" / "claude").exists()
    assert elapsed < 2  # interpreter start included; the own overhead is far below


def test_statusline_user_command_fails_or_prints_nothing(tmp_path):
    """A failing user command falls back to the compact line."""
    res, _, _ = _statusline(tmp_path, json.dumps(STATUS_JSON).encode(), DIRECTOR_USER_STATUSLINE="exit 3")
    assert res.stdout.decode().strip() == "Opus 5.5 · ctx 9% · $1.60"


def test_statusline_ends_the_group_only_on_timeout(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(sl, "USER_TIMEOUT_S", 0.4)
    assert sl.run_user("(touch started; sleep 0.8; touch late) | cat", b"") == ""
    assert (tmp_path / "started").exists()
    assert sl.run_user("(sleep 0.6; touch done) & echo mine", b"").strip() == "mine"
    end = time.monotonic() + 5
    while not (tmp_path / "done").exists():
        assert time.monotonic() < end
        time.sleep(0.05)
    assert not (tmp_path / "late").exists()


def test_statusline_does_not_wait_for_what_the_command_leaves_in_the_background(tmp_path):
    res, elapsed, _ = _statusline(tmp_path, json.dumps(STATUS_JSON).encode(), DIRECTOR_USER_STATUSLINE="(sleep 6 &); echo mine")
    assert res.stdout.decode().strip() == "mine" and elapsed < 5


@pytest.mark.parametrize("stdin", [b"", b"not json", b"[1,2]", b"\xff\xfe", b'{"model": 5, "cost": "x"}'])
def test_statusline_never_fails_on_garbage(tmp_path, stdin):
    """Garbage on stdin still prints a line and exits 0 (and saves nothing unless it is a JSON object)."""
    res, _, _ = _statusline(tmp_path, stdin, HC_TERMINAL_ID="t1")
    assert res.returncode == 0 and res.stdout.decode().strip()


def test_statusline_starts_without_what_it_does_not_use(tmp_path):
    """It runs at every refresh of every session: subprocess and tempfile were half of its start-up."""
    code = ("import runpy, sys\ntry:\n    runpy.run_path(sys.argv.pop(1), run_name='__main__')\nexcept SystemExit: pass\n"
            "print(sorted({'subprocess', 'tempfile', 'shutil'} & set(sys.modules)))")
    env = {**os.environ, "HOME": str(tmp_path), "XDG_CACHE_HOME": str(tmp_path / "cache"), "HC_TERMINAL_ID": "t1",
           "DIRECTOR_USER_STATUSLINE": ""}
    res = subprocess.run([sys.executable, "-S", "-c", code, str(BIN / "director-statusline")], env=env,
                         input=json.dumps(STATUS_JSON).encode(), capture_output=True, timeout=30)
    assert res.stdout.decode().splitlines()[-1] == "[]", res
    snap = tmp_path / "cache/director/claude/t1.json"
    assert json.loads(snap.read_text())["session_id"] == "s-9" and snap.stat().st_mode & 0o777 == 0o600
    assert [p.name for p in snap.parent.iterdir()] == ["t1.json"]


def test_a_new_terminal_clears_old_snapshots(tmp_path):
    """The snapshots of closed terminals would only pile up."""
    folder = tmp_path / "cache/director/claude"
    folder.mkdir(parents=True)
    ages = {"t1.json": 31, "t2.json": 29, "tmpabc": 2, "tmpnew": 0, "notes.txt": 90}
    for name, days in ages.items():
        (folder / name).write_text("{}")
        os.utime(folder / name, (time.time() - days * 86400,) * 2)
    (folder / "tmpdir").mkdir()
    os.utime(folder / "tmpdir", (0, 0))
    raw = json.dumps(STATUS_JSON).encode()
    assert _statusline(tmp_path, raw, HC_TERMINAL_ID="t2")[0].stdout
    assert {p.name for p in folder.iterdir()} == {*ages, "tmpdir"}  # a known terminal: nothing to look for
    assert _statusline(tmp_path, raw, HC_TERMINAL_ID="t3")[0].stdout
    assert {p.name for p in folder.iterdir()} == {"t2.json", "t3.json", "tmpnew", "notes.txt", "tmpdir"}


def test_compact_line_parts():
    assert sl.compact_line({}) == "Claude"
    assert sl.compact_line({"model": "x", "cost": {"total_cost_usd": 1234.5}}) == "x · $1,234.50"


# ---------------------------------------------------------------- permission modes, access presets, accounts


@pytest.mark.parametrize("perm", ["default", "acceptEdits", "plan", "auto", "bypassPermissions", "dontAsk"])
def test_claude_permission_mode_raw(env, perm):
    """Keep the raw permission mode as well as the matching Director profile."""
    config = env["home"] / ".claude"
    _claude_term(env, cwd="/work/app", pid=200, argv=["claude"])
    (config / "sessions").mkdir(parents=True)
    (config / "sessions" / "201.json").write_text(json.dumps({"sessionId": "pm-1", "cwd": "/work/app"}))
    _jsonl(config / "projects" / "-work-app" / "pm-1.jsonl", [
        {"type": "permission-mode", "permissionMode": "plan"},
        {"type": "user", "permissionMode": perm, "message": {"role": "user", "content": "go"}},
        _assistant("m1"),
    ])
    st = _run_status("t1")["t1"]
    assert st["permission_mode"] == perm
    assert st["mode"] == {"bypassPermissions": "yolo", "auto": "auto"}.get(perm, "safe")
    assert st["approval"] is None and st["sandbox"] is None


def test_claude_permission_mode_from_flags_or_unknown(env):
    """No transcript: --dangerously-skip-permissions → bypassPermissions; nothing at all → null."""
    _claude_term(env)
    assert _run_status("t1")["t1"]["permission_mode"] == "bypassPermissions"
    _claude_term(env, argv=["claude", "--permission-mode", "acceptEdits"])
    assert _run_status("t1")["t1"]["permission_mode"] == "acceptEdits"
    _claude_term(env, argv=["claude"])
    st = _run_status("t1")["t1"]
    assert st["permission_mode"] is None and st["mode"] == "safe"


@pytest.mark.parametrize("approval, sandbox, want", [
    ("never", "danger-full-access", ("never", "danger-full-access")),
    ("on-request", "workspace-write", ("on-request", "workspace-write")),
    ("untrusted", "read-only", ("untrusted", "read-only")),
    ({"granular": {"sandbox_approval": False}}, "workspace-write", ("granular", "workspace-write")),
])
def test_codex_approval_and_sandbox_from_turn_context(env, approval, sandbox, want):
    created = NOW_MS / 1000 - 600
    _codex_term(env)
    _rollout(env["home"], "rollout-p-policy0001.jsonl", "/work/wt", _iso(created + 1),
             [{"type": "turn_context", "payload": {"model": "m", "approval_policy": approval,
                                                   "sandbox_policy": {"type": sandbox, "network_access": False}}}])
    st = _run_status("t2")["t2"]
    assert (st["approval"], st["sandbox"]) == want
    assert st["mode"] != "auto"
    assert st["permission_mode"] is None


@pytest.mark.parametrize("policy,sandbox,mode", [
    ("on-request", "workspace-write", "auto"), ("never", "danger-full-access", "yolo"),
    ("on-request", "read-only", "safe"),
])
def test_codex_engine_review_respects_live_policy(env, policy, sandbox, mode):
    _codex_term(env, argv=["codex", "--approve-for-me"])
    st = _run_status("t2")["t2"]
    assert (st["mode"], st["sandbox"]) == ("auto", "workspace-write")
    _rollout(env["home"], "rollout-p-policy0001.jsonl", "/work/wt", _iso(NOW_MS / 1000 - 599),
             [{"type": "turn_context", "payload": {"approval_policy": policy, "sandbox_policy": {"type": sandbox}}}])
    st = _run_status("t2")["t2"]
    assert (st["mode"], st["approval"], st["sandbox"]) == (mode, policy, sandbox)


@pytest.mark.parametrize("argv, want", [
    (["codex", "--dangerously-bypass-approvals-and-sandbox"], ("never", "danger-full-access")),
    (["mise", "codex", "--yolo"], ("never", "danger-full-access")),
    (["codex", "--full-auto"], ("on-request", "workspace-write")),
    (["codex", "-a", "untrusted", "--sandbox=read-only"], ("untrusted", "read-only")),
    (["codex", "-c", 'approval_policy="on-request"', "-c", "sandbox_mode=workspace-write"], ("on-request", "workspace-write")),
    (["bash", "-s", "x"], (None, None)),
    (["mise", "codex"], (None, None)),
])
def test_codex_approval_and_sandbox_from_argv(env, argv, want):
    """No rollout yet: the launch flags; a shell's own flags are not Codex's."""
    _codex_term(env, argv=argv)
    st = _run_status("t2")["t2"]
    assert (st["approval"], st["sandbox"]) == want


@pytest.mark.parametrize("engine, var", [("claude", "CLAUDE_CONFIG_DIR"), ("codex", "CODEX_HOME")])
def test_unset_engine_account_overrides_status_environment(env, monkeypatch, engine, var):
    """env -u on the engine must win even if the status reader inherited the variable."""
    monkeypatch.setenv(var, str(env["home"] / "other"))
    env["terms"]["t1"] = {"pid": 42}
    env["procs"][42] = [(42, [engine])]
    account = _run_status("t1")["t1"]["account"]
    assert account["default"] and account["dir"] == str(env["home"] / f".{engine}")


def test_claude_account_default_and_config_dir(env, monkeypatch):
    """Default dir: ~/.claude.json email; CLAUDE_CONFIG_DIR of the process: <dir>/.claude.json, else the dir name."""
    home = env["home"]
    (home / ".claude").mkdir()
    (home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "me@work.com"}}))
    _claude_term(env, argv=["claude"])
    acc = _run_status("t1")["t1"]["account"]
    assert acc == {"dir": os.path.realpath(home / ".claude"), "label": "me@work.com", "default": True}

    personal = home / ".claude-personal"
    personal.mkdir()
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: str(personal) if key == "CLAUDE_CONFIG_DIR" else None)
    acc = _run_status("t1")["t1"]["account"]
    assert acc == {"dir": os.path.realpath(personal), "label": "claude-personal", "default": False}
    (personal / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "me@example.com"}}))
    assert _run_status("t1")["t1"]["account"]["label"] == "me@example.com"


def test_claude_account_default_without_email(env):
    _claude_term(env, argv=["claude"])
    acc = _run_status("t1")["t1"]["account"]
    assert acc["label"] == "default" and acc["default"] is True


def test_account_label_is_cached_by_mtime_and_size(env, monkeypatch):
    """The big ~/.claude.json is parsed once while it does not change."""
    home = env["home"]
    (home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "a@b.com"}}))
    calls = []
    real = cs._claude_identity
    monkeypatch.setattr(cs, "_claude_identity", lambda p: calls.append(p) or real(p))
    cache = cs.Cache()
    for _ in range(3):
        assert cs.account_of("claude", home / ".claude", cache)["label"] == "a@b.com"
    assert len(calls) == 1
    (home / ".claude.json").write_text(json.dumps({"oauthAccount": {"emailAddress": "new@b.com"}}))
    assert cs.account_of("claude", home / ".claude", cache)["label"] == "new@b.com"


def _jwt(claims: dict) -> str:
    import base64
    enc = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
    return f"{enc({'alg': 'none'})}.{enc(claims)}.sig"


def test_codex_account_jwt_label(env, monkeypatch):
    """Codex: the email claim of auth.json's id_token (else the profile claim); CODEX_HOME of the process."""
    home = env["home"]
    (home / ".codex").mkdir()
    (home / ".codex" / "auth.json").write_text(json.dumps({"tokens": {"id_token": _jwt({"email": "dev@openai.example"}),
                                                                        "access_token": "secret"}}))
    _codex_term(env)
    acc = _run_status("t2")["t2"]["account"]
    assert acc == {"dir": os.path.realpath(home / ".codex"), "label": "dev@openai.example", "default": True}

    other = home / ".codex-work"
    other.mkdir()
    (other / "auth.json").write_text(json.dumps({"tokens": {"id_token": _jwt(
        {"https://api.openai.com/profile": {"email": "w@corp.example"}})}}))
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: str(other) if key == "CODEX_HOME" else None)
    env["procs"][300] = [(300, ["mise", "codex"]), (301, ["codex"])]
    acc = _run_status("t2")["t2"]["account"]
    assert acc == {"dir": os.path.realpath(other), "label": "w@corp.example", "default": False}
    cache_text = (env["cache"] / "director" / "status-cache.json").read_text()
    assert "secret" not in cache_text and "id_token" not in cache_text


@pytest.mark.parametrize("token", [None, "", "a.b", "x.!!!.y", 5])
def test_codex_account_bad_token(env, token):
    home = env["home"]
    (home / ".codex").mkdir()
    (home / ".codex" / "auth.json").write_text(json.dumps({"tokens": {"id_token": token}}))
    assert cs.account_of("codex", home / ".codex", None) == {"dir": os.path.realpath(home / ".codex"),
                                                             "label": "default", "default": True}


def test_unknown_engine_has_null_account(env):
    env["terms"]["t9"] = {"address": "t9", "cwd": "/x", "pid": 900, "status": {"state": "idle"}, "argv": ["bash"]}
    st = _run_status("t9")["t9"]
    assert st["engine"] is None and st["account"] is None and set(st) == set(cs.empty_status())


# ---------------------------------------------------------------- place


def test_place_of_main_checkout_worktree_and_plain_folder(tmp_path):
    """Repository, branch and worktree flag read from the .git files; a plain folder gives only its cwd."""
    import subprocess
    repo = tmp_path / "proj"
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    run = lambda *a, cwd=repo: subprocess.run(a, cwd=cwd, env=env, check=True, capture_output=True)
    repo.mkdir()
    run("git", "init", "-q", "-b", "main")
    run("git", "-c", "user.name=t", "-c", "user.email=t@e", "commit", "-q", "--allow-empty", "-m", "x")
    run("git", "worktree", "add", "-q", ".director/worktrees/fix", "-b", "director/fix")
    (repo / "src").mkdir()
    p = cs.place_of(str(repo / "src"))
    assert (p["repo_name"], p["branch"], p["worktree"], p["root"]) == ("proj", "main", False, str(repo))
    w = cs.place_of(str(repo / ".director/worktrees/fix"))
    assert (w["repo"], w["branch"], w["worktree"]) == (str(repo.resolve()), "director/fix", True)
    plain = tmp_path / "plain"
    plain.mkdir()
    assert cs.place_of(str(plain)) == {"cwd": str(plain), "root": None, "repo": None, "repo_name": None,
                                       "branch": None, "worktree": False}
    assert cs.place_of(None) is None


# ---------------------------------------------------------------- profile


def test_profile_codex_newest_rollout_limits_and_expired_window(env):
    """--profile: the account and the newest rollout's limits; a window already reset reads 0 %."""
    now = time.time()
    _rollout(env["home"], "rollout-old.jsonl", "/x", _iso(now - 7200),
             [_token_count(1, 0, 1, 1, secondary={"used_percent": 90, "window_minutes": 10080, "resets_at": int(now + 9999)})],
             mtime=now - 7200)
    _rollout(env["home"], "rollout-new.jsonl", "/y", _iso(now - 60),
             [_token_count(1, 0, 1, 1, primary={"used_percent": 70, "window_minutes": 300, "resets_at": int(now - 5)},
                           secondary={"used_percent": 30, "window_minutes": 10080, "resets_at": int(now + 9999)})],
             mtime=now - 60)
    import io
    import contextlib
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        assert cs.main(["--profile", "codex"]) == 0
    out = json.loads(buf.getvalue())
    assert out["engine"] == "codex" and out["account"]["default"] is True
    assert _windows(out["limits"]) == [("5h", 0.0, None), ("week", 30.0, int(now + 9999))]


def test_profile_claude_uses_a_snapshot_of_that_account_only(env):
    """--profile claude --account DIR: limits from the snapshots whose transcript lives in DIR."""
    personal = env["home"] / ".claude-personal"
    (personal / "projects").mkdir(parents=True)
    snap_dir = env["cache"] / "director" / "claude"
    snap_dir.mkdir(parents=True)
    (snap_dir / "t1.json").write_text(json.dumps({"transcript_path": str(personal / "projects" / "a.jsonl"),
        "rate_limits": {"five_hour": {"used_percentage": 12, "resets_at": int(time.time() + 600)}}}))
    (snap_dir / "t2.json").write_text(json.dumps({"transcript_path": str(env["home"] / ".claude/projects/b.jsonl"),
        "rate_limits": {"five_hour": {"used_percentage": 99}}}))
    (env["home"] / "alias").symlink_to(personal)
    out = cs.profile_of("claude", "~/alias", None)
    for account in ("default", "~/gone"):
        profile = cs.profile_of("claude", account, None)
        assert profile["account"]["default"] and profile["limits"][0]["percent"] == 99
        assert cs.defaults_of("claude", account)["account"] == profile["account"]
    assert out["account"]["dir"] == str(personal) and [l["percent"] for l in out["limits"]] == [12.0]
    assert cs.profile_of("nope", "", None) == {"engine": None, "account": None, "limits": None}


@pytest.mark.parametrize("engine", ["claude", "codex"])
@pytest.mark.parametrize("procs", [False, True])
def test_unverified_process_never_assumes_account(env, monkeypatch, engine, procs):
    monkeypatch.setenv("CODEX_HOME", "/helper")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "/helper")
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: None)
    env["terms"]["t"] = {"pid": 42, "labels": {"director.engine": engine}, "cwd": "/work",
                         "argv": ["env", "CODEX_HOME=/other", "CLAUDE_CONFIG_DIR=/other", engine]}
    env["procs"][42] = [(42, [engine])] if procs else []
    _rollout(env["home"], "rollout-other.jsonl", "/work", _iso(time.time()), [_turn()])
    st = _run_status("t")["t"]
    assert st["engine"] == engine and st["account"] is None and st["session_id"] is None
    assert st["model_default"] is None and st["model_label"] is None


def _non_dumpable_engine(env, monkeypatch, engine, wrapper_env, wrapper=None, engine_pid=301):
    """Terminal 300 = `mise <engine>` (readable environment) whose child, the engine, denies its environment."""
    env["terms"]["t"] = {"pid": 300, "labels": {"director.engine": engine}, "cwd": "/work",
                         "argv": wrapper or ["mise", engine]}
    env["procs"][300] = [(300, wrapper or ["mise", engine]), (engine_pid, [engine, "--yolo"]), (302, ["rg", "x"])]
    env["parents"].update({engine_pid: 300, 302: engine_pid, 300: 1})
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: wrapper_env.get(key, "") if pid == 300 else None)
    return _run_status("t")["t"]["account"]


@pytest.mark.parametrize("engine, key", [("codex", "CODEX_HOME"), ("claude", "CLAUDE_CONFIG_DIR")])
def test_non_dumpable_engine_reads_its_wrapper_environment(env, monkeypatch, engine, key):
    """Codex 0.178 makes its process non-dumpable (/proc/<pid>/environ denied): read the env/mise wrapper it inherits
    its environment from, inside the terminal's own tree."""
    other = env["home"] / f".{engine}-work"
    other.mkdir()
    acc = _non_dumpable_engine(env, monkeypatch, engine, {"HOME": str(env["home"]), key: str(other)})
    assert acc["dir"] == os.path.realpath(other) and acc["default"] is False
    acc = _non_dumpable_engine(env, monkeypatch, engine, {"HOME": str(env["home"])})
    assert acc["dir"] == os.path.realpath(env["home"] / f".{engine}") and acc["default"] is True


def test_non_dumpable_codex_full_status_from_wrapper(env, monkeypatch):
    """Account, session and model found again once the account dir comes from the wrapper."""
    created = NOW_MS / 1000 - 600
    _rollout(env["home"], "rollout-a-session0001.jsonl", "/work", _iso(created + 5),
             [_turn(), _token_count(1000, 800, 50, 400, primary={"used_percent": 12, "window_minutes": 300})])
    _non_dumpable_engine(env, monkeypatch, "codex", {"HOME": str(env["home"])})
    env["terms"]["t"]["created_ms"] = created * 1000
    st = _run_status("t")["t"]
    assert st["account"]["default"] and st["session_id"] == "rollout-a-session0001"
    assert st["model"] == "gpt-6.3-astra" and st["limits"][0]["percent"] == 12.0


@pytest.mark.parametrize("engine", ["claude", "codex"])
@pytest.mark.parametrize("wrapper", [["bash"], ["bash", "-c", "CODEX_HOME=/x CLAUDE_CONFIG_DIR=/x codex claude"],
                                     ["mise", "run", "dev"], ["zsh", "-l"]])
def test_non_dumpable_engine_never_trusts_a_shell_or_foreign_parent(env, monkeypatch, engine, wrapper):
    """A shell can prefix or export variables its child gets and it lacks itself: no account rather than a guess."""
    assert _non_dumpable_engine(env, monkeypatch, engine, {"HOME": str(env["home"])}, wrapper=wrapper) is None


@pytest.mark.parametrize("engine", ["claude", "codex"])
def test_non_dumpable_engine_never_reads_outside_the_terminal_tree(env, monkeypatch, engine):
    """The engine is the terminal's root: its parent (Herdr) is not the terminal's and never supplies the account."""
    env["terms"]["t"] = {"pid": 301, "labels": {"director.engine": engine}, "cwd": "/work", "argv": [engine]}
    env["procs"][301] = [(301, [engine])]
    env["parents"][301] = 300
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: str(env["home"]) if pid == 300 and key == "HOME" else
                        ("" if pid == 300 else None))
    assert _run_status("t")["t"]["account"] is None


@pytest.mark.parametrize("engine, key", [("codex", "CODEX_HOME"), ("claude", "CLAUDE_CONFIG_DIR")])
def test_macos_ps_non_dumpable_engine_uses_wrapper(tmp_path, monkeypatch, engine, key):
    """ps shows no environment for the engine: the `mise <engine>` parent's applies."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setattr(cs, "HAS_PROC", False)
    cs._ps_table.cache_clear()
    monkeypatch.setattr(cs, "hc_get", lambda addr: {"pid": 20, "cwd": "/work"})
    start = "Thu Dec 17 10:11:12 2026"
    account = tmp_path / "acct"
    rows = f" 20 1 {start} mise {engine}\n 21 20 {start} /opt/bin/{engine}\n"

    def run(args, **kw):
        if args[1] == "eww":
            if args[-1] == "20":
                return subprocess.CompletedProcess(args, 0, f"PID TT STAT TIME COMMAND\n 20 s003 S+ 0:02.03 "
                                                            f"mise {engine} HOME={tmp_path} {key}={account}")
            return subprocess.CompletedProcess(args, 0, "PID TT STAT TIME COMMAND\n")
        return subprocess.CompletedProcess(args, 0, rows)
    monkeypatch.setattr(cs.subprocess, "run", run)
    try:
        assert _run_status("t")["t"]["account"]["dir"] == str(account)
    finally:
        cs._ps_table.cache_clear()


def test_macos_reads_a_process_environment_once_until_the_process_changes(tmp_path, monkeypatch):
    """The environment of a running process cannot change: one `ps eww`, kept between refreshes, until exec or exit."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setattr(cs, "HAS_PROC", False)
    monkeypatch.setattr(cs, "hc_get", lambda addr: {"pid": 20, "cwd": "/work"})
    live = {"start": "Thu Dec 17 10:11:12 2026", "command": "claude --model custom", "dir": tmp_path / "one"}
    asked = []

    def run(args, **kw):
        if args[1] != "eww":
            return subprocess.CompletedProcess(args, 0, f" 20 1 {live['start']} {live['command']}\n")
        asked.append(args[-1])
        if live.get("late"):
            raise subprocess.TimeoutExpired(args, 2)
        return subprocess.CompletedProcess(args, 0, f"PID TT STAT TIME COMMAND\n 20 s003 S+ 0:02.03 {live['command']} "
                                           f"HOME={tmp_path} CLAUDE_CONFIG_DIR={live['dir']} SECRET_TOKEN=hidden")
    monkeypatch.setattr(cs.subprocess, "run", run)

    def account():
        return (_run_status("t")["t"]["account"] or {}).get("dir")
    assert [account(), account()] == [str(tmp_path / "one")] * 2
    assert asked == ["20"]
    live.update(command="claude --model other", dir=tmp_path / "two")  # exec keeps the PID and the start time
    assert account() == str(tmp_path / "two") and len(asked) == 2
    live.update(start="Thu Dec 17 11:11:12 2026", dir=tmp_path / "three", late=True)  # a reused PID, no answer
    assert account() is None
    live["late"] = False  # a missing answer is not kept
    assert account() == str(tmp_path / "three")
    saved = (tmp_path / "cache/director/status-cache.json").read_text()
    assert "hidden" not in saved and "--model" not in saved
    data = json.loads(saved)
    assert list(data["env"]) == ["20"]
    # A damaged or foreign entry is asked again.
    data["env"] = {"20": {"values": 3}, "x": None}
    (tmp_path / "cache/director/status-cache.json").write_text(json.dumps(data))
    assert account() == str(tmp_path / "three")


@pytest.mark.parametrize("front, engine", [
    (["mise", "codex", "-m", "gpt-6.3-astra", "Say what -m and --yolo do"], "codex -m gpt-6.3-astra Say what -m and --yolo do"),
    (["node", "/x/codex.js", "-m", "gpt-6.3-astra", "Is -a never used?"], "node /x/codex.js -m gpt-6.3-astra Is -a never used?"),
])
def test_macos_flags_never_come_from_the_words_of_a_prompt(tmp_path, monkeypatch, front, engine):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setattr(cs, "HAS_PROC", False)
    monkeypatch.setattr(cs, "hc_get", lambda addr: {
        "pid": 20, "cwd": "/work", "labels": {"director.engine": "codex"}, "foreground": {"pid": 20, "argv": front}})
    start = "Thu Dec 17 10:11:12 2026"
    rows = f" 20 1 {start} {' '.join(front)}\n 21 20 {start} {engine}\n"
    monkeypatch.setattr(cs, "_ps", lambda *args: "" if args[0] == "eww" else rows)
    st = _run_status("t")["t"]
    assert (st["model"], st["mode"], st["approval"]) == ("gpt-6.3-astra", "safe", None)
    if front[0] == "mise":  # a wrapper that dropped a flag: what runs is what counts
        rows = f" 20 1 {start} {' '.join(front)}\n 21 20 {start} codex Say what\n"
        assert _run_status("t")["t"]["model"] != "gpt-6.3-astra"


@pytest.mark.parametrize("engine, key", [("codex", "CODEX_HOME"), ("claude", "CLAUDE_CONFIG_DIR")])
def test_macos_ps(tmp_path, monkeypatch, engine, key):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setattr(cs, "HAS_PROC", False)
    monkeypatch.setattr(cs, "hc_get", lambda addr: {"pid": 20, "cwd": "/work"})
    monkeypatch.setattr(cs, "_ask_agent", lambda *args: None)
    start = "Thu Dec 17 10:11:12 2026"
    command = f"/opt/bin/{engine} --model custom"
    account = tmp_path / "my account"
    rows = f" 20 1 {start} mise {engine}\n garbage\n 21 20 {start} {command}\n 99 1 {start} claude"
    environ = f"HOME={tmp_path} {key}={account} PATH=/bin"

    def run(args, **kw):
        assert kw["env"]["LC_ALL"] == "C"
        if args[1] == "eww":
            assert args == ["ps", "eww", "-p", "21"]
            data = f"PID TT STAT TIME COMMAND\n 21 s003 S+ 0:02.03 {command} {environ}"
        else:
            assert str(os.getuid()) in args and args[-1] == "pid=,ppid=,lstart=,command="
            data = rows
        return subprocess.CompletedProcess(args, 0, data)
    monkeypatch.setattr(cs.subprocess, "run", run)
    st = _run_status("t")["t"]
    assert st["model"] == "custom" and st["account"]["dir"] == str(account)
    assert cs._proc_start(21) == time.mktime(time.strptime(start, "%a %b %d %H:%M:%S %Y"))
    assert cs._proc_env(123, key) is None
    assert cs._proc_env(21, cs.OWN_SIGN_IN) == ""
    # Another environment means another process: a running one keeps its own.
    rows, environ = rows.replace("10:11:12", "10:11:13"), f"HOME={tmp_path} PATH=/bin"
    assert _run_status("t")["t"]["account"]["default"]
    rows, environ = rows.replace("10:11:13", "10:11:14"), ""
    assert _run_status("t")["t"]["account"] is None


def test_profile_codex_global_mtime_and_cached_limits(env, monkeypatch):
    now = time.time()
    for i, pct in enumerate([5, 83]):
        path = _rollout(env["home"], f"rollout-{pct}.jsonl", "/work", _iso(now - 3600),
                        [_token_count(1, 0, 1, 1, primary={"used_percent": pct}),
                         _token_count(1, 0, 1, 1, primary={"used_percent": None})], mtime=now - 100 + i)
        if pct == 83:
            older = path.parent.parent / "01"
            older.mkdir()
            path.rename(older / path.name)
    for i in range(25):
        _rollout(env["home"], f"rollout-empty-{i}.jsonl", "/work", _iso(now), [_turn()], mtime=now - 50 + i)
    assert _run_status("--profile", "codex")["limits"][0]["percent"] == 83
    monkeypatch.setattr(cs, "read_rollout_tail", lambda p: pytest.fail("unchanged rollout parsed again"))
    assert _run_status("--profile", "codex")["limits"][0]["percent"] == 83


def test_profile_codex_takes_the_last_reading_not_the_last_file(env, monkeypatch):
    now, read, tail = time.time() - 5, [], cs.read_rollout_tail
    monkeypatch.setattr(cs, "read_rollout_tail", lambda p, c=None: read.append(Path(p).name) or tail(p, c))
    said = lambda percent, ago: {**_token_count(1, 0, 1, 1, primary={"used_percent": percent}), "timestamp": _iso(now - ago)}
    paths = {percent: _rollout(env["home"], f"rollout-{percent}.jsonl", "/work", _iso(now - 9000), [said(percent, ago)], mtime=now - ago)
             for percent, ago in ((98, 7200), (3, 600))}

    def add(percent, entry, at):
        with paths[percent].open("a") as fh:
            fh.write(json.dumps(entry) + "\n")
        os.utime(paths[percent], (at, at))

    def limits():
        read.clear()
        return _run_status("--profile", "codex")["limits"][0]["percent"], len(read)
    tool_result = {"timestamp": _iso(now), "type": "response_item", "payload": {"type": "function_call_output"}}
    add(98, tool_result, now)  # it writes last, and says nothing new
    assert limits() == (3, 2) and limits() == (3, 0)
    add(98, tool_result, now + 1)
    assert limits() == (3, 1) and limits() == (3, 0)
    add(98, said(40, -2), now + 2)
    assert limits() == (40, 1)
    paths[98].unlink()
    assert limits()[0] == 3


def test_profile_codex_reads_rollouts_without_limits_once(env, monkeypatch):
    """With an API key no rollout has limits: more of them than the cache remembers must not be read at every call."""
    now, read, tail = time.time() - 5, [], cs.read_rollout_tail
    monkeypatch.setattr(cs, "read_rollout_tail", lambda p, c=None: read.append(Path(p).name) or tail(p, c))
    paths = [_rollout(env["home"], f"rollout-{i}.jsonl", "/work", _iso(now), [_turn()], mtime=now - 1000 + i)
             for i in range(cs.CACHE_MAX_OTHER + 40)]

    def limits():
        read.clear()
        found = _run_status("--profile", "codex")["limits"]
        return found and found[0]["percent"], len(read)
    assert limits() == (None, len(paths))
    assert limits() == (None, 0)

    def report(path, percent, at):
        with path.open("a") as fh:
            fh.write(json.dumps(_token_count(1, 0, 1, 1, primary={"used_percent": percent})) + "\n")
        os.utime(path, (at, at))
    report(paths[3], 20, now)  # an old session resumed
    assert limits() == (20, 1) and limits() == (20, 0)
    report(paths[5], 30, now + 1)
    assert limits() == (30, 1)
    _rollout(env["home"], "rollout-new.jsonl", "/work", _iso(now), [_turn()], mtime=now + 2)
    assert limits() == (30, 1) and limits() == (30, 0)
    paths[5].unlink()
    assert limits() == (20, 2)  # the newer one once more: it could have had older limits than the one that is gone


def test_statusline_ignores_both_project_settings(tmp_path):
    project = tmp_path / "repo"
    (project / ".claude").mkdir(parents=True)
    for file in ("settings.local.json", "settings.json"):
        (project / ".claude" / file).write_text('{"statusLine":{"command":"echo PROJECT"}}')
    raw = json.dumps({"workspace": {"project_dir": str(project)}, "cwd": str(project)}).encode()
    res, _, home = _statusline(tmp_path, raw)
    assert res.stdout.strip() == b"Claude"
    (home / ".claude/settings.json").write_text('{"statusLine":{"command":"echo HOME"}}')
    assert _statusline(tmp_path, raw)[0].stdout.strip() == b"HOME"
    assert _statusline(tmp_path, raw, DIRECTOR_USER_STATUSLINE="echo MINE")[0].stdout.strip() == b"MINE"
    assert _statusline(tmp_path, raw, DIRECTOR_USER_STATUSLINE="")[0].stdout.strip() == b"Claude"


def test_private_concurrent_saves(env, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    monkeypatch.setenv("HC_TERMINAL_ID", "t1")
    root = cs.cache_root()
    (root / "claude").mkdir(parents=True)
    victim = env["tmp"] / "victim"
    victim.write_text("unchanged")
    for path in (root / f".status-cache.json.{os.getpid()}.tmp", root / "claude" / f".t1.{os.getpid()}.tmp"):
        path.symlink_to(victim)

    def save(i):
        sl.save_snapshot({"id": i})
        cache = cs.Cache()
        cache.put("entry", {"id": i})
        cache.save()

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(save, range(16)))
    assert victim.read_text() == "unchanged"
    for path in (root / "status-cache.json", root / "claude/t1.json"):
        assert json.loads(path.read_text())
        assert path.stat().st_mode & 0o777 == 0o600
    before = set(root.rglob("*"))
    monkeypatch.setattr(os, "replace", lambda *args: (_ for _ in ()).throw(OSError()))
    with pytest.raises(OSError):
        sl.save_snapshot({"id": 2})
    cache = cs.Cache()
    cache.put("bad", {})
    cache.save()
    assert set(root.rglob("*")) == before


@pytest.fixture
def bytes_read(monkeypatch):
    """Counts what the status command reads through binary files (transcripts and rollouts)."""
    total = [0]

    class Counted:
        def __init__(self, fh):
            self.fh = fh

        def read(self, *args):
            data = self.fh.read(*args)
            total[0] += len(data)
            return data

        def __getattr__(self, name):
            return getattr(self.fh, name)

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.fh.close()

    monkeypatch.setattr(cs, "open", lambda path, mode="r", *a, **k: Counted(open(path, mode, *a, **k)) if mode == "rb"
                        else open(path, mode, *a, **k), raising=False)

    def since_last():
        count, total[0] = total[0], 0
        return count
    return since_last


@pytest.mark.parametrize("config", ["", 'model = "gpt-set"\nmodel_reasoning_effort = "low"\n'])
def test_codex_rollout_is_read_once_then_followed(env, bytes_read, config):
    """A long turn leaves its turn_context far behind: later refreshes read only what was added."""
    _codex_term(env)
    (env["home"] / ".codex").mkdir(exist_ok=True)
    (env["home"] / ".codex/config.toml").write_text(config)
    filler = [{"type": "response_item", "payload": {"text": "y" * 1000}}] * 1500
    path = _rollout(env["home"], "rollout-l-long000001.jsonl", "/work/wt", _iso(NOW_MS / 1000 - 599),
                    [_turn(model="first", effort="high"), *filler, _token_count(5, 0, 1, 5, primary={"used_percent": 7})])

    def look():
        st = _run_status("t2")["t2"]
        return st["model"], st["effort"], st["context"]["used"], st["limits"][0]["percent"]
    assert look() == ("first", "high", 5, 7)
    assert bytes_read() > 1_000_000
    assert look() == ("first", "high", 5, 7)
    assert bytes_read() < 10_000

    def append(text):
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(text)
    append(json.dumps(_token_count(9, 0, 1, 9)) + "\n")  # no limits in this one: the last known ones stay
    assert look() == ("first", "high", 9, 7)
    turn = json.dumps(_turn(model="second", effort="medium"))
    append(turn[:40])  # half a line, being written
    assert look() == ("first", "high", 9, 7)
    append(turn[40:])  # whole, its line end still missing
    assert look() == ("second", "medium", 9, 7)
    append("\n" + json.dumps(_token_count(11, 0, 1, 11, primary={"used_percent": 8})) + "\n")
    assert look() == ("second", "medium", 11, 8)
    assert bytes_read() < 20_000
    # Another file under the same name is read from the start.
    fresh = path.with_name("fresh")
    fresh.write_text("".join(path.read_text().splitlines(True)[:1])
                     + json.dumps(_turn(model="third", effort="low")) + "\n"
                     + json.dumps(_token_count(3, 0, 1, 3, primary={"used_percent": 1})) + "\n")
    os.replace(fresh, path)
    assert look() == ("third", "low", 3, 1)


def test_codex_cache_keeps_no_instructions(env):
    _codex_term(env)
    turn = _turn()
    turn["payload"]["user_instructions"] = "private words"
    _rollout(env["home"], "rollout-i-inst000001.jsonl", "/work/wt", _iso(NOW_MS / 1000 - 599), [turn])
    assert _run_status("t2")["t2"]["model"]
    assert "private words" not in (env["cache"] / "director/status-cache.json").read_text()


def test_many_rollouts_never_push_an_idle_transcript_out_of_the_cache(env, bytes_read):
    tr = _jsonl(env["tmp"] / "t.jsonl", [_assistant(f"m{i}", inp=1000) for i in range(300)])
    folder = env["cache"] / "director/claude"
    folder.mkdir(parents=True)
    _claude_term(env, argv=["claude"])
    (folder / "t1.json").write_text(json.dumps({"saved_at": time.time(), "session_id": "s", "transcript_path": str(tr)}))
    _codex_term(env)
    tokens = _run_status("t1", "t2")["t1"]["tokens"]
    assert tokens["input"] and bytes_read() >= tr.stat().st_size
    for turn in range(3):
        for i in range(60):
            _rollout(env["home"], f"rollout-{turn}-{i}.jsonl", f"/else/{turn}/{i}", _iso(NOW_MS / 1000 - 599), [_turn()])
        bytes_read()
        assert _run_status("t1", "t2")["t1"]["tokens"] == tokens
        assert bytes_read() < tr.stat().st_size


def test_cache_is_bounded_by_kind_and_renewed_by_use(env, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(cs.time, "time", lambda: clock[0])
    for i in range(400):
        clock[0] += 1
        cache = cs.Cache() if i % 100 == 0 else cache
        cache.get("claude:first")
        cache.put("claude:first" if i == 0 else f"claude:{i}", {"offset": i})
        cache.put(f"meta:{i}", {"cwd": "/x"})
        if i % 100 == 99:
            cache.save()
    kinds = [key.partition(":")[0] for key in cs.Cache().files]
    assert kinds.count("claude") == 128 and kinds.count("meta") == 256
    assert "claude:first" in cs.Cache().files and "claude:399" in cs.Cache().files


def test_parallel_status_calls_keep_each_others_cache(env):
    """The mod runs the batch and the account profiles at the same time."""
    batch, profile = cs.Cache(), cs.Cache()
    batch.put("claude:/a", {"inode": 1, "offset": 10})
    batch.put("claude:/b", {"inode": 2, "offset": 90})
    profile.put("limits:/r", {"stamp": 1})
    profile.put("claude:/b", {"inode": 2, "offset": 50})  # behind
    batch.save()
    profile.save()
    files = cs.Cache().files
    assert set(files) == {"claude:/a", "claude:/b", "limits:/r"}
    assert files["claude:/b"]["offset"] == 90
    late = cs.Cache()
    late.put("claude:/b", {"inode": 3, "offset": 5})  # a new file is right even when shorter
    late.save()
    assert cs.Cache().files["claude:/b"] == {**cs.Cache().files["claude:/b"], "inode": 3, "offset": 5}


def test_a_shortened_file_replaces_its_cached_state(env, bytes_read):
    """Rewritten in place, a transcript or rollout is parsed again once, not at every refresh."""
    tr = _jsonl(env["tmp"] / "t.jsonl", [_assistant(f"m{i}") for i in range(200)])
    _codex_term(env)
    rollout = _rollout(env["home"], "rollout-c-cut0000001.jsonl", "/work/wt", _iso(NOW_MS / 1000 - 599),
                       [_turn(model="long")] * 200)

    def refresh():
        cache = cs.Cache()
        ids = cs.parse_transcript(str(tr), cache)["last_id"], cs.read_rollout_tail(str(rollout), cache)["turn_context"]["model"]
        cache.save()
        return ids
    assert refresh() == ("m199", "long")
    _jsonl(tr, [_assistant(f"n{i}") for i in range(100)])
    rollout.write_text("".join(rollout.read_text().splitlines(True)[:1]) + (json.dumps(_turn(model="short")) + "\n") * 90)
    assert refresh() == ("n99", "short")
    bytes_read()
    assert refresh() == ("n99", "short") and bytes_read() == 0


def test_a_busy_cache_is_skipped_not_waited_for(env):
    import fcntl
    first = cs.Cache()
    first.put("claude:/a", {"offset": 1})
    first.save()
    with open(cs.cache_root() / "status-cache.lock", "w") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        busy = cs.Cache()
        busy.put("claude:/b", {"offset": 1})
        start = time.monotonic()
        busy.save()
        assert time.monotonic() - start < 3
    assert set(cs.Cache().files) == {"claude:/a"}


def test_cache_of_another_version_is_read_and_stays_readable(env):
    """The previous release reads version 1 with a `files` object and ignores the rest."""
    path = env["cache"] / "director/status-cache.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"v": 1, "files": {"claude:/old": {"offset": 3, "used": 1}, "broken": 4}}))
    cache = cs.Cache()
    assert cache.get("claude:/old")["offset"] == 3 and cache.get("broken") == {}
    cache.put("rollout:/r", {"offset": 1})
    cache.save()
    data = json.loads(path.read_text())
    assert data["v"] == 1 and data["files"]["claude:/old"]["offset"] == 3
    assert all(isinstance(entry.get("used"), (int, float)) for entry in data["files"].values())


# ---------------------------------------------------------------- account defaults


@pytest.mark.parametrize("engine, filename", [("claude", "settings.json"), ("codex", "config.toml")])
def test_defaults_unknown_and_read_only(env, engine, filename):
    folder = env["home"] / f".{engine}"
    folder.mkdir()
    (folder / filename).write_bytes(b"\xffbroken")
    out = _run_status("defaults", "--engine", engine, "--json")
    assert out == {"engine": engine, "account": {"dir": os.path.realpath(folder), "default": True, "label": "default"},
                   "model": None, "model_label": None, "effort": None, "source": {"model": "unknown", "effort": "unknown"}}
    assert not env["cache"].exists()
    assert list(folder.iterdir()) == [folder / filename]


def test_claude_defaults_account_and_environment(env, monkeypatch):
    folder = env["home"] / ".claude-work"
    folder.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(folder))
    monkeypatch.setenv("ANTHROPIC_MODEL", "claude-sonnet-4-5")
    (folder / "settings.json").write_text(json.dumps({
        "model": "claude-opus-5-5[1m]", "effortLevel": "medium",
        "modelSettings": {"claude-opus-5-5": {"effortLevel": "high"}},
    }))
    out = _run_status("defaults", "--engine", "claude")
    assert out["account"]["dir"] == os.path.realpath(folder)
    assert (out["model"], out["model_label"], out["effort"]) == ("claude-opus-5-5[1m]", "Opus 5.5 (1M)", "high")
    assert out["source"] == {"model": "settings", "effort": "settings"}
    out = _run_status("defaults", "--engine", "claude", "--account", "default")
    assert out["account"]["default"] and out["model_label"] == "Sonnet 4.5"
    assert out["source"] == {"model": "settings", "effort": "unknown"}
    _claude_term(env)
    assert _run_status("t1")["t1"]["model_default"] is None  # status reader's environment is unrelated


def test_claude_defaults_alias_and_live_override(env):
    folder = env["home"] / ".claude"
    tr = _jsonl(folder / "projects" / "-work" / "old.jsonl", [_assistant("old", effort="max")])
    (folder / "settings.json").write_text(json.dumps({
        "model": "opus", "effortLevel": "xhigh", "modelSettings": {"claude-opus-5-5": {"effortLevel": "high"}},
    }))
    out = _run_status("defaults", "--engine", "claude")
    assert (out["model"], out["model_label"], out["effort"]) == ("opus", "Opus 5.5", "high")
    _claude_term(env, argv=["claude"])
    st = _run_status("t1")["t1"]
    assert st["model_default"] == st["model_label"] == "Opus 5.5" and st["effort"] == "high"
    _claude_term(env, argv=["claude", "--model", "sonnet", "--effort", "low"])
    st = _run_status("t1")["t1"]
    assert (st["model_label"], st["model_default"], st["effort"]) == ("Sonnet", "Opus 5.5", "low")
    _jsonl(tr, [_assistant("new", model="claude-sonnet-4-5")])
    out = _run_status("defaults", "--engine", "claude")
    assert (out["model_label"], out["effort"]) == ("Opus", "xhigh")
    project = env["tmp"] / "project"
    (project / ".claude").mkdir(parents=True)
    (project / ".claude/settings.local.json").write_text('{"effortLevel":"low"}')
    _claude_term(env, cwd=str(project), argv=["claude"])
    assert _run_status("t1")["t1"]["effort"] == "low"


def test_claude_defaults_latest_transcript_and_snapshot_by_account(env, monkeypatch):
    monkeypatch.setattr(cs, "TAIL_CHUNK", 49)
    folder = env["home"] / ".claude-work"
    tr = _jsonl(folder / "projects" / "-work" / "a.jsonl", [
        _assistant("old", effort="medium"), _assistant("main", model="claude-sonnet-4-5"),
        {"type": "user", "message": {"content": "<local-command-stdout>Set effort level to max</local-command-stdout>"}},
        _assistant("side", effort="low", sidechain=True), _assistant("fake", model="<synthetic>"),
    ])
    os.utime(tr, (100, 100))
    snaps = env["cache"] / "director" / "claude"
    snaps.mkdir(parents=True)
    data = {"transcript_path": str(tr), "model": {"id": "claude-opus-5-5"}, "effort": {"level": "high"}}
    (snaps / "other.json").write_text(json.dumps({**data, "transcript_path": str(folder) + "-2/tr.jsonl"}))
    args = ("defaults", "--engine", "claude", "--account", "~/.claude-work")
    out = _run_status(*args)
    assert (out["model_label"], out["effort"]) == ("Sonnet 4.5", "max")
    assert out["source"] == {"model": "last_session", "effort": "last_session"}
    (snaps / "ours.json").write_text(json.dumps({"transcript_path": str(tr), "effort": data["effort"]}))
    out = _run_status(*args)
    assert (out["model_label"], out["effort"]) == ("Sonnet 4.5", "high")
    (snaps / "ours.json").write_text(json.dumps(data))
    (folder / "settings.json").write_text('{"effortLevel":"low"}')
    out = _run_status(*args)
    assert (out["model_label"], out["effort"]) == ("Opus 5.5", "low")
    assert out["source"] == {"model": "last_session", "effort": "settings"}
    assert not (snaps.parent / "status-cache.json").exists()


@pytest.mark.parametrize("legacy", [False, True])
def test_codex_defaults_profile_and_live_flags(env, monkeypatch, legacy):
    if legacy:
        monkeypatch.setitem(sys.modules, "tomllib", None)
    folder = env["home"] / ".codex"
    folder.mkdir()
    (folder / "config.toml").write_text("""
model = "gpt-5.4"
model_reasoning_effort = 'medium' # fallback
profile = "work"
[profiles.work]
model = 'gpt-6.3-astra'
[profiles.other]
model_reasoning_effort = "high"
[unrelated]
model = "wrong"
""")
    monkeypatch.setenv("CODEX_HOME", str(env["home"] / "other"))
    assert _run_status("defaults", "--engine", "codex")["model"] is None
    out = _run_status("defaults", "--account", str(folder), "--engine", "codex")
    assert (out["model"], out["model_label"], out["effort"]) == ("gpt-6.3-astra", "GPT-6.3 Astra", "medium")
    assert out["source"] == {"model": "config", "effort": "config"}
    _codex_term(env, argv=["codex", "-p", "other"])
    st = _run_status("t2")["t2"]
    assert st["model_default"] == st["model_label"] == "GPT-5.4" and st["effort"] == "high"
    _codex_term(env, argv=["codex", "-m", "chosen", "-c", 'model_reasoning_effort="low"'])
    st = _run_status("t2")["t2"]
    assert (st["model_label"], st["model_default"], st["effort"]) == ("chosen", "GPT-6.3 Astra", "low")
    _rollout(env["home"], "rollout-live.jsonl", "/work/wt", _iso(time.time()), [_turn("live", "xhigh")])
    st = _run_status("t2")["t2"]
    assert (st["model_label"], st["model_default"], st["effort"]) == ("live", "GPT-6.3 Astra", "xhigh")


def test_codex_defaults_resumed_rollout_and_partial_config(env, monkeypatch):
    folder = env["home"] / ".codex-alt"
    monkeypatch.setenv("CODEX_HOME", str(folder))
    _jsonl(folder / "sessions/2026/12/18/rollout-old.jsonl", [_turn("wrong")])
    tr = _jsonl(folder / "sessions/2026/01/01/rollout-resumed.jsonl", [_turn("first"), _turn("last", "high")])
    os.utime(tr, (time.time() + 10,) * 2)
    empty = _jsonl(folder / "sessions/2026/12/19/rollout-empty.jsonl", [{"type": "session_meta"}])
    os.utime(empty, (time.time() + 20,) * 2)
    args = ("defaults", "--engine", "codex", "--json")
    out = _run_status(*args)
    assert out["account"]["dir"] == os.path.realpath(folder)
    assert (out["model"], out["effort"]) == ("last", "high")
    assert out["source"] == {"model": "last_session", "effort": "last_session"}
    (folder / "config.toml").write_text('model = "chosen"')
    out = _run_status(*args)
    assert (out["model"], out["effort"]) == ("chosen", "high")
    assert out["source"] == {"model": "config", "effort": "last_session"}
    assert not env["cache"].exists()


def test_a_session_that_knows_its_effort_never_scans_the_history(env, monkeypatch):
    config = env["home"] / ".claude"
    config.mkdir()
    (config / "settings.json").write_text('{"model": "claude-opus-5-5"}')
    (env["home"] / ".codex").mkdir()
    (env["home"] / ".codex/config.toml").write_text('model = "gpt-6.3-astra"')
    _claude_term(env, argv=["claude", "--effort", "high"])
    _codex_term(env, argv=["codex", "-c", "model_reasoning_effort=low"])
    monkeypatch.setattr(cs, "_last_session", cs.lru_cache(lambda *a: pytest.fail("every transcript scanned for a known effort")))
    out = _run_status("t1", "t2")
    assert [(st["effort"], st["model_default"]) for st in out.values()] == [("high", "Opus 5.5"), ("low", "GPT-6.3 Astra")]


def test_defaults_fallback_is_not_a_live_session(env):
    _claude_term(env)
    _codex_term(env)
    _jsonl(env["home"] / ".claude/projects/elsewhere/old.jsonl", [_assistant("old", effort="high")])
    _rollout(env["home"], "rollout-old.jsonl", "/elsewhere", _iso(time.time()), [_turn()])
    batch = _run_status("t1", "t2")
    for addr, label, level in (("t1", "Opus 5.5", "high"), ("t2", "GPT-6.3 Astra", "low")):
        st = batch[addr]
        assert st["model_label"] == st["model_default"] == label and st["effort"] == level
        assert st["model"] is None and st["session_id"] is None and st["tokens"] is None


# ---------------------------------------------------------------- Antigravity CLI (agy)

AGY_USAGE = {"status": "SUCCESS", "response": "Gemini Models\tWeekly Limit Remaining\t75%\t2030-01-08T10:00:00Z\n",
             "command": {"name": "usage", "data": {"groups": [
                 {"name": "Gemini Models", "buckets": [{"id": "g-weekly", "name": "Weekly Limit Remaining",
                                                        "window": "weekly", "remaining_fraction": 0.75,
                                                        "reset_time": "2030-01-08T10:00:00Z"}]},
                 {"name": "Other Models", "buckets": [{"window": "daily", "remaining_fraction": "0.1",
                                                       "reset_time": "2030-01-02T10:00:00Z"},
                                                      {"window": "weekly", "remaining_fraction": None}]}]}}}
AGY_MODELS = "Fetching available models...\nmodel-a-high\tModel A (High)\nmodel-a-low\tModel A (Low)\n"


def _agy_home(env, settings=None, log=""):
    home = env["home"] / ".gemini" / "antigravity-cli"
    (home / "log").mkdir(parents=True)
    if settings is not None:
        (home / "settings.json").write_text(json.dumps(settings))
    if log:
        (home / "log" / "cli-20300101_100000.log").write_text(log)
    return home


def _fake_agy(env, monkeypatch, outputs):
    """agy on PATH answers from outputs ({subcommand: stdout}); every call is recorded."""
    calls = []
    monkeypatch.setattr(cs, "agy_command", lambda: ["agy"])

    def run(argv, **kw):
        calls.append(argv)
        out = outputs.get(argv[1])
        return subprocess.CompletedProcess(argv, 0 if out is not None else 1, out or "", "")
    monkeypatch.setattr(cs.subprocess, "run", run)
    return calls


def test_agy_usage_json_and_text():
    limits = cs.parse_agy_usage(AGY_USAGE)
    assert limits == [{"label": "day", "percent": 90.0, "resets_at": 1893578400, "group": "Other Models"},
                      {"label": "week", "percent": 25.0, "resets_at": 1894096800, "group": "Gemini Models"}]
    assert cs.parse_agy_usage_text(AGY_USAGE["response"]) == [
        {"label": "week", "percent": 25.0, "resets_at": 1894096800, "group": "Gemini Models"}]
    assert cs.parse_agy_usage({"command": {"data": {"groups": "x"}}}) is None
    assert cs.parse_agy_usage_text("garbage\nA\tB\tnope") is None


def test_agy_limits_refresh_in_the_background(env, monkeypatch):
    """A stale cache starts one detached refresh and returns at once; the refresh caches the limits."""
    monkeypatch.setenv("DIRECTOR_JOB", "first")
    started = []
    monkeypatch.setattr(cs, "agy_command", lambda: ["agy"])
    monkeypatch.setattr(cs.subprocess, "Popen", lambda argv, **kw: started.append((argv, kw)))
    assert _run_status("--profile", "agy")["limits"] is None
    assert len(started) == 1 and started[0][0][-1] == "_agy-usage" and started[0][1]["start_new_session"]
    assert started[0][1]["env"]["DIRECTOR_SHARED"] == "1" and "DIRECTOR_JOB" not in started[0][1]["env"]
    assert _run_status("--profile", "agy")["limits"] is None and len(started) == 1  # still refreshing
    calls = _fake_agy(env, monkeypatch, {"usage": json.dumps(AGY_USAGE)})
    assert cs.main(["_agy-usage"]) == 0
    assert calls == [["agy", "usage", "--json"]]
    out = _run_status("--profile", "agy", "--account", "/ignored")
    assert out["engine"] == "agy" and out["limits"][1]["label"] == "week" and len(started) == 1
    assert out["account"] == {"dir": str(env["home"] / ".gemini/antigravity-cli"), "label": "default", "default": True}
    # A failed refresh keeps the last limits.
    _fake_agy(env, monkeypatch, {})
    cs.refresh_agy_usage()
    assert _run_status("--profile", "agy")["limits"][1]["percent"] == 25.0


def test_agy_discards_future_usage_even_if_the_refresh_fails(env, monkeypatch):
    started = []
    _fake_agy(env, monkeypatch, {})
    monkeypatch.setattr(cs.subprocess, "Popen", lambda *a, **k: started.append(1))
    ahead = time.time() + 3600
    cs._write_cache("agy-usage.json", {"at": ahead, "refresh_at": ahead, "limits": cs.parse_agy_usage(AGY_USAGE)})
    assert _profile("agy") == (None, None) and len(started) == 1
    cs.refresh_agy_usage()
    assert _profile("agy") == (None, None) and len(started) == 1
    cs._write_cache("agy-usage.json", {"refresh_at": ahead})
    assert _profile("agy") == (None, None) and len(started) == 2


def test_agy_limits_without_agy_never_spawn(env, monkeypatch):
    monkeypatch.setattr(cs, "agy_command", lambda: None)
    monkeypatch.setattr(cs.subprocess, "Popen", lambda *a, **k: pytest.fail("agy is not installed"))
    assert _run_status("--profile", "agy")["limits"] is None


def test_a_missing_agy_is_not_looked_for_at_every_call(env, monkeypatch):
    asked = []
    monkeypatch.setattr(cs, "agy_command", lambda: asked.append(1))  # can start `mise which agy`
    for _ in range(3):
        assert _run_status("--profile", "agy")["limits"] is None
    assert len(asked) == 1


def test_agy_models_cached_a_day(env, monkeypatch):
    calls = _fake_agy(env, monkeypatch, {"models": AGY_MODELS})
    want = [{"id": "model-a-high", "label": "Model A (High)"}, {"id": "model-a-low", "label": "Model A (Low)"}]
    assert _run_status("models", "--engine", "agy") == want
    assert _run_status("models", "--engine", "agy", "--json") == want and len(calls) == 1
    _fake_agy(env, monkeypatch, {})
    assert _run_status("models", "--engine", "agy", "--refresh") == want  # a failure keeps the cache


MISE_BIN = cs.mise_bin


def _exe(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    path.chmod(0o755)
    return str(path)


def test_agy_command_from_env_and_config(env, monkeypatch):
    on_path: dict = {}
    monkeypatch.setattr(shutil, "which", lambda name: on_path.get(name))
    monkeypatch.setattr(cs, "MISE_HOMES", ())
    monkeypatch.setattr(cs, "mise_bin", MISE_BIN)
    assert cs.agy_command() is None
    folder = env["tmp"] / "herdr/data/director"
    folder.mkdir(parents=True)
    (folder / "config.json").write_text(json.dumps({"agy": "FOO=$HOME/x mise x -- agy --sandbox"}))
    assert cs.agy_command() is None  # mise is nowhere: the launcher cannot run
    on_path["mise"] = "/usr/bin/mise"
    assert cs.agy_command() == ["env", f"FOO={env['home']}/x", "mise", "x", "--", "agy"]
    agy = _exe(env["home"] / "bin/antigravity")
    monkeypatch.setenv("DIRECTOR_AGY", "~/bin/antigravity --flag")
    assert cs.agy_command() == [agy]
    monkeypatch.setenv("DIRECTOR_AGY", "wrapper-without-agy")
    assert cs.agy_command()[:3] == ["env", f"FOO={env['home']}/x", "mise"]  # falls through to config.json


def test_agy_command_without_mise_on_path(env, monkeypatch):
    """Herdr's PATH has neither mise nor its shims: mise runs from its install path, a bare agy is mise-resolved once."""
    monkeypatch.setattr(shutil, "which", lambda name: None)
    mise = _exe(env["home"] / ".local/bin/mise")
    monkeypatch.setattr(cs, "MISE_HOMES", ("~/.local/bin/mise",))
    monkeypatch.setattr(cs, "mise_bin", MISE_BIN)
    folder = env["tmp"] / "herdr/data/director"
    folder.mkdir(parents=True)
    (folder / "config.json").write_text(json.dumps({"agy": "mise x -- agy"}))
    assert cs.agy_command() == [mise, "x", "--", "agy"]
    real = _exe(env["home"] / ".local/share/mise/installs/agy/latest/agy")
    calls = []

    def fake_run(argv, **kw):
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, stdout=f"{real}\n", stderr="")
    monkeypatch.setattr(cs.subprocess, "run", fake_run)
    (folder / "config.json").write_text(json.dumps({"agy": "agy"}))
    assert cs.agy_command() == [real]
    (folder / "config.json").write_text("{}")
    assert cs.agy_command() == [real] and calls == [[mise, "which", "agy"]]  # cached in agy-path.json
    Path(real).unlink()
    monkeypatch.setattr(cs.subprocess, "run", lambda argv, **kw: subprocess.CompletedProcess(argv, 1, "", "no agy"))
    assert cs.agy_command() is None


def test_agy_defaults_settings_log_and_auth(env, monkeypatch):
    """settings.json's model as the CLI resolved it; effort from its label; sign-in from the newest log."""
    monkeypatch.setattr(cs, "agy_command", lambda: None)
    log = ('I0101 auth.go] applyAuthResult: email=user@example.com, authMethod=consumer, quotaProject=\n'
           'I0101 model_resolver.go] model alias "Model Old (High)" resolved to "Model A (High)"\n')
    _agy_home(env, {"model": "Model Old (High)"}, log)
    out = _run_status("defaults", "--engine", "agy", "--account", "/ignored")
    assert out == {"engine": "agy", "account": {"dir": str(env["home"] / ".gemini/antigravity-cli"),
                                                "label": "user@example.com", "default": True},
                   "model": "Model A (High)", "model_label": "Model A (High)", "effort": "high",
                   "source": {"model": "settings", "effort": "settings"},
                   "auth": "Signed in with Google", "auth_method": "consumer"}
    # Once agy models is cached, the id is known.
    _fake_agy(env, monkeypatch, {"models": AGY_MODELS})
    _run_status("models", "--engine", "agy")
    assert _run_status("defaults", "--engine", "agy")["model"] == "model-a-high"


def test_agy_defaults_unknown_method_and_last_session(env):
    log = ('applyAuthResult: email=, authMethod=somethingelse, quotaProject=\n'
           'Propagating selected model override to backend: label="Model B (Low)"\n')
    _agy_home(env, {}, log)
    out = _run_status("defaults", "--engine", "agy")
    assert (out["model_label"], out["effort"], out["source"]["model"]) == ("Model B (Low)", "low", "last_session")
    assert (out["auth"], out["auth_method"], out["account"]["label"]) == (None, "somethingelse", "default")


def test_agy_defaults_nothing_known(env):
    out = _run_status("defaults", "--engine", "agy")
    assert out["model"] is None and out["effort"] is None and out["auth"] is None
    assert out["source"] == {"model": "unknown", "effort": "unknown"}


def test_agy_dev_status_from_flags(env, monkeypatch):
    """Herdr reports the app as antigravity; the label names the engine agy; flags give model, effort and mode."""
    monkeypatch.setattr(cs, "agy_command", lambda: None)
    _agy_home(env, {"model": "Model A (High)"})
    env["terms"]["t5"] = {"address": "t5", "cwd": "/work/app", "created_ms": NOW_MS, "pid": 50,
                          "labels": {"director.engine": "agy"}, "status": {"app": "antigravity", "state": "done"}}
    env["procs"][50] = [(50, ["python3", "director-dev", "_feed", "agy"]),
                        (51, ["/opt/agy", "--dangerously-skip-permissions", "--model", "model-a-low",
                              "--effort", "low", "--settings", "{}"])]
    st = _run_status("t5")["t5"]
    assert (st["engine"], st["engine_name"], st["state"]) == ("agy", "Antigravity", "done")
    assert (st["model"], st["model_label"], st["effort"], st["mode"]) == ("model-a-low", "model-a-low", "low", "yolo")
    assert st["account"]["default"] and st["limits"] is None
    env["procs"][50] = [(51, ["/opt/antigravity", "--settings", "{}"])]
    del env["terms"]["t5"]["labels"]["director.engine"]
    st = _run_status("t5")["t5"]
    assert (st["engine"], st["model"], st["model_default"], st["effort"], st["mode"]) == (
        "agy", None, "Model A (High)", "high", "safe")
    assert cs.detect_engine({}, [(1, ["/usr/local/bin/agy"])]) == "agy"


def test_codex_catalog_scope_levels_and_rollout(env, monkeypatch):
    folder, other = env["home"] / ".codex", env["tmp"] / "other"
    folder.mkdir()
    other.mkdir()
    monkeypatch.setenv("CODEX_HOME", str(other))
    monkeypatch.setattr(cs, "_codex_identity", lambda *_: pytest.fail("unexpected identity lookup"))
    (other / "models_cache.json").write_text('{"models":[{"slug":"other","visibility":"list"}]}')
    cache = folder / "models_cache.json"
    cache.write_text(json.dumps({"models": [None, {"visibility": "hide", "slug": "hidden"},
        {"slug": "new", "display_name": "New Model", "visibility": "list", "context_window": 450000,
         "default_reasoning_level": "deep-v2", "supported_reasoning_levels": [
            {"effort": "deep-v2"}, {"effort": "persistent"}, {}, {"effort": "deep-v2"}]},
        {"visibility": "list", "slug": "tiny", "supported_reasoning_levels": []}]}))
    args = ("models", "--engine", "codex")
    assert _run_status(*args) == [{"id": "other", "label": "other"}]
    assert _run_status(*args, "--account", str(other / "missing")) == []
    data = _run_status(*args, "--account", "default", "--details")
    assert data["models"] == [
        {"id": "new", "label": "New Model", "window": 450000, "default_effort": "deep-v2",
         "efforts": ["deep-v2", "persistent"]},
        {"id": "tiny", "label": "tiny", "efforts": []}]
    (folder / "config.toml").write_text('model = "new"\nmodel_reasoning_effort = "deep-v2"')
    assert _run_status("defaults", "--engine", "codex", "--no-identity", "--account", "default")["model_label"] == "New Model"
    monkeypatch.setattr(cs, "account_of", lambda *_: {})
    _codex_term(env)
    _rollout(env["home"], "rollout-a-new0000001.jsonl", "/work/wt", _iso(time.time()),
             [_turn(model="new"), _token_count(1, 0, 1, 4500, window=None)])
    st = _run_status("t2")["t2"]
    assert st["model_label"] == "New Model" and st["context"]["percent"] == 1
    cache.write_text('{"models":42}')
    assert _run_status(*args, "--account", "default", "--details")["source"] == "fallback"
    cache.unlink()
    cache.symlink_to(other / "models_cache.json")
    assert _run_status(*args, "--account", "default") == []


def test_claude_catalog_newest_picker_companion_and_split_account(env, monkeypatch):
    folder = env["home"] / ".claude"
    catalog = folder / "cache/model-catalog"
    catalog.mkdir(parents=True)
    (env["home"] / ".claude.json").write_text(json.dumps({"additionalModelOptionsCache": [
        {"value": "custom", "label": "Custom"}, {"value": "new"}, 42]}))
    (folder / "settings.json").write_text('{"model":"opus"}')
    config = {"provider_alias_targets": {"opus": {"default": "new"}, "future": {"default": "new"}},
              "settings_vocabulary": {"effort_level": {"extra": 2, "short": 1}},
              "models": [{"id": "new", "name": "Fresh", "runtime": {"max_input_tokens": 400000,
                          "effort_levels": ["short"], "default_effort": "short"}}, {"id": "old"}]}
    for i, (stamp, data) in enumerate([(10, {"models": [{"id": "removed"}]}), (20, config),
                                      (20, {"models": [{"id": "new"}, None, {"id": []}]}), (30, {})]):
        path = catalog / f"{i}.json"
        path.write_text(json.dumps({"fetchedAt": stamp, "catalog": {"config": data}}))
        os.utime(path, (i + 1, i + 1))
    (catalog / "broken.json").write_text("{")
    args = ("models", "--engine", "claude", "--details")
    other = env["tmp"] / "profile"
    other.mkdir()
    (other / ".claude.json").write_text('{"additionalModelOptionsCache":[{"value":"local"}]}')
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(other))
    fallback = _run_status(*args)
    assert fallback["source"] == "fallback"
    assert [r["id"] for r in fallback["models"]] == ["opus", "sonnet", "haiku", "fable", "local"]
    data = _run_status(*args, "--account", "default")
    assert data["efforts"] == ["short", "extra"]
    rows = {r["id"]: r for r in data["models"]}
    assert list(rows) == ["opus", "future", "new", "custom"]
    assert rows["custom"]["label"] == "Custom"
    assert rows["opus"] == {"id": "opus", "target": "new", "label": "Fresh", "efforts": ["short"],
                            "default_effort": "short", "window": 400000}
    assert _run_status("defaults", "--engine", "claude", "--account", "default")["model_label"] == "Fresh"
    _claude_term(env, argv=["claude", "--model", "opus"])
    snapshots = env["cache"] / "director/claude"
    snapshots.mkdir(parents=True)
    (snapshots / "t1.json").write_text(json.dumps({"saved_at": time.time(),
        "context_window": {"current_usage": {"input_tokens": 4000}},
        "rate_limits": {"seven_day_future": {"used_percentage": 12}}}))
    st = _run_status("t1")["t1"]
    assert st["model_label"] == "Fresh" and st["context"]["percent"] == 1
    assert st["limits"][0]["label"] == "week future"


def test_agy_details_refresh_help_and_stale_cache(env, monkeypatch):
    calls = _fake_agy(env, monkeypatch, {"models": "next\tNext (Extra)\n",
                                       "--help": "  --effort   Reasoning effort (none|extra)"})
    args = ("models", "--engine", "agy", "--refresh", "--details")
    data = _run_status(*args)
    assert data["efforts"] == ["none", "extra"] and data["source"] == "agy"
    assert cs._agy_effort_of("Next (Extra)") == "extra"
    assert _run_status(*args) == data
    assert calls == [["agy", "models"], ["agy", "--help"]] * 2
    _fake_agy(env, monkeypatch, {})
    assert _run_status(*args) == {**data, "source": "cached"}


def test_claude_catalog_disables_unsupported_options(env):
    folder = env["home"] / ".claude/cache/model-catalog"
    folder.mkdir(parents=True)
    (folder / "current.json").write_text(json.dumps({"catalog": {"config": {
        "provider_alias_targets": {"small": {"default": "lite"}},
        "models": [{"id": "lite", "thinking": {"type": "none"}, "auto_permission_mode": "unavailable"},
                   {"id": "plus", "thinking": {"effort_options": [{"id": "new-level"}]}}]}}}))
    alias, lite, plus = _run_status("models", "--engine", "claude", "--details")["models"]
    assert alias["auto_unavailable"] and lite["auto_unavailable"]
    assert alias["efforts"] == lite["efforts"] == []
    assert plus["efforts"] == ["new-level"] and "auto_unavailable" not in plus


# ---------------------------------------------------------------- signed out

NOW_S = NOW_MS / 1000
REFUSED = "Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again."


def _said(monkeypatch, code, out="", err=""):
    """What the agent's own status command answers. Every call is recorded."""
    calls = []

    def ask(*args):
        calls.append(args)
        return None if code is None else subprocess.CompletedProcess([], code, out, err)
    monkeypatch.setattr(cs, "_ask_agent", ask)
    return calls


def _profile(engine, *args):
    out = _run_status("--profile", engine, *args)
    return out["account"].get("signed_out"), out["limits"]


def _codex_end(at, error=None):
    error = error and {"message": error, "codex_error_info": "unauthorized"}
    return {"timestamp": _iso(at), "type": "event_msg", "payload": {"type": "task_complete", "error": error}}


def _codex_answer(at, percent=40):
    return {**_token_count(1, 0, 1, 1, primary={"used_percent": percent, "window_minutes": 300, "resets_at": RESET_5H}),
            "timestamp": _iso(at)}


@pytest.mark.parametrize("second", [("second@example.com", "first"), ("you@example.com", "other")])
def test_codex_forgets_another_account_even_if_it_answers_late(env, second):
    home, now = env["home"], time.time()
    auth = home / ".codex/auth.json"

    def sign_in(email, account, age):
        auth.write_text(json.dumps({"tokens": {"id_token": _jwt({"email": email}), "account_id": account}}))
        os.utime(auth, (now - age,) * 2)

    old = _rollout(home, "rollout-old.jsonl", "/work/wt", _iso(now - 300), [_codex_answer(now - 200, 100)], mtime=now - 200)
    _codex_term(env)
    sign_in("you@example.com", "first", 600)
    assert _profile("codex")[1][0]["percent"] == 100
    sign_in(*second, 120)
    assert _run_status("t2")["t2"]["limits"] is None
    assert _profile("codex") == (None, None)
    _rollout(home, "rollout-new.jsonl", "/else", _iso(now - 90), [_codex_answer(now - 60, 2)], mtime=now - 60)
    assert _profile("codex")[1][0]["percent"] == 2
    with old.open("a") as out:
        out.write(json.dumps(_codex_answer(now - 10, 99)) + "\n")
    assert _profile("codex")[1][0]["percent"] == 2
    assert _run_status("t2")["t2"]["limits"] is None


def test_codex_ignores_a_rollout_saved_in_the_future(env):
    now = time.time()
    _codex_term(env)
    _rollout(env["home"], "rollout-fast.jsonl", "/work/wt", _iso(now - 300), [_codex_answer(now - 10)], mtime=now + 3600)
    assert _run_status("t2")["t2"]["limits"] is None
    assert _profile("codex")[1] is None


def test_codex_limits_recover_after_a_clock_correction(env, monkeypatch):
    home, now = env["home"], time.time()
    _codex_term(env)
    _rollout(home, "rollout-fast.jsonl", "/work/wt", _iso(now - 300), [_codex_answer(now + 1700, 20)], mtime=now + 1700)
    with monkeypatch.context() as clock:
        clock.setattr(time, "time", lambda: now + 1800)
        assert _profile("codex")[1][0]["percent"] == 20
    assert _run_status("t2")["t2"]["limits"] is None
    _rollout(home, "rollout-other.jsonl", "/else", _iso(now - 120), [_codex_answer(now + 1600, 30)], mtime=now - 60)
    assert _profile("codex")[1] is None
    _rollout(home, "rollout-now.jsonl", "/else", _iso(now - 90), [_codex_answer(now - 5, 97)], mtime=now - 5)
    assert _profile("codex")[1][0]["percent"] == 97


def test_codex_without_its_sign_in_file_is_signed_out(env, monkeypatch):
    """A file that is gone is a sure sign, without starting Codex. The old percentage is not shown as if it were true."""
    asked = _said(monkeypatch, 0, "Logged in using ChatGPT")
    _rollout(env["home"], "rollout-a.jsonl", "/work/wt", _iso(NOW_S - 300), [_turn(), _codex_answer(NOW_S - 200)])
    command, limits = _profile("codex")
    assert command is None and _windows(limits) == [("5h", 40, RESET_5H)]
    auth = env["home"] / ".codex/auth.json"
    auth.unlink()
    _codex_term(env)
    assert _profile("codex") == ("codex login", None)
    st = _run_status("t2")["t2"]
    assert st["account"]["signed_out"] == "codex login" and st["limits"] is None and not asked
    auth.write_text("{}")
    assert _profile("codex")[0] is None and _profile("codex")[1]


@pytest.mark.parametrize("config, command, answer, want", [
    ('cli_auth_credentials_store = "keyring"', "", (0, "", "Logged in using ChatGPT"), None),
    ('cli_auth_credentials_store = "keyring"', "", (1, "", "Not logged in"), "codex login"),
    ('cli_auth_credentials_store = "auto"', "", (1, "", "Error loading configuration"), None),
    ('cli_auth_credentials_store = "keyring"', "", (None,), None),
    ('model_provider = "ollama"', "", (1, "", "Not logged in"), None),
    ('model_provider = "openai"', "", (None,), "codex login"),
    ("", "codex --oss", (1, "", "Not logged in"), None),
    ("", "env CODEX_API_KEY=x codex", (1, "", "Not logged in"), None),
    ("", "mise x -- codex", (None,), "codex login"),
])
def test_codex_that_signs_in_another_way_is_not_signed_out(env, monkeypatch, config, command, answer, want):
    home = env["home"] / ".codex"
    home.mkdir()
    (home / "config.toml").write_text(config + "\n")
    folder = env["tmp"] / "herdr/data/director"
    folder.mkdir(parents=True)
    (folder / "config.json").write_text(json.dumps({"rules": [{"prefix": "/work", "codex": command}]}))
    _said(monkeypatch, *answer)
    assert _profile("codex")[0] == want


def test_codex_never_used_here_is_asked(env, monkeypatch):
    """No folder: it may not even be installed."""
    assert _profile("codex")[0] is None
    _said(monkeypatch, 1, "", "WARNING: x\nNot logged in")
    assert _profile("codex")[0] == "codex login"


def test_codex_refused_sign_in(env, monkeypatch):
    """The refusal of the last turn counts until the user signs in, or until a later turn gets an answer."""
    auth = env["home"] / ".codex/auth.json"
    _rollout(env["home"], "rollout-good.jsonl", "/work/wt", _iso(NOW_S - 900), [_turn(), _codex_answer(NOW_S - 800)], mtime=NOW_S - 800)
    assert _profile("codex")[0] is None
    bad = _rollout(env["home"], "rollout-bad.jsonl", "/work/wt", _iso(NOW_S - 100), [_turn(), _codex_end(NOW_S - 90, REFUSED)], mtime=NOW_S - 90)
    assert _profile("codex") == ("codex login", None)
    assert _profile("codex") == ("codex login", None)  # from the cache
    _codex_term(env)
    assert _run_status("t2")["t2"]["account"]["signed_out"] == "codex login"
    os.utime(auth, (NOW_S - 50, NOW_S - 50))  # signed in again
    assert _profile("codex")[0] is None and _profile("codex")[1][0]["percent"] == 40
    os.utime(auth, (1, 1))
    assert _profile("codex")[0]
    with bad.open("a") as fh:
        fh.write(json.dumps(_codex_answer(NOW_S - 20, 41)) + "\n")
    os.utime(bad, (NOW_S - 20, NOW_S - 20))
    assert _profile("codex")[0] is None and _profile("codex")[1][0]["percent"] == 41


@pytest.mark.parametrize("entry", [
    _codex_end(NOW_S - 90),
    {"timestamp": _iso(NOW_S - 90), "type": "event_msg", "payload": {"type": "task_complete", "error": {
        "message": "stream disconnected before completion", "codex_error_info": {"response_stream_disconnected": {}}}}},
    {"timestamp": _iso(NOW_S - 90), "type": "event_msg", "payload": {"type": "task_complete", "error": {
        "message": "usage limit", "codex_error_info": "usage_limit_exceeded"}}},
    {"timestamp": _iso(NOW_S - 90), "type": "response_item", "payload": {"type": "message", "text": REFUSED + "unauthorized"}},
])
def test_codex_other_failures_are_not_a_sign_out(env, entry):
    """No network, a limit, or a text that only quotes the message."""
    _rollout(env["home"], "rollout-a.jsonl", "/work/wt", _iso(NOW_S - 100), [_turn(), entry])
    assert _profile("codex")[0] is None


def test_codex_refusal_of_another_provider(env):
    path = _rollout(env["home"], "rollout-a.jsonl", "/work/wt", _iso(NOW_S - 100), [_turn(), _codex_end(NOW_S - 90, "401 Unauthorized")])
    lines = path.read_text().splitlines()
    meta = json.loads(lines[0])
    meta["payload"]["model_provider"] = "my-proxy"
    path.write_text("\n".join([json.dumps(meta), *lines[1:]]) + "\n")
    assert _profile("codex")[0] is None


def test_each_codex_account_has_its_own_state(env):
    _rollout(env["home"], "rollout-a.jsonl", "/work/wt", _iso(NOW_S - 300), [_turn(), _codex_answer(NOW_S - 200)])
    work = env["home"] / ".codex work"
    (work / "sessions").mkdir(parents=True)
    assert _profile("codex", "--account", str(work))[0] == f"CODEX_HOME='{work}' codex login"
    assert _profile("codex")[0] is None
    plain = env["home"] / ".codex-work"
    plain.mkdir()
    assert _profile("codex", "--account", str(plain))[0] == "CODEX_HOME=~/.codex-work codex login"


def _claude_sign_in(env, name=".claude", at=None, **oauth):
    folder = env["home"] / name
    folder.mkdir(exist_ok=True)
    path = folder / ".credentials.json"
    path.write_text(json.dumps({"mcpOAuth": {}, "claudeAiOauth": {
        "accessToken": "secret-a", "refreshToken": "secret-r", "expiresAt": NOW_MS - 1000,
        "refreshTokenExpiresAt": NOW_MS + 86_400_000, **oauth}}))
    if at:
        os.utime(path, (at, at))
    return path


OUT = (1, json.dumps({"loggedIn": False, "authMethod": "none"}))
IN = (0, json.dumps({"loggedIn": True, "authMethod": "claude.ai"}))
KEY = (0, json.dumps({"loggedIn": True, "authMethod": "api_key"}))


def test_claude_signed_in_starts_nothing(env, monkeypatch):
    """An access token that has run out is renewed by Claude Code: not a sign out."""
    asked = _said(monkeypatch, *OUT)
    _claude_sign_in(env)
    assert _profile("claude")[0] is None and not asked


@pytest.mark.parametrize("answer, want", [(OUT, "claude auth login"), (IN, None), (KEY, None), ((None,), None), ((1, "error: x"), None),
                                          ((1, "[]"), None)])
def test_claude_without_its_sign_in(env, monkeypatch, answer, want):
    """The file can be missing for another reason (the keychain of a Mac, a key): Claude Code itself decides."""
    (env["home"] / ".claude").mkdir()
    asked = _said(monkeypatch, *answer)
    assert _profile("claude") == (want, None)
    assert asked == [("claude", os.path.realpath(env["home"] / ".claude"), "auth", "status")]
    _claude_sign_in(env)
    assert _profile("claude")[0] is None and len(asked) == 1


def test_claude_signed_in_without_a_file_is_not_asked_at_every_look(env, monkeypatch):
    (env["home"] / ".claude").mkdir()
    asked = _said(monkeypatch, *IN)
    assert [_profile("claude")[0] for _ in range(3)] == [None] * 3 and len(asked) == 1
    clock = time.time()
    monkeypatch.setattr(cs.time, "time", lambda: clock + cs.SIGNED_IN_S + 1)
    _said(monkeypatch, *OUT)
    assert _profile("claude")[0] == "claude auth login"
    _said(monkeypatch, *IN)
    assert _profile("claude")[0] is None  # at the next look


@pytest.mark.parametrize("answer, want", [(IN, "claude auth login"), (KEY, None), ((None,), None)])
def test_claude_sign_in_that_ran_out(env, monkeypatch, answer, want):
    _claude_sign_in(env, refreshTokenExpiresAt=NOW_MS - 500)
    _said(monkeypatch, *answer)
    assert _profile("claude")[0] == want


def _claude_error(at, text="Login expired · Please run /login"):
    return {"type": "assistant", "timestamp": _iso(at), "isApiErrorMessage": True, "error": "authentication_failed",
            "message": {"id": "e", "model": "<synthetic>", "content": [{"type": "text", "text": text}]}}


def _claude_talk(env, *entries):
    path = _jsonl(env["home"] / ".claude/projects/-work-app/s1.jsonl", entries)
    snap = env["cache"] / "director/claude/t1.json"
    snap.parent.mkdir(parents=True, exist_ok=True)
    snap.write_text(json.dumps({"session_id": "s1", "transcript_path": str(path), "saved_at": time.time()}))
    _claude_term(env)
    return path


def test_claude_refused_sign_in(env, monkeypatch):
    path = _claude_sign_in(env, at=NOW_S - 1000)
    asked = _said(monkeypatch, *IN)
    talk = _claude_talk(env, {**_assistant("m1"), "timestamp": _iso(NOW_S - 200)}, _claude_error(NOW_S - 100))
    assert _run_status("t1")["t1"]["account"]["signed_out"] == "claude auth login"
    assert _profile("claude")[0] == "claude auth login"  # what a dev of this account would meet
    os.utime(path, (NOW_S - 50, NOW_S - 50))
    asked.clear()
    assert _profile("claude")[0] is None and "signed_out" not in _run_status("t1")["t1"]["account"] and not asked
    os.utime(path, (NOW_S - 1000, NOW_S - 1000))
    with talk.open("a") as fh:
        fh.write(json.dumps({**_assistant("m2"), "timestamp": _iso(NOW_S - 10)}) + "\n")
    assert "signed_out" not in _run_status("t1")["t1"]["account"] and _profile("claude")[0] is None
    assert "secret" not in (env["cache"] / "director/status-cache.json").read_text()


@pytest.mark.parametrize("text", ["API Error: Unable to connect to API (ENOTFOUND)", "API Error: 529 Overloaded", "Prompt is too long"])
def test_claude_other_failures_are_not_a_sign_out(env, monkeypatch, text):
    _claude_sign_in(env, at=NOW_S - 1000)
    _said(monkeypatch, *OUT)
    _claude_talk(env, _claude_error(NOW_S - 100, text))
    assert "signed_out" not in _run_status("t1")["t1"]["account"]


@pytest.mark.parametrize("own", ["1", None])
def test_a_session_with_its_own_key_is_not_signed_out(env, monkeypatch, own):
    """A key set in the lead's shell. Unknown (None) says nothing either."""
    (env["home"] / ".claude").mkdir()
    _said(monkeypatch, *OUT)
    _claude_term(env)
    assert _run_status("t1")["t1"]["account"]["signed_out"]
    monkeypatch.setattr(cs, "_proc_env", lambda pid, key: str(env["home"]) if key == "HOME" else own if key == cs.OWN_SIGN_IN else "")
    assert "signed_out" not in _run_status("t1")["t1"]["account"]


def _env_once_started(pid):
    """/proc shows no environment for the first instant of a program."""
    until = time.time() + 5
    while (value := cs._proc_env(pid, cs.OWN_SIGN_IN)) is None and time.time() < until:
        time.sleep(0.01)
    return value


@pytest.mark.skipif(not cs.HAS_PROC, reason="/proc")
def test_own_sign_in_is_seen_but_never_kept():
    with subprocess.Popen(["sleep", "30"], env={"PATH": os.environ["PATH"], "ANTHROPIC_API_KEY": "secret"}) as proc:
        try:
            assert _env_once_started(proc.pid) == "1"
        finally:
            proc.kill()
    with subprocess.Popen(["sleep", "30"], env={"PATH": os.environ["PATH"], "ANTHROPIC_MODEL": "x", "CODEX_API_KEY": ""}) as proc:
        try:
            assert _env_once_started(proc.pid) == ""
        finally:
            proc.kill()


def test_asking_an_agent(env, monkeypatch, tmp_path):
    """The account's folder is given, the default one is not: naming it changes where Claude Code reads. A slow agent is unknown."""
    monkeypatch.undo()
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CODEX_HOME", "/elsewhere")
    agent = tmp_path / "bin/codex"
    agent.parent.mkdir()
    agent.write_text('#!/bin/sh\necho "$* [${CODEX_HOME-unset}]"\n')
    agent.chmod(0o700)
    monkeypatch.setenv("PATH", f"{agent.parent}:{os.environ['PATH']}")
    assert cs._ask_agent("codex", "/work", "login", "status").stdout == "login status [/work]\n"
    assert cs._ask_agent("codex", os.path.realpath(tmp_path / ".codex"), "login", "status").stdout == "login status [unset]\n"
    agent.write_text("#!/bin/sh\nexec sleep 20\n")
    monkeypatch.setattr(cs, "ASK_TIMEOUT_S", 0.2)
    assert cs._ask_agent("codex", "/work", "login", "status") is None
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setattr(cs, "AGENT_HOMES", ())
    assert cs._ask_agent("codex", "/work", "login", "status") is None


def test_agy_signed_out(env, monkeypatch):
    """The usage call says it. A network cut says something else, and is unknown."""
    says = {}
    monkeypatch.setattr(cs, "agy_command", lambda: ["agy"])
    monkeypatch.setattr(cs.subprocess, "Popen", lambda *a, **k: None)
    monkeypatch.setattr(cs.subprocess, "run", lambda argv, **kw: subprocess.CompletedProcess(argv, *says["now"]))
    good, out = (0, json.dumps(AGY_USAGE), ""), (1, "", "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.")
    for now, want in ((good, None), (out, "agy login"), ((1, "", "Error: dial tcp: no such host"), None), (out, "agy login"), (good, None)):
        says["now"] = now
        cs.refresh_agy_usage()
        signed_out, limits = _profile("agy")
        assert signed_out == want and bool(limits) == (want is None)


def test_agy_signed_out_is_looked_at_sooner(env, monkeypatch):
    started = []
    monkeypatch.setattr(cs, "agy_command", lambda: ["agy"])
    monkeypatch.setattr(cs.subprocess, "Popen", lambda *a, **k: started.append(1))
    path = env["cache"] / "director/agy-usage.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    for signed_out, count in ((False, 0), (True, 1)):
        path.write_text(json.dumps({"at": time.time() - cs.AGY_SIGNED_OUT_TTL - 1, "limits": None, "signed_out": signed_out}))
        _profile("agy")
        assert len(started) == count


def test_macos_says_a_key_is_set_and_never_keeps_it(monkeypatch):
    monkeypatch.setattr(cs, "_ps", lambda *args: "PID TT STAT TIME COMMAND\n 21 s003 S+ 0:02.03 claude HOME=/h ANTHROPIC_API_KEY=secret\n")
    found = cs._ps_environ(21, "claude")
    assert found[cs.OWN_SIGN_IN] == "1" and "secret" not in json.dumps(found)


def test_codex_usage_after_early_reset(env, monkeypatch):
    home, now = env["home"], time.time()
    old = now - 11 * 3600
    _rollout(home, "rollout-before.jsonl", "/work/wt", _iso(old - 1), [_codex_answer(old, 87)], mtime=old)
    _codex_term(env, created_ms=(old - 2) * 1000)
    directory = home / ".codex"
    started = []
    program = env["tmp"] / "codex"
    program.write_text(f"""#!{sys.executable}
import json, os, sys
assert sys.argv[1:] == ["app-server"] and os.environ["CODEX_HOME"] == {str(directory)!r}
assert json.loads(input())["method"] == "initialize"
print(json.dumps(dict(id=1, result={{}})), flush=True)
assert json.loads(input())["method"] == "initialized"
assert json.loads(input())["method"] == "account/rateLimits/read"
print(json.dumps(dict(method="notice")))
window = dict(usedPercent=0, windowDurationMins=300, resetsAt={RESET_5H})
print(json.dumps(dict(id=2, result=dict(accountId="private", rateLimitsByLimitId=dict(codex=dict(primary=window))))), flush=True)
""")
    program.chmod(0o700)
    monkeypatch.setattr(cs, "_agent_program", lambda engine: str(program))
    with monkeypatch.context() as patch:
        patch.setattr(cs.subprocess, "Popen", lambda argv, **kw: started.append((argv, kw)))
        limit = _profile("codex")[1][0]
        assert limit["percent"] == 87 and limit["stale"] and limit["measured_at"] == int(old)
        assert _run_status("t2")["t2"]["limits"] == [limit]
        assert len(started) == 1 and started[0][1]["start_new_session"]
    assert cs.main(started[0][0][2:]) == 0
    for limits in (_profile("codex")[1], _run_status("t2")["t2"]["limits"]):
        assert _windows(limits) == [("5h", 0, RESET_5H)]
        assert not limits[0]["stale"] and limits[0]["measured_at"] >= now
    cache = cs.cache_root() / cs._codex_usage_name(directory)
    assert "private" not in cache.read_text()
    monkeypatch.setattr(cs.subprocess, "Popen", lambda argv, **kw: started.append((argv, kw)))
    _profile("codex", "--refresh")
    assert len(started) == 1
    with monkeypatch.context() as patch:
        patch.setattr(time, "time", lambda: now + 60)
        _profile("codex")
        assert len(started) == 1
        _profile("codex", "--refresh")
        assert len(started) == 2
    (directory / "auth.json").write_text("{}")
    assert _profile("codex")[1][0]["percent"] == 87


def test_codex_usage_timeout_and_error_leave_the_previous_reading(env, monkeypatch):
    home = env["home"] / ".codex"
    home.mkdir()
    program = env["tmp"] / "codex"
    monkeypatch.setattr(cs, "_agent_program", lambda engine: str(program))
    monkeypatch.setattr(cs, "CODEX_USAGE_TIMEOUT_S", 0.1)
    name = cs._codex_usage_name(home)
    old = {"at": time.time() - 600, "stamp": 0, "limits": [{"label": "week", "percent": 95}]}
    cs._write_cache(name, old)
    for command in ("exec sleep 15", "echo invalid", """echo '{"id":1,"error":{}}'"""):
        program.write_text("#!/bin/sh\n" + command + "\n")
        program.chmod(0o700)
        start = time.monotonic()
        cs.refresh_codex_usage(home)
        assert time.monotonic() - start < 3
        assert cs._read_json(cs.cache_root() / name) == old


def test_claude_age_uses_the_answer_of_each_window_not_a_snapshot_rewrite(env, monkeypatch):
    config, now = env["home"] / ".claude", int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    _limits_snapshot(env, "old", config, response_s=300, seven_day=(87, RESET_WEEK))
    _limits_snapshot(env, "new", config, response_s=299, five_hour=(2, RESET_5H))
    five, week = _profile("claude", "--refresh")[1]
    assert not five["show_age"] and not five["stale"] and five["measured_at"] == now - 299
    assert week["show_age"] and not week["stale"] and week["measured_at"] == now - 300
    _limits_snapshot(env, "new", config, response_s=10, seven_day=(0, RESET_WEEK))
    assert _profile("claude")[1][1]["percent"] == 0
    assert not _profile("claude")[1][1]["stale"]


def test_agy_failed_refresh_does_not_make_old_limits_current(env, monkeypatch):
    now = time.time()
    _fake_agy(env, monkeypatch, {"usage": json.dumps(AGY_USAGE)})
    cs.refresh_agy_usage()
    first = _profile("agy")[1][0]
    assert not first["stale"]
    _fake_agy(env, monkeypatch, {})
    monkeypatch.setattr(time, "time", lambda: now + 660)
    cs.refresh_agy_usage()
    latest = _profile("agy")[1][0]
    assert latest["show_age"] and not latest["stale"] and latest["measured_at"] == first["measured_at"]
    started = []
    monkeypatch.setattr(cs.subprocess, "Popen", lambda *a, **k: started.append(1))
    monkeypatch.setattr(time, "time", lambda: now + 700)
    assert _profile("agy")[1][0] == latest and not started
    assert _profile("agy", "--refresh")[1][0] == latest and len(started) == 1


def test_codex_usage_cache_is_per_folder_and_newer_session_wins(env, monkeypatch):
    first, other = env["home"] / ".codex", env["tmp"] / "work account"
    now = time.time()
    for path in (first, other):
        path.mkdir()
        (path / "auth.json").write_text("{}")
    monkeypatch.setattr(cs, "_agent_program", lambda engine: "codex")
    started = []
    monkeypatch.setattr(cs.subprocess, "Popen", lambda argv, **kw: started.append(argv[2:]))
    for path in (first, other):
        assert _profile("codex", "--account", str(path))[1] is None
        assert started[-1] == ["_codex-usage", str(path.resolve())]
    assert len(started) == 2
    monkeypatch.setattr(cs, "_codex_read", lambda program, path: [{"label": "week", "percent": 2}])
    cs.main(started[1])
    assert _profile("codex", "--account", str(other))[1][0]["percent"] == 2
    assert _profile("codex")[1] is None
    cs.main(started[0])
    with monkeypatch.context() as patch:
        patch.setattr(time, "time", lambda: now + 60)
        _rollout(env["home"], "rollout-after.jsonl", "/work/wt", _iso(now), [_codex_answer(now + 30, 7)], mtime=now + 30)
        assert _profile("codex")[1][0]["percent"] == 7
    assert len(started) == 2


def test_claude_remembers_new_measurement_even_when_the_percent_is_unchanged(env):
    config = env["home"] / ".claude"
    _limits_snapshot(env, "t1", config, response_s=600, seven_day=(20, RESET_WEEK))
    assert _profile("claude")[1][0]["show_age"]
    _limits_snapshot(env, "t1", config, response_s=60, seven_day=(20, RESET_WEEK))
    current = _profile("claude")[1][0]
    assert not current["show_age"]
    _limits_snapshot(env, "t1", config, response_s=10, five_hour=(2, RESET_5H))
    assert _profile("claude")[1][1] == current


@pytest.mark.parametrize("age,stale", [(600, False), (6 * 3600 - 1, False), (6 * 3600, True), (7 * 3600, True)])
def test_age_and_warning_cutoffs_are_independent(env, monkeypatch, age, stale):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    _limits_snapshot(env, "t1", env["home"] / ".claude", response_s=age,
                     five_hour=(100, now), seven_day=(98, RESET_WEEK))
    five, week = _profile("claude")[1]
    assert week["show_age"] and week["stale"] is stale and week["percent"] == 98
    assert five["show_age"] and not five["stale"] and five["percent"] == 0 and five["resets_at"] is None
