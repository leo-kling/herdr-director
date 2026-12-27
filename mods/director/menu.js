// Menus, popovers and the command menu. At most one menu is open in a view, over at most one popover.
// Their state is on the view (directorMenu, directorPopover), with the handles that initControls made: the place that opens one never holds it.
import { focused, panes, run } from "herdr";
import { div } from "gpui-kit";
import { v_flex, Input, Popup } from "gpui-base";
import { buttonSize, lineHeight, radius, size, type } from "./director.js";
import { uiIcon } from "./icons.js";
import { button, keycap, line, menuState, smallButton, text, typing, viewport } from "./controls.js";

const LONG = 7;       // more items than this get a search field
const SHOWN = 100;    // a longer list is narrowed by typing
const DIVIDER = 9, HEADING = 28, MAX_HEIGHT = 360, COMMANDS = "director-commands";

const states = (view, name) => view[name] ??= menuState();
const menus = view => states(view, "directorMenu"), popovers = view => states(view, "directorPopover");
export const menuOpen = view => view.directorMenu?.open || null;
export const popoverOpen = view => view.directorPopover?.open || null;

function show(view, state, id, cx, back, beside) {
  Object.assign(state, { open: id, at: null, path: [], back: back || view.directorFocus?.get(id) });
  if (state === view.directorMenu) {
    state.input.set_value("");
    state.scroll.scroll_to_item(0);
  }
  if (!beside) (state.wants.get(id)?.() ? state.input : state.list).focus();
  cx.notify();
  // The first draw puts the cursor on the current choice. Bring it into view.
  if (state.scroll) cx.timer.after(0, () => { if (state.open === id && state.at) state.scroll.scroll_to_item(state.at); });
}
function hide(view, state, cx, refocus = true) {
  if (!state?.open) return;
  const back = state.back;
  Object.assign(state, { open: null, back: null, enter: null });
  if (refocus) back?.focus();
  cx.notify();
}
// From an event, such as a shortcut. back: what gets the keyboard once it closes, the trigger by default.
// beside: the keyboard stays in the field being typed in, such as for names after an @. That field passes its keys to menuKey.
export const openMenu = (view, id, cx, { back, beside } = {}) => show(view, menus(view), id, cx, back, beside);
// True when the open menu took the key: "up", "down", "enter", "tab" (chooses too) or "escape".
export function menuKey(view, key, cx) {
  const state = view.directorMenu, step = { up: -1, down: 1 }[key];
  if (!state?.open) return false;
  if (step) state.step?.(step, cx);
  else if (key === "enter" || key === "tab") state.enter?.(cx);
  else if (key === "escape") hide(view, state, cx);
  else return false;
  return true;
}
export const closeMenu = (view, cx, refocus) => hide(view, view.directorMenu, cx, refocus);
export const openPopover = (view, id, cx, { back } = {}) => show(view, popovers(view), id, cx, back);
export const closePopover = (view, cx, refocus) => hide(view, view.directorPopover, cx, refocus);

// quiet: beside a terminal. The menu takes the keyboard while it is open, then the pane that had it gets it back,
// unless the press that closed the menu chose another pane. Over a page, the page gets it back, unless that press chose a field.
export function terminalBack(view) {
  const page = view?.paged && view.keys;
  if (page) return { focus: () => page.focus(), stay: () => { if (!view.pagePart?.directorTyping && !menuOpen(view) && !popoverOpen(view)) page.focus(); } };
  const pane = focused()?.pane;
  if (!pane) return null;
  const focus = () => { if (panes().some(p => p.pane === pane)) run("pane.focus", { pane }); };
  return { focus, stay: () => { if (focused()?.pane === pane) focus(); } };
}

