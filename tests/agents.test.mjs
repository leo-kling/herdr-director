// Adding and managing ACP agents against a fake director-agents that follows CONTRACT.md, "ACP agents".
import test from "node:test";
import assert from "node:assert/strict";
import { palette } from "../mods/director/director.js";
import { directorHost } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

function element(...args) {
  const node = { calls: {}, kids: args.filter(arg => arg?.kids) };
  const proxy = strict(node, { get(_, key) {
    if (key in node || typeof key === "symbol" || key === "then") return node[key];
    return (...values) => {
      if (key === "child") node.kids.push(values[0]);
      else if (key === "children") node.kids.push(...values[0]);
      else node.calls[key] = values;
      return proxy;
    };
  } });
  return proxy;
}
const walk = node => node?.kids ? [node, ...node.kids.flatMap(walk)] : [node];
const texts = node => walk(node).filter(item => typeof item === "string").map(String);
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);
class State {
  constructor({ value }) { this.text = value; this.on_ = {}; }
  static new(options) { return new State(options); }
  value() { return this.text; }
  set_value(text) { this.text = text; } // like Herdr, silent
  type(text) { this.text = text; this.on_.change?.(null, cx); }
  on(name, run) { this.on_[name] = run; }
  focus() {} blur() {} release() {}
}
let jobs = [];
const cx = { notify() {}, focus_handle: () => ({ focus() {}, release() {} }), stop_propagation() {}, sleep: () => new Promise(setImmediate),
  spawn(run) { jobs.push(Promise.resolve().then(() => run(cx))); } };
const settle = async () => { while (jobs.length) { const now = jobs; jobs = []; await Promise.all(now); } };

const entry = (id, extra = {}) => ({ id, name: id, description: "", version: "1.0.0", website: "https://example.com", repository: "", license: "MIT",
  authors: ["Acme <dev@example.com>"], launch: "npx", command: `npx -y ${id}@1.0.0`, checksum: false, available: true, reason: "", native: false, local: null, added: false, ...extra });
function host(agents = [entry("opencode", { name: "OpenCode" })], added = []) {
  const h = { plan: { hash: "p0", items: [], download: 0, disk: 0, free: 80e9 }, installing: null, registry: { fetched_at: new Date().toISOString(), stale: false, error: null }, agents, added, calls: [], tabs: [], closed: [], fail: () => null };
  h.exec = async (command, argv) => {
    const [verb, ...args] = argv.slice(3);
    if (argv[2].endsWith("director-local")) return { code: 1, stdout: "", stderr: "" }; // tests/local.test.mjs
    h.calls.push([verb, ...args]);
    const failure = h.fail(verb, args);
    if (failure) return { code: 1, stdout: "", stderr: `Traceback\ndirector-agents: ${failure}\n` };
    if (verb === "plan") return { code: 0, stdout: JSON.stringify({ id: args[0], ...h.plan }) };
    if (verb === "runtimes") {
      if (args.includes("--stop")) h.stopped = true;
      return { code: 0, stdout: JSON.stringify({ runtimes: [], installing: h.installing, disk: 0 }) };
    }
    const ended = args.includes("--install") && await h.during?.();
    if (ended) return { code: ended.code ?? 1, stdout: "", stderr: ended.text ? `director-agents: ${ended.text}\n` : "" };
    if (verb === "list") return { code: 0, stdout: JSON.stringify({ registry: h.registry, agents: h.agents, added: h.added }) };
    const id = verb === "add" && args.includes("--custom") ? "our-agent" : args[0];
    if (verb === "add") h.added = [...h.added.filter(a => a.id !== id), row(id, { state: "new" })];
    if (verb === "check") h.added = h.added.map(a => a.id === id ? { ...a, state: "ready" } : a);
    if (verb === "rm") h.added = h.added.filter(a => a.id !== id);
    return { code: 0, stdout: JSON.stringify(h.added.find(a => a.id === id) || { id }) };
  };
  Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State }, exec: (...args) => h.exec(...args),
    herdr: (...args) => h.tabs.push(args), props: () => ({ overlay: "o1" }), closeOverlay: id => h.closed.push(id) }));
  h.t = { ...palette("dark"), ...h.directorTheme() };
  h.owner = { changes: [], folder: () => "/work/acme-shop", async agentsChanged(_cx, key) { this.changes.push(key); }, showAgent(key) { this.shown = key; },
    draft: { dev: { engines: ["claude"] } }, draftBase: { dev: { engine: "claude", engines: ["claude"], spread_load: true } },
    saved: [], async saveRoles(roles) { this.saved.push(roles); this.draft = roles; } };
  h.part = new h.AgentsPart(h.owner);
  h.part.init(cx);
  h.draw = () => h.part.render(h.t, cx);
  h.press = async (root, id) => { byId(root, id).calls.on_click[0]({}, cx); await settle(); };
  h.open = async () => { h.part.open(cx); await settle(); return h.draw(); };
  h.about = (key = "acp:opencode", isDefault = false) => ({ kids: h.part.about(h.t, key, "OpenCode", {}, false, isDefault) });
  h.writes = () => h.calls.filter(([verb]) => !["list", "plan", "runtimes"].includes(verb));
  h.choose = async (id = "opencode") => { await h.open(); h.part.pick(h.part.rows.find(a => a.id === id), cx); await settle(); return h.draw(); };
  return h;
}
const row = (id, extra = {}) => ({ id, engine: "acp:" + id, name: id, source: "registry", version: "1.0.0", latest: "1.0.0", follow: true, state: "ready",
  problem: null, options: null, added_at: "2026-12-24T10:00:00Z", ...extra });

