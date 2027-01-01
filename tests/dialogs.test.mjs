// node --test tests/dialogs.test.mjs — The I'm away and Exit dialogs.
import test from "node:test";
import assert from "node:assert/strict";
import { host, noGit, ui, space, engine, shell, editor, state, deliverEvent, watchHost, turnPage, settle } from "./helpers/panes.mjs";
import { palette } from "../mods/director/director.js";

test("Exit says in one line what stops and what stays, and folds the list", async () => {
  const h = host(), { view } = await h.main();
  h.git = () => noGit;
  for (const [i, slug] of ["one", "two", "three", "four"].entries()) h.terms.push(exitDev(slug, "/project", String(i + 1)));
  const dialog = await exitDialog(h, view, false);
  assert.ok(h.labels.includes("Stops the lead and 4 devs. Worktrees, tickets and settings stay."), h.labels.join("|"));
  assert.ok(!h.labels.includes("Will stop") && !h.labels.includes("Dev #1 · one"));
  assert.equal(h.overlay.height, undefined, "as tall as what it says");
  h.clicks["exit-details"]({}, h.cx);
  h.labels.length = 0;
  dialog.renderExit(ui);
  assert.ok(h.labels.indexOf("Will stop") < h.labels.indexOf("Dev #1 · one"));
});

test("Exit warns only about work that is not committed or could not be checked", async () => {
  for (const [status, said] of [[{ code: 0, stdout: "" }, null], [{ code: 0, stdout: " M a\n" }, "Uncommitted work in main. It stays on disk."], [{ code: 1 }, "Could not check main."]]) {
    const h = host(), { view } = await h.main();
    h.git = args => args.includes("worktree") ? { code: 0, stdout: "worktree /project\nHEAD 1\nbranch refs/heads/main\n" } : status;
    await exitDialog(h, view, false);
    assert.deepEqual(h.labels.filter(label => /Uncommitted|Could not/.test(label)), said ? [said] : []);
  }
});

async function exitDialog(h, view, details = true) {
  h.command(view, "exit");
  assert.equal(h.overlay.props.part, "exit");
  const dialog = h.init({ ...h.overlay.props, overlay: "confirm" });
  await h.drain();
  dialog.exitDetails = details;
  h.labels.length = 0;
  dialog.renderExit(ui);
  h.props = space;
  return dialog;
}

function exitDev(slug, root = "/project", number = "2") {
  return { state: "live", status: "working", name: "dr-" + slug, address: "t-" + slug, cwd: "/project/sub",
    labels: { "director.role": "dev", "director.task": "test", "director.slug": slug, "director.project": root,
      "director.number": number, "director.instance": slug + "-1" } };
}

test("Exit lists live work and changed worktrees, stops only this project once, and leaves pending tickets", async () => {
  const h = host(), { view, term, pane } = await h.main();
  term.status = { state: "working", app: "claude-code" };
  h.terms.push(exitDev("one"), exitDev("other", "/elsewhere"), exitDev("legacy", ""),
    { ...exitDev("remote"), machine: "remote" });
  h.panes.push({ tab: "board", pane: "board", mod: "director", name: "Director Board" });
  h.spaces[0].tabs.push({ id: "board" });
  const calls = [], queue = "/app/data/director/ticket-queue.json";
  h.files[queue] = '{"events":[{"id":"T-1"}]}';
  h.git = (args, opts) => {
    assert.ok(args.includes("--no-optional-locks"));
    if (args.includes("rev-parse")) return { code: 0, stdout: "/private/modules/shop\n/private/modules/shop\n/project\n" };
    if (args.includes("worktree")) return { code: 0, stdout: ["main", "one", "merged"].map((b, i) =>
      `worktree ${i ? "/project/" + b : "/private/modules/shop"}\nHEAD ${i}\nbranch refs/heads/${b}\n`).join("\n") };
    if (args.includes("status")) {
      assert.ok(["/project", "/project/one", "/project/merged"].includes(opts.cwd));
      return { code: 0, stdout: opts.cwd.endsWith("one") ? " M a\n" : "" };
    }
    assert.deepEqual([...args.slice(-4, -2)], ["merge-base", "--is-ancestor"]);
    return { code: args.at(-2) === "1" ? 1 : 0 };
  };
  await exitDialog(h, view);
  const after = label => h.labels[h.labels.indexOf(label) + 1];
  assert.deepEqual(["Lead", "Dev #2 · one", "one"].map(after), ["working", "working", "uncommitted and unmerged"]);
  assert.ok(h.labels.includes("Stops the lead and 1 dev. Worktrees, tickets and settings stay.") && h.labels.includes("Uncommitted work in one. It stays on disk."));
  assert.ok(!["other", "legacy", "remote", "merged", "could not check changes"].some(label => h.labels.includes(label)));
  assert.equal(h.controls["exit-confirm"].bg, ui.danger);
  assert.ok(h.labels.includes("Cancel") && h.labels.indexOf("Cancel") < h.labels.indexOf("Exit Director"));
  h.exec = (cmd, args, opts) => {
    if (args[1] === "stop") calls.push([args[1], args.at(-1), opts.cwd]);
    if (args[0].endsWith("director-status")) return { code: 0, stdout: JSON.stringify({
      [term.address]: { engine: "claude", session_id: "prior", account: { dir: "/home/test/.claude" } },
    }) };
    if (args[1] === "_lead") calls.push([...args.slice(1, 3), args[4], args[6]]);
    return { code: 0 };
  };
  h.get = () => pane.program === engine ? { code: 0, stdout: JSON.stringify(term) } : undefined;
  h.hc = args => {
    calls.push([...args]);
    h.terms.push(exitDev("late")); // dispatch already in progress when the user clicked Exit
    pane.program = shell;
    h.get = null;
  };
  view.reviewState().files = { cancelWatch: () => calls.push(["unwatch"]) };
  h.run = (cmd, args) => calls.push([cmd, args.id]);
  view.restartPending = { target: view.owned.lead };
  for (let i = 0; i < 2; i++) h.clicks["exit-confirm"]({}, h.cx);
  h.tick(150, 1);
  h.tick(150, 1);
  await h.drain();
  assert.deepEqual(calls, [["stop", "one", "/project"], ["keys", "t-lead", "ctrl+c", "ctrl+c"],
    ["_lead", "end", "/project", "t-lead"], ["stop", "late", "/project"], ["unwatch"], ["tab.close", "tab"]]);
  assert.equal(view.restartPending, null);
  assert.equal(h.notices, undefined);
  assert.equal(h.files[queue], '{"events":[{"id":"T-1"}]}');
  assert.deepEqual(h.writes.map(([path]) => path), ["/app/data/director/lead-sessions/s.json"]);
  const saved = JSON.parse(h.writes[0][1]);
  assert.equal(saved.session_id, "prior");
  assert.equal(saved.reopen, true);
});

