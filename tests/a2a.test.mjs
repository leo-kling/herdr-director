// The A2A page and the conversation of a ticket, against a fake director-a2a that follows CONTRACT.md, "A2A".
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { palette } from "../mods/director/director.js";
import { directorHost } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

function element(...args) {
  const node = { calls: typeof args[0] === "string" ? { id: [args[0]] } : {}, kids: args.filter(arg => arg?.kids) };
  const proxy = strict(node, { get(_, key) {
    if (key in node || typeof key === "symbol" || key === "then") return node[key];
    return (...values) => {
      if (key === "child") node.kids.push(values[0]);
      else if (key === "children") node.kids.push(...values[0]);
      else node.calls[key] = values;
      return proxy;
    };
  } });
  return proxy;
}
const walk = node => node?.kids ? [node, ...node.kids.flatMap(walk)] : [node];
const texts = node => walk(node).filter(item => typeof item === "string");
const said = node => texts(node).join("\n");
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);
class State {
  constructor({ value, placeholder }) { this.text = value ?? ""; this.placeholder = placeholder; this.on_ = {}; }
  static new(options) { return new State(options); }
  value() { return this.text; }
  set_value(text) { this.text = text; }
  set_masked(on) { this.masked = on; }
  set_auto_grow() {}
  type(text) { this.text = text; this.on_.change?.(null, cx); }
  on(name, run) { this.on_[name] = run; }
  focus() {} blur() {} release() { this.released = true; }
}
let jobs = [], timers = [];
const cx = { notify() { cx.drawn = (cx.drawn ?? 0) + 1; }, focus_handle: () => ({ focus() {}, release() {} }), stop_propagation() {}, sleep: async () => {}, open_url(url) { cx.opened = url; },
  timer: { after(ms, run) { timers.push(run); } }, spawn(run) { jobs.push(Promise.resolve().then(() => run(cx))); } };
const settle = async () => { while (jobs.length) { const now = jobs; jobs = []; await Promise.all(now); } };

const ROOT = "/work/acme-shop", PRIVATE = "/app/data/director/drafts/connection.x", TOKEN = "stand-in-token";
const bot = (id, more = {}) => ({ id, provider: "discord", name: id, enabled: true, token_env: "DISCORD_BOT_TOKEN", token_in: "env_file", channels: [{ id: "100001", name: "general" }], listen: "mentions", people: "listed",
  allowed: [{ id: "200001", name: "Sam" }], rights: { react: true, reply: "ask", post: false, work: [] }, limits: { tickets_hour: 10, replies_hour: 20 }, every: 10, state: "ok", checked_at: new Date().toISOString(), detail: null, error: null,
  token: "saved", waiting: 0, drafts: 0, today: { tickets: 0, replies: 0 }, held: 0, looked_at: new Date().toISOString(), ...more });
const message = (id, text, more = {}) => ({ id, author: { id: "200001", name: "Sam", bot: false }, text, at: "2026-01-05T10:00:00Z", url: "https://discord.com/channels/1/2/3", files: [], ...more });
const talk = more => ({ connection: "team", provider: "discord", channel: "100001", channel_name: "general", thread: "1", may: "answer", messages: [message("m1", "Is the shop open?")], draft: null, sent: [], state: "new", revision: 1, ...more });
const drafted = (text, more = {}) => talk({ state: "draft", draft: { text, at: "2026-01-05T10:05:00Z" }, revision: 2, ...more });

