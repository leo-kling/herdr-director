// The shell of the app: the bar, the same on every page, and the frame of the page under it.
// view is the main class's instance. Never import main.js.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, settings, theme, window } from "herdr";
import { commandMenu, directorMark, hover, iconButton, keyText, line, menu, modeIcon, popover, popoverOpen, pressable, smallButton, statusIcon, text, toastLayer, transition, uiIcon } from "./components.js";
import { AUTONOMY, appPages, awayState, commands, leadRoles, newTicket, openAway, openSearch, pageState, pickCommands, releaseNotes, updateQuestion, updateResult, byHandDetail } from "./commands.js";
import { radius, size, type } from "./director.js";
import { DECISION_PRESETS, INTEGRATIONS, autonomyTip, base, changedPlaybookCopy, decisionLevel, engineIn, integrationOf, outsideGit, redraw, restartQueued, toolPath, unverified, updates } from "./common.js";
import { awakeUntil, stopTimer } from "./awake.js";
import { awayTime } from "./dialogs.js";
import { autonomyFields, wrapTip } from "./settings.js";
import { dateTime } from "./terms.js";
import { proposalNotice } from "./proposal.js";
import { coverLayer, covers, measureTab, paneLook } from "./cover.js";
import { iconNotice, projectsNotice, startupNotice } from "./offer.js";

function measureBar(view, { width }, cx) {
  view.measureWindow();
  if (width !== view.barWidth) { view.barWidth = width; cx.notify(); }
}

export function barSpace(view) {
  return view.barWidth ? view.barWidth / (settings().zoom || 1) : view.viewport?.width || 1440;
}

const searchItem = view => ({ id: "search", label: "Search", icon: "search", keys: "mod-k", run: cx => openSearch(view, cx) });
// The project's own menu. The commands come from commands.js, in this order.
const PROJECT_MENU = ["folder", "tag", "version", "-", "settings", "changelog", "update", "-", "restart-lead", "swap", "layout", "-", "exit", "uninstall"];
function projectMenu(t, view, trigger, ids = PROJECT_MENU) {
  const items = () => [searchItem(view), "-", ...pickCommands(view, ids)];
  return menu(t, view, "director-project", { label: "Project", search: false, width: 260, trigger, items, quiet: true });
}

// The two marks of the bar: what happens to reviewed work, then what the lead decides. null while the settings are read.
const autonomyModes = roles => roles && [integrationOf(roles.lead), decisionLevel(roles.lead)];
function autonomyPopover(t, view, trigger, anchor) {
  const roles = leadRoles(view);
  return popover(t, view, AUTONOMY, { trigger, width: 360, anchor, label: "Autonomy", quiet: true, content: () => roles
    ? autonomyFields(t, view, { lead: roles.lead, change: (cx, edit) => saveLead(view, cx, roles, edit) })
    : text(t, view.settingsError || "Loading settings…", "control", t.muted).whitespace_normal() });
}
/* The 44 px header of a page, under the bar. part draws the page. title: words or an element, only when it says more than
 * the bar, which already names the page. count: words beside it. back(cx) puts a back button first. left and right: elements after the title and at the end. */
export function viewHeader(t, part, { title, count, back, left = [], right = [] }) {
  return line(8).id("view-header").flex_none().w_full().h(size.viewHeader).pl(back ? 8 : 16).pr(12).bg(t.panel).border_b_1().border_color(t.divider)
    .when(back, el => el.child(iconButton(t, part, "view-back", uiIcon(t, "back"), `Back (${keyText("escape")})`, (_, cx) => back(cx))))
    .when(title, el => el.child(typeof title === "string" ? text(t, title, "control", t.text).font_medium().min_w(0).truncate().role("heading") : title))
    .when(count != null, el => el.child(text(t, count, "small", t.muted).flex_none()))
    .children(left.filter(Boolean)).child(div().flex_1()).children(right.filter(Boolean));
}
/* The page around it. filters: the 36 px line under the header, only when there is something in it. side: a panel at the
 * right. It also draws the toast of part: showToast(part, cx, …). */