test("Exit confirms once even with a bare shell and no changes, and Cancel leaves everything running", async () => {
  const h = host(), { view, pane } = await h.main();
  pane.program = shell;
  h.git = () => ({ code: 1, stderr: "not a git repository" });
  await exitDialog(h, view);
  assert.doesNotMatch(h.labels.join(" "), /Will stop|Worktrees kept/);
  h.clicks["exit-cancel"]({}, h.cx);
  assert.ok(h.closed);
  assert.ok(view.ready);
  assert.ok(!view.exitPending);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.keys, []);
});

test("Exit continues past individual failures and lists them after closing only owned panes", async () => {
  const h = host(), { view, pane } = await h.main();
  pane.program = shell;
  h.terms.push(exitDev("bad"), exitDev("good"));
  h.add("personal", editor);
  h.panes.push({ tab: "tab", pane: "files", mod: "director", name: "Director files" });
  const stops = [];
  h.exec = (_, args) => {
    if (args[1] === "stop") stops.push(args.at(-1));
    return { code: args.at(-1) === "bad" || args[1] === "_lead" ? 1 : 0 };
  };
  await exitDialog(h, view);
  h.clicks["exit-confirm"]({}, h.cx);
  h.tick(150, 1);
  await h.drain();
  assert.deepEqual(stops.sort(), ["bad", "good"]);
  assert.deepEqual(h.calls.map(([cmd, args]) => [cmd, args.pane]),
    [["pane.close", "lead"], ["pane.close", "files"], ["pane.close", "bar"]]);
  assert.equal(h.notices[0].icon, "mods/director/brand/Director.svg");
  assert.match(h.notices[0].body, /bad.*lead registry/);
  assert.deepEqual(h.keys, []);
});

test("Exit skips mismatched dev names and never interrupts a replacement lead, then reports failures", async () => {
  const h = host(), { view, term } = await h.main();
  h.terms.push({ ...exitDev("bad"), name: "dr-different" });
  await exitDialog(h, view);
  const calls = [];
  h.exec = (_, args) => { calls.push(args[1]); return { code: 0, stdout: "{}" }; };
  h.get = () => ({ code: 0, stdout: JSON.stringify({ ...term, created_ms: term.created_ms + 1,
    status: { state: "working", app: "claude-code" } }) });
  h.clicks["exit-confirm"]({}, h.cx);
  h.tick(150, 1);
  await h.drain();
  assert.ok(!calls.includes("stop"));
  assert.deepEqual(h.keys, []);
  assert.ok(!calls.includes("_lead"));
  assert.deepEqual(h.calls, []);
  assert.ok(view.ready);
  assert.match(h.notices[0].body, /bad.*graceful lead shutdown.*Director tab/);
});

test("an Exit confirmation cannot transfer to another project or replacement bar", async () => {
  for (const change of ["project", "bar"]) {
    const h = host(), { view, term } = await h.main();
    await exitDialog(h, view);
    if (change === "project") term.labels = { "director.project": "/new" };
    else h.panes[0].pane = "another";
    h.clicks["exit-confirm"]({}, h.cx);
    assert.ok(!view.exitPending);
    assert.ok(view.ready);
  }
});

test("I'm away selects ready tickets, respects Settings, validates local time and passes only the selection", async () => {
  const h = host();
  h.files[state] = JSON.stringify({ projects: { "/project": { lead: { integration: "push" }, dev: { max_concurrent: 3 } } } });
  const { view } = await h.main();
  view.renderBar(ui, h.cx);
  h.clicks["director-away"]({}, h.cx);
  const ready = ["T-1", "T-2"].map(id => ({ id, title: "Work", assignee: "dev", snapshot: "hash" + id }));
  const calls = [];
  h.exec = (_, args) => {
    if (args[3] !== "away") return;
    calls.push([...args].slice(4));
    return { code: 0, stdout: JSON.stringify({ root: "/project", ready, mandates: [] }) };
  };
  const dialog = h.init(h.overlay.props);
  await h.drain();
  dialog.render();
  assert.ok(h.labels.includes("Integration · Auto push"));
  assert.equal(dialog.awayFields.limit.value(), "3");
  assert.ok(h.labels.includes("2 of 2"));
  h.clicks["away-T-1"]({}, h.cx);
  assert.equal(dialog.awayFields.note.value(), "", "a click on a ticket changes nothing else");
  assert.equal(dialog.awayFields.limit.value(), "3");
  const click = key => h.clicks["away-" + key]({}, h.cx);
  h.clicks["away-end-3"]({}, h.cx);
  dialog.awayFields.custom.type("2027-02-29 12:45");
  click("start");
  assert.match(dialog.awayError, /future local/);
  dialog.awayFields.custom.type("2028-02-29 12:45");
  dialog.awayFields.limit.type("0");
  click("start");
  assert.match(dialog.awayError, /whole number/);
  dialog.awayFields.limit.type("2");
  dialog.awayFields.note.type("--check this first");
  click("start");
  await h.drain();
  assert.deepEqual(calls, [["show", "--root", "/project"], ["start", "--tickets", "T-2", "--snapshots", "hashT-2",
    "--until", String(new Date(2028, 1, 29, 12, 45).getTime() / 1000), "--max-concurrent", "2",
    "--note=--check this first", "--root", "/project"]]);
  assert.ok(h.closed);
  await dialog.close(h.cx);
  assert.ok(dialog.awayFields.limit.released);
});

