"""Discord pinned rules. The message on the service and the text the user approved are separate."""
from __future__ import annotations

import difflib
import hashlib

EVERY, FULL = 60, 600  # edits do not move last_pin_timestamp


def channels(conn):
    return [c["id"] for c in conn["channels"]] if conn["provider"] == "discord" else []


def allowed(conn, author):
    return conn["people"] == "anyone" or any(p["id"] == author for p in conn["allowed"])


def mark(text):
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def accepted(conn, channel):
    held = conn.get("accepted", {}).get(channel)
    return held if held and channel in channels(conn) and allowed(conn, held["by"]) else None


def state(conn, channel):
    now, held = conn.get("pins", {}).get(channel), accepted(conn, channel)
    if not now:
        return "gone" if held else "none"
    if now.get("state"):
        return now["state"]
    if not allowed(conn, now["by"]):
        return "other"
    if not held:
        return "refused" if conn.get("refused", {}).get(channel) == now["mark"] else "new"
    return "accepted" if now["text"] == held["text"] else "changed"


def rows(conn, private):
    out = []
    for room in conn["channels"] if conn["provider"] == "discord" else []:
        channel = room["id"]
        status = state(conn, channel)
        row = {"state": status}
        out.append(row)
        if private:
            now, held = conn.get("pins", {}).get(channel, {}), accepted(conn, channel) or {}
            old, new = held.get("text", ""), now.get("text", "") if status != "other" else ""
            diff = difflib.ndiff(old.split("\n"), new.split("\n")) if status == "changed" else []
            row.update(channel=channel, name=room["name"] or channel, text=new, accepted=old, accepted_at=held.get("accepted_at"),
                       changes=[[line[0], line[2:]] for line in diff if line[0] in " -+"],
                       author=now.get("author"), url=now.get("url"), mark=now.get("mark") if new else None)
    return out


def waiting(conn):
    return sum(state(conn, c) in ("new", "changed") for c in channels(conn)) if conn["enabled"] else 0


def look(asked, conn, look, now):
    plan, found = {}, {}
    for channel in channels(conn):
        was = look.get("pins", {}).get(channel, {"at": None, "next": 0, "full": 0})
        if now < was["next"] <= now + EVERY:
            plan[channel] = was
            continue
        try:
            at, full = asked.pinned_at(channel), was["full"]
            if at != was["at"] or not now < full <= now + FULL:
                messages = asked.pins(channel)
                found[channel] = next((m for m in messages if not m["author"]["bot"] and allowed(conn, m["author"]["id"]) and m["text"].strip()),
                                      {"other": messages[0]["author"]["name"] or messages[0]["author"]["id"]} if messages else None)
                full = now + FULL
            plan[channel] = {"at": at, "next": now + EVERY, "full": full}
        except asked.call.Trouble as exc:
            if exc.kind != "refused":
                raise
            found[channel] = {"unreadable": True}
            plan[channel] = {"at": None, "next": now + EVERY, "full": 0}
    return plan, found


def keep(conn, found, tidy, url):
    for channel, message in found.items():
        if channel not in channels(conn):
            continue
        pins = conn.setdefault("pins", {})
        pins.pop(channel, None)
        if not message:
            continue
        if "unreadable" in message:
            pins[channel] = {"state": "unreadable"}
        elif "other" in message:
            pins[channel] = {"state": "other", "author": tidy(message["other"], 60)}
        elif not message["author"]["bot"] and allowed(conn, message["author"]["id"]):
            text = tidy(message["text"], 4000)
            if text:
                pins[channel] = {"id": message["id"], "by": message["author"]["id"], "author": tidy(message["author"]["name"], 60), "text": text,
                                 "url": message["url"] if url.fullmatch(message["url"]) else "", "mark": mark(text)}
