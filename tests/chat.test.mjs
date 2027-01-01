// The Chat page against a fake director-chat that follows CONTRACT.md, "Agent chat".
import test from "node:test";
import assert from "node:assert/strict";
import { palette } from "../mods/director/director.js";
import { directorHost } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

// An element records its calls: node.calls.id holds the arguments of .id(...), node.kids the drawn children.
function element(...args) {
  const node = { calls: {}, keys: [], kids: args.filter(arg => arg?.kids) };
  const proxy = strict(node, { get(_, key) {
    if (key in node || typeof key === "symbol" || key === "then") return node[key];
    return (...values) => {
      if (key === "child" || key === "content") node.kids.push(values[0]);
      else if (key === "children") node.kids.push(...values[0]);
      else node.calls[key] = values;
      if (key === "on_key_down") node.keys.push(values[0]);
      return proxy;
    };
  } });
  return proxy;
}
const walk = node => node?.kids ? [node, ...node.kids.flatMap(walk)] : [node];
const texts = node => walk(node).filter(item => typeof item === "string" || typeof item === "number").map(String);
// A key pressed in the element with this ID goes up to the page until something stops it. Returns whether something did.
const press = (root, id, key, mods = {}) => {
  const above = (node, path) => node?.calls?.id?.[0] === id ? [node, ...path] : (node?.kids || []).map(kid => above(kid, [node, ...path])).find(Boolean);
  const names = { platform: "cmd" }, on = Object.keys(mods);
  const e = { key, keystroke: [...on.map(name => names[name] || name), key].join("-"), key_char: key.length === 1 && !on.length ? key : null, modifiers: mods, is_held: false };
  let stopped = false;
  for (const el of above(root, []) || assert.fail(id + " is not drawn")) {
    for (const run of el.keys) run(e, { ...cx, stop_propagation() { stopped = true; } });
    if (stopped) return true;
  }
  return false;
};
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);

class State {
  constructor({ value = "", placeholder }) { Object.assign(this, { text: value, placeholder, on_: {}, at: 0 }); }
  static new(options) { return new State(options); }
  value() { return this.text; }
  set_value(text) { this.text = text; this.at = 0; }
  set_selected_range({ end }) { this.at = end; }
  selected_range() { return { start: this.at, end: this.at }; }
  set_auto_grow() {}
  type(text) { this.text = text; this.at = text.length; this.on_.change?.(null, cx); }
  submit(event = {}) { this.on_.submit?.(event, cx); }
  on(name, run) { this.on_[name] = run; }
  focus() { State.focused = this; this.on_.focus?.(null, cx); }
  blur() { this.on_.blur?.(null, cx); }
  release() { this.released = true; }
}
// end: whether the last row is in sight. to: the row asked for.
class Scroll {
  static new() { return new Scroll(); }
  constructor() { this.end = true; this.to = null; }
  offset() { return { x: 0, y: this.end ? 500 : 0 }; }
  viewport_size() { return { width: 700, height: 500 }; }
  content_size() { return { width: 700, height: 1000 }; }
  scroll_to_item(row) { this.to = row; }
  release() { this.released = true; }
}
let jobs = [], timers = [], notified = 0, copied = null;
const handle = () => ({ focus() {}, release() {} });
const cx = { notify() { notified++; }, focus_handle: handle, timer: { after(_ms, run) { timers.push(run); } }, stop_propagation() {}, sleep: async () => {},
  write_to_clipboard(text) { copied = text; }, spawn(run) { jobs.push(Promise.resolve().then(() => run(cx))); } };
const settle = async () => { while (jobs.length) { const now = jobs; jobs = []; await Promise.all(now); } };

const T0 = new Date(2026, 11, 8, 10, 0).getTime();
const PEOPLE = { user: { id: "user" }, lead: { id: "lead" }, mia: { id: "dev:auth", name: "Mia", number: 1, member: "mia" }, two: { id: "dev:docs", name: null, number: 2 } };
const AGENTS = [{ id: "lead", handle: "lead", label: "Lead", state: "idle", ticket: null },
  { id: "dev:auth", slug: "auth", handle: "mia", number_handle: "dev-1", name: "Mia", member: "mia", number: 1, label: "Mia · Dev #1", state: "working", ticket: { id: "T-4" } },
  { id: "dev:docs", slug: "docs", handle: "dev-2", number_handle: "dev-2", name: null, number: 2, label: "Dev #2", state: "idle", ticket: null }];
const said = (n, from, text, extra = {}) => ({ messageId: "m" + n, role: from === "user" ? "ROLE_USER" : "ROLE_AGENT", parts: [{ text }],
  metadata: { n, chat: "C-1", at: T0 + n * 60000, from: { id: PEOPLE[from].id, name: from }, ...extra } });

function host(logs = {}, chats = {}) {
  const h = { logs, calls: [], opened: [], fail: () => null, agents: AGENTS, rev: 1, reads: 0 };
  h.chats = Object.keys(logs).map(id => ({ id, title: "About " + id, ticket: null, state: "open", by: "dev:auth", updated_at: T0, closed_at: null, closed_by: null,
    held: null, unread: 0, asks: false, people: [PEOPLE.mia, PEOPLE.two], ...chats[id] }));
  const shape = c => ({ ...c, messages: logs[c.id].length });
  h.say = (id, ...args) => { logs[id].push(said(logs[id].length + 1, ...args)); h.chats.find(c => c.id === id).unread++; h.rev++; };
  h.exec = async (command, argv) => {
    assert.equal(command, "env");
    assert.deepEqual(argv.slice(argv.indexOf("--root"), argv.indexOf("--json") + 1), ["--root", "/work/acme-shop", "--json"]);
    const asked = argv.slice(argv.indexOf("--json") + 1), at = asked.findIndex((arg, i) => i && !arg.startsWith("--"));
    const [verb] = asked, id = asked[at], rest = [...asked.slice(1, at), ...asked.slice(at + 1)];
    h.calls.push(asked);
    const failed = h.fail(verb);
    if (failed) return { code: 4, stdout: "", stderr: `director-chat: ${failed}\n` };
    const chat = h.chats.find(c => c.id === id), done = result => ({ code: 0, stdout: JSON.stringify(result), stderr: "" });
    if (verb === "list") return done(h.chats.map(shape));
    if (verb === "agents") return done(h.agents);
    if (verb === "read") {
      if (chat.unread) h.rev++;
      chat.unread = 0;
      chat.asks = false;
      return done({ chat: shape(chat), messages: logs[id].filter(m => m.metadata.n > Number(rest[1])) });
    }
    h.rev++;
    if (verb === "open") {
      const made = { id: "C-9", title: argv.at(-1), state: "open", people: [PEOPLE.user, PEOPLE.lead], unread: 0, held: null, updated_at: T0, ticket: null };
      logs["C-9"] = [said(1, "user", "", { event: "opened", who: ["lead"] })];
      h.chats.push(made);
      return done({ chat: shape(made), woken: ["lead"], asleep: [] });
    }
    if (verb === "send") { logs[id].push(said(logs[id].length + 1, "user", argv.at(-1))); chat.held = null; }
    const person = id === undefined ? null : { id: "user", name: "You" }, on = n => logs[id].find(m => m.metadata.n === Number(n)), flag = name => rest.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    const changed = message => { chat.changes = (chat.changes || 0) + 1; return done({ chat: shape(chat), message, woken: [], asleep: [] }); };
    if (verb === "ask" || verb === "poll") {
      const to = flag("to"), options = rest.filter(arg => arg.startsWith("--option=")).map(arg => ({ text: arg.slice(9), votes: [] }));
      const ask = { kind: verb === "ask" ? "question" : "poll", to: to === "anyone" ? to : ["dev:auth", "dev:docs"], state: "waiting", answered_by: [], answer: null, ...(options.length ? { options } : {}) };
      logs[id].push(said(logs[id].length + 1, "user", argv.at(-1), { ask }));
      return changed(logs[id].at(-1));
    }
    if (verb === "react") {
      const m = on(rest[0]), marks = (m.metadata.marks || []).filter(mark => mark.id !== "user");
      if (!rest.includes("--off")) marks.push({ ...person, mark: rest[1], why: flag("why") ?? null, at: T0 });
      const next = { ...m, metadata: { ...m.metadata, marks } };
      logs[id][m.metadata.n - 1] = next;
      return changed(next);
    }
    if (verb === "vote") {
      const m = on(rest[0]), options = m.metadata.ask.options.map((option, i) => ({ ...option, votes: [...option.votes.filter(vote => vote.id !== "user"), ...(i + 1 === Number(rest[1]) ? [{ id: "user", why: flag("why") ?? null }] : [])] }));
      const next = { ...m, metadata: { ...m.metadata, ask: { ...m.metadata.ask, options } } };
      logs[id][m.metadata.n - 1] = next;
      return changed(next);
    }
    if (verb === "end") {
      const m = on(rest[0]);
      logs[id][m.metadata.n - 1] = { ...m, metadata: { ...m.metadata, ask: { ...m.metadata.ask, state: "ended" } } };
      return changed(logs[id][m.metadata.n - 1]);
    }
    if (verb === "close") Object.assign(chat, { state: "closed", closed_at: T0, closed_by: "user" });
    if (verb === "reopen") chat.state = "open";
    return done({ chat: shape(chat), message: logs[id].at(-1), woken: [], asleep: h.asleep || [] });
  };
  Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State, TextareaState: State }, ScrollHandle: Scroll,
    exec: (...args) => h.exec(...args), readTextFile: async path => {
      if (!path.includes("/chat/")) return null;
      h.reads++;
      return h.chats.length || h.rev > 1 ? `revision ${h.rev}` : null;
    } }));
  h.part = new h.ChatPart("/work/acme-shop", { openItem: target => h.opened.push(target), boardFolder: "/work/acme-shop" });
  h.t = h.directorTheme(palette("dark"));
  h.draw = () => h.part.render(h.t, cx);
  h.tick = async () => { h.part.lastAt = null; h.part.poll(cx); await settle(); return h.draw(); };
  h.click = async id => {
    const el = byId(h.draw(), id);
    assert.ok(el?.calls.on_click, id + " answers a click");
    el.calls.on_click[0]({}, cx);
    await settle();
    return h.draw();
  };
  // The list reports the clicks of its rows, "r" and the ID, and of its headers, "g" and the group.
  h.pick = async name => {
    byId(h.draw(), "chat-rows").calls.on_item_click[0](name, cx);
    await settle();
    return h.draw();
  };
  h.press = async (id, ...key) => { const taken = press(h.draw(), id, ...key); await settle(); return taken; };
  h.size = width => { h.draw().calls.on_size_change[0]({ width }, cx); return h.draw(); };
  h.ran = verb => h.calls.filter(call => call[0] === verb);
  return h;
}
const talk = () => ({ "C-1": [said(1, "mia", "", { event: "opened", who: ["dev:docs"] }), said(2, "mia", "Hi"), said(3, "two", "Hello")] });

