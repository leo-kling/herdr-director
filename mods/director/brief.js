// The Brief takes the place of the lead's terminal: what waits for the user, the last exchange, results, the team.
// Only the composer can request a terminal send.
import { settings } from "herdr";
import { v_flex, Input } from "gpui-base";
import { cell, emptyState, followTab, line, row, rowText, rowTitle, smallButton, spaced, statusIcon, text, uiIcon } from "./components.js";
import { lineHeight, radius, size, type } from "./director.js";
import { ago } from "./terms.js";
import { leadEngine } from "./common.js";

const clipped = (s, n = 140) => s.length > n ? s.slice(0, n - 1) + "…" : s;
const paragraph = (t, words, color = t.text) => text(t, words, "body", color).min_w(0).max_w("100%").whitespace_normal();

// A review or a closed ticket alone says nothing about merge or approval.
// Quote explicit lead evidence with attribution, never synthesize a project-wide verdict.
function ticketUpdates(items) {
  const results = [], waits = [], decisions = new Map();
  const closed = ticket => ticket.status === "done" || ticket.status === "canceled";
  // Files can share its full Board snapshot. Match the ten closed tickets read without it.
  const recent = new Set(items.filter(closed)
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""))).slice(0, 10));
  for (const ticket of items) {
    const { id, title, status, ci, activity, waiting_on, paused_at } = ticket;
    for (const d of ticket.decisions || []) if (d.status === "open") decisions.set(d.id, d);
    if (closed(ticket) && !recent.has(ticket)) continue;
    if (ci && ["failed", "passed", "pending", "not_followed"].includes(ci.state)) {
      results.push({ source: id + " · CI " + String(ci.revision || "").slice(0, 7), at: ci.checked_at || ci.started_at,
        text: "CI " + ci.state.replace("_", " "), tone: ci.state });
    }
    const last = ticket.comments?.at(-1);
    if (last?.by === "lead" && typeof last.text === "string"
        && /^(?:merged\b|pushed\b|nothing merged\b|waiting for (?:your |merge )?approval\b|integration[: ])/i.test(last.text)
        && !/secret|password|token|key|bearer|:\/\/|[\w-]{40}/i.test(last.text))
      results.push({ source: id + " · Lead comment", at: last.at, text: clipped(last.text), tone: "comment" });
    if (closed(ticket)) continue;
    if (activity?.phase === "integrating")
      results.push({ source: id + " · Lead activity", at: activity.at, text: "Integrating · " + clipped(title), tone: "merge" });
    const reason = paused_at ? "Paused" : waiting_on?.length ? "Waiting for " + waiting_on.join(", ")
      : status === "blocked" ? "Blocked" : null;
    if (reason) waits.push({ source: id + " · Board", text: reason + " · " + clipped(title), tone: "waiting" });
  }
  return { results, waits, decisions: [...decisions.values()] };
}

const TONES = { passed: ["done"], failed: ["error"], pending: ["doing"], waiting: ["waiting"], comment: [null, "comment"], merge: [null, "merge"] };
function toneIcon(t, tone) {
  const [status, name] = TONES[tone] ?? [null, "clock"];
  return status ? statusIcon(t, status) : uiIcon(t, name, 14, t.secondary);
}

