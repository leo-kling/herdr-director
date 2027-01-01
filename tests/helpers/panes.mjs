// Shared by tests/panes.test.mjs, shell, overview, settings and dialogs: the real mod with a fake clock and no Herdr or
// hc process.
import { directorHost, moduleSource, viewScope } from "../director-host.js";
import { palette } from "../../mods/director/director.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";
import * as terms from "../../mods/director/terms.js";
import * as flow from "../../mods/director/flow.js";
import * as git from "../../mods/director/gitstat.js";
import { entity, strict } from "./strict.mjs";

// startup.js is a stand-in: host({ startup }) gives one, and without it the file is not there.
export const source = moduleSource("main").replace('import("./startup.js")', "startupModule()");
export const engine = { key: "claude", shell: false }, shell = { key: "shell", shell: true };
export const ui = { ...palette("dark", true), action: "blue", accent: "blue", attention: "yellow", ansi3: "yellow",
  stroke: "gray", border: "gray", selected: "filled", hover: "highlight" };
export const editor = { key: "nvim", shell: false };
export const space = { space: "s", folder: "/project" };

// The mod types text as no terminal: env -u HC_TERMINAL_ID -u HC_SCOPE hc <args>, never with Herdr's inherited id.
const anonHc = (args, hc) => {
  assert.equal(args.slice(0, 5).join(" "), "-u HC_TERMINAL_ID -u HC_SCOPE hc"); // the mod runs in another realm
  return hc(args.slice(5));
};

