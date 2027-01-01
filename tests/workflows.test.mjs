// The Workflows page against the sandbox's stand-in for director-workflow, which follows CONTRACT.md, "Workflows".
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { palette } from "../mods/director/director.js";
import { nodeById } from "../mods/director/flow.js";
import { workflowsHost } from "./director-host.js";
import { entity, strict } from "./helpers/strict.mjs";

const FAKE = fileURLToPath(new URL("../scripts/ui-sandbox-lib/fake-workflow", import.meta.url));

function element(...args) {
  const node = { calls: {}, kids: args.filter(arg => arg?.kids) };
  const proxy = strict(node, { get(_, key) {
    if (key in node || typeof key === "symbol" || key === "then") return node[key];
    return (...values) => {
      if (key === "child" || key === "content") node.kids.push(values[0]);
      else if (key === "children") node.kids.push(...values[0]);
      else if (key === "map") return values[0](proxy);
      else (node.calls[key] = values, node.all = [...(node.all || []), [key, ...values]]);
      return proxy;
    };
  } });
  return proxy;
}
const walk = node => node?.kids ? [node, ...node.kids.flatMap(walk)] : [node];
const texts = node => walk(node).filter(item => typeof item === "string" || typeof item === "number").map(String);
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);

class State {
  constructor(options) { this.text = options.value ?? ""; this.on_ = {}; }
  static new(options) { return new State(options); }
  value() { return this.text; }
  set_value(text) { this.text = text; }
  type(text) { this.text = text; this.on_.change?.(null, page.cx); }
  on(name, run) { this.on_[name] = run; }
  set_auto_grow() {}
  focus() { State.focused = this; }
  blur() {}
  release() { this.released = true; }
}
let page;

function open(t, { fail = () => null, timer } = {}) {
  const data = mkdtempSync(join(tmpdir(), "director-flows-")), calls = [], went = [];
  let pending = 0;
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const host = workflowsHost(element, {
    InputState: State, TextareaState: State, ticketQueue: () => "/queue.json", saveArgs: (root, id, changes) => ["add", changes],
    ticketCommand: async args => { calls.push(["ticket", args[1]]); return JSON.stringify({ id: "T-31" }); },
    exec: async (_env, argv) => {
      if (argv[1]?.endsWith("/awake.py")) return { code: 0, stdout: JSON.stringify(timer(...argv.slice(3))) };
      const at = argv.indexOf("--root"), args = argv.slice(at + 2, -1);
      assert.equal(argv[at + 1], "/work/acme-shop");
      assert.equal(argv.at(-1), "--json");
      calls.push(args);
      const failure = fail(args);
      if (failure) return { code: failure[1], stdout: "", stderr: `usage: x\ndirector-workflow: ${failure[0]}\n` };
      pending++;
      return new Promise(resolve => execFile("python3", [FAKE, "--data", data, ...args], (error, stdout, stderr) => { pending--; resolve({ code: error?.code || 0, stdout, stderr }); }));
    },
  });
  const cx = { notify() {}, stop_propagation() { cx.stopped = true; }, sleep: async () => {}, open_url: url => went.push(url), timer: { after() {}, every() {} },
    focus_handle: () => ({ focus() { this.focused = true; }, is_focused() { return this.focused; }, release() { this.released = true; } }),
    write_to_clipboard: text => went.push(text), spawn: run => { run(cx); },
    new(View, props) { const view = new View(); view.init(props, cx); return entity({ view, set_props(next) { view.update(next); page.drawn++; }, release() { view.released = true; } }); } };
  const theme = palette("dark"), owner = { live: { folder: "/work/acme-shop" }, openTicket: id => went.push(id), openDecision: id => went.push(id), openConnections: () => went.push("connections") };
  const part = new host.WorkflowsPart("/work/acme-shop", owner);
  const settle = async () => { do { for (let i = 0; i < 6; i++) await new Promise(setImmediate); } while (pending); };
  page = { host, part, cx, calls, went, data, settle, drawn: 0,
    draw: () => part.render(theme, cx),
    // Reads as poll() does, until nothing is due.
    async read(...what) { for (const key of what) part.due[key] = 0; for (let i = 0; i < 4; i++) { part.poll(cx); await settle(); } },
    demo: (...args) => new Promise((resolve, reject) => execFile("python3", [FAKE, "--data", data, "demo", ...args], e => e ? reject(e) : resolve())),
    async click(id) {
      const el = byId(page.draw(), id);
      assert.ok(el, `no control ${id}`);
      assert.ok(el.calls.on_click, `${id} is disabled`);
      el.calls.on_click[0]({}, cx);
      await settle();
    },
    async view(id) {
      await page.read("status");
      part.openFlow(id);
      await page.read("flow");
      part.canvasView.resized({ width: 1200, height: 700 }, cx);
      return part.canvasView;
    },
    // A click on a line of the list, so many pixels from its right edge.
    async row(id, right = 500) {
      const list = byId(page.draw(), "flows-list");
      list.calls.on_size_change[0]({ width: 900, height: 600 }, cx);
      list.calls.on_mouse_down[1]({ local_position: { x: 900 - right, y: 5 }, modifiers: {} });
      byId(page.draw(), "flows").calls.on_item_click[0]("r" + id, cx);
      await settle();
    },
    async press(key, modifiers = {}) { part.keys.key({ key, key_char: key.length === 1 ? key : undefined, keystroke: key, modifiers }, cx); await settle(); },
    // Events as the pointer sends them, at a place of the workflow.
    at: (x, y, more = {}) => ({ local_position: { x: part.open.view.x + x * part.open.view.z, y: part.open.view.y + y * part.open.view.z }, modifiers: {}, pressed_button: "left", ...more }),
    async drag(from, to) { const v = part.canvasView; v.down(page.at(...from), cx); for (const p of to) v.move(page.at(...p), cx); v.up(null, cx); await settle(); },
    async key(key, modifiers = {}) { part.canvasView.key({ key, modifiers }, cx); await settle(); } };
  t.after(() => part.close());
  return page;
}
const last = (calls, verb) => calls.filter(c => c[0] === verb).at(-1);

