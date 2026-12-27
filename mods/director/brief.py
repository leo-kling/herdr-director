"""Small projection of local lead files for the Director Brief, and the exchanges that the user pins."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import time
import unicodedata

DATA = Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app") / "data/director"
HELPER = DATA / "migration/runtime.py"
runtime = runpy.run_path(str(HELPER)) if HELPER.is_file() else {}

TAIL = 1024 * 1024
LINE = 128 * 1024
SECRET = re.compile(
    r"(?i)private key|password|passwd|secret|api[_ -]?key|access[_ -]?key|credentials?|"
    r"token\s*[:=]|(?:access|auth|refresh)[_ -]?token|bearer\s+|authorization:|cookie:|://[^\s/]+@|"
    r"\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza|eyJ[\w-]+\.)|[A-Za-z0-9_+/=-]{44,}"
)
HIDDEN = "Hidden: it may contain a credential."
PASTED = re.compile(r'</?pasted_content id="[\w-]{1,64}">\n?')
HISTORY = 64 * 1024 * 1024  # of the conversation, to pin an exchange or to find it again
LONGEST = 16 * 1024 * 1024  # one record of it: a message with a picture
PINS = 50          # in a project
KEPT = 20000       # characters of the message, and of the answer
KEY = 400          # characters that are enough to recognize a message in the terminal
UNDO = 60          # seconds during which an unpinned exchange can come back
SENT = 6 * 1024 * 1024  # of the conversation given to pins.js at once: Herdr takes 8 MiB from a command
WORDS = 200000     # characters of one message in it
OTHERS = ("Director:", "<hc ")  # typed in the terminal by Director or by another agent


def clip(text, limit):
    text = " ".join(text.split()) if isinstance(text, str) else ""
    return text if len(text) <= limit else text[:limit - 1] + "…"


def plain(text, limit):
    """Say when text is withheld, so older text never looks like the latest."""
    return HIDDEN if isinstance(text, str) and SECRET.search(text) else clip(text, limit)


def regular(root, path):
    """Pin each directory. A checkout can replace files or links between polls."""
    parent = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for name in path.relative_to(root).parts[:-1]:
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            os.close(parent)
            parent = child
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    finally:
        os.close(parent)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise ValueError()
    return os.fdopen(fd, "rb")


def read(root, path, limit):
    with regular(root, path) as stream:
        info = os.fstat(stream.fileno())
        if info.st_size > limit:
            raise ValueError()
        return stream.read(limit).decode(), int(info.st_mtime * 1000)


def spoken(entry, engine):
    """(role, text) of one record, as it was written, or None."""
    if not isinstance(entry, dict):
        return
    kind = entry.get("type")
    if engine == "claude":
        queued = entry.get("attachment") if kind == "attachment" else None
        if isinstance(queued, dict) and queued.get("type") == "queued_command" and queued.get("commandMode", "prompt") == "prompt":
            # Sent while the lead was working.
            kind, entry = "user", {**entry, "message": {"content": queued.get("prompt")}}
        if kind not in ("user", "assistant") or any(entry.get(k) for k in
                ("isMeta", "isSidechain", "isCompactSummary", "toolUseResult", "sourceToolAssistantUUID")):
            return
        role, msg, block_type = kind, entry.get("message"), "text"
    else:
        msg = entry.get("payload")
        if not isinstance(msg, dict):
            return
        if kind == "event_msg" and msg.get("type") in ("user_message", "agent_message"):
            role = "user" if msg["type"] == "user_message" else "assistant"
            msg = {"content": msg.get("message")}
        elif kind == "response_item" and msg.get("type") == "message":
            role = msg.get("role")
        else:
            return
        block_type = "input_text" if role == "user" else "output_text"
    if role not in ("user", "assistant") or not isinstance(msg, dict) or msg.get("role", role) != role:
        return
    content = msg.get("content")
    if isinstance(content, list):
        if role == "user" and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            return
        content = " ".join(b["text"] for b in content if isinstance(b, dict)
                           and b.get("type") == block_type and isinstance(b.get("text"), str))
    if not isinstance(content, str):
        return
    # Claude Code puts a pasted text between two marks that its terminal does not show.
    return role, PASTED.sub("", content) if role == "user" else content


def injected(text):
    """Not words of the user, nor of the lead: a prompt of Director, of the agent or of another one."""
    return bool(runtime and runtime["historical_message"](text)) or text.startswith((
        "<", "# AGENTS.md", "Director:", "[Request interrupted", "You are the Director lead for ", "You are the Director tech lead of "))


def moment(entry):
    stamp = entry.get("timestamp")
    return stamp if isinstance(stamp, str) and len(stamp) < 48 else None


def key_of(entry):
    """Names one record for good: Claude Code numbers them, Codex only dates them."""
    name = entry.get("uuid")
    return name if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", name) else moment(entry)


def conversation(session, cwd, tail, longest):
    """The last records of the lead's own file as (lines, cut), oldest first. No lines when the file is not surely the right one."""
    sid, engine = session["session_id"], session["engine"]
    directory = Path(session["account"]["dir"])
    if not directory.is_absolute() or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", sid):
        return [], False
    if engine == "claude":
        path = directory / "projects" / re.sub("[^A-Za-z0-9]", "-", cwd) / (sid + ".jsonl")
    elif engine == "codex":
        # Resumes can update old date folders. Never guess from the newest file.
        paths = (p for p in (directory / "sessions").glob("*/*/*/rollout-*" + sid + ".jsonl")
                 if p.name.endswith("-" + sid + ".jsonl"))
        path = next(paths, None)
        if not path or next(paths, None):
            return [], False
    else:
        return [], False
    with regular(directory, path) as stream:
        size = os.fstat(stream.fileno()).st_size
        if engine == "codex":
            meta = json.loads(stream.readline(LINE))
            payload = meta["payload"]
            if (meta["type"] != "session_meta" or (payload.get("id") or payload.get("session_id")) != sid
                    or os.path.realpath(payload["cwd"]) != os.path.realpath(cwd)):
                return [], False
        start = max(0, size - tail)
        stream.seek(max(0, start - 1))
        lines = stream.read(tail + 1).split(b"\n")
    return [line for line in (lines[1:] if start else lines) if line and len(line) <= longest], start > 0