// The trigger, and the surface under it. A press outside closes it, and the click that ends that press on the
// trigger must not open it again.
function anchored(t, view, state, id, { trigger, anchor = "left", above, fill, shrink, look, quiet }, content) {
  const open = state.open === id;
  const toggle = (e, cx) => {
    if (!e?.keystroke && state.skip === id) { state.skip = null; return; }
    if (state.open === id) hide(view, state, cx);
    else show(view, state, id, cx, quiet && !e?.keystroke ? terminalBack(view) : null);
  };
  const holder = div().id(id + "-at").when(fill, el => el.w_full()).when(shrink, el => el.min_w(0))
    .on_mouse_down("left", () => { state.skip = state.closing === id ? id : null; });
  const popup = Popup.new(id + "-popup", trigger ? holder.child(trigger(toggle, open)) : holder.size(0))
    .when(fill, el => el.w_full()).when(shrink, el => el.min_w(0)).anchor(`${above ? "bottom" : "top"}_${anchor === "right" ? "right" : "left"}`);
  if (!open) return popup;
  state.drawn = true; // see syncControls
  const out = (_, cx) => {
    const menu = view.directorMenu;
    if (state !== menu && (menu?.open || menu?.closing)) return; // a menu over this popover
    state.closing = id;
    const back = state.back;
    cx.timer.after(0, () => { state.closing = null; if (quiet) back?.stay?.(); });
    hide(view, state, cx, false);
  };
  return popup.content(look(v_flex().id(id + "-surface")).mt(above ? -4 : 4).rounded(radius.card).bg(t.raised).border_1().border_color(t.stroke).shadow_lg()
    .font_family(t.type.ui).text_size(type.control).line_height(lineHeight.control).text_color(t.text)
    .on_mouse_down("left", (_, cx) => cx.stop_propagation()).on_scroll_wheel((_, cx) => cx.stop_propagation()).on_mouse_down_out(out)
    .child(content()));
}

// Free content in the same surface: display options, autonomy, a form. content(close) returns the element.
// shrink: the trigger gives way when its line is too short.
export function popover(t, view, id, { trigger, content, width = 300, anchor, label, quiet, shrink }) {
  const state = popovers(view), close = cx => hide(view, state, cx);
  return anchored(t, view, state, id, { trigger, anchor, quiet, shrink, look: el => el.w(Math.min(width, viewport().width - 16)).p(12).role("dialog")
    .accessibility_label(label || "Options") }, () => {
    const inside = v_flex().relative().w_full().gap(12).child(content(close));
    if (state.list) inside.child(div().id(id + "-focus").absolute().size(0).track_focus(state.list).tab_index(-1));
    return inside.on_key_down((e, cx) => {
      if (menuOpen(view)) return;
      if (e.key === "escape") { cx.stop_propagation(); close(cx); }
    });
  });
}

const words = query => query.toLowerCase().split(/\s+/).filter(Boolean);
const matches = (item, query) => words(query).every(word => `${item.label} ${item.hint || ""} ${item.keywords || ""}`.toLowerCase().includes(word));
// 4 the name starts with it, 3 a word does, 2 it is inside, 1 its letters come in order, 0 no match.
export function rank(query, name) {
  const find = query.trim().toLowerCase(), said = String(name).toLowerCase();
  if (!find) return 1;
  if (said.startsWith(find)) return 4;
  if (said.split(/[^\p{L}\p{N}]+/u).some((_, i, all) => all.slice(i).join(" ").startsWith(find))) return 3;
  if (said.includes(find)) return 2;
  let at = 0;
  for (const letter of said) if (letter === find[at]) at++;
  return at === find.length ? 1 : 0;
}
const listOf = items => (typeof items === "function" ? items() : items) || [];
const usable = item => item && item !== "-" && !item.heading && !item.disabled;

