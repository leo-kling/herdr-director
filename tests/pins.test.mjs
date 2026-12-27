// node --test tests/pins.test.mjs — Find a pinned message in a terminal, and the pins in the header and the Brief. Every text is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { moduleSource } from "./director-host.js";
import { host, space, ui, watchHost } from "./helpers/panes.mjs";

const { bare, holding, search, squash, still, toCompare } = Function(moduleSource("pins") + "\nreturn { bare, holding, search, squash, still, toCompare };")();

/* ── A terminal. It cuts lines at its width as Herdr does: a wide sign takes two columns and is never split. ── */
const signs = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const isWide = sign => /\p{Extended_Pictographic}|[\u3000-\u9fff\uac00-\ud7af]/u.test(sign);
function terminal(lines, width) {
  const rows = [];
  for (const line of lines) {
    let cells = [], used = 0;
    const push = wrapped => {
      while (used < width) { cells.push({ text: "", wide: false }); used++; }
      rows.push({ cells, wrapped });
      [cells, used] = [[], 0];
    };
    for (const { segment } of signs.segment(line)) {
      const wide = isWide(segment);
      if (used + (wide ? 2 : 1) > width) push(true);
      cells.push({ text: segment === " " ? "" : segment, wide });
      used += wide ? 2 : 1;
    }
    push(false);
  }
  const reads = [], read = (from, count) => {
    assert.ok(count <= 128, "Herdr gives 128 rows at most");
    reads.push([from, count]);
    return { total: rows.length, rows: rows.slice(from, from + count) };
  };
  return { rows, read, reads, words: i => rows[i].cells.map(cell => cell.text || " ").join("").trimEnd() };
}
// As Claude Code draws a message: cut between two words, and two spaces before each other row.
function drawn(mark, words, width) {
  const lines = [];
  for (const paragraph of words.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && line.length + word.length + 3 > width) { lines.push(line); line = word; } else line = line ? line + " " + word : word;
    }
    lines.push(line);
  }
  return lines.map((line, i) => (i ? "  " : mark + " ") + line);
}
const talk = (turns, { mark = "❯", width = 60 } = {}) => turns.flatMap(([message, answer]) =>
  [...drawn(mark, message, width), "", ...answer.split("\n").map((line, i) => (i ? "  " : "● ") + line), ""]);

// What brief.py says of turn n of a conversation.
function wanted(turns, n, more) {
  const clues = i => ({ message: squash(turns[i][0]).slice(0, 400), whole: squash(turns[i][0]).length <= 400, answer: bare(turns[i][1]).slice(-40),
    previous: squash(turns[i - 1]?.[0] ?? "").slice(0, 60), next: squash(turns[i + 1]?.[0] ?? "").slice(0, 60) });
  return { mine: clues(n), others: turns.flatMap((turn, i) => i !== n && squash(turn[0]).startsWith(clues(n).message) ? [clues(i)] : []), cut: false, ...more };
}
const find = (term, want, skipLast) => search(term.read, want, async () => {}, skipLast);
// The row where the message of turn n starts, or null.
async function rowFor(turns, n, { width = 60, shown = turns, want = {}, mark } = {}) {
  const term = terminal(talk(shown, { width, mark }), width), found = await find(term, wanted(turns, n, want));
  return found && { ...found, words: term.words(found.row), term };
}

const LONG = "Please check why the export of the invoices takes so long, then tell me what you would change first";
const shop = [["Hello, where are we today?", "Two tickets are open."], [LONG, "It reads **every** invoice:\n- one `query` each"],
  ["ok", "Merged."], ["ok", "Pushed to the branch."], ["And the search page?", "It waits for T-4."]];

