// The I'm away and Exit dialogs, with the card shown when you return.
// view is the main class's instance. Never import main.js.
import { div } from "gpui-kit";
import { Input, InputState, ScrollHandle, v_flex } from "gpui-base";
import { exec, hc, home, appHome, readTextFile, terminals, run, props, openOverlay, closeOverlay, notify } from "herdr";
import { button, checkbox, checkMark, createInput, data, directorMarkPath, followTab, iconButton, input, keyRouter, keyText, line, modeIcon, own, row, segmented, settingRow, smallButton, statusIcon, text, toggle, uiIcon, viewport } from "./components.js";
import { buttonSize, devTerminalName, radius, validDevSlug } from "./director.js";
import { READ } from "./gitstat.js";
import { MOD, PROJECT, ROLE, TASK, acpEngine, awayActive, awayLimit, base, clock, devNumber, devSlug, engineIn, integrationName, integrationOf, integrationTip, isFiles, isHead, leadRow, live, localTerminal, numberedTitle, projectWorktrees, settingsDir, stateOf, tool, toolPath, validDevLimit, once } from "./common.js";
import { awakeHint, awakeLabel, awakeUntil, awayDeadline, batteryWarning, cancelTimer, checkBattery, startTimer, stopTimer } from "./awake.js";
import { dateTime } from "./terms.js";

export const awayTime = seconds => {
  const ms = seconds * 1000;
  return new Date(ms).toDateString() === new Date(Date.now()).toDateString() ? clock(ms) : dateTime(ms);
};

// ── The frame of a small dialog: a 44 px title, what it says, and a 52 px foot. It is as tall as its content, up to most of the window. ──
const AWAY = 480, NEW_TICKET = 640, EXIT = 440;
// Herdr's own frame is rounder than a page inside it, whose corners then stick out. Open with frame: "none" and draw it here.
export const dialogBox = (t, el) => el.rounded(radius.dialog).border_1().border_color(t.stroke).shadow_2xl();
const fitWidth = (view, most) => {
  view.measureWindow();
  return view.viewport?.width / view.viewport?.zoom * 0.92 < most ? 0.92 : most;
};
export function dialogFrame(view, t, id, { title, icon, about, close, body, note, error, actions }) {
  const scroll = view.awayScroll;
  const edge = field => div().absolute().size(0).overflow_hidden().child(Input.new(field));
  // Inside the focus boundary leave room for Herdr's bar, then the title and foot.
  const height = Math.max(216, viewport().height * 0.88 - (scroll ? 36 : 0));
  const area = v_flex().id(id + "-scroll").w_full().max_h(height - 96);
  if (scroll) {
    const rows = body.flat().filter(Boolean);
    view.awayEnd = rows.length - 1;
    // On X11 Shift+Tab can arrive without a Tab release. Follow the row where Shift comes up.
    area.min_h(0).track_scroll(scroll).overflow_y_scroll().children(followTab(scroll, rows.map((row, i) =>
      v_flex().w_full().flex_none().when(!i, r => r.pt(8)).when(i === view.awayEnd, r => r.pb(8)).child(row)
        .on_modifiers_changed(({ modifiers }, cx) => {
          if (!modifiers.shift && view.awayShift !== i) { scroll.scroll_to_item(i); cx.notify(); }
          view.awayShift = i;
        }))));
  } else area.overflow_y_scrollbar().child(v_flex().w_full().flex_none().py(8).children(body.filter(Boolean)));
  const root = dialogBox(t, v_flex().id(id)).w_full().overflow_hidden().bg(t.raised).text_color(t.text).text_size(t.type.control)
    .child(line(8).flex_none().h(44).pl(16).pr(8).border_b_1().border_color(t.divider)
      .when(icon, el => el.child(icon)).child(text(t, title, "control", t.text).font_medium().flex_none().role("heading"))
      .child(text(t, about, "control", t.muted).flex_1().min_w(0).truncate())
      .when(close, el => el.child(iconButton(t, view, id + "-close", uiIcon(t, "close"), "Close (Esc)", () => closeOverlay(props().overlay), { small: true }))))
    .child(area)
    .when(error, el => el.child(line().id(id + "-error").flex_none().px(16).pb(12).items_start().role("alert")
      .child(text(t, error, "control", t.danger).min_w(0).whitespace_normal())))
    .child(line(8).flex_none().h(52).px(16).border_t_1().border_color(t.divider)
      .child(text(t, note || "", "small", t.muted).flex_1().min_w(0).truncate().when(note, el => el.tooltip(note))).children(actions.filter(Boolean)));
  if (!scroll) return view.keys ? view.keys.root(root) : root;
  return v_flex().w_full().relative().child(edge(view.awayBefore))
    .child(view.keys.root(root).min_h(0).max_h(height).tab_index(0).tab_stop(false)).child(edge(view.awayAfter));
}
export const dialogBlock = (...children) => v_flex().w_full().px(16).py(8).gap(8).children(children.filter(Boolean));

