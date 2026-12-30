// node --test tests/side.test.mjs — the left sidebar with groups, drawn with stand-in elements: what it shows and what a click or a key does.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import vm from "node:vm";
import { palette } from "../mods/director/director.js";
import * as model from "../mods/director/side-model.js";
import { directorHost, moduleSource } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

function element(...args) {
  const node = { calls: {}, keys: [], kids: args.filter(arg => arg?.kids) };
  const proxy = strict(node, { get(_, key) {
    if (key in node || typeof key === "symbol" || key === "then") return node[key];
    return (...values) => {
      if (key === "child" || key === "content") node.kids.push(typeof values[0] === "function" ? values[0]() : values[0]);
      else if (key === "children") node.kids.push(...values[0]);
      else node.calls[key] = values;
      if (key === "on_key_down") node.keys.push(values[0]);
      return proxy;
    };
  } });
  return proxy;
}
const walk = node => node?.kids ? [node, ...node.kids.flatMap(walk)] : [node];
const texts = node => walk(node).filter(item => typeof item === "string" || typeof item === "number").map(String);
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);
const labels = node => walk(node).flatMap(item => item?.calls?.accessibility_label ?? []);
const plain = value => JSON.parse(JSON.stringify(value ?? null));

const FILE = "/app/data/director/side.json";
const WORK = { id: "w", name: "Work", color: "#5B8DEF", folders: ["/code"] }, LAB = { id: "l", name: "Lab", color: "#2FA084", folders: ["/lab"] };
const claude = { key: "claude", name: "Claude Code", agent: true };
const space = (id, folder, more) => ({ id, name: id, folder, machine: null, active: false, status: null, branch: null, tabs: [{ id: "tab-" + id }], ...more });
const agent = (address, space, status, more) => ({ address, space, status, pane: "p-" + address, tab: "tab-" + space, title: "✳ Task " + address, program: claude, focused: false, ...more });

