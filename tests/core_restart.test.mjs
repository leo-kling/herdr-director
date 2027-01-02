// Terminal recovery and feed upgrades. Real mod callbacks, a fake clock, no Herdr or hc process.
import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { moduleSource } from "./director-host.js";
import vm from "node:vm";
import { boardPages, buttonSize, lostJob, shareWork, size } from "../mods/director/director.js";

const source = moduleSource("main");
const engine = { key: "claude", shell: false }, shell = { key: "shell", shell: true };
const space = { space: "s", folder: "/project" };
const data = "/app/data/director", script = "/tmp/director.0000000000/lead";
const session = { engine: "claude", account: { dir: "/home/test/.claude" }, session_id: "last-session" };

// The mod types text as no terminal: env -u HC_TERMINAL_ID -u HC_SCOPE hc <args>, never with Herdr's inherited id.
const anonHc = (args, hc) => {
  assert.equal(args.slice(0, 5).join(" "), "-u HC_TERMINAL_ID -u HC_SCOPE hc"); // the mod runs in another realm
  return hc(args.slice(5));
};

function host() {
  const timers = [], tasks = [], calls = [], keys = [], execs = [], storage = {}, shared = {};
  const files = { "/app/mods/director/lead/LEAD.md": "playbook", "/app/mods/director/activity.py": "monitor" };
  const h = {
    now: 10000, calls, keys, execs, storage, timers, files, writes: [],
    spaces: [{ id: "s", active: true, folder: space.folder, tabs: [{ id: "tab", active: true }] }],
    panes: [{ pane: "bar", tab: "tab", mod: "director" }], terms: [],
    async drain() { while (tasks.length) await tasks.shift(); },
    tick(ms) { for (const t of timers.filter((t) => t.ms === ms && !t.done)) t.fn(cx); },
    add(slot, program, argv) {
      const pane = { pane: "p-" + slot, terminal: "t-" + slot, tab: "tab", program, name: slot === "feed" ? "Director" : undefined };
      const term = { address: pane.terminal, created_ms: h.now, state: "live", status: null, argv, labels: {},
        pid: 40, foreground: { pid: 40, argv: ["bash", "-c", "…"] } };
      h.panes.push(pane);
      h.terms.push(term);
      return { pane, term };
    },
    // A tab built by Director: both terminals still carry the marker their split was given.
    async built() {
      const lead = h.add("lead", engine, ["bash", "-c", "launch", "director-lead-1"]);
      const feed = h.add("feed", shell, ["bash", "-c", "idle", "director-feed-1"]);
      h.panes.push({ pane: "hl", tab: "tab", mod: "director", name: "Tech lead" },
        { pane: "hf", tab: "tab", mod: "director", name: "Dev team" },
        { pane: "files", tab: "tab", mod: "director", name: "Director files" });
      storage["director.layout"] = "director-9";
      storage["director.panes"] = JSON.stringify({
        lead: { tab: "tab", marker: "director-lead-1", pane: "p-lead", terminal: "t-lead", created: h.now },
        feed: { tab: "tab", marker: "director-feed-1", pane: "p-feed", terminal: "t-feed", created: h.now },
      });
      const view = h.init(space);
      await h.drain();
      assert.equal(view.leadOf(view.inTab()), lead.pane);
      assert.equal(view.feedOf(view.inTab()), feed.pane);
      return { view, lead, feed };
    },
    // What the core does on restart: same address, creation time and labels, a plain shell with a new pid.
    restartCore(...parts) {
      for (const { pane, term } of parts) {
        term.argv = ["/bin/bash"];
        term.pid += 100;
        term.foreground = { pid: term.pid, argv: ["/bin/bash"] };
        pane.program = shell;
      }
    },
    async reboot(beforeShutdown) {
      const { view: original, lead, feed } = await h.built();
      h.tick(1500); // label both terminals before shutdown
      await h.drain();
      await beforeShutdown?.(original, lead);
      h.restartCore(lead, feed);
      for (const { term } of [lead, feed]) {
        term.labels["herdr.tab"] = "tab";
        term.argv = term.foreground.argv = ["/bin/bash", "-l"];
      }
      for (const key of Object.keys(storage)) delete storage[key];
      const view = h.init({ folder: space.folder, space: space.space });
      await h.drain();
      return { view, lead, feed };
    },
  };
  function register(ms, fn) {
    const t = { ms, fn, cancel() { this.done = true; } };
    timers.push(t);
    return t;
  }
  const cx = h.cx = {
    timer: { every: register, after(ms, fn) { const t = register(ms, (cx) => { t.cancel(); fn(cx); }); return t; } },
    notify() {},
    // Herdr runs the body at once, even inside a render, up to its first await.
    spawn(fn) { tasks.push((async () => fn(cx))()); },
    async sleep(ms) { h.now += ms; },
  };
  const { Director, FEED_ARGV, feedCommand } = vm.runInNewContext(source + "\n({ Director, FEED_ARGV, feedCommand })", {
    createHash, boardPages, buttonSize, lostJob, shareWork, size, wakeBridge() {}, menuOpen: () => null, popoverOpen: () => null, View: class {}, checking: () => false, props: () => h.props,
    spaces: () => h.spaces, terminals: () => h.terms, panes: () => h.panes, focused: () => ({ pane: h.focus || "bar", tab: "tab" }),
    window: () => ({ visible: true }), Date: { now: () => h.now },
    home: () => "/home/test", appHome: () => "/app",
    shared: (k) => shared[k], setShared(k, v) { shared[k] = v; },
    localStorage: { getItem: (k) => storage[k] ?? null, setItem(k, v) { storage[k] = v; } },
    run(name, args) { calls.push([name, args]); h.run?.(name, args); },
    async hc(args) { keys.push(args); return { code: 0 }; },
    async exec(cmd, args) {
      if (cmd === "env" && args[4] === "hc") return anonHc(args, (a) => { keys.push(a); return { code: 0 }; });
      execs.push([cmd, ...args]);
      if (cmd === "env") return { code: 0, stdout: "/project/.git\n" };
      if (cmd === "python3" && args[0] === "-I") return { code: 0, stdout: JSON.stringify([[args[4]], args[5], []]) };
      if (cmd === "python3" && args[0].endsWith("/director-status") && args[1] === "t-lead") {
        const status = { "t-lead": h.status }, i = args.indexOf("--profiles");
        return { code: 0, stdout: JSON.stringify(i < 0 ? status : { status, profiles: JSON.parse(args[i + 1]).map(() => ({})) }) };
      }
      if (cmd === "test" && args[1] === "-ef") return { code: (h.alias || args[0]) === args[2] ? 0 : 1 };
      if (cmd === "mktemp") {
        delete files[script]; // each launch gets a new empty directory
        return { code: 0, stdout: "/tmp/director.0000000000" };
      }
      if (cmd === "hc" && args[0] === "label") {
        if (h.labelFails) return { code: 1 };
        const term = h.terms.find((t) => t.address === args[1]);
        const [k, v] = args[2].split("=");
        term.labels = { ...term.labels, [k]: v };
        return { code: 0, stdout: "{}" };
      }
      if (cmd === "hc" && args[0] === "get") {
        await null; // a process never answers before its caller goes on
        const term = h.terms.find((t) => t.address === args[1] && t.state === "live");
        return term ? { code: 0, stdout: JSON.stringify(term) } : { code: 1 };
      }
      return { code: 0, stdout: "{}" };
    },
    async readTextFile(path) { return files[path] ?? null; },
    async writeTextFile(path, text, expected) {
      if ((files[path] ?? null) !== expected) throw new Error("stale write");
      if (!path.includes("/lead-prompts/")) h.writes.push(path); // the lead's prompt file is checked in lead_command
      files[path] = text;
    },
  });
  h.idle = FEED_ARGV;
  h.monitor = feedCommand;
  h.init = (props) => {
    for (const t of timers) t.done = true; // a reload replaces the previous copy
    h.props = props;
    const view = new Director();
    view.init(props, h.cx);
    return view;
  };
  return h;
}
const labels = (h) => h.execs.filter(([cmd, verb]) => cmd === "hc" && verb === "label");
const splits = (h) => h.calls.filter(([cmd]) => cmd === "pane.split");
const sends = (h) => h.keys.filter(([verb]) => verb === "send");