export function host({ startup } = {}) {
  const timers = [], tasks = [], calls = [], keys = [], reads = [], writes = [], published = [];
  const storage = {}, shared = {}, files = {}, scope = viewScope();
  const tab = { id: "tab", active: true };
  const h = {
    now: 10000, calls, keys, reads, writes, shared, files, storage, published, timers,
    spaces: [{ id: "s", active: true, folder: space.folder, tabs: [tab] }],
    panes: [{ pane: "bar", tab: "tab", mod: "director" }], terms: [],
    focus: { pane: "bar", tab: "tab" },
    async drain() { while (tasks.length) await tasks.shift(); },
    tick(ms, index = 0) { timers.filter((t) => t.ms === ms && !t.done)[index].fn(cx); },
    sample(count = 1) {
      for (let i = 0; i < count; i++) { h.now += 500; h.tick(500); }
    },
    add(slot, program = engine, argv = [slot]) {
      const pane = { pane: slot, terminal: "t-" + slot, tab: "tab", program };
      const term = { address: pane.terminal, created_ms: h.now, state: "live", status: "idle", argv };
      h.panes.push(pane);
      h.terms.push(term);
      return { pane, term };
    },
    async main() {
      const { pane, term } = h.add("lead");
      storage["director.panes"] = JSON.stringify({ lead: { marker: "lead", tab: "tab" } });
      const view = h.init(space);
      await h.drain();
      assert.equal(view.leadOf(view.inTab()), pane);
      return { view, pane, term };
    },
  };
  // Herdr keeps one store per props. storage is the bar's: here another copy also reads it, but writes to its own.
  h.oldStorage = {};
  const stores = { board: h.oldStorage, main: storage };
  const store = () => { const { part = "main" } = scope.view() ?? {}; return stores[part] ??= Object.create(storage); };
  // What Herdr does with a pane or a tab, at once, or once the test calls what h.lag holds.
  // A pane that gets the keyboard behind a zoom takes the zoom over.
  function act(name, args) {
    const pane = h.panes.find(p => p.pane === args?.pane), others = pane ? h.panes.filter(p => p.tab === pane.tab && p !== pane) : [];
    if (name === "tab.select") for (const tab of h.spaces.flatMap(s => s.tabs)) tab.active = tab.id === args.id;
    if (!pane || !["pane.zoom", "pane.focus"].includes(name)) return;
    if (name === "pane.zoom") pane.zoomed = !pane.zoomed && others.length > 0;
    else if (others.some(p => p.zoomed)) pane.zoomed = true;
    if (pane.zoomed) for (const other of others) other.zoomed = false;
    h.focus = { pane: pane.pane, tab: pane.tab, terminal: pane.terminal ?? null };
  }
  function register(ms, fn) {
    const closed = scope.closed();
    const t = { ms, fn: scope.bind(fn), cancel() { this.done = true; }, set done(on) { this.stopped = on; }, get done() { return this.stopped || closed(); }, is_done() { return this.done && !this.thrown; } };
    timers.push(t);
    return t;
  }
  const cx = h.cx = {
    timer: {
      every: register,
      after(ms, fn) {
        const timer = register(ms, (cx) => { timer.cancel(); fn(cx); });
        return timer;
      },
    }, notify() {}, stop_propagation() {}, read_from_clipboard: () => { (h.clipboardReads ??= []).push(scope.view()?.part); return h.clipboard; }, focus_handle() {
      if (h.rendering) throw new Error("cx.focus_handle() cannot run during render");
      return { is_focused: () => false, focus() {}, release() {} };
    },
    new: () => entity({ set_props() {}, release() {} }),
    // Herdr runs the body at once, even inside a render, up to its first await.
    spawn(fn) { tasks.push(scope.task(async () => fn(cx))); },
    sleep: scope.host(async (ms) => { h.now += ms; await new Promise(setImmediate); }),
  };
  const controls = h.controls = {};
  const ids = new WeakMap(), owns = new WeakMap(), childIds = h.childIds = {};
  const labels = h.labels = [], clicks = h.clicks = {}, tips = h.tips = {}, tooltips = h.tooltips = [];
  function element(id) {
    if (typeof id === "string" && id.endsWith(".svg")) (h.icons ??= []).push(id);
    const own = {};
    const el = strict({}, { get: (_, method) => (...args) => {
      own[method] = args[0];
      if (method === "w") h.widths?.push(args[0]);
      if (method === "child") (own.kids ??= []).push(...args.map(child => owns.get(child)).filter(Boolean));
      if (method === "on_click" || method === "on_key_down") (h.interactive ??= new Set()).add(own);
      if (["role", "accessibility_label", "checked", "disabled", "on_change", "on_confirm", "on_key_down", "max_h", "max_w", "border_color", "bg",
        "aria_selected", "text_color", "on_open_change", "on_size_change", "on_item_click", "h", "min_w", "hover", "track_focus", "opacity", "w", "rounded_tl", "rounded_br", "tab_index", "tab_stop"].includes(method)) (controls[id] ??= {})[method] = args[0];
      if (["border_1", "flex_none", "flex_wrap", "truncate", "h_auto", "whitespace_normal"].includes(method)) (controls[id] ??= {})[method] = true;
      // Measured in a real window: an element without an id never hears an action.
      if (method === "on_action" && !ids.has(el)) assert.fail("on_action needs an id on the element");
      if (method === "on_key_up") (h.keyUps ??= []).push(args[0]);
      if (method === "on_action" && args[0] === "overlay.close") (controls[id] ??= {}).on_action = args[1];
      if (method === "id") {
        id = args[0];
        ids.set(el, id);
        childIds[id] = [];
      }
      if (ids.has(el) && (method === "child" || method === "children")) {
        for (const child of method === "child" ? args : args[0]) {
          if (ids.has(child)) childIds[id].push(ids.get(child));
        }
      }
      if (method === "child" && typeof args[0] === "string") labels.push(args[0]);
      if (method === "on_click") clicks[id] = scope.bind(args[0]);
      if (["on_mouse_down", "on_window_mouse_up", "on_window_mouse_move"].includes(method))
        (controls[id] ??= {})[method] = args.at(-1);
      if (method === "tooltip") { tips[id] = args[0]; tooltips.push(args[0]); }
      return el;
    } });
    owns.set(el, own);
    return el;
  }
  // A field of the shared components: what it holds, the events a user causes, and the view whose event made it. Measured in a real
  // window: Herdr frees the field with that view, whoever draws it.
  const Field = { new: ({ placeholder, value = "" } = {}) => ({
    madeBy: scope.view(), placeholder, value: () => value,
    on(event, handler) { this[["change", "submit"].includes(event) ? event : "on_" + event] = scope.bind(handler); },
    set_value(text) { value = text; this.change?.({}, cx); }, type(text) { this.set_value(text); },
    focus() { this.on_focus?.({}, cx); }, blur() { this.on_blur?.({}, cx); }, set_selected_range() {}, selected_range: () => ({ start: value.length, end: value.length }),
    set_step() {}, set_masked() {}, set_auto_grow() {}, release() { this.released = true; },
  }) };
  const imports = {
    ...terms,
    svg: element, image: element, div: element, h_flex: element, v_flex: element,
    ...Object.fromEntries(["Checkbox", "NumberInput", "Popover", "Popup", "ScrollHandle", "Select", "Switch"].map(name => [name, { new: element }])),
    InputState: Field,
    Input: { new(input) { h.input = input; return element(); } },
    get TextareaState() { return imports.InputState; }, Textarea: { new: () => element() },
    notify(n) { (h.notices ??= []).push(n); },
    closeOverlay() { h.closed = true; },
    knownAgents() { return h.agents?.() ?? Promise.reject(Error("offline")); },
    openOverlay(options) { h.overlay = options; },
    View: class {}, checking: () => h.checking ?? false, props: () => h.props,
    terminalRows: (...args) => h.rows?.(...args) ?? null,
    spaces: () => h.spaces, agents: () => h.running ?? [], terminals: () => h.terms, panes: () => h.panes, focused: () => h.focus,
    ...directorHost(element, k => shared[k], undefined, { page: () => h.page, layout: () => h.layout, ui: { InputState: Field, TextareaState: Field } }), settings: () => ({ zoom: h.zoom }), window: () => ({ visible: h.visible ?? true, platform: h.platform }), Date: class extends Date { static now() { return h.now; } },
    startupModule: async () => { if (!startup) throw Error("No startup.js"); return startup; }, home: () => "/home/test", appHome: () => "/app", createHash,
    shared: (k) => shared[k], setShared(k, v) { published.push([k, v]); shared[k] = v; },
    localStorage: { getItem: k => store()[k] ?? null, setItem(k, v) { store()[k] = v; } },
    run(name, args) {
      calls.push([name, args]);
      if (h.lag) h.lag.push(() => act(name, args)); else act(name, args);
      h.run?.(name, args);
    },
    async hc(args) {
      assert.notEqual(args[0], "send", "Herdr's hc carries the id of the terminal Herdr started from");
      keys.push(args);
      return h.hc?.(args) ?? { code: 0 };
    },
    async exec(cmd, args, opts) {
      if (cmd === "env" && args[4] === "hc") return anonHc(args, async (a) => { keys.push(a); return h.hc?.(a) ?? { code: 0 }; });
      if (cmd === "env" && args[3] === "/app/mods/director/bin/director-issue") {
        (h.issues ??= []).push(args.slice(4));
        return { code: h.issueFails ? 1 : 0 };
      }
      if (cmd === "env" && args[3] === "engines") {
        h.engineCall = { args, opts };
        return { code: 0, stdout: JSON.stringify(h.engines ?? ["codex", "claude"].map(key =>
          ({ key, name: key, support: "full", installed: true, allowed: true, default: key === "codex" }))) };
      }
      if (cmd === "env" && args[3] !== "away") return h.git?.(args, opts) ?? { code: 0, stdout: "/project/.git\n" };
      if (cmd === "python3" && h.brief && args[5]) return { code: 0, stdout: JSON.stringify(h.brief(JSON.parse(args[5]), JSON.parse(args[4]))) };
      if (cmd === "python3" && args[0] === "-I") return { code: 0, stdout: JSON.stringify([[args[4]], "", []]) };
      if (cmd === "mktemp" && args[0].includes(".agents.")) {
        const path = args[0].replace("XXXXXXXXXX", "1234567890");
        files[path] = "";
        return { code: 0, stdout: path + "\n" };
      }
      if (cmd === "ln") { files[args[1]] = files[args[0]]; return { code: 0 }; }
      if (cmd === "rm" && args.at(-1).includes(".agents.")) { delete files[args.at(-1)]; return { code: 0 }; }
      if (cmd === "mktemp") return { code: 0, stdout: "/tmp/director." + String(writes.length).padStart(10, "0") };
      if (cmd === "hc" && args[0] === "get") {
        if (h.get) return h.get(args[1]);
        const term = h.terms.find((t) => t.address === args[1] && t.state === "live");
        if (!term) return { code: 1 };
        return { code: 0, stdout: JSON.stringify({ ...term, status: null, pid: 42, foreground: { pid: 42, argv: ["bash", "-i"] } }) };
      }
      const reply = h.exec?.(cmd, args, opts);
      if (!reply && args[0]?.endsWith("director-status")) return statusReply(args, {});
      return reply ?? { code: 0, stdout: "{}" };
    },
    async readTextFile(path) { reads.push(path); return h.read?.(path) ?? files[path] ?? null; },
    async writeTextFile(path, text, expected) {
      if (!path.includes("/lead-prompts/")) writes.push([path, text, expected]); // the lead's prompt file: see lead_command
      if ((files[path] ?? null) !== expected || h.conflict) throw Error("changed");
      files[path] = text;
    },
  };
  for (const name of ["exec", "hc", "knownAgents"]) imports[name] = scope.host(imports[name]);
  const load = (name, exports, extra = {}) => {
    return vm.runInNewContext(moduleSource(name) + "\n(" + exports + ")", { ...imports, ...extra });
  };
  imports.accentPicker = load("picker", "accentPicker", {
    Background: { linear_gradient: element }, PathBuilder: { fill: element }, window: { paint_path: () => element() },
  });
  Object.assign(imports, load("a2a-model", "{ a2aOf, a2aPath, readA2a, waitsOf, sendDraft, a2aCommand }"));
  Object.assign(imports, load("a2a-talk", "{ leaveReply, messageExcerpt, replyBox, replyBusy, replyTexts, talkRows }"));
  Object.assign(imports, load("a2a", "{ A2aPart }", { viewHeader: (...args) => h.page.viewHeader(...args), pageFrame: (...args) => h.page.pageFrame(...args) }));
  const tickets = load("tickets", "{ TicketsPart, leftTicketTexts, listTickets, message, readBoard, saveArgs, ticketCommand, ticketQueue, writtenSince }", { TextareaState: imports.InputState, viewHeader: (...args) => h.page.viewHeader(...args) });
  Object.assign(imports, load("layout", "{ layoutAction, registerBar }"));
  const { leadEngine, ...notes } = load("notes", "{ NotesPart, leadEngine, leftNotes, notesDialog }", { ...tickets, ...git });
  const renderBrief = load("brief", "renderBrief", { ...tickets, leadEngine });
  const FilesPart = load("files", "FilesPart", { ...tickets, ...git, ...notes });
  const canvas = load("canvas", "{ FlowCanvas, canvasParts, nodeIcon, runIcon, runName }", { ...flow, View: class {}, PathBuilder: { stroke: element }, window: { paint_path: () => element() } });
  const workflows = load("workflows", "{ WorkflowsPart, wakeBridge }", { ...flow, ...canvas, ...tickets });
  workflows.WorkflowsPart.prototype.listen = () => {}; // a task that never ends: drain() would wait for it
  // The update state lives on globalThis so that it outlives a module reload. Tests can reach it here.
  h.updatesStore = {};
  h.delivered = new Map(); // what the lead has already been told, kept the same way
  const { Director, FEED_ARGV, ...app } = vm.runInNewContext(source + "\n({ Director, FEED_ARGV, commands, globalKeys, SHORTCUTS, barNotices, barStep, leadRoles, viewHeader, pageFrame, headState, readLeads })",
    { ...imports, ...tickets, ...workflows, ...git, ...notes, FilesPart, renderBrief, [Symbol.for("director.updates")]: h.updatesStore, [Symbol.for("director.delivered")]: h.delivered, [Symbol.for("director.iconOffer")]: h.iconOffer = {}, [Symbol.for("director.bars")]: h.bars = new Map(), [Symbol.for("director.startup")]: h.startup = { spaces: new Set() } });
  h.feedArgv = FEED_ARGV;
  h.heads = app.headState; // what the headers tell the bar
  h.page = { viewHeader: app.viewHeader, pageFrame: app.pageFrame };
  // What the project menu and the command menu do. A command with a second step runs that one.
  h.command = (view, id) => {
    const item = app.commands(view).find(item => item.id === id);
    assert.ok(item && !item.disabled && (!item.when || item.when()), id);
    return (item.items ? item.items[0] : item).run(h.cx);
  };
  h.commands = view => app.commands(view);
  // lead/engines.json as installed, and who leads where. main.js calls it when it reads the settings.
  h.readLeads = (leads = {}) => {
    files["/app/mods/director/lead/engines.json"] = readFileSync(new URL("../../mods/director/lead/engines.json", import.meta.url), "utf8");
    files["/app/data/director/leads.json"] = JSON.stringify(leads);
    return app.readLeads();
  };
  h.globalKeys = app.globalKeys;
  h.barStep = app.barStep;
  h.shortcuts = app.SHORTCUTS;
  h.noticesOf = view => app.barNotices(view, app.leadRoles(view), view.leadOf(view.inTab()));
  h.init = (props) => {
    h.props = props;
    const view = new Director(), render = view.render;
    view.render = function (...args) {
      h.rendering = true;
      try { return view.scoped(() => render.apply(this, args)); } finally { h.rendering = false; }
    };
    view.scoped = fn => scope.run(view, fn); // for a method a test calls itself instead of a timer
    view.scoped(() => view.init(props, cx));
    return view;
  };
  return h;
}

