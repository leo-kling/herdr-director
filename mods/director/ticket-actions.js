// What the user does to one ticket or several, wherever they are shown: the menus of the properties, the menu of actions, the
// reason a status asks for and the message that follows. view is the TicketsPart, and it saves with changeTickets().
import { v_flex } from "gpui-base";
import { avatar, avatarColor, button, createInput, input, labelDot, line, menu, menuOpen, openMenu, openPopover, closePopover, popover, popoverOpen, priorityIcon, statusIcon, text, uiIcon } from "./components.js";
import { teamOf } from "./team.js";
import { PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL, changeRefused, changeTickets, closed, commentError, commentRequired, hasDev, keepsRunning, shownTicket } from "./ticket-model.js";
import { openOutside, opens, outsideOf } from "./ticket-request.js";
import { labelKey, labelList, ownerKey, ownerPatch } from "./ticket-filters.js";
import { duration } from "./terms.js";

const REASON = "tickets-reason";
export const SET = "tickets-set-", MORE = "tickets-more"; // the ids of the menus
const YOU = { id: "you", name: "You", avatar: { color: "#6B7686" } };

export const membersOf = view => teamOf(view.teamRoot)?.members || [];
// The router of the tab, or the one the part made for itself.
export const keysOf = view => view.owner?.keys ?? view.keys;
export const askingNow = view => popoverOpen(view) === REASON ? view.asking : null;
// The tickets an action is for, as they show now.
const ticketOf = (view, id) => {
  const ticket = view.byId?.get(id);
  return ticket?.status && shownTicket(view, ticket);
};
const ticketsOf = (view, ids) => ids.map(id => ticketOf(view, id)).filter(Boolean);
const all = (list, test) => list.length > 0 && list.every(test);
export const countWords = (count, word = "ticket") => `${count} ${word}${count === 1 ? "" : "s"}`;
export const actedOn = ids => ids.length === 1 ? ids[0] : countWords(ids.length);

// Lead and team are roles, a teammate and you are people.
export function ownerIcon(t, { assignee, member }, view, size = 16) {
  if (assignee === "user") return avatar(t, YOU, size);
  const who = assignee === "dev" && member && (membersOf(view).find(m => m.id === member) ?? { id: member, name: member });
  return who ? avatar(t, who, size) : uiIcon(t, assignee === "lead" ? "lead" : "team", size);
}

