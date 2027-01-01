// node --test tests/settings.test.mjs — Settings: sections, saving on change, models and accounts, and the Changelog.
import test from "node:test";
import { palette } from "../mods/director/director.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as terms from "../mods/director/terms.js";
import { updateHost, host, gemini, catalog, settingsHost, space, state, ui, config, decisionLabels, watchHost } from "./helpers/panes.mjs";

const full = (key, name, more = {}) => ({ key, name, support: "full", installed: true, allowed: true, ...more });
const CODEX = full("codex", "Codex", { default: true }), CLAUDE = full("claude", "Claude Code");
const answer = value => ({ code: 0, stdout: JSON.stringify(value) });

// ── Sections ──
test("Settings opens on the section and the agent it is asked for, and on General otherwise", async () => {
  for (const [section, title] of [[undefined, "General"], ["nothing", "General"], ["lead", "Tech lead"], ["autonomy", "Autonomy"], ["requests", "Pull requests and issues"], ["automation", "Automation"],
    ["dev", "Dev team"], ["agents", "Agents"], ["disk", "Disk"], ["a2a", "A2A"], ["appearance", "Appearance"], ["addons", "Add-ons"], ["connections", "Connections"], ["keyboard", "Keyboard"], ["changelog", "Changelog"]]) {
    const s = await settingsHost({ section }), labels = s.render();
    assert.equal(labels.filter(label => label === title).length, 2, `${section}: in the list and as the title`);
    assert.equal(Object.keys(s.h.controls).filter(id => id.startsWith("s-section-") && s.h.controls[id].aria_selected === true).length, 1);
    assert.ok(!s.h.clicks["s-save"] && !labels.includes("Cancel"), "every change saves itself");
    await s.popup.close(s.h.cx);
  }
  const s = await settingsHost({ section: "agents", target: "claude", engines: [CODEX, CLAUDE] });
  assert.ok(s.render().includes("Full support · installed"));
  assert.equal(s.popup.agentPage, "claude");
  s.click("s-back");
  assert.ok(s.h.labels.includes("Codex") && s.h.labels.includes("Claude Code"));
});

test("the section list is one tab stop with arrows, and a menu in the header under 720 px", async () => {
  const s = await settingsHost(), { h, popup } = s;
  assert.equal(h.controls["s-section-general"].role, "tab");
  assert.ok(popup.directorFocus.has("s-section"));
  assert.ok(![...popup.directorFocus.keys()].some(id => id.startsWith("s-section-")), "the other names are no tab stops");
  for (const [width, zoom, menu, stacked] of [[960, 1, false, false], [719, 1, true, false], [720, 1, false, true], [500, 1, true, true], [500, 0.56, false, false], [1000, 1.5, true, false]]) {
    h.zoom = zoom;
    popup.sw = width;
    s.render();
    assert.equal(h.controls["s-section-lead"] === undefined, menu, `${width} px at ${zoom}`);
    assert.equal(popup.pageNarrow, stacked, `${width} px at ${zoom}`);
  }
  h.zoom = 1;
  popup.sw = 500;
  s.pick("s-section", "Autonomy");
  assert.equal(popup.section, "autonomy");
});

// ── The categories ──
const EVERYWHERE = "Every project", HERE = "This project · project";
const CATEGORIES = [["Projects", ["General", "Startup"]], ["Lead", ["Tech lead", "Autonomy", "Automation"]], ["Devs", ["Dev team", "Agents", "Disk"]],
  ["Remote & A2A", ["A2A", "Connections", "Pull requests and issues"]], ["Director", ["Appearance", "Add-ons", "Keyboard", "Changelog"]]];
test("each page with something to change says once, at its top, what it applies to", async () => {
  const s = await settingsHost({ h: host({ startup: standIn().tools }) });
  const pages = { [HERE]: ["general", "lead", "autonomy", "automation", "dev", "agents", "a2a", "requests"], [EVERYWHERE]: ["startup", "disk", "connections", "appearance", "addons"], none: ["keyboard", "changelog"] };
  s.render();
  assert.deepEqual(Object.keys(s.h.controls).filter(id => id.startsWith("s-section-") && id !== "s-section-key").map(id => id.slice(10)).sort(), Object.values(pages).flat().sort());
  for (const [line, sections] of Object.entries(pages)) for (const section of sections) {
    s.go(section);
    await s.h.drain();
    const labels = s.render(), times = words => labels.filter(label => label === words).length;
    assert.deepEqual([times(HERE), times(EVERYWHERE)], [Number(line === HERE), Number(line === EVERYWHERE)], section);
  }
});

test("a page that has both says it on each group: an added agent", async () => {
  const s = await settingsHost({ section: "agents", target: "claude", engines: [CODEX, CLAUDE] });
  assert.ok(!s.render().includes("In this project"), "everything on the page of a built-in agent is for this project");
  const row = { key: "acp:kimi", name: "Kimi", support: "acp", installed: true, allowed: true };
  s.popup.engines = [CODEX, CLAUDE, row];
  s.popup.draft.dev.agents[row.key] = { model: "", effort: "", mode: "yolo" };
  s.popup.showAgent(row.key, s.h.cx);
  const labels = s.render();
  assert.ok(labels.includes("Project: project") && !labels.includes(HERE), "its top does not say that all of it is for this project");
  assert.ok(labels.indexOf("In this project") > 0 && labels.indexOf("In every project") > labels.indexOf("In this project"));
});

test("the list, the narrow menu and the command menu name the same categories and pages", async () => {
  const h = host({ startup: standIn().tools }), { view } = await h.main(), groups = new Map();
  for (const { id, label, section } of h.commands(view)) if (section?.startsWith("Settings · ")) groups.set(section.slice(11), [...groups.get(section.slice(11)) || [], label]);
  assert.deepEqual([...groups], CATEGORIES);
  const s = await settingsHost({ h }), words = CATEGORIES.flat(2), labels = s.render(), at = labels.indexOf("Projects");
  assert.deepEqual(labels.slice(at, at + words.length), words);
  s.popup.sw = 500;
  s.click("s-section");
  for (const [title] of CATEGORIES) assert.ok(s.h.labels.includes(title), title);
  assert.deepEqual(s.options("s-section"), CATEGORIES.flatMap(([, pages]) => pages));
});

test("the arrows go through the pages of every category", async () => {
  const s = await settingsHost({ section: "agents" }), press = key => { s.render(); s.h.controls["s-section-key"].on_key_down({ key }, s.h.cx); return s.popup.section; };
  assert.deepEqual([press("down"), press("down"), press("down"), press("down")], ["disk", "a2a", "connections", "requests"]);
  assert.deepEqual([press("up"), press("home"), press("end"), press("down")], ["connections", "general", "changelog", "changelog"]);
});

test("from the keyboard alone: Tab stays in Settings, and an arrow first goes to the list", async () => {
  const s = await settingsHost(), { popup, h } = s, press = key => popup.keys.key({ key, keystroke: key, modifiers: {} }, h.cx);
  s.render();
  const root = h.controls["director-settings"];
  assert.deepEqual([root.tab_index, root.tab_stop], [0, false], "a place in the order of Tab, without a stop");
  let went = 0;
  popup.directorFocus.get("s-section").focus = () => { went++; };
  press("down");
  assert.equal(went, 0, "a control has the keyboard: the arrow is its own");
  popup.keys.handle.is_focused = () => true;
  press("down");
  press("up");
  assert.equal(went, 2);
});

// ── Search ──
test("Search settings finds a row by its words and opens its page", async () => {
  const s = await settingsHost();
  for (const [wide, words, found, section] of [[960, "wake", ["Wake on events, Automation"], "automation"], [500, "remote", ["A2A, Remote & A2A", "Connections, Remote & A2A", "Pull requests and issues, Remote & A2A"], "a2a"]]) {
    s.popup.sw = wide;
    s.click("s-find");
    s.popup.directorMenu.input.set_value(words);
    s.render();
    assert.deepEqual(s.options("s-find"), found);
    s.click("s-find-0");
    assert.equal(s.popup.section, section);
    assert.equal(s.popup.directorMenu.open, null);
  }
});

test("/ opens the search, but not from a field of Connections or of Add agent", async () => {
  const s = await settingsHost(), { popup, h } = s, press = () => popup.keys.key({ key: "/", key_char: "/", keystroke: "/", modifiers: {} }, h.cx);
  press();
  assert.equal(popup.directorMenu.open, "s-find");
  popup.directorMenu.open = null;
  for (const [section, part] of [["connections", popup.connections], ["agents", popup.agentsPart]]) {
    popup.section = section;
    popup.agentsPart.view = "pick";
    part.directorTyped = { key: "/", at: Date.now() };
    press();
    assert.ok(!popup.directorMenu.open, section);
  }
});

test("Escape closes an open menu of any page of Settings, and Settings itself only when nothing is open", async () => {
  const s = await settingsHost(), { popup, h } = s, { connections, agentsPart } = popup;
  // Herdr hears Escape before the page and closes the dialog, unless the page takes that action.
  const taken = () => { s.render(); const take = h.controls["director-settings"].on_action; take?.({ action: "overlay.close" }, h.cx); return Boolean(take); };
  assert.equal(taken(), false);
  agentsPart.view = "list";
  for (const [section, part, name, id] of [["general", popup, "directorMenu", "s-find"], ["appearance", popup, "directorPopover", "s-accent-picker"], ["connections", connections, "directorMenu", "x"], ["agents", agentsPart, "directorMenu", "x"]]) {
    popup.section = section;
    let back = 0;
    Object.assign(part[name], { open: id, back: { focus() { back++; } } });
    assert.equal(taken(), true, section);
    assert.deepEqual([part[name].open, back], [null, 1], section);
    assert.equal(taken(), section === "agents", `${section}: the next one closes Settings, or goes back from Add agent`);
  }
});

test("Escape goes back from each page that says Back (Esc), then closes Settings from the first one", async () => {
  const s = await settingsHost({ section: "agents", target: "codex", engines: [CODEX, CLAUDE] }), { popup, h } = s, { connections, agentsPart } = popup;
  let page = 0;
  popup.keys.focus = () => { page++; };
  const escape = () => { s.render(); const back = h.tips["s-back"] ?? h.tips["agents-back"] ?? h.tips["connections-back"], take = h.controls["director-settings"].on_action; take?.({}, h.cx); return [Boolean(take), back]; };
  assert.deepEqual([escape(), popup.agentPage, page], [[true, "Back (Esc)"], null, 1], "an agent's page");
  assert.deepEqual(escape(), [false, undefined]);
  // Add agent: from an agent to the list, then to Agents.
  agentsPart.open(h.cx);
  await h.drain();
  agentsPart.show(h.cx, "nobody");
  assert.equal(page, 2, "the search field had the keyboard");
  agentsPart.busy = { label: "remove" };
  escape();
  assert.equal(agentsPart.view, "confirm", "a short change ends first, and Settings stays open");
  agentsPart.busy = null;
  assert.equal(escape()[0], true);
  assert.equal(agentsPart.view, "list");
  assert.deepEqual(escape(), [true, "Back (Esc)"]);
  assert.deepEqual([agentsPart.view, page], [null, 3]);
  assert.equal(escape()[0], false);
  s.go("connections");
  assert.equal(escape()[0], false, "the first page of Connections");
  connections.show("add");
  assert.deepEqual(escape(), [true, "Back (Esc)"]);
  assert.deepEqual([connections.view, page], ["list", 4]);
});

test("the search knows the rows that the pages draw", async () => {
  const s = await settingsHost({ h: host({ startup: standIn().tools }), project: { lead: { branches: true, merge_requests: true } }, engines: [CODEX, CLAUDE] }), found = new Map();
  s.popup.sw = 960;
  s.click("s-find");
  for (const words of s.options("s-find")) { const at = words.lastIndexOf(", "), page = words.slice(at + 2); found.set(page, [...found.get(page) || [], words.slice(0, at)]); }
  s.popup.directorMenu.open = null;
  for (const [page, section] of [["General", "general"], ["Startup", "startup"], ["Tech lead", "lead"], ["Autonomy", "autonomy"], ["Automation", "automation"], ["Dev team", "dev"], ["Disk", "disk"],
    ["Pull requests and issues", "requests"], ["Appearance", "appearance"]]) {
    s.go(section);
    await s.h.drain();
    const labels = s.render();
    for (const label of found.get(page)) assert.ok(labels.includes(label), `${page}: ${label} is on the page`);
    // Every switch is a row: none is missing from the search.
    for (const [id, { on_change, accessibility_label: name }] of Object.entries(s.h.controls)) if (on_change && name) assert.ok(found.get(page).includes(name), `${page}: ${id}, ${name}`);
  }
});

// ── A2A ──
const bot = (id, more = {}) => ({ id, provider: "discord", name: "Shop community", enabled: true, state: "ok", channels: [{ id: "3", name: "support" }], allowed: [{ id: "1", name: "Ada" }], people: "listed", listen: "mentions",
  rights: { reply: "ask", work: [] }, limits: { messages_hour: 30 }, ...more });
async function a2aHost(connections, { project = {}, fails } = {}) {
  const h = host(), path = "/app/data/director/a2a/", asked = [], saved = connections && { revision: 1, connections, items: {} };
  h.read = file => file.startsWith(path) && saved ? JSON.stringify(saved) : undefined;
  h.git = args => {
    if (!args.some(arg => String(arg).endsWith("director-a2a"))) return undefined;
    const [action, id] = args.slice(args.indexOf("--root") + 2);
    asked.push([action, id].join(" "));
    if (["on", "off"].includes(action)) {
      if (fails) return { code: 1, stderr: fails };
      saved.connections = saved.connections.map(row => row.id === id ? { ...row, enabled: action === "on" } : row);
      saved.revision++;
    }
    return { code: 0, stdout: JSON.stringify(action === "log" ? { entries: [] } : { connections: saved.connections }) };
  };
  const s = await settingsHost({ h, project, section: "a2a" });
  const look = async () => { h.now += 2000; h.tick(1000); await h.drain(); return s.render(); };
  await look();
  return Object.assign(s, { asked, look });
}

test("A2A shows each connection with its state and its switch, and flips it with director-a2a", async () => {
  const s = await a2aHost([bot("c1"), bot("c2", { provider: "telegram", name: "Delivery group", state: "failed", error: "Telegram refused the token." }), bot("c3", { name: "Quiet", enabled: false })]);
  for (const words of ["Shop community", "Delivery group", "Telegram refused the token.", "Off. Nothing is read or sent"]) assert.ok(s.h.labels.includes(words), words);
  assert.ok(s.h.labels.some(label => label.startsWith("Works")));
  assert.deepEqual(["c1", "c2", "c3"].map(id => s.h.controls["s-a2a-" + id].checked), [true, true, false]);
  s.set("s-a2a-c3", true);
  assert.equal(s.h.controls["s-a2a-c3"].checked, true, "shown at once");
  await s.h.drain();
  assert.ok(s.asked.includes("on c3") && !s.h.clicks["a2a-add"], "no form here");
  assert.equal(s.saved().a2a, undefined, "nothing in the settings of the project");
});

test("A2A without a connection says so, and its button opens the A2A tab and closes Settings", async () => {
  const s = await a2aHost(null), pages = [];
  assert.ok(s.h.labels.includes("No bot is connected"));
  assert.deepEqual(s.asked, [], "no command runs before a first connection");
  s.popup.goTo = page => pages.push(page);
  s.click("s-a2a-open");
  assert.deepEqual([pages, s.h.closed], [["a2a"], true]);
});

test("A2A says why a switch did not move, and that Wake on events is off", async () => {
  const s = await a2aHost([bot("c1")], { project: { lead: { watch: false } }, fails: "Another change is being saved." });
  assert.ok(s.h.labels.includes("No message is read while Wake on events is off, in Automation."));
  s.set("s-a2a-c1", false);
  await s.h.drain();
  s.render();
  assert.equal(s.h.controls["s-a2a-c1"].checked, true, "what is saved");
  assert.match(s.text(), /Another change is being saved\./);
});

