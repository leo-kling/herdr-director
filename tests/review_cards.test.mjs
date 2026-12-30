// Exercise Dev Team and Files together without a Herdr window or access to the user's project.
import { palette } from "../mods/director/director.js";
import test from "node:test";
import { directorHost, moduleSource } from "./director-host.js";
import assert from "node:assert/strict";
import * as terms from "../mods/director/terms.js";
import * as git from "../mods/director/gitstat.js";
import { strict } from "./helpers/strict.mjs";

function load(name, result, imports) {
  return Function(...Object.keys(imports), `{ ${moduleSource(name)}\nreturn ${result} }`)(...Object.values(imports));
}

const ticket = { id: "T-1", title: "Add overview", dev: "readme-overview", assignee: "dev",
  status: "review", created_at: "2026-01-01T00:00:00Z" };
const branch = "director/" + ticket.dev, path = "/repo/linked checkout";
const main = "worktree /repo\nbranch refs/heads/main\n\n";
const linked = "worktree " + path + "\nbranch refs/heads/" + branch + "\n";

function host() {
  const labels = [], names = [], clicks = new Map(), storage = new Map(), tasks = [], timers = [], shared = new Map();
  const tips = [], images = [];
  function element(path) {
    if (typeof path === "string" && path.endsWith(".svg")) images.push(path);
    let id;
    const el = strict({}, { get: (_, method) => (...args) => {
      if (method === "id") id = args[0];
      if (method === "tooltip") tips.push(args[0]);
      if (method === "accessibility_label") names.push(String(args[0]));
      if (method === "child" && ["string", "number"].includes(typeof args[0])) labels.push(String(args[0]));
      if (method === "on_click") clicks.set(id, args[0]);
      return el;
    } });
    return el;
  }
  const cx = {
    focus_handle: () => ({ release() {}, focus() {} }), spawn(fn) { tasks.push(fn(cx)); }, sleep: async () => {}, notify() {}, stop_propagation() {},
    timer: { every(ms, fn) { timers.push({ ms, fn }); } },
  };
  const h = {
    terms: [], tickets: [{ ...ticket }], git: main + linked, commands: [], storage, shared, tips, names, labels, images,
    async drain() { while (tasks.length) await tasks.shift(); },
    async tick(ms) {
      for (const timer of timers) if (timer.ms === ms) timer.fn(cx);
      await h.drain();
    },
    render() {
      labels.length = tips.length = names.length = 0;
      clicks.clear();
      h.feed.renderHead(palette("dark"));
      return labels.slice();
    },
    // What an icon says: a row in review has no word, its icon names the state.
    shows(name) { h.render(); return names.some(said => said === name || said.startsWith(name + ",")); },
    click(id = "director-review-T-1") { assert.ok(clicks.has(id), id); clicks.get(id)({}, cx); },
    async openFiles() {
      const files = new FilesPart(newView());
      files.watch = () => {};
      files.measure = async root => ({ root });
      files.init(cx);
      await h.drain();
      return files;
    },
  };
  const imports = {
    ...directorHost(element, undefined, undefined, { readTextFile: async path => h.teams?.[path] ?? null }),
    openOverlay: overlay => { h.overlay = overlay; },
    readTextFile: async path => h.files?.[path] ?? null,
    Textarea: { new: element }, Popup: { new: element }, ScrollHandle: { new: element },
    ...terms, openEditor: (path, ctx) => { h.editor = { path, ctx }; },
    View: class {}, image: element, svg: element, div: element, h_flex: element, v_flex: element,
    props: () => h.dialogProps || ({ space: "s", folder: "/repo/sub", part: "head", slot: "feed" }),
    spaces: () => [{ id: "s", active: true, tabs: [{ id: "tab", active: true }] }],
    panes: () => [{ mod: "director", tab: "tab", pane: "bar" }], terminals: () => h.terms,
    window: () => ({ visible: true }), checking: () => false, appHome: () => "/app",
    shared: key => shared.get(key), setShared: (key, value) => shared.set(key, value),
    localStorage: { getItem: key => storage.get(key), setItem: (key, val) => storage.set(key, val) },
    async exec(cmd, args) {
      h.commands.push([cmd, ...args]);
      if (args[0]?.endsWith("/director-dev")) return h.notesCommand?.(args) ?? { code: 0, stdout: "/private" };
      if (args[1] === "report") return { code: 0, stdout: JSON.stringify({
        root: "/repo", report: "/repo/.director/runs/readme-overview/audit.md", token: "token"
      }) };
      if (cmd === "env") return { code: 0, stdout: h.git };
      if (args[1] === "board" && !h.error) return { code: 0, stdout: JSON.stringify({ tickets: h.tickets }) };
      return { code: 1, stderr: "unreadable" };
    },
  };
  const tickets = load("tickets", "({ TicketsPart, ticketCommand, ticketQueue, readBoard, listTickets })", imports);
  const notes = load("notes", "({ NotesPart, notesDialog })", { ...imports, ...tickets, worktreeList: git.worktreeList });
  const FilesPart = load("files", "FilesPart", { ...imports, ...tickets, ...git, ...notes });
  const { Director, live, devCounts, ticketMessage, pageState } = load("main", "({ Director, live, devCounts, ticketMessage, pageState })",
    { ...imports, ...tickets, worktreeList: git.worktreeList, FilesPart, WorkflowsPart: class { init() {} } });
  const newView = () => Object.assign(new Director(), { spaceId: "s", project: "/repo", settingsError: true });
  h.teamPath = imports.teamPath;
  h.ticketMessage = ticketMessage;
  // What the bar says about a page.
  h.pageState = id => pageState(h.main, { id, tip: "Calm" });
  h.cx = cx;
  h.dialog = input => {
    const view = newView();
    view.notesPart = new notes.NotesPart(view, h.dialogProps);
    Object.assign(view.notesPart, { input, notes: h.notes });
    view.renderInbox(palette("dark"));
    return view;
  };
  h.pollInboxes = () => h.main.pollInboxes(cx);
  h.main = newView();
  h.main.live = {};
  live.set("s", h.main.live);
  h.feed = newView();
  h.feed.loadSettings = async () => {};
  h.feed.init({}, cx);
  h.counts = () => devCounts(h.feed.devs(h.terms)).tip;
  return h;
}

