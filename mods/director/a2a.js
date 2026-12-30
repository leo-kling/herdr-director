/*
 * The A2A page: who may reach the lead from Discord, Slack or Telegram, what waits for an answer, and what went out. Everything goes
 * through director-a2a, which checks the rights and owns the private file. A choice applies at once, without Save. A token only passes
 * through here. See CONTRACT.md, "A2A". Keep one A2aPart per bar. Call poll(cx) every 500 ms while the page shows (it reads one file every
 * 2 s and runs the command only when it changed), render(t, cx) and close().
 */
import { div } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import { settings } from "herdr";
import { buttonSize, radius, size } from "./director.js";
import { button, checkbox, createInput, crumbs, emptyState, iconButton, initControls, input, line, pressable, releaseControls, removeInput, segmented, select, settingGroup, settingRow, smallButton, statusIcon, syncControls, text, textarea, toggle, uiIcon } from "./components.js";
import { pageFrame, viewHeader } from "./shell.js";
import { CHANGED, GUIDE, PIN_TEXT, SERVICES, a2aCommand, a2aMessage, channelName, lastMessage, liveOf, named, nextOf, readA2a, readLive, requestsOf, rightsLine, rightsOf, safeUrl, service, setupTicket, waitingItems, whole } from "./a2a-model.js";
import { leaveReply, messageExcerpt, replyBox, replyBusy, replyTexts } from "./a2a-talk.js";
import { saveArgs, ticketCommand, ticketQueue } from "./ticket-model.js";
import { ago, dateTime } from "./terms.js";

const POLL_MS = 2000, CHECK_MS = 60000, NARROW = 600, FOUND = 8, LOG = 30, LOG_FIRST = 8, CONTROL = 280;
const FIELDS = ["name", "token", "env"]; // of the form
const NUMBERS = { tickets_hour: [1, 100], replies_hour: [1, 200], every: [5, 300], requests_open: [1, 20] };
const WORDS = 4000; // the longest instructions
const rows = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item === "object");
const LISTEN = [{ value: "mentions", label: "Mentions of the bot" }, { value: "all", label: "Every message" }];
const TEAMS = [{ id: "own", label: "For your team" }, { id: "shared", label: "Shared by teams" }];
const PEOPLE = [{ value: "listed", label: "People I choose" }, { value: "anyone", label: "Anyone there" }];
const PLACES = [{ value: "env_file", label: "In .env" }, { value: "private", label: "In Director" }];
const REPLIES = [{ value: "off", label: "No" }, { value: "ask", label: "I send each one" }, { value: "on", label: "On its own" }];
const REPLY_HINT = { off: "Messages become tickets, and nothing goes back.", ask: "The reply is a draft here and on its ticket until you press Send.", on: "Replies go out at once, under the name of the bot." };
// What the user does at the service, or with the token: a connection shows it apart, with its buttons. The other steps are on its page already.
const HELPED = ["no_token", "token_refused", "not_invited", "intent_off", "scopes_missing", "privacy_on", "webhook_set", "channel_closed", "threads_off"], BROKEN = ["no_token", "token_refused", "unreachable", "channel_closed"];
const DID = {
  received: ["reply", "secondary", "Received"], refused: ["shield", "muted", "Not taken"], skipped: ["minus", "muted", "Left alone"], held: ["clock", "secondary", "Waits for the next hour"],
  returned: ["reply", "secondary", "Given back"], draft: ["note", "secondary", "Draft written"], sent: ["check", "working", "Sent"], post: ["check", "working", "Started a message"], failed: ["error", "danger", "Failed"],
};

export class A2aPart {
  // owner: the Herdr view this page is drawn in. root: the main checkout. openTicket(id, cx).
  constructor(root, owner, { openTicket } = {}) {
    Object.assign(this, { root, owner, openTicket, view: "list", list: null, data: null, log: [], error: null, form: null, pick: null, openId: null, removing: false, allLog: false,
      services: null, env: null, writing: 0, writes: 0, checking: new Set(), problems: new Map(), reports: new Map(), asked: null }); // reports: what the last check found, by connection
  }
  init(cx) {
    this.scroll = ScrollHandle.new();
    initControls(this, cx, [], true);
  }
  close() {
    this.closed = true;
    if (!this.directorFocus) return;
    this.clearToken();
    releaseControls(this);
    this.scroll.release();
    this.directorFocus = this.scroll = this.form = this.fields = this.pick = null;
  }
  get act() { return { root: this.root, gone: () => Boolean(this.closed), done: cx => this.closed ? null : this.read(cx) }; }
  // A project switch waits for this.
  get busy() { return Boolean(this.writing || this.asked?.sending || this.form?.saving || this.form && this.typed || replyBusy(this)); }
  get typed() { return FIELDS.some(key => this.field(key)?.value() !== this.form.start[key]); }
  get texts() { return this.directorFocus ? [...this.form && this.typed ? [[this.root + "\nnew", "changed"]] : [], ...replyTexts(this, this.root)] : []; }
  field(key) { return this.directorInputs?.get("a2a-" + key); }
  entry(id = this.openId) { return this.list?.find(row => row.id === id); }

