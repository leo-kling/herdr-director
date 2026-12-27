// What the cockpit's files share: names, settings values, small formatters, and calls to the bundled commands.
// Never import main.js or a screen (shell.js, overview.js, settings.js, dialogs.js) here.
import { usageLimits } from "./terms.js";
import { exec, home, appHome, readTextFile, shared, setShared } from "herdr";
import { lostJob, validDevSlug } from "./director.js";
import { TicketsPart } from "./tickets.js";
import { acpDefaults } from "./agents.js";
import { READ, parseWorktrees } from "./gitstat.js";

export const MOD = "director";
export const TAB_NAME = "Director";
export const HEAD = { lead: "Tech lead", feed: "Dev team" };
// Copies of this source share a module. Only the main copy owns the live data for a space.
export const live = new Map();
// What the two headers tell the bar, by space. leadW: width of the lead's column. devs: the pane whose list of devs is ready.
const heads = new Map();
export const headState = view => heads.get(view.spaceId) || heads.set(view.spaceId, {}).get(view.spaceId);
export const localTerminal = (t) => t?.state === "live" && !t.machine && t.address && !t.address.includes("/");
export const unverified = "Unverified panes. Wait for reconnection or reset the layout.";
// Herdr builds every object of these lists again at each call, and one turn of a timer asks many times: one reading does for all of it.
const seen = new Map();
export const forget = () => seen.clear();
export function once(read) {
  if (!seen.size) Promise.resolve().then(forget);
  if (!seen.has(read)) seen.set(read, read());
  return seen.get(read);
}
export const redraw = () => setShared("director.rev", (Number(shared("director.rev")) || 0) + 1);
export const isHead = (p) => p?.mod === MOD && Object.values(HEAD).includes(p?.name);
export const FILES_NAME = "Inspector";              // the Files column pane (recognised by its name, like the headers)
export const isFiles = (p) => p?.mod === MOD && [FILES_NAME, "Director files"].includes(p.name);
export const BOARD_TITLE = "Director Board";
export const decisionCount = tickets => tickets?.error ? "!"
  : tickets?.items ? TicketsPart.decisionCount(tickets.items.flatMap(t => t.decisions || [])) : null;
export const openCount = tickets => tickets?.error ? "!" : tickets?.open?.length ?? "…";

// Match Files' main checkout, including spaces opened inside a linked worktree.
export async function projectWorktrees(folder) {
  const wt = await exec("env", ["LC_ALL=C", "git", ...READ, "worktree", "list", "--porcelain"], { cwd: folder, timeout: 10000 });
  if (wt.code !== 0 && /not a git repository/i.test(wt.stderr)) return [];
  const list = wt.code === 0 ? parseWorktrees(wt.stdout).filter(w => !w.bare && !w.prunable) : [];
  if (!list.length) throw new Error(wt.stderr?.trim() || "Cannot find the main checkout");
  return list;
}
export const ROLE = "director.role", TASK = "director.task", PROJECT = "director.project", ENGINE = "director.engine";
export const outsideGit = "This folder is not a Git repository. Open a project folder or choose Start anyway.";
export const LEAD_ENGINES = ["claude", "codex"];           // offered as lead; their accounts are folders
// In order of autonomy: the index is the permission rank. icon: a drawing in brand/, never fast-forward, which says that a
// session runs commands without asking. alone: the lead acts without the user, so modeIcon draws it in amber.
// said: the end of a sentence that starts with the label.
export const INTEGRATIONS = [
  { value: "merge", label: "Local", icon: "laptop", said: "the lead pushes only when you ask", tip: "The lead merges reviewed work locally when checks pass and reports what remains unpushed. It never prompts for a push and pushes only on request.",
    branchTip: "The lead keeps reviewed work on a local feature branch per ticket. It never prompts for a push and pushes only on request.",
    prTip: "When you ask for a push, it also opens the PR/MR.", draftTip: "When you ask for a push, it also opens the PR/MR as a draft." },
  { value: "ask", label: "Ask", icon: "ask", said: "the lead asks you before it pushes", tip: "The lead merges reviewed work locally when checks pass, then asks before pushing.",
    branchTip: "The lead puts each ticket's reviewed work on a feature branch and asks before pushing it.",
    prTip: "With the push, it opens the PR/MR.",
    draftTip: "The lead asks before it pushes a ticket's feature branch. It then opens the PR/MR as a draft and goes on there." },
  { value: "push", label: "Auto push", icon: "auto-push", alone: true, said: "reviewed work is pushed when checks pass", tip: "The lead merges reviewed work and pushes the branch when checks pass.",
    branchTip: "The lead puts each ticket's reviewed work on a feature branch and pushes it when checks pass.",
    prTip: "It also opens the PR/MR.",
    draftTip: "The lead pushes a feature branch per ticket from the start. It opens the PR/MR as a draft and goes on there." },
];
// lead.pr_open: when a PR/MR of Director opens. Only means something with Branches and Open PR/MR.
export const PR_OPEN = [{ value: "draft", label: "As a draft, from the start", hint: "The work goes on in the PR/MR, where you can follow it. The lead marks it as ready at the end." },
  { value: "ready", label: "Once finished", hint: "The PR/MR opens when the work is reviewed and the checks pass." }];
