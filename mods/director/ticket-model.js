// Tickets without a view: read the board, sort and filter it, build and send changes, and the small
// pieces every ticket screen draws. The board and list are in tickets.js, the open ticket in ticket-page.js and the
// decisions in decisions.js. This file imports none of them.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { createHash } from "crypto";
import { exec, appHome, props, readTextFile, terminals } from "herdr";
import { agentIdentity, cachedPython, devEngine, devTerminalName, radius, shareWork, validDevSlug } from "./director.js";
import { acpName, isAcp, smallButton } from "./components.js";
import { openEditor } from "./editor.js";
import { ago, duration } from "./terms.js";

export const OWNERS = [["lead", "Lead"], ["dev", "Dev"], ["user", "You"]];
export const STATUSES = ["backlog", "todo", "doing", "blocked", "review", "done", "canceled"];
export const STATUS_LABEL = { backlog: "Backlog", todo: "To do", doing: "Doing", blocked: "Blocked", review: "In review", done: "Done", canceled: "Canceled" };
export const PRIORITIES = ["now", "high", "medium", "low"];
export const PRIORITY_LABEL = { now: "Now", high: "High", medium: "Medium", low: "Low", none: "No priority" };
export const closed = (status) => status === "done" || status === "canceled";
export const needsReason = (status) => status === "blocked" || status === "canceled";
const LIST_ORDER = { blocked: 0, review: 1, doing: 2, todo: 3, backlog: 4, done: 5, canceled: 5 };
const FULL_READ_MS = 30000;
export const message = (e) => String(e?.message ?? e).slice(0, 200);
const norm = (p) => String(p || "").replace(/\/+$/, "");
export const termState = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) || null;

export const overEstimate = ({ estimate_min, spent_min }) => estimate_min > 0 && spent_min > estimate_min;
// The time of a ticket at work, from director-ticket (pace). Once it is late, the new time stands beside the first one, which never changes.
const minutes = value => value > 0 ? value : 0;
export function estimateWords(ticket) {
  const { pace } = ticket, late = pace?.late > 0, now = late ? minutes(pace.total_min) : minutes(ticket.estimate_min), first = minutes(pace?.first_min ?? ticket.first_estimate?.min);
  if (!pace && overEstimate(ticket)) return `${duration(ticket.spent_min)} / ${duration(ticket.estimate_min)}`;
  return !now ? "" : first && first !== now ? `${duration(now)}, first ${duration(first)}` : duration(now);
}
export const isLate = ticket => ticket.pace ? ticket.pace.late > 0 : overEstimate(ticket);
export function leftWords({ pace }) {
  if (!Array.isArray(pace?.left_min)) return "";
  const [low, high] = pace.left_min;
  return !low ? `Under ${duration(high)} left` : low === high ? `About ${duration(low)} left` : high < 60 ? `${low} to ${high} min left` : `${duration(low)} to ${duration(high)} left`;
}
export const stepWords = ({ pace }) => !(pace?.steps > 0) ? "" : pace.text ? `Step ${pace.step} of ${pace.steps} · ${pace.text}` : `All ${pace.steps} steps done`;
// One plain line for the user, once a ticket takes two and a half times its estimate.
export const lateWords = ({ pace, estimate_why: why }) => !(pace?.late > 2) ? "" : typeof why?.text === "string" && why.text ? `Takes much longer: ${why.text}` : "Takes much longer than planned";
export const commentRequired = (before, after) => before !== after && needsReason(after);
// When the file has a moment in whole seconds and the view in milliseconds.
export const writtenSince = (at, ms) => Date.parse(at) >= ms - 1000;
export function commentError(text, before, after) {
  const comment = text.trim();
  if (!comment && commentRequired(before, after)) return `Add a comment to mark this ticket ${after}`;
  if (Array.from(comment).length > 4000) return "Keep the comment to 4000 characters or fewer";
  return null;
}

export const ticketProgress = ({ status, assignee, dev, dev_round = 1, progress, progress_by, progress_dev, progress_round }) =>
  (status === "doing" || status === "blocked") && assignee === "dev" && dev && dev === progress_dev
    && (progress_by === "dev" || progress_by === "lead") && progress_round === dev_round
    && Number.isFinite(progress) ? progress : null;

// Now, then by status and priority, then the order of the file, which is the lead's. Closed ones: the newest first.
export function sortTickets(items) {
  const rank = ticket => ["now", "high", "medium", "low"].indexOf(ticket.priority ?? "low") + (ticket.priority ? 0 : 1);
  return [...items].sort((a, b) => Number(b.priority === "now") - Number(a.priority === "now") || LIST_ORDER[a.status] - LIST_ORDER[b.status]
    || (closed(a.status) ? b.created_at.localeCompare(a.created_at) || Number(b.id.slice(2)) - Number(a.id.slice(2)) : rank(a) - rank(b)));
}

// Every change goes through director-ticket, which holds the project's ticket lock for the lead and the view
// alike. By absolute path through python3, so neither PATH nor a lost +x bit matters.
// The user's own actions, outside any checkout: only these are ever sent to the lead.
export const ticketQueue = () => `${appHome()}/data/director/ticket-queue.json`;

