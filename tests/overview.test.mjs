// node --test tests/overview.test.mjs — Overview: the headers, the rows of the devs, the Brief and dev notes.
import test from "node:test";
import { palette } from "../mods/director/director.js";
import assert from "node:assert/strict";
import { host, state, shell, space, watchHost, ui, turnPage, statusHost, settledTab, elapse, settle, hold, updateHost } from "./helpers/panes.mjs";

const LEAD_VIEW = { "lead-brief": "director-lead-view-0", "lead-terminal": "director-lead-view-1" };

test("lead summary and headers share cached defaults until live model and effort arrive", async () => {
  const h = host(), calls = [];
  h.files[state] = JSON.stringify({ projects: { "/project": {
    dev: { engine: "claude", multi_account: { enabled: true, ack_at: "today" },
      agents: { codex: { account: "/agent" } } },
  } } });
  const { view, pane } = await h.main();
  pane.program = shell;
  const header = h.init({ ...space, part: "head", slot: "lead" });
  await h.drain();
  h.exec = (cmd, args) => {
    if (cmd === "test") return { code: 0 };
    calls.push([args[3], args[5]]);
    const model = args[5] === "default" ? "Opus 5.5" : "GPT Agent";
    return { code: 0, stdout: JSON.stringify({ model, effort: args[5] === "/live" ? "low" : "high" }) };
  };
  const render = copy => {
    h.labels.length = 0;
    if (copy === view) copy.render(h.cx);
    else copy.renderHead(palette("dark"), h.cx);
    return h.labels;
  };
  assert.ok(render(header).includes("Claude Code · Default · Default"));
  render(view);
  await h.drain();
  render(view);
  assert.match(h.tips["director-start"], /model Opus 5\.5$/);
  assert.ok(render(header).includes("Claude Code · Opus 5.5 · high"));
  assert.deepEqual(calls, [["claude", "default"]]);
  const status = { engine: "claude", model_default: "Sonnet 5", effort: "default" };
  view.live.batch = { lead: pane.terminal, status: { [pane.terminal]: status } };
  assert.ok(render(header).includes("Claude Code · Sonnet 5 · high"));
  Object.assign(status, { model_label: "Haiku", effort: "max" });
  assert.ok(render(header).includes("Claude Code · Haiku · max"));

  h.terms.push({ address: "t2", state: "live", labels: {
    "director.project": "/project", "director.role": "dev", "director.engine": "codex",
  } });
  const feed = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  render(feed);
  await h.drain();
  const tip = words => { h.tooltips.length = 0; render(feed); return h.tooltips.some(tip => tip.includes(words)); };
  assert.ok(render(feed).some(text => text.endsWith("GPT Agent")) && tip("Reasoning: high · "));
  view.live.batch.status.t2 = { engine: "codex", account: { dir: "/live" }, model_default: "GPT Live" };
  assert.ok(render(feed).some(text => text.endsWith("GPT Live")) && tip("Reasoning: Default · "));
  await h.drain();
  assert.ok(tip("Reasoning: low · "));
  assert.deepEqual(calls, [["claude", "default"], ["codex", "/agent"], ["codex", "/live"]]);
});

async function briefHost() {
  const { h, view, term, tick, events } = await watchHost();
  h.visible = true;
  events.length = 0;
  h.panes.push({ tab: "tab", pane: "header", mod: "director", name: "Tech lead" });
  const head = h.init({ ...space, part: "head", slot: "lead" });
  await h.drain();
  const render = () => {
    h.labels.length = 0;
    head.renderHead(ui, h.cx);
    return [...h.labels];
  };
  const select = async id => {
    h.clicks[LEAD_VIEW[id]]({}, h.cx);
    view.syncLeadView(h.cx);
    await h.drain();
    render();
  };
  view.syncLeadView(h.cx);
  render();
  return { h, view, head, term, tick, render, select };
}