function sidebar({ groups, file = groups && JSON.stringify({ version: 1, groups }), list = "spaces", width = 268, disk = "", mode = "dark", older, ...now } = {}) {
  const h = { files: file == null ? {} : { [FILE]: file }, shared: {}, ran: [], execs: [], opened: [], timers: [], tasks: [], spaces: [], agents: [], terms: [], disk, visible: true, ...now };
  const cx = h.cx = { notify() {}, stop_propagation() {}, sleep: async ms => { h.now = (h.now ?? 0) + ms; await new Promise(setImmediate); }, spawn: fn => { h.tasks.push(fn(cx)); },
    focus_handle: () => ({ focus() { h.focused = true; }, release() {}, is_focused: () => false }), timer: { every: (ms, fn) => h.timers.push({ ms, fn }), after: (ms, fn) => h.timers.push({ ms, fn, once: true }) } };
  const Field = { new: ({ value = "" }) => ({ value: () => value, set_value(next) { value = next; this.change?.({}, cx); }, on(event, fn) { this[event] = fn; }, focus() {}, blur() {}, release() {} }) };
  const host = directorHost(element, key => h.shared[key], undefined, { focused: () => h.pane && { pane: h.pane }, panes: () => [{ pane: "p-t1" }], run: (name, args) => h.ran.push([name, plain(args)]), ui: { InputState: Field, TextareaState: Field, Popup: { new: (id, trigger) => { const el = element(trigger); return el; } } } });
  const context = { ...host, ...model, Date: class extends Date { static now() { return h.now ?? 0; } }, div: element, v_flex: element, MOD: "director", HEAD: { lead: "Tech lead" }, ROLE: "director.role", PROJECT: "director.project", console,
    base: path => path.split("/").pop(), dialogBox: (t, el) => el, devLabel: term => "Dev #1 · " + term.labels["director.task"], devSlug: term => term.labels?.["director.slug"], localTerminal: term => !term.address.includes("/"), stateOf: term => term.status ?? null,
    once: read => read(), redraw: () => { h.redraws = (h.redraws ?? 0) + 1; }, settingsDir: () => "/app/data/director", toolPath: name => "/bin/" + name, appHome: () => "/app",
    spaces: () => h.spaces, agents: () => h.agents, terminals: () => h.terms, props: () => h.props, checking: () => false, theme: () => ({ chrome: "#101010" }), window: () => ({ visible: h.visible }), settings: () => ({ zoom: 1 }),
    shared: key => h.shared[key], setShared: (key, value) => { h.shared[key] = plain(value); }, setAgentOrder: list => { h.order = plain(list); }, nextCommand: () => new Promise(resolve => { h.command = resolve; }),
    openOverlay: spec => { h.opened.push(plain(spec)); return "o"; }, closeOverlay: () => { h.closed = true; }, run: (name, args) => { h.ran.push([name, plain(args)]); h.onRun?.(name, args); }, pickFolder: async () => h.picked,
    readTextFile: async path => h.files[path] ?? null, writeTextFile: async (path, words, before) => { h.beforeWrite?.(); h.beforeWrite = null; if ((h.files[path] ?? null) !== before) throw new Error("changed"); h.files[path] = words; },
    hc: async args => { h.execs.push(["hc", ...args]); return h.hc?.(args) ?? { code: 1, stdout: "" }; },
    exec: async (cmd, args, options) => { h.execs.push([cmd, ...plain(args)]); h.onExec?.(cmd, args); return cmd === "sh" && args[1] === model.SCAN ? { code: 0, stdout: h.disk } : { code: 0, stdout: h.answer ?? "" }; } };
  vm.createContext(context);
  if (older) vm.runInContext(`globalThis[Symbol.for("director.side")] = ${older}`, context);
  const api = vm.runInContext(moduleSource("side") + "\n" + moduleSource("side-groups") + "\n({ initSide, renderSide, initSideGroups, renderSideGroups })", context);
  h.END_IN_SCRIPT = vm.runInContext("END_IN_SCRIPT", context);
  const t = h.t = palette(mode, true);
  h.settle = async () => { for (let i = 0; i < 80; i++) await new Promise(setImmediate); };
  h.start = async (props = { part: "side", list }) => {
    h.props = props;
    const view = h.view = { sideWidth: width };
    host.initControls(view, cx, [], true);
    h.dialog = props.part === "side-groups";
    (h.dialog ? api.initSideGroups : api.initSide)(view, cx);
    await h.settle();
    return h;
  };
  h.draw = () => h.page = (h.dialog ? api.renderSideGroups : api.renderSide)(h.view, t, cx);
  // The header that stays at the top is drawn twice.
  h.rows = () => [...new Set(walk(h.draw()).map(item => item?.calls?.id?.[0]).filter(id => /^side-(r-|g-)/.test(id) && !id.endsWith("-fill")))];
  // A click in the list, this far from the right edge of a row.
  h.click = async (name, right = 200) => {
    h.view.directorLists.get("side").width = 268;
    h.draw();
    byId(h.page, "side-list").calls.on_mouse_down[1]({ local_position: { x: 268 - right }, modifiers: {} });
    byId(h.page, "side").calls.on_item_click[0](name, cx);
    await h.settle();
  };
  h.press = async id => { (byId(h.draw(), id) ?? assert.fail(id + " is not drawn")).calls.on_click[0]({}, cx); await h.settle(); };
  h.key = async key => { h.draw(); const took = h.view.keys.key({ key, keystroke: key, key_char: key.length === 1 ? key : null, modifiers: {}, is_held: false }, cx); await h.settle(); return took; };
  h.later = async ms => { for (const timer of h.timers.filter(timer => timer.ms === ms)) { if (timer.once) h.timers.splice(h.timers.indexOf(timer), 1); timer.fn(cx); } await h.settle(); };
  return h;
}
const disk = pairs => pairs.map(([kind, path]) => `${kind}\0${path}\0`).join("");
const both = () => ({ groups: [WORK, LAB], disk: disk([["here", "/code"], ["child", "/code/shop/"], ["child", "/code/api/"], ["here", "/lab"], ["git", "/lab"]]),
  spaces: [space("shop", "/code/shop", { active: true, status: "working", branch: "try" }), space("lab", "/lab", { status: "blocked" }), space("home", "/home/me")],
  agents: [agent("t1", "shop", "working"), agent("t2", "lab", "blocked"), agent("t3", "home", "done")] });

