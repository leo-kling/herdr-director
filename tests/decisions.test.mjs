// node --test tests/decisions.test.mjs. The Decisions page in the Board tab: its list, answers, drafts and keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { host, noGit, openPage, space } from "./helpers/panes.mjs";

const options = [{ label: "CSV", cost: "No formatting" }, { label: "XLSX", cost: "One more day" }];
const question = (n, more) => ({ id: `D-${n}`, question: `Question ${n}?`, status: "open", revision: 1, kind: "user_choice", wait: true, linked_tickets: ["T-1"],
  options, recommended: "CSV", why: "Works today", answer: null, answer_text: null, answered_at: null, defer_until: null, ...more });
const choice = (n, more) => question(n, { status: "decided_by_lead", wait: false, answer: "CSV", answered_at: "2026-01-02T10:00:00Z", created_at: "2026-01-02T10:00:00Z", acknowledged_at: null, ...more });

// A Board tab on Decisions. decisions is what the store holds: a test changes it as another agent would.
async function page(decisions, { width = 1300 } = {}) {
  const h = host(), { view } = await h.main(), commands = [];
  h.git = () => noGit;
  const store = { decisions, refuse: new Set(), broken: false };
  h.exec = (_, args) => {
    if (args[1] === "board") return store.broken ? { code: 1, stderr: "busy" } : { code: 0, stdout: JSON.stringify({ tickets: [
      { id: "T-1", title: "Export", status: "doing", assignee: "lead", created_at: "2026-01-01", decisions: store.decisions, comments: store.comments },
      { id: "T-2", title: "Import", status: "todo", assignee: "user", created_at: "2026-01-01" }] }) };
    if (args[1] !== "decide" && args[1] !== "comment") return;
    commands.push(Array.from(args).slice(1).filter((arg, i, all) => !["--root", "--queue", "--json"].includes(arg) && !["--root", "--queue"].includes(all[i - 1])));
    if (args[1] === "comment") {
      store.comments = [{ by: "user", at: new Date(h.now).toISOString(), text: args.at(-1) }];
      return { code: 0, stdout: "{}" };
    }
    const action = args[2], id = args.find(arg => /^D-/.test(arg)), text = args.find(arg => arg.startsWith("--text="))?.slice(7), option = args.find(arg => arg.startsWith("--option="))?.slice(9);
    if (store.refuse.has(id)) return { code: 4, stderr: `${id} changed or was resolved. Review the latest decision before retrying.` };
    const until = args.find(arg => arg.startsWith("--defer-until="))?.slice(14), old = store.decisions.find(d => d.id === id);
    const next = action === "add" ? question(9, { created_by: "user", question: args.at(-1) }) : { ...old, revision: old.revision + (action === "ack" ? 0 : 1),
      ...action === "ack" ? { acknowledged_at: "2026-01-03T10:00:00Z" } : action === "drop" ? { status: "dropped" }
        : action === "revert" ? { status: "reverted", reverted_at: "2026-01-03T10:00:00Z", revert_ticket: "T-2" }
        : until ? { status: "deferred", defer_until: until } : { status: "answered", answer: option ?? text, answer_text: option && text ? text : null, answered_at: "2026-01-03T10:00:00Z" } };
    store.decisions = action === "add" ? [...store.decisions, next] : store.decisions.map(d => d.id === id ? next : d);
    return { code: 0, stdout: JSON.stringify(next) };
  };
  await openPage(h, view, "decisions");
  const tab = view;
  const p = Object.assign(h, { store, commands, tab,
    async settle(ms = 500) { for (let i = 0; i < 2; i++) { h.now += ms; tab.syncPage(h.cx); await h.drain(); } p.draw(); },
    async reread() { await p.settle(2500); },
    draw() {
      for (const map of [h.controls, h.clicks, h.tips]) for (const id of Object.keys(map)) delete map[id];
      h.labels.length = 0;
      tab.render(h.cx);
      return h.labels;
    },
    async click(id) { p.draw(); h.clicks[id]({}, h.cx); await h.drain(); p.draw(); },
    async key(key, { mod = false } = {}) {
      const e = { key, keystroke: (mod ? "cmd-" : "") + key, key_char: key.length === 1 && !mod ? key : undefined, modifiers: mod ? { platform: true } : {} };
      const taken = tab.keys.key(e, h.cx);
      await h.drain();
      p.draw();
      return taken;
    },
    async resize(width) { p.draw(); h.controls["decisions-page"].on_size_change({ width }, h.cx); p.draw(); },
    command: id => p.part.pageCommands().find(item => item.id === id),
    has: words => p.draw().some(label => String(label).includes(words)) });
  Object.defineProperty(p, "part", { get: () => tab.decisions });
  await h.drain();
  await p.settle();
  await p.resize(width);
  await p.settle();
  return p;
}
const row = (id, p) => p.part.rows.shown().includes(id);

