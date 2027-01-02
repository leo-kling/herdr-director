/*
 * The A2A page: who may reach the lead from Discord, Slack or Telegram, what waits for an answer, and what was said. The list, a connection
 * with its mode, channels, people and activity, a conversation, and the form of a bot. Everything goes
 * through director-a2a, which checks the rights and owns the private file. A choice applies at once, without Save. A token only passes
 * through here. See CONTRACT.md, "A2A". Keep one A2aPart per bar. Call poll(cx) every 500 ms while the page shows (it reads one file every
 * 2 s and runs the command only when it changed), render(t, cx) and close().
 */
import { div, image } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import { exec, settings, watchFolder } from "herdr";
import { buttonSize, radius, size } from "./director.js";
import { boxRows, button, checkbox, createInput, crumbs, emptyState, groupHeader, iconButton, initControls, input, line, modeIcon, modeInk, pressable, releaseControls, removeInput, scrollPage, segmented, select, settingRow, settingRows, showToast, smallButton, statusIcon, syncControls, text, textarea, toggle, uiIcon } from "./components.js";
import { pageFrame, viewHeader } from "./shell.js";
import { CHANGED, FILTERS, GUIDE, IMAGES, MODES, PIN_TEXT, SERVICES, a2aCommand, a2aMessage, activityOf, aloneWords, anyoneWords, askersOf, attachOf, changed, channelName, heldWords, imagesWords, lastMessage, liveOf, mayNotify, mayPost, mayReact, measures, modeOf, modeWords, named, names, nextOf, filesFolder, quietChoices, readA2a, readLive, readLog, reasonOf, requestsOf, rightsLine, rulesWait, rulesWords, safeUrl, service, setupTicket, sharedWords, standingOf, tryWords, waitingItems, whole, wordsOf } from "./a2a-model.js";
import { leaveReply, messageExcerpt, replyBox, replyBusy, replyTexts, talkRows } from "./a2a-talk.js";
import { saveArgs, ticketCommand, ticketQueue } from "./ticket-model.js";
import { ago, dateTime } from "./terms.js";

const POLL_MS = 2000, CHECK_MS = 60000, NARROW = 600, FOUND = 8, ROWS = 12, CONTROL = 280; // ROWS: of the activity at first, then as many more each time
const FIELDS = ["name", "token", "env"]; // of the form
const NUMBERS = { messages_hour: [1, 200], replies_hour: [1, 200], every: [5, 300], requests_open: [1, 20] };
const WORDS = 4000; // the longest instructions
const rows = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item === "object");
const LISTEN = [{ value: "mentions", label: "Mentions of the bot" }, { value: "all", label: "Every message" }];
const TEAMS = [{ id: "own", label: "Your team replies" }, { id: "shared", label: "The first free team replies" }];
const PEOPLE = [{ value: "listed", label: "People I choose" }, { value: "anyone", label: "Anyone there" }];
const PLACES = [{ value: "env_file", label: "In .env" }, { value: "private", label: "In Director" }];
const BOT_ASKS = "This is a bot. Whoever controls it could then ask for changes to your project.";
// What the user does at the service or with the token, and the two choices without which nobody reaches the lead: a card says it, with its button.
const HELPED = ["no_token", "token_refused", "not_invited", "intent_off", "scopes_missing", "privacy_on", "webhook_set", "channel_closed", "threads_off", "no_channel", "nobody"];
const BROKEN = ["no_token", "token_refused", "unreachable", "channel_closed"], HERE = { no_channel: ["channels", "Add a channel"], nobody: ["people", "Add someone"] };
// An icon of a standing or of a line of the log. The shapes of a trouble are statuses.
// How many rows these parts are in what scrolls.
const rowsOf = parts => parts.flat(3).filter(Boolean).length;
const markOf = (t, icon, color, size = 14) => ["error", "warning"].includes(icon) ? statusIcon(t, icon, { size }) : uiIcon(t, icon, size, t[color]);

export class A2aPart {
  // owner: the Herdr view this page is drawn in. root: the main checkout. openTicket(id, cx).
  constructor(root, owner, { openTicket } = {}) {
    Object.assign(this, { root, owner, openTicket, view: "list", list: null, data: null, log: [], error: null, form: null, pick: null, openId: null, removing: false, talkId: null, filter: "all", query: "", most: ROWS,
      services: null, env: null, unfolded: new Set(), writing: 0, writes: 0, checking: new Set(), problems: new Map(), reports: new Map(), asked: null }); // reports: what the last check found, by connection
  }
  init(cx) {
    this.scroll = ScrollHandle.new();
    initControls(this, cx, [], true);
  }
  close() {
    this.closed = true;
    if (!this.directorFocus) return;
    this.clearToken();
    this.watching?.cancel?.();
    releaseControls(this);
    this.scroll.release();
    this.directorFocus = this.scroll = this.form = this.fields = this.pick = null;
  }
  act(item) {
    return { root: this.root, gone: () => Boolean(this.closed), done: cx => this.closed ? null : this.read(cx), held: heldWords(this.entry(item.connection), item.draft?.images.length),
      room: Math.max(160, Math.min(size.readMax, (this.width || 960) - 2 * this.edge) - 28), enlarge: (pictures, at, cx) => this.enlarge(pictures, at, cx), opened: cx => this.watch(cx),
      sent: (id, cx) => { if (!this.closed) showToast(this, cx, { text: `Sent to ${item.channel}`, ...(this.talkId !== id && { action: { label: "Open", run: cx => this.openTalk(id, cx) } }) }); } };
  }
  get edge() { return (this.width || 960) < NARROW ? 16 : 32; } // what a page leaves at each side
  // A project switch waits for this.
  get busy() { return Boolean(this.writing || this.asked?.sending || this.form?.saving || this.form && this.typed || replyBusy(this)); }
  get typed() { return FIELDS.some(key => this.field(key)?.value() !== this.form.start[key]); }
  get texts() { return this.directorFocus ? [...this.form && this.typed ? [[this.root + "\nnew", "changed"]] : [], ...replyTexts(this, this.root)] : []; }
  field(key) { return this.directorInputs?.get("a2a-" + key); }
  entry(id = this.openId) { return this.list?.find(row => row.id === id); }
  get talk() { return this.data?.items.get(this.talkId) ?? null; }
  // Wake on events is off: Director reads no message then, whatever this page says.
  get asleep() { const { owner } = this; return Boolean(owner.ready && !owner.settingsError && owner.roles?.().lead.watch === false); }

  pageKeys() { return { escape: cx => this.escape(cx), ...(this.form && { "mod-enter": cx => this.submit(cx) }) }; }
  pageCommands() {
    return this.list && this.view === "list" ? SERVICES.map(({ id, label }) => ({ id: "a2a-add-" + id, label: `Connect ${label}`, icon: id, section: "A2A", keywords: "bot add connection", run: cx => this.startForm(id, cx) })) : [];
  }
  escape(cx) {
    if (this.shown) return this.reduce(cx);
    if (leaveReply(this, this.owner.keys)) return;
    if (this.form?.saving) return;
    if (this.form && this.typed && !this.form.hold) { this.form.hold = true; cx.notify(); return; }
    if (this.pick) return this.endPick(cx);
    if (this.giving || this.forgetting || this.removing) { this.giving = null; this.forgetting = this.removing = false; cx.notify(); return; }
    if (this.view === "list") return false;
    this.back(cx);
  }
  back(cx) {
    if (this.form?.id) return this.openOne(this.form.id, cx);
    if (this.view === "talk" && this.entry()) { this.openOne(this.openId, cx, true); return; }
    this.leaveFields(cx, () => this.show("list", cx));
  }
  // Wait for the save on blur. A conflict keeps the field and the user's words on screen.
  leaveFields(cx, leave) {
    const fields = this.fields;
    if (!fields?.some(f => f.dirty() || f.pending)) return leave();
    for (const f of fields) f.save(null, cx);
    cx.spawn(async () => {
      await this.queue;
      if (!this.closed && this.fields === fields && !fields.some(f => f.dirty() || f.pending)) leave();
    });
  }
  // A page starts at its top, with nothing left from the one before.
  show(view, cx, id = null) {
    this.fields = null;
    this.clearToken();
    for (const key of [...FIELDS, "pick", "search", "instructions", ...Object.keys(NUMBERS)]) removeInput(this, "a2a-" + key);
    Object.assign(this, { view, openId: id, talkId: null, shown: null, form: null, pick: null, giving: null, askBot: null, removing: false, forgetting: false, adding: false, more: false, wrong: null, asked: this.asked?.sending ? this.asked : null });
    this.scroll?.scroll_to_item(0);
    this.owner.keys?.focus();
    cx.notify();
  }
  // One picture alone, as large as the window or at its own size. The page behind keeps its place and what was typed.
  enlarge(pictures, at, cx) {
    this.shown = { pictures, at, full: false };
    this.owner.keys?.focus();
    cx.notify();
  }
  reduce(cx) { this.shown = null; this.owner.keys?.focus(); cx.notify(); }
  clearToken() { this.field("token")?.set_value(""); }

