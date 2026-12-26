// node --test tests/lead_others.test.mjs. Leads other than Claude Code and Codex: start, wake-up, restart. The fixture is in helpers/lead.mjs.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fixture, otherLeads } from "./helpers/lead.mjs";

test("an Antigravity lead starts with the playbook's instructions as its first message, its model and its mode", async t => {
  const f = fixture(t), v = f.view();
  otherLeads(f);
  f.save({ lead: { engine: "agy", model: "gemini-helium", effort: "high" } });
  assert.ok(await v.loadSettings(), v.settingsError);
  await v.loadPrompts();
  f.ok(...v.leadArgv());
  await v.launchLead(v.owned.lead, null, f.cx);
  const records = f.records();
  assert.equal(records.length, 2);
  for (const { args, cwd, env } of records) {
    assert.deepEqual(args.slice(0, -1), ["--dangerously-skip-permissions", "--model", "gemini-helium", "--effort", "high", "-i"]);
    assert.ok(args.at(-1).startsWith(`Start ${f.folder} ${f.mod}/lead/LEAD.md`));
    assert.match(args.at(-1), /no background tasks: Director wakes you/);
    assert.equal(cwd, f.folder);
    assert.equal(env.HERDR_APP_HOME, f.app);
  }
  const script = v.leadArgv()[2];
  assert.match(script, /_lead start '.*' '.*' agy;/);
  assert.match(script, /_lead end '.*' '.*' agy\n/);
  assert.doesNotMatch(v.leadSummary(v.roles().lead), /account/);
  f.save({ lead: { engine: "agy", mode: "safe" } });
  assert.ok(await v.loadSettings());
  assert.deepEqual(v.leadBase.argv, ["agy"]);
});

