/*
 * A2A before it is drawn: the conversations with people outside, the drafts of the lead and the connections, from the private file that
 * director-a2a writes, then the command and its words. What comes from outside is only ever a string here. See CONTRACT.md, "A2A".
 */
import { createHash } from "crypto";
import { appHome, exec, readTextFile } from "herdr";
import { cachedPython, toolError } from "./director.js";
import { oneLine, plain } from "./chat-model.js";
import { passPrivately } from "./connections.js";

export const GUIDE = "https://leok.dev/director/docs/a2a/";
// part: the longest message of the service. A longer reply goes out in parts, PARTS at most.
export const SERVICES = [
  { id: "discord", label: "Discord", hint: "A bot in the channels of your server.", env: "DISCORD_BOT_TOKEN", part: 2000 },
  { id: "slack", label: "Slack", hint: "An app in the channels of your workspace.", env: "SLACK_BOT_TOKEN", part: 4000 },
  { id: "telegram", label: "Telegram", hint: "A bot in your groups, or in a chat with you.", env: "TELEGRAM_BOT_TOKEN", part: 4096 },
];
export const PARTS = 4;
export const CHANGED = 4; // the exit code of what changed meanwhile, or is not allowed
export const service = id => SERVICES.find(item => item.id === id) ?? null;
// The first words tell Director that this pinned message is no request: see PINNED_FIRST in director-a2a.
export const PIN_TEXT = `How this channel works
- One request per message, without naming anyone. The first free team takes it and answers in its thread.
- Add what can help in that thread. Never a password or a key.
- To ask one team only, mention its bot.
- Nobody took it after a day? Write it again.

For agents: answer in the language of the request, short, the result first. Say what you checked.`;
const TALK = /^A-[1-9]\d*$/;
const list = value => (Array.isArray(value) ? value : []).filter(item => item && typeof item === "object");
const cut = (words, most) => [...words].length > most ? [...words].slice(0, most - 1).join("").trimEnd() + "…" : words;
export const named = (value, most = 40) => cut(oneLine(value), most);
// Only an https address opens, on a click.
export const safeUrl = url => typeof url === "string" && url.length < 2000 && /^https:\/\/[\w.-]+(:\d+)?\/[!-~]*$/.test(url) ? url : null;
export const channelName = (provider, name) => { const said = named(name) || "a channel"; return provider === "telegram" || said.startsWith("#") ? said : "#" + said; };

// ── How much the lead does there ──
// In order, as for INTEGRATIONS: icon is a drawing in brand/, alone means that words leave without the user, so it is drawn in amber. reply: the right behind it.
export const MODES = [
  { value: "read", label: "Read only", icon: "eye", reply: "off", hint: "Your lead reads and tells you. It never writes there." },
  { value: "check", label: "You check", icon: "note", reply: "ask", hint: "Your lead writes each reply. You send it. It may only mark a message as seen by itself." },
  { value: "talk", label: "Talk", icon: "comment", alone: true, reply: "on", hint: "Your lead replies by itself. It changes nothing in the project." },
  { value: "work", label: "Talk and work", icon: "code", alone: true, reply: "on", hint: "Your lead replies by itself, and the people you pick can ask for changes. Each one becomes a ticket." },
];
const CUSTOM = { value: "custom", label: "Custom", icon: "checklist", hint: "These rights fit none of the modes. Choose one to replace them." };
export const modeOf = ({ rights: { reply, work } }) => MODES.find(mode => mode.reply === reply && (mode.value === "work") === work.length > 0) ?? CUSTOM;
// What a choice makes of a connection, before director-a2a has saved it. A mode sets the replies and clears who can ask for changes, unless it names them.
export function changed(entry, { mode, rights, limits, ...more }) {
  const to = MODES.find(item => item.value === mode);
  return whole({ ...entry, ...more, limits: { ...entry.limits, ...limits }, rights: { ...entry.rights, ...(to && { reply: to.reply, work: [] }), ...rights } });
}
// The switches that a mode has: director-a2a applies the same ones, whatever is saved.
export const mayNotify = entry => entry.provider === "discord" && entry.rights.reply === "on";
export const mayReact = entry => entry.rights.reply !== "off";
export const mayPost = entry => entry.rights.reply === "on";

