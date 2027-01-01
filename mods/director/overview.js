// Overview: the headers of the lead and of the Dev Team, the row of each dev, and the notes dialog.
// view is the main class's instance. Never import main.js.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { SIGNED_OUT, ago, signInTip, tok, usageAge, usageLimits, usageLine, usageTone, usageVerdict, dateTime } from "./terms.js";
import { panes, terminals, props, readTextFile, settings, setShared, openOverlay, closeOverlay, notify } from "herdr";
import { acpAgents, avatar, cell, emptyState, engineIcon, gaugeIcon, groupHeader, iconButton, line, menu, menuOpen, row, rowTitle, segmented, smallButton, statusIcon, statusName, text, uiIcon } from "./components.js";
import { buttonSize, devEngine, size, validDevSlug } from "./director.js";
import { renderBrief } from "./brief.js";
import { FilesPart } from "./files.js";
import { NotesPart, notesDialog } from "./notes.js";
import { TicketsPart } from "./tickets.js";
import { leftWords, readBoard, stepWords, ticketQueue } from "./ticket-model.js";
import { readTeam, teamOf, teammate } from "./team.js";
import { BASIC_MODES, FULL_ENGINES, LEAD_ENGINES, MOD, PROJECT, ROLE, TASK, accountDefaults, acpEngine, awayActive, awayLimit, base, concrete, cut, decisionCount, defaultChoice, devLabel, devNumber, devSlug, fullEngine, hasModel, headState, launcherWarning, live, numberedTitle, openCount, paneStatus, programs, projectWorktrees, redraw, stateOf, validKey, validText, once } from "./common.js";
import { returnCard } from "./dialogs.js";
import { devAccountBlocked } from "./settings.js";
import { pinItems, pinMark, pinsButton } from "./pins.js";

// "Dev #3", or the dev's task or name before it has a number.
const devShort = (t, cards) => {
  const number = devNumber(t, cards);
  return number ? `Dev #${number}` : cut(t.labels?.[TASK] || t.name || t.address || "?", 24);
};
const variantLevel = (engine, model) => engine === "agy" && model?.match(/-(low|medium|high|xhigh)$/)?.[1];
function modelTag(engine, model, effort, compact = false) {
  if (engine === "agy" && effort) {
    // A session label already includes the level. Before the first report we may have only the ID.
    if (model.toLowerCase().endsWith(` (${effort})`)) model = model.slice(0, -effort.length - 3);
    else if (variantLevel(engine, model) === effort) model = model.slice(0, -effort.length - 1);
  }
  return effort && !compact ? `${model} · ${effort}` : model;
}

export const ticketProgress = task => Number.isFinite(task?.progress) && task.progress >= 0 && task.progress <= 100
  ? { pct: task.progress, at: task.at } : null;
// After a restart Herdr has the panes before their terminals: until then nobody knows which devs run.
const catchingUp = view => view.inTab().some(p => p.terminal && !once(terminals).some(term => term.address === p.terminal));
// How many devs, and how many need the lead or work.
const devCounts = (devs, limit) => {
  const of = state => devs.filter(d => stateOf(d) === state).length, working = of("working"), waiting = of("blocked");
  const words = `${devs.length} dev${devs.length === 1 ? "" : "s"}`;
  return { label: (limit ? `${devs.length}/${limit} devs` : words) + (waiting ? ` · ${waiting} waiting` : working ? ` · ${working} working` : ""),
    tip: `${words} · ${working} working · ${waiting} waiting` };
};
const devAge = d => {
  if (!d.created_ms) return "";
  const m = Math.max(0, Math.floor((Date.now() - d.created_ms) / 60000));
  return m < 1 ? "<1 min" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};
const money = (n) => (n == null ? null : `$${Number(n).toFixed(2)}`);
// Claude Code can measure its percentage against a limit below the window. director-status works that limit out:
// the rounded percentage alone names a wrong one.
const contextTip = (engine, { used, window, percent, limit }) => {
  const tip = `Context: ${tok(used)} / ${tok(window)} tokens`;
  if (engine !== "claude" || !(percent > 0 && limit > 0)) return tip;
  return `${tip}\n${Math.round(percent)}% of about ${tok(limit)}, the limit behind Claude Code's own percentage`;
};

// Notes: a dev's row opens them in a dialog, the side panel has them in a tab.
function openNotes(view, folder, slug, label) {
  openOverlay({ mod: MOD, kind: "dialog", width: 580, height: 0.68, props: { part: "inbox", space: view.spaceId, folder, slug, label } });
}
export function initInbox(view, cx) {
  view.notesPart = new NotesPart(view, props());
  view.notesPart.refresh(cx);
  cx.timer.every(500, cx => view.notesPart.poll(cx));
}
export const renderInbox = (view, t) => notesDialog(t, view, view.notesPart, props().label, () => closeOverlay(props().overlay));

// New ticket, over a page that does not show the tickets. It leaves with its draft: created, or kept for the next time.
export function initNewTicket(view, cx) {
  const part = view.sub = new TicketsPart(view.folder(), { layout: "dialog", owner: view });
  part.project = base(view.folder());
  part.onDraftEnd = id => {
    if (id) notify({ title: `${id} created`, timeout: 4000 });
    closeOverlay(props().overlay);
  };
  part.poll(cx);
  cx.timer.after(0, cx => { if (!view.closed) part.newTicket(cx); }); // the title takes the keyboard once the dialog is on screen
  cx.timer.every(500, cx => part.poll(cx));
}

// Whether a linked worktree is still there, on the branch Git listed. Two file reads, no process.
async function onBranch({ path, branch }) {
  try {
    const dir = (await readTextFile(path + "/.git")).replace(/^gitdir: /, "").trim();
    return await readTextFile(`${dir[0] === "/" ? dir : path + "/" + dir}/HEAD`) === `ref: refs/heads/${branch}\n`;
  } catch { return false; }
}
// The worktrees behind the reviews. Git lists them again when the reviews change, when one of these worktrees went or
// changed branch, and every 10 s, as in Files, for one that came.
async function reviewTrees(state, folder, reviews) {
  if (!reviews.length) return [];
  const last = state.trees, key = JSON.stringify([folder, ...reviews.map(t => t.dev)]), wanted = new Set(reviews.map(t => `director/${t.dev}`));
  if (last?.key === key && Date.now() - last.at < 10000
      && (await Promise.all(last.list.slice(1).filter(w => wanted.has(w.branch)).map(onBranch))).every(Boolean)) return last.list;
  const list = await projectWorktrees(folder).catch(() => []);
  state.trees = { key, at: Date.now(), list };
  return list;
}

