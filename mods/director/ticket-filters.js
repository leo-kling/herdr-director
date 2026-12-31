// Which tickets the Board and the List show, and in what order: the saved view, filters, search, groups. Nothing here reads
// or writes a ticket. ctx is what a ticket does not carry: { members: the team, decisionOf(ticket): its waiting decision }.
import { boardPages } from "./director.js";
import { OWNERS, PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL, closed } from "./ticket-model.js";

export const VIEWS = {
  open: ["Open", STATUSES.filter(s => !closed(s))],
  active: ["Active", ["todo", "doing", "blocked", "review"]],
  backlog: ["Backlog", ["backlog"]],
  all: ["All", STATUSES],
};
export const GROUPS = [["status", "Status"], ["owner", "Owner"], ["priority", "Priority"], ["label", "Label"], ["none", "None"]];
export const ORDERS = [["priority", "Priority"], ["newest", "Newest"], ["changed", "Last change"], ["estimate", "Estimate"]];
export const SHOWN = [["id", "ID"], ["priority", "Priority"], ["labels", "Labels"], ["estimate", "Estimate"], ["age", "Age"],
  ["owner", "Owner"], ["comments", "Comments"], ["external", "External"]];
const FIELDS = [["status", "Status"], ["priority", "Priority"], ["owner", "Owner"], ["member", "Teammate"], ["label", "Label"],
  ["kind", "Kind"], ["waiting", "Waiting on"], ["decision", "Has decision"], ["paused", "Paused"], ["external", "External"]];
const YES_NO = [["yes", "Yes"], ["no", "No"]];
const VERSION = 3;
// Closest to done first. The Board keeps the order of the work instead.
const LIST_STATUSES = ["review", "doing", "blocked", "todo", "backlog", "done", "canceled"];

const keys = pairs => pairs.map(([key]) => key);
const oneOf = (pairs, value) => keys(pairs).includes(value) ? value : pairs[0][0];
const texts = list => Array.isArray(list) ? [...new Set(list.filter(item => typeof item === "string"))] : [];
// The Board groups by what a drop can change.
export const boardGroup = view => ["label", "none"].includes(view.group) ? "status" : view.group;

/* The view saved for a project, whatever version wrote it. boardView is the page under the bar, layout how it shows tickets.
 * empty is null until the user chooses: the Board then shows empty columns, the List does not. showDone is the side panel's. */
export function viewOf(saved) {
  const old = saved && typeof saved === "object" ? saved : {}, kept = old.version === VERSION ? old : migrate(old);
  const page = ["board", "list"].includes(old.boardView) || boardPages.includes(old.boardView) ? old.boardView : null;
  const layout = ["board", "list"].includes(page) ? page : (kept.layout ?? old.ticketsView) === "list" ? "list" : "board";
  const filters = (Array.isArray(kept.filters) ? kept.filters : []).filter(f => keys(FIELDS).includes(f?.field) && texts(f.values).length);
  return {
    version: VERSION, boardView: page ?? layout, layout, showDone: old.showDone === true,
    view: Object.hasOwn(VIEWS, kept.view) ? kept.view : "open",
    group: oneOf(GROUPS, kept.group), order: oneOf(ORDERS, kept.order),
    empty: typeof kept.empty === "boolean" ? kept.empty : null,
    shown: Array.isArray(kept.shown) ? keys(SHOWN).filter(key => kept.shown.includes(key)) : keys(SHOWN),
    folded: texts(kept.folded), hiddenColumns: texts(kept.hiddenColumns),
    filters: filters.filter((f, i) => filters.findIndex(other => other.field === f.field) === i)
      .map(({ field, not, values }) => ({ field, not: not === true, values: texts(values) })),
  };
}