export function awayDialog(view) {
  openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: fitWidth(view, AWAY), props: { part: "away", space: view.spaceId, folder: view.folder() } });
}
// The same dialog as on the Board, over any other page. See initNewTicket in overview.js.
export function newTicketDialog(view) {
  openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: fitWidth(view, NEW_TICKET), props: { part: "new-ticket", space: view.spaceId, folder: view.folder() } });
}
export function initAway(view, cx) {
  view.awayScroll = own(view, ScrollHandle.new());
  // Herdr handles Tab itself. Only a field reports focus in both directions.
  const edge = back => {
    const field = own(view, InputState.new({ value: "", placeholder: "" }));
    field.on("focus", (_, cx) => {
      const id = back && view.awayLast || "away-close";
      (view.directorFocus.get(id) || view.keys.handle).focus();
      if (back && view.awayEnd >= 0) view.awayScroll.scroll_to_item(view.awayEnd);
      cx.notify();
    });
    return field;
  };
  view.awayBefore = edge(true);
  view.awayAfter = edge(false);
  view.keys = keyRouter(view, cx, { page: { "mod-enter": cx => {
    const m = view.mandates?.at(-1);
    if (!view.awayFields || awayActive(m) || (m && !m.returned_at && !view.newAway)) return false;
    changeAway(view, "start", m, cx);
  } } });
  cx.timer.after(0, () => { if (!view.closed) view.keys.focus(); });
}

async function awayCall(view, ...args) {
  const result = await exec("env", [`HERDR_APP_HOME=${appHome()}`, "python3", toolPath("director-dev"),
    "away", ...args, "--root", view.folder()], { timeout: 10000 });
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Cannot read the mandate.");
  return JSON.parse(result.stdout);
}

function defaultAwayLimit(view) {
  const cap = view.roles().dev.max_concurrent;
  const count = view.awayReady.filter(t => t.assignee === "dev" && view.selectedTickets.has(t.id)).length;
  return String(cap || Math.max(1, count));
}

function syncAwayLimit(view) {
  if (view.awayLimitEdited) return;
  const value = defaultAwayLimit(view);
  if (view.awayFields.limit.value() !== value) view.awayFields.limit.set_value(value);
}

export async function loadAway(view) {
  view.loadingAway = true;
  try {
    const data = await awayCall(view, "show");
    if (view.closed) return;
    // A late return summary must never reselect a box the user cleared in a new draft.
    if (!view.awayFields || view.mandates.some(m => m.status === "active")) {
      view.awayReady = data.ready;
      view.selectedTickets = new Set(data.ready.map(t => t.id));
      if (view.awayFields) syncAwayLimit(view);
    }
    view.mandates = data.mandates;
    view.awayError = data.error || view.settingsError;
    if (!view.awayFields) {
      view.preset = "1h";
      const field = (id, value, placeholder, onChange) => createInput(view, "away-" + id, { value, placeholder,
        onChange: words => { onChange?.(words); view.awayError = null; } });
      view.awayFields = {
        limit: field("limit", defaultAwayLimit(view), "1", words => { if (words !== defaultAwayLimit(view)) view.awayLimitEdited = true; }),
        custom: field("custom", "", "YYYY-MM-DD HH:MM"),
        note: field("note", "", "Optional instructions for the lead"),
      };
    }
  } catch (e) { view.awayError = String(e.message || e); }
  finally { view.loadingAway = false; }
}

// Start was refused: the user has not seen what changed since the dialog opened, so it is no longer chosen. The rest of the form stays.
async function dropChanged(view) {
  const { ready, error } = await awayCall(view, "show"), seen = new Map(view.awayReady.map(t => [t.id, t.snapshot]));
  if (error) { view.awayError = error; return; } // its list is empty because it could not be read
  const same = ready.filter(t => view.selectedTickets.has(t.id) && seen.get(t.id) === t.snapshot);
  const refused = !ready.length ? null : same.length < view.selectedTickets.size ? "A ticket changed and is no longer selected. Check the list, then start again." : view.awayError;
  view.awayReady = ready;
  view.selectedTickets = new Set(same.map(t => t.id));
  syncAwayLimit(view); // a new value in the field takes the error away
  view.awayError = refused;
}

// The main copy knows the lead. Without it nothing says that the lead is gone.
export function leadRunning(view) {
  const main = view.cockpit, lead = main?.leadOf(main.inTab());
  return !main || Boolean(lead && !main.paneShell(lead));
}
// Why Start cannot work now, in the words of the foot.
const awayBlock = view => view.settingsError ? view.settingsError : !leadRunning(view) ? "The lead is not running. Start it first."
  : !view.awayReady.length ? "Nothing to start: no ticket is ready." : !view.selectedTickets.size ? "Choose at least one ticket." : null;

