"""Tests of bin/director-acp in a real pseudo-terminal, against a fake agent that can misbehave at every step."""
import json
import os
import runpy
import signal
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path[:0] = [str(Path(__file__).parent / "helpers"), str(Path(__file__).parent / "acp")]
import schema  # noqa: E402  pylint: disable=wrong-import-position
from acp_pty import REPO, Acp, alive  # noqa: E402  pylint: disable=wrong-import-position

NEW, OLD = "2.0", "1.0"


@pytest.fixture(name="tmp")
def _tmp(tmp_path):
    return tmp_path.resolve()


def ready(acp):
    acp.state("idle")
    return acp


# ---------------------------------------------------------------- a normal session


def test_a_session_from_start_to_end(tmp):
    with Acp(tmp, args=["--model", "big", "--effort", "High"]) as acp:
        ready(acp).turn('<hc from="t7 lead" reach="hc send t7">tool</hc>')
        screen = acp.vt.text()
        for text in ("Fake 1.0 · Big One · High", "t7 lead › tool", "Fake › I look.", "✓ Read app.py · line one (+1 more)",
                     "✓ Edit app.py", "app.py +1 −1", "-b\n", "+c\n", "✗ Run tests · 2 failed", "Plan\n", "Fake › Fixed.",
                     "Done in 0s · 34% context", "Ready · Big One · High · 34% context · 0.12 USD"):
            assert text in screen
        assert "secret thought" not in screen
        assert acp.prompts() == ["tool"]
        assert acp.vt.states == ["working", "idle", "working", "idle"]
        assert [s["cwd"] for s in acp.received("session/new")] == [str(acp.work)]
        assert acp.received("initialize")[0]["clientCapabilities"]["terminal"] is False
        live = tmp / "app/data/director/acp/live/t1.json"
        acp.until(lambda: json.loads(live.read_text())["context"], 5)
        assert json.loads(live.read_text()) == {
            "engine": "acp:fake", "version": "1.0", "model": "big", "context": {"used": 34000, "size": 100000},
            "cost": {"amount": 0.12, "currency": "USD"}, "session": "s-1"}
        assert (live.stat().st_mode & 0o777, live.parent.stat().st_mode & 0o777) == (0o600, 0o700)
        acp.type("\x03")
        acp.see("Press Ctrl+C again to leave.")
        acp.type("\x03")
        acp.until(lambda: acp.code is not None, 5)
        assert acp.code == 0 and not live.exists()
        (_, _, version, ok, options), = acp.reports()
        assert (version, ok) == ("--version=1.0", "--ok")
        options = json.loads(options.split("=", 1)[1])
        assert options.pop("checked_at").endswith("Z")
        assert options == {
            "models": [{"id": "small", "name": "Small One", "description": ""}, {"id": "big", "name": "Big One", "description": ""}],
            "model": "big", "efforts": [{"id": "low", "name": "Low"}, {"id": "high", "name": "High"}], "effort": "high",
            "modes": [], "sign_in": [], "load": False, "version": "1.0"}
    assert not alive(str(tmp))


@pytest.mark.parametrize("flags,args,text,calls", [
    ("", ["--model", "gone"], "The model “gone” is not used: it no longer offers it. Using Small One.", 0),
    ("", ["--effort", "max"], "The effort “max” is not used", 0),
    ("bare", ["--model", "big"], "it offers no choice of model. Using the agent’s own choice.", 0),
    ("refuse-model", ["--model", "big"], "The model “big” is not used: not on your plan. Using Small One.", 1),
    ("models", ["--model", "new"], "Ready · New", 0),
])
def test_a_saved_model_never_fails_the_launch(tmp, flags, args, text, calls):
    with Acp(tmp, (NEW, flags), args=args) as acp:
        ready(acp).see(text)
        assert len(acp.received("session/set_config_option")) == calls


@pytest.mark.parametrize("where", ["probe", "rollback", "model"])
def test_acp_error_secrets(where, capsys):
    api = runpy.run_path(str(REPO / "mods/director/bin/director-acp"))
    error = "cannot connect with DB_PASSWORD=sample-only"
    notes = []
    runner = SimpleNamespace(id="fake", name="Fake", code=None, failure=error, fell_back=True, spec={"version": NEW, "model": ""},
                             start=lambda: None, note=lambda text, *_: notes.append(text), wanted={"model": "big"}, chosen=lambda: ["small"])
    if where == "probe":
        api["Probe"].on_dead(runner, error)
        notes.append(capsys.readouterr().err)
    elif where == "rollback":
        api["Runner"].resolved(runner, 0, json.dumps({"argv": ["fake"], "version": OLD}), "")
    else:
        api["Terminal"].fallback(runner, "model", error)
    assert "DB_PASSWORD=<hidden>" in notes[0] and "sample-only" not in notes[0]


def test_keys_and_passwords_in_agent_errors():
    hide = runpy.run_path(str(REPO / "mods/director/bin/director-acp"))["hide"]
    sample = "sample-only-0123456789"
    for text in (f"Incorrect API key provided: sk-proj-{sample}", f"invalid sk-ant-api03-{sample}",
                 f"Authorization: Basic {sample}", f"--api-key {sample}", f"https://user:{sample}@example.com"):
        assert sample not in hide(text) and "<hidden>" in hide(text)


def test_input_line(tmp):
    with Acp(tmp) as acp:
        ready(acp).type("helo\x1b[Dl\x1b[F!\x7f?")
        acp.type("\n\x1b\ré")
        acp.type("\r")
        acp.see("Done")
        acp.turn("  indented\n\ttabbed\r\nlast  ")
        long = "é漢🎉x" * 30_000
        acp.turn(long, 40)
        acp.see("[Pasted text") if "[Pasted text" in acp.vt.text() else None
        assert acp.prompts() == ["hello?\n\né", "  indented\n\ttabbed\nlast  ", long]
        acp.state("idle")
        acp.type("\x1b[A\x1b[A\x1b[A")
        acp.see("› hello?⏎ ⏎ é")
        acp.type("\x1b")
        acp.until(lambda: acp.vt.text().endswith("\n›"))
        acp.type("\x1b[200~x" + "y" * 1000 + "\x1b[201~")  # director-dev looks for its first characters at the bottom
        acp.until(lambda: "› xyyyyyyyyyyyyyyyyyyyyyyyy" in "\n".join(acp.vt.text().split("\n")[-12:]))