test("words: times, durations, waits and requests", t => {
  const { host } = open(t), now = Date.parse("2026-12-25T12:00:00Z");
  assert.equal(host.when("2026-12-25T11:55:00Z", now), "5 min ago");
  assert.equal(host.when("2026-12-25T11:59:50Z", now), "just now");
  assert.equal(host.when("2026-12-08T12:00:00Z", now), "Dec 8");
  assert.equal(host.when(null), "");
  assert.deepEqual([400, 12300, 200000, 3900000, undefined].map(host.took), ["0.4 s", "12 s", "3 min 20 s", "1 h 5 min", ""]);
  assert.equal(host.waitingFor({ for: "dev", dev: "fix-tests", ticket: "T-4", detail: "Every slot is used" }).text, "Waiting for a dev · T-4: Every slot is used");
  assert.equal(host.waitingFor({ for: "answer", decision: "D-1" }).action, "Answer in Decisions");
  assert.equal(host.waitingFor(null), null);
  assert.equal(host.askTicket("Create a workflow that tests every night. Then it mails me.").title, "Create a workflow that tests every night");
  assert.match(host.askTicket("x".repeat(300)).title, /^Create a workflow that x{89}…$/);
  assert.deepEqual([host.readField({ kind: "number" }, "2,5"), host.readField({ kind: "number" }, "={{ $json.n }}"), host.readField({ kind: "text" }, "7")],
    [{ value: 2.5 }, { value: "={{ $json.n }}" }, { value: "7" }]);
  for (const text of ["", "1,000", " 2,500 ", "-3,123", "1,000e2"]) assert.equal(host.readField({ kind: "number" }, text).error, "Enter a number.");
  assert.equal(host.readField({ kind: "number" }, "1.005").value, 1.005);
});

test("without n8n the page offers both ways in, and names what is missing", async t => {
  const p = open(t);
  await p.demo("no-docker");
  await p.read("status");
  let drawn = p.draw();
  assert.ok(texts(drawn).includes("Start n8n on this computer") && texts(drawn).includes("Use an n8n I already have"));
  assert.ok(texts(drawn).some(text => /needs Docker, which is not running/.test(text)));
  assert.equal(byId(drawn, "flows-setup").calls.on_click, undefined);
  assert.ok(!byId(drawn, "flows-header"), "no empty line under the bar");
  assert.ok(texts(drawn).some(text => /^A workflow repeats a job/.test(text)), "what it is for comes first");
  await p.click("flows-connections");
  await p.click("flows-license");
  assert.deepEqual(p.went, ["connections", "https://docs.n8n.io/sustainable-use-license/"]);
  await p.demo("none");
  await p.read("status");
  assert.ok(texts(p.draw()).some(text => /downloads about 310 MB/.test(text)), "the size is said before the click");
  await p.click("flows-setup");
  assert.deepEqual(last(p.calls, "setup"), ["setup", "--local", "--background"]);
  await p.read("status");
  assert.ok(texts(p.draw()).some(text => /Downloading n8n/.test(text)));
  await p.demo("failed");
  await p.read("status");
  assert.ok(texts(p.draw()).some(text => /Port 5678/.test(text)));
});

test("a setup that fails says why and can be tried again", async t => {
  const p = open(t, { fail: ([verb]) => verb === "setup" && ["Docker stopped answering.", 1] });
  await p.demo("none");
  await p.read("status");
  await p.click("flows-setup");
  const drawn = p.draw();
  assert.ok(texts(drawn).includes("Docker stopped answering.") && texts(drawn).includes("Try again"));
});

test("the list shows each workflow and turns it on, off or runs it", async t => {
  const p = open(t);
  await p.read("status", "list");
  const drawn = p.draw();
  assert.ok(byId(drawn, "flows-header"));
  for (const text of ["Nightly tests, then fix", "Every day at 02:00", "Never run", "10 h ago"]) assert.ok(texts(drawn).includes(text), text);
  // The switch and Run are drawn in the row, which reports where it was clicked.
  await p.row("wTriage", 60);
  assert.deepEqual(last(p.calls, "on"), ["on", "wTriage"]);
  assert.equal(p.part.open, null);
  await p.row("wNightly", 20);
  assert.equal(p.part.open.id, "wNightly");
  assert.equal(p.part.open.shown, "1045");
  await p.read("flow", "run");
  assert.ok(["running", "success"].includes(p.part.open.run.status));
});