function changeAway(view, action, m, cx) {
  if (view.awaySaving || (action === "start" && awayBlock(view))) return;
  let args = [], until;
  if (action === "start") {
    const { limit, custom, note } = view.awayFields;
    until = awayDeadline(view.preset, custom.value().trim());
    const value = limit.value().trim();
    if (!until) view.awayError = "Enter a future local time as YYYY-MM-DD HH:MM.";
    else if (!/^\d+$/.test(value) || !validDevLimit(Number(value))) view.awayError = "Enter a positive whole number of devs.";
    else view.awayError = null;
    if (view.awayError) { cx.notify(); return; }
    const selected = view.awayReady.filter(t => view.selectedTickets.has(t.id));
    args = ["--tickets", selected.map(t => t.id).join(","), "--snapshots", selected.map(t => t.snapshot).join(","),
      "--until", String(until),
      "--max-concurrent", value, `--note=${note.value()}`];
  } else args = action === "stop" ? [m.id, "--revision", String(m.revision)] : [m.id];
  view.awaySaving = true;
  view.awayError = null;
  cx.notify();
  cx.spawn(async cx => {
    const owner = live.get(view.spaceId);
    let timer;
    try {
      if (action === "start" && view.keepAwake) {
        try {
          if (owner?.folder !== view.folder()) throw new Error("Return to this project's Director tab.");
          timer = await startTimer(owner, until);
        } catch (e) {
          view.awayError = e.message;
          return; // no mandate if the requested timer could not start
        }
      }
      const result = await awayCall(view, action, ...args);
      if (timer) {
        timer.mandate = result.id;
        if (owner.folder === timer.folder && !owner.view?.closed) owner.awakeAway = timer;
        else await cancelTimer(timer);
        view.keepAwake = false;
      }
      if (action === "stop" && owner?.folder === view.folder() && owner.awakeAway?.mandate === m.id) await stopTimer(owner, "awakeAway");
      if (view.closed) return;
      if (action === "stop") await loadAway(view);
      else closeOverlay(props().overlay);
    } catch (e) {
      view.awayError = String(e.message || e);
      if (timer) await cancelTimer(timer);
      if (action === "start") await dropChanged(view).catch(() => {}); // the refusal stays on screen
    } finally { view.awaySaving = false; cx.notify(); }
  });
}

// Opens a ticket or a decision of this mandate on its page.
function openLink(view, id, cx) {
  const at = live.get(view.spaceId);
  if (!at || view.folder() !== at.folder) {
    view.awayError = "Return to this project before opening its Board.";
    cx.notify();
    return;
  }
  view.openItem({ id, folder: at.folder });
  if (view.part === "away") closeOverlay(props().overlay);
}
const SUMMARY = [["verified", "Done and verified"], ["integrated", "Merged / pushed"], ["failed", "Failed or unfinished"],
  ["decisions", "Open decisions"], ["flagged", "Flagged for review"]];
function returnSummary(view, t, m) {
  const ids = new Set([...m.tickets, ...(Object.values(m.summary || {}).join(" ").match(/\bD-\d+\b/g) || [])]);
  const color = { failed: t.danger, decisions: t.action }, quiet = view.part !== "away";
  return v_flex().w_full().gap(12)
    .child(line(8).w_full().child(text(t, "Return summary", "control", t.text).font_medium().flex_none())
      .child(text(t, `${m.id} · ${m.stopped_at ? "Stopped" : "Ended"} ${dateTime((m.stopped_at || m.until) * 1000)}`, "small", t.muted).min_w(0).truncate()))
    .when(!m.summary, el => el.child(text(t, "The lead still has to report what it verified.", "control", t.secondary).whitespace_normal()))
    .children(SUMMARY.filter(([key]) => m.summary?.[key]).map(([key, title]) => v_flex().w_full().gap(2)
      .child(text(t, title, "small", color[key] || t.muted)).child(text(t, m.summary[key], "control", t.text).whitespace_normal())))
    .child(line(4).w_full().flex_wrap().ml(-8).children([...ids].map(id =>
      smallButton(t, view, `away-${m.id}-${id}`, id, (_, cx) => openLink(view, id, cx), "ghost", null, { quiet, tip: `Open ${id} ${id.startsWith("D-") ? "in Decisions" : "on the Board"}` }))));
}
// The same summary above the devs of Overview.
export const returnCard = (view, t, m) => v_flex().flex_none().p(12).rounded(radius.card).border_1().border_color(t.divider).bg(t.raised)
  .child(returnSummary(view, t, m));

const PRESETS = [["1h", "1 hour"], ["4h", "4 hours"], ["tomorrow", "Tomorrow 09:00"], ["custom", "Custom"]]
  .map(([value, label]) => ({ value, label }));
function ticketRows(view, t) {
  const all = view.awayReady, chosen = view.selectedTickets, full = chosen.size === all.length;
  const change = (cx, act) => { act(); syncAwayLimit(view); view.awayError = null; cx.notify(); };
  if (!all.length) return dialogBlock(text(t, "Tickets", "control", t.text).font_medium(),
    text(t, "No ticket is ready for the lead or a dev. Check the Board for waits and pauses.", "control", t.secondary).whitespace_normal());
  return [v_flex().w_full().pt(8).child(line(8).h(buttonSize.height).pl(16).pr(8).child(text(t, "Tickets", "control", t.text).font_medium())
      .child(text(t, `${chosen.size} of ${all.length}`, "small", t.muted)).child(div().flex_1())
      .child(smallButton(t, view, "away-all", full ? "Select none" : "Select all", (_, cx) => change(cx, () => {
        for (const { id } of all) if (full) chosen.delete(id); else chosen.add(id);
      }), "ghost"))),
    ...all.map(({ id, title, assignee, kind }, i) => {
      const on = chosen.has(id);
      return v_flex().w_full().pl(4).when(i === all.length - 1, el => el.pb(8)).child(row(t, view, "away-" + id, { height: 32, label: `${id} ${title}, ${on ? "selected" : "not selected"}`,
        onOpen: (_, cx) => change(cx, () => on ? chosen.delete(id) : chosen.add(id)) })
        .child(checkMark(t, on)).child(text(t, id, "small", t.muted).flex_none())
        .child(text(t, title, "control", on ? t.text : t.secondary).flex_1().min_w(0).truncate().tooltip(title))
        .child(text(t, (assignee === "dev" ? "Dev" : "Lead") + (kind === "investigation" ? " · Investigation" : ""), "small", t.muted).flex_none()));
    })];
}