const choices = {
  status: (view, tickets) => STATUSES.map(status => ({ id: status, label: STATUS_LABEL[status], icon: t => statusIcon(t, status),
    checked: all(tickets, ticket => ticket.status === status), patch: { status } })),
  priority: (view, tickets) => [...PRIORITIES, "none"].map(priority => {
    const patch = { priority: priority === "none" ? null : priority }, refused = tickets.length === 1 && changeRefused(tickets[0], patch);
    return { id: priority, label: PRIORITY_LABEL[priority], icon: t => priorityIcon(t, priority), patch, hint: priority === "now" ? "Tells the lead" : "",
      checked: all(tickets, ticket => (ticket.priority ?? "none") === priority), ...(refused && { disabled: true, tip: refused }) };
  }),
  owner: (view, tickets) => [["lead", "Lead"], ["dev", "Dev", "The lead decides"], ...membersOf(view).filter(m => m.active !== false || tickets.some(ticket => ticket.member === m.id)).map(m => ["dev:" + m.id, m.name, m.role]), ["user", "You"]]
    .map(([key, label, hint]) => ({ id: key, label, hint, icon: t => ownerIcon(t, ownerPatch(key), view), patch: ownerPatch(key),
      checked: all(tickets, ticket => ownerKey(ticket) === key) })),
  labels(view, tickets) {
    const same = (a, b) => labelKey(a.name) === labelKey(b.name), of = ticket => ticket.labels || [];
    const known = labelList(view.file ?? []), typed = view.directorMenu?.input?.value().trim() || "";
    const item = (label, more) => {
      const on = all(tickets, ticket => of(ticket).some(l => same(l, label)));
      return { id: label.name, label: label.name, icon: () => labelDot(label), checked: on,
        patch: ticket => ({ labels: on ? of(ticket).filter(l => !same(l, label)) : of(ticket).some(l => same(l, label)) ? of(ticket) : [...of(ticket), label] }), ...more };
    };
    const fresh = typed && !known.some(label => labelKey(label.name) === labelKey(typed));
    return [...known.map(label => item(label)), ...(fresh ? [item({ name: typed, color: avatarColor({ name: typed }) },
      { id: "new", label: `Create "${typed}"`, icon: "plus", checked: false })] : [])];
  },
  // Minutes of a dev, typed or picked.
  estimate(view, [ticket]) {
    const typed = view.directorMenu?.input?.value().trim() || "", now = ticket.estimate_min ?? null, own = /^[1-9]\d{0,5}$/.test(typed) ? [Number(typed)] : [];
    const item = minutes => ({ id: minutes, label: duration(minutes), keywords: `${minutes} minutes`, checked: minutes === now, patch: { estimate_min: minutes } });
    return [...own, ...[5, 10, 15, 20, 30, 45, 60, 90, 120, 180].filter(minutes => !own.includes(minutes))].map(item)
      .concat(now == null ? [] : [{ id: "none", label: "No estimate", icon: "close", patch: { estimate_min: null } }]);
  },
  // The ones it has first, even closed, then the open tickets.
  depends(view, [ticket]) {
    const has = ticket.depends_on || [], file = view.file ?? [];
    const known = [...has.map(id => view.byId?.get(id) ? { ...view.byId.get(id), id } : { id, title: "" }), ...file.filter(other => !closed(other.status) && other.id !== ticket.id && !has.includes(other.id))];
    return known.map(other => ({ id: other.id, label: `${other.id} ${other.title || ""}`.trim(), icon: t => statusIcon(t, other.status), checked: has.includes(other.id),
      patch: ({ depends_on: now = [] }) => ({ depends_on: now?.includes(other.id) ? now.filter(id => id !== other.id) : [...now || [], other.id] }) }));
  },
  kind: (view, [ticket]) => [["change", "Code change", "Ends with code to review"], ["investigation", "Investigation", "Ends with a report"]].map(([kind, label, hint]) => {
    const refused = ticket.id && changeRefused(ticket, { kind });
    return { id: kind, label, hint, icon: kind === "change" ? "branch" : "file", checked: (ticket.kind ?? "change") === kind, patch: { kind }, ...(refused && { disabled: true, tip: refused }) };
  }),
};
export const PROPERTY_LABEL = { status: "Status", priority: "Priority", owner: "Owner", labels: "Labels", estimate: "Estimate", depends: "Depends on", kind: "Kind" };
// The ones with a letter, for one ticket or several.
export const PROPERTY_KEY = { status: "s", priority: "p", owner: "a", labels: "l" };
const SEARCHED = ["owner", "labels", "estimate", "depends"], MULTI = ["labels", "depends"];
const NOTHING = { labels: "Type a name to create a label", estimate: "Type a number of minutes", depends: "No open ticket matches" };
/* The menu of a property, for menu(). tickets(): { id, … } as they show now, or the values of a new one, which has no id.
 * onPick(patch, cx), where patch can be a function of the ticket. */
export const propertyMenu = (view, name, tickets, onPick) => ({ search: SEARCHED.includes(name), multi: MULTI.includes(name), empty: NOTHING[name],
  items: () => choices[name](view, tickets()), onPick: (item, cx) => onPick(item.patch, cx) });

// Ask what the change needs first: a reason, or a yes when a live dev keeps running. Then save it. Canceling stops the devs: say so.
export function requestChange(view, ids, patch, cx) {
  if (view.error) return view.tell({ text: "Wait until tickets can be read again", failed: true }, cx);
  const tickets = typeof patch === "function" ? [] : ticketsOf(view, ids).filter(ticket => !changeRefused(ticket, patch));
  const reason = !patch.comment && tickets.some(ticket => commentRequired(ticket.status, patch.status ?? ticket.status));
  const cancel = patch.status === "canceled";
  const running = patch.confirmed ? [] : tickets.filter(ticket => cancel ? !closed(ticket.status) && hasDev(view, ticket) : keepsRunning(view, ticket, patch.status));
  if (!reason && (cancel || !running.length)) return changeTickets(view, ids, patch, cx);
  // A ticket already there keeps its first reason.
  askFirst(view, reason ? tickets.filter(ticket => ticket.status !== patch.status).map(ticket => ticket.id) : ids, patch, { reason, running: running.length }, cx);
}