test("Brief defaults to Terminal, remembers the project, and only resizes/refocuses the same pane", async () => {
  const { h, view, render, select, term } = await briefHost();
  assert.equal(h.controls["director-lead-view-1"].aria_selected, true);
  assert.equal(h.controls["director-head-lead"].h, 36);
  assert.ok(!render().includes("Open terminal"));
  const before = JSON.stringify(term);
  h.calls.length = 0;
  await select("lead-brief");
  assert.ok(render().includes("Open terminal"));
  view.syncLeadView(h.cx);
  view.syncLeadView(h.cx);
  assert.deepEqual(h.calls.map(([cmd, { direction, px }]) => [cmd, direction, px]),
    [["pane.resize", "down", 3000], ["pane.resize", "up", 12]]);
  assert.equal(h.storage["director.brief./project"], "1");
  assert.equal(h.controls["director-lead-view-0"].aria_selected, true);
  assert.equal(h.controls["director-head-lead"].h, 36);
  const reopened = h.init(space);
  await h.drain();
  reopened.syncLeadView(h.cx);
  assert.equal(reopened.live.brief.root, "/project");
  reopened.project = "/second";
  reopened.syncLeadView(h.cx);
  assert.equal(reopened.live.brief, null);
  reopened.project = "/project";
  reopened.syncLeadView(h.cx);
  assert.equal(reopened.live.brief.root, "/project");
  h.clicks["lead-open"]({}, h.cx);
  reopened.syncLeadView(h.cx);
  reopened.syncLeadView(h.cx);
  assert.equal(h.storage["director.brief./project"], "0");
  assert.equal(h.calls.at(-1)[1].px, 46);
  assert.ok(h.calls.some(([cmd]) => cmd === "pane.focus"));
  assert.ok(h.calls.every(([cmd, args]) => ["pane.resize", "pane.focus"].includes(cmd) && args.pane === "lead"));
  assert.equal(JSON.stringify(term), before);
  assert.equal(view.owned.lead.terminal, term.address);
  assert.deepEqual(h.keys, []);
});

test("Brief names the lead, and sends to the terminal for a conversation it cannot read", async () => {
  const { h, view, render, select } = await briefHost();
  await select("lead-brief");
  const files = { turns: [{ role: "assistant", text: "Checking" }], handoff: { text: "Review next" } };
  Object.assign(view.live.brief, { synced: h.now, transcriptEngine: "claude", files });
  assert.ok(render().some(words => words.startsWith("Claude Code")));
  Object.assign(view.live.brief, { engine: "acp:opencode", transcriptEngine: undefined, files: { ...files, turns: [] } });
  assert.ok(render().includes("Open the terminal to read the conversation."));
  view.live.brief.engine = "codex";
  assert.ok(!render().includes("Open the terminal to read the conversation."), "Codex is only late");
});

test("Brief attributes evidence and opens the linked decision without assuming a merge or sending", async () => {
  const { h, view, render, select } = await briefHost();
  await select("lead-brief");
  const decision = { id: "D-1", question: "Include headers?", status: "open", revision: 2,
    linked_tickets: ["T-1"], recommended: "Yes", why: "Keeps columns", options: [] };
  Object.assign(view.live.brief, { synced: h.now, transcriptEngine: "codex",
    files: { turns: [{ role: "user", text: "Check CSV" }, { role: "assistant", text: "Checking" }],
      checks: { slug: "csv", passed: 3, failed: 1, unknown: 0 }, handoff: { text: "Review next" } },
    tickets: [{ id: "T-1", status: "review", title: "CSV", decisions: [decision], ci: { state: "passed", revision: "abcdef123" } },
      { id: "T-2", title: "Docs", status: "blocked", waiting_on: ["T-1"] }, { id: "T-3", status: "done", title: "Tests" }] });
  const text = render().join(" | ");
  for (const token of ["Codex", "Check CSV", "Checking", "Last sync", "T-1 · CI abcdef1", "CI passed", "csv · report.json",
    "3 passed · 1 failed", "lead-state.md", "Review next", "T-2 · Board", "Waiting for T-1 · Docs", "Include headers?"])
    assert.ok(text.includes(token), token);
  assert.doesNotMatch(text, /merged|approval/i);
  view.live.brief.tickets[0].comments = [{ by: "lead", text: "Nothing merged. Waiting for your approval." }];
  assert.match(render().join(" "), /Nothing merged.* T-1 · Lead comment/);
  h.clicks["lead-brief-D-1"]({}, h.cx);
  assert.equal(view.asked.id, "D-1");
  h.git = () => ({ code: 0, stdout: "worktree /project\nbranch refs/heads/main\n\n" });
  h.exec = (_, args) => args[1] === "board" ? { code: 0, stdout: JSON.stringify({ tickets: [
    { ...view.live.brief.tickets[0], assignee: "dev", created_at: "2026-01-01" }] }) } : { code: 1 };
  await turnPage(h, view);
  assert.equal(view.page, "decisions");
  assert.equal(view.decisions.selected, "D-1");
  assert.equal(view.asked, null);
  assert.deepEqual(h.keys, []);
});