for (const [mark, name] of [["❯", "Claude Code"], [">", "an older Claude Code"], ["›", "Codex"]]) test("finds each message of " + name, async () => {
  for (const n of shop.keys()) {
    const found = await rowFor(shop, n, { mark });
    assert.equal(found?.words.slice(0, 4), (mark + " " + shop[n][0]).slice(0, 4), shop[n][0]);
  }
  const [first, second] = [await rowFor(shop, 2, { mark }), await rowFor(shop, 3, { mark })];
  assert.equal(second.row - first.row, 4, "each ok is its own");
});

test("a message cut in rows is found whole at any width, and after the width changed", async () => {
  for (const width of [24, 38, 60, 200]) {
    const found = await rowFor(shop, 1, { width });
    assert.equal(squash(Array.from({ length: found.last - found.row + 1 }, (_, i) => found.term.words(found.row + i)).join("")), "❯" + squash(LONG));
    // Drawn for 60 columns, then cut again by a narrower terminal.
    const cut = terminal(talk(shop, { width: 60 }), width);
    assert.ok(cut.words((await find(cut, wanted(shop, 1))).row).startsWith("❯ Please check"));
  }
});

test("wide signs and emoji are the same text on both sides", async () => {
  const turns = [["請檢查訂單匯出的速度，然後告訴我結果好嗎謝謝你們大家今天的努力", "完成了。"], ["Ship it 🎉 with the café ☕️ page 👩‍💻 today, please and thanks", "Shipped."]];
  for (const width of [21, 40]) for (const n of [0, 1]) assert.ok(await rowFor(turns, n, { width }), `${n} at ${width}`);
  // The conversation has é in two signs, the terminal in one.
  const apart = turns.map(([message, answer]) => [message.normalize("NFD"), answer]);
  assert.ok(await rowFor(apart, 1, { shown: turns }));
});

test("never goes to another message with the same words", async () => {
  // The history lost the first ok: the one that is left is not it.
  assert.equal(await rowFor(shop, 2, { shown: shop.slice(3) }), null);
  assert.equal((await rowFor(shop, 3, { shown: shop.slice(3) })).row, 0);
  // Nothing tells them apart.
  const same = [["Hi", "Hello."], ["ok", "Done."], ["ok", "Done."], ["ok", "Done."], ["ok", "Done."], ["Bye", "Bye."]];
  assert.equal(await rowFor(same, 2), null);
  // Only the neighbours do.
  assert.ok(await rowFor(same, 1));
  assert.ok((await rowFor(same, 4)).row > (await rowFor(same, 1)).row);
  // A short message of an earlier conversation in the same terminal.
  assert.equal(await rowFor([["yes", "The export is merged."]], 0, { shown: [["Merge the search?", "Shall I?"], ["yes", "The search is merged."]] }), null);
});

test("a message that only starts the same is another one", async () => {
  const turns = [["ok", "Merged."], ["ok, and push it", "Pushed."], ["ok\n\nand also the docs", "Written."]];
  assert.equal((await rowFor(turns, 0)).row, 0);
  assert.equal(await rowFor(turns, 0, { shown: turns.slice(1) }), null);
  const cut = [[LONG + " and why", "Sure."], [LONG, "Yes."]];
  assert.equal(await rowFor(cut, 1, { shown: cut.slice(0, 1) }), null);
});

test("the same exchange printed twice, as after a resume, gives the latest", async () => {
  const found = await rowFor(shop, 1, { shown: [...shop, ...shop] });
  assert.ok(found.row > found.term.rows.length / 2);
});

test("a cut conversation needs a clue, and a quoted message is not one", async () => {
  const alone = [["Something else came first here", "Yes."], [LONG, "Other words."]];
  assert.ok(await rowFor([[LONG, "It reads every invoice."]], 0, { shown: alone }));
  assert.equal(await rowFor([[LONG, "It reads every invoice."]], 0, { shown: alone, want: { cut: true } }), null);
  const quoted = terminal(["● You wrote:", "    > " + LONG, "  ❯ " + LONG], 200);
  assert.equal(await find(quoted, wanted([[LONG, ""]], 0)), null);
});

