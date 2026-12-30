// Settings → Connections against a fake director-connect that follows CONTRACT.md, "Connections".
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { palette } from "../mods/director/director.js";
import { directorHost } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

function element(...args) {
  const node = { calls: typeof args[0] === "string" ? { id: [args[0]] } : {}, kids: args.filter(arg => arg?.kids) }; // Switch.new(id)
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
const texts = node => walk(node).filter(item => typeof item === "string").map(String);
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);
class State {
  constructor({ value, placeholder }) { this.text = value; this.placeholder = placeholder; this.on_ = {}; }
  static new(options) { return new State(options); }
  value() { return this.text; }
  set_value(text) { this.text = text; }
  set_masked(on) { this.masked = on; }
  type(text) { this.text = text; this.on_.change?.(null, cx); }
  on(name, run) { this.on_[name] = run; }
  focus() {} blur() {} release() { this.released = true; }
}
let jobs = [];
const cx = { notify() {}, focus_handle: () => ({ focus() {}, release() {} }), stop_propagation() {}, sleep: async () => {}, open_url(url) { cx.opened = url; },
  spawn(run) { jobs.push(Promise.resolve().then(() => run(cx))); } };
const settle = async () => { while (jobs.length) { const now = jobs; jobs = []; await Promise.all(now); } };

const field = (key, label, kind = "text", more = {}) => ({ key, label, kind, required: false, default: null, options: [], help: "", placeholder: "", when: null, ...more });
const http = { transport: "http" }, stdio = { transport: "stdio" };
const providers = [
  { provider: "postgres", label: "Postgres", hint: "Reads a database.", icon: "postgres", url: "https://example.com/help", fields: [
    field("host", "Host", "text", { required: true }), field("port", "Port", "number", { required: true, default: 5432 }), field("password", "Password", "secret"),
    field("ssl", "Encryption", "select", { required: true, default: "require", options: [{ value: "require", label: "Encrypted" }, { value: "off", label: "Off" }] }),
    field("writes", "Allow changes", "toggle", { default: false })] },
  { provider: "mcp", label: "MCP server", hint: "Any tool.", icon: "mcp", url: "", fields: [
    field("transport", "Type", "select", { required: true, default: "http", options: [{ value: "http", label: "Address" }, { value: "stdio", label: "Command" }] }),
    field("url", "Address", "text", { required: true, when: http }), field("token", "Token", "secret", { when: http }),
    field("command", "Command", "argv", { required: true, when: stdio }), field("env", "Variables", "env", { when: stdio })] },
  { provider: "linear", label: "Linear", hint: "Issues.", icon: "linear", url: "", fields: [field("api_key", "API key", "secret", { required: true })] },
];
const row = (id, extra = {}) => ({ id, provider: "postgres", name: id, enabled: true, config: { host: "db.example.com", port: 5432, ssl: "require", writes: false }, secrets: ["password"],
  state: "unchecked", checked_at: null, detail: null, error: null, missing: [], address: "db.example.com:5432/shop", ...extra });
const server = (id, extra = {}) => ({ id, name: id, source: "codex", where: "Codex", transport: "stdio", address: "npx -y files", secrets: [], missing: [], problem: null, added: false, ...extra });