test("a live card takes precedence until exit, then only live teammates count", async () => {
  const h = host();
  const dev = liveDev(ticket.dev);
  h.terms.push(dev, { ...dev, address: "t2", status: "blocked", labels: { ...dev.labels, "director.slug": "other" } });
  await h.tick(2000);
  h.render();
  assert.throws(() => h.click());
  h.click("director-dev-t1");
  assert.equal(h.shared.get("director.pick").terminal, "t1");
  dev.state = "exited";
  const labels = h.render();
  for (const text of [`${ticket.id} · ${ticket.dev}`, ticket.title, "In review", "1 dev · 1 waiting", "Needs lead", "Needs attention"])
    assert.ok(labels.includes(text), text);
  h.click();
  assert.equal(h.counts(), "1 dev · 0 working · 1 waiting");
  h.terms = [];
  assert.ok(!h.render().includes("No dev running"));
  assert.equal(h.counts(), "0 devs · 0 working · 0 waiting");
});

test("dev numbers lead live, opened and review cards without changing counts or branch selection", async () => {
  const h = host(), dev = liveDev(ticket.dev);
  dev.labels["director.task"] = "Update README";
  dev.labels["director.number"] = "2";
  h.terms = [dev];
  h.tickets = [{ ...ticket, dev_number: 7 }];
  await h.tick(2000);
  const who = start => h.render().some(text => text.startsWith(start));
  assert.ok(who("Dev #2 · T-1 · readme-overview"));
  assert.ok(h.labels.includes("1 dev · 1 working"));
  assert.ok(h.names.some(name => name.startsWith("Dev #2 · Add overview. Working")));
  h.feed.shownDev = () => dev.address;
  assert.ok(who("Dev #2 · T-1"));
  h.click("director-back");
  assert.equal(h.shared.get("director.pick").terminal, null);
  h.feed.shownDev = () => null;
  delete dev.labels["director.number"];
  assert.ok(who("Dev #7 · T-1"));
  dev.state = "exited";
  assert.ok(who("T-1 · readme-overview"));
  assert.ok(h.tips.includes("Last: Dev #7 · readme-overview"));
  assert.ok(h.labels.includes(ticket.title));
  assert.ok(h.labels.includes("0 devs"));
  h.click();
  assert.equal(h.main.live.review.branch, branch);

  h.tickets[0].dev_number = -1;
  await h.tick(2000);
  assert.ok(who("T-1 · readme-overview"));
  dev.state = "live";
  dev.labels["director.number"] = "2x";
  assert.ok(h.render().includes(ticket.title));
});

