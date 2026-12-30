// Controls and the focus behind them. Every control takes (t, view, id, ...): the view holds its focus handle and its hover.
import { settings, window as hostWindow } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle, Switch, Textarea, TextareaState } from "gpui-base";
import { buttonSize, lineHeight, motionMs, radius, size, type } from "./director.js";
import { uiIcon } from "./icons.js";

const CLEAR = "#00000000";
// Children on one line, centered. The row of a list is row() in rows.js.
export const line = (gap = 8) => h_flex().items_center().gap(gap).min_w(0);
// Text of the scale: title, section, body, control, small or micro, on its own line height.
export const text = (t, words, step = "control", color) => div().font_family(t.type.ui).text_size(type[step]).line_height(lineHeight[step])
  .when(color, el => el.text_color(color)).child(String(words));

export function transition(t, el, property, timing) {
  // GPUI accepts named easing curves and numeric properties only.
  if (!t.reducedMotion && el.transition) el.transition(property, { duration: motionMs[timing], easing: "ease-out" });
  return el;
}

// Create handles once in init, never during render. Do not steal focus from terminals.
// A view whose controls depend on its data passes dynamic and ends each render with syncControls.
// Herdr gives each handle, field and scroll to the view whose event is running, and frees it when that view closes, whoever draws it.
// So call this, and createInput, from the view that draws them. Its menus get theirs here: another view may be the first to open one.
export function initControls(view, cx, ids, dynamic = false) {
  view.directorFocus = new Map(ids.map(id => [id, cx.focus_handle()]));
  view.directorFixed = new Set(ids);
  view.directorDrawn = dynamic ? new Set() : null;
  initMenus(view, cx);
}
// The state of the menus and popovers of a view, see menu.js. list holds the keyboard when there is no search field.
export const menuState = () => ({ open: null, at: null, path: [], wants: new Map() });
function initMenus(view, cx) {
  const state = view.directorMenu = Object.assign(menuState(), { list: own(view, cx.focus_handle()), scroll: own(view, ScrollHandle.new()),
    input: own(view, InputState.new({ placeholder: "", value: "" })) });
  state.input.on("change", (_, cx) => { state.at = null; state.scroll.scroll_to_item(0); cx.notify(); });
  state.input.on("submit", (_, cx) => state.enter?.(cx));
  view.directorPopover = Object.assign(menuState(), { list: own(view, cx.focus_handle()) });
}
// Also frees what menus, inputs and the key router of the view made (directorOwned), and forgets it: a freed field cannot be drawn.
export function releaseControls(view) {
  for (const handle of view.directorFocus.values()) handle.release();
  view.directorFocus.clear();
  view.directorDrawn = null;
  for (const item of view.directorOwned || []) item.release();
  view.directorOwned = view.directorMenu = view.directorPopover = view.directorTyping = null;
  view.directorInputs?.clear();
}
export function own(view, item) {
  (view.directorOwned ??= new Set()).add(item);
  return item;
}
// What a render left out while it was open: its trigger is gone, such as the last value of a filter. Nobody sees it, and it would
// keep every key.
function lostMenus(view) {
  const states = [view.directorMenu, view.directorPopover].filter(Boolean), lost = states.filter(state => state.open && !state.drawn).map(state => ({ state, id: state.open }));
  for (const state of states) state.drawn = false;
  return lost;
}
// Render cannot create a handle, and Herdr runs the body of cx.spawn at once, still inside the render. Wait for the
// render to end, then give a handle to each control last drawn without one and release those no longer drawn.
export function syncControls(view, cx) {
  const drawn = view.directorDrawn, focus = view.directorFocus;
  if (!drawn || !cx?.spawn) return;
  view.directorDrawn = new Set();
  view.directorShown = drawn;
  const lost = lostMenus(view);
  const added = () => [...view.directorShown].filter(id => !focus.has(id));
  const gone = () => [...focus.keys()].filter(id => !view.directorShown.has(id) && !view.directorFixed.has(id));
  if (!lost.length && !added().length && !gone().length) return;
  cx.spawn(async cx => {
    await cx.sleep(0);
    if (!view.directorDrawn) return; // released meanwhile
    for (const { state, id } of lost) if (state.open === id && !state.drawn) {
      const { back } = state, own = back === focus.get(id);
      Object.assign(state, { open: null, back: null, enter: null });
      (own ? view.directorKeys ?? view.owner?.keys : back)?.focus();
      cx.notify();
    }
    // Another render can have come meanwhile. Only the latest one counts.
    let held = false;
    for (const id of gone()) {
      held ||= Boolean(focus.get(id).is_focused?.());
      focus.get(id).release();
      focus.delete(id);
    }
    // What had the keyboard is gone, such as the row that opened this page: the page has it now, or no key would reach it.
    if (held) (view.directorKeys ?? view.owner?.keys)?.focus();
    const fresh = added();
    for (const id of fresh) focus.set(id, cx.focus_handle());
    if (fresh.length) cx.notify();
  });
}

