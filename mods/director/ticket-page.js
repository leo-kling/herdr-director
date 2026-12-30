// The open ticket: a page in place of the Board, a sheet over it (peek), or the side panel. view is the TicketsPart. view.current is
// the ticket on screen: { id, peek, order, full, editing, seen, earlier, error }. Everything is saved one property at a time.
import { div } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import { size } from "./director.js";
import { avatar, button, closePopover, createInput, crumbs, engineIcon, iconButton, input, keyText, labelDot, line, menu, openPopover, own, popover, popoverOpen, pressable, priorityIcon, propertyRow, removeInput, smallButton, statusIcon, text, textarea, typedSince, uiIcon } from "./components.js";
import { teammate } from "./team.js";
import { viewHeader } from "./shell.js";
import { OWNERS, PRIORITY_LABEL, STATUS_LABEL, blockedReason, changeTickets, ciBadge, ciLink, closed, commentError, estimateWords, fieldLabel, investigationReview, isLate, leftWords, message, reasonText, reportActions, savingKeys, shownTicket, stepWords, ticketCommand, ticketDev, ticketProgress, ticketQueue, writtenSince } from "./ticket-model.js";
import { PROPERTY_KEY, PROPERTY_LABEL, SET, MORE, countWords, keysOf, ownerIcon, propertyMenu, reasonPopover, requestChange, ticketActions } from "./ticket-actions.js";
import { a2aOf, readA2a } from "./a2a-model.js";
import { leaveReply, replyBusy, replyTexts, ticketTalk } from "./a2a-talk.js";
import { openOutside, outsideIcon, outsideOf, outsideTip, requestFacts } from "./ticket-request.js";
import { ownerKey } from "./ticket-filters.js";
import { boardOrder, boardStrips, ticketNotes } from "./ticket-board.js";
import { ago, dateTime, duration } from "./terms.js";

const TITLE_ID = "ticket-title", DETAIL_ID = "ticket-detail", COMMENT = "ticket-comment", CI = "ticket-ci", CI_SHA = "ticket-ci-sha", CI_PR = "ticket-ci-pr";
const FIELD = { title: TITLE_ID, detail: DETAIL_ID };
const AT_FIRST = 20, SAME_MS = 5 * 60 * 1000; // lines of activity at first, and how close two changes of one property are one
const TWO_COLUMNS = 900;