test("the list has what waits first, and the oldest question is open", async () => {
  const p = await page([choice(5), question(2), question(1), question(3, { status: "deferred", defer_until: "2027-01-04" }), question(4, { status: "answered", answer: "CSV" })]);
  const labels = p.draw().slice(p.labels.indexOf("Needs you")), order = ["Needs you", "Lead chose", "Later", "Done"].map(title => labels.indexOf(title));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order[0] >= 0);
  assert.deepEqual([...p.part.rows.shown()], ["D-1", "D-2", "D-5", "D-3"], "what is done is folded");
  assert.equal(p.part.selected, "D-1");
  assert.ok(!p.labels.some(label => /^\d+ open$/.test(label)), "the group has the number, once");
  assert.ok(p.has("Recommended: CSV. Works today"));
  assert.ok(p.has("T-1 · Lead"));
  assert.equal(p.part.answer, undefined, "nothing is chosen for the user, not even the recommendation");
  assert.equal(p.clicks["decision-send"], undefined);
});

test("an answer takes two steps, sends the revision on screen and opens the next question", async () => {
  const p = await page([question(1, { revision: 3 }), question(2)]);
  await p.click("decision-option-1");
  assert.deepEqual(p.commands, [], "a choice sends nothing");
  p.part.note.type("  Keep the header\n");
  await p.click("decision-send");
  assert.deepEqual(p.commands, [["decide", "answer", "D-1", "--revision", "3", "--text=  Keep the header\n", "--option=XLSX"]]);
  assert.equal(p.part.selected, "D-2");
  assert.equal(p.part.note.value(), "");
  assert.ok(p.has("Answer sent"));
  await p.click("decision-option-0");
  p.part.note.type("   ");
  await p.key("enter", { mod: true });
  assert.deepEqual(p.commands[1], ["decide", "answer", "D-2", "--revision", "1", "--option=CSV"], "a note of spaces is no note");
  assert.equal(p.part.selected, null);
  assert.ok(p.has("Nothing needs you"));
});

test("every push question explains permission without guessing which answer grants it", async () => {
  const p = await page([question(1, { categories: ["integration"], integration: "push", question: "Keep main local?",
    options: [{ label: "Yes", cost: "Keep local" }, { label: "No", cost: "Push to main" }], recommended: "Yes" })]);
  for (const key of [null, "1", "2", "2"]) {
    if (key) await p.key(key);
    assert.ok(p.has("A yes lets the lead push the work described above."));
    assert.ok(!p.has("Nothing is merged or pushed."));
  }
  assert.deepEqual(p.commands, []);
});

test("a question about a merge says that a yes merges, and an ordinary question grants neither", async () => {
  const p = await page([question(1), question(2, { question: "Merge the export into main?", merge: { dev: "export", hash: "0123456789" } })]);
  assert.ok(p.has("Nothing is merged or pushed."));
  p.part.show("D-2", p.cx);
  assert.ok(p.has("With your yes, the lead merges this version. Nothing is pushed."));
  assert.ok(!p.has("Nothing is merged or pushed."));
});