const changesTickets = ([command, action]) => !["board", "show", "report"].includes(command)
  && !(command === "decide" && action === "list");
let ticketWrites = 0;

export async function ticketCommand(args, run = exec) {
  let r;
  try { r = await cachedPython(run, appHome(), "director-ticket", args, { timeout: 15000 }); }
  finally { if (changesTickets(args)) ticketWrites++; } // even a failed command may have written
  if (r?.code === 0) return r.stdout;
  const error = new Error((r?.stderr || r?.stdout || `director-ticket exited ${r?.code}`).replace(/director-ticket: /g, "").trim());
  error.code = r?.code;
  throw error;
}

// When the CLI's whole minutes in doing next change. Same intervals as spent_min in director-ticket.
function nextMinute(ticket, now) {
  const history = Array.isArray(ticket.history) ? ticket.history : [];
  let start = Date.parse(ticket.created_at), paused = false, spent = 0;
  let doing = (history.find(e => e?.field === "status") ?? { from: ticket.status }).from === "doing";
  for (const e of history) {
    if (!["status", "paused", "resumed"].includes(e?.field)) continue;
    const at = Date.parse(e.at);
    if (doing && !paused) spent += Math.max(0, at - start) || 0;
    if (e.field === "status") doing = e.to === "doing";
    else paused = e.field === "paused";
    start = at;
  }
  return doing && !paused && now >= start ? now + 60000 - (spent + now - start) % 60000 : Infinity;
}

// Until when a board read at this time stays right if its files do not change. 0 when that cannot be told.
function boardUntil(board, files, now) {
  try {
    // A file that was cut or half written does not parse.
    const [store] = files.map(text => text === null ? null : JSON.parse(text));
    // No ticket file yet is as stable as an unchanged one. With tickets on the board, it appeared since.
    if (!store) return board.tickets.length ? 0 : now + FULL_READ_MS;
    const minute = Array.isArray(store) ? board.next_minute ?? Infinity
      : Math.min(...store.tickets.filter(t => t.status === "doing" && !t.paused_at).map(t => nextMinute(t, now)));
    const deferred = board.tickets.some(t => t.decisions?.some(d => d.status === "deferred"));
    return Math.min(now + FULL_READ_MS, minute, deferred ? new Date(now).setHours(24, 0, 0, 0) : Infinity);
  } catch { return 0; }
}

// Above the host's read limit compare a regular file's size and modification time, at full precision.
async function boardFileText(file) {
  try { return await readTextFile(file); }
  catch (error) {
    const r = await exec("python3", ["-IS", "-c", `import os, stat, sys
s = os.lstat(sys.argv[1])
if stat.S_ISREG(s.st_mode) and s.st_size > 1048576: print([s.st_size, s.st_mtime_ns])`, file], { timeout: 2000 });
    if (r?.code === 0 && r.stdout?.trim()) return r.stdout;
    throw error;
  }
}

// Every file the CLI's board command reads. null when one of them cannot be read.
async function boardFiles({ root, path }, queue) {
  try {
    const dir = queue ? queue.slice(0, queue.lastIndexOf("/")) : `${appHome()}/data/director`;
    const events = () => `${dir}/events/${createHash("sha256").update(root).digest("hex")}.json`;
    return await Promise.all([path, `${dir}/state.json`, ...(queue ? [queue, events()] : [])].map(boardFileText));
  } catch { return null; }
}

/* The CLI's board JSON text, shared by every view that asks for the same root and options.
 * The CLI runs only if one of its files changed, a displayed time is due, 30 seconds passed, a command
 * of this process wrote since, or a file cannot be read. */
const boards = new Map(), boardReads = new Map();
export function readBoard(root, { queue, done }, view, cx) {
  const args = ["board", "--root", root, ...(queue ? ["--queue", queue] : []), ...(done == null ? [] : ["--done", String(done)])];
  const key = JSON.stringify(args), writes = ticketWrites, entry = boards.get(key) ?? {};
  boards.set(key, entry);
  // A read started before a write can miss it: whoever asks later gets another one.
  if (entry.writes !== writes) boardReads.delete(key);
  entry.writes = writes;
  return shareWork(boardReads, key, view, cx, async () => {
    const now = Date.now(), last = entry.last;
    // The CLI resolves the main checkout, so the first read has no files to compare yet.
    const files = entry.place && await boardFiles(entry.place, queue);
    if (files && last?.writes === writes && now >= last.at && now < last.until
        && files.every((text, i) => text === last.files[i])) return last.text;
    entry.last = null;
    const text = await ticketCommand(args);
    let board = null;
    try { board = JSON.parse(text); } catch {} // the caller reports it
    entry.place = board?.path && board.root ? { root: board.root, path: board.path } : null;
    // The files were read first: a change during the command is seen by the next call.
    if (files && entry.place && writes === ticketWrites)
      entry.last = { files, text, at: now, until: boardUntil(board, files, now), writes };
    return text;
  });
}