test("the page runs nothing without a conversation and says what it is for", async () => {
  const h = host();
  h.part.poll(cx);
  assert.ok(texts(h.draw()).includes("Loading conversations…"));
  await settle();
  const root = h.draw();
  assert.ok(texts(root).includes("No conversations yet"));
  assert.ok(texts(root).some(text => text.includes("Your lead and devs ask each other things here")));
  assert.ok(byId(root, "chat-new"));
  assert.deepEqual(h.calls, []);
});

test("one file is compared per tick and a command only runs after a change", async () => {
  const h = host(talk());
  await h.tick();
  assert.deepEqual(h.calls.map(call => call[0]), ["list", "read"]);
  await h.tick();
  await h.tick();
  assert.equal(h.calls.length, 2);
  assert.equal(h.reads, 3);
  h.part.poll(cx); // two seconds are not over
  await settle();
  assert.equal(h.reads, 3);
  h.say("C-1", "two", "One more");
  await h.tick();
  assert.deepEqual(h.calls.slice(2), [["list", "--all"], ["read", "C-1", "--after", "3"]], "only what is new");
  await h.tick();
  await h.tick();
  assert.equal(h.calls.length, 5, "reading it changed the file once");
  assert.ok(texts(h.draw()).includes("One more"));
});

test("a failed list retries after ten seconds even after Dismiss", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const h = host(talk());
  await h.tick();
  h.say("C-1", "two", "One more");
  h.fail = verb => verb === "list" && "busy";
  await h.tick();
  await h.click("chat-error-close");
  h.fail = () => null;
  now += 9999;
  assert.ok(!texts(await h.tick()).includes("One more"));
  now++;
  assert.ok(texts(await h.tick()).includes("One more"));
});

test("a refused command shows its reason and can be retried at once", async () => {
  const h = host(talk());
  h.fail = () => "invalid conversations file";
  let root = await h.tick();
  assert.ok(texts(root).includes("invalid conversations file"));
  await h.tick();
  assert.equal(h.calls.length, 1);
  h.fail = () => null;
  root = await h.click("chat-retry");
  assert.ok(texts(root).includes("Hello"));
  h.fail = () => "busy";
  h.rev++;
  root = await h.tick();
  assert.ok(texts(root).includes("Hello") && texts(root).some(text => text.includes("busy")));
});

test("what waits for the user comes first, then what is new, and closed ones stay reachable", async () => {
  const rows = Object.fromEntries(["C-1", "C-2", "C-3", "C-4", "C-5"].map(id => [id, talk()["C-1"]]));
  const h = host(rows, { "C-1": { updated_at: T0 + 9 }, "C-2": { unread: 2 }, "C-3": { state: "closed" },
    "C-4": { held: { reason: "agents", limit: 20, ids: ["dev:auth"] } }, "C-5": { unread: 1, asks: true, updated_at: T0 + 1 } });
  h.part.selected = "C-1";
  h.part.width = 1200;
  const { sections } = h, keys = (kept = null) => sections(h.chats, kept).map(s => [s.key, ...s.items.map(c => c.id)]);
  assert.deepEqual(keys(), [["you", "C-5", "C-4"], ["open", "C-1", "C-2"], ["closed", "C-3"]]);
  h.part.selected = null;
  let root = await h.tick();
  assert.equal(h.part.selected, "C-5", "the first one that waits is opened");
  assert.deepEqual(keys(h.part.kept)[0], ["you", "C-5", "C-4"], "reading it does not move it under the pointer");
  assert.ok(texts(root).some(words => words.startsWith("Paused")) && texts(root).includes("2 new"));
  assert.ok(!byId(root, "chat-rows-r-C-3"));
  root = await h.pick("gclosed");
  root = await h.pick("rC-3");
  assert.ok(byId(root, "chat-reopen") && !byId(root, "chat-send"));
  assert.deepEqual(keys(h.part.kept), [["you", "C-4"], ["open", "C-1", "C-5", "C-2"], ["closed", "C-3"]]);
});

test("messages are grouped by speaker and time, with days, news and events between them", () => {
  const h = host(), late = said(5, "mia", "Later");
  late.metadata.at = T0 + 40 * 60000;
  const next = said(6, "two", "Tomorrow");
  next.metadata.at = T0 + 26 * 3600000;
  const rows = h.rowsOf([said(1, "mia", "", { event: "opened" }), said(2, "mia", "a"), said(3, "mia", "b"), said(4, "two", "@user c", { who: ["user"] }), late, next], { fresh: 4 });
  assert.deepEqual(rows.map(row => row.kind + (row.items ? row.items.length : "")),
    ["day", "event1", "group2", "new", "event1", "group1", "group1", "day", "group1"], "who comes in with a message is there before it");
  assert.equal(rows[4].items[0].event, "joined");
  const many = h.rowsOf([said(1, "mia", "", { event: "opened", who: ["dev:docs"] }), said(2, "mia", "", { event: "invited", who: ["lead"] }), said(3, "mia", "@user a", { who: ["user"] })]);
  assert.deepEqual(many.map(row => row.kind + (row.items?.length ?? "")), ["day", "event3", "group1"], "coming and going takes one line");
  assert.deepEqual(h.rowsOf([said(1, "mia", "a"), said(2, "mia", "b")], { from: 1 }).map(row => row.kind), ["earlier", "day", "group"]);
  assert.equal(h.dayName(T0, T0 + 1000), "Today");
  assert.equal(h.dayName(T0, T0 + 86400000), "Yesterday");
  assert.equal(h.dayName(T0, T0 + 3 * 86400000), "Dec 8");
  assert.equal(h.dayName(T0, T0 + 200 * 86400000), "Dec 8, 2026");
});

test("a message is only ever text", async () => {
  const text = "# Title\n<b>x</b> [go](herdr://settings) https://example.com ![p](file:///etc/hosts)\n\u202eev\u061cil\u202c \u001b[31mred\u0000";
  const h = host({ "C-1": [said(1, "mia", text)] }, { "C-1": { title: "<i>A</i>\n\u202eB", ticket: "T-4" } });
  const root = await h.tick(), shown = texts(root);
  assert.ok(shown.includes("# Title") && shown.includes("<b>x</b> [go](herdr://settings) https://example.com ![p](file:///etc/hosts)"));
  assert.ok(shown.includes("evil [31mred") && shown.includes("<i>A</i> B"));
  const inside = walk(byId(root, "chat-messages-C-1")).filter(el => el?.calls);
  assert.ok(!inside.some(el => el.calls.on_click), "nothing in a message can be clicked");
  await h.click("chat-ticket");
  assert.deepEqual(h.opened, [{ id: "T-4", folder: "/work/acme-shop" }]);
});

