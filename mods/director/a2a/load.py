"""How long the lead has been working and how many conversations still need a read."""
import json
import os
import stat
import time


def level(facts: dict) -> str:
    since, waiting = facts["since"], facts["waiting"]
    if facts["state"] == "idle" or (since < 60 and not waiting):
        return "free"
    return "very_busy" if since > 900 or waiting >= 3 else "busy"


def turn(snapshot: dict, now: int) -> dict:
    """The last full scan can be a minute old when nothing changes."""
    state, started, at = snapshot.get("state"), snapshot.get("started"), snapshot.get("at")
    if (state not in ("idle", "working", "stopped") or type(at) is not int or not 0 <= now - at <= 75
            or (state == "working" and (type(started) is not int or not 0 < started <= at))):
        return {"state": "unknown", "since": 0}
    return {"state": state, "since": now - started if state == "working" else 0}


def snapshot(data, name: str) -> dict:
    """A small regular file in the private A2A folder. Never wait for a lock or follow a link."""
    try:
        folder = os.open(data / "a2a", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fd = os.open(f"{name}.load.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        finally:
            os.close(folder)
        with os.fdopen(fd, "rb") as file:
            info = os.fstat(fd)
            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 1024:
                saved = json.loads(file.read(1025))
                if isinstance(saved, dict):
                    return saved
    except (OSError, ValueError, RecursionError):
        pass
    return {}


def facts(a2a, store, saved: dict) -> dict:
    """Use the scan and the caller's own snapshot, even during the quiet time before a wake."""
    result = {"state": "unknown", "since": 0, "waiting": 0}
    try:
        active = {c["id"] for c in saved["connections"] if a2a.following(c)}
        result["waiting"] = sum(i["state"] == "new" and not i.get("giving") and i["connection"] in active and i["read"] < a2a.count(i)
                                for i in saved["items"].values())
    except (LookupError, TypeError, AttributeError, ValueError):
        pass
    try:
        result.update(turn(snapshot(store.data, store.name), int(time.time())))
    except (AttributeError, TypeError):
        pass
    return result