export function renderAway(view, t) {
  const m = view.mandates?.at(-1), active = awayActive(m), back = !active && m && !m.returned_at && !view.newAway;
  const frame = parts => {
    const drawn = view.directorDrawn;
    view.awayLast = ["away-resume", "away-new", "away-stop", "away-start", "away-retry"].find(id => drawn.has(id))
      || (drawn.has("away-history") && [...drawn].reverse().find(id => id === "away-history" || id.startsWith("away-M-")))
      || (drawn.has("away-autonomy") && "away-autonomy");
    return dialogFrame(view, t, "away", { close: true, about: base(view.folder()), error: view.awayError,
      title: active ? `Away until ${awayTime(m.until)}` : back ? "Welcome back" : "I'm away",
      icon: uiIcon(t, "moon", 16, active ? t.attention : t.secondary), ...parts });
  };
  if (!view.awayFields) {
    const again = view.awayError && !view.loadingAway && button(t, view, "away-retry", "Retry", (_, cx) => {
      view.awayError = null;
      view.loadingAway = true;
      cx.notify();
      cx.spawn(async cx => { await loadAway(view); cx.notify(); });
    });
    return frame({ body: [!view.awayError && dialogBlock(text(t, "Loading tickets…", "control", t.muted))], actions: [again] });
  }
  view.awayLead = leadRunning(view); // the timer draws again when it changes
  const blocked = awayBlock(view);
  const act = (key, label, variant, tip) => button(t, view, "away-" + key, label, key === "start" && blocked ? null
    : (_, cx) => changeAway(view, key, m, cx), variant, null, { loading: Boolean(view.awaySaving), tip });
  const { lead, dev } = view.roles(), integration = integrationOf(lead);
  const policy = dialogBlock(settingRow(t, { icon: modeIcon(t, integration), label: `Integration · ${integrationName(integration, lead)}`,
    hint: integrationTip(integration, lead),
    control: smallButton(t, view, "away-autonomy", "Autonomy", () => view.openSettings("autonomy"), "secondary", null, { tip: "Change what the lead pushes and decides alone, in Settings" }) }),
  lead.watch === false && line(8).items_start().child(line(0).h(18).flex_none().child(statusIcon(t, "warning")))
    .child(text(t, "Wake on events is off. Only the return reminder will wake the lead automatically.", "small", t.attention).min_w(0).whitespace_normal()));
  const timer = live.get(view.spaceId)?.awakeAway;
  if (active) return frame({
    body: [
      v_flex().w_full().pt(8).child(line(8).h(buttonSize.height).px(16).child(text(t, "Tickets", "control", t.text).font_medium())
        .child(text(t, m.tickets.length, "small", t.muted))),
      ...m.tickets.map((id, i) => {
        const title = m.scope?.[id]?.title, held = m.changed?.includes(id);
        return v_flex().w_full().pl(4).when(i === m.tickets.length - 1, el => el.pb(8)).child(row(t, view, `away-${m.id}-${id}`, { height: 32, label: `Open ${id}${title ? " " + title : ""}`, onOpen: (_, cx) => openLink(view, id, cx) })
          .child(text(t, id, "small", t.muted).flex_none()).child(text(t, title || "", "control", t.text).flex_1().min_w(0).truncate().when(title, el => el.tooltip(title)))
          .when(held, el => el.child(text(t, "On hold: it changed", "small", t.attention).flex_none())));
      }),
      dialogBlock(settingRow(t, { label: "Devs at once", control: text(t, awayLimit(dev.max_concurrent, m), "control", t.secondary) }),
        timer?.folder === view.folder() && timer.mandate === m.id && text(t, timer.error || awakeUntil(timer), "control", timer.error ? t.danger : t.working),
        m.note && v_flex().gap(2).child(text(t, "Your note", "control", t.text).font_medium()).child(text(t, m.note, "control", t.secondary).whitespace_normal())),
      policy,
    ],
    note: "Stopping prevents new starts. Current turns can finish.", actions: [act("stop", "Stop", "danger", "End this mandate now")],
  });
  const records = [...view.mandates].reverse(), older = back ? records.slice(1) : records, open = view.awayHistory;
  const history = older.length && [
    dialogBlock(line(0).child(smallButton(t, view, "away-history", older.length > 1 ? `${older.length} ${back ? "earlier" : "return"} summaries` : back ? "Earlier summary" : "Last return summary",
      (_, cx) => { view.awayHistory = !open; cx.notify(); }, "ghost", uiIcon(t, open ? "chevron-down" : "chevron-right", 12, t.muted)).ml(-8))),
    ...(open ? older.map(record => dialogBlock(returnSummary(view, t, record))) : [])];
  if (back) return frame({
    body: [dialogBlock(returnSummary(view, t, m)), ...(history || [])],
    note: "No new dev starts until you resume.",
    actions: [button(t, view, "away-new", "New mandate", (_, cx) => { view.newAway = true; view.awayError = null; cx.notify(); }, "secondary", null, { tip: "Choose another set of tickets" }),
      act("resume", "Resume", "primary", "Allow new devs again. No ticket is authorized by itself.")],
  });
  const end = awayDeadline(view.preset, view.awayFields.custom.value().trim());
  const when = end ? `Until ${dateTime(end * 1000)}, local time` : "A future local time, such as 2030-01-31 18:00";
  return frame({
    body: [
      dialogBlock(text(t, "End time", "control", t.text).font_medium(),
        line(0).child(segmented(t, view, "away-end", { label: "End time", value: view.preset, options: PRESETS, onChange: value => { view.preset = value; view.awayError = null; } })),
        view.preset === "custom" && input(t, view, "away-custom", { label: "End time, as YYYY-MM-DD HH:MM", mono: true }),
        text(t, when, "small", t.muted),
        settingRow(t, { label: awakeLabel, hint: awakeHint,
          control: toggle(t, "away-awake", awakeLabel, Boolean(view.keepAwake), (on, cx) => {
            view.keepAwake = on;
            view.awayError = null;
            if (on) checkBattery(view, cx);
          }, Boolean(view.awaySaving), true) }),
        view.keepAwake && view.onBattery && text(t, batteryWarning, "small", t.attention).whitespace_normal()),
      ticketRows(view, t),
      dialogBlock(settingRow(t, { label: "Devs at once", hint: dev.max_concurrent ? `Up to ${dev.max_concurrent}, the project limit` : "Across the project",
        control: line(0).w(56).child(input(t, view, "away-limit", { label: "Devs at once" })) }),
      v_flex().gap(8).child(text(t, "Note", "control", t.text).font_medium()).child(input(t, view, "away-note", { label: "Note for the lead" }))),
      policy, ...(history || []),
    ],
    note: blocked || "Only selected tickets. Keep the Director tab open.",
    actions: [act("start", "Start", "primary", blocked || `Authorize this mandate (${keyText("mod-enter")})`)],
  });
}