async function recover(h, beforeShutdown) {
  const { view, lead, feed } = await h.reboot(beforeShutdown);
  h.tick(150);
  h.tick(1500);
  // With the layout stamp gone too, let the real sizing steps finish.
  for (let i = 0; i < 100 && view.building; i++) {
    h.now += 150;
    h.tick(150);
    await h.drain();
  }
  assert.ok(!view.building);
  assert.equal(splits(h).length, 0);
  assert.equal(view.leadOf(view.inTab()), lead.pane);
  assert.equal(view.feedOf(view.inTab()), feed.pane);
  h.tick(1500);
  await h.drain();
  assert.equal(splits(h).length, 0);
  assert.deepEqual(sends(h).filter(a => a[1] === lead.term.address).map(a => a[1]), ["t-lead"]);
  assert.doesNotMatch(JSON.stringify(sends(h)), /last-session|first-session/);
  assert.match(h.files[script], /You are the Director tech lead of \/project/);
  return { lead, feed };
}

test("after a reboot with empty storage the labelled login shells recover in place once", async () => {
  const h = host(), { lead, feed } = await recover(h);
  assert.doesNotMatch(h.files[script], /resume/);
  for (let i = 0; i < 2; i++) {
    h.tick(1500);
    await h.drain();
    const saved = JSON.parse(h.storage["director.panes"]);
    for (const [slot, { term, pane }] of Object.entries({ lead, feed })) {
      assert.deepEqual(saved[slot], { tab: "tab", pane: pane.pane, terminal: term.address, created: term.created_ms,
        marker: term.labels["director.marker"], recovered: term.pid });
    }
    assert.equal(sends(h).length, 2);
    assert.match(sends(h).find((a) => a[1] === "t-lead")[2], /^bash -c .*source .*\/lead/);
    assert.match(sends(h).find((a) => a[1] === "t-feed")[2], /^exec bash -c .*stty -echo .*hc events --json .*activity\.py/);
    h.init(space);
    await h.drain();
  }
  assert.equal(splits(h).length, 0);
});

