/*
 * A2A before it is drawn: the messages of people outside, the drafts of the lead and the connections, from the private file that
 * director-a2a writes, then the command and its words. What comes from outside is only ever a string here. See CONTRACT.md, "A2A".
 */
import { createHash } from "crypto";
import { appHome, exec, readTextFile } from "herdr";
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
const list = value => (Array.isArray(value) ? value : []).filter(item => item && typeof item === "object");
const cut = (words, most) => [...words].length > most ? [...words].slice(0, most - 1).join("").trimEnd() + "…" : words;
export const named = (value, most = 40) => cut(oneLine(value), most);
// Only an https address opens, on a click.
export const safeUrl = url => typeof url === "string" && url.length < 2000 && /^https:\/\/[\w.-]+(:\d+)?\/[!-~]*$/.test(url) ? url : null;
export const channelName = (provider, name) => { const said = named(name) || "a channel"; return provider === "telegram" || said.startsWith("#") ? said : "#" + said; };

// ── The field of a ticket ──
const STATES = ["new", "draft", "sent", "closed"];
// null without one that can be read.
export function a2aOf(ticket) {
  const saved = ticket?.a2a, at = service(saved?.provider);
  if (!at || !STATES.includes(saved.state)) return null;
  return { provider: at.id, label: at.label, connection: String(saved.connection ?? ""), channel: channelName(at.id, saved.channel), author: named(saved.author) || "Someone",
    url: safeUrl(saved.url), work: saved.may === "work", state: saved.state };
}
// Open tickets whose reply waits for the user, for the dot of the bar.
export const draftsOf = tickets => (tickets ?? []).filter(ticket => !["done", "canceled"].includes(ticket.status) && a2aOf(ticket)?.state === "draft").length;

// ── The private file ──
const files = new Map(); // by project: { source, sig, data }
export const a2aPath = root => `${appHome()}/data/director/a2a/${createHash("sha256").update(root).digest("hex")}.json`;
/* { connections, items: Map of ticket → item, revision }, or null when A2A was never used here. The same object as long as nothing that
 * shows has changed: the place of the last look moves every few seconds. */
export async function readA2a(root) {
  const last = files.get(root);
  let source;
  try { source = await readTextFile(a2aPath(root)); } catch { return last?.data ?? null; }
  if (last && last.source === source) return last.data;
  let file = null;
  try { file = source == null ? null : JSON.parse(source); } catch { return last?.data ?? null; } // half written: next time
  const sig = JSON.stringify(file && [file.connections, file.items, file.counts]);
  if (last?.sig === sig) {
    last.source = source;
    if (last.data) last.data.revision = file.revision;
    return last.data;
  }
  const items = Object.entries(file?.items && typeof file.items === "object" ? file.items : {}).filter(([id, item]) => /^T-\d+$/.test(id) && item && typeof item === "object");
  const data = file && { connections: list(file.connections), items: new Map(items.map(([id, item]) => [id, itemOf(item)])), revision: file.revision };
  files.set(root, { source, sig, data });
  return data;
}
function itemOf(item) {
  const provider = service(item.provider)?.id ?? null, draft = item.draft && typeof item.draft.text === "string" ? { text: plain(item.draft.text), at: item.draft.at, revision: item.revision } : null;
  return { provider, connection: item.connection, channel: channelName(provider, item.channel?.name ?? item.channel), work: item.may === "work", state: item.state, draft,
    messages: list(item.messages).map(m => ({ id: m.id, name: named(m.author?.name) || "Someone", bot: m.author?.bot === true, text: plain(m.text), at: m.at, url: safeUrl(m.url),
      files: (Array.isArray(m.files) ? m.files : []).map(file => named(file?.name ?? file, 80)).filter(Boolean) })),
    sent: list(item.sent).map(m => ({ id: m.id, text: plain(m.text), at: m.at })) };
}
const time = at => Date.parse(at) || 0;
export const lastMessage = item => item.messages.at(-1) ?? null;
// Both sides of a conversation, oldest first.
export const talkOf = item => [...item.messages, ...item.sent.map(m => ({ ...m, own: true }))].map((m, i) => [m, i]).sort(([a, i], [b, j]) => time(a.at) - time(b.at) || i - j).map(([m]) => m);
// What a page lists: the replies that wait for the user, then what the lead has to answer. Newest first.
export function waitingItems(data) {
  const all = [...data?.items ?? []].map(([id, item]) => ({ id, item })).sort((a, b) => time(lastMessage(b.item)?.at) - time(lastMessage(a.item)?.at));
  return { drafts: all.filter(({ item }) => item.draft && item.state === "draft"), fresh: all.filter(({ item }) => item.state === "new") };
}
export const partsOf = (provider, text) => Math.ceil([...text].length / (service(provider)?.part ?? 2000));

