// node --test tests/shell.test.mjs — The bar and the pages: navigation, menus, updates and notices.
import test from "node:test";
import { boardPages, palette } from "../mods/director/director.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { directorHost } from "./director-host.js";
import { host, ui, space, noGit, oldBoard, openPage, turnPage, unreadableBoard, shell, updateHost, assertRelease, drawBar, state, decisionsBar, decisionLabels, statusHost, settledTab, elapse } from "./helpers/panes.mjs";

test("a page opens in the same tab, over the terminals, and Overview gives the keyboard back", async () => {
  const h = host(), { view, pane } = await h.main();
  h.git = () => noGit;
  h.exec = (_, args) => args[1] === "board" ? { code: 0, stdout: JSON.stringify({ tickets: [] }) } : undefined;
  h.panes.push({ pane: "feed", tab: "tab", terminal: "t-feed" });
  const click = id => { view.render(h.cx); h.clicks["director-" + id]({}, h.cx); };
  const on = () => { view.render(h.cx); return ["overview", "decisions", "board", "chat", "team", "workflows", "a2a"].filter(id => h.controls["director-" + id].aria_selected); };
  h.focus = { pane: "feed", tab: "tab" };
  assert.deepEqual(on(), ["overview"]);
  click("board");
  assert.deepEqual(h.calls.map(([cmd, args]) => [cmd, args.pane]), [["pane.zoom", "bar"]], "no tab is made and no pane is resized");
  assert.deepEqual(on(), ["board"]);
  assert.ok(h.childIds["tickets-page"]);
  click("team");
  assert.equal(h.calls.length, 1, "from one page to another, nothing moves");
  assert.deepEqual(on(), ["team"]);
  click("overview");
  assert.deepEqual(h.calls.slice(1).map(([cmd, args]) => [cmd, args.pane]), [["pane.zoom", "bar"], ["pane.focus", "feed"]]);
  assert.deepEqual(on(), ["overview"]);
  assert.ok(!h.panes[0].zoomed);
  // Without a pane to go back to, the lead gets it.
  h.panes.pop();
  click("board");
  click("overview");
  assert.equal(h.calls.at(-1)[1].pane, pane.pane);
});

test("clicks faster than Herdr's zoom end on the last page asked for", async () => {
  const h = host(), { view } = await h.main();
  h.git = () => noGit;
  h.focus = { pane: "lead", tab: "tab" };
  for (const pages of [["board", "overview"], ["board", "overview", "team"], ["chat", "team", "overview", "board", "overview"]]) {
    h.lag = [];
    for (const page of pages) {
      view.goTo(page, h.cx);
      view.render(h.cx);
      assert.equal(h.controls["director-" + page].aria_selected, true, "the bar answers at once");
    }
    // Herdr can show each step before the next one.
    for (const act of h.lag.splice(0)) { act(); h.now += 30; h.tick(150); }
    for (const act of h.lag.splice(0)) act();
    h.lag = null;
    for (let i = 0; i < 4; i++) { h.now += 150; h.tick(150); }
    assert.equal(view.page, pages.at(-1), pages.join());
    assert.equal(Boolean(h.panes[0].zoomed), view.page !== "overview");
    assert.equal(h.focus.pane, view.page === "overview" ? "lead" : "bar");
    view.goTo("overview", h.cx);
    h.now += 1000;
    h.tick(150);
  }
});

test("a zoom that ends after the focus does not keep the keyboard on the bar", async () => {
  const h = host(), { view } = await settledTab(h);
  view.builtAt = h.now;
  h.focus = h.panes.find(p => p.pane === "lead");
  h.tick(150, 1);
  await openPage(h, view, "chat");
  view.goTo("overview", h.cx);
  const bar = view.mine().pane;
  h.focus = { pane: bar, tab: view.mine().tab };
  h.calls.length = 0;
  for (let i = 0; i < 4; i++) { h.now += 150; for (const t of h.timers.filter(t => t.ms === 150 && !t.done)) t.fn(h.cx); }
  assert.deepEqual(h.calls.filter(([cmd]) => cmd === "pane.focus").map(([, args]) => args.pane), ["lead"], "once");
  assert.equal(h.focus.pane, "lead");
  // Later, the bar may have the keyboard: nobody takes it away.
  h.focus = { pane: bar, tab: view.mine().tab };
  h.calls.length = 0;
  for (let i = 0; i < 4; i++) { h.now += 600; for (const t of h.timers.filter(t => t.ms === 150 && !t.done)) t.fn(h.cx); }
  assert.ok(!h.calls.some(([cmd]) => cmd === "pane.focus"));
});

test("a page fades the bar as Herdr does over the terminals", async () => {
  const h = host(), { view } = await settledTab(h);
  view.builtAt = h.now;
  h.layout = { type: "row", children: [{ type: "block", content: { tab: "active", pane: { gap: 1, veil: 0.15 } } }] };
  const veil = () => { for (const id of Object.keys(h.controls)) delete h.controls[id]; view.render(h.cx); return h.controls["director-veil"]?.opacity; };
  h.focus = h.panes.find(p => p.pane === "lead");
  assert.equal(veil(), undefined, "Herdr does it on Overview");
  await openPage(h, view, "chat");
  assert.equal(veil(), 0.15);
  h.layout = null;
  assert.equal(veil(), undefined, "a layout without it");
});

test("a pass over the layout after a page leaves the bar in place", async () => {
  const h = host(), { view } = await settledTab(h);
  view.barWidth = 1500;
  view.builtAt = h.now;
  const draw = () => { h.labels.length = 0; view.render(h.cx); return h.labels; };
  assert.ok(draw().includes("Board"));
  await openPage(h, view, "chat");
  view.goTo("overview", h.cx);
  h.tick(150, 1);
  view.ensure(true, h.cx);
  assert.ok(view.building);
  const labels = draw();
  assert.ok(labels.includes("Board") && labels.includes("Setting up…"), labels.join());
});

test("a menu of the bar gives the keyboard back to the page under it", async () => {
  const h = host(), { view } = await settledTab(h);
  view.builtAt = h.now;
  await openPage(h, view, "chat");
  let focused = 0;
  view.keys.focus = () => focused++;
  for (const [id, state] of [["director-project", "directorMenu"], ["director-autonomy", "directorPopover"]]) {
    view.render(h.cx);
    h.clicks[id]({}, h.cx);
    assert.equal(view[state].open, id);
    focused = h.calls.length = 0;
    view[state].back.focus();
    assert.equal(focused, 1, id);
    assert.ok(!h.calls.some(([cmd]) => cmd === "pane.focus"));
    // A press outside that chose a field keeps it there.
    view.pagePart.directorTyping = "chat-text";
    const { back } = view[state];
    view[state].open = null;
    back.stay();
    assert.equal(focused, 1);
    view.pagePart.directorTyping = null;
    back.stay();
    assert.equal(focused, 2);
  }
});

test("after a repair the lead has the keyboard, unless a menu of the bar is open", async () => {
  for (const open of [false, true]) {
    const h = host(), { view } = await settledTab(h);
    view.builtAt = h.now;
    view.render(h.cx);
    view.ensure(true, h.cx);
    assert.ok(view.building);
    if (open) h.clicks["director-project"]({}, h.cx);
    h.focus = { pane: view.mine().pane, tab: view.mine().tab };
    await elapse(h, 30000);
    assert.ok(!view.building);
    assert.equal(h.focus.pane === "lead", !open);
  }
});

test("a menu of the bar closes when the page turns, whoever turns it", async () => {
  const h = host(), { view } = await settledTab(h);
  view.builtAt = h.now;
  h.focus = h.panes.find(p => p.pane === "lead");
  view.render(h.cx);
  h.clicks["director-project"]({}, h.cx);
  assert.equal(view.directorMenu.open, "director-project");
  const bar = view.mine();
  bar.zoomed = true;
  h.focus = { pane: bar.pane, tab: bar.tab };
  h.calls.length = 0;
  h.now += 300;
  view.followPage(h.cx);
  assert.ok(view.paged && !view.directorMenu.open);
  assert.ok(!h.calls.some(([cmd]) => cmd === "pane.focus"), "no pane behind the page is chosen");
});

test("the bar never counts the tickets of the project that was left", async () => {
  const h = host(), { view } = await settledTab(h);
  view.builtAt = h.now;
  await openPage(h, view, "board");
  view.board.items = [{ id: "T-1", status: "todo" }, { id: "T-2", status: "todo" }];
  Object.defineProperty(view.board, "form", { value: { title: "typed" } });
  view.boardFolder = "/project";
  assert.equal(view.navTickets(), view.board);
  view.live.folder = "/b";
  assert.ok(!view.boardNeedsProject(), "the typed text holds it");
  assert.notEqual(view.navTickets(), view.board);
  view.goTo("overview", h.cx);
  assert.notEqual(view.reviewState()?.count, 2);
});

test("Herdr's own zoom turns the page, and another pane it zooms is not a page", async () => {
  const h = host(), { view, pane } = await h.main();
  h.git = () => noGit;
  const zoom = id => { h.now += 1000; const p = h.panes.find(p => p.pane === id), on = !p.zoomed;
    for (const other of h.panes) other.zoomed = false; p.zoomed = on; h.focus = { pane: id, tab: "tab" }; h.tick(150); };
  h.focus = { pane: "lead", tab: "tab" };
  h.tick(150);
  await openPage(h, view, "chat");
  zoom("bar");
  assert.equal(view.page, "overview", "the chip Zoomed takes the page away");
  assert.equal(h.focus.pane, pane.pane);
  zoom("bar");
  assert.equal(view.page, "chat", "zooming the bar shows its last page, never an empty pane");
  view.render(h.cx);
  assert.ok(h.childIds["chat-page"]);
  zoom("bar");
  zoom("lead");
  assert.equal(view.page, "overview");
  view.goTo("board", h.cx);
  assert.equal(view.page, "board");
  assert.ok(h.panes[0].zoomed && !pane.zoomed);
});

