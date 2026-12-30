// The design system: icons, controls, menus, rows and keys, drawn on recorders. A key goes from the focused element up
// to the root, the way GPUI sends it, until something stops it.
import test from "node:test";
import assert from "node:assert/strict";
import { palette, size } from "../mods/director/director.js";
import { directorHost } from "./director-host.js";
import { entity, strict } from "./helpers/strict.mjs";

function world({ zoom = 1, height = 800, width = 1300, platform, range, reduced = false } = {}) {
  const w = { focused: null, timers: [], renders: 0, scrolled: [], paths: [], offset: 0, viewport: { height, width, zoom } };
  const handle = () => ({ focus() { w.focused = this; }, is_focused() { return w.focused === this; }, release() { this.released = true; } });
  function element(first) {
    const node = { attrs: {}, kids: [], calls: [] };
    const el = strict(node, { get: (_, key) => key === "then" ? undefined : node[key] ?? ((...args) => {
      if (key === "child" || key === "content") node.kids.push(args[0]);
      else if (key === "children") node.kids.push(...args[0]);
      else node.attrs[key] = args.length > 1 ? args : args[0] ?? true;
      node.calls.push(key);
      return el;
    }) });
    if (first) node.kids.push(first);
    return el;
  }
  const field = options => {
    const on = {};
    let text = options.value || "";
    return Object.assign(handle(), { on: (name, fn) => { on[name] = fn; }, value: () => text, set_value(value) { text = value; }, set_auto_grow() {}, blur() {},
      type(value) { text = value; on.change?.({}, w.cx); }, submit() { on.submit?.({}, w.cx); }, emit: name => on[name]?.({}, w.cx), options });
  };
  w.cx = { notify() { w.renders++; }, stop_propagation() { w.stopped = true; }, focus_handle: handle,
    timer: { after(ms, fn) { w.timers.push({ ms, fn }); } }, spawn(fn) { w.task = fn({ ...w.cx, async sleep() {} }); } };
  w.tick = ms => { for (const timer of w.timers.splice(0)) if (timer.ms <= ms) timer.fn(w.cx); else w.timers.push(timer); };
  const scroll = () => ({ scroll_to_item: i => w.scrolled.push(i), offset: () => ({ x: 0, y: w.offset }), release() { this.released = true; } });
  const input = { new: state => { const el = element(); el.attrs.track_focus = state; return el; } };
  Object.assign(w, directorHost(element, undefined, w.viewport, { range, platform, draw: (method, args) => w.paths.push([method, ...args]),
    focused: () => w.pane && { pane: w.pane }, panes: () => w.panes || [], run: (name, args) => { (w.ran ??= []).push([name, args]); },
    ui: { InputState: { new: field }, TextareaState: { new: field }, Input: input, Textarea: input, ScrollHandle: { new: scroll }, VirtualListScrollHandle: { new: scroll },
      Popup: { new: (id, trigger) => element(trigger).id(id) } } }));
  w.view = {};
  w.initControls(w.view, w.cx, [], true);
  w.t = { ...palette("dark"), reducedMotion: reduced };
  // Draw twice: the first render says which handles are needed.
  w.draw = async make => { for (let i = 0; i < 2; i++) { w.tree = make(); w.syncControls(w.view, w.cx); await w.task; } };
  return w;
}
const nodes = (el, above = []) => !el?.attrs ? [] : [{ el, above }, ...el.kids.flatMap(kid => nodes(kid, [el, ...above]))];
const find = (tree, id) => nodes(tree).find(({ el }) => el.attrs.id === id)?.el;
const words = tree => nodes(tree).flatMap(({ el }) => el.kids.filter(kid => typeof kid === "string" || typeof kid === "number"));
const event = (key, mods = {}, char = key.length === 1 ? key : key === "space" ? " " : null) =>
  ({ key, keystroke: [...Object.keys(mods).filter(name => mods[name]).map(name => name === "platform" ? "cmd" : name), key].join("-"), key_char: mods.platform || mods.control ? null : char,
    modifiers: { control: false, alt: false, shift: false, platform: false, ...mods }, is_held: false });
function press(w, key, mods, char) {
  const e = typeof key === "string" ? event(key, mods, char) : key, at = nodes(w.tree).find(({ el }) => w.focused && el.attrs.track_focus === w.focused);
  assert.ok(at, "something has the keyboard");
  w.stopped = false;
  for (const el of [at.el, ...at.above]) {
    el.attrs.on_key_down?.(e, w.cx);
    if (w.stopped) return true;
  }
  return false;
}
// Escape in a dialog, as Herdr sends it: its own action first. The page hears the key only if nothing takes that. True: the dialog closes.
function escapeDialog(w) {
  const at = nodes(w.tree).find(({ el }) => w.focused && el.attrs.track_focus === w.focused);
  assert.ok(at, "something has the keyboard");
  w.stopped = false;
  for (const el of [at.el, ...at.above]) {
    const [name, take] = el.attrs.on_action || [];
    if (name === "overlay.close") take({ action: name }, w.cx);
    if (w.stopped) return false;
  }
  return true;
}
const click = (w, el) => el.attrs.on_click({}, w.cx);

test("each state and priority has its own name and, without color, its own shape", () => {
  const w = world(), shapes = new Map();
  const shape = make => { w.paths.length = 0; const el = make(); return { el, drawn: JSON.stringify(w.paths) }; };
  const seen = (kind, name, { el, drawn }) => {
    assert.ok(nodes(el).some(({ el }) => el.attrs.accessibility_label?.includes(name)), `${kind} says ${name}`);
    if (drawn === "[]") return; // an earlier shape, already compared
    assert.ok(!shapes.has(drawn), `${name} looks like ${shapes.get(drawn)}`);
    shapes.set(drawn, name);
  };
  for (const status of ["backlog", "todo", "doing", "blocked", "review", "done", "canceled", "decision"])
    seen("status", w.statusName(status), shape(() => w.statusIcon(w.t, status, { pct: 40 })));
  seen("status", "Paused", shape(() => w.statusIcon(w.t, "doing", { paused: true })));
  for (const priority of ["now", "high", "medium", "low", null]) seen("priority", w.priorityName(priority), shape(() => w.priorityIcon(w.t, priority)));
  assert.equal(shapes.size, 14);
  assert.equal(new Set(["working", "waiting", "external", "idle", "queued", "stopped", "disconnected", "error", "quota"].map(w.statusName)).size, 9);
  assert.equal(w.statusName("later"), "Unknown");
});

