"""Discord for director-a2a, over its REST API (see CONTRACT.md, "A2A"). What people wrote is data: this file only gives it one form."""
from __future__ import annotations

import re
from email.utils import parsedate_to_datetime

URL = "https://discord.com/api/v10"
LABEL, ENV, LIMIT, LOOKS = "Discord", "DISCORD_BOT_TOKEN", 2000, 25  # LOOKS: calls of one look at most
THREADED = False  # a thread is a list of messages of its own
TOKEN = r"[\w.-]{8,200}"
SHAPE = r"[MNO][\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}"  # what a real one looks like, to find it among the names of .env
CREATE = "https://discord.com/developers/applications?new_application=true"
MANAGE, PAGE = "https://discord.com/developers/applications/select/bot", "Open the Bot page"  # Discord first asks for the application
CHANNEL = PERSON = MESSAGE = r"\d{5,20}"
HERE = "server"  # what a bot is added to
HINT = "People and agents ping your bot in a channel."
RIGHTS = [("View Channels", "Read the channels you list."), ("Read Message History", "Read what was written since the last look."),
          ("Send Messages", "Answer."), ("Send Messages in Threads", "Answer in a thread."),
          ("Create Public Threads", "Take a request in a channel that several teams share."), ("Add Reactions", "Mark a message it took."),
          ("Attach Files", "Send images."), ("Message Content Intent", "Read messages that do not mention the bot.")]
ATTACH = 1 << 15
MARKS = {"seen": "%F0%9F%91%80", "work": "%F0%9F%94%A7", "done": "%E2%9C%85"}  # eyes, a tool, a check mark
VIEW, SEND, HISTORY, REACT, IN_THREADS, ADMIN, MANAGE_THREADS, OPEN = 1 << 10, 1 << 11, 1 << 16, 1 << 6, 1 << 38, 1 << 3, 1 << 34, 1 << 35
THREADS, PRIVATE = (10, 11, 12), 12
SPOKEN = (0, 19, 20, 23)  # what somebody wrote. The other types say that somebody joined, pinned a message or opened a thread
HAS_THREAD = 1 << 5
TAKEN, NO_MESSAGE, NO_CHANNEL, NO_RIGHT = 160004, 10008, 10003, (50001, 50013)  # codes of Discord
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
                 50013: "the bot lacks a permission there", 50083: "this thread is archived", 160005: "this thread is locked",
                 160006: "this server has too many open threads"}
        return "refused", words.get(said.get("code")) or said.get("message") or f"HTTP {status}", 0
    return None


def pause(headers) -> object:
    """Seconds to leave this address alone when nothing is left in its bucket."""
    return headers.get("X-RateLimit-Reset-After") if headers.get("X-RateLimit-Remaining") == "0" else 0


def invite(_bot: dict, app: str) -> str:
    """The link that adds the bot to a server with the permissions above and no other. It needs no setting of the Installation page."""
    return f"https://discord.com/oauth2/authorize?client_id={app}&scope=bot&permissions={VIEW | SEND | HISTORY | REACT | IN_THREADS | OPEN | ATTACH}" if re.fullmatch(CHANNEL, app) else ""


def person(user: dict) -> dict:
    return {"id": str(user["id"]), "name": str(user.get("global_name") or user.get("username") or ""), "bot": user.get("bot") is True}


