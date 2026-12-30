// The two lists of the left sidebar with groups: the spaces of one group, and the agents of all of them. An add-on, off at first.
// layout.py puts them where Herdr's own lists are: {part: "side", list: "spaces"} and {part: "side", list: "agents"}. side-model.js says what
// goes where, side-groups.js is the dialog that makes groups. view is the main class's instance. Never import main.js.
import { agents, checking, exec, hc, nextCommand, openOverlay, props, readTextFile, run, setAgentOrder, setShared, settings, shared, spaces, terminals, theme, window, writeTextFile } from "herdr";
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { cell, createList, iconButton, keyRouter, labelDot, line, menu, menuOpen, openMenu, pressable, rowList, rowText, rowTitle, showToast, statusIcon, terminalBack, text, toastLayer, uiIcon } from "./components.js";
import { HEAD, MOD, PROJECT, ROLE, devLabel, devSlug, localTerminal, once, redraw, settingsDir, stateOf, toolPath } from "./common.js";
import { radius, size } from "./director.js";
import { OTHER, SCAN, agentName, arrange, clean, parseSide, readScan, urgency, waits, withGroup } from "./side-model.js";

const LOOK_MS = 2000, SCAN_MS = 60000, SURE_MS = 4000, STOP_MS = 8000, RAIL = 160;
const STOP_ZONE = 44, SURE_ZONE = 84; // from the right edge of a row
const PICKED = "director.side"; // shared by the two lists, and kept: { group, space, closed, folded, ended }. ended: the agents stopped from here
const sidePath = () => `${settingsDir()}/side.json`;

// One for the window: the spaces list reads the disk, both draw it. It outlives a reload of the mod, so an update can find one with fewer keys.
const kept = globalThis[Symbol.for("director.side")] ??= {};
for (const [key, first] of Object.entries({ groups: [], problem: "", scan: null })) kept[key] ??= first;
export const sideGroups = () => kept.groups;
const clicks = () => shared(PICKED) ?? {};
const click = change => setShared(PICKED, { ...clicks(), ...change });
const setEnded = (list, ended) => { // without those whose terminal is gone
  const live = new Set(terminals().map(term => term.address)), next = new Set((clicks().ended ?? []).filter(address => live.has(address)));
  for (const address of list) if (ended) next.add(address); else next.delete(address);
  click({ ended: [...next] });
};

export async function readSide() {
  const words = await readTextFile(sidePath());
  try {
    const { data, groups } = parseSide(words);
    Object.assign(kept, { groups, problem: "" });
    return { words, data };
  } catch { throw new Error(kept.problem = `Cannot read side.json in ${settingsDir()}. Correct it or delete it.`); }
}
// change(data) gives the next file. Another window can write at the same time: then it is read again, once.
export async function saveSide(change) {
  for (let again = true; ; again = false) {
    const { words, data } = await readSide(), next = change(data);
    try { await writeTextFile(sidePath(), JSON.stringify(next, null, 2) + "\n", words); } catch (error) { if (again) continue; throw error; }
    Object.assign(kept, { groups: parseSide(JSON.stringify(next)).groups });
    kept.asked = null; // new folders to look at
    return redraw();
  }
}
const localFolders = () => [...new Set(spaces().filter(space => !space.machine).map(space => clean(space.folder)).filter(Boolean))].sort();
async function look() {
  kept.at = Date.now();
  const before = JSON.stringify([kept.groups, kept.problem, kept.answer]);
  await readSide().catch(() => {}); // the list says it
  const folders = localFolders(), roots = [...new Set(kept.groups.flatMap(group => group.folders))];
  kept.asked = JSON.stringify(folders);
  if (folders.length || roots.length) {
    const r = await exec("sh", ["-c", SCAN, "sh", ...roots, "--", ...folders], { timeout: 20000 });
    if (r.code !== 0) throw new Error("Cannot read the folders of your groups.");
    kept.answer = r.stdout;
    kept.scan = readScan(r.stdout);
  }
  if (before !== JSON.stringify([kept.groups, kept.problem, kept.answer])) redraw();
}
export const openGroups = (more = {}) => openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: 520, props: { part: "side-groups", ...more } });

