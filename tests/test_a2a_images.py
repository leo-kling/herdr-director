"""Discord uploads and archives, against the same loopback service as text replies."""
import base64
import json
import os
import stat
import struct
import sys
import zlib
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
from test_a2a import A2A, FAKE, ROOM, a2a  # noqa: E402,F401
from test_a2a_delivery import after_first, by_user, later, no_receipt  # noqa: E402
from test_a2a_messages import age, look, pinged  # noqa: E402
from test_a2a_shared import BOT, Crash, setting, skip, teams  # noqa: E402,F401

IMAGES = A2A.service("images")
REPLY = ("lead", "reply", "A-1", "--text", "Here")
POST = ("lead", "post", "team", "--channel", "general", "--file", "-")
SEND = ("user", "send", "A-1")
CLOSE = ("lead", "close", "A-1")
ON = {"reply": "on", "files": "on", "post": True}


def block(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png(extra=b"", stream=None):
    header = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    return (IMAGES.PNG + block(b"IHDR", header) + extra + block(b"IDAT", stream or zlib.compress(bytes(4))) + block(b"IEND", b""))


JPEG = base64.b64decode("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQ"
                        "CgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==")
GIF = base64.b64decode("R0lGODlhAQABAPAAAAAAAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==")
WEBP = base64.b64decode("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAgA0JaQAA3AA/vv9UAA=")


def test_metadata_is_removed_even_after_a_scan():
    assert IMAGES.clean(png(block(b"tEXt", b"GPS\0private"))) == ("png", png())
    exif = b"Exif\0\0II" + struct.pack("<HIHHHIHHI", 42, 8, 1, 274, 3, 1, 6, 0, 0)
    tagged = JPEG[:2] + b"\xff\xe1\0\x29" + exif + b"private" + JPEG[2:-2] + b"\xff\xfe\0\x09private\xff\xd9"
    assert IMAGES.clean(tagged) == ("jpg", JPEG[:2] + b"\xff\xe1\0\x22" + exif + JPEG[2:])
    loop = b"!\xff\x0bNETSCAPE2.0\x03\x01\0\0\0"
    assert IMAGES.clean(GIF[:-1] + b"!\xfe\x07private\0" + loop + b"!\xff\x0bprivate data"[:14] + b"\0;") == ("gif", GIF)
    extra = IMAGES.chunk(b"EXIF", b"private") + IMAGES.chunk(b"XMP ", b"private")
    assert IMAGES.clean(IMAGES.chunk(b"RIFF", WEBP[8:] + extra)) == ("webp", WEBP)
    whole = IMAGES.clean(IMAGES.chunk(b"RIFF", b"WEBP" + IMAGES.chunk(b"VP8X", b"\x3e" + bytes(9)) + WEBP[12:] + extra))[1]
    assert b"private" not in whole and whole[20] == 0x10, "only whether it has an alpha channel"


def test_an_image_that_moves_never_leaves(a2a):
    pinged(a2a, rights=ON)
    two = GIF[:-1] + GIF[19:]
    animation = IMAGES.chunk(b"VP8X", b"\x02" + bytes(9)) + IMAGES.chunk(b"ANIM", bytes(6))
    for data in (two, png(block(b"acTL", struct.pack(">II", 2, 0))), IMAGES.chunk(b"RIFF", b"WEBP" + animation + 2 * IMAGES.chunk(b"ANMF", bytes(16) + WEBP[12:])),
                 IMAGES.chunk(b"RIFF", WEBP[8:] + IMAGES.chunk(b"ANMF", bytes(16) + WEBP[12:]))):
        assert "This image moves" in a2a(*REPLY, "--image", picture(a2a, "screen", data), code=2)
    assert not outgoing(a2a) and not a2a.world.sent


@pytest.mark.parametrize("data", [png(), JPEG, GIF, WEBP])
def test_truncated_images_and_bytes_after_the_end_are_refused(data):
    for broken in [data + b"private", *(data[:n] for n in range(len(data)))]:
        with pytest.raises(ValueError):
            IMAGES.clean(broken)


def test_bad_streams_and_false_headers():
    for data in (b"<svg/>", png(stream=zlib.compress(bytes(4)) + b"private"), png(stream=zlib.compress(bytes(7))),
                 png()[:-1] + b"x", b"\xff\xd8\xff\xd9", b"GIF89a" + bytes(7) + b";", IMAGES.chunk(b"RIFF", b"WEBP")):
        with pytest.raises(ValueError):
            IMAGES.clean(data)


def picture(team, name="preview.dat", data=None):
    path = team.root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data or png(block(b"tEXt", b"Name\0private")))
    return path


