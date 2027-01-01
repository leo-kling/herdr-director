// One property at a time through the real director-ticket: conditional writes, lost races, undo, several tickets.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cachedPython, devEngine, devTerminalName, validDevSlug } from "../mods/director/director.js";
import { moduleSource } from "./director-host.js";

const bin = fileURLToPath(new URL("../mods/director/bin", import.meta.url));
// Run by a lead or a dev, the tests must not speak for its terminal: director-ticket would add a warning about its playbook.
const outside = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("HC_")));

function project(t, ...tickets) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "director-changes-"))), root = join(home, "acme-shop"), app = join(home, "app");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...outside, HERDR_APP_HOME: app, XDG_CACHE_HOME: join(home, "cache"), PATH: `${home}:${process.env.PATH}` };
  // director-ticket asks hc for the dev dr-search, at work at t1 once devAtWork() was called, and interrupts it.
  writeFileSync(join(home, "hc"), `#!/bin/sh
[ -f "${home}/dev.json" ] || exit 3
case "$1" in
  get) case " $* " in *" t1 "*|*" dr-search "*) cat "${home}/dev.json";; *) exit 3;; esac;;
  interrupt) echo "$*" >> "${home}/interrupts"; cat "${home}/answer.json";;
esac
`, { mode: 0o700 });
  mkdirSync(root);
  mkdirSync(join(app, "mods/director"), { recursive: true });
  cpSync(bin, join(app, "mods/director/bin"), { recursive: true });
  cpSync(join(bin, "../cached.py"), join(app, "mods/director/cached.py"));
  const cli = (...args) => execFileSync("python3", [join(app, "mods/director/cached.py"), join(app, "mods/director/bin/director-ticket"), "--root", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env });
  const queue = join(app, "data/director/ticket-queue.json"), tasks = [], h = { root, cli, queue, sets: [], terminals: [], told: [], asked: [], tasks };
  for (const args of tickets) cli("add", ...args);
  const run = (cmd, args) => new Promise(resolve => {
    const asked = args.slice(1); // without the launcher
    if (asked[1] === "set") { h.sets.push(asked.slice(2)); h.beforeSet?.(asked); }
    const { closed } = h; // Herdr runs the command to its end, and drops the answer a closed view waits for
    execFile(cmd, args, { env }, (e, stdout, stderr) => closed ? closed() : resolve({ code: e ? e.code : 0, stdout, stderr }));
  });
  const model = Function("exec", "appHome", "terminals", "createHash", "devEngine", "devTerminalName", "validDevSlug", "teammate", "cachedPython", moduleSource("ticket-model", true)
    + "\nreturn { changeTickets, changed, canUndo, savedChanges, forgetChanges, savingKeys, shownTicket, changeRefused, saveArgs, leaveChanges, takeChanges }")(
    run, () => app, () => h.terminals, createHash, devEngine, devTerminalName, validDevSlug, (_, id) => ({ sam: { name: "Sam" }, mia: { name: "Mia" } })[id] ?? null, cachedPython);
  const cx = { notify() {}, spawn: fn => { tasks.push(fn(cx)); } };
  Object.assign(h, model, {
    interrupts: () => existsSync(join(home, "interrupts")) ? readFileSync(join(home, "interrupts"), "utf8").trim().split("\n") : [],
    devAtWork(outcome = "stopped") {
      const dev = { address: "t1", name: "dr-search", state: "live",
        labels: { "director.role": "dev", "director.project": root, "director.slug": "search", "director.task": "Search" } };
      cli("set", "T-1", "--dev", "search", "--status", "doing");
      h.terminals = [{ ...dev, status: "working" }];
      writeFileSync(join(home, "dev.json"), JSON.stringify({ ...dev, status: { state: "working" } }));
      writeFileSync(join(home, "answer.json"), JSON.stringify({ key: "esc", outcome }));
      h.read();
    },
    stored: () => JSON.parse(readFileSync(join(root, ".director/tickets.json"), "utf8")).tickets, // no process, unlike show
    show: id => h.stored().find(x => x.id === id),
    events: () => { try { return JSON.parse(readFileSync(queue, "utf8")).events.map(e => e.kind); } catch { return []; } },
    read() { view.byId = new Map(h.stored().map(x => [x.id, x])); },
    shown: id => model.shownTicket(view, view.byId.get(id)),
    async change(ids, patch, options) { model.changeTickets(view, [ids].flat(), patch, cx, options); await h.done(); },
    start(ids, patch) { model.changeTickets(view, [ids].flat(), patch, cx); },
    async done() { while (tasks.length) await tasks.shift(); },
    // The view closes on the write number at. The next one opens once that write is over.
    async closesOn(at, ids, patch, act = cx => model.changeTickets(view, ids, patch, cx)) {
      let n = 0, landed;
      const over = new Promise(resolve => { landed = resolve; });
      h.beforeSet = () => { if (++n === at) { h.closed = landed; model.leaveChanges(view); } };
      act(cx);
      tasks.shift(); // never ends
      await over;
      h.beforeSet = h.closed = null;
      h.sets.length = 0;
      view = h.view = open();
      h.read();
    },
    async goOn() { model.takeChanges(view, cx); await h.done(); },
    async press() { h.told.at(-1).action.run(cx); await h.done(); },
  });
  Object.defineProperties(h, { words: { get: () => h.told.at(-1)?.text }, action: { get: () => h.told.at(-1)?.action?.label } });
  const open = () => ({ root, teamRoot: root,
    readTicket: async id => JSON.parse(cli("show", id, "--json", "--with-revision")),
    refresh() {}, tell: words => h.told.push(words), confirmChange: (...args) => h.asked.push(args.slice(0, 2)), showFailed: list => { h.failed = list; } });
  let view = h.view = open();
  h.read();
  return h;
}
const STOP = "interrupt --json --timeout 5 t1";
const options = args => args.filter(s => s.startsWith("--") && !["--root", "--by", "--json", "--if-revision", "--queue"].includes(s));