// ── Opening and leaving ──
export function openPage(view, id, cx, { peek = false, comment = false } = {}) {
  if (!/^T-\d+$/.test(id)) return;
  commitEdit(view, cx);
  const same = view.current?.id === id, order = view.current && !view.current.peek ? view.current.order : view.layout === "board" ? boardOrder(view) : [];
  view.drag = view.move = null;
  view.reportAction = same ? view.reportAction : null;
  // The same object for the same ticket: a read on its way fills it.
  view.current = Object.assign(same ? view.current : {}, { id, peek, order: order.includes(id) ? [...order] : [] });
  if (!same) {
    if (popoverOpen(view) === CI) closePopover(view, cx);
    view.pageScroll ??= own(view, ScrollHandle.new());
    view.pageScroll.scroll_to_item(0);
    // What was typed is kept for each ticket until it is sent. Another view may have left words since.
    if (!worded(view.kept?.get(id))) view.kept?.delete(id);
    const kept = keptOf(view, id), field = createInput(view, COMMENT, { value: kept.comment || "", placeholder: "Write a comment…", rows: [1, 8], onChange: words => { kept.comment = words; } });
    field.on("submit", (e, cx) => { if (e?.secondary) postComment(view, cx); });
    readCurrent(view, cx);
  }
  if (view.list?.place(id) && view.list.cursor !== id) view.list.focus(id, cx, { ring: false });
  if (comment) view.directorInputs.get(COMMENT).focus();
  else if (!peek) keysOf(view)?.focus();
  cx.notify();
}
export function closePage(view, cx) {
  if (!view.current) return;
  commitEdit(view, cx);
  if (popoverOpen(view) === CI) closePopover(view, cx); // its fields go now
  view.current = view.reportAction = null;
  for (const id of [TITLE_ID, DETAIL_ID, COMMENT, CI_SHA, CI_PR]) removeInput(view, id);
  keysOf(view)?.focus();
  cx.notify();
}
// The texts of a view that closed, by project and ticket, until another view opens that ticket.
const leftTexts = new Map(), leftKey = (view, id) => view.root + "\n" + id;
const worded = kept => Boolean(kept?.comment || Object.keys(kept?.unsaved ?? {}).length);
function keptOf(view, id) {
  view.kept ??= new Map();
  if (!view.kept.has(id)) {
    view.kept.set(id, leftTexts.get(leftKey(view, id)) ?? { unsaved: {} });
    leftTexts.delete(leftKey(view, id));
  }
  return view.kept.get(id);
}
// The view closes: a command started now would lose its answer, so an open edit is offered again instead of saved.
export function leaveTexts(view) {
  const { current } = view, key = current?.editing;
  if (key) {
    const typed = view.directorInputs.get(FIELD[key]).value();
    if (typed.trim() && typed !== (current.seen[key] ?? "")) keptOf(view, current.id).unsaved[key] = typed;
  }
  for (const [id, kept] of view.kept ?? []) if (worded(kept)) {
    const key = leftKey(view, id), other = leftTexts.get(key); // from another view of the ticket
    leftTexts.set(key, other ? { ...other, ...kept, comment: [other.comment, kept.comment].filter(Boolean).join("\n\n"), unsaved: { ...other.unsaved, ...kept.unsaved } } : kept);
  }
}
// The comments and the edits not saved: in closed views, then in this one, where the open edit is still in its field.
const keptText = ({ comment, unsaved }) => [comment, ...Object.values(unsaved)].join("");
export const leftTicketTexts = () => [...leftTexts].map(([key, kept]) => [key, keptText(kept)]);
export function pageTexts(view) {
  const { current } = view, key = current?.editing, typed = key ? view.directorInputs.get(FIELD[key]).value() : "";
  return [...[...view.kept ?? []].map(([id, kept]) => [leftKey(view, id), keptText(kept)]),
    ...(key && typed !== (current.seen[key] ?? "") ? [[leftKey(view, current.id), typed]] : []), ...replyTexts(view, view.root)];
}
function stepPage(view, by, cx) {
  const { order, id } = view.current, next = order[order.indexOf(id) + by];
  if (order.includes(id) && next) openPage(view, next, cx);
}
// The board has no history and leaves out old closed tickets. The page reads the whole ticket when it opens and after every change.
export function readCurrent(view, cx) {
  const { current } = view;
  if (!current) return;
  if (current.reading) { current.again = true; return; }
  current.reading = true;
  cx.spawn(async cx => {
    try {
      const full = await view.readTicket(current.id);
      Object.assign(current, { full, error: null });
      if (!view.byId?.get(full.id)?.created_at) view.byId?.set(full.id, full);
      if (full.a2a) await followTalk(view);
      const { unsaved, sent } = keptOf(view, current.id);
      // Sent as its page closed: the answer never came.
      if (sent && !view.posting?.has(current.id) && full.comments?.some(({ by, at, text }) => by === "user" && text === sent.typed.trim() && writtenSince(at, sent.at))) dropSent(view, current.id);
      for (const key of Object.keys(unsaved)) if ((full[key] ?? "") === unsaved[key]) delete unsaved[key];
    } catch (e) { current.error = message(e); }
    current.reading = false;
    if (view.current !== current) return;
    if (current.again) { current.again = false; readCurrent(view, cx); }
    cx.notify();
  });
}
// The messages of the open ticket, from the private file. True when they changed.
export async function followTalk(view) {
  const talk = await readA2a(view.teamRoot), changed = talk !== view.talk;
  view.talk = talk;
  view.talkRead = true;
  return changed;
}
// The ticket on screen with the changes on their way. null while it is read.
export function currentTicket(view) {
  const { current } = view, known = view.byId?.get(current?.id), base = known?.created_at ? known : current?.full;
  return base ? { ...shownTicket(view, base), history: current.full ? current.full.history ?? [] : null } : null;
}
// Something typed here would be lost if the project changed.
export function pageDirty(view) {
  const { current } = view;
  if (replyBusy(view)) return true;
  if (!current) return false;
  return Boolean(view.directorInputs?.get(COMMENT)?.value().trim())
    || Boolean(current.editing && view.directorInputs.get(FIELD[current.editing]).value() !== (current.seen[current.editing] ?? ""));
}

// ── The keys of the page. Leaving goes one step at a time: the field, then the ticket. ──
export function pageKeys(view) {
  const property = name => cx => { view.openPageMenu(SET + name, cx); };
  return { ...Object.fromEntries(Object.entries(PROPERTY_KEY).map(([name, key]) => [key, property(name)])),
    e: cx => editTicket(view, "title", cx), m: cx => { view.directorInputs.get(COMMENT).focus(); cx.notify(); },
    ...(!view.current.peek && { j: cx => stepPage(view, 1, cx), k: cx => stepPage(view, -1, cx) }),
    "mod-enter": cx => view.current.editing ? commitEdit(view, cx) : postComment(view, cx),
    escape(cx) {
      if (view.current.editing) return cancelEdit(view, cx);
      if (view.directorTyping === COMMENT) return keysOf(view)?.focus();
      if (leaveReply(view, keysOf(view))) return;
      closePage(view, cx);
    } };
}

