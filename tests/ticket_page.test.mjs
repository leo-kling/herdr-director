// The open ticket (page, sheet over the Board, side panel) and the new ticket, with a fake Herdr host.
import test from "node:test";
import assert from "node:assert/strict";
import { descendants, earlier, host, ticket, today } from "./ticket-host.js";

const QUEUE = "/app/data/director/ticket-queue.json";
const worker = { name: "dr-fix", state: "live", status: "working", address: "t2", labels: { "director.role": "dev", "director.project": "/repo",
  "director.task": "Fix login", "director.slug": "fix", "director.instance": "first" } };
const start = async (items, { layout = "board", open, peek, ...options } = {}) => {
  const h = host(options);
  h.items = items;
  await h.open(layout);
  if (open) { peek ? h.part.peekTicket(open, h.cx) : h.part.openTicket(open, h.cx); await h.render(); }
  return h;
};
const reread = async (h, items) => { h.items = items; h.part.refresh(h.cx); await h.render(); };
// What the CLI got for the change number n, without the arguments every change has.
const sent = (h, name) => h.commands.filter(args => args[2] === name).map(args => args.slice(3));
const some = [ticket(1, "todo", { detail: "Details" }), ticket(2, "todo"), ticket(3, "doing", { priority: "high" })];

test("a ticket opens in place of the Board with its place in the list, and J and K go to its neighbours", async () => {
  const h = await start(some, { open: "T-1" });
  assert.ok(h.has("Board", "T-1", "Task 1", "Details", "1 / 3", "Activity"));
  assert.deepEqual(h.cards(), []);
  await h.key("j");
  assert.equal(h.part.current.id, "T-2");
  assert.ok(h.has("2 / 3", "Add a description…"));
  await h.key("k", "k");
  assert.equal(h.part.current.id, "T-1", "the first one has none before it");
  await h.key("escape");
  assert.equal(h.part.current, null);
  assert.equal(h.cards().length, 3);
});

test("the properties are a column in a wide window and buttons under the title in a narrow one", async () => {
  const wide = await start(some, { open: "T-1" });
  assert.ok(wide.elements.has("ticket-properties") && wide.has("Set priority", "Add label", "Set estimate", "Add a ticket", "Code change"));
  const narrow = await start(some, { open: "T-1", width: 700 });
  assert.ok(!narrow.elements.has("ticket-properties") && narrow.clicks.has("tickets-set-status"));
});

test("a long estimate wraps between its two times, and the whole pair stays on its edit button", async () => {
  for (const width of [700, 1300]) {
    const h = await start([ticket(1, "doing", { estimate_min: 45, pace: { late: 1, total_min: 75, first_min: 45 } })], { open: "T-1", width });
    const button = h.elements.get("tickets-set-estimate"), pair = "1 h 15 min, first 45 min";
    assert.equal(button.accessibility_label, "Estimate: " + pair);
    assert.deepEqual(descendants(button).filter(node => /min/.test(node.text)).map(node => [node.text, Boolean(node.wrap || node.truncate)]), [["1 h 15 min,", false], ["first 45 min", false]]);
    await h.menu("tickets-set-estimate", "1 h");
    assert.deepEqual(h.writes(), [["T-1", "--estimate", "60"]]);
  }
});

test("the ticket shows the same branch it copies", async () => {
  const h = await start([ticket(1, "doing", { dev: "auth-refactor" })], { open: "T-1" });
  const button = h.elements.get("ticket-branch");
  await h.tap("ticket-branch");
  assert.deepEqual(h.copied, ["director/auth-refactor"]);
  assert.ok(descendants(button).some(node => node.text === h.copied[0] && node.wrap && !node.font_family), "written like the other values, on the same column");
  assert.equal(button.accessibility_label, "Copy " + h.copied[0]);
});

test("Space shows a sheet over the Board that follows the cursor, Enter opens the page", async () => {
  const h = await start([ticket(1, "todo"), ticket(2, "todo")]);
  await h.key("down", "space");
  assert.deepEqual([h.part.current.id, h.part.current.peek], ["T-1", true]);
  assert.ok(h.elements.has("ticket-sheet") && h.cards().length === 2);
  await h.key("down");
  assert.equal(h.part.current.id, "T-2");
  await h.key("space");
  assert.equal(h.part.current, null);
  await h.key("space", "enter");
  assert.deepEqual([h.part.current.id, h.part.current.peek], ["T-2", false]);
});

test("a letter opens the menu of a property and the choice is saved alone, at once", async () => {
  const h = await start(some, { open: "T-1" });
  await h.key("s");
  await h.pick("tickets-set-status", "In review");
  await h.menu("tickets-set-priority", "High");
  await h.menu("tickets-set-estimate", "45 min");
  await h.menu("tickets-set-kind", "Investigation");
  await h.menu("tickets-set-owner", "You");
  assert.deepEqual(h.writes(), [["T-1", "--status=review"], ["T-1", "--priority", "high"], ["T-1", "--estimate", "45"],
    ["T-1", "--kind=investigation"], ["T-1", "--member=none", "--assignee=user"]]);
});

test("Depends on is a list of the other tickets, and its links open them", async () => {
  const h = await start([ticket(1, "todo"), ticket(2, "todo", { depends_on: ["T-1"], waiting_on: ["T-1"] }), ticket(3, "todo", { depends_on: ["T-2"] })], { open: "T-2" });
  assert.ok(h.has("Needs", "Task 1", "Needed by", "Task 3"));
  h.part.openPageMenu("tickets-set-depends", h.cx);
  await h.render();
  assert.ok(!h.choices("tickets-set-depends").some(label => label.startsWith("T-2")), "never itself");
  await h.key("escape");
  await h.menu("tickets-set-depends", h.choices("tickets-set-depends")[0] ?? "T-1 Task 1");
  assert.deepEqual(h.writes(), [["T-2", "--depends-on=none"]]);
  await h.tap("ticket-blocks-T-3");
  assert.equal(h.part.current.id, "T-3");
});