// ── What Herdr says now ──
// Herdr keeps the last state of an agent that was stopped, with the shell under it. This terminal shows a shell that waits for a command.
const isShell = name => /^-?(?:ba|z|fi|da|k|tc|c|nu)?sh$|^nu$|^pwsh$/.test((name ?? "").split("/").pop());
const atPrompt = front => isShell(front?.name) && (front.argv ?? []).slice(1).every((arg, i, args) => arg.startsWith("-") ? !/^-[a-z]*c/.test(arg) : /^--(?:rcfile|init-file)$/.test(args[i - 1]));
function sideNow() {
  const ended = new Set(clicks().ended ?? []), all = once(terminals), fronts = new Map(all.map(term => [term.address, term.foreground])), listed = once(agents), live = listed.filter(({ address }) => !ended.has(address) || !atPrompt(fronts.get(address)));
  const left = new Set(listed.filter(agent => !live.includes(agent)).map(agent => agent.space));
  const open = once(spaces).map(space => left.has(space.id) ? { ...space, status: live.filter(agent => agent.space === space.id).sort((a, b) => urgency(b.status) - urgency(a.status))[0]?.status ?? null } : space);
  const seen = new Set(listed.map(agent => agent.address)), tabs = new Map(once(spaces).flatMap(space => space.tabs ?? []).map(tab => [tab.id, tab]));
  // Director's leads have a mark of their own. What it starts beside a dev, to follow it, is no agent.
  const leads = new Set(all.filter(term => term.labels?.["director.marker"]?.startsWith("director-lead-")).map(term => term.address));
  const helpers = all.filter(term => term.state === "live" && !seen.has(term.address)).map(term => {
    const role = term.labels?.[ROLE], dev = role === "dev", status = stateOf(term);
    if (!dev && (role || !term.parent || !status)) return null;
    return { address: term.address, status: status || "idle", parent: term.parent, program: term.program, folder: dev && localTerminal(term) ? term.labels[PROJECT] : "",
      name: dev ? devLabel(term) : agentName({ name: term.name || term.template, title: term.title, program: term.program }) };
  }).filter(Boolean);
  const { group, space } = clicks();
  return arrange({ groups: kept.groups, scan: kept.scan, helpers, spaces: open, picked: group && { group, space },
    agents: live.map(agent => ({ ...agent, name: leads.has(agent.address) ? HEAD.lead : agentName({ ...agent, tab_named: tabs.get(agent.tab)?.named }) })) });
}