test("a restart on a page shows the project's last page, under the bar", async () => {
  const last = await navHost({ page: "team" }), h = host();
  Object.assign(h.storage, last.storage);
  h.git = () => noGit;
  h.panes[0].zoomed = true;
  h.add("lead");
  h.storage["director.panes"] = JSON.stringify({ lead: { marker: "lead", tab: "tab" } });
  const view = h.init(space), drawn = () => { h.labels.length = 0; view.render(h.cx); return view.page; };
  assert.equal(drawn(), null, "no page is named before the project is known");
  assert.ok(h.labels.includes("Loading…"));
  await h.drain();
  h.tick(150);
  h.tick(150);
  assert.equal(drawn(), "team");
  assert.ok(h.childIds["team-page"]);
  assert.ok(!h.calls.some(([cmd]) => cmd === "pane.zoom"));
});

const OLD_VIEW = JSON.stringify({ boardView: "decisions", hidePaused: true });
test("the Director Board tab of an earlier version closes by itself, with its page and filters kept", async () => {
  for (const [active, name] of [[true, "Director Board"], [false, "Director Board"], [true, undefined]]) {
    const n = await navHost({ page: null }), { view } = n, { tab } = oldBoard(n, { active, name });
    n.oldStorage["director.tickets.view./project"] = OLD_VIEW;
    n.spaces.push({ id: "other", tabs: [{ id: "far", name: "Director Board", panes: 1 }] });
    n.panes.push({ pane: "far", tab: "far", mod: "director", name: "Director Board" });
    n.calls.length = 0;
    if (active) {
      n.tick(500, 1);
      assert.deepEqual(n.calls, [], "its page is read first");
      n.init({ ...space, part: "board" });
      n.tick(300);
    }
    n.tick(500, 1);
    assert.deepEqual(n.calls.filter(([cmd]) => cmd.endsWith("close")).map(([cmd, { id }]) => [cmd, id]), [["tab.close", tab.id]], "only in this space");
    await turnPage(n, view);
    assert.equal(view.page, active ? "decisions" : "overview");
    assert.equal(n.calls.some(([cmd, { id }]) => cmd === "tab.select" && id === "tab"), active);
    if (active) assert.equal(view.board.view.filters.map(filter => filter.field).join(), "paused");
  }
  const n = await navHost({ page: null }), { tab } = oldBoard(n, { active: false });
  tab.panes = 2;
  n.panes.push({ pane: "mine", tab: tab.id, terminal: "own" });
  n.calls.length = 0;
  n.tick(500, 1);
  assert.deepEqual(n.calls.map(([cmd, args]) => [cmd, args.pane]), [["pane.close", "kanban"]], "a terminal beside it keeps its tab");
});

test("a restart on the old Director Board tab leads to the Director tab, on the same page", async () => {
  const h = host();
  h.git = () => noGit;
  oldBoard(h);
  h.oldStorage["director.tickets.view./project"] = OLD_VIEW;
  const old = h.init({ ...space, part: "board" });
  old.render(h.cx);
  assert.match(h.labels.join(), /now in the Director tab/);
  h.tick(300);
  assert.deepEqual(h.calls.map(([cmd, { id }]) => [cmd, id]), [["tab.select", "tab"]]);
  const { view } = await h.main();
  h.tick(500, 1);
  await turnPage(h, view);
  assert.equal(view.page, "decisions");
  assert.ok(h.calls.some(([cmd, { id }]) => cmd === "tab.close" && id === "board"));
});

test("behind a page nothing is split, resized or read, and Overview catches up on return", async () => {
  const h = host(), { view } = await settledTab(h);
  h.git = () => noGit;
  const reads = [];
  h.exec = (_, args) => { if (args[1] !== "board") return; reads.push(h.now); return { code: 0, stdout: JSON.stringify({ tickets: [] }) }; };
  await elapse(h, 3000);
  assert.equal(reads.length, 0, "no page is read before it is shown");
  await openPage(h, view);
  h.calls.length = 0;
  // Another window size, a dev that starts and is picked, and a header closed by mistake.
  view.sizedFor = { width: 500, height: 500, zoom: 1 };
  h.panes = h.panes.filter(p => p.pane !== "head-feed");
  h.terms.push({ address: "d", name: "dr-new", state: "live", status: "working", created_ms: 1, labels: { "director.role": "dev", "director.project": "/project", "director.slug": "new", "director.task": "New" } });
  h.shared["director.pick"] = { terminal: "d", at: h.now + 1 };
  view.ensure(true, h.cx);
  await elapse(h, 12000);
  assert.deepEqual(h.calls, [], "the page never leaves under the user");
  assert.ok(!view.building && reads.length >= 4);
  const head = h.init({ ...space, part: "head", slot: "feed" });
  assert.equal(head.onScreen(), false, "the headers and the side panel stop reading too");
  view.goTo("overview", h.cx);
  assert.equal(head.onScreen(), true);
  await head.close(h.cx);
  const before = reads.length;
  await elapse(h, 8000, () => { if (h.calls.some(([cmd]) => cmd === "pane.split")) h.done = true; });
  assert.ok(h.calls.some(([cmd]) => cmd === "pane.split"), "the missing header comes back");
  assert.equal(reads.length, before);
});

test("a repair asked for from a page waits until the terminals have their room", async () => {
  for (const act of [(h, view) => h.command(view, "layout"), (h, view) => h.command(view, "side-panel"), (h, view) => { h.panes = h.panes.filter(p => p.pane !== "lead"); view.startLead(h.cx); }]) {
    const h = host(), { view } = await settledTab(h);
    h.git = () => noGit;
    view.builtAt = h.now;
    await openPage(h, view);
    h.panes = h.panes.filter(p => p.pane !== "head-feed");
    h.calls.length = 0;
    h.lag = [];
    act(h, view);
    for (let i = 0; i < 4; i++) { h.now += 60; for (const t of h.timers.filter(t => t.ms === 150 && !t.done)) t.fn(h.cx); }
    assert.ok(!h.calls.some(([cmd]) => ["pane.split", "pane.close"].includes(cmd)), "nothing changes under the zoom");
    for (const go of h.lag.splice(0)) go();
    h.lag = null;
    await elapse(h, 1500, () => h.calls.some(([cmd]) => cmd === "pane.split") && (h.done = true));
    assert.ok(h.calls.some(([cmd]) => cmd === "pane.split"), "then it is repaired");
    assert.equal(view.page, "overview");
  }
});

// The layout waits behind a page: what the user asks of the lead there runs once it is finished.
async function waitingLayout({ program } = {}) {
  const h = host(), { view, lead } = await settledTab(h);
  view.builtAt = h.now;
  view.ensure(true, h.cx);
  await openPage(h, view, "team");
  if (program) lead.pane.program = lead.term.program = program;
  assert.ok(view.building && view.page === "team");
  const started = [], start = view.startInShell;
  view.startInShell = (target, recover, cx) => { started.push(view.building); start.call(view, target, recover, cx); };
  return { h, view, lead, started };
}

test("Start lead on a page before the layout is finished brings Overview back, then starts it once", async () => {
  const { h, view, started } = await waitingLayout({ program: shell });
  view.nonGit = true;
  for (let i = 0; i < 2; i++) {
    view.render(h.cx);
    h.clicks["director-start"]({}, h.cx);
    await h.drain();
  }
  assert.equal(view.page, "overview");
  assert.equal(view.notice, null);
  h.labels.length = 0;
  view.render(h.cx);
  assert.ok(h.labels.some(label => label.startsWith("The lead is next")), h.labels.join());
  assert.equal(started.length, 0);
  await elapse(h, 30000);
  assert.deepEqual(started, [null], "once, after the layout");
  assert.equal(view.allowedFolder, view.folder(), "Start anyway is remembered");
  assert.ok(!view.queued);
});

test("Restart lead and Swap on a page before the layout is finished both happen, once", async () => {
  const { h, view } = await waitingLayout(), asked = [], restart = view.restartLead;
  view.restartLead = (cx, why) => { const waits = view.building; if (!waits) asked.push(why); return restart.call(view, cx, why); };
  const before = JSON.stringify(view.roles());
  h.command(view, "restart-lead");
  h.commands(view).find(item => item.id === "swap").items[0].run(h.cx);
  h.commands(view).find(item => item.id === "swap").items[0].run(h.cx);
  await h.drain();
  assert.equal(JSON.stringify(view.roles()), before, "no role is saved before the lead can restart");
  assert.notEqual(view.notice, "The lead is not running.");
  await elapse(h, 30000);
  assert.deepEqual(asked, ["Restart requested", "Roles swapped"]);
  assert.notEqual(JSON.stringify(view.roles()), before);
});

test("a command that cannot run after the layout says why", async () => {
  for (const [change, words] of [[view => { view.live.folder = "/other"; }, /project changed/], [(view, h) => { h.panes = h.panes.filter(p => p.pane !== "lead"); view.endBuild(h.cx); }, /could not be finished/]]) {
    const { h, view, started } = await waitingLayout({ program: shell });
    view.startLead(h.cx);
    await null; // another turn
    change(view, h);
    if (view.building) view.endBuild(h.cx);
    assert.match(view.notice, words);
    assert.equal(started.length, 0);
  }
  const h = host(), { view } = await settledTab(h);
  h.panes = h.panes.filter(p => p.pane !== "lead");
  view.swapRoles(h.cx);
  await h.drain();
  assert.match(view.notice, /Roles swapped\. The lead is not running/);
});

