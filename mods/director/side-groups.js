// The dialog that makes the groups of the left sidebar: a name, a color and folders. {part: "side-groups", group, folder}: the group to
// change, or a folder for a new one. side.js opens it and saves. view is the main class's instance. Never import main.js.
import { closeOverlay, exec, pickFolder, props } from "herdr";
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { avatarColors, button, createInput, escapeMenus, iconButton, input, keyRouter, labelDot, line, pressable, row, rowText, rowTitle, smallButton, statusIcon, text, uiIcon, viewport } from "./components.js";
import { base } from "./common.js";
import { dialogBox } from "./dialogs.js";
import { radius } from "./director.js";
import { readSide, saveSide, sideGroups } from "./side.js";
import { clean, movedGroup, nameProblem, withGroup, withoutGroup } from "./side-model.js";

const freshId = () => "g" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
const close = () => closeOverlay(props().overlay);

// One group in the form. Without a group, the next color that no other one has.
// first: this form is the first page of the dialog, so Escape and Cancel close it.
function edit(view, cx, group, { folder, first = false } = {}) {
  const used = new Set(sideGroups().map(({ color }) => color.toUpperCase()));
  view.sideForm = { id: group?.id ?? null, color: group?.color ?? (avatarColors.find(([, color]) => !used.has(color.toUpperCase())) ?? avatarColors[0])[1],
    folders: [...group?.folders ?? [], ...folder && !group?.folders.includes(folder) ? [folder] : []], gone: new Set(), error: "", sure: false, first };
  view.sideName = createInput(view, "side-name", { value: group?.name ?? "", placeholder: "Work", onChange: () => { if (view.sideForm) view.sideForm.error = view.sideError = ""; }, onSubmit: (_, cx) => save(view, cx) });
  view.sideForm.start = typed(view);
  check(view, cx);
  cx.timer.after(0, () => { if (!view.closed) view.sideName?.focus(); });
  cx.notify();
}
const typed = view => JSON.stringify([view.sideName.value(), view.sideForm.color, view.sideForm.folders]);
// Escape never drops what was typed. Null: it closes the dialog.
function backOf(view) {
  const form = view.sideForm;
  if (view.sideBusy) return () => {}; // the end of what it saves is near
  if (form && typed(view) !== form.start) return cx => { view.sideError = "Save or cancel your changes first."; cx.notify(); };
  return form && !form.first ? cx => list(view, cx) : null;
}
function list(view, cx) {
  view.sideForm = null;
  view.sideError = "";
  view.keys.focus();
  cx.notify();
}
// Which folders of the form are gone.
function check(view, cx) {
  const form = view.sideForm;
  if (form.folders.length) cx.spawn(async cx => {
    const r = await exec("sh", ["-c", 'for d; do [ -d "$d" ] || printf "%s\\0" "$d"; done; :', "sh", ...form.folders]).catch(() => null);
    form.gone = new Set(r?.stdout?.split("\0").filter(Boolean));
    cx.notify();
  });
}
// Runs one change of the file. What goes wrong stays on screen, with the form as it was.
function change(view, cx, next, done) {
  if (view.sideBusy) return;
  view.sideBusy = true;
  view.sideError = "";
  cx.notify();
  cx.spawn(async cx => {
    try { await saveSide(next); done?.(cx); } catch (error) { view.sideError = error.message; }
    view.sideBusy = false;
    cx.notify();
  });
}
function save(view, cx) {
  const form = view.sideForm, name = view.sideName.value();
  form.error = nameProblem(sideGroups(), form.id, name);
  if (form.error) return cx.notify();
  const group = { id: form.id ?? freshId(), name, color: form.color, folders: form.folders };
  change(view, cx, data => withGroup(data, group), cx => list(view, cx));
}
function remove(view, cx) {
  const form = view.sideForm;
  if (!form.sure) { form.sure = true; return cx.notify(); }
  change(view, cx, data => withoutGroup(data, form.id), cx => list(view, cx));
}
function addFolder(view, cx) {
  const form = view.sideForm;
  cx.spawn(async cx => {
    try {
      const folder = clean(await pickFolder({ prompt: "Add folder" }));
      if (!folder || view.sideForm !== form) return;
      if (!form.folders.includes(folder)) form.folders.push(folder);
      check(view, cx);
    } catch (error) { view.sideError = error.message || "The folder picker did not open."; }
    cx.notify();
  });
}

export function initSideGroups(view, cx) {
  view.keys = keyRouter(view, cx, { page: {
    "mod-enter": cx => view.sideForm ? save(view, cx) : false,
    n: cx => view.sideForm ? false : edit(view, cx),
  } });
  const { group, folder } = props();
  cx.spawn(async cx => {
    try { await readSide(); } catch (error) { view.sideError = error.message; view.sideBroken = true; }
    view.sideReady = true;
    const found = sideGroups().find(({ id }) => id === group);
    if (!view.sideBroken && (found || folder || !sideGroups().length)) return edit(view, cx, found, { folder: clean(folder), first: true });
    view.keys.focus();
    cx.notify();
  });
}