export function pageFrame(t, part, { header, filters, body, side }) {
  return v_flex().relative().size_full().min_h(0).min_w(0).overflow_hidden().bg(t.panel).text_color(t.text).font_family(t.type.ui).text_size(type.control)
    .child(header)
    .when(filters, el => el.child(line(8).flex_none().w_full().min_h(size.filterBar).px(16).border_b_1().border_color(t.divider).child(filters)))
    .child(h_flex().flex_1().w_full().min_h(0).min_w(0).items_stretch().child(v_flex().flex_1().min_w(0).min_h(0).child(body))
      .when(side, el => el.child(v_flex().flex_none().min_h(0).border_l_1().border_color(t.divider).child(side))))
    .child(toastLayer(t, part));
}
// ── The bar: one row above the terminals or the page. A click there never takes the keyboard from a terminal. ──
const GAP = 4, PAD = 10, COUNT = 20, COUNTED = ["decisions", "board"];
// Herdr measures no text for a mod. This is a little more than what the letters of the interface take at 13 px.
const room = words => Math.ceil(words.length * 7.2);
const nameRoom = () => Math.max(...appPages.map(page => room(page.label)));
const pageRoom = page => 38 + room(page.label) + (COUNTED.includes(page.id) ? 6 + COUNT : 0);
// The two marks of Autonomy with the widest words, so that another mode moves nothing around them. Without words: the icons alone.
const widest = modes => Math.max(...modes.map(mode => room(mode.label)));
const autonomyRoom = words => words ? 12 + 22 + widest(INTEGRATIONS) + 14 + 22 + widest(DECISION_PRESETS) + 18 : 12 + 16 + 8 + 16;
const total = rooms => rooms.reduce((sum, wide) => sum + wide + GAP, 0);

/* How the bar gives way: the words of Autonomy and Away first (right), then the last pages, which go in the "More" menu
 * at their end (shown: how many stay out of it), then one menu for all of them (single), and last the project's name (bare).
 * A page always has its name: the menu says the current one when it holds it. */
const STEPS = [{ right: true }, {}, { shown: 5 }, { shown: 4 }, { shown: 3 }, { shown: 2 }, { single: true }, { single: true, bare: true }];
function needed(step, { name, away, extra }) {
  const project = step.bare ? 50 : Math.min(200, 58 + room(name));
  const pages = total([...(step.single ? [] : appPages.slice(0, step.shown).map(pageRoom)), ...(step.single || step.shown ? [56 + nameRoom()] : [])]);
  // A notice always has room for its icon.
  const right = [50, ...extra.map(words => 24 + room(words)), autonomyRoom(step.right), step.right && away ? 38 + room("Summary") : 28, 28, 28];
  return 2 * PAD + project + GAP + 13 + GAP + pages + total(right);
}
// The same step for the same width, whatever the page. spare: what is left for the words of a notice.
export function barStep(width, { name = "", away = false, extra = [] } = {}) {
  const facts = { name, away, extra }, step = STEPS.find(step => needed(step, facts) <= width) || STEPS.at(-1);
  return { ...step, spare: Math.max(0, width - needed(step, facts)) };
}

// The highlight fades from one page to the other. Its place never changes.
const highlight = (t, id, active) => transition(t, div().id(id + "-on").absolute().inset_0().rounded(radius.action).bg(t.selected).opacity(active ? 1 : 0), "opacity", "view");
// A page that waits for the user without a number has a dot on its icon: it moves nothing when it comes.
function pageIcon(t, icon, active, { dot, waiting }) {
  const drawn = uiIcon(t, icon, 16, waiting ? t.action : active ? t.text : t.secondary);
  return dot ? div().relative().flex_none().child(drawn).child(div().absolute().top(-2).right(-3).size(6).rounded_full().bg(t.action)) : drawn;
}
function barItem(t, view, page) {
  const { count, waiting, failed, tip } = pageState(view, page), counted = COUNTED.includes(page.id), active = view.page === page.id, id = "director-" + page.id;
  const said = tip ? `${page.label} · ${tip}` : page.label;
  const el = line(6).id(id).relative().flex_none().h(size.barItem).px(8).rounded(radius.action).aria_selected(active)
    .tooltip(said).child(highlight(t, id, active));
  if (!active) hover(t, el, view, id);
  return pressable(t, view, el, id, (_, cx) => view.goTo(page.id, cx), said)
    .child(pageIcon(t, page.icon, active, { waiting, dot: waiting && !counted }))
    .child(text(t, page.label, "control", active ? t.text : t.secondary).flex_none())
    // Its room stays without a number, so that the pages after it never move.
    .when(counted, el => el.child(line(0).id(id + "-count").flex_none().min_w(COUNT)
      .when(count != null, el => el.child(text(t, count, "small", failed ? t.danger : waiting ? t.action : t.muted)))));
}
const PAGES_MENU = "director-pages";
// The pages without room: "More" at the end of the others, or all of them. It names the current page, in a room of its own.
function pagesMenu(t, view, pages, single) {
  const now = pages.find(page => page.id === view.page), states = pages.map(page => [page, pageState(view, page)]);
  const waits = states.filter(([page, { waiting }]) => waiting && page !== now).map(([page, { tip }]) => `${page.label} · ${tip}`);
  const items = () => states.map(([page, { count, waiting, tip }]) => ({ id: page.id, label: page.label, icon: page.icon, keys: "g " + page.key, checked: page === now, tip,
    hint: count != null ? String(count) : waiting ? "Waits for you" : null, run: cx => view.goTo(page.id, cx) }));
  return menu(t, view, PAGES_MENU, { label: "Pages", search: false, width: 260, items, quiet: true, trigger: (toggle, open) => {
    const said = [single ? now?.label ?? "Pages" : "More pages", ...waits].join("\n");
    const el = line(6).id(PAGES_MENU).relative().flex_none().h(size.barItem).px(8).rounded(radius.action).tooltip(said).child(highlight(t, PAGES_MENU, single || Boolean(now) || open));
    if (!single && !now && !open) hover(t, el, view, PAGES_MENU);
    return pressable(t, view, el, PAGES_MENU, toggle, said.replaceAll("\n", ", "))
      .child(pageIcon(t, now?.icon ?? "more", single || Boolean(now), { dot: waits.length > 0 }))
      .child(text(t, now?.label ?? (single ? "Pages" : "More"), "control", single || now ? t.text : t.secondary).flex_none().w(nameRoom()))
      .child(uiIcon(t, "chevron-down", 12, t.muted));
  } });
}