test("the saved list shows at once and the registry is asked only when that copy is old", async () => {
  const h = host();
  let root = await h.open();
  assert.deepEqual(h.calls, [["list", "--json"]]);
  assert.ok(texts(root).includes("OpenCode"));
  h.registry.stale = true;
  h.calls.length = 0;
  let answer;
  const exec = h.exec;
  h.exec = async (command, argv) => { if (argv.includes("--refresh")) await new Promise(resolve => { answer = resolve; }); return exec(command, argv); };
  h.part.open(cx);
  while (!answer) await new Promise(setImmediate);
  root = h.draw();
  assert.ok(texts(root).includes("OpenCode") && texts(root).includes("Updating the list"), "a slow registry never hides the copy");
  answer();
  await settle();
  assert.deepEqual(h.calls, [["list", "--json"], ["list", "--refresh", "--json"]]);
});

test("rows are grouped, searchable by any word and say why an agent cannot run", async () => {
  const h = host([entry("claude-acp", { name: "Claude Agent", native: true }), entry("devin", { name: "Devin", available: false, reason: "It needs uvx, which comes with uv." }),
    entry("goose", { name: "goose", authors: ["Block"] }), entry("kimi", { name: "Kimi", added: true })]);
  const root = await h.open();
  assert.deepEqual(h.part.rows.map(item => item.title || item.id), ["goose", "Already added (1)", "kimi", "Already built in (1)", "claude-acp", "Cannot run on this machine (1)", "devin"]);
  for (const text of ["1.0.0", "Added", "Built in", "It needs uvx, which comes with uv."]) assert.ok(texts(root).includes(text), text);
  h.part.input.search.type("block goo");
  assert.deepEqual(h.part.rows.map(item => item.id), ["goose"]);
  h.part.input.search.type("nothing like this");
  assert.ok(texts(h.draw()).includes("No agent matches “nothing like this”"));
  h.part.open(cx); // a new visit starts without the last search, before the list answers again
  assert.equal(h.part.rows.length, 7);
});

test("the page of one agent opens at once, and nothing is installed before its button", async () => {
  const h = host([entry("kimi", { name: "Kimi Code" }), entry("goose", { added: true })]);
  h.part.open(cx, "", "kimi");
  assert.ok(texts(h.draw()).includes("Loading the list of agents…"));
  await settle();
  const page = h.draw();
  assert.ok(texts(page).includes("Kimi Code") && byId(page, "agents-add"));
  assert.deepEqual(h.writes(), []);
  h.part.open(cx, "", "goose");
  await settle();
  assert.equal(h.owner.shown, "acp:goose", "one that was added meanwhile shows its settings");
  h.part.open(cx, "", "gone");
  await settle();
  assert.equal(h.part.view, "list");
});

test("arrows skip the headings and Enter opens the highlighted agent", async () => {
  const h = host([entry("goose"), entry("claude-acp", { native: true })]);
  const root = await h.open();
  byId(root, "agents-page").calls.on_key_down[0]({ key: "down" }, cx);
  assert.equal(h.part.rows[h.part.at].id, "claude-acp");
  h.part.input.search.on_.submit(null, cx);
  const page = h.draw();
  assert.ok(texts(page).some(text => /nothing to add/.test(text)));
  assert.equal(byId(page, "agents-add"), undefined);
});

test("one confirmation shows the command, the publisher and what adding means, then the agent is checked", async () => {
  const h = host();
  const root = await h.choose(), shown = texts(root);
  for (const text of ["npx -y opencode@1.0.0", "Acme", "MIT", "Adding OpenCode runs code published by Acme, with your rights on this machine, now and at each update."])
    assert.ok(shown.includes(text), text);
  assert.deepEqual(h.writes(), []);
  await h.press(root, "agents-add");
  assert.deepEqual(h.writes(), [["add", "opencode", "--json"], ["check", "opencode", "--json"]]);
  assert.equal(h.part.view, "confirm", "the page stays, for what is left to do");
  assert.deepEqual(h.owner.changes, [undefined, undefined], "and the agent's settings do not take its place");
  assert.equal(h.part.added("acp:opencode").state, "ready");
});

