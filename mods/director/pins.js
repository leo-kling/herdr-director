// Pins: the exchanges with the lead that the user keeps. A click goes back to the message in the lead's terminal, or opens the saved copy.
// brief.py reads the conversation and keeps the pins. view draws, and data is what the copies of a space share. Never import main.js.
import { closeOverlay, exec, notify, openOverlay, panes, props, run, terminalRows } from "herdr";
import { v_flex } from "gpui-base";
import { iconButton, line, openPopover, popover, pressable, rowText, rowTitle, smallButton, statusIcon, terminalBack, text, uiIcon } from "./components.js";
import { radius, size } from "./director.js";
import { MOD, engineIn, leadEngine, live, modDir, modFault, redraw } from "./common.js";
import { ago, dateTime } from "./terms.js";

const PINS = "director-pins", REFRESH_MS = 60000, SLOW_MS = 20000, ASK_MS = 12000;
const BLOCK = 128;      // rows Herdr gives at once
const TALL = 12;        // rows of a long message that are selected
const WORK_MS = 8;      // of search at once, half a frame. Herdr stops a script that works too long, and the window waits for it
const CLUE = 60;        // rows where the end of an answer can be, above the next message
const SHORT = 24, WEAK = 8; // characters: a shorter message, or a shorter clue, proves little
const COPIED = 20000, PIECES = 40; // of a copied text: the characters, and the rows, that are compared
const ENOUGH = 0.2;     // the share of its rows that an exchange must hold
const MATCHES = 8;      // exchanges to choose from

/* ── Find one message among the rows of a terminal. No Herdr in here. ── */
// The same as squash() and bare() in brief.py. A terminal cuts a text in rows and pads them, so spaces say nothing.
export const squash = words => words.normalize("NFC").replace(/[\s\u200b-\u200d\ufe0e\ufe0f]+/g, "");
export const bare = words => words.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
// A row is put in words only when it is asked for: a history has 10,000 of them, and a few start a message.
class Row {
  constructor({ cells, wrapped }) { this.cells = cells; this.wrapped = wrapped; }
  get text() { return this.words ??= this.cells.map(cell => cell.text || " ").join("").trimEnd(); }
  get flat() { return this.squashed ??= squash(this.text); }
  get marked() {
    const [first, second] = this.cells, mark = (first?.text || " ") === " " ? second?.text : first.text;
    return (mark === "❯" || mark === ">" || mark === "›") && MARK.test(this.text);
  }
}
const MARK = /^ ?[>❯›](?=\s|$)/, RULE = /^\s*[─━╭╰]{3}/;
// What was typed starts at the left edge with the mark of the agent. The field being typed in has one too, under a line.
const typedAt = (rows, i) => Boolean(rows[i]?.marked) && !RULE.test(rows[i - 1]?.text ?? "");
// The text that starts at row i, of this length at least, and the last row it takes.
function textAt(rows, i, until, length) {
  let said = squash(rows[i].text.replace(MARK, "")), last = i;
  while (said.length < length && last + 1 < until) said += rows[++last].flat;
  return { said, last };
}
// The last row of this message when it starts at row i, or null.
function endOf(rows, i, until, { message, whole }) {
  const { said, last } = textAt(rows, i, until, message.length);
  return said.startsWith(message) && (!whole || (said.length === message.length && !rows[last].wrapped)) ? last : null;
}
const weight = (found, words) => !found || !words ? 0 : words.length < WEAK ? 0.5 : 1;
/* The message at row i is the pinned one, and no other of the conversation can be. above and below: the rows where the messages
 * around it start. Another conversation may have used this terminal before, so a short message always needs a clue. */