// The CLI arguments for the user's change. A pause is queued only once its interrupt is settled.
export function saveArgs(root, id, changes, queue) {
  const by = ["--root", root, "--by", "user", "--json"];
  if (id && changes.ifRevision) by.push("--if-revision", changes.ifRevision);
  if (id && changes.ifStatus) by.push("--if-status", changes.ifStatus);
  if (changes.kind) by.push(`--kind=${changes.kind}`);
  if (changes.estimate_min !== undefined) by.push("--estimate", String(changes.estimate_min ?? "none"));
  if (changes.depends_on !== undefined) by.push(`--depends-on=${[changes.depends_on || []].flat().join(",") || "none"}`);
  if (changes.priority !== undefined) by.push("--priority", changes.priority || "none");
  // The color goes with the name, so a name that ends like a color or reads "none" stays a name.
  if (changes.labels?.length) for (const { name, color } of changes.labels) by.push(`--label=${name}:${color}`);
  else if (changes.labels) by.push("--label", "none");
  if (changes.comment) by.push(`--comment=${changes.comment}`);
  if (changes.member !== undefined) by.push(`--member=${changes.member || "none"}`);
  if (!id) {
    // The form always supplies its selection. Callers omitting status inherit the CLI default.
    if (changes.status != null) by.push(`--status=${changes.status}`);
    return ["add", ...by, `--detail=${changes.detail ?? ""}`, "--assignee", changes.assignee, "--queue", queue, "--", changes.title];
  }
  const args = ["set", id, ...by];
  if (changes.ci) {
    args.push(`--ci-revision=${changes.ci.revision}`);
    if (changes.ci.pr) args.push(`--ci-pr=${changes.ci.pr}`);
  }
  for (const field of ["title", "detail", "status", "assignee"])
    if (changes[field] != null) args.push(`--${field}=${changes[field]}`);
  if (changes.paused != null) args.push("--paused", changes.paused ? "yes" : "no");
  if (changes.paused !== true) args.push("--queue", queue);
  return args;
}

/* Saving one property at a time, for one ticket or several. The new value shows at once, over the last board read, until a
 * read that started after the command replaces it. Commands run one after the other in the order asked.
 * view: { root, error, readTicket(id), refresh(cx), tell({ text, action, failed }, cx), confirmChange(ids, patch, cx),
 * showFailed([{ id, reason }], cx) }, and changes and undoing kept here.
 * patch: status, priority, assignee with member, labels, estimate_min, depends_on, kind, title, detail, paused or ci. comment
 * is the reason that goes with a status, confirmed that the user let a live dev run on. */
const EMPTY = { detail: "", depends_on: [], labels: [], kind: "change" };
const valueOf = (ticket, key) => key === "paused" ? Boolean(ticket.paused_at)
  : key === "ci" ? { revision: ticket.ci?.revision ?? "", pr: ticket.ci?.pr ?? "" }
  : key === "labels" ? (Array.isArray(ticket.labels) ? ticket.labels : []).map(label => String(label?.name).toLowerCase())
  : ticket[key] ?? EMPTY[key] ?? null;
const sameValue = (key, a, b) => JSON.stringify(valueOf(a, key)) === JSON.stringify(valueOf(b, key));
const properties = patch => Object.keys(patch).filter(key => !["comment", "confirmed"].includes(key));

// The ticket once a change is made, with what director-ticket changes along with it.
export function changed(ticket, patch) {
  const { comment, confirmed, paused, ci, ...values } = patch, next = { ...ticket, ...values };
  const pause = on => { next.paused_at = on ? ticket.paused_at || new Date(Date.now()).toISOString() : null; };
  if (ci) next.ci = { ...ticket.ci, ...ci };
  if (paused != null) pause(paused);
  if (patch.priority === "now") {
    if (!patch.status && ["backlog", "blocked"].includes(ticket.status)) next.status = "todo";
    pause(false);
  }
  if (next.status === "backlog" || next.status === "blocked" || closed(next.status)) {
    pause(false);
    if (next.status !== "done" && ticket.priority === "now" && patch.priority === undefined) next.priority = null;
  }
  if (next.assignee !== "dev") next.member = null;
  return next;
}
export const shownTicket = (view, ticket) => (view.changes ?? []).reduce((shown, change) =>
  change.id === ticket.id ? changed(shown, change.patch) : shown, ticket);
// The properties still on their way, drawn muted.
export const savingKeys = (view, id) => new Set((view.changes ?? []).filter(c => c.id === id && !c.out).flatMap(c => properties(c.patch)));

// Closing a ticket does not stop its live dev: the user confirms that first.
export function keepsRunning(view, ticket, status) {
  return Boolean(closed(status) && !closed(ticket.status) && ticket.dev
    && devTerminal(ticket.dev, view.root, terminals(), ticket.dev_instance));
}

// Why a property cannot change, to say it before trying. null when it can.
export function changeRefused(ticket, patch) {
  if (closed(ticket.status) && patch.priority === "now") return "Reopen it before Force now";
  if (closed(ticket.status) && patch.paused != null) return "Reopen it before pausing or resuming it";
  if (patch.paused && ["backlog", "blocked"].includes(ticket.status)) return `A ${ticket.status} ticket cannot be paused`;
  if (patch.kind === "change" && investigationReview(ticket)) return "Use Implement to approve a change";
  return null;
}