test("Brief quotes results from the ten latest closed tickets, with every open ticket and decision", async () => {
  const { view, render, select } = await briefHost();
  await select("lead-brief");
  const closed = Array.from({ length: 100 }, (_, i) => ({ id: "T-" + (i + 1), title: "Old", status: i % 2 ? "done" : "canceled",
    updated_at: "2026-01-01T10:" + String(i % 60).padStart(2, "0") + ":0" + Math.floor(i / 60) + "Z",
    ci: { state: "passed", revision: "abcdef123" }, comments: [{ by: "lead", text: "Merged locally." }] }));
  const latest = [...closed].sort((a, b) => a.updated_at < b.updated_at ? 1 : -1).slice(0, 10);
  const oldest = closed.find(t => t.id === "T-1");
  oldest.decisions = [{ id: "D-1", question: "Keep the export?", status: "open", revision: 1,
    linked_tickets: ["T-1"], recommended: "Yes", why: "Used daily", options: [] }];
  const open = { id: "T-200", title: "CSV", status: "review", updated_at: "2025-01-01T10:00:00Z", ci: { state: "passed", revision: "abcdef123" } };
  const rows = tickets => {
    view.live.brief.tickets = tickets;
    return render().filter(s => /^T-\d+ · (CI|Lead comment)/.test(s));
  };
  view.live.brief.files = {};
  const all = rows([open, ...closed]);
  assert.deepEqual(all.filter(s => s.startsWith("T-200 ")), ["T-200 · CI abcdef1"]);
  assert.deepEqual(new Set(all.slice(1).map(s => s.split(" ")[0])), new Set(latest.map(t => t.id)));
  assert.equal(all.length, 21);
  assert.ok(render().includes("Keep the export?"));
  assert.deepEqual(rows([open, ...closed.filter(t => latest.includes(t))]), all);
});

for (const submit of ["enter", "button"]) test("Brief " + submit + " queues verbatim, shares the idle guard and sends once", async () => {
  const { h, head, view, select, tick, term, render } = await briefHost();
  await select("lead-brief");
  term.status = "working";
  const message = "  Review 'CSV' & check é 🐈  ";
  head.composer.type(message);
  await tick(4);
  assert.deepEqual(h.keys, []);
  if (submit === "enter") head.composer.submit({}, h.cx);
  else h.clicks["lead-send"]({}, h.cx);
  assert.equal(head.composer.value(), "");
  assert.ok(render().includes("Queued"));
  await tick(5);
  term.status = "idle";
  await tick(3);
  assert.deepEqual(h.keys, []);
  await tick(4);
  assert.equal(h.keys.length, 1);
  assert.deepEqual([...h.keys[0]], ["send", term.address, message]);
  assert.ok(render().includes("Sent"));
  assert.ok(view.ticketSent);
  assert.ok(!JSON.stringify([h.storage, h.published]).includes("Review"));
});

test("Brief drops queued input when the lead changes and never types into a shell", async () => {
  const { h, term, head, select, tick, render } = await briefHost();
  await select("lead-brief");
  head.composer.type("hello");
  head.composer.submit({}, h.cx);
  term.foreground = { pid: 987 };
  await tick(5);
  assert.match(render().join(" "), /Not sent/);
  term.program = shell;
  head.composer.type("echo test");
  head.composer.submit({}, h.cx);
  await tick(6);
  assert.equal(head.composer.value(), "echo test");
  assert.deepEqual(h.keys, []);
});

test("Brief protects leading dashes and lets the user restore a failed send without retrying", async () => {
  const { h, head, select, tick, term, render } = await briefHost();
  await select("lead-brief");
  h.hc = () => ({ code: 1 });
  head.composer.type("--help");
  head.composer.submit({}, h.cx);
  await tick(12);
  assert.equal(h.keys.length, 1);
  assert.deepEqual([...h.keys[0]], ["send", term.address, "--", "--help"]);
  assert.match(render().join(" "), /unconfirmed/);
  h.clicks["lead-restore"]({}, h.cx);
  assert.equal(head.composer.value(), "--help");
  await tick(5);
  assert.equal(h.keys.length, 1);
});

test("Brief composer clears drafts and drops pending messages when the lead changes project", async () => {
  const { h, head, term, view, select, tick } = await briefHost();
  await select("lead-brief");
  head.composer.type("First project");
  head.composer.submit({}, h.cx);
  head.composer.type("Unfinished draft");
  term.labels = { "director.project": "/another-project" };
  assert.ok(view.followProject(h.cx));
  await h.drain();
  h.tick(500, 2);
  await tick(6);
  assert.equal(head.composer.value(), "");
  assert.equal(view.live.message, null);
  assert.deepEqual(h.keys, []);
});