test("the list works from the keyboard, and a letter typed in the request stays there", async t => {
  const p = open(t);
  await p.read("status", "list");
  p.draw();
  await p.press("down"); await p.press("down");
  assert.equal(p.part.rows.cursor, "wTriage");
  await p.press("o");
  assert.deepEqual(last(p.calls, "on"), ["on", "wTriage"]);
  p.part.directorTyped = { key: "o", at: Date.now() };
  await p.press("o");
  assert.equal(last(p.calls, "off"), undefined);
  await p.press("a");
  assert.equal(State.focused, p.part.ask);
  await p.press("up");
  await p.press("enter");
  assert.equal(p.part.open.id, "wNightly");
  await p.read("flow");
  await p.press("h");
  assert.equal(p.part.open.panel, "runs");
  await p.press("escape");
  assert.equal(p.part.open.panel, null);
  await p.press("enter", { platform: true });
  assert.equal(p.part.open.shown, "1045");
});

test("asking the lead opens a ticket and keeps the text when it fails", async t => {
  const p = open(t);
  await p.read("status", "list");
  await p.click("flows-ask-send");
  assert.ok(texts(p.draw()).includes("Say what the workflow should do."));
  p.part.ask.type("checks the dependencies every Monday");
  await p.click("flows-ask-send");
  const [, ticket] = last(p.calls, "ticket");
  assert.equal(ticket.title, "Create a workflow that checks the dependencies every Monday");
  assert.equal(ticket.assignee, "lead");
  assert.match(ticket.detail, /leave it off/);
  assert.equal(p.part.ask.value(), "");
  assert.ok(texts(p.draw()).some(text => /T-31 is with the lead/.test(text)));
});

test("a file is uploaded and opened, and a wrong one is refused in words", async t => {
  const p = open(t), good = join(p.data, "good.json"), bad = join(p.data, "bad.json");
  writeFileSync(good, JSON.stringify({ name: "From the web", nodes: [{ id: "a", name: "Start", type: "n8n-nodes-base.webhook", position: [0, 0] }], connections: {} }));
  writeFileSync(bad, "{}");
  await p.read("status", "list");
  byId(p.draw(), "workflows-page").calls.on_drop[0]({ paths: [good, bad] }, p.cx);
  await p.settle();
  assert.ok(texts(p.draw()).includes("Upload one workflow file at a time."));
  assert.equal(last(p.calls, "save"), undefined);
  p.part.upload([bad], p.cx);
  await p.settle();
  assert.ok(texts(p.draw()).includes("This file is not an n8n workflow."));
  p.part.upload([good], p.cx);
  await p.settle();
  await p.read("flow");
  assert.equal(p.part.graph.name, "From the web");
});