export const openOf = lead => lead.pr_open === "ready" ? "ready" : "draft";
export const integrationOf = lead => INTEGRATIONS.find(level => level.value === lead.integration) || INTEGRATIONS[1];
export const integrationTip = (level, lead) => !lead.branches ? level.tip
  : !lead.merge_requests ? level.branchTip : openOf(lead) === "ready" ? `${level.branchTip} ${level.prTip}`
  : level.value === "merge" ? `${level.branchTip} ${level.draftTip}` : level.draftTip;
export const integrationName = (level, lead) => level.label + (!lead.branches ? "" : lead.merge_requests ? " + PR" : " + Branches");
export const DECISION_PRESETS = [
  { label: "Cautious", icon: "hand", hint: "The lead asks you before it decides anything on its list.", enabled: () => false },
  { label: "Product", icon: "box", hint: "The lead makes the product choices and asks you about the rest.", enabled: key => key === "product" },
  { label: "Free", icon: "free", alone: true, hint: "The lead decides everything, sensitive actions included.", enabled: () => true },
];
export const LEAD_DECISIONS = [
  { key: "product", label: "Product choices", tip: "Choose visible behavior and scope within your request and record the choice in Decisions for you to revert." },
  { key: "conflicts", label: "Merge conflicts", tip: "Ask the dev to rebase on conflict or rebase unpublished dev commits directly." },
  { key: "missing_checks", label: "Checks that cannot run", tip: "Integrate if all runnable checks pass and record any checks that could not run locally on the ticket." },
  { key: "investigations", label: "Implement investigations", tip: "Implement the lead’s recommendation without waiting for you to click Implement." },
  { key: "closures", label: "Canceled or closed work", tip: "If closed or canceled before merge, stop the dev, keep the worktree and unmerged branch and record the outcome." },
  { key: "dependencies", label: "Canceled dependencies", tip: "Drop the canceled dependency or adjust the scope of the waiting ticket." },
  { key: "scope", label: "Ambiguous scope", tip: "Choose and record the narrowest interpretation that satisfies your request." },
  { key: "repo_changes", label: "Files, CI, migrations and dependencies", tip: "Delete repo files or user data, edit migrations, CI, workflows, manifests or lockfiles, or add dependencies. Flag each change on the ticket. Sensitive permissions still apply." },
  { key: "followups", label: "Run its own follow-ups", tip: "Move tickets the lead creates to todo and complete them, leaving your backlog untouched." },
  { key: "issues", label: "Start work on issues", tip: "Start on what an issue asks for without waiting for your yes." },
  { key: "secrets", sensitive: true, label: "Secrets and credentials", tip: "Create, change or use tokens, keys or accounts." },
  { key: "money", sensitive: true, label: "Spending", tip: "Use paid APIs, spend on cloud services or run jobs well beyond the requested effort." },
  { key: "external_data", sensitive: true, label: "Data outside the repo", tip: "Delete data outside the repo or run migrations on shared databases." },
  { key: "git_history", sensitive: true, label: "Git history", tip: "Force push, rebase pushed commits or delete remote branches." },
  { key: "public", sensitive: true, label: "Public actions", tip: "Publish, deploy to production, post or open issues and pull requests on other repos." },
  { key: "pull_requests", sensitive: true, label: "Merge or refuse PR/MR from others", tip: "Choose alone what happens to a PR/MR that somebody else opened. It never merges one with a conflict, or with checks that fail. Without any checks in the project, it asks you." },
];
export const decisionEnabled = (lead, key) => object(lead.decisions) && lead.decisions[key] === true;
// The preset that the switches make, else Custom, which goes alone once it allows a sensitive decision.
export function decisionLevel(lead) {
  const on = LEAD_DECISIONS.filter(d => decisionEnabled(lead, d.key)), alone = on.some(d => d.sensitive);
  return DECISION_PRESETS.find(preset => LEAD_DECISIONS.every(d => preset.enabled(d.key) === on.includes(d)))
    || { label: "Custom", icon: "checklist", alone, hint: `${on.length} of ${LEAD_DECISIONS.length} decisions${alone ? ", some of them sensitive" : ""}, without asking you.` };
}
// Both modes of the bar, one sentence a line.
export function autonomyTip(lead) {
  const push = integrationOf(lead), { label, hint } = decisionLevel(lead);
  const branch = lead.branches ? `, on a branch for each ticket${lead.merge_requests ? " with its PR/MR" : ""}` : "";
  return `${push.label}: ${push.said}${branch}\n${label}: ${hint[0].toLowerCase()}${hint.slice(1).replace(/\.$/, "")}`;
}