test("a question about somebody else's request shows it, and says what each answer does", async () => {
  const CHOICES = ["Accept as it is", "Accept, then correct", "Ask for changes", "Comment and wait", "Refuse"], head = "a".repeat(40);
  const asked = question(1, { request: { host: "github", number: 12, head }, options: CHOICES.map(label => ({ label, cost: "What it changes" })), recommended: CHOICES[1] });
  const p = await page([asked, question(2)]), opened = [], request = { host: "github", number: 12, url: "https://github.com/acme-shop/web/pull/12", own: false, author: "mia", state: "open", head,
    checks: "failed", review: "none", conflict: false, unread: 0, at: "2026-01-01T10:00:00Z", size: { files: 4, added: 120, removed: 8 } };
  p.cx.open_url = url => opened.push(url);
  assert.ok(p.has("PR #12") && !p.clicks["decision-request-open"], "a ticket without the request still names it");
  const give = change => Object.assign(p.part.board.byId.get("T-1"), { request: { ...request, ...change } });
  give({});
  assert.ok(p.has("Checks failed") && p.has("By mia · 4 files, +120 −8"));
  await p.click("decision-request-open");
  assert.deepEqual(opened, [request.url]);
  assert.ok(p.has("Only a choice above lets it merge or close."));
  for (const [i, words] of ["The lead merges this version on GitHub.", "The lead merges this version on GitHub, then corrects it in a ticket of its own.", "Nothing is merged or closed.", "Nothing is merged or closed.", "The lead closes it on GitHub"].entries()) {
    await p.click("decision-option-" + i);
    assert.ok(p.has(words), CHOICES[i]);
  }
  give({ head: "b".repeat(40) });
  assert.ok(p.has("Newer commits came since this question."));
  give({ state: "merged", head: "b".repeat(40) });
  assert.ok(!p.has("Newer commits") && p.has("PR #12 is over."));
  await p.key("down");
  p.part.show("D-2", p.cx);
  assert.ok(!p.has("PR #12") && p.has("Nothing is merged or pushed."));
});

test("words alone are an answer, and a second click takes a choice back", async () => {
  const p = await page([question(1)]);
  await p.click("decision-option-0");
  assert.equal(p.part.answer.option, "CSV");
  await p.click("decision-option-0");
  assert.equal(p.part.answer, undefined);
  p.part.note.type("Neither: JSON");
  await p.click("decision-send");
  assert.deepEqual(p.commands, [["decide", "answer", "D-1", "--revision", "1", "--text=Neither: JSON"]]);
  p.part.show("D-1", p.cx);
  assert.ok(p.has("Neither: JSON"));
});

test("a question that changed keeps the words, and nothing is sent until the user has read it again", async () => {
  const p = await page([question(1)]);
  await p.click("decision-option-1");
  p.part.note.type("For the accountant");
  p.store.decisions = [question(1, { revision: 2, question: "Another question?" })];
  await p.reread();
  assert.ok(p.has("This question changed"));
  assert.equal(p.clicks["decision-send"], undefined);
  await p.key("enter", { mod: true });
  assert.deepEqual(p.commands, []);
  await p.click("decision-keep");
  assert.ok(!p.has("This question changed"));
  await p.click("decision-send");
  assert.deepEqual(p.commands, [["decide", "answer", "D-1", "--revision", "2", "--text=For the accountant", "--option=XLSX"]]);
  // An option that is gone cannot be kept.
  const q = await page([question(1)]);
  await q.click("decision-option-1");
  q.store.decisions = [question(1, { revision: 2, options: [options[0]] })];
  await q.reread();
  await q.click("decision-keep");
  assert.equal(q.part.answer, undefined);
});

test("an answer refused by the store says why and stays", async () => {
  const p = await page([question(1)]);
  p.store.refuse.add("D-1");
  await p.click("decision-option-0");
  await p.click("decision-send");
  assert.ok(p.has("D-1 changed or was resolved"));
  assert.equal(p.part.answer.option, "CSV");
  assert.equal(p.part.selected, "D-1");
});

test("a draft waits for its question: after another one, another page and a closed page", async () => {
  const p = await page([question(1), question(2)]);
  await p.click("decision-option-1");
  p.part.note.type("Draft");
  p.part.show("D-2", p.cx);
  assert.equal(p.part.note.value(), "");
  assert.ok(p.draw().includes("Draft"), "the list says so");
  for (const next of ["director-board", "director-team", "director-decisions"]) {
    await p.click(next);
    await p.settle();
  }
  assert.equal(p.tab.page, "decisions", "a draft never holds the user on its page");
  p.part.show("D-1", p.cx);
  assert.equal(p.part.note.value(), "Draft");
  p.part.close();
  await p.settle();
  p.part.selected = null;
  await p.settle();
  assert.equal(p.part.note.value(), "Draft");
  assert.equal(p.part.answer.option, "XLSX");
});