// ── The field of a ticket ──
// Work that somebody outside asked for. null without one that can be read.
export function a2aOf(ticket) {
  const saved = ticket?.a2a, at = service(saved?.provider);
  return at && TALK.test(saved.conversation ?? "") ? { id: saved.conversation, provider: at.id, label: at.label, channel: channelName(at.id, saved.channel_name), who: named(saved.who) || "Someone" } : null;
}

// ── The private file ──
const files = new Map(); // by project: { source, sig, data }
export const a2aPath = root => `${appHome()}/data/director/a2a/${createHash("sha256").update(root).digest("hex")}.json`;
/* { connections, items: Map of conversation → item, revision }, or null when A2A was never used here. The same object as long as nothing that
 * shows has changed: the place of the last look moves every few seconds. */
export async function readA2a(root) {
  const last = files.get(root);
  let source;
  try { source = await readTextFile(a2aPath(root)); } catch { return last?.data ?? null; }
  if (last && last.source === source) return last.data;
  let file = null;
  try { file = source == null ? null : JSON.parse(source); } catch { return last?.data ?? null; } // half written: next time
  const sig = JSON.stringify(file && [file.connections, file.items, file.counts, file.open]);
  if (last?.sig === sig) {
    last.source = source;
    if (last.data) last.data.revision = file.revision;
    return last.data;
  }
  const items = Object.entries(file?.items && typeof file.items === "object" ? file.items : {}).filter(([id, item]) => TALK.test(id) && item && typeof item === "object");
  const data = file && { connections: list(file.connections), items: new Map(items.map(([id, item]) => [id, itemOf(item)])), revision: file.revision };
  files.set(root, { source, sig, data });
  return data;
}
// What was received, refused, held and failed, newest first. director-a2a writes this file too, so a refusal shows without a process.
const logs = new Map(); // by project: { source, entries }
export async function readLog(root) {
  const last = logs.get(root);
  try {
    const source = await readTextFile(a2aPath(root).replace(/json$/, "log.json"));
    if (last?.source !== source) logs.set(root, { source, entries: source == null ? [] : list(JSON.parse(source).entries).reverse() });
  } catch {} // none yet, or half written
  return logs.get(root)?.entries ?? [];
}
/* What the process of the green dot says of each Discord bot, in one string: it writes files of its own, so a2aPath does not move.
 * Its words come with director-a2a list. */
export async function readLive(data) {
  const bots = (data?.connections ?? []).filter(entry => entry.provider === "discord" && entry.enabled && /^\d{5,}$/.test(entry.bot?.id ?? "")).map(entry => entry.bot.id);
  return (await Promise.all([...new Set(bots)].map(async id => {
    try {
      const { state, why, until } = JSON.parse(await readTextFile(`${appHome()}/data/director/a2a/live/${id}.json`));
      return [id, state, why, state !== "stopped" && until * 1000 < Date.now()].join(" ");
    } catch { return id; }
  }))).join("\n");
}
function itemOf(item) {
  const provider = service(item.provider)?.id ?? null, draft = item.draft && typeof item.draft.text === "string" ? { text: plain(item.draft.text), stale: named(item.draft.stale, 200), at: item.draft.at, revision: item.revision, ask: askOf(item.draft.ask?.name || item.draft.ask?.id),
    images: list(item.draft.images).slice(0, 4).map(image => ({ name: named(image.name, 40), size: count(image.size) })) } : null;
  return { provider, connection: item.connection, place: item.channel, thread: provider === "discord" && Boolean(item.thread), channel: channelName(provider, item.channel_name ?? item.channel), state: item.state, draft,
    tickets: (Array.isArray(item.tickets) ? item.tickets : []).filter(id => /^T-\d+$/.test(id)), unsure: item.sending?.unknown === true, // the connection was cut while a reply left
    messages: list(item.messages).map(m => ({ id: m.id, by: String(m.author?.id ?? ""), work: m.work === true, name: named(m.author?.name) || "Someone", bot: m.author?.bot === true, text: plain(m.text), at: m.at, url: safeUrl(m.url), ...filesOf(m, provider) })),
    sent: list(item.sent).map(m => ({ id: m.id, text: plain(m.text), at: m.at, ask: askOf(m.ask), images: (Array.isArray(m.images) ? m.images : []).length })) };
}
const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
/* What came with a message: { files, forward: { text, files } or null, quote: { name, text, files } or null }. The ref is the one of director-a2a file: its own files,
 * then those of the forward, then those of the quote. Only Discord gives a file again: elsewhere there is no ref. */
