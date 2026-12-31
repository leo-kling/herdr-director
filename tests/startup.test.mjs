// node --test tests/startup.test.mjs — Director opens by itself with a project: what is saved, what Herdr is asked to keep, and in which spaces it opens.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { moduleSource } from "./director-host.js";
import { host as barHost } from "./helpers/panes.mjs";

const DATA = "/app/data/director", CHOICE = `${DATA}/startup.json`, STATE = `${DATA}/state.json`, WINDOWS = "/app/windows.json";
const COUNT = `${DATA}/startup-window.json`, LEADS = `${DATA}/leads.json`, KEY = "director-startup";
const resolver = moduleSource("common").match(/^async function projectKeys[\s\S]*?^}/m)[0]; // the rest of common.js needs a window
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

// Herdr as measured in a real window: a kept window is written in windows.json under the layout on screen, and closing it takes it out.
function herdr({ files = {}, layout = "main", keeps = true, spaces = [], panes = [], roots = {}, run = {} } = {}) {
  const h = { files: { ...files }, shared: { layout }, keeps, spaces, panes, roots, opened: [], tabs: [], overlays: new Map(), timers: [], tasks: [], commands: [] };
  const json = path => JSON.parse(h.files[path] ?? "{}");
  const list = change => { const data = json(WINDOWS); change((data.kept ??= {})[h.shared.layout] ??= {}); h.files[WINDOWS] = JSON.stringify(data); };
  h.json = json;
  h.lines = () => Object.entries(json(WINDOWS).kept ?? {}).filter(([, kept]) => kept[KEY]).map(([name]) => name);
  h.cx = { notify() {}, timer: { every: (ms, fn) => h.timers.push(fn) }, spawn: fn => { h.tasks.push(fn(h.cx)); } };
  const context = {
    norm: path => (path ?? "").replace(/\/+$/, ""), object: v => v !== null && typeof v === "object" && !Array.isArray(v), validText: v => typeof v === "string" && Boolean(v.trim()),
    settingsDir: () => DATA, MOD: "director", TAB_NAME: "Director",
    live: new Map(), appHome: () => "/app", home: () => "/home/test", spaces: () => h.spaces, panes: () => h.panes, props: () => ({ part: "startup", overlay: "window" }),
    shared: key => h.shared[key], setShared: (key, value) => { h.shared[key] = value; },
    readTextFile: async path => h.files[path] ?? null,
    writeTextFile: async (path, text, before) => { if (h.refuse?.(path) || (h.files[path] ?? null) !== before) throw new Error("changed"); h.files[path] = text; },
    openOverlay: spec => { h.opened.push(plain(spec)); if (h.keeps) list(kept => { kept[spec.key] = plain(spec); }); },
    closeOverlay: id => { h.closed = id; list(kept => { delete kept[KEY]; }); },
    nextCommand: () => new Promise(resolve => { h.command = resolve; }),
    exec: async (cmd, args, options) => {
      if (cmd === "rm") delete h.files[args.at(-1)];
      if (cmd === "python3") h.lookups = [...h.lookups ?? [], options?.timeout];
      if (cmd === "python3" && h.hangs) return new Promise((_, stop) => { h.stop = () => stop(new Error("timeout")); });
      if (cmd === "python3") return h.unresolved ? { code: 1, stdout: "" } : { code: 0, stdout: JSON.stringify(args.slice(3).map(path => h.real?.[path] ?? path)) };
      if (cmd !== "env") return { code: 0, stdout: "" };
      const root = h.roots[args[3]];
      return !root ? { code: 128, stdout: "" } : { code: 0, stdout: typeof root === "string" ? `${root}/.git\n${root}/.git\n${root}\n` : root.join("\n") + "\n" };
    },
    run: (name, args) => {
      assert.equal(name, "tab.new");
      h.tabs.push(plain(args));
      const tab = `new-${h.tabs.length}`;
      h.spaces.find(s => s.id === args.space).tabs.push({ id: tab });
      h.panes.push({ tab, mod: "director" });
    },
    [Symbol.for("director.startup")]: h.run = { spaces: new Set(), ...run },
  };
  Object.assign(h, vm.runInNewContext(resolver + "\n" + moduleSource("startup") + "\n({ readStartup, saveStartup, initStartup, followStartup, saidOfStartup })", context));
  h.settle = async () => { for (let i = 0; i < 60; i++) await new Promise(setImmediate); };
  h.watch = () => { h.view = {}; h.initStartup(h.view, h.cx); return h.settle(); };
  h.look = async (times = 2) => { for (let i = 0; i < times; i++) { h.timers.forEach(fn => fn(h.cx)); await h.settle(); } };
  h.bar = async () => { h.followStartup({ project: "/shop" }, h.cx); await h.settle(); return h.saidOfStartup(); };
  return h;
}
const on = { [CHOICE]: JSON.stringify({ version: 1, every: true, asked: "yes" }) };
const led = { [LEADS]: JSON.stringify({ t1: { project: "/shop", engine: "claude", ended_at: 1 } }) };
const shop = (more = {}) => ({ id: "s1", active: true, folder: "/shop", tabs: [{ id: "t1" }], ...more });

