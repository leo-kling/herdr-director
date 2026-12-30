/*
 * The Chat page: the conversations of the agents of a project, and the user's place in them. Every read and write goes
 * through director-chat, which knows that the page speaks for the user. See CONTRACT.md, "Agent chat".
 * Keep one ChatPart per bar. Call poll(cx) every 500 ms while the page shows (every 2 s it compares one file and
 * checks a waiting agent every 30 s), render(t, cx) and close().
 * Titles, names and messages are written by agents: they are only ever drawn as text.
 */
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { appHome, exec, readTextFile, settings } from "herdr";
import { cachedPython, lineHeight, radius, size, toolError, type } from "./director.js";
import { avatar, button, checkMark, closeMenu, createInput, createList, emptyState, focusKey, iconButton, initControls, input, keycap, keyRouter, keyText, line, menu, menuKey, menuOpen, openMenu, own, releaseControls, row, rowList, rowText, rowTitle, scrollPage, segmented, smallButton, statusName, syncControls, text, textarea, typedSince, uiIcon } from "./components.js";
import { readTeam, teamOf, teammate, teamPath } from "./team.js";
import { viewHeader } from "./shell.js";
import { ago } from "./terms.js";
import { addressed, clock, dayName, doingWords, few, foldOf, gist, handlesOf, keptOf, length, listed, MARKS, mentionAt, mentionsIn, oneLine, pieces, pollOf, rowsOf, sections, standing, statusOf, waited, waitsForUser } from "./chat-model.js";

const POLL_MS = 2000, AGENTS_MS = 10000, STATUS_MS = 30000, RETRY_MS = 10000;
const WIDE = 900, LIST = 340, ROW = 56; // under WIDE, one part at a time
const MENTION = "chat-mention", INVITE = "chat-invite", TO = "chat-to"; // the menus
const PAGE = 24, OVERLAP = 4; // messages drawn at once, as Herdr stops a draw at about 50 ms, and how many stay when the page turns
const LOG = "chat-log"; // the messages, as one stop of the keyboard
const FLASH_MS = 1600; // how long a message stands out after a jump to it
const STRIP = 24; // under each message, with or without marks: a new one moves nothing
const LIMITS = { title: 120, text: 8000, why: 200, option: 80, options: 6 };
const KINDS = [{ value: "message", label: "Message" }, { value: "question", label: "Question" }, { value: "poll", label: "Poll" }];
const message = e => String(e?.message ?? e).slice(0, 240);
// What the user typed and did not send, by project and conversation. It outlives the page.
const drafts = new Map();
const wordsOf = left => [left.title, left.text, ...left.options || [], left.why?.text, left.summary].filter(Boolean).join(" ");
// For the question of Update, as [key, words], where key is the project and the conversation. See unsavedTexts in main.js.
export const leftChats = () => [...drafts].map(([key, left]) => [key, wordsOf(left)]);

export const chatPath = root => teamPath(root).replace("/director/team/", "/director/chat/").replace(/\.json$/, "/index.json");
async function chatCommand(root, args, run = exec) {
  const r = await cachedPython(run, appHome(), "director-chat", ["--root", root, "--json", ...args], { timeout: 20000 }, [`HERDR_APP_HOME=${appHome()}`]);
  if (r?.code === 0) return JSON.parse(r.stdout);
  throw toolError("director-chat", r);
}

export class ChatPart {
  // owner: the Herdr view this page is drawn in. root: the main checkout.
  constructor(root, owner) {
    Object.assign(this, { root, owner, chats: null, error: null, failed: null, notice: null, saving: null,
      selected: null, mode: null, logs: new Map(), agents: null, turn: 0, folds: new Map(),
      over: null, why: null, reply: null, kind: "message", to: null, choices: 2 });
  }

  static loading(t) { return text(t, "Loading conversations…", "control", t.muted).p(24); }

  init(cx) {
    initControls(this, cx, [], true);
    this.formScroll = own(this, ScrollHandle.new());
    this.rows = createList(this, "chat-rows");
    this.keys = keyRouter(this, cx, { list: () => this.rows.shown().length && (this.wide || !this.open) ? this.rows : null,
      page: { escape: cx => this.back(cx), "mod-enter": cx => this.submit(cx) } });
    // Enter adds a line and Cmd or Ctrl with Enter sends.
    const area = (id, placeholder, options) => {
      const field = createInput(this, id, { placeholder, ...options });
      field.on("submit", (e, cx) => { if (e?.secondary) this.submit(cx); else if (menuOpen(this) === MENTION) menuKey(this, "enter", cx); });
      return field;
    };
    this.known = new Map();
    this.reasons = new Map();
    this.composer = area("chat-composer", "Write here. Type @ to wake someone.", { rows: [1, 10], onChange: (text, cx) => this.typed(text, cx) });
    this.summary = area("chat-summary", "What came out of it (optional)", { rows: [1, 10] });
    this.reason = createInput(this, "chat-why", { placeholder: "Why? One sentence", onChange: () => { if (this.why) this.why.error = null; }, onSubmit: (_, cx) => this.giveWhy(cx) });
    this.options = Array.from({ length: LIMITS.options }, (_, i) => createInput(this, "chat-option-" + i, { placeholder: "Option " + (i + 1),
      onSubmit: () => (i + 1 < this.choices ? this.options[i + 1] : this.composer).focus() }));
    const form = drafts.get(this.root + "\nnew") || { title: "", text: "", ticket: "", picked: [] };
    const field = (key, placeholder) => createInput(this, "chat-new-" + key, { placeholder, value: form[key], onChange: () => { this.form.error = null; }, onSubmit: (_, cx) => this.start(cx) });
    this.form = { picked: new Set(form.picked), title: field("title", "What it is about"), ticket: field("ticket", "T-12"),
      text: area("chat-new-text", "Your question, or what they should agree on", { rows: [3, 10], value: form.text }) };
  }
  close() {
    if (!this.directorFocus) return;
    this.keepDraft();
    drafts.set(this.root + "\nnew", { ...Object.fromEntries(["title", "text", "ticket"].map(key => [key, this.form[key].value()])),
      picked: [...this.form.picked] });
    this.directorInputs.get(this.directorTyping)?.blur();
    this.logs.clear();
    releaseControls(this);
    this.directorFocus = this.composer = null;
  }
  get busy() { return Boolean(this.saving); } // a project switch waits for this
  // What is in the fields now, newer than what a closed copy left.
  get texts() {
    if (!this.composer) return [];
    return [[this.key("new"), this.form.title.value() + this.form.text.value()], ...(this.selected ? [[this.key(this.selected), wordsOf(this.draft())]] : [])];
  }
  nameOf(id) { return this.chats?.find(chat => chat.id === id)?.title; }
  get wide() { return (this.width || 1000) >= WIDE; }
  get chat() { return this.chats?.find(c => c.id === this.selected) ?? null; }
  get log() { return this.logs.get(this.selected); }
  get open() { return this.mode === "new" || Boolean(this.chat); } // something beside the list