test("tabs of groups with a color and a count. Another group says who waits, or who has finished", async () => {
  const h = await sidebar(both()).start(), page = h.draw();
  assert.deepEqual(texts(byId(page, "side-tab-w")), ["Work", "1"]);
  assert.match(byId(page, "side-tab-l").calls.tooltip[0], /Lab, 1 open space\nWaits for you: Task t2/);
  assert.ok(labels(byId(page, "side-tab-l")).includes("Waits for you"));
  assert.ok(labels(byId(page, "side-tab-other")).includes("Finished"));
  assert.ok(!labels(byId(page, "side-tab-w")).includes("Waits for you"));
  assert.ok(walk(byId(page, "side-tab-w")).some(item => item?.calls?.bg?.[0] === "#5B8DEF"));
  assert.deepEqual(h.rows(), ["side-r-s:shop", "side-g-closed", "side-r-c:/code/api"]);
  await h.press("side-tab-l");
  assert.deepEqual(h.rows(), ["side-r-s:lab"]);
  h.spaces[0].active = false; h.spaces[2].active = true;
  assert.deepEqual(h.rows(), ["side-r-s:home"], "another space on screen brings its group");
});

test("a click opens a space, a closed project, and folds the closed ones", async () => {
  const h = await sidebar(both()).start();
  await h.click("rs:shop");
  await h.click("rc:/code/api");
  assert.deepEqual(h.ran, [["space.select", { id: "shop" }], ["space.new", { folder: "/code/api" }]]);
  await h.click("gclosed");
  assert.deepEqual(h.rows(), ["side-r-s:shop", "side-g-closed"]);
  await h.press("side-new");
  assert.deepEqual(h.ran.at(-1), ["space.new", { folder: "/code" }], "a new space stays in the group on screen");
});

test("without a group: one list, no tab, and nothing to stop as a group", async () => {
  const h = await sidebar({ ...both(), groups: undefined }).start();
  assert.deepEqual(h.rows(), ["side-r-s:shop", "side-r-s:lab", "side-r-s:home"]);
  assert.ok(!walk(h.page).some(item => /^side-tab-/.test(item?.calls?.id?.[0])));
  await h.press("side-groups");
  assert.deepEqual(h.opened[0].props, { part: "side-groups" });
  await h.press("side-new");
  assert.deepEqual(h.ran.at(-1), ["space.new", {}]);
  const agents = await sidebar({ ...both(), groups: undefined, list: "agents" }).start();
  assert.ok(!byId(agents.draw(), "side-stop"));
  assert.deepEqual(agents.rows().length, 6);
});

test("a folder that is gone is said in words, for a space and for the group", async () => {
  const h = await sidebar({ groups: [{ ...WORK, folders: ["/code", "/old"] }], spaces: [space("shop", "/code/shop", { active: true })], disk: disk([["here", "/code"], ["gone", "/old"], ["gone", "/code/shop"]]) }).start();
  assert.deepEqual(h.rows().filter(id => id.includes("-r-")), ["side-r-s:shop", "side-r-g:/old"]);
  assert.equal(texts(h.page).filter(words => words === "Folder gone").length, 2);
  await h.click("rg:/old");
  assert.deepEqual(h.opened[0].props, { part: "side-groups", group: "w" });
});

test("a file that cannot be read is said, and never written over", async () => {
  const h = await sidebar({ ...both(), file: "{ broken" }).start();
  assert.ok(texts(h.draw()).some(words => words.startsWith("Cannot read side.json")));
  assert.deepEqual(h.rows().length, 3, "the spaces are still there");
  const dialog = await sidebar({ file: "{ broken" }).start({ part: "side-groups", overlay: "o" });
  assert.ok(!byId(dialog.draw(), "side-make") && !byId(dialog.page, "side-save"));
  assert.equal(dialog.files[FILE], "{ broken");
});