def test_a_message_typed_during_a_turn_waits(tmp):
    with Acp(tmp) as acp:
        ready(acp).send("wait")
        acp.state("working")
        acp.send("first")
        acp.send("second")
        acp.see("Next (and 1 more): first")
        assert acp.prompts() == ["wait"]
        acp.type("\x1b")
        acp.see("echo: second")
        acp.state("idle")
        assert acp.prompts() == ["wait", "first", "second"]
        assert "Interrupted." in acp.vt.text()


# ---------------------------------------------------------------- questions


@pytest.fixture
def asking(tmp, monkeypatch):
    """Drive the input line and the agent's requests independently, without a real terminal."""
    api = runpy.run_path(str(REPO / "mods/director/bin/director-acp"))
    monkeypatch.setitem(api["Runner"].__init__.__globals__, "guard", lambda _: None)
    terminal = api["Terminal"]("fake")
    terminal.acp = api["Acp"](str(tmp), 60)
    terminal.acp.sid = "s"
    terminal.turn = terminal.is_ready = True

    def send(method, params, number=None):
        packet = {"jsonrpc": "2.0", "method": method, "params": params}
        if number is not None:
            packet["id"] = number
        for event, *args in terminal.acp.feed(json.dumps(packet).encode() + b"\n"):
            getattr(terminal, "on_" + event)(*args)

    yield terminal, send
    terminal.selector.close()


@pytest.mark.parametrize("next_form", [True, False])
@pytest.mark.parametrize("pasting", [False, True])
def test_withdrawn_input_does_not_move_to_another_question_or_message(asking, monkeypatch, next_form, pasting):
    terminal, send = asking
    terminal.insert("my draft")
    for number, name in enumerate(["password", "city"] if next_form else ["password"], 1):
        send("elicitation/create", {"mode": "form", "message": name, "requestedSchema": {
            "type": "object", "properties": {name: {"type": "string"}}}}, number)
    if pasting:
        parts = iter([b"\x1b[200~sam", b"ple\x1b[201~"])
        monkeypatch.setitem(terminal.read_keys.__globals__, "os", SimpleNamespace(read=lambda *_: next(parts)))
        terminal.read_keys()
    else:
        terminal.insert("sample")
    send("$/cancel_request", {"requestId": 1})
    if pasting:
        terminal.read_keys()
    if next_form:
        assert (terminal.text, terminal.at) == ("", 0)
        terminal.insert("Paris")
        terminal.key("enter")
        assert json.loads(terminal.acp.out.splitlines()[-1])["result"]["content"] == {"city": "Paris"}
    assert terminal.text == "my draft"


def request_choice(send, kind):
    send("session/request_permission", {"sessionId": "s", "toolCall": {"title": "Format", "toolCallId": "a"},
                                        "options": [{"kind": kind, "optionId": kind, "name": kind}]}, 1)


@pytest.mark.parametrize("edit", ["invalid", "erase", "left"])
def test_edit_is_not_a_choice_of_permanent_permission(asking, edit):
    terminal, send = asking
    request_choice(send, "allow_always")
    terminal.changed_at -= 5
    if edit == "invalid":
        terminal.insert("9")
        terminal.key("enter")
        assert "not one of the choices" in terminal.hint
    elif edit == "erase":
        terminal.insert("1")
        terminal.key("backspace")
    else:
        terminal.key("left")
    terminal.key("enter")
    assert not terminal.acp.out
    terminal.key("down")
    terminal.key("enter")
    assert json.loads(terminal.acp.out)["result"]["outcome"]["optionId"] == "allow_always"


def test_cancel_precedes_an_automatic_one_time_permission(asking):
    terminal, send = asking
    terminal.yolo = True
    terminal.key("escape")
    request_choice(send, "allow_once")
    cancel, answer = map(json.loads, terminal.acp.out.splitlines())
    assert cancel["method"] == "session/cancel"
    assert answer["result"]["outcome"] == {"outcome": "cancelled"}


def test_permission_by_number_and_by_arrows(tmp):
    with Acp(tmp, args=["--mode", "safe"]) as acp:
        ready(acp).turn("permission")
        assert acp.vt.states[-1] == "blocked:kind=permission"
        acp.see("Fake asks › Run rm -rf build\n    rm -rf build\n    ls\n")
        acp.send("please do")
        acp.see("“please do” is not one of the choices.")
        acp.type("3")
        acp.pump(0.1)
        acp.type("\r")
        acp.see('"optionId": "no"')
        acp.state("idle")
        acp.turn("permission")
        acp.send('<hc from="t7 lead">2</hc>')
        acp.see('"optionId": "always"')
        acp.state("idle")
        acp.turn("permission")
        acp.type("\x03")
        acp.see('"outcome": "cancelled"')
        assert acp.received("session/cancel")


ORDER = ["allow_once", "allow_always", "reject_once", "reject_always", "future"]


def test_choices_have_one_order_and_the_first_is_highlighted(tmp):
    down, up = "\x1b[B", "\x1b[A"
    with Acp(tmp) as acp:
        ready(acp)
        for keys, chosen in ((down + down, 2), (down + up, 0), (down, 1), (up, 4)):
            acp.turn("order")
            acp.see("\n".join(f"{'❯' if not i else ' '} {i + 1}. {kind.replace('_', ' ')}" for i, kind in enumerate(ORDER)))
            acp.type(keys + "\r")
            acp.state("idle")
            assert acp.received()[-1]["result"]["outcome"]["optionId"] == ORDER[chosen]


