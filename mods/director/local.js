/*
 * Settings → Agents → Local model: choose a model for this computer, download it, try it. See CONTRACT.md, "Local models".
 * director-local owns the model, its server and the download. This file runs it and draws what it says, with the parts of the page of
 * agents.js. That file then adds the agent that uses the model, like any other.
 */
import { v_flex } from "gpui-base";
import { appHome, exec, pickFiles } from "herdr";
import { cachedPython } from "./director.js";
import { shortDate } from "./terms.js";
import { button, groupHeader, line, progressBar, settingRow, settingRows, smallButton } from "./components.js";

export const LOCAL = "acp:local-model", LOCAL_ID = "local-model";
export const localCli = { path: null }; // the UI sandbox puts its stand-in here
const LOOK_MS = 1200, QUIET_LOOKS = 5, TRY_MS = 420000; // the small task takes 5 minutes at most, after the start of the model
// The setup the user accepted: {items, agent}. It goes on when Settings closes, and the next Settings adds its agent.
let going = null;
const message = e => String(e?.message ?? e).slice(0, 300);

// A command of Director that answers in JSON. What follows -- belongs to a custom command.
export async function toolCommand(name, path, args, timeout = 20000, run = exec) {
  const at = args.indexOf("--"), end = at < 0 ? args.length : at;
  const env = [`HERDR_APP_HOME=${appHome()}`], words = [...args.slice(0, end), "--json", ...args.slice(end)];
  const r = await (path ? run("env", [...env, "python3", path, ...words], { timeout }) : cachedPython(run, appHome(), name, words, { timeout }, env));
  if (r?.code === 0) return r.stdout;
  const said = (r?.stderr || "").trim();
  throw Object.assign(new Error(said.split("\n").at(-1).replace(new RegExp(`^${name}(?: \\w+)?: (?:error: )?`), "") || `${name} stopped with code ${r?.code}.`), { code: r?.code, silent: !said });
}
const localCommand = async (args, timeout) => JSON.parse(await toolCommand("director-local", localCli.path, args, timeout));

export const megabytes = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
export const sizeSoFar = ({ done = 0, total }) => total >= 1e9 ? `${(done / 1e9).toFixed(1)} of ${megabytes(total)}` : `${Math.round(done / 1e6)} of ${megabytes(total)}`;
// Memory is counted like the number on the box of the computer, a download like the disk does.
const memoryOf = bytes => `${(bytes / 2 ** 30).toFixed(1)} GB`;
export function timeLeft({ done = 0, total, rate }) {
  if (!rate || !total) return "";
  const minutes = (total - done) / rate / 60;
  return minutes < 1 ? "less than a minute left" : minutes < 90 ? `about ${Math.ceil(minutes)} min left` : `about ${Math.round(minutes / 60)} h left`;
}
const weight = model => (model.files || []).reduce((all, file) => all + file.size, 0);
const needed = (model, context = model?.context) => model?.memory?.[context] || Math.min(...Object.values(model?.memory || { none: 0 }));
const tested = ({ tested: run }) => run ? `Tested by us on ${shortDate(Date.parse(run.date))}, on ${run.computer}: ${run.passed} of ${run.tries} small tasks.` : "Not tested by us.";
const names = users => users.length > 1 ? `${users.slice(0, -1).join(", ")} and ${users.at(-1)} are` : `${users[0]} is`;

export class LocalPart {
  // page: the AgentsPart that shows it and owns the focus, the list of agents and the drawing of its parts.
  constructor(page) { Object.assign(this, { page, now: null, offer: null, pick: null, plan: null, busy: null, error: null }); }

  // ── Reading ──
  added() { return this.page.added(LOCAL); }
  works() { return Boolean(this.now?.mode && this.now.trial?.ok); }
  shown() { const { view, owner } = this.page; return view === "local" || !view && owner.section === "agents" && owner.agentPage === LOCAL; }
  // Each look starts a Python program: while nothing is on its way, one turn in QUIET_LOOKS is enough.
  tick(cx) {
    const runs = this.now?.setup?.state === "running", shown = this.shown(), soon = runs || this.now?.state === "starting";
    this.turns = shown || runs ? (this.turns ?? -1) + 1 : null;
    if (runs || shown && (soon || this.turns % QUIET_LOOKS === 0)) cx.spawn(cx => this.look(cx));
  }
  watch(cx) { cx.timer?.every(LOOK_MS, cx => this.tick(cx)); }