test("Start lead from a page keeps the page, and the lead has the keyboard on return", async () => {
  const h = host(), { view, pane } = await h.main();
  h.git = () => noGit;
  await openPage(h, view, "team");
  pane.program = shell;
  h.calls.length = 0;
  view.render(h.cx);
  h.clicks["director-start"]({}, h.cx);
  await h.drain();
  assert.deepEqual(h.calls, []);
  assert.equal(view.page, "team");
  h.command(view, "layout");
  assert.equal(view.page, "overview", "Reset the layout needs the terminals on screen");
  assert.equal(view.building.back, "lead", "it goes back to the lead once the panes are made");
  await openPage(h, view, "chat");
  view.building = null;
  h.command(view, "side-panel");
  assert.equal(view.page, "overview");
  assert.equal(view.filesWanted(), false);
});

test("New ticket preserves an open Board draft", async () => {
  const n = await navHost({ page: "board" }), h = n, { view } = n;
  const click = id => { view.render(h.cx); h.clicks["director-" + id]({}, h.cx); };
  view.board.setView({ boardView: "list" }, h.cx);
  click("decisions");
  view.render(h.cx);
  h.controls["director-board-key"].on_key_down({ keystroke: "enter", key: "enter" }, h.cx);
  assert.equal(view.board.view.boardView, "list", "the Board goes back to the List");
  view.board.newTicket(h.cx);
  const title = view.board.directorInputs.get("ticket-new-title");
  assert.equal(view.board.form, null, "nothing typed yet, so nothing to lose");
  title.set_value("Keep this draft");
  assert.equal(view.board.form.ticket, null);
  click("overview");
  click("new-ticket");
  assert.deepEqual({ ...h.overlay.props }, { part: "new-ticket", space: "s", folder: "/project" }, "over the Overview");
  click("board");
  assert.equal(title.value(), "Keep this draft");
  view.board.pageDialog().escape(h.cx);
  assert.equal(view.board.draft, null);
});

// The first frame after a click, as Herdr draws it: before any timer runs.
const NAV = { overview: "director-overview", board: "director-board", decisions: "director-decisions", chat: "director-chat", team: "director-team", workflows: "director-workflows", a2a: "director-a2a" };
const PAGES = Object.keys(NAV).slice(1);
async function navHost({ page = "board" } = {}) {
  const h = host(), { view } = await h.main();
  h.git = () => noGit;
  const decision = { id: "D-1", question: "Q?", status: "open", revision: 1, linked_tickets: ["T-1"], options: [] };
  h.exec = (_, args) => args[1] === "board" ? { code: 0, stdout: JSON.stringify({ tickets: [
    { id: "T-1", title: "One", status: "todo", assignee: "dev", created_at: "2026-01-01", decisions: [decision] }] }) } : undefined;
  const n = Object.assign(h, { view, decision,
    // Which page is highlighted and which one is under the bar.
    frame() {
      for (const map of [h.controls, h.childIds, h.clicks]) for (const id of Object.keys(map)) delete map[id];
      h.labels.length = 0;
      view.render(h.cx);
      const on = Object.keys(NAV).filter(key => h.controls[NAV[key]]?.aria_selected);
      const drawn = [["tickets-page", "board"], ["decisions-page", "decisions"], ["team-page", "team"], ["chat-page", "chat"], ["workflows-page", "workflows"], ["a2a-page", "a2a"]]
        .filter(([id]) => h.childIds[id]).map(([, page]) => page);
      return { on: on.join(), drawn: drawn.join() };
    },
    settle: () => turnPage(h, view, 3),
    click(id) { n.frame(); h.clicks[NAV[id] ?? id]({}, h.cx); },
  });
  if (!page) return n;
  await openPage(h, view, page);
  await n.settle();
  assert.deepEqual(n.frame(), { on: page, drawn: page });
  return n;
}

test("the first frame after a click on a page shows that page, from every page and from Overview", async () => {
  for (const page of PAGES) for (const next of PAGES) {
    const n = await navHost({ page });
    n.click(next);
    assert.deepEqual(n.frame(), { on: next, drawn: next }, `${page} → ${next}`);
    n.click("overview");
    assert.deepEqual(n.frame(), { on: "overview", drawn: "" });
    n.click(page);
    assert.deepEqual(n.frame(), { on: page, drawn: page }, `Overview → ${page}`);
    await n.settle();
    assert.deepEqual(n.frame(), { on: page, drawn: page }, "and it stays");
  }
});

test("Chat finds its files when the home folder has the name team", () => {
  const { chatPath } = directorHost(() => null, undefined, undefined, { appHome: () => "/home/team/.config/herdr-app" });
  assert.match(chatPath("/project"), /^\/home\/team\/\.config\/herdr-app\/data\/director\/chat\/[0-9a-f]{64}\/index\.json$/);
});

test("Chat has a dot while a conversation waits for the user, from the file the app already reads", async () => {
  const n = await navHost();
  const path = `/app/data/director/chat/${createHash("sha256").update("/project").digest("hex")}/wake.json`;
  const box = waiting => JSON.stringify({ version: 1, root: "/project", wakes: [], ...waiting && { waiting } });
  const tip = async text => {
    n.files[path] = text;
    n.now += 2000;
    n.view.pollAway(n.cx);
    await n.drain();
    n.frame();
    return n.tips["director-chat"];
  };
  assert.match(await tip(box(["C-2"])), /^Chat · A conversation waits for you/);
  assert.equal(n.view.live.chatWaits, 1);
  assert.match(await tip(box(["C-2", "C-4"])), /2 conversations wait for you/);
  assert.match(await tip("half a fi"), /2 conversations/, "a file that cannot be read changes nothing");
  assert.match(await tip(box()), /What your agents say/, "a file from an older version has no such list");
});

test("the keys of the app work on every page: G and a letter, C, ? and Cmd K", async () => {
  const letters = { o: "overview", d: "decisions", b: "board", c: "chat", t: "team", w: "workflows", a: "a2a" };
  for (const page of Object.keys(NAV)) {
    const n = await navHost({ page: page === "overview" ? null : page }), { view: tab } = n;
    if (page === "overview") await turnPage(n, tab);
    const key = (name, more = {}) => tab.keys.key({ key: name, keystroke: name, key_char: name.length === 1 ? name : undefined, modifiers: {}, ...more }, n.cx);
    for (const [letter, next] of Object.entries(letters)) {
      if (next === page) continue;
      n.calls.length = 0;
      assert.ok(key("g") && key(letter), `${page}: G ${letter}`);
      assert.deepEqual(n.frame(), { on: next, drawn: next === "overview" ? "" : next });
      tab.goTo(page, n.cx);
      await n.settle();
    }
    n.overlay = null;
    key("g"); key("s");
    assert.equal(n.overlay?.props.part, "settings", page);
    n.overlay = null;
    key("?", { modifiers: { shift: true } });
    assert.equal(n.overlay?.props.part, "settings", page);
    key("k", { keystroke: "cmd-k", key_char: undefined, modifiers: { platform: true } });
    n.frame();
    assert.ok(n.labels.includes("Go to") || n.commands(tab).length, "the command menu is open");
    assert.equal(key("c"), false, "an open menu keeps the letters");
    tab.directorMenu = null;
    key("c");
    assert.equal(Boolean(tab.board?.draft), page === "board", page);
    if (page !== "board") assert.equal(n.overlay?.props.part, "new-ticket", `over ${page}`);
    assert.equal(n.frame().on, page);
  }
});

test("a click while another project loads is the page that project opens on", async () => {
  const n = await navHost({ page: "team" });
  n.view.live.folder = "/other";
  Object.assign(n.view, { ready: false, project: "/other", wanted: null }); // as followProject does
  assert.deepEqual(n.frame(), { on: "", drawn: "" });
  n.clicks[NAV.decisions]({}, n.cx);
  assert.deepEqual(n.frame(), { on: "decisions", drawn: "" });
  n.view.ready = true;
  await n.settle();
  assert.equal(n.view.board.root, "/other");
  assert.deepEqual(n.frame(), { on: "decisions", drawn: "decisions" });
  n.view.live.folder = n.view.project = "/project";
  n.view.wanted = null; // as followProject does
  await n.settle();
  assert.deepEqual(n.frame(), { on: "team", drawn: "team" }, "each project keeps its own page");
});

test("a ticket draft survives a trip to another page", async () => {
  const n = await navHost();
  n.view.board.startForm(null, n.cx);
  const title = n.view.board.directorInputs.get("ticket-new-title");
  title.set_value("Keep this draft");
  for (const next of ["team", "board"]) {
    n.click("overview");
    n.click(next);
    assert.equal(n.frame().on, next);
    await n.settle();
  }
  assert.ok(n.view.board.draft && title.value() === "Keep this draft");
});

test("a link from the Brief shows its page in the first frame", async () => {
  for (const page of PAGES) {
    const n = await navHost({ page });
    for (const [id, shown] of [["D-1", "decisions"], ["T-1", "board"]]) {
      n.click("overview");
      n.view.openItem({ id, folder: "/project" });
      assert.deepEqual(n.frame(), { on: shown, drawn: shown }, `${page} → ${id}`);
      await n.settle();
      assert.equal(n.frame().on, shown);
    }
    assert.equal(n.view.board.current.id, "T-1");
  }
});

test("a filter set in one space never moves another space's Board to its page", async () => {
  const n = await navHost({ page: "board" });
  const key = "director.tickets.view./project";
  n.storage[key] = JSON.stringify({ ...JSON.parse(n.storage[key] || "{}"), boardView: "team" });
  n.view.board.setView({ showDone: true }, n.cx);
  assert.deepEqual(n.frame(), { on: "board", drawn: "board" });
});