// Tab stop and keys. The focus handle comes from the view (initControls, syncControls). keys replaces Enter and Space.
function keyboard(view, el, id, click, role = "button", keys) {
  view?.directorDrawn?.add(id);
  const handle = view?.directorFocus?.get(id);
  if (handle) el.track_focus(handle);
  return el.tab_index(0).role(role).on_key_down(keys || ((e, cx) => {
    if (e.keystroke !== "enter" && e.keystroke !== "space") return;
    cx.stop_propagation();
    if (!e.is_held) click(e, cx);
  }));
}
// The handle sits on a child with no size, out of the pointer's reach. It covers the element with the ring once Tab gets to it.
export function focusKey(t, view, id, click, name, { rounding = radius.action, inset = 0, role, keys } = {}) {
  const key = div().id(id + "-key").absolute().top(0).left(inset).w(0).h(0).accessibility_label(name)
    .focus(s => (inset ? s.right(inset).w("auto") : s.w_full()).h_full().border_2().border_color(t.action).rounded(rounding));
  return keyboard(view, key, id, click, role, keys);
}
// Make any element with an id a button that never takes the keyboard on a click, so a user typing in a terminal keeps
// typing there. GPUI focuses a tracked element when it is pressed and the host has no way to refuse: see focusKey.
export function pressable(t, view, el, id, click, name, rounding = radius.action) {
  return el.relative().cursor_pointer().on_click(click).child(focusKey(t, view, id, click, name, { rounding }));
}

// Cross-fade a passive layer behind the children. The native hover style is the immediate fallback.
export function hover(t, el, view, id, color = t.hover, rounding = radius.action) {
  if (t.reducedMotion || !view || !el.transition) return el.hover(s => s.bg(color));
  const layer = div().id(id + "-hover").absolute().inset_0().rounded(rounding).bg(color)
    .opacity(view.directorHover === id ? 1 : 0);
  return el.relative().child(transition(t, layer, "opacity", "hover")).on_hover((over, cx) => {
    if (!over && view.directorHover !== id) return;
    view.directorHover = over ? id : null;
    cx.notify();
  });
}

const spinner = (t, color) => {
  const ring = svg("mods/director/brand/spinner.svg").size(buttonSize.smallIcon).flex_none().text_color(color);
  return !t.reducedMotion && ring.spin ? ring.spin(motionMs.activityCycle) : ring;
};

// primary: one per view. danger: outlined, and filled ("danger-solid") only for the step that confirms.
// quiet: beside a terminal, where a click must leave the keyboard alone (see focusKey).
function control(t, view, id, click, variant, { small = false, square = false, loading = false, quiet = false, name } = {}) {
  const primary = variant === "primary", danger = variant === "danger", solid = variant === "danger-solid";
  const high = small ? buttonSize.small : buttonSize.height, pad = small ? buttonSize.smallPadding : buttonSize.padding;
  const ink = primary ? t.ink : solid ? t.panel : danger ? t.danger : t.text;
  const el = line(buttonSize.gap).id(id).flex_none().h(high).whitespace_nowrap().rounded(radius.action).border_1().justify_center()
    .border_color(primary ? t.primary : solid ? t.danger : variant === "secondary" || danger ? t.stroke : CLEAR)
    .text_color(ink).font_family(t.type.ui).text_size(small ? type.small : type.control)
    .line_height(small ? lineHeight.small : lineHeight.control).font_medium();
  if (square) el.w(high);
  else el.px(pad);
  if (primary) el.bg(t.primary);
  if (solid) el.bg(t.danger);
  if (variant === "secondary") el.bg(t.raised);
  if (!click) {
    if (!loading) el.opacity(0.6);
    // Off while it has the keyboard: it keeps it, with the ring, and does nothing. Without this, no key would reach the page any more.
    return view?.directorFocus?.get(id)?.is_focused?.() ? el.relative().child(focusKey(t, view, id, () => {}, name || "")) : el;
  }
  if (!solid) hover(t, el, view, id, primary ? t.primaryHover : t.hover);
  if (quiet) return pressable(t, view, el, id, click, name);
  // The ring is 1 px thicker than the border: take it off the padding, so nothing moves.
  el.tab_index(0).focus(s => (square ? s : s.px(pad - 1)).border_2().border_color(primary || solid ? t.text : t.action));
  return keyboard(view, el, id, click).cursor_pointer().on_click(click);
}

