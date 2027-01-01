// The pages of the app, and everything it can do by name: one list for the command menu, the project menu, the
// shortcuts and their tooltips. view is the main class's instance, the copy that draws the bar. Never import main.js.
import { v_flex } from "gpui-base";
import { button, closePopover, keyRouter, line, modeIcon, openCommands, openPopover, popover, statusIcon, terminalBack, text } from "./components.js";
import { boardPages, buttonSize } from "./director.js";
import { ticketProgress } from "./ticket-model.js";
import { awayDialog, newTicketDialog } from "./dialogs.js";
import { pinCopied } from "./pins.js";
import { addonOn } from "./addons.js";
import { openPower } from "./power-button.js";
import { openGroups } from "./side.js";
import { leadGaps, leadNeeds, sections } from "./settings.js";
import { awayActive, base, decisionCount, decisionLevel, integrationOf, leadEngine, openCount, projectTag, projectTags, tilde, updates } from "./common.js";

// A page is one line here, its name in boardPages (director.js) and its content in renderPage() (main.js). A page that is
// not in boardPages does not exist yet, and is listed nowhere.
export const appPages = [
  { id: "overview", label: "Overview", icon: "overview", key: "o", tip: "The lead's terminal and the devs" },
  { id: "decisions", label: "Decisions", icon: "choice", key: "d", tip: "Nothing needs you" },
  { id: "board", label: "Board", icon: "board", key: "b", tip: "Every ticket" },
  { id: "chat", label: "Chat", icon: "chat", key: "c", tip: "What your agents say to each other" },
  { id: "team", label: "Team", icon: "team", key: "t", tip: "Who your lead can hand work to" },
  { id: "workflows", label: "Workflows", icon: "workflow", key: "w", tip: "Work that runs by itself" },
  { id: "a2a", label: "A2A", icon: "a2a", key: "a", tip: "Who reaches your lead from Discord, Slack or Telegram" },
].filter(page => page.id === "overview" || boardPages.includes(page.id));

// What a page has to say from outside: its count, and whether it waits for the user. The words go with the color.
export function pageState(view, { id, tip }) {
  const tickets = view.navTickets(), known = view.reviewState();
  if (id === "chat") {
    const waits = view.live?.chatWaits;
    return waits ? { waiting: true, tip: waits === 1 ? "A conversation waits for you" : `${waits} conversations wait for you` } : { tip };
  }
  if (id === "a2a") {
    const { drafts = 0, rules = 0 } = view.live?.a2aWaits ?? {};
    const said = [drafts && (drafts === 1 ? "A reply waits for you to send it" : `${drafts} replies wait for you to send them`), rules && "Pinned rules wait for your yes"].filter(Boolean);
    return said.length ? { waiting: true, tip: said.join("\n") } : { tip };
  }
  if (id !== "board" && id !== "decisions") return { tip };
  const found = id === "board" ? (tickets ? openCount(tickets) : known?.count) : tickets ? decisionCount(tickets) : known?.decisions;
  if (found === "!") return { count: "!", failed: true, tip: "Cannot read tickets" };
  const count = Number.isFinite(found) ? found : null;
  if (id === "board") return { count: count || null, tip: count == null ? tip : `${count} open ticket${count === 1 ? "" : "s"}` };
  return count > 0 ? { count, waiting: true, tip: count === 1 ? "1 decision needs you" : `${count} decisions need you` } : { tip: count === 0 ? tip : null };
}

// preset: a patch for the new ticket, such as { status: "todo" }.
export function newTicket(view, cx, preset) {
  const board = view.page === "board" && !view.boardNeedsProject() ? view.board : null;
  if (!board || board.error) return newTicketDialog(view);
  if (board.newTicket) board.newTicket(cx, preset);
  else if (!board.locked) board.startForm(null, cx, preset?.status);
}
export const openAway = view => awayDialog(view);
export const awayState = main => {
  const m = main?.live?.away;
  return awayActive(m) ? "away" : m && !m.returned_at ? "back" : null;
};
// The lead and dev as the project's settings describe them. null while they are read.
export const leadRoles = view => view.ready && !view.settingsError ? view.roles() : null;

const pageCommands = view => [
  ...appPages.map(({ id, label, icon, key }) => ({ id: "go-" + id, label, icon, section: "Go to", keys: "g " + key, keywords: "go to page",
    when: () => id !== view.page, run: cx => view.goTo(id, cx) })),
  { id: "settings", label: "Settings", icon: "settings", section: "Go to", keys: "g s", keywords: "preferences", run: () => view.openSettings() },
  { id: "new-ticket", label: "New ticket", icon: "plus", section: "Create", keys: "c", run: cx => newTicket(view, cx) },
];
// Only while a ticket is typed for. The last ones changed come first.
const ticketCommands = view => (view.navTickets()?.items || []).map(ticket => ({ id: "ticket-" + ticket.id, label: `${ticket.id}  ${ticket.title}`,
  keywords: [ticket.title, ticket.external?.key].filter(Boolean).join(" "), section: "Tickets", typed: true,
  icon: t => statusIcon(t, ticket.status, { pct: ticketProgress(ticket), paused: Boolean(ticket.paused_at) }),
  run: cx => view.openItem({ id: ticket.id, folder: view.folder() }, cx) }));