test("off by default: nothing is saved, asked of Herdr or said", async () => {
  const h = herdr();
  assert.deepEqual(plain(await h.readStartup("/shop")), { every: false, here: null, opens: false, state: "off", problem: "" });
  assert.equal(await h.bar(), undefined);
  assert.deepEqual([h.opened, h.files], [[], {}]);
});

test("turned on, Herdr keeps one window that takes no keyboard and no layout is touched. Off takes it out of every layout", async () => {
  const h = herdr({ files: { [WINDOWS]: JSON.stringify({ places: { board: [1, 2], [KEY]: [0, 0] }, kept: { main: { board: { mod: "board" } } } }) }, spaces: [shop()] });
  assert.deepEqual(plain(await h.saveStartup({ every: true })), { every: true, here: null, opens: true, state: "works", problem: "" });
  assert.deepEqual(plain(h.json(CHOICE)), { version: 1, every: true, asked: "settings" });
  assert.equal(h.opened.length, 1);
  assert.deepEqual(h.opened[0].props, { part: "startup" });
  assert.ok(h.opened[0].keep && h.opened[0].kind === "window" && h.opened[0].frame === "none" && h.opened[0].width <= 2 && h.opened[0].width > 1, "1 would be the whole width");
  assert.ok(!h.saidOfStartup(), "a click needs no notice");
  assert.ok(h.run.spaces.has("s1"), "the projects already open stay as they are");
  h.shared.layout = "mine";
  assert.match((await h.bar()).detail, /for each layout.*“mine”/);
  assert.deepEqual(h.lines(), ["main", "mine"]);
  h.run.overlay = "window";
  assert.equal((await h.saveStartup({ every: false })).state, "off");
  assert.deepEqual([h.closed, h.lines(), h.files[COUNT]], ["window", [], undefined]);
  assert.deepEqual(h.json(WINDOWS), { places: { board: [1, 2] }, kept: { main: { board: { mod: "board" } }, mine: {} } }, "the windows of other mods stay");
  assert.equal(h.json(CHOICE).asked, "settings", "the bar does not ask after that");
});

test("one project: Always, Never and As everywhere, beside its other settings", async () => {
  const h = herdr({ files: { [STATE]: JSON.stringify({ keep: 1, projects: { "/shop": { tag: "S" }, "/api": { tag: "A" } } }) } });
  let said = await h.saveStartup({ root: "/shop", here: true });
  assert.deepEqual([said.every, said.here, said.opens, said.state], [false, true, true, "works"]);
  assert.deepEqual(h.json(STATE), { keep: 1, projects: { "/shop": { tag: "S", open: true }, "/api": { tag: "A" } } });
  assert.ok(h.shared["director.settings.rev"], "open views read the settings again");
  assert.equal((await h.readStartup("/api")).opens, false);
  await h.saveStartup({ every: true });
  said = await h.saveStartup({ root: "/shop", here: false });
  assert.deepEqual([said.opens, said.state], [false, "works"], "the others still open");
  said = await h.saveStartup({ root: "/shop", here: null });
  assert.deepEqual([said.here, said.opens], [null, true]);
  assert.deepEqual(h.json(STATE).projects["/shop"], { tag: "S" });
});