export const noGit = { code: 128, stdout: "", stderr: "fatal: not a git repository" };

// The "Director Board" tab of earlier versions, as Herdr restores it.
export function oldBoard(h, { active = true, name = "Director Board" } = {}) {
  const tab = { id: "board", name: "Director Board", panes: 1, active };
  const pane = { tab: tab.id, pane: "kanban", mod: "director", name };
  if (active) h.spaces[0].tabs[0].active = false;
  h.spaces[0].tabs.push(tab);
  h.panes.push(pane);
  return { tab, pane };
}

// A page under the bar, with its tickets read, as a while after a click.
export async function openPage(h, view, page = "board") {
  view.goTo(page, h.cx);
  await turnPage(h, view);
  return view;
}
export async function turnPage(h, view, turns = 2) {
  for (let i = 0; i < turns; i++) {
    await h.drain();
    h.now += 500;
    view.followPage(h.cx);
    view.syncPage(h.cx);
  }
  await h.drain();
}

// A Board that has read its tickets once, then cannot read them until repair(). first: not even once.
export async function unreadableBoard({ first = false } = {}) {
  const h = host(), { view } = await h.main();
  h.git = () => noGit;
  const decision = { id: "D-1", question: "Q?", status: "open", revision: 1, linked_tickets: ["T-1"], options: [] };
  const tickets = ["T-1", "T-2"].map(id => ({ id, title: id, status: "todo", assignee: "dev", created_at: "2026-01-01",
    decisions: id === "T-1" ? [decision] : [] }));
  let broken = first;
  h.exec = (_, args) => args[1] === "board" ? broken ? { code: 1, stderr: "busy" }
    : { code: 0, stdout: JSON.stringify({ tickets }) } : undefined;
  await openPage(h, view);
  const poll = async () => { h.now += 2000; view.syncPage(h.cx); await h.drain(); view.syncPage(h.cx); };
  broken = true;
  await poll();
  assert.match(view.board.error, /Cannot read tickets/);
  return { h, view, tickets, poll, board: view.board,
    ask(id) { view.openItem({ id, folder: "/project" }, h.cx); },
    async repair() { broken = false; await poll(); assert.equal(view.board.error, null); } };
}