function host(list = [], servers = []) {
  const h = { list, servers, revision: 1, calls: [], secrets: [], files: {}, removed: [], fail: () => null, wait: () => null };
  h.exec = async (command, argv) => {
    if (command === "python3") { h.files["/app/data/director/drafts/connection.x"] = ""; h.prepared = argv; return { code: 0, stdout: "/app/data/director/drafts/connection.x" }; }
    if (command === "rm") { h.removed.push(argv[1]); delete h.files[argv[1]]; return { code: 0 }; }
    assert.deepEqual(argv.slice(0, 3), ["HERDR_APP_HOME=/app", "python3", "/app/mods/director/bin/director-connect"]);
    const [verb, ...rest] = argv.slice(3), args = rest.filter(arg => arg !== "--json"), id = args[0];
    h.calls.push([verb, ...args]);
    await h.wait(verb, id);
    const at = args.indexOf("--secrets-file");
    if (at > 0) { h.secrets.push(JSON.parse(h.files[args[at + 1]])); delete h.files[args[at + 1]]; }
    const failure = h.fail(verb, id);
    if (failure) return { code: failure[1] ?? 2, stdout: "", stderr: `Traceback\ndirector-connect: ${failure[0]}\n` };
    const value = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    const out = answer => ({ code: 0, stdout: JSON.stringify(answer) });
    const change = change => { h.list = h.list.map(c => c.id === id ? { ...c, ...change } : c); return out({ ...h.list.find(c => c.id === id), revision: h.revision }); };
    if (verb === "providers") return out(providers);
    if (verb === "list") return out({ connections: h.list, revision: h.revision });
    if (verb === "found") return out({ servers: h.servers });
    if (verb === "check") return change({ state: "ok", detail: "PostgreSQL 17.2 · 41 ms", checked_at: new Date().toISOString(), ...h.checked });
    h.revision++;
    if (verb === "on" || verb === "off") return change({ enabled: verb === "on" });
    if (verb === "rm") { h.list = h.list.filter(c => c.id !== id); return out({ id }); }
    if (verb === "set") return change({ name: value("name"), state: "unchecked" });
    const added = args[0] === "--from-found" ? row("copied", { provider: "mcp", config: { transport: "stdio", command: ["npx"] } })
      : row("new", { provider: id, name: value("name"), config: JSON.parse(value("config")) });
    h.list = [...h.list, added];
    h.servers = h.servers.map(s => s.id === args[1] ? { ...s, added: true } : s);
    return out(added);
  };
  h.write = async (path, text, expected) => { assert.equal(h.files[path], expected); h.files[path] = text; };
  Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State }, exec: (...args) => h.exec(...args),
    writeTextFile: (...args) => h.write(...args) }));
  h.t = { ...palette("dark"), ...h.directorTheme() };
  h.owner = { sw: 900, folder: () => "/work/acme-shop" };
  h.part = new h.ConnectionsPart(h.owner);
  h.part.init(cx);
  h.draw = () => h.part.render(h.t, cx);
  h.press = async id => { byId(h.draw(), id).calls.on_click[0]({}, cx); await settle(); return h.draw(); };
  h.open = async () => { h.part.open(cx); await settle(); return h.draw(); };
  h.said = () => texts(h.draw());
  h.writes = () => h.calls.filter(([verb]) => !["list", "found", "providers"].includes(verb));
  return h;
}
const settledRow = (h, id) => h.said().find(text => /^(Works|Not checked|Needs|Off ·|Checking…|Refused)/.test(text)) + (id || "");

test("each state is said in words", () => {
  const { connectionState } = host(), ago = new Date(Date.now() - 5 * 60000).toISOString();
  const say = (extra, ...more) => connectionState(row("db", extra), ...more).text;
  assert.equal(say({ state: "ok", detail: "PostgreSQL 17.2 · 41 ms", checked_at: ago }), "Works · PostgreSQL 17.2 · 41 ms · checked 5 min ago");
  assert.equal(say({ state: "failed", error: "Refused the password.", checked_at: ago }), "Refused the password · checked 5 min ago");
  assert.equal(say({}), "Not checked");
  assert.equal(say({ missing: ["api_key", "env.GITHUB_TOKEN"] }, false, "", providers[2]), "Needs API key, GITHUB_TOKEN");
  assert.equal(say({ enabled: false, state: "ok" }), "Off · nothing can use it");
  assert.equal(say({ state: "ok" }, true), "Checking…");
});

test("without a connection the page offers every provider, and says changes are for every project", async () => {
  const h = host();
  const root = await h.open();
  assert.ok(texts(root).includes("Every project"));
  for (const { provider, icon } of providers) {
    assert.ok(byId(root, "connections-add-" + provider), provider);
    assert.ok(existsSync(new URL(`../mods/director/brand/${icon}.svg`, import.meta.url)));
  }
  assert.deepEqual(h.calls.map(([verb]) => verb).sort(), ["found", "list", "providers"]);
});

