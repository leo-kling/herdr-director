// The Board and the List: columns, cards, rows and moving a card. view is the TicketsPart that reads the tickets, and
// ticket-toolbar.js the top of the page. A column draws only the cards on screen, so Herdr refuses handlers inside a card: the
// column reports the pointer, and the height of a card is known from what it holds.
import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar } from "gpui-base";
import { settings } from "herdr";
import { buttonSize, motionMs, radius, size } from "./director.js";
import { avatar, card, cell, checkMark, emptyState, engineIcon, focusKey, iconButton, labelChip, labelDot, line, menu, pressable, priorityIcon, rowList, rowText, rowTitle, smallButton, statusIcon, text, titleLines, titleWidth, transition, uiIcon } from "./components.js";
import { pageFrame } from "./shell.js";
import { groupTickets, orderTickets, shownTickets } from "./ticket-filters.js";
import { changed, closed, expectsDev, estimateWords, investigationReview, isLate, lateWords, leftWords, needsReason, notSent, queuedRequest, reasonText, savingKeys, shownTicket, stepWords, ticketDev, ticketProgress } from "./ticket-model.js";
import { countWords, membersOf, openActions, ownerIcon, requestChange, ticketMenus } from "./ticket-actions.js";
import { ticketPage, ticketSheet } from "./ticket-page.js";
import { draftDialog } from "./new-ticket.js";
import { a2aOf } from "./a2a-model.js";
import { chipAt, chipsOf, chipsWidth, drawChips, openOutside, outsideOf } from "./ticket-request.js";
import { boardHeader, clearFilters, filterBar, selectionBar } from "./ticket-toolbar.js";
import { ago, duration } from "./terms.js";

// Columns shrink to SLIM when that shows them all: six of them in a 1280 px window.
const PAD = 12, GAP = 8, INNER = 4, HEAD = 36, CARD_GAP = 6, FOLDED = 40, HIDDEN = 200, WIDE = 300, SLIM = 190;
// Dragging a card: how far a press moves first, the time between two redraws and between two steps of an edge scroll.
const DRAG_PX = 5, DRAG_FRAME_MS = 34, DRAG_STEP_MS = 200, DRAG_EDGE = 48;
const zoomOf = () => settings().zoom || 1;

// ── What is shown ──
const contextOf = view => ({ members: membersOf(view), decisionOf: ticket => view.pendingDecision(ticket) });
// The tickets as they show now, with the changes on their way, in groups. Kept until one of what they come from changes.
function boardGroups(view) {
  const context = contextOf(view), from = [view.file, view.view, view.search, view.pendingByTicket, view.changes, view.changes?.length, ...context.members], kept = view.grouped;
  if (kept?.from.length === from.length && from.every((part, i) => part === kept.from[i])) return kept.groups;
  const tickets = (view.file ?? []).map(ticket => shownTicket(view, ticket));
  const groups = groupTickets(orderTickets(shownTickets(tickets, view.view, view.search, context), view.view.order), view.view, context);
  view.grouped = { from, groups };
  return groups;
}
export function boardShows(view, ticket) {
  const { hiddenColumns, layout } = view.view, shown = shownTickets([ticket], view.view, view.search, contextOf(view));
  return shown.length > 0 && !(layout === "board" && groupTickets(shown, view.view, contextOf(view)).some(group => group.tickets.length && hiddenColumns.includes(group.key)));
}
function groupIcon(t, view, group) {
  if (group.status) return statusIcon(t, group.status);
  if (group.priority) return priorityIcon(t, group.priority);
  if (group.owner) return ownerIcon(t, { assignee: group.owner, member: group.member?.id }, view);
  return group.color ? labelDot(group) : null;
}

// What is worth a line, the most urgent first: { key, text, color, tip }. color is a name of the theme.
export function ticketNotes(t, view, ticket, live) {
  // Without a dev and without a word of the lead on its work, there is nothing to say of a dev.
  const dev = ticket.dev || ticket.activity ? ticketDev(t, ticket, live, view) : {}, notes = [], add = (words, color, tip, key, end) => notes.push({ key, text: words, color, tip: tip || words, end });
  const decision = view.pendingDecision(ticket), reason = needsReason(ticket.status) && reasonText(ticket, view);
  if (decision?.status === "open") add("Needs your answer", "action", decision.question, "decision");
  if (!closed(ticket.status) && a2aOf(ticket)?.state === "draft") add("A reply waits for you to send it", "action", "Open the ticket to read it, then Send, Edit or Discard", "a2a");
  if (ticket.ci?.state === "failed") add("CI failed", "danger", (ticket.ci.failures || []).map(check => check?.name).filter(Boolean).join("\n"), "ci");
  if (dev.mismatch) add(`A dev works on a ${dev.owner === "You" ? "ticket of yours" : dev.owner.toLowerCase() + " ticket"}`, "attention", dev.tip);
  if (dev.held) add("Its dev is still working", "attention", "The dev is still working. The interrupt may have failed.");
  if (reason) add(reason.split(/[\r\n]/, 1)[0], ticket.status === "blocked" ? "attention" : "muted", reason, "reason");
  const late = lateWords(ticket);
  if (late) add(late, "attention", [estimateWords(ticket), leftWords(ticket)].filter(Boolean).join(". "), "late");
  const flags = ticket.comments?.filter(c => c?.by === "lead" && typeof c.text === "string" && c.text.startsWith("Flagged:"));
  if (flags?.length) add(flags.at(-1).text.split(/[\r\n]/, 1)[0], "attention", flags.map(c => c.text).join("\n"), "flag");
  const gone = ticket.waiting_on?.find(id => view.byId.get(id)?.status === "canceled");
  if (gone) add(`Waits for ${gone}, which is canceled`, "danger", `Remove the dependency or reopen ${gone}`);
  if (investigationReview(ticket)) add("Report ready", "review", "Open the ticket to read it", "report");
  if (dev.lead) add(dev.lead, dev.stale ? "muted" : "review", dev.tip);
  if (expectsDev(ticket) && !dev.terminal) view.starting(ticket) ? add("Dev starting", "muted", "Waiting for its dev to start")
    : add("Dev stopped", "muted", "Its dev is not running. Ask the lead, or move the ticket.");
  const queued = queuedRequest(ticket);
  if (queued) add("Queued", "muted", queued);
  else if (ticket.assignee !== "user" && notSent(ticket) && !closed(ticket.status))
    add("Not sent", "muted", "This request came with the project files, not from you in this Herdr: it is not sent to the lead");
  else if (view.limit && view.used >= view.limit && ticket.status === "todo" && ticket.assignee === "dev" && !ticket.paused_at && !ticket.waiting_on?.length && !dev.terminal)
    add("Waiting for a dev slot", "muted", "The lead rechecks ready tickets when a dev exits.");
  if (stepWords(ticket)) add(stepWords(ticket), "muted", [stepWords(ticket), estimateWords(ticket), leftWords(ticket)].filter(Boolean).join("\n"), "step", leftWords(ticket));
  return notes;
}
function ticketNote(t, view, ticket, live) {
  const notes = ticketNotes(t, view, ticket, live);
  return notes.length ? { ...notes[0], tip: notes.map(note => note.tip).join("\n") } : null;
}
const dim = (el, saving, ...keys) => el.when(keys.some(key => saving.has(key)), el => el.opacity(0.5));
const ticketIcon = (t, view, ticket) => view.pendingDecision(ticket)?.status === "open" ? statusIcon(t, "decision")
  : statusIcon(t, ticket.status, { pct: ticketProgress(ticket) ?? undefined, paused: Boolean(ticket.paused_at) });
