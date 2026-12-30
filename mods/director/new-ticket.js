// A new ticket: a dialog over the page, or the whole side panel. view is the TicketsPart. view.draft is what is being written:
// { values, more, taken, error, saving }. What was typed is kept for the project until it is created or discarded, the newest first.
// taken is the kept one that is being written again.
import { div } from "gpui-kit";
import { appHome, exec, readTextFile, writeTextFile } from "herdr";
import { createHash } from "crypto";
import { v_flex } from "gpui-base";
import { radius, size } from "./director.js";
import { button, createInput, escapeMenus, iconButton, keyText, line, menu, removeInput, smallButton, text, textarea, toggle, typedSince, uiIcon } from "./components.js";
import { commentError, message, needsReason, saveTicket, writtenSince } from "./ticket-model.js";
import { PROPERTY_LABEL, keysOf, propertyMenu } from "./ticket-actions.js";
import { MENU_WIDTH, propertyValue } from "./ticket-page.js";

const NEW_TITLE = "ticket-new-title", NEW_DETAIL = "ticket-new-detail", SET_NEW = "ticket-new-", MORE_NEW = "ticket-new-more";
const START = { status: "backlog", priority: null, assignee: "dev", member: null, labels: [], estimate_min: null, kind: "change", depends_on: [] };
const HINT = { priority: "Priority", labels: "Labels", estimate: "Estimate" };
// By project, for every view: Herdr gives each dialog a localStorage of its own. The file, in a private folder, is for the next start.
const drafts = new Map();
function keptOn(view) {
  if (!drafts.has(view.root)) drafts.set(view.root, { list: [], path: `${appHome()}/data/director/drafts/tickets-${createHash("sha256").update(view.root).digest("hex")}` });
  return drafts.get(view.root);
}
const sameDraft = (a, b) => a.title === b?.title && a.detail === b.detail;
// text: what the file holds, undefined until it was read.
async function readKept(kept) {
  const text = kept.text === undefined ? await readTextFile(kept.path) : null;
  if (kept.text !== undefined) return;
  kept.text = text;
  let list = [];
  try { list = JSON.parse(text ?? "[]"); } catch {}
  if (Array.isArray(list)) kept.list.push(...list.filter(draft => typeof draft?.title === "string" && !kept.list.some(other => sameDraft(draft, other))));
}
// A view can close on its write, and nothing after an await runs there any more: what the file will hold is noted at once.
async function writeKept(kept, again = true) {
  try {
    if (kept.text === undefined) await readKept(kept);
    const text = JSON.stringify(kept.list), before = kept.text;
    if (text === (before ?? "[]")) return;
    kept.text = text;
    await writeTextFile(kept.path, text, before);
  } catch {
    if (kept.text !== undefined) kept.text = await readTextFile(kept.path).catch(() => null);
    if (again) await writeKept(kept, false);
  }
}
function swapKept(view, old, ...added) {
  const kept = keptOn(view), at = kept.list.findIndex(draft => sameDraft(draft, old));
  kept.list = [...added, ...kept.list.filter((_, i) => i !== at)];
  writeKept(kept);
}
// Kept by a version before the file, in this view only.
function takeOld(view) {
  const key = "director.tickets.draft." + view.root, old = [];
  try { for (let kept = JSON.parse(localStorage.getItem(key)); typeof kept?.title === "string"; kept = kept.older) if (kept.title || kept.detail) old.push(kept); } catch {}
  if (old.length) { swapKept(view, null, ...old); localStorage.setItem(key, "null"); }
}
const offerOf = view => keptOn(view).list.find(kept => !sameDraft(kept, view.draft.taken));
const typed = view => ({ title: view.directorInputs.get(NEW_TITLE).value(), detail: view.directorInputs.get(NEW_DETAIL).value() });
export const draftText = view => (typed(view).title + typed(view).detail).trim();
export const draftDirty = view => Boolean(view.draft && draftText(view));

