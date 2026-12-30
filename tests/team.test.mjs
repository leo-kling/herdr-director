// The Team page against a fake director-team that follows CONTRACT.md, "Team".
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { palette } from "../mods/director/director.js";
import { directorHost, moduleSource } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

// An element records its calls: node.calls.id holds the arguments of .id(...), node.kids the drawn children.
function element(...args) {
  const node = { calls: typeof args[0] === "string" ? { id: [args[0]] } : {}, kids: args.filter(arg => arg?.kids) }; // a Switch has its id, a Popup draws its trigger
  const proxy = strict(node, { get(_, key) {
    if (key in node || typeof key === "symbol" || key === "then") return node[key];
    return (...values) => {
      if (key === "child") node.kids.push(values[0]);
      else if (key === "children") node.kids.push(...values[0]);
      else if (key === "content") node.kids.push(values[0]);
      else node.calls[key] = values;
      return proxy;
    };
  } });
  return proxy;
}
const walk = node => node?.kids ? [node, ...node.kids.flatMap(walk)] : [node];
const texts = node => walk(node).filter(item => typeof item === "string" || typeof item === "number").map(String);
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);

class State {
  constructor({ value }) { this.text = value; this.on_ = {}; }
  static new(options) { return new State(options); }
  value() { return this.text; }
  set_value(text) { this.text = text; }
  type(text) { this.text = text; this.on_.change?.(null, cx); }
  on(name, run) { this.on_[name] = run; }
  set_auto_grow() {}
  focus() { State.focused = this; }
  blur() {}
  release() { this.released = true; }
}
const handle = () => ({ focus() { this.focused = true; }, is_focused() { return this.focused; }, release() {}, on_focus() {}, on_blur() {} });
let jobs = [];
const cx = { notify() {}, focus_handle: handle, timer: { after(ms, run) { if (!ms) run(cx); } }, stop_propagation() {}, sleep: async () => {},
  spawn(run) { jobs.push(Promise.resolve().then(() => run(cx))); } };
const settle = async () => { while (jobs.length) { const now = jobs; jobs = []; await Promise.all(now); } };

function host(members = [], extra = {}) {
  const h = { file: { version: 1, root: "/work/acme-shop", revision: 1, lead: { name: "", avatar: null }, members, retired: [], ...extra },
    calls: [], files: {}, teams: [], sources: {}, fail: () => null };
  const out = (stdout, code = 0) => ({ code, stdout: code ? "" : JSON.stringify(stdout), stderr: code ? `director-team: ${stdout}\n` : "" });
  const values = args => Object.fromEntries(args.filter(a => a.startsWith("--") && a.includes("="))
    .map(a => [a.slice(2, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]));
  h.exec = async (command, argv) => {
    if (command === "python3") return out(h.pictureError ? { error: h.pictureError } : { path: argv.at(-1) + "/x1.png" });
    assert.equal(command, "env");
    const at = argv.indexOf("--root"), root = argv[at + 1], [verb, ...args] = argv.slice(at + 2);
    h.calls.push([verb, ...args]);
    const failure = h.fail(verb, args);
    if (failure) return out(failure[0], failure[1]);
    const { file } = h;
    if (verb === "list") return out(root === file.root ? file : h.sources[root]);
    if (verb === "teams") return out(h.teams);
    const expected = args.includes("--if-revision") ? Number(args[args.indexOf("--if-revision") + 1]) : null;
    if (expected != null && expected !== file.revision) return out(`The team changed (now revision ${file.revision}). Read it again before saving.`, 4);
    file.revision++;
    const { avatar, ...fields } = values(args);
    for (const key of ["name", "role", "focus", "instructions"]) if (key in fields) fields[key] = fields[key].trim();
    if (verb === "add") {
      const name = args.at(-1);
      assert.equal(args.at(-2), "--");
      file.members = [...file.members, member(name.toLowerCase().replace(/ /g, "-"), { name, ...fields })];
    }
    if (fields.agents) fields.agents = JSON.parse(fields.agents);
    if (verb === "assign") file.assign = args[0];
    if (verb === "set") file.members = file.members.map(m => m.id === args[0] ? { ...m, ...fields } : m);
    if (verb === "lead") file.lead = { ...file.lead, ...fields };
    if (verb === "rm") file.members = file.members.filter(m => m.id !== args[0]);
    return out({ ...(verb === "add" ? file.members.at(-1) : {}), revision: file.revision, skipped: h.skipped || [] });
  };
  Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State, TextareaState: State },
    exec: (...args) => h.exec(...args), readTextFile: async path => h.files[path] ?? null }));
  h.owner = { engineName: key => ({ claude: "Claude Code", agy: "Antigravity" })[key] || key, openSettings(section) { h.settings = section; }, keys: { focus() { h.page = true; } } };
  h.part = new h.TeamPart(h.file.root, h.owner, { openTicket: id => { h.opened = id; } });
  h.t = { ...palette("dark"), ...h.directorTheme?.(palette("dark")) };
  h.rules = { any: "Codex by default", name: key => ({ codex: "Codex", claude: "Claude Code", "acp:opencode": "OpenCode" })[key] || key, lead: { engine: "claude", label: "Claude Code · opus" }, facts: () => "From Settings: asks before acting.", model: (engine, id) => ({ opus: "Opus 5.6" })[id] || id,
    engines: [{ key: "codex", name: "Codex", installed: true, allowed: true, support: "full" },
      { key: "claude", name: "Claude Code", installed: true, allowed: false, support: "full" },
      { key: "acp:opencode", name: "OpenCode", installed: true, allowed: true, support: "acp", supports: { model: true, effort: false }, acp: {} }],
    pickers: (...args) => { h.pickers = args; return { rows: [{ label: "pickers", control: element() }], note: "" }; } };
  h.draw = (options = {}) => h.part.render(h.t, cx, { rules: h.rules, ...options });
  h.open = async () => { h.part.lastAt = null; h.part.poll(cx); await settle(); return h.draw(); };
  h.click = async id => { const run = byId(h.draw(), id).calls.on_click[0]; run({}, cx); await settle(); return h.draw(); };
  h.set = async (id, on) => { byId(h.draw(), id).calls.on_change[0](on, cx); await settle(); return h.draw(); };
  // Opens a menu and picks one of its items.
  h.item = (id, label) => walk(h.draw()).find(node => new RegExp(`^${id}-\\d+$`).test(node?.calls?.id?.[0]) && texts(node).includes(label));
  h.pick = async (id, label) => {
    await h.click(id);
    h.item(id, label).calls.on_click[0]({}, cx);
    await settle();
    return h.draw();
  };
  h.writes = () => h.calls.filter(([verb]) => verb !== "list" && verb !== "teams");
  return h;
}
const member = (id, extra = {}) => ({ id, name: id, role: "Frontend", focus: "", instructions: "", avatar: null, agents: [], active: true, allowed: true, problem: null, ...extra });
const mia = member("mia", { name: "Mia", focus: "Screens" }), sam = member("sam", { name: "Sam", role: "Backend" });