test("the Board count shares the Devs and Files polls and counts only open tickets", async () => {
  const h = host();
  const count = () => h.pageState("board").count;
  h.tickets = ["todo", "backlog", "done", "canceled"].map((status, i) =>
    ({ ...ticket, id: "T-" + (i + 1), status, notify_lead: "comment" }));
  await h.tick(2000);
  assert.equal(count(), 2);
  assert.equal(h.commands.length, 1);
  h.tickets = [];
  await h.tick(2000);
  assert.equal(count(), null, "zero is not written");
  assert.equal(h.pageState("board").tip, "0 open tickets");
  h.error = true;
  await h.tick(2000);
  assert.equal(count(), "!");
  h.error = false;
  h.tickets = [ticket];
  const files = await h.openFiles();
  assert.equal(count(), 1);
  h.commands.length = 0;
  files.tickets.open = [];
  assert.equal(count(), null);
  await h.tick(2000);
  assert.deepEqual(h.commands, []);
});

test("hidden Files opens on the Git path, even if Tickets was saved and the feed is rebuilt", async () => {
  const h = host();
  h.main.setFilesWanted(false);
  h.storage.set("director.files.tab.s", "tickets");
  await h.tick(2000);
  assert.ok(h.shows("In review"));
  assert.deepEqual(h.commands[0].slice(2), ["board", "--root", "/repo/sub", "--queue", "/app/data/director/ticket-queue.json", "--done", "0"]);
  h.click();
  assert.equal(h.main.chosen([]), undefined);
  assert.ok(h.main.filesWanted());
  assert.equal(h.shared.has("director.pick"), false);
  await h.feed.close();
  const files = await h.openFiles();
  assert.equal(files.sel, path);
  assert.equal(files.showTickets, false);
  assert.equal(h.storage.get(files.tabKey), "files");
  assert.equal(JSON.parse(h.storage.get("director.files.view"))["/repo/sub"].sel, path);
});

test("open Files supplies the board without duplicate reads and switches from Tickets just once", async () => {
  const h = host(), files = await h.openFiles();
  assert.equal(files.sel, "/repo");
  h.commands.length = 0;
  await h.tick(2000);
  assert.deepEqual(h.commands, []);
  assert.ok(h.shows("In review"));
  files.tab = "tickets";
  h.click();
  await h.tick(500);
  assert.equal(files.sel, path);
  assert.equal(files.showTickets, false);
  files.sel = "/repo";
  await h.tick(500);
  assert.equal(files.sel, "/repo");
  files.tickets.open = [];
  await h.tick(2000);
  assert.ok(h.render().includes("No dev running"));
});

test("a click in the Files view checks the branch again and never selects a reused path", async () => {
  const h = host(), files = await h.openFiles();
  await h.tick(2000);
  h.render();
  h.git = main + linked.replace(branch, "unrelated");
  h.click();
  await h.tick(500);
  assert.equal(files.sel, "/repo");
  await h.tick(2000);
  assert.ok(h.render().includes("No dev running"));
  await files.close();
  h.git = main + linked;
  await h.tick(2000);
  assert.ok(h.shows("In review"));
});