def test_enter_alone(tmp):
    """Too early it belonged to a message. Later it takes the first choice, unless that allows for good."""
    with Acp(tmp) as acp:
        ready(acp).turn("permission")
        acp.type("\r")
        acp.see("Press Enter again to confirm.")
        acp.pump(1)
        assert acp.vt.states[-1] == "blocked:kind=permission"
        acp.type("\r")
        acp.see('"optionId": "yes"')
        acp.state("idle")
        acp.turn("only-always")
        acp.pump(1.1)
        acp.type("\r")
        acp.see("Type the number of your choice, then Enter.")
        assert acp.vt.states[-1] == "blocked:kind=permission"
        acp.type("\x1b[B\r")
        acp.see('"optionId": "always"')


def test_what_was_being_typed_is_not_an_answer(tmp):
    with Acp(tmp) as acp:
        ready(acp).type("1")
        acp.see("› 1")
        acp.send("")  # nothing: the draft is sent
        acp.state("idle")
        acp.send("late")
        acp.state("idle")
        acp.send("slow-permission")
        acp.type("1")
        acp.state("blocked:kind=permission")
        acp.type("\r")  # the Enter of that message comes too late as well
        acp.see("Press Enter again")
        assert acp.vt.states[-1] == "blocked:kind=permission"
        acp.type("3\r")
        acp.see('"optionId": "no"')
        acp.until(lambda: acp.vt.text().endswith("\n› 1"))


def test_a_paste_begun_before_the_question_waits_in_the_message_line(tmp):
    with Acp(tmp) as acp:
        ready(acp).turn("hi")
        acp.send("slow-permission")
        acp.type("\x1b[200~1")
        acp.state("blocked:kind=permission")
        acp.type("2 eggs\x1b[201~")
        acp.pump(0.2)
        acp.type("\r")
        acp.see("Press Enter again")
        acp.type("3\r")
        acp.see('"optionId": "no"')
        acp.until(lambda: acp.vt.text().endswith("\n› 12 eggs"))


@pytest.mark.parametrize("turn", ["die-asking 0.5", "withdraw 0.5"])
def test_an_answer_that_comes_after_its_question_is_not_a_message(tmp, turn):
    with Acp(tmp, (NEW, "load")) as acp:
        ready(acp).send(turn)
        acp.state("blocked:kind=permission")
        acp.until(lambda: not acp.vt.states[-1].startswith("blocked"))
        acp.send("1")
        acp.see("“1” was not sent: the question it answers is gone.")
        acp.turn("2")  # no such choice: a message like any other
        assert acp.prompts() == [turn, "2"]


def test_yolo_takes_the_one_time_choice_only(tmp):
    with Acp(tmp, args=["--mode", "yolo"]) as acp:
        ready(acp).turn("permission")
        acp.see('"optionId": "yes"')
        acp.see("Allowed once: Run rm -rf build")
        assert not any(s.startswith("blocked") for s in acp.vt.states)
        acp.turn("no-options")
        acp.see("Refused, it gave nothing to choose from")
        acp.see('"outcome": "cancelled"')
        acp.turn("only-always")
        assert acp.vt.states[-1] == "blocked:kind=permission"


def test_a_form_asks_one_field_at_a_time(tmp):
    with Acp(tmp) as acp:
        ready(acp).turn("form")
        assert acp.vt.states[-1] == "blocked:kind=question"
        for shown, typed in (("Color (1 of 6)", "2\r"), ("Tags (2 of 6)", "1,2,3\r"), ("at most 2 choices", " \x1b[B\x1b[B \r"),
                             ("Count (3 of 6)", "x\r"), ("Type a number", "1\r"), ("at least 2", "7\r"), ("Name (4 of 6)", "\r"),
                             ("Password (5 of 6)", "hunter2"), ("› •••••••", "\r"), ("Sure (6 of 6)", "\r")):
            acp.see(shown)
            acp.type(typed)
        acp.see('"action": "accept"')
        answer = [m["result"]["content"] for m in acp.received() if m.get("result")]
        assert answer == [{"color": "blue", "tags": ["a", "c"], "count": 7, "password": "hunter2", "sure": True}]
        assert acp.vt.text().index("•••") < acp.vt.text().index("hunter2")  # only the agent's own echo
        acp.state("idle")
        acp.turn("form")
        acp.type("3\r")
        acp.see('{"action": "decline"}')
        acp.state("idle")
        acp.turn("url")
        acp.see("Open this page: https://example.com/x")
        acp.type("1\r")
        acp.see('{"action": "accept"}')


def test_optional_fields_and_defaults(tmp):
    with Acp(tmp) as acp:
        ready(acp)
        for sizes, tags, force, answer in (("\x1b[B\x1b[B\r", "\r", "\r", {"tags": ["b", "c"], "force": False}),
                                           ("1\r", "4\r", "2\r", {"size": "S", "force": True})):
            acp.turn("options")
            acp.see("❯ 1. S\n  2. M\n  3. Skip\n  4. Do not answer")
            acp.type(sizes)
            acp.see("❯ 1. [ ] a\n  2. [x] b\n  3. [x] c\n  4. Skip")
            acp.type(tags)
            acp.see("❯ 1. No (default)\n  2. Yes\n  3. Skip")
            acp.type(force)
            acp.state("idle")
            assert acp.received()[-1]["result"] == {"action": "accept", "content": answer}


def test_the_agent_takes_its_question_back(tmp):
    with Acp(tmp) as acp:
        ready(acp).turn("withdraw 0.5")
        assert acp.vt.states[-1] == "blocked:kind=permission"
        acp.see("no longer needs an answer")
        acp.state("idle")
        acp.see("-32800")


# ---------------------------------------------------------------- a hostile agent


def test_terminal_sequences_never_reach_the_screen(tmp):
    with Acp(tmp) as acp:  # Vt refuses any sequence director-acp does not write itself
        ready(acp).turn("escape")
        acp.see("Fake › red5n ok")
        acp.see("✓ title second")
        assert "pwned" not in acp.vt.text()
        assert acp.vt.states == ["working", "idle", "working", "idle"]