// ── Title and description: text that turns into a field of the same size ──
export function editTicket(view, key, cx) {
  const ticket = currentTicket(view), { current } = view;
  if (!ticket || view.error || current.editing === key) return;
  commitEdit(view, cx);
  const value = keptOf(view, ticket.id).unsaved[key] ?? ticket[key] ?? "";
  Object.assign(current, { editing: key, seen: ticket });
  const field = createInput(view, FIELD[key], { value, placeholder: key === "title" ? "Title" : "Add a description…", rows: key === "title" ? [1, 5] : [3, 24],
    onBlur: (_, cx) => { if (view.current === current && current.editing === key) commitEdit(view, cx); } });
  // Enter ends a title. In a description it adds a line.
  field.on("submit", (e, cx) => { if (e?.secondary || key === "title") commitEdit(view, cx); });
  field.focus();
  cx.notify();
}
function endEdit(view, key, cx) {
  view.current.editing = null;
  if (view.directorTyping === FIELD[key]) keysOf(view)?.focus();
  cx.notify();
}
function cancelEdit(view, cx) { endEdit(view, view.current.editing, cx); }
export function commitEdit(view, cx) {
  const { current } = view, key = current?.editing;
  if (!key) return;
  const typed = view.directorInputs.get(FIELD[key]).value(), value = key === "title" ? typed.replace(/\s+/g, " ").trim() : typed.trimEnd(), { seen } = current;
  endEdit(view, key, cx);
  if ([value, typed].includes(seen[key] ?? "")) { delete keptOf(view, current.id).unsaved[key]; return; }
  if (!value && key === "title") return view.tell({ text: "A ticket needs a title", failed: true }, cx);
  keptOf(view, current.id).unsaved[key] = value;
  changeTickets(view, [current.id], { [key]: value }, cx, { seen });
}
// A refused text is never lost: the page offers it again.
function unsavedTexts(view, ticket) {
  const { unsaved } = keptOf(view, ticket.id), saving = savingKeys(view, ticket.id);
  return Object.keys(unsaved).filter(key => !saving.has(key) && view.current?.editing !== key && (ticket[key] ?? "") !== unsaved[key]);
}

// The comments of a ticket leave one after the other. One sent meanwhile waits for its turn, as it was then: view.posting has it by ticket.
function postComment(view, cx, id = view.current?.id, typed = id ? keptOf(view, id).comment ?? "" : "") {
  const words = typed.trim(), posting = view.posting ??= new Map();
  if (view.error || !words || commentError(words)) return;
  if (posting.has(id)) { posting.set(id, typed); return; }
  posting.set(id, "");
  keptOf(view, id).sent = { typed, at: Date.now() };
  cx.notify();
  cx.spawn(async cx => {
    let next = "";
    try {
      await ticketCommand(["comment", id, "--root", view.root, "--by", "user", "--json", "--queue", ticketQueue(), "--", words]);
      next = typedSince(posting.get(id), typed);
      dropSent(view, id);
      if (view.current?.id === id) view.current.toEnd = true;
    } catch (e) { view.tell({ text: `Not sent: ${message(e)}`, failed: true }, cx); }
    posting.delete(id);
    postComment(view, cx, id, next);
    view.refresh(cx);
    if (view.current?.id === id) readCurrent(view, cx);
    cx.notify();
  });
}
function dropSent(view, id) {
  const kept = keptOf(view, id);
  kept.comment = typedSince(kept.comment ?? "", kept.sent.typed);
  kept.sent = null;
  if (view.current?.id === id) view.directorInputs.get(COMMENT).set_value(kept.comment);
}

