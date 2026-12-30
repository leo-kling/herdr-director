/*
 * What people outside wrote and what the lead answers, for the A2A page and the page of a ticket. view is the part that draws: it has the
 * controls and keeps view.a2aEdits, what the user does with each draft. Text from outside is drawn as text: no Markdown, no link, no command.
 */
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { radius } from "./director.js";
import { button, createInput, data, keyText, line, removeInput, smallButton, text, textarea, uiIcon } from "./components.js";
import { PARTS, a2aCommand, a2aMessage, lastMessage, partsOf, readA2a, sendDraft, service, talkOf } from "./a2a-model.js";
import { ago, dateTime } from "./terms.js";

const AT_FIRST = 10, EXCERPT = 600; // messages at first in a ticket, and letters of a message on the page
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
// act: { root, gone(), done(cx) }. done reads what was saved.
function run(view, id, word, act, cx, work) {
  if (editOf(view, id).busy) return;
  change(view, id, { busy: word, error: null });
  cx.notify();
  cx.spawn(async cx => {
    try {
      await work();
      await act.done(cx); // the draft leaves the screen with its buttons, never before
      drop(view, id);
    } catch (e) {
      await keepWords(view, id, act);
      change(view, id, { busy: null, discarding: null, error: a2aMessage(e) });
    }
    cx.notify();
  });
}
function send(view, id, act, cx, shown = editOf(view, id).draft) {
  const text = typedIn(view, id) ?? shown.text;
  if (!text.trim() || partsOf(act.provider, text) > PARTS) return;
  run(view, id, "send", act, cx, () => sendDraft(act.root, id, { draft: shown, text, again: act.unsure, gone: act.gone }));
}
// Escape in the field: the words stay, and the keys go back to the page. True when it was one of these fields.
export const leaveReply = (view, keys) => Boolean(view.directorTyping?.startsWith(REPLY)) && (keys?.focus(), true);

// ── Drawing ──
const words = (t, value, color = t.text) => v_flex().w_full().min_w(0).children(value.split("\n").map(part => part.trim()
  ? text(t, part, "body", color).min_w(0).max_w("100%").whitespace_normal() : div().flex_none().h(10)));
const byline = (t, icon, name, tag, at) => line(8).w_full().child(line(0).flex_none().size(16).justify_center().child(icon))
  .child(text(t, name, "control", t.text).font_medium().min_w(0).truncate()).when(tag, el => el.child(text(t, tag, "small", t.muted).flex_none()))
  .child(text(t, ago(at) || "", "small", t.muted).flex_none().tooltip(dateTime(at)));
function bubble(t, provider, message) {
  return v_flex().w_full().flex_none().gap(6).p(12).rounded(radius.card).border_1().border_color(t.divider).when(message.own, el => el.bg(t.tile).border_color(t.tile))
    .child(byline(t, uiIcon(t, message.own ? "lead" : provider ?? "a2a", 16, t.secondary), message.own ? "Your lead" : message.name, message.own ? message.ask ? `Sent, asks ${message.ask}` : "Sent" : message.bot && "Bot", message.at))
    .child(message.text ? words(t, message.text) : text(t, "This message has no text.", "control", t.muted))
    .children((message.files ?? []).map(name => line(4).child(uiIcon(t, "file", 14, t.muted)).child(text(t, `${name} · not downloaded`, "small", t.muted).min_w(0).truncate())));
}