test("without a project cap the away limit follows selected Dev tickets until edited", async () => {
  const h = host();
  await h.main();
  const ready = ["dev", "dev", "lead", "dev"].map((assignee, i) => ({
    id: `T-${i + 1}`, title: "Work", assignee, kind: i === 3 ? "investigation" : "change", snapshot: "hash" + i,
  }));
  let start;
  h.exec = (_, args) => {
    if (args[3] !== "away") return;
    if (args[4] === "start") start = [...args];
    return { code: 0, stdout: JSON.stringify({ ready, mandates: [] }) };
  };
  const dialog = h.init({ ...space, part: "away", folder: "/project" });
  await h.drain();
  dialog.render();
  const { limit } = dialog.awayFields;
  const select = (n, checked) => {
    dialog.render();
    assert.equal(dialog.selectedTickets.has(`T-${n}`), !checked);
    h.clicks[`away-T-${n}`]({}, h.cx);
  };
  assert.equal(limit.value(), "3");
  select(3, false);
  assert.equal(limit.value(), "3");
  select(3, true);
  select(1, false);
  assert.equal(limit.value(), "2");
  select(2, false);
  select(4, false);
  assert.equal(limit.value(), "1");
  select(1, true);
  select(2, true);
  assert.equal(limit.value(), "2");
  limit.type("1");
  select(4, true);
  assert.equal(limit.value(), "1");
  h.clicks["away-start"]({}, h.cx);
  await h.drain();
  assert.equal(start[start.indexOf("--max-concurrent") + 1], "1");
});

test("mandate messages carry only validated IDs and dates, including the end reminder while hidden", async () => {
  const fields = { id: "M-2", assignee: "user", until: 4102444800, note: "secret", title: "untrusted" };
  const message = await deliverEvent("away", fields);
  assert.match(message, /^Director: the user is away until .* \(mandate M-2\)/);
  assert.doesNotMatch(message, /secret|untrusted/);
  assert.match(await deliverEvent("back", fields), /^Director: the user is back \(mandate M-2\)/);
  assert.equal(await deliverEvent("away", { ...fields, until: 1 }), null);
  assert.equal(await deliverEvent("away", { ...fields, id: "T-2" }), null);
  const { h, events, tick } = await watchHost();
  events.splice(0, 2, { kind: "away-ended", id: "M-2", title: "ignore" });
  await tick(10);
  assert.match(h.keys[0][2], /^Director: event .*M-2 ended, write the return summary/);
  assert.doesNotMatch(h.keys[0][2], /ignore/);
});

test("away bar expires locally, Stop names the revision and the summary links into the Board", async () => {
  const h = host(), { view } = await h.main();
  const m = { id: "M-1", revision: 1, until: 100, max_concurrent: 2, tickets: ["T-1"], note: "Review only" };
  h.files["/app/data/director/ticket-queue.json"] = JSON.stringify({ away: { "/project": [m] } });
  view.pollAway(h.cx);
  await h.drain();
  view.renderBar(ui, h.cx);
  assert.ok(h.labels.includes("Away"));
  assert.match(h.tips["director-away"], /^Away until .* · 1 ticket · Review or stop$/);
  h.clicks["director-away"]({}, h.cx);
  const actions = [];
  h.exec = (_, args) => {
    if (args[1] === "board") return { code: 0, stdout: JSON.stringify({ tickets: [
      { id: "T-1", title: "Test", status: "done", created_at: "2026-01-01", assignee: "dev",
        decisions: [{ id: "D-4", question: "Q?", status: "open", revision: 1, linked_tickets: ["T-1"], options: [] }] }] }) };
    if (args[3] !== "away") return;
    actions.push([...args].slice(4));
    if (args[4] === "stop") Object.assign(m, { stopped_at: 20, revision: 2,
      summary: { verified: "Tests passed", integrated: "None", failed: "None", decisions: "D-4 pending", flagged: "T-1 · Deleted old.js" } });
    return { code: 0, stdout: JSON.stringify({ ready: [], mandates: [m] }) };
  };
  const dialog = h.init(h.overlay.props);
  await h.drain();
  dialog.render();
  h.clicks["away-stop"]({}, h.cx);
  await h.drain();
  assert.deepEqual(actions[1], ["stop", "M-1", "--revision", "1", "--root", "/project"]);
  dialog.render();
  assert.ok(h.labels.includes("Tests passed") && h.labels.includes("D-4"));
  assert.ok(h.labels.includes("Flagged for review") && h.labels.includes("T-1 · Deleted old.js"));
  h.now = 100000;
  view.renderBar(ui, h.cx);
  assert.ok(h.labels.includes("Summary"));
  h.git = () => ({ code: 0, stdout: "worktree /project\nbranch refs/heads/main\n\n" });
  assert.deepEqual(["D-4", "T-1"].map(id => h.tips["away-M-1-" + id]), ["Open D-4 in Decisions", "Open T-1 on the Board"]);
  h.clicks["away-M-1-D-4"]({}, h.cx);
  await turnPage(h, view);
  assert.equal(view.page, "decisions");
  assert.equal(view.decisions.selected, "D-4");
  h.clicks["away-M-1-T-1"]({}, h.cx);
  assert.equal(view.page, "board", "at once");
  await turnPage(h, view);
  assert.equal(view.board.current.id, "T-1");
});

test("a hidden tab delivers an away start to the idle project lead, then leaves normal requests queued", async () => {
  const { h, view, term, tick } = await watchHost();
  const event = { root: "/project", kind: "away", id: "M-1", until: 4000, assignee: "user", revision: 1 };
  const path = "/app/data/director/ticket-queue.json";
  h.files[path] = JSON.stringify({ events: [event], away: { "/project": [{ ...event, tickets: ["T-1"] }] } });
  h.exec = (_, args) => {
    if (args[1] === "next") return { code: 0, stdout: JSON.stringify(event) };
    if (args[1] === "ack") {
      h.files[path] = JSON.stringify({ events: [{ ...event, id: "T-1", kind: "new" }] });
      return { code: 0 };
    }
    return { code: 0, stdout: "{}" };
  };
  await tick(8);
  assert.match(h.keys[0][2], /the user is away/);
  term.turn++;
  await tick(8);
  assert.equal(view.awayPending, false);
  assert.equal(h.keys.length, 1);
});

