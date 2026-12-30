// node --test tests/addons.test.mjs — Settings → Add-ons, the power button's command, and the dialog that quits Herdr.
import test from "node:test";
import assert from "node:assert/strict";
import { host, settingsHost, space, ui } from "./helpers/panes.mjs";

const FILE = "/app/data/director/addons.json", COPY = "/app/data/director/layout.json", QUIT = ["power-cancel", "power-all", "power-quit"];
const plain = value => JSON.parse(JSON.stringify(value));

// layout.py, as Settings meets it. asked: every action, with its part.
function layoutTool(h, { place = { enabled: false, source: "main", tabsOnly: false }, refuse, fail, groups } = {}) {
  const tool = { asked: [], place, refuse, fail, groups };
  h.exec = (cmd, args) => {
    if (cmd !== "python3" || !args[0].endsWith("/layout.py")) return;
    const [, , action, source, part] = args;
    if (part === "groups" && tool.groups) return tool.groups;
    if (part !== "power") return { code: 0, stdout: JSON.stringify(tool.icon ?? { enabled: false, source: "main" }) };
    tool.asked.push(action);
    if (tool.refuse) return { code: 1, stderr: tool.refuse };
    if (action !== "status" && tool.fail) return { code: 1, stderr: tool.fail };
    if (action === "enable" || action === "refresh") tool.place = { enabled: true, source: source || "main", stale: false, selected: true, missing: false };
    if (action.startsWith("disable")) tool.place = { enabled: false, source: "main" };
    return { code: 0, stdout: JSON.stringify(tool.place) };
  };
  return tool;
}
async function page(options = {}) {
  const h = options.h ?? host(), tool = layoutTool(h, options);
  if (options.on) h.files[FILE] = JSON.stringify({ version: 1, on: ["power"] });
  const s = await settingsHost({ h, section: "addons" });
  await h.drain();
  return { s, h, tool, text: () => s.text(), on: () => h.controls["s-addon-power"].checked, saved: () => h.files[FILE] && JSON.parse(h.files[FILE]).on };
}

test("the groups are a second add-on: with no place in the sidebar, there is nothing to turn on", async () => {
  const p = await page();
  p.s.set("s-addon-groups", true);
  await p.h.drain();
  assert.deepEqual(p.saved(), ["groups"]);
  const own = await page({ groups: { code: 1, stderr: "Your left sidebar is your own." } });
  assert.match(own.text(), /It cannot go in your sidebar\. Your left sidebar is your own\./);
  assert.doesNotMatch(own.text(), /You can still turn it on/);
  assert.ok(own.h.controls["s-addon-groups"].disabled && !own.h.controls["s-addon-power"].disabled);
});

test("off at first: nothing is written, and the row says what turning it on does", async () => {
  const p = await page();
  assert.match(p.text(), /Herdr switches all spaces to a copy of your current layout “main”/);
  assert.deepEqual([p.on(), p.saved(), p.tool.asked], [false, undefined, ["status"]]);
});

test("on places the button and keeps the choice, off takes both away", async () => {
  const p = await page();
  p.s.set("s-addon-power", true);
  assert.ok(p.h.controls["s-addon-power"].disabled, "one change at a time");
  await p.h.drain();
  assert.match(p.text(), /It is in a copy of your layout “main”/);
  assert.deepEqual([p.on(), p.saved()], [true, ["power"]]);
  p.s.set("s-addon-power", false);
  await p.h.drain();
  p.text();
  assert.deepEqual([p.on(), p.saved(), p.tool.asked], [false, [], ["status", "enable", "status", "disable", "status"]]);
});

test("a sidebar that cannot be changed: the page says why, and the add-on still works from the command menu", async () => {
  const refuse = "Your left sidebar is your own (“Mine”). Director does not change it.", p = await page({ refuse });
  assert.match(p.text(), /It cannot go in your sidebar\. Your left sidebar is your own \(“Mine”\).*You can still turn it on: Quit Herdr is in the command menu/);
  p.s.set("s-addon-power", true);
  await p.h.drain();
  p.text();
  assert.deepEqual([p.on(), p.saved(), p.tool.asked], [true, ["power"], ["status", "status"]], "the layout is not asked to change");
});

test("a change that fails is said on the row, and can be tried again", async () => {
  const p = await page({ fail: "Herdr refused the new layout." });
  p.s.set("s-addon-power", true);
  await p.h.drain();
  const said = p.text();
  assert.ok([/It is not in your sidebar now/, /Herdr refused the new layout\./].every(words => words.test(said)), said);
  p.tool.fail = null;
  p.s.click("s-addon-power-again");
  await p.h.drain();
  assert.match(p.text(), /It is in a copy of your layout/);
});