def outgoing(team):
    return list(team.data.glob("a2a/*.files/out/*"))


def test_only_project_files_and_no_links_even_to_other_pictures(a2a):
    pinged(a2a, rights=ON)
    path = picture(a2a, "pics/ok")
    (a2a.root / ".gitignore").write_text("ignored/\n/.director/\n")
    (a2a.root / "link").symlink_to(path)
    (a2a.root / "folder").symlink_to(path.parent)
    os.mkfifo(a2a.root / "pipe")
    for bad in (picture(a2a, a2a.root.parent / "outside"), picture(a2a, ".env.preview"), picture(a2a, ".env.local/a"),
                picture(a2a, "ignored/picture"), picture(a2a, "lie.png", b"<svg/>"), a2a.root / "link", a2a.root / "folder/ok",
                a2a.root / "pipe", path.parent, picture(a2a, "large", bytes(8 * IMAGES.MB + 1))):
        a2a(*REPLY, "--image", bad, code=2)
    huge = picture(a2a, "big.png", png(block(b"tEXt", bytes(7 * IMAGES.MB))))
    assert "20 MB" in a2a(*REPLY, *(("--image", huge) * 3), code=2)
    assert "four" in a2a(*REPLY, *(("--image", path) * 5), code=2)
    assert not outgoing(a2a) and not a2a.world.sent
    a2a(*REPLY, "--image", picture(a2a, ".director/runs/tiny.png"))


def test_registered_worktree_inherits_its_own_ignore_rules(a2a):
    pinged(a2a, rights=ON)
    a2a.git("-c", "user.name=Acme", "-c", "user.email=you@example.com", "commit", "--allow-empty", "-m", "Start")
    for tree in (a2a.root / ".director/worktrees/topic", a2a.root.parent / "other"):
        a2a.git("worktree", "add", "--detach", str(tree))
        (tree / ".gitignore").write_text("private/\n")
        a2a(*REPLY, "--image", picture(a2a, tree / "private/screen"), code=2)
        a2a(*REPLY, "--image", picture(a2a, tree / "public/screen"))


def test_name_and_text_are_filtered_and_no_filename_leaks(a2a):
    pinged(a2a, rights=ON)
    name = FAKE.TOKENS["discord"] + ".png"
    path = picture(a2a, name)
    assert "secret" in a2a(*REPLY, "--image", path, code=2)
    a2a(*REPLY[:-1], " ", "--image", picture(a2a), code=2)
    assert not outgoing(a2a) and not a2a.world.sent


@pytest.mark.parametrize("provider", ["telegram", "slack"])
def test_discord_only(a2a, provider):
    pinged(a2a, provider, rights={"reply": "on", "post": True})
    for args in (REPLY, POST):
        assert "Discord only" in a2a(*args, "--image", picture(a2a), code=2, text="Here")
    assert "Discord only" in a2a(*CLOSE, code=2)
    assert not a2a.world.sent


