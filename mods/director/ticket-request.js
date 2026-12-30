// The pull request, the merge request or the issue of a ticket: what it says, its chip and its address. director-forge writes them
// in tickets.json. The rest came from outside: a value that is not known is left out, and only an https address opens, on a click.
import { line, statusIcon, text, uiIcon } from "./components.js";
import { a2aOf } from "./a2a-model.js";
import { radius } from "./director.js";
import { ago } from "./terms.js";

const countNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const knownWord = (value, ...known) => known.includes(value) ? value : null;
const outsideCount = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
// What the request needs first, then where it is: [icon, color, words]. The shape and the words say it, never the color alone.
const REQUEST_LOOK = {
  merged: ["merge", "working", "Merged"], closed: ["close", "muted", "Closed"], conflict: ["conflict", "attention", "Conflict"], failed: ["error", "danger", "Checks failed"],
  changes: ["comment", "attention", "Changes asked"], draft: ["request-draft", "muted", "Draft"], open: ["request", "secondary", "Open"], unknown: ["request", "muted", ""],
};
const ISSUE_LOOK = { open: ["issue", "secondary", "Open"], closed: ["check", "muted", "Closed"], unknown: ["issue", "muted", ""] };

function outsideBase(about, issue) {
  if (!about || typeof about !== "object" || !knownWord(about.host, "github", "gitlab") || !countNumber(about.number)) return null;
  const { host, number } = about, short = (host === "gitlab" && !issue ? "!" : "#") + number, kind = issue ? "Issue" : host === "gitlab" ? "MR" : "PR";
  return { host, number, issue, kind, short: issue ? `Issue ${short}` : short, name: `${kind} ${short}`, unread: countNumber(about.unread) ?? 0,
    author: typeof about.author === "string" ? about.author.replace(/[^\w.\-[\]]/g, "").slice(0, 40) : "", at: typeof about.at === "string" ? about.at : null,
    url: typeof about.url === "string" && about.url.length < 2000 && /^https:\/\/[\w.-]+(:\d+)?\/[!-~]+$/.test(about.url) ? about.url : null };
}
// null without a request that can be read.
export function requestOf(ticket) {
  const saved = ticket?.request, about = outsideBase(saved, false);
  if (!about) return null;
  const state = knownWord(saved.state, "draft", "open", "merged", "closed"), checks = knownWord(saved.checks, "none", "pending", "passed", "failed"), review = knownWord(saved.review, "none", "changes", "approved");
  const conflict = saved.conflict === true, over = state === "merged" || state === "closed", { files, added, removed } = saved.size ?? {}, size = [files, added, removed].map(countNumber);
  const look = over ? state : conflict ? "conflict" : checks === "failed" ? "failed" : review === "changes" ? "changes" : state ?? "unknown";
  return Object.assign(about, { own: typeof saved.own === "boolean" ? saved.own : null, head: typeof saved.head === "string" ? saved.head : null, state, checks, review, conflict, over, look: REQUEST_LOOK[look],
    size: size.includes(null) ? null : { files: size[0], added: size[1], removed: size[2] } });
}
export function issueOf(ticket) {
  const about = outsideBase(ticket?.issue, true), state = knownWord(ticket?.issue?.state, "open", "closed");
  return about && Object.assign(about, { state, look: ISSUE_LOOK[state ?? "unknown"] });
}
// The badge of work that somebody outside asked for, as one more chip. It has no address: open says which conversation it opens in Director.
function talkOutside(ticket) {
  const from = a2aOf(ticket);
  return from && { a2a: true, kind: "A2A", short: "A2A", name: `A2A, ${from.label}`, author: from.who, url: null, open: from.id, at: null, unread: 0, state: null, over: true, look: ["a2a", "secondary", ""], where: from.channel };
}
// Each read of the board makes new tickets, so one is worked out once, not on each draw.
const outsides = new WeakMap(), NONE = [];
export function outsideOf(ticket) {
  if (!ticket?.request && !ticket?.issue && !ticket?.a2a) return NONE;
  if (!outsides.has(ticket)) outsides.set(ticket, [talkOutside(ticket), requestOf(ticket), issueOf(ticket)].filter(Boolean));
  return outsides.get(ticket);
}

export const sizeWords = ({ files, added, removed }) => `${outsideCount(files, "file")}, +${added} −${removed}`;
const CHECK_WORDS = { none: "No checks", pending: "Checks running", passed: "Checks passed", failed: "Checks failed" };
// What is known beside the state, in a few words each. Once it is over, only what stays true.
export const requestFacts = about => [about.author && `By ${about.author}`, about.where, about.size && sizeWords(about.size),
  ...about.issue || about.over ? [] : [CHECK_WORDS[about.checks], about.conflict && "Conflict", { changes: "Changes asked", approved: "Approved" }[about.review]],
  about.unread && `${about.unread} unread`].filter(words => words && words !== about.look[2]);