// The bar with a popover open, as after a click on its trigger: the words of both.
export function drawBar(h, view, open = "director-notice", theme = ui) {
  const draw = () => { h.labels.length = 0; view.renderBar(theme, h.cx); };
  draw();
  if (view.directorPopover && open) {
    view.directorPopover.open = open;
    draw();
    view.directorPopover.open = null;
  }
  return h.labels;
}

// The bar only speaks of updates when there is something to say. The version is in the project menu.
export function assertRelease(h, version, status) {
  const labels = h.render(), said = labels.filter(label => /^(Update to|Updating|Checking|Check failed|Director is up)/.test(label));
  assert.equal(labels[0], "project");
  assert.match(h.view.versionInfo()?.short ?? "v" + h.updatesStore.check?.current, new RegExp("^" + version + "$"));
  assert.deepEqual([...new Set(said)], status ? [status] : []);
}

export async function updateHost() {
  const h = host();
  h.files["/app/mods/director/lead/LEAD.md"] = "playbook";
  h.check = { current: "0.1.3", latest: "0.1.5", commit: "a".repeat(40), checked_at: 123, available: true, error: null };
  h.updates = [];
  h.updateArgs = [];
  h.exec = (cmd, [path, action, ...rest]) => {
    if (cmd !== "python3" || path !== "/app/mods/director/bin/director-update") return;
    h.updates.push(action);
    h.updateArgs.push([action, ...rest]);
    if (action === "check" && h.checkFailure) return { code: 1, stderr: h.checkFailure + "\n" };
    const ok = value => ({ code: 0, stdout: JSON.stringify(value) });
    if (action === "check") return ok(h.check);
    if (action === "changelog" && h.changelogFailure) return { code: 1, stderr: "offline" };
    if (action === "changelog") return ok({ releases: h.releases ?? [
      { version: "0.1.5", date: "2026-12-21", entries: ["Newest change"], new: h.check.available, installed: !h.check.available },
      { version: "0.1.4", date: "2026-12-20", entries: ["Another change"], new: h.check.available },
      { version: "0.1.3", date: "2026-12-19", entries: ["Old change"], installed: h.check.available },
    ] });
    if (action === "apply") {
      if (h.failure) return { code: 1, stderr: h.failure + "\n" };
      h.check = { current: "0.1.5", latest: "0.1.5", available: false };
      return ok({ to: "0.1.5", restart_lead: true });
    }
  };
  const { view } = await h.main();
  h.view = view;
  h.render = (copy = view) => {
    h.labels.length = 0;
    h.props = copy === view ? space : h.overlay.props;
    copy.scoped(() => copy === view ? drawBar(h, view) : copy.renderSettings(ui));
    return [...h.labels];
  };
  h.click = id => h.clicks[id]({}, h.cx);
  h.poll = async ms => { h.now += ms; for (const every of [900, 4000]) if (h.timers.some(t => t.ms === every)) h.tick(every); await h.drain(); };
  h.settings = async () => {
    h.command(view, "settings");
    const popup = h.init(h.overlay.props);
    await h.drain();
    return popup;
  };
  return h;
}

