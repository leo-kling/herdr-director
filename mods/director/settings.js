// Settings: one dialog of short sections. Every change is saved at once, one field at a time.
// view is the main class's instance. Never import main.js.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { engineReview, modelPicker, dateTime } from "./terms.js";
import { closeOverlay, exec, props, readTextFile, setShared, settings, shared, writeTextFile } from "herdr";
import { acpAgents, boxRows, button, createInput, data, engineIcon, escapeMenus, focusKey, groupHeader, iconButton, input, keycap, keyRouter, line, menu, modeInk, openMenu, popover, row, rowText, rowTitle, scrollPage, segmented, select, settingRow, settingRows, smallButton, text, toggle, typing, uiIcon, viewport } from "./components.js";
import { buttonSize, radius } from "./director.js";
import { dialogBox } from "./dialogs.js";
import { accentHex, accentHSV, accentKey, defaultAccent, parseAccent, presets } from "./accent.js";
import { accentPicker } from "./picker.js";
import { layoutAction } from "./layout.js";
import { answerOffer } from "./offer.js";
import { ADDONS, addonState, changeAddon, refreshAddons } from "./addons.js";
import { openGroups } from "./side.js";
import { A2aPart } from "./a2a.js";
import { named, rightsLine, service } from "./a2a-model.js";
import { acpCatalog, asksModel, hostedModel } from "./agents.js";
import { BASIC_MODES, CHANGELOG_LINKS, DECISION_PRESETS, INTEGRATIONS, LEAD_DECISIONS, LEAD_ENGINES, PR_OPEN, RESTART_IDLE_MS, accountDefaults, acpEngine, base, catalogKey, concrete, decisionEnabled, decisionLevel, defaultChoice, forgeTrouble, fullEngine, integrationOf, integrationTip, issuePrefs, issueTool, launcherWarning, leadEngine, leadRow, live, loadChangelog, modelNote, openOf, programs, projectTag, projectTags, settingsDir, tilde, updates, validDevLimit, validText } from "./common.js";

let nextIssueCheck = 0;
const SAVED_MS = 1500;        // how long "Saved" stays
const A2A_MS = 1000;          // while its page shows. The part itself reads one file every 2 s
const NARROW = 720, NAV = 200, PAGE = 640;
const copy = value => JSON.parse(JSON.stringify(value));

// The sections, in the order of the list, by what a person looks for. A category mixes what is saved for one project and what is the
// same in every project: the top of each page says which. openSettings(section, target) takes these names, and an agent's key as the target.
export const SECTIONS = [
  ["Projects", [["general", "General"], ["startup", "Startup"]]],
  ["Lead", [["lead", "Tech lead"], ["autonomy", "Autonomy"], ["automation", "Automation"]]],
  ["Devs", [["dev", "Dev team"], ["agents", "Agents"], ["disk", "Disk"]]],
  ["Remote & A2A", [["a2a", "A2A"], ["connections", "Connections"], ["requests", "Pull requests and issues"]]],
  ["Director", [["appearance", "Appearance"], ["addons", "Add-ons"], ["keyboard", "Keyboard"], ["changelog", "Changelog"]]],
];
const EVERY_PROJECT = ["startup", "disk", "appearance", "addons", "connections"], TO_READ = ["keyboard", "changelog"];
// What the search finds beside the names of the pages: the words on their rows. A test compares it with what they draw.
const findable = () => ({ // a function: common.js may load after this file
  general: ["Project tag", "Auto issue", "Open Director with this project"],
  startup: ["Open Director with each project"],
  lead: ["Agent", "Model", "Effort", "Permissions", "Account"],
  autonomy: ["When work is reviewed", "Branches", "Open PR/MR", "When to open it", "Start from", ...LEAD_DECISIONS.map(d => d.label)],
  automation: ["Wake on events", "Follow GitHub CI"],
  dev: ["Max concurrent devs", "Wait for memory", "Spread load across providers", "I have read and understood", "Allow multiple account devs", "Folders your tools can build again"],
  agents: ["Add agent", "Allowed", "Default agent", "Model", "Effort", "Permissions", "Account", "Command"],
  disk: ["Keep free (GB)"],
  a2a: ["Discord", "Slack", "Telegram"],
  requests: ["When to open a PR/MR", "Answer and correct on its own PR/MR", "Handle PR/MR from others", "Handle new issues", ...LEAD_DECISIONS.filter(d => ["pull_requests", "issues"].includes(d.key)).map(d => d.label)],
  appearance: ["Accent color", "Director icon in tabs"],
  addons: ADDONS.map(({ label }) => label),
  changelog: ["Check for updates", "Report a problem", "Remove Director", "Uninstall"],
});
const sectionName = Object.fromEntries(SECTIONS.flatMap(([, items]) => items));
// Opening Director with a project is the work of startup.js. Without that file, its page and its row are not there.
let startupTools = null;
import("./startup.js").then(tools => { startupTools = tools; }, () => {});
export const sections = () => SECTIONS.map(([title, items]) => [title, items.filter(([key]) => key !== "startup" || startupTools)]);
const sectionKeys = () => sections().flatMap(([, items]) => items.map(([key]) => key));
// At the top of each page: what a change there applies to.
// mixed: a page with a part of each says which on its groups, and only names the project here. A page to read applies to nothing.
const scopeLine = (view, t, mixed) => TO_READ.includes(view.section) ? null : EVERY_PROJECT.includes(view.section) ? text(t, "Every project", "control", t.muted).id("s-scope")
  : text(t, `${mixed ? "Project:" : "This project ·"} ${base(view.folder())}`, "control", t.muted).id("s-scope").whitespace_normal().tooltip(view.folder());

// Release notes carry a day without a time. Read its parts: Date would take it as UTC and could show the day before.
const releaseDate = words => {
  const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(words) || [];
  const label = year && dateTime(new Date(year, month - 1, day)).split(",")[0];
  return !label ? words : Number(year) === new Date(Date.now()).getFullYear() ? label : `${label}, ${year}`;
};

// ── Autonomy: how much the lead does alone. The bar's popover and Settings → Autonomy draw the same controls ──
// lead holds the saved values. change(cx, edit) saves a part of them: { integration } or { decisions: { product: true } }.
const BRANCH_OPTIONS = [
  { key: "branches", id: "branches", label: "Branches",
    tip: "Reviewed work goes to a feature branch per ticket. The lead never commits to, merges into or pushes the base branch." },
  { key: "merge_requests", id: "merge-requests", label: "Open PR/MR", needs: "branches",
    tip: "When the branch is pushed, also open its pull or merge request. The lead never merges it on its own." },
];
// The drawings of the bar, beside the words, so that people learn them here.
const modeOption = (t, mode) => ({ label: mode.label, icon: mode.icon, color: modeInk(t, mode, t.text) });
const integrationChoice = (t, view, lead, change) => segmented(t, view, "autonomy-integration", { label: "Integration", value: lead.integration,
  options: INTEGRATIONS.map(level => ({ value: level.value, ...modeOption(t, level) })), onChange: (integration, cx) => change(cx, { integration }) });
const integrationHint = lead => integrationTip(integrationOf(lead), lead);
const branchToggle = (t, lead, { key, id, label, needs }, change) => toggle(t, "autonomy-" + id, label, lead[key] === true && (!needs || lead[needs] === true),
  (on, cx) => change(cx, { [key]: on || undefined }), Boolean(needs) && !lead[needs], true);
const branchHint = (lead, { tip, needs }) => needs && !lead[needs] ? "Turn on Branches first." : tip;
// When the PR/MR opens: a choice once both switches are on. Without them, the page that does not have them says where they are.
const opensRequests = lead => Boolean(lead.branches && lead.merge_requests);
const openChoice = (t, view, lead, change) => segmented(t, view, "autonomy-pr-open", { label: "When to open it", value: openOf(lead), options: PR_OPEN.map(({ value, label }) => ({ value, label })),
  onChange: (pr_open, cx) => change(cx, { pr_open }) });
const openHint = lead => !opensRequests(lead) ? `Turn on ${lead.branches ? "Open PR/MR" : "Branches"} first, in Autonomy.`
  : PR_OPEN.find(({ value }) => value === openOf(lead)).hint + (lead.integration === "ask" ? " Your yes to the first push covers the later ones to that branch." : "");
// Custom only shows when it is what the switches make.
const presetChoice = (t, view, lead, change) => segmented(t, view, "autonomy-preset", { label: "The lead decides", value: decisionLevel(lead).label,
  options: [...new Set([...DECISION_PRESETS, decisionLevel(lead)])].map(level => ({ value: level.label, ...modeOption(t, level) })),
  onChange: (name, cx) => {
    const preset = DECISION_PRESETS.find(p => p.label === name);
    if (preset) change(cx, { decisions: Object.fromEntries(LEAD_DECISIONS.map(d => [d.key, preset.enabled(d.key)])) });
  } });
const decisionToggle = (t, lead, d, change) => toggle(t, "autonomy-" + d.key, d.label, decisionEnabled(lead, d.key),
  (on, cx) => change(cx, { decisions: { [d.key]: on } }), false, true);
// Herdr draws a tooltip on one line per line of text.
export const wrapTip = (words, columns = 48) => words.replace(new RegExp(`(.{1,${columns}})(?:\\s+|$)`, "gu"), "$1\n").trim();

// Everything in one narrow column, for a popover of 360 px. The state of Customize is on the view.
export function autonomyFields(t, view, { lead, change }) {
  const title = words => text(t, words, "control", t.text).font_medium();
  const note = (words, caution) => text(t, words, "small", caution ? t.attention : t.muted).whitespace_normal();
  const choice = (id, label, tip, control) => line(12).id(`autonomy-${id}-row`).w_full().min_h(28).tooltip(wrapTip(tip))
    .child(text(t, label, "control", t.text).flex_1().min_w(0).whitespace_normal()).child(control);
  const open = Boolean(view.autonomyOpen);
  const list = v_flex().id("autonomy-decisions").w_full().max_h(Math.max(140, viewport().height - 480)).overflow_y_scroll().pr(4).gap(2);
  if (open) for (const sensitive of [false, true]) {
    list.child(text(t, sensitive ? "Sensitive" : "On its own", "small", sensitive ? t.attention : t.muted).pt(sensitive ? 8 : 0).pb(2));
    for (const d of LEAD_DECISIONS) if (Boolean(d.sensitive) === sensitive) list.child(choice(d.key, d.label, d.tip, decisionToggle(t, lead, d, change)));
  }
  return v_flex().w_full().min_w(0).gap(16)
    .child(v_flex().w_full().gap(8).child(title("Integration")).child(line(0).child(integrationChoice(t, view, lead, change)))
      .child(note(integrationHint(lead), lead.integration === "push"))
      .child(v_flex().w_full().children(BRANCH_OPTIONS.map(option =>
        choice(option.id, option.label, branchHint(lead, option), branchToggle(t, lead, option, change))))
        .when(opensRequests(lead), el => el.child(v_flex().id("autonomy-pr-open-row").w_full().gap(4).pt(4).tooltip(wrapTip(openHint(lead)))
          .child(text(t, "When to open it", "control", t.text)).child(line(0).child(openChoice(t, view, lead, change)))))))
    .child(div().w_full().h(1).flex_none().bg(t.divider))
    .child(v_flex().w_full().gap(8).child(title("The lead decides")).child(line(0).child(presetChoice(t, view, lead, change)))
      .child(note(decisionLevel(lead).hint, decisionLevel(lead).alone))
      .child(line(0).child(smallButton(t, view, "autonomy-customize", "Customize", (_, cx) => { view.autonomyOpen = !open; cx.notify(); }, "ghost")
        .ml(-8).accessibility_label(`Customize, ${open ? "open" : "closed"}`).child(uiIcon(t, open ? "chevron-down" : "chevron-right", 12, t.muted))))
      .when(open, el => el.child(list)));
}