def record(line, session):
    try:
        entry = json.loads(line)
    except (ValueError, RecursionError):
        return
    if not isinstance(entry, dict) or (session["engine"] == "claude" and entry.get("sessionId", session["session_id"]) != session["session_id"]):
        return
    return entry


def squash(text):
    """What is left of a text once a terminal has cut it in rows. pins.js does the same to the rows."""
    return re.sub("[\\s\u200b-\u200d\ufe0e\ufe0f]+", "", unicodedata.normalize("NFC", text))


def bare(text):
    """The agent draws Markdown: only letters and digits stay the same on the screen."""
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFC", text)).lower()


def drawn(text):
    """What a terminal leaves out of Markdown: the address of a link, and the line that opens or closes a block of code."""
    text = re.sub(r"(?m)^[ \t]*(?:```|~~~).*$", "", text)
    return re.sub(r"\[([^\[\]\n]{1,500})\]\([^()\s]{1,2000}\)", r"\1", text)


def walk(lines, session):
    """What the user, Director, another agent and the lead said, oldest first. opened: the message that this one belongs to."""
    engine, seen, last, opened, answered = session["engine"], set(), None, None, False
    for line in lines:
        # The answers of the tools are most of the file.
        if b'"type":"tool_result"' in line or not (b"user" in line or b"assistant" in line or b"agent_message" in line or b"queued_command" in line):
            continue
        entry = record(line, session)
        said = spoken(entry, engine) if entry else None
        if not said or not said[1].strip():
            continue
        role, text = said[0], said[1].strip()
        key, kind, flat = key_of(entry), entry.get("type"), squash(text)
        # Codex writes each message twice, in two kinds of records. The same words sent twice are two messages.
        if (engine == "codex" and last and not last["twin"] and last["role"] == role and last["kind"] != kind
                and (last["flat"].startswith(flat) or flat.startswith(last["flat"]))):
            last["twin"] = True
            continue
        if engine == "claude" and key:
            if key in seen:
                continue
            seen.add(key)
        other = role == "user" and text.startswith(OTHERS)
        if injected(text) and not other:
            continue
        if role == "assistant":
            answered = True
        elif not other or answered or not opened:
            # What Director or an agent types changes the subject, unless the user still waits for an answer.
            opened, answered = key, False
        body = entry.get("message")
        last = {"role": role, "other": other, "text": text, "flat": flat, "at": moment(entry), "key": key, "opened": opened,
                "part": body.get("id") if isinstance(body, dict) else None, "kind": kind, "twin": False}
        yield last