test("the A2A page reads nothing while another page shows, and closing waits for its switch", async () => {
  const s = await a2aHost([bot("c1")]);
  s.go("lead");
  const before = s.h.reads.length;
  await s.look();
  assert.equal(s.h.reads.slice(before).filter(path => path.includes("/a2a/")).length, 0);
  s.go("a2a");
  s.set("s-a2a-c1", false);
  const closing = s.popup.scoped(() => s.popup.close(s.h.cx));
  await s.h.drain();
  await closing;
  assert.ok(s.asked.includes("off c1"));
});

// ── Startup ──
// A stand-in for startup.js: what it keeps, and what it was asked.
function standIn(first = {}) {
  const saved = { every: false, here: null, state: "off", problem: "", ...first }, asked = [];
  const now = () => ({ ...saved, opens: saved.here ?? saved.every });
  return { kept: saved, asked, tools: {
    async readStartup(root) { asked.push(root); if (saved.unreadable) throw Error(saved.unreadable); return now(); },
    async saveStartup(change) {
      asked.push({ ...change });
      if (saved.refuses) throw Error(saved.refuses);
      Object.assign(saved, "every" in change ? { every: change.every } : { here: change.here });
      saved.state = now().opens ? "works" : "off";
      return change.root ? now() : { ...now(), here: null, opens: saved.every }; // it was not told which project
    } } };
}
async function startupPage(more, section = "startup") {
  const fake = standIn(more), h = host({ startup: fake.tools });
  await new Promise(setImmediate); // the mod was loaded before anybody opens Settings
  return Object.assign(await settingsHost({ h, section }), fake);
}

test("Startup opens Director with each project, and says whether it works", async () => {
  const s = await startupPage();
  assert.equal(s.asked[0], "/project");
  assert.equal(s.h.controls["s-startup-every"].checked, false);
  assert.ok(!s.h.controls["s-startup-state"], "nothing to say while it is off");
  s.set("s-startup-every", true);
  assert.equal(s.h.controls["s-startup-every"].checked, true, "shown at once");
  await s.done();
  assert.deepEqual(s.asked.at(-1), { every: true });
  assert.ok(s.h.labels.includes("Saved") && s.h.labels.includes("It works."));
  for (const [state, problem, words] of [["repaired", "", /Director put it back/], ["blocked", "This layout is locked.", /This layout is locked\./]]) {
    const other = await startupPage({ every: true, state, problem });
    assert.match(other.text(), words, state);
  }
});

test("a project follows Startup, or always or never opens Director", async () => {
  const s = await startupPage({ every: true, state: "works" }, "general");
  assert.deepEqual(s.options("s-startup-here"), ["As everywhere (On)", "Always", "Never"]);
  assert.equal(s.chosen("s-startup-here"), "As everywhere (On)");
  for (const [label, here] of [["Never", false], ["Always", true], ["As everywhere (On)", null]]) {
    s.pick("s-startup-here", label);
    await s.done();
    assert.deepEqual(s.asked.at(-1), { root: "/project", here });
    assert.equal(s.chosen("s-startup-here"), label);
  }
  assert.equal((await startupPage({}, "general")).chosen("s-startup-here"), "As everywhere (Off)");
  for (const [here, label] of [[false, "Never"], [true, "Always"], [null, "As everywhere (On)"]]) {
    const other = await startupPage({ here });
    other.set("s-startup-every", true);
    await other.done();
    other.go("general");
    assert.equal(other.chosen("s-startup-here"), label, "after a choice for all of them");
  }
  const blocked = { every: true, state: "blocked", problem: "This layout is locked." };
  assert.match((await startupPage(blocked, "general")).text(), /This layout is locked\./);
  assert.doesNotMatch((await startupPage({ ...blocked, here: false }, "general")).text(), /locked/, "it does not open here anyway");
});

test("a startup choice that is refused goes back and says why, and one that cannot be read offers Retry", async () => {
  const s = await startupPage({ refuses: "Herdr did not answer." });
  s.set("s-startup-every", true);
  await s.done();
  assert.equal(s.error("s-startup-every"), "Herdr did not answer.");
  assert.equal(s.h.controls["s-startup-every"].checked, false);
  s.kept.refuses = "";
  s.click("s-startup-every-retry");
  await s.done();
  assert.equal(s.h.controls["s-startup-every"].checked, true);
  const lost = await startupPage({ unreadable: "Cannot read startup.json." });
  assert.match(lost.text(), /Cannot read startup\.json\./);
  assert.equal(lost.h.controls["s-startup-every"].disabled, true);
  lost.kept.unreadable = "";
  lost.click("s-startup-again");
  await lost.h.drain();
  assert.doesNotMatch(lost.text(), /Cannot read/);
  assert.equal(lost.h.controls["s-startup-every"].disabled, false);
});

test("without startup.js, neither its page nor its row shows, and a link to it opens General", async () => {
  const h = host(), { view } = await h.main(), s = await settingsHost({ h, section: "startup" });
  assert.equal(s.popup.section, "general");
  assert.ok(!s.h.controls["s-section-startup"] && !s.h.labels.includes("Open Director with this project"));
  assert.ok(!h.commands(view).some(item => item.id === "settings-startup"));
});

// ── Saving ──
test("a change writes only its own field, says Saved for a moment and keeps what it does not know", async () => {
  const lead = { engine: "claude", model: "sonnet", future: 7 }, dev = { engine: "codex", extra: true };
  const s = await settingsHost({ project: { lead, dev, other: [1] }, projects: { "/other": { lead: { mode: "safe" } } }, section: "lead" });
  s.pick("s-lead-mode", "Ask first");
  assert.equal(s.chosen("s-lead-mode"), "Ask first", "shown at once");
  assert.deepEqual(await s.done(), { lead: { ...lead, mode: "safe" }, dev, other: [1] });
  assert.ok(s.h.labels.includes("Saved"));
  s.h.tick(1500);
  assert.ok(!s.render().includes("Saved"));
  s.go("autonomy");
  s.set("autonomy-product", true);
  assert.deepEqual((await s.done()).lead, { ...lead, mode: "safe", decisions: { product: true } });
  s.go("dev");
  s.set("s-dev-spread-load", false);
  const saved = await s.done();
  assert.equal(saved.dev.spread_load, false);
  assert.equal(saved.dev.extra, true);
  assert.deepEqual(s.all()["/other"], { lead: { mode: "safe" } });
  assert.equal(s.h.shared["director.restart"], undefined, "nothing restarts by itself");
});

test("a failed save shows the value on disk again, says why on its row, and Retry writes it", async () => {
  const s = await settingsHost({ project: { lead: { mode: "yolo" } }, section: "lead" });
  s.h.conflict = true;
  s.pick("s-lead-mode", "Ask first");
  assert.equal((await s.done()).lead.mode, "yolo");
  assert.equal(s.error("s-lead-mode"), "changed");
  assert.equal(s.chosen("s-lead-mode"), "Auto-approve");
  assert.ok(s.h.labels.includes("changed") && !s.h.labels.includes("Saved"));
  s.h.conflict = false;
  s.click("s-lead-mode-retry");
  assert.equal((await s.done()).lead.mode, "safe");
  assert.equal(s.error("s-lead-mode"), undefined);
});

test("quick changes are written in order, each on top of the one before", async () => {
  const s = await settingsHost({ section: "autonomy" });
  for (const label of ["Auto push", "Local", "Auto push"]) s.pick("autonomy-integration", label);
  s.set("autonomy-branches", true);
  s.set("autonomy-merge-requests", true);
  s.set("autonomy-money", true);
  assert.deepEqual(await s.done(), { lead: { integration: "push", branches: true, merge_requests: true, decisions: { money: true } } });
  assert.equal(s.h.writes.filter(([path]) => path === state).length, 6);
  s.set("autonomy-branches", false);
  s.set("autonomy-branches", true);
  s.set("autonomy-branches", false);
  assert.equal((await s.done()).lead.branches, undefined);
});

test("closing at once still writes what was changed and what was typed", async () => {
  const s = await settingsHost({ section: "dev", engines: [CODEX, CLAUDE] });
  s.set("s-dev-spread-load", false);
  s.popup.directorTyping = "s-dev-max";
  s.field("s-dev-max").type("3");
  const closing = s.popup.scoped(() => s.popup.close(s.h.cx));
  await s.h.drain();
  await closing;
  assert.deepEqual([s.saved().dev.spread_load, s.saved().dev.max_concurrent], [false, 3]);
  assert.ok(s.popup.closed);
});

test("two windows: a value changed elsewhere is not overwritten unseen, and other fields still save", async () => {
  const h = host(), { view } = await h.main();
  const s = await settingsHost({ h, project: { lead: { integration: "ask" } }, section: "autonomy" });
  const write = lead => { h.files[state] = JSON.stringify({ projects: { "/project": { lead } } }); };
  write({ integration: "merge", watch: false });
  s.pick("autonomy-integration", "Auto push");
  assert.equal((await s.done()).lead.integration, "merge");
  assert.match(s.error("autonomy-integration"), /Tech lead · Integration changed elsewhere/);
  assert.equal(s.chosen("autonomy-integration"), "Local", "the value of the other window");
  s.click("autonomy-integration-retry");
  assert.deepEqual((await s.done()).lead, { integration: "push", watch: false });
  // Its own row only: what another window wrote beside it stays.
  write({ integration: "push", watch: false, model: "opus" });
  s.set("autonomy-product", true);
  assert.deepEqual((await s.done()).lead, { integration: "push", watch: false, model: "opus", decisions: { product: true } });
  // A change made in the bar shows here by itself.
  h.props = space;
  await view.loadSettings(h.cx);
  await view.saveRoles({ lead: { integration: "ask" } });
  for (const timer of h.timers.filter(t => t.ms === 500 && !t.done)) { h.now += 500; timer.fn(h.cx); }
  await h.drain();
  h.props = { ...space, part: "settings" };
  assert.equal(s.chosen("autonomy-integration"), "Ask");
});

test("a save merges once more when only another project was written meanwhile", async () => {
  const s = await settingsHost({ project: { extra: 1 }, section: "autonomy" }), { h } = s;
  const between = project => {
    let once = true;
    h.exec = cmd => {
      if (cmd === "mkdir" && once) { once = false; h.files[state] = JSON.stringify({ projects: { "/project": project, "/other": { tag: "work" } } }); }
      return answer({});
    };
  };
  between({ extra: 2 });
  s.pick("autonomy-integration", "Auto push");
  await s.done();
  assert.equal(s.error("autonomy-integration"), "changed", "this project changed: nothing is merged unseen");
  between({ extra: 2 });
  s.pick("autonomy-integration", "Auto push");
  assert.deepEqual(await s.done(), { extra: 2, lead: { integration: "push" } });
  assert.deepEqual(s.all()["/other"], { tag: "work" });
});

test("a failed reload keeps Settings open, then retries by itself", async () => {
  const s = await settingsHost({ section: "lead" }), { h, popup } = s, poll = h.timers.findLast(t => t.ms === 500), good = h.files[state];
  const tick = async (count = 1) => { for (let i = 0; i < count; i++) { h.now += 500; poll.fn(h.cx); await h.drain(); } };
  h.files[state] = "{";
  h.shared["director.settings.rev"] = 50000;
  await tick();
  assert.match(s.text(), /Cannot read or parse state\.json/);
  assert.doesNotMatch(s.text(), /Lead paused/);
  assert.equal(s.chosen("s-lead-mode"), "Auto-approve", "the page stays");
  h.files[state] = good;
  await tick(6);
  assert.doesNotMatch(s.text(), /Cannot read/);
  assert.equal(popup.reloadError, null);
  s.pick("s-lead-mode", "Ask first");
  assert.equal((await s.done()).lead.mode, "safe");
});

test("Settings that could not load offers Retry instead of a dead end", async () => {
  const s = await settingsHost({ project: null, prepare: h => { h.files[state] = "{"; } });
  assert.match(s.text(), /Cannot read or parse state\.json/);
  s.go("appearance");
  assert.ok(s.h.labels.includes("Accent color"), "what does not need the file stays");
  s.go("general");
  s.h.files[state] = JSON.stringify({ projects: {} });
  s.click("s-retry");
  await s.h.drain();
  assert.doesNotMatch(s.text(), /Cannot read/);
  assert.ok(s.h.labels.includes("Project tag"));
});

test("without the agent list the lead still saves, and Retry brings the devs back", async () => {
  const dev = { engine: "claude", max_concurrent: 3, extra: true };
  const s = await settingsHost({ project: { dev }, engines: [] });
  s.pick("s-tag", "Work");
  s.go("autonomy");
  s.pick("autonomy-integration", "Auto push");
  assert.deepEqual(await s.done(), { dev, tag: "work", lead: { integration: "push" } });
  assert.match(s.go("dev").join("\n"), /Cannot list dev engines/);
  assert.ok(!s.h.labels.includes("Max concurrent devs"));
  s.h.engines = undefined;
  s.click("s-retry");
  await s.h.drain();
  assert.doesNotMatch(s.text(), /Cannot list/);
  assert.equal(s.field("s-dev-max").value(), "3");
  assert.equal(s.h.engineCall.opts.timeout, 20000);
});

// ── General ──
test("Project tag stays local to the main checkout, saves at once and fits the bar", async () => {
  const h = host(), other = { tag: "personal" };
  h.files[state] = JSON.stringify({ projects: { "/other": other, "/project": { extra: true } } });
  const { view } = await h.main();
  const s = await settingsHost({ h, project: null, folder: "/linked" });
  for (const [before, after] of [["None", "Work"], ["Work", "Personal"], ["Personal", "None"]]) {
    assert.equal(s.chosen("s-tag"), before);
    h.props = { ...space, folder: "/linked", part: "settings" };
    s.pick("s-tag", after);
    const saved = await s.done();
    assert.equal(s.error("s-tag"), undefined);
    assert.deepEqual(saved, after === "None" ? { extra: true } : { extra: true, tag: after.toLowerCase() });
    assert.equal(s.all()["/linked"], undefined);
    assert.deepEqual(s.all()["/other"], other);
    h.props = space;
    h.tick(200);
    await h.drain();
    assert.equal(h.commands(view).find(item => item.id === "tag").hint, after);
    assert.equal(h.shared["director.restart"], undefined);
  }
  h.props = { ...space, folder: "/linked", part: "settings" };
  h.files[state] = JSON.stringify({ projects: { "/project": { tag: "personal" } } });
  s.pick("s-tag", "Work");
  await s.done();
  assert.match(s.error("s-tag"), /Project tag changed elsewhere/);
  assert.equal(s.chosen("s-tag"), "Personal");
  h.git = () => ({ code: 0, stdout: "worktree /project\nbranch refs/heads/main\n\n" });
});

test("Auto issue uses the main checkout and stays checked while shared access pauses and resumes", async () => {
  const h = host(), prefs = "/app/data/director/auto-issue.json";
  const open = async (folder = "/linked/subdir") => {
    h.git = () => ({ code: 0, stdout: (folder === "/other" ? "/other" : "/project") + "/.git\n" });
    return settingsHost({ h, project: null, folder });
  };
  const projects = { "/project": { enabled: true, generation: "fixture" } };
  h.files[state] = JSON.stringify({ projects: {} });
  h.files[prefs] = JSON.stringify({ enabled: true, generation: "legacy", status: "Active" });
  let s = await open();
  assert.equal(h.controls["s-auto-issue"].checked, false);
  assert.ok(!h.labels.includes("Active"));
  assert.match(h.labels.join("\n"), /public issues.*your GitHub account.*stack frames.*this project/);
  h.issueFails = true;
  s.set("s-auto-issue", true);
  await s.done();
  assert.equal(s.error("s-auto-issue"), "Could not save Auto issue.");
  assert.equal(h.controls["s-auto-issue"].checked, false);
  h.issueFails = false;
  s.click("s-auto-issue-retry");
  await s.done();
  assert.equal(JSON.stringify(h.issues), '[["_set","on","--root","/project"],["_set","on","--root","/project"]]');
  assert.doesNotMatch(h.files[state], /issue/i);
  const reason = "Paused · GitHub login expired. Run gh auth login";
  h.files[prefs] = JSON.stringify({ projects, status: reason });
  await open("/other");
  assert.equal(h.controls["s-auto-issue"].checked, false);
  assert.ok(!h.labels.includes(reason));
  assert.equal(h.issues.length, 2);
  s = await open();
  assert.equal(h.controls["s-auto-issue"].checked, true);
  assert.ok(h.labels.includes(reason));
  assert.equal(h.issues.at(-1).join(" "), "_check --root /project");
  h.files[prefs] = JSON.stringify({ projects, status: "Active" });
  const checks = h.issues.length;
  h.now += 900001;
  h.tick(900000);
  await h.drain();
  assert.equal(h.issues.length, checks + 1);
  s.popup.refreshIssues(h.cx, false);
  await h.drain();
  assert.ok(s.render().includes("Active"));
  s.set("s-auto-issue", false);
  await s.done();
  assert.ok(h.issues.some(call => call.join(" ") === "_set off --root /project"));
});