/* The reply of the lead that waits for the user: its words, then Send, Edit and Discard. main: its Send is the next thing to do here. */
export function replyBox(t, view, id, item, act, { main = true } = {}) {
  act = { ...act, provider: item.provider, unsure: item.unsure };
  const edit = editOf(view, id), { busy } = edit, { draft } = item, name = "a2a-" + id, typed = typedIn(view, id), now = typed ?? draft.text, parts = partsOf(item.provider, now);
  if (draft.stale) return v_flex().w_full().gap(6).child(text(t, draft.stale, "small", t.attention).whitespace_normal()).child(words(t, draft.text, t.secondary));
  const moved = edit.editing && edit.draft.revision !== draft.revision, on = click => busy ? null : (_, cx) => click(cx);
  const long = parts > PARTS ? `Too long for ${service(item.provider)?.label ?? "this service"}: ${PARTS} messages at most.` : parts > 1 ? `Goes out as ${parts} messages.` : "";
  const box = v_flex().id(name + "-draft").w_full().flex_none().gap(8).p(12).rounded(radius.card).border_1().border_color(t.divider)
    .child(line(8).child(uiIcon(t, "note", 16, t.action)).child(text(t, "Your lead's reply", "control", t.text).font_medium()).child(text(t, draft.ask ? `Not sent yet. It mentions ${draft.ask}, the bot of another team` : "Not sent yet", "small", t.secondary).min_w(0).truncate()))
    .child(edit.editing ? textarea(t, view, REPLY + id, { label: "The reply", error: parts > PARTS }) : words(t, draft.text))
    .when(long, el => el.child(text(t, long, "small", parts > PARTS ? t.danger : t.muted).whitespace_normal()))
    .when(item.unsure, el => el.child(text(t, "The connection was cut while this left. Look at the conversation first: send it again only if it is not there.", "small", t.attention).whitespace_normal()))
    .when(moved, el => el.child(text(t, "This conversation changed meanwhile. Cancel your edit to read it again.", "small", t.attention).whitespace_normal()))
    .when(edit.error, el => el.child(text(t, edit.error, "small", t.danger).role("alert").whitespace_normal()));
  if (edit.discarding != null) return box.child(line(8).flex_wrap().child(text(t, "Discard this reply? Nothing is sent.", "control", t.text).min_w(0).whitespace_normal())
    .child(smallButton(t, view, name + "-keep", "Keep", on(cx => { change(view, id, { discarding: null }); cx.notify(); }), "ghost"))
    .child(smallButton(t, view, name + "-drop", "Discard", on(cx => run(view, id, "drop", act, cx, () => a2aCommand(act.root, ["discard", id, `--if-revision=${edit.discarding}`]))), "danger", null, { loading: busy === "drop" })));
  return box.child(line(8).flex_wrap()
    .child(button(t, view, name + "-send", item.unsure ? "Send again" : edit.editing ? "Send my version" : "Send", !now.trim() || parts > PARTS || moved ? null : on(cx => send(view, id, act, cx, edit.editing ? edit.draft : draft)),
      main ? "primary" : "secondary", null, { loading: busy === "send", tip: `Goes to ${item.channel} on ${service(item.provider)?.label ?? "the service"}${edit.editing ? ` (${keyText("mod-enter")})` : ""}` }))
    .child(edit.editing ? button(t, view, name + "-cancel", "Cancel", on(cx => { drop(view, id); cx.notify(); }), "ghost") : button(t, view, name + "-edit", "Edit", on(cx => startEdit(view, id, draft, act, cx)), "ghost"))
    .when(!edit.editing, el => el.child(button(t, view, name + "-discard", "Discard", on(cx => { change(view, id, { discarding: draft.revision }); cx.notify(); }), "ghost"))));
}

// A message on the page: who, where, and its first words. The whole of it is on the ticket.
export function messageExcerpt(t, item, lines = false) {
  const last = lastMessage(item), said = last?.text ?? "", short = [...said].length > EXCERPT ? [...said].slice(0, EXCERPT).join("").trimEnd() + "…" : said;
  return lines ? words(t, short || "This message has no text.", said ? t.secondary : t.muted) : text(t, said.replace(/\s+/g, " ").trim() || "This message has no text.", "small", t.muted).truncate();
}

// The conversation on the page of a ticket. a2a: what the ticket says of it. item: null while it is read or when it is not on this computer.
export function ticketTalk(t, view, id, a2a, item, act, { read, main }) {
  const open = a2a.url && smallButton(t, view, "ticket-a2a-open", `Open in ${a2a.label}`, (_, cx) => cx.open_url(a2a.url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: a2a.url }).mr(-6);
  const el = v_flex().id("ticket-a2a").w_full().flex_none().gap(8).pt(16).border_t_1().border_color(t.divider)
    .child(line(8).w_full().child(uiIcon(t, a2a.provider, 16, t.text)).child(text(t, "Conversation", "control", t.text).font_medium().role("heading"))
      .child(data(t, a2a.channel, 12).text_color(t.muted).min_w(0).truncate().flex_1()).when(open, el => el.child(open)))
    .child(text(t, a2a.work ? "Somebody here may ask for changes to the project. You chose who on the A2A page." : `From outside. Your lead may only answer ${a2a.author}, not change the project.`, "small", t.muted).whitespace_normal());
  if (!item) return el.child(text(t, read ? "The messages stay on the computer that received them." : "Loading the messages…", "control", t.muted).whitespace_normal());
  const talk = talkOf(item), hidden = view.current?.wholeTalk ? 0 : Math.max(0, talk.length - AT_FIRST);
  return el.when(hidden, el => el.child(line(0).child(smallButton(t, view, "ticket-a2a-earlier", `Show ${hidden} earlier`, (_, cx) => { view.current.wholeTalk = true; cx.notify(); }, "ghost").text_color(t.secondary))))
    .children(talk.slice(hidden).map(message => bubble(t, item.provider, message)))
    .when(item.draft && (item.state === "draft" || item.draft.stale && item.state === "new"), el => el.child(replyBox(t, view, id, item, act, { main })));
}