test("a dependency that the Board leaves out still has its title and status", async () => {
  const h = host();
  h.items = [ticket(2, "todo", { depends_on: ["T-5"] })];
  h.omitted = { "T-5": { title: "Discarded", status: "canceled" } };
  await h.open("board");
  h.part.openTicket("T-2", h.cx);
  await h.render();
  assert.ok(h.has("T-5", "Discarded"));
  await h.tap("ticket-waits-T-5");
  assert.equal(h.part.current.id, "T-5");
});

test("the title and the description are edited in place and saved when the field is left", async () => {
  const h = await start(some, { open: "T-1" });
  await h.key("e");
  assert.equal(h.field("ticket-title").value(), "Task 1");
  h.field("ticket-title").set_value(" New\n title ");
  h.field("ticket-title").submit();
  await h.render();
  await h.tap("ticket-edit-detail");
  h.field("ticket-detail").set_value("One\nTwo\n");
  h.field("ticket-detail").blur();
  await h.render();
  assert.deepEqual(h.writes(), [["T-1", "--title=New title"], ["T-1", "--detail=One\nTwo"]]);
  assert.equal(h.part.current.editing, null);
});

test("Esc leaves an edit without saving it, an empty title is refused and the same text saves nothing", async () => {
  const h = await start(some, { open: "T-1" });
  await h.key("e");
  await h.type("ticket-title", "Other");
  await h.key("escape");
  assert.ok(h.has("Task 1") && h.part.current);
  await h.key("e");
  await h.type("ticket-title", "  ");
  await h.key("mod-enter");
  assert.equal(h.toast(), "A ticket needs a title");
  await h.key("e", "mod-enter");
  assert.deepEqual(h.writes(), []);
});

test("a text that is only looked at is not saved, also with two spaces or a last empty line", async () => {
  const h = await start([ticket(1, "todo", { title: "Two  spaces here", detail: "Line one\n" })], { open: "T-1" });
  for (const [id, open] of [["ticket-title", () => h.key("e")], ["ticket-detail", () => h.tap("ticket-edit-detail")]]) {
    await open();
    h.field(id).blur();
    await h.render();
  }
  assert.deepEqual(h.writes(), []);
});

test("a ticket whose texts were damaged by hand still opens, with the others", async () => {
  const h = await start([ticket(1, "todo", { comments: "none", detail: { text: "x" } }), ticket(2, "todo", { comments: {}, detail: "Fine" })], { open: "T-1" });
  assert.ok(h.has("Task 1"));
  await h.show("T-2");
  assert.ok(h.has("Task 2", "Fine"));
});

test("two labels that differ by an accent stay two labels", async () => {
  const label = name => ({ name, color: "#112233" });
  const h = await start([ticket(1, "todo", { labels: [label("resume")] }), ticket(2, "todo", { labels: [label("résumé")] })]);
  h.part.list.focus("T-2", h.cx);
  await h.key("l");
  await h.render();
  h.part.directorMenu.input.set_value("RÉSUMÉ");
  await h.render();
  assert.ok(!h.has('Create "RÉSUMÉ"') && h.has("résumé"));
});

test("a text that could not be saved stays on the page until it is edited again or discarded", async () => {
  const h = await start(some, { open: "T-1" });
  h.saveError = "Disk full";
  await h.tap("ticket-edit-detail");
  h.field("ticket-detail").set_value("Mine");
  h.field("ticket-detail").blur();
  await h.render();
  assert.ok(h.has("Details", "Your description was not saved"));
  await h.key("e");
  h.field("ticket-title").set_value("My title");
  await h.key("mod-enter");
  assert.ok(h.has("Your title was not saved", "Your description was not saved"));
  const unsaved = () => h.part.texts.filter(([, words]) => words).map(([key, words]) => key.split("\n")[1] + words);
  assert.deepEqual(unsaved(), ["T-1MineMy title"], "an update asks first");
  await h.tap("ticket-unsaved-title-drop");
  h.saveError = null;
  await h.key("j", "k");
  assert.ok(!h.has("Your title was not saved"));
  await h.tap("ticket-unsaved-detail-edit");
  assert.equal(h.field("ticket-detail").value(), "Mine");
  h.field("ticket-detail").blur();
  await h.render();
  assert.deepEqual(unsaved(), [], "saved, even before the ticket is read again");
  await reread(h, [{ ...some[0], detail: "Mine" }, some[1], some[2]]);
  assert.ok(h.has("Mine") && !h.has("Your description was not saved"));
});

test("a text changed by someone else meanwhile is not overwritten without a yes", async () => {
  const h = await start(some, { open: "T-1" });
  await h.tap("ticket-edit-detail");
  h.field("ticket-detail").set_value("Mine");
  await reread(h, [{ ...some[0], detail: "Theirs", history: [{ at: today, by: "lead", field: "detail", from: "Details", to: "Theirs" }] }, some[1], some[2]]);
  assert.equal(h.field("ticket-detail").value(), "Mine", "a new read does not touch the field");
  h.field("ticket-detail").blur();
  await h.render();
  assert.deepEqual(h.writes(), []);
  assert.match(h.toast(), /Lead/);
  assert.ok(h.has("Theirs", "Your description was not saved"));
});