def test_messages_the_protocol_does_not_allow(tmp):
    with Acp(tmp) as acp:
        ready(acp).turn("junk")
        screen = acp.vt.text()
        assert screen.count("-32601") == 1 and screen.count("-32602") == 2 and "WRONG SESSION" not in screen
        assert acp.vt.states[-1] == "idle"  # an unknown stop reason ends the turn like any other
        acp.turn("same-id")
        acp.type("1\r")
        acp.see('"optionId": "a"' if '"optionId": "a"' in acp.vt.text() else '"a"')
        acp.state("idle")
        acp.turn("split")
        acp.see("Fake › déjà 漢字 🎉")
        acp.turn("huge", 40)
        acp.see("Skipped a message over 16 MB.")
        acp.see("after")


def test_a_flood_keeps_the_input_alive(tmp):
    with Acp(tmp) as acp:
        ready(acp).send("flood 20000")
        acp.see("line 100")
        acp.type("typed")
        acp.see("› typed", 5)
        acp.see("line 19999", 40)
        acp.state("idle")


@pytest.mark.parametrize("text,state,shown", [
    ("stop refusal", "error", "It refused to continue."), ("stop max_tokens", "error", "one of its limits"),
    ("stop end_turn", "idle", "Done in"), ("error", "error", "Internal error (quota used up)"),
])
def test_how_a_turn_ends(tmp, text, state, shown):
    with Acp(tmp) as acp:
        ready(acp).turn(text)
        assert acp.vt.states[-1] == state
        acp.see(shown)
        acp.turn("hi")
        assert acp.vt.states[-1] == "idle"


def test_updates_outside_a_turn_are_work(tmp):
    with Acp(tmp, patch={"LATE_S": 1}) as acp:
        ready(acp).turn("last-words")
        acp.see("last words")
        assert acp.vt.states == ["working", "idle", "working", "idle"]
        acp.send("late")
        acp.see("background news")
        acp.state("working")
        acp.state("idle")
        assert acp.vt.states[4:] == ["working", "idle", "working", "idle"]


# ---------------------------------------------------------------- the agent stops


@pytest.mark.parametrize("flags,back", [("load", "session/load"), ("resume", "session/resume"), ("", "")])
def test_a_crash_during_a_turn(tmp, flags, back):
    with Acp(tmp, (NEW, flags)) as acp:
        ready(acp).turn("crash")
        assert acp.vt.states[-1] == "error"
        acp.see("Fake stopped during the turn (exit code 3: API_TOKEN=<hidden> boom).")
        assert acp.prompts() == ["crash"]  # never sent twice
        assert "OLD CONVERSATION" not in acp.vt.text()
        if back:
            assert acp.received(back)[0]["sessionId"] == "s-1"
        else:
            acp.see("starts again without it")
        acp.turn("hi")
        assert acp.vt.states[-1] == "idle"
        acp.turn("crash")
        acp.turn("crash")
        acp.see("Fake is not running: it keeps stopping.")
        acp.turn("hello again")
        acp.see("echo: hello again")
        assert acp.vt.states[-1] == "idle"
        assert acp.prompts().count("crash") == 3


def test_an_agent_that_ignores_the_interruption_is_restarted(tmp):
    with Acp(tmp, (NEW, "load stubborn"), patch={"CANCEL_S": 1, "END_S": 0.3}) as acp:
        ready(acp).send("hang")
        acp.state("working")
        acp.send("next")
        acp.type("\x03")
        acp.see("It did not stop when asked: restarting it.")
        acp.see("echo: next")
        acp.state("idle")


NO_GATEWAY = "it needs its gateway running, and nothing answers at 127.0.0.1:18977. Start the gateway, then try again"


def test_an_agent_whose_gateway_is_not_running_says_so(tmp):
    """The version is not at fault: no older one is tried, and the next start uses the same."""
    with Acp(tmp, (NEW, "no-gateway"), (OLD, ""), cols=200) as acp:
        acp.state("error")
        acp.see(f"Fake is not running: {NO_GATEWAY}.")
        acp.see("Send a message to start it again")
        assert "ECONNREFUSED" not in acp.vt.text() and not acp.reports()
    assert probe(tmp, "no-gateway")[::2] == (1, f"director-acp: Fake: {NO_GATEWAY}\n")


@pytest.mark.parametrize("said, address", [
    ("Error: connect ECONNREFUSED ::1:18977", "::1:18977"), ("[Errno 61] Connect call failed ('127.0.0.1', 9119)", "127.0.0.1"),
    ("dial tcp 127.0.0.1:80: connect: connection refused", "127.0.0.1:80"), ("Connection refused by localhost:4000", "localhost:4000"),
    ("connect ECONNREFUSED 203.0.113.7:443", ""), ("listening on 127.0.0.1:80\ncannot find module 'x'", ""),
])
def test_what_says_that_a_gateway_is_missing(said, address):
    runner = SimpleNamespace(spec={}, stderr=said.encode())
    why = runpy.run_path(str(REPO / "mods/director/bin/director-acp"))["Runner"].no_gateway(runner, "it stopped (exit code 1)")
    assert (f"nothing answers at {address}." in why) if address else not why


def test_the_header_promises_no_question(tmp):
    """Some agents never ask: Director only passes on what they ask."""
    with Acp(tmp, cols=200) as acp:
        ready(acp).see("Director passes on what the agent asks")


@pytest.mark.parametrize("flags,why", [
    ("crash", "it stopped (exit code 1: cannot find module 'x')"), ("deaf", "it did not answer in time"),
    ("hang-session", "it did not answer in time"), ("v2", "it speaks version 2 of the protocol"),
    ("chatty", "it does not speak the protocol: Welcome to the agent!"), (["/no/such/program"], "cannot start /no/such/program"),
])
def test_a_bad_new_version_gives_way_to_the_last_one_that_worked(tmp, flags, why):
    with Acp(tmp, (NEW, flags), (OLD, "banner"), cols=200, patch={"START_S": 4, "END_S": 0.3}) as acp:
        ready(acp).see(f"Version 2.0 did not start: {why}")
        acp.see("Using 1.0, the last version that worked.")
        acp.until(lambda: len(acp.reports()) == 2)
        assert [r[2:4] if r[3] == "--ok" else [r[2], r[3][:9]] for r in acp.reports()] == [
            ["--version=2.0", "--failed="], ["--version=1.0", "--ok"]]
        assert acp.vt.states == ["working", "idle"]