// The keys and the choice, shared by a menu and the command menu. rows holds items, "-" and { heading }.
function driver(view, state, { rows, search, multi, pick, close }) {
  const spots = rows.flatMap((item, i) => usable(item) ? [i] : []);
  const checked = rows.findIndex(item => usable(item) && item.checked);
  // The order can change under an open menu: the cursor stays on its item.
  if (state.at != null && state.row != null && rows[state.at]?.id !== state.row) {
    const moved = rows.findIndex(item => usable(item) && item.id === state.row);
    if (moved >= 0) state.at = moved;
  }
  if (!spots.includes(state.at)) state.at = search && state.input?.value() ? spots[0] ?? null : checked >= 0 && !multi ? checked : spots[0] ?? null;
  const put = at => { state.at = at; state.row = rows[at]?.id; };
  put(state.at);
  const go = (at, cx) => {
    if (at == null) return;
    put(at);
    state.scroll.scroll_to_item(at);
    cx.notify();
  };
  const up = cx => {
    state.path.pop();
    state.at = null;
    state.input.set_value("");
    cx.notify();
  };
  const choose = (item, cx) => {
    if (!usable(item)) return;
    if (item.items) {
      state.path.push(item);
      state.at = null;
      state.input.set_value("");
      state.scroll.scroll_to_item(0);
      cx.notify();
    } else if (multi) {
      pick(item, cx);
      cx.notify();
      cx.timer.after(0, () => { if (state.open && state.at != null) state.scroll.scroll_to_item(state.at); });
    }
    else { close(cx); pick(item, cx); }
  };
  state.enter = cx => choose(rows[state.at], cx);
  state.step = (by, cx) => go(spots[(Math.max(spots.indexOf(state.at), by < 0 ? 0 : -1) + by + spots.length) % spots.length], cx);
  const keys = (e, cx) => {
    const last = spots.length - 1, empty = !search || !state.input.value();
    const done = act => { cx.stop_propagation(); act?.(); };
    if (e.key === "escape") return done(() => state.path.length ? up(cx) : close(cx));
    if (e.key === "tab") return done(() => close(cx));
    if (e.key === "down") return done(() => state.step(1, cx));
    if (e.key === "up") return done(() => state.step(-1, cx));
    if (e.key === "backspace" && empty && state.path.length) return done(() => up(cx));
    if (search) return; // the field takes the other keys and reports Enter itself
    if (e.key === "home") return done(() => go(spots[0], cx));
    if (e.key === "end") return done(() => go(spots[last], cx));
    if (e.key === "left" && state.path.length) return done(() => up(cx));
    if (e.key === "right" && rows[state.at]?.items) return done(() => state.enter(cx));
    if (e.key === "enter" || e.key === "space") return done(() => { if (!e.is_held) state.enter(cx); });
    if (/^[1-9]$/.test(e.key_char || "")) {
      const at = spots[Number(e.key_char) - 1];
      if (at != null) done(() => { put(at); state.enter(cx); });
    }
  };
  return { keys, choose, over: (at, cx) => { if (state.at !== at) { put(at); cx.notify(); } } };
}
const glyph = (t, icon, color) => typeof icon === "string" ? uiIcon(t, icon, buttonSize.smallIcon, color) : typeof icon === "function" ? icon(t) : icon;
// The pointer chooses when it moves. At rest under a menu that opens, it leaves the choice to the keyboard.
function itemRow(t, id, item, i, state, { choose, over }, { high, icons, checks }) {
  const on = i === state.at, ink = item.danger ? t.danger : t.text;
  return line().id(`${id}-${i}`).w_full().flex_none().h(high).px(8).rounded(radius.action).role("menu_item").aria_selected(Boolean(item.checked))
    .accessibility_label([item.label, item.hint].filter(Boolean).join(", "))
    .when(on, el => el.bg(t.selected).aria_active_descendant())
    .when(item.disabled, el => el.opacity(0.6)).when(item.tip, el => el.tooltip(item.tip))
    .when(!item.disabled, el => el.cursor_pointer().on_mouse_move((_, cx) => over(i, cx))
      .on_click((_, cx) => { cx.stop_propagation(); choose(item, cx); }))
    .when(icons, el => el.child(line(0).flex_none().size(16).justify_center().when(item.icon, el => el.child(glyph(t, item.icon, item.danger ? t.danger : t.secondary)))))
    .child(text(t, item.label, "control", ink).flex_1().min_w(0).truncate())
    .when(item.hint, el => el.child(text(t, item.hint, "small", t.muted).flex_none().max_w(140).truncate()))
    .when(checks, el => el.child(line(0).flex_none().size(16).justify_center().when(item.checked, el => el.child(uiIcon(t, "check", buttonSize.smallIcon, t.text)))))
    .when(item.keys, el => el.child(keycap(t, item.keys)))
    .when(item.items, el => el.child(uiIcon(t, "chevron-right", 12, t.muted)));
}
const headingRow = (t, title) => line(0).w_full().flex_none().h(HEADING).px(8).child(text(t, title, "small", t.muted).min_w(0).truncate());
function listRows(t, id, rows, state, moves, high) {
  const looks = { high, icons: rows.some(item => item.icon), checks: rows.some(item => item.checked != null) };
  const heights = rows.map(item => item === "-" ? DIVIDER : item.heading ? HEADING : high);
  return { total: heights.reduce((sum, h) => sum + h, 0), drawn: rows.map((item, i) => item === "-"
    ? div().w_full().flex_none().h(DIVIDER).py(4).child(div().w_full().h(1).bg(t.divider))
    : item.heading ? headingRow(t, item.heading) : itemRow(t, id, item, i, state, moves, looks)) };
}
const scroller = (id, state, total, most) => v_flex().id(id + "-list").w_full().flex_none().h(Math.min(total, most)).overflow_y_scrollbar().track_scroll(state.scroll);
const note = (t, words) => line(0).h(size.menuItem).px(8).child(text(t, words, "control", t.muted));
// The words of an empty field are drawn here: one field serves every menu.
const searchField = (t, view, state, label, step = "control") => typing(view, line(0).relative().flex_1().h_full().cursor_text()
  .when(!state.input.value(), el => el.child(line(0).absolute().inset_0().child(text(t, label, step, t.muted).truncate())))
  .child(Input.new(state.input).h_full().w_full().text_size(type[step]).line_height(lineHeight[step]).text_color(t.text).accessibility_label(label)));