test("Later defers to a day and moves on, and any other day can be typed", async () => {
  const p = await page([question(1), question(2)]);
  assert.equal(await p.key("h"), true);
  const labels = p.draw();
  assert.ok(labels.includes("Tomorrow") && labels.includes("Another date…"));
  p.part.later(p.part.decision, "2027-01-04", p.cx);
  await p.drain();
  assert.deepEqual(p.commands[0], ["decide", "answer", "D-1", "--revision", "1", "--defer-until=2027-01-04"]);
  assert.equal(p.part.selected, "D-2");
  p.part.setMode("later", p.cx);
  p.part.until.type("2027-02-01");
  await p.click("decision-confirm");
  assert.deepEqual(p.commands[1], ["decide", "answer", "D-2", "--revision", "1", "--defer-until=2027-02-01"]);
  // It can still be answered before that day.
  p.part.show("D-2", p.cx);
  await p.click("decision-option-0");
  await p.click("decision-send");
  assert.deepEqual(p.commands[2], ["decide", "answer", "D-2", "--revision", "2", "--option=CSV"]);
});

test("Drop and Revert ask first, for the revision they were opened on", async () => {
  const p = await page([question(1), choice(2)]);
  p.command("decision-drop").run(p.cx);
  assert.ok(p.has("Nothing is approved"));
  assert.deepEqual(p.commands, []);
  p.store.decisions = [question(1, { revision: 2 }), choice(2)];
  await p.reread();
  assert.ok(!p.has("Nothing is approved"), "a new revision closes the confirmation");
  p.command("decision-drop").run(p.cx);
  await p.click("decision-confirm");
  assert.deepEqual(p.commands, [["decide", "drop", "D-1", "--revision", "2"]]);
  p.part.show("D-2", p.cx);
  await p.click("decision-revert");
  assert.ok(p.has("Undo “CSV”?") && p.has("No code changes now"));
  await p.key("escape");
  assert.ok(!p.has("Undo “CSV”?"));
  await p.click("decision-revert");
  await p.click("decision-confirm");
  assert.deepEqual(p.commands[1], ["decide", "revert", "D-2", "--revision", "1"]);
  assert.ok(p.has("reverted"));
  assert.ok(p.clicks["decision-ticket-T-2"], "its follow-up ticket is one click away");
});

test("Ask the lead comments on the ticket and leaves the question open", async () => {
  const p = await page([question(1)]);
  p.command("decision-ask").run(p.cx);
  await p.click("decision-confirm");
  assert.deepEqual(p.commands, [], "nothing to ask");
  p.part.ask.type("What about dates?");
  await p.key("enter", { mod: true });
  assert.deepEqual(p.commands, [["comment", "T-1", "--by", "user", "--", "About D-1: What about dates?"]]);
  assert.equal(p.part.decision.status, "open");
});

test("OK keeps a choice of the lead and shows the next one, OK to all names those that changed", async () => {
  const p = await page([choice(1), choice(2), choice(3, { revision: 4 })]);
  assert.ok(p.has("Nothing needs you") && p.has("The lead made 3 choices"));
  p.part.show("D-3", p.cx);
  assert.equal(p.clicks["decision-option-0"], undefined, "its options are only there to read");
  await p.key("enter");
  assert.deepEqual(p.commands, [["decide", "ack", "D-3", "--revision", "4"]]);
  assert.equal(p.part.selected, "D-2");
  p.store.refuse.add("D-2");
  p.part.acknowledgeAll(p.cx);
  await p.drain();
  assert.deepEqual(p.commands.slice(1).map(args => args[2]), ["D-1", "D-2"]);
  assert.equal(p.part.failed, "Changed meanwhile, review again: D-2");
  assert.ok(p.has(p.part.failed));
  await p.reread();
  assert.ok(row("D-2", p) && !row("D-1", p));
});