  // ── Reading ──
  poll(cx) {
    if (!this.directorFocus) this.init(cx);
    const now = Date.now(), minute = Math.floor(now / 60000);
    if (this.minute !== minute) { this.minute = minute; if (this.list) cx.notify(); } // "5 min ago"
    if (this.reading || this.writing || (this.lastAt != null && now - this.lastAt < POLL_MS)) return;
    this.lastAt = now;
    this.reading = true;
    cx.spawn(async cx => {
      try { await this.read(cx); } finally { this.reading = false; }
    });
  }
  // Nothing was ever connected: there is no file, and no command to run.
  async read(cx, again = false) {
    const { writes } = this, found = await readA2a(this.root), live = await readLive(found);
    if (this.openId) { const log = await readLog(this.root); if (log !== this.log) { this.log = log; cx.notify(); } }
    if (!again && this.list && found === this.data && live === this.live) return;
    try {
      const some = found?.connections.length > 0;
      const out = some ? await a2aCommand(this.root, ["list"]) : null;
      if (writes !== this.writes) { this.lastAt = null; return; } // a choice made meanwhile is newer
      this.list = rows(out?.connections).map(whole);
      this.revision = out?.revision;
      if (this.entry()) for (const field of this.fields ?? []) field.refresh(this.entry());
      this.error = null;
    } catch (e) { this.error = a2aMessage(e); this.list ??= found ? null : []; }
    this.live = live;
    this.data = found; // the same file gives the same answer: wait for a change or Try again
    if (["one", "talk"].includes(this.view) && this.list && (this.view === "talk" ? !this.talk : !this.entry())) this.entry() ? this.openOne(this.openId, cx, true) : this.show("list", cx); // removed or forgotten elsewhere
    if (this.wanted && this.list) this.openWanted(cx);
    this.lookAtImages(cx);
    cx.notify();
  }
  /* The images of each draft that waits, once for each draft, then again when their folder changes: a file that goes away takes Send with it. */
  lookAtImages(cx, again = false) {
    const seen = this.a2aImages ??= new Map(), drafts = [...this.data?.items ?? []].filter(([, item]) => item.state === "draft" && item.draft?.images.length);
    for (const id of seen.keys()) if (!drafts.some(([other]) => other === id)) seen.delete(id);
    for (const [id, { draft }] of drafts) if (again || seen.get(id)?.revision !== draft.revision) this.lookAt(cx, id, draft.revision);
    if (this.shown?.pictures[0].path && !drafts.some(([, item]) => item.draft.revision === this.shown.pictures[0].revision)) this.shown = null; // sent, dropped or out of date meanwhile
    if (drafts.length) this.watch(cx);
  }
  lookAt(cx, id, revision) {
    const seen = this.a2aImages, turn = { revision, rows: seen.get(id)?.revision === revision ? seen.get(id).rows : null };
    seen.set(id, turn);
    cx.spawn(async cx => {
      let now;
      try {
        const out = await a2aCommand(this.root, ["images", id]);
        now = out.revision === revision ? { revision, rows: rows(out.images).map(row => ({ ...row, revision })) } : null;
      } catch (e) { now = { revision, rows: null, error: a2aMessage(e) }; }
      if (this.closed || seen.get(id) !== turn) return; // a newer look has started
      now ? seen.set(id, now) : seen.delete(id); // another draft came meanwhile: the next look at the state asks again
      if (!now) this.lastAt = null;
      cx.notify();
    });
  }
  // The private files of this project, while the page shows one: the copies that a draft would send, and those that the user opened.
  watch(cx) {
    if (this.watching) return;
    const folder = filesFolder(this.root), used = () => this.a2aImages?.size > 0 || [...this.a2aFiles?.values() ?? []].some(file => file.path);
    this.watching = {};
    cx.spawn(async cx => {
      while (!this.closed && used()) {
        let moved = false;
        try { moved = (await (this.watching = watchFolder(folder))).length > 0; } catch { await cx.sleep(60000); moved = true; } // it cannot be watched
        if (!moved || this.closed) continue;
        this.lookAtImages(cx, true);
        for (const [key, { path }] of [...this.a2aFiles ?? []]) if (path && (await exec("test", ["-f", path])).code !== 0 && !this.closed) this.a2aFiles.set(key, { error: "This file is not on this computer any more. You can download it again." });
        cx.notify();
      }
      this.watching = null;
    });
  }
  retry(cx) {
    this.error = null;
    cx.notify();
    cx.spawn(cx => this.read(cx, true));
  }
  // What director-a2a says of each service, and of the .env of this project, which can change at any time.
  loadServices(cx) {
    cx.spawn(async cx => {
      try {
        const [services, env] = await Promise.all([a2aCommand(this.root, ["providers"]), a2aCommand(this.root, ["env"])]);
        this.services = rows(services);
        this.env = env;
        this.useFound();
      } catch (e) { if (this.form) this.form.error ??= { text: a2aMessage(e) }; }
      cx.notify();
    });
  }
  about(id) { return this.services?.find(row => row.provider === id); }
  // The names of .env whose value looks like a token of this service, and that no connection uses.
  found() {
    const names = this.env?.fits?.[this.form?.provider], taken = new Set((this.list ?? []).filter(row => row.token_in !== "private").map(row => row.token_env));
    return this.form && !this.form.id && this.form.place === "env_file" ? (Array.isArray(names) ? names : []).filter(name => typeof name === "string" && !taken.has(name)) : [];
  }
  // A token that is there under another name than the usual one is offered first, as long as nothing was typed.
  useFound() {
    const { form } = this, [name] = this.found();
    if (!name || this.typed || this.env.names?.includes(form.start.env)) return;
    this.takeName(name);
    form.start.env = name;
  }
  takeName(name) {
    this.field("env").set_value(name);
    this.form.error = null;
    this.field("env").focus();
  }
  guide(id) { return safeUrl(this.about(id)?.url) ?? GUIDE + (id ? "#" + id : ""); }

  // ── Changing ──
  // Each write waits for the one before it.
  write(cx, id, work) {
    const before = this.queue;
    let free;
    this.queue = new Promise(resolve => { free = resolve; });
    this.writing++;
    this.writes++;
    this.problems.delete(id);
    cx.notify();
    cx.spawn(async cx => {
      await before;
      let failed = false;
      try { await work(cx); } catch (e) { failed = true; this.problems.set(id, a2aMessage(e)); }
      this.writing--;
      free();
      if (!this.writing) await this.read(cx, true); // what was saved, or what was there before
      else if (failed) cx.notify();
    });
  }
  /* patch(connection) gives what changes: { listen: "all" }, or { mode, rights: { work } }. It is worked out again on what is saved now, so that a choice made elsewhere
   * meanwhile is never undone by this one. */
  change(cx, id, patch) {
    const entry = this.entry(id);
    Object.assign(entry, changed(entry, patch(entry))); // the control moves now
    this.write(cx, id, () => this.update(id, patch));
  }
  async update(id, patch) {
    for (let turn = 0; ; turn++) {
      const now = await readA2a(this.root), saved = now?.connections.find(row => row.id === id), revision = now?.revision;
      if (!saved) throw new Error("This connection was removed meanwhile.");
      const changes = patch(whole(saved));
      if (!changes) return false;
      const { name, instructions, ...config } = changes;
      const args = [...(name != null ? [`--name=${name}`] : []), ...(Object.keys(config).length ? [`--config=${JSON.stringify(config)}`] : [])];
      try {
        await a2aCommand(this.root, ["set", id, `--if-revision=${revision}`, ...args], { secrets: instructions == null ? null : { instructions } });
        return true;
      } catch (e) { if (e.code !== CHANGED || turn > 2 || (await readA2a(this.root))?.revision === revision) throw e; }
    }
  }
  flip(cx, id, on) {
    this.entry(id).enabled = on;
    this.write(cx, id, () => a2aCommand(this.root, [on ? "on" : "off", id]));
  }
  remove(cx) {
    const id = this.openId;
    this.write(cx, id, async cx => { await a2aCommand(this.root, ["rm", id]); this.show("list", cx); });
  }
  // Beside the page, which stays usable. then(step, cx) gets what is missing now.
  check(cx, id, then) {
    if (this.checking.has(id)) return;
    this.checking.add(id);
    this.problems.delete(id);
    cx.notify();
    cx.spawn(async cx => {
      let step = null;
      try {
        await this.queue; // a choice made just before
        const out = await a2aCommand(this.root, ["check", id], { timeout: CHECK_MS });
        step = out.next?.step;
        this.reports.set(id, (Array.isArray(out.problems) ? out.problems : []).filter(said => typeof said === "string"));
      } catch (e) { this.problems.set(id, a2aMessage(e)); }
      this.checking.delete(id);
      this.lastAt = null;
      if (this.closed) return;
      if (this.pick?.id === id && this.pick.kind === "channels" && !this.pick.loading) this.look(cx); // invited meanwhile
      if (step && this.openId === id) then?.(step, cx);
      cx.notify();
    });
  }
  // A check, then the channels once there is a choice to make.
  goOn(cx, id) {
    this.check(cx, id, (step, cx) => { if (step === "no_channel" && !this.pick && !this.form) this.startPick("channels", cx); });
  }
  // A ticket like any other for the lead, which then helps the user as its playbook says. Nothing else starts from here.
  askLead(cx, provider, id = null) {
    if (this.asked?.sending || this.asked?.ticket) return;
    const asked = this.asked = { sending: true };
    cx.notify();
    cx.spawn(async cx => {
      try {
        const out = JSON.parse(await ticketCommand(saveArgs(this.root, null, { ...setupTicket(provider, id), assignee: "lead", status: "todo" }, ticketQueue())) || "null");
        asked.ticket = out?.id ?? out?.ticket?.id ?? null;
      } catch (e) { asked.error = a2aMessage(e); }
      asked.sending = false;
      cx.notify();
    });
  }

  // ── The form: a new connection, or another token for one that exists ──
  startForm(provider, cx, entry = null) {
    this.leaveFields(cx, () => this.openForm(provider, cx, entry));
  }
  openForm(provider, cx, entry) {
    this.show(entry ? "one" : "form", cx, entry?.id);
    const at = service(provider), taken = new Set((this.list ?? []).filter(row => row.token_in !== "private").map(row => row.token_env)), used = new Set((this.list ?? []).map(row => row.name));
    const free = (first, sep, all) => { let name = first; for (let n = 2; all.has(name); n++) name = first + sep + n; return name; };
    const start = { name: entry?.name ?? free(at.label, " ", used), token: "", env: entry?.token_env ?? free(at.env, "_", taken) };
    this.form = { provider, revision: this.revision, id: entry?.id ?? null, place: entry?.token_in ?? "env_file", start, ignore: false, replace: Boolean(entry), error: null, saving: false, hold: false };
    const make = (key, placeholder) => createInput(this, "a2a-" + key, { value: start[key], placeholder, onChange: () => { if (this.form) this.form.error = this.form.hold = null; }, onSubmit: (_, cx) => this.submit(cx) });
    make("name", "How you and your lead call it");
    make("token", "Paste it here").set_masked(true);
    make("env", at.env);
    this.field("token").focus();
    this.loadServices(cx);
    cx.notify();
  }
  // What the .env of the project asks for. The command says it too, when it is the first to know.
  envNow() {
    const { form, env } = this, name = this.field("env").value().trim(), file = form.place === "env_file";
    return { path: typeof env?.path === "string" ? env.path : `${this.root}/.env`, name, seen: file && env?.shared === true, open: file && (env?.state === "not_ignored" || form.asks === "ignore"),
      shut: file && { tracked: "Git already follows this file, so a token there would be published. Keep it in Director.", link: "This .env is a link to another file. Keep the token in Director." }[env?.state],
      there: file && !form.id && ((Array.isArray(env?.names) && env.names.includes(name)) || form.asks === "replace") };
  }
  submit(cx) {
    const { form } = this;
    if (!form || form.saving) return;
    const name = this.field("name").value().trim(), token = this.field("token").value().trim(), env = this.envNow();
    const wrong = !name ? ["name", "Give this connection a name."] : form.place === "env_file" && !/^[A-Z][A-Z0-9_]{0,63}$/.test(env.name) ? ["env", `Use capital letters, digits and _, such as ${service(form.provider).env}.`]
      : !token && !(env.there && !form.replace) ? ["token", "Paste the token of the bot."] : env.shut ? ["place", env.shut]
      : env.open && !form.ignore ? ["ignore", "Git could publish this file. Tick the box, or keep the token in Director."] : null;
    if (wrong) { form.error = { field: wrong[0], text: wrong[1] }; cx.notify(); return; }
    const key = rows(this.about(form.provider)?.fields).find(field => field.kind === "secret")?.key ?? "token", used = env.there && !form.replace;
    const place = { token_in: form.place, ...(form.place === "env_file" && { token_env: env.name }) };
    const args = [...(form.id ? ["set", form.id, `--if-revision=${form.revision}`] : ["add", form.provider, `--name=${name}`]), `--config=${JSON.stringify(place)}`, ...(env.open ? ["--ignore-env"] : []), ...(form.replace ? ["--replace"] : [])];
    Object.assign(form, { saving: true, error: null });
    cx.notify();
    cx.spawn(async cx => {
      let id = form.id;
      try {
        const out = await a2aCommand(this.root, args, { secrets: used ? null : { [key]: token }, gone: () => Boolean(this.closed) });
        if (this.closed) return;
        id ??= out.id ?? out.connection?.id;
      } catch (e) {
        const said = a2aMessage(e), asks = /--ignore-env/.test(said) ? "ignore" : /--replace/.test(said) ? "replace" : form.asks;
        Object.assign(form, { saving: false, asks, error: asks !== form.asks ? null : { text: said } });
        cx.notify();
        return;
      }
      this.writes++;
      await this.read(cx, true);
      if (this.closed) return;
      const entry = this.entry(id);
      if (!entry) return this.show("list", cx);
      this.openOne(id, cx);
      this.goOn(cx, id);
    });
  }