function sure(rows, i, above, below, end, { mine, others, cut }) {
  const until = below ?? end, last = endOf(rows, i, until, mine);
  if (last == null) return; // another message
  // What the screen shows around it, read once for all the messages that say the same.
  const near = at => at == null ? "" : textAt(rows, at, Math.min(end, at + CLUE), 60).said;
  const before = near(above), after = near(below), under = bare(rows.slice(Math.max(last + 1, until - CLUE), until).map(row => row.text).join(""));
  const score = ({ answer, previous, next }) => weight(under.includes(answer), answer) + weight(before.startsWith(previous), previous) + weight(after.startsWith(next), next);
  const rivals = others.flatMap(other => other.message === mine.message && other.whole === mine.whole ? [score(other)]
    // A longer message that also fits is the one on the screen.
    : endOf(rows, i, until, other) == null ? [] : [Infinity]);
  if (cut || mine.message.length < SHORT) rivals.push(0.5);
  return score(mine) > Math.max(-1, ...rivals) ? { row: i, last } : null;
}
/* Reads from the end, a block at a time, and stops at the first row that is surely the message: { row, last }, or null.
 * read(from, count) gives { total, rows }. rest() is called between two blocks: Herdr stops a script that works too long at once. */
export async function search(read, want, rest, skipLast = false) {
  let from = read(0, 1)?.total ?? 0, below = null, at = null;
  const end = from, rows = [];
  while (from > 0) {
    const start = Math.max(0, from - BLOCK), got = read(start, from - start);
    if (!got) return null;
    await rest();
    got.rows.forEach((row, i) => { rows[start + i] = new Row(row); });
    // The first row of a block waits for the one above it, which says if it is a field.
    for (let i = from - (from === end ? 1 : 0); i > start || (i === 0 && start === 0); i--) {
      if (!typedAt(rows, i)) continue;
      if (skipLast) { skipLast = false; continue; }
      const found = at != null ? sure(rows, at, i, below, end, want) : undefined;
      if (found) return found;
      if (found === null) await rest(); // the same words, but not surely the same message
      [below, at] = [at, i];
      if (below != null) rows.length = Math.min(rows.length, below + CLUE); // nothing under it is read again
    }
    from = start;
    await rest();
  }
  return at != null ? sure(rows, at, null, below, end, want) ?? null : null;
}
// A full history drops its oldest rows while the lead writes, so the message can be a little higher than a moment ago. Null when it is not
// there, or when the same words are there twice.
export function still(read, { row }, mine) {
  const from = Math.max(0, row - BLOCK + TALL * 2), rows = (read(from, BLOCK)?.rows ?? []).map(row => new Row(row));
  const at = rows.slice(0, row - from + 1).flatMap((_, i) => {
    const last = typedAt(rows, i) ? endOf(rows, i, rows.length, mine) : null;
    return last == null ? [] : [{ row: from + i, last: from + last }];
  });
  return at.at(-1)?.row === row || at.length === 1 ? at.at(-1) : null;
}

/* ── Find the exchanges that hold a copied text. No Herdr in here. ── */
// What there is to compare, or null without a letter or a digit. A piece is a row, or a cell of a table in it.
export function toCompare(copied) {
  const start = (copied ?? "").slice(0, COPIED), whole = bare(start);
  const pieces = [...new Set(start.split(/[\r\n|│┃]+/).map(bare))].filter(words => words.length >= WEAK);
  return whole ? { whole, pieces: pieces.sort((a, b) => b.length - a.length).slice(0, PIECES) } : null;
}
/* texts: what brief.py says of each exchange. A selection can also take the lines between two texts, such as the commands of the lead, or the end
 * of another exchange. Then the exchanges that hold the most of its rows count: half of them, or fewer with a long one. rest: see search. */
export async function holding(texts, { whole, pieces }, rest) {
  const all = [], same = [], parts = [];
  // A short text is not looked for across the end of a text and the start of the next one.
  const holds = (forms, joined, words) => words.length < SHORT ? forms.some(form => form.some(text => text.includes(words))) : joined.some(text => text.includes(words));
  const total = pieces.reduce((sum, words) => sum + words.length, 0);
  for (const one of texts) {
    const { forms } = one, joined = forms.map(form => form.join(""));
    if (holds(forms, joined, whole)) {
      all.push(one);
      if (forms.some(form => form.includes(whole))) same.push(one);
    } else if (!all.length) {
      const found = pieces.filter(words => holds(forms, joined, words)), length = found.reduce((sum, words) => sum + words.length, 0);
      if (length >= SHORT && (found[0].length >= SHORT || length >= total / 2)) parts.push({ one, share: length / total });
    }
    await rest();
  }
  // "ok" is in a lot of words: the messages that say only that come first.
  if (all.length) return all.length > MATCHES && same.length ? same : all;
  const best = parts.reduce((most, { share }) => Math.max(most, share), 0);
  return best < ENOUGH ? [] : parts.filter(({ share }) => share >= best / 2).map(({ one }) => one);
}

