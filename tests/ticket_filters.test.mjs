// Which tickets the Board and the List show, in what order, and what a saved view becomes.
import test from "node:test";
import assert from "node:assert/strict";
import { boardPages } from "../mods/director/director.js";
import { moduleSource } from "./director-host.js";

const storage = new Map();
const f = Function("boardPages", "localStorage", moduleSource("tickets") + `
  return { viewOf, readView, passes, found, shownTickets, filterFields, findValues, filterWords, toggleFilter, flipFilter, dropFilter,
    filterPresets, orderTickets, groupTickets, labelList }`)(boardPages, { getItem: key => storage.get(key) ?? null });
const at = n => `2026-12-${String(n).padStart(2, "0")}T10:00:00Z`;
const ticket = (n, extra = {}) => ({ id: "T-" + n, title: "Task " + n, status: "todo", assignee: "lead", created_at: at(1), updated_at: at(1), ...extra });
const ids = items => items.map(item => item.id).join(" ");
const sam = { id: "sam", name: "Sam" }, mia = { id: "mia", name: "Mia" }, members = [sam, mia];
const view = changes => f.viewOf({ version: 3, ...changes });
const only = (field, values, not = false) => view({ view: "all", filters: [{ field, not, values }] });

test("a first view shows open tickets on the Board by status and priority, with every property", () => {
  assert.deepEqual(f.viewOf(null), { version: 3, boardView: "board", layout: "board", showDone: false, view: "open",
    group: "status", order: "priority", empty: null, shown: ["id", "priority", "labels", "estimate", "age", "owner", "comments", "external"],
    folded: [], hiddenColumns: [], filters: [] });
  storage.set("broken", "{");
  assert.deepEqual(f.readView("broken"), f.viewOf(null));
  assert.deepEqual(f.readView("missing"), f.viewOf(null));
});

test("a view saved before version 3 keeps its page, layout, columns, owners and switches", () => {
  const migrated = f.viewOf({ boardView: "team", ticketsView: "list", columnsVersion: 2, columns: ["todo", "doing", "blocked", "review"],
    owners: ["dev"], onlyNow: true, hidePaused: true, hideWaiting: true, showDecisions: true, showDone: true, boardWidth: "auto" });
  assert.deepEqual([migrated.boardView, migrated.layout, migrated.view, migrated.showDone], ["team", "list", "active", true]);
  assert.deepEqual(migrated.filters, [{ field: "owner", not: false, values: ["dev"] }, { field: "priority", not: false, values: ["now"] },
    { field: "paused", not: false, values: ["no"] }, { field: "waiting", not: false, values: [""] }]);
  assert.ok(!("columns" in migrated || "boardWidth" in migrated));
  assert.deepEqual(f.viewOf(JSON.parse(JSON.stringify(migrated))), migrated, "reading it again changes nothing");

  const columns = (columns, extra = { columnsVersion: 2 }) => { const v = f.viewOf({ columns, ...extra }); return [v.view, v.hiddenColumns]; };
  assert.deepEqual(columns(["backlog", "todo", "doing", "blocked", "review"]), ["open", []]);
  assert.deepEqual(columns(["backlog"]), ["backlog", []]);
  assert.deepEqual(columns(["todo", "doing"]), ["open", ["backlog", "blocked", "review"]]);
  assert.deepEqual(columns(["doing", "done"]), ["all", ["backlog", "todo", "blocked", "review", "canceled"]]);
  assert.deepEqual(columns(["todo", "done"], {}), ["all", ["backlog", "doing", "review", "canceled"]], "Blocked came with the second version");
  assert.deepEqual(columns([]), ["open", []]);
  assert.deepEqual(f.viewOf({ owners: ["lead", "dev", "user"] }).filters, []);
  assert.deepEqual(f.viewOf({ owners: [] }).filters, [], "no owner at all showed nothing");
});