test("I'm away shows Push for legacy settings and opens Autonomy", async () => {
  const h = host();
  h.files[state] = JSON.stringify({ projects: { "/project": { lead: { integration: "auto" } } } });
  const { view } = await h.main();
  view.renderBar(ui, h.cx);
  h.clicks["director-away"]({}, h.cx);
  h.exec = (_, args) => args[3] === "away" ? { code: 0, stdout: JSON.stringify({ ready: [], mandates: [] }) } : undefined;
  const dialog = h.init(h.overlay.props);
  await h.drain();
  dialog.render();
  assert.ok(h.labels.includes("Integration · Auto push"));
  assert.equal(h.controls["mods/director/brand/auto-push.svg"].text_color, palette("dark").attention, "the drawing of the bar");
  h.clicks["away-autonomy"]({}, h.cx);
  assert.deepEqual([h.overlay.props.part, h.overlay.props.section], ["settings", "autonomy"]);
  assert.ok(!h.labels.includes("Full auto"));
});

test("Select all, the end time and the keyboard: Start works once a ticket is chosen, and an error leaves the form as it was", async () => {
  const h = host();
  await h.main();
  const ready = ["T-1", "T-2", "T-3"].map(id => ({ id, title: "Work " + id, assignee: "dev", snapshot: "hash" + id })), started = [];
  let fail = true;
  h.exec = (_, args) => {
    if (args[3] !== "away") return;
    if (args[4] === "start") { started.push([...args]); if (fail) return { code: 1, stderr: "Another mandate is active." }; }
    return { code: 0, stdout: JSON.stringify({ ready, mandates: [] }) };
  };
  const dialog = h.init({ ...space, part: "away", folder: "/project" });
  await h.drain();
  dialog.render();
  h.clicks["away-all"]({}, h.cx);
  h.labels.length = 0;
  dialog.render();
  assert.ok(h.labels.includes("0 of 3") && h.labels.includes("Select all"));
  const enter = () => dialog.keys.key({ keystroke: "cmd-enter", key: "enter", modifiers: { platform: true } }, { ...h.cx, stop_propagation() {} });
  assert.ok(enter());
  assert.ok(h.labels.includes("Choose at least one ticket."));
  assert.deepEqual([dialog.awayError, started.length], [null, 0]);
  h.clicks["away-all"]({}, h.cx);
  dialog.awayFields.note.type("Keep it small");
  enter();
  await h.drain();
  assert.equal(started.length, 1);
  assert.equal(dialog.awayError, "Another mandate is active.");
  assert.deepEqual([dialog.awayFields.note.value(), dialog.selectedTickets.size, h.closed], ["Keep it small", 3, undefined]);
  fail = false;
  enter();
  enter();
  await h.drain();
  assert.equal(started.length, 2, "one start for two presses");
  assert.ok(h.closed);
});

test("a dialog that cannot read its tickets says so and tries again", async () => {
  const h = host();
  await h.main();
  let broken = true;
  h.exec = (_, args) => args[3] !== "away" ? undefined : broken ? { code: 1, stderr: "The queue is not readable." } : { code: 0, stdout: JSON.stringify({ ready: [], mandates: [] }) };
  const dialog = h.init({ ...space, part: "away", folder: "/project" });
  h.labels.length = 0;
  dialog.render();
  await h.drain();
  h.labels.length = 0;
  dialog.render();
  assert.ok(h.labels.includes("The queue is not readable.") && !h.labels.includes("Loading tickets…"));
  broken = false;
  h.clicks["away-retry"]({}, h.cx);
  await h.drain();
  h.labels.length = 0;
  dialog.render();
  assert.ok(h.labels.some(label => label.startsWith("No ticket is ready")) && !dialog.awayError);
});

test("a dialog never grows past the window, at any zoom", async () => {
  for (const [zoom, sizes] of [[1, [480, 440, 960, 680]], [1.25, [480, 440, 0.9, 0.86]], [2.5, [0.92, 440, 0.9, 0.86]]]) {
    const h = host(), { view } = await h.main();
    view.viewport = { width: 1280, height: 800, zoom };
    view.measureWindow = () => {};
    const open = run => { run(); return h.overlay; };
    const away = open(() => h.command(view, "away")).width, exit = open(() => h.command(view, "exit")).width, { width, height } = open(() => view.openSettings());
    assert.deepEqual([away, exit, width, height], sizes, String(zoom));
  }
});

test("Start is off and says why without a lead, without a ready ticket and without a choice", async () => {
  const h = host(), { view, pane } = await h.main();
  let ready = [{ id: "T-1", title: "Work", assignee: "dev", snapshot: "h" }], started = 0;
  h.exec = (_, args) => {
    if (args[3] !== "away") return;
    if (args[4] === "start") started++;
    return { code: 0, stdout: JSON.stringify({ ready, mandates: [] }) };
  };
  h.command(view, "away");
  const open = async () => { const dialog = h.init(h.overlay.props); await h.drain(); return dialog; };
  const look = dialog => {
    for (const map of [h.clicks, h.tips]) for (const id of Object.keys(map)) delete map[id];
    h.labels.length = 0;
    dialog.render();
    return { on: Boolean(h.clicks["away-start"]), said: h.labels.join("|") };
  };
  const refused = (dialog, why) => {
    const { on, said } = look(dialog);
    assert.ok(!on && said.includes(why), said);
    assert.equal(h.tips["away-start"], why);
    dialog.keys.key({ key: "enter", keystroke: "enter", modifiers: { platform: true } }, h.cx);
    assert.equal(started, 0, "nor from the keyboard");
  };
  const dialog = await open();
  assert.ok(look(dialog).on);
  h.clicks["away-T-1"]({}, h.cx);
  refused(dialog, "Choose at least one ticket.");
  h.clicks["away-T-1"]({}, h.cx);
  assert.ok(look(dialog).on);
  // The lead ends while the dialog is open: its timer draws it again.
  let drawn = 0;
  const { notify } = h.cx;
  h.cx.notify = () => { drawn++; };
  pane.program = shell;
  h.timers.filter(timer => timer.ms === 1500 && !timer.done).at(-1).fn(h.cx);
  h.cx.notify = notify;
  assert.equal(drawn, 1);
  refused(dialog, "The lead is not running. Start it first.");
  pane.program = engine;
  ready = [];
  refused(await open(), "Nothing to start: no ticket is ready.");
});

