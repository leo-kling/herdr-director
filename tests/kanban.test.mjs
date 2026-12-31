// How tickets are read, sorted and followed, and the ticket open in the side panel, with a fake Herdr host.
// The Board and the List: board.test.mjs. The ticket page: ticket_page.test.mjs. The list of the side panel: editor_files.test.mjs.
import test from "node:test";
import { boardPages, devEngine, devTerminalName, motionMs, validDevSlug } from "../mods/director/director.js";
import assert from "node:assert/strict";
import { ago, duration } from "../mods/director/terms.js";
import { boardFile, descendants, earlier, eventsFile, host, ids, load, privateDir, ticket, tickets, today } from "./ticket-host.js";

const { saveArgs, sortTickets, listTickets, overEstimate, ticketProgress,
  commentRequired, commentError } = load("tickets", `({ saveArgs, sortTickets, listTickets,
    overEstimate, ticketProgress, commentRequired, commentError })`, { boardPages });
test("durations hide zero spent, shorten whole hours and flag only time over a known estimate", () => {
  assert.deepEqual([undefined, null, 0, 1, 59, 60, 65, 125].map(minutes => duration(minutes)),
    ["", "", "", "1 min", "59 min", "1 h", "1 h 5 min", "2 h 5 min"]);
  for (const [estimate_min, spent_min] of [[undefined, 14], [null, 14], [20, null], [20, 19], [20, 20]])
    assert.equal(overEstimate({ estimate_min, spent_min }), false);
  assert.equal(overEstimate({ estimate_min: 20, spent_min: 21 }), true);
});

const devReport = { assignee: "dev", dev: "fix", progress_by: "dev", progress_dev: "fix", progress_round: 1 };

test("only doing and blocked show numeric progress from the current dev and round, including zero", () => {
  for (const status of ["doing", "blocked"]) {
    for (const progress of [0, 40, 100]) assert.equal(ticketProgress({ ...devReport, status, progress }), progress);
    for (const progress of ["40", undefined, null]) assert.equal(ticketProgress({ ...devReport, status, progress }), null);
  }
  for (const status of ["backlog", "todo", "review", "done", "canceled"])
    assert.equal(ticketProgress({ ...devReport, status, progress: 40 }), null);
  for (const change of [{ dev: "other" }, { dev: null }, { assignee: "lead" }, { progress_by: undefined },
    { progress_dev: undefined }, { progress_round: undefined }, { dev_round: 2 }])
    assert.equal(ticketProgress({ ...devReport, status: "doing", progress: 100, ...change }), null);
  assert.equal(ticketProgress({ ...devReport, status: "doing", progress: 35, dev_round: 2, progress_round: 2 }), 35);
});

test("only moving into blocked or canceled requires a fresh comment", () => {
  for (const target of ["blocked", "canceled"]) {
    assert.ok(commentRequired("doing", target));
    assert.ok(commentError("  \n ", "doing", target));
    assert.equal(commentError(" reason ", "doing", target), null);
    assert.equal(commentRequired(target, target), false);
    assert.equal(commentRequired(target, "todo"), false);
  }
  assert.ok(commentRequired("blocked", "canceled"));
  assert.equal(commentError("  " + "😀".repeat(4000)), null);
  assert.ok(commentError("a".repeat(4001)));
});

test("List keeps pending cancellations until delivery, excluding unqueued events", () => {
  const items = sortTickets([ticket(1, "blocked"), ticket(2, "canceled"), ticket(3, "done"),
    ticket(4, "canceled", { notify_lead: "cancel", notify_queued: true }),
    ticket(5, "canceled", { notify_lead: "cancel", notify_queued: false })]);
  assert.deepEqual(ids(listTickets(items, false)), ["T-1", "T-4"]);
  assert.deepEqual(ids(listTickets(items, true)), ["T-1", "T-5", "T-4", "T-3", "T-2"]);
});