// ── Exit: the dialog owns the preview, the pinned main copy owns shutdown ──
export function openExit(view) {
  const bar = view.mine();
  if (!bar || view.exiting) return;
  view.live.exit = { main: view, tab: bar.tab, pane: bar.pane, root: view.project, folder: view.folder(),
    target: view.leadOf(view.inTab()) && view.owned.lead };
  openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: fitWidth(view, EXIT),
    props: { part: "exit", space: view.spaceId, pane: bar.pane } });
}

const UNCOMMITTED = "uncommitted", UNCHECKED = "could not check changes";
export function initExit(view, cx, P) {
  const request = live.get(view.spaceId)?.exit;
  if (!request || request.pane !== P.pane) return;
  view.exitRequest = request;
  view.keys = keyRouter(view, cx, {});
  cx.timer.after(0, () => { if (!view.closed) view.keys.focus(); });
  cx.spawn(async cx => {
    try {
      const trees = await projectWorktrees(request.root);
      view.exitTrees = await Promise.all(trees.map(async w => {
        const git = (...args) => exec("env", ["LC_ALL=C", "git", ...READ, ...args], { cwd: w.path, timeout: 5000 });
        const changes = [];
        try {
          const status = await git("status", "--porcelain", "--untracked-files=normal");
          if (status.code !== 0) throw new Error();
          if (status.stdout) changes.push(UNCOMMITTED);
          if (w !== trees[0] && w.head !== trees[0].head) {
            const merged = await git("merge-base", "--is-ancestor", w.head, trees[0].head);
            if (merged.code === 1) changes.push("unmerged");
            else if (merged.code !== 0) throw new Error();
          }
        } catch { changes.push(UNCHECKED); }
        return changes.length ? { name: w.branch || base(w.path), changes } : null;
      }));
      view.exitTrees = view.exitTrees.filter(Boolean);
    } catch { view.exitTrees = [{ name: "The worktrees", changes: [UNCHECKED] }]; }
    cx.notify();
  });
}

export function exitDevs(view, root) {
  // Display heuristics may use cwd for legacy cards. Shutdown requires an exact project label.
  return view.devs(once(terminals)).filter(d => d.labels[PROJECT] === root);
}

export function exitCurrent(view, req) {
  const bar = view.mine();
  if (req.changed || !bar || bar.tab !== req.tab || bar.pane !== req.pane || view.live.exit !== req
      || !req.root || view.project !== req.root || view.folder() !== req.folder) return false;
  const lead = view.leadOf(view.inTab());
  if (!lead) return !req.target;
  const term = once(terminals).find(t => t.address === lead.terminal);
  return req.target === view.owned.lead && term?.labels?.[ROLE] !== "dev" && view.leadFolder(term) === req.folder;
}