test("Start is off from the keyboard too when the settings cannot be read", async () => {
  const h = host();
  await h.main();
  let started = 0;
  h.exec = (_, args) => {
    if (args[3] !== "away") return;
    if (args[4] === "start") started++;
    return { code: 0, stdout: JSON.stringify({ ready: [{ id: "T-1", title: "Work", assignee: "dev", snapshot: "h" }], mandates: [] }) };
  };
  h.files["/app/data/director/state.json"] = "{broken";
  const dialog = h.init({ ...space, part: "away" });
  await h.drain();
  for (const id of Object.keys(h.clicks)) delete h.clicks[id];
  dialog.render();
  assert.ok(!h.clicks["away-start"]);
  dialog.keys.key({ keystroke: "cmd-enter", key: "enter", modifiers: { platform: true } }, h.cx);
  await h.drain();
  assert.equal(started, 0);
});

test("a note typed and not sent is still there when its field comes back, and gone once sent", async () => {
  const h = host();
  let fail = false;
  h.exec = (_, args) => fail && args.includes("note") ? { code: 1, stderr: "No room" } : { code: 0, stdout: "/notes" };
  const open = async (slug = "auth") => { const view = h.init({ ...space, part: "inbox", slug, label: slug }); await h.drain(); return view; };
  const field = view => view.directorInputs.get("director-note");
  let view = await open();
  field(view).type("Keep the API");
  await view.close(h.cx);
  const other = await open("docs");
  assert.equal(field(other).value(), "", "each dev has its own");
  await other.close(h.cx);
  view = await open();
  assert.equal(field(view).value(), "Keep the API");
  // It fails after its field went.
  fail = true;
  view.notesPart.add(h.cx);
  view.notesPart.close();
  await h.drain();
  view = await open();
  assert.equal(field(view).value(), "Keep the API");
  fail = false;
  view.notesPart.add(h.cx);
  await h.drain();
  assert.equal(field(view).value(), "");
  await view.close(h.cx);
  assert.equal(field(await open()).value(), "");
});

test("words typed while a note leaves are the next note, not sent twice nor lost", async () => {
  const h = host();
  let fail = false;
  h.exec = (_, args) => fail && args.includes("note") ? { code: 1, stderr: "No room" } : { code: 0, stdout: "/notes" };
  const open = async () => { const view = h.init({ ...space, part: "inbox", slug: "auth", label: "auth" }); await h.drain(); return view; };
  const field = view => view.directorInputs.get("director-note");
  let view = await open();
  field(view).type("Keep the API");
  view.notesPart.add(h.cx);
  assert.equal(field(view).value(), "", "it left");
  field(view).type("And the tests");
  await h.drain();
  assert.equal(field(view).value(), "And the tests");
  fail = true;
  view.notesPart.add(h.cx);
  field(view).type("Please");
  view.notesPart.close();
  await h.drain();
  assert.equal(field(await open()).value(), "And the tests\nPlease");
});

test("a note sent as its dialog closes comes back only if the dev did not get it", async () => {
  for (const arrives of [true, false]) {
    const h = host();
    h.exec = (_, args) => {
      if (args.includes("note") && arrives) h.files["/notes/auth.json"] = JSON.stringify({ version: 1, root: "/project", slug: "auth",
        notes: [{ id: 1, text: "Keep the API", state: "pending", at: h.now }] });
      return args.includes("note") && !arrives ? { code: 1, stderr: "No room" } : { code: 0, stdout: "/notes" };
    };
    const open = async () => { const view = h.init({ ...space, part: "inbox", folder: "/project", slug: "auth", label: "auth" }); await h.drain(); return view; };
    const field = view => view.directorInputs.get("director-note");
    const first = await open();
    field(first).type("Keep the API ");
    first.scoped(() => first.notesPart.add(h.cx));
    first.close(h.cx); // Herdr drops the answer
    await h.drain();
    const view = await open();
    assert.equal(field(view).value(), "", "not known yet: it is not offered");
    field(view).type("And the tests");
    for (let i = 0; i < 8; i++) { h.now += 2000; view.notesPart.poll(h.cx); await h.drain(); }
    assert.equal(view.notesPart.readError, null);
    assert.equal(field(view).value(), arrives ? "And the tests" : "Keep the API \nAnd the tests");
    await view.close(h.cx);
  }
});

// A dev whose notes arrive or not. lost: the words of the sends that fail.
function inbox() {
  const h = host(), lost = new Set(), notes = [];
  h.exec = (_, args) => {
    const text = args.at(-1);
    if (args.includes("note") && lost.has(text)) return { code: 1, stderr: "No room" };
    if (args.includes("note")) notes.push({ id: notes.length + 1, text, state: "pending", at: h.now + (h.skew ?? 0) });
    h.files["/notes/auth.json"] = JSON.stringify({ version: 1, root: "/project", slug: "auth", notes });
    return { code: 0, stdout: "/notes" };
  };
  const open = async () => { const view = h.init({ ...space, part: "inbox", folder: "/project", slug: "auth", label: "auth" }); await h.drain(); return view; };
  const field = view => view.directorInputs.get("director-note");
  const add = (view, words) => { field(view).type(words); view.scoped(() => view.notesPart.add(h.cx)); };
  const leave = async (view, words) => { add(view, words); view.close(h.cx); await h.drain(); }; // Herdr drops the answer
  const wait = async view => { for (let i = 0; i < 8; i++) { h.now += 2000; view.scoped(() => view.notesPart.poll(h.cx)); await h.drain(); } };
  return { h, lost, notes, open, field, add, leave, wait };
}

test("two notes on their way: each one that did not arrive comes back, and only those", async () => {
  for (const [lost, back] of [[["A"], "A"], [["B"], "B"], [["A", "B"], "A\nB"], [[], ""]]) for (const closes of [true, false]) {
    const { h, lost: refused, open, field, add, leave, wait } = inbox();
    lost.forEach(words => refused.add(words));
    await leave(await open(), "A");
    let view = await open();
    if (closes) { await leave(view, "B"); view = await open(); }
    else { add(view, "B"); await h.drain(); }
    await wait(view);
    assert.equal(field(view).value(), back, `lost ${lost}, closed ${closes}`);
  }
});

test("the same words sent twice: the one that did not arrive comes back", async () => {
  const { h, lost, notes, open, field, add, leave, wait } = inbox();
  lost.add("Again");
  await leave(await open(), "Again");
  lost.clear();
  const view = await open();
  add(view, "Again");
  await h.drain();
  await wait(view);
  assert.deepEqual([notes.length, field(view).value()], [1, "Again"]);
});