const ownerName = (view, { assignee, member }) => assignee === "dev" && member
  ? view.teammate(member)?.name || member : OWNERS.find(([key]) => key === assignee)?.[1] ?? "someone";
const valueWords = (view, ticket, key) => key === "status" ? STATUS_LABEL[ticket.status]
  : key === "priority" ? PRIORITY_LABEL[ticket.priority ?? "none"] : ["assignee", "member"].includes(key) ? ownerName(view, ticket) : null;
const PROPERTY = { assignee: "owner", member: "owner", estimate_min: "estimate", depends_on: "dependencies", ci: "CI target", detail: "description" };
const propertyName = key => PROPERTY[key] ?? key;

function changeWords(view, count, id, patch) {
  const what = count === 1 ? id : `${count} tickets`, [key] = properties(patch), ticket = { ...patch };
  if (key === "status") return `${what} moved to ${STATUS_LABEL[patch.status]}`;
  if (key === "assignee" || key === "member") return `${what} assigned to ${ownerName(view, ticket)}`;
  if (key === "paused") return `${what} ${patch.paused ? "paused" : "resumed"}`;
  if (key === "priority") return patch.priority === "now" ? `${what} forced now` : `${what} set to ${patch.priority ? PRIORITY_LABEL[patch.priority].toLowerCase() + " priority" : "no priority"}`;
  return `${what}: ${propertyName(key)} changed`;
}

// "Mia changed T-6 to Review". Titles and descriptions changed by the lead are not in the history: never name a wrong author.
function movedWords(view, ticket, key) {
  const entry = (Array.isArray(ticket.history) ? ticket.history : []).findLast(e => e?.field === key);
  const by = entry && JSON.stringify(entry.to) === JSON.stringify(ticket[key] ?? null) ? entry.by : null;
  const who = by === "dev" ? ownerName(view, { assignee: "dev", member: ticket.member }) : by ? OWNERS.find(([k]) => k === by)?.[1] : null;
  const value = valueWords(view, ticket, key);
  return value ? `${who ?? "Someone"} changed ${ticket.id} to ${value}` : `${who ?? "Someone"} changed the ${propertyName(key)} of ${ticket.id}`;
}

// before: the values the user saw when choosing. seen: the whole ticket, for one that is not on the board. asked is the patch, or
// a function that makes it from the ticket, such as to add a label to the ones each ticket has.
export function changeTickets(view, ids, asked, cx, { seen } = {}) {
  if (view.error) return;
  const batch = { asked, patch: asked, changes: [], results: [] };
  for (const id of ids) {
    const read = seen ?? view.byId?.get(id);
    if (!read?.id) continue;
    const before = shownTicket(view, read), patch = typeof asked === "function" ? asked(before) : asked, refused = changeRefused(before, patch);
    batch.patch = patch;
    if (refused) batch.results.push({ id, error: new Error(refused) });
    else if (patch.comment || !properties(patch).every(key => sameValue(key, before, changed(before, patch))))
      batch.changes.push({ id, patch, before, batch,
        terminal: patch.paused ? devTerminal(before.dev, view.root, terminals(), before.dev_instance) : null });
  }
  if (!batch.changes.length && !batch.results.length) return;
  start(view, batch, cx);
}

function start(view, batch, cx) {
  batch.left = batch.changes.length;
  (view.changes ??= []).push(...batch.changes);
  view.undoing = null;
  cx.notify();
  if (!batch.left) return finish(view, batch, cx);
  sendChanges(view, cx);
}

function sendChanges(view, cx) {
  if (view.savingChanges) return;
  view.savingChanges = true;
  cx.spawn(async cx => {
    try {
      let change;
      while (change = view.changes.find(c => !c.out)) {
        let error = null;
        try { await saveChange(view, change); } catch (e) { error = e; }
        if (view.left) return; // closed meanwhile: the next Board goes on
        settle(view, change, error, cx);
      }
    } finally { view.savingChanges = false; }
  });
}

/* What a closed Board had still to write, by project. Herdr drops the answer that a closed view waits for, so the next Board of
 * the project goes on. The page of a ticket keeps titles and descriptions itself. */
const leftChanges = new Map();
export function leaveChanges(view) {
  const rest = (view.changes ?? []).filter(change => !change.out && change.patch.title === undefined && change.patch.detail === undefined);
  view.left = true;
  if (!rest.length) return;
  if (view.savingChanges && rest[0] === view.changes.find(change => !change.out)) rest[0].sent = true; // it may be written already
  leftChanges.set(view.root, [...leftChanges.get(view.root) ?? [], ...rest]);
}
export function takeChanges(view, cx) {
  const rest = leftChanges.get(view.root);
  if (!rest) return;
  leftChanges.delete(view.root);
  (view.changes ??= []).push(...rest);
  for (const change of rest) if (change.out) settle(view, change, null, cx); // answered while its Board was closing
  sendChanges(view, cx);
  cx.notify();
}

