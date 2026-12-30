// What happens to a window over a day: a reload in the middle of something, a clock that moves, a file unreadable for a
// moment, a button pressed twice. The real mod with a fake clock.
import test from "node:test";
import assert from "node:assert/strict";
import { elapse, engine, host, settledTab, shell, space, state, updateHost } from "./helpers/panes.mjs";

const label = (h, view) => h.noticesOf(view).map(notice => notice.label).join(" / ");
const playbook = h => { h.files["/app/mods/director/lead/LEAD.md"] = "playbook"; return h; };
const sends = h => h.keys.filter(([command]) => command === "send").length;
const script = h => h.writes.filter(([path]) => path.startsWith("/tmp/director.")).at(-1)?.[1];

// A lead whose session director-status knows. Ctrl+C brings its shell back.
async function talkingLead(onKeys = () => {}) {
  const h = playbook(host()), { view, lead } = await settledTab(h);
  const status = { engine: "claude", session_id: "long-talk", account: { dir: "/home/test/.claude" } };
  h.exec = (cmd, args) => cmd === "test" ? { code: 0 }
    : args[0]?.endsWith?.("director-status") ? { code: 0, stdout: JSON.stringify({ "t-lead": status }) } : undefined;
  h.hc = ([command]) => {
    if (command === "keys") { lead.pane.program = shell; lead.term.status = null; onKeys(h, view); }
    return { code: 0 };
  };
  await elapse(h, 5000);
  return { h, view, lead };
}

test("a reload between the interrupt and the new start of a restart resumes the same conversation, once", async () => {
  const { h, view, lead } = await talkingLead((_, view) => { view.dropped = true; });
  view.restartLead(h.cx, "Restart requested");
  await elapse(h, 5000);
  assert.equal(sends(h), 0);
  const again = h.init(space);
  await elapse(h, 5000);
  assert.equal(sends(h), 1);
  assert.match(script(h), /'--resume' 'long-talk'/);
  lead.pane.program = engine;
  lead.term.status = "idle";
  await elapse(h, 10000);
  // The user quits it later: that shell waits for them.
  lead.pane.program = shell;
  lead.term.status = null;
  await elapse(h, 10000);
  assert.equal(sends(h), 1);
  assert.equal(again.owned.lead.stopped, undefined);
});

test("Start lead resumes the conversation of a restart that failed on the way", async () => {
  const { h, view } = await talkingLead((h, view) => { view.settingsError = "changed meanwhile"; });
  view.restartLead(h.cx, "Restart requested");
  await elapse(h, 3000);
  assert.equal(sends(h), 0);
  view.settingsError = null;
  view.startLead(h.cx);
  await elapse(h, 3000);
  assert.match(script(h), /'--resume' 'long-talk'/);
});

test("a lead that never left for its restart starts afresh when the user quits it later", async () => {
  const { h, view, lead } = await talkingLead();
  h.hc = ([command]) => ({ code: command === "keys" ? 1 : 0 });
  view.restartLead(h.cx, "Restart requested");
  await elapse(h, 5000);
  assert.ok(view.owned.lead.stopped);
  await elapse(h, 70000);
  lead.pane.program = shell;
  lead.term.status = null;
  view.startLead(h.cx);
  await elapse(h, 3000);
  assert.equal(sends(h), 1);
  assert.doesNotMatch(script(h), /--resume/);
});

test("Update waits for a lead that starts, restarts or stops, and a restart waits for the update", async () => {
  const h = await updateHost(), { view } = h;
  await h.poll(4000);
  for (const work of ["launching", "restarting", "exiting"]) {
    view[work] = { stopping: true };
    view.installUpdate(h.cx);
    await h.drain();
    view[work] = null;
    assert.ok(!h.updates.includes("apply"), work);
    assert.match(label(h, view), /Update deferred/);
  }
  h.updatesStore.busy = true;
  view.restartLead(h.cx, "Restart requested");
  for (let i = 0; i < 10; i++) { h.now += 500; view.checkRestart(h.cx); }
  assert.ok(view.restartPending && !view.restarting);
});

test("a reload before a new pane has its name leaves one bar and no lost pane", async () => {
  for (let cut = 600; cut <= 2400; cut += 150) {
    const h = playbook(host());
    let made = 0;
    h.run = (name, { pane, mod, argv, name: title } = {}) => {
      if (name === "pane.close") h.panes = h.panes.filter(p => p.pane !== pane);
      if (name === "pane.rename") h.panes.find(p => p.pane === pane).name = title;
      if (name !== "pane.split") return;
      const id = "new" + ++made;
      h.panes.push(mod ? { pane: id, tab: "tab", mod } : { pane: id, tab: "tab", terminal: "t-" + id, program: engine });
      if (!mod) h.terms.push({ address: "t-" + id, created_ms: h.now, state: "live", status: "idle", argv });
    };
    const view = h.init(space);
    await h.drain();
    await elapse(h, cut);
    view.dropped = true;
    const again = h.init(space);
    await elapse(h, 30000);
    assert.equal(again.mine()?.pane, "bar", `after ${cut} ms`);
    assert.deepEqual(h.panes.filter(p => p.mod && !p.name).length, 0);
    assert.equal(h.panes.length, 6);
  }
});