test("Open ticket behind an unfinished Board edit is dropped with a notice, not opened later", async () => {
  const h = host(), { view } = await h.main();
  h.git = () => noGit;
  const tickets = ["T-1", "T-2"].map(id => ({ id, title: id, status: "todo", assignee: "dev", created_at: "2026-01-01" }));
  h.exec = (_, args) => args[1] === "board" ? { code: 0, stdout: JSON.stringify({ tickets }) } : undefined;
  const tab = await openPage(h, view), board = tab.board, notice = "Finish editing the current ticket first";
  const ask = id => view.openItem({ id, folder: "/project" }, h.cx);
  ask("T-2");
  assert.equal(board.current.id, "T-2");
  board.editTicket("title", h.cx);
  const title = board.directorInputs.get("ticket-title");
  title.set_value("Draft");
  ask("T-2");
  assert.equal(board.closeNotice ?? null, null, "the requested ticket is already open");
  ask("T-1");
  assert.equal(view.asked, null);
  assert.equal(board.closeNotice, notice);
  assert.equal(title.value(), "Draft");
  tab.board.pageKeys().escape(h.cx);
  tab.board.pageKeys().escape(h.cx);
  tab.syncPage(h.cx);
  assert.ok(!board.current, "the old request does not open on its own");
  assert.equal(board.closeNotice, null, "the notice leaves with the edit");
  ask("T-1");
  assert.equal(board.current.id, "T-1");
});
const unreadable = "Wait until tickets can be read again";

test("a Board request made while tickets cannot be read says why and opens at the next good read", async () => {
  for (const first of [false, true]) {
    const b = await unreadableBoard({ first });
    b.ask("T-2");
    assert.equal(b.board.closeNotice, unreadable);
    await b.poll();
    assert.ok(!b.board.current);
    await b.repair();
    assert.equal(b.board.current?.id, "T-2");
    assert.equal(b.board.closeNotice, null);
    b.view.board.pageKeys().escape(b.h.cx);
    await b.poll();
    assert.ok(!b.board.current, "it opens once");
  }
});

test("only the newest Board request opens once tickets can be read", async () => {
  const b = await unreadableBoard();
  b.ask("T-1");
  b.ask("T-2");
  await b.repair();
  assert.equal(b.board.current.id, "T-2");
  const decisions = await unreadableBoard();
  decisions.ask("T-1");
  decisions.view.goTo("decisions", decisions.h.cx);
  await decisions.repair();
  assert.ok(!decisions.board.current);
  assert.equal(decisions.view.page, "decisions");
  assert.equal(decisions.board.closeNotice, null);
});

test("New ticket opens over a page without tickets, tells what it created and keeps an unfinished one", async () => {
  const h = host();
  h.git = () => noGit;
  h.exec = (_, args) => args[1] === "board" ? { code: 0, stdout: JSON.stringify({ tickets: [] }) } : args[1] === "add" ? { code: 0, stdout: JSON.stringify({ id: "T-9" }) } : undefined;
  const open = async () => {
    const view = h.init({ ...space, part: "new-ticket", overlay: "o" });
    await h.drain();
    h.tick(0);
    view.render(h.cx);
    return view;
  };
  const first = await open();
  first.sub.directorInputs.get("ticket-new-title").set_value("Half written");
  // Herdr closes the dialog on Escape, unless a menu takes it.
  const escape = () => { for (const id of Object.keys(h.controls)) delete h.controls[id].on_action; first.render(h.cx); return Object.values(h.controls).find(one => one.on_action)?.on_action; };
  assert.equal(escape(), undefined);
  h.clicks["ticket-new-status"]({}, h.cx);
  escape()({}, h.cx);
  assert.equal(first.sub.directorMenu.open, null);
  assert.equal(first.sub.directorInputs.get("ticket-new-title").value(), "Half written");
  assert.ok(first.sub.draft && !h.closed && !escape(), "only the menu closed, and the next one closes the dialog");
  await first.close(h.cx);
  const again = await open();
  assert.ok(h.labels.some(label => label.includes("Not created yet: Half written")));
  h.clicks["ticket-new-continue"]({}, h.cx);
  again.render(h.cx);
  assert.ok(!h.closed);
  h.clicks["ticket-new-create"]({}, h.cx);
  await h.drain();
  assert.equal(again.sub.draft, null);
  assert.ok(h.notices.some(({ title }) => title === "T-9 created"));
  assert.ok(h.closed);
  await again.close(h.cx);
});

test("a waiting Board request ends when the user leaves the Board or changes project", async () => {
  {
    const ask = b => b.ask("T-1");
    const left = await unreadableBoard();
    ask(left);
    left.view.goTo("overview", left.h.cx);
    assert.equal(left.board.closeNotice, null);
    left.view.goTo("board", left.h.cx);
    await left.repair();
    assert.ok(!left.board.current && !left.board.draft);

    const minimized = await unreadableBoard();
    ask(minimized);
    minimized.h.visible = false;
    minimized.view.syncPage(minimized.h.cx);
    minimized.h.visible = true;
    await minimized.repair();
    assert.ok(minimized.board.current || minimized.board.draft, "a hidden window is not another tab");

    const moved = await unreadableBoard();
    ask(moved);
    Object.assign(moved.view, { asked: null, project: "/another-project" }).live.folder = "/another-project"; // as followProject does
    await moved.poll();
    moved.view.live.folder = moved.view.project = "/project";
    await moved.repair();
    await moved.poll();
    assert.ok(!moved.view.board.current && !moved.view.board.draft);
  }
});

test("Decisions shows ! like Board when tickets cannot be read, never a calm 0", async () => {
  const h = host(), { view } = await h.main();
  const nav = () => {
    h.labels.length = 0;
    view.renderBar(ui);
    return h.labels.filter(label => label === "!").length;
  };
  // Dev team polls the Board command itself when Files is closed.
  h.exec = () => ({ code: 1, stderr: "Invalid tickets.json" });
  const head = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  head.onScreen = () => true;
  head.pollDevCards(h.cx);
  await h.drain();
  assert.equal(view.reviewState().count, "!");
  assert.equal(view.reviewState().decisions, "!");
  assert.equal(nav(), 2);
  assert.equal(h.tips["director-decisions"], "Decisions · Cannot read tickets");
  // Files and Board publish their own error.
  view.reviewState().files = { tickets: { error: "Invalid tickets.json", items: [] } };
  assert.equal(nav(), 2);
  // The mark goes away with the next good read. The highlight shows only when something waits.
  view.reviewState().files = { tickets: { open: [], items: [{ decisions: [{ id: "D-1", status: "decided_by_lead" }] }] } };
  assert.equal(nav(), 0);
  const ink = () => h.controls["mods/director/brand/choice.svg"].text_color;
  assert.equal(h.tips["director-decisions"], "Decisions · Nothing needs you");
  assert.equal(ink(), ui.secondary);
  view.reviewState().files = { tickets: { open: [], items: [{ decisions: [{ id: "D-1", status: "open" }] }] } };
  assert.equal(nav(), 0);
  assert.equal(h.tips["director-decisions"], "Decisions · 1 decision needs you");
  assert.equal(ink(), ui.action);
});

const PAGE_NAMES = ["Overview", "Decisions", "Board", "Chat", "Team", "Workflows"];
test("the bar gives way in steps, the same for the same width on every page, at any host zoom", async () => {
  const h = host(), { view } = await h.main();
  h.git = () => noGit;
  h.zoom = 0.5;
  view.reviewState().decisions = 2;
  const draw = (width, open = null) => {
    h.controls["director-bar"]?.on_size_change({ width: width / 2 }, h.cx);
    for (const id of Object.keys(h.controls)) { delete h.controls[id]; delete h.tips[id]; }
    if (open) (view.directorMenu ??= {}).open = open;
    const labels = [...drawBar(h, view, null)];
    if (open) view.directorMenu.open = null;
    return { labels, names: labels.filter(label => PAGE_NAMES.includes(label)), out: PAGE_NAMES.filter(name => h.controls["director-" + name.toLowerCase()]), menu: Boolean(h.controls["director-pages"]) };
  };
  draw(1400);
  // Width, the pages in the bar, the words of the right side, then what the menu says on Overview and on Team.
  for (const [width, out, word, calm, team] of [[1400, 7, true], [1030, 7, false], [960, 5, false, "More", "More"], [900, 4, false, "More", "Team"], [830, 3, false, "More", "Team"], [720, 2, false, "More", "Team"], [470, 0, false, "Overview", "Team"]]) {
    const names = said => [...PAGE_NAMES.slice(0, out), ...(said ? [said] : [])];
    const check = (drawn, said) => assert.deepEqual([drawn.out, drawn.labels.includes("Ask"), drawn.menu, drawn.labels.filter(label => [...PAGE_NAMES, "More"].includes(label))],
      [PAGE_NAMES.slice(0, out), word, out < 7, names(said)], String(width));
    const drawn = draw(width);
    check(drawn, calm);
    assert.equal(drawn.labels.includes("2"), out > 0, "a mark stays with its page");
    for (const id of ["autonomy", "away", "new-ticket", "settings"]) assert.ok(h.controls["director-" + id], id);
    // Another page: the same elements at the same places. A menu that holds the page says its name.
    view.goTo("team", h.cx);
    check(draw(width), team);
    view.goTo("overview", h.cx);
  }
  // What waits behind the menu is said by the menu.
  draw(470);
  assert.equal(h.tips["director-pages"], "Overview\nDecisions · 2 decisions need you");
  view.live.chatWaits = 1;
  draw(730);
  assert.equal(h.tips["director-pages"], "More pages\nChat · A conversation waits for you");
  assert.deepEqual(draw(730, "director-pages").names.sort(), [...PAGE_NAMES].sort());
  assert.ok(h.labels.includes("Waits for you"));
  assert.deepEqual(draw(470, "director-pages").names.sort(), ["Overview", ...PAGE_NAMES].sort());
  assert.ok(!draw(300).labels.includes("project"), "the project is only its mark");
  await view.close(h.cx);
  assert.equal(view.directorFocus.size, 0);
});