// No click: disabled. loading: a spinner takes the place of the icon, or of the words, and the width does not change.
export function button(t, view, id, words, click, variant = "secondary", icon, { small = false, loading = false, quiet = false, tip } = {}) {
  const el = control(t, view, id, loading ? null : click, variant, { small, loading, quiet, name: words || tip }).when(tip, el => el.tooltip(tip));
  if (!loading) return el.when(icon, el => el.child(icon)).when(words, el => el.child(words));
  const turn = spinner(t, variant === "primary" ? t.ink : t.secondary);
  el.accessibility_label(`${words}, working`);
  return icon ? el.child(turn).child(words) : el.relative().child(div().opacity(0).child(words))
    .child(line(0).absolute().inset_0().justify_center().child(turn));
}
export function smallButton(t, view, id, words, click, variant, icon, options) {
  return button(t, view, id, words, click, variant, icon, { ...options, small: true });
}
export function iconButton(t, view, id, icon, tip, click, { small = false, active = false, quiet = false } = {}) {
  return control(t, view, id, click, "ghost", { square: true, small, quiet, name: tip }).when(active, el => el.bg(t.selected))
    .tooltip(tip).accessibility_label(tip).child(icon);
}

// "mod-k", "shift-f", "g b". mod is Cmd on macOS and Ctrl elsewhere.
export const isMac = () => (hostWindow?.()?.platform ?? "macos") === "macos";
const KEY_NAMES = { escape: "Esc", enter: "Enter", space: "Space", backspace: "Backspace", delete: "Delete", up: "↑", down: "↓", left: "←", right: "→",
  home: "Home", end: "End" };
function keyNames(chord) {
  const mac = isMac();
  return chord.split(" ").map(step => step.split(/-(?=.)/).map(part => part === "mod" ? mac ? "⌘" : "Ctrl" : part === "shift" ? mac ? "⇧" : "Shift"
    : KEY_NAMES[part] || part.toUpperCase()));
}
export const keyText = chord => keyNames(chord).map(parts => parts.join(isMac() ? "" : "+")).join(" ");
// The caps of a shortcut, one per key.
export function keycap(t, chord) {
  return line(2).flex_none().accessibility_label(keyText(chord)).children(keyNames(chord).flat().map(name =>
    line(0).justify_center().h(18).min_w(18).px(4).rounded(radius.mark).bg(t.tile).border_1().border_color(t.divider)
      .child(text(t, name, "micro", t.muted))));
}

// One of a few. options: { value, label, icon, tip, disabled }. Arrow keys choose, like radio buttons.
// options: { value, label, icon, color, tip, disabled }. color: the ink of the icon while it is the choice.
export function segmented(t, view, id, { label, value, options, onChange, disabled = false }) {
  const usable = options.filter(option => !option.disabled), at = usable.findIndex(option => option.value === value);
  const choose = (option, cx) => { if (option && option.value !== value) { onChange(option.value, cx); cx.notify(); } };
  const current = options.find(option => option.value === value);
  const el = line(0).id(id).relative().flex_none().h(size.input).p(2).rounded(radius.action).bg(t.tile)
    .when(disabled, el => el.opacity(0.6));
  options.forEach((option, i) => {
    const on = option.value === value, dead = disabled || option.disabled;
    el.child(line(buttonSize.gap).id(`${id}-${i}`).h(buttonSize.small).px(8).justify_center().rounded(radius.mark).whitespace_nowrap()
      .when(on, el => el.bg(t.selected)).when(!on && !dead, el => el.hover(s => s.bg(t.hover)).cursor_pointer())
      .when(option.disabled && !disabled, el => el.opacity(0.6))
      .when(option.tip, el => el.tooltip(option.tip)).when(!dead, el => el.on_click((_, cx) => choose(option, cx)))
      .role("radio_button").aria_selected(on).accessibility_label(option.label)
      .when(option.icon, el => el.child(uiIcon(t, option.icon, buttonSize.smallIcon, on ? option.color || t.text : t.secondary)))
      .child(text(t, option.label, "control", on ? t.text : t.secondary).font_medium()));
  });
  if (disabled) return el;
  return el.child(focusKey(t, view, id, () => {}, `${label}: ${current?.label ?? "none"}`, { role: "radio_group", keys: (e, cx) => {
    const step = { left: -1, up: -1, right: 1, down: 1 }[e.key], end = { home: 0, end: usable.length - 1 }[e.key];
    if ((!step && end == null) || otherMods(e)) return;
    cx.stop_propagation();
    choose(usable[end ?? (at < 0 ? 0 : (at + step + usable.length) % usable.length)], cx);
  } }));
}
// Any modifier that makes a plain key mean something else.
export const otherMods = e => Boolean(e.modifiers?.control || e.modifiers?.alt || e.modifiers?.platform || e.modifiers?.shift);

