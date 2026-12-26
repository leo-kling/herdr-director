"""Only temporary accounts and project metadata. Never consult a default account."""
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

READER = Path(__file__).parents[1] / "mods/director/brief.py"
HIDDEN = "Hidden: it may contain a credential."


def brief(root, engine="claude", sid="test"):
    session = {"account": {"dir": str(root / "account")}, "engine": engine, "session_id": sid}
    proc = subprocess.run([sys.executable, "-I", str(READER), str(root), str(root), json.dumps(session)],
                          capture_output=True, check=True, timeout=5)
    return json.loads(proc.stdout)


def log(root, engine="claude"):
    if engine == "claude":
        import re
        path = root / "account/projects" / re.sub("[^A-Za-z0-9]", "-", str(root)) / "test.jsonl"
    else:
        path = root / "account/sessions/2026/01/02/rollout-2026-01-02T03-04-05-test.jsonl"
    path.parent.mkdir(parents=True)
    return path


def write(path, *entries):
    path.write_text("".join(json.dumps(entry) + "\n" for entry in entries))


def test_claude_text_only(tmp_path):
    write(log(tmp_path),
          {"type": "user", "message": {"content": "Check the docs"}, "timestamp": "2026-01-01T10:00:00Z"},
          {"type": "assistant", "message": {"content": [
              {"type": "thinking", "text": "hidden"}, {"type": "text", "text": "I checked."},
              {"type": "tool_use", "input": {"text": "hidden"}}]}},
          {"type": "user", "message": {"content": [{"type": "tool_result", "content": "hidden"}]}},
          {"type": "user", "isMeta": True, "message": {"content": "hidden"}},
          {"type": "user", "message": {"content": "Director: the user answered D-1"}},
          {"type": "user", "message": {"content": "Director: event — hidden"}},
          *({"type": "user", "message": {"content": f"You are the Director {intro} hidden"}}
            for intro in ("lead for", "tech lead of")),
          {"type": "user", "message": {"content": "Bearer private"}},
          {"type": "assistant", "message": {"content": "api_key=private"}},
          {"type": "user", "sessionId": "other", "message": {"content": "hidden"}})
    assert brief(tmp_path)["turns"] == [
        {"role": "user", "text": "Check the docs", "at": "2026-01-01T10:00:00Z", "exchange": "2026-01-01T10:00:00Z"},
        {"role": "assistant", "text": "I checked.", "at": None, "exchange": "2026-01-01T10:00:00Z"},
        {"role": "user", "text": HIDDEN, "at": None},
        {"role": "assistant", "text": HIDDEN, "at": None}]


def test_codex_matches_exact_rollout_and_deduplicates(tmp_path):
    path = log(tmp_path, "codex")
    meta = {"type": "session_meta", "payload": {"id": "test", "cwd": str(tmp_path)}}
    write(path, meta,
          {"type": "response_item", "payload": {"type": "message", "role": "developer", "content": "hidden"}},
          {"type": "event_msg", "payload": {"type": "user_message", "message": "Please review"}},
          {"type": "response_item", "payload": {"type": "message", "role": "user",
           "content": [{"type": "input_text", "text": "Please review"}]}},
          {"type": "response_item", "payload": {"type": "function_call_output", "output": "hidden"}},
          {"type": "event_msg", "payload": {"type": "agent_message", "message": "Reviewed it."}},
          {"type": "response_item", "payload": {"type": "message", "role": "assistant",
           "content": [{"type": "output_text", "text": "Reviewed it."}]}})
    assert [t["text"] for t in brief(tmp_path, "codex")["turns"]] == ["Please review", "Reviewed it."]
    for field in ("cwd", "id"):
        write(path, {"type": "session_meta", "payload": {**meta["payload"], field: "other"}},
              {"type": "event_msg", "payload": {"type": "agent_message", "message": "hidden"}})
        assert not brief(tmp_path, "codex").get("turns")


@pytest.mark.parametrize("engine", ["claude", "codex"])
def test_missing_invalid_huge_and_partial(tmp_path, engine):
    assert not brief(tmp_path, engine).get("turns")
    path = log(tmp_path, engine)
    path.write_text("bad\nnull\n[]\n")
    assert not brief(tmp_path, engine).get("turns")
    write(path, {"type": "session_meta", "payload": {"id": "test", "cwd": str(tmp_path)}})
    with path.open("ab") as stream:
        stream.seek(80_000_000)
        stream.write(b'bad\xff\n[]\n')
        for n in range(10):
            text = str(n) + " hello" * 130
            entry = ({"type": "user", "message": {"content": text}} if engine == "claude" else
                     {"type": "event_msg", "payload": {"type": "user_message", "message": text}})
            stream.write(json.dumps(entry).encode() + b"\n")
        stream.write(b'{"unfinished":')
    turns = brief(tmp_path, engine)["turns"]
    assert [t["text"][0] for t in turns] == list("456789")
    assert all(len(t["text"]) == 480 for t in turns)
    assert not brief(tmp_path, engine, "../test").get("turns")


def test_handoff_and_latest_report_are_independent_and_bounded(tmp_path):
    meta = tmp_path / ".director"
    for slug in ("old", "new"):
        path = meta / "runs" / slug / "report.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"checks": [{"cmd": "hidden", "exit": 0}, {"exit": 1, "note": "hidden"}]}))
        os.utime(path, (10, 10) if slug == "old" else (20, 20))
    handoff = meta / "lead-state.md"
    handoff.write_text("updated_at: today\nengine: claude\n\nReview tomorrow")
    data = brief(tmp_path)
    assert data["handoff"]["text"] == "Review tomorrow"
    assert data["checks"] == {"at": 20000, "passed": 1, "failed": 1, "unknown": 0, "slug": "new"}
    path.write_text("{bad")
    handoff.unlink()
    handoff.symlink_to(path)
    assert not brief(tmp_path).get("handoff")
    assert not brief(tmp_path).get("checks")


def test_never_follow_links_or_display_injected_prompts(tmp_path):
    path = log(tmp_path)
    write(path, {"type": "user", "message": {"content": "You are the Director lead for /repo."}},
          {"type": "user", "message": {"content": "<environment_context>hidden</environment_context>"}},
          {"type": "user", "message": {"content": "You are the Director lead for /" + "long-folder/" * 9}},
          {"type": "assistant", "message": {"content": "Access token is private"}})
    assert [t["text"] for t in brief(tmp_path)["turns"]] == [HIDDEN]
    real = path.parent.rename(tmp_path / "elsewhere")
    write(real / path.name, {"type": "user", "message": {"content": "hidden"}})
    path.parent.symlink_to(real)
    assert not brief(tmp_path).get("turns")


def test_hidden_text_says_so_instead_of_making_an_older_message_look_like_the_latest(tmp_path):
    write(log(tmp_path),
          {"type": "assistant", "message": {"content": "Export merged."}},
          {"type": "assistant", "message": {"content": "Now fixing the password reset page"}})
    handoff = tmp_path / ".director/lead-state.md"
    handoff.parent.mkdir()
    handoff.write_text("updated_at: today\nengine: claude\n\nContinue in /" + "long-folder/" * 9)
    data = brief(tmp_path)
    assert [t["text"] for t in data["turns"]] == ["Export merged.", HIDDEN]
    assert data["handoff"]["text"] == HIDDEN
    assert "password" not in json.dumps(data) and "long-folder" not in json.dumps(data)