test("a reboot resumes the latest verified lead session with a fresh fallback in the same pane", async () => {
  for (const key of ["claude", "codex"]) {
    const h = host();
    await recover(h, async (view, lead) => {
      lead.pane.program = { key, shell: false };
      h.files[data + "/state.json"] = JSON.stringify({ projects: { "/project": { lead: { engine: key } } } });
      h.alias = "/resolved/" + key; // the default account directory is a symlink
      for (const id of ["first-session", "last-session", "last-session", null]) {
        h.status = { engine: key, account: { dir: h.alias, label: "private" }, session_id: id };
        view.poll(h.cx);
        await h.drain();
      }
      assert.equal(h.writes.length, 2);
      assert.doesNotMatch(h.files[h.writes[0]], /private/);
      h.status = null;
    });
    assert.deepEqual(h.execs.filter(([cmd, , op]) => cmd === "test" && op === "-ef"),
      [["test", "/home/test/." + key, "-ef", h.alias]]);
    assert.match(h.files[script], key === "claude"
      ? /'claude'.*'--append-system-prompt'.*'--resume' 'last-session' \|\| .*'claude'.*'--append-system-prompt'/s
      : /'codex'.*'resume' 'last-session' \|\| .*'codex'.*'You are the Director tech lead/);
    assert.doesNotMatch(h.files[script], /first-session/);
  }
});

test("changed settings, a replacement terminal or unreadable session data start fresh in place", async () => {
  for (const change of ["engine", "account", "marker", "created", "corrupt"]) {
    const h = host();
    await recover(h, async (view, lead) => {
      h.status = session;
      view.poll(h.cx);
      await h.drain();
      assert.equal(h.writes.length, 1);
      if (change === "marker") lead.term.labels["director.marker"] = "director-lead-2";
      if (change === "created") lead.term.created_ms++;
      if (change === "corrupt") h.files[h.writes[0]] = "{";
      if (change === "engine" || change === "account") {
        const settings = change === "engine" ? { engine: "codex" } : { account: "/other" };
        h.files[data + "/state.json"] = JSON.stringify({ projects: { "/project": { lead: settings } } });
      }
    });
    assert.doesNotMatch(h.files[script], /resume|last-session/, change);
    if (change === "account") assert.match(h.files[script], /CLAUDE_CONFIG_DIR=\/other/);
    if (change === "engine") assert.match(h.files[script], /'codex'/);
  }
});

test("label adoption waits for a complete snapshot and refuses two matches even on Layout", async () => {
  for (const slot of ["lead", "feed"]) {
    const h = host(), { view } = await h.reboot();
    const other = h.add("other", shell, ["/bin/bash", "-l"]);
    other.term.labels["director.marker"] = `director-${slot}-2`;
    h.terms.pop();
    view.ensure(false, h.cx);
    assert.equal(h.storage["director.panes"], undefined);
    h.terms.push(other.term);
    view.ensure(true, h.cx);
    assert.match(view.notice, new RegExp(`Ambiguous ${slot}`));
    assert.equal(view.owned[slot], undefined);
    assert.ok(!view.building);
    other.pane.tab = "elsewhere";
    assert.equal(view.ownedPane(view.inTab(), slot).terminal, "t-" + slot);
  }
});

test("the repair check copies each owned marker to a core label once, and retries a failed label", async () => {
  const h = host(), { lead, feed } = await h.built();
  h.labelFails = true;
  h.tick(1500);
  await h.drain();
  assert.equal(labels(h).length, 2);
  assert.deepEqual(lead.term.labels, {});
  h.labelFails = false;
  h.tick(1500);
  await h.drain();
  assert.deepEqual(labels(h).slice(2).map((c) => c.slice(2)),
    [["t-lead", "director.marker=director-lead-1"], ["t-feed", "director.marker=director-feed-1"]]);
  assert.equal(lead.term.labels["director.marker"], "director-lead-1");
  assert.equal(feed.term.labels["director.marker"], "director-feed-1");
  h.tick(1500);
  await h.drain();
  assert.equal(labels(h).length, 4);
});

test("after a core restart the labelled panes are still Director's: no Unverified notice, no new pane", async () => {
  const h = host(), { lead, feed } = await h.built();
  h.tick(1500);
  await h.drain();
  h.restartCore(lead, feed);
  const restored = h.init(space);
  await h.drain();
  assert.equal(restored.leadOf(restored.inTab()), lead.pane);
  assert.equal(restored.feedOf(restored.inTab()), feed.pane);
  restored.ensure(false, h.cx);
  h.tick(150);
  assert.equal(restored.notice ?? null, null);
  assert.equal(splits(h).length, 0);
  assert.ok(!h.calls.some(([cmd]) => cmd === "pane.close"));
});

test("an unlabelled shell, a reused address or a label alone cannot override a saved identity", async () => {
  // Restarted before the label was written: the old safety holds, nothing is adopted.
  const h = host(), { lead, feed } = await h.built();
  h.restartCore(lead, feed);
  const restored = h.init(space);
  await h.drain();
  assert.equal(restored.leadOf(restored.inTab()), undefined);
  assert.equal(restored.feedOf(restored.inTab()), undefined);
  restored.ensure(false, h.cx);
  assert.match(restored.notice, /Unverified/);
  assert.equal(splits(h).length, 0);

  // Same address and label, another terminal (another creation time), or the pane moved elsewhere.
  const reused = host(), built = await reused.built();
  reused.tick(1500);
  await reused.drain();
  reused.restartCore(built.lead);
  built.lead.term.created_ms++;
  const again = reused.init(space);
  await reused.drain();
  assert.equal(again.leadOf(again.inTab()), undefined);
  built.lead.term.created_ms--;
  built.lead.pane.tab = "other";
  assert.equal(again.leadOf(again.inTab()), undefined);

  // A label cannot claim a split still waiting for its pane: only the marker in argv does.
  const fresh = host();
  const user = fresh.add("user", shell, ["/bin/bash"]);
  user.term.labels = { "director.marker": "director-lead-9" };
  fresh.storage["director.panes"] = JSON.stringify({ lead: { tab: "tab", marker: "director-lead-9" } });
  const v = fresh.init(space);
  await fresh.drain();
  assert.equal(v.leadOf(v.inTab()), undefined);
  assert.equal(JSON.parse(fresh.storage["director.panes"]).lead.pane, undefined);
});

test("a restarted lead shell starts the lead once per relaunched shell, with the verified send", async () => {
  const h = host(), { lead } = await h.built();
  h.tick(1500);
  await h.drain();
  h.restartCore(lead);
  h.init(space);
  await h.drain();
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 1);
  assert.equal(sends(h)[0][1], "t-lead");
  assert.match(sends(h)[0][2], /^bash -c '\[\[ -O \/tmp\/director\.0000000000 && ! -L \/tmp\/director\.0000000000 \]\] && source /);
  assert.equal(JSON.parse(h.storage["director.panes"]).lead.recovered, lead.term.pid);
  // The user quits the lead back to that same shell: no automatic start again, even after a reload.
  h.tick(1500);
  await h.drain();
  h.init(space);
  await h.drain();
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 1);
  // Another core restart relaunches another shell: one more start.
  h.restartCore(lead);
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 2);
});

