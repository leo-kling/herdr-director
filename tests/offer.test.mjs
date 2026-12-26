// node --test tests/offer.test.mjs — The offer of the Director icon in tabs: when it shows, what a click does, and that it never comes back.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { drawBar, host, shell, space } from "./helpers/panes.mjs";

const ANSWER = "/app/data/director/icon-offer.json", COPY = "/app/data/director/layout.json", MINUTE = 60000;
const free = { enabled: false, source: "main", tabsOnly: false };

// A bar whose lead runs. h.icon answers layout.py, by action. h.asked is what it was asked.
async function bar({ files = {}, left = "", icon = {}, wait = MINUTE } = {}) {
  const h = host();
  Object.assign(h.files, files);
  h.asked = [];
  h.icon = { status: free, enable: { ...free, enabled: true, selected: true }, ...icon };
  h.exec = (cmd, args) => {
    if (cmd === "ls") return { code: left ? 0 : 1, stdout: left };
    if (cmd !== "python3" || !args[0].endsWith("/layout.py")) return;
    h.asked.push(args[2]);
    const answer = h.icon[args[2]];
    return Promise.resolve(typeof answer === "function" ? answer() : answer).then(said => said instanceof Error
      ? { code: 1, stdout: "", stderr: said.message + "\n" } : { code: 0, stdout: JSON.stringify(said) });
  };
  const { view, pane } = await h.main();
  view.builtAt = h.now;
  const follow = async () => { h.tick(500, 1); await h.drain(); };
  const notice = (of = view) => h.noticesOf(of).find(n => n.id.startsWith("icon-"));
  const click = async (id, of = view) => { notice(of).actions.find(action => action[0] === id)[2](h.cx); await h.drain(); };
  // The bar draws a cover of its own at first: here the tab is complete.
  view.cover = null;
  view.building = null;
  await follow();
  h.now += wait;
  await follow();
  return { h, view, pane, follow, notice, click };
}

test("the offer is calm, last, has a short name and says what it changes and where to turn it off", async () => {
  const { h, view, notice } = await bar();
  const offer = notice();
  assert.equal(offer.id, "icon-offer");
  assert.ok(offer.calm && offer.short.length <= 6 && !offer.failed);
  assert.match(offer.detail, /every space/);
  assert.match(offer.detail, /Settings → Appearance/);
  assert.deepEqual([...offer.actions].map(([, label]) => label), ["Add the logo", "No thanks"]);
  h.updatesStore.latest = "9.9.9";
  view.notice = "Something else";
  assert.deepEqual([...h.noticesOf(view)].map(n => n.id), ["notice", "update", "icon-offer"]);
  assert.ok(!h.notices?.length, "no toast");
  h.updatesStore.latest = view.notice = null;
  const words = drawBar(h, view);
  assert.ok(words.includes("Add the logo") && words.includes("No thanks"));
});

test("nothing is offered when it is on, unsupported, broken, already a copy or already answered", async () => {
  for (const [why, options] of Object.entries({
    on: { files: { [COPY]: "{}" } }, answered: { files: { [ANSWER]: "{}" } },
    "a kept copy": { left: "/app/layouts:\ndirector-0123456789ab.json\nmain.json\n" },
    "a kept mod": { left: "/app/mods:\ndirector\ndirector-0123456789ab-tabs\n" },
  })) {
    const { h, notice } = await bar(options);
    assert.equal(notice(), undefined, why);
    assert.deepEqual(h.asked, [], `${why}: Herdr is not asked`);
    assert.ok(h.files[ANSWER], `${why}: not asked once it is turned off either`);
  }
  for (const status of [new Error("Unrecognized Herdr version or files."), { ...free, enabled: true }, { message: "The Director copy has changes." }, {}]) {
    const { h, view, notice } = await bar({ icon: { status } });
    assert.equal(notice(), undefined);
    assert.ok(!h.noticesOf(view).some(n => /logo|layout|Herdr/i.test(n.label)), "and no error is shown");
    assert.ok(!h.notices?.length);
    assert.ok(!h.files[ANSWER], "asked again once Herdr can do it");
  }
  // The mod's own folder and the sandbox's harness are not copies.
  assert.ok((await bar({ left: "/app/mods:\ndirector\ndirector-uitest\n" })).notice());
});

test("the check runs once per start, whatever the time and the number of tabs", async () => {
  for (const status of [free, new Error("Unrecognized Herdr version or files.")]) {
    const { h, follow } = await bar({ icon: { status } });
    for (let i = 0; i < 20; i++) { h.now += MINUTE; await follow(); }
    assert.deepEqual(h.asked, ["status"]);
  }
});