@pytest.mark.parametrize("flags,state", [("load", "idle"), ("", "error")])
def test_a_crash_between_turns(tmp, flags, state):
    with Acp(tmp, (NEW, flags)) as acp:
        ready(acp).turn("leave")
        acp.see("Fake stopped (exit code 4).")
        acp.see("Starting it again.")
        acp.until(lambda: acp.vt.states[-1] == state and len(acp.received("initialize")) == 2)
        acp.turn("hi")
        acp.see("echo: hi")


def test_a_flood_on_the_error_output(tmp):
    with Acp(tmp) as acp:
        ready(acp).turn("stderr")
        acp.see("still here")
        assert "noise" not in acp.vt.text()


def test_a_download_shows_its_progress_and_what_starts_instead(tmp):
    resolve = """
def show(text): sys.stderr.write(text); sys.stderr.flush(); time.sleep(1)
show("director-agents: The agent registry could not be read: no answer.\\n")
show("Downloading Orca 2.0.0, 12 of 80 MB\\033[K\\r")
show("Downloading Orca 2.0.0, 13 of 80 MB\\033[K\\r")
sys.stderr.write("director-agents: Orca 2.0.0 is still downloading. Starting 1.0 now.\\n")
print(json.dumps({"name": "Orca", **versions[0]}))
"""
    acp_folder = tmp / "app/data/director/acp"
    acp_folder.mkdir(parents=True)
    (acp_folder / "agents.json").write_text('{"agents": [{"id": "fake", "name": "Orca"}]}')
    with Acp(tmp, resolve=resolve) as acp:
        acp.see("Preparing Orca")
        acp.see("Downloading Orca 2.0.0, 12 of 80 MB · ")
        acp.see("Downloading Orca 2.0.0, 13 of 80 MB · ")
        acp.state("idle")
        acp.see("  Orca 2.0.0 is still downloading. Starting 1.0 now.\n")
        assert "Downloading" not in acp.vt.text() and "director-agents" not in acp.vt.text()


def test_a_first_start_that_fails_names_the_agent_and_ends_its_sentence(tmp):
    folder = tmp / "app/data/director/acp"
    folder.mkdir(parents=True)
    (folder / "agents.json").write_text('{"agents": [{"id": "fake", "name": "Orca"}]}')
    with Acp(tmp, resolve='sys.exit("director-agents: Orca 2.0.0 could not be downloaded: HTTP 404.")') as acp:
        acp.state("error")
        acp.see("Orca is not running: Orca 2.0.0 could not be downloaded: HTTP 404.\n")


def test_no_version_works(tmp):
    with Acp(tmp, (NEW, "crash")) as acp:
        acp.state("error")
        acp.see("Fake is not running")
        (acp.bin / "versions.json").write_text((acp.bin / "versions.json").read_text().replace(NEW, "2.1").replace('"crash"', '"load"'))
        acp.turn("hello")
        acp.see("echo: hello")
        assert acp.vt.states == ["working", "error", "working", "idle"]


# ---------------------------------------------------------------- a start file, and a conversation to reopen


PLAYBOOK = "# You lead\n\nSplit the work. É 漢字\n"


def starts(tmp, flags, *args, text=PLAYBOOK, versions=(), cols=300, **options):
    (tmp / "lead.md").write_text(text, encoding="utf-8")
    return Acp(tmp, (NEW, flags), *versions, args=["--prompt-file", str(tmp / "lead.md"), *args], cols=cols, **options)


def given(acp, method="session/new"):
    """The system instructions of each request to open a session, "" for one without."""
    assert [m for m in acp.received() if schema.client_problems(m)] == []
    prompts = [p.get("systemPrompt") for p in acp.received(method)]
    assert all(p is None or p["mode"] == "append" and len(p["content"]) == 1 for p in prompts)
    return [p["content"][0]["text"] if p else "" for p in prompts]


def test_a_start_file_is_the_first_message(tmp):
    with starts(tmp, "load", "--model", "big") as acp:
        acp.until(lambda: 2004 in acp.vt.modes)
        acp.send("hello")  # typed while the agent starts: it comes after
        acp.see("echo: hello")
        acp.state("idle")
        acp.see(f"Director › Start file {tmp}/lead.md")
        assert acp.prompts() == [PLAYBOOK, "hello"] and given(acp) == [""]
        assert acp.vt.states[:2] == ["working", "idle"]  # never ready before the file is read
        (tmp / "lead.md").write_text("changed")
        acp.turn("crash")
        acp.turn("hi")
        assert acp.prompts() == [PLAYBOOK, "hello", "crash", "hi"]  # the conversation came back with it


def test_a_start_file_is_system_instructions_when_the_agent_takes_them(tmp):
    with starts(tmp, "system resume") as acp:
        ready(acp).see(f"Its system instructions include {tmp}/lead.md")
        (tmp / "lead.md").write_text("changed")  # one run uses one version of it
        acp.turn("crash")
        acp.turn("hi")
        assert acp.prompts() == ["crash", "hi"]
        assert given(acp) == [PLAYBOOK] and given(acp, "session/resume") == [PLAYBOOK]


@pytest.mark.parametrize("flags,news,prompts", [
    ("", ["", ""], [PLAYBOOK, "crash", PLAYBOOK, "next"]), ("load forget", ["", ""], [PLAYBOOK, "crash", PLAYBOOK, "next"]),
    ("system", [PLAYBOOK] * 2, ["crash", "next"]), ("system load forget", [PLAYBOOK] * 2, ["crash", "next"])])