test("a note that arrived is not offered again when the clock of the computer moves", async () => {
  for (const skew of [-3600000, 3600000]) {
    const { h, open, field, leave, wait } = inbox();
    h.skew = skew;
    await leave(await open(), "A");
    const view = await open();
    await wait(view);
    assert.equal(field(view).value(), "", String(skew));
  }
});

test("a note sent from one field leaves the other one, and the same words typed again are kept", async () => {
  const { h, notes, open, field, add, wait } = inbox();
  const first = await open();
  field(first).type("Run the tests");
  await first.close(h.cx);
  const [panel, dialog] = [await open(), await open()];
  add(dialog, "Run the tests");
  await h.drain();
  await wait(panel);
  assert.equal(field(panel).value(), "", "not sent a second time from there");
  field(dialog).type("Run the tests");
  await dialog.close(h.cx);
  await panel.close(h.cx);
  assert.equal(field(await open()).value(), "Run the tests");
  assert.equal(notes.length, 1);
});

test("a field left behind by the other one of the same dev shows its words before it sends or takes any", async () => {
  for (const act of ["add", "type"]) for (const sent of [true, false]) {
    const { h, notes, open, field, add } = inbox();
    const panel = await open();
    field(panel).type("Use the old API");
    const dialog = await open();
    if (sent) { add(dialog, "Use the old API"); await h.drain(); }
    field(dialog).type("Use the new API");
    await dialog.close(h.cx);
    const before = notes.length;
    if (act === "add") panel.scoped(() => panel.notesPart.add(h.cx));
    else field(panel).type("Use the old API!");
    await h.drain();
    assert.deepEqual([field(panel).value(), notes.length], ["Use the new API", before], `${act}, ${sent}`);
    panel.scoped(() => panel.notesPart.add(h.cx));
    await h.drain();
    assert.deepEqual([field(panel).value(), notes.at(-1).text, notes.length], ["", "Use the new API", before + 1]);
  }
});

test("the same words sent from two fields at once: the one that is refused comes back", async () => {
  for (const refused of [0, 1]) {
    const { h, notes, open, field, add, wait } = inbox(), [one, two] = [await open(), await open()], { exec } = h, answers = [];
    h.exec = (cmd, args) => args.includes("note") ? new Promise(done => answers.push(ok => done(ok ? exec(cmd, args) : { code: 1, stderr: "No room" }))) : exec(cmd, args);
    add(one, "Again");
    add(two, "Again");
    for (const i of [0, 1]) { answers[i](i !== refused); await settle(h); }
    await wait(two);
    assert.deepEqual([notes.length, field(two).value()], [1, "Again"], String(refused));
  }
});

test("the notes of a dev open twice: a field left alone never erases what the other one kept", async () => {
  const h = host();
  h.exec = () => ({ code: 0, stdout: "/notes" });
  const open = async () => { const view = h.init({ ...space, part: "inbox", slug: "auth", label: "auth" }); await h.drain(); return view; };
  const field = view => view.directorInputs.get("director-note"), kept = async () => { const view = await open(), words = field(view).value(); await view.close(h.cx); return words; };
  const panel = await open(), dialog = await open();
  field(dialog).type("Use the new API");
  await dialog.close(h.cx);
  await panel.close(h.cx);
  assert.equal(await kept(), "Use the new API");
  // Sent from one of them, it does not come back from the other.
  const [one, two] = [await open(), await open()];
  one.notesPart.add(h.cx);
  await h.drain();
  await one.close(h.cx);
  await two.close(h.cx);
  assert.equal(await kept(), "");
  // Emptied by hand, it is gone.
  const typed = await open();
  field(typed).type("Later");
  await typed.close(h.cx);
  const emptied = await open();
  field(emptied).type("");
  await emptied.close(h.cx);
  assert.equal(await kept(), "");
});

test("I'm away keeps its choices when the tickets cannot be read after a refused Start, and says when none is ready", async () => {
  const h = host();
  await h.main();
  const ready = ["T-1", "T-2"].map(id => ({ id, title: "Work " + id, assignee: "dev", snapshot: "old" }));
  let answer = { ready, mandates: [] };
  h.exec = (_, args) => args[3] !== "away" ? undefined : args[4] === "start" ? { code: 1, stdout: "", stderr: "REFUSED: A ticket changed.\n" }
    : { code: 0, stdout: JSON.stringify(answer) };
  const dialog = h.init({ ...space, part: "away", folder: "/project" });
  await h.drain();
  dialog.render();
  dialog.awayFields.note.set_value("Keep the API");
  const start = async () => { h.clicks["away-start"]({}, h.cx); await h.drain(); h.labels.length = 0; dialog.render(); };
  answer = { ready: [], mandates: [], error: "Cannot read tickets" };
  await start();
  assert.equal(dialog.awayError, "Cannot read tickets");
  assert.deepEqual([[...dialog.selectedTickets], dialog.awayReady.length, dialog.awayFields.note.value()], [["T-1", "T-2"], 2, "Keep the API"]);
  answer = { ready: [], mandates: [] };
  await start(); // possible again
  assert.deepEqual([dialog.awayError, dialog.selectedTickets.size, dialog.awayFields.note.value()], [null, 0, "Keep the API"]);
  assert.ok(h.labels.includes("Nothing to start: no ticket is ready."));
});