test("NOW first, then status group, priority and the order of the file, without changing input", () => {
  const input = [...tickets, ticket(5, "done", { priority: "now" }),
    ticket(6, "review"), ticket(7, "doing"), ticket(8, "blocked", { created_at: earlier }), ticket(9, "blocked"), ticket(13, "todo", { priority: "high" })];
  const sorted = sortTickets(Object.freeze(input));
  assert.deepEqual(ids(sorted), ["T-12", "T-3", "T-5", "T-8", "T-9", "T-6", "T-7",
    "T-13", "T-2", "T-10", "T-11", "T-1", "T-4"]);
});

test("the side panel draws the open ticket or the new one, whatever page the Board shows", async () => {
  const h = host();
  h.storage.set("director.tickets.view./repo", JSON.stringify({ board: true, columns: [], onlyNow: true }));
  for (const layout of [undefined, "panel"]) {
    await h.open(layout, "T-1");
    assert.ok(h.elements.has("ticket-composer") && h.labels.includes("Task 1") && !h.elements.has("tickets-page"));
    await h.key("escape");
    assert.equal(h.part.form, null, "Files draws its list again");
    h.part.newTicket(h.cx);
    await h.render();
    assert.ok(h.elements.has("ticket-new-title") && !h.elements.has("tickets-page"));
    await h.key("escape");
    assert.equal(h.part.form, null);
  }
  h.part.setView({ showDone: true }, h.cx);
  const saved = JSON.parse(h.storage.get(h.part.viewKey));
  assert.ok(saved.showDone && !("board" in saved));
});

test("an unnumbered dev uses the engine badge when known and the team icon otherwise", async () => {
  const h = host();
  h.items = [ticket(1, "doing", devReport)];
  await h.open("panel", "T-1");
  assert.ok(h.icons.includes("mods/director/brand/slashes.svg"));
  Object.assign(h.live.get("fix"), { engine: null, state: "working" });
  h.draw();
  assert.ok(h.icons.includes("mods/director/brand/team.svg"));
  assert.ok(!h.icons.includes("mods/director/brand/slashes.svg"));
});

test("the open ticket prefers the live dev number and keeps the ticket number after exit", async () => {
  const h = host();
  h.items = [ticket(1, "doing", { ...devReport, dev_number: 2, progress: 40, progress_at: today })];
  const terminal = h.live.get("fix");
  Object.assign(terminal, { number: "7", task: "Fix login" });
  await h.open("panel", "T-1");
  assert.ok(!h.labels.includes("Dev #2") && !h.labels.includes("Fix login"));
  assert.equal(h.labels.filter(s => s === "Dev #7").length, 1);
  assert.equal(h.icons.filter(path => path.endsWith("/slashes.svg")).length, 1);
  assert.equal(h.tips.filter(s => s === "Owner: Dev\nNow: unknown\nLast dev: Dev #7 · fix · idle\nFix login\nEngine: Codex").length, 1);
  terminal.number = "0";
  await h.render();
  assert.equal(h.labels.filter(s => s === "Dev #2").length, 1);
  assert.equal(h.icons.filter(path => path.endsWith("/slashes.svg")).length, 1);
  h.live.clear();
  await h.render();
  assert.ok(h.tips.includes("Owner: Dev\nNow: unknown\nlast: Dev #2 · fix · stopped"));
  assert.ok(h.has("Dev #2", "stopped"));

});

test("dev numbers preserve other owners and legacy tickets fall back to their slug", async () => {
  const h = host(), { ticketDev } = load("tickets", "({ ticketDev })", h.imports);
  await h.open("board");
  const tip = (...item) => ticketDev({}, ticket(...item), h.live, h.part).tip;
  assert.equal(tip(1, "review", { assignee: "user", dev: "fix", dev_number: 4 }), "Owner: You\nNow: unknown\nLast dev: Dev #4 · fix · idle\nEngine: Codex");
  assert.equal(tip(2, "review", { assignee: "dev", dev: "old", dev_number: -1 }), "Owner: Dev\nNow: unknown\nLast dev: Dev · old · stopped");
  assert.equal(tip(3, "done", { assignee: "dev", dev: "archive", dev_number: 9 }), "Owner: Dev\nNow: unknown\nlast: Dev #9 · archive · stopped");
});