test("a damaged saved view falls back piece by piece", () => {
  const v = view({ boardView: "moon", layout: "list", view: "toString", group: "mood", order: 3, empty: "yes", shown: ["id", "mood", 4],
    folded: ["done", 7, "done"], filters: [{ field: "constructor", values: ["x"] }, { field: "owner", values: [] }, null,
      { field: "status", values: ["todo", 1] }, { field: "status", values: ["done"] }] });
  assert.deepEqual([v.boardView, v.layout, v.view, v.group, v.order, v.empty], ["list", "list", "open", "status", "priority", null]);
  assert.deepEqual([v.shown, v.folded, v.filters], [["id"], ["done"], [{ field: "status", not: false, values: ["todo"] }]]);
});

test("Now, High, Medium, Low, none, then the order of the file, without touching the input", () => {
  const items = Object.freeze([ticket(1), ticket(2, { priority: "low" }), ticket(3, { priority: "high" }), ticket(4, { priority: null, created_at: at(9) }),
    ticket(5, { priority: "now" }), ticket(6, { priority: "medium" }), ticket(7, { priority: "high" }), ticket(8, { priority: "urgent" })]);
  assert.equal(ids(f.orderTickets(items)), "T-5 T-3 T-7 T-6 T-2 T-1 T-4 T-8");
  assert.equal(items[0].id, "T-1");
});

test("the other orders: newest, last change, shortest estimate first", () => {
  const items = [ticket(1, { created_at: at(2), updated_at: at(9), estimate_min: 30 }), ticket(2, { created_at: at(5), updated_at: at(5) }),
    ticket(10, { created_at: at(5), updated_at: at(5), estimate_min: 10 }), ticket(3, { created_at: at(1), estimate_min: 30, priority: "high" })];
  assert.equal(ids(f.orderTickets(items, "newest")), "T-10 T-2 T-1 T-3");
  assert.equal(ids(f.orderTickets(items, "changed")), "T-1 T-10 T-2 T-3");
  assert.equal(ids(f.orderTickets(items, "estimate")), "T-10 T-3 T-1 T-2");
});

const bug = { name: "Bug", color: "#FF0000" }, ui = { name: "UI", color: "#00FF00" };
const mixed = [
  ticket(1, { status: "backlog", assignee: "user" }),
  ticket(2, { assignee: "dev", member: "sam", labels: [bug, ui], priority: "high" }),
  ticket(3, { assignee: "dev", status: "doing", waiting_on: ["T-1"], paused_at: at(2) }),
  ticket(4, { status: "review", waiting_on: ["D-1"], labels: [{ name: "bug", color: "#123456" }], kind: "investigation" }),
  ticket(5, { status: "done", external: { provider: "linear", key: "ENG-12", url: "https://example.com" } }),
];

test("views and filters apply together, and is not turns one part around", () => {
  const shown = (v, ctx) => ids(f.shownTickets(mixed, v, "", ctx));
  assert.equal(shown(view()), "T-1 T-2 T-3 T-4");
  assert.equal(shown(view({ view: "active" })), "T-2 T-3 T-4");
  assert.equal(shown(view({ view: "backlog" })), "T-1");
  assert.equal(shown(view({ view: "all" })), "T-1 T-2 T-3 T-4 T-5");
  assert.equal(shown(only("owner", ["dev"])), "T-2 T-3", "Dev finds the tickets of every teammate");
  assert.equal(shown(only("owner", ["dev:sam", "user"])), "T-1 T-2");
  assert.equal(shown(only("member", [""])), "T-1 T-3 T-4 T-5");
  assert.equal(shown(only("label", ["bug"])), "T-2 T-4", "labels are compared without case");
  assert.equal(shown(only("label", ["bug"], true)), "T-1 T-3 T-5");
  assert.equal(shown(only("label", [""])), "T-1 T-3 T-5");
  assert.equal(shown(only("priority", ["none"], true)), "T-2");
  assert.equal(shown(only("kind", ["investigation"])), "T-4");
  assert.equal(shown(only("waiting", ["ticket"])), "T-3");
  assert.equal(shown(only("waiting", ["decision"])), "T-4");
  assert.equal(shown(only("waiting", [""])), "T-1 T-2 T-5");
  assert.equal(shown(only("paused", ["no"])), "T-1 T-2 T-4 T-5");
  assert.equal(shown(only("external", ["linear"])), "T-5");
  assert.equal(shown(only("decision", ["yes"]), { decisionOf: t => t.id === "T-4" ? {} : undefined }), "T-4");
  assert.equal(shown(view({ filters: [{ field: "owner", values: ["dev"] }, { field: "paused", values: ["no"] }] })), "T-2");
});

