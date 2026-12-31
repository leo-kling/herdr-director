"""Files that come with outside messages: what they are, how one is fetched, and the private folder that keeps it (see CONTRACT.md, "A2A").

The service, the name and the bytes are all data: nothing here trusts what a file says of itself."""
from __future__ import annotations

import errno
import os
import re
import urllib.error
import urllib.request
from contextlib import suppress
from urllib.parse import quote, unquote, urlsplit

LINK = re.compile(r"https://(?:cdn\.discordapp\.com|media\.discordapp\.net)(/(?:ephemeral-)?attachments/\d{1,20}/\d{1,20}/([^/?#\\]{1,400})(?:\?[^#\\]{0,1000})?)", re.ASCII)
PICTURE, WORDS, ROOM = 10 * 1024 * 1024, 200 * 1024, 50 * 1024 * 1024  # bytes of a picture, of a text, and of all those kept for a project
SIDE, PIXELS, MOVING = 8000, 40_000_000, 200_000_000  # pixels of a side, of a picture, and of all the images of an animation together
HOUR, SECONDS = 30, 60  # downloads of a connection in an hour, seconds for one
MOST = 10  # files of one message
TYPES = {"png": "image/png", "jpg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}
TEXTS = ("txt", "md", "log", "json", "csv")
HIDDEN = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\U000e0000-\U000e0fff]")  # controls, and signs that hide text or turn it around
NAME = re.compile(r"(A-[1-9][0-9]*)-[1-9][0-9]*\.[1-9][0-9]*\.[a-z]{2,4}")  # what Director calls one. No other name in the folder is touched
LEFT = re.compile(rf"\.{NAME.pattern}\.[0-9a-f]{{12}}\.tmp")  # what a killed command leaves


# ---------------------------------------------------------------- what a message says of its files


def entries(given: object, clean) -> list[dict]:
    """What is kept of the files of a message. Some services, and a state of before, give names only."""
    out = []
    for f in given[:MOST] if isinstance(given, list) else []:
        f = f if isinstance(f, dict) else {"name": f}
        kind, ident = str(f.get("type") or "").partition(";")[0].strip().lower(), str(f.get("id") or "")
        out.append({"name": clean(f.get("name") or "file", 100), "type": kind if re.fullmatch(r"[a-z0-9.+-]{1,60}/[a-z0-9.+-]{1,60}", kind) else "",
                    **{k: f[k] if type(f.get(k)) is int and 0 < f[k] < 1 << 40 else 0 for k in ("size", "width", "height")},
                    **({"id": ident} if re.fullmatch(r"[0-9]{1,20}", ident) else {})})
    return out


def numbered(number: int, *groups) -> list[list[dict]]:
    """The same groups with the ref of each file, "2.1": message 2, file 1. The author's own come first, then the forwarded ones, then those of the quote."""
    out, at = [], 0
    for group in groups:
        rows = []
        for f in group:
            at += 1
            rows.append({"ref": f"{number}.{at}", **{k: f[k] for k in ("name", "type", "size", "width", "height")}})
        out.append(rows)
    return out


def ending(name: str) -> str:
    return name.rpartition(".")[2].lower() if "." in name else ""


def told(f: dict, plain, ident: str = "") -> str:
    """One file in a line, never its bytes. ident: the conversation to ask it from. The name comes from outside, so only plain letters of it are shown."""
    end, ref = ending(f["name"]), f" {f['ref']}" if ident else ""
    picture = f["type"] in TYPES.values() or not f["type"] and end in (*TYPES, "jpeg")
    size = "" if not f["size"] else f"{max(1, round(f['size'] / 1024))} KB" if f["size"] < 1024 * 1024 else f"{f['size'] / 1024 / 1024:.1f} MB"
    known = picture or end in TEXTS or not f["type"] and not end
    if f["size"] > (PICTURE if picture else WORDS) and known or max(f["width"], f["height"]) > SIDE or f["width"] * f["height"] > PIXELS:
        more = "too large for Director to open"
    else:
        more = f"to {'look at' if picture else 'read'} it: director-a2a file {ident}{ref}" if known else "Director does not open this kind"
    return " · ".join(filter(None, ("picture" + ref if picture else "file" + ref, "" if picture and f["type"] else plain(f["name"], "no name", 60),
                                    f"{f['width']}x{f['height']}" if f["width"] and f["height"] else "", size, more if ident or not more.startswith("to ") else "")))


# ---------------------------------------------------------------- one file, from the service


class Stay(urllib.request.HTTPRedirectHandler):
    """No other address than the one that was checked."""

    def redirect_request(self, *_args, **_more):
        return None