export function pollDevCards(view, cx) {
  if (view.readingCards || !view.onScreen()) return;
  const state = view.reviewState();
  if (!state) return;
  view.readingCards = true;
  cx.spawn(async (cx) => {
    let cards = null, count = "!", decisions = "!", team = null;
    try {
      const folder = view.folder();
      let files = state.files;
      if (!files || (files.ready && !(files.tickets?.items || files.tickets?.error))) { // the side panel has not read the tickets yet
        // Share the Devs poll with the bar when Files is closed. Even --done 0 includes pending closures.
        const done = live.get(view.spaceId)?.brief ? "10" : "0";
        const { tickets, root } = JSON.parse(await readBoard(folder, { done, queue: ticketQueue() }, view, cx));
        const open = tickets.filter(t => t.status !== "done" && t.status !== "canceled");
        const worktrees = await reviewTrees(state, folder, open.filter(t => t.status === "review" && t.dev && t.kind !== "investigation"));
        files = { tickets: { root, open, items: tickets }, worktrees };
      }
      const brief = live.get(view.spaceId)?.brief;
      if (brief && state === view.reviewState() && files.tickets?.root === brief.root
          && files.tickets.items && !files.tickets.reading && !files.tickets.error) {
        brief.tickets = files.tickets.items;
        brief.boardAt = files.tickets.lastAt || Date.now();
      }
      count = openCount(files.tickets);
      decisions = decisionCount(files.tickets);
      cards = FilesPart.devCards(files);
      if (!files.tickets?.error) TicketsPart.addInvestigations(cards, files.tickets?.open || []);
      if (!files.tickets?.error) for (const ticket of files.tickets?.open || []) {
        if (ticket.status !== "review" || !ticket.ci || !/^T-\d+$/.test(ticket.id)) continue;
        const review = cards.reviews.find(r => r.id === ticket.id);
        if (review) review.ci = ticket.ci;
        else cards.reviews.push({ id: ticket.id, title: ticket.title, dev: ticket.dev,
          dev_instance: ticket.dev_instance, dev_number: ticket.dev_number, ci: ticket.ci });
      }
      cards.root = files.tickets?.root || view.project || folder;
      // Reuse the board snapshot. Store only fields shown in the team, never comments or reports.
      const open = files.tickets?.error ? [] : files.tickets?.open || [];
      let board = files.tickets;
      if (!board?.starting) {
        if (state.teamTickets?.root !== cards.root) state.teamTickets = new TicketsPart(cards.root);
        board = state.teamTickets;
        await board.readBindings(open);
      }
      team = await readTeam(cards.root);
      cards.selectedBranch = files.worktrees?.find(w => w.path === files.sel)?.branch;
      const limit = view.ready && !view.settingsError && awayLimit(view.roles().dev.max_concurrent, live.get(view.spaceId)?.away);
      const full = limit && view.devs(once(terminals)).length >= limit;
      cards.tasks = [];
      for (const ticket of open) {
        const { id, title, dev, dev_number, dev_instance, status, progress, progress_at, member, pace } = ticket;
        const queued = ticket.notify_queued && ["new", "now", "reopen", "implement"].includes(ticket.notify_lead);
        const slotWait = full && status === "todo" && !ticket.waiting_on?.length
          && !(ticket.notify_lead && ticket.notify_queued === false);
        if ((!dev && !queued && !slotWait) || !/^T-\d+$/.test(id) || typeof title !== "string") continue;
        const waiting = ticket.waiting_on?.length ? "Waiting for " + ticket.waiting_on.join(", ") : null;
        const queueTip = slotWait ? "Waiting for a dev slot" : queued ? "Waiting for the lead to pick it up" : null;
        const pending = ticket.assignee !== "dev" || ticket.paused_at || status === "review" ? null
          : waiting ? "external" : queueTip ? "queued" : status === "doing" ? (board.starting(ticket) ? "starting" : "stopped")
          : status === "blocked" ? "stopped" : null;
        if (!pending && !["doing", "blocked", "review"].includes(status)) continue;
        const at = Date.parse(progress_at);
        cards.tasks.push({ id, title, dev, dev_number, dev_instance, status, progress, at: Number.isFinite(at) ? at : null, waiting, queueTip, pending, member, paused: Boolean(ticket.paused_at), pace });
      }
      cards.numbers = Object.create(null);
      // Older terminals have no number label. Reuse the board that already supplies progress.
      if (!files.tickets?.error) for (const { dev, dev_instance, dev_number } of files.tickets?.open || []) {
        const number = TicketsPart.devNumber(dev_number);
        if (typeof dev === "string" && dev && number) cards.numbers[dev] ??= { dev, dev_instance, number };
      }
    } catch { // Keep the last cards through one failed read. The counts still show the error.
      cards = state.count === "!" ? null : state.cards;
      team = state.team;
    }
    finally { view.readingCards = false; }
    if (view.reviewState() !== state) return;
    if (cards && team !== state.team) { state.team = team; redraw(); } // the lead's header shows a name too
    if (count === state.count && decisions === state.decisions && JSON.stringify(cards) === JSON.stringify(state.cards)) return;
    state.count = count;
    state.decisions = decisions;
    state.cards = cards;
    cx.notify();
  });
}

function pickReview(view, branch) {
  const state = view.reviewState();
  if (state) state.branch = branch;
}

// The header requests a pick. Only main changes the pane and publishes what it actually shows.
function pickDev(view, terminal) {
  setShared("director.pick", { space: view.space()?.id, terminal, at: Date.now() });
}

export function shownDev(view) {
  const shown = live.get(view.space()?.id)?.shown;
  return shown && view.inTab().some((p) => p.pane === shown.pane && p.terminal === shown.terminal)
    ? shown.address : null;
}