export const outsideTip = about => [[about.name, about.state && about.state[0].toUpperCase() + about.state.slice(1)].filter(Boolean).join(" · "), ...requestFacts(about),
  ago(about.at) && `Read ${ago(about.at)}`, about.url ? "Click to open it in the browser" : about.open && `Click to open the conversation ${about.open}`].filter(Boolean).join("\n");
// Whether a click on it does something, and what. view: the TicketsPart, which knows how to turn to the A2A page.
export const opens = about => Boolean(about?.url || about?.open);
export const openOutside = (about, cx, view) => { if (about.url) cx.open_url(about.url); else if (about.open) view?.openTalk(about.open, cx); };

export const outsideIcon = (t, { look: [icon, color, words], name }, size = 14) => icon === "error" ? statusIcon(t, "error", { size, label: `${name}, ${words}` }) : uiIcon(t, icon, size, t[color]);
/* The chips of a ticket in a room, as [{ key, about, left, width, words }]: with the state and what is unread, else with the state, else the
 * number alone. The icon of the first one is at 0: its padding hangs before it. A row of a list takes no handler, so its page finds the chip under the pointer: the width is fixed here. */
const CHIP = { pad: 4, icon: 14, gap: 4, between: 6 };
const chipWidth = words => CHIP.pad * 2 + CHIP.icon + CHIP.gap + Math.ceil(words.length * 5.9 + 7);
export function chipsOf(ticket, room) {
  const chips = [];
  let left = -CHIP.pad;
  for (const about of outsideOf(ticket)) {
    const state = about.issue && about.state === "open" ? "" : about.look[2], said = [about.short, state].filter(Boolean).join(" ");
    const words = [about.unread ? `${said} · ${about.unread} unread` : said, about.unread ? `${said} · ${about.unread}` : said, said, about.short].find(words => left + chipWidth(words) <= room);
    if (!words) continue;
    chips.push({ key: about.a2a ? "a2a" : about.issue ? "issue" : "request", about, left, width: chipWidth(words), words });
    left += chipWidth(words) + CHIP.between;
  }
  return chips;
}
export const chipAt = (chips, x) => chips.find(chip => x >= chip.left && x < chip.left + chip.width) ?? null;
export const chipsWidth = chips => chips.length ? chips.at(-1).left + chips.at(-1).width : 0;
export const drawChips = (t, chips) => line(CHIP.between).flex_none().ml(-CHIP.pad).children(chips.map(({ about, width, words }) =>
  line(CHIP.gap).flex_none().w(width).h(20).px(CHIP.pad).rounded(radius.mark).tooltip(outsideTip(about)).when(opens(about), el => el.cursor_pointer().hover(s => s.bg(t.selected)))
    .child(outsideIcon(t, about)).child(text(t, words, "small", t.secondary).min_w(0).truncate())));

/* The question about somebody else's request carries { host, number, head }: what is known of that request, from the ticket that has it.
 * stale: newer commits came since the question. null when the question is about something else. */
export function askedRequest(decision, ticketOf) {
  const asked = requestOf({ request: decision?.request });
  if (!asked) return null;
  const about = (decision.linked_tickets ?? []).map(id => requestOf(ticketOf(id))).find(found => found?.host === asked.host && found.number === asked.number) ?? asked;
  return { ...about, stale: Boolean(!about.over && asked.head && about.head && asked.head !== about.head) };
}
// What each answer lets the lead do, for the five choices of the question. Words alone, or another choice, approve nothing.
export function answerEffect({ host, over, stale, name }, option) {
  const where = host === "gitlab" ? "GitLab" : "GitHub";
  if (over) return `${name} is over. Your lead reads the answer, and nothing is merged or closed.`;
  if (option === "Accept as it is" || option === "Accept, then correct") return stale ? "Your lead reads the new commits and asks you again before any merge."
    : `The lead merges this version on ${where}${option === "Accept as it is" ? "" : ", then corrects it in a ticket of its own"}.`;
  if (option === "Refuse") return stale ? "Your lead reads the new commits and asks you again before it closes anything." : `The lead closes it on ${where} and says why, from your account.`;
  if (option === "Ask for changes" || option === "Comment and wait") return `The lead writes it on ${where}, from your account. Nothing is merged or closed.`;
  return "Your lead reads the answer. Only a choice above lets it merge or close.";
}
