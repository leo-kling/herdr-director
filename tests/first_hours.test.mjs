// What someone reads in their first hours: a narrow window, a lead that is not started, a restart. The real mod on a fake host.
import test from "node:test";
import assert from "node:assert/strict";
import { elapse, host, openPage, settledTab, shell, space, ui, watchHost } from "./helpers/panes.mjs";

const drawn = (h, draw) => { h.labels.length = 0; draw(); return [...h.labels]; };

test("a notice without room keeps its short name, and its full words one click away", async () => {
  const h = host(), { view, lead } = await settledTab(h);
  lead.pane.program = shell;
  view.needsConsent = () => true;
  view.barWidth = 1164; // a window of 1440 px with Herdr's sidebar
  assert.ok(drawn(h, () => view.renderBar(ui, h.cx)).includes("No Git"));
  h.updatesStore.latest = "0.1.5"; // a second notice takes some of that room
  assert.ok(drawn(h, () => view.renderBar(ui, h.cx)).includes("2"), "no room for a name: how many there are");
  assert.match(h.tips["director-notice"], /not a Git repository.*, and 1 more/s);
  view.barWidth = 1230;
  const labels = drawn(h, () => view.renderBar(ui, h.cx));
  assert.ok(labels.includes("+1") && labels.includes("No Git"), labels.join());
  assert.match(h.tips["director-notice"], /not a Git repository/);
});

test("an empty team says what can be done now: wait, start the lead, or give it a goal", async () => {
  const h = host(), { lead } = await settledTab(h), head = h.init({ ...space, part: "head", slot: "feed" });
  await h.drain();
  const words = () => drawn(h, () => head.renderHead(ui, h.cx)).join(" ");
  assert.match(words(), /0 devs.*No dev running Give the lead a first goal/);
  lead.pane.program = shell;
  assert.match(words(), /Start the lead first/);
  const terms = h.terms;
  await null; // another turn
  h.terms = []; // Herdr has just started: the panes are there, not their terminals
  assert.doesNotMatch(words(), /0 devs|No dev running/);
  assert.match(words(), /Loading…/);
  await null;
  h.terms = terms;
  assert.match(words(), /No dev running/);
});

test("the bar does not say Setting up while a page holds the layout back", async () => {
  const h = host(), { view } = await settledTab(h);
  view.builtAt = h.now;
  view.barWidth = 2000;
  const bar = () => drawn(h, () => view.render(h.cx));
  bar();
  view.ensure(true, h.cx);
  assert.ok(view.building && bar().includes("Setting up…"));
  await openPage(h, view, "chat");
  assert.ok(view.building && !bar().includes("Setting up…"));
});

test("the side panel takes a third of a narrow window at most", async () => {
  for (const [width, px] of [[424, 117], [724, 217], [1164, 320], [60, 0]]) {
    const h = host(), { view } = await settledTab(h);
    h.panes.push({ pane: "files", tab: "tab", mod: "director", name: "Inspector" });
    view.setFilesWanted(true);
    view.barWidth = width;
    view.measureWindow = () => {};
    view.ensure(true, h.cx);
    await elapse(h, 20000);
    const [, last] = h.calls.filter(([name, args]) => name === "pane.resize" && args.pane === "files" && args.direction === "left").at(-1) ?? [];
    assert.equal(last?.px, px, `${width} px`);
  }
});

test("a message that cannot leave says why", async () => {
  const h = host(), { view, lead } = await settledTab(h), said = text => {
    view.composer = { value: () => text, set_value() {} };
    view.composerFolder = view.live.folder;
    view.submitMessage(h.cx);
    return view.live.message.status;
  };
  view.live.brief = { target: { terminal: "t-lead", created: lead.term.created_ms }, engine: "claude" };
  assert.equal(said("two\nlines"), "Not sent · write it on one line");
  lead.term.program = shell;
  assert.equal(said("hello"), "Not sent · the lead is not running");
  lead.term.program = null;
  view.live.brief.target.created = 1;
  assert.equal(said("hello"), "Not sent · lead changed");
  view.live.brief.target.created = lead.term.created_ms;
  assert.equal(said("hello"), "Queued");
});