const names = list => list.length < 3 ? list.join(" and ") : `${list[0]}, ${list[1]} and ${list.length - 2} more`;
export function renderExit(view, t) {
  const req = view.exitRequest, main = req?.main, current = main?.exitCurrent(req), overlay = props().overlay;
  const busy = () => !main.ready || main.launching || main.restarting || main.recovering || main.building;
  const body = [], say = (words, color = t.text) => body.push(dialogBlock(text(t, words, "control", color).whitespace_normal()));
  if (!current) say("Project or panes changed. Cancel and open Exit again.");
  else {
    const term = once(terminals).find(item => item.address === req.target?.terminal), devs = main.exitDevs(req.root), trees = view.exitTrees;
    const lead = term && !main.paneShell(main.leadOf(main.inTab())), count = devs.length && `${devs.length} dev${devs.length === 1 ? "" : "s"}`;
    const who = lead ? "the lead" + (count ? ` and ${count}` : "") : count;
    say(`${who ? `Stops ${who}` : "Closes this project’s panes"}. Worktrees, tickets and settings stay.`);
    const kept = change => (trees || []).filter(tree => tree.changes.includes(change)).map(tree => tree.name);
    const dirty = kept(UNCOMMITTED), unknown = kept(UNCHECKED);
    const warning = [dirty.length && `Uncommitted work in ${names(dirty)}. It stays on disk.`, unknown.length && `Could not check ${names(unknown)}.`].filter(Boolean).join(" ");
    if (warning) body.push(dialogBlock(line(8).items_start().child(line(0).h(20).flex_none().child(statusIcon(t, "warning")))
      .child(text(t, warning, "control", t.attention).min_w(0).whitespace_normal())));
    if (!trees) say("Checking worktrees…", t.muted);
    if (busy()) say("Waiting for the lead or layout to finish starting…", t.muted);
    if (who || trees?.length) {
      const open = view.exitDetails, detail = (name, state) => line(8).w_full().h(24).child(text(t, name, "control", t.secondary).flex_1().min_w(0).truncate().tooltip(name))
        .child(text(t, state, "small", t.muted).flex_none());
      body.push(dialogBlock(line(0).child(smallButton(t, view, "exit-details", "Details", (_, cx) => { view.exitDetails = !open; cx.notify(); }, "ghost",
        uiIcon(t, open ? "chevron-down" : "chevron-right", 12, t.muted)).ml(-8).accessibility_label(`Details, ${open ? "open" : "closed"}`)),
      open && v_flex().w_full()
        .when(who, el => el.child(text(t, "Will stop", "small", t.muted).pb(4))).when(lead, el => el.child(detail("Lead", stateOf(term) || "unknown")))
        .children(devs.map(dev => detail(numberedTitle(devNumber(dev, main.live.review?.cards), devSlug(dev) || dev.address), stateOf(dev) || "starting")))
        .when(trees?.length, el => el.child(text(t, "Worktrees kept", "small", t.muted).pt(who ? 12 : 0).pb(4)).children(trees.map(tree => detail(tree.name, tree.changes.join(" and ")))))));
    }
  }
  const confirm = () => {
    if (busy() || !main.exitCurrent(req)) return;
    main.exiting = true;
    main.ready = false; // suspend repairs, restarts, scans and delivery, including in-flight readiness checks
    main.restartPending = null;
    main.exitPending = req;
    closeOverlay(overlay);
  };
  return dialogFrame(view, t, "exit", { title: "Exit Director?", about: base(req?.root || ""), body, actions: [
    button(t, view, "exit-cancel", "Cancel", () => closeOverlay(overlay), "secondary", null, { tip: "Keep Director open" }),
    button(t, view, "exit-confirm", "Exit Director", current && !busy() && view.exitTrees ? confirm : null, "danger-solid", null, { tip: "Stop this project and close its panes" }),
  ] });
}

export const needsSignIn = term => stateOf(term) === "blocked" && (term.report ?? term.status)?.kind === "auth";
/* Ctrl+C twice leaves a lead. While an added agent waits for a sign-in to end, that only brings its question back: one more pair
 * leaves. Call the result with the terminal while you wait for the shell. */
export function leaveSignIn(engine, term) {
  let again = acpEngine(engine) && needsSignIn(term);
  const at = Date.now();
  return async now => {
    if (!again || Date.now() - at < 1000 || !needsSignIn(now)) return;
    again = false;
    await hc(["keys", now.address, "ctrl+c", "ctrl+c"]);
  };
}

async function rememberExit(view, req, engine) {
  const { target } = req;
  // Without a conversation to reopen, the mark alone makes the next tab wait for Start lead.
  const last = engine || view.roles().lead.engine;
  if (leadRow(last)?.resume === false) return view.exitCurrent(req) ? view.saveLeadSession(target, { engine: last }, true) : undefined;
  let st = engine && await view.leadStatus(target.terminal);
  if (!st?.session_id || st.engine !== engine || !st.account?.dir) {
    // The agent may already be back at the shell. Only transfer its own last pinned record.
    st = JSON.parse(await readTextFile(view.sessionPath()));
    if (st?.terminal !== target.terminal || st.created !== target.created || st.marker !== target.marker
        || st.folder !== req.folder || (engine && engine !== st.engine)) {
      if (!acpEngine(engine)) return;
      st = { engine }; // it had no conversation yet
    }
  }
  if (view.exitCurrent(req)) await view.saveLeadSession(target, st, true);
}

async function quitLead(view, req, engine, cx) {
  const { target } = req;
  const get = async () => {
    const r = await exec("hc", ["get", target.terminal, "--json"], { timeout: 1000 });
    if (r.code !== 0) throw new Error();
    const term = JSON.parse(r.stdout);
    if (!localTerminal(term) || term.address !== target.terminal || term.created_ms !== target.created
        || term.labels?.[ROLE] === "dev" || view.leadFolder(term) !== req.folder) {
      // Core can know about a replacement before panes() does. Do not close its tab or end its registry entry.
      req.changed = true;
      throw new Error();
    }
    return term;
  };
  const term = await get();
  if (!view.exitCurrent(req) || engineIn(view.leadOf(view.inTab())) !== engine
      || engineIn({ app: term.status?.app, terminal: term.address }) !== engine) throw new Error();
  // Same single interrupt as restart. Never send text or retry against a replacement process.
  const result = await hc(["keys", target.terminal, "ctrl+c", "ctrl+c"]);
  if (result.code !== 0) throw new Error();
  const deadline = Date.now() + 10000, leave = leaveSignIn(engine, term);
  while (Date.now() < deadline) {
    await cx.sleep(100);
    const now = await get();
    if (view.verifiedShell(target, now)) return;
    await leave(now);
  }
  throw new Error();
}