test("the row says when the copy is out of date, when another layout is active, and when the original is gone", async () => {
  const at = more => ({ enabled: true, source: "work", stale: false, selected: true, missing: false, ...more });
  const old = await page({ on: true, place: at({ stale: true }) });
  assert.match(old.text(), /out of date/);
  old.s.click("s-addon-power-again");
  await old.h.drain();
  assert.ok(old.tool.asked.includes("refresh"));
  assert.match((await page({ on: true, place: at({ selected: false }) })).text(), /Another layout is active now/);
  const gone = await page({ on: true, place: at({ missing: true }) });
  assert.match(gone.text(), /“work” was deleted\. Turn this off to switch to Herdr’s main layout/);
  gone.s.set("s-addon-power", false);
  await gone.h.drain();
  assert.ok(gone.tool.asked.includes("disable-main"));
});

test("another change of the layout is waited for, and unknown add-ons of a later version are kept", async () => {
  const h = host();
  h.files[FILE] = JSON.stringify({ version: 1, on: ["groups"], more: 1 });
  const p = await page({ h }), answer = h.exec;
  let busy = 2;
  h.exec = (cmd, args) => cmd === "python3" && args[2] === "enable" && busy-- > 0 ? { code: 1, stderr: "Another layout change is running." } : answer(cmd, args);
  p.s.set("s-addon-power", true);
  await h.drain();
  assert.match(p.text(), /It is in a copy/);
  assert.deepEqual(JSON.parse(h.files[FILE]), { version: 1, on: ["groups", "power"], more: 1 });
});

test("a file that cannot be read is said, and never written over", async () => {
  const h = host();
  h.files[FILE] = "[broken";
  const p = await page({ h });
  assert.match(p.text(), /Cannot read addons\.json/);
  assert.equal(h.files[FILE], "[broken");
});

// ── The command menu, and the start ──
test("Quit Herdr is in the command menu only while the add-on is on", async () => {
  for (const on of [false, true]) {
    const h = host();
    if (on) h.files[FILE] = JSON.stringify({ version: 1, on: ["power"] });
    layoutTool(h);
    const { view } = await h.main();
    for (let i = 0; i < 40; i++) { h.now += 500; for (const timer of h.timers.filter(t => !t.done && t.ms >= 500)) timer.fn(h.cx); await h.drain(); }
    assert.equal(h.commands(view).some(item => item.id === "power"), on);
    if (!on) continue;
    h.command(view, "power");
    assert.deepEqual(plain(h.overlay), { mod: "director", kind: "dialog", frame: "none", width: 480, props: { part: "power" } });
  }
});

// ── The dialog ──
const agent = (address, status) => ({ address, status });
const term = (address, more = {}) => ({ address, created_ms: 1, state: "live", status: "idle", name: address, labels: {}, ...more });
const dev = (slug, more = {}) => term("d-" + slug, { status: "working", labels: { "director.role": "dev", "director.slug": slug, "director.project": "/project" }, ...more });
const pane = (terminal, name, tab = "tab", more = {}) => ({ pane: "p-" + terminal, tab, terminal, program: { name, shell: false, agent: false, ...more } });

function dialog(h) {
  const view = h.init({ part: "power", overlay: "quit" });
  const draw = () => {
    h.labels.length = 0;
    for (const id of QUIT) { delete h.clicks[id]; delete h.controls[id]; }
    view.scoped(() => view.renderPart ? view.renderPart(ui, h.cx) : view.render(h.cx));
    return h.labels.join("\n");
  };
  const focused = [];
  draw();
  for (const id of QUIT) view.directorFocus.get(id).focus = () => focused.push(id);
  for (const timer of h.timers.filter(t => t.ms === 0)) timer.fn(h.cx);
  const names = () => h.calls.map(([name]) => name);
  return { view, draw, focused, names, click: async id => { draw(); assert.ok(h.clicks[id], id); h.clicks[id]({}, h.cx); await h.drain(); return draw(); } };
}
// What closing a space and killing a terminal do in Herdr.
function living(h, { stays = [] } = {}) {
  h.run = (name, args) => {
    if (name === "space.close" && !stays.includes(args.id)) {
      const tabs = new Set(h.spaces.find(s => s.id === args.id).tabs.map(tab => tab.id)), ended = new Set(h.panes.filter(p => tabs.has(p.tab)).map(p => p.terminal));
      h.spaces = h.spaces.filter(s => s.id !== args.id);
      h.panes = h.panes.filter(p => !tabs.has(p.tab));
      h.terms = h.terms.filter(t => !ended.has(t.address) || stays.includes(t.address));
    }
    if (name === "terminal.kill" && !stays.includes(args.terminal)) h.terms = h.terms.filter(t => t.address !== args.terminal);
  };
}