test("the field being typed in is never the message", async () => {
  const draft = [...talk(shop.slice(0, 1)), "─".repeat(60), "❯ " + LONG, "─".repeat(60)];
  assert.equal(await find(terminal(draft, 200), wanted([[LONG, ""]], 0)), null);
  // At the edge of a block, the line above is in the next one.
  for (const under of [126, 127, 128, 129]) assert.equal(await find(terminal([...draft.slice(0, -1), ...Array(under).fill("x")], 200), wanted([[LONG, ""]], 0)), null, `${under}`);
  const codex = terminal([...talk(shop.slice(0, 1), { mark: "›" }), "› " + LONG], 200);
  assert.equal(await find(codex, wanted([[LONG, ""]], 0), true), null);
});

test("reads the history from its end, 128 rows at a time, rests between two blocks and stops at the message", async () => {
  const many = Array.from({ length: 2000 }, (_, i) => [`Message number ${i}, about one order of the shop`, `Answer ${i}.\nDone.`]);
  const term = terminal(talk(many, { width: 100 }), 100);
  let rests = 0;
  const seek = n => { term.reads.length = rests = 0; return search(term.read, wanted(many, n), async () => { rests++; }); };
  assert.equal(term.rows.length, 10000);
  assert.ok(term.words((await seek(1990)).row).startsWith("❯ Message number 1990,"));
  assert.deepEqual(term.reads, [[0, 1], [9872, 128]]);
  assert.ok(term.words((await seek(3)).row).startsWith("❯ Message number 3,"));
  assert.ok(rests >= 77 && term.reads.length <= 80);
  // Wherever a block ends.
  for (let n = 1900; n < 1980; n++) assert.ok(term.words((await seek(n)).row).startsWith(`❯ Message number ${n},`));
});

test("a hundred times the same word costs a few comparisons at each one", async () => {
  const many = Array.from({ length: 400 }, (_, i) => [i % 2 ? "ok" : `Message ${i} about an order`, `Answer ${i} of the lead.`]);
  const term = terminal(talk(many, { width: 100 }), 100);
  for (const n of [399, 201, 1]) assert.ok(term.words((await find(term, wanted(many, n))).row + 2).endsWith(`Answer ${n} of the lead.`));
  const read = [], rows = term.read;
  await search((from, count) => { read.push(from); return rows(from, count); }, wanted(many, 1), async () => { read.push("rest"); });
  assert.ok(read.filter(step => step === "rest").length > 200, "a rest after each of the same words too");
});

test("a row that moved a little is found again, unless the same words are there twice", async () => {
  const want = wanted(shop, 1), term = terminal(talk(shop), 60), found = await find(term, want);
  assert.deepEqual(still(term.read, found, want.mine), found);
  term.rows.splice(0, 3);
  assert.equal(still(term.read, found, want.mine).row, found.row - 3);
  term.rows.length = 2;
  assert.equal(still(term.read, found, want.mine), null);
  const ok = wanted(shop, 3), twice = terminal([...talk(shop), "", "", ""], 60), second = await find(twice, ok);
  twice.rows.splice(0, 1);
  assert.equal(still(twice.read, second, ok.mine), null);
});

test("no terminal, no history: nothing is found", async () => {
  assert.equal(await search(() => null, wanted(shop, 0), async () => {}), null);
  assert.equal(await find(terminal([], 60), wanted(shop, 0)), null);
});

/* ── Find the exchanges that hold a copied text ── */
// What brief.py says of the exchanges, newest first.
const textsOf = turns => turns.map(([message, ...said], i) => ({ exchange: "u-" + i, at: PIN.at, text: message, answer: said.at(-1), forms: [[message, ...said].map(bare)] })).reverse();
const PIN = { id: "a1", exchange: "u-1", session: "test", at: "2026-01-02T10:00:00Z", text: LONG };
async function heldBy(turns, copied) {
  const want = toCompare(copied);
  return want && (await holding(textsOf(turns), want, async () => {})).map(one => Number(one.exchange.slice(2)));
}
// What a selection of these rows gives, with the spaces that fill them.
const copy = (term, from = 0, to = term.rows.length) => term.rows.slice(from, to).map(row => row.cells.map(cell => cell.text || " ").join("")).join("\n");