def transcript(session, cwd):
    turns = []
    for said in walk(conversation(session, cwd, TAIL, LINE)[0], session):
        turn = {"role": said["role"], "text": plain(said["text"], 480), "at": said["at"]}
        if said["other"] or (turns and (turn["role"], turn["text"]) == (turns[-1]["role"], turns[-1]["text"])):
            continue
        # One pin for a message and its answer.
        if said["opened"] or said["key"]:
            turn["exchange"] = said["opened"] or said["key"]
        turns = turns[-5:] + [turn]
    return turns


def exchanges(session, cwd):
    """Each message of the user with the lead's last answer, oldest first, then all that was typed, and cut. When Director or an agent
    typed in between, the message comes back with the answer that followed: first is false."""
    lines, cut = conversation(session, cwd, HISTORY, LONGEST)
    found, typed, asked, now = [], [], None, None
    for said in walk(lines, session):
        if said["role"] == "user":
            typed.append(said["text"])
            if not said["other"]:
                asked = {"message": said["text"], "flat": said["flat"], "at": said["at"], "asked": said["key"], "typed": len(typed) - 1}
            if asked and said["key"] == said["opened"]:
                now = {**asked, "key": said["key"], "keys": {said["key"]}, "first": not said["other"], "answer": "", "part": None, "said": []}
                found.append(now)
        elif now:
            now["answer"] = now["answer"] + "\n\n" + said["text"] if said["part"] and said["part"] == now["part"] else said["text"]
            now["part"] = said["part"]
            now["said"].append(said["text"])
            now["keys"].add(said["key"])
    return [e for e in found if e["first"] or e["answer"]], typed, cut


def last_checks(meta):
    runs = meta / "runs"
    if runs.is_symlink():
        return
    latest = None
    for folder in runs.iterdir():
        if folder.is_symlink() or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", folder.name):
            continue
        path = folder / "report.json"
        try:
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode):
                continue
            stamp = info.st_mtime
        except OSError:
            continue
        if not latest or stamp > latest[0]:
            latest = stamp, path
    if not latest:
        return
    _, path = latest
    body, at = read(meta.parent, path, 256 * 1024)
    checks = json.loads(body).get("checks")
    if not isinstance(checks, list):
        return
    # Commands, notes and logs can contain credentials. Only return numeric evidence.
    exits = [c["exit"] for c in checks if isinstance(c, dict) and type(c.get("exit")) is int]
    if exits:
        return {"slug": path.parent.name, "at": at, "passed": exits.count(0),
                "failed": len(exits) - exits.count(0), "unknown": len(checks) - len(exits)}


def snapshot(root, cwd, session):
    if runtime:
        runtime["migrate"](DATA.parents[1], Path(root))
    meta = Path(root) / ".director"
    result = {}
    errors = (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError)
    if session:
        try:
            result["turns"] = transcript(session, cwd)
        except errors:
            pass
    if not meta.is_symlink():
        try:
            path = meta / "lead-state.md"
            body, at = read(meta.parent, path, 8192)
            result["handoff"] = {"text": plain(re.sub(r"^updated_at: .*\nengine: .*\n\n", "", body), 640),
                                 "at": at}
        except errors:
            pass
        try:
            result["checks"] = last_checks(meta)
        except errors:
            pass
    return result


class Refused(Exception):
    """Its words are for the user."""


