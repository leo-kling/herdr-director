// The Read view of the editor: a Markdown file as a page, with its pictures. The text comes from an agent, so it is only
// data here: no HTML, no command, nothing from the network, and a link says where it leads before it opens (editor.js).
// image() draws files of Herdr's folder only, so READER copies the pictures of the page there, under names of its own.
import { button, line, pressable, smallButton, text, uiIcon } from "./components.js";
import { radius, size, type } from "./director.js";
import { measures } from "./a2a-model.js";
import { image, div } from "gpui-kit";
import { v_flex, TextView } from "gpui-base";

export const FOLDER = "data/director/reader"; // in Herdr's folder. Each window has a folder of its own in it, deleted when it closes
const COLUMN = 8; // the width of one column of a list
// More would make the window slow. Measured in Herdr: 10,000 lines are cut in about 0.1 s, and it stops a script after half a second.
export const MAX_PARTS = 400;
export const readable = (words, lines) => words.length <= 200000 && lines <= 10000;

/* READER out own file roots paths → [{ name, width, height, size } | { error }], in the order of paths, on one line of JSON.
 * Only a PNG, JPEG, GIF, WebP or SVG whose real path is in one of the roots is copied. Its content says what it is, never its name. */
export const READER = String.raw`
import hashlib, json, os, re, shutil, stat, struct, sys, time
import xml.etree.ElementTree as ET

BYTES, ALL_BYTES, DOTS, ALL_DOTS = 10_000_000, 40_000_000, 40_000_000, 120_000_000  # DOTS: each image of an animation counts
out, own, file, roots, paths = sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4]), json.loads(sys.argv[5])


class Unknown(Exception):
    pass


def png(b):
    return (*struct.unpack(">II", b[16:24]), 1)


def gif(b):
    width, height, flags = struct.unpack("<HHB", b[6:11])
    at, frames = 13 + (3 << (flags & 7) + 1 if flags & 128 else 0), 0
    while b[at] != 0x3B:
        if b[at] == 0x2C:
            frames += 1
            at += 11 + (3 << (b[at + 9] & 7) + 1 if b[at + 9] & 128 else 0)
        elif b[at] == 0x21:
            at += 2
        else:
            raise Unknown
        while b[at]:
            at += b[at] + 1
        at += 1
    return width, height, frames


def jpg(b):
    at = 2
    while True:
        while b[at] == 0xFF:
            at += 1
        kind, long = b[at], struct.unpack(">H", b[at + 1:at + 3])[0]
        if 0xC0 <= kind <= 0xCF and kind not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", b[at + 4:at + 8])
            return width, height, 1
        if long < 2 or b[at + 1 + long] != 0xFF:
            raise Unknown
        at += 1 + long


def webp(b):
    kind, frames, at = b[12:16], 0, 12
    if kind == b"VP8X":
        while at + 8 <= len(b):
            frames += b[at:at + 4] == b"ANMF"
            at += 8 + (struct.unpack("<I", b[at + 4:at + 8])[0] + 1 & ~1)
        return int.from_bytes(b[24:27], "little") + 1, int.from_bytes(b[27:30], "little") + 1, max(frames, 1)
    if kind == b"VP8L":
        bits = int.from_bytes(b[21:25], "little")
        return (bits & 0x3FFF) + 1, (bits >> 14 & 0x3FFF) + 1, 1
    if kind != b"VP8 ":
        raise Unknown
    width, height = struct.unpack("<HH", b[26:30])
    return width & 0x3FFF, height & 0x3FFF, 1


# A drawing with other files in it, or with entities, is refused: it could read them, or grow without end.
def svg(b):
    words = b.decode("utf-8")
    if len(b) > 2_000_000 or re.search(r"<!ENTITY", words, re.I):
        raise Unknown
    top = ET.fromstring(words)
    local = lambda name: name.rsplit("}", 1)[-1]
    if local(top.tag) != "svg":
        raise Unknown
    for el in top.iter():
        if not isinstance(el.tag, str):
            continue
        links = [value for name, value in el.attrib.items() if local(name) == "href"]
        if local(el.tag) in ("image", "feImage", "script", "foreignObject") or local(el.tag) == "use" and any(value[:1] != "#" for value in links):
            raise Unknown
    unit = {"": 1, "px": 1, "pt": 4 / 3, "pc": 16, "in": 96, "cm": 96 / 2.54, "mm": 96 / 25.4}
    box = [float(n) for n in re.split(r"[\s,]+", top.get("viewBox", "").strip()) if n]
    found = [re.fullmatch(r"\s*(\d*\.?\d+)\s*([a-z]*)\s*", top.get(name, "")) for name in ("width", "height")]
    sides = [float(m[1]) * unit[m[2]] if m and m[2] in unit else None for m in found]
    if len(box) == 4 and box[2] > 0 and box[3] > 0:
        if sides[0] is None and sides[1] is None:
            sides = box[2:]
        elif sides[0] is None:
            sides[0] = sides[1] * box[2] / box[3]
        elif sides[1] is None:
            sides[1] = sides[0] * box[3] / box[2]
    if None in sides:
        raise Unknown
    return round(sides[0]), round(sides[1]), 1


def measure(b):
    if b.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", png(b)
    if b[:6] in (b"GIF87a", b"GIF89a"):
        return "gif", gif(b)
    if b.startswith(b"\xff\xd8\xff"):
        return "jpg", jpg(b)
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "webp", webp(b)
    return "svg", svg(b)


def picture(path):
    global bytes_left, dots_left
    if not path or "\0" in path:
        return {"error": "missing"}
    real = os.path.realpath(os.path.join(os.path.dirname(file), path))
    if not any(real.startswith(root.rstrip("/") + "/") for root in roots):
        return {"error": "outside"}
    try:
        fd = os.open(real, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except (FileNotFoundError, NotADirectoryError):
        return {"error": "missing"}
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            return {"error": "kind"}
        if info.st_size > min(BYTES, bytes_left):
            return {"error": "large"}
        body = f.read(BYTES + 1)
    if len(body) > min(BYTES, bytes_left):
        return {"error": "large"}
    try:
        kind, (width, height, frames) = measure(body)
    except (Unknown, ValueError, IndexError, struct.error, ET.ParseError, RecursionError, OverflowError):
        return {"error": "kind"}
    if width < 1 or height < 1:
        return {"error": "kind"}
    if width * height * frames > min(DOTS, dots_left) or max(width, height) > 16384:
        return {"error": "large"}
    name = hashlib.sha256(body).hexdigest()[:32] + "." + kind
    if name not in kept:
        bytes_left -= len(body)
        dots_left -= width * height * frames
        with open(os.path.join(mine, name), "wb") as f:
            f.write(body)
        kept.add(name)
    return {"name": name, "width": width, "height": height, "size": len(body)}


mine = os.path.join(out, own)
if paths:
    os.makedirs(mine, mode=0o700, exist_ok=True)
for folder in (out, mine):
    if os.path.lexists(folder):
        info = os.lstat(folder)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            sys.exit("Unsafe folder for the pictures")
        os.chmod(folder, 0o700)
# What a window that crashed left. A window that is still open has its folder for less than a day, or draws it from memory.
for name in os.listdir(out) if os.path.isdir(out) else []:
    old = os.path.join(out, name)
    if name != own and re.fullmatch(r"[a-z0-9]{8,40}", name) and time.time() - os.lstat(old).st_mtime > 86400:
        shutil.rmtree(old, ignore_errors=True)
if not paths:
    shutil.rmtree(mine, ignore_errors=True)
    sys.exit(print("[]"))
roots = [os.path.realpath(root) for root in roots]
bytes_left, dots_left, kept, found = ALL_BYTES, ALL_DOTS, set(), []
for path in paths:
    try:
        found.append(picture(path))
    except OSError:
        found.append({"error": "unread"})
for name in os.listdir(mine):
    if name not in kept:
        os.unlink(os.path.join(mine, name))
print(json.dumps(found))
`;
const MOST = 20;
const WRONG = { missing: "This file does not exist.", outside: "This file is outside the project, so it is not shown.", large: "This picture is too large to show here.",
  kind: "Director cannot show this file as a picture.", many: `Only the first ${MOST} pictures of a page are shown.`, unread: "This file cannot be read." };