test("every control has a focus handle, a tab stop and a name, and reduced motion moves nothing", async () => {
  for (const reduced of [false, true]) {
    const w = world({ reduced }), { t, view } = w, go = () => {};
    w.createInput(view, "name", { value: "acme" });
    const list = [{ id: "a", label: "A" }];
    await w.draw(() => w.line().children([w.button(t, view, "b", "Save", go, "primary"), w.button(t, view, "d", "Remove", go, "danger"), w.smallButton(t, view, "s", "Retry", go),
      w.iconButton(t, view, "i", w.uiIcon(t, "more"), "More", go), w.segmented(t, view, "seg", { label: "Layout", value: "x", options: [{ value: "x", label: "List" }], onChange: go }),
      w.checkbox(t, view, "c", { label: "Estimate", checked: true, onChange: go }), w.row(t, view, "r", { onOpen: go, label: "T-1" }), w.card(t, view, "card", { onOpen: go, label: "T-2" }),
      w.groupHeader(t, view, "g", { label: "Doing", count: 2, onToggle: go, onAdd: go }), w.select(t, view, "sel", { label: "Model", value: "a", items: list, onPick: go }),
      w.propertyRow(t, view, "p", { label: "Status", empty: "Set status", items: list, onPick: go }), w.pressable(t, view, w.line().id("press"), "press", go, "Open")]));
    const stops = nodes(w.tree).filter(({ el }) => el.attrs.on_key_down);
    assert.equal(stops.length, 13);
    for (const { el } of stops) {
      assert.ok(el.attrs.track_focus, "a handle"); assert.equal(el.attrs.tab_index, 0); assert.equal(typeof el.attrs.focus, "function");
      assert.ok(el.attrs.accessibility_label || words(el).join(""), `a name for ${el.attrs.id}`);
    }
    // A click on these must leave the keyboard where it is: their handle is on a part with no size.
    for (const id of ["seg", "c", "r", "card", "g", "press"]) assert.ok(!find(w.tree, id).attrs.track_focus && find(w.tree, id + "-key").attrs.w === 0, id);
    if (reduced) assert.ok(!nodes(w.tree).some(({ el }) => el.attrs.transition || el.attrs.spin || el.attrs.loop || el.attrs.frames));
    w.releaseControls(view);
    assert.ok(stops.every(({ el }) => el.attrs.track_focus.released));
  }
});