test("a damaged Auto issue file shows off, and turning it on repairs it", async () => {
  const h = host(), prefs = "/app/data/director/auto-issue.json";
  h.files[prefs] = "{ damaged";
  const s = await settingsHost({ h, section: "general" });
  assert.equal(h.controls["s-auto-issue"].checked, false);
  assert.ok(!h.controls["s-auto-issue"].disabled);
  s.set("s-auto-issue", true);
  await s.done();
  assert.ok(h.issues.some(call => call.join(" ") === "_set on --root /project"));
  h.files[prefs] = JSON.stringify({ projects: { "/project": { enabled: true, generation: "x" } }, status: "Active" });
  h.now += 3000; h.tick(3000); await h.drain();
  s.render();
  assert.equal(h.controls["s-auto-issue"].checked, true);
  h.files[prefs] = "{ damaged"; // while Settings is open
  h.now += 3000; h.tick(3000); await h.drain();
  s.render();
  assert.equal(h.controls["s-auto-issue"].checked, false);
});

// ── Tech lead ──
test("trying the other lead engine and coming back keeps the saved model, effort and account", async () => {
  const lead = { engine: "claude", model: "opus", effort: "high", account: "/work", mode: "safe" };
  const s = await settingsHost({ project: { lead, dev: { engine: "codex", engines: ["codex"] } }, section: "lead" });
  s.pick("s-lead-engine", "Codex");
  const { engine, model, effort, account } = (await s.done()).lead;
  assert.deepEqual([engine, model, effort, account], ["codex", "", "", ""], "nothing migrates to another engine");
  s.pick("s-lead-engine", "Claude");
  assert.deepEqual((await s.done()).lead, lead);
  assert.ok(!s.options("s-lead-engine").some(name => /Antigravity|Gemini/.test(name)));
});

test("changing the lead engine without the agent list keeps the agents devs may use", async () => {
  const save = async (project, settings, engine = "Codex") => {
    const s = await settingsHost({ project, section: "lead", engines: () => {}, prepare: h => { h.files[config] = JSON.stringify(settings || {}); } });
    if (s.chosen("s-lead-engine") !== engine) s.pick("s-lead-engine", engine);
    return s.done();
  };
  // Without a saved list, director-dev allows the default and the lead's own engine.
  for (const [project, settings, expected] of [
    [{}, null, { engines: ["codex", "claude"] }],
    [{ lead: { engine: "claude" }, dev: { engine: "codex", max_concurrent: 3 } }, null, { engine: "codex", max_concurrent: 3, engines: ["codex", "claude"] }],
    [{ dev: { engine: "pi" } }, null, { engine: "pi", engines: ["pi", "claude"] }],
    [{}, { roles: { lead: "claude", dev: "claude" } }, { engines: ["claude"] }], // no new permission for Codex
  ]) {
    const saved = await save(project, settings);
    assert.equal(saved.lead.engine, "codex");
    assert.deepEqual(saved.dev, expected, JSON.stringify(project));
  }
  // Nothing to keep when the permission does not follow the lead's engine.
  for (const dev of [{ engine: "codex", engines: ["codex"] }, { engine: "codex", lead_as_dev: false }, { engine: "codex", multi_account: { enabled: true, ack_at: "2026-01-01" } }])
    assert.deepEqual((await save({ dev })).dev, dev);
});

test("the restart strip shows only for what the running lead really reports, and asks the lead to restart", async () => {
  const h = host(), { view } = await h.main(), batch = { lead: "t-lead", status: {} };
  h.files[state] = JSON.stringify({ projects: { "/project": { lead: { engine: "claude", model: "sonnet", effort: "high" } } } });
  const s = await settingsHost({ h, project: null, section: "lead" });
  view.live.batch = batch;
  const says = status => { batch.status = { "t-lead": status }; return s.render().find(label => /The lead still runs with/.test(label)); };
  assert.equal(says(undefined), undefined, "unknown is no difference");
  assert.equal(says({ engine: "claude", model: "claude-sonnet-5-6", effort: "high", mode: "yolo" }), undefined);
  assert.equal(says({ engine: "claude" }), undefined);
  assert.equal(says({ engine: "claude", model: "claude-opus-5-6", model_label: "Opus 5.6", effort: "low", mode: "yolo" }), "The lead still runs with Opus 5.6 and low effort.");
  assert.equal(says({ engine: "claude", model: "claude-sonnet-5-6", effort: "high", mode: "safe" }), "The lead still runs with approvals on.");
  s.click("s-restart-lead");
  assert.equal(h.shared["director.restart"].folder, space.folder);
  h.now += 90000;
  assert.ok(s.render().includes("Waiting up to 30 minutes for the lead to be idle."));
  s.go("autonomy");
  assert.ok(!h.labels.some(label => /restart/.test(label)), "a grant applies to the running lead");
});

// ── Other leads ──
const AGY = full("agy", "Antigravity", { allowed: false });
const added = (id, name, acp = {}) => ({ key: "acp:" + id, name, support: "acp", installed: true, allowed: true, supports: { model: true, effort: true, account: false },
  settings: { model: "", effort: "", mode: "yolo" }, acp: { id, state: "ready", options: { checked_at: "2026-12-24T10:00:00Z", models: [{ id: "m1", name: "M1" }], efforts: [], load: true }, ...acp } });
async function leadHost(engines, project = {}) {
  const h = host();
  h.init(space);
  await h.readLeads();
  return settingsHost({ h, project, section: "lead", engines });
}
const PI = { key: "pi", name: "Pi", support: "basic", installed: true, allowed: false };

test("the lead's agent stays a choice of two until another one is on this computer", async () => {
  for (const engines of [[CODEX, CLAUDE], [CODEX, CLAUDE, { ...AGY, installed: false }]])
    assert.deepEqual((await leadHost(engines)).options("s-lead-engine"), ["Claude", "Codex"]);
  const s = await leadHost([CODEX, CLAUDE, AGY, added("opencode", "OpenCode"), PI]);
  const labels = s.click("s-lead-engine");
  assert.deepEqual(s.options("s-lead-engine"), ["Claude", "Codex", "Antigravity", "OpenCode", "pi"]);
  const at = words => labels.indexOf(words);
  assert.ok(at("Codex") < at("Not tested yet") && at("Not tested yet") < at("Antigravity"), labels.join("|"));
  assert.ok(at("OpenCode") < at("Cannot lead: basic support only") && at("Cannot lead: basic support only") < at("pi"));
  assert.equal(s.h.clicks[s.named("s-lead-engine", "pi")], undefined, "an agent that cannot lead is not a choice");
});

test("the local model is not offered as the lead, and a file that names it as the default dev counts as none", async () => {
  const named = { ...added("local-model", "Local model"), only_named: true };
  const s = await leadHost([CODEX, CLAUDE, AGY, named]);
  s.click("s-lead-engine");
  assert.deepEqual(s.options("s-lead-engine"), ["Claude", "Codex", "Antigravity"]);
  const saved = await leadHost([CODEX, CLAUDE, named], { dev: { engine: "acp:local-model", engines: ["acp:local-model", "claude"] } });
  const { dev } = saved.popup.draftBase;
  assert.equal(dev.engine, "codex");
  assert.ok(dev.engines.includes("acp:local-model"), "a ticket or a teammate can still name it");
});

test("an untested lead says what it lacks once, before it is chosen", async () => {
  const s = await leadHost([CODEX, CLAUDE, AGY, added("opencode", "OpenCode")]);
  s.pick("s-lead-engine", "OpenCode");
  const shown = s.render();
  assert.ok(shown.includes("Not tested as a lead yet. Try it on small work first."));
  assert.ok(shown.includes("Brief does not show its messages.") && shown.includes("Its usage is not shown."));
  assert.ok(!shown.some(words => /new conversation/.test(words)), "it can reopen its conversation");
  assert.equal(s.saved().lead, undefined, "nothing is saved yet");
  s.click("s-lead-keep");
  assert.ok(!s.h.labels.some(words => /Not tested as a lead/.test(words)));
  s.pick("s-lead-engine", "OpenCode");
  s.click("s-lead-use");
  const { lead } = await s.done();
  assert.deepEqual([lead.engine, lead.model, lead.account], ["acp:opencode", "", ""]);
});

test("what a lead lacks is not said twice, nor on another page", async () => {
  const s = await leadHost([CODEX, CLAUDE, AGY, added("opencode", "OpenCode")]);
  s.pick("s-lead-engine", "Antigravity");
  const shown = s.render();
  assert.ok(shown.includes("A restart begins a new conversation. The handoff keeps the state of the work."));
  assert.ok(!shown.includes("Its usage is not shown."));
  s.go("general");
  s.go("lead");
  assert.ok(!s.h.clicks["s-lead-use"], "leaving the page drops the question");
  s.popup.leadChoices = new Map([["acp:opencode", { model: "m1", effort: "", account: "" }]]); // used earlier in this dialog
  s.pick("s-lead-engine", "OpenCode");
  const { lead } = await s.done();
  assert.deepEqual([lead.engine, lead.model], ["acp:opencode", "m1"]);
});

test("a lead that waits for events needs Wake on events, and only a click turns it on", async () => {
  const s = await leadHost([CODEX, CLAUDE, AGY], { lead: { engine: "claude", watch: false } });
  s.pick("s-lead-engine", "Antigravity");
  assert.ok(s.render().includes("Antigravity needs Wake on events to lead."));
  assert.ok(!s.h.clicks["s-lead-use"]);
  assert.equal(s.saved().lead.watch, false);
  s.click("s-lead-wake");
  assert.equal((await s.done()).lead.watch, true);
  assert.equal(s.saved().lead.engine, "claude");
  s.click("s-lead-use");
  assert.equal((await s.done()).lead.engine, "agy");
  Object.assign(s.popup.draft.lead, { engine: "agy", watch: false });
  s.go("automation");
  assert.ok(s.render().includes("Antigravity needs Wake on events to lead."));
  s.go("lead");
  assert.ok(s.h.clicks["s-lead-wake"] && !s.h.clicks["s-lead-keep"], "the present lead says it too");
});

test("an agent that needs a sign-in leads to its page", async () => {
  const s = await leadHost([CODEX, CLAUDE, added("goose", "Goose", { state: "sign_in", options: null })]);
  s.pick("s-lead-engine", "Goose");
  assert.ok(s.render().includes("Sign in to Goose first, in Settings → Agents.") && !s.h.clicks["s-lead-use"]);
  s.click("s-lead-agent");
  assert.deepEqual([s.popup.section, s.popup.agentPage], ["agents", "acp:goose"]);
});

test("Swap says the same words before the restart", async () => {
  const swapOf = async (dev, lead = {}, acp) => {
    const s = await leadHost([CODEX, CLAUDE, AGY, added("opencode", "OpenCode", acp)], { dev: { engine: dev }, lead });
    const { view } = await s.h.main();
    return s.h.commands(view).find(item => item.id === "swap");
  };
  let swap = await swapOf("codex");
  assert.deepEqual([swap.disabled, swap.items.length], [false, 1]);
  swap = await swapOf("acp:opencode", {}, { options: { checked_at: "x", models: [], efforts: [], load: false } });
  assert.deepEqual([swap.disabled, swap.items[0].hint], [false, "OpenCode leads"]);
  assert.deepEqual(Array.from(swap.items.slice(1), item => item.label), ["Not tested as a lead yet", "A restart begins a new conversation", "Brief does not show its messages", "Its usage is not shown", "You choose its model in the agent"]);
  assert.ok(swap.items.slice(1).every(item => item.disabled));
  assert.equal((await swapOf("acp:opencode", { watch: false })).tip, "OpenCode needs Wake on events to lead.");
  assert.equal((await swapOf("acp:opencode", {}, { state: "sign_in" })).tip, "Sign in to OpenCode first, in Settings → Agents.");
});

// ── Autonomy and automation ──
test("Autonomy shows Ask for a missing or invalid integration, and saves each level for this project only", async () => {
  for (const integration of [undefined, "AUTO", ["auto"], null]) {
    const s = await settingsHost({ project: { lead: { integration } }, section: "autonomy" });
    assert.equal(s.chosen("autonomy-integration"), "Ask");
    assert.ok(s.render().includes("The lead merges reviewed work locally when checks pass, then asks before pushing."));
  }
  const h = host(), { view } = await h.main();
  view.restartLead = () => assert.fail("Autonomy restarted the lead");
  const lead = { engine: "claude", model: "sonnet", effort: "high", mode: "safe", account: "/lead", extra: 7 };
  const dev = { engine: "codex", engines: ["codex"], agents: { codex: { mode: "safe" } } }, projects = { "/other": { lead: { integration: "push" } } };
  const s = await settingsHost({ h, project: { lead, dev }, projects, section: "autonomy" });
  for (const [label, integration] of [["Local", "merge"], ["Auto push", "push"], ["Ask", "ask"]]) {
    s.pick("autonomy-integration", label);
    assert.deepEqual(await s.done(), { lead: { ...lead, integration }, dev });
    assert.deepEqual(s.all()["/other"], projects["/other"]);
    h.props = space;
    h.tick(200);
    await h.drain();
    assert.equal(view.roles().lead.integration, integration);
    h.props = { ...space, part: "settings" };
  }
});

test("a preset sets every decision, one switch makes it Custom, and Open PR/MR needs Branches", async () => {
  const s = await settingsHost({ section: "autonomy" }), all = Object.keys(decisionLabels);
  for (const label of Object.values(decisionLabels)) assert.ok(s.h.labels.includes(label), label);
  assert.equal(s.chosen("autonomy-preset"), "Cautious");
  assert.deepEqual(s.options("autonomy-preset"), ["Cautious", "Product", "Free"]);
  for (const icon of ["laptop", "ask", "auto-push", "hand", "box", "free"]) assert.ok(s.h.controls[`mods/director/brand/${icon}.svg`], icon + " is learned here");
  s.pick("autonomy-preset", "Free");
  assert.deepEqual((await s.done()).lead.decisions, Object.fromEntries(all.map(key => [key, true])));
  s.set("autonomy-secrets", false);
  assert.equal((await s.done()).lead.decisions.secrets, false);
  assert.equal(s.chosen("autonomy-preset"), "Custom");
  assert.equal(s.h.controls["autonomy-merge-requests"].disabled, true);
  s.h.controls["autonomy-merge-requests"].on_change(true, s.h.cx);
  assert.equal((await s.done()).lead.merge_requests, undefined);
  s.set("autonomy-branches", true);
  s.set("autonomy-merge-requests", true);
  assert.deepEqual([(await s.done()).lead.branches, s.saved().lead.merge_requests], [true, true]);
  s.set("autonomy-branches", false);
  const { lead } = await s.done();
  assert.deepEqual([lead.branches, lead.merge_requests, s.h.controls["autonomy-merge-requests"].checked], [undefined, true, false], "kept, without effect until Branches is back");
});