export const FULL_ENGINES = [...LEAD_ENGINES, "agy"];       // full dev support (agy: Antigravity CLI, one account)
export const validText = (value) => typeof value === "string" && Boolean(value.trim()) && !value.includes("\0");
export const validKey = (key) => validText(key) && key !== MOD;
export const fullEngine = (key) => FULL_ENGINES.includes(key);
export const leadEngine = (key) => LEAD_ENGINES.includes(key);
// lead/engines.json: one row per agent that can lead, read by director-dev too. Herdr cannot import JSON:
// until readLeads has run, only Claude Code and Codex are recognized.
// "acp:*" stands for every added agent. An ACP agent's pane only says director-acp: leads.json has its id, by terminal.
let leadRows = {}, acpLeads = {};
// The model of this computer is an added agent that never leads: with the playbook to read, each start would take it about two minutes.
export const LOCAL_MODEL = "acp:local-model"; // nor is it the default dev: a ticket or a teammate names it
export const leadRow = key => Object.hasOwn(leadRows, key) ? leadRows[key] : acpEngine(key) && key !== LOCAL_MODEL ? leadRows["acp:*"] : undefined;
export async function readLeads() {
  const read = async path => { try { return JSON.parse(await readTextFile(path)); } catch { return null; } };
  const [rows, registered] = await Promise.all([read(`${modDir()}/lead/engines.json`), read(`${settingsDir()}/leads.json`)]);
  if (object(rows)) leadRows = rows;
  acpLeads = Object.fromEntries(Object.entries(object(registered) ? registered : {})
    .filter(([, lead]) => acpEngine(lead?.engine) && !lead.ended_at).map(([terminal, lead]) => [terminal, lead.engine]));
}
export const acpEngine = (key) => String(key).startsWith("acp:"); // an agent added with director-agents
export const hasModel = (key) => fullEngine(key) || acpEngine(key); // Director sets its model, effort and permissions
export const changedPlaybookCopy = s => !s.current && s.version === s.current_version && /^\d+\.\d+\.\d+$/.test(s.version)
  ? `this lead read an older copy of the playbook (v${s.version}, changed since)` : "";