test("code stays as written, can be copied, and mentions stand out", async () => {
  const code = "Look:\n```js\nconst a = 1;\n\n  @mia <b>\n```\nand `x @two` for @mia, @user and @nobody. me@mia.test";
  const h = host({ "C-1": [said(1, "two", code)] });
  assert.deepEqual(h.blocks(code).map(b => [Boolean(b.code), b.lines]), [[false, ["Look:"]], [true, ["const a = 1;", "", "  @mia <b>"]],
    [false, ["and `x @two` for @mia, @user and @nobody. me@mia.test"]]]);
  assert.deepEqual(h.blocks("```\nnever closed").map(b => b.lines), [["never closed"]]);
  const words = h.pieces(h.blocks(code)[2].lines[0], h.handlesOf({ people: [PEOPLE.mia, PEOPLE.two] }));
  assert.deepEqual(words.flat().filter(piece => piece.kind).map(piece => [piece.kind, piece.text]),
    [["code", "x"], ["code", "@two"], ["mention", "@mia"], ["you", "@you"]]);
  assert.deepEqual(words.map(word => word.map(piece => piece.text).join("")).join(" "), "and x @two for @mia, @you and @nobody. me@mia.test");
  assert.equal(h.pieces("no mention", new Set()), null);
  assert.equal(h.excerpt("```\nx\n```"), "Code");
  await h.tick();
  assert.ok(!texts(h.draw()).includes("const a = 1;"), "the code is one of the details");
  await h.click("chat-details-1");
  const root = await h.click("chat-copy-1-1");
  assert.equal(copied, "const a = 1;\n\n  @mia <b>");
  assert.ok(texts(root).includes("Copied"));
});

test("each conversation keeps its draft, over a page change too", async () => {
  const h = host({ ...talk(), "C-2": talk()["C-1"] });
  await h.tick();
  const first = h.part.selected, other = first === "C-1" ? "C-2" : "C-1";
  h.part.composer.type("Not sent yet");
  await h.pick("r" + other);
  assert.equal(h.part.composer.value(), "");
  h.part.composer.type("Another one");
  await h.pick("r" + first);
  assert.equal(h.part.composer.value(), "Not sent yet");
  h.part.close();
  const next = new h.ChatPart("/work/acme-shop", {});
  h.part = next;
  await h.tick();
  await h.pick("r" + other);
  assert.equal(next.composer.value(), "Another one");
  next.composer.type("");
  await h.pick("r" + first);
  next.composer.type("");
  next.keepDraft();
});

test("a message being written survives the page closing under it", async () => {
  const h = host(talk());
  await h.tick();
  h.part.composer.type("Half a thou");
  h.part.close();
  h.part = new h.ChatPart("/work/acme-shop", {});
  await h.tick();
  assert.equal(h.part.composer.value(), "Half a thou");
  h.part.composer.type("");
  h.part.keepDraft();
});

test("Cmd or Ctrl with Enter sends once, Enter alone does not, and a refusal keeps the text", async () => {
  const h = host(talk());
  await h.tick();
  const { composer } = h.part;
  assert.equal(byId(h.draw(), "chat-send").calls.on_click, undefined, "nothing to send");
  composer.type("--help @mia");
  composer.submit({});
  await settle();
  assert.equal(h.ran("send").length, 0);
  h.fail = verb => verb === "send" && "C-1 is closed.";
  composer.submit({ secondary: true });
  await settle();
  assert.equal(composer.value(), "--help @mia");
  assert.ok(texts(h.draw()).includes("C-1 is closed."));
  h.fail = () => null;
  h.asleep = ["dev:auth"];
  composer.submit({ secondary: true });
  assert.ok(press(h.draw(), "chat-composer", "enter", { platform: true }), "the same press, seen by the page");
  await settle();
  assert.deepEqual(h.ran("send").slice(1), [["send", "C-1", "--", "--help @mia"]]);
  assert.equal(h.ran("read").length, 1, "the answer of send already has the message");
  assert.deepEqual(h.part.log.items.map(m => m.metadata.n), [1, 2, 3, 4]);
  assert.equal(composer.value(), "");
  const shown = texts(h.draw());
  assert.ok(shown.includes("Mia is not running, so nobody will answer yet."));
  assert.ok(shown.includes("You"));
});

test("an @ offers who can be reached, by keyboard or pointer, while the composer keeps the keyboard", async () => {
  const h = host(talk());
  await h.tick();
  const { part } = h, { composer } = part, names = () => h.menuOpen(part) === "chat-mention" ? part.offered.map(item => item.handle) : null;
  composer.focus();
  composer.type("Hello @");
  await settle();
  assert.deepEqual(names(), ["lead", "mia", "dev-2", "all"]);
  assert.equal(State.focused, composer);
  h.draw();
  assert.ok(await h.press("chat-composer", "up"));
  h.draw();
  assert.ok(await h.press("chat-composer", "tab"));
  assert.equal(composer.value(), "Hello @all ", "up from the first goes to the last");
  composer.type("Hello @m");
  assert.deepEqual(names(), ["mia"]);
  h.draw();
  composer.type("Hello @m\n"); // Enter
  await settle();
  assert.equal(composer.value(), "Hello @mia ");
  assert.equal(composer.at, 11);
  composer.type("Hello @mia @de");
  await settle();
  const row = walk(h.draw()).find(el => el?.calls?.role?.[0] === "menu_item" && texts(el).includes("@dev-2"));
  row.calls.on_click[0]({}, cx);
  await settle();
  assert.equal(composer.value(), "Hello @mia @dev-2 ");
  assert.equal(h.mentionAt("mail me@mia", 11), null);
  assert.equal(h.ran("agents").length, 1, "asked once for a while");
  h.agents = [...AGENTS, { ...AGENTS[1], id: "dev:cart", number: 3, number_handle: "dev-3" }];
  part.agentsAt = 0;
  composer.type("@mi");
  await settle();
  assert.deepEqual(names(), ["dev-1", "dev-3"], "two devs of one teammate go by number");
  assert.ok(await h.press("chat-composer", "escape"));
  assert.equal(names(), null);
  composer.type("@nobody");
  await settle();
  assert.equal(names(), null);
  composer.type("");
});

test("the arrows follow the list, Esc goes back, and letters typed here never reach the page around it", async () => {
  const h = host({ ...talk(), "C-2": talk()["C-1"] }, { "C-1": { updated_at: T0 + 1 } }), { part } = h;
  part.width = 1200;
  await h.tick();
  assert.equal(part.selected, "C-1");
  assert.ok(await h.press("chat-page", "down"));
  assert.equal(part.selected, "C-2", "beside the list, the conversation follows");
  assert.equal(byId(h.draw(), "chat-rows-r-C-2-fill").calls.bg[0], h.t.selected);
  part.composer.focus();
  assert.ok(!await h.press("chat-composer", "c"));
  assert.equal(part.owner.directorTyped.key, "c");
  assert.ok(!await h.press("chat-composer", "down"), "the arrows stay in the text");
  part.composer.blur();
  part.owner.directorTyped = null;
  assert.ok(!await h.press("chat-page", "c"));
  assert.equal(part.owner.directorTyped, null, "a letter pressed on the page is for the application");
  h.size(700);
  assert.ok(await h.press("chat-page", "escape"));
  assert.equal(part.selected, null);
  await h.press("chat-page", "up");
  assert.equal(part.selected, null, "on a narrow page the arrows only move");
  assert.ok(await h.press("chat-page", "enter"));
  assert.equal(part.selected, "C-1");
  part.setMode("close", cx);
  assert.ok(await h.press("chat-page", "escape"));
  assert.deepEqual([part.mode, part.selected], [null, "C-1"]);
});

test("new messages leave a reader in place and follow one who is at the end", async () => {
  const h = host(talk());
  await h.tick();
  const { log } = h.part;
  assert.equal(log.scroll.to, log.rows.length, "opens on the last message");
  log.scroll.end = false;
  log.scroll.to = null;
  timers.splice(0).forEach(run => run(cx));
  assert.equal(log.scroll.to, log.rows.length, "Herdr dropped the request: it is made again");
  timers = [];
  log.scroll.to = null;
  h.say("C-1", "two", "While you read");
  let root = await h.tick();
  assert.equal(log.scroll.to, null);
  assert.ok(texts(root).includes("1 new message ↓"));
  root = await h.click("chat-below");
  assert.equal(log.scroll.to, log.rows.length);
  assert.ok(!byId(root, "chat-below"));
  log.scroll.end = true;
  h.say("C-1", "two", "At the end");
  await h.tick();
  assert.equal(log.scroll.to, log.rows.length);
  await h.tick(); // reading it changed the file
  const before = notified;
  await h.tick();
  assert.equal(notified, before, "nothing is drawn again when nothing changed");
});