// ── Properties ──
const PROPERTIES = ["status", "priority", "owner", "labels", "estimate", "depends", "kind"];
export const MENU_WIDTH = { depends: 360 }; // it lists titles
const UNSET = { priority: "Set priority", labels: "Add label", estimate: "Set estimate", depends: "Add a ticket" };
const SAVED_AS = { owner: ["assignee", "member"], estimate: ["estimate_min"], depends: ["depends_on"] };
// What a property shows: { icon, value, words }. value can be an element. The new-ticket form draws the same.
export function propertyValue(t, view, name, ticket) {
  if (name === "status") {
    const pct = ticketProgress(ticket);
    return { icon: statusIcon(t, ticket.status, { pct: pct ?? undefined, paused: Boolean(ticket.paused_at) }), value: STATUS_LABEL[ticket.status] + (ticket.paused_at ? " · Paused" : pct != null ? ` · ${pct}%` : "") };
  }
  if (name === "priority") return { icon: priorityIcon(t, ticket.priority ?? "none"), value: ticket.priority && PRIORITY_LABEL[ticket.priority] };
  if (name === "owner") return { icon: ownerIcon(t, ticket, view), value: ticket.assignee === "dev" && ticket.member ? teammate(view.teamRoot, ticket.member)?.name || ticket.member : OWNERS.find(([key]) => key === ownerKey(ticket))?.[1] };
  if (name === "estimate") return { icon: "clock", value: estimateWords(ticket) || null };
  if (name === "kind") return { icon: ticket.kind === "investigation" ? "file" : "branch", value: ticket.kind === "investigation" ? "Investigation" : "Code change" };
  if (name === "depends") return { icon: "link", value: ticket.depends_on?.length ? countWords(ticket.depends_on.length) : null };
  const labels = ticket.labels || [];
  return { icon: labels.length ? null : "label", value: labels.length ? labels.map(label => line(6).flex_none().max_w("100%").child(labelDot(label)).child(text(t, label.name, "control", t.text).truncate())) : null, words: labels.map(label => label.name).join(", ") };
}
function property(t, view, name, ticket, narrow) {
  const { icon, value, words = value } = propertyValue(t, view, name, ticket), id = SET + name, saving = savingKeys(view, ticket.id), off = Boolean(view.error);
  const muted = (SAVED_AS[name] ?? [name]).some(key => saving.has(key)), pair = name === "estimate" && value?.split(/(?<=,) | (?=\/ )/); // a second line starts between the two times, never inside one
  const parts = pair?.length > 1 ? pair.map(part => text(t, part, "control", t.text).font_normal().flex_none()) : Array.isArray(value) && value;
  const shown = parts ? line(pair ? 4 : 10).flex_wrap().children(parts) : value;
  const options = propertyMenu(view, name, () => [ticket], (patch, cx) => requestChange(view, [ticket.id], patch, cx));
  if (!narrow) return propertyRow(t, view, id, { label: PROPERTY_LABEL[name], icon, value: shown, words, ...(off ? { onOpen: null } : options), empty: UNSET[name], keys: PROPERTY_KEY[name], width: MENU_WIDTH[name] ?? 240, anchor: "right" }).when(muted, el => el.opacity(0.5));
  return menu(t, view, id, { ...options, label: PROPERTY_LABEL[name], width: MENU_WIDTH[name] ?? 240, trigger: (click, open) => smallButton(t, view, id, "", off ? null : click, "ghost").px(6).max_w("100%")
    .accessibility_label(`${PROPERTY_LABEL[name]}: ${words || UNSET[name]}`).tooltip(PROPERTY_LABEL[name] + (PROPERTY_KEY[name] ? ` (${PROPERTY_KEY[name].toUpperCase()})` : ""))
    .when(open, el => el.bg(t.selected)).when(muted, el => el.opacity(0.5)).when(icon, el => el.child(typeof icon === "string" ? uiIcon(t, icon, 14, t.muted) : icon))
    .child(parts ? shown : text(t, value || UNSET[name], "control", value ? t.text : t.muted).font_normal().truncate()) });
}
// Other tickets, one per line.
function linkLines(t, view, words, ids, from) {
  if (!ids.length) return null;
  return v_flex().w_full().gap(0).child(text(t, words, "small", t.muted).h(24)).children(ids.map(id => {
    const other = view.byId?.get(id), open = (_, cx) => openPage(view, id, cx), name = `${from}-${id}`;
    return pressable(t, view, line(8).id(name).w_full().h(size.property).px(8).mx(-8).rounded(6).hover(s => s.bg(t.hover)).cursor_pointer().on_click(open)
      .child(other?.status ? statusIcon(t, other.status) : uiIcon(t, "link", 14, t.muted)).child(text(t, id, "small", t.muted).flex_none())
      .child(text(t, other?.title || "Not on this Board", "control", other && closed(other.status) ? t.muted : t.secondary).min_w(0).flex_1().truncate()).tooltip(other?.title || id), name, open, `Open ${id}`);
  }));
}
function links(t, view, ticket) {
  const decisions = (ticket.depends_on || []).filter(id => id.startsWith("T-")), blocks = (view.file ?? []).filter(other => other.depends_on?.includes(ticket.id)).map(other => other.id);
  return [linkLines(t, view, "Needs", decisions, "ticket-waits"), linkLines(t, view, "Needed by", blocks, "ticket-blocks")].filter(Boolean);
}
// Only https opens, and only on a click: the address came with the ticket.
const external = ticket => ticket.external?.key && /^https:\/\/[^\s]+$/.test(ticket.external.url || "") ? ticket.external : null;
const fact = (t, label, value) => line(0).w_full().min_h(size.property).child(text(t, label, "small", t.muted).flex_none().w(88)).child(line(6).flex_1().min_w(0).pl(8).child(value));
// Who works on it now, or who did last.
function devName(t, dev) {
  const engine = dev.terminal?.engine, name = [dev.member?.name, dev.number ? "Dev #" + dev.number : !dev.member && "Dev"].filter(Boolean).join(" · ");
  return line(6).min_w(0).tooltip(dev.tip).when(dev.member || engine, el => el.child(dev.member ? avatar(t, dev.member, 16) : engineIcon(t, engine, 14)))
    .child(text(t, name, "control", dev.terminal ? t.text : t.muted).min_w(0).truncate())
    .child(dev.working ? div().flex_none().size(8).rounded_full().bg(t.working).when(!t.reducedMotion, el => el.loop("opacity", { from: 0.4, to: 1, period: 1200 }))
      : text(t, dev.terminal ? dev.terminal.state || "" : "stopped", "small", t.muted).flex_none());
}
const stepsTip = ticket => Array.isArray(ticket.steps) ? ticket.steps.map((step, i) => `${step?.done_at ? "✓" : i + 1 + "."} ${step?.text}`).join("\n") : "";
function workRows(t, view, ticket, live) {
  const dev = ticketDev(t, ticket, live, view), rows = [], add = (label, value) => rows.push(fact(t, label, value));
  if (dev.terminal || dev.number) add("Dev", devName(t, dev));
  if (ticket.dev) {
    const branch = "director/" + ticket.dev, copy = (_, cx) => { cx.write_to_clipboard(branch); view.tell({ text: `${branch} copied` }, cx); };
    add("Branch", smallButton(t, view, "ticket-branch", "", copy, "ghost").px(6).ml(-6).min_w(0).flex_shrink(1).h("auto").min_h(24)
      .tooltip(`Copy ${branch}`).accessibility_label(`Copy ${branch}`).child(text(t, branch, "small", t.secondary).min_w(0).whitespace_normal()));
  }
  const step = stepWords(ticket), left = leftWords(ticket);
  if (step) add("Step", text(t, step.replace(/^Step /, ""), "control", t.secondary).min_w(0).whitespace_normal().tooltip(stepsTip(ticket) || step));
  if (left) add("Time left", text(t, left.replace(/ left$/, ""), "control", t.secondary).min_w(0).whitespace_normal().tooltip("What 8 of 10 tickets of this size took, then the pace of this one"));
  if (ticket.spent_min) add("Time spent", text(t, duration(ticket.spent_min), "control", isLate(ticket) ? t.attention : t.secondary).tooltip(isLate(ticket) ? "In doing, without pauses. Over its estimate." : "In doing, without pauses"));
  if (ticket.ci || (!closed(ticket.status) && ticket.kind !== "investigation" && ticket.dev)) add("CI", ciTarget(t, view, ticket));
  return rows;
}
// The commit and pull request GitHub is asked about. It can be replaced, not removed.
function ciTarget(t, view, ticket) {
  const row = line(4).flex_wrap().min_w(0).when(ticket.ci, el => el.child(ciBadge(t, ticket, "editor").ml(-6)));
  if (closed(ticket.status)) return row;
  const open = (_, cx) => {
    if (popoverOpen(view) === CI) return closePopover(view, cx);
    createInput(view, CI_SHA, { value: ticket.ci?.revision ?? "", placeholder: "Full pushed commit SHA", onSubmit: (_, cx) => save(cx) });
    createInput(view, CI_PR, { value: ticket.ci?.pr ?? "", placeholder: "GitHub PR URL (optional)", onSubmit: (_, cx) => save(cx) });
    openPopover(view, CI, cx, { back: keysOf(view)?.handle });
    view.directorInputs.get(CI_SHA).focus();
  };
  const save = cx => {
    const revision = view.directorInputs.get(CI_SHA).value().trim(), pr = view.directorInputs.get(CI_PR).value().trim();
    if (!revision || view.error) return; // what was typed stays while the tickets cannot be read
    closePopover(view, cx);
    changeTickets(view, [ticket.id], { ci: { revision, pr } }, cx);
  };
  return row.child(popover(t, view, CI, { label: "CI target", width: 320, anchor: "right", trigger: () => smallButton(t, view, CI, ticket.ci ? "Change" : "Set a commit", view.error ? null : open, "ghost").px(6).ml(ticket.ci ? 0 : -6).font_normal().text_color(t.muted),
    content(close) {
      const empty = !view.directorInputs.get(CI_SHA).value().trim();
      return v_flex().w_full().gap(8).child(text(t, "Follow GitHub CI", "control", t.text).font_medium())
        .child(input(t, view, CI_SHA, { label: "Commit", mono: true })).child(input(t, view, CI_PR, { label: "Pull request" }))
        .child(text(t, "Turn on Follow GitHub CI in Settings → Automation. A target can be replaced, not removed.", "small", t.muted).whitespace_normal())
        .child(line(8).justify_end().child(button(t, view, CI + "-cancel", "Cancel", (_, cx) => close(cx), "ghost")).child(button(t, view, CI + "-save", "Save", empty ? null : (_, cx) => save(cx), "primary")));
    } }));
}
const externalRow = (t, view, ticket) => {
  const link = external(ticket);
  return !link ? null : smallButton(t, view, "ticket-external", link.key, (_, cx) => cx.open_url(link.url), "ghost").px(6).font_normal().tooltip(`From another tracker\n${link.url}`)
    .child(uiIcon(t, "external", 12, t.muted));
};
// Its request and its issue: a button that opens it, and what is known of it.
const outsideButton = (t, view, about) => smallButton(t, view, "ticket-" + (about.a2a ? "a2a" : about.issue ? "issue" : "request"), "", about.url ? (_, cx) => openOutside(about, cx) : null, "ghost", outsideIcon(t, about)).px(6).max_w("100%")
  .font_normal().tooltip(outsideTip(about)).accessibility_label(`${about.name}, ${about.look[2]}. Open it in the browser`)
  .child(text(t, about.name, "control", t.text)).when(about.look[2], el => el.child(text(t, about.look[2], "control", t.secondary))).when(about.url, el => el.child(uiIcon(t, "external", 12, t.muted)));