function leadCommands(view) {
  const show = brief => cx => { view.selectLead(brief); view.goTo("overview", cx); };
  const roles = leadRoles(view), dev = roles?.dev, away = awayState(view);
  const swap = !roles ? "Settings are not loaded yet" : dev.mode === "auto" ? "Engine review is for devs only"
    : leadNeeds(view, dev.engine, roles.lead);
  const section = "Lead", pub = view.live?.batch, engine = pub?.status?.[pub.lead]?.engine || roles?.lead.engine; // as the lead's header does
  return [
    { id: "lead-brief", label: "Show the brief", icon: "note", section, run: show(true) },
    { id: "lead-terminal", label: "Show the lead's terminal", icon: "lead", section, run: show(false) },
    { id: "autonomy", label: "Autonomy", icon: roles ? t => modeIcon(t, integrationOf(roles.lead), buttonSize.smallIcon) : "minus", section, disabled: !roles,
      hint: roles && `${integrationOf(roles.lead).label} · ${decisionLevel(roles.lead).label}`, keywords: "integration push permissions decides",
      run: cx => openPopover(view, AUTONOMY, cx) },
    { id: "away", label: away === "away" ? "Away, review or stop" : away === "back" ? "Read the return summary" : "I'm away", icon: "moon", section, run: () => openAway(view) },
    // Only these conversations can be read.
    ...leadEngine(engine) ? [{ id: "pin-copied", label: "Pin copied message", icon: "pin", section, keywords: "exchange clipboard paste", run: cx => pinCopied(view, cx) }] : [],
    { id: "restart-lead", label: "Restart lead", icon: "play", section, hint: "When it is idle", run: cx => {
      if (!view.restartLead(cx, "Restart requested")) view.notice = "The lead is not running.";
      cx.notify();
    } },
    { id: "swap", label: "Swap lead and devs", icon: "merge", section, disabled: Boolean(swap), tip: swap, keywords: "roles engine",
      items: [{ id: "swap-now", label: "Swap and restart the lead", hint: roles && `${view.engineName(dev.engine)} leads`, run: cx => view.swapRoles(cx) },
        // What Settings says before the same choice. Nothing to run.
        ...roles ? leadGaps(dev.engine).map((label, i) => ({ id: "swap-gap-" + i, label, tip: label, disabled: true })) : []] },
  ];
}
export const AUTONOMY = "director-autonomy";

// The answer to a check for updates shows for a few seconds. The notes are those of the versions not installed yet.
export const CHECK_SHOWN_MS = 5000;
// Director from a package: only the package's own tool can install the next version.
export const byHandDetail = () => `Your package manager updates Director. Paste this in a terminal:\n${updates.byHand.command}`;
export const updateResult = () => updates.result && Date.now() - updates.result.at < CHECK_SHOWN_MS ? updates.result : null;
export const releaseNotes = () => (updates.releases || []).filter(r => r.new && r.entries.length)
  .map(r => [`v${r.version}`, ...r.entries.map(entry => `• ${entry}`)].join("\n")).join("\n\n");

// Update would drop these texts. Where the update was asked for, one question lists them: three, then how many more.
const DISCARD = "director-update-discard", LISTED = 3;
export function askUpdate(view, cx, texts) {
  view.updateDrops = texts;
  openPopover(view, DISCARD, cx, { back: view.directorPopover?.back || (view.part === "main" ? terminalBack(view) : view.keys?.handle) });
}
export const updateQuestion = (t, view) => popover(t, view, DISCARD, { label: "Discard unsaved text and update?", width: 340, anchor: "right", quiet: true, content(close) {
  const texts = view.updateDrops, more = texts.length - LISTED;
  return v_flex().w_full().gap(12).child(text(t, "Discard unsaved text and update?", "control", t.text).font_medium())
    .child(v_flex().w_full().gap(4).children(texts.slice(0, LISTED).map(words => text(t, words, "control", t.secondary).w_full().truncate()))
      .when(more > 0, el => el.child(text(t, `and ${more} more`, "small", t.muted))))
    .child(line(8).justify_end().child(button(t, view, DISCARD + "-back", "Keep editing", (_, cx) => close(cx), "ghost"))
      .child(button(t, view, DISCARD + "-send", "Discard and update", (_, cx) => { closePopover(view, cx); view.installUpdate(cx, true); }, "danger")));
} });