// The default owner has no face on a card. In review even a dev without a number can have stopped.
const plainDev = ticket => ticket.assignee === "dev" && !ticket.member && !ticket.dev && !ticket.dev_number && !ticket.activity && ticket.status !== "review";
const cardOwner = (view, ticket) => view.view.shown.includes("owner") && !plainDev(ticket);
// The picture of who has it: a teammate, the engine of its dev, or a role. A dot says that its dev works now.
function ownerMark(t, view, ticket, live, box = 18) {
  const dev = ticketDev(t, ticket, live, view), engine = dev.terminal?.engine;
  const mark = ticket.assignee !== "dev" && !dev.working ? ownerIcon(t, ticket, view, box) : dev.member ? avatar(t, dev.member, box)
    : engine ? engineIcon(t, engine, box - 2) : ownerIcon(t, { assignee: "dev" }, view, box - 2);
  return line(0).relative().flex_none().size(box).justify_center().tooltip(dev.tip).when(dev.dim && !dev.member, el => el.opacity(0.6)).child(mark)
    .when(dev.working, el => el.child(div().absolute().right(-2).bottom(-2).size(8).rounded_full().bg(t.working).border_2().border_color(t.raised)));
}
function waitTip(view, ticket) {
  return [...new Set([...(ticket.depends_on || []), ...(ticket.waiting_on || [])])].map(id => {
    if (id.startsWith("D-")) return `${id} · ${view.decisions.find(d => d.id === id)?.question || "a decision"}`;
    const other = view.byId.get(id);
    return other ? `${id} · ${other.title} (${other.status})` : `${id} (unknown)`;
  }).join("\n");
}
const ciLook = ci => ci?.state === "passed" ? ["check", "working", "CI passed"] : ci?.state === "pending" ? ["clock", "attention", "CI pending"]
  : ci && ci.state !== "failed" ? ["clock", "muted", "CI not followed"] : null;
const estimateTip = ticket => [isLate(ticket) ? ticket.pace ? "The new estimate, and the first one" : "Time in doing, over its estimate" : "Estimate", leftWords(ticket)].filter(Boolean).join("\n");

// The small facts of a ticket with the width each takes: [{ key, width, draw() }]. room: a card has the chips of its request first, where a
// click finds them. The List has them in a column.
function factsOf(t, view, ticket, room = 0) {
  const { shown } = view.view, chips = room ? chipsOf(ticket, room) : [], facts = chips.length ? [{ key: "request", width: chipsWidth(chips), draw: () => drawChips(t, chips) }] : [], wide = words => Math.ceil(String(words).length * 6.4), on = key => shown.includes(key);
  const mark = (key, icon, words, color, tip) => facts.push({ key, width: 14 + (words === "" ? 0 : 4 + wide(words)),
    draw: () => line(4).flex_none().tooltip(tip).child(uiIcon(t, icon, 14, color)).when(words !== "", el => el.child(text(t, words, "small", t.muted))) });
  if (on("priority") && ticket.priority) facts.push({ key: "priority", width: 16, draw: () => priorityIcon(t, ticket.priority) });
  if (ticket.kind === "investigation") mark("kind", "file", "", t.muted, "Investigation: ends with a report");
  if (on("labels")) for (const label of (ticket.labels || []).slice(0, 2)) facts.push({ key: "labels", width: 12 + Math.min(88, wide(label.name)),
    draw: () => line(4).flex_none().child(labelDot(label)).child(text(t, label.name, "small", t.secondary).max_w(88).truncate()) });
  const waits = ticket.waiting_on?.length || 0;
  if (waits) mark("depends_on", "link", waits, ticket.waiting_on.some(id => view.byId.get(id)?.status === "canceled") ? t.danger : t.muted, "Waits for\n" + waitTip(view, ticket));
  if (on("comments") && ticket.comments?.length) mark("comment", "comment", ticket.comments.length, t.muted, countWords(ticket.comments.length, "comment"));
  const ci = ciLook(ticket.ci);
  if (ci) mark("ci", ci[0], "CI", t[ci[1]], ci[2]);
  if (on("estimate") && ticket.estimate_min) facts.push({ key: "estimate_min", width: wide(estimateWords(ticket)), draw: () => text(t, estimateWords(ticket), "small", isLate(ticket) ? t.attention : t.muted)
    .flex_none().tooltip(estimateTip(ticket)) });
  if (on("external") && ticket.external?.key) facts.push({ key: "external", width: wide(ticket.external.key), draw: () => text(t, ticket.external.key, "small", t.muted).flex_none() });
  return facts;
}