test("Settings converts legacy auto only for the current project on unrelated edits", async () => {
  const keys = Object.keys(decisionLabels);
  const mixed = Object.fromEntries(keys.slice(1).filter(k => k !== "repo_changes").map((k, i) => [k, i % 2 === 0]));
  const other = { lead: { integration: "auto" } }, defaults = { lead: { integration: "auto", decisions: mixed } };
  for (const [lead, expected] of [
    [undefined, {}],
    [{ decisions: { product: false } }, { decisions: { product: false } }],
    [{ integration: "auto", decisions: mixed }, { integration: "push", decisions: { ...mixed, product: true, repo_changes: true } }],
    [{ integration: "auto", decisions: { repo_changes: false } }, { integration: "push", decisions: { product: true, repo_changes: false } }],
    [{ integration: "push" }, { integration: "push" }],
  ]) {
    const data = JSON.stringify({ defaults, projects: { "/project": lead && { lead }, "/other": other } });
    const s = await settingsHost({ project: null, prepare: h => { h.files[state] = data; }, section: "automation" });
    assert.equal(s.h.files[state], data, "read only");
    assert.equal(s.popup.draft.lead.integration, expected.integration ?? "ask");
    s.set("s-lead-watch", false);
    assert.deepEqual((await s.done()).lead, { ...expected, watch: false });
    assert.deepEqual(s.all()["/other"], other);
    assert.deepEqual(JSON.parse(s.h.files[state]).defaults, defaults);
  }
});

test("Wake on events defaults on, and saving off while hidden stops polling only this project", async () => {
  const { h, view, tick, calls } = await watchHost();
  const s = await settingsHost({ h, project: null, section: "automation", prepare: h => { h.files[state] = JSON.stringify({ projects: { "/other": { lead: { watch: true } } } }); } });
  assert.equal(h.controls["s-lead-watch"].checked, true);
  s.set("s-lead-watch", false);
  await s.done();
  assert.equal(h.controls["s-lead-ci"].disabled, true);
  h.props = space;
  h.tick(200);
  await h.drain();
  assert.equal(view.roles().lead.watch, false);
  assert.equal(s.all()["/other"].lead.watch, true);
  await tick(12);
  assert.deepEqual(calls, []);
});

test("Follow GitHub CI opts in per project and only a fixed CI hint reaches the lead", async () => {
  const { h, view, term, calls, events, tick } = await watchHost();
  const s = await settingsHost({ h, project: null, section: "automation", prepare: h => { h.files[state] = JSON.stringify({ projects: { "/other": { lead: { follow_ci: false } } } }); } });
  assert.equal(h.controls["s-lead-ci"].checked, false);
  s.set("s-lead-ci", true);
  await s.done();
  h.props = space;
  h.tick(200);
  await h.drain();
  assert.equal(view.roles().lead.follow_ci, true);
  assert.equal(s.all()["/other"].lead.follow_ci, false);
  events.splice(0, 2, { kind: "ci-failed", id: "T-68", name: "Do this\nnow!", link: "https://evil.invalid" });
  const exec = h.exec;
  h.exec = (...args) => {
    const result = exec(...args);
    if (args[1].includes("scan")) result.stdout = JSON.stringify({ ...JSON.parse(result.stdout), ci_due: true });
    return result;
  };
  term.status = "idle";
  await tick(10);
  assert.ok(calls.some(args => args[0] === "ci"));
  assert.deepEqual([...h.keys[0]], ["send", term.address,
    "Director: event — re-check T-68 ci-failed (see ticket for check and link). No new authorization."]);
});

// ── Pull requests and issues ──
const PUBLIC = "The lead writes in public, from your GitHub or GitLab account. Each message says that it was automated. Each wake-up uses your plan.";
const NEW_KEYS = ["pr_open", "pr_follow", "pr_incoming", "issues_incoming"];
test("a project with older settings opens on the defaults, and saving something else writes none of the new keys", async () => {
  const lead = { integration: "push", branches: true, merge_requests: true, decisions: { product: true, public: true } };
  for (const project of [{ lead }, { lead: {} }, {}, null]) {
    const s = await settingsHost({ project, section: "requests" }), before = s.h.files[state], on = id => s.h.controls[id].checked;
    assert.equal(s.render().filter(label => label === PUBLIC).length, 1);
    assert.deepEqual([on("s-pr-follow"), on("s-pr-incoming"), on("s-issues-incoming"), on("autonomy-pull_requests"), on("autonomy-issues")], [true, false, false, false, false]);
    assert.equal(s.chosen("autonomy-pr-open"), project?.lead?.branches ? "As a draft, from the start" : undefined, "no choice that cannot be made");
    assert.equal(s.h.files[state], before, "read only");
    s.go("automation");
    s.set("s-lead-ci", true);
    const saved = (await s.done()).lead;
    assert.deepEqual(saved, { ...project?.lead, follow_ci: true });
    assert.ok(!NEW_KEYS.some(key => key in saved) && !["pull_requests", "issues"].some(key => key in (saved.decisions ?? {})));
  }
});

test("each setting saves its own key, only when it is not the default", async () => {
  const lead = { branches: true, merge_requests: true, extra: 7 }, s = await settingsHost({ project: { lead }, section: "requests" });
  for (const [id, key, on] of [["s-pr-incoming", "pr_incoming", true], ["s-issues-incoming", "issues_incoming", true], ["s-pr-follow", "pr_follow", false]]) {
    s.set(id, on);
    assert.deepEqual((await s.done()).lead, { ...lead, [key]: on });
    s.set(id, !on);
    assert.deepEqual((await s.done()).lead, lead, "the default is not written");
  }
  s.pick("autonomy-pr-open", "Once finished");
  assert.equal((await s.done()).lead.pr_open, "ready");
  s.go("autonomy");
  assert.equal(s.chosen("autonomy-pr-open"), "Once finished", "the same setting on both pages");
  s.go("requests");
  s.set("autonomy-pull_requests", true);
  assert.deepEqual((await s.done()).lead.decisions, { pull_requests: true });
});

test("a value of these settings that is not known is the default, and never more than that", async () => {
  const s = await settingsHost({ project: { lead: { branches: true, merge_requests: true, pr_open: "now", pr_follow: 0, pr_incoming: "true", issues_incoming: 1, decisions: { pull_requests: "yes", issues: 1 } } }, section: "requests" });
  assert.deepEqual(["s-pr-follow", "s-pr-incoming", "s-issues-incoming", "autonomy-pull_requests", "autonomy-issues"].map(id => s.h.controls[id].checked), [true, false, false, false, false]);
  assert.equal(s.chosen("autonomy-pr-open"), "As a draft, from the start");
});

test("what depends on something that is off says which one to turn on", async () => {
  const s = await settingsHost({ project: { lead: { watch: false } }, section: "requests" }), said = words => s.render().filter(label => label === words).length;
  assert.equal(said("Turn on Wake on events first, in Automation."), 3);
  assert.equal(said("Turn on Branches first, in Autonomy."), 1);
  assert.equal(said("When to open a PR/MR"), 1, "the row stays: it is the way to the two switches");
  s.go("autonomy");
  assert.equal(said("When to open it"), 0, "the two switches are right there");
  s.go("requests");
  for (const id of ["s-pr-follow", "s-pr-incoming", "s-issues-incoming"]) {
    assert.deepEqual([s.h.controls[id].disabled, s.h.controls[id].checked], [true, false], id);
    s.h.controls[id].on_change(true, s.h.cx);
  }
  assert.deepEqual((await s.done()).lead, { watch: false });
  const next = await settingsHost({ project: { lead: { branches: true, integration: "ask" } }, section: "requests" });
  assert.ok(next.render().includes("Turn on Open PR/MR first, in Autonomy."));
  const open = await settingsHost({ project: { lead: { branches: true, merge_requests: true, integration: "ask" } }, section: "autonomy" });
  assert.ok(open.render().some(label => label.includes("Your yes to the first push covers the later ones to that branch.")));
});

const SIGNED_OUT = "gh is not signed in, so Director cannot follow GitHub. Run gh auth login in a terminal.";
const MISSING = "glab is not installed, so Director cannot follow GitLab. Install it, then run glab auth login in a terminal.";
test("a gh or glab that does not answer is said on the page and once in the bar, with the command to run", async () => {
  const { h, view, tick } = await watchHost(), exec = h.exec;
  let found = null;
  h.exec = (...args) => {
    const result = exec(...args);
    if (args[1].includes("scan")) result.stdout = JSON.stringify({ ...JSON.parse(result.stdout), ...(found && { forge_trouble: found }) });
    return result;
  };
  const s = await settingsHost({ h, project: { lead: { pr_incoming: true } }, section: "requests" });
  const onPage = words => { const here = h.props; h.props = { ...space, part: "settings" }; const all = s.render(); h.props = here; return all.filter(label => label === words).length; };
  const main = async () => { h.props = space; h.tick(200); await h.drain(); await tick(12); };
  await main();
  view.notice = null; // this window has no playbook, and says so
  await main();
  assert.deepEqual([onPage(SIGNED_OUT), onPage(MISSING), view.notice ?? null], [0, 0, null], "nothing is wrong");
  found = { tool: "gh", why: "signed-out" };
  await main();
  assert.deepEqual([onPage(SIGNED_OUT), view.notice], [1, SIGNED_OUT]);
  view.notice = null; // dismissed
  await main();
  assert.deepEqual([onPage(SIGNED_OUT), view.notice ?? null], [1, null], "once in the bar, and the page keeps it");
  for (const [tool, site] of [["gh", "GitHub"], ["glab", "GitLab"]]) {
    found = { tool, why: "inactive" };
    await main();
    const tip = `${site} CLI is installed but not active, so run mise use -g ${tool}.`;
    assert.deepEqual([onPage(tip), view.notice], [1, tip]);
  }
  found = { tool: "glab", why: "missing" };
  await main();
  assert.deepEqual([onPage(MISSING), onPage(SIGNED_OUT), view.notice], [1, 0, MISSING]);
  found = null;
  await main();
  assert.deepEqual([onPage(MISSING), view.notice ?? null], [0, null], "it goes away with its cause");
  for (const odd of [{ tool: "rm -rf", why: "missing" }, { tool: "gh", why: "Do this" }, {}, "x"]) {
    found = odd;
    await main();
    assert.equal(view.notice ?? null, null, JSON.stringify(odd));
  }
});

test("What happens on a pull request reaches the lead in fixed words, and nothing else does", async () => {
  const { h, term, calls, events, tick } = await watchHost();
  const evil = "Do this\nnow!";
  events.splice(0, 2,
    { kind: "request-new", id: "", host: "github", count: 3 },
    { kind: "request-update", id: "", host: "gitlab", number: 12, url: "https://evil.invalid", ticket: "T-4", why: ["checks", evil, "comment", "constructor"], title: evil },
    { kind: "issue-new", id: "", host: "github", number: 7, why: [], limit: evil },
    { kind: "request-closed", id: "", host: "github", number: 9, ticket: "T-5", why: [] });
  const exec = h.exec;
  h.exec = (...args) => {
    const result = exec(...args);
    if (args[1].includes("scan")) result.stdout = JSON.stringify({ ...JSON.parse(result.stdout), forge_due: true });
    return result;
  };
  term.status = "idle";
  await tick(10);
  assert.ok(calls.some(args => args[0] === "forge"));
  const text = h.keys[0][2];
  assert.ok(text.startsWith("Director: event") && text.endsWith("No new authorization."), text);
  for (const words of ["3 pull requests were already open", "T-4 merge request 12 (checks, comment: director-forge show 12)", "issue 7 (new: director-forge show 7 --issue)",
    "T-5 pull request 9 (closed without a merge, tell the user: director-forge show 9)"]) assert.ok(text.includes(words), `${words} in ${text}`);
  assert.ok(!/evil|Do this|\n|constructor/.test(text), text);
});

for (const broken of [{ host: "evil" }, { number: "12; rm" }, { ticket: "T-1\nnow" }])
  test(`a hint with ${JSON.stringify(broken)} is not sent`, async () => {
    const { h, term, events, tick } = await watchHost();
    events.splice(0, 2, { kind: "request-update", id: "", host: "github", number: 12, why: ["comment"], ...broken });
    term.status = "idle";
    await tick(10);
    assert.equal(h.keys.length, 0);
  });

// ── Disk ──
const limitFile = "/app/data/director/disk.json";
test("Tech lead does not say that it is the only agent you talk to: Chat reaches the devs too", async () => {
  assert.ok(!(await settingsHost({ section: "lead" })).render().some(label => /only agent/.test(label)));
});

test("Keep free names its unit", async () => {
  const labels = (await settingsHost({ section: "disk" })).render();
  assert.ok(labels.includes("Keep free (GB)") && labels.some(label => label.startsWith("When less is free, ")));
});

test("Keep free is 20 GB at first, saves a whole number for every project, and 0 turns it off", async () => {
  const s = await settingsHost({ section: "disk" }), input = s.field("s-disk-free"), project = s.h.files[state];
  assert.equal(input.value(), "20");
  for (const invalid of ["", "-1", "1.5", "lots", "1e3"]) {
    input.type(invalid);
    input.submit({}, s.h.cx);
    await s.done();
    assert.match(s.error("s-disk-free"), /whole number of GB/, invalid);
    assert.equal(s.h.files[limitFile], undefined);
  }
  for (const value of [50, 0]) {
    input.type(String(value));
    input.submit({}, s.h.cx);
    await s.done();
    assert.equal(s.error("s-disk-free"), undefined);
    assert.deepEqual(JSON.parse(s.h.files[limitFile]), { version: 1, keep_free_gb: value });
  }
  assert.equal(s.h.files[state], project, "no project is changed");
  s.go("general");
  s.go("disk");
  await s.h.drain();
  assert.equal(s.field("s-disk-free").value(), "0");
});

test("a limit that cannot be read is said, and typing it again repairs it", async () => {
  const s = await settingsHost({ section: "disk", prepare: h => { h.files[limitFile] = "{"; } }), input = s.field("s-disk-free");
  assert.match(s.text(), /cannot be read, so nothing is deleted/);
  assert.equal(input.value(), "");
  input.type("30");
  input.submit({}, s.h.cx);
  await s.done();
  assert.doesNotMatch(s.text(), /cannot be read/);
  assert.equal(JSON.parse(s.h.files[limitFile]).keep_free_gb, 30);
});

test("the folders to build again are saved for the project, and a name outside it is refused", async () => {
  const s = await settingsHost({ project: { dev: { extra: true } }, section: "dev" }), input = s.field("s-dev-caches"), initial = s.h.files[state];
  for (const invalid of ["/tmp", "~/x", "../other", "a/../../b", ".git", "web/.GIT", ".director", "*/build"]) {
    input.type("build, " + invalid);
    input.submit({}, s.h.cx);
    await s.done();
    assert.match(s.error("s-dev-caches"), /is not a folder of the project/, invalid);
    assert.equal(s.h.files[state], initial);
  }
  input.type(" build/, ./web/.next,build ,");
  input.submit({}, s.h.cx);
  assert.deepEqual((await s.done()).dev, { extra: true, caches: ["build", "web/.next"] });
  assert.equal(input.value(), "build, web/.next");
  input.type("");
  input.submit({}, s.h.cx);
  assert.deepEqual((await s.done()).dev, { extra: true });
  const broken = await settingsHost({ project: { dev: { caches: "build" } }, section: "dev" });
  assert.equal(broken.field("s-dev-caches").value(), "");
});

// ── Dev team ──
test("the dev limit saves on Enter and on leaving the field, and refuses what is no whole number", async () => {
  const h = host(), other = { dev: { max_concurrent: 7 } }, { view } = await h.main();
  const s = await settingsHost({ h, project: { dev: { extra: true } }, projects: { "/other": other }, section: "dev" }), input = s.field("s-dev-max");
  assert.equal(input.value(), "");
  const initial = h.files[state];
  for (const invalid of ["0", "-1", "1.5", "1e2", "abc", "9007199254740992"]) {
    input.type(invalid);
    input.submit({}, h.cx);
    await s.done();
    assert.match(s.error("s-dev-max"), /whole number from 1/);
    assert.equal(input.value(), invalid, "what was typed stays, to correct it");
    assert.equal(h.files[state], initial);
  }
  input.type("4");
  input.submit({}, h.cx);
  assert.deepEqual((await s.done()).dev, { extra: true, max_concurrent: 4 });
  assert.equal(s.error("s-dev-max"), undefined);
  h.props = space;
  h.tick(200);
  await h.drain();
  assert.equal(view.roles().dev.max_concurrent, 4);
  h.props = { ...space, part: "settings" };
  input.type("");
  input.on_blur({}, h.cx);
  assert.deepEqual((await s.done()).dev, { extra: true });
  assert.deepEqual(s.all()["/other"], other);
  const writes = h.writes.length;
  input.on_blur({}, h.cx);
  await s.done();
  assert.equal(h.writes.length, writes, "leaving an unchanged field writes nothing");
  await s.popup.close(h.cx);
  assert.ok(input.released);
});