// preset: values to start with, such as { status: "todo" }.
export function openDraft(view, cx, preset = {}) {
  if (view.draft || view.error) return;
  view.draft = { values: { ...START, ...preset }, more: false };
  if (view.draft.values.priority === "now" && view.draft.values.status === "backlog") view.draft.values.status = "todo";
  takeOld(view);
  exec("mkdir", ["-p", "-m", "700", `${appHome()}/data/director/drafts`]).catch(() => {});
  cx.spawn(async cx => { await readKept(keptOn(view)).catch(() => {}); checkOffer(view); cx.notify(); });
  createInput(view, NEW_TITLE, { placeholder: "Title", rows: [1, 4], onChange: () => { view.draft.error = null; } }).on("submit", (_, cx) => createTicket(view, cx));
  createInput(view, NEW_DETAIL, { placeholder: "What to do, and how you will know it is done", rows: [4, 12] }).on("submit", (e, cx) => { if (e?.secondary) createTicket(view, cx); });
  view.directorInputs.get(NEW_TITLE).focus();
  cx.notify();
}
export function closeDraft(view, cx) {
  if (!view.draft || view.draft.saving) return;
  keepDraft(view);
  endDraft(view, cx);
}
// The view closes with the dialog still open, such as on Herdr's own Esc.
export const keepDraft = view => { if (draftDirty(view)) swapKept(view, view.draft.taken, { ...typed(view), values: view.draft.values, ...(view.draft.saving && { sent: view.draft.saving, sentDetail: view.draft.sentDetail }) }); };
const oneLine = title => title.replace(/\s+/g, " ").trim();
// Sent as its page closed, the answer never came: it is not offered once the Board has it.
export function checkOffer(view) {
  const offer = view.draft && offerOf(view);
  if (offer?.sent && view.file?.some(ticket => ticket.created_by === "user" && ticket.title === oneLine(offer.title) && writtenSince(ticket.created_at, offer.sent))) {
    const left = typedSince(offer.detail ?? "", offer.sentDetail ?? offer.detail ?? "");
    if (left.trim()) swapKept(view, offer, { title: "", detail: left, values: offer.values });
    else swapKept(view, offer);
  }
}
// id: the ticket that was created, if one was.
function endDraft(view, cx, id) {
  view.draft = null;
  for (const id of [NEW_TITLE, NEW_DETAIL]) removeInput(view, id);
  keysOf(view)?.focus();
  view.onDraftEnd?.(id);
  cx.notify();
}
function takeKept(view, cx) {
  const offer = offerOf(view);
  // What is already typed changes places with it.
  keepDraft(view);
  Object.assign(view.draft, { taken: offer, values: { ...START, ...offer.values } });
  view.directorInputs.get(NEW_TITLE).set_value(offer.title);
  view.directorInputs.get(NEW_DETAIL).set_value(offer.detail || "");
  view.directorInputs.get(NEW_TITLE).focus();
  cx.notify();
}
function dropKept(view, cx) {
  swapKept(view, offerOf(view));
  view.directorInputs.get(NEW_TITLE).focus();
  cx.notify();
}
function setValues(view, patch, cx) {
  const { values } = view.draft, next = typeof patch === "function" ? patch(values) : patch;
  Object.assign(values, next);
  // Only a ticket that can start now can be forced now.
  if (next.priority === "now" && ["backlog", "blocked", "done", "canceled"].includes(values.status)) values.status = "todo";
  if (next.status && next.status !== "todo" && next.status !== "doing" && next.status !== "review" && values.priority === "now") values.priority = null;
  view.draft.error = null;
  cx.notify();
}
// A status that needs a reason takes it from the description, which is posted as its first comment.
export function draftError(view) {
  const { title, detail } = typed(view), { status } = view.draft.values;
  if (!title.trim()) return "Write a title first";
  if (!needsReason(status)) return null;
  return detail.trim() ? commentError(detail, null, status) : `Say why it is ${status} in the description`;
}
function createTicket(view, cx) {
  const { draft } = view;
  if (!draft || draft.saving || view.error) return;
  const error = draftError(view), { title, detail } = typed(view);
  if (error) { draft.error = error; cx.notify(); return; }
  const { priority, labels, estimate_min, depends_on, member, kind, ...rest } = draft.values;
  const changes = { ...rest, title: oneLine(title), detail: detail.trimEnd(), ...(kind !== "change" && { kind }), ...(priority && { priority }), ...(labels?.length && { labels }), ...(estimate_min && { estimate_min }),
    ...(depends_on?.length && { depends_on }), ...(member && { member }), ...(needsReason(rest.status) && { comment: detail.trim() }) };
  Object.assign(draft, { saving: Date.now(), sentDetail: detail });
  cx.notify();
  cx.spawn(async cx => {
    try {
      await saveTicket(view.root, null, changes, null, { onSaved: out => { view.created = out.id; } });
      swapKept(view, draft.taken);
      Object.assign(draft, { saving: false, taken: null });
      if (view.draft === draft) {
        // The start of the next one can be typed already.
        for (const [id, sent] of [[NEW_TITLE, title], [NEW_DETAIL, detail]]) view.directorInputs.get(id).set_value(typedSince(view.directorInputs.get(id).value(), sent));
        if (draft.more) view.directorInputs.get(NEW_TITLE).focus();
        else { keepDraft(view); endDraft(view, cx, view.created); }
      }
    } catch (e) { Object.assign(draft, { saving: false, error: message(e) }); }
    view.refresh(cx);
    cx.notify();
  });
}
export const draftKeys = view => ({ escape: cx => closeDraft(view, cx), "mod-enter": cx => createTicket(view, cx) });

