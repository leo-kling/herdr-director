// The page of the local model against a fake director-local that follows CONTRACT.md, "Local models".
import test from "node:test";
import assert from "node:assert/strict";
import { palette } from "../mods/director/director.js";
import { directorHost } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";

function element(...args) {
  const node = { calls: {}, kids: args.filter(arg => arg?.kids) };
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
const words = node => walk(node).filter(item => typeof item === "string").join(" | ");
const byId = (node, id) => walk(node).find(item => item?.calls?.id?.[0] === id);
const State = { new: () => ({ value: () => "", set_value() {}, on() {}, focus() {}, blur() {}, release() {} }) };
let jobs = [];
const cx = { notify() {}, focus_handle: () => ({ focus() {}, release() {} }), stop_propagation() {}, sleep: () => new Promise(setImmediate),
  spawn(run) { jobs.push(Promise.resolve().then(() => run(cx))); } };
const settle = async () => { while (jobs.length) { const now = jobs; jobs = []; await Promise.all(now); } };

const GB = 2 ** 30;
const model = (id, size, memory, extra = {}) => ({ id, title: id, publisher: "Acme", license: "MIT", website: "https://example.com", made_by: "acme-files", files: [{ name: id, size }],
  memory: { 65536: memory }, context: 65536, fit: "yes", why: "", tested: null, source: "list", ...extra });
const big = model("Big 9B", 5.8e9, 7.4 * GB), little = model("Little 4B", 3e9, 4.7 * GB), huge = model("Huge 35B", 2e10, 30 * GB, { fit: "memory", why: "Needs 36 GB of memory. This computer has 16." });
const empty = { state: "none", mode: null, model: null, context: null, url: null, memory: null, disk: 0, users: [], trial: null, problem: null, setup: null };
const passed = { ok: true, seconds: 42, read: 148, write: 11, problem: null };
const ready = { ...empty, state: "ready", mode: "managed", model: big, context: 65536, memory: 6.8 * GB, disk: 5.8e9, trial: passed };

function host({ now = empty, models = [big, little, huge], recommended = big.id, reason = "This computer has 16 GB of memory.", available = 9 * GB, found = [], added = [], stale = false } = {}) {
  const h = { now, calls: [], agents: [], added, fail: () => null, computer: { memory: 16 * GB, available, disk: 8e10 }, file: ["/work/mine.gguf"] };
  const local = ([verb, ...args]) => {
    if (verb === "models") return { computer: h.computer, models, recommended, reason, checked: "2026-12-26", old: false, found };
    if (verb === "plan") return { hash: "h1", model: models.find(m => m.id === args[0]) || { id: "file", title: "mine", source: "file", files: [{ size: 1e9 }], memory: { 65536: GB }, context: 65536 },
      items: [{ name: "llama.cpp", title: "llama.cpp", version: "b1", download: 1.8e7, disk: 4.6e7 }, { name: "model", title: args[0], version: "0123456789ab", download: 5.8e9, disk: 5.8e9 }] };
    if (verb === "setup") h.now = { ...h.now, setup: { state: "running", step: "model", done: 2.9e9, total: 5.8e9, rate: 1e7, problem: null, model: big } };
    if (verb === "pause") h.now = { ...h.now, setup: { ...h.now.setup, state: "paused" } };
    if (verb === "resume") h.now = { ...h.now, setup: { ...h.now.setup, state: "running", problem: null } };
    if (verb === "cancel") h.now = { ...h.now, setup: null };
    if (verb === "stop") h.now = { ...h.now, state: "stopped", memory: null, users: [] };
    if (verb === "use") h.now = { ...empty, state: "ready", mode: "yours", url: args[0] };
    if (verb === "ensure") h.now = { ...h.now, state: "ready", memory: 6.8 * GB, problem: null };
    if (verb === "try") h.now = { ...h.now, trial: passed };
    if (verb === "rm") { h.now = empty; return { freed: 5.8e9 }; }
    return h.now;
  };
  h.exec = async (_command, argv) => {
    const args = argv.slice(3).filter(arg => arg !== "--json"), [verb, id] = args;
    if (argv[2].endsWith("director-local")) {
      if (!["status", "models", "plan"].includes(verb)) h.calls.push(args.join(" "));
      const failure = h.fail(verb);
      return failure ? { code: failure[0], stdout: "", stderr: `director-local: ${failure[1]}\n` } : { code: 0, stdout: JSON.stringify(local(args)), stderr: "" };
    }
    if (args.includes("--refresh")) h.refreshed = true;
    if (!["list", "plan", "runtimes"].includes(verb)) h.agents.push(args.join(" "));
    const row = { id: "local-model", engine: "acp:local-model", name: "Local model", source: "registry", version: "2.6.0", latest: "2.6.0", follow: true, state: "ready", problem: null, options: null, added_at: "2026-12-26T10:00:00Z" };
    if (verb === "add") h.added = [row];
    if (verb === "rm") h.added = [];
    return { code: 0, stderr: "", stdout: JSON.stringify({ list: { registry: { fetched_at: new Date().toISOString(), stale, error: null }, agents: [], added: h.added },
      plan: { id, hash: "a1", items: [{ name: "agent", title: "OpenCode", version: "2.6.0", download: 5.2e7, disk: 1.48e8 }], download: 5.2e7, disk: 1.48e8, free: 8e10 },
      runtimes: { runtimes: [], installing: null, disk: 0 } }[verb] || row) };
  };
  Object.assign(h, directorHost(element, () => null, { height: 800, zoom: 1 }, { ui: { InputState: State }, exec: (...args) => h.exec(...args), pickFiles: async () => h.file, herdr() {}, props: () => ({}), closeOverlay() {} }));
  h.t = { ...palette("dark"), ...h.directorTheme() };
  // A second Settings, after the first one closed, has a page of its own. The module stays.
  h.settings = () => {
    h.owner = { section: "agents", folder: () => "/work/acme-shop", async agentsChanged() {}, showAgent() {}, draft: { dev: { engines: ["claude"] } }, draftBase: { dev: { engine: "claude", engines: ["claude"] } }, async saveRoles() {} };
    h.page = new h.AgentsPart(h.owner);
    h.page.init(cx);
    h.part = h.page.localModel;
  };
  h.settings();
  h.text = () => words(h.page.render(h.t, cx));
  h.press = async id => { byId(h.page.render(h.t, cx), id).calls.on_click[0]({}, cx); await settle(); };
  h.look = async () => { await h.part.look(cx); await settle(); };
  h.open = async change => { await h.page.read(); h.part.open(cx, change); await settle(); return h.text(); };
  h.rows = () => words(element().children(h.part.rows(h.t, false).filter(Boolean)));
  return h;
}

test("a proposal of the lead opens the page of the local model", async () => {
  const h = host({ stale: true });
  h.page.open(cx, "", "local");
  await settle();
  assert.equal(h.page.view, "local");
  assert.ok(h.refreshed, "the list behind it is read too: this may be the first visit");
  assert.match(h.text(), /Big 9B, by Acme.*Download and set up/s);
  assert.deepEqual([h.calls, h.agents], [[], []]);
});

test("sizes and the time left are written for a person", () => {
  const { megabytes, sizeSoFar, timeLeft } = host();
  assert.deepEqual([18e6, 5.8e9, 10].map(megabytes), ["18 MB", "5.8 GB", "1 MB"]);
  assert.equal(sizeSoFar({ done: 3.2e9, total: 5.8e9 }), "3.2 of 5.8 GB");
  assert.deepEqual([[0, 6e9, 1e7], [5.9e9, 6e9, 1e7], [0, 1e11, 1e7], [0, 6e9, null]].map(([done, total, rate]) => timeLeft({ done, total, rate })),
    ["about 10 min left", "less than a minute left", "about 3 h left", ""]);
});

test("before the download, the page says what the model is for, how big, how slow and that we did not test it", async () => {
  const h = host(), said = await h.open();
  for (const part of ["No plan, no key", "small tasks that have a test, and it cannot lead", "Experimental", "Big 9B, by Acme · MIT", "Slower than an agent with a plan", "5.9 GB in all.", "About 7.4 GB while it works, of the 16 GB",
    "Not tested by us", "File made by acme-files.", "OpenCode", "can still reach the network", "Download and set up"]) assert.ok(said.includes(part), part);
  assert.doesNotMatch(said, /nothing leaves/i);
  assert.deepEqual([h.calls, h.agents], [[], []]);
});

test("the list and the model row keep dots in names and end each test result with one period", async () => {
  const tested = { date: "2026-12-26", computer: "Acme..Shop", passed: 2, tries: 3 };
  const model = { ...big, title: "Big..9B", tested };
  const h = host({ now: { ...ready, model }, models: [model, { ...little, tested }] });
  const said = await h.open(true);
  assert.match(said, /Little 4B.*Acme\.\.Shop: 2 of 3 small tasks\.(?!\.)/s);
  assert.match(h.rows(), /Big\.\.9B\. Tested by us .*Acme\.\.Shop: 2 of 3 small tasks\.(?!\.)/);
});

test("one button sets it up, then adds the agent, and the project comes last", async () => {
  const h = host();
  await h.open();
  await h.press("local-set-up");
  assert.deepEqual(h.calls, ["setup Big 9B --accept h1"]);
  assert.match(h.text(), /2 of 3 · Big 9B · 2\.9 of 5\.8 GB · about 5 min left/);
  assert.deepEqual(h.agents, []);
  h.now = ready;
  await h.look();
  assert.match(h.agents[0], /^add local-model --install a1/);
  assert.match(h.text(), /It fixed the small example in 42 s\..*Use in this project/s);
});

test("the setup goes on when Settings closes, and the next Settings adds the agent", async () => {
  const h = host();
  await h.open();
  await h.press("local-set-up");
  h.settings();
  h.now = ready;
  await h.open();
  assert.equal(h.agents.filter(call => call.startsWith("add local-model")).length, 1);
});

test("the page looks often during a setup, and rarely while nothing runs", async () => {
  const h = host(), looks = async turns => { let n = 0; h.part.look = async () => { n++; }; for (let i = 0; i < turns; i++) h.part.tick(cx); await settle(); return n; };
  await h.open();
  assert.equal(await looks(10), 2);
  h.part.now = { ...empty, setup: { state: "running", model: big } };
  assert.equal(await looks(10), 10);
  h.part.now = { ...ready, state: "starting" };
  assert.equal(await looks(10), 10);
  h.part.now = empty;
  h.page.view = null;
  assert.equal(await looks(10), 0, "the page is closed");
  h.page.view = "local";
  assert.equal(await looks(1), 1, "at once when it opens again");
});

test("pause, resume and cancel", async () => {
  const h = host();
  await h.open();
  await h.press("local-set-up");
  await h.press("local-pause");
  assert.match(h.text(), /Paused \| 2\.9 of 5\.8 GB are kept\./);
  await h.press("local-resume");
  assert.match(h.text(), /2 of 3 · Big 9B · 2\.9 of 5\.8 GB · about 5 min left.*Pause.*Cancel/s, "the same page as before the pause");
  await h.press("local-cancel");
  assert.deepEqual(h.calls.slice(1), ["pause", "resume", "cancel"]);
  assert.match(h.text(), /Recommended\..*Big 9B, by Acme.*Download and set up/s, "the first page again");
  assert.doesNotMatch(h.text(), /Paused|min left/);
  h.now = ready; // set up some other way: the cancelled setup must not add an agent
  await h.look();
  assert.deepEqual(h.agents, []);
});

test("a setup that stopped says why and offers the one thing to do", async () => {
  for (const [step, problem, label] of [["model", "The download stopped at 3.2 of 5.8 GB. What you have is kept.", "Resume"],
    ["model", "The file is not the one we expected. It was deleted.", "Download again"], ["try", "It did not call the tools correctly.", "Try again"]]) {
    const h = host({ now: { ...empty, setup: { state: "failed", step, done: 3.2e9, total: 5.8e9, rate: null, problem, model: big } } }), said = await h.open();
    assert.ok(said.includes(problem) && said.includes(label), label);
  }
});

test("a plan that changed is shown again before anything is downloaded", async () => {
  const h = host();
  await h.open();
  h.fail = verb => verb === "setup" && [4, "What must be installed has changed. Look at it again."];
  await h.press("local-set-up");
  assert.match(h.text(), /The local model was not set up \| What must be installed has changed/);
  h.fail = () => null;
  h.now = ready;
  await h.look();
  assert.deepEqual(h.agents, []);
});

test("a small computer gets no recommendation, only a small link", async () => {
  const h = host({ models: [{ ...big, fit: "memory" }, { ...little, fit: "try" }], recommended: null, reason: "This computer has 8 GB of memory. We do not recommend it." });
  assert.match(await h.open(), /We do not recommend it on this computer \| This computer has 8 GB/);
  assert.equal(byId(h.page.render(h.t, cx), "local-set-up"), undefined);
  await h.press("local-small");
  assert.match(h.text(), /Little 4B, by Acme.*It leaves very little memory/s);
});

test("a full disk offers a smaller model, a computer that cannot run one says so", async () => {
  const full = host({ models: [{ ...big, fit: "disk" }, little], recommended: null, reason: "There is not enough free disk space. Needs 15.8 GB free." });
  assert.match(await full.open(), /There is not enough space on this disk \| Needs 15\.8 GB free\..*Choose a smaller model/);
  const old = host();
  old.fail = verb => verb === "models" && [5, "Local models need a Mac with an Apple chip, or Linux."];
  assert.match(await old.open(), /Cannot run on this computer \| Local models need/);
});

test("little free memory is said before the setup and before a start", async () => {
  const h = host({ available: 2 * GB });
  assert.match(await h.open(), /Your other apps use most of the memory.*Set up anyway.*Not now/s);
  const died = host({ available: 2 * GB, now: { ...ready, state: "failed", memory: null, problem: "The local model stopped. ggml_metal: out of memory" }, added: [{ id: "local-model", engine: "acp:local-model", state: "ready" }] });
  await died.look();
  await died.page.read();
  assert.match(words(died.part.alert(died.t)), /^The local model stopped \| ggml_metal: out of memory/);
  died.part.wake(cx, "start", ["ensure"]);
  await settle();
  assert.match(words(died.part.alert(died.t)), /Start anyway.*Not now/);
  assert.deepEqual(died.calls, []);
  died.part.warning(cx);
  await settle();
  assert.deepEqual(died.calls, ["ensure"]);
});

test("a server or a file of the user is folded, and used as it is", async () => {
  const h = host({ found: [{ url: "http://127.0.0.1:1234/v1", title: "LM Studio", models: [{ name: "gemma", problem: null }] }] });
  assert.ok(!(await h.open()).includes("gemma"));
  await h.press("local-mine");
  await h.press("local-found-0");
  assert.match(h.text(), /gemma, in LM Studio\. You run it/);
  await h.press("local-set-up");
  assert.deepEqual(h.calls, ["use http://127.0.0.1:1234/v1 --model gemma", "try"]);
  const own = host();
  await own.open();
  await own.press("local-mine");
  await own.press("local-file");
  await own.press("local-set-up");
  assert.deepEqual(own.calls, ["setup --file /work/mine.gguf --accept h1"]);
});

test("the page of the agent says what runs, and asks before it stops a model a dev is using", async () => {
  const h = host({ now: { ...ready, users: ["Dev #2"] } });
  await h.look();
  assert.match(h.rows(), /Running \| Uses 6\.8 GB of memory now\. Dev #2 is using it\..*Fixed the small example in 42 s, reads 148 and writes 11 tokens a second\..*5\.8 GB for the model\./s);
  const click = async id => { byId(element().children(h.part.rows(h.t, false).filter(Boolean)), id).calls.on_click[0]({}, cx); await settle(); };
  await click("local-stop");
  assert.deepEqual(h.calls, []);
  assert.match(h.rows(), /Dev #2 is using it\. Stop it anyway\?/);
  await click("local-stop-yes");
  assert.deepEqual(h.calls, ["stop --force"]);
  assert.match(h.rows(), /Stopped \| It starts by itself when a dev needs it\./);
});

test("a server of your own leaves the previous download on disk", async () => {
  const h = host({ now: { ...ready, mode: "yours", model: null, url: "http://127.0.0.1:1234/v1" } });
  await h.look();
  assert.match(h.rows(), /kept the previous model \(5\.8 GB\).*Remove deletes it and forgets your server/);
});

test("Change model shows the others, never the one in use", async () => {
  const h = host({ now: ready, added: [{ id: "local-model", engine: "acp:local-model", state: "ready" }] }), said = await h.open(true);
  assert.match(said, /You use Big 9B, the one we recommend for this computer\. It keeps working until another one is downloaded\./);
  assert.match(said, /Other models.*Little 4B/s);
  assert.equal(byId(h.page.render(h.t, cx), "local-model-Big 9B"), undefined);
  assert.equal(byId(h.page.render(h.t, cx), "local-set-up"), undefined);
  await h.press("local-model-Little 4B");
  await h.press("local-set-up");
  assert.deepEqual(h.calls, ["setup Little 4B --accept h1"]);
  assert.match(h.text(), /2 of 2 · Big 9B/); // the stand-in always sets up this one
  h.now = { ...ready, model: little };
  await h.look();
  assert.match(h.text(), /It fixed the small example in 42 s\..*Little 4B, by Acme/s);
  assert.deepEqual(h.agents, ["check local-model"], "its agent was already added");
  const failed = host({ now: { ...ready, trial: { ok: false, seconds: 9, problem: "It did not call the tools correctly." } } });
  assert.match(await failed.open(true), /You use Big 9B.*It did not pass the small task here\./);
  // With another model than the recommended one, the recommended one is proposed.
  const other = host({ now: { ...ready, model: little } });
  assert.match(await other.open(true), /Recommended\..*Big 9B, by Acme/s);
});

test("an agent left without a model is ready again after a setup", async () => {
  const row = { id: "local-model", engine: "acp:local-model", name: "Local model", source: "registry", version: "2.6.0", latest: "2.6.0", state: "missing", problem: "No local model is set up on this computer." };
  const h = host({ added: [row] });
  await h.open();
  await h.press("local-set-up");
  h.now = ready;
  h.added = [{ ...row, state: "ready", problem: null }]; // what director-agents says from now on
  await h.look();
  assert.deepEqual(h.agents, ["check local-model"]);
  assert.match(h.text(), /Works on this computer.*Use in this project/s);
  assert.doesNotMatch(h.text(), /No model is set up/);
});

test("removing waits for the dev that uses it, then takes the model and its agent", async () => {
  const h = host({ now: { ...ready, users: ["Dev #2"] }, added: [{ id: "local-model", engine: "acp:local-model", name: "Local model", source: "registry", version: "2.6.0", latest: "2.6.0", state: "ready" }] });
  await h.open();
  h.page.view = null;
  const about = () => ({ kids: h.page.about(h.t, "acp:local-model", "Local model", {}, false, false) });
  const click = async id => { byId(about(), id).calls.on_click[0]({}, cx); await settle(); };
  await click("agents-remove");
  assert.match(words(about()), /Dev #2 is using it\. \| Stop the dev first, then remove the model\./);
  assert.equal(byId(about(), "agents-remove-yes"), undefined);
  await click("agents-remove-no");
  h.now = ready;
  await h.look();
  await click("agents-remove");
  assert.match(words(about()), /5\.8 GB of disk come back\./);
  await click("agents-remove-yes");
  assert.deepEqual([h.calls, h.agents], [["rm"], ["rm local-model"]]);
});

test("the placement follows the current load beside the trial rates, only for a managed model", async () => {
  const label = "Partly on the graphics card (20 of 33 layers)", details = "Vulkan (Vulkan0), 7.0 GB free at load time";
  const advice = "The graphics card had too little free memory for the whole model, so try Little 4B.";
  const h = host({ now: { ...ready, placement: { label, details, advice } } });
  const page = await h.open();
  for (const text of [label, details, advice]) assert.ok(page.includes(text) && h.rows().includes(text));
  assert.match(h.rows(), /Runs on.*Speed/s);
  for (const change of [{ state: "asleep" }, { mode: "yours", model: null }]) {
    h.now = { ...ready, ...change, placement: { label } };
    await h.look();
    assert.ok(!h.rows().includes("Runs on"));
  }
  h.now = ready;
  await h.look();
  assert.match(h.rows(), /Runs on \| Unknown/);
});