// ── Stop ──
// An agent often runs in a shell that stays after it: then only its own processes are asked to end, and the terminal is kept.
const END = 'g=$(ps -o pgid= -p "$1" | tr -d " "); s=$(ps -o pgid= -p "$2" | tr -d " "); if [ -n "$g" ] && [ "$g" != "$s" ]; then kill -TERM -- "-$g"; else kill -TERM "$1"; fi'; // $1: the agent, $2: the shell
// A script can start it, as Director does for its lead: the first programs under the script end, and the script goes on to its last lines. 3: there is none.
const END_IN_SCRIPT = `list=$(ps -A -o pid=,ppid=,comm= | awk -v top="$1" '
  { up[$1] = $2; name = $3; sub(/.*\\//, "", name); sub(/^-/, "", name); shell[$1] = name ~ /^(ba|z|fi|da|k|tc|c|nu)?sh$/ }
  END { for (i in up) if (!shell[i] && i != top) { for (q = up[i]; q != top && (q in up) && shell[q]; q = up[q]); if (q == top) print i } }')
[ -n "$list" ] || exit 3
kill -TERM $list`;
async function stopOne({ address, pane }) {
  const all = terminals(), term = all.find(term => term.address === address);
  if (!term || term.state !== "live") return;
  if (localTerminal(term) && term.labels?.[ROLE] === "dev" && devSlug(term) && term.labels[PROJECT]) { // this also says on the ticket that the dev has gone
    const r = await exec("python3", [toolPath("director-dev"), "stop", "--", devSlug(term)], { cwd: term.labels[PROJECT], timeout: 20000 });
    if (r.code === 0) return;
  }
  for (const helper of all) if (helper.parent === address && helper.state === "live" && !helper.labels?.["herdr.space"]) run("terminal.kill", { terminal: helper.address });
  if (pane && localTerminal(term)) {
    const r = await hc(["get", address, "--json"]), about = r.code === 0 ? JSON.parse(r.stdout) : {}, front = about.foreground?.pid;
    if (atPrompt(about.foreground)) return; // it has just ended by itself: this is the person's shell
    if (front && isShell(about.foreground.name) && (await exec("sh", ["-c", END_IN_SCRIPT, "sh", String(front)])).code === 0) return;
    if (about.pid && front && front !== about.pid) return exec("sh", ["-c", END, "sh", String(front), String(about.pid)]);
  }
  run("terminal.kill", { terminal: address });
}
function stopAgents(view, cx, list) {
  view.sideSure = null;
  const wanted = new Set(list.map(({ address }) => address)), left = () => sideNow().agents.filter(({ address }) => wanted.has(address));
  for (const address of wanted) view.sideEnding.add(address);
  setEnded(wanted, true);
  cx.notify();
  cx.spawn(async cx => {
    await Promise.all(list.map(agent => stopOne(agent).catch(() => {}))); // what is still there below says that it was refused
    for (const end = Date.now() + STOP_MS; left().length && Date.now() < end;) await cx.sleep(200);
    const still = left();
    for (const address of wanted) view.sideEnding.delete(address);
    setEnded(still.map(({ address }) => address), false);
    if (still.length) showToast(view, cx, { failed: true, text: `${still.length === 1 ? still[0].name : `${still.length} agents`} did not stop.` });
    redraw(); // the other list counts them too
  });
}
// The first click asks, the second one does it. The question goes away by itself.
function askStop(view, cx, id, list) {
  if (!list.length) return;
  if (view.sideSure?.id === id) return stopAgents(view, cx, list);
  const sure = view.sideSure = { id };
  cx.timer.after(SURE_MS, cx => { if (view.sideSure === sure) { view.sideSure = null; cx.notify(); } });
  cx.notify();
}