def test_only_the_user_allows_images_and_check_lists_the_permission(a2a):
    pinged(a2a, rights={"reply": "on", "post": True})
    a2a.world.permissions &= ~(1 << 15)
    assert "Attach Files" in str(a2a("user", "check", "team")["problems"])
    assert not FAKE.EVERYTHING & (1 << 34) and FAKE.EVERYTHING & (1 << 15)
    a2a("lead", "set", "team", "--config", '{"rights":{"files":"on"}}', code=4)
    a2a("user", "set", "team", "--config", '{"rights":{"files":true}}', code=2)
    a2a(*POST, "--image", picture(a2a), text="News", code=4)
    setting(a2a, rights={"files": "off"})
    assert not a2a("user", "check", "team")["problems"]
    a2a(*REPLY, "--image", picture(a2a), code=4)
    setting(a2a, mode="read", rights={"files": "on"})
    assert not a2a("user", "check", "team")["problems"]
    a2a(*REPLY, "--image", picture(a2a), code=4)
    assert not a2a.world.sent


def test_tampering_with_a_copy_never_sends_other_bytes(a2a):
    pinged(a2a)
    a2a(*REPLY, "--image", picture(a2a))
    copy, = outgoing(a2a)
    copy.write_bytes(GIF)
    a2a(*SEND, code=1)
    copy.unlink()
    copy.symlink_to(picture(a2a, "other"))
    a2a(*SEND, code=1)
    assert not a2a.world.sent
    a2a("user", "forget", "A-1")
    assert not outgoing(a2a) and (a2a.root / "other").exists()


def test_only_this_teams_finished_claim_can_be_archived(teams, monkeypatch):
    team, world, thread = teams["red"], teams.world, teams.say()
    teams.look("red")
    assert next(body for method, path, _, body in world.seen if path.endswith("/threads") and method == "POST")["auto_archive_duration"] == 1440
    team(*CLOSE, code=4)
    skip(team)
    assert "Manage Threads" in team(*CLOSE, code=4)
    world.permissions |= 1 << 34
    world.opened[thread]["owner"] = BOT["blue"]
    team(*CLOSE, code=4)
    world.opened[thread]["owner"] = BOT["red"]
    setting(team, mode="read")
    team(*CLOSE, code=4)
    setting(team, mode="check")  # this leaves without the user, as docs/a2a.md says
    store = team.api.Store(team.data, str(team.root))
    with store.edit(quiet=True) as box:
        box.data["items"]["A-1"]["tickets"] = ["T-1"]
    team.globals["ticket_ends"] = lambda root: {"T-1": None}
    assert "linked" in team(*CLOSE, code=4)
    team.globals["ticket_ends"] = lambda root: {"T-1": "2025-01-01"}
    service = team.api.Call
    real = service.exchange
    patches = []

    def archive(url, method, headers, data, wait):
        if method != "PATCH":
            return real(url, method, headers, data, wait)
        patches.append((url, json.loads(data)))
        return 200, {}, json.dumps({"id": thread, "thread_metadata": {"archived": True}}).encode()
    monkeypatch.setattr(service, "exchange", staticmethod(archive))
    team(*CLOSE)
    assert len(patches) == 1 and patches[0][0].endswith("/channels/" + thread) and patches[0][1] == {"archived": True}
    assert team.saved()["items"]["A-1"]["state"] == "closed"
    team(*CLOSE, code=4)
    assert len(patches) == 1


