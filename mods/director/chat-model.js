/*
 * What the Chat page knows before it draws: the text of a message, who a conversation waits for, and its rows from top to
 * bottom. Nothing here draws or runs a command. See CONTRACT.md, "Agent chat".
 */
import { shortDate } from "./terms.js";

// One mark per person on a message. key: what the keyboard presses on the message under the cursor. ink: a role of the palette.
export const MARKS = {
  agree: { icon: "thumb-up", word: "Agree", key: "a", ink: "text" },
  disagree: { icon: "thumb-down", word: "Disagree", key: "d", ink: "attention" },
  done: { icon: "check", word: "Done", key: "x", ink: "working" },
  seen: { icon: "eye", word: "Seen", key: "s", ink: "secondary" },
};
const TOGETHER_MS = 5 * 60000; // messages of one speaker under one name
const QUIET_MS = 10 * 60000;   // after this, nobody "is talking" any more
const START = 280;             // the first paragraph of a message, for a person who passes by: 200 when an agent writes it
const SHORT = 400;             // a message up to this is never cut

// ── Text ──
// No control character and no hidden direction mark, which could make a line read as another one.
export const plain = text => String(text ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, "    ")
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "");
export const oneLine = text => plain(text).replace(/\s+/g, " ").trim();
export const length = text => [...text].length;
// A message is lines of text and code between ``` fences. Nothing else has a meaning.
export function blocks(text) {
  const out = [];
  let code = null;
  for (const line of plain(text).split("\n")) {
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
    if (code) {
      if (fence && !fence[2] && fence[1].startsWith(code.fence)) code = null;
      else code.lines.push(line);
    } else if (fence) out.push(code = { code: true, fence: fence[1], lang: fence[2], lines: [] });
    else {
      if (!out.length || out.at(-1).code) out.push({ lines: [] });
      out.at(-1).lines.push(line);
    }
  }
  return out.map(({ code, lang, lines }) => {
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    return code ? { code, lang, lines } : { lines };
  }).filter(block => block.lines.length);
}
// The words of a message in one line, without its code.
export const excerpt = text => {
  const all = blocks(text), words = all.filter(block => !block.code).flatMap(block => block.lines).join(" ");
  return oneLine(words || (all.length ? "Code" : "")).replace(/`/g, "").slice(0, 120);
};
// Mia → mia, Zoé Martin → zoe-martin, as director-chat names people.
const handle = name => String(name || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
// What follows an @ and who it is.
export function handlesOf(chat) {
  const known = new Map(["all", "lead", "user"].map(id => [id, id]));
  for (const p of chat.people) {
    if (p.number) known.set("dev-" + p.number, p.id);
    if (p.name) known.set(handle(p.name), p.id);
    if (p.id.startsWith("dev:")) known.set(p.id.slice(4), p.id);
  }
  return known;
}
// One line as words, each made of plain, mention and code pieces. null when it is only text.
export function pieces(line, known) {
  if (!/[@`]/.test(line)) return null;
  const words = [];
  let word = null, marked = false;
  const add = (text, kind) => {
    for (const part of text.split(/( +)/)) {
      if (!part) continue;
      if (/^ +$/.test(part)) { word = null; continue; }
      if (!word) words.push(word = []);
      word.push(kind ? { text: part, kind } : { text: part });
    }
    if (kind) marked = true;
  };
  for (const part of line.split(/(`[^`]+`)/)) {
    if (/^`[^`]+`$/.test(part)) { add(part.slice(1, -1), "code"); continue; }
    let last = 0;
    for (const found of part.matchAll(/(^|[^\p{L}\p{N}_@.])(@[\p{L}\p{N}_][\p{L}\p{N}_-]*)/gu)) {
      const name = found[2].slice(1).toLowerCase();
      if (!known.has(name)) continue;
      const at = found.index + found[1].length;
      add(part.slice(last, at));
      name === "user" ? add("@you", "you") : add(found[2], "mention");
      last = at + found[2].length;
    }
    add(part.slice(last));
  }
  return marked ? words : null;
}
// The IDs of those a message mentions, outside its code.
export const mentionsIn = (text, known) => !text.includes("@") ? [] : blocks(text).filter(block => !block.code).flatMap(block => block.lines)
  .flatMap(line => pieces(line, known) || []).flat().filter(piece => piece.kind === "mention").map(piece => known.get(piece.text.slice(1).toLowerCase()));