test("a comment is sent with the queue, and what is typed stays with its ticket until then", async () => {
  const h = await start(some, { open: "T-1" });
  await h.key("m");
  await h.type("ticket-comment", "  --hello\nworld ");
  await h.key("escape");
  await h.key("j");
  assert.equal(h.field("ticket-comment").value(), "");
  await h.key("k");
  assert.equal(h.field("ticket-comment").value(), "  --hello\nworld ");
  h.saveError = "Try again";
  await h.tap("ticket-send");
  assert.match(h.toast(), /Not sent: Try again/);
  assert.equal(h.field("ticket-comment").value(), "  --hello\nworld ");
  h.saveError = null;
  h.field("ticket-comment").submit({ secondary: true });
  await h.render();
  assert.deepEqual(sent(h, "comment").at(-1), ["T-1", "--root", "/repo", "--by", "user", "--json", "--queue", QUEUE, "--", "--hello\nworld"]);
  assert.equal(h.field("ticket-comment").value(), "");
  assert.ok(!h.clicks.has("ticket-send"), "nothing to send");
});

test("Blocked and Canceled ask why on the page, and closing a ticket at work asks first", async () => {
  const h = await start([ticket(1, "doing", { dev: "fix", assignee: "dev" })], { open: "T-1" });
  await h.menu("tickets-set-status", "Blocked");
  assert.deepEqual(h.writes(), []);
  h.field("tickets-reason").set_value("Waiting for the key");
  h.field("tickets-reason").submit();
  await h.render();
  assert.deepEqual(h.writes(), [["T-1", "--comment=Waiting for the key", "--status=blocked"]]);
  const live = await start([ticket(1, "doing", { dev: "fix", assignee: "dev" })], { open: "T-1" });
  live.terminals.push(worker);
  await live.menu("tickets-set-status", "Done");
  assert.deepEqual(live.writes(), []);
  assert.ok(live.has(/keeps running|still (running|working)/));
});

test("the activity is one list of changes and comments, the oldest first and the older ones on demand", async () => {
  const at = minutes => new Date(Date.parse(today) - minutes * 60000).toISOString();
  const history = [{ at: at(60), by: "lead", field: "assignee", from: "lead", to: "dev" }, { at: at(59), by: "lead", field: "member", from: null, to: "mia" },
    { at: at(40), by: "user", field: "priority", from: null, to: "low" }, { at: at(39), by: "user", field: "priority", from: "low", to: "high" },
    { at: at(20), by: "user", field: "estimate_min", from: 5, to: 30 }, { at: at(19), by: "user", field: "estimate_min", from: 30, to: 5 },
    { at: at(10), by: "dev", field: "depends_on", from: [], to: ["T-2"] }];
  const comments = [{ at: at(50), by: "bot", text: "Imported note" }, { at: at(5), by: "dev", text: "Missing key" }];
  const h = await start([ticket(1, "todo", { created_at: earlier, history, comments })], { open: "T-1" });
  const lines = h.labels.slice(h.labels.indexOf("Activity") + 1).filter(label => !/ago$|^·|^Dec 18$/.test(label));
  assert.deepEqual(lines.slice(0, 7), ["Lead created it", "Lead gave it to mia", "bot", "Imported note", "You set its priority to High", "Dev made it wait for T-2", "Dev"]);
  assert.ok(!h.has(/estimated/), "a change taken back is not worth a line");
  const long = await start([ticket(1, "todo", { comments: Array.from({ length: 30 }, (_, i) => ({ at: at(30 - i), by: "user", text: "Note " + i })) })], { open: "T-1" });
  assert.ok(long.has("Show 10 earlier", "Note 29") && !long.has("Note 9"));
  await long.tap("ticket-earlier");
  assert.ok(long.has("Note 0"));
});

test("the side panel too says why a ticket is blocked, not the last thing said about it", async () => {
  const h = await start([ticket(1, "blocked", { history: [{ at: earlier, by: "lead", field: "status", from: "doing", to: "blocked" }],
    comments: [{ at: earlier, by: "lead", text: "Waiting for a quote" }, { at: today, by: "lead", text: "Reminder" }] })], { layout: "panel", open: "T-1" });
  assert.equal(h.labels.filter(label => label === "Waiting for a quote").length, 2, "the notice and the comment");
  assert.equal(h.labels.filter(label => label === "Reminder").length, 1);
});

test("Pause, Resume and Force now are in the menu of the ticket", async () => {
  const h = await start([ticket(1, "doing", { dev: "fix", assignee: "dev" }), ticket(3, "todo", { paused_at: today, priority: "now" })], { open: "T-1" });
  h.terminals.push(worker);
  h.part.openPageMenu("tickets-more", h.cx);
  await h.render();
  assert.ok(!h.choices("tickets-more").includes("Open"), "it is open");
  await h.key("escape");
  await h.menu("tickets-more", "Pause");
  assert.ok(h.commands.some(args => args[0] === "hc" && args[1] === "interrupt"));
  h.part.openTicket("T-3", h.cx);
  await h.render();
  h.part.openPageMenu("tickets-more", h.cx);
  await h.render();
  assert.ok(h.choices("tickets-more").includes("Resume") && !h.choices("tickets-more").includes("Force now"));
});

test("a report is read on the page and its go is a second click", async () => {
  const h = await start([ticket(1, "review", { kind: "investigation", dev: "fix" })], { layout: "panel" });
  await h.show("T-1");
  await h.click("T-1-report");
  assert.deepEqual(h.editor, { path: "/repo/.director/runs/fix/audit.md", ctx: { root: "/repo", folder: "/repo", space: "s" } });
  await h.click("T-1-implement");
  assert.deepEqual(sent(h, "implement"), []);
  await h.click("T-1-confirm-implement");
  assert.deepEqual(sent(h, "implement"), [["T-1", "--root", "/repo", "--confirm", "snapshot", "--queue", QUEUE]]);
  h.items = [{ ...h.items[0], paused_at: today }];
  await h.open("panel");
  await h.show("T-1");
  assert.ok(!h.clicks.has("director-tickets-T-1-implement"));
});

