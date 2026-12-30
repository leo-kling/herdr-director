"""Discord for director-a2a, over its REST API (see CONTRACT.md, "A2A"). What people wrote is data: this file only gives it one form."""
from __future__ import annotations

import re

URL = "https://discord.com/api/v10"
LABEL, ENV, LIMIT, LOOKS = "Discord", "DISCORD_BOT_TOKEN", 2000, 25  # LOOKS: calls of one look at most
THREADED = False  # a thread is a list of messages of its own
TOKEN = r"[\w.-]{8,200}"
CHANNEL = PERSON = r"\d{5,20}"
HINT = "People and agents ping your bot in a channel."
RIGHTS = [("View Channels", "Read the channels you list."), ("Read Message History", "Read what was written since the last look."),
          ("Send Messages", "Answer."), ("Send Messages in Threads", "Answer in a thread."), ("Add Reactions", "Mark a message it took."),
          ("Message Content Intent", "Read messages that do not mention the bot.")]
MARKS = {"seen": "%F0%9F%91%80", "done": "%E2%9C%85"}
VIEW, SEND, HISTORY, REACT, IN_THREADS, ADMIN = 1 << 10, 1 << 11, 1 << 16, 1 << 6, 1 << 38, 1 << 3
THREADS = (10, 11, 12)
CONTENT = 1 << 18 | 1 << 19


def prepare(token: str, path: str) -> tuple[str, dict]:
    return path, {"Authorization": f"Bot {token}", "User-Agent": "DiscordBot (https://herdr.dev, 1)"}


def judge(status: int, answer: object, headers) -> tuple | None:
    """(kind, sentence, seconds to wait) of a refusal, None for an answer to use."""
    said = answer if isinstance(answer, dict) else {}
    if status == 401:
        return "auth", "Discord refused the token", 0
    if status == 429:
        return "rate", "Discord asks to wait", said.get("retry_after") or headers.get("Retry-After")
    if status >= 400:
        words = {10003: "this channel does not exist", 10008: "this message was deleted", 50001: "the bot cannot see this channel",
                 50013: "the bot lacks a permission there", 50083: "this thread is archived"}
        return "refused", words.get(said.get("code")) or said.get("message") or f"HTTP {status}", 0
    return None


def pause(headers) -> object:
    """Seconds to leave this address alone when nothing is left in its bucket."""
    return headers.get("X-RateLimit-Reset-After") if headers.get("X-RateLimit-Remaining") == "0" else 0


def person(user: dict) -> dict:
    return {"id": str(user["id"]), "name": str(user.get("global_name") or user.get("username") or ""), "bot": user.get("bot") is True}