test("publisher names stop before the contact details of each author", async () => {
  const h = host([entry("opencode", { authors: ["Acme <you@example.com> <team@example.com>", "<you@example.com>", "Shop"] })]);
  const shown = texts(await h.choose());
  assert.ok(shown.includes("Acme, Shop"));
  assert.ok(!shown.some(text => text.includes("@example.com")));
});

test("the copy on this machine is a choice, never the default", async () => {
  const h = host([entry("opencode", { name: "OpenCode", local: "/opt/tools/opencode" })]);
  await h.choose();
  await h.press(h.draw(), "agents-use-1");
  assert.ok(texts(h.draw()).includes("/opt/tools/opencode"));
  await h.press(h.draw(), "agents-add");
  assert.deepEqual(h.writes()[0], ["add", "opencode", "--local", "--json"]);
});

test("an agent that is added but does not start says so on its own page", async () => {
  const h = host();
  await h.choose();
  h.fail = verb => verb === "check" ? "it closed at once." : null;
  await h.press(h.draw(), "agents-add");
  const shown = texts(h.part.status(h.t, "acp:opencode", "OpenCode", {}));
  assert.ok(shown.includes("It did not start") && shown.includes("it closed at once."));
  assert.ok(!shown.includes("Not checked yet"));
  assert.equal(h.part.busy, null);
});

test("a refused add stays on the confirmation with the reason", async () => {
  const h = host();
  await h.choose();
  h.fail = verb => verb === "add" ? "the download does not match its checksum." : null;
  await h.press(h.draw(), "agents-add");
  assert.equal(h.part.view, "confirm");
  assert.ok(texts(h.draw()).includes("the download does not match its checksum."));
});

test("a custom command keeps its exact words and never goes through a shell", async () => {
  const h = host();
  assert.deepEqual(h.splitCommand(`/opt/my\\ agent --name "Our \\"one\\"" '' 'a b'`), ["/opt/my agent", "--name", 'Our "one"', "", "a b"]);
  assert.equal(h.splitCommand(`agent "open`), null);
  await h.open();
  await h.press(h.draw(), "agents-custom");
  for (const [name, command, text] of [["", "x", "Give this agent a name."], ["Our agent", "", "Type the command that starts the agent."], ["Our agent", "agent 'x", "A quote is not closed in the command."]]) {
    h.part.input.name.type(name);
    h.part.input.command.type(command);
    await h.press(h.draw(), "agents-add-custom");
    assert.ok(texts(h.draw()).includes(text), text);
  }
  assert.deepEqual(h.writes(), []);
  h.part.input.command.type("/opt/agent --acp $HOME");
  await h.press(h.draw(), "agents-add-custom");
  assert.deepEqual(h.writes(), [["add", "--custom", "Our agent", "--json", "--", "/opt/agent", "--acp", "$HOME"], ["check", "our-agent", "--json"]]);
  assert.equal(h.owner.changes[0], "acp:our-agent");
});

test("offline shows the last list with its age, and without one offers to retry", async () => {
  const h = host();
  h.registry = { fetched_at: new Date(Date.now() - 3 * 3600e3).toISOString(), stale: true, error: "The registry did not answer." };
  const saved = await h.open();
  assert.ok(texts(saved).includes("Showing the list from 3 h ago. The registry did not answer."));
  h.fail = () => "It cannot start.";
  await h.press(saved, "agents-again");
  assert.ok(texts(h.draw()).includes("OpenCode") && texts(h.draw()).includes("Showing the list from 3 h ago. It cannot start."), "a failed retry keeps the list");
  h.fail = () => null;
  h.registry = { fetched_at: new Date().toISOString(), stale: false, error: null };
  await h.press(h.draw(), "agents-again");
  assert.ok(texts(h.draw()).includes("OpenCode") && !byId(h.draw(), "agents-again"));
  const none = host([]);
  none.registry = { fetched_at: null, stale: true, error: "The registry did not answer." };
  const root = await none.open();
  assert.ok(texts(root).includes("The list of agents cannot be loaded") && byId(root, "agents-custom"));
  none.agents = [entry("goose")];
  await none.press(root, "agents-again");
  assert.equal(none.part.rows.length, 1);
});