const CASES = [
  [{ status: "doing" }, ["--status=doing"], x => x.status, "doing", "T-1 moved to Doing"],
  [{ priority: "high" }, ["--priority"], x => x.priority, "high", "T-1 set to high priority"],
  [{ priority: null }, ["--priority"], x => x.priority, null, "T-1 set to no priority"],
  [{ assignee: "user", member: null }, ["--member=none", "--assignee"], x => x.assignee, "user", "T-1 assigned to You"],
  [{ labels: [{ name: "none", color: "#112233" }, { name: "area:ui", color: "#445566" }] }, ["--label=none:#112233", "--label=area:ui:#445566"],
      x => x.labels.map(l => l.name).join(), "none,area:ui", "T-1: labels changed"],
  [{ labels: [] }, ["--label"], x => x.labels.length, 0, "T-1: labels changed"],
  [{ estimate_min: 25 }, ["--estimate"], x => x.estimate_min, 25, "T-1: estimate changed"],
  [{ depends_on: ["T-2"] }, ["--depends-on=T-2"], x => x.depends_on.join(), "T-2", "T-1: dependencies changed"],
  [{ depends_on: [] }, ["--depends-on=none"], x => x.depends_on.length, 0, "T-1: dependencies changed"],
  [{ kind: "investigation" }, ["--kind=investigation"], x => x.kind, "investigation", "T-1: kind changed"],
  [{ title: "Search index" }, ["--title=Search index"], x => x.title, "Search index", "T-1: title changed"],
  [{ detail: "-- all" }, ["--detail=-- all"], x => x.detail, "-- all", "T-1: description changed"],
];