  // ── Reading ──
  poll(cx) {
    if (!this.directorFocus) this.init(cx);
    const now = Date.now(), minute = Math.floor(now / 60000);
    if (this.minute !== minute) { this.minute = minute; if (this.chats) cx.notify(); } // "5 min ago"
    const { log } = this;
    if (log) log.pinned = log.from == null && this.atEnd(log);
    if (log?.below && log.pinned) { log.below = 0; cx.notify(); }
    if (this.reading || this.saving || (this.lastAt != null && now - this.lastAt < POLL_MS)) return;
    this.lastAt = now;
    if (this.mode === "new") cx.spawn(cx => this.loadAgents(cx));
    this.reading = true;
    cx.spawn(async cx => {
      try {
        const seen = await this.stamp();
        // The index does not change when a dev resumes work.
        const status = this.mode !== "new" && this.chat && statusOf(this.chat);
        const waiting = status?.state === "waiting" && Array.isArray(status.on) && status.on.some(p => p.id !== "user");
        if (seen !== this.seen || now >= (this.retryAt ?? (waiting ? this.statusAt : Infinity))) await this.load(cx, seen);
        else if (this.log && (!this.log.error || now - this.log.failedAt >= RETRY_MS)) await this.loadMessages(cx); // those a read missed
      } finally { this.reading = false; }
    });
  }
  // Every write of director-chat changes this file. "" when nobody ever talked here: no command to run at all.
  async stamp() {
    try { return await readTextFile(chatPath(this.root)) ?? ""; }
    catch { return `unreadable ${Math.floor(Date.now() / AGENTS_MS)}`; } // more than Herdr reads: ask now and then
  }
  async load(cx, seen) {
    const { turn } = this;
    try {
      const chats = seen ? await chatCommand(this.root, ["list", "--all"]) : [];
      if (!Array.isArray(chats)) throw new Error("The conversations are not readable.");
      if (turn !== this.turn) return; // a write started while this read was in flight
      await readTeam(this.root); // pictures
      this.seen = seen;
      this.statusAt = Date.now() + STATUS_MS;
      this.retryAt = null;
      // Marking a conversation read changes the file too, and nothing on screen.
      if (this.chats && !this.error && JSON.stringify(chats) === JSON.stringify(this.chats)) return await this.loadMessages(cx);
      this.chats = chats;
      this.error = null;
      if (menuOpen(this) && this.chat?.state !== "open") this.shut(cx); // closed by someone meanwhile
      if (this.selected && !this.chat) this.selected = this.mode = null;
      if (!this.selected && this.wide && this.mode !== "new") {
        const first = sections(chats).find(section => section.key !== "closed")?.items[0];
        if (first) this.show(first);
      }
      cx.notify();
      await this.loadMessages(cx);
    } catch (e) {
      this.error = message(e);
      this.seen = seen;
      this.retryAt = Date.now() + RETRY_MS;
      cx.notify();
    }
  }
  // Only what is not here yet, or all of it once a mark, a vote or an answer changed a message that is. Reading marks it as read.
  async loadMessages(cx) {
    const { chat, log } = this, changes = chat?.changes || 0, changed = log?.last > 0 && log.changes !== changes;
    if (!chat || log.loading || (log.last >= chat.messages && !chat.unread && !changed)) return;
    log.loading = true;
    try {
      const got = await chatCommand(this.root, ["read", chat.id, "--after", String(changed ? 0 : log.last)]);
      const fresh = got.messages.filter(m => m.metadata.n > log.last);
      const stay = log.last && (log.from != null || !this.atEnd(log)) && !log.follow;
      log.last = Math.max(log.last, got.chat.messages);
      log.changes = changes; // a mark set since the list was read is seen by the next one
      // Those it draws next: the last ones, or the changed ones in place.
      await this.prepare(changed ? [...got.messages.slice(log.start, log.start + PAGE), ...got.messages.slice(-PAGE)] : got.messages.slice(-PAGE), chat, cx);
      if (stay && log.from == null) log.from = log.start; // who reads above keeps what is on screen
      this.take(log, got.messages);
      log.error = null;
      if (stay) log.below += fresh.filter(m => m.metadata.from.id !== "user").length;
      else this.toEnd(log, cx);
      chat.unread = 0;
      chat.asks = false;
    } catch (e) { Object.assign(log, { error: message(e), failedAt: Date.now() }); }
    log.loading = log.follow = false;
    cx.notify();
  }
  // Messages by their number, new or changed.
  take(log, messages) {
    for (const m of messages) log.items[m.metadata.n - 1] = m;
    this.showFrom(log, log.from);
  }
  // PAGE messages from this one. null: the last ones, whatever comes.
  showFrom(log, from) {
    const end = Math.max(0, log.items.length - PAGE);
    log.from = from == null || from >= end ? null : Math.max(0, from);
    log.start = log.from ?? end;
    log.shown = log.items.slice(log.start, log.start + PAGE);
    log.rows = rowsOf(log.items, { from: log.start, fresh: log.fresh, most: PAGE });
  }
  // The words of a message are read once, before it is drawn and a few at a time.
  async prepare(messages, chat, cx) {
    const known = handlesOf(chat), unread = messages.filter(m => m && !m.look);
    for (const [i, m] of unread.entries()) {
      this.look(m, known);
      if (i % 5 === 4) await cx.sleep(0);
    }
  }
  // Turns to other messages, then brings one of them into sight.
  turnTo(from, n, cx) {
    const { log, chat } = this;
    cx.spawn(async cx => {
      await this.prepare(log.items.slice(Math.max(0, from), Math.max(0, from) + PAGE), chat, cx);
      if (this.log !== log) return;
      this.showFrom(log, from);
      log.pinned = false;
      this.scrollTo(log, () => this.rowOf(log, n), cx);
      cx.notify();
    });
  }
  retry(cx) {
    this.error = null;
    if (this.log) this.log.error = null;
    this.seen = this.lastAt = null;
    cx.notify();
    this.poll(cx);
  }
  async loadAgents(cx) {
    if (this.loadingAgents || Date.now() - (this.agentsAt || 0) < AGENTS_MS) return;
    this.loadingAgents = true;
    try { this.agents = await chatCommand(this.root, ["agents"]); this.agentsError = null; }
    catch (e) { this.agentsError = message(e); }
    this.agentsAt = Date.now();
    this.loadingAgents = false;
    this.offer(cx);
    cx.notify();
  }

  // The last row is an empty one, so its number is the way to the end.
  toEnd(log, cx) {
    if (log.from != null) this.showFrom(log, null);
    log.below = 0;
    log.pinned = true;
    this.scrollTo(log, () => log.rows.length, cx, () => this.atEnd(log, 2));
  }
  // Herdr can drop a request made while the rows are still new to it. Look once they are drawn, and ask again.
  scrollTo(log, row, cx, there = () => false) {
    log.scroll.scroll_to_item(row());
    const turn = log.asked = (log.asked || 0) + 1;
    const again = (cx, tries) => cx.timer.after(60, cx => {
      if (log.asked !== turn || !this.directorFocus || this.log !== log) return;
      if (!there()) { log.scroll.scroll_to_item(row()); cx.notify(); }
      if (tries > 1) again(cx, tries - 1);
    });
    again(cx, 3);
  }
  atEnd({ scroll }, near = 48) {
    return scroll.offset().y + scroll.viewport_size().height >= scroll.content_size().height - near;
  }
  turnPage(by, cx) {
    const { start, shown } = this.log, n = by < 0 ? start + 1 : start + shown.length;
    this.turnTo(start + by * (PAGE - OVERLAP), n, cx);
  }
  // To one message: the question that waits, or the one an answer is for. It is marked for a moment.
  jump(n, cx) {
    const { log } = this;
    if (!log?.items[n - 1]) return;
    log.cursor = log.flash = n;
    if (n - 1 < log.start || n > log.start + log.shown.length) this.turnTo(n - OVERLAP, n, cx);
    else {
      log.pinned = false;
      this.scrollTo(log, () => this.rowOf(log, n), cx);
    }
    cx.timer.after(FLASH_MS, cx => { if (log.flash === n) { log.flash = null; cx.notify(); } });
    cx.notify();
  }
  rowOf(log, n) { return Math.max(0, log.rows.findIndex(row => row.items?.some(item => (item.m || item).metadata.n === n))); }

  // ── Moving around ──
  show(chat) {
    this.keepDraft();
    this.selected = chat.id;
    this.mode = this.suggest = null;
    this.rows.cursor = chat.id;
    this.kept = keptOf(chat);
    let log = this.logs.get(chat.id);
    if (!log) this.logs.set(chat.id, log = { items: [], rows: [], shown: [], last: 0, start: 0, from: null, fresh: 0, below: 0, cursor: null, unfolded: new Set(), scroll: own(this, ScrollHandle.new()) });
    const fresh = chat.unread && chat.unread < chat.messages ? chat.messages - chat.unread + 1 : 0;
    if (fresh !== log.fresh) { log.fresh = fresh; this.showFrom(log, log.from); }
    const { summary = "", text = "", kind = "message", to = null, reply = null, why = null, options = [], choices = 2 } = drafts.get(this.key(chat.id)) || {};
    Object.assign(this, { kind, to, reply, choices, why: why && { ...why }, over: null });
    this.composer.set_value(text);
    this.composer.set_selected_range({ start: text.length, end: text.length });
    this.options.forEach((field, i) => field.set_value(options[i] || ""));
    this.reason.set_value(why?.text || "");
    this.summary.set_value(summary);
  }
  select(chat, cx) {
    if (this.selected === chat.id && this.mode !== "new") return;
    this.shut(cx);
    this.show(chat);
    this.failed = this.notice = null;
    cx.notify();
    cx.spawn(cx => this.loadMessages(cx));
  }
  key(id) { return this.root + "\n" + id; }
  draft() {
    return { summary: this.summary.value(), text: this.composer.value(), kind: this.kind, to: this.to, reply: this.reply, choices: this.choices, options: this.options.map(field => field.value()),
      why: this.why && { ...this.why, text: this.reason.value() } };
  }
  keepDraft() {
    if (!this.selected) return;
    const draft = this.draft();
    if (wordsOf(draft).trim()) drafts.set(this.key(this.selected), draft);
    else drafts.delete(this.key(this.selected));
  }
  setMode(mode, cx) {
    this.shut(cx);
    this.mode = mode;
    this.failed = null;
    if (mode === "close") this.summary.focus();
    else if (mode === "new") { this.formScroll.scroll_to_item(0); this.form.title.focus(); cx.spawn(cx => this.loadAgents(cx)); }
    else this.keys.focus();
    cx.notify();
  }
  // Escape and the arrow of a narrow page. False when there is nothing to leave.
  back(cx) {
    if (this.mode) this.mode = null;
    else if (this.why) this.putWhyAway();
    else if (this.reply) this.reply = null;
    else if (!this.wide && this.selected) {
      this.keepDraft();
      this.selected = this.kept = null;
    } else return false;
    this.keys.focus();
    cx.notify();
    return true;
  }
  submit(cx) { return this.mode === "new" ? this.start(cx) : this.mode === "close" ? this.finish(cx) : this.send(cx); }
  shut(cx) {
    this.suggest = null;
    closeMenu(this, cx, false);
  }
  // The closed ones are folded, unless there is nothing else or one of them is on screen.
  unfolded(key) { return this.folds.get(key) ?? (key !== "closed" || this.chat?.state === "closed" || !this.chats.some(c => c.state === "open")); }