test("the disk is read once at the start, then when a space opens elsewhere, on Refresh and never in a hidden window", async () => {
  const h = await sidebar(both()).start(), scans = () => h.execs.filter(([, , script]) => script === model.SCAN);
  assert.deepEqual(scans()[0].slice(3), ["sh", "/code", "/lab", "--", "/code/shop", "/home/me", "/lab"]);
  await h.later(2000);
  assert.equal(scans().length, 1);
  h.spaces.push(space("new", "/code/new"));
  h.visible = false;
  await h.later(2000);
  assert.equal(scans().length, 1);
  h.visible = true;
  await h.later(2000);
  assert.equal(scans().length, 2);
  await h.press("side-refresh");
  assert.equal(scans().length, 3);
});

test("the agents of all groups by project, with the mark of the group, and the order for the keys", async () => {
  const h = await sidebar({ ...both(), list: "agents" }).start({ part: "side", list: "spaces" }); // the list beside it reads the groups
  h.execs.length = 0;
  await h.start();
  assert.deepEqual(h.execs, []);
  assert.deepEqual(h.rows(), ['side-g-[null,"/code/shop"]', "side-r-a:t1", 'side-g-[null,"/lab"]', "side-r-a:t2", 'side-g-[null,"/home/me"]', "side-r-a:t3"]);
  assert.deepEqual(h.order, ["t1", "t2", "t3"]);
  const said = texts(h.page);
  assert.equal(texts(byId(h.page, 'side-g-[null,"/lab"]'))[0], "L", "the letter of its group");
  for (const words of ["Needs you", "Finished", "1 needs you"]) assert.ok(said.includes(words), words);
  await h.click("ra:t2");
  assert.deepEqual(h.ran, [["pane.focus", { pane: "p-t2" }]]);
});

test("a folded project still shows who waits", async () => {
  const h = await sidebar({ list: "agents", spaces: [space("lab", "/lab", { active: true })], agents: [agent("t1", "lab", "blocked"), agent("t2", "lab", "idle")] }).start();
  const key = '[null,"/lab"]';
  await h.click("g" + key);
  assert.deepEqual(h.rows(), ["side-g-" + key, "side-r-a:t1"]);
  await h.click("g" + key);
  assert.equal(h.rows().length, 3);
});

test("a dev of Director and a helper are listed without a pane, and a click peeks at them", async () => {
  const terms = [{ address: "d1", state: "live", status: "working", labels: { "director.role": "dev", "director.project": "/lab", "director.task": "Export", "director.slug": "export" } },
    { address: "h1", state: "live", status: "idle", parent: "t1", name: "scout", labels: {} }, { address: "x", state: "live", labels: {} }, { address: "w1", state: "live", status: "working", parent: "t1", labels: { "director.role": "activity" } }, { address: "t1", state: "live", labels: { "director.marker": "director-lead-1-a" } }, { address: "old", state: "dead", status: "idle", parent: "t1", labels: {} }];
  const h = await sidebar({ list: "agents", spaces: [space("lab", "/lab", { active: true })], agents: [agent("t1", "lab", "idle")], terms }).start();
  assert.deepEqual(h.rows().slice(1), ["side-r-a:t1", "side-r-a:d1", "side-r-a:h1"]);
  assert.ok(texts(h.page).includes("Dev #1 · Export") && texts(h.page).includes("scout") && texts(h.page).includes("Tech lead"));
  await h.click("ra:h1");
  assert.deepEqual(h.ran, [["terminal.peek", { terminal: "h1" }]]);
  h.onExec = cmd => { if (cmd === "python3") h.terms = h.terms.filter(term => term.address !== "d1"); };
  await h.click("ra:d1", 20);
  await h.click("ra:d1", 20);
  assert.deepEqual(h.execs.find(([cmd]) => cmd === "python3"), ["python3", "/bin/director-dev", "stop", "--", "export"], "the ticket knows that the dev has gone");
});