// The switch alone, for a row whose list reports the click.
export const switchMark = (t, on) => h_flex().flex_none().w(32).h(18).p(2).rounded_full().bg(on ? t.text : t.control)
  .when(on, el => el.justify_end()).child(div().size(14).rounded_full().bg(t.panel));
// A native switch. bare hides the words, for a settingRow that already shows them.
export function toggle(t, id, words, checked, change, disabled = false, bare = false) {
  return Switch.new(id).accessibility_label(words).checked(checked).disabled(disabled)
    .on_change((value, cx) => {
      if (disabled) return;
      change(value, cx);
      cx.notify();
    })
    .child(line().min_h(buttonSize.small).when(disabled, el => el.opacity(0.6)).when(!disabled, el => el.cursor_pointer())
      .child(switchMark(t, checked))
      .when(!bare, el => el.child(div().min_w(0).whitespace_normal().text_size(type.control).line_height(lineHeight.control).child(words))));
}

// The 16 px box alone, for a row whose list reports the click.
export const checkMark = (t, checked) => line(0).flex_none().size(16).justify_center().rounded(radius.mark)
  .when(checked, el => el.bg(t.text).child(uiIcon(t, "check", 12, t.panel)))
  .when(!checked, el => el.border_1().border_color(t.control));
export function checkbox(t, view, id, { label, checked, onChange, bare = false, disabled = false }) {
  const change = (_, cx) => { cx.stop_propagation(); onChange(!checked, cx); cx.notify(); };
  const el = line().id(id).flex_none().min_h(buttonSize.small).when(bare, el => el.w(buttonSize.small).justify_center())
    .child(checkMark(t, checked)).when(!bare, el => el.child(text(t, label, "control", t.text)));
  if (disabled) return el.opacity(0.6);
  return el.relative().cursor_pointer().on_click(change)
    .child(focusKey(t, view, id, change, `${label}, ${checked ? "checked" : "not checked"}`, { role: "check_box" }));
}