test("one width has one step: growing never takes anything away, and all of it fits", async () => {
  const h = host();
  for (const facts of [{ name: "acme-shop" }, { name: "a-project-with-a-long-name", away: true, extra: ["Start lead"] }]) {
    let last = -1;
    for (let width = 300; width < 1700; width++) {
      const step = h.barStep(width, facts), rank = [step.bare, step.single, step.shown === 2, step.shown === 3, step.shown === 4, !step.right, true].findIndex(Boolean);
      assert.ok(rank >= last, `${width}: ${rank} after ${last}`);
      assert.ok(step.spare >= 0);
      last = rank;
    }
    assert.equal(last, 6);
  }
});

test("a mark or a count comes and goes without moving the bar", async () => {
  const h = host(), { view } = await h.main();
  drawBar(h, view);
  const room = () => ["board", "decisions"].map(id => [h.childIds["director-" + id].includes(`director-${id}-count`), h.controls[`director-${id}-count`].min_w]);
  assert.ok(!h.labels.includes("7"));
  assert.deepEqual(room(), [[true, 20], [true, 20]], "the room of a number is always there");
  Object.assign(view.reviewState(), { count: 7, decisions: 1 });
  view.live.chatWaits = 1;
  drawBar(h, view);
  assert.ok(h.labels.includes("7") && h.labels.includes("1"));
  assert.ok(h.labels.indexOf("1") > h.labels.indexOf("Decisions"), "after the word");
  assert.deepEqual(room(), [[true, 20], [true, 20]]);
});

test("the bar is one row, and the project menu holds the version, Settings, Restart, Swap, Layout and Exit", async () => {
  const h = host();
  h.files["/app/mods/director/lead/LEAD.md"] = "playbook";
  h.files["/app/data/director/install.json"] = JSON.stringify({ version: "1.2.3", commit: "abcdef0123", dirty: true });
  const { view } = await h.main();
  view.reviewState().count = 12;
  const render = () => [...drawBar(h, view)];
  const bar = ["project", "Overview", "Decisions", "Board", "12", "Chat", "Team", "Workflows", "A2A", "Ask", "Cautious"];
  assert.deepEqual(render(), bar);
  assert.equal(h.controls["director-bar"].h, 44);
  assert.equal(h.tips["director-board"], "Board · 12 open tickets");
  for (const id of ["overview", "board", "chat", "autonomy", "project"]) assert.equal(h.controls["director-" + id].h, 28);
  const lit = id => h.controls[`director-${id}-on`].opacity;
  assert.deepEqual([lit("overview"), lit("board")], [1, 0]);
  view.directorMenu.open = "director-project";
  const labels = render(), words = ["Search", "project", "None", "v1.2.3 · abcdef0*", "Settings", "Changelog", "Check for updates",
    "Restart lead", "Swap lead and devs", "Reset the layout", "Exit Director", "Remove Director…"];
  assert.deepEqual(labels.slice(labels.indexOf("Search")).filter(label => words.includes(label)), words);
  assert.ok(!labels.includes("New ticket"), "its button is in the bar");
  view.directorMenu.open = null;
  assert.match(h.tooltips.join(), /v1.2.3 · abcdef0\*/);
  const copied = [];
  h.cx.write_to_clipboard = text => copied.push(text);
  h.command(view, "version");
  h.command(view, "folder");
  assert.deepEqual(copied, ["1.2.3 abcdef0123", "/project"]);
  let repaired;
  view.ensure = force => { repaired = force; };
  h.command(view, "layout");
  assert.equal(repaired, true);
  h.command(view, "settings");
  assert.equal(h.overlay.props.part, "settings");
  h.overlay = null;
  h.clicks["director-settings"]({}, h.cx);
  assert.equal(h.overlay.props.part, "settings");
  assert.ok(!h.controls["director-files"], "the side panel has its button in Dev team");
});

test("the header of Dev team brings the side panel back, and saves it for the bar", async () => {
  const h = host(), { view } = await settledTab(h), head = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  const button = () => { delete h.clicks["director-files"]; head.render(h.cx); return h.clicks["director-files"]; };
  assert.equal(view.filesWanted(), false);
  button()({}, h.cx);
  assert.equal(h.tips["director-files"], "Show the Inspector");
  h.tick(150);
  h.tick(150);
  assert.equal(view.scoped(() => view.filesWanted()), true);
  assert.equal(JSON.parse(h.storage["director.files"])["/project"], undefined);
  h.panes.push({ pane: "files", tab: "tab", mod: "director", name: "Inspector" });
  view.building = null;
  assert.ok(view.filesOf(view.inTab()));
  assert.equal(button(), undefined, "the panel has its own close button");
});

test("a page asked for by another copy shows at once, and the bar saves it", async () => {
  const n = await navHost({ page: null }), { view } = n, head = n.init({ ...space, part: "head", slot: "feed" });
  await n.drain();
  await openPage(n, view, "chat");
  view.goTo("overview", n.cx);
  head.scoped(() => head.goTo("team"));
  assert.deepEqual(n.frame(), { on: "team", drawn: "team" });
  assert.equal(JSON.parse(n.storage["director.tickets.view./project"]).boardView, "chat");
  n.tick(150);
  n.tick(150);
  assert.equal(JSON.parse(n.storage["director.tickets.view./project"]).boardView, "team");
});

test("the bar draws when it has nothing to say, and when it says it without an icon", async () => {
  const h = host();
  h.files["/app/mods/director/lead/LEAD.md"] = "playbook";
  const { view } = await h.main();
  assert.deepEqual(drawBar(h, view, null), ["project", "Overview", "Decisions", "Board", "Chat", "Team", "Workflows", "A2A", "Ask", "Cautious"]);
  assert.equal(h.controls["director-notice"], undefined, "nothing to say");
  h.updatesStore.checking = true;
  assert.ok(drawBar(h, view, null).includes("Checking for updates…"));
  h.updatesStore.checking = false;
});

test("the bar says one thing at a time, the most urgent first, and opens the others", async () => {
  const h = await updateHost(), { view } = h, ids = () => [...h.noticesOf(view).map(notice => notice.id)];
  h.files["/app/data/director/install.json"] = JSON.stringify({ version: "0.1.3" });
  await view.loadSettings();
  view.notice = null;
  assert.deepEqual(ids(), []);
  await h.poll(4000);
  view.outdated = { target: view.owned.lead, version: "0.1.1", current_version: "0.1.3", notified_at: null };
  assert.deepEqual(ids(), ["outdated", "update"]);
  view.notice = "Restart queued. Waiting for the lead to be idle.";
  view.settingsError = "Lead paused. Cannot read state.json";
  assert.deepEqual(ids(), ["issue", "notice", "outdated", "update"]);
  const closed = [...drawBar(h, view, null)];
  assert.ok(closed.includes("Lead paused. Cannot read state.json") && closed.includes("+3") && !closed.includes("Lead outdated"));
  assert.equal(h.tips["director-notice"], "Lead paused. Cannot read state.json, and 3 more");
  const open = [...drawBar(h, view)];
  for (const label of ["Restart queued. Waiting for the lead to be idle.", "Lead outdated", "Tell it to re-read", "Restart lead", "Update to v0.1.5", "Update"])
    assert.ok(open.includes(label), label);
  assert.ok(!h.clicks["director-issue-dismiss"], "an error stays until it is repaired");
  h.click("director-notice-dismiss");
  assert.deepEqual(ids(), ["issue", "outdated", "update"]);
  // Once everything is said, an open popover never keeps the keys.
  Object.assign(view, { settingsError: null, outdated: null });
  h.updatesStore.latest = null;
  view.directorPopover.open = "director-notice";
  view.renderBar(ui, h.cx);
  assert.equal(view.directorPopover.open, null);
});

test("the bar counts all notices when there is no room to name the first", async () => {
  const h = host(), { view } = await h.main();
  const issue = view.notice = "Restart the lead when you finish";
  view.outdated = { target: view.owned.lead, current: true };
  const narrow = Array.from({ length: 1500 }, (_, i) => i + 400).find(width => {
    const step = h.barStep(width, { name: "project" });
    return step.right && step.spare === 0;
  });
  assert.ok(narrow);
  view.barWidth = narrow + 47;
  assert.ok(drawBar(h, view, null).includes("2 notices"));
  assert.equal(h.tips["director-notice"], issue + ", and 1 more");
  view.barWidth = narrow;
  const labels = drawBar(h, view, null);
  assert.ok(labels.includes("2") && !labels.includes("+1"));
  assert.ok(drawBar(h, view).includes("Tell it to re-read"));
  view.outdated = null;
  view.notice = "Unverified layout";
  view.barWidth = narrow + 44;
  assert.ok(drawBar(h, view, null).includes("1 notice"));
});