test("a CI target can be set and replaced, and only GitHub's https checks open", async () => {
  const revision = "a".repeat(40), link = "https://github.com/acme/shop/actions/runs/312";
  const ci = { revision, pr: "https://github.com/acme/shop/pull/42", state: "failed", checked_at: today, failures: [{ id: 8, name: "Unit tests", link }, { id: 9, name: "Other", link: "file:///tmp/evil" }] };
  const h = await start([ticket(1, "review", { ci, dev: "fix" })], { open: "T-1" });
  assert.ok(h.has("CI failed", "Unit tests"));
  await h.tap("ticket-check-8");
  assert.equal(h.commands.at(-1).at(-1), link);
  assert.ok(!h.clicks.has("ticket-check-9"));
  await h.tap("ticket-ci");
  await h.type("ticket-ci-sha", " ");
  assert.ok(!h.clicks.has("ticket-ci-save"), "a target is replaced, not removed");
  await h.type("ticket-ci-sha", "b".repeat(40));
  await h.tap("ticket-ci-save");
  assert.ok(h.writes()[0].includes("--ci-revision=" + "b".repeat(40)));
});

test("a CI target typed while the tickets cannot be read stays", async () => {
  const h = await start([ticket(1, "review", { dev: "fix" })], { open: "T-1" });
  await h.tap("ticket-ci");
  await h.type("ticket-ci-sha", "b".repeat(40));
  h.part.error = "timed out";
  h.field("ticket-ci-sha").submit();
  await h.render();
  assert.deepEqual(h.writes(), []);
  assert.equal(h.field("ticket-ci-sha").value(), "b".repeat(40));
  h.part.error = null;
  h.field("ticket-ci-sha").submit();
  await h.render();
  assert.equal(h.writes().length, 1);
});

test("a link to another tracker opens on a click, and only https", async () => {
  const link = url => [ticket(1, "todo", { external: { provider: "linear", id: "x", key: "ENG-12", url, synced_at: today } })];
  const h = await start(link("https://linear.app/acme/issue/ENG-12"), { open: "T-1" });
  await h.tap("ticket-external");
  assert.deepEqual(h.opened, ["https://linear.app/acme/issue/ENG-12"]);
  assert.ok(!(await start(link("file:///etc/passwd"), { open: "T-1" })).elements.has("ticket-external"));
  assert.ok(!(await start(some, { open: "T-1" })).elements.has("ticket-external"));
});

test("the page has the request with what is known of it, and a click opens it", async () => {
  const request = { host: "gitlab", number: 8, url: "https://gitlab.com/acme-shop/web/-/merge_requests/8", own: false, author: "mia", state: "open", head: "a", checks: "pending",
    review: "approved", conflict: false, unread: 1, at: today, size: { files: 1, added: 3, removed: 0 } };
  for (const width of [1300, 600]) {
    const h = await start([ticket(1, "review", { request })], { open: "T-1", width });
    assert.ok(h.has("MR !8"));
    await h.tap("ticket-request");
    assert.deepEqual(h.opened, [request.url]);
    if (width === 1300) assert.ok(h.has("By mia · 1 file, +3 −0 · Checks running · Approved · 1 unread"));
  }
});

// A message from Discord with a reply that waits for the user.
const outside = { provider: "discord", connection: "team", channel: "general", author: "Sam", url: "https://discord.com/channels/1/2/3", may: "answer", state: "draft" };
const privateItem = (more = {}) => ({ connection: "team", provider: "discord", channel: "1", channel_name: "general", thread: "1", may: "answer", revision: 2, state: "draft", sent: [],
  messages: [{ id: "m1", author: { id: "2", name: "Sam", bot: false }, text: "Is the **shop** open?", at: today, url: outside.url, files: [] }], draft: { text: "Yes, until 18:00.", at: today }, ...more });
const talking = async (items, options = {}, a2a = outside) => {
  const h = host(options);
  h.items = [ticket(1, "todo", { title: "Answer Sam in #general", a2a }), ticket(2, "todo")];
  h.a2a = { [h.a2aPath("/repo")]: JSON.stringify({ version: 1, root: "/repo", revision: 1, connections: [], items }) };
  await h.open("board");
  return h;
};

test("a ticket from outside has its badge on the Board, and says when its reply waits for the user", async () => {
  const h = await talking({ "T-1": privateItem() });
  assert.ok(h.has("A2A Draft"), h.labels.join("\n"));
  assert.ok(h.has(/A reply waits for you/) || h.tips.some(tip => /A reply waits for you/.test(tip)), h.tips.join("\n"));
  const quiet = await talking({}, {}, { ...outside, state: "sent" });
  assert.ok(quiet.has("A2A") && !quiet.has(/A reply waits for you/));
  assert.ok(!(await talking({}, {}, { ...outside, provider: "irc" })).has("A2A"), "a field that cannot be read draws nothing");
});

test("the page of a ticket from outside has the conversation as plain text, and sends the reply that is read", async () => {
  for (const width of [1300, 600]) {
    const h = await talking({ "T-1": privateItem() }, { width });
    await h.show("T-1");
    assert.ok(h.has("Conversation", "Is the **shop** open?", "Yes, until 18:00.", "Not sent yet"), h.labels.join("\n"));
    await h.tap("ticket-a2a");
    assert.deepEqual(h.opened, [outside.url]);
    assert.deepEqual(h.a2aCalls, [], "reading runs nothing");
    await h.tap("a2a-T-1-send");
    assert.ok(h.a2aCalls.some(call => call.includes("send") && call.includes("--if-revision=2")));
  }
});