// ── A card ──
const LINE = 18, META = 20, NOTE = 16, CARD_PAD = 10, CARD_LINE = 6;
// A draw places every card, also those that nobody sees. What that needs is worked out once for each ticket read, and again
// when the shown properties change: { view, wide, facts }. wide is its title on one line, whatever the width of a card.
const places = new WeakMap();
export function placeOf(view, ticket) {
  let place = places.get(ticket);
  if (place?.view !== view.view) places.set(ticket, place = { view: view.view, wide: place?.wide ?? titleWidth(ticket.title), facts: outsideOf(ticket).length > 0 || factsOf({}, view, ticket).length > 0 });
  return place;
}
const titleRoom = width => width - 46, factsRoom = width => width - 26;
// The room of the chips: all of it, or what "+N" leaves when other facts follow.
const cardChips = (ticket, width) => chipsOf(ticket, factsRoom(width) - 30);
function cardOf(t, view, ticket, live, width) {
  const { wide, facts } = placeOf(view, ticket), note = ticketNote(t, view, ticket, live);
  return { ticket, width, note, height: 2 + CARD_PAD * 2 + LINE + CARD_LINE + (wide * 13 > titleRoom(width) ? 2 : 1) * LINE + (note ? CARD_LINE + NOTE : 0) + (facts ? CARD_LINE + META : 0) };
}
// The facts that fit. What does not gives way to "+N".
function shownFacts(t, view, ticket, width) {
  const room = factsRoom(width), facts = factsOf(t, view, ticket, room - 30), hidden = view.view.shown.includes("labels") ? Math.max(0, (ticket.labels || []).length - 2) : 0;
  let used = 0, fit = facts.findIndex((fact, i) => { used += fact.width + (i ? 10 : 0); return used > room - (hidden || i < facts.length - 1 ? 30 : 0); });
  if (fit < 0) fit = facts.length;
  return { facts: facts.slice(0, fit), more: facts.length - fit + hidden };
}
// state: { active, ring, checked, checking, over }. A lifted card has none.
function cardFace(t, view, face, live, state = {}) {
  const { ticket, width, note, height } = face, { facts, more } = shownFacts(t, view, ticket, width), lines = titleLines(ticket.title, titleRoom(width), 13), saving = savingKeys(view, ticket.id), quiet = ticket.paused_at || closed(ticket.status), color = quiet ? t.muted : t.text;
  const el = card(t, null, "tickets-card-" + ticket.id, state).h(height).overflow_hidden()
    .child(line(6).h(LINE).flex_none().when(state.checking, el => el.child(checkMark(t, state.checked)))
      .when(view.view.shown.includes("id") || state.checking, el => el.child(text(t, ticket.id, "small", t.muted).flex_none())).child(line(0).flex_1())
      .when(state.over, el => el.child(line(0).flex_none().size(LINE).justify_center().rounded(radius.mark).bg(t.selected).child(uiIcon(t, "more", 14))))
      .when(cardOwner(view, ticket), el => el.child(dim(ownerMark(t, view, ticket, live), saving, "assignee", "member"))))
    .child(line(6).flex_none().items_start().child(dim(line(0).flex_none().h(LINE).child(ticketIcon(t, view, ticket)), saving, "status", "paused"))
      .child(dim(v_flex().flex_1().min_w(0).children(lines.map(words => text(t, words, "control", color).font_medium().truncate())), saving, "title")));
  if (!state.lifted) el.tooltip([ticket.title, view.view.shown.includes("owner") && plainDev(ticket) && "Owner: Dev", ticket.detail?.slice(0, 400)].filter(Boolean).join("\n\n")).role("list_box_option").aria_selected(Boolean(state.checked));
  if (state.active) el.aria_active_descendant();
  if (note) {
    const room = factsRoom(width) - (note.end ? 8 + titleWidth(note.end) * 12 : 0);
    const short = note.key === "step" && titleWidth(note.text) * 12 > room;
    const words = short ? note.text.split(" · ", 1)[0] : note.text;
    el.child(line(8).h(NOTE).flex_none().tooltip(note.tip).child(text(t, words, "small", t[note.color]).flex_1().min_w(0).truncate())
      .when(note.end && (!short || titleWidth(words) * 12 <= room), el => el.child(text(t, note.end, "small", t.muted).flex_none())));
  }
  if (facts.length || more) el.child(line(10).h(META).flex_none().children(facts.map(fact => dim(line(0).flex_none().child(fact.draw()), saving, fact.key)))
    .when(more > 0, el => el.child(text(t, "+" + more, "small", t.muted).flex_none())));
  return el;
}

// ── Columns ──
/* Where everything is, in the pixels of the layout from the left of the page: { columns, hidden, width }. A column is
 * { key, group, left, width, folded, faces, tops, total }. An event needs it too, so it depends on nothing drawn. */
function layBoard(view, groups = boardGroups(view)) {
  const { theme: t, live } = view.drawn, { hiddenColumns, folded } = view.view;
  const shown = groups.filter(group => !hiddenColumns.includes(group.key)), hidden = groups.filter(group => hiddenColumns.includes(group.key));
  const closedCount = shown.filter(group => folded.includes(group.key)).length, open = shown.length - closedCount;
  const room = (view.width || 1300) - PAD * 2 - GAP * (shown.length - 1 + (hidden.length ? 1 : 0)) - closedCount * FOLDED - (hidden.length ? HIDDEN : 0);
  const wide = open * SLIM <= room ? Math.min(WIDE, Math.floor(room / open)) : WIDE;
  let left = PAD;
  const columns = shown.map(group => {
    const isFolded = folded.includes(group.key), width = isFolded ? FOLDED : wide, faces = isFolded ? [] : group.tickets.map(ticket => cardOf(t, view, ticket, live, width - INNER * 2));
    let total = 0;
    const tops = faces.map(face => { const top = total; total += face.height + CARD_GAP; return top; }), column = { key: group.key, group, left, width, folded: isFolded, faces, tops, total };
    left += width + GAP;
    return column;
  });
  const last = hidden.length ? { left, width: HIDDEN, groups: hidden } : null;
  return { columns, hidden: last, width: left + (last ? HIDDEN + PAD : PAD - GAP) };
}
const bodyHeight = view => Math.max(1, (view.height || 700) - PAD * 2 - HEAD);
const scrolled = view => view.boardScroll?.offset().x || 0;
const columnTop = (view, key) => view.columnScrolls.get(key)?.offset().y || 0;

// The scroll handles of the columns are made here, never while drawing.
export function readyColumns(view, makeScroll) {
  for (const { key } of view.file ? groupTickets([], { ...view.view, layout: "board", view: "all", empty: true }, contextOf(view)).concat(boardGroups(view)) : [])
    if (!view.columnScrolls.has(key)) view.columnScrolls.set(key, makeScroll());
}