// Every test has its own folder, and most of its time goes in starting director-ticket.
describe("ticket changes", { concurrency: 4 }, () => {
for (const [part, cases] of [["first", CASES.slice(0, 6)], ["second", CASES.slice(6)]]) test(`each property is one conditional set with only that property, ${part} half`, async t => {
  const h = project(t, ["Search", "--assignee", "dev"], ["Docs"]);
  for (const [patch, sent, read, value, words] of cases) {
    h.sets.length = 0;
    await h.change("T-1", patch);
    assert.equal(h.sets.length, 1, words);
    assert.ok(h.sets[0].includes("--if-revision") && h.sets[0].join(" ").includes("--by user") && h.sets[0].includes("--queue"));
    assert.deepEqual(options(h.sets[0]).map(s => s.startsWith("--assignee") ? "--assignee" : s).sort(), [...sent].sort());
    assert.equal(read(h.show("T-1")), value, words);
    assert.equal(h.words, words);
    h.view.changes = [];
    h.read();
  }
  h.sets.length = h.told.length = 0;
  await h.change("T-1", cases.at(-1)[0]);
  assert.deepEqual([h.sets.length, h.told.length], [0, 0], "the same value again is not a change");
});

test("a new value shows at once, stays over older reads and leaves with the read that holds it", async t => {
  const h = project(t, ["Search"]);
  h.start("T-1", { status: "review" });
  assert.equal(h.shown("T-1").status, "review");
  assert.deepEqual([...h.savingKeys(h.view, "T-1")], ["status"]);
  const older = h.savedChanges(h.view); // a board read starts now
  await h.done();
  assert.equal(h.savingKeys(h.view, "T-1").size, 0);
  h.forgetChanges(h.view, older);
  assert.equal(h.shown("T-1").status, "review", "that read may not hold the change");
  const seen = h.savedChanges(h.view);
  h.read();
  h.forgetChanges(h.view, seen);
  assert.equal(h.view.changes.length, 0);
  assert.equal(h.shown("T-1").status, "review");
});

test("a refused change gives the old value back and says why", async t => {
  const h = project(t, ["Search"], ["Docs", "--depends-on", "T-1"]);
  await h.change("T-1", { depends_on: ["T-2"] });
  assert.match(h.words, /^T-1 was not changed: .*cycle/i);
  assert.ok(h.told[0].failed && !h.told[0].action);
  assert.deepEqual(h.shown("T-1").depends_on ?? [], []);
});

test("a race on another property is sent once more, on this one it names the author and offers Overwrite", async t => {
  const h = project(t, ["Search", "--assignee", "dev"]);
  h.beforeSet = () => { h.beforeSet = null; h.cli("comment", "T-1", "Half way"); };
  await h.change("T-1", { status: "doing" });
  assert.equal(h.sets.length, 2);
  assert.equal(h.words, "T-1 moved to Doing");
  h.read(); h.view.changes = []; h.sets.length = 0;

  h.beforeSet = () => { h.beforeSet = null; h.cli("set", "T-1", "--status", "review"); };
  await h.change("T-1", { status: "todo" });
  assert.equal(h.sets.length, 1, "never sent over a moved value");
  assert.deepEqual([h.words, h.action], ["Lead changed T-1 to In review", "Overwrite"]);
  await h.press();
  assert.equal(h.show("T-1").status, "todo");
  assert.equal(h.words, "T-1 moved to To do");
});

test("a value that moved before the click is a conflict too, unless it is already the wanted one", async t => {
  const h = project(t, ["Search", "--assignee", "dev"]);
  h.cli("set", "T-1", "--title", "Search v2");
  await h.change("T-1", { title: "Find" });
  assert.equal(h.words, "Someone changed the title of T-1", "the history does not name who changed a title for the lead");
  h.cli("set", "T-1", "--status", "doing");
  h.sets.length = 0;
  await h.change("T-1", { status: "doing" });
  assert.deepEqual([h.sets.length, h.told.at(-1).failed], [0, false]);
});

test("exit 4 on the same revision is the command's own refusal, and two lost races stop", async t => {
  const h = project(t, ["Search"]);
  h.cli("set", "T-1", "--status", "done");
  h.view.byId.get("T-1").status = "done";
  await h.change("T-1", { priority: "now" });
  assert.equal(h.words, "T-1 was not changed: Reopen it before Force now");
  assert.equal(h.sets.length, 0);
  let n = 0;
  h.beforeSet = () => { h.cli("comment", "T-1", "Note " + ++n); };
  await h.change("T-1", { estimate_min: 5 });
  assert.equal(h.sets.length, 2);
  assert.match(h.words, /changed meanwhile, try again$/);
});

test("Undo puts the previous value back with the revision of the change and withdraws the message to the lead", async t => {
  const h = project(t, ["Search", "--status", "backlog"]);
  await h.change("T-1", { status: "todo" });
  assert.deepEqual(h.events(), ["new"]);
  h.read();
  assert.ok(h.canUndo(h.view));
  await h.press();
  assert.deepEqual([h.show("T-1").status, h.words, h.action], ["backlog", "Change undone", undefined]);
  assert.deepEqual(h.events(), []);
  assert.equal(h.sets.length, 2);
});

test("Undo never overwrites a later change, and is not offered once the lead picked the message up", async t => {
  const h = project(t, ["Search"], ["Docs"]);
  await h.change("T-1", { status: "review" });
  h.cli("comment", "T-1", "Seen");
  await h.press();
  assert.equal(h.words, "T-1 changed since, so nothing was undone there");
  assert.equal(h.show("T-1").status, "review");

  await h.change("T-2", { status: "backlog" });
  h.read();
  assert.ok(h.canUndo(h.view));
  h.cli("ack", "T-2", "--kind", "pause", "--revision", String(h.show("T-2").notify_rev), "--queue", h.queue);
  h.read();
  assert.ok(!h.canUndo(h.view));
});

test("no Undo when the ticket could not come back exactly as it was", async t => {
  const h = project(t, ["Search"], ["Docs"], ["Icons"]);
  await h.change("T-1", { priority: "now" });
  assert.deepEqual([h.words, h.action], ["T-1 forced now", undefined]);
  h.read(); h.view.changes = [];
  await h.change("T-1", { status: "backlog" });
  assert.equal(h.show("T-1").priority, null);
  assert.equal(h.action, undefined, "parking cleared Now too");
  await h.change("T-2", { status: "blocked", comment: "Waiting for the key" });
  assert.equal(h.action, "Undo");
  h.read(); h.view.changes = [];
  await h.change("T-2", { status: "todo" });
  assert.equal(h.action, undefined, "going back to Blocked needs a reason");
  await h.change("T-3", { paused: true });
  assert.deepEqual([h.words, h.action], ["T-3 paused", undefined]);
});

test("several tickets are one command each in order, one toast, and Show names what failed", async t => {
  const h = project(t, ["One"], ["Two"], ["Three"], ["Four", "--status", "done"]);
  await h.change(["T-3", "T-1", "T-2"], { status: "review" });
  assert.deepEqual(h.sets.map(s => s[0]), ["T-3", "T-1", "T-2"]);
  assert.deepEqual([h.told.length, h.words, h.action], [1, "3 tickets moved to In review", "Undo"]);
  await h.press();
  assert.deepEqual(["T-1", "T-2", "T-3"].map(id => h.show(id).status), ["todo", "todo", "todo"]);

  h.view.changes = []; h.read(); h.told.length = 0;
  await h.change(["T-1", "T-2", "T-4"], { priority: "now" });
  assert.deepEqual([h.told.length, h.words, h.action], [1, "2 tickets forced now · 1 failed", "Show"]);
  await h.press();
  assert.deepEqual(h.failed, [{ id: "T-4", reason: "Reopen it before Force now" }]);
});

test("quick changes to one ticket wait for each other, and one built on a refused value goes with it", async t => {
  const h = project(t, ["Search"], ["Docs", "--depends-on", "T-1"]);
  h.start("T-1", { status: "doing" });
  h.start("T-1", { priority: "low" });
  h.start("T-1", { status: "review" });
  assert.deepEqual([h.shown("T-1").status, h.shown("T-1").priority], ["review", "low"]);
  await h.done();
  assert.deepEqual([h.show("T-1").status, h.show("T-1").priority, h.sets.length], ["review", "low", 3]);
  h.view.changes = []; h.read(); h.sets.length = h.told.length = 0;
  h.start("T-1", { depends_on: ["T-2"] });
  h.start("T-1", { depends_on: [] });
  h.start("T-1", { estimate_min: 3 });
  await h.done();
  assert.equal(h.show("T-1").estimate_min, 3);
  assert.equal(h.told.filter(x => x.failed).length, 1);
  assert.equal(h.view.savingChanges, false);
});

test("closing a ticket whose dev is live asks first, even when the dev started meanwhile", async t => {
  const h = project(t, ["Search", "--assignee", "dev"]);
  h.cli("set", "T-1", "--dev", "search", "--status", "doing");
  h.terminals = [{ address: "t1", name: "dr-search", state: "live", status: "working",
    labels: { "director.role": "dev", "director.project": h.root, "director.slug": "search", "director.task": "Search" } }];
  h.view.byId.get("T-1").status = "doing";
  await h.change("T-1", { status: "done" });
  assert.deepEqual(h.asked, [[["T-1"], { status: "done" }]]);
  assert.equal(h.sets.length, 0);
  assert.equal(h.show("T-1").status, "doing");
  await h.change("T-1", { status: "done", confirmed: true });
  assert.equal(h.show("T-1").status, "done");
});

test("Pause interrupts the dev seen at the click and tells the lead what happened", async t => {
  const h = project(t, ["Search", "--assignee", "dev"]);
  h.devAtWork();
  await h.change("T-1", { paused: true });
  assert.deepEqual(h.interrupts(), [STOP]);
  assert.ok(h.show("T-1").paused_at);
  assert.deepEqual(h.events(), ["pause"]);
  assert.equal(h.words, "T-1 paused · Background commands may still run. Check services and containers");
});

test("Cancel stops the dev at once, without a question about it, and Undo brings the ticket back", async t => {
  const h = project(t, ["Search", "--assignee", "dev"]);
  h.devAtWork();
  await h.change("T-1", { status: "canceled", comment: "Not needed" });
  assert.deepEqual([h.interrupts(), h.asked, h.events()], [[STOP], [], ["cancel"]]);
  assert.deepEqual([h.words, h.action, h.show("T-1").status], ["T-1 canceled · Background commands may still run. Check services and containers", "Undo", "canceled"]);
  await h.press();
  assert.deepEqual([h.show("T-1").status, h.events()], ["doing", ["reopen"]]);
});

test("several tickets canceled together stop their devs, and one that goes on is said", async t => {
  const h = project(t, ["Search", "--assignee", "dev"], ["Docs"]);
  h.devAtWork();
  await h.change(["T-2", "T-1"], { status: "canceled", comment: "Not needed" });
  assert.deepEqual([h.interrupts(), h.words], [[STOP], "2 tickets canceled · Background commands may still run. Check services and containers"]);
  const deaf = project(t, ["Search", "--assignee", "dev"], ["Docs"]);
  deaf.devAtWork("still_working");
  await deaf.change(["T-1", "T-2"], { status: "canceled", comment: "Not needed" });
  assert.deepEqual([deaf.words, deaf.action, deaf.show("T-1").status], ["2 tickets canceled · Background commands may still run. Check services and containers · 1 failed", "Show", "canceled"]);
  await deaf.press();
  assert.deepEqual(deaf.failed, [{ id: "T-1", reason: "T-1 canceled, but its dev could not be interrupted: it may still be working" }]);
});

test("what a change brings along shows at once, as director-ticket does it", async t => {
  const h = project(t, ["Search"]), base = { id: "T-1", status: "doing", assignee: "dev", member: "sam", priority: "now", paused_at: null };
  const keys = ({ status, priority, member, paused_at }) => [status, priority, member, Boolean(paused_at)];
  assert.deepEqual(keys(h.changed(base, { status: "backlog" })), ["backlog", null, "sam", false]);
  assert.deepEqual(keys(h.changed(base, { status: "done" })), ["done", "now", "sam", false]);
  assert.deepEqual(keys(h.changed({ ...base, status: "blocked", priority: "low", paused_at: "x" }, { priority: "now" })), ["todo", "now", "sam", false]);
  assert.deepEqual(keys(h.changed(base, { assignee: "lead" })), ["doing", "now", null, false]);
  assert.deepEqual(keys(h.changed(base, { paused: true })), ["doing", "now", "sam", true]);
  assert.equal(h.changeRefused({ status: "blocked" }, { paused: true }), "A blocked ticket cannot be paused");
  assert.equal(h.changeRefused({ status: "review", kind: "investigation" }, { kind: "change" }), "Use Implement to approve a change");
});
});