test("resume and résumé are two labels, written in either Unicode form", () => {
  const label = name => ({ name, color: "#112233" }), named = [ticket(1, { labels: [label("resume")] }), ticket(2, { labels: [label("Résumé")] }), ticket(3, { labels: [label("re\u0301sume\u0301")] })];
  assert.deepEqual(f.labelList(named).map(({ name }) => name), ["resume", "Résumé"]);
  const values = f.filterFields(named).find(({ field }) => field === "label").values;
  assert.deepEqual(values.map(({ label }) => label), ["resume", "Résumé", "No label"]);
  assert.equal(ids(f.shownTickets(named, only("label", [values[1].value]))), "T-2 T-3");
  assert.deepEqual(f.groupTickets(named, view({ group: "label", layout: "list" })).map(group => ids(group.tickets)), ["T-1", "T-2 T-3"]);
  assert.equal(ids(f.shownTickets(named, view({ view: "all" }), "resume")), "T-1 T-2 T-3", "search still ignores accents");
});

test("search reads the ID, title, labels and external key, every word, without case or accents", () => {
  const item = ticket(12, { title: "Réparer the Checkout", labels: [ui], external: { key: "ENG-7" } });
  for (const text of ["", "  ", "t-12", "reparer", "CHECK repar", "ui eng-7"]) assert.ok(f.found(item, text), text);
  for (const text of ["checkout bug", "T-13"]) assert.ok(!f.found(item, text), text);
});

test("the filter menu only offers what the tickets use, and typing finds a value of any field", () => {
  const names = fields => fields.map(field => field.label);
  assert.deepEqual(names(f.filterFields([ticket(1)])), ["Status", "Priority", "Owner", "Kind", "Waiting on", "Has decision", "Paused"]);
  const fields = f.filterFields(mixed, { members });
  assert.deepEqual(names(fields), ["Status", "Priority", "Owner", "Teammate", "Label", "Kind", "Waiting on", "Has decision", "Paused", "External"]);
  assert.deepEqual(fields.find(x => x.field === "label").values.map(v => [v.value, v.label, v.color]),
    [["bug", "Bug", "#FF0000"], ["ui", "UI", "#00FF00"], ["", "No label", undefined]]);
  assert.deepEqual(f.findValues(fields, "sam").map(v => [v.fieldLabel, v.label, v.value]), [["Owner", "Sam", "dev:sam"], ["Teammate", "Sam", "sam"]]);
  assert.deepEqual(f.findValues(fields, "own mi").map(v => v.value), ["dev:mia"]);
  assert.deepEqual(f.findValues(fields, " "), []);
  assert.deepEqual(f.filterWords({ field: "owner", not: true, values: ["dev:sam", "dev:gone"] }, fields), { field: "Owner", is: "is not", values: "Sam, gone" });
  assert.ok(f.filterFields([ticket(1, { assignee: "dev", member: "gone" })]).some(x => x.field === "member"), "a removed teammate stays reachable");
});

test("values add up in one part, the last one taken out removes it, and Status can widen the view", () => {
  const step = (v, changes) => f.viewOf({ ...v, ...changes });
  let v = step(view(), f.toggleFilter(view(), "owner", "lead"));
  v = step(v, f.toggleFilter(v, "paused", "no"));
  v = step(v, f.toggleFilter(v, "owner", "user"));
  assert.deepEqual(v.filters.map(x => [x.field, x.values]), [["owner", ["lead", "user"]], ["paused", ["no"]]]);
  v = step(v, f.flipFilter(v, "paused"));
  assert.equal(v.filters[1].not, true);
  v = step(v, f.toggleFilter(step(v, f.toggleFilter(v, "owner", "lead")), "owner", "user"));
  assert.deepEqual(v.filters.map(x => x.field), ["paused"]);
  assert.deepEqual(f.dropFilter(v, "paused"), { filters: [] });
  assert.equal(f.toggleFilter(view(), "status", "todo").view, undefined);
  assert.equal(f.toggleFilter(view(), "status", "done").view, "all");
});