test("the user asks a question of their own about one or more tickets", async () => {
  const p = await page([]);
  await p.click("decision-new");
  const { form } = p.part;
  await p.click("decision-create");
  assert.ok(p.has("Name the ticket"));
  form.tickets.type("T-1, T-2");
  form.question.type("Which format?");
  await p.click("decision-create");
  assert.ok(p.has("Give each option a name"));
  // Reading another decision, or Esc, does not lose it.
  await p.key("escape"); // out of the field
  form.question.blur();
  assert.equal(p.part.form, form);
  await p.key("escape");
  assert.equal(p.part.form, null);
  await p.click("decision-new");
  assert.equal(p.part.form, form);
  assert.equal(form.question.value(), "Which format?");
  form.options.forEach(({ label, cost }, i) => { label.type(options[i].label); cost.type(options[i].cost); });
  await p.click("decision-new-add");
  await p.click("decision-new-remove-2");
  await p.click("decision-new-pick-1");
  form.why.type("Dates");
  await p.click("decision-create");
  assert.deepEqual(p.commands, [["decide", "add", "--by", "user", "--kind", "user_choice", "--recommend=XLSX", "--why=Dates", "--wait", "--link=T-2",
    "--option", "CSV", "No formatting", "--option", "XLSX", "One more day", "--", "T-1", "Which format?"]]);
  assert.equal(p.part.form, null);
  assert.equal(p.part.selected, "D-9");
  await p.click("decision-new");
  p.part.form.question.type("Another one?");
  await p.click("decision-new-cancel");
  await p.click("decision-new");
  assert.equal(p.part.form.question.value(), "", "Cancel throws it away");
});

test("an option or a cost can start with a minus sign", async () => {
  const p = await page([]);
  await p.click("decision-new");
  const { form } = p.part, texts = [["-20% off", "-20%"], ["Monthly", "0"]];
  form.tickets.type("T-1");
  form.question.type("Which price?");
  form.options.forEach(({ label, cost }, i) => { label.type(texts[i][0]); cost.type(texts[i][1]); });
  form.why.type("Simple");
  await p.click("decision-create");
  const [args] = p.commands, at = args.indexOf("--option");
  assert.deepEqual(args.slice(at, at + 6), ["--option", " -20% off", " -20%", "--option", "Monthly", "0"], "Python before 3.12 refuses it without the space");
  assert.ok(args.includes("--recommend= -20% off"), "the recommended option has the same name");
});

test("tickets that cannot be read leave the last decisions to read and nothing to send", async () => {
  const p = await page([question(1), choice(2)]);
  await p.click("decision-option-0");
  p.store.broken = true;
  await p.reread();
  assert.ok(p.has("Cannot read tickets"));
  assert.ok(p.has("Question 1?"));
  for (const id of ["decision-send", "decision-option-1", "decision-later", "decision-new"]) assert.equal(p.clicks[id], undefined, id);
  await p.key("2");
  await p.key("enter", { mod: true });
  assert.deepEqual(p.commands, []);
  assert.equal(p.part.answer.option, "CSV");
});

test("every key of the page works, and none while the user types", async () => {
  const p = await page([question(1), question(2), choice(3)]);
  await p.key("j");
  assert.equal(p.part.selected, "D-2", "beside the list, the detail follows");
  await p.key("k");
  await p.key("2");
  assert.equal(p.part.answer.option, "XLSX");
  await p.key("3");
  assert.equal(p.part.answer.option, "XLSX", "there is no third option");
  p.part.directorTyped = { key: "1", at: Date.now() };
  await p.key("1");
  assert.equal(p.part.answer.option, "XLSX");
  await p.key("end");
  assert.equal(p.part.selected, "D-3");
  await p.key("enter");
  assert.deepEqual(p.commands, [["decide", "ack", "D-3", "--revision", "1"]]);
  await p.key("/");
  p.part.query.type("question 2");
  p.draw();
  assert.deepEqual([...p.part.rows.shown()], ["D-2"]);
  await p.key("escape");
  assert.equal(p.part.searching, false);
  assert.equal(p.part.rows.shown().length, 2);
  assert.equal(await p.key("escape"), false, "nothing left to close");
});