function settle(view, change, error, cx) {
  const { batch } = change, saved = Boolean(change.out);
  // Its text is safe now: the page of the ticket has nothing left to offer again.
  const kept = saved && view.kept?.get(change.id)?.unsaved;
  for (const key of kept ? Object.keys(kept) : []) if (kept[key] === change.patch[key]) delete kept[key];
  // The reason of a refused change is there when it is asked again.
  if (saved) view.unsaid?.delete(change.id);
  else if (change.patch.comment) (view.unsaid ??= new Map()).set(change.id, change.patch);
  if (!saved) {
    // What was asked on top of a refused value goes with it.
    const lost = view.changes.filter(c => c === change || (!c.out && c.id === change.id
      && properties(c.patch).some(key => properties(change.patch).includes(key))));
    view.changes = view.changes.filter(c => !lost.includes(c));
    for (const c of lost) if (c !== change) { c.batch.results.push({ id: c.id, dropped: true }); if (!--c.batch.left) finish(view, c.batch, cx); }
  }
  batch.results.push({ id: change.id, change, saved, error });
  if (!--batch.left) finish(view, batch, cx);
  view.refresh(cx);
  cx.notify();
}

function finish(view, batch, cx) {
  const { patch, results } = batch, saved = results.filter(r => r.saved), failed = results.filter(r => r.error);
  if (batch.undo) {
    const words = !failed.length ? "Change undone" : failed.every(r => r.error.code === 4)
      ? `${failed.map(r => r.id).join(", ")} changed since, so nothing was undone there` : `Not undone: ${message(failed[0].error)}`;
    return view.tell({ text: words, failed: failed.length > 0 }, cx);
  }
  if (!saved.length && !failed.length) return;
  if (failed.length === 1 && results.length === 1) {
    const [{ id, error }] = failed;
    if (error.confirm) return view.confirmChange([id], patch, cx);
    return view.tell({ text: error.current ? message(error) : saved.length ? message(error) : `${id} was not changed: ${message(error)}`, failed: true,
      ...(error.current && { action: { label: "Overwrite", run: cx => changeTickets(view, [id], batch.asked, cx, { seen: error.current }) } }) }, cx);
  }
  const left = saved.flatMap(r => r.change.out.unresolved_decisions ?? []);
  const words = (saved.length ? changeWords(view, saved.length, saved[0].id, patch) : "Nothing changed")
    + (failed.length ? ` · ${failed.length} failed` : "") + (left.length ? ` · Still unresolved: ${left.join(", ")}` : "");
  const undoing = failed.length ? null : undoBatch(saved.map(r => r.change));
  view.undoing = undoing;
  view.tell({ text: words, failed: failed.length > 0, action: failed.length
    ? { label: "Show", run: cx => view.showFailed(failed.map(r => ({ id: r.id, reason: message(r.error) })), cx) }
    : undoing && { label: "Undo", run: cx => { if (view.undoing === undoing) start(view, undoing, cx); } } }, cx);
}

/* The changes that put the previous values back, each with the revision its command returned: anything written since refuses it.
 * null when that would not restore the ticket exactly: Force now, a pause, a status that needs a reason, or a level or pause
 * that the change cleared too. A new round in either direction can also clear the work already recorded. */
function startsRound(before, next) {
  const statuses = [before.status, next.status], moved = before.status !== next.status;
  const restarts = moved && statuses.some(status => status === "todo" || status === "doing");
  if (restarts && before.progress != null && !before.steps?.length) return true;
  if (moved && statuses.includes("doing") && before.investigation_report) return true;
  return (before.steps?.some(step => step.done_at) || before.progress != null || before.estimate_why)
    && (before.assignee !== next.assignee || before.kind !== next.kind || (restarts && statuses.some(status => status === "review" || closed(status))));
}
function undoBatch(changes) {
  const batch = { undo: true, patch: {}, results: [], changes: [] };
  for (const { id, patch, before, out } of [...changes].reverse()) {
    const keys = properties(patch), next = changed(before, patch);
    const along = ["status", "priority", "paused"].filter(key => !keys.includes(key) && !sameValue(key, before, next));
    if (startsRound(before, next) || !out.revision || along.length || patch.priority === "now" || patch.paused != null || patch.ci
      || (keys.includes("priority") && before.priority === "now") || (keys.includes("status") && needsReason(before.status))) return null;
    const back = Object.fromEntries(keys.map(key => [key, before[key] ?? EMPTY[key] ?? null]));
    if (keys.includes("assignee") && back.assignee === "dev") back.member = before.member ?? null;
    batch.changes.push({ id, patch: back, before: next, batch, revision: out.revision, notify: out.notify });
  }
  return batch.changes.length ? batch : null;
}
// Once the lead picked up the message of a change, taking the change back would leave it with a wrong one.
export const canUndo = view => Boolean(view.undoing?.changes.every(({ id, notify }) => {
  const ticket = view.byId?.get(id);
  return !notify || !ticket || ticket.notify_rev !== notify.revision || ticket.notify_lead === notify.kind;
}));