export async function exitProject(view, req, cx) {
  const failures = [];
  const attempt = async (label, action) => {
    try { await action(); } catch { failures.push(label); }
  };
  const { root, target } = req;
  const stopped = new Set();
  const stopDevs = () => Promise.all(view.exitDevs(root).map(dev => {
    if (stopped.has(dev.address)) return;
    stopped.add(dev.address);
    return attempt(devSlug(dev) || dev.address, async () => {
      const slug = dev.labels["director.slug"];
      if (!validDevSlug(slug) || !dev.labels[TASK] || dev.name !== devTerminalName(slug)) throw new Error();
      // stop rechecks role, project and full slug, addresses the verified terminal and updates doing tickets.
      const r = await exec("python3", [toolPath("director-dev"), "stop", "--", slug], { cwd: root, timeout: 15000 });
      if (r.code !== 0) throw new Error();
    });
  }));
  if (view.exitCurrent(req)) await stopDevs();
  if (target && view.exitCurrent(req)) {
    const engine = engineIn(view.leadOf(view.inTab()));
    await attempt("lead session", () => rememberExit(view, req, engine));
    if (engine) await attempt("graceful lead shutdown", () => quitLead(view, req, engine, cx));
    await attempt("lead registry", async () => {
      if (!view.exitCurrent(req)) throw new Error();
      const r = await tool("director-dev", ["_lead", "end", settingsDir(), root, engine || view.roles().lead.engine,
        target.terminal, String(target.created)], 5000);
      if (r.code !== 0) throw new Error();
    });
    if (view.exitCurrent(req)) await stopDevs(); // a busy lead may have launched one more while stopping
  }
  // No persistent CI daemon. The main copy owns the scan and CI timers. Preserve pending queue entries.
  if (view.exitCurrent(req)) await attempt("Files watcher", () => view.live.review?.files?.cancelWatch());
  await attempt("Director tab", async () => {
    if (!view.exitCurrent(req)) throw new Error();
    const tab = view.inTab(), lead = view.leadOf(tab), feed = view.feedOf(tab);
    const ours = tab.filter(p => p.pane === req.pane || p === lead || p === feed || isHead(p) || isFiles(p));
    if (ours.length === tab.length) run("tab.close", { id: req.tab, confirmed: true });
    else {
      // Never let tab.close end a terminal the user split in alongside Director.
      for (const p of ours) if (p.pane !== req.pane) {
        await attempt(p.name || p.pane, () => {
          if (view.inTab().some(q => q.pane === p.pane && q.terminal === p.terminal))
            run("pane.close", { pane: p.pane });
        });
        await cx.sleep(100);
      }
      if (view.mine()?.pane !== req.pane) throw new Error();
      run("pane.close", { pane: req.pane });
    }
  });
  if (failures.includes("Director tab")) {
    view.exiting = false;
    view.ready = true;
    cx.notify();
  }
  if (failures.length) notify({ title: "Director exit incomplete", icon: directorMarkPath, level: "warning", timeout: 12000,
    body: `Could not finish: ${failures.join(", ")}` });
}

// Uninstall is for this computer. Exit above only closes one project's panes.
export function openRemoval(view) {
  openOverlay({ mod: MOD, kind: "dialog", frame: "none", width: fitWidth(view, 608),
    props: { part: "uninstall", roots: [...new Set([...live.values()].map(item => item.view?.project).filter(Boolean))] } });
}

