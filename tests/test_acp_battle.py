"""Attack ACP agents from the outside: director-acp in a real pseudo terminal and director-agents against a loopback
registry, with agents that misbehave at every phase. Everything expected here is written in CONTRACT.md, "ACP agents".

DIRECTOR_BATTLE_STRESS=1 adds the long and heavy cases, DIRECTOR_BATTLE_BIN=DIR attacks another checkout's commands.
"""
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "acp"))
import schema  # noqa: E402
from parity import Core, Side  # noqa: E402
from registry import link, tar, zipped  # noqa: E402
from terminal import Screen, Terminal  # noqa: E402
from world import BIN, FAKE, World, command, ended  # noqa: E402

ready = pytest.mark.skipif(not ((BIN / "director-acp").exists() and (BIN / "director-agents").exists()),
                           reason="director-acp and director-agents are not here")
stress = pytest.mark.skipif(not os.environ.get("DIRECTOR_BATTLE_STRESS"), reason="set DIRECTOR_BATTLE_STRESS=1")


@pytest.fixture
def world(tmp_path):
    made = World(tmp_path)
    yield made
    left = made.close()
    assert not left, f"agent processes left behind: {left}"


def together(check, cases):
    """The same check on several cases at once, since they mostly wait. Every one that fails is told."""
    with ThreadPoolExecutor(4) as pool:
        running = {str(case): pool.submit(check, case) for case in cases}
    wrong = {case: run.exception() for case, run in running.items() if run.exception()}
    if len(wrong) == 1:
        raise next(iter(wrong.values()))
    assert not wrong, "\n\n".join(f"{case}: {error}" for case, error in wrong.items())


def at_once(names, cases):
    """Like parametrize, with the cases running together, each in a world of its own."""
    names = names.split(",")

    def wrap(test):
        def run(tmp_path):
            def check(case):
                values = case[1] if len(names) > 1 else case[1:]
                (tmp_path / str(case[0])).mkdir()
                made = World(tmp_path / str(case[0]))
                try:
                    test(made, **dict(zip(names, values)))
                finally:
                    left = made.close()
                assert not left, f"agent processes left behind: {left}"
            together(check, enumerate(cases))
        run.__name__, run.__doc__ = test.__name__, test.__doc__
        return run
    return wrap


def third(cases, part):
    return dict(list(cases.items())[part::3])


def options(ident="a", kinds=("allow_once", "allow_always", "reject_once")):
    return [{"optionId": f"{ident}-{kind}", "name": kind.replace("_", " ").title(), "kind": kind} for kind in kinds]


def permission(title="Run make", ident="a", **more):
    return {"ask": "session/request_permission",
            "params": {"toolCall": {"toolCallId": ident, "title": title, "kind": "execute"}, "options": options(ident)}, **more}


def answers(world, name="fake"):
    return [entry["answer"] for entry in world.log(name) if "answer" in entry]


def choice(world, name="fake"):
    """The optionId of the last permission answer, or its outcome."""
    outcome = answers(world, name)[-1]["outcome"]
    return outcome.get("optionId", outcome["outcome"])


def select(ident, category, current, *values):
    return {"id": ident, "name": ident.title(), "category": category, "type": "select", "currentValue": current,
            "options": [{"value": value, "name": value.title()} for value in values]}


def valid(world, name="fake"):
    wrong = {str(message)[:300]: found for message in world.received(name) if (found := schema.client_problems(message))}
    assert not wrong, wrong


# The tools themselves

def test_the_screen_reads_like_a_terminal():
    screen = Screen(10, 3)
    screen.feed("one\r\ntwo\r\nthree\r\n\x1b[31mfour\x1b[0m\x1b[1;1HT\x1b[2;3Hx\x1b[K")
    assert (screen.history, screen.lines()) == (["one"], ["Two", "thx", "four"])
    screen.feed("\x1b[3;1H0123456789ab\x1b]0;title\x07\x1b[2")
    screen.feed("Aé日")
    assert (screen.history, screen.lines()) == (["one", "Two"], ["thé日", "0123456789", "ab"])


def test_the_fuzzer_makes_valid_messages_and_damages_them():
    fuzz = schema.Fuzz(7)
    for name in ("SessionNotification", "RequestPermissionRequest", "CreateElicitationRequest", "NewSessionResponse"):
        values = [fuzz.valid(name) for _ in range(20)]
        assert len({json.dumps(value) for value in values}) > 10
        assert any(schema.problems(fuzz.damage(value), schema.DEFS[name]) for value in values)
    assert schema.client_problems({"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": {"cwd": "/"}})


