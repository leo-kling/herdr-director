"""Slack for director-a2a, over its Web API (see CONTRACT.md, "A2A"). What people wrote is data: this file only gives it one form."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from urllib.parse import quote

URL = "https://slack.com/api"
LABEL, ENV, LIMIT, LOOKS = "Slack", "SLACK_BOT_TOKEN", 4000, 8  # LOOKS: 50 calls a minute are allowed
THREADED = True  # a thread is a list of messages of its own
TOKEN = SHAPE = r"xoxb-[\w-]{4,250}"
MANAGE, PAGE = "https://api.slack.com/apps", "Open your apps"
CHANNEL, PERSON, MESSAGE = r"[CGD][A-Z0-9]{2,20}", r"[UWB][A-Z0-9]{2,20}", r"\d+\.\d+"
HERE = "channel"  # what a bot is added to
HINT = "People and agents ping your app in a channel."
RIGHTS = [("channels:read", "List public channels."), ("channels:history", "Read public channels the bot is in."), ("groups:read", "List private channels."),
          ("groups:history", "Read private channels the bot is in."), ("users:read", "Show names."), ("chat:write", "Answer."),
          ("reactions:write", "Mark a message it took.")]
# Slack makes the app from this: its name, its bot and the scopes above.
MANIFEST = {"display_information": {"name": "Director"}, "features": {"bot_user": {"display_name": "Director", "always_online": False}},
            "oauth_config": {"scopes": {"bot": [name for name, _ in RIGHTS]}}}
CREATE = f"{MANAGE}?new_app=1&manifest_json={quote(json.dumps(MANIFEST, separators=(',', ':')), safe='')}"
MARKS = {"seen": "eyes", "done": "white_check_mark"}
DOWN = {"fatal_error", "internal_error", "service_unavailable", "request_timeout"}  # Slack says that a part of the work can be done all the same
AUTH = {"invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "org_login_required", "user_removed_from_team"}
WORDS = {"not_in_channel": "the bot is not in this channel, so invite it there", "channel_not_found": "the bot cannot see this channel, so invite it there",
         "is_archived": "this channel is archived", "message_not_found": "this message was deleted", "thread_not_found": "this thread was deleted"}


def prepare(token: str, path: str) -> tuple[str, dict]:
    return path, {"Authorization": f"Bearer {token}"}


def judge(status: int, answer: object, headers) -> tuple | None:
    said = answer if isinstance(answer, dict) else {}
    error = said.get("error")
    if status == 429 or error in ("ratelimited", "rate_limited"):
        return "rate", "Slack asks to wait", headers.get("Retry-After") or 30
    if status == 401 or error in AUTH:
        return "auth", "Slack refused the token", 0
    if error in DOWN or status < 400 and not error and said.get("ok") is not True:
        return "down", "Slack had a problem", 0
    if status >= 400 or said.get("ok") is not True:
        if error == "missing_scope":
            return "refused", f"the app lacks the scope {said.get('needed')}", 0
        return "refused", WORDS.get(error) or error or f"HTTP {status}", 0
    return None


def pause(_headers) -> object:
    return 0


def invite(_bot: dict, _app: str) -> str:
    return ""  # somebody writes /invite in the channel


def moment(ts: str) -> str:
    return datetime.fromtimestamp(float(ts), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def order(ts: str) -> tuple:
    head, _, tail = str(ts).partition(".")
    return int(head), int(tail or 0)


class Service:
    def __init__(self, call, bot: dict | None = None):
        self.call, self.bot, self.names, self.app = call, bot or {}, {}, ""

    def ask(self, method: str, **query) -> dict:
        return self.call("GET", f"/{method}?" + "&".join(f"{k}={self.call.quote(str(v))}" for k, v in query.items()))

    def me(self) -> dict:
        found = self.ask("auth.test")
        app, url = str(found.get("bot_id") or ""), str(found.get("url") or "")
        return {"id": str(found["user_id"]), "name": str(found["user"]), "app": app if re.fullmatch(PERSON, app) else "", "url": url if re.fullmatch(r"https://[\w.-]+/?", url) else ""}

    # -------- a look

    def scopes(self, conn: dict, follow: list, _cursors: dict) -> list[dict]:
        """The channels, and the threads still followed: their messages are not in the history of the channel."""
        return [{"key": c["id"], "channel": c["id"]} for c in conn["channels"]] + follow

    def look(self, scope: dict, cursor: dict | None) -> dict:
        thread = scope.get("thread")
        after, start = cursor["after"] if cursor else scope.get("after"), bool(cursor and cursor.get("start"))
        method, asked = ("conversations.replies", {"ts": thread}) if thread else ("conversations.history", {})
        asked = {**asked, "channel": scope["channel"], "limit": 100}
        if not after:
            rows = self.ask(method, **{**asked, "limit": 1})["messages"]
            return {"messages": [], "cursor": {"after": rows[0]["ts"] if rows else "0"}, "skipped": 0}
        rows, more = [], ""
        for _ in range(1 if scope.get("closed") else 9):  # a closed thread gets one page per turn
            page = self.ask(method, **asked, oldest=after, **({"cursor": more} if more else {}))
            rows += page["messages"]
            more = (page.get("response_metadata") or {}).get("next_cursor") if page.get("has_more") else ""
            if not more:
                break
        rows = sorted({r["ts"]: r for r in rows if order(r["ts"]) > order(after)}.values(), key=lambda r: order(r["ts"]))
        kept = rows if scope.get("checking") else rows[-100:]
        cursor = {"after": kept[-1]["ts"] if kept else after, **({"start": True} if more and start else {})}
        if start:  # the first look at a thread that was there before: only its end is noted
            return {"messages": [], "skipped": 0, "cursor": cursor}
        return {"messages": [self.message(r, scope["channel"]) for r in kept if self.spoken(r)], "skipped": len(rows) - len(kept), "cursor": cursor, "more": bool(more)}

    @staticmethod
    def spoken(row: dict) -> bool:
        """Not "Ada joined the channel"."""
        return row.get("subtype") in (None, "bot_message", "file_share", "thread_broadcast", "me_message")

    def message(self, row: dict, channel: str) -> dict:
        who, app = str(row.get("user") or ""), str(row.get("bot_id") or "")
        text, thread = str(row.get("text") or ""), str(row.get("thread_ts") or row["ts"])
        base = self.bot.get("url", "").rstrip("/")
        url = f"{base}/archives/{channel}/p{row['ts'].replace('.', '')}" + (f"?thread_ts={thread}&cid={channel}" if thread != row["ts"] else "")
        ids = {who, app} - {""}
        return {"id": row["ts"], "author": {"id": who or app, "ids": sorted(ids), "name": str(row.get("username") or ""), "bot": bool(app or not who),
                                             **({"is_bot": None} if app and who else {})},  # an app writes as itself or as a person: is_bot() tells them apart
                "text": self.plain(text), "at": moment(row["ts"]), "url": url if base else "",
                "files": [str(f.get("name")) for f in row.get("files") or []], "thread": thread, "reply_to": "",
                "ping": f"<@{self.bot['id']}>" in text or f"<@{self.bot['id']}|" in text or channel.startswith("D"),
                "mine": bool(ids & {self.bot["id"], self.bot.get("app")}), "quote": None}

    def plain(self, text: str) -> str:
        text = re.sub(r"<@(\w+)(?:\|([^<>]*))?>", lambda m: "@" + (self.bot["name"] if m[1] == self.bot["id"] else m[2] or m[1]), text)
        text = re.sub(r"<([#!])([^<>|]*)(?:\|([^<>]*))?>", lambda m: ("#" if m[1] == "#" else "@") + (m[3] or m[2]).lstrip("@"), text)
        text = re.sub(r"<([^<>|]+)\|([^<>]*)>", r"\2 (\1)", text)
        text = re.sub(r"<((?:https?|mailto)[^<>|]*)>", r"\1", text)
        return text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")

    def name_of(self, who: str) -> str:
        """History has ids only."""
        if who not in self.names:
            bot = who.startswith("B")
            found = self.ask("bots.info", bot=who)["bot"] if bot else self.ask("users.info", user=who)["user"]
            self.names[who] = found.get("name") if bot else self.shown(found)
        return str(self.names[who] or "")

    def is_bot(self, who: str) -> bool:
        return self.ask("users.info", user=who)["user"].get("is_bot") is True

    @staticmethod
    def shown(user: dict) -> str:
        profile = user.get("profile") or {}
        return str(profile.get("display_name") or user.get("real_name") or user.get("name") or "")

    # -------- what goes out

    def send(self, channel: str, thread: str, _reply_to: str, text: str, _nonce: str, _ask: str = "") -> str:
        body = {"channel": channel, "text": self.quiet(text), "unfurl_links": False, "unfurl_media": False, "link_names": False}
        if thread:
            body["thread_ts"] = thread
        row = self.call("POST", "/chat.postMessage", body)
        if row.get("channel", channel) != channel:
            raise LookupError("the receipt of another channel")
        return str(row["ts"])

    def own(self, channel: str, thread: str, after: str, bot: str) -> tuple[list[dict], str] | None:
        """What this bot wrote in this thread since then, oldest first, and from where to go on: "" when all was read. A row can name the bot by its app only,
        so None for another bot than the one of this token."""
        if self.bot.get("id") != bot:
            return None
        rows, ours = [], {bot, self.bot.get("app")} - {"", None}
        for _ in range(5):
            page = self.ask("conversations.replies", channel=channel, ts=thread, limit=200, oldest=after)
            new = sorted((r for r in page["messages"] if order(r["ts"]) > order(after)), key=lambda r: order(r["ts"]))
            rows += [{"id": r["ts"], "text": self.plain(str(r.get("text") or "")), "reply_to": None} for r in new if ours & {r.get("user"), r.get("bot_id")}]
            if not page.get("has_more"):
                return rows, ""
            after = new[-1]["ts"] if new else after
        return rows, after

    @staticmethod
    def quiet(text: str) -> str:
        """Escaped, so that no text becomes a mention or a hidden link."""
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    def mark(self, channel: str, message: str, mark: str) -> None:
        self.call("POST", "/reactions.add", {"channel": channel, "timestamp": message, "name": MARKS[mark]}, fine=("already_reacted",))

    # -------- check, and what to pick from

    def problems(self, _alone: bool) -> list[tuple[str, str]]:
        self.ask("auth.test")
        granted = self.call.headers.get("X-OAuth-Scopes")
        absent = [name for name, _ in RIGHTS if name not in re.split(r"[\s,]+", granted)] if granted is not None else []
        return [("scopes_missing", f"The app lacks {', '.join(absent)}. Add {'it' if len(absent) == 1 else 'them'} under OAuth & Permissions, then install the app again.")] if absent else []

    def places(self) -> int:
        """The channels it is in."""
        return sum(r.get("is_member") is True for r in self.rooms())

    def probe(self, channel: str, _shared: bool = False) -> dict:
        room = self.ask("conversations.info", channel=channel)["channel"]
        inside = room.get("is_member") is True or room.get("is_im") is True
        closed = room.get("is_archived") is True
        return {"name": str(room.get("name") or ""), "place": "", "read": inside, "write": inside and not closed,
                "problem": WORDS["not_in_channel"] if not inside else WORDS["is_archived"] if closed else None}

    def pages(self, method: str, key: str, **query) -> list[dict]:
        rows, more = [], ""
        for _ in range(5):
            page = self.ask(method, limit=200, **query, **({"cursor": more} if more else {}))
            rows += page[key]
            more = (page.get("response_metadata") or {}).get("next_cursor")
            if not more:
                break
        return rows

    def rooms(self) -> list[dict]:
        return self.pages("conversations.list", "channels", types="public_channel,private_channel", exclude_archived="true")

    def channels(self) -> tuple[list[dict], int]:
        rows = self.rooms()
        rows.sort(key=lambda r: (r.get("is_member") is not True, r.get("name") or ""))  # those it is in come first
        return [{"id": r["id"], "name": str(r.get("name") or ""), "place": "" if r.get("is_member") else "the bot is not in it"} for r in rows], 0

    def people(self, _conn: dict, query: str) -> list[dict]:
        rows = [u for u in self.pages("users.list", "members") if not u.get("deleted") and u["id"] != "USLACKBOT"]
        found = [{"id": u["id"], "name": self.shown(u), "bot": u.get("is_bot") is True} for u in rows
                 if query.casefold() in f"{self.shown(u)} {u.get('real_name') or ''} {u.get('name') or ''}".casefold()]
        return sorted(found, key=lambda p: p["name"].casefold())[:200]