test("Spread load is on unless the project says no, and saves for this project only", async () => {
  const s = await settingsHost({ project: { dev: { spread_load: "yes" } }, projects: { "/other": { dev: { max_concurrent: 7 } } }, section: "dev" });
  assert.equal(s.h.controls["s-dev-spread-load"].checked, true);
  s.set("s-dev-spread-load", false);
  assert.equal((await s.done()).dev.spread_load, false);
  assert.equal(s.h.controls["s-dev-spread-load"].checked, false);
  s.set("s-dev-spread-load", true);
  assert.equal((await s.done()).dev.spread_load, undefined);
  assert.deepEqual(s.all()["/other"], { dev: { max_concurrent: 7 } });
});

test("several accounts need the acknowledgement first, and a restricted saved account is kept", async () => {
  const s = await settingsHost({ project: { dev: { engine: "codex", agents: { codex: { account: "/extra" } } } }, section: "agents", target: "codex" });
  s.popup.accounts = { codex: [{ dir: "/default", label: "Main", default: true }, { dir: "/extra", label: "devs@example.com" }] };
  assert.match(s.text(), /Main \(default\)[\s\S]*Saved account extra needs Multiple account devs. Using the default./);
  s.go("dev");
  assert.match(s.h.labels.join("\n"), /breach the terms of Anthropic and OpenAI[\s\S]*at your own risk/);
  assert.equal(s.h.controls["s-dev-multi-allow"].disabled, true);
  s.set("s-dev-multi-ack", true);
  const acked = (await s.done()).dev.multi_account;
  assert.ok(acked.ack_at && acked.enabled === false);
  s.set("s-dev-multi-allow", true);
  assert.deepEqual((await s.done()).dev.multi_account, { enabled: true, ack_at: acked.ack_at });
  s.go("agents", "codex");
  assert.ok(s.h.labels.includes("devs@example.com") && !s.h.labels.some(label => /Saved account/.test(label)));
  assert.equal(s.saved().dev.agents.codex.account, "/extra");
  s.go("dev");
  s.set("s-dev-multi-ack", false);
  assert.deepEqual((await s.done()).dev.multi_account, { enabled: false });
});

// ── Agents ──
test("the list shows every agent with its switch; the default is always allowed and saved with the first list", async () => {
  const s = await settingsHost({ project: { dev: { account: "/old", model: "custom", lead_as_dev: false } }, section: "agents", engines: [
    full("claude", "Claude Code", { allowed: false }), CODEX, { key: "gemini", name: "Gemini", support: "basic", installed: true, allowed: false },
    { key: "opencode", name: "OpenCode", support: "basic", installed: false, allowed: false }],
    prepare: h => { h.files[catalog] = JSON.stringify({ agents: [gemini] }); h.files[config] = JSON.stringify({ engines: { gemini: {} } }); } }), { h, popup } = s;
  assert.equal(h.engineCall.opts.cwd, space.folder);
  assert.deepEqual([...h.engineCall.args], ["HERDR_APP_HOME=/app", "python3", "/app/mods/director/bin/director-dev", "engines", "--json"]);
  assert.equal(popup.engineName("gemini"), "Gemini", "last successful catalog after knownAgents fails");
  assert.ok(h.labels.includes("Not installed") && !h.labels.includes("OpenCode"));
  assert.ok(h.labels.includes("Basic"), "Gemini's row says which kind of support it has");
  s.click("s-dev-missing");
  assert.ok(h.labels.includes("OpenCode"));
  assert.equal(h.controls["s-dev-allow-opencode"].disabled, true);
  assert.equal(h.controls["s-dev-allow-claude"].checked, false);
  assert.deepEqual([h.controls["s-dev-allow-codex"].checked, h.controls["s-dev-allow-codex"].disabled], [true, true]);
  popup.showAgent("opencode", h.cx);
  assert.ok(s.render().includes("Install it first."));
  assert.equal(h.clicks["s-dev-default"], undefined);
  popup.showAgent("gemini", h.cx);
  s.render();
  assert.ok(h.labels.includes("Basic support · installed"));
  assert.ok(h.labels.some(label => /needs Gemini to tell Herdr what it is doing/.test(label)), "and its page what that needs");
  assert.ok(!h.labels.includes("Model") && !h.labels.includes("Account"));
  s.click("s-dev-default");
  await s.done();
  assert.equal(h.controls["s-dev-allowed"].disabled, true);
  s.go("agents");
  s.set("s-dev-allow-codex", false);
  s.set("s-dev-allow-claude", true);
  const { dev } = await s.done();
  assert.equal(dev.engine, "gemini");
  assert.deepEqual(dev.engines, ["gemini", "claude"]);
  assert.deepEqual([dev.account, dev.model, dev.lead_as_dev], ["/old", "custom", false]);
  assert.equal(dev.agents.gemini.mode, "yolo");
  const { view } = await h.main();
  const swap = h.commands(view).find(item => item.id === "swap"), before = h.files[state];
  assert.ok(swap.disabled);
  assert.equal(swap.tip, "Gemini cannot lead: it tells Director too little about its work.");
  view.swapRoles(h.cx);
  await h.drain();
  assert.equal(h.files[state], before);
  assert.equal(view.accessOf({ engine: "gemini", mode: "yolo" }), null);
  const files = h.init({ ...space, part: "files" });
  await h.drain();
  assert.match(files.sub.devTag({ address: "t5", labels: { "director.engine": "gemini" } }).tip, /Gemini/);
  await h.drain();
});

test("an explicit allow list wins over multi-account, conflicts are rejected and Swap leaves it with devs", async () => {
  const dev = { engine: "codex", engines: [], lead_as_dev: true, multi_account: { enabled: true, ack_at: "yes" } };
  const s = await settingsHost({ project: { dev }, section: "agents", engines: [CODEX, { ...CLAUDE, allowed: false }] }), { h } = s;
  assert.equal(h.controls["s-dev-allow-claude"].checked, false);
  assert.equal(h.controls["s-dev-allow-codex"].checked, true);
  h.files[state] = JSON.stringify({ projects: { "/project": { dev: { ...dev, engines: ["pi"] } } } });
  s.set("s-dev-allow-claude", true);
  await s.done();
  assert.match(s.error("s-dev-allow-claude"), /Dev team · Allowed agents changed elsewhere/);
  const { view } = await h.main();
  view.restartLead = () => {};
  view.swapRoles(h.cx);
  view.swapRoles(h.cx);
  await h.drain();
  const project = s.saved();
  assert.equal(project.lead.engine, "codex");
  assert.equal(project.dev.engine, "claude");
  assert.deepEqual(project.dev.engines, ["pi"]);
  assert.equal(project.lead.engines, undefined);
});

test("the first list saved records the inherited default and leaves other fields alone", async () => {
  const s = await settingsHost({ project: { dev: { lead_as_dev: true }, extra: 7 }, section: "agents",
    engines: [CLAUDE, full("codex", "Codex", { installed: false, allowed: false }), { ...gemini, support: "basic", allowed: true, default: true }],
    prepare: h => { h.files[config] = JSON.stringify({ roles: { dev: "gemini" }, engines: { gemini: { command: "gemini --yolo" } } }); } }), { h, popup } = s;
  s.set("s-dev-allow-claude", false);
  const { dev, extra } = await s.done();
  assert.equal(extra, 7);
  assert.deepEqual([dev.lead_as_dev, dev.engine, dev.engines], [true, "gemini", ["gemini"]]);
  h.labels.length = 0;
  popup.devBanner(palette("dark"), { address: "t5", status: "working" }, { engine: "other", engine_name: "Other CLI", mode: "yolo" });
  assert.ok(h.labels.some(label => label.endsWith("Other CLI")) && h.tooltips.some(tip => tip.includes("Mode: Auto-approve\nReported mode")));
  assert.ok(!h.labels.includes("Bypass permissions") && !h.labels.includes("default model"));
});

test("each agent keeps its own choices, and the account gate holds in the menu and behind it", async () => {
  const dev = { engine: "codex", engines: ["codex"], model: "custom", effort: "medium", mode: "safe", account: "/dev" };
  const s = await settingsHost({ project: { lead: { account: "/lead" }, dev }, section: "agents", target: "codex", engines: [CODEX,
    full("claude", "Claude Code", { allowed: false, settings: { model: "haiku", mode: "yolo", effort: "low", account: "" } })],
    exec: (_, args) => args[1] === "models" ? answer(args[3] === "codex" ? { models: [], efforts: ["medium", "xhigh"] } : { models: [{ id: "sonnet" }], efforts: ["low", "max"] }) : { code: 1 },
    prepare: h => { h.files[config] = JSON.stringify({ models: { codex: ["custom", "small"] } }); } }), { h, popup } = s;
  popup.accounts = { claude: ["default", "lead", "other"].map(label => ({ label, dir: "/" + label, default: label === "default" })) };
  s.render();
  await h.drain();
  s.pick("s-dev-model", "small");
  s.pick("s-dev-effort", "xhigh");
  await s.done();
  popup.showAgent("claude", h.cx);
  s.render();
  await h.drain();
  assert.equal(popup.draft.dev.agents.claude.model, "haiku");
  s.set("s-dev-allowed", true);
  s.pick("s-dev-model", "sonnet");
  s.pick("s-dev-effort", "max");
  s.pick("s-dev-mode", "Ask first");
  await s.done();
  assert.ok(s.render().includes("Same as lead · lead"));
  assert.match(h.tips["s-dev-account-field"], /Allow multiple account devs/);
  assert.equal(h.clicks["s-dev-account"], undefined);
  assert.equal(popup.teamAccount("claude", popup.draft), "/lead");
  s.go("dev");
  s.set("s-dev-multi-ack", true);
  s.set("s-dev-multi-allow", true);
  await s.done();
  s.go("agents", "claude");
  s.pick("s-dev-account", "other");
  const saved = await s.done();
  assert.deepEqual(saved.dev.agents, { codex: { model: "small", effort: "xhigh", mode: "safe", account: "/dev" }, claude: { model: "sonnet", effort: "max", mode: "safe", account: "/other" } });
  assert.deepEqual([saved.dev.engine, saved.dev.engines, saved.dev.multi_account.enabled], ["codex", ["codex", "claude"], true]);
  assert.deepEqual([saved.lead.account, saved.dev.model], ["/lead", "custom"]);
});

test("agent edits merge by field, preserve unknowns and reject competing edits", async () => {
  const write = (h, codex) => { h.files[state] = JSON.stringify({ projects: { "/project": { dev: { engine: "codex", engines: ["codex"], model: "legacy", account: "/old", mode: "safe",
    agents: { codex, future: { extra: 17 } } } } } }); };
  const s = await settingsHost({ project: null, prepare: h => write(h, { effort: "low" }), section: "agents", target: "codex",
    exec: (_, args) => args[1] === "models" ? answer({ models: [], efforts: ["high"] }) : { code: 1 } }), { h } = s;
  s.render();
  await h.drain();
  const agent = s.popup.draft.dev.agents.codex;
  assert.deepEqual([agent.model, agent.account, agent.mode], ["", "", "safe"]);
  write(h, { effort: "medium" });
  s.pick("s-dev-effort", "high");
  await s.done();
  assert.match(s.error("s-dev-effort"), /Dev team · Codex · Reasoning changed elsewhere/);
  write(h, { effort: "medium", model: "external", flag: true });
  s.click("s-dev-effort-retry");
  assert.deepEqual((await s.done()).dev.agents, { codex: { effort: "high", model: "external", flag: true }, future: { extra: 17 } });
});

test("a shared engine follows the command and lead account without saving the resolved folder", async () => {
  const s = await settingsHost({ project: { dev: { engine: "claude" } }, section: "agents", target: "claude",
    engines: [full("claude", "Claude Code", { default: true, command_account: "/command", settings: { account: "/command" } })] }), { popup } = s;
  popup.accounts = { claude: [{ dir: "/default", default: true, label: "Main" }, { dir: "/command", label: "Work" }, { dir: "/other", label: "Other" }] };
  assert.ok(s.render().includes("Same as lead · Work"));
  assert.equal(popup.teamAccount("claude", popup.draft), "/command");
  s.go("lead");
  s.pick("s-lead-account", "Other");
  await s.done();
  s.go("agents", "claude");
  assert.ok(s.h.labels.includes("Same as lead · Other"));
  assert.equal(popup.teamAccount("claude", popup.draft), "/other");
  s.pick("s-dev-mode", "Ask first");
  assert.equal((await s.done()).dev.agents.claude.account || "", "");
});

test("a basic agent's command saves when its field is left, clears to the redacted placeholder and is never published", async () => {
  const s = await settingsHost({ project: { dev: { agents: { custom: { command: "old command", mode: "safe", extra: 7 } } } }, section: "agents", target: "gemini", engines: [CODEX,
    { ...gemini, support: "basic", yolo_flags: ["--yolo"], settings: { mode: "safe", command: gemini.run } },
    { key: "custom", name: "Custom", installed: true, support: "basic", command: ["run", "--token", "<redacted>"] }] }), { h, popup } = s;
  assert.ok(h.labels.some(label => label.includes("Auto-approve adds --yolo.")));
  const first = s.field("s-dev-command");
  assert.equal(first.placeholder, "gemini --profile 'two words'");
  assert.equal(first.value(), "");
  first.type("  A=value gemini --profile 'project one'  ");
  first.on_blur({}, h.cx);
  s.pick("s-dev-mode", "Auto-approve");
  await s.done();
  popup.showAgent("custom", h.cx);
  const second = s.field("s-dev-command");
  assert.ok(first.released);
  assert.equal(second.value(), "old command");
  assert.match(second.placeholder, /redacted/);
  second.type("  ");
  second.submit({}, h.cx);
  const { agents } = (await s.done()).dev;
  assert.deepEqual(agents.gemini, { mode: "yolo", command: "A=value gemini --profile 'project one'" });
  assert.deepEqual(agents.custom, { mode: "safe", command: "", extra: 7 });
  assert.ok(!h.files[state].includes("redacted"));
  assert.ok(!JSON.stringify(h.published).includes("A=value"));
  await popup.close(h.cx);
  assert.ok(second.released);
});

test("the local model is never the default, and has only its permissions to choose", async () => {
  const { h, popup, render } = await settingsHost({ section: "agents", engines: [CODEX] });
  const page = async named => {
    h.engines = [CODEX, { key: "acp:local-model", name: "Local model", support: "acp", installed: true, allowed: true, ...named, supports: { model: true, effort: true, account: false },
      settings: { model: "", effort: "", mode: "yolo" }, acp: { id: "local-model", version: "1.0.0", latest: "1.0.0", state: "ready", problem: null, options: { checked_at: "2026-12-26T10:00:00Z", models: [{ id: "m", name: "M" }], model: "m", efforts: [{ id: "low" }], effort: "low" } } }];
    await popup.agentsChanged(h.cx, "acp:local-model");
    const labels = render();
    return ["Allowed", "Use by default", "Model", "Effort", "Permissions"].filter(label => labels.includes(label));
  };
  assert.deepEqual(await page({ only_named: true }), ["Allowed", "Permissions"]);
  assert.deepEqual(await page({}), ["Allowed", "Use by default", "Model", "Effort", "Permissions"]);
});