test("a long conversation draws a part of itself, the last messages first", async () => {
  const h = host({ "C-1": Array.from({ length: 200 }, (_, i) => said(i + 1, i % 2 ? "mia" : "two", "Line " + (i + 1))) });
  const lines = root => texts(root).filter(words => words.startsWith("Line ")).map(words => Number(words.slice(5)));
  let root = await h.tick();
  assert.ok(texts(root).includes("Show earlier messages (176)") && !byId(root, "chat-later"));
  assert.deepEqual([lines(root)[0], lines(root).length], [177, 24]);
  root = await h.click("chat-earlier");
  assert.deepEqual([lines(root)[0], lines(root).length], [157, 24], "some of what was there stays");
  assert.ok(texts(root).includes("Show later messages (20)"));
  for (let i = 0; i < 8; i++) root = await h.click("chat-earlier");
  assert.equal(lines(root)[0], 1);
  assert.ok(!byId(root, "chat-earlier"));
  h.say("C-1", "mia", "Line 201");
  root = await h.tick();
  assert.equal(lines(root)[0], 1, "who reads far above stays there");
  root = await h.click("chat-below");
  assert.equal(lines(root).at(-1), 201);
  assert.equal(h.ran("read").length, 2);
});

test("a conversation followed for hours does not draw all of itself", async () => {
  const h = host(talk());
  await h.tick();
  for (let i = 0; i < 1000; i++) {
    h.say("C-1", i % 2 ? "mia" : "two", "Line " + i);
    if (i % 100 === 99) await h.tick();
  }
  const lines = root => texts(root).filter(words => words.startsWith("Line "));
  assert.equal(lines(h.draw()).length, 24);
  assert.ok(texts(h.draw()).includes("Line 999"));
  // Who reads above the end keeps what is on screen.
  h.part.log.scroll.end = false;
  const before = lines(h.draw());
  h.say("C-1", "mia", "Line 1000");
  const root = await h.tick();
  assert.deepEqual(lines(root), before);
  assert.ok(texts(root).includes("1 new message ↓"));
});

test("a conversation closed while it is read stays the one shown in the list", async () => {
  const h = host({ ...talk(), "C-2": talk()["C-1"] });
  await h.tick();
  const id = h.part.selected, list = h.part.directorLists.get("chat-rows");
  assert.equal(list.cursor, id);
  Object.assign(h.chats.find(c => c.id === id), { state: "closed", closed_at: T0, closed_by: "lead" });
  h.rev++;
  await h.tick();
  assert.equal(h.part.selected, id);
  assert.equal(list.cursor, id); // not the next one, which nobody opened
  await h.pick("gclosed"); // it still folds
  assert.ok(!list.shown().includes(id));
});

test("a held conversation says so plainly and one button lets them go on", async () => {
  const h = host(talk(), { "C-1": { held: { reason: "agents", limit: 20, ids: ["dev:auth", "dev:docs"] } } });
  const shown = texts(await h.tick());
  assert.ok(shown.includes("Paused: Mia and Dev #2 sent 20 messages each without you or the lead."));
  h.agents = AGENTS.slice(0, 2); // Dev 02 has stopped
  await h.click("chat-go-on");
  assert.deepEqual(h.ran("send"), [["send", "C-1", "--", "@dev-1 Go on."]]);
  assert.ok(!byId(h.draw(), "chat-held"));
  h.chats[0].held = { reason: "conversation", limit: 200, ids: [] };
  h.rev++;
  assert.ok(texts(await h.tick()).includes("Paused after 200 messages without you."));
  await h.click("chat-go-on");
  assert.equal(h.ran("send")[1].at(-1), "@all Go on.");
});

test("start, invite, close with a summary and reopen", async () => {
  const h = host(talk());
  await h.tick();
  let root = await h.click("chat-new");
  assert.equal(State.focused, h.part.form.title);
  root = await h.click("chat-start");
  assert.ok(texts(root).includes("Say what it is about."));
  h.part.form.title.type("--Release");
  root = await h.click("chat-start");
  assert.ok(texts(root).includes("Choose who takes part."));
  await h.click("chat-pick-lead");
  await h.click("chat-pick-dev:auth");
  h.part.form.ticket.type("t-4");
  h.part.form.text.type("-- When?");
  await h.click("chat-start");
  assert.deepEqual(h.ran("open"), [["open", "--with=lead,dev-1", "--ticket=T-4", "--text=-- When?", "--", "--Release"]]);
  assert.equal(h.part.selected, "C-9");
  assert.equal(h.part.form.title.value(), "");
  await h.pick("rC-1");
  root = await h.click("chat-invite");
  const items = walk(root).filter(el => el?.calls?.role?.[0] === "menu_item");
  assert.deepEqual(items.map(el => el.calls.accessibility_label[0]), ["Lead, Idle"], "only who is not in it");
  items[0].calls.on_click[0]({}, cx);
  await settle();
  assert.deepEqual(h.ran("invite"), [["invite", "C-1", "lead"]]);
  await h.click("chat-close");
  assert.equal(State.focused, h.part.summary);
  h.part.summary.type("-- All good");
  root = await h.click("chat-close-confirm");
  assert.deepEqual(h.ran("close"), [["close", "C-1", "--summary=-- All good"]]);
  assert.ok(texts(root).some(text => text.startsWith("Settled by you")));
  root = await h.click("chat-reopen");
  assert.ok(byId(root, "chat-send"));
});

test("a narrow page shows one part at a time and never opens a conversation by itself", async () => {
  const h = host(talk());
  await h.tick();
  h.part.selected = null;
  let root = h.size(700);
  assert.ok(byId(root, "chat-list") && !byId(root, "chat-main"));
  h.rev++;
  root = await h.tick();
  assert.ok(!byId(root, "chat-main"));
  root = await h.pick("rC-1");
  assert.ok(!byId(root, "chat-list") && byId(root, "chat-conversation"));
  await h.press("chat-page", "escape");
  root = h.draw();
  assert.ok(byId(root, "chat-list"));
  await h.pick("rC-1");
  root = await h.click("view-back");
  assert.ok(byId(root, "chat-list"));
  root = h.size(1200);
  assert.ok(byId(root, "chat-list") && byId(root, "chat-main"));
});

test("every control of the page has a focus handle, a tab stop and a name", async () => {
  const held = { reason: "agents", limit: 20, ids: ["dev:auth"] };
  const h = host({ ...talk(), "C-2": [said(1, "mia", "```\nx\n```")], "C-3": talk()["C-1"] }, { "C-2": { held, ticket: "T-4" }, "C-3": { state: "closed" } });
  h.part.folds.set("closed", true);
  await h.tick();
  const seen = new Set();
  const check = async name => {
    h.draw();
    await settle(); // handles are created right after a draw, never during it
    for (const el of walk(h.draw()).filter(el => el?.calls?.on_click && !["menu_item", "radio_button"].includes(el.calls.role?.[0]))) {
      const id = el.calls.id[0], key = byId(el, id + "-key") || el, where = `${name}: ${id}`;
      seen.add(id);
      assert.equal(key.calls.track_focus?.[0], h.part.directorFocus.get(id), where);
      assert.ok(key.calls.track_focus?.[0] && key.calls.tab_index && key.calls.on_key_down, where);
      assert.ok(key.calls.accessibility_label?.[0] || texts(el).join(""), where + " has no name");
      if (key !== el) assert.ok(!el.calls.track_focus, where + ": a click would take the keyboard");
    }
  };
  await check("held");
  h.part.composer.type("@");
  await settle();
  await check("mentions");
  h.part.composer.type("");
  for (const mode of ["close", "new"]) { h.part.setMode(mode, cx); await settle(); await check(mode); }
  await h.pick("rC-3");
  await check("closed");
  h.size(600);
  await check("narrow");
  for (const id of ["chat-new", "chat-go-on", "chat-copy-1-0", "chat-ticket", "chat-invite", "chat-close", "chat-send", "chat-close-confirm",
    "chat-pick-lead", "chat-start", "chat-reopen", "view-back"]) assert.ok(seen.has(id), id + " was drawn");
  const { part } = h, log = part.log;
  part.close();
  assert.ok(part.form.title.released && log.scroll.released && !part.directorFocus);
});

