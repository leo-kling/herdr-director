/*
 * Settings → Connections: the outside tools Director can use, in every project. See CONTRACT.md, "Connections".
 * director-connect stores, checks and calls them. This file runs it and draws what it says. A change applies at once,
 * without Save. A secret only passes through here: typed, written to a private file for the command, then forgotten.
 */
import { div } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import { appHome, exec, writeTextFile } from "herdr";
import { ago } from "./terms.js";
import { buttonSize, radius } from "./director.js";
import { splitCommand } from "./agents.js";
import { button, createInput, data, emptyState, focusKey, iconButton, initControls, input, line, releaseControls, removeInput, segmented, select, settingGroup, settingRow, smallButton, syncControls, text, toggle, uiIcon, statusIcon } from "./components.js";

const CHECK_MS = 120000; // an MCP server can download itself at its first start
const COLUMN = 640, CONTROL = 300; // the same column as the other pages of Settings
const ICONS = ["n8n", "postgres", "mcp", "linear", "http"], CHANGED = 4; // the exit code of a change made elsewhere
const message = e => String(e?.message ?? e).slice(0, 300);
const rows = list => (Array.isArray(list) ? list : []).filter(item => item && typeof item === "object");
const plain = text => String(text || "").replace(/\.$/, "");
const icon = (t, name, color = t.text, size = 20) => uiIcon(t, ICONS.includes(name) ? name : "http", size, color);
const isSecret = field => ["secret", "env"].includes(field.kind);
const variable = name => name.startsWith("env.") ? name.slice(4) : null;
// A saved command back to one line that splitCommand reads the same way.
const joinCommand = words => (Array.isArray(words) ? words : []).map(word =>
  /^[^\s'"\\]+$/.test(word) ? word : `"${word.replace(/["\\]/g, "\\$&")}"`).join(" ");

async function connectCommand(args, timeout = 20000, run = exec) {
  const r = await run("env", [`HERDR_APP_HOME=${appHome()}`, "python3", `${appHome()}/mods/director/bin/director-connect`,
    ...args, "--json"], { timeout });
  if (r?.code === 0) return r.stdout;
  const error = new Error((r?.stderr || "").trim().split("\n").at(-1).replace(/^director-connect(?: \w+)?: (?:error: )?/, "")
    || `director-connect stopped with code ${r?.code}.`);
  error.code = r?.code;
  throw error;
}

// An empty private file, and no other one left behind by a window that closed at the wrong moment.
const PRIVATE_FILE = String.raw`
import os, stat, sys, tempfile, time
folder = sys.argv[1]
os.makedirs(folder, mode=0o700, exist_ok=True)
info = os.lstat(folder)
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
    sys.exit("Unsafe draft directory")
os.chmod(folder, 0o700)
for name in os.listdir(folder):
    path = os.path.join(folder, name)
    if name.startswith("connection.") and time.time() - os.lstat(path).st_mtime > 600:
        os.unlink(path)
fd, path = tempfile.mkstemp(prefix="connection.", dir=folder)
os.close(fd)
sys.stdout.write(path)
`;

// Hands a text to a command through that file. The command deletes it as soon as it has read it. When the view is gone() meanwhile, nothing
// starts and the file is emptied.
export async function passPrivately(text, run, gone = () => false) {
  const made = await exec("python3", ["-I", "-c", PRIVATE_FILE, `${appHome()}/data/director/drafts`], { timeout: 10000 });
  if (made?.code !== 0 || !made.stdout) throw new Error("The secrets could not be passed on: no private file.");
  const file = made.stdout;
  try {
    await writeTextFile(file, text, "");
    if (gone()) { await writeTextFile(file, "", text); return null; }
    return await run(file);
  } finally { await exec("rm", ["-f", file]); }
}

// One connection's state in words. The color only repeats them.
function connectionState(entry, checking = false, problem = "", provider = null) {
  if (checking) return { tone: "secondary", text: "Checking…", busy: true };
  if (problem) return { tone: "danger", text: problem };
  if (!entry.enabled) return { tone: "muted", text: "Off · nothing can use it" };
  const label = name => variable(name) || provider?.fields?.find(field => field.key === name)?.label || name;
  const needs = (entry.missing || []).map(label);
  if (needs.length) return { tone: "attention", text: `Needs ${needs.join(", ")}` };
  const at = ago(entry.checked_at), checked = at && `checked ${at}`;
  if (entry.state === "ok") return { tone: "working", text: ["Works", entry.detail, checked].filter(Boolean).join(" · ") };
  if (entry.state === "failed") return { tone: "danger", text: [plain(entry.error) || "Does not work", checked].filter(Boolean).join(" · ") };
  return { tone: "muted", text: "Not checked" };
}

export class ConnectionsPart {
  // owner: the Settings view. shown: this page is on screen. view: "list", "add" (the providers) or "form".
  constructor(owner) {
    Object.assign(this, { owner, shown: false, view: "list", list: null, providers: [], found: null, failed: null, form: null,
      checking: new Set(), switching: new Set(), copying: null, problems: new Map() });
  }

  init(cx) {
    this.scroll = ScrollHandle.new();
    initControls(this, cx, [], true);
  }
  // A page starts at its top, not where the last one was scrolled to.
  show(view) {
    this.view = view;
    this.scroll?.scroll_to_item(0);
  }
  close() {
    this.closed = true;
    this.closeForm();
    if (!this.directorFocus) return;
    releaseControls(this);
    this.scroll.release();
    this.directorFocus = this.scroll = null;
  }

  // ── Reading ──
  async read() {
    const turn = this.turn = (this.turn || 0) + 1;
    try {
      const answer = JSON.parse(await connectCommand(["list"]));
      if (turn !== this.turn) return;
      this.list = rows(answer.connections);
      this.revision = answer.revision;
      this.failed = null;
    } catch (e) { if (turn === this.turn) this.failed = message(e); }
  }
  async readFound() {
    try { this.found = { rows: rows(JSON.parse(await connectCommand(["found", "--root", this.owner.folder()])).servers) }; }
    catch (e) { this.found = { rows: this.found?.rows || [], error: message(e) }; }
  }
  open(cx) {
    this.shown = true;
    cx.notify();
    const load = async (cx, work) => { await work; cx.notify(); };
    cx.spawn(cx => load(cx, this.read()));
    cx.spawn(cx => load(cx, this.readFound()));
    if (!this.providers.length) cx.spawn(cx => load(cx, connectCommand(["providers"]).then(
      out => { this.providers = rows(JSON.parse(out)); }, e => { this.failed = message(e); })));
  }
  entry(id) { return this.list?.find(row => row.id === id); }
  provider(key) { return this.providers.find(row => row.provider === key); }

  // ── Changing ──
  // Each check is its own process: the page stays usable and several run at once.
  check(cx, id) {
    if (this.checking.has(id)) return;
    this.checking.add(id);
    this.problems.delete(id);
    cx.notify();
    cx.spawn(async cx => {
      let problem = null;
      try { await connectCommand(["check", id], CHECK_MS); } catch (e) { problem = message(e); }
      await this.read();
      this.checking.delete(id);
      // A refused password is the connection's own state. Only a check that could not run is said here.
      if (problem && this.entry(id)?.state !== "failed") this.problems.set(id, problem);
      cx.notify();
    });
  }
  get checkable() { return (this.list || []).filter(row => row.enabled && !row.missing?.length); }
  checkAll(cx) { for (const { id } of this.checkable) this.check(cx, id); }
  flip(cx, entry, on) {
    if (this.switching.has(entry.id)) return;
    this.switching.add(entry.id);
    this.problems.delete(entry.id);
    entry.enabled = on; // the switch moves now, the next read tells what was saved
    cx.notify();
    cx.spawn(async cx => {
      let problem = null;
      try { await connectCommand([on ? "on" : "off", entry.id]); } catch (e) { problem = message(e); }
      await this.read();
      this.switching.delete(entry.id);
      if (problem) this.problems.set(entry.id, problem);
      cx.notify();
    });
  }
  // Copies the settings, never starts the server: that waits for Check.
  copy(cx, id) {
    if (this.copying) return;
    this.copying = id;
    this.copyError = null;
    cx.notify();
    cx.spawn(async cx => {
      try { await connectCommand(["add", "--from-found", id, "--root", this.owner.folder()]); }
      catch (e) { this.copyError = { id, text: message(e) }; }
      await Promise.all([this.read(), this.readFound()]);
      this.copying = null;
      cx.notify();
    });
  }

  // ── Form: only what `providers` describes ──
  startForm(provider, entry, cx) {
    this.closeForm();
    const form = this.form = { provider, before: entry, revision: this.revision, id: entry?.id ?? null, enabled: entry?.enabled ?? true, input: {}, value: {}, env: [], forget: new Set(),
      saved: new Set(entry?.secrets || []), error: null, saving: false, removing: false };
    const input = (key, placeholder, value, secret) => {
      const state = form.input[key] = createInput(this, "connections-field-" + key, { placeholder: String(placeholder || ""), value: String(value ?? ""),
        onChange: () => { form.error = null; }, onSubmit: (_, cx) => this.submit(cx) });
      if (secret) state.set_masked(true);
    };
    form.makeInput = input;
    const taken = new Set((this.list || []).map(row => row.name));
    let name = entry?.name ?? provider.label;
    for (let n = 2; !entry && taken.has(name); n++) name = `${provider.label} ${n}`;
    input("name", "How you and your lead call it", name);
    for (const field of rows(provider.fields)) {
      const saved = entry?.config?.[field.key] ?? field.default;
      if (field.kind === "toggle") form.value[field.key] = saved === true;
      else if (field.kind === "select") form.value[field.key] = saved ?? field.options?.[0]?.value;
      else if (field.kind === "secret") input(field.key, this.savedHint(field.key), "", true);
      else if (field.kind === "env") {
        const names = [...(entry?.secrets || []), ...(entry?.missing || [])].map(variable).filter(Boolean);
        for (const name of new Set(names)) this.addVariable(name);
      } else input(field.key, field.placeholder, field.kind === "argv" ? joinCommand(saved) : saved);
    }
    form.start = JSON.stringify(this.typed());
    this.show("form");
    form.input.name.focus();
    cx.notify();
  }
  savedHint(key) { return this.form.saved.has(key) ? "Saved" : ""; }
  // name: a variable the connection already has or still needs. Without one, the user types it.
  addVariable(name = null) {
    const { form } = this, n = form.count = (form.count || 0) + 1;
    if (!name) form.makeInput(`env-name-${n}`, "NAME", "");
    form.makeInput(`env-value-${n}`, name ? this.savedHint("env." + name) || "Missing" : "Value", "", true);
    form.env.push({ n, name });
  }
  dropVariable(row) {
    const { form } = this;
    if (row.name && form.saved.has("env." + row.name)) form.forget.add("env." + row.name);
    form.env = form.env.filter(other => other !== row);
    for (const key of [`env-name-${row.n}`, `env-value-${row.n}`]) { removeInput(this, "connections-field-" + key); delete form.input[key]; }
  }
  closeForm() {
    for (const [key, state] of Object.entries(this.form?.input || {})) { state.set_value(""); state.blur(); removeInput(this, "connections-field-" + key); }
    this.form = null;
  }
  leave(cx) {
    if (this.form?.saving) return;
    this.closeForm();
    this.show("list");
    cx.notify();
  }
  // Escape never drops typed text.
  escape(cx) {
    if (this.form && !this.form.saving && JSON.stringify(this.typed()) !== this.form.start) {
      this.form.error = { text: "Save or cancel your changes first." };
      cx.notify();
    } else this.leave(cx);
  }
  // Only in memory, to know whether something was typed.
  typed() {
    const { input, value, forget, env } = this.form;
    return [Object.entries(input).map(([key, state]) => [key, state.value()]), value, [...forget], env.length];
  }
  // The fields that go with the choices made so far.
  fields() {
    const { provider, value } = this.form;
    return rows(provider.fields).filter(field => Object.entries(field.when || {}).every(([key, wanted]) => value[key] === wanted));
  }
  // What the command needs, or the first field that is wrong. Its own rules stay in director-connect.
  answers() {
    const { form } = this, config = {}, secrets = {}, wrong = (field, text) => ({ error: { field, text } });
    const name = form.input.name.value().trim();
    if (!name) return wrong("name", "Give this connection a name.");
    for (const field of this.fields()) {
      const { key, label, kind } = field;
      if (kind === "toggle" || kind === "select") { config[key] = form.value[key]; continue; }
      if (kind === "env") {
        const env = {};
        for (const name of form.forget) if (variable(name)) env[variable(name)] = null;
        for (const row of form.env) {
          const name = row.name || form.input[`env-name-${row.n}`].value().trim(), value = form.input[`env-value-${row.n}`].value();
          if (!row.name && !name && !value) continue;
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return wrong(key, "Give each variable a name, such as API_KEY.");
          if (value) env[name] = value;
          else if (!row.name) return wrong(key, `${name} has no value.`);
        }
        if (Object.keys(env).length) secrets[key] = env;
        continue;
      }
      const text = form.input[key].value().trim();
      if (kind === "secret") {
        if (form.forget.has(key)) secrets[key] = null; // as the page says, whatever is still in the field
        else if (text) secrets[key] = text;
        else if (field.required && !form.saved.has(key)) return wrong(key, `${label} is missing.`);
      } else if (!text) {
        if (field.required) return wrong(key, `${label} is missing.`);
        config[key] = null; // clears a saved value
      } else if (kind === "number") {
        if (!/^\d+$/.test(text)) return wrong(key, `${label} must be a number.`);
        config[key] = Number(text);
      } else if (kind === "argv") {
        const words = splitCommand(text);
        if (!words) return wrong(key, `${label}: a quote is not closed.`);
        config[key] = words;
      } else config[key] = text;
    }
    return { name, config, secrets };
  }
  save(args, secrets) {
    if (!Object.keys(secrets).length) return connectCommand(args);
    return passPrivately(JSON.stringify(secrets), file => connectCommand([...args, "--secrets-file", file]), () => this.closed);
  }
  submit(cx) {
    const { form } = this;
    if (!form || form.saving) return;
    const { name, config, secrets, error } = this.answers();
    if (error) { form.error = error; cx.notify(); return; }
    form.saving = true;
    form.error = null;
    cx.notify();
    cx.spawn(async cx => {
      let id = form.id;
      // With "=", a value that starts with a dash stays a value.
      const send = () => this.save([...(id ? ["set", id, `--if-revision=${form.revision}`] : ["add", form.provider.provider]),
        `--name=${name}`, `--config=${JSON.stringify(config)}`], secrets);
      try {
        const answer = await send().catch(async e => {
          if (!id || e.code !== CHANGED) throw e;
          // Someone changed the list. Only a change to this very connection needs the user.
          await this.read();
          const now = this.entry(id), same = row => JSON.stringify([row?.name, row?.config, row?.secrets]);
          if (!now) throw new Error("This connection was removed meanwhile.");
          const kept = same(now) === same(form.before);
          Object.assign(form, { revision: this.revision, before: now });
          if (!kept) throw new Error("Someone changed this connection meanwhile. Save again to replace it with yours.");
          return send();
        });
        if (this.closed) return;
        id ??= JSON.parse(answer).id;
      } catch (e) {
        const text = message(e), field = this.fields().find(field => text.startsWith(field.label));
        Object.assign(form, { saving: false, error: { field: field?.key, text } });
        cx.notify();
        return;
      }
      await this.read(); // the list never shows without it
      if (this.closed) return;
      this.closeForm();
      this.show("list");
      this.problems.delete(id);
      cx.notify();
      if (this.checkable.some(row => row.id === id)) this.check(cx, id);
    });
  }
  remove(cx) {
    const { form } = this;
    if (form.saving) return;
    form.saving = true;
    cx.notify();
    cx.spawn(async cx => {
      try { await connectCommand(["rm", form.id]); }
      catch (e) {
        Object.assign(form, { saving: false, removing: false, error: { text: message(e) } });
        cx.notify();
        return;
      }
      await Promise.all([this.read(), this.readFound()]);
      if (this.closed) return;
      this.closeForm();
      this.show("list");
      cx.notify();
    });
  }

  // ── Drawing ──
  note(t, words, color = t.muted, step = "small") { return text(t, words, step, color).min_w(0).whitespace_normal(); }
  // Rows under a title: a mark, a name and a line of help, then the controls.
  section(t, title, hint, children, action) {
    return v_flex().w_full().min_w(0).child(line(12).w_full().items_end().pb(8).border_b_1().border_color(t.divider)
      .child(v_flex().flex_1().min_w(0).gap(4).child(text(t, title, "section", t.text).font_semibold()).when(hint, el => el.child(this.note(t, hint))))
      .when(action, el => el.child(action))).children(children);
  }
  row(t, last) { return line(12).w_full().min_h(52).py(8).when(!last, el => el.border_b_1().border_color(t.divider)); }

  render(t, cx) {
    const narrow = this.owner.pageNarrow;
    const page = this.view === "form" ? this.editor(t, narrow) : this.view === "add" ? this.choose(t) : this.main(t, narrow);
    const root = v_flex().id("connections-page").flex_1().min_h(0).min_w(0)
      .on_key_down((e, cx) => {
        if (e.key !== "escape" || this.view === "list") return;
        cx.stop_propagation();
        this.escape(cx);
      })
      .child(v_flex().id("connections-scroll").flex_1().min_h(0).track_scroll(this.scroll).overflow_y_scrollbar().items_center().px(narrow ? 16 : 32)
        .child(v_flex().w_full().max_w(COLUMN).flex_none().pt(24).pb(32).gap(24).children(page)));
    syncControls(this, cx);
    return root;
  }
  title(t, words, hint, action) {
    return line(12).w_full().items_start()
      .child(v_flex().flex_1().min_w(0).gap(4).child(text(t, words, "title", t.text).font_semibold().truncate()).child(this.note(t, "Every project", t.muted, "control"))
        .when(hint, el => el.child(this.note(t, hint, t.secondary, "control")))).when(action, el => el.child(action));
  }
  back(t, label) {
    return line(0).child(smallButton(t, this, "connections-back", label, this.form?.saving ? null : (_e, cx) => this.escape(cx), "ghost",
      uiIcon(t, "back", buttonSize.smallIcon), { tip: "Back (Esc)" }).ml(-8));
  }

  main(t, narrow) {
    const { list, failed } = this, some = list?.length > 0;
    const add = some && button(t, this, "connections-add", "Add connection", this.providers.length ? (_e, cx) => { this.show("add"); cx.notify(); } : null, "secondary", uiIcon(t, "plus"));
    const again = smallButton(t, this, "connections-again", "Try again", (_e, cx) => this.open(cx));
    const all = this.checkable, busy = all.length > 0 && all.every(row => this.checking.has(row.id));
    const page = [this.title(t, "Connections", "The outside tools Director can use.", add)];
    if (failed && list) page.push(line(12).w_full().px(12).py(8).rounded(radius.card).bg(t.tile).role("alert").child(this.note(t, failed, t.danger).flex_1()).child(again));
    if (!list) return [...page, failed ? emptyState(t, { title: "Your connections cannot be read", text: failed, action: again })
      : line().child(statusIcon(t, "working", { label: "Working" })).child(this.note(t, "Loading your connections…", t.secondary, "control"))];
    if (some) page.push(this.section(t, "Your connections", "", list.map((entry, i) => this.connection(t, entry, i === list.length - 1, narrow)),
      smallButton(t, this, "connections-check-all", busy ? "Checking" : "Check all", all.length && !busy ? (_e, cx) => this.checkAll(cx) : null, "ghost", null, { loading: busy }).mr(-8)));
    else page.push(this.catalog(t, "Add your first connection"));
    return [...page, ...this.nearby(t)];
  }
  connection(t, entry, last, narrow) {
    const { id } = entry, checking = this.checking.has(id), state = connectionState(entry, checking, this.problems.get(id), this.provider(entry.provider));
    const ready = entry.enabled && !entry.missing?.length, provider = this.provider(entry.provider), key = "connection-" + id;
    const open = (_e, cx) => { if (provider) this.startForm(provider, entry, cx); cx.notify(); };
    const address = data(t, entry.address || "", 12).min_w(0).truncate().text_color(t.muted).tooltip(entry.address || "");
    const status = line(6).min_w(0).items_start()
      .child(line(0).h(16).flex_none().child(state.busy ? statusIcon(t, "working", { label: "Working" }) : div().size(6).rounded_full().bg(t[state.tone])))
      .child(this.note(t, state.text, state.tone === "working" ? t.secondary : t[state.tone]).flex_1());
    const about = line(12).id(key).relative().flex_1().min_w(0).items_start().px(8).py(6).mx(-8).rounded(radius.action).cursor_pointer().hover(s => s.bg(t.hover)).on_click(open)
      .child(div().flex_none().child(icon(t, entry.provider, entry.enabled ? t.text : t.muted)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(line(8).min_w(0).child(text(t, entry.name, "control", entry.enabled ? t.text : t.secondary).min_w(0).truncate().font_medium()).when(!narrow, el => el.child(address.flex_1())))
        .when(narrow, el => el.child(address)).child(status))
      .child(focusKey(t, this, key, open, `Edit ${entry.name}`));
    return this.row(t, last).py(4).child(about)
      .child(line(narrow ? 8 : 12).flex_none()
        .when(ready, el => el.child(smallButton(t, this, `${key}-check`, "Check", checking ? null : (_e, cx) => this.check(cx, id), "secondary", null, { tip: "Try its address and its credentials now" })))
        .child(toggle(t, `${key}-on`, `${entry.name}, on`, entry.enabled, (on, cx) => this.flip(cx, entry, on), this.switching.has(id), true)));
  }
  catalog(t, title) {
    const { providers } = this;
    return this.section(t, title, "", !providers.length ? [this.note(t, "Loading…").py(12)] : providers.map((provider, i) => this.row(t, i === providers.length - 1)
      .child(icon(t, provider.icon))
      .child(v_flex().flex_1().min_w(0).gap(2).child(text(t, provider.label, "control", t.text).font_medium()).child(this.note(t, provider.hint || "")))
      .child(smallButton(t, this, "connections-add-" + provider.provider, "Add", (_e, cx) => this.startForm(provider, null, cx)).accessibility_label("Add " + provider.label))));
  }
  choose(t) {
    return [v_flex().gap(12).child(this.back(t, "Connections")).child(this.title(t, "Add a connection", "You can check it before anything uses it.")),
      this.catalog(t, "Choose what to connect")];
  }
  // MCP servers set up for the agents on this computer.
  nearby(t) {
    const { found } = this;
    if (!found || (!found.rows.length && !found.error)) return [];
    const list = found.rows.map((server, i) => {
      const error = server.problem || (this.copyError?.id === server.id && this.copyError.text), busy = this.copying === server.id;
      return this.row(t, i === found.rows.length - 1).child(icon(t, "mcp", t.secondary))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(line(8).min_w(0).child(text(t, server.name || server.id, "control", t.text).min_w(0).truncate().font_medium()).child(this.note(t, server.where || "").flex_none()))
          .child(data(t, server.address || "", 12).min_w(0).truncate().text_color(t.muted).tooltip(server.address || ""))
          .when(error, el => el.child(this.note(t, error, server.problem ? t.muted : t.danger))))
        .child(server.added ? this.note(t, "Copied") : smallButton(t, this, "connections-copy-" + server.id, busy ? "Copying" : "Copy to Director",
          this.copying || server.problem ? null : (_e, cx) => this.copy(cx, server.id), "secondary", null, { loading: busy }));
    });
    return [this.section(t, "Already on this computer", "MCP servers of Claude Code and Codex. A copy brings the server and its keys into Director. The original does not change, and nothing starts until you check it.",
      [...list, ...(found.error ? [this.note(t, found.error, t.danger).py(12)] : [])])];
  }

  box(t, key, label, { mono, wrong } = {}) { return input(t, this, "connections-field-" + key, { label, mono, error: wrong }).flex_1().min_w(0); }
  control(t, field) {
    const { form } = this, { key, label, kind } = field, wrong = form.error?.field === key;
    if (kind === "toggle") return toggle(t, "connections-field-" + key, label, form.value[key], on => { form.value[key] = on; form.error = null; }, form.saving, true);
    if (kind === "select") {
      const options = rows(field.options), id = "connections-" + key, set = value => { form.value[key] = value; form.error = null; };
      return options.length > 3 ? select(t, this, id, { label, value: form.value[key], items: options.map(option => ({ id: option.value, label: option.label })), disabled: form.saving, width: CONTROL, onPick: item => set(item.id) })
        : segmented(t, this, id, { label, value: form.value[key], options, disabled: form.saving, onChange: set });
    }
    if (kind === "env") return v_flex().w_full().gap(8)
      .children(form.env.map(row => line(6).w_full()
        .child(row.name ? data(t, row.name, 12).w(112).flex_none().truncate().tooltip(row.name) : this.box(t, `env-name-${row.n}`, "Variable name", { mono: true }))
        .child(this.box(t, `env-value-${row.n}`, `Value of ${row.name || "the variable"}`))
        .child(iconButton(t, this, `connections-env-${row.n}-drop`, uiIcon(t, "close", buttonSize.smallIcon), row.name ? `Remove ${row.name}` : "Remove this variable",
          form.saving ? null : (_e, cx) => { this.dropVariable(row); cx.notify(); }, { small: true }))))
      .child(line(0).child(smallButton(t, this, "connections-env-add", "Add variable", form.saving ? null : (_e, cx) => { this.addVariable(); cx.notify(); }, "ghost", uiIcon(t, "plus", buttonSize.smallIcon)).ml(-8)));
    const box = line(6).w_full().child(this.box(t, key, label, { mono: kind === "argv" || key === "url", wrong }));
    if (kind !== "secret" || field.required || !form.saved.has(key)) return box;
    const gone = form.forget.has(key);
    return box.child(smallButton(t, this, `connections-forget-${key}`, gone ? "Keep" : "Forget", form.saving ? null : (_e, cx) => {
      form.forget[gone ? "delete" : "add"](key);
      cx.notify();
    }, "ghost", null, { tip: gone ? "Keep the saved one" : "Deletes the saved one when you save" }));
  }
  editor(t, narrow) {
    const { form } = this, { provider, saving, error } = form, fields = this.fields();
    const open = /^https:\/\//.test(provider.url || "") && smallButton(t, this, "connections-help", "Where to find these", (_e, cx) => cx.open_url(provider.url), "ghost",
      uiIcon(t, "external", 12, t.muted), { tip: provider.url });
    const helpOf = field => form.forget.has(field.key) ? "The saved one will be deleted."
      : isSecret(field) && form.saved.has(field.key) ? "Saved. Type a new one to replace it." : field.help;
    const general = error && ![...fields.map(field => field.key), "name"].includes(error.field) && error.text;
    const save = saving ? "Saving" : form.enabled ? "Save and check" : "Save", title = form.id ? this.entry(form.id)?.name || provider.label : `Connect ${provider.label}`;
    const wrong = key => error?.field === key && error.text, wide = el => narrow ? el.w_full() : el.w(CONTROL);
    const field = field => {
      const typed = !["toggle", "select"].includes(field.kind), hint = [!field.required && typed && !form.saved.has(field.key) && "Optional.", helpOf(field)].filter(Boolean).join(" ");
      return settingRow(t, { label: field.label, hint, narrow, error: wrong(field.key), control: typed ? wide(div()).child(this.control(t, field)) : this.control(t, field) });
    };
    const page = [
      v_flex().w_full().gap(12).child(this.back(t, "Connections")).child(line(12).w_full().items_start()
        .child(div().flex_none().pt(2).child(icon(t, provider.icon, t.text, 24))).child(this.title(t, title, provider.hint).flex_1().min_w(0))),
      settingGroup(t, null, [settingRow(t, { label: "Name", narrow, error: wrong("name"), control: wide(line(0)).child(this.box(t, "name", "Name", { wrong: wrong("name") })) }), ...fields.map(field)]),
      v_flex().w_full().gap(12)
        .when(fields.some(isSecret), el => el.child(this.note(t, "Keys and passwords are stored only on this computer. Director never shows them again.")))
        .when(general, el => el.child(this.note(t, general, t.danger, "control").role("alert")))
        .child(line().flex_wrap()
          .child(button(t, this, "connections-save", save, saving ? null : (_e, cx) => this.submit(cx), "primary", null, { loading: saving }))
          .child(button(t, this, "connections-cancel", "Cancel", saving ? null : (_e, cx) => this.leave(cx), "ghost"))
          .when(open, el => el.child(div().flex_1()).child(open.mr(-8))))];
    if (form.id) page.push(div().w_full().border_t_1().border_color(t.divider).pt(8).child(form.removing
      ? settingRow(t, { label: `Remove ${this.entry(form.id)?.name || "this connection"} and its saved secrets?`, hint: "What uses it will stop working.", narrow,
        control: line().child(button(t, this, "connections-remove-no", "Keep", saving ? null : (_e, cx) => { form.removing = false; cx.notify(); }, "ghost"))
          .child(button(t, this, "connections-remove-yes", "Remove", saving ? null : (_e, cx) => this.remove(cx), "danger-solid")) })
      : settingRow(t, { label: "Remove", hint: "Deletes it and its secrets from Director, in every project.", narrow,
        control: button(t, this, "connections-remove", "Remove", saving ? null : (_e, cx) => { form.removing = true; cx.notify(); }, "danger") })));
    return page;
  }
}