test("the page reads the team once and again only when one of its files changed", async () => {
  const h = host([mia]);
  await h.open();
  await h.open();
  assert.deepEqual(h.calls.map(call => call[0]), ["list", "teams"]);
  h.files[h.teamPath(h.file.root)] = JSON.stringify(h.file);
  await h.open();
  assert.deepEqual(h.calls.map(call => call[0]), ["list", "teams", "list"]);
});

test("a failed list retries after ten seconds even after Dismiss", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const h = host([mia]);
  await h.open();
  h.file.members.push(sam);
  h.files[h.teamPath(h.file.root)] = JSON.stringify(h.file);
  h.fail = verb => verb === "list" && ["busy", 1];
  await h.open();
  await h.click("team-dismiss-read");
  h.fail = () => null;
  now += 9999;
  assert.ok(!texts(await h.open()).includes("Sam"));
  now++;
  assert.ok(texts(await h.open()).includes("Sam"));
  now += 10000;
  await h.open();
  assert.equal(h.calls.filter(c => c[0] === "list").length, 3);
});

test("a row says who, what they do, their agent and what they are doing now", async () => {
  const h = host([mia, member("sam", { name: "Sam", active: false, agents: [{ engine: "claude", model: "opus", effort: "" }], problem: "Claude Code is not allowed." })]);
  await h.open();
  const draw = () => h.draw({ work: id => id === "mia" ? [{ state: "working", ticket: "T-12", title: "Paginate orders", number: 2 }] : undefined }), root = draw(), shown = texts(root);
  for (const text of ["Tech lead", "Claude Code · opus", "Mia", "Frontend", "Any agent", "T-12 Paginate orders", "Sam", "Opus 5.6", "Off", "Claude Code is not allowed."])
    assert.ok(shown.includes(text), text);
  assert.ok(shown.indexOf("Tech lead") < shown.indexOf("Mia"), "the lead comes first");
  assert.equal(byId(root, "team-now-sam").calls.on_click, undefined);
  let stopped = 0;
  byId(root, "team-now-mia").calls.on_click[0]({}, { ...cx, stop_propagation() { stopped++; } });
  assert.deepEqual([h.opened, stopped, h.part.form], ["T-12", 1, null], "the ticket opens, not the teammate");
  assert.deepEqual(h.doing(mia, null), { state: "idle", label: "Idle" });
  assert.equal(h.doing(mia, { state: "idle", ticket: "T-12" }).label, "Idle · T-12");
});

test("agents have their names before the rules of Settings are read", async () => {
  const agents = engine => [{ engine, model: "", effort: "" }];
  const h = host([member("mia", { agents: agents("agy") }), member("sam", { agents: [...agents("claude"), ...agents("codex")] })]);
  await h.open();
  for (const rules of [null, { error: "Settings cannot be read" }]) {
    const shown = texts(h.draw({ rules }));
    assert.ok(shown.includes("Antigravity") && shown.includes("Claude Code +1"), String(shown));
  }
});