// Match the exact instance just like the Board. Keep a report with its own ticket,
// even when a dev has several assignments or the slug was reused.
function devWork(view, dev, cards, running) {
  const slug = running ? dev.labels?.["director.slug"] : devSlug(dev);
  const matches = item => TicketsPart.matchDev(item, running)?.address === dev.address;
  const report = cards?.progress?.[slug];
  const progress = report && (!running || matches(report)) ? report : null;
  const tasks = cards?.tasks?.filter(matches) || [];
  const ticket = (progress && tasks.find(item => ["doing", "blocked"].includes(item.status)
    && item.progress === progress.pct && item.at === progress.at))
    || tasks.find(item => item.status !== "review") || tasks[0];
  return { ticket, progress: progress || (ticket?.status === "review" && ticketProgress(ticket)) };
}

// ── The row of a dev ──
// In the order of the list. A dev that waits for nothing and does nothing is last.
const GROUPS = [["attention", "Needs attention", ["blocked", "disconnected", "error", "quota", "stopped"]], ["working", "Working", ["working", "starting"]],
  ["review", "In review", ["review"]], ["waiting", "Waiting to start", ["queued", "external"]], ["idle", "Idle", []]];
const groupOf = state => (GROUPS.find(([, , states]) => states.includes(state)) ?? GROUPS.at(-1))[0];
const ICONS = { blocked: "waiting" }; // a terminal that is blocked waits for the lead
// Work, review and idle are plain from the icon. The other states say their name.
const said = (t, state, name = statusName(ICONS[state] ?? state)) => ["working", "review", "idle"].includes(state) ? null
  : { name, color: ["disconnected", "error", "quota"].includes(state) ? t.danger : ["blocked", "external"].includes(state) ? t.attention : t.secondary };

const ACTION = 24;
const wideRow = view => (view.headW ?? Infinity) >= 300;
// Who and where, in one line. In a narrow row the last words go away whole: the hover has them all.
function whoLine(words, room, least) {
  const said = words.filter(Boolean);
  while (said.length > least && said.join(" · ").length * 6 > room) said.pop();
  return said.join(" · ");
}
// Two lines: the title and its figures, then who and where. The actions take the place of the figures under the pointer.
function devRow(view, t, { key, icon, face, title, titleTip, state, words, wordsTip, focusTip, figures = [], marks = [], marksWidth = 0, actions = [], back, below, onOpen, label, selected }) {
  const own = actions.map(action => key + action.name), focused = [key, ...own].some(id => view.directorFocus?.get(id)?.is_focused?.());
  const on = view.devOver === key || own.includes(menuOpen(view)) || focused;
  // A narrow row makes room for its actions only under the pointer.
  const keep = on || wideRow(view) ? actions.length * (ACTION + 2) : 0, sides = [line(8).h(20).children(figures), line(6).h(16).children(marks)]
    .map(el => el.flex_none().justify_end().min_w(keep).opacity(on && keep ? 0 : 1));
  const room = (view.headW ?? Infinity) - (back ? 120 : 88) - (state ? state.name.length * 6 + 8 : 0) - Math.max(keep, marksWidth);
  const two = line(8).w_full().h(16).when(state, el => el.child(text(t, state.name, "small", state.color).flex_none().max_w("60%").truncate()))
    .child(text(t, whoLine(words, room, state ? 0 : 2), "small", t.muted).flex_1().min_w(0).truncate().when(wordsTip, el => el.tooltip(wordsTip))).child(sides[1]);
  const el = row(t, view, key, { height: size.devRow, onOpen, label: focusTip ? label + ". " + focusTip : label, selected })
    .when(back, el => el.child(back)).child(cell(16, "center").child(icon)).child(cell(20, "center").child(face))
    .child(v_flex().flex_1().min_w(0).gap(2).child(line(8).w_full().child(rowTitle(t, title).tooltip(titleTip || title)).child(sides[0])).child(two));
  if (actions.length) {
    el.on_hover((over, cx) => {
      if (!over && view.devOver !== key) return;
      view.devOver = over ? key : null;
      cx.notify();
    });
  }
  el.when(actions.length, el => el.child(line(2).absolute().top(0).bottom(0).right(12).opacity(on ? 1 : 0).children(actions.map(action => action.draw(key + action.name)))));
  return below ? v_flex().w_full().flex_none().child(el).child(line(0).w_full().pl(64).pr(16).pb(8).child(below)) : el;
}
const inside = click => (e, cx) => { cx.stop_propagation(); click(e, cx); }; // a button in a row that opens something else

function rowActions(view, t, { root, slug, ticket, label, items }) {
  const icon = (name, id, tip, click, on) => iconButton(t, view, id, uiIcon(t, name, buttonSize.smallIcon), tip, inside(click), { small: true, quiet: true, active: on });
  return [
    root && validDevSlug(slug) && { name: "-notes", draw: id => icon("note", id, "Notes for this dev", () => openNotes(view, root, slug, label)) },
    ticket && { name: "-ticket", draw: id => icon("board", id, `Open ${ticket}`, () => view.openItem({ folder: view.folder(), id: ticket })) },
    items && { name: "-more", draw: id => menu(t, view, id, { quiet: true, label: "More", anchor: "right", items,
      trigger: (toggle, open) => icon("more", id, "More", toggle, open) }) },
  ].filter(Boolean);
}
// Notes that the dev has not read yet.
function notesMark(view, t, root, slug) {
  const inboxes = live.get(view.spaceId)?.inboxes, notes = root && inboxes?.root === root ? inboxes.notes.get(slug) : null;
  const of = state => notes?.filter(note => note.state === state).length || 0, pending = of("pending");
  if (!pending) return null;
  return line(4).flex_none().tooltip(`${pending} note${pending === 1 ? "" : "s"} pending / ${of("read")} read`)
    .child(uiIcon(t, "note", 12, t.secondary)).child(text(t, pending, "small", t.secondary));
}
const alertMark = (t, level, tip) => div().flex_none().tooltip(tip).child(statusIcon(t, level === "danger" ? "error" : "warning", { size: 14, label: tip }));
// What a session needs the user to know, one icon each: no permission asked, a limit near its end, lost arguments.
// word: the header of the lead has room to name the first one, as Settings does. Its color stays neutral: it is a choice, not a fault.
function warnings(view, t, engine, st, { quiet = false, word = false } = {}) {
  const access = st && view.accessOf(st), limits = usageLimits(st?.limits), worst = limits.filter(l => !l.stale).reduce((max, l) => l.percent > (max?.percent ?? -1) ? l : max, null);
  const level = usageTone(worst?.percent);
  return [
    access?.danger && line(4).flex_none().tooltip(`${access.label}\n${access.tip}`).child(uiIcon(t, "fast-forward", 14, quiet ? t.muted : t.secondary))
      .when(word, el => el.child(text(t, BASIC_MODES.yolo, "small", t.secondary))),
    level && alertMark(t, level, limits.map(l => view.limitText(l)).join("\n")),
    st?.dropped_args && alertMark(t, "attention", launcherWarning(st.dropped_args)),
  ].filter(Boolean);
}