// What to ask READER for: a path in a link is written with %20 and the like.
export const wanted = pictures => pictures.slice(0, MOST).map(({ path }) => { try { return decodeURIComponent(path); } catch { return path; } }).map(path => path.length > 4000 ? "" : path);
// What it answered, for each picture of the page. A name that is not one of its own is never drawn.
export const found = (own, pictures, answer) => pictures.map((_, i) => i >= MOST ? { error: "many" } : answer?.[i]).map(row => /^[0-9a-f]{32}\.(png|jpg|gif|webp|svg)$/.test(row?.name ?? "") && row.width > 0 && row.height > 0
  ? { src: `${FOLDER}/${own}/${row.name}`, width: row.width, height: row.height, size: row.size } : { error: WRONG[row?.error] ?? WRONG.unread });

const nameOf = asked => asked.alt || asked.path.split("/").pop() || "Picture";

function picture(t, view, id, asked, file, label, room, act) {
  const caption = [label, asked.alt].filter(Boolean).join(": ");
  if (!file) return text(t, `Loading ${nameOf(asked)}…`, "small", t.muted);
  if (file.error) return line(8).w_full().items_start().p(12).rounded(radius.action).bg(t.tile).child(uiIcon(t, "picture", 16, t.muted))
    .child(v_flex().flex_1().min_w(0).gap(2).child(text(t, caption || "Picture", "control", t.text).whitespace_normal())
      .child(text(t, asked.path.slice(0, 300), "small", t.secondary).font_family(t.type.data).whitespace_normal())
      .child(text(t, file.error, "small", t.muted).whitespace_normal()));
  const by = Math.min(1, room / file.width), w = Math.max(1, Math.round(file.width * by)), h = Math.max(1, Math.round(file.height * by)); // never larger than it is
  return v_flex().w_full().min_w(0).gap(4)
    .child(pressable(t, view, div().id(id).flex_none().w(w + 2).h(h + 2).overflow_hidden().rounded(radius.mark).border_1().border_color(t.divider).bg(t.tile)
      .child(image(file.src).flex_none().w(w).h(h)), id, (_, cx) => act.enlarge(asked, file, cx), `${nameOf(asked)}, ${measures(file)}. See it whole`))
    .when(caption, el => el.child(text(t, caption, "small", t.muted).min_w(0).whitespace_normal()));
}