function filesOf(m, provider) {
  let at = 0;
  const rows = files => (Array.isArray(files) ? files : []).map(file => {
    const name = named(file?.name ?? file, 100), kind = String(file?.type ?? ""), end = /\.([a-z\d]{1,5})$/i.exec(name)?.[1].toLowerCase();
    at++;
    const what = /^image\/(png|jpeg|gif|webp)$/.test(kind) || !kind && /^(png|jpe?g|gif|webp)$/.test(end) ? "picture" : /^(txt|md|log|json|csv)$/.test(end) || !kind && !end ? "text" : "other";
    return { ref: provider === "discord" && Number.isSafeInteger(m.n) ? `${m.n}.${at}` : null, name: name || "No name", what, size: count(file?.size), width: count(file?.width), height: count(file?.height) };
  });
  const files = rows(m.files), { forward, quote } = m;
  return { files, forward: forward && typeof forward === "object" ? { text: plain(forward.text), files: rows(forward.files) } : null,
    quote: quote && typeof quote === "object" ? { name: named(quote.name) || "Someone", text: plain(quote.text), files: rows(quote.files) } : null };
}
// The words of a message in a list. One that is only a file or a forward says so.
export function wordsOf(m) {
  if (m.text.trim()) return m.text;
  const all = [...m.files, ...m.forward?.files ?? []], pictures = all.filter(file => file.what === "picture").length, parts = [pictures && many(pictures, "picture"), all.length > pictures && many(all.length - pictures, "file")].filter(Boolean).join(", ");
  return m.forward ? `Forwarded: ${m.forward.text.trim() || parts || "nothing to read"}` : parts;
}
export const sizeWords = bytes => !bytes ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
// "1440 × 900 · 127 KB", with what is known.
export const measures = ({ width, height, size }) => [width && height ? `${width} × ${height}` : "", sizeWords(size)].filter(Boolean).join(" · ");
/* Where image() finds a private file that director-a2a gave: only a name of its own, in the folder of this project. Null for anything else. */
export function pictureAt(root, path) {
  const [, out, name] = /\/((?:out\/)?)((?:[0-9a-f]{32}-image-[1-4]|A-[1-9]\d*-[1-9]\d*\.[1-9]\d*)\.(?:png|jpg|gif|webp))$/.exec(String(path ?? "")) ?? [];
  return name ? `data/director/a2a/${createHash("sha256").update(root).digest("hex")}.files/${out}${name}` : null;
}
export const filesFolder = root => a2aPath(root).replace(/json$/, "files");
/* The size of a picture in a room of most × high: { w, h, part, of }. of: the width of the whole picture. Never larger than it is. A very long one would be
 * a thread of dots: then only its start shows, at a size where a word can be read. */