// Text fields. Make one in init or in an event, never in a render, then draw it with input() or textarea().
// rows: [min, max] makes a field of several lines that grows. The returned state is Herdr's: value(), set_value(), focus().
export function createInput(view, id, { value = "", placeholder = "", rows, onChange, onSubmit, onBlur } = {}) {
  const field = rows ? TextareaState.new({ value, placeholder, rows: rows[0] }) : InputState.new({ value, placeholder });
  if (rows) field.set_auto_grow(...rows);
  const inputs = view.directorInputs ??= new Map();
  removeInput(view, id);
  inputs.set(id, own(view, field));
  field.on("focus", (_, cx) => { view.directorTyping = id; cx.notify(); });
  field.on("blur", (e, cx) => {
    if (view.directorTyping === id) view.directorTyping = null;
    onBlur?.(e, cx);
    cx.notify();
  });
  field.on("change", (e, cx) => { onChange?.(field.value(), cx); cx.notify(); });
  if (onSubmit) field.on("submit", (_, cx) => onSubmit(field.value(), cx));
  return field;
}
// What was typed in a field after sent left it, while the command ran.
export const typedSince = (now, sent) => now.startsWith(sent) ? now.slice(sent.length) : now;
// For a form that closes once it is saved: call it before the command, then ask it if the form still holds what was sent.
export const untouched = read => { const sent = JSON.stringify(read()); return () => JSON.stringify(read()) === sent; };
export function removeInput(view, id) {
  const field = view.directorInputs?.get(id);
  if (!field) return;
  view.directorInputs.delete(id);
  if (view.directorTyping === id) view.directorTyping = null;
  view.directorOwned?.delete(field);
  field.release();
}
// Marks a key typed in a field, so the page's router leaves letters alone. Wrap any field drawn by hand in it.
export const typing = (view, el) => el.on_key_down(e => { view.directorTyped = { key: e.keystroke, at: Date.now() }; });
function frame(t, view, id, label, { icon, error, mono, step = "control", bare }, field) {
  const on = view.directorTyping === id, edge = on ? t.action : error ? t.danger : t.control, thick = on && !bare;
  return typing(view, line().id(id).w_full().rounded(radius.action).cursor_text()
    .when(!bare, el => el.px(thick ? 7 : 8).bg(t.tile).border_color(edge)).when(!bare && !thick, el => el.border_1()).when(thick, el => el.border_2())
    .on_mouse_down("left", (_, cx) => cx.stop_propagation())
    .when(icon, el => el.child(uiIcon(t, icon, buttonSize.smallIcon, t.muted)))
    .child(field.flex_1().min_w(0).font_family(mono ? t.type.data : t.type.ui).text_size(type[step]).line_height(lineHeight[step])
      .text_color(t.text).accessibility_label(label)));
}
// bare: no frame, for a title or a search field that fills its own bar.
export function input(t, view, id, { label, high = size.input, ...look }) {
  return frame(t, view, id, label, look, Input.new(view.directorInputs.get(id)).h_full()).h(high);
}
export function textarea(t, view, id, { label, step = "body", ...look }) {
  return frame(t, view, id, label, { step, ...look }, Textarea.new(view.directorInputs.get(id))).when(!look.bare, el => el.py(6));
}

// A line of settings. icon: an element before the label. control: a toggle (bare), a segmented, a select or an input. narrow (under 560 px) puts it below.
export function settingRow(t, { label, icon, hint, control: right, narrow = false, error, saved }) {
  const name = text(t, label, "control", t.text).font_medium();
  const words = v_flex().flex_1().min_w(0).gap(2).child(icon ? line(6).child(icon).child(name) : name)
    .when(hint, el => el.child(text(t, hint, "small", t.muted).max_w(480).whitespace_normal()))
    .when(error, el => el.child(typeof error === "string" ? text(t, error, "small", t.danger).whitespace_normal() : error));
  const side = line(12).flex_none().when(saved, el => el.child(text(t, "Saved", "small", t.muted).role("status"))).when(right, el => el.child(right));
  return (narrow ? v_flex().gap(8) : line(24)).w_full().min_h(44).py(8).justify_center().when(!narrow, el => el.justify_between())
    .child(words).child(side);
}
// Rows of settings under a title, with one line between two rows: a list for scrollPage, or one element.
export function settingRows(t, title, rows) {
  const shown = rows.filter(Boolean).map((el, i, all) => i < all.length - 1 ? el.border_b_1().border_color(t.divider) : el);
  return title ? [text(t, title, "section", t.text).font_semibold().pb(4), ...shown] : shown;
}
export const settingGroup = (t, title, rows) => v_flex().w_full().children(settingRows(t, title, rows));
// A bordered box as a list for scrollPage, for a box that can be higher than the window. rows: what it holds, one under the other.
export const boxRows = (t, rows) => rows.map((el, i) => v_flex().w_full().flex_none().overflow_hidden().border_x_1().border_color(t.divider)
  .when(i === 0, el => el.border_t_1().rounded_t(radius.card)).when(i === rows.length - 1, el => el.border_b_1().rounded_b(radius.card)).child(el));

// Elements with gap between two of them, as a list for scrollPage or followTab.
export const spaced = (gap, rows) => rows.filter(Boolean).map((el, i) => v_flex().w_full().flex_none().when(i, el => el.pt(gap)).child(el));
/* The rows of what scrolls: Tab brings the row of the control it reaches into view. scroll: the ScrollHandle that the parent of the rows tracks.
 * Herdr scrolls to a direct child only, and does not say where a control is: so give every child of that parent here, in order, and split what has
 * several controls and can be higher than the window. Herdr keeps the press of Tab for itself. The control that has just got the keyboard hears
 * the key come up. */
