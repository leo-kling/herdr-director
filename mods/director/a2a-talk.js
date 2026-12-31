/*
 * What people outside wrote and what the lead answers, for the A2A page. view is the part that draws: it has the controls and keeps
 * view.a2aEdits, what the user does with each draft, view.a2aImages, what the last look at the images of each draft found, and view.a2aFiles,
 * the files that the user opened. Text from outside is drawn as text: no Markdown, no link, no command.
 */
import { div, image } from "gpui-kit";
import { v_flex } from "gpui-base";
import { readTextFile } from "herdr";
import { plain } from "./chat-model.js";
import { radius } from "./director.js";
import { boxRows, button, createInput, keyText, line, pressable, removeInput, smallButton, spaced, statusIcon, text, textarea, uiIcon } from "./components.js";
import { PARTS, a2aCommand, a2aMessage, fitted, imagesWrong, lastMessage, measures, partsOf, pictureAt, readA2a, sendDraft, service, talkOf, wordsOf } from "./a2a-model.js";
import { ago, dateTime } from "./terms.js";

const AT_FIRST = 20, EXCERPT = 600; // messages at first in a conversation, and letters of a message in a list
const HIGH = 440, LINES = 200, LETTERS = 20000; // the tallest picture in a conversation, and how much of a text file shows
export const REPLY = "a2a-reply-";

// ── What the user does with a draft ──
const edits = view => view.a2aEdits ??= new Map();
const editOf = (view, id) => edits(view).get(id) ?? {};
const change = (view, id, more) => edits(view).set(id, { ...editOf(view, id), ...more });
function drop(view, id) {
  removeInput(view, REPLY + id);
  edits(view).delete(id);
}
const typedIn = (view, id) => editOf(view, id).editing ? view.directorInputs?.get(REPLY + id)?.value() ?? "" : null;
const touched = (view, id) => { const typed = typedIn(view, id); return typed != null && typed !== editOf(view, id).draft.text; };
// The replies changed here and not sent, as [key, words]: see unsavedTexts in main.js.
export const replyTexts = (view, root) => [...view.a2aEdits?.keys() ?? []].filter(id => touched(view, id)).map(id => [root + "\n" + id, typedIn(view, id)]);
export const replyBusy = view => [...view.a2aEdits?.entries() ?? []].some(([id, edit]) => edit.busy || touched(view, id));

function startEdit(view, id, draft, act, cx) {
  const field = createInput(view, REPLY + id, { value: draft.text, placeholder: "Your reply", rows: [3, 14], onChange: () => change(view, id, { error: null }) });
  field.on("submit", (e, cx) => { if (e?.secondary) send(view, id, act, cx); });
  change(view, id, { editing: true, draft, error: null, discarding: null });
  field.focus();
  cx.notify();
}
/* A failed Send can leave another draft. The same words: the user goes on with their edit. Only the end of a long reply that did not
 * leave: that is the draft now, made of their words. */
async function keepWords(view, id, { root }) {
  const edit = editOf(view, id), now = edit.editing && (await readA2a(root))?.items.get(id), typed = typedIn(view, id);
  if (!now?.draft) return;
  if (now.draft.text === edit.draft.text) change(view, id, { draft: now.draft });
  else if (typed !== now.draft.text && typed.trim().endsWith(now.draft.text.trim())) drop(view, id);
}
// The images of a draft as the last look found them: null while nobody looked at these very ones. Nothing leaves before that.
const imagesOf = (view, id, draft) => { const seen = view.a2aImages?.get(id); return seen?.revision === draft.revision ? seen : null; };
const mayLeave = (view, id, draft) => { const seen = draft.images.length ? imagesOf(view, id, draft) : { rows: [] }; return Boolean(seen?.rows) && !imagesWrong(seen.rows); };
/* act: { root, room, enlarge(pictures, at, cx), opened(cx), gone(), done(cx), sent(id, cx), held }. room: how wide a picture can be. enlarge shows one of them whole.
 * opened: a file is here now. done reads what was saved. held: why no reply leaves now, in the place of Send. */