// The cursor moved: bring its card and its column on screen.
function revealCard(view, id) {
  if (view.view.layout !== "board") return;
  const { columns } = layBoard(view), at = columns.findIndex(column => column.faces.some(face => face.ticket.id === id));
  if (at < 0) return;
  const column = columns[at];
  view.columnScrolls.get(column.key)?.scroll_to_item(column.faces.findIndex(face => face.ticket.id === id));
  view.boardScroll.scroll_to_item(at);
}

// Which card is under a point of a column, and where on it.
function cardAt(view, column, at) {
  const y = at.y / zoomOf() + columnTop(view, column.key), x = at.x / zoomOf() - INNER;
  const i = column.tops.findIndex((top, i) => y >= top && y < top + column.faces[i].height);
  if (i < 0 || x < 0 || x > column.width - INNER * 2) return null;
  return { face: column.faces[i], x, y: y - column.tops[i], width: column.width - INNER * 2 };
}
function onMore(hit, view) {
  if (!hit || hit.y >= 32) return false;
  const right = hit.width - (cardOwner(view, hit.face.ticket) ? 24 : 0);
  return hit.x > right - 35 && hit.x < right - 9;
}

// The chip of a request under a point of its card: the last line, from the left.
function chipOn(hit) {
  if (!hit) return null;
  const { ticket, height } = hit.face, low = height - 1 - CARD_PAD;
  return hit.y >= low - META && hit.y < low ? chipAt(cardChips(ticket, hit.width), hit.x - 13) : null;
}

function openCard(view, id, press, cx) {
  const { list } = view, mods = press?.mods || {};
  if (view.dragged) { view.dragged = false; return; } // the release that ends a drag over the card it started on
  const hit = press?.hit;
  if (mods.shift) return list.extend(id, cx, false);
  if (mods.platform || mods.control || (list.checked.size && hit && hit.x < 32 && hit.y < 32)) { list.focus(id, cx, { ring: false }); return list.toggle(id, cx); }
  list.focus(id, cx, { ring: false });
  if (onMore(hit, view)) return cardMenu(view, id, cx);
  const chip = chipOn(hit);
  if (chip?.about.url) return openOutside(chip.about, cx);
  view.openTicket(id, cx);
}
// The actions are for what is checked, unless the menu is asked on another ticket.
function cardMenu(view, id, cx) {
  if (!view.list.checked.has(id)) view.list.clear(cx);
  view.list.focus(id, cx, { ring: false });
  openActions(view, cx);
}

function columnHeader(t, view, column) {
  const { key, group, width } = column, id = "tickets-column-" + key, over = view.overHeader === key, fold = cx => view.fold(key, cx);
  const inside = name => Boolean(view.directorFocus?.get(id + name)?.is_focused?.());
  const el = line(8).id(id + "-head").w_full().flex_none().h(HEAD).pl(column.folded ? 0 : 12).pr(column.folded ? 0 : 4)
    .on_hover((on, cx) => { if (on || view.overHeader === key) { view.overHeader = on ? key : null; cx.notify(); } });
  if (column.folded) return el.justify_center().child(groupIcon(t, view, group));
  const shown = over || inside("") || inside("-add");
  return el.child(line(0).flex_none().child(groupIcon(t, view, group))).child(text(t, group.label, "control", t.text).font_medium().min_w(0).truncate().max_w(width - 130))
    .child(text(t, group.tickets.length, "small", t.muted).flex_none()).child(line(0).flex_1())
    .child(line(0).flex_none().opacity(shown ? 1 : 0).child(menu(t, view, id, { label: group.label, anchor: "right", items: [
      { id: "fold", label: "Collapse", icon: "chevron-right", run: fold }, { id: "hide", label: "Hide", icon: "eye", run: cx => view.hideColumn(key, true, cx) }],
    trigger: (click, on) => iconButton(t, view, id, uiIcon(t, "more", buttonSize.smallIcon), `Options of ${group.label}`, click, { small: true, active: on }) }))
      .child(iconButton(t, view, id + "-add", uiIcon(t, "plus", buttonSize.smallIcon), `New ticket in ${group.label}`, (_, cx) => view.newTicket(cx, group.patch), { small: true })));
}

function columnView(t, view, column, live, drop, columns) {
  const { key, group, left, width, folded, faces, tops, total } = column, { list } = view, high = bodyHeight(view), id = "tickets-column-" + key;
  const target = drop?.key === key, box = v_flex().id(id + "-box").relative().flex_none().w(width).h_full().rounded(radius.card).bg(target ? t.hover : t.backdrop).child(columnHeader(t, view, column));
  if (folded) return pressable(t, view, box.items_center().hover(s => s.bg(t.hover)).tooltip(`Show ${group.label}`).child(text(t, group.tickets.length, "small", t.muted)),
    id + "-box", (_, cx) => view.fold(key, cx), `${group.label}, ${group.tickets.length}, collapsed`, radius.card);
  const away = view.drag?.active ? view.drag.ids : view.move ? [view.move.face.ticket.id] : [], menuAt = faces.findIndex(face => face.ticket.id === list.cursor);
  const ring = list.ring || Boolean(view.directorFocus?.get("tickets-cards")?.is_focused?.()), scroll = view.columnScrolls.get(key);
  const press = e => {
    const hit = e.local_position && cardAt(view, column, e.local_position);
    return hit ? { id: hit.face.ticket.id, hit, mods: e.modifiers || {} } : null;
  };
  const cards = v_virtual_list(id + "-cards", faces.length, faces.map(face => face.height + CARD_GAP), i => faces[i].ticket.id, ({ start, end }) => faces.slice(start, end).map(face => {
    const { id: ticketId } = face.ticket, active = list.cursor === ticketId, slot = div().w_full().h(face.height + CARD_GAP).px(INNER).pb(CARD_GAP);
    // Its place stays, so that nothing moves under the pointer.
    if (away.includes(ticketId)) return slot.child(div().w_full().h(face.height).rounded(radius.card).border_1().border_color(t.divider));
    return slot.child(cardFace(t, view, face, live, { active, ring: active && ring, checked: list.checked.has(ticketId), checking: list.checked.size > 0, over: view.overCard === ticketId && !view.drag?.active }));
  })).w_full().h(high).flex_none().on_item_click((ticketId, cx) => { const last = view.press; view.press = null; openCard(view, ticketId, last?.id === ticketId ? last : null, cx); })
    .on_item_secondary_click((ticketId, _, cx) => cardMenu(view, ticketId, cx));
  if (scroll) cards.track_scroll(scroll);
  const top = columnTop(view, key), body = v_flex().id(id + "-body").relative().w_full().flex_none().h(high)
    .on_mouse_down("left", (e, cx) => { view.press = press(e); if (view.press) pressCard(view, columns, view.press, e, cx); })
    .on_mouse_move((e, cx) => {
      const hit = view.drag?.active ? null : cardAt(view, column, e.local_position), over = hit ? hit.face.ticket.id : null;
      if (over !== view.overCard) { view.overCard = over; cx.notify(); }
    }).on_hover((inside, cx) => { if (!inside && view.overCard) { view.overCard = null; cx.notify(); } }).child(cards);
  if (total > high) body.child(Scrollbar.vertical(id + "-cards").absolute().inset_0());
  if (menuAt >= 0) body.child(div().absolute().left(24).top(Math.max(0, Math.min(high - 40, tops[menuAt] + faces[menuAt].height - top))).children(view.current ? [] : ticketMenus(t, view)));
  if (target && drop.at != null) body.child(div().absolute().left(INNER).right(INNER).top(Math.max(0, Math.min(high - 2, (tops[drop.at] ?? total) - CARD_GAP / 2 - 1 - top))).h(2).rounded(1).bg(t.action));
  return box.child(body);
}