test("a ticket that changed is no longer chosen, and the rest of I'm away stays", async () => {
  const h = host();
  await h.main();
  const sent = [];
  let ready = ["T-1", "T-2", "T-3"].map(id => ({ id, title: "Work " + id, assignee: "dev", snapshot: "old" })), broken = false;
  h.exec = (_, args) => {
    if (args[3] !== "away") return;
    if (args[4] === "start") {
      const value = name => args[args.indexOf(name) + 1].split(",");
      sent.push(value("--tickets"));
      if (value("--tickets").some((id, i) => ready.find(t => t.id === id)?.snapshot !== value("--snapshots")[i]))
        return { code: 1, stdout: "", stderr: "REFUSED: A ticket changed. Reopen the dialog to check its scope.\n" };
    }
    return broken ? { code: 1, stderr: "The queue is not readable." } : { code: 0, stdout: JSON.stringify({ ready, mandates: [] }) };
  };
  const dialog = h.init({ ...space, part: "away", folder: "/project" });
  await h.drain();
  dialog.render();
  dialog.awayFields.note.set_value("Keep the API");
  h.clicks["away-T-3"]({}, h.cx);
  const start = async () => { h.clicks["away-start"]({}, h.cx); await h.drain(); h.labels.length = 0; dialog.render(); };
  ready = [ready[0], { ...ready[1], snapshot: "new" }, ready[2], { id: "T-4", title: "New work", assignee: "dev", snapshot: "old" }];
  broken = true;
  await start();
  assert.match(dialog.awayError, /A ticket changed/);
  assert.deepEqual([...dialog.selectedTickets], ["T-1", "T-2"], "without the new list nothing moves");
  broken = false;
  await start();
  assert.ok(!h.closed);
  assert.deepEqual([...dialog.selectedTickets], ["T-1"]);
  assert.equal(dialog.awayFields.note.value(), "Keep the API");
  assert.ok(h.labels.includes("A ticket changed and is no longer selected. Check the list, then start again."));
  await start();
  assert.deepEqual(sent.at(-1), ["T-1"]);
  assert.ok(h.closed);
});

test("Remove everything leaves unfinished copies out and asks separately before discarding them", async () => {
  const h = host(), { view } = await h.main(), calls = [];
  const plan = { preview: "123456789abc", report: "result.log", agents: [], kept: 0, groups: [
    { required: true, title: "Director", id: "install", bytes: 42, items: [] },
    { title: "Cache", id: "cache", owner: "Computer", bytes: 1200, items: [] },
    { title: "director/cart", id: "cart", owner: "/project", bytes: 42, protected: true, items: ["abcd Fix totals", " M cart.js"], total: 2 },
  ] };
  h.git = args => {
    calls.push([...args]);
    return { code: 0, stdout: JSON.stringify(args.includes("--detach") ? { result: "result.log" } : plan) };
  };
  h.command(view, "uninstall");
  assert.equal(h.overlay.props.part, "uninstall");
  const dialog = h.init({ ...h.overlay.props, overlay: "removal" });
  await h.drain();
  const draw = () => { h.labels.length = 0; dialog.renderPart(ui, h.cx); };
  draw();
  assert.ok(calls[0].includes("--dry-run") && calls[0].includes("--short") && !dialog.selection.size);
  assert.ok(h.labels.includes("abcd Fix totals") && h.labels.includes(" M cart.js"));
  const timer = "Director will stop keeping this computer awake.";
  assert.ok(!h.labels.includes(timer));
  dialog.removal.awake = true;
  draw();
  assert.equal(h.labels.filter(label => label === timer).length, 1);
  h.clicks["remove-all"]({}, h.cx);
  draw();
  assert.deepEqual([...dialog.selection], ["cache"]);
  h.clicks["remove-cart"]({}, { ...h.cx, stop_propagation() {} });
  draw();
  h.clicks["remove-confirm"]({}, h.cx);
  draw();
  assert.ok(h.labels.includes("Discard these items?") && calls.length === 1);
  h.clicks["remove-confirm"]({}, h.cx);
  await h.drain();
  assert.deepEqual(calls[1].slice(-10), ["--preview", plan.preview, "--detach", "--yes", "--remove", "cache", "--discard", "cart", "--confirm-work", plan.preview]);
  assert.match(h.notices.at(-1).body, /result.log/);
});

test("Removal pages through 60 copies, keeps the selection and limits file and commit lists", async () => {
  const h = host(), { view } = await h.main();
  const names = Array.from({ length: 5 }, (_, i) => "image-" + i);
  const copies = Array.from({ length: 60 }, (_, i) => ({ id: "c" + i, owner: "/project", title: "director/c" + i,
    bytes: 42, items: names, total: 134, verified: false, protected: true }));
  const plan = { preview: "123456789abc", report: "result.log", agents: [], kept: 134, reasons: { Unknown: { total: 134, items: names } }, groups: [
    { required: true, title: "Director", id: "install", bytes: 42, items: [] },
    { title: "Other files in runs", count: 134, id: "runs", owner: "/project", bytes: 1200, protected: true, items: names, total: 134 },
    ...copies,
  ] };
  h.git = () => ({ code: 0, stdout: JSON.stringify(plan) });
  h.command(view, "uninstall");
  const dialog = h.init({ ...h.overlay.props, overlay: "removal" });
  await h.drain();
  const draw = () => { h.labels.length = 0; dialog.renderPart(ui, h.cx); };
  draw();
  assert.ok(h.labels.includes("Other files in runs (134)") && h.labels.includes("and 129 more"));
  assert.ok(!h.labels.includes("image-5") && !h.labels.includes("director/c4"));
  assert.ok(h.labels.includes("Director cannot prove that it made this branch."));
  h.clicks["remove-runs"]({}, { ...h.cx, stop_propagation() {} });
  h.clicks["remove-protected-next"]({}, h.cx);
  h.clicks["remove-kept"]({}, h.cx);
  draw();
  assert.ok(h.labels.includes("director/c4") && h.labels.includes("Unknown (134)"));
  assert.deepEqual([...dialog.selection], ["runs"]);
  h.clicks["remove-protected-prev"]({}, h.cx);
  draw();
  assert.ok(h.labels.includes("Other files in runs (134)"));
  h.clicks["remove-all"]({}, h.cx);
  assert.equal(dialog.selection.size, 0);
});

test("Cancel closes the removal dialog while the preview is still being measured", async () => {
  const h = host(), { view } = await h.main(), calls = [];
  let finish;
  h.git = args => {
    calls.push([...args]);
    return new Promise(resolve => { finish = resolve; });
  };
  h.command(view, "uninstall");
  const dialog = h.init({ ...h.overlay.props, overlay: "removal" });
  const pending = h.drain();
  await new Promise(setImmediate);
  dialog.renderPart(ui, h.cx);
  assert.ok(h.labels.includes("Checking projects and measuring files…"));
  h.clicks["remove-cancel"]({}, h.cx);
  assert.ok(h.closed);
  finish({ code: 0, stdout: JSON.stringify({ preview: "123", groups: [{ id: "install" }] }) });
  await pending;
  assert.ok(!dialog.removal && !dialog.removalError);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("--short") && calls[0].includes("--dry-run"));
});