test("each state says what happens and offers the one useful action", async () => {
  const cases = [
    ["held", { latest: "2.0.0", hold: "abc123", problem: "Its publisher changed." }, ["Update 2.0.0 needs your review", "Its publisher changed. New devs run 1.0.0 meanwhile."], "accept"],
    ["failed", { latest: "2.0.0", problem: "It closed at once." }, ["Update 2.0.0 failed", "It closed at once. New devs run 1.0.0 meanwhile."], "retry"],
    ["new", {}, ["Not checked yet"], "check"],
    ["missing", { problem: "It needs npx." }, ["Cannot run on this machine", "It needs npx."], "check"],
    ["sign_in", { options: { sign_in: [{ id: "login", name: "Log in" }] } }, ["Sign-in needed", "It uses your own account or API key. Sign in opens a terminal with what it offers: Log in."], "check"],
    ["sign_in", { options: { sign_in: [{ id: "", name: "Sign in outside Director", type: "none" }] } }, ["It uses your own account or API key, and offers no sign-in from here. Sign in with its own command in a terminal, then check again."], "check"],
  ];
  for (const [state, extra, expected, verb] of cases) {
    const h = host(undefined, [row("opencode", { state, ...extra })]);
    await h.part.read();
    const root = h.part.status(h.t, "acp:opencode", "OpenCode", {});
    for (const text of expected) assert.ok(texts(root).includes(text), `${state}: ${text}`);
    await h.press(root, "agents-" + verb);
    assert.deepEqual(h.writes(), [[verb, "opencode", ...(extra.hold ? ["--hold", extra.hold] : []), "--json"]]);
  }
});

test("an update that changed since it was shown is shown again, not accepted", async () => {
  const held = problem => row("opencode", { state: "held", latest: "2.0.0", hold: problem, problem });
  const h = host(undefined, [held("From acme to evil.")]);
  const draw = acp => h.part.status(h.t, "acp:opencode", "OpenCode", acp);
  const early = draw({ state: "held", latest: "2.0.0", problem: "From acme to evil." });
  assert.equal(byId(early, "agents-accept").calls.on_click, undefined, "nothing to accept before the list says what it is");
  await h.part.read();
  h.fail = verb => { if (verb !== "accept") return null; h.added = [held("From acme to worse.")]; return "What waits for your review changed."; };
  await h.press(draw({}), "agents-accept");
  for (const text of ["From acme to worse. New devs run 1.0.0 meanwhile.", "What waits for your review changed."]) assert.ok(texts(draw({})).includes(text), text);
  h.fail = () => null;
  await h.press(draw({}), "agents-accept");
  assert.deepEqual(h.writes().map(call => call[3]), ["From acme to evil.", "From acme to worse."]);
});

test("Sign in opens the agent's own sign-in in a tab, over a closed dialog", async () => {
  const h = host(undefined, [row("opencode", { state: "sign_in", options: { sign_in: [{ id: "login", name: "Log in" }] } })]);
  await h.part.read();
  await h.press(h.part.status(h.t, "acp:opencode", "OpenCode", {}), "agents-sign-in");
  assert.deepEqual(h.tabs, [["tab.new", { name: "Sign in to OpenCode", folder: "/work/acme-shop",
    argv: ["env", "HERDR_APP_HOME=/app", "python3", "/app/mods/director/bin/director-acp", "sign-in", "opencode"] }]]);
  assert.deepEqual(h.closed, ["o1"]);
  assert.deepEqual(h.writes(), [], "nothing is started in the background");
  h.added = [row("opencode", { state: "sign_in", options: { sign_in: [{ id: "", name: "Sign in outside Director", type: "none" }] } })];
  await h.part.read();
  assert.ok(!byId(h.part.status(h.t, "acp:opencode", "OpenCode", {}), "agents-sign-in"), "no button that cannot help");
});

test("a ready agent this project does not allow yet says what is left to do", async () => {
  const h = host(undefined, [row("opencode")]);
  await h.part.read();
  const strip = () => h.part.status(h.t, "acp:opencode", "OpenCode", {});
  const said = engines => { h.owner.draft = { dev: { engines } }; return texts(strip()).find(text => text.startsWith("Ready")); };
  assert.equal(said(["claude"]), "Ready. Turn on Allowed to use it in this project.");
  assert.ok(!byId(strip(), "agents-use"), "its settings have the switch below");
  h.part.view = "confirm"; // the page that adds it has no switch
  assert.equal(said(["claude"]), "Ready");
  h.owner.draft = { dev: { engines: ["claude", "agy"] } }; // agy is on by default: the saved list does not name it
  await h.press(strip(), "agents-use");
  assert.deepEqual(h.owner.saved, [{ dev: { engine: "claude", engines: ["claude", "agy", "acp:opencode"], spread_load: true } }]);
  assert.equal(said(["claude", "acp:opencode"]), "Ready · used in this project");
  assert.ok(!byId(strip(), "agents-use"), "already used: no button");
});