test("a narrow page shows the list, then one decision with a way back", async () => {
  const p = await page([question(1), question(2)], { width: 700 });
  assert.equal(p.part.selected, null, "it opens on the list");
  assert.ok(p.controls["decision-list"] && !p.controls["decision-detail"]);
  await p.key("j");
  assert.equal(p.part.selected, null);
  await p.key("enter");
  p.draw();
  assert.ok(p.controls["decision-detail"] && !p.controls["decision-list"]);
  await p.click("view-back");
  assert.ok(p.controls["decision-list"]);
  await p.resize(900);
  await p.settle();
  assert.ok(p.controls["decision-list"] && p.controls["decision-detail"]);
});

test("a link opens its decision, even one that is done", async () => {
  const p = await page([question(1), question(2, { status: "answered", answer: "CSV", answer_text: "Note" })]);
  p.tab.showDecision("D-2", p.cx);
  assert.equal(p.part.selected, "D-2");
  assert.ok(row("D-2", p) || p.draw() && row("D-2", p), "its group unfolds");
  assert.ok(p.has("Your note"));
  p.part.openTicket("T-1", p.cx);
  assert.equal(p.tab.board.current?.id ?? p.tab.asked?.id, "T-1");
});

test("without any question, one empty page says it at every width", async () => {
  const p = await page([]);
  for (const width of [1300, 600]) {
    await p.resize(width);
    assert.ok(p.has("No questions yet") && !p.has("Nothing needs you"), String(width));
  }
  await p.resize(1300);
  await p.click("decision-new");
  assert.ok(p.controls["decision-list"] && p.controls["decision-form"], "a new question stands beside the list");
});

test("one more letter does not confirm an answer to a question that changed", async () => {
  const p = await page([question(1)]);
  await p.click("decision-option-1");
  p.store.decisions = [question(1, { revision: 2, question: "Another question?" })];
  await p.reread();
  p.part.note.type("More");
  assert.ok(p.has("This question changed"));
  await p.key("enter", { mod: true });
  assert.deepEqual(p.commands, []);
  await p.click("decision-keep");
  await p.click("decision-send");
  assert.deepEqual(p.commands, [["decide", "answer", "D-1", "--revision", "2", "--text=More", "--option=XLSX"]]);
});

test("an answer on its way does not move the user off the decision they opened meanwhile", async () => {
  const p = await page([question(1), question(2), question(3)]);
  await p.click("decision-option-0");
  p.clicks["decision-send"]({}, p.cx);
  p.part.show("D-3", p.cx);
  await p.drain();
  assert.equal(p.part.selected, "D-3");
  p.part.show("D-2", p.cx);
  await p.click("decision-option-0");
  p.store.refuse.add("D-2");
  p.clicks["decision-send"]({}, p.cx);
  p.part.show("D-3", p.cx);
  await p.drain();
  assert.equal(p.part.failed, null, "D-3 did not fail");
  assert.ok(p.has("D-2 changed or was resolved"), "the refusal still shows");
});

test("words for the lead and a question being written survive a new revision and a closed page", async () => {
  const p = await page([question(1), question(2)]);
  p.command("decision-ask").run(p.cx);
  p.part.ask.type("What about dates?");
  p.store.decisions = [question(1, { revision: 2 }), question(2)];
  await p.reread();
  p.command("decision-ask").run(p.cx);
  assert.equal(p.part.ask.value(), "What about dates?");
  await p.click("decision-confirm");
  p.command("decision-ask").run(p.cx);
  assert.equal(p.part.ask.value(), "", "sent");
  await p.key("escape");
  await p.click("decision-new");
  const { form } = p.part;
  form.question.type("Which bank?");
  form.options[1].cost.type("Two days");
  form.wait = false;
  p.part.close();
  await p.settle();
  await p.click("decision-new");
  assert.notEqual(p.part.form, form);
  assert.deepEqual([p.part.form.question.value(), p.part.form.options[1].cost.value(), p.part.form.wait], ["Which bank?", "Two days", false]);
});