// ── Who waits for whom, marks, questions and polls ──
const NOW = T0 + 60 * 60000;
const names = ids => ids.map(id => ({ user: "you", lead: "Lead", "dev:auth": "Mia", "dev:docs": "Dev #2" })[id]).join(" and ");
const waiting = (on, extra = {}) => ({ state: "waiting", on, by: "dev:auth", since: NOW - 4 * 60000, n: 2, outcome: null, ...extra });
const two = { id: "dev:docs", name: "Dev #2", doing: "working" }, you = { id: "user", name: "You", doing: "user" };

test("a row says in words where a conversation stands", () => {
  const h = host(), chat = extra => ({ state: "open", people: [PEOPLE.mia, PEOPLE.two], held: null, asks: false, updated_at: NOW, ...extra });
  const words = extra => h.standing(chat(extra), names, NOW).words;
  assert.equal(words({ status: waiting([two]) }), "Waiting for Dev #2 · 4 min");
  assert.equal(words({ status: waiting([you]) }), "Asks you · 4 min");
  assert.equal(words({ status: waiting([you, two]) }), "Asks you and Dev #2 · 4 min");
  assert.equal(words({ status: waiting("anyone") }), "Waiting for anyone who knows · 4 min");
  assert.equal(words({ status: waiting([{ ...two, doing: "stopped" }]) }), "No answer: Dev #2 stopped");
  assert.equal(words({ state: "closed", closed_by: "lead", status: { state: "settled", outcome: "One line for\neach tool." } }), "Settled: One line for each tool.");
  assert.equal(words({ state: "closed", closed_by: "lead" }), "Closed by Lead", "written before the outcome was known");
  assert.equal(words({ asks: true }), "Asks you · just now");
  assert.equal(words({}), "Mia and Dev #2 are talking");
  assert.equal(words({ updated_at: NOW - 3600000 }), "Nobody waits for an answer", "a silent conversation is not a lively one");
  assert.deepEqual([30, 240, 7200, 4 * 86400].map(s => h.waited(NOW - s * 1000, NOW)), ["just now", "4 min", "2 h", "since Dec 4"]);
});

test("what waits comes before what moves, and before what is settled", () => {
  const h = host(), chat = (id, extra) => ({ id, state: "open", people: [], held: null, asks: false, updated_at: T0, ...extra });
  const all = [chat("C-1"), chat("C-2", { state: "closed" }), chat("C-3", { status: waiting([two]) }), chat("C-4", { status: waiting([you]) }), chat("C-5", { status: waiting("anyone") })];
  assert.deepEqual(h.sections(all).map(s => [s.key, ...s.items.map(c => c.id)]), [["you", "C-4"], ["waiting", "C-3", "C-5"], ["open", "C-1"], ["closed", "C-2"]]);
});

test("only the open conversation waiting for an agent refreshes its status every 30 seconds", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const h = host(talk(), { "C-1": { status: waiting([{ ...two, paused: true }]) } });
  await h.tick();
  h.chats[0].status = waiting([two]);
  now += 29999;
  await h.tick();
  assert.equal(h.ran("list").length, 1);
  now++;
  assert.ok(texts(await h.tick()).some(text => text.includes("Dev #2 is working")));
  assert.equal(h.ran("list").length, 2);
  h.chats[0].status = waiting([you]);
  now += 30000;
  await h.tick();
  now += 30000;
  await h.tick();
  assert.equal(h.ran("list").length, 3, "waiting for the user");
  h.chats[0].status = waiting([two]);
  h.rev++;
  await h.tick();
  h.part.selected = null;
  now += 30000;
  await h.tick();
  assert.equal(h.ran("list").length, 4, "nothing open");
});

test("New conversation follows agents that start while the form is open", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const h = host();
  h.agents = [];
  await h.tick();
  await h.click("chat-new");
  h.agents = AGENTS;
  now += 10000;
  assert.ok(texts(await h.tick()).includes("Mia"));
  assert.equal(h.ran("agents").length, 2);
});

test("the band says who waits for whom, on what they work, and how it ended", async () => {
  const people = [{ ...PEOPLE.mia, task: "Sign in" }, { ...PEOPLE.two, task: "Install packages" }];
  const h = host(talk(), { "C-1": { people, status: waiting([two], { since: Date.now() - 4 * 60000 }) } });
  let band = texts(byId(await h.tick(), "chat-band"));
  assert.deepEqual(band.slice(0, 5), ["Mia", "· Sign in", "waits for", "Dev #2", "· Install packages"]);
  assert.equal(band[5], "Waiting for 4 min. Dev #2 is working and reads this at its next step.");
  await h.click("chat-to-question");
  assert.equal(h.part.log.flash, 2);
  h.chats[0].status = { state: "talking", on: [], n: 3 };
  h.rev++;
  band = texts(byId(await h.tick(), "chat-band"));
  assert.deepEqual(band, ["Nobody waits for an answer.", "Mia: Sign in · Dev #2: Install packages"]);
  Object.assign(h.chats[0], { state: "closed", closed_by: "director", closed_at: Date.now(), status: { state: "settled", outcome: "Sessions last 30 minutes." } });
  h.rev++;
  band = texts(byId(await h.tick(), "chat-band"));
  assert.deepEqual(band, ["Sessions last 30 minutes.", "Settled by Director · just now"]);
});

// The cells of one row of the list: the column of its icon, then its words from top to bottom.
const rowOf = (root, id) => { const [mark, lines] = byId(root, "chat-rows-r-" + id).kids.slice(-2); return { mark, lines: lines.kids.filter(Boolean).map(texts) }; };

test("a row has its icon in a column, and one line when nobody waits and there is nothing else to say", async t => {
  t.mock.method(Date, "now", () => T0 + 10 * 86400000); // the same year: after it, the date shows its year
  const logs = Object.fromEntries(["C-1", "C-2", "C-3", "C-4", "C-5", "C-6"].map(id => [id, talk()["C-1"]])), long = "Which format do we give to the dates of the export for the accountants?";
  const h = host(logs, { "C-1": { updated_at: T0 + 3 }, "C-2": { ticket: "T-4", updated_at: T0 + 2 }, "C-3": { status: waiting([two]) }, "C-4": { title: long, ticket: "T-5" },
    "C-5": { unread: 2, held: { reason: "agents", limit: 20, ids: ["dev:auth"] } }, "C-6": { unread: 1, ticket: "T-6" } });
  h.part.selected = "C-1";
  h.part.mode = "new"; // nothing is read
  h.part.width = 1200;
  await h.tick();
  const root = await h.tick(), row = id => rowOf(root, id), time = row("C-1").lines[0][1];
  assert.equal(time, "Dec 8");
  for (const id of Object.keys(logs)) assert.deepEqual([row(id).mark.calls.size, texts(row(id).mark).length], [[16], 0], id);
  assert.deepEqual(row("C-1").lines, [["About C-1", time]], "the group already says that it moves");
  assert.deepEqual(row("C-2").lines, [["About C-2", `T-4 · ${time}`]], "its ticket stays, on the same line");
  assert.deepEqual(row("C-3").lines, [["About C-3"], ["Waiting for Dev #2 · since Dec 8"]], "how long it waits is its time, said once");
  assert.deepEqual(row("C-4").lines, [[long], [`T-5 · ${time}`]], "a long title keeps the room");
  assert.deepEqual(row("C-5").lines, [["About C-5", time], ["Paused: they wrote a lot without you", "2 new"]]);
  assert.deepEqual(row("C-6").lines, [["About C-6"], [`T-6 · ${time}`, "1 new"]]);
});

test("a conversation kept under Needs you once it is read still says where it stands", async () => {
  const h = host({ "C-1": talk()["C-1"], "C-2": talk()["C-1"] }, { "C-1": { asks: true, updated_at: T0 + 1 } });
  h.part.width = 1200;
  await h.tick();
  const root = await h.tick();
  assert.equal(h.sections(h.chats, h.part.kept)[0].key, "you");
  assert.deepEqual([rowOf(root, "C-1").lines[1], rowOf(root, "C-2").lines.length], [["Nobody waits for an answer"], 1]);
});

test("a direct question to the user takes one line in the band, a poll or one with others says more", async () => {
  const band = async (kind, on, press) => {
    const ask = { kind, to: ["user"], state: "waiting", ...(kind === "poll" ? { options: [{ text: "Grams", votes: [] }, { text: "Kilograms", votes: [] }] } : {}) };
    const h = host({ "C-1": [said(1, "mia", "Hello"), said(2, "lead", "Which unit?", { ask })] }, { "C-1": { people: [PEOPLE.user, PEOPLE.lead, PEOPLE.two], status: waiting(on, { by: "lead" }) } });
    const words = texts(byId(await h.tick(), "chat-band"));
    if (press) assert.equal((await h.click("chat-to-question"), h.part.log.flash), 2);
    return words;
  };
  assert.deepEqual(await band("question", [you], true), ["Lead", "waits for", "you", "See the question"]);
  assert.ok((await band("question", [you, two])).at(-2).endsWith("Answer below."));
  assert.ok((await band("poll", [you])).at(-2).endsWith("Choose an option below."));
});

