// node --test tests/lead_restart.test.mjs. Restart and the checks before a send. The fixture is in helpers/lead.mjs.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fixture } from "./helpers/lead.mjs";

test("failed sends remove the private script, invalid commands never reach hc", async (t) => {
  const f = fixture(t), v = f.view();
  f.env.DIRECTOR_CLAUDE = "SECRET=private claude";
  assert.ok(await v.loadSettings());
  f.pane.failSend = true;
  await v.launchLead(v.owned.lead, null, f.cx);
  const input = f.sent[0][2];
  assert.doesNotMatch(input, /private/);
  assert.equal(existsSync(f.probe.dirs[0]), false);
  assert.match(v.notice, /Could not send/);
  for (const command of ["env -C /elsewhere claude", "env --split-string='claude --dangerously-skip-permissions'", "claude '"]) {
    f.env.DIRECTOR_CLAUDE = command;
    v.startLead(f.cx);
    await f.cx.task;
    assert.ok(v.settingsError);
    assert.equal(f.sent.length, 1);
  }
});

test("direct mise claude remains a program until it exits back to bash -i", async (t) => {
  const f = fixture(t), v = f.view(), { probe, pane, cx } = f;
  pane.program = { key: "claude" };
  pane.app = "claude-code"; // Can outlast the agent.
  let start;
  probe.afterKeys = (term) => {
    start = cx.now;
    pane.program = term.program = { key: "program", shell: false };
    term.foreground = { pid: 43, argv: ["mise", "claude"] };
  };
  probe.onSleep = (now, term) => {
    if (now - start < 1125) return;
    pane.program = term.program = { key: "shell", shell: true };
    term.foreground = { pid: 42, argv: ["bash", "-i"] };
  };
  await f.restart(v);
  assert.deepEqual(probe.calls.map((c) => c.now - start), [1125, 1200, 1200]);
  assert.deepEqual(f.sent.map((a) => a[0]), ["keys", "send"]);
  assert.equal(f.records().length, 1);
});

test("stale shell flags during a slow nested bash -c exit cannot trigger an early restart", async (t) => {
  const f = fixture(t), v = f.view(), { probe, pane, cx } = f;
  pane.program = { key: "claude" };
  const get = probe.get;
  probe.afterKeys = (term) => { term.program = { shell: true }; };
  probe.get = () => cx.now - probe.calls[0].now < 3675
    ? { ...get(), argv: ["bash", "-i"], foreground: { pid: 43, argv: ["bash", "-c", "source lead"] } }
    : get();
  await f.restart(v);
  assert.deepEqual(probe.calls.slice(-3).map((c) => c.now - probe.calls[0].now), [3675, 3750, 3750]);
  assert.deepEqual(f.sent.map((a) => a[0]), ["keys", "send"]);
  assert.equal(f.records().length, 1);
  assert.equal(v.notice, null);
});

test("restart never sends to a foreground bash -c wrapper after agent status disappears", async (t) => {
  const f = fixture(t), v = f.view(), { probe } = f;
  f.pane.program = { key: "claude" };
  const get = probe.get;
  probe.get = () => ({ ...get(), foreground: { pid: 43, argv: ["bash", "-c", "source lead"] } });
  await f.restart(v);
  assert.equal(get().status, null);
  assert.deepEqual(f.sent, [["keys", "t", "ctrl+c", "ctrl+c"]]);
  assert.deepEqual(probe.dirs, []);
  assert.match(v.notice, /shell.*Start lead/);
  assert.ok(f.cx.now - probe.calls[0].now >= 10000 && f.cx.now - probe.calls[0].now < 10075);
});

test("same-PID exec needs two consecutive interactive samples and a fresh check before the only send", async (t) => {
  const f = fixture(t), v = f.view(), { probe } = f;
  f.pane.program = { key: "claude" };
  const get = probe.get;
  probe.get = (n) => n === 1 || n === 3
    ? { ...get(), foreground: { pid: 42, argv: ["bash", "-c", "exec bash -i", "-i"] } }
    : get();
  await f.restart(v);
  assert.deepEqual(probe.calls.map((c) => c.dirs), [0, 0, 0, 0, 0, 1]);
  assert.equal(probe.calls[4].now - probe.calls[3].now, 75);
  for (const { args, options } of probe.calls) {
    assert.deepEqual(args, ["get", "t", "--json"]);
    assert.ok(options.timeout > 0 && options.timeout <= 1000);
  }
  assert.deepEqual(f.sent.map((a) => a[0]), ["keys", "send"]);
  assert.equal(f.records().length, 1);
  assert.equal(v.notice, null);
});