// Before version 3 a view was a set of columns, a set of owners and three switches.
function migrate(old) {
  const next = { filters: [] };
  if (Array.isArray(old.columns)) {
    const columns = STATUSES.filter(s => old.columns.includes(s)
      || (s === "blocked" && !old.columnsVersion && !old.columns.includes("canceled")));
    const same = Object.keys(VIEWS).find(key => VIEWS[key][1].join() === columns.join());
    next.view = same ?? (columns.some(closed) ? "all" : "open");
    if (!same && columns.length) next.hiddenColumns = VIEWS[next.view][1].filter(s => !columns.includes(s));
  }
  const owners = Array.isArray(old.owners) ? keys(OWNERS).filter(key => old.owners.includes(key)) : [];
  if (owners.length && owners.length < OWNERS.length) next.filters.push({ field: "owner", values: owners });
  if (old.onlyNow === true) next.filters.push({ field: "priority", values: ["now"] });
  if (old.hidePaused === true) next.filters.push({ field: "paused", values: ["no"] });
  if (old.hideWaiting === true) next.filters.push({ field: "waiting", values: [""] });
  return next;
}

export function readView(key) {
  try { return viewOf(JSON.parse(localStorage.getItem(key))); } catch { return viewOf(null); }
}

// Without case or accents.
const fold = text => String(text ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
// What makes two labels the same one, as in director-ticket: "resume" and "résumé" are two.
export const labelKey = name => String(name ?? "").normalize("NFC").toLowerCase();
const words = text => fold(text).split(/\s+/).filter(Boolean);
const labelsOf = ticket => (Array.isArray(ticket.labels) ? ticket.labels : []).filter(label => typeof label?.name === "string");
export const ownerKey = ({ assignee, member }) => assignee === "dev" && member ? "dev:" + member : assignee;
export const ownerPatch = key => key.startsWith("dev:") ? { assignee: "dev", member: key.slice(4) } : { assignee: key, member: null };

// What a ticket is worth for a filter. "" stands for nothing: no label, no teammate, no wait, no link. "none" is no priority.
const VALUE = {
  status: ticket => [ticket.status],
  priority: ticket => [ticket.priority ?? "none"],
  owner: ticket => [ticket.assignee, ownerKey(ticket)], // "Dev" also finds the tickets of every teammate
  member: ticket => [ticket.member || ""],
  label: ticket => labelsOf(ticket).length ? labelsOf(ticket).map(label => labelKey(label.name)) : [""],
  kind: ticket => [ticket.kind ?? "change"],
  waiting: ticket => ticket.waiting_on?.length ? ticket.waiting_on.map(id => id.startsWith("D-") ? "decision" : "ticket") : [""],
  decision: (ticket, ctx) => [ctx.decisionOf?.(ticket) ? "yes" : "no"],
  paused: ticket => [ticket.paused_at ? "yes" : "no"],
  external: ticket => [ticket.external?.provider ?? ""],
};

export const passes = (ticket, filters, ctx = {}) => filters.every(({ field, not, values }) =>
  VALUE[field](ticket, ctx).some(value => values.includes(value)) !== not);

export function found(ticket, search) {
  if (!search?.trim()) return true;
  const text = fold([ticket.id, ticket.title, ...labelsOf(ticket).map(label => label.name), ticket.external?.key].filter(Boolean).join("\n"));
  return words(search).every(word => text.includes(word));
}

// The tickets of a view. Search is not saved: it belongs to the moment.
export const shownTickets = (items, view, search = "", ctx = {}) => items.filter(ticket =>
  VIEWS[view.view][1].includes(ticket.status) && passes(ticket, view.filters, ctx) && found(ticket, search));

/* The fields a filter can use now with their values, for the menu: [{ field, label, values: [{ value, label, … }] }]. The extra
 * keys say what to draw beside a value: status, priority, member or color. A field no ticket has is not offered. */
export function filterFields(items, { members = [] } = {}) {
  const people = [...members];
  for (const { member } of items) if (member && !people.some(m => m.id === member)) people.push({ id: member, name: member });
  const labels = labelList(items), providers = [...new Set(items.map(ticket => ticket.external?.provider).filter(Boolean))].sort();
  const pairs = list => list.map(([value, label]) => ({ value, label }));
  const teammates = people.map(m => ({ label: m.name || m.id, member: m }));
  const values = {
    status: STATUSES.map(status => ({ value: status, label: STATUS_LABEL[status], status })),
    priority: [...PRIORITIES, "none"].map(priority => ({ value: priority, label: PRIORITY_LABEL[priority], priority })),
    owner: [...pairs(OWNERS), ...teammates.map(m => ({ ...m, value: "dev:" + m.member.id }))],
    member: people.length ? [...teammates.map(m => ({ ...m, value: m.member.id })), { value: "", label: "No teammate" }] : [],
    label: labels.length ? [...labels.map(({ name, color }) => ({ value: labelKey(name), label: name, color })), { value: "", label: "No label" }] : [],
    kind: pairs([["change", "Change"], ["investigation", "Investigation"]]),
    waiting: pairs([["ticket", "Another ticket"], ["decision", "Your answer"], ["", "Nothing"]]),
    decision: pairs(YES_NO), paused: pairs(YES_NO),
    external: providers.length ? [...providers.map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) })), { value: "", label: "Not linked" }] : [],
  };
  return FIELDS.filter(([field]) => values[field].length).map(([field, label]) => ({ field, label, values: values[field] }));
}