  async look(cx) {
    if (this.looking || this.busy) return;
    this.looking = true;
    const before = this.now?.setup;
    try {
      const now = await localCommand(["status"]);
      if (!this.busy) this.now = now; // a change that started meanwhile knows better
      if (before && !this.now.setup) this.change = false; // it is done: the page shows the result
      this.failed = null;
    } catch (e) { this.failed = message(e); }
    this.looking = false;
    this.addAgent(cx);
    cx.notify();
  }
  // The last step of an accepted setup: the agent that uses the model. One that was already there starts once, on the new model.
  addAgent(cx) {
    const { page, now } = this;
    if (!going || !now || now.setup || this.busy || page.busy || !page.list) return;
    const { agent } = going;
    going = null;
    this.change = false;
    if (!this.works()) return;
    if (this.added()) page.check(cx, LOCAL);
    else if (agent) page.add(cx, LOCAL, ["add", LOCAL_ID], agent);
  }

  // change: another model in place of the one set up.
  open(cx, change = false) {
    this.page.view = "local";
    this.page.owner.keys?.focus(); // the search field is gone
    Object.assign(this, { change, pick: null, plan: null, error: null, warning: null, others: false, mine: false });
    cx.notify();
    cx.spawn(async cx => { await this.look(cx); await this.choose(cx); });
  }
  async choose(cx) {
    this.cannot = null;
    try { this.offer = await localCommand(["models"]); } catch (e) { this[e.code === 5 ? "cannot" : "failed"] = message(e); }
    cx.notify();
    if (this.now?.setup || this.now?.mode && !this.change) {
      if (this.works() && !this.added() && !this.page.busy) await this.page.plan(cx, LOCAL_ID);
    } else if (this.pick || !this.offer) return;
    else if (this.current()) { this.others = true; cx.notify(); } // the best one is already here: the user wants another
    else if (this.offer.recommended) await this.select(cx, { id: this.offer.recommended });
  }
  // pick: {id} of the list, {file} of the user, or {url, name, title, problem} of a server that already runs here.
  async select(cx, pick) {
    Object.assign(this, { pick, error: null, others: false, mine: false, warning: null });
    await this.ask(cx);
  }
  which() { const { id, file } = this.pick; return file ? ["--file", file] : [id]; }
  async ask(cx) {
    const { pick, page } = this, agent = this.added() ? null : page.plan(cx, LOCAL_ID);
    this.plan = { loading: true, items: this.plan?.items || [] };
    cx.notify();
    let plan = { items: [] };
    try { if (!pick.url) plan = await localCommand(["plan", ...this.which()]); } catch (e) { plan = { items: [], error: message(e) }; }
    await agent;
    if (this.pick !== pick) return;
    // The revision of a model is a number for programs. Who made the file is what a person can check.
    this.plan = { ...plan, items: plan.items.map(item => item.name === "mise" ? { ...item, about: "Fetches llama.cpp. Only for Director." }
      : item.name === "model" ? { ...item, version: "", about: plan.model.made_by ? `File made by ${plan.model.made_by}.` : "" } : item) };
    cx.notify();
  }
  model() {
    const { pick, plan, offer } = this;
    return plan?.model || pick?.id && offer?.models.find(model => model.id === pick.id) || null;
  }
  // While changing: the model in use, when the list would propose it again.
  current() { const { now, offer } = this; return this.change && now?.model && now.model.id === offer?.recommended ? now.model : null; }
  row(id) { return this.offer?.models.find(model => model.id === id); }
  agentPlan() { const { needs } = this.page; return !this.added() && needs?.id === LOCAL_ID ? needs : null; }
  items() { return [...this.plan?.items || [], ...this.agentPlan()?.items || []]; }
  low(model, context) { const free = this.offer?.computer?.available; return free != null && needed(model, context) > free; }