test("Esc leaves the field of a reply and keeps its words, and an edited reply is unsaved work", async () => {
  const h = await talking({ "T-1": privateItem() });
  await h.show("T-1");
  await h.tap("a2a-T-1-edit");
  await h.type("a2a-reply-T-1", "Yes, until 19:00.");
  assert.ok(h.part.texts.some(([, words]) => words === "Yes, until 19:00."));
  h.part.directorTyping = "a2a-reply-T-1";
  await h.key("escape");
  assert.equal(h.part.current?.id, "T-1");
  assert.equal(h.field("a2a-reply-T-1").value(), "Yes, until 19:00.");
});

test("a ticket that cannot be read says so, and one that leaves the Board stays open", async () => {
  const h = await start(some, { open: "T-99" });
  assert.ok(h.has("T-99 cannot be read"));
  await h.key("escape");
  h.part.openTicket("T-1", h.cx);
  await h.render();
  await reread(h, null);
  assert.ok(h.has("Task 1", /^Cannot read tickets/) && !h.clicks.has("ticket-edit-title") && !h.clicks.has("ticket-send"));
});

test("the teammate is chosen with the owner, once the project has a team", async () => {
  const h = host();
  h.items = [ticket(2, "todo", { assignee: "dev" })];
  h.teams = { [h.teamPath("/repo")]: JSON.stringify({ revision: 1, members: [{ id: "mia", name: "Mia", role: "Frontend" }, { id: "sam", name: "Sam", active: false }], retired: [] }) };
  await h.open("panel");
  h.now += 40000;
  h.part.poll(h.cx);
  await h.render();
  await h.show("T-2");
  h.part.openPageMenu("tickets-set-owner", h.cx);
  await h.render();
  assert.ok(!h.choices("tickets-set-owner").some(label => label.startsWith("Sam")), "an inactive teammate is not offered");
  await h.key("escape");
  await h.menu("tickets-set-owner", h.choices("tickets-set-owner").find(label => label.startsWith("Mia")) ?? "Mia");
  assert.ok(h.writes()[0].includes("--member=mia"));
});

// ── New ticket ──
const compose = async (items = [], options) => { const h = await start(items, options); h.part.newTicket(h.cx); await h.render(); return h; };

test("a new ticket needs a title, goes to a dev in the backlog and says where it went", async () => {
  const h = await compose();
  h.added = "T-27";
  assert.ok(h.elements.has("ticket-new") && h.has("New ticket", "Backlog", "Dev", "Your lead is not told about the backlog"));
  assert.ok(!h.clicks.has("ticket-new-create"));
  h.field("ticket-new-title").submit();
  await h.render();
  assert.ok(h.has("Write a title first"));
  await h.type("ticket-new-title", "Ship it");
  h.items = [ticket(27, "backlog", { title: "Ship it" })];
  await h.key("mod-enter");
  assert.deepEqual(sent(h, "add").map(args => [args.includes("--status=backlog"), args[args.indexOf("--assignee") + 1], args.slice(-2)]), [[true, "dev", ["--", "Ship it"]]]);
  assert.ok(!sent(h, "add")[0].some(arg => /^--(priority|estimate|depends-on|kind|label|comment)/.test(arg)));
  assert.equal(h.part.draft, null);
  assert.match(h.toast(), /T-27/);
});

test("its properties use the menus of the page, and Now moves it out of the backlog", async () => {
  const h = await compose([ticket(1, "todo")]);
  await h.type("ticket-new-title", "Diagnose");
  await h.menu("ticket-new-priority", "Now");
  assert.equal(h.part.draft.values.status, "todo");
  await h.menu("ticket-new-owner", "You");
  await h.menu("ticket-new-estimate", "1 h");
  await h.tap("ticket-new-create");
  const [args] = sent(h, "add");
  for (const arg of ["--status=todo", "--priority", "now", "user", "60"]) assert.ok(args.includes(arg), arg);
});

test("Blocked takes its reason from the description", async () => {
  const h = await compose();
  await h.type("ticket-new-title", "Pick a provider");
  await h.menu("ticket-new-status", "Blocked");
  assert.ok(!h.clicks.has("ticket-new-create"));
  await h.key("mod-enter");
  assert.ok(h.has("Say why it is blocked in the description"));
  await h.type("ticket-new-detail", "x".repeat(4001));
  await h.key("mod-enter");
  assert.ok(h.has("Keep the comment to 4000 characters or fewer") && !h.has("Say why it is blocked in the description"));
  await h.type("ticket-new-detail", "Waiting for signoff");
  await h.tap("ticket-new-create");
  const [args] = sent(h, "add");
  assert.ok(args.includes("--detail=Waiting for signoff") && args.includes("--comment=Waiting for signoff"));
});

test("Esc keeps what was typed for the next time, and Discard drops it", async () => {
  const h = await compose();
  await h.type("ticket-new-title", "Idea");
  assert.ok(h.part.form, "the project cannot change under it");
  await h.key("escape");
  assert.equal(h.part.draft, null);
  h.part.newTicket(h.cx);
  await h.render();
  assert.ok(h.has("Not created yet: Idea"));
  await h.tap("ticket-new-continue");
  assert.equal(h.field("ticket-new-title").value(), "Idea");
  await h.key("escape");
  h.part.newTicket(h.cx);
  await h.render();
  await h.tap("ticket-new-discard");
  await h.key("escape");
  h.part.newTicket(h.cx);
  await h.render();
  assert.ok(!h.has(/^Not created yet/));
});