def test_old_connection_defaults_to_review_and_send_uses_the_reviewed_copies(a2a, monkeypatch):
    pinged(a2a, rights={"reply": "on"})
    assert a2a.saved()["version"] == 2 and "files" not in a2a.saved()["connections"][0]["rights"]
    inputs = [picture(a2a), picture(a2a, "b", GIF), picture(a2a, "c", WEBP), picture(a2a, "d", JPEG)]
    args = [v for path in inputs for v in ("--image", path)]
    assert a2a(*REPLY, *args)["result"] == "draft" and not a2a.world.sent
    shown = a2a("user", "read", "A-1")
    copies = shown["draft"]["images"]
    for row, data, path in zip(copies, [png(), GIF, WEBP, JPEG], inputs):
        path.unlink()
        local = Path(row["path"])
        assert local.read_bytes() == data and row["size"] == len(data)
        assert [stat.S_IMODE(p.stat().st_mode) for p in (local, local.parent, local.parent.parent)] == [0o600, 0o700, 0o700]
    setting(a2a, rights={"files": "off"})
    a2a(*SEND, code=4)
    setting(a2a, rights={"files": "check"})
    calls = []
    real = a2a.api.Call.exchange

    def capture(url, method, headers, body, wait):
        if method == "POST":
            calls.append(body)
        return real(url, method, headers, body, wait)
    monkeypatch.setattr(a2a.api.Call, "exchange", staticmethod(capture))
    a2a(*SEND, "--file", "-", "--if-revision", shown["revision"], text="See this @everyone")
    payload, = calls
    assert b"private" not in payload and b"preview.dat" not in payload and png() in payload
    sent, = a2a.world.sent
    assert sent["body"]["allowed_mentions"] == {"parse": [], "replied_user": False}
    assert [r["filename"] for r in sent["body"]["attachments"]] == ["image-1.png", "image-2.gif", "image-3.webp", "image-4.jpg"]
    assert sent["body"]["enforce_nonce"] and sent["text"] == "See this @everyone"
    assert not outgoing(a2a)


@pytest.mark.parametrize("reason", ["discard", "new", "replace", "expire", "forget", "remove"])
def test_copies_end_with_the_draft(a2a, reason):
    pinged(a2a, rights={"files": "on"})
    out = a2a(*REPLY, "--image", picture(a2a))
    assert out["result"] == "draft"
    old, = outgoing(a2a)
    if reason == "discard":
        a2a("user", "discard", "A-1", "--if-revision", out["revision"])
    elif reason == "new":
        a2a.world.say("discord", ROOM["discord"], "Stop", ping=True)
        a2a(*SEND, code=4)
    elif reason == "replace":
        a2a(*REPLY)
    elif reason == "expire":
        age(a2a)
        assert old.exists(), "a draft waits for the user for a week"
        with a2a.api.Store(a2a.data, str(a2a.root)).edit(quiet=True) as box:
            for message in box.data["items"]["A-1"]["messages"]:
                message["got"] -= 7 * 86400
        with a2a.api.Store(a2a.data, str(a2a.root)).edit(quiet=True):
            pass  # any change applies the dates
    elif reason == "forget":
        a2a("user", "forget", "A-1")
    else:
        a2a("user", "rm", "team")
    assert not old.exists()


@pytest.mark.parametrize("args", [REPLY, POST])
def test_lost_receipt_is_found_even_if_the_original_is_gone(a2a, args, monkeypatch):
    pinged(a2a, rights=ON)
    path = picture(a2a)
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world)
        a2a(*args, "--image", path, text="Here", code=5)
    path.unlink()
    assert len(outgoing(a2a)) == 1
    assert "--again" in a2a(*args, "--image", path, text="Here", code=4)
    later(monkeypatch)
    assert a2a(*args, "--image", path, text="Here")["result"] == "sent"
    assert not outgoing(a2a) and len(a2a.world.sent) == 1


def test_a_mismatched_attachment_is_not_a_receipt(a2a, monkeypatch):
    pinged(a2a, rights=ON)
    path = picture(a2a)
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world)
        a2a(*REPLY, "--image", path, code=5)
    later(monkeypatch)
    row = a2a.world.rooms["discord"][ROOM["discord"]]["messages"][-1]
    row["attachments"][0]["size"] += 1
    assert "--again" in a2a(*REPLY, "--image", path, code=4)
    assert len(a2a.world.sent) == 1
    a2a("user", "rm", "team")


def test_a_cut_after_the_first_part_does_not_repeat_the_upload(a2a, monkeypatch):
    pinged(a2a, rights=ON)
    path = picture(a2a)
    args = (*REPLY[:-1], "x" * 1980 + "\n\n" + "y" * 100, "--image", path)

    def cut():
        raise Crash
    with monkeypatch.context() as patch, pytest.raises(Crash):
        after_first(patch, a2a, cut)
        a2a(*args)
    later(monkeypatch)
    path.unlink()
    a2a(*args)
    first, second = [s["body"] for s in a2a.world.sent]
    assert first["attachments"] and "attachments" not in second and second["content"] == "y" * 100
    assert not outgoing(a2a)