function pick(t, view, name) {
  const { values } = view.draft, { icon, value, words } = propertyValue(t, view, name, values), id = SET_NEW + name, list = Array.isArray(value), said = words || (list ? "" : value);
  return menu(t, view, id, { ...propertyMenu(view, name, () => [values], (patch, cx) => setValues(view, patch, cx)), label: PROPERTY_LABEL[name], width: MENU_WIDTH[name] ?? 240, trigger: (click, open) => smallButton(t, view, id, "", click, "secondary").max_w("100%")
    .accessibility_label(`${PROPERTY_LABEL[name]}: ${said || "none"}`).tooltip(PROPERTY_LABEL[name]).when(open, el => el.bg(t.selected)).when(icon, el => el.child(typeof icon === "string" ? uiIcon(t, icon, 14, t.muted) : icon))
    .child(list ? line(8).min_w(0).children(value) : text(t, value || HINT[name] || PROPERTY_LABEL[name], "control", value ? t.text : t.secondary).font_normal().truncate()) });
}
// Kind and dependencies are rare: they show once set.
function moreMenu(t, view) {
  const { values } = view.draft, rest = ["kind", "depends"].filter(name => !shownMore(values, name));
  return !rest.length ? null : menu(t, view, MORE_NEW, { label: "More properties", search: false, width: 240, trigger: (click, open) => iconButton(t, view, MORE_NEW, uiIcon(t, "more"), "More properties", click, { small: true, active: open }),
    items: () => rest.map(name => ({ id: name, label: PROPERTY_LABEL[name], icon: { kind: "file", depends: "link" }[name], items: () => propertyMenu(view, name, () => [values]).items().map(item => ({ ...item, run: cx => setValues(view, item.patch, cx) })) })) });
}
const shownMore = (values, name) => name === "kind" ? values.kind === "investigation" : values.depends_on.length > 0;