test("a project saved under another path keeps its one entry, and Never is followed", async () => {
  const saved = { lead: { engine: "codex", mode: "safe" }, dev: { mode: "safe", max_concurrent: 1 } };
  for (const old of ["/old-place", "/shop/"]) {
    const h = herdr({ files: { [STATE]: JSON.stringify({ projects: { [old]: { ...saved, open: true } } }) } });
    h.real = { [old]: "/shop" };
    assert.equal((await h.readStartup("/shop")).here, true);
    const said = await h.saveStartup({ root: "/shop", here: false });
    assert.deepEqual([said.here, h.json(STATE).projects], [false, { [old]: { ...saved, open: false } }]);
    // Which entry is this project's cannot be known: nothing is written, startup.json neither.
    const before = plain(h.files);
    h.unresolved = true;
    await assert.rejects(h.saveStartup({ root: "/shop", here: true }), /Cannot resolve project folders/);
    assert.deepEqual(h.files, before);
  }
  // The folder of the project moves between the read and the write.
  const h = herdr({ files: { [STATE]: JSON.stringify({ projects: { "/shop": saved } }) } });
  h.real = { "/old-place": "/shop" };
  h.refuse = path => { if (path !== STATE) return; h.refuse = null; h.files[STATE] = JSON.stringify({ projects: { "/old-place": saved } }); return true; };
  await h.saveStartup({ root: "/shop", here: false });
  assert.deepEqual(h.json(STATE).projects, { "/old-place": { ...saved, open: false } });
});

test("an entry with nothing but the choice to open never hides the settings saved under a link", async () => {
  const saved = { lead: { engine: "codex", mode: "safe" }, dev: { mode: "safe" } };
  const files = projects => ({ [STATE]: JSON.stringify({ projects }) });
  const h = herdr({ files: files({ "/link": { ...saved, open: true }, "/shop": { open: false }, "/api": { open: true } }) });
  h.real = { "/link": "/shop" };
  assert.equal((await h.readStartup("/shop")).here, false, "the newer choice");
  await h.saveStartup({ root: "/shop", here: true });
  assert.deepEqual(h.json(STATE).projects, { "/link": { ...saved, open: true }, "/api": { open: true } }, "one entry again");
  await h.saveStartup({ root: "/shop", here: null });
  assert.deepEqual(h.json(STATE).projects["/link"], saved);
  // An exact entry with settings of its own stays the project's, and so does one with no other beside it.
  for (const projects of [{ "/link": saved, "/shop": { dev: {}, open: false } }, { "/link": { open: true }, "/shop": { open: false } }]) {
    const own = herdr({ files: files(projects) });
    own.real = { "/link": "/shop" };
    await own.saveStartup({ root: "/shop", here: true });
    assert.deepEqual(own.json(STATE).projects, { ...projects, "/shop": { ...projects["/shop"], open: true } });
  }
});

test("among several paths of a project, the one with settings stays its entry, in any order and after each save", async () => {
  const saved = { lead: { engine: "codex", mode: "safe" }, dev: { mode: "safe" } };
  const three = [["/shop/", { open: true }], ["/link", saved], ["/shop", { open: false }]];
  for (const entries of [three, [...three].reverse(), three.slice(0, 2)]) {
    const h = herdr({ files: { [STATE]: JSON.stringify({ projects: Object.fromEntries(entries) }) } });
    h.real = { "/link": "/shop", "/shop/": "/shop" };
    if (entries.length === 3) assert.equal((await h.readStartup("/shop")).here, false);
    for (const here of [false, true, false]) {
      assert.equal((await h.saveStartup({ root: "/shop", here })).here, here);
      assert.deepEqual(h.json(STATE).projects, { "/shop/": { open: true }, "/link": { ...saved, open: here } });
    }
  }
});

test("a project whose folders cannot be looked up is tried again, and never holds the others", async () => {
  for (const hangs of [true, false]) {
    const h = herdr({ files: { ...on, ...led, [STATE]: JSON.stringify({ projects: { "/other": {} } }) }, roots: { "/shop": "/shop", "/api": "/api" },
      spaces: [shop(), { id: "s2", active: false, folder: "/api", tabs: [{ id: "t2" }] }] });
    Object.assign(h, hangs ? { hangs } : { unresolved: true });
    await h.watch();
    await h.look(2);
    assert.ok(h.lookups.length && h.lookups.every(ms => ms > 0 && ms <= 10000), "the lookup has an end");
    h.stop?.();
    await h.settle();
    assert.deepEqual(h.tabs, []);
    Object.assign(h, { hangs: false, unresolved: false });
    await h.look(2);
    assert.deepEqual(h.tabs.map(tab => tab.space), ["s2"], "the next space does not wait");
    await h.look(12);
    assert.deepEqual(h.tabs.map(tab => tab.space), ["s2", "s1"]);
  }
});