test("a copied message or answer gives its exchange, whatever the terminal did to it", async () => {
  for (const mark of ["❯", ">", "›"]) for (const width of [24, 60]) {
    const term = terminal(talk([shop[1]], { mark, width }), width), under = term.rows.findIndex((_, i) => term.words(i).startsWith("●"));
    for (const [from, to] of [[0, under], [1, 2], [under], [under, under + 1], [0]]) assert.deepEqual(await heldBy(shop, copy(term, from, to)), [1], `${mark} ${width} ${from}`);
  }
  assert.deepEqual(await heldBy(shop, "⏺ It reads every invoice"), [1]);
  assert.deepEqual(await heldBy(shop, "port of the invoi"), [1], "a part that starts and ends in a word");
});

test("a table copied with its borders is the one of the answer", async () => {
  const turns = [...shop, ["Compare them", "| Export | Time |\n| --- | --- |\n| Invoices of the shop | 42 seconds each |\n| Orders of the month | 3 seconds |"]];
  const shown = "┌──────────────┬────────────┐\n│ Export       │ Time       │\n├──────────────┼────────────┤\n│ Invoices of  │ 42 seconds │\n│ the shop     │ each       │\n├──────────────┼────────────┤\n│ Orders of    │ 3 seconds  │\n│ the month    │            │\n└──────────────┴────────────┘";
  assert.deepEqual(await heldBy(turns, shown), [5]);
});

test("a selection over the commands of the lead, or over two exchanges, is still found", async () => {
  const turns = [["Why is the export of the shop slow?", "I look at the index first.", "It reads every invoice, one query each."], ["And the search page of the shop?", "It waits for the new index."]];
  const all = "❯ Why is the export of the shop slow?\n\n● I look at the index first.\n\n● Bash(npm test)\n  ⎿  48 passed\n\n● It reads every invoice, one query each.\n";
  assert.deepEqual(await heldBy(turns, all), [0]);
  // The commands and their results can be most of it.
  const results = Array.from({ length: 6 }, (_, i) => `● Bash(npm test ${i})\n  ⎿  ${i}8 passed, 2 files changed`).join("\n");
  assert.deepEqual(await heldBy(turns, all.replace("● Bash(npm test)", results)), [0]);
  assert.deepEqual(await heldBy(turns, "● It reads every invoice, one query each.\n\n❯ And the search page of the shop?"), [1, 0], "newest first");
});

test("a text from elsewhere is in no exchange", async () => {
  assert.deepEqual(await heldBy(shop, "A line of another terminal, which nobody said here"), []);
  assert.deepEqual(await heldBy(shop, "It reads every invoice:\nand then a lot more text that comes from some other place\nas does this long line here"), []);
  assert.deepEqual(await heldBy(shop, "Merged. Shop\nPushed to the branch\nand a line of another terminal"), [], "a few short words in common prove nothing");
  for (const nothing of [undefined, "", " \n ", "───"]) assert.equal(await heldBy(shop, nothing), null);
});

test("a short text that is a whole message comes before the words it is a part of", async () => {
  assert.deepEqual(await heldBy(shop, "ok"), [3, 2]);
  const many = Array.from({ length: 12 }, (_, i) => [`Look at order ${i}`, "Done."]);
  assert.deepEqual(await heldBy([...many, ["ok", "Merged."]], "❯ ok"), [12]);
  assert.equal((await heldBy(many, "Look")).length, 12);
  assert.deepEqual(await heldBy([["Go", "On it."]], "goon"), [], "a short text is not looked for across two texts");
});