def address(url: object, stand_in: str = "") -> str:
    """Where to ask: an attachment on one of the two servers of Discord, and nothing else. stand_in: the service of a test on this machine."""
    try:
        found = LINK.fullmatch(quote(url, safe="!#$%&'()*+,/:;=?@[]\\^`{|}~\"<>"))  # a name can have letters of any language
    except (TypeError, ValueError):
        found = None
    if not found or re.search(r"[/\\\x00-\x1f]|^\.{1,2}$", unquote(found[2])):
        raise ValueError("has an address that is not one of Discord's files")
    if not stand_in:
        return found[0]
    base = urlsplit(stand_in)
    return f"{base.scheme}://{base.netloc}/cdn{found[1]}"


def fetch(url: object, name: str, connect, stand_in: str = "") -> tuple[bytes, str, dict]:
    """(bytes, ending, {"type", "size", "width", "height"}). A ValueError says why it is refused, as the end of a sentence. No token goes with this request."""
    where = address(url, stand_in)

    def work():
        opener = urllib.request.build_opener(Stay(), connect.load("../net.py").HTTPS(), *([urllib.request.ProxyHandler({})] if stand_in else []))
        try:
            answer = opener.open(urllib.request.Request(where, headers={"User-Agent": "Director"}), timeout=SECONDS)
        except urllib.error.HTTPError as refused:
            answer = refused
        with answer:
            if answer.status != 200:
                if answer.status == 429 or answer.status >= 500:
                    raise ConnectionError(f"HTTP {answer.status}")
                raise ValueError("moved to another address, which Director does not follow" if 300 <= answer.status < 400 else f"cannot be downloaded any more (HTTP {answer.status})")
            head = answer.read(32)
            picture, length = kind(head), answer.headers.get("Content-Length") or ""
            if not picture and ending(name) not in TEXTS:
                raise ValueError("is not a PNG, JPEG, GIF or WebP picture, and not a text file (txt, md, log, json, csv)")
            most = PICTURE if picture else WORDS
            raw = b"" if length.isdigit() and int(length) > most else head + answer.read(most + 1 - len(head))
            if not raw and head or len(raw) > most:
                raise ValueError(f"is larger than {'10 MB' if picture else '200 KB, the most for a text'}")
            if length.isdigit() and int(length) != len(raw):
                raise ConnectionError("the file was cut short")
            return raw, picture
    raw, picture = connect.within(SECONDS + 1, work)
    return (raw, picture, about(raw, picture)) if picture else (words(raw), ending(name), {"type": "text/plain", "size": len(raw), "width": 0, "height": 0})


def words(raw: bytes) -> bytes:
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValueError("is not a text in UTF-8") from None
    if HIDDEN.search(text):
        raise ValueError("holds hidden or control characters, so it is not a plain text")
    return raw


# ---------------------------------------------------------------- pictures: the first bytes, and the size