  // ── Mentions ──
  typed(text, cx) {
    const was = menuOpen(this) === MENTION && this.suggest;
    // Enter chooses the name. The text area can add its line before it says so.
    if (was && text === was.text.slice(0, was.end) + "\n" + was.text.slice(was.end)) return void menuKey(this, "enter", cx);
    this.suggest = mentionAt(text, this.composer.selected_range().end);
    this.offer(cx);
    if (this.suggest) cx.spawn(cx => this.loadAgents(cx));
  }
  // Who the word after the @ can become. The menu shows them, the keyboard stays in the composer.
  offer(cx) {
    const { suggest } = this, open = menuOpen(this) === MENTION;
    if (!suggest || !this.agents) { if (open) closeMenu(this, cx, false); return; }
    const twice = word => this.agents.filter(a => a.handle === word).length > 1;
    const rows = this.agents.map(a => ({ ...a, handle: twice(a.handle) ? a.number_handle : a.handle }));
    const items = [...rows, { id: "all", handle: "all", label: "Everyone here" }].filter(a =>
      [a.handle, a.number_handle, a.label].some(name => String(name || "").toLowerCase().startsWith(suggest.word))).slice(0, 8);
    const same = open && items.map(a => a.id).join() === this.offered.map(a => a.id).join();
    this.offered = items;
    if (!items.length) closeMenu(this, cx, false);
    else if (!same) openMenu(this, MENTION, cx, { beside: true });
  }
  takeSuggestion(item, cx) {
    const { suggest } = this;
    this.suggest = null;
    if (!suggest) return;
    const before = suggest.text.slice(0, suggest.start) + "@" + item.handle + " ";
    // Enter is still adding its line now: write once it is done.
    cx.spawn(async cx => {
      await cx.sleep(0);
      this.composer.set_value(before + suggest.text.slice(suggest.end).replace(/^ /, ""));
      this.composer.set_selected_range({ start: before.length, end: before.length });
      this.composer.focus();
      this.suggest = null;
      cx.notify();
    });
  }

  // ── Writing ──
  // Nothing is drawn as sent before the command has answered. What was typed stays until then.
  // button: the ID of the one that shows it.
  write(cx, button, action) {
    if (this.saving) return;
    this.saving = button;
    this.turn++;
    this.shut(cx);
    this.failed = this.notice = null;
    cx.notify();
    cx.spawn(async cx => {
      try { await action(cx); } catch (e) { this.failed = message(e); }
      const seen = await this.stamp();
      if (seen !== this.seen) await this.load(cx, seen);
      this.saving = null;
      cx.notify();
    });
  }
  // The answer has the user's own message: show it with the emptied composer, not a moment later.
  sent(result, log, cx) {
    this.after(result);
    log.follow = true;
    this.kept = null; // its place in the list follows what the user just did
    if (result.message?.metadata.n !== log.last + 1) return; // others wrote meanwhile: the next read brings them all
    log.last++;
    this.take(log, [result.message]);
    this.toEnd(log, cx);
  }
  after(result) {
    const away = (result.asleep || []).map(id => this.who(id, result.chat).name);
    if (away.length) this.notice = `${listed(away)} ${away.length > 1 ? "are" : "is"} not running, so nobody will answer yet.`;
  }
  send(cx) {
    const { chat, log, kind } = this, text = this.composer.value(), options = kind === "poll" ? this.options.slice(0, this.choices).map(field => field.value().trim()).filter(Boolean) : [];
    if (!chat || chat.state !== "open" || !text.trim() || this.saving) return;
    const wrong = length(text) > LIMITS.text ? `Keep a message to ${LIMITS.text} characters or fewer.` : kind !== "poll" ? null
      : options.length < 2 ? "Write at least two options." : options.some(words => length(words) > LIMITS.option) ? `Keep each option to ${LIMITS.option} characters or fewer.`
        : new Set(options.map(words => words.toLowerCase())).size < options.length ? "Two options are the same." : null;
    if (wrong) { this.failed = wrong; cx.notify(); return; }
    const to = this.asked(chat), who = to === "anyone" ? to : to?.map(id => this.handleOf(id, chat)).join(","), reply = kind === "message" && this.replyTo(chat);
    const settings = ({ kind, to, reply, choices, options }) => JSON.stringify([kind, to, reply, choices, options]);
    const sent = settings(this.draft()), reset = { kind: "message", to: null, reply: null, choices: 2 };
    this.write(cx, "chat-send", async cx => {
      // An option between the ID and the text would make Python before 3.12 refuse the text.
      this.sent(await chatCommand(this.root, kind === "question" ? ["ask", "--to=" + who, chat.id, "--", text]
        : kind === "poll" ? ["poll", chat.id, ...options.map(words => "--option=" + words), ...(who ? ["--to=" + who] : []), "--", text]
          : ["send", ...(reply ? ["--reply-to=" + reply] : []), chat.id, "--", text]), log, cx);
      const key = this.key(chat.id);
      if (this.selected !== chat.id || !this.composer) {
        const draft = drafts.get(key);
        if (!draft) return;
        draft.text = typedSince(draft.text, text);
        if (settings(draft) === sent) Object.assign(draft, reset, { options: [] });
        if (!wordsOf(draft).trim()) drafts.delete(key);
        return;
      }
      drafts.delete(key);
      this.composer.set_value(typedSince(this.composer.value(), text));
      if (settings(this.draft()) !== sent) return;
      for (const field of this.options) field.set_value("");
      Object.assign(this, reset);
    });
  }
  setKind(kind, cx) {
    Object.assign(this, { kind, to: null, failed: null });
    this.composer.focus();
    if (kind !== "message") cx.spawn(cx => this.loadAgents(cx));
    cx.notify();
  }
  answer(n, cx) {
    Object.assign(this, { reply: n, kind: "message", mode: null });
    this.composer.focus();
    cx.notify();
  }
  // The message that the one being written answers: the one the user chose, else the question that waits for them, unless the
  // words are for somebody else.
  replyTo(chat) {
    const status = statusOf(chat), asked = this.log?.items[status.n - 1]?.metadata;
    if (this.reply || !waitsForUser(status) || status.mention || asked?.ask?.kind !== "question") return this.reply;
    const agents = (this.agents || []).flatMap(a => [[a.handle, a.id], [a.number_handle, a.id]]);
    const to = mentionsIn(this.composer.value(), new Map([...agents, ...handlesOf(chat)]));
    return to.length && !to.includes("all") && !to.includes(asked.from.id) ? null : status.n;
  }
  // Who a question or a poll is for: the choice of the user, else the only other person, else anyone. null: everyone here.
  asked(chat) {
    if (this.kind === "message") return null;
    if (this.to?.length) return this.to;
    if (this.kind === "poll") return null;
    const others = chat.people.filter(p => !p.left && p.id !== "user");
    return this.to || others.length !== 1 ? "anyone" : [others[0].id];
  }
  handleOf(id, chat) {
    const agent = this.agents?.find(a => a.id === id), person = chat.people.find(p => p.id === id);
    return agent ? agent.number_handle || agent.handle : person?.number ? "dev-" + person.number : id.replace(/^dev:/, "");
  }

  // ── Marks and votes ──
  mineOn(m) { return m.metadata.marks?.find(mark => mark.id === "user")?.mark; }
  // The same mark again takes it away. Disagree asks why first.
  mark(m, mark, cx) {
    const { chat } = this, off = this.mineOn(m) === mark, { n } = m.metadata;
    if (mark === "disagree" && !off) return this.askWhy({ n, mark }, "", cx);
    this.change(cx, `chat-mark-${n}-${mark}`, ["react", chat.id, String(n), mark, ...(off ? ["--off"] : [])]);
  }
  vote(m, option, cx) {
    if (m.metadata.ask.options[option - 1]?.votes?.some(vote => vote.id === "user")) return;
    this.change(cx, `chat-vote-${m.metadata.n}-${option}`, ["vote", this.chat.id, String(m.metadata.n), String(option)]);
  }
  // A reason that is not sent comes back with the same mark or option.
  putWhyAway() {
    if (this.why) this.reasons.set(this.whyKey(this.why), this.reason.value());
    this.why = null;
  }
  whyKey({ n, mark, option }) { return [this.selected, n, mark || option].join("\n"); }
  askWhy(why, text, cx) {
    this.putWhyAway();
    this.why = why;
    this.reason.set_value(this.reasons.get(this.whyKey(why)) || text);
    this.reason.focus();
    cx.notify();
  }
  giveWhy(cx) {
    const { why, chat } = this, text = oneLine(this.reason.value());
    if (!why || this.saving) return;
    why.error = !text && why.mark ? "Say why in one sentence." : length(text) > LIMITS.why ? `Keep it to ${LIMITS.why} characters or fewer.` : null;
    if (why.error) { cx.notify(); return; }
    this.change(cx, "chat-why-send", [...(why.mark ? ["react", chat.id, String(why.n), why.mark] : ["vote", chat.id, String(why.n), String(why.option)]), ...(text ? ["--why=" + text] : [])],
      () => { if (this.why === why) { this.reasons.delete(this.whyKey(why)); this.why = null; this.reason.set_value(""); } });
  }
  end(n, cx) { this.change(cx, "chat-end-" + n, ["end", this.chat.id, String(n)]); }
  // The command answers with the message as it is now.
  change(cx, button, args, done) {
    const { log } = this;
    this.write(cx, button, async () => {
      const { message } = await chatCommand(this.root, args);
      if (message && log.items[message.metadata.n - 1]) this.take(log, [message]);
      this.kept = null;
      done?.();
    });
  }
  // Any message of the user starts the count again. The mention wakes the ones who were stopped.
  goOn(cx) {
    const { chat, log } = this;
    this.write(cx, "chat-go-on", async cx => {
      const agents = await chatCommand(this.root, ["agents"]);
      const names = chat.held.ids.map(id => agents.find(a => a.id === id)).filter(Boolean).map(a => "@" + (a.number_handle || a.handle));
      if (chat.held.reason === "conversation") names.push("@all");
      this.sent(await chatCommand(this.root, ["send", chat.id, "--", [...names, "Go on."].join(" ")]), log, cx);
    });
  }
  invite(agent, cx) {
    const { chat } = this;
    this.write(cx, INVITE, async () => { this.after(await chatCommand(this.root, ["invite", chat.id, agent.number_handle || agent.handle])); });
  }
  finish(cx) {
    const { chat } = this, sent = this.summary.value(), text = sent.trim();
    if (this.mode !== "close" || !chat) return;
    this.write(cx, "chat-close-confirm", async () => {
      await chatCommand(this.root, ["close", chat.id, ...(text ? ["--summary=" + text] : [])]);
      const key = this.key(chat.id), draft = drafts.get(key);
      if (draft) {
        draft.summary = typedSince(draft.summary, sent);
        if (!wordsOf(draft).trim()) drafts.delete(key);
      }
      if (this.selected !== chat.id || !this.composer) return;
      this.mode = null;
      this.summary.set_value(typedSince(this.summary.value(), sent));
      if (this.log) this.log.follow = true;
    });
  }
  reopen(cx) {
    const { chat } = this;
    this.write(cx, "chat-reopen", async () => { await chatCommand(this.root, ["reopen", chat.id]); });
  }
  start(cx) {
    const { form } = this, title = form.title.value().trim(), text = form.text.value().trim(), ticket = form.ticket.value().trim();
    const picked = (this.agents || []).filter(a => form.picked.has(a.id));
    form.error = !title ? "Say what it is about." : length(title) > LIMITS.title ? `Keep the subject to ${LIMITS.title} characters or fewer.`
      : !picked.length ? "Choose who takes part." : length(text) > LIMITS.text ? `Keep a message to ${LIMITS.text} characters or fewer.` : null;
    if (form.error) { cx.notify(); return; }
    this.write(cx, "chat-start", async () => {
      const made = await chatCommand(this.root, ["open", "--with=" + picked.map(a => a.number_handle || a.handle).join(","),
        ...(ticket ? ["--ticket=" + ticket.toUpperCase()] : []), ...(text ? ["--text=" + text] : []), "--", title]);
      this.after(made);
      const left = typedSince(form.text.value().trimStart(), text);
      for (const key of ["title", "text", "ticket"]) form[key].set_value("");
      form.picked.clear();
      this.show(made.chat);
      if (left.trim()) this.composer.set_value(left);
    });
  }