function hiddenView(t, view, hidden, drop) {
  return v_flex().id("tickets-hidden").flex_none().w(hidden.width).h_full().child(line(0).flex_none().h(HEAD).px(8).child(text(t, "Hidden columns", "small", t.muted)))
    .children(hidden.groups.map(group => {
      const id = "tickets-hidden-" + group.key, show = (_, cx) => view.hideColumn(group.key, false, cx);
      return line(8).id(id).relative().w_full().flex_none().h(size.compactRow).px(8).rounded(radius.action).cursor_pointer().on_click(show).tooltip(`Show ${group.label}`)
        .when(drop?.key === group.key, el => el.bg(t.hover).border_2().border_color(t.action)).hover(s => s.bg(t.hover))
        .child(line(0).flex_none().child(groupIcon(t, view, group))).child(text(t, group.label, "control", t.secondary).flex_1().min_w(0).truncate())
        .child(text(t, group.tickets.length, "small", t.muted).flex_none()).child(focusKey(t, view, id, show, `Show ${group.label}, ${group.tickets.length}`));
    }));
}

function columnsView(t, view, live, groups) {
  const laid = layBoard(view, groups), { list } = view, drop = view.drag?.active ? dropOn(view, view.drag) : null;
  list.checks = true;
  list.on = { open: (id, cx) => view.openTicket(id, cx), move(id, cx) { revealCard(view, id); view.followPeek(id, cx); }, peek: (id, cx) => view.peekTicket(id, cx) };
  list.set(laid.columns.map(column => column.faces.map(face => face.ticket.id)));
  const count = list.shown().length;
  return h_flex().id("tickets-board").relative().size_full().min_w(0).items_stretch().p(PAD).gap(GAP).overflow_x_scrollbar().track_scroll(view.boardScroll)
    .role("list_box").accessibility_label("Board")
    .children(laid.columns.map(column => columnView(t, view, column, live, drop, laid.columns)))
    .when(laid.hidden, el => el.child(hiddenView(t, view, laid.hidden, drop)))
    // Tab reaches the cards as one stop. The keys then move the cursor.
    .child(focusKey(t, view, "tickets-cards", () => {}, `Board, ${countWords(count)}`, { role: "list_box", keys: (e, cx) => list.key(e, cx) }).focus(s => s.border_0()));
}

// ── The List ──
const estimateWidth = small => small ? 64 : 120;
const sheetWidth = view => Math.min(size.peek, view.pageWidth || size.peek);
/* Where the List is on the page: { left, width, on(key) }. A ticket open at the right lies over the page: the List then ends where that panel starts, and
 * its left edge stays in place. What the panel shows too leaves first, the age, the estimate, then the owner, as far as the room asks.
 * A panel that leaves next to nothing covers the List as it is. */