const contextShare = context => context?.percent ?? (context?.used && context.window ? (100 * context.used) / context.window : null);
// Everything about one session, on its model.
function sessionTip(view, engine, st, place) {
  const lines = engine ? [view.badgeTip(engine, st?.account, st?.engine_name)] : [];
  if (engine && !hasModel(engine)) {
    const saved = view.stateFile?.projects?.[view.stateKey]?.dev, mode = st?.mode || saved?.agents?.[engine]?.mode || saved?.mode || "yolo";
    lines.push(`Mode: ${BASIC_MODES[mode] ?? mode}`, st?.mode ? "Reported mode" : "Configured mode. A launch override may differ.");
  }
  const model = hasModel(engine) && (st?.model_label || st?.model);
  if (model) lines.push(`Model: ${model} · ${st.modelSource}`);
  if (model && st.effort) lines.push(`${view.termsFor(engine).effort}: ${st.effort} · ${st.effortSource}`);
  const access = st && view.accessOf(st);
  if (access) lines.push(`${view.termsFor(engine).mode}: ${access.label}`);
  if (place?.cwd) {
    const { label, tip } = view.placeText(place);
    lines.push(`Folder: ${label}${place.worktree ? " · worktree" : ""}`, tip);
  }
  const { context, tokens, cost_usd, skill } = st || {};
  if (context?.used && context.window) lines.push(contextTip(engine, context));
  if (tokens?.total) lines.push(`Session tokens: input ${tok(tokens.input)} (cached ${tok(tokens.cached)}), output ${tok(tokens.output)}`);
  if (cost_usd != null) lines.push(`Session cost: ${money(cost_usd)}`);
  if (skill) lines.push(`Skill: ${cut(skill, 40)}`);
  const limits = usageLimits(st?.limits);
  if (st?.account?.signed_out) lines.push(signInTip(st.account.signed_out));
  else if (limits.length) lines.push(...limits.map(l => view.limitText(l)));
  else if (engine === "claude" && st) lines.push("No usage limit reported yet");
  return lines.filter(Boolean).join("\n");
}
const faceOf = (t, member, engine, other = "team") => member ? avatar(t, member, 20) : engine ? engineIcon(t, engine, 16, t.secondary) : uiIcon(t, other, 16, t.secondary);
const devName = (member, number) => member?.name || (number ? `Dev #${number}` : null);

// opened: the dev whose terminal is under this row. taken: its terminal is already in a pane of its own.
export function devBanner(view, t, dev, st, roles, opened, { ticket, progress, review } = {}, cx, taken = false) {
  const engine = devEngine(dev, st), cards = view.reviewState()?.cards, number = devNumber(dev, cards);
  const label = devLabel(dev, cards), slug = devSlug(dev), root = dev.labels?.[PROJECT];
  const member = teammate(cards?.root || root, dev.labels?.["director.member"]);
  let state = paneStatus(stateOf(dev) || st?.state, st, ticket, dev.state);
  if (ticket?.paused && ["idle", "unknown"].includes(state)) state = "paused";
  if (hasModel(engine)) {
    const agent = roles?.dev.agents?.[engine];
    st = sessionLabels(view, cx, engine, st && { ...st, state }, agent && { ...agent, account: view.teamAccount(engine, roles) });
  }
  const key = `director-dev-${dev.address}`, branch = slug && "director/" + slug, age = devAge(dev), share = contextShare(st?.context);
  const show = () => pickDev(view, dev.address), title = ticket?.title || dev.labels?.[TASK] || dev.name || dev.address;
  const model = hasModel(engine) ? modelTag(engine, st?.model_label || st?.model || "Default", st?.effort, true) : engine && paneEngine(view, engine, st?.engine_name);
  const contextWords = share != null && `context ${Math.round(share)}%`;
  const focusTip = [age && `Started ${age} ago`, contextWords].filter(Boolean).join(" · ");
  const tip = [sessionTip(view, engine, st, st?.place ?? { cwd: dev.cwd }), focusTip].filter(Boolean).join("\n");
  const icons = [notesMark(view, t, root, slug), ...warnings(view, t, engine, st, { quiet: true })].filter(Boolean);
  const context = share >= 85 && wideRow(view) && text(t, contextWords, "small", t.attention);
  const element = devRow(view, t, { key, title, titleTip: ticket ? `${ticket.id} · ${title}` : title, selected: !opened && Boolean(branch && cards?.selectedBranch === branch),
    icon: statusIcon(t, state === "paused" ? "doing" : ICONS[state] ?? state, { pct: progress?.pct, paused: state === "paused" }), face: faceOf(t, member, engine),
    state: said(t, state, state === "external" ? ticket.waiting : state === "paused" ? "Paused" : undefined),
    words: [taken && "Terminal open", devName(member, number), ticket?.id, ...stepWords(ticket || {}).split(" · "), slug, model], wordsTip: [stepWords(ticket || {}), leftWords(ticket || {}), tip].filter(Boolean).join("\n"),
    focusTip, figures: [progress && text(t, progress.pct + "%", "small", t.secondary).when(progress.at, el => el.tooltip(`Reported ${ago(progress.at)}`))].filter(Boolean),
    marks: [...icons, context].filter(Boolean), marksWidth: icons.length * 20 + (context ? 74 : 0),
    actions: rowActions(view, t, { root, slug, ticket: ticket?.id, label: devName(member, number) || slug, items: [
      !opened && !taken && { id: "show", label: "Show terminal", icon: "play", run: show },
      opened && { id: "all", label: "All devs", icon: "team", run: () => pickDev(view, null) },
      branch && { id: "files", label: "Show its files", icon: "file", run: () => pickReview(view, branch) },
    ].filter(Boolean) }),
    below: !opened && review && reviewExtra(view, t, review),
    back: opened && iconButton(t, view, "director-back", uiIcon(t, "back"), "All devs", () => pickDev(view, null), { small: true, quiet: true }),
    onOpen: opened || taken ? null : show, label: `${member ? member.name + ". " : ""}${numberedTitle(number, title)}. ${statusName(ICONS[state] ?? state)}. Show terminal` });
  return { state, element };
}