test("the time of the last good read is written like the other dates", async () => {
  const h = host();
  h.now = new Date(2026, 11, 4, 9, 5, 7).getTime();
  await h.open("board");
  h.items = null;
  h.part.refresh(h.cx);
  await h.render();
  assert.match(h.part.error, /^Cannot read tickets\.json: .* · Last sync Dec 4, 09:05$/);
});

const thread = [
  { by: "lead", at: earlier, text: "Check the build" },
  { by: "dev", at: today, text: "Missing key\nSee logs" },
];

const worker = { name: "dr-fix", state: "live", status: "working", address: "t2",
  labels: { "director.role": "dev", "director.project": "/repo", "director.task": "Fix login",
    "director.slug": "fix", "director.instance": "first" } };

test("add without a status leaves the default to the CLI", () => {
  const args = saveArgs("/repo", null, { title: "Ship", assignee: "dev" }, "/queue");
  assert.ok(!args.some(arg => arg.startsWith("--status")));
});

const decision = { id: "D-1", question: "Which format?", kind: "user_choice", status: "open", revision: 3,
  options: [{ label: "CSV", cost: "Plain text" }, { label: "XLSX", cost: "Two days" }],
  recommended: "CSV", why: "Already supported", linked_tickets: ["T-4"], wait: true };

test("a card says what it waits for and its ticket leads to the page of the decision", async () => {
  const h = host(), shown = [];
  h.items = [ticket(4, "todo", { decisions: [decision], waiting_on: ["D-1"] })];
  await h.open("board");
  assert.ok(h.labels.includes("Needs your answer"));
  h.part.owner = { ...h.part.owner, showDecision: id => shown.push(id) };
  h.part.openTicket("T-4", h.cx);
  await h.render();
  await h.tap("ticket-decision");
  assert.deepEqual(shown, ["D-1"]);
});

test("Board names pending wake-ups and shows the age of the last delivery", () => {
  const watchLabel = load("tickets", "watchLabel", { ago });
  assert.equal(watchLabel({ enabled: true, pending: 1 }), "1 pending event");
  assert.equal(watchLabel({ enabled: false, pending: 0 }), "Wake off · 0 pending events");
  assert.equal(watchLabel({ enabled: true, pending: 2, last_woken: Date.now() / 1000 - 125 }),
    "2 pending events · lead woken 2 min ago");
});

test("Pause snapshots a verified full slug and launch, then rechecks both at the same address", async () => {
  const { devTerminal, interruptPaused, TicketsPart } = load("tickets", "({ devTerminal, interruptPaused, TicketsPart })", { devEngine, devTerminalName, validDevSlug });
  const expected = devTerminal("fix", "/repo", [worker], "first");
  const calls = [];
  const pause = async (term, dev = "fix") => interruptPaused(expected, dev, ["/repo"], {
    list: () => [term], run: async (...args) => { calls.push(args); return { code: 0 }; },
  });
  assert.equal(devTerminal("dr-fix", "/repo", [worker]), null);
  assert.equal(devTerminal("fix", "/repo", [worker], "other"), null);
  assert.equal(devTerminal("fix", "/repo", [worker, { ...worker, address: "t3" }]), null);
  for (const labels of [{ "director.slug": "dr-fix" }, { "director.slug": "" }, { "director.project": "" },
    { "director.project": "/other" }, { "director.task": "" }, { "director.role": "lead" },
    { "director.instance": "second" }, { "director.instance": undefined }]) {
    const changed = { ...worker, labels: { ...worker.labels, ...labels } };
    assert.equal(await pause(changed), "unverified");
  }
  assert.equal(await pause(worker, "dr-fix"), "unverified");
  assert.equal(await pause({ ...worker, status: "idle" }), "not-working");
  assert.equal(await pause({ ...worker, address: "t3" }), "not-running");
  for (const invalid of ["-test", "test-", "x".repeat(30)]) {
    const term = { ...worker, name: "dr-" + invalid, labels: { ...worker.labels, "director.slug": invalid } };
    assert.equal(devTerminal(invalid, "/repo", [term]), null);
  }
  const slug = "x".repeat(29);
  const term = { ...worker, name: "dr-" + slug, labels: { ...worker.labels, "director.slug": slug } };
  const live = TicketsPart.liveDevs("/repo", [term]);
  assert.equal(devTerminal(slug, "/repo", [term]).address, "t2");
  assert.equal(TicketsPart.matchDev({ dev: slug + "a" }, live), null);
  assert.equal(TicketsPart.matchDev({ dev: slug, dev_instance: "second" }, live), null);
  const alias = { ...worker, labels: { ...worker.labels, "director.slug": "dr-fix" } };
  assert.equal(devTerminal("dr-fix", "/repo", [alias]), null);
  const prefixed = { ...alias, name: "dr-dr-fix" };
  assert.equal(devTerminal("dr-fix", "/repo", [prefixed]).address, "t2");
  assert.equal(calls.length, 0);
  assert.equal(await pause(worker), "interrupted");
  assert.deepEqual(calls, [["hc", ["interrupt", "t2"]]]);
});