test("a refused creation keeps the text, and Create more starts the next one with the same properties", async () => {
  const h = await compose();
  await h.type("ticket-new-title", "One");
  await h.menu("ticket-new-priority", "High");
  h.saveError = "Disk full";
  await h.tap("ticket-new-create");
  assert.ok(h.has("Disk full") && h.field("ticket-new-title").value() === "One");
  h.saveError = null;
  h.part.draft.more = true;
  await h.tap("ticket-new-create");
  assert.equal(h.field("ticket-new-title").value(), "");
  assert.equal(h.part.draft.values.priority, "high");
});

test("what is typed while a comment or a ticket is on its way stays", async () => {
  const h = await start(some, { open: "T-1" });
  await h.type("ticket-comment", "First");
  h.clicks.get("ticket-send")({}, h.cx);
  h.field("ticket-comment").set_value("First and more");
  await h.render();
  assert.equal(sent(h, "comment")[0].at(-1), "First");
  assert.equal(h.field("ticket-comment").value(), " and more");
  // Sent, then away and back before the answer: the words sent are not offered again.
  await h.type("ticket-comment", "Second");
  h.clicks.get("ticket-send")({}, h.cx);
  h.part.openTicket("T-2", h.cx);
  h.part.openTicket("T-1", h.cx);
  await h.render();
  assert.equal(h.field("ticket-comment").value(), "");
  const n = await compose();
  n.added = "T-9";
  n.part.draft.more = true;
  await n.type("ticket-new-title", "One");
  n.clicks.get("ticket-new-create")({}, n.cx);
  n.field("ticket-new-title").set_value("OneTwo");
  await n.render();
  assert.equal(n.field("ticket-new-title").value(), "Two");
  // The dialog closes after one: the start of the next is offered.
  const c = await compose();
  c.added = "T-9";
  await c.type("ticket-new-title", "One");
  c.clicks.get("ticket-new-create")({}, c.cx);
  c.field("ticket-new-title").set_value("OneTwo");
  await c.render();
  assert.equal(c.part.draft, null);
  c.part.newTicket(c.cx);
  await c.render();
  assert.ok(c.has("Not created yet: Two"));
});

test("closing the view keeps a comment and an edit for the next one", async () => {
  const h = await start(some, { open: "T-1" });
  await h.type("ticket-comment", "Half a thought");
  await h.tap("ticket-edit-detail");
  h.field("ticket-detail").set_value("Better words");
  h.part.close();
  await h.open("board", "T-1");
  assert.equal(h.field("ticket-comment").value(), "Half a thought");
  assert.ok(h.has("Your description was not saved"));
  await h.tap("ticket-unsaved-detail-edit");
  assert.equal(h.field("ticket-detail").value(), "Better words");
});

test("a kept ticket outlives another one that is created, kept or typed before Continue", async () => {
  const h = await compose(), again = async () => { h.part.newTicket(h.cx); await h.render(); };
  await h.type("ticket-new-title", "Idea");
  await h.key("escape");
  await again();
  await h.type("ticket-new-title", "Quick one");
  await h.tap("ticket-new-create");
  await again();
  assert.ok(h.has("Not created yet: Idea"), "creating another one does not drop it");
  await h.type("ticket-new-title", "Second idea");
  await h.key("escape");
  await again();
  assert.ok(h.has("Not created yet: Second idea"));
  await h.type("ticket-new-title", "Third");
  await h.tap("ticket-new-continue");
  assert.equal(h.field("ticket-new-title").value(), "Second idea");
  assert.ok(h.has("Not created yet: Third"), "what was typed changes places with it");
  await h.tap("ticket-new-discard");
  assert.ok(h.has("Not created yet: Idea"));
});

// The commands wait until the returned function is called.
const hold = h => { let go; h.hold = new Promise(done => { go = done; }); return async () => { h.hold = null; go(); await new Promise(setImmediate); await h.render(); }; };

test("a comment sent while another one leaves goes after it, also on another ticket", async () => {
  const h = await start(some, { open: "T-1" }), go = hold(h);
  await h.type("ticket-comment", "First");
  await h.key("mod-enter", "mod-enter");
  h.field("ticket-comment").set_value("First and second");
  await h.key("mod-enter");
  h.field("ticket-comment").set_value("First and second, not sent");
  assert.equal(sent(h, "comment").length, 1, "one at a time");
  await h.show("T-2");
  await h.type("ticket-comment", "Elsewhere");
  await h.key("mod-enter");
  await go();
  assert.deepEqual(sent(h, "comment").map(args => [args[0], args.at(-1)]).sort(), [["T-1", "First"], ["T-1", "and second"], ["T-2", "Elsewhere"]]);
  assert.equal(h.field("ticket-comment").value(), "");
  await h.show("T-1");
  assert.equal(h.field("ticket-comment").value(), ", not sent");
});

test("a comment that was not sent keeps the one that waited after it", async () => {
  const h = await start(some, { open: "T-1" }), go = hold(h);
  await h.type("ticket-comment", "First");
  await h.key("mod-enter");
  h.field("ticket-comment").set_value("First and second");
  await h.key("mod-enter");
  h.saveError = "Disk full";
  await go();
  assert.equal(sent(h, "comment").length, 1);
  assert.equal(h.field("ticket-comment").value(), "First and second");
});