test("a message shows its first paragraph, and the rest on a click", async () => {
  const long = "word ".repeat(120).trim(), h = host({ "C-1": [said(1, "mia", "The packages are ready.\n\nFirst detail, which is long enough to be folded away from a person who only passes by, with `a/path/to/a/file.js` and more words after it, so that it is over the limit."),
    said(2, "two", `This is the first sentence of an old message that has no start of its own. ${long}`), said(3, "mia", "Short.\n\nAnd this."), said(4, "two", "a\n".repeat(12))] });
  const { foldOf } = h, first = text => foldOf(text).start.flatMap(block => block.lines);
  assert.deepEqual(first("One.\n\n" + long), ["One."]);
  assert.equal(foldOf("Short.\n\nAnd this.").more, null, "too little to fold");
  assert.equal(foldOf("Fine as it is.").more, null);
  assert.deepEqual(first(`This is the first sentence of an old message that has no start of its own. ${long}`), ["This is the first sentence of an old message that has no start of its own."]);
  assert.ok(first(long)[0].endsWith("word…"));
  assert.equal(first("a\n".repeat(12)).length, 3);
  assert.deepEqual(first("```js\n" + "x\n".repeat(30) + "```"), ["js, 30 lines"]);
  let root = await h.tick();
  assert.ok(texts(root).includes("The packages are ready.") && !texts(root).includes("First"));
  assert.ok(byId(root, "chat-details-2") && !byId(root, "chat-details-3"));
  root = await h.click("chat-details-1");
  assert.ok(texts(root).includes("Hide details") && texts(root).includes("First") && texts(root).includes("a/path/to/a/file.js"));
  root = await h.click("chat-details-2");
  assert.equal(texts(root).filter(words => words.startsWith("This is the first sentence")).length, 1, "the start is not written twice");
});

test("names at the start of a message, and people who come in, take one quiet line", async () => {
  const people = [PEOPLE.mia, PEOPLE.two, { id: "lead" }], h = host({ "C-1": [said(1, "mia", "", { event: "opened", who: ["dev:docs"] }), said(2, "mia", "@dev-2 @lead: which name do you use?", { who: ["lead"] }), said(3, "two", "@mia this one")] }, { "C-1": { people } });
  const shown = texts(await h.tick());
  assert.ok(shown.includes("To Dev #2 and Lead") && shown.includes("which name do you use?"));
  assert.ok(shown.some(words => words.startsWith("Mia started this with Dev #2 and added Lead · ")));
  assert.ok(shown.includes("@mia"), "one name stays in the sentence");
  assert.deepEqual(h.addressed("@nobody @dev-2 x", h.handlesOf({ people })), { to: [], rest: "@nobody @dev-2 x" });
});

test("an answer quotes its message, and a click goes there", async () => {
  const h = host({ "C-1": [...Array.from({ length: 90 }, (_, i) => said(i + 1, i % 2 ? "mia" : "two", "Line " + (i + 1))), said(91, "two", "Yes", { reply_to: 3 })] });
  await h.tick();
  assert.equal(h.part.log.start, 67);
  assert.ok(texts(byId(h.draw(), "chat-quote-91")).includes("Dev #2: Line 3"));
  const root = await h.click("chat-quote-91");
  assert.ok(texts(root).includes("Line 3"), "what was folded above is there");
  assert.equal(h.part.log.flash, 3);
  assert.ok(h.part.log.rows[h.part.log.scroll.to].items.some(m => m.metadata.n === 3));
  assert.ok(texts(await h.click("chat-below")).includes("Line 90"), "and one click comes back");
});

const over = (h, n) => { byId(h.draw(), "chat-say-" + n).calls.on_hover[0](true, cx); return h.draw(); };
test("a mark takes one click, shows who, and the same one again takes it away", async () => {
  const marks = [{ id: "dev:docs", name: "Dev #2", mark: "agree", why: null, at: T0 }, { id: "lead", name: "Lead", mark: "disagree", why: "Too long.", at: T0 }];
  const h = host({ "C-1": [said(1, "mia", "Shall we?", { marks }), said(2, "user", "Mine", { marks: [marks[0]] })] });
  let root = await h.tick();
  assert.ok(!byId(root, "chat-mark-1-agree"), "the marks to put wait for the pointer");
  assert.equal(byId(root, "chat-chip-1-agree").calls.tooltip[0], "Agree: Dev #2");
  assert.ok(texts(root).includes("Lead: Too long."), "the reason is there without a click");
  root = over(h, 1);
  for (const mark of ["agree", "disagree", "done", "seen"]) assert.ok(byId(root, "chat-mark-1-" + mark), mark);
  root = await h.click("chat-mark-1-agree");
  assert.deepEqual(h.ran("react"), [["react", "C-1", "1", "agree"]]);
  assert.equal(byId(root, "chat-chip-1-agree").calls.tooltip[0], "Agree: Dev #2 and you. Click to take yours away.");
  await h.click("chat-chip-1-agree");
  assert.deepEqual(h.ran("react")[1], ["react", "C-1", "1", "agree", "--off"]);
  root = over(h, 2);
  assert.ok(!byId(root, "chat-mark-2-agree") && !byId(root, "chat-chip-2-agree").calls.on_click, "no mark on one's own message");
});

test("the options of a poll and a reason come back after Message, Escape or another message", async () => {
  const h = host({ ...talk(), "C-2": talk()["C-1"] }, { "C-1": { updated_at: T0 + 1 } });
  await h.tick();
  h.part.setKind("poll", cx);
  h.part.options.forEach((field, i) => field.type(["Offset", "Cursor"][i] || ""));
  h.part.setKind("message", cx);
  await h.pick("rC-2");
  await h.pick("rC-1");
  h.part.setKind("poll", cx);
  assert.deepEqual(h.part.options.slice(0, 2).map(field => field.value()), ["Offset", "Cursor"]);
  over(h, 2);
  await h.click("chat-mark-2-disagree");
  h.part.reason.type("Too long");
  h.part.back(cx);
  over(h, 3);
  await h.click("chat-mark-3-disagree");
  assert.equal(h.part.reason.value(), "");
  over(h, 2);
  await h.click("chat-mark-2-disagree");
  assert.equal(h.part.reason.value(), "Too long");
  await h.click("chat-why-cancel");
  await h.click("chat-mark-2-disagree");
  assert.equal(h.part.reason.value(), "", "Cancel throws it away");
});

test("disagree asks for the reason first, and what is typed there is never lost", async () => {
  const h = host({ ...talk(), "C-2": talk()["C-1"] }, { "C-1": { updated_at: T0 + 1 } });
  await h.tick();
  over(h, 2);
  let root = await h.click("chat-mark-2-disagree");
  assert.equal(State.focused, h.part.reason);
  assert.equal(h.ran("react").length, 0);
  root = await h.click("chat-why-send");
  assert.ok(texts(root).includes("Say why in one sentence."));
  h.part.reason.type("Too long");
  h.say("C-1", "two", "Something new");
  await h.tick();
  assert.equal(h.part.reason.value(), "Too long", "a new message leaves it alone");
  await h.pick("rC-2");
  assert.ok(!byId(h.draw(), "chat-why"));
  await h.pick("rC-1");
  assert.equal(h.part.reason.value(), "Too long");
  h.part.reason.type("x".repeat(201));
  root = await h.click("chat-why-send");
  assert.ok(texts(root).includes("Keep it to 200 characters or fewer."));
  h.part.reason.type("Too long");
  root = await h.click("chat-why-send");
  assert.deepEqual(h.ran("react"), [["react", "C-1", "2", "disagree", "--why=Too long"]]);
  assert.ok(!byId(root, "chat-why") && texts(root).includes("You: Too long"));
});

test("a failed read keeps the messages on screen, says so and tries again by itself", async () => {
  const h = host(talk()), now = Date.now;
  await h.tick();
  h.say("C-1", "two", "One more");
  h.fail = verb => verb === "read" && "busy";
  let said = texts(await h.tick());
  assert.ok(said.includes("Hello") && said.includes("Showing what was read last. busy") && !said.includes("This conversation cannot be read"));
  h.fail = () => null;
  await h.tick();
  assert.equal(h.ran("read").length, 2, "not at once");
  try {
    Date.now = () => now() + 10000;
    said = texts(await h.tick());
  } finally { Date.now = now; }
  assert.ok(said.includes("One more") && !said.some(text => /busy/.test(text)));
});

