/*
 * The Decisions page, read like an inbox: the list at the left, one decision at the right. An answer takes two steps, choose
 * then send, and a write carries the revision on screen: a decision that changed meanwhile is refused.
 * It reads the board of its TicketsPart and has no file of its own. Keep one per bar, call poll(cx) while the page shows.
 * Questions and choices are written by agents: they are only ever drawn as text.
 */
import { div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { settings } from "herdr";
import { radius, size } from "./director.js";
import { button, checkbox, closeMenu, createInput, createList, emptyState, focusKey, iconButton, initControls, input, keyText, line, menu, openMenu, own, releaseControls, removeInput, rowList, rowText, rowTitle, scrollPage, segmented, showToast, spaced, statusIcon, syncControls, text, textarea, toastLayer, typedSince, uiIcon } from "./components.js";
import { LEAD_DECISIONS } from "./common.js";
import { message, ticketCommand, ticketQueue, writtenSince } from "./ticket-model.js";
import { answerEffect, askedRequest, openOutside, outsideIcon, outsideTip, requestFacts } from "./ticket-request.js";
import { TicketsPart } from "./tickets.js";
import { viewHeader } from "./shell.js";
import { ago, shortDate } from "./terms.js";

const INBOX = { wide: 900, list: 340, row: 56 }; // under wide, one part at a time
const LATER = "decision-later", MORE = "decision-more"; // the menus
// What the user chose or typed and did not send, by project and decision. It outlives the page.
const answers = new Map(), asks = new Map(), questions = new Map(); // asks: words for the lead. questions: the one being written when its page closed, by project
const toReview = d => d.status === "decided_by_lead" && !d.acknowledged_at;
const worded = ({ question, why, options }) => [question, why, ...options.flat()].join("").trim();
export const leftAnswers = () => [...[...answers].map(([key, { words }]) => [key, words]), ...[...asks].map(([key, { words }]) => [key, words]), ...[...questions].map(([root, left]) => [root + "\nnew", worded(left)])];
const pending = d => d.status === "open" || d.status === "deferred";
const number = d => Number(d.id.slice(2));

// The four groups of the list. The oldest question first, the latest choice first.
export function inbox(decisions, found = () => true) {
  const shown = decisions.filter(found), of = (test, order) => shown.filter(test).sort(order);
  return [
    { key: "needs", title: "Needs you", items: of(d => d.status === "open", (a, b) => number(a) - number(b)) },
    { key: "lead", title: "Lead chose", items: of(toReview, (a, b) => number(b) - number(a)) },
    { key: "later", title: "Later", items: of(d => d.status === "deferred", (a, b) => a.defer_until.localeCompare(b.defer_until)) },
    { key: "done", title: "Done", items: of(d => !pending(d) && !toReview(d), (a, b) => number(b) - number(a)) },
  ].filter(group => group.items.length);
}
// argparse prints its usage before what went wrong.
const reason = e => /^usage:/.test(e?.message) ? message(e.message.trim().split("\n").at(-1).replace(/^.*?error: /, "")) : message(e);
const isoDate = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");
const localDay = iso => {
  const [year, month, date] = iso.split("-").map(Number);
  return shortDate(new Date(year, month - 1, date));
};
function laterDays() {
  const after = days => { const d = new Date(Date.now()); d.setDate(d.getDate() + days); return d; };
  const monday = (8 - new Date(Date.now()).getDay()) % 7 || 7;
  return [["Tomorrow", 1], ["In 3 days", 3], ["Next Monday", monday], ["In a month", 30]]
    .filter(([, days], i, all) => all.findIndex(other => other[1] === days) === i)
    .map(([label, days]) => ({ label, date: isoDate(after(days)), hint: shortDate(after(days)) }));
}

export class DecisionsPart {
  constructor(board, owner) {
    board.onDecisions = () => this.checkSent();
    Object.assign(this, { board, owner, selected: null, mode: null, searching: false, failed: null, width: null, folds: new Map([["done", true]]) });
  }
  // Handles and fields are made here, never in a render.
  init(cx) {
    initControls(this, cx, [], true);
    this.rows = createList(this, "decision-rows");
    this.scroll = own(this, ScrollHandle.new());
    this.formScroll = own(this, ScrollHandle.new());
    this.query = createInput(this, "decision-search", { placeholder: "Search decisions" });
    this.note = createInput(this, "decision-note", { placeholder: "Add a note, or answer in your own words", rows: [2, 10], onChange: words => this.typed(words) });
    this.ask = createInput(this, "decision-ask", { placeholder: "What do you want to know?", rows: [2, 10], onChange: words => { words.trim() ? asks.set(this.key(this.selected), { words }) : asks.delete(this.key(this.selected)); } });
    this.until = createInput(this, "decision-until", { placeholder: "YYYY-MM-DD", onSubmit: (_, cx) => this.submit(cx) });
  }
  close() {
    if (!this.directorFocus) return;
    this.directorInputs.get(this.directorTyping)?.blur();
    const left = this.draft && this.written();
    if (left && worded(left)) questions.set(this.board.root, left);
    releaseControls(this);
    this.directorFocus = this.draft = null;
  }

  get wide() { return (this.width || 1000) >= INBOX.wide; }
  get decisions() { return this.board.decisions || []; }
  get decision() { return this.decisions.find(d => d.id === this.selected) ?? null; }
  get root() { return this.board.root; }
  // The others are kept as they are typed: only this one lives in its fields.
  get texts() { return this.draft ? [[this.key("new"), worded(this.written())]] : []; }
  nameOf(id) { return this.decisions.find(d => d.id === id)?.question; }
  get locked() { return Boolean(this.board.saving || this.board.error); }
  // A confirmation belongs to the revision it was opened on.
  get step() { return this.mode && this.mode.id === this.decision?.id && this.mode.revision === this.decision.revision ? this.mode.name : null; }
  key(id) { return this.board.root + "\n" + id; }
  // revision: the one the user was reading. A new one keeps the words and asks the user to read again: only a choice confirms it.
  get answer() { return answers.get(this.key(this.selected)); }
  get changed() { const { answer, decision } = this; return Boolean(answer && decision && pending(decision) && answer.revision !== decision.revision); }
  keep(change) {
    const { decision } = this;
    if (!decision) return;
    const next = { option: null, words: "", ...this.answer, ...change, revision: change.option === undefined && this.answer ? this.answer.revision : decision.revision };
    if (next.option == null && !next.words) answers.delete(this.key(decision.id));
    else answers.set(this.key(decision.id), next);
  }

  // ── Reading and moving ──
  // A tab closed before the command replied. Check the file even when another page is open.
  checkSent() {
    for (const d of this.decisions) {
      const key = this.key(d.id), answer = answers.get(key), ask = asks.get(key);
      if (answer && !pending(d) && (!answer.words.trim() || d.status === "answered" && d.revision === answer.revision + 1
          && d.answer === (answer.option ?? answer.words) && (d.answer_text ?? "") === (answer.option ? answer.words : ""))) answers.delete(key);
      if (ask?.sent && this.board.byId.get(d.linked_tickets[0])?.comments?.some(c => c.by === "user"
          && c.text === `About ${d.id}: ${ask.words.trim()}` && writtenSince(c.at, ask.sent))) asks.delete(key);
    }
  }
  poll(cx) {
    if (!this.directorFocus) this.init(cx);
    const { decisions } = this.board, minute = Math.floor(Date.now() / 60000);
    if (this.minute !== minute) { this.minute = minute; cx.notify(); } // "5 min ago"
    if (!decisions) return;
    if (this.selected && !this.decision) this.selected = this.mode = null;
    if (!this.selected && !this.form && this.wide) {
      this.next(cx);
      if (!this.width) this.picked = this.selected;
    }
  }
  // The next question that waits. Without one: "Nothing needs you".
  next(cx, status = "open") {
    const found = inbox(this.decisions).find(group => group.key === (status === "open" ? "needs" : "lead"))?.items[0];
    if (found) this.show(found.id, cx);
    else if (this.selected) { this.selected = this.mode = null; cx.notify(); }
  }
  show(id, cx) {
    if (this.selected === id && !this.form) return;
    this.asking = false;
    closeMenu(this, cx, false);
    this.selected = id;
    this.mode = this.failed = null;
    this.rows.cursor = id;
    const words = this.answer?.words || "";
    this.note.set_value(words);
    this.scroll.scroll_to_item(0);
    cx.notify();
  }
  // From a link: a ticket, the Brief, a workflow, the return summary. confirm: open its Revert question too.
  open(id, cx) {
    if (!this.directorFocus) this.init(cx);
    this.show(id, cx);
    const group = inbox(this.decisions).find(group => group.items.some(d => d.id === id));
    if (group) this.folds.delete(group.key);
    cx.notify();
  }
  // Escape and the arrow of a narrow page. False when there is nothing to leave.
  back(cx) {
    if (this.directorTyping && this.directorTyping !== "decision-search") { /* only leave the field */ }
    else if (this.searching) {
      this.searching = false;
      this.query.set_value("");
    } else if (this.form) this.asking = false;
    else if (this.mode) this.mode = null;
    else if (!this.wide && this.selected) this.selected = null;
    else return false;
    this.owner.keys?.focus();
    cx.notify();
    return true;
  }
  setMode(name, cx) {
    const { decision } = this;
    this.failed = null;
    this.mode = { name, id: decision.id, revision: decision.revision };
    if (name === "later") { this.until.set_value(laterDays()[0].date); this.until.focus(); }
    if (name === "ask") {
      this.ask.set_value(asks.get(this.key(decision.id))?.words ?? "");
      this.ask.focus();
    }
    cx.notify();
  }
  search(cx) {
    this.searching = true;
    if (!this.wide) this.selected = null;
    this.query.focus();
    cx.notify();
  }

  // ── What the shell asks: the keys and the commands of the page ──
  pageList() { return !this.form && this.rows?.shown().length && (this.wide || !this.selected) ? this.rows : null; }
  pageKeys() {
    const d = this.form ? null : this.decision, asks = d && pending(d) && !this.step;
    return {
      "/": cx => this.search(cx), escape: cx => this.back(cx), "mod-enter": cx => this.submit(cx),
      ...asks ? { h: cx => { if (!this.locked) openMenu(this, LATER, cx, { back: this.owner.keys?.handle }); } } : {},
      ...asks ? Object.fromEntries(d.options.slice(0, 9).map((option, i) => [String(i + 1), cx => this.choose(option.label, cx, i)])) : {},
      ...d && toReview(d) && !this.step ? { enter: cx => this.acknowledge(d, cx) } : {},
    };
  }
  pageCommands() {
    const d = this.form ? null : this.decision, section = d ? "This decision" : "", choices = this.decisions.filter(toReview), off = this.locked;
    const step = name => cx => this.setMode(name, cx), ticket = d && this.board.byId?.get(d.linked_tickets[0]);
    return [
      ...d && pending(d) ? [
        { id: "decision-ask", label: "Ask the lead…", icon: "comment", section, disabled: off, run: step("ask") },
        { id: "decision-drop", label: "Drop the question…", icon: "close", section, danger: true, disabled: off, run: step("drop") }] : [],
      ...d && d.status === "decided_by_lead" ? [{ id: "decision-revert", label: "Revert this choice…", icon: "undo", section, disabled: off, run: step("revert") }] : [],
      ...ticket?.id ? [{ id: "decision-ticket", label: `Open ${ticket.id}`, icon: "external", section, run: cx => this.openTicket(ticket.id, cx) }] : [],
      ...choices.length > 1 ? [{ id: "decision-ok-all", label: `OK to all ${choices.length} choices of the lead`, icon: "check", section: section || "Decisions", disabled: off, run: cx => this.acknowledgeAll(cx) }] : [],
      { id: "decision-new", label: "New question", icon: "choice", section: "Create", disabled: off, run: cx => this.newForm(cx) },
    ];
  }
  openTicket(id, cx) { this.owner.openItem?.({ id, folder: this.owner.boardFolder }, cx); }

  // ── Writing, one command at a time, shared with the Board ──
  choose(label, cx, index) {
    if (this.locked || !this.decision) return;
    this.failed = null;
    if (index != null) this.scroll.scroll_to_item(this.firstOption + index);
    // A second click on it goes back to an answer in words.
    this.keep({ option: !this.changed && this.answer?.option === label ? null : label });
    cx.notify();
  }
  typed(words) { if (words !== (this.answer?.words || "")) this.keep({ words }); }
  get ready() { const { answer } = this; return Boolean(answer && !this.changed && !this.locked && (answer.option != null || answer.words.trim())); }
  submit(cx) {
    if (this.form) return this.create(cx);
    const d = this.decision, { step } = this;
    if (!d || this.locked) return false;
    if (step === "drop") return this.decide(d, "drop", [], cx, here => { this.discard(d); if (here) this.next(cx); showToast(this, cx, { text: `${d.id} dropped` }); });
    if (step === "revert") return this.decide(d, "revert", [], cx, () => showToast(this, cx, { text: "The lead will undo it" }));
    if (step === "later") return this.later(d, this.until.value().trim(), cx);
    if (step === "ask") return this.askLead(d, cx);
    if (!pending(d)) return false;
    // What this page shows: another view of the project may have changed the shared draft.
    this.typed(this.note.value());
    if (!this.ready) return false;
    const sent = this.answer, { option, words } = sent;
    this.decide(d, "answer", [...words.trim() ? [`--text=${words}`] : [], ...option != null ? [`--option=${option}`] : []], cx, here => {
      const done = answers.get(this.key(d.id)) === sent;
      if (done) answers.delete(this.key(d.id));
      if (here && done) this.next(cx);
      showToast(this, cx, { text: done ? "Answer sent" : "Answer sent, without what you typed after it" });
    });
  }
  run(id, action, cx, done) {
    const { board } = this;
    if (this.locked) return;
    this.failed = board.closeNotice = null;
    // The user can open another decision meanwhile: it stays, and does not take the error of this one.
    const from = this.selected, form = this.form, here = () => this.selected === from && this.form === form;
    board.lastAt = null; // discard an in-flight board read
    board.saving = id;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await action();
        const stayed = here();
        if (stayed) this.mode = null;
        done?.(stayed);
      } catch (e) {
        if (here() && (from || form)) this.failed = reason(e);
        else showToast(this, cx, { text: reason(e), failed: true });
      }
      board.saving = null;
      board.refresh(cx);
      cx.notify();
    });
  }
  decide(d, action, args, cx, done) {
    this.run(d.id, async () => this.put(await ticketCommand(["decide", action, "--root", this.board.root, "--json", d.id, "--revision", String(d.revision),
      "--queue", ticketQueue(), ...args])), cx, done);
  }
  // Typed for a question that was settled meanwhile: it can only be copied or discarded.
  unsent(d) { return pending(d) ? "" : [answers.get(this.key(d.id))?.words, asks.get(this.key(d.id))?.words].filter(Boolean).join("\n\n"); }
  discard(d) { answers.delete(this.key(d.id)); asks.delete(this.key(d.id)); }
  // The answer of the command is what is stored now. Show it without waiting for the next read.
  put(out) {
    let d;
    try { d = JSON.parse(out); } catch { return null; }
    if (!d?.id) return null;
    this.board.decisions = this.decisions.some(old => old.id === d.id) ? this.decisions.map(old => old.id === d.id ? d : old) : [...this.decisions, d];
    return d;
  }
  later(d, date, cx) {
    this.decide(d, "answer", [`--defer-until=${date}`], cx, here => { if (here) this.next(cx); showToast(this, cx, { text: `${d.id} comes back ${localDay(date)}` }); });
  }
  acknowledge(d, cx) { this.decide(d, "ack", [], cx, here => { if (here) this.next(cx, "lead"); }); }
  // One command a choice, each with the revision on screen: one that changed meanwhile is refused and stays listed.
  acknowledgeAll(cx, choices = this.decisions.filter(toReview)) {
    this.run("decision", async () => {
      const refused = [];
      for (const d of choices) {
        try { this.put(await ticketCommand(["decide", "ack", "--root", this.board.root, "--json", d.id, "--revision", String(d.revision), "--queue", ticketQueue()])); }
        catch (e) {
          if (e.code !== 4) throw e;
          refused.push(d.id);
        }
      }
      if (refused.length) throw new Error(`Changed meanwhile, review again: ${refused.join(", ")}`);
    }, cx, () => showToast(this, cx, { text: `${choices.length} choices kept` }));
  }
  // A question about the question goes to its ticket as a comment. Backlog tickets do not wake the lead. The decision stays open.
  askLead(d, cx) {
    const typed = this.ask.value(), words = typed.trim(), key = this.key(d.id);
    if (!words) return false;
    const ticket = d.linked_tickets[0];
    if (asks.get(key)?.words === typed) asks.get(key).sent = Date.now();
    let told;
    this.run(d.id, async () => {
      const out = await ticketCommand(["comment", ticket, "--root", this.board.root, "--by", "user", "--json", "--queue", ticketQueue(),
        "--", `About ${d.id}: ${words}`]);
      told = JSON.parse(out).notify !== null;
    }, cx, () => {
      const rest = typedSince(asks.get(key)?.words ?? "", typed);
      rest.trim() ? asks.set(key, { words: rest }) : asks.delete(key);
      showToast(this, cx, { text: told ? "Sent to the lead" : `Comment saved. ${ticket} is in the backlog, so the lead is not told` });
    });
  }

  // ── A question of the user ──
  // The question being written. Esc or another decision leaves it for later; only Cancel throws it away.
  get form() { return this.asking ? this.draft : null; }
  newForm(cx) {
    if (this.form || this.locked) return;
    closeMenu(this, cx, false);
    this.failed = this.mode = null;
    this.formScroll.scroll_to_item(0);
    this.asking = true;
    if (this.draft) {
      this.draft.question.focus();
      cx.notify();
      return;
    }
    const left = questions.get(this.board.root), field = (id, placeholder, value) => createInput(this, "decision-new-" + id, { placeholder, value, onChange: () => { this.failed = null; } });
    questions.delete(this.board.root);
    this.draft = { tickets: field("tickets", "T-2, T-3", left?.tickets ?? this.decision?.linked_tickets[0]), question: field("question", "What needs deciding?", left?.question),
      why: field("why", "Why you lean this way", left?.why), options: [], made: 0, recommended: left?.recommended ?? 0, wait: left?.wait ?? true, external: left?.external ?? false };
    for (const option of left?.options ?? [[], []]) this.addOption(...option);
    this.form.question.focus();
    cx.notify();
  }
  written() {
    const { tickets, question, why, options, recommended, wait, external } = this.draft;
    return { tickets: tickets.value(), question: question.value(), why: why.value(), options: options.map(({ label, cost }) => [label.value(), cost.value()]), recommended, wait, external };
  }
  addOption(label, cost) {
    const { form } = this, n = form.made++, field = (id, placeholder, value) => createInput(this, `decision-new-${id}-${n}`, { placeholder, value, onChange: () => { this.failed = null; } });
    form.options.push({ n, label: field("option", `Option ${form.options.length + 1}`, label), cost: field("cost", "What it costs or changes", cost) });
  }
  removeOption(at) {
    const { form } = this, [{ n }] = form.options.splice(at, 1);
    for (const id of ["option", "cost"]) removeInput(this, `decision-new-${id}-${n}`);
    if (form.recommended >= at && form.recommended) form.recommended--;
  }
  dropForm() {
    if (!this.draft) return;
    this.asking = true;
    while (this.draft.options.length) this.removeOption(0);
    for (const id of ["tickets", "question", "why"]) removeInput(this, "decision-new-" + id);
    this.draft = this.failed = null;
    this.asking = false;
  }
  create(cx) {
    const { form } = this, value = field => field.value().trim(), links = value(form.tickets).split(/[\s,]+/).filter(Boolean);
    // Python before 3.12 takes "-20%" for an option of the command, and " -20%" for a text.
    const words = field => value(field).replace(/^-/, " -"), options = form.options.map(({ label, cost }) => [words(label), words(cost)]);
    this.failed = !links.length || !links.every(id => /^T-\d+$/.test(id)) ? "Name the ticket, such as T-2."
      : !value(form.question) ? "Write the question." : options.some(([label, cost]) => !label || !cost) ? "Give each option a name and what it costs."
      : !value(form.why) ? "Say why you recommend this option." : null;
    if (this.failed) return void cx.notify();
    this.run("decision", async () => {
      const made = this.put(await ticketCommand(["decide", "add", "--root", this.board.root, "--json", "--by", "user", "--kind", form.external ? "external_wait" : "user_choice",
        `--recommend=${options[form.recommended][0]}`, `--why=${value(form.why)}`, ...form.wait ? ["--wait"] : [],
        ...links.length > 1 ? [`--link=${links.slice(1).join(",")}`] : [], ...options.flatMap(pair => ["--option", ...pair]), "--", links[0], value(form.question)]));
      this.dropForm();
      if (made) this.show(made.id, cx);
    }, cx, () => showToast(this, cx, { text: "Question added" }));
  }

  // ── Drawing ──
  render(t, cx, live) {
    this.live = live;
    const { wide } = this, root = v_flex().id("decisions-page").relative().size_full().min_h(0).min_w(0).overflow_hidden().bg(t.panel).text_color(t.text)
      .on_size_change(({ width }, cx) => {
        const logical = Math.round(width / (settings().zoom || 1));
        if (this.width === logical) return;
        // The first size can say that the list is alone: the question picked to stand beside it leaves.
        if (this.picked && this.picked === this.selected && !this.answer && logical < INBOX.wide) this.selected = null;
        this.picked = null;
        this.width = logical;
        cx.notify();
      });
    if (!this.board.items || !this.directorFocus) return root.child(viewHeader(t, this, {}))
      .child(this.board.error ? this.middle(emptyState(t, { title: "The decisions cannot be read", text: this.board.error }))
        : div().p(16).child(text(t, "Loading decisions…", "control", t.muted)));
    // Without any question, one empty page says it.
    const aside = this.form || this.decision, split = wide && Boolean(aside || this.decisions.length),
      content = () => this.form ? this.newQuestion(t) : this.decision ? this.detail(t, this.decision) : this.nothing(t);
    if (this.board.error) root.child(div().flex_none().p(8).child(this.problem(t, "decision-error", this.board.error, t.attention)));
    root.child(h_flex().flex_1().w_full().min_h(0).min_w(0).items_stretch().when(split || !aside, el => el.child(this.list(t, split))).when(split || aside, el => el.child(content())))
      .child(toastLayer(t, this));
    syncControls(this, cx);
    return root;
  }
  middle(el) { return v_flex().flex_1().min_w(0).min_h(0).items_center().justify_center().child(el); }
  nothing(t) {
    const choices = this.decisions.filter(toReview).length;
    return this.middle(emptyState(t, { icon: "check", title: "Nothing needs you",
      text: choices ? `The lead made ${choices === 1 ? "a choice" : choices + " choices"} for you. Keep or revert ${choices === 1 ? "it" : "them"} from the list.`
        : "Questions from your lead show here. The rest of the work goes on meanwhile." }));
  }
  problem(t, id, words, color = t.danger) {
    return line().id(id).flex_none().w_full().px(12).py(8).rounded(radius.card).bg(color + "18").role("alert").child(text(t, words, "control", color).flex_1().min_w(0).whitespace_normal());
  }

  list(t, wide) {
    const { board } = this, query = this.searching ? this.query.value().trim().toLowerCase() : "";
    const found = d => [d.id, d.question, d.answer, d.answer_text, ...d.linked_tickets.flatMap(id => [id, board.byId?.get(id)?.title])].join(" ").toLowerCase().includes(query);
    const groups = inbox(this.decisions, query ? found : undefined);
    const items = groups.flatMap(({ key, title, items }) => {
      const folded = !query && this.folds.get(key), all = key === "lead" && items.length > 1 && !this.locked;
      return [{ group: key, label: title, count: items.length, open: !folded, action: all ? "OK to all" : null }, ...folded ? [] : items];
    });
    const box = v_flex().id("decision-list").min_h(0).min_w(0).when(wide, el => el.flex_none().w(INBOX.list).border_r_1().border_color(t.divider)).when(!wide, el => el.flex_1())
      .child(viewHeader(t, this, { right: [
        iconButton(t, this, "decision-find", uiIcon(t, "search"), "Search (/)", (_, cx) => this.searching ? this.back(cx) : this.search(cx), { active: this.searching }),
        iconButton(t, this, "decision-new", uiIcon(t, "plus"), "New question", this.locked ? null : (_, cx) => this.newForm(cx), { active: Boolean(this.form) })] }));
    if (this.searching) box.child(div().flex_none().p(8).border_b_1().border_color(t.divider).child(input(t, this, "decision-search", { label: "Search decisions", icon: "search" })));
    if (!items.length) this.rows.columns = [];
    if (!items.length) return box.child(this.middle(emptyState(t, query ? { title: "No match", text: "Try a ticket, a question, an answer or a note." }
      : { icon: "choice", title: "No questions yet", text: "When your lead needs you to choose, the question shows here." })));
    return box.child(rowList(t, this, "decision-rows", { items, height: INBOX.row, label: "Decisions", selected: this.form ? null : this.selected,
      row: d => this.row(t, d), onToggle: (key, cx) => { this.folds.set(key, !this.folds.get(key)); cx.notify(); }, onAdd: (key, cx) => this.acknowledgeAll(cx, groups.find(group => group.key === key).items),
      onOpen: (id, cx, click) => {
        const d = this.decision;
        // Enter on the choice already shown keeps it.
        if (!click && d?.id === id && toReview(d) && !this.step) return this.acknowledge(d, cx);
        this.show(id, cx);
      },
      // Beside the list, the detail follows the arrows.
      onMove: (id, cx) => { if (this.wide) this.show(id, cx); } }));
  }
  // Who works on its ticket.
  who(ticket) {
    if (ticket?.assignee !== "dev") return { lead: "Lead", user: "You" }[ticket?.assignee];
    const dev = TicketsPart.matchDev(ticket, this.live || [])?.number || TicketsPart.devNumber(ticket.dev_number);
    return dev && `Dev #${dev}`;
  }
  row(t, d) {
    const waits = d.status === "open", draft = pending(d) ? answers.has(this.key(d.id)) : this.unsent(d), at = d.answered_at || d.created_at;
    const meta = [d.linked_tickets.slice(0, 3).join(", "), this.who(this.board.byId?.get(d.linked_tickets[0])),
      d.status === "deferred" ? localDay(d.defer_until) : d.status === "dropped" ? "Dropped" : d.status === "reverted" ? "Reverted" : d.status === "answered" ? d.answer : ago(at) || ""];
    return [line(0).flex_none().size(16).justify_center().child(uiIcon(t, "choice", 14, waits ? t.action : t.muted)),
      v_flex().flex_1().min_w(0).gap(2).child(rowTitle(t, d.question, d.status === "open" || toReview(d) || d.id === this.selected ? t.text : t.secondary).flex_none().w_full())
        .child(line(8).child(rowText(t, meta.filter(Boolean).join(" · ")).flex_1().min_w(0)).when(draft, el => el.child(rowText(t, "Draft", t.secondary).flex_none())))];
  }

  ticketLink(t, id, wide) {
    const ticket = this.board.byId?.get(id), words = ticket?.title ? `${id}  ${ticket.title}` : id;
    return button(t, this, "decision-ticket-" + id, "", ticket?.id ? (_, cx) => this.openTicket(id, cx) : null, "ghost", null, { small: true, tip: "Open the ticket" })
      .min_w(0).when(wide, el => el.flex_initial()).max_w("100%").child(ticket?.status ? statusIcon(t, ticket.status) : div())
      .child(text(t, words, "control", t.secondary).min_w(0).truncate()).accessibility_label(`Open ${words}`);
  }
  // Where the decision comes from and where it stands, in one muted line.
  story(d) {
    const who = d.created_by === "user" ? "you" : "the lead", moment = ago(d.answered_at || d.created_at), at = moment ? " " + moment : "";
    return [d.id, d.status === "answered" ? `You answered${at}` : d.status === "dropped" ? "Dropped without an answer" : d.status === "reverted" ? `Chosen by the lead, reverted ${ago(d.reverted_at)}`
      : d.status === "decided_by_lead" ? `Chosen by the lead${at}` : `Asked by ${who}${at}`,
    d.status === "deferred" && `Comes back ${localDay(d.defer_until)}`, d.kind === "external_wait" && "Only you can do this",
    pending(d) && d.wait && "Its tickets wait for the answer"].filter(Boolean).join(" · ");
  }
  // The request that the question is about: its state, who wrote it, its size and its checks, and a button to read it in the browser.
  asked(d) { return askedRequest(d, id => this.board.byId?.get(id)); }
  requestCard(t, about) {
    const facts = requestFacts(about);
    return v_flex().id("decision-request").w_full().gap(4).p(12).rounded(radius.card).bg(t.tile).border_1().border_color(t.divider)
      .child(line(8).w_full().flex_wrap().child(outsideIcon(t, about)).child(text(t, about.name, "control", t.text).font_medium().flex_none())
        .when(about.look[2], el => el.child(text(t, about.look[2], "control", t.secondary).flex_none())).child(div().flex_1())
        .when(about.url, el => el.child(button(t, this, "decision-request-open", `Open on ${about.host === "gitlab" ? "GitLab" : "GitHub"}`, (_, cx) => openOutside(about, cx), "secondary", uiIcon(t, "external"), { small: true, tip: outsideTip(about) }))))
      .when(facts.length, el => el.child(text(t, facts.join(" · "), "control", t.secondary).whitespace_normal()));
  }
  detail(t, d) {
    const { step } = this, asks = pending(d), about = this.asked(d), words = value => text(t, value, "body", t.secondary).flex_none().w_full().whitespace_normal();
    const limits = [Array.isArray(d.categories) && d.categories.length && `About: ${d.categories.map(key => key === "integration" ? `Integration (${d.integration})` : LEAD_DECISIONS.find(item => item.key === key)?.label ?? key).join(", ")}`,
      d.user_limit && `Your limit: “${d.user_limit}”`].filter(Boolean);
    const actions = this.pageCommands().filter(item => item.section === "This decision" && item.id !== "decision-ticket" && item.id !== "decision-ok-all");
    const parts = [v_flex().w_full().gap(8)
      .child(text(t, d.question, "title", t.text).font_semibold().whitespace_normal().role("heading"))
      .child(text(t, this.story(d), "small", t.muted).whitespace_normal()),
    about && this.requestCard(t, about),
    about?.stale && asks && this.problem(t, "decision-request-stale", "Newer commits came since this question. The lead has not asked about them yet.", t.attention),
    words(asks ? `Recommended: ${d.recommended}. ${d.why}` : d.why),
    ...limits.map(limit => text(t, limit, "small", t.muted).w_full().whitespace_normal()),
    d.linked_tickets.length > 1 && line(4).w_full().flex_wrap().child(text(t, "Also for", "small", t.muted).flex_none()).children(d.linked_tickets.slice(1).map(id => this.ticketLink(t, id)))].filter(Boolean);
    // The scroller groups the radio buttons. Each option needs its own row for Tab and 1–9.
    this.firstOption = parts.length;
    const options = d.options.map((option, i) => this.option(t, d, option, i, asks));
    parts.push(asks ? spaced(8, options) : v_flex().w_full().gap(8).role("list").accessibility_label("Options").children(options));
    if (d.status === "answered" && !d.options.some(option => option.label === d.answer)) parts.push(this.quote(t, "Your answer", d.answer));
    if (d.status === "answered" && d.answer_text) parts.push(this.quote(t, "Your note", d.answer_text));
    const unsent = this.unsent(d);
    if (unsent) parts.push(this.quote(t, "You typed this and it was not sent", unsent)
      .child(line(4).child(button(t, this, "decision-unsent-copy", "Copy", (_, cx) => { cx.write_to_clipboard(unsent); showToast(this, cx, { text: "Copied" }); }, "ghost", null, { small: true }))
        .child(button(t, this, "decision-unsent-discard", "Discard", (_, cx) => { this.discard(d); cx.notify(); }, "ghost", null, { small: true }))));
    if (this.changed) parts.push(this.problem(t, "decision-changed", "This question changed while you were answering. Read it again.", t.attention)
      .child(button(t, this, "decision-keep", "Keep my answer", (_, cx) => {
        this.keep({ option: d.options.some(option => option.label === this.answer.option) ? this.answer.option : null });
        cx.notify();
      }, "ghost", null, { small: true })));
    if (step) parts.push(this.confirm(t, d, step));
    else if (asks) parts.push(textarea(t, this, "decision-note", { label: "Note, or your own answer" }));
    if (this.failed) parts.push(this.problem(t, "decision-failed", this.failed));
    if (!step) parts.push(this.footer(t, d, asks));
    return v_flex().id("decision-detail").flex_1().min_w(0).min_h(0)
      .child(viewHeader(t, this, { title: this.ticketLink(t, d.linked_tickets[0], true).ml(-4), back: this.wide ? null : cx => this.back(cx),
        right: [actions.length && menu(t, this, MORE, { label: "Decision", search: false, anchor: "right", items: () => actions.map(item => ({ ...item, section: null })),
          trigger: (toggle, open) => iconButton(t, this, MORE, uiIcon(t, "more"), "More", toggle, { active: open }) })] }))
      .child(scrollPage("decision-scroll", this.scroll, parts, { max: size.readMax, pad: this.wide ? 32 : 16, bottom: 24, gap: 16 })
        .when(asks, el => el.role("radio_group").accessibility_label("Options")));
  }
  quote(t, title, words) {
    return v_flex().w_full().gap(4).child(text(t, title, "small", t.muted)).child(text(t, words, "body", t.text).whitespace_normal());
  }
  option(t, d, { label, cost }, i, asks) {
    const on = asks ? this.answer?.option === label : d.answer === label && d.status !== "dropped", id = `decision-option-${i}`, click = (_, cx) => this.choose(label, cx);
    const tag = asks ? label === d.recommended && "Recommended" : on && (d.status === "answered" ? "Your answer" : "Chosen"), long = d.options.some(option => option.label.length + option.cost.length > 60);
    const words = (long ? v_flex().gap(2) : line(12)).flex_1().min_w(0)
      .child(text(t, label, "control", t.text).font_medium().whitespace_normal().when(!long, el => el.flex_none()))
      .child(text(t, cost, "control", t.muted).min_w(0).whitespace_normal().when(!long, el => el.flex_1()));
    // The ring is one pixel thicker than the border: take it off the padding, so nothing moves.
    const ring = asks && on, el = line(12).id(id).relative().flex_none().w_full().min_h(44).px(ring ? 11 : 12).py(ring ? 8 : 9).rounded(radius.card)
      .border_color(ring ? t.action : t.divider).when(ring, el => el.border_2()).when(!ring, el => el.border_1()).when(on, el => el.bg(t.selected))
      .child(line(0).flex_none().size(16).justify_center().child(text(t, i + 1, "small", on ? t.text : t.muted))).child(words)
      .when(tag, el => el.child(text(t, tag, "small", t.secondary).flex_none()));
    if (!asks) return el;
    if (this.locked) return el.opacity(0.6);
    return el.cursor_pointer().when(!on, el => el.hover(s => s.bg(t.hover))).on_click(click)
      .child(focusKey(t, this, id, click, `${label}. ${cost}${on ? ", chosen" : ""}`, { role: "radio_button", rounding: radius.card }));
  }
  footer(t, d, asks) {
    const busy = Boolean(this.board.saving), row = line(8).w_full().flex_wrap(), hint = words => text(t, words, "small", t.muted).flex_1().min_w(160).whitespace_normal();
    const about = asks && this.asked(d);
    if (asks) return row.child(hint(about ? answerEffect(about, this.answer?.option)
      : d.integration === "push" ? "A yes lets the lead push the work described above."
      : d.merge ? "With your yes, the lead merges this version. Nothing is pushed." : "Answers this question only. Nothing is merged or pushed."))
      .child(menu(t, this, LATER, { label: "Later", search: false, anchor: "right", width: 240, items: () => [...laterDays().map(({ label, date, hint }) => ({ id: date, label, hint, run: cx => this.later(d, date, cx) })), "-",
        { id: "date", label: "Another date…", run: cx => this.setMode("later", cx) }],
      trigger: (toggle, open) => button(t, this, LATER, "Later", this.locked ? null : toggle, "ghost", uiIcon(t, "clock"), { tip: "Ask me again another day (H)" }).when(open, el => el.bg(t.selected)) }))
      .child(button(t, this, "decision-send", "Send answer", this.ready ? (_, cx) => this.submit(cx) : null, "primary", null, { loading: busy, tip: this.ready ? `Send answer (${keyText("mod-enter")})` : "Choose an option or write an answer" }));
    if (d.status === "reverted") return row.child(hint("The lead undoes it with a new ticket.")).child(this.ticketLink(t, d.revert_ticket));
    if (d.status !== "decided_by_lead") return row;
    return row.child(hint(d.acknowledged_at ? "You kept this choice." : "The lead already works with this choice."))
      .child(button(t, this, "decision-revert", "Revert…", this.locked ? null : (_, cx) => this.setMode("revert", cx), d.acknowledged_at ? "secondary" : "ghost", null, { tip: "Ask the lead to undo this choice" }))
      .when(!d.acknowledged_at, el => el.child(button(t, this, "decision-ok", "OK", this.locked ? null : (_, cx) => this.acknowledge(d, cx), "primary", null, { loading: busy, tip: `Keep this choice (${keyText("enter")})` })));
  }
  // The second step of what cannot be taken back, and the two that need a word more.
  confirm(t, d, step) {
    const [words, label, look, field] = {
      drop: ["Drop this question? Its tickets stop waiting. Nothing is approved.", "Drop question", "danger-solid"],
      revert: [`Undo “${d.answer}”? This adds a to-do ticket and tells the lead. No code changes now.`, "Revert choice", "primary"],
      later: ["Ask me again on", "Set the date", "primary", () => input(t, this, "decision-until", { label: "Date, YYYY-MM-DD" }).w(140).flex_none()],
      ask: [`Your lead reads it as a comment on ${d.linked_tickets[0]}. The question stays open.`, "Ask the lead", "primary", () => textarea(t, this, "decision-ask", { label: "Your question to the lead" })],
    }[step];
    const buttons = line(8).flex_none().child(button(t, this, "decision-cancel", "Cancel", this.board.saving ? null : (_, cx) => { this.mode = this.failed = null; this.owner.keys?.focus(); cx.notify(); }, "ghost"))
      .child(button(t, this, "decision-confirm", label, this.locked ? null : (_, cx) => this.submit(cx), look, null, { loading: Boolean(this.board.saving) }));
    const box = v_flex().id("decision-step").w_full().gap(12).p(12).rounded(radius.card).bg(t.tile).border_1().border_color(t.divider), said = text(t, words, "control", t.text).min_w(0).whitespace_normal();
    if (step === "ask") return box.child(said).child(field()).child(line().child(div().flex_1()).child(buttons));
    return box.child(line(12).w_full().flex_wrap().child(field ? said.flex_none() : said.flex_1().min_w(200)).when(field, el => el.child(field()).child(div().flex_1())).child(buttons));
  }

  newQuestion(t) {
    const { form } = this, free = !this.locked, group = (name, hint, ...rows) => [line().pb(6).child(text(t, name, "control", t.text).font_medium()).when(hint, el => el.child(text(t, hint, "small", t.muted))), ...spaced(8, rows)];
    const field = (id, label) => input(t, this, "decision-new-" + id, { label });
    const options = form.options.map(({ n }, i) => line(8).w_full()
      .child(field("option-" + n, `Option ${i + 1}`).w("32%").flex_none()).child(field("cost-" + n, `Cost of option ${i + 1}`).flex_1())
      .child(button(t, this, "decision-new-pick-" + i, form.recommended === i ? "Recommended" : "Recommend", (_, cx) => { form.recommended = i; cx.notify(); }, form.recommended === i ? "secondary" : "ghost").w(112))
      .child(iconButton(t, this, "decision-new-remove-" + i, uiIcon(t, "close", 14), "Remove this option", form.options.length > 1 ? (_, cx) => { this.removeOption(i); cx.notify(); } : null)));
    return v_flex().id("decision-form").flex_1().min_w(0).min_h(0)
      .child(viewHeader(t, this, { title: "New question", back: this.wide ? null : cx => this.back(cx) }))
      .child(scrollPage("decision-form-scroll", this.formScroll, [
        group("Question", "", field("question", "Question")),
        group("Tickets", "The first one keeps the question", field("tickets", "Tickets")),
        group("Kind", "", line().child(segmented(t, this, "decision-new-kind", { label: "Kind", value: form.external, onChange: (value, cx) => { form.external = value; cx.notify(); },
            options: [{ value: false, label: "A choice" }, { value: true, label: "A step only you can do" }] }))),
        group("Options", "Each with what it costs or changes", ...options,
          line().ml(-8).child(button(t, this, "decision-new-add", "Add an option", (_, cx) => { this.addOption(); cx.notify(); }, "ghost", uiIcon(t, "plus")))),
        group("Why the recommended one", "", field("why", "Why the recommended one")),
        checkbox(t, this, "decision-new-wait", { label: "Its tickets wait for the answer", checked: form.wait, onChange: (value, cx) => { form.wait = value; cx.notify(); } }),
        this.failed && this.problem(t, "decision-failed", this.failed),
        line().w_full().child(div().flex_1())
          .child(button(t, this, "decision-new-cancel", "Cancel", (_, cx) => { this.dropForm(); this.owner.keys?.focus(); cx.notify(); }, "ghost"))
          .child(button(t, this, "decision-create", "Add question", free ? (_, cx) => this.create(cx) : null, "primary", null, { loading: Boolean(this.board.saving), tip: `Add question (${keyText("mod-enter")})` })),
      ], { max: size.readMax, pad: this.wide ? 32 : 16, bottom: 24, gap: 16 }));
  }
}