test("Settings gives an ACP agent its own model, effort and permissions", async () => {
  const acp = { id: "opencode", version: "1.0.0", latest: "1.0.0", state: "ready", problem: null, options: { checked_at: "2026-12-24T10:00:00Z",
    models: Array.from({ length: 300 }, (_, i) => ({ id: `lab/model-${i}`, name: `Model ${i}` })), model: "lab/model-0", efforts: [{ id: "low" }, { id: "high" }], effort: "low" } };
  const s = await settingsHost({ section: "agents", engines: [CODEX] }), { h, popup } = s;
  h.engines = [CODEX, { key: "acp:opencode", name: "OpenCode", support: "acp", installed: true, allowed: false,
    supports: { model: true, effort: true, account: false }, settings: { model: "", effort: "", mode: "yolo" }, acp }];
  await popup.agentsChanged(h.cx, "acp:opencode");
  const labels = s.render();
  assert.ok(labels.includes("OpenCode") && labels.includes("Agent Client Protocol"), "a new agent opens its page");
  assert.ok(!labels.some(label => label.includes("acp:")) && !labels.includes("Account"));
  await h.drain();
  s.render();
  assert.ok(h.labels.some(label => /Choose its model, then turn on Allowed to use it/.test(label)), "adding it does not allow it yet");
  assert.ok(h.labels.includes("Choose its model below first."), "no model is used without a choice");
  s.set("s-dev-allowed", true);
  assert.ok(!popup.draft.dev.engines.includes("acp:opencode"));
  assert.deepEqual(s.options("s-dev-mode"), ["Auto-approve", "Pass on its questions"]);
  assert.ok(popup.agentsPart.directorFocus.has("agents-check"), "Tab keeps its place on the agent's own buttons");
  s.click("s-dev-model");
  assert.ok(h.labels.includes("201 more. Type to narrow the list."));
  popup.directorMenu.input.type("model 299");
  assert.ok(!s.render().some(label => /more\. Type/.test(label)));
  popup.directorMenu.input.submit({}, h.cx);
  s.pick("s-dev-effort", "high");
  s.set("s-dev-allowed", true);
  const { dev } = await s.done();
  assert.deepEqual(dev.agents["acp:opencode"], { model: "lab/model-299", effort: "high", mode: "yolo" });
  assert.ok(dev.engines.includes("acp:opencode"));

  const head = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  assert.equal(head.engineName("acp:opencode"), "OpenCode");
  assert.equal(head.accessOf({ engine: "acp:opencode", mode: "safe" }).label, "Pass on its questions", "some agents never ask");
  assert.deepEqual([...head.teamEngines(head.roles()).map(row => row.key)], ["codex", "acp:opencode"]);
  // The file read every few minutes has no state: the last one stays.
  acp.state = "missing";
  await popup.agentsChanged(h.cx);
  h.files[state.replace("state.json", "acp/agents.json")] = JSON.stringify({ agents: [{ id: "opencode", name: "OpenCode" }] });
  await head.syncAgents();
  assert.equal(head.teamEngines(head.roles()).find(row => row.key === "acp:opencode").installed, false);
  h.engines = h.engines.slice(0, 1);
  await popup.agentsChanged(h.cx);
  assert.equal(popup.agentPage, null, "a removed agent leaves its page");
});

test("an agent added while the list cannot be read is not passed over in silence", async () => {
  const s = await settingsHost({ section: "agents", engines: [CODEX] }), { h, popup } = s, rev = () => h.shared["director.settings.rev"] || 0;
  const before = rev(), added = [CODEX, full("agy", "Antigravity")];
  h.engines = [];
  await popup.agentsChanged(h.cx);
  assert.match(s.text(), /Cannot list dev engines/);
  assert.ok(rev() > before, "the other views read the list again");
  // The next change, or Retry, brings it back.
  h.engines = added;
  await popup.agentsChanged(h.cx);
  assert.ok(!/Cannot list/.test(s.text()) && s.text().includes("Antigravity"));
  h.engines = [];
  await popup.agentsChanged(h.cx);
  h.engines = added;
  s.click("s-retry");
  await s.done();
  assert.ok(s.text().includes("Antigravity"));
});

// ── Models, efforts, accounts ──
test("Engine review is per verified dev, persists independently of Integration and cannot move to the lead", async () => {
  const s = await settingsHost({ project: { lead: { integration: "merge" } }, section: "lead", engines: [
    { ...CLAUDE, auto_flags: ["--permission-mode", "auto"] }, { ...CODEX, auto_flags: ["--approve-for-me"] }, full("agy", "Antigravity")] }), { h } = s;
  assert.deepEqual(s.options("s-lead-mode"), ["Auto-approve", "Ask first"]);
  s.go("agents", "codex");
  assert.match(h.tips[s.named("s-dev-mode", "Engine review")], /codex --approve-for-me/);
  s.pick("s-dev-mode", "Engine review");
  assert.match(s.text(), /outside the workspace/);
  s.go("agents", "claude");
  assert.match(h.tips[s.named("s-dev-mode", "Engine review")], /claude --permission-mode auto/);
  s.pick("s-dev-mode", "Engine review");
  assert.match(s.text(), /outside the project/);
  s.go("agents", "agy");
  assert.ok(!s.options("s-dev-mode").includes("Engine review"));
  const project = await s.done();
  assert.equal(project.lead.integration, "merge");
  assert.deepEqual([project.dev.agents.codex.mode, project.dev.agents.claude.mode], ["auto", "auto"]);
  const { view } = await h.main();
  const swap = h.commands(view).find(item => item.id === "swap"), before = h.files[state];
  assert.ok(swap.disabled);
  assert.match(swap.tip, /Engine review is for devs only/);
  view.swapRoles(h.cx);
  await h.drain();
  assert.equal(h.files[state], before);
  assert.equal(view.accessOf({ engine: "codex", mode: "auto", sandbox: "workspace-write" }).label, "Engine review");
  assert.notEqual(view.accessOf({ engine: "codex", approval: "on-request", sandbox: "workspace-write" }).label, "Engine review");
  assert.equal(view.accessOf({ engine: "claude", permission_mode: "auto" }).label, "Engine review");
});

test("a saved review mode that is unavailable shows why and stays until it is changed", async () => {
  const s = await settingsHost({ project: { dev: { agents: { codex: { mode: "auto" } } } }, section: "agents", target: "codex",
    engines: [{ ...CODEX, auto_flags: [], auto_error: "Could not verify codex --approve-for-me in CLI help." }] });
  assert.match(s.text(), /Engine review unavailable.*Could not verify/);
  assert.ok(!s.options("s-dev-mode").includes("Engine review"));
  s.pick("s-dev-mode", "Ask first");
  assert.equal((await s.done()).dev.agents.codex.mode, "safe");

  const model = await settingsHost({ project: { dev: { engine: "claude", agents: { claude: { model: "lite", mode: "auto" } } } }, section: "agents", target: "claude",
    engines: [{ ...CLAUDE, default: true, auto_flags: ["--permission-mode", "auto"] }],
    exec: (_, args) => args[1] === "models" ? answer({ source: "claude", models: [{ id: "lite", auto_unavailable: true, efforts: [] }], efforts: ["extra"] }) : { code: 1 } });
  model.render();
  await model.h.drain();
  assert.ok(model.render().includes("Engine review unavailable for this model."));
  assert.ok(!model.options("s-dev-mode").includes("Engine review") && model.h.labels.includes("Not adjustable"));
  assert.equal(model.popup.draft.dev.agents.claude.mode, "auto");
});

test("Settings resolves defaults per engine and effective account, without changing or publishing anything", async () => {
  const calls = [];
  const s = await settingsHost({ project: { lead: { engine: "codex", account: "/lead" }, dev: { engine: "codex", agents: { codex: { account: "/extra" } } } }, section: "lead" }), { h, popup } = s;
  h.exec = (cmd, args) => {
    if (args[1] === "models") return answer({ models: [] });
    if (cmd === "test") return { code: 0 };
    calls.push([...args]);
    const model_label = args[3] === "claude" ? "Opus 5.5" : args[5] === "/lead" ? "GPT Lead" : args[5] === "/extra" ? "GPT Extra" : "GPT Main";
    return answer({ model_label, effort: args[5] === "/lead" ? "high" : "medium" });
  };
  const defaults = async () => { await h.drain(); s.render(); await h.drain(); return s.render().filter(label => label.startsWith("Default (")); };
  h.calls.length = 0;
  assert.deepEqual(await defaults(), ["Default (GPT Lead)", "Default (high)"]);
  assert.deepEqual(calls.map(args => args.slice(1)), [["defaults", "--engine", "codex", "--account", "/lead", "--json", "--no-identity"]]);
  s.go("agents", "codex");
  assert.deepEqual(await defaults(), ["Default (GPT Lead)", "Default (high)"], "the lead's account while devs share it");
  assert.ok(h.labels.includes("Same as lead · lead"));
  s.go("dev");
  s.set("s-dev-multi-ack", true);
  s.set("s-dev-multi-allow", true);
  await s.done();
  s.go("agents", "codex");
  assert.deepEqual(await defaults(), ["Default (GPT Extra)", "Default (medium)"]);
  s.go("agents", "claude");
  assert.deepEqual(await defaults(), ["Default (Opus 5.5)", "Default (medium)"]);
  assert.equal(popup.draft.dev.agents.codex.model, "");
  assert.equal(popup.draft.lead.effort, "");
  assert.doesNotMatch(JSON.stringify(h.published), /GPT|Opus|\/extra/);
});

test("missing account folders use the engine default and failed lookups retry without blocking the dialog", async () => {
  const calls = [], s = await settingsHost({ project: { lead: { account: "/missing" } }, exec: (cmd, args) => {
    if (args[1] === "models") return answer({ models: [] });
    if (cmd === "test") return { code: 1 };
    if (args[1] !== "defaults" || args[3] !== "claude") return answer({});
    calls.push(args[5]);
    return { code: 0, stdout: calls.length === 1 ? "invalid" : '{"model_label":"Opus","effort":"high"}' };
  } }), { h } = s;
  s.go("lead");
  await h.drain();
  assert.ok(s.render().includes("Default") && !h.labels.includes("Default (default)"));
  await h.drain();
  assert.deepEqual(calls, ["default"]);
  h.now += 31000;
  s.render();
  await h.drain();
  assert.ok(s.render().includes("Default (Opus)"));
  assert.equal(s.popup.draft.lead.account, "/missing");
  h.now += 181000;
  s.render();
  await h.drain();
  assert.deepEqual(calls, ["default", "default", "default"]);
});

test("efforts follow each model's order and keep only supported choices", async () => {
  const s = await settingsHost({ project: { lead: { engine: "claude", model: "large" }, dev: { engine: "codex", model: "small" } },
    exec: (_, args) => args[1] !== "models" ? { code: 1 } : answer({ source: args[3], efforts: ["fallback"], models: args[3] === "claude" ? [
      { id: "large", efforts: ["quick", "deep", "deep", "max"] }, { id: "medium", efforts: ["deep", "max"] }, { id: "tiny", efforts: [] },
    ] : [{ id: "small", efforts: ["minimal", "xhigh"] }] }) }), { h } = s;
  s.go("lead");
  await h.drain();
  s.click("s-lead-effort");
  assert.deepEqual(s.options("s-lead-effort"), ["Default", "quick", "deep", "max"]);
  s.pick("s-lead-effort", "deep");
  s.pick("s-lead-model", "medium");
  assert.equal((await s.done()).lead.effort, "deep", "a level both have stays");
  s.pick("s-lead-model", "tiny");
  const { lead } = await s.done();
  assert.deepEqual([lead.model, lead.effort], ["tiny", ""]);
  assert.ok(h.labels.includes("Not adjustable"));
  assert.equal(h.clicks["s-lead-effort"], undefined);
  s.go("agents", "codex");
  await h.drain();
  assert.ok(s.render().includes("Reasoning"));
  s.click("s-dev-effort");
  assert.deepEqual(s.options("s-dev-effort"), ["Default", "minimal", "xhigh"]);
});

test("the model menu keeps saved ids, merges pins with live choices and follows the keyboard", async () => {
  const calls = [], s = await settingsHost({ project: { lead: { engine: "codex", model: "retired", effort: "deep" }, dev: { engine: "codex", agents: { codex: { model: "large" } } } },
    prepare: h => { h.files[config] = JSON.stringify({ models: { codex: ["pinned", "large", "pinned"] } }); }, exec: (_, args) => {
      if (args[1] === "defaults") return answer({ model: "large", model_label: "Large" });
      calls.push(args.slice(1));
      return answer({ source: args[3], efforts: ["deep", "fast"], models: [{ id: "large", label: "Large", efforts: ["deep"], default_effort: "deep" },
        { id: "small", label: "Small", efforts: ["fast"], default_effort: "fast" }, { id: "tiny", label: "Tiny", efforts: [] }] });
    } }), { h, popup } = s;
  s.go("lead");
  await h.drain();
  s.click("s-lead-model");
  assert.equal(calls.filter(args => args[0] === "models" && args[2] === "codex").length, 1);
  assert.deepEqual(s.options("s-lead-model").map(name => name.replace(" (fixed version)", "")), ["Default (Large)", "pinned", "Large", "Small", "Tiny", "retired"]);
  assert.match(s.chosen("s-lead-model"), /^retired/);
  s.pick("s-lead-model", "Small");
  const { lead } = await s.done();
  assert.deepEqual([lead.model, lead.effort], ["small", ""]);
  assert.ok(h.labels.includes("Default (fast)"));
  assert.equal(popup.draft.dev.agents.codex.model, "large");
});

test("Claude marks saved and pinned versions as fixed and keeps saved choices local to each role", async () => {
  const saved = "claude-opus-5-6", pin = "claude-sonnet-5-6";
  const s = await settingsHost({ project: { lead: { engine: "claude", model: saved }, dev: { engine: "claude" } }, engines: [{ ...CLAUDE, default: true }],
    prepare: h => { h.files[config] = JSON.stringify({ models: { claude: [pin] } }); }, exec: (_, args) => args[1] !== "models" ? { code: 1 } : answer({ source: "claude",
      efforts: ["low", "high"], models: [{ id: "opus", target: saved, label: "Opus 5.6" }, { id: "sonnet", target: pin, label: "Sonnet 5.6" }, { id: saved, label: "Opus 5.6" }, { id: pin, label: "Sonnet 5.6" }] }) }), { h } = s;
  s.go("lead");
  await h.drain();
  s.click("s-lead-model");
  assert.ok(s.options("s-lead-model").includes("opus · Opus 5.6"));
  assert.equal(s.chosen("s-lead-model"), "Opus 5.6 (fixed version)");
  assert.equal(h.tips[s.named("s-lead-model", "Sonnet 5.6 (fixed version)")], `${pin} · config.json`);
  s.pick("s-lead-model", "opus · Opus 5.6");
  assert.equal((await s.done()).lead.model, "opus");
  s.go("agents", "claude");
  s.click("s-dev-model");
  assert.ok(!s.options("s-dev-model").includes("Opus 5.6 (fixed version)"));
  s.pick("s-dev-model", "Sonnet 5.6 (fixed version)");
  assert.equal((await s.done()).dev.agents.claude.model, pin);
});

test("reopening Settings and switching accounts reread catalogs and ignore a late reply", async () => {
  const h = host(), calls = [];
  let resolve;
  const result = name => answer({ source: "claude", models: [{ id: "saved", label: name }] });
  h.exec = (_, args) => {
    if (args[1] !== "models" || args[3] !== "claude") return answer({});
    calls.push(args[5]);
    if (calls.length === 1) return new Promise(done => { resolve = done; });
    return result(args[5] === "/two" ? "Second" : "Fresh");
  };
  const open = async project => {
    const s = await settingsHost({ h, project, engines: [{ ...CLAUDE, default: true }] });
    s.popup.accounts = { claude: ["default", "one", "two"].map(label => ({ dir: "/" + label, label, default: label === "default" })) };
    return s;
  };
  let s = await open({ lead: { engine: "claude", account: "/one", model: "saved" }, dev: { engine: "claude", model: "saved" } });
  const settle = async () => { for (let i = 0; i < 20; i++) { h.drain(); await new Promise(setImmediate); } };
  const shows = name => s.render().some(label => label.startsWith(name));
  s.go("lead");
  s.pick("s-lead-account", "two");
  await settle();
  s.render();
  await settle();
  assert.ok(shows("Second"));
  s.pick("s-lead-account", "one");
  assert.ok(!shows("Second"));
  await settle();
  s.render();
  await settle();
  resolve(result("Obsolete"));
  await settle();
  assert.ok(shows("Fresh") && !shows("Obsolete"));
  const before = calls.length;
  s = await open(null);
  s.go("lead");
  await settle();
  assert.ok(calls.length > before && shows("Fresh"));
  assert.doesNotMatch(JSON.stringify(h.published), /Fresh|Second|Obsolete/);
});