def kind(head: bytes) -> str:
    """png, jpg, gif, webp, or "" for anything else."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    return "webp" if head[:4] == b"RIFF" and head[8:12] == b"WEBP" else ""


def about(raw: bytes, picture: str) -> dict:
    """Its type and size, or a ValueError when opening it could fill the memory."""
    width, height, frames = measure(raw, picture)
    if max(width, height) > SIDE or width * height > PIXELS:
        raise ValueError(f"is too large to open: {width}x{height} pixels")
    if width * height * frames > MOVING:
        raise ValueError(f"is an animation too large to open: {frames} images of {width}x{height} pixels")
    return {"type": TYPES[picture], "size": len(raw), "width": width, "height": height}


def measure(raw: bytes, picture: str) -> tuple[int, int, int]:
    """(width, height, images), the largest of what the header and each image of it say. Nothing is decompressed."""
    try:
        sizes, frames = {"png": png, "jpg": jpg, "gif": gif, "webp": webp}[picture](raw)
        width, height = max(w for w, _ in sizes), max(h for _, h in sizes)
        if min(min(size) for size in sizes) < 1:
            raise ValueError
        return width, height, max(1, frames)
    except (IndexError, ValueError):
        raise ValueError("is damaged: its size cannot be read") from None


def big(raw: bytes, at: int, size: int) -> int:
    return int.from_bytes(whole(raw, at, size), "big")


def little(raw: bytes, at: int, size: int) -> int:
    return int.from_bytes(whole(raw, at, size), "little")


def whole(raw: bytes, at: int, size: int) -> bytes:
    if at + size > len(raw):
        raise IndexError
    return raw[at:at + size]


def png(raw: bytes) -> tuple[list, int]:
    if raw[12:16] != b"IHDR":
        raise ValueError
    at, frames = 8, 0
    while at + 8 <= len(raw):
        frames += raw[at + 4:at + 8] == b"fcTL"  # an image of an animation. It is never larger than the header says
        at += 12 + big(raw, at, 4)
    return [(big(raw, 16, 4), big(raw, 20, 4))], frames


def jpg(raw: bytes) -> tuple[list, int]:
    at = 2
    while raw[at] == 0xFF:
        while raw[at] == 0xFF:
            at += 1
        mark, at = raw[at], at + 1
        if mark == 0x01 or 0xD0 <= mark <= 0xD8:
            continue  # a mark without a length
        if 0xC0 <= mark <= 0xCF and mark not in (0xC4, 0xC8, 0xCC):
            return [(big(raw, at + 5, 2), big(raw, at + 3, 2))], 1
        if mark in (0xD9, 0xDA):
            break  # the image starts, and nothing said its size
        at += max(2, big(raw, at, 2))
    raise ValueError


def gif(raw: bytes) -> tuple[list, int]:
    def table(flags: int) -> int:
        return 3 << (flags & 7) + 1 if flags & 0x80 else 0

    sizes, frames, at = [(little(raw, 6, 2), little(raw, 8, 2))], 0, 13 + table(raw[10])
    while at < len(raw) and raw[at] != 0x3B:
        if raw[at] == 0x2C:
            left, top, width, height = (little(raw, at + n, 2) for n in (1, 3, 5, 7))
            sizes.append((left + width, top + height))
            frames, at = frames + 1, at + 11 + table(raw[at + 9])
        elif raw[at] == 0x21:
            at += 2
        else:
            raise ValueError
        while raw[at]:
            at += 1 + raw[at]
        at += 1
    return sizes, frames


def webp(raw: bytes) -> tuple[list, int]:
    sizes, frames, at = [], 0, 12
    while at + 8 <= len(raw):
        name, size, body = raw[at:at + 4], little(raw, at + 4, 4), at + 8
        if name == b"VP8X":
            sizes.append((1 + little(raw, body + 4, 3), 1 + little(raw, body + 7, 3)))
        elif name == b"VP8 ":
            sizes.append((little(raw, body + 6, 2) & 0x3FFF, little(raw, body + 8, 2) & 0x3FFF))
        elif name == b"VP8L":
            bits = little(raw, body + 1, 4)
            sizes.append((1 + (bits & 0x3FFF), 1 + (bits >> 14 & 0x3FFF)))
        elif name == b"ANMF":
            frames += 1
            sizes.append((2 * little(raw, body, 3) + 1 + little(raw, body + 6, 3), 2 * little(raw, body + 3, 3) + 1 + little(raw, body + 9, 3)))
        at = body + size + (size & 1)
    return sizes, frames


# ---------------------------------------------------------------- the folder


def folder(store, ticket, create: bool = False):
    """<key>.files/ beside the state (0700), or None when it is not there. Close it. A link in its place is never followed."""
    base = store.folder(create)
    if not base:
        return None
    name = f"{store.name}.files"
    try:
        if create:
            with suppress(FileExistsError):
                os.mkdir(name, 0o700, dir_fd=base.fd)
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=base.fd)
    except FileNotFoundError:
        return None
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.ENOTDIR):
            raise ValueError(f"{store.path / name} is a link or not a folder, so Director does not use it.") from None
        raise
    finally:
        base.close()
    with suppress(OSError):
        os.fchmod(fd, 0o700)
    return ticket.Folder(fd)


def drop(box, name: str) -> None:
    with suppress(OSError):
        os.unlink(name, dir_fd=box.fd)


def sweep(store, ticket, saved: dict) -> None:
    """Delete the files of conversations that are gone, and what a killed command left. Under the lock of the state, each time it is written: a new state
    can never show a file of an old one. A folder that cannot be used stops nothing else."""
    with suppress(OSError, ValueError):
        box = folder(store, ticket)
        if box:
            try:
                for name in os.listdir(box.fd):
                    if LEFT.fullmatch(name) or (found := NAME.fullmatch(name)) and found[1] not in saved["items"]:
                        drop(box, name)
            finally:
                box.close()


def keep(store, ticket, name: str, raw: bytes) -> str:
    """Write one, private and never executable, and give its path. The oldest leave first when the folder is full. Under the lock of the state."""
    box = folder(store, ticket, create=True)
    try:
        there = []
        for other in os.listdir(box.fd):
            if NAME.fullmatch(other) and other != name:
                with suppress(OSError):
                    info = os.stat(other, dir_fd=box.fd, follow_symlinks=False)
                    there.append((info.st_mtime_ns, other, info.st_size))
        used = len(raw) + sum(size for *_, size in there)
        for _, other, size in sorted(there):
            if used <= ROOM:
                break
            drop(box, other)
            used -= size
        box.write(name, raw)
    finally:
        box.close()
    return str(store.path / f"{store.name}.files" / name)