test("only review tickets with a checked-out dev branch survive refresh", async () => {
  const h = host();
  h.tickets.push({ ...ticket, id: "T-2", dev: null }, { ...ticket, id: "T-3", dev: "missing" });
  await h.tick(2000);
  h.render();
  assert.equal(h.names.filter(x => x === "In review").length, 1);
  for (const git of [main, main + linked + "prunable missing\n", main + linked.replace(branch, ticket.dev), linked]) {
    h.git = git;
    await h.tick(2000);
    assert.ok(h.render().includes("No dev running"));
  }
  h.git = main + linked;
  for (const status of ["todo", "done"]) {
    h.tickets = [{ ...ticket, status }];
    await h.tick(2000);
    assert.ok(h.render().includes("No dev running"));
  }
  h.tickets = [ticket];
  await h.tick(2000);
  assert.ok(h.shows("In review"));
  h.error = true;
  await h.tick(2000);
  assert.equal(h.pageState("board").count, "!");
  assert.ok(h.shows("In review"), "one failed read keeps the last cards");
  await h.tick(2000);
  assert.ok(h.render().includes("No dev running"));
});

test("a review does not list the worktrees again while they stay, and one that goes or changes branch shows at once", async () => {
  const h = host(), dir = "/repo/.git/worktrees/linked", head = `ref: refs/heads/${branch}\n`;
  const lists = () => h.commands.filter(command => command.includes("worktree")).length;
  for (const link of [dir, "../../repo/.git/worktrees/linked"]) {
    h.git = main + linked;
    h.files = { [path + "/.git"]: `gitdir: ${link}\n`, [(link === dir ? "" : path + "/") + link + "/HEAD"]: head };
    await h.tick(2000);
    h.commands.length = 0;
    for (let i = 0; i < 3; i++) await h.tick(2000);
    assert.equal(lists(), 0);
    h.render();
    assert.ok(h.shows("In review"));
  }
  h.files = { [path + "/.git"]: `gitdir: ${dir}\n`, [dir + "/HEAD"]: "ref: refs/heads/other\n" };
  h.git = main + linked.replace(branch, "other");
  await h.tick(2000);
  assert.ok(h.render().includes("No dev running"), "another branch");
  h.git = main + linked;
  h.tickets = [{ ...ticket, dev: "missing" }, ticket];
  h.files[dir + "/HEAD"] = head;
  await h.tick(2000);
  h.render();
  assert.ok(h.shows("In review"), "the reviews changed");
  h.files = {};
  h.git = main;
  await h.tick(2000);
  assert.ok(h.render().includes("No dev running"), "removed");
});

function liveDev(slug, project = "/repo") {
  return { address: "t1", state: "live", status: "working", name: "dr-short",
    labels: { "director.role": "dev", "director.project": project, "director.task": "Test task", "director.slug": slug } };
}

test("the Devs board poll shows the latest report for a live project slug, including blocked work", async () => {
  const h = host();
  h.terms = [liveDev(ticket.dev), { ...liveDev("elsewhere", "/other"), address: "t2" }];
  const at = new Date(Date.now() - 5 * 60000).toISOString();
  const report = { ...ticket, status: "blocked", progress: 40, progress_at: at };
  h.tickets = [report, { ...report, id: "T-2", dev: "elsewhere", progress: 98 },
    { ...report, id: "T-3", dev: "short", progress: 50 },
    { ...report, id: "T-4", status: "doing", progress: 10, progress_at: new Date(Date.now() - 600000).toISOString() }];
  await h.tick(2000);
  assert.deepEqual(h.commands.map(args => args[2]), ["board"]);
  const labels = h.render();
  // Stopped assignments keep their reports in rows of their own, never on a reused terminal.
  assert.deepEqual(labels.filter(x => x.endsWith("%")), ["40%", "98%", "50%"]);
  assert.ok(labels.some(x => x.startsWith("T-1 · readme-overview")) && !labels.some(x => x.includes("T-4")));
  assert.ok(h.tips.includes("Reported 5 min ago"));
  h.click("director-dev-t1");
  assert.equal(h.shared.get("director.pick").terminal, "t1");

  // Switching projects replaces the space's board before the new project's first poll.
  h.main.live.folder = h.feed.project = "/other";
  h.main.live.review = {};
  h.terms = [liveDev(ticket.dev, "/other")];
  assert.ok(!h.render().includes("40%"));
});