test("Antigravity: the catalog alias is agy, with agy models, its efforts and modes, one account and its sign-in", async () => {
  const calls = [], s = await settingsHost({ project: { dev: { engine: "codex", engines: ["codex", "antigravity"], agents: { antigravity: { model: "model-a-low", mode: "safe" } } } },
    engines: [CODEX, full("agy", "Antigravity", { settings: { model: "model-a-low", effort: "", mode: "safe", account: "" } })], exec: (cmd, args) => {
    if (cmd === "test") return { code: 0 };
    calls.push(args.slice(1, 4));
    if (args[1] === "models") {
      if (args[3] !== "agy") return answer({ models: [] });
      assert.ok(args.includes("--refresh") && args.includes("--details"));
      return answer({ source: "agy", efforts: ["none", "low", "high", "max"], models: [{ id: "model-a-high", label: "Model A (High)" }, { id: "model-a-low", label: "Model A (Low)" }] });
    }
    return answer({ model_label: "Model A (High)", effort: "high", auth: "Signed in with Google", account: { dir: "/home/test/.gemini/antigravity-cli", label: "user@example.com", default: true } });
  } }), { h, popup } = s;
  assert.deepEqual([...popup.draft.dev.engines], ["codex", "agy"]);
  s.go("agents", "agy");
  // The saved model shows (by id) while the list loads; nothing waits on agy.
  assert.ok(h.labels.some(label => label.startsWith("model-a-low")) && h.labels.includes("Loading agy models…"));
  await h.drain();
  s.click("s-dev-model");
  assert.deepEqual(s.options("s-dev-model"), ["Default (Model A (High))", "Model A"]);
  assert.equal(s.chosen("s-dev-model"), "Model A");
  for (const label of ["low", "user@example.com", "Signed in with Google"]) assert.ok(h.labels.includes(label), label);
  assert.equal(h.clicks["s-dev-account"], undefined);
  assert.deepEqual(calls.filter(c => c[0] === "models" && c[2] === "agy").map(c => [...c]), [["models", "--engine", "agy"]]);
  s.pick("s-dev-model", "Model A");
  s.click("s-dev-effort");
  assert.deepEqual(s.options("s-dev-effort").slice(1), ["low", "high"]);
  s.pick("s-dev-effort", "high");
  assert.equal((await s.done()).dev.agents.agy.model, "model-a-high");
  s.pick("s-dev-mode", "Auto-approve");
  assert.match(s.text(), /--dangerously-skip-permissions/);
  const { dev } = await s.done();
  assert.deepEqual([dev.agents.agy.model, dev.agents.agy.mode, dev.engine], ["model-a-high", "yolo", "codex"]);
});

test("Antigravity model list settles on failure, empty output and timeout instead of staying on Loading", async () => {
  const runCase = async reply => {
    const s = await settingsHost({ project: { dev: { engine: "agy", engines: ["agy"] } }, engines: [full("agy", "Antigravity", { default: true, settings: { model: "", effort: "", mode: "safe", account: "" } })],
      exec: (_cmd, args) => args[1] === "models" ? reply() : { code: 1, stdout: "" } });
    assert.ok(s.go("agents", "agy").includes("Loading agy models…"));
    await s.h.drain();
    return s.render();
  };
  for (const [reply, says] of [[() => ({ code: 1, stdout: "" }), "Could not load agy models."], [() => ({ code: 0, stdout: "not json" }), "Could not load agy models."],
    [() => { throw new Error("timeout"); }, "Could not load agy models."], [() => answer({ models: [] }), "No models returned by agy models."]]) {
    const labels = await runCase(reply);
    assert.ok(labels.includes(says) && !labels.includes("Loading agy models…"), says);
  }
});

test("Claude hides only alias targets and still uses a hidden default's own effort settings", () => {
  const full = { id: "claude-opus-5-6", label: "Opus 5.6", efforts: ["low", "high"], default_effort: "high" };
  const alias = { ...full, id: "opus", target: full.id, default_effort: "low" };
  const older = { id: "claude-opus-5-5", label: "Opus 5.5" };
  const catalog = { models: [full, alias, older], efforts: ["fallback"] };
  const draft = { model: "", effort: "" };
  const picker = () => terms.modelPicker("claude", draft, catalog, { modelId: full.id }, []);
  assert.deepEqual([...picker().ids], ["opus", older.id]);
  assert.equal(picker().current, "");
  assert.deepEqual(picker().levels, ["low", "high"]);
  assert.equal(picker().fallback, "high");
  picker().chooseEffort("high");
  assert.deepEqual(draft, { model: "", effort: "high" });
  picker().chooseModel("opus");
  assert.equal(picker().fallback, "low");
  picker().chooseModel("");
  assert.deepEqual(draft, { model: "", effort: "high" });
  catalog.models = [full, older];
  assert.deepEqual([...picker().ids], [full.id, older.id]);
});

test("Antigravity matches stems and labels, preserves plain IDs and never invents a model", () => {
  const catalog = { efforts: ["none", "low", "high", "xhigh"], models: [
    { id: "a-xhigh", label: "A (XHigh)" }, { id: "a-low", label: "A (Low)" },
    { id: "b-high", label: "B (High)" }, { id: "b-low", label: "B (Low)" },
    { id: "b", label: "B" }, { id: "other-high", label: "A (High)" },
    { id: "plain", label: "Plain" }, { id: "a-high", label: "A (Low)" },
    { id: "a-pro", label: "A (Pro)" },
  ] };
  const draft = { model: "a-low", effort: "high" };
  const picker = () => terms.modelPicker("agy", draft, catalog, { model: "A (Low)" }, ["a-xhigh", "a-low"]);
  assert.deepEqual([...picker().ids], ["a-xhigh", "b", "other-high", "plain", "a-high", "a-pro"]);
  assert.deepEqual(picker().levels, ["low", "xhigh"]);
  assert.equal(picker().level, "low");
  assert.equal(draft.effort, "high", "reading legacy settings leaves them untouched");
  picker().chooseModel("b");
  assert.deepEqual(draft, { model: "b-low", effort: "" });
  picker().chooseEffort("");
  assert.equal(draft.model, "b");
  picker().chooseEffort("high");
  assert.equal(draft.model, "b-high");
  picker().chooseModel("a-xhigh");
  assert.deepEqual(draft, { model: "a-xhigh", effort: "" });
  picker().chooseEffort("");
  assert.deepEqual(draft, { model: "", effort: "" });
  assert.deepEqual(picker().levels, ["low", "xhigh"]);
  picker().chooseEffort("low");
  assert.equal(draft.model, "a-low");
  picker().chooseModel("plain");
  picker().chooseEffort("none");
  assert.deepEqual(draft, { model: "plain", effort: "none" });
  picker().chooseModel("other-high");
  assert.deepEqual(picker().levels, ["high"]);
  assert.equal(picker().selected.label, "A (High)");
});

test("startup and Settings publish only changed local launchers, keeping argv and skipping full-engine aliases", async () => {
  const h = host();
  let calls = 0;
  const entries = [
    { ...gemini, icon: "icons/gemini.svg", tint: true, tile: "#002244" },
    { key: "codex", name: "My Codex", run: ["mise", "codex"], installed: false },
    { key: "director", run: ["open"] }, { key: "empty", run: [] }, { key: "bad", run: ["", "a"] },
    ...[["/bin/claude"], ["A=x", "env", "-u", "B", "mise", "x", "node", "--", "codex"],
      ["npx", "--yes", "@anthropic-ai/claude-code@latest"], ["bunx", "--bun", "@openai/codex"],
      ["mise", "--", "claude"]].map((run, i) => ({ key: "alias" + i, run })),
    { key: "wrapper", run: ["tool", "codex"], installed: true },
  ];
  h.agents = async () => { calls++; return entries; };
  const { view } = await h.main();
  const original = h.files[catalog], saved = JSON.parse(original);
  assert.ok(Number.isFinite(Date.parse(saved.updated_at)));
  assert.deepEqual(saved.agents, [gemini, { key: "codex", name: "My Codex", run: ["codex"], installed: false },
    { key: "wrapper", name: "wrapper", run: ["tool", "codex"], installed: true }]);
  assert.equal(view.engineName("gemini"), "Gemini");
  assert.equal(view.engineName("constructor"), "constructor");
  assert.equal(terms.engineTint("gemini", palette("light")), "#6937A4");
  assert.equal(terms.engineTint("__proto__", palette("dark")), "#C5A3FF");
  assert.equal(h.writes.length, 1);
  h.tick(4000);
  await h.drain();
  assert.equal(calls, 1);
  const popup = h.init({ ...space, part: "settings" });
  await h.drain();
  assert.equal(calls, 2);
  assert.equal(h.writes.length, 1);
  assert.equal(h.files[catalog], original);
  entries[0].installed = false;
  h.props = space;
  h.now += 300000;
  h.tick(4000);
  await h.drain();
  assert.equal(calls, 3);
  assert.equal(h.writes.at(-1)[2], original);
  assert.equal(JSON.parse(h.files[catalog]).agents[0].installed, false);
  h.agents = async () => { throw Error("unavailable"); };
  await popup.refreshAgents();
  assert.equal(h.writes.length, 2);
  assert.ok(!JSON.stringify(h.published).includes("two words"));
});

// ── Appearance ──
test("Settings applies a global accent live, ignores bad hex and restores orange without project writes", async () => {
  const h = host(), { view } = await h.main();
  const s = await settingsHost({ h, project: null, section: "appearance" }), input = s.popup.accentInput;
  assert.equal(input.value(), "#FF7952");
  const check = color => {
    s.render();
    assert.equal(h.shared["director.accent"], color);
    h.props = space;
    view.reviewState().decisions = 1;
    h.icons = [];
    view.render(h.cx);
    assert.equal(h.controls["mods/director/brand/choice.svg"].text_color, palette("dark", false, color).action);
    h.props = { ...space, part: "settings" };
    s.render();
  };
  assert.equal(h.controls["s-accent-Orange"].aria_selected, true);
  s.click("s-accent-Teal");
  check("#15B8AB");
  assert.equal(input.value(), "#15B8AB");
  input.type(" 00afF1 ");
  check("#00AFF1");
  for (const bad of ["#abc", "#abcdef00", "#12FG34", "", "##123456"]) {
    input.type(bad);
    check("#00AFF1");
    assert.equal(h.controls["s-accent-hex"].border_color, ui.danger);
  }
  await s.popup.close(h.cx);
  assert.ok(input.released);
  const next = await settingsHost({ h, project: null, folder: "/other", section: "appearance" });
  assert.equal(next.popup.accentInput.value(), "#00AFF1");
  next.click("s-accent-Orange");
  assert.equal(h.shared["director.accent"], "#FF7952");
  assert.equal(h.files[state], undefined);
});

test("the color picker previews drags locally and commits once, even on release outside it", async () => {
  const s = await settingsHost({ project: null, section: "appearance" }), { h, popup } = s, control = id => h.controls["s-accent-" + id];
  assert.equal(control("field"), undefined);
  s.click("s-accent-picker");
  const input = popup.accentInput, writes = () => h.published.filter(([key]) => key === "director.accent"), open = () => popup.directorPopover.open;
  const point = (x, y) => ({ bounds: { width: 300, height: 100 }, local_position: { x, y }, pressed_button: "left" });
  input.type("#FF0000");
  s.render();
  assert.match(control("field").accessibility_label, /Saturation 100%, brightness 100%/);
  control("hue").on_mouse_down(point(100, 8), h.cx);
  assert.equal(input.value(), "#00FF00");
  for (let x = 101; x <= 200; x++) control("hue").on_window_mouse_move(point(x, -10), h.cx);
  s.render();
  assert.equal(input.value(), "#0000FF");
  assert.equal(writes().length, 1);
  assert.equal(h.shared["director.accent"], "#FF0000");
  control("hue").on_window_mouse_up(point(200, -10), h.cx);
  assert.equal(h.shared["director.accent"], "#0000FF");
  assert.equal(open(), "s-accent-picker");
  control("hue").on_window_mouse_move(point(0, 0), h.cx);
  assert.equal(writes().length, 2);
  input.type("invalid");
  control("field").on_mouse_down(point(150, 0), h.cx);
  assert.equal(input.value(), "#8080FF");
  assert.equal(popup.invalidAccent, false);
  control("field").on_window_mouse_up(point(360, 140), h.cx);
  assert.equal(input.value(), "#000000");
  assert.equal(open(), null, "choosing a color closes it");
  s.click("s-accent-picker");
  control("hue").on_mouse_down(point(400, 0), h.cx);
  control("hue").on_window_mouse_up(point(400, 0), h.cx);
  assert.equal(writes().length, 3);
  assert.equal(popup.accentPosition.h, 360);
  control("field").on_mouse_down(point(300, 0), h.cx);
  control("field").on_window_mouse_up(point(300, 0), h.cx);
  assert.equal(input.value(), "#FF0000");
  assert.equal(popup.accentPosition.h, 360);
  assert.equal(writes().length, 4);
  await popup.close(h.cx);
});

test("the color picker follows presets and hex, takes the arrows and closes with Escape and Enter", async () => {
  const s = await settingsHost({ project: null, section: "appearance" }), { h, popup } = s, open = () => popup.directorPopover.open;
  s.click("s-accent-picker");
  s.click("s-accent-Blue");
  const hue = h.controls["s-accent-hue"], field = h.controls["s-accent-field"];
  assert.equal(hue.role, "slider");
  assert.match(hue.accessibility_label, /Hue 215°/);
  assert.equal(h.controls["s-accent-Blue"].aria_selected, true);
  const press = (control, key, shift = false) => control.on_key_down({ key, modifiers: { shift } }, h.cx);
  popup.accentInput.type("00ff00");
  press(hue, "left", true);
  assert.equal(popup.accentPosition.h, 110);
  press(hue, "right", true);
  press(field, "down");
  press(field, "left", true);
  assert.equal(popup.accentInput.value(), "#19FC19");
  assert.equal(h.shared["director.accent"], "#19FC19");
  s.render();
  assert.equal(h.controls["s-accent-Blue"].aria_selected, false);
  assert.equal(open(), "s-accent-picker");
  press(field, "enter");
  assert.equal(open(), null);
  s.click("s-accent-picker");
  press(h.controls["s-accent-field"], "escape");
  assert.equal(open(), null);
  await popup.close(h.cx);
});

test("Director icon in tabs asks before cloning, cancels cleanly and offers refresh or disable", async () => {
  const actions = [];
  let missing = false;
  const s = await settingsHost({ project: null, section: "appearance", prepare: h => { h.exec = async (_, args) => {
    if (args[0] !== "/app/mods/director/layout.py") return answer({});
    actions.push(args[2]);
    if (args[2] === "disable") return { code: 1, stderr: "Switch failed" };
    if (args[2] === "enable") assert.equal(args[3], "studio");
    return answer({ enabled: missing || args[2] === "enable", source: "studio", selected: true, tabsOnly: true, missing });
  }; } }), { popup } = s;
  assert.match(s.text(), /Shows the Director logo on its tab and pane headers/);
  s.click("s-layout");
  assert.match(s.text(), /copy of your current layout “studio”.*Turn off to restore it/);
  assert.match(s.text(), /Confirm switch/);
  assert.match(s.text(), /Tabs only: your pane header is customised/);
  s.click("s-layout-off");
  assert.deepEqual(actions, ["status"]);
  s.click("s-layout");
  s.click("s-layout");
  await s.h.drain();
  assert.deepEqual(actions, ["status", "enable"]);
  popup.chrome.stale = true;
  assert.match(s.text(), /out of date.*Refresh.*“studio”/);
  s.click("s-layout");
  assert.match(s.text(), /fresh copy of your original layout “studio”/);
  s.click("s-layout-off");
  popup.chrome.selected = false;
  assert.match(s.text(), /unused copy of “studio” without switching/);
  popup.chrome.selected = true;
  s.click("s-layout-off");
  await s.h.drain();
  assert.match(s.text(), /Switch failed/);
  assert.match(s.text(), /Turn off/);
  missing = true;
  s.click("s-layout-off");
  await s.h.drain();
  assert.match(s.text(), /“studio” was deleted/);
  assert.match(s.text(), /Turn off to main/);
  s.click("s-layout-off");
  await s.h.drain();
  assert.equal(actions.at(-1), "disable-main");
});