// ── Actions ──
function refresh(view, cx, asked) {
  if (view.sideLooking) return;
  view.sideLooking = true;
  if (asked) cx.notify();
  cx.spawn(async cx => {
    try { await look(); } catch (error) { if (asked) showToast(view, cx, { failed: true, text: error.message }); }
    view.sideLooking = false;
    if (asked) cx.notify();
  });
}
const pick = group => click({ group, space: spaces().find(space => space.active)?.id ?? null });
function step(by) {
  const { tabs, shown } = sideNow();
  if (tabs.length) pick(tabs[(tabs.indexOf(shown) + by + tabs.length) % tabs.length].id);
}
function newSpace() {
  const { shown } = sideNow(), folder = kept.groups.find(group => group.id === shown?.id)?.folders.find(path => kept.scan?.here.has(path));
  run("space.new", folder ? { folder } : {}); // in its group, so that it does not open in another tab
}
function openRow(id, view, cx) {
  view.sideList.ring = false; // what it opens takes the keyboard
  const [kind, at] = [id[0], id.slice(2)];
  if (kind === "s") run("space.select", { id: at });
  if (kind === "c") run("space.new", { folder: at });
  if (kind === "g") openGroups({ group: kept.groups.find(group => group.folders.includes(at))?.id });
  if (kind !== "a") return;
  const agent = sideNow().agents.find(({ address }) => address === at);
  if (agent?.pane) run("pane.focus", { pane: agent.pane });
  else if (agent) run("terminal.peek", { terminal: at });
}
function spaceMenu(view) {
  const id = view.sideList.cursor?.slice(2), all = spaces(), space = all.find(space => space.id === id), folder = clean(space?.folder);
  if (!space || view.sideList.cursor[0] !== "s") return [];
  const near = all.filter(other => (other.machine ?? null) === (space.machine ?? null)), at = near.indexOf(space), move = by => ({ disabled: !near[at + by], run: () => run("space.move", { id, index: all.indexOf(near[at + by]) + 1 }) });
  const give = group => cx => cx.spawn(async cx => {
    try { await saveSide(data => withGroup(data, { ...group, folders: [...group.folders, folder] })); } catch (error) { showToast(view, cx, { failed: true, text: error.message }); }
  });
  return [{ id: "rename", label: "Rename…", icon: "note", run: () => run("space.rename", { id }) },
    ...space.machine || !folder ? [] : [{ id: "group", label: "Put its folder in", icon: "folder", items: [
      ...kept.groups.map(group => ({ id: "in-" + group.id, label: group.name, checked: group.folders.includes(folder), run: give(group) })), ...kept.groups.length ? ["-"] : [],
      { id: "in-new", label: "New group…", icon: "plus", run: () => { openGroups({ folder }); } }] }],
    { id: "up", label: "Move up", icon: "chevron-up", ...move(-1) }, { id: "down", label: "Move down", icon: "chevron-down", ...move(1) }, "-",
    { id: "close", label: "Close space…", icon: "close", danger: true, run: () => run("space.close", { id }) }];
}

// ── Start ──
export function initSide(view, cx) {
  view.sideKind = props().list === "agents" ? "agents" : "spaces";
  view.sideEnding = new Set();
  view.sideList = createList(view, "side");
  const mine = view.sideKind === "spaces";
  const stopHere = cx => {
    const id = view.sideList.cursor;
    if (id?.[0] !== "a") return false;
    askStop(view, cx, id, sideNow().agents.filter(({ address }) => address === id.slice(2)));
  };
  view.keys = keyRouter(view, cx, { quiet: true, list: () => view.sideList, page: {
    r: cx => refresh(view, cx, true), "[": () => step(-1), "]": () => step(1),
    ...mine ? { n: () => newSpace(), m: cx => view.sideList.cursor?.[0] === "s" ? openMenu(view, "side-space", cx, { back: view.keys.handle }) : false } : { x: stopHere },
    escape: cx => {
      if (view.sideSure) { view.sideSure = null; return cx.notify(); }
      view.sideList.ring = false;
      view.sideBack?.focus(); // the terminal that had the keyboard before
      cx.notify();
    },
  } });
  if (checking()) return;
  cx.spawn(async () => { // director.side-spaces, side-agents, side-next and side-previous, for the keys of the person (keys.json)
    for (;;) {
      const command = await nextCommand();
      if (view.closed) return;
      if (command === (mine ? "side-spaces" : "side-agents") && !menuOpen(view)) {
        view.sideBack = terminalBack(view) ?? view.sideBack;
        view.keys.focus();
      }
      if (mine && command === "side-next") step(1);
      if (mine && command === "side-previous") step(-1);
    }
  });
  if (!mine) return;
  refresh(view, cx, false);
  cx.timer.every(LOOK_MS, cx => {
    if (!window()?.visible) return;
    if (Date.now() - (kept.at ?? 0) > SCAN_MS || kept.asked !== JSON.stringify(localFolders())) refresh(view, cx, false);
  });
}