function run(view, id, word, act, cx, work) {
  if (editOf(view, id).busy) return;
  change(view, id, { busy: word, error: null });
  cx.notify();
  cx.spawn(async cx => {
    try {
      await work();
      await act.done(cx); // the draft leaves the screen with its buttons, never before
      drop(view, id);
      if (word === "send") act.sent(id, cx);
    } catch (e) {
      await keepWords(view, id, act);
      change(view, id, { busy: null, discarding: null, error: a2aMessage(e) });
    }
    cx.notify();
  });
}
function send(view, id, act, cx, shown = editOf(view, id).draft) {
  const text = typedIn(view, id) ?? shown.text;
  if (act.held || !mayLeave(view, id, shown) || !text.trim() || partsOf(act.provider, text) > PARTS) return;
  run(view, id, "send", act, cx, () => sendDraft(act.root, id, { draft: shown, text, again: act.unsure, gone: act.gone }));
}
// Escape in the field: the words stay, and the keys go back to the page. True when it was one of these fields.
export const leaveReply = (view, keys) => Boolean(view.directorTyping?.startsWith(REPLY)) && (keys?.focus(), true);

// ── A file that came with a message ──
// Nothing is downloaded before this click. The command says why it refuses one. A second click hides it, and the next one shows it again.
export function openFile(view, id, file, act, cx) {
  const files = view.a2aFiles ??= new Map(), key = id + " " + file.ref, was = files.get(key);
  if (was?.busy) return;
  if (was?.src || was?.text != null) { files.set(key, { ...was, open: !was.open }); cx.notify(); return; }
  files.set(key, { busy: true });
  cx.notify();
  cx.spawn(async cx => {
    let now;
    try {
      const out = await a2aCommand(act.root, ["file", id, file.ref], { timeout: 90000 }), src = pictureAt(act.root, out.path), words = src ? null : await readTextFile(out.path);
      if (!src && words == null) throw new Error("This file is not on this computer any more. Open it again.");
      now = src ? { src, path: out.path, width: out.width, height: out.height, size: out.size } : { path: out.path, text: plain(words) };
    } catch (e) { now = { error: a2aMessage(e) }; }
    if (act.gone()) return;
    files.set(key, { ...now, open: !now.error });
    if (now.path) act.opened(cx); // it can be deleted while it shows
    cx.notify();
  });
}

// ── Drawing ──
/* A picture, never larger than it is, and one click from its whole size. pictures: those it is shown with, { name, src, width, height, size }. named: its name
 * and its size are not said beside it already. */
