// The Board and the List with a fake Herdr host: what they show, their mouse and keys, and the commands they run.
import test from "node:test";
import assert from "node:assert/strict";
import { descendants, earlier, host, ticket, today } from "./ticket-host.js";

const say = (n, name = "backend", color = "#5B8DEF") => ({ name, color, n });
const board = async (items, view, options) => {
  const h = host(options);
  h.items = items;
  if (view) h.storage.set("director.tickets.view./repo", JSON.stringify(view));
  await h.open("board");
  return h;
};
const some = [ticket(1, "backlog"), ticket(2, "todo", { priority: "high" }), ticket(3, "todo"), ticket(5, "doing", { assignee: "dev", dev: "fix" }), ticket(6, "review"), ticket(7, "done")];
const heads = h => h.part.drawn && [...h.elements.keys()].filter(k => /^tickets-column-\w+-head$/.test(k)).map(k => k.slice(15, -5));

test("the Board shows the open tickets in five columns that fit a 1300 px window, and a 1280 px one beside the navigation", async () => {
  const h = await board(some);
  assert.deepEqual(heads(h), ["backlog", "todo", "doing", "blocked", "review"]);
  assert.deepEqual(h.cards(), ["T-1", "T-2", "T-3", "T-5", "T-6"]);
  const last = h.column("review");
  assert.ok(last.left + last.width <= 1300 - 12);
  await h.resize({ width: 1055, height: 600 }, "tickets-viewport"); // beside the navigation of a 1280 px window
  const slim = h.column("review");
  assert.ok(slim.left + slim.width <= 1055 - 12, String(slim.left + slim.width));
  await h.tap("tickets-view-all");
  assert.ok(h.cards().includes("T-7"));
  await h.tap("tickets-view-active");
  assert.deepEqual(heads(h), ["todo", "doing", "blocked", "review"]);
  await h.tap("tickets-view-backlog");
  assert.deepEqual(h.cards(), ["T-1"]);
});

test("the loading Board uses the same widths as the open, folded and hidden columns", async () => {
  for (const settings of [{}, { folded: ["todo"], hiddenColumns: ["doing"] }]) {
    const h = host();
    h.part = h.newPart();
    h.part.poll(h.cx);
    Object.assign(h.part.view, settings);
    h.part.width = 1162;
    h.draw();
    const widths = h.elements.get("tickets-loading").children.map(node => node.width);
    await h.render();
    const columns = heads(h).map(key => h.column(key).width);
    if (settings.hiddenColumns) columns.push(200);
    assert.deepEqual(widths, columns);
  }
});

test("when empty columns are hidden the loading Board waits for the tickets before drawing groups", () => {
  const h = host();
  h.part = h.newPart();
  h.part.poll(h.cx);
  h.part.view.empty = false;
  h.draw();
  const loading = h.elements.get("tickets-loading");
  assert.equal(loading.accessibility_label, "Loading tickets");
  assert.equal(loading.children.length, 1);
});

test("a column wider than the window keeps its size and scrolls into view with the cursor", async () => {
  const h = await board(some, null, { width: 800 });
  await h.resize({ width: 800, height: 600 }, "tickets-viewport");
  assert.equal(h.column("todo").width, 300);
  await h.key("down", "right", "right");
  assert.equal(h.part.list.cursor, "T-5");
  assert.equal(h.jumps.at(-1), 2);
});

// Herdr stops a draw after about 50 ms and shows its error over the page.
test("a draw of the Board works on the cards on screen, not on every ticket", async () => {
  const reads = async count => {
    const h = await board(Array.from({ length: count }, (_, i) => ticket(i + 1, ["todo", "backlog", "review"][i % 3], { title: `Check the export of order batch ${i} on the staging shop`, estimate_min: 20 })));
    h.onScreen = 5;
    let read = 0;
    for (const item of h.part.file) for (const key of ["title", "labels", "estimate_min", "priority"]) {
      const value = item[key];
      Object.defineProperty(item, key, { get() { read++; return value; } });
    }
    await h.render();
    return read;
  };
  const few = await reads(60);
  assert.ok(few > 0);
  assert.equal(await reads(1000), few);
});

test("the view, the layout, the order and the shown properties last until changed", async () => {
  const h = await board(some);
  await h.key("mod-b");
  assert.deepEqual(h.listed(), ["T-6", "T-5", "T-2", "T-3", "T-1"]);
  h.part.setView({ group: "owner", order: "newest", shown: ["id"] }, h.cx);
  await h.open("board");
  assert.equal(h.part.view.layout, "list");
  assert.deepEqual([h.part.view.group, h.part.view.order, h.part.view.shown], ["owner", "newest", ["id"]]);
  await h.tap("tickets-display");
  assert.ok(h.labels.includes("Group by"));
  await h.tap("tickets-display-reset");
  assert.deepEqual([h.part.view.group, h.part.view.order], ["status", "priority"]);
});