export let programs = new Map();
export function setPrograms(next) { programs = next; }
export const modDir = () => `${appHome()}/mods/director`;
export const toolPath = (name) => `${modDir()}/bin/${name}`;
export const interpreter = () => "python3"; // every bundled tool is a Python script (bin/*: #!/usr/bin/env python3)
// Started every few seconds: cached.py keeps their compiled code. While an update has not brought it yet, they start without it.
const REPEATED = ["director-status", "director-watch", "director-dev"];
export const tool = (name, args, timeout) => {
  const start = (...launcher) => exec(interpreter(name), [...launcher, toolPath(name), ...args], { timeout });
  return REPEATED.includes(name) ? start(`${modDir()}/cached.py`).then(r => r.code === 2 && /can't open file .*cached\.py/.test(r.stderr) ? start() : r) : start();
};

// The program that a setting needs for GitHub or GitLab and that does not answer: one line for Settings and the bar.
export function forgeTrouble(found) {
  const site = { gh: "GitHub", glab: "GitLab" }[found?.tool], why = { missing: "is not installed", "signed-out": "is not signed in" }[found?.why];
  return site && why ? `${found.tool} ${why}, so Director cannot follow ${site}. ${found.why === "missing" ? "Install it, then run" : "Run"} ${found.tool} auth login in a terminal.` : null;
}

export const issueTool = (...args) => exec("env", [`HERDR_APP_HOME=${appHome()}`, "python3", "-I",
  toolPath("director-issue"), ...args], { timeout: args[0] === "_check" ? 90000 : 4000 });
export async function issuePrefs(root) {
  const prefs = JSON.parse(await readTextFile(settingsDir() + "/auto-issue.json") ?? "{}");
  const entry = prefs.projects?.[root];
  const enabled = entry?.enabled === true && typeof entry.generation === "string" && !!entry.generation;
  return { enabled, status: enabled ? prefs.status : "Off" };
}
export async function modFault(root, site, error, engine) {
  // Operational errors (including cancellation, timeout and refusal) aren't programming faults.
  try {
    if (!["TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError"].includes(error?.name)
        || !root || !(await issuePrefs(root)).enabled) return;
    await issueTool("_mod", "--root", root, site, error.name, ...(["claude", "codex", "agy"].includes(engine) ? [engine] : []));
  } catch {} // Reporting is always best effort, and never reports itself.
}

const REPO_URL = "https://github.com/leo-kling/herdr-director";
export const CHANGELOG_LINKS = [
  { id: "s-github", label: "GitHub", url: REPO_URL },
  { id: "s-report", label: "Report a problem", url: REPO_URL + "/issues/new" },
  { id: "s-license", label: "MIT license", url: REPO_URL + "/blob/main/LICENSE" },
];

// One installation for all spaces. Keep the in-flight click across popup closes and mod reloads,
// but never persist an install request. Only the revision used to redraw the views goes to disk.
export const updates = globalThis[Symbol.for("director.updates")] ??= {};
// Each load of this module gets its own token. An apply started by an earlier copy cannot report back.
export const MODULE = {};

export async function updateTool(command, args = [], timeout = 60000) {
  const result = await tool("director-update", [command, ...args], timeout);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || `director-update ${command} failed`);
  return JSON.parse(result.stdout);
}

export async function loadChangelog(view) {
  const request = updates.loading = { owner: MODULE, view };
  let releases, failed = false;
  try {
    releases = (await updateTool("changelog")).releases;
  } catch { failed = true; } // The update action still works without release notes. Only the Changelog tab says so.
  if (updates.loading !== request) return;
  updates.loading = null;
  updates.releasesFailed = failed;
  updates.releases = Array.isArray(releases) ? releases.filter(r => r?.version && Array.isArray(r.entries)) : [];
  redraw();
}
export const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);

export const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/* The key of a project in each {path: {...}} table of a settings file: root itself, else the one that leads to it (a link, ~, a
 * slash at the end), as _root_entry in director-dev. Every reader and writer uses it: a second entry would hide the first.
 * tables[0] is that of state.json. Earlier versions wrote such a second entry there, with nothing but "open": the one that holds
 * settings comes first, and an exact one with only "open" joins it, so the next save writes one.
 * more: other paths to resolve in the same call. Only paths are resolved, never commands. */