test("a first choice that was not saved is not an answer", async () => {
  const h = herdr({ spaces: [shop()] });
  h.refuse = path => path === STATE;
  await assert.rejects(h.saveStartup({ root: "/shop", here: true }, "yes"), /not saved/);
  assert.deepEqual(h.files, {});
  h.refuse = null;
  await h.saveStartup({ root: "/shop", here: true }, "yes");
  assert.equal(h.json(CHOICE).asked, "yes");
});

test("the choice of a project that is saved is not said to be lost when only the answer to the question is", async () => {
  const h = herdr({ spaces: [shop()] });
  h.refuse = path => path === CHOICE;
  const said = await h.saveStartup({ root: "/shop", here: true }, "yes");
  assert.deepEqual([said.here, said.opens, h.json(STATE).projects], [true, true, { "/shop": { open: true } }]);
  assert.equal(h.files[CHOICE], undefined);
});

test("a choice that cannot be saved or read is said in one sentence, and nothing else changes", async () => {
  const h = herdr({ spaces: [shop()] });
  h.refuse = path => path === CHOICE;
  await assert.rejects(h.saveStartup({ every: true }), /not saved\. Try again\.$/);
  assert.deepEqual([h.opened, h.run.spaces.size, h.files], [[], 0, {}]);
  const broken = herdr({ files: { [CHOICE]: "{" } });
  assert.equal((await broken.readStartup("/shop")).state, "blocked");
  assert.match((await broken.bar()).detail, /Cannot read startup\.json/);
  await assert.rejects(broken.saveStartup({ every: true }), /Cannot read/);
  assert.equal(broken.files[CHOICE], "{", "never overwritten");
});

test("what Herdr has lost is put back and said once. Removed twice, it is left out and that is said once", async () => {
  const h = herdr({ files: on });
  await h.saveStartup({ every: true });
  const lose = () => { h.files[WINDOWS] = "{}"; h.run.said = null; };
  lose();
  assert.equal((await h.bar()).kind, "repaired");
  assert.deepEqual(h.lines(), ["main"]);
  assert.equal((await h.readStartup("/shop")).state, "repaired");
  lose();
  const opened = h.opened.length, said = await h.bar();
  assert.equal(said.kind, "blocked");
  assert.match(said.detail, /removed twice from Herdr’s main layout/);
  assert.deepEqual([h.lines(), h.opened.length], [[], opened]);
  lose();
  assert.equal(await h.bar(), null, "said once");
  assert.equal((await h.readStartup("/shop")).state, "blocked");
  assert.match((await h.readStartup("/shop")).problem, /turn the option off, then on\.$/);
  assert.equal((await h.saveStartup({ every: true })).state, "works", "asked again: it starts afresh");
});

test("two tabs that look at the same time count one loss, and a check never undoes Off", async () => {
  const h = herdr({ files: on });
  await Promise.all([h.readStartup("/shop"), h.readStartup("/shop"), h.readStartup("/shop")]);
  assert.deepEqual([h.json(COUNT), h.opened.length], [{ main: 0 }, 1]);
  await Promise.all([h.saveStartup({ every: false }), h.readStartup("/shop"), h.readStartup("/shop")]);
  await h.settle();
  assert.deepEqual([h.lines(), h.files[COUNT]], [[], undefined]);
});

test("a Herdr that does not keep the window says why, and the choice stays", async () => {
  const h = herdr({ keeps: false }), said = await h.saveStartup({ every: true });
  assert.equal(said.state, "blocked");
  assert.match(said.problem, /Update Herdr/);
  assert.equal(h.json(CHOICE).every, true);
});

test("a window left by another version of Director is replaced without a word", async () => {
  const h = herdr({ files: { ...on, [WINDOWS]: JSON.stringify({ kept: { main: { [KEY]: { mod: "director", props: { part: "old" } } } } }) } });
  assert.equal(await h.bar(), undefined);
  assert.deepEqual(h.json(WINDOWS).kept.main[KEY].props, { part: "startup" });
});

test("a project opens Director once per run of Herdr, and takes the focus only in the space on screen", async () => {
  const h = herdr({ files: { ...on, ...led, }, roots: { "/shop": "/shop", "/api": "/api" }, spaces: [shop(), { id: "s2", active: false, folder: "/api", tabs: [{ id: "t2" }] }] });
  await h.watch();
  await h.look(1);
  assert.deepEqual(h.tabs, [], "Herdr has just published the space");
  await h.look(4);
  assert.deepEqual(h.tabs, [
    { space: "s1", mod: "director", name: "Director", props: { folder: "/shop", space: "s1" }, focus: true },
    { space: "s2", mod: "director", name: "Director", props: { folder: "/api", space: "s2" }, focus: false }]);
  h.panes.length = 0; // Exit Director, or the tab closed
  for (const space of h.spaces) space.tabs = space.tabs.slice(0, 1);
  await h.look(4);
  assert.equal(h.tabs.length, 2, "it does not come back before the next start");
});