test("a new ticket starts with what single-value filters say", () => {
  const presets = filters => f.filterPresets(view({ filters }), mixed);
  assert.deepEqual(presets([{ field: "owner", values: ["dev:sam"] }, { field: "label", values: ["bug"] }, { field: "kind", values: ["investigation"] }]),
    { assignee: "dev", member: "sam", labels: [bug], kind: "investigation" });
  assert.deepEqual(presets([{ field: "owner", values: ["lead", "user"] }, { field: "priority", not: true, values: ["high"] }]), {});
  assert.deepEqual(presets([{ field: "priority", values: ["now"] }]), { priority: "now", status: "todo" });
  assert.deepEqual(presets([{ field: "priority", values: ["none"] }]), { priority: null });
});

const outline = groups => groups.map(g => [g.key, ids(g.tickets)]);

test("the List puts what is closest to done first, the Board follows the work and keeps empty columns", () => {
  const tickets = f.shownTickets(mixed, view());
  assert.deepEqual(outline(f.groupTickets(tickets, view({ layout: "list" }))), [["review", "T-4"], ["doing", "T-3"], ["todo", "T-2"], ["backlog", "T-1"]]);
  assert.deepEqual(f.groupTickets(tickets, view()).map(g => g.key), ["backlog", "todo", "doing", "blocked", "review"]);
  assert.deepEqual(f.groupTickets(tickets, view({ empty: false })).map(g => g.key), ["backlog", "todo", "doing", "review"]);
  assert.ok(f.groupTickets(tickets, view({ layout: "list", empty: true })).some(g => g.key === "blocked"));
  assert.deepEqual(f.groupTickets([], view({ view: "all" })).map(g => g.label), ["Backlog", "To do", "Doing", "Blocked", "In review", "Done", "Canceled"]);
  assert.deepEqual(f.groupTickets(tickets, view())[0].patch, { status: "backlog" });
});

test("groups by owner and priority say what a drop sets, labels and None are for the List", () => {
  const gone = [...mixed, ticket(6, { assignee: "dev", member: "gone" })], ctx = { members };
  const owners = f.groupTickets(gone, view({ group: "owner" }), ctx);
  assert.deepEqual(outline(owners), [["lead", "T-4 T-5"], ["dev:sam", "T-2"], ["dev:mia", ""], ["dev:gone", "T-6"], ["dev", "T-3"], ["user", "T-1"]]);
  assert.deepEqual(owners.map(g => g.patch)[1], { assignee: "dev", member: "sam" });
  assert.deepEqual(owners.map(g => g.patch)[4], { assignee: "dev", member: null });
  const levels = f.groupTickets(mixed, view({ group: "priority" }));
  assert.deepEqual(levels.map(g => [g.label, g.patch.priority]), [["Now", "now"], ["High", "high"], ["Medium", "medium"], ["Low", "low"], ["No priority", null]]);
  assert.deepEqual(f.groupTickets(mixed, view({ layout: "list", group: "label" })).map(g => g.patch.labels), [[bug], []]);
  assert.deepEqual(outline(f.groupTickets(mixed, view({ layout: "list", group: "label" }))), [["label:bug", "T-2 T-4"], ["label:", "T-1 T-3 T-5"]]);
  assert.deepEqual(outline(f.groupTickets(mixed, view({ layout: "list", group: "none" }))), [["all", "T-1 T-2 T-3 T-4 T-5"]]);
  assert.equal(f.groupTickets(mixed, view({ group: "label" }))[0].key, "backlog", "the Board groups by status instead");
});