const question = (extra = {}) => ({ kind: "question", to: ["user"], state: "waiting", answered_by: [], answer: null, ...extra });
test("a question for the user is answered with yes, no, or words", async () => {
  const h = host({ "C-1": [said(1, "mia", "", { event: "opened" }), said(2, "mia", "Does a coupon pay for shipping?", { ask: question() })] }, { "C-1": { status: waiting([you]), people: [PEOPLE.user, PEOPLE.mia] } });
  let root = await h.tick();
  assert.ok(texts(root).includes("Question for you"));
  assert.ok(texts(byId(root, "chat-reply")).includes("Your answer to Mia: Does a coupon pay for shipping?"));
  h.part.composer.type("Only the items");
  h.part.composer.submit({ secondary: true });
  await settle();
  assert.deepEqual(h.ran("send"), [["send", "--reply-to=2", "C-1", "--", "Only the items"]]);
  await h.click("chat-yes-2");
  assert.deepEqual(h.ran("react"), [["react", "C-1", "2", "agree"]]);
  await h.click("chat-no-2");
  assert.equal(h.part.why.mark, "disagree");
  h.logs["C-1"][1] = said(2, "mia", "Does a coupon pay for shipping?", { ask: question({ state: "answered", answered_by: ["user"], answer: 3 }) });
  h.chats[0].changes++;
  h.rev++;
  root = await h.tick();
  assert.ok(texts(root).includes("Answered") && texts(root).includes("You: Only the items") && !byId(root, "chat-yes-2"));
  await h.click("chat-see-2");
  assert.equal(h.part.log.flash, 3);
});

test("a message for somebody else leaves the question of the user open", async () => {
  const chat = { status: waiting([you]), people: [PEOPLE.user, PEOPLE.mia] };
  const h = host({ "C-1": [said(1, "mia", "", { event: "opened" }), said(2, "mia", "Does a coupon pay for shipping?", { ask: question() })] }, { "C-1": chat });
  await h.tick();
  await h.part.loadAgents(cx);
  const answers = words => { h.part.composer.type(words); return Boolean(byId(h.draw(), "chat-reply")); };
  assert.equal(answers("@dev-2 what does the API say?"), false, "dev-2 is not in this conversation yet: a mention invites it");
  for (const words of ["Only the items", "@mia only the items, and @dev-2 checks", "@all only the items", "Use `@dev-2`", "As @types/node does"]) assert.equal(answers(words), true, words);
  h.part.composer.type("@dev-2 what does the API say?");
  await h.click("chat-send");
  assert.deepEqual(h.ran("send"), [["send", "C-1", "--", "@dev-2 what does the API say?"]]);
  h.part.answer(2, cx);
  h.part.composer.type("@dev-2 told me: only the items");
  await h.click("chat-send");
  assert.deepEqual(h.ran("send")[1], ["send", "--reply-to=2", "C-1", "--", "@dev-2 told me: only the items"], "the user chose to answer");
});

test("a vote takes one click, can change, and shows who chose what", async () => {
  const ask = { kind: "poll", to: ["dev:docs", "lead"], state: "waiting", answered_by: ["dev:docs"], answer: null, options: [{ text: "Grams", votes: [{ id: "dev:docs", why: "The API uses them" }] }, { text: "Kilograms", votes: [] }] };
  const h = host({ "C-1": [said(1, "mia", "Which unit?", { ask })] }, { "C-1": { people: [PEOPLE.mia, PEOPLE.two, PEOPLE.lead] } });
  let root = await h.tick();
  assert.ok(texts(root).includes("Poll for Dev #2 and Lead") && texts(root).includes("Still to vote: Lead.") && texts(root).includes("Dev #2: The API uses them"));
  root = await h.click("chat-vote-1-2");
  assert.ok(texts(byId(root, "chat-vote-1-2")).includes("You"));
  await h.click("chat-vote-1-2");
  root = await h.click("chat-vote-1-1");
  assert.deepEqual(h.ran("vote"), [["vote", "C-1", "1", "2"], ["vote", "C-1", "1", "1"]], "the same choice again asks nothing");
  assert.ok(texts(root).includes("Dev #2: The API uses them · You"));
  await h.click("chat-reason-1");
  h.part.reason.type("Same as the API");
  await h.click("chat-why-send");
  assert.deepEqual(h.ran("vote")[2], ["vote", "C-1", "1", "1", "--why=Same as the API"]);
  root = await h.click("chat-end-1");
  assert.deepEqual(h.ran("end"), [["end", "C-1", "1"]]);
  assert.ok(texts(root).includes("Most votes: Grams, 2 of 2.") && !byId(root, "chat-vote-1-1").calls.on_click);
  assert.deepEqual(h.pollOf({ options: [{ text: "a", votes: [{ id: "x" }] }, { text: "b", votes: [{ id: "y" }] }] }).best.length, 2, "a tie is a tie");
});

test("the user asks a question or starts a poll from the message field, to some or to anyone", async () => {
  const h = host(talk());
  await h.tick();
  h.part.setKind("question", cx);
  await settle();
  h.part.composer.type("Who knows the port?");
  await h.click("chat-send");
  assert.deepEqual(h.ran("ask")[0], ["ask", "--to=anyone", "C-1", "--", "Who knows the port?"]);
  assert.equal(h.part.kind, "message", "the next one is a message again");
  h.part.setKind("question", cx);
  assert.match(texts(byId(h.draw(), "chat-foot")).join(" "), /^For Anyone who knows /);
  await h.click("chat-to");
  const item = name => walk(h.draw()).find(el => el?.calls?.role?.[0] === "menu_item" && texts(el).includes(name)).calls.on_click[0]({}, cx);
  item("Mia");
  item("Lead");
  h.closeMenu(h.part, cx);
  h.part.composer.type("Is it ready?");
  await h.click("chat-send");
  assert.deepEqual(h.ran("ask")[1], ["ask", "--to=dev-1,lead", "C-1", "--", "Is it ready?"]);
  h.part.setKind("poll", cx);
  assert.match(texts(byId(h.draw(), "chat-foot")).join(" "), /^For Everyone here /);
  h.part.composer.type("Which unit?");
  h.part.options[0].type("Grams");
  let root = await h.click("chat-send");
  assert.ok(texts(root).includes("Write at least two options."));
  h.part.options[1].type("grams");
  root = await h.click("chat-send");
  assert.ok(texts(root).includes("Two options are the same."));
  h.part.options[1].type("Kilograms");
  await h.pick("rC-1");
  h.part.close(); // the draft of a poll outlives the page
  h.part = new h.ChatPart("/work/acme-shop", {});
  await h.tick();
  assert.deepEqual([h.part.kind, h.part.options[1].value(), h.part.composer.value()], ["poll", "Kilograms", "Which unit?"]);
  await h.click("chat-send");
  assert.deepEqual(h.ran("poll"), [["poll", "C-1", "--option=Grams", "--option=Kilograms", "--", "Which unit?"]]);
  assert.equal(h.part.options[0].value(), "");
});

test("one's own question can be ended, not answered, and a paused dev is said to be paused", async () => {
  const ask = { kind: "question", to: ["dev:docs"], state: "waiting" }, on = [{ id: "dev:docs", name: "Mia", doing: "stopped", paused: true }];
  const h = host({ "C-1": [said(1, "user", "Is it ready?", { ask })] });
  h.chats[0].status = { state: "waiting", on, by: "user", since: T0, n: 1, outcome: null };
  const root = await h.tick();
  assert.ok(texts(byId(root, "chat-band")).some(words => words.includes("is paused and answers when you resume the ticket.")));
  assert.ok(!byId(root, "chat-write-1"));
  Object.assign(h.part.chat.status.on[0], { doing: "idle", paused: undefined, read: true });
  assert.ok(texts(byId(h.draw(), "chat-band")).some(words => words.includes("has read it and is not working now.")));
  await h.click("chat-end-1");
  assert.deepEqual(h.ran("end"), [["end", "C-1", "1"]]);
});

