"""Telegram for director-a2a, over its Bot API (see CONTRACT.md, "A2A"). What people wrote is data: this file only gives it one form."""
from __future__ import annotations

import re
import time
from datetime import datetime, timezone

URL = "https://api.telegram.org"
LABEL, ENV, LIMIT, LOOKS = "Telegram", "TELEGRAM_BOT_TOKEN", 4096, 1
THREADED = False  # a thread is a list of messages of its own
TOKEN = r"\d{3,20}:[\w-]{4,100}"
SHAPE = r"\d{6,12}:[\w-]{30,}"  # what a real one looks like, to find it among the names of .env
CREATE = MANAGE = "https://t.me/botfather"
PAGE = "Open BotFather"
CHANNEL, PERSON, MESSAGE = r"-?\d{1,20}", r"-?\d{1,20}", r"\d{1,20}"
HERE = "group"  # what a bot is added to
HINT = "People and agents ping your bot in a group or write to it."
RIGHTS = [("Group Privacy off", "See a mention in a group. Or make the bot an administrator."), ("Member of the group", "Read and answer there.")]
MARKS = {"seen": "\U0001f440", "done": "\U0001f44d"}  # Telegram has no check mark among its reactions
PRIVACY = ("Group Privacy is on, so the bot sees commands and answers to it, but no plain mention. Turn it off in BotFather (/setprivacy), "
           "then add the bot to the group again")


def prepare(token: str, path: str) -> tuple[str, dict]:
    return f"/bot{token}{path}", {}


def judge(status: int, answer: object, headers) -> tuple | None:
    said = answer if isinstance(answer, dict) else {}
    text = str(said.get("description") or "").partition(": ")[2] or f"HTTP {status}"
    if status == 429:
        return "rate", "Telegram asks to wait", (said.get("parameters") or {}).get("retry_after") or headers.get("Retry-After")
    if status == 401 or (status == 404 and said.get("description") == "Not Found"):
        return "auth", "Telegram refused the token", 0
    if status == 409:
        return "down", "another program reads the messages of this bot", 0
    if status < 400 and said.get("ok") is None:
        return "down", "Telegram: the answer cannot be read", 0
    if status >= 400 or said.get("ok") is not True:
        words = {"chat not found": "the bot is not in this group, or nobody wrote to it yet", "message to be replied not found": "this message was deleted",
                 "message to react not found": "this message was deleted"}
        return "refused", words.get(text) or text, 0
    return None


def pause(_headers) -> object:
    return 0


def invite(bot: dict, _app: str) -> str:
    """Opens Telegram, which asks for the group."""
    return f"https://t.me/{bot['name']}?startgroup" if re.fullmatch(r"\w{3,64}", bot.get("name", "")) else ""


def migration(saved: dict, conn: dict) -> str:
    """A listed group changed ID. Only the user can choose the replacement."""
    cursor = saved["cursors"].get(conn["id"], {}).get("*", {})
    for room in conn["channels"]:
        if room["id"] in cursor.get("migrated", []):
            return f"Telegram group {room['id']} has a new ID. Add it again under Channels and remove the old ID."
    return ""


def person(row: dict) -> dict:
    """An anonymous administrator or a channel writes as a chat: nobody can be told apart behind it, so it counts as a bot."""
    chat = row.get("sender_chat")
    if chat:
        return {"id": str(chat["id"]), "name": str(chat.get("title") or ""), "bot": True}
    user = row["from"]
    return {"id": str(user["id"]), "name": " ".join(filter(None, (user.get("first_name"), user.get("last_name")))) or str(user.get("username") or ""),
            "bot": user.get("is_bot") is True}


def forwarded(row: dict) -> bool:
    """Whether nothing in it is of the person who sends it. Earlier versions of the Bot API gave forward_date."""
    return "forward_origin" in row or "forward_date" in row


