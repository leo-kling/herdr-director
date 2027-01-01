/*
 * The Workflows page: n8n runs the workflows, the lead writes them, and here the user looks at them, runs them, touches
 * them up and follows each step. Everything goes through director-workflow (CONTRACT.md, "Workflows"): nothing here
 * knows n8n itself.
 * Keep one WorkflowsPart per bar. Call poll(cx) every 500 ms while the page shows, render(t, cx) and close().
 * owner: openTicket(id, cx), openDecision(id, cx) and openConnections(cx), each optional.
 * pages(t): the button of the pages in a narrow tab, or null.
 */
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { appHome, exec, pickFiles, readTextFile, settings } from "herdr";
import { buttonSize, cachedPython, lineHeight, radius, size, toolError, type } from "./director.js";
import { button, card, cell, createInput, crumbs, createList, emptyState, followTab, iconButton, initControls, input, keyRouter, keyText, line, menu, openMenu, popover, propertyRow, releaseControls, removeInput, row, rowList, rowText, rowTitle, scrollPage, settingGroup, settingRow, settingRows, smallButton, spaced, statusIcon, switchMark, syncControls, text, textarea, toggle, uiIcon, typedSince } from "./components.js";
import { awakeHint, awakeLabel, awakeUntil, awayDeadline, batteryWarning, checkBattery, startTimer, stopTimer } from "./awake.js";
import { ago } from "./terms.js";
import { saveArgs, ticketCommand, ticketQueue } from "./ticket-model.js";
import { History, nodeById, ports, renameError, sameEdge, isMain } from "./flow.js";
import { FlowCanvas, canvasParts, nodeIcon, runIcon, runName } from "./canvas.js";

const NARROW = 760, PANEL = 320; // wider than size.properties: code, output and errors are read here
// The controls of a row, in pixels from its right edge: Run, then the switch.
const RUN_AT = 44, SWITCH_AT = [44, 84];
export const LICENSE = "https://docs.n8n.io/sustainable-use-license/";
const DOCKER = "https://www.docker.com/products/docker-desktop/";
const message = e => String(e?.message ?? e).slice(0, 400);
const TEST = "See what each step would do. Nothing real happens";
const COMMAND = "Run a command"; // the step's label in director-workflow
// Where a test took the data of a step from. See CONTRACT.md, "A test run".
const SAMPLE = { none: "No sample data: the steps after it can miss something.", given: "Your sample data.", pinned: "The data pinned in n8n.", example: "Sample data of the example.",
  "last run": "The data of the last run that succeeded." };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const when = (iso, now = Date.now()) => ago(iso, now) || "";