// One change is one conditional set. After a lost race it is sent once more, unless the property itself moved.
async function saveChange(view, change) {
  const { id, patch, before, revision, terminal } = change, { confirmed, ...values } = patch, keys = properties(patch);
  const send = ifRevision => saveTicket(view.root, id, { ...values, ifRevision }, terminal, { onSaved: out => { change.out = out ?? {}; } });
  if (revision && !change.sent) return send(revision);
  let current = await view.readTicket(id);
  if (change.sent) {
    const written = keys.every(key => sameValue(key, current, changed(before, patch))) && (!patch.comment || current.comments?.some(c => c.text === patch.comment));
    if (written) {
      change.out = {};
      // Its dev was not interrupted yet, and the lead not told.
      if (patch.paused && current.notify_lead === "pause") await tellPause(view.root, id, { ...current, notify: { revision: current.notify_rev } }, patch, terminal);
      return;
    }
    if (revision) return send(revision);
  }
  for (let again = false; ; again = true) {
    const moved = keys.find(key => !sameValue(key, before, current));
    if (moved && !patch.comment && keys.every(key => sameValue(key, current, changed(before, patch)))) { change.out = {}; return; }
    if (moved) throw Object.assign(new Error(movedWords(view, current, moved)), { current });
    if (!confirmed && keepsRunning(view, current, patch.status)) throw Object.assign(new Error("Its dev is still running"), { confirm: true });
    change.before = current; // Undo must account for work done since the last Board read.
    try { return await send(current.revision); } catch (e) {
      if (e.code !== 4 || change.out) throw e;
      const latest = await view.readTicket(id);
      if (latest.revision === current.revision) throw e;
      if (again) throw new Error("it changed meanwhile, try again");
      current = latest;
    }
  }
}
// Call with what was saved when a board read started, once that read is on screen: it holds those values.
export const savedChanges = view => (view.changes ?? []).filter(change => change.out);
export function forgetChanges(view, seen) { if (view.changes) view.changes = view.changes.filter(change => !seen.includes(change)); }

// The terminal name alone is never proof of a dev's identity.
function projectSlug(d, root) {
  const labels = d.labels;
  return d.state === "live" && !d.machine && d.address && !d.address.includes("/")
    && labels?.["director.role"] === "dev" && labels["director.project"] && norm(labels["director.project"]) === norm(root)
    && labels["director.task"] && labels["director.slug"];
}

// Snapshot the address and launch at the click, before the asynchronous save.
export function devTerminal(dev, root, list = terminals(), instance) {
  if (!validDevSlug(dev)) return null;
  const match = matchDev({ dev, dev_instance: instance }, liveDevs(root, list));
  return match && match.name === devTerminalName(dev) ? match : null;
}

// After saving the pause, interrupt only the same terminal, still that ticket's dev, still working.
async function interruptPaused(expected, dev, roots, { list = terminals, run = exec } = {}) {
  if (!dev || !expected) return "not-running";
  const all = list(), now = all.find((t) => t.address === expected.address);
  if (!now || now.state !== "live") return "not-running";
  const root = roots[0], match = devTerminal(dev, root, all, expected.instance);
  if (!match || match.address !== expected.address || match.slug !== expected.slug
    || match.instance !== expected.instance || match.created !== expected.created
    || roots.some(r => r && norm(r) !== norm(root))) return "unverified";
  if (termState(now) !== "working") return "not-working";
  const r = await run("hc", ["interrupt", now.address]).catch(() => null);
  return r?.code === 0 ? "interrupted" : "failed";
}

export async function saveTicket(root, id, changes, expected, deps = {}) {
  const run = deps.run || exec, queue = ticketQueue();
  const out = JSON.parse(await ticketCommand(saveArgs(root, id, changes, queue), run));
  // The edit (including any comment) is committed even if the interrupt or enqueue fails.
  deps.onSaved?.(out);
  if (changes.paused === true && out?.notify?.kind === "pause") await tellPause(root, id, out, changes, expected, deps);
}
async function tellPause(root, id, out, changes, expected, deps = {}) {
  const run = deps.run || exec, queue = ticketQueue(), outcome = out.dev_instance && expected && out.dev_instance !== expected.instance ? "unverified"
    : await interruptPaused(expected, out.dev, [root, out.root], { list: deps.list || terminals, run });
  try {
    await ticketCommand(["enqueue", id, "--root", root, "--kind", "pause", "--revision", String(out.notify.revision),
      "--outcome", outcome, "--queue", queue, ...(changes.comment ? [`--comment=${changes.comment}`] : [])], run);
  } catch (e) {
    if (e.code !== 4) throw new Error(`${id} paused, but the lead could not be told: ${message(e)}`);
  }
  if (outcome === "failed") throw new Error(`${id} paused, but its dev could not be interrupted: it may still be working`);
  if (outcome === "unverified") throw new Error(`${id} paused; its dev's terminal changed, so nothing was interrupted`);
}

export function watchLabel(watch) {
  if (watch.error) return "Event queue unavailable";
  const pending = `${watch.pending} pending event${watch.pending === 1 ? "" : "s"}`;
  const last = watch.last_woken ? " · lead woken " + ago(watch.last_woken * 1000) : "";
  return (watch.enabled ? "" : "Wake off · ") + pending + last;
}