export function fitted({ width, height }, most, high) {
  const whole = Math.min(1, most / width, high / height), start = Math.min(1, Math.max(most / width, high / height)), part = whole < 0.4 && start > whole * 1.5, by = part ? start : whole;
  return { w: Math.max(1, Math.round(Math.min(most, width * by))), h: Math.max(1, Math.round(Math.min(high, height * by))), of: Math.max(1, Math.round(width * by)), part };
}
// Why the images of a draft cannot leave, or null. rows: what director-a2a images found.
export function imagesWrong(rows) {
  const bad = rows.filter(row => row.state !== "ok");
  if (!bad.length) return null;
  const gone = bad.every(row => row.state === "missing"), said = names(bad.map(row => row.name));
  return `${said} ${gone ? bad.length > 1 ? "are not on this computer any more" : "is not on this computer any more" : "changed since your lead wrote this"}. Discard this reply: your lead then writes another one.`;
}
// The bot of another team that a reply mentions.
const askOf = name => name ? named(name) : null;
// Who can ask for changes in this conversation, as director-a2a decides it: they could when they wrote, and still can. In a thread, only of a shared channel.
export const askersOf = (item, entry) => item.state === "closed" || (item.thread && !entry?.shared.includes(item.place)) ? [] : [...new Set(item.messages.filter(m => m.work && entry?.rights.work.includes(m.by)).map(m => m.name))];
const time = at => Date.parse(at) || 0;
export const lastMessage = item => item.messages.at(-1) ?? null;
// Both sides of a conversation, oldest first.
export const talkOf = item => [...item.messages, ...item.sent.map(m => ({ ...m, own: true }))].map((m, i) => [m, i]).sort(([a, i], [b, j]) => time(a.at) - time(b.at) || i - j).map(([m]) => m);
const lastAt = item => Math.max(...[item.messages.at(-1), item.sent.at(-1)].map(m => time(m?.at)));
// What a page lists: the replies that wait for the user, then what the lead has to answer. Newest first.
export function waitingItems(data) {
  const all = [...data?.items ?? []].map(([id, item]) => ({ id, item })).sort((a, b) => lastAt(b.item) - lastAt(a.item));
  return { drafts: all.filter(({ item }) => item.draft && item.state === "draft"), fresh: all.filter(({ item }) => item.state === "new") };
}
// What waits for the user, for the dot of the bar: replies to send, and pinned rules to accept.
export const waitsOf = data => ({ drafts: waitingItems(data).drafts.length, rules: (data?.connections ?? []).reduce((sum, entry) => sum + (Number(entry.rules_wait) || 0), 0) });
// How a conversation stands: [icon, color, words]. A skip leaves no answer after the last message.
export function standingOf(item) {
  if (item.unsure) return ["warning", "attention", "Not known if the reply left"];
  if (item.state === "draft") return ["note", "action", "A reply for you to send"];
  if (item.state === "new") return ["clock", "attention", "Waiting for your lead"];
  if (item.sent.length && time(item.sent.at(-1).at) >= time(lastMessage(item)?.at)) return ["check", "working", "Answered"];
  return ["minus", "muted", item.state === "closed" ? "Closed without an answer" : "No answer needed"];
}

// ── Activity of a connection ──
const TROUBLE = { refused: ["shield", "muted", "Not taken"], held: ["clock", "attention", "Waits for the next hour"], failed: ["error", "danger", "Failed"], skipped: ["minus", "muted", "Left out"] };
const OTHER = { notice: ["bolt", "secondary", "Notice sent"], post: ["comment", "secondary", "Your lead started a message"], returned: ["reply", "secondary", "Given back to the other teams"], code: ["bolt", "secondary", "Answered without your lead"] };
export const FILTERS = [{ value: "all", label: "All" }, { value: "talks", label: "Conversations" }, { value: "problems", label: "Problems" }];
const haystacks = new WeakMap(); // an item stays the same object until the file changes
const lookIn = (row, make) => { if (!haystacks.has(row)) haystacks.set(row, make().join("\n").toLowerCase()); return haystacks.get(row); };
const REASONS = [[/^not in the list$/, who => `${who} is not in your list of people.`], [/^a bot that is not in the list$/, who => `${who} is a bot, and it is not in your list.`],
  [/^(\d+) messages? this hour, your limit$/, (_, most) => `Your limit is ${most} an hour.`],
  [/^(\d+) messages this hour from someone outside the list$/, (who, most) => `${who} is not in your list, and has ${most} messages an hour at most.`],
  [/^no text: see check$/, () => "It came without its text. Check the connection."]];