  pageKeys() { return { escape: cx => this.escape(cx), ...(this.form && { "mod-enter": cx => this.submit(cx) }) }; }
  pageCommands() {
    return this.list && this.view === "list" ? SERVICES.map(({ id, label }) => ({ id: "a2a-add-" + id, label: `Connect ${label}`, icon: id, section: "A2A", keywords: "bot add connection", run: cx => this.startForm(id, cx) })) : [];
  }
  escape(cx) {
    if (leaveReply(this, this.owner.keys)) return;
    if (this.form?.saving) return;
    if (this.form && this.typed && !this.form.hold) { this.form.hold = true; cx.notify(); return; }
    if (this.pick) return this.endPick(cx);
    if (this.view === "list") return false;
    this.back(cx);
  }
  back(cx) { this.form?.id ? this.openOne(this.form.id, cx) : this.leaveFields(cx, () => this.show("list", cx)); }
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
    for (const key of [...FIELDS, "pick", "instructions", ...Object.keys(NUMBERS)]) removeInput(this, "a2a-" + key);
    Object.assign(this, { view, openId: id, form: null, pick: null, removing: false, adding: false, wrong: null, asked: this.asked?.sending ? this.asked : null });
    this.scroll?.scroll_to_item(0);
    this.owner.keys?.focus();
    cx.notify();
  }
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
    if (!again && this.list && found === this.data && live === this.live) return;
    try {
      const some = found?.connections.length > 0;
      const [out, log] = some ? await Promise.all([a2aCommand(this.root, ["list"]), a2aCommand(this.root, ["log", "--limit", String(LOG)]).catch(() => null)]) : [];
      if (writes !== this.writes) { this.lastAt = null; return; } // a choice made meanwhile is newer
      this.list = rows(out?.connections).map(whole);
      this.revision = out?.revision;
      if (this.entry()) for (const field of this.fields ?? []) field.refresh(this.entry());
      this.log = rows(log?.entries);
      this.error = null;
    } catch (e) { this.error = a2aMessage(e); this.list ??= found ? null : []; }
    this.live = live;
    this.data = found; // the same file gives the same answer: wait for a change or Try again
    if (this.view === "one" && this.list && !this.entry()) this.show("list", cx);
    cx.notify();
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
  /* patch(connection) gives what changes: { listen: "all" }. It is worked out again on what is saved now, so that a choice made elsewhere
   * meanwhile is never undone by this one. */
  change(cx, id, patch) {
    const entry = this.entry(id);
    Object.assign(entry, whole({ ...entry, ...patch(entry) })); // the control moves now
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
    return { path: typeof env?.path === "string" ? env.path : `${this.root}/.env`, name, open: file && (env?.state === "not_ignored" || form.asks === "ignore"),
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
    if (added) this.check(cx, id); // says at once what the bot lacks in a new channel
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
  // mark: the text that the page showed. Null: follow no pinned text there.
  followPin(cx, { channel, state }, mark) {
    const id = this.openId, at = key => this.directorFocus?.get(`a2a-pin-${channel}-${key}`);
    // The button that was pressed goes away: the keyboard stays on the card, or goes back to the page when the card leaves too.
    if (["use", "stop"].some(key => at(key)?.is_focused?.())) ((state !== "gone" && at("open")) || this.owner.keys)?.focus();
    this.write(cx, id, () => a2aCommand(this.root, ["pin", id, `--channel=${channel}`, mark ? `--accept=${mark}` : "--drop"]));
  }
  drop(cx, key, id) {
    const without = rights => ({ ...rights, work: rights.work.filter(other => other !== id) }); // who leaves the list keeps no right
    this.change(cx, this.openId, entry => ({ [key]: entry[key].filter(row => row.id !== id), ...(key === "channels" && entry.shared.includes(id) && { shared: entry.shared.filter(other => other !== id) }), ...(key === "allowed" && entry.rights.work.includes(id) && { rights: without(entry.rights) }) }));
  }
  right(cx, key, value) { this.change(cx, this.openId, entry => ({ rights: { ...entry.rights, [key]: value } })); }
  mayWork(cx, id, on) { this.change(cx, this.openId, entry => ({ rights: { ...entry.rights, work: [...entry.rights.work.filter(other => other !== id), ...(on ? [id] : [])] } })); }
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
    const label = { name: "Name", instructions: "Instructions", tickets_hour: "New tickets", replies_hour: "Replies", requests_open: "Open requests", every: "Time between looks" }[key];
    return v_flex().w_full().gap(6).child(this.note(t, label + " changed in another window. Your edit is still in the field.", t.attention).role("alert"))
      .child(this.note(t, "Saved value · " + (other || "(empty)"), t.text, "control"))
      .child(line(8).child(smallButton(t, this, `a2a-${key}-saved`, "Use saved", choose(false)))
        .child(smallButton(t, this, `a2a-${key}-mine`, "Save mine", choose(true))));
  }
  openOne(id, cx) {
    this.show("one", cx, id);
    this.startFields(this.entry());
  }

  // ── Drawing ──
  render(t, cx) {
    const narrow = (this.width || 960) < NARROW;
    const parts = !this.directorFocus || !this.list ? { header: viewHeader(t, this, {}), body: this.error ? emptyState(t, { icon: "a2a", title: "A2A cannot be read", text: this.error, action: this.again(t) })
      : text(t, "Loading…", "control", t.muted).p(24) }
      : this.view === "form" ? this.connect(t, narrow) : this.view === "one" && this.entry() ? this.one(t, narrow) : this.list.length || this.data?.items.size ? this.main(t, narrow) : this.welcome(t, narrow);
    const root = pageFrame(t, this, parts).id("a2a-page").on_size_change(({ width }, cx) => {
      const logical = Math.round(width / (settings().zoom || 1));
      if (this.width !== logical) { this.width = logical; cx.notify(); }
    });
    syncControls(this, cx);
    return root;
  }
  again(t) { return smallButton(t, this, "a2a-again", "Try again", (_, cx) => this.retry(cx)); }
  note(t, words, color = t.muted, step = "small") { return text(t, words, step, color).min_w(0).whitespace_normal(); }
  body(t, narrow, children) {
    return v_flex().id("a2a-scroll").flex_1().w_full().min_h(0).track_scroll(this.scroll).overflow_y_scrollbar()
      .child(v_flex().w_full().max_w(size.readMax + 64).mx("auto").flex_none().px(narrow ? 16 : 32).pt(narrow ? 16 : 24).pb(32).gap(28).children(children.filter(Boolean)));
  }
  section(t, title, hint, children, action) {
    return v_flex().w_full().min_w(0).flex_none().child(line(12).w_full().items_end().pb(8).border_b_1().border_color(t.divider)
      .child(v_flex().flex_1().min_w(0).gap(4).child(text(t, title, "section", t.text).font_semibold().role("heading")).when(hint, el => el.child(this.note(t, hint)))).when(action, el => el.child(action)))
      .children(children.filter(Boolean));
  }
  guideButton(t, id, label = "Guide") {
    const url = this.guide(id);
    return smallButton(t, this, "a2a-guide" + (id ? "-" + id : ""), label, (_, cx) => cx.open_url(url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: url });
  }
  failure(t) { return this.error && line(12).w_full().px(12).py(8).rounded(radius.card).bg(t.tile).role("alert").child(this.note(t, this.error, t.danger).flex_1()).child(this.again(t)); }

  // ── Nothing connected yet ──
  welcome(t, narrow) {
    return { header: viewHeader(t, this, { right: [this.guideButton(t)] }), body: this.body(t, narrow, [this.failure(t),
      v_flex().gap(4).child(text(t, "Let people and their agents write to your lead", "title", t.text).font_semibold().whitespace_normal())
        .child(this.note(t, "Connect a bot. A message for it becomes a ticket, and your lead answers. You choose the channels, the people and what they may ask. Until then, nobody can reach your project.", t.secondary, "control")),
      this.catalog(t, "Choose a service"),
      this.note(t, "It works while Director is open on this project. A message costs nothing until it passes your rules.")]) };
  }
  catalog(t, title) {
    return this.section(t, title, "You never made a bot? Your lead can do it with you, or a guide names each button.", SERVICES.map(({ id, label, hint }, i) => line(12).w_full().min_h(56).py(8).when(i < SERVICES.length - 1, el => el.border_b_1().border_color(t.divider))
      .child(uiIcon(t, id, 20, t.text)).child(v_flex().flex_1().min_w(0).gap(2).child(text(t, label, "control", t.text).font_medium()).child(this.note(t, hint)))
      .child(smallButton(t, this, "a2a-add-" + id, "Connect", (_, cx) => this.startForm(id, cx)).accessibility_label("Connect " + label))));
  }

  // ── The page ──
  main(t, narrow) {
    const { drafts, fresh } = waitingItems(this.data), log = this.allLog ? this.log : this.log.slice(0, LOG_FIRST);
    const adding = this.adding || !this.list.length;
    return { header: viewHeader(t, this, { count: this.list.length ? `${this.list.length} connection${this.list.length === 1 ? "" : "s"}` : null, right: [this.guideButton(t),
      iconButton(t, this, "a2a-add", uiIcon(t, "plus"), "Connect a bot", (_, cx) => { this.adding = !this.adding; cx.notify(); }, { active: Boolean(this.adding) })] }),
    body: this.body(t, narrow, [this.failure(t), adding && this.catalog(t, "Connect a bot"),
      drafts.length > 0 && this.section(t, "Replies for you to send", "", drafts.map(({ id, item }, i) => this.draftRow(t, id, item, i === 0))),
      fresh.length > 0 && this.section(t, "Waiting for your lead", "", fresh.map(({ id, item }, i) => this.waitingRow(t, id, item, i === fresh.length - 1))),
      this.list.length > 0 && this.section(t, "Connections", "", this.list.map((entry, i) => this.connection(t, entry, i === this.list.length - 1))),
      log.length > 0 && this.section(t, "What happened", "", [...log.map((entry, i) => this.logRow(t, entry, i, narrow)), !this.allLog && this.log.length > LOG_FIRST && line(0).pt(4)
        .child(smallButton(t, this, "a2a-log-more", `Show ${this.log.length - LOG_FIRST} more`, (_, cx) => { this.allLog = true; cx.notify(); }, "ghost").ml(-6))])]) };
  }
  from(t, id, item) {
    const last = lastMessage(item);
    return line(8).w_full().min_w(0).child(uiIcon(t, item.provider ?? "a2a", 16, t.secondary)).child(text(t, last?.name ?? "Someone", "control", t.text).font_medium().min_w(0).truncate())
      .child(text(t, [item.channel, ago(last?.at)].filter(Boolean).join(" · "), "small", t.muted).flex_1().min_w(0).truncate().tooltip(dateTime(last?.at)))
      .child(smallButton(t, this, "a2a-ticket-" + id, id, (_, cx) => this.openTicket?.(id, cx), "ghost", null, { tip: "Open the ticket and the whole conversation" }));
  }
  draftRow(t, id, item, first) {
    return v_flex().id("a2a-row-" + id).w_full().gap(8).pt(12).pb(4).child(this.from(t, id, item)).child(messageExcerpt(t, item, true)).child(replyBox(t, this, id, item, this.act, { main: first }));
  }
  waitingRow(t, id, item, last) {
    return v_flex().id("a2a-row-" + id).w_full().gap(2).py(8).when(!last, el => el.border_b_1().border_color(t.divider)).child(this.from(t, id, item)).child(messageExcerpt(t, item))
      .when(item.draft?.stale, el => el.child(replyBox(t, this, id, item, this.act)));
  }
  // One connection in words. The color only repeats them.
  stateOf(entry) {
    const { id } = entry, problem = this.problems.get(id);
    if (this.checking.has(id)) return { tone: "secondary", text: "Checking…", busy: true };
    if (problem) return { tone: "danger", text: problem };
    if (!entry.enabled) return { tone: "muted", text: "Off. Nothing is read or sent" };
    const next = nextOf(entry);
    if (next && !["ready", "unchecked"].includes(next.step)) return { tone: BROKEN.includes(next.step) ? "danger" : "attention", text: next.text };
    if (entry.state === "failed") return { tone: "danger", text: named(entry.error, 200) || "Does not work" };
    const most = entry.limits.tickets_hour;
    if (entry.held > 0) return { tone: "attention", text: `${most} ticket${most === 1 ? "" : "s"} this hour, your limit. ${entry.held} message${entry.held === 1 ? " waits" : "s wait"} for the next hour` };
    const looked = ago(entry.looked_at ?? entry.checked_at);
    if (entry.state !== "ok") return { tone: "muted", text: "Not checked yet" };
    // One channel of several cannot be read: the rest works.
    return entry.error ? { tone: "attention", text: named(entry.error, 200) } : { tone: "working", text: ["Works", requestsOf(entry), liveOf(entry), looked && `looked ${looked}`].filter(Boolean).join(" · ") };
  }
  status(t, entry) {
    const state = this.stateOf(entry);
    return line(6).w_full().min_w(0).items_start().child(line(0).h(16).flex_none().child(state.busy ? statusIcon(t, "working", { label: "Working" }) : div().size(6).rounded_full().bg(t[state.tone])))
      .child(this.note(t, state.text, state.tone === "working" ? t.secondary : t[state.tone]).flex_1());
  }
  connection(t, entry, last) {
    const { id } = entry, key = "a2a-connection-" + id, open = (_, cx) => this.openOne(id, cx), where = entry.channels.map(channel => channelName(entry.provider, channel.name ?? channel.id)).join(", ");
    const about = line(12).id(key).flex_1().min_w(0).items_start().px(8).py(6).mx(-8).rounded(radius.action).hover(s => s.bg(t.hover))
      .child(uiIcon(t, service(entry.provider)?.id ?? "a2a", 20, entry.enabled ? t.text : t.muted))
      .child(v_flex().flex_1().min_w(0).gap(2).child(line(8).min_w(0).child(text(t, named(entry.name) || id, "control", entry.enabled ? t.text : t.secondary).font_medium().flex_none().max_w("60%").truncate())
        .when(where, el => el.child(text(t, where, "small", t.muted).flex_1().min_w(0).truncate().tooltip(where))))
        .child(this.status(t, entry)).child(this.note(t, rightsLine(entry))));
    return line(12).w_full().py(6).when(!last, el => el.border_b_1().border_color(t.divider)).child(pressable(t, this, about, key, open, `${entry.name}. Open`))
      .child(toggle(t, key + "-on", `${entry.name}, on`, entry.enabled, (on, cx) => this.flip(cx, id, on), false, true));
  }
  logRow(t, entry, i, narrow) {
    const [icon, color, word] = DID[entry.what] ?? ["clock", "muted", named(entry.what) || "Event"], who = named(entry.who || entry.id), at = this.entry(entry.connection), provider = at?.provider ?? entry.provider;
    const said = [word + (entry.times > 1 ? ` ${entry.times} times` : "") + (who ? entry.what === "sent" ? ` to ${who}` : ` from ${who}` : ""), entry.channel && channelName(provider, entry.channel), entry.why && named(entry.why, 200)].filter(Boolean).join(" · ");
    return line(8).id("a2a-log-" + i).w_full().min_h(28).child(icon === "error" ? statusIcon(t, "error") : uiIcon(t, icon, 14, t[color])).child(text(t, said, "small", t.secondary).flex_1().min_w(0).truncate().tooltip(said))
      .when(/^T-\d+$/.test(entry.ticket ?? ""), el => el.child(smallButton(t, this, "a2a-log-ticket-" + i, entry.ticket, (_, cx) => this.openTicket?.(entry.ticket, cx), "ghost")))
      .when(!narrow, el => el.child(text(t, ago(entry.at) || "", "small", t.muted).flex_none().tooltip(dateTime(entry.at))));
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
        v_flex().w_full().gap(20).child(this.section(t, "2. Give its token to Director", "", [this.tokenFields(t, narrow)])).child(this.formEnd(t, "Save and check"))]) };
  }
  needs(t, at) {
    const rights = this.about(at.id)?.rights;
    return v_flex().w_full().gap(6).child(line(8).child(uiIcon(t, at.id, 20, t.text)).child(text(t, `Connect ${at.label}`, "title", t.text).font_semibold()))
      .child(this.note(t, `Make a bot on ${at.label}, then give its token to Director. Next, Director gives you the link that invites it, and you choose where it listens and to whom.`, t.secondary, "control"))
      .when(Array.isArray(rights) && rights.length, el => el.child(this.note(t, `The bot needs: ${rights.map(right => named(right?.name, 80)).filter(Boolean).join(", ")}.`)));
  }
  // The two ways to make a bot. Each says what happens before it starts.
  ways(t, at, narrow) {
    const create = this.about(at.id)?.create, url = safeUrl(create?.url);
    return this.section(t, "1. Make the bot", "Skip this if you have its token.", [settingGroup(t, null, [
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
  // What to do now for a bot that is not ready, with the page to open and the two ways again.
  nextCard(t, entry) {
    const next = nextOf(entry), checking = this.checking.has(entry.id), asked = this.askedLine(t);
    if (!next || !HELPED.includes(next.step)) return null;
    const token = ["no_token", "token_refused"].includes(next.step);
    return v_flex().id("a2a-next").w_full().flex_none().gap(8).p(12).rounded(radius.card).bg(t.tile).child(line(6).child(statusIcon(t, "warning")).child(text(t, "Next step", "control", t.text).font_medium()))
      .child(this.note(t, next.text, t.text, "control"))
      .child(line(8).flex_wrap()
        .when(next.link, el => el.child(smallButton(t, this, "a2a-next-link", next.link.label, (_, cx) => cx.open_url(next.link.url), "secondary", uiIcon(t, "external", 12, t.muted), { tip: next.link.url })))
        .child(token ? smallButton(t, this, "a2a-next-token", next.step === "no_token" ? "Enter the token" : "Replace the token", (_, cx) => this.startForm(entry.provider, cx, entry), "secondary")
          : smallButton(t, this, "a2a-next-check", checking ? "Checking…" : "Check again", (_, cx) => this.goOn(cx, entry.id), "secondary"))
        .child(this.askButton(t, entry.provider, entry.id)))
      .when(asked, el => el.child(typeof asked === "string" ? this.note(t, asked, t.danger).role("alert") : asked));
  }
  tokenFields(t, narrow) {
    const { form } = this, wrong = key => form.error?.field === key && form.error.text, env = this.envNow(), wide = el => narrow ? el.w_full() : el.w(CONTROL), used = env.there && !form.replace, found = this.found();
    const box = (key, label, look) => wide(line(0)).child(input(t, this, "a2a-" + key, { label, error: Boolean(wrong(key)), ...look }));
    return settingGroup(t, null, [
      !form.id && settingRow(t, { label: "Name", narrow, error: wrong("name"), control: box("name", "Name") }),
      !used && settingRow(t, { label: "Token of the bot", hint: "Director never shows it again.", narrow, error: wrong("token"), control: box("token", "Token of the bot") }),
      this.choice(t, narrow, "a2a-place", { label: "Keep the token", value: form.place, disabled: form.saving, options: PLACES, error: env.shut || wrong("place"),
        hint: form.place === "env_file" ? `In ${env.path}, at the root of the project.` : "In Director's private store on this computer. Nothing is written in the project." },
      place => { Object.assign(form, { place, error: null }); }),
      form.place === "env_file" && settingRow(t, { label: "Its name there", narrow, error: wrong("env"), hint: env.there ? `${env.name} is already in this file.` : "", control: box("env", "Its name in .env", { mono: true }) }),
      found.some(name => name !== env.name) && settingRow(t, { label: "Already in .env", narrow, hint: `These look like the token of a ${service(form.provider).label} bot. Director shows their names, never the tokens.`,
        control: line(4).flex_wrap().children(found.slice(0, 4).map(name => smallButton(t, this, "a2a-found-env-" + name, name, form.saving || name === env.name ? null : (_, cx) => { this.takeName(name); cx.notify(); },
          "secondary", name === env.name ? uiIcon(t, "check", 12, t.text) : null, { tip: `Use ${name}` }))) }),
      env.there && this.flag(t, narrow, "a2a-replace", { label: "Replace it", on: form.replace, disabled: form.saving,
        hint: form.replace ? "The token you paste takes its place." : "Off: Director uses the one that is there." }, on => { form.replace = on; form.error = null; }),
      env.open && settingRow(t, { label: "Git does not ignore .env here", hint: "Director adds /.env to .git/info/exclude, a list on this computer only, so that the token is never committed.", narrow, error: wrong("ignore"),
        control: checkbox(t, this, "a2a-ignore", { label: "Ignore .env", checked: form.ignore, disabled: form.saving, onChange: on => { form.ignore = on; form.error = null; } }) })]);
  }
  formEnd(t, label) {
    const { form } = this, { saving, error } = form;
    return v_flex().w_full().gap(12).child(this.note(t, "Director applies the rights you choose. An agent that runs without a sandbox could still read a token on this computer."))
      .when(form.hold && this.typed, el => el.child(this.note(t, "Press Esc again to drop what you typed.", t.attention, "control").role("alert")))
      .when(error && !error.field, el => el.child(this.note(t, error.text, t.danger, "control").role("alert")))
      .child(line(8).child(button(t, this, "a2a-save", saving ? "Saving" : label, saving ? null : (_, cx) => this.submit(cx), "primary", null, { loading: saving }))
        .child(button(t, this, "a2a-cancel", "Cancel", saving ? null : (_, cx) => this.back(cx), "ghost")));
  }

  // ── One connection: where it listens, to whom, and what they may do ──
  one(t, narrow) {
    const entry = this.entry(), at = service(entry.provider), { id } = entry, checking = this.checking.has(id), name = named(entry.name) || id, back = cx => this.form ? this.escape(cx) : this.back(cx);
    const header = viewHeader(t, this, { title: crumbs(t, this, "a2a-back", "A2A", name, back), back, right: [!narrow && this.guideButton(t, entry.provider),
      button(t, this, "a2a-check", "Check", checking || !entry.enabled ? null : (_, cx) => this.check(cx, id), "ghost", null, { loading: checking, tip: "Try the token and each channel now" }),
      toggle(t, "a2a-on", `${name}, on`, entry.enabled, (on, cx) => this.flip(cx, id, on), false, true)] });
    if (this.form) return { header, body: this.body(t, narrow, [this.section(t, "Another token", `For ${name}.`, [this.tokenFields(t, narrow)]), this.formEnd(t, "Replace the token")]) };
    const card = this.nextCard(t, entry), problems = (this.reports.get(id) ?? []).filter(said => said !== entry.next?.text);
    return { header, body: this.body(t, narrow, [
      v_flex().w_full().gap(8).child(line(8).child(uiIcon(t, at?.id ?? "a2a", 20, t.text)).child(text(t, name, "title", t.text).font_semibold().min_w(0).truncate())).when(!card || checking || this.problems.has(id) || !entry.enabled, el => el.child(this.status(t, entry)))
        .children(problems.map(said => line(6).items_start().child(line(0).h(16).flex_none().child(statusIcon(t, "warning"))).child(this.note(t, named(said, 300), t.text).flex_1()))),
      card,
      this.chosen(t, entry, "channels", "Channels", entry.provider === "discord" ? "Other channels are never handled. In a channel shared by teams, the first free team takes each request." : "Other channels are never handled."),
      ...entry.pins.map(pin => this.pinned(t, pin)),
      settingGroup(t, null, [
        this.choice(t, narrow, "a2a-listen", { label: "It reads", value: entry.listen, options: LISTEN,
          hint: entry.shared.length ? "In a shared channel, a request needs no mention." : entry.listen === "all" ? "Each message of these channels can become a ticket." : "The other messages are left alone." }, (listen, cx) => this.change(cx, id, () => ({ listen }))),
        this.choice(t, narrow, "a2a-people", { label: "Who may write", value: entry.people, options: PEOPLE,
          hint: entry.people === "anyone" ? "Everyone who can write in these channels reaches your lead." : "A message from someone else is left alone." }, (people, cx) => this.change(cx, id, () => ({ people })))]),
      this.chosen(t, entry, "allowed", "People", "Asking for changes means that your lead can have code written for them, within your Autonomy settings."),
      settingGroup(t, "Your lead", [
        this.choice(t, narrow, "a2a-reply", { label: "May reply", hint: REPLY_HINT[entry.rights.reply], value: entry.rights.reply, options: REPLIES }, (reply, cx) => this.right(cx, "reply", reply)),
        this.flag(t, narrow, "a2a-post", { label: "May start a message", hint: "In these channels, without being asked there.", on: entry.rights.post }, (on, cx) => this.right(cx, "post", on)),
        this.flag(t, narrow, "a2a-react", { label: "Marks the messages it took", hint: "With a reaction, and another one when the ticket is done.", on: entry.rights.react },
          (on, cx) => this.right(cx, "react", on))]),
      this.told(t), ...this.fields.filter(f => f.other != null).map(f => this.conflict(t, f)), this.summary(t, entry), this.limits(t, narrow, entry), this.rest(t, entry, narrow)]) };
  }
  // The same rights, as sentences: what this connection may do now.
  summary(t, entry) {
    return v_flex().id("a2a-summary").w_full().flex_none().gap(8).p(12).rounded(radius.card).bg(t.tile).child(text(t, "What it may do now", "control", t.text).font_medium())
      .children(rightsOf(entry).map(([on, words]) => line(8).items_start()
        .child(line(0).h(18).flex_none().child(uiIcon(t, on ? "check" : "minus", 14, on ? t.text : t.muted))).child(this.note(t, words, on ? t.text : t.secondary, "control").flex_1())));
  }
  // Private words for the lead. The command refuses a secret in them.
  told(t) {
    const wrong = this.wrong?.key === "instructions" && this.wrong.text;
    return this.section(t, "Instructions", "For your lead only: the tone, the subjects, what to ask for. They give no right, and win over a pinned message.", [
      v_flex().w_full().gap(6).pt(12).child(textarea(t, this, "a2a-instructions", { label: "Instructions", error: Boolean(wrong) })).when(wrong, el => el.child(this.note(t, wrong, t.danger).role("alert")))]);
  }
  // The pinned message of a shared channel. The lead follows a text only once the user accepted it.
  pinned(t, pin) {
    const { state, channel } = pin, room = channelName("discord", pin.name), id = "a2a-pin-" + channel, url = safeUrl(pin.url), waits = ["new", "changed"].includes(state), who = named(pin.author) || "somebody";
    const lines = (words, color) => String(words ?? "").split("\n").map(part => part.trim() ? this.note(t, part, color, "control") : div().flex_none().h(6));
    const said = { none: `No pinned message in ${room} from somebody of your list. One can say how the channel works, to people and to agents.`, new: `Pinned by ${who}. Your lead follows it only if you accept it.`,
      changed: `${who} changed it. Until you accept the new text, your lead follows the one from before.`, accepted: `Your lead follows this text, pinned by ${who}.`, gone: "It is no longer pinned. Your lead still follows the text that you accepted." }[state] ?? "";
    const act = (key, label, run, variant = "secondary") => smallButton(t, this, `${id}-${key}`, label, (_, cx) => run(cx), variant);
    return v_flex().id(id).w_full().flex_none().gap(8).p(12).rounded(radius.card).border_1().border_color(t.divider)
      .child(line(8).w_full().child(uiIcon(t, "pin", 16, waits ? t.action : t.secondary)).child(text(t, `Pinned message of ${room}`, "control", t.text).font_medium().flex_1().min_w(0).truncate())
        .when(url, el => el.child(smallButton(t, this, id + "-open", "Open in Discord", (_, cx) => cx.open_url(url), "ghost", uiIcon(t, "external", 12, t.muted), { tip: url }))))
      .child(this.note(t, said, waits ? t.text : t.muted))
      .children(state === "changed" ? rows((pin.changes ?? []).map(([sign, words]) => ({ sign, words }))).map(({ sign, words }) => line(8).w_full().items_start()
        .child(text(t, { "+": "New", "-": "Before" }[sign] ?? "", "small", t.muted).flex_none().w(44)).child(this.note(t, words || " ", sign === " " ? t.muted : t.text, "control").flex_1().when(sign === "-", el => el.line_through())))
        : lines(state === "gone" ? pin.accepted : pin.text, t.secondary))
      .child(line(8).flex_wrap().when(waits, el => el.child(act("use", state === "changed" ? "Use the new text" : "Use this text", cx => this.followPin(cx, pin, pin.mark))))
        .when(pin.accepted, el => el.child(act("stop", "Stop following it", cx => this.followPin(cx, pin, null), "ghost")))
        .when(state === "none", el => el.child(act("copy", this.copied === channel ? "Copied" : "Copy a text to pin", cx => { cx.write_to_clipboard(PIN_TEXT); this.copied = channel; cx.notify(); }))));
  }
  chosen(t, entry, key, title, hint) {
    const channels = key === "channels", kind = channels ? "channels" : "people", picking = this.pick?.kind === kind, list = entry[key];
    const action = !picking && smallButton(t, this, "a2a-pick-" + kind, channels ? "Add a channel" : "Add someone", (_, cx) => this.startPick(kind, cx), "secondary", uiIcon(t, "plus", buttonSize.smallIcon));
    const drop = (row, name) => iconButton(t, this, `a2a-drop-${key}-${row.id}`, uiIcon(t, "close", buttonSize.smallIcon), `Remove ${name}`, (_, cx) => this.drop(cx, key, row.id), { small: true });
    return this.section(t, title, list.length || channels ? hint : "", [picking && this.picker(t, entry), ...list.map(row => {
      const name = channels ? channelName(entry.provider, row.name ?? row.id) : named(row.name) || String(row.id);
      return line(8).id(`a2a-${key}-${row.id}`).w_full().min_h(40).border_b_1().border_color(t.divider).child(text(t, name, "control", t.text).flex_1().min_w(0).truncate().tooltip(`${name}\n${row.id}`))
        .when(channels && entry.provider === "discord", el => el.child(select(t, this, `a2a-team-${row.id}`, { label: `Who takes the requests of ${name}`, value: entry.shared.includes(row.id) ? "shared" : "own", width: 160,
          items: TEAMS, onPick: (item, cx) => this.share(cx, row.id, item.id === "shared") })))
        .when(!channels, el => el.child(select(t, this, `a2a-may-${row.id}`, { label: `What ${name} may ask`, value: entry.rights.work.includes(row.id) ? "work" : "answer", width: 184,
          items: [{ id: "answer", label: "Gets answers" }, { id: "work", label: "Can ask for changes" }], onPick: (item, cx) => this.mayWork(cx, row.id, item.id === "work") }))).child(drop(row, name));
    }), !list.length && !picking && this.note(t, channels ? "None yet. The bot reads nothing." : entry.people === "anyone" ? "Nobody has more rights than the others." : "Nobody yet. Every message is left alone.").py(12)], action);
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
      control: line(8).child(line(0).w(64).child(input(t, this, "a2a-" + key, { label, error: this.wrong?.key === key }))).child(text(t, unit, "small", t.muted).flex_none()) });
    return settingGroup(t, "Limits", [number("tickets_hour", "New tickets", "More messages wait for the next hour.", "an hour"), number("replies_hour", "Replies", "Your lead waits after that.", "an hour"),
      entry.shared.length > 0 && number("requests_open", "Open requests", "In each shared channel. Your team takes no other one until it closes a ticket.", "at once"),
      number("every", "Looks for messages every", "Only while Director is open on this project.", "seconds")]);
  }
  rest(t, entry, narrow) {
    const { id } = entry, name = named(entry.name) || id, saving = this.writing > 0;
    return settingGroup(t, "This connection", [settingRow(t, { label: "Name", narrow, control: line(0).w(narrow ? "100%" : CONTROL).child(input(t, this, "a2a-name", { label: "Name" })) }),
      settingRow(t, { label: "Token", hint: entry.token_in === "private" ? "In Director's private store on this computer." : `${entry.token_env} in ${this.root}/.env`, narrow, error: entry.token === "missing" && "It is missing.",
        control: smallButton(t, this, "a2a-token-new", entry.token === "missing" ? "Add the token" : "Replace", (_, cx) => this.startForm(entry.provider, cx, entry)) }),
      this.removing ? settingRow(t, { label: `Remove ${name}?`, hint: "Its tickets stay. A token in .env stays there too.", narrow, control: line(8)
        .child(button(t, this, "a2a-remove-no", "Keep", (_, cx) => { this.removing = false; cx.notify(); }, "ghost")).child(button(t, this, "a2a-remove-yes", "Remove", saving ? null : (_, cx) => this.remove(cx), "danger-solid")) })
        : settingRow(t, { label: "Remove", hint: "Nobody can reach your lead through it any more.", narrow, control: button(t, this, "a2a-remove", "Remove", (_, cx) => { this.removing = true; cx.notify(); }, "danger") })]);
  }
}