test("the ring of a working dev turns in eight whole steps, a few times a second, and stands still with reduced motion", () => {
  const w = world(), ring = w.statusIcon(w.t, "working", { size: 14, label: "Works" }), [strip] = ring.kids, [text, drawing] = strip.kids;
  assert.ok(ring.attrs.accessibility_label === "Works" && ring.attrs.overflow_hidden);
  const [frames, ms] = text.attrs.frames;
  assert.ok(ms >= 300, "each step draws the whole window");
  // The empty lines above the strip bring one position after the other into the box.
  assert.deepEqual(frames.map(lines => (strip.attrs.top + lines.split("\n").length * parseInt(text.attrs.line_height)) / -14 + 0), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(drawing.attrs.h === 8 * 14 && !frames.join("").trim());
  const still = world({ reduced: true });
  assert.ok(!nodes(still.statusIcon(still.t, "working")).some(({ el }) => el.attrs.frames));
});

test("a busy button keeps its words for its width and takes no click", () => {
  const w = world(), busy = w.button(w.t, w.view, "send", "Send answer", () => {}, "primary", null, { loading: true });
  assert.ok(!busy.attrs.on_click && !busy.attrs.on_key_down);
  assert.equal(busy.attrs.accessibility_label, "Send answer, working");
  assert.ok(words(busy).includes("Send answer"));
  assert.equal(w.button(w.t, w.view, "off", "Off", null).attrs.opacity, 0.6);
});

test("the arrows move a segmented choice around its ends and skip what is disabled", async () => {
  const w = world(), said = [];
  let value = "a";
  const draw = () => w.draw(() => w.segmented(w.t, w.view, "mode", { label: "Mode", value, options: ["a", "b", "c"].map(id => ({ value: id, label: id, disabled: id === "b" })), onChange: next => { said.push(value = next); } }));
  await draw();
  w.view.directorFocus.get("mode").focus();
  for (const key of ["right", "right", "left", "home", "end"]) { press(w, key); await draw(); }
  assert.deepEqual(said, ["c", "a", "c", "a", "c"]);
});

test("a menu opens on the current choice, follows the keys and gives the keyboard back", async () => {
  const w = world(), picked = [];
  let items = ["Backlog", "To do", "Doing", "Done"].map(label => ({ id: label, label, checked: label === "To do", disabled: label === "Doing" }));
  const draw = () => w.draw(() => w.menu(w.t, w.view, "m", { label: "Status", items, onPick: item => picked.push(item.id), trigger: toggle => w.button(w.t, w.view, "m", "Status", toggle) }));
  const active = () => nodes(w.tree).find(({ el }) => el.attrs.aria_active_descendant)?.el.attrs.accessibility_label;
  const open = async () => { click(w, find(w.tree, "m")); await draw(); };
  await draw();
  const trigger = w.view.directorFocus.get("m");
  await open();
  assert.equal(active(), "To do");
  for (const [key, on] of [["down", "Done"], ["down", "Backlog"], ["up", "Done"], ["home", "Backlog"], ["end", "Done"]]) {
    assert.ok(press(w, key)); await draw();
    assert.equal(active(), on, key);
  }
  press(w, "enter"); await draw();
  assert.deepEqual(picked, ["Done"]);
  assert.equal(w.focused, trigger);
  assert.equal(w.menuOpen(w.view), null);
  // A digit takes the choice of that place, counting only those one can pick.
  await open(); press(w, "3"); await draw();
  assert.deepEqual(picked, ["Done", "Done"]);
  // A row that a digit typed with Shift gives, as on a French keyboard.
  await open(); press(w, event("&", { shift: true }, "1")); await draw();
  assert.equal(picked.at(-1), "Backlog");
  await open(); press(w, "escape"); await draw();
  assert.equal(w.focused, trigger);
  assert.equal(picked.length, 3);
  // A press outside closes it, and the click of that same press on the trigger does not open it again.
  await open();
  find(w.tree, "m-surface").attrs.on_mouse_down_out({}, w.cx);
  find(w.tree, "m-at").attrs.on_mouse_down[1]({}, w.cx);
  await draw(); click(w, find(w.tree, "m")); await draw();
  assert.equal(w.menuOpen(w.view), null);
  w.tick(0); find(w.tree, "m-at").attrs.on_mouse_down[1]({}, w.cx); await open();
  assert.equal(w.menuOpen(w.view), "m");
  // The pointer chooses when it moves only.
  const last = nodes(w.tree).find(({ el }) => el.attrs.role === "menu_item" && el.attrs.accessibility_label === "Done").el;
  assert.ok(!last.attrs.on_hover);
  last.attrs.on_mouse_move({}, w.cx); await draw();
  assert.equal(active(), "Done");
});

test("a long menu is searched, a second level goes back, and several can be checked", async () => {
  const w = world({ height: 400 }), checked = new Set();
  const items = () => Array.from({ length: 150 }, (_, i) => ({ id: "T-" + i, label: "Ticket " + i, hint: "T-" + i, checked: checked.has("T-" + i) }));
  const draw = () => w.draw(() => w.menu(w.t, w.view, "m", { label: "Depends on", multi: true, items, onPick: item => { checked.delete(item.id) || checked.add(item.id); } }));
  await draw();
  w.openMenu(w.view, "m", w.cx); await draw();
  const field = w.view.directorMenu.input;
  assert.equal(w.focused, field);
  assert.ok(words(w.tree).includes("50 more. Type to narrow the list."));
  assert.ok(find(w.tree, "m-list").attrs.h + 48 < 400, "it fits in the window");
  field.type("ticket 14"); await draw();
  assert.equal(nodes(w.tree).filter(({ el }) => el.attrs.role === "menu_item").length, 12, "14, 114 and 140 to 149");
  press(w, "down"); await draw(); field.submit(); await draw();
  assert.deepEqual([...checked], ["T-114"]);
  assert.equal(w.menuOpen(w.view), "m", "several choices keep it open");
  field.type("nothing like it"); await draw();
  assert.ok(words(w.tree).includes("No match"));
  press(w, "escape"); await draw();
  assert.equal(w.menuOpen(w.view), null);

  const ran = [], more = [{ id: "a", label: "Copy ID", run: () => ran.push("copy") }, "-", { id: "s", label: "Status", items: [{ id: "x", label: "Done", run: () => ran.push("done") }] }];
  const second = () => w.draw(() => w.menu(w.t, w.view, "more", { items: more, trigger: toggle => w.button(w.t, w.view, "more", "More", toggle) }));
  await second(); click(w, find(w.tree, "more")); await second();
  press(w, "down"); await second(); press(w, "enter"); await second();
  assert.ok(words(w.tree).includes("Done"));
  press(w, "escape"); await second();
  assert.ok(words(w.tree).includes("Copy ID"), "Esc goes back one level");
  press(w, "2"); await second(); press(w, "1"); await second();
  assert.deepEqual(ran, ["done"]);
  assert.equal(w.menuOpen(w.view), null);
});

test("a view closed, then started again, never uses a field it has released", async () => {
  const w = world(), items = Array.from({ length: 9 }, (_, i) => ({ id: "i" + i, label: "Item " + i }));
  const draw = () => w.draw(() => w.line().child(w.input(w.t, w.view, "name", { label: "Name" })).child(w.menu(w.t, w.view, "m", { label: "Status", items, onPick() {} })));
  const start = () => { w.initControls(w.view, w.cx, [], true); return w.createInput(w.view, "name"); };
  const name = start();
  await draw(); w.openMenu(w.view, "m", w.cx); await draw();
  const { input } = w.view.directorMenu;
  w.releaseControls(w.view);
  assert.ok(name.released && input.released);
  assert.ok(!w.view.directorInputs.size && !w.menuOpen(w.view), "nothing is left to draw");
  start();
  await draw(); w.openMenu(w.view, "m", w.cx); await draw();
  assert.equal(w.focused, w.view.directorMenu.input);
  const drawn = nodes(w.tree).map(({ el }) => el.attrs.track_focus).filter(state => state?.value);
  assert.ok(drawn.length === 2 && drawn.every(state => !state.released), "the field of the page and the one of the menu");
});

test("a menu beside a field leaves it the keyboard and takes its arrows, Enter and Esc", async () => {
  const w = world(), ran = [], field = { focus() { w.focused = field; } };
  const items = ["Mia", "Noa", "Sam"].map(label => ({ id: label, label, run: () => ran.push(label) }));
  const draw = () => w.draw(() => w.menu(w.t, w.view, "names", { label: "Names", items, search: false, above: true }));
  await draw();
  assert.equal(w.menuKey(w.view, "down", w.cx), false, "closed, it takes nothing");
  field.focus();
  w.openMenu(w.view, "names", w.cx, { beside: true }); await draw();
  assert.equal(w.focused, field);
  assert.equal(nodes(w.tree)[0].el.attrs.anchor, "bottom_left");
  w.menuKey(w.view, "up", w.cx); await draw();
  assert.equal(w.menuKey(w.view, "m", w.cx), false, "letters stay in the field");
  assert.ok(w.menuKey(w.view, "enter", w.cx));
  assert.deepEqual([ran, w.menuOpen(w.view), w.focused], [["Sam"], null, field]);
  w.openMenu(w.view, "names", w.cx, { beside: true }); await draw();
  w.menuKey(w.view, "down", w.cx); w.menuKey(w.view, "tab", w.cx);
  assert.deepEqual(ran, ["Sam", "Noa"]);
  w.openMenu(w.view, "names", w.cx, { beside: true }); await draw();
  assert.ok(w.menuKey(w.view, "escape", w.cx));
  assert.deepEqual([w.menuOpen(w.view), w.focused], [null, field]);
});

test("a menu inside a popover closes alone, and both close on Esc in turn", async () => {
  const w = world();
  const draw = () => w.draw(() => w.popover(w.t, w.view, "display", { label: "Display", trigger: toggle => w.button(w.t, w.view, "display", "Display", toggle),
    content: () => w.select(w.t, w.view, "group", { label: "Group by", value: "s", items: [{ id: "s", label: "Status" }, { id: "o", label: "Owner" }], onPick() {} }) }));
  await draw(); click(w, find(w.tree, "display")); await draw(); click(w, find(w.tree, "group")); await draw();
  assert.deepEqual([w.popoverOpen(w.view), w.menuOpen(w.view)], ["display", "group"]);
  find(w.tree, "display-surface").attrs.on_mouse_down_out({}, w.cx);
  assert.equal(w.popoverOpen(w.view), "display", "a press in the menu is not outside");
  press(w, "escape"); await draw();
  assert.deepEqual([w.popoverOpen(w.view), w.menuOpen(w.view)], ["display", null]);
  press(w, "escape"); await draw();
  assert.equal(w.popoverOpen(w.view), null);
  assert.equal(w.focused, w.view.directorFocus.get("display"));
});

test("in a dialog, Escape closes the menu, then the popover, then the dialog, whoever holds them", async () => {
  const w = world(), items = Array.from({ length: 9 }, (_, i) => ({ id: "i" + i, label: "Item " + i, items: () => [{ id: "in", label: "Inside" }] })), part = {};
  let back = null, went = 0;
  w.initControls(part, w.cx, ["long"]);
  const draw = () => w.draw(() => w.escapeMenus(w.line().id("dialog"), [w.view, null, part], back)
    .child(w.popover(w.t, w.view, "display", { label: "Display", trigger: toggle => w.button(w.t, w.view, "display", "Display", toggle),
      content: () => w.select(w.t, w.view, "group", { label: "Group by", value: "s", items: [{ id: "s", label: "Status" }], onPick() {} }) }))
    .child(w.menu(w.t, part, "long", { label: "Search", items, onPick() {}, trigger: toggle => w.button(w.t, part, "long", "Search", toggle) })));
  await draw(); click(w, find(w.tree, "display")); await draw(); click(w, find(w.tree, "group")); await draw();
  assert.equal(escapeDialog(w), false); await draw();
  assert.deepEqual([w.popoverOpen(w.view), w.menuOpen(w.view)], ["display", null]);
  assert.equal(w.focused, w.view.directorFocus.get("group"), "the keyboard is back on what opened the menu");
  assert.equal(escapeDialog(w), false); await draw();
  assert.equal(w.popoverOpen(w.view), null);
  assert.equal(w.focused, w.view.directorFocus.get("display"));
  // A menu of a page inside the dialog, with the keyboard in its search field.
  click(w, find(w.tree, "long")); await draw();
  assert.equal(w.focused, part.directorMenu.input);
  assert.equal(escapeDialog(w), false); await draw();
  assert.deepEqual([w.menuOpen(part), w.focused], [null, part.directorFocus.get("long")]);
  assert.equal(escapeDialog(w), true, "nothing is open any more: Herdr closes the dialog");
  // The second level of a menu goes back to the first.
  click(w, find(w.tree, "long")); await draw(); press(w, "down"); part.directorMenu.input.submit(); await draw();
  assert.ok(words(w.tree).includes("Inside"));
  assert.equal(escapeDialog(w), false); await draw();
  assert.ok(w.menuOpen(part) && words(w.tree).includes("Item 1"));
  // On a page that is not the first one, it goes back once no menu is open.
  back = () => { went++; }; await draw();
  assert.equal(escapeDialog(w), false); await draw();
  assert.deepEqual([w.menuOpen(part), went], [null, 0]);
  assert.equal(escapeDialog(w), false);
  assert.equal(went, 1);
});

test("a control that goes while it has the keyboard gives it to the page", async () => {
  const w = world(), { t, view } = w, keys = w.keyRouter(view, w.cx, {});
  let shown = true;
  const draw = () => w.draw(() => keys.root(w.line().id("page")).children(["open", "other"].filter(id => shown || id === "other").map(id => w.button(t, view, id, id, () => {}))));
  await draw(); view.directorFocus.get("open").focus();
  shown = false; await draw();
  assert.equal(w.focused, keys.handle);
  shown = true; await draw(); view.directorFocus.get("other").focus();
  shown = false; await draw();
  assert.equal(w.focused, view.directorFocus.get("other"), "the keyboard was elsewhere");
});

test("a button that turns off while it waits keeps the keyboard, does nothing, and works again after", async () => {
  for (const quiet of [false, true]) for (const off of ["loading", "disabled"]) {
    const w = world(), { t, view } = w;
    let waits = false, ran = 0;
    const go = () => { ran++; };
    const draw = () => w.draw(() => w.line().child(w.button(t, view, "check", "Check again", waits && off === "disabled" ? null : go, "secondary", null, { quiet, loading: waits && off === "loading" }))
      .child(w.button(t, view, "other", "Other", waits ? null : go)));
    await draw();
    const handle = view.directorFocus.get("check"), at = () => nodes(w.tree).find(({ el }) => el.attrs.track_focus === handle)?.el, name = `${off}${quiet ? ", quiet" : ""}`;
    handle.focus();
    press(w, "enter");
    waits = true; await draw();
    assert.ok(at() && !handle.released, `${name}: it still has the keyboard`);
    press(w, "enter"); press(w, "space");
    assert.equal(ran, 1, `${name}: Enter does nothing while it waits`);
    assert.ok(!find(w.tree, "check").attrs.on_click && !find(w.tree, "check").attrs.cursor_pointer, name);
    assert.ok(!view.directorFocus.has("other"), "one without the keyboard is no tab stop");
    waits = false; await draw();
    assert.equal(w.focused, handle);
    press(w, "enter");
    assert.equal(ran, 2, name);
    // The keyboard went elsewhere meanwhile: off, it is no tab stop.
    waits = true; view.directorFocus.get("other").focus(); await draw();
    assert.ok(!view.directorFocus.has("check"), name);
  }
});

test("commands rank a prefix first, then a word, then letters in order, and remember the last ones", async () => {
  const w = world();
  assert.deepEqual(["Board", "Open board", "Clipboard", "Back or down", "Team"].map(name => w.rank("board", name)), [4, 3, 2, 0, 0]);
  assert.equal(w.rank("nt", "New ticket"), 1);
  const ran = [], run = id => () => ran.push(id), commands = [{ id: "new", label: "New ticket", section: "Create", run: run("new") }, { id: "board", label: "Go to board", section: "Go to", keys: "g b", run: run("board") },
    { id: "gone", label: "Gone", when: () => false, run: run("gone") }, { id: "status", label: "Set status", section: "Create", items: [{ id: "done", label: "Done", run: run("done") }] },
    ...Array.from({ length: 12 }, (_, i) => ({ id: "T-" + i, label: `T-${i} Board work`, section: "Tickets", typed: true, run: run("T-" + i) }))];
  const draw = () => w.draw(() => w.line().child(w.commandMenu(w.t, w.view, { commands })));
  const shown = () => nodes(w.tree).filter(({ el }) => el.attrs.role === "menu_item").map(({ el }) => el.attrs.accessibility_label);
  await draw(); w.openCommands(w.view, w.cx); await draw();
  assert.deepEqual(shown(), ["New ticket", "Set status", "Go to board"]);
  const field = w.view.directorMenu.input;
  field.type("board"); await draw();
  assert.equal(shown().length, 9, "8 tickets at most");
  field.type("go"); await draw(); field.submit(); await draw();
  assert.deepEqual(ran, ["board"]);
  w.openCommands(w.view, w.cx); await draw();
  assert.equal(shown()[0], "Go to board");
  assert.ok(words(w.tree).includes("Recent"));
  field.type("set"); await draw(); field.submit(); await draw();
  assert.deepEqual(shown(), ["Done"]);
  field.submit(); await draw();
  assert.deepEqual(ran, ["board", "done"]);
  assert.ok(!w.menuOpen(w.view));
});

const tickets = (count, groups = 4) => Array.from({ length: groups }, (_, g) => [{ group: "g" + g, label: "Group " + g, count: count / groups, open: true },
  ...Array.from({ length: count / groups }, (_, i) => ({ id: `${g}-${i}`, title: "Ticket" }))]).flat();
const shift = { shift: true };

test("1,000 rows draw only the visible ones, under the header of their group", async () => {
  let drawn = 0;
  const w = world({ range: (id, count) => id.endsWith("-pin") ? { start: 0, end: 1 } : { start: 600, end: Math.min(count, 620) } });
  w.createList(w.view, "list");
  const items = tickets(1000);
  await w.draw(() => w.rowList(w.t, w.view, "list", { items, row: item => { drawn++; return [w.rowTitle(w.t, item.title)]; } }));
  assert.equal(drawn, 40, "20 rows in each of the two renders");
  assert.ok(words(find(w.tree, "list-pin")).includes("Group 2"));
  // Herdr refuses a handler inside a lazy list.
  for (const id of ["list", "list-pin"]) for (const { el } of nodes(find(w.tree, id)).slice(1))
    assert.ok(!Object.keys(el.attrs).some(name => name.startsWith("on_") || name === "track_focus" || name === "transition"), id);
});

test("a list moves, checks and opens from the keyboard, and keeps its place when a row goes", async () => {
  const w = world(), did = [], { cx } = w, list = w.createList(w.view, "list");
  let items = tickets(8, 2);
  const note = name => id => did.push([name, id]);
  const draw = () => w.draw(() => w.rowList(w.t, w.view, "list", { items, checks: true, row: () => [], onOpen: note("open"), onPeek: note("peek"), onToggle: note("fold"), onAdd: note("add"), onMenu: note("menu") }));
  const keys = (...all) => { for (const key of all) list.key(Array.isArray(key) ? event(...key) : event(key), cx); };
  await draw();
  keys("down", "j", "down"); assert.equal(list.cursor, "0-2");
  keys("k"); assert.equal(list.cursor, "0-1");
  keys("enter", "space"); assert.deepEqual(did.splice(0), [["open", "0-1"], ["peek", "0-1"]]);
  assert.ok(!list.key({ ...event("c") }, cx), "other letters are for the page");
  keys("x", ["down", shift], ["down", shift]); assert.deepEqual(list.targets(), ["0-1", "0-2", "0-3"]);
  keys(["up", shift]); assert.deepEqual(list.targets(), ["0-1", "0-2"], "going back unchecks");
  keys("escape"); assert.deepEqual(list.targets(), ["0-2"], "without a checked row, the one under the cursor");
  keys(["a", { platform: true }]); assert.equal(list.targets().length, 8);
  keys("escape", "end"); assert.equal(list.cursor, "1-3");
  keys("t"); assert.deepEqual(did.splice(0), [["fold", "g1"]]);
  keys("home"); assert.equal(list.cursor, "0-0");
  assert.ok(w.scrolled.length);
  list.focus("0-2", cx); items = items.filter(item => item.id !== "0-2"); await draw();
  assert.equal(list.cursor, "0-3", "the next row takes its place");
  items = [...items].reverse(); await draw();
  assert.equal(list.cursor, "0-3", "an ID follows a new order");

  // The pointer: the check cell, the + of a header, Shift, and a plain click.
  items = tickets(8, 2); await draw();
  const box = find(w.tree, "list-list"), rows = find(w.tree, "list");
  box.attrs.on_size_change({ width: 900, height: 500 }, cx); await draw();
  const hit = (key, x, modifiers = {}) => { find(w.tree, "list-list").attrs.on_mouse_down[1]({ local_position: { x, y: 0 }, modifiers }, cx); find(w.tree, "list").attrs.on_item_click(key, cx); };
  assert.ok(rows);
  hit("r0-1", 12); assert.deepEqual([...list.checked], ["0-1"]);
  hit("r0-3", 300, shift); assert.deepEqual([...list.checked], ["0-1", "0-2", "0-3"]);
  assert.equal(did.length, 0);
  hit("r1-0", 300); hit("gg1", 300); hit("gg1", 880);
  find(w.tree, "list").attrs.on_item_secondary_click("r1-1", {}, cx);
  assert.deepEqual(did.splice(0), [["open", "1-0"], ["fold", "g1"], ["add", "g1"], ["menu", "1-1"]]);
  // A group can end with words, or with nothing.
  Object.assign(items.find(item => item.group === "g0"), { action: "OK to all" });
  Object.assign(items.find(item => item.group === "g1"), { action: null });
  await draw();
  hit("gg0", 840); hit("gg0", 700); hit("gg1", 880);
  assert.deepEqual(did, [["add", "g0"], ["fold", "g0"], ["fold", "g1"]]);
});

test("a list beside a part marks the row it shows, follows the cursor, and checks nothing", async () => {
  const w = world(), moved = [], list = w.createList(w.view, "l");
  w.syncControls(w.view, w.cx);
  const draw = () => w.draw(() => w.rowList(w.t, w.view, "l", { items: ["a", "b", "c"].map(id => ({ id })), selected: "b", row: () => [], onMove: id => moved.push(id), onOpen() {} }));
  await draw();
  assert.equal(find(w.tree, "l-r-b-fill").attrs.bg, w.t.selected);
  assert.deepEqual(["a", "b"].map(id => find(w.tree, "l-r-" + id).attrs.aria_selected), [false, true]);
  list.key(event("j"), w.cx); list.key(event("down"), w.cx);
  list.key(event("a", { platform: true }), w.cx); list.key(event("down", { shift: true }), w.cx);
  assert.deepEqual([moved, [...list.checked]], [["a", "b"], []]);
  find(w.tree, "l").attrs.on_item_click("rc", w.cx);
  assert.deepEqual(moved, ["a", "b", "c"]);
});

test("a board uses the same cursor across its columns and skips the empty ones", () => {
  const w = world(), list = w.createList(w.view, "board");
  list.set([["a", "b", "c"], [], ["d"]]);
  const go = (...keys) => keys.map(key => { list.key(event(key), w.cx); return list.cursor; });
  assert.deepEqual(go("down", "down", "down", "down", "right", "right", "left"), ["a", "b", "c", "c", "d", "d", "a"]);
});

async function page(w, extra = {}) {
  const did = [], view = w.view, list = w.createList(view, "list");
  w.createInput(view, "title", { value: "" });
  let dialog = null;
  const keys = w.keyRouter(view, w.cx, { list: () => list, dialog: () => dialog, page: { c: () => did.push("new"), "shift-f": () => did.push("clear"), "/": () => did.push("search"), "mod-enter": () => did.push("send"), escape: () => did.push("back"),
    z: () => false }, global: () => ({ "?": () => did.push("help"), "mod-k": cx => w.openCommands(view, cx, { back: keys.handle }), "g b": () => did.push("board"), "g o": () => did.push("overview"), z: () => did.push("fallback") }), ...extra });
  const draw = () => w.draw(() => keys.root(w.line().id("page")).child(w.input(w.t, view, "title", { label: "Title" })).child(w.button(w.t, view, "save", "Save", () => did.push("save")))
    .child(w.rowList(w.t, view, "list", { items: tickets(4, 1), row: () => [], onOpen: id => did.push(id) })).child(w.commandMenu(w.t, view, { commands: [{ id: "x", label: "Do it", run: () => did.push("run") }] })).child(keys.hint(w.t)));
  await draw();
  return { did, keys, draw, list, setDialog: next => { dialog = next; } };
}

test("the router gives a key to the control, the list, the page and the application, in that order", async () => {
  const w = world(), { did, keys, draw, setDialog } = await page(w), said = () => did.splice(0);
  keys.focus();
  assert.ok(press(w, "c")); press(w, "f", shift, "F"); press(w, "/"); press(w, "?", shift); press(w, "z"); press(w, "escape");
  assert.deepEqual(said(), ["new", "clear", "search", "help", "fallback", "back"]);
  press(w, "down"); press(w, "enter");
  assert.deepEqual(said(), ["0-0"], "the list has the arrows and Enter");
  w.view.directorFocus.get("save").focus();
  press(w, "enter");
  assert.deepEqual(said(), ["save"], "a focused button keeps its Enter");
  press(w, "c"); assert.deepEqual(said(), ["new"], "and leaves the letters");
  keys.focus();
  for (const mods of [{ control: true }, { alt: true }, { platform: true }]) press(w, "c", mods);
  assert.ok(!press(w, "q"));
  press(w, { ...event("c"), is_held: true });
  assert.deepEqual(said(), [], "no letter with another modifier, none on a repeat");
  setDialog({ y: () => did.push("yes") });
  press(w, "c"); press(w, "y"); press(w, "down");
  assert.deepEqual(said(), ["yes"], "a dialog keeps the page quiet");
  setDialog(null);
  // The command menu takes everything until it closes, then the page has the keyboard again.
  press(w, "k", { platform: true }); await draw();
  assert.ok(w.menuOpen(w.view));
  press(w, "c"); assert.deepEqual(said(), []);
  press(w, "escape"); await draw();
  assert.equal(w.focused, keys.handle);
  press(w, "c"); assert.deepEqual(said(), ["new"]);
});

test("typing in a field never runs a letter, and only Esc and the Cmd keys go through", async () => {
  const w = world(), { did } = await page(w);
  w.view.directorInputs.get("title").focus();
  for (const key of ["c", "g", "b", "/", "x", "1", "home"]) press(w, key);
  press(w, "?", shift); press(w, "f", shift, "F"); press(w, "a", { platform: true }); press(w, "z", { platform: true });
  assert.deepEqual(did, []);
  press(w, "enter", { platform: true }); press(w, "escape");
  assert.deepEqual(did, ["send", "back"]);
});

test("the fields, menus and toast of a part count as those of the page that holds it", async () => {
  const w = world(), part = {};
  w.initControls(part, w.cx, [], true);
  const { did, keys } = await page(w, { part: () => part });
  keys.focus();
  part.directorTyped = { key: "c", at: Date.now() };
  press(w, "c"); assert.deepEqual(did, [], "typed in a field of the part");
  press(w, "c"); assert.deepEqual(did.splice(0), ["new"]);
  w.openMenu(part, "status", w.cx); keys.focus();
  press(w, "c"); assert.deepEqual(did, []);
  w.closeMenu(part, w.cx); keys.focus();
  w.showToast(part, w.cx, { text: "Moved", action: { label: "Undo", run: () => did.push("undo") } });
  press(w, "z", { platform: true }); assert.deepEqual(did, ["undo"]);
});

test("G then a letter goes to a page, any other key cancels, and it waits one second", async () => {
  const w = world(), { did, keys, draw } = await page(w);
  keys.focus();
  press(w, "g"); await draw();
  assert.equal(keys.pending, "g");
  assert.ok(words(w.tree).includes("then a letter"));
  press(w, "b"); press(w, "g"); press(w, "c"); press(w, "c");
  assert.deepEqual(did, ["board", "new"], "C after G cancels, the next one counts");
  press(w, "g"); w.tick(1000);
  assert.equal(keys.pending, null);
  // A timer from an earlier G does not end a new one.
  press(w, "g"); press(w, "b"); press(w, "g"); const [old] = w.timers; old.fn(w.cx);
  assert.equal(keys.pending, "g");
});

test("Ctrl is the main key on Linux and Windows, Cmd on macOS", () => {
  const linux = world({ platform: "linux" }), mac = world();
  assert.deepEqual(linux.chords(event("k", { control: true })), ["mod-k"]);
  assert.deepEqual(linux.chords(event("k", { platform: true })), []);
  assert.deepEqual(mac.chords(event("z", { platform: true, shift: true })), ["mod-shift-z"]);
  assert.deepEqual([mac.keyText("mod-k"), linux.keyText("mod-k"), mac.keyText("g b"), linux.keyText("shift-f")], ["⌘K", "Ctrl+K", "G B", "Shift+F"]);
  assert.deepEqual(mac.chords(event("/", {}, null)), ["/"]);
  // Another layout: the printed character counts.
  assert.deepEqual(mac.chords(event(":", shift, "/")), ["/"]);
});

test("a quiet page never takes the keyboard on a click", async () => {
  const w = world(), { keys } = await page(w, { quiet: true });
  assert.ok(!find(w.tree, "page").attrs.track_focus);
  keys.focus();
  assert.ok(press(w, "c"));
});

test("a quiet button or menu leaves the keyboard to the terminal beside it", async () => {
  const w = world(), { t, view } = w;
  const draw = () => w.draw(() => w.line().child(w.button(t, view, "note", "Note", () => { w.noted = true; }, "ghost", null, { quiet: true }))
    .child(w.iconButton(t, view, "close", w.uiIcon(t, "close"), "Close the panel", () => {}, { quiet: true }))
    .child(w.menu(t, view, "more", { quiet: true, items: [{ id: "a", label: "All devs", run: () => { w.picked = true; } }],
      trigger: toggle => w.iconButton(t, view, "more", w.uiIcon(t, "filter"), "Filter", toggle, { quiet: true }) })));
  await draw();
  for (const [id, name] of [["note", "Note"], ["close", "Close the panel"], ["more", "Filter"]]) {
    assert.ok(!("track_focus" in find(w.tree, id).attrs), id + " would take the keyboard on a click");
    const key = find(w.tree, id + "-key").attrs;
    assert.equal(key.track_focus, view.directorFocus.get(id));
    assert.deepEqual([key.accessibility_label, key.tab_index], [name, 0]);
  }
  click(w, find(w.tree, "note"));
  assert.ok(w.noted && !w.focused);
  // The menu needs the keyboard. Its pane gets it back, unless the user pressed another one, or closed that one.
  Object.assign(w, { pane: "lead", panes: [{ pane: "lead" }] });
  const open = async () => { w.ran = []; click(w, find(w.tree, "more")); await draw(); };
  await open();
  w.pane = "head";
  assert.ok(press(w, "enter") && w.picked);
  assert.deepEqual(w.ran, [["pane.focus", { pane: "lead" }]]);
  w.pane = "lead";
  await draw(); await open();
  find(w.tree, "more-surface").attrs.on_mouse_down_out({}, w.cx);
  w.pane = "dev";
  w.tick(0);
  assert.deepEqual(w.ran, []);
  await draw();
  w.pane = "lead"; await open(); w.panes = [];
  press(w, "escape");
  assert.deepEqual(w.ran, []);
  // Opened with the keyboard, it goes back to its trigger.
  await draw();
  view.directorFocus.get("more").focus();
  press(w, "enter"); await draw(); press(w, "escape");
  assert.equal(w.focused, view.directorFocus.get("more"));
});

test("a gauge fills with its share and says it", () => {
  const w = world(), shapes = [3, 34, 100].map(pct => {
    w.paths.length = 0;
    const el = w.gaugeIcon(w.t, pct);
    assert.equal(el.attrs.accessibility_label, pct + "%");
    return JSON.stringify(w.paths);
  });
  assert.equal(new Set(shapes).size, 3);
});

test("a toast goes after five seconds, waits under the pointer, and runs its action once", async () => {
  const w = world(), done = [], { t, view, cx } = w, draw = () => w.draw(() => w.line().child(w.toastLayer(t, view)));
  const show = () => w.showToast(view, cx, { text: "T-6 moved to Review", action: { label: "Undo", run: () => done.push("undo") } });
  show(); await draw();
  assert.equal(find(w.tree, "director-toast").attrs.role, "status");
  find(w.tree, "director-toast").attrs.on_hover(true, cx); w.tick(5000);
  assert.ok(view.directorToast);
  find(w.tree, "director-toast").attrs.on_hover(false, cx); w.tick(5000);
  assert.equal(view.directorToast, null);
  show();
  assert.ok(w.runToast(view, cx) && !w.runToast(view, cx));
  assert.deepEqual(done, ["undo"]);
  w.showToast(view, cx, { text: "Cannot save", failed: true }); await draw();
  assert.equal(find(w.tree, "director-toast").attrs.role, "alert");
});

test("a failure told while another page is open waits until it is seen, then for five seconds more", async () => {
  const w = world(), { t, view, cx } = w;
  w.showToast(view, cx, { text: "Cannot save", failed: true });
  w.tick(5000); w.tick(5000);
  assert.ok(view.directorToast);
  await w.draw(() => w.line().child(w.toastLayer(t, view)));
  w.tick(5000);
  assert.ok(view.directorToast);
  w.tick(5000);
  assert.equal(view.directorToast, null);
  w.showToast(view, cx, { text: "Saved" }); w.tick(5000);
  assert.equal(view.directorToast, null, "what went well does not wait");
});

test("fields mark the focus without moving, and are freed with the view", async () => {
  const w = world(), { t, view } = w, changes = [], field = w.createInput(view, "name", { value: "a", onChange: value => changes.push(value) });
  const edge = () => { const { px, border_2, border_color } = w.input(t, view, "name", { label: "Name" }).attrs; return [px + (border_2 ? 2 : 1), border_color]; };
  assert.deepEqual(edge(), [9, t.control]);
  field.emit("focus"); assert.deepEqual(edge(), [9, t.action]);
  field.emit("blur"); field.type("ab");
  assert.deepEqual(changes, ["ab"]);
  assert.equal(w.input(t, view, "name", { label: "Name", error: true }).attrs.border_color, t.danger);
  assert.equal(w.input(t, view, "name", { label: "Name" }).attrs.h, size.input);
  w.releaseControls(view);
  assert.ok(field.released);
});

test("rows, cards and menus keep their height at every zoom", async () => {
  for (const zoom of [1, 1.25]) {
    const w = world({ zoom, height: 800 });
    const list = w.createList(w.view, "list"), draw = () => w.draw(() => w.rowList(w.t, w.view, "list", { items: tickets(4, 1), row: () => [] }));
    await draw(); find(w.tree, "list-list").attrs.on_size_change({ width: 900 * zoom, height: 500 * zoom }, w.cx); await draw();
    assert.equal(find(w.tree, "list").attrs.h, 500, "the size event is in window pixels");
    assert.equal(find(w.tree, "list-r-0-0").attrs.h, size.row);
    assert.equal(list.width, 900);
  }
});

test("the fake elements refuse the children that a real window refuses", () => {
  const w = world(), div = () => w.line(), row = div();
  for (const value of [null, undefined, false, true, [], {}, () => div()]) {
    assert.throws(() => div().child(value), /child/);
    assert.throws(() => div().children(["a", value]), /children/);
  }
  assert.throws(() => div().children(null), /expects a list/);
  assert.throws(() => div().when(true, () => null), /must return the element/);
  div().child(row);
  assert.throws(() => div().child(row), /single-use/);
  assert.deepEqual(div().child("a").child(0).child(entity({})).children([div(), ""]).when(false, () => null).kids.length, 5);
});

test("in a menu that stays open, the cursor follows its item when the order changes", async () => {
  const w = world(), on = new Set(), names = ["a", "b", "c", "d"];
  const items = () => [...names.filter(id => on.has(id)), ...names.filter(id => !on.has(id))].map(id => ({ id, label: id, checked: on.has(id) }));
  const draw = () => w.draw(() => w.menu(w.t, w.view, "m", { label: "Depends on", search: false, multi: true, items, onPick: ({ id }) => { if (!on.delete(id)) on.add(id); } }));
  await draw();
  w.openMenu(w.view, "m", w.cx); await draw();
  for (const key of ["down", "down", "enter"]) { press(w, key); await draw(); }
  assert.deepEqual([...on], ["c"]);
  w.tick(0); w.scrolled.length = 0; // the timers of the opening and of the first choice
  press(w, "enter"); await draw(); w.tick(0);
  assert.deepEqual(w.scrolled, [2], "and it is scrolled to where it went");
  assert.deepEqual([...on], [], "the same key takes it back");
});

test("a new range keeps the rows that were checked before it", () => {
  const w = world(), list = w.createList(w.view, "list"), shift = { shift: true };
  list.checks = true;
  list.set([["a", "b", "c", "d", "e", "f"]]);
  list.focus("a", w.cx);
  list.key(event("x"), w.cx);
  list.key(event("down", shift), w.cx);
  assert.deepEqual(list.targets(), ["a", "b"]);
  list.toggle("d", w.cx);
  list.focus("d", w.cx);
  list.extend("e", w.cx);
  assert.deepEqual(list.targets(), ["a", "b", "d", "e"]);
});

test("a switch is a target of 24 px", () => {
  const w = world(), el = w.toggle(w.t, "wake", "Wake on events", true, () => {}, false, true);
  assert.ok(nodes(el).some(({ el }) => el.attrs.min_h >= 24));
});

test("Tab closes a menu and gives the keyboard back", async () => {
  const w = world(), page = w.cx.focus_handle(), draw = () => w.draw(() => w.menu(w.t, w.view, "m", { label: "Status", items: [{ id: "a", label: "A" }], onPick() {} }));
  await draw();
  w.openMenu(w.view, "m", w.cx, { back: page }); await draw();
  press(w, "tab"); await draw();
  assert.equal(w.menuOpen(w.view), null);
  assert.equal(w.focused, page);
});

test("the initials of a person can be read on every color", () => {
  const w = world(), light = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (const [name, color] of w.avatarColors) {
    const el = w.avatar(w.t, { name: "Mia", avatar: { color } }), ink = nodes(el).find(({ el }) => el.attrs.text_color).el.attrs.text_color;
    const [a, b] = [light(color), light(ink)].sort((a, b) => b - a), contrast = (a + 0.05) / (b + 0.05);
    assert.ok(contrast >= 4.5, `${name}: ${contrast.toFixed(1)}`);
  }
});

// Herdr moves the keyboard itself: the page only hears Tab come up, in the control that has just got it. It scrolls to a direct child and to nothing else.
test("a page scrolls to the row of the control that Tab reaches", async () => {
  const w = world(), { t, view } = w, scroll = w.own(view, { scroll_to_item: i => w.scrolled.push(i), release() {} });
  const make = () => w.scrollPage("page", scroll, [w.text(t, "Title"), null, w.settingRows(t, "Group", [w.settingRow(t, { label: "One", control: w.button(t, view, "one", "One", () => {}) }), false,
    w.settingRow(t, { label: "Two", control: w.button(t, view, "two", "Two", () => {}) })]), w.button(t, view, "last", "Last", () => {})], { max: 640, pad: 16 });
  await w.draw(make);
  const rows = find(w.tree, "page").kids, at = id => rows.findIndex(row => find(row, id));
  assert.deepEqual([rows.length, at("one"), at("two"), at("last")], [5, 2, 3, 4], "each row is one child of what scrolls");
  assert.equal(rows[at("two")].attrs.on_key_up !== undefined, true);
  const up = (id, key) => { w.renders = 0; rows[at(id)].attrs.on_key_up(event(key), w.cx); };
  up("two", "tab");
  assert.deepEqual([w.scrolled, w.renders], [[3], 1], "the request is read at the next drawing");
  rows[at("one")].attrs.on_key_up(event("tab", { shift: true }), w.cx);
  assert.deepEqual(w.scrolled, [3, 2]);
  for (const key of ["enter", "space", "down", "a"]) up("last", key);
  assert.deepEqual(w.scrolled, [3, 2], "only Tab moves the page");
  assert.deepEqual([rows[0].attrs.pt, rows[1].attrs.pt, rows[2].attrs.pt, rows[4].attrs.pt], [24, 24, 0, 24], "a gap between two parts, none between two rows");
  assert.equal(rows.at(-1).attrs.pb, 32);
});