function swatches(view, t, form) {
  const known = avatarColors.some(([, color]) => color.toUpperCase() === form.color.toUpperCase());
  return line(4).flex_wrap().children([...avatarColors, ...known ? [] : [["Its own color", form.color]]].map(([name, color], i) => {
    const on = color.toUpperCase() === form.color.toUpperCase(), id = "side-color-" + i, act = (_, cx) => { form.color = color; cx.notify(); };
    return pressable(t, view, line(0).id(id).flex_none().size(28).justify_center().rounded(radius.action).tooltip(name).aria_selected(on).when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
      .child(line(0).size(18).justify_center().rounded_full().bg(color).when(on, el => el.child(uiIcon(t, "check", 12, "#14171C")))), id, act, name + (on ? ", chosen" : ""));
  }));
}
const field = (t, label, ...parts) => v_flex().w_full().px(16).py(8).gap(6).child(text(t, label, "small", t.secondary).font_medium()).children(parts.filter(Boolean));

function form(view, t) {
  const now = view.sideForm;
  const folders = now.folders.map((folder, i) => {
    const other = sideGroups().find(group => group.id !== now.id && group.folders.includes(folder)), lost = now.gone.has(folder);
    return line(8).w_full().h(32).child(lost ? statusIcon(t, "warning") : uiIcon(t, "folder", 14))
      .child(text(t, folder, "control", t.text).font_family(t.type.data).text_size(12).flex_1().min_w(0).truncate().tooltip(folder))
      .when(lost || other, el => el.child(text(t, lost ? "Folder gone" : `Moves from ${other.name}`, "small", lost ? t.attention : t.muted).flex_none()))
      .child(iconButton(t, view, "side-folder-" + i, uiIcon(t, "close", 14), `Remove ${base(folder)} from the group`, (_, cx) => { now.folders.splice(i, 1); cx.notify(); }, { small: true }));
  });
  return [field(t, "Name", input(t, view, "side-name", { label: "Name", error: Boolean(now.error) }), now.error && text(t, now.error, "small", t.danger).role("alert")),
    field(t, "Color", swatches(view, t, now)),
    field(t, "Folders", text(t, "The projects in these folders are in this group. When two groups hold a folder, the longest path wins.", "small", t.muted).whitespace_normal(), ...folders,
      line().child(smallButton(t, view, "side-add-folder", "Add folder", (_, cx) => addFolder(view, cx), "secondary", uiIcon(t, "plus", 14))))];
}
function groups(view, t) {
  const all = sideGroups();
  if (!all.length) return [text(t, "No group yet.", "control", t.secondary).px(16).py(8)];
  return all.map((group, i) => {
    const open = (_, cx) => edit(view, cx, group), move = by => (_, cx) => { cx.stop_propagation(); change(view, cx, data => movedGroup(data, group.id, by)); };
    return row(t, view, "side-group-" + group.id, { onOpen: open, label: "Change " + group.name }).child(labelDot(group)).child(rowTitle(t, group.name))
      .child(rowText(t, group.folders.length === 1 ? base(group.folders[0]) : `${group.folders.length} folders`).flex_none().max_w(160))
      .child(iconButton(t, view, `side-up-${group.id}`, uiIcon(t, "chevron-up", 14), `Move ${group.name} up`, i ? move(-1) : null, { small: true }))
      .child(iconButton(t, view, `side-down-${group.id}`, uiIcon(t, "chevron-down", 14), `Move ${group.name} down`, i < all.length - 1 ? move(1) : null, { small: true }));
  });
}

export function renderSideGroups(view, t) {
  const now = view.sideForm, busy = view.sideBusy, title = !now ? "Groups of the sidebar" : now.id ? "Change the group" : "New group";
  const actions = !view.sideReady ? [] : now ? [
    now.id && button(t, view, "side-delete", now.sure ? "Delete the group?" : "Delete", busy ? null : (_, cx) => remove(view, cx), now.sure ? "danger-solid" : "danger", null, { tip: "Its folders and projects stay on your disk." }), div().flex_1(),
    button(t, view, "side-back", "Cancel", (_, cx) => now.first ? close() : list(view, cx)),
    button(t, view, "side-save", now.id ? "Save" : "Make the group", (_, cx) => save(view, cx), "primary", null, { loading: busy })]
    : [div().flex_1(), button(t, view, "side-done", "Done", close), !view.sideBroken && button(t, view, "side-make", "New group", (_, cx) => edit(view, cx), "primary", uiIcon(t, "plus", 16, t.ink))];
  return escapeMenus(view.keys.root(dialogBox(t, v_flex().id("side-groups")).w_full().overflow_hidden().bg(t.raised).text_color(t.text).text_size(t.type.control)
    .child(line(8).flex_none().h(44).pl(16).pr(8).border_b_1().border_color(t.divider).child(uiIcon(t, "layers")).child(text(t, title, "control", t.text).font_medium().flex_1().role("heading"))
      .child(iconButton(t, view, "side-groups-close", uiIcon(t, "close"), "Close (Esc)", close, { small: true })))
    .child(v_flex().id("side-groups-scroll").w_full().max_h(Math.max(120, viewport().height * 0.88 - 96)).overflow_y_scrollbar()
      .child(v_flex().w_full().flex_none().py(8).children(!view.sideReady || view.sideBroken ? [] : now ? form(view, t) : groups(view, t))))
    .when(view.sideError, el => el.child(text(t, view.sideError, "control", t.danger).px(16).pb(12).whitespace_normal().role("alert")))
    .child(line(8).flex_none().h(52).px(16).border_t_1().border_color(t.divider).children(actions.filter(Boolean)))), [view], backOf(view));
}