/* ── The pins of a project. The bar reads them, every copy of the space shows them. ── */
// A saved copy opened while Director is updated finds nothing shared yet: it then reads and changes the pins itself.
const spaceData = view => live.get(view.spaceId) ?? (view.part === "pin" ? view.pinData ??= { view } : undefined);
const rootOf = main => main.project || main.folder();
export const pinsOf = data => data?.pins?.list ?? [];

async function ask(main, action) {
  const folder = main.folder(), root = rootOf(main), session = ["pin", "list", "find", "texts"].includes(action.do) ? await main.openConversation() : null;
  const r = await exec("python3", ["-I", modDir() + "/brief.py", root, folder, JSON.stringify(session), JSON.stringify(action)], { timeout: ASK_MS });
  const answer = r.code === 0 ? JSON.parse(r.stdout) : { error: "Director could not read its pins. Try again." };
  const data = spaceData(main);
  if (data && Array.isArray(answer.pins) && rootOf(main) === root) {
    const said = JSON.stringify([root, answer.pins, answer.broken]), old = data.pins;
    data.pins = { ...old?.root === root ? old : null, root, list: answer.pins, broken: Boolean(answer.broken), said, next: Date.now() + REFRESH_MS };
    if (old?.said !== said) redraw();
  }
  return answer;
}
// From the bar's timer: at the start, then once a minute, for the pins made in another window.
export function followPins(main, cx) {
  const data = spaceData(main), root = rootOf(main);
  if (!data || (data.pins?.root === root && Date.now() < data.pins.next)) return;
  if (data.pins?.root !== root) data.pins = { root, list: [] };
  data.pins.next = Date.now() + REFRESH_MS;
  cx.spawn(async () => {
    try { await ask(main, { do: "list" }); } catch (e) { modFault(root, "pins", e); }
  });
}
// The words of a click that failed. After a pin they are in Herdr's own corner: the header is one line high.
const say = (title, failed) => notify({ title, level: failed ? "warning" : "success", timeout: failed ? 8000 : 4000 });
// One at a time. work gets the bar's view and what the copies of the space share.
function change(view, cx, work) {
  const data = spaceData(view), main = data?.view;
  // Nothing comes back to a view that closes: the bar reads the list again, and the next click counts.
  if (!main || (data.pinning && Date.now() - data.pinning < ASK_MS)) return;
  data.pinning = Date.now();
  if (data.pins) data.pins.next = data.pinning + 2000;
  cx.spawn(async cx => {
    try { await work(main, data, cx); } catch (e) {
      modFault(rootOf(main), "pins", e);
      say("Director could not change the pins. Try again.", true);
    } finally {
      data.pinning = 0;
      redraw();
      cx.notify();
    }
  });
}
const act = (action, done) => async (main, data) => {
  const answer = await ask(main, action);
  if (answer.error) say(answer.error, true);
  else { if (answer.said) say(answer.said); done?.(data); }
};
// exchange: the one of a turn of the Brief. Without it, the last one.
export const pinExchange = (view, cx, exchange, done) => change(view, cx, act({ do: "pin", id: exchange }, done));
const unpin = (view, cx, id) => change(view, cx, act({ do: "unpin", id }, data => { data.pins.undo = id; }));
const undo = (view, cx) => change(view, cx, act({ do: "restore", id: spaceData(view).pins.undo }, data => { data.pins.undo = null; }));
const resting = cx => {
  let from = Date.now();
  return async () => {
    if (Date.now() - from < WORK_MS) return;
    await cx.sleep(0);
    from = Date.now();
  };
};
// From a click only. The copied text stays in here: it is never saved, logged or shown, and never on a command line.
export function pinCopied(view, cx) {
  const want = toCompare(cx.read_from_clipboard());
  if (!want) return say("You have not copied any text. Copy a message from the lead's terminal, then try again.", true);
  change(view, cx, async (main, data, cx) => {
    const { texts, error } = await ask(main, { do: "texts" });
    if (error) return say(error, true);
    const found = await holding(texts, want, resting(cx));
    if (!found.length) say("The text you copied is not in the lead's current conversation. Copy a message from its terminal, then try again.", true);
    else if (found.length > MATCHES) say(`The text you copied is in ${found.length} exchanges. Copy more of the message, then try again.`, true);
    else if (found.length === 1) await act({ do: "pin", id: found[0].exchange })(main, data);
    else openOverlay({ mod: MOD, kind: "dialog", width: 480, height: size.viewHeader + 24 + found.length * (size.devRow + 2),
      props: { part: "pin", space: view.spaceId, choose: found.map(({ exchange, at, text, answer }) => ({ exchange, at, text, answer })) } });
  });
}