// Herdr draws a code block in the letters of the interface. Here its columns stay aligned, and a click copies it.
function code(t, view, id, part, act) {
  return v_flex().w_full().min_w(0).rounded(radius.action).bg(t.tile)
    .child(line(8).w_full().h(28).pl(12).pr(4).child(text(t, part.lang.slice(0, 40), "small", t.muted).flex_1().min_w(0).truncate())
      .child(smallButton(t, view, id + "-copy", act.copied === id ? "Copied" : "Copy", (_, cx) => act.copy(id, part.text, cx), "ghost")))
    .child(div().id(id).w_full().min_w(0).px(12).pb(12).overflow_x_scrollbar()
      .child(div().flex_none().font_family(t.type.data).text_size(type.control).line_height(1.5).text_color(t.text).whitespace_nowrap().child(part.text || " ")));
}

/* The rows of the page. page: what pageOf made, with files, what found() gave. width: the room for them. act: { enlarge, copy, copied, follow }. */
export const pageRows = (t, view, page, width, act) => page.parts.map((part, i) => {
  const id = `director-read-${i}`, left = Math.min(part.indent * COLUMN, 160);
  const title = i > 0 && part.kind === "text" && /^#{1,3} /.test(part.text); // after a cut, Herdr no longer sets it apart from what is above
  return v_flex().w_full().min_w(0).pl(left).when(title, el => el.pt(12)).child(part.kind === "picture" ? picture(t, view, id, page.pictures[part.at], page.files?.[part.at], part.label, Math.max(80, width - left - 2), act)
    : part.kind === "code" ? code(t, view, id, part, act)
      : TextView.markdown(`${id}-${page.id}`, part.text).raw_html(false).selectable(true).on_link_click((url, cx) => act.follow(url, cx))
        .font_family(t.type.ui).text_size(type.body).line_height(1.6).text_color(t.text));
});

// One picture alone, as large as the window or at its own size.
export function wholePicture(t, view, shown, room, act) {
  const { asked, file, full } = shown, fit = Math.min(1, room.width / file.width, room.height / file.height), by = full ? 1 : fit;
  const w = Math.max(1, Math.round(file.width * by)), h = Math.max(1, Math.round(file.height * by));
  return v_flex().size_full().min_h(0)
    .child(line(8).flex_none().w_full().min_h(size.viewHeader).px(16).border_b_1().border_color(t.divider)
      .child(button(t, view, "director-editor-back", "Back", (_, cx) => act.back(cx), "ghost", uiIcon(t, "back")))
      .child(text(t, nameOf(asked), "control", t.text).min_w(0).truncate()).child(text(t, measures(file), "small", t.muted).flex_none()).child(div().flex_1())
      .when(fit < 1, el => el.child(smallButton(t, view, "director-editor-size", full ? "Fit to window" : "Full size", (_, cx) => act.resize(cx), "secondary"))))
    .child(v_flex().id("director-editor-whole").flex_1().w_full().min_h(0).min_w(0).p(16).overflow_scrollbar().when(w <= room.width, el => el.items_center())
      .child(image(file.src).flex_none().w(w).h(h)));
}
