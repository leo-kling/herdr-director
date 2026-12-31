// The top of the Board and the List: the views, search, filters and display options, and the keys of the page.
// view is the TicketsPart. What is chosen here is saved with view.setView(), see viewOf() in ticket-filters.js.
import { v_flex } from "gpui-base";
import { radius, size } from "./director.js";
import { createInput, hideToast, iconButton, input, keyText, labelDot, line, menu, menuOpen, openMenu, openPopover, popover, popoverOpen, priorityIcon, segmented, select, smallButton, statusIcon, text, toggle, uiIcon } from "./components.js";
import { viewHeader } from "./shell.js";
import { draftKeys } from "./new-ticket.js";
import { closed, watchLabel } from "./ticket-model.js";
import { GROUPS, ORDERS, SHOWN, VIEWS, boardGroup, dropFilter, filterFields, filterPresets, filterWords, findValues, flipFilter, toggleFilter, viewOf } from "./ticket-filters.js";
import { keysOf, membersOf, openProperty, ownerIcon, ticketActions, countWords, actedOn } from "./ticket-actions.js";

const FILTER = "tickets-filter", DISPLAY = "tickets-display", SEARCH = "tickets-search", NARROW = 640;
const fieldsOf = view => filterFields(view.file ?? [], { members: membersOf(view) });
const isList = view => view.view.layout === "list";

export function setupSearch(view) {
  view.search = "";
  createInput(view, SEARCH, { placeholder: "Search tickets", onChange: words => { view.search = words; },
    onSubmit: (_, cx) => { keysOf(view)?.focus(); if (!view.list.place(view.list.cursor)) view.list.focus(view.list.shown()[0], cx); } });
}
function openSearch(view, cx) {
  view.searching = true;
  view.directorInputs.get(SEARCH).focus();
  cx.notify();
}
function closeSearch(view, cx) {
  view.searching = false;
  view.search = "";
  view.directorInputs.get(SEARCH).set_value("");
  keysOf(view)?.focus();
  cx.notify();
}
const toggleLayout = (view, cx) => view.setView({ boardView: isList(view) ? "board" : "list" }, cx);
export function clearFilters(view, cx) {
  if (view.search || view.searching) closeSearch(view, cx);
  view.setView({ filters: [] }, cx);
}

/* The keys of the page. An action that returns false leaves the key to the rest of the tab. Moving, checking and opening are the
 * list's own, see createList in rows.js. */
export function boardKeys(view) {
  const back = { back: keysOf(view)?.handle }, property = name => cx => openProperty(view, name, cx);
  return { "/": cx => openSearch(view, cx), s: property("status"), p: property("priority"), a: property("owner"), l: property("labels"),
    m(cx) { const [id] = view.targetIds(); return id ? view.openTicket(id, cx, { comment: true }) : false; },
    f: cx => openMenu(view, FILTER, cx, back), "shift-f": cx => clearFilters(view, cx), "shift-v": cx => openPopover(view, DISPLAY, cx, back),
    "mod-b": cx => toggleLayout(view, cx),
    escape(cx) {
      if (view.list.checked.size) return view.list.clear(cx);
      if (view.searching || view.search) return closeSearch(view, cx);
      if (view.directorToast) return hideToast(view, cx);
      return false;
    } };
}

// For the command menu: the tickets under the cursor first, then what this page shows.
export function boardCommands(view) {
  const ids = view.targetIds(), section = ids.length > 1 ? actedOn(ids) : "This ticket", saved = view.view;
  const back = { back: keysOf(view)?.handle }, choose = (pairs, now, key) => pairs.map(([id, label]) => ({ id, label, checked: id === now, run: cx => view.setView({ [key]: id }, cx) }));
  return [
    ...ticketActions(view, ids).filter(item => item !== "-").map(item => ({ ...item, id: "ticket-" + item.id, section })),
    { id: "view-layout", section: "View", label: isList(view) ? "Show as a board" : "Show as a list", icon: isList(view) ? "board" : "list", keys: "mod-b", run: cx => toggleLayout(view, cx) },
    { id: "view-show", section: "View", label: "Show tickets", icon: "eye", items: () => choose(Object.entries(VIEWS).map(([id, [label]]) => [id, label]), saved.view, "view") },
    { id: "view-group", section: "View", label: "Group by", icon: "layers", items: () => choose(groupsFor(saved), groupOf(saved), "group") },
    { id: "view-order", section: "View", label: "Order by", icon: "display", items: () => choose(ORDERS, saved.order, "order") },
    { id: "view-filter", section: "View", label: "Add a filter", icon: "filter", keys: "f", run: cx => openMenu(view, FILTER, cx, back) },
    ...(saved.filters.length || view.search ? [{ id: "view-clear", section: "View", label: "Clear filters", icon: "close", keys: "shift-f", run: cx => clearFilters(view, cx) }] : []),
  ];
}