def test_a_conversation_that_is_lost_gives_the_file_to_the_new_one(tmp, flags, news, prompts):
    with starts(tmp, flags) as acp:
        ready(acp).send("crash")
        acp.see("it starts again without it")
        acp.until(lambda: acp.vt.states[-1] == "error" and len(acp.prompts()) >= len(prompts) - 1)
        assert acp.prompts() == prompts[:-1] and given(acp) == news  # the lost message is not sent again
        acp.turn("next")
        assert acp.prompts() == prompts and acp.vt.states[-1] == "idle"


def test_a_start_file_that_stops_the_agent_is_not_tried_forever(tmp):
    with starts(tmp, "", text="crash") as acp:
        acp.see("Fake is not running: it keeps stopping.")
        acp.state("error")
        assert acp.prompts() == ["crash", "crash"]


def test_an_agent_that_refuses_the_instructions_gets_a_message(tmp):
    with starts(tmp, "system refuse-system load") as acp:
        ready(acp).see("It did not take the start file as system instructions: too long.")
        acp.turn("crash")
        acp.turn("hi")
        assert acp.prompts() == [PLAYBOOK, "crash", "hi"]
        assert given(acp) == [PLAYBOOK, ""] and given(acp, "session/load") == [""]
        assert [r[3] for r in acp.reports()] == ["--ok"] * 2  # not the fault of this version


def test_a_version_that_fails_leaves_the_file_to_the_next_one(tmp):
    with starts(tmp, "hang-session system", versions=[(OLD, "")], patch={"START_S": 2, "END_S": 0.3}) as acp:
        ready(acp).see("Using 1.0, the last version that worked.")
        assert given(acp) == [PLAYBOOK, ""] and acp.prompts() == [PLAYBOOK]


@pytest.mark.parametrize("flags,prompts", [("sign-in load", [PLAYBOOK]), ("sign-in late load", [PLAYBOOK, PLAYBOOK]),
                                           ("sign-in system load", [])])
def test_a_start_file_waits_for_the_sign_in(tmp, flags, prompts):
    with starts(tmp, flags) as acp:
        acp.state("blocked:kind=auth")
        acp.type("1\r")
        acp.state("idle")
        assert acp.prompts() == prompts  # twice only when the agent refused the first one
        assert given(acp)[-1] == (PLAYBOOK if "system" in flags else "")


@pytest.mark.parametrize("flags,method", [("load", "session/load"), ("resume", "session/resume"), ("system load", "session/load"),
                                          ("system resume", "session/resume")])
def test_a_conversation_is_reopened(tmp, flags, method):
    with starts(tmp, flags, "--resume", "old-1") as acp:
        ready(acp).see("The earlier conversation goes on.")
        live = tmp / "app/data/director/acp/live/t1.json"
        acp.until(lambda: json.loads(live.read_text())["session"] == "old-1")
        acp.turn("hi")
        assert acp.prompts() == ["hi"] and acp.received("session/new") == []
        assert [p["sessionId"] for p in acp.received(method)] == ["old-1"]
        assert given(acp, method) == [PLAYBOOK if "system" in flags else ""]
        assert "OLD CONVERSATION" not in acp.vt.text()


@pytest.mark.parametrize("flags,why", [("", "without it."), ("load forget", "without it (no such session)."),
                                       ("system", "without it."), ("system load forget", "without it (no such session).")])
def test_a_conversation_that_cannot_be_reopened(tmp, flags, why):
    with starts(tmp, flags, "--resume", "old-1") as acp:
        ready(acp).see(f"The agent could not bring the conversation back: it starts again {why}")
        live = tmp / "app/data/director/acp/live/t1.json"
        acp.until(lambda: json.loads(live.read_text())["session"] == "s-1")
        assert acp.prompts() == ([] if "system" in flags else [PLAYBOOK])
        assert given(acp) == [PLAYBOOK if "system" in flags else ""]
        assert acp.vt.states == ["working", "idle"] and "goes on" not in acp.vt.text()


def test_a_conversation_is_reopened_without_a_file(tmp):
    with Acp(tmp, (NEW, "load system"), args=["--resume", "old-1"]) as acp:
        ready(acp).turn("hi")
        assert acp.prompts() == ["hi"] and given(acp, "session/load") == [""]


@pytest.mark.parametrize("data,why", [(None, "No such file or directory"), ("folder", "it is not a file"), (b" \n", "it is empty"),
                                      (b"\xff\xfe", "it is not UTF-8 text"), ("é".encode() * 500_001, "it is over 1 MB")],
                         ids=["missing", "folder", "empty", "binary", "large"])  # not the megabyte itself
def test_a_start_file_that_cannot_be_used(tmp, data, why):
    path = tmp / "lead.md"
    if data == "folder":
        path.mkdir()
    elif data:
        path.write_bytes(data)
    with Acp(tmp, args=["--prompt-file", str(path)], cols=300) as acp:
        acp.until(lambda: acp.code is not None)
        acp.see(f"cannot use the start file '{path}': {why}")
        assert acp.code == 2 and not acp.received() and not acp.vt.states


def test_the_largest_start_file(tmp):
    with starts(tmp, "", text="x" * 1_000_000) as acp:
        ready(acp)
        assert [len(p) for p in acp.prompts()] == [1_000_000]


# ---------------------------------------------------------------- sign-in


def test_sign_in(tmp):
    with Acp(tmp, (NEW, "sign-in load")) as acp:
        acp.state("blocked:kind=auth")
        acp.see("3. Try again, I am signed in")
        acp.type("2\r")
        acp.see("code?")
        acp.type("41\r")
        acp.see("The sign-in did not finish.")
        assert acp.vt.states[-1] == "blocked:kind=auth"
        acp.type("1\r")
        acp.see("Open https://example.com/device and type AB-12")
        acp.state("idle")
        acp.turn("expired")
        acp.see("It needs you to sign in again.")
        assert acp.vt.states[-1] == "blocked:kind=auth"
        acp.type("2\r")
        acp.pump(0.3)
        acp.type("42\r")
        acp.state("idle")
        acp.turn("hi")
        assert acp.prompts() == ["expired", "hi"] and acp.received("session/load")
        first, last = (json.loads(r[4].split("=", 1)[1]) for r in (acp.reports()[0], acp.reports()[-1]))
        assert [m["type"] for m in first["sign_in"]] == ["agent", "terminal"] and not first["models"]
        assert last["sign_in"] == [] and len(last["models"]) == 2