test("the lead chip expires at 30 minutes even without a ticket write, on the open ticket", async () => {
  const h = host();
  h.now = Date.parse(today) + 1800000 - 1;
  const activity = { by: "lead", phase: "reviewing", at: today };
  h.items = [ticket(1, "review", { assignee: "dev", dev: "gone", dev_number: 3, activity })];
  await h.open("panel", "T-1");
  assert.ok(h.tips.includes("Owner: Dev\nNow: Lead · reviewing\nlast: Dev #3 · gone · stopped"));
  assert.ok(h.labels.includes("Lead · reviewing"));
  let redraws = 0;
  h.now++;
  h.part.poll({ notify() { redraws++; } });
  assert.equal(redraws, 1);
  h.draw();
  assert.ok(h.has("Lead · reviewing?"));
  assert.ok(h.tips.some(s => s.includes("Now: unknown") && s.includes("set 30 min ago")));
  assert.equal(h.part.nextDevDeadline, h.now + 60000);
});

test("startup uses the latest dev assignment, survives comments and ends on the first observed exit", async () => {
  const h = host();
  const recent = new Date(h.now - 20000).toISOString();
  const item = ticket(1, "doing", { dev: "other", assignee: "dev", created_at: earlier, updated_at: recent,
    history: [{ field: "dev", to: "other", at: earlier }] });
  h.items = [item];
  await h.open("board");
  assert.ok(h.labels.includes("Dev stopped"));
  item.dev = "next";
  item.history.push({ field: "dev", to: "next", at: recent });
  h.part.refresh(h.cx);
  await h.render();
  assert.ok(h.labels.includes("Dev starting"));
  assert.equal(h.part.nextDevDeadline, Date.parse(recent) + 120000);
  const reads = h.reads.length;
  item.comments = [{ by: "lead", text: "checking", at: new Date(h.now).toISOString() }];
  item.updated_at = item.comments[0].at;
  h.part.refresh(h.cx);
  await h.render();
  assert.equal(h.reads.length, reads);
  assert.equal(h.part.nextDevDeadline, Date.parse(recent) + 120000);
  h.live.set("next", { state: null, instance: "one" });
  h.draw();
  assert.ok(!h.labels.includes("Dev starting"));
  h.live.clear();
  h.draw();
  assert.ok(h.labels.includes("Dev stopped"));
  item.dev_instance = "two";
  h.part.refresh(h.cx);
  await h.render();
  assert.ok(h.labels.includes("Dev starting"));
});