test("rests while it compares a long conversation", async () => {
  let rests = 0;
  const texts = textsOf(Array.from({ length: 1000 }, (_, i) => [`Message ${i} about an order`, `Answer ${i} of the lead`]));
  assert.equal((await holding(texts, toCompare("Answer 7 of the lead"), async () => { rests++; })).length, 1);
  assert.equal(rests, 1000);
  assert.ok(toCompare("word ".repeat(1e6)).whole.length <= 20000);
});

/* ── The screens ── */
async function pinHost({ engine = "claude", list = [] } = {}) {
  const base = await watchHost(), { h, view, term } = base;
  h.visible = true;
  h.panes.push({ tab: "tab", pane: "header", mod: "director", name: "Tech lead" });
  view.openConversation = async () => ({ engine, session_id: "test", account: { dir: "/account" } });
  view.live.batch = { lead: term.address, status: { [term.address]: { engine, model: "x", state: "idle" } } };
  view.live.view = view;
  const asked = [], answers = {};
  h.brief = (action, session) => { asked.push([action.do, action.id, session?.session_id]); return { pins: list, ...answers[action.do] }; };
  const head = h.init({ ...space, part: "head", slot: "lead" });
  await h.drain();
  head.headW = 420;
  view.live.pins = { root: "/project", list, next: Infinity };
  const draw = (open = null) => {
    h.labels.length = h.tooltips.length = 0;
    for (const key of Object.keys(h.clicks)) delete h.clicks[key];
    if (head.directorPopover) head.directorPopover.open = open;
    if (head.directorMenu) head.directorMenu.open = open === "director-lead-more" ? open : null;
    head.scoped(() => head.renderHead(ui, h.cx));
    return [...h.labels];
  };
  return { ...base, head, draw, asked, answers };
}
const commands = (h, name) => h.calls.filter(([command]) => command === name).map(([, args]) => args);

test("without a pin, the header only has the way to make one", async () => {
  const { h, draw } = await pinHost();
  draw();
  assert.ok(!h.clicks["director-pins"]);
  const menu = draw("director-lead-more");
  assert.ok(menu.includes("Pin last exchange") && !menu.includes("Pinned exchanges"));
});

test("an agent whose conversation cannot be read has no button to pin", async () => {
  for (const engine of ["agy", "acp:opencode"]) {
    const { draw } = await pinHost({ engine });
    assert.ok(!draw("director-lead-more").includes("Pin last exchange"), engine);
  }
  const { draw } = await pinHost({ engine: "agy", list: [PIN] });
  assert.ok(draw("director-lead-more").includes("Pinned exchanges"), "earlier pins stay within reach");
});

test("the list shows each pin with its time, a way back and a way to unpin", async () => {
  const { h, draw } = await pinHost({ list: [PIN] });
  const words = draw("director-pins");
  assert.ok(words.includes(LONG) && words.includes("Pin last exchange"));
  assert.ok(h.clicks["director-pins-row-a1"] && h.clicks["director-pins-off-a1"]);
  assert.ok(h.tooltips.includes("Unpin"));
});

test("each exchange of the Brief has one pin button", async () => {
  const { h, view, draw } = await pinHost({ list: [PIN] });
  view.live.brief = { root: "/project", engine: "claude", files: { turns: [
    { role: "user", text: "Earlier", exchange: "u-0" }, { role: "assistant", text: "Yes", exchange: "u-0" },
    { role: "user", text: LONG, exchange: "u-1" }, { role: "assistant", text: "It reads every invoice", exchange: "u-1" }] } };
  draw();
  assert.deepEqual(Object.keys(h.clicks).filter(id => /^lead-pin-\d$/.test(id)).sort(), ["lead-pin-0", "lead-pin-2"]);
  assert.equal(h.tips["lead-pin-2"], "Unpin");
  assert.equal(h.tips["lead-pin-0"], "Pin this exchange");
});