function placeList(view) {
  const page = view.width || size.pageMax, full = Math.min(page, size.pageMax), left = Math.floor((page - full) / 2), { shown } = view.view, gone = [];
  const width = view.current?.peek ? Math.min(full, page - sheetWidth(view) - left) : full;
  if (width < 240) return { left, width: full, on: key => shown.includes(key) };
  let over = full - width;
  for (const [key, wide] of [["age", full < 900 ? 0 : 88], ["estimate", full < 640 ? 0 : estimateWidth(full < 900) + 8], ["owner", 32]]) {
    if (over <= 0) break;
    if (!shown.includes(key)) continue;
    gone.push(key);
    over -= wide;
  }
  return { left, width, on: key => shown.includes(key) && !gone.includes(key) };
}
// Its column of requests, or null when no ticket shown has one: { left, right, width }, from the right edge of the row. After it come the estimate, the
// age and the owner, each with the 8 px between two cells, then the 16 px of the row.
function chipColumn(tickets, { width, on }) {
  if (!tickets.some(ticket => outsideOf(ticket).length)) return null;
  const small = width < 900, wide = small ? width < 560 ? 72 : 144 : 200;
  const right = 16 + (on("owner") ? 32 : 0) + (!small && on("age") ? 88 : 0) + (width >= 640 && on("estimate") ? estimateWidth(small) + 8 : 0);
  return { left: right + wide, right, width: wide };
}
function listCells(t, view, ticket, live, { width, on }, column) {
  const saving = savingKeys(view, ticket.id), narrow = width < 560, small = width < 900, note = ticketNote(t, view, ticket, live);
  const quiet = ticket.paused_at || closed(ticket.status), labels = ticket.labels || [], over = isLate(ticket);
  const estimate = estimateWords(ticket), short = titleWidth(estimate) * 12 > estimateWidth(small);
  const facts = narrow ? [] : factsOf(t, view, ticket), draw = (...keys) => facts.filter(fact => keys.includes(fact.key)).map(fact => fact.draw());
  return [
    !narrow && on("priority") && dim(cell(16).when(ticket.priority, el => el.child(priorityIcon(t, ticket.priority))), saving, "priority"),
    !narrow && on("id") && cell(48).child(rowText(t, ticket.id)),
    dim(cell(16, "center").child(ticketIcon(t, view, ticket)), saving, "status", "paused"),
    line(8).flex_1().min_w(narrow ? 0 : 160).child(rowTitle(t, ticket.title, quiet ? t.muted : t.text).flex_none().flex_shrink(1).max_w("100%").tooltip([ticket.title, ticket.detail?.slice(0, 400)].filter(Boolean).join("\n\n")))
      .when(note && !narrow, el => el.child(rowText(t, [note.text, note.end].filter(Boolean).join(" · "), ["action", "danger"].includes(note.color) ? t[note.color] : t.muted).min_w(0).flex_1().tooltip(note.tip))),
    ...draw("kind", "depends_on", "comment", "ci"),
    ...(on("labels") && width >= 760 ? labels.slice(0, 2).map(label => dim(labelChip(t, label), saving, "labels")) : []),
    on("labels") && width >= 760 && labels.length > 2 && rowText(t, "+" + (labels.length - 2)).flex_none().tooltip(labels.slice(2).map(l => l.name).join("\n")),
    ...draw("external"),
    column && line(0).flex_none().w(column.width).child(drawChips(t, chipsOf(ticket, column.width))),
    width >= 640 && on("estimate") && dim(cell(estimateWidth(small), "right").when(ticket.estimate_min, el => el.child(rowText(t, short ? duration(over ? ticket.pace?.total_min ?? ticket.spent_min : ticket.estimate_min) : estimate, over ? t.attention : t.muted)
      .tooltip(short ? `${estimate}\n${estimateTip(ticket)}` : estimateTip(ticket)))), saving, "estimate_min"),
    !small && on("age") && cell(80, "right").child(rowText(t, ago(ticket.updated_at) || "").tooltip("Last change")),
    on("owner") && dim(line(0).flex_none().w(24).justify_center().child(ownerMark(t, view, ticket, live)), saving, "assignee", "member"),
  ];
}
function listView(t, view, live, groups) {
  const place = placeList(view), column = chipColumn(groups.flatMap(group => group.tickets), place);
  const open = (id, cx, click) => {
    const over = column && click && click.right <= column.left && click.right > column.right;
    const chip = over ? chipAt(chipsOf(byId.get(id), column.width), column.left - click.right) : null;
    if (chip?.about.url) openOutside(chip.about, cx);
    else view.openTicket(id, cx);
  };
  const { folded } = view.view, plain = view.view.group === "none", byId = new Map(groups.flatMap(group => group.tickets.map(ticket => [ticket.id, ticket])));
  const items = groups.flatMap(group => {
    const open = plain || !folded.includes(group.key);
    return [...(plain ? [] : [{ group: group.key, label: group.label, icon: t => groupIcon(t, view, group), count: group.tickets.length, open }]), ...(open ? group.tickets : []).map(ticket => ({ id: ticket.id }))];
  });
  const list = rowList(t, view, "tickets", { items, label: "Tickets", checks: true, surface: t.panel, onOpen: open, onMenu: (id, cx) => cardMenu(view, id, cx),
    onPeek: (id, cx) => view.peekTicket(id, cx), onMove: (id, cx) => view.followPeek(id, cx), ...(plain ? {} : { onToggle: (key, cx) => view.fold(key, cx), onAdd: (key, cx) => view.newTicket(cx, groups.find(group => group.key === key)?.patch) }),
    menus: view.current ? [] : ticketMenus(t, view), row: item => listCells(t, view, byId.get(item.id), live, place, column) });
  return v_flex().id("tickets-list-page").size_full().min_h(0).child(v_flex().id("tickets-list-place").w(place.width).ml(place.left).flex_1().min_h(0).py(4).child(list));
}

// ── Nothing yet, loading, a failure ──
function outlines(t, view) {
  const block = (width, high) => div().h(high).w(width).rounded(radius.mark).bg(t.selected);
  if (view.view.layout === "list") return v_flex().id("tickets-loading").role("status").accessibility_label("Loading tickets").w_full().max_w(size.pageMax).mx("auto").py(4)
    .children([46, 60, 38, 52, 44, 30, 56, 40].map(width => line(12).h(size.row).px(16).child(block(14, 14)).child(block(36, 10)).child(block(width + "%", 10))));
  const { columns, hidden } = layBoard(view, groupTickets([], view.view, contextOf(view)));
  return h_flex().id("tickets-loading").role("status").accessibility_label("Loading tickets").size_full().p(PAD).gap(GAP).overflow_hidden()
    .when(!columns.length && !hidden, el => el.child(block(88, 10)))
    .children(columns.map(({ group, width, folded }) => v_flex().flex_none().w(width).h_full().rounded(radius.card).bg(t.backdrop).px(INNER).gap(CARD_GAP)
      .child(line(8).h(HEAD).px(8).child(groupIcon(t, view, group)).when(!folded, el => el.child(block(56, 10))))
      .children(folded ? [] : [0, 1, 2].map(() => v_flex().flex_none().h(84).w_full().px(12).py(CARD_PAD).gap(10).rounded(radius.card).bg(t.raised).border_1().border_color(t.divider).child(block(28, 8)).child(block("80%", 10)).child(block("45%", 10))))))
    .when(hidden, el => el.child(v_flex().w(hidden.width).flex_none().h(HEAD).justify_center().child(block(88, 10))));
}
// The tickets of the view in their order, also before the Board is drawn.
export const boardOrder = view => view.list?.shown().length ? view.list.shown() : view.file ? [...new Set(boardGroups(view).flatMap(group => group.tickets.map(ticket => ticket.id)))] : [];
function strip(t, view, id, words, color, { label, run, close, tip } = {}) {
  return line(8).id(id).w_full().flex_none().min_h(size.filterBar).py(4).px(16).border_b_1().border_color(t.divider).role("status").tooltip(tip)
    .child(statusIcon(t, color === t.danger ? "error" : "warning")).child(text(t, words, "control", t.text).flex_1().min_w(0).whitespace_normal())
    .when(label, el => el.child(smallButton(t, view, id + "-act", label, (_, cx) => run(cx), "ghost")))
    .when(close, el => el.child(iconButton(t, view, id + "-close", uiIcon(t, "close", 14), "Dismiss", (_, cx) => { close(); cx.notify(); }, { small: true })));
}
export function boardStrips(t, view) {
  return [view.error && strip(t, view, "tickets-error", "Cannot read tickets" + (view.items ? ". These are the last ones read." : ""), t.danger, { label: "Retry", tip: view.error, run: cx => view.refresh(cx) }),
    view.closeNotice && strip(t, view, "tickets-notice", view.closeNotice, t.attention, { close: () => { view.closeNotice = null; } }),
    view.failures && strip(t, view, "tickets-failures", view.failures.map(({ id, reason }) => `${id}: ${reason}`).join(" · "), t.danger, { close: () => { view.failures = null; } })].filter(Boolean);
}
function content(t, view, live) {
  if (!view.items) return view.error ? div() : outlines(t, view);
  // Nothing is on screen: the keys and the selection bar must not act on the tickets drawn before.
  const middle = el => { view.list.set([[]]); return v_flex().size_full().justify_center().pb(64).child(el); };
  if (!view.file.length) return middle(emptyState(t, { icon: "board", title: "No tickets yet", text: "Tell your lead what to build, or write a ticket.", action: smallButton(t, view, "tickets-first", "New ticket", (_, cx) => view.newTicket(cx), "secondary", uiIcon(t, "plus", 14)), keys: "c" }));
  const list = view.view.layout === "list", groups = boardGroups(view);
  if ((view.view.filters.length || view.search) && !groups.some(group => group.tickets.length))
    return middle(emptyState(t, { icon: "filter", title: "No ticket matches", action: smallButton(t, view, "tickets-clear", "Clear filters", (_, cx) => clearFilters(view, cx), "secondary"), keys: "shift-f" }));
  if (list && !groups.length) return middle(emptyState(t, { icon: "check", title: view.view.view === "backlog" ? "The backlog is empty" : "Nothing open", keys: "c", text: "Closed tickets are under All." }));
  return (list ? listView : columnsView)(t, view, live, groups);
}