const groupsFor = saved => saved.layout === "board" ? GROUPS.filter(([key]) => !["label", "none"].includes(key)) : GROUPS;
const groupOf = saved => saved.layout === "board" ? boardGroup(saved) : saved.group;

const valueIcon = (view, value) => value.status ? t => statusIcon(t, value.status) : value.priority ? t => priorityIcon(t, value.priority)
  : value.member ? t => ownerIcon(t, { assignee: "dev", member: value.member.id }, view) : value.color ? () => labelDot(value) : null;
const FIELD_ICON = { status: t => statusIcon(t, "todo"), priority: t => priorityIcon(t, "medium"), owner: "team", member: "team", label: "label",
  kind: "file", waiting: "clock", decision: "choice", paused: "pause", external: "link" };
// The values of a field, checked as in the filter now.
const valueItem = (view, field, value, label) => ({ id: field + ":" + value.value, label, icon: valueIcon(view, value),
  checked: Boolean(view.view.filters.find(f => f.field === field)?.values.includes(value.value)), run: cx => view.setView(toggleFilter(view.view, field, value.value), cx) });
const valueItems = (view, { field, values }) => values.map(value => valueItem(view, field, value, value.label));
// Typing finds the values of every field at once: "sam" gives Owner · Sam.
function filterItems(view) {
  const fields = fieldsOf(view), typed = view.directorMenu?.path.length ? "" : view.directorMenu?.input?.value() || "";
  return [...fields.map(field => ({ id: field.field, label: field.label, icon: FIELD_ICON[field.field], items: () => valueItems(view, field) })),
    ...findValues(fields, typed).map(value => valueItem(view, value.field, value, `${value.fieldLabel} · ${value.label}`))];
}

function displayOptions(t, view) {
  const saved = view.view, layout = saved.layout, set = patch => (_, cx) => view.setView(patch, cx);
  const option = (label, control) => line(12).h(size.input).justify_between().child(text(t, label, "control", t.secondary)).child(control);
  const pick = (id, label, pairs, value, key) => option(label, select(t, view, id, { label, value, width: 148, items: pairs.map(([id, label]) => ({ id, label })),
    onPick: (item, cx) => view.setView({ [key]: item.id }, cx) }));
  const empty = saved.empty ?? layout === "board", fresh = viewOf(null);
  return v_flex().w_full().gap(8)
    .child(option("Layout", segmented(t, view, "tickets-layout", { label: "Layout", value: layout, options: [{ value: "list", label: "List", icon: "list" }, { value: "board", label: "Board", icon: "board" }],
      onChange: (boardView, cx) => view.setView({ boardView }, cx) })))
    .child(pick("tickets-group", "Group by", groupsFor(saved), groupOf(saved), "group"))
    .child(pick("tickets-order", "Order by", ORDERS, saved.order, "order"))
    .child(option("Show empty groups", toggle(t, "tickets-empty", "Show empty groups", empty, (on, cx) => view.setView({ empty: on }, cx), false, true)))
    .child(v_flex().w_full().gap(8).pt(8).mt(4).border_t_1().border_color(t.divider).child(text(t, "Properties", "small", t.muted))
      .child(line(4).flex_wrap().children(SHOWN.map(([key, label]) => {
        const on = saved.shown.includes(key);
        return smallButton(t, view, "tickets-shown-" + key, label, set({ shown: on ? saved.shown.filter(k => k !== key) : [...saved.shown, key] }), on ? "secondary" : "ghost")
          .text_color(on ? t.text : t.muted).when(on, el => el.bg(t.selected)).accessibility_label(`${label}, ${on ? "shown" : "hidden"}`);
      }))))
    .child(line(0).justify_end().child(smallButton(t, view, "tickets-display-reset", "Reset", set({ group: fresh.group, order: fresh.order, empty: fresh.empty, shown: fresh.shown, folded: [], hiddenColumns: [] }), "ghost")
      .text_color(t.secondary)));
}