function host({ connections = [], items = {}, env = { path: ROOT + "/.env", state: "ready", names: [] } } = {}) {
  const h = { file: connections.length || Object.keys(items).length ? { version: 1, root: ROOT, revision: 1, connections, items, cursors: {}, counts: {} } : null, env, log: [], calls: [], given: [], files: {}, fail: () => null,
    channels: [{ id: "100001", name: "general" }, { id: "100002", name: "support" }], people: [{ id: "200001", name: "Sam", bot: false }, { id: "200002", name: "Ada's agent", bot: true }] };
  const find = id => h.file.connections.find(entry => entry.id === id);
  h.exec = async (command, argv) => {
    if (command === "python3") { h.files[PRIVATE] = ""; return { code: 0, stdout: PRIVATE }; }
    if (command === "rm") { delete h.files[argv[1]]; return { code: 0 }; }
    assert.deepEqual(argv.slice(0, 5), ["HERDR_APP_HOME=/app", "python3", "/app/mods/director/bin/director-a2a", "--root", ROOT]);
    assert.ok(!argv.join(" ").includes(TOKEN), "a token never shows in the arguments");
    const [verb, ...rest] = argv.slice(5), args = rest.filter(arg => arg !== "--json"), id = args[0];
    h.calls.push([verb, ...args]);
    for (const flag of ["--secrets-file", "--file"]) if (args.includes(flag)) h.given.push(h.files[args[args.indexOf(flag) + 1]]);
    const failure = h.fail(verb, args);
    if (failure) return { code: failure[1] ?? 1, stdout: "", stderr: `director-a2a: ${failure[0]}\n` };
    const value = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3), out = answer => ({ code: 0, stdout: JSON.stringify(answer) });
    if (verb === "providers") return out([{ provider: "discord", label: "Discord", hint: "", icon: "discord", url: "https://leok.dev/director/docs/a2a/#discord", fields: [{ key: "token", kind: "secret" }], rights: [{ name: "Read Message History", why: "" }] }]);
    if (verb === "env") return out(h.env);
    if (verb === "list") return out({ revision: h.file.revision, connections: h.file.connections });
    if (verb === "log") return out({ entries: h.log });
    if (verb === "channels") return out({ channels: h.channels });
    if (verb === "people") return out({ people: h.people });
    if (verb === "check") return out({ ...find(id), problems: h.problems ?? [] });
    if (value("if-revision") && ["set"].includes(verb) && Number(value("if-revision")) !== h.file.revision) return { code: 4, stderr: "director-a2a: It changed since.\n" };
    h.file = structuredClone(h.file ?? { version: 1, root: ROOT, revision: 0, connections: [], items: {}, cursors: {}, counts: {} });
    h.file.revision++;
    if (verb === "add") { const made = bot("new", { provider: id, name: value("name"), channels: [], allowed: [], state: "unchecked", ...JSON.parse(value("config")) }); h.file.connections.push(made); return out(made); }
    if (verb === "rm") h.file.connections = h.file.connections.filter(entry => entry.id !== id);
    if (verb === "on" || verb === "off") find(id).enabled = verb === "on";
    if (verb === "set") Object.assign(find(id), JSON.parse(value("config") ?? "{}"), value("name") && { name: value("name") });
    if (verb === "send") Object.assign(h.file.items[id], { state: "sent", draft: null, sent: [{ id: "s1", text: h.given.at(-1) ?? h.file.items[id].draft.text, at: "2026-01-05T10:06:00Z" }] });
    if (verb === "discard") Object.assign(h.file.items[id], { state: "new", draft: null });
    return out({});
  };
  Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State, TextareaState: State }, exec: (...args) => h.exec(...args),
    readTextFile: async path => { assert.equal(path, h.a2aPath(ROOT)); h.reads = (h.reads ?? 0) + 1; return h.file && JSON.stringify(h.file); },
    writeTextFile: async (path, text, expected) => { assert.equal(h.files[path], expected); h.files[path] = text; } }));
  h.t = { ...palette("dark"), ...h.directorTheme() };
  h.owner = { keys: { focus() { h.focused = (h.focused ?? 0) + 1; } } };
  h.part = new h.A2aPart(ROOT, h.owner, { openTicket: id => { h.opened = id; } });
  h.poll = async () => { h.part.lastAt = null; h.part.poll(cx); await settle(); return h.draw(); };
  h.draw = () => h.part.render(h.t, cx);
  h.click = (id, screen = h.draw()) => { const el = byId(screen, id); assert.ok(el?.calls.on_click, id); el.calls.on_click[0]({}, cx); };
  h.press = async id => { h.click(id); await settle(); return h.draw(); };
  h.field = key => h.part.directorInputs.get("a2a-" + key);
  h.verbs = () => h.calls.map(call => call[0]);
  return h;
}