test("the first minute is for the lead, and the offer waits for a quiet Overview", async () => {
  const { h, view, follow, notice } = await bar({ wait: MINUTE - 1000 });
  assert.deepEqual([h.asked.length, notice()], [0, undefined]);
  h.now += 1000;
  for (const [key, value] of [["building", { i: 0 }], ["cover", {}], ["ready", false]]) {
    const before = view[key];
    view[key] = value;
    await follow();
    view[key] = before;
    assert.equal(h.asked.length, 0, key);
  }
  view.live.away = { until: h.now / 1000 + 3600, stopped_at: null, tickets: [] };
  await follow();
  assert.equal(h.asked.length, 0, "away");
  view.live.away = null;
  h.panes[0].zoomed = true;
  await follow();
  assert.equal(h.asked.length, 0, "a page");
  h.panes[0].zoomed = false;
  await follow();
  assert.ok(notice());
  // Nothing done: it stays, but not over any of these.
  h.now += 100 * MINUTE;
  assert.ok(notice());
  for (const [key, value] of [["building", { i: 0 }], ["cover", {}]]) {
    const before = view[key];
    view[key] = value;
    assert.equal(notice(), undefined, key);
    view[key] = before;
  }
  h.panes[0].zoomed = true;
  assert.equal(notice(), undefined, "a page");
  h.panes[0].zoomed = false;
  view.live.away = { until: h.now / 1000 + 3600, stopped_at: null, tickets: [] };
  assert.equal(notice(), undefined, "away");
});

test("a lead that has never started is not disturbed", async () => {
  const h = host(), { view, pane } = await h.main();
  pane.program = shell;
  h.exec = (cmd, args) => { assert.ok(!args[0]?.endsWith("/layout.py")); };
  view.cover = view.building = null;
  for (let i = 0; i < 5; i++) { h.now += MINUTE; h.tick(500, 1); await h.drain(); }
  assert.equal([...h.noticesOf(view)].filter(n => n.id.startsWith("icon-")).length, 0);
});

test("one click adds the logo: a working state, then nothing left to say, for every Director tab", async () => {
  let done;
  const { h, view, notice, click } = await bar({ icon: { enable: () => new Promise(resolve => { done = () => resolve({ ...free, enabled: true, selected: true }); }) } });
  const other = Object.create(view); // the tab of another space
  assert.equal(notice(other).id, "icon-offer");
  const add = notice(other).actions[0][2];
  const clicked = click("icon-add");
  await new Promise(setImmediate);
  assert.deepEqual([notice().id, notice(other).id], ["icon-adding", "icon-adding"]);
  assert.ok(notice().calm && !notice().actions);
  add(h.cx); // the other tab still showed the offer
  done();
  await clicked;
  assert.deepEqual([notice(), notice(other)], [undefined, undefined]);
  assert.deepEqual(h.asked, ["status", "enable"], "no second question, and one switch");
  assert.equal(JSON.parse(h.files[ANSWER]).answer, "yes");
});

test("a no is kept for the computer, and a restart does not ask again", async () => {
  const { h, notice, click } = await bar();
  await click("icon-no");
  assert.equal(notice(), undefined);
  assert.equal(JSON.parse(h.files[ANSWER]).answer, "no");
  assert.deepEqual(h.asked, ["status"]);
  const next = await bar({ files: { [ANSWER]: h.files[ANSWER] } });
  assert.deepEqual([next.notice(), next.h.asked.length], [undefined, 0]);
});

test("a failure is said plainly, with a way to Settings and what Herdr has now", async () => {
  const { h, notice, click } = await bar({ icon: { enable: new Error("Herdr refused layout.clone.") } });
  await click("icon-add");
  assert.deepEqual([notice().id, notice().failed], ["icon-failed", true]);
  assert.match(notice().detail, /Herdr refused layout\.clone\.\nHerdr is as it was\./);
  assert.deepEqual(h.asked, ["status", "enable", "status"]);
  await click("icon-settings");
  assert.equal(h.overlay.props.section, "appearance");
  assert.equal(notice(), undefined);
  // A copy that could not be undone: it does not promise anything.
  const kept = await bar({ icon: { enable: () => { kept.h.files[COPY] = "{}"; return new Error("Could not restore the previous layout."); } } });
  kept.h.icon.status = new Error("The Director copy has changes.");
  await kept.click("icon-add");
  assert.match(kept.notice().detail, /Open Settings to see which layout Herdr uses\./);
  kept.notice().dismiss();
  assert.equal(kept.notice(), undefined);
  // It answered with an error, but Herdr has the copy.
  const late = await bar({ icon: { enable: () => { late.h.icon.status = { ...free, enabled: true, selected: true }; return new Error("timeout"); } } });
  await late.click("icon-add");
  assert.equal(late.notice(), undefined);
});