export function devAccountBlocked(view, engine, account, { lead, dev }) {
  if (dev.multi_account?.enabled) return false;
  if (engine === lead.engine) return true;
  if (!account || account === "default") return false;
  return engine !== dev.engine || (view.draftBase && engine !== view.draftBase.dev.engine)
    || account !== view.stateFile?.projects?.[view.stateKey]?.dev?.account;
}

// What the last views read, so that Settings opens complete and only corrects what changed since.
const known = { engines: new Map(), catalogs: new Map(), accounts: null };
function catalogOf(view, engine, account) {
  const key = catalogKey(engine, account), now = view.catalogs.get(key);
  if (now && !now.loading && !now.failed) known.catalogs.set(key, now);
  return (now?.loading && known.catalogs.get(key)) || now || { loading: true, models: [], efforts: [] };
}

export function refreshIssues(view, cx, check, periodic = false) {
  const root = view.project;
  if (!root || view.projectFolder !== view.folder()) return;
  cx.spawn(async cx => {
    try {
      const prefs = await issuePrefs(root);
      if (root !== view.project) return;
      if (view.part === "settings" && (view.issueSaved !== prefs.enabled || view.issueStatus !== prefs.status)) {
        Object.assign(view, { issueSaved: prefs.enabled, issueStatus: prefs.status });
        if (view.draft) showSettings(view);
        cx.notify();
      }
      if (!check || prefs.enabled !== true || ((periodic || view.part === "main") && Date.now() < nextIssueCheck)) return;
      nextIssueCheck = Date.now() + 15 * 60 * 1000;
      cx.spawn(async () => { try { await issueTool("_check", "--root", root); } catch {} }, { owner: null });
    } catch {
      const words = "Cannot read Auto issue settings";
      if (view.issueStatus === words) return;
      Object.assign(view, { issueSaved: false, issueStatus: words }); // off, and turning it on repairs the file
      if (view.part === "settings" && view.draft) showSettings(view);
      cx.notify();
    }
  });
}

// ── What the dialog shows, and saving it ──
// draftBase: what the file says. draft: the same with the changes still on their way. Nothing else is kept.
const allowedEngines = (view, dev) => {
  const list = dev.engines ? [...dev.engines] : (view.engines || []).filter(row => row.allowed).map(row => row.key);
  return list.includes(dev.engine) ? list : [...list, dev.engine];
};
export function showSettings(view) {
  const draft = { ...copy(view.draftBase), tag: view.tagBase, issue: view.issueSaved, startup: { ...view.startup }, keepFree: view.keepFree }, before = view.draft;
  if (view.engines) {
    if (!view.engines.some(row => row.key === draft.dev.engine)) draft.dev.engine = view.engines.find(row => row.default).key;
    draft.dev.engines = allowedEngines(view, draft.dev);
  }
  for (const edit of view.settingEdits || []) edit.apply(draft);
  view.draft = draft;
  // A field the user is typing in keeps what they type. One that only has the keyboard follows: it saves when it is left.
  const show = (id, read) => {
    const field = view.directorInputs?.get(id), value = read(draft);
    const typed = view.directorTyping === id && !(before && field?.value() === read(before));
    if (field && !typed && !settingSays(view, id)?.error && field.value() !== value) field.set_value(value);
  };
  show("s-dev-max", ({ dev }) => String(dev.max_concurrent ?? ""));
  show("s-dev-caches", ({ dev }) => (dev.caches || []).join(", "));
  show("s-disk-free", ({ keepFree }) => String(keepFree ?? ""));
  if (view.commandKey) show("s-dev-command", ({ dev }) => dev.agents[view.commandKey]?.command || "");
}
// Reads what is saved now, after a change made elsewhere or a save that failed.
export async function reloadSettings(view, cx) {
  const loaded = await view.loadSettings(cx);
  if (!view.draft) return;
  // A failed reload must not hide the form. The next save reads the file again anyway.
  if (loaded || view.settingsError) Object.assign(view, { reloadError: view.settingsError, reloadAt: Date.now() + 2000, settingsError: null });
  if (!loaded) return;
  takeSettings(view);
  showSettings(view);
}
export function takeSettings(view) {
  view.draftBase = view.roles();
  view.tagBase = projectTag(view);
  if (!view.settingEdits?.length) view.tagDraft = view.tagBase;
}

// What a row says. An agent's page has the same rows for every agent: what one of them says is not about the next.
const AGENT_ROWS = ["allowed", "default", "mode", "model", "effort", "account", "command"].map(row => "s-dev-" + row);
function settingSays(view, id) {
  const state = view.settingState?.get(id);
  return state && AGENT_ROWS.includes(id) && state.agent !== view.selectedAgent ? null : state;
}
function markSetting(view, id, state) {
  view.settingState ??= new Map();
  if (state) view.settingState.set(id, state);
  else view.settingState.delete(id);
  return state;
}
/* Saves one field. id: the row that says "Saved" or what went wrong. apply(draft) makes the change on { lead, dev, tag, issue, startup, keepFree }.
 * lead: the fields of the lead to write. write: another way to save. Without both, the dev settings are written.
 * One at a time, in order: each one merges into what the one before has written. */
function saveSetting(view, cx, id, apply, { lead, write } = {}) {
  const edits = view.settingEdits ??= [];
  edits.push({ id, apply, lead, write, agent: view.selectedAgent });
  markSetting(view, id, null);
  showSettings(view);
  cx.notify();
  if (edits.length > 1) return;
  view.settingsSaved = new Promise(done => cx.spawn(async cx => {
    while (edits.length) {
      const edit = edits[0];
      let problem = null;
      try {
        if (edit.write) await edit.write();
        else if (edit.lead) await view.saveRoles({ lead: edit.lead });
        else {
          const { dev } = copy({ dev: view.draftBase.dev });
          edit.apply({ dev });
          await view.saveRoles({ dev });
        }
      } catch (e) { problem = String(e?.message ?? e); }
      if (problem) await reloadSettings(view, cx);
      edits.shift();
      // Another change of the same row is on its way: it will speak for both.
      if (!edits.some(other => other.id === edit.id)) {
        const said = markSetting(view, edit.id, { agent: edit.agent, ...(problem ? { error: problem, retry: cx => saveSetting(view, cx, edit.id, edit.apply, edit) } : { saved: true }) });
        if (!problem) cx.timer.after(SAVED_MS, cx => {
          if (view.settingState.get(edit.id) !== said) return;
          view.settingState.delete(edit.id);
          cx.notify();
        });
      }
      showSettings(view);
      cx.notify();
    }
    done();
  }));
}
const saveLeadField = (view, cx, id, edit) => saveSetting(view, cx, id, draft => Object.assign(draft.lead, edit,
  edit.decisions && { decisions: { ...draft.lead.decisions, ...edit.decisions } }), { lead: edit });
const saveAgent = (view, cx, id, key, edit) => saveSetting(view, cx, id, ({ dev }) => {
  if (!dev.agents[key]) return; // it left the list meanwhile
  Object.assign(dev.agents[key], edit);
  if (dev.engine === key) Object.assign(dev, edit);
});

// Fields save on Enter and when the keyboard leaves them.
function saveLimit(view, cx) {
  const id = "s-dev-max", words = view.directorInputs.get(id).value().trim(), value = words ? Number(words) : undefined;
  if (words && (!/^\d+$/.test(words) || !validDevLimit(value))) { markSetting(view, id, { error: "Type a whole number from 1, or nothing for no limit." }); cx.notify(); return; }
  markSetting(view, id, null);
  if (value !== view.draft.dev.max_concurrent) saveSetting(view, cx, id, ({ dev }) => { dev.max_concurrent = value; });
}
// Paths in the project, as director-dev reads them (disk.py): never the project itself, Git's folder or a place outside.
const cacheFolders = words => words.split(",").map(name => name.trim().replace(/^(\.\/+)+|\/+$/g, "")).filter(Boolean);
const badFolder = name => /^[/~]|[*?\0]/.test(name) || name.split("/").some((part, i) => ["..", ".", ".git", ...i ? [] : [".director"]].includes(part.toLowerCase()));
function saveCaches(view, cx) {
  const id = "s-dev-caches", folders = [...new Set(cacheFolders(view.directorInputs.get(id).value()))], bad = folders.find(badFolder);
  if (bad) { markSetting(view, id, { error: `“${bad}” is not a folder of the project. Type names such as build or web/.next.` }); cx.notify(); return; }
  markSetting(view, id, null);
  if (folders.join() !== (view.draft.dev.caches || []).join()) saveSetting(view, cx, id, ({ dev }) => { dev.caches = folders.length ? folders : undefined; });
}
function saveCommand(view, cx) {
  const key = view.commandKey, command = view.directorInputs.get("s-dev-command")?.value().trim();
  if (key && command != null && command !== (view.draft.dev.agents[key]?.command || "")) saveAgent(view, cx, "s-dev-command", key, { command });
}
// Before a page or the dialog goes: what is typed counts, without waiting for the field to say that it lost the keyboard.
function saveTyped(view, cx) {
  if (!view.draft || view.settingsError) return;
  if (view.directorTyping === "s-dev-max") saveLimit(view, cx);
  if (view.directorTyping === "s-dev-caches") saveCaches(view, cx);
  if (view.directorTyping === "s-disk-free") saveKeepFree(view, cx);
  if (view.directorTyping === "s-dev-command") saveCommand(view, cx);
}
// A save on its way ends first. Herdr drops the answers of a closed view.
export async function finishSettings(view, cx) {
  saveTyped(view, cx);
  if (view.settingEdits?.length) await view.settingsSaved;
  if (view.a2a?.writing) await view.a2a.queue;
}