const reviewExtra = (view, t, review) => review.kind === "investigation" ? TicketsPart.reportActions(t, view, view.folder(), review, cx => view.pollDevCards(cx))
  : review.ci ? TicketsPart.ciBadge(t, review, "dev") : null;
// A ticket whose dev has no live terminal: in review, queued, stopped or lost. A click shows its files.
// Hundreds can wait for a slot, and Herdr stops a slow draw: a group draws the first ones only, the Board has them all.
const TICKET_ROWS = 20;
function ticketRow(view, t, review, task) {
  const { id, title, branch, dev, dev_number } = review, state = task?.pending || "review", root = view.reviewState()?.cards?.root;
  const number = TicketsPart.devNumber(dev_number), member = teammate(root, task?.member), progress = ticketProgress(task);
  const last = number && `Last: Dev #${number}${dev ? " · " + dev : ""}`, show = branch && (() => pickReview(view, branch));
  return { state, ticket: true, element: () => devRow(view, t, { key: `director-review-${id}`, title, titleTip: `${id} · ${title}`,
    icon: statusIcon(t, state, { pct: progress?.pct }), face: faceOf(t, member, task?.engine, review.kind === "investigation" ? "note" : "branch"),
    state: said(t, state, (state === "external" ? task.waiting : task?.queueTip) || undefined),
    words: [member?.name, id, dev], wordsTip: last, selected: Boolean(branch && view.reviewState()?.cards?.selectedBranch === branch),
    figures: progress ? [text(t, progress.pct + "%", "small", t.secondary)] : [], marks: [notesMark(view, t, root, dev)].filter(Boolean), marksWidth: 28,
    actions: rowActions(view, t, { root, slug: dev, ticket: id, label: member?.name || dev }),
    below: reviewExtra(view, t, review), onOpen: show, label: `${id} · ${title}. Show its files` }) };
}

function renderDevs(view, t, devs, status, head, roles, cx) {
  const root = v_flex().id("director-devs").size_full().min_h(0).overflow_hidden().bg(t.panel).text_color(t.text).font_family(t.type.ui).child(head);
  const addr = view.shownDev(), cards = view.reviewState()?.cards;
  const running = cards?.root && TicketsPart.liveDevs(cards.root, devs, d => status?.[d.address]);
  const reviews = (cards?.reviews || []).filter(item => item.kind === "investigation" || item.ci || !TicketsPart.matchDev(item, running)), told = new Set();
  const draw = (dev, opened, taken) => {
    const work = devWork(view, dev, cards, running), review = !opened && reviews.find(item => item.id === work.ticket?.id);
    if (review) told.add(review.id);
    return view.devBanner(t, dev, status?.[dev.address], roles, opened, { ...work, review }, cx, taken);
  };
  // Keep Back available until the feed detaches, even if the terminal just exited.
  if (addr) return root.child(v_flex().py(2).child(draw(devs.find(d => d.address === addr) || { address: addr, state: "exited" }, true).element));
  const pending = (cards?.tasks || []).filter(item => item.pending && !TicketsPart.matchDev(item, running));
  // A disconnected local session is display-only. Never add it to the live count or attach its terminal.
  const disconnected = once(terminals).filter(d => d.state === "disconnected" && !d.machine && d.address && !d.address.includes("/")
    && d.labels?.[ROLE] === "dev" && d.labels[PROJECT] && d.labels[PROJECT] === cards?.root && d.labels["director.slug"]);
  const m = live.get(view.spaceId)?.away, showReturn = m && !awayActive(m) && !m.returned_at;
  const filter = view.teamFilter, attached = new Set(once(panes).map(p => p.terminal));
  const rows = (filter ? devs.filter(dev => devEngine(dev, status?.[dev.address]) === filter) : devs).map(dev => draw(dev, false, attached.has(dev.address)));
  if (!filter) {
    for (const review of reviews) if (!told.has(review.id)) rows.push(ticketRow(view, t, review, cards.tasks?.find(task => task.id === review.id)));
    for (const task of pending) {
      const lost = disconnected.find(d => d.labels["director.slug"] === task.dev
        && (!task.dev_instance || task.dev_instance === d.labels["director.instance"]));
      rows.push(ticketRow(view, t, task, lost ? { ...task, pending: "disconnected", engine: devEngine(lost) } : task));
    }
  }
  const list = v_flex().id("director-dev-list").flex_1().min_h(0).overflow_y_scrollbar().py(4);
  if (showReturn) list.child(v_flex().flex_none().p(8).child(returnCard(view, t, m)));
  if (!rows.length && filter) list.child(emptyState(t, { icon: "team", title: "No live dev on " + view.engineName(filter),
    action: smallButton(t, view, "director-all-devs", "Show all devs", (_, cx) => { view.teamFilter = null; cx.notify(); }, "secondary", null, { quiet: true }) }));
  else if (!rows.length && catchingUp(view)) list.child(emptyState(t, { icon: "team", title: "Loading…" }));
  else if (!rows.length && !showReturn) {
    const main = view.cockpit, off = main?.leadOf(main.inTab())?.program?.shell; // what is typed there would go to the shell
    list.child(emptyState(t, { icon: "team", title: "No dev running", text: off ? "Start the lead first, then give it a goal in its terminal. Its devs show up here."
      : "Give the lead a first goal in its terminal. Its devs show up here." }));
  }
  const groups = GROUPS.map(([id, label]) => ({ id, label, rows: rows.filter(({ state }) => groupOf(state) === id) })).filter(group => group.rows.length);
  const folded = view.foldedDevs ??= new Set();
  for (const { id, label, rows } of groups) {
    const open = groups.length === 1 || !folded.has(id);
    if (groups.length > 1) list.child(v_flex().flex_none().px(4).pt(id === groups[0].id ? 0 : 4).child(groupHeader(t, view, "director-devs-" + id, { label, count: rows.length, open,
      onToggle: (_, cx) => { if (!folded.delete(id)) folded.add(id); cx.notify(); } })));
    if (!open) continue;
    const shown = rows.filter((row, i) => !row.ticket || i < TICKET_ROWS), more = rows.length - shown.length;
    list.children(shown.map(({ ticket, element }) => ticket ? element() : element));
    if (more) list.child(line(0).flex_none().px(8).py(4).child(smallButton(t, view, "director-more-" + id, `${more} more on the Board`,
      () => view.openBoard(), "ghost", null, { quiet: true })));
  }
  return root.child(list);
}