/* ── Go back to a message ── */
const WHY = {
  closed: "The lead is not in a conversation that Director can read now.",
  other: "This exchange is from another conversation of the lead.",
  gone: "This message is no longer in the lead's conversation file.",
  screen: "The lead's program fills its terminal now, which hides the earlier messages.",
  missing: "The lead's terminal no longer holds this message, or Director cannot tell it from another one.",
  slow: "Director did not find this message in time.",
};
const openCopy = (view, id, why) => openOverlay({ mod: MOD, kind: "dialog", width: 640, height: 0.72, props: { part: "pin", space: view.spaceId, id, why } });

async function jump(view, main, id, cx, current) {
  const terminal = main.owned?.lead?.terminal, answer = await ask(main, { do: "find", id });
  if (answer.error) return { error: answer.error };
  const want = answer.find, lead = () => panes().find(p => p.terminal === terminal);
  if (want.why) return { why: want.why };
  if (!terminal || !lead()) return { why: "closed" };
  if (!lead().scroll) return { why: "screen" };
  const read = (from, count) => terminalRows(terminal, from, count);
  const rest = resting(cx);
  // Codex always draws the field being typed in last.
  const look = () => search(read, want, rest, engineIn(lead()) === "codex");
  let found = await look();
  if (!found || !current()) return { why: "missing" };
  // Back from the Brief, the terminal takes its height again first: moved while it is one row high, it would then grow over the message.
  if (spaceData(main)?.brief) {
    main.selectLead(false);
    for (let i = 0; i < 30 && (spaceData(main).viewRequest || main.leadSize !== "terminal"); i++) await cx.sleep(100);
    for (let i = 0, last = 0; i < 15 && !(last > 4 && lead()?.scroll?.len === last); i++) {
      last = lead()?.scroll?.len;
      await cx.sleep(100);
    }
  }
  found = still(read, found, want.mine) ?? await look();
  found = found && still(read, found, want.mine);
  if (!current() || main.owned?.lead?.terminal !== terminal || !lead()?.scroll) return { why: "missing" };
  const cols = found && read(found.row, 1)?.rows[0]?.cells.reduce((sum, cell) => sum + (cell.wide ? 2 : 1), 0);
  if (!cols) return { why: "missing" };
  // The selection says which message it is. Then one row above it, so that it does not stick to the edge.
  run("terminal.select", { terminal, at: { row: found.row, col: 0 }, to: { row: Math.min(found.last, found.row + TALL - 1), col: cols - 1 } });
  await cx.sleep(50);
  const scroll = lead()?.scroll, lines = scroll ? Math.max(0, found.row - 1) - scroll.offset : 0;
  if (lines) run("terminal.scroll", { terminal, lines });
  return {};
}
export function openPin(view, cx, id) {
  const data = spaceData(view), main = data?.view, mark = {};
  if (!main || data.finding) return;
  data.finding = mark;
  const current = () => data.finding === mark;
  const end = ({ error, why }) => {
    if (!current()) return;
    data.finding = null;
    if (error) say(error, true);
    else if (why) openCopy(view, id, why);
    redraw();
  };
  // Herdr stops a script that takes too long without a word: the click still gives something.
  cx.timer.after(SLOW_MS, () => end({ why: "slow" }));
  cx.spawn(async cx => {
    try { end(await jump(view, main, id, cx, current)); } catch (e) {
      modFault(rootOf(main), "pins", e);
      end({ why: "missing" });
    }
  });
  redraw();
}