test("progress uses the open Files cache, supports zero and clears stale or ineligible reports", async () => {
  const h = host();
  h.terms = [liveDev(ticket.dev)];
  h.tickets = [{ ...ticket, status: "doing", progress: 0 }];
  const files = await h.openFiles();
  h.commands.length = 0;
  await h.tick(2000);
  assert.ok(h.render().includes("0%"));
  assert.ok(!h.tips.some(x => x.startsWith("Reported")));
  const active = files.tickets.open[0];
  // The ticket view supplies blocked tickets in the same open list as doing.
  active.status = "blocked";
  active.progress = 1;
  active.progress_at = new Date().toISOString();
  await h.tick(2000);
  assert.ok(h.render().includes("1%"));
  assert.ok(h.tips.includes("Reported just now"));
  active.progress = 100;
  await h.tick(2000);
  assert.ok(h.render().includes("100%"));
  files.tickets.open = [{ ...active, status: "review" }];
  assert.ok(!h.shows("In review"));
  h.terms[0].status = "idle";
  await h.tick(2000);
  assert.ok(h.shows("In review") && h.labels.includes("100%"));
  for (const change of [{ progress: null }, { progress: "40" }, { progress: -1 }, { progress: 101 },
    { status: "todo" }, { status: "canceled" }, { status: "done" }]) {
    files.tickets.open = [{ ...active, ...change }];
    await h.tick(2000);
    assert.ok(!h.render().some(x => x.endsWith("%")));
  }
  files.tickets.open = [active];
  files.tickets.error = "read failed";
  await h.tick(2000);
  assert.ok(!h.render().includes("100%"));
  assert.deepEqual(h.commands, []);
});

test("Decisions waits for the user on open questions only, even on closed tickets", async () => {
  const h = host();
  h.tickets = [{ ...ticket, status: "done", decisions: [
    { id: "D-1", status: "open", linked_tickets: [ticket.id] },
    { id: "D-2", status: "deferred", linked_tickets: [ticket.id] },
  ] }];
  await h.tick(2000);
  const state = () => h.pageState("decisions"), one = { count: 1, waiting: true, tip: "1 decision needs you" };
  assert.deepEqual(state(), one);
  h.tickets[0].decisions[0].status = "answered";
  await h.tick(2000);
  assert.deepEqual(state(), { tip: "Calm" });
  h.tickets[0].decisions[1].status = "open";
  const files = await h.openFiles();
  assert.equal(files.tickets.pendingDecision(ticket).id, "D-2");
  assert.deepEqual(state(), one);
});

test("report actions survive live devs, absent branches and hidden Files without showing a diff", async () => {
  const h = host();
  h.tickets = [{ ...ticket, kind: "investigation" }];
  h.git = main;
  h.terms = [liveDev(ticket.dev)];
  await h.tick(2000);
  assert.deepEqual(h.commands.map(args => args[2]), ["board"]);
  assert.ok(h.render().includes("Open report") && h.labels.includes("Implement"));
  assert.ok(!h.labels.includes(branch));
  h.click("director-tickets-T-1-report");
  await h.drain();
  assert.equal(h.editor.path, "/repo/.director/runs/readme-overview/audit.md");
  assert.equal(h.editor.ctx.root, "/repo");
  h.terms = [];
  h.git = main + linked;
  await h.openFiles();
  await h.tick(2000);
  h.render();
  assert.equal(h.names.filter(x => x === "In review").length, 1);
  assert.ok(!h.labels.includes(branch));
  h.click("director-tickets-T-1-implement");
  await h.drain();
  assert.ok(h.render().includes("Confirm"));
  assert.ok(!h.commands.some(args => args[2] === "implement"));
  const message = h.ticketMessage({ kind: "implement", id: ticket.id, title: "Trace\nissue" });
  assert.match(message, /user approved implementation of T-1/);
  assert.ok(message.includes("--if-clean") && !message.includes("\n"));
});