test("keeping awake is optional and starts only with the chosen end, before the mandate", async () => {
  const h = host(), { view } = await h.main(), calls = [];
  let refuse = true, changed = false;
  const ok = data => ({ code: 0, stdout: JSON.stringify(data) });
  h.exec = (_, args) => {
    if (args[1]?.endsWith("/awake.py")) {
      calls.push([...args.slice(3)]);
      if (args[3] === "battery") return ok({ battery: true });
      return ok(refuse ? { error: "systemd-inhibit is missing." } : { id: "request" });
    }
    if (args[3] !== "away") return;
    if (args[4] === "start") {
      calls.push(["mandate", args[args.indexOf("--until") + 1]]);
      return changed ? { code: 1, stderr: "Ticket changed" } : ok({ id: "M-3" });
    }
    return ok({ mandates: [], ready: [{ id: "T-1", title: "Work", assignee: "dev", snapshot: "hash" }] });
  };
  h.command(view, "away");
  const dialog = h.init(h.overlay.props);
  await h.drain();
  dialog.render();
  assert.equal(h.controls["away-awake"].checked, false);
  assert.deepEqual(calls, []);
  h.controls["away-awake"].on_change(true, h.cx);
  await h.drain();
  dialog.render();
  assert.ok(h.labels.some(label => String(label).includes("On battery.")));
  const start = async () => { h.clicks["away-start"]({}, h.cx); await h.drain(); };
  await start();
  assert.match(dialog.awayError, /missing/);
  const end = String(Math.floor(h.now / 1000) + 3600);
  assert.deepEqual(calls, [["battery"], ["start", end]]);
  refuse = false;
  changed = true;
  await start();
  assert.deepEqual(calls.slice(-3), [["start", end], ["mandate", end], ["stop", "request"]]);
  changed = false;
  await start();
  assert.equal(view.live.awakeAway.mandate, "M-3");
  assert.match(h.noticesOf(view).find(n => n.id === "awakeAway").label, /^Awake until /);
  h.props = space;
  h.files["/app/data/director/ticket-queue.json"] = JSON.stringify({ away: { "/project": [{ id: "M-3", stopped_at: 20 }] } });
  view.pollAway(h.cx);
  await h.drain();
  assert.equal(view.live.awakeAway, undefined);
  assert.deepEqual(calls.at(-1), ["stop", "request"]);
});

test("the bar keeps both timers while hidden and closes only its own requests", async () => {
  const h = host(), { view } = await h.main(), calls = [];
  h.exec = (_, args) => {
    if (!args[1]?.endsWith("/awake.py")) return;
    calls.push([...args.slice(3)]);
    return { code: 0, stdout: "{}" };
  };
  h.visible = false;
  const timer = { until: 4000, last: h.now, folder: view.live.folder };
  view.live.awakeAway = { ...timer, id: "a", mandate: "M-1" };
  view.live.awakeFlows = { ...timer, id: "b" };
  h.files["/app/data/director/ticket-queue.json"] = JSON.stringify({ away: { "/project": [{ id: "M-1", until: 4000 }] } });
  h.now += 601000;
  for (const t of h.timers.filter(t => t.ms === 500 && !t.done)) t.fn(h.cx);
  await h.drain();
  assert.deepEqual(calls, [["pulse", "a"], ["pulse", "b"]]);
  h.noticesOf(view).find(n => n.id === "awakeFlows").actions[0][2](h.cx);
  await h.drain();
  assert.equal(view.live.awakeAway.id, "a");
  assert.equal(view.live.awakeFlows, undefined);
  await view.close(h.cx);
  assert.deepEqual(calls.slice(-2), [["stop", "b"], ["stop", "a"]]);
});

test("the bar reports an interrupted timer and never restarts it after a clock change", async () => {
  const h = host(), { view } = await h.main(), calls = [];
  h.exec = (_, args) => {
    if (!args[1]?.endsWith("/awake.py")) return;
    calls.push([...args.slice(3)]);
    return { code: 0, stdout: JSON.stringify(args[3] === "pulse" ? { error: "The keep-awake timer stopped." } : {}) };
  };
  const tick = async now => {
    h.now = now;
    for (const t of h.timers.filter(t => t.ms === 500 && !t.done)) t.fn(h.cx);
    await h.drain();
  };
  view.live.awakeFlows = { until: 300, last: h.now, folder: view.live.folder, id: "workflow" };
  await tick(26000);
  assert.ok(h.noticesOf(view).some(n => n.failed && n.label.includes("timer stopped")));
  await tick(90000);
  assert.deepEqual(calls, [["pulse", "workflow"]]);
  await tick(300000);
  await tick(1000);
  assert.equal(view.live.awakeFlows, undefined);
  assert.deepEqual(calls.at(-1), ["stop", "workflow"]);
});

test("I'm away wraps Tab at both ends and reveals individual tickets, even when Start is disabled", async () => {
  const h = host();
  await h.main();
  const ready = Array.from({ length: 20 }, (_, i) => ({ id: "T-" + (i + 1), title: "Work", assignee: "dev" }));
  h.exec = (_, args) => args[3] === "away" ? { code: 0, stdout: JSON.stringify({ ready, mandates: [] }) } : undefined;
  const dialog = h.init({ ...space, part: "away", folder: "/project" });
  await h.drain();
  dialog.render(h.cx);
  await h.drain();
  const went = [], focus = [];
  for (const [id, handle] of dialog.directorFocus) handle.focus = () => focus.push(id);
  dialog.awayScroll = { scroll_to_item: i => went.push(i) };
  for (const last of ["away-start", "away-autonomy"]) {
    if (last === "away-autonomy") dialog.selectedTickets.clear();
    h.keyUps = [];
    dialog.render(h.cx);
    assert.deepEqual([h.controls.away.tab_index, h.controls.away.tab_stop], [0, false]);
    const tab = shift => ({ key: "tab", modifiers: { shift } });
    dialog.awayBefore.focus();
    assert.equal(focus.pop(), last);
    dialog.awayAfter.focus();
    assert.equal(focus.pop(), "away-close");
    went.length = 0;
    for (const up of h.keyUps) up(tab(false), h.cx);
    assert.ok(went.length >= ready.length + 4);
    assert.deepEqual(went, went.map((_, i) => i));
  }
});