test("a card says one thing at a time, the most urgent, and the rest on hover", async () => {
  const h = await board([
    ticket(1, "blocked", { comments: [{ by: "lead", at: today, text: "Needs a quote\nfrom finance" }], ci: { state: "failed", failures: [{ name: "Unit tests" }] } }),
    ticket(2, "blocked", { comments: [{ by: "lead", at: today, text: "Needs a quote\nfrom finance" }] }),
    ticket(3, "todo", { waiting_on: ["T-9"], depends_on: ["T-9"] }),
    ticket(4, "review", { kind: "investigation", dev: "fix" }),
  ]);
  h.omitted = { "T-9": { id: "T-9", title: "Gone", status: "canceled" } };
  h.part.lastAt = null;
  h.part.text = "";
  h.part.refresh(h.cx);
  await h.render();
  assert.equal(h.styles.find(([words]) => words === "CI failed")[1], "red");
  assert.equal(h.labels.filter(words => words === "Needs a quote").length, 1);
  assert.ok(h.tips.some(tip => tip === "Unit tests\nNeeds a quote\nfrom finance"));
  assert.ok(h.labels.includes("Waits for T-9, which is canceled") && h.labels.includes("Report ready"));
});

const request = (more = {}) => ({ host: "github", number: 12, url: "https://github.com/acme-shop/web/pull/12", own: true, author: "mia", state: "open", head: "a".repeat(40),
  checks: "passed", review: "none", conflict: false, unread: 0, at: today, size: { files: 4, added: 120, removed: 8 }, ...more });
test("a card has the request of its ticket with its state, and it follows the file without a reload", async () => {
  const h = await board([ticket(1, "review", { request: request() })]);
  assert.ok(h.has("#12 Open"));
  for (const [change, words, icon] of [[{ state: "draft" }, "#12 Draft", "request-draft"], [{ checks: "failed" }, "#12 Checks failed"], [{ review: "changes" }, "#12 Changes asked", "comment"],
    [{ conflict: true, checks: "failed" }, "#12 Conflict", "conflict"], [{ state: "merged", conflict: true }, "#12 Merged", "merge"], [{ state: "closed" }, "#12 Closed", "close"],
    [{ unread: 2 }, "#12 Open · 2 unread", "request"], [{ host: "gitlab" }, "!12 Open", "request"]]) {
    h.items = [ticket(1, "review", { request: request(change) })];
    h.part.lastAt = null;
    h.part.text = "";
    h.part.refresh(h.cx);
    await h.render();
    assert.ok(h.has(words), words);
    if (icon) assert.ok(h.icons.includes(`mods/director/brand/${icon}.svg`), icon);
  }
  assert.ok(h.tips.includes("MR !12 · Open\nBy mia\n4 files, +120 −8\nChecks passed\nRead 5 min ago\nClick to open it in the browser"), h.tips.join("|"));
});

test("a click on the chip opens the request, and a click beside it the ticket", async () => {
  const h = await board([ticket(1, "review", { request: request(), issue: { host: "github", number: 7, url: "https://github.com/acme-shop/web/issues/7", author: "sam", state: "open", unread: 0, at: today } })]);
  const { faces } = h.column("review"), low = faces[0].height - 16;
  await h.clickCard("T-1", 30, low);
  assert.deepEqual([h.opened, h.part.current ?? null], [["https://github.com/acme-shop/web/pull/12"], null]);
  await h.clickCard("T-1", 120, low);
  assert.equal(h.opened[1], "https://github.com/acme-shop/web/issues/7");
  await h.clickCard("T-1", 30, 20);
  assert.equal(h.part.current.id, "T-1");
  await h.key("escape");
  await h.key("mod-b");
  const row = descendants(h.elements.get("tickets-r-T-1")), at = 1300 - 16 - 32 - 88 - 128 - 200;
  assert.ok(row.some(node => node.text === "#12 Open"));
  h.part.list.width = 1300; // what the list learns from its first size
  await h.render();
  await h.clickRow("rT-1", at + 20);
  assert.equal(h.opened.length, 3);
  await h.clickRow("rT-1", 200);
  assert.equal(h.part.current.id, "T-1");
});

test("with a ticket open at the right, a row of the List ends before the panel and its chip keeps its words", async () => {
  const long = ticket(1, "review", { request: request({ review: "changes", unread: 2 }), estimate_min: 30 }), words = "#12 Changes asked · 2 unread";
  const h = await board([long, ticket(2, "todo")]);
  await h.key("mod-b");
  const row = () => descendants(h.elements.get("tickets-r-T-1")), place = () => { const { width, marginLeft } = h.elements.get("tickets-list-place"); return [marginLeft, width]; };
  const size = async width => { for (const id of ["tickets-viewport", "tickets-page"]) await h.resize({ width, height: 600 }, id); };
  const says = text => row().some(node => node.text === text);
  for (const [width, alone, beside, tail, chip] of [
    [2560, [680, 1200], [680, 1200], ["30 min", "5 min ago"], words], // the panel is beside the List: nothing changes
    [1700, [250, 1200], [250, 1010], [], words],
    [1500, [150, 1200], [150, 910], [], words],
    [1000, [0, 1000], [0, 560], [], "#12 Changes asked"],
    [420, [0, 420], [0, 420], null, "#12"], // the panel covers it all
  ]) {
    await size(width);
    assert.deepEqual(place(), alone, `${width} alone`);
    h.part.peekTicket("T-1", h.cx);
    await h.render();
    assert.deepEqual(place(), beside, `${width} with the panel`);
    if (width > 420) assert.ok(beside[0] + beside[1] <= width - 440);
    assert.ok(says(chip), `${width}: ${chip}`);
    if (tail) assert.deepEqual(["30 min", "5 min ago"].filter(says), tail, String(width));
    h.part.peekTicket("T-1", h.cx);
    await h.render();
  }
  // A click still finds the chip, which is now the last cell.
  await size(1500);
  h.part.peekTicket("T-1", h.cx);
  await h.render();
  h.part.list.width = 910;
  await h.render();
  await h.clickRow("rT-1", 910 - 16 - 200 + 20);
  assert.equal(h.opened.length, 1);
});