test("what was sent as the page closed is not offered again once it is seen on the Board", async () => {
  const at = new Date(Date.parse(today) + 300000).toISOString().replace(/\.\d+/, "");
  for (const saved of [true, false]) {
    const h = await start(some, { open: "T-1" });
    hold(h); // the answer never comes: Herdr drops it with the page
    await h.type("ticket-comment", "On its way");
    await h.key("mod-enter");
    h.part.close();
    h.hold = null;
    if (saved) h.items = [{ ...some[0], comments: [{ at, by: "user", text: "On its way" }] }, ...some.slice(1)];
    await h.open("board", "T-1");
    assert.equal(h.field("ticket-comment").value(), saved ? "" : "On its way");

    const n = await compose(some);
    hold(n);
    await n.type("ticket-new-title", "Gift  cards");
    await n.tap("ticket-new-create");
    n.part.close();
    n.hold = null;
    if (saved) n.items = [...some, ticket(9, "backlog", { title: "Gift cards", created_by: "user", created_at: at })];
    await n.open("board");
    n.part.newTicket(n.cx);
    await n.render();
    assert.equal(n.has("Not created yet: Gift  cards"), !saved);
  }
});

test("a change to several tickets goes on in the next Board of the project", async () => {
  const h = await start(some), before = h.part;
  before.list.checked = new Set(some.map(item => item.id));
  await h.key("p");
  await h.render();
  hold(h); // the first write stays without an answer
  h.pick("tickets-set-priority", "High");
  await new Promise(setImmediate);
  before.close();
  h.hold = null;
  h.commands.length = 0;
  await h.open("board");
  h.part.poll(h.cx);
  await h.render();
  assert.deepEqual(h.writes().map(([id]) => id), ["T-1", "T-2"], "T-3 has it already");
  assert.equal(h.toast(), "2 tickets set to high priority");
});

test("two views that write a ticket each keep theirs, also when the other one is created, and after a restart", async () => {
  const h = await start(some), board = h.part, dialog = h.newPart(), kept = () => [...h.disk.values()].join();
  dialog.poll(h.cx);
  board.newTicket(h.cx);
  dialog.newTicket(h.cx);
  board.directorInputs.get("ticket-new-title").set_value("First");
  dialog.directorInputs.get("ticket-new-title").set_value("Second");
  board.close();
  dialog.close();
  await h.render();
  assert.ok(kept().includes("First") && kept().includes("Second"));
  assert.ok([...h.disk.keys()].every(path => path.startsWith("/app/data/director/drafts/")), "in the private folder");
  const next = await start(some);
  for (const [path, text] of h.disk) next.disk.set(path, text);
  next.added = "T-9";
  next.part.newTicket(next.cx);
  await next.render();
  assert.ok(next.has("Not created yet: Second"));
  await next.type("ticket-new-title", "Third");
  await next.tap("ticket-new-create");
  next.part.newTicket(next.cx);
  await next.render();
  await next.tap("ticket-new-continue");
  await next.tap("ticket-new-create");
  next.part.newTicket(next.cx);
  await next.render();
  assert.ok(next.has("Not created yet: First"));
});

test("a view that closes on its write does not stop the next one, and a file written by someone else is not lost", async () => {
  const h = await start(some), leave = async title => { h.part.newTicket(h.cx); await h.render(); await h.type("ticket-new-title", title); await h.key("escape"); await new Promise(setImmediate); };
  const titles = () => [...h.disk.values()].flatMap(text => JSON.parse(text)).map(draft => draft.title);
  h.deaf = true;
  await leave("First");
  await leave("Second");
  assert.deepEqual(titles(), ["Second", "First"]);
  h.deaf = false;
  h.disk.set([...h.disk.keys()][0], "[]");
  await leave("Third");
  assert.deepEqual(titles(), ["Third", "Second", "First"]);
});

test("tickets kept by an older version are offered, the newest first", async () => {
  const h = await start(some);
  h.storage.set("director.tickets.draft./repo", JSON.stringify({ title: "New", detail: "", values: {}, older: { title: "Old", detail: "", values: {} } }));
  h.part.newTicket(h.cx);
  await h.render();
  assert.ok(h.has("Not created yet: New"));
  await h.tap("ticket-new-discard");
  assert.ok(h.has("Not created yet: Old"));
  await h.tap("ticket-new-discard");
  await h.key("escape");
  h.part.newTicket(h.cx);
  await h.render();
  assert.ok(!h.has(/^Not created yet/));
});

test("a reason that could not be saved is there when it is asked again", async () => {
  const h = await start(some, { open: "T-1" });
  await h.menu("tickets-set-status", "Blocked");
  await h.type("tickets-reason", "Waits for the bank");
  h.part.error = "busy";
  h.draw();
  await h.tap("tickets-reason-send");
  assert.ok(h.part.prompt && !h.writes().length, "it stays open while tickets cannot be read");
  h.part.error = null;
  h.saveError = "Disk full";
  await h.tap("tickets-reason-send");
  h.saveError = null;
  await h.menu("tickets-set-status", "Blocked");
  assert.equal(h.field("tickets-reason").value(), "Waits for the bank");
  await h.tap("tickets-reason-send");
  await reread(h, some);
  await h.menu("tickets-set-status", "Blocked");
  assert.equal(h.field("tickets-reason").value(), "", "saved");
});

test("a comment left in one view shows in another one that had the ticket open before", async () => {
  const h = await start(some, { open: "T-1" }), board = h.part, panel = h.newPart();
  await h.key("escape");
  panel.poll(h.cx);
  await h.render();
  h.part = panel;
  await h.show("T-1");
  await h.type("ticket-comment", "Half a thought");
  panel.close();
  h.part = board;
  await h.show("T-1");
  assert.equal(h.field("ticket-comment").value(), "Half a thought");
  // Both views close with words on the same ticket.
  const other = h.newPart();
  other.poll(h.cx);
  await h.render();
  h.part = other;
  await h.show("T-1");
  await h.type("ticket-comment", "Another one");
  board.close();
  other.close();
  await h.open("board", "T-1");
  assert.equal(h.field("ticket-comment").value(), "Half a thought\n\nAnother one");
});