test("the inbox count opens a private list, separate from the terminal click, and edits stay bound", async () => {
  const h = host();
  h.terms = [liveDev(ticket.dev)];
  h.notes = ["done", "cancelled", "read", "pending", "pending"].map((state, index) =>
    ({ id: index + 1, state, text: "instruction " + index, at: Date.now() }));
  h.main.live.inboxes = { root: "/repo", notes: new Map([[ticket.dev, h.notes]]) };
  assert.ok(h.render().includes("2") && h.tips.includes("2 notes pending / 1 read"));
  h.click("director-dev-t1-notes");
  assert.equal(h.shared.get("director.pick"), undefined);
  assert.equal(h.overlay.props.slug, ticket.dev);
  assert.equal(h.overlay.props.folder, "/repo");
  h.dialogProps = h.overlay.props;
  h.main.live.folder = "/another-project";
  let value = "--a note\nwith two lines";
  let typing = 0;
  const dialog = h.dialog({ value: () => value, set_value: v => { value = v; }, focus: () => { typing++; } });
  assert.ok(h.labels.includes("instruction 4"));
  assert.equal(h.commands.length, 0);
  h.click("director-note-add");
  h.click("director-note-add");
  await h.drain();
  assert.deepEqual([value, typing], ["", 1], "the cursor is back in the empty field");
  h.click("director-note-cancel-4");
  await h.drain();
  h.click("director-note-read-5");
  await h.drain();
  h.click("director-note-done-3");
  await h.drain();
  const changes = h.commands.filter(args => !args.includes("--path"));
  assert.deepEqual(changes.map(args => args.slice(2)), [
    ["note", "--root", "/repo", "--data", "/app/data/director", ticket.dev, "--", "--a note\nwith two lines"],
    ["note", "--root", "/repo", "--data", "/app/data/director", ticket.dev, "--cancel", "4"],
    ["inbox", "--root", "/repo", "--data", "/app/data/director", ticket.dev, "--read", "5"],
    ["inbox", "--root", "/repo", "--data", "/app/data/director", ticket.dev, "--done", "3"],
  ]);
  h.notesCommand = () => ({ code: 1, stderr: "write failed" });
  value = "keep this";
  h.click("director-note-add");
  await h.drain();
  assert.equal(value, "keep this");
  assert.equal(dialog.notesPart.error, "write failed");
});

test("inbox poll requires continuous idle on one local launch and turn, independently of lead wakes", async t => {
  const h = host();
  let time = 10000;
  t.mock.method(Date, "now", () => time);
  Object.assign(h.main, { ready: true, settingsError: false, mine: () => true, roles: () => ({ lead: { watch: false } }) });
  const dev = { ...liveDev("one"), name: "dr-one", created_ms: 10, turn: 1, foreground: { pid: 80 } };
  Object.assign(dev.labels, { "director.instance": "launch", "director.task": "One" });
  h.terms = [dev];
  h.files = { "/private/one.json": JSON.stringify({ root: "/repo", version: 1, slug: "one",
    notes: [{ id: 1, state: "pending", at: 20, text: "do not paste" }] }) };
  const poll = async n => {
    for (let i = 0; i < n; i++) { h.pollInboxes(); await h.drain(); time += 500; }
  };
  const sends = () => h.commands.filter(cmd => cmd.includes("--deliver"));
  await poll(5);
  dev.status = "idle";
  await poll(2);
  dev.status = "blocked";
  await poll(1);
  dev.status = "idle";
  await poll(2);
  dev.turn++;
  await poll(2);
  dev.labels["director.instance"] = "replacement";
  await poll(2);
  dev.machine = "remote";
  await poll(4);
  delete dev.machine;
  dev.status = "idle";
  assert.equal(sends().length, 0);
  await poll(6);
  assert.equal(sends().length, 1);
  assert.deepEqual(JSON.parse(sends()[0].at(-1)), { address: "t1", instance: "replacement",
    created_ms: 10, turn: 2, pid: 80 });
  assert.ok(!JSON.stringify(sends()).includes("do not paste"));
  assert.equal(h.commands.filter(cmd => cmd.includes("--path")).length, 1);
});