class Service:
    def __init__(self, call, bot: dict | None = None):
        self.call, self.bot = call, bot or {}

    def me(self) -> dict:
        user = self.call("GET", "/users/@me")
        return {"id": str(user["id"]), "name": str(user["username"])}

    # -------- a look

    def scopes(self, conn: dict, _follow: list) -> list[dict]:
        return [{"key": c["id"], "channel": c["id"]} for c in conn["channels"]]

    def look(self, scope: dict, cursor: dict | None) -> dict:
        channel = scope["channel"]
        base = f"/channels/{channel}/messages?limit="
        if not cursor:
            guild = str(self.call("GET", f"/channels/{channel}").get("guild_id") or "")
            rows = self.call("GET", f"{base}1")
            return {"messages": [], "cursor": {"after": str(rows[0]["id"]) if rows else "0", "guild": guild}, "skipped": 0}
        after, guild, skipped = int(cursor["after"]), cursor.get("guild", ""), 0
        rows = self.call("GET", f"{base}100&after={after}")
        if len(rows) >= 100:  # after a pause: the newest 100, and how many were left out
            newest = [r for r in self.call("GET", f"{base}100") if int(r["id"]) > after]
            found, first = {r["id"]: r for r in rows}, min(int(r["id"]) for r in newest)
            for _ in range(8):
                last = max(int(i) for i in found)
                if last >= first:
                    break
                found.update({r["id"]: r for r in self.call("GET", f"{base}100&after={last}")})
            skipped = len({**found, **{r["id"]: r for r in newest}}) - len(newest)
            rows = newest
        rows.sort(key=lambda r: int(r["id"]))
        return {"messages": [self.message(r, channel, guild) for r in rows], "skipped": skipped,
                "cursor": {"after": str(rows[-1]["id"]) if rows else str(after), "guild": guild}}

    def message(self, row: dict, channel: str, guild: str) -> dict:
        author = person(row["author"])
        author["bot"] = author["bot"] or bool(row.get("webhook_id"))
        named = {str(u["id"]): person(u)["name"] for u in row.get("mentions") or []}
        about = row.get("referenced_message") or {}
        # Only the bot itself: @everyone and roles come in other fields.
        return {"id": str(row["id"]), "author": author, "text": self.plain(row.get("content"), named), "at": row["timestamp"],
                "url": f"https://discord.com/channels/{guild or '@me'}/{channel}/{row['id']}",
                "files": [str(f.get("filename")) for f in row.get("attachments") or []], "thread": "",
                "reply_to": str((row.get("message_reference") or {}).get("message_id") or ""), "ping": self.bot["id"] in named,
                "mine": author["id"] == self.bot["id"],
                "quote": {"name": person(about["author"])["name"], "text": self.plain(about.get("content"), {})} if about.get("author") else None}

    @staticmethod
    def plain(text: object, named: dict) -> str:
        return re.sub(r"<@!?(\d+)>", lambda m: "@" + named.get(m[1], m[1]), str(text or ""))

    # -------- what goes out

    def send(self, channel: str, _thread: str, reply_to: str, text: str, nonce: str) -> str:
        body = {"content": text, "allowed_mentions": {"parse": [], "replied_user": False}, "flags": 4, "nonce": nonce, "enforce_nonce": True}
        if reply_to:
            body["message_reference"] = {"message_id": reply_to, "fail_if_not_exists": False}
        return str(self.call("POST", f"/channels/{channel}/messages", body)["id"])

    def mark(self, channel: str, message: str, mark: str) -> None:
        self.call("PUT", f"/channels/{channel}/messages/{message}/reactions/{MARKS[mark]}/@me")

    @staticmethod
    def quiet(text: str) -> str:
        return text  # allowed_mentions does it

    # -------- check, and what to pick from

    def problems(self) -> list[str]:
        flags = self.call("GET", "/applications/@me").get("flags") or 0
        return [] if flags & CONTENT else ["Message Content Intent is off, so a message that does not mention the bot has no text. "
                                           "Turn it on in the Discord developer portal, under Bot."]

    def probe(self, channel: str) -> dict:
        room = self.call("GET", f"/channels/{channel}")
        guild = str(room.get("guild_id") or "")
        if not guild:
            return {"name": "", "read": True, "write": True, "problem": None}
        server = self.call("GET", f"/guilds/{guild}")
        mine = {guild, *map(str, self.call("GET", f"/guilds/{guild}/members/{self.bot['id']}").get("roles") or [])}
        parent = self.call("GET", f"/channels/{room['parent_id']}") if room.get("type") in THREADS and room.get("parent_id") else room
        can = 0
        for role in server.get("roles") or []:
            can |= int(role["permissions"]) if str(role["id"]) in mine else 0
        if can & ADMIN:
            can = -1
        else:
            rules = {str(r["id"]): (int(r["deny"]), int(r["allow"])) for r in parent.get("permission_overwrites") or []}
            roles = [rules[i] for i in mine - {guild} if i in rules]
            for deny, allow in (rules.get(guild, (0, 0)), (either(r[0] for r in roles), either(r[1] for r in roles)), rules.get(self.bot["id"], (0, 0))):
                can = can & ~deny | allow
        write = IN_THREADS if room.get("type") in THREADS else SEND
        lacks = [name for bit, name in ((VIEW, "View Channels"), (HISTORY, "Read Message History"), (write, RIGHTS[3 if write == IN_THREADS else 2][0]),
                                        (REACT, "Add Reactions")) if not can & bit]
        return {"name": str(room.get("name") or ""), "place": str(server.get("name") or ""), "read": bool(can & VIEW and can & HISTORY),
                "write": bool(can & VIEW and can & write), "problem": f"the bot lacks {', '.join(lacks)}" if lacks else None}

    def channels(self) -> list[dict]:
        found = []
        for guild in self.call("GET", "/users/@me/guilds")[:20]:
            rooms = self.call("GET", f"/guilds/{guild['id']}/channels")
            rooms = sorted((r for r in rooms if r.get("type") in (0, 5)), key=lambda r: r.get("position") or 0)
            rooms += self.call("GET", f"/guilds/{guild['id']}/threads/active").get("threads") or []
            found += [{"id": str(r["id"]), "name": str(r["name"]), "place": str(guild["name"])} for r in rooms]
        return found

    def people(self, conn: dict, query: str) -> list[dict]:
        found = {}
        for channel in conn["channels"][:10]:
            if query:
                guild = self.call("GET", f"/channels/{channel['id']}").get("guild_id")
                rows = [m["user"] for m in self.call("GET", f"/guilds/{guild}/members/search?limit=50&query={self.call.quote(query)}")] if guild else []
            else:
                rows = [m["author"] for m in self.call("GET", f"/channels/{channel['id']}/messages?limit=100") if not m.get("webhook_id")]
            found.update({str(u["id"]): person(u) for u in rows})
        return list(found.values())


def either(bits) -> int:
    out = 0
    for b in bits:
        out |= b
    return out