async function removalCommand(view, flags) {
  const result = await exec("env", [`HERDR_APP_HOME=${appHome()}`, "python3", "-IB", toolPath("herdr-director"), "uninstall",
    ...view.roots.flatMap(root => ["--project", root]), "--json", ...flags], { cwd: home(), timeout: 600000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not check the installation.");
  return JSON.parse(result.stdout);
}

export function initRemoval(view, cx, P) {
  view.keys = keyRouter(view, cx, {});
  view.selection = new Set();
  view.roots = P.roots || [];
  cx.spawn(async cx => {
    try {
      const plan = await removalCommand(view, ["--dry-run", "--short"]);
      if (view.removalCancelled) return;
      if (!plan.preview || !plan.groups?.length) throw new Error("Cannot read the list. Open it again.");
      view.removal = plan;
    } catch (e) {
      if (view.removalCancelled) return;
      view.removalError = e.message;
    }
    cx.notify();
  });
}

function startRemoval(view, cx) {
  if (view.removing) return;
  if (view.unsavedTexts().length) {
    view.removalError = "Save your open drafts first. Then open this list again.";
    cx.notify();
    return;
  }
  view.removing = true;
  for (const { view: bar } of live.values()) if (bar) bar.exiting = true;
  cx.notify();
  cx.spawn(async cx => {
    try {
      const { groups, preview } = view.removal, flags = ["--preview", preview, "--detach", "--yes"];
      for (const group of groups) if (view.selection.has(group.id)) flags.push(group.protected ? "--discard" : "--remove", group.id);
      if (view.discard) flags.push("--confirm-work", preview);
      const response = await removalCommand(view, flags);
      notify({ title: "Removing Director", body: `Read the result in ${response.result}`, timeout: 15000 });
      closeOverlay(props().overlay);
    } catch (e) {
      for (const { view: bar } of live.values()) if (bar) bar.exiting = false;
      view.removalError = e.message;
      view.removing = false;
      cx.notify();
    }
  });
}

const removalSize = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1e6 ? `${Math.ceil(bytes / 1000)} KB`
  : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;

const removalNames = ({ items, total }) => total > items.length ? [...items, `and ${total - items.length} more`] : items;

export function renderRemoval(view, t) {
  const plan = view.removal, chosen = view.selection, busy = view.removing, review = view.discard;
  const words = (value, color = t.secondary) => text(t, value, "control", color).whitespace_normal();
  const body = [], actions = [button(t, view, "remove-cancel", "Cancel", () => {
    view.removalCancelled = true;
    closeOverlay(props().overlay);
  })];
  if (!plan && !view.removalError) body.push(dialogBlock(words("Checking projects and measuring files…")));
  if (plan) {
    const groups = plan.groups.filter(g => !g.required), normal = groups.filter(g => !g.protected), work = groups.filter(g => g.protected);
    const atRisk = work.filter(g => chosen.has(g.id));
    const pick = (items, cx) => { view.selection = new Set(items.map(g => g.id)); cx.notify(); };
    const rows = (items, page) => {
      if (page && items.length > 10) {
        const start = view[page] || 0, end = Math.min(start + 5, items.length);
        const turn = step => (_, cx) => { view[page] = start + step; cx.notify(); };
        body.push(dialogBlock(line(8)
          .child(words(`${start + 1}–${end} of ${items.length} · ${items.filter(g => chosen.has(g.id)).length} selected`))
          .when(start > 0, el => el.child(smallButton(t, view, page + "-prev", "Previous", turn(-5), "ghost")))
          .when(end < items.length, el => el.child(smallButton(t, view, page + "-next", "Next", turn(5), "ghost")))));
        items = items.slice(start, end);
      }
      let owner;
      for (const g of items) {
        if (owner !== g.owner) {
          owner = g.owner;
          body.push(dialogBlock(text(t, owner, "small", t.muted).truncate().tooltip(owner)).pb(2));
        }
        const label = g.count ? `${g.title} (${g.count})` : g.title;
        const toggle = value => value ? chosen.add(g.id) : chosen.delete(g.id);
        const row = line(8).w_full().min_h(32).px(16)
          .when(!review, el => el.child(checkbox(t, view, "remove-" + g.id, { label, checked: chosen.has(g.id), bare: true, disabled: busy, onChange: toggle })))
          .child(text(t, label, "control", t.text).flex_1().min_w(0).truncate().tooltip([label, ...removalNames(g)].join("\n")))
          .child(text(t, removalSize(g.bytes), "small", t.muted));
        body.push(row);
        if (g.protected) body.push(dialogBlock(
          g.verified === false && words("Director cannot prove that it made this branch.", t.attention),
          ...removalNames(g).map(item => words(item))).pl(review ? 16 : 48).pt(0));
      }
    };
    if (!review) {
      const install = plan.groups.find(g => g.required);
      body.push(dialogBlock(words(`Remove ${install.title} (${removalSize(install.bytes)}). Herdr stays installed.`),
        ...plan.agents.map(a => words(`Stop ${a.role} · ${a.owner}`)),
        plan.awake && words("Director will stop keeping this computer awake."),
        plan.groups.some(g => g.container) && words("Director’s n8n stops. Select Workflows to delete its Docker volume too. Its size is unknown."),
        line(8).flex_wrap().child(button(t, view, "remove-default", "Remove Director, keep my data", (_, cx) => pick([], cx), chosen.size ? "ghost" : "secondary"))
          .child(button(t, view, "remove-all", "Remove everything", (_, cx) => pick(normal, cx), "ghost"))));
      rows(normal, "remove-normal");
      if (work.length) body.push(dialogBlock(words("Separate confirmation required", t.attention),
        words("Remove everything leaves these items in place.")));
      rows(work, "remove-protected");
      if (plan.kept) body.push(dialogBlock(line(0).child(smallButton(t, view, "remove-kept", `Stays on this computer (${plan.kept})`,
        (_, cx) => { view.showKept = !view.showKept; cx.notify(); }, "ghost", uiIcon(t, view.showKept ? "chevron-down" : "chevron-right", 12, t.muted))),
      ...(view.showKept ? Object.entries(plan.reasons).map(([reason, paths]) =>
        text(t, `${reason} (${paths.total})`, "control", t.secondary).whitespace_normal().tooltip(removalNames(paths).join("\n"))) : [])));
      if (plan.package) body.push(dialogBlock(words(`After removal, run ${plan.package}`)));
    } else {
      body.push(dialogBlock(words("These items may hold your only copy. This cannot be undone.", t.danger)));
      rows(atRisk);
    }
    const result = `~/${plan.report}`;
    body.unshift(dialogBlock(words(`Removal continues after the tab closes. Read the result in ${result}`)).pb(0));
    const next = (_, cx) => {
      if (atRisk.length && !review) { view.discard = true; cx.notify(); }
      else startRemoval(view, cx);
    };
    actions.push(button(t, view, "remove-confirm", review ? "Discard and remove" : "Remove Director",
      busy || view.removalError ? null : next, "danger-solid", null, { loading: busy }));
  }
  return dialogFrame(view, t, "remove", { title: review ? "Discard these items?" : "Remove Director?", about: "This computer",
    body, error: view.removalError, actions });
}