def test_only_signing_in_ends_once_the_agent_is_ready(tmp):
    with Acp(tmp, (NEW, "sign-in load"), command="sign-in") as acp:
        acp.state("blocked:kind=auth")
        acp.type("1\r")
        acp.see("Fake is signed in and ready. You can close this tab.")
        acp.until(lambda: acp.code is not None)
        assert acp.code == 0 and acp.prompts() == []
        acp.until(lambda: len(acp.reports()) == 2)
        assert json.loads(acp.reports()[-1][4].split("=", 1)[1])["sign_in"] == []
        assert not list((tmp / "app/data/director/acp").glob("live/*"))  # not a dev


# ---------------------------------------------------------------- screen and processes


@pytest.mark.parametrize("rows,cols", [(12, 24), (24, 60), (50, 160)])
def test_resize_draws_everything_again(tmp, rows, cols):
    with Acp(tmp, rows=24, cols=80) as acp:
        ready(acp).turn("wide")
        acp.turn("tool")
        acp.size(rows, cols)
        acp.see("Ready")
        acp.pump(0.3)
        text = acp.vt.text()
        flat = "".join(text.split())
        assert flat.count("漢字" * 60) == 1 and flat.count("x" * 200) == 1
        assert text.count("› wide") == 1 and text.count("Ready") == 1
        assert acp.vt.text(True).endswith("\n›")
        acp.turn("permission")
        acp.see("3. Reject")
        acp.type("3\r")
        acp.state("idle")


@pytest.mark.parametrize("sig", [signal.SIGTERM, signal.SIGHUP, signal.SIGKILL])
@pytest.mark.parametrize("flags", ["", "stubborn"])
def test_nothing_is_left_behind(tmp, sig, flags):
    with Acp(tmp, (NEW, flags), patch={"END_S": 0.3}) as acp:
        ready(acp).turn("child")
        child = int(acp.vt.text().split("child ")[-1].split()[0])
        acp.kill(sig)
        end = time.monotonic() + 5
        while (alive(str(tmp)) or alive(f"{child} ")) and time.monotonic() < end:
            time.sleep(0.05)
        with pytest.raises(ProcessLookupError):
            os.kill(child, 0)
        assert not alive(str(tmp))
        assert not (tmp / "app/data/director/acp/live/t1.json").exists()


@pytest.mark.skipif(not Path("/usr/bin/python3").exists(), reason="the system's Python is often the oldest one")
def test_system_python(tmp):
    with Acp(tmp, (NEW, "crash"), (OLD, ""), python="/usr/bin/python3") as acp:
        ready(acp).turn("tool")
        acp.turn("junk")
        acp.see("-32601")


# ---------------------------------------------------------------- probe


def probe(tmp, flags, agent_id="fake", **patch):
    with Acp(tmp, (NEW, flags), patch=patch) as acp:  # for its folder only
        pass
    (acp.bin / "reports.jsonl").unlink(missing_ok=True)
    result = subprocess.run([*acp.argv, "probe", agent_id, "--json"], cwd=acp.work, env=acp.env, capture_output=True, text=True,
                            timeout=20)
    return result.returncode, json.loads(result.stdout) if result.stdout else {}, result.stderr


def test_probe(tmp):
    code, options, _ = probe(tmp, "load")
    assert code == 0 and options["load"] is True and options["model"] == "small" and options["sign_in"] == []
    code, options, _ = probe(tmp, "sign-in")
    assert code == 0 and [m["id"] for m in options["sign_in"]] == ["web", "tty"] and options["models"] == []
    assert not alive(str(tmp))


def test_probe_failures(tmp):
    assert probe(tmp, "crash")[::2] == (1, "director-acp: Fake: it stopped (exit code 1: cannot find module 'x')\n")
    assert probe(tmp, "deaf", START_S=1)[::2] == (1, "director-acp: Fake: it did not answer in time\n")
    assert probe(tmp, "", "unknown")[::2] == (3, "director-acp: unknown: No agent has this id.\n")
    assert probe(tmp, "", "../x")[0] == 2