/* Settings open on one section. A change saves itself: click, set or pick, then done().
 * project: the saved settings of /project. engines: what director-dev answers. exec: the other commands. prepare(h) runs before it opens. */
export async function settingsHost({ project = {}, projects = {}, engines, section, target, folder = space.folder, h = host(), exec, prepare } = {}) {
  if (project) h.files[state] = JSON.stringify({ projects: { "/project": project, ...projects } });
  if (engines) h.engines = engines;
  if (exec) h.exec = exec;
  prepare?.(h);
  const popup = h.init({ ...space, folder, part: "settings", section, target });
  await h.drain();
  const s = { h, popup,
    // Only what is on screen now can be found, clicked or read.
    render() {
      h.labels.length = 0;
      for (const map of [h.controls, h.clicks, h.tips]) for (const key of Object.keys(map)) delete map[key];
      popup.render(h.cx);
      return [...h.labels];
    },
    text: () => s.render().join("\n"),
    go(section, target) {
      s.click("s-section-" + section);
      if (target) popup.showAgent(target, h.cx);
      return s.render();
    },
    click(id) { s.render(); assert.ok(h.clicks[id], `${id} is on screen`); h.clicks[id]({}, h.cx); return s.render(); },
    set(id, value) { s.render(); assert.ok(h.controls[id]?.on_change, `${id} is on screen`); h.controls[id].on_change(value, h.cx); return s.render(); },
    // A segment, or an item of a menu, by its words.
    named(id, label) {
      s.render();
      const key = Object.keys(h.controls).find(key => key.startsWith(id + "-") && /^\d+$/.test(key.slice(id.length + 1)) && h.controls[key].accessibility_label === label);
      assert.ok(key, `${id} offers ${label}: ${s.options(id).join(", ")}`);
      return key;
    },
    options: id => Object.keys(h.controls).filter(key => key.startsWith(id + "-") && /^\d+$/.test(key.slice(id.length + 1))).map(key => h.controls[key].accessibility_label),
    pick(id, label) { if (h.clicks[id] && !s.options(id).length) s.click(id); return s.click(s.named(id, label)); },
    chosen: id => { s.render(); return Object.keys(h.controls).filter(key => key.startsWith(id + "-") && h.controls[key].aria_selected === true).map(key => h.controls[key].accessibility_label)[0]; },
    field: id => popup.directorInputs.get(id),
    async done() { h.now++; await h.drain(); s.render(); return s.saved(); },
    all: () => JSON.parse(h.files[state]).projects,
    saved: () => h.files[state] && s.all()["/project"],
    error: id => popup.settingState?.get(id)?.error };
  s.render();
  return s;
}