test("a question left empty is not kept: the next one starts from the decision on screen", async () => {
  const p = await page([question(1), question(2)]);
  await p.click("decision-new");
  assert.equal(p.part.form.tickets.value(), p.part.decision.linked_tickets[0]);
  p.part.close();
  await p.settle();
  const other = p.part.decisions.find(d => d.id !== p.part.selected);
  other.linked_tickets = ["T-77"];
  p.part.show(other.id, p.cx);
  await p.click("decision-new");
  assert.equal(p.part.form.tickets.value(), "T-77");
});

test("OK to all in a search keeps the choices it shows, not the others", async () => {
  const p = await page([choice(1, { question: "Cart color" }), choice(2, { question: "Cart size" }), choice(3, { question: "Bank" })]);
  p.part.search(p.cx);
  p.part.query.type("cart");
  p.draw();
  p.controls["decision-rows-list"].on_size_change({ width: 340, height: 600 }, p.cx);
  p.draw();
  p.part.rows.press = { x: 320, modifiers: {} }; // on the words of the group
  p.controls["decision-rows"].on_item_click("glead", p.cx);
  await p.drain();
  assert.deepEqual(p.commands.map(args => args[2]), ["D-2", "D-1"]);
});

test("words for the lead stay with their decision, over another one and a closed page", async () => {
  const p = await page([question(1), question(2)]), ask = id => { p.part.show(id, p.cx); p.command("decision-ask").run(p.cx); return p.part.ask; };
  ask("D-1").type("What about dates?");
  assert.equal(ask("D-2").value(), "");
  assert.equal(ask("D-1").value(), "What about dates?");
  p.part.close();
  await p.settle();
  assert.equal(ask("D-1").value(), "What about dates?");
});

test("closing the tab while sending leaves no draft for a saved answer, note or question", async () => {
  for (const kind of ["answer", "note", "ask"]) {
    const p = await page([question(1)]);
    if (kind === "ask") {
      p.command("decision-ask").run(p.cx);
      p.part.ask.type("Which dates?");
    } else {
      if (kind === "note") await p.click("decision-option-1");
      p.part.note.type("Include dates");
    }
    p.tab.scoped(() => p.part.submit(p.cx));
    p.tab.close();
    p.tab.closed = true;
    await p.drain();
    const next = p.init(space);
    await p.drain();
    await openPage(p, next, "board");
    assert.equal(next.unsavedTexts().length, 0, kind);
    await openPage(p, next, "decisions");
    const part = next.decisions;
    part.open("D-1", p.cx);
    assert.equal(part.unsent(part.decision), "");
    if (kind === "ask") {
      part.setMode("ask", p.cx);
      assert.equal(part.ask.value(), "");
    }
    assert.equal(next.unsavedTexts().length, 0, kind);
  }
});

test("words typed for a question that is settled meanwhile can be copied, then discarded", async () => {
  const p = await page([question(1), question(2)]);
  p.part.note.type("A long answer");
  p.store.decisions = [question(1, { status: "dropped", revision: 2 }), question(2)];
  await p.reread();
  p.part.show("D-1", p.cx);
  assert.ok(p.has("You typed this and it was not sent") && p.has("A long answer"));
  await p.click("decision-unsent-discard");
  assert.ok(!p.has("A long answer"));
});

test("what is typed while the answer leaves is not dropped with it", async () => {
  const p = await page([question(1), question(2)]);
  p.part.note.type("Yes");
  p.part.submit(p.cx);
  p.part.note.type("Yes, and tell the bank");
  await p.drain();
  assert.equal(p.part.selected, "D-1");
  assert.ok(p.has("Yes, and tell the bank"));
});

test("two tabs send the answer visible in the tab that submits", async () => {
  const p = await page([question(1)]), a = p.part;
  const b = new a.constructor({ root: a.board.root, decisions: p.store.decisions }, a.owner);
  b.open("D-1", p.cx);
  a.note.type("Wait for review");
  b.note.type("Proceed");
  p.draw();
  await p.click("decision-send");
  assert.ok(p.commands[0].includes("--text=Wait for review"));
});