function paneEngine(view, engine, reported) {
  const name = view.engineName(engine, reported);
  return engine === "claude" && name === "Claude" ? "Claude Code" : name;
}

// The default first, then the other allowed agents in Settings order (installed first, then the catalog's
// order), like director-dev resolves them. Agents that still run a dev after leaving the list come last.
export function teamEngines(view, roles, devs = [], status = {}) {
  const { lead, dev } = roles, custom = view.config?.engines || {};
  const keys = Array.isArray(dev.engines) ? dev.engines
    : dev.multi_account?.enabled === true ? LEAD_ENGINES : dev.lead_as_dev !== false ? [lead.engine] : [];
  // Before Herdr's catalog loads, trust the saved list.
  const known = (key) => fullEngine(key) || (acpEngine(key) ? acpAgents.has(key) : !programs.size) || programs.has(key) || Object.hasOwn(custom, key);
  const catalog = [...FULL_ENGINES, ...keys.filter(acpEngine), ...programs.keys(), ...Object.keys(custom)];
  const present = key => acpEngine(key) ? acpAgents.get(key)?.state !== "missing" : programs.get(key)?.installed !== false;
  const rank = (key) => (present(key) ? 0 : 1e4) + (catalog.indexOf(key) + 1 || 1e3);
  const others = [...new Set(keys)].filter((key) => key !== dev.engine && validKey(key) && known(key))
    .sort((a, b) => rank(a) - rank(b));
  const counts = new Map(), members = new Map();
  for (const d of devs) {
    const key = devEngine(d, status?.[d.address]);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
    members.set(key, [...(members.get(key) || []), d]);
  }
  const rows = [dev.engine, ...others].map((key) => ({ key, allowed: true, default: key === dev.engine }));
  for (const key of counts.keys()) if (!rows.some((r) => r.key === key)) rows.push({ key, allowed: false, default: false });
  return rows.map((r) => ({ ...r, count: counts.get(r.key) || 0, members: members.get(r.key) || [],
    installed: present(r.key) }));
}

export function leadAccountDir(view, lead) {
  const prepared = view.leadAccount ?? live.get(view.spaceId)?.leadAccount;
  if (view.part !== "settings" && prepared?.engine === lead.engine && prepared.selected === lead.account)
    return prepared.dir;
  const selected = validText(lead.account) ? lead.account : view.engines?.find(e => e.key === lead.engine)?.command_account;
  if (!selected || selected === "default") return "";
  return selected.startsWith("/") || selected.startsWith("~") ? selected : `${view.project}/${selected}`;
}

export function teamAccount(view, key, roles) {
  const { lead, dev } = roles;
  const saved = view.stateFile?.projects?.[view.stateKey]?.dev;
  const account = dev.agents?.[key]?.account ?? (key === dev.engine ? dev.account : saved?.agents?.[key]?.account) ?? "";
  if (key === lead.engine && (!dev.multi_account?.enabled || !validText(account))) return view.leadAccountDir(lead);
  if (devAccountBlocked(view, key, account, roles)) return "";
  if (account && account !== "default" && !account.startsWith("/") && !account.startsWith("~") && view.project)
    return `${view.project}/${account}`;
  return account;
}

// Preview the settings a new dev on this engine starts with.
function teamModel(view, key, roles, account, cx) {
  const agent = roles.dev.agents?.[key] || {};
  const model = concrete(agent.model), effort = variantLevel(key, model) || concrete(agent.effort);
  const defaults = !model || !effort ? accountDefaults(view, cx, key, account) : {};
  if (acpEngine(key) && !effort && !defaults.effort) return `Model: ${model || defaultChoice(defaults.model)}`;
  const tag = modelTag(key, model || defaultChoice(defaults.model), effort || defaultChoice(defaults.effort));
  return `Model and ${view.termsFor(key).effort.toLowerCase()}: ${tag}`;
}

// Everything about one agent on hover, from what the header already polls: no process is started for it.
function teamTip(view, a) {
  const name = view.engineName(a.key);
  const lines = [`${name} · ${a.default ? "Default for new devs" : a.allowed ? "Allowed for new devs" : "No longer allowed for new devs"}`];
  if (!a.installed) lines.push("Not installed");
  const cards = view.reviewState()?.cards;
  lines.push(a.count ? `Running now: ${a.count} dev${a.count === 1 ? "" : "s"} (${(a.members || []).map((d) => devShort(d, cards)).join(", ")})`
    : "No dev running on it");
  if (a.account) lines.push(`Account: ${a.account.label}${a.account.default ? " (default account)" : ` (${a.account.dir})`}`);
  else if (a.allowed && !a.multi && (fullEngine(a.key) || a.accountSetting)) lines.push(`Account: ${a.accountSetting ? a.accountSetting : "default account"}`);
  if (a.model) lines.push(a.model);
  if (a.access) lines.push(a.access);
  const limits = usageLimits(a.limits);
  lines.push("", "Plan usage");
  if (a.account?.signed_out) lines.push(signInTip(a.account.signed_out));
  else if (limits.length) {
    lines.push(...limits.map(l => usageLine(l)));
    const verdict = usageVerdict(limits);
    if (verdict) lines.push(verdict);
  } else lines.push(a.why || "No usage report yet");
  return lines.join("\n");
}

// ── The two headers ──
// Every pane of Overview starts with the same line.
const paneHead = (t, id) => line(8).id(id).w_full().h(size.paneHeader).flex_none().overflow_hidden().pl(12).pr(8)
  .bg(t.panel).border_b_1().border_color(t.divider).text_color(t.text).font_family(t.type.ui);
// GPUI measures in window pixels, but sizes the contents in logical pixels.
const measured = (view, el) => el.on_size_change((box, cx) => {
  const width = box.width / (settings().zoom || 1);
  if (props()?.slot === "lead") headState(view).leadW = width;
  if (Math.abs((view.headW ?? -100) - width) > 8) { view.headW = width; cx.notify(); }
});

