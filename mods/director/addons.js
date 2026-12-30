// Add-ons: extra parts of Director, each off until the user turns it on. data/director/addons.json holds the choice.
// layout.py puts a part in Herdr's own window. The choice and the place are apart: an add-on can be on without a place there.
import { appHome, exec, notify, readTextFile, writeTextFile } from "herdr";
import { keyText } from "./components.js";
import { object, redraw, settingsDir } from "./common.js";

// One line for each. Settings → Add-ons draws them in this order. layout.py knows a part by the same id. else: what still works without its place. Without it, nothing does.
export const ADDONS = [
  { id: "power", label: "Power button", hint: "Puts an on/off sign at the top of Herdr’s left sidebar. It asks first, then quits Herdr.",
    place: "your sidebar", else: () => `Quit Herdr is in the command menu of Director (${keyText("mod-k")}).` },
  { id: "groups", label: "Groups in the sidebar", hint: "Sorts the spaces and agents of Herdr’s left sidebar into groups that you make.", place: "your sidebar" },
];
// One for the window: Settings writes it, the bar reads it. It outlives a reload of the mod.
// on: the ids that are on, null until the file is read. at: where each one is, as layout.py says, or { error }.
const chosen = globalThis[Symbol.for("director.addons")] ??= { on: null, at: {} };
const addonsPath = () => `${settingsDir()}/addons.json`;
export const addonOn = id => Boolean(chosen.on?.includes(id));

async function readAddons() {
  const words = await readTextFile(addonsPath());
  let data;
  try { data = JSON.parse(words ?? "{}"); } catch {}
  if (!object(data)) throw new Error(`Cannot read addons.json in ${settingsDir()}.`);
  chosen.on = Array.isArray(data.on) ? data.on : [];
  return { words, data };
}
async function saveAddon(id, on) {
  const { words, data } = await readAddons(), list = [...chosen.on.filter(other => other !== id), ...on ? [id] : []];
  await writeTextFile(addonsPath(), JSON.stringify({ ...data, version: 1, on: list }, null, 2) + "\n", words);
  chosen.on = list;
}

// One change of the layout at a time: another one that runs is waited for.
async function askLayout(action, part, source = "") {
  for (let tries = 60; ; tries--) {
    const r = await exec("python3", [`${appHome()}/mods/director/layout.py`, appHome(), action, source, part], { timeout: 240000 });
    if (r.code === 0) return JSON.parse(r.stdout);
    const problem = r.stderr?.trim() || "Herdr did not answer.";
    if (!tries || !/Another layout change is running/.test(problem)) throw new Error(problem);
    await exec("sleep", ["0.5"]);
  }
}
const whereIs = id => askLayout("status", id).catch(error => ({ enabled: false, error: error.message }));

// For Settings, when its page opens.
export function refreshAddons(view, cx) {
  cx.spawn(async cx => {
    view.addonsProblem = await readAddons().then(() => null, error => error.message);
    cx.notify();
    while (view.chrome?.busy && !view.closed) await cx.sleep(100); // Settings asks layout.py about the icon first
    for (const { id } of ADDONS) if (!chosen.at[id]?.busy) chosen.at[id] = await whereIs(id);
    cx.notify();
  });
}
// action: "enable", "disable" or "refresh". A new layout can close Settings, so the work belongs to no view.
export function changeAddon(view, cx, id, action) {
  const before = chosen.at[id] ?? {}, { label } = ADDONS.find(addon => addon.id === id);
  if (before.busy) return;
  chosen.at[id] = { ...before, busy: true };
  cx.notify();
  cx.spawn(async () => {
    let problem;
    try {
      if (action === "enable") await saveAddon(id, true);
      // What layout.py refused when the page opened is not asked again: the add-on is on, without a place.
      if (!before.error || action !== "enable") await askLayout(action === "disable" && before.missing ? "disable-main" : action, id, action === "disable" ? "" : before.source);
      if (action === "disable") await saveAddon(id, false);
    } catch (error) { problem = error.message; }
    chosen.at[id] = await whereIs(id);
    if (problem) {
      chosen.at[id].problem = problem;
      if (view.closed) notify({ title: label, body: problem, level: "warning" });
    }
    redraw();
  }, { owner: null });
}

// What its row says. again: the button that puts it back or refreshes it. copied: the icon already has a copy of the layout.
export function addonState(id, copied) {
  const { hint, place, else: other = () => "" } = ADDONS.find(addon => addon.id === id), at = chosen.at[id] ?? { busy: true }, on = addonOn(id), source = `“${at.source}”`;
  const say = (words, more) => ({ on, busy: Boolean(at.busy), hint: [hint, words].filter(Boolean).join(" "), problem: at.problem, ...more });
  if (at.busy && !at.source && !at.error) return say("");
  if (at.enabled) {
    if (at.missing) return say(`Your original layout ${source} was deleted. ${copied ? "" : "Turn this off to switch to Herdr’s main layout."}`);
    if (!at.selected) return say(`Another layout is active now, so it is not in ${place}.`);
    return say(at.stale ? "The copy of your layout is out of date." : copied ? "" : `It is in a copy of your layout ${source}. Turn it off to go back.`,
      at.stale && { again: ["Refresh", "refresh"] });
  }
  if (at.error) return say("", { caution: `It cannot go in ${place}. ${at.error} ${on || !other() ? other() : `You can still turn it on: ${other()}`}`.trim(), stuck: !on && !other() });
  if (on) return say(`It is not in ${place} now. ${other()}`.trim(), { again: ["Show it", "enable"] });
  return say(copied ? "" : `To show it, Herdr switches all spaces to a copy of your current layout ${source}. Turn it off to go back.`);
}

// From the bar's timer, once per start of Herdr: the command menu needs the choice, and a copy left by an older version says so.
export function followAddons(cx) {
  if (chosen.started) return;
  chosen.started = true;
  cx.spawn(async () => {
    await readAddons().catch(() => {}); // Settings says it
    redraw();
    if (!ADDONS.some(({ id }) => addonOn(id))) return;
    // The icon says it for the whole copy (layout.js).
    const copy = JSON.parse(await readTextFile(`${settingsDir()}/layout.json`).catch(() => null) ?? "null");
    if (!copy?.parts || copy.parts.includes("icon")) return;
    for (const { id, label } of ADDONS) if (addonOn(id) && (await whereIs(id)).stale)
      notify({ title: `${label} is out of date`, level: "warning", body: "Open Director Settings → Add-ons to refresh it or turn it off." });
  }, { owner: null });
}