def test_failed_disk_write_keeps_previous_draft_and_sweeps_unowned_files(a2a, monkeypatch):
    pinged(a2a)
    path = picture(a2a)
    a2a(*REPLY, "--image", path)
    copy, = outgoing(a2a)
    orphan = copy.with_name("0" * 32 + "-image-1.png")
    orphan.write_bytes(b"partial")
    with monkeypatch.context() as patch:
        def full(*args, **kwargs):
            raise OSError("no space left")
        patch.setattr(a2a.api.ticket.Folder, "write", full)
        a2a(*REPLY, "--image", picture(a2a, "next", GIF), code=1)
    assert outgoing(a2a) == [copy] and copy.read_bytes() == png()
    a2a(*SEND)
    assert not outgoing(a2a)


def test_recheck_on_retry_and_reuse_nonce(a2a, monkeypatch):
    pinged(a2a, rights=ON)
    path = picture(a2a)
    a2a.fail_send("/messages$", 429, body={"retry_after": 0.001})
    a2a(*REPLY, "--image", path)
    parts = [body for method, url, _, body in a2a.world.seen if method == "POST" and url.endswith("/messages")]
    assert len(parts) == 2 and parts[0] == parts[1] and not outgoing(a2a)
    a2a.fail_send("/messages$", 429, body={"retry_after": 0.001})
    with monkeypatch.context() as patch:
        def change(seconds):
            if seconds == 0.001:
                by_user(a2a, "set", "team", "--config", '{"rights":{"files":"check"}}')
        patch.setattr(a2a.api.time, "sleep", change)
        a2a(*REPLY, "--image", path, code=4)
    assert len(a2a.world.sent) == 1 and not outgoing(a2a)


def test_archive_checks_followups_and_uncertain_patch_before_trying_again(teams, monkeypatch):
    team, world, thread = teams["red"], teams.world, teams.say()
    teams.look("red")
    skip(team)
    world.permissions |= 1 << 34
    world.say("discord", thread, "Wait")
    team(*CLOSE, code=4)
    skip(team)
    real, archived = team.api.Call.exchange, []

    def lost(url, method, headers, data, wait):
        if method == "PATCH":
            archived.append(url)
            return 500, {}, b"{}"
        status, response, raw = real(url, method, headers, data, wait)
        if archived and url.endswith("/channels/" + thread):
            row = json.loads(raw)
            row["thread_metadata"]["archived"] = True
            raw = json.dumps(row).encode()
        return status, response, raw
    monkeypatch.setattr(team.api.Call, "exchange", staticmethod(lost))
    team(*CLOSE, code=5)
    assert team.saved()["items"]["A-1"]["state"] == "answered"
    team(*CLOSE)
    assert len(archived) == 1 and team.saved()["items"]["A-1"]["state"] == "closed"


def test_cut_before_first_send_takes_the_file_as_it_is_now(a2a, monkeypatch):
    pinged(a2a, rights=ON)
    path = picture(a2a)

    def cut(*args):
        raise Crash
    with monkeypatch.context() as patch, pytest.raises(Crash):
        patch.setitem(a2a.globals, "send_part", cut)
        a2a(*REPLY, "--image", path)
    assert len(outgoing(a2a)) == 1 and not a2a.world.sent
    path.write_bytes(GIF)
    later(monkeypatch)
    a2a(*REPLY, "--image", path)
    sent, = a2a.world.sent
    assert sent["body"]["attachments"][0]["filename"] == "image-1.gif"
    assert not outgoing(a2a)