// ── The command ──
export const a2aMessage = e => String(e?.message ?? e).slice(0, 300);
export async function a2aCommand(root, args, { timeout = 30000, secrets, text, gone } = {}) {
  const run = async args => {
    const r = await exec("env", [`HERDR_APP_HOME=${appHome()}`, "python3", `${appHome()}/mods/director/bin/director-a2a`, "--root", root, ...args, "--json"], { timeout });
    if (r?.code === 0) return JSON.parse(r.stdout || "{}");
    // argparse prints its usage first and Python its traceback: the last line says what went wrong.
    const error = new Error((r?.stderr || "").trim().split("\n").at(-1).replace(/^director-a2a(?: \w+)?: (?:error: )?/, "") || `director-a2a stopped with code ${r?.code}.`);
    error.code = r?.code;
    throw error;
  };
  // A token or a message never shows in the list of processes.
  if (secrets) return passPrivately(JSON.stringify(secrets), file => run([...args, "--secrets-file", file]), gone);
  if (text != null) return passPrivately(text, file => run([...args, "--file", file]), gone);
  return run(args);
}
// Sends the reply that the user has read, or their own words. Each conversation has its number: one that moved is another draft to read.
export async function sendDraft(root, id, { draft, text, gone }) {
  try { return await a2aCommand(root, ["send", id, `--if-revision=${draft.revision}`], { text, gone, timeout: 60000 }); }
  catch (e) {
    const now = e.code === CHANGED ? (await readA2a(root))?.items.get(id) : null;
    if (!now || now.draft?.revision === draft.revision) throw e;
    throw new Error(now.draft ? "Your lead changed this conversation meanwhile. Read the reply again before you send it." : "This reply is no longer a draft.");
  }
}

// ── Words ──
const many = (count, word, words = word + "s") => `${count} ${count === 1 ? word : words}`;
const names = people => people.length > 3 ? `${people.slice(0, 2).join(", ")} and ${people.length - 2} others` : people.join(", ").replace(/, ([^,]*)$/, " and $1");
export const DEFAULTS = { listen: "mentions", people: "listed", rights: { react: true, reply: "ask", post: false, work: [] }, limits: { tickets_hour: 10, replies_hour: 20 }, every: 10 };
// A connection with every value it can miss, on the safe side.
export function whole(entry) {
  const rights = entry.rights || {}, limits = entry.limits || {};
  return { ...entry, channels: list(entry.channels), allowed: list(entry.allowed), listen: entry.listen === "all" ? "all" : "mentions", people: entry.people === "anyone" ? "anyone" : "listed",
    rights: { react: rights.react !== false, reply: ["off", "on"].includes(rights.reply) ? rights.reply : "ask", post: rights.post === true, work: Array.isArray(rights.work) ? rights.work : [] },
    limits: { ...DEFAULTS.limits, ...limits }, every: entry.every ?? DEFAULTS.every };
}
// What stands between a connection and its first message, in the order of the page. null when it can work.
export function missingOf(entry) {
  if (entry.token === "missing") return `Needs its token, ${entry.token_env}`;
  if (!entry.channels.length) return "Choose a channel to start";
  if (entry.people === "listed" && !entry.allowed.length) return "Choose who may write to your lead";
  return null;
}
// Everything it may do, one sentence each: [allowed, words].
export function rightsOf(entry) {
  const { rights, allowed } = entry, workers = allowed.filter(person => rights.work.includes(person.id)).map(person => named(person.name) || person.id);
  const where = entry.channels.length ? names(entry.channels.map(channel => channelName(entry.provider, channel.name ?? channel.id))) : "the channels you choose";
  const who = entry.people === "anyone" ? "anyone there" : allowed.length ? names(allowed.map(person => named(person.name) || person.id)) : "nobody yet";
  return [
    [true, `Reads ${where}. ${entry.listen === "all" ? "Every message" : "Only a message that mentions the bot"} becomes a ticket for your lead, from ${who}.`],
    [rights.reply !== "off", { off: "Your lead does not reply there.", ask: "Your lead writes a reply. It goes out when you press Send.", on: "Your lead replies there without asking you." }[rights.reply]],
    [rights.post, rights.post ? "Your lead can start a message in these channels." : "Your lead cannot start a message. It only answers."],
    [workers.length > 0, workers.length ? `${names(workers)} can ask for changes to the project. The others only get answers.` : "Nobody can ask for changes to the project. Your lead only answers."],
    [rights.react, rights.react ? "The bot marks a message it took, and again when the ticket is done." : "The bot does not mark the messages it took."],
  ];
}
// The same in one line, for the list.
export function rightsLine(entry) {
  const workers = entry.allowed.filter(person => entry.rights.work.includes(person.id)).length;
  return [entry.people === "anyone" ? "Anyone in the channel" : many(entry.allowed.length, "person", "people"), { off: "No replies", ask: "You send each reply", on: "Replies alone" }[entry.rights.reply],
    entry.rights.post && "Starts messages", workers ? `${workers} can ask for changes` : "Answers only"].filter(Boolean).join(" · ");
}
export const hourWords = count => many(count, "ticket");