// ── The page ──
export function boardPage(t, view, live) {
  view.drawn = { theme: t, live };
  const { current } = view, project = view.root.split("/").at(-1);
  const frame = parts => pageFrame(t, view, parts).id("tickets-page")
    .on_size_change(({ width, height }, cx) => {
      const w = Math.round(width / zoomOf()), h = Math.round(height / zoomOf());
      if (view.pageWidth !== w || view.pageHeight !== h) { Object.assign(view, { pageWidth: w, pageHeight: h }); cx.notify(); }
    }).when(view.draft, el => el.child(draftDialog(t, view, { height: view.pageHeight, project }))).when(view.keys, el => el.child(view.keys.hint(t)));
  if (current && !current.peek) return frame(ticketPage(t, view, live, view.pageWidth || 1200));
  const drag = view.drag, body = v_flex().id("tickets-viewport").relative().flex_1().min_w(0).min_h(0).overflow_hidden()
    .on_size_change(({ width, height }, cx) => {
      const zoom = zoomOf(), w = Math.round(width / zoom), h = Math.round(height / zoom);
      if (view.width === w && view.height === h) return;
      Object.assign(view, { width: w, height: h, drag: null, move: null });
      cx.notify();
    }).child(content(t, view, live));
  if (drag) body.on_window_mouse_move((e, cx) => moveDrag(view, e, cx)).on_window_mouse_up("left", (e, cx) => releaseDrag(view, e, cx));
  if (drag?.active) body.cursor_grabbing().child(liftedCard(t, view, drag, dragPlace(drag), live, drag.ids.length));
  if (view.move) body.child(movingCard(t, view, live));
  const main = v_flex().relative().size_full().min_h(0).children(boardStrips(t, view)).child(body).children([!current && selectionBar(view, t)].filter(Boolean));
  // Checked tickets that a filter hides still need a place for their menus.
  if (!current && view.list.place(view.list.cursor) == null) main.child(div().absolute().top(40).left("40%").children(ticketMenus(t, view)));
  // Over the page, which keeps its size.
  if (current) main.child(div().id("ticket-sheet").absolute().top(0).right(0).bottom(0).w(sheetWidth(view)).border_l_1().border_color(t.stroke).shadow_lg().child(ticketSheet(t, view, live)));
  return frame({ header: boardHeader(view, t), filters: filterBar(view, t), body: main });
}

/* ── Moving a card ── Herdr has no drag between elements, so the page follows the pointer from the press to the release, and
 * only then. view.drag is the press: { id, ids, face, from, grab, width, height, x, y, active }. */