  // ── People ──
  // Who an id is: a name, what to add in small, what they work on, and what avatar() draws.
  // Read once a draw: a name stands in many places of it.
  who(id, chat) {
    const key = `${chat?.id} ${id}`;
    if (!this.known.has(key)) this.known.set(key, this.nameAndFace(id, chat));
    return this.known.get(key);
  }
  nameAndFace(id, chat) {
    if (id === "user") return { id, name: "You", note: "", face: { id, name: "You" } };
    if (id === "director") return { id, name: "Director", note: "", face: { id, name: "Director" } };
    if (id === "lead") {
      const lead = teamOf(this.root)?.lead, name = lead?.name;
      return { id, name: name || "Lead", note: name ? "Lead" : "", face: { id, name: name || "Lead", avatar: lead?.avatar } };
    }
    const p = chat?.people?.find(p => p.id === id) || {}, number = p.number ? `Dev #${p.number}` : "";
    const name = oneLine(p.name) || number || oneLine(id.replace(/^dev:/, ""));
    const face = p.member && teammate(this.root, p.member);
    return { id, name, note: name === number ? "" : number, task: oneLine(p.task), face: face && !face.unknown ? face : { id, name: p.name ? name : String(p.number || name) } };
  }
  // The user last: "Mia, Dev #2 and you".
  names(chat, ids = chat.people.filter(p => !p.left).map(p => p.id)) {
    const you = ids.includes("user");
    return listed([...ids.filter(id => id !== "user").map(id => this.who(id, chat).name), ...(you ? ["you"] : [])]);
  }
  // The same, short enough for one line: "Mia, Dev #2, Dev #4 and 3 others".
  few(chat, ids = chat.people.filter(p => !p.left).map(p => p.id)) {
    if (ids.length <= 4) return this.names(chat, ids);
    const first = [...ids.filter(id => id !== "user"), ...ids.filter(id => id === "user")];
    return `${first.slice(0, 3).map(id => this.who(id, chat).name).join(", ")} and ${ids.length - 3} others`;
  }
  faces(t, chat, high, bg) {
    const people = chat.people.filter(p => !p.left).sort((a, b) => (a.id === "user") - (b.id === "user"));
    const shown = people.length > 5 ? people.slice(0, 4) : people;
    return line(0).flex_none()
      .children(shown.map((p, i) => div().flex_none().p(1).rounded_full().bg(bg).when(i > 0, el => el.ml(-6))
        .child(avatar(t, this.who(p.id, chat).face, high))))
      .when(people.length > shown.length, el => el.child(text(t, "+" + (people.length - shown.length), "small", t.muted).pl(4)));
  }

  // ── Drawing ──
  render(t, cx) {
    this.known.clear();
    const root = v_flex().id("chat-page").relative().size_full().min_h(0).min_w(0).overflow_hidden()
      .bg(t.panel).text_color(t.text).font_family(t.type.ui).text_size(type.control).line_height(lineHeight.control)
      .on_size_change(({ width }, cx) => {
        const logical = Math.round(width / (settings().zoom || 1));
        if (this.width !== logical) { this.width = logical; cx.notify(); }
      });
    if (!this.chats || !this.directorFocus) return root.child(this.framed(t, this.error
      ? this.problem(t, "The conversations cannot be read", this.error) : ChatPart.loading(t)));
    const { wide, open } = this, body = !this.chats.length && this.mode !== "new"
      ? this.framed(t, this.middle(emptyState(t, { icon: "chat", title: "No conversations yet", text: "Your lead and devs ask each other things here. Read along, step in or start one.",
        action: button(t, this, "chat-new", "New conversation", (_, cx) => this.setMode("new", cx), "secondary", uiIcon(t, "plus")) })))
      : h_flex().size_full().min_h(0).min_w(0).items_stretch()
        .when(wide || !open, el => el.child(this.list(t, wide)))
        .when(wide || open, el => el.child(v_flex().id("chat-main").flex_1().min_w(0).min_h(0)
          .child(this.mode === "new" ? this.newForm(t, wide) : this.chat ? this.conversation(t, wide)
            : this.middle(text(t, "Choose a conversation", "control", t.muted)))));
    // The keys around this page look at the bar's own view for a field being typed in. Tell it.
    this.keys.root(root).child(div().size_full().min_h(0).min_w(0).child(body)
      .on_key_down(e => { if (this.directorTyping || menuOpen(this)) this.owner.directorTyped = { key: e.keystroke, at: Date.now() }; }));
    syncControls(this, cx);
    return root;
  }
  middle(el) { return v_flex().size_full().items_center().justify_center().child(el); }
  problem(t, title, words) {
    return this.middle(emptyState(t, { title, text: words, action: button(t, this, "chat-retry", "Try again", (_, cx) => this.retry(cx)) }));
  }
  notes(t, id, words, color, clear) {
    return line().id(id).flex_none().w_full().max_w(size.readMax).pl(12).pr(6).py(6).rounded(radius.card).bg(color + "18")
      .child(text(t, oneLine(words), "control", color).flex_1().min_w(0).whitespace_normal())
      .child(iconButton(t, this, id + "-close", uiIcon(t, "close", 14), "Dismiss", (_, cx) => { clear(); cx.notify(); }, { small: true }));
  }
  // On top of the list, or of the page while there is no list.
  head(t) {
    return viewHeader(t, this, { right: [this.chats && iconButton(t, this, "chat-new", uiIcon(t, "plus"), "New conversation", (_, cx) => this.setMode("new", cx))] });
  }
  framed(t, body) { return v_flex().size_full().min_h(0).min_w(0).child(this.head(t)).child(div().flex_1().min_h(0).min_w(0).child(body)); }

  list(t, wide) {
    const box = v_flex().id("chat-list").min_h(0).min_w(0).bg(t.panel).when(wide, el => el.flex_none().w(LIST).border_r_1().border_color(t.divider))
      .when(!wide, el => el.flex_1())
      .child(this.head(t));
    if (this.error) box.child(div().p(8).child(this.notes(t, "chat-error", `Showing what was read last. ${this.error}`, t.attention, () => { this.error = null; })));
    const all = sections(this.chats, this.kept), find = id => this.chats.find(c => c.id === id);
    const items = all.flatMap(({ key, title, items }) => {
      const open = this.unfolded(key), head = { group: key, label: title, count: items.length, open };
      return all.length === 1 && key === "open" ? items : [head, ...open ? items : []];
    });
    return box.child(rowList(t, this, "chat-rows", { items, height: ROW, label: "Conversations", selected: this.mode === "new" ? null : this.selected,
      row: chat => this.listRow(t, chat), onOpen: (id, cx) => this.select(find(id), cx),
      // Beside the list, the conversation follows the arrows.
      onMove: (id, cx) => { if (this.wide) this.select(find(id), cx); },
      onToggle: (key, cx) => { this.folds.set(key, !this.unfolded(key)); cx.notify(); } }));
  }
  // What it is about, then where it stands in words. An icon and a word always come with the color.
  // Under Talking, the group says enough of a conversation where nobody waits: its ticket and its time stand beside a title that leaves them room.
  listRow(t, chat) {
    const on = this.selected === chat.id && this.mode !== "new", closed = chat.state !== "open", fresh = on ? 0 : chat.unread;
    const { icon, ink, words, dated, quiet } = standing(chat, ids => this.few(chat, ids)), title = oneLine(chat.title), ticket = chat.ticket && oneLine(chat.ticket);
    const said = quiet && !(this.kept?.id === chat.id && this.kept.place === "you") ? "" : words, time = dated ? "" : ago(chat.updated_at) || "", end = said ? time : [ticket, time].filter(Boolean).join(" · ");
    const beside = (said || !fresh) && title.length * 6 + end.length * 5.5 < (this.wide ? LIST : this.width || LIST) - 72, below = said || (beside ? "" : end), last = words => rowText(t, words).flex_none();
    return [line(0).flex_none().size(16).justify_center().child(uiIcon(t, icon, 14, t[ink])), v_flex().flex_1().min_w(0).gap(4)
      .child(line().child(rowTitle(t, title, closed && !on ? t.secondary : t.text).when(fresh > 0, el => el.font_semibold())).when(beside && end, el => el.child(last(end))))
      .when(below || fresh, el => el.child(line(6).child(rowText(t, below, ink === "action" || ink === "attention" ? t[ink] : t.secondary).flex_1().min_w(0))
        .when(fresh > 0, el => el.child(rowText(t, fresh + " new", t.doing).flex_none().font_medium()))
        .children(said ? [!beside && time, ticket].filter(Boolean).map(last) : [])))];
  }