test("a pin and an unpin say which exchange, and what went wrong", async () => {
  const { h, view, draw, asked, answers } = await pinHost({ list: [PIN] });
  draw("director-pins");
  answers.pin = { said: "Exchange pinned" };
  h.clicks["director-pins-add"]({}, h.cx);
  await h.drain();
  assert.deepEqual(asked.splice(0), [["pin", undefined, "test"]]);
  assert.equal(h.notices.at(-1).title, "Exchange pinned");
  answers.pin = { error: "This project has 50 pins" };
  h.clicks["director-pins-add"]({}, h.cx);
  await h.drain();
  assert.deepEqual([h.notices.at(-1).title, h.notices.at(-1).level], ["This project has 50 pins", "warning"]);
  asked.length = 0;
  answers.unpin = { pins: [] };
  h.clicks["director-pins-off-a1"]({}, h.cx);
  await h.drain();
  assert.deepEqual(asked.splice(0), [["unpin", "a1", undefined]]);
  assert.deepEqual([...view.live.pins.list], []);
  assert.ok(draw("director-pins").includes("Exchange unpinned"), "the last pin can still come back");
  answers.restore = { pins: [PIN] };
  h.clicks["director-pins-undo"]({}, h.cx);
  await h.drain();
  assert.deepEqual(asked, [["restore", "a1", undefined]]);
  assert.equal(draw("director-pins").includes("Exchange unpinned"), false);
  assert.equal(view.live.pins.list.length, 1);
});

test("a click goes to the message, selects it and leaves a row above it", async () => {
  const { h, draw, term, answers } = await pinHost({ list: [PIN] }), shown = terminal(talk(shop), 60);
  const pane = h.panes.find(p => p.terminal === term.address);
  pane.scroll = { total: shown.rows.length, offset: shown.rows.length - 5, len: 5, from_bottom: 0 };
  h.rows = (address, from, count) => (assert.equal(address, term.address), shown.read(from, count));
  h.run = (name, { at } = {}) => { if (name === "terminal.select") pane.scroll.offset = at.row; };
  answers.find = { find: wanted(shop, 1) };
  draw("director-pins");
  h.clicks["director-pins-row-a1"]({}, h.cx);
  await h.drain();
  const { row, last } = await rowFor(shop, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(commands(h, "terminal.select"))), [{ terminal: term.address, at: { row, col: 0 }, to: { row: last, col: 59 } }]);
  assert.deepEqual(commands(h, "terminal.scroll").map(args => args.lines), [-1]);
  assert.equal(h.overlay, undefined);
});

test("from the Brief, a click waits until the terminal has its height again", async () => {
  const { h, view, draw, term, answers } = await pinHost({ list: [PIN] }), shown = terminal(talk(shop), 60), done = [];
  const pane = h.panes.find(p => p.terminal === term.address);
  const sized = len => { pane.scroll = { total: shown.rows.length, offset: shown.rows.length - len, len, from_bottom: 0 }; };
  sized(1);
  h.rows = (_, from, count) => shown.read(from, count);
  h.run = name => { if (name === "terminal.select") done.push(["select", pane.scroll.len]); };
  view.live.brief = { root: "/project" };
  view.leadSize = "brief";
  view.selectLead = brief => { done.push(["brief", brief]); view.live.brief = null; view.leadSize = "terminal"; };
  const read = h.cx.sleep;
  let sleeps = 0;
  h.cx.sleep = (...args) => { if (view.leadSize === "terminal" && ++sleeps === 4) sized(9); return read ? read(...args) : Promise.resolve(); };
  answers.find = { find: wanted(shop, 1) };
  draw("director-pins");
  h.clicks["director-pins-row-a1"]({}, h.cx);
  await h.drain();
  assert.deepEqual(done, [["brief", false], ["select", 9]]);
});