test("a check runs beside the page, one per connection, and can be repeated", async () => {
  const h = host([row("one"), row("two"), row("off", { enabled: false })]);
  await h.open();
  const answers = [];
  h.wait = verb => verb === "check" ? new Promise(resolve => answers.push(resolve)) : null;
  byId(h.draw(), "connections-check-all").calls.on_click[0]({}, cx);
  while (answers.length < 2) await new Promise(setImmediate);
  assert.equal(h.said().filter(text => text === "Checking…").length, 2, "both rows");
  assert.ok(h.said().includes("Checking") && !byId(h.draw(), "connections-check-all").calls.on_click, "and the button");
  assert.ok(!byId(h.draw(), "connection-one-check").calls.on_click);
  await h.part.read(); // the list still answers meanwhile
  byId(h.draw(), "connection-one").calls.on_click[0]({}, cx);
  assert.equal(h.part.view, "form");
  h.part.leave(cx);
  for (const answer of answers) answer();
  await settle();
  assert.equal(h.said().filter(text => /^Works · PostgreSQL/.test(text)).length, 2);
  assert.deepEqual(h.writes(), [["check", "one"], ["check", "two"]], "one that is off is left alone");
  h.wait = () => null;
  h.checked = { state: "failed", error: "Refused the password." };
  await h.press("connection-one-check");
  assert.ok(h.said().some(text => /^Refused the password · checked/.test(text)));
});

test("only a connection that can be checked has Check, and the others say why", async () => {
  const h = host([row("one"), row("key", { provider: "linear", missing: ["api_key"] }), row("off", { enabled: false })]), root = await h.open();
  assert.deepEqual(["one", "key", "off"].map(id => Boolean(byId(root, `connection-${id}-check`))), [true, false, false]);
  assert.ok(texts(root).includes("Needs API key") && texts(root).includes("Off · nothing can use it"));
  assert.ok(byId(root, "connection-key-on") && byId(root, "connection-off-on"), "the switches stay");
});

test("a check that cannot run says so on its row until the next one", async () => {
  const h = host([row("one")]);
  await h.open();
  h.fail = verb => verb === "check" ? ["The Keychain did not give the secret.", 1] : null;
  await h.press("connection-one-check");
  assert.ok(h.said().includes("The Keychain did not give the secret."));
  h.fail = () => null;
  await h.press("connection-one-check");
  assert.ok(settledRow(h).startsWith("Works"));
});

test("the switch moves at once and comes back when the change is refused", async () => {
  const h = host([row("one")]);
  await h.open();
  const flip = on => byId(h.draw(), "connection-one-on").calls.on_change[0](on, cx);
  h.fail = verb => verb === "off" ? ["Cannot write connections.json", 1] : null;
  flip(false);
  assert.ok(h.said().includes("Off · nothing can use it"));
  await settle();
  assert.equal(h.part.entry("one").enabled, true);
  assert.ok(h.said().includes("Cannot write connections.json"));
  h.fail = () => null;
  flip(false);
  await settle();
  assert.equal(h.list[0].enabled, false);
  assert.ok(!byId(h.draw(), "connection-one-check"), "nothing to check while it is off");
});

test("a new connection sends its fields, passes the secret in a private file only and is checked", async () => {
  const h = host();
  await h.open();
  await h.press("connections-add-postgres");
  const { input } = h.part.form;
  assert.equal(input.port.value(), "5432");
  assert.ok(input.password.masked && !input.host.masked);
  await h.press("connections-save");
  assert.ok(h.said().includes("Host is missing."));
  input.host.type("db.example.com");
  input.port.type("many");
  await h.press("connections-save");
  assert.ok(h.said().includes("Port must be a number."));
  assert.deepEqual(h.writes(), []);
  input.port.type("5433");
  input.password.type("hunter2 secret");
  await h.press("connections-ssl-1");
  await h.press("connections-save");
  assert.deepEqual(h.writes(), [["add", "postgres", "--name=Postgres", `--config=${JSON.stringify({ host: "db.example.com", port: 5433, ssl: "off", writes: false })}`,
    "--secrets-file", "/app/data/director/drafts/connection.x"], ["check", "new"]]);
  assert.deepEqual(h.secrets, [{ password: "hunter2 secret" }]);
  assert.ok(!JSON.stringify([h.calls, h.prepared]).includes("hunter2"));
  assert.deepEqual(h.files, {});
  assert.equal(input.password.value(), "", "the field is emptied");
  assert.ok(input.password.released && h.part.view === "list" && settledRow(h).startsWith("Works"));
});

test("a refused save keeps what was typed, points at the field and leaves no file", async () => {
  const h = host();
  await h.open();
  await h.press("connections-add-linear");
  h.part.form.input.api_key.type("lin_api_test");
  h.fail = verb => verb === "add" ? ["API key cannot be used."] : null;
  await h.press("connections-save");
  assert.equal(h.part.form.error.field, "api_key");
  assert.ok(h.said().includes("API key cannot be used."));
  assert.equal(h.part.form.input.api_key.value(), "lin_api_test");
  assert.deepEqual(h.files, {});
});