  // ── Changing ──
  run(cx, label, args, { timeout = 60000, done } = {}) {
    if (this.busy) return;
    this.busy = label;
    this.error = this.warning = this.forcing = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const answer = await localCommand(args, timeout);
        if (answer?.state) this.now = answer;
        this.busy = null;
        await done?.(cx);
      } catch (e) {
        this.busy = null;
        this.error = { text: message(e), code: e.code };
        if (label === "setup") { going = null; await this.ask(cx); }
      }
      await this.look(cx);
    });
  }
  setUp(cx) {
    const { pick, plan } = this;
    going = { items: this.items(), agent: this.agentPlan() };
    if (!pick.url) return this.run(cx, "setup", ["setup", ...this.which(), "--accept", plan.hash]);
    this.run(cx, "setup", ["use", pick.url, "--model", pick.name], { done: cx => this.run(cx, "try", ["try"], { timeout: TRY_MS }) });
  }
  // Starting the model with too little memory slows the whole computer: the user decides.
  wake(cx, label, args) {
    cx.spawn(async cx => {
      try { this.offer = await localCommand(["models"]); } catch {} // unknown: the start itself says what is wrong
      const { now } = this, model = now.model && (this.row(now.model.id) || { memory: { [now.context]: now.model.size } });
      const start = cx => this.run(cx, label, args, { timeout: TRY_MS });
      if (!now.memory && model && this.low(model, now.context)) this.warning = start;
      else start(cx);
      cx.notify();
    });
  }
  cancel(cx) { this.run(cx, "cancel", ["cancel"], { done: async cx => { going = null; await this.choose(cx); } }); }
  async remove() { await localCommand(["rm"], 60000); this.now = null; }

  // ── Drawing ──
  act(t, id, label, click, variant) { return button(t, this.page, "local-" + id, label, this.busy || this.page.busy || !click ? null : (_e, cx) => { click(cx); cx.notify(); }, variant); }
  small(t, id, label, click, variant) { return smallButton(t, this.page, "local-" + id, label, this.busy || this.page.busy ? null : (_e, cx) => { click(cx); cx.notify(); }, variant); }
  actions(...buttons) { return line().flex_wrap().children(buttons.filter(Boolean)); }
  leave(t, label = "Cancel") { return this.act(t, "leave", label, cx => this.page.leave(cx), "ghost"); }
  // The word at the end of its row in the list of agents.
  word() { return this.now?.setup?.state === "running" ? "Setting up" : this.added() ? "Added" : "Experimental"; }

  render(t) {
    const { page, now, offer } = this, setup = now?.setup;
    const intro = page.note(t, "A model that runs on this computer. No plan, no key. It is for small tasks that have a test, and it cannot lead.", t.text, "control");
    if (this.cannot) return { body: [intro, page.strip(t, t.attention, "Cannot run on this computer", this.cannot)] };
    if (this.failed && (!now || !offer)) return { body: [intro, page.strip(t, t.danger, "Director cannot read the local model", this.failed, [this.small(t, "again", "Try again", cx => this.open(cx, this.change))])] };
    if (!now) return { body: [intro, page.working(t, "Looking at this computer…")] };
    if (setup) return { body: [intro, ...this.facts(t, this.row(setup.model.id) || setup.model), ...this.steps(t, setup)], foot: setup.state === "running" ? this.progress(t, setup) : this.stopped(t, setup) };
    if (this.busy === "try") return { body: [intro], foot: [page.working(t, "Trying it on a small example. It can take up to 5 minutes.")] };
    if (now.mode && !this.change) return this.ready(t, intro);
    if (!offer) return { body: [intro, page.working(t, "Looking at this computer…")] };
    return this.propose(t, intro);
  }

  facts(t, model, download = 0) {
    const { page, offer } = this, by = [model.publisher, model.license].filter(Boolean).join(" · ");
    const link = model.website && page.links(t, { website: model.website }, "local-model");
    return [v_flex().w_full().gap(10)
      .child(page.fact(t, "Model", line(4).flex_wrap().child(page.note(t, `${model.title}${by ? `, by ${by}` : ""}`, t.text, "control")).children(link || [])))
      .child(page.fact(t, "Good at", "A fix, a test, a small feature in a few files."))
      .child(page.fact(t, "Not for", "Large changes, long tasks, or leading a team."))
      .child(page.fact(t, "Speed", "Slower than an agent with a plan. The first answer can take a minute or more."))
      .when(download, el => el.child(page.fact(t, "Download", `${megabytes(download)} in all.`)))
      .when(model.memory, el => el.child(page.fact(t, "Memory", `About ${memoryOf(needed(model))} while it works${offer ? `, of the ${Math.round(offer.computer.memory / 2 ** 30)} GB of this computer` : ""}.`)))
      .when(model.source !== "file", el => el.child(page.fact(t, "Tested", tested(model))))];
  }

  // One model, what it needs, and one button. The rest is folded, for those who know.
  propose(t, intro) {
    const { page, offer, pick, plan } = this, model = this.model(), items = this.items(), rest = [this.otherModels(t), this.ownModels(t)];
    const smaller = offer.models.filter(m => ["yes", "try"].includes(m.fit) && (!model || weight(m) < weight(model))).sort((a, b) => weight(a) - weight(b));
    if (!pick && this.current()) return { body: [intro, page.note(t, `You use ${this.current().title}, the one we recommend for this computer. ${this.works() ? "It keeps working until another one is downloaded." : "It did not pass the small task here."}`, t.secondary, "control"), ...rest] };
    if (!pick) {
      const full = offer.models.some(m => m.fit === "disk");
      return { body: [intro, page.strip(t, t.attention, full ? "There is not enough space on this disk" : "We do not recommend it on this computer", offer.reason.replace("There is not enough free disk space. ", ""),
        full ? [this.small(t, "again", "Check again", cx => this.open(cx, this.change))] : []),
      ...smaller.length ? [line(0).child(this.small(t, "small", full ? "Choose a smaller model" : "Try a small model anyway", cx => cx.spawn(cx => this.select(cx, { id: smaller[0].id })), full ? "secondary" : "ghost"))] : [], ...rest] };
    }
    const chosen = pick.id === offer.recommended && page.note(t, `Recommended. ${offer.reason}`, t.secondary, "control");
    const body = [intro, chosen, ...pick.url ? [page.fact(t, "Model", `${pick.name}, in ${pick.title}. You run it: Director never starts, stops or changes it.`)] : model ? this.facts(t, model, items.reduce((all, item) => all + (item.download || 0), 0)) : [],
      pick.problem && page.strip(t, t.attention, "", pick.problem),
      model?.fit === "try" && page.strip(t, t.attention, "We do not recommend it on this computer", "It leaves very little memory for your other apps. Close them while it works."), ...items.length ? [page.parts(t, items)] : [], ...rest].filter(Boolean);
    return { body, foot: this.last(t, model, plan, smaller) };
  }
  last(t, model, plan, smaller) {
    const { page, pick, error } = this, agent = this.agentPlan(), problem = plan?.error || agent?.error, waits = !plan || plan.loading || agent?.loading;
    const rights = page.note(t, "The model runs on this computer. The agent that uses it runs with your rights and can still reach the network.", t.attention);
    const again = () => this.act(t, "plan", "Check again", cx => cx.spawn(cx => this.ask(cx)), smaller.length ? "secondary" : "primary");
    if (waits) return [rights, page.working(t, "Looking at what it needs…"), this.actions(this.act(t, "set-up", "Download and set up", null, "primary"), this.leave(t))];
    if (["disk", "memory"].includes(model?.fit)) return [page.strip(t, t.danger, model.fit === "disk" ? "There is not enough space on this disk" : "This computer does not have enough memory", model.why),
      this.actions(smaller.length && this.act(t, "smaller", "Choose a smaller model", cx => cx.spawn(cx => this.select(cx, { id: smaller.at(-1).id })), "primary"), again(), this.leave(t))];
    if (problem) return [page.strip(t, t.danger, "Director cannot tell what it needs", problem), this.actions(again(), this.leave(t))];
    const low = !pick.url && this.low(model, model.context), download = this.items().length;
    return [...error ? [page.strip(t, t.danger, "The local model was not set up", error.text).role("alert")] : [],
      ...low ? [page.strip(t, t.attention, "Your other apps use most of the memory", `The model needs ${memoryOf(needed(model))} and ${memoryOf(this.offer.computer.available)} are free. It would be very slow. Close some apps before the download ends.`)] : [],
      rights, this.actions(this.act(t, "set-up", this.busy ? "Starting…" : low ? "Set up anyway" : download ? "Download and set up" : "Set up", cx => this.setUp(cx), "primary"), this.leave(t, low ? "Not now" : "Cancel"))];
  }
  fold(t, key, label, count, rows) {
    const { page } = this;
    return [groupHeader(t, page, "local-" + key, { label, count, open: Boolean(this[key]), onToggle: (_e, cx) => { this[key] = !this[key]; cx.notify(); } }),
      ...this[key] ? rows().map((el, i) => v_flex().w_full().px(12).pt(i ? 0 : 4).child(el)) : []];
  }
  choice(t, id, label, hint, action, pick) {
    return settingRow(t, { label, hint, narrow: this.page.owner.pageNarrow, control: pick && this.small(t, id, action, cx => cx.spawn(cx => this.select(cx, pick))) });
  }
  otherModels(t) {
    const { offer, pick } = this, models = offer.models.filter(model => model.id !== pick?.id && !(this.change && model.id === this.now?.model?.id));
    return this.fold(t, "others", "Other models", models.length, () => [
      ...offer.old ? [this.page.note(t, `We last checked this list on ${shortDate(Date.parse(offer.checked))}.`)] : [],
      ...settingRows(t, null, models.map(model => this.choice(t, "model-" + model.id, model.title, ["yes", "try"].includes(model.fit)
        ? `${megabytes(weight(model))} to download, ${memoryOf(needed(model))} of memory. ${tested(model)}` : model.why, "Choose", ["yes", "try"].includes(model.fit) && { id: model.id })))]);
  }
  ownModels(t) {
    const found = (this.offer.found || []).flatMap(server => server.models.map(model => ({ ...model, url: server.url, title: server.title })));
    return this.fold(t, "mine", "I already have a model", found.length || null, () => settingRows(t, null, [
      ...found.map((model, i) => this.choice(t, "found-" + i, model.name, `${model.title}, on this computer. ${model.problem || ""}`.trim(), "Use this one", { url: model.url, name: model.name, title: model.title, problem: model.problem })),
      !found.length && settingRow(t, { label: "Ollama, LM Studio, Llama app", hint: "None answers on this computer. Start it, then open this page again." }),
      settingRow(t, { label: "A model file", hint: "A .gguf file on this computer. Director uses it where it is and never changes it.", narrow: this.page.owner.pageNarrow,
        control: this.small(t, "file", "Choose a file", cx => cx.spawn(async cx => {
          try {
            const [file] = await pickFiles({ prompt: "Use this model" }) || [];
            if (file) await this.select(cx, { file });
          } catch (e) { this.error = { text: `Could not open the file picker: ${message(e)}` }; cx.notify(); }
        })) })]));
  }

  // What the setup installs, with a mark on what is done. at: between two rows while the model is being tried.
  steps(t, { step, state }) {
    const items = going?.items || [], after = items.findIndex(item => item.name === "agent"), name = { runtime: "llama.cpp", model: "model" }[step];
    return items.length ? [this.page.parts(t, items, { at: step === "try" ? (after < 0 ? items.length : after) - 0.5 : Math.max(0, items.findIndex(item => item.name === name)) - (state === "running" ? 0 : 0.5) })] : [];
  }
  progress(t, setup) {
    const { page, busy } = this, { step, total } = setup, items = going?.items || [], at = items.findIndex(item => item.name === (step === "runtime" ? "llama.cpp" : "model"));
    const title = step === "runtime" ? "llama.cpp" : setup.model.title, bytes = total && step !== "try";
    const words = busy === "pause" ? "Pausing…" : busy === "cancel" ? "Stopping…" : !step ? "Getting ready…" : step === "try" ? "Trying it on a small example. It can take up to 5 minutes."
      : [at >= 0 && `${at + 1} of ${items.length}`, title, bytes && sizeSoFar(setup), timeLeft(setup)].filter(Boolean).join(" · ");
    return [line(12).w_full().flex_wrap().child(page.working(t, words).flex_1().min_w(0))
      .child(this.act(t, "pause", "Pause", cx => this.run(cx, "pause", ["pause"]))).child(this.act(t, "cancel", "Cancel", cx => this.cancel(cx), "ghost")),
    ...bytes ? [progressBar(t, Math.round(100 * (setup.done || 0) / total))] : [],
    page.note(t, "Pause keeps what is downloaded, Cancel deletes it. You can close Settings: this goes on. Come back here for the last step.")];
  }
  stopped(t, setup) {
    const { page, error } = this, paused = setup.state === "paused", wrong = /was deleted/.test(setup.problem || "");
    const label = paused || setup.step !== "try" && !wrong ? "Resume" : wrong ? "Download again" : "Try again";
    return [page.strip(t, paused ? t.text : t.danger, paused ? "Paused" : "The setup stopped", paused ? setup.done > 1e8 && setup.step === "model" ? `${sizeSoFar(setup)} are kept.` : "What is downloaded is kept." : setup.problem),
      ...error ? [page.strip(t, t.danger, "", error.text).role("alert")] : [],
      this.actions(this.act(t, "resume", label, cx => this.run(cx, "resume", ["resume"]), "primary"), this.act(t, "cancel", "Cancel and delete", cx => this.cancel(cx), "ghost"))];
  }

  placement() {
    const { state, mode, placement } = this.now;
    if (mode !== "managed" || state !== "ready") return null;
    return [placement?.label || "Unknown", placement?.details, placement?.advice].filter(Boolean).join(" · ");
  }

  // Set up: what the small task said, then the agent, then the project.
  ready(t, intro) {
    const { page, now } = this, { trial } = now, busy = page.busy?.key === LOCAL ? page.busy : null, needs = this.agentPlan(), error = page.error?.key === LOCAL && page.error;
    const model = now.model ? this.row(now.model.id) || now.model : null, facts = model ? this.facts(t, model) : [page.fact(t, "Model", `Your own server, at ${now.url}`)];
    if (this.placement()) facts.push(page.fact(t, "Runs on", this.placement()));
    if (!trial?.ok) return { body: [intro, ...facts], foot: [this.alert(t) || page.strip(t, trial ? t.danger : t.attention, trial ? "It did not pass the small task" : "Not tried yet",
      trial ? `${trial.problem || ""} Choose another model, or close some apps and try again.`.trim() : "A small example says whether it works on this computer."),
    ...this.error ? [page.strip(t, t.danger, "", this.error.text).role("alert")] : [],
    this.actions(this.act(t, "try", trial ? "Try again" : "Try it", cx => this.wake(cx, "try", ["try"]), trial ? "secondary" : "primary"),
      this.act(t, "change", "Choose another model", cx => this.open(cx, true), trial ? "primary" : "ghost"))] };
    const works = page.strip(t, t.working, "Works on this computer", `It fixed the small example in ${Math.round(trial.seconds)} s.`);
    if (busy?.label === "install") return { body: [intro, works, page.parts(t, busy.items, busy)], foot: [page.progress(t, "The local model", busy)] };
    if (this.added() || busy) return { body: [intro, works, page.status(t, LOCAL, "the local model", {}), ...facts,
      ...busy ? [] : [line(0).child(this.act(t, "settings", "Model and other settings", cx => { page.view = null; page.owner.showAgent(LOCAL, cx); }, "ghost").ml(-12))]] };
    return { body: [intro, works, ...facts, ...needs?.items.length ? [page.parts(t, needs.items)] : []], foot: [
      ...error || needs?.error ? [page.strip(t, t.danger, "Its agent was not added", error?.text || needs.error).role("alert")] : [page.note(t, "One step is left: the agent that uses the model.", t.secondary, "control")],
      this.actions(needs?.error ? this.act(t, "plan", "Try again", cx => cx.spawn(cx => page.plan(cx, LOCAL_ID)), "primary")
        : this.act(t, "add", error ? "Try again" : "Finish", needs && !needs.loading && (cx => page.add(cx, LOCAL, ["add", LOCAL_ID], needs)), "primary"), this.leave(t, "Not now"))] };
  }
  // What must be known before anything else, on every page that shows it.
  alert(t) {
    const { page, now, warning, offer } = this;
    if (warning) return page.strip(t, t.attention, "Your other apps use most of the memory", `${memoryOf(offer.computer.available)} are free. The model would be very slow. Close some apps first.`,
      [this.small(t, "anyway", "Start anyway", cx => warning(cx), "primary"), this.small(t, "not-now", "Not now", () => { this.warning = null; }, "ghost")]);
    if (now?.state === "failed") return page.strip(t, t.danger, "The local model stopped", (now.problem || "").replace(/^The local model stopped\.\s*/, ""),
      now.mode === "managed" ? [this.small(t, "start", this.busy === "start" ? "Starting…" : "Start again", cx => this.wake(cx, "start", ["ensure"]), "primary")] : []);
    return null;
  }
  // Its rows on the page of the agent: what it does now, and what it takes.
  rows(t, narrow) {
    const { page, now } = this;
    if (!now) return [settingRow(t, { label: "Local model", hint: this.failed || "Loading…" })];
    const { model, trial, users = [], state, setup } = now, row = (label, hint, control) => settingRow(t, { label, hint, narrow, control });
    const [word, about] = { ready: ["Running", `Uses ${memoryOf(now.memory)} of memory now.`], starting: ["Starting", "It takes a few seconds."], asleep: ["Asleep", "It gave its memory back. It wakes by itself in a few seconds."],
      stopped: ["Stopped", "It starts by itself when a dev needs it."], failed: ["Stopped", "Start it again at the top of this page."] }[state] || ["Not set up", ""];
    const own = now.mode === "yours", runs = ["ready", "asleep", "starting"].includes(state) && !own;
    return [
      row("Model", model ? `${model.title}. ${model.source === "file" ? "Your own file." : tested(model)}` : `Your own server, at ${now.url}`, this.small(t, "change", "Change model", cx => this.open(cx, true))),
      setup && row(`${setup.model.title}: ${setup.state === "running" ? "setting up" : "not finished"}`, "The model above keeps working meanwhile.", this.small(t, "see", "See", cx => this.open(cx, true))),
      this.forcing ? row(`${names(users)} using it. Stop it anyway?`, "The dev cannot go on without it.", line(8).child(this.small(t, "stop-no", "Keep it", () => { this.forcing = false; }, "ghost"))
        .child(this.small(t, "stop-yes", "Stop anyway", cx => this.run(cx, "stop", ["stop", "--force"]), "danger")))
        : row(own ? "Your server" : word, own ? "Director never starts or stops it." : [about, users.length && `${names(users)} using it.`].filter(Boolean).join(" "),
          runs && this.small(t, "stop", this.busy === "stop" ? "Stopping…" : "Stop now", cx => { if (users.length) this.forcing = true; else this.run(cx, "stop", ["stop"]); })),
      this.placement() && row("Runs on", this.placement()),
      trial && row(trial.ok ? "Speed" : "It did not pass the small task", trial.ok ? [`Fixed the small example in ${Math.round(trial.seconds)} s`, trial.read && `reads ${Math.round(trial.read)} and writes ${Math.round(trial.write)} tokens a second`].filter(Boolean).join(", ") + "."
        : trial.problem, this.small(t, "try", this.busy === "try" ? "Trying…" : "Try again", cx => this.wake(cx, "try", ["try"]))),
      now.disk > 0 && row("Disk", own ? `Director kept the previous model (${megabytes(now.disk)}), and Remove deletes it and forgets your server.` : `${megabytes(now.disk)} for the model.`),
      this.error && page.strip(t, t.danger, "", this.error.text).role("alert"),
    ];
  }
  users() { const users = this.now?.users || []; return users.length ? `${names(users)} using it.` : ""; }
  freed() { return this.now?.disk ? `${megabytes(this.now.disk)} of disk come back.` : ""; }
}