test("feed recovery requires a verified idle shell and sends only once per PID", async () => {
  const h = host(), { feed, view } = await h.built();
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 0); // original idle program
  h.restartCore(feed);
  const { term } = feed;
  for (const change of [
    { status: "working" },
    { foreground: { pid: term.pid + 1, argv: ["vim"] } },
    { foreground: { pid: term.pid, argv: ["bash", "-c", "some script"] } },
    { created_ms: term.created_ms + 1 },
    { labels: {} },
  ]) {
    const saved = { ...term };
    h.tick(1500);
    Object.assign(term, change); // changed by the time hc get answers
    await h.drain();
    assert.equal(sends(h).length, 0);
    Object.assign(term, saved);
  }
  for (let i = 1; i <= 2; i++) {
    h.tick(1500);
    h.tick(1500);
    await h.drain();
    assert.equal(sends(h).length, i);
    assert.equal(sends(h).at(-1)[1], "t-feed");
    assert.equal(view.owned.feed.recovered, term.pid);
    h.restartCore(feed);
  }
});

test("no automatic start in the launcher's own shell, next to a running engine or in a shell running something", async () => {
  const h = host(), { view, lead } = await h.built();
  // The lead quit back to the shell its own launcher left: the marker is still in argv, Start lead is the user's.
  lead.pane.program = shell;
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 0);
  // A restarted lead pane where the user already started the engine by hand.
  h.restartCore(lead);
  lead.pane.program = engine;
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 0);
  // The shell is busy with a child program: hc get shows another foreground process, nothing is typed.
  lead.pane.program = shell;
  lead.term.foreground = { pid: lead.term.pid + 1, argv: ["vim"] };
  h.tick(1500);
  await h.drain();
  assert.equal(sends(h).length, 0);
  assert.match(view.notice, /Start lead/);
});