const outsideRows = (t, view, ticket) => outsideOf(ticket).map(about => v_flex().w_full().gap(2).child(line(0).child(outsideButton(t, view, about).ml(-6)))
  .children(requestFacts(about).length ? [text(t, requestFacts(about).join(" · "), "small", t.muted).whitespace_normal().pb(4)] : []));
// The column at the right.
function propertyColumn(t, view, ticket, live) {
  const work = workRows(t, view, ticket, live), link = externalRow(t, view, ticket), more = [...links(t, view, ticket)], outside = outsideRows(t, view, ticket);
  const block = rows => v_flex().w_full().gap(2).pt(12).mt(12).border_t_1().border_color(t.divider).children(rows);
  return v_flex().id("ticket-properties").w(size.properties).h_full().overflow_y_scrollbar().px(16).py(16)
    .child(v_flex().w_full().flex_none().gap(2).children(PROPERTIES.map(name => property(t, view, name, ticket, false))))
    .children([outside.length && block(outside), more.length && block(more), work.length && block(work), link && block([fact(t, "Link", link.ml(-6))])].filter(Boolean).map(el => el.flex_none()));
}

// ── What needs attention, above the activity ──
function pageStrip(t, view, key, { icon, words, more, color, tip, end }) {
  return line(8).id("ticket-strip-" + key).flex_none().w_full().min_h(36).px(12).py(6).rounded(8).bg(t.tile).items_start()
    .child(line(0).flex_none().h(24).child(typeof icon === "string" ? uiIcon(t, icon, 16, color) : icon))
    .child(line(8).flex_1().flex_wrap().min_h(24).child(text(t, words, "control", t.text).min_w(0).max_w("100%").whitespace_normal().when(tip, el => el.tooltip(tip)))
      .when(more, el => el.child(text(t, more, "small", t.muted).min_w(0).max_w("100%").whitespace_normal())).when(end, el => el.child(div().flex_1()).child(end)));
}
function strips(t, view, ticket, live) {
  const list = [], decision = view.pendingDecision(ticket);
  for (const key of unsavedTexts(view, ticket)) list.push(pageStrip(t, view, "unsaved-" + key, { icon: statusIcon(t, "error"), words: `Your ${key === "title" ? "title" : "description"} was not saved`,
    end: line(4).child(smallButton(t, view, `ticket-unsaved-${key}-edit`, "Edit again", (_, cx) => editTicket(view, key, cx)))
      .child(smallButton(t, view, `ticket-unsaved-${key}-drop`, "Discard", (_, cx) => { delete keptOf(view, ticket.id).unsaved[key]; cx.notify(); }, "ghost")) }));
  if (decision) list.push(pageStrip(t, view, "decision", { icon: statusIcon(t, "decision"), words: decision.question, end: smallButton(t, view, "ticket-decision", decision.status === "open" ? "Answer" : "Show",
    (_, cx) => view.showDecision(decision, cx), decision.status === "open" ? "primary" : "secondary") }));
  if (investigationReview(ticket)) list.push(pageStrip(t, view, "report", { icon: "file", color: t.review, words: "The report is ready",
    end: reportActions(t, view, view.root, ticket, cx => { view.refresh(cx); readCurrent(view, cx); }) }));
  if (ticket.ci?.state === "failed") list.push(pageStrip(t, view, "ci", { icon: statusIcon(t, "error"), words: "CI failed", end: line(8).flex_wrap().children((Array.isArray(ticket.ci.failures) ? ticket.ci.failures : [])
    .filter(run => typeof run?.name === "string" && typeof run.link === "string").map(run => ciLink(t, line(4).id("ticket-check-" + run.id).h(24).px(6).rounded(6).tooltip(run.link)
      .child(text(t, run.name, "small", t.secondary)).child(uiIcon(t, "external", 12, t.muted)), run.link))) }));
  for (const note of ticketNotes(t, view, ticket, live)) {
    if (["decision", "ci", "flag", "report", "step", "a2a"].includes(note.key)) continue;
    const reason = note.key === "reason";
    list.push(pageStrip(t, view, note.text.toLowerCase().replace(/[^a-z]+/g, "-").slice(0, 24), { icon: reason ? statusIcon(t, ticket.status) : note.color === "danger" ? statusIcon(t, "error") : note.color === "attention" ? statusIcon(t, "warning") : uiIcon(t, "clock", 14, t.muted), ...(!reason && note.tip !== note.text && { [note.tip.includes("\n") ? "tip" : "more"]: note.tip }),
      words: reason ? ticket.status === "blocked" && ticket.history && blockedReason(ticket) || reasonText(ticket, view) : note.text }));
  }
  return list;
}