test("a basic engine points to the ACP agent of the same product", async () => {
  const h = host([], [row("opencode")]); // nothing was ever read from the registry
  const page = (key, name) => h.part.basic(h.t, key, name);
  await h.part.read();
  await h.press(page("pi", "Pi"), "agents-twin");
  assert.deepEqual([h.part.view, h.part.input.search.value()], ["list", "pi"]);
  h.agents = [entry("opencode", { name: "OpenCode", engines: ["opencode"], added: true }), entry("pi-acp", { name: "pi ACP", engines: ["pi"] }),
    entry("kimi", { engines: ["kimi"] }), entry("kimi-code", { engines: ["kimi"] })];
  await h.part.read();
  await h.press(page("opencode", "OpenCode"), "agents-twin");
  assert.equal(h.owner.shown, "acp:opencode");
  await h.press(page("pi", "Pi"), "agents-twin");
  assert.deepEqual([h.part.view, h.part.picked], ["confirm", "pi-acp"]);
  await h.press(page("kimi", "Kimi"), "agents-twin");
  assert.deepEqual([h.part.view, h.part.rows.map(a => a.id)], ["list", ["kimi", "kimi-code"]]);
  assert.ok(!byId(page("crush", "Crush"), "agents-twin") && texts(page("crush", "Crush")).some(text => /needs Crush to tell Herdr/.test(text)));
  // Two rows of the same name are told apart, only when both can run here.
  h.owner.engines = [{ key: "opencode", installed: true }];
  assert.deepEqual(["opencode", "pi", "acp:opencode"].map(key => h.part.kind(key)), ["Basic, prefer the ACP one", "Basic", "ACP"]);
  h.owner.engines = [{ key: "opencode", installed: false }];
  assert.equal(h.part.kind("acp:opencode"), "");
});

test("a search puts the names before the descriptions that only mention the word", async () => {
  const h = host([entry("dirac", { description: "Cuts API costs" }), entry("pi-acp", { name: "pi ACP" }), entry("copilot", {})]);
  await h.open();
  h.part.input.search.type("pi");
  assert.deepEqual(h.part.rows.map(a => a.id), ["pi-acp", "dirac", "copilot"]);
});

test("automatic updates and removal apply at once, and the default agent cannot be removed", async () => {
  const h = host(undefined, [row("opencode")]);
  await h.part.read();
  assert.equal(byId(h.about("acp:opencode", true), "agents-remove").calls.on_click, undefined);
  await h.press(h.about(), "agents-remove");
  assert.deepEqual(h.writes(), []);
  await h.press(h.about(), "agents-remove-yes");
  assert.deepEqual(h.writes(), [["rm", "opencode", "--json"]]);
  assert.equal(h.owner.changes.length, 1);
});

test("models and efforts come from the agent, and a name is never the raw key", () => {
  const h = host();
  h.acpAgents.set("acp:opencode", { id: "opencode", name: "OpenCode", options: { models: [{ id: "a/b", name: "B" }], model: "a/b", efforts: [{ id: "high", name: "High" }], effort: "high" } });
  assert.deepEqual(h.acpCatalog("acp:opencode").models.map(m => [m.id, m.label]), [["a/b", "B"]]);
  assert.deepEqual([h.acpDefaults("acp:opencode").model, h.acpDefaults("acp:opencode").effort], ["B", "high"]);
  assert.deepEqual(h.acpCatalog("acp:gone").models, []);
  assert.deepEqual(["acp:opencode", "acp:qwen-code"].map(h.acpName), ["OpenCode", "Qwen Code"]);
});

test("Herdr's own icon is used when it knows the program, else a neutral one", () => {
  const h = host();
  h.programIcons.set("opencode", { path: "icons/opencode.svg", tint: true });
  const drawn = key => h.engineIcon(h.t, key);
  assert.deepEqual(drawn("acp:opencode").calls.text_color, [h.t.text]);
  assert.deepEqual(drawn("acp:opencode-acp").calls.text_color, [h.t.text]);
  assert.deepEqual(drawn("acp:goose").calls.text_color, [h.t.secondary]);
});

test("an icon with its own colors is drawn on a dark tile in the light theme, and alone in the dark one", () => {
  const h = host();
  h.programIcons.set("kimi", { path: "icons/kimi.svg", tint: false });
  const tile = appearance => h.engineIcon({ ...h.t, appearance }, "acp:kimi", 16).calls.bg;
  assert.deepEqual(tile("light"), [h.dark.tile]);
  assert.equal(tile("dark"), undefined);
});

// What an agent needs.
const MISE = { name: "mise", title: "mise", version: "2026.12.19", source: "github.com", url: "https://github.com/jdx/mise/x", download: 66e6, disk: 183e6 };
const NODE = { name: "node", title: "Node.js", version: "24.24.0", source: "nodejs.org", url: "https://nodejs.org/x", download: 53e6, disk: 200e6 };
const AGENT = { name: "agent", title: "OpenCode", version: "1.0.0", source: "npm", url: "https://registry.npmjs.org/opencode", download: null, disk: null };
const needs = (...items) => ({ hash: "p" + items.length, items, download: 0, disk: items.reduce((all, item) => all + (item.disk || 0), 0), free: 80e9 });