test("an unread chat mention wakes an idle dev like a note, once and without its text", async t => {
  const h = host();
  let time = 10000;
  t.mock.method(Date, "now", () => time);
  Object.assign(h.main, { ready: true, settingsError: false, mine: () => true, roles: () => ({ lead: { watch: false } }) });
  const dev = { ...liveDev("one"), name: "dr-one", status: "idle", created_ms: 10, turn: 1, foreground: { pid: 80 } };
  Object.assign(dev.labels, { "director.instance": "launch", "director.task": "One" });
  h.terms = [dev];
  const wake = { to: "dev:one", chat: "C-1", n: 2, at: 20 };
  const sends = () => h.commands.filter(cmd => cmd.includes("--deliver")).length;
  const path = h.teamPath("/repo").replace("/team/", "/chat/").replace(".json", "/wake.json");
  const poll = async (wakes, root = "/repo") => {
    h.commands.length = 0;
    h.files = { [path]: JSON.stringify({ version: 1, root, wakes }) };
    for (let i = 0; i < 8; i++) { h.pollInboxes(); await h.drain(); time += 500; }
    return sends();
  };
  assert.ok(await poll([wake]) > 0);
  dev.status = "done"; // finished, and nobody looked at it
  assert.ok(await poll([wake]) > 0);
  dev.status = "blocked";
  assert.equal(await poll([wake]), 0);
  dev.status = "idle";
  assert.equal(await poll([{ ...wake, reminded: true }]), 0);
  assert.equal(await poll([{ ...wake, attempts: 3 }]), 0);
  assert.equal(await poll([{ ...wake, at: 5 }]), 0); // before this launch
  assert.equal(await poll([{ ...wake, to: "dev:two" }, { ...wake, to: "lead" }]), 0);
  assert.equal(await poll([wake], "/other"), 0);
});

test("CI stays visible on review cards after worktree cleanup and links directly to the check", async () => {
  const h = host(), link = "https://github.com/acme/shop/actions/runs/7";
  h.git = main;
  h.tickets[0].dev_number = 2;
  h.tickets[0].ci = { state: "failed", revision: "a".repeat(40), failures: [{ name: "Unit tests", link }] };
  await h.tick(2000);
  assert.ok(h.render().includes("CI failed"));
  assert.ok(h.tips.some(tip => tip.includes("Target aaaaaaa")) && h.shows("In review"));
  assert.ok(h.tips.includes("Last: Dev #2 · readme-overview"));
  h.click("director-tickets-T-1-ci-dev");
  await h.drain();
  assert.equal(h.commands.at(-1).at(-1), link);
  h.tickets[0].ci = { state: "not_followed", revision: "b".repeat(40) };
  await h.tick(2000);
  assert.ok(h.render().includes("CI not followed"));
  assert.ok(!h.tips.some(tip => tip.includes(link)));
});

test("choices of the lead never make Decisions wait for the user", async () => {
  const h = host();
  const choice = { status: "decided_by_lead" };
  h.tickets = [{ ...ticket, status: "done", decisions: [choice, { status: "reverted" }] }];
  await h.tick(2000);
  assert.deepEqual(h.pageState("decisions"), { tip: "Calm" });
  choice.acknowledged_at = "2026-12-20T13:00:00Z";
  await h.tick(2000);
  assert.deepEqual(h.pageState("decisions"), { tip: "Calm" });
});