function appCommands(view) {
  const version = view.versionInfo(), folder = view.folder(), tag = leadRoles(view) && projectTag(view), label = tag && tag !== "none" && projectTags[tag];
  const update = updates.latest && !updates.busy;
  return [
    // The sections of Settings, in its order and its categories. Each one has a direct way in. The Changelog is the last one, under its own id.
    ...sections().flatMap(([title, items]) => items.filter(([id]) => id !== "changelog").map(([id, label]) => ({ id: "settings-" + id, label, icon: "settings",
      section: "Settings · " + title, keywords: `settings ${label} ${title}`, keys: id === "keyboard" ? "?" : undefined, run: () => view.openSettings(id) }))),
    { id: "changelog", label: "Changelog", icon: "note", section: "Settings · Director", keywords: "releases what's new", run: () => view.openSettings("changelog") },
    { id: "side-panel", label: view.filesWanted() ? "Hide the Inspector" : "Show the Inspector", icon: "panel", section: "View", keywords: "files tickets usage",
      run: cx => view.toggleFiles(cx) },
    { id: "layout", label: "Reset the layout", icon: "grid", section: "View", keywords: "panes columns sizes", tip: "Recreate missing panes and set the sizes again",
      run: cx => { view.goTo("overview", cx); view.ensure(true, cx); } },
    { id: "update", label: update ? `Update to v${updates.latest}` : updates.busy ? "Updating…" : updates.checking ? "Checking for updates…" : "Check for updates",
      icon: "push", section: "App", disabled: Boolean(updates.busy || updates.checking), run: cx => update ? view.installUpdate(cx) : view.checkForUpdate(cx) },
    ...(version ? [{ id: "version", label: version.label, icon: "link", section: "App", hint: "Copy", tip: version.tip, keywords: "version commit copy",
      run: cx => cx.write_to_clipboard(version.full) }] : []),
    { id: "folder", label: base(folder), icon: "folder", section: "App", hint: "Copy path", tip: tilde(folder), keywords: "folder path copy " + folder,
      run: cx => cx.write_to_clipboard(folder) },
    { id: "tag", label: "Project tag", icon: "label", section: "App", hint: label || "None", run: () => view.openSettings("general") },
    { id: "uninstall", label: "Remove Director…", icon: "minus", section: "App", danger: true, keywords: "uninstall", run: () => view.removeDirector() },
    { id: "exit", label: "Exit Director", icon: "close", section: "App", danger: true, run: () => view.exitDirector() },
    ...(addonOn("groups") ? [{ id: "groups", label: "Groups in the sidebar", icon: "layers", section: "App", keywords: "group color folder spaces", run: () => { openGroups(); } }] : []),
    ...(addonOn("power") ? [{ id: "power", label: "Quit Herdr", icon: "power", section: "App", danger: true, keywords: "power off close shut down stop", run: () => { openPower(); } }] : []),
  ];
}

/* Every command: { id, label, icon, section, keys, when(), run(cx), items }. The page on screen adds its own with
 * pageCommands(): they come first, under a section such as "This ticket". */
export const commands = view => [...view.pagePart?.pageCommands?.() || [], ...pageCommands(view), ...ticketCommands(view), ...leadCommands(view), ...appCommands(view)];
// Some of them, in this order, for a menu. "-" is a line. A command that does not apply now is left out.
export function pickCommands(view, ids) {
  const all = new Map([...pageCommands(view), ...leadCommands(view), ...appCommands(view)].map(item => [item.id, item]));
  const found = ids.map(id => id === "-" ? id : all.get(id)).filter(item => item === "-" || (item && (!item.when || item.when())));
  // A line only between two commands.
  return found.filter((item, i) => item !== "-" || (i > 0 && found[i - 1] !== "-" && found.slice(i).some(next => next !== "-")));
}
// The menu gives the keyboard back to the page, or to the terminal that had it.
export const openSearch = (view, cx) => openCommands(view, cx, { back: terminalBack(view) || view.keys?.handle });

// The keys that work on every page. A page adds its own letters, never one of these.
function globalKeys(view) {
  return { "mod-k": cx => openSearch(view, cx), "?": () => view.openSettings("keyboard"),
    ...Object.fromEntries(pageCommands(view).map(item => [item.keys, item.run])) };
}
/* One router, made in init. It asks the page on screen, all optional: pageKeys() → { chord: cx => … },
 * pageList() → the createList() it shows, pageDialog() → the keys of an open dialog, or null. On Overview it is quiet: a
 * click there must leave the keyboard to the terminals. */
export const appKeys = (view, cx) => keyRouter(view, cx, { quiet: () => !view.paged, part: () => view.pagePart, global: () => globalKeys(view),
  page: () => view.pagePart?.pageKeys?.(), list: () => view.pagePart?.pageList?.(), dialog: () => view.pagePart?.pageDialog?.() });
