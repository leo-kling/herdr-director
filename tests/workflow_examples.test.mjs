// The small programs inside the ready-made workflows, run as n8n runs them: with $json, $input and $().
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const run = (example, step, items, others = {}) => {
  const flow = JSON.parse(readFileSync(new URL(`../mods/director/workflow/examples/${example}.json`, import.meta.url)));
  const code = flow.nodes.find(node => node.name === step).parameters.jsCode, wrap = list => list.map(json => ({ json }));
  const input = wrap(items), from = name => { const all = wrap(others[name]); return { all: () => all, first: () => all[0] }; };
  return new Function("$json", "$input", "$", code)(items[0], { all: () => input }, from).map(item => item.json);
};
const samples = example => JSON.parse(readFileSync(new URL(`../mods/director/workflow/examples/${example}.json`, import.meta.url))).meta.director.samples;
const ticket = (id, more) => ({ id, title: `Ticket ${id}`, status: "todo", assignee: "lead", questions: 0, updated_at: new Date().toISOString(), ...more });

test("the morning brief names what waits, once, and is silent when nothing does", () => {
  const tickets = [ticket("T-1", { status: "review" }), ticket("T-2", { assignee: "user", questions: 1 }), ticket("T-3", { status: "doing" }), ticket("T-4", { assignee: "user" })];
  const [{ text }] = run("morning-brief", "Keep what waits for you", [{ tickets }]);
  assert.equal(text, "Questions for you:\n- T-2 Ticket T-2\n\nWork to review:\n- T-1 Ticket T-1\n\nYours to do:\n- T-4 Ticket T-4");
  assert.deepEqual(run("morning-brief", "Keep what waits for you", [{ tickets: [ticket("T-3")] }]), []);
});

test("a ticket sleeps after 14 days without a change", () => {
  const ago = days => new Date(Date.now() - days * 86400000 - 1000).toISOString();
  const [found] = run("stale-tickets", "Keep the sleeping ones", [{ tickets: [ticket("T-1", { updated_at: ago(13) }), ticket("T-2", { updated_at: ago(14) }), ticket("T-3", { updated_at: ago(40) })] }]);
  assert.deepEqual([found.count, found.text], [2, "- T-3 Ticket T-3 (todo, 40 days)\n- T-2 Ticket T-2 (todo, 14 days)"]);
});

test("tests are flaky only when the result changes", () => {
  const go = results => run("flaky-tests", "Compare the runs", results.map(ok => ({ body: { ok, output: ok ? "fine" : "expected 12.10" } })));
  assert.deepEqual(go([true, false, true]), [{ bad: 1, all: 3, output: "expected 12.10" }]);
  assert.deepEqual([go([true, true]), go([false, false])], [[], []]);
});

test("only the newest finished run of each CI workflow counts, and one in repair is left alone", () => {
  const ci = (databaseId, workflowName, conclusion, status = "completed") => ({ databaseId, workflowName, conclusion, status });
  const rows = [ci(9, "Tests", "", "in_progress"), ci(8, "Tests", "failure"), ci(7, "Lint", "success"), ci(6, "Lint", "failure"), ci(5, "Deploy", "cancelled"), ci(4, "Deploy", "timed_out")];
  const go = (answer, titles = []) => run("ci-failed", "Find what just failed", [{ tickets: titles.map(title => ({ title })) }], { "List the last runs": [answer] }).map(r => r.databaseId);
  assert.deepEqual(go({ ok: true, output: JSON.stringify(rows) }), [8, 4]);
  assert.deepEqual(go({ ok: true, output: JSON.stringify(rows) }, ["Repair CI: Tests"]), [4]);
  assert.throws(() => go({ ok: false, output: "please run: gh auth login" }), /gh auth login/);
});

test("pull requests that are not drafts are read, the oldest first, and a refusal of gh is said", () => {
  const output = JSON.stringify([{ number: 10, isDraft: false }, { number: 9, isDraft: true }, { number: 2, isDraft: false }]);
  assert.deepEqual(run("pr-review", "Read the list", [{ ok: true, output }]).map(pr => pr.number), [2, 10]);
  assert.throws(() => run("pr-review", "Read the list", [{ ok: false, output: "no remote" }]), /no remote/);
});

test("issues are read the oldest first, without the pull requests GitHub lists with them", () => {
  assert.deepEqual(run("issue-triage", "Only issues", [{ id: 3, number: 10 }, { id: 2, number: 9, pull_request: {} }, { id: 1, number: 2 }]).map(issue => issue.number), [2, 10]);
  assert.deepEqual(run("issue-triage", "Only issues", [{}]), []); // a repository without an open issue
});