test("dev startup expires two minutes from binding even with edits and no further board changes", async () => {
  const h = host(), item = ticket(1, "doing", { assignee: "dev", dev: "gone" }), said = () => h.labels.filter(label => /^Dev st/.test(label));
  item.created_at = new Date(h.now - 119500).toISOString();
  h.items = [item];
  await h.open("board");
  assert.deepEqual(said(), ["Dev starting"]);
  let redraws = 0;
  h.part.lastAt = h.now;
  const poll = () => h.part.poll({ ...h.cx, notify() { redraws++; } });
  poll();
  assert.equal(redraws, 0);
  h.now += 500;
  item.updated_at = new Date(h.now).toISOString();
  poll();
  assert.equal(redraws, 1);
  h.draw();
  assert.deepEqual(said(), ["Dev stopped"]);
  poll();
  assert.equal(redraws, 1);
  for (const created of [undefined, "invalid", new Date(h.now + 60000).toISOString()]) {
    item.created_at = created;
    h.draw();
    assert.deepEqual(said(), ["Dev stopped"]);
  }
});

test("queued requests and waits do not mask missing devs", () => {
  const { TicketsPart, ticketNotes } = load("tickets", "({ TicketsPart, ticketNotes })", host().imports), view = new TicketsPart("/repo");
  view.byId = new Map();
  const notes = changes => ticketNotes({}, view, ticket(1, "doing", { assignee: "dev", dev: "fix", created_at: "2000-01-01T00:00:00Z", ...changes }), new Map())
    .map(note => note.text).filter(text => ["Queued", "Dev starting", "Dev stopped"].includes(text)).sort();
  for (const notify_lead of ["new", "now", "reopen", "implement"]) {
    const queued = { notify_lead, notify_queued: true };
    assert.deepEqual(notes({ ...queued, dev: null }), ["Queued"]);
    assert.deepEqual(notes({ ...queued, waiting_on: ["T-4"] }), ["Dev stopped", "Queued"]);
    assert.deepEqual(notes({ ...queued, paused_at: today }), []);
    assert.deepEqual(notes({ ...queued, notify_queued: false }), ["Dev stopped"]);
  }
  assert.deepEqual(notes({ status: "done", notify_lead: "close", notify_queued: true }), ["Queued"]);
  for (const changes of [{ paused_at: today }, { status: "review" }, { assignee: "lead" }, { dev: null }]) assert.deepEqual(notes(changes), []);
});

test("CI distinguishes a target from a checked SHA and explains review only while in review", async () => {
  const h = host();
  const ci = { revision: "1234567" + "a".repeat(33), started_at: today, state: "pending" };
  h.items = [ticket(1, "review", { ci })];
  await h.open("panel", "T-1");
  assert.ok(h.tips.some(t => t.includes("Target 1234567 · not checked yet · added 5 min ago") && t.includes("Waiting for GitHub checks")));
  ci.checked_at = earlier;
  for (const [state, reason] of [["pending", "Waiting for GitHub checks"], ["failed", "failing checks"],
    ["passed", "close the ticket"], ["not_followed", "verify CI manually"]]) {
    ci.state = state;
    h.part.refresh(h.cx);
    await h.render();
    assert.ok(h.tips.some(t => t.includes("Checked 1234567 · Dec 18") && t.includes("In review") && t.includes(reason)));
  }
  h.items[0].status = "done";
  await h.open("panel", "T-1");
  assert.ok(h.tips.some(t => t.includes("Checked 1234567 · Dec 18") && !t.includes("In review")));
});

test("the Board uses the comment from the latest block, even after a later note", async () => {
  const h = host();
  const blocked = ticket(1, "blocked", { comments: [
    { at: earlier, text: "Waiting for a quote", by: "lead" },
    { at: today, text: "Reminder", by: "lead" },
  ], history: [{ field: "status", from: "doing", to: "blocked", at: earlier }] });
  h.items = [blocked];
  await h.open("board");
  for (let i = 0; i < 2; i++) { h.part.poll(h.cx); await h.render(); }
  assert.equal(h.reads.length, 1);
  assert.ok(h.styles.some(([label, color]) => label === "Waiting for a quote" && color === "warning"));
});