test("every live dev of a teammate shows, whatever they are allowed now", async () => {
  const h = host([member("mia", { name: "Mia", reusable: true }), sam]);
  await h.open();
  const work = { work: () => [{ state: "working", ticket: "T-12", number: 2 }, { state: "blocked", slug: "cart", number: 4 }] };
  const root = h.draw(work);
  for (const id of ["mia", "sam"]) {
    const now = byId(root, "team-now-" + id);
    assert.deepEqual(texts(now), ["T-12", "+1"]);
    assert.equal(now.calls.tooltip[0], "Dev #2 · Working on T-12\nDev #4 · Needs lead · cart");
  }
  assert.ok(texts(root).includes("Frontend · several tickets at once") && texts(root).includes("Backend"));
  h.part.startForm({ member: h.part.members[1] }, cx);
  const page = h.draw(work);
  assert.deepEqual([0, 1].map(i => texts(byId(page, "team-now-sam-" + i))), [["T-12"], ["Needs lead · cart"]]);
});

test("the keyboard walks the rows, opens one and comes back to it", async () => {
  const h = host([mia, sam]);
  await h.open();
  const key = name => h.part.pageList().key({ key: name }, cx);
  for (const name of ["down", "down", "down"]) assert.ok(key(name));
  assert.equal(h.part.list.cursor, "sam");
  key("enter");
  assert.equal(h.part.form.id, "sam");
  assert.ok(h.page && !State.focused, "a page that is only read leaves the keyboard to its keys");
  assert.equal(h.part.pageList(), null);
  h.part.pageKeys().escape(cx);
  assert.equal(h.part.form, null);
  assert.equal(h.part.list.cursor, "sam");
  key("home");
  key("enter");
  assert.ok(h.part.form.lead);
});

test("/ finds a teammate by any word and Esc shows everyone again", async () => {
  const h = host([mia, sam]);
  await h.open();
  h.part.pageKeys()["/"](cx);
  h.part.directorInputs.get("team-search").type("back");
  assert.deepEqual(h.part.list.shown().length && (h.draw(), h.part.list.shown()), ["sam"]);
  h.part.directorInputs.get("team-search").type("nobody");
  assert.ok(texts(h.draw()).includes("No teammate matches “nobody”."));
  h.part.pageKeys().escape(cx);
  h.draw();
  assert.equal(h.part.list.shown().length, 3);
  assert.equal(h.part.pageKeys().escape(cx), false, "then Esc is for the shell");
});

test("a teammate takes one ticket at a time until their page says otherwise", async () => {
  const h = host([mia, sam]);
  await h.open();
  let root = await h.click("team-card-mia");
  for (const text of ["Several tickets at once", "One ticket at a time."]) assert.ok(texts(root).includes(text), text);
  assert.equal(byId(root, "team-save").calls.on_click, undefined, "nothing to save yet");
  assert.equal(byId(root, "team-cancel"), undefined);
  await h.set("team-reusable", true);
  await h.click("team-save");
  assert.deepEqual(h.writes(), [["set", "mia", "--reusable", "yes", "--json", "--if-revision", "1"]]);

  h.file.members = [{ ...mia, reusable: true }, sam];
  await h.part.load(cx);
  h.part.startForm({ copy: h.part.members[0] }, cx);
  assert.equal(h.part.form.reusable, true);
  await h.click("team-save");
  assert.ok(h.writes().at(-1).includes("--reusable") && !h.writes().at(-1).includes("yes"));

  await h.click("team-card-sam");
  h.file = { ...h.file, revision: 9, members: h.file.members.map(m => m.id === "sam" ? { ...m, reusable: true } : m) };
  h.part.mergeForm(h.file);
  assert.equal(h.part.form.reusable, true, "a choice left alone follows the file");
  await h.set("team-reusable", false);
  h.part.mergeForm({ ...h.file, members: h.file.members.map(m => m.id === "sam" ? { ...m, reusable: false } : m) });
  assert.equal(h.part.form.conflicts.size, 0);
});

test("an empty team offers three ready teams and creates one with a single click", async () => {
  const h = host();
  const root = await h.open();
  assert.ok(byId(root, "team-ready-product") && byId(root, "team-ready-quality") && byId(root, "team-ready-solo"));
  await h.click("team-ready-product");
  assert.deepEqual(h.writes().map(call => [call[0], call.at(-1)]), [["add", "Mia"], ["add", "Sam"], ["add", "Noa"]]);
  assert.ok(byId(h.draw(), "team-card-mia"));
});

test("a ready team that stops halfway says how many were added", async () => {
  const h = host();
  await h.open();
  h.fail = (verb, args) => verb === "add" && args.at(-1) === "Sam" ? ["Disk full.", 1] : null;
  await h.click("team-ready-product");
  assert.ok(texts(h.draw()).includes("Added 1 of 3 teammates. Disk full."));
});