test("the examples are in groups, and each says what it needs", async t => {
  const p = open(t);
  await p.read("status", "list");
  await p.click("flows-examples");
  const said = texts(p.draw()), groups = ["Every day", "Every week", "When something happens", "From another tool"].map(name => said.indexOf(name));
  assert.ok(groups.every((at, i) => at > (groups[i - 1] ?? -1)), groups.join());
  assert.ok(said.includes("Every day at 02:00") && !said.some(text => /Ready to use/.test(text)), "one that is ready only says when it runs");
  assert.ok(said.indexOf("Each example starts turned off. Review the details filled in from your project before you run it.") < groups[0]);
  assert.ok(said.some(text => /^Needs: GitHub's gh command, .+ · Every 15 minutes$/.test(text)));
  assert.equal(said.filter(text => text === "Use this").length, 15);
});

test("the start page and the examples are in the middle of a wide page", async t => {
  const p = open(t), middle = () => { const [column] = byId(p.draw(), "flows-scroll").kids; return [Boolean(byId(p.draw(), "flows-scroll").calls.items_center), Boolean(column.calls.w_full), column.calls.max_w?.[0] > 0]; };
  await p.read("status", "list");
  p.part.width = 1400;
  const { status } = p.part;
  p.part.status = { state: "off", docker: "running" };
  assert.ok(byId(p.draw(), "flows-local"));
  assert.deepEqual(middle(), [true, true, true]);
  p.part.status = status;
  await p.click("flows-examples");
  assert.deepEqual(middle(), [true, true, true]);
});

test("an example opens turned off, with what the project says filled in", async t => {
  const p = open(t);
  await p.read("status", "list");
  await p.click("flows-examples");
  await p.click("flow-example-use-nightly-tests");
  await p.read("flow", "list");
  assert.equal(p.part.graph.active, false);
  assert.equal(p.part.graph.nodes.find(n => n.name === "Run the tests").summary, "npm test");
  assert.ok(texts(p.draw()).some(text => /^Filled in from your project: Test command: npm test \(“Run the tests”\)\. Click a step to change it\. .+Europe\/Paris\.$/.test(text)));
  assert.equal(byId(p.draw(), "flow-needs"), undefined);
});

test("an example says what is left to do, and offers n8n only when the account goes there", async t => {
  const p = open(t);
  await p.read("status", "list");
  for (const [name, words, there] of [["linear-issues", /^Before you turn it on: A Linear credential in n8n/, true], ["ci-failed", /^Before you turn it on: GitHub's gh command/, false]]) {
    await p.click("flows-examples");
    await p.click("flow-example-use-" + name);
    await p.read("flow", "list");
    assert.ok(texts(p.draw()).some(text => words.test(text)), name);
    assert.equal(Boolean(byId(p.draw(), "flow-needs-open")), there, name);
    p.part.discard(p.cx);
  }
});

test("a setting is edited, saved once, and undo writes it back", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  const { input } = p.part.step;
  assert.equal(input["field run"].value(), "npm test");
  for (const text of ["npm t", "npm run", "npm run ci"]) input["field run"].type(text);
  input["field timeout"].type("30");
  assert.equal(p.part.open.history.past.length, 2);
  p.part.undo(p.cx);
  assert.equal(input["field timeout"].value(), "20");
  assert.ok(p.part.busy);
  await p.click("flow-save");
  assert.deepEqual(last(p.calls, "edit"), ["edit", "wNightly", "--ops", JSON.stringify([{ op: "set", node: "n2", path: "run", value: "npm run ci" }]), "--if-revision", "r1"]);
  assert.equal(p.part.busy, false);
  assert.equal(p.part.open.history.base.revision, "r2");
});

test("what is typed while something is saved is kept", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  const { input } = p.part.step;
  const during = (what, type) => p.part.write(p.cx, what, async () => { type(); });
  during("active", () => input["field run"].type("npm run ci"));
  await p.settle();
  assert.deepEqual(p.part.open.history.ops, [{ op: "set", node: "n2", path: "run", value: "npm run ci" }]);
  // Also when the answer writes the saved values back.
  p.part.save(p.cx);
  input["field run"].type("npm run all");
  await p.settle();
  assert.equal(last(p.calls, "edit")[3], JSON.stringify([{ op: "set", node: "n2", path: "run", value: "npm run ci" }]));
  assert.equal(input["field run"].value(), "npm run all");
  assert.deepEqual(p.part.open.history.ops, [{ op: "set", node: "n2", path: "run", value: "npm run all" }]);
});

test("what is typed while something is saved is kept when another step is opened meanwhile", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  p.part.write(p.cx, "active", async () => {
    p.part.step.input["field run"].type("npm run ci");
    p.part.select({ node: "n1" }, p.cx);
  });
  await p.settle();
  assert.deepEqual(p.part.open.history.ops, [{ op: "set", node: "n2", path: "run", value: "npm run ci" }]);
  p.part.write(p.cx, "active", async () => {
    p.part.select({ node: "n2" }, p.cx);
    p.part.step.input["field run"].type("npm run all");
    p.part.select({ node: "n1" }, p.cx);
    p.part.select({ node: "n2" }, p.cx);
  });
  await p.settle();
  assert.equal(p.part.step.input["field run"].value(), "npm run all");
  assert.equal(p.part.open.history.ops[0].value, "npm run all");
});

test("a stopped n8n says why when the reason is known", async t => {
  const p = open(t);
  await p.read();
  Object.assign(p.part, { open: null, status: { ...p.part.status, state: "stopped", problem: "Docker is not running. Start it, then start n8n." } });
  const shown = texts(p.draw());
  assert.ok(shown.includes("n8n is stopped") && shown.includes("Docker is not running. Start it, then start n8n."));
});

test("a run that waits for someone is read less often than one that works", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.read();
  const o = p.part.open, now = Date.now(), next = (status, ago) => {
    Object.assign(o, { shown: "9", run: { id: "9", status, nodes: [] } });
    p.part.due = { status: now, list: now, flow: now, runs: now, run: now - ago };
    return p.part.nextRead();
  };
  assert.equal(next("running", 1100), "run");
  assert.equal(next("waiting", 1100), null);
  assert.equal(next("waiting", 3100), "run");
});

test("a list that takes long is read less often", async t => {
  const p = open(t), real = Date.now;
  t.after(() => { Date.now = real; });
  await p.read("status", "list");
  const now = real(), next = ago => { p.part.due = { status: now, list: now - ago }; return p.part.nextRead(); };
  Date.now = () => now;
  p.part.command = async () => { Date.now = () => now; return []; };
  const reads = async ms => { Date.now = () => now - ms; await p.part.read_list(null); };
  await reads(300);
  assert.equal(next(4000), "list", "a quick one keeps its pace");
  await reads(3000);
  assert.deepEqual([next(4000), next(14999), next(15000)], [null, null, "list"]);
  await reads(29000);
  assert.equal(next(60000), "list", "never more than a minute");
});

test("a run that cannot be read says why, and is not asked for every second", async t => {
  let broken = true;
  const p = open(t, { fail: ([verb]) => broken && ["run-show", "runs"].includes(verb) && [verb === "runs" ? "n8n refused the API key" : "Unknown run: 99", 3] });
  await p.view("wNightly");
  p.part.showRuns(p.cx);
  p.part.showRun("99");
  await p.read();
  const shown = texts(p.draw());
  assert.ok(shown.includes("This run cannot be read. Unknown run: 99") && !shown.includes("Reading the run…"));
  assert.ok(shown.includes("n8n refused the API key") && !shown.includes("Reading the runs…"));
  const asked = () => p.calls.filter(c => c[0] === "run-show").length, before = asked();
  p.part.due.run -= 1500;
  p.part.poll(p.cx);
  await p.settle();
  assert.equal(asked(), before);
  broken = false;
  p.part.showRun("99");
  await p.read("run", "runs");
  assert.ok(!texts(p.draw()).includes("n8n refused the API key"));
});