test("the agent that the lead proposes is a notice, and only a click opens its page", async () => {
  const h = host(), file = "/app/data/director/acp/proposals.json", asked = [];
  h.files["/app/mods/director/lead/LEAD.md"] = "playbook";
  let code = 0;
  const { view } = await h.main(), ids = () => [...h.noticesOf(view).map(notice => notice.id)];
  const poll = async () => { h.now += 1500; view.pollAway(h.cx); await h.drain(); };
  h.git = args => args.includes("--decline") ? (asked.push([...args.slice(-3)]), { code, stdout: "{}" }) : { code: 0, stdout: "/project/.git\n" };
  const propose = async (more = {}, project = "/project") => {
    h.files[file] = JSON.stringify({ version: 1, projects: { [project]: { id: "kimi", name: "Kimi Code", why: "You asked for it.", at: new Date(h.now).toISOString(), ...more } }, declined: [] });
    await poll();
  };
  let settings = 0;
  view.openSettings = (...args) => { settings++; assert.deepEqual(args, ["agents", null, "kimi"]); };
  await propose({}, "/other");
  assert.deepEqual(ids(), [], "another project's lead");
  await propose({ at: new Date(h.now - 86400001).toISOString() });
  assert.deepEqual(ids(), [], "a day later it is over");
  await propose();
  assert.deepEqual(ids(), ["proposal"]);
  const said = drawBar(h, view);
  for (const words of ["Your lead proposes Kimi Code", "Your lead says: “You asked for it.”", "See it", "No thanks"]) assert.ok(said.includes(words), words);
  assert.equal(settings, 0, "nothing opens by itself");
  h.clicks["director-proposal-see"]({}, h.cx);
  assert.equal(settings, 1);
  assert.deepEqual(ids(), ["proposal"], "it stays until the agent is added");

  drawBar(h, view);
  h.clicks["director-proposal-no"]({}, h.cx);
  assert.deepEqual(ids(), []);
  await poll();
  assert.deepEqual(asked, [["propose", "kimi", "--decline"]]);
  assert.deepEqual(ids(), [], "even before the file changes");
  code = 1;
  await propose({ why: "Another reason." });
  drawBar(h, view);
  h.clicks["director-proposal-no"]({}, h.cx);
  await poll();
  await poll();
  assert.ok(ids().includes("notice") && ids().includes("proposal"), "an answer that was not saved is asked again");
  delete h.files[file]; // the user added it
  await poll();
  assert.ok(!ids().includes("proposal"));
});

test("a long notice keeps whole words beside Start lead, and its full tooltip", async () => {
  const h = host();
  h.files["/app/mods/director/lead/LEAD.md"] = "playbook";
  const { view, pane } = await h.main();
  pane.program = shell;
  view.barWidth = 1500;
  const notice = view.notice = "Long notice ".repeat(100).trim(), said = () => drawBar(h, view, null).slice(-4)[0];
  assert.match(said(), /^Long notice (Long notice )+Long( notice)?…$/, "whole words only");
  assert.equal(h.tips["director-notice"], notice);
  assert.equal(h.controls["director-start"].flex_none, true);
  assert.equal(h.controls["director-start"].bg, ui.primary);
  view.barWidth = 820;
  assert.ok(!drawBar(h, view, null).some(label => label.startsWith("Long")), "its icon stays");
  assert.equal(h.tips["director-notice"], notice);
  view.barWidth = 1440;
  drawBar(h, view);
  h.clicks["director-notice-dismiss"]({}, h.cx);
  assert.equal(view.notice, null);
});

test("bar and Settings follow linked VERSION even after an update check", async () => {
  const h = await updateHost();
  const manifest = "/app/data/director/install.json", path = "/my clone/VERSION";
  const info = { mode: "link", source: "/my clone", version: "0.1.1", commit: "abcdef0" };
  h.files[manifest] = JSON.stringify(info);
  h.files[path] = "0.1.3\n";
  await h.view.loadSettings();
  assertRelease(h, "v0.1.3");
  assert.doesNotMatch(h.view.versionInfo().tip, /abcdef0/);
  await h.poll(4000);
  assert.ok(h.render().includes("Update to v0.1.5"));
  const popup = await h.settings();
  h.render(popup);
  h.click("s-section-changelog");
  assert.ok(h.render(popup).includes("New"));
  h.files[path] = "0.1.5\n";
  h.check = { current: "0.1.5", latest: "0.1.5", available: false };
  await h.poll(4000);
  assertRelease(h, "v0.1.5");
  assert.ok(h.render(popup).includes("v0.1.5"));
  await h.poll(4000);
  assert.ok(h.render(popup).includes("Installed"));
  assert.ok(!h.labels.includes("New"));
  h.read = name => { if (name === path) throw Error("unreadable"); };
  await h.view.loadSettings();
  assertRelease(h, "v0.1.1");
  h.read = null;
  h.files[manifest] = JSON.stringify({ ...info, mode: "copy" });
  await h.view.loadSettings();
  assertRelease(h, "v0.1.1");
});

test("Check for updates runs a fresh check and shows Up to date for five seconds", async () => {
  const h = await updateHost();
  h.check = { current: "0.1.3", latest: "0.1.3", checked_at: 1797497030, available: false, error: null };
  await h.poll(4000);
  assertRelease(h, "v0.1.3");
  let finish;
  const exec = h.exec;
  h.exec = (cmd, args) => {
    const result = exec(cmd, args);
    return args[1] === "check" ? new Promise(resolve => { finish = () => resolve(result); }) : result;
  };
  h.command(h.view, "update");
  assertRelease(h, "v0.1.3", "Checking for updates…");
  assert.ok(h.commands(h.view).find(item => item.id === "update").disabled);
  h.view.checkForUpdate(h.cx); // a second one while checking starts nothing
  await Promise.resolve();
  finish();
  await h.drain();
  assert.deepEqual(h.updateArgs, [["check"], ["check", "--max-age", "0"]]);
  assertRelease(h, "v0.1.3", "Director is up to date");
  assert.ok(h.labels.some(label => /^Checked \d\d:\d\d$/.test(label)));
  h.now += 5000;
  h.tick(5000);
  assertRelease(h, "v0.1.3");
  assert.ok(!h.updates.includes("apply"));
});

test("Check for updates reports a failure with its reason, then offers the check again", async () => {
  const h = await updateHost();
  h.check = { current: "0.1.3", latest: null, checked_at: 1797497030, available: false,
    error: "Could not read release tags from origin. Check the remote and connection." };
  await h.poll(4000);
  h.command(h.view, "update");
  await h.drain();
  assertRelease(h, "v0.1.3", "Check failed");
  assert.ok(h.labels.includes(h.check.error));
  h.now += 5000;
  assertRelease(h, "v0.1.3");
  h.checkFailure = "director-update: Not a Git clone: /src";
  h.command(h.view, "update");
  await h.drain();
  assert.ok(h.render().includes("Check failed"));
  assert.ok(h.labels.includes("Not a Git clone: /src"));
});

test("a found release turns Check for updates into Update to vX in the bar and the Changelog", async () => {
  const h = await updateHost();
  h.check = { current: "0.1.3", latest: "0.1.3", checked_at: 1, available: false, error: null };
  await h.poll(4000);
  const popup = await h.settings();
  h.render(popup);
  h.click("s-section-changelog");
  await h.drain();
  assert.ok(h.render(popup).includes("Check for updates"));
  h.check = { current: "0.1.3", latest: "0.1.5", checked_at: 2, available: true, error: null };
  h.click("director-check");
  assert.ok(h.render(popup).includes("Checking…"));
  assert.ok(h.render().includes("Checking for updates…"));
  await h.drain();
  assertRelease(h, "v0.1.3", "Update to v0.1.5");
  assert.ok(h.labels.some(label => /Newest change/.test(label)));
  assert.ok(h.render(popup).includes("Update to v0.1.5"));
  assert.ok(!h.labels.includes("Check for updates"));
  assert.ok(!h.updates.includes("apply"));
});

test("Director from a package: the bar and the Changelog give the command and never an Update button", async () => {
  const h = await updateHost(), copied = [], command = "brew upgrade herdr-director && herdr-director setup";
  h.cx.write_to_clipboard = text => copied.push(text);
  h.check = { current: "0.1.3", latest: "0.1.5", checked_at: 1, available: false, command, error: null };
  await h.poll(4000);
  const popup = await h.settings(), noUpdate = labels => assert.ok(!labels.some(label => /^Update( to v|$)/.test(label)), labels.join(" | "));
  let labels = h.render();
  assert.ok(labels.includes("Director v0.1.5 is out"));
  noUpdate(labels);
  h.click("director-notice");
  labels = h.render();
  assert.ok(labels.some(label => label.includes(command)));
  noUpdate(labels);
  h.click("director-copy-update");
  h.render(popup);
  h.click("s-section-changelog");
  await h.drain();
  labels = h.render(popup);
  assert.ok(labels.includes("Copy the command for v0.1.5"));
  noUpdate(labels);
  h.click("director-copy-update");
  assert.deepEqual(copied, [command, command]);
  assert.ok(!h.updates.includes("apply"));
  // Installed by hand since: nothing is out any more.
  h.check = { current: "0.1.5", latest: "0.1.5", checked_at: 2, available: false, command: null, error: null };
  await h.poll(3700000);
  assert.ok(!h.render().includes("Director v0.1.5 is out"));
});