for (const [why, change] of [["missing", ({ h, answers }) => { h.rows = terminal(talk(shop.slice(3)), 60).read; h.rows = ((read) => (_, ...args) => read(...args))(h.rows); answers.find = { find: wanted(shop, 1) }; }],
  ["other", ({ answers }) => { answers.find = { find: { why: "other" } }; }],
  ["screen", ({ pane, answers }) => { pane.scroll = null; answers.find = { find: wanted(shop, 1) }; }]])
  test("a click opens the saved copy instead of a wrong place: " + why, async () => {
    const at = await pinHost({ list: [PIN] }), { h, draw, term } = at, pane = h.panes.find(p => p.terminal === term.address);
    pane.scroll = { total: 9, offset: 0, len: 9, from_bottom: 0 };
    change({ ...at, pane });
    draw("director-pins");
    h.clicks["director-pins-row-a1"]({}, h.cx);
    await h.drain();
    assert.deepEqual([h.overlay.props.part, h.overlay.props.id, h.overlay.props.why], ["pin", "a1", why]);
    assert.deepEqual([...commands(h, "terminal.select"), ...commands(h, "terminal.scroll")], []);
  });

test("a search that Herdr stops still opens the copy", async () => {
  const { h, draw, term, answers } = await pinHost({ list: [PIN] });
  h.panes.find(p => p.terminal === term.address).scroll = { total: 9, offset: 0, len: 9, from_bottom: 0 };
  answers.find = { find: wanted(shop, 1) };
  h.brief = () => new Promise(() => {});
  draw("director-pins");
  h.clicks["director-pins-row-a1"]({}, h.cx);
  h.tick(20000);
  assert.equal(h.overlay.props.why, "slow");
});

test("the saved copy says why it is here, and what it leaves out", async () => {
  const { h, answers, asked } = await pinHost({ list: [PIN] });
  answers.show = { pin: { id: "a1", at: PIN.at, message: "Why is it slow?", message_state: "cut", answer: "", answer_state: "hidden" } };
  const copy = h.init({ ...space, part: "pin", id: "a1", why: "other", overlay: "o" });
  await h.drain();
  assert.deepEqual(asked.at(-1), ["show", "a1", undefined]);
  h.labels.length = 0;
  h.props = { ...space, part: "pin", id: "a1", why: "other", overlay: "o" };
  copy.render(h.cx);
  for (const words of ["This exchange is from another conversation of the lead. This is the saved copy.", "Why is it slow?",
    "Not saved: it may contain a credential.", "Cut here: Director saves the first 20,000 characters.", "Unpin"]) assert.ok(h.labels.includes(words), words);
});

test("the saved copy knows its pin is kept, even when nothing is shared with the bar", async () => {
  const { h, view, answers, asked } = await pinHost({ list: [PIN] });
  answers.show = { pin: { id: "a1", at: PIN.at, message: "Why?", answer: "Because." } };
  h.props = { ...space, part: "pin", id: "a1", why: "other", overlay: "o" };
  await view.close(h.cx);
  const copy = h.init(h.props), words = () => { h.labels.length = 0; copy.render(h.cx); return h.labels; };
  await h.drain();
  assert.ok(words().includes("Unpin") && !words().includes("Pin again"));
  answers.unpin = { pins: [] };
  h.clicks["director-pin-off"]({}, h.cx);
  await h.drain();
  assert.equal(asked.at(-1)[0], "unpin");
  assert.ok(words().includes("Pin again"));
});

/* ── Pin copied message ── */
const TEXTS = textsOf(shop);
async function copiedHost(clipboard, more) {
  const at = await pinHost(more);
  at.h.clipboard = clipboard;
  at.answers.texts = { pins: undefined, texts: TEXTS };
  at.answers.pin = { said: "Exchange pinned" };
  at.choose = async () => {
    at.draw("director-lead-more");
    at.h.clicks["director-lead-more-1"]({}, at.h.cx);
    await at.h.drain();
  };
  return at;
}