  // ── Choosing channels and people: what the bot sees, or an ID ──
  startPick(kind, cx) {
    this.pick = { kind, id: this.openId, rows: null, error: null, turn: 0 };
    createInput(this, "a2a-pick", { placeholder: kind === "channels" ? "Search a channel, or paste its ID" : "Search a name, or paste an ID", onChange: (words, cx) => this.search(words, cx) }).focus();
    this.look(cx);
    cx.notify();
  }
  endPick(cx) {
    const { id, added } = this.pick;
    this.pick = null;
    if (added) this.check(cx, id, (step, cx) => { if (step === "nobody" && !this.pick && !this.form && this.view === "one") this.startPick("people", cx); }); // says at once what the bot lacks in a new channel, then goes on with the people
    removeInput(this, "a2a-pick");
    this.owner.keys?.focus();
    cx.notify();
  }
  look(cx, query = "") {
    const { pick } = this, turn = ++pick.turn;
    pick.loading = true;
    pick.error = null;
    cx.spawn(async cx => {
      let found = null, hidden = 0;
      try {
        const out = await a2aCommand(this.root, [pick.kind, pick.id, ...(query ? [`--query=${query}`] : [])]);
        found = rows(out[pick.kind]).filter(row => row.id != null);
        hidden = Number(out.hidden) || 0;
      }
      catch (e) { if (turn === pick.turn) pick.error = a2aMessage(e); }
      if (this.pick !== pick || turn !== pick.turn) return;
      pick.loading = false;
      pick.hidden = hidden;
      // What a search adds to the first list. A workspace can have more people than one answer holds.
      if (found) pick.rows = [...new Map([...pick.rows ?? [], ...found].map(row => [String(row.id), { ...row, id: String(row.id), asked: row.asked ?? query.toLowerCase() }])).values()];
      cx.notify();
    });
  }
  // Asks the service once the typing rests, and only when its first answer does not have the name.
  search(words, cx) {
    const { pick } = this, query = words.trim(), asked = pick && (pick.asked = (pick.asked ?? 0) + 1);
    if (!pick || pick.kind !== "people" || query.length < 2) return;
    cx.timer.after(350, cx => { if (this.pick === pick && pick.asked === asked && !this.matches().length) { this.look(cx, query); cx.notify(); } });
  }
  matches() {
    const { pick } = this, entry = this.entry(pick.id), chosen = new Set((pick.kind === "channels" ? entry.channels : entry.allowed).map(row => String(row.id)));
    const query = this.field("pick").value().trim().replace(/^[#@]/, "").toLowerCase();
    return (pick.rows ?? []).filter(row => !chosen.has(row.id) && (!query || `${row.name ?? ""} ${row.id}`.toLowerCase().includes(query) || row.asked === query)); // a service also finds by a name it does not give
  }
  add(cx, { id, name, bot }) {
    const { kind } = this.pick, key = kind === "channels" ? "channels" : "allowed", item = { id: String(id), name: String(name ?? id), ...(bot === true && kind === "people" && { bot }) };
    this.field("pick").set_value("");
    this.pick.added = kind === "channels";
    this.change(cx, this.openId, entry => ({ [key]: [...entry[key].filter(row => String(row.id) !== item.id), item] }));
  }
  share(cx, id, on) {
    this.change(cx, this.openId, entry => ({ shared: [...entry.shared.filter(other => other !== id), ...(on ? [id] : [])] }));
    this.check(cx, this.openId); // a shared channel needs one more permission
  }
  // The yes or the no is for the text that the page showed. After a no, only another text asks again.
  followPin(cx, { channel, mark }, yes) {
    const id = this.openId, at = key => this.directorFocus?.get(`a2a-pin-${channel}-${key}`);
    // The button that was pressed goes away: the keyboard goes to the button that takes its place, or back to the page.
    if (["use", "no", "stop"].some(key => at(key)?.is_focused?.())) (mark && at("show") || this.owner.keys)?.focus();
    if (!yes) this.unfolded.delete(channel);
    this.write(cx, id, () => a2aCommand(this.root, ["pin", id, `--channel=${channel}`, yes ? `--accept=${mark}` : mark ? `--drop=${mark}` : "--drop"]));
  }
  drop(cx, key, id) { // who leaves the list keeps no right
    this.giving?.delete(id);
    this.change(cx, this.openId, entry => ({ [key]: entry[key].filter(row => row.id !== id), ...(key === "channels" && entry.shared.includes(id) && { shared: entry.shared.filter(other => other !== id) }),
      ...(key === "allowed" && entry.rights.work.includes(id) && { rights: { work: entry.rights.work.filter(other => other !== id) } }) }));
  }
  right(cx, key, value) { this.change(cx, this.openId, () => ({ rights: { [key]: value } })); }
  // Images need one more permission of the bot, so a yes is checked at once.
  setImages(cx, files) {
    this.right(cx, "files", files);
    if (files !== "off" && this.entry().enabled) this.check(cx, this.openId);
  }
  // Talk and work names people first: nothing changes until they are picked.
  setMode(cx, mode) {
    this.askBot = null;
    this.giving = mode === "work" ? new Set() : null;
    if (mode !== "work" && mode !== modeOf(this.entry()).value) this.change(cx, this.openId, () => ({ mode }));
    cx.notify();
  }
  giveWork(cx) {
    const picked = [...this.giving];
    this.giving = null;
    this.change(cx, this.openId, entry => ({ mode: "work", rights: { work: picked.filter(id => entry.allowed.some(row => row.id === id)) } }));
  }
  // Without anybody left, the mode is Talk.
  mayWork(cx, id, on) {
    this.askBot = null;
    this.change(cx, this.openId, entry => { const work = [...entry.rights.work.filter(other => other !== id), ...(on ? [id] : [])]; return work.length ? { rights: { work } } : { mode: "talk" }; });
  }

  // ── Conversations ──
  openTalk(id, cx) {
    this.leaveFields(cx, () => {
      const item = this.data?.items.get(id), from = this.view === "one" ? item?.connection : null;
      if (!item) return;
      this.show("talk", cx, from);
      Object.assign(this, { talkId: id, wholeTalk: false });
    });
  }
  // From a ticket: the page may not have read anything yet.
  openAsked(id, cx) {
    this.wanted = id;
    if (this.list) this.openWanted(cx);
  }
  openWanted(cx) {
    const id = this.wanted;
    this.wanted = null;
    if (this.form && this.typed) return showToast(this, cx, { text: `Save or cancel this connection first, then open ${id}.` });
    this.data?.items.has(id) ? this.openTalk(id, cx) : showToast(this, cx, { text: `${id} is not on this computer any more.` });
  }
  forget(cx) {
    const id = this.talkId;
    this.write(cx, id, async cx => {
      await a2aCommand(this.root, ["forget", id]);
      if (this.talkId === id) this.back(cx);
      showToast(this, cx, { text: `${id} is forgotten` });
    });
  }
  // The fields of a connection. Each is saved when it is left, or with Enter.
  startFields(entry) {
    this.fields = ["name", "instructions", ...Object.keys(NUMBERS)].map(key => {
      const range = NUMBERS[key], limit = range && key !== "every", instructions = key === "instructions";
      const read = row => String(limit ? row.limits[key] : row[key]);
      const field = { key, base: read(entry), dirty: () => input.value().trim() !== field.base };
      field.refresh = row => {
        if (field.pending) return;
        const saved = read(row);
        if (!field.dirty() || input.value().trim() === saved) {
          if (field.base !== saved) input.set_value(saved);
          field.base = saved;
        }
        field.other = saved === field.base ? null : saved;
      };
      field.save = (_, cx) => {
        if (!this.fields?.includes(field) || field.other != null) return;
        if (!field.dirty() && field.pending == null) {
          if (this.wrong?.key === key) this.wrong = null;
          return;
        }
        const words = input.value().trim();
        if (field.pending === words) return;
        const bad = range && (!/^\d+$/.test(words) || +words < range[0] || +words > range[1]);
        const error = bad ? `Use a number from ${range[0]} to ${range[1]}.` : instructions && [...words].length > WORDS ? `Use ${WORDS} characters at most.` : null;
        this.wrong = error ? { key, text: error } : null;
        if (key === "name" && !words) { input.set_value(field.base); return; }
        if (error) { cx.notify(); return; }
        const value = range ? Number(words) : words;
        field.pending = words;
        this.write(cx, entry.id, async () => {
          try {
            const saved = await this.update(entry.id, row => {
              if (read(row) !== field.base) return null; // refresh will show both versions
              return limit ? { limits: { [key]: value } } : { [key]: value };
            });
            if (saved) {
              field.base = String(value);
              if (!this.closed && input.value().trim() === words && words !== field.base) input.set_value(field.base);
            }
          } finally { if (field.pending === words) field.pending = null; }
        });
      };
      const input = createInput(this, "a2a-" + key, { value: field.base, onBlur: field.save, ...(instructions
        ? { placeholder: "Answer in English, in a few sentences. Ask for the order number when it is missing.", rows: [3, 12] }
        : { onSubmit: field.save }) });
      return field;
    });
  }
  conflict(t, field) {
    const { key, other, save } = field;
    const choose = mine => (_, cx) => {
      field.base = other;
      field.other = null;
      if (mine) save(null, cx);
      else this.field(key).set_value(other);
      cx.notify();
    };
    const label = { name: "Name", instructions: "Instructions", messages_hour: "Messages", replies_hour: "Replies", requests_open: "Open requests", every: "Time between looks" }[key];
    return v_flex().w_full().gap(6).child(this.note(t, label + " changed in another window. Your edit is still in the field.", t.attention).role("alert"))
      .child(this.note(t, "Saved value · " + (other || "(empty)"), t.text, "control"))
      .child(line(8).child(smallButton(t, this, `a2a-${key}-saved`, "Use saved", choose(false)))
        .child(smallButton(t, this, `a2a-${key}-mine`, "Save mine", choose(true))));
  }
  // again: back from a conversation, with the same search and the activity on screen.
  openOne(id, cx, again = false) {
    if (!again) Object.assign(this, { filter: "all", query: "", most: ROWS });
    this.show("one", cx, id);
    this.toActivity = again;
    this.startFields(this.entry());
    createInput(this, "a2a-search", { value: this.query, placeholder: "Search a person or words", onChange: words => { this.query = words; this.most = ROWS; cx.notify(); } });
    this.lastAt = null; // the log of this connection, at the next look
  }

  // ── Drawing ──
  render(t, cx) {
    const narrow = (this.width || 960) < NARROW;
    const parts = !this.directorFocus || !this.list ? { header: viewHeader(t, this, {}), body: this.error ? emptyState(t, { icon: "a2a", title: "A2A cannot be read", text: this.error, action: this.again(t) })
      : text(t, "Loading…", "control", t.muted).p(24) }
      : this.shown ? this.whole(t) : this.view === "form" ? this.connect(t, narrow) : this.view === "talk" && this.talk ? this.conversation(t, narrow) : this.view === "one" && this.entry() ? this.one(t, narrow) : this.list.length || this.data?.items.size ? this.main(t, narrow) : this.welcome(t, narrow);
    const root = pageFrame(t, this, parts).id("a2a-page").on_size_change(({ width, height }, cx) => {
      const [wide, high] = [width, height].map(pixels => Math.round(pixels / (settings().zoom || 1)));
      if (this.width !== wide || this.height !== high) { Object.assign(this, { width: wide, height: high }); cx.notify(); }
    });
    syncControls(this, cx);
    return root;
  }
  again(t) { return smallButton(t, this, "a2a-again", "Try again", (_, cx) => this.retry(cx)); }
  note(t, words, color = t.muted, step = "small") { return text(t, words, step, color).min_w(0).whitespace_normal(); }
  body(t, narrow, children) {
    return scrollPage("a2a-scroll", this.scroll, children, { max: size.readMax, pad: this.edge, top: narrow ? 16 : 24, gap: 28 });
  }
  // A list for body: the title, then its rows.
  section(t, title, hint, children, action) {
    return [line(12).w_full().items_end().pb(8).border_b_1().border_color(t.divider)
      .child(v_flex().flex_1().min_w(0).gap(4).child(text(t, title, "section", t.text).font_semibold().role("heading")).when(hint, el => el.child(this.note(t, hint)))).when(action, el => el.child(action)), ...children.flat(3).filter(Boolean)];
  }
  guideButton(t, id, label = "Guide") {
    const url = this.guide(id);
    return smallButton(t, this, "a2a-guide" + (id ? "-" + id : ""), label, (_, cx) => cx.open_url(url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: url });
  }
  failure(t) { return this.error && line(12).w_full().px(12).py(8).rounded(radius.card).bg(t.tile).role("alert").child(this.note(t, this.error, t.danger).flex_1()).child(this.again(t)); }

  // ── One picture, whole ──
  whole(t) {
    const { shown } = this, { pictures, at } = shown, { name, src, width, height } = pictures[at], many = pictures.length > 1, back = cx => this.reduce(cx);
    const wide = Math.max(1, (this.width || 960) - 32), high = Math.max(1, (this.height || 700) - size.viewHeader - 32), fit = Math.min(1, wide / width, high / height), by = shown.full ? 1 : fit, w = Math.max(1, Math.round(width * by)), h = Math.max(1, Math.round(height * by));
    const turn = step => (_, cx) => { shown.at = (at + step + pictures.length) % pictures.length; cx.notify(); };
    return { header: viewHeader(t, this, { title: name, count: [many && `${at + 1} of ${pictures.length}`, (this.width || 960) >= NARROW && measures(pictures[at])].filter(Boolean).join(" · "), back, right: [
      many && iconButton(t, this, "a2a-picture-before", uiIcon(t, "chevron-left"), "Previous image", turn(-1)), many && iconButton(t, this, "a2a-picture-next", uiIcon(t, "chevron-right"), "Next image", turn(1)),
      fit < 1 && segmented(t, this, "a2a-picture-size", { label: "Size", value: shown.full, options: [{ value: false, label: "Fit" }, { value: true, label: "Full size" }], onChange: full => { shown.full = full; } })] }),
      body: v_flex().id("a2a-picture-" + at).size_full().min_h(0).min_w(0).p(16).overflow_scrollbar().when(w <= wide, el => el.items_center()).when(h <= high, el => el.justify_center()).child(image(src).flex_none().w(w).h(h)) };
  }

  // ── Nothing connected yet ──
  welcome(t, narrow) {
    return { header: viewHeader(t, this, { right: [this.guideButton(t)] }), body: this.body(t, narrow, [this.failure(t),
      v_flex().gap(4).child(text(t, "Let people and their agents write to your lead", "title", t.text).font_semibold().whitespace_normal())
        .child(this.note(t, "Connect a bot. A message for it reaches your lead, which writes the answer. You choose the channels, the people and whether a reply waits for you. Until then, nobody can reach your project.", t.secondary, "control")),
      this.catalog(t, "Choose a service"),
      this.note(t, "It works while Director is open on this project. A message costs nothing until it passes your rules.")]) };
  }
  catalog(t, title) { return this.section(t, title, "You never made a bot? Your lead can do it with you, or a guide names each button.", this.serviceRows(t)); }
  serviceRows(t) {
    return SERVICES.map(({ id, label, hint }, i) => line(12).w_full().min_h(56).py(8).when(i < SERVICES.length - 1, el => el.border_b_1().border_color(t.divider))
      .child(uiIcon(t, id, 20, t.text)).child(v_flex().flex_1().min_w(0).gap(2).child(text(t, label, "control", t.text).font_medium()).child(this.note(t, hint)))
      .child(smallButton(t, this, "a2a-add-" + id, "Connect", (_, cx) => this.startForm(id, cx)).accessibility_label("Connect " + label)));
  }

  // ── The page ──
  main(t, narrow) {
    const { drafts, fresh } = waitingItems(this.data), { list } = this, adding = this.adding || !list.length;
    const parts = [this.failure(t), this.sleeping(t),
      drafts.length > 0 && this.section(t, "Replies for you to send", "", drafts.flatMap(({ id, item }, i) => this.draftRow(t, id, item, i === 0))),
      fresh.length > 0 && this.section(t, "Waiting for your lead", "", fresh.map(({ id, item }, i) => this.waitingRow(t, id, item, i === fresh.length - 1))),
      this.section(t, "Connections", "", [...list.map(entry => this.connection(t, entry)), this.addRow(t), ...adding ? this.serviceRows(t) : []])];
    if (this.toServices) { // they open under the last row, maybe out of the window
      this.toServices = false;
      this.scroll?.scroll_to_item(rowsOf(parts) - 1);
    }
    return { header: viewHeader(t, this, { count: list.length ? `${list.length} connection${list.length === 1 ? "" : "s"}` : null, right: [this.guideButton(t)] }),
      body: this.body(t, narrow, parts) };
  }
  // Always the last row. The services open under it.
  addRow(t) {
    const id = "a2a-add", open = (_, cx) => { this.adding = !this.adding; this.toServices = this.adding; cx.notify(); };
    return line(0).w_full().py(6).child(pressable(t, this, line(12).id(id).flex_1().min_h(size.row).px(8).mx(-8).rounded(radius.action).hover(s => s.bg(t.hover))
      .child(line(0).flex_none().size(20).justify_center().child(uiIcon(t, this.adding ? "chevron-down" : "plus", 16, t.secondary))).child(text(t, "Add a connection", "control", t.text).font_medium()), id, open, "Add a connection"));
  }
  // Nothing is read then, so nothing else on this page is true.
  sleeping(t) {
    return this.asleep && this.list.some(entry => entry.enabled) && line(8).w_full().items_start().px(12).py(8).rounded(radius.card).bg(t.tile).child(line(0).h(18).flex_none().child(statusIcon(t, "warning")))
      .child(this.note(t, "No message is read while Wake on events is off.", t.text, "control").flex_1())
      .child(smallButton(t, this, "a2a-wake", "Open Automation", (_, cx) => this.owner.openSettings?.("automation", cx), "secondary"));
  }
  // Who wrote last, and where. A click opens the whole conversation.
  from(t, id, item, more) {
    const last = lastMessage(item), key = "a2a-open-" + id, open = (_, cx) => this.openTalk(id, cx);
    return pressable(t, this, v_flex().id(key).gap(2).px(8).py(6).mx(-8).rounded(radius.action).hover(s => s.bg(t.hover))
      .child(line(8).w_full().child(uiIcon(t, item.provider ?? "a2a", 16, t.secondary)).child(text(t, last?.name ?? "Someone", "control", t.text).font_medium().min_w(0).truncate())
        .child(text(t, item.channel, "small", t.muted).flex_1().min_w(0).truncate()).child(text(t, ago(last?.at) || "", "small", t.muted).flex_none().tooltip(dateTime(last?.at))))
      .when(more, el => el.child(more)), key, open, `${last?.name ?? "Someone"}, ${item.channel}. Open the conversation`);
  }
  draftRow(t, id, item, first) {
    return [v_flex().id("a2a-row-" + id).w_full().pt(first ? 8 : 16).pb(4).child(this.from(t, id, item, messageExcerpt(t, item, true))), ...replyBox(t, this, id, item, this.act(item), { main: first })];
  }
  waitingRow(t, id, item, last) {
    return v_flex().id("a2a-row-" + id).w_full().gap(2).py(4).when(!last, el => el.border_b_1().border_color(t.divider)).child(this.from(t, id, item, messageExcerpt(t, item)))
      .when(item.draft?.stale, el => el.children(replyBox(t, this, id, item, this.act(item))));
  }
  // One connection in words. The color only repeats them. tip: what is as it should be.
  stateOf(entry) {
    const { id } = entry, problem = this.problems.get(id);
    if (this.checking.has(id)) return { tone: "secondary", text: "Checking…", busy: true };
    if (problem) return { tone: "danger", text: problem };
    if (!entry.enabled) return { tone: "muted", text: "Off. Nothing is read or sent" };
    const next = nextOf(entry);
    if (next && !["ready", "unchecked", "rules_wait"].includes(next.step)) return { tone: BROKEN.includes(next.step) ? "danger" : "attention", text: next.text };
    if (entry.state === "failed") return { tone: "danger", text: named(entry.error, 200) || "Does not work" };
    const most = entry.limits.messages_hour;
    if (entry.held > 0) return { tone: "attention", text: `${most} message${most === 1 ? "" : "s"} this hour, your limit. ${entry.held} more wait${entry.held === 1 ? "s" : ""} for the next hour` };
    if (entry.state !== "ok") return { tone: "muted", text: "Not checked yet" };
    const looked = ago(entry.looked_at ?? entry.checked_at), online = liveOf(entry), offline = online?.startsWith("Offline");
    // One channel of several cannot be read, or its rules wait: the rest works.
    return entry.error ? { tone: "attention", text: named(entry.error, 200) }
      : { tone: next?.step === "rules_wait" ? "attention" : "working", text: ["Works", next?.step === "rules_wait" && "Pinned rules wait for your yes", requestsOf(entry), offline && online].filter(Boolean).join(" · "), tip: [!offline && online, looked && `Looked for messages ${looked}`].filter(Boolean).join("\n") };
  }
  status(t, entry) {
    const state = this.stateOf(entry);
    return line(6).w_full().min_w(0).items_start().child(line(0).h(16).flex_none().child(state.busy ? statusIcon(t, "working", { label: "Working" }) : div().size(6).rounded_full().bg(t[state.tone])))
      .child(this.note(t, state.text, state.tone === "working" ? t.secondary : t[state.tone]).flex_1().when(state.tip, el => el.tooltip(state.tip)));
  }
  connection(t, entry) {
    const { id } = entry, key = "a2a-connection-" + id, open = (_, cx) => this.openOne(id, cx), where = entry.channels.map(channel => channelName(entry.provider, channel.name ?? channel.id)).join(", "), mode = modeOf(entry);
    const about = line(12).id(key).flex_1().min_w(0).items_start().px(8).py(6).mx(-8).rounded(radius.action).hover(s => s.bg(t.hover))
      .child(uiIcon(t, service(entry.provider)?.id ?? "a2a", 20, entry.enabled ? t.text : t.muted))
      .child(v_flex().flex_1().min_w(0).gap(2).child(line(8).min_w(0).child(text(t, named(entry.name) || id, "control", entry.enabled ? t.text : t.secondary).font_medium().flex_none().max_w("60%").truncate())
        .when(where, el => el.child(text(t, where, "small", t.muted).flex_1().min_w(0).truncate().tooltip(where))))
        .child(this.status(t, entry)).child(line(4).items_start().child(line(0).h(16).flex_none().child(modeIcon(t, mode, 12))).child(this.note(t, rightsLine(entry)).flex_1())));
    return line(12).w_full().py(6).border_b_1().border_color(t.divider).child(pressable(t, this, about, key, open, `${entry.name}. Open`))
      .child(toggle(t, key + "-on", `${entry.name}, on`, entry.enabled, (on, cx) => this.flip(cx, id, on), false, true));
  }

  // A row of settings with a few words to choose from, or a switch.
  choice(t, narrow, id, { label, hint = "", value, options, error, disabled }, onChange) {
    return settingRow(t, { label, hint, narrow, error, control: segmented(t, this, id, { label, value, options, disabled, onChange }) });
  }
  flag(t, narrow, id, { label, hint, on, disabled = false }, onChange) {
    return settingRow(t, { label, hint, narrow, control: toggle(t, id, label, on, onChange, disabled, true) });
  }

  // ── A new bot, or another token ──
  connect(t, narrow) {
    const { form } = this, at = service(form.provider);
    const back = cx => this.escape(cx);
    return { header: viewHeader(t, this, { title: crumbs(t, this, "a2a-back", "A2A", `Connect ${at.label}`, back), back, right: [this.guideButton(t, at.id, narrow ? "Guide" : `How to make a ${at.label} bot`)] }),
      body: this.body(t, narrow, [this.needs(t, at), this.ways(t, at, narrow),
        [...this.section(t, "2. Give its token to Director", "", this.tokenFields(t, narrow)), this.formEnd(t, "Save and check").pt(20)]]) };
  }
  needs(t, at) {
    return v_flex().w_full().gap(6).child(line(8).child(uiIcon(t, at.id, 20, t.text)).child(text(t, `Connect ${at.label}`, "title", t.text).font_semibold()))
      .child(this.note(t, `Make a bot on ${at.label}, then give its token to Director. Next, Director gives you the link that invites it, and you choose where it listens and to whom.`, t.secondary, "control"));
  }
  // The two ways to make a bot. Each says what happens before it starts.
  ways(t, at, narrow) {
    const create = this.about(at.id)?.create, url = safeUrl(create?.url);
    return this.section(t, "1. Make the bot", "Skip this if you have its token.", [settingRows(t, null, [
      settingRow(t, { label: "With your lead", narrow, control: this.askButton(t, at.id),
        hint: "It opens each page in your browser and fills in what it can, after your yes. It stops where only you can act: sign in, copy the token, authorize the bot. "
          + "Without a browser tool, it guides you one step at a time. This uses your plan.", error: this.askedLine(t) }),
      settingRow(t, { label: "On your own", narrow, hint: `The guide names each button${at.id === "slack" ? ". Slack opens with the permissions already filled in" : ""}.`,
        control: line(8).child(this.guideButton(t, at.id, "Open the guide")).when(url, el => el.child(smallButton(t, this, "a2a-create", named(create?.label) || "Create the bot", (_, cx) => cx.open_url(url), "secondary",
          uiIcon(t, "external", 12, t.muted), { tip: `Opens ${(url ?? GUIDE).split("/")[2]}` }))) })])]);
  }
  // It then opens the ticket. It is never off, so that a second press always does something.
  askButton(t, provider, id) {
    const ticket = this.openTicket && this.asked?.ticket;
    return smallButton(t, this, "a2a-ask", ticket ? `Open ${ticket}` : "Ask the lead", (_, cx) => ticket ? this.openTicket(ticket, cx) : this.askLead(cx, provider, id), "secondary", null,
      { tip: ticket ? "" : "Makes a ticket for your lead. It asks you before it changes anything" });
  }
  // Under the button that asked, until the page changes.
  askedLine(t) {
    const { asked } = this;
    if (!asked || asked.sending) return null;
    return asked.error ? asked.error : line(0).role("status").child(this.note(t, `${asked.ticket ?? "Your request"} is with your lead. Go on in its terminal, on Overview.`, t.working));
  }
  // What to do now for a bot that is not ready, with the button that does it.
  nextCard(t, entry) {
    const next = nextOf(entry), checking = this.checking.has(entry.id), asked = this.askedLine(t);
    if (!next || !HELPED.includes(next.step) || !entry.enabled) return null;
    const token = ["no_token", "token_refused"].includes(next.step), [kind, words] = HERE[next.step] ?? [];
    if (kind && this.pick) return null; // it is being done
    return v_flex().id("a2a-next").w_full().flex_none().gap(8).p(12).rounded(radius.card).bg(t.tile).child(line(6).child(statusIcon(t, "warning")).child(text(t, "Next step", "control", t.text).font_medium()))
      .child(this.note(t, next.text, t.text, "control"))
      .when(next.step === "not_invited" && entry.provider === "discord", el => el.child(this.note(t, "The link gives it seven permissions. Attach Files is the one for images.")))
      .child(line(8).flex_wrap()
        .when(next.link, el => el.child(smallButton(t, this, "a2a-next-link", next.link.label, (_, cx) => cx.open_url(next.link.url), "secondary", uiIcon(t, "external", 12, t.muted), { tip: next.link.url })))
        .child(kind ? smallButton(t, this, "a2a-next-pick", words, (_, cx) => this.startPick(kind, cx), "primary")
          : token ? smallButton(t, this, "a2a-next-token", next.step === "no_token" ? "Enter the token" : "Replace the token", (_, cx) => this.startForm(entry.provider, cx, entry), "secondary")
          : smallButton(t, this, "a2a-next-check", checking ? "Checking…" : "Check again", (_, cx) => this.goOn(cx, entry.id), "secondary"))
        .when(!kind, el => el.child(this.askButton(t, entry.provider, entry.id))))
      .when(!kind && asked, el => el.child(typeof asked === "string" ? this.note(t, asked, t.danger).role("alert") : asked));
  }
  // The token is the only thing to give. Its name and its place have good answers, so they are folded until one of them needs the user.
  tokenFields(t, narrow) {
    const { form } = this, wrong = key => form.error?.field === key && form.error.text, env = this.envNow(), wide = el => narrow ? el.w_full() : el.w(CONTROL), used = env.there && !form.replace, found = this.found();
    const box = (key, label, look) => wide(line(0)).child(input(t, this, "a2a-" + key, { label, error: Boolean(wrong(key)), ...look })), file = form.place === "env_file", at = service(form.provider);
    const open = form.unfolded || env.shut || ["name", "env", "place"].some(wrong), name = this.field("name").value().trim() || at.label;
    return [...settingRows(t, null, [
      !used && settingRow(t, { label: "Token of the bot", hint: "Director never shows it again.", narrow, error: wrong("token"), control: box("token", "Token of the bot") }),
      env.there && this.flag(t, narrow, "a2a-replace", { label: `${env.name} is already in .env`, on: form.replace, disabled: form.saving,
        hint: form.replace ? "The token you paste takes its place." : "Director uses it. Turn this on to replace it." }, on => { form.replace = on; form.error = null; }),
      found.some(name => name !== env.name) && settingRow(t, { label: "Also in .env", narrow, hint: `These look like the token of a ${at.label} bot. Director shows their names, never the tokens.`,
        control: line(4).flex_wrap().children(found.slice(0, 4).map(name => smallButton(t, this, "a2a-found-env-" + name, name, form.saving || name === env.name ? null : (_, cx) => { this.takeName(name); cx.notify(); },
          "secondary", name === env.name ? uiIcon(t, "check", 12, t.text) : null, { tip: `Use ${name}` }))) }),
      env.open && settingRow(t, { label: "Git does not ignore .env here", hint: "Director adds /.env to .git/info/exclude, a list on this computer only, so that the token is never committed.", narrow, error: wrong("ignore"),
        control: checkbox(t, this, "a2a-ignore", { label: "Ignore .env", checked: form.ignore, disabled: form.saving, onChange: on => { form.ignore = on; form.error = null; } }) }),
      env.seen && line(6).items_start().py(8).child(line(0).h(16).flex_none().child(statusIcon(t, "warning"))).child(this.note(t, "Other accounts of this computer can read this .env. To keep it to yourself, run: chmod 600 .env", t.text).flex_1())]),
      groupHeader(t, this, "a2a-storage", { label: form.id ? "Storage" : "Name and storage", open, onToggle: (_, cx) => { form.unfolded = !open; cx.notify(); } }).mt(8)
        .when(!open && !narrow, el => el.child(text(t, [!form.id && name, file ? `${env.name} in .env` : "In Director"].filter(Boolean).join(" · "), "small", t.muted).min_w(0).truncate())),
      ...open ? settingRows(t, null, [
        !form.id && settingRow(t, { label: "Name", hint: "How you and your lead call it.", narrow, error: wrong("name"), control: box("name", "Name") }),
        this.choice(t, narrow, "a2a-place", { label: "Keep the token", value: form.place, disabled: form.saving, options: PLACES, error: env.shut || wrong("place"),
          hint: file ? `In ${env.path}, at the root of the project.` : "In Director's private store on this computer. Nothing is written in the project." },
        place => { Object.assign(form, { place, error: null }); }),
        file && settingRow(t, { label: "Its name there", narrow, error: wrong("env"), control: box("env", "Its name in .env", { mono: true }) })]) : []];
  }
  formEnd(t, label) {
    const { form } = this, { saving, error } = form;
    return v_flex().w_full().gap(12).child(this.note(t, "Director applies the rights you choose. An agent that runs without a sandbox could still read a token on this computer."))
      .when(form.hold && this.typed, el => el.child(this.note(t, "Press Esc again to drop what you typed.", t.attention, "control").role("alert")))
      .when(error && !error.field, el => el.child(this.note(t, error.text, t.danger, "control").role("alert")))
      .child(line(8).child(button(t, this, "a2a-save", saving ? "Saving" : label, saving ? null : (_, cx) => this.submit(cx), "primary", null, { loading: saving }))
        .child(button(t, this, "a2a-cancel", "Cancel", saving ? null : (_, cx) => this.back(cx), "ghost")));
  }

  // ── One connection: its state, how much the lead does, where it listens and to whom, then what was said ──
  one(t, narrow) {
    const entry = this.entry(), at = service(entry.provider), { id } = entry, name = named(entry.name) || id, back = cx => this.form ? this.escape(cx) : this.back(cx);
    const header = viewHeader(t, this, { title: crumbs(t, this, "a2a-back", "A2A", name, back), back, right: [!narrow && this.guideButton(t, entry.provider),
      toggle(t, "a2a-on", `${name}, on`, entry.enabled, (on, cx) => this.flip(cx, id, on), false, true)] });
    if (this.form) return { header, body: this.body(t, narrow, [this.section(t, "Another token", `For ${name}.`, this.tokenFields(t, narrow)), this.formEnd(t, "Replace the token")]) };
    const card = this.nextCard(t, entry), checking = this.checking.has(id), problems = (this.reports.get(id) ?? []).filter(said => said !== entry.next?.text), attach = entry.provider === "discord" && mayReact(entry) ? attachOf(problems) : { rooms: [], others: problems }, stuck = this.fields.some(f => f.other != null) || Boolean(this.wrong);
    const before = [this.failure(t), this.sleeping(t),
      v_flex().w_full().gap(8).child(line(8).child(uiIcon(t, at?.id ?? "a2a", 20, t.text)).child(text(t, name, "title", t.text).font_semibold().min_w(0).truncate())).when(!card || checking || this.problems.has(id) || !entry.enabled, el => el.child(this.status(t, entry)))
        .children(attach.others.map(said => line(6).items_start().child(line(0).h(16).flex_none().child(statusIcon(t, "warning"))).child(this.note(t, named(said, 300), t.text).flex_1()))).when(attach.rooms.length > 0 && entry.rights.files !== "off", el => el.child(this.attachCard(t, narrow, entry, attach.rooms))),
      this.toSend(t, entry), card, this.modes(t, narrow, entry), this.channels(t, narrow, entry), this.people(t, narrow, entry)];
    if (this.toActivity) { // back from a conversation
      this.toActivity = false;
      this.scroll?.scroll_to_item(rowsOf(before));
    }
    return { header, body: this.body(t, narrow, [...before, this.activity(t, narrow, entry), this.others(t, narrow, entry, stuck)]) };
  }
  // The bot was invited before images existed, or somebody took the permission away: give it, or do without images.
  attachCard(t, narrow, entry, rooms) {
    const checking = this.checking.has(entry.id);
    return (narrow ? v_flex().gap(8) : line(12)).id("a2a-attach").w_full().px(12).py(8).rounded(radius.card).bg(t.tile)
      .child(line(6).items_start().flex_1().min_w(0).child(line(0).h(16).flex_none().child(statusIcon(t, "warning"))).child(this.note(t, `To send images in ${names(rooms)}, give Attach Files to the role of the bot in Discord, in the settings of the server or of the channel.`, t.text).flex_1()))
      .child(line(8).flex_none().child(smallButton(t, this, "a2a-attach-off", "Turn Images off", (_, cx) => this.setImages(cx, "off"), "ghost")).child(smallButton(t, this, "a2a-attach-check", "Check again", checking ? null : (_, cx) => this.check(cx, entry.id), "secondary", null, { loading: checking })));
  }
  // The reply is in Activity, maybe under the edge of the window: the newest one opens from here.
  toSend(t, entry) {
    const drafts = waitingItems(this.data).drafts.filter(({ item }) => item.connection === entry.id), many = drafts.length !== 1;
    return drafts.length > 0 && line(8).id("a2a-to-send").w_full().px(12).py(8).rounded(radius.card).bg(t.tile).child(uiIcon(t, "note", 16, t.action))
      .child(this.note(t, `${drafts.length} ${many ? "replies" : "reply"} ${mayReact(entry) ? "for you to send" : many ? "wait. Read only sends nothing" : "waits. Read only sends nothing"}`, t.text, "control").flex_1())
      .child(smallButton(t, this, "a2a-to-send-open", many ? "Open the last one" : "Open", (_, cx) => this.openTalk(drafts[0].id, cx), "secondary"));
  }
  // The one choice that says what the lead may do there. Without a room for the icons, the words stay.
  modes(t, narrow, entry) {
    const { giving } = this, mode = modeOf(entry), shown = giving ? MODES.find(({ value }) => value === "work") : mode;
    const options = [...new Set([...MODES, mode])].map(({ value, label, icon, hint, ...more }) => ({ value, label, tip: hint, ...(!narrow && { icon, color: modeInk(t, more, t.text) }) }));
    return [text(t, "What your lead does there", "section", t.text).font_semibold().role("heading").pb(8), line(0).child(segmented(t, this, "a2a-mode", { label: "What your lead does there", value: shown.value, options, onChange: (value, cx) => this.setMode(cx, value) })),
      v_flex().w_full().pt(8).child(this.note(t, giving ? "Pick who can ask for changes. Until then, nothing changes." : modeWords(entry), t.secondary, "control")), ...giving ? this.givingRows(t, entry) : []];
  }
  // Talk and work starts with names. A bot has its warning before the button.
  givingRows(t, entry) {
    const { giving } = this, people = entry.allowed, bots = people.some(row => row.bot && giving.has(row.id));
    return [div().h(8), ...boxRows(t, [line(0).px(12).pt(12).pb(4).child(text(t, "Who can ask for changes?", "control", t.text).font_medium()),
      ...people.map(row => line(8).px(12).min_h(size.compactRow).child(checkbox(t, this, "a2a-give-" + row.id, { label: named(row.name) || row.id, checked: giving.has(row.id),
        onChange: on => { on ? giving.add(row.id) : giving.delete(row.id); } })).when(row.bot, el => el.child(text(t, "Bot", "small", t.muted)))),
      !people.length && this.note(t, "Nobody is in your list yet.").px(12).py(4),
      bots && line(6).items_start().px(12).py(4).child(line(0).h(16).flex_none().child(statusIcon(t, "warning"))).child(this.note(t, BOT_ASKS, t.text).flex_1()),
      this.note(t, "Your settings in Autonomy still apply: a push or a sensitive action asks you as before.").px(12).pt(4),
      line(8).flex_wrap().px(12).pt(8).pb(12).child(button(t, this, "a2a-give-yes", "Let them ask", giving.size ? (_, cx) => this.giveWork(cx) : null, "primary", null, { tip: giving.size ? "" : "Pick somebody first" }))
        .when(!this.pick, el => el.child(button(t, this, "a2a-give-add", "Add someone", (_, cx) => this.startPick("people", cx))))
        .child(button(t, this, "a2a-give-no", "Cancel", (_, cx) => { this.giving = null; cx.notify(); }, "ghost"))].filter(Boolean))];
  }
  channels(t, narrow, entry) {
    const { id } = entry, discord = entry.provider === "discord", picking = this.pick?.kind === "channels";
    const row = channel => {
      const name = channelName(entry.provider, channel.name ?? channel.id), shared = entry.shared.includes(channel.id), pin = entry.pins.find(pin => pin.channel === channel.id);
      const team = discord && select(t, this, `a2a-team-${channel.id}`, { label: `Who answers in ${name}`, value: shared ? "shared" : "own", width: 216, items: TEAMS, onPick: (item, cx) => this.share(cx, channel.id, item.id === "shared") });
      const lines = [line(8).id(`a2a-channels-${channel.id}`).w_full().min_h(40).child(text(t, name, "control", t.text).font_medium().flex_1().min_w(0).truncate().tooltip(`${name}\n${channel.id}`))
        .when(team && !narrow, el => el.child(team)).child(this.dropButton(t, "channels", channel.id, name)),
        team && narrow && line(0).pb(4).child(team), shared && this.note(t, sharedWords(entry)).pb(6), ...pin ? this.rules(t, entry, pin) : []].filter(Boolean);
      return lines.map((el, i) => i === lines.length - 1 ? v_flex().w_full().pb(4).border_b_1().border_color(t.divider).child(el) : el);
    };
    return this.section(t, "Channels", "Other channels are never read.", [picking && this.picker(t, entry), entry.channels.map(row), !entry.channels.length && !picking && this.note(t, "None yet. The bot reads nothing.").py(12),
      entry.channels.length > 0 && this.choice(t, narrow, "a2a-listen", { label: "It reads", value: entry.listen, options: LISTEN,
        hint: entry.listen === "all" ? "Each message of these channels goes to your lead." : `The other messages are left alone.${entry.shared.length ? " Where the first free team replies, no mention is needed." : ""}` },
      (listen, cx) => this.change(cx, id, () => ({ listen })))], !picking && this.pickButton(t, "channels", "Add a channel"));
  }
  people(t, narrow, entry) {
    const { id } = entry, anyone = entry.people === "anyone", picking = this.pick?.kind === "people", work = modeOf(entry).value === "work";
    const row = person => {
      const name = named(person.name) || String(person.id), key = `a2a-may-${person.id}`, may = entry.rights.work.includes(person.id), asking = this.askBot === person.id;
      const set = (on, cx) => { if (on && person.bot) { this.askBot = person.id; cx.notify(); } else this.mayWork(cx, person.id, on); };
      const el = line(8).id(`a2a-allowed-${person.id}`).w_full().min_h(40).child(line(6).flex_1().min_w(0).child(text(t, name, "control", t.text).min_w(0).truncate().tooltip(`${name}\n${person.id}`)).when(person.bot, el => el.child(text(t, "Bot", "small", t.muted).flex_none())))
        .when(work, el => el.child(checkbox(t, this, key, { label: "Can ask for changes", checked: may || asking, onChange: set }))).child(this.dropButton(t, "allowed", person.id, name));
      const ask = asking && line(8).flex_wrap().pb(8).child(statusIcon(t, "warning")).child(this.note(t, BOT_ASKS, t.text).flex_1()).child(smallButton(t, this, key + "-no", "Keep it out", (_, cx) => { this.askBot = null; cx.notify(); }, "ghost"))
        .child(smallButton(t, this, key + "-yes", "Let it ask", (_, cx) => this.mayWork(cx, person.id, true), "secondary"));
      return [ask ? el : el.border_b_1().border_color(t.divider), ask && ask.border_b_1().border_color(t.divider)];
    };
    const hint = [anyone ? "Everyone there reaches your lead. A bot does only if you add it here." : "A message from someone else is left alone.", entry.provider === "discord" && "Private messages to the bot are not read."].filter(Boolean).join(" ");
    return this.section(t, "People", hint, [this.choice(t, narrow, "a2a-people", { label: "Who may write", value: entry.people, options: PEOPLE }, (people, cx) => this.change(cx, id, () => ({ people }))).when(!anyone, el => el.border_b_1().border_color(t.divider)),
      anyone && line(6).w_full().items_start().pb(8).border_b_1().border_color(t.divider).child(line(0).h(16).flex_none().child(statusIcon(t, "warning"))).child(this.note(t, anyoneWords(entry), t.text).flex_1()),
      anyone && entry.allowed.length > 0 && this.note(t, "People you know: no limit of 5 messages an hour.").pt(8),
      picking && this.picker(t, entry), entry.allowed.map(row), !entry.allowed.length && !picking && !anyone && this.note(t, "Nobody yet. Every message is left alone.").py(12)], !picking && this.pickButton(t, "people", "Add someone"));
  }
  pickButton(t, kind, label) { return smallButton(t, this, "a2a-pick-" + kind, label, (_, cx) => this.startPick(kind, cx), "secondary", uiIcon(t, "plus", buttonSize.smallIcon)); }
  dropButton(t, key, id, name) { return iconButton(t, this, `a2a-drop-${key}-${id}`, uiIcon(t, "close", buttonSize.smallIcon), `Remove ${name}`, (_, cx) => this.drop(cx, key, id), { small: true }); }
  /* The pinned rules of a channel, under it: a sentence, then the text while it waits for a yes, or on a click. The lead follows a text only once the user accepted it.
   * Each line is a row: a long text is higher than the window, and Tab must reach the buttons under it. */
  rules(t, entry, pin) {
    const said = rulesWords(pin, entry), { state, channel } = pin, id = "a2a-pin-" + channel, url = safeUrl(pin.url), waits = rulesWait(pin), held = ["accepted", "refused", "gone"].includes(state), open = waits || held && this.unfolded.has(channel);
    if (!said) return [];
    const act = (key, label, run, variant = "secondary") => smallButton(t, this, `${id}-${key}`, label, (_, cx) => run(cx), variant), wrong = ["other", "unreadable"].includes(state);
    const lines = words => String(words ?? "").split("\n").map(part => part.trim() ? this.note(t, part, t.secondary, "control") : div().flex_none().h(6));
    const first = line(6).id(id).w_full().items_start().pb(6).child(line(0).h(16).flex_none().child(wrong ? statusIcon(t, "warning") : uiIcon(t, "pin", 14, waits ? t.action : t.muted)))
      .child(this.note(t, said.filter(Boolean).join(" "), waits || wrong ? t.text : t.muted).flex_1())
      .when(held, el => el.child(act("show", open ? "Hide" : "Show", cx => { open ? this.unfolded.delete(channel) : this.unfolded.add(channel); cx.notify(); }, "ghost").mt(-4)))
      .when(state === "unreadable", el => el.child(act("check", "Check again", cx => this.check(cx, entry.id)).mt(-4)))
      .when(state === "none" && entry.shared.includes(channel), el => el.child(act("copy", this.copied === channel ? "Copied" : "Copy a text to pin", cx => { cx.write_to_clipboard(PIN_TEXT); this.copied = channel; cx.notify(); }, "ghost").mt(-4)));
    if (!open) return [first];
    const shown = state === "changed" ? rows((pin.changes ?? []).map(([sign, words]) => ({ sign, words }))).map(({ sign, words }) => line(8).w_full().items_start()
      .child(text(t, { "+": "New", "-": "Before" }[sign] ?? "", "small", t.muted).flex_none().w(44)).child(this.note(t, words || " ", sign === " " ? t.muted : t.text, "control").flex_1().when(sign === "-", el => el.line_through())))
      : lines(state === "new" ? pin.text : pin.accepted || pin.text);
    return [first, ...boxRows(t, [...shown.map(el => div().w_full().px(12).pt(8).child(el)),
      line(8).flex_wrap().px(12).pt(8).pb(12).when(waits || state === "refused", el => el.child(act("use", state === "changed" ? "Accept the new rules" : "Accept these rules", cx => this.followPin(cx, pin, true))))
        .when(state === "new", el => el.child(act("no", "Do not follow", cx => this.followPin(cx, pin, false), "ghost")))
        .when(pin.accepted, el => el.child(act("stop", "Stop following them", cx => this.followPin(cx, pin, false), "ghost")))
        .when(url, el => el.child(smallButton(t, this, id + "-open", "Open in Discord", (_, cx) => cx.open_url(url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: url })))])];
  }

  // ── Activity: the conversations of this connection, and what did not get through ──
  activity(t, narrow, entry) {
    const { filter, query } = this, all = activityOf(entry, this.data, this.log, { filter, query }), shown = all.slice(0, this.most), left = all.length - shown.length;
    const some = query || filter !== "all" || all.length > 0;
    const tools = some && (narrow ? v_flex().gap(8) : line(12)).w_full().py(8).child(segmented(t, this, "a2a-filter", { label: "Show", value: filter, options: FILTERS, onChange: value => { this.filter = value; this.most = ROWS; } }))
      .child(div().flex_1().min_w(0).when(narrow, el => el.w_full()).child(input(t, this, "a2a-search", { label: "Search the activity", icon: "search" })));
    const empty = query ? `Nothing here has “${named(query)}”.` : filter === "problems" ? "No problem. Everything that came was taken." : `Nothing yet. ${tryWords(entry) ?? "A conversation shows here once this connection works and somebody writes."}`;
    const alone = aloneWords(entry);
    return this.section(t, "Activity", "", [alone && line(6).items_start().pt(8).child(line(0).h(16).flex_none().child(uiIcon(t, "bolt", 12, t.muted))).child(this.note(t, alone).flex_1()), tools, ...shown.map((row, i) => row.item ? this.talkRow(t, row.id, row.item) : this.logRow(t, row, i)), !all.length && this.note(t, empty).py(12),
      left > 0 && line(0).pt(8).child(smallButton(t, this, "a2a-more-rows", `Show ${Math.min(left, ROWS)} more`, (_, cx) => { this.most += ROWS; cx.notify(); }, "ghost").ml(-6))]);
  }
  // Who asked and what, then the last answer: enough to follow without a click.
  talkRow(t, id, item) {
    const last = lastMessage(item), answer = item.sent.at(-1), [icon, color, words] = standingOf(item), key = "a2a-talk-" + id, one = value => value.replace(/\s+/g, " ").trim();
    return v_flex().w_full().py(2).border_b_1().border_color(t.divider).child(pressable(t, this, line(8).id(key).items_start().px(8).py(6).mx(-8).rounded(radius.action).hover(s => s.bg(t.hover))
      .child(line(0).h(18).flex_none().child(markOf(t, icon, color)))
      .child(v_flex().flex_1().min_w(0).gap(2).child(line(8).w_full().child(text(t, last?.name ?? "Someone", "control", t.text).font_medium().min_w(0).truncate())
        .child(text(t, [item.channel, words, ...item.tickets].join(" · "), "small", t.muted).flex_1().min_w(0).truncate()).child(text(t, ago((answer && item.state !== "new" ? answer : last)?.at) || "", "small", t.muted).flex_none()))
        .child(text(t, one(last ? wordsOf(last) : "") || "This message has no text.", "small", t.secondary).truncate())
        .when(answer, el => el.child(line(4).w_full().child(uiIcon(t, "lead", 12, t.muted)).child(text(t, one(answer.text), "small", t.muted).min_w(0).truncate())))),
    key, (_, cx) => this.openTalk(id, cx), `${last?.name ?? "Someone"}, ${item.channel}, ${words}. Open the conversation`));
  }
  logRow(t, { entry, look: [icon, color, word] }, i) {
    const who = named(entry.who), at = this.entry(entry.connection), said = [who, entry.channel && channelName(at?.provider, entry.channel), entry.times > 1 && `${entry.times} times`].filter(Boolean).join(" · "), why = reasonOf(entry);
    return line(8).id("a2a-log-" + i).w_full().items_start().py(8).border_b_1().border_color(t.divider).child(line(0).h(18).flex_none().child(markOf(t, icon, color)))
      .child(v_flex().flex_1().min_w(0).gap(2).child(line(8).w_full().child(text(t, word, "control", t.text).flex_none()).child(text(t, said, "small", t.muted).flex_1().min_w(0).truncate()).child(text(t, ago(entry.at) || "", "small", t.muted).flex_none().tooltip(dateTime(entry.at))))
        .when(why, el => el.child(this.note(t, why, t.secondary))));
  }

  // ── One conversation ──
  conversation(t, narrow) {
    const { talkId: id, talk: item } = this, entry = this.list.find(row => row.id === item.connection), last = lastMessage(item), [icon, color, words] = standingOf(item), back = cx => this.back(cx), url = last?.url, askers = askersOf(item, entry), problem = this.problems.get(id);
    const from = this.entry() ? named(entry.name) || entry.id : "A2A", saving = this.writing > 0;
    const header = viewHeader(t, this, { title: crumbs(t, this, "a2a-back", from, id, back), back, right: [url && smallButton(t, this, "a2a-talk-open", narrow ? "Open" : `Open in ${service(item.provider)?.label ?? "the service"}`, (_, cx) => cx.open_url(url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: url }),
      !this.forgetting && smallButton(t, this, "a2a-forget", "Forget", (_, cx) => { this.forgetting = true; cx.notify(); }, "ghost")] });
    return { header, body: this.body(t, narrow, [
      v_flex().w_full().gap(4).child(text(t, `${last?.name ?? "Someone"} in ${item.channel}`, "title", t.text).font_semibold().whitespace_normal())
        .child(line(6).flex_wrap().child(markOf(t, icon, color)).child(text(t, words, "small", t.secondary)).children(item.tickets.map(ticket => smallButton(t, this, "a2a-ticket-" + ticket, ticket, (_, cx) => this.openTicket?.(ticket, cx), "secondary", null, { tip: "Open the ticket made from this conversation" }))))
        .child(this.note(t, askers.length ? `${names(askers)} can ask for changes to the project.` : `Your lead only ${entry?.rights.reply === "off" ? "reads" : "answers"} here. It changes nothing in the project.`)),
      this.forgetting && v_flex().w_full().gap(8).p(12).rounded(radius.card).bg(t.tile).child(this.note(t, `Forget ${id}? Its messages and answers leave this computer for good. What was sent stays ${item.provider ? `on ${service(item.provider).label}` : "there"}${item.tickets.length ? ", and its tickets stay on the Board" : ""}.`, t.text, "control"))
        .child(line(8).child(button(t, this, "a2a-forget-no", "Keep", (_, cx) => { this.forgetting = false; cx.notify(); }, "ghost")).child(button(t, this, "a2a-forget-yes", "Forget", saving ? null : (_, cx) => this.forget(cx), "danger-solid", null, { loading: saving }))),
      problem && this.note(t, problem, t.danger, "control").role("alert"),
      talkRows(t, this, id, item, this.act(item), { whole: this.wholeTalk, earlier: cx => { this.wholeTalk = true; cx.notify(); } })]) };
  }

  // ── More: what is set once ──
  progress(t, narrow, entry) {
    if (!mayReact(entry)) return [];
    const marks = this.flag(t, narrow, "a2a-react", { label: "Marks progress with emojis", hint: "Your lead can still use emojis in its replies when this is off.", on: entry.rights.react }, (on, cx) => this.right(cx, "react", on));
    if (!mayNotify(entry)) return [marks];
    const notices = this.flag(t, narrow, "a2a-notices", { label: "Says when it has a request", hint: "With a short message when the team is busy. Code writes it without using your plan.", on: entry.rights.notices }, (on, cx) => this.right(cx, "notices", on));
    return narrow ? [notices, marks] : [line(24).w_full().items_start().child(notices.flex_1().min_w(0)).child(marks.flex_1().min_w(0))];
  }
  others(t, narrow, entry, stuck) {
    const open = this.more || stuck, { id } = entry, checking = this.checking.has(id);
    return [groupHeader(t, this, "a2a-more", { label: "More", open, onToggle: (_, cx) => { this.more = !open; cx.notify(); } }).child(text(t, entry.provider === "discord" ? "Instructions, images, limits, token" : "Instructions, limits, token", "small", t.muted).flex_none()), ...open ? [
      div().h(12), ...this.told(t), ...this.fields.filter(f => f.other != null).map(f => this.conflict(t, f).mt(12)),
      ...settingRows(t, null, [
        mayPost(entry) && this.flag(t, narrow, "a2a-post", { label: "May start a message", hint: "In these channels, without being asked there.", on: entry.rights.post }, (on, cx) => this.right(cx, "post", on)),
        ...this.progress(t, narrow, entry),
        entry.provider === "discord" && mayReact(entry) && this.choice(t, narrow, "a2a-images", { label: "Images", hint: imagesWords(entry), value: entry.rights.files, options: IMAGES }, (files, cx) => this.setImages(cx, files)),
        entry.provider === "discord" && this.choice(t, narrow, "a2a-quiet", { label: "Quiet time", hint: "Your lead waits until nothing new comes, one minute at most.", value: entry.limits.quiet, options: quietChoices(entry.limits.quiet) },
          (quiet, cx) => this.change(cx, id, () => ({ limits: { quiet } }))),
        ...this.limits(t, narrow, entry),
        settingRow(t, { label: "What never leaves", hint: "Director stops an answer that holds a token, a password or a path of this computer. It is a net, not a guarantee: read what matters.", narrow }),
        settingRow(t, { label: "Check", hint: "Tries the token and each channel now.", narrow, control: smallButton(t, this, "a2a-check", "Check now", checking || !entry.enabled ? null : (_, cx) => this.check(cx, id), "secondary", null, { loading: checking }) }),
        ...this.rest(t, entry, narrow)])] : []];
  }
  // Private words for the lead. The command refuses a secret in them.
  told(t) {
    const wrong = this.wrong?.key === "instructions" && this.wrong.text;
    return this.section(t, "Instructions", "For your lead only: the tone, the subjects, what to ask for. They give nobody new rights, and win over a pinned message.", [
      v_flex().w_full().gap(6).pt(12).child(textarea(t, this, "a2a-instructions", { label: "Instructions", error: Boolean(wrong) })).when(wrong, el => el.child(this.note(t, wrong, t.danger).role("alert")))]);
  }
  picker(t, entry) {
    const { pick } = this, found = this.matches(), channels = pick.kind === "channels", typed = this.field("pick").value().trim(), known = found.some(row => row.id === typed);
    const id = /^(-?\d{5,}|[A-Z][A-Z0-9]{7,})$/.test(typed) && !known ? typed : null, name = row => channels ? channelName(entry.provider, row.name ?? row.id) : named(row.name) || row.id;
    const choice = (row, words, tag) => { const key = "a2a-found-" + row.id, take = (_, cx) => this.add(cx, row);
      return pressable(t, this, line(8).id(key).w_full().h(size.compactRow).px(8).rounded(radius.action).hover(s => s.bg(t.hover)).child(text(t, words, "control", t.text).min_w(0).truncate())
        .when(tag, el => el.child(text(t, tag, "small", t.muted).flex_none())).child(div().flex_1()).child(uiIcon(t, "plus", 14, t.muted)), key, take, "Add " + words); };
    const next = nextOf(entry), alone = channels && next?.step === "not_invited", { hidden } = pick;
    const unseen = channels && hidden > 0 && `${hidden} ${hidden === 1 ? "channel or thread is" : "channels or threads are"} not listed: the bot cannot read ${hidden === 1 ? "it" : "them"}. On Discord, give it View Channels and Read Message History there, then look again.`;
    const empty = alone ? next.text : channels ? entry.provider === "telegram" ? "Telegram names a group only once someone wrote in it. Write to the bot there, then look again." : "The bot sees no other channel. Invite it to one, then look again."
      : typed ? "Nobody found with this name. Paste their ID instead: the guide says where it is." : entry.channels.length ? "Nobody wrote there lately. Type a name, or paste an ID." : "Choose a channel first. Or paste an ID.";
    return v_flex().w_full().gap(4).py(8).border_b_1().border_color(t.divider)
      .child(line(4).w_full().child(div().flex_1().min_w(0).child(input(t, this, "a2a-pick", { label: channels ? "Search a channel" : "Search a person", icon: "search" })))
        .child(iconButton(t, this, "a2a-pick-again", uiIcon(t, "retry"), "Look again", pick.loading ? null : (_, cx) => { alone ? this.check(cx, entry.id) : this.look(cx); cx.notify(); }))
        .child(smallButton(t, this, "a2a-pick-done", "Done", (_, cx) => this.endPick(cx), "ghost")))
      .children([id && choice({ id, name: id }, id, "Add this ID"), ...found.slice(0, FOUND).map(row => choice(row, name(row), row.bot ? "Bot" : named(row.place))),
        pick.error && this.note(t, pick.error, t.danger).px(8).py(4),
        pick.loading && line(8).px(8).h(size.compactRow).child(statusIcon(t, "working", { label: "Working" })).child(this.note(t, channels ? "Looking for its channels…" : "Looking for people…")),
        !found.length && !id && !pick.loading && !pick.error && (alone || !unseen) && this.note(t, empty).px(8).py(4), !pick.loading && unseen && this.note(t, unseen).px(8).py(4), found.length > FOUND && this.note(t, `${found.length - FOUND} more. Type to narrow the list.`).px(8).py(4)].filter(Boolean));
  }
  limits(t, narrow, entry) {
    const number = (key, label, hint, unit) => settingRow(t, { label, hint, narrow, error: this.wrong?.key === key && this.wrong.text,
      control: line(8).child(line(0).w(64).child(input(t, this, "a2a-" + key, { label, error: this.wrong?.key === key }))).child(text(t, unit, "small", t.muted).flex_none().w(52)) });
    return [number("messages_hour", "Messages", `More of them wait for the next hour.${entry.people === "anyone" ? " Somebody who is not in your list has 5." : ""}`, "an hour"),
      entry.rights.reply !== "off" && number("replies_hour", "Replies", "Your lead waits after that.", "an hour"),
      entry.shared.length > 0 && number("requests_open", "Open requests", "In each channel where the first free team replies. Your team takes no other one until it has answered.", "at once"),
      number("every", "Looks for messages every", "Only while Director is open on this project.", "seconds")];
  }
  rest(t, entry, narrow) {
    const { id } = entry, name = named(entry.name) || id, saving = this.writing > 0;
    return [settingRow(t, { label: "Name", narrow, control: line(0).w(narrow ? "100%" : CONTROL).child(input(t, this, "a2a-name", { label: "Name" })) }),
      settingRow(t, { label: "Token", hint: entry.token_in === "private" ? "In Director's private store on this computer." : `${entry.token_env} in ${this.root}/.env`, narrow, error: entry.token === "missing" && "It is missing.",
        control: smallButton(t, this, "a2a-token-new", entry.token === "missing" ? "Add the token" : "Replace", (_, cx) => this.startForm(entry.provider, cx, entry)) }),
      this.removing ? settingRow(t, { label: `Remove ${name}?`, hint: "Its conversations are deleted from this computer. Its tickets stay. A token in .env stays there too.", narrow, control: line(8)
        .child(button(t, this, "a2a-remove-no", "Keep", (_, cx) => { this.removing = false; cx.notify(); }, "ghost")).child(button(t, this, "a2a-remove-yes", "Remove", saving ? null : (_, cx) => this.remove(cx), "danger-solid")) })
        : settingRow(t, { label: "Remove", hint: "Nobody can reach your lead through it any more.", narrow, control: button(t, this, "a2a-remove", "Remove", (_, cx) => { this.removing = true; cx.notify(); }, "danger") })];
  }
}