test("Start lead accepts a restarted shell but still refuses a bash -c wrapper", async () => {
  const h = host(), { view, lead, feed } = await h.built();
  h.tick(1500);
  await h.drain();
  h.restartCore(lead, feed);
  const target = view.owned.lead;
  assert.equal(await view.interactiveLeadShell(target), true);
  lead.term.foreground = { pid: lead.term.pid, argv: ["bash", "-c", "source lead"] };
  assert.equal(await view.interactiveLeadShell(target), false);
  lead.term.foreground = { pid: lead.term.pid, argv: ["bash", "wrapper.sh"] };
  assert.equal(await view.interactiveLeadShell(target), false);
  lead.term.foreground = { pid: lead.term.pid, argv: ["python3"] };
  assert.equal(await view.interactiveLeadShell(target), false);
});

test("only explicit Exit transfers a session to Start lead in a new tab in the same folder and account", async () => {
  for (const change of ["none", "codex", "ordinary", "folder", "account", "engine"]) {
    const h = host(), key = change === "codex" ? "codex" : "claude";
    h.files[data + "/lead-sessions/s.json"] = JSON.stringify({ ...session, engine: key,
      account: { dir: change === "account" ? "/old" : "/home/test/." + key },
      folder: change === "folder" ? "/elsewhere" : space.folder, reopen: change !== "ordinary",
      terminal: "old-lead", marker: "old-marker", created: 1 });
    h.files[data + "/state.json"] = JSON.stringify({ projects: { "/project": { lead: {
      engine: change === "engine" ? "codex" : key,
    } } } });
    const view = h.init(space);
    await h.drain();
    h.tick(150);
    h.tick(150);
    const argv = splits(h)[0][1].argv;
    if (change === "ordinary" || change === "folder") {
      assert.match(argv[2], /--append-system-prompt/);
      continue;
    }
    assert.equal(argv[2], 'exec "${SHELL:-bash}" -i');
    const lead = h.add("lead", shell, argv);
    lead.term.foreground.argv = ["/bin/bash", "-i"];
    view.building = null;
    view.startLead(h.cx);
    await h.drain();
    if (change === "none") assert.match(h.files[script], /'--resume' 'last-session'/);
    else if (change === "codex") assert.match(h.files[script], /'resume' 'last-session'/);
    else assert.doesNotMatch(h.files[script], /last-session/);
  }
});