// ── Activity: the history and the comments, oldest first ──
const actor = (view, ticket, by) => by === "dev" ? teammate(view.teamRoot, ticket.member)?.name || "Dev" : OWNERS.find(([key]) => key === by)?.[1] || String(by || "Unknown");
function eventWords(view, { field, to }) {
  const list = Array.isArray(to) ? to : [];
  switch (field) {
    case "status": return `moved it to ${STATUS_LABEL[to] || to}`;
    case "priority": return to ? `set its priority to ${PRIORITY_LABEL[to] || to}` : "removed its priority";
    case "assignee": return `gave it to ${OWNERS.find(([key]) => key === to)?.[1] || to}`;
    case "member": return to ? `gave it to ${teammate(view.teamRoot, to)?.name || to}` : "left the choice of the teammate to the lead";
    case "dev": return to ? `started a dev on director/${to}` : "released its dev";
    case "estimate_min": return to ? `estimated ${duration(to)}` : "removed the estimate";
    case "depends_on": return list.length ? `made it wait for ${list.join(", ")}` : "removed its dependencies";
    case "kind": return to === "investigation" ? "made it an investigation" : "made it a change";
    case "title": return `renamed it “${to}”`;
    case "detail": return to ? "changed the description" : "removed the description";
    case "paused": return "paused it";
    case "resumed": return "resumed it";
    default: return `changed the ${fieldLabel(field)}`;
  }
}
const EVENT_ICON = { priority: "sparkle", assignee: "team", member: "team", dev: "branch", estimate_min: "clock", depends_on: "link", kind: "file", title: "note", detail: "note", paused: "pause", resumed: "play" };
function activityOf(ticket) {
  const events = [];
  for (const entry of Array.isArray(ticket.history) ? ticket.history : []) {
    if (!entry?.field) continue;
    const last = events.at(-1), near = last && last.by === entry.by && Date.parse(entry.at) - Date.parse(last.at) <= SAME_MS;
    // The same property again is one line. So is a teammate chosen with the owner.
    if (near && (last.field === entry.field || (last.field === "assignee" && entry.field === "member" && entry.to)))
      events[events.length - 1] = { ...entry, from: last.field === entry.field ? last.from : null };
    else events.push({ ...entry });
  }
  const kept = events.filter(e => JSON.stringify(e.from ?? null) !== JSON.stringify(e.to ?? null)), comments = (ticket.comments || []).map(comment => ({ ...comment, comment: true }));
  return [...kept, ...comments].map((item, i) => [item, i]).sort(([a, i], [b, j]) => Date.parse(a.at) - Date.parse(b.at) || i - j).map(([item]) => item);
}
const eventLine = (t, icon, words, at) => line(4).w_full().min_h(28).child(line(0).flex_none().w(20).mr(4).justify_center().child(icon))
  .child(text(t, words, "small", t.muted).min_w(0).max_w("100%").whitespace_normal()).when(at, el => el.child(text(t, "· " + ago(at), "small", t.muted).flex_none().tooltip(dateTime(at))));