/* What the bar has to say, the most urgent first: { id, label, detail, failed, calm, actions, dismiss }. The first one is
 * read in the bar, and a click shows them all with what can be done about each. */
function barNotices(view, roles, lead) {
  const found = [], mine = updates.space === view.spaceId && updates.notice, add = (id, label, more) => found.push({ id, label, ...more });
  const dropUpdate = () => { updates.notice = null; redraw(); };
  const issue = view.settingsError || view.toolError || (view.statusMissing && `Cannot run director-status. Check python3 and ${toolPath("director-status")}`)
    || (view.statusLate > 2 && "director-status is slow to answer. Showing the last known status.");
  // The answer to a check the user just asked for goes first, for a few seconds.
  if (updates.checking) add("checking", "Checking for updates…", { calm: true });
  else if (updateResult()) add("checked", updateResult().ok ? "Director is up to date" : "Check failed", { calm: updateResult().ok, failed: !updateResult().ok, detail: updateResult().tip });
  if (updates.busy) add("updating", "Updating Director…", { calm: true });
  if (issue) add("issue", issue, { failed: true });
  for (const [key, source] of [["awakeAway", "I'm away"], ["awakeFlows", "Workflows"]]) {
    const timer = view.live?.[key];
    if (!timer) continue;
    add(key, timer.error || awakeUntil(timer), {
      short: timer.error ? "Timer stopped" : "Awake", icon: timer.error ? null : "bolt", failed: Boolean(timer.error),
      detail: timer.error ? source : `${source} · Prevents automatic sleep. The screen can lock and turn off.`,
      actions: [[key + "-stop", timer.error ? "Dismiss" : "Stop timer", cx => cx.spawn(async cx => { await stopTimer(view.live, key, timer); cx.notify(); }),
        "Leave the work running"]]
    });
  }
  const icon = iconNotice(view), offered = icon?.id === "icon-offer" ? icon : icon ? null : projectsNotice(view), startup = startupNotice(view);
  if (icon && !offered) found.push(icon);
  if (startup) found.push(startup);
  if (mine && updates.failed) add("update-failed", mine, { failed: true, dismiss: dropUpdate });
  // Asked before the layout was finished: see afterLayout.
  if (view.queued) add("queued", view.paged ? "The lead waits for Overview" : "The lead is next, once the layout is ready", { calm: true,
    actions: view.paged ? [["queued-overview", "Open Overview", cx => view.goTo("overview", cx)]] : [] });
  const restart = view.queuedRestart;
  if (restart) add("restart", restartQueued, { actions: [["cancel-restart", "Cancel", () => view.cancelRestart(restart)]] });
  if (lead?.program?.shell && view.needsConsent()) add("consent", outsideGit, { short: "No Git" });
  else if (view.notice && !(restart && view.notice === restartQueued)) add("notice", view.notice, { short: view.notice.startsWith("Folder not found") ? "No folder" : view.notice === view.watchNotice && "No sync", dismiss: () => { view.notice = null; },
    actions: view.notice === unverified ? [["layout", "Reset the layout", cx => { view.goTo("overview", cx); view.ensure(true, cx); }]] : [] });
  if (mine && !updates.failed) add("updated", mine, { dismiss: dropUpdate, actions: engineIn(lead) ? [["update-restart", "Restart lead", cx => {
    if (view.restartLead(cx, "Director updated")) dropUpdate();
  }, "Restarts when the lead is idle"]] : [] });
  const old = view.outdated;
  if (old && old.target === view.owned.lead && engineIn(lead)) {
    const version = v => v ? "v" + v : "unknown";
    const reason = old.current ? "No acknowledgement for the installed playbook."
      : changedPlaybookCopy(old) || `Lead ${version(old.version)}, installed ${version(old.current_version)}.`;
    add("outdated", old.current ? "Lead hasn't read the playbook" : "Lead outdated", {
      detail: `${reason}\nLast reminder: ${old.notified_at ? dateTime(old.notified_at) : "never"}.`, actions: [
        ["reread", "Tell it to re-read", () => { view.remindLead = old; view.nextLeadSync = 0; }, "Reminds the lead when it is idle"],
        ["lead-restart", "Restart lead", cx => { if (view.owned.lead === old.target) view.restartLead(cx, "Director updated"); }, "Restarts when the lead is idle"]] });
  }
  const proposal = proposalNotice(view);
  if (proposal) found.push(proposal);
  if (updates.latest && !updates.busy) add("update", `Update to v${updates.latest}`, { short: "Update", icon: "push", calm: true, detail: releaseNotes() || "Downloads and installs the new version.",
    actions: [["update", "Update", cx => view.installUpdate(cx)]] });
  if (updates.byHand) add("update-by-hand", `Director v${updates.byHand.version} is out`, { short: "New version", icon: "push", calm: true, detail: byHandDetail(),
    actions: [["copy-update", "Copy the command", cx => cx.write_to_clipboard(updates.byHand.command)]] });
  if (offered) found.push(offered);
  return found;
}
const NOTICES = "director-notice";
// The notice, its short name or as many whole words as fit. The tooltip and the menu under it say it in full.
function noticeWords({ label, short }, space) {
  const most = Math.min(320, space);
  for (const said of [label, short]) if (said && room(said) <= most) return said;
  if (short) return null;
  const words = label.split(" ");
  while (words.length && room(words.join(" ")) + 8 > most) words.pop();
  return words.join("").length > 5 ? words.join(" ") + "…" : null;
}
const noticeIcon = (t, { icon, calm, failed }) => icon ? uiIcon(t, icon, 16, t.secondary) : calm ? null : statusIcon(t, failed ? "error" : "warning");
// null when there is nothing to say: GPUI refuses it as a child.
function noticesPopover(view, t, found, spare) {
  const [first] = found, more = found.length - 1;
  if (!first) {
    // Nothing left to say while it was open: the keys belong to the bar again.
    if (popoverOpen(view) === NOTICES) view.directorPopover.open = null;
    return null;
  }
  const said = first.label + (more ? `, and ${more} more` : ""), words = noticeWords(first, spare + (more ? -6 : 16));
  const icon = noticeIcon(t, first) || (words ? null : uiIcon(t, "push", 16, t.secondary));
  // Only a named notice is followed by "+N". Otherwise count all of them in the reserved 50 px and spare room.
  const total = `${found.length} notice${more ? "s" : ""}`;
  const count = room(total) <= spare + 20 ? total : String(found.length);
  return popover(t, view, NOTICES, { width: 360, anchor: "right", label: "Notices", quiet: true, shrink: true, trigger: (toggle, open) => {
    const el = line(6).id(NOTICES).flex_none().min_w(28).h(size.barItem).px(words ? 6 : 4).rounded(radius.action).role("status").tooltip(said)
      .when(open, el => el.bg(t.selected));
    if (!open) hover(t, el, view, NOTICES);
    return pressable(t, view, el, NOTICES, toggle, said).when(icon, el => el.child(icon))
      .child(text(t, words || count, "control", t.secondary).flex_none()).when(words && more > 0, el => el.child(text(t, "+" + more, "small", t.muted).flex_none()));
  }, content: close => v_flex().w_full().gap(12).children(found.map((notice, i) => line(8).items_start().w_full().when(i > 0, el => el.pt(12).border_t_1().border_color(t.divider))
    .when(noticeIcon(t, notice), el => el.child(line(0).flex_none().h(18).child(noticeIcon(t, notice))))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(text(t, notice.label, "control", t.text).whitespace_normal())
      .when(notice.detail, el => el.child(text(t, notice.detail, "small", t.muted).whitespace_normal().max_h(180).overflow_hidden()))
      .when(notice.actions?.length || notice.dismiss, el => el.child(line(6).pt(4)
        .children((notice.actions || []).map(([id, label, act, tip]) => smallButton(t, view, "director-" + id, label, (_, cx) => {
          // The question of Update takes the place of the notices, and the keyboard with it.
          if (id !== "update") close(cx);
          act(cx);
          if (popoverOpen(view) === NOTICES) close(cx);
          cx.notify();
        }, "secondary", null, { quiet: true, tip })))
        .when(notice.dismiss, el => el.child(smallButton(t, view, `director-${notice.id}-dismiss`, "Dismiss", (_, cx) => { close(cx); notice.dismiss(); cx.notify(); }, "ghost", null, { quiet: true })))))))) });
}