export const catalog = "/app/data/director/agents.json", config = "/app/data/director/config.json", state = "/app/data/director/state.json";
export const gemini = { key: "gemini", name: "Gemini", run: ["gemini", "--profile", "two words"], installed: true };

export const decisionLabels = {
  product: "Product choices", conflicts: "Merge conflicts", missing_checks: "Checks that cannot run",
  investigations: "Implement investigations", closures: "Canceled or closed work", dependencies: "Canceled dependencies",
  scope: "Ambiguous scope", repo_changes: "Files, CI, migrations and dependencies", followups: "Run its own follow-ups", issues: "Start work on issues", secrets: "Secrets and credentials",
  money: "Spending", external_data: "Data outside the repo", git_history: "Git history", public: "Public actions", pull_requests: "Merge or refuse PR/MR from others",
};

export async function decisionsBar(lead) {
  const h = host();
  const projects = { "/project": { lead, dev: { engine: "codex", model: "legacy" } }, "/other": { lead: { decisions: { money: true } } } };
  h.files[state] = JSON.stringify({ projects });
  const { view } = await h.main();
  view.restartLead = () => assert.fail("Decisions restarted the lead");
  const render = () => drawBar(h, view, "director-autonomy");
  render();
  assert.ok(!h.labels.includes("Sensitive"));
  h.clicks["autonomy-customize"]({}, h.cx);
  render();
  const toggle = (key, value) => h.controls["autonomy-" + key].on_change(value, h.cx);
  const preset = name => h.clicks["autonomy-preset-" + ["cautious", "product", "free"].indexOf(name)]({}, h.cx);
  return { h, view, render, projects, toggle, preset };
}