// Every label of the project once, by name. The first color found wins, like in director-ticket.
export function labelList(items) {
  const known = new Map();
  for (const ticket of items) for (const label of labelsOf(ticket)) if (!known.has(labelKey(label.name))) known.set(labelKey(label.name), label);
  return [...known.values()].sort((a, b) => fold(a.name) < fold(b.name) ? -1 : 1);
}

// Typed on the first level of the menu: the values of every field at once, "sam" finds Owner · Sam.
export const findValues = (fields, search) => !words(search).length ? [] : fields.flatMap(({ field, label, values }) => values
  .filter(value => words(search).every(word => fold(`${label} ${value.label}`).split(/\s+/).some(part => part.startsWith(word))))
  .map(value => ({ ...value, field, fieldLabel: label })));

// The words of one part of the filter bar: { field: "Owner", is: "is not", values: "Sam, Mia" }.
export function filterWords({ field, not, values }, fields) {
  const known = fields.find(f => f.field === field)?.values ?? [];
  return { field: FIELDS.find(([key]) => key === field)[1], is: not ? "is not" : "is",
    values: values.map(value => known.find(v => v.value === value)?.label ?? value.replace(/^dev:/, "")).join(", ") };
}

// One part per field. Choosing a value again takes it out, and a part without values goes.
export function toggleFilter(view, field, value) {
  const part = view.filters.find(f => f.field === field) ?? { field, not: false, values: [] };
  const values = part.values.includes(value) ? part.values.filter(v => v !== value) : [...part.values, value];
  const filters = view.filters.filter(f => f !== part), at = view.filters.indexOf(part);
  if (values.length) filters.splice(at < 0 ? filters.length : at, 0, { ...part, values });
  // "Status is Done" under Open would only ever show an empty Board.
  const outside = field === "status" && !part.not && values.some(status => !VIEWS[view.view][1].includes(status));
  return { filters, ...(outside && { view: "all" }) };
}
export const flipFilter = (view, field) => ({ filters: view.filters.map(f => f.field === field ? { ...f, not: !f.not } : f) });
export const dropFilter = (view, field) => ({ filters: view.filters.filter(f => f.field !== field) });