// ── Drawing ──
const several = (count, one, more = one + "s") => `${count} ${count === 1 ? one : more}`;
const listed = list => list.slice(0, 4).map(({ name }) => name).join(", ") + (list.length > 4 ? ` and ${list.length - 4} more` : "");
// The state of an agent. The shape says it, then the color: a question in a circle, a check, a ring that turns, an empty ring.
const agentMark = (t, status, box = 14) => statusIcon(t, waits(status) ? "decision" : status ?? "idle", { size: box, label: waits(status) ? "Waits for you" : status === "done" ? "Finished" : undefined });
// The small mark of a group: its color and its first letter.
const groupMark = (t, group, box = 16) => line(0).flex_none().size(box).justify_center().rounded(radius.mark).bg(t.selected).border_1().border_color(group.color).tooltip(`Group: ${group.name}`)
  .child(text(t, [...group.name][0].toUpperCase(), "micro", t.text).font_medium());
const dot = (t, tab) => tab.color ? labelDot(tab) : div().flex_none().size(8).rounded_full().border_1().border_color(t.control);

function groupTab(view, t, tab, shown, rail) {
  const on = tab.id === shown.id, id = "side-tab-" + tab.id, mark = on ? null : tab.waiting.length ? "blocked" : tab.finished.length ? "done" : null;
  const says = [`${tab.name}, ${several(tab.count, "open space")}`, tab.waiting.length && `Waits for you: ${listed(tab.waiting)}`, tab.finished.length && `Finished: ${listed(tab.finished)}`].filter(Boolean).join("\n");
  const el = line(rail ? 2 : 6).id(id).flex_none().h(24).px(rail ? 0 : 8).max_w("100%").rounded(radius.action).tooltip(says).aria_selected(on).when(rail, el => el.w(32).justify_center())
    .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover))).child(dot(t, tab));
  if (!rail) el.child(text(t, tab.name, "small", on ? t.text : t.secondary).font_medium().min_w(0).truncate()).child(text(t, tab.count, "small", t.muted).flex_none());
  return pressable(t, view, mark ? el.child(agentMark(t, mark, 12)) : el, id, () => pick(tab.id), says.replace(/\n/g, ". "));
}
function head(view, t, words, buttons, rail) {
  return line(2).flex_none().h(size.compactRow).pl(rail ? 0 : 16).pr(rail ? 0 : 8).when(rail, el => el.justify_center())
    .when(!rail, el => el.child(line(6).flex_1().child(text(t, words[0], "small", t.secondary).font_medium().flex_none()).children(words.slice(1))))
    .children(buttons.filter(Boolean));
}
const tool = (view, t, id, icon, tip, act) => iconButton(t, view, id, typeof icon === "string" ? uiIcon(t, icon, 14) : icon, tip, act, { small: true, quiet: true });
const initial = (t, name) => text(t, [...name.trim()][0]?.toUpperCase() ?? "?", "small", t.secondary).font_medium();

