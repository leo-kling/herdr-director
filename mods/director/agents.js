/*
 * Settings → Agents: find, add, check, update and remove ACP agents. See CONTRACT.md, "ACP agents".
 * director-agents owns the registry copy, the added agents and their versions. This file runs it and draws what it says.
 * Changes here apply at once, to every project. What a project allows and its defaults are saved by settings.js.
 */
import { div } from "gpui-kit";
import { v_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import { appHome, closeOverlay, exec, props, run as herdr, settings } from "herdr";
import { ago, dateTime } from "./terms.js";
import { LOCAL, LocalPart, megabytes, sizeSoFar, toolCommand } from "./local.js";
import { buttonSize, radius } from "./director.js";
import { acpAgents, badge, button, createInput, data, emptyState, engineIcon, initControls, input, line, progressBar, releaseControls, row, rowText, rowTitle, segmented, select, settingGroup, settingRow, smallButton, syncControls, text, toggle, uiIcon, statusIcon } from "./components.js";

const ROW = 44, HEADING = 36, COLUMN = 640, FIRST_START_MS = 600000; // the first start can download the agent
const PLAN_MS = 120000, FOLLOW_MS = 600; // npm lists the dependencies of an agent for its plan
const ONLY_HERE = { mise: "Fetches Node.js. Only for Director’s agents.", node: "Runs the agent. Only for Director’s agents.", "llama.cpp": "Runs the model. Only for Director." };
export const agentsCli = { path: null }; // the UI sandbox puts its stand-in here
// The install started last: {id, hash, items}. When Settings closes, it goes on but nobody hears its end: the next Settings takes it up.
let going = null;
const message = e => String(e?.message ?? e).slice(0, 300);
const texts = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item === "object" && typeof item.id === "string");
const host = url => /^https?:\/\/([^/?#]+)/.exec(url || "")?.[1] || "";
const publisher = row => (row.authors || []).map(name => String(name).replace(/\s*<[^>]*>/, "")).filter(Boolean).join(", ");

const agentsCommand = (args, timeout, run = exec) => toolCommand("director-agents", agentsCli.path, args, timeout, run);

// Herdr ends a command after ten minutes. The finished parts stay, so the same command goes on from there.
async function installCommand(args) {
  for (let tries = 1; ; tries++) {
    try { return await agentsCommand(args, FIRST_START_MS); } catch (e) { if (tries === 3 || e.code != null || !/took longer than/.test(message(e))) throw e; }
  }
}
const costs = ({ download, disk }) => [download && `${megabytes(download)} to download`, disk && `${megabytes(disk)} on disk`].filter(Boolean).join(", ");
// Room for everything, and for the largest download while it is unpacked.
const room = ({ items, disk = 0 }) => disk + Math.max(0, ...items.map(item => item.download || 0));

// What an agent offers, in the shape the model and effort pickers read for every other engine.
// One agent can offer hundreds of models: they are read once per answer, not at each draw.
const catalogs = new WeakMap(), NO_OPTIONS = {};
export function acpCatalog(key) {
  const options = acpAgents.get(key)?.options || NO_OPTIONS;
  if (!catalogs.has(options)) catalogs.set(options, { models: texts(options.models).map(m => ({ id: m.id, label: m.name || m.id, about: m.description })),
    efforts: texts(options.efforts).map(e => e.id), source: "agent" });
  return catalogs.get(options);
}
export function acpDefaults(key) {
  const options = acpAgents.get(key)?.options, model = options?.model || "";
  return { modelId: model, model: texts(options?.models).find(m => m.id === model)?.name || model, modelSource: "agent",
    effort: options?.effort || "", effortSource: "agent", accountLabel: "", accountDir: "" };
}

// Several models and none chosen: the user chooses before the agent works in a project.
export const asksModel = (options, chosen) => texts(options?.models).length > 1 && !texts(options.models).some(m => m.id === chosen);
// OpenCode's own models, such as opencode/big-pickle, run on its servers. Where any other model runs is not known here, so nothing says it.
export const hostedModel = (key, model) => key === "acp:opencode" && String(model || "").startsWith("opencode/")
  ? "This model runs on OpenCode’s servers: the text of this project goes there." : "";

// One line of text to the exact words to run. No shell reads it: quotes only keep a word together.
export function splitCommand(line) {
  const words = [];
  let word = null, quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && /["\\]/.test(line[i + 1] || "")) word += line[++i];
      else word += ch;
    } else if (ch === "'" || ch === '"') { quote = ch; word ??= ""; }
    else if (/\s/.test(ch)) { if (word != null) words.push(word); word = null; }
    else if (ch === "\\" && i + 1 < line.length) word = (word ?? "") + line[++i];
    else word = (word ?? "") + ch;
  }
  if (quote) return null;
  return word == null ? words : [...words, word];
}

// The rows of the Add page: what can be added, first from this computer, then what is there already, then what cannot run here.
// A search looks for a name: an added agent stays among the others.
function addRows(agents, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = texts(agents).filter(a => {
    const text = [a.id, a.name, a.description, publisher(a)].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
  // A name that starts with the search comes before a description that only mentions it.
  const named = a => words.length && `${a.id} ${a.name}`.toLowerCase().split(/[^a-z0-9]+/).some(word => word.startsWith(words[0])) ? 0 : 1;
  found.sort((a, b) => named(a) - named(b));
  const group = (title, rows) => rows.length ? [...(title ? [{ title: `${title} (${rows.length})` }] : []), ...rows] : [];
  const can = found.filter(a => !a.native && (a.available || a.added || a.get)), there = words.length ? [] : can.filter(a => a.added), rest = can.filter(a => !there.includes(a)), here = rest.filter(a => a.local);
  return [...group("On this computer", here), ...group(here.length ? "More agents" : "", rest.filter(a => !a.local)), ...group("Already added", there), ...group("Already built in", found.filter(a => a.native)),
    ...group("Cannot run on this machine", found.filter(a => !a.native && !a.available && !a.added && !a.get))];
}

export class AgentsPart {
  // owner: the Settings view. It keeps the project's choices and hears of each change through agentsChanged().
  constructor(owner) { Object.assign(this, { owner, list: null, view: null, at: 0, busy: null, error: null, rows: [], localModel: new LocalPart(this) }); }

  init(cx) {
    this.scroll = VirtualListScrollHandle.new();
    initControls(this, cx, [], true);
    this.localModel.watch(cx);
    const custom = placeholder => ({ placeholder, onChange: () => { this.error = null; }, onSubmit: (_, cx) => this.addCustom(cx) });
    this.input = {
      search: createInput(this, "agents-search", { placeholder: "Search by name, description or publisher", onSubmit: (_, cx) => this.pick(this.rows[this.at], cx),
        onChange: () => { this.at = 0; this.filter(); this.scroll.scroll_to_item(0); } }),
      name: createInput(this, "agents-field-name", custom("e.g. Our agent")),
      command: createInput(this, "agents-field-command", custom("e.g. /opt/tools/agent --acp")),
    };
  }
  close() {
    if (!this.directorFocus) return;
    releaseControls(this);
    this.scroll.release();
    this.directorFocus = null;
  }

  // ── Reading ──
  // The saved copy answers at once. The registry is asked after it, so a slow network never holds the page.
  async read(refresh = false) {
    const turn = this.turn = (this.turn || 0) + 1;
    this.reading = refresh ? "registry" : "copy";
    try {
      const answer = JSON.parse(await agentsCommand(["list", ...(refresh ? ["--refresh"] : [])], refresh ? 45000 : 15000));
      if (turn !== this.turn) return;
      this.list = { registry: answer.registry || {}, agents: texts(answer.agents), added: texts(answer.added) };
      this.failed = null;
      this.filter(true);
    } catch (e) { if (turn === this.turn) this.failed = message(e); }
    if (turn === this.turn) this.reading = null;
  }
  added(key) { return this.list?.added.find(row => row.engine === key); }
  known(id) { return this.list?.agents.find(row => row.id === id); }
  // The registry's agents that are the same product as a basic engine.
  twins(key) { return (this.list?.agents || []).filter(row => row.engines?.includes(key)); }
  // One word to tell two rows of the same name apart.
  kind(key) {
    if (!key.startsWith("acp:")) return this.twins(key).some(row => row.added) ? "Basic, prefer the ACP one" : "Basic";
    return this.known(key.slice(4))?.engines?.some(twin => this.owner.engines?.some(row => row.key === twin && row.installed)) ? "ACP" : "";
  }
  // The page of a basic engine says whether the registry has a better one: the saved copy is enough.
  learn(cx) { if (!this.list && !this.reading) cx.spawn(async cx => { await this.read(); cx.notify(); }); }
  // stay: the agent that the arrow keys chose is still the one chosen, wherever a new reading puts it.
  filter(stay = false) {
    const chosen = stay && this.at > this.rows.findIndex(row => !row.title) && this.rows[this.at]?.id;
    this.rows = addRows(this.list?.agents, this.input.search.value());
    if (chosen) this.at = this.rows.findIndex(row => row.id === chosen);
    if (!this.rows[this.at] || this.rows[this.at].title) this.at = Math.max(0, this.rows.findIndex(row => !row.title));
  }
  refresh(cx) {
    if (this.reading === "registry") return;
    cx.spawn(async cx => {
      const reading = this.read(true);
      cx.notify();
      await reading;
      cx.notify();
    });
  }
  // id: the agent whose page opens once the list is read. Until then, and when it is not in the list, the list says so.
  open(cx, search = "", id) {
    this.view = "list";
    this.at = 0;
    this.error = this.picked = null;
    this.input.search.set_value(search); // says no "change"
    this.filter();
    this.input.search.focus();
    cx.notify();
    cx.spawn(async cx => {
      await this.read();
      if (id === "local") this.localModel.open(cx); // its page, not an agent of the list
      else if (id) this.pick(this.known(id), cx);
      cx.notify();
      await this.localModel.look(cx);
      await this.takeUp(cx);
      if (this.failed || !this.list?.registry.fetched_at || this.list.registry.stale) this.refresh(cx);
    });
  }
  // An install and a first start go on without this page. The other changes are short.
  held() { return this.busy && !["install", "check"].includes(this.busy.label); }
  leave(cx) {
    const back = this.view !== "list" && this.view && !(this.view === "local" && this.localModel.change); // from the page of its agent
    this.view = back ? "list" : null;
    this.error = null;
    if (back) this.input.search.focus();
    else this.owner.keys?.focus();
    cx.notify();
  }

  // ── Changing ──
  // key: the engine shown as busy. One command at a time: they all write the same file.
  run(cx, key, label, args, { timeout, done, failed, work = () => agentsCommand(args, timeout) } = {}) {
    if (this.busy) return;
    const busy = this.busy = { key, label };
    this.error = this.removing = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const answer = await work();
        await done?.(answer, cx);
      } catch (e) {
        this.error = { key: this.busy.key, text: message(e), code: e.code, silent: e.silent }; // the agent now on screen
        if (this.busy === busy) await failed?.(cx, busy);
      }
      await this.read();
      await this.owner.agentsChanged(cx);
      this.busy = null;
      cx.notify();
    });
  }
  // The agent's own sign-in, in a tab of its own. It ends once the agent is ready and Settings shows it at the next opening.
  signIn(cx, key, name) {
    herdr("tab.new", { name: `Sign in to ${name}`, folder: this.owner.folder(),
      argv: ["env", `HERDR_APP_HOME=${appHome()}`, "python3", `${appHome()}/mods/director/bin/director-acp`, "sign-in", key.slice(4)] });
    const { overlay } = props() || {};
    if (overlay) closeOverlay(overlay);
    cx.notify();
  }
  check(cx, key) { this.run(cx, key, "check", ["check", key.slice(4)], { timeout: FIRST_START_MS }); }
  // Adding ends with the first start: it is what says which models the agent has and whether it needs a sign-in.
  // The page of an agent of the registry stays, from the install to the last button. A custom one goes on to its settings.
  add(cx, key, args, plan) {
    const custom = key === "custom", install = Boolean(plan?.items.length);
    if (this.busy) return;
    if (install) going = { id: plan.id, hash: plan.hash, items: plan.items };
    const all = install ? [...args, "--install", plan.hash] : args;
    this.run(cx, key, install ? "install" : "add", all, { timeout: FIRST_START_MS, ...install && { work: () => installCommand(all) },
      failed: async (cx, busy) => {
        if (install) going = null;
        if (busy.stopping) this.error.stopped = true;
        else if (install && this.error.silent) this.error.text = "The install was ended before it was done.";
        // What is left to install, unless the page of another agent is open by now.
        if (this.needs?.id === key.slice(4) && !args.includes("--local")) await this.plan(cx, key.slice(4));
      },
      done: async (answer, cx) => {
        let engine = key;
        going = null;
        try { const row = JSON.parse(answer); engine = row.engine || (row.id ? "acp:" + row.id : key); } catch {}
        this.busy = { key: engine, label: "check" };
        await this.read();
        await this.owner.agentsChanged(cx, custom ? engine : undefined);
        if (custom) this.view = null;
        cx.notify();
        await agentsCommand(["check", engine.slice(4)], FIRST_START_MS);
      } });
    if (install) this.follow(cx, Object.assign(this.busy, { items: plan.items }));
  }
  // What adding an agent would install. Asked when its page opens, and again after a failure: the finished parts stay.
  async plan(cx, id) {
    const turn = this.planTurn = (this.planTurn || 0) + 1, old = this.needs?.id === id && this.needs, before = old ? old.count : 0;
    this.needs = { id, items: old ? old.items : [], loading: true, count: before };
    cx.notify();
    let found;
    try {
      const answer = JSON.parse(await agentsCommand(["plan", id], PLAN_MS));
      found = { ...answer, id, items: (Array.isArray(answer.items) ? answer.items : []).filter(item => item?.name) };
    } catch (e) { found = { items: [], error: message(e) }; }
    if (turn !== this.planTurn) return;
    this.needs = { ...found, id, count: Math.max(before || 0, found.items.length) }; // count: how many parts the first plan had
    cx.notify();
  }
  follow(cx, busy) {
    cx.spawn(async cx => {
      while (this.busy === busy) {
        try { busy.now = JSON.parse(await agentsCommand(["runtimes"])).installing || busy.now; } catch {} // the install itself says what fails
        cx.notify();
        await cx.sleep(FOLLOW_MS);
      }
    });
  }
  // Asked again until the install ends: between two parts there is nothing to stop.
  stop(cx) {
    const { busy } = this;
    if (busy?.label !== "install" || busy.stopping) return;
    busy.stopping = true;
    cx.notify();
    cx.spawn(async cx => {
      while (this.busy === busy) {
        try { await agentsCommand(["runtimes", "--stop"]); } catch {}
        await cx.sleep(FOLLOW_MS);
      }
    });
  }
  // An install that an earlier Settings started. The same command waits for it, then uses what it installed.
  async takeUp(cx) {
    if (!going || this.busy) return;
    const mine = going, now = await agentsCommand(["runtimes"]).then(answer => JSON.parse(answer).installing, () => null);
    if (this.busy || going !== mine) return;
    if (now && !this.added("acp:" + mine.id)) this.add(cx, "acp:" + mine.id, ["add", mine.id], mine);
    else going = null;
  }
  // Settings saves one change at a time: this one waits for those on their way.
  // model: the one just chosen on this page, if any.
  useHere(cx, key, model) {
    const { owner } = this;
    this.run(cx, key, "use", null, { work: async () => {
      if (owner.settingEdits?.length) await owner.settingsSaved;
      const { dev } = owner.draftBase;
      await owner.saveRoles({ dev: { ...dev, engines: [...new Set([...owner.draft.dev.engines, key])],
        ...model && { agents: { ...dev.agents, [key]: { ...dev.agents?.[key], model } } } } });
    } });
  }
  pick(row, cx) {
    if (!row || row.title) return;
    if (row.added) { this.view = null; this.owner.showAgent("acp:" + row.id, cx); }
    else this.show(cx, row.id);
    cx.notify();
  }
  show(cx, id) {
    const same = this.busy?.key === "acp:" + id, about = this.known(id);
    Object.assign(this, { view: "confirm", picked: id, missed: false }, same ? {} : { local: false, needs: null, error: this.error?.key === "acp:" + id ? this.error : null });
    if (!same && about?.available && !about.native) cx.spawn(cx => this.plan(cx, id));
    this.owner.keys?.focus(); // the search field is gone
    cx.notify();
  }
  addCustom(cx) {
    const name = this.input.name.value().trim(), words = splitCommand(this.input.command.value().trim());
    const wrong = !name ? "Give this agent a name." : !words ? "A quote is not closed in the command." : !words.length ? "Type the command that starts the agent." : "";
    if (wrong) { this.error = { key: "custom", text: wrong }; cx.notify(); return; }
    this.add(cx, "custom", ["add", "--custom", name, "--", ...words]);
  }

  // ── Drawing ──
  note(t, words, color = t.muted, step = "small") { return text(t, words, step, color).min_w(0).whitespace_normal(); }
  // Something to know or to do, before the rest of the page. Only its title takes the color.
  strip(t, color, title, words, actions = []) {
    return line(12).flex_none().w_full().px(12).py(10).rounded(radius.card).bg(t.tile).role("status")
      .child(v_flex().flex_1().min_w(0).gap(2).when(title, el => el.child(this.note(t, title, color, "control").font_medium()))
        .when(words, el => el.child(this.note(t, words, title ? t.secondary : color))))
      .children(actions);
  }
  working(t, words) {
    return line().flex_none().child(statusIcon(t, "working", { label: "Working" })).child(this.note(t, words, t.secondary, "control").flex_1());
  }
  commandBox(t, words) {
    return data(t, words, 12).id("agents-command").w_full().min_w(0).max_h(120).overflow_y_scroll().whitespace_normal().p(8)
      .rounded(radius.action).bg(t.backdrop).border_1().border_color(t.divider).text_color(t.text);
  }
  links(t, row, id) {
    return [["Website", row?.website], ["Source code", row?.repository]].filter(([, url]) => host(url))
      .map(([label, url], i) => smallButton(t, this, `${id}-link-${i}`, label, (_e, cx) => cx.open_url(url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: url }));
  }

  // The pages that replace the list of agents while one is being added.
  render(t, cx) {
    const pad = this.owner.pageNarrow ? 16 : 32, list = this.view === "list";
    const title = { list: "Add an agent", confirm: this.known(this.picked)?.name || "Add an agent", custom: "Custom agent", local: "Local model" }[this.view];
    const head = v_flex().w_full().gap(12)
      .child(line(0).child(smallButton(t, this, "agents-back", list ? "Agents" : "All agents", this.held() ? null : (_e, cx) => this.leave(cx), "ghost",
        uiIcon(t, "back", buttonSize.smallIcon), { tip: "Back (Esc)" }).ml(-8)))
      .child(line(12).w_full().child(text(t, title, "title", t.text).font_semibold().flex_1().min_w(0).truncate())
        .when(list, el => el.child(this.freshness(t))).when(this.view === "local", el => el.child(badge(t, "Experimental"))))
      .child(this.note(t, "You add it once, for every project. Then each project chooses to use it or not.", t.muted, "control").mt(-8));
    const page = (el, ...children) => el.w_full().max_w(COLUMN + 2 * pad).px(pad).pt(24).children(children);
    const root = v_flex().id("agents-page").flex_1().min_h(0).min_w(0).items_center()
      .on_key_down((e, cx) => {
        if (e.key === "escape" && !this.held()) { cx.stop_propagation(); this.leave(cx); return; }
        const step = this.view === "list" && { down: 1, up: -1 }[e.key];
        if (!step) return;
        cx.stop_propagation();
        let at = this.at + step;
        while (this.rows[at]?.title) at += step;
        if (this.rows[at]) { this.at = at; this.scroll.scroll_to_item(at, "center"); cx.notify(); }
      });
    if (list) root.child(page(v_flex().flex_1().min_h(0).gap(16), head, this.browse(t)));
    else {
      const { body, foot } = this.view === "confirm" ? this.confirm(t) : this.view === "local" ? this.localModel.render(t) : { body: this.custom(t) };
      root.child(v_flex().id("agents-form").w_full().flex_1().min_h(0).overflow_y_scrollbar().items_center().child(page(v_flex().flex_none().pb(32).gap(20), head, ...body)));
      // What goes on, what failed and the button stay on screen, however long the page is.
      if (foot) root.child(v_flex().id("agents-foot").w_full().flex_none().items_center().border_t_1().border_color(t.divider)
        .child(v_flex().w_full().max_w(COLUMN + 2 * pad).px(pad).py(16).gap(12).children(foot)));
    }
    syncControls(this, cx);
    return root;
  }
  freshness(t) {
    const { registry } = this.list || {}, busy = Boolean(this.reading), at = ago(registry?.fetched_at);
    return line(4).flex_none().when(!busy && at, el => el.child(this.note(t, `Updated ${at}`)))
      .child(smallButton(t, this, "agents-refresh", busy ? "Updating the list" : "Refresh", (_e, cx) => this.refresh(cx), "ghost", null, { loading: busy, tip: "Update the list now" }));
  }
  browse(t) {
    const { list, rows } = this, query = this.input.search.value().trim(), problem = this.failed || list?.registry.error;
    const custom = button(t, this, "agents-custom", "Use a custom command", (_e, cx) => {
      this.view = "custom";
      this.error = null;
      this.input.name.focus();
      cx.notify();
    }, "ghost").ml(-12);
    const again = () => smallButton(t, this, "agents-again", "Try again", this.reading ? null : (_e, cx) => this.refresh(cx));
    const page = v_flex().w_full().flex_1().min_h(0).gap(12).child(v_flex().flex_none().gap(6)
      .child(input(t, this, "agents-search", { label: "Search agents", icon: "search" }))
      .when(!query || "local model llama ollama".includes(query.toLowerCase()), el => el.child(this.localRow(t)))
      .child(this.note(t, "From the public ACP registry, and a few that Director adds. Nothing is installed until you add an agent."))
      .when(problem && list?.agents.length, el => el.child(this.strip(t, t.attention, "",
        `Showing the list${list.registry.fetched_at ? ` from ${ago(list.registry.fetched_at)}` : " last read"}. ${problem}`, [again()]))));
    if (!list?.agents.length) page.child(v_flex().flex_1().items_center().justify_center().child(problem && !this.reading
      ? emptyState(t, { title: "The list of agents cannot be loaded", text: problem, action: again() })
      : this.working(t, "Loading the list of agents…").w(240)));
    else if (!rows.length) page.child(v_flex().flex_1().justify_center().child(emptyState(t, { icon: "search", title: `No agent matches “${query}”`, text: "Try another word, or use a custom command." })));
    else page.child(v_flex().id("agents-viewport").relative().flex_1().min_h(0).mx(-12).overflow_hidden()
      .on_size_change(({ height }, cx) => { if (height !== this.height) { this.height = height; cx.notify(); } })
      .child(v_virtual_list("agents-list", rows.length, rows.map(row => row.title ? HEADING : ROW), i => rows[i].id ? "a" + rows[i].id : "h" + rows[i].title,
        ({ start, end }) => rows.slice(start, end).map((about, i) => about.title ? this.heading(t, about) : this.row(t, about, start + i === this.at)))
        .w_full().h(Math.max(1, (this.height || 0) / (settings().zoom || 1))).flex_none().track_scroll(this.scroll)
        .on_item_click((key, cx) => { if (key[0] === "a") this.pick(rows.find(row => row.id === key.slice(1)), cx); }))
      .child(Scrollbar.vertical("agents-list").absolute().inset_0()));
    return page.child(line().flex_none().h(52).border_t_1().border_color(t.divider)
      .child(custom).child(div().flex_1())
      .when(list?.agents.length, el => el.child(this.note(t, `${rows.filter(row => !row.title).length} of ${list.agents.length}`))));
  }
  // Not an agent of the registry: it has a row of its own, above them.
  localRow(t) {
    return row(t, this, "agents-local", { height: ROW, label: "Local model", onOpen: (_e, cx) => this.showLocal(cx) }).my(4).rounded(radius.card).bg(t.tile)
      .child(engineIcon(t, LOCAL, 20)).child(rowTitle(t, "Local model", t.text).flex_none())
      .child(rowText(t, "Runs on this computer. No plan, no key.", t.muted).flex_1().min_w(0)).child(rowText(t, this.localModel.word(), t.secondary).flex_none());
  }
  showLocal(cx) {
    if (!this.added(LOCAL) || this.localModel.now?.setup) return this.localModel.open(cx, Boolean(this.added(LOCAL)));
    this.view = null;
    this.owner.showAgent(LOCAL, cx);
  }
  heading(t, { title }) { return line(0).h(HEADING).w_full().px(12).pb(4).items_end().child(this.note(t, title)); }
  // Rows of a lazy list take no handler. The list reports the click, the search field keeps the keyboard.
  row(t, about, on) {
    const off = !about.available && !about.added && !about.native && !about.get;
    return row(t, this, "agents-row-" + about.id, { active: on, ring: false, height: ROW })
      .child(engineIcon(t, "acp:" + about.id, 20).when(off, el => el.opacity(0.6)))
      .child(rowTitle(t, about.name || about.id, off ? t.secondary : t.text).flex_none().max_w("45%"))
      .child(rowText(t, off ? about.reason || "Not available for this machine." : about.description || publisher(about) || "", off ? t.attention : t.muted).flex_1().min_w(0))
      .child(rowText(t, this.busy?.key === "acp:" + about.id && this.busy.label === "install" ? "Installing" : about.added ? "Added" : about.native ? "Built in" : about.get ? "Not installed" : about.version || "", about.added ? t.secondary : t.muted).flex_none());
  }

  fact(t, label, value) {
    return line(16).w_full().items_start().child(this.note(t, label, t.muted, "control").w(88).flex_none())
      .child((typeof value === "string" ? this.note(t, value, t.text, "control") : value).flex_1().min_w(0));
  }
  confirm(t) {
    const about = this.known(this.picked);
    if (!about) return { body: [this.note(t, "This agent is no longer in the list.", t.secondary, "control")] };
    const by = publisher(about), found = about.launch === "local", local = this.local && about.local, name = about.name || about.id;
    const how = { binary: "A program, downloaded once per version", npx: "An npm package, installed once in Director’s folder", uvx: "A Python package, run with uvx" }[about.launch];
    const head = line(16).w_full().items_start().child(engineIcon(t, "acp:" + about.id, 40))
      .child(v_flex().flex_1().min_w(0).gap(4).child(this.note(t, about.description || name, t.text, "body")).child(data(t, about.version || "", 12).text_color(t.muted)));
    const facts = v_flex().w_full().gap(10)
      .child(this.fact(t, "Publisher", line(4).flex_wrap().child(this.note(t, by || "Not named", t.text, "control")).children(this.links(t, about, "agents-confirm"))))
      .when(about.license, el => el.child(this.fact(t, "License", about.license)))
      .when(about.outside, el => el.child(this.fact(t, "Listed by", "Director. It is not in the public registry.")));
    if (!about.native && about.available) facts.child(this.fact(t, "Account", "Its own. If it needs a sign-in or an API key, Director says so once it is added."));
    if (about.native) return { body: [head, facts, this.note(t, `Director already runs ${name} in its own terminal, with full support. There is nothing to add.`, t.text, "control")] };
    const key = "acp:" + about.id, busy = this.busy?.key === key ? this.busy : null, added = this.added(key);
    if (busy?.label === "check" || added && !this.lacks(added)) return { body: [head, this.status(t, key, name, {}), facts,
      ...busy?.label === "check" ? [] : [line(0).child(button(t, this, "agents-settings", "Model and other settings", (_e, cx) => { this.view = null; this.owner.showAgent(key, cx); cx.notify(); }, "ghost").ml(-12))]] };
    if (about.get) return { body: [head, facts, this.missing(t, about, name)] };
    if (!about.available) return { body: [head, facts, this.strip(t, t.attention, "Cannot run on this machine", about.reason || "")] };
    if (about.local && !found && !added) facts.child(this.fact(t, "Use", line(0).child(segmented(t, this, "agents-use", { label: "Use", value: local ? "local" : "registry", disabled: Boolean(busy),
      options: [{ value: "registry", label: `${about.outside ? "Its publisher’s" : "Registry"} version ${about.version}` }, { value: "local", label: "The copy on this machine" }],
      onChange: value => { this.local = value === "local"; this.error = null; } }))));
    const plan = !local && this.needs?.id === about.id ? this.needs : null, items = busy?.items || plan?.items || [];
    if (!about.local && how && !items.length && !plan?.loading) facts.child(this.fact(t, "Install", how));
    if (!local && about.launch === "binary") facts.child(this.fact(t, "Checksum", about.checksum ? "Published. Each download is checked against it." : "Not published. Director remembers the first one it sees for a version."));
    const body = [head, ...this.first(t, about), facts, ...items.length ? [this.parts(t, items, busy)] : [],
      v_flex().w_full().gap(6).child(this.note(t, "Director will run")).child(this.commandBox(t, local ? about.local : about.command || ""))];
    if (busy?.label === "install") return { body, foot: [this.progress(t, name, busy)] };
    const rights = this.note(t, local || found ? `Adding ${name} runs this program with your rights on this machine. It follows its own updates.`
      : `Adding ${name} runs code published by ${by || "someone the registry does not name"}, with your rights on this machine, now and at each update.`, t.attention);
    return { body, foot: this.last(t, about, name, local, plan, busy, added, rights) };
  }
  // What must be there first and that Director does not install, such as a program of the agent that must already run.
  first(t, about) {
    return about?.requires ? [this.strip(t, t.attention, "", about.requires, host(about.website)
      ? [smallButton(t, this, "agents-first", "Open its page", (_e, cx) => cx.open_url(about.website), "secondary", null, { tip: about.website })] : [])] : [];
  }
  // An agent that only its own installer can put here: the user does it, then Director finds it.
  missing(t, about, name) {
    return this.strip(t, t.attention, this.missed ? `${name} is still not found` : `Install ${name} first`,
      this.missed ? "Finish its install, then look again." : "Director cannot install it for you. Its website says how. Then come back here and look again.",
      [smallButton(t, this, "agents-get", "Open its website", (_e, cx) => cx.open_url(about.get), this.missed ? "secondary" : "primary", null, { tip: about.get }),
        smallButton(t, this, "agents-look", "Look again", this.reading ? null : (_e, cx) => this.lookAgain(cx, about.id), this.missed ? "primary" : "secondary", null, { loading: Boolean(this.reading) })]);
  }
  lookAgain(cx, id) {
    cx.spawn(async cx => {
      const reading = this.read();
      cx.notify();
      await reading;
      if (this.view === "confirm" && this.picked === id) {
        if (this.known(id)?.available) this.show(cx, id);
        else this.missed = true;
      }
      cx.notify();
    });
  }
  // The end of the page: what went wrong, if anything, and the one button that goes on.
  last(t, about, name, local, plan, busy, added, rights) {
    const key = "acp:" + about.id, error = this.error?.key === key && this.error, other = this.busy && !busy;
    const again = label => button(t, this, "agents-plan", label, this.busy ? null : (_e, cx) => { this.error = null; cx.spawn(cx => this.plan(cx, about.id)); }, "primary");
    const go = label => button(t, this, "agents-add", label, this.busy || !local && (!plan || plan.loading) ? null
      : (_e, cx) => this.add(cx, key, ["add", about.id, ...local ? ["--local"] : []], plan), "primary");
    if (busy) return [rights, this.actions(t, go("Adding…"), true)];
    if (!local && (!plan || plan.loading)) return [rights, this.working(t, "Looking at what it needs…"), this.actions(t, go(`Add ${name}`))];
    if (plan?.error) return [this.strip(t, t.danger, "Director cannot tell what it needs", plan.error), this.actions(t, again("Try again"))];
    if (plan?.items.length && plan.free != null && room(plan) > plan.free)
      return [this.strip(t, t.danger, "There is not enough space on this disk", `It needs ${megabytes(room(plan))}, ${megabytes(plan.free)} are free. Make some room, then check again.`), this.actions(t, again("Check again"))];
    const some = plan && plan.items.length < plan.count, install = plan?.items.length; // some parts are done
    const label = error && error.code !== 4 && !error.stopped ? some ? "Continue" : "Try again" : install ? added ? "Install" : `Install and add ${name}` : `Add ${name}`;
    const kept = some ? " The parts already installed stay." : "";
    return [...error ? [error.stopped ? this.strip(t, t.text, "", `Stopped. Nothing was added.${kept}`)
      : this.strip(t, t.danger, `${name} was not added`, error.text + kept).role("alert")] : [],
      ...other ? [this.note(t, "Director is busy with another agent. You can add this one after it.", t.secondary, "control")] : [],
      rights, this.actions(t, go(label))];
  }
  // An added agent that waits for something Director can install.
  lacks(row) { return row.state === "missing" && row.needs?.length > 0; }
  parts(t, items, busy) {
    const at = busy ? busy.at ?? Math.max(0, items.findIndex(item => item.name === busy.now?.name)) : -1, sum = key => items.reduce((all, item) => all + (item[key] || 0), 0);
    const unknown = items.some(item => !item.download && !item.disk), total = costs({ download: sum("download"), disk: sum("disk") });
    const box = v_flex().w_full().px(12).rounded(radius.card).bg(t.tile).children(items.map((item, i) => line(12).w_full().items_start().py(10)
      .when(i > 0, el => el.border_t_1().border_color(t.divider))
      .child(v_flex().flex_1().min_w(0).gap(2).child(this.note(t, `${item.title || item.name} ${item.version || ""}`.trim(), t.text, "control").font_medium())
        .child(this.note(t, `From ${item.source || host(item.url)}${item.also ? `, with ${item.also.name} ${item.also.version}` : ""}. ${item.about ?? (ONLY_HERE[item.name] || "")}`.trim()).id("agents-from-" + item.name).when(item.url, el => el.tooltip(item.url))))
      .child(this.note(t, busy && i < at ? "Installed" : busy && i === at ? "Installing" : costs(item) || "Size not known yet", busy && i === at ? t.text : t.secondary).flex_none().max_w("50%"))));
    return v_flex().w_full().gap(6).child(text(t, "What will be installed", "control", t.text).font_medium()).child(box)
      .child(this.note(t, `${total ? `About ${total}${unknown ? ", plus the agent" : ""}. ` : ""}The install goes in Director’s own folder and changes nothing else.`));
  }
  progress(t, name, { items, now, stopping }) {
    const at = items.findIndex(item => item.name === now?.name), size = now?.total ? ` · ${sizeSoFar(now)}` : "";
    const words = stopping ? "Stopping…" : at < 0 ? "Getting ready…" : `${at + 1} of ${items.length} · ${now.title || items[at].title}${size}`;
    return v_flex().w_full().gap(10).child(line(12).w_full().child(this.working(t, words).flex_1().min_w(0))
      .child(button(t, this, "agents-stop", "Cancel", stopping ? null : (_e, cx) => this.stop(cx))))
      .when(now?.total, el => el.child(progressBar(t, Math.round(100 * (now.done || 0) / now.total))))
      .child(this.note(t, `You can leave this page: the install goes on. ${name} then starts once, to see what it offers.`));
  }
  actions(t, main, busy) {
    return line().flex_wrap().child(main).child(button(t, this, "agents-cancel", "Cancel", busy ? null : (_e, cx) => this.leave(cx), "ghost"));
  }
  custom(t) {
    const busy = this.busy?.label === "add";
    const field = (key, label, hint, mono) => v_flex().w_full().gap(6).child(text(t, label, "control", t.text).font_medium())
      .child(input(t, this, "agents-field-" + key, { label, mono, error: this.error?.key === "custom" })).when(hint, el => el.child(this.note(t, hint)));
    return [this.note(t, "Any program that speaks the Agent Client Protocol, for example a private agent.", t.secondary, "control"),
      field("name", "Name"), field("command", "Command", "Runs exactly as written, without a shell: use full paths and quotes, not ~, $ or |.", true),
      this.strip(t, t.attention, "", "Adding it runs this command with your rights on this machine. It follows its own updates."),
      ...(this.error ? [this.note(t, this.error.text, t.danger, "control").role("alert")] : []),
      this.actions(t, button(t, this, "agents-add-custom", busy ? "Adding…" : "Add agent", this.busy ? null : (_e, cx) => this.addCustom(cx), "primary"), busy)];
  }

  // ── One added agent, on its own page in Settings ──
  // state: from the engine row, so it shows before the list has been read.
  status(t, key, name, acp) {
    const row = { ...acp, ...this.added(key) }, { version, latest, state, problem } = row, options = row.options || {};
    const busy = this.busy?.key === key ? this.busy.label : "", id = key.slice(4);
    const act = (slug, label, click, variant, off) => smallButton(t, this, "agents-" + slug, label, this.busy || off ? null : (_e, cx) => click(cx), variant);
    const check = (label, variant) => act("check", label, cx => this.check(cx, key), variant);
    const apply = (verb, ...args) => cx => this.run(cx, key, verb, [verb, id, ...args], { timeout: FIRST_START_MS });
    if (busy === "check") return this.working(t, `Starting ${name} once to see what it offers. The first start can take a few minutes.`);
    if (busy === "install") return this.progress(t, name, this.busy);
    if (busy) return this.working(t, "Applying…");
    if (key === LOCAL) {
      const alert = this.localModel.alert(t);
      if (alert) return alert;
      if (state === "missing") return this.strip(t, t.attention, "No model is set up", problem || "", [act("local", "Set it up", cx => this.localModel.open(cx), "primary")]);
    }
    // A first start that failed says why instead of "not checked yet".
    const about = this.known(id), first = ["new", "failed"].includes(state) ? this.first(t, about) : [];
    if (state === "new" && this.error?.key === key) return v_flex().w_full().gap(8).child(this.strip(t, t.danger, "It did not start", this.error.text, [check("Check again")])).children(first);
    const ways = texts(options.sign_in).filter(m => m.id).map(m => m.name || m.id), allowed = this.owner.draft?.dev.engines;
    const meanwhile = version && version !== latest ? ` New devs run ${version} meanwhile.` : "";
    // hold names exactly what is shown and comes with the list: until then, nothing can be accepted unseen.
    const [color, title, words, actions] = {
      held: [t.attention, `Update ${latest || ""} needs your review`, `${problem || "Its publisher or download changed."}${meanwhile}`, [act("accept", "Accept update", apply("accept", "--hold", row.hold), "primary", !row.hold)]],
      failed: [t.danger, meanwhile ? `Update ${latest} failed` : "It did not start", `${problem || ""}${meanwhile}`.trim(), [act("retry", "Retry", apply("retry"))]],
      sign_in: [t.attention, "Sign-in needed", problem || (ways.length ? `It uses your own account or API key. Sign in opens a terminal with what it offers: ${ways.join(", ")}.`
        : "It uses your own account or API key, and offers no sign-in from here. Sign in with its own command in a terminal, then check again."),
      [...ways.length ? [act("sign-in", "Sign in", cx => this.signIn(cx, key, name), "primary")] : [], check("Check again")]],
      missing: this.lacks(row) ? [t.attention, "Something must be installed first", problem || "Director can do it for you.", [act("needs", "See what", cx => this.show(cx, id), "primary")]]
        : about?.get ? [t.danger, "Not on this computer", problem || "", [act("get", "Open its website", cx => cx.open_url(about.get)), check("Look again")]]
        : [t.danger, "Cannot run on this machine", problem || "", [check("Check again")]],
      new: [t.text, "Not checked yet", "A check starts it once, without a task, to see its models and whether it needs sign-in.", [check("Check now", "primary")]],
    }[state] || [];
    // The agent's own settings have the Allowed switch below: the button is for the page that adds it.
    const off = allowed && !allowed.includes(key), unused = !title && off && ["confirm", "local"].includes(this.view);
    const told = this.error?.key === key && this.error.text.replace(/\.$/, "").toLowerCase(); // the box above may already say it
    const error = told && !(title && words.toLowerCase().includes(told)) && this.strip(t, t.danger, "", this.error.text);
    const box = title ? this.strip(t, color, title, words, actions)
      : unused ? this.useBox(t, key, name, options, act)
      : line().w_full().child(div().size(6).flex_none().rounded_full().bg(t.working))
        .child(this.note(t, `Ready${options.checked_at ? ` · checked ${ago(options.checked_at)}` : ""}${off ? `. ${asksModel(options, this.owner.draft.dev.agents?.[key]?.model) ? "Choose its model, then turn" : "Turn"} on Allowed to use it in this project.` : allowed ? " · used in this project" : ""}`, t.secondary, "control").flex_1()).child(check("Check again", "ghost").mr(-8));
    return v_flex().w_full().gap(8).child(box).children(first).when(error, el => el.child(error));
  }
  // The last step of an added agent: its model when it offers several, then this project.
  useBox(t, key, name, options, act) {
    const models = texts(options.models), saved = this.owner.draft.dev.agents?.[key]?.model, asks = asksModel(options, saved);
    const model = asks ? this.model?.key === key ? this.model.id : "" : saved || models[0]?.id;
    const use = act("use", "Use in this project", cx => this.useHere(cx, key, asks ? model : ""), "primary", asks && !model), sent = hostedModel(key, model);
    const box = asks ? v_flex().w_full().px(12).py(12).gap(12).rounded(radius.card).bg(t.tile).role("status")
      .child(v_flex().gap(2).child(this.note(t, "Choose its model", t.text, "control").font_medium()).child(this.note(t, `The devs of this project on ${name} use it. You can change it later.`)))
      .child(line(8).flex_wrap().child(select(t, this, "agents-model", { label: "Model", value: model, placeholder: "Choose a model", width: 280, disabled: Boolean(this.busy),
        items: models.map(m => ({ id: m.id, label: m.name || m.id, keywords: m.id, tip: m.id })), onPick: ({ id }, cx) => { this.model = { key, id }; cx.notify(); } })).child(use))
      : this.strip(t, t.working, "Ready", `The lead can start devs on ${name} once you use it in this project.`, [use]);
    return sent ? v_flex().w_full().gap(8).child(box).child(this.note(t, sent, t.attention)) : box;
  }
  // A basic engine's own page: what it depends on, and the ACP agent of the same product when there is one.
  basic(t, key, name) {
    const twins = this.twins(key), added = twins.find(row => row.added), unknown = !this.list?.agents.length;
    const limits = `Basic support needs ${name} to tell Herdr what it is doing. If its version never does, it cannot take a ticket.`;
    const go = (label, click) => [smallButton(t, this, "agents-twin", label, (_e, cx) => click(cx))];
    if (added) return this.strip(t, t.text, `Use ${added.name} over ACP instead`, `You already added it. It always shows its state and can offer models. ${limits}`,
      go("Open it", cx => this.owner.showAgent("acp:" + added.id, cx)));
    if (twins.length) return this.strip(t, t.text, "Better over ACP", `Director can add ${twins.map(row => row.name).join(" and ")}, which always shows its state and can offer models. ${limits}`,
      go("See it", cx => twins.length === 1 ? this.pick(twins[0], cx) : this.open(cx, key)));
    return this.strip(t, t.text, "", limits + (unknown ? " The ACP registry may have a better one." : ""), unknown ? go("Look for it", cx => this.open(cx, key)) : []);
  }
  // What belongs to the agent itself, whatever the project.
  about(t, key, name, acp, narrow, isDefault) {
    const row = this.added(key), id = key.slice(4), known = this.known(id), busy = Boolean(this.busy), { version, latest } = { ...acp, ...row };
    const box = v_flex().w_full().child(text(t, "In every project", "section", t.text).font_semibold().pb(4));
    if (!row) return box.child(this.failed ? this.note(t, this.failed, t.danger) : this.note(t, "Loading…"));
    const set = (...args) => cx => this.run(cx, key, "set", ["set", id, ...args]), local = key === LOCAL, waits = dateTime(row.waits_until);
    const source = { local: "Your copy on this machine", custom: "Your command" }[row.source] || (known?.outside ? "From its publisher" : "From the registry");
    const rows = [...local ? this.localModel.rows(t, narrow) : [], settingRow(t, { label: local ? "Version of its agent" : "Version", narrow,
      hint: waits ? `${latest} is out. Director waits a day before it uses a new version: until ${waits}.` : `${source}${latest && version && latest !== version ? ` · ${latest} available` : ""}`,
      control: line(12).child(version ? data(t, version, 12).text_color(t.text) : this.note(t, "Known after the first check"))
        .when(waits, el => el.child(button(t, this, "agents-now", "Update now", busy ? null : (_e, cx) => this.run(cx, key, "retry", ["retry", id], { timeout: FIRST_START_MS })))) })];
    if (row.source === "registry") rows.push(settingRow(t, { label: "Update automatically", narrow,
      hint: row.follow !== false ? "New devs use a new version a day after Director first sees it. Running devs keep theirs." : `Stays on ${version || "the last version that worked"}.`,
      control: toggle(t, "agents-follow", "Update automatically", row.follow !== false, (value, cx) => set("--follow", value ? "yes" : "no")(cx), busy, true) }));
    if (known?.launch !== "local" && !known?.get && (known?.local || row.source === "local")) rows.push(settingRow(t, { label: "Use", narrow, control: segmented(t, this, "agents-source", { label: "Use", value: row.source, disabled: busy,
      options: [{ value: "registry", label: known?.outside ? "Its publisher’s version" : "Registry version" }, { value: "local", label: "The copy on this machine" }], onChange: (value, cx) => set("--source", value)(cx) }) }));
    const command = row.source === "local" ? known?.local : row.command || known?.command;
    const next = row.source === "registry" && row.latest && row.latest !== row.version; // the registry's command is the next one
    if (command && !local) rows.push(v_flex().w_full().gap(8).py(12).child(text(t, next ? "The update runs" : "Runs", "control", t.text).font_medium()).child(this.commandBox(t, command)));
    const links = this.links(t, known, "agents-about");
    if (links.length) rows.push(settingRow(t, { label: "Publisher", hint: publisher(known) || "Not named", narrow, control: line(4).children(links) }));
    const used = local && this.localModel.users(), freed = local ? this.localModel.freed() : "";
    if (this.removing === key && used) rows.push(settingRow(t, { label: used, hint: "Stop the dev first, then remove the model.", narrow,
      control: button(t, this, "agents-remove-no", "OK", (_e, cx) => { this.removing = null; cx.notify(); }) }));
    else if (this.removing === key) rows.push(settingRow(t, { label: `Remove ${name} from every project?`, hint: `Its downloads are deleted. ${freed ? freed + " " : ""}Teammates set to it will need another agent.`, narrow,
      control: line(8).child(button(t, this, "agents-remove-no", "Keep", (_e, cx) => { this.removing = null; cx.notify(); }, "ghost"))
        .child(button(t, this, "agents-remove-yes", "Remove", busy ? null : (_e, cx) => this.run(cx, key, "rm", null, { work: async () => {
          if (local) await this.localModel.remove(); // refused while a dev uses it: then nothing changes
          await agentsCommand(["rm", id]);
        } }), "danger-solid")) }));
    else rows.push(settingRow(t, { label: "Remove", hint: isDefault ? "Choose another default agent first." : `Takes ${name} out of Director, in every project.${freed ? " " + freed : ""}`, narrow,
      control: button(t, this, "agents-remove", "Remove", busy || isDefault ? null : (_e, cx) => { this.removing = key; cx.notify(); }, "danger") }));
    return box.child(settingGroup(t, null, rows));
  }
}