test("a failed read of the block reason is retried after a pause and List shows the same reason", async () => {
  const h = host();
  const blocked = ticket(1, "blocked", { comments: [
    { at: earlier, text: "Waiting for a quote", by: "lead" }, { at: today, text: "Reminder", by: "lead" },
  ], history: [{ field: "status", from: "doing", to: "blocked", at: earlier }] });
  h.items = [blocked];
  await h.open("board");
  const read = h.part.readTicket;
  let failed = 0;
  h.part.readTicket = async () => { failed++; throw new Error("timed out"); };
  for (let i = 0; i < 4; i++) { h.part.poll(h.cx); await h.render(); }
  assert.equal(failed, 1);
  h.part.readTicket = read;
  h.now += 10000;
  for (let i = 0; i < 2; i++) { h.part.poll(h.cx); await h.render(); }
  assert.equal(h.reads.length, 1);
  assert.ok(h.labels.includes("Waiting for a quote") && !h.labels.includes("Reminder"));
  h.part.setView({ boardView: "list" }, h.cx);
  await h.render();
  assert.ok(h.labels.includes("Waiting for a quote") && !h.labels.includes("Reminder"));
});

test("a failed read keeps the last tickets and refuses edits until it recovers", async () => {
  const h = host(), items = [ticket(1, "backlog"), ticket(2, "todo")];
  h.items = items;
  await h.open("panel");
  assert.equal(h.part.locked, null);
  h.items = null;
  h.part.refresh(h.cx);
  await h.render();
  assert.deepEqual(ids(h.part.items), ["T-2", "T-1"]);
  assert.match(h.part.error, /^Cannot read tickets\.json:/);
  assert.equal(h.part.locked, "Wait until tickets can be read again");
  h.part.newTicket(h.cx);
  assert.equal(h.part.form ?? null, null);
  h.items = items;
  h.part.refresh(h.cx);
  await h.render();
  assert.ok(!h.part.error && h.part.locked === null);
});

// The Board on real files: the CLI output comes from h.items, the change signals from h.files.
async function idleBoard(items = [ticket(1, "todo")]) {
  const h = host();
  h.items = items;
  h.watch = { enabled: true, pending: 0, last_woken: null };
  h.files = { [boardFile]: JSON.stringify({ tickets: items }), [`${privateDir}/ticket-queue.json`]: "{}",
    [`${privateDir}/state.json`]: "{}", [eventsFile]: "{}" };
  h.boardReads = () => h.commands.filter(c => c[2] === "board").length;
  // Reads started during the given time, polled every 500 ms like the real views.
  h.during = async ms => {
    const before = h.boardReads();
    for (let t = 0; t < ms; t += 500) { h.now += 500; h.part.poll(h.cx); await h.render(); }
    return h.boardReads() - before;
  };
  await h.open("board");
  await h.during(2000);
  return h;
}

test("an idle Board leaves the CLI alone for 30 seconds, then reads everything again", async () => {
  const h = await idleBoard();
  assert.equal(await h.during(28000), 0);
  assert.equal(await h.during(4000), 1);
  assert.equal(await h.during(60000), 2);
});

test("a change in any file behind the Board shows at the next poll", async () => {
  for (const file of [boardFile, `${privateDir}/ticket-queue.json`, `${privateDir}/state.json`, eventsFile]) {
    const h = await idleBoard();
    h.files[file] = h.files[file].replace("{", "{ ");
    h.items = [ticket(1, "todo", { title: "Renamed" })];
    assert.equal(await h.during(2000), 1, file);
    assert.ok(h.labels.includes("Renamed"));
    assert.equal(await h.during(10000), 0);
    delete h.files[file];
    assert.ok(await h.during(2000) >= 1, file);
  }
});

test("a write is followed by a full read even when the files look unchanged", async () => {
  const h = await idleBoard([ticket(1, "backlog")]);
  h.beforeSet = () => { h.items = [ticket(1, "todo")]; };
  const before = h.boardReads();
  h.part.targetIds = () => ["T-1"];
  await h.menu("tickets-set-status", "To do");
  assert.equal(h.boardReads(), before + 1);
  assert.equal(h.part.byId.get("T-1").status, "todo");
});