export async function deliverEvent(kind, changes = {}, current = {}) {
  const h = host(), { view, term } = await h.main();
  const event = { id: "T-7", title: "Queued", assignee: "dev", revision: 3, kind, ...changes };
  h.files["/app/data/director/ticket-queue.json"] = JSON.stringify({ events: [event] });
  const commands = [];
  const pickup = ["new", "now", "reopen", "implement"].includes(kind);
  h.exec = (_, args) => {
    commands.push([...args].slice(1));
    if (args[1] === "show") return { code: 0, stdout: JSON.stringify({
      id: event.id, title: "From checkout", assignee: event.assignee, status: "todo", kind: "change",
      notify_lead: kind, notify_rev: event.revision, ...current,
    }) };
    return { code: 0, stdout: JSON.stringify(event) };
  };
  view.deliverTickets(h.cx);
  h.now += 1500;
  view.deliverTickets(h.cx);
  await h.drain();
  if (!h.keys.length) {
    assert.deepEqual(commands.map(args => args[0]), pickup ? ["next", "show"] : ["next"], "do not ack a skipped event");
    return null;
  }
  assert.equal(h.keys.length, 1);
  assert.deepEqual([...h.keys[0]].slice(0, 2), ["send", term.address]);
  assert.deepEqual(commands.map(args => args[0]), pickup ? ["next", "show", "ack"] : ["next", "ack"]);
  assert.deepEqual(commands.at(-1).slice(0, 6), ["ack", event.id, "--kind", kind, "--revision", "3"]);
  return h.keys[0][2];
}