for (const [from, patch] of [
  ["review", { status: "doing" }], ["doing", { status: "review" }], ["doing", { status: "done" }],
  ["doing", { assignee: "user" }], ["doing", { kind: "investigation" }],
]) test(`no Undo that loses steps from ${from} through ${JSON.stringify(patch)}`, async t => {
  const h = project(t, ["Search", "--status", "doing", "--assignee", "dev"]);
  h.cli("steps", "T-1", "Read", "Write", "Check");
  h.cli("step", "done", "--ticket", "T-1");
  if (from !== "doing") h.cli("set", "T-1", "--status", from);
  if (patch.status !== "review") h.read(); // the Board may not have seen the latest steps yet
  await h.change("T-1", patch);
  for (const [key, value] of Object.entries(patch)) assert.equal(h.show("T-1")[key], value, h.words);
  assert.notEqual(h.action, "Undo");
});

for (const status of ["blocked", "todo", "backlog"]) test(`no Undo that loses a percentage through ${status}`, async t => {
  const h = project(t, ["Search", "--status", "doing", "--assignee", "dev"]);
  h.cli("set", "T-1", "--dev", "search");
  h.cli("progress", "60", "--ticket", "T-1");
  h.read();
  assert.equal(h.show("T-1").progress, 60);
  await h.change("T-1", status === "blocked" ? { status, comment: "Waits for a quote" } : { status });
  assert.equal(h.show("T-1").status, status, h.words);
  assert.notEqual(h.action, "Undo");
});