test("above 1 MiB the Board follows size, modification time and running minutes", async () => {
  const h = await idleBoard();
  let size = 1070426, date = 1800000000000000000n;
  h.files[boardFile] = new Error("too large");
  h.stat = args => args.at(-1) === boardFile ? { code: 0, stdout: "[" + size + ", " + date + "]" } : { code: 1 };
  assert.equal(await h.during(30000), 1);
  size++;
  assert.equal(await h.during(2000), 1);
  date++;
  h.minute = h.now + 6000;
  assert.equal(await h.during(4000), 1);
  assert.equal(await h.during(2000), 1);
});

test("a file that cannot be read whole sends every poll back to the CLI", async () => {
  for (const file of [boardFile, `${privateDir}/ticket-queue.json`, `${privateDir}/state.json`, eventsFile])
    for (const bad of [new Error("denied"), '{"tickets": [{"id": "T-1", "ti']) {
      const h = await idleBoard();
      h.files[file] = bad;
      assert.equal(await h.during(10000), 5, `${file} ${bad}`);
      assert.ok(!h.part.error);
    }
  const h = await idleBoard();
  delete h.files[boardFile];
  assert.equal(await h.during(10000), 5);
});

test("a project without a ticket file stays quiet until the file appears", async () => {
  const h = await idleBoard([]);
  delete h.files[boardFile];
  await h.during(2000);
  assert.equal(await h.during(28000), 0);
  h.items = [ticket(1, "todo", { title: "First ticket" })];
  h.files[boardFile] = JSON.stringify({ tickets: h.items });
  assert.equal(await h.during(2000), 1);
  assert.ok(h.labels.includes("First ticket"));
  // The file can also appear between the look at the files and the command.
  const late = await idleBoard([]);
  delete late.files[boardFile];
  late.items = [ticket(1, "todo")];
  await late.during(2000);
  late.files[boardFile] = JSON.stringify({ tickets: late.items });
  assert.equal(await late.during(2000), 1);
});

test("time in doing is read again as each minute completes, and only while it runs", async () => {
  const start = new Date(Date.parse(today) + 300000 - 95000).toISOString();
  const history = [{ field: "status", from: "todo", to: "doing", at: start }];
  // 97 s in doing after the opening polls: minute 2 completes 23 s later.
  const h = await idleBoard([ticket(1, "doing", { created_at: earlier, history })]);
  assert.equal(await h.during(22000), 0);
  assert.equal(await h.during(2500), 1);
  const paused = [...history, { field: "paused", at: new Date(Date.parse(start) + 40000).toISOString() },
    { field: "resumed", at: new Date(Date.parse(start) + 80000).toISOString() }];
  // 40 s before the pause and 17 s after it: minute 1 completes 3 s later.
  const resumed = await idleBoard([ticket(1, "doing", { created_at: earlier, history: paused })]);
  assert.equal(await resumed.during(4000), 1);
  const held = await idleBoard([ticket(1, "doing", { created_at: earlier, history, paused_at: today })]);
  assert.equal(await held.during(27000), 0);
});

test("a deferred decision opens at local midnight without waiting for the next full read", async () => {
  const h = host();
  const midnight = new Date(h.now);
  midnight.setHours(24, 0, 0, 0);
  const idle = await idleBoard([ticket(4, "review", { decisions: [{ ...decision, status: "deferred", defer_until: "2099-01-01" }] })]);
  idle.now = midnight.getTime() - 10000;
  await idle.during(2000);
  assert.equal(await idle.during(7000), 0);
  assert.equal(await idle.during(3000), 1);
});

test("views of one project share a read, and a write outdates the one in flight", async () => {
  const h = await idleBoard(), other = h.newPart();
  h.now += 40000;
  const before = h.boardReads();
  h.part.poll(h.cx);
  other.poll(h.cx);
  await h.render();
  assert.equal(h.boardReads(), before + 1);
  assert.equal(other.text, h.part.text);
  h.now += 40000;
  other.poll(h.cx);
  h.part.openTicket("T-1", h.cx);
  h.field("ticket-comment").set_value("Hi");
  h.part.pageKeys()["mod-enter"](h.cx);
  await h.render();
  assert.equal(h.boardReads(), before + 3);
});