test("the page says what will be installed, from where and how big, before anything is", async () => {
  const h = host();
  h.plan = needs(MISE, NODE, AGENT);
  const shown = texts(await h.choose());
  for (const text of ["What will be installed", "Node.js 24.24.0", "From nodejs.org. Runs the agent. Only for Director’s agents.", "53 MB to download, 200 MB on disk", "From npm.", "Size not known yet",
    "About 119 MB to download, 383 MB on disk, plus the agent. The install goes in Director’s own folder and changes nothing else.", "Install and add OpenCode"]) assert.ok(shown.includes(text), text);
  h.part.needs.items = [{ ...AGENT, also: { name: "orca-cli", version: "2.0.0" } }];
  assert.ok(texts(h.draw()).includes("From npm, with orca-cli 2.0.0."), "a program that comes with it is named");
  h.part.needs.items = h.plan.items;
  assert.deepEqual(h.writes(), []);
  await h.press(h.draw(), "agents-add");
  assert.deepEqual(h.writes(), [["add", "opencode", "--install", "p3", "--json"], ["check", "opencode", "--json"]]);
  assert.ok(byId(h.draw(), "agents-use"), "ready, with the last button on the same page");
});

test("an agent that needs nothing shows no list, and a plan that fails can be asked again", async () => {
  const h = host();
  assert.ok(!texts(await h.choose()).includes("What will be installed"));
  h.fail = verb => verb === "plan" ? "The registry did not answer." : null;
  const root = await h.choose();
  assert.ok(texts(root).includes("The registry did not answer.") && !byId(root, "agents-add"));
  h.fail = () => null;
  await h.press(root, "agents-plan");
  assert.ok(byId(h.draw(), "agents-add").calls.on_click);
});

test("the progress shows each part, the page can be left, and Cancel adds nothing", async () => {
  const h = host();
  h.plan = needs(MISE, NODE, AGENT);
  await h.choose();
  h.installing = { name: "node", title: "Node.js", version: "24.24.0", done: 21e6, total: 53e6 };
  let seen;
  h.during = async () => {
    while (!h.part.busy.now) await new Promise(setImmediate);
    seen = h.draw();
    byId(seen, "agents-back").calls.on_click[0]({}, cx);
    assert.ok(texts(h.draw()).includes("Installing"));
    h.part.pick(h.part.rows[0], cx);
    byId(h.draw(), "agents-stop").calls.on_click[0]({}, cx);
    assert.ok(texts(h.draw()).includes("Stopping…"));
    while (!h.stopped) await new Promise(setImmediate);
    h.plan = needs(NODE, AGENT);
    return { text: "Stopped. Nothing was added." };
  };
  await h.press(h.draw(), "agents-add");
  assert.ok(texts(seen).includes("2 of 3 · Node.js · 21 of 53 MB") && texts(seen).includes("Installed"));
  const root = h.draw();
  assert.ok(texts(root).includes("Stopped. Nothing was added. The parts already installed stay."));
  assert.ok(texts(root).includes("Install and add OpenCode") && !h.added.length);
});

test("each failure says why, and its button goes on from what is done", async () => {
  const h = host();
  h.plan = needs(MISE, NODE, AGENT);
  await h.choose();
  h.during = async () => ({ text: "Node.js could not be downloaded from nodejs.org: no connection." });
  await h.press(h.draw(), "agents-add");
  assert.ok(texts(h.draw()).includes("OpenCode was not added") && texts(h.draw()).includes("Try again"));
  h.during = async () => { h.plan = needs(NODE, AGENT); return { code: 137 }; }; // killed: it says nothing
  await h.press(h.draw(), "agents-add");
  assert.ok(texts(h.draw()).includes("The install was ended before it was done. The parts already installed stay.") && texts(h.draw()).includes("Continue"));
  h.during = async () => { h.plan = needs(AGENT); return { code: 4, text: "It changed." }; };
  await h.press(h.draw(), "agents-add");
  assert.ok(texts(h.draw()).some(text => text.startsWith("It changed.")) && texts(h.draw()).includes("Install and add OpenCode"));
  h.during = null;
  await h.press(h.draw(), "agents-add");
  assert.deepEqual(h.writes().map(call => call[3]), ["p3", "p3", "p2", "p1", undefined], "always the plan on screen");
  assert.equal(h.part.added("acp:opencode").state, "ready");
});

test("a full disk is said before the download", async () => {
  const h = host();
  h.plan = { ...needs(NODE, { ...AGENT, disk: 257e6 }), free: 120e6 };
  const root = await h.choose();
  assert.ok(texts(root).includes("It needs 510 MB, 120 MB are free. Make some room, then check again."));
  assert.ok(!byId(root, "agents-add"));
  h.plan = { ...h.plan, free: 80e9 };
  await h.press(root, "agents-plan");
  assert.ok(byId(h.draw(), "agents-add"));
});

test("an install longer than Herdr lets a command run goes on", async () => {
  const h = host();
  h.plan = needs(NODE, AGENT);
  await h.choose();
  let times = 0;
  h.during = async () => { if (!times++) throw new Error("`herdr.exec`: env took longer than 600 s and was stopped"); };
  await h.press(h.draw(), "agents-add");
  assert.equal(times, 2);
  assert.equal(h.part.added("acp:opencode").state, "ready");
});