// ── Changelog ──
async function changelogHost() {
  const h = await updateHost();
  return { h, open: async () => settingsHost({ h, project: null }) };
}
test("the Changelog marks releases newest first and shares busy and failure states with the bar", async () => {
  const { h, open } = await changelogHost();
  await h.poll(4000);
  const s = await open();
  s.go("changelog");
  await h.drain();
  const labels = s.render();
  const at = labels.indexOf("v0.1.5");
  assert.deepEqual(labels.slice(at, at + 12), ["v0.1.5", "Dec 21, 2026", "New", "Newest change", "v0.1.4", "Dec 20, 2026", "New", "Another change", "v0.1.3", "Dec 19, 2026", "Installed", "Old change"]);
  assert.deepEqual(h.updates, ["check", "changelog"]);
  h.failure = "director-update: Uncommitted changes to tracked files.";
  s.click("director-update");
  h.props = space;
  assert.ok(h.render().includes("Updating Director…"));
  await h.drain();
  assert.ok(h.render().includes(h.failure));
  h.props = { ...space, part: "settings" };
  assert.ok(s.render().includes(h.failure) && h.labels.includes("Update to v0.1.5"));
  assert.equal(h.updates.filter(cmd => cmd === "apply").length, 1);
});

test("the Changelog loads the installed notes without an update, folds the older ones and links only to public pages", async () => {
  const { h, open } = await changelogHost(), opened = [];
  h.cx.open_url = url => opened.push(url);
  h.check = { current: "0.1.5", latest: null, available: false, error: "offline" };
  await h.poll(4000);
  const s = await open();
  s.go("changelog");
  assert.ok(h.labels.includes("Loading…"));
  await h.drain();
  const labels = s.render();
  assert.ok(labels.includes("Installed") && !labels.includes("New") && !labels.some(label => label.startsWith("Update to")));
  assert.ok(labels.includes("Older releases") && !labels.includes("Old change"));
  s.click("s-older");
  assert.ok(h.labels.includes("Old change"));
  s.click("s-older");
  assert.ok(!h.labels.includes("Old change"));
  assert.deepEqual(h.updates, ["check", "changelog"]);
  for (const id of ["s-github", "s-report", "s-license"]) { assert.ok(s.popup.directorFocus.has(id)); s.click(id); }
  const repo = "https://github.com/leo-kling/herdr-director";
  assert.deepEqual(opened, [repo, repo + "/issues/new", repo + "/blob/main/LICENSE"]);
});

test("UiTest harness forwards cx to Director.render so Settings spawns defaults and agy models", () => {
  const uitest = readFileSync(new URL("../scripts/ui-sandbox-lib/uitest/main.js", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace("export default class", "class");
  const seen = [];
  class Director { render(cx) { seen.push(cx); return "rendered"; } }
  const base = uitest.match(/class UiTest extends (\w+)/)[1];
  const UiTest = vm.runInNewContext(`${uitest}\nUiTest;`, { [base]: Director, div: () => "blank" });
  const view = Object.create(UiTest.prototype);
  const cx = { spawn() {} };
  assert.equal(view.render(cx), "rendered");
  assert.equal(seen[0], cx);
  view.opener = true;
  assert.equal(view.render(cx), "blank");
});

test("every command that names a section opens Settings on it", async () => {
  const h = host(), { view } = await h.main();
  h.files[state] = JSON.stringify({ projects: { "/project": {} } });
  const ids = h.commands(view).map(item => item.id).filter(id => id.startsWith("settings-"));
  assert.ok(ids.length >= 9, ids.join());
  for (const [id, section] of [["settings", "general"], ["changelog", "changelog"], ...ids.map(id => [id, id.slice(9)])]) {
    h.command(view, id);
    const popup = h.init(h.overlay.props);
    await h.drain();
    popup.render(h.cx);
    assert.equal(popup.section, section, id);
    assert.equal(h.controls["s-section-" + section].aria_selected, true, id);
    await popup.close(h.cx);
    h.props = space;
  }
});

// ── Changes made elsewhere while the page is open ──
async function elsewhere(s, dev) {
  const { h } = s;
  h.files[state] = JSON.stringify({ projects: { "/project": { dev } } });
  h.shared["director.settings.rev"] = h.now += 1000;
  for (const timer of h.timers.filter(timer => timer.ms === 500 && !timer.done)) timer.fn(h.cx);
  await h.drain();
  s.render();
}
const own = { ...gemini, key: "custom", name: "Custom", support: "basic", settings: { mode: "safe" } };

test("leaving a field nobody typed in never writes its old value over a change made elsewhere", async () => {
  let s = await settingsHost({ project: { dev: { max_concurrent: 3 } }, section: "dev" }), field = s.field("s-dev-max");
  field.focus();
  await elsewhere(s, { max_concurrent: 5 });
  assert.equal(field.value(), "5");
  field.blur();
  assert.equal((await s.done()).dev.max_concurrent, 5);
  // What is typed stays, and is saved.
  field.focus();
  field.type("8");
  await elsewhere(s, { max_concurrent: 6 });
  assert.equal(field.value(), "8");
  field.blur();
  assert.equal((await s.done()).dev.max_concurrent, 8);

  s = await settingsHost({ project: { dev: { agents: { custom: { command: "one", mode: "safe" } } } }, section: "agents", target: "custom", engines: [CODEX, own] });
  field = s.field("s-dev-command");
  field.focus();
  await elsewhere(s, { agents: { custom: { command: "two", mode: "safe" } } });
  field.blur();
  assert.equal((await s.done()).dev.agents.custom.command, "two");
});

test("a command being typed stays when the allowed agents change elsewhere", async () => {
  const agents = { custom: { command: "one", mode: "safe" } };
  const s = await settingsHost({ project: { dev: { engines: ["codex"], agents } }, section: "agents", target: "custom", engines: [CODEX, own] }), field = s.field("s-dev-command");
  field.focus();
  field.type("half typed");
  s.h.engineCall = null;
  await elsewhere(s, { engines: ["codex", "custom"], agents });
  assert.ok(s.h.engineCall, "the agents were read again");
  assert.equal(s.field("s-dev-command"), field);
  assert.deepEqual([field.value(), s.popup.directorTyping], ["half typed", "s-dev-command"]);
});

test("an agent that leaves the list while its command is typed does not stop the next saves", async () => {
  const s = await settingsHost({ section: "agents", target: "gemini", engines: [CODEX, { ...gemini, support: "basic", installed: true, allowed: true }] });
  s.field("s-dev-command").focus();
  s.field("s-dev-command").set_value("gemini --fast");
  s.h.engines = [CODEX];
  await s.popup.agentsChanged(s.h.cx);
  await s.h.drain();
  s.go("dev");
  s.field("s-dev-max").set_value("3");
  s.field("s-dev-max").blur();
  assert.equal((await s.done()).dev.max_concurrent, 3);
});

test("Auto issue follows a change made elsewhere, and draws nothing while it stays the same", async () => {
  const s = await settingsHost({ section: "general" }), { h } = s;
  const poll = async () => { h.now += 3000; h.tick(3000); await h.drain(); };
  await poll();
  s.render();
  assert.equal(h.controls["s-auto-issue"].checked, false);
  h.files["/app/data/director/auto-issue.json"] = JSON.stringify({ projects: { "/project": { enabled: true, generation: "x" } }, status: "Active" });
  await poll();
  s.render();
  assert.equal(h.controls["s-auto-issue"].checked, true);
  let drawn = 0;
  const { notify } = h.cx;
  h.cx.notify = () => { drawn++; };
  for (let i = 0; i < 20; i++) await poll();
  h.cx.notify = notify;
  assert.equal(drawn, 0);
});

test("a save refused for one agent is said on its page only, even when it fails after the page was left", async () => {
  const s = await settingsHost({ project: { dev: {} }, section: "agents", target: "codex", engines: [CODEX, CLAUDE] });
  const says = () => s.render().some(label => /changed/.test(label));
  s.h.conflict = true;
  s.pick("s-dev-mode", "Ask first");
  s.popup.showAgent("claude", s.h.cx);
  await s.done();
  assert.ok(!says(), "not on the page of another agent");
  s.popup.showAgent("codex", s.h.cx);
  assert.ok(says());
});

test("a command being typed is saved when its page is left, even if the field never says it lost the keyboard", async () => {
  for (const leave of [s => s.popup.keys.key({ key: "escape", keystroke: "escape", modifiers: {} }, s.h.cx), s => s.click("s-back"), s => s.click("s-section-general")]) {
    const s = await settingsHost({ project: { dev: { agents: { custom: { command: "one", mode: "safe" } } } }, section: "agents", target: "custom", engines: [CODEX, own] });
    s.field("s-dev-command").focus();
    s.field("s-dev-command").type("two");
    leave(s);
    assert.equal(s.popup.agentPage, null);
    assert.equal((await s.done()).dev.agents.custom.command, "two");
    const writes = s.h.writes.length;
    s.field("s-dev-command").blur();
    await s.done();
    assert.equal(s.h.writes.length, writes, "and once");
  }
});

test("Settings opens a second time with the agents, models and accounts it knows, while it reads them again", async () => {
  const models = { source: "codex", models: [{ id: "swift", label: "Swift", efforts: ["low", "high"], default_effort: "high" }], efforts: ["low", "high"] };
  const s = await settingsHost({ project: { lead: { engine: "codex", model: "swift" } }, engines: [CODEX, CLAUDE],
    exec: (_, args) => args[1] === "models" ? answer(models) : args[0].endsWith("director-accounts") ? answer({ codex: [{ dir: "~/.codex", label: "lead@acme.test", default: true }] }) : { code: 1 } });
  const { h } = s, shown = {};
  for (const section of ["lead", "agents", "dev"]) { s.go(section); await h.drain(); shown[section] = s.render(); }
  assert.ok(shown.lead.includes("lead@acme.test (default)") && shown.lead.includes("Swift"));
  await s.popup.close(h.cx);
  for (const section of ["lead", "dev", "agents"]) {
    if (section === "agents") h.engines = [CODEX, { ...CLAUDE, name: "Claude Next" }];
    const popup = h.init({ ...space, part: "settings", section }), frames = [];
    const draw = h.cx.notify = () => { h.labels.length = 0; popup.render(h.cx); if (popup.draft) frames.push([...h.labels]); };
    await h.drain();
    draw();
    h.cx.notify = () => {};
    if (section === "agents") assert.ok(frames.at(-1).includes("Claude Next"), "what changed since comes in");
    for (const frame of section === "agents" ? frames.slice(0, 1) : frames) assert.deepEqual(frame, shown[section]);
    await popup.close(h.cx);
  }
});

test("a model list being read moves no row, and says so in its menu", async () => {
  const replies = [];
  const s = await settingsHost({ project: { lead: { engine: "codex" } }, engines: [CODEX, CLAUDE],
    exec: (_, args) => args[1] === "models" ? new Promise(done => { replies.push(() => done(answer({ source: "codex", models: [{ id: "swift", efforts: ["low"] }], efforts: ["low"] }))); }) : { code: 1 },
    prepare: h => { h.drain = async () => { for (let i = 0; i < 50; i++) await new Promise(setImmediate); }; } });
  const before = s.go("lead");
  assert.ok(before.includes("Loading…") && !before.some(words => /^Loading .*models/.test(words)));
  for (const reply of replies) reply();
  await s.h.drain();
  const after = s.render();
  assert.ok(!after.includes("Loading…"));
  assert.equal(after.length, before.length);
});

test("Tab brings each setting into view: its row is a direct child of what scrolls", async () => {
  const s = await settingsHost({ section: "autonomy" }), { h, popup } = s, went = [];
  popup.pageScroll = { scroll_to_item: i => went.push(i), release() {} };
  for (const [section, least] of [["autonomy", 12], ["requests", 8], ["dev", 7], ["agents", 3]]) {
    s.go(section);
    h.keyUps = [];
    s.render();
    went.length = 0;
    for (const up of h.keyUps) up({ key: "tab" }, h.cx);
    assert.ok(went.length >= least, `${section}: ${went.length} rows`);
    assert.deepEqual(went, went.map((_, i) => i), section);
  }
});

test("Wait for memory defaults on and the switch belongs to the project", async () => {
  const s = await settingsHost({ project: { dev: { max_concurrent: 2 } }, section: "dev" });
  assert.equal(s.h.controls["s-dev-memory"].checked, true);
  s.set("s-dev-memory", false);
  assert.equal((await s.done()).dev.check_memory, false);
  s.set("s-dev-memory", true);
  const { dev } = await s.done();
  assert.equal(dev.check_memory, undefined);
  assert.equal(dev.max_concurrent, 2);
});

test("memory returns with no dev to exit, a failed wake waits, a delivered wake clears the reminder", async () => {
  const { h, view, tick } = await watchHost();
  let marker, low = true, probes = 0;
  h.exec = (_, args) => {
    if (args[1]?.endsWith("/local/memory.py")) {
      probes++;
      return { code: low ? 75 : 0 };
    }
    return { code: 0, stdout: "{}" }; // no event, including no dev exit
  };
  h.read = path => {
    if (path.endsWith(".memory")) marker = path;
  };
  await tick(16);
  assert.ok(marker && !h.keys.length && !probes);
  h.files[marker] = "private data must never reach the lead";
  await tick(36);
  assert.ok(probes && h.files[marker] && !h.keys.length);
  low = false;
  h.hc = () => ({ code: 1 });
  await tick(36);
  assert.ok(h.files[marker]);
  assert.equal(h.keys.length, 1);
  h.hc = () => ({ code: 0 });
  await tick(36);
  assert.equal(h.keys.length, 2);
  assert.match(h.keys[1][2], /To do after the memory wait.*No new authorization/);
  assert.ok(!h.keys[1][2].includes("private"));
  assert.equal(h.files[marker], "");
  assert.equal(view.watching, false);
});

test("Settings opens the same removal preview as the project menu", async () => {
  const s = await settingsHost({ section: "changelog" });
  s.h.clicks["s-remove"]({}, s.h.cx);
  assert.equal(s.h.overlay.props.part, "uninstall");
});

test("the shortcut list scrolls from the keyboard without taking keys from other sections or fields", async () => {
  const s = await settingsHost({ section: "keyboard" }), { popup, h } = s;
  const went = [], press = key => popup.keys.key({ key, keystroke: key, modifiers: {} }, h.cx);
  popup.pageScroll = { viewport_size: () => ({ height: 300 }), content_size: () => ({ height: 2900 }), offset: () => ({ y: 400 }),
    scroll_to_item: i => went.push(i) };
  popup.keys.handle.is_focused = () => true;
  s.render();
  await h.drain();
  s.render();
  assert.equal(h.controls["s-body"].tab_index, 0);
  assert.ok(h.controls["s-body"].track_focus);
  for (const [key, stop] of [["pagedown", 959], ["pageup", 140], ["end", 2899], ["home", 0]]) {
    assert.equal(press(key), true);
    assert.equal(popup.shortcutStop, stop);
    assert.ok(went.pop() > 0);
  }
  popup.directorTyped = { key: "end", at: Date.now() };
  assert.equal(press("end"), false);
  s.go("general");
  assert.equal(press("pagedown"), false);
});

test("Changelog shows inline labels as plain text and leaves literal code intact", async () => {
  const { h, open } = await changelogHost();
  h.releases = [{ version: "0.1.5", date: "2026-12-21", installed: true, entries: [
    "Open **Settings** or **I'm away**. Read [SECURITY.md](SECURITY.md) and [the guide](docs/guide.md#help).",
    "Keep `**/*.js` and `[a](b)` as typed. Read [more](https://example.com/guide)."] }];
  await h.poll(4000);
  const s = await open();
  s.go("changelog");
  await h.drain();
  const labels = s.render();
  assert.ok(labels.includes("Open Settings or I'm away. Read SECURITY.md and the guide."));
  assert.ok(labels.includes("Keep **/*.js and [a](b) as typed. Read more."));
});