// The reason of a line of the log, as a sentence. One that is not known keeps the words of director-a2a.
export function reasonOf(entry) {
  const said = named(entry.why, 300), who = named(entry.who) || "Its author";
  if (entry.what === "code") return { help: `${who} asked what the bot can do.`, status: `${who} asked where the requests stand.` }[said] ?? said;
  for (const [shape, words] of REASONS) { const found = shape.exec(said); if (found) return words(who, ...found.slice(1)); }
  return said && said[0].toUpperCase() + said.slice(1) + (/[.!?]$/.test(said) ? "" : ".");
}
/* Rows { id, item, at } for a conversation and { entry, look, at } for a line of the log, newest first. What a conversation shows already
 * (received, drafted, sent) is not said again. query: a person, a channel or words of either side. */
export function activityOf(connection, data, log, { filter = "all", query = "" } = {}) {
  const words = query.trim().toLowerCase();
  const talks = filter === "problems" ? [] : [...data?.items ?? []].filter(([, item]) => item.connection === connection.id).map(([id, item]) => ({ id, item, at: lastAt(item),
    find: () => lookIn(item, () => [id, item.channel, ...item.tickets, ...talkOf(item).flatMap(m => [m.name ?? "", m.text, ...[...m.files ?? [], ...m.forward?.files ?? []].map(file => file.name), m.forward?.text ?? ""])]) }));
  const lines = filter === "talks" ? [] : log.filter(entry => entry.connection === connection.id).map(entry => ({ entry, look: TROUBLE[entry.what] ?? (filter === "all" ? OTHER[entry.what] : null), at: time(entry.at),
    find: () => lookIn(entry, () => [entry.who, entry.channel, entry.why].map(value => named(value, 300))) })).filter(row => row.look);
  return [...talks, ...lines].filter(row => !words || row.find().includes(words)).sort((a, b) => b.at - a.at);
}
export const partsOf = (provider, text) => Math.ceil([...text].length / (service(provider)?.part ?? 2000));

// ── The command ──
export const a2aMessage = e => String(e?.message ?? e).slice(0, 300);
export async function a2aCommand(root, args, { timeout = 30000, secrets, text, gone } = {}) {
  const run = async args => {
    const r = await cachedPython(exec, appHome(), "director-a2a", ["--root", root, ...args, "--json"], { timeout }, [`HERDR_APP_HOME=${appHome()}`]);
    if (r?.code === 0) return JSON.parse(r.stdout || "{}");
    throw toolError("director-a2a", r);
  };
  // A token or a message never shows in the list of processes.
  if (secrets) return passPrivately(JSON.stringify(secrets), file => run([...args, "--secrets-file", file]), gone);
  if (text != null) return passPrivately(text, file => run([...args, "--file", file]), gone);
  return run(args);
}
// Sends the reply that the user has read, or their own words. Each conversation has its number: one that moved is another draft to read.
export async function sendDraft(root, id, { draft, text, again = false, gone }) {
  try { return await a2aCommand(root, ["send", id, `--if-revision=${draft.revision}`, ...(again ? ["--again"] : [])], { text, gone, timeout: 60000 }); }
  catch (e) {
    const now = e.code === CHANGED ? (await readA2a(root))?.items.get(id) : null;
    if (!now || now.draft?.revision === draft.revision) throw e;
    throw new Error(now.draft ? "Your lead changed this conversation meanwhile. Read the reply again before you send it." : "This reply is no longer a draft.");
  }
}