const one = () => ({ list: "agents", groups: undefined, spaces: [space("lab", "/lab", { active: true })], agents: [agent("t1", "lab", "working")], terms: [{ address: "t1", state: "live", labels: { "herdr.space": "lab" } }, { address: "h1", state: "live", status: "idle", parent: "t1", labels: {} }] });
test("stop asks once: a second click does it, and the shell under the agent stays", async () => {
  const h = await sidebar(one()).start();
  h.hc = () => ({ code: 0, stdout: JSON.stringify({ pid: 10, foreground: { pid: 42, name: "claude" } }) });
  h.onExec = (cmd, args) => { if (args[1]?.includes("kill -TERM")) { h.agents = []; h.terms = []; } };
  await h.click("ra:t1", 20);
  assert.ok(texts(h.draw()).includes("Stop it?"));
  assert.deepEqual([h.execs, h.ran], [[], []]);
  await h.later(4000);
  assert.ok(!texts(h.draw()).includes("Stop it?"), "the question goes away");
  await h.click("ra:t1", 20);
  await h.click("ra:t1", 60);
  assert.deepEqual(h.ran, [["terminal.kill", { terminal: "h1" }]], "its helpers end, its terminal stays");
  assert.deepEqual(h.execs.at(-1).slice(-2), ["42", "10"]);
  assert.ok(!h.view.directorToast);
});

test("Herdr keeps the state of an agent that was stopped: it leaves both lists once its shell is back, and comes back with a new agent", async () => {
  const h = await sidebar({ ...one(), agents: [agent("t1", "lab", "blocked")], spaces: [space("lab", "/lab", { active: true, status: "blocked" })] }).start(), front = (name, ...argv) => { h.terms[0].foreground = { pid: 42, name, argv }; };
  front("bash", "bash", "-c", "claude; exec bash"); // a script around it is not a prompt
  h.hc = () => ({ code: 0, stdout: JSON.stringify({ pid: 10, foreground: h.terms[0].foreground }) });
  h.onExec = (cmd, args) => { if (args[1]?.includes("kill -TERM")) front("bash", "bash", "-i"); };
  await h.click("ra:t1", 20);
  await h.click("ra:t1", 20);
  assert.ok(!h.view.directorToast);
  assert.ok(!h.rows().some(id => id.includes("t1")));
  await h.start({ part: "side", list: "spaces" });
  assert.ok(!labels(h.draw()).includes("Waits for you"), "nor in the space");
  delete globalThis[Symbol.for("director.side")]; // Herdr is closed and opened again: only the shared state is kept
  await h.start({ part: "side", list: "spaces" });
  assert.ok(!labels(h.draw()).includes("Waits for you"), "nor after a restart");
  front("claude", "claude");
  assert.ok(labels(h.draw()).includes("Waits for you"));
});

test("an update of Director finds what the version before kept, with fewer keys", async () => {
  const h = await sidebar({ ...both(), older: "{ groups: [] }" }).start();
  assert.equal(h.rows().length, 3);
});

test("an agent that a script started ends, and the script goes on", { skip: process.platform === "win32" }, async () => {
  const h = sidebar(one()), child = spawn("bash", ["-c", "(sleep 60; :); echo after"]);
  let out = "";
  child.stdout.on("data", data => { out += data; });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(spawnSync("sh", ["-c", h.END_IN_SCRIPT, "sh", String(child.pid)]).status, 0);
  await new Promise(resolve => child.on("close", resolve));
  assert.equal(out, "after\n");
  assert.equal(spawnSync("sh", ["-c", h.END_IN_SCRIPT, "sh", "99999999"]).status, 3, "no program under it");
});