/* ── The header of the lead, and the turns of the Brief ── */
// For the menu of the header. Only the conversations of Claude Code and Codex can be read.
export function pinItems(view, engine) {
  const count = pinsOf(spaceData(view)).length;
  return [...leadEngine(engine) ? [{ id: "pin", label: "Pin last exchange", icon: "pin", run: cx => pinExchange(view, cx) },
    { id: "pin-copied", label: "Pin copied message", icon: "note", run: cx => pinCopied(view, cx) }] : [],
    ...count ? [{ id: "pins", label: "Pinned exchanges", icon: "pinned", hint: String(count), run: cx => openPopover(view, PINS, cx, { back: terminalBack(view) }) }] : []];
}
// The list, under its button. Without room for the button, it hangs from the same place, and the menu opens it.
export function pinsButton(t, view, engine, room) {
  const data = spaceData(view), list = pinsOf(data), busy = data?.finding;
  if (view.directorPopover?.open !== PINS && data?.pins?.undo) data.pins.undo = null;
  if (!list.length && !data?.pins?.undo && !data?.pins?.broken) return null;
  const tip = busy ? "Looking for the message" : `Pinned exchanges (${list.length})`;
  return popover(t, view, PINS, { label: "Pinned exchanges", width: 380, anchor: "right", quiet: true,
    trigger: room ? (toggle, open) => iconButton(t, view, PINS, busy ? statusIcon(t, "working", { label: tip }) : uiIcon(t, "pinned"), tip, toggle, { quiet: true, active: open }) : undefined,
    content: close => pinList(t, view, engine, data, list, close) });
}
// An exchange in a list: the start of the message, then its time and the start of the answer.
const exchangeRow = (t, view, id, { at, text: words, answer }, click, label) =>
  pressable(t, view, line(4).id(id).w_full().flex_none().h(size.devRow).px(8).rounded(radius.action).hover(s => s.bg(t.hover)), id, click, `${label}: ${words}`)
    .child(v_flex().flex_1().min_w(0).gap(2).child(rowTitle(t, words).flex_none().w_full().tooltip(words))
      .child(rowText(t, [ago(at), answer].filter(Boolean).join(" · ")).tooltip(dateTime(at) || "No date")));
function pinList(t, view, engine, data, list, close) {
  const rows = v_flex().id(PINS + "-list").w_full().max_h(300).overflow_y_scrollbar();
  rows.children(list.map(pin => {
    const open = (_, cx) => { close(cx); openPin(view, cx, pin.id); };
    return exchangeRow(t, view, PINS + "-row-" + pin.id, pin, open, "Go back to")
      .child(iconButton(t, view, PINS + "-off-" + pin.id, uiIcon(t, "pinned"), "Unpin", (_, cx) => { cx.stop_propagation(); unpin(view, cx, pin.id); }, { quiet: true }));
  }));
  return v_flex().w_full().gap(8).child(text(t, "Pinned exchanges", "control", t.text).font_semibold().px(8))
    .when(data.pins.broken, el => el.child(text(t, "The earlier pins cannot be read. Your next pin starts a new list, and Director keeps the old file.", "small", t.attention).px(8).whitespace_normal()))
    .when(list.length, el => el.child(rows))
    .when(data.pins.undo, el => el.child(line(8).px(8).child(text(t, "Exchange unpinned", "small", t.muted).flex_1())
      .child(smallButton(t, view, PINS + "-undo", "Undo", (_, cx) => undo(view, cx), "ghost", null, { quiet: true }))))
    .when(leadEngine(engine), el => el.child(line(0).child(smallButton(t, view, PINS + "-add", "Pin last exchange", (_, cx) => pinExchange(view, cx), "ghost", uiIcon(t, "pin", 14), { quiet: true }))));
}
// Beside a turn of the Brief: one button for the message and its answer.
export function pinMark(t, view, id, exchange) {
  const pin = pinsOf(spaceData(view)).find(p => p.exchange === exchange);
  return iconButton(t, view, id, uiIcon(t, pin ? "pinned" : "pin", 14, pin ? t.text : t.muted), pin ? "Unpin" : "Pin this exchange",
    (_, cx) => pin ? unpin(view, cx, pin.id) : pinExchange(view, cx, exchange), { small: true, quiet: true });
}