// ── Going from section to section ──
// The page that holds its own fields and menus, while it is on screen.
const partOf = view => view.section === "connections" ? view.connections : view.section === "agents" && view.agentsPart?.view ? view.agentsPart : null;
// Where Escape goes from a page that says Back (Esc). Null on a first page: Escape closes Settings.
function backOf(view) {
  const part = partOf(view);
  if (part && part === view.connections) return part.view === "list" ? null : cx => part.escape(cx);
  if (part) return cx => { if (!part.held()) part.leave(cx); };
  return view.section === "agents" && view.agentPage ? cx => leaveAgent(view, cx) : null;
}
export function initSettings(view, cx) {
  const P = props() || {};
  // part: a letter typed in a field of Connections or Add agent is not a shortcut.
  // Before anything has the keyboard, an arrow goes to the list of pages.
  const enter = () => view.keys.handle.is_focused() && view.directorFocus?.has("s-section") ? view.directorFocus.get("s-section").focus() : false;
  const scroll = key => cx => scrollShortcuts(view, key, cx);
  view.keys = keyRouter(view, cx, { page: { escape: cx => leaveAgent(view, cx), "/": cx => openMenu(view, "s-find", cx, { back: view.keys.handle }), up: enter, down: enter,
    pageup: scroll("pageup"), pagedown: scroll("pagedown"), home: scroll("home"), end: scroll("end") },
    part: () => partOf(view) });
  createInput(view, "s-dev-max", { placeholder: "No limit", onSubmit: (_, cx) => saveLimit(view, cx), onBlur: (_, cx) => { if (!view.closed) saveLimit(view, cx); } });
  createInput(view, "s-dev-caches", { placeholder: "build, web/.next", onSubmit: (_, cx) => saveCaches(view, cx), onBlur: (_, cx) => { if (!view.closed) saveCaches(view, cx); } });
  createInput(view, "s-disk-free", { onSubmit: (_, cx) => saveKeepFree(view, cx), onBlur: (_, cx) => { if (!view.closed) saveKeepFree(view, cx); } });
  view.section = null;
  view.engines = known.engines.get(view.folder());
  view.accounts = known.accounts;
  openSection(view, cx, P.section, P.target);
  cx.timer.after(0, () => { if (!view.closed) view.keys.focus(); });
  cx.timer.every(A2A_MS, cx => pollA2a(view, cx));
}
// target: an agent's key. Called from an event, never from a render: a page can make the fields it needs.
function openSection(view, cx, section, target) {
  saveTyped(view, cx);
  const key = sectionKeys().includes(section) ? section : "general";
  if (view.section === "agents" && !target && !view.agentsPart?.busy && view.agentsPart?.view) view.agentsPart.view = null;
  view.section = key;
  view.shortcutStop = 0;
  view.agentPage = view.leadPick = null;
  if (view.connections) {
    if (key === "connections" && !view.connections.shown) view.connections.open(cx);
    view.connections.shown = key === "connections";
  }
  if (key === "changelog" && !updates.loading && !updates.releases?.length) cx.spawn(() => loadChangelog(view));
  if (key === "agents" && target) showAgent(view, cx, target);
  if (key === "startup") refreshStartup(view, cx);
  if (key === "disk") refreshKeepFree(view, cx);
  if (key === "a2a") pollA2a(view, cx);
  if (key === "addons") refreshAddons(view, cx);
  view.pageScroll?.scroll_to_item(0);
  cx.notify();
}
export function showAgent(view, cx, key) {
  const typing = view.commandKey === key && view.directorTyping === "s-dev-command"; // the list was read again meanwhile
  if (view.agentPage !== key) view.keys.focus(); // what opened the page is gone
  view.section = "agents";
  view.selectedAgent = view.agentPage = key;
  view.commandKey = key && !fullEngine(key) && !acpEngine(key) ? key : null;
  if (view.commandKey) view.agentsPart?.learn(cx);
  if (view.commandKey && !typing) {
    const { command, settings } = view.engines?.find(row => row.key === key) || {}, preview = command || settings?.command || key;
    createInput(view, "s-dev-command", { value: view.draft?.dev.agents[key]?.command || "",
      placeholder: Array.isArray(preview) ? preview.map(arg => /^[\w./:@=+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`).join(" ") : preview,
      onSubmit: (_, cx) => saveCommand(view, cx), onBlur: (_, cx) => { if (!view.closed) saveCommand(view, cx); } });
  }
  view.pageScroll?.scroll_to_item(0);
  cx.notify();
}
// Back to the list. False when there is nothing to go back from, so Esc closes the dialog.
function leaveAgent(view, cx) {
  if (view.section !== "agents" || view.agentsPart?.view || !view.agentPage) return false;
  saveTyped(view, cx);
  view.agentPage = null;
  view.keys.focus();
  cx.notify();
}

// ── Model, effort and account ──
/* The model and effort menus of one engine, here and in the Team page. value: { model, effort }. change(cx, { model, effort }).
 * first: the words of the empty choice. defaults, catalog and pinned: see modelPicker. */
export function modelControls(t, view, id, { value, engine, catalog, defaults, pinned = [], savedId, first = defaultChoice, width = 240, change, name = "Effort" }) {
  const run = { model: value.model || "", effort: value.effort || "" }, picker = modelPicker(engine, run, catalog, defaults, pinned, savedId);
  const pick = act => (item, cx) => { act(item.id); change(cx, { ...run }); };
  const models = [{ id: "", label: first(defaults.model) }, ...[...picker.ids].map(model => {
    const known = picker.rows.get(model), said = validText(known?.label) ? known.label : model;
    return { id: model, label: known?.target ? `${model} · ${said}` : picker.fixedIds.has(model) ? `${said} (fixed version)` : said, keywords: model,
      tip: [known?.target || model, pinned.includes(model) && "config.json"].filter(Boolean).join(" · ") };
  })];
  const { levels, level, fallback } = picker, lost = level && !levels.includes(level);
  const efforts = [{ id: "", label: picker.selected && !levels.length ? "Not adjustable" : first(fallback) }, ...levels.map(effort => ({ id: effort, label: effort })),
    ...lost ? [{ id: level, label: `${level} (not offered)`, disabled: true }] : []];
  return { picker, model: select(t, view, id + "-model", { label: "Model", value: picker.current || "", items: models, width, onPick: pick(picker.chooseModel) }),
    effort: select(t, view, id + "-effort", { label: name, value: level || "", items: efforts, width, disabled: !levels.length && !level, onPick: pick(picker.chooseEffort) }) };
}

// ── Who can lead: lead/engines.json, see leadRow. Settings and Swap say the same words ──
// Why this agent cannot lead now, or null.
export function leadNeeds(view, key, lead) {
  const name = view.engineName(key), row = leadRow(key), state = acpAgents.get(key)?.state;
  if (!leadEngine(key) && !row) return `${name} cannot lead: it tells Director too little about its work.`;
  if (state === "missing") return `${name} cannot run on this machine.`;
  if (state === "sign_in") return `Sign in to ${name} first, in Settings → Agents.`;
  return row?.wait === "event" && lead.watch === false ? `${name} needs Wake on events to lead.` : null;
}
// What works with Claude Code and Codex and not with this agent, in a few words each.
export function leadGaps(key) {
  if (leadEngine(key)) return [];
  const options = acpAgents.get(key)?.options, acp = acpEngine(key);
  return [leadRow(key)?.tested === false && UNTRIED, (!leadRow(key)?.resume || options?.load === false) && NEW_TALK, "Brief does not show its messages", acp && "Its usage is not shown",
    acp && options?.checked_at && !options.models?.length && "You choose its model in the agent"].filter(Boolean);
}
const UNTRIED = "Not tested as a lead yet", NEW_TALK = "A restart begins a new conversation";

const accountTip = "Turn on Allow multiple account devs in Settings → Dev team to choose another account.";
function accountControl(view, t, role, R, engine, defaults, change) {
  const { lead, dev } = view.draft, id = `s-${role}-account`, still = words => text(t, words, "control", t.secondary).max_w(240).truncate();
  // Antigravity signs in through the system keychain, not a config folder: one account, nothing to choose.
  if (engine === "agy") return still(defaults.accountLabel || "Signed-in account").id(id + "-field").tooltip("Antigravity keeps its sign-in in the system keychain. Director uses the account agy is signed in with.");
  if (role === "dev" && engine === lead.engine && !dev.multi_account?.enabled) {
    const folder = defaults.accountDir || view.leadAccountDir(lead);
    const match = view.accounts?.[engine]?.find(a => !folder || folder === "default" ? a.default : a.dir === tilde(folder));
    const label = match?.label || defaults.accountLabel || (folder && folder !== "default" ? base(folder) : "default");
    return still(`Same as lead · ${label}`).id(id + "-field").tooltip(`${match?.dir || folder || "default account"}. Turn on Allow multiple account devs to change it.`);
  }
  const blocked = a => role === "dev" && devAccountBlocked(view, engine, a.value, view.draft);
  const all = view.accountChoices(role, { engine, account: R.account });
  const alone = role === "dev" && !dev.multi_account?.enabled && !R.account && !all.some(a => a.value && !blocked(a));
  const now = all.find(a => a.value === (R.account || "")) || all[0], refused = blocked(now);
  return select(t, view, id, { label: "Account", value: refused ? all[0].value : now.value, width: 240, disabled: alone,
    items: all.map(a => ({ id: a.value, label: a.label, disabled: blocked(a), tip: blocked(a) ? accountTip : a.tip })), onPick: (item, cx) => change(cx, { account: item.id }) });
}

// ── The running lead ──
// What it runs with that the settings no longer say. Only what its status really reports: an unknown is no difference.
const plainModel = id => String(id || "").toLowerCase().replace(/\[1m\]$/, "").replace(/-\d{8}$/, "");
function leadDrift(view, lead, { catalog, defaults } = {}) {
  const batch = live.get(view.spaceId)?.batch, now = batch?.status?.[batch.lead];
  if (!now?.engine) return [];
  if (now.engine !== lead.engine) return [view.engineName(now.engine)];
  const drift = [], chosen = concrete(lead.model), target = chosen ? catalog?.models?.find(m => m.id === chosen)?.target || chosen : defaults?.modelId;
  // An alias such as opus names a family: the version it stands for is only known from the catalog.
  const wanted = plainModel(target), runs = plainModel(now.model);
  if (wanted && runs && wanted !== runs && !(!/\d/.test(wanted) && runs.includes(wanted))) drift.push(now.model_label || now.model);
  const effort = concrete(lead.effort) || (defaults?.effortSource === "config" ? defaults.effort : "");
  if (effort && now.effort && now.effort !== effort) drift.push(`${now.effort} effort`);
  if (now.mode && (now.mode === "yolo") !== (lead.mode === "yolo")) drift.push(now.mode === "yolo" ? "auto-approve" : "approvals on");
  const folder = view.leadAccountDir(lead), dir = now.account?.dir;
  if (dir && (!folder || folder === "default" ? now.account.default === false : tilde(folder) !== tilde(dir))) drift.push(`the account ${now.account.label || base(dir)}`);
  return drift;
}
function restartStrip(view, t, drift) {
  if (!drift.length) return null;
  const main = view.cockpit, waits = view.restartAsked && Date.now() - view.restartAsked < RESTART_IDLE_MS
    && (main?.restartAt !== view.restartAsked || main.queuedRestart || main.restarting);
  const list = drift.length > 1 ? `${drift.slice(0, -1).join(", ")} and ${drift.at(-1)}` : drift[0];
  return line(12).id("s-restart").flex_none().w_full().min_h(44).px(24).py(6).border_t_1().border_color(t.divider).bg(t.tile).role("status")
    .child(text(t, waits ? "Waiting up to 30 minutes for the lead to be idle." : `The lead still runs with ${list}.`, "control", t.text).flex_1().min_w(0).whitespace_normal())
    .when(!waits, el => el.child(smallButton(t, view, "s-restart-lead", "Restart lead", (_, cx) => {
      view.restartAsked = Date.now();
      setShared("director.restart", { space: (props() || {}).space, folder: view.folder(), at: view.restartAsked });
      cx.timer.after(RESTART_IDLE_MS, cx => cx.notify());
      cx.notify();
    }, "secondary", null, { tip: leadGaps(view.draft.lead.engine).includes(NEW_TALK) ? `${NEW_TALK}. The handoff keeps the state of the work.` : "Resumes its conversation when the engine and the account stay the same." })));
}
const warningsOf = (view, forLead) => {
  const batch = live.get(view.spaceId)?.batch;
  return [...new Set(Object.entries(batch?.status || {}).filter(([address, st]) => st?.dropped_args && (address === batch.lead) === forLead)
    .map(([, st]) => launcherWarning(st.dropped_args).replace(/^⚠ /, "")))];
};

// ── Sections. Each returns { title, about, action, parts, foot } ──
const note = (t, words, color = t.muted) => text(t, words, "small", color).whitespace_normal();
const caution = (t, words) => note(t, words, t.attention);
const group = (t, title, rows, { about, color = t.text } = {}) => [
  title && v_flex().gap(2).pb(4).child(text(t, title, "section", color).font_semibold()).when(about, el => el.child(note(t, about))), ...settingRows(t, null, rows)];
// A row that saves by itself. says: a line under the hint that is not an error.
function field(view, t, id, label, hint, control, says) {
  const state = settingSays(view, id);
  const problem = state?.error && line(8).id(id + "-error").role("alert").items_start().child(note(t, state.error, t.danger).flex_1().min_w(0))
    .when(state.retry, el => el.child(smallButton(t, view, id + "-retry", "Retry", (_, cx) => state.retry(cx))));
  return settingRow(t, { label, hint, control, narrow: view.pageNarrow, saved: state?.saved, error: problem && says ? v_flex().gap(4).child(says).child(problem) : problem || says });
}
const problemRow = (view, t, words) => v_flex().gap(12).child(note(t, words.replace(/^Lead paused\. /, ""), t.danger))
  .child(line(0).child(button(t, view, "s-retry", "Retry", (_, cx) => view.retrySettings(cx), "secondary", null, { loading: Boolean(view.retrying) })));

// ── Opening Director with a project: Startup for all of them, General for this one ──
// Read when Settings opens and when Startup is shown: Herdr or another window may have changed it since.
export function refreshStartup(view, cx) {
  const root = view.project, request = view.startupRead = {};
  if (!startupTools || !root) return;
  cx.spawn(async cx => {
    let found = null, problem = null;
    try { found = await startupTools.readStartup(root); } catch (e) { problem = String(e?.message ?? e); }
    if (view.closed || request !== view.startupRead) return; // a save or a later read knows better
    if (found) view.startup = found;
    view.startupProblem = problem;
    if (view.draft) showSettings(view);
    cx.notify();
  });
}
const saveOpening = (view, cx, id, change, where) => saveSetting(view, cx, id, draft => Object.assign(draft.startup, change), { write: async () => {
  const found = await startupTools.saveStartup({ ...where, ...change }), { here } = view.startup;
  view.startup = where ? found : { ...found, here, opens: here ?? found.every }; // a choice for all does not read this project's own
  view.startupRead = view.startupProblem = null; // a read that began before this one is late
} });
const startupUnread = (view, t) => view.startupProblem && line(8).role("alert").items_start().child(note(t, view.startupProblem, t.danger).flex_1().min_w(0))
  .child(smallButton(t, view, "s-startup-again", "Retry", (_, cx) => refreshStartup(view, cx)));
function startup(view, t) {
  const now = view.draft.startup, { state, problem } = view.startup || {}, kept = now.every === view.startup?.every; // not while a change is on its way
  const [words, tone] = kept && { works: ["It works.", "working"], repaired: ["Something it needs was missing. Director put it back.", "working"],
    blocked: [problem || "It cannot work now.", "danger"] }[state] || [];
  const says = words && line(6).id("s-startup-state").role("status").items_start().child(line(0).h(16).flex_none().child(div().size(6).rounded_full().bg(t[tone])))
    .child(note(t, words, tone === "danger" ? t.danger : t.secondary).flex_1().min_w(0));
  return { parts: [group(t, null, [
    field(view, t, "s-startup-every", "Open Director with each project", "You can choose otherwise for one project in General.",
      toggle(t, "s-startup-every", "Open Director with each project", now.every === true, (on, cx) => saveOpening(view, cx, "s-startup-every", { every: on }), !view.startup, true),
      startupUnread(view, t) || says),
  ])] };
}
const HERE = { always: true, never: false };
function startupHere(view, t) {
  const now = view.draft.startup, { opens, state, problem } = view.startup || {}, label = "Open Director with this project";
  const options = [{ value: "everywhere", label: `As everywhere${view.startup ? ` (${now.every ? "On" : "Off"})` : ""}`, tip: "What Startup says, for every project" }, { value: "always", label: "Always" }, { value: "never", label: "Never" }];
  return field(view, t, "s-startup-here", label, "", segmented(t, view, "s-startup-here", { label, disabled: !view.startup, options,
    value: Object.keys(HERE).find(key => HERE[key] === now.here) || "everywhere", onChange: (value, cx) => saveOpening(view, cx, "s-startup-here", { here: HERE[value] ?? null }, { root: view.project }) }),
    startupUnread(view, t) || opens && state === "blocked" && problem && note(t, problem, t.danger));
}

// ── Free space: disk.json, read by director-dev (disk.py). It empties nothing while the file cannot be read ──
const KEEP_FREE = 20, keepFreePath = () => `${settingsDir()}/disk.json`;
async function readKeepFree() {
  const text = await readTextFile(keepFreePath()), value = text === null ? KEEP_FREE : JSON.parse(text)?.keep_free_gb;
  if (!Number.isFinite(value) || value < 0) throw new Error();
  return value;
}
function refreshKeepFree(view, cx) {
  cx.spawn(async cx => {
    try { Object.assign(view, { keepFree: await readKeepFree(), keepFreeUnread: false }); } catch { Object.assign(view, { keepFree: null, keepFreeUnread: true }); }
    if (view.closed) return;
    if (view.draft) showSettings(view);
    cx.notify();
  });
}
function saveKeepFree(view, cx) {
  const id = "s-disk-free", words = view.directorInputs.get(id).value().trim(), value = Number(words);
  if (!words && view.keepFreeUnread) return; // nothing typed yet
  if (!/^\d{1,6}$/.test(words)) { markSetting(view, id, { error: "Type a whole number of GB, or 0 to turn this off." }); cx.notify(); return; }
  markSetting(view, id, null);
  if (value === view.draft.keepFree) return;
  saveSetting(view, cx, id, draft => { draft.keepFree = value; }, { write: async () => {
    try {
      await exec("mkdir", ["-p", settingsDir()]);
      await writeTextFile(keepFreePath(), JSON.stringify({ version: 1, keep_free_gb: value }) + "\n", await readTextFile(keepFreePath()));
    } catch { throw new Error("Your choice was not saved. Try again."); }
    Object.assign(view, { keepFree: value, keepFreeUnread: false });
  } });
}
const diskPage = (view, t) => ({ parts: [group(t, null, [
  field(view, t, "s-disk-free", "Keep free (GB)", "When less is free, Director deletes what tools can build again in the copies where no dev works, before it starts a dev. It never deletes code. 0 turns this off.",
    div().w(96).child(input(t, view, "s-disk-free", { label: "Keep free, in GB", error: Boolean(view.settingState?.get("s-disk-free")?.error) })),
    view.keepFreeUnread && caution(t, "The saved number cannot be read, so nothing is deleted. Type it again.")),
])] });

function general(view, t) {
  const { tag, issue } = view.draft, status = issue !== view.issueSaved ? "" : issue ? view.issueStatus || "Checking GitHub…" : "";
  const saveTag = (key, cx) => saveSetting(view, cx, "s-tag", draft => { draft.tag = key; }, { write: async () => {
    view.tagDraft = key;
    try { await view.saveRoles({}); } catch (e) { view.tagDraft = view.tagBase; throw e; }
  } });
  const saveIssue = (on, cx) => saveSetting(view, cx, "s-auto-issue", draft => { draft.issue = on; }, { write: async () => {
    const result = await issueTool("_set", on ? "on" : "off", "--root", view.project).catch(() => null);
    if (result?.code !== 0) throw new Error("Could not save Auto issue.");
    view.issueSaved = on;
    view.issueStatus = null;
    refreshIssues(view, cx, true);
  } });
  return { parts: [group(t, null, [
    field(view, t, "s-tag", "Project tag", "Shown in the project menu.", segmented(t, view, "s-tag", { label: "Project tag", value: tag,
      options: Object.entries(projectTags).map(([value, label]) => ({ value, label })), onChange: saveTag })),
    field(view, t, "s-auto-issue", "Auto issue", "Posts public issues to leo-kling/herdr-director from your GitHub account, with versions, OS, engine, command, error type and Director stack frames or a filtered lead description. Turning it off clears the pending reports of this project.",
      toggle(t, "s-auto-issue", "Auto issue", Boolean(issue), saveIssue, view.issueSaved == null, true),
      status && note(t, status, status.startsWith("Active") ? t.secondary : /^(Paused|Temporary)/.test(status) ? t.attention : t.muted)),
    startupTools && startupHere(view, t),
  ])] };
}

// The rows both roles share: model, effort, permissions and account.
function engineRows(view, t, cx, role, R, engine, change) {
  const terms = view.termsFor(engine), acp = acpEngine(engine), id = "s-" + role;
  const account = role === "dev" ? view.teamAccount(engine, view.draft) : view.leadAccountDir(R);
  const defaults = accountDefaults(view, cx, engine, account);
  const catalog = acp ? acpCatalog(engine) : catalogOf(view, engine, account);
  const saved = role === "dev" ? view.draftBase.dev.agents[engine] : view.draftBase.lead;
  const { picker, model, effort } = modelControls(t, view, id, { engine, value: R, catalog, defaults, pinned: (view.config.models?.[engine] || []).filter(validText),
    savedId: saved?.model, name: terms.effort, first: value => value || !catalog.loading ? defaultChoice(value) : "Loading…", change: (cx, run) => change(cx, id + (run.model === (R.model || "") ? "-effort" : "-model"), run) });
  const rows = [], row = view.engines?.find(e => e.key === engine), offered = !acp || catalog.models.length > 0 || R.model, levels = !acp || picker.levels.length > 0 || R.effort;
  const listed = !["cached", "fallback"].includes(catalog.source) && catalog.models.length && !(catalog.effortFallback && !Array.isArray(picker.selected?.efforts));
  // An agent offers what it said at its last start. A saved choice it has dropped since stays, so it can be changed.
  const lost = acp ? [R.model && !picker.rows.has(R.model) && R.model, R.effort && !picker.levels.includes(R.effort) && R.effort].filter(Boolean) : [];
  // Local lists take a moment: the menu says Loading, without a line that comes and goes. agy asks its server.
  const sent = acp && hostedModel(engine, R.model || defaults.modelId);
  if (offered) rows.push(field(view, t, id + "-model", "Model", acp || (engine === "agy" ? !catalog.loading && listed : catalog.loading || listed) ? "" : modelNote(engine, catalog, picker.selected), model,
    lost.length && caution(t, `Not offered by this agent now: ${lost.join(", ")}. ${role === "dev" ? "Devs use" : "The lead uses"} its default instead.`) || sent && caution(t, sent)));
  if (levels) rows.push(field(view, t, id + "-effort", terms.effort, "", effort));
  if (acp && !offered && !levels) rows.push(line(0).py(12).child(note(t, acpAgents.get(engine)?.state === "sign_in" ? "Its models and efforts show here once you sign in and check again."
    : acpAgents.get(engine)?.options?.checked_at ? "This agent offers no choice of model or effort." : "Its models and efforts show here after the first check.")));
  rows.push(modeRow(view, t, role, R, engine, terms.mode, picker.selected, row, change));
  if (!acp) {
    const refused = role === "dev" && engine !== "agy" && R.account && devAccountBlocked(view, engine, R.account, view.draft) && engine !== view.draft.lead.engine;
    rows.push(field(view, t, id + "-account", "Account", engine === "agy" && defaults.auth ? defaults.auth : "", accountControl(view, t, role, R, engine, defaults, (cx, edit) => change(cx, id + "-account", edit)),
      refused && caution(t, `Saved account ${base(R.account)} needs Multiple account devs. Using the default.`)));
  }
  return { rows, catalog, defaults };
}
function modeRow(view, t, role, R, engine, label, model, row, change) {
  const id = `s-${role}-mode`, modes = view.modeChoices(engine);
  const options = modes.map(m => ({ value: m.value, label: acpEngine(engine) ? m.label : BASIC_MODES[m.value], tip: m.label }));
  const review = engineReview(engine), reviewed = role === "dev" && leadEngine(engine) && !model?.auto_unavailable && row?.installed && row.auto_flags?.length;
  if (reviewed) options.push({ value: "auto", label: review.label, tip: `${engine} ${row.auto_flags.join(" ")}` });
  const now = modes.find(m => m.value === R.mode), words = (now ? now.tip : review.tip).replace(/^(--[\w-]+): (\w)(.*)$/, (_, flag, first, rest) => `${first.toUpperCase()}${rest} (${flag}).`)
    .replace("The dev waits for the lead each time", role === "lead" ? "The lead waits for you each time" : "$&");
  const missing = role === "dev" && R.mode === "auto" && !reviewed
    && (model?.auto_unavailable ? "Engine review unavailable for this model." : `Engine review unavailable. ${row?.auto_error || "Choose another mode before launching."}`);
  return field(view, t, id, label, R.mode === "yolo" || missing ? "" : words,
    segmented(t, view, id, { label, value: R.mode, options, onChange: (mode, cx) => change(cx, id, { mode }) }),
    missing ? caution(t, missing) : R.mode === "yolo" && caution(t, words));
}

// Coming back to an engine restores what it had. Nothing migrates to another engine.
function engineEdit(view, engine) {
  const { lead } = view.draft, kept = view.leadChoices ??= new Map();
  kept.set(lead.engine, { model: lead.model, account: lead.account, effort: lead.effort });
  return { engine, model: "", account: "", effort: "", ...kept.get(engine) };
}
// The two that everybody can use stay side by side. With another agent on this computer it is a menu.
function leadChoice(view, t, lead, pick) {
  const here = !leadRow("claude") ? [] : (view.engines || []).filter(row => !leadEngine(row.key) && !row.only_named && (row.installed || row.key === lead.engine));
  const options = LEAD_ENGINES.map(key => ({ value: key, label: view.engineName(key) }));
  if (!here.length && leadEngine(lead.engine)) return segmented(t, view, "s-lead-engine", { label: "Agent", value: lead.engine, options, onChange: pick });
  const keys = [...here.map(row => row.key), ...leadEngine(lead.engine) || here.some(row => row.key === lead.engine) ? [] : [lead.engine]];
  const item = (key, more) => ({ id: key, label: view.engineName(key), icon: t => agentIcon(view, t, { key, name: view.engineName(key) }, 16), ...more });
  const tested = keys.filter(key => leadRow(key)?.tested), untested = keys.filter(key => leadRow(key)?.tested === false), cannot = keys.filter(key => !leadRow(key));
  const part = (heading, list) => list.length ? ["-", { heading }, ...list] : [];
  return select(t, view, "s-lead-engine", { label: "Agent", value: lead.engine, width: 240, anchor: "right", search: false, onPick: (item, cx) => pick(item.id, cx), items: [
    ...[...LEAD_ENGINES, ...tested].map(key => item(key)), ...part("Not tested yet", untested.map(key => item(key))),
    ...part("Cannot lead: basic support only", cannot.map(key => item(key, { disabled: true, tip: leadNeeds(view, key, lead) })))] });
}
// Under the choice: what is missing with the agent just picked, said once, or what the present lead still needs.
function leadNotes(view, t, lead, use) {
  const key = view.leadPick || lead.engine, name = view.engineName(key), needs = leadNeeds(view, key, lead), picked = Boolean(view.leadPick);
  if (!needs && !picked) return null;
  const drop = cx => { view.leadPick = null; cx.notify(); }, state = acpAgents.get(key)?.state;
  const more = { [UNTRIED]: " Try it on small work first.", [NEW_TALK]: " The handoff keeps the state of the work." };
  const act = (id, label, run, variant) => smallButton(t, view, "s-lead-" + id, label, (_, cx) => run(cx), variant);
  return v_flex().id("s-lead-notes").w_full().gap(8).py(12).role("status")
    .child(needs ? caution(t, needs) : v_flex().gap(4).children(leadGaps(key).map(words => note(t, `${words}.${more[words] || ""}`, words === UNTRIED ? t.text : t.secondary))))
    .child(line(8).children([
      needs && leadRow(key)?.wait === "event" && lead.watch === false && !["missing", "sign_in"].includes(state) && act("wake", "Turn on Wake on events", cx => saveLeadField(view, cx, "s-lead-engine", { watch: true }), "secondary"),
      needs && ["missing", "sign_in"].includes(state) && act("agent", `Open ${name}`, cx => { view.leadPick = null; openSection(view, cx, "agents", key); }, "secondary"),
      !needs && act("use", `Use ${name}`, use, "secondary"),
      picked && act("keep", `Keep ${view.engineName(lead.engine)}`, drop, "ghost")].filter(Boolean)));
}
function techLead(view, t, cx) {
  const { lead } = view.draft, change = (cx, id, edit) => saveLeadField(view, cx, id, edit);
  const { rows, catalog, defaults } = engineRows(view, t, cx, "lead", lead, lead.engine, change);
  const use = (key, cx) => { view.leadPick = null; if (key !== lead.engine) change(cx, "s-lead-engine", engineEdit(view, key)); };
  // An agent used since this dialog opened has said what it lacks.
  const pick = (key, cx) => {
    if (key === lead.engine || view.leadChoices?.has(key) || (!leadNeeds(view, key, lead) && !leadGaps(key).length)) return use(key, cx);
    view.leadPick = key;
    cx.notify();
  };
  const engine = field(view, t, "s-lead-engine", "Agent", "", leadChoice(view, t, lead, pick));
  return { about: "It splits the work, briefs the devs and reviews what they do.", parts: [group(t, null, [engine, leadNotes(view, t, lead, cx => use(view.leadPick, cx)), ...rows]), ...warningsOf(view, true).map(words => caution(t, words))],
    foot: restartStrip(view, t, leadDrift(view, lead, { catalog, defaults })) };
}

const decisionRow = (view, t, d, says) => field(view, t, "autonomy-" + d.key, d.label, d.tip, decisionToggle(t, view.draft.lead, d, (cx, edit) => saveLeadField(view, cx, "autonomy-" + d.key, edit)), says);
const openRow = (view, t, label) => field(view, t, "autonomy-pr-open", label, openHint(view.draft.lead), opensRequests(view.draft.lead)
  && openChoice(t, view, view.draft.lead, (cx, edit) => saveLeadField(view, cx, "autonomy-pr-open", edit)));
function autonomy(view, t) {
  const { lead } = view.draft, save = id => (cx, edit) => saveLeadField(view, cx, id, edit);
  const decision = d => decisionRow(view, t, d);
  const push = lead.integration === "push", { hint, alone } = decisionLevel(lead);
  return { about: "What the lead does without asking you. The commands it may run are set in Tech lead.", parts: [
    group(t, "Integration", [
      field(view, t, "autonomy-integration", "When work is reviewed", push ? "" : integrationHint(lead), integrationChoice(t, view, lead, save("autonomy-integration")), push && caution(t, integrationHint(lead))),
      ...BRANCH_OPTIONS.map(option => field(view, t, "autonomy-" + option.id, option.label, branchHint(lead, option), branchToggle(t, lead, option, save("autonomy-" + option.id)))),
      opensRequests(lead) && openRow(view, t, "When to open it"),
    ]),
    group(t, "The lead decides", [
      field(view, t, "autonomy-preset", "Start from", alone ? "" : hint, presetChoice(t, view, lead, save("autonomy-preset")), alone && caution(t, hint)),
      ...LEAD_DECISIONS.filter(d => !d.sensitive).map(decision),
    ]),
    group(t, "Sensitive", LEAD_DECISIONS.filter(d => d.sensitive).map(decision), { color: t.attention }),
  ] };
}

// ── A2A: the switch of each connection. The rest is on its tab, which owns the forms, the rights and what waits ──
// The part of that tab reads, says the state and flips here too, so that both always say the same. main.js closes it with the view.
function pollA2a(view, cx) {
  if (view.closed || view.section !== "a2a" || !view.draft) return;
  view.a2a ??= new A2aPart(view.project || view.folder(), view);
  view.a2a.poll(cx);
}
function a2aPage(view, t) {
  const part = view.a2a, list = part?.list, asleep = view.draft.lead.watch === false;
  const open = (_, cx) => { view.goTo("a2a", cx); closeOverlay((props() || {}).overlay); };
  const more = (label, hint) => settingRow(t, { label, hint, narrow: view.pageNarrow, control: button(t, view, "s-a2a-open", "Open A2A", open, "secondary", uiIcon(t, "a2a", buttonSize.smallIcon)) });
  const rows = !list ? [!part?.error && line(0).py(12).child(note(t, "Loading…"))] : list.map(entry => {
    const id = "s-a2a-" + entry.id, name = named(entry.name) || entry.id;
    return settingRow(t, { icon: uiIcon(t, service(entry.provider)?.id ?? "a2a", 16, entry.enabled ? t.text : t.muted), label: name, hint: rightsLine(entry), narrow: view.pageNarrow,
      error: part.status(t, entry).id(id + "-state").role("status"), control: toggle(t, id, `${name}, on`, entry.enabled, (on, cx) => part.flip(cx, entry.id, on), false, true) });
  });
  return { about: "Who may write to your lead from Discord, Slack or Telegram.", parts: [
    ...part?.error ? [line(8).role("alert").items_start().child(note(t, part.error, t.danger).flex_1().min_w(0)).child(smallButton(t, view, "s-a2a-again", "Try again", (_, cx) => part.retry(cx)))] : [],
    ...asleep && list?.length ? [caution(t, "No message is read while Wake on events is off, in Automation.")] : [],
    group(t, null, [...rows, list && !list.length ? more("No bot is connected", "Until you connect one, nobody can write to your lead from outside.")
      : more("Modes, channels and people", "Also the replies that wait for you, and what was said.")]),
  ] };
}

// Everything about pull requests, merge requests and issues in one place. Three of its rows are also in Autonomy.
function requests(view, t) {
  const { lead } = view.draft, watch = lead.watch !== false, alone = key => decisionEnabled(lead, key), decision = key => LEAD_DECISIONS.find(d => d.key === key);
  const box = (id, label, hint, on, edit) => field(view, t, id, label, watch ? hint : "Turn on Wake on events first, in Automation.",
    toggle(t, id, label, watch && on, (value, cx) => saveLeadField(view, cx, id, edit(value)), !watch, true));
  const found = live.get(view.spaceId)?.forge, trouble = found?.root === view.project && forgeTrouble(found);
  return { about: "The lead writes in public, from your GitHub or GitLab account. Each message says that it was automated. Each wake-up uses your plan.", parts: [
    ...trouble ? [caution(t, trouble)] : [],
    group(t, "Opened by Director", [
      openRow(view, t, "When to open a PR/MR"),
      box("s-pr-follow", "Answer and correct on its own PR/MR", "Until it is merged or closed, the lead follows its checks, answers comments and corrects on the same branch.", lead.pr_follow !== false, on => ({ pr_follow: on ? undefined : false })),
    ]),
    group(t, "From others", [
      box("s-pr-incoming", "Handle PR/MR from others", `The lead reads each new one and answers. ${alone("pull_requests") ? "It then chooses what to do with it." : "It then asks you what to do with it."}`,
        lead.pr_incoming === true, on => ({ pr_incoming: on || undefined })),
      decisionRow(view, t, decision("pull_requests"), caution(t, "Sensitive: others see it at once, and a merge stays in the history.")),
    ]),
    group(t, "Issues", [
      box("s-issues-incoming", "Handle new issues", `The lead reads each new one and answers. ${alone("issues") ? "It then starts the work." : "It asks you before it starts any work."}`,
        lead.issues_incoming === true, on => ({ issues_incoming: on || undefined })),
      decisionRow(view, t, decision("issues")),
    ]),
  ] };
}

function automation(view, t) {
  const { lead } = view.draft, watch = lead.watch !== false;
  return { parts: [group(t, null, [
    field(view, t, "s-lead-watch", "Wake on events", "When idle, the lead checks dev updates and ready tickets, even if this tab is hidden. Each wake uses your plan.",
      toggle(t, "s-lead-watch", "Wake on events", watch, (on, cx) => saveLeadField(view, cx, "s-lead-watch", { watch: on }), false, true),
      !watch && leadRow(lead.engine)?.wait === "event" && caution(t, leadNeeds(view, lead.engine, lead))),
    field(view, t, "s-lead-ci", "Follow GitHub CI", watch ? "Uses your signed-in gh to check pushed commits every 2 min, for up to 24 h. A failure wakes the lead." : "Turn on Wake on events first.",
      toggle(t, "s-lead-ci", "Follow GitHub CI", watch && lead.follow_ci === true, (on, cx) => saveLeadField(view, cx, "s-lead-ci", { follow_ci: on }), !watch, true)),
  ])] };
}

const NEXT_DEV = "Applies to the next dev. Running devs keep their settings.";
function devTeam(view, t) {
  const { dev } = view.draft, multi = dev.multi_account, read = Boolean(multi?.ack_at), on = read && multi.enabled === true;
  const saveMulti = (id, next) => (value, cx) => saveSetting(view, cx, id, ({ dev }) => { dev.multi_account = next(value, dev.multi_account); });
  return { about: NEXT_DEV, parts: [
    group(t, null, [
      field(view, t, "s-dev-max", "Max concurrent devs", "Across all agents. Each live dev uses one slot until it exits. Leave it empty for no limit.",
        div().w(96).child(input(t, view, "s-dev-max", { label: "Max concurrent devs", error: Boolean(view.settingState?.get("s-dev-max")?.error) }))),
      field(view, t, "s-dev-memory", "Wait for memory", "Wait before starting a dev if less than 1 GB is available, or 2 GB when Linux reports high memory pressure.",
        toggle(t, "s-dev-memory", "Wait for memory", dev.check_memory !== false, (value, cx) => saveSetting(view, cx, "s-dev-memory", ({ dev }) => { dev.check_memory = value ? undefined : false; }), false, true)),
      field(view, t, "s-dev-spread-load", "Spread load across providers", "Each new dev goes to the allowed agent with the most plan left. It switches providers, never accounts.",
        toggle(t, "s-dev-spread-load", "Spread load across providers", dev.spread_load !== false, (value, cx) => saveSetting(view, cx, "s-dev-spread-load", ({ dev }) => { dev.spread_load = value ? undefined : false; }), false, true)),
    ]),
    group(t, "Several accounts", [
      field(view, t, "s-dev-multi-ack", "I have read and understood", "", toggle(t, "s-dev-multi-ack", "I have read and understood", read,
        saveMulti("s-dev-multi-ack", value => value ? { enabled: false, ack_at: new Date().toISOString() } : { enabled: false }), false, true),
        note(t, "Running devs on several accounts can breach the terms of Anthropic and OpenAI. Both forbid getting around usage limits or restrictions, and a personal Claude plan is for non-commercial use. Accounts can be limited or closed. Use it only for a one-off task that needs another account’s own setup, such as its browser. You use it at your own risk: Director and its authors are not responsible.", t.attention)),
      field(view, t, "s-dev-multi-allow", "Allow multiple account devs", read ? "Then choose an account on the page of each agent." : "Turn on “I have read and understood” first.",
        toggle(t, "s-dev-multi-allow", "Allow multiple account devs", on, saveMulti("s-dev-multi-allow", (value, before) => before?.ack_at ? { ...before, enabled: value } : before), !read, true)),
    ], { about: "Not recommended." }),
    group(t, null, [
      field(view, t, "s-dev-caches", "Folders your tools can build again", "Director may empty them in the devs’ copies when the disk is nearly full. Put a comma between two names. Leave it empty if you are not sure: tools such as Rust mark theirs, and Director finds those alone.",
        div().w(view.pageNarrow ? "100%" : 240).child(input(t, view, "s-dev-caches", { label: "Folders your tools can build again", mono: true, error: Boolean(view.settingState?.get("s-dev-caches")?.error) }))),
    ]),
    ...warningsOf(view, false).map(words => caution(t, words)),
  ] };
}

// ── Agents ──
function agentIcon(view, t, { key, name }, size) {
  const agent = programs.get(key);
  if (acpEngine(key)) return engineIcon(t, key, size);
  if (agent?.icon) return (agent.tint ? svg(agent.icon).text_color(t.text) : image(agent.icon)).size(size).flex_none();
  return line(0).flex_none().size(size).justify_center().rounded(radius.mark).bg(t.selected)
    .child(text(t, name.slice(0, 1).toUpperCase(), "micro", view.engineTint(t, key)).font_medium());
}
const ACP_STATES = { held: ["Update to review", "attention"], failed: ["Update failed", "danger"], sign_in: ["Sign-in needed", "attention"], missing: ["Cannot run", "danger"], new: ["Not checked", "muted"] };
const support = key => acpEngine(key) ? ["Agent Client Protocol", "Runs over the Agent Client Protocol, in Director’s own terminal view."]
  : fullEngine(key) ? ["Full support", key === "agy" ? "Model, effort, permissions, session status and usage. One account." : "Model, effort, account, session status and usage."]
  : ["Basic support", "Activity only. No model, effort, detailed session status or usage."];
// The default is always allowed.
const choosesFirst = ({ dev }, key) => !dev.engines.includes(key) && asksModel(acpAgents.get(key)?.options, dev.agents[key]?.model);
function allowAgent(view, t, id, { key, name, installed }) {
  const { dev } = view.draft, allowed = dev.engines.includes(key), first = choosesFirst(view.draft, key), page = view.selectedAgent === key;
  // From the list, its page opens: the model is chosen there.
  return toggle(t, id, `Allow ${name}`, allowed, (value, cx) => first ? view.showAgent(key, cx) : saveSetting(view, cx, id, ({ dev }) => {
    const list = allowedEngines(view, dev);
    dev.engines = value ? [...new Set([...list, key])] : list.filter(other => other !== key || other === dev.engine);
  }), dev.engine === key || (!installed && !allowed) || first && page, true);
}
function agentRow(view, t, about, last) {
  const { key, name, installed } = about, { dev } = view.draft, id = "s-dev-allow-" + key, said = view.settingState?.get(id);
  const [words, tone] = said?.error ? [said.error, "danger"] : said?.saved ? ["Saved", "muted"] : acpEngine(key) && ACP_STATES[about.acp?.state] || [fullEngine(key) ? "" : view.agentsPart?.kind(key) || "", "muted"];
  const el = row(t, view, "s-agent-" + key, { height: 44, label: `Settings for ${name}`, onOpen: (_, cx) => showAgent(view, cx, key) })
    .child(line(0).flex_none().size(20).justify_center().child(agentIcon(view, t, about, 18)).when(!installed, el => el.opacity(0.6)))
    .child(rowTitle(t, name, installed ? t.text : t.secondary)).when(words, el => el.child(rowText(t, words, t[tone]).max_w(260)))
    .when(dev.engine === key, el => el.child(rowText(t, "Default", t.secondary).flex_none()))
    .child(div().id(id + "-area").flex_none().on_click((_, cx) => cx.stop_propagation()).child(allowAgent(view, t, id, about)))
    .child(uiIcon(t, "chevron-right", 12, t.muted));
  return last ? el : el.border_b_1().border_color(t.divider);
}
function agentsList(view, t) {
  const here = view.engines.filter(about => about.installed), missing = view.engines.filter(about => !about.installed);
  const list = rows => boxRows(t, rows.map((about, i) => agentRow(view, t, about, i === rows.length - 1)));
  return { about: "The agents the lead may start devs on. Changes apply to the next dev.",
    action: button(t, view, "s-dev-add", "Add agent", (_, cx) => view.agentsPart.open(cx), "secondary", uiIcon(t, "plus", buttonSize.smallIcon), { tip: "An agent that speaks the Agent Client Protocol" }),
    parts: [list(here), missing.length > 0 && [
      groupHeader(t, view, "s-dev-missing", { label: "Not installed", count: missing.length, open: Boolean(view.showMissing), onToggle: (_, cx) => { view.showMissing = !view.showMissing; cx.notify(); } }),
      ...view.showMissing ? [div().h(8), ...list(missing)] : []]] };
}
function agentPage(view, t, cx, about) {
  const { key, name, installed, yolo_flags } = about, { dev } = view.draft, agent = dev.agents[key], acp = acpEngine(key), [kind, tip] = support(key);
  const isDefault = dev.engine === key, allowed = dev.engines.includes(key), first = choosesFirst(view.draft, key), change = (cx, id, edit) => saveAgent(view, cx, id, key, edit);
  const rows = [
    field(view, t, "s-dev-allowed", "Allowed", isDefault ? "The default agent is always allowed." : first && installed ? "Choose its model below first." : installed || allowed ? "The lead may start devs on it." : "Install it first.", allowAgent(view, t, "s-dev-allowed", about)),
    !about.only_named && field(view, t, "s-dev-default", "Default agent", isDefault ? "New devs run on it unless the lead chooses another." : "",
      isDefault ? text(t, "Default", "control", t.secondary) : button(t, view, "s-dev-default", "Use by default", !installed || first ? null : (_, cx) => saveSetting(view, cx, "s-dev-default", ({ dev }) => {
        dev.engines = [...new Set([...allowedEngines(view, dev), key])];
        Object.assign(dev, { engine: key }, dev.agents[key]);
      }))),
  ].filter(Boolean);
  // The local model: the lead names it for a ticket, and its model is chosen below, for every project.
  if (about.only_named) rows.push(modeRow(view, t, "dev", agent, key, view.termsFor(key).mode, null, about, change));
  else if (fullEngine(key) || acp) rows.push(...engineRows(view, t, cx, "dev", agent, key, change).rows);
  else rows.push(modeRow(view, t, "dev", agent, key, "Mode", null, about, change),
    field(view, t, "s-dev-command", "Command", `Leave it empty for the usual command. ${yolo_flags?.length ? `${BASIC_MODES.yolo} adds ${yolo_flags.join(" ")}.` : `${BASIC_MODES.yolo} has no effect until you add the agent’s own flag here.`}`,
      div().w(view.pageNarrow ? "100%" : 280).child(input(t, view, "s-dev-command", { label: "Command", mono: true }))));
  return { back: ["Agents", cx => leaveAgent(view, cx)], icon: agentIcon(view, t, about, 24), title: name, mixed: acp, about: `${kind}${acp ? "" : installed ? " · installed" : " · not installed"}`, tip,
    parts: [acp ? view.agentsPart.status(t, key, name, about.acp) : !fullEngine(key) && view.agentsPart?.basic(t, key, name), group(t, acp ? "In this project" : null, rows), ...acp ? [view.agentsPart.about(t, key, name, about.acp, view.pageNarrow, isDefault)] : []].filter(Boolean) };
}
function agentsPage(view, t, cx) {
  const about = view.agentPage && view.engines.find(row => row.key === view.agentPage);
  return about ? agentPage(view, t, cx, about) : agentsList(view, t);
}

// ── Appearance ──
export function applyAccent(view, value, cx, position) {
  const color = position ? accentHex(position) : parseAccent(value);
  view.invalidAccent = !color;
  if (color) {
    view.accentPosition = position || accentHSV(color, view.accentPosition);
    view.accentColor = color;
    if (position && view.accentInput.value() !== color) view.accentInput.set_value(color);
    // Keep pointer previews local. Publishing also invalidates palettes in every other view.
    if (!view.accentDrag && color !== shared(accentKey)) setShared(accentKey, color);
  }
  cx.notify();
}

function accentRow(view, t) {
  const swatches = presets.map(([name, color]) => {
    const on = color === view.accentColor, label = name + (color === defaultAccent ? " (default)" : "");
    return iconButton(t, view, "s-accent-" + name, div().size(14).rounded_full().bg(color).flex_none(), `${label} · ${color}`, (_, cx) => view.applyAccent(color, cx, accentHSV(color)), { small: true, active: on })
      .aria_selected(on).accessibility_label(label);
  });
  const picker = popover(t, view, "s-accent-picker", { label: "Accent color", width: 300, anchor: "right",
    trigger: (toggle, open) => iconButton(t, view, "s-accent-picker", div().size(14).rounded(radius.mark).bg(view.accentColor).flex_none(), "Pick a color", toggle, { active: open })
      .border_color(t.stroke).accessibility_label("Pick color, current accent " + view.accentColor),
    content: close => accentPicker(t, view, cx => { if (!view.accentDrag) close(cx); }, 276, viewport().height - 40) });
  const hex = typing(view, line(0).id("s-accent-hex").w(92).h(28).px(8).rounded(radius.action).border_1().border_color(view.invalidAccent ? t.danger : t.control).bg(t.tile).cursor_text()
    .on_mouse_down("left", (_, cx) => cx.stop_propagation())
    .child(Input.new(view.accentInput).h_full().flex_1().min_w(0).font_family(t.type.data).text_size(12).text_color(t.text).accessibility_label("Accent color in hex")));
  return settingRow(t, { label: "Accent color", narrow: true, error: view.invalidAccent && `Use #RRGGBB. Kept ${view.accentColor}.`,
    control: line(12).flex_wrap().child(line(2).ml(-6).children(swatches)).child(line(6).child(picker).child(hex)) });
}
// A choice made here also answers the offer in the bar.
export function changeLayout(view, cx, action) {
  answerOffer("settings");
  layoutAction(view, cx, action);
}
function layoutRow(view, t) {
  const layout = view.chrome || { busy: true }, source = `“${layout.source}”`, effect = "Shows the Director logo on its tab and pane headers instead of the agent icon.";
  const words = layout.missing ? `Your original layout ${source} was deleted. Turn off to switch to Herdr’s main layout.`
    : layout.message || (layout.busy ? "Checking Herdr layout…"
      : !layout.enabled ? `${effect} To do it, Herdr switches all spaces to a copy of your current layout ${source}. Turn off to restore it.`
      : !layout.selected ? `Another layout is active. Turn off to remove the unused copy of ${source} without switching layouts.`
      : layout.confirm ? `${effect} Herdr switches all spaces to a fresh copy of your original layout ${source}. Turn off to restore it.`
      : `${effect} ${layout.stale ? "The copy is out of date. " : ""}Refresh to copy changes from ${source}. Turn off to restore the original.`);
  const label = layout.confirm ? "Confirm switch" : layout.enabled ? "Refresh" : "Turn on";
  const go = (_, cx) => {
    if (layout.confirm) changeLayout(view, cx, layout.enabled ? "refresh" : "enable");
    else { layout.confirm = true; layout.message = null; cx.notify(); }
  };
  const off = (_, cx) => {
    if (layout.confirm) { layout.confirm = false; cx.notify(); }
    else changeLayout(view, cx, layout.missing ? "disable-main" : "disable");
  };
  const actions = line(8).when(layout.enabled || layout.confirm, el => el.child(button(t, view, "s-layout-off", layout.confirm ? "Cancel" : layout.missing ? "Turn off to main" : "Turn off", off, layout.confirm ? "ghost" : "secondary")))
    .when(!layout.busy && !layout.missing && (layout.enabled ? layout.selected : !layout.message), el => el.child(button(t, view, "s-layout", label, go)));
  return settingRow(t, { label: "Director icon in tabs", hint: words, control: actions, narrow: view.pageNarrow, error: layout.tabsOnly && note(t, "Tabs only: your pane header is customised.") });
}

// ── Add-ons ──
function addonRow(view, t, { id, label }) {
  const { on, busy, stuck, hint, caution: words, problem, again } = addonState(id, view.chrome?.enabled), act = action => (_, cx) => changeAddon(view, cx, id, action);
  return settingRow(t, { label, hint, narrow: view.pageNarrow,
    error: (words || problem) && v_flex().gap(4).children([words && caution(t, words), problem && note(t, problem, t.danger).role("alert")].filter(Boolean)),
    control: line(12).when(again && !busy, el => el.child(button(t, view, `s-addon-${id}-again`, again[0], act(again[1]))))
      .when(id === "groups" && on && !busy, el => el.child(button(t, view, "s-addon-groups-open", "Groups", () => { openGroups(); })))
      .when(busy, el => el.child(note(t, "Working…"))).child(toggle(t, "s-addon-" + id, label, on, (value, cx) => act(value ? "enable" : "disable")(null, cx), busy || stuck, true)) });
}
const addonsPage = (view, t) => ({ about: "Extra parts of Director. Each one is off until you turn it on.",
  parts: [view.addonsProblem ? note(t, view.addonsProblem, t.danger) : group(t, null, ADDONS.map(about => addonRow(view, t, about)))] });

// ── Keyboard. The keys themselves live in each page (keyRouter) ──
// A test compares it with the keys the pages listen to.
const SHORTCUTS = [
  ["Everywhere", [["mod-k", "Command menu"], ["?", "These shortcuts"], ["c", "New ticket"], ["escape", "Close, or go back"], ["mod-enter", "Send, create or save"],
    ["g o", "Go to Overview"], ["g d", "Go to Decisions"], ["g b", "Go to Board"], ["g c", "Go to Chat"], ["g t", "Go to Team"], ["g w", "Go to Workflows"], ["g a", "Go to A2A"], ["g s", "Go to Settings"]]],
  ["Lists", [["/", "Search in this view"], ["up", "Move up", "k"], ["down", "Move down", "j"], ["home", "First"], ["end", "Last"], ["enter", "Open"]]],
  ["Board and List", [["mod-b", "Board or List"], ["left", "Column to the left"], ["right", "Column to the right"], ["space", "Peek"], ["x", "Check a ticket"], ["shift-up", "Extend up"], ["shift-down", "Extend down"],
    ["mod-a", "Check all that are shown"], ["f", "Add a filter"], ["shift-f", "Clear the filters"], ["shift-v", "Display options"], ["t", "Fold the group"], ["mod-z", "Undo the last change"]]],
  ["Ticket", [["s", "Status"], ["p", "Priority"], ["a", "Owner"], ["l", "Labels"], ["e", "Edit the title and the description"], ["m", "Comment"], ["j", "Next ticket"], ["k", "Previous ticket"]]],
  ["Decisions", [["1", "Choose an option, up to 9"], ["h", "Later"]]],
  ["Workflows", [["a", "Write a request"], ["e", "Start from an example"], ["u", "Open a file"], ["o", "Turn on or off"], ["n", "Open in n8n"], ["mod-enter", "Run"], ["t", "Test"], ["h", "Past runs"],
    ["mod-s", "Save to n8n"], ["mod-z", "Undo"], ["mod-shift-z", "Redo"]]],
  ["Workflow drawing", [["left", "Choose a step, with any arrow"], ["shift-left", "Move the step, with any arrow"], ["enter", "Open the step"], ["c", "Connect the step to another"],
    ["d", "Turn the step off or on"], ["delete", "Remove the step or the link"], ["1", "Show everything"], ["0", "Actual size"], ["+", "Zoom in"], ["-", "Zoom out"]]],
  ["Editor", [["mod-s", "Save"], ["mod-f", "Find"], ["mod-g", "Go to line"], ["f3", "Next match"], ["shift-f3", "Previous match"]]],
];
// As in the file reader, bring a one-pixel marker into view at the new edge of the page.
function scrollShortcuts(view, key, cx) {
  if (view.section !== "keyboard") return false;
  const scroll = view.pageScroll, height = scroll.viewport_size().height, end = scroll.content_size().height - height;
  if (end <= 0) return false;
  const page = Math.max(1, height - 40), by = { pageup: -page, pagedown: page, home: -Infinity, end: Infinity }[key];
  const to = Math.max(0, Math.min(scroll.offset().y + by, end));
  view.shortcutStop = by > 0 ? to + height - 1 : to;
  view.directorFocus.get("s-body")?.focus();
  scroll.scroll_to_item(view.shortcutRows);
  cx.notify();
}
function keyboard(_view, t) {
  const caps = chord => chord.split(" ").flatMap((step, i) => [...i ? [text(t, "then", "small", t.muted)] : [], keycap(t, step)]);
  return { about: "In a terminal, every key goes to the program that runs there.", parts: SHORTCUTS.map(([title, keys]) => group(t, title, keys.map(([chord, label, other]) =>
    line(16).w_full().h(36).child(text(t, label, "control", t.text).flex_1().min_w(0).truncate())
      .child(line(6).flex_none().children(caps(chord)).when(other, el => el.child(text(t, "or", "small", t.muted)).children(caps(other)))))) )};
}

// ── Changelog ──
// Release notes are plain text. Keep code literal and show only a link's label.
const releaseText = entry => String(entry).replace(/`([^`]+)`|\*\*([^*]+)\*\*|\[([^\[\]]+)\]\([^)]+\)/g,
  (_, code, bold, label) => code ?? bold ?? label);

function changelog(view, t) {
  const releases = updates.releases || [], installed = releases.findIndex(release => release.installed), version = view.versionInfo(), parts = [];
  const notice = updates.space === view.spaceId && updates.notice;
  const block = release => v_flex().w_full().gap(8).py(16)
    .child(line(8).child(text(t, `v${release.version}`, "body", t.text).font_medium()).child(text(t, releaseDate(release.date), "small", t.muted))
      .when(release.installed || release.new, el => el.child(text(t, release.installed ? "Installed" : "New", "small", release.installed ? t.secondary : t.working))))
    .children(release.entries.map(entry => line(10).items_start().child(line(0).flex_none().h(22).child(div().size(4).rounded_full().bg(t.muted)))
      .child(text(t, releaseText(entry), "body", t.text).flex_1().min_w(0).whitespace_normal())));
  parts.push(line(8).child(button(t, view, "s-remove", "Remove Director…", () => view.removeDirector(), "danger"))
    .child(text(t, "Review what to keep on this computer.", "small", t.muted).flex_1().min_w(0).whitespace_normal()));
  if (notice) parts.push(note(t, notice, updates.failed ? t.danger : t.secondary));
  if (!releases.length) parts.push(note(t, updates.loading ? "Loading…" : updates.releasesFailed ? "Cannot load release notes. Check for updates to retry." : "No release notes available."));
  else {
    const at = installed >= 0 ? installed + 1 : releases.length, recent = releases.slice(0, at), older = releases.slice(at);
    parts.push(settingRows(t, null, recent.map(block)));
    if (older.length) parts.push([groupHeader(t, view, "s-older", { label: "Older releases", count: older.length, open: Boolean(view.showOlder), onToggle: (_, cx) => { view.showOlder = !view.showOlder; cx.notify(); } }),
      ...view.showOlder ? settingRows(t, null, older.map(block)) : []]);
  }
  parts.push(line(4).flex_wrap().ml(-8).children(CHANGELOG_LINKS.map(({ id, label, url }) => smallButton(t, view, id, label, (_, cx) => cx.open_url(url), "ghost", null, { tip: url }))));
  return { about: version && div().id("s-version").tooltip(version.tip).child(data(t, version.label.replace(/\b([\da-f]{7})[\da-f]{33}\b/, "$1"), 12).text_color(t.muted).truncate()), action: view.updateButton(t), wide: true, parts };
}

// ── The dialog ──
const PAGES = { general, lead: techLead, autonomy, a2a: a2aPage, requests, automation, dev: devTeam, agents: agentsPage, startup, disk: diskPage, addons: addonsPage, keyboard, changelog,
  appearance: (view, t) => ({ parts: [group(t, null, [accentRow(view, t), layoutRow(view, t)])] }) };
const NEEDS_FILE = ["general", "lead", "autonomy", "a2a", "requests", "automation", "dev", "agents", "startup", "disk"], NEEDS_AGENTS = ["dev", "agents"];

function sectionPage(view, t, cx) {
  const key = view.section, blocked = NEEDS_FILE.includes(key) && (view.settingsError || (!view.draft && "loading"))
    || (NEEDS_AGENTS.includes(key) && !view.engines && (view.enginesError || "loading"));
  if (blocked) return { parts: [blocked === "loading" ? note(t, NEEDS_AGENTS.includes(key) && view.draft ? "Loading agents…" : "Loading…") : problemRow(view, t, blocked)] };
  return PAGES[key](view, t, cx);
}
// One tab stop for the whole list, like radio buttons: the arrows change the section.
function sectionList(view, t) {
  const go = (key, cx) => openSection(view, cx, key), names = sectionKeys(), at = names.indexOf(view.section);
  const keys = (e, cx) => {
    const next = { up: at - 1, down: at + 1, home: 0, end: names.length - 1 }[e.key];
    if (next == null) return;
    cx.stop_propagation();
    if (names[next]) go(names[next], cx);
  };
  return v_flex().id("s-sections").role("tab_list").flex_none().w(NAV).h_full().min_h(0).overflow_y_scroll().bg(t.backdrop).rounded_bl(radius.dialog - 1).border_r_1().border_color(t.divider).px(8).py(12).gap(12)
    .children(sections().map(([title, items]) => v_flex().w_full().gap(1)
      .child(text(t, title, "small", t.muted).font_medium().mx(8).pb(4).mb(4).border_b_1().border_color(t.divider))
      .children(items.map(([key, label]) => {
        const on = key === view.section;
        return line(0).id("s-section-" + key).relative().w_full().h(28).px(8).rounded(radius.action).cursor_pointer().role("tab").aria_selected(on).accessibility_label(label)
          .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover))).on_click((_, cx) => go(key, cx))
          .child(text(t, label, "control", on ? t.text : t.secondary).font_medium())
          .when(on, el => el.child(focusKey(t, view, "s-section", () => {}, label, { role: "tab", keys })));
      }))));
}
// Every page and every row by its words. Choosing one opens its page.
function settingSearch(view, t, narrow) {
  const items = (find = findable()) => sections().flatMap(([title, list]) => list.flatMap(([key, name]) => [{ id: key, key, label: name, hint: title }, ...(find[key] || []).map(label => ({ id: `${key} ${label}`, key, label, hint: name }))]));
  return menu(t, view, "s-find", { label: "Search settings", items, search: true, anchor: "right", width: 360, onPick: (item, cx) => openSection(view, cx, item.key),
    trigger: (toggle, open) => narrow ? iconButton(t, view, "s-find", uiIcon(t, "search"), "Search settings (/)", toggle, { small: true, active: open })
      : button(t, view, "s-find", "", toggle, "secondary", uiIcon(t, "search", buttonSize.smallIcon, t.muted), { small: true }).w(200).justify_start().accessibility_label("Search settings")
        .child(text(t, "Search settings", "control", t.muted).flex_1().min_w(0).truncate()).child(keycap(t, "/")) });
}
export function renderSettings(view, t, cx) {
  const zoom = settings().zoom || 1, width = view.sw ? view.sw / zoom : 960, narrow = width < NARROW;
  Object.assign(view, { pageWidth: width - (narrow ? 0 : NAV), pageNarrow: width - (narrow ? 0 : NAV) < 560 });
  const head = line(8).id("s-head").flex_none().h(44).pl(16).pr(8).border_b_1().border_color(t.divider)
    .child(text(t, "Settings", "control", t.text).font_medium().flex_none()).child(div().flex_1())
    .when(narrow, el => el.child(select(t, view, "s-section", { label: "Section", value: view.section, width: 160, anchor: "right", search: false,
      items: sections().flatMap(([title, items]) => [{ heading: title }, ...items.map(([id, label]) => ({ id, label }))]), onPick: (item, cx) => openSection(view, cx, item.id) })))
    .child(settingSearch(view, t, narrow))
    .child(iconButton(t, view, "s-close", uiIcon(t, "close"), "Close (Esc)", () => closeOverlay((props() || {}).overlay), { small: true }));
  if (view.draft && !view.settingsError) view.syncModelChoices(cx, view.draft);
  if (view.engines) known.engines.set(view.folder(), view.engines);
  if (view.accounts) known.accounts = view.accounts;
  const content = v_flex().flex_1().min_w(0).min_h(0);
  if (view.section === "connections") content.child(view.connections.render(t, cx));
  else if (view.section === "agents" && view.agentsPart?.view) content.child(view.agentsPart.render(t, cx));
  else {
    const page = sectionPage(view, t, cx), pad = view.pageNarrow ? 16 : 32;
    const top = v_flex().w_full().gap(12)
      .when(page.back, el => el.child(line(0).child(smallButton(t, view, "s-back", page.back[0], (_, cx) => page.back[1](cx), "ghost", uiIcon(t, "back", buttonSize.smallIcon), { tip: "Back (Esc)" }).ml(-8))))
      .child(line(12).w_full().items_start().when(page.icon, el => el.child(line(0).h(28).flex_none().child(page.icon)))
        .child(v_flex().flex_1().min_w(0).gap(4).child(text(t, page.title || sectionName[view.section], "title", t.text).font_semibold().whitespace_normal()).children([scopeLine(view, t, page.mixed)].filter(Boolean))
          .when(page.about, el => el.child(typeof page.about === "string" ? div().id("s-about").when(page.tip, el => el.tooltip(page.tip)).child(text(t, page.about, "control", t.secondary).whitespace_normal()) : page.about)))
        .when(page.action, el => el.child(div().flex_none().child(page.action))));
    content.when(view.reloadError, el => el.child(line(0).id("s-reload").flex_none().px(pad).py(8).border_b_1().border_color(t.divider).role("alert")
        .child(caution(t, view.reloadError?.replace(/^Lead paused\. /, "").replace(/\.$/, "") + ". Retrying…"))))
      .child(scrollPage("s-body", view.pageScroll, [top, ...page.parts], { max: PAGE, pad }).when(view.section === "keyboard", el => {
        view.directorDrawn.add("s-body");
        const focus = view.directorFocus.get("s-body");
        view.shortcutRows = 1 + page.parts.flat().length;
        return el.relative().tab_index(0).role("group").accessibility_label("Keyboard shortcuts")
          .when(focus, el => el.track_focus(focus)).focus(s => s.border_2().border_color(t.action))
          .child(div().absolute().left(0).top(view.shortcutStop).w(1).h(1));
      }))
      .when(page.foot, el => el.child(page.foot));
  }
  const root = dialogBox(t, v_flex().id("director-settings")).size_full().min_h(0).overflow_hidden().bg(t.panel).text_color(t.text).text_size(t.type.control)
    .on_size_change((s, cx) => {
      if (Math.abs((view.sw || 0) - s.width) > 4 || Math.abs((view.sh || 0) - s.height) > 4) { view.sw = s.width; view.sh = s.height; cx.notify(); }
    }).child(head).child(h_flex().flex_1().min_h(0).items_stretch().when(!narrow, el => el.child(sectionList(view, t))).child(content));
  // No stop itself, but with a place in the order: the first Tab goes to the first button here, not to the window behind.
  return escapeMenus(view.keys.root(root), [view, partOf(view)], backOf(view)).tab_index(0).tab_stop(false);
}