test("Pin copied message pins the exchange of the text, and reads the clipboard only at the click", async () => {
  const { h, draw, choose, asked } = await copiedHost("● It reads every\n  invoice:");
  assert.ok(draw("director-lead-more").includes("Pin copied message"));
  h.sample(8);
  await h.drain();
  asked.length = 0;
  assert.equal(h.clipboardReads, undefined);
  await choose();
  assert.equal(h.clipboardReads.length, 1);
  assert.deepEqual(asked, [["texts", undefined, "test"], ["pin", "u-1", "test"]]);
  assert.equal(h.notices.at(-1).title, "Exchange pinned");
  assert.equal(h.overlay, undefined);
});

test("the command menu has it too, for a lead whose conversation can be read", async () => {
  const { h, view, asked } = await copiedHost(LONG);
  asked.length = 0;
  h.command(view, "pin-copied");
  await h.drain();
  assert.deepEqual(asked.map(([what, id]) => [what, id]), [["texts", undefined], ["pin", "u-1"]]);
  const other = await copiedHost(LONG, { engine: "agy" });
  assert.ok(!other.h.commands(other.view).some(item => item.id === "pin-copied"));
  assert.ok(!other.draw("director-lead-more").includes("Pin copied message"));
});

test("says what to do when there is nothing to pin, and never the copied text", async () => {
  const secret = "hunter2 is not in the conversation of the lead";
  const { h, choose, asked, answers } = await copiedHost(secret);
  await choose();
  assert.match(h.notices.at(-1).title, /^The text you copied is not in the lead's current conversation\. Copy /);
  assert.equal(h.notices.at(-1).level, "warning");
  assert.ok(!JSON.stringify([h.notices, h.calls, h.keys, h.writes, h.published, h.storage, asked]).includes("hunter2"));
  asked.length = 0;
  h.clipboard = undefined; // a picture, or nothing
  await choose();
  assert.match(h.notices.at(-1).title, /^You have not copied any text\. Copy /);
  assert.deepEqual(asked, []);
  h.clipboard = "Look";
  answers.texts = { texts: textsOf(Array.from({ length: 12 }, (_, i) => [`Look at order ${i}`, "Done."])) };
  await choose();
  assert.match(h.notices.at(-1).title, /^The text you copied is in 12 exchanges\. Copy more /);
  answers.texts = { error: "Director cannot read it" };
  await choose();
  assert.equal(h.notices.at(-1).title, "Director cannot read it");
  assert.equal(h.overlay, undefined);
});

test("several exchanges are listed, newest first, and one click pins one", async () => {
  const { h, choose, asked, answers } = await copiedHost("❯ ok");
  await choose();
  assert.deepEqual([h.overlay.kind, h.overlay.props.part, h.overlay.props.choose.map(one => one.exchange).join()], ["dialog", "pin", "u-3,u-2"]);
  assert.ok(!JSON.stringify(h.overlay).includes("forms"));
  asked.length = 0;
  const dialog = h.init({ ...space, ...h.overlay.props, overlay: "o" });
  await h.drain();
  h.labels.length = 0;
  dialog.render(h.cx);
  assert.deepEqual(asked, [], "nothing to read again");
  for (const words of ["Which exchange?", "2 have this text", "ok"]) assert.ok(h.labels.includes(words), words);
  assert.ok(h.labels.some(words => words.endsWith(" · Merged.")) && h.labels.some(words => words.endsWith(" · Pushed to the branch.")));
  answers.pin = { error: "This project has 50 pins" };
  h.clicks["director-pin-choice-1"]({}, h.cx);
  await h.drain();
  assert.ok(!h.closed, "a refusal leaves the list");
  answers.pin = { said: "This exchange is already pinned." };
  h.clicks["director-pin-choice-1"]({}, h.cx);
  await h.drain();
  assert.deepEqual(asked.at(-1), ["pin", "u-2", "test"]);
  assert.equal(h.notices.at(-1).title, "This exchange is already pinned.");
  assert.ok(h.closed);
});
