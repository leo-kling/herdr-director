// The ticket screens with a fake Herdr host: what they draw, their clicks and keys, and the commands they run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { directorHost, moduleSource } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";
import { ago } from "../mods/director/terms.js";

export function load(name, result, imports = {}) {
  // In a block, so a module may use a name that another one exports.
  return Function(...Object.keys(imports), `{ ${moduleSource(name)}\nreturn ${result} }`)(...Object.values(imports));
}
export const today = "2026-12-19T10:00:00Z", earlier = "2026-12-18T10:00:00Z";
export const ticket = (n, status, extra = {}) => ({ id: "T-" + n, title: "Task " + n, status,
  created_at: today, updated_at: today, assignee: "lead", ...extra });
export const tickets = [
  ticket(1, "backlog", { assignee: "user" }),
  ticket(2, "todo"),
  ticket(3, "todo", { priority: "now", created_at: earlier, assignee: "dev", dev: "fix", paused_at: today }),
  ticket(4, "done"),
  ticket(10, "todo"),
  ticket(11, "todo", { created_at: earlier }),
  ticket(12, "review", { assignee: "user", priority: "now" }),
];
export const ids = items => items.map(item => item.id);
export const descendants = node => [node, ...node.children.flatMap(descendants)];

export const boardFile = "/repo/.director/tickets.json", privateDir = "/app/data/director";
export const eventsFile = `${privateDir}/events/${createHash("sha256").update("/repo").digest("hex")}.json`;