test("the dialog counts the agents of this computer, names other programs, and says what each choice does", async () => {
  const h = host();
  h.running = [agent("a1", "working"), agent("a2", "blocked"), agent("a3", "idle"), agent("box/a4", "working")];
  h.terms.push(dev("one"), term("v"), term("a1"), term("a2"), term("a3"), term("elsewhere"));
  h.running.push(agent("elsewhere", "working")); // in no tab: nothing here stops it
  h.panes.push(...["a1", "a2", "a3"].map(id => pane(id, "Claude Code", "tab", { agent: true })), pane("v", "Neovim"), pane("z", "bash", "tab", { shell: true }));
  const d = dialog(h), said = d.draw();
  assert.match(said, /2 agents are working now\. 1 waits for you and 1 is idle\. Also running: Neovim\./);
  assert.match(said, /Agents and terminals go on in the background/);
  assert.match(said, /Stops the agents and terminals of every tab on this computer, and Director’s devs/);
  assert.ok(!said.includes("other machines"));
  h.spaces.push({ id: "far", machine: "box", name: "far", tabs: [] });
  await Promise.resolve();
  assert.match(d.draw(), /Spaces on other machines are not touched/);
});

test("without an agent it still asks, and the keyboard starts on the choice that stops nothing", async () => {
  const h = host(), d = dialog(h);
  assert.match(d.draw(), /No agent is working now\./);
  assert.deepEqual(d.focused, ["power-quit"]);
  assert.deepEqual(h.calls, []);
  await d.click("power-cancel");
  assert.ok(h.closed);
  assert.deepEqual(h.calls, []);
});

test("Quit only closes Herdr and stops nothing, with the command of each system", async () => {
  for (const [platform, command] of [["linux", "window.close"], ["macos", "app.quit"]]) {
    const h = host();
    h.platform = platform;
    h.terms.push(dev("one"));
    const d = dialog(h);
    await d.click("power-quit");
    assert.deepEqual(d.names(), [command]);
    assert.ok(QUIT.every(id => !h.clicks[id]), "nothing more to click");
    h.timers.find(t => t.ms === 10000).fn(h.cx);
    assert.match(d.draw(), /Herdr did not close/);
  }
});

test("Close all tabs and quit ends the tabs, the devs and their helpers, then quits. Other machines stay", async () => {
  const h = host(), stopped = [];
  h.spaces[0].name = "shop";
  h.spaces.push({ id: "far", machine: "box", name: "far", tabs: [{ id: "far-tab" }] });
  h.panes.push(pane("v", "Neovim"), pane("box/x", "bash", "far-tab"));
  h.terms.push(term("v"), dev("one"), term("helper", { parent: "d-one" }), term("other"), term("box/x", { machine: "box" }));
  living(h);
  h.exec = (cmd, args, opts) => {
    if (args[1] !== "stop") return;
    stopped.push([args.at(-1), opts.cwd]);
    h.terms = h.terms.filter(t => t.address !== "d-one");
    return { code: 0, stdout: "" };
  };
  await dialog(h).click("power-all");
  assert.deepEqual(plain(h.calls), [["space.close", { id: "s", confirmed: true }], ["terminal.kill", { terminal: "helper" }], ["window.close", null]]);
  assert.deepEqual(plain(stopped), [["one", "/project"]]);
  assert.deepEqual(h.terms.map(t => t.address), ["other", "box/x"]);
});

test("what does not stop keeps Herdr open and is named. Quit only is still there", async () => {
  const h = host();
  h.spaces[0].name = "shop";
  h.panes.push(pane("v", "Neovim"));
  h.terms.push(term("v", { program: { name: "Neovim" } }), dev("one"));
  living(h, { stays: ["v", "d-one"] });
  const d = dialog(h), said = await d.click("power-all");
  assert.match(said, /Herdr is still open, because this did not stop: Neovim \(v\) and the dev “one”\./);
  assert.ok(!d.names().includes("window.close"));
  assert.equal(d.focused.at(-1), "power-cancel");
  living(h);
  await d.click("power-all");
  assert.equal(d.names().at(-1), "window.close");
});

test("a space that refuses to close is named too, and a closed dialog never quits", async () => {
  const h = host();
  h.spaces[0].name = "shop";
  living(h, { stays: ["s"] });
  assert.match(await dialog(h).click("power-all"), /did not stop: the space “shop”/);
  const other = host(), d = dialog(other);
  living(other);
  d.draw();
  other.clicks["power-all"]({}, other.cx);
  d.view.closed = true;
  await other.drain();
  assert.ok(!d.names().includes("window.close"));
});
