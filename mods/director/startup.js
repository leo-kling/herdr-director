// Director opens by itself with a project: the choice, what Herdr needs for it, and what it does.
// Herdr has no setting for this. It opens again, at each start, a mod's window with a key and "keep" (windows.json, one list
// for each layout). Ours shows this mod with part "startup": it draws nothing and watches the spaces. No layout is changed.
import { appHome, closeOverlay, exec, home, nextCommand, openOverlay, panes, props, readTextFile, run, setShared, shared, spaces, writeTextFile } from "herdr";
import { MOD, TAB_NAME, live, norm, object, projectKeys, settingsDir } from "./common.js";

const KEY = "director-startup", LOOK_MS = 1000, TRIES = 20, RETRY_LOOKS = 10; // RETRY_LOOKS: before a space that could not be checked is tried again
// Two pixels, not none: if the mod's folder is deleted by hand, Herdr writes an error in this window, and nobody sees it.
const WINDOW = { mod: "director", kind: "window", key: KEY, keep: true, frame: "none", width: 2, height: 2, at: { x: 0, y: 0 }, props: { part: "startup" } };
// For one run of Herdr. It outlives a reload of the mod. spaces: those already dealt with. overlay: the id of the window.
// said: what the bar has to say about it.
const now = globalThis[Symbol.for("director.startup")] ??= { spaces: new Set() };
const choicePath = () => `${settingsDir()}/startup.json`, statePath = () => `${settingsDir()}/state.json`;
const windowsPath = () => `${appHome()}/windows.json`, lostPath = () => `${settingsDir()}/startup-window.json`;
const layoutName = () => shared("layout") || "main";
const nameOfLayout = name => name === "main" ? "Herdr’s main layout" : /^director-[0-9a-f]{12}$/.test(name) ? "the layout that shows the logo" : `the layout “${name}”`;

async function read(path) {
  const text = await readTextFile(path), data = JSON.parse(text ?? "{}");
  if (!object(data)) throw new Error();
  return { text, data };
}
// Another writer can come between the read and the write: change is then applied to what it wrote. It returns null to write nothing.
async function edit(path, change, tries = 3) {
  const { text, data } = await read(path), next = await change(data);
  if (!next) return;
  try { await writeTextFile(path, JSON.stringify(next, null, 2) + "\n", text); }
  catch (error) { if (tries < 2) throw error; await edit(path, change, tries - 1); }
}

const keyOf = async (projects, root) => (await projectKeys(root, [projects])).keys[0];
// root: also what this project chose (here), and whether Director opens with it (opens).
export async function readChoice(root) {
  let choice, projects;
  try {
    const [{ data }, { data: state }] = await Promise.all([read(choicePath()), read(statePath())]);
    choice = data;
    projects = object(state.projects) ? state.projects : {};
  } catch { throw new Error(`Cannot read startup.json or state.json in ${settingsDir()}.`); }
  const every = choice.every === true, open = root ? projects[await keyOf(projects, root)]?.open : null, here = typeof open === "boolean" ? open : null;
  return { every, asked: choice.asked, here, opens: here ?? every, needed: every || Object.values(projects).some(project => project?.open === true) };
}

const kept = data => object(data.kept) ? data.kept : {};
const same = (a, b) => Object.keys(b).every(key => JSON.stringify(a?.[key]) === JSON.stringify(b[key]));
const inLayout = async layout => { try { return kept((await read(windowsPath())).data)[layout]?.[KEY] ?? null; } catch { return null; } };
async function until(ready) {
  for (let i = 0; i < TRIES; i++) {
    if (await ready()) return true;
    await exec("sleep", ["0.1"]);
  }
  return false;
}
async function place(layout) {
  openOverlay(WINDOW);
  return until(async () => same(await inLayout(layout), WINDOW));
}
const REFUSED = "Herdr did not keep what opens Director. Update Herdr, then turn the option off and on again.";
const removedTwice = layout => `What opens Director was removed twice from ${nameOfLayout(layout)}, so Director does not put it back. To use it again, turn the option off, then on.`;

// One at a time: two tabs that look together would each find the window gone, and count it as removed twice.
let turn = Promise.resolve();
const inTurn = work => { const mine = turn.then(work); turn = mine.catch(() => {}); return mine; };
const check = () => inTurn(async () => (await readChoice()).needed ? ensure() : { state: "off" });