test("an install that Settings left is taken up by the next Settings", async () => {
  const h = host();
  h.plan = needs(NODE, AGENT);
  await h.choose();
  h.installing = { name: "node", title: "Node.js", version: "24.24.0", done: 1, total: 2 };
  h.during = () => new Promise(() => {}); // the answer that a closed view never gets
  byId(h.draw(), "agents-add").calls.on_click[0]({}, cx);
  jobs = [];
  await new Promise(setImmediate);
  let rows;
  h.part.busy = null; // Herdr never wakes a closed view again
  h.during = async () => { rows = texts(h.draw()); };
  h.calls.length = 0;
  h.part = new h.AgentsPart(h.owner);
  h.part.init(cx);
  await h.open();
  assert.ok(rows.includes("Installing"));
  assert.deepEqual(h.writes(), [["add", "opencode", "--install", "p2", "--json"], ["check", "opencode", "--json"]]);
});

test("an added agent whose Node.js is gone leads to what must be installed", async () => {
  const h = host([entry("opencode", { name: "OpenCode", added: true })], [row("opencode", { state: "missing", needs: ["node"], problem: "It needs Node.js." })]);
  h.plan = needs(NODE);
  await h.part.read();
  await h.press(h.part.status(h.t, "acp:opencode", "OpenCode", {}), "agents-needs");
  assert.ok(texts(h.draw()).includes("Node.js 24.24.0") && texts(h.draw()).includes("Install"));
  await h.press(h.draw(), "agents-add");
  assert.equal(h.part.added("acp:opencode").state, "ready");
});

test("an install that fails while another agent is on screen says so on its own page only", async () => {
  const h = host([entry("opencode", { name: "OpenCode" }), entry("goose")]);
  h.plan = needs(NODE, AGENT);
  await h.choose();
  h.during = async () => {
    h.part.pick(h.part.rows.find(a => a.id === "goose"), cx);
    assert.ok(texts(h.draw()).some(text => /busy with another agent|Looking at/.test(text)));
    return { text: "No connection." };
  };
  await h.press(h.draw(), "agents-add");
  assert.ok(!texts(h.draw()).includes("No connection.") && texts(h.draw()).includes("Install and add goose"));
  h.part.pick(h.part.rows.find(a => a.id === "opencode"), cx);
  await settle();
  assert.ok(texts(h.draw()).includes("OpenCode was not added") && texts(h.draw()).includes("No connection."));
});

// What director-agents says of the agents the public registry does not list: CONTRACT.md, "outside", "requires" and "get".
const HERMES = entry("hermes", { name: "Hermes", version: "", outside: true, requires: "", launch: "", command: "", available: false,
  reason: "Hermes is not on this computer. Install it from its own page, then look again.", get: "https://hermes.example.com/install" });
const OPENCLAW = entry("openclaw", { name: "OpenClaw", outside: true, get: "", requires: "Set up OpenClaw and start its Gateway first. Its page says how." });

test("an agent that Director cannot install opens its website, then Look again finds it", async () => {
  const h = host([entry("kiro", { available: false, reason: "No version for this machine." }), HERMES]), links = [];
  let page = await h.choose("hermes");
  assert.deepEqual(h.part.rows.map(row => row.title || row.id), ["hermes", "Cannot run on this machine (1)", "kiro"], "it can run here, once installed");
  assert.match(texts(page).join(" "), /Director\. It is not in the public registry\..*Install Hermes first/);
  assert.ok(!byId(page, "agents-add"), "nothing to add yet");
  byId(page, "agents-get").calls.on_click[0]({}, { ...cx, open_url: url => links.push(url) });
  assert.deepEqual(links, ["https://hermes.example.com/install"]);
  await h.press(page, "agents-look");
  assert.match(texts(page = h.draw()).join(" "), /Hermes is still not found Finish its install/);
  h.agents = [{ ...HERMES, available: true, reason: "", get: "", launch: "local", local: "/opt/bin/hermes acp", command: "/opt/bin/hermes acp" }];
  await h.press(page, "agents-look");
  page = h.draw();
  assert.ok(!byId(page, "agents-use"), "one copy only: nothing to choose");
  assert.match(texts(page).join(" "), /Adding Hermes runs this program with your rights/);
  await h.press(page, "agents-add");
  assert.deepEqual(h.writes(), [["add", "hermes", "--json"], ["check", "hermes", "--json"]]);
});