function activity(t, view, ticket) {
  const { current } = view, items = activityOf(ticket), hidden = current.earlier ? 0 : Math.max(0, items.length - AT_FIRST);
  return v_flex().w_full().flex_none().gap(4).pt(16).border_t_1().border_color(t.divider)
    .child(text(t, "Activity", "control", t.text).font_medium().pb(4).role("heading"))
    .child(eventLine(t, uiIcon(t, "plus", 14, t.muted), `${ticket.created_by === "user" ? "You" : "Lead"} created it`, ticket.created_at))
    .when(!ticket.history, el => el.child(eventLine(t, uiIcon(t, "history", 14, t.muted), current.error ? "The history cannot be read: " + current.error : "Loading the history…", null)))
    .when(hidden, el => el.child(line(0).child(smallButton(t, view, "ticket-earlier", `Show ${hidden} earlier`, (_, cx) => { current.earlier = true; cx.notify(); }, "ghost").text_color(t.secondary))))
    .children(items.slice(hidden).map(item => !item.comment
      ? eventLine(t, item.field === "status" ? statusIcon(t, item.to) : uiIcon(t, EVENT_ICON[item.field] || "note", 14, t.muted), `${actor(view, ticket, item.by)} ${eventWords(view, item)}`, item.at)
      : v_flex().w_full().gap(6).my(4).p(12).rounded(8).border_1().border_color(t.divider)
        .child(line(8).child(line(0).flex_none().size(20).justify_center().child(ownerIcon(t, { assignee: item.by, member: item.by === "dev" ? ticket.member : null }, view, 18)))
          .child(text(t, actor(view, ticket, item.by), "control", t.text).font_medium()).child(text(t, ago(item.at) || "", "small", t.muted).tooltip(dateTime(item.at))))
        .child(text(t, item.text, "body", t.text).min_w(0).max_w("100%").whitespace_normal())));
}
function composer(t, view, ticket) {
  const words = view.directorInputs.get(COMMENT)?.value() ?? "", error = words && commentError(words), empty = !words.trim();
  return v_flex().id("ticket-composer").w_full().flex_none().gap(6).pt(8).pb(16)
    .child(line(8).w_full().items_end().child(div().flex_1().min_w(0).child(textarea(t, view, COMMENT, { label: "Write a comment", step: "control", error: Boolean(error) })))
      .child(button(t, view, "ticket-send", "Comment", empty || error || view.error ? null : (_, cx) => postComment(view, cx), "secondary", null, { loading: Boolean(view.posting?.has(ticket.id)), tip: empty ? "Write a comment first" : keyText("mod-enter") }).h(34).flex_none()))
    .when(error, el => el.child(text(t, error, "small", t.danger)));
}