test("restart cancels and cleans up if the foreground changes during script preparation", async (t) => {
  const f = fixture(t), v = f.view(), { probe } = f;
  f.pane.program = { key: "claude" };
  const get = probe.get;
  probe.get = (n) => n < 3 ? get() : { ...get(), foreground: null };
  await f.restart(v);
  assert.deepEqual(f.sent.map((a) => a[0]), ["keys"]);
  assert.match(v.notice, /Start lead/);
  assert.equal(probe.dirs.length, 1);
  assert.equal(existsSync(probe.dirs[0]), false);
});

test("Start lead fails closed on missing, stale or non-interactive foreground data", async (t) => {
  const f = fixture(t), v = f.view(), { probe } = f;
  const term = probe.get();
  for (const change of [
    { status: "idle" }, { status: { state: "working" } }, { status: undefined },
    { foreground: null }, { foreground: { pid: 42 } }, { foreground: { pid: 43, argv: ["bash", "-i"] } },
    { foreground: { pid: 42, argv: ["bash", "-c", "source lead"] } },
    { foreground: { pid: 42, argv: ["bash", "-lc", "-i"] } },
    { foreground: { pid: 42, argv: ["bash", "-ic", "source lead"] } },
    { foreground: { pid: 42, argv: ["bash", "wrapper.sh", "-i"] } },
    { foreground: { pid: 42, argv: ["bash", "-i", "wrapper.sh"] } },
    { foreground: { pid: 42, argv: ["python", "-i"] } },
    { pid: 0, foreground: { pid: 0, argv: ["bash", "-i"] } }, { created_ms: 2 },
    { state: "finished" }, { address: "another" }, { machine: "remote" }, null,
  ]) {
    v.notice = null;
    probe.get = () => {
      if (!change) throw Error("timeout");
      return { ...term, ...change };
    };
    v.startLead(f.cx);
    await f.cx.task;
    assert.deepEqual(f.sent, []);
    assert.match(v.notice, /Start lead/);
    assert.equal(existsSync(probe.dirs.at(-1)), false);
  }
});

test("another tab on screen does not stop a restart that has interrupted the lead", async (t) => {
  const f = fixture(t), v = f.view();
  let shown = true;
  v.onScreen = () => shown;
  f.pane.program = { key: "claude" };
  f.probe.afterKeys = () => { shown = false; };
  await f.restart(v);
  assert.deepEqual(f.sent.map(a => a[0]), ["keys", "send"]);
  assert.equal(f.records().length, 1);
  assert.equal(v.notice, null);
});

test("a queued restart waits 30 minutes, and never calls busy a lead that was out of sight", async (t) => {
  const f = fixture(t), v = f.view(), { pane, term, cx } = f;
  let shown = true;
  v.onScreen = () => shown;
  const wait = async (seconds) => { for (let i = 0; i < seconds * 2; i++) { await cx.sleep(500); v.checkRestart(cx); } };
  pane.program = { key: "claude" };
  term.status = "working";
  assert.ok(v.restartLead(cx, "test"));
  await cx.sleep(1799000);
  await wait(1);
  assert.match(v.notice, /The lead did not become idle/);
  assert.ok(v.restartLead(cx, "test"));
  await wait(1);
  shown = false;
  term.status = "idle";
  await cx.sleep(1797000);
  await wait(1);
  assert.ok(v.restartPending);
  await wait(3);
  assert.equal(v.restartPending, null);
  assert.match(v.notice, /^Restart cancelled\. The tab was hidden/);
  assert.deepEqual(f.sent, []);
  // Back in time, the lead is seen idle and restarts.
  assert.equal((shown = true, v.restartLead(cx, "test")), true);
  shown = false;
  await wait(90);
  shown = true;
  await wait(3);
  await cx.task;
  assert.deepEqual(f.sent.map(a => a[0]), ["keys", "send"]);
});

test("a restart that starts over near its end still says that the tab was hidden", async (t) => {
  const f = fixture(t), v = f.view(), { pane, term, cx } = f;
  let shown = true, loaded;
  v.onScreen = () => shown;
  const wait = async (seconds) => { for (let i = 0; i < seconds * 2; i++) { await cx.sleep(500); v.checkRestart(cx); } };
  pane.program = { key: "claude" };
  term.status = "working";
  assert.ok(v.restartLead(cx, "test"));
  await cx.sleep(1796000);
  v.loadSettings = () => new Promise(done => { loaded = done; });
  term.status = "idle";
  await wait(2.5);
  assert.ok(v.restarting && loaded);
  shown = false;
  await wait(0.5);
  shown = true;
  loaded(true);
  await cx.task;
  assert.ok(v.restartPending);
  await wait(3);
  assert.match(v.notice, /^Restart cancelled\. The tab was hidden/);
  assert.deepEqual(f.sent, []);
});