// back: the words of the button that leaves it in the side panel. Without it, it is the dialog.
export function draftForm(t, view, { back, project } = {}) {
  const { draft } = view, { values, saving } = draft, offer = offerOf(view), blocked = draftError(view), pad = back ? 12 : 16, error = draft.error || view.error;
  const create = button(t, view, "ticket-new-create", "Create", blocked || view.error ? null : (_, cx) => createTicket(view, cx), "primary", null, { loading: Boolean(saving), tip: blocked || `Create (${keyText("mod-enter")})` });
  const field = (id, label, step) => textarea(t, view, id, { label, step, bare: true });
  const head = line(6).flex_none().w_full().h(back ? size.paneHeader : size.viewHeader).pl(back ? 8 : pad).pr(8)
    .when(back, el => el.border_b_1().border_color(t.divider).child(iconButton(t, view, "ticket-new-back", uiIcon(t, "back"), `Back to ${back} (Esc)`, (_, cx) => closeDraft(view, cx))))
    .when(!back && project, el => el.child(text(t, project, "control", t.secondary).min_w(0).truncate()).child(uiIcon(t, "chevron-right", 12, t.muted)))
    .child(text(t, "New ticket", "control", t.text).font_medium().role("heading")).child(div().flex_1())
    .when(!back, el => el.child(iconButton(t, view, "ticket-new-close", uiIcon(t, "close"), "Close (Esc). What you typed is kept.", (_, cx) => closeDraft(view, cx))));
  const form = v_flex().id("ticket-new-form").w_full().min_h(0).child(head)
    .when(offer, el => el.child(line(8).id("ticket-new-kept").flex_none().mx(pad).mt(back ? 12 : 0).mb(8).min_h(36).pl(12).pr(6).rounded(radius.card).bg(t.tile).child(uiIcon(t, "note", 14, t.muted))
      .child(text(t, `Not created yet: ${offer.title || offer.detail}`, "control", t.secondary).flex_1().min_w(0).truncate())
      .child(smallButton(t, view, "ticket-new-continue", "Continue", (_, cx) => takeKept(view, cx))).child(smallButton(t, view, "ticket-new-discard", "Discard", (_, cx) => dropKept(view, cx), "ghost"))))
    .child(v_flex().id("ticket-new-words").flex_1().min_h(0).px(pad).pt(back ? 12 : 4).gap(8).child(field(NEW_TITLE, "Title", "section").font_medium()).child(field(NEW_DETAIL, "Description", "body").min_h(88).items_start()))
    .child(line(6).flex_none().flex_wrap().px(pad).py(12).children(["status", "priority", "owner", "labels", "estimate", ...["kind", "depends"].filter(name => shownMore(values, name))].map(name => pick(t, view, name))).children([moreMenu(t, view)].filter(Boolean)))
    .child(line(12).flex_none().px(pad).py(12).border_t_1().border_color(t.divider)
      .child(text(t, error || (values.status === "backlog" ? "Your lead is not told about the backlog" : values.assignee === "user" ? "" : "Your lead is told"), "small", error ? t.danger : t.muted).flex_1().min_w(0).whitespace_normal().when(error, el => el.role("alert")))
      .child(toggle(t, "ticket-new-again", "Create more", draft.more, (on, cx) => { draft.more = on; cx.notify(); })).child(create));
  return escapeMenus(form, [view]);
}
export function draftDialog(t, view, { height = 600, project }) {
  return line(0).id("ticket-new").absolute().inset_0().justify_center().items_start().pt(Math.round(height * 0.12)).px(16).bg(t.scrim ?? "#00000080")
    .on_mouse_down("left", (_, cx) => { cx.stop_propagation(); closeDraft(view, cx); })
    .child(v_flex().w(640).max_w("100%").max_h(Math.round(height * 0.8)).rounded(radius.dialog).bg(t.raised).border_1().border_color(t.stroke).shadow_lg().overflow_hidden().role("dialog").accessibility_label("New ticket")
      .on_mouse_down("left", (_, cx) => cx.stop_propagation()).child(draftForm(t, view, { project })));
}