test("editing keeps a saved secret, replaces it only when a new one is typed and can forget it", async () => {
  const h = host([row("db", { name: "Shop database" })]);
  await h.open();
  await h.press("connection-db");
  assert.equal(h.part.form.input.password.value(), "");
  assert.equal(h.part.form.input.password.placeholder, "Saved");
  h.part.form.input.name.type("Shop");
  await h.press("connections-save");
  assert.deepEqual(h.writes()[0].slice(0, 4), ["set", "db", "--if-revision=1", "--name=Shop"]);
  assert.ok(!h.writes()[0].includes("--secrets-file"));
  await h.press("connection-db");
  h.part.form.input.password.type("new one");
  await h.press("connections-save");
  await h.press("connection-db");
  await h.press("connections-forget-password");
  assert.ok(h.said().includes("The saved one will be deleted."));
  await h.press("connections-save");
  assert.deepEqual(h.secrets, [{ password: "new one" }, { password: null }]);
});

test("Forget deletes the saved secret, whatever is typed before or after it", async () => {
  for (const order of [["type", "forget"], ["forget", "type"]]) {
    const h = host([row("db", { name: "Shop database" })]);
    await h.open();
    await h.press("connection-db");
    for (const step of order) {
      if (step === "type") h.part.form.input.password.type("new one");
      else await h.press("connections-forget-password");
    }
    assert.ok(h.said().includes("The saved one will be deleted."));
    await h.press("connections-save");
    assert.deepEqual(h.secrets, [{ password: null }], order.join());
  }
});

test("a list that changed elsewhere asks only when this very connection changed", async () => {
  const h = host([row("db"), row("other")]);
  await h.open();
  await h.press("connection-db");
  const refuseOld = verb => verb === "set" && h.calls.at(-1)[2] !== `--if-revision=${h.revision}` ? ["The connections changed.", 4] : null;
  h.fail = refuseOld;
  h.revision = 7; // the other one was turned off
  await h.press("connections-save");
  assert.equal(h.part.view, "list");
  await h.press("connection-db");
  h.revision = 9;
  h.list = h.list.map(c => c.id === "db" ? { ...c, config: { ...c.config, host: "elsewhere.example.com" } } : c);
  await h.press("connections-save");
  assert.ok(h.said().some(text => /changed this connection meanwhile/.test(text)));
  await h.press("connections-save");
  assert.equal(h.part.view, "list");
});

test("removing a missing MCP variable asks to forget it even without a saved value", async () => {
  const h = host([row("tools", { provider: "mcp", config: { transport: "stdio", command: ["tools"] }, secrets: [], missing: ["env.LOG_LEVEL"] })]);
  await h.open();
  await h.press("connection-tools");
  await h.press("connections-env-1-drop");
  await h.press("connections-save");
  assert.deepEqual(h.secrets, [{ env: { LOG_LEVEL: null } }]);
});

test("a command and its variables: fields follow the type, words are split and values stay private", async () => {
  const h = host([row("tools", { provider: "mcp", config: { transport: "stdio", command: ["npx", "-y", "my server"] }, secrets: ["env.OLD", "env.KEPT"], missing: ["env.TOKEN"], address: "npx" })]);
  await h.open();
  assert.ok(h.said().includes("Needs TOKEN"));
  assert.ok(!byId(h.draw(), "connection-tools-check"));
  await h.press("connection-tools");
  const root = h.draw(), { form } = h.part;
  assert.ok(byId(root, "connections-field-command") && !byId(root, "connections-field-url"));
  assert.equal(form.input.command.value(), 'npx -y "my server"');
  assert.deepEqual(form.env.map(v => v.name), ["OLD", "KEPT", "TOKEN"]);
  form.input["env-value-3"].type("t0ken");
  await h.press("connections-env-1-drop");
  await h.press("connections-env-add");
  form.input["env-name-4"].type("REGION");
  await h.press("connections-save");
  assert.ok(h.said().includes("REGION has no value."));
  form.input["env-value-4"].type("eu");
  h.list[0].missing = [];
  await h.press("connections-save");
  assert.deepEqual(h.secrets, [{ env: { OLD: null, TOKEN: "t0ken", REGION: "eu" } }]);
  assert.deepEqual(JSON.parse(h.writes()[0].find(arg => arg.startsWith("--config=")).slice(9)), { transport: "stdio", command: ["npx", "-y", "my server"] });
});