test("a ticket whose history could not be read is read again", async () => {
  const h = await start(some), read = h.part.readTicket.bind(h.part);
  h.part.readTicket = () => Promise.reject(new Error("timed out"));
  await h.show("T-1");
  assert.ok(h.has(/cannot be read/));
  h.part.readTicket = read;
  h.now += 5000;
  h.part.poll(h.cx);
  await h.render();
  assert.ok(!h.has(/cannot be read/));
});

test("Esc after Edit again leaves the text that was not saved where it was", async () => {
  const h = await start(some, { open: "T-1" });
  h.saveError = "Disk full";
  await h.key("e");
  await h.type("ticket-title", "A better title");
  await h.key("mod-enter");
  await h.tap("ticket-unsaved-title-edit");
  assert.ok(!h.has("Your title was not saved"), "it is in the field");
  await h.key("escape");
  assert.ok(h.has("Your title was not saved"));
  await h.tap("ticket-unsaved-title-edit");
  await h.type("ticket-title", "Task 1");
  await h.key("mod-enter");
  assert.ok(!h.has("Your title was not saved"), "the user put the old one back");
});

test("the next description survives closing the page during creation", async () => {
  const h = await compose(some);
  hold(h);
  await h.type("ticket-new-title", "One");
  await h.type("ticket-new-detail", "First");
  await h.tap("ticket-new-create");
  await h.type("ticket-new-detail", "First and extra");
  h.part.close();
  h.hold = null;
  h.items = [...some, ticket(9, "backlog", { title: "One", detail: "First", created_by: "user", created_at: new Date(h.now).toISOString() })];
  await h.open("board");
  h.part.newTicket(h.cx);
  await h.render();
  await h.tap("ticket-new-continue");
  assert.equal(h.field("ticket-new-detail").value(), " and extra");
});

test("expanding a preview during a read keeps the history", async () => {
  const h = await start(some), read = h.part.readTicket.bind(h.part);
  let release;
  const wait = new Promise(done => { release = done; });
  h.part.readTicket = async id => { await wait; return read(id); };
  h.part.peekTicket("T-1", h.cx);
  h.draw();
  h.part.openTicket("T-1", h.cx);
  release();
  await h.render();
  assert.equal(h.part.current.reading, false);
  assert.equal(h.part.current.full.id, "T-1");
});

for (const status of ["done", "canceled"]) test(`links to a ${status} prerequisite describe the relationship`, async () => {
  const items = [ticket(1, status), ticket(2, "todo", { depends_on: ["T-1"], waiting_on: status === "done" ? [] : ["T-1"] })];
  const h = await start(items, { open: "T-2" });
  assert.ok(h.has("Needs", "Task 1"));
  await h.tap("ticket-waits-T-1");
  assert.ok(h.has("Needed by", "Task 2"));
});

for (const layout of ["board", "list"]) test(`adding under Now starts a To do ticket in the ${layout}`, async () => {
  const h = await start([ticket(1, "todo", { priority: "now" })]);
  h.part.setView({ group: "priority", layout, boardView: layout }, h.cx);
  await h.render();
  if (layout === "board") await h.tap("tickets-column-now-add");
  else {
    h.part.list.width = 900;
    await h.render();
    await h.clickRow("gnow", 890);
  }
  assert.equal(h.part.draft.values.priority, "now");
  await h.type("ticket-new-title", "Fix the build");
  await h.tap("ticket-new-create");
  const args = sent(h, "add")[0];
  assert.ok(args.includes("--status=todo") && args.includes("now"));
});

test("Comment shows the shortcut for the host platform", async () => {
  for (const [platform, tip] of [["macos", "⌘Enter"], ["linux", "Ctrl+Enter"]]) {
    const h = await start(some, { open: "T-1", platform });
    await h.type("ticket-comment", "One");
    assert.equal(h.elements.get("ticket-send").tooltip, tip);
  }
});

test("Tab brings each control of a ticket into view: its row is a direct child of what scrolls", async () => {
  const history = Array.from({ length: 30 }, (_, i) => ({ at: earlier, by: "lead", field: "priority", from: i % 2 ? "low" : "high", to: i % 2 ? "high" : "low" + i }));
  const items = [ticket(1, "doing", { detail: "Details", dev: "fix", depends_on: ["T-2", "T-3"], history }), ticket(2, "todo"), ticket(3, "todo")];
  const follows = (h, area, names) => {
    const { children } = h.elements.get(area), holds = (row, id) => descendants(row).includes(h.elements.get(id)), found = names.map(id => children.findIndex(row => holds(row, id)));
    assert.ok(found.every((row, i) => row > (found[i - 1] ?? -1)), `${area}: ${found}`);
    h.jumps.length = 0;
    for (const row of found) children[row].keyUp({ key: "tab" }, h.cx);
    assert.deepEqual(h.jumps, found);
    return found;
  };
  const wide = await start(items, { open: "T-1" });
  follows(wide, "ticket-scroll", ["ticket-edit-title", "ticket-edit-detail"]);
  const links = follows(wide, "ticket-properties", ["ticket-waits-T-2", "ticket-branch"])[0];
  assert.equal(links, 7, "one row for each property, before the links");
  const narrow = await start(items, { open: "T-1", width: 700 });
  follows(narrow, "ticket-scroll", ["ticket-edit-title", "ticket-edit-detail", "ticket-waits-T-2", "ticket-branch"]);
});