export const followTab = (scroll, rows) => rows.filter(Boolean).map((el, i) => el.on_key_up((e, cx) => {
  if (e.key !== "tab") return;
  scroll.scroll_to_item(i);
  cx.notify();
}));
/* The part of a page that scrolls, in one column. scroll: a ScrollHandle of the view. parts: elements, with gap between two of them. A part
 * that is a list of rows (settingRows, boxRows, spaced) has none between its rows. max: the width of the column, without pad on each side. */
export function scrollPage(id, scroll, parts, { max, pad, top = 24, bottom = 32, gap = 24 }) {
  const rows = parts.map(part => [part].flat(2).filter(Boolean)).filter(part => part.length).flatMap((part, i) => part.map((el, j) => [el, j ? 0 : i ? gap : top]));
  return v_flex().id(id).flex_1().w_full().min_h(0).track_scroll(scroll).overflow_y_scrollbar().items_center()
    .children(followTab(scroll, rows.map(([el, above], i) => v_flex().w_full().max_w(max + 2 * pad).flex_none().px(pad).pt(above).when(i === rows.length - 1, el => el.pb(bottom)).child(el))));
}

// label: { name, color }. The color stays in the dot, so any #RRGGBB is readable.
export const labelDot = label => div().flex_none().size(8).rounded_full().bg(label.color);
export const labelChip = (t, label) => line(6).flex_none().h(20).px(8).rounded(10).border_1().border_color(t.divider)
  .child(labelDot(label)).child(text(t, label.name, "small", t.secondary).max_w(120).truncate());

// One empty view: what is missing and the next step. keys: a shortcut that does the same as the action.
export function emptyState(t, about, hint, action) {
  const { icon, title, text: words, action: next, keys } = about && typeof about === "object" ? about : { title: about, text: hint, action };
  return v_flex().items_center().max_w(360).mx("auto").p(24).gap(8)
    .when(icon, el => el.child(uiIcon(t, icon, 24, t.muted)))
    .child(text(t, title, "section", t.text).font_semibold().text_center())
    .when(words, el => el.child(text(t, words, "control", t.secondary).text_center().whitespace_normal()))
    .when(next || keys, el => el.child(line(12).pt(8).when(next, el => el.child(next)).when(keys, el => el.child(keycap(t, keys)))));
}

const TOAST_MS = 5000;
// One message at the bottom right of the page. action: { label, run(cx) }, such as Undo. It goes after 5 s, never under the pointer.
export function showToast(view, cx, { text: words, action, failed = false }) {
  view.directorToast = { words, action, failed, over: false, turn: 0 };
  waitToast(view, cx, view.directorToast);
  cx.notify();
}
function waitToast(view, cx, shown) {
  const turn = ++shown.turn;
  cx.timer.after(TOAST_MS, cx => {
    if (view.directorToast !== shown || shown.turn !== turn || shown.over) return;
    // What went wrong while another page was open waits until it is seen, then for its whole time.
    if (shown.failed && !(shown.seen === 1 || shown.seen < turn)) return waitToast(view, cx, shown);
    view.directorToast = null;
    cx.notify();
  });
}
export function hideToast(view, cx) {
  if (!view.directorToast) return;
  view.directorToast = null;
  cx.notify();
}
// Runs the action of the toast, for mod-z. False when there is none.
export function runToast(view, cx) {
  const action = view.directorToast?.action;
  if (!action) return false;
  hideToast(view, cx);
  action.run(cx);
  return true;
}
// Draw it last in the page's root, which must be relative().
export function toastLayer(t, view) {
  const shown = view.directorToast;
  if (!shown) return div();
  shown.seen ??= shown.turn;
  return line(12).id("director-toast").absolute().bottom(16).right(16).max_w(320).min_h(40).pl(12).pr(shown.action ? 6 : 12).py(6)
    .rounded(radius.card).bg(t.raised).border_1().border_color(t.stroke).shadow_lg().role(shown.failed ? "alert" : "status")
    .on_hover((over, cx) => {
      shown.over = over;
      if (!over) waitToast(view, cx, shown);
    })
    .when(shown.failed, el => el.child(uiIcon(t, "close", buttonSize.smallIcon, t.danger)))
    .child(text(t, shown.words, "control", t.text).flex_1().min_w(0).whitespace_normal())
    .when(shown.action, el => el.child(smallButton(t, view, "director-toast-action", shown.action.label, (_, cx) => runToast(view, cx), "ghost")));
}
// What the window measures in the pixels a view writes.
export const viewport = () => {
  const zoom = settings().zoom || 1, { width, height } = window.viewport_size();
  return { width: width / zoom, height: height / zoom };
};