test("a wrong number or a name already used is marked and is not saved", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  p.part.step.input["field timeout"].type("soon");
  p.part.step.input.name.type("Every night");
  assert.equal(p.part.open.history.dirty, false);
  const drawn = texts(p.draw());
  assert.ok(drawn.includes("Enter a number.") && drawn.some(text => /Another step is called/.test(text)));
  p.part.step.input["field run"].type("npm run ci");
  await p.click("flow-save");
  assert.equal(last(p.calls, "edit"), undefined);
  assert.match(p.part.failed, /Correct the marked setting/);
});

test("an edit that n8n refuses says why and keeps the edits", async t => {
  let refused = true;
  const p = open(t, { fail: args => refused && args.includes("edit") && ["Unrecognized node type: acme.warehouse", 4] });
  await p.view("wNightly");
  p.part.edit([{ op: "set", node: "n2", path: "run", value: "npm run ci" }], null, p.cx);
  await p.click("flow-save");
  const said = texts(p.draw());
  assert.ok(said.includes("Unrecognized node type: acme.warehouse") && !said.some(text => /^Changed in n8n/.test(text)), said.join(" | "));
  assert.equal(p.part.open.history.ops.length, 1);
  refused = false;
  await p.click("flow-save");
  assert.equal(nodeById(p.part.graph, "n2").fields[0].value, "npm run ci");
  assert.equal(p.part.open.history.dirty, false);
});

test("changed in n8n meanwhile: the edits are kept, and the page says what met", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.edit([{ op: "set", node: "n2", path: "run", value: "npm run ci" }], null, p.cx);
  p.part.edit([{ op: "move", node: "n4", x: 720, y: 0 }], null, p.cx);
  await p.demo("touch", "wNightly");
  await p.click("flow-save");
  assert.ok(texts(p.draw()).some(text => /^Changed in n8n/.test(text)));
  assert.equal(p.part.open.history.ops.length, 2);
  assert.equal(byId(p.draw(), "flow-save").calls.on_click, undefined);
  await p.click("flow-reload");
  assert.ok(texts(p.draw()).some(text => /2 changes kept .*Changed on both sides, yours is shown: Run the tests · Command/.test(text)));
  await p.click("flow-save");
  assert.equal(p.part.open.history.base.revision, "r3");
  assert.equal(nodeById(p.part.graph, "n2").fields[0].value, "npm run ci");
});

test("a change made in n8n shows by itself when nothing was edited here", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.read("list");
  await p.demo("touch", "wNightly");
  await p.read("list");
  assert.equal(nodeById(p.part.graph, "n2").fields[0].value, "npm test --ci");
  assert.equal(p.part.open.conflict, undefined);
});

test("dragging moves one step, redraws only the drawing and is one undo", async t => {
  const p = open(t), view = await p.view("wNightly"), drawn = p.drawn;
  let page = 0;
  p.part.redraw = (redraw => cx => { page++; redraw.call(p.part, cx); })(p.part.redraw);
  view.down(p.at(720, 60), p.cx);
  for (let i = 1; i <= 20; i++) view.move(p.at(720 + i * 5, 60 + i * 3), p.cx);
  assert.equal(page, 0);
  assert.equal(p.drawn, drawn);
  view.up(null, p.cx);
  await p.settle();
  const n = nodeById(p.part.graph, "n4");
  assert.deepEqual([n.x, n.y], [800, 96]); // on n8n's grid
  assert.equal(p.part.open.history.past.length, 1);
  assert.equal(p.part.step, null); // a drag does not open the panel
  view.render(p.cx);
});

test("a second workflow opened at the same size is drawn at once", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.click("flow-back");
  p.part.openFlow("wReport");
  await p.read("flow"); // no size event: the drawing did not change size
  assert.ok(p.part.open.view.z > 0);
  assert.ok(texts(p.part.canvasView.render(p.cx)).includes("Read orders"));
});

test("a click opens a step, a link is dropped on a step, picked and deleted", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.drag([720, 60], []);
  assert.equal(p.part.step.id, "n4");
  await p.drag([800, 80], [[1000, 200], [1200, 340]]); // from its output to "Good to merge?"
  assert.deepEqual(p.part.open.history.ops, [{ op: "connect", from: "n4", out: 0, to: "n7", in: 0 }]);
  await p.drag([160, 208], []);
  assert.deepEqual([p.part.open.sel.edge.from, p.part.open.sel.edge.to], ["n1", "n2"]);
  await p.key("backspace");
  assert.equal(p.part.open.history.ops.length, 2);
  await p.drag([-200, -200], []);
  assert.equal(p.part.open.sel, null);
  const before = { ...p.part.open.view };
  await p.drag([-200, -200], [[-150, -180]]);
  assert.ok(p.part.open.view.x > before.x);
});