function cardColumns(columns) {
  const keys = new Map();
  for (const { key, faces } of columns) for (const { ticket } of faces) keys.set(ticket.id, key);
  return keys;
}
function pressCard(view, columns, { id, hit, mods }, e, cx) {
  view.dragged = false;
  if (mods.shift || mods.platform || mods.control || onMore(hit, view)) return;
  const checked = view.list.checked.has(id) ? view.list.shown().filter(other => view.list.checked.has(other)) : [id];
  const was = cardColumns(columns);
  view.drag = { id, ids: checked, was, face: hit.face, from: was.get(id), start: e.position, grab: { x: hit.x, y: hit.y }, width: hit.width, height: hit.face.height };
  cx.notify();
}
function pointDrag(drag, e) {
  const zoom = zoomOf(), at = e.local_position;
  if (at && e.bounds) Object.assign(drag, { x: at.x / zoom, y: at.y / zoom });
}
function moveDrag(view, e, cx) {
  const { drag } = view;
  if (!drag) return;
  // A release outside the window can leave only an unpressed move on return.
  if (e.pressed_button !== "left") return cancelDrag(view, cx);
  pointDrag(drag, e);
  if (!drag.active) {
    if (Math.hypot(e.position.x - drag.start.x, e.position.y - drag.start.y) < DRAG_PX) return;
    drag.active = view.dragged = true;
    view.move = view.overCard = null;
    view.list.focus(drag.id, cx, { ring: false });
    (view.owner?.keys ?? view.keys)?.focus(); // for Esc
    stepDrag(view, drag, cx);
  }
  // A redraw repaints the whole window. Draw the latest position, at most about 30 times a second.
  const wait = drag.drawnAt + DRAG_FRAME_MS - Date.now();
  if (drag.waiting) return;
  if (!(wait > 0)) { drag.drawnAt = Date.now(); cx.notify(); return; }
  drag.waiting = true;
  cx.timer.after(wait, cx => {
    if (view.drag !== drag) return;
    drag.waiting = false;
    drag.drawnAt = Date.now();
    cx.notify();
  });
}
// A pointer at rest sends no moves: scroll near the edges and notice a lost window from here.
function stepDrag(view, drag, cx) {
  cx.timer.after(DRAG_STEP_MS, cx => {
    if (view.drag !== drag) return;
    if (window.is_window_active()) drag.inWindow = true;
    else if (drag.inWindow) return cancelDrag(view, cx);
    const moved = scrollDrag(view, drag);
    // The new offset is known after the next layout: draw once more to light up the column now under the pointer.
    if (moved || drag.scrolled) cx.notify();
    drag.scrolled = moved;
    stepDrag(view, drag, cx);
  });
}
// Scroll handles only reveal a whole child, so go one column or one card at a time.
function scrollDrag(view, drag) {
  const laid = layBoard(view), high = bodyHeight(view), column = laid.columns.find(c => c.key === dropOn(view, drag)?.key), x0 = scrolled(view);
  const reveal = (handle, boxes, room, toEnd, toStart) => {
    let index = -1;
    if (toEnd) index = boxes.findIndex(([, end]) => end > room + 1);
    else if (toStart) boxes.forEach(([start], i) => { if (start < -1) index = i; });
    if (index >= 0) handle?.scroll_to_item(index);
    return index >= 0;
  };
  const wide = [...laid.columns, ...(laid.hidden ? [laid.hidden] : [])];
  const across = reveal(view.boardScroll, wide.map(c => [c.left - x0, c.left + c.width - x0]), view.width, drag.x > view.width - DRAG_EDGE, drag.x < DRAG_EDGE);
  if (!column || column.folded) return across;
  const top = columnTop(view, column.key);
  return reveal(view.columnScrolls.get(column.key), column.tops.map((y, i) => [y - top, y + column.faces[i].height - top]), high, drag.y > PAD + HEAD + high - DRAG_EDGE, drag.y < PAD + HEAD + DRAG_EDGE) || across;
}
// The column or the hidden row under the pointer: { key, group, at }. at is where the card will be, set by the order.
function dropOn(view, { id, ids, x, y, from }) {
  if (!(x >= 0 && x <= view.width && y >= 0 && y <= (view.height || Infinity))) return null;
  const { columns, hidden } = layBoard(view), left = x + scrolled(view);
  const row = hidden && left >= hidden.left - GAP / 2 && hidden.groups[Math.floor((y - PAD - HEAD) / size.compactRow)];
  if (row) return { key: row.key, group: row };
  const column = columns.find(c => left >= c.left - GAP / 2 && left < c.left + c.width + GAP / 2);
  if (!column) return null;
  if (column.key === from || column.folded) return { key: column.key, group: column.group };
  const ticket = view.byId.get(id), moved = ticket && changed(shownTicket(view, ticket), column.group.patch);
  // In the order of the file, which settles what is left equal.
  const places = new Map(view.file.map((other, i) => [other.id, i])), others = column.faces.map(face => face.ticket).filter(other => !ids.includes(other.id));
  const next = moved && orderTickets([...others, moved].sort((a, b) => places.get(a.id) - places.get(b.id)), view.view.order).findIndex(other => other.id === id);
  const after = others[next];
  return { key: column.key, group: column.group, at: moved ? after ? column.faces.findIndex(face => face.ticket.id === after.id) : column.faces.length : null };
}
const dragPlace = ({ x, y, grab }) => ({ left: x - grab.x, top: y - grab.y });
function releaseDrag(view, e, cx) {
  const { drag } = view;
  if (!drag) return;
  if (!drag.active) { view.drag = null; cx.notify(); return; } // a click
  pointDrag(drag, e);
  const drop = dropOn(view, drag);
  if (!drop || drop.key === drag.from) return cancelDrag(view, cx);
  view.drag = null;
  requestChange(view, drag.ids, drop.group.patch, cx);
  glide(view, drag, cx);
  cx.notify();
}
export function cancelDrag(view, cx) {
  const { drag } = view;
  view.drag = null;
  if (drag?.active) glide(view, drag, cx);
  cx.notify();
}
// The tickets changed under a drag: keep the card up to date, or let go of a ticket that moved or left.
export function followDrag(view, cx) {
  const { drag } = view;
  if (!drag) return;
  const { columns } = layBoard(view), column = columns.find(c => c.faces.some(face => face.ticket.id === drag.id));
  const now = cardColumns(columns), moved = drag.ids.find(id => now.get(id) !== drag.was.get(id));
  if (column?.key === drag.from && !moved) { drag.face = column.faces.find(face => face.ticket.id === drag.id); return; }
  if (drag.active) view.tell({ text: `${moved || drag.id} changed meanwhile, so nothing was moved`, failed: true }, cx);
  view.drag = null;
  cx.notify();
}
// Slide a card from where it was let go to its place, the new one or the old one.
function glide(view, drag, cx) {
  if (view.drawn.theme.reducedMotion) return;
  const { columns } = layBoard(view), column = columns.find(c => c.faces.some(face => face.ticket.id === drag.id));
  if (!column) return;
  const at = column.faces.findIndex(face => face.ticket.id === drag.id), top = column.tops[at] - columnTop(view, column.key);
  if (top < -column.faces[at].height || top > bodyHeight(view)) return; // out of sight
  const move = view.move = { face: column.faces[at], before: dragPlace(drag), after: { left: column.left + INNER - scrolled(view), top: PAD + HEAD + top }, width: column.width - INNER * 2 };
  cx.timer.after(16, cx => {
    if (view.move !== move) return;
    move.started = true;
    cx.notify();
    cx.timer.after(motionMs.move, cx => { if (view.move === move) { view.move = null; cx.notify(); } });
  });
}
function liftedCard(t, view, { face, width, height }, { left, top }, live, count = 1) {
  return div().id("tickets-lifted").absolute().left(left).top(top).w(width).h(height).rounded(radius.card).opacity(0.9).shadow_lg().child(cardFace(t, view, face, live, { lifted: true }))
    .when(count > 1, el => el.child(line(0).absolute().top(-8).right(-8).h(20).min_w(20).px(6).justify_center().rounded(10).bg(t.text).child(text(t, count, "micro", t.panel).font_medium())));
}
function movingCard(t, view, live) {
  const { face, before, after, started, width } = view.move, layer = liftedCard(t, view, { face, width, height: face.height }, started ? after : before, live);
  transition(t, layer, "top", "move");
  return transition(t, layer, "left", "move");
}
