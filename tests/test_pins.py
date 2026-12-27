"""Pins of exchanges with the lead: how brief.py reads a conversation, keeps an exchange and finds it again. Every text is invented."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

import pytest

READER = Path(__file__).parents[1] / "mods/director/brief.py"


class Project:
    """A project and the conversation of its lead, in a private Herdr home."""

    def __init__(self, tmp, engine="claude"):
        self.root, self.engine, self.sid, self.n = tmp / "shop", engine, "test", 0
        self.root.mkdir()
        self.home, self.account = tmp / "home", tmp / "account"
        self.lines = []
        if engine == "codex":
            self.lines.append({"type": "session_meta", "payload": {"id": self.sid, "cwd": str(self.root)}})

    def log(self):
        if self.engine == "claude":
            path = self.account / "projects" / re.sub("[^A-Za-z0-9]", "-", str(self.root)) / (self.sid + ".jsonl")
        else:
            path = self.account / f"sessions/2026/01/02/rollout-2026-01-02T03-04-05-{self.sid}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def add(self, *entries):
        self.lines += entries
        self.log().write_text("".join(json.dumps(line, separators=(",", ":")) + "\n" for line in self.lines))

    def stamp(self):
        self.n += 1
        return f"2026-01-02T10:{self.n // 60:02}:{self.n % 60:02}.000Z"

    def said(self, role, text, **more):
        """The records an agent writes for one message."""
        at = self.stamp()
        if self.engine == "claude":
            return [{"type": role, "uuid": f"u-{self.n}", "sessionId": self.sid, "timestamp": at,
                     "message": {"role": role, "content": text if role == "user" else [{"type": "text", "text": text}], **more}}]
        block = "input_text" if role == "user" else "output_text"
        return [{"type": "response_item", "timestamp": at, "payload": {"type": "message", "role": role, "content": [{"type": block, "text": text}]}},
                {"type": "event_msg", "timestamp": self.stamp(), "payload": {"type": "user_message" if role == "user" else "agent_message", "message": text}}]

    def user(self, text):
        self.add(*self.said("user", text))

    def lead(self, text, **more):
        self.add(*self.said("assistant", text, **more))

    def tool(self):
        """A tool call of the lead and its answer."""
        if self.engine == "claude":
            self.add({"type": "assistant", "uuid": f"t-{self.stamp()}", "message": {"content": [{"type": "tool_use", "input": {"text": "hidden"}}]}},
                     {"type": "user", "uuid": f"r-{self.stamp()}", "toolUseResult": {}, "message": {"content": [{"type": "tool_result", "content": "hidden"}]}})
        else:
            self.add({"type": "response_item", "timestamp": self.stamp(), "payload": {"type": "function_call", "arguments": "hidden"}},
                     {"type": "response_item", "timestamp": self.stamp(), "payload": {"type": "function_call_output", "output": "hidden"}})

    @property
    def session(self):
        return {"account": {"dir": str(self.account)}, "engine": self.engine, "session_id": self.sid}

    def run(self, *action, session=True):
        proc = subprocess.run([sys.executable, "-I", str(READER), str(self.root), str(self.root), json.dumps(self.session if session else None), *map(json.dumps, action)],
                              capture_output=True, text=True, timeout=30, env={**os.environ, "HERDR_APP_HOME": str(self.home)})
        assert proc.returncode == 0, proc.stderr
        return json.loads(proc.stdout)

    def do(self, what, name=None, **more):
        return self.run({"do": what, "id": name}, **more)

    def pin(self, name=None):
        """Pins an exchange, the last one by default, and returns what is saved."""
        answer = self.do("pin", name)
        assert "error" not in answer, answer
        return self.saved()[-1]

    def files(self, end=".json"):
        return sorted(p for p in (self.home / "data/director/pins").iterdir() if p.name.endswith(end))

    def saved(self):
        return json.loads(self.files()[0].read_text())["pins"]


@pytest.fixture(params=["claude", "codex"])
def project(tmp_path, request):
    return Project(tmp_path, request.param)


@pytest.fixture
def claude(tmp_path):
    return Project(tmp_path)


def texts(pin):
    return pin["message"], pin["answer"]


def test_a_pin_keeps_the_message_and_the_last_answer_in_full(project):
    project.user("Why is the export slow?")
    project.lead("I look at it.")
    project.tool()
    answer = "It reads every invoice.\n\n- One query each\n- " + "no index on the date " * 40
    project.lead(answer)
    project.user("Thanks")
    project.lead("You are welcome.")
    turns = project.run()["turns"]
    first = next(t for t in turns if t["text"].startswith("Why"))
    assert all(t["exchange"] == first["exchange"] for t in turns[:3]), "one button for the message and its answers"
    assert texts(project.pin(first["exchange"])) == ("Why is the export slow?", answer.strip())
    assert texts(project.pin()) == ("Thanks", "You are welcome.")
    listed = project.do("list")["pins"]
    assert [p["text"] for p in listed] == ["Thanks", "Why is the export slow?"], "newest first"
    assert all(p["answer"] for p in listed), "the answer tells two short messages apart"
    assert listed[1]["exchange"] == first["exchange"]
    assert project.do("pin", first["exchange"])["said"] == "This exchange is already pinned."
    assert len(project.saved()) == 2


def test_the_same_short_message_sent_twice_is_two_exchanges(project):
    for answer in ("Merged.", "Pushed."):
        project.user("ok")
        project.lead(answer)
    assert texts(project.pin()) == ("ok", "Pushed.")
    found = project.do("find", project.saved()[0]["id"])["find"]
    assert found["mine"] == {"message": "ok", "whole": True, "answer": "pushed", "previous": "ok", "next": ""}
    assert [other["answer"] for other in found["others"]] == ["merged"]


def test_a_longer_message_that_starts_the_same_is_a_rival(claude):
    claude.user("ok")
    claude.lead("Merged.")
    claude.user("ok, and push it")
    claude.lead("Pushed.")
    claude.pin("u-1")
    assert [o["message"] for o in claude.do("find", claude.saved()[0]["id"])["find"]["others"]] == ["ok,andpushit"]


def test_a_message_sent_while_the_lead_works_starts_its_own_exchange(claude):
    claude.user("Fix the search")
    claude.lead("I start with the index.")
    claude.tool()
    claude.add({"type": "attachment", "uuid": "q-1", "timestamp": claude.stamp(), "sessionId": "test",
                "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": "Also the filters"}},
               {"type": "attachment", "uuid": "q-2", "timestamp": claude.stamp(), "sessionId": "test",
                "attachment": {"type": "queued_command", "commandMode": "task-notification", "prompt": "hidden"}})
    claude.lead("Both are done.")
    assert texts(claude.pin()) == ("Also the filters", "Both are done.")
    assert texts(claude.pin("u-1")) == ("Fix the search", "I start with the index.")


def test_the_marks_around_a_pasted_text_are_left_out(claude):
    """The terminal does not show them, so a message with them would never be found there."""
    claude.user('Look at this:\n\n<pasted_content id="d855">\n  The export fails\n</pasted_content id="d855">\n')
    claude.lead("It is the date.")
    assert texts(claude.pin()) == ("Look at this:\n\n  The export fails", "It is the date.")
    assert claude.do("find", claude.saved()[0]["id"])["find"]["mine"]["message"] == "Lookatthis:Theexportfails"
    claude.user('<pasted_content id="d856">\nOnly this\n</pasted_content id="d856">')
    claude.lead("Read.")
    assert texts(claude.pin()) == ("Only this", "Read.")


def test_what_director_types_changes_the_subject(project):
    project.user("How far is the export?")
    project.lead("Half of it is done.")
    project.user("Director: event, a dev has finished")
    project.lead("T-4 is ready for you.")
    question, _, event = project.run()["turns"]
    assert event["exchange"] != question["exchange"]
    assert texts(project.pin(question["exchange"])) == ("How far is the export?", "Half of it is done.")
    assert texts(project.pin(event["exchange"])) == ("How far is the export?", "T-4 is ready for you.")
    assert project.do("pin")["said"] == "This exchange is already pinned."
    # Both go back to the message: what follows it in the terminal is its first answer.
    for pin in project.saved():
        assert project.do("find", pin["id"])["find"]["mine"]["answer"] == "halfofitisdone"


def test_an_answer_that_comes_after_an_event_still_belongs_to_the_message(project):
    project.user("Is the build green?")
    project.user("Director: event, a dev has finished")
    project.lead("Yes, it is green.")
    question, answer = project.run()["turns"]
    assert question["exchange"] == answer["exchange"]
    assert texts(project.pin(question["exchange"])) == ("Is the build green?", "Yes, it is green.")


def test_the_last_answer_is_completed_until_the_user_writes_again(project):
    project.user("Ship the export")
    pin = project.pin()
    assert texts(pin) == ("Ship the export", "") and pin["open"]
    project.lead("I run the checks.")
    project.do("list")
    project.lead("It is shipped.")
    project.do("list")
    project.user("Next one")
    project.lead("On it.")
    project.do("list")
    assert texts(project.saved()[0]) == ("Ship the export", "It is shipped.") and not project.saved()[0]["open"]


def test_a_compaction_and_a_resume_keep_the_exchange(claude):
    claude.user("Keep the headers of the empty export")
    claude.lead("Noted.")
    old = claude.lines[:]
    claude.pin()
    claude.add({"type": "system", "subtype": "compact_boundary", "uuid": "c-1"},
               {"type": "user", "uuid": "c-2", "isCompactSummary": True, "message": {"content": "Keep the headers, and more"}}, *old)
    claude.user("Go on")
    found = claude.do("find", claude.saved()[0]["id"])["find"]
    assert found["others"] == [] and found["mine"]["next"] == "Goon"


def test_blocks_of_one_answer_stay_together(claude):
    claude.user("Compare both")
    claude.lead("First, the old one.", id="m-1")
    claude.lead("Then the new one.", id="m-1")
    assert claude.pin()["answer"] == "First, the old one.\n\nThen the new one."


def test_a_message_with_a_picture_is_read_and_a_long_one_is_cut(claude):
    claude.add({"type": "user", "uuid": "p-1", "timestamp": claude.stamp(), "message": {"content": [
        {"type": "text", "text": "Look at this " + "again " * 5000}, {"type": "image", "source": {"data": "A" * 300_000}}]}})
    claude.lead("I see it.")
    pin = claude.pin()
    assert len(pin["message"]) == 20000 and pin["message_state"] == "cut" and pin["answer_state"] == ""
    assert not claude.do("find", pin["id"])["find"]["mine"]["whole"]


def test_a_credential_is_never_written_and_the_user_is_told(project):
    project.user("The password is swordfish")
    project.lead("I keep it out of the code.")
    answer = project.do("pin")
    assert answer["said"] == "Exchange pinned. The saved copy leaves out the message: it may contain a credential."
    assert answer["pins"][0]["text"] == "Hidden: it may contain a credential."
    assert "swordfish" not in project.files()[0].read_text()
    pin = project.saved()[0]
    assert (pin["message_state"], pin["answer"]) == ("hidden", "I keep it out of the code.")
    # The conversation still has it, so the click can go back to it.
    assert project.do("find", pin["id"])["find"]["mine"]["message"] == "Thepasswordisswordfish"


def test_says_why_there_is_nothing_to_look_for(claude):
    claude.user("One")
    claude.lead("Two")
    name = claude.pin()["id"]
    assert claude.do("find", name, session=False)["find"] == {"why": "closed"}
    claude.sid = "another"
    answer = claude.do("find", name)
    assert answer["find"] == {"why": "other"} and answer["pin"]["message"] == "One"
    claude.sid = "test"
    claude.log().write_text("bad\n")
    assert claude.do("find", name)["find"] == {"why": "gone"}


def test_gives_the_texts_of_the_whole_conversation_to_compare(project):
    project.user("Why is the export slow?")
    project.lead("I look at **it**.")
    project.tool()
    project.lead("It reads [every invoice](https://shop.example/invoices):\n\n```sql\nselect 1\n```")
    project.user("Director: event, a dev has finished")
    project.lead("T-4 is ready.")
    for n in range(8):
        project.user(f"Message {n}")
        project.lead(f"Answer {n}")
    texts = project.do("texts")["texts"]
    assert [t["text"] for t in texts[:2]] == ["Message 7", "Message 6"] and len(texts) == 10, "newest first, further than the Brief"
    event, question = texts[-2:]
    assert question["forms"] == [["whyistheexportslow", "ilookatit", "itreadseveryinvoiceselect1"],
                                 ["whyistheexportslow", "ilookatit", "itreadseveryinvoicehttpsshopexampleinvoicessqlselect1"]]
    assert question["text"] == "Why is the export slow?" and question["at"] and question["answer"].startswith("It reads")
    # The message is only in the exchange it started, the answer to Director in its own.
    assert event["forms"] == [["", "t4isready"]]
    assert project.do("pin", question["exchange"])["said"] == "Exchange pinned"
    assert project.do("pin", question["exchange"])["said"] == "This exchange is already pinned."


def test_the_list_to_choose_from_shows_no_credential_and_saves_nothing(project):
    project.user("The password is swordfish")
    project.lead("The token: abc is out of the code.")
    one = project.do("texts")["texts"][0]
    assert (one["text"], one["answer"]) == ("Hidden: it may contain a credential.", "")
    assert not (project.home / "data/director/pins").exists()
    assert project.do("texts", session=False)["error"].startswith("Director cannot read the lead's conversation yet.")
    assert project.do("pin", one["exchange"])["said"].startswith("Exchange pinned. The saved copy leaves out the message and the answer")


def test_the_texts_stay_under_what_herdr_takes_from_a_command(claude):
    long = "an invoice of the shop " * 9000
    for n in range(50):
        claude.lines += claude.said("user", f"Message {n}") + claude.said("assistant", f"{n} {long}")
    claude.add()
    texts = claude.do("texts")["texts"]
    assert texts[0]["text"] == "Message 49" and 0 < len(texts) < 50, "the oldest are left out"
    assert len(json.dumps(texts)) < 7 * 1024 * 1024


def test_nothing_to_pin(claude):
    assert claude.do("pin")["error"].startswith("There is nothing to pin yet.")
    assert claude.do("pin", session=False)["error"].startswith("Director cannot read the lead's conversation yet.")
    claude.user("One")
    assert claude.do("pin", "elsewhere")["error"].startswith("Director cannot read this exchange any more")


def test_private_files(claude):
    claude.user("One")
    claude.pin()
    assert stat.S_IMODE(claude.files()[0].parent.stat().st_mode) == 0o700
    assert [stat.S_IMODE(p.stat().st_mode) for p in claude.files("")] == [0o600, 0o600], "the pins and their lock, no draft left"
    assert not list(claude.root.iterdir()), "nothing in the project"


def test_a_full_list_refuses_and_loses_nothing(claude):
    claude.user("One")
    pin = claude.pin()
    path = claude.files()[0]
    path.write_text(json.dumps({"version": 1, "pins": [{**pin, "id": str(n), "key": str(n)} for n in range(50)]}))
    before = path.read_bytes()
    assert claude.do("pin")["error"] == "This project has 50 pins, the most it can have. Unpin one, then pin this exchange again."
    assert path.read_bytes() == before
    claude.do("unpin", "7")
    assert "error" not in claude.do("pin")
    assert claude.do("restore", "7")["error"].startswith("This project has 50 pins")


def test_unpin_can_be_undone_then_the_text_is_deleted(claude):
    claude.user("One")
    name = claude.pin()["id"]
    assert claude.do("unpin", name)["pins"] == []
    assert [p["id"] for p in claude.do("restore", name)["pins"]] == [name]
    claude.do("unpin", name)
    data = json.loads(claude.files()[0].read_text())
    data["pins"][0]["removed"] -= 61
    claude.files()[0].write_text(json.dumps(data))
    assert claude.do("list")["pins"] == [] and claude.saved() == []
    assert claude.do("restore", name)["error"] == "This pin no longer exists."


@pytest.mark.parametrize("text", ["{bad", "[]", '{"pins": [{"id": 3}]}', '{"pins": null}'])
def test_a_broken_file_is_kept_and_said(claude, text):
    claude.user("One")
    claude.pin()
    claude.files()[0].write_text(text)
    answer = claude.do("list")
    assert answer["pins"] == [] and answer["broken"]
    assert claude.files()[0].read_text() == text, "reading changes nothing"
    assert "broken" not in claude.do("pin")
    assert [p.read_text() for p in claude.files(".bad")] == [text]
    assert stat.S_IMODE(claude.files()[0].stat().st_mode) == 0o600


def test_two_windows_at_once_lose_no_pin(claude):
    for n in range(6):
        claude.user(f"Message {n}")
        claude.lead(f"Answer {n}")
    names = [f"u-{n}" for n in range(1, 12, 2)]
    with ThreadPoolExecutor(3) as pool:
        assert not [a for a in pool.map(lambda name: claude.do("pin", name), names) if "error" in a]
    assert sorted(p["key"] for p in claude.saved()) == sorted(names)