  // The bar of the right part. On a narrow page an arrow goes back to the list.
  topBar(t, title, wide, parts) {
    return viewHeader(t, this, { title, back: wide ? null : cx => { this.mode = null; if (!this.back(cx)) cx.notify(); }, ...parts });
  }
  conversation(t, wide) {
    const { chat, log } = this, open = chat.state === "open", free = !this.saving;
    return v_flex().id("chat-conversation").size_full().min_h(0).min_w(0)
      .child(this.topBar(t, oneLine(chat.title), wide, {
        left: [chat.ticket && smallButton(t, this, "chat-ticket", oneLine(chat.ticket),
          (_, cx) => this.owner.openItem?.({ id: chat.ticket, folder: this.owner.boardFolder }, cx), "ghost", null, { tip: "Open the ticket" }).text_color(t.secondary)],
        right: [this.faces(t, chat, 20, t.panel).id("chat-members").tooltip(this.names(chat)), open && line(4).flex_none().child(this.inviter(t, chat, free))
          .child(iconButton(t, this, "chat-close", uiIcon(t, "check"), "Close this conversation",
            free ? (_, cx) => this.setMode(this.mode === "close" ? null : "close", cx) : null, { active: this.mode === "close" }))] }))
      .child(this.band(t, chat, log, free))
      .when(Boolean(log.error && log.last), el => el.child(line(0).flex_none().px(16).pb(8).justify_center()
        .child(this.notes(t, "chat-log-error", `Showing what was read last. ${log.error}`, t.attention, () => { log.error = null; }))))
      .child(div().relative().flex_1().min_h(0).min_w(0).child(this.messages(t, chat, log)).child(this.logKeys(t, chat, log))
        .when((log.below > 0 || log.from != null) && menuOpen(this) !== MENTION, el => el.child(line(0).absolute().left(0).right(0).bottom(8).justify_center()
          .child(smallButton(t, this, "chat-below", log.below ? `${log.below} new ${log.below > 1 ? "messages" : "message"} ↓` : "Last messages ↓",
            (_, cx) => { this.toEnd(log, cx); cx.notify(); })))))
      .child(this.foot(t, chat, open));
  }
  // At the top: who waits for whom and what they do now, or how it ended. It keeps its height while people answer.
  band(t, chat, log, free) {
    const status = statusOf(chat), { on, since, n, state } = status, asked = log.items[n - 1]?.metadata, words = (said, color = t.text) => text(t, said, "control", color);
    const roomy = (this.width || 1000) >= 640; // else the second line needs the place, and each message says the task
    const person = id => {
      const { name, task } = this.who(id, chat);
      return [words(name).font_medium().flex_none(), ...(task && roomy ? [words("· " + few(task, 32), t.muted).min_w(0).truncate()] : [])];
    };
    const row = (icon, ink, first, second, end) => line(0).flex_none().w_full().px(16).py(8).justify_center().child(line(12).id("chat-band").role("status").w_full().max_w(size.readMax).min_h(56).pl(12).pr(8).py(8)
      .rounded(radius.card).bg(t.tile).child(uiIcon(t, icon, 16, t[ink])).child(v_flex().flex_1().min_w(0).gap(2).child(first).when(second, el => el.child(text(t, second, "small", t.secondary).min_w(0).when(roomy, el => el.truncate()).when(!roomy, el => el.whitespace_normal()).tooltip(second))))
      .children(end ? [end] : []));
    if (state === "held") {
      const { reason, limit, ids } = chat.held;
      return row("pause", "attention", words(reason === "conversation" ? `Paused after ${limit} messages without you.`
        : `Paused: ${this.names(chat, ids)} sent ${limit} messages${ids.length > 1 ? " each" : ""} without you or the lead.`).whitespace_normal(), null,
      this.action(t, "chat-go-on", "Let them go on", free, cx => this.goOn(cx)));
    }
    if (state === "settled") {
      // Before the command knew the outcome, it was the first lines of the summary.
      const last = status.outcome || oneLine(foldOf(log.items.findLast(m => m.metadata.event === "closed")?.parts[0]?.text).start.flatMap(block => block.lines).join(" "));
      return row("check", "working", words(last || "This conversation is closed.").font_medium().whitespace_normal(), `Settled by ${this.names(chat, [chat.closed_by || "lead"])} · ${ago(chat.closed_at) || ""}`);
    }
    if (state === "waiting") {
      const you = waitsForUser(status), by = status.by || asked?.from.id || (status.mention && log.items.findLast(m => m.metadata.mentions?.includes("user"))?.metadata.from.id);
      const ids = on === "anyone" ? [] : on.map(p => p.id), poll = asked?.ask?.kind === "poll", long = waited(since), short = ["just now", ""].includes(long) ? "Asked just now." : long.startsWith("since") ? `Waiting ${long}.` : `Waiting for ${long}.`;
      const first = line(4).children(by ? person(by) : []).child(words(by ? by === "user" ? "wait for" : "waits for" : "Waits for", t.secondary).flex_none())
        .children(on === "anyone" ? [words("anyone who knows").font_medium().min_w(0).truncate()] : ids.length === 1 && ids[0] !== "user" ? person(ids[0]) : [words(this.few(chat, ids)).font_medium().min_w(0).truncate()]);
      const now = on === "anyone" ? ["The first answer is enough."] : you ? [poll ? "Choose an option below." : "Answer below."] : on.slice(0, 2).map(p => doingWords(p, this.who(p.id, chat).name));
      // A question to the user alone: the message and the field under it say the rest.
      return row(you ? "ask" : "clock", you ? "action" : "attention", first, you && ids.length === 1 && asked?.ask?.kind === "question" ? null : [short, ...now].filter(Boolean).join(" "),
        asked && smallButton(t, this, "chat-to-question", poll ? "See the poll" : "See the question", (_, cx) => this.jump(n, cx), "ghost"));
    }
    const here = chat.people.filter(p => !p.left).map(p => this.who(p.id, chat)).filter(who => who.task).map(who => `${who.name}: ${few(who.task)}`);
    return row("chat", "secondary", words("Nobody waits for an answer.").font_medium().whitespace_normal(), here.join(" · ") || `Last message ${ago(chat.updated_at) || "just now"}`);
  }

  // ── Messages ──
  messages(t, chat, log) {
    if (log.error && !log.last) return this.problem(t, "This conversation cannot be read", log.error);
    const known = handlesOf(chat);
    // Tab reaches the messages as one stop. The keys then go from one to the next and act on it.
    return v_flex().id("chat-messages-" + chat.id).size_full().min_h(0).min_w(0).track_scroll(log.scroll).overflow_y_scrollbar()
      // The part under it grows while the user writes. Who was at the end stays there.
      .on_size_change((_size, cx) => { if (log.pinned) { this.toEnd(log, cx); cx.notify(); } })
      .items_center().px(16).gap(8)
      .children(log.rows.map(row => div().flex_none().w_full().max_w(size.readMax).min_w(0).child(this.part(t, chat, row, known))))
      .child(div().flex_none().h(1).w_full());
  }
  // Drawn beside the scrolled part, so that it is no row of it.
  logKeys(t, chat, log) {
    return focusKey(t, this, LOG, () => {}, "Messages", { role: "list_box", keys: (e, cx) => this.logKey(e, chat, log, cx) }).focus(s => s.border_0());
  }
  logKey(e, chat, log, cx) {
    const { modifiers: mods = {} } = e, shown = log.shown.filter(m => !m.metadata.event), at = shown.findIndex(m => m.metadata.n === log.cursor);
    if (mods.control || mods.alt || mods.platform || mods.shift || !shown.length) return;
    const go = to => { log.cursor = shown[Math.max(0, Math.min(to, shown.length - 1))].metadata.n; log.pinned = false; this.scrollTo(log, () => this.rowOf(log, log.cursor), cx); };
    const m = shown[at] || shown.at(-1), { n, ask, reply_to: reply } = m.metadata, open = chat.state === "open", votes = open && ask?.state === "waiting" && ask.options;
    const mark = Object.keys(MARKS).find(name => MARKS[name].key === e.key);
    const run = { up: () => go(at < 0 ? shown.length - 1 : at - 1), down: () => go(at < 0 ? shown.length - 1 : at + 1), home: () => go(0), end: () => go(shown.length - 1),
      enter: () => this.unfold(log, m, cx), left: reply && (() => this.jump(reply, cx)), r: open && m.metadata.from.id !== "user" && (() => this.answer(n, cx)) }[e.key]
      || (mark && open && m.metadata.from.id !== "user" && (() => this.mark(m, mark, cx))) || (votes?.[Number(e.key) - 1] && (() => this.vote(m, Number(e.key), cx)));
    if (!run) return;
    cx.stop_propagation();
    if (!e.is_held || ["up", "down"].includes(e.key)) run();
    cx.notify();
  }
  // The message under the pointer or the keyboard: it shows the marks to put.
  near(log, n) {
    const on = id => Boolean(this.directorFocus.get(id)?.is_focused?.());
    return this.over === n || (log.cursor === n && (on(LOG) || on("chat-answer-" + n) || Object.keys(MARKS).some(mark => on(`chat-mark-${n}-${mark}`))));
  }
  unfold(log, { metadata: { n } }, cx) {
    if (!log.unfolded.delete(n)) log.unfolded.add(n);
    cx.notify();
  }
  // Something to click inside the messages. The keyboard gets there through the keys of the message, not one Tab after another.
  tap(t, el, id, click, name) { return el.id(id).relative().cursor_pointer().on_click(click).child(focusKey(t, this, id, click, name).tab_index(-1)); }