// What a new ticket starts with: the filters that leave a single choice, so it shows where it was created.
export function filterPresets(view, items) {
  const patch = {};
  for (const { field, not, values } of view.filters) {
    if (not || values.length !== 1) continue;
    const [value] = values;
    if (field === "owner") Object.assign(patch, ownerPatch(value));
    else if (field === "member" && value) Object.assign(patch, { assignee: "dev", member: value });
    else if (field === "label") patch.labels = labelList(items).filter(label => labelKey(label.name) === value);
    else if (field === "priority") patch.priority = value === "none" ? null : value;
    else if (["status", "kind"].includes(field)) patch[field] = value;
  }
  // "now" asks the lead to start: it cannot wait in the backlog.
  if (patch.priority === "now") patch.status ??= "todo";
  return patch;
}

const priorityRank = ticket => { const at = PRIORITIES.indexOf(ticket.priority); return at < 0 ? PRIORITIES.length : at; };
const later = (a, b) => String(b ?? "").localeCompare(String(a ?? "")); // UTC times as text
const number = ticket => Number(ticket.id.slice(2));
const COMPARE = {
  priority: (a, b) => priorityRank(a) - priorityRank(b),
  newest: (a, b) => later(a.created_at, b.created_at) || number(b) - number(a),
  changed: (a, b) => later(a.updated_at, b.updated_at) || number(b) - number(a),
  estimate: (a, b) => (a.estimate_min || Infinity) - (b.estimate_min || Infinity) || priorityRank(a) - priorityRank(b) || 0,
};
// items in the order of the file, which settles what is left equal: it is the lead's own order.
export const orderTickets = (items, order = "priority") => [...items].sort((a, b) => COMPARE[order](a, b) || 0);

/* The groups of a view in order: [{ key, label, tickets, patch, … }] with status, priority, member, owner or color for the icon.
 * patch is what dropping a ticket on the group or adding one there sets, null when it means nothing. tickets are already ordered. */
export function groupTickets(tickets, view, { members = [] } = {}) {
  const board = view.layout === "board", by = board ? boardGroup(view) : view.group, groups = [];
  const add = (key, label, extra) => groups.push({ key, label, tickets: [], patch: null, ...extra });
  let place; // the key of a ticket's group
  if (by === "status") {
    for (const status of board ? STATUSES : LIST_STATUSES)
      if (VIEWS[view.view][1].includes(status)) add(status, STATUS_LABEL[status], { status, patch: { status } });
    place = ticket => ticket.status;
  } else if (by === "priority") {
    for (const priority of [...PRIORITIES, "none"])
      add(priority, PRIORITY_LABEL[priority], { priority, patch: { priority: priority === "none" ? null : priority } });
    place = ticket => ticket.priority ?? "none";
  } else if (by === "owner") {
    const gone = [...new Set(tickets.filter(t => t.assignee === "dev" && t.member && !members.some(m => m.id === t.member)).map(t => t.member))];
    add("lead", "Lead", { owner: "lead", patch: ownerPatch("lead") });
    for (const member of [...members, ...gone.map(id => ({ id, name: id }))])
      add("dev:" + member.id, member.name || member.id, { owner: "dev", member, patch: ownerPatch("dev:" + member.id) });
    add("dev", "Dev", { owner: "dev", patch: ownerPatch("dev") });
    add("user", "You", { owner: "user", patch: ownerPatch("user") });
    place = ownerKey;
  } else if (by === "label") {
    // A ticket shows once, under its first label: one row, one cursor, one check mark.
    const first = tickets.map(ticket => ({ labels: labelsOf(ticket).slice(0, 1) }));
    for (const label of labelList(first)) add("label:" + labelKey(label.name), label.name, { color: label.color, patch: { labels: [label] } });
    add("label:", "No label", { patch: { labels: [] } });
    place = ticket => "label:" + labelKey(labelsOf(ticket)[0]?.name);
  } else {
    add("all", null);
    place = () => "all";
  }
  const byKey = new Map(groups.map(group => [group.key, group]));
  for (const ticket of tickets) byKey.get(place(ticket))?.tickets.push(ticket);
  return (view.empty ?? board) ? groups : groups.filter(group => group.tickets.length);
}