test("a look at the project that fails leaves the message already in the bar", async () => {
  const { h, view, tick } = await watchHost(), answer = h.exec, said = "Restart cancelled. The lead quit. Use Start lead.";
  let fails = true, gone = false;
  h.exec = (cmd, args) => cmd === "test" ? { code: gone ? 1 : 0 } : fails && args[0].endsWith("/director-watch") ? { code: 1, stderr: "timed out" } : answer(cmd, args);
  view.notice = said;
  await tick(12);
  assert.equal(view.notice, said);
  fails = false;
  await tick(12);
  assert.equal(view.notice, said);
  fails = gone = true;
  await tick(12);
  assert.match(view.notice, /^Folder not found/, "nothing works without it");
});

test("a project folder that is gone is named in the bar until it is back", async () => {
  const { h, view, tick } = await watchHost(), answer = h.exec;
  const seen = [];
  let gone = true;
  h.exec = (cmd, args) => cmd === "test" ? { code: gone ? 1 : 0 } : args[0].endsWith("/director-watch") ? { code: 1, stderr: "No such file" } : answer(cmd, args);
  await tick(12);
  assert.equal(view.notice, "Folder not found: /project. Put it back, or open another folder.");
  view.barWidth = 1100;
  assert.ok(drawn(h, () => view.renderBar(ui, h.cx)).includes("No folder"));
  gone = false;
  await tick(12);
  assert.equal(view.notice, "Cannot check project events. Retrying…", "another fault of the same command");
  // Never "Cannot…": its short name, or the icon alone. The full words stay in the tooltip.
  for (let width = 720; width <= 1440; width += 20) {
    view.barWidth = width;
    const labels = drawn(h, () => view.renderBar(ui, h.cx));
    assert.ok(!labels.some(words => words.startsWith("Cannot") && words.endsWith("…") && !words.endsWith("Retrying…")), width + ": " + labels.join());
    seen.push(["No sync", view.notice].find(words => labels.includes(words)) ?? "icon");
    assert.equal(h.tips["director-notice"], view.notice);
  }
  assert.deepEqual([...new Set(seen)], ["icon", "No sync", view.notice]);
  h.exec = answer;
  await tick(12);
  assert.equal(view.notice, null);
});

test("hundreds of tickets that wait for a slot do not make Dev team draw hundreds of rows, and no live dev is left out", async () => {
  const h = host(), { view } = await settledTab(h), head = h.init({ ...space, part: "head", slot: "feed" });
  const ticket = i => ({ id: "T-" + (i + 1), title: "Ticket " + i, status: "todo", pending: "queued", queueTip: "Waiting for a dev slot" });
  for (let i = 0; i < 25; i++) h.terms.push({ address: "d" + i, created_ms: i, state: "live", status: "working", argv: [],
    labels: { "director.role": "dev", "director.project": "/project", "director.task": "Dev " + i, "director.slug": "x" + i } });
  await h.drain();
  await null;
  const draw = count => {
    head.reviewState().cards = { root: "/project", progress: {}, reviews: [], numbers: {}, tasks: Array.from({ length: count }, (_, i) => ticket(i)) };
    const labels = drawn(h, () => head.renderHead(ui, h.cx));
    return { labels, tickets: labels.filter(label => /^Ticket \d/.test(label)).length };
  };
  const { labels, tickets } = draw(250);
  assert.equal(tickets, 20);
  assert.equal(labels.filter(label => /^Dev \d+$/.test(label)).length, 25);
  assert.ok(labels.includes("230 more on the Board") && labels.includes("250"), "the header still counts them all");
  h.clicks["director-more-waiting"]({}, h.cx);
  await h.drain();
  assert.equal(view.page, "board");
  assert.ok(draw(20).tickets === 20 && !drawn(h, () => head.renderHead(ui, h.cx)).some(label => /more on the Board/.test(label)));
});

test("Team names the lead's agent at once, before the list of agents has loaded", async () => {
  const h = host(), { view } = await h.main();
  view.engineRows = () => new Promise(() => {}); // a slow Mac: a Python process looks for each agent
  view.goTo("team", h.cx);
  view.pollRules(h.cx);
  for (let i = 0; i < 20; i++) await null;
  assert.equal(view.teamRules ?? null, null);
  const { engine } = view.roles().lead, rules = view.teamPageRules(h.cx);
  assert.equal(rules.lead.engine, engine);
  assert.match(rules.lead.label, new RegExp("^" + view.engineName(engine)));
  assert.equal(rules.engines, undefined, "the rest still says it loads");
  view.board.root = "/other";
  assert.equal(view.teamPageRules(h.cx).lead, null, "never the lead of another project");
});