def test_run_needs_a_terminal(tmp):
    with Acp(tmp) as acp:
        result = subprocess.run([*acp.argv, "run", "fake"], env=acp.env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
    assert result.returncode == 2 and "needs a terminal" in result.stderr


# ---------------------------------------------------------------- a lead on the short playbook

FAKE = REPO / "tests/acp/fake_agent.py"


def shell(command, ident, status="completed", text="done"):
    """A command that the agent runs, as OpenCode reports it."""
    call = {"toolCallId": ident, "title": command, "kind": "execute", "rawInput": {"command": command}}
    return [{"update": {"sessionUpdate": "tool_call", "status": "pending", **call}},
            {"update": {"sessionUpdate": "tool_call_update", "toolCallId": ident, "status": status,
                        "content": [{"type": "content", "content": {"type": "text", "text": text}}]}}]


def permission(command):
    return {"ask": "session/request_permission", "params": {
        "toolCall": {"toolCallId": command, "title": command, "kind": "execute", "rawInput": {"command": command}},
        "options": [{"optionId": "always", "name": "Always", "kind": "allow_always"}, {"optionId": "once", "name": "Once", "kind": "allow_once"},
                    {"optionId": "no", "name": "No", "kind": "reject_once"}]}}


def led(tmp, *turns, engine="acp:fake", args=("--mode", "yolo"), agent=(sys.executable, str(FAKE)), lead=None):
    """This terminal is a lead in leads.json, with Director's own files beside director-acp."""
    script, log = tmp / "script.json", tmp / "agent.jsonl"
    script.write_text(json.dumps({"log": str(log), "turns": [*turns, [{"say": "Nothing more."}]]}))
    (tmp / "bin").mkdir(exist_ok=True)
    for name in ("bin/director-dev", "bin/director-ticket", "cached.py"):
        (tmp / name).write_text((REPO / "mods/director" / name).read_text())
    data = tmp / "app/data/director"
    data.mkdir(parents=True)
    (tmp / "app/mods").mkdir()
    (tmp / "app/mods/director").symlink_to(REPO / "mods/director")
    (data / "leads.json").write_text(json.dumps({"t1": lead or {"project": str(tmp / "work"), "engine": engine, "started_at": 1}}))
    return Acp(tmp, ("1.0", [*agent, str(script)]), args=args, cols=300)


def heard(tmp, method="session/prompt"):
    rows = [json.loads(line) for line in (tmp / "agent.jsonl").read_text().splitlines()]
    return rows if not method else [row for row in rows if method in json.dumps(row)]


@pytest.mark.parametrize("mode", ["yolo", "safe"])
def test_a_lead_that_asks_to_merge_is_refused_and_told_what_to_use(tmp, mode):
    with led(tmp, [permission("cd /x && git merge b33d76e -m 'Add discount'")], args=("--mode", mode)) as acp:
        ready(acp).turn("Yes, merge")
        acp.see("Refused: git merge.")
        acp.see("Use: director-dev land NAME")
        acp.see("Nothing more.")
        acp.state("idle")
        answer, = (row["answer"] for row in heard(tmp, "") if "answer" in row)
        assert '"no"' in json.dumps(answer) and "Allowed once" not in acp.vt.text()


def test_a_lead_that_asks_to_push_must_tell_the_user(tmp):
    with led(tmp, [permission("git push")]) as acp:
        ready(acp).turn("Go")
        acp.see("Director refused `git push`: you cannot push. Tell the user")


def test_other_commands_and_other_agents_are_left_alone(tmp):
    with led(tmp, [permission("git diff main"), permission("director-dev give a --title 'Fix git merge'")]) as acp:
        ready(acp).turn("Go")
        acp.see("Allowed once: director-dev give")
        assert "Refused" not in acp.vt.text()


@pytest.mark.parametrize("engine, more", [("acp:fake", " Run director-ticket list now, then each command that it gives under Next, and do what the answer says."), ("acp:other", "")])
def test_a_wake_up_names_the_next_command(tmp, engine, more):
    with led(tmp, [{"say": "Yes."}], engine=engine) as acp:
        ready(acp).turn("Director: event — re-check T-1 dev turn or report. No new authorization.")
        acp.turn("Hello")
        first, second = (row["in"]["params"]["prompt"][0]["text"] for row in heard(tmp))
        assert first == "Director: event — re-check T-1 dev turn or report. No new authorization." + more and second == "Hello"


@pytest.mark.parametrize("lead", [{"engine": "acp:fake", "ended_at": 2}, {"engine": "acp:other"}])
def test_a_dev_merges_in_its_own_copy(tmp, lead):
    with led(tmp, [permission("git merge main")], lead=lead) as acp:
        ready(acp).turn("Go")
        acp.see("Allowed once: git merge main")


def test_it_is_not_told_forever(tmp):
    with led(tmp, *[[permission("git merge x")]] * 6) as acp:
        ready(acp).turn("Go")
        acp.until(lambda: len(heard(tmp)) >= 4 and acp.vt.states[-1] == "idle")
        acp.pump(1)
        assert len(heard(tmp)) == 4 and acp.vt.states[-1] == "idle"


def test_the_same_action_five_times_stops_a_lead(tmp):
    steps = [step for n in range(9) for step in [*shell("git diff main", f"c{n}"), {"sleep": 0.1}]]
    with led(tmp, steps) as acp:
        ready(acp).turn("Go")
        acp.see("Stopped: it did the same thing 5 times in a row (git diff main). Its work is kept. Write to it to go on.")
        acp.state("error")
        acp.turn("Go on")
        acp.see("Nothing more.")
        acp.state("idle")


def test_a_lead_may_do_few_things_often(tmp):
    """The local dev is stopped for that. A lead looks at the same three things all day."""
    steps = [step for n in range(15) for step in shell(("git status", "director-ticket list")[n % 2], f"c{n}")]
    with led(tmp, steps) as acp:
        ready(acp).turn("Go")
        acp.see("Done in")
        assert "Stopped" not in acp.vt.text()


OPENCODE = """#!/bin/sh
if [ "$1" = --version ]; then echo "opencode v$VERSION"; exit; fi
printf %s "$OPENCODE_CONFIG_CONTENT" > "$SEEN"
exec "$PYTHON" "$FAKE" "$@"
"""


@pytest.mark.parametrize("version, before, denied", [
    ("2.6.7", "", True), ("2.6.7", '{"model": "a/b", "policies": [{"action": "tool.use", "resource": "shell:rm *", "effect": "deny"}]}', True),
    ("1.4.0", "", False), ("2.6.7", "not json", False)])
def test_opencode_gets_rules_because_it_does_not_ask(tmp, monkeypatch, version, before, denied):
    program, seen = tmp / "opencode", tmp / "seen.json"
    program.write_text(OPENCODE)
    program.chmod(0o755)
    for key, value in {"VERSION": version, "SEEN": seen, "PYTHON": sys.executable, "FAKE": FAKE, "OPENCODE_CONFIG_CONTENT": before}.items():
        monkeypatch.setenv(key, str(value))
    with led(tmp, shell("git merge x", "c1", "failed", "Blocked by configuration policy") + [{"say": "Blocked."}], agent=(str(program),)) as acp:
        ready(acp).turn("Go")
        acp.see("Use: director-dev land NAME")
        text = seen.read_text()
        if not denied:
            assert text == before
            return
        found = json.loads(text)
        rules = [row["resource"] for row in found["policies"] if row["effect"] == "deny"]
        assert "shell:git merge *" in rules and "shell:git -C * merge *" in rules and "shell:git push *" in rules
        assert not before or (found["model"] == "a/b" and rules[0] == "shell:rm *")