// Puts back what Herdr has lost. startup-window.json counts, for each layout, how often it was gone from where Director had put it.
async function ensure() {
  const layout = layoutName(), found = await inLayout(layout);
  if (found) {
    if (!same(found, WINDOW)) await place(layout); // left by another version of Director
    return now.said?.kind === "repaired" ? { state: "repaired" } : { state: "works" };
  }
  let lost, first = false;
  await edit(lostPath(), data => {
    const before = data[layout];
    lost = before === undefined ? 0 : before + 1;
    first = lost === 2;
    return lost > 2 ? null : { ...data, [layout]: lost };
  });
  if (lost >= 2) {
    if (first) now.said = { kind: "blocked", detail: removedTwice(layout) };
    return { state: "blocked", problem: removedTwice(layout) };
  }
  if (!await place(layout)) {
    now.said = { kind: "blocked", detail: REFUSED };
    return { state: "blocked", problem: REFUSED };
  }
  now.said = { kind: "repaired", detail: lost ? `Herdr had lost what opens it in ${nameOfLayout(layout)}. Director put it back.`
    : `Herdr keeps this for each layout. Director added it to ${nameOfLayout(layout)}.` };
  return { state: "repaired" };
}

// Takes it out of every layout. Herdr reads the file again each time it needs it.
async function remove() {
  const layout = layoutName();
  if (now.overlay) closeOverlay(now.overlay);
  now.overlay = now.said = null;
  await until(async () => !await inLayout(layout));
  await edit(windowsPath(), data => {
    const lists = Object.entries(kept(data));
    if (!lists.some(([, list]) => list?.[KEY]) && !data.places?.[KEY]) return null;
    const without = ({ [KEY]: _, ...rest } = {}) => rest;
    return { ...data, kept: Object.fromEntries(lists.map(([name, list]) => [name, without(list)])), ...(data.places && { places: without(data.places) }) };
  });
  await exec("rm", ["-f", lostPath()]);
}

const REREAD = "Your choice was not saved. Try again.";
export async function readStartup(root) {
  let choice;
  try { choice = await readChoice(root); } catch (error) { return { every: false, here: null, opens: false, state: "blocked", problem: error.message }; }
  const { state, problem = "" } = await check().catch(() => ({ state: "blocked", problem: REFUSED }));
  return { every: choice.every, here: choice.here, opens: choice.opens, state, problem };
}
// { every } or { root, here }. asked: how the question of the bar was answered, the first time only.
export async function saveStartup({ every, root, here }, asked = "settings") {
  const before = await readChoice(root), known = new Set(now.spaces);
  const on = every === true || here === true;
  // The projects that are open already stay as they are: it begins with the next one.
  if (on) for (const space of spaces()) now.spaces.add(space.id);
  try {
    if (root) {
      await edit(statePath(), async data => {
        const key = await keyOf(data.projects, root), { open: _, ...project } = data.projects?.[key] || {};
        return { ...data, projects: { ...data.projects, [key]: here === null ? project : { ...project, open: here } } };
      });
      setShared("director.settings.rev", Math.max(Date.now(), (shared("director.settings.rev") || 0) + 1));
    }
    if (every !== undefined || !before.asked) await edit(choicePath(), data => ({ ...data, version: 1, every: every ?? data.every === true, asked: data.asked || asked }))
      .catch(error => { if (every !== undefined) throw error; }); // the choice of the project is saved: only the question can come back
  } catch { now.spaces = known; throw new Error(REREAD); }
  now.answered = true;
  const { needed } = await readChoice();
  if (!needed) await inTurn(remove);
  else if (on) {
    await exec("rm", ["-f", lostPath()]); // asked again: what was removed before no longer counts
    await check();
    if (now.said?.kind === "repaired") now.said = null;
  }
  return readStartup(root);
}

