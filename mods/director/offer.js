// The two offers of the bar, each once per computer, never turned on without a click: the Director icon in tabs, then Director with each project.
// layout.js is not the place for it: each copy of a layout holds that file, and a change there marks the copies out of date.
import { appHome, exec, readTextFile, writeTextFile } from "herdr";
import { awayActive, engineIn, redraw, settingsDir, updates } from "./common.js";
import { dropSaid, readChoice, saidOfStartup, saveStartup, startupAnswered } from "./startup.js";

const LEAD_FIRST_MS = 60000; // the first minute of a lead is for the lead
// One for the window, so two Director tabs give one answer. It outlives a reload of the mod.
// step: checking, then open (the offer can show), adding, failed, or over (answered, or nothing to offer until the next start).
const offer = globalThis[Symbol.for("director.iconOffer")] ??= {};
const answerPath = () => `${settingsDir()}/icon-offer.json`, copyPath = () => `${settingsDir()}/layout.json`;

async function iconLayout(action) {
  const r = await exec("python3", [`${appHome()}/mods/director/layout.py`, appHome(), action], { timeout: 240000 });
  if (r.code !== 0) throw new Error(r.stderr?.trim() || "Herdr did not answer.");
  return JSON.parse(r.stdout);
}
// The first answer is kept. One that cannot be saved still counts until the next start.
const keepAnswer = answer => writeTextFile(answerPath(), JSON.stringify({ answer, at: new Date(Date.now()).toISOString() }) + "\n", null).catch(() => {});
function endOffer() {
  Object.assign(offer, { step: "over", error: null, view: null, answered: Date.now() });
  redraw();
}
// Yes, no, or a change made in Settings: it never comes back.
export function answerOffer(answer) {
  endOffer();
  return keepAnswer(answer);
}

async function canOffer() {
  if (await readTextFile(answerPath()) !== null) return false;
  // Someone who has a copy, or whose edited copy was kept, has chosen already. They are not asked after they turn it off.
  const had = await readTextFile(copyPath()) !== null
    || /^director-[0-9a-f]{12}/m.test((await exec("ls", ["layouts", "layouts/.state", "mods"].map(name => `${appHome()}/${name}`))).stdout);
  if (had) { await keepAnswer("settings"); return false; }
  const state = await iconLayout("status"); // refuses another version of Herdr and tabs it cannot change
  return state.enabled === false && !state.message;
}

const quiet = view => Boolean(view.ready && view.leadSince && Date.now() - view.leadSince >= LEAD_FIRST_MS && !view.building && !view.cover
  && !view.paged && !view.exiting && !updates.busy && !awayActive(view.live?.away));

// From the bar's timer. The check runs once per start of Herdr, the first time the offer could show.
export function followOffer(view, cx) {
  followIcon(view, cx);
  followProjects(view, cx);
}
function followIcon(view, cx) {
  if (offer.step === "over" || offer.step === "failed") return;
  if (!view.leadSince && engineIn(view.leadOf(view.inTab()))) view.leadSince = Date.now();
  if (offer.step === "adding") {
    // The answer of a command is lost with the view that started it.
    if (offer.view !== view && offer.view?.gone()) { offer.view = view; cx.spawn(cx => settleIcon(cx, "The switch was interrupted."), { owner: null }); }
    return;
  }
  if (offer.step || !view.onOverview() || !quiet(view)) return;
  offer.step = "checking";
  cx.spawn(async () => {
    const can = await canOffer().catch(() => false); // the offer itself never shows an error
    if (offer.step !== "checking") return; // answered in Settings meanwhile
    offer.step = can ? "open" : "over";
    if (can) redraw();
  }, { owner: null });
}