export async function projectKeys(root, tables, more = []) {
  const settings = entry => object(entry) && Object.keys(entry).some(key => key !== "open");
  const others = (table, i) => object(table) && (!Object.hasOwn(table, root) || (i === 0 && object(table[root]) && !settings(table[root]))) ? Object.keys(table).filter(key => key !== root) : [];
  const paths = [...new Set([...tables.flatMap(others), ...more].filter(validText))], real = new Map();
  if (paths.length) {
    const r = await exec("python3", ["-I", "-c", `import json, os, sys
print(json.dumps([os.path.realpath(os.path.expanduser(p)) for p in sys.argv[1:]]))`, ...paths], { timeout: 10000 });
    if (r.code !== 0) throw new Error("Cannot resolve project folders");
    const dirs = JSON.parse(r.stdout);
    paths.forEach((path, i) => real.set(path, dirs[i]));
  }
  const keys = tables.map((table, i) => {
    const own = table?.[root], found = others(table, i).filter(key => real.get(key) === root);
    const key = (i === 0 ? found.find(key => settings(table[key])) : null) ?? (own ? null : found[0]);
    if (key && own) {
      table[key] = { ...table[key], ...own };
      delete table[root];
    }
    return key ?? root;
  });
  return { keys, real };
}

export const norm = (p) => (p ?? "").replace(/\/+$/, "");
export const tilde = (p) => (p === "~" || p?.startsWith("~/") ? `${home()}${p.slice(1)}` : p);
export const cut = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
export const base = (f) => norm(f).split("/").pop() || f;
export const stateOf = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) || null;
export const devSlug = (d) => d.labels?.["director.slug"];
export const numberedTitle = (number, title) => number ? `Dev #${number} · ${title}` : title;
export const devNumber = (t, cards) => {
  const label = t.labels?.["director.number"];
  const number = label && TicketsPart.devNumber(label);
  const saved = cards?.numbers?.[t.labels?.["director.slug"]];
  if (number || !saved) return number;
  return TicketsPart.matchDev(saved, TicketsPart.liveDevs(cards.root, [t])) ? saved.number : null;
};
export const devLabel = (t, cards) => numberedTitle(devNumber(t, cards), t.labels?.[TASK] || t.name || t.address || "?");

export const concrete = value => validText(value) && !/^default( model)?$/i.test(value.trim()) ? value : "";
export const defaultChoice = value => value ? `Default (${value})` : "Default";
// Account defaults are shared by the dialog, bar and headers. Publish only a redraw, never account data.
const defaultsCache = new Map();
export function accountDefaults(view, cx, engine, account, refresh = false) {
  const dir = tilde(account) || "default", key = JSON.stringify([engine, dir]), now = Date.now();
  const cached = defaultsCache.get(key);
  if (!refresh && cached?.expires > now && !(cx && lostJob(cached, view))) return cached;
  if (acpEngine(engine)) return acpDefaults(engine);
  if (!cx || !fullEngine(engine)) return {};
  for (const [k, entry] of defaultsCache) if (entry.expires <= now) defaultsCache.delete(k);
  const entry = { ...cached, expires: now + 180000, view, settled: false };
  defaultsCache.set(key, entry);
  cx.spawn(async () => {
    try {
      // Match the launch fallback for a saved folder that has disappeared.
      const missing = dir !== "default" && (await exec("test", ["-d", dir], { timeout: 1000 })).code !== 0;
      const args = ["defaults", "--engine", engine, "--account", missing ? "default" : dir, "--json", "--no-identity"];
      const r = await tool("director-status", args, 5000);
      if (r.code !== 0) throw new Error();
      const result = JSON.parse(r.stdout);
      entry.modelId = concrete(result.model);
      entry.model = concrete(result.model_label) || entry.modelId;
      entry.modelSource = result.source?.model;
      entry.effortSource = result.source?.effort;
      entry.effort = concrete(result.effort);
      // Antigravity: one account and how it signed in (director-status shows only verified methods).
      entry.auth = validText(result.auth) ? result.auth : "";
      entry.accountLabel = validText(result.account?.label) ? result.account.label : "";
      entry.accountDir = result.account?.dir;
    } catch { entry.expires = Date.now() + 30000; }
    entry.settled = true;
    redraw();
  });
  return entry;
}
export const catalogKey = (engine, account) => JSON.stringify([engine, tilde(account) || "default"]);
export function modelNote(engine, catalog, selected) {
  const agy = engine === "agy";
  if (catalog.loading) return agy ? "Loading agy models…" : "Loading models…";
  if (catalog.source === "cached") return "Could not refresh agy models. Showing the cached list.";
  if (catalog.source === "fallback" || !catalog.models.length) {
    if (agy) return catalog.failed ? "Could not load agy models." : "No models returned by agy models.";
    return engine === "claude" && catalog.models.length
      ? "Claude catalog unavailable. Showing aliases and saved choices."
      : "Model catalog unavailable. Showing Default and saved choices.";
  }
  if (catalog.effortFallback && !Array.isArray(selected?.efforts))
    return "Effort levels unavailable. Showing fallback choices.";
  return agy ? "Models from agy models." : "Models from this account’s local catalog.";
}