@pytest.mark.parametrize("args", [REPLY, POST])
@pytest.mark.parametrize("known", [True, False])
def test_a_corrected_picture_replaces_the_first_copy_once_it_is_certain_that_nothing_left(a2a, monkeypatch, args, known):
    pinged(a2a, rights=ON)
    path = picture(a2a)
    a2a.fail_send("/messages$", 502)
    a2a(*args, "--image", path, text="Here", code=5)
    path.write_bytes(GIF)
    later(monkeypatch)
    if not known:
        monkeypatch.setitem(a2a.globals, "look_for", lambda *_: "unknown")
        assert "--again" in a2a(*args, "--image", path, text="Here", code=4)
    a2a(*args, "--image", path, *([] if known else ["--again"]), text="Here")
    sent, = a2a.world.sent
    assert sent["body"]["attachments"][0]["filename"] == ("image-1.gif" if known else "image-1.png")
    assert not outgoing(a2a)


def test_user_retry_after_a_lost_receipt_finds_the_draft(a2a, monkeypatch):
    pinged(a2a)
    a2a(*REPLY, "--image", picture(a2a))
    with monkeypatch.context() as patch:
        no_receipt(patch, a2a.world)
        a2a(*SEND, code=5)
    assert len(outgoing(a2a)) == 1
    later(monkeypatch)
    assert a2a(*SEND)["result"] == "sent"
    assert len(a2a.world.sent) == 1 and not outgoing(a2a)


def test_discard_after_doubt_keeps_the_receipt_search_but_no_file(a2a):
    pinged(a2a)
    a2a(*REPLY, "--image", picture(a2a))
    a2a.fail_send("/messages$", 502)
    a2a(*SEND, code=5)
    row = a2a("user", "read", "A-1")
    a2a("user", "discard", "A-1", "--if-revision", row["revision"])
    assert not outgoing(a2a) and a2a("user", "read", "A-1")["unknown"]


def test_a_link_in_the_private_folder_cannot_receive_or_remove_an_image(a2a):
    pinged(a2a)
    store = a2a.api.Store(a2a.data, str(a2a.root))
    folder = store.path / (store.name + ".files")
    folder.mkdir(mode=0o700, exist_ok=True)
    (folder / "out").symlink_to(a2a.root)
    keep = picture(a2a, "a" * 32 + "-image-1.png")
    a2a(*REPLY, "--image", picture(a2a), code=2)
    assert keep.exists() and not a2a.world.sent


def test_the_images_of_a_draft_say_their_size_and_whether_they_are_still_whole(a2a):
    pinged(a2a)
    two = ("--image", picture(a2a), "--image", picture(a2a, "photo", JPEG))
    draft = a2a(*REPLY, *two)
    asked = len(a2a.world.seen)
    out = a2a("user", "images", "A-1")
    assert out["revision"] == draft["revision"]
    assert [(i["name"], i["width"], i["height"], i["state"]) for i in out["images"]] == [("image-1.png", 1, 1, "ok"), ("image-2.jpg", 1, 1, "ok")]
    first, second = (Path(i["path"]) for i in out["images"])
    assert out["images"][0]["size"] == first.stat().st_size and set(outgoing(a2a)) == {first, second}
    first.unlink()
    second.write_bytes(png())
    assert [i["state"] for i in a2a("lead", "images", "A-1")["images"]] == ["missing", "changed"]
    a2a("dev:topic", "images", "A-1", code=4)
    a2a("user", "images", "A-9", code=3)
    assert len(a2a.world.seen) == asked  # nothing was asked of Discord
    a2a(*REPLY)
    assert a2a("user", "images", "A-1")["images"] == []