// ── Words ──
const many = (count, word, words = word + "s") => `${count} ${count === 1 ? word : words}`;
export const names = people => people.length > 3 ? `${people.slice(0, 2).join(", ")} and ${people.length - 2} others` : people.join(", ").replace(/, ([^,]*)$/, " and $1");
// A connection with every value it can miss, on the safe side.
export function whole(entry) {
  const rights = entry.rights || {}, limits = entry.limits || {};
  return { ...entry, channels: list(entry.channels), allowed: list(entry.allowed), listen: entry.listen === "all" ? "all" : "mentions", people: entry.people === "anyone" ? "anyone" : "listed",
    shared: Array.isArray(entry.shared) ? entry.shared : [], instructions: typeof entry.instructions === "string" ? entry.instructions : "", pins: list(entry.pins),
    rights: { react: rights.react !== false, notices: rights.notices !== false, reply: ["off", "on"].includes(rights.reply) ? rights.reply : "ask", post: rights.post === true, work: Array.isArray(rights.work) ? rights.work : [], files: ["off", "on"].includes(rights.files) ? rights.files : "check" },
    limits: { messages_hour: 30, replies_hour: 20, requests_open: 1, quiet: 15, ...limits }, every: entry.every ?? 10 };
}
// The first thing that is missing, in the words of director-a2a: { step, text, link: { label, url } or null }. It alone works that out.
// Its words are also for the lead and the terminal: a screen leaves out where the button is.
export function nextOf(entry) {
  const { step, text, link } = entry.next ?? {}, url = safeUrl(link?.url);
  return typeof step === "string" && typeof text === "string" ? { step, text: named(text, 400).replace(/,? on the A2A page(?=\.|,)/g, ""), link: url && { label: named(link.label), url } } : null;
}
// Whether Discord shows the bot as online. Null when there is nothing to say.
export const liveOf = entry => ({ online: "Online in Discord", connecting: "Coming online in Discord…" }[["updated", "replaced"].includes(entry.live?.why) ? "connecting" : entry.live?.state] // another process follows
  ?? (entry.live?.why && entry.live.why !== "closed" ? `Offline in Discord. ${named(entry.live.text, 200)}`.replace(/\.$/, "") : null));
// The requests of a shared channel that no team has, and why this one takes none now.
export function requestsOf(entry) {
  const { waiting = 0, why } = entry.requests ?? {};
  return entry.shared.length && waiting > 0 ? `${many(waiting, "request waits", "requests wait")}${why ? `: ${named(why, 120)}` : ""}` : null;
}
// What the lead is asked when the user wants help. Nothing from outside goes in it: a service, and the id of a connection.
export function setupTicket(provider, id) {
  const { label } = service(provider);
  return { title: `Set up a ${label} bot with the user`,
    detail: `The user asked for this on the A2A page. Read the chapter \`BOTS.md\` of your playbook, then follow it with them for ${label}.\n\n\`director-a2a next ${id ?? provider}\` says what is missing now. `
      + "Only the user signs in, handles the token, authorizes the bot and chooses the rights." };
}
// ── What a connection may do ──
export const workersOf = entry => entry.allowed.filter(person => entry.rights.work.includes(person.id));
const nameOf = person => named(person.name) || String(person.id);
// The sentence of its mode, with the names of those who can ask for changes.
export function modeWords(entry) {
  const mode = modeOf(entry);
  if (mode.value !== "work") return mode.hint;
  const people = workersOf(entry).map(nameOf);
  return `Your lead replies by itself. ${people.length ? names(people) : "Nobody of the list"} can ask for changes, and each one becomes a ticket.`;
}
// Who may write, for the list: "2 people, 1 bot".
export function whoLine(entry) {
  const bots = entry.allowed.filter(person => person.bot === true).length, people = entry.allowed.length - bots;
  return [entry.people === "anyone" ? "Anyone there" : people || !bots ? many(people, "person", "people") : null, bots && many(bots, "bot")].filter(Boolean).join(", ");
}
export function rightsLine(entry) {
  const workers = workersOf(entry).length;
  return [modeOf(entry).label, whoLine(entry), modeOf(entry).value === "work" && `${workers} can ask for changes`].filter(Boolean).join(" · ");
}
/* The pinned rules of one channel: [what is so, what to do about it]. open: the text shows without a click, because it waits for a yes. */
export function rulesWords(pin, { people }) {
  const who = named(pin.author) || "Somebody", bot = people === "anyone"; // then only a bot is refused
  return { none: ["Nothing is pinned here.", "Pin a message there, and your lead can follow it."],
    new: [`${who} pinned rules.`, "Your lead follows them only once you accept them. They give nobody new rights."],
    changed: [`${who} changed the pinned rules.`, "Your lead follows the text from before until you accept this one."],
    accepted: [`Follows the rules pinned by ${who}.`, ""],
    refused: [`Your lead does not follow the rules pinned by ${who}.`, "You are asked again if their text changes."],
    gone: ["These rules are no longer pinned.", "Your lead still follows the text you accepted."],
    other: bot ? [`The rules pinned by ${who} are not followed: ${who} is a bot.`, "A person has to pin them."]
      : [`The rules pinned by ${who} are not followed: ${who} is not in your list.`, `Add ${who} under People, or ask somebody of the list to pin them.`],
    unreadable: ["The bot cannot read what is pinned here.", "Give it Read Message History in this channel, then check again."] }[pin.state] ?? null;
}
/* How to try a connection that is ready, by what it reads. null while something is missing: the page says that above. */
export function tryWords(entry) {
  const [room] = entry.channels, bot = named(entry.bot?.name).replace(/^@/, "");
  if (!room || !entry.enabled || !["ready", "rules_wait"].includes(nextOf(entry)?.step)) return null;
  const where = channelName(entry.provider, room.name ?? room.id);
  if (entry.shared.includes(room.id)) return `To try it, write a request in ${where}. The first free team takes it.`;
  return entry.listen === "all" ? `To try it, write a question in ${where}.` : bot ? `To try it, write @${bot} and a question in ${where}.` : `To try it, mention the bot and ask a question in ${where}.`;
}
// What Anyone there exposes, by whether replies leave by themselves.
export const anyoneWords = entry => `Every member can use your plan and try to trick your lead.${mayPost(entry) ? " Its replies leave without you." : ""}`;
// Why no reply leaves this connection, or null. The mode is the user's: a reply that waits stays there.
export const heldWords = (entry, images = 0) => entry?.rights.reply === "off" ? `${named(entry.name) || entry.id} is in Read only. Choose You check to send this reply.`
  : images && entry?.rights.files === "off" ? `Images are off for ${named(entry.name) || entry.id}. Choose I check each, under More, to send this reply.` : null;