  part(t, chat, row, known) {
    const rule = (words, color) => line().w_full().py(4).child(div().flex_1().h(1).bg(t.divider)).child(text(t, words, "small", color)).child(div().flex_1().h(1).bg(t.divider));
    if (row.kind === "earlier") return line(0).justify_center().child(smallButton(t, this, "chat-earlier",
      `Show earlier messages (${row.count})`, (_, cx) => this.turnPage(-1, cx), "ghost"));
    if (row.kind === "later") return line(0).justify_center().child(smallButton(t, this, "chat-later",
      `Show later messages (${row.count})`, (_, cx) => this.turnPage(1, cx), "ghost"));
    if (row.kind === "day") return rule(dayName(row.at), t.muted);
    if (row.kind === "new") return rule("New", t.doing);
    if (row.kind === "event") return this.event(t, chat, row, known);
    const who = this.who(row.by, chat), mine = row.by === "user", about = [who.note, few(who.task || "", 60)].filter(Boolean).join(" · ");
    const said = row.items.map(m => this.item(t, chat, m, known, mine)), small = words => text(t, words, "small", t.muted);
    if (mine) return v_flex().w_full().items_end().gap(4).child(line().child(small("You")).child(small(clock(row.at)))).children(said);
    return h_flex().w_full().min_w(0).gap(12).items_start()
      .child(avatar(t, who.face, 28))
      .child(v_flex().flex_1().min_w(0).gap(4)
        .child(line().child(text(t, who.name, "control", t.text).font_semibold().flex_none().max_w("50%").truncate())
          .when(about, el => el.child(small(about).min_w(0).truncate())).child(small(clock(row.at)).flex_none()))
        .children(said));
  }
  // Who came and went, in one quiet line. The end has the summary under it.
  event(t, chat, { items }, known) {
    const acts = [];
    for (const { m, event } of items) {
      const { from, who = [] } = m.metadata, verb = { opened: "started this", invited: "added", joined: "added", left: "left", closed: "closed this", reopened: "opened this again" }[event] || oneLine(event);
      if (acts.at(-1)?.by !== from.id) acts.push({ by: from.id, did: [] });
      const { did } = acts.at(-1);
      if (verb === "added" && did.at(-1)?.verb === verb) did.at(-1).who.push(...who.filter(id => !did.at(-1).who.includes(id)));
      else did.push({ verb, who: [...who] });
    }
    const words = acts.map(({ by, did }) => `${this.who(by, chat).name} ${listed(did.map(({ verb, who }) => who.length ? `${verb === "added" ? verb : verb + " with"} ${this.names(chat, who)}` : verb))}`).join(" · ");
    const { m, event } = items.at(-1), said = `${words} · ${clock(m.metadata.at)}`;
    const told = chat.state !== "open" && oneLine(m.parts[0]?.text) === oneLine(statusOf(chat).outcome); // the band says all of it already
    return v_flex().w_full().items_center().gap(8).py(4)
      .child(text(t, said, "small", t.muted).id("chat-event-" + m.metadata.n).max_w("100%").truncate().tooltip(said))
      .when(event === "closed" && m.parts[0]?.text && !told, el => el.child(v_flex().w_full().px(12).pt(8).rounded(radius.card).bg(t.tile)
        .child(text(t, "How it ended", "small", t.muted)).child(this.item(t, chat, m, known))));
  }
  // One message and what people did with it. Its last line is always there, so that a new mark moves nothing.
  item(t, chat, m, known, mine) {
    const { n, ask } = m.metadata, { log } = this, lit = log.flash === n, ring = log.cursor === n && this.directorFocus.get(LOG)?.is_focused?.();
    const said = ask?.kind === "poll" ? this.pollCard(t, chat, m, known) : ask ? this.questionCard(t, chat, m, known) : this.said(t, chat, m, known, mine);
    return v_flex().id("chat-say-" + n).relative().w_full().min_w(0).when(mine, el => el.items_end())
      .on_hover((over, cx) => { if (over ? this.over !== n : this.over === n) { this.over = over ? n : null; cx.notify(); } })
      .when(lit || ring, el => el.child(div().absolute().top(-4).bottom(0).left(-8).right(-8).rounded(radius.card).when(lit, el => el.bg(t.hover)).when(ring, el => el.border_2().border_color(t.action))))
      .child(mine && !ask ? div().relative().max_w("85%").min_w(0).px(12).py(8).rounded(radius.card).bg(t.selected).child(said) : div().relative().w_full().min_w(0).child(said))
      .child(this.strip(t, chat, m, mine))
      .when(this.why?.n === n, el => el.child(this.whyField(t)));
  }
  gist(m) { return m.gist ??= gist(m.parts[0]?.text); }
  look(m, known) {
    if (m.look) return m.look;
    const { to, rest } = addressed(m.parts[0]?.text, known), { start, more, whole } = foldOf(rest);
    const ready = all => all?.map(block => block.code ? block : { lines: block.lines.map(words => ({ text: words, words: pieces(words, known) })) });
    return m.look = { to, whole, start: ready(start), more: ready(more) };
  }
  said(t, chat, m, known, mine) {
    const { n, reply_to: reply } = m.metadata, answered = reply && this.log.items[reply - 1], { to, start, more, whole } = this.look(m, known), open = more && this.log.unfolded.has(n);
    const box = v_flex().min_w(0).gap(8).text_size(type.body).line_height(lineHeight.body).text_color(t.text), first = open && whole ? more : start;
    const draw = (list, from) => list.map((block, i) => block.code ? this.code(t, block, `chat-copy-${n}-${from + i}`, mine) : v_flex().min_w(0).children(block.lines.map(words => this.words(t, words))));
    if (answered) {
      const words = `${this.who(answered.metadata.from.id, chat).name}: ${this.gist(answered)}`;
      box.child(this.tap(t, line(6).max_w("100%"), "chat-quote-" + n, (_, cx) => this.jump(reply, cx), "Go to the message it answers: " + words)
        .child(uiIcon(t, "reply", 14, t.muted)).child(text(t, words, "small", t.muted).flex_1().min_w(0).truncate()).hover(s => s.bg(t.hover)));
    }
    if (to.length) box.child(text(t, `To ${to.includes("all") ? "everyone here" : this.few(chat, to)}`, "small", t.muted).min_w(0).truncate());
    return box.children(draw(first, 0)).when(open && !whole, el => el.child(v_flex().min_w(0).gap(8).text_color(t.secondary).children(draw(more, start.length))));
  }
  // Under a message: its details, the marks people put, why someone disagrees, and the marks to put.
  strip(t, chat, m, mine) {
    const { n, marks = [], ask, event } = m.metadata, { log } = this, { more } = m.look || {}, open = chat.state === "open" && !event, free = !this.saving;
    const el = line(4).relative().w_full().h(STRIP).flex_none().when(mine, el => el.justify_end());
    if (more) {
      const shown = log.unfolded.has(n), words = shown ? "Hide details" : "Show details";
      el.child(this.tap(t, line(4).flex_none().h(STRIP).pr(6).rounded(radius.mark), "chat-details-" + n, (_, cx) => this.unfold(log, m, cx), words).hover(s => s.bg(t.hover))
        .child(uiIcon(t, shown ? "chevron-down" : "chevron-right", 12, t.muted)).child(text(t, words, "small", t.secondary)));
    }
    for (const [mark, { icon, word, ink }] of Object.entries(MARKS)) {
      const by = marks.filter(item => item.mark === mark), own = by.some(item => item.id === "user");
      if (!by.length) continue;
      const names = this.names(chat, by.map(item => item.id)), chip = line(4).flex_none().h(20).px(6).rounded(10).border_1().border_color(own ? t.control : t.tile).bg(own ? t.selected : t.tile)
        .tooltip(`${word}: ${names}${own ? ". Click to take yours away." : ""}`).child(uiIcon(t, icon, 14, t[ink])).child(text(t, `${word} ${by.length}`, "small", own ? t.text : t.secondary));
      el.child(open && !mine && free ? this.tap(t, chip, `chat-chip-${n}-${mark}`, (_, cx) => this.mark(m, mark, cx), `${word}: ${names}`) : chip.id(`chat-chip-${n}-${mark}`));
    }
    const why = marks.filter(item => item.why).map(item => `${this.who(item.id, chat).name}: ${oneLine(item.why)}`).join(" · ");
    el.child(why ? text(t, why, "small", t.secondary).id("chat-reasons-" + n).flex_1().min_w(0).truncate().tooltip(why) : div().when(!mine, el => el.flex_1()));
    // No mark on one's own message.
    if (!open || mine || !this.near(log, n)) return el;
    return el.child(line(2).flex_none().children(Object.entries(MARKS).map(([mark, { icon, word, key, ink }]) => iconButton(t, this, `chat-mark-${n}-${mark}`, uiIcon(t, icon, 14, t[ink]),
      `${word} (${keyText(key)})`, free ? (_, cx) => this.mark(m, mark, cx) : null, { small: true, active: this.mineOn(m) === mark })))
      .child(iconButton(t, this, "chat-answer-" + n, uiIcon(t, "reply", 14), `Answer this message (${keyText("r")})`, (_, cx) => this.answer(n, cx), { small: true })));
  }
  whyField(t) {
    const { why } = this;
    return v_flex().w_full().gap(4).pb(8).child(line().w_full().child(div().flex_1().min_w(0).child(input(t, this, "chat-why", { label: why.mark ? "Why you disagree" : "Why you chose this", error: why.error })))
      .child(this.action(t, "chat-why-send", why.mark ? "Disagree" : "Save", !this.saving, cx => this.giveWhy(cx)))
      .child(iconButton(t, this, "chat-why-cancel", uiIcon(t, "close", 14), "Cancel", (_, cx) => { this.reasons.delete(this.whyKey(this.why)); this.why = null; cx.notify(); })))
      .when(why.error, el => el.child(text(t, why.error, "small", t.danger)));
  }
  // ── Questions and polls ──
  askCard(t, icon, ink, title, state, stateInk) {
    return v_flex().w_full().min_w(0).gap(8).px(12).py(10).rounded(radius.card).bg(t.tile)
      .child(line().child(uiIcon(t, icon, 14, t[ink])).child(text(t, title, "small", t.secondary).font_medium().flex_1().min_w(0).truncate())
        .child(text(t, state, "small", t[stateInk]).font_medium().flex_none()));
  }
  questionCard(t, chat, m, known) {
    const { ask, marks = [], at, from, n } = m.metadata, waits = ask.state === "waiting" && chat.state === "open", free = !this.saving, answer = ask.answer && this.log.items[ask.answer - 1];
    const everyone = ask.to === "anyone", asked = everyone ? [] : ask.to, you = asked.includes("user"), names = everyone ? "anyone who knows" : this.few(chat, asked);
    const box = this.askCard(t, "ask", waits ? you ? "action" : "attention" : "muted", `${from.id === "user" ? "Your question" : "Question"} for ${names}`,
      ask.state === "answered" ? "Answered" : waits ? `Waiting · ${waited(at)}` : "Ended without an answer", ask.state === "answered" ? "working" : waits ? you ? "action" : "attention" : "muted")
      .child(this.said(t, chat, m, known));
    const foot = line().min_h(28);
    if (waits && you) return box.child(foot.flex_wrap().child(this.action(t, `chat-yes-${n}`, "Yes", free, cx => this.mark(m, "agree", cx)))
      .child(this.action(t, `chat-no-${n}`, "No…", free, cx => this.mark(m, "disagree", cx)))
      .child(button(t, this, `chat-write-${n}`, "Write an answer", (_, cx) => this.answer(n, cx), "ghost")).child(text(t, "This is only an answer. It approves no command and no merge.", "small", t.muted).min_w(0).whitespace_normal()));
    if (waits) {
      const on = statusOf(chat), people = asked.map(id => ({ id, ...(on.n === n && Array.isArray(on.on) ? on.on.find(p => p.id === id) : null) }));
      return box.child(foot.child(line(12).flex_1().min_w(0).overflow_hidden().children(everyone ? [text(t, "The first answer is enough.", "small", t.muted)] : people.map(({ id, doing, paused, read }) => line(6).flex_none().child(avatar(t, this.who(id, chat).face, 16))
        .child(text(t, [this.who(id, chat).name, paused ? "paused" : { working: read ? "has read it, working" : "working", idle: read ? "has read it" : "being woken", stopped: "stopped" }[doing]].filter(Boolean).join(" · "), "small", t.secondary)))))
        .child(from.id === "user" ? this.action(t, "chat-end-" + n, "End question", free, cx => this.end(n, cx), "ghost")
          : smallButton(t, this, `chat-write-${n}`, "Answer", (_, cx) => this.answer(n, cx), "ghost")));
    }
    const marked = marks.find(mark => ask.answered_by?.includes(mark.id) && ["agree", "disagree"].includes(mark.mark)), by = this.names(chat, ask.answered_by || []);
    const words = answer ? `${this.who(answer.metadata.from.id, chat).name}: ${this.gist(answer)}` : marked ? `${by}: ${marked.mark === "agree" ? "yes" : "no"}${marked.why ? `. ${oneLine(marked.why)}` : ""}` : by && `Answered by ${by}`;
    return words ? box.child(foot.child(text(t, words, "small", t.text).flex_1().min_w(0).truncate())
      .when(answer, el => el.child(smallButton(t, this, `chat-see-${n}`, "See the answer", (_, cx) => this.jump(ask.answer, cx), "ghost")))) : box;
  }
  pollCard(t, chat, m, known) {
    const { ask, at, from, n } = m.metadata, { options, most, voted, best, left } = pollOf(ask), waits = ask.state === "waiting" && chat.state === "open", free = !this.saving;
    const you = Array.isArray(ask.to) && ask.to.includes("user"), own = options.findIndex(option => option.votes.some(vote => vote.id === "user")) + 1, count = (many, word) => `${many} ${word}${many === 1 ? "" : "s"}`;
    const box = this.askCard(t, "poll", waits ? "text" : "muted", `${from.id === "user" ? "Your poll" : "Poll"} for ${Array.isArray(ask.to) ? this.few(chat, ask.to) : "everyone here"}`,
      waits ? `Open · ${waited(at)}` : "Ended", waits ? you && !own ? "action" : "attention" : "muted").child(this.said(t, chat, m, known));
    box.child(v_flex().w_full().gap(4).children(options.map((option, i) => {
      const many = option.votes.length, mine = own === i + 1, won = !waits && best.length === 1 && best[0] === option, id = `chat-vote-${n}-${i + 1}`;
      const names = option.votes.map(vote => this.who(vote.id, chat).name + (vote.why ? `: ${oneLine(vote.why)}` : "")).join(" · ");
      const el = v_flex().w_full().min_w(0).gap(4).px(8).py(6).rounded(radius.action).when(mine, el => el.bg(t.selected))
        .child(line().child(div().flex_none().size(14).rounded_full().border_1().border_color(mine ? t.text : t.control).when(mine, el => el.border_4()))
          .child(text(t, option.text, "control", t.text).flex_1().min_w(0).whitespace_normal().when(mine || won, el => el.font_medium()))
          .when(won, el => el.child(uiIcon(t, "check", 14, t.working))).child(text(t, count(many, "vote"), "small", t.secondary).flex_none()))
        .child(div().ml(22).h(6).rounded(3).bg(t.stroke).overflow_hidden().child(div().h_full().rounded(3).w(`${voted.size ? Math.round(many / voted.size * 100) : 0}%`).bg(won ? t.working : t.secondary)))
        // Its line is there before the first vote, so that a vote moves nothing.
        .child(text(t, names || (waits ? "Nobody yet" : "Nobody"), "small", t.muted).id(id + "-names").pl(22).truncate().when(names, el => el.tooltip(names)));
      return waits && free ? this.tap(t, el, id, (_, cx) => this.vote(m, i + 1, cx), `${option.text}, ${count(many, "vote")}${mine ? ", your vote" : ""}`).tab_index(0).hover(s => s.bg(mine ? t.selected : t.hover)) : el.id(id);
    })));
    const result = !most ? "Nobody voted." : best.length > 1 ? `A tie: ${listed(best.map(option => option.text))}, ${count(most, "vote")} each.` : `Most votes: ${best[0].text}, ${most} of ${voted.size}.`;
    return box.child(line().min_h(28).child(text(t, waits ? left.length ? `Still to vote: ${this.few(chat, left)}.` : "Everyone asked has voted." : result, "small", waits ? t.secondary : t.text).flex_none().max_w("60%").truncate())
      .child(text(t, "A poll is an opinion. It approves nothing.", "small", t.muted).flex_1().min_w(0).truncate())
      .when(waits && own > 0, el => el.child(smallButton(t, this, `chat-reason-${n}`, "Say why", (_, cx) => this.askWhy({ n, option: own }, options[own - 1].votes.find(vote => vote.id === "user").why || "", cx), "ghost")))
      .when(waits, el => el.child(this.action(t, "chat-end-" + n, "End poll", free, cx => this.end(n, cx), "ghost"))));
  }
  words(t, { text, words }) {
    if (!text.trim()) return div().h(10);
    if (!words) return div().min_w(0).whitespace_normal().child(text);
    const name = el => el.font_semibold().px(3).rounded(radius.mark).bg(t.doing + "26");
    const look = { mention: name, you: el => name(el).text_color(t.doing),
      code: el => el.font_family(t.type.data).text_size(type.code) };
    return h_flex().min_w(0).flex_wrap().gap_x(3).items_center().pl(/^ */.exec(text)[0].length * 4)
      .children(words.map(word => h_flex().min_w(0).max_w("100%").children(word.map(({ text, kind }) => {
        const el = div().min_w(0).whitespace_normal().child(text);
        return kind ? look[kind](el) : el;
      }))));
  }
  code(t, { lang, lines }, id, mine) {
    const done = this.copied === id;
    return v_flex().w_full().min_w(0).rounded(radius.card).bg(mine ? t.panel : t.tile).overflow_hidden()
      .child(line(0).h(28).pl(12).pr(4).child(text(t, lang || "Code", "small", t.muted).flex_1().min_w(0).truncate())
        .child(smallButton(t, this, id, done ? "Copied" : "Copy", (_, cx) => {
          cx.write_to_clipboard(lines.join("\n"));
          this.copied = id;
          cx.notify();
          cx.timer.after(1500, cx => { if (this.copied === id) { this.copied = null; cx.notify(); } });
        }, "ghost").text_color(t.secondary)))
      .child(div().id(id + "-lines").w_full().min_w(0).overflow_x_scroll().px(12).pb(8)
        .child(v_flex().flex_none().font_family(t.type.data).text_size(type.code).line_height("20px")
          .children(lines.map(words => div().flex_none().whitespace_nowrap().child(words || " ")))));
  }