function spacesList(view, t, now, rail, cx) {
  const { tabs, shown, open, closed, gone } = now, unfolded = clicks().closed !== false && !rail;
  const items = [...open.map(space => ({ id: "s:" + space.id, space })), ...rail ? [] : gone.map(folder => ({ id: "g:" + folder, lost: folder })),
    ...closed.length && !rail ? [{ group: "closed", label: "Closed", count: closed.length, open: unfolded, action: null }] : [],
    ...unfolded ? closed.map(project => ({ id: "c:" + project.folder, closed: project })) : []];
  const cells = ({ space, lost, closed }) => {
    if (closed) return [cell(16, "center").child(uiIcon(t, "folder", 14, t.muted)), rowTitle(t, closed.name, t.muted).font_normal().tooltip(`${closed.folder}\nClosed. Click to open it.`)];
    if (lost) return [cell(16, "center").child(statusIcon(t, "warning")), rowTitle(t, lost.split("/").pop(), t.secondary).tooltip(`${lost}\nThis folder of the group is gone. Click to change the group.`), rowText(t, "Folder gone", t.attention).flex_none()];
    const busy = space.status && space.status !== "idle", mark = space.gone ? statusIcon(t, "warning") : busy ? agentMark(t, space.status) : rail ? initial(t, space.name) : uiIcon(t, "folder", 14);
    const branch = !["main", "master", space.name].includes(space.branch) && space.branch, note = space.gone ? "Folder gone" : [space.machine, branch].filter(Boolean).join(" · ");
    const says = [space.name, space.folder, branch && "Branch: " + branch, space.gone && "This folder is gone. The space still works, but new terminals open elsewhere."].filter(Boolean).join("\n");
    return [cell(16, "center").tooltip(says).child(mark), !rail && rowTitle(t, space.name, space.active ? t.text : t.secondary).tooltip(says),
      !rail && note && rowText(t, note, space.gone ? t.attention : t.muted).flex_none().max_w("45%").tooltip(says)];
  };
  const list = rowList(t, view, "side", { items, height: size.compactRow, label: shown ? `Spaces of ${shown.name}` : "Spaces", surface: theme().chrome ?? t.panel, selected: "s:" + open.find(space => space.active)?.id,
    row: cells, onOpen: (id, cx) => openRow(id, view, cx), onToggle: () => click({ closed: clicks().closed === false }),
    onMenu: (id, cx) => {
      if (id[0] !== "s") return;
      openMenu(view, "side-space", cx, { back: terminalBack(view) });
      // Herdr gives the keyboard back to the terminal at the end of any click here. A menu needs it: else its keys go to an agent.
      cx.timer.after(0, () => { if (menuOpen(view)) view.directorMenu.list.focus(); });
    }, menus: [menu(t, view, "side-space", { label: "Space", items: () => spaceMenu(view), search: false, quiet: true })] });
  const empty = !items.length && text(t, shown ? `Nothing is open in ${shown.name}.` : "No space is open.", "small", t.muted).px(16).py(8).whitespace_normal();
  return [head(view, t, ["Spaces"], rail ? [tool(view, t, "side-new", "plus", "New space", newSpace)] : [
    tool(view, t, "side-refresh", "retry", view.sideLooking ? "Reading the folders…" : "Refresh (R)", view.sideLooking ? null : (_, cx) => refresh(view, cx, true)),
    tool(view, t, "side-groups", "layers", tabs.length ? "Change the groups" : "Make a group", () => { openGroups(shown && shown.id !== OTHER ? { group: shown.id } : {}); }),
    tool(view, t, "side-new", "plus", "New space (N)", newSpace)], rail),
  kept.problem && !rail && text(t, kept.problem, "small", t.danger).px(16).pb(8).whitespace_normal().role("alert"),
  tabs.length && (rail ? v_flex().items_center() : line(2).flex_wrap().px(8)).flex_none().gap(2).pb(4).role("tab_list").accessibility_label("Groups").children(tabs.map(tab => groupTab(view, t, tab, shown, rail))),
  empty, list];
}