/* One menu for every choice and every list of actions. trigger(toggle, open) draws what opens it, with this same id.
 * Without a trigger it opens where it is drawn, from openMenu. items, or a function that makes them:
 * { id, label, icon, hint, checked, keys, danger, disabled, tip, keywords, run(cx), items } or "-" for a line.
 * An item with run does that. Otherwise onPick(item, cx) gets it. multi stays open. above: over its place, not under it. */
export function menu(t, view, id, { trigger, items, onPick, label = "Menu", search, multi = false, anchor, above, fill, width, loading, error, onRetry, empty = "No match", quiet }) {
  const state = menus(view), long = () => search ?? listOf(items).filter(item => item !== "-").length > LONG;
  state.wants.set(id, long);
  const look = el => (width ? el.w(width) : el.min_w(220).max_w(320)).role("menu").accessibility_label(label);
  return anchored(t, view, state, id, { trigger, anchor, above, fill, look, quiet }, () => {
    const parent = state.path.at(-1), all = listOf(parent ? parent.items : items), field = long();
    const query = field ? state.input?.value() || "" : "", found = query ? all.filter(item => item !== "-" && matches(item, query)) : all;
    const rows = found.slice(0, SHOWN), close = (cx, refocus) => hide(view, state, cx, refocus);
    const moves = driver(view, state, { rows, search: field, multi, close, pick: (item, cx) => item.run ? item.run(cx) : onPick?.(item, cx) });
    const most = Math.max(size.menuItem, Math.min(MAX_HEIGHT, viewport().height - 48) - (field ? 37 : 0) - 10);
    const panel = v_flex().w_full().p(4).on_key_down(moves.keys);
    // Without a search field the panel itself holds the keyboard.
    if (!field && state.list) panel.track_focus(state.list).tab_index(-1);
    if (field) panel.child(line().h(32).px(8).mb(4).border_b_1().border_color(t.divider)
      .child(uiIcon(t, "search", buttonSize.smallIcon, t.muted)).child(searchField(t, view, state, label === "Menu" ? "Search" : label)));
    if (error) return panel.child(line().px(8).py(4).child(text(t, error, "control", t.danger).flex_1().min_w(0).whitespace_normal())
      .when(onRetry, el => el.child(smallButton(t, view, id + "-retry", "Retry", (_, cx) => onRetry(cx)))));
    if (loading) return panel.accessibility_label("Loading").children([60, 40, 50].map(share =>
      line(0).h(size.menuItem).px(8).child(div().h(12).w(share + "%").rounded(radius.mark).bg(t.selected))));
    if (!rows.length) return panel.child(note(t, empty));
    const { total, drawn } = listRows(t, id, rows, state, moves, size.menuItem);
    return panel.child(scroller(id, state, total, most).children(drawn))
      .when(found.length > rows.length, el => el.child(note(t, `${found.length - rows.length} more. Type to narrow the list.`)));
  });
}