class Pins:
    """The pins of a project: a private file, locked while it is read and changed. Two windows can use it."""

    def __init__(self, root):
        folder = DATA / "pins"
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = folder / (hashlib.sha256(root.encode()).hexdigest() + ".json")
        self.root, self.broken = root, False

    def __enter__(self):
        self.lock = os.open(self.path.with_suffix(".lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        fcntl.flock(self.lock, fcntl.LOCK_EX)
        try:
            with os.fdopen(os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW), encoding="utf-8") as stream:
                self.pins = json.load(stream)["pins"]
            if not all(isinstance(p, dict) and isinstance(p["id"], str) and isinstance(p["message"], str) and isinstance(p["answer"], str)
                       and isinstance(p["key"], str) and isinstance(p["asked"], str) and isinstance(p["session"], str) for p in self.pins):
                raise ValueError()
        except FileNotFoundError:
            self.pins = []
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            self.pins, self.broken = [], True
        return self

    def __exit__(self, *_):
        os.close(self.lock)

    def save(self):
        if self.broken:
            # Never write over pins that cannot be read.
            os.replace(self.path, self.path.with_name(f"{self.path.stem}.{time.time_ns()}.bad"))
            self.broken = False
        draft = self.path.with_suffix(f".{os.getpid()}.tmp")
        try:
            with open(draft, "x", encoding="utf-8", opener=lambda p, f: os.open(p, f | os.O_NOFOLLOW, 0o600)) as out:
                json.dump({"version": 1, "root": self.root, "pins": self.pins}, out, ensure_ascii=False)
                out.flush()
                os.fsync(out.fileno())
            os.replace(draft, self.path)
        finally:
            draft.unlink(missing_ok=True)

    def shown(self):
        return sorted((p for p in self.pins if not p.get("removed")), key=lambda p: p.get("at") or p["pinned"], reverse=True)

    def named(self, name):
        for pin in self.pins:
            if pin["id"] == name:
                return pin
        raise Refused("This pin no longer exists.")


def copied(exchange, last):
    """What a pin keeps. open: the lead can still add to its answer."""
    copy = {"open": last}
    for part in ("message", "answer"):
        text = exchange[part]
        hidden = bool(SECRET.search(text))
        copy[part] = "" if hidden else text[:KEPT]
        copy[part + "_state"] = "hidden" if hidden else "cut" if len(text) > KEPT else ""
    return copy


def excerpts(copy):
    return {"text": HIDDEN if copy.get("message_state") == "hidden" else clip(copy["message"], 160), "answer": clip(copy["answer"], 120)}


def pin_summary(pin):
    return {"id": pin["id"], "exchange": pin["key"], "session": pin["session"], "at": pin.get("at"), **excerpts(pin)}


def spoken_texts(found):
    """Each exchange with all that was said in it, newest first, as bare() leaves it. Herdr gives a command no standard input, and other
    programs can list its arguments: so pins.js gets the texts and compares them itself with what the user copied."""
    texts, size = [], 0
    for e in reversed(found):
        if not e["key"] or not e["asked"]:
            continue
        # The message is where the user typed it, not again where Director typed after it.
        message, said = bare(e["message"][:WORDS]) if e["first"] else "", [text[:WORDS] for text in e["said"]]
        shown = [drawn(text) for text in said]
        forms = [[message, *map(bare, form)] for form in ([shown] if shown == said else [shown, said])]
        one = {"exchange": e["key"], "at": e["at"], **excerpts(copied(e, False)), "forms": forms}
        size += len(json.dumps(one))
        if size > SENT:
            break
        texts.append(one)
    return texts


def heard(session, cwd):
    if not session:
        return [], [], False
    try:
        return exchanges(session, cwd)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError):
        return [], [], False


def whereabouts(pin, session, cwd):
    """What tells the message of this pin from every other one in the terminal, or why there is nothing to look for."""
    if not session:
        return {"why": "closed"}
    if (session["engine"], session["session_id"]) != (pin["engine"], pin["session"]):
        return {"why": "other"}
    found, typed, cut = heard(session, cwd)
    found = [e for e in found if e["first"]]
    mine = next((e for e in found if e["asked"] == pin["asked"]), None)
    if not mine:
        return {"why": "gone"}

    # The end of the answer is just above the next message. Short clues, ready to compare: the same "ok" can be there a hundred times.
    def clues(e):
        near = [squash(typed[i][:KEY])[:60] if 0 <= i < len(typed) else "" for i in (e["typed"] - 1, e["typed"] + 1)]
        return e["flat"][:KEY], len(e["flat"]) <= KEY, bare(e["answer"][-KEY:])[-40:], *near
    names = ("message", "whole", "answer", "previous", "next")
    # Longer ones too: "ok" is also how "ok, merge it" begins.
    others = {clues(e) for e in found if e is not mine and e["flat"].startswith(mine["flat"][:KEY])}
    return {"mine": dict(zip(names, clues(mine))), "others": [dict(zip(names, other)) for other in sorted(others)], "cut": cut}