export async function noteCommand(root, cmd, ...args) {
  const r = await tool("director-dev", [cmd, "--root", root, "--data", settingsDir(), ...args], 12000);
  if (r.code !== 0) throw new Error(r.stderr?.trim() || "Cannot access dev notes.");
  return r.stdout.trim();
}

export async function readNotes(directory, root, slug) {
  if (!validDevSlug(slug)) throw new Error("Invalid dev slug.");
  const text = await readTextFile(`${directory}/${slug}.json`);
  if (text === null) return [];
  const box = JSON.parse(text);
  if (box?.root !== root || box.slug !== slug || box.version !== 1 || !Array.isArray(box.notes)
      || box.notes.some((n, i) => n?.id !== i + 1 || !validText(n.text)
        || !["pending", "read", "done", "cancelled"].includes(n.state)))
    throw new Error("Cannot read dev notes.");
  return box.notes;
}

// A warning or a projected overrun is not a stopped session. A live report
// of work wins over old usage figures and over a ticket still marked review.
export function paneStatus(reported, st, ticket, terminal) {
  if (terminal === "disconnected" || reported === "disconnected") return "disconnected";
  if (terminal === "exited" || reported === "exited" || reported === "stopped") return "stopped";
  if (reported === "working") return "working";
  if (reported === "quota" || usageLimits(st?.limits).some(l => l.percent >= 100 && (!l.resets_at || l.resets_at * 1000 > Date.now()))) return "quota";
  if (["error", "starting", "queued"].includes(reported)) return reported;
  if (ticket?.waiting) return "external";
  if (reported === "blocked") return "blocked";
  if (ticket?.status === "review") return "review";
  return ["idle", "done"].includes(reported) ? "idle" : "unknown";
}

export const projectTags = { none: "None", work: "Work", personal: "Personal" };
export function projectTag(snapshot) {
  const tag = snapshot?.stateFile?.projects?.[snapshot.stateKey]?.tag;
  return tag === "work" || tag === "personal" ? tag : "none";
}
export const validDevLimit = n => Number.isSafeInteger(n) && n > 0;
export const launcherWarning = name => `${name} drops arguments. Forward "$@".`;

// The agent that runs in the pane (not its shell), if it can lead.
export const engineIn = (p) => {
  const k = p?.program?.key, a = p?.app;
  if (p?.program?.shell) return null;
  if (k === "claude" || a === "claude-code") return "claude";
  if (k === "codex" || a === "codex") return "codex";
  const found = Object.keys(leadRows).find(key => leadRows[key].apps.some(app => app === k || app === a));
  return (acpEngine(found) ? acpLeads[p.terminal] : found) ?? null;
};
export const BASIC_MODES = { yolo: "Auto-approve", safe: "Ask first" };
// An added agent decides itself what it asks, and some never do.
export const PASS_ON = "Pass on its questions";
export const settingsDir = () => `${appHome()}/data/director`;
export const awayActive = m => Boolean(m && m.stopped_at == null && m.until * 1000 > Date.now());
export const awayLimit = (limit, m) => awayActive(m) ? Math.min(limit || Infinity, m.max_concurrent) : limit;