function askFirst(view, ids, patch, { reason, running }, cx) {
  const last = view.asking, same = last?.reason && last.patch.status === patch.status && String(last.ids) === String(ids), refused = view.unsaid?.get(ids[0]);
  const typed = same ? view.directorInputs?.get(REASON)?.value() : refused?.status === patch.status ? refused.comment : "";
  view.asking = { ids, patch, reason, running, was: ids.map(id => ticketOf(view, id)?.status) };
  if (!ids.includes(view.list?.cursor)) view.list?.focus(ids[0], cx, { ring: false });
  const field = reason && createInput(view, REASON, { value: typed || "", placeholder: patch.status === "blocked" ? "What does it wait for?" : "Why?",
    onSubmit: (_, cx) => answerReason(view, cx) });
  openPopover(view, REASON, cx, { back: keysOf(view)?.handle });
  if (field) field.focus();
}
// Its dev turned out to be running, seen only while saving.
export const confirmChange = (view, ids, patch, cx) => askFirst(view, ids, patch, { reason: false, running: ids.length }, cx);

function answerReason(view, cx) {
  const { ids, patch, reason, running } = view.asking, comment = reason ? view.directorInputs.get(REASON).value().trim() : "";
  if (reason && commentError(comment, null, patch.status)) return;
  if (view.error) return view.tell({ text: view.locked, failed: true }, cx);
  const moved = ids.find((id, i) => ticketOf(view, id)?.status !== view.asking.was[i]);
  view.asking = null;
  closePopover(view, cx);
  if (moved) {
    if (comment) (view.unsaid ??= new Map()).set(ids[0], { ...patch, comment });
    return view.tell({ text: `${moved} changed meanwhile, so nothing was moved`, failed: true }, cx);
  }
  changeTickets(view, ids, { ...patch, ...(comment && { comment }), ...(running && { confirmed: true }) }, cx);
}

export function reasonPopover(t, view) {
  return popover(t, view, REASON, { label: "Reason", width: 320, content(close) {
    const { ids, patch, reason, running } = view.asking, what = actedOn(ids), cancel = patch.status === "canceled";
    const typed = reason ? view.directorInputs.get(REASON).value() : "", error = reason && commentError(typed, null, patch.status);
    const send = cx => answerReason(view, cx);
    return v_flex().w_full().gap(12).on_key_down((e, cx) => {
      if (reason || e.key !== "enter" || e.is_held) return;
      cx.stop_propagation();
      send(cx);
    }).child(text(t, cancel ? `Cancel ${what}` : `Move ${what} to ${STATUS_LABEL[patch.status]}`, "control", t.text).font_medium())
      .when(running, el => el.child(text(t, cancel ? ids.length === 1 ? "Director tries to stop the turn and its background commands. The copy and branch stay." : "Director tries to stop the turns and their background commands. Copies and branches stay."
        : running === 1 ? "Its dev is still running. It keeps running after this." : `${countWords(running, "dev")} are still running. They keep running after this.`,
        "small", t.attention).whitespace_normal()))
      .when(reason, el => el.child(input(t, view, REASON, { label: "Reason", error: Boolean(typed.trim() && error) })))
      .when(typed.trim() && error, el => el.child(text(t, error, "small", t.danger).whitespace_normal()))
      .child(line(8).justify_end().child(button(t, view, REASON + "-back", cancel ? "Keep" : "Cancel", (_, cx) => close(cx), "ghost"))
        .child(button(t, view, REASON + "-send", cancel ? "Cancel " + (ids.length === 1 ? "ticket" : "tickets") : "Move", error ? null : (_, cx) => send(cx),
          cancel ? "danger" : "primary", null, { tip: error && !typed.trim() ? "Write a reason first" : undefined })));
  } });
}