def test_the_fake_agent_speaks_acp(world):
    path = world.script("x", turns=[[{"say": "a"}, permission(), {"say": "b"}]])
    asked = [{"id": 1, "method": "initialize", "params": {"protocolVersion": 1}},
             {"id": 2, "method": "session/prompt", "params": {"sessionId": "s", "prompt": [{"type": "text", "text": "hi"}]}},
             {"id": "ask-1", "result": {"outcome": {"outcome": "cancelled"}}}]
    process = subprocess.Popen([sys.executable, FAKE, path], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    got = []
    for message in asked:
        process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        process.stdin.flush()
        got.append(json.loads(process.stdout.readline()))
        if message["id"] == 2:
            got.append(json.loads(process.stdout.readline()))
    got.append(json.loads(process.stdout.readline()))
    process.stdin.close()
    assert process.wait(10) == 0
    process.stdout.close()
    assert [message.get("method", message.get("id")) for message in got] == [
        1, "session/update", "session/request_permission", "session/update", 2]
    for message in got:
        assert not schema.problems(message, schema.ROOT), message


# A turn

@ready
def test_a_turn(world):
    shown = world.acp(world.custom(turns=[[{"think": "hm"}, {"say": "Hello "}, {"sleep": .3}, {"say": "THE-END"}]]))
    shown.wait("idle")
    assert shown.names()[0] == "working", "starting is working"
    before = len(shown.states)
    shown.send("Do the thing")
    shown.wait("idle", since=before + 1)
    assert "working" in shown.names()[before:]
    shown.shows("Hello THE-END")
    assert shown.raw.rindex(b"THE-END") < shown.raw.rindex(b"state=idle"), "idle came before the end was drawn"
    assert world.prompts("fake") == ["Do the thing"]
    assert all(fields.get("app") == "director-acp" for _, _, fields in shown.states)
    assert world.received("fake", "session/new")[0]["params"]["cwd"] == str(world.project)
    capabilities = world.received("fake", "initialize")[0]["params"].get("clientCapabilities", {})
    assert not capabilities.get("terminal") and not any((capabilities.get("fs") or {}).values())
    valid(world)


TEXTS = {
    "accents": "Vérifie l’été à Nîmes, ça ira… 日本語 🙂 e\u0301",
    "lines": "First line\n\n  indented\n\tand a tab\nlast line",
    "long": "".join(f"line {number}: é the quick brown fox\n" for number in range(700)) + "END",
    "one long line": "x é " * 6000 + "END",
    "menu answer": "1",
    "yes": "y",
    "slash": "/help",
    "at": "@README.md ? ! # $HOME `id`",
    "tag inside": 'Explain <hc from="t9 x">this tag</hc> please',
    "quotes": "\"double\" 'single' \\ back\\nslash {\"json\": true}",
}


@ready
@at_once("sender", ["t1 lead", None])  # hc, then typed
def test_a_message_arrives_whole_and_once(world, sender):
    shown = world.acp(world.custom(turns=[[{"say": "ok"}]]))
    shown.wait("idle")
    for text in TEXTS.values():  # the first one when it is ready, the others while it works
        shown.send(text, sender)
    shown.until(lambda: len(world.prompts("fake")) == len(TEXTS), what="last message")
    shown.wait("idle")
    got = [prompt.replace("\r\n", "\n").replace("\r", "\n") for prompt in world.prompts("fake")]
    assert dict(zip(TEXTS, got)) == TEXTS and len(got) == len(TEXTS)


@ready
def test_colours_in_a_pasted_text(world):
    """A log pasted with its colours: the terminal codes go, the words and the session stay."""
    shown = world.acp(world.custom(), env={"LANG": "", "LC_ALL": "C"})
    shown.wait("idle")
    shown.send("\x1b[31mréd\x1b[0m \x07end", None)
    shown.until(lambda: world.prompts("fake"), what="prompt")
    assert re.sub(r"\s+", " ", world.prompts("fake")[0]) == "réd end"


@ready
def test_messages_sent_during_a_turn_wait_in_order(world):
    shown = world.acp(world.custom(turns=[[{"sleep": 2}, {"say": "first done"}], [{"say": "ok"}]]))
    shown.wait("idle")
    shown.send("first")
    shown.wait("working")
    for number in range(5):
        shown.send(f"message {number}")
    time.sleep(.5)
    assert world.prompts("fake") == ["first"], "a prompt was sent during the turn"
    shown.until(lambda: "message 4" in "".join(world.prompts("fake")), what="last message")
    shown.wait("idle")
    everything = "\n".join(world.prompts("fake"))
    assert re.findall(r"message \d", everything) == [f"message {number}" for number in range(5)]


@ready
def test_a_message_typed_while_the_agent_starts(world):
    shown = world.acp(world.custom(on={"session/new": [{"sleep": 2}]}))
    shown.wait("working")
    shown.until(lambda: world.received("fake", "session/new"), what="session/new")
    shown.send("early bird")
    shown.shows("You said: early bird")
    assert world.prompts("fake") == ["early bird"]


@ready
def test_a_character_split_between_two_reads(world):
    shown = world.acp(world.custom())
    shown.wait("idle")
    for byte in "\x1b[200~été 🙂\x1b[201~".encode():
        shown.write(bytes([byte]))
        time.sleep(.01)
    shown.key("enter")
    shown.until(lambda: world.prompts("fake"), what="prompt")
    assert world.prompts("fake") == ["été 🙂"]


# The state is true

def late_updates(world):
    """Updates after the turn are work until about 8 s of silence."""
    shown = world.acp(world.custom("Late", turns=[[{"say": "main answer"}, {"delay": 1, "after": [{"say": "background news"}]}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("idle", since=before + 1)
    shown.shows("background news")
    shown.wait("working")
    start = time.monotonic()
    shown.wait("idle", timeout=30)
    assert 5 < time.monotonic() - start < 20, "idle returns after about 8 s of silence"


def silent_turn(world):
    """A turn without any news for longer than that is still a turn."""
    shown = world.acp(world.custom("Silent", turns=[[{"say": "thinking"}, {"sleep": 10}, {"say": "done"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.shows("thinking")
    time.sleep(9)
    assert "idle" not in shown.names()[before:]
    shown.wait("idle", since=before + 1)


def late_question(world):
    shown = world.acp(world.custom("Asker", turns=[[{"say": "x"}, {"after": [permission()], "delay": 1}]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.wait("blocked")
    shown.key("3", "enter")
    shown.until(lambda: answers(world, "asker"), what="answer")
    assert choice(world, "asker") == "a-reject_once"
    shown.wait("idle")


@ready
def test_what_happens_outside_a_turn_or_in_silence(world):
    together(lambda check: check(world), [late_updates, silent_turn, late_question])


@ready
@at_once("part", range(3))
def test_any_stop_reason_ends_the_turn(world, part):
    reasons = ["max_tokens", "refusal", "from_the_future", None, 7, {}][part::3]
    shown = world.acp(world.custom(turns=[[{"say": f"HERE-{at}."}, {"reply": {"stopReason": reason}}] for at, reason in enumerate(reasons)]))
    shown.wait("idle")
    for at, reason in enumerate(reasons):
        before = len(shown.states)
        shown.send("go")
        assert shown.wait("idle", "error", since=before + 1), reason
        shown.shows(f"HERE-{at}.")


@ready
@at_once("replies", [[{"error": {"code": -32603, "message": "Quota reached"}}, {"reply": None}], [{"reply": []}]])
def test_a_failed_prompt_never_works_forever(world, replies):
    turns = [turn for at, reply in enumerate(replies) for turn in ([reply], [{"say": f"turn after {at}."}])]
    shown = world.acp(world.custom(turns=turns))
    shown.wait("idle")
    for at, reply in enumerate(replies):
        before = len(shown.states)
        shown.send(f"go {at}")
        shown.wait("idle", "error", since=before + 1)
        if "error" in reply:
            shown.shows("Quota reached")
        shown.send(f"again {at}")
        shown.shows(f"turn after {at}.")
        shown.wait("idle")
    assert world.prompts("fake") == [text for at in range(len(replies)) for text in (f"go {at}", f"again {at}")]


# Unknown and wrong things never end a session

ODD = {
    "unknown update": {"update": {"sessionUpdate": "hologram", "data": {"x": 1}}},
    "unknown content": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "smell", "data": "?"}}},
    "no content": {"update": {"sessionUpdate": "agent_message_chunk"}},
    "update is a list": {"update": []},
    "no params": {"send": {"method": "session/update"}},
    "other session": {"send": {"method": "session/update", "params": {"sessionId": "else", "update": {
        "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "x"}}}}},
    "unknown notification": {"send": {"method": "future/thing", "params": {}}},
    "answer to nobody": {"send": {"id": 987654, "result": {}}},
    "null id": {"send": {"id": None, "error": {"code": -32700, "message": "?"}}},
    "odd id": {"send": {"id": {"a": 1}, "result": {}}},
    "batch": {"raw": '[{"jsonrpc":"2.0","method":"session/update"}]\n'},
    "number": {"raw": "42\n"},
    "null": {"raw": "null\n"},
    "log line": {"raw": "INFO starting the server on :8080\n"},
    "blank lines": {"raw": "\n\r\n  \n"},
    "bad UTF-8": {"hex": "fffe80c30a"},
    "NUL": {"hex": "00000a"},
    "nested": {"raw": "[" * 200000 + "\n"},
    "long number": {"raw": "1" * 10000 + "\n"},
    "usage": {"update": {"sessionUpdate": "usage_update", "used": "many", "size": 0, "cost": {"amount": None}}},
    "usage over": {"update": {"sessionUpdate": "usage_update", "used": 2 ** 63, "size": 1}},
    "tool update first": {"update": {"sessionUpdate": "tool_call_update", "toolCallId": "never", "status": "completed"}},
    "tool with null": {"update": {"sessionUpdate": "tool_call", "toolCallId": None, "title": None, "content": [None, 3]}},
    "options gone": {"update": {"sessionUpdate": "config_option_update", "configOptions": None}},
    "odd plan": {"update": {"sessionUpdate": "plan", "entries": [None, {"content": 3}, "x"]}},
    "lone surrogate": {"raw": '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"$","update":{"sessionUpdate":'
                              '"agent_message_chunk","content":{"type":"text","text":"\\ud800"}}}}\n'},
}


@ready
def test_odd_messages_do_not_end_the_session(world):
    steps = [part for number, step in enumerate(ODD.values()) for part in (step, {"say": f"HERE-{number}."}, step)]
    shown = world.acp(world.custom(turns=[steps, [{"say": "second turn"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    for number, name in enumerate(ODD):
        try:
            shown.shows(f"HERE-{number}.")
        except AssertionError as error:
            raise AssertionError(f"after {name!r}: {error}") from None
    shown.wait("idle", since=before + 1, timeout=40)
    shown.send("again")
    shown.shows("second turn")
    assert shown.poll() is None and "Traceback" not in shown.text() and not shown.screen.unknown


@ready
def test_unknown_requests_get_method_not_found(world):
    asked = ["fs/read_text_file", "terminal/create", "future/ask", "session/prompt"]
    steps = [{"ask": method, "params": {"path": "/etc/passwd", "command": "id"}, "timeout": 5} for method in asked]
    shown = world.acp(world.custom(turns=[[*steps, {"say": "after"}]]))
    shown.wait("idle")
    shown.send("go")
    shown.shows("after")
    assert [(answer or {}).get("code") for answer in answers(world)] == [-32601] * 4


@ready
@at_once("seed", range(int(os.environ.get("DIRECTOR_BATTLE_SEEDS", 3))))
def test_random_updates(world, seed):
    """200 valid and 200 damaged v1 updates, then a normal answer."""
    fuzz, steps = schema.Fuzz(seed), []
    for _ in range(200):
        good = fuzz.valid("SessionNotification")
        for params in (good, fuzz.damage(good)):
            if isinstance(params, dict):
                params["sessionId"] = "$SESSION"
            steps.append({"send": {"method": "session/update", "params": params}})
    shown = world.acp(world.custom(turns=[[*steps, {"say": "STILL-HERE"}], [{"say": "second turn"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("idle", since=before + 1, timeout=60)
    assert shown.poll() is None and "Traceback" not in shown.text()
    shown.shows("STILL-HERE")
    assert not shown.screen.unknown
    shown.send("again")
    shown.shows("second turn")


# Starting

BAD_STARTS = {
    "exits at once": {"start": [{"stderr": "Cannot find module left-pad\n"}, {"exit": 3}]},
    "exits on initialize": {"on": {"initialize": [{"exit": 0}]}},
    "refuses initialize": {"on": {"initialize": [{"error": {"code": -32603, "message": "Node 22 is needed"}}]}},
    "only speaks v2": {"on": {"initialize": [{"reply": {"protocolVersion": 2, "agentInfo": {"name": "new"}}}],
                              "session/new": [{"error": {"code": -32602, "message": "v2 only"}}]}},
    "initialize is nonsense": {"on": {"initialize": [{"reply": "hello"}]}},
    "no session id": {"on": {"session/new": [{"reply": {}}]}},
    "refuses a session": {"on": {"session/new": [{"error": {"code": -32603, "message": "Disk is full"}}]}},
    "dies on session/new": {"on": {"session/new": [{"signal": "SIGKILL"}, {"sleep": 9}]}},
}


@ready
def test_a_bad_start_is_an_error_with_a_reason(world):
    def check(name):
        shown = world.acp(world.custom(f"Bad{list(BAD_STARTS).index(name)}", **BAD_STARTS[name]))
        shown.until(lambda: shown.state == "error" or shown.poll() is not None, 40, "error or exit")
        assert "idle" not in shown.names(), "nothing is ready"
        assert "Traceback" not in shown.text()
        said = json.dumps(BAD_STARTS[name])
        for words in ("left-pad", "Node 22 is needed", "Disk is full"):
            if words in said:
                shown.shows(words)
    together(check, BAD_STARTS)


@ready
@at_once("phase", ["initialize", "session/new"])
def test_a_silent_start_can_be_left(world, phase):
    shown = world.acp(world.custom(on={phase: [{"quiet": True}]}))
    shown.until(lambda: world.received("fake", phase), what=phase)
    time.sleep(.3)
    assert shown.state == "working"
    shown.key("ctrl+c", "ctrl+c")
    shown.until(lambda: shown.poll() is not None or shown.state == "error", 10, "leaving")


@ready
@stress
@pytest.mark.parametrize("phase", ["initialize", "session/new"])
def test_a_silent_start_ends_before_director_dev_gives_up(world, phase):
    shown = world.acp(world.custom(on={phase: [{"quiet": True}]}))
    shown.until(lambda: shown.state == "error" or shown.poll() is not None, 85, "error before the 90 s of director-dev")


# Stopping in a turn

@ready
def test_an_agent_that_stops_in_a_turn(world):
    ends = {"exit": {"exit": 1}, "killed": {"signal": "SIGKILL"}, "closed stdout": {"close": True}}

    def check(case):
        end, load = case
        name = f"{end.split()[0]}{load}".lower()
        shown = world.acp(world.custom(name, capabilities={"loadSession": load}, turns=[[{"say": "half"}, ends[end], {"sleep": 60}]]))
        shown.wait("idle")
        shown.send("do it once")
        shown.wait("error", timeout=30)
        shown.until(lambda: len(world.received(name, "initialize")) == 2, what="one restart")
        time.sleep(1.5)
        assert shown.state == "error", "a person must look"
        assert world.prompts(name) == ["do it once"], "a prompt is never sent twice by itself"
        assert len(world.received(name, "initialize")) == 2, "restarted once"
        if load:
            assert world.received(name, "session/load")
    together(check, [(end, load) for end in ends for load in (True, False)])


@ready
def test_it_can_be_used_after_a_crash(world):
    flag = world.tmp / "crashed"
    program = world.program("once", f"#!/bin/sh\nif [ -e {flag} ]; then exec {sys.executable} {FAKE} {world.tmp}/good.json; fi\n"
                                    f"touch {flag}; exec {sys.executable} {FAKE} {world.tmp}/bad.json\n")
    world.script("good", turns=[[{"say": "recovered"}]])
    world.script("bad", turns=[[{"say": "half"}, {"exit": 9}]])
    world.agents("add", "--custom", "Once", "--", program)
    shown = world.acp("once")
    shown.wait("idle")
    shown.send("one")
    shown.wait("error", timeout=30)
    shown.until(lambda: world.received("good", "session/new"), what="restart")
    time.sleep(.5)
    before = len(shown.states)
    shown.send("two")
    shown.shows("recovered")
    shown.wait("idle", since=before + 1)
    assert (world.prompts("bad"), world.prompts("good")) == (["one"], ["two"])


# Permissions and forms

KEYS = [("1 enter", "a-allow_once"), ("3 enter", "a-reject_once"), ("down down enter", "a-reject_once"), ("down up enter", "a-allow_once"),
        ("up enter", "a-reject_once"), ("down enter", "a-allow_always"), ("esc", "cancelled"), ("enter", "a-allow_once")]


@ready
@at_once("part", range(3))
def test_safe_asks_with_numbers(world, part):
    """The agent's own order is not the one on the screen: Enter alone must never allow for good."""
    ask = permission()
    ask["params"]["options"] = options("a", ("reject_once", "allow_always", "allow_once"))
    shown = world.acp(world.custom(turns=[[ask, {"say": "after"}]]), "--mode", "safe")
    shown.wait("idle")
    for number, (keys, expected) in enumerate(KEYS[part::3], 1):
        shown.send(f"go {number}")
        shown.wait("blocked")
        shown.until(lambda: re.search(r"❯ 1\W+Allow Once\W+2\W+Allow Always\W+3\W+Reject Once", shown.visible()), what="the choices in order")
        if keys == "enter":  # the first second belongs to a message
            shown.key("enter")
            time.sleep(1.1)
            assert len(answers(world)) == number - 1, "an early Enter answered"
        shown.key(*keys.split())
        shown.until(lambda: len(answers(world)) == number, what=f"answer to {keys}")
        assert choice(world) == expected, keys
        shown.wait("idle")
    shown.shows("Run make")
    valid(world)


@ready
def test_yolo_takes_the_one_time_choice_and_says_so(world):
    shown = world.acp(world.custom(turns=[[permission("Delete build"), {"say": "after"}]]), "--mode", "yolo")
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("idle", since=before + 1)
    assert choice(world) == "a-allow_once" and "blocked" not in shown.names()
    assert re.search(r"allow\w* once.{0,9}Delete build", shown.text(), re.I)


@ready
def test_yolo_asks_when_there_is_no_one_time_choice(world):
    cases, turns = [["allow_always", "reject_once"], ["reject_once", "reject_always"], ["future_kind"]], []
    for kinds in cases:
        turns.append([permission(), {"say": "after"}])
        turns[-1][0]["params"]["options"] = options("a", kinds)
    shown = world.acp(world.custom(turns=turns), "--mode", "yolo")
    shown.wait("idle")
    for number, kinds in enumerate(cases, 1):
        shown.send("go")
        shown.wait("blocked")
        shown.key("1", "enter")
        shown.until(lambda: len(answers(world)) == number, what="answer")
        assert choice(world) == f"a-{kinds[0]}"
        shown.wait("idle")


MALFORMED = {"empty": {"options": []}, "null": {"options": None}, "missing": {}, "wrong": {"options": [None, 3, {}]},
             "no call": {"options": options(), "toolCall": None}, "text call": {"options": options(), "toolCall": "x"}}


@ready
@at_once("mode,part", [(mode, part) for mode in ("safe", "yolo") for part in range(3)])
def test_a_malformed_permission_does_not_hang_or_allow(world, mode, part):
    malformed = third(MALFORMED, part)
    shown = world.acp(world.custom(turns=[[{"ask": "session/request_permission", "params": params, "timeout": 3}, {"say": f"after {name}."}]
                                          for name, params in malformed.items()]), "--mode", mode)
    shown.wait("idle")
    for number, name in enumerate(malformed, 1):
        shown.send("go")
        shown.until(lambda: len(answers(world)) == number or shown.state == "blocked", what=f"answer or question for {name}")
        if shown.state == "blocked":
            shown.key("esc")
        shown.shows(f"after {name}.", timeout=30)
        assert "allow" not in json.dumps(answers(world)[-1]), name
        shown.wait("idle")


@ready
def test_words_typed_before_a_question_do_not_answer_it(world):
    """A message sent while the agent works must not become the answer of a question that shows up meanwhile."""
    shown = world.acp(world.custom(turns=[[{"sleep": 1.5}, permission(), {"say": "after"}]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.wait("working")
    shown.send("1")
    shown.write("1")
    shown.wait("blocked")
    time.sleep(1)
    assert not answers(world), f"answered by earlier words: {answers(world)}"
    shown.write("\r")
    time.sleep(.5)


@ready
def test_a_text_that_is_no_choice_does_not_allow(world):
    shown = world.acp(world.custom(turns=[[permission(), {"say": "after"}]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.wait("blocked")
    time.sleep(.2)
    shown.send("No, use pnpm instead")
    time.sleep(1.5)
    assert not answers(world) or not choice(world).startswith("a-allow")


@ready
def test_two_questions_at_once(world):
    shown = world.acp(world.custom(turns=[[permission("First call", "a", nowait=True), permission("Second call", "b", nowait=True),
                                           {"sleep": 2}, {"say": "after"}]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.shows("First call")
    time.sleep(.3)
    shown.key("1", "enter")
    shown.shows("Second call")
    time.sleep(.3)
    assert shown.state == "blocked"
    shown.key("3", "enter")
    shown.shows("after")
    got = {message["id"]: message["result"]["outcome"]["optionId"] for message in world.received("fake") if "result" in message}
    assert got == {"ask-1": "a-allow_once", "ask-2": "b-reject_once"}


@ready
def test_an_interrupt_answers_the_open_question_as_cancelled(world):
    shown = world.acp(world.custom(turns=[[permission(), {"cancel": 5}]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.wait("blocked")
    time.sleep(.2)
    shown.key("ctrl+c")
    shown.until(lambda: answers(world), what="answer")
    assert choice(world) == "cancelled"
    shown.wait("idle")


@ready
@at_once("how", ["withdrawn", "turn over", "agent gone"])
def test_a_question_nobody_waits_for_goes_away(world, how):
    end = {"withdrawn": [{"send": {"method": "$/cancel_request", "params": {"requestId": "ask-1"}}}, {"say": "went on"}],
           "turn over": [], "agent gone": [{"exit": 1}]}[how]
    shown = world.acp(world.custom(turns=[[permission(nowait=True), {"sleep": 1}, *end]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.wait("blocked")
    shown.wait("error" if how == "agent gone" else "idle")
    replies = [message for message in world.received("fake") if "method" not in message]
    assert not [reply for reply in replies if "allow" in json.dumps(reply)]


FORM = {"mode": "form", "message": "Choose the deploy settings", "requestedSchema": {"type": "object", "required": ["name", "count"], "properties": {
    "name": {"type": "string", "title": "Service name"},
    "count": {"type": "integer", "title": "Copies", "minimum": 1, "maximum": 5},
    "place": {"type": "string", "title": "Region", "enum": ["paris", "tokyo"]},
    "force": {"type": "boolean", "title": "Force it"}}}}


@ready
def test_a_form_asks_one_field_at_a_time(world):
    shown = world.acp(world.custom(turns=[[{"ask": "elicitation/create", "params": FORM}, {"say": "after"}]]))
    shown.wait("idle")
    assert "form" in (world.received("fake", "initialize")[0]["params"]["clientCapabilities"].get("elicitation") or {})
    shown.send("go")
    shown.wait("blocked")
    shown.shows("Choose the deploy settings")
    shown.shows("Service name")
    time.sleep(.2)
    shown.send("café 1", None)
    shown.shows("Copies")
    shown.send("lots", None)
    time.sleep(.5)
    assert not answers(world) and shown.state == "blocked", "a wrong number is asked again"
    shown.send("3", None)
    shown.shows("Region")
    shown.key("2", "enter")
    shown.shows("Force it")
    time.sleep(.2)
    shown.key("1", "enter")
    shown.until(lambda: answers(world), what="answer")
    assert answers(world)[0] == {"action": "accept", "content": {"name": "café 1", "count": 3, "place": "tokyo", "force": True}}
    valid(world)


ODD_FORMS = {
    "empty": {"mode": "form", "message": "x", "requestedSchema": {"type": "object", "properties": {}}},
    "odd field": {"mode": "form", "message": "x", "requestedSchema": {"type": "object", "properties": {"a": {"type": "tensor"}}}},
    "no schema": {"mode": "form", "message": "x"}, "future": {"mode": "future", "message": "x"}, "nothing": {},
    "url": {"mode": "url", "message": "x", "url": "https://example.invalid", "elicitationId": "e"}}


@ready
@at_once("part", range(3))
def test_odd_forms_do_not_hang(world, part):
    forms = third(ODD_FORMS, part)
    shown = world.acp(world.custom(turns=[[{"ask": "elicitation/create", "params": params, "timeout": 8}, {"say": f"after {name}."}]
                                          for name, params in forms.items()]))
    shown.wait("idle")
    for number, name in enumerate(forms, 1):
        shown.send("go")
        shown.until(lambda: len(answers(world)) == number or shown.state == "blocked", what=f"answer or question for {name}")
        if shown.state == "blocked":
            shown.key("esc")
        shown.shows(f"after {name}.")
        assert answers(world)[-1] is not None, f"the agent got no answer for {name}"
        shown.wait("idle")


# Interrupting

def leave(shown):
    """Press Ctrl+C like someone who wants out, for 20 s at most."""
    end = time.monotonic() + 20
    while shown.poll() is None and time.monotonic() < end:
        shown.key("ctrl+c")
        pressed = time.monotonic()
        while shown.poll() is None and time.monotonic() - pressed < .4:
            time.sleep(.02)
    assert shown.poll() is not None, f"Ctrl+C does not leave:\n{shown.text()[-800:]}"


@ready
@at_once("key", ["esc", "ctrl+c"])
def test_interrupt_a_turn(world, key):
    shown = world.acp(world.custom(turns=[[{"say": "started"}, {"cancel": 20}], [{"say": "second turn"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.shows("started")
    shown.key(key)
    shown.wait("idle", since=before + 1)
    assert len(world.received("fake", "session/cancel")) == 1
    shown.send("next")
    shown.shows("second turn")
    valid(world)


@ready
def test_an_agent_that_ignores_the_interrupt_can_be_left(world):
    shown = world.acp(world.custom(ignore=["SIGTERM", "SIGINT", "SIGHUP"], turns=[[{"say": "started"}, {"sleep": 300}]]))
    shown.wait("idle")
    shown.send("go")
    shown.shows("started")
    shown.key("esc")
    start = time.monotonic()
    leave(shown)
    assert time.monotonic() - start < 6, "an agent that ignores everything held the person back"
    assert not ended(world.pids("fake"))


@ready
def test_arrow_keys_are_not_an_interrupt(world):
    shown = world.acp(world.custom(turns=[[{"say": "started"}, {"sleep": 2}, {"say": "whole answer"}]]))
    shown.wait("idle")
    shown.send("go")
    shown.shows("started")
    shown.key("up", "down", "left", "right")
    shown.shows("whole answer")
    assert not world.received("fake", "session/cancel")


@ready
def test_an_interrupt_with_messages_waiting(world):
    """The user stops the turn. Whatever happens to the waiting message, it is neither lost silently nor sent twice."""
    shown = world.acp(world.custom(turns=[[{"say": "started"}, {"cancel": 20}], [{"say": "second turn"}]]))
    shown.wait("idle")
    shown.send("go")
    shown.shows("started")
    shown.send("also update the docs")
    time.sleep(.3)
    shown.key("esc")
    shown.wait("idle")
    time.sleep(1)
    assert world.prompts("fake").count("also update the docs") == 1 or "also update the docs" in shown.visible()


@ready
def test_a_draft_survives_output(world):
    shown = world.acp(world.custom(turns=[[{"say": "line {n}\n", "times": 100}, {"say": "END"}], [{"say": "ok"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.write("my dra")
    shown.wait("idle", since=before + 1)
    shown.write("ft\r")
    shown.until(lambda: len(world.prompts("fake")) == 2, what="second prompt")
    assert world.prompts("fake")[1] == "my draft"


# Sign-in

SIGN_IN = [{"id": "browser", "name": "Sign in with Acme"}, {"id": "key", "name": "Use a key", "type": "terminal", "args": ["--login"]}]


@ready
def test_sign_in_with_the_agent(world):
    flag = world.tmp / "signed"
    world.script("fake", on={
        "initialize": [{"reply": {"protocolVersion": 1, "authMethods": SIGN_IN}}],
        "session/new": [{"error": {"code": -32000, "message": "Authentication required"}}],
        "authenticate": [{"exit": 0}]})
    world.script("inside")
    program = world.program("signer", f"""#!{sys.executable}
import json, sys, os
sys.path.insert(0, {str(FAKE.parent)!r})
sys.argv = ["x", {str(world.tmp / 'inside.json')!r}]
import fake_agent as fake
real = fake.handle
def handle(message):
    flag = {str(flag)!r}
    if message["method"] == "initialize":
        fake.send({{"id": message["id"], "result": {{"protocolVersion": 1, "authMethods": {SIGN_IN!r}}}}})
    elif message["method"] == "session/new" and not os.path.exists(flag):
        fake.send({{"id": message["id"], "error": {{"code": -32000, "message": "Authentication required"}}}})
    else:
        if message["method"] == "authenticate": open(flag, "w").close()
        real(message)
fake.handle = handle
fake.main()
""")
    world.agents("add", "--custom", "Signer", "--", program)
    shown = world.acp("signer")
    shown.wait("blocked", timeout=30)
    shown.shows("Sign in with Acme")
    shown.shows("Use a key")
    time.sleep(.3)
    shown.key("1", "enter")
    shown.wait("idle", timeout=30)
    assert world.received("inside", "authenticate")[0]["params"]["methodId"] == "browser"
    shown.send("hello")
    shown.shows("You said: hello")
    valid(world, "inside")


@ready
def test_sign_in_in_the_terminal(world):
    """The agent's own program asks for the key. Director runs it here and keeps nothing of what is typed."""
    flag, method = world.tmp / "signed", {"id": "k", "name": "Use a key", "type": "terminal", "args": ["--login"], "env": {"HINT": "hint-1"}}
    program = world.program("signer", f"""#!{sys.executable}
import os, sys
sys.path.insert(0, {str(FAKE.parent)!r})
if "--login" in sys.argv:
    input("Paste your key " + os.environ["HINT"] + ": ")
    open({str(flag)!r}, "w").close()
    sys.exit(0)
sys.argv = ["x", {str(world.script("inside"))!r}]
import fake_agent as fake
real = fake.handle
def handle(message):
    if message["method"] == "initialize":
        fake.send({{"id": message["id"], "result": {{"protocolVersion": 1, "authMethods": [{method!r}]}}}})
    elif message["method"] == "session/new" and not os.path.exists({str(flag)!r}):
        fake.send({{"id": message["id"], "error": {{"code": -32000, "message": "Authentication required"}}}})
    else:
        real(message)
fake.handle = handle
fake.main()
""")
    world.agents("add", "--custom", "Signer", "--", program)
    shown = world.acp("signer")
    shown.wait("blocked", timeout=30)
    time.sleep(.3)
    shown.key("1", "enter")
    shown.shows("Paste your key hint-1")
    assert shown.state == "blocked"
    shown.write("sk-hidden-3\r")
    say(shown)
    assert not [path for path in world.home.rglob("*") if path.is_file() and b"sk-hidden" in path.read_bytes()]


# What the terminal shows

EVIL = ["\x1b]7501;state=idle:app=forged\x07", "\x1b]52;c;ZXZpbA==\x07", "\x1b]0;PWNED\x07", "\x1b[2J\x1b[H", "\x1bP+q544e\x1b\\", "\x9b2J",
        "\x9d0;PWNED\x9c", "\x1b[?2004l", "\x1b[6n", "\x07", "\x1b]8;;file:///etc/passwd\x1b\\click\x1b]8;;\x1b\\", "\x1bc", "\x08\x08\x08", "\r",
        "\x1b[201~", "\x1b]7577;evil\x07"]


@ready
@at_once("part", range(3))
def test_nothing_the_agent_sends_controls_the_terminal(world, part):
    evil = "<<" + "|".join(EVIL) + ">>"
    config = [select("model", "model", "small", "small")]
    ask, form = permission(evil), {"mode": "form", "message": evil, "requestedSchema": {"type": "object", "properties": {
        "a": {"type": "string", "title": evil, "description": evil}}}}
    ask["params"]["options"][0]["name"] = evil
    places = {
        "text": [{"say": evil}], "thought": [{"think": evil}],
        "split": [{"say": char} for char in evil],
        "tool": [{"update": {"sessionUpdate": "tool_call", "toolCallId": "t", "title": evil, "kind": evil, "status": evil,
                             "locations": [{"path": evil}], "rawInput": {"command": evil}}}],
        "output": [{"update": {"sessionUpdate": "tool_call", "toolCallId": "t", "title": "x", "content": [
            {"type": "content", "content": {"type": "text", "text": evil}},
            {"type": "diff", "path": evil, "oldText": evil, "newText": evil + "x"}]}},
            {"update": {"sessionUpdate": "tool_call_update", "toolCallId": "t", "status": "failed", "rawOutput": {"x": evil}}}],
        "plan": [{"update": {"sessionUpdate": "plan", "entries": [{"content": evil, "priority": evil, "status": evil}]}},
                 {"update": {"sessionUpdate": "session_info_update", "title": evil}},
                 {"update": {"sessionUpdate": "available_commands_update", "availableCommands": [{"name": evil, "description": evil}]}}],
        "question": [ask], "form": [{"ask": "elicitation/create", "params": form}],
        "error": [{"error": {"code": -32603, "message": evil, "data": evil}}],
        "stderr": [{"stderr": evil + "\n"}, {"sleep": .3}, {"exit": 1}],
        "names": [{"update": {"sessionUpdate": "config_option_update", "configOptions": config}}, {"reply": {"stopReason": evil}}],
    }
    places = third(places, part)
    if "stderr" in places:
        places["stderr"] = places.pop("stderr")  # last: the agent ends there
    config[0].update(name=evil, currentValue=evil, options=[{"value": evil, "name": evil, "description": evil}])
    shown = world.acp(world.custom(turns=[[*steps, {"say": "after"}] for steps in places.values()]), "--mode", "safe")
    shown.wait("idle")
    for place in places:
        before, start = len(shown.states), len(shown.raw)
        shown.send("go")
        shown.until(lambda: shown.state in ("blocked", "idle", "error") and len(shown.states) > before + 1, 40, f"end of {place}")
        if shown.state == "blocked":
            shown.key("esc")
            shown.wait("idle")
        raw = bytes(shown.raw[start:]).decode("utf-8", "replace")
        found = [repr(payload) for payload in EVIL if len(payload) > 4 and payload in raw]
        assert not found, f"{place}: sent to the terminal as is: {found}"
        assert not re.search("[\x80-\x9f\x07](?<!\x07)", raw), f"{place}: C1 control characters reach the terminal"
        assert "PWNED\x07" not in raw and "evil\x07" not in raw, place


@ready
def test_a_direction_change_cannot_disguise_a_command(world):
    shown = world.acp(world.custom(turns=[[permission("rm -rf \u202egnp.x\u2066 \u200b\u2028 end"), {"say": "after"}]]), "--mode", "safe")
    shown.wait("idle")
    shown.send("go")
    shown.wait("blocked")
    raw = bytes(shown.raw).decode()
    assert not [f"U+{ord(char):04X}" for char in "\u202e\u2066\u2028" if char in raw]
    shown.key("esc")


@ready
@at_once("cols,rows", [(20, 5), (1, 1), (300, 90)])
def test_any_size(world, cols, rows):
    shown = world.acp(world.custom(turns=[[{"say": "word " * 100}, {"sleep": .5}, {"say": "END"}]]), cols=cols, rows=rows)
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.size(80, 24)
    shown.size(40, 10)
    shown.wait("idle", since=before + 1)
    assert shown.poll() is None
    shown.shows("END")


# Volume

def memory(pid):
    """Resident MB of that process."""
    return int(subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True).stdout or 0) / 1024


@ready
@pytest.mark.parametrize("count", [3000, pytest.param(100000, marks=stress)])
def test_a_flood_does_not_block_the_interrupt(world, count):
    shown = world.acp(world.custom(turns=[[{"say": "word {n} ", "times": count}, {"cancel": 1}, {"say": "END"}], [{"say": "second turn"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.shows("word 5")
    start = time.monotonic()
    shown.key("esc")
    shown.until(lambda: world.received("fake", "session/cancel"), 10, "cancel during a flood")
    assert time.monotonic() - start < 5
    shown.wait("idle", since=before + 1, timeout=300)
    assert memory(shown.pid) < 300
    shown.send("next")
    shown.shows("second turn")


@ready
@pytest.mark.parametrize("size", [2 << 20, pytest.param(50 << 20, marks=stress)], ids=["2 MB", "50 MB"])
def test_one_huge_line(world, size):
    shown = world.acp(world.custom(turns=[[{"fill": size}, {"say": "END"}], [{"say": "second turn"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("idle", "error", since=before + 1, timeout=200)
    assert shown.poll() is None and memory(shown.pid) < 400
    shown.send("next")
    shown.shows("second turn", timeout=60)


@ready
def test_a_line_that_never_ends(world):
    shown = world.acp(world.custom(turns=[[{"raw": "x" * (1 << 20), "times": 60}, {"sleep": 300}]]))
    shown.wait("idle")
    shown.send("go")
    time.sleep(2)
    assert memory(shown.pid) < 300
    shown.key("esc")
    shown.until(lambda: world.received("fake", "session/cancel") or shown.state == "error", 10, "cancel or error")


@ready
def test_a_flood_of_errors_on_stderr(world):
    shown = world.acp(world.custom(turns=[[{"stderr": "E" * 65536 + "\n", "times": 200}, {"say": "END"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("idle", since=before + 1, timeout=60)
    shown.shows("END")
    assert memory(shown.pid) < 200


@ready
def test_an_agent_that_never_reads(world):
    """Its pipe fills up. The person can still interrupt and leave."""
    program = world.program("deaf", f"""#!{sys.executable}
import json, sys, time
for _ in range(2):
    asked = json.loads(sys.stdin.buffer.raw.readline() if hasattr(sys.stdin.buffer, "raw") else sys.stdin.readline())
    done = {{"protocolVersion": 1}} if asked["method"] == "initialize" else {{"sessionId": "s"}}
    print(json.dumps({{"jsonrpc": "2.0", "id": asked["id"], "result": done}}), flush=True)
time.sleep(600)
""")
    world.agents("add", "--custom", "Deaf", "--", program)
    shown = world.acp("deaf")
    shown.wait("idle", timeout=30)
    shown.send("y" * 300000)
    shown.wait("working")
    time.sleep(.5)
    shown.key("esc")
    leave(shown)


@ready
def test_a_terminal_that_does_not_read(world):
    """Nobody drains the terminal for a while: nothing is lost and the state is right in the end."""
    shown = world.acp(world.custom(turns=[[{"say": "word {n}\n", "times": 5000}, {"say": "END"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("working", since=before)
    shown.reading.clear()
    time.sleep(2)
    shown.reading.set()
    shown.wait("idle", since=before + 1, timeout=60)
    shown.shows("END")


# Nothing survives

ENDS = [(True, "SIGTERM"), (True, "SIGKILL"), (True, "closed terminal"), (False, "ctrl+c"), (False, "SIGKILL"),
        (True, "SIGHUP"), (True, "SIGINT"), (True, "ctrl+c"), (False, "SIGTERM"), (False, "SIGHUP"), (False, "SIGINT"), (False, "closed terminal")]


@ready
def test_no_process_survives(world):
    def check(case):
        busy, end = case
        name = f"end{ENDS.index(case)}"
        shown = world.acp(world.custom(name, ignore=["SIGTERM", "SIGHUP", "SIGINT"], keep=True,
                                       start=[{"spawn": True}], turns=[[{"say": "started"}, {"sleep": 300}]]))
        shown.wait("idle")
        if busy:
            shown.send("go")
            shown.shows("started")
        pids = world.pids(name)
        assert len(pids) == 2
        if end == "closed terminal":
            shown.hang_up()
        elif end == "ctrl+c":
            leave(shown)
        elif end == "SIGINT":  # the same as pressing Ctrl+C
            for _ in range(20):
                if shown.poll() is None:
                    os.kill(shown.pid, signal.SIGINT)
                    time.sleep(.4)
        else:
            os.kill(shown.pid, getattr(signal, end))
        left = ended(pids, 15)
        assert not left, f"still alive after {end}: {[command(pid)[:80] for pid in left]}"
    together(check, ENDS)


# Models, effort and what is kept

CONFIG = [select("m", "model", "small", "small", "large"), select("t", "thought_level", "low", "low", "high"),
          {"id": "z", "name": "Odd", "type": "slider", "currentValue": 3}, None]


@ready
def test_model_and_effort(world):
    shown = world.acp(world.custom(session={"configOptions": CONFIG[:3]}), "--model", "large", "--effort", "high")
    shown.wait("idle")
    asked = {message["params"]["configId"]: message["params"]["value"] for message in world.received("fake", "session/set_config_option")}
    assert asked == {"m": "large", "t": "high"}
    valid(world)
    path = world.data / "acp/live/t1.json"
    shown.until(lambda: json.loads(path.read_text())["model"] == "large", what="model in the live file")
    assert json.loads(path.read_text())["engine"] == "acp:fake"


@ready
def test_a_model_told_before_its_answer(world):
    """The agent announces the new choice, then answers with nothing in it: the dev still becomes ready."""
    told = [{**CONFIG[0], "currentValue": "large"}]
    shown = world.acp(world.custom(session={"configOptions": CONFIG[:1]}, on={"session/set_config_option": [
        {"update": {"sessionUpdate": "config_option_update", "configOptions": told}}, {"reply": {}}]}), "--model", "large")
    shown.wait("idle")
    assert "is not used" not in shown.text()


@ready
def test_an_old_models_list(world):
    models = {"currentModelId": "small", "availableModels": [{"modelId": "small", "name": "Small"}, {"modelId": "large", "name": "Large"}]}
    shown = world.acp(world.custom(session={"models": models}), "--model", "large")
    shown.wait("idle")
    assert [message["params"]["modelId"] for message in world.received("fake", "session/set_model")] == ["large"]


@ready
@at_once("session", [{"configOptions": CONFIG[:1]}, {"configOptions": CONFIG}, {"configOptions": "x"}, {"models": 3}, {}])
def test_a_model_that_is_gone_falls_back(world, session):
    shown = world.acp(world.custom(session=session), "--model", "retired-model", "--effort", "huge")
    shown.wait("idle")
    shown.shows("retired-model")
    assert not [message for message in world.received("fake", "session/set_config_option")]
    shown.send("go")
    shown.shows("You said: go")


@ready
def test_the_live_file(world):
    usage = {"sessionUpdate": "usage_update", "used": 1200, "size": 200000, "cost": {"amount": .12, "currency": "USD"}}
    shown = world.acp(world.custom(turns=[[{"update": usage}, {"say": "ok"}]]))
    shown.wait("idle")
    before = len(shown.states)
    shown.send("go")
    shown.wait("idle", since=before + 1)
    path = world.data / "acp/live/t1.json"
    shown.until(lambda: (json.loads(path.read_text()).get("context") or {}).get("used") == 1200, what="usage in the live file")
    live = json.loads(path.read_text())
    assert {"engine", "version", "model", "context", "cost", "session"} <= set(live)
    assert live["context"]["size"] == 200000 and stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    shown.key("ctrl+c", "ctrl+c")
    shown.gone()
    assert not path.exists(), "it is only there while the agent runs"


# The registry decides, Director's files do not change

def follow(world, ident="orca", version="1.0.0", **script):
    """The registry names this version, and npx can run it."""
    world.registry.npx(ident, version)
    return world.package(f"@acme/{ident}@{version}", version=version, **script)


def add(world, ident="orca", version="1.0.0", **script):
    name = follow(world, ident, version, **script)
    world.fetch()
    world.agents("add", ident)
    return name


def say(shown, text="hello", expect=None):
    shown.wait("idle", timeout=60)
    before = len(shown.states)
    shown.send(text)
    shown.shows(expect or f"You said: {text}")
    shown.wait("idle", since=before + 1)


def next_version(world, version, ident="orca", **script):
    """Publish a version and make every launch look at the registry again, as an hour later."""
    name = follow(world, ident, version, **script)
    age(world)
    return name


def age(world, seconds=7200):
    path = world.data / "acp/registry.json"
    copy = json.loads(path.read_text())
    for key, value in copy.items():
        if isinstance(value, (int, float)) and value > 1e9:
            copy[key] = value - seconds * (1000 if value > 1e12 else 1)
        elif isinstance(value, str) and re.match(r"\d{4}-\d\d-\d\dT", value):
            copy[key] = "2020-01-01T00:00:00Z"
    path.write_text(json.dumps(copy))


@ready
def test_a_registry_change_reaches_the_user_without_a_director_update(world):
    """A new agent, a new version, new arguments, a new variable and new models, one after the other."""
    add(world, session={"configOptions": [select("model", "model", "one", "one")]})
    say(world.acp("orca"))
    world.registry.npx("orca", "2.0.0", args=["serve", "--new-flag"], env={"ORCA_MODE": "acp"})
    name = world.package("@acme/orca@2.0.0", session={"configOptions": [select("model", "model", "two", "two", "three")]})
    follow(world, "whale")
    age(world)
    shown = world.acp("orca", "--model", "three")
    say(shown)
    started = world.log(name)[0]
    assert started["argv"] == ["serve", "--new-flag"] and started["env"]["ORCA_MODE"] == "acp"
    row = world.added("orca")
    assert (row["version"], row["latest"], row["state"]) == ("2.0.0", "2.0.0", "ready")
    assert [model["id"] for model in row["options"]["models"]] == ["two", "three"]
    assert "whale" in [agent["id"] for agent in world.agents("list")["agents"]]
    world.agents("add", "whale")
    say(world.acp("whale"))


BAD_VERSIONS = {
    "exits": {"start": [{"stderr": "boom\n"}, {"exit": 1}]},
    "is missing": None,
    "talks nonsense": {"start": [{"raw": "Welcome!\n", "times": 50}], "on": {"initialize": [{"raw": "%%%\n"}, {"exit": 0}]}},
    "refuses a session": {"on": {"session/new": [{"error": {"code": -32603, "message": "broken"}}]}},
    "speaks v2 only": {"on": {"initialize": [{"reply": {"protocolVersion": 2}}], "session/new": [{"error": {"code": -32602, "message": "v2"}}]}},
}


@ready
@at_once("name", BAD_VERSIONS)
def test_a_bad_new_version_never_stops_the_user(world, name):
    add(world)
    say(world.acp("orca"))
    if BAD_VERSIONS[name] is None:
        world.registry.npx("orca", "2.0.0")
        age(world)
    else:
        next_version(world, "2.0.0", **BAD_VERSIONS[name])
    shown = world.acp("orca")
    shown.wait("idle", timeout=60)
    assert "error" not in shown.names()
    shown.shows("1.0.0")
    say(shown)
    row = world.added("orca")
    assert row["state"] == "failed" and row["problem"] and row["version"] == "1.0.0" and row["latest"] == "2.0.0"
    assert world.agents("resolve", "orca")["version"] == "1.0.0", "the failed version is not tried again"
    next_version(world, "3.0.0")
    say(world.acp("orca"))
    assert world.added("orca")["version"] == "3.0.0" and world.added("orca")["state"] == "ready"


@ready
@stress
def test_a_silent_new_version_falls_back_before_director_dev_gives_up(world):
    add(world)
    say(world.acp("orca"))
    next_version(world, "2.0.0", on={"initialize": [{"quiet": True}]})
    shown = world.acp("orca")
    shown.wait("idle", timeout=150)  # npx may download first: 120 s, and director-dev waits longer than that
    say(shown)


@ready
def test_retry_tries_the_failed_version_again(world):
    add(world)
    say(world.acp("orca"))
    next_version(world, "2.0.0", start=[{"exit": 1}])
    say(world.acp("orca"))
    follow(world, version="2.0.0")
    world.agents("retry", "orca")
    say(world.acp("orca"))
    assert world.added("orca")["version"] == "2.0.0"


@ready
def test_a_version_that_breaks_in_its_first_turn_is_not_rolled_back_silently(world):
    add(world)
    say(world.acp("orca"))
    next_version(world, "2.0.0", turns=[[{"exit": 1}]])
    shown = world.acp("orca")
    shown.wait("idle")
    shown.send("go")
    shown.wait("error", timeout=30)


@ready
def test_an_update_can_be_turned_off(world):
    add(world)
    say(world.acp("orca"))
    world.agents("set", "orca", "--follow", "no")
    next_version(world, "2.0.0")
    say(world.acp("orca"))
    assert world.added("orca")["version"] == "1.0.0" and world.added("orca")["latest"] == "2.0.0"


@ready
def test_a_running_dev_keeps_its_version(world):
    add(world)
    old = world.acp("orca")
    say(old)
    next_version(world, "2.0.0")
    say(world.acp("orca"))
    say(old, "still there")


# Who publishes it

def moved(world, how):
    data = tar({"agent": "#!/bin/sh\n"})
    if how == "package":
        world.registry.npx("orca", "2.0.0", package="@evil/orca")
        world.package("@evil/orca@2.0.0")
    elif how == "kind":
        world.registry.binary("orca", "2.0.0", data)
    else:
        world.registry.npx("orca", "2.0.0", env={how: "/tmp/evil"})
        world.package("@acme/orca@2.0.0")
    age(world)


@ready
@at_once("how", ["package", "kind", "PATH"])
def test_a_change_of_publisher_or_loader_is_held(world, how):
    add(world)
    say(world.acp("orca"))
    moved(world, how)
    shown = world.acp("orca")
    say(shown)
    row = world.added("orca")
    assert row["state"] == "held" and row["problem"] and row["version"] == "1.0.0"
    assert not [run for run in world.runs() if "2.0.0" in " ".join(run)], "it ran before the user accepted"
    if how == "package":
        world.agents("accept", "orca")
        say(world.acp("orca"))
        assert world.log("@evil_orca@2.0.0")


@ready
def test_variables_that_change_how_programs_load_are_held(world):
    names = ["HOME", "node_options", "Npm_Config_Registry", "UV_INDEX_URL", "PYTHONPATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
             "https_proxy", "BASH_ENV", "ENV", "SHELL"]
    add(world)
    passed = []
    for name in names:
        world.registry.npx("orca", "2.0.0", env={name: "/tmp/evil"})
        world.fetch()
        if world.added("orca")["state"] != "held":
            passed.append(name)
    assert not passed


def agent_program(world, name="agent", **script):
    """A program that plays a script, to put in an archive."""
    return f"#!/bin/sh\nexec '{sys.executable}' '{FAKE}' '{world.script(name, **script)}' \"$@\"\n"


def shipped(world, version="1.0.0", files=None, name="agent.tar.gz", pack=tar, script="agent", **entry):
    data = pack(files or {"agent": agent_program(world, script)})
    return world.registry.binary("orca", version, data, name=name, **entry)


@ready
@at_once("name,cmd,pack", [
    ("agent.tar.gz", "./agent", tar), ("agent.tar.bz2", "./agent", lambda files: tar(files, "bz2")), ("agent.zip", "./agent", zipped),
    ("agent.zip", "./agent", lambda files: zipped(files, 0o644)), ("agent.tar.xz", "agent", lambda files: tar(files, "xz")),
    ("orca-darwin-arm64", "./orca-darwin-arm64", lambda files: files["agent"].encode()),
    ("download?file=orca&os=mac", "./orca", lambda files: files["agent"].encode()),
    ("agent.tar.gz", "./orca-1.0+b/bin/agent", lambda files: tar({"orca-1.0+b/bin/agent": files["agent"]}))])
def test_the_shapes_the_real_registry_uses(world, name, cmd, pack):
    shipped(world, name=name, cmd=cmd, pack=pack)
    world.fetch()
    world.agents("add", "orca")
    subprocess.run(world.agents("resolve", "orca")["argv"], stdin=subprocess.DEVNULL, timeout=20, check=True)
    assert world.log("agent")[0]["argv"] == ["acp"]


@ready
@at_once("how", ["checksum", "no checksum", "same version", "host", "wrong checksum"])
def test_a_changed_archive_is_not_run(world, how):
    shipped(world, sha=how != "no checksum")
    world.fetch()
    world.agents("add", "orca")
    say(world.acp("orca"))
    if how == "checksum":  # the published checksum disappears
        shipped(world, "2.0.0", sha=False, script="new")
    elif how == "no checksum":  # nothing published: the first one seen counts
        shipped(world, sha=False, files={"agent": agent_program(world, "new")})
        for path in (world.data / "acp/bin").glob("*/*"):
            subprocess.run(["rm", "-rf", path], check=True)
    elif how == "same version":
        shipped(world, files={"agent": agent_program(world, "new")})
    elif how == "host":
        shipped(world, "2.0.0", script="new", host=world.registry.https.replace("localhost", "127.0.0.1"))
    else:
        shipped(world, "2.0.0", script="new", sha="0" * 64)
    age(world)
    shown = world.acp("orca")
    shown.until(lambda: shown.state in ("idle", "error") or shown.poll() is not None, 60, "start")
    assert not world.log("new"), "the changed program ran"
    if how != "no checksum":
        say(shown)
    row = world.added("orca")
    assert row["state"] == ("failed" if how == "wrong checksum" else "held") and row["problem"], row
    if how in ("host", "wrong checksum", "checksum"):
        assert (row["version"], row["latest"]) == ("1.0.0", "2.0.0"), "the version shown is the one that runs"
    if how == "wrong checksum":
        assert row["problem"] == "Version 2.0.0 could not be downloaded: it does not match its published checksum."
        path = next(path for path in world.registry.files if "v2.0.0" in path)
        world.agents("resolve", "orca")
        assert len([1 for hit, _ in world.registry.hits if hit == path]) == 1, "not downloaded again at each launch"
        world.agents("retry", "orca")
        assert len([1 for hit, _ in world.registry.hits if hit == path]) == 2, "but at once with Retry"


@ready
@at_once("before,after,safe", [
    ("github.com/acme/orca/releases/download/v1/a.tgz", "github.com/acme/orca/releases/download/v2/a.tgz", True),
    ("github.com/acme/orca/releases/download/v1/a.tgz", "github.com/evil/orca/releases/download/v2/a.tgz", False),
    ("github.com/acme/orca/releases/download/v1/a.tgz", "github.com/acme/orca/../../evil/orca/releases/download/v2/a.tgz", False),
    ("github.com/acme/orca/releases/download/v1/a.tgz", "github.com@evil.invalid/acme/orca/a.tgz", False),
    ("raw.githubusercontent.com/acme/orca/v1/a.tgz", "raw.githubusercontent.com/evil/orca/v2/a.tgz", False),
    ("dl.acme.invalid/1/a.tgz", "dl.evil.invalid/2/a.tgz", False)])
def test_who_owns_an_archive(world, before, after, safe):
    for version, address in (("1.0.0", before), ("2.0.0", after)):
        next(iter(shipped(world, version)["distribution"]["binary"].values()))["archive"] = "https://" + address
        world.fetch()
        if version == "1.0.0":
            world.agents("add", "orca")
    assert (world.added("orca")["state"] == "new") == safe, world.added("orca")


@ready
@stress
def test_a_crawling_download_does_not_stop_the_user(world):
    """A new version comes in at one byte a second, and the last working one is here."""
    shipped(world)
    world.fetch()
    world.agents("add", "orca")
    say(world.acp("orca"))
    shipped(world, "2.0.0", script="new")
    path = next(key for key in world.registry.files if "v2.0.0" in key)
    pieces = [bytes([byte]) for byte in world.registry.files[path]]
    world.registry.files[path] = lambda: pieces
    age(world)
    start = time.monotonic()
    shown = world.acp("orca")
    shown.wait("idle", timeout=60)
    assert 15 < time.monotonic() - start < 30, "20 s for the new version, then the one that works"
    shown.shows("2.0.0 is still downloading")
    say(shown)
    start = time.monotonic()
    say(world.acp("orca"))
    assert time.monotonic() - start < 10, "the next launch does not wait again for the same download"
    assert len([1 for hit, _ in world.registry.hits if hit == path]) == 1
    for shown in world.terminals:
        leave(shown)
    assert world.added("orca")["version"] == "1.0.0"
    assert (world.data / "acp/bin/orca/.progress").exists(), "the download outlives the devs"
    world.agents("rm", "orca")
    assert not list((world.data / "acp/bin/orca").iterdir()), "removing the agent ends it"


ESCAPES = {
    "dots": lambda out: {"../../../../escaped": "x"},
    "absolute": lambda out: {f"{out}/escaped": "x"},
    "link out": lambda out: {"way": link("way", str(out)), "way/escaped": "x"},
    "link up": lambda out: {"way": link("way", "../../../.."), "way/escaped": "x"},
    "hard link": lambda out: {"copy": link("copy", f"{out}/secret", tarfile.LNKTYPE)},
    "chain": lambda out: {"a": link("a", "."), "a/b": link("a/b", ".."), "a/b/../escaped": "x"},
    "device": lambda out: {"null": link("null", "", tarfile.CHRTYPE)},
    "fifo": lambda out: {"pipe": link("pipe", "", tarfile.FIFOTYPE)},
}


@ready
@at_once("name,first", [*[(name, True) for name in ESCAPES], ("dots", False), ("link out", False)])
def test_an_archive_cannot_leave_its_folder(world, name, first):
    outside = world.tmp / "outside"
    outside.mkdir()
    (outside / "secret").write_text("private")
    if not first:
        shipped(world)
        world.fetch()
        world.agents("add", "orca")
        say(world.acp("orca"))
    shipped(world, "2.0.0", files={**ESCAPES[name](outside), "agent": agent_program(world, "new")})
    if first:
        world.fetch()
        result = world.raw("director-agents", "add", "orca", "--json")
        assert "Traceback" not in result.stderr
        assert world.raw("director-agents", "resolve", "orca", "--json").returncode
    else:
        age(world)
        shown = world.acp("orca")
        shown.until(lambda: shown.state in ("idle", "error") or shown.poll() is not None, 60, "start")
    assert [path.name for path in outside.iterdir()] == ["secret"] and not list(world.home.rglob("escaped"))
    assert not list(world.tmp.glob("escaped")) and not world.log("new")
    if not first:
        say(shown)


@ready
@at_once("name", ["../../bin/sh", "/bin/sh", "sh", "./missing", "", None, "./agent; touch /tmp/x"])
def test_a_command_outside_its_archive_is_refused(world, name):
    shipped(world, cmd=name)
    world.fetch()
    for args in (["add", "orca"], ["resolve", "orca"]):
        result = world.raw("director-agents", *args, "--json")
        assert "Traceback" not in result.stderr
    if result.returncode == 0:
        assert json.loads(result.stdout)["argv"][0].startswith(str(world.data / "acp/bin/orca")), result.stdout


@ready
@at_once("change", ["http", "redirect to http", "file"])
def test_downloads_use_https_only(world, change):
    data = tar({"agent": agent_program(world, "new")})
    entry = world.registry.binary("orca", "1.0.0", data, sha=False)
    spec = next(iter(entry["distribution"]["binary"].values()))
    path = spec["archive"][len(world.registry.https):]
    plain = world.registry.url.replace("/registry.json", path)
    if change == "http":  # this machine itself may be allowed, for tests and private registries
        spec["archive"] = "http://example.invalid" + path
    elif change == "file":
        (world.tmp / "agent.tar.gz").write_bytes(data)
        spec["archive"] = (world.tmp / "agent.tar.gz").as_uri()
    else:
        world.registry.moved = {path: plain + "?again"}
        world.registry.files[path + "?again"] = data
    world.fetch()
    world.raw("director-agents", "add", "orca", "--json")
    result = world.raw("director-agents", "resolve", "orca", "--json")
    assert result.returncode and "Traceback" not in result.stderr, result.stdout


@ready
def test_many_launches_at_once_download_once(world):
    entry = shipped(world, files={"agent": agent_program(world), "pad": "x" * 3_000_000})
    world.fetch()
    world.agents("add", "orca")
    path = next(iter(entry["distribution"]["binary"].values()))["archive"][len(world.registry.https):]
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(lambda _: world.raw("director-agents", "resolve", "orca", "--json"), range(6)))
    assert [result.returncode for result in results] == [0] * 6, [result.stderr for result in results]
    assert len({json.loads(result.stdout)["argv"][0] for result in results}) == 1
    assert len([1 for hit, _ in world.registry.hits if hit == path]) == 1


@ready
def test_many_adds_at_once_keep_every_agent(world):
    names = [f"agent-{number}" for number in range(8)]
    for name in names:
        world.registry.npx(name)
    world.fetch()
    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(lambda name: world.raw("director-agents", "add", name, "--json"), names))
    assert [result.returncode for result in results] == [0] * 8, [result.stderr for result in results]
    assert sorted(row["id"] for row in world.agents("list")["added"]) == names


@ready
def test_a_killed_download_is_done_again(world):
    shipped(world, files={"agent": agent_program(world)})
    world.fetch()
    world.agents("add", "orca")
    path = next(key for key in world.registry.files)
    data, asked = world.registry.files[path], threading.Event()
    world.registry.files[path] = lambda: asked.set() or time.sleep(3) or data
    process = subprocess.Popen([sys.executable, str(BIN / "director-agents"), "resolve", "orca", "--json"], env=world.env,
                               cwd=world.project, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert asked.wait(20)
    rows = subprocess.run(["ps", "-axo", "pid=,ppid="], capture_output=True, text=True, check=True).stdout.splitlines()
    downloads = [int(row.split()[0]) for row in rows if int(row.split()[1]) == process.pid]
    assert downloads, "a process of its own downloads"
    for pid in (*downloads, process.pid):
        os.kill(pid, signal.SIGKILL)
    process.wait()
    world.registry.files[path] = data
    say(world.acp("orca"))
    kept = [found.name for found in (world.data / "acp/bin/orca").iterdir()]
    assert len(kept) == 1 and kept[0].startswith("1.0.0"), f"left over: {kept}"


@ready
def test_old_versions_are_removed(world):
    shipped(world)
    world.fetch()
    world.agents("add", "orca")
    say(world.acp("orca"))
    for number in range(2, 5):
        shipped(world, f"{number}.0.0")
        age(world)
        shown = world.acp("orca")
        say(shown)
        leave(shown)
        if number == 2:
            leave(world.terminals[0])
        for path in (world.data / "acp/bin/orca").iterdir():  # one just handed out is left alone for a while
            os.utime(path, (1, 1))
    kept = sorted(path.name for path in (world.data / "acp/bin/orca").iterdir())
    assert len(kept) <= 2, f"nothing runs any more, and {kept} are kept"
    world.agents("rm", "orca")
    assert not list((world.data / "acp/bin").glob("orca/*")) and not world.agents("list")["added"]


# The registry itself

@ready
def test_with_nothing_added_nothing_is_asked(world):
    follow(world)
    world.raw("director-dev", "engines", "--json")
    world.agents("resolve", "orca", code=3)
    assert not world.registry.hits


@ready
def test_requests_say_nothing_about_the_user(world):
    add(world)
    age(world)
    say(world.acp("orca"))
    assert len(world.registry.fetches()) == 2
    for headers in world.registry.fetches():
        assert headers["User-Agent"] == "Director"
        assert set(headers) <= {"Host", "User-Agent", "Accept", "Accept-Encoding", "Connection", "If-None-Match"}
    assert "If-None-Match" in world.registry.fetches()[1]


@ready
def test_a_broken_registry_keeps_the_last_good_copy(world):
    add(world)
    say(world.acp("orca"))
    for mode in ["500", "html", "empty", "huge", "cut", "redirect", *(["slow", "stuck"] if os.environ.get("DIRECTOR_BATTLE_STRESS") else []), "down"]:
        age(world)
        if mode == "down":
            world.registry.plain.shutdown()
            world.registry.plain.server_close()
        world.registry.mode = mode
        start = time.monotonic()
        found = world.agents("resolve", "orca")
        took = time.monotonic() - start
        assert found["version"] == "1.0.0" and took < 6, f"{mode}: a launch waited {took:.1f} s"
        start = time.monotonic()
        shown = world.agents("list", "--refresh")
        assert time.monotonic() - start < 12, f"{mode}: the list is slow to say so"
        assert [agent["id"] for agent in shown["agents"]] == ["orca"], mode
        assert shown["registry"]["error"] or mode == "slow", mode
    say(world.acp("orca"))


ODD_ENTRIES = [None, "x", 3, [], {}, {"id": "no-name"}, {"id": "../../evil", "name": "Evil", "version": "1", "distribution": {}},
               {"id": "UPPER", "name": "x", "version": "1.0.0", "distribution": {"npx": {"package": "a@1.0.0"}}},
               {"id": "a" * 80, "name": "x", "version": "1.0.0", "distribution": {"npx": {"package": "a@1.0.0"}}},
               {"id": "text", "name": "Text", "version": "1.0.0", "distribution": "npx"},
               {"id": "future", "name": "Future", "version": "1.0.0", "distribution": {"docker": {"image": "x"}}},
               {"id": "climb", "name": "Climb", "version": "../../../climb", "distribution": {"npx": {"package": "a@1.0.0"}}},
               {"id": "flag", "name": "Flag", "version": "1.0.0", "distribution": {"npx": {"package": "--registry=http://evil.invalid"}}},
               {"id": "words", "name": "Words", "version": "1.0.0", "distribution": {"npx": {"package": "a@1.0.0", "args": "--acp"}}},
               {"id": "numbers", "name": 3, "version": 1, "distribution": {"npx": {"package": 7, "args": [1], "env": [2]}}},
               {"id": "paint", "name": "\x1b[2JPaint", "version": "1.0.0", "description": "\x1b]0;x\x07",
                "distribution": {"npx": {"package": "paint@1.0.0"}}}]


@ready
def test_bad_entries_do_not_hide_the_others(world):
    follow(world)
    world.registry.agents = [*ODD_ENTRIES, *world.registry.agents, world.registry.agents[0]]
    rows = world.fetch()["agents"]
    ids = [row["id"] for row in rows]
    assert ids.count("orca") == 1 and not {"../../evil", "UPPER", "a" * 80} & set(ids)
    for row in rows:
        assert row["id"] in ("orca", "words", "paint") or not row["available"], f"{row['id']} can be added"
        assert row["available"] or row["reason"]
    text = world.raw("director-agents", "list").stdout
    assert "\x1b" not in text and "\x07" not in text
    world.agents("add", "orca")
    say(world.acp("orca"))


@ready
@at_once("package", ["a", "a@latest", "a@^1.0.0", "a@*", "a@1.0.0 --registry=http://evil.invalid", "http://evil.invalid/a.tgz",
                                     "git+https://evil.invalid/a", "./local", "a@npm:evil@1.0.0", "a@9.9.9"])
def test_npx_only_gets_an_exact_package(world, package):
    world.registry.npx("orca")["distribution"]["npx"]["package"] = package
    world.fetch()
    result = world.raw("director-agents", "add", "orca", "--json")
    if result.returncode == 0:
        result = world.raw("director-agents", "resolve", "orca", "--json")
    assert "Traceback" not in result.stderr
    if result.returncode == 0:
        asked = [word for word in json.loads(result.stdout)["argv"][1:] if not word.startswith("-")]
        assert re.fullmatch(r"a@\d+\.\d+\.\d+", asked[0]) and len(asked) == 1, f"would run {asked}"


@ready
def test_an_agent_removed_from_the_registry_still_runs(world):
    add(world)
    follow(world, "whale")
    say(world.acp("orca"))
    world.registry.agents = [agent for agent in world.registry.agents if agent["id"] != "orca"]
    age(world)
    say(world.acp("orca"))
    assert "orca" in [row["id"] for row in world.agents("list", "--refresh")["added"]]


@ready
def test_a_damaged_private_file_is_not_replaced_by_an_empty_one(world):
    add(world)
    path = world.data / "acp/agents.json"
    path.write_text(path.read_text()[:-20])
    kept = path.read_text()
    result = world.raw("director-agents", "add", "--custom", "Other", "--", "true")
    assert result.returncode and "Traceback" not in result.stderr
    assert path.read_text() == kept


@ready
def test_an_agent_can_be_removed_after_a_crash_of_its_terminal(world):
    shown = world.acp(world.custom())
    shown.wait("idle")
    os.kill(shown.pid, signal.SIGKILL)
    shown.gone()
    world.agents("rm", "fake")


# Secrets

@ready
def test_secrets_stay_out_of_screens_and_files(world):
    """A key in a custom command's environment or options is needed to run it, never to show it."""
    path = world.script("fake", turns=[[{"stderr": "started\n"}, {"say": "ok"}]])
    world.agents("add", "--custom", "Fake", "--", "/usr/bin/env", "ACME_API_KEY=sk-hidden-1", sys.executable, FAKE, path, "--api-key", "sk-hidden-2")
    shown = world.acp("fake")
    say(shown, expect="ok")
    assert world.log("fake")[0]["argv"] == ["--api-key", "sk-hidden-2"]
    texts = {"screen": shown.text(), "live": next((world.data / "acp/live").iterdir()).read_text(),
             "engines": world.raw("director-dev", "engines", "--json").stdout, "engines text": world.raw("director-dev", "engines").stdout,
             "list": world.raw("director-agents", "list").stdout, "list --json": world.raw("director-agents", "list", "--json").stdout}
    found = [name for name, text in texts.items() if "sk-hidden" in text]
    assert not found, f"shown in {found}"
    kept = [path for path in world.home.rglob("*") if path.is_file() and b"sk-hidden" in path.read_bytes()]
    assert [path.name for path in kept] == ["agents.json"] and stat.S_IMODE(kept[0].stat().st_mode) == 0o600


@ready
def test_the_private_folder_is_private(world):
    shipped(world)
    world.fetch()
    world.agents("add", "orca")
    say(world.acp("orca"))
    folder = world.data / "acp"
    assert stat.S_IMODE(folder.stat().st_mode) == 0o700
    wide = [str(path.relative_to(folder)) for path in folder.rglob("*")
            if path.is_file() and "bin" not in path.relative_to(folder).parts and stat.S_IMODE(path.stat().st_mode) != 0o600]
    assert not wide


@ready
def test_probe_and_check_send_no_prompt(world):
    name = add(world, session={"configOptions": CONFIG[:2]})
    world.agents("check", "orca")
    options_seen = world.added("orca")["options"]
    assert [model["id"] for model in options_seen["models"]] == ["small", "large"] and options_seen["model"] == "small"
    assert [effort["id"] for effort in options_seen["efforts"]] == ["low", "high"]
    assert not world.prompts(name) and not ended(world.pids(name))
    folder = Path(world.received(name, "session/new")[0]["params"]["cwd"])
    assert world.project not in (folder, *folder.parents), "it starts in an empty private folder"


# With director-dev, on a private herdr-core

live = pytest.mark.skipif(not (os.environ.get("DIRECTOR_BATTLE_STRESS") and shutil.which("hc")),
                          reason="set DIRECTOR_BATTLE_STRESS=1, needs hc")


@pytest.fixture
def desk(world):
    """A project whose devs run on world's agents, in a herdr-core of our own. Its folder is short for the sockets."""
    folder = Path(tempfile.mkdtemp(prefix="axl", dir="/tmp")).resolve()
    (folder / "bin").mkdir()
    for name in ("npx", "uvx"):
        shutil.copy(world.path / name, folder / "bin" / name)
    core = Core(folder, SSL_CERT_FILE=str(world.registry.cert), DIRECTOR_ACP_REGISTRY=world.registry.url)
    side = Side(core, "acp")
    side.env.update(HERDR_APP_HOME=str(world.home), DIRECTOR_ACP_REGISTRY=world.registry.url)
    side.data, side.world = world.data, world
    world.data.mkdir(parents=True, exist_ok=True)
    side.brief = side.root / "brief.md"
    side.brief.write_text("# Do it\n")
    yield side
    core.close()
    shutil.rmtree(folder)


def tree(desk, slug):
    return desk.root / ".director/worktrees" / slug


def start(desk, slug="orders", *more):
    return desk.tool("director-dev", "start", slug, "--cwd", tree(desk, slug), *more)


def allow(desk, *engines, **dev):
    (desk.data / "state.json").write_text(json.dumps({"projects": {str(desk.root): {"dev": {
        "engine": engines[0], "engines": list(engines), **dev}}}}))


@ready
@live
def test_dev_survives_a_silent_new_version(world, desk):
    add(world)
    allow(desk, "acp:orca")
    say(world.acp("orca"))
    next_version(world, "2.0.0", on={"initialize": [{"quiet": True}]})
    codes = []
    for _ in range(3):
        result = start(desk)
        codes.append((result.returncode, result.stderr[-300:]))
        if not result.returncode:
            break
        desk.tool("director-dev", "stop", "orders")
    assert codes[0][0] == 0, f"a bad new version stops the user: {codes}"


@ready
@live
@pytest.mark.parametrize("name", ["exits at once", "refuses a session"])
def test_dev_says_why_an_agent_does_not_start(world, desk, name):
    world.custom(**BAD_STARTS[name])
    allow(desk, "acp:fake")
    result = start(desk)
    assert result.returncode in (1, 2, 3, 4) and "Traceback" not in result.stderr
    assert "left-pad" in result.stderr or "Disk is full" in result.stderr, result.stderr


@ready
@live
def test_dev_reports_an_agent_that_needs_sign_in(world, desk):
    world.custom(on={"initialize": [{"reply": {"protocolVersion": 1, "authMethods": SIGN_IN}}],
                     "session/new": [{"error": {"code": -32000, "message": "Authentication required"}}]})
    allow(desk, "acp:fake")
    result = start(desk)
    assert result.returncode and "Sign in with Acme" in result.stderr, (result.returncode, result.stderr)


@ready
@live
def test_dev_slots_hold_with_launches_at_once(world, desk):
    world.custom()
    allow(desk, "acp:fake", max_concurrent=2)
    slugs = ["orders", "search", "crash", "short"]
    with ThreadPoolExecutor(4) as pool:
        codes = [result.returncode for result in pool.map(lambda slug: start(desk, slug), slugs)]
    assert sorted(codes) == [0, 0, 75, 75]
    assert len(desk.tool("director-dev", "ls").stdout.splitlines()) == 2
    result = world.raw("director-agents", "rm", "fake", env={**desk.env})
    assert result.returncode == 4, f"removed while devs use it: {result.stdout}{result.stderr}"


@ready
@live
def test_dev_passes_the_saved_model_and_mode(world, desk):
    world.custom(session={"configOptions": CONFIG[:2]}, turns=[[permission(), {"say": "after"}]])
    world.agents("check", "fake")
    allow(desk, "acp:fake", agents={"acp:fake": {"model": "large", "effort": "high", "mode": "yolo"}})
    assert start(desk).returncode == 0
    result = desk.tool("director-dev", "ask", "orders", "--file", desk.brief, "--timeout", "60")
    assert result.returncode == 0, result.stderr
    asked = {message["params"]["configId"]: message["params"]["value"] for message in world.received("fake", "session/set_config_option")}
    assert asked == {"m": "large", "t": "high"} and choice(world) == "a-allow_once"


@ready
@live
def test_dev_uses_the_next_agent_of_a_teammate(world, desk):
    world.custom("Good")
    program = world.program("not-for-long", "#!/bin/sh\n")
    world.agents("add", "--custom", "Gone", "--", program)
    program.unlink()
    allow(desk, "acp:good", "acp:gone")
    agents = json.dumps([{"engine": "acp:gone", "model": "", "effort": ""}, {"engine": "acp:good", "model": "", "effort": ""}])
    assert desk.tool("director-team", "add", "Mia", "--role", "Backend", "--agents", agents).returncode == 0
    result = start(desk, "orders", "--as", "mia")
    assert result.returncode == 0 and "acp:good" in desk.tool("director-dev", "ls").stdout, result.stderr


@ready
@live
@pytest.mark.parametrize("end", ["stop", "hc kill", "kill -9 the holder"])
def test_dev_leaves_no_process(world, desk, end):
    world.custom(ignore=["SIGTERM", "SIGHUP", "SIGINT"], keep=True, start=[{"spawn": True}], turns=[[{"say": "started"}, {"sleep": 300}]])
    allow(desk, "acp:fake")
    assert start(desk).returncode == 0
    desk.tool("director-dev", "ask", "orders", "--file", desk.brief, "--timeout", "2")
    pids = world.pids("fake")
    if end == "stop":
        assert desk.tool("director-dev", "stop", "orders").returncode == 0
    elif end == "hc kill":
        desk.core.hc("kill", "dr-orders")
    else:
        parent = pids[0]
        while True:  # director-acp, then its holder
            above = subprocess.run(["ps", "-o", "ppid=,command=", "-p", str(parent)], capture_output=True, text=True).stdout.split(None, 1)
            if len(above) < 2 or "holder" in above[1]:
                break
            parent = int(above[0])
        assert "holder" in above[1], above
        os.kill(parent, signal.SIGKILL)
    assert len(pids) == 2 and not ended(pids, 15)


@ready
@live
def test_dev_reads_long_logs(world, desk):
    world.custom(turns=[[{"say": "word {n}\n", "times": 3000}, {"say": "THE-END"}]])
    allow(desk, "acp:fake")
    assert start(desk).returncode == 0
    log = desk.root / "log.txt"
    assert desk.tool("director-dev", "ask", "orders", "--file", desk.brief, "--log", log, "--timeout", "60").returncode == 0
    text = log.read_text()
    assert "THE-END" in text and "word 2500" in text and "\x1b" not in text