function picture(t, view, id, pictures, at, act, named = true) {
  const { name, src, width, height } = pictures[at], { w, h, of, part } = fitted(pictures[at], act.room, HIGH), size = measures(pictures[at]);
  const about = [named && name, named && size, part && "Only its start shows here. Click it to see the rest"].filter(Boolean).join(" · ");
  return v_flex().w_full().min_w(0).gap(4)
    .child(pressable(t, view, div().id(id).flex_none().w(w + 2).h(h + 2).overflow_hidden().rounded(radius.mark).border_1().border_color(t.divider).bg(t.tile)
      .child(image(src).flex_none().w(of).h(Math.max(1, Math.round(of * height / width)))), id, (_, cx) => act.enlarge(pictures, at, cx), `${name}, ${size}. See it whole`))
    .when(about, el => el.child(text(t, about, "small", t.muted).min_w(0).whitespace_normal()));
}
// The start of a text file, as plain letters.
function textFile(t, value) {
  const all = value.slice(0, LETTERS).split("\n"), some = all.slice(0, LINES), cut = value.length > LETTERS || all.length > LINES;
  return v_flex().w_full().min_w(0).p(8).rounded(radius.mark).bg(t.tile).children(some.map(part => part.trim() ? text(t, part, "small", t.text).font_family(t.type.data).min_w(0).max_w("100%").whitespace_normal() : div().flex_none().h(10)))
    .when(cut, el => el.child(text(t, "Only the start of this file shows here.", "small", t.muted).pt(6)));
}
const KINDS = { picture: "Picture", text: "Text", other: "File" };
// One line for a file: what it is, then the button that downloads it. What the command answers goes under it.
function fileRow(t, view, id, file, act) {
  const { ref, name, what } = file, now = view.a2aFiles?.get(id + " " + ref) ?? {}, key = `a2a-file-${id}-${ref}`, label = what === "picture" ? "Show" : "Open", about = [KINDS[what], measures(file)].filter(Boolean).join(" · ");
  return v_flex().w_full().min_w(0).gap(6).child(line(6).w_full().min_h(24).child(uiIcon(t, what === "picture" ? "picture" : "file", 14, t.muted)).child(text(t, name, "small", t.secondary).min_w(0).truncate().tooltip(name))
    .child(text(t, !ref ? "not downloaded" : what === "other" ? `${measures(file) ? measures(file) + " · " : ""}Director does not open this kind` : about, "small", t.muted).flex_none())
    .when(ref && what !== "other", el => el.child(smallButton(t, view, key, now.open ? "Hide" : label, now.busy ? null : (_, cx) => openFile(view, id, file, act, cx), "ghost", null, { loading: Boolean(now.busy) }).accessibility_label(`${now.open ? "Hide" : label} ${name}`))))
    .when(now.error, el => el.child(text(t, now.error, "small", t.danger).role("alert").min_w(0).whitespace_normal()))
    .when(now.open && now.src, el => el.child(picture(t, view, key + "-whole", [{ ...now, name }], 0, act, false)))
    .when(now.open && now.text != null, el => el.child(textFile(t, now.text)));
}
// What somebody else wrote and that came inside a message. It is set apart: the author of the message did not say it.
const inside = (t, view, id, icon, title, { text: said, files }, act) => v_flex().w_full().min_w(0).gap(4).pl(10).border_l_2().border_color(t.divider)
  .child(line(6).child(uiIcon(t, icon, 12, t.muted)).child(text(t, title, "small", t.muted).min_w(0).truncate())).when(said.trim(), el => el.child(words(t, said, t.secondary)))
  .children(files.map(file => fileRow(t, view, id, file, act)));
const words = (t, value, color = t.text) => v_flex().w_full().min_w(0).children(value.split("\n").map(part => part.trim()
  ? text(t, part, "body", color).min_w(0).max_w("100%").whitespace_normal() : div().flex_none().h(10)));
const byline = (t, icon, name, tag, at) => line(8).w_full().child(line(0).flex_none().size(16).justify_center().child(icon))
  .child(text(t, name, "control", t.text).font_medium().min_w(0).truncate()).when(tag, el => el.child(text(t, tag, "small", t.muted).flex_none()))
  .child(text(t, ago(at) || "", "small", t.muted).flex_none().tooltip(dateTime(at)));
function bubble(t, view, id, provider, message, act) {
  const { files = [], forward, quote, images } = message;
  return v_flex().w_full().flex_none().gap(6).p(12).rounded(radius.card).border_1().border_color(t.divider).when(message.own, el => el.bg(t.tile).border_color(t.tile))
    .child(byline(t, uiIcon(t, message.own ? "lead" : provider ?? "a2a", 16, t.secondary), message.own ? "Your lead" : message.name, message.own ? message.ask ? `Sent, asks ${message.ask}` : "Sent" : message.bot && "Bot", message.at))
    .when(quote?.files.length > 0, el => el.child(inside(t, view, id, "reply", `In answer to ${quote.name}`, quote, act)))
    .children(message.text.trim() ? [words(t, message.text)] : files.length || forward ? [] : [text(t, "This message has no text.", "control", t.muted)])
    .children(files.map(file => fileRow(t, view, id, file, act)))
    .when(forward, el => el.child(inside(t, view, id, "redo", "Forwarded, author unknown", forward, act)))
    .when(images > 0, el => el.child(line(6).child(uiIcon(t, "picture", 14, t.muted)).child(text(t, `Sent with ${imageWords(images)}`, "small", t.muted))));
}

