"""Private copies for Discord. Parse the container to its end and keep only what draws the picture."""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import stat
import struct
import subprocess
import zlib
from contextlib import contextmanager
from pathlib import Path

MB = 1024 * 1024
PNG = b"\x89PNG\r\n\x1a\n"
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def require(ok):
    if not ok:
        raise ValueError("The image is incomplete or has an invalid format.")


def png(data):
    out, at, pixels = bytearray(PNG), len(PNG), bytearray()
    palette = transparent = ended = False
    while at < len(data):
        size, kind = struct.unpack_from(">I4s", data, at)
        end = at + size + 12
        require(end <= len(data) and re.fullmatch(b"[a-zA-Z]{4}", kind))
        require(zlib.crc32(data[at + 4:end - 4]) == struct.unpack_from(">I", data, end - 4)[0])
        body = data[at + 8:end - 4]
        require((at == 8) == (kind == b"IHDR"))
        if kind == b"IHDR":
            w, h, depth, color, compression, filtering, interlace = struct.unpack(">IIBBBBB", body)
            channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
            require(w and h and channels and depth in (1, 2, 4, 8, 16) and (depth >= 8 or color in (0, 3)))
            require(not (color == 3 and depth == 16) and not compression and not filtering and interlace <= 1)
        elif kind == b"PLTE":
            require(not pixels and not palette and 0 < size <= 768 and size % 3 == 0 and color in (2, 3, 6))
            palette = size // 3
        elif kind == b"tRNS":
            require(not pixels and not transparent and (0 < size <= palette if color == 3 else size == {0: 2, 2: 6}.get(color)))
            transparent = True
        elif kind == b"IDAT":
            require(not ended and (color != 3 or palette))
            pixels.extend(body)
        elif kind == b"IEND":
            require(not size and end == len(data) and pixels)
            # Check the whole compressed stream, including its end, without expanding a bomb in memory.
            passes = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]
            expected = sum((1 + (len(range(x, w, dx)) * depth * channels + 7) // 8) * len(range(y, h, dy))
                           for x, y, dx, dy in (passes if interlace else [(0, 0, 1, 1)]) if x < w)
            require(expected <= 320 * MB)
            stream = zlib.decompressobj()
            block = pixels
            while block:
                expected -= len(stream.decompress(block, MB))
                require(expected >= 0 and not stream.unused_data)
                block = stream.unconsumed_tail
            require(stream.eof and not stream.unused_data and not expected)
            return bytes(out + data[at:end])
        else:
            require(kind[0] & 32 and kind not in (b"acTL", b"fcTL", b"fdAT"))
            ended = bool(pixels)
            at = end
            continue
        out.extend(data[at:end])
        at = end
    require(False)


def orientation(body):
    """Only EXIF's orientation tag. Rebuild a TIFF with no offsets back to the original."""
    data = body[6:]
    order = {b"II": "<", b"MM": ">"}.get(data[:2])
    if not order:
        return b""
    magic, at = struct.unpack_from(order + "HI", data, 2)
    require(magic == 42)
    for i in range(struct.unpack_from(order + "H", data, at)[0]):
        tag, kind, count, value = struct.unpack_from(order + "HHIH", data, at + 2 + i * 12)
        if (tag, kind, count) == (274, 3, 1) and 2 <= value <= 8:
            return b"\xff\xe1\x00\x22Exif\0\0II" + struct.pack("<HIHHHIHHI", 42, 8, 1, 274, 3, 1, value, 0, 0)
    return b""


def jpeg(data):
    out, at, frame, scan = bytearray(data[:2]), 2, False, False
    while at < len(data):
        require(data[at] == 255)
        while data[at] == 255:
            at += 1
        marker = data[at]
        at += 1
        if marker == 0xd9:
            require(scan and at == len(data))
            return bytes(out + b"\xff\xd9")
        size = struct.unpack_from(">H", data, at)[0]
        require(2 <= size <= len(data) - at)
        body = data[at + 2:at + size]
        at += size
        if 0xe0 <= marker <= 0xef or marker == 0xfe:
            if marker == 0xe1 and body.startswith(b"Exif\0\0"):
                out.extend(orientation(body))
            elif marker == 0xe0 and body.startswith(b"JFIF\0") and len(body) >= 14:
                out.extend(b"\xff\xe0\0\x10" + body[:12] + b"\0\0")  # no thumbnail
            elif marker == 0xee and body.startswith(b"Adobe") and len(body) == 12:
                out.extend(data[at - size - 2:at])
            continue
        require(marker in (0xc0, 0xc1, 0xc2, 0xc4, 0xda, 0xdb, 0xdd))
        out.extend(data[at - size - 2:at])
        if marker in (0xc0, 0xc1, 0xc2):
            require(not frame and len(body) == 6 + 3 * body[5] and body[5] and all(struct.unpack_from(">HH", body, 1)))
            frame = True
        if marker == 0xda:
            require(frame and body[0] and len(body) == 4 + 2 * body[0])
            # Stuffed bytes and restart markers are part of the scan. Metadata can also follow it.
            end = re.compile(b"\xff[^\0\xd0-\xd7]").search(data, at)
            require(end and end.start() > at)
            out.extend(data[at:end.start()])
            at = end.start()
            scan = True
    require(False)


def gif(data):
    require(all(struct.unpack_from("<HH", data, 6)))
    at = 13 + (6 << (data[10] & 7) if data[10] & 128 else 0)
    out, frame = bytearray(data[:at]), False
    while at < len(data):
        start, kind = at, data[at]
        if kind == 0x3b:
            require(frame and at + 1 == len(data))
            return bytes(out + b";")
        if kind == 0x2c:
            require(all(struct.unpack_from("<HH", data, at + 5)))
            flags = data[at + 9]
            at += 10 + (6 << (flags & 7) if flags & 128 else 0)
            require(2 <= data[at] <= 8 and data[at + 1])
            at += 1
            frame = True
        else:
            require(kind == 0x21)
            at += 2
        while data[at]:
            at += 1 + data[at]
        at += 1
        block = data[start:at]
        if kind == 0x2c or re.fullmatch(b"!\xf9\x04....\0|!\xff\x0b(?:NETSCAPE2.0|ANIMEXTS1.0)\x03\x01..\0", block, re.S):
            out.extend(block)
        elif data[start + 1] == 0xf9:
            require(False)
    require(False)


def chunk(kind, body):
    return kind + struct.pack("<I", len(body)) + body + (b"\0" if len(body) % 2 else b"")


def webp(data, nested=False):
    at, out, animated, frames, alpha = 0, bytearray(), False, 0, False
    while at < len(data):
        kind, size = struct.unpack_from("<4sI", data, at)
        end = at + 8 + size
        body = data[at + 8:end]
        at = end + size % 2
        require(at <= len(data))
        if kind == b"VP8X":
            require(not nested and not out and size == 10)
            body = bytes([body[0] & 0x12]) + b"\0\0\0" + body[4:]
        elif kind == b"ANIM":
            require(not nested and not animated and not frames and size == 6)
            animated = True
        elif kind == b"ANMF":
            require(animated and size > 16)
            body = body[:16] + webp(body[16:], True)
            frames += 1
        elif kind == b"ALPH":
            require(not animated and not frames and not alpha and size > 1)
            alpha = True
        elif kind in (b"VP8 ", b"VP8L"):
            require(not frames and not animated)
            if kind == b"VP8 ":
                require(size > 10 and body[3:6] == b"\x9d\x01\x2a" and (int.from_bytes(body[:3], "little") >> 5) <= size - 10)
            else:
                require(not alpha and size > 5 and body[0] == 47 and body[4] < 32)
            frames += 1
        else:
            continue  # includes ICC, EXIF and XMP
        out.extend(chunk(kind, body))
    require(frames)
    return bytes(out)


def clean(data):
    try:
        if data.startswith(PNG):
            return "png", png(data)
        if data.startswith(b"\xff\xd8"):
            return "jpg", jpeg(data)
        if data.startswith((b"GIF87a", b"GIF89a")):
            return "gif", gif(data)
        if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
            require(struct.unpack_from("<I", data, 4)[0] == len(data) - 8)
            return "webp", chunk(b"RIFF", b"WEBP" + webp(data[12:]))
    except (IndexError, struct.error, zlib.error):
        require(False)
    raise ValueError("Choose a PNG, JPEG, GIF or WebP image.")


def source(path):
    return hashlib.sha256(os.fsencode(Path(path).absolute())).hexdigest()


def checkout(root, path):
    """Use the innermost registered checkout, even under .director/worktrees."""
    roots = [root]
    if os.path.lexists(root / ".git"):
        result = subprocess.run(["git", "-C", root, "worktree", "list", "--porcelain", "-z"], capture_output=True)
        if result.returncode:
            raise ValueError("Director could not check the project's worktrees.")
        roots.extend(Path(os.fsdecode(row[9:])) for row in result.stdout.split(b"\0") if row.startswith(b"worktree "))
    found = max((r for r in roots if r in path.parents), key=lambda r: len(r.parts), default=None)
    if not found or ".." in path.parts or any(p.casefold().startswith(".env") or p.casefold() == ".git" for p in path.parts):
        raise ValueError("Choose an image in this project, outside .git and .env files.")
    relative = path.relative_to(found)
    if found != root and not (found / ".git").is_file():
        raise ValueError("This worktree is no longer available.")
    if relative.parts[0] != ".director" and os.path.lexists(found / ".git"):
        if subprocess.run(["git", "-C", found, "check-ignore", "--no-index", "--", "./" + str(relative)], capture_output=True).returncode != 1:
            raise ValueError("Choose an image that Git does not ignore.")


def regular(parent, name):
    """No links, even a hard link. A pipe must never make this command wait."""
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Choose a regular file without links.")
        with os.fdopen(fd, "rb", closefd=False) as file:
            data = file.read(8 * MB + 1)
        if len(data) > 8 * MB:
            raise ValueError("Each image can be at most 8 MB.")
        return data
    finally:
        os.close(fd)


def original(store, path):
    path = Path(path).absolute()
    checkout(Path(store.root), path)
    fd = os.open(path.anchor, DIRECTORY)
    try:
        for part in path.parts[1:-1]:
            child = os.open(part, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        return regular(fd, path.name)
    finally:
        os.close(fd)


@contextmanager
def folder(store, create=False):
    """Open <key>.files/out relative to the locked state folder, without following a link."""
    parent = store.folder()
    fd = os.dup(parent.fd)
    parent.close()
    try:
        for name in (store.name + ".files", "out"):
            if create:
                try:
                    os.mkdir(name, 0o700, dir_fd=fd)
                    os.fsync(fd)
                except FileExistsError:
                    pass
            child = os.open(name, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
            if os.fstat(fd).st_mode & 0o077:
                raise ValueError("The folder for images must be private.")
        yield fd
    finally:
        os.close(fd)


def prepare(store, paths):
    copies, total = [], 0
    with folder(store, create=True) as fd:
        for index, path in enumerate(paths, 1):
            raw = original(store, path)
            total += len(raw)
            if total > 20 * MB:
                raise ValueError("The images together can be at most 20 MB.")
            ext, data = clean(raw)
            name = f"image-{index}.{ext}"
            local = secrets.token_hex(16) + "-" + name
            with os.fdopen(os.open(local, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd), "wb") as file:
                file.write(data)
                file.flush()
                os.fsync(file.fileno())
            copies.append({"name": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "source": source(path),
                           "path": str(store.path / (store.name + ".files") / "out" / local)})
        os.fsync(fd)
    return copies


COPY = re.compile(r"[0-9a-f]{32}-(image-[1-4]\.(png|jpg|webp|gif))")


def load(store, copies):
    files = []
    with folder(store) as fd:
        for row in copies:
            name = Path(row["path"]).name
            match = COPY.fullmatch(name)
            require(match and row["name"] == match[1])
            data = regular(fd, name)
            if hashlib.sha256(data).hexdigest() != row["sha256"]:
                raise ValueError("The saved image changed. Make a new reply.")
            files.append((row["name"], "image/" + ("jpeg" if match[2] == "jpg" else match[2]), data))
    return files


def sweep(store, saved):
    """After a durable state change (or a crash), remove only copies the last saved state no longer needs."""
    keep = set()

    def retain(op):
        if op and not op.get("there") and not op.get("stale"):
            keep.update(Path(row["path"]).name for row in op.get("images", []))

    for item in saved["items"].values():
        if item["state"] != "closed":
            retain(item.get("draft"))
            op = item.get("sending")
            # A user send shares its copies with the draft. Discarding it ends their lifetime even if a receipt is missing.
            if op and op["what"] == "reply" and op["count"] == item["messages"][-1]["n"]:
                retain(op)
    for conn in saved["connections"]:
        for post in conn.get("posts", []):
            retain(post)
    with folder(store) as fd:
        for name in os.listdir(fd):
            if COPY.fullmatch(name) and name not in keep:
                os.unlink(name, dir_fd=fd)


def multipart(body, files):
    boundary = secrets.token_hex(24)
    parts = [b'Content-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n' + json.dumps(body).encode()]
    for i, (name, mime, data) in enumerate(files):
        header = f'Content-Disposition: form-data; name="files[{i}]"; filename="{name}"\r\nContent-Type: {mime}\r\n\r\n'
        parts.append(header.encode("ascii") + data)
    mark = b"--" + boundary.encode()
    return b"".join(mark + b"\r\n" + p + b"\r\n" for p in parts) + mark + b"--\r\n", "multipart/form-data; boundary=" + boundary


def same(op, paths):
    return [row["source"] for row in op.get("images", [])] == [source(p) for p in paths]


def copies(store, paths, invalid):
    try:
        return prepare(store, paths)
    except OSError:
        raise invalid("Choose a readable regular file with no link in its path.") from None
    except ValueError as exc:
        raise invalid(str(exc)) from None