def pin_action(root, cwd, session, action):
    name, want = action["do"], action.get("id")
    result = {}
    if name in ("pin", "texts") and not session:
        raise Refused("Director cannot read the lead's conversation yet. Try again once the lead has answered.")
    if name == "texts":
        return {"texts": spoken_texts(heard(session, cwd)[0])}
    with Pins(root) as pins:
        if name == "pin":
            found, _, _ = heard(session, cwd)
            exchange = next((e for e in reversed(found) if want in e["keys"]), None) if want else found[-1] if found else None
            if not exchange or not exchange["key"] or not exchange["asked"]:
                raise Refused("There is nothing to pin yet. Send a message to the lead first." if not want
                              else "Director cannot read this exchange any more, so it cannot pin it.")
            same = [p for p in pins.pins if (p["session"], p["key"]) == (session["session_id"], exchange["key"])]
            if same and not same[0].get("removed"):
                result["said"] = "This exchange is already pinned."
            elif len(pins.shown()) >= PINS:
                raise Refused(f"This project has {PINS} pins, the most it can have. Unpin one, then pin this exchange again.")
            else:
                pin = {"id": os.urandom(8).hex(), "engine": session["engine"], "session": session["session_id"], "key": exchange["key"],
                       "asked": exchange["asked"], "at": exchange["at"], "pinned": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **copied(exchange, exchange is found[-1])}
                pins.pins = [p for p in pins.pins if p not in same] + [pin]
                hidden = [part for part, state in (("message", "message_state"), ("answer", "answer_state")) if pin[state] == "hidden"]
                result["said"] = "Exchange pinned" + (f". The saved copy leaves out the {' and the '.join(hidden)}: it may contain a credential." if hidden else "")
                pins.save()
        elif name == "unpin":
            pin = pins.named(want)
            pins.pins = [p for p in pins.pins if p is pin or not p.get("removed")]
            pin["removed"] = time.time()
            pins.save()
        elif name == "restore":
            if len(pins.shown()) >= PINS:
                raise Refused(f"This project has {PINS} pins, the most it can have.")
            pins.named(want).pop("removed", None)
            pins.save()
        else:
            # The last answer of the last exchange is only known once the user writes again.
            open_pins = [p for p in pins.pins if session and p.get("open") and p["session"] == session["session_id"]]
            found = heard(session, cwd)[0] if open_pins else []
            by_key, changed = {e["key"]: e for e in found}, False
            for pin in open_pins:
                exchange = by_key.get(pin["key"])
                new = copied(exchange, exchange is found[-1]) if exchange else {}
                if any(pin.get(field) != value for field, value in new.items()):
                    pin.update(new)
                    changed = True
            kept = [p for p in pins.pins if not p.get("removed") or 0 <= time.time() - p["removed"] < UNDO]
            if changed or len(kept) < len(pins.pins):
                pins.pins = kept
                pins.save()
            if name in ("show", "find"):
                pin = pins.named(want)
                result["pin"] = {k: pin.get(k) for k in ("id", "engine", "at", "message", "message_state", "answer", "answer_state")}
                if name == "find":
                    result["find"] = whereabouts(pin, session, cwd)
        result["pins"] = [pin_summary(p) for p in pins.shown()]
        if pins.broken:
            result["broken"] = True
    return result


def answered(root, cwd, session, action):
    try:
        return pin_action(root, cwd, session, action)
    except Refused as no:
        return {"error": str(no)}
    except OSError:
        return {"error": "Director could not write its pins. Check the free space on your disk."}


if __name__ == "__main__":
    where, ask = (sys.argv[1], sys.argv[2], json.loads(sys.argv[3])), sys.argv[4:]
    print(json.dumps(answered(*where, json.loads(ask[0])) if ask else snapshot(*where)))