test("closing the dev notes releases its text field", async () => {
  const h = host();
  h.exec = () => ({ code: 0, stdout: "/notes" });
  const view = h.init({ ...space, part: "inbox", slug: "dev-a", label: "A" });
  await h.drain();
  let released = 0;
  view.directorInputs.get("director-note").release = () => { released++; };
  await view.close(h.cx);
  assert.equal(released, 1);
});

test("the context tooltip names a limit only when director-status gives one", async () => {
  const h = host(), { view, pane } = await h.main();
  const head = h.init({ ...space, part: "head", slot: "lead" });
  await h.drain();
  head.headW = 900;
  const tip = (context) => {
    view.live.batch = { lead: pane.terminal, status: { [pane.terminal]: { engine: "claude", context } } };
    h.tooltips.length = 0;
    head.renderHead(ui, h.cx);
    return h.tooltips.find(text => /^Context:/.test(text));
  };
  // 10k of a real 400k reads 3%: the two figures alone would name 330k.
  assert.equal(tip({ used: 10000, window: 1000000, percent: 3 }), "Context: 10k / 1M tokens");
  assert.equal(tip({ used: 45000, window: 1000000, percent: 11 }), "Context: 45k / 1M tokens");
  assert.equal(tip({ used: 45000, window: 1000000, percent: 11, limit: 400000 }),
    "Context: 45k / 1M tokens\n11% of about 400k, the limit behind Claude Code's own percentage");
});

test("a narrow header names the lead's agent when its model does not fit, and keeps the state alone after that", async () => {
  const h = host(), { view, pane } = await h.main();
  const head = h.init({ ...space, part: "head", slot: "lead" });
  await h.drain();
  view.live.batch = { lead: pane.terminal, status: { [pane.terminal]: { engine: "agy", model_label: "Gemini Helium (High)", effort: "high", state: "idle" } } };
  const status = view.live.batch.status[pane.terminal];
  const at = width => {
    head.headW = width;
    h.labels.length = 0;
    head.renderHead(ui, h.cx);
    return h.labels.filter(text => /Antigravity|Gemini/.test(text)).join();
  };
  assert.equal(at(900), "Antigravity · Gemini Helium · high");
  assert.equal(at(360), "Gemini Helium · high");
  assert.equal(at(310), "Antigravity");
  assert.equal(at(260), "");
  assert.ok(h.labels.includes("Idle"));
  // The width of a small window: the name does not come and go with each turn.
  status.mode = "yolo";
  h.terms.find(term => term.address === pane.terminal).status = { state: "working" };
  assert.equal(at(337), "Antigravity");
  assert.ok(h.labels.includes("Working"));
});

test("a late lookup keeps the last known values instead of blanking the header, until they are known again", async () => {
  const h = host();
  const full = { engine: "claude", session_id: "one", model: "opus", context: { used: 10, window: 100, percent: 10 }, limits: [], state: "idle" };
  const empty = { engine: null, session_id: null, model: null, context: null, limits: null, state: null, late: true };
  let answer = full;
  const at = statusHost(h, { lead: () => ({ "t-lead": answer }) });
  const { view } = await settledTab(h);
  await elapse(h, 5000);
  const status = () => JSON.parse(JSON.stringify(view.statusOf("t-lead")));
  const next = async (now) => { answer = now; const n = at("lead").length; while (at("lead").length === n) await elapse(h, 500); await h.drain(); };
  assert.deepEqual(status(), full);
  const drawn = h.published.filter(([key]) => key === "director.rev").length;
  for (let i = 0; i < 2; i++) { await next(empty); assert.deepEqual(status(), full); }
  assert.equal(h.published.filter(([key]) => key === "director.rev").length, drawn, "nothing new to draw");
  await next({ ...empty, engine: "claude", context: { used: 20, window: 100, percent: 20 } });
  assert.deepEqual(status(), { ...full, context: { used: 20, window: 100, percent: 20 } });
  // Another session or engine shares nothing with the last one.
  await next({ ...empty, engine: "claude", session_id: "two" });
  assert.equal(status().model, null);
  await next(full);
  await next({ ...empty, engine: "codex" });
  assert.equal(status().context, null);
  // Without the mark, unknown is the answer.
  await next(full);
  const { late, ...unknown } = empty;
  await next(unknown);
  assert.deepEqual(status(), unknown);
});