test("Board, List and Files share the verified live number and task and reject a reused instance", async () => {
  const h = host(), dev = liveDev(ticket.dev);
  Object.assign(dev.labels, { "director.number": "7", "director.task": "Fix login", "director.instance": "first" });
  h.terms = [dev];
  h.tickets = [{ ...ticket, dev_number: 2, dev_instance: "first" }];
  const files = await h.openFiles();
  files.tab = "tickets";
  Object.assign(h.main, { part: "main", ready: true });
  h.main.loadPages(h.cx);
  const { board } = h.main;
  board.poll(h.cx);
  await h.drain();
  const render = () => {
    h.labels.length = h.tips.length = 0;
    for (const boardView of ["board", "list"]) {
      board.view.boardView = boardView;
      h.images.length = 0;
      h.main.renderPage(palette("dark"));
    }
    files.render(palette("dark"), h.cx);
    assert.ok(h.labels.includes(ticket.title));
  };
  render();
  assert.equal(h.tips.filter(tip => tip.includes("Dev #7 · readme-overview · working\nFix login")).length, 2);
  const sig = files.devSig();
  dev.labels["director.instance"] = "replacement";
  assert.notEqual(files.devSig(), sig);
  render();
  assert.equal(h.tips.filter(tip => /last: Dev #2/i.test(tip)).length, 2);
  assert.ok(!h.labels.includes("Dev #7") && !h.tips.some(t => t.includes("Fix login")));
  await h.tick(2000);
  assert.ok(h.shows("In review"));
});

test("the team separates ticket waits, queued requests, startup and stopped work from live counts", async () => {
  const h = host();
  h.tickets = [
    { ...ticket, dev: null, status: "todo", notify_queued: true, notify_lead: "new" },
    { ...ticket, id: "T-2", dev: "start", status: "doing", created_at: new Date().toISOString() },
    { ...ticket, id: "T-3", dev: "gone", status: "doing", progress: 35, dev_number: 4 },
    { ...ticket, id: "T-4", status: "blocked", waiting_on: ["T-5"] },
  ];
  await h.tick(2000);
  for (const label of ["Waiting for the lead to pick it up", "Starting", "Stopped", "35%", "Waiting for T-5", "Needs attention", "Waiting to start"])
    assert.ok(h.render().includes(label), label);
  assert.ok(h.tips.includes("Last: Dev #4 · gone"));
  assert.equal(h.counts(), "0 devs · 0 working · 0 waiting");
  h.terms = [liveDev("start"), { ...liveDev(ticket.dev), address: "t2", status: "blocked" }];
  await h.tick(2000);
  assert.ok(!h.render().includes("Starting") && h.labels.includes("Waiting for T-5"));
  h.terms = [];
  await h.tick(2000);
  assert.equal(h.render().filter(x => x === "Stopped").length, 2);
  h.tickets = [];
  await h.tick(2000);
  assert.ok(h.render().some(text => text.includes("first goal")));
});

test("disconnection is scoped to the local launch and never offers to attach a stale terminal", async () => {
  const h = host(), lost = liveDev(ticket.dev);
  lost.state = "disconnected";
  lost.labels["director.instance"] = "old";
  h.terms = [lost];
  h.tickets = [{ ...ticket, dev_instance: "old", status: "doing" }];
  await h.tick(2000);
  assert.ok(h.render().includes("Disconnected"));
  assert.equal(h.counts(), "0 devs · 0 working · 0 waiting");
  assert.ok(!h.labels.some(label => label.includes("terminal")));
  lost.labels["director.instance"] = "another";
  assert.ok(h.render().includes("Stopped"));
  lost.labels["director.instance"] = "old";
  lost.machine = "remote";
  assert.ok(h.render().includes("Stopped"));
});

test("a dev running as a teammate shows their name and picture on its card", async () => {
  const h = host(), dev = liveDev(ticket.dev);
  dev.labels["director.number"] = "2";
  dev.labels["director.member"] = "mia";
  h.terms = [dev];
  h.teams = { [h.teamPath("/repo")]: JSON.stringify({ members: [{ id: "mia", name: "Mia", role: "Frontend",
    avatar: { kind: "preset", id: "owl", color: "#5B8DEF" } }] }) };
  await h.tick(2000);
  h.images.length = 0;
  assert.ok(h.render().some(text => text.startsWith("Mia · T-1")), h.labels.join("|"));
  assert.ok(h.images.some(path => path.endsWith("avatars/owl.svg")));
  delete dev.labels["director.member"];
  h.images.length = 0;
  assert.ok(h.render().some(text => text.startsWith("Dev #2 · T-1")));
  assert.ok(!h.images.some(path => path.includes("avatars/")));
});