def test_a_turned_photo_has_the_size_it_shows(a2a):
    photo = JPEG.replace(b"\x08\0\x01\0\x01", b"\x08\0\x02\0\x03")  # 3 wide, 2 high
    for turn, size in ((3, (3, 2)), (6, (2, 3)), (9, (3, 2))):
        exif = b"Exif\0\0II" + struct.pack("<HIHHHIHHI", 42, 8, 1, 274, 3, 1, turn, 0, 0)
        raw = photo[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + photo[2:]
        seen = a2a.api.upright(raw, a2a.api.files.about(raw, "jpg"))
        assert (seen["width"], seen["height"]) == size
    broken = photo[:2] + b"\xff\xe1\0\x0aExif\0\0II" + photo[2:]
    assert a2a.api.upright(broken, {"type": "image/jpeg", "width": 3, "height": 2})["width"] == 3


def test_a_row_counts_what_woke_nobody_for_its_own_connection(a2a):
    pinged(a2a)
    store = a2a.api.Store(a2a.data, str(a2a.root))
    now = a2a.api.stamp()
    with store.edit(quiet=True) as box:
        box.data["counts"]["team"].update(quick=[now, now - 90000], joined=[now, now])
        box.data["counts"]["other"] = {"quick": [now]}
    assert a2a("user", "show", "team")["alone"] == {"answered": 1, "joined": 2} == a2a("user", "log", "--connection", "team")["alone"]
    assert a2a("user", "log")["alone"] == {"answered": 2, "joined": 2}


def archive_requests(team, monkeypatch, status=200):
    real, patches = team.api.Call.exchange, []

    def exchange(url, method, *args):
        if method != "PATCH":
            return real(url, method, *args)
        thread = url.rsplit("/", 1)[1]
        patches.append((thread, json.loads(args[1]), len(team.world.sent)))
        if status != 200:
            return status, {}, b'{"code":50013}'
        team.world.opened[thread]["archived"] = True
        return 200, {}, json.dumps({"id": thread, "thread_metadata": {"archived": True}}).encode()

    monkeypatch.setattr(team.api.Call, "exchange", staticmethod(exchange))
    return patches


@pytest.mark.parametrize("reply", [True, False])
def test_close_with_the_last_answer_or_thanks(teams, monkeypatch, reply):
    team, thread = teams["red"], teams.say("Thanks, it works")
    teams.look("red")
    teams.world.permissions |= 1 << 34
    patches = archive_requests(team, monkeypatch)
    team("lead", "read", "A-1")
    out = (team("lead", "reply", "A-1", "--file", "-", "--close", text="Fixed.") if reply
           else team("lead", "skip", "A-1", "--close"))
    assert out["result"] == ("sent" if reply else "skipped") and out["closed"]
    assert patches == [(thread, {"archived": True}, int(reply))]
    assert team.saved()["items"]["A-1"]["state"] == "closed"


def test_archive_refusal_does_not_undo_the_answer(teams, monkeypatch):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    teams.world.permissions |= 1 << 34
    patches = archive_requests(team, monkeypatch, 403)
    code, text, _ = team.run(*REPLY, "--close")
    assert code == 0 and patches == [(thread, {"archived": True}, 1)]
    assert len(text.splitlines()) == 2 and "has left" in text and "stays open" in text and "permission" in text
    assert team.saved()["items"]["A-1"]["state"] == "answered"


@pytest.mark.parametrize("args", [REPLY, ("lead", "skip", "A-1")])
def test_close_checks_unread_work_and_drafts_before_answering(teams, args):
    team = teams["red"]
    teams.say()
    teams.look("red")
    team.reads = False
    team(*args, "--close", code=4)
    with team.api.Store(team.data, str(team.root)).edit(quiet=True) as box:
        box.data["items"]["A-1"]["tickets"] = ["T-1", "T-2"]
    ends = {"T-1": "2026-01-01", "T-2": None}
    team.globals["ticket_ends"] = lambda root: ends
    assert "--close" not in team.run("lead", "read", "A-1")[1]
    assert "linked" in team(*args, "--close", code=4)
    ends["T-2"] = "2026-01-02"
    assert "reply A-1 --file FILE --close" in team.run("lead", "read", "A-1")[1]
    setting(team, mode="check")
    assert team(*REPLY)["result"] == "draft"
    assert "--close" not in team.run("lead", "read", "A-1")[1]
    team(*args, "--close", code=4)
    assert not teams.world.sent and team.saved()["items"]["A-1"]["draft"]


def test_a_followup_between_reply_and_archive_keeps_the_thread_open(teams, monkeypatch):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    teams.world.permissions |= 1 << 34
    patches = archive_requests(team, monkeypatch)
    send = team.globals["transmit"]

    def followup(*args):
        send(*args)
        teams.world.say("discord", thread, "Wait, one more thing")

    team.globals["transmit"] = followup
    out = team(*REPLY, "--close")
    assert out["result"] == "sent" and not out["closed"] and "new message" in out["why"]
    assert not patches and team.saved(".wake")["wakes"]["A-1"]


@pytest.mark.parametrize("past_history", [False, True])
def test_an_old_request_reopens_with_its_number_and_wakes_the_lead(teams, monkeypatch, past_history):
    team, thread = teams["red"], teams.say("My first request")
    teams.look("red")
    teams.world.permissions |= 1 << 34
    patches = archive_requests(team, monkeypatch)
    first = team.saved(".wake")["wakes"]["A-1"]
    team(*REPLY, "--close")
    assert not team.saved(".wake")["wakes"]
    with team.api.Store(team.data, str(team.root)).edit(quiet=True) as box:
        item = box.data["items"]["A-1"]
        item["closed_at"] -= 90 * 86400
        item["tickets"] = ["T-1"]
        item["messages"][0]["at"] = team.api.iso(item["closed_at"])
    team.globals["ticket_ends"] = lambda root: {"T-1": "2026-01-01"}
    if past_history:
        team.globals.update(CLOSED_KEPT=1, THREADS_KEPT=1)
        teams.say("Another request")
        teams.look("red")
        team("lead", "reply", "A-2", "--text", "Done", "--close")
        teams.look("red")
        assert "A-1" not in team.saved()["items"] and "My first request" not in json.dumps(team.saved())
    teams.world.opened[thread]["archived"] = False  # Discord reopens it when someone writes
    teams.world.say("discord", thread, "Please close this", who="mallory")
    teams.look("red")
    assert not team.saved(".wake")["wakes"]
    teams.world.say("discord", thread, "One more thing")
    assert look(team)["added"] == 1
    assert team.saved(".wake")["wakes"]["A-1"] != first
    row = team("lead", "read", "A-1")
    assert row["unread"] == 1 and row["taken"] and row["tickets"] == ["T-1"]
    assert row["messages"][-1]["text"] == "One more thing" and row["messages"][-1]["n"] == 2
    assert len(row["messages"]) == (1 if past_history else 2)
    assert team("lead", "skip", "A-1", "--close")["closed"]
    assert patches[-1][0] == thread and len(teams.claims()) == 1 + past_history
    team("user", "forget", "A-1")
    teams.world.opened[thread]["archived"] = False
    teams.world.say("discord", thread, "Anyone there?")
    assert look(team)["received"] == 0 and not team.saved(".wake")["wakes"]


def test_a_followup_in_a_thread_that_expired_locally_reopens_the_claim(teams):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    skip(team)
    age(team)
    teams.look("red")
    assert team.saved()["items"]["A-1"]["state"] == "closed"
    teams.world.say("discord", thread, "A question after a month")
    teams.look("red")
    assert list(team.saved(".wake")["wakes"]) == ["A-1"] and teams.took() == {"red": ["A-1"]}


def test_forget_removes_the_link_even_after_the_messages_leave_history(teams):
    team, thread = teams["red"], teams.say()
    teams.look("red")
    skip(team)
    age(team)
    team.globals["CLOSED_KEPT"] = 1
    teams.say("Another question", who="lin")
    teams.look("red")
    skip(team, "A-2")
    age(team, "A-2")
    teams.look("red")
    assert "A-1" not in team.saved()["items"]
    assert team("user", "forget", "A-1")["result"] == "forgotten"
    teams.world.say("discord", thread, "Please take another look")
    assert look(team)["received"] == 0