test("no search results leaves no decisions for the keyboard", async () => {
  const p = await page([choice(1), choice(2)]);
  p.part.search(p.cx);
  p.part.query.type("no such word");
  assert.ok(p.has("No match"));
  p.part.query.blur();
  await p.key("down");
  assert.ok(!p.part.selected);
  assert.equal(p.part.rows.shown().length, 0);
});

test("OK to all shows a refusal with no decision selected", async () => {
  const p = await page([choice(1), choice(2)]);
  p.store.refuse.add("D-1");
  p.command("decision-ok-all").run(p.cx);
  await p.drain();
  assert.ok(p.has("Changed meanwhile, review again: D-1"));
});

test("Ask the lead says when the comment stayed in the backlog", async () => {
  for (const notify of [null, { kind: "comment" }]) {
    const p = await page([question(1)]), exec = p.exec;
    p.exec = (cmd, args) => args[1] === "comment" ? { code: 0, stdout: JSON.stringify({ notify, queued: Boolean(notify) }) } : exec(cmd, args);
    p.command("decision-ask").run(p.cx);
    p.part.ask.type("Which one?");
    await p.click("decision-confirm");
    assert.equal(p.part.directorToast.words, notify ? "Sent to the lead" : "Comment saved. T-1 is in the backlog, so the lead is not told");
  }
});

test("Tab brings each control of a question into view: its row is a direct child of what scrolls", async () => {
  const p = await page([question(1)]), { part } = p;
  const rows = handle => {
    const went = [];
    handle.scroll_to_item = i => went.push(i);
    p.keyUps = [];
    p.draw();
    for (const up of p.keyUps) up({ key: "tab" }, p.cx);
    assert.deepEqual(went, went.map((_, i) => i));
    return went.length;
  };
  part.scroll = { release() {} };
  assert.equal(rows(part.scroll), 6, "the question, why, both options separately, the note and the buttons");
  await p.click("decision-new");
  part.formScroll = { release() {} };
  const before = rows(part.formScroll);
  assert.ok(before >= 13, `${before} rows`);
  await p.click("decision-new-add");
  assert.equal(rows(part.formScroll), before + 1, "each option is one row");
});

test("a failed refresh explains the lock once above the visible question or form and keeps drafts", async () => {
  for (const form of [false, true]) {
    const p = await page([question(1)]);
    if (form) await p.click("decision-new");
    else await p.key("2");
    const field = () => form ? p.part.form.question : p.part.note;
    field().type("Keep this");
    p.store.broken = true;
    await p.reread();
    for (const width of [420, 1200]) {
      await p.resize(width);
      assert.equal(p.labels.filter(s => s.includes("Cannot read tickets")).length, 1);
      assert.equal(p.clicks["decision-send"], undefined);
    }
    p.store.broken = false;
    await p.reread();
    assert.ok(!p.has("Cannot read tickets"));
    assert.equal(field().value(), "Keep this");
    if (!form) {
      await p.click("decision-send");
      assert.ok(p.commands[0].includes("--option=XLSX"));
    }
  }
});

test("number keys reveal the row selected or cleared, including after extra context", async () => {
  const options = Array.from({ length: 9 }, (_, i) => ({ label: "Choice " + (i + 1), cost: "Shipping. ".repeat(20) }));
  const p = await page([question(1, { options, categories: ["product"], user_limit: "Only local" })]);
  const jumps = [];
  p.part.scroll = { scroll_to_item: i => jumps.push(i), release() {} };
  await p.resize(420);
  await p.key("9");
  assert.equal(p.part.answer.option, "Choice 9");
  await p.key("9");
  assert.ok(!p.part.answer?.option);
  await p.key("1");
  assert.deepEqual(jumps, [12, 12, 4]);
  assert.deepEqual(p.commands, []);
});

test("search includes notes beside options and answers in words", async () => {
  const p = await page([question(1, { status: "answered", answer: "CSV", answer_text: "Include HEADERS" }),
    question(2, { status: "answered", answer: "Skip headers" })]);
  await p.key("/");
  p.part.query.type("headers");
  p.draw();
  assert.ok(row("D-1", p) && row("D-2", p));
});