// A later comment can follow the reason. Fall back to it until the full ticket is read.
// Why it is blocked: the comment sent with that change, not the last one. ticket: a whole one, with its history.
export function blockedReason(ticket) {
  const change = ticket.history?.findLast(e => e?.field === "status" && e.to === "blocked");
  return ticket.comments?.find(c => c.at === (change?.at || ticket.created_at))?.text;
}
export const reasonText = (ticket, view) => view.reasons.get(ticket.id)?.text || ticket.comments?.at(-1)?.text;

export function ticketDev(t, ticket, live, view) {
  const slug = ticket?.dev;
  const terminal = matchDev(ticket, live);
  const number = devNumber(terminal?.number) ?? devNumber(ticket?.dev_number);
  const label = number ? `Dev #${number}` : null;
  const starting = slug && !terminal && view.starting(ticket);
  const state = terminal ? terminal.state || "unknown" : starting ? "starting" : "stopped";
  const working = state === "working", task = terminal?.task;
  const last = slug ? `${label || "Dev"} · ${slug} · ${state}` + (task && task !== slug ? `\n${task}` : "")
    : ticket?.status === "review" && ticket.assignee === "dev" ? `${label || "Dev"} · stopped` : label;
  const member = view.teammate(terminal ? terminal.member : ticket?.assignee === "dev" && ticket.member);
  const activity = ticket?.activity;
  let lead, stale, minutes;
  if (!working && activity?.by === "lead" && ["preparing", "reviewing", "integrating", "fixing"].includes(activity.phase)) {
    const at = Date.parse(activity.at);
    minutes = Math.floor((Date.now() - at) / 60000);
    if (minutes >= 0) {
      stale = minutes >= 30;
      lead = `Lead · ${activity.phase}${stale ? "?" : ""}`;
      // Activity does not change updated_at. Redraw at expiry and as the tooltip ages.
      view.nextDevDeadline = Math.min(view.nextDevDeadline, at + (stale ? minutes + 1 : 30) * 60000);
    }
  }
  const owner = OWNERS.find(([key]) => key === ticket?.assignee)?.[1];
  const now = working ? label || "Dev" : lead && !stale ? lead : "unknown";
  const tip = [`Owner: ${owner}`, member && `Teammate: ${[member.name, member.role].filter(Boolean).join(" · ")}`, `Now: ${now}`, stale && `${lead} · set ${minutes} min ago`,
    last && (terminal || !label ? `Last dev: ${last}` : `last: ${last}`),
    terminal && `Engine: ${isAcp(terminal.engine) ? acpName(terminal.engine) : agentIdentity(t, terminal.engine).name}`].filter(Boolean).join("\n");
  const mismatch = working && ticket.assignee !== "dev";
  const held = working && Boolean(ticket.paused_at || ticket.waiting_on?.length || ticket.status === "blocked");
  return { terminal, member, number, label, tip, owner, working, lead, stale, mismatch, held,
    dim: terminal ? state === "unknown" : Boolean(slug || label || ticket?.status === "review") };
}

// A pending notification the user did not make in this Herdr (it came with the project files): never sent.
export const notSent = (ticket) => Boolean(ticket.notify_lead) && ticket.notify_queued === false;

const pendingClose = (ticket) => !notSent(ticket) && (ticket.status === "done" && ticket.notify_lead === "close"
  || ticket.status === "canceled" && ticket.notify_lead === "cancel");

export function listTickets(items, showDone) {
  // Keep a newly closed ticket visible until the lead picks up its wrap-up.
  return showDone ? items : items.filter((item) => !closed(item.status) || pendingClose(item));
}

export const expectsDev = ticket => ticket.status === "doing" && ticket.assignee === "dev" && !ticket.paused_at && ticket.dev;

export function queuedRequest(ticket) {
  if (closed(ticket.status)) return pendingClose(ticket) ? "Waiting for the lead to wrap it up" : null;
  return !ticket.paused_at && ticket.notify_queued && ["new", "now", "reopen", "implement"].includes(ticket.notify_lead)
    ? "Waiting for the lead to pick it up" : null;
}

export const investigationReview = ticket => ticket?.kind === "investigation" && ticket.status === "review";

export const fieldLabel = field => ({ estimate_min: "estimate", depends_on: "dependencies",
  "ci.revision": "CI revision", "ci.pr": "CI pull request", member: "teammate" })[field] || field;

export function ciBadge(t, ticket, location) {
  const ci = ticket.ci, failed = ci.state === "failed", passed = ci.state === "passed";
  const label = failed ? "CI failed" : passed ? "CI passed" : ci.state === "pending" ? "CI pending" : "CI not followed";
  const checks = Array.isArray(ci.failures) ? ci.failures : [];
  const link = failed ? checks[0]?.link : ci.pr;
  const sha = typeof ci.revision === "string" ? ci.revision.slice(0, 7) : "";
  const checked = ago(ci.checked_at), started = ago(ci.started_at);
  const reason = failed ? "The lead needs to verify the failing checks."
    : passed ? "The lead still needs to confirm the result and close the ticket."
    : ci.state === "pending" ? "Waiting for GitHub checks to finish."
    : "The lead needs to verify CI manually.";
  const tip = [checked ? `Checked ${sha} · ${checked}` : `Target ${sha} · not checked yet${started ? " · added " + started : ""}`,
    (ticket.status === "review" || location === "dev") && `In review · ${reason}`, ci.pr,
    ...checks.map(r => [r?.name, r?.link].join(" · ")),
    label === "CI not followed" && "Check Settings → Automation → Follow GitHub CI, GitHub remote and gh sign-in."];
  const stateColor = failed ? t.danger : passed ? t.working : ci.state === "pending" ? t.attention : t.muted;
  const mark = failed ? "!" : passed ? "✓" : ci.state === "pending" ? "◷" : "○";
  const indicator = h_flex().flex_none().items_center().gap(4).rounded(radius.action).px(6).py(2)
    .bg(stateColor + "18").text_size(11).text_color(stateColor).child(mark).child(div().text_color(stateColor).child(label))
    .id(`director-tickets-${ticket.id}-ci-${location}`).tooltip(tip.filter(Boolean).join("\n"));
  return ciLink(t, indicator, link);
}