function teamHead(view, t, roles, devs, pub, cx) {
  const counts = devCounts(devs, awayLimit(roles?.dev.max_concurrent, live.get(view.spaceId)?.away));
  const head = measured(view, paneHead(t, "director-head-feed")).child(text(t, devs.length || !catchingUp(view) ? counts.label : "", "control", t.text).font_medium().flex_1().min_w(0).truncate().tooltip(counts.tip));
  if (roles) {
    const agents = teamAgents(view, roles, devs, pub, cx);
    if (!agents.some(a => a.key === view.teamFilter)) view.teamFilter = null;
    if (view.teamMulti(roles)) head.child(alertMark(t, "danger",
      "Multiple account devs are on: devs on allowed full engines may use other accounts. Not recommended: see Settings → Dev team."));
    head.child(teamFilter(view, t, agents));
  }
  head.child(iconButton(t, view, "director-gear-feed", uiIcon(t, "settings"), "Dev team settings", () => view.openSettings("dev"), { quiet: true }));
  // The side panel closes with its own button. This one brings it back.
  const main = live.get(view.spaceId)?.view;
  return main && !main.building && !main.filesOf(main.inTab()) ? head.child(iconButton(t, view, "director-files", uiIcon(t, "panel"), "Show the Inspector", () => main.showFiles(), { quiet: true })) : head;
}
function teamFilter(view, t, agents) {
  const now = agents.find(a => a.key === view.teamFilter), pick = key => cx => { view.teamFilter = key; cx.notify(); };
  return menu(t, view, "director-team-filter", { quiet: true, label: "Agents", anchor: "right", width: 280, items: [
    { id: "all", label: "All devs", icon: "team", checked: !now, run: pick(null) }, "-",
    ...agents.map(a => ({ id: a.key, label: view.engineName(a.key), icon: t => engineIcon(t, a.key, 16, t.secondary), checked: a === now, tip: teamTip(view, a), run: pick(a.key),
      hint: [a.count || null, !a.installed ? "Not installed" : a.account?.signed_out ? SIGNED_OUT : a.account?.label].filter(Boolean).join(" · ") })),
    ...agents.some(a => a.limits.some(l => usageAge(l))) ? ["-", { id: "refresh-usage", label: "Refresh plan usage", icon: "clock",
      run: () => view.cockpit?.refreshUsage() }] : []],
  trigger: (toggle, open) => now ? smallButton(t, view, "director-team-filter", view.engineName(now.key), toggle, "ghost", engineIcon(t, now.key, 14, t.secondary),
    { quiet: true, tip: "Only the devs on " + view.engineName(now.key) }).bg(t.selected)
    : iconButton(t, view, "director-team-filter", uiIcon(t, "filter"), "Filter by agent", toggle, { quiet: true, active: open }) });
}
function teamAgents(view, roles, devs, pub, cx) {
  const multi = view.teamMulti(roles);
  return view.teamEngines(roles, devs, pub.status).map((a) => {
    // Any engine the poll reports a profile for, so a new engine with usage data shows without changes here.
    const setting = a.allowed ? view.teamAccount(a.key, roles) : "";
    const entry = !multi && a.allowed ? pub.profiles?.[a.key] : null;
    const prof = entry && entry.account === setting && entry.profile?.engine === a.key ? entry.profile : null;
    // Basic agents outside roles() read their saved mode, as the dev cards do.
    const saved = view.stateFile?.projects?.[view.stateKey]?.dev;
    const mode = roles.dev.agents?.[a.key]?.mode ?? saved?.agents?.[a.key]?.mode ?? saved?.mode ?? "yolo";
    const access = hasModel(a.key) ? view.accessOf({ engine: a.key, mode })?.label : BASIC_MODES[mode] ?? mode;
    const why = multi ? "Multiple account devs: each dev's row shows its own usage"
      : acpEngine(a.key) ? "This agent reports no plan usage"
      : !fullEngine(a.key) && !prof?.limits ? "Basic agent: no usage data"
      : !a.allowed ? "No usage report: not allowed for new devs"
      : prof ? "No usage report yet for this account" : "No usage report yet";
    return { ...a, account: prof?.account, limits: prof?.limits || [], why, multi,
      accountSetting: setting && setting !== "default" ? setting : "",
      model: hasModel(a.key) ? teamModel(view, a.key, roles, setting, cx) : "",
      access: access && `${hasModel(a.key) ? "Mode" : "Configured mode"}: ${access}` };
  });
}

// Live fields win. Before the first report, preview this role's settings for the terminal's engine.
function sessionLabels(view, cx, engine, st, settings) {
  const preview = st?.account ? null : settings;
  const reported = concrete(st?.model_label) || concrete(st?.model);
  const model = reported || concrete(st?.model_default) || concrete(preview?.model);
  const variant = variantLevel(engine, model);
  const effort = concrete(st?.effort) || variant || concrete(preview?.effort);
  const account = st?.account?.default ? "" : st?.account?.dir ?? preview?.account;
  const defaults = (!model || !effort) && account != null ? accountDefaults(view, cx, engine, account) : {};
  const origin = source => ({ config: "Account config", settings: "Account settings",
    last_session: "Last session" })[source] || "Engine default";
  const modelSource = concrete(st?.model) || (reported && reported !== st?.model_default) ? "Session status"
    : concrete(st?.model_default) ? "Account default" : model ? "Director settings" : origin(defaults.modelSource);
  const effortSource = concrete(st?.effort) ? "Session status" : variant ? "Model variant"
    : effort ? "Director settings" : origin(defaults.effortSource);
  return { ...(st ?? { limits: [] }), engine, model_label: model || defaults.model || "Default",
    effort: effort || defaults.effort || (acpEngine(engine) ? "" : "Default"), modelSource, effortSource };
}

// The words that fit, the most telling first. A character of small text takes about 6 px.
const fitting = (choices, room) => choices.find(words => words && words.length * 6 <= room) ?? null;