test("stop ends the terminal of an agent that runs without a shell, leaves a shell alone, and says what did not stop", async () => {
  const h = await sidebar(one()).start();
  h.hc = () => ({ code: 0, stdout: JSON.stringify({ pid: 10, foreground: { pid: 10, name: "claude" } }) });
  await h.click("ra:t1", 20);
  await h.click("ra:t1", 20);
  assert.deepEqual(h.ran.at(-1), ["terminal.kill", { terminal: "t1" }]);
  const shell = await sidebar(one()).start();
  shell.hc = () => ({ code: 0, stdout: JSON.stringify({ pid: 10, foreground: { pid: 10, name: "-zsh" } }) });
  await shell.click("ra:t1", 20);
  await shell.click("ra:t1", 20);
  assert.ok(!shell.ran.some(([, args]) => args.terminal === "t1"));
});

test("the agents of the group on screen stop with a second click, and no others", async () => {
  const h = await sidebar({ ...both(), list: "agents", terms: ["t1", "t2", "t3"].map(address => ({ address, state: "live", labels: {} })) }).start({ part: "side", list: "spaces" });
  await h.start();
  h.onRun = (name, { terminal }) => { h.agents = h.agents.filter(({ address }) => address !== terminal); };
  await h.press("side-stop");
  assert.ok(texts(h.draw()).includes("Stop 1 of Work?"));
  assert.deepEqual(h.ran, []);
  await h.press("side-stop");
  assert.deepEqual(h.ran, [["terminal.kill", { terminal: "t1" }]]);
  h.shared["director.side"] = { group: "l", space: "shop" };
  h.onRun = null;
  await h.press("side-stop");
  h.shared["director.side"].group = "other";
  await h.press("side-stop");
  assert.equal(h.ran.length, 1, "another tab since: it asks again");
});

test("an agent that does not stop is said", async () => {
  const h = await sidebar({ ...one() }).start();
  await h.click("ra:t1", 20);
  await h.click("ra:t1", 20);
  assert.equal(h.view.directorToast.words, "Task t1 did not stop.");
});

test("a click elsewhere on the row goes to the agent and forgets the question", async () => {
  const h = await sidebar(one()).start();
  await h.click("ra:t1", 20);
  await h.click("ra:t1", 200);
  assert.deepEqual(h.ran, [["pane.focus", { pane: "p-t1" }]]);
  assert.ok(!h.view.sideSure);
});

test("folded, each row is one mark with its words in the tooltip", async () => {
  const h = await sidebar({ ...both(), width: 44 }).start();
  assert.deepEqual(h.rows(), ["side-r-s:shop"]);
  assert.ok(byId(h.page, "side-new") && !byId(h.page, "side-refresh"));
  assert.ok(walk(h.page).some(item => item?.calls?.tooltip?.[0]?.startsWith("shop\n/code/shop")));
  const agents = await sidebar({ ...both(), list: "agents", width: 44 }).start();
  assert.ok(agents.rows().every(id => id.startsWith("side-r-")) && agents.rows().length === 3);
  assert.ok(!byId(agents.page, "side-stop"));
});

test("with the keyboard alone: move, open, change group, stop", async () => {
  const h = await sidebar(both()).start();
  h.command("side-spaces");
  await h.settle();
  assert.ok(h.focused);
  await h.key("down");
  await h.key("enter");
  assert.deepEqual(h.ran, [["space.select", { id: "shop" }]]);
  await h.key("]");
  assert.equal(h.shared["director.side"].group, "l");
  await h.key("[");
  await h.key("[");
  assert.equal(h.shared["director.side"].group, "other", "it goes round");
  h.pane = "p-t1";
  h.ran.length = 0;
  h.command("side-spaces");
  await h.settle();
  h.pane = null;
  await h.key("escape");
  assert.deepEqual(h.ran, [["pane.focus", { pane: "p-t1" }]], "back to the terminal");
  const agents = await sidebar(one()).start();
  await agents.key("down");
  await agents.key("x");
  assert.ok(texts(agents.draw()).includes("Stop it?"));
  await agents.key("escape");
  assert.ok(!agents.view.sideSure && !agents.ran.length);
});