test("a role fills the texts only while they are empty or still another role's own", async () => {
  const h = host();
  await h.open();
  await h.click("team-add");
  await h.pick("team-roles", "Frontend");
  const { input } = h.part.form, [front, back] = h.ROLES;
  assert.equal(input.focus.value(), front.focus);
  input.instructions.type("Always pair with Sam.");
  await h.pick("team-roles", "Backend");
  assert.deepEqual([input.role.value(), input.focus.value(), input.instructions.value()], ["Backend", back.focus, "Always pair with Sam."]);
});

test("role texts, ready teams and shipped pictures respect the contract", () => {
  const h = host();
  for (const { role, focus, instructions } of h.ROLES) assert.ok(role.length <= 40 && focus.length <= 300 && instructions.length <= 4000);
  for (const m of h.READY_TEAMS.flatMap(team => team.members)) {
    assert.equal(h.memberError(m), null);
    assert.ok(h.avatarIds.includes(m.avatar.id));
    assert.match(m.avatar.color, /^#[0-9A-F]{6}$/);
  }
  for (const id of h.avatarIds) assert.ok(existsSync(new URL(`../mods/director/brand/avatars/${id}.svg`, import.meta.url)), id);
});

test("saving sends only what changed, with the revision that was read", async () => {
  const h = host([mia]);
  await h.open();
  await h.click("team-card-mia");
  h.part.form.input.focus.type("--all screens");
  await h.click("team-save");
  assert.deepEqual(h.writes(), [["set", "mia", "--focus=--all screens", "--json", "--if-revision", "1"]]);
  assert.equal(h.part.form, null);
});

test("another teammate's change does not block a save, a change of the same field asks first", async () => {
  const h = host([mia, sam]);
  await h.open();
  await h.click("team-card-mia");
  h.part.form.input.role.type("Designer");
  h.file.members = [mia, { ...sam, role: "Tester" }];
  h.file.revision = 5;
  await h.click("team-save");
  assert.equal(h.part.form, null);
  assert.equal(h.file.members[0].role, "Designer");

  await h.click("team-card-mia");
  h.part.form.input.role.type("Writer");
  h.file.members = h.file.members.map(m => m.id === "mia" ? { ...m, role: "Security", focus: "Audits" } : m);
  h.file.revision = 9;
  await h.click("team-save");
  assert.ok(texts(h.draw()).some(text => /^Changed elsewhere meanwhile: role\. Save again/.test(text)));
  assert.deepEqual([h.part.form.input.role.value(), h.part.form.input.focus.value()], ["Writer", "Audits"]);
  assert.equal(h.file.members[0].role, "Security");
  await h.click("team-save");
  assert.equal(h.file.members[0].role, "Writer");
});

test("agents are added, ordered and removed, and saved as one list", async () => {
  const h = host([mia]);
  await h.open();
  await h.click("team-card-mia");
  assert.ok(byId(h.draw(), "team-any-agent"));
  let root = await h.pick("team-engine", "Codex");
  assert.ok(!byId(root, "team-any-agent") && !byId(root, "team-agent-codex-more") && byId(root, "team-agent-codex-remove"));
  assert.ok(texts(byId(root, "team-agent-codex")).includes("pickers"));
  root = await h.pick("team-engine", "OpenCode");
  assert.ok(["codex", "acp:opencode"].every(key => texts(byId(root, "team-agent-" + key)).includes("pickers")), "each one shows its model and effort");
  h.pickers.at(-1)(cx, { model: "local/qwen", effort: "" });
  assert.deepEqual(h.pickers.at(-2), { model: true, effort: false });
  await h.pick("team-agent-acp:opencode-more", "Move up");
  await h.click("team-save");
  assert.deepEqual(h.writes(), [["set", "mia", '--agents=[{"engine":"acp:opencode","model":"local/qwen","effort":""},{"engine":"codex","model":"","effort":""}]',
    "--json", "--if-revision", "1"]]);
  const chip = texts(h.draw());
  assert.ok(chip.includes("OpenCode +1") && !chip.some(text => text.includes("acp:")));

  await h.click("team-card-mia");
  await h.pick("team-agent-codex-more", "Remove");
  await h.click("team-agent-acp:opencode-remove");
  await h.click("team-save");
  assert.equal(h.writes().at(-1)[2], "--agents=[]");
});

test("two agents of one name say which is the basic one, in the menu and once chosen", async () => {
  const h = host([mia]);
  h.rules.engines.push({ key: "opencode", name: "OpenCode", installed: true, allowed: true, support: "basic" });
  await h.open();
  await h.click("team-card-mia");
  await h.click("team-engine");
  const items = ["OpenCode", "Codex"].map(name => texts(h.item("team-engine", name)));
  assert.ok(items[0].includes("ACP") && !items[1].includes("ACP"));
  h.part.form.agents.push({ engine: "opencode", model: "", effort: "" }, { engine: "acp:opencode", model: "", effort: "" }, { engine: "codex", model: "", effort: "" });
  const root = h.draw(), said = key => texts(byId(root, "team-agent-" + key)).filter(text => ["Basic", "ACP"].includes(text));
  assert.deepEqual(["opencode", "acp:opencode", "codex"].map(said), [["Basic"], ["ACP"], []]);
});

test("a teammate has six agents at most", async () => {
  const h = host([member("mia", { agents: ["a", "b", "c", "d", "e", "f"].map(engine => ({ engine, model: "", effort: "" })) })]);
  await h.open();
  const root = await h.click("team-card-mia");
  assert.equal(byId(root, "team-engine"), undefined);
  assert.ok(texts(root).includes("A teammate has up to 6 agents."));
});

test("a list changed here and elsewhere asks first", async () => {
  const h = host([mia]);
  await h.open();
  await h.click("team-card-mia");
  await h.pick("team-engine", "Codex");
  h.file = { ...h.file, revision: 2, members: [{ ...mia, agents: [{ engine: "claude", model: "opus", effort: "" }] }] };
  h.part.mergeForm(h.file);
  assert.deepEqual(h.part.form.agents, [{ engine: "codex", model: "", effort: "" }]);
  assert.deepEqual([...h.part.form.conflicts], ["agents"]);
});

test("one choice says who takes the tickets, and Team only warns when nobody can", async () => {
  const empty = host();
  assert.equal(byId(await empty.open(), "team-assign"), undefined, "no choice without a teammate");
  const h = host([mia, member("sam", { active: false })]);
  await h.open();
  assert.equal(byId(h.draw(), "team-assign").calls.accessibility_label[0], "How the lead assigns work: Team and lead"); // missing means both
  let root = await h.pick("team-assign", "Team only");
  assert.deepEqual(h.writes(), [["assign", "team", "--json"]]);
  assert.equal(byId(root, "team-stuck"), undefined);
  h.file.members[0] = { ...mia, allowed: false, problem: "OpenCode cannot run here." };
  await h.part.load(cx);
  assert.match(texts(byId(h.draw(), "team-stuck"))[0], /^Nobody can take a ticket now\. No agent/);
  h.file.members[0] = { ...mia, active: false };
  await h.part.load(cx);
  assert.match(texts(byId(h.draw(), "team-stuck"))[0], /Every teammate is off/);
  root = await h.pick("team-assign", "Lead decides");
  assert.equal(byId(root, "team-stuck"), undefined);
  assert.ok(texts(root).includes("Your team is waiting: the lead picks the agents itself for now."));
});

test("typed text survives another click and one Escape", async () => {
  const h = host([mia, sam]);
  await h.open();
  await h.click("team-card-mia");
  h.part.form.input.focus.type("Checkout");
  h.part.startForm({ member: h.part.members[1] }, cx);
  assert.equal(h.part.form.id, "mia");
  assert.ok(texts(h.draw()).includes("Save or cancel your changes to Mia first."));
  h.part.escape(cx);
  assert.equal(h.part.form.input.focus.value(), "Checkout");
  assert.ok(h.part.busy);
  h.part.escape(cx);
  assert.equal(h.part.form, null);
});

test("wrong names are refused in words before anything is sent", async () => {
  const h = host([mia]);
  await h.open();
  await h.click("team-add");
  for (const [name, text] of [["", "Give your teammate a name."], ["mia", "mia is already on this team. Choose another name."],
    ["x".repeat(25), "Keep the name to 24 characters or fewer."], ["Kit", "Choose a role, or write your own."]]) {
    h.part.form.input.name.type(name);
    assert.ok(texts(await h.click("team-save")).includes(text), text);
  }
  assert.deepEqual(h.writes(), []);
});

test("the menu moves, turns off, duplicates and removes after one question", async () => {
  const h = host([mia, sam, member("kit")]);
  await h.open();
  const pick = (id, label) => h.pick("team-menu-" + id, label);
  await pick("mia", "Move down");
  await pick("sam", "Move down");
  await pick("kit", "Move up");
  await pick("mia", "Stop giving work");
  assert.deepEqual(h.writes().map(call => call.slice(0, 4)), [["move", "mia", "--before", "kit"], ["move", "sam", "--last", "--json"],
    ["move", "kit", "--before", "sam"], ["set", "mia", "--active", "no"]]);
  await pick("mia", "Duplicate");
  assert.equal(h.part.form.input.name.value(), "Mia 2");
  h.part.escape(cx);
  await pick("sam", "Remove…");
  assert.ok(texts(h.draw()).includes("Remove Sam from the team? Tickets keep the name."));
  await h.click("team-remove");
  assert.deepEqual(h.writes().at(-1), ["rm", "sam", "--json"]);
  assert.equal(h.part.form, null);
});

test("agents Settings does not allow are named with the reason and cannot be added", async () => {
  const h = host([mia]);
  await h.open();
  const root = await h.click("team-card-mia");
  assert.ok(texts(root).includes("Same as Settings (Codex by default)."));
  await h.click("team-facts-settings");
  assert.equal(h.settings, "agents");
  await h.click("team-engine");
  const refused = h.item("team-engine", "Claude Code");
  assert.ok(texts(refused).includes("Not allowed") && !refused.calls.on_click);
  assert.equal(refused.calls.tooltip[0], "Allow it in Settings → Agents");
  h.item("team-engine", "Codex").calls.on_click[0]({}, cx);
  h.draw();
  assert.deepEqual(h.pickers.at(-2), { model: true, effort: true }); // an older director-dev says no "supports"
  h.rules.engines[0].supports = { model: false, effort: false, account: true };
  assert.ok(texts(h.draw()).includes("Uses its own model."));
  h.rules.engines[0].allowed = false;
  assert.ok(texts(h.draw()).includes("Codex is not allowed in Settings → Agents."));
  h.rules.engines[0].installed = false;
  assert.ok(texts(h.draw()).includes("Codex is not installed."));
});

test("a picture that cannot be used says why and keeps the one in place", async () => {
  const h = host([mia]);
  await h.open();
  await h.click("team-card-mia");
  h.pictureError = "Choose a PNG, JPEG or WebP picture.";
  h.part.useImage(["/tmp/notes.txt"], cx);
  await settle();
  assert.ok(texts(h.draw()).includes(h.pictureError));
  assert.equal(h.part.form.avatar, null);
  h.pictureError = null;
  h.part.useImage(["/tmp/mia.png"], cx);
  await settle();
  assert.equal(h.part.form.avatar.preview, "data/director/team-drafts/x1.png");
  await h.click("team-save");
  assert.deepEqual(h.writes(), [["set", "mia", "--avatar=image:/app/data/director/team-drafts/x1.png", "--json", "--if-revision", "1"]]);
});

test("import offers other projects, skips names already used and says so", async () => {
  const h = host([mia]);
  assert.equal(byId(await h.open(), "team-import"), undefined);
  const other = host([mia]);
  other.teams = [{ root: "/work/acme-docs", name: "acme-docs", members: 2 }];
  other.sources["/work/acme-docs"] = { members: [member("mia", { name: "Mia" }), member("kit", { name: "Kit" })] };
  await other.open();
  const root = await other.click("team-import");
  assert.ok(texts(root).includes("Already here"));
  other.skipped = [{ id: "kit", name: "Kit", reason: "A team holds at most 24 teammates." }];
  await other.click("team-import-go");
  assert.deepEqual(other.writes(), [["import", "--from", "/work/acme-docs", "--json", "kit"]]);
  assert.ok(texts(other.draw()).includes("Not imported: Kit (A team holds at most 24 teammates)."));
});

test("Back waits for an import on its way, like Esc", async () => {
  const h = host([mia]);
  h.teams = [{ root: "/work/acme-docs", name: "acme-docs", members: 1 }];
  h.sources["/work/acme-docs"] = { members: [member("kit", { name: "Kit" })] };
  await h.open();
  await h.click("team-import");
  const { exec } = h;
  let answer;
  h.exec = (command, argv) => argv.includes("import") ? new Promise(resolve => { answer = () => resolve(exec(command, argv)); }) : exec(command, argv);
  byId(h.draw(), "team-import-go").calls.on_click[0]({}, cx);
  await Promise.resolve();
  byId(h.draw(), "view-back").calls.on_click[0]({}, cx);
  assert.ok(h.part.importing, "still on the import");
  answer();
  await settle();
  assert.equal(h.part.importing, null);
});

test("an import with nobody to choose says why", async () => {
  const h = host([mia]);
  await h.open();
  h.part.startImport({ notify() {} });
  let root = h.draw();
  assert.ok(texts(root).includes("No teammate to import"));
  assert.equal(byId(root, "team-import-go"), undefined);
  h.teams = [{ root: "/work/acme-docs", name: "acme-docs", members: 1 }];
  h.sources["/work/acme-docs"] = { members: [member("mia", { name: "Mia" })] };
  await h.part.loadOthers({ notify() {} });
  h.part.leave({ notify() {} });
  root = await h.click("team-import");
  assert.ok(texts(root).includes("Everyone in acme-docs is already here."));
});

test("a ticket keeps the name of a removed teammate and shows an unknown id as it is", async () => {
  const h = host();
  h.files[h.teamPath("/work/acme-shop")] = JSON.stringify({ members: [mia], retired: [{ id: "noa", name: "Noa" }] });
  await h.readTeam("/work/acme-shop");
  assert.equal(h.teammate("/work/acme-shop", "mia").name, "Mia");
  assert.equal(h.teammate("/work/acme-shop", "noa").name, "Noa");
  assert.equal(h.teammate("/work/acme-shop", "from-a-clone").name, "from-a-clone");
  assert.equal(h.teammate("/work/acme-shop", undefined), null);
  h.files[h.teamPath("/work/acme-shop")] = "{ half";
  assert.equal((await h.readTeam("/work/acme-shop")).members.length, 1);
});

test("a ticket is saved with its teammate only when that changed", () => {
  const saveArgs = Function(moduleSource("tickets") + "\nreturn saveArgs")();
  assert.ok(JSON.stringify(saveArgs("/work/acme-shop", "T-1", { member: "mia" })).includes("--member=mia"));
  assert.ok(JSON.stringify(saveArgs("/work/acme-shop", "T-1", { member: "" })).includes("--member=none"));
  assert.ok(!JSON.stringify(saveArgs("/work/acme-shop", "T-1", { title: "x" })).includes("--member"));
});

test("a picture that is late or gone never leaves an empty circle", async () => {
  const file = "a".repeat(64) + ".png", kept = "b".repeat(64) + ".png";
  const h = host([member("zoe", { name: "Zoe Blue", avatar: { kind: "image", file } }),
    member("sam", { name: "Sam", avatar: { kind: "image", file: kept } })]);
  // Reading a picture as text fails when it exists and gives null when it does not.
  h.files = { get ["/app/data/director/team/images/" + kept]() { throw new Error("not UTF-8"); } };
  await h.open();
  const [zoe, sam] = h.part.members, drawn = who => texts(h.avatar(h.t, who, 36));
  assert.deepEqual([drawn(zoe), drawn(sam)], [["ZB"], []]);
  const preset = id => ({ name: "Zoe Blue", avatar: { kind: "preset", id, color: "#D4568C" } });
  assert.deepEqual([drawn(preset("frog")), drawn(preset("gone"))], [["Z"], ["ZB"]]);
});

test("a narrow page drops the agents of a row and puts the properties under the texts", async () => {
  const h = host([mia]);
  await h.open();
  for (const [width, wide] of [[1000, true], [500, false]]) {
    h.part.width = width;
    assert.equal(Boolean(byId(h.draw(), "team-runs-mia")), wide);
    h.part.startForm({ member: mia }, cx);
    const root = h.draw();
    assert.equal(Boolean(byId(root, "team-side")), wide);
    assert.ok(byId(root, "team-active"));
    assert.equal(Boolean(byId(byId(root, "team-form"), "team-active")), !wide);
    h.part.leave(cx);
  }
});

test("every control of the page has a name, a tab stop and a focus handle", async () => {
  const h = host([mia, sam]);
  h.teams = [{ root: "/work/acme-docs", name: "acme-docs", members: 2 }];
  const check = async (h, where) => {
    h.draw(); // the handles of new controls are made after a draw
    await settle();
    const found = walk(h.draw()).filter(node => node?.calls?.tab_index?.[0] === 0);
    assert.ok(found.length > 3, where);
    for (const node of found) assert.ok((node.calls.accessibility_label?.[0] || texts(node).length) && node.calls.track_focus?.[0] && node.calls.role?.[0], `${where}: ${node.calls.id?.[0]}`);
  };
  await h.open();
  await check(h, "list");
  h.part.startForm({ member: h.part.members[0] }, cx);
  await check(h, "page");
  h.part.leave(cx);
  const empty = host();
  await empty.open();
  await check(empty, "empty");
});

test("a second change to the same field needs its own warning", async () => {
  const h = host([mia]);
  await h.open();
  await h.click("team-card-mia");
  h.part.form.input.role.type("Writer");
  for (const role of ["Security", "Support"]) {
    h.file.members = [{ ...mia, role }];
    h.file.revision++;
    await h.click("team-save");
    assert.equal(h.file.members[0].role, role);
    assert.ok(h.part.form.conflicts.has("role"));
  }
  await h.click("team-save");
  assert.equal(h.file.members[0].role, "Writer");
});

for (const fresh of [false, true]) test(`typing while saving a ${fresh ? "new" : "known"} teammate keeps the form open`, async () => {
  const h = host(fresh ? [] : [mia]);
  await h.open();
  await h.click(fresh ? "team-add" : "team-card-mia");
  if (fresh) h.part.form.input.name.type("Mia");
  h.part.form.input.role.type("Writer");
  h.part.form.input.focus.type("Tests ");
  h.part.form.input.instructions.type("Check at a narrow width. ");
  byId(h.draw(), "team-save").calls.on_click[0]({}, cx);
  await Promise.resolve();
  h.part.form.input.role.type("Writer and reviewer");
  h.part.form.input.focus.type("Tests and review");
  h.part.form.input.instructions.type("Check at a narrow width. Then in light mode.");
  await settle();
  assert.equal(h.file.members[0].role, "Writer");
  assert.equal(h.part.form?.input.role.value(), "Writer and reviewer");
  assert.equal(h.part.form.conflicts.size, 0);
  await h.click("team-save");
  assert.deepEqual(h.file.members.map(m => m.role), ["Writer and reviewer"]);
  assert.equal(h.file.members[0].instructions, "Check at a narrow width. Then in light mode.");
});

for (const [state, words] of [["starting", "Starting"], ["error", "Error"], ["quota", "Quota reached"], ["disconnected", "Disconnected"]])
  test(`the row and tip show the live state ${state}`, async () => {
    const h = host([mia]);
    await h.open();
    const root = h.draw({ work: () => [{ state, slug: "search" }] });
    const row = byId(root, "team-now-mia"), label = words + " · search";
    assert.ok(texts(row).includes(label));
    assert.equal(row.calls.tooltip[0], label);
    if (state !== "starting") assert.equal(h.doing(mia, { state }).state, "blocked");
  });

test("a teammate being written comes back after the page closes, also when the file changed since", async () => {
  const h = host([mia]);
  const again = async () => { h.part.close(); h.part = new h.TeamPart(h.file.root, h.owner, {}); await h.open(); };
  await h.open();
  await h.click("team-add");
  h.part.form.input.name.type("Ada");
  h.part.form.input.instructions.type("Reproduce first");
  await again();
  assert.deepEqual(h.leftMembers().map(([key]) => key), ["/work/acme-shop\nnew"], "Update asks about it");
  let root = await h.click("team-add");
  assert.deepEqual(["name", "instructions"].map(key => h.part.form.input[key].value()), ["Ada", "Reproduce first"]);
  assert.ok(texts(root).includes("These are the changes you did not save. Save or cancel them."));
  h.part.leave(cx);
  await h.click("team-card-mia");
  h.part.form.input.role.type("Writer");
  h.part.close();
  h.file.members = [{ ...mia, role: "Security", focus: "Tests" }];
  h.file.revision++;
  h.part = new h.TeamPart(h.file.root, h.owner, {});
  await h.open();
  await h.click("team-card-mia");
  assert.deepEqual(["role", "focus"].map(key => h.part.form.input[key].value()), ["Writer", "Tests"]);
  assert.ok(h.part.form.conflicts.has("role"));
  h.part.leave(cx);
  await again();
  await h.click("team-add");
  assert.equal(h.part.form.input.name.value(), "", "Cancel throws it away");
});

test("a teammate saved while the page closes does not come back as a draft", async () => {
  const h = host();
  await h.open();
  await h.click("team-add");
  h.part.form.input.name.type("Ada");
  h.part.form.input.role.type("Tester");
  byId(h.draw(), "team-save").calls.on_click[0]({}, cx);
  await Promise.resolve(); // the command has started
  h.part.close();
  await settle();
  assert.deepEqual(h.file.members.map(m => m.name), ["Ada"]);
  h.part = new h.TeamPart(h.file.root, h.owner, {});
  await h.open();
  await h.click("team-add");
  assert.equal(h.part.form.input.name.value(), "");
});

// What scrolls, the handle of its view, and the controls that Tab reaches, in order: each one is in its own child of what scrolls, or shares it with the one before.
const follows = (area, scroll, ids) => {
  const found = ids.map(id => area.kids.findIndex(row => byId(row, id))), went = [];
  scroll.scroll_to_item = i => went.push(i);
  assert.ok(found.every((row, i) => row >= (found[i - 1] ?? 0)), `${ids}: ${found}`);
  for (const row of found) area.kids[row].calls.on_key_up[0]({ key: "tab" }, cx);
  assert.deepEqual(went, found);
  return new Set(found).size;
};

test("Tab brings each control of the Team pages into view: its row is a direct child of what scrolls", async () => {
  const h = host([mia, sam]);
  await h.open();
  assert.equal(follows(byId(h.draw(), "team-scroll"), h.part.scroll, ["team-lead-menu", "team-menu-mia", "team-menu-sam"]), 3);
  h.part.startForm({ member: mia }, cx);
  const texts = ["team-name", "team-focus", "team-instructions"], choices = ["team-engine", "team-facts-settings", "team-active", "team-reusable"];
  h.part.width = 1000;
  let root = h.draw();
  assert.equal(follows(byId(root, "team-form"), h.part.form.scroll, texts), 3);
  assert.equal(follows(byId(root, "team-side"), h.part.form.sideScroll, choices), 4);
  h.part.width = 500;
  root = h.draw();
  assert.equal(follows(byId(root, "team-form"), h.part.form.scroll, [...texts, ...choices]), 7, "a narrow page has them under the texts");
});

test("Tab brings each choice of an empty team, and each teammate to import, into view", async () => {
  const h = host([]);
  h.teams = [{ root: "/work/acme-docs", members: 2 }];
  h.sources["/work/acme-docs"] = { members: [member("kit", { name: "Kit" }), member("noa", { name: "Noa" })] };
  await h.open();
  const area = byId(h.draw(), "team-scroll"), ready = walk(area).map(node => node?.calls?.id?.[0]).filter(id => /^team-ready-.*-row$/.test(id));
  assert.ok(ready.length > 1);
  assert.equal(follows(area, h.part.scroll, ready), ready.length);
  const root = await h.click("team-import");
  assert.equal(follows(byId(root, "team-import-list"), h.part.importScroll, ["team-pick-kit", "team-pick-noa"]), 2);
});