test("nothing connected: three services, the guide, and no command", async () => {
  const h = host();
  let screen = await h.poll();
  for (const name of ["Discord", "Slack", "Telegram"]) assert.ok(texts(screen).includes(name), name);
  assert.match(said(screen), /Until then, nobody can reach your project/);
  h.click("a2a-guide");
  assert.equal(cx.opened, "https://leok.dev/director/docs/a2a/");
  await h.poll();
  assert.deepEqual(h.calls, []);
  h.part.close();
});

test("an unchanged state reads one file and runs nothing, also while the bots look for messages", async () => {
  const h = host({ connections: [bot("team")] });
  await h.poll();
  assert.deepEqual(h.verbs().sort(), ["list", "log"]);
  h.calls.length = 0;
  await h.poll();
  h.file = { ...h.file, revision: 9, cursors: { team: { 100001: "7" } } };
  await h.poll();
  assert.deepEqual(h.calls, [], "a place in a channel is not news");
  h.file = { ...h.file, items: { "T-4": talk() } };
  assert.match(said(await h.poll()), /Waiting for your lead/);
  assert.deepEqual(h.verbs().sort(), ["list", "log"]);
});

test("a new bot: the token goes through a private file, then its channels are asked for", async () => {
  const h = host();
  await h.poll();
  let screen = await h.press("a2a-add-discord");
  assert.match(said(screen), /In \/work\/acme-shop\/\.env, at the root of the project/);
  assert.match(said(screen), /The bot needs: Read Message History/);
  assert.equal(h.field("env").value(), "DISCORD_BOT_TOKEN");
  assert.equal(h.field("token").masked, true);
  assert.match(said(await h.press("a2a-save")), /Paste the token of the bot/);
  assert.ok(!h.verbs().includes("add"));
  h.field("token").type(TOKEN);
  assert.equal(h.part.busy, true, "a project switch waits");
  assert.ok(!JSON.stringify(h.part.texts).includes(TOKEN), "a token is never kept as unsaved text");
  screen = await h.press("a2a-save");
  const add = h.calls.find(([verb]) => verb === "add");
  assert.deepEqual(add.slice(1, 4), ["discord", "--name=Discord", '--config={"token_in":"env_file","token_env":"DISCORD_BOT_TOKEN"}']);
  assert.deepEqual(JSON.parse(h.given[0]), { token: TOKEN });
  assert.deepEqual(h.files, {}, "the private file is gone");
  assert.ok(h.verbs().includes("check") && h.verbs().includes("channels"));
  assert.match(said(screen), /Choose a channel to start/);
  assert.match(said(screen), /#support/);
  screen = await h.press("a2a-found-100002");
  assert.deepEqual(h.file.connections[0].channels, [{ id: "100002", name: "support" }]);
  assert.match(said(screen), /Choose who may write to your lead/);
  assert.deepEqual(h.file.connections[0].allowed, []);
});

test("a .env that Git does not ignore: a question, and nothing is saved without its box", async () => {
  const h = host({ env: { path: ROOT + "/.env", state: "not_ignored", names: [] } });
  await h.poll();
  assert.match(said(await h.press("a2a-add-slack")), /Git does not ignore \.env here[\s\S]*\.git\/info\/exclude/);
  h.field("token").type(TOKEN);
  assert.match(said(await h.press("a2a-save")), /Git could publish this file/);
  assert.ok(!h.verbs().includes("add"));
  h.part.form.ignore = true;
  await h.press("a2a-save");
  assert.ok(h.calls.find(([verb]) => verb === "add").includes("--ignore-env"));
});

test("a .env that Git follows is refused, and a name that is there is used as it is", async () => {
  const h = host({ env: { path: ROOT + "/.env", state: "tracked", names: [] } });
  await h.poll();
  await h.press("a2a-add-discord");
  h.field("token").type(TOKEN);
  assert.match(said(await h.press("a2a-save")), /Git already follows this file/);
  assert.ok(!h.verbs().includes("add"));
  h.part.form.place = "private";
  await h.press("a2a-save");
  assert.ok(h.calls.find(([verb]) => verb === "add").includes('--config={"token_in":"private"}'));

  const other = host({ env: { path: ROOT + "/.env", state: "ready", names: ["DISCORD_BOT_TOKEN"] } });
  await other.poll();
  assert.match(said(await other.press("a2a-add-discord")), /DISCORD_BOT_TOKEN is already in this file/);
  await other.press("a2a-save");
  const add = other.calls.find(([verb]) => verb === "add");
  assert.ok(add && !add.includes("--replace") && !add.includes("--secrets-file"));
});

test("what the command refuses shows where it was asked, and the words stay", async () => {
  const h = host();
  await h.poll();
  await h.press("a2a-add-telegram");
  h.field("token").type(TOKEN);
  h.fail = verb => verb === "add" && ["Telegram refused this token.", 1];
  assert.match(said(await h.press("a2a-save")), /Telegram refused this token/);
  assert.equal(h.field("token").value(), TOKEN);
  assert.deepEqual(h.files, {});
  // The command is the first to know that .env is not ignored.
  h.fail = (verb, args) => verb === "add" && !args.includes("--ignore-env") && [".env is not ignored: pass --ignore-env.", 4];
  assert.match(said(await h.press("a2a-save")), /Git does not ignore \.env here/);
  // Esc asks once before it drops what was typed.
  h.part.escape(cx);
  assert.match(said(h.draw()), /Press Esc again/);
  h.part.escape(cx);
  assert.equal(h.part.view, "list");
  assert.equal(h.part.busy, false);
});

test("a connection says what it may do in plain words, and a choice applies at once", async () => {
  const h = host({ connections: [bot("team", { allowed: [{ id: "200001", name: "Sam" }, { id: "200002", name: "Ada" }] })] });
  await h.poll();
  let screen = await h.press("a2a-connection-team");
  assert.match(said(screen), /Only a message that mentions the bot becomes a ticket for your lead, from Sam and Ada/);
  assert.match(said(screen), /It goes out when you press Send/);
  assert.match(said(screen), /Nobody can ask for changes to the project/);
  h.part.mayWork(cx, "200002", true);
  h.part.right(cx, "reply", "on"); // before the first one is saved
  await settle();
  screen = h.draw();
  assert.deepEqual(h.file.connections[0].rights, { react: true, reply: "on", post: false, work: ["200002"] });
  assert.match(said(screen), /Ada can ask for changes to the project\. The others only get answers/);
  // Who leaves the list also leaves the rights.
  h.part.drop(cx, "allowed", "200002");
  await settle();
  assert.deepEqual(h.file.connections[0].rights.work, []);
});

test("a choice made elsewhere meanwhile is kept", async () => {
  const h = host({ connections: [bot("team")] });
  await h.poll();
  await h.press("a2a-connection-team");
  let first = true;
  h.fail = verb => {
    if (verb !== "set" || !first) return null;
    first = false;
    h.file = structuredClone(h.file);
    h.file.revision++;
    h.file.connections[0].rights.post = true;
    return ["It changed since.", 4];
  };
  h.part.right(cx, "reply", "off");
  await settle();
  assert.deepEqual(h.file.connections[0].rights, { react: true, reply: "off", post: true, work: [] });
  // What cannot be saved goes back to what it was, with the reason.
  h.fail = verb => verb === "set" && ["The disk is full.", 1];
  h.part.right(cx, "reply", "on");
  await settle();
  assert.equal(h.part.entry().rights.reply, "off");
  assert.match(said(h.draw()), /The disk is full/);
});

test("the state of a connection says what stands in the way, limits included", async () => {
  const h = host({ connections: [bot("a", { token: "missing" }), bot("b", { state: "failed", error: "Discord refused this token." }), bot("c", { held: 3, limits: { tickets_hour: 1, replies_hour: 20 } }), bot("d", { enabled: false }), bot("e", { people: "anyone", allowed: [] })] });
  const words = said(await h.poll());
  for (const sentence of [/Needs its token, DISCORD_BOT_TOKEN/, /Discord refused this token/, /1 ticket this hour, your limit\. 3 messages wait for the next hour/, /Off\. Nothing is read or sent/, /Anyone in the channel · You send each reply · Answers only/]) assert.match(words, sentence);
  h.part.flip(cx, "a", false);
  await settle();
  assert.equal(h.file.connections[0].enabled, false);
});

test("limits: a number out of its range is not saved", async () => {
  const h = host({ connections: [bot("team")] });
  await h.poll();
  await h.press("a2a-connection-team");
  h.field("every").type("2");
  h.field("every").on_.blur?.(null, cx);
  await settle();
  assert.match(said(h.draw()), /Use a number from 5 to 300/);
  assert.equal(h.file.connections[0].every, 10);
  h.field("every").type("60");
  h.field("every").on_.blur?.(null, cx);
  await settle();
  assert.equal(h.file.connections[0].every, 60);
});

test("a person who is not in the first answer: a search, then an ID", async () => {
  const h = host({ connections: [bot("team")] });
  await h.poll();
  await h.press("a2a-connection-team");
  await h.press("a2a-pick-people");
  h.people = [{ id: "200003", name: "Noor" }];
  timers = [];
  h.field("pick").type("noo");
  timers.at(-1)(cx);
  await settle();
  assert.deepEqual(h.calls.at(-1), ["people", "team", "--query=noo"]);
  await h.press("a2a-found-200003");
  h.field("pick").type("200009");
  await h.press("a2a-found-200009");
  assert.deepEqual(h.file.connections[0].allowed.map(person => person.id), ["200001", "200003", "200009"]);
});

test("a draft: Send sends what is on screen, Edit sends the words of the user, Discard asks first", async () => {
  const h = host({ connections: [bot("team")], items: { "T-4": drafted("Yes, until 18:00."), "T-5": drafted("We ship to Spain.") } });
  let screen = await h.poll();
  assert.match(said(screen), /Replies for you to send/);
  h.click("a2a-ticket-T-4", screen);
  assert.equal(h.opened, "T-4");
  await h.press("a2a-T-4-send");
  assert.deepEqual(h.calls.find(([verb]) => verb === "send"), ["send", "T-4", "--if-revision=2", "--file", PRIVATE]);
  assert.equal(h.given.at(-1), "Yes, until 18:00.");
  assert.doesNotMatch(said(h.draw()), /Yes, until 18:00/, "what is sent leaves the page at once");
  await h.poll();
  await h.press("a2a-T-5-edit");
  h.part.directorInputs.get("a2a-reply-T-5").type("We ship to Spain and Italy.");
  assert.equal(h.part.busy, true);
  assert.deepEqual(h.part.texts, [[ROOT + "\nT-5", "We ship to Spain and Italy."]]);
  await h.press("a2a-T-5-send");
  assert.equal(h.given.at(-1), "We ship to Spain and Italy.");
  assert.equal(h.part.busy, false);

  h.file.items["T-6"] = drafted("Maybe.");
  await h.poll();
  await h.press("a2a-T-6-discard");
  assert.ok(!h.verbs().includes("discard"));
  await h.press("a2a-T-6-drop");
  assert.deepEqual(h.calls.find(([verb]) => verb === "discard"), ["discard", "T-6"]);
});

test("a draft that the lead changed meanwhile is never sent unread", async () => {
  const h = host({ connections: [bot("team")], items: { "T-4": drafted("Yes.") } });
  await h.poll();
  h.fail = verb => verb === "send" && ["It changed since.", 4];
  h.file = structuredClone(h.file);
  Object.assign(h.file.items["T-4"], { draft: { text: "No.", at: "2026-01-05T10:07:00Z" }, revision: 3 });
  assert.match(said(await h.press("a2a-T-4-send")), /Your lead changed this conversation meanwhile/);
  // The same while the user edits: their words stay, Send waits.
  h.fail = () => null;
  await h.poll();
  await h.press("a2a-T-4-edit");
  Object.assign(h.file.items["T-4"], { draft: { text: "Never.", at: "2026-01-05T10:08:00Z" }, revision: 4 });
  const screen = await h.poll();
  assert.match(said(screen), /Cancel your edit to read it again/);
  assert.equal(byId(screen, "a2a-T-4-send").calls.on_click, undefined);
});

test("a Send that fails keeps the words of the user, and one that may have left asks to look first", async () => {
  const h = host({ connections: [bot("team")], items: { "T-4": drafted("Yes.") } });
  await h.poll();
  await h.press("a2a-T-4-edit");
  h.part.directorInputs.get("a2a-reply-T-4").type("Yes, of course.");
  h.fail = verb => {
    if (verb !== "send") return null;
    h.file = structuredClone(h.file);
    Object.assign(h.file.items["T-4"], { revision: 3, sending: { id: "x", at: 0, unknown: true } });
    h.file.items["T-4"].draft.at = "2026-01-05T10:09:00Z";
    return ["Acme: Discord took too long. It may have left: look at the conversation first.", 5];
  };
  await h.press("a2a-T-4-send");
  h.fail = () => null;
  const words = said(await h.poll());
  assert.match(words, /It may have left/);
  assert.match(words, /send it again only if it is not there/);
  assert.equal(h.part.directorInputs.get("a2a-reply-T-4").value(), "Yes, of course.");
  await h.press("a2a-T-4-send");
  assert.deepEqual(h.calls.findLast(([verb]) => verb === "send").slice(0, 4), ["send", "T-4", "--if-revision=3", "--again"]);
  assert.equal(h.given.at(-1), "Yes, of course.");
});

test("a long reply that left in part: what remains is the draft", async () => {
  const h = host({ connections: [bot("team")], items: { "T-4": drafted("Yes.") } });
  await h.poll();
  await h.press("a2a-T-4-edit");
  h.part.directorInputs.get("a2a-reply-T-4").type("First half.\n\nSecond half.");
  h.fail = verb => {
    if (verb !== "send") return null;
    h.file = structuredClone(h.file);
    Object.assign(h.file.items["T-4"], { revision: 3, draft: { text: "Second half.", at: "2026-01-05T10:09:00Z" }, sent: [{ id: "s", text: "First half.", at: "2026-01-05T10:09:00Z" }] });
    return ["1 of 2 parts left. The rest is a draft: send only that.", 5];
  };
  await h.press("a2a-T-4-send");
  h.fail = () => null;
  const words = said(await h.poll());
  assert.match(words, /1 of 2 parts left/);
  assert.match(words, /Second half\./);
  await h.press("a2a-T-4-send");
  assert.equal(h.given.at(-1), "Second half.");
});

test("a long reply says in how many messages it goes out, and one that is too long does not", async () => {
  const h = host({ connections: [bot("team")], items: { "T-4": drafted("a".repeat(4100)) } });
  assert.match(said(await h.poll()), /Goes out as 3 messages/);
  h.file.items["T-4"] = drafted("a".repeat(8100), { revision: 3 });
  const screen = await h.poll();
  assert.match(said(screen), /Too long for Discord: 4 messages at most/);
  assert.equal(byId(screen, "a2a-T-4-send").calls.on_click, undefined);
});

test("text from outside stays text: no control character, no link, no Markdown", async () => {
  const text = "[click](https://evil.example)\u001b[31m \u202Eabc\n**run** `rm -rf`";
  const h = host({ connections: [bot("team")], items: { "T-4": talk({ messages: [message("m1", text, { author: { id: "9", name: "Sam\n\u202EAdmin", bot: true }, files: ["notes.txt"], url: "javascript:alert(1)" })] }) } });
  await h.poll();
  const view = { directorInputs: new Map(), current: {} }, item = (await h.readA2a(ROOT)).items.get("T-4"), from = h.a2aOf({ a2a: { provider: "discord", connection: "team", channel: "general", author: "Sam", url: "javascript:alert(1)", may: "answer", state: "new" } });
  assert.equal(from.url, null);
  const drawn = h.ticketTalk(h.t, view, "T-4", from, item, { root: ROOT }, { read: true, main: true }), words = said(drawn);
  assert.doesNotMatch(words, /[\u001b\u202e]/);
  assert.match(words, /\[click\]\(https:\/\/evil\.example\)/);
  assert.match(words, /\*\*run\*\* `rm -rf`/);
  assert.match(words, /notes\.txt · not downloaded/);
  assert.ok(!walk(drawn).some(el => el?.calls?.on_click), "nothing to press");
  assert.match(words, /Your lead may only answer Sam, not change the project/);
});

test("the conversation of a ticket: both sides in order, the last ones first, and what to say without it", () => {
  const h = host(), messages = Array.from({ length: 12 }, (_, i) => message("m" + i, "Question " + i, { at: `2026-01-05T10:${10 + i}:00Z` }));
  const from = h.a2aOf({ a2a: { provider: "slack", connection: "team", channel: "help", author: "Sam", url: "https://acme-shop.slack.com/archives/1", may: "work", state: "sent" } }), view = { current: {} };
  const item = { provider: "slack", messages: messages.map(m => ({ ...m, name: "Sam" })), sent: [{ id: "s", text: "The answer", at: "2026-01-05T10:15:30Z" }], draft: null, state: "sent" };
  const draw = (item, read = true) => h.ticketTalk(h.t, view, "T-4", from, item, { root: ROOT }, { read, main: true });
  const words = texts(draw(item));
  assert.ok(words.includes("Show 3 earlier"));
  assert.ok(words.indexOf("Question 5") < words.indexOf("The answer") && words.indexOf("The answer") < words.indexOf("Question 6"));
  assert.ok(words.includes("Somebody here may ask for changes to the project. You chose who on the A2A page."));
  assert.match(said(draw(null)), /The messages stay on the computer that received them/);
  assert.match(said(draw(null, false)), /Loading the messages/);
});

test("the field of a ticket: nothing is drawn from a broken one", () => {
  const h = host(), good = { provider: "telegram", connection: "t", channel: "Shop", author: "Sam", url: "https://t.me/c/1/2", may: "answer", state: "draft" };
  assert.equal(h.a2aOf({ a2a: good }).channel, "Shop");
  for (const bad of [null, "x", { ...good, provider: "irc" }, { ...good, state: "odd" }]) assert.equal(h.a2aOf({ a2a: bad }), null);
  assert.equal(h.a2aOf({ a2a: { ...good, may: "anything" } }).work, false);
  assert.equal(h.draftsOf([{ status: "todo", a2a: good }, { status: "done", a2a: good }, { status: "todo", a2a: { ...good, state: "new" } }]), 1);
});

test("every screen draws at every width, light and dark", async () => {
  const h = host({ connections: [bot("team"), bot("ops", { provider: "slack", channels: [] })], items: { "T-4": drafted("Yes."), "T-5": talk() } });
  h.log = [{ at: "2026-01-05T10:00:00Z", connection: "team", what: "received", who: "Sam", channel: "general", ticket: "T-4", why: "" }, { at: "2026-01-05T10:00:00Z", connection: "team", what: "odd", who: "", channel: "", ticket: null, why: "Not on the list" }];
  await h.poll();
  for (const theme of ["dark", "light"]) for (const width of [1400, 700, 380]) {
    h.t = { ...palette(theme), ...h.directorTheme() };
    h.part.width = width;
    h.part.show("list", cx);
    h.draw();
    h.click("a2a-add");
    h.draw();
    h.part.openOne("ops", cx);
    h.draw();
    await h.press("a2a-pick-channels");
    h.part.startForm("slack", cx, h.part.entry("ops"));
    await settle();
    h.draw();
    h.part.startForm("telegram", cx);
    await settle();
    h.draw();
  }
  h.part.close();
});

test("the page with the real command and a stand-in Discord", async () => {
  const repo = fileURLToPath(new URL("..", import.meta.url)), box = mkdtempSync(join(tmpdir(), "a2a-page-")), home = join(box, "home"), root = join(box, "acme-shop");
  mkdirSync(join(home, "mods"), { recursive: true });
  mkdirSync(join(home, "data/director"), { recursive: true });
  mkdirSync(root);
  symlinkSync(join(repo, "mods/director"), join(home, "mods/director"));
  execFileSync("git", ["init", "-q", root]);
  // The command only takes these words from Herdr's own window. Here the test says who speaks, as tests/test_a2a.py does.
  const asUser = join(box, "as-user.py"), command = join(home, "mods/director/bin/director-a2a");
  writeFileSync(asUser, `import runpy, sys\napi = runpy.run_path(${JSON.stringify(command)})\napi["main"].__globals__["who"] = lambda store: "user"\nsys.exit(api["main"](sys.argv[1:]))\n`);
  const service = spawn("python3", ["-u", join(repo, "scripts/ui-sandbox-lib/fake-a2a")], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    const port = await new Promise((resolve, reject) => { service.stdout.on("data", data => { const at = /port (\d+)/.exec(data); if (at) resolve(at[1]); }); service.on("exit", reject); });
    const env = { PATH: process.env.PATH, HOME: box, DIRECTOR_SECRETS: "file", DIRECTOR_A2A_DISCORD_URL: `http://127.0.0.1:${port}/discord` };
    const h = {};
    Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State, TextareaState: State }, appHome: () => home,
      exec: async (program, args) => { const r = spawnSync(program, args.map(arg => arg === command ? asUser : arg), { env, encoding: "utf8" }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; },
      readTextFile: async path => existsSync(path) ? readFileSync(path, "utf8") : null, writeTextFile: async (path, text) => writeFileSync(path, text) }));
    const part = h.part = new h.A2aPart(root, { keys: { focus() {} } }, {}), t = { ...palette("dark"), ...h.directorTheme() }, draw = () => part.render(t, cx);
    const press = async id => { const el = byId(draw(), id); assert.ok(el?.calls.on_click, id + "\n" + said(draw())); el.calls.on_click[0]({}, cx); await settle(); return said(draw()); };
    part.poll(cx);
    await settle();
    assert.match(await press("a2a-add-discord"), /Git does not ignore \.env here/);
    part.directorInputs.get("a2a-token").type("fake-discord-token");
    part.form.ignore = true;
    assert.match(await press("a2a-save"), /#support/);
    assert.match(readFileSync(join(root, ".env"), "utf8"), /^DISCORD_BOT_TOKEN=/m);
    assert.match(readFileSync(join(root, ".git/info/exclude"), "utf8"), /^\/\.env$/m);
    await press("a2a-found-300000000000000002");
    await press("a2a-pick-done");
    await press("a2a-pick-people");
    timers = [];
    part.directorInputs.get("a2a-pick").type("ada");
    timers.at(-1)(cx);
    await settle();
    await press("a2a-found-100000000000000001");
    part.mayWork(cx, "100000000000000001", true);
    await settle();
    const words = said(draw());
    assert.match(words, /Reads #support\. Only a message that mentions the bot becomes a ticket for your lead, from Ada/);
    assert.match(words, /Ada can ask for changes to the project/);
    assert.match(words, /Works/);
    assert.ok(!readFileSync(h.a2aPath(root), "utf8").includes("fake-discord-token"));
    assert.equal(part.problems.size, 0);
    part.close();
  } finally { service.kill(); rmSync(box, { recursive: true, force: true }); }
});