export function took(ms) {
  if (!Number.isFinite(ms)) return "";
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.floor(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${Math.floor(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
}
const liveRun = run => ["queued", "running", "waiting"].includes(run?.status);
// Steps that did not start are in the answer too.
const ranSteps = run => (run?.nodes || []).filter(n => !["pending", "skipped"].includes(n.state));
const elapsed = run => run.duration ?? (liveRun(run) ? Date.now() - Date.parse(run.started_at) : null);

// A switch shows no tooltip of its own: this goes on the box around it.
const byItself = w => w.active ? `Runs by itself: ${w.trigger}` : `Off: runs only when you start it. When on: ${w.trigger}`;

// Who has the next move, and where to go for it.
function waitingFor(w) {
  if (!w) return null;
  const about = w.detail ? `: ${w.detail}` : "", ticket = w.ticket ? ` · ${w.ticket}` : "";
  if (w.for === "answer") return { text: `Waiting for your answer${about}`, action: "Answer in Decisions", decision: w.decision, you: true };
  if (w.for === "lead") return { text: `Waiting for the lead${ticket}${about}`, action: w.ticket && `Open ${w.ticket}`, ticket: w.ticket };
  if (w.for === "dev") return { text: `Waiting for a dev${ticket}${about}`, action: w.ticket && `Open ${w.ticket}`, ticket: w.ticket };
  if (w.for === "time") {
    const at = new Date(w.until);
    return { text: Number.isFinite(at.getTime()) ? `Waiting until ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "Waiting for the time to come" };
  }
  return { text: `${w.for === "command" ? "Waiting for the command to end" : "Waiting for a call to its address"}${about}` };
}
// The lead writes the workflow, so what the person types becomes a ticket.
function askTicket(sentence) {
  const wish = sentence.trim().replace(/\s+/g, " ").replace(/^(please )?(create|make|write|build)( me)? a workflow (that|which|to) /i, "").replace(/[.\s]+$/, "");
  const first = wish.split(/(?<=[.!?;]) /)[0].replace(/[.;]$/, "");
  return { title: `Create a workflow that ${[...first].length > 90 ? [...first].slice(0, 89).join("").trimEnd() + "…" : first}`,
    detail: `Create an n8n workflow for this project that ${wish}.\n\nWrite it with director-workflow, show it, and leave it off: the user turns it on from the Workflows page.` };
}

// The sandbox puts its stand-in here.
export const cli = { path: null };
export async function workflowCommand(root, args, { run = exec, timeout = 30000 } = {}) {
  const env = [`HERDR_APP_HOME=${appHome()}`], words = ["--root", root, ...args, "--json"];
  const r = await (cli.path ? run("env", [...env, "python3", cli.path, ...words], { timeout })
    : cachedPython(run, appHome(), "director-workflow", words, { timeout }, env));
  if (r?.code === 0) return r.stdout?.trim() ? JSON.parse(r.stdout) : null;
  throw toolError("director-workflow", r);
}
// Scheduled workflows reach the team through the bridge, which a reboot stops. Nothing runs until n8n is set up, and
// nothing is said here: the Workflows page shows what is wrong.
export async function wakeBridge(root) {
  try {
    const saved = JSON.parse(await readTextFile(`${appHome()}/data/director/workflows/settings.json`));
    if (saved?.connection) await workflowCommand(root, ["bridge", "--ensure"]);
  } catch {}
}

const shown = value => value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
// A number field also takes an n8n expression. Returns { value } or { error }.
function readField(field, text) {
  if (field.kind !== "number" || text.trim().startsWith("=")) return { value: text };
  if (/,\d{3}(?:[eE][+-]?\d+)?$/.test(text.trim())) return { error: "Enter a number." };
  const value = Number(text.trim().replace(",", "."));
  return text.trim() && Number.isFinite(value) ? { value } : { error: "Enter a number." };
}
const optionList = field => (field.options || []).map(o => typeof o === "object" && o ? { value: o.value, label: (o.label ?? shown(o.value)) || "None" } : { value: o, label: shown(o) || "None" });

const inputId = key => key === "name" ? "flow-step-name" : "flow-" + key.replace(" ", "-");

let nextKey = 0;
export class WorkflowsPart {
  constructor(root, owner) {
    Object.assign(this, { root, owner, status: null, list: null, error: null, failed: null, notice: null, open: null, examples: null, all: false,
      saving: false, late: new Map(), due: {}, key: "flow-" + ++nextKey, jobs: [] });
  }
  took(ms) { return took(ms); }

  init(cx) {
    this.scroll = ScrollHandle.new();
    this.panelScroll = ScrollHandle.new();
    initControls(this, cx, [], true);
    this.awakeEnd = createInput(this, "flows-until", { placeholder: "YYYY-MM-DD HH:MM",
      onChange: () => { this.timerError = null; }, onSubmit: (_, cx) => this.startAwake(cx) });
    this.ask = createInput(this, "flows-ask", { placeholder: "runs the tests every night and asks a dev to fix what fails", onChange: () => { this.askError = null; }, onSubmit: (_, cx) => this.askLead(cx) });
    this.rows = createList(this, "flows");
    this.keys = keyRouter(this, cx, { page: () => this.pageKeys(), list: () => this.ready && !this.open && !this.examples ? this.rows : null });
    canvasParts.set(this.key, this);
    this.canvas = cx.new(FlowCanvas, { key: this.key, turn: 0 });
    this.listen(cx);
  }
  // What the drawing asks of the page runs here, in a task of the page. See canvas.js.
  listen(cx) {
    cx.spawn(async cx => {
      while (this.directorFocus) {
        while (this.jobs.length) {
          try { this.jobs.shift()(cx); } catch (e) { this.failed = message(e); }
          this.redraw(cx);
        }
        await new Promise(resolve => { this.wake = resolve; });
      }
    });
  }
  act(job) { this.jobs.push(job); this.wake?.(); }
  // Both views. Never call it from render.
  redraw(cx) {
    cx.notify();
    if (this.canvas) this.canvas.set_props({ key: this.key, turn: this.turn = (this.turn || 0) + 1 });
  }
  close() {
    this.closed = true;
    this.closeFlow();
    if (!this.directorFocus) return;
    releaseControls(this);
    for (const handle of [this.scroll, this.panelScroll, this.canvas]) handle.release();
    canvasParts.delete(this.key);
    this.directorFocus = this.canvas = null;
    this.wake?.();
  }
  // A project switch waits for this, as it waits for an open ticket.
  get busy() { return Boolean(this.saving || this.startingTimer || this.open?.history?.dirty); }
  get texts() {
    return [[this.root + "\nnew", this.ask?.value() ?? ""], ...(this.open?.history?.dirty ? [[this.root + "\n" + this.open.id, "changed"]] : [])];
  }
  nameOf(id) { return this.list?.find(flow => flow.id === id)?.name; }
  get ready() { return this.status?.state === "ready"; }
  command(args, options) { return workflowCommand(this.root, args, options); }

  // ── Reading. One command at a time: each is a process and a request to n8n ──
  poll(cx) {
    if (!this.directorFocus) this.init(cx);
    if (this.reading || this.saving) return;
    if (!this.nextRead()) return;
    this.reading = true;
    cx.spawn(async cx => {
      // Each read gets one turn, even if another takes longer than its interval.
      const seen = new Set();
      try {
        for (let task; !this.closed && !this.saving && (task = this.nextRead(seen));) {
          seen.add(task);
          await this.read(task, cx);
        }
      }
      finally { this.reading = false; }
    });
  }
  nextRead(seen) {
    const now = Date.now(), late = (what, ms) => !seen?.has(what) && now - (this.due[what] ?? 0) >= ms, o = this.open;
    return late("status", this.ready ? 15000 : this.status?.state === "starting" || this.working ? 1500 : 5000) ? "status"
      : !this.ready ? null
        : o && !o.history ? late("flow", 5000) && "flow"
          : o?.shown && (!o.run || liveRun(o.run)) && late("run", o.run?.status === "waiting" ? 3000 : 1000) ? "run"
            : late("list", this.listEvery ?? 4000) ? "list"
              : o?.panel === "runs" && late("runs", 5000) ? "runs" : null;
  }
  async read(task, cx) {
    const o = this.open, started = Date.now();
    this.due[task] = started;
    let delay = 0;
    try {
      const news = await this["read_" + task](o, cx) !== false;
      if (o) delete o.errors[task];
      if (news && !this.closed) this.redraw(cx);
    }
    catch (e) {
      if (this.closed) return;
      if (e.code === 5) this.due.status = 0; // n8n went away: list is not due again before status says so
      else if (task === "list" || task === "status") this.error = message(e);
      else if (this.open === o && o) {
        o.errors[task] = message(e);
        this[task + "Seen"] = null;
        if (task === "run") delay = 4000; // a run that is gone stays gone
      }
      this.redraw(cx);
    } finally {
      // Count from completion. Keep a refresh requested while the read was in flight.
      if (this.due[task] === started) this.due[task] = Date.now() + delay;
    }
  }
  same(key, value) { // redraw only for news
    const text = JSON.stringify(value);
    if (this[key + "Seen"] === text) return true;
    this[key + "Seen"] = text;
    return false;
  }
  async read_status() {
    const status = await this.command(["status"]), was = this.status?.state;
    this.error = null;
    if (this.same("status", status)) return false;
    this.status = status;
    if (status.state === "ready" && was !== "ready") this.due = { status: this.due.status };
    if (status.state !== "starting") this.setupFailed = status.state === "ready" ? null : this.setupFailed;
  }
  async read_list(o) {
    const from = Date.now(), list = await this.command(["list", ...(this.all ? ["--all"] : [])]);
    // With many workflows a list takes seconds of processor time: it never uses more than a fifth of the time.
    this.listEvery = Math.min(60000, Math.max(4000, 5 * (Date.now() - from)));
    const quiet = !this.error && this.same("list", list);
    this.error = null;
    this.list = list;
    const row = o && this.open === o && o.history && list.find(w => w.id === o.id);
    if (row) {
      // Edited in n8n or by the lead meanwhile.
      if (row.updated_at !== o.updated) await this.refresh(o);
      o.updated = row.updated_at;
      // Started by its trigger while the person watches: follow it.
      if (row.live && row.live !== o.lastLive && !(o.shown && liveRun(o.run)) && !o.pinned) this.showRun(row.live);
      o.lastLive = row.live;
      return;
    }
    return quiet ? false : undefined;
  }
  async read_flow(o) {
    const graph = await this.command(["show", o.id]);
    if (this.open !== o) return;
    o.history = new History(graph);
    o.updated = graph.updated_at;
    if (!o.width) Object.assign(o, this.canvasView?.size);
    if (o.width) this.canvasView.fit(true);
    // Opened from the list: the arrows now walk the steps. Never take the keyboard from anything else.
    if (this.wantsKeys && [this.keys.handle, this.directorFocus.get("flows")].some(handle => handle?.is_focused())) this.canvasView.focus();
    this.wantsKeys = false;
  }
  async refresh(o) {
    const graph = await this.command(["show", o.id]);
    if (this.open !== o || graph.revision === o.history.base.revision) return;
    if (o.history.dirty) { o.conflict = { graph }; return; }
    o.history.reset(graph);
    this.settle();
  }
  async read_run(o) {
    const id = o.shown, run = await this.command(["run-show", id]);
    if (this.open !== o || o.shown !== id) return false;
    const was = o.run;
    o.run = run;
    if (was && liveRun(was) && !liveRun(run)) this.due.runs = this.due.list = 0;
    if (this.same("run", [run, o.panel, liveRun(run) && took(elapsed(run))])) return false;
  }
  async read_runs(o) {
    const runs = await this.command(["runs", o.id, "--limit", "30"]);
    if (this.open !== o) return false;
    if (this.same("runs", [o.id, runs, runs.map(r => when(r.started_at))])) return false;
    o.runs = runs;
  }

  // Everything that writes. One at a time, and the page says what went wrong.
  write(cx, what, action) {
    if (this.saving) return;
    this.saving = what;
    this.failed = this.notice = null;
    this.redraw(cx);
    cx.spawn(async cx => {
      try { await action(cx); } catch (e) {
        this.failed = message(e);
        if (e.code === 5) this.due.status = 0;
      }
      this.saving = false;
      for (const [key, [open, type]] of this.late) {
        this.late.delete(key);
        if (open === this.open && open.history) type(cx);
      }
      this.due.list = 0;
      this.redraw(cx);
    });
  }

  // ── n8n itself ──
  setup(verb, cx) {
    if (this.working) return;
    this.working = verb;
    this.setupFailed = null;
    this.due.status = 0;
    cx.notify();
    // The first download can take minutes. Meanwhile poll() reads the step from status.
    cx.spawn(async cx => {
      try { await this.command(verb === "setup" ? ["setup", "--local", "--background"] : ["start"], { timeout: 1200000 }); } catch (e) { this.setupFailed = message(e); }
      this.working = null;
      this.due.status = 0;
      cx.notify();
    });
  }

  // ── List ──
  toggleActive(w, on, cx) {
    this.write(cx, "active", async () => {
      await this.command([on ? "on" : "off", w.id]);
      w.active = on;
      const o = this.open;
      if (o?.id === w.id && o.history) for (const graph of [o.history.base, o.history.graph]) graph.active = on;
    });
  }
  run(id, cx) {
    this.write(cx, "run " + id, async () => {
      const o = this.open;
      if (o?.id === id && this.wrong) throw new Error("Correct the marked setting first.");
      if (o?.history?.dirty && o.id === id && !await this.sendEdits()) return;
      const { run } = await this.command(["run", id]);
      if (this.open !== o) return; // the person went elsewhere meanwhile
      if (o?.id !== id) this.openFlow(id);
      this.open.pinned = false;
      this.showRun(run);
    });
  }
  // Nothing real happens: each step says what it would do, and the edits stay unsaved. take: the branches the person chose, by step.
  test(id, cx, take = {}) {
    this.write(cx, "test " + id, async () => {
      const o = this.open, history = o?.id === id && o.history;
      if (history && this.wrong) throw new Error("Correct the marked setting first.");
      const edits = history?.dirty ? ["--ops", JSON.stringify(history.ops), "--if-revision", String(history.base.revision)] : [];
      const run = await this.command(["test", id, ...edits, ...Object.entries(take).flatMap(([step, out]) => ["--take", `${step}=${out}`])], { timeout: 120000 });
      if (this.open !== o) return;
      if (o?.id !== id) this.openFlow(id);
      this.showRun(run.id);
      Object.assign(this.open, { run, take, pinned: true });
      if ((this.width || 960) >= NARROW) this.showTest();
    });
  }
  showTest() { this.dropStep(); Object.assign(this.open, { panel: "test", sel: null }); }
  openIn(id, cx) { this.write(cx, "open", () => this.command(["open", ...(id ? [id] : [])])); }
  askLead(cx) {
    const wish = this.ask.value().trim();
    if (!wish || this.saving) { this.askError = wish ? null : "Say what the workflow should do."; this.ask.focus(); cx.notify(); return; }
    this.write(cx, "ask", async () => {
      const { title, detail } = askTicket(wish);
      const out = JSON.parse(await ticketCommand(saveArgs(this.root, null, { title, detail, assignee: "lead", status: "todo" }, ticketQueue())) || "null");
      this.ask.set_value(typedSince(this.ask.value().trimStart(), wish));
      const id = out?.id ?? out?.ticket?.id;
      this.notice = { text: `${id ? id + " is" : "Your request is"} with the lead. The workflow shows up here when it is written.`, ticket: id };
    });
  }
  upload(paths, cx) {
    if (!paths?.length) return;
    if (paths.length > 1) { this.failed = "Upload one workflow file at a time."; cx.notify(); return; }
    this.write(cx, "upload", async () => this.added(await this.command(["save", "--file", paths[0]])));
  }
  pick(cx) {
    cx.spawn(async cx => {
      try { this.upload(await pickFiles({ prompt: "Upload workflow" }), cx); }
      catch (e) { this.failed = `Could not open the file picker: ${message(e)}`; cx.notify(); }
    });
  }
  added(saved) {
    this.examples = null;
    this.openFlow(saved.id);
    const names = list => [...new Set((list || []).map(item => item.node))].join(", "), missing = names(saved.missing), unknown = names(saved.unknown);
    const steps = (saved.filled || []).filter(f => f.step), zone = saved.filled?.find(f => !f.step);
    this.open.filled = [steps.length && `Filled in from your project: ${steps.map(f => `${f.label}: ${f.value} (“${f.step}”)`).join(", ")}. Click a step to change it.`,
      zone && `Its hours are in the time zone ${zone.value}.`].filter(Boolean).join(" ") || null;
    // An example says what it needs in its own words. Whether commands may run has its own strip, with its button.
    this.open.needs = [saved.needs?.length ? `Before you turn it on: ${saved.needs.join(". ")}.` : missing && `Add an account in n8n for: ${missing}.`, unknown && `This n8n does not have the steps: ${unknown}.`,
      saved.dropped?.length && `Left out: ${saved.dropped.join(", ")}.`].filter(Boolean).join(" ") || null;
    this.open.needsN8n = Boolean(missing || unknown);
  }
  showExamples(cx) {
    this.examples = {};
    cx.notify();
    cx.spawn(async cx => {
      const mine = this.examples;
      try { mine.list = await this.command(["examples"]); } catch (e) { mine.error = message(e); }
      cx.notify();
    });
  }

  allowCommands(on, cx) {
    this.write(cx, "commands", async () => {
      await this.command(["commands", on ? "on" : "off"]);
      this.status = { ...this.status, bridge: { ...this.status.bridge, commands: on } };
      this.due.status = 0;
    });
  }

  // ── One workflow ──
  openFlow(id) {
    this.closeFlow();
    this.failed = null;
    this.wantsKeys = false;
    this.open = { id, history: null, sel: null, panel: null, shown: null, run: null, runs: null, view: null, errors: {} };
    this.due.flow = 0;
    this.runSeen = this.runsSeen = null;
  }
  closeFlow() {
    this.dropStep();
    this.open = null;
    if (this.canvasView) this.canvasView.drag = this.canvasView.hovered = null;
  }
  leave(cx) {
    const o = this.open;
    if (o.history?.dirty) { o.leaving = true; cx.notify(); return; }
    this.discard(cx);
  }
  get graph() { return this.open?.history?.graph; }

  dropStep() {
    for (const [key, state] of Object.entries(this.step?.input || {})) { state.blur(); removeInput(this, inputId(key)); }
    this.step = null;
  }
  // The step panel keeps its own inputs. Typing goes to the history, undo and Reload write back to them.
  buildStep(id) {
    const node = nodeById(this.graph, id);
    if (this.step?.id === id) return;
    this.dropStep();
    if (!node) return;
    const step = this.step = { id, input: {}, wrong: {} };
    const listen = (key, options, change) => {
      step.input[key] = createInput(this, inputId(key), { ...options, onChange: (value, cx) => {
        if (this.step !== step) return;
        // The graph does not move while something is saved: write() brings what was typed meanwhile.
        if (!this.saving) return change(value, cx);
        this.late.set(id + " " + key, [this.open, cx => { change(value, cx); if (this.step !== step) this.settle(); }]);
      }, onBlur: () => this.open?.history?.seal() });
    };
    listen("name", { placeholder: "Name", value: node.name }, (text, cx) => {
      const now = nodeById(this.graph, id);
      if (!now || text.trim() === now.name) { step.wrong.name = null; return this.redraw(cx); }
      step.wrong.name = renameError(this.graph, id, text);
      if (!step.wrong.name) this.edit([{ op: "rename", node: id, name: text.trim() }], "name " + id, cx);
      else this.redraw(cx);
    });
    for (const field of node.fields || []) {
      if (!["text", "code", "number"].includes(field.kind)) continue;
      const value = shown(field.value), long = field.kind === "code" || field.kind === "text" && (value.includes("\n") || value.length > 30);
      if (long) (step.long ||= {})[field.path] = true;
      listen("field " + field.path, { value, rows: long ? [field.kind === "code" ? 3 : 2, 12] : undefined }, (text, cx) => {
        const read = readField(field, text);
        step.wrong[field.path] = read.error;
        if (read.error) return this.redraw(cx);
        this.edit([{ op: "set", node: id, path: field.path, value: read.value }], `set ${id} ${field.path}`, cx);
      });
    }
  }
  // After undo, redo or a new version: drop what is gone and show the values of the graph.
  settle() {
    const o = this.open, { graph } = o.history;
    if (o.linking && [o.linking.from, o.linking.to].some(id => id && !nodeById(graph, id))) o.linking = null;
    if (o.sel?.node && !nodeById(graph, o.sel.node)) o.sel = null;
    if (o.sel?.edge && !graph.edges.some(e => sameEdge(e, o.sel.edge))) o.sel = null;
    if (o.panel === "step" && !o.sel?.node) { o.panel = null; this.dropStep(); }
    const { step } = this, node = step && nodeById(graph, step.id);
    if (!node) return this.dropStep();
    step.wrong = {};
    const put = (key, value) => { const state = step.input[key]; if (state && !this.late.has(step.id + " " + key) && state.value() !== value) state.set_value(value); };
    put("name", node.name);
    for (const f of node.fields || []) put("field " + f.path, shown(f.value));
  }

  edit(ops, key, cx) {
    const o = this.open;
    if (!o?.history || this.saving) return;
    if (o.history.do(ops, key)) { o.leaving = false; o.saved = false; }
    if (!key) this.settle();
    this.redraw(cx);
  }
  undo(cx, back = true) {
    if (this.saving || !this.open?.history?.[back ? "undo" : "redo"]()) return;
    this.settle();
    this.redraw(cx);
  }
  moved(id, cx) { if (this.open.panel === "step") this.select({ node: id }, cx); }
  select(sel, cx, panel = true, focus = false) {
    const o = this.open;
    if (!o?.history) return;
    o.sel = sel;
    if (sel?.node && panel) {
      this.buildStep(sel.node);
      if (o.panel !== "step") { o.back = o.panel; o.panel = "step"; }
      if (focus) this.step?.input.name.focus();
    } else if (o.panel === "step" && !sel?.node) this.closePanel();
    this.redraw(cx);
  }
  closePanel() {
    const o = this.open;
    if (o.panel === "step") { this.dropStep(); o.panel = o.back === "runs" ? "runs" : null; o.back = null; }
    else o.panel = null;
  }
  // From the innermost thing to the outermost, never out of the workflow.
  escape(cx) {
    const o = this.open;
    if (!o) return;
    if (o.leaving) o.leaving = false;
    else if (o.panel) { this.closePanel(); this.canvasView?.focus(); }
    else o.sel = null;
    this.redraw(cx);
  }
  remove(cx) {
    const { sel } = this.open;
    if (sel?.node) this.edit([{ op: "delete", node: sel.node }], null, cx);
    else if (sel?.edge) this.edit([{ ...sel.edge, op: "disconnect" }], null, cx);
  }
  showRuns(cx) {
    const o = this.open;
    if (o.panel === "runs") o.panel = null;
    else { this.dropStep(); o.panel = "runs"; o.sel = null; this.due.runs = 0; }
    this.redraw(cx);
  }
  showRun(id) {
    const o = this.open;
    Object.assign(o, { shown: id, run: o.run?.id === id ? o.run : null, take: {} });
    if (o.panel === "test") o.panel = null;
    delete o.errors.run;
    this.due.run = this.due.runs = 0;
  }

  get wrong() { return this.step && Object.values(this.step.wrong).some(Boolean); }
  // True once n8n has them. The page stays locked meanwhile, so nothing typed is lost between the two.
  async sendEdits() {
    const o = this.open, { history } = o;
    if (this.wrong) throw new Error("Correct the marked setting first.");
    if (!history.dirty) return true;
    try {
      const graph = await this.command(["edit", o.id, "--ops", JSON.stringify(history.ops), "--if-revision", String(history.base.revision)], { timeout: 60000 });
      if (this.open !== o) return false;
      history.reset(graph);
      Object.assign(o, { conflict: null, merged: null, leaving: false, updated: graph.updated_at });
      this.settle();
      return true;
    } catch (e) {
      if (e.code !== 4) throw e;
      // n8n also refuses an edit it cannot take: only another revision means that the workflow changed.
      const graph = await this.command(["show", o.id]).catch(() => null);
      if (this.open !== o) return false;
      if (!graph || graph.revision === history.base.revision) throw e;
      o.conflict = { graph };
      return false;
    }
  }
  save(cx, then) {
    if (!this.open?.history?.dirty) return;
    this.write(cx, "save", async cx => { if (await this.sendEdits() && !this.late.size) then?.(cx); });
  }
  reload(cx) {
    this.write(cx, "reload", async () => {
      const o = this.open, graph = o.conflict?.graph || await this.command(["show", o.id]);
      if (this.open !== o) return;
      const { clash, lost } = o.history.rebase(graph);
      Object.assign(o, { conflict: null, merged: { clash, lost, kept: o.history.ops.length }, updated: graph.updated_at });
      this.settle();
    });
  }
  discard(cx) {
    this.closeFlow();
    this.keys.focus();
    this.redraw(cx);
  }
  cancelRun(cx) { this.write(cx, "cancel", async () => { await this.command(["cancel", this.open.shown]); this.due.run = this.due.runs = 0; }); }
  retryRun(cx) { this.write(cx, "retry", async () => { const o = this.open, { run } = await this.command(["retry", o.shown]); if (this.open === o) this.showRun(run); }); }
  goto(next, cx) {
    if (next.decision || next.you) this.owner.openDecision?.(next.decision, cx);
    else if (next.ticket) this.owner.openTicket?.(next.ticket, cx);
  }

  // ── Keys. The router hears what a field, a menu or the drawing did not take. See keys.js ──
  pageKeys() {
    const o = this.open;
    if (o) return { escape: cx => this.escape(cx), "mod-s": cx => this.save(cx), "mod-z": cx => this.undo(cx), "mod-shift-z": cx => this.undo(cx, false),
      "mod-y": cx => this.undo(cx, false), "mod-enter": cx => this.canRun ? this.run(o.id, cx) : false, t: cx => this.canRun ? this.test(o.id, cx) : false, h: cx => this.showRuns(cx) };
    if (this.examples) return { escape: cx => { this.examples = null; cx.notify(); } };
    if (!this.ready) return {};
    const at = this.list?.find(w => w.id === this.rows.cursor), on = act => cx => at && !this.saving ? act(cx) : false;
    return { a: () => this.ask.focus(), u: cx => this.pick(cx), e: cx => this.showExamples(cx), o: on(cx => this.toggleActive(at, !at.active, cx)), n: on(cx => this.openIn(at.id, cx)), t: on(cx => this.test(at.id, cx)),
      "mod-enter": cx => this.directorTyping === "flows-ask" ? this.askLead(cx) : on(cx => this.run(at.id, cx))(cx) };
  }
  get canRun() { const o = this.open; return !this.saving && this.ready && !o.conflict && !(o.run && liveRun(o.run)); }

  // ── Drawing ──
  render(t, cx) {
    this.reducedMotion = t.reducedMotion;
    const root = v_flex().id("workflows-page").relative().size_full().min_h(0).min_w(0).overflow_hidden()
      .bg(t.panel).text_color(t.text).font_family(t.type.ui).text_size(type.control).line_height(lineHeight.control)
      .on_size_change(({ width }, cx) => {
        const logical = Math.round(width / (settings().zoom || 1));
        if (this.width !== logical) { this.width = logical; cx.notify(); }
      });
    const width = this.width || 960;
    if (!this.directorFocus) return root;
    this.keys.root(root);
    if (!this.status) root.child(this.error
      ? this.center(emptyState(t, { icon: "workflow", title: "Workflows cannot be read", text: this.error, action: button(t, this, "flows-retry", "Try again", (_, cx) => this.again(cx)) }))
      : this.waits(t, "Looking for n8n…"));
    else if (this.open && (this.ready || this.open.history)) this.viewer(t, width, root);
    else if (this.examples) this.examplesPage(t, width, root);
    else this.page(t, width, root);
    syncControls(this, cx);
    return root;
  }
  again(cx) { this.error = null; this.due = {}; cx.notify(); this.poll(cx); }
  waits(t, words) { return text(t, words, "control", t.muted).p(16); }
  center(el) { return v_flex().flex_1().min_h(0).justify_center().pb(80).child(el); }
  header(t, id) {
    return line(8).id(id).flex_none().w_full().h(size.viewHeader).pl(16).pr(12).bg(t.panel).border_b_1().border_color(t.divider);
  }
  icon(t, id, name, tip, click, options) { return iconButton(t, this, id, uiIcon(t, name, options?.small ? buttonSize.smallIcon : buttonSize.icon, click ? t.secondary : t.muted), tip, click, options); }
  strip(t, id, words, color, { actions = [], clear } = {}) {
    return line(8).id(id).flex_none().flex_wrap().min_h(size.row).px(12).py(4).rounded(radius.action).bg(color ? color + "18" : t.tile)
      .child(text(t, words, "control", color || t.text).flex_1().min_w(160).whitespace_normal()).children(actions)
      .when(clear, el => el.child(this.icon(t, id + "-close", "close", "Dismiss", (_, cx) => { clear(); cx.notify(); }, { small: true })));
  }
  strips(t, list) { return v_flex().flex_none().gap(4).px(12).pt(8).children(list); }
  failure(t, id) { return this.strip(t, id, this.failed, t.danger, { clear: () => { this.failed = null; } }); }

  chooseEnd(cx) {
    const d = new Date(awayDeadline("tomorrow") * 1000), pad = n => String(n).padStart(2, "0");
    this.awakeEnd.set_value(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 09:00`);
    this.choosingEnd = true;
    this.timerError = null;
    checkBattery(this, cx);
    this.awakeEnd.focus();
    cx.notify();
  }

  startAwake(cx) {
    if (this.startingTimer || !this.choosingEnd) return;
    const until = awayDeadline("custom", this.awakeEnd.value().trim());
    if (!until) { this.timerError = "Enter a future local time as YYYY-MM-DD HH:MM."; cx.notify(); return; }
    this.startingTimer = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        this.owner.live.awakeFlows = await startTimer(this.owner.live, until);
        this.choosingEnd = false;
      } catch (e) { this.timerError = message(e); }
      finally { this.startingTimer = false; cx.notify(); }
    });
  }

  timerPanel(t) {
    return v_flex().flex_none().gap(6).px(16).py(12).bg(t.tile)
      .child(text(t, awakeLabel, "control", t.text).font_medium())
      .child(text(t, awakeHint, "small", t.secondary).whitespace_normal())
      .when(this.onBattery, el => el.child(text(t, batteryWarning, "small", t.attention).whitespace_normal()))
      .child(line(8).flex_wrap().child(text(t, "Until (local time)", "control", t.secondary))
        .child(line(0).w(176).child(input(t, this, "flows-until", { label: "Local end time, as YYYY-MM-DD HH:MM", mono: true })))
        .child(button(t, this, "flows-cancel-timer", "Cancel", this.startingTimer ? null : (_, cx) => { this.choosingEnd = false; cx.notify(); }, "ghost"))
        .child(button(t, this, "flows-start-timer", "Start timer", (_, cx) => this.startAwake(cx), "secondary", null, { loading: this.startingTimer })))
      .when(this.timerError, el => el.child(text(t, this.timerError, "control", t.danger).whitespace_normal()));
  }

  // ── The list ──
  page(t, width, root) {
    const { status, ready, list } = this, narrow = width < (ready ? 800 : 640), busy = Boolean(this.saving), n8n = `n8n ${status.version || ""}`.trim();
    const head = this.header(t, "flows-header").when(ready && list?.length, el => el.child(text(t, `${list.length} workflow${list.length === 1 ? "" : "s"}`, "small", t.muted))).child(div().flex_1());
    const timer = this.owner.live?.awakeFlows;
    if (ready && !timer && !this.choosingEnd) head.child(button(t, this, "flows-awake", "Keep awake", (_, cx) => this.chooseEnd(cx), "ghost", null, { tip: awakeLabel + " until a time you choose" }));
    const upload = (_, cx) => this.pick(cx), examples = (_, cx) => this.showExamples(cx);
    if (ready && narrow) head.child(menu(t, this, "flows-more", { label: "More", anchor: "right", trigger: toggle => this.icon(t, "flows-more", "more", "More", toggle), items: [
      { id: "upload", label: "Upload a file", icon: "upload", keys: "u", disabled: busy, run: cx => this.pick(cx) }, { id: "examples", label: "From an example", icon: "grid", keys: "e", run: cx => this.showExamples(cx) },
      { id: "n8n", label: "Open n8n", icon: "external", hint: status.version, disabled: busy, run: cx => this.openIn(null, cx) }] }));
    else if (ready) head.child(button(t, this, "flows-n8n", n8n, busy ? null : (_, cx) => this.openIn(null, cx), "ghost", uiIcon(t, "external", buttonSize.smallIcon), { tip: `Open n8n${status.local ? " on this computer" : ""}: ${status.url || ""}` })
        .text_color(t.secondary))
      .child(button(t, this, "flows-examples", "From an example", examples, "ghost", null, { tip: "Ready-made workflows (E)" }))
      .child(button(t, this, "flows-upload", "Upload", busy ? null : upload, "secondary", uiIcon(t, "upload", buttonSize.smallIcon),
        { loading: this.saving === "upload", tip: "A workflow exported from n8n or found online (U). You can also drop the file here." }));
    if (ready) head.child(popover(t, this, "flows-options", { label: "Options", anchor: "right", width: 340, trigger: (toggle, open) => this.icon(t, "flows-options", "display", "Options", toggle, { active: open }), content: () => settingGroup(t, null, [
      settingRow(t, { label: "Workflows of other projects", hint: "Show everything this n8n has.", control: toggle(t, "flows-all", "Show workflows of other projects", this.all, (value, cx) => { this.all = value; this.due.list = 0; this.poll(cx); }, false, true) }),
      settingRow(t, { label: "Commands in this project", hint: "Workflows may run commands in its folder.",
        control: toggle(t, "flows-commands", "Let workflows run commands in this project", Boolean(status.bridge?.commands), (value, cx) => this.allowCommands(value, cx), busy, true) })]) }));
    // Before n8n answers there is nothing to do here, and the bar already names the page.
    root.when(ready, el => el.child(head)).on_drop((e, cx) => { if (this.ready) this.upload(e.paths, cx); });

    if (ready && this.choosingEnd) root.child(this.timerPanel(t));
    const notes = [];
    if (timer) notes.push(this.strip(t, "flows-timer", timer.error || awakeUntil(timer), timer.error ? t.danger : t.working, {
      actions: [smallButton(t, this, "flows-stop-timer", timer.error ? "Dismiss" : "Stop timer",
        (_, cx) => cx.spawn(async cx => { await stopTimer(this.owner.live, "awakeFlows", timer); cx.notify(); }))] }));
    if (this.failed) notes.push(this.failure(t, "flows-failed"));
    if (this.error) notes.push(this.strip(t, "flows-stale", `Showing the last list read. ${this.error}`, t.attention, { clear: () => { this.error = null; } }));
    if (this.notice) notes.push(this.strip(t, "flows-notice", this.notice.text, t.working, { clear: () => { this.notice = null; },
      actions: this.notice.ticket && this.owner.openTicket ? [smallButton(t, this, "flows-notice-open", `Open ${this.notice.ticket}`, (_, cx) => this.owner.openTicket(this.notice.ticket, cx))] : [] }));
    if (notes.length) root.child(this.strips(t, notes));
    if (!ready) return root.child(scrollPage("flows-scroll", this.scroll, this.setupPage(t, Math.min(960, width - (narrow ? 24 : 32))), { max: 960, pad: narrow ? 12 : 16, top: 16, bottom: 16, gap: 12 }));
    root.child(this.composer(t, width));
    if (!list) root.child(this.waits(t, "Reading your workflows…"));
    else if (!list.length) root.child(this.center(emptyState(t, { icon: "workflow", title: "No workflow yet", text: "Tell the lead what you want above, or start from an example.",
      action: button(t, this, "flows-empty-examples", "See the examples", examples) })));
    else root.child(this.table(t, width));
  }

  // The parts of the page before n8n answers.
  setupPage(t, width) {
    const { status } = this, wide = width >= 680, say = (words, color = t.secondary) => text(t, words, "control", color).whitespace_normal(), title = words => text(t, words, "section", t.text).font_semibold();
    const box = id => card(t).id(id).w_full().gap(8), connections = variant => button(t, this, "flows-connections", "Open Connections", (_, cx) => this.owner.openConnections?.(cx), variant);
    if (this.working || status.state === "starting") return [box("flows-starting").max_w(width)
      .child(line(8).child(runIcon(t, "running", 16)).child(title(status.progress || "Starting n8n…")))
      .child(say(this.working === "setup" || status.progress ? "The first start downloads n8n once, which can take a few minutes. You can leave this page." : "This takes a few seconds."))];
    const problem = this.setupFailed || (["failed", "stopped"].includes(status.state) && status.problem), stopped = status.state === "stopped";
    if (stopped || (status.state === "failed" && status.connection)) return [box("flows-stopped").max_w(width).child(title(stopped ? "n8n is stopped" : "n8n cannot be reached"))
      .child(say(problem || (stopped ? "Your workflows are kept. None of them runs until n8n starts again." : "Check that it runs, then try again."), problem ? t.danger : t.secondary))
      .child(line(8).flex_wrap().pt(8)
        .child(!status.local ? button(t, this, "flows-check", "Try again", (_, cx) => this.again(cx), "primary") : button(t, this, "flows-start", "Start n8n", (_, cx) => this.setup("start", cx), "primary"))
        .child(connections()))];
    const noDocker = ["stopped", "missing"].includes(status.docker), half = el => wide ? el.flex_1().min_w(0) : el;
    const here = half(box("flows-local")).child(title("Start n8n on this computer"))
      .child(say("Director downloads the official n8n, starts it for you only and connects to it. Your workflows and accounts stay on this computer."))
      .when(problem, el => el.child(say(problem, t.danger)))
      .child(noDocker ? say(status.docker === "missing" ? "It needs Docker, which is not installed here." : "It needs Docker, which is not running. Start it, then check again.", t.attention) : say("It runs in Docker. The first start downloads about 310 MB.", t.muted))
      .child(div().flex_1())
      .child(line(8).flex_wrap().pt(8).child(button(t, this, "flows-setup", problem ? "Try again" : "Start n8n", noDocker ? null : (_, cx) => this.setup("setup", cx), "primary"))
        .when(status.docker === "missing", el => el.child(button(t, this, "flows-docker", "Get Docker", (_, cx) => cx.open_url(DOCKER)))).when(noDocker, el => el.child(button(t, this, "flows-docker-again", "Check again", (_, cx) => this.again(cx), "ghost"))));
    const mine = half(box("flows-own")).child(title("Use an n8n I already have"))
      .child(say("On n8n Cloud, on your server or on this computer. You need its address and an API key from its settings."))
      .child(div().flex_1()).child(line(8).pt(8).child(connections()));
    return [say("A workflow repeats a job on a schedule, when something happens or when you ask, such as running the tests every night and giving a dev what fails."),
      ...(wide ? [h_flex().items_stretch().gap(12).child(here).child(mine)] : [here, mine]),
      line(4).flex_wrap().child(text(t, "n8n is made by n8n GmbH. It is free for your own and your company's internal use.", "small", t.muted).max_w("100%").whitespace_normal())
        .child(smallButton(t, this, "flows-license", "Read its license", (_, cx) => cx.open_url(LICENSE), "ghost"))];
  }

  composer(t, width) {
    const narrow = width < 640;
    return v_flex().id("flows-ask-row").flex_none().w_full().gap(4).pt(12).pb(8).px(narrow ? 12 : 16)
      .when(narrow, el => el.child(text(t, "Create a workflow that", "small", t.muted)))
      .child(line(8).w_full().when(!narrow, el => el.child(text(t, "Create a workflow that", "control", t.secondary).flex_none()))
        .child(div().flex_1().min_w(0).child(input(t, this, "flows-ask", { label: "Create a workflow that", error: this.askError })))
        .child(button(t, this, "flows-ask-send", "Ask the lead", this.saving && this.saving !== "ask" ? null : (_, cx) => this.askLead(cx), "primary", null, { loading: this.saving === "ask" })))
      .when(this.askError, el => el.child(text(t, this.askError, "small", t.danger)));
  }

  // What a run shows in one line: its icon, and words that say the same.
  state(t, state, words) { return line(6).flex_none().child(runIcon(t, state)).child(text(t, words || runName(state), "control", t.text).min_w(0).truncate()); }
  table(t, width) {
    const wide = width >= 720, find = id => this.list.find(w => w.id === id), at = find(this.rows.cursor), busy = Boolean(this.saving);
    const show = (id, cx) => { this.openFlow(id); this.wantsKeys = true; this.redraw(cx); this.poll(cx); };
    return div().flex_1().min_h(0).w_full().pb(8).flex().flex_col().child(rowList(t, this, "flows", {
      items: this.list, label: "Workflows", height: wide ? size.row : size.viewHeader,
      row: w => {
        const last = w.last_run, state = w.live ? last?.id === w.live ? last.status : "running" : last?.status, live = liveRun({ status: state });
        const about = [w.trigger, this.all && !w.mine && (w.project || "Another project")].filter(Boolean).join(" · ");
        const ran = !state ? "Never run" : live ? runName(state) : state === "success" ? when(last.started_at) : `${runName(state)} ${when(last.started_at)}`;
        const run = rowText(t, ran, state === "error" ? t.danger : state === "waiting" ? t.attention : t.muted), name = rowTitle(t, w.name, w.active || live ? t.text : t.secondary);
        return [cell(16, "center").child(runIcon(t, state)), ...(wide ? [name, cell(Math.min(280, Math.round(width * 0.24))).child(rowText(t, about)), cell(120, "right").child(run)]
          : [v_flex().flex_1().min_w(0).child(name.flex_none()).child(line(4).child(rowText(t, about).flex_1().min_w(0)).child(run.flex_none()))]),
        cell(32, "center").child(switchMark(t, w.active)), cell(24, "center").child(uiIcon(t, "play", buttonSize.smallIcon, busy ? t.muted : t.secondary))];
      },
      // Rows take no control of their own: where the click fell says which one it was.
      onOpen: (id, cx, click) => {
        const w = find(id), right = click?.right ?? Infinity;
        if (!w || (right < SWITCH_AT[1] && this.saving)) return;
        if (right < RUN_AT) this.run(id, cx);
        else if (right > SWITCH_AT[0] && right < SWITCH_AT[1]) this.toggleActive(w, !w.active, cx);
        else show(id, cx);
      },
      onMenu: (_, cx) => openMenu(this, "flow-menu", cx, { back: this.keys.handle }),
      menus: [menu(t, this, "flow-menu", { label: "Workflow", items: () => at ? [{ id: "open", label: "Open", icon: "workflow", keys: "enter", run: cx => show(at.id, cx) },
        { id: "run", label: "Run now", icon: "play", keys: "mod-enter", disabled: busy, run: cx => this.run(at.id, cx) },
        { id: "test", label: "Test", icon: "search", keys: "t", tip: TEST, disabled: busy, run: cx => this.test(at.id, cx) },
        { id: "on", label: at.active ? "Turn off" : "Turn on", icon: "clock", keys: "o", tip: byItself(at), disabled: busy, run: cx => this.toggleActive(at, !at.active, cx) },
        { id: "n8n", label: "Open in n8n", icon: "external", keys: "n", disabled: busy, run: cx => this.openIn(at.id, cx) }] : [] })],
    }));
  }

  examplesPage(t, width, root) {
    const { list, error } = this.examples, narrow = width < 560;
    root.child(this.header(t, "flow-examples-header").pl(8)
      .child(this.icon(t, "flow-examples-back", "back", "Back to Workflows (Esc)", (_, cx) => { this.examples = null; cx.notify(); })).child(crumbs(t, this, "flow-examples-from", "Workflows", "Start from an example", cx => { this.examples = null; cx.notify(); }).ml(4)));
    if (this.failed) root.child(this.strips(t, [this.failure(t, "flows-failed")]));
    const use = item => button(t, this, "flow-example-use-" + item.name, "Use this", this.saving ? null : (_, cx) => this.write(cx, "example", async () => this.added(await this.command(["example", item.name, "--save"]))))
      .accessibility_label(`Use this: ${item.title}`);
    // Its last line: when it runs, and what is left to do before it can.
    const about = item => line(6).pt(2).items_start().when(!item.ready, el => el.child(line(0).flex_none().h(lineHeight.small).child(statusIcon(t, "warning", { size: 12 }))))
      .child(text(t, [...item.ready ? [] : [`Needs: ${item.needs.join(" · ")}`], item.trigger].join(" · "), "small", t.secondary).flex_1().min_w(0).whitespace_normal());
    const groups = [...new Set((list || []).map(item => item.group))].map(name => settingRows(t, name, list.filter(item => item.group === name)
      .map(item => settingRow(t, { label: item.title, hint: item.description, error: about(item), narrow, control: use(item) }))));
    root.child(scrollPage("flows-scroll", this.scroll, [text(t, "Each example starts turned off. Review the details filled in from your project before you run it.", "control", t.secondary).whitespace_normal(),
      ...(error ? [text(t, error, "control", t.danger).whitespace_normal()] : !list ? [text(t, "Loading the examples…", "control", t.muted)] : groups)], { max: size.readMax, pad: 16, top: 12, bottom: 12 }));
  }

  // ── Viewer ──
  viewer(t, width, root) {
    const o = this.open, narrow = width < NARROW, { history } = o, graph = history?.graph, row = this.list?.find(w => w.id === o.id);
    root.child(this.toolbar(t, width, row));
    const strips = this.viewerStrips(t);
    if (strips.length) root.child(this.strips(t, strips).pb(8).border_b_1().border_color(t.divider));
    if (!graph) return root.child(o.errors.flow ? this.center(emptyState(t, { icon: "workflow", title: "This workflow cannot be read", text: o.errors.flow,
      action: button(t, this, "flow-again", "Try again", (_, cx) => { delete o.errors.flow; this.due.flow = 0; cx.notify(); }) })) : this.waits(t, "Reading the workflow…"));
    const panel = o.panel && v_flex().id("flow-panel").flex_none().min_h(0).min_w(0).bg(t.panel).when(narrow, el => el.size_full())
      .when(!narrow, el => el.w(PANEL).h_full().border_l_1().border_color(t.divider))
      .child(o.panel === "step" && this.step ? this.stepPanel(t) : o.panel === "test" && o.run?.test ? this.testPanel(t) : this.runsPanel(t));
    const drawing = !(panel && narrow) && div().relative().flex_1().min_w(0).h_full().child(this.canvas)
      .child(this.zoomBar(t)).when(o.shown, el => el.child(this.runStrip(t, width)));
    root.child(h_flex().flex_1().min_h(0).min_w(0).items_stretch().when(drawing, el => el.child(drawing)).when(panel, el => el.child(panel)));
  }
  // One primary button on the page: what the person most likely does next.
  get main() {
    const o = this.open, asks = ranSteps(o.run).some(n => n.waiting && waitingFor(n.waiting)?.you);
    return o.leaving ? "leave" : o.conflict ? "reload" : o.history?.dirty ? "save" : o.shown && liveRun(o.run) ? asks ? "answer" : null : "run";
  }
  variant(what) { return this.main === what ? "primary" : "secondary"; }

  toolbar(t, width, row) {
    const o = this.open, { history } = o, dirty = history?.dirty, count = history?.ops.length || 0, small = width < 1000, tiny = width < NARROW, busy = Boolean(this.saving), name = history?.graph.name || row?.name || "…";
    const undo = history?.past.length && !busy ? (_, cx) => this.undo(cx) : null, redo = history?.future.length && !busy ? (_, cx) => this.undo(cx, false) : null;
    const el = this.header(t, "flow-toolbar").pl(8).child(line(4).flex_1().min_w(0)
      .child(this.icon(t, "flow-back", "back", "Back to Workflows", (_, cx) => this.leave(cx)))
      .child(tiny ? text(t, name, "control", t.text).font_medium().min_w(0).truncate().px(4).tooltip(name) : crumbs(t, this, "flow-from", "Workflows", name, cx => this.leave(cx)).ml(4))
      .when(!small && row?.trigger, el => el.child(text(t, row.trigger, "small", t.muted).ml(4).min_w(0).truncate())));
    if (!history) return el;
    const run = this.canRun ? (_, cx) => this.run(o.id, cx) : null, starting = Boolean(this.saving?.startsWith?.("run")), here = this.main === "run", ink = here ? t.ink : t.text;
    const right = line(4).flex_none();
    if (!tiny) right.child(this.icon(t, "flow-undo", "undo", `Undo (${keyText("mod-z")})`, undo)).child(this.icon(t, "flow-redo", "redo", `Redo (${keyText("mod-shift-z")})`, redo));
    if (dirty) right.child(button(t, this, "flow-save", tiny ? "Save" : `Save ${plural(count, "change")}`, !busy && !o.conflict ? (_, cx) => this.save(cx) : null, this.variant("save"), null,
      { loading: this.saving === "save", tip: `Send ${plural(count, "change")} to n8n (${keyText("mod-s")})` }));
    else if (!tiny) right.child(text(t, "Saved", "small", t.muted).id("flow-saved").px(6).tooltip("n8n has this version"));
    if (row && !tiny) right.child(div().id("flow-active-when").px(8).tooltip(byItself(row)).child(toggle(t, "flow-active", row.active ? "On" : "Off", row.active, (value, cx) => this.toggleActive(row, value, cx), busy)
      .accessibility_label("Runs by itself")));
    if (tiny) right.child(menu(t, this, "flow-more", { label: "More", anchor: "right", trigger: toggle => this.icon(t, "flow-more", "more", "More", toggle), items: [
      { id: "undo", label: "Undo", icon: "undo", keys: "mod-z", disabled: !undo, run: cx => this.undo(cx) }, { id: "redo", label: "Redo", icon: "redo", keys: "mod-shift-z", disabled: !redo, run: cx => this.undo(cx, false) }, "-",
      ...(row ? [{ id: "on", label: row.active ? "Turn off" : "Turn on", icon: "clock", tip: byItself(row), disabled: busy, run: cx => this.toggleActive(row, !row.active, cx) }] : []),
      { id: "runs", label: "Runs", icon: "history", keys: "h", run: cx => this.showRuns(cx) }, { id: "n8n", label: "Open in n8n", icon: "external", disabled: busy, run: cx => this.openIn(o.id, cx) }] }));
    else right.child((small ? this.icon(t, "flow-runs", "history", "Past runs (H)", (_, cx) => this.showRuns(cx), { active: o.panel === "runs" })
      : button(t, this, "flow-runs", "Runs", (_, cx) => this.showRuns(cx), "ghost", uiIcon(t, "history", buttonSize.smallIcon), { tip: "Past runs (H)" }).when(o.panel === "runs", el => el.bg(t.selected))))
      .child(this.icon(t, "flow-n8n", "external", dirty ? "Open in n8n. Save first: your changes are not there yet" : "Open in n8n", busy ? null : (_, cx) => this.openIn(o.id, cx)));
    right.child(button(t, this, "flow-test", "Test", run && ((_, cx) => this.test(o.id, cx)), "secondary", null, { loading: Boolean(this.saving?.startsWith?.("test")), tip: `${TEST} (T)` }));
    return el.child(right.child(button(t, this, "flow-run", dirty ? "Save and run" : "Run", run, this.variant("run"), uiIcon(t, "play", buttonSize.smallIcon, ink),
      { loading: starting, tip: `${dirty ? "Save your changes, then run it" : "Run it now"} (${keyText("mod-enter")})` })));
  }

  viewerStrips(t) {
    const o = this.open, out = [], busy = Boolean(this.saving);
    if (!this.ready) out.push(this.strip(t, "flow-offline", "n8n does not answer. You can look, but not save or run.", t.attention));
    if (o.conflict) out.push(this.strip(t, "flow-conflict", "Changed in n8n. Reload to see the new version: your changes are kept on top of it.", t.attention,
      { actions: [smallButton(t, this, "flow-reload", "Reload", busy ? null : (_, cx) => this.reload(cx), this.variant("reload"), null, { loading: this.saving === "reload" })] }));
    if (o.merged) {
      const { clash, lost, kept } = o.merged;
      out.push(this.strip(t, "flow-merged", [kept ? `${plural(kept, "change")} kept on top of the new version.` : "This is the new version.",
        clash.length && `Changed on both sides, yours is shown: ${clash.join(", ")}.`, lost.length && `Could not be kept: ${lost.join(", ")}.`, kept && "Save when it looks right."].filter(Boolean).join(" "),
      clash.length || lost.length ? t.attention : t.working, { clear: () => { o.merged = null; } }));
    }
    if (o.leaving) out.push(this.strip(t, "flow-leaving", `Save your ${plural(o.history.ops.length, "change")} before you leave?`, null, { actions: [
      smallButton(t, this, "flow-leave-save", "Save", busy || o.conflict ? null : (_, cx) => this.save(cx, cx => this.discard(cx)), this.variant("leave")),
      smallButton(t, this, "flow-leave-discard", "Discard", busy ? null : (_, cx) => this.discard(cx), "danger"),
      smallButton(t, this, "flow-leave-stay", "Stay", (_, cx) => { o.leaving = false; cx.notify(); }, "ghost")] }));
    // Only the person decides whether a workflow may run commands here.
    const bridge = this.status?.bridge, asks = o.history?.graph.nodes.filter(n => n.group === "agent" && !n.disabled) || [];
    if (asks.length && bridge?.problem) out.push(this.strip(t, "flow-bridge", bridge.problem, t.attention));
    else if (bridge?.commands === false && asks.some(n => n.label === COMMAND)) out.push(this.strip(t, "flow-commands", "This workflow runs commands in your project folder. They are off for this project.", t.attention,
      { actions: [smallButton(t, this, "flow-commands-on", "Allow commands", this.saving ? null : (_, cx) => this.allowCommands(true, cx))] }));
    if (o.needs) out.push(this.strip(t, "flow-needs", o.needs, t.attention, { clear: () => { o.needs = null; }, actions: !o.needsN8n ? [] : [smallButton(t, this, "flow-needs-open", "Open in n8n", (_, cx) => this.openIn(o.id, cx))] }));
    if (o.filled) out.push(this.strip(t, "flow-filled", o.filled, null, { clear: () => { o.filled = null; } }));
    if (this.failed) out.push(this.failure(t, "flow-failed"));
    return out;
  }

  // What floats over the drawing.
  plate(t, id) { return line(2).id(id).absolute().rounded(radius.card).bg(t.raised).border_1().border_color(t.stroke); }
  zoomBar(t) {
    const o = this.open, view = this.canvasView, tool = (id, name, tip, run) => this.icon(t, id, name, tip, (_, cx) => { run(cx); this.redraw(cx); }, { small: true });
    return this.plate(t, "flow-zoom").left(12).bottom(12).p(2)
      .child(tool("flow-zoom-out", "minus", "Zoom out (−)", cx => view.zoom(0.8, null, cx)))
      .child(tool("flow-zoom-in", "plus", "Zoom in (+)", cx => view.zoom(1.25, null, cx)))
      .child(tool("flow-zoom-fit", "fit", "Show everything (1)", () => { if (o.width) view.fit(); }));
  }

  // What the run on screen is doing, and who has the next move.
  runStrip(t, width) {
    const o = this.open, { run } = o, live = liveRun(run), steps = ranSteps(run), at = steps.find(n => n.state === "waiting") || steps.find(n => n.state === "running"), step = at && nodeById(this.graph, at.id), next = waitingFor(at?.waiting);
    const failed = run?.status === "error" && steps.find(n => n.state === "error"), wrong = failed && nodeById(this.graph, failed.id);
    const bad = o.errors.run && `This run cannot be read. ${o.errors.run}`, about = bad || (!run ? "Reading the run…" : next ? "" : live && step ? step.name : wrong ? `at ${wrong.name}` : run.error || "");
    const el = this.plate(t, "flow-run-strip").top(12).left(12).max_w(width < NARROW ? "92%" : "80%").min_h(size.row).pl(12).pr(6).py(5).gap(8).flex_wrap();
    const words = run?.test ? run.status === "success" ? "Test: nothing real happened" : `Test: ${runName(run.status).toLowerCase()}` : next?.text;
    if (run) el.child(this.state(t, run.status, words).max_w(420).min_w(0)).when(!run.test, el => el.child(text(t, took(elapsed(run)), "small", t.muted).flex_none().min_w(36)));
    if (about) el.child(text(t, about, "control", bad ? t.danger : run ? t.secondary : t.muted).id("flow-run-about").min_w(0).max_w(420)
      .when(bad, el => el.whitespace_normal()).when(!bad, el => el.truncate().tooltip(about)));
    if (next?.action) el.child(smallButton(t, this, "flow-run-next", next.action, (_, cx) => this.goto(next, cx), next.you ? this.variant("answer") : "secondary"));
    if (wrong) el.child(smallButton(t, this, "flow-run-error", "See the error", (_, cx) => this.select({ node: failed.id }, cx)));
    if (live) el.child(smallButton(t, this, "flow-run-cancel", "Cancel", this.saving ? null : (_, cx) => this.cancelRun(cx), "ghost", null, { loading: this.saving === "cancel" }));
    else if (run?.test) el.when(o.panel !== "test", el => el.child(smallButton(t, this, "flow-run-steps", "See each step", (_, cx) => { this.showTest(); this.redraw(cx); })))
      .child(smallButton(t, this, "flow-run-again", "Test again", this.canRun ? (_, cx) => this.test(o.id, cx, o.take) : null, "ghost", uiIcon(t, "retry", 12)));
    else if (run) el.child(smallButton(t, this, "flow-run-retry", "Retry", this.saving ? null : (_, cx) => this.retryRun(cx), "ghost", uiIcon(t, "retry", 12)));
    return el.child(this.icon(t, "flow-run-hide", "close", "Hide this run", (_, cx) => { Object.assign(o, { shown: null, run: null, pinned: true, panel: o.panel === "test" ? null : o.panel }); this.redraw(cx); }, { small: true }));
  }

  // ── The panel on the right ──
  panelHead(t, title, icon) {
    return line(8).flex_none().h(size.viewHeader).pl(16).pr(8).border_b_1().border_color(t.divider).child(uiIcon(t, icon))
      .child(text(t, title, "control", t.text).font_medium().flex_1().min_w(0).truncate())
      .child(this.icon(t, "flow-panel-close", "close", "Close (Esc)", (_, cx) => { if (this.open.panel === "step") this.open.sel = null; this.closePanel(); this.canvasView?.focus(); this.redraw(cx); }, { small: true }));
  }
  panelBody(id, rows) { return v_flex().id(id).flex_1().min_h(0).track_scroll(this.panelScroll).overflow_y_scrollbar().children(followTab(this.panelScroll, rows)); }
  runsPanel(t) {
    const o = this.open, rows = [];
    if (o.errors.runs) rows.push(text(t, o.errors.runs, "control", t.danger).px(16).py(8).whitespace_normal());
    else if (!o.runs) rows.push(this.waits(t, "Reading the runs…"));
    else if (!o.runs.length) rows.push(emptyState(t, { icon: "history", title: "No run yet", text: "Press Test to see what it would do, or Run to do it." }));
    for (const run of o.runs || []) {
      const how = run.test ? "test" : run.retry_of ? "retried" : ["trigger", "webhook"].includes(run.mode) ? "by its trigger" : "by hand";
      rows.push(row(t, this, "flow-run-" + run.id, { selected: o.shown === run.id, label: `Run ${run.id}, ${runName(run.status)}, ${when(run.started_at)}, ${how}`, onOpen: (_, cx) => {
        o.pinned = true;
        this.showRun(run.id);
        if (this.width < NARROW) this.closePanel(); // the drawing shows it
        this.redraw(cx);
      } }).child(cell(16, "center").child(runIcon(t, run.status))).child(rowTitle(t, when(run.started_at))).child(rowText(t, how)).child(cell(76, "right").child(rowText(t, took(elapsed(run))))));
    }
    return v_flex().size_full().min_h(0).child(this.panelHead(t, "Runs", "history")).child(this.panelBody("flow-runs", rows).py(6));
  }

  // What each step of a test would do, in the order they ran, and the branches that can be taken instead.
  testPanel(t) {
    const o = this.open, { run } = o, busy = !this.canRun, say = (words, color = t.secondary) => text(t, words, "small", color).pl(40).pr(16).pb(6).whitespace_normal();
    const ran = ranSteps(run).sort((a, b) => a.order - b.order), rows = [];
    const missed = run.nodes.filter(n => n.how !== "off" && !ran.includes(n)).map(n => n.name);
    for (const n of ran) {
      const here = nodeById(this.graph, n.id);
      rows.push(row(t, this, "flow-test-" + n.id, { label: [n.name, runName(n.state), n.would].filter(Boolean).join(", "), onOpen: here && ((_, cx) => { this.canvasView?.show(n.id); this.select({ node: n.id }, cx); }) })
        .child(cell(16, "center").child(runIcon(t, n.state))).child(rowTitle(t, n.name)));
      if (n.would) rows.push(say(n.would));
      if (SAMPLE[n.sample]) rows.push(say(SAMPLE[n.sample], n.sample === "none" ? t.attention : t.muted));
      if (n.error) rows.push(say(n.error, t.danger));
      if (!n.choices || !here) continue;
      const at = n.took ?? n.items.findIndex(count => count), { [n.id]: _, ...rest } = o.take || {};
      rows.push(line(4).flex_wrap().pl(40).pr(16).pb(6).child(text(t, "Goes to", "small", t.muted))
        .children(n.choices.map((label, i) => smallButton(t, this, `flow-take-${n.id}-${i}`, label || String(i + 1), busy || i === at ? null : (_, cx) => this.test(o.id, cx, { ...o.take, [n.id]: i }), i === at ? "secondary" : "ghost", null,
          { tip: i === at ? n.took == null ? "Where the sample data leads" : "The branch you chose" : "Test again with this branch" })))
        .when(n.took != null, el => el.child(smallButton(t, this, `flow-take-${n.id}-data`, "Let the data choose", busy ? null : (_, cx) => this.test(o.id, cx, rest), "ghost"))));
    }
    if (missed.length) rows.push(text(t, `Not reached: ${missed.join(", ")}.`, "small", t.muted).px(16).py(8).whitespace_normal());
    return v_flex().size_full().min_h(0).child(this.panelHead(t, "Test: what would happen", "workflow")).child(this.panelBody("flow-test-steps", rows).py(6));
  }

  // A setting beside its name, as propertyRow draws one. A long name or a long value goes on two lines.
  prop(t, label, control, stacked = label.length > 14) {
    const name = text(t, label, "small", t.muted).truncate();
    return stacked ? v_flex().flex_none().w_full().gap(2).pt(4).child(name).child(control)
      : line(0).flex_none().w_full().min_h(size.property).items_start().child(line(0).flex_none().w(88).h(size.property).child(name)).child(div().flex_1().min_w(0).child(control));
  }
  stepPanel(t) {
    const o = this.open, { step } = this, graph = o.history.graph, node = nodeById(graph, step.id), busy = Boolean(this.saving), ran = o.shown && ranSteps(o.run).find(n => n.id === step.id);
    if (!node) return div();
    // A list of rows: the panel holds them directly.
    const section = (title, children, first) => spaced(6, [title && text(t, title, "control", t.text).font_medium(), ...children])
      .map((el, i, all) => el.px(16).when(!i, el => el.pt(12).when(!first, el => el.border_t_1().border_color(t.divider))).when(i === all.length - 1, el => el.pb(12)));
    const wrong = words => text(t, words, "small", t.danger).whitespace_normal(), rows = [];
    if (node.problem) rows.push(this.strips(t, [this.strip(t, "flow-step-problem", node.problem, t.attention)]).pb(4));
    if (ran) rows.push(...this.ranSection(t, ran, section));
    const fields = (node.fields || []).flatMap(field => {
      const id = "flow-field-" + field.path, set = (value, cx) => this.edit([{ op: "set", node: node.id, path: field.path, value }], null, cx), error = step.wrong[field.path];
      if (field.kind === "toggle") return [line(8).flex_none().w_full().min_h(size.property).justify_between().child(text(t, field.label, "small", t.muted).flex_1().min_w(0).whitespace_normal())
        .child(toggle(t, id, field.label, Boolean(field.value), (value, cx) => set(value, cx), busy, true))];
      if (field.kind === "select") {
        const options = optionList(field), now = options.find(item => item.value === field.value);
        return [this.prop(t, field.label, menu(t, this, id, { label: field.label, fill: true, onPick: (item, cx) => set(item.value, cx), items: options.map((item, i) => ({ ...item, id: String(i), checked: item === now })),
          trigger: (open, on) => button(t, this, id, "", busy ? null : open, "ghost").w_full().justify_start().px(8).when(on, el => el.bg(t.selected)).accessibility_label(`${field.label}: ${now?.label ?? shown(field.value)}`)
            .child(text(t, now?.label ?? (shown(field.value) || "None"), "control", t.text).flex_1().min_w(0).truncate()).child(uiIcon(t, "chevron-down", 12, t.muted)) }))];
      }
      const state = step.input["field " + field.path], long = step.long?.[field.path], look = { label: field.label, error };
      const control = !state ? text(t, shown(field.value), "control", t.text).truncate() : long ? textarea(t, this, id, { ...look, step: "small", mono: field.kind === "code" }) : input(t, this, id, look);
      return [this.prop(t, field.label, control, long || field.label.length > 14), ...(error ? [wrong(error)] : [])];
    });
    if (!fields.length) fields.push(text(t, "Nothing to change here. Open it in n8n for the rest.", "small", t.muted).whitespace_normal());
    if (node.credentials?.length) fields.push(this.prop(t, "Account", line(6).h(size.property).px(8).child(uiIcon(t, "shield", buttonSize.smallIcon)).child(text(t, node.credentials.join(", "), "control", t.text).truncate())));
    rows.push(...section(null, [this.prop(t, "Name", input(t, this, "flow-step-name", { label: "Name", error: step.wrong.name })), ...(step.wrong.name ? [wrong(step.wrong.name)] : []), ...fields], !ran));
    rows.push(...section("Links", this.stepLinks(t, graph, node)));
    rows.push(...section(null, [line(8).justify_between()
      .child(toggle(t, "flow-step-on", node.disabled ? "Off: this step is skipped" : "On", !node.disabled, (value, cx) => this.edit([{ op: "disable", node: node.id, value: !value }], null, cx), busy))
      .child(smallButton(t, this, "flow-step-delete", "Delete", busy ? null : (_, cx) => this.remove(cx), "danger", null, { tip: "Delete this step (⌫). Undo brings it back." }))]));
    return v_flex().size_full().min_h(0).child(this.panelHead(t, node.label || node.name, nodeIcon(node))).child(this.panelBody("flow-step", rows));
  }
  stepLinks(t, graph, node) {
    const known = ports(graph), { outputs } = known.get(node.id), busy = Boolean(this.saving), name = id => nodeById(graph, id)?.name || id, out = [];
    const targets = graph.nodes.filter(n => n.id !== node.id && known.get(n.id).inputs);
    // The name leads to the other step, the cross cuts the link.
    const connect = (at, free, trigger) => ({ items: free.map(n => ({ id: n.id, label: n.name, icon: nodeIcon(n) })), ...trigger,
      onPick: (item, cx) => this.edit([{ op: "connect", from: node.id, out: at, to: item.id, in: 0 }], null, cx) });
    const link = (key, edge, label, other, more, add) => line(2).flex_none().w_full()
      .child(div().flex_1().min_w(0).child(propertyRow(t, this, key, { label, value: name(other) + (more ? ` · ${more}` : ""), onOpen: (_, cx) => { this.canvasView?.show(other); this.select({ node: other }, cx); } })))
      .when(add, el => el.child(add))
      .when(isMain(edge), el => el.child(this.icon(t, key + "-cut", "close", `Disconnect ${name(other)}`, busy ? null : (_, cx) => this.edit([{ op: "disconnect", from: edge.from, out: edge.out || 0, to: edge.to, in: edge.in || 0 }], null, cx), { small: true })));
    graph.edges.filter(e => e.to === node.id).forEach((e, i) => out.push(link("flow-in-" + i, e, "From", e.from, isMain(e) && e.label)));
    outputs.forEach((label, at) => {
      const next = graph.edges.filter(e => e.from === node.id && isMain(e) && (e.out || 0) === at), free = targets.filter(n => !next.some(e => e.to === n.id)), said = label || "To";
      const id = "flow-link-" + at, more = next.length && free.length && !busy && menu(t, this, id, connect(at, free, { label: "Connect to", anchor: "right",
        trigger: open => this.icon(t, id, "plus", `Connect ${label ? `“${label}”` : "it"} to another step too`, open, { small: true }) }));
      next.forEach((e, i) => out.push(link(`flow-out-${at}-${i}`, e, said, e.to, null, i === next.length - 1 && more)));
      if (!next.length && free.length && !busy) out.push(propertyRow(t, this, id, connect(at, free, { label: said, icon: "plus", empty: "Connect to…" })));
    });
    for (const e of graph.edges) if (e.from === node.id && !isMain(e)) out.push(text(t, `Used by ${name(e.to)}. Change this in n8n.`, "small", t.muted).whitespace_normal());
    return out.length ? out : [text(t, "No link.", "small", t.muted)];
  }
  ranSection(t, ran, section) {
    const next = waitingFor(ran.waiting), said = ran.error || ran.output, items = (ran.items || []).reduce((a, b) => a + b, 0);
    const more = [ran.how ? "" : took(ran.duration), items > 1 && plural(items, "item"), ran.times > 1 && `ran ${ran.times} times`].filter(Boolean).join(" · ");
    return section(null, [
      line(8).min_h(size.property).child(this.state(t, ran.state)).child(text(t, more, "small", t.muted).flex_1().min_w(0).truncate())
        .when(said, el => el.child(smallButton(t, this, "flow-step-copy", "Copy", (_, cx) => cx.write_to_clipboard(String(said)), "ghost"))),
      ...[ran.would, ...(ran.details || []).map(d => `${d.label}: ${d.value}`)].filter(Boolean).map(words => text(t, words, "control", t.secondary).whitespace_normal()),
      ...(SAMPLE[ran.sample] ? [text(t, SAMPLE[ran.sample], "small", ran.sample === "none" ? t.attention : t.muted).whitespace_normal()] : []),
      ...(next ? [text(t, next.text, "control", t.secondary).whitespace_normal(), ...(next.action ? [h_flex().child(smallButton(t, this, "flow-step-next", next.action, (_, cx) => this.goto(next, cx)))] : [])] : []),
      ...(said ? [v_flex().id("flow-step-output").max_h(260).min_h(0).overflow_y_scroll().p(8).rounded(radius.action).bg(t.tile)
        .font_family(t.type.data).text_size(type.small).line_height(lineHeight.small).text_color(ran.error ? t.danger : t.secondary)
        .children(String(said).split("\n").slice(0, 400).map(row => div().flex_none().whitespace_normal().child(row || " ")))] : []),
      ...(said && ran.truncated ? [text(t, "Only the start. The rest is in n8n.", "small", t.muted)] : []),
    ], true);
  }
}