// options.width: the width of the screen, in the pixels of the layout.
export function host({ width = 1300, height = 690, platform } = {}) {
  const storage = new Map(), disk = new Map(), clicks = new Map(), labels = [], colors = [], scroll = [], commands = [], tasks = [];
  const icons = [], pulses = [], tips = [], styles = [], widths = [], sizes = new Map(), fields = new Map(), jumps = [];
  const timers = [], keys = new Map(), elements = new Map(), nodes = new WeakMap(), nodeList = [];
  function element(state, direction) {
    let id, color;
    const node = { direction, children: [] };
    nodeList.push(node);
    if (typeof state === "string" && state.endsWith(".svg")) {
      icons.push(state);
      node.icon = state;
    }
    const el = strict({}, { get: (_, method) => (...args) => {
      if (method === "transition") (node.transitions ??= {})[args[0]] = args[1].duration;
      if (method === "gap" || method === "accessibility_label") node[method] = args[0];
      if (method === "flex_wrap") node.flexWrap = true;
      if (method === "left" || method === "top" || method === "checked") node[method] = args[0];
      if (method === "on_change") clicks.set(id, args[0]);
      if (method === "id") {
        id = args[0];
        elements.set(id, node);
      }
      if (method === "children") node.children.push(...args[0].map(child => nodes.get(child)).filter(Boolean));
      if (method === "child" && nodes.has(args[0])) node.children.push(nodes.get(args[0]));
      if (method === "text_color") { color = node.color = args[0]; if (node.text) styles.push([node.text, color]); }
      if (method === "tooltip") { tips.push(args[0]); node.tooltip = args[0]; }
      if (method === "on_size_change") sizes.set(id, args[0]);
      if (method === "max_w") node.maxWidth = args[0];
      if (method === "ml") node.marginLeft = args[0];
      if (method === "min_w") node.minWidth = args[0];
      if (["p", "h", "min_h", "max_h", "track_scroll"].includes(method)) node[method] = args[0];
      if (method === "h_auto") node.autoHeight = true;
      if (method === "whitespace_normal") node.wrap = true;
      if (method === "flex_basis") node.basis = args[0];
      if (method === "truncate") node.truncate = true;
      if (method === "overflow_hidden" || method === "overflow_x_scrollbar") node.overflowX = method;
      if (method === "flex_none" || method === "flex_1") node.flex = method;
      if (method === "text_color" && state?.placeholder) fields.set(state.placeholder, color);
      if (method === "w") { widths.push(args[0]); node.width = args[0]; }
      if (method === "child" && typeof args[0] === "string") {
        node.text = args[0];
        labels.push(args[0]);
        styles.push([args[0], color]);
      }
      if (method === "bg") { colors.push(args[0]); node.bg = args[0]; }
      if (method === "loop") pulses.push(args[1].period);
      if (method === "on_click") clicks.set(id, args[0]);
      if (["on_item_click", "on_item_secondary_click", "on_mouse_move", "on_drag_move", "aria_selected", "disabled"].includes(method)) node[method] = args[0];
      if (method === "on_key_down") { keys.set(id, args[0]); node.keyDown = args[0]; }
      if (method === "role") node.role = args[0];
      if (method === "on_key_up") node.keyUp = args[0];
      if (method === "on_mouse_down" || method === "on_window_mouse_up") node[method] = args[1];
      if (method === "on_window_mouse_move" || method === "opacity") node[method] = args[0];
      if (method === "track_focus") node.focus = args[0];
      if (method === "tab_index" || method === "tab_stop") node.tab = true;
      if (method === "on_confirm") keys.set(state, args[0]);
      if (method === "overflow_x_scrollbar" || method === "overflow_y_scrollbar") scroll.push([id, method]);
      return el;
    } });
    nodes.set(el, node);
    return el;
  }
  const cx = { timer: { after(ms, fn) { timers.push({ ms, fn }); } }, notify() {}, stop_propagation() {}, sleep: async () => {}, spawn(fn) { tasks.push(fn(cx)); }, write_to_clipboard: text => h.copied.push(text), open_url: url => h.opened.push(url),
    focus_handle: () => ({ release() { this.on = false; }, focus() { if (h.focused) h.focused.on = false; h.focused = this; this.on = true; }, is_focused() { return Boolean(this.on); }, contains_focused() { return Boolean(this.on); } }) };
  const input = { new: ({ value, placeholder }) => {
    const handlers = {};
    return {
      placeholder, value: () => value, on(event, handler) { handlers[event] = handler; },
      set_value(next) { value = next; handlers.change?.({}, cx); }, submit(e = {}) { handlers.submit(e, cx); },
      set_step() {}, set_auto_grow() {}, focus() { handlers.focus?.({}, cx); }, blur() { handlers.blur?.({}, cx); }, release() {},
    };
  } };
  const imports = {
    ...directorHost(element, undefined, { width, height }, { platform, readTextFile: async path => h.teams?.[path] ?? h.a2a?.[path] ?? null,
      // Only director-a2a and its private file come here.
      exec: async (cmd, args) => { h.a2aCalls.push([cmd, ...args]); return { code: 0, stdout: "{}" }; }, ui: { InputState: input, TextareaState: input } }),
    h_flex: () => element(null, "row"), v_flex: () => element(null, "column"), div: element,
    InputState: input, TextareaState: input,
    props: () => ({ space: "s" }), openEditor: (path, ctx) => { h.editor = { path, ctx }; },
    Input: { new: element }, NumberInput: { new: element }, Textarea: { new: element }, appHome: () => "/app",
    Radio: { new: id => element().id(id) }, Popup: { new: element }, Select: { new: element },
    ...Object.fromEntries(["ScrollHandle", "VirtualListScrollHandle"].map(name => [name, { new: () => ({ offset: () => ({ x: 0, y: 0 }), set_offset() {}, viewport_size: () => ({ width: 1200, height: 660 }), scroll_to_item: i => jumps.push(i), release() {} }) }])),
    // Rows of a lazy list are drawn at once here.
    v_virtual_list: (id, count, sizes, key, render) => element().id(id).children(render({ start: 0, end: Math.min(count, h.onScreen ?? count) })), Scrollbar: { vertical: () => element() },
    settings: () => ({ zoom: h.zoom }), terminals: () => h.terminals, createHash,
    window: { is_window_active: () => h.active },
    readTextFile: async path => {
      if (h.files?.[path] instanceof Error) throw h.files[path];
      return h.files?.[path] ?? disk.get(path) ?? null;
    },
    async writeTextFile(path, text, expected) {
      if ((disk.get(path) ?? null) !== expected) throw new Error("stale");
      disk.set(path, text);
      if (h.deaf) await new Promise(() => {}); // the view closed on its write
    },
    Date: class extends Date { static now() { return h.now; } }, ago: (at, now = h.now) => ago(at, now),
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    async exec(cmd, args) {
      if (cmd === "mkdir") return { code: 0 };
      if (args[0] === "-IS") return h.stat?.(args) ?? { code: 1 };
      if (args[1] === "show") {
        h.reads.push(args);
        const item = h.items.find(t => t.id === args[2]);
        const revision = args.includes("--with-revision") ? h.revision : undefined;
        return item ? { code: 0, stdout: JSON.stringify({ ...item, revision }) } : { code: 3, stderr: "unknown ticket" };
      }
      commands.push([cmd, ...args]);
      if (h.hold && args[1] !== "board") await h.hold; // a promise: the command takes its time
      if (args[1] === "set" && args.includes("--if-revision")) {
        h.beforeSet?.();
        if (args[args.indexOf("--if-revision") + 1] !== h.revision)
          return { code: 4, stderr: args[2] + " no longer matches the requested conditions" };
        if (h.refusal) return { code: 4, stderr: h.refusal };
      }
      if (args[1] === "set" && args.includes("--if-status") && h.refusal) return { code: 4, stderr: h.refusal };
      if (cmd === "hc") return { code: h.interruptError ? 1 : 0 };
      if (args[1] === "set" && args.includes("--paused") && args.includes("yes")) return { code: 0,
        stdout: JSON.stringify({ notify: { kind: "pause", revision: 3 }, root: "/repo", dev: "fix" }) };
      if (args[1] === "decide" && h.refuseDecision && args.includes(h.refuseDecision)) return { code: 4, stderr: "changed" };
      if (args[1] !== "board" && h.saveError) return { code: 2, stderr: h.saveError };
      if (args[1] === "report") return { code: 0, stdout: JSON.stringify({
        root: "/repo", report: "/repo/.director/runs/fix/audit." + (h.reportFormat === "html" ? "html" : "md"), format: h.reportFormat ?? "markdown", token: "snapshot"
      }) };
      return { code: 0, stdout: JSON.stringify(args[1] === "board"
        ? { ...(h.files && { root: "/repo", path: boardFile, watch: h.watch, next_minute: h.minute }), tickets: h.items, omitted_dependencies: h.omitted } : args[1] === "add" ? { id: h.added } : args[1] === "set" ? { revision: "opaque-2" } : {}) };
    },
  };
  const { TicketsPart, layBoard } = load("tickets", "{ TicketsPart, layBoard }", imports), { openMenu } = imports;
  const newPart = () => new TicketsPart("/repo", { layout: "board" });
  const live = new Map([["fix", { engine: "codex", state: "idle", tint: "#4E8DEB" }]]);
  const h = { imports,
    newPart, imports, teamPath: imports.teamPath, a2aPath: imports.a2aPath, a2aCalls: [], icons, labels, colors, scroll, tips, styles, widths, fields, jumps, terminals: [], zoom: 1, active: true, commands, clicks, storage, disk, items: tickets,
    elements, live, cx, pulses, keys, copied: [], opened: [], focused: null, timers, reads: [], revision: "opaque-1", now: Date.parse(today) + 300000,
    async show(id) { h.part.openTicket(id, cx); await h.render(); },
    // In the side panel Files draws the list: this part has something to show only once a ticket is open.
    async open(layout, id, root = "/repo") {
      h.part = new TicketsPart(root, layout && { layout });
      h.part.poll(cx);
      await h.render();
      if (layout === "board") for (const id of ["tickets-viewport", "tickets-page"]) if (sizes.has(id)) await h.resize({ width: width * h.zoom, height: height * h.zoom }, id);
      if (id) await h.show(id);
    },
    async render() {
      while (tasks.length) await Promise.race([tasks.shift(), ...(h.hold ? [new Promise(setImmediate)] : [])]);
      h.draw();
    },
    draw() {
      nodeList.length = icons.length = pulses.length = labels.length = colors.length = scroll.length = tips.length = styles.length = widths.length = 0;
      sizes.clear(); fields.clear(); keys.clear();
      clicks.clear(); elements.clear();
      if (h.part.layout === "board" || h.part.form) h.part.render({ ...imports.directorTheme(null, h.reducedMotion), muted: "dim", danger: "red", working: "green", doing: "blue", attention: "warning", review: "purple", ansi1: "red", ansi3: "warning", ansi5: "purple", foreground: "fg", dim: "dim", accent: "accent" }, live, cx);
    },
    async resize(size, id = "viewport") {
      (sizes.get(id) ?? sizes.get("director-tickets-" + id))(size, cx);
      await h.render();
    },
    async click(id) {
      assert.ok(clicks.has("director-tickets-" + id), id);
      clicks.get("director-tickets-" + id)({}, cx);
      await h.render();
    },
    // ── The Board and the List: ids without the prefix of the side panel ──
    async tap(id, event = {}) {
      assert.ok(clicks.has(id), id);
      clicks.get(id)(event, cx);
      await h.render();
    },
    // A key where the keyboard is: the open menu, or the page.
    async key(...names) {
      for (const name of names) {
        const [key, ...mods] = name.split("-").reverse(), event = { key, keystroke: name, key_char: key.length === 1 ? key : null,
          modifiers: { shift: mods.includes("shift"), platform: mods.includes("mod"), control: false, alt: false } };
        const menu = h.part.directorMenu?.open && h.part.directorMenu, panel = menu && descendants(nodeList.findLast(node => node.role === "menu")).find(node => node.keyDown);
        if (menu?.input && key === "enter") menu.enter(cx); // the search field reports it
        else if (menu) panel.keyDown(event, cx);
        else h.part.keys.key(event, cx);
        await h.render();
      }
    },
    // The rows of an open menu, by their label.
    choices(id) { return [...elements].filter(([key]) => key.startsWith(id + "-") && /^\d+$/.test(key.slice(id.length + 1))).map(([, node]) => node.accessibility_label); },
    async pick(id, label) {
      const found = [...elements].find(([key, node]) => key.startsWith(id + "-") && /^\d+$/.test(key.slice(id.length + 1))
        && (node.accessibility_label === label || node.accessibility_label?.startsWith(label + ", ")));
      assert.ok(found, `${label} in ${h.choices(id)}`);
      await h.tap(found[0]);
    },
    async menu(id, label) {
      openMenu(h.part, id, cx);
      await h.render();
      await h.pick(id, label);
    },
    // A field of the page, by its id.
    field(id) { return h.part.directorInputs.get(id); },
    async type(id, value) { h.field(id).set_value(value); await h.render(); },
    has(...words) { return words.every(word => h.labels.some(label => word instanceof RegExp ? word.test(label) : label === word)); },
    toast() { return h.part.directorToast?.words; },
    cards() { return [...elements.keys()].filter(k => /^tickets-card-T-\d+$/.test(k)).map(k => k.slice(13)); },
    listed() { return [...elements.keys()].filter(k => /^tickets-r-T-\d+$/.test(k)).map(k => k.slice(10)); },
    column(key) { return layBoard(h.part).columns.find(c => c.key === key); },
    // Events are in window pixels, x and y here in the pixels of the layout, from the top left of the card.
    async press(id, x = 60, y = 20, modifiers = {}) {
      const { columns } = layBoard(h.part), column = columns.find(c => c.faces.some(f => f.ticket.id === id)), z = h.zoom;
      const top = column.tops[column.faces.findIndex(f => f.ticket.id === id)];
      h.grab = { x: column.left + 4 + x, y: 48 + top + y };
      elements.get(`tickets-column-${column.key}-body`).on_mouse_down({ position: { x: h.grab.x * z, y: h.grab.y * z },
        local_position: { x: (4 + x) * z, y: (top + y) * z }, modifiers }, cx);
      await h.render();
      return column;
    },
    async clickCard(id, x, y, modifiers) {
      const column = await h.press(id, x, y, modifiers);
      elements.get("tickets-viewport").on_window_mouse_up?.(h.pointer(h.grab.x, h.grab.y), cx);
      elements.get(`tickets-column-${column.key}-cards`).on_item_click(id, cx);
      await h.render();
    },
    async clickRow(id, x = 200, modifiers = {}) {
      elements.get("tickets-list").on_mouse_down({ local_position: { x: x * h.zoom, y: 0 }, modifiers }, cx);
      elements.get("tickets").on_item_click(id, cx);
      await h.render();
    },
    pointer(x, y, pressed = "left") {
      const z = h.zoom, at = { x: x * z, y: y * z };
      return { position: at, local_position: at, bounds: { width: width * z, height: height * z }, pressed_button: pressed };
    },
    async move(x, y, pressed) {
      h.now += 40;
      elements.get("tickets-viewport").on_window_mouse_move(h.pointer(x, y, pressed), cx);
      await h.render();
    },
    async drop(x, y) {
      elements.get("tickets-viewport").on_window_mouse_up(h.pointer(x, y), cx);
      await h.render();
    },
    // Runs the timers that wait now, not the ones they start.
    async tick() { for (const { fn } of timers.splice(0)) fn(cx); await h.render(); },
    middle(key) { const c = h.column(key); return c.left + c.width / 2; },
    writes() { return commands.filter(c => c[2] === "set").map(c => [c[3], ...c.slice(c.indexOf("--if-revision") + 2, c.includes("--queue") ? c.indexOf("--queue") : undefined)]); },
  };
  return h;
}