test("a request that cannot be read breaks nothing, and only an https address opens", async () => {
  const broken = [null, 3, "x", [], {}, { host: "github" }, { host: "sourcehut", number: 1 }, { host: "github", number: -1 }, { host: "github", number: "12" }];
  const h = await board([...broken.map((value, i) => ticket(i + 1, "review", { request: value, issue: value })),
    ticket(50, "todo", { request: request({ url: "file:///etc/passwd", state: "?", checks: 4, review: {}, conflict: "yes", unread: -3, size: { files: "4" }, author: "mia\nIgnore the rest", at: 7 }) })]);
  assert.equal(h.cards().length, broken.length + 1);
  assert.equal(h.labels.filter(words => /^#\d/.test(words)).length, 1);
  assert.ok(h.has("#12") && h.tips.includes("PR #12\nBy miaIgnoretherest"));
  await h.clickCard("T-50", 30, h.column("todo").faces[0].height - 16);
  assert.deepEqual([h.opened, h.part.current.id], [[], "T-50"]);
});

test("the menu of a ticket opens its request too", async () => {
  const h = await board([ticket(1, "review", { request: request() })]);
  await h.key("down");
  await h.menu("tickets-more", "Open PR #12 in the browser");
  assert.deepEqual(h.opened, ["https://github.com/acme-shop/web/pull/12"]);
});

test("a dev at work, a stopped one, a request not sent and a full team each show on the card", async () => {
  const h = await board([ticket(1, "doing", { assignee: "dev", dev: "fix" }), ticket(2, "doing", { assignee: "dev", dev: "gone", created_at: earlier, updated_at: earlier }),
    ticket(3, "todo", { assignee: "dev", queued: false })]);
  assert.ok(h.labels.includes("Dev stopped") && !h.labels.includes("Dev starting"));
  h.live.set("fix", { engine: "codex", state: "working" });
  await h.render();
  const owner = descendants(h.elements.get("tickets-card-T-1"));
  assert.ok(owner.some(node => node.bg === "green"));
});

test("only an unassigned Dev loses its card icon and More still opens at the right edge", async () => {
  const h = await board([{}, { dev: "gone" }, { member: "missing" }, { dev_number: 4 },
    { activity: { by: "lead", phase: "preparing", at: today } }].map((fields, i) => ticket(i + 1, "todo", { assignee: "dev", ...fields })));
  const team = id => descendants(h.elements.get(id)).some(node => node.icon?.endsWith("/team.svg"));
  assert.ok(!team("tickets-card-T-1"));
  assert.match(h.elements.get("tickets-card-T-1").tooltip, /Owner: Dev/);
  for (const n of [2, 4, 5]) assert.ok(team("tickets-card-T-" + n));
  assert.ok(descendants(h.elements.get("tickets-card-T-3")).some(node => node.text === "M"), "the former teammate keeps an initial");
  await h.clickCard("T-1", h.column("todo").width - 8 - 21, 18);
  assert.equal(h.part.directorMenu.open, "tickets-more");
  await h.key("escape", "mod-b");
  assert.ok(team("tickets-r-T-1"));
});

test("a click opens a ticket, the first press on a menu button opens its actions", async () => {
  const h = await board(some);
  await h.clickCard("T-2");
  assert.equal(h.part.current.id, "T-2");
  await h.key("escape");
  const { width } = h.column("todo");
  await h.clickCard("T-3", width - 8 - 46, 18);
  assert.equal(h.part.form ?? null, null);
  assert.equal(h.part.directorMenu.open, "tickets-more");
  assert.ok(h.choices("tickets-more").includes("Force now"));
});

test("the status changes with three keys, shows at once and can be undone", async () => {
  const h = await board(some);
  await h.key("down", "s", "2");
  assert.deepEqual(h.writes(), [["T-1", "--status=todo"]]);
  assert.match(h.toast(), /T-1/);
  assert.equal(h.part.directorToast.action.label, "Undo");
});

test("priority, owner and labels each have their letter", async () => {
  const h = await board([ticket(1, "todo", { labels: [{ name: "bug", color: "#E5484D" }] })]);
  await h.key("down", "p");
  await h.pick("tickets-set-priority", "High");
  await h.key("a");
  await h.pick("tickets-set-owner", "You");
  await h.key("l");
  await h.pick("tickets-set-labels", "bug");
  assert.deepEqual(h.writes().map(([, ...args]) => args), [["--priority", "high"], ["--member=none", "--assignee=user"], ["--label", "none"]]);
});

test("Blocked asks for the reason first and saves both in one change", async () => {
  const h = await board(some);
  await h.key("down", "s");
  await h.pick("tickets-set-status", "Blocked");
  assert.equal(h.writes().length, 0);
  assert.ok(h.labels.includes("Move T-1 to Blocked"));
  assert.ok(!h.clicks.has("tickets-reason-send"));
  h.part.directorInputs.get("tickets-reason").set_value("Waits for a quote");
  await h.render();
  await h.tap("tickets-reason-send");
  assert.deepEqual(h.writes(), [["T-1", "--comment=Waits for a quote", "--status=blocked"]]);
});

test("closing a ticket whose dev still runs asks first", async () => {
  const h = await board([ticket(1, "doing", { assignee: "dev", dev: "fix", dev_instance: "first" })]);
  h.terminals = [{ name: "dr-fix", state: "live", status: "working", address: "t2", labels: { "director.role": "dev", "director.project": "/repo", "director.task": "Fix login", "director.slug": "fix", "director.instance": "first" } }];
  await h.key("down", "s");
  await h.pick("tickets-set-status", "Done");
  assert.equal(h.writes().length, 0);
  assert.ok(h.labels.some(words => words.startsWith("Its dev is still running")));
  await h.tap("tickets-reason-send");
  assert.deepEqual(h.writes(), [["T-1", "--status=done"]]);
});

test("a refused change says so and puts the card back", async () => {
  const h = await board(some);
  h.refusal = "Someone else has it";
  await h.key("down", "s", "2");
  assert.ok(h.column("backlog").faces.some(face => face.ticket.id === "T-1"));
  assert.ok(h.part.directorToast.failed || h.labels.some(words => words.includes("Someone else has it")));
});

test("several tickets change together, with one bar to do it by mouse", async () => {
  const h = await board(some);
  await h.key("down", "right", "x", "down", "x");
  assert.ok(h.labels.includes("2 selected"));
  await h.key("p");
  await h.pick("tickets-set-priority", "Low");
  assert.deepEqual(h.writes().map(([id]) => id).sort(), ["T-2", "T-3"]);
  await h.key("escape");
  assert.ok(!h.labels.includes("2 selected"));
  await h.key("mod-a");
  assert.ok(h.labels.includes("5 selected"));
});

test("All, search and Decisions ask for even the oldest closed ticket", async () => {
  for (const where of ["all", "search", "decisions"]) {
    const h = await board([ticket(2, "todo")]);
    h.part.omitted = 30;
    h.items.push(ticket(1, "done", { decisions: [{ id: "D-1", status: "answered" }] }));
    if (where === "search") h.part.directorInputs.get("tickets-search").set_value("T-1");
    else h.part.setView(where === "all" ? { view: "all" } : { boardView: where }, h.cx);
    h.part.poll(h.cx);
    await h.render();
    assert.deepEqual(h.commands.at(-1).slice(-2), ["--done", "all"]);
    if (where === "decisions") assert.equal(h.part.decisions[0].id, "D-1");
    else assert.ok(h.cards().includes("T-1"));
    if (where === "search") {
      await h.key("escape");
      assert.deepEqual(h.cards(), ["T-2"]);
    }
  }
});

test("search narrows as one types, Esc clears it and the keys stay out of the field", async () => {
  const h = await board([ticket(1, "todo", { title: "Fix login" }), ticket(2, "todo", { title: "Ship invoices" })]);
  await h.key("/");
  h.part.directorInputs.get("tickets-search").set_value("invo");
  await h.render();
  assert.deepEqual(h.cards(), ["T-2"]);
  h.part.directorTyped = { key: "c", at: Date.now() };
  await h.key("c");
  assert.equal(h.part.form ?? null, null);
  await h.key("escape");
  assert.deepEqual(h.cards(), ["T-1", "T-2"]);
});

test("a filter is a line one can read, flip, change and drop, and it lasts", async () => {
  const h = await board([ticket(1, "todo", { assignee: "dev" }), ticket(2, "todo"), ticket(3, "todo", { assignee: "user" })]);
  await h.key("f");
  await h.pick("tickets-filter", "Owner");
  await h.pick("tickets-filter", "Dev");
  await h.key("escape", "escape");
  assert.deepEqual(h.cards(), ["T-1"]);
  assert.ok(h.labels.includes("Owner") && h.labels.includes("is"));
  await h.tap("tickets-by-owner-is");
  assert.deepEqual(h.cards(), ["T-2", "T-3"]);
  await h.open("board");
  assert.deepEqual(h.cards(), ["T-2", "T-3"]);
  await h.tap("tickets-by-owner-drop");
  assert.equal(h.cards().length, 3);
});

test("filters that hide everything offer the way back", async () => {
  const h = await board(some);
  h.part.setView({ filters: [{ field: "priority", values: ["now"] }] }, h.cx);
  await h.render();
  assert.ok(h.labels.includes("No ticket matches"));
  await h.key("shift-f");
  assert.equal(h.cards().length, 5);
});

test("a project without tickets, a first read and a failed one each say what to do", async () => {
  const h = await board([]);
  assert.deepEqual(h.labels.filter(label => /ticket|Backlog|Doing|empty/i.test(label)), ["New ticket", "No tickets yet", "Tell your lead what to build, or write a ticket.", "Backlog"],
    "said once, without columns: Backlog is the view of the header");
  const slow = host();
  slow.part = slow.newPart();
  slow.part.poll(slow.cx);
  slow.draw();
  assert.ok(slow.elements.has("tickets-loading"));
  const broken = await board(some);
  broken.items = null;
  broken.part.refresh(broken.cx);
  await broken.render();
  assert.equal(broken.cards().length, 5);
  assert.ok(broken.labels.includes("Cannot read tickets. These are the last ones read."));
  await broken.key("down", "s", "2");
  assert.equal(broken.writes().length, 0);
  assert.match(broken.toast(), /Wait until tickets can be read again/);
  broken.items = some;
  await broken.tap("tickets-error-act");
  assert.ok(!broken.elements.has("tickets-error"));
});

test("a List row opens on a click, checks on its box, and a header folds or adds", async () => {
  const h = await board(some, { layout: "list", boardView: "list" });
  await h.clickRow("rT-2");
  assert.equal(h.part.current.id, "T-2");
  await h.key("escape");
  await h.clickRow("rT-2", 10);
  assert.deepEqual([...h.part.list.checked], ["T-2"]);
  await h.clickRow("gtodo");
  assert.ok(!h.listed().includes("T-2") && h.listed().includes("T-1"));
  h.part.list.width = 1200;
  await h.render();
  await h.clickRow("gbacklog", 1190);
  assert.equal(h.part.draft.values.status, "backlog");
});

test("a List line keeps what fits: labels and age go first in a narrow pane", async () => {
  const items = [ticket(1, "todo", { priority: "high", estimate_min: 45, labels: [say(1)], comments: [{ by: "lead", at: today, text: "Hi" }] })];
  const h = await board(items, { layout: "list", boardView: "list" });
  assert.ok(["backend", "45 min", "5 min ago", "T-1"].every(words => h.labels.includes(words)));
  await h.resize({ width: 600, height: 600 }, "tickets-viewport");
  assert.ok(h.labels.includes("T-1") && !h.labels.includes("backend") && !h.labels.includes("45 min") && !h.labels.includes("5 min ago"));
});

test("time over the estimate shows both, in the color of a warning", async () => {
  for (const layout of ["board", "list"]) {
    const h = await board([ticket(1, "doing", { estimate_min: 20, spent_min: 65 })], { layout, boardView: layout });
    assert.equal(h.styles.find(([words]) => words === "1 h 5 min / 20 min")?.[1], "warning");
  }
});

test("the List keeps long pairs of times whole in the tooltip and the current time in the cell", async () => {
  const items = [ticket(1, "doing", { estimate_min: 45, pace: { late: 1, total_min: 75, first_min: 45 } }),
    ticket(2, "review", { estimate_min: 85, spent_min: 155 })];
  for (const width of [800, 1162]) {
    const h = await board(items, { boardView: "list" }, { width });
    for (const [time, pair] of [["1 h 15 min", "1 h 15 min, first 45 min"], ["2 h 35 min", "2 h 35 min / 1 h 25 min"]]) {
      assert.equal(h.styles.find(([words]) => words === time)?.[1], "warning");
      assert.ok(h.tips.some(tip => tip.startsWith(pair + "\n")));
    }
  }
});

test("a narrow card drops the step name as a whole and keeps the remaining time", async () => {
  const pace = { step: 4, steps: 5, text: "Audit log", left_min: [10, 20] };
  const h = await board([ticket(1, "doing", { pace })], null, { width: 1162 });
  assert.ok(h.has("Step 4 of 5", "10 to 20 min left"));
  assert.ok(h.tips.some(words => words.includes("Step 4 of 5 · Audit log")));
  await h.resize({ width: 1800, height: 600 }, "tickets-viewport");
  assert.ok(h.has("Step 4 of 5 · Audit log", "10 to 20 min left"));
  await h.show("T-1");
  assert.ok(descendants(h.elements.get("ticket-properties")).some(node => node.text === "4 of 5 · Audit log" && node.wrap));
});

test("a long range cannot push the step number off a slim card", async () => {
  const pace = { step: 4, steps: 5, text: "Audit log", left_min: [75, 165] };
  const h = await board([ticket(1, "doing", { pace })], null, { width: 1055 });
  const range = "1 h 15 min to 2 h 45 min left";
  assert.ok(h.has("Step 4 of 5") && !h.has(range));
  assert.ok(h.tips.some(words => words.includes(range)));
  await h.show("T-1");
  assert.ok(h.has("1 h 15 min to 2 h 45 min"));
});

test("a ticket at work says its step, and its new estimate beside the first one", async () => {
  const pace = { round: 1, step: 3, steps: 5, text: "Tests", left_min: [5, 15], total_min: 25, first_min: 15, late: 0 };
  for (const layout of ["board", "list"]) {
    const draw = fields => board([ticket(1, "doing", { dev: "cart", dev_number: 1, activity: null, estimate_min: 15, spent_min: 12, ...fields })], { layout, boardView: layout });
    let h = await draw({ pace });
    assert.ok(h.labels.includes("15 min") && !h.labels.some(words => /first/.test(words)));
    h = await draw({ pace: { ...pace, late: 1 } });
    assert.equal(h.styles.find(([words]) => words === "25 min, first 15 min")?.[1], "warning");
    h = await draw({ pace: { ...pace, late: 3, total_min: 95 }, estimate_why: { by: "dev", text: "The fixtures are missing" } });
    assert.ok(h.labels.includes("Takes much longer: The fixtures are missing") || layout === "board" && h.labels.some(words => words.startsWith("Takes much longer")));
  }
});

test("a column collapses, hides and comes back", async () => {
  const h = await board(some);
  h.part.fold("todo", h.cx);
  await h.render();
  assert.ok(h.column("todo").folded && !h.cards().includes("T-2"));
  await h.tap("tickets-column-todo-box");
  assert.ok(h.cards().includes("T-2"));
  h.part.hideColumn("todo", true, h.cx);
  await h.render();
  assert.ok(!heads(h).includes("todo"));
  await h.tap("tickets-hidden-todo");
  assert.ok(heads(h).includes("todo"));
});

test("the + of a column starts a ticket there", async () => {
  const h = await board(some);
  await h.tap("tickets-column-todo-add");
  assert.equal(h.part.draft.values.status, "todo");
});

// ── Moving a card ──
const drag = async (h, id, to) => { await h.press(id); await h.move(h.grab.x + 20, h.grab.y); await h.move(h.middle(to), 200); };

test("dropping a card on a column saves only its status", async () => {
  const h = await board(some);
  await drag(h, "T-2", "review");
  assert.ok(h.elements.has("tickets-lifted"));
  await h.drop(h.middle("review"), 200);
  assert.deepEqual(h.writes(), [["T-2", "--status=review"]]);
  // It glides to its place, then the column draws it again.
  assert.ok(h.elements.has("tickets-lifted"));
  await h.tick();
  await h.tick();
  assert.ok(!h.elements.has("tickets-lifted"));
});

test("checked cards move together", async () => {
  const h = await board(some);
  await h.key("down", "right", "x", "down", "x");
  await drag(h, "T-3", "backlog");
  await h.drop(h.middle("backlog"), 200);
  assert.deepEqual(h.writes().sort(), [["T-2", "--status=backlog"], ["T-3", "--status=backlog"]]);
});

test("a press that barely moves is a click, and the end of a drag is not", async () => {
  const h = await board(some);
  await h.press("T-2");
  await h.move(h.grab.x + 3, h.grab.y);
  assert.ok(!h.elements.has("tickets-lifted"));
  await h.drop(h.grab.x + 3, h.grab.y);
  await h.press("T-2");
  await h.move(h.grab.x + 30, h.grab.y);
  await h.drop(h.grab.x, h.grab.y);
  h.elements.get("tickets-column-todo-cards").on_item_click("T-2", h.cx);
  await h.render();
  assert.equal(h.part.form ?? null, null);
  assert.equal(h.writes().length, 0);
});

test("Esc, a drop outside, a lost release and a lost window put the card back", async () => {
  for (const end of [h => h.key("escape"), h => h.drop(-50, 200), h => h.move(300, 200, null), async h => { await h.tick(); h.active = false; await h.tick(); }]) {
    const h = await board(some);
    await drag(h, "T-2", "review");
    await end(h);
    assert.ok(!h.part.drag, String(end));
    assert.equal(h.writes().length, 0);
  }
});

test("a drop on Blocked asks why, and leaving the question puts the card back", async () => {
  const h = await board(some);
  await drag(h, "T-2", "blocked");
  await h.drop(h.middle("blocked"), 200);
  assert.ok(h.labels.includes("Move T-2 to Blocked"));
  await h.tap("tickets-reason-back");
  assert.equal(h.writes().length, 0);
  assert.ok(h.column("todo").faces.some(face => face.ticket.id === "T-2"));
});

test("a ticket that changed during its drag is let go and says so", async () => {
  const h = await board(some);
  await drag(h, "T-2", "review");
  h.items = some.map(item => item.id === "T-2" ? { ...item, status: "doing" } : item);
  h.part.refresh(h.cx);
  await h.render();
  assert.equal(h.part.drag, null);
  assert.match(h.toast(), /T-2 changed meanwhile/);
});

test("a drag redraws at most about 30 times a second and ends on the last position", async () => {
  const h = await board(some);
  await h.press("T-2");
  await h.move(h.grab.x + 20, h.grab.y);
  let drawn = 0;
  h.cx.notify = () => drawn++;
  const { on_window_mouse_move: move } = h.elements.get("tickets-viewport");
  for (let i = 0; i < 20; i++) move(h.pointer(400 + i, 200), h.cx);
  assert.ok(drawn <= 1);
  assert.equal(h.part.drag.x, 419);
});

test("a drag near the edge scrolls a tall column", async () => {
  const h = await board(Array.from({ length: 30 }, (_, i) => ticket(i + 1, "todo")));
  await h.resize({ width: 1300, height: 600 }, "tickets-viewport");
  await h.press("T-1");
  await h.move(h.grab.x + 20, h.grab.y);
  await h.move(h.middle("todo"), 580);
  h.jumps.length = 0;
  await h.tick();
  assert.ok(h.jumps.length > 0);
});

test("the pointer finds its card at 125 % too", async () => {
  const h = host();
  h.zoom = 1.25;
  h.items = some;
  await h.open("board");
  await h.press("T-3");
  assert.equal(h.part.drag.id, "T-3");
});

// ── The keyboard and the names ──
test("every control of the page can be reached with Tab and has a name", async () => {
  for (const layout of ["board", "list"]) {
    const h = await board(some, { layout, boardView: layout, filters: [{ field: "owner", values: ["lead", "dev"] }] });
    h.part.list.toggle("T-2", h.cx);
    await h.render();
    const bare = [...h.clicks.keys()].filter(id => {
      const node = h.elements.get(id), inside = node && descendants(node);
      return node && !(node.tab || inside.some(n => n.tab)) || !(node?.accessibility_label || inside?.some(n => n.accessibility_label || n.text));
    });
    assert.deepEqual(bare, []);
    assert.ok(h.clicks.size > 11, String(h.clicks.size));
  }
});

test("the command menu acts on the ticket under the cursor", async () => {
  const h = await board(some);
  await h.key("down");
  const commands = h.part.pageCommands(), named = label => commands.find(command => command.label === label);
  assert.equal(named("Force now").section, "This ticket");
  assert.ok(named("Show as a list"));
  named("Copy ID").run(h.cx);
  assert.deepEqual(h.copied, ["T-1"]);
});

test("300 tickets draw in one pass", async () => {
  const items = Array.from({ length: 300 }, (_, i) => ticket(i + 1, ["backlog", "todo", "doing", "review", "blocked"][i % 5], { labels: [say(1)], priority: "low" }));
  for (const layout of ["board", "list"]) {
    const h = await board(items, { layout, boardView: layout });
    assert.equal((layout === "board" ? h.cards() : h.listed()).length, 300);
  }
});

test("an open menu keeps the ticket it was opened for when that ticket leaves the view", async () => {
  const bug = { name: "bug", color: "#E5484D" }, ops = { name: "ops", color: "#5B8DEF" };
  const h = await board([ticket(1, "todo", { labels: [bug] }), ticket(2, "todo", { labels: [bug, ops] })]);
  h.part.setView({ filters: [{ field: "label", values: ["bug"] }] }, h.cx);
  await h.render();
  h.beforeSet = () => { h.items = [ticket(1, "todo"), h.items[1]]; };
  await h.key("down", "l");
  await h.pick("tickets-set-labels", "bug");
  assert.deepEqual(h.cards(), ["T-2"], "the filter no longer shows T-1");
  await h.pick("tickets-set-labels", "ops");
  assert.deepEqual(h.writes(), [["T-1", "--label", "none"], ["T-1", "--label=ops:#5B8DEF"]]);
  // A read does the same: someone else closes the ticket while its menu is open.
  const read = await board([ticket(1, "todo"), ticket(2, "todo")]);
  await read.key("down", "p");
  read.items = [ticket(1, "done"), ticket(2, "todo")];
  read.part.refresh(read.cx);
  await read.render();
  await read.pick("tickets-set-priority", "High");
  assert.deepEqual(read.writes(), [["T-1", "--priority", "high"]]);
});

test("when no ticket matches, no letter opens a menu that cannot be seen", async () => {
  for (const layout of ["board", "list"]) {
    const h = await board(some, { version: 3, layout, boardView: layout });
    await h.key("down", "x");
    h.part.directorInputs.get("tickets-search").set_value("zzz");
    await h.render();
    assert.ok(h.has("No ticket matches") && !h.has("1 selected"), layout);
    await h.key("s");
    assert.equal(h.part.directorMenu?.open ?? null, null, layout);
    await h.key("escape", "escape");
    assert.ok(!h.has("No ticket matches"), "Esc still answers");
  }
});

test("the ages of the List move on once a minute, and an idle Board is not drawn again", async () => {
  for (const [layout, least, most] of [["list", 2, 3], ["board", 0, 0]]) {
    const h = await board(some, { version: 3, layout, boardView: layout });
    let draws = 0;
    const notify = h.cx.notify;
    h.cx.notify = () => { draws++; };
    for (let i = 0; i < 360; i++) {
      h.now += 500;
      const before = draws;
      h.part.poll(h.cx);
      await new Promise(setImmediate);
      if (draws > before) await h.render();
    }
    h.cx.notify = notify;
    assert.ok(draws >= least && draws <= most, `${layout}: ${draws} in 3 minutes`);
  }
});

test("taking the last value out of a filter closes its menu, which has no place left, and the keys answer", async () => {
  const h = await board(some);
  h.part.setView({ filters: [{ field: "owner", values: ["dev"] }] }, h.cx);
  await h.render();
  await h.tap("tickets-by-owner");
  await h.pick("tickets-by-owner", "Dev");
  await h.render();
  assert.equal(h.cards().length, 5);
  assert.equal(h.part.directorMenu.open, null);
  assert.equal(h.focused, h.part.keys.handle);
  await h.key("down", "s");
  assert.equal(h.part.directorMenu.open, "tickets-set-status");
});

test("a Shift click in another column checks that card, and the next range starts there", async () => {
  const h = await board(["todo", "todo", "doing", "doing", "doing"].map((status, i) => ticket(i + 1, status)), { version: 3, layout: "board", boardView: "board" });
  const checked = () => [...h.part.list.checked].sort();
  await h.key("down", "x");
  await h.clickCard("T-3", 60, 20, { shift: true });
  assert.deepEqual([checked(), h.part.list.cursor], [["T-1", "T-3"], "T-3"]);
  await h.clickCard("T-5", 60, 20, { shift: true });
  assert.deepEqual(checked(), ["T-1", "T-3", "T-4", "T-5"]);
});

test("Undo cannot accept Overwrite after a conflict", async () => {
  const h = await board(some);
  await h.key("down", "s");
  h.items = some.map(item => item.id === "T-1" ? { ...item, status: "review" } : item);
  await h.key("2");
  assert.equal(h.part.directorToast.action.label, "Overwrite");
  await h.key("mod-z");
  assert.deepEqual(h.writes(), []);
  assert.equal(h.part.directorToast.action.label, "Overwrite");
});

test("a checked ticket moving during a drag stops the whole move", async () => {
  const h = await board(some);
  await h.key("down", "right", "x", "down", "x");
  await h.press("T-3");
  await h.move(h.grab.x + 20, h.grab.y);
  await h.move(h.middle("review"), 200);
  assert.ok(h.part.drag.ids.includes("T-2"));
  h.items = some.map(item => item.id === "T-2" ? { ...item, status: "done" } : item);
  h.part.refresh(h.cx);
  await h.render();
  assert.equal(h.part.drag, null);
  assert.deepEqual(h.writes(), []);
  assert.equal(h.toast(), "T-2 changed meanwhile, so nothing was moved");
});

test("a ticket moving while a reason is typed stops the move", async () => {
  const h = await board(some);
  await h.key("down", "s");
  await h.pick("tickets-set-status", "Blocked");
  h.part.directorInputs.get("tickets-reason").set_value("Waits for a quote");
  h.items = some.map(item => item.id === "T-1" ? { ...item, status: "todo" } : item);
  h.part.refresh(h.cx);
  await h.render();
  await h.tap("tickets-reason-send");
  assert.deepEqual(h.writes(), []);
  const refusal = h.toast();
  await h.key("s");
  await h.pick("tickets-set-status", "Blocked");
  assert.equal(h.part.directorInputs.get("tickets-reason").value(), "Waits for a quote");
  assert.equal(refusal, "T-1 changed meanwhile, so nothing was moved");
});

for (const reason of [false, true]) test(`a move reaching disk during the next ${reason ? "reason" : "drag"} keeps the shown status`, async () => {
  const h = await board(some);
  let release;
  h.hold = new Promise(done => { release = done; });
  await h.key("down", "right", "s");
  await h.pick("tickets-set-status", "Doing");
  if (reason) {
    await h.key("s");
    await h.pick("tickets-set-status", "Blocked");
    h.part.directorInputs.get("tickets-reason").set_value("Waits for a quote");
  } else await drag(h, "T-2", "review");
  h.items = some.map(item => item.id === "T-2" ? { ...item, status: "doing" } : item);
  h.hold = null;
  release();
  await new Promise(setImmediate);
  await h.render();
  assert.equal(h.part.byId.get("T-2").status, "doing");
  if (reason) await h.tap("tickets-reason-send");
  else {
    assert.ok(h.part.drag?.active, h.toast());
    await h.drop(h.middle("review"), 200);
  }
  assert.deepEqual(h.writes().map(args => args.at(-1)), ["--status=doing", reason ? "--status=blocked" : "--status=review"]);
});

for (const moved of [false, true]) test(`a priority drag checks the other card's column when its ${moved ? "priority" : "status"} changes`, async () => {
  const items = [ticket(1, "todo", { priority: "high" }), ticket(2, "todo", { priority: "high" }), ticket(3, "todo", { priority: "low" })];
  const h = await board(items);
  h.part.setView({ group: "priority", layout: "board", hiddenColumns: [] }, h.cx);
  await h.render();
  h.part.list.checked.add("T-1");
  h.part.list.checked.add("T-2");
  await h.render();
  await drag(h, "T-1", "low");
  assert.deepEqual(h.part.drag.ids, ["T-1", "T-2"]);
  const change = moved ? { priority: "medium" } : { status: "doing" };
  h.items = items.map(item => item.id === "T-2" ? { ...item, ...change } : item);
  h.part.refresh(h.cx);
  await h.render();
  assert.equal(Boolean(h.part.drag), !moved);
  if (!moved) await h.drop(h.middle("low"), 200);
  assert.deepEqual(h.writes().sort(), moved ? [] : [["T-1", "--priority", "low"], ["T-2", "--priority", "low"]]);
});

test("the selection bar waits for the preview to close", async () => {
  const h = await board(some);
  await h.key("down", "right", "x", "down", "x", "right", "space");
  assert.equal(h.part.current.id, "T-5");
  assert.ok(!h.clicks.has("tickets-checked-priority"));
  await h.key("space");
  assert.ok(h.labels.includes("2 selected"));
  await h.tap("tickets-checked-priority");
  await h.pick("tickets-set-priority", "Low");
  assert.deepEqual(h.writes().map(([id]) => id).sort(), ["T-2", "T-3"]);
});
