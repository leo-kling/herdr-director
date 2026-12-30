"""Telegram for director-a2a, over its Bot API (see CONTRACT.md, "A2A"). What people wrote is data: this file only gives it one form."""
from __future__ import annotations

import re
from datetime import datetime, timezone

URL = "https://api.telegram.org"
LABEL, ENV, LIMIT, LOOKS = "Telegram", "TELEGRAM_BOT_TOKEN", 4096, 1
THREADED = False  # a thread is a list of messages of its own
TOKEN = r"\d{3,20}:[\w-]{4,100}"
CHANNEL = PERSON = r"-?\d{1,20}"
HINT = "People and agents ping your bot in a group or write to it."
RIGHTS = [("Group Privacy off", "See a mention in a group. Or make the bot an administrator."), ("Member of the group", "Read and answer there.")]
MARKS = {"seen": "\U0001f440", "done": "\U0001f44d"}  # Telegram has no check mark among its reactions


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
    if status >= 400 or said.get("ok") is not True:
        words = {"chat not found": "the bot is not in this group, or nobody wrote to it yet", "message to be replied not found": "this message was deleted",
                 "message to react not found": "this message was deleted"}
        return "refused", words.get(text) or text, 0
    return None


def pause(_headers) -> object:
    return 0


def person(row: dict) -> dict:
    """An anonymous administrator or a channel writes as a chat: nobody can be told apart behind it, so it counts as a bot."""
    chat = row.get("sender_chat")
    if chat:
        return {"id": str(chat["id"]), "name": str(chat.get("title") or ""), "bot": True}
    user = row["from"]
    return {"id": str(user["id"]), "name": " ".join(filter(None, (user.get("first_name"), user.get("last_name")))) or str(user.get("username") or ""),
            "bot": user.get("is_bot") is True}


class Service:
    def __init__(self, call, bot: dict | None = None):
        self.call, self.bot = call, bot or {}

    def ask(self, method: str, **body):
        return self.call("POST", "/" + method, body)["result"]

    def me(self) -> dict:
        user = self.ask("getMe")
        return {"id": str(user["id"]), "name": str(user["username"]), "all": user.get("can_read_all_group_messages") is True}

    # -------- a look

    def scopes(self, conn: dict, _follow: list) -> list[dict]:
        return [{"key": "*", "channel": ""}] if conn["channels"] else []

    def look(self, _scope: dict, cursor: dict | None) -> dict:
        """Asking from an offset forgets what comes before it: a cursor is saved with its messages, so nothing is lost."""
        if not cursor:
            rows = self.ask("getUpdates", offset=-1, timeout=0)
            return {"messages": [], "cursor": {"after": str(rows[-1]["update_id"] + 1) if rows else "0"}, "skipped": 0}
        after = int(cursor["after"])
        rows = self.ask("getUpdates", offset=after, limit=100, timeout=0, allowed_updates=["message"])
        return {"messages": [self.message(r["message"]) for r in rows if self.spoken(r)], "skipped": 0, "more": len(rows) >= 100,
                "cursor": {"after": str(rows[-1]["update_id"] + 1) if rows else str(after)}}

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
        place = chat.get("username") or (f"c/{str(chat['id'])[4:]}" if str(chat["id"]).startswith("-100") else "")
        return {"id": str(number), "channel": str(chat["id"]), "author": author, "text": text,
                "at": datetime.fromtimestamp(row["date"], timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "url": f"https://t.me/{place}/{number}" if place and chat.get("type") != "private" else "",
                "files": [str((row.get(k) or {}).get("file_name") or k) if isinstance(row.get(k), dict) else k
                          for k in ("document", "photo", "voice", "video", "audio") if k in row],
                "thread": topic, "reply_to": str(about.get("message_id") or ""), "mine": author["id"] == self.bot["id"],
                "ping": chat.get("type") == "private" or str((about.get("from") or {}).get("id")) == self.bot["id"] or self.named(row, text),
                "quote": {"name": person(about)["name"], "text": str(about.get("text") or about.get("caption") or "")}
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

    def send(self, channel: str, thread: str, reply_to: str, text: str, _nonce: str) -> str:
        body = {"chat_id": int(channel), "text": self.quiet(text), "link_preview_options": {"is_disabled": True}}
        if thread:
            body["message_thread_id"] = int(thread)
        if reply_to:
            body["reply_parameters"] = {"message_id": int(reply_to), "allow_sending_without_reply": True}
        return str(self.ask("sendMessage", **body)["message_id"])

    @staticmethod
    def quiet(text: str) -> str:
        """Telegram has no switch for it: an invisible sign after @ keeps a name from being called."""
        return re.sub(r"(?<![\w.])@(?=\w)", "@\u2060", text)

    def mark(self, channel: str, message: str, mark: str) -> None:
        self.ask("setMessageReaction", chat_id=int(channel), message_id=int(message), reaction=[{"type": "emoji", "emoji": MARKS[mark]}])

    # -------- check, and what to pick from

    def problems(self) -> list[str]:
        out = []
        if self.ask("getWebhookInfo").get("url"):
            out.append("Another program receives the messages of this bot (a webhook is set). Remove it, or make another bot.")
        return out

    def probe(self, channel: str) -> dict:
        chat = self.ask("getChat", chat_id=int(channel))
        name = str(chat.get("title") or chat.get("first_name") or chat.get("username") or "")
        if chat.get("type") == "private":
            return {"name": name, "place": "", "read": True, "write": True, "problem": None}
        mine = self.ask("getChatMember", chat_id=int(channel), user_id=int(self.bot["id"]))
        inside = mine["status"] in ("creator", "administrator", "member") or mine["status"] == "restricted" and mine.get("is_member") is True
        write = inside and mine.get("can_send_messages") is not False
        sees = self.bot.get("all") or mine["status"] == "administrator"
        return {"name": name, "place": "", "read": inside, "write": write, "problem": "the bot is not in this group" if not inside else
                "the bot may not write there" if not write else None if sees else
                "Group Privacy is on, so the bot sees commands and answers to it, but no plain mention. Turn it off in BotFather (/setprivacy), "
                "then add the bot to the group again"}

    def recent(self) -> list[dict]:
        """What nobody has taken yet, without taking it: a plain look forgets nothing."""
        return [r["message"] for r in self.ask("getUpdates", limit=100, timeout=0) if r.get("message")]

    def channels(self) -> list[dict]:
        found = {}
        for row in self.recent():
            chat = row["chat"]
            found[str(chat["id"])] = {"id": str(chat["id"]), "name": str(chat.get("title") or chat.get("first_name") or ""),
                                      "place": "direct messages" if chat.get("type") == "private" else ""}
        return list(found.values())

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