class Service:
    def __init__(self, call, bot: dict | None = None):
        self.call, self.bot, self.app, self.roles, self.bot_roles, self.rooms = call, bot or {}, "", {}, {}, {}
        self.unreadable = set()

    def room(self, channel):
        """Check the channel before accessing messages, even with an existing cursor."""
        if channel not in self.rooms:
            room = self.call("GET", f"/channels/{channel}")
            if room.get("type") in (1, 3) or not room.get("guild_id"):
                raise self.call.Trouble("refused", "Private messages to the bot are not read")
            self.rooms[channel] = room
        return self.rooms[channel]

    def me(self) -> dict:
        user = self.call("GET", "/users/@me")
        return {"id": str(user["id"]), "name": str(user["username"])}

    # -------- a look

    def scopes(self, conn: dict, _follow: list, cursors: dict) -> list[dict]:
        """The channels, and the threads of the shared ones where somebody wrote: one more call for a server."""
        listed = [c["id"] for c in conn["channels"]]
        self.owners = {}
        known = {c: cursors[c] for c in conn["shared"] if c in listed and cursors.get(c)}
        out = [{"key": c, "channel": c, "shared": c in conn["shared"]} for c in listed]
        # A person may have written between the last read and archive. Archived threads leave the active list.
        for key, cursor in cursors.items():
            home, _, ident = key.partition(":")
            if cursor.get("after_close") and home in known:
                out.append({"key": key, "channel": home, "thread": ident, "checking": True})
        for guild in sorted({at["guild"] for at in known.values() if at.get("guild")}):
            for room in self.active(guild):
                home, ident = str(room.get("parent_id")), str(room["id"])
                if home not in known or room.get("type") == PRIVATE or ident in listed:
                    continue
                if room.get("owner_id"):
                    self.owners[ident] = str(room["owner_id"])
                at = cursors.get(f"{home}:{ident}") or {"after": known[home].get("since") or known[home]["after"]}
                if not at.get("after_close") and int(room.get("last_message_id") or 0) > int(at["after"]):
                    out.append({"key": f"{home}:{ident}", "channel": home, "thread": ident, "after": at["after"], "guild": guild})
        return out

    def active(self, guild: str) -> list[dict]:
        try:
            return self.call("GET", f"/guilds/{guild}/threads/active").get("threads") or []
        except Exception as exc:
            if getattr(exc, "kind", "") != "refused":
                raise
            return []

    def newer(self, room: str, after: int) -> tuple[list[dict], int]:
        """The rows since then, oldest first. After a pause: the newest 100, and how many were left out."""
        base, skipped = f"/channels/{room}/messages?limit=", 0
        rows = self.call("GET", f"{base}100&after={after}")
        if len(rows) >= 100:
            newest = [r for r in self.call("GET", f"{base}100") if int(r["id"]) > after]
            found, first = {r["id"]: r for r in rows}, min(int(r["id"]) for r in newest)
            for _ in range(8):
                last = max(int(i) for i in found)
                if last >= first:
                    break
                found.update({r["id"]: r for r in self.call("GET", f"{base}100&after={last}")})
            skipped = len({**found, **{r["id"]: r for r in newest}}) - len(newest)
            rows = newest
        return sorted(rows, key=lambda r: int(r["id"])), skipped

    def look(self, scope: dict, cursor: dict | None) -> dict:
        """since, in a cursor: the moment of the first look at this channel. A thread with nothing read yet starts there."""
        channel, thread = scope["channel"], scope.get("thread", "")
        home = self.room(channel)
        if thread:
            cursor = cursor or {"after": scope["after"], "guild": scope["guild"], "runs": 0, "last": ""}
        elif not cursor:
            guild = str(home["guild_id"])
            rows = self.call("GET", f"/channels/{channel}/messages?limit=1")
            after = str(rows[0]["id"]) if rows else "0"
            # Threads can have newer messages than the channel, also those that Discord put away: its own clock counts for them.
            threads = [int(r.get("last_message_id") or 0) for r in self.active(guild) if str(r.get("parent_id")) == channel] if scope.get("shared") and guild else []
            return {"messages": [], "cursor": {"after": after, "guild": guild, "since": str(max(int(after), first_id(self.call.headers.get("Date")), *threads))}, "skipped": 0}
        after, guild = int(cursor["after"]), cursor.get("guild", "")
        more = False
        if scope.get("checking"):  # a correction before Send can be older than the newest 100
            rows, skipped, last = [], 0, after
            for _ in range(9):
                page = self.call("GET", f"/channels/{thread or channel}/messages?limit=100&after={last}")
                rows.extend(sorted(page, key=lambda r: int(r["id"])))
                more = len(page) == 100
                if not more:
                    break
                last = int(rows[-1]["id"])
        else:
            rows, skipped = self.newer(thread or channel, after)
        now, messages = {**cursor, "after": str(rows[-1]["id"]) if rows else str(after)}, []
        if not more:
            now.pop("after_close", None)
        if not thread:
            now.setdefault("since", str(after))
        for row in rows:
            if row.get("type", 0) not in SPOKEN:
                continue
            message = self.message(row, channel, guild, thread)
            if thread and not (message["author"]["bot"] and self.call.is_notice(message["text"])):
                now["runs"], now["last"] = in_a_row(message["author"], now["runs"], now["last"])
                message["runs"] = now["runs"]
            messages.append(message)
        return {"messages": messages, "skipped": skipped, "cursor": now, "more": more}

    def role(self, guild: str) -> str:
        """The role that Discord made for this bot, "" without one. It has the bot's name, so people pick it for the bot after an @."""
        if guild and guild not in self.roles:
            try:
                found = self.call("GET", f"/guilds/{guild}").get("roles") or []
            except Exception as exc:
                if getattr(exc, "kind", "") != "refused":
                    raise
                found = []
            self.bot_roles[guild] = {str(r["id"]) for r in found if (r.get("tags") or {}).get("bot_id")}
            self.roles[guild] = next((str(r["id"]) for r in found if str((r.get("tags") or {}).get("bot_id") or "") == self.bot["id"]), "")
        return self.roles.get(guild, "")

    def message(self, row: dict, channel: str, guild: str, thread: str = "") -> dict:
        author = person(row["author"])
        author["bot"] = author["bot"] or bool(row.get("webhook_id"))
        named = {str(u["id"]): person(u)["name"] for u in row.get("mentions") or []}
        bots = [person(u)["name"] for u in row.get("mentions") or [] if u.get("bot") is True]
        about, sent_on = row.get("referenced_message") or {}, forwarded(row)
        text = self.plain(row.get("content"), named)
        called = bool(row.get("mention_roles")) and self.role(guild) in map(str, row["mention_roles"])
        if called:
            text = text.replace(f"<@&{self.role(guild)}>", "@" + self.bot["name"])
            bots.append(self.bot["name"])
        others = {str(u["id"]) for u in row.get("mentions") or [] if u.get("bot") is True} - {self.bot["id"]}
        # Only the bot itself, or its own role: @everyone and the other roles call somebody else.
        return {"id": str(row["id"]), "channel": channel, "author": author, "text": text, "bots": bots, "at": row["timestamp"],
                "url": f"https://discord.com/channels/{guild or '@me'}/{thread or channel}/{row['id']}",
                "files": attached(row), "forward": self.copy(sent_on) if sent_on else None, "thread": thread,
                "reply_to": "" if sent_on is not None else str((row.get("message_reference") or {}).get("message_id") or ""), "ping": self.bot["id"] in named or called or str((about.get("author") or {}).get("id")) == self.bot["id"],
                "mine": author["id"] == self.bot["id"], "others": bool(others or thread and (about.get("author") or {}).get("bot") or not called and self.bots_called(row, guild)),
                "threaded": threaded(row), "follows": threaded(about), "pinned": row.get("pinned") is True,
                "quote": self.quoted(about) if about.get("author") else None}

    def copy(self, row: dict) -> dict:
        """What a forward holds. Discord does not say who wrote it."""
        return {"text": self.plain(row.get("content"), {str(u["id"]): person(u)["name"] for u in row.get("mentions") or []}), "files": attached(row)}

    def quoted(self, row: dict) -> dict:
        """The message that somebody answers. When it is itself a forward, its own words are often empty."""
        inside = self.copy(forwarded(row) or {})
        text = "\n".join(filter(None, (self.plain(row.get("content"), {}), inside["text"] and "Forwarded: " + inside["text"])))
        return {**person(row["author"]), "text": text, "files": attached(row) + inside["files"]}

    def bots_called(self, row: dict, guild: str) -> bool:
        """Whether a role that it mentions is the one of a bot."""
        self.role(guild) if row.get("mention_roles") else None
        return bool(self.bot_roles.get(guild, set()) & set(map(str, row.get("mention_roles") or [])))

    @staticmethod
    def plain(text: object, named: dict) -> str:
        return re.sub(r"<@!?(\d+)>", lambda m: "@" + named.get(m[1], m[1]), str(text or ""))

    # -------- what goes out

    def send(self, channel: str, thread: str, reply_to: str, text: str, nonce: str, ask: str = "", files=(), require_source: bool = False) -> str:
        """ask: the one bot that this message mentions. Nobody else is ever pinged, whatever the text says."""
        self.room(channel)
        body = {"content": f"<@{ask}> {text}" if ask else text, "allowed_mentions": {"parse": [], "replied_user": False, **({"users": [ask]} if ask else {})},
                "flags": 4, "nonce": nonce, "enforce_nonce": True}
        if reply_to and reply_to != thread:  # the message that a thread started from is not in it
            body["message_reference"] = {"message_id": reply_to, "fail_if_not_exists": require_source}
        if files:
            body["attachments"] = [{"id": i, "filename": name} for i, (name, _, _) in enumerate(files)]
        row = self.call("POST", f"/channels/{thread or channel}/messages", body, **({"files": files} if files else {}))
        if files and attachments(row) != [(name, len(data)) for name, _, data in files]:
            raise LookupError("the receipt does not match the images")
        if str(row.get("channel_id") or thread or channel) != (thread or channel):
            raise LookupError("the receipt of another channel")
        return str(row["id"])

    def edit_notice(self, channel: str, thread: str, ident: str, text: str) -> None:
        self.room(channel)
        row = self.call("PATCH", f"/channels/{thread or channel}/messages/{ident}",
                        {"content": text, "allowed_mentions": {"parse": [], "replied_user": False}})
        if str(row["id"]) != ident:
            raise LookupError("the receipt of another message")

    def mark(self, channel: str, message: str, mark: str) -> None:
        self.room(channel)
        self.call("PUT", f"/channels/{channel}/messages/{message}/reactions/{MARKS[mark]}/@me")

    def unmark(self, channel: str, message: str, mark: str) -> None:
        """Its own mark only: @me. Discord refuses it when there is none, which is fine."""
        self.room(channel)
        self.call("DELETE", f"/channels/{channel}/messages/{message}/reactions/{MARKS[mark]}/@me")

    # -------- a shared channel: a request belongs to the team whose bot opened its thread

    def one(self, channel: str, ident: str, guild: str) -> dict | None:
        """A message as it is now, None once it was deleted."""
        self.room(channel)
        try:
            return self.message(self.call("GET", f"/channels/{channel}/messages/{ident}"), channel, guild)
        except Exception as exc:
            if getattr(exc, "code", 0) != NO_MESSAGE:
                raise
            return None

    def again(self, channel: str, thread: str, idents: list[str], guild: str) -> dict:
        """{id: message} of these as they are now, without those that were deleted. One request, from the oldest on, unless 100 others are between them."""
        found, left = {}, sorted(idents, key=int)
        while left:
            rows = self.call("GET", f"/channels/{thread or channel}/messages?limit=100&after={int(left[0]) - 1}")
            found.update({str(r["id"]): self.message(r, channel, guild, thread) for r in rows if str(r["id"]) in left})
            left = [i for i in left if len(rows) >= 100 and int(i) > max(int(r["id"]) for r in rows)]
        return found

    def above(self, channel: str, thread: str, ident: str, count: int) -> list[dict]:
        """What was written there just before this message, oldest first."""
        guild = str(self.room(channel)["guild_id"])
        rows = self.call("GET", f"/channels/{thread or channel}/messages?limit={count}&before={ident}")
        rows = sorted((r for r in rows if r.get("type", 0) in SPOKEN and int(r["id"]) < int(ident)), key=lambda r: int(r["id"]))
        return [self.message(r, channel, guild, thread) for r in rows[-count:]]

    def still(self, channel: str, oldest: str, guild: str) -> tuple[dict, int]:
        """{id: message} of the 100 from this one on, and the last id that this answer covers."""
        self.room(channel)
        rows = self.call("GET", f"/channels/{channel}/messages?limit=100&after={int(oldest) - 1}")
        return ({str(r["id"]): self.message(r, channel, guild) for r in rows if r.get("type", 0) in SPOKEN},
                max((int(r["id"]) for r in rows), default=0) if len(rows) >= 100 else 1 << 64)

    def owner(self, thread: str) -> str:
        """Whose thread this is, "" when there is none. A thread has the id of its message."""
        try:
            return str(self.call("GET", f"/channels/{thread}").get("owner_id") or "")
        except Exception as exc:
            if getattr(exc, "code", 0) != NO_CHANNEL:
                raise
            return ""

    def claim(self, channel: str, ident: str, name: str) -> None:
        """Discord opens one thread for a message, whoever asks first. A Trouble with the code TAKEN: somebody was faster."""
        self.room(channel)
        self.call("POST", f"/channels/{channel}/messages/{ident}/threads", {"name": name, "auto_archive_duration": 1440})

    def may_close(self, channel, thread):
        home, room = self.room(channel), self.room(thread)
        guild = str(home["guild_id"])
        if (room.get("type") not in (10, 11) or str(room.get("parent_id")) != channel or str(room.get("id")) != thread
                or str(room["guild_id"]) != guild or str(room.get("owner_id")) != self.bot["id"]):
            raise self.call.Trouble("refused", "This bot did not open that thread here")
        # Discord lets the creator archive an unlocked thread. Its PATCH response decides, even without Manage Threads.
        return room["thread_metadata"]["archived"] is True

    def close(self, thread):
        room = self.call("PATCH", f"/channels/{thread}", {"archived": True})
        if str(room["id"]) != thread or room["thread_metadata"]["archived"] is not True:
            raise LookupError("the thread was not archived")

    def own(self, channel: str, thread: str, after: str, bot: str) -> tuple[list[dict], str]:
        """What this bot wrote there since then, oldest first, and from where to go on: "" when all was read."""
        self.room(channel)
        rows, last = [], int(after)
        for _ in range(5):
            page = self.call("GET", f"/channels/{thread or channel}/messages?limit=100&after={last}")
            rows += [{"id": str(r["id"]), "attachments": attachments(r), "text": str(r.get("content") or ""), "reply_to": str((r.get("message_reference") or {}).get("message_id") or "")}
                     for r in sorted(page, key=lambda r: int(r["id"])) if str(r["author"]["id"]) == bot and r.get("type", 0) in SPOKEN]
            if len(page) < 100:
                return rows, ""
            last = max(int(r["id"]) for r in page)
        return rows, str(last)

    @staticmethod
    def conversation(item: dict, home: dict) -> list[dict]:
        """Replies to the request in its channel, and messages in its threads, including the first after a handoff."""
        channel = item["channel"]
        scopes = [{"key": channel, "channel": channel, "shared": bool(item["thread"])}]
        for thread in dict.fromkeys((item["thread"], item.get("request"))):
            if thread:
                scopes.append({"key": f"{channel}:{thread}", "channel": channel, "thread": thread,
                               "after": home.get("since") or thread, "guild": home.get("guild", "")})
        return scopes

    def user(self, ident: str) -> dict:
        return person(self.call("GET", f"/users/{ident}"))

    def pinned_at(self, channel: str) -> str:
        """When a message was last pinned. An edit or an unpin does not move it."""
        if channel in self.unreadable:
            raise self.call.Trouble("refused", "The bot cannot read message history")
        return str(self.room(channel).get("last_pin_timestamp") or "")

    def pins(self, channel: str) -> list[dict]:
        """The pinned messages, the last pinned first."""
        guild = str(self.room(channel)["guild_id"])
        rows = self.call("GET", f"/channels/{channel}/messages/pins?limit=50")["items"]
        return [self.message(r["message"], channel, guild) for r in sorted(rows, key=lambda r: str(r["pinned_at"]), reverse=True)]

    @staticmethod
    def quiet(text: str) -> str:
        return text  # allowed_mentions does it

    # -------- check, and what to pick from

    def problems(self, _alone: bool) -> list[tuple[str, str]]:
        about = self.call("GET", "/applications/@me")
        self.app = str(about["id"])
        self.public = about.get("bot_public") is True
        return [] if (about.get("flags") or 0) & CONTENT else [("intent_off", "Message Content Intent is off, so a message that does not mention the bot has no text. "
                                                                "Turn it on in the Discord developer portal, under Bot.")]

    def places(self) -> int:
        """The servers it is in."""
        return len(self.call("GET", "/users/@me/guilds"))

    def mine(self, guild: str) -> set[str]:
        """The roles of the bot there. @everyone has the id of the server."""
        return {guild, *map(str, self.call("GET", f"/guilds/{guild}/members/{self.bot['id']}").get("roles") or [])}

    def may(self, server: dict, mine: set[str], room: dict) -> int:
        """Its permissions in a channel, in the order that Discord applies them. -1 for an administrator: all of them."""
        can, guild = 0, str(server["id"])
        for role in server.get("roles") or []:
            can |= int(role["permissions"]) if str(role["id"]) in mine else 0
        if can & ADMIN:
            return -1
        rules = {str(r["id"]): (int(r["deny"]), int(r["allow"])) for r in room.get("permission_overwrites") or []}
        roles = [rules[i] for i in mine - {guild} if i in rules]
        for deny, allow in (rules.get(guild, (0, 0)), (either(r[0] for r in roles), either(r[1] for r in roles)), rules.get(self.bot["id"], (0, 0))):
            can = can & ~deny | allow
        return can

    def probe(self, channel: str, shared: bool = False, *, rights: dict) -> dict:
        room = self.room(channel)
        guild = str(room.get("guild_id") or "")
        server = self.call("GET", f"/guilds/{guild}")
        parent = self.call("GET", f"/channels/{room['parent_id']}") if room.get("type") in THREADS and room.get("parent_id") else room
        can = self.may(server, self.mine(guild), parent)
        write = IN_THREADS if room.get("type") in THREADS else SEND
        needed = [(VIEW, "View Channels"), (HISTORY, "Read Message History")]
        writing = rights["reply"] != "off"
        if writing:
            needed.append((write, RIGHTS[3 if write == IN_THREADS else 2][0]))
            if rights["react"]:
                needed.append((REACT, "Add Reactions"))
            if rights.get("files", "check") != "off":
                needed.append((ATTACH, "Attach Files"))
        lacks = [name for bit, name in needed if not can & bit]
        if not can & VIEW or not can & HISTORY:
            self.unreadable.add(channel)
        name, more = str(room.get("name") or ""), {}
        if shared and room.get("type") not in (0, 5):
            return {"name": name, "read": True, "write": True, "problem": "only a text channel can be shared: choose Your team replies"}
        if shared and writing and (threads := [name_ for bit, name_ in ((OPEN, "Create Public Threads"), (IN_THREADS, "Send Messages in Threads")) if not can & bit]):
            more = {"lacks": "threads_off", "say": f"The bot lacks {' and '.join(threads)} in #{name}, so it takes no request there. "
                                                   "Give this to its role in the settings of the server, or of the channel."}
            lacks += threads
        advice = ". Give Attach Files to its role in the server or channel settings" if "Attach Files" in lacks else ""
        return {"name": str(room.get("name") or ""), "place": str(server.get("name") or ""), "read": bool(can & VIEW and can & HISTORY),
                "write": bool(can & VIEW and can & write), "problem": f"the bot lacks {', '.join(lacks)}{advice}" if lacks else None, **more}

    def channels(self) -> tuple[list[dict], int]:
        """What it can read, and how many it cannot: Discord also names those."""
        found, hidden = [], 0
        for row in self.call("GET", "/users/@me/guilds")[:20]:
            guild = str(row["id"])
            server, mine, every = self.call("GET", f"/guilds/{guild}"), self.mine(guild), self.call("GET", f"/guilds/{guild}/channels")
            active, by_id = self.call("GET", f"/guilds/{guild}/threads/active"), {str(r["id"]): r for r in every}
            joined = {str(m.get("id")) for m in active.get("members") or []}
            for room in [*sorted((r for r in every if r.get("type") in (0, 5)), key=lambda r: r.get("position") or 0), *(active.get("threads") or [])]:
                # A thread has the permissions of its channel, and a private one is only for those who are in it.
                home = by_id.get(str(room.get("parent_id"))) if room.get("type") in THREADS else room
                can = self.may(server, mine, home) if home else 0
                if can & VIEW and can & HISTORY and (room.get("type") != PRIVATE or str(room["id"]) in joined or can & MANAGE_THREADS):
                    found.append({"id": str(room["id"]), "name": str(room["name"]), "place": str(row["name"]), "home": str(room["parent_id"]) if room.get("type") in THREADS else ""})
                else:
                    hidden += 1
        return found, hidden

    def people(self, conn: dict, query: str) -> list[dict]:
        found = {}
        for channel in conn["channels"][:10]:
            guild = self.room(channel["id"])["guild_id"]
            if query:
                rows = [m["user"] for m in self.call("GET", f"/guilds/{guild}/members/search?limit=50&query={self.call.quote(query)}")] if guild else []
            else:
                rows = [m["author"] for m in self.call("GET", f"/channels/{channel['id']}/messages?limit=100") if not m.get("webhook_id")]
            found.update({str(u["id"]): person(u) for u in rows})
        return list(found.values())