  // ── Under the messages ──
  foot(t, chat, open) {
    const box = v_flex().id("chat-foot").flex_none().w_full().min_w(0).items_center().gap(8).px(16).pt(8).pb(16);
    if (this.failed) box.child(this.notes(t, "chat-failed", this.failed, t.danger, () => { this.failed = null; }));
    if (this.notice) box.child(this.notes(t, "chat-notice", this.notice, t.attention, () => { this.notice = null; }));
    const inside = el => el.flex_none().w_full().max_w(size.readMax), free = !this.saving;
    if (!open) return box.child(inside(line(12)).pl(12)
      .child(text(t, "This conversation is closed. Open it again to add something.", "control", t.secondary).flex_1().min_w(0).whitespace_normal())
      .child(this.action(t, "chat-reopen", "Reopen", free, cx => this.reopen(cx))));
    if (this.mode === "close") return box.child(inside(v_flex()).min_w(0).gap(8)
      .child(text(t, "Close this conversation", "control", t.text).font_medium())
      .child(textarea(t, this, "chat-summary", { label: "Summary, optional" }))
      .child(line().child(div().flex_1())
        .child(button(t, this, "chat-close-cancel", "Cancel", (_, cx) => this.setMode(null, cx), "ghost"))
        .child(this.action(t, "chat-close-confirm", "Close conversation", free, cx => this.finish(cx)))));
    const { kind } = this, reply = kind === "message" && this.replyTo(chat), answered = reply && this.log.items[reply - 1], ready = free && this.composer.value().trim();
    const poll = kind === "poll", fields = this.options.slice(0, this.choices);
    return box.child(inside(v_flex()).min_w(0).gap(8)
      .when(answered, el => el.child(line(6).id("chat-reply").child(uiIcon(t, "reply", 14, t.muted))
        .child(text(t, `Your answer to ${this.who(answered.metadata.from.id, chat).name}: ${this.gist(answered)}`, "small", t.secondary).flex_1().min_w(0).truncate())
        .when(this.reply, el => el.child(iconButton(t, this, "chat-reply-cancel", uiIcon(t, "close", 14), "Not an answer", (_, cx) => { this.reply = null; cx.notify(); }, { small: true })))))
      .when(kind !== "message", el => el.child(line().child(text(t, "For", "small", t.secondary)).child(this.recipients(t, chat))))
      .child(div().relative().w_full().min_w(0).child(div().absolute().top(0).left(0).child(this.mentions(t)))
        .on_key_down((e, cx) => {
          // The arrows, Tab and Escape belong to the names offered while there are some. Enter comes with the field's own event.
          if (menuOpen(this) === MENTION && ["up", "down", "tab", "escape"].includes(e.keystroke) && menuKey(this, e.keystroke, cx)) cx.stop_propagation();
        }).child(textarea(t, this, "chat-composer", { label: { message: "Message", question: "Question", poll: "Question of the poll" }[kind] })))
      .when(poll, el => el.child(v_flex().w_full().gap(4).children(fields.map((_, i) => input(t, this, "chat-option-" + i, { label: "Option " + (i + 1) })))
        .when(fields.length < LIMITS.options, el => el.child(line(0).child(smallButton(t, this, "chat-option-add", "Add an option", (_, cx) => { this.options[this.choices++].focus(); cx.notify(); }, "ghost", uiIcon(t, "plus", 12)))))))
      .child(line().child(segmented(t, this, "chat-kind", { label: "What you send", value: kind, options: KINDS, onChange: (value, cx) => this.setKind(value, cx) })).child(div().flex_1())
        .when((this.width || 1000) >= 480, el => el.child(line(6).flex_none().child(keycap(t, "mod-enter")).child(text(t, "sends", "small", t.muted))))
        .child(this.action(t, "chat-send", { message: "Send", question: "Ask", poll: "Start poll" }[kind], ready, cx => this.send(cx), "primary"))));
  }
  // Who a question or a poll is for. Someone who is not here yet comes in with it.
  recipients(t, chat) {
    const asked = this.asked(chat), some = Array.isArray(asked) ? asked : [], all = this.kind === "poll" ? "Everyone here" : "Anyone who knows";
    const people = [...new Set([...chat.people.filter(p => !p.left).map(p => p.id), ...(this.agents || []).map(a => a.id)])].filter(id => id !== "user" && id !== "director");
    const pick = id => { this.to = some.includes(id) ? some.filter(other => other !== id) : [...some, id]; };
    const name = id => this.who(id, this.agents?.some(a => a.id === id) && !chat.people.some(p => p.id === id) ? { people: this.agents } : chat).name;
    return menu(t, this, TO, { label: "Who is asked", multi: true, search: false, width: 280, above: true, items: () => [{ id: "anyone", label: all, icon: "team", checked: !some.length, run: () => { this.to = []; } }, "-",
      ...people.map(id => ({ id, label: name(id), hint: chat.people.some(p => p.id === id && !p.left) ? "" : "joins", checked: some.includes(id), run: () => pick(id) }))],
    trigger: toggle => smallButton(t, this, TO, some.length ? listed(some.map(name)) : all, toggle, "secondary", uiIcon(t, "chevron-down", 12)) });
  }
  // A button that writes: it turns while its own write runs, and rests while another one does.
  action(t, id, words, ready, run, variant) {
    return button(t, this, id, words, ready ? (_, cx) => run(cx) : null, variant, null, { loading: this.saving === id });
  }
  // Someone who can be reached, for the menus and the form.
  person(agent) {
    const { name, note, face } = agent.id === "all" ? { name: agent.label } : this.who(agent.id, { people: [agent] });
    const state = agent.state ? statusName(agent.state === "blocked" ? "waiting" : agent.state) : "";
    return { name, face, doing: [note, state, agent.ticket?.id].filter(Boolean) };
  }
  personItem(agent, hint, run) {
    const { name, face, doing } = this.person(agent);
    return { id: agent.id, label: name, hint, tip: doing.join(" · "), keywords: agent.handle, icon: face ? t => avatar(t, face, 16) : "team", run };
  }
  mentions(t) {
    return menu(t, this, MENTION, { label: "Who to wake", search: false, above: true, width: 280,
      items: () => (this.offered || []).map(agent => this.personItem(agent, "@" + oneLine(agent.handle), cx => this.takeSuggestion(agent, cx))) });
  }
  inviter(t, chat, free) {
    const inside = new Set(chat.people.filter(p => !p.left).map(p => p.id));
    return menu(t, this, INVITE, { label: "Invite", anchor: "right", width: 280, loading: !this.agents && !this.agentsError, error: this.agentsError,
      onRetry: cx => { this.agentsAt = 0; this.agentsError = null; this.loadAgents(cx); }, empty: "Everyone who is running is already here",
      items: () => (this.agents || []).filter(agent => !inside.has(agent.id))
        .map(agent => this.personItem(agent, this.person(agent).doing.slice(0, 2).join(" · "), cx => this.invite(agent, cx))),
      trigger: (toggle, open) => iconButton(t, this, INVITE, uiIcon(t, "invite"), "Invite someone",
        free ? (e, cx) => { toggle(e, cx); cx.spawn(cx => this.loadAgents(cx)); } : null, { active: open }) });
  }