test("the menu of a space keeps the keyboard, which Herdr gives back to the terminal at the end of a click", async () => {
  const h = await sidebar({ ...both(), pane: "p-t1" }).start();
  h.draw();
  byId(h.page, "side").calls.on_item_secondary_click[0]("rs:shop", {}, h.cx);
  h.focused = false; // what Herdr does then
  await h.later(0);
  assert.ok(h.focused);
  await h.later(0);
  const menu = h.view.directorMenu;
  assert.equal(menu.open, "side-space");
  menu.back.focus();
  assert.deepEqual(h.ran, [["pane.focus", { pane: "p-t1" }]]);
});

test("the dialog makes a group, refuses a name taken, and keeps a change made meanwhile", async () => {
  const h = await sidebar({ groups: [WORK] }).start({ part: "side-groups", overlay: "o", folder: "/lab" });
  h.view.sideName.set_value("work");
  await h.press("side-save");
  assert.ok(texts(h.draw()).includes("Another group has this name."));
  h.view.sideName.set_value("Lab");
  h.picked = "/code/";
  await h.press("side-add-folder");
  assert.ok(texts(h.draw()).includes("Moves from Work"));
  h.beforeWrite = () => { h.files[FILE] = JSON.stringify({ later: true, groups: [WORK] }); };
  await h.press("side-save");
  const saved = JSON.parse(h.files[FILE]);
  assert.deepEqual([saved.later, saved.groups.map(({ name, folders }) => [name, folders])], [true, [["Work", []], ["Lab", ["/lab", "/code"]]]]);
  assert.notEqual(saved.groups[1].color, WORK.color, "a color that no other group has");
  await h.press("side-group-w");
  await h.press("side-delete");
  assert.equal(JSON.parse(h.files[FILE]).groups.length, 2, "the first click asks");
  await h.press("side-delete");
  assert.deepEqual(JSON.parse(h.files[FILE]).groups.map(({ name }) => name), ["Lab"]);
});

test("Escape in the dialog goes back to the list, and never drops what was typed", async () => {
  const h = await sidebar({ groups: [WORK] }).start({ part: "side-groups", overlay: "o" });
  const escape = async () => { const act = byId(h.draw(), "side-groups").calls.on_action; act?.[1]({}, h.cx); await h.settle(); return act?.[0] ?? "closes"; };
  assert.equal(await escape(), "closes", "the list is the first page");
  await h.press("side-group-w");
  assert.equal(await escape(), "overlay.close");
  assert.ok(byId(h.draw(), "side-make"), "the list again");
  await h.press("side-group-w");
  h.view.sideName.set_value("Office");
  await escape();
  assert.ok(texts(h.draw()).includes("Save or cancel your changes first.") && byId(h.page, "side-save"));
  await h.press("side-back");
  assert.ok(byId(h.draw(), "side-make") && !texts(h.page).includes("Save or cancel your changes first."));
  const one = await sidebar({ groups: [WORK] }).start({ part: "side-groups", overlay: "o", group: "w" });
  one.draw();
  assert.equal(byId(one.page, "side-groups").calls.on_action, undefined, "opened on one group, it closes");
  await one.press("side-back");
  assert.ok(one.closed);
});

test("both appearances and 40 projects draw", async () => {
  const many = Array.from({ length: 40 }, (_, i) => `/code/p${i}/`);
  for (const mode of ["dark", "light"]) {
    const h = await sidebar({ mode, groups: [WORK, LAB, { ...LAB, id: "c", name: "Clients", folders: ["/c"] }, { ...LAB, id: "d", name: "Docs", folders: ["/d"] }], disk: disk([["here", "/code"], ...many.map(path => ["child", path])]), spaces: [space("p0", "/code/p0", { active: true })] }).start();
    assert.equal(h.rows().length, 41);
    assert.equal(h.rows()[2], "side-r-c:/code/p1");
    assert.equal(h.rows().at(-1), "side-r-c:/code/p39");
  }
});