test("Autonomy saves only this project's level and refreshes open dialogs without a restart", async () => {
  const h = host();
  const project = { lead: { watch: false, extra: 7 }, dev: { engine: "codex", model: "legacy" } };
  const projects = { "/project": project, "/other": { lead: { integration: "push" } } };
  h.files[state] = JSON.stringify({ projects });
  const { view } = await h.main();
  view.restartLead = () => assert.fail("Autonomy restarted the lead");
  h.exec = (_, args) => args[3] === "away"
    ? { code: 0, stdout: JSON.stringify({ ready: [], mandates: [] }) } : undefined;
  const settings = h.init({ ...space, part: "settings", section: "autonomy" });
  const away = h.init({ ...space, part: "away" });
  await h.drain();
  away.awayFields.note.type("Keep this note");
  const levels = { merge: "Local", ask: "Ask", push: "Auto push" }, order = Object.keys(levels);
  for (const value of ["merge", "push", "ask"]) {
    const current = project.lead.integration ?? "ask", labels = [...drawBar(h, view, "director-autonomy")];
    assert.ok(labels.includes("Integration") && Object.values(levels).every(label => labels.includes(label)));
    order.forEach((key, i) => assert.equal(h.controls["autonomy-integration-" + i].aria_selected, key === current));
    const rev = h.shared["director.settings.rev"];
    h.clicks["autonomy-integration-" + order.indexOf(value)]({}, h.cx);
    await h.drain();
    project.lead.integration = value;
    assert.deepEqual(JSON.parse(h.files[state]), { projects });
    assert.notEqual(h.shared["director.settings.rev"], rev);
    assert.equal(h.shared["director.restart"], undefined);
    assert.ok(drawBar(h, view, null).includes(levels[value]), "the bar names the level");
    h.tick(200);
    h.tick(500, 2); // Settings
    h.tick(500, 3); // I'm away
    await h.drain();
    settings.renderSettings(ui);
    assert.equal(h.controls["autonomy-integration-" + Object.keys(levels).indexOf(value)].aria_selected, true);
    h.labels.length = 0;
    away.renderAway(ui);
    assert.ok(h.labels.includes("Integration · " + levels[value]));
    assert.equal(away.awayFields.note.value(), "Keep this note");
  }
});

test("each mode has its own drawing, never the two arrows, and amber when the lead acts without you", async () => {
  const h = host(), { view } = await h.main(), all = Object.keys(decisionLabels), file = icon => `mods/director/brand/${icon}.svg`;
  const every = Object.fromEntries(all.map(key => [key, true])), pushes = [["merge", "Local", "laptop"], ["ask", "Ask", "ask"], ["push", "Auto push", "auto-push", true]];
  const levels = [["Cautious", "hand", {}], ["Product", "box", { product: true }], ["Free", "free", every, true], ["Custom", "checklist", { conflicts: true }], ["Custom", "checklist", { money: true }, true]];
  const icons = [...pushes.map(([, , icon]) => icon), ...levels.map(([, icon]) => icon)].map(file), project = view.stateFile.projects;
  assert.equal(new Set(icons).size, 7);
  for (const path of icons) assert.match(readFileSync(new URL("../" + path, import.meta.url), "utf8"), /viewBox="0 0 24 24"/);
  for (const width of [1440, 300]) for (const [integration, word, pushIcon, unasked] of pushes) {
    for (const [label, icon, decisions, alone] of levels) {
      view.stateFile = { projects: { ...project, [view.stateKey]: { lead: { integration, decisions } } } };
      view.barWidth = width;
      for (const path of [...icons, file("fast-forward")]) delete h.controls[path];
      const labels = [...drawBar(h, view, null)], ink = name => h.controls[file(name)]?.text_color, said = `${width} ${word} ${label}`;
      assert.deepEqual([ink(pushIcon), ink(icon)], [unasked ? ui.attention : ui.secondary, alone ? ui.attention : ui.secondary], said);
      assert.equal(new Set(icons.filter(path => h.controls[path])).size, 2, said);
      assert.ok(!h.controls[file("fast-forward")], "the two arrows say that the lead runs commands without asking");
      assert.deepEqual([labels.includes(word), labels.includes(label)], [width === 1440, width === 1440], said);
      assert.match(h.tips["director-autonomy"], new RegExp(`^${word}: [^\\n]+\\n${label}: [^\\n]+[^.]$`));
    }
  }
});

test("another mode changes no width around it, and the tooltip says both modes", async () => {
  const h = host(), { view } = await h.main(), project = view.stateFile.projects, rooms = new Set();
  const tip = lead => { view.stateFile = { projects: { ...project, [view.stateKey]: { lead } } }; drawBar(h, view, null); rooms.add(h.barStep(1440, { name: "acme-shop" }).spare); return h.tips["director-autonomy"]; };
  const free = Object.fromEntries(Object.keys(decisionLabels).map(key => [key, true]));
  assert.equal(tip({ integration: "push", decisions: free }), "Auto push: reviewed work is pushed when checks pass\nFree: the lead decides everything, sensitive actions included");
  assert.equal(tip({}), "Ask: the lead asks you before it pushes\nCautious: the lead asks you before it decides anything on its list");
  assert.equal(tip({ integration: "push", branches: true, merge_requests: true }).split("\nCautious")[0], "Auto push: reviewed work is pushed when checks pass, on a branch for\neach ticket with its PR/MR");
  assert.equal(tip({ integration: "merge", branches: true, decisions: { conflicts: true } }), "Local: the lead pushes only when you ask, on a branch for each ticket\nCustom: 1 of 16 decisions, without asking you");
  assert.equal(rooms.size, 1);
  const item = () => h.commands(view).find(item => item.id === "autonomy");
  assert.equal(item().hint, "Local · Custom");
  assert.equal(typeof item().icon, "function");
  view.settingsError = "Cannot read state.json";
  drawBar(h, view, null);
  assert.equal(h.tips["director-autonomy"], "Autonomy · How much the lead does alone", "no mode is claimed when none is known");
  assert.equal(item().icon, "minus");
});

test("Autonomy works the same from a page", async () => {
  const n = await navHost(), h = n, { view } = n;
  const word = () => { n.frame(); return ["Ask", "Local", "Auto push"].filter(label => h.labels.includes(label)); };
  assert.deepEqual(word(), ["Ask"]);
  view.directorPopover.open = "director-autonomy";
  n.frame();
  h.clicks["autonomy-integration-0"]({}, h.cx);
  await h.drain();
  view.directorPopover.open = null;
  assert.deepEqual(word(), ["Local"]);
  assert.equal(JSON.parse(h.files[state]).projects["/project"].lead.integration, "merge");
  h.conflict = true;
  view.directorPopover.open = "director-autonomy";
  n.frame();
  h.clicks["autonomy-integration-2"]({}, h.cx);
  await h.drain();
  assert.ok(h.noticesOf(view).some(notice => notice.label === "changed"), "a refused write is said, not hidden");
});

test("Autonomy shows both groups, strict booleans and legacy defaults", async () => {
  for (const [lead, expected] of [
    [{}, []],
    [{ integration: "auto" }, ["product", "repo_changes"]],
    [{ integration: "auto", decisions: { conflicts: true, money: 1, secrets: "true", extra: true } }, ["product", "conflicts", "repo_changes"]],
    [{ integration: "auto", decisions: { product: false } }, ["repo_changes"]],
    [{ integration: "auto", decisions: { product: null, repo_changes: false, public: true } }, ["public"]],
    [{ integration: "merge", decisions: { product: true, scope: true } }, ["product", "scope"]],
  ]) {
    const { h } = await decisionsBar(lead);
    const labels = Object.values(decisionLabels);
    const group = h.labels.filter(s => labels.includes(s) || ["On its own", "Sensitive"].includes(s));
    assert.deepEqual(group, ["On its own", ...labels.slice(0, 10), "Sensitive", ...labels.slice(10)]);
    for (const key of Object.keys(decisionLabels)) assert.equal(h.controls["autonomy-" + key].checked, expected.includes(key), key);
    assert.equal(h.labels.includes("Custom"), expected.length > 0);
    assert.equal(h.shared["director.settings.rev"], undefined);
  }
});

test("the popover has When to open it under Branches and Open PR/MR, once both are on", async () => {
  const saved = async lead => { const bar = await decisionsBar(lead); return { ...bar, lead: () => JSON.parse(bar.h.files[state]).projects["/project"].lead }; };
  for (const lead of [{}, { branches: true }, { merge_requests: true }]) {
    const { h } = await saved(lead);
    assert.ok(!h.labels.includes("When to open it") && !h.controls["autonomy-pr-open-0"], JSON.stringify(lead));
  }
  const { h, render, lead } = await saved({ branches: true, merge_requests: true }), labels = render();
  assert.ok(labels.indexOf("When to open it") > labels.indexOf("Open PR/MR"), "under the two switches");
  assert.equal(h.controls["autonomy-pr-open-0"].aria_selected, true, "a draft, unless the user chose otherwise");
  h.clicks["autonomy-pr-open-1"]({}, h.cx);
  await h.drain();
  assert.deepEqual(lead(), { branches: true, merge_requests: true, pr_open: "ready" });
});

test("changing only delivery preserves implicit choices and an explicit opt-out", async () => {
  const { h, view } = await decisionsBar({ integration: "auto", decisions: { product: false, money: true } });
  await view.saveRoles({ lead: { integration: "merge" } });
  assert.deepEqual(JSON.parse(h.files[state]).projects["/project"].lead, {
    integration: "merge", decisions: { product: false, repo_changes: true, money: true },
  });
});

test("Autonomy saves quick switches and presets without touching other project settings", async () => {
  const lead = { integration: "auto", watch: false, decisions: { future: true } };
  const { h, render, projects, toggle, preset } = await decisionsBar(lead);
  assert.ok(["Cautious", "Product", "Free"].every(name => h.labels.includes(name)));
  lead.decisions.closures = true; // An independent edit since the popover opened.
  h.files[state] = JSON.stringify({ projects });
  toggle("conflicts", true);
  toggle("git_history", true);
  await h.drain();
  lead.integration = "push";
  Object.assign(lead.decisions, { product: true, repo_changes: true, conflicts: true, git_history: true });
  assert.deepEqual(JSON.parse(h.files[state]), { projects });
  assert.ok(render().some(label => /^5 of 16 decisions, some of them sensitive, without asking you\.$/.test(label)));
  toggle("product", false);
  await h.drain();
  lead.decisions.product = false;
  assert.deepEqual(JSON.parse(h.files[state]), { projects });
  assert.ok(render().some(label => /^4 of 16 decisions/.test(label)));
  for (const [i, summary] of ["Cautious", "Product", "Free"].entries()) {
    const rev = h.shared["director.settings.rev"];
    preset(summary.toLowerCase());
    await h.drain();
    render();
    assert.equal(h.controls["autonomy-preset-" + i].aria_selected, true);
    for (const key of Object.keys(decisionLabels)) {
      const value = summary === "Free" || (summary === "Product" && key === "product");
      lead.decisions[key] = value;
      assert.equal(h.controls["autonomy-" + key].checked, value);
    }
    assert.deepEqual(JSON.parse(h.files[state]), { projects });
    assert.ok(h.shared["director.settings.rev"] > rev);
    assert.equal(h.shared["director.restart"], undefined);
  }
});