// A button that shows the current choice and opens the menu of the others. More than three choices use this, not a segmented.
export function select(t, view, id, { label, value, items, onPick, placeholder = "Choose", disabled = false, width = 200, ...options }) {
  const now = listOf(items).find(item => item.id === value);
  return menu(t, view, id, { ...options, label, items: () => listOf(items).map(item => item === "-" ? item : { ...item, checked: item.id === value }), onPick, width: Math.max(220, width),
    trigger: (toggle, open) => button(t, view, id, "", disabled ? null : toggle, "secondary").w(width).justify_start()
      .when(open, el => el.bg(t.selected)).accessibility_label(`${label}: ${now?.label ?? placeholder}`)
      .when(now?.icon, el => el.child(glyph(t, now.icon, t.secondary)))
      .child(text(t, now?.label ?? placeholder, "control", now ? t.text : t.muted).flex_1().min_w(0).truncate())
      .child(uiIcon(t, "chevron-down", 12, t.muted)) });
}

// A property of a ticket or a teammate: its name, and its value as a quiet button. With items it opens their menu,
// with onOpen it runs that. value: words, or an element and its words. Nothing yet: empty, such as "Set priority".
export function propertyRow(t, view, id, { label, icon, value, words, empty, onOpen, keys, ...options }) {
  const said = typeof value === "string" ? value : value ? words || label : empty;
  const draw = (click, open) => {
    const el = button(t, view, id, "", click, "ghost").w_full().justify_start().opacity(1).px(8)
      .accessibility_label(`${label}: ${said}`).when(open, el => el.bg(t.selected)).when(keys, el => el.tooltip(`${label}, ${keys.toUpperCase()}`))
      .when(icon, el => el.child(line(0).flex_none().size(16).justify_center().child(glyph(t, icon, t.secondary))));
    // Labels go to a second line, they are never cut.
    if (value && typeof value !== "string") el.h("auto").min_h(size.property).py(3);
    return el.child(value && typeof value !== "string" ? line(6).flex_1().flex_wrap().child(value)
      : text(t, said, "control", value ? t.text : t.muted).flex_1().min_w(0).truncate());
  };
  const control = options.items ? menu(t, view, id, { ...options, label, fill: true, trigger: draw }) : draw(onOpen, false);
  return line(0).w_full().min_h(size.property).items_start().child(line(0).flex_none().w(88).h(size.property).child(text(t, label, "small", t.muted).truncate()))
    .child(div().flex_1().min_w(0).child(control));
}