/* ── The saved copy, in a dialog ── */
export function initPin(view, cx) {
  const { id, choose } = props();
  if (choose) return;
  cx.spawn(async cx => {
    try { view.pin = await ask(spaceData(view)?.view ?? view, { do: "show", id }); } catch (e) {
      modFault(rootOf(view), "pins", e);
      view.pin = { error: "Director could not read this pin. Close this window and try again." };
    }
    cx.notify();
  });
}
// The exchanges that hold a copied text, newest first. Esc closes the dialog, as any other of Herdr.
function renderChoice(t, view, { choose, overlay }) {
  const close = () => closeOverlay(overlay);
  return v_flex().size_full().bg(t.raised).text_color(t.text).font_family(t.type.ui)
    .child(line().flex_none().h(size.viewHeader).pl(16).pr(8).border_b_1().border_color(t.divider)
      .child(text(t, "Which exchange?", "section", t.text).font_semibold().flex_none())
      .child(text(t, `${choose.length} have this text`, "control", t.muted).flex_1().min_w(0).truncate())
      .child(iconButton(t, view, "director-pin-close", uiIcon(t, "close"), "Close (Esc)", close)))
    .child(v_flex().id("director-pin-choice").flex_1().min_h(0).w_full().overflow_y_scrollbar().p(8).gap(2)
      // The answer of a command never reaches a view that has closed: the dialog waits for it.
      .children(choose.map((one, i) => exchangeRow(t, view, "director-pin-choice-" + i, one, (_, cx) => pinExchange(view, cx, one.exchange, close), "Pin"))));
}
const STATE = { hidden: "Not saved: it may contain a credential.", cut: "Cut here: Director saves the first 20,000 characters." };
export function renderPin(view, t) {
  if (props().choose) return renderChoice(t, view, props());
  const { id, why, overlay } = props(), { pin, error } = view.pin ?? {}, gone = view.pin && !pinsOf(spaceData(view)).some(p => p.id === id);
  const close = () => closeOverlay(overlay);
  const part = (who, words, state) => v_flex().flex_none().w_full().gap(4).child(text(t, who, "control", t.secondary).font_medium())
    .when(words, el => el.child(text(t, words, "body", t.text).w_full().min_w(0).whitespace_normal()))
    .when(!words && !state, el => el.child(text(t, "The lead had not answered yet.", "control", t.muted)))
    .when(state, el => el.child(text(t, STATE[state], "small", t.muted)));
  const body = v_flex().id("director-pin-body").flex_1().min_h(0).w_full().overflow_y_scrollbar().p(16).gap(20);
  if (error) body.child(text(t, error, "control", t.danger).whitespace_normal().role("alert"));
  else if (pin) body.child(part("You", pin.message, pin.message_state)).child(part("Tech lead", pin.answer, pin.answer_state));
  return v_flex().size_full().bg(t.raised).text_color(t.text).font_family(t.type.ui)
    .child(line().flex_none().h(size.viewHeader).pl(16).pr(8).border_b_1().border_color(t.divider)
      .child(text(t, "Pinned exchange", "section", t.text).font_semibold().flex_none())
      .child(text(t, ago(pin?.at), "control", t.muted).flex_1().min_w(0).truncate().tooltip(dateTime(pin?.at) || "No date"))
      .when(pin, el => el.child(smallButton(t, view, "director-pin-off", gone ? "Pin again" : "Unpin", (_, cx) => change(view, cx, act({ do: gone ? "restore" : "unpin", id })), "ghost",
        uiIcon(t, gone ? "pin" : "pinned", 14))))
      .child(iconButton(t, view, "director-pin-close", uiIcon(t, "close"), "Close", close)))
    .when(why, el => el.child(line(8).flex_none().px(16).py(8).border_b_1().border_color(t.divider).child(uiIcon(t, "history", 14, t.secondary))
      .child(text(t, `${WHY[why] ?? WHY.missing} This is the saved copy.`, "control", t.secondary).flex_1().min_w(0).whitespace_normal())))
    .child(body);
}