test("an added agent leads through director-acp, with its instructions in a private file", async t => {
  const f = fixture(t), v = f.view();
  otherLeads(f);
  f.save({ lead: { engine: "acp:opencode", model: "deep", mode: "safe" } });
  assert.ok(await v.loadSettings(), v.settingsError);
  await v.loadPrompts();
  const file = f.data + "/lead-prompts/s.event.md";
  f.ok(...v.leadArgv());
  await v.launchLead(v.owned.lead, "-session 1", f.cx);
  const start = ["run", "opencode", "--model", "deep", "--mode", "safe", "--prompt-file", file];
  assert.deepEqual(f.records().map(r => r.args), [start, [...start, "--resume=-session 1"]]);
  const told = readFileSync(file, "utf8"), short = readFileSync(f.mod + "/lead/SHORT.md", "utf8").trim();
  assert.ok(told.startsWith(`You are the Director lead for ${f.folder}.`) && told.includes(`${f.mod}/lead/SHORT.md`));
  assert.equal(told.split(short).length, 2); // the playbook once, whole
  assert.doesNotMatch(told, /{{|LEAD\.md/); // nothing left to fill in, and nothing that sends it to the full playbook
  assert.match(told.slice(told.indexOf(short) + short.length), /Now do only this:[^]*Greet the user[^]*End your turn[^]*$/); // the last thing it reads
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(v.leadArgv("x")[2], /_lead resume '.*' '.*' acp:opencode; .*--resume=x'\n/);
  assert.doesNotMatch(v.leadArgv("x")[2], /_lead start|--wrapper/); // director-acp itself begins again when it must
});

test("an added agent whose table names no short playbook, or whose file is missing, reads LEAD.md", async t => {
  const f = fixture(t), v = f.view(), file = f.data + "/lead-prompts/s.event.md";
  otherLeads(f);
  f.save({ lead: { engine: "acp:opencode" } });
  rmSync(f.mod + "/lead/SHORT.md");
  assert.ok(await v.loadSettings(), v.settingsError);
  await v.loadPrompts();
  assert.ok(readFileSync(file, "utf8").startsWith(`Start ${f.folder} ${f.mod}/lead/LEAD.md`));
});

test("a lead chosen while the tab is open gets its file, and none starts without it", async t => {
  const f = fixture(t), v = f.view();
  otherLeads(f);
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  assert.equal(v.prompts.eventFile, null);
  f.save({ lead: { engine: "acp:opencode" } });
  assert.ok(await v.loadSettings());
  assert.ok(v.prompts.eventFile);
  rmSync(f.data + "/lead-prompts", { recursive: true });
  writeFileSync(f.data + "/lead-prompts", "in the way");
  await v.loadPrompts();
  assert.match(f.ok(...v.leadArgv()), /^Director: the lead was not started\. Its instructions could not be written/m);
  assert.deepEqual(f.records(), []);
});

test("only an agent of lead/engines.json can be saved as the lead", async t => {
  const f = fixture(t), v = f.view();
  otherLeads(f);
  for (const [engine, ok] of [["claude", true], ["codex", true], ["agy", true], ["acp:goose", true], ["opencode", false], ["constructor", false]]) {
    f.save({ lead: { engine } });
    assert.equal(await v.loadSettings(), ok, engine);
  }
});

// An added agent's lead, as the pane, the terminal and the files of Director show it.
async function acpLead(t, lead = {}) {
  const f = fixture(t), v = f.view(), other = otherLeads(f);
  f.save({ lead: { engine: "acp:opencode", ...lead } });
  other.leads({ t: { engine: "acp:opencode", started_at: 1 } });
  other.live({ engine: "acp:opencode", session: "ses_1" });
  Object.assign(f.pane, { app: "director-acp", program: { key: "python3" } });
  assert.ok(await v.loadSettings(), v.settingsError);
  await v.loadPrompts();
  Object.assign(v, { settingsRev: 0, leadFolder: () => f.folder, engineName: () => "OpenCode" });
  return { ...f, v, ...other };
}

test("an added agent restarts on the conversation read before it stops", async t => {
  const f = await acpLead(t), { v } = f;
  // director-acp deletes the file when it ends.
  f.probe.afterKeys = () => rmSync(f.data + "/acp/live/t.json");
  await f.restart(v);
  assert.deepEqual(f.sent.map(a => a[0]), ["keys", "send"]);
  assert.equal(f.records().at(-1).args.at(-1), "--resume=ses_1");
  assert.equal(v.notice, null);
  // The same conversation comes back after a restart of the computer.
  const saved = JSON.parse(readFileSync(v.sessionPath(), "utf8"));
  assert.deepEqual([saved.engine, saved.session_id, saved.account], ["acp:opencode", "ses_1", undefined]);
  assert.equal(await v.savedLeadSession(v.owned.lead), "ses_1");
});

test("an added agent without a conversation starts one, and is left alone when its file cannot be read", async t => {
  const f = await acpLead(t);
  f.live({ engine: "acp:opencode", session: null });
  await f.restart(f.v);
  assert.doesNotMatch(f.records().at(-1).args.join(" "), /--resume/);
  const g = await acpLead(t);
  rmSync(g.data + "/acp/live/t.json");
  await g.restart(g.v);
  assert.deepEqual(g.sent, []);
  assert.match(g.v.notice, /session could not be read/);
});

test("an added agent that stopped or waits for a sign-in can be restarted, another lead in error cannot", async t => {
  const tries = async ({ v, term, cx }, status = "error") => {
    v.restartLead(cx, "test");
    term.status = status;
    for (let i = 0; i < 4; i++) { await cx.sleep(500); v.checkRestart(cx); }
    await cx.task;
  };
  for (const [status, sent] of [["error", ["keys", "send"]], [{ state: "blocked", kind: "auth" }, ["keys", "send"]], [{ state: "blocked" }, []]]) {
    const f = await acpLead(t);
    await tries(f, status);
    assert.deepEqual(f.sent.map(a => a[0]), sent);
  }
  const g = fixture(t), v = g.view();
  assert.ok(await v.loadSettings());
  g.pane.program = { key: "claude" };
  await tries({ ...g, v });
  assert.deepEqual(g.sent, []);
});

test("an Antigravity lead restarts with a new conversation, without a warning", async t => {
  const f = fixture(t), v = f.view();
  otherLeads(f);
  f.save({ lead: { engine: "agy" } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  f.pane.program = { key: "antigravity" };
  await f.restart(v);
  assert.deepEqual(f.sent.map(a => a[0]), ["keys", "send"]);
  assert.match(f.records().at(-1).args.at(-1), /run `director-dev context`|LEAD\.md/);
  assert.equal(f.records().at(-1).args.at(-2), "-i");
  assert.equal(v.notice, null);
});

test("Director says what keeps the lead from working, once, and never changes Wake on events", async t => {
  const f = await acpLead(t, { watch: false }), { v, term, cx } = f, before = readFileSync(f.state, "utf8");
  const said = () => { v.sayLeadTrouble(cx); return v.notice; };
  term.status = "idle";
  assert.match(said(), /needs Wake on events to lead.*Settings → Automation/);
  v.notice = null; // dismissed
  assert.equal(said(), null);
  term.status = { state: "blocked", kind: "auth", app: "director-acp" };
  assert.match(said(), /needs you to sign in/);
  term.status = "error";
  assert.match(said(), /stopped.*Restart lead/);
  v.notice = "Something else";
  term.status = "idle";
  assert.equal(said(), "Something else");
  v.notice = null;
  assert.match(said(), /Wake on events/);
  f.save({ lead: { engine: "acp:opencode" } });
  assert.ok(await v.loadSettings());
  assert.equal(said(), null);
  assert.match(before, /"watch":false/);
  // Claude Code and Codex wait for their devs themselves.
  f.save({ lead: { engine: "claude", watch: false } });
  assert.ok(await v.loadSettings());
  Object.assign(f.pane, { app: "claude-code", program: { key: "claude" } });
  assert.equal(said(), null);
});

test("an added agent is known by leads.json, and its conversation is saved while it runs", async t => {
  const f = await acpLead(t), { v, cx } = f;
  f.leads({ t: { engine: "acp:goose", started_at: 2 } }); // another agent took its place in this terminal
  f.live({ engine: "acp:goose", session: "ses_2" });
  const turn = async () => { v.followAcpLead(cx); await cx.task; await cx.sleep(4000); };
  await turn();
  const saved = () => JSON.parse(readFileSync(v.sessionPath(), "utf8"));
  assert.deepEqual([saved().engine, saved().session_id], ["acp:goose", "ses_2"]);
  f.live({ engine: "acp:goose", session: "ses_3" });
  await turn();
  assert.equal(saved().session_id, "ses_3");
  Object.assign(f.pane, { app: "claude-code", program: { key: "claude" } });
  f.live({ engine: "acp:goose", session: "ses_4" });
  await turn();
  assert.equal(saved().session_id, "ses_3");
});

test("an event wakes an added agent and Antigravity", async t => {
  const f = await acpLead(t), { v, term, pane, cx } = f;
  const wake = async app => {
    Object.assign(term, { status: { state: "idle", app }, turn: 3, program: { key: "x" } });
    pane.app = app;
    v.eventIdle = null;
    v.eventLead();
    for (let i = 0; i < 4; i++) { await cx.sleep(500); v.eventLead(); }
    const idle = v.eventLead();
    assert.ok(idle, app);
    return v.sendIdleLead(idle, "Director: event").catch(error => error.message);
  };
  pane.typed = [];
  assert.equal(await wake("director-acp"), true);
  v.ticketSent = null;
  assert.equal(await wake("antigravity"), true);
  assert.deepEqual(pane.typed, ["Director: event", "Director: event"]);
});

test("Exit quits an added agent's lead, and never another agent that took its place", async t => {
  const f = await acpLead(t), { v, term, cx } = f, req = { target: v.owned.lead, folder: f.folder };
  v.exitCurrent = () => true;
  term.status = { state: "idle", app: "antigravity" };
  await assert.rejects(f.quitLead(v, req, "acp:opencode", cx));
  assert.deepEqual(f.sent, []);
  term.status = { state: "idle", app: "director-acp" };
  await f.quitLead(v, req, "acp:opencode", cx);
  assert.deepEqual(f.sent, [["keys", "t", "ctrl+c", "ctrl+c"]]);
});

test("after Exit, a lead without a conversation waits for Start lead once, then starts by itself again", async t => {
  const f = await acpLead(t), { v, cx } = f, req = { target: v.owned.lead, folder: f.folder };
  const saved = view => existsSync(view.sessionPath()) ? JSON.parse(readFileSync(view.sessionPath(), "utf8")) : null;
  v.exitCurrent = () => true;
  v.leadStatus = async () => ({ engine: "acp:opencode", session_id: null, account: null });
  await f.rememberExit(v, req, "acp:opencode"); // it still waited for a sign-in
  assert.deepEqual([saved(v).engine, saved(v).reopen, saved(v).session_id], ["acp:opencode", true, undefined]);
  f.live({ engine: "acp:opencode", session: "ses_1" });
  await v.acpSession("t", "acp:opencode");
  await f.rememberExit(v, req, "acp:opencode");
  assert.deepEqual([saved(v).reopen, saved(v).session_id], [true, "ses_1"]);
  f.save({ lead: { engine: "agy" } });
  assert.ok(await v.loadSettings());
  for (const engine of ["agy", null]) { // running, or already back at its shell
    await f.rememberExit(v, req, engine);
    assert.deepEqual([saved(v).engine, saved(v).reopen, saved(v).session_id], ["agy", true, undefined]);
  }
  // The tab opens again: Start lead begins a new conversation and takes the mark away, unless the lead did not start.
  Object.assign(f.pane, { app: null, program: { shell: true } });
  v.afterExit = saved(v);
  f.pane.failSend = true;
  v.startInShell(v.owned.lead, false, cx);
  await cx.task;
  assert.equal(saved(v).reopen, true);
  assert.ok(v.afterExit);
  f.pane.failSend = false;
  v.startInShell(v.owned.lead, false, cx);
  await cx.task;
  assert.equal(f.records().at(-1).args.at(-2), "-i");
  assert.equal(saved(v), null);
  assert.equal(v.afterExit, null);
});

test("in the middle of a sign-in, Restart and Exit press Ctrl+C twice more, once", async t => {
  const auth = { state: "blocked", kind: "auth", app: "director-acp" };
  const signingIn = async stays => {
    const f = await acpLead(t);
    // The first pair only goes back to the question.
    let pairs = 0;
    f.probe.afterKeys = term => {
      if (++pairs > 1 && !stays) return;
      f.pane.program = { key: "python3" };
      term.status = auth;
    };
    f.term.foreground = { pid: 42, argv: ["/bin/bash", "-i"] };
    return f;
  };
  for (const [stays, sent] of [[false, ["keys", "keys", "send"]], [true, ["keys", "keys"]]]) {
    const f = await signingIn(stays), { v, cx, term } = f;
    v.restartLead(cx, "test");
    term.status = auth;
    for (let i = 0; i < 4; i++) { await cx.sleep(500); v.checkRestart(cx); }
    await cx.task;
    assert.deepEqual(f.sent.map(a => a[0]), sent);
    if (stays) assert.match(v.notice, /did not return to its shell/);
  }
  const f = await signingIn(false), { v, cx, term } = f;
  v.exitCurrent = () => true;
  v.verifiedShell = () => f.pane.program.shell === true;
  term.status = auth;
  await f.quitLead(v, { target: v.owned.lead, folder: f.folder }, "acp:opencode", cx);
  assert.deepEqual(f.sent, [["keys", "t", "ctrl+c", "ctrl+c"], ["keys", "t", "ctrl+c", "ctrl+c"]]);
});

test("the terminal of an added agent's lead has the agent's name, unless the user named it", async t => {
  const f = await acpLead(t), { v, pane } = f;
  v.nameLead();
  assert.equal(pane.name, "OpenCode");
  pane.program = { shell: true }; // it ended
  v.nameLead();
  assert.equal(pane.name, "");
  pane.program = { key: "python3" };
  pane.name = "My lead";
  v.nameLead();
  assert.equal(pane.name, "My lead");
  Object.assign(pane, { name: undefined, app: "claude-code", program: { key: "claude" } });
  v.nameLead();
  assert.equal(pane.name, undefined);
});