test("the Dev Team cards start the ticket command only when a ticket changed", async () => {
  const h = host(), path = "/project/.director/tickets.json";
  const ticket = { id: "T-1", title: "First", status: "doing", assignee: "dev", dev: "one", created_at: "2026-01-01T00:00:00Z", paused_at: "2026-01-01T00:00:00Z" };
  h.files[path] = JSON.stringify({ tickets: [ticket] });
  let boards = 0;
  h.exec = (_, args) => {
    if (args[1] !== "board") return;
    boards++;
    return { code: 0, stdout: JSON.stringify({ root: "/project", path, tickets: JSON.parse(h.files[path]).tickets }) };
  };
  await h.main();
  const feed = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  const titles = () => feed.reviewState().cards.tasks.map(t => t.title).join();
  const poll = async (n) => { for (let i = 0; i < n; i++) { h.now += 2000; feed.pollDevCards(h.cx); await h.drain(); } };
  await poll(3);
  assert.equal(titles(), "First");
  boards = 0;
  await poll(30);
  assert.ok(boards <= 3, `${boards} commands in an idle minute`);
  h.files[path] = JSON.stringify({ tickets: [{ ...ticket, title: "Renamed" }] });
  await poll(1);
  assert.equal(titles(), "Renamed", "a change shows at the next check");
});

test("a Dev Team header closed while it reads the tickets never leaves the next one without cards", async () => {
  const h = host();
  h.exec = (_, args) => args[1] === "board" ? { code: 0, stdout: JSON.stringify({ root: "/project", tickets: [] }) } : undefined;
  await h.main();
  const feeds = [0, 1].map(() => h.init({ ...space, part: "head", slot: "feed" }));
  await settle(h);
  const read = hold(h, args => args[1] === "board");
  for (const feed of feeds) feed.scoped(() => feed.pollDevCards(h.cx));
  await settle(h);
  assert.equal(read.held.length, 1);
  await feeds[0].close(h.cx);
  read.release();
  await settle(h);
  assert.ok(!feeds[1].readingCards);
  assert.equal(feeds[1].reviewState().cards.root, "/project");
});

test("a view closed while it reads an account's defaults leaves them to the next draw", async () => {
  const h = await updateHost(), asks = args => args[0]?.endsWith("director-status") && args[1] === "defaults";
  const exec = h.exec;
  let asked = 0;
  h.exec = (cmd, args) => asks(args) ? (asked++, { code: 0, stdout: "{}" }) : exec(cmd, args);
  h.now += 600000;
  const work = hold(h, asks), feed = h.init({ ...space, part: "head", slot: "feed" });
  await settle(h);
  feed.render(h.cx);
  await settle(h);
  const lost = work.held.length;
  assert.ok(lost > 0, "the header asks for the defaults");
  await feed.close(h.cx);
  work.release();
  await settle(h);
  asked = 0;
  const next = h.init({ ...space, part: "head", slot: "feed" });
  await settle(h);
  next.render(h.cx);
  await settle(h);
  assert.equal(asked, lost);
});

test("with Files closed the feed includes tickets waiting in the queue", async () => {
  const h = host(), path = "/project/.director/tickets.json";
  const ticket = { id: "T-1", title: "Queue me", status: "todo", assignee: "dev", notify_lead: "new", created_at: "2026-01-01T00:00:00Z" };
  h.files[path] = JSON.stringify({ tickets: [ticket] });
  h.exec = (_, args) => {
    if (args[1] === "board") return { code: 0, stdout: JSON.stringify({ root: "/project", path, tickets: [{ ...ticket, notify_queued: args.includes("--queue") }] }) };
  };
  await h.main();
  const feed = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  h.now += 2000;
  feed.pollDevCards(h.cx);
  await h.drain();
  assert.equal(feed.reviewState().cards.tasks[0]?.queueTip, "Waiting for the lead to pick it up");
});

test("Tab brings each line of the Brief into view: it is a direct child of what scrolls", async () => {
  const { h, view, head, render, select } = await briefHost(), went = [];
  await select("lead-brief");
  const decision = n => ({ id: "D-" + n, question: `Question ${n}?`, status: "open", revision: 1, linked_tickets: ["T-1"], recommended: "Yes", why: "", options: [] });
  Object.assign(view.live.brief, { synced: h.now, files: { turns: [] }, tickets: [{ id: "T-1", status: "blocked", title: "CSV", decisions: [decision(1), decision(2)] }] });
  head.briefScroll = { scroll_to_item: i => went.push(i), release() {} };
  h.keyUps = [];
  assert.ok(render().includes("Question 2?"));
  for (const up of h.keyUps) up({ key: "tab" }, h.cx);
  assert.deepEqual(went, went.map((_, i) => i));
  assert.ok(went.length >= 5, `two titles, two questions and what waits: ${went.length}`);
});