function agentsList(view, t, now, rail) {
  const { projects, agents: all, shown } = now, folded = new Set(clicks().folded ?? []), marks = new Map(now.tabs.map(tab => [tab.id, tab])), waiting = all.filter(agent => waits(agent.status)).length;
  const items = projects.flatMap(project => {
    const open = rail || !folded.has(project.key), group = marks.get(project.group);
    // A folded project still shows who waits and who has finished.
    const rows = project.agents.filter(agent => open || waits(agent.status) || agent.status === "done").map(agent => ({ id: "a:" + agent.address, agent, project }));
    return [...rail ? [] : [{ group: project.key, label: project.machine ? `${project.name} · ${project.machine}` : project.name, count: project.agents.length, open, action: null, icon: group?.color && (t => groupMark(t, group)) }], ...rows];
  });
  if (!checking()) setAgentOrder(items.filter(item => item.agent?.pane).map(({ agent }) => agent.address)); // the keys that go from agent to agent follow this list
  const cells = ({ id, agent, project }, { hovered, active }) => {
    const ending = view.sideEnding.has(agent.address), sure = view.sideSure?.id === id, wait = waits(agent.status), done = agent.status === "done";
    const says = [agent.name, agent.program?.name, project.name + (marks.get(project.group) ? ` (${marks.get(project.group).name})` : ""), wait ? "Waits for you" : done ? "Finished" : agent.status === "working" ? "Working" : "Idle"].filter(Boolean).join("\n");
    if (rail) return [cell(16, "center").tooltip(says).child(agentMark(t, agent.status))];
    const end = ending ? rowText(t, "Stopping…") : sure ? text(t, "Stop it?", "small", t.danger).font_medium() : hovered || (active && view.sideList.ring) ? line(0).size(24).justify_center().tooltip("Stop (X)").child(uiIcon(t, "stop", 14))
      : wait ? text(t, "Needs you", "small", t.action).font_medium() : done ? rowText(t, "Finished", t.working) : null;
    return [cell(agent.helper ? 28 : 16, agent.helper ? "right" : "center").child(agentMark(t, agent.status)), rowTitle(t, agent.name, wait || done || agent.focused ? t.text : t.secondary).when(!wait && !done, el => el.font_normal()).tooltip(says), end?.flex_none()];
  };
  const list = rowList(t, view, "side", { items, height: size.compactRow, label: "Agents", surface: theme().chrome ?? t.panel, selected: "a:" + all.find(agent => agent.focused)?.address, row: cells,
    onAdd: () => {}, // no + is drawn: the list then says which row is under the pointer
    onToggle: key => { const next = new Set(clicks().folded ?? []); if (!next.delete(key)) next.add(key); click({ folded: [...next].filter(key => projects.some(project => project.key === key)) }); },
    onOpen: (id, cx, at) => {
      const stop = at && !rail && at.right <= (view.sideSure?.id === id ? SURE_ZONE : STOP_ZONE), agent = all.find(({ address }) => "a:" + address === id);
      if (view.sideEnding.has(agent?.address)) return;
      if (stop) return askStop(view, cx, id, [agent]);
      view.sideSure = null;
      openRow(id, view, cx);
    } });
  const mine = shown?.agents.filter(({ address }) => !view.sideEnding.has(address)) ?? [], sure = view.sideSure?.id === "group:" + shown?.id;
  const stop = mine.length > 0 && !rail && (sure ? pressable(t, view, line(0).id("side-stop").h(24).px(6).rounded(radius.action).bg(t.danger), "side-stop", (_, cx) => askStop(view, cx, "group:" + shown.id, mine), `Stop ${several(mine.length, "agent")} of ${shown.name}`)
    .child(text(t, `Stop ${mine.length} of ${shown.name}?`, "small", t.panel).font_medium().max_w(140).truncate())
    : tool(view, t, "side-stop", "stop", `Stop ${several(mine.length, "agent")} of ${shown.name}`, (_, cx) => askStop(view, cx, "group:" + shown.id, mine)));
  return [!rail && head(view, t, ["Agents", text(t, all.length, "small", t.muted).flex_none(), ...waiting && !sure ? [text(t, `${waiting} ${waiting === 1 ? "needs" : "need"} you`, "small", t.action).font_medium().min_w(0).truncate()] : []], [stop]),
    !all.length && !rail && text(t, "Agents show here once they say what they do.", "small", t.muted).px(16).whitespace_normal(), list];
}

export function renderSide(view, t, cx) {
  const zoom = settings().zoom || 1, rail = (view.sideWidth ?? RAIL) < RAIL, now = sideNow();
  const root = v_flex().id("director-side").relative().size_full().min_h(0).text_color(t.text).text_size(t.type.control)
    .on_size_change(({ width }, cx) => { if (width / zoom !== view.sideWidth) { view.sideWidth = width / zoom; cx.notify(); } })
    .children((view.sideKind === "agents" ? agentsList(view, t, now, rail) : spacesList(view, t, now, rail, cx)).filter(Boolean));
  return view.keys.root(root).child(toastLayer(t, view));
}