test("the addresses of Markdown files are read whole, once, without the ones made up", () => {
  const output = ["docs/a.md:https://site.dev/wiki/Cart_(shop)).", "docs/b.md:https://site.dev/wiki/Cart_(shop)#top", "a.md:https://one.dev/x)[next](https://two.dev)", "a.md:http://localhost:3000",
    "a.md:https://api.example.com/v1", "a.md:https://${HOST}/x", "a.md:http://10.0.0.4/x", "a.md:https://`x`", "a.md:https://quoted.dev/a\"`"].join("\n");
  assert.deepEqual(run("broken-links", "List each one once", [{ ok: true, output }]), [{ url: "https://site.dev/wiki/Cart_(shop)", files: "docs/a.md, docs/b.md" },
    { url: "https://one.dev/x", files: "a.md" }, { url: "https://quoted.dev/a", files: "a.md" }]);
  assert.deepEqual(run("broken-links", "List each one once", [{ ok: false, code: 1, output: "" }]), []); // no address at all
  assert.throws(() => run("broken-links", "List each one once", [{ ok: false, output: "fatal: not a git repository" }]), /not a git/);
});

test("an address is dead when its page or its site is gone, not when it refuses", () => {
  const links = ["https://a.dev", "https://b.dev", "https://c.dev", "https://d.dev"].map(url => ({ url, files: "a.md" }));
  const answers = [{ statusCode: 200 }, { statusCode: 404 }, { statusCode: 403 }, { error: { code: "ENOTFOUND" } }];
  const [found] = run("broken-links", "Keep the dead ones", answers, { "List each one once": links });
  assert.deepEqual([found.count, found.text], [2, "- https://b.dev (answers 404) in a.md\n- https://d.dev (its site is gone) in a.md"]);
  assert.deepEqual(run("broken-links", "Keep the dead ones", [{ statusCode: 200 }], { "List each one once": links }), []);
});

test("an error is read as Sentry sends it, or as a few words", () => {
  const read = body => run("error-ticket", "Read the error", [{ body }])[0];
  assert.deepEqual(read({ data: { event: { issue_id: "77", title: "TypeError", web_url: "https://sentry.example.com/77", culprit: "cart.js" } } }), { key: "77", title: "TypeError", detail: "https://sentry.example.com/77\ncart.js" });
  assert.deepEqual(read({ title: "Disk full", detail: "/var" }), { key: "Disk full", title: "Disk full", detail: "/var" });
  assert.equal(read(undefined).title, "An error without a title");
});

test("Linear's refusal stops the run in its own words", () => {
  assert.throws(() => run("linear-issues", "One item for each", [{ errors: [{ message: "Not authenticated" }] }]), /Not authenticated/);
});

test("the ticket of a piece has a title and a key after any step", () => {
  const { nodes } = JSON.parse(readFileSync(new URL("../mods/director/workflow/pieces/ticket-once.json", import.meta.url)));
  const read = (text, $json) => text.slice(1).replace(/\{\{(.+?)\}\}/g, (_, code) => new Function("$json", "$execution", `return ${code}`)($json, { id: 9 }));
  const body = Object.fromEntries(nodes[1].parameters.bodyParameters.parameters.map(row => [row.name, row.value])), of = json => [read(body.title, json), read(body.id, json), read(nodes[0].parameters.dedupeValue, json)];
  assert.deepEqual(of({ id: 0, title: "Slow" }), ["Slow", "9-0", "0"]);
  assert.deepEqual(of({ body: { ok: true, summary: "Seen.", ticket: "T-5" } }), ["Seen.", "9-T-5", "T-5"]); // the lead answered
  assert.deepEqual(of({ body: { ok: true, code: 0 } }), ["A title for the ticket", "9-9", "9"]);
});

test("the sample data of an example goes through its code, so a test shows the steps after it", () => {
  const given = (example, step) => [].concat(samples(example)[step]).map(item => ({ ok: true, ...item }));
  const ci = run("ci-failed", "Find what just failed", [{ tickets: [] }], { "List the last runs": given("ci-failed", "List the last runs") });
  assert.deepEqual(ci.map(found => found.workflowName), ["Tests"]);
  assert.deepEqual(run("pr-review", "Read the list", given("pr-review", "List the pull requests")).map(pr => pr.isCrossRepository), [false, true]);
  assert.equal(run("issue-triage", "Only issues", given("issue-triage", "Read the issues")).length, 1);
  assert.equal(run("linear-issues", "One item for each", given("linear-issues", "Read your issues"))[0].identifier, "SHOP-12");
  assert.match(run("postgres-report", "Write the report", given("postgres-report", "Query"))[0].report, /orders/);
  const links = run("broken-links", "List each one once", given("broken-links", "Find the addresses"));
  assert.equal(run("broken-links", "Keep the dead ones", given("broken-links", "Open each address"), { "List each one once": links })[0].count, 1);
  assert.match(run("error-ticket", "Read the error", [{ body: samples("error-ticket")["When an error arrives"] }])[0].title, /TypeError/);
});