// ── The page ──
function ticketWords(t, view, ticket, between) {
  const size = view.layout === "board" ? "title" : "section", { editing } = view.current, saving = savingKeys(view, ticket.id), edit = key => (_, cx) => editTicket(view, key, cx);
  const field = (key, step, look) => look(textarea(t, view, FIELD[key], { label: key === "title" ? "Title" : "Description", step, bare: true })).py(0);
  // A click on the text edits it. The box is the same in both states, so nothing moves.
  const area = () => div().mx(-8).px(8).py(4).rounded(6);
  const box = (key, el, name) => editing === key || view.error ? area().child(el) : pressable(t, view, area().id("ticket-edit-" + key).cursor_text()
    .hover(s => s.bg(t.hover)).when(saving.has(key), el => el.opacity(0.5)).child(el), "ticket-edit-" + key, edit(key), name);
  const title = editing === "title" ? field("title", size, el => el.font_semibold()) : text(t, ticket.title, size, closed(ticket.status) ? t.secondary : t.text).font_semibold().whitespace_normal();
  const detail = editing === "detail" ? field("detail", "body", el => el) : text(t, ticket.detail || "Add a description…", "body", ticket.detail ? t.secondary : t.muted).whitespace_normal();
  return v_flex().w_full().flex_none().gap(4).child(box("title", title, "Edit the title")).when(between, el => el.child(between)).child(box("detail", detail, "Edit the description"));
}
function pageContent(t, view, ticket, live, narrow, pad) {
  const { current } = view, middle = el => line(0).w_full().justify_center().child(v_flex().w_full().max_w(size.readMax).px(pad).child(el));
  const link = narrow && externalRow(t, view, ticket);
  // In a narrow page they come before the description, which can be long.
  const chosen = narrow && line(2).flex_none().flex_wrap().mx(-6).py(4).children(PROPERTIES.map(name => property(t, view, name, ticket, true))).children(outsideOf(ticket).map(about => outsideButton(t, view, about))).when(link, el => el.child(link));
  const column = v_flex().w_full().gap(16).pt(narrow ? 12 : 24).pb(16).child(ticketWords(t, view, ticket, chosen));
  const list = strips(t, view, ticket, live), alerts = list.length && v_flex().w_full().flex_none().gap(6).children(list);
  if (narrow) {
    const work = workRows(t, view, ticket, live), more = links(t, view, ticket);
    if (alerts) column.child(alerts);
    if (more.length || work.length) column.child(v_flex().w_full().flex_none().gap(2).children(more).children(work));
  } else if (alerts) column.child(alerts);
  const from = a2aOf(ticket);
  if (from) column.child(ticketTalk(t, view, ticket.id, from, view.talk?.items.get(ticket.id) ?? null, { root: view.teamRoot, done: async cx => { await followTalk(view); view.refresh(cx); readCurrent(view, cx); } },
    { read: Boolean(view.talkRead), main: view.pendingDecision(ticket)?.status !== "open" }));
  column.child(activity(t, view, ticket));
  if (current.toEnd) { current.toEnd = false; view.pageScroll?.scroll_to_bottom?.(); }
  return v_flex().size_full().min_h(0).children(boardStrips(t, view)).child(v_flex().id("ticket-scroll").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(view.pageScroll).child(middle(column)))
    .child(middle(composer(t, view, ticket)));
}
const waiting = (t, view) => v_flex().size_full().items_center().justify_center().p(24).gap(8)
  .child(text(t, view.current.error ? `${view.current.id} cannot be read` : "Loading…", "control", t.secondary)).when(view.current.error, el => el.child(text(t, view.current.error, "small", t.muted).whitespace_normal()));

// The actions at the right of its header.
function headerActions(t, view, ticket) {
  const { current } = view, { order, id, peek } = current, at = order.indexOf(id), step = (by, icon, words) => iconButton(t, view, "ticket-" + icon, uiIcon(t, icon), words, at + by >= 0 && at + by < order.length ? (_, cx) => stepPage(view, by, cx) : null);
  return [!peek && at >= 0 && order.length > 1 && line(2).flex_none().child(text(t, `${at + 1} / ${order.length}`, "small", t.muted).px(4)).child(step(-1, "chevron-up", "Previous ticket (K)")).child(step(1, "chevron-down", "Next ticket (J)")),
    peek && iconButton(t, view, "ticket-expand", uiIcon(t, "panel"), "Open the page (Enter)", (_, cx) => openPage(view, id, cx)),
    ticket && menu(t, view, MORE, { label: "Actions", search: false, width: 240, anchor: "right", items: () => ticketActions(view, [id]),
      trigger: (click, open) => iconButton(t, view, MORE, uiIcon(t, "more"), "More actions", click, { active: open }) })].filter(Boolean);
}
const reasonHere = (t, view) => div().absolute().top(size.viewHeader).right(24).child(reasonPopover(t, view));
/* In place of the Board. Returns what pageFrame() takes. width: the room of the page. */
export function ticketPage(t, view, live, width) {
  const ticket = currentTicket(view), narrow = width < TWO_COLUMNS;
  const title = crumbs(t, view, "ticket-board", "Board", view.current.id, cx => closePage(view, cx));
  return { header: viewHeader(t, view, { title, back: cx => closePage(view, cx), right: headerActions(t, view, ticket) }),
    body: v_flex().relative().size_full().min_h(0).child(ticket ? pageContent(t, view, ticket, live, narrow, narrow ? 20 : 32) : waiting(t, view)).child(reasonHere(t, view)),
    side: ticket && !narrow ? propertyColumn(t, view, ticket, live) : null };
}
// The same, narrow, with a small header: over the Board, or in the side panel.
export function ticketSheet(t, view, live, { back } = {}) {
  const ticket = currentTicket(view), { id, peek } = view.current;
  return v_flex().relative().size_full().min_h(0).bg(t.panel)
    .child(line(6).flex_none().w_full().h(peek ? size.viewHeader : size.paneHeader).pl(peek ? 16 : 8).pr(8).border_b_1().border_color(t.divider)
      .when(!peek, el => el.child(iconButton(t, view, "ticket-back", uiIcon(t, "back"), `Back to ${back} (Esc)`, (_, cx) => closePage(view, cx))))
      .child(text(t, id, "control", t.text).font_medium().role("heading")).child(div().flex_1()).children(headerActions(t, view, ticket))
      .when(peek, el => el.child(iconButton(t, view, "ticket-close", uiIcon(t, "close"), "Close (Space)", (_, cx) => closePage(view, cx)))))
    .child(div().flex_1().min_h(0).child(ticket ? pageContent(t, view, ticket, live, true, peek ? 20 : 12) : waiting(t, view))).child(reasonHere(t, view));
}