test("everything on the drawing works from the keyboard", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.key("right");
  assert.equal(p.part.open.sel.node, "n1");
  await p.key("right"); await p.key("right");
  assert.equal(p.part.open.sel.node, "n3");
  assert.equal(p.part.step, null);
  await p.key("enter");
  assert.equal(p.part.step.id, "n3");
  assert.equal(State.focused, p.part.step.input.name);
  await p.key("down", { shift: true }); await p.key("down", { shift: true });
  await p.key("d");
  await p.key("c"); await p.key("c"); await p.key("right"); await p.key("right"); // its second output, two steps on
  p.part.canvasView.render(p.cx);
  const { to } = p.part.open.linking;
  await p.key("enter");
  assert.deepEqual(p.part.open.history.ops, [{ op: "move", node: "n3", x: 448, y: 192 }, { op: "disable", node: "n3", value: true }, { op: "connect", from: "n3", out: 1, to, in: 0 }]);
  assert.equal(p.part.open.history.past.length, 3);
  await p.key("escape");
  assert.equal(p.part.open.panel, null);
  await p.key("delete");
  assert.equal(nodeById(p.part.graph, "n3"), undefined);
  assert.equal(p.part.open.sel, null);
  // Save and undo belong to the page.
  assert.ok(byId(p.draw(), "workflows-page").calls.on_key_down);
  await p.press("z", { platform: true });
  assert.ok(nodeById(p.part.graph, "n3"));
  await p.press("z", { platform: true, shift: true });
  await p.press("s", { platform: true });
  assert.equal(p.part.open.history.base.revision, "r2");
});

test("a run says who has the next move and leads there", async t => {
  const p = open(t);
  await p.view("wNightly");
  const run = waiting => ({ id: "9", workflow: "wNightly", status: "waiting", mode: "manual", started_at: new Date().toISOString(), duration: null,
    nodes: [{ id: "n1", state: "success", duration: 5, items: [1], output: "[]" }, { id: "n7", state: "waiting", items: [], waiting }, { id: "n8", state: "pending", items: [], waiting: null }] });
  Object.assign(p.part.open, { shown: "9", run: run({ for: "answer", decision: "D-1" }) });
  assert.ok(texts(p.draw()).includes("Waiting for your answer"));
  await p.click("flow-run-next");
  p.part.open.run = run({ for: "dev", ticket: "T-11" });
  await p.click("flow-run-next");
  assert.deepEqual(p.went, ["D-1", "T-11"]);
  const labels = walk(p.part.canvasView.render(p.cx)).map(n => n?.calls?.accessibility_label?.[0]).filter(Boolean);
  assert.ok(labels.includes("Good to merge?, Ask you, waiting"));
});

test("a failed run shows the step and its error, and can be retried", async t => {
  const p = open(t);
  await p.view("wBig");
  await p.click("flow-runs");
  await p.read("runs");
  await p.click("flow-run-1042");
  await p.read("run");
  await p.click("flow-run-error");
  assert.equal(p.part.step.id, "b7");
  assert.ok(texts(p.draw()).some(text => /expected 200, received 401/.test(text)));
  await p.click("flow-run-retry");
  assert.deepEqual(last(p.calls, "retry"), ["retry", "1042"]);
  await p.read("run");
  await p.click("flow-run-cancel");
  await p.read("run");
  assert.equal(p.part.open.run.status, "canceled");
});

test("a test says what each step would do, and a branch can be taken instead", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.click("flow-test");
  assert.deepEqual(last(p.calls, "test"), ["test", "wNightly"]);
  assert.equal(last(p.calls, "run"), undefined);
  let said = texts(p.draw());
  for (const words of ["Test: nothing real happened", "Would run: npm test", "Would ask a dev: Fix the nightly tests", "Not reached: Tell the team."]) assert.ok(said.includes(words), words);
  assert.equal(byId(p.draw(), "flow-run-retry"), undefined);
  assert.ok(texts(p.part.canvasView.render(p.cx)).includes("Would run: npm test"));
  await p.click("flow-take-n3-0");
  assert.deepEqual(last(p.calls, "test"), ["test", "wNightly", "--take", "n3=0"]);
  said = texts(p.draw());
  assert.ok(said.some(words => words.startsWith("Would run: Slack")) && !said.includes("Would run a dev: Fix the nightly tests"));
  await p.click("flow-run-again");
  assert.deepEqual(last(p.calls, "test"), ["test", "wNightly", "--take", "n3=0"]);
  await p.click("flow-take-n3-data");
  assert.deepEqual(last(p.calls, "test"), ["test", "wNightly"]);
  await p.click("flow-runs");
  await p.read("runs");
  assert.ok(texts(p.draw()).includes("test"));
  await p.click("flow-run-hide");
  assert.equal(p.part.open.run, null);
});

test("a test takes the changes that are not saved, and leaves them so", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.edit([{ op: "move", node: "n1", x: 16, y: 160 }], null, p.cx);
  await p.press("t");
  assert.deepEqual(last(p.calls, "test"), ["test", "wNightly", "--ops", JSON.stringify(p.part.open.history.ops), "--if-revision", "r1"]);
  assert.ok(p.part.open.history.dirty);
  assert.equal(last(p.calls, "edit"), undefined);
});

test("a test from the list opens the workflow, and a refusal is said", async t => {
  let refuse = false;
  const p = open(t, { fail: args => args[0] === "test" && refuse && ["Nothing starts this workflow.", 4] });
  await p.read("status", "list");
  p.part.rows.cursor = "wReport";
  await p.press("t");
  assert.deepEqual([p.part.open.id, p.part.open.run.test, p.part.open.panel], ["wReport", true, "test"]);
  refuse = true;
  await p.read("flow");
  await p.click("flow-test");
  assert.ok(texts(p.draw()).some(words => /Nothing starts this workflow/.test(words)));
});