// "@dev-1 @dev-2 I have…": who it is for goes in one quiet line above the words. One name stays where it is.
export function addressed(text, known) {
  const to = [];
  let rest = plain(text).trimStart();
  for (;;) {
    const found = /^@([\p{L}\p{N}_][\p{L}\p{N}_-]*)[,:;]?\s+(?:and\s+(?=@))?/u.exec(rest), id = found && known.get(found[1].toLowerCase());
    if (!id) break;
    if (!to.includes(id)) to.push(id);
    rest = rest.slice(found[0].length);
  }
  return to.length > 1 ? { to, rest } : { to: [], rest: plain(text) };
}
// The end of the last sentence that fits, else of the last word.
function cut(words, most) {
  if (length(words) <= most) return words;
  const room = [...words].slice(0, most).join(""), ends = [...room.matchAll(/[.!?](?=\s)/g)].map(found => found.index + 1).filter(at => at >= 60);
  if (ends.length) return room.slice(0, ends.at(-1));
  const short = room.slice(0, Math.max(room.lastIndexOf(" "), 40));
  return ((short.match(/`/g) || []).length % 2 ? short.slice(0, short.lastIndexOf("`")) : short).trimEnd() + "…";
}
/* What a person who passes by reads (start), and what stays folded under it (more), as blocks. Without a clear first paragraph,
 * the start is a few lines of the message and more is all of it: whole says so. */
export function foldOf(text) {
  const all = blocks(text), [first] = all;
  if (!first) return { start: [], more: null };
  if (first.code) return all.length === 1 && first.lines.length <= 12 ? { start: all, more: null }
    : { start: [{ lines: [`${first.lang || "Code"}, ${first.lines.length} lines`] }], more: all, whole: true };
  const end = first.lines.findIndex(line => !line.trim()), head = end < 0 ? first.lines : first.lines.slice(0, end);
  const rest = [{ lines: end < 0 ? [] : first.lines.slice(end + 1) }, ...all.slice(1)].filter(block => block.lines.length);
  const size = block => length(block.lines.join("\n")), coded = rest.some(block => block.code);
  if (size({ lines: head }) <= START && head.length <= 6) {
    const little = !coded && rest.reduce((sum, block) => sum + block.lines.length, 0) <= 2 && rest.reduce((sum, block) => sum + size(block), 0) <= 160;
    return little ? { start: all, more: null } : { start: [{ lines: head }], more: rest };
  }
  if (!coded && size(first) <= SHORT && first.lines.length <= 8) return { start: all, more: null };
  return { start: [{ lines: head.length > 6 && size({ lines: head.slice(0, 3) }) <= START ? head.slice(0, 3) : [cut(oneLine(head.join(" ")), 240)] }], more: all, whole: true };
}

// What a message says, in one line: its first paragraph. For a quote, or for the answer to a question.
export const gist = text => {
  const words = oneLine(foldOf(text).start.filter(block => !block.code).flatMap(block => block.lines).join(" ")).replace(/`/g, "");
  return words || excerpt(text);
};
// A title in a few words: "Refactor session handling into an…".
export const few = (words, most = 40) => length(words) <= most ? words : [...words].slice(0, most).join("").replace(/\s+\S*$/, "") + "…";

// ── Time ──
const day = at => { const d = new Date(at); return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate(); };
export function dayName(at, now = Date.now()) {
  const today = new Date(now);
  if (day(at) === day(now)) return "Today";
  if (day(at) === day(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) return "Yesterday";
  return shortDate(at, now);
}
export const clock = at => { const d = new Date(at); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
// How long something waits: "4 min", "2 h", then "since Dec 8".
export function waited(at, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  return !Number.isFinite(minutes) ? "" : minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `since ${shortDate(at, now)}`;
}

// ── Order ──
/* What the conversation shows from top to bottom. from: how many older messages stay out, most: how many are in. fresh: the first new one.
 * Who came and went takes one line, however many they are. */
export function rowsOf(messages, { from = 0, fresh = 0, most = Infinity } = {}) {
  const rows = from ? [{ kind: "earlier", count: from }] : [];
  let group = null, last = null;
  const happened = (m, event) => {
    if (rows.at(-1)?.kind === "event" && event !== "closed" && rows.at(-1).items.at(-1).event !== "closed") rows.at(-1).items.push({ m, event });
    else rows.push({ kind: "event", items: [{ m, event }] });
    group = null;
  };
  for (const m of messages.slice(from, from + most)) {
    const { n, at, event, who, from: by } = m.metadata;
    if (day(at) !== last) { rows.push({ kind: "day", at }); last = day(at); group = null; }
    if (n === fresh) { rows.push({ kind: "new" }); group = null; }
    if (event) { happened(m, event); continue; }
    if (who?.length) happened(m, "joined"); // brought in by a mention: they are there before it is said
    if (group?.by === by.id && at - group.last < TOGETHER_MS) group.items.push(m);
    else rows.push(group = { kind: "group", by: by.id, name: by.name, at, items: [m] });
    group.last = at;
  }
  if (messages.length > from + most) rows.push({ kind: "later", count: messages.length - from - most });
  return rows;
}
export const listed = names => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

// ── Who waits for whom ──
// director-chat says it in chat.status. A conversation written before that says less, and never something wrong.
export function statusOf(chat) {
  const said = chat.status || {};
  if (chat.state !== "open") return { ...said, state: "settled", on: [], since: chat.closed_at, outcome: said.outcome ? oneLine(said.outcome) : null };
  if (chat.held) return { ...said, state: "held", on: said.on || [] };
  // A mention of the user counts too when an older question waits for someone else.
  if (said.state === "waiting" && (said.on === "anyone" || said.on?.length) && (!chat.asks || waitsForUser(said))) return said;
  if (chat.asks) return { state: "waiting", on: [{ id: "user", name: "You", doing: "user" }], since: chat.updated_at, mention: true };
  return { ...said, state: "talking", on: [] };
}
export const waitsForUser = status => status.state === "waiting" && Array.isArray(status.on) && status.on.some(p => p.id === "user");
const placeOf = chat => {
  const status = statusOf(chat);
  return status.state === "settled" ? "closed" : status.state === "held" || waitsForUser(status) ? "you" : status.state === "waiting" ? "waiting" : "open";
};
// What needs the user first, then what waits, what moves and what is settled.
// kept: the conversation on screen stays where it was clicked, although reading it settled what it asked.
export const keptOf = chat => ({ id: chat.id, place: placeOf(chat) });
export function sections(chats, kept = null) {
  const place = c => { const now = placeOf(c); return now !== "closed" && kept?.id === c.id && kept.place === "you" ? "you" : now; };
  return [["you", "Needs you"], ["waiting", "Waiting for an answer"], ["open", "Talking"], ["closed", "Settled"]]
    .map(([key, title]) => ({ key, title, items: chats.filter(c => place(c) === key).sort((a, b) => b.updated_at - a.updated_at) }))
    .filter(section => section.items.length);
}
/* Where a conversation stands, in words, for its row. names(ids) writes who. ink: a role of the palette. dated: the words have the time. quiet: nothing is going on. */
export function standing(chat, names, now = Date.now()) {
  const status = statusOf(chat), { on, since, outcome } = status, time = since ? " · " + waited(since, now) : "";
  if (status.state === "settled") return { icon: "check", ink: "muted", words: outcome ? `Settled: ${outcome}` : `Closed by ${names([chat.closed_by || "lead"])}` };
  if (status.state === "held") return { icon: "pause", ink: "attention", words: "Paused: they wrote a lot without you" };
  if (waitsForUser(status)) {
    const others = on.filter(p => p.id !== "user").map(p => p.id);
    return { icon: "ask", ink: "action", words: `Asks you${others.length ? " and " + names(others) : ""}${time}`, dated: Boolean(time) };
  }
  if (on === "anyone") return { icon: "clock", ink: "attention", words: `Waiting for anyone who knows${time}`, dated: Boolean(time) };
  if (on.length) {
    const gone = on.every(p => p.doing === "stopped");
    return { icon: "clock", ink: "attention", words: gone ? `No answer: ${names(on.map(p => p.id))} stopped` : `Waiting for ${names(on.map(p => p.id))}${time}`, dated: !gone && Boolean(time) };
  }
  const here = chat.people.filter(p => !p.left).map(p => p.id);
  if (now - chat.updated_at < QUIET_MS && here.length > 1) return { icon: "chat", ink: "secondary", words: `${names(here)} are talking` };
  return { icon: "chat", ink: "muted", words: "Nobody waits for an answer", quiet: true };
}
// What a person who has to answer does now.
export const doingWords = ({ doing, paused, read }, name) => paused ? `${name} is paused and answers when you resume the ticket.` : ({ working: read ? `${name} has read it and is working.` : `${name} is working and reads this at its next step.`,
  idle: read ? `${name} has read it and is not working now.` : `${name} is being woken.`,
  stopped: `${name} has stopped and will not answer.` })[doing] || "";

// ── A poll ──
// How many voted for what. best: the options with the most votes, several when it is a tie, none without a vote.
export function pollOf(ask) {
  const options = (ask.options || []).map(option => ({ text: oneLine(option.text), votes: option.votes || [] }));
  const most = Math.max(0, ...options.map(option => option.votes.length)), voted = new Set(options.flatMap(option => option.votes.map(vote => vote.id)));
  return { options, most, voted, best: most ? options.filter(option => option.votes.length === most) : [],
    left: Array.isArray(ask.to) ? ask.to.filter(id => !voted.has(id)) : [] };
}

// The word after an @ being typed, and who it can become.
export function mentionAt(text, cursor) {
  const found = /(^|[\s(])@([^\s@]*)$/.exec(text.slice(0, cursor));
  return found && { text, start: cursor - found[2].length - 1, end: cursor, word: found[2].toLowerCase() };
}