export const openCommands = (view, cx, options) => {
  menus(view).wants.set(COMMANDS, () => true);
  openMenu(view, COMMANDS, cx, options);
};
/* Everything by name. Draw it last in a relative() root and open it with openCommands(view, cx).
 * commands: { id, label, icon, section, keys, when(), run(cx), items, typed, keywords }. items opens a second level in place.
 * typed: only shown once something is typed, 8 at most, such as tickets. */
// popup: for a pane too low to hold it, such as the bar. It then hangs under the pane, in its middle.
export function commandMenu(t, view, { commands, placeholder = "Search or run a command", popup = false }) {
  const state = menus(view);
  if (state.open !== COMMANDS) return div();
  state.drawn = true;
  const close = (cx, refocus) => hide(view, state, cx, refocus), parent = state.path.at(-1);
  const query = state.input.value().trim(), scored = [];
  const all = listOf(parent ? parent.items : commands).filter(item => item !== "-" && (!item.when || item.when()));
  for (const item of all) {
    const score = Math.max(rank(query, item.label), query && item.keywords ? Math.min(3, rank(query, item.keywords)) : 0);
    if (score && (query || !item.typed)) scored.push({ item, score, section: parent ? null : item.section || "Commands" });
  }
  const recent = !query && !parent ? (view.directorRecent || []).flatMap(id => scored.find(entry => entry.item.id === id) || []) : [];
  const sections = new Map(recent.length ? [["Recent", recent]] : []);
  for (const entry of scored) if (!recent.includes(entry)) sections.set(entry.section, [...sections.get(entry.section) || [], entry]);
  const best = list => Math.max(...list.map(entry => entry.score));
  const rows = [...sections].sort((a, b) => query ? best(b[1]) - best(a[1]) : 0).flatMap(([title, list]) => {
    const sorted = query ? [...list].sort((a, b) => b.score - a.score) : list;
    return [...title ? [{ heading: title }] : [], ...(sorted[0].item.typed ? sorted.slice(0, 8) : sorted).map(entry => entry.item)];
  });
  const moves = driver(view, state, { rows, search: true, close, pick: (item, cx) => {
    if (!parent) view.directorRecent = [item.id, ...(view.directorRecent || []).filter(id => id !== item.id)].slice(0, 5);
    item.run(cx);
  } });
  const { width, height } = viewport(), { total, drawn } = listRows(t, COMMANDS, rows, state, moves, size.row);
  const most = Math.max(size.row, Math.min(420, height * 0.76) - 44 - 9);
  const wide = Math.min(640, width - 32);
  const panel = v_flex().id(COMMANDS + "-panel").flex_none().w(wide).rounded(radius.dialog).bg(t.raised).border_1().border_color(t.stroke).shadow_lg()
    .overflow_hidden().role("dialog").accessibility_label("Commands").on_mouse_down("left", (_, cx) => cx.stop_propagation()).on_key_down(moves.keys)
    .child(line().h(44).flex_none().px(16).border_b_1().border_color(t.divider)
      .child(uiIcon(t, "search", buttonSize.icon, t.muted))
      .when(parent, el => el.child(line(4).flex_none().child(text(t, parent.label, "control", t.secondary)).child(uiIcon(t, "chevron-right", 12, t.muted))))
      .child(searchField(t, view, state, placeholder, "section")))
    .child(v_flex().w_full().p(4).child(rows.length ? scroller(COMMANDS, state, total, most).children(drawn) : note(t, "No match")));
  if (popup) return div().absolute().bottom(0).left("50%").ml(-wide / 2).child(Popup.new(COMMANDS + "-popup", div().size(0)).anchor("top_left")
    .content(panel.mt(8).font_family(t.type.ui).text_color(t.text).on_mouse_down_out((_, cx) => close(cx, false))));
  return v_flex().id(COMMANDS).absolute().inset_0().items_center().bg(t.scrim).on_mouse_down("left", (_, cx) => { cx.stop_propagation(); close(cx); })
    .child(div().flex_none().h("18%")).child(panel);
}