function leadHead(view, t, pub, roles, brief, cx) {
  let st = pub.status?.[pub.lead];
  const engine = st?.engine || roles?.lead.engine, width = view.headW ?? Infinity, head = measured(view, paneHead(t, "director-head-lead")).when(width < 230, el => el.gap(4));
  const place = view.project && st?.place?.repo !== view.project && live.get(view.spaceId)?.folder ? { cwd: view.project } : st?.place;
  const face = teamOf(live.get(view.spaceId)?.review?.cards?.root)?.lead, known = Boolean(st);
  let room = width - 20 - 126 - 8 - buttonSize.height; // the padding, the switch and the menu
  if (face?.avatar) { head.child(avatar(t, { id: "lead", ...face }, 20)); room -= 28; }
  if (face?.name && room > 260) { head.child(text(t, cut(face.name, 20), "control", t.text).font_medium().flex_none()); room -= cut(face.name, 20).length * 7 + 8; }
  let state = null, off = false, spare = 0;
  if (st) {
    const session = once(terminals).find(term => term.address === pub.lead);
    // Only the shell of its pane is there: before the first start, or after the lead ended.
    off = once(panes).some(p => p.terminal === pub.lead && p.program?.shell);
    state = off ? "stopped" : paneStatus(stateOf(session) || st.state, st, null, session?.state);
    st = { ...st, state };
  }
  if (fullEngine(engine)) st = sessionLabels(view, cx, engine, st, roles?.lead.engine === engine ? { ...roles.lead, account: view.leadAccountDir(roles.lead) } : null);
  const tip = sessionTip(view, engine, st, place);
  room -= warnings(view, t, engine, st).length * 22;
  let share = contextShare(st?.context);
  const pins = pinsButton(t, view, engine, room >= 60); // else the menu opens the list
  if (pins && room >= 60) room -= buttonSize.height + 8;
  if (share != null && room < 76) share = null; // the icon of the state comes first, and its hover has the context
  else if (share != null) room -= 52;
  if (state) {
    const name = off ? "Not running" : state === "blocked" ? "Needs you" : statusName(ICONS[state] ?? state), words = room >= 24 + name.length * 7;
    head.child(line(6).flex_none().tooltip(words ? tip : name + "\n" + tip).child(statusIcon(t, ICONS[state] ?? state, { label: name }))
      .when(words, el => el.child(text(t, name, "control", state === "blocked" ? t.attention : t.text))));
    room -= 28 + (words ? name.length * 7 : 0);
    spare = Math.max(0, "Needs you".length - name.length) * 7;
  }
  const model = st && (st.model_label || st.model), short = model && modelTag(engine, model, st.effort, true), full = model && hasModel(engine) && modelTag(engine, model, st.effort);
  const name = engine && paneEngine(view, engine, st?.engine_name);
  // "Auto-approve" goes before the model does, and after the agent's name, which the terminal below also says. It counts the longest
  // state, so it does not come and go with each turn.
  const sign = BASIC_MODES.yolo.length * 6 + 4, word = Boolean(full) && room - spare >= full.length * 6 + sign;
  if (word && view.accessOf(st)?.danger) room -= sign;
  const words = !st && view.ready ? "Waiting for the lead's first status…" : fitting([[name, full].filter(Boolean).join(" · "), full, short], room)
    ?? (name && name.length * 5 <= room ? name : null); // the name alone may use the slack of the estimate, so it stays from Idle to Working
  head.child(words ? text(t, words, "small", t.muted).flex_1().min_w(0).truncate().tooltip(tip) : div().flex_1())
    .children(warnings(view, t, engine, st, { word }));
  if (share != null) head.child(line(4).flex_none().tooltip(contextTip(engine, st.context)).child(gaugeIcon(t, share, share >= 85 ? t.attention : t.secondary))
    .child(text(t, Math.round(share) + "%", "small", t.muted)));
  return head.child(segmented(t, view, "director-lead-view", { label: "Lead", value: brief ? "brief" : "terminal",
    options: [{ value: "brief", label: "Brief" }, { value: "terminal", label: "Terminal" }], onChange: value => view.selectLead(value === "brief") })).when(pins, el => el.child(pins))
    .child(menu(t, view, "director-lead-more", { quiet: true, label: "Lead", anchor: "right", items: [
      ...pinItems(view, engine),
      { id: "settings", label: "Lead settings", icon: "settings", run: () => view.openSettings("lead") },
      { id: "restart", label: "Restart lead", icon: "play", hint: "when idle", disabled: !known,
        run: () => setShared("director.restart", { space: view.spaceId, folder: view.folder(), at: Date.now(), reason: "Restart requested" }) },
    ], trigger: (toggle, open) => iconButton(t, view, "director-lead-more", uiIcon(t, "more"), "More", toggle, { quiet: true, active: open }) }));
}

export function renderHead(view, t, cx) {
  const pub = live.get(view.space()?.id)?.batch || {}, roles = view.ready && !view.settingsError ? view.roles() : null;
  if (props()?.slot === "feed") {
    const devs = view.devs(once(terminals));
    return renderDevs(view, t, devs, pub.status, teamHead(view, t, roles, devs, pub, cx), roles, cx);
  }
  const data = live.get(view.spaceId), brief = data?.brief, header = leadHead(view, t, pub, roles, brief, cx);
  if (!brief) return header;
  const navigate = id => {
    if (data.brief !== brief) return;
    view.openItem({ folder: view.folder(), id });
  };
  const cards = data.review?.cards, teamDevs = view.devs(once(terminals));
  const running = cards?.root && TicketsPart.liveDevs(cards.root, teamDevs);
  const team = teamDevs.map(dev => {
    const { ticket, progress } = devWork(view, dev, cards, running), status = pub.status?.[dev.address], engine = devEngine(dev, status);
    const member = teammate(cards?.root, dev.labels?.["director.member"]), state = paneStatus(stateOf(dev) || status?.state, status, ticket, dev.state);
    return { id: dev.address, label: devName(member, devNumber(dev, cards)) || devShort(dev, cards), face: faceOf(t, member, engine), title: ticket?.title || dev.labels?.[TASK] || "",
      name: engine && paneEngine(view, engine, status?.engine_name), state: ICONS[state] ?? state, pct: progress?.pct, open: () => pickDev(view, dev.address) };
  });
  return v_flex().size_full().bg(t.panel).text_color(t.text).font_family(t.type.ui).child(header)
    .child(renderBrief(t, view, brief, team, data.message, navigate, dateTime, engine => paneEngine(view, engine),
      (id, exchange) => pinMark(t, view, id, exchange)));
}