// What Herdr really has after a switch that failed or whose answer was lost. status also undoes one that was cut short.
async function settleIcon(cx, error) {
  let state;
  for (let i = 0; i < 120; i++) {
    try { state = await iconLayout("status"); break; } catch (e) { if (!/Another layout change is running/.test(e.message)) break; }
    await cx.sleep(500);
  }
  if (state?.enabled && state.selected) return endOffer();
  const back = await readTextFile(copyPath()).then(text => text === null, () => false);
  Object.assign(offer, { step: "failed", view: null, error: `${error}\n${back ? "Herdr is as it was." : "Open Settings to see which layout Herdr uses."}` });
  redraw();
}
function addIcon(view, cx) {
  if (offer.step !== "open") return; // answered in the other tab
  Object.assign(offer, { step: "adding", view });
  redraw();
  cx.spawn(async cx => {
    await keepAnswer("yes");
    try { await iconLayout("enable"); } catch (e) { return settleIcon(cx, e.message); }
    endOffer();
  }, { owner: null });
}

// For the bar: { id, label, … } as its other notices, or null. The offer itself is the least urgent of all.
export function iconNotice(view) {
  if (offer.step === "adding") return { id: "icon-adding", label: "Adding the logo…", short: "Adding…", icon: "Director-mono", calm: true };
  if (offer.step === "failed") return { id: "icon-failed", label: "The logo could not be added", short: "No logo", failed: true, detail: offer.error, dismiss: endOffer,
    actions: [["icon-settings", "Open Settings", () => { endOffer(); view.openSettings("appearance"); }]] };
  if (offer.step !== "open" || !quiet(view)) return null;
  return { id: "icon-offer", label: "Put the Director logo on this tab?", short: "Logo", icon: "Director-mono", calm: true,
    detail: "It takes the place of the agent’s icon. For this, Herdr switches every space to a copy of your current layout, and you can turn it off in Settings → Appearance.",
    actions: [["icon-add", "Add the logo", cx => addIcon(view, cx)], ["icon-no", "No thanks", () => { if (offer.step === "open") answerOffer("no"); }]] };
}

// ── Open Director with each project (startup.js) ──
const projects = globalThis[Symbol.for("director.projectsOffer")] ??= {}; // step: checking, open or over
// Never beside the offer of the icon, nor in the minute after its answer: one question at a time.
function followProjects(view, cx) {
  if (projects.step || offer.step !== "over" || Date.now() - (offer.answered ?? 0) < LEAD_FIRST_MS || !view.onOverview() || !quiet(view)) return;
  projects.step = "checking";
  cx.spawn(async () => {
    const choice = await readChoice().catch(() => null);
    projects.step = choice && !choice.asked && !choice.needed ? "open" : "over";
    if (projects.step === "open") redraw();
  }, { owner: null });
}
function answerProjects(every, cx) {
  if (projects.step !== "open") return; // answered in the other tab
  projects.step = "over";
  redraw();
  cx.spawn(async () => {
    try { await saveStartup({ every }, every ? "yes" : "no"); } catch (error) { saidOfStartup(error.message); }
    redraw();
  }, { owner: null });
}
export function projectsNotice(view) {
  if (projects.step !== "open" || startupAnswered() || !quiet(view)) return null;
  return { id: "projects-offer", label: "Open Director with each project?", short: "Open", icon: "Director-mono", calm: true,
    detail: "When you open a Git project in Herdr, a Director tab opens with it and its lead starts. In a project where Director never ran, the lead waits for Start lead. "
      + "You can turn it off in Settings → Startup.",
    actions: [["projects-yes", "Open with each project", cx => answerProjects(true, cx)], ["projects-no", "No thanks", cx => answerProjects(false, cx)]] };
}
// What Director put back, or why it cannot open by itself any more.
export function startupNotice(view) {
  const said = saidOfStartup();
  if (!said) return null;
  const settings = ["startup-settings", "Open Settings", () => { dropSaid(); view.openSettings("startup"); }];
  return said.kind === "repaired" ? { id: "startup-repaired", label: "Director opens with your projects again", short: "Startup", icon: "Director-mono", calm: true, detail: said.detail, dismiss: dropSaid, actions: [settings] }
    : { id: "startup-blocked", label: "Director does not open by itself", short: "Startup", detail: said.detail, dismiss: dropSaid, actions: [settings] };
}