test("a run that starts late never shows on another workflow", async t => {
  const p = open(t);
  await p.view("wNightly");
  const { command } = p.part;
  for (const [verb, start] of [["retry", () => p.part.retryRun(p.cx)], ["run", () => p.part.run("wNightly", p.cx)]]) {
    let answer;
    p.part.openFlow("wNightly");
    await p.read("flow");
    p.part.showRun("1");
    p.part.command = args => args[0] === verb ? new Promise(resolve => { answer = resolve; }) : command.call(p.part, args);
    start();
    p.part.closeFlow(); // the person went back, and opened another one or nothing
    if (verb === "run") p.part.openFlow("wOther");
    answer({ run: "77" });
    await p.settle();
    assert.equal(p.part.failed, null, verb);
    assert.equal(p.part.open?.id, verb === "run" ? "wOther" : undefined);
    assert.ok(!p.part.open?.shown);
  }
});

test("a workflow that runs commands waits for the person to allow them", async t => {
  const p = open(t), asks = () => texts(p.draw()).some(text => /They are off for this project/.test(text));
  await p.read("status");
  assert.equal(p.part.status.bridge.commands, true);
  p.part.allowCommands(false, p.cx);
  await p.settle();
  await p.view("wReport"); // asks the team for nothing
  assert.equal(asks(), false);
  await p.view("wNightly");
  assert.ok(asks());
  await p.click("flow-commands-on");
  assert.deepEqual(last(p.calls, "commands"), ["commands", "on"]);
  assert.equal(asks(), false);
});

test("leaving with changes asks first", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.edit([{ op: "disable", node: "n4", value: true }], null, p.cx);
  await p.click("flow-back");
  assert.ok(p.part.open && texts(p.draw()).some(text => /Save your 1 change before you leave/.test(text)));
  await p.click("flow-leave-save");
  assert.equal(p.part.open, null);
  assert.ok(last(p.calls, "edit"));
});

test("n8n stops while a workflow is open: it stays on screen with its edits", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.edit([{ op: "disable", node: "n4", value: true }], null, p.cx);
  await p.demo("stopped");
  await p.click("flow-save");
  assert.equal(p.part.failed, "n8n is not running");
  await p.read("status");
  assert.ok(texts(p.draw()).some(text => /does not answer/.test(text)));
  assert.equal(p.part.open.history.dirty, true);
});

test("every control can be reached with the keyboard, and closing releases it all", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n5" }, p.cx);
  p.draw();
  await p.settle();
  p.draw();
  await p.settle();
  assert.ok(p.part.directorShown.size > 12);
  for (const id of p.part.directorShown) assert.ok(p.part.directorFocus.get(id), id);
  const { step, canvas, ask } = p.part, handles = [...p.part.directorFocus.values()];
  p.part.close();
  assert.ok(handles.every(h => h.released) && Object.values(step.input).every(s => s.released) && canvas.view.released && ask.released);
  assert.equal(p.host.canvasParts.size, 0);
});

test("the page never writes a file itself", () => {
  const source = readFileSync(new URL("../mods/director/workflows.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /writeTextFile/);
});

test("the first poll after opening sees a new revision", async t => {
  const p = open(t);
  await p.view("wNightly");
  await p.demo("touch", "wNightly");
  await p.read("list");
  assert.equal(p.part.graph.revision, (await p.part.command(["show", "wNightly"])).revision);
});

test("typing while saving on the way out keeps the workflow open", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  const field = p.part.step.input["field run"];
  field.type("test one");
  await p.click("flow-back");
  byId(p.draw(), "flow-leave-save").calls.on_click[0]({}, p.cx);
  field.type("test two");
  await p.settle();
  assert.match(last(p.calls, "edit")[3], /test one/);
  assert.ok(p.part.open?.history.dirty);
  assert.match(JSON.stringify(p.part.open.history.ops), /test two/);
});

test("typing while asking the lead keeps the next request", async t => {
  const p = open(t);
  await p.read("list");
  p.part.ask.type("Send a report");
  p.part.askLead(p.cx);
  p.part.ask.type("Send a report every Monday");
  await p.settle();
  assert.equal(p.part.ask.value(), " every Monday");
});

test("Run refuses an invalid setting even without other edits", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  p.part.step.input["field timeout"].type("soon");
  await p.click("flow-run");
  assert.ok(!last(p.calls, "run"));
  assert.match(p.part.failed, /marked setting/);
});

test("deleting the step being linked cancels the link", async t => {
  const p = open(t), view = await p.view("wNightly");
  p.part.select({ node: "n2" }, p.cx);
  await p.key("c");
  assert.ok(p.part.open.linking);
  await p.click("flow-step-delete");
  view.render(p.cx);
  assert.equal(p.part.open.linking, null);
});

test("only the examples Back button promises Escape", async t => {
  const p = open(t);
  await p.read("status", "list");
  await p.click("flows-examples");
  assert.equal(byId(p.draw(), "flow-examples-back").calls.tooltip[0], "Back to Workflows (Esc)");
  await p.press("escape");
  await p.view("wNightly");
  await p.press("escape");
  assert.equal(p.part.open.id, "wNightly");
  assert.equal(byId(p.draw(), "flow-back").calls.tooltip[0], "Back to Workflows");
});