async function oldFeed(kind = "idle") {
  const h = host(), { view, feed, lead } = await h.built();
  const marker = view.owned.feed.marker;
  if (kind === "legacy") {
    delete view.owned.feed;
    feed.term.argv = h.idle;
  } else if (kind === "monitor") {
    feed.term.argv = ["bash", "-c", h.monitor(view, null), marker];
    feed.term.status = { state: "working", app: "director" };
  } else feed.term.argv = [...h.idle, marker];
  feed.term.foreground.argv = [...feed.term.argv];
  h.focus = lead.pane.pane;
  h.install = argv => {
    const fresh = h.add("new-" + splits(h).length, shell, argv);
    fresh.term.foreground.argv = [...argv];
    fresh.term.report = fresh.term.status = { state: "working", app: "director" };
    h.focus = fresh.pane.pane;
    return fresh;
  };
  h.run = (name, args) => {
    if (name === "pane.split") h.install(args.argv);
    if (name === "pane.focus") h.focus = args.pane;
    if (name === "pane.close") {
      const pane = h.panes.find(p => p.pane === args.pane);
      h.panes = h.panes.filter(p => p !== pane);
      h.terms = h.terms.filter(t => t.address !== pane.terminal);
    }
  };
  h.repair = async () => { h.tick(1500); await h.drain(); };
  h.closed = () => h.calls.filter(([cmd]) => cmd === "pane.close").map(([, a]) => a.pane);
  return { h, view, feed, lead };
}

test("upgrade only the old feed, once per monitor change, without a layout build", async () => {
  for (const kind of ["legacy", "idle", "monitor"]) {
    const { h, view, feed, lead } = await oldFeed(kind);
    const user = h.add("user", shell, ["bash"]);
    user.pane.name = "Director";
    view.feedPane = feed.pane.pane;
    view.feedSize = "overview";
    h.tick(1500); // overlapping repair callbacks
    await h.repair();
    const [split] = splits(h);
    assert.equal(split[1].pane, feed.pane.pane);
    assert.equal(split[1].direction, "right");
    assert.equal(split[1].argv[2], h.monitor(view));
    assert.match(split[1].argv[2], /activity\.py.*director-activity-[a-f0-9]+$/);
    assert.match(split[1].argv[3], /^director-feed-/);
    assert.deepEqual(h.closed(), [feed.pane.pane]);
    assert.equal(view.feedSize, "overview");
    assert.equal(h.focus, lead.pane.pane);
    assert.equal(view.feedOf(view.inTab()).terminal, "t-new-1");
    assert.equal(JSON.parse(h.storage["director.panes"]).feed.terminal, "t-new-1");
    h.init(space);
    await h.drain();
    await h.repair();
    assert.equal(splits(h).length, 1);
    h.files["/app/mods/director/activity.py"] += " changed";
    h.init(space);
    await h.drain();
    await h.repair();
    await h.repair();
    assert.equal(splits(h).length, 2);
    assert.notEqual(splits(h)[1][1].argv[2], split[1].argv[2]);
    assert.deepEqual(h.closed(), [feed.pane.pane, "p-new-1"]);
    assert.ok(!h.calls.some(([cmd]) => ["pane.resize", "pane.swap"].includes(cmd)));
    assert.equal(h.keys.length, 0);
  }
});

test("feed upgrade rejects conflicting identities, shell and dev processes, and lookalike commands", async () => {
  for (const change of [
    t => { t.labels["director.role"] = "dev"; },
    t => { t.labels["director.marker"] = "director-lead-2"; },
    t => { t.labels["herdr.tab"] = "other"; },
    t => { t.created_ms++; },
    t => { t.machine = "remote"; },
    t => { t.foreground.argv = ["bash", "-i"]; },
    t => { t.foreground.pid++; },
    t => { t.status = { state: "working", app: "codex" }; },
    t => { t.argv = t.foreground.argv = ["bash", "-c", "idle", t.argv[3]]; },
    t => { t.argv = t.foreground.argv = [...t.argv, "extra"]; },
    t => { t.argv = t.foreground.argv = ["bash", "-c", t.argv[2] + " # director-activity-1", t.argv[3]]; },
  ]) {
    const { h, feed } = await oldFeed();
    change(feed.term);
    await h.repair();
    await h.repair();
    assert.deepEqual(splits(h), [], String(change));
    assert.deepEqual(h.closed(), []);
    assert.deepEqual(h.keys, []);
  }
});