test("a switch whose view has closed is finished by the bar that takes over", async () => {
  const { h, view, follow, notice } = await bar();
  Object.assign(h.iconOffer, { step: "adding", view: { gone: () => false } });
  await follow();
  assert.deepEqual(h.asked, ["status"], "the first view still waits for its answer");
  h.iconOffer.view = { gone: () => true };
  let busy = 2;
  h.icon.status = () => busy-- > 0 ? new Error("Another layout change is running. Try again in a moment.") : { ...free, enabled: true, selected: true };
  await follow();
  assert.equal(notice(), undefined);
  assert.equal(h.asked.length, 4);
  assert.equal(h.iconOffer.step, "over");
  assert.ok(view);
});

test("a choice in Settings answers the offer, and looking at Settings does not", async () => {
  const { h, notice } = await bar();
  const settings = h.init({ ...space, part: "settings" });
  await h.drain();
  assert.ok(notice(), "opening Settings answers nothing");
  settings.scoped(() => {
    settings.section = "appearance";
    settings.render(h.cx);
    h.clicks["s-layout"]({}, h.cx);
    assert.ok(notice(), "nor does the first click, which asks to confirm");
    settings.render(h.cx);
    h.clicks["s-layout"]({}, h.cx);
  });
  await h.drain();
  assert.equal(notice(), undefined);
  assert.equal(JSON.parse(h.files[ANSWER]).answer, "settings");
  assert.equal(h.asked.at(-1), "enable");
});

test("layout.js, which every copy of a layout holds, knows nothing of the offer", () => {
  assert.doesNotMatch(readFileSync(new URL("../mods/director/layout.js", import.meta.url), "utf8"), /offer/i);
});

// ── Open Director with each project ──
const CHOICE = "/app/data/director/startup.json", WINDOWS = "/app/windows.json", KEY = "director-startup";
const projects = (h, view) => [...h.noticesOf(view)].find(n => n.id === "projects-offer");

test("the second question waits for the answer to the first one, then a quiet minute, and never stands beside it", async () => {
  const { h, view, follow, notice, click } = await bar();
  for (let i = 0; i < 5; i++) { h.now += MINUTE; await follow(); }
  assert.ok(notice() && !projects(h, view));
  await click("icon-no");
  await follow();
  assert.equal(projects(h, view), undefined, "one question at a time");
  h.now += MINUTE;
  await follow();
  const offer = projects(h, view);
  assert.equal(offer.label, "Open Director with each project?");
  assert.ok(offer.calm && !notice());
  assert.match(offer.detail, /waits for Start lead/);
  assert.match(offer.detail, /Settings → Startup/);
  view.live.away = { until: h.now / 1000 + 3600, stopped_at: null, tickets: [] };
  assert.equal(projects(h, view), undefined, "away");
});

test("the second question is asked once for the computer, and a click saves the answer", async () => {
  for (const [id, every, asked] of [["projects-yes", true, "yes"], ["projects-no", false, "no"]]) {
    const { h, view, follow } = await bar({ files: { [ANSWER]: "{}" } });
    h.files[WINDOWS] = JSON.stringify({ kept: { main: {} } });
    await follow();
    const other = projects(h, view).actions.find(action => action[0] === id)[2];
    other(h.cx);
    other(h.cx); // the other Director tab still showed it
    await h.drain();
    assert.deepEqual(JSON.parse(h.files[CHOICE]), { version: 1, every, asked });
    assert.equal(h.overlay?.key, every ? KEY : undefined);
    for (let i = 0; i < 3; i++) { h.now += MINUTE; await follow(); }
    assert.equal(projects(h, view), undefined);
  }
  for (const files of [{ [CHOICE]: '{"asked":"no"}' }, { "/app/data/director/state.json": '{"projects":{"/x":{"open":true}}}' }]) {
    const { h, view, follow } = await bar({ files: { [ANSWER]: "{}", ...files } });
    await follow();
    assert.equal(projects(h, view), undefined, "chosen already");
  }
});

test("what Director put back is one calm notice, and a failure leads to Settings", async () => {
  const { h, view, follow } = await bar({ files: { [ANSWER]: "{}", [CHOICE]: '{"every":true,"asked":"yes"}' } });
  await follow();
  const find = () => [...h.noticesOf(view)].filter(n => n.id.startsWith("startup-"));
  // This Herdr does not write windows.json: it did not keep the window.
  assert.deepEqual(find().map(n => n.id), ["startup-blocked"]);
  assert.match(find()[0].detail, /Update Herdr/);
  let opened;
  view.openSettings = section => { opened = section; };
  find()[0].actions[0][2](h.cx);
  assert.deepEqual([opened, find()], ["startup", []]);
  h.startup.said = { kind: "repaired", detail: "Herdr had lost it." };
  const [back] = find();
  assert.deepEqual([back.id, back.detail, back.calm], ["startup-repaired", "Herdr had lost it.", true]);
  back.dismiss();
  assert.deepEqual(find(), []);
  assert.ok(!h.notices?.length, "no toast");
});