export function ciLink(t, el, link) {
  // Ticket contents can arrive with a checkout. Only open GitHub links, on explicit click.
  if (typeof link === "string" && /^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./?=&:#-]+$/.test(link))
    el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => {
      cx.stop_propagation();
      cx.spawn(() => exec("python3", ["-I", "-m", "webbrowser", "-t", link], { timeout: 5000 }));
    });
  return el;
}

export function reportActions(t, host, root, ticket, onDone, disabled = "", view = host) {
  const id = ticket.id, key = JSON.stringify([root, id, ticket.dev, ticket.updated_at]);
  const action = host.reportAction?.key === key ? host.reportAction : {};
  const row = h_flex().flex_none().items_center().flex_wrap().gap(4).text_size(11);
  const button = (name, label, click, primary = false, tip) => smallButton(t, view, `director-tickets-${id}-${name}`, label,
    click && ((_, cx) => { cx.stop_propagation(); click(cx); }), "ghost", null, { tip }).rounded(5).font_normal().text_size(11)
    .border_color(primary ? t.accent : t.border).text_color(primary ? t.accent : t.foreground);
  const request = (cmd, cx) => {
    if (host.reportAction?.busy) return;
    const state = host.reportAction = { key, busy: true };
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (cmd === "confirm") {
          await ticketCommand(["implement", id, "--root", root, "--confirm", action.token, "--queue", ticketQueue()]);
          state.sent = true;
          onDone(cx);
        } else {
          const result = JSON.parse(await ticketCommand(["report", id, "--root", root, ...(cmd === "open" ? ["--open"] : [])])); // --open: an HTML report, in the browser
          if (cmd !== "open") state.token = result.token; // only Implement asks for the go
          else if (result.format !== "html") openEditor(result.report, { root: result.root, folder: root, space: props()?.space, read: true });
        }
      } catch (e) { state.error = message(e); }
      finally { state.busy = false; cx.notify(); }
    });
  };
  if (action.busy || action.sent) return row.child(action.busy ? "Checking…" : "Implementation requested");
  const reason = disabled || (ticket.paused_at ? "Resume this ticket first"
    : ticket.waiting_on?.length ? "Waiting for dependencies" : "");
  if (action.token && !reason) return row
    .child(div().text_color(t.ansi3).child(`Implement ${id} as a change?`))
    .child(button("confirm-implement", "Confirm", cx => request("confirm", cx), true))
    .child(button("cancel-implement", "Cancel", cx => { host.reportAction = null; cx.notify(); }));
  const html = /\.html$/i.test(ticket.investigation_report ?? "");
  return row.when(html, el => el.child(div().text_color(t.muted).child("HTML page")))
    .child(button("report", html ? "Open in browser" : "Open report", cx => request("open", cx), false, html ? "Director shows only Markdown reports. This page opens in your browser, where its scripts can run." : undefined))
    .child(button("implement", "Implement", reason ? null : cx => request("prepare", cx), !reason, reason))
    .when(Boolean(action.error), el => el.child(div().text_color(t.ansi1).child(action.error)));
}

export function liveDevs(root, devs, statusOf = () => null) {
  const live = new Map();
  for (const d of devs) {
    const slug = projectSlug(d, root);
    if (!slug) continue;
    const engine = devEngine(d, statusOf(d)), state = termState(d);
    // Don't pick an arbitrary address if more than one live terminal claims the same slug.
    live.set(slug, live.has(slug) ? null : {
      slug, address: d.address, name: d.name, created: d.created_ms, instance: d.labels["director.instance"],
      state, engine, task: d.labels["director.task"],
      number: devNumber(d.labels["director.number"]), member: d.labels["director.member"],
    });
  }
  return live;
}

export function matchDev(ticket, live) {
  if (closed(ticket?.status)) return null;
  const dev = ticket?.dev && live?.get(ticket.dev);
  return dev && (!ticket.dev_instance || ticket.dev_instance === dev.instance) ? dev : null;
}

// Terminal labels are strings, ticket numbers are integers.
export function devNumber(value) {
  if (typeof value === "string" && /^[1-9]\d*$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

// What waits for the user. The lead's own choices never count: they can be read any time.
export function decisionCount(decisions) {
  return decisions.filter(d => d.status === "open").length;
}