  newForm(t, wide) {
    const { form } = this, free = !this.saving, field = (name, hint, ...rows) => [line().pb(6).child(text(t, name, "control", t.text).font_medium()).when(hint, el => el.child(text(t, hint, "small", t.muted))), ...rows];
    const people = this.agents?.length ? this.agents.map(agent => {
      const { name, face, doing } = this.person(agent), id = "chat-pick-" + agent.id, checked = form.picked.has(agent.id);
      return row(t, this, id, { checked, label: `${name}, ${doing.join(", ")}, ${checked ? "chosen" : "not chosen"}`, onOpen: (_, cx) => {
        if (checked) form.picked.delete(agent.id); else form.picked.add(agent.id);
        form.error = null;
        cx.notify();
      } }).child(checkMark(t, checked)).child(avatar(t, face, 20)).child(rowTitle(t, name).flex_none()).child(rowText(t, doing.join(" · ")).flex_1().min_w(0));
    }) : [text(t, this.agentsError || (this.agents ? "Nobody is running now." : "Looking for who is running…"), "control", this.agentsError ? t.danger : t.muted).py(8).whitespace_normal()];
    const wrong = form.error || this.failed;
    return v_flex().id("chat-new-form").size_full().min_h(0).min_w(0).child(this.topBar(t, "New conversation", wide))
      .child(scrollPage("chat-new-scroll", this.formScroll, [
        field("Subject", "", input(t, this, "chat-new-title", { label: "Subject" })),
        field("With", "Everyone you choose is woken", ...people),
        field("Ticket", "Optional", input(t, this, "chat-new-ticket", { label: "Ticket, optional" })),
        field("First message", "Optional", textarea(t, this, "chat-new-text", { label: "First message, optional" })),
        wrong && text(t, oneLine(wrong), "control", t.danger).id("chat-new-error").whitespace_normal(),
        line().child(div().flex_1())
          .child(button(t, this, "chat-new-cancel", "Cancel", (_, cx) => this.setMode(null, cx), "ghost"))
          .child(this.action(t, "chat-start", "Start conversation", free, cx => this.start(cx), "primary")),
      ], { max: size.readMax, pad: wide ? 32 : 16, bottom: 24, gap: 16 }));
  }
}