def attachments(row):
    return [(f.get("filename"), f.get("size")) for f in row.get("attachments") or []]


def either(bits) -> int:
    out = 0
    for b in bits:
        out |= b
    return out


def first_id(date: str | None) -> int:
    """The first id that Discord can give at this date of an answer: ids hold their time."""
    return max(0, int(parsedate_to_datetime(date).timestamp() * 1000) - 1420070400000) << 22 if date else 0


def threaded(row: dict) -> bool:
    return bool(row.get("thread") or (row.get("flags") or 0) & HAS_THREAD)


def forwarded(row: dict) -> dict | None:
    """The copy of a message that somebody forwards, {} when Discord gives none, None for any other message."""
    if (row.get("message_reference") or {}).get("type") != 1:
        return None
    return next((s["message"] for s in row.get("message_snapshots") or [] if s.get("message")), {})


def attached(row: dict) -> list[dict]:
    """Its files. The address expires and is never kept."""
    return [{"id": str(f.get("id") or ""), "name": str(f.get("filename")), "type": str(f.get("content_type") or ""), "size": f.get("size"),
             "width": f.get("width"), "height": f.get("height"), "url": f.get("url")} for f in row.get("attachments") or []]


def in_a_row(author: dict, runs: int, last: str) -> tuple[int, str]:
    """Count one more message. A person starts again from 0, and several messages of one bot are one reply."""
    return (0, "") if not author["bot"] else (runs, last) if author["id"] == last else (runs + 1, author["id"])