test("a clock set back one hour stops nothing", async () => {
  const h = host(), read = {};
  h.now = Date.parse("2026-12-25T18:00:00Z");
  h.exec = (_, args) => { const tool = args[0]?.split?.("/").pop(); read[tool] = (read[tool] ?? 0) + 1; };
  h.read = path => { const name = path.split("/").pop(); read[name] = (read[name] ?? 0) + 1; };
  await settledTab(h);
  await elapse(h, 10000);
  h.now -= 3600000;
  for (const timer of h.timers) timer.next = undefined; // Herdr's timers do not follow the clock
  for (const name of Object.keys(read)) delete read[name];
  await elapse(h, 20000);
  for (const name of ["ticket-queue.json", "wake.json", "leads.json", "director-watch", "director-status"]) assert.ok(read[name] >= 4, name);
});

test("a clock set back leaves a click on a dev, a restart and the free space at work", async () => {
  const h = host(), dev = { address: "d1", state: "live", status: "working", turn: 1, argv: ["x"], name: "dr-a", labels: { "director.role": "dev", "director.project": "/project", "director.slug": "a", "director.task": "T", "director.instance": "i" } };
  h.now = Date.parse("2026-12-25T18:00:00Z");
  const { view } = await settledTab(h);
  h.terms.push({ ...dev, created_ms: h.now });
  await elapse(h, 10000);
  h.shared["director.pick"] = { space: "s", terminal: null, at: h.now };
  await elapse(h, 3000);
  h.now -= 3600000;
  for (const timer of h.timers) timer.next = undefined;
  await elapse(h, 5000);
  const shown = h.calls.length, disk = () => h.reads.filter(path => path.endsWith("disk.json")).length, before = disk();
  h.shared["director.pick"] = { space: "s", terminal: "d1", at: h.now };
  await elapse(h, 1000);
  assert.ok(h.calls.slice(shown).some(([name, args]) => name === "terminal.show" && args.terminal === "d1"), "the dev shows");
  await elapse(h, 30000);
  assert.ok(disk() > before, "the free space is read");
  let asked = 0;
  view.restartLead = () => { asked++; return true; };
  h.shared["director.restart"] = { space: "s", folder: "/project", at: h.now };
  await elapse(h, 2000);
  assert.equal(asked, 1, "the lead restarts, once");
});

test("settings that cannot be read for a moment pause the lead for that moment only", async () => {
  const h = playbook(host());
  h.files[state] = "{ half";
  const { view } = await settledTab(h);
  assert.match(label(h, view), /Cannot read or parse state\.json/);
  h.files[state] = "{}";
  await elapse(h, 11000);
  assert.equal(label(h, view), "");
});

test("an unreadable queue is said once, hides no other notice, and is forgotten once repaired", async () => {
  const h = playbook(host()), queue = "/app/data/director/ticket-queue.json", { view } = await settledTab(h);
  h.files[queue] = "{ half";
  await elapse(h, 5000);
  assert.equal(view.notice, "Cannot read away mandates.");
  view.notice = "Could not restart the lead. Check its terminal.";
  await elapse(h, 5000);
  assert.equal(view.notice, "Could not restart the lead. Check its terminal.");
  view.notice = null;
  await elapse(h, 5000);
  h.files[queue] = "{}";
  await elapse(h, 5000);
  assert.equal(view.notice, null);
});

test("Swap pressed twice swaps once, without an error", async () => {
  const h = playbook(host());
  h.files[state] = JSON.stringify({ projects: { "/project": { lead: { engine: "claude" }, dev: { engine: "codex" } } } });
  const { view } = await settledTab(h);
  view.swapRoles(h.cx);
  view.swapRoles(h.cx);
  await h.drain();
  assert.equal(JSON.parse(h.files[state]).projects["/project"].lead.engine, "codex");
  assert.equal(view.notice, "Restart queued. Waiting for the lead to be idle.");
});

test("a request sent just before a reload is acknowledged after it, not sent again", async () => {
  const h = playbook(host()), { view } = await settledTab(h);
  const event = { id: "T-7", title: "Queued", assignee: "dev", revision: 3, kind: "comment", root: "/project", at: 5 };
  h.files["/app/data/director/ticket-queue.json"] = JSON.stringify({ events: [event] });
  const asked = [];
  h.exec = (_, args) => { asked.push(args[1]); return args[1] === "next" ? { code: 0, stdout: JSON.stringify(event) } : undefined; };
  h.delivered.set(JSON.stringify(["/project", "T-7", "comment", 3, 5]), Infinity);
  view.ticketSent = null;
  await elapse(h, 4000);
  assert.equal(sends(h), 0);
  assert.ok(asked.includes("ack"));
});

test("a closed Director tab leaves nothing behind", async () => {
  const h = host(), { view } = await settledTab(h);
  await view.close(h.cx);
  assert.equal(h.timers.filter(timer => !timer.done).length, 0);
  assert.equal(h.bars.size, 0);
});

test("at rest, the window asks Herdr for its lists only a few times a second", async () => {
  const h = host(), { view } = await settledTab(h), asked = {};
  await elapse(h, 5000);
  for (const name of ["panes", "spaces", "terms"]) {
    const list = h[name];
    Object.defineProperty(h, name, { get() { asked[name] = (asked[name] ?? 0) + 1; return list; } });
  }
  await elapse(h, 10000);
  for (const [name, times] of Object.entries(asked)) assert.ok(times / 10 < 30, `${name}: ${times / 10} a second`);
  assert.ok(view.mine());
});

test("Reset the layout pressed while the lead starts says to try again", async () => {
  const h = playbook(host()), { view } = await settledTab(h);
  view.launching = true;
  view.ensure(true, h.cx);
  assert.ok(!view.building);
  assert.equal(view.notice, "The lead is starting. Try again in a moment.");
});