// The bar, with the page under it unless Overview is on screen. Until Herdr has made the pane small again, the page stays.
const SETTING_UP = "Setting up…";
export function renderShell(view, t, cx) {
  const layer = covers(view) && coverLayer(t, view), root = barAndPage(view, t, cx);
  return layer ? div().relative().size_full().child(root).child(layer) : root;
}
function barAndPage(view, t, cx) {
  const open = view.paged || Boolean(view.mine()?.zoomed);
  if (view.exiting) return line(8).size_full().px(16).font_family(t.type.ui).child(text(t, "Exiting Director…", "control", t.secondary));
  // The loader is for a tab that has no bar yet. A later pass, such as after a page, leaves the bar where it is.
  if (!open && (view.building ? !view.building.expired && !view.barSeen : view.barAlone())) return view.renderLoader(t);
  const lead = view.leadOf(view.inTab());
  // The pane list can still be incomplete while the window is hidden.
  if (!open && !view.building && !view.builtAt && !lead && !view.legacyIssue && window()?.visible === false) return view.renderLoader(t);
  const roles = leadRoles(view), name = base(view.folder()), state = awayState(view), guarded = view.needsConsent() && lead?.program?.shell;
  const start = lead?.program?.shell && (guarded ? "Start anyway" : "Start lead");
  const step = barStep(barSpace(view), { name, away: Boolean(state), extra: start ? [start] : [] });
  if (lead) view.barSeen = true;
  // What the bar has to say goes before the words of a layout on its way.
  const found = barNotices(view, roles, lead), busy = view.building && !view.paged && step.spare >= room(SETTING_UP) + 16 + (found.length ? Math.min(180, room(found[0].label)) : 24);
  const project = projectMenu(t, view, (toggle, open) => {
    const el = line(8).id("director-project").min_w(0).max_w(200).h(size.barItem).px(6).rounded(radius.action).when(open, el => el.bg(t.selected))
      .tooltip(`${name} · Project, version and Exit`);
    if (!open) hover(t, el, view, "director-project");
    return pressable(t, view, el, "director-project", toggle, `Project ${name}`).child(directorMark(t, { size: 16 }))
      .when(!step.bare, el => el.child(text(t, name, "control", t.text).font_medium().min_w(0).truncate())).child(uiIcon(t, "chevron-down", 12, t.muted));
  });
  const modes = autonomyModes(roles), away = view.live?.away;
  const autonomy = () => autonomyPopover(t, view, (toggle, open) => {
    const el = line(step.right ? 14 : 8).id(AUTONOMY).flex_none().h(size.barItem).px(6).rounded(radius.action).when(open, el => el.bg(t.selected))
      .tooltip(modes ? wrapTip(autonomyTip(roles.lead), 72) : "Autonomy · How much the lead does alone");
    if (!open) hover(t, el, view, AUTONOMY);
    return pressable(t, view, el, AUTONOMY, toggle, `Autonomy, ${modes ? modes.map(mode => mode.label).join(", ") : "loading"}`)
      .children(modes ? modes.map((mode, i) => line(6).flex_none().child(modeIcon(t, mode)).when(step.right, el => el.child(text(t, mode.label, "control", t.secondary).flex_none())
        .when(i === 1, el => el.child(uiIcon(t, "chevron-down", 12, t.muted))))) : [0, 1].map(() => uiIcon(t, "minus", 16, t.muted)));
  }, "right");
  const until = state === "away" && `Away until ${awayTime(away.until)} · ${away.tickets.length} ticket${away.tickets.length === 1 ? "" : "s"}`;
  const awayTip = until ? `${until} · Review or stop` : state === "back" ? "Return summary · What happened while you were away" : "I'm away · Let the lead go on alone for a while";
  // The same elements at the same places on every page. Only the highlight moves.
  const bar = line(GAP).id("director-bar").relative().flex_none().w_full().h(size.viewHeader).px(PAD).overflow_hidden().bg(t.backdrop).text_color(t.text).font_family(t.type.ui)
    .on_size_change((size, cx) => measureBar(view, size, cx))
    .child(div().min_w(0).child(project)).child(div().flex_none().w(1).h(16).mx(6).bg(t.divider))
    .when(!step.single, el => el.children(appPages.slice(0, step.shown).map(page => barItem(t, view, page))))
    .when(step.shown || step.single, el => el.child(pagesMenu(t, view, step.single ? appPages : appPages.slice(step.shown), step.single)))
    .child(line(0).flex_1().min_w(0).justify_end().children([noticesPopover(view, t, found, step.spare - (busy ? room(SETTING_UP) + 16 : 0))].filter(Boolean)))
    .when(busy, el => el.child(text(t, SETTING_UP, "control", t.secondary).flex_none().px(6)))
    .when(start, el => el.child(smallButton(t, view, "director-start", start, (_, cx) => {
      if (guarded) view.notice = null;
      view.startLead(cx, guarded ? view.folder() : null);
    }, "primary", null, { quiet: true, tip: guarded ? `Start the lead in ${view.folder()}` : roles ? view.leadSummary(roles.lead, cx) : "Reload settings and try again" })))
    .child(line(0).flex_none().min_w(autonomyRoom(step.right)).justify_end().child(autonomy()))
    .child(state && step.right ? smallButton(t, view, "director-away", state === "away" ? "Away" : "Summary", (_, cx) => openAway(view, cx), "ghost", uiIcon(t, "moon", 16, t.secondary), { quiet: true, tip: awayTip })
      : iconButton(t, view, "director-away", uiIcon(t, "moon"), awayTip, () => openAway(view), { quiet: true }))
    .child(iconButton(t, view, "director-new-ticket", uiIcon(t, "plus"), `New ticket (${keyText("c")})`, (_, cx) => newTicket(view, cx), { quiet: true }))
    .child(iconButton(t, view, "director-settings", uiIcon(t, "settings"), `Settings (${keyText("g s")})`, () => view.openSettings(), { quiet: true }));
  // On Overview the keyboard is in a terminal, so Herdr fades the bar and draws a line under it. A page looks the same.
  const look = paneLook() || {}, own = theme() || {}, back = own.background || t.background, veil = Number(look.veil) || 0;
  if (veil && focused()?.pane === view.mine()?.pane) bar.child(div().id("director-veil").absolute().inset_0().bg(back).opacity(veil));
  const edge = () => div().flex_none().w_full().pt(Math.max(0, Number(look.gap) || 0)).bg(back).child(div().w_full().h(1).bg(own.border || t.divider));
  bar.child(div().absolute().right(PAD).bottom(0).child(updateQuestion(t, view)));
  const root = v_flex().id("director-root").relative().size_full().bg(t.backdrop).child(bar)
    .when(open, el => el.on_size_change(size => measureTab(view, size)))
    .when(open, el => el.child(edge()).child(div().id("director-page").flex_1().w_full().min_h(0).child(view.renderPage(t, cx))))
    .child(commandMenu(t, view, { commands: () => commands(view), popup: !open })).when(view.keys, el => el.child(view.keys.hint(t)));
  return view.keys ? view.keys.root(root) : root;
}

// One change of the lead's settings, in the order of the clicks: each one merges into the write before it.
function saveLead(view, cx, roles, lead) {
  const edits = view.leadEdits ??= [], folder = view.folder();
  edits.push({ folder, roles, lead });
  if (edits.length > 1) return;
  cx.spawn(async cx => {
    while (edits.length) {
      const edit = edits[0];
      try {
        if (edit.folder === view.folder()) {
          await view.saveRoles({ lead: edit.lead }, edit.roles);
          if (edits[1]?.folder === edit.folder) edits[1].roles = view.roles();
        }
      } catch (e) {
        view.notice = String(e?.message ?? e);
      }
      edits.shift();
      cx.notify();
    }
  });
}