test("no Undo that loses an investigation report", async t => {
  const h = project(t, ["Search", "--status", "review", "--assignee", "dev", "--kind", "investigation"]);
  const file = join(h.root, ".director/tickets.json"), data = JSON.parse(readFileSync(file, "utf8"));
  data.tickets[0].investigation_report = join(h.root, ".director/runs/search/report.md");
  writeFileSync(file, JSON.stringify(data));
  h.read();
  await h.change("T-1", { status: "doing" });
  assert.equal(h.show("T-1").status, "doing", h.words);
  assert.notEqual(h.action, "Undo");
});

describe("a Board that closes during a change to several tickets", { concurrency: true }, () => {
  const three = [["One"], ["Two"], ["Three"]], ids = ["T-1", "T-2", "T-3"];
  test("the next Board writes the rest, once each, and says it", async t => {
    const h = project(t, ...three);
    await h.closesOn(2, ids, { status: "blocked", comment: "Waits for a quote" });
    assert.deepEqual(ids.map(id => h.show(id).status), ["blocked", "blocked", "todo"]);
    await h.goOn();
    assert.deepEqual(h.sets.map(([id]) => id), ["T-3"], "the write on its way had arrived");
    assert.deepEqual(ids.map(id => [h.show(id).status, h.show(id).comments.length]), ids.map(() => ["blocked", 1]));
    assert.equal(h.words, "3 tickets moved to Blocked");
    h.told.length = 0;
    await h.goOn();
    assert.equal(h.told.length, 0, "nothing is left");
  });
  test("a ticket that somebody changed in between keeps that value", async t => {
    const h = project(t, ...three);
    await h.closesOn(1, ids, { priority: "high" });
    h.cli("set", "T-3", "--priority", "low");
    await h.goOn();
    assert.deepEqual(ids.map(id => h.show(id).priority), ["high", "high", "low"]);
    assert.equal(h.words, "2 tickets set to high priority · 1 failed");
  });
  test("an undo goes on too", async t => {
    const h = project(t, ...three);
    await h.change(ids, { priority: "high" });
    const undo = h.told.at(-1).action.run;
    await h.closesOn(2, [], {}, undo);
    await h.goOn();
    assert.deepEqual(ids.map(id => h.show(id).priority ?? null), ids.map(() => null));
    assert.equal(h.words, "Change undone");
  });
  test("a pause on its way still interrupts its dev", async t => {
    const h = project(t, ["Search", "--assignee", "dev"]);
    h.devAtWork();
    await h.closesOn(1, ["T-1"], { paused: true });
    assert.deepEqual([Boolean(h.show("T-1").paused_at), h.interrupts(), h.events()], [true, [STOP], ["pause"]]);
    await h.goOn();
    assert.deepEqual([h.interrupts(), h.sets.length, h.words], [[STOP], 0, "T-1 paused"]);
  });
  test("a cancel on its way still stops its dev", async t => {
    const h = project(t, ["Search", "--assignee", "dev"]);
    h.devAtWork();
    await h.closesOn(1, ["T-1"], { status: "canceled", comment: "Not needed" });
    await h.goOn();
    assert.deepEqual([h.show("T-1").status, h.interrupts(), h.events(), h.words], ["canceled", [STOP], ["cancel"], "T-1 canceled"]);
  });
});