test("a project where Director never ran waits for Start lead. If that cannot be written, the tab does not open", async () => {
  const mark = `${DATA}/lead-sessions/s1.json`, make = () => herdr({ files: on, roots: { "/shop": "/shop" }, spaces: [shop()] });
  const h = make();
  await h.watch(); await h.look(3);
  assert.deepEqual([h.tabs.length, h.json(mark)], [1, { folder: "/shop", reopen: true }]);
  const known = make();
  known.files[LEADS] = led[LEADS];
  await known.watch(); await known.look(3);
  assert.deepEqual([known.tabs.length, known.files[mark]], [1, undefined]);
  const stuck = make();
  stuck.refuse = path => path === mark;
  await stuck.watch(); await stuck.look(4);
  assert.deepEqual(stuck.tabs, []);
});

test("it leaves alone what is not a project of this computer, or already has Director", async () => {
  const cases = {
    "outside Git": { roots: {} },
    "another machine": { space: { machine: "box" } },
    "the home folder": { roots: { "/shop": "/home/test" } },
    "a tab already there": { panes: [{ tab: "t1", mod: "director" }] },
    "turned off here": { files: { [STATE]: JSON.stringify({ projects: { "/shop": { open: false }, "/x": { open: true } } }) } },
    "turned off here, under an older path": { real: { "/old": "/shop" }, files: { [STATE]: JSON.stringify({ projects: { "/old": { open: false } } }) } },
    "another space has it": { others: [{ id: "s0", folder: "/shop", tabs: [{ id: "t0" }] }], panes: [{ tab: "t0", mod: "director" }] },
  };
  for (const [why, { roots = { "/shop": "/shop" }, space, panes = [], files, others = [], real }] of Object.entries(cases)) {
    const h = herdr({ files: { ...on, ...led, ...files }, roots, panes, spaces: [shop(space), ...others] });
    h.real = real;
    await h.watch(); await h.look(4);
    assert.deepEqual(h.tabs, [], why);
  }
});

test("a new space opens at home: Director comes once its terminal is in a project, a linked worktree included", async () => {
  const h = herdr({ files: { ...on, ...led }, roots: { "/shop/w": ["/shop/.git/worktrees/w", "/shop/.git", "/shop/w"] }, spaces: [shop({ folder: "/home/test" })], panes: [{ tab: "t1", cwd: "/home/test", focused: true }] });
  await h.watch(); await h.look(3);
  assert.deepEqual(h.tabs, []);
  h.panes[0].cwd = "/shop/w/";
  await h.look(1);
  assert.deepEqual(h.tabs, [], "it may still be on its way");
  await h.look(1);
  assert.equal(h.tabs[0].props.folder, "/shop/w");
  assert.equal(h.files[`${DATA}/lead-sessions/s1.json`], undefined, "the lead of the main checkout counts");
});

test("the window closes itself when it is off, and when Director is uninstalled", async () => {
  const off = herdr();
  await off.watch();
  assert.equal(off.closed, "window");
  const h = herdr({ files: on });
  await h.watch();
  assert.equal(h.closed, undefined);
  h.command("focus"); await h.settle();
  assert.equal(h.closed, undefined);
  h.command("startup-off"); await h.settle();
  assert.equal(h.closed, "window");
});

test("in Director itself, the window draws nothing and starts none of the rest", () => {
  const h = barHost(), before = h.timers.length;
  h.checking = true;
  const view = h.init({ part: "startup" });
  view.render(h.cx);
  assert.deepEqual([h.timers.length, h.labels.length, h.reads.length], [before, 0, 0]);
});

test("an away mandate that ended stays over when the clock is set back", () => {
  const line = moduleSource("common").match(/^(?:export )?const awayActive = (.*);$/m)[1], active = Function(`return ${line}`)();
  const m = { until: Date.now() / 1000 + 3600, stopped_at: null };
  assert.equal(active(m), true);
  for (const over of [{ ended_at: 1 }, { summary: "Done" }, { returned_at: 1 }, { stopped_at: 1 }, { until: 1 }]) assert.equal(active({ ...m, ...over }), false, JSON.stringify(over));
  assert.equal(active(null), false);
});