const imageWords = count => count === 1 ? "1 image" : `${count} images`;
// The images of a draft, each large enough to read, before the button that sends them: a list, one for each row of the box.
function draftImages(t, view, id, draft, act) {
  const seen = imagesOf(view, id, draft), rows = seen?.rows;
  if (!rows) return [line(8).child(seen?.error ? statusIcon(t, "error") : statusIcon(t, "working", { label: "Working" })).child(text(t, seen?.error ?? `Opening ${imageWords(draft.images.length)}…`, "small", seen?.error ? t.danger : t.muted).min_w(0).whitespace_normal())];
  const shown = rows.map(row => ({ ...row, src: row.state === "ok" ? pictureAt(act.root, row.path) : null })), pictures = shown.filter(row => row.src), wrong = imagesWrong(rows);
  return [...shown.map((row, i) => row.src ? picture(t, view, `a2a-${id}-image-${i}`, pictures, pictures.indexOf(row), act)
    : line(6).child(statusIcon(t, "warning")).child(text(t, `${row.name} · ${row.state === "missing" ? "missing" : "changed"}`, "small", t.text))),
    wrong && text(t, wrong, "small", t.danger).role("alert").min_w(0).whitespace_normal()].filter(Boolean);
}

/* The reply of the lead that waits for the user: its words, its images, then Send, Edit and Discard. A list of rows, for its images can make it higher
 * than the window. main: its Send is the next thing to do here. */