// ── The window: opens Director in a space, once per run of Herdr ──
const hasDirector = space => { const tabs = new Set((space.tabs ?? []).map(tab => tab.id)); return panes().some(p => p.mod === MOD && tabs.has(p.tab)); };
// Where its terminals are now, as for a Director tab that opens.
function folderOf(space) {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id)), here = panes().filter(p => tabs.has(p.tab) && p.cwd);
  return norm((here.find(p => p.focused) || here[0])?.cwd || space.folder);
}
// The main checkout, also from a linked worktree: the key of state.json. The home folder is nobody's project, even in Git.
async function projectRoot(folder) {
  const git = await exec("env", ["LC_ALL=C", "git", "-C", folder, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"], { timeout: 5000 });
  const [dir, common, top] = git.code === 0 ? git.stdout.split("\n") : [];
  const root = !top ? null : dir === common ? top : common.endsWith("/.git") ? common.slice(0, -5) : null;
  return root === home() ? null : root;
}
async function everLed(root) {
  try { return Object.values((await read(`${settingsDir()}/leads.json`)).data).some(lead => lead?.project === root); } catch { return false; }
}
// The mark that Exit Director leaves: the tab opens and the lead waits for Start lead.
async function holdLead(space, folder) {
  const path = `${settingsDir()}/lead-sessions/${encodeURIComponent(space.id)}.json`;
  await exec("mkdir", ["-p", "-m", "700", `${settingsDir()}/lead-sessions`]);
  await writeTextFile(path, JSON.stringify({ folder, reopen: true }) + "\n", await readTextFile(path));
}

async function openIn(view, id, folder) {
  const pass = () => { view.passed.set(id, folder); };
  const root = await projectRoot(folder);
  if (!root || !(await readChoice(root)).opens) return pass();
  // A second lead on the same project would work against the first one.
  for (const other of spaces()) if (other.id !== id && !other.machine && hasDirector(other)
    && await projectRoot(live.get(other.id)?.folder || folderOf(other)) === root) return pass();
  // Nobody has started a lead here: an agent that acts without asking must not start alone in a folder just cloned.
  if (!await everLed(root)) await holdLead({ id }, folder);
  const space = spaces().find(s => s.id === id);
  if (!space || view.closed || hasDirector(space) || folderOf(space) !== folder) return;
  now.spaces.add(id);
  run("tab.new", { space: id, mod: MOD, name: TAB_NAME, props: { folder, space: id }, focus: space.active === true });
}

export function initStartup(view, cx) {
  now.overlay = props().overlay;
  Object.assign(view, { passed: new Map(), last: new Map(), later: new Map() });
  const leave = () => closeOverlay(props().overlay);
  // Turned off while another layout was on screen.
  cx.spawn(async () => { if (!(await readChoice()).needed) leave(); });
  cx.spawn(async () => { // install.sh --uninstall
    while (!view.closed) if (await nextCommand() === "startup-off") return leave();
  });
  cx.timer.every(LOOK_MS, cx => {
    if (view.opening) return;
    for (const space of spaces()) {
      if (space.machine || now.spaces.has(space.id)) continue;
      if (hasDirector(space)) { now.spaces.add(space.id); continue; }
      // The same folder twice: Herdr has published the space, and "cd a && cd b" has ended.
      const folder = folderOf(space), settled = view.last.get(space.id) === folder;
      view.last.set(space.id, folder);
      if (!folder || !settled || view.passed.get(space.id) === folder) continue;
      const wait = view.later.get(space.id);
      if (wait) { view.later.set(space.id, wait - 1); continue; }
      view.opening = true;
      cx.spawn(async () => {
        try { await openIn(view, space.id, folder); } catch { view.later.set(space.id, RETRY_LOOKS); } finally { view.opening = false; }
      });
      return;
    }
  });
}

// ── The bar ──
// From its timer: when Director opens, and when another layout shows.
export function followStartup(view, cx) {
  const layout = layoutName();
  if (view.startupLayout === layout) return;
  view.startupLayout = layout;
  cx.spawn(async cx => {
    try { await readChoice(); } catch (error) { now.said = { kind: "blocked", detail: error.message }; }
    await readStartup(view.project);
    if (now.said) cx.notify();
  }, { owner: null });
}
// With a sentence: what the bar says from now on.
export const saidOfStartup = detail => detail ? now.said = { kind: "blocked", detail } : now.said;
export const startupAnswered = () => now.answered === true;
export const dropSaid = () => { now.said = null; };