// pinMark: the button of an exchange. A message and its answer share one, on the first of them in a section.
export function renderBrief(t, view, brief, team, message, navigate, date, engineName, pinMark) {
  const { turns = [], handoff, checks } = brief.files || {};
  const { results, waits, decisions } = ticketUpdates(brief.tickets || []);
  const narrow = view.headW < 480;
  const parts = [];
  // How long ago in the line, the exact time on hover.
  const stamped = (label, at) => [label, ago(at)].filter(Boolean).join(" · "), exact = (label, at) => [label, date(at)].filter(Boolean).join(" · ");
  const section = (title, ...children) => parts.push(spaced(4, [text(t, title, "section", t.text).font_semibold().px(12), ...children]));
  const update = ({ source, at, text: words, tone }, i) => row(t, view, `lead-brief-${tone}-${i}-${source}`, { height: size.compactRow })
    .child(cell(16, "center").child(toneIcon(t, tone))).child(rowTitle(t, words).font_normal().tooltip(words))
    .child(rowText(t, stamped(source, at)).flex_none().max_w(narrow ? 120 : 220).tooltip(exact(source, at)));
  const turn = ({ role, text: words, at, exchange }, i, section) => v_flex().flex_none().gap(2).px(12).pb(8)
    .child(line(8).child(text(t, role === "assistant" ? "Tech lead" : "You", "control", t.secondary).font_medium())
      .child(text(t, stamped(role === "assistant" && engineName(brief.transcriptEngine || "claude"), at), "small", t.muted).flex_1().min_w(0).truncate().tooltip(date(at) || "No date"))
      .when(exchange && section.findIndex(one => one.exchange === exchange) === i, el => el.child(pinMark("lead-pin-" + turns.indexOf(section[i]), exchange))))
    .child(paragraph(t, words, role === "assistant" ? t.text : t.secondary));

  const empty = !turns.length && !checks && !results.length && !decisions.length && !waits.length && !team.length && !handoff?.text;
  if (empty)
    parts.push([emptyState(t, { icon: "note", title: "No updates yet", text: "The terminal shows what the lead does now.",
      action: smallButton(t, view, "lead-open", "Open terminal", () => view.selectLead(false), "secondary", null, { quiet: true }) })]);
  // What needs the user and the latest exchange stay near the top, even on a busy board.
  if (decisions.length) section("Needs you", ...decisions.map(d => {
    const open = () => navigate(d.id);
    return row(t, view, "lead-brief-" + d.id, { height: size.compactRow, onOpen: open, label: `Decide: ${d.question}` })
      .child(cell(16, "center").child(statusIcon(t, "decision"))).child(rowTitle(t, d.question).tooltip(`${d.question}\nRecommended: ${d.recommended}. ${d.why}`))
      .child(rowText(t, (d.linked_tickets || []).join(", ")).flex_none().max_w(120));
  }));
  if (turns.length) section("Latest", ...turns.slice(-2).map(turn));
  // Only the conversations of Claude Code and Codex can be read. The empty Brief already has this button.
  else if (brief.engine && !leadEngine(brief.engine) && !empty) section("Latest", line(8).px(12)
    .child(text(t, "Open the terminal to read the conversation.", "control", t.secondary).flex_1().min_w(0).whitespace_normal())
    .child(smallButton(t, view, "lead-open", "Open terminal", () => view.selectLead(false), "secondary", null, { quiet: true })));
  const shown = [...results];
  if (checks) {
    const { passed, failed, unknown, at, slug } = checks;
    shown.unshift({ source: slug + " · report.json", at, text: passed + " passed · " + failed + " failed" + (unknown ? " · " + unknown + " unknown" : ""),
      tone: failed ? "failed" : unknown ? "pending" : "passed" });
  }
  if (shown.length) section("Results", ...shown.map(update));
  if (team.length) section("Dev team", ...team.map(({ id, label, name, face, title, state, pct, open }) =>
    row(t, view, "lead-brief-dev-" + id, { height: size.compactRow, onOpen: open, label: `${label}. ${title}. Show terminal` })
      .child(cell(16, "center").child(statusIcon(t, state, { pct }))).child(cell(20, "center").child(face))
      .child(rowTitle(t, label).flex_none().max_w("40%").tooltip([label, name].filter(Boolean).join(" · "))).child(rowText(t, title).flex_1().min_w(0))
      .when(pct != null, el => el.child(cell(36, "right").child(rowText(t, pct + "%", t.secondary))))));
  if (waits.length) section("Waiting", ...waits.map(update));
  if (handoff?.text) section("Handoff", v_flex().px(12).gap(4).child(paragraph(t, handoff.text)).child(text(t, stamped("lead-state.md", handoff.at), "small", t.muted).tooltip(exact("lead-state.md", handoff.at))));
  if (turns.length > 2) section("Earlier", ...turns.slice(0, -2).map(turn));

  const stamp = brief.synced ? Math.min(brief.synced, brief.boardAt || Infinity) : brief.boardAt;
  const said = message && text(t, message.status, "small", message.pending ? t.attention : message.status === "Sent" ? t.working : t.danger);
  const restore = message?.text && !message.pending && !view.composer.value();
  const composer = v_flex().flex_none().gap(8).p(12).border_t_1().border_color(t.divider)
    .child(line(8).h(20).child(text(t, stamp ? `Last sync ${ago(stamp)}` : "Sync pending", "small", t.muted).flex_1().min_w(0).truncate().tooltip(exact(stamp ? "Last sync" : "Sync pending", stamp)))
      .when(said, el => el.child(said.min_w(0).truncate().tooltip(message.status).role("status")))
      .when(restore, el => el.child(smallButton(t, view, "lead-restore", "Restore", (_, cx) => {
        if (view.composer.value() || view.composerFolder !== view.folder()) return;
        view.composer.set_value(message.text);
        delete message.text;
        view.composer.focus();
        cx.notify();
      }, "ghost"))))
    .child(line(8).child(line(0).flex_1().h(32).px(8).rounded(radius.action).border_1().border_color(t.control).bg(t.tile).cursor_text()
      .child(Input.new(view.composer).flex_1().min_w(0).h_full().text_size(type.control).line_height(lineHeight.control).text_color(t.text).accessibility_label("Message to the lead")))
      .child(smallButton(t, view, "lead-send", "Send", message?.pending ? null : (_, cx) => view.submitMessage(cx), "secondary", null, { tip: "Send to the lead, Enter" }).h(32)));
  // Leave the updates reachable even when the composer would fill the pane.
  const short = view.briefShort && decisions.length;
  if (short) parts.push([composer]);
  const body = v_flex().id("lead-brief-scroll").flex_1().min_h(0).min_w(0).track_scroll(view.briefScroll).overflow_y_scrollbar()
    .when(view.headW < 160, el => el.overflow_scrollbar()).py(12)
    .children(followTab(view.briefScroll, parts.flatMap((part, i) => part.map((el, j) => i && !j ? v_flex().w_full().flex_none().pt(20).child(el) : el))));
  return v_flex().id("lead-brief-content").flex_1().min_h(0).min_w(0)
    .on_size_change(({ height }, cx) => {
      const small = height / (settings().zoom || 1) < 180;
      if (small !== view.briefShort) { view.briefShort = small; cx.notify(); }
    }).child(body).when(!short, el => el.child(composer));
}