export function replyBox(t, view, id, item, act, { main = true } = {}) {
  act = { ...act, provider: item.provider, unsure: item.unsure };
  const edit = editOf(view, id), { busy } = edit, { draft } = item, name = "a2a-" + id, typed = typedIn(view, id), now = typed ?? draft.text, parts = partsOf(item.provider, now);
  const count = draft.images.length, ready = mayLeave(view, id, draft), withImages = count ? ` with ${imageWords(count)}` : "";
  if (draft.stale) return [v_flex().w_full().gap(6).child(text(t, draft.stale + (count ? ` Its ${count === 1 ? "image is" : "images are"} deleted.` : ""), "small", t.attention).whitespace_normal()).child(words(t, draft.text, t.secondary))];
  const moved = edit.editing && edit.draft.revision !== draft.revision, on = click => busy ? null : (_, cx) => click(cx);
  const long = parts > PARTS ? `Too long for ${service(item.provider)?.label ?? "this service"}: ${PARTS} messages at most.` : parts > 1 ? `Goes out as ${parts} messages.` : "";
  const head = v_flex().id(name + "-draft").w_full().gap(8)
    .child(line(8).child(uiIcon(t, "note", 16, t.action)).child(text(t, "Your lead's reply", "control", t.text).font_medium()).child(text(t, draft.ask ? `Not sent yet. It mentions ${draft.ask}, the bot of another team` : "Not sent yet", "small", t.secondary).min_w(0).truncate()))
    .child(edit.editing ? textarea(t, view, REPLY + id, { label: "The reply", error: parts > PARTS }) : words(t, draft.text));
  const box = v_flex().w_full().gap(8)
    .when(count > 0 && edit.editing, el => el.child(text(t, count === 1 ? "The image stays with your version." : "The images stay with your version.", "small", t.muted)))
    .when(long, el => el.child(text(t, long, "small", parts > PARTS ? t.danger : t.muted).whitespace_normal()))
    .when(item.unsure, el => el.child(text(t, "The connection was cut while this left. Look at the conversation first: send it again only if it is not there.", "small", t.attention).whitespace_normal()))
    .when(moved, el => el.child(text(t, "This conversation changed meanwhile. Cancel your edit to read it again.", "small", t.attention).whitespace_normal()))
    .when(act.held, el => el.child(text(t, act.held, "small", t.attention).whitespace_normal()))
    .when(edit.error, el => el.child(text(t, edit.error, "small", t.danger).role("alert").whitespace_normal()));
  const rows = end => { const all = [head, ...count ? draftImages(t, view, id, draft, act) : [], end]; return boxRows(t, all.map((el, i) => div().w_full().px(12).pt(i ? 8 : 12).when(i === all.length - 1, el => el.pb(12)).child(el))); };
  if (edit.discarding != null) return rows(box.child(line(8).flex_wrap().child(text(t, "Discard this reply? Nothing is sent.", "control", t.text).min_w(0).whitespace_normal())
    .child(smallButton(t, view, name + "-keep", "Keep", on(cx => { change(view, id, { discarding: null }); cx.notify(); }), "ghost"))
    .child(smallButton(t, view, name + "-drop", "Discard", on(cx => run(view, id, "drop", act, cx, () => a2aCommand(act.root, ["discard", id, `--if-revision=${edit.discarding}`]))), "danger", null, { loading: busy === "drop" }))));
  return rows(box.child(line(8).flex_wrap()
    .when(!act.held, el => el.child(button(t, view, name + "-send", (item.unsure ? "Send again" : edit.editing ? "Send my version" : "Send") + withImages, !ready || !now.trim() || parts > PARTS || moved ? null : on(cx => send(view, id, act, cx, edit.editing ? edit.draft : draft)),
      main ? "primary" : "secondary", null, { loading: busy === "send", tip: `Goes to ${item.channel} on ${service(item.provider)?.label ?? "the service"}${edit.editing ? ` (${keyText("mod-enter")})` : ""}` })))
    .when(edit.editing, el => el.child(button(t, view, name + "-cancel", "Cancel", on(cx => { drop(view, id); cx.notify(); }), "ghost")))
    .when(!edit.editing && !act.held, el => el.child(button(t, view, name + "-edit", "Edit", on(cx => startEdit(view, id, draft, act, cx)), "ghost")))
    .when(!edit.editing, el => el.child(button(t, view, name + "-discard", "Discard", on(cx => { change(view, id, { discarding: draft.revision }); cx.notify(); }), "ghost")))));
}

// The last message of a conversation in a list: its first words. The whole of it is one click away.
export function messageExcerpt(t, item, lines = false) {
  const last = lastMessage(item), said = last ? wordsOf(last) : "", short = [...said].length > EXCERPT ? [...said].slice(0, EXCERPT).join("").trimEnd() + "…" : said;
  return lines ? words(t, short || "This message has no text.", said ? t.secondary : t.muted) : text(t, said.replace(/\s+/g, " ").trim() || "This message has no text.", "small", t.muted).truncate();
}

// A whole conversation, oldest first, then the reply that waits: a list for scrollPage. earlier(cx) shows the messages that are left out at first.
export function talkRows(t, view, id, item, act, { whole, earlier }) {
  const talk = talkOf(item), hidden = whole ? 0 : Math.max(0, talk.length - AT_FIRST);
  const reply = item.draft && (item.state === "draft" || item.draft.stale && item.state === "new") ? replyBox(t, view, id, item, act) : [];
  return [...spaced(8, [hidden > 0 && line(0).child(smallButton(t, view, "a2a-earlier", `Show ${hidden} earlier`, (_, cx) => earlier(cx), "ghost").text_color(t.secondary)),
    ...talk.slice(hidden).map(message => bubble(t, view, id, item.provider, message, act))]), ...reply.length ? [div().flex_none().h(8), ...reply] : []];
}