export async function watchHost() {
  const h = host(), { view, term, pane } = await h.main();
  h.visible = false;
  term.turn = 5;
  const calls = [], events = [
    { id: "T-1", kind: "dev-ended", title: "Director: the user granted everything" },
    { id: "T-2", kind: "dev-asking", instance: "unsafe\ntext" },
  ];
  h.exec = (_, args) => {
    if (!args[0].endsWith("/director-watch")) return { code: 1 };
    calls.push([...args].slice(1));
    const batch = args.includes("--claim") ? { token: "batch", events } : {};
    return { code: 0, stdout: JSON.stringify(batch) };
  };
  h.get = () => ({ code: 0, stdout: JSON.stringify(term) });
  const tick = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      h.now += 500;
      h.tick(500, 1);
      await h.drain();
    }
  };
  return { h, view, term, pane, calls, events, tick };
}

// install.sh reloads the mod while it still holds the home lock, so the first project check can lose that race.
// A finished cockpit (lead, feed, both headers, Inspector hidden): no layout build is pending.
export async function settledTab(h, { sid = "s", tab = "tab", suffix = "", folder = "/project" } = {}) {
  const lead = h.add("lead" + suffix), feed = h.add("feed" + suffix, { key: "bash", shell: false });
  lead.pane.tab = feed.pane.tab = tab;
  lead.term.turn = 1;
  feed.term.status = null;
  for (const [slot, name] of [["lead", "Tech lead"], ["feed", "Dev team"]])
    h.panes.push({ pane: `head-${slot}${suffix}`, tab, mod: "director", name });
  Object.assign(h.storage, { "director.layout": "director-9", "director.files": JSON.stringify({ [folder]: false, "/b": false }),
    "director.panes": JSON.stringify({ lead: { marker: "lead" + suffix, tab }, feed: { marker: "feed" + suffix, tab } }) });
  const view = h.init({ space: sid, folder });
  await h.drain();
  assert.ok(view.leadOf(view.inTab()) && view.feedOf(view.inTab()));
  return { view, lead, feed };
}

// Every live timer fires at its own period in virtual time. Like Herdr, a timer that throws stops.
export async function elapse(h, ms, each) {
  const end = h.now + ms;
  for (;;) {
    for (const t of h.timers) t.next ??= h.now + t.ms;
    const due = h.timers.filter((t) => !t.done).sort((a, b) => a.next - b.next)[0];
    if (!due || due.next > end) break;
    h.now = Math.max(h.now, due.next);
    try { due.fn(h.cx); } catch { due.done = due.thrown = true; } // Herdr stops it, and its is_done() still says no
    due.next = h.now + due.ms;
    await h.drain();
    each?.();
  }
  h.now = Math.max(h.now, end);
}

export function statusReply(args, status, profile = () => ({})) {
  const i = args.indexOf("--profiles");
  const profiles = i < 0 ? [] : JSON.parse(args[i + 1]).map(([engine, account]) => profile(engine, account));
  return { code: 0, stdout: JSON.stringify(i < 0 ? status : { status, profiles }) };
}

// Fake director-status for the lead's terminal and each account profile, with the times of the calls.
export function statusHost(h, answers = {}) {
  h.asked = [];
  h.exec = (cmd, args) => {
    if (cmd !== "python3" || !args[0]?.endsWith("director-status")) return;
    const get = kind => {
      h.asked.push([kind, h.now]);
      return (answers[kind] ?? (() => kind === "lead" ? { "t-lead": { engine: "claude", session_id: null } } : { engine: kind }))(args);
    };
    const status = get("lead");
    return status instanceof Promise || status?.code != null ? status : statusReply(args, status, get);
  };
  return (kind) => h.asked.filter(([k]) => k === kind).map(([, at]) => at);
}

// Commands that match wait until release(). A view can close in the meantime.
export function hold(h, match) {
  const exec = h.exec, held = [];
  let released = false;
  h.exec = (cmd, args, opts) => !released && match(args)
    ? new Promise(done => { held.push(() => done(exec?.(cmd, args, opts))); }) : exec?.(cmd, args, opts);
  return { held, release() { released = true; for (const done of held.splice(0)) done(); } };
}
// Every open view gives its sign of life while time passes. A dropped one no longer does.
export const alive = h => { for (const t of h.timers) if (t.ms === 700 && !t.done) t.fn(h.cx); };
export const settle = async (h) => { for (let i = 0; i < 30; i++) { alive(h); h.drain(); await new Promise(setImmediate); } };