test("a new mark arrives by itself, without a jump and without touching what is typed", async () => {
  const h = host(talk());
  await h.tick();
  const { log, composer } = h.part;
  composer.type("Half a thought");
  log.scroll.end = false;
  log.scroll.to = null;
  h.logs["C-1"][1] = said(2, "mia", "Hi", { marks: [{ id: "dev:docs", name: "Dev #2", mark: "seen", why: null, at: T0 }] });
  h.chats[0].changes = 1;
  h.rev++;
  const before = walk(byId(h.draw(), "chat-say-2")).filter(el => el?.calls?.h?.[0] === 24).length;
  const root = await h.tick();
  assert.equal(byId(root, "chat-chip-2-seen").calls.tooltip[0], "Seen: Dev #2");
  assert.equal(walk(byId(root, "chat-say-2")).filter(el => el?.calls?.h?.[0] === 24).length, before, "its line was already there");
  assert.equal(log.scroll.to, null);
  assert.equal(composer.value(), "Half a thought");
  assert.ok(!byId(root, "chat-below"), "a mark is not a message");
  const calls = h.calls.length;
  await h.tick();
  assert.equal(h.calls.length, calls, "nothing is read again when nothing changed");
  composer.type("");
});

test("the keyboard goes from message to message, marks, votes, unfolds and answers", async () => {
  const ask = { kind: "poll", to: ["user"], state: "waiting", answered_by: [], answer: null, options: [{ text: "Grams", votes: [] }, { text: "Kilograms", votes: [] }] };
  const h = host({ "C-1": [said(1, "mia", "Which unit?", { ask }), said(2, "two", "Start.\n\n" + "detail ".repeat(60))] });
  await h.tick();
  const key = (name, held = false) => byId(h.draw(), "chat-log-key").calls.on_key_down[0]({ key: name, modifiers: {}, is_held: held }, cx);
  key("up");
  assert.equal(h.part.log.cursor, 2, "it starts from the last one");
  key("enter");
  assert.ok(h.part.log.unfolded.has(2));
  key("x");
  await settle();
  assert.deepEqual(h.ran("react"), [["react", "C-1", "2", "done"]]);
  key("r");
  assert.equal(h.part.reply, 2);
  assert.ok(byId(h.draw(), "chat-reply-cancel"));
  key("up");
  key("2");
  await settle();
  assert.deepEqual(h.ran("vote"), [["vote", "C-1", "1", "2"]]);
});

async function twoChats() {
  const h = host({ ...talk(), "C-2": [said(1, "mia", "Hello")] });
  await h.tick();
  await h.pick("rC-1");
  return h;
}

for (const switchChat of [false, true]) test(`typing after Send keeps only the next message, switch chats: ${switchChat}`, async () => {
  const h = await twoChats(), p = h.part;
  p.composer.type("One");
  p.send(cx);
  p.composer.type("One and two");
  if (switchChat) byId(h.draw(), "chat-rows").calls.on_item_click[0]("rC-2", cx);
  await settle();
  if (switchChat) await h.pick("rC-1");
  assert.equal(p.composer.value(), " and two");
  p.send(cx);
  await settle();
  assert.deepEqual(h.ran("send").map(args => args.at(-1)), ["One", " and two"]);
});

for (const away of [false, true]) test(`a poll prepared during Send keeps its options, switch chats: ${away}`, async () => {
  const h = await twoChats(), p = h.part;
  p.composer.type("One");
  p.send(cx);
  p.setKind("poll", cx);
  p.composer.type("Which unit?");
  p.options[0].type("Grams");
  p.options[1].type("Kilograms");
  if (away) byId(h.draw(), "chat-rows").calls.on_item_click[0]("rC-2", cx);
  await settle();
  if (away) await h.pick("rC-1");
  p.send(cx);
  await settle();
  assert.deepEqual(h.ran("poll"), [["poll", "C-1", "--option=Grams", "--option=Kilograms", "--", "Which unit?"]]);
});

test("a question prepared during Send still goes to the chosen dev", async () => {
  const h = await twoChats(), p = h.part;
  p.composer.type("One");
  p.send(cx);
  p.setKind("question", cx);
  p.to = ["dev:docs"];
  p.composer.type("Which one?");
  await settle();
  p.send(cx);
  await settle();
  assert.deepEqual(h.ran("ask"), [["ask", "--to=dev-2", "C-1", "--", "Which one?"]]);
});

test("a reply chosen during Send keeps its message number", async () => {
  const h = await twoChats(), p = h.part;
  p.composer.type("One");
  p.send(cx);
  p.answer(2, cx);
  p.composer.type("Two");
  await settle();
  p.send(cx);
  await settle();
  assert.deepEqual(h.ran("send")[1], ["send", "--reply-to=2", "C-1", "--", "Two"]);
});

test("typing while opening a conversation starts its next message", async () => {
  const h = host(talk()), p = h.part;
  await h.tick();
  await p.loadAgents(cx);
  await settle();
  p.form.picked.add(p.agents.find(a => a.id !== "user").id);
  p.form.title.type("Release");
  p.form.text.type("When do we ship?");
  p.start(cx);
  p.form.text.type("When do we ship? And who tests?");
  await settle();
  assert.ok(h.ran("open")[0].includes("--text=When do we ship?"));
  assert.equal(p.composer.value(), " And who tests?");
});

test("a closing summary belongs to its conversation", async () => {
  const h = await twoChats();
  await h.click("chat-close");
  h.part.summary.type("We agreed");
  await h.pick("rC-2");
  await h.pick("rC-1");
  await h.click("chat-close");
  assert.equal(h.part.summary.value(), "We agreed");
});

test("closing one conversation leaves the next summary alone", async () => {
  const h = await twoChats(), p = h.part;
  await h.click("chat-close");
  p.summary.type("End of C-1");
  p.finish(cx);
  byId(h.draw(), "chat-rows").calls.on_item_click[0]("rC-2", cx);
  p.setMode("close", cx);
  p.summary.type("End of C-2");
  await settle();
  assert.equal(p.selected, "C-2");
  assert.equal(p.summary.value(), "End of C-2");
  assert.equal(p.mode, "close");
});

test("switching chats during close keeps the unsent message and clears the sent summary", async () => {
  const h = await twoChats(), p = h.part;
  p.composer.type("Still writing");
  await h.click("chat-close");
  p.summary.type("Agreed on the format");
  p.finish(cx);
  await h.pick("rC-2");
  assert.deepEqual(h.ran("close"), [["close", "C-1", "--summary=Agreed on the format"]]);
  await h.pick("gclosed");
  await h.pick("rC-1");
  await h.click("chat-reopen");
  assert.equal(p.composer.value(), "Still writing");
  await h.click("chat-close");
  assert.equal(p.summary.value(), "");
});

test("closing removes only the summary words that were sent", async () => {
  const h = await twoChats(), p = h.part;
  await h.click("chat-close");
  p.summary.type("Agreed");
  p.finish(cx);
  p.summary.type("Agreed on the format");
  await settle();
  await h.click("chat-reopen");
  await h.click("chat-close");
  assert.equal(p.summary.value(), " on the format");
});

test("a mark added during a read of new messages appears on the next poll", async () => {
  const h = host(talk(), { "C-1": { changes: 0 } });
  await h.tick();
  h.say("C-1", "mia", "new");
  const exec = h.exec, marks = [{ id: "dev:docs", mark: "agree" }];
  h.exec = (cmd, args) => {
    if (args.includes("read")) {
      h.exec = exec;
      h.logs["C-1"][1] = said(2, "mia", "Hi", { marks });
      h.chats[0].changes++;
      h.rev++;
    }
    return exec(cmd, args);
  };
  await h.tick();
  await h.tick();
  assert.deepEqual(h.part.log.items[1].metadata.marks, marks);
});

test("a mention takes priority over a question for a dev without replying to it", () => {
  const status = { state: "waiting", on: [{ id: "dev:docs", doing: "working" }], n: 2, since: T0 };
  const h = host(talk(), { "C-1": { asks: true, status } });
  assert.equal(h.sections(h.chats)[0].key, "you");
  assert.equal(h.part.replyTo(h.chats[0]), null);
});

// What scrolls, the handle of its view, and the controls that Tab reaches, in order: each one is in its own child of what scrolls, or shares it with the one before.
const follows = (area, scroll, ids) => {
  const found = ids.map(id => area.kids.findIndex(row => byId(row, id))), went = [];
  scroll.scroll_to_item = i => went.push(i);
  assert.ok(found.every((row, i) => row >= (found[i - 1] ?? 0)), `${ids}: ${found}`);
  for (const row of found) area.kids[row].calls.on_key_up[0]({ key: "tab" }, cx);
  assert.deepEqual(went, found);
  return new Set(found).size;
};

test("Tab brings each control of a new conversation into view: its row is a direct child of what scrolls", async () => {
  const h = host(talk());
  await h.tick();
  const ids = ["chat-new-title", "chat-pick-lead", "chat-pick-dev:auth", "chat-pick-dev:docs", "chat-new-ticket", "chat-new-text", "chat-start"];
  assert.equal(follows(byId(await h.click("chat-new"), "chat-new-scroll"), h.part.formScroll, ids), ids.length);
});