// ── Images and quiet time, on Discord only ──
export const IMAGES = [{ value: "off", label: "Off" }, { value: "check", label: "I check each" }, { value: "on", label: "By itself" }];
export const imagesWords = ({ rights: { files, reply } }) => (files === "off" ? "Your lead cannot send one." : files === "check" ? "You see each image before it leaves, also when replies leave by themselves."
  : reply === "on" ? "Images leave with a reply, and nobody looks at them first." : "Images follow the replies: here, you still send each one.") + " Director cannot read what a picture shows.";
// A value that was set in another way is one more choice.
export const quietChoices = now => [...new Set([0, 15, 30, 60, now])].sort((a, b) => a - b).map(seconds => ({ value: seconds, label: `${seconds} s` }));
// What code did in the last 24 hours without waking the lead, or null.
export function aloneWords({ alone }) {
  const answered = count(alone?.answered), joined = count(alone?.joined), notices = count(alone?.notices);
  return answered || joined || notices ? `In the last 24 hours, without waking your lead: ${[answered && `${answered} help or status`, notices && many(notices, "notice"), joined && `${many(joined, "message")} read with an earlier one`].filter(Boolean).join(", ")}.` : null;
}
// What the last check said, with Attach Files apart: { rooms: the channels where the bot lacks it, others: the other sentences }.
export function attachOf(problems) {
  const rooms = [], others = [];
  for (const said of problems) {
    const [, room, lacks] = /^(#.+): the bot lacks ([^.]+)\./.exec(said) ?? [], rest = lacks?.split(", ").filter(name => name !== "Attach Files");
    if (!lacks?.split(", ").includes("Attach Files")) { others.push(said); continue; }
    rooms.push(named(room));
    if (rest.length) others.push(`${room}: the bot lacks ${rest.join(", ")}.`);
  }
  return { rooms, others };
}
// What a shared channel means, under its row.
export const sharedWords = entry => entry.rights.reply === "off" ? "In Read only, your team takes no request here."
  : `Each request goes to one team only. Not for a discussion.${entry.rights.reply === "ask" ? " Your bot opens a thread to take a request, before you check the reply." : ""}`;
export const rulesWait = pin => ["new", "changed"].includes(pin.state);