// Every action on tickets, for the menu of a card or of the open ticket and for the command menu: { id, label, icon, keys, run, items }.
export function ticketActions(view, ids, back) {
  const tickets = ticketsOf(view, ids), one = tickets.length === 1 ? tickets[0] : null, run = patch => cx => requestChange(view, ids, patch, cx);
  if (!tickets.length) return [];
  const submenu = name => ({ id: name, label: PROPERTY_LABEL[name], icon: { status: t => statusIcon(t, one?.status ?? "todo"), priority: t => priorityIcon(t, one?.priority ?? null),
    owner: t => one ? ownerIcon(t, one, view) : uiIcon(t, "team"), labels: "label" }[name], keys: PROPERTY_KEY[name],
    ...(name === "labels" ? { run: cx => openProperty(view, name, cx, { ids, back }) } : { items: () => choices[name](view, ticketsOf(view, ids)).map(item => ({ ...item, run: run(item.patch) })) }) });
  const live = tickets.filter(ticket => !closed(ticket.status)), paused = live.filter(ticket => ticket.paused_at);
  const pausable = live.filter(ticket => !ticket.paused_at && !changeRefused(ticket, { paused: true }));
  const decision = one && view.pendingDecision(one);
  return [
    ...(one && view.current?.id !== one.id ? [{ id: "open", label: "Open", icon: "panel", keys: "enter", run: cx => view.openTicket(one.id, cx) }] : []),
    ...(one && view.current?.id === one.id ? [{ id: "edit", label: "Edit title and description", icon: "note", keys: "e", run: cx => view.editTicket("title", cx) }] : []),
    ...(one ? [{ id: "comment", label: "Comment", icon: "comment", keys: "m", run: cx => view.openTicket(one.id, cx, { comment: true }) }] : []),
    ...(decision ? [{ id: "decision", label: "Show its question", icon: "choice", run: cx => view.showDecision(decision, cx) }] : []),
    ...(one ? outsideOf(one) : []).filter(opens).map(about => ({ id: "outside-" + about.kind, label: about.open ? `Open the conversation ${about.open}` : `Open ${about.name} in the browser`, icon: about.open ? "a2a" : "external",
      run: cx => openOutside(about, cx, view) })),
    ...(one ? ["-"] : []), ...Object.keys(PROPERTY_KEY).map(submenu), "-",
    ...(live.some(ticket => ticket.priority !== "now") ? [{ id: "force", label: "Force now", icon: "sparkle", keywords: "priority urgent start", run: run({ priority: "now" }) }] : []),
    ...(pausable.length ? [{ id: "pause", label: "Pause", icon: "pause", run: cx => requestChange(view, pausable.map(ticket => ticket.id), { paused: true }, cx) }] : []),
    ...(paused.length ? [{ id: "resume", label: "Resume", icon: "play", run: cx => requestChange(view, paused.map(ticket => ticket.id), { paused: false }, cx) }] : []),
    { id: "copy", label: one ? "Copy ID" : "Copy IDs", icon: "note", run(cx) { cx.write_to_clipboard(ids.join(" ")); view.tell({ text: `${ids.join(", ").slice(0, 60)} copied` }, cx); } },
    ...(tickets.some(ticket => ticket.status !== "canceled") ? ["-", { id: "cancel", label: one ? "Cancel ticket" : "Cancel tickets", icon: "close", danger: true, run: run({ status: "canceled" }) }] : []),
  ];
}

// From a letter. False when there is no ticket to act on, so that the key stays free.
export function openProperty(view, name, cx, options) { return openFor(view, SET + name, cx, options); }
export function openActions(view, cx, options) { return openFor(view, MORE, cx, options); }
function openFor(view, id, cx, { ids = view.targetIds(), back } = {}) {
  if (!ids.length) return false;
  if (view.list && !view.list.place(view.list.cursor)) view.list.focus(ids[0], cx, { ring: false });
  view.acting = ids;
  openMenu(view, id, cx, { back: back ?? keysOf(view)?.handle });
}

// The menus without a trigger, to draw where the cursor is. An open one stays on the tickets it was opened for: a read, or its own
// choice, can take them out of the view and move the cursor to another ticket.
export function ticketMenus(t, view) {
  const ids = menuOpen(view) && view.acting || view.targetIds();
  const panel = view.layout === "panel" ? { quiet: true, width: Math.max(200, Math.min(240, (view.list.width || 256) - 16)) } : {};
  const property = name => menu(t, view, SET + name, { ...panel, label: `${PROPERTY_LABEL[name]} of ${actedOn(ids)}`,
    ...propertyMenu(view, name, () => ticketsOf(view, ids), (patch, cx) => requestChange(view, ids, patch, cx)) });
  const actions = menu(t, view, MORE, { width: 240, ...panel, label: `Actions on ${actedOn(ids)}`, search: false,
    items: () => ticketActions(view, ids, view.directorMenu.back) });
  return [...Object.keys(PROPERTY_KEY).map(property), actions, reasonPopover(t, view)];
}