test("build, restart or ownership changes during verification defer the upgrade", async () => {
  for (const key of ["building", "restarting", "restartPending", "launching"]) {
    const { h, view } = await oldFeed();
    h.tick(1500);
    view[key] = {};
    await h.drain();
    await h.repair();
    assert.equal(splits(h).length, 0);
    view[key] = null;
    await h.repair();
    assert.equal(splits(h).length, 1);
  }
  const { h, feed } = await oldFeed();
  h.tick(1500);
  feed.pane.terminal = h.add("other", shell, ["bash"]).term.address;
  await h.drain();
  assert.equal(splits(h).length, 0);
  assert.deepEqual(h.closed(), []);
});

test("a missing or delayed replacement never causes another split, even after reload", async () => {
  const { h, feed } = await oldFeed();
  h.run = () => {};
  await h.repair();
  h.init(space);
  await h.drain();
  await h.repair();
  const argv = splits(h)[0][1].argv;
  h.install(["bash", "-c", "something else", argv[3]]);
  await h.repair();
  assert.equal(splits(h).length, 1);
  assert.deepEqual(h.closed(), []);
  const fresh = h.install(argv);
  fresh.term.report = null;
  await h.repair();
  assert.deepEqual(h.closed(), []);
  fresh.term.report = { app: "director" };
  await h.repair();
  await h.repair();
  assert.equal(splits(h).length, 1);
  assert.deepEqual(h.closed(), [feed.pane.pane]);
});

test("recheck the live foreground after splitting and leave a newer focus choice alone", async () => {
  const { h, feed } = await oldFeed();
  h.run = (cmd, args) => {
    if (cmd !== "pane.split") return;
    h.install(args.argv);
    h.focus = "hl";
    feed.term.foreground.argv = ["bash"];
  };
  await h.repair();
  await h.repair();
  assert.equal(splits(h).length, 1);
  assert.deepEqual(h.closed(), []);
  assert.ok(!h.calls.some(([cmd]) => cmd === "pane.focus"));
});

test("an exact saved launcher also upgrades when only its wrapper changes", async () => {
  const { h, view, feed } = await oldFeed();
  const id = view.owned.feed;
  id.monitor = h.monitor(view).replace("sleep 5", "sleep 10");
  feed.term.argv = feed.term.foreground.argv = ["bash", "-c", id.monitor, id.marker];
  await h.repair();
  assert.equal(splits(h)[0][1].argv[2], h.monitor(view));
  assert.equal(JSON.parse(h.storage["director.panes"]).feed.monitor, h.monitor(view));
});

test("a selected dev stays in the same size feed after upgrade", async () => {
  const { h, view, feed } = await oldFeed();
  const dev = h.add("dev", engine, ["agent"]);
  h.panes.pop(); // a dev shown in the feed has no pane of its own
  dev.term.labels = { "director.role": "dev", "director.project": "/project" };
  view.pick = view.feedShows = dev.term.address;
  view.feedPane = feed.pane.pane;
  view.feedSize = "detail";
  view.live.shown = { pane: feed.pane.pane, terminal: feed.term.address, address: dev.term.address };
  await h.repair();
  view.syncFeed(h.cx);
  await h.drain();
  assert.equal(view.shownDev(), dev.term.address);
  assert.equal(view.live.shown.pane, view.owned.feed.pane);
  assert.deepEqual(h.closed(), [feed.pane.pane]);
  assert.ok(!h.calls.some(([cmd]) => cmd === "pane.resize"));
  assert.deepEqual(h.keys, []);
});

test("old OSC 7501 feed upgrades to a quiet watcher with no status report", async () => {
  const { h, view, feed } = await oldFeed("monitor");
  feed.term.argv = feed.term.foreground.argv = ["bash", "-c", h.monitor(view, "abcdef12", "clear"), view.owned.feed.marker];
  h.install = argv => {
    const fresh = h.add("new-" + splits(h).length, shell, argv);
    fresh.term.foreground.argv = [...argv];
    fresh.term.reported = false;
    fresh.term.status = null;
    fresh.term.report = null;
    h.focus = fresh.pane.pane;
    return fresh;
  };
  await h.repair();
  const [split] = splits(h);
  assert.doesNotMatch(split[1].argv[2], /7501/);
  assert.match(split[1].argv[2], /activity\.py.*director-activity-[a-f0-9]+$/);
  assert.deepEqual(h.closed(), [feed.pane.pane]);
  assert.equal(view.feedOf(view.inTab()).terminal, "t-new-1");
});