// The header of the page: what is shown at left, what changes it at right.
export function boardHeader(view, t) {
  const saved = view.ticketView, narrow = view.pageWidth < NARROW, searching = view.searching || Boolean(view.search);
  const show = (id, cx) => {
    if (view.search && id !== "all") closeSearch(view, cx);
    view.setView({ view: id }, cx);
  };
  const views = narrow ? select(t, view, "tickets-views", { label: "Show", value: saved.view, width: 108, items: Object.entries(VIEWS).map(([id, [label]]) => ({ id, label })), onPick: (item, cx) => show(item.id, cx) })
    : line(2).children(Object.entries(VIEWS).map(([id, [label]]) => smallButton(t, view, "tickets-view-" + id, label, (_, cx) => show(id, cx), "ghost")
      .text_color(id === saved.view ? t.text : t.muted).when(id === saved.view, el => el.bg(t.selected)).accessibility_label(`${label} tickets${id === saved.view ? ", shown" : ""}`)));
  const filtering = saved.filters.length > 0;
  const open = view.file?.filter(ticket => !closed(ticket.status)).length;
  const at = line(0).id("tickets-title").flex_none().ml(narrow ? 0 : -8)
    .when(open != null, el => el.tooltip([countWords(open, "open ticket"), view.limit && `${view.used} of ${countWords(view.limit, "dev")} at work`, view.watch && watchLabel(view.watch)].filter(Boolean).join("\n")));
  return viewHeader(t, view, { left: [at.child(views)], right: [line(4).flex_none()
      .child(searching ? line(0).w(narrow ? 140 : 200).child(input(t, view, SEARCH, { label: "Search tickets", icon: "search" }))
        : iconButton(t, view, "tickets-search-open", uiIcon(t, "search"), "Search (/)", (_, cx) => openSearch(view, cx)))
      .child(menu(t, view, FILTER, { label: "Filter by", search: true, multi: true, anchor: "right", width: 240, items: () => filterItems(view), onPick() {},
        trigger: (click, on) => iconButton(t, view, FILTER, uiIcon(t, "filter", undefined, filtering ? t.text : t.secondary), "Filter (F)", click, { active: on || filtering }) }))
      .child(popover(t, view, DISPLAY, { label: "Display options", anchor: "right", width: 300, content: () => displayOptions(t, view),
        trigger: (click, on) => iconButton(t, view, DISPLAY, uiIcon(t, "display"), `Display (${keyText("shift-v")})`, click, { active: on }) }))] });
}

// One line, only while something is filtered: "Owner │ is │ Sam, Mia │ ×".
export function filterBar(view, t) {
  const { filters } = view.view;
  if (!filters.length) return null;
  const fields = fieldsOf(view);
  const divider = () => line(0).flex_none().w(1).h(24).bg(t.panel);
  return line(8).id("tickets-filters").flex_1().min_w(0).py(6)
    .child(line(6).flex_1().flex_wrap().children(filters.map(filter => {
      const id = "tickets-by-" + filter.field, said = filterWords(filter, fields), known = fields.find(f => f.field === filter.field);
      const part = (key, words, click, tip) => smallButton(t, view, id + key, words, click, "ghost", null, { tip }).rounded(0).font_normal();
      return line(0).h(24).flex_none().max_w("100%").overflow_hidden().rounded(radius.action).bg(t.tile)
        .child(line(0).flex_none().px(8).child(text(t, said.field, "small", t.secondary))).child(divider())
        .child(part("-is", said.is, (_, cx) => view.setView(flipFilter(view.view, filter.field), cx), "Switch between is and is not").text_color(t.muted)).child(divider())
        .child(menu(t, view, id, { label: said.field, multi: true, items: () => known ? valueItems(view, known) : [], onPick() {},
          trigger: click => smallButton(t, view, id, "", click, "ghost").rounded(0).font_normal().accessibility_label(`${said.field}: ${said.values}`)
            .child(text(t, said.values, "small", t.text).max_w(220).truncate()) })).child(divider())
        .child(iconButton(t, view, id + "-drop", uiIcon(t, "close", 12, t.muted), `Remove the ${said.field.toLowerCase()} filter`, (_, cx) => view.setView(dropFilter(view.view, filter.field), cx), { small: true }).rounded(0));
    })))
    .child(smallButton(t, view, "tickets-filters-clear", "Clear", (_, cx) => clearFilters(view, cx), "ghost", null, { tip: `Clear filters (${keyText("shift-f")})` }).flex_none().text_color(t.secondary));
}

// What is checked, and what can be done with it by mouse.
export function selectionBar(view, t) {
  const ids = view.list.shown().filter(id => view.list.checked.has(id));
  if (!ids.length) return null;
  const act = (name, label) => smallButton(t, view, "tickets-checked-" + name, label, (_, cx) => openProperty(view, name, cx), "ghost");
  return line(0).absolute().bottom(16).left(0).right(0).justify_center().child(line(4).id("tickets-checked").h(40).pl(12).pr(6).rounded(radius.card).bg(t.raised).border_1()
    .border_color(t.stroke).shadow_lg().role("toolbar").accessibility_label(`${ids.length} selected`)
    .child(text(t, `${ids.length} selected`, "control", t.text).flex_none().pr(8))
    .children([act("status", "Status"), act("priority", "Priority"), act("owner", "Owner"), act("labels", "Labels")])
    .child(iconButton(t, view, "tickets-checked-clear", uiIcon(t, "close", 14), "Clear the selection (Esc)", (_, cx) => view.list.clear(cx), { small: true })));
}

// Under a menu or a dialog of the page, only its own keys work.
export const boardDialog = view => view.draft ? draftKeys(view) : view.saving || menuOpen(view) || popoverOpen(view) ? {} : view.drag?.active ? { escape: cx => view.cancelDrag(cx) } : null;
export const presets = view => filterPresets(view.view, view.file ?? []);