test("closing Settings during a save starts nothing and leaves no secret in the file", async () => {
  const h = host();
  await h.open();
  await h.press("connections-add-linear");
  h.part.form.input.api_key.type("lin_api_test");
  const write = h.write;
  h.write = async (...args) => { await write(...args); if (args[1]) h.part.close(); };
  h.part.submit(cx);
  await settle();
  assert.deepEqual(h.writes(), []);
  assert.ok(!JSON.stringify(h.files).includes("lin_api"));
});

test("Escape and Back never drop typed text, Cancel does", async () => {
  const h = host([row("db")]);
  await h.open();
  await h.press("connection-db");
  const escape = () => byId(h.draw(), "connections-page").calls.on_key_down[0]({ key: "escape" }, cx);
  escape();
  assert.equal(h.part.view, "list", "nothing was typed");
  await h.press("connection-db");
  h.part.form.input.host.type("other.example.com");
  escape();
  assert.ok(h.said().includes("Save or cancel your changes first."));
  await h.press("connections-cancel");
  assert.equal(h.part.view, "list");
  assert.deepEqual(h.writes(), []);
});

test("removing asks once", async () => {
  const h = host([row("db")]);
  await h.open();
  await h.press("connection-db");
  await h.press("connections-remove");
  assert.deepEqual(h.writes(), []);
  assert.ok(h.said().some(text => /^Remove db and its saved secrets\?/.test(text)));
  await h.press("connections-remove-no");
  await h.press("connections-remove");
  await h.press("connections-remove-yes");
  assert.deepEqual(h.writes(), [["rm", "db"]]);
  assert.equal(h.part.view, "list");
});

test("servers already on this computer are copied on request and never started", async () => {
  const h = host([], [server("files"), server("odd", { problem: "Its type is not supported." })]);
  let root = await h.open();
  assert.ok(texts(root).some(text => /The original does not change/.test(text)));
  assert.ok(texts(root).includes("Its type is not supported.") && !byId(root, "connections-copy-odd").calls.on_click);
  assert.deepEqual(h.calls.find(([verb]) => verb === "found"), ["found", "--root", "/work/acme-shop"]);
  root = await h.press("connections-copy-files");
  assert.deepEqual(h.writes(), [["add", "--from-found", "files", "--root", "/work/acme-shop"]]);
  assert.ok(texts(root).includes("Copied") && texts(root).includes("Not checked"));
});

test("providers that cannot be read stay said when the list answers later, until Try again works", async () => {
  const h = host([row("db")]);
  h.fail = verb => verb === "providers" ? ["Cannot read the providers.", 1] : null;
  h.wait = verb => verb === "list" ? new Promise(resolve => setTimeout(resolve, 5)) : null;
  let root = await h.open();
  assert.ok(texts(root).includes("Cannot read the providers.") && texts(root).includes("db"));
  h.fail = () => null;
  root = await h.press("connections-again");
  assert.ok(!texts(root).includes("Cannot read the providers."));
  assert.ok(byId(root, "connections-add").calls.on_click);
});

test("a list that cannot be read says why and offers to try again", async () => {
  const h = host([row("db")]);
  h.fail = verb => verb === "list" ? ["cannot use connections.json: unexpected content", 1] : null;
  await h.open();
  assert.ok(h.said().includes("cannot use connections.json: unexpected content"));
  h.fail = () => null;
  await h.press("connections-again");
  assert.ok(h.said().includes("db"));
});

test("Tab brings each connection into view: its row is a direct child of what scrolls", async () => {
  const h = host([row("one"), row("two"), row("three")], [server("files")]), went = [];
  await h.open();
  h.part.scroll.scroll_to_item = i => went.push(i);
  const area = byId(h.draw(), "connections-scroll"), found = ["connection-one", "connection-two", "connection-three", "connections-copy-files"].map(id => area.kids.findIndex(row => byId(row, id)));
  assert.ok(found.every((row, i) => row > (found[i - 1] ?? 0)), `one row each: ${found}`);
  for (const row of found) area.kids[row].calls.on_key_up[0]({ key: "tab" }, cx);
  assert.deepEqual(went, found);
});