class Service:
    def __init__(self, call, bot: dict | None = None):
        self.call, self.bot, self.app = call, bot or {}, ""

    def ask(self, method: str, **body):
        return self.call("POST", "/" + method, body)["result"]

    def me(self) -> dict:
        user = self.ask("getMe")
        return {"id": str(user["id"]), "name": str(user["username"]), "all": user.get("can_read_all_group_messages") is True}

    # -------- a look

    def scopes(self, conn: dict, _follow: list, _cursors: dict) -> list[dict]:
        return [{"key": "*", "channel": "", "rooms": [c["id"] for c in conn["channels"]]}] if conn["channels"] else []

    def look(self, scope: dict, cursor: dict | None) -> dict:
        """Asking from an offset forgets what comes before it: a cursor is saved with its messages, so nothing is lost.

        rooms, in a cursor: the groups whose messages count. One that was just listed joins them once everything that waited was read."""
        now = int(time.time())
        if not cursor:
            rows = self.ask("getUpdates", offset=-1, timeout=0)
            return {"messages": [], "cursor": self.cursor(rows, scope["rooms"], now), "skipped": 0}
        # Telegram keeps one day of updates and may restart numbering after a quiet week.
        # Only confirm a recent, committed batch. An empty answer retires the offset.
        after, rooms = int(cursor["after"]), cursor["rooms"]
        age = now - cursor.get("read_at", 0)
        offset = after if 0 <= age < 86400 else 0
        rows = self.ask("getUpdates", offset=offset, limit=100, timeout=0, allowed_updates=["message"])
        more = len(rows) >= 100
        next_cursor = self.cursor(rows, rooms if more else scope["rooms"], now)
        if after and not offset and ("read_at" not in cursor or age < 0):
            # An older Director saved no date. Its last page may still await confirmation.
            for i, update in enumerate(rows):
                if update["update_id"] == after - 1:
                    rows = rows[i + 1:]
                    break
        moved, messages = set(cursor.get("migrated", [])).intersection(rooms), []
        for update in rows:
            row = update.get("message") or {}
            channel = str((row.get("chat") or {}).get("id"))
            if channel in rooms and row.get("migrate_to_chat_id"):
                moved.add(channel)
            elif self.spoken(update):
                message = self.message(row)
                if message["channel"] in rooms:
                    messages.append(message)
        if moved:
            next_cursor["migrated"] = sorted(moved)
        return {"messages": messages, "skipped": 0, "more": more, "cursor": next_cursor}

    @staticmethod
    def cursor(rows: list, rooms: list, now: int) -> dict:
        if not rows:
            return {"after": "0", "rooms": rooms}
        return {"after": str(rows[-1]["update_id"] + 1), "rooms": rooms, "read_at": now}

    @staticmethod
    def spoken(update: dict) -> bool:
        row = update.get("message") or {}
        return bool(row.get("from") or row.get("sender_chat")) and any(k in row for k in ("text", "caption", "document", "photo", "voice", "video", "audio"))

    def message(self, row: dict) -> dict:
        chat, about, author = row["chat"], row.get("reply_to_message") or {}, person(row)
        if about.get("forum_topic_created"):
            about = {}  # the start of a topic, not an answer to somebody
        text = str(row.get("text") or row.get("caption") or "")
        number, topic = row["message_id"], str(row.get("message_thread_id") or "") if row.get("is_topic_message") else ""
        files = [str((row.get(k) or {}).get("file_name") or k) if isinstance(row.get(k), dict) else k for k in ("document", "photo", "voice", "video", "audio") if k in row]
        sent_on = forwarded(row)  # a mention in it calls nobody
        place = chat.get("username") or (f"c/{str(chat['id'])[4:]}" if str(chat["id"]).startswith("-100") else "")
        return {"id": str(number), "channel": str(chat["id"]), "author": author, "text": "" if sent_on else text,
                "at": datetime.fromtimestamp(row["date"], timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "url": f"https://t.me/{place}/{number}" if place and chat.get("type") != "private" else "",
                "files": [] if sent_on else files, "forward": {"text": text, "files": files} if sent_on else None,
                "thread": topic, "reply_to": str(about.get("message_id") or ""), "mine": author["id"] == self.bot["id"],
                "ping": chat.get("type") == "private" or str((about.get("from") or {}).get("id")) == self.bot["id"] or not sent_on and self.named(row, text),
                "quote": {**person(about), "text": "Forwarded: " * forwarded(about) + str(about.get("text") or about.get("caption") or "")}
                if about.get("from") or about.get("sender_chat") else None}

    def named(self, row: dict, text: str) -> bool:
        """An offset counts UTF-16 units. A name typed inside a link or some code is no mention."""
        units, mine = text.encode("utf-16-le"), "@" + self.bot["name"].casefold()
        for spot in [*(row.get("entities") or []), *(row.get("caption_entities") or [])]:
            word = units[2 * spot["offset"]:2 * (spot["offset"] + spot["length"])].decode("utf-16-le", "replace").casefold()
            if (spot["type"] == "mention" and word == mine or spot["type"] == "bot_command" and word.endswith(mine)
                    or spot["type"] == "text_mention" and str(spot["user"]["id"]) == self.bot["id"]):
                return True
        return False

    # -------- what goes out

    def send(self, channel: str, thread: str, reply_to: str, text: str, _nonce: str, _ask: str = "") -> str:
        body = {"chat_id": int(channel), "text": self.quiet(text), "link_preview_options": {"is_disabled": True}}
        if thread:
            body["message_thread_id"] = int(thread)
        if reply_to:
            body["reply_parameters"] = {"message_id": int(reply_to), "allow_sending_without_reply": True}
        return str(self.ask("sendMessage", **body)["message_id"])

    def own(self, *_) -> None:
        """Telegram does not give back what a bot wrote."""

    @staticmethod
    def quiet(text: str) -> str:
        """Telegram has no switch for it: an invisible sign after @ keeps a name from being called."""
        return re.sub(r"(?<!\w)@(?=\w)", "@\u2060", text)

    def mark(self, channel: str, message: str, mark: str) -> None:
        self.ask("setMessageReaction", chat_id=int(channel), message_id=int(message), reaction=[{"type": "emoji", "emoji": MARKS[mark]}])

    # -------- check, and what to pick from

    def problems(self, alone: bool) -> list[tuple[str, str]]:
        """alone: it has no channel yet. Later, probe says it of each group: an administrator sees everything."""
        out = []
        if self.ask("getWebhookInfo").get("url"):
            out.append(("webhook_set", "Another program receives the messages of this bot (a webhook is set). Remove it, or make another bot."))
        if alone and not self.bot.get("all"):
            out.append(("privacy_on", PRIVACY[:1].upper() + PRIVACY[1:] + "."))
        return out

    def places(self) -> int | None:
        """The groups and chats where somebody wrote lately. None when a webhook takes the messages: nobody can tell."""
        return None if self.ask("getWebhookInfo").get("url") else len(self.channels()[0])

    def probe(self, channel: str, _shared: bool = False) -> dict:
        chat = self.ask("getChat", chat_id=int(channel))
        name = str(chat.get("title") or chat.get("first_name") or chat.get("username") or "")
        if chat.get("type") == "private":
            return {"name": name, "place": "", "read": True, "write": True, "problem": None}
        mine = self.ask("getChatMember", chat_id=int(channel), user_id=int(self.bot["id"]))
        inside = mine["status"] in ("creator", "administrator", "member") or mine["status"] == "restricted" and mine.get("is_member") is True
        write = inside and mine.get("can_send_messages") is not False
        sees = self.bot.get("all") or mine["status"] == "administrator"
        return {"name": name, "place": "", "read": inside, "write": write, "problem": "the bot is not in this group" if not inside else
                "the bot may not write there" if not write else None if sees else PRIVACY, "lacks": "" if sees or not write else "privacy_on"}

    def recent(self) -> list[dict]:
        """What nobody has taken yet, without taking it: a plain look forgets nothing."""
        return [r["message"] for r in self.ask("getUpdates", limit=100, timeout=0) if r.get("message")]

    def channels(self) -> tuple[list[dict], int]:
        found = {}
        for row in self.recent():
            chat = row["chat"]
            found[str(chat["id"])] = {"id": str(chat["id"]), "name": str(chat.get("title") or chat.get("first_name") or ""),
                                      "place": "direct messages" if chat.get("type") == "private" else ""}
        return list(found.values()), 0

    def people(self, conn: dict, query: str) -> list[dict]:
        found = {}
        for channel in conn["channels"][:10]:
            if channel["id"].startswith("-"):
                for row in self.ask("getChatAdministrators", chat_id=int(channel["id"])):
                    found[str(row["user"]["id"])] = person({"from": row["user"]})
        for row in self.recent():
            who = person(row)
            found[who["id"]] = who
        found.pop(self.bot["id"], None)
        return [p for p in found.values() if query.casefold() in p["name"].casefold()]