test("a refused Autonomy write leaves the display and revision intact, and the bar says why", async () => {
  const { h, view, render, toggle, projects } = await decisionsBar({});
  h.conflict = true;
  toggle("money", true);
  await h.drain();
  assert.deepEqual(JSON.parse(h.files[state]), { projects });
  render();
  assert.equal(h.controls["autonomy-preset-0"].aria_selected, true);
  assert.ok(h.noticesOf(view).some(notice => notice.label === "changed"));
  assert.equal(h.shared["director.settings.rev"], undefined);
});

test("Swap asks once more, then uses the active agent's settings and keeps the other agents and extensions", async () => {
  const h = host();
  const lead = { engine: "claude", model: "sonnet", effort: "max", account: "/lead", mode: "safe", integration: "merge" };
  const codex = { model: "custom", effort: "high", account: "/dev", mode: "yolo" };
  const agents = { codex, claude: { model: "haiku", mode: "yolo", extra: 1 }, gemini: { command: "g", mode: "safe" } };
  h.files[state] = JSON.stringify({ projects: { "/project": { lead, dev: {
    engine: "codex", engines: ["codex", "claude"], model: "legacy", agents,
    multi_account: { enabled: true, ack_at: "yes" },
  } } } });
  const { view } = await h.main();
  let restarts = 0;
  view.restartLead = () => restarts++;
  const swap = h.commands(view).find(item => item.id === "swap");
  assert.ok(!swap.run, "the first step only opens the second one");
  assert.deepEqual(Array.from(swap.items, item => [item.label, item.hint]), [["Swap and restart the lead", "Codex leads"]]);
  h.command(view, "swap");
  await h.drain();
  assert.equal(restarts, 1);
  const project = JSON.parse(h.files[state]).projects[space.folder];
  assert.deepEqual(project.lead, { engine: "codex", ...codex, integration: "merge" });
  assert.equal(project.dev.engine, "claude");
  assert.deepEqual(project.dev.agents, { ...agents,
    claude: { model: "sonnet", effort: "max", account: "/lead", mode: "safe", extra: 1 } });
  assert.equal(view.roles().dev.model, "sonnet");
  assert.equal(view.roles().dev.account, "/lead");
});

test("one or two late status answers change nothing, then the bar says it is slow, not that it cannot run", async () => {
  const h = host();
  let late = 0, broken = false;
  const at = statusHost(h, { lead: () => {
    if (broken) return { code: 1, stdout: "" };
    if (late-- > 0) { h.now += 5000; return Promise.reject(new Error("timed out")); }
    return { "t-lead": { engine: "claude", session_id: null, context: { percent: 10 } } };
  } });
  const { view } = await settledTab(h);
  view.barWidth = 1500;
  const bar = () => { h.labels.length = 0; view.renderBar(ui, h.cx); return h.labels.join("\n"); };
  await elapse(h, 5000);
  const batch = view.live.batch;
  assert.ok(batch);
  const wait = async (n) => { const from = at("lead").length; while (at("lead").length < from + n) await elapse(h, 500); };
  late = 2;
  await wait(2);
  assert.equal(view.live.batch, batch, "the last answer stays");
  assert.doesNotMatch(bar(), /director-status/);
  await wait(1);
  late = 3;
  await wait(3);
  assert.match(bar(), /director-status is slow to answer\. Showing…/);
  assert.doesNotMatch(bar(), /Cannot run/);
  await wait(1);
  assert.doesNotMatch(bar(), /director-status/);
  broken = true;
  await wait(1);
  assert.match(bar(), /Cannot run director-status\. Check python3/);
});

test("Director starts the workflow bridge once per opened project, only when a workflow engine is set up", async () => {
  const path = "/app/data/director/workflows/settings.json";
  for (const [saved, starts, code] of [[undefined, 0, 0], ['{"connection": null}', 0, 0], ["{broken", 0, 0], ['{"connection": "n8n"}', 1, 0], ['{"connection": "n8n"}', 1, 1]]) {
    const h = host(), calls = [];
    if (saved) h.files[path] = saved;
    h.git = args => { if (args.some(a => /director-workflow$/.test(a))) { calls.push(args); return { code, stdout: "{}", stderr: "no" }; } };
    const { view } = await h.main();
    await elapse(h, 5000);
    assert.equal(calls.length, starts, saved);
    if (starts) assert.deepEqual([...calls[0].slice(-5)], ["--root", view.project, "bridge", "--ensure", "--json"]);
    assert.equal(view.ready, true);
  }
});

// Settings → Keyboard is a written table: a new shortcut that is not in it, or an old one that is gone, fails here.
test("the keyboard page lists every key the pages listen to, and no other", async () => {
  const n = await navHost(), { view: tab } = n;
  const listed = new Map(n.shortcuts.map(([title, keys]) => [title, keys.flatMap(([chord, , other]) => other ? [chord, other] : [chord])]));
  const source = name => readFileSync(new URL(`../mods/director/${name}.js`, import.meta.url), "utf8");
  const workflows = tab.workflows.constructor.prototype.pageKeys, decision = { ...n.decision, options: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(label => ({ label })) };
  tab.board.current = { id: "T-1" };
  const ticket = Object.keys(tab.board.pageKeys());
  tab.board.current = null;
  const quoted = text => [...text.matchAll(/(?:key|letter) === "(\w+)"/g)].map(match => match[1]);
  const list = /\n  key\(e, cx\) \{[^]*?\n  \}\n/.exec(source("rows"))[0], drawing = /\n  key\(e, cx\) \{[^]*?\n  \}\n/.exec(source("canvas"))[0];
  // What each page listens to, and the parts of the table where it may be.
  const heard = [
    [Object.keys(n.globalKeys(tab)), ["Everywhere"]],
    [[...new Set([...quoted(list), "j", "k"])], ["Lists", "Board and List", "Everywhere"]],
    [Object.keys(tab.board.pageKeys()), ["Board and List", "Lists", "Ticket", "Everywhere"]],
    [ticket, ["Ticket", "Everywhere"]],
    [Object.keys(tab.decisions.constructor.prototype.pageKeys.call({ decision, board: {} })), ["Decisions", "Lists", "Everywhere"]],
    [Object.keys(tab.team.pageKeys()), ["Lists", "Everywhere"]],
    [[{ open: {} }, { examples: true }, { ready: true, rows: {} }].flatMap(state => Object.keys(workflows.call(state))), ["Workflows", "Everywhere"]],
    [[...quoted(drawing), ...[.../const run = \{[^]*?\n    \}/.exec(drawing)[0].matchAll(/"?([a-z]+|[+\-01])"?: (?:\(\) =>|id &&|o\.sel &&)/g)].map(match => match[1])], ["Workflow drawing", "Everywhere"]],
    [[.../const KEYS = \{[^]*?\};/.exec(source("editor"))[0].matchAll(/"?((?:cmd-|shift-)?\w+)"?: "/g)].map(match => match[1].replace("cmd-", "mod-")).filter(chord => !chord.startsWith("ctrl-")), ["Editor"]],
  ];
  const same = { "mod-y": "mod-shift-z" }, held = chord => chord.replace(/^(shift|mod)-(?=.)/, "");
  const range = chord => /^[2-9]$/.test(chord); // "Choose an option, up to 9"
  for (const [chords, parts] of heard) {
    const known = parts.flatMap(part => { assert.ok(listed.has(part), part); return listed.get(part); });
    for (const chord of chords) assert.ok(range(chord) || known.includes(same[chord] ?? chord) || known.some(item => held(item) === chord), `${chord} is missing in ${parts[0]}`);
  }
  const all = new Set(heard.flatMap(([chords]) => chords));
  for (const [title, chords] of listed) for (const chord of chords)
    assert.ok(all.has(chord) || all.has(held(chord)), `${title}: ${chord} does nothing`);
});

test("a disk that stays short is said once in the bar, and no more once there is room", async () => {
  const h = host(), { view } = await h.main(), file = "/project/.director/disk.json", words = "Only 5 GB free, under the limit of 20 GB: the copy cart takes the most room in this project, 41 GB.";
  const look = async (at, checked = h.now) => { h.now += 10000; h.files[file] = at && JSON.stringify({ at, checked, text: words }); h.tick(500, 1); await h.drain(); };
  view.notice = null;
  await look(null);
  assert.equal(view.notice, null);
  await look(1);
  assert.equal(view.notice, words);
  h.labels.length = 0;
  view.render(h.cx);
  assert.ok(h.labels.some(label => label.startsWith("Only 5 GB")), h.labels.join());
  view.notice = null; // Dismiss
  for (let i = 0; i < 3; i++) await look(1);
  assert.equal(view.notice, null, "not at each look");
  await look(2);
  assert.equal(view.notice, words, "another time");
  await look(null);
  assert.equal(view.notice, null, "it goes away by itself");
  await look(3, h.now - 3600000);
  assert.equal(view.notice, null, "an old measure proves nothing");
  view.notice = "Something else";
  await look(4);
  assert.equal(view.notice, "Something else");
});