test("what an agent needs first is said before Add, and again when it does not start", async () => {
  const h = host([OPENCLAW, entry("opencode")]);
  let page = await h.choose("openclaw");
  assert.ok(texts(page).includes(OPENCLAW.requires) && byId(page, "agents-first"));
  h.fail = verb => verb === "check" && "it needs its gateway running, and nothing answers at 127.0.0.1:18789.";
  await h.press(page, "agents-add");
  assert.match(texts(page = h.draw()).join(" "), /It did not start.*nothing answers.*Set up OpenClaw and start its Gateway first/);
  h.added = [row("openclaw", { state: "failed", problem: "It needs its gateway running." })];
  await h.part.read();
  assert.ok(texts(h.part.status(h.t, "acp:openclaw", "OpenClaw", {})).includes(OPENCLAW.requires), "also in its settings");
  h.part.error = { key: "acp:openclaw", text: "it needs its gateway running." };
  assert.equal(texts(h.part.status(h.t, "acp:openclaw", "OpenClaw", {})).filter(text => /gateway running/.test(text)).length, 1, "said once");
  h.part.error = null;
  h.added = [row("openclaw")];
  await h.part.read();
  assert.ok(!texts(h.part.status(h.t, "acp:openclaw", "OpenClaw", {})).includes(OPENCLAW.requires), "not once it works");
  assert.ok(!texts(await h.choose("opencode")).some(text => /public registry\.$/.test(text)), "nor for an agent of the registry");
});

test("an agent with several models waits for a choice, and says where a model runs only when it is known", async () => {
  const models = [{ id: "opencode/big-pickle", name: "Big Pickle" }, { id: "lab/deep", name: "Deep" }], sent = /runs on OpenCode’s servers/;
  const h = host(undefined, [row("opencode", { options: { models, model: "opencode/big-pickle" } })]);
  await h.part.read();
  h.part.view = "confirm";
  h.part.picked = "opencode";
  assert.match(texts(h.draw()).join(" "), /Choose its model/);
  assert.equal(byId(h.draw(), "agents-use").calls.on_click, undefined, "no model, no use");
  h.part.model = { key: "acp:opencode", id: "lab/deep" };
  assert.ok(!sent.test(texts(h.draw()).join(" ")), "where it runs is not known");
  h.part.model.id = "opencode/big-pickle";
  assert.match(texts(h.draw()).join(" "), sent);
  await h.press(h.draw(), "agents-use");
  assert.deepEqual(h.owner.saved[0].dev.agents, { "acp:opencode": { model: "opencode/big-pickle" } });
  assert.deepEqual(h.owner.saved[0].dev.engines, ["claude", "acp:opencode"]);
  assert.equal(h.hostedModel("acp:goose", "opencode/big-pickle"), "", "another agent may give that name to something else");
});

test("the agents to add come before those that are there, and a search or a refresh keeps the right one chosen", async () => {
  const h = host([entry("amp", { added: true }), entry("goose", { description: "Not amp" }), entry("kimi"), entry("local", { local: "/opt/bin/local", added: true }), entry("near", { local: "/opt/bin/near" })]);
  await h.open();
  const ids = () => h.part.rows.map(row => row.title || row.id), chosen = () => h.part.rows[h.part.at].id;
  assert.deepEqual(ids(), ["On this computer (1)", "near", "More agents (2)", "goose", "kimi", "Already added (2)", "amp", "local"]);
  assert.equal(chosen(), "near");
  h.part.input.search.type("amp");
  assert.deepEqual([ids(), chosen()], [["amp", "goose"], "amp"], "its name comes before a mention, added or not");
  h.part.input.search.type("");
  h.part.at = ids().indexOf("kimi");
  h.agents.find(row => row.id === "goose").added = true;
  await h.part.read();
  assert.equal(chosen(), "kimi", "the arrow keys go on from the same agent");
});

test("agents found on this computer come first, and one outside the registry never says Registry version", async () => {
  const h = host([entry("goose"), { ...OPENCLAW, local: "/opt/bin/openclaw acp" }]);
  const page = await h.choose("openclaw");
  assert.deepEqual(h.part.rows.map(row => row.title || row.id), ["On this computer (1)", "openclaw", "More agents (1)", "goose"]);
  assert.ok(texts(page).includes("Its publisher’s version 1.0.0"));
  h.added = [row("openclaw")];
  await h.part.read();
  assert.ok(!texts(h.about("acp:openclaw")).some(text => /registry/i.test(text)));
});

test("a new version says until when it waits, and Update now ends the wait", async () => {
  const at = new Date(Date.now() + 5 * 3600e3), h = host(undefined, [row("opencode", { latest: "1.1.0", waits_until: at.toISOString() })]);
  await h.part.read();
  const time = [at.getHours(), at.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
  assert.ok(texts(h.about()).some(text => text.startsWith("1.1.0 is out. Director waits a day") && text.endsWith(`${time}.`)));
  await h.press(h.about(), "agents-now");
  assert.deepEqual(h.writes(), [["retry", "opencode", "--json"]]);
  h.added = [row("opencode")];
  await h.part.read();
  assert.ok(!byId(h.about(), "agents-now"));
});