// What scrolls, the handle of its view, and the controls that Tab reaches, in order: each one is in its own child of what scrolls, or shares it with the one before.
const follows = (area, scroll, ids) => {
  const found = ids.map(id => area.kids.findIndex(row => byId(row, id))), went = [];
  scroll.scroll_to_item = i => went.push(i);
  assert.ok(found.every((row, i) => row >= (found[i - 1] ?? 0)), `${ids}: ${found}`);
  for (const row of found) area.kids[row].calls.on_key_up[0]({ key: "tab" }, page.cx);
  assert.deepEqual(went, found);
  return new Set(found).size;
};

test("Tab brings each control of the Workflows pages into view: its row is a direct child of what scrolls", async t => {
  const p = open(t), { part } = p;
  await p.read("status", "list");
  await p.click("flows-examples");
  let area = byId(p.draw(), "flows-scroll");
  const uses = walk(area).map(node => node?.calls?.id?.[0]).filter(id => id?.startsWith("flow-example-use-") && !id.endsWith("-key"));
  assert.equal(follows(area, part.scroll, [...new Set(uses)]), 15);
  part.examples = null;
  const { status } = part;
  part.status = { state: "off", docker: "running" };
  part.width = 500;
  assert.equal(follows(byId(p.draw(), "flows-scroll"), part.scroll, ["flows-setup", "flows-connections", "flows-license"]), 3);
  Object.assign(part, { status, width: 1200 });
  await p.view("wNightly");
  part.select({ node: "n5" }, p.cx);
  const ids = ["flow-step-name", "flow-field-member", "flow-field-title", "flow-field-task", "flow-in-0", "flow-out-0-0", "flow-step-delete"];
  assert.equal(follows(byId(p.draw(), "flow-step"), part.panelScroll, ids), ids.length);
  await p.click("flow-runs");
  await p.read("runs");
  area = walk(p.draw()).find(node => node?.calls?.id?.[0] === "flow-runs" && node.calls.track_scroll);
  const runs = part.open.runs.map(run => "flow-run-" + run.id);
  assert.ok(runs.length > 1);
  assert.equal(follows(area, part.panelScroll, runs), runs.length);
});

test("the workflow timer has its own end, reports a refusal and never changes a schedule", async t => {
  const calls = [];
  let denied = true;
  const p = open(t, { timer: (...args) => {
    calls.push(args);
    if (args[0] === "battery") return { battery: true };
    return denied ? { error: "Cannot prevent sleep." } : { id: "request" };
  } });
  await p.read("status");
  assert.deepEqual(calls, []);
  const before = p.calls.length;
  await p.click("flows-awake");
  assert.match(texts(p.draw()).join("|"), /On battery/);
  p.part.awakeEnd.type("2000-01-01 09:00");
  await p.click("flows-start-timer");
  assert.match(texts(p.draw()).join("|"), /future local time/);
  assert.deepEqual(calls, [["battery"]]);
  p.part.awakeEnd.type("2090-02-14 08:15");
  await p.click("flows-start-timer");
  assert.match(texts(p.draw()).join("|"), /Cannot prevent sleep/);
  denied = false;
  await p.click("flows-start-timer");
  assert.match(texts(p.draw()).join("|"), /Awake until Feb 14, 08:15/);
  assert.deepEqual(calls.at(-1), ["start", String(new Date(2090, 1, 14, 8, 15).getTime() / 1000)]);
  await p.click("flows-stop-timer");
  assert.deepEqual(calls.at(-1), ["stop", "request"]);
  assert.ok(byId(p.draw(), "flows-awake"));
  assert.equal(p.calls.length, before);
});

test("in a narrow toolbar Test stays before Run and previews unsaved changes without saving", async t => {
  const p = open(t);
  await p.view("wNightly");
  p.part.width = 420;
  for (const dirty of [false, true]) {
    if (dirty) p.part.edit([{ op: "move", node: "n1", x: 16, y: 160 }], null, p.cx);
    const bar = byId(p.draw(), "flow-toolbar"), labels = texts(bar);
    assert.ok(byId(bar, "flow-test"));
    assert.deepEqual(labels.slice(-2), ["Test", dirty ? "Save and run" : "Run"]);
  }
  await p.click("flow-test");
  assert.ok(last(p.calls, "test").includes("--ops"));
  assert.equal(last(p.calls, "run"), undefined);
  assert.equal(last(p.calls, "edit"), undefined);
});

test("a slow execution gives the list and history a turn before the next poll", async () => {
  let now = 1000000, reading;
  const { WorkflowsPart } = workflowsHost(element, { Date: { now: () => now } });
  const part = new WorkflowsPart("/work/acme-shop", {}), calls = [];
  Object.assign(part, { directorFocus: true, status: { state: "ready" },
    open: { history: {}, panel: "runs", shown: "1045", run: { status: "running" }, errors: {} } });
  for (const task of ["status", "list", "run", "runs"]) part["read_" + task] = async () => {
    calls.push(task);
    now += task === "run" ? 1100 : 100;
    if (calls.length > 10) part.closed = true;
    return false;
  };
  const cx = { spawn(fn) { reading = fn(cx); } };
  part.poll(cx);
  await reading;
  assert.deepEqual(calls, ["status", "run", "list", "runs"]);
  assert.equal(part.nextRead(), null);
  now += 800;
  assert.equal(part.nextRead(), "run");
  calls.length = 0;
  now += 6000;
  part.read_list = async () => { calls.push("list"); now += 5000; return false; };
  part.poll(cx);
  await reading;
  assert.deepEqual(calls, ["run", "list", "runs"], "one turn per read even when the list also takes too long");
});
