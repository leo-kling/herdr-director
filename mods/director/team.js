/*
 * The Team page: the project's named teammates (who does the work). Settings → Dev team and Agents keep the rules, this
 * page only reads them. Every change goes through director-team, which owns the private file. See CONTRACT.md, "Team".
 * Keep one TeamPart per bar. Call poll(cx) every 500 ms while the page shows (it reads the files every 2 s and
 * runs the command only when one changed), render(t, cx, { work, rules }) and close().
 * Cards, headers and tickets only need a name and a picture: they call readTeam(root) with their own poll, then teammate().
 */
import { div } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import { createHash } from "crypto";
import { appHome, exec, pickFiles, readTextFile, settings } from "herdr";
import { buttonSize, cachedPython, radius, size, toolError } from "./director.js";
import { avatar, avatarColor, avatarColors, avatarFile, avatarIds, button, cell, checkMark, createInput, crumbs, createList, emptyState, engineIcon, followTab, iconButton, initControls, input, keyText, line, menu, openMenu, popover, pressable, releaseControls, removeInput, row, rowText, rowTitle, showToast, statusIcon, statusName, smallButton, spaced, syncControls, text, textarea, toggle, uiIcon } from "./components.js";
import { untouched } from "./controls.js";
import { pageFrame, viewHeader } from "./shell.js";

const POLL_MS = 2000, RETRY_MS = 10000;
const LIMITS = { name: 24, role: 40, focus: 300, instructions: 4000 };
const MAX_MEMBERS = 24, MAX_AGENTS = 6;
const NARROW = 720, PAGE = 960, ROW = 52;
const RUNS = 184, DOES = 232; // the columns: the agents they run on, what they do now
const LEAD = "@lead"; // the row of the lead, among the ids of the teammates
// An older director-dev has no "supports": only the agents it runs fully take a model and an effort.
const supports = (engine, what) => engine?.supports ? engine.supports[what] === true : engine?.support === "full";
const message = e => String(e?.message ?? e).slice(0, 240);
const length = text => [...text].length;

// Short enough to read at a glance: focus tells the lead what to hand over, instructions tell the teammate how to work.
const ROLES = [
  ["Frontend", "Screens, components, forms and accessibility.",
    "Reuse the project's components before adding one. Check each screen at a narrow and a wide width, with the keyboard, in light and dark. Put the path of a screenshot in your report."],
  ["Backend", "APIs, data models, jobs and integrations.",
    "Validate input at the edges and keep errors explicit. Make data changes safe to run twice. Cover the main path and the failures with tests."],
  ["Full-stack", "Features that go from the data to the screen.",
    "Start with the smallest version that works end to end, then refine it. Keep the server and the client in step, and test both sides."],
  ["Designer", "Layout, wording, visual polish and usability.",
    "Look at the result in a real window before you say it is done. Remove before you add. Keep labels short and plain, and say what you changed and why."],
  ["Tester", "Reproducing bugs, test plans and missing tests.",
    "Reproduce the problem first and write a test that fails. Try empty, long and unexpected values. Report what you could not check."],
  ["Reviewer", "Reading changes for bugs, risks and needless complexity.",
    "Read the whole change and the code around it. Report only real problems, with the file, the line and what goes wrong. Do not rewrite code unless asked."],
  ["Writer", "Documentation, guides, release notes and interface text.",
    "Write for someone who sees this for the first time. Use short sentences and real examples. Run every command you document."],
  ["Researcher", "Exploring options, reading docs and comparing solutions.",
    "Change no code unless the brief asks for it. Give a recommendation first, then the evidence with its sources. Say what is certain, likely or unknown."],
  ["DevOps", "Builds, CI, deployments and tooling.",
    "Prefer small, reversible changes. Never print or store secrets. Say how to check the change and how to undo it."],
  ["Security", "Permissions, secrets, input handling and dependencies.",
    "Think like an attacker, then explain like a colleague. Rank findings by real impact, show how each one happens and propose the smallest fix."],
].map(([role, focus, instructions]) => ({ role, focus, instructions }));
// Who takes the tickets, for the whole project: [value, name, what happens].
const ASSIGN = [
  ["team", "Team only", "Every new dev is one of your teammates. Nobody else is started."],
  ["both", "Team and lead", "The lead gives a ticket to a teammate who fits, else to a dev without a name."],
  ["lead", "Lead decides", "The lead picks the agents itself. Your teammates get no new ticket."],
];
const preset = role => ROLES.find(item => item.role === role);

// Made in one click on an empty page.
const ready = (name, role, id, color) => ({ name, ...preset(role), avatar: { kind: "preset", id, color: avatarColors.find(c => c[0] === color)[1] } });
const READY_TEAMS = [
  { id: "product", title: "Product trio", hint: "Design, build and ship features.",
    members: [ready("Mia", "Designer", "fox", "Coral"), ready("Sam", "Frontend", "cat", "Blue"), ready("Noa", "Backend", "bear", "Green")] },
  { id: "quality", title: "Quality squad", hint: "Find what breaks before your users do.",
    members: [ready("Ada", "Tester", "owl", "Violet"), ready("Kit", "Reviewer", "penguin", "Teal"), ready("Rio", "Security", "robot", "Slate")] },
  { id: "solo", title: "Solo helper", hint: "One generalist for everything.",
    members: [ready("Zoe", "Full-stack", "rabbit", "Amber")] },
];

// ── The file, shared by every view of this process ──
const teams = new Map();
const dataDir = () => `${appHome()}/data/director`;
export const teamPath = root => `${dataDir()}/team/${createHash("sha256").update(root).digest("hex")}.json`;
const words = value => typeof value === "string" ? value : "";

function parseTeam(source) {
  const file = JSON.parse(source);
  if (!Array.isArray(file?.members)) throw new Error("invalid team");
  const known = file.members.filter(m => words(m?.id) && words(m.name));
  const gone = Array.isArray(file.retired) ? file.retired : Object.entries(file.retired || {}).map(([id, value]) =>
    ({ id, name: value?.name ?? value }));
  const byId = new Map(gone.filter(m => words(m?.id) && words(m.name)).map(m => [m.id, { id: m.id, name: m.name, retired: true }]));
  for (const m of known) byId.set(m.id, m);
  return { revision: file.revision, lead: file.lead || {}, members: known, byId };
}

// Herdr draws nothing for a picture that is gone: mark it, so its circle shows the initials.
const markLost = people => Promise.all(people.map(async who => {
  const file = avatarFile(who?.avatar);
  // null means absent. A picture is not text, so reading one that exists fails.
  if (file && await readTextFile(`${appHome()}/${file}`).catch(() => "") === null) who.avatar.lost = true;
}));

// Resolves with the team now in place, or null. A caller redraws when it differs from the one it drew.
export async function readTeam(root) {
  const last = teams.get(root);
  let source;
  try { source = await readTextFile(teamPath(root)); } catch { return last?.team ?? null; }
  if (last && last.source === source) return last.team;
  let team = null;
  try { team = source == null ? null : parseTeam(source); } catch { return last?.team ?? null; } // half written: next poll
  if (team) await markLost([team.lead, ...team.members]);
  teams.set(root, { source, team });
  return team;
}
export const teamOf = root => teams.get(root)?.team ?? null;
// Who a ticket or a terminal names. An id that came with a clone has no teammate here: show it as it is.
export const teammate = (root, id) => typeof id === "string" && id ? teamOf(root)?.byId.get(id) ?? { id, name: id, unknown: true } : null;

async function teamCommand(root, args, run = exec) {
  const r = await cachedPython(run, appHome(), "director-team", ["--root", root, ...args], { timeout: 15000 }, [`HERDR_APP_HOME=${appHome()}`]);
  if (r?.code === 0) return r.stdout;
  throw toolError("director-team", r);
}

// ── A teammate as the form edits it: every field is a string or a boolean ──
const DRAFTS = "data/director/team-drafts";
// A form that was closed with its page, by project and teammate: its changes come back when it opens again.
const left = new Map();
export const leftMembers = () => [...left.keys()].map(key => [key, "changed"]);
const imageDir = () => `${dataDir()}/team/images/`;
function avatarArg(pic) {
  if (pic?.kind === "preset") return `preset:${pic.id}:${pic.color}`;
  if (pic?.kind === "image") return "image:" + (pic.path || imageDir() + pic.file);
  return "none";
}
// The list is saved whole, so the form compares it as one text.
const agentsJson = agents => JSON.stringify((Array.isArray(agents) ? agents : []).filter(a => words(a?.engine))
  .map(a => ({ engine: a.engine, model: words(a.model), effort: words(a.effort) })));
const memberFields = m => ({ name: words(m?.name), role: words(m?.role), focus: words(m?.focus), instructions: words(m?.instructions),
  avatar: avatarArg(m?.avatar), agents: agentsJson(m?.agents), active: m?.active !== false, reusable: m?.reusable === true });
const FIELD_LABEL = { name: "name", role: "role", focus: "what to give them", instructions: "how they work", avatar: "picture",
  agents: "agents", active: "gets work", reusable: "tickets at once" };

function memberArgs(fields, base) {
  const args = [];
  for (const [key, value] of Object.entries(fields)) {
    if (base ? value === base[key] : key === "name" || ["", "none", "[]", key === "active"].includes(value)) continue;
    if (typeof value === "boolean") args.push(...(base ? ["--" + key, value ? "yes" : "no"] : [key === "active" ? "--inactive" : "--" + key]));
    else args.push(`--${key}=${value}`);
  }
  return args;
}
function memberError({ name, role, focus, instructions }, others = []) {
  const n = name.trim();
  if (!n) return ["name", "Give your teammate a name."];
  if (length(n) > LIMITS.name) return ["name", `Keep the name to ${LIMITS.name} characters or fewer.`];
  if (others.some(m => m.name.toLowerCase() === n.toLowerCase())) return ["name", `${n} is already on this team. Choose another name.`];
  if (!role.trim()) return ["role", "Choose a role, or write your own."];
  if (length(role.trim()) > LIMITS.role) return ["role", `Keep the role to ${LIMITS.role} characters or fewer.`];
  if (length(focus) > LIMITS.focus) return ["focus", `Keep “What to give them” to ${LIMITS.focus} characters or fewer.`];
  if (length(instructions) > LIMITS.instructions) return ["instructions", `Keep “How they work” to ${LIMITS.instructions} characters or fewer.`];
  return null;
}
function freeName(name, members) {
  const used = new Set(members.map(m => m.name.toLowerCase()));
  for (let n = 2; ; n++) {
    const next = [...name].slice(0, LIMITS.name - String(n).length - 1).join("").trimEnd() + " " + n;
    if (!used.has(next.toLowerCase())) return next;
  }
}

// What a teammate is doing now, from one of their live terminals and its ticket.
export function doing(member, work) {
  const on = work && (work.ticket || work.slug);
  if (work?.state === "working") return { state: "working", label: on ? `Working on ${on}` : "Working" };
  if (work?.state === "blocked") return { state: "blocked", label: on ? `Needs lead · ${on}` : "Needs lead" };
  if (["error", "quota", "disconnected", "starting"].includes(work?.state))
    return { state: work.state === "starting" ? "idle" : "blocked", label: statusName(work.state) + (on ? ` · ${on}` : "") };
  const [state, label] = member.active === false ? ["off", "Off"] : ["idle", "Idle"];
  return { state, label: on ? `${label} · ${on}` : label }; // a dev at rest still holds its ticket
}

// With several devs, each line says which one it is.
const devLine = (member, dev, devs) => (devs.length > 1 && dev.number ? `Dev #${dev.number} · ` : "") + doing(member, dev).label;

// The system picker and a drop can hand over anything. Say what is wrong before the person saves, and cut a photo to
// a square: GPUI cannot crop one into a circle. Without a tool for that, the whole picture shows. The copy sits in
// Director's private data, the only place image() reads. director-team takes its own on save, so old ones go here.
const PREPARE_IMAGE = `import json, os, shutil, struct, subprocess, sys, tempfile, time
def done(**out): print(json.dumps(out)); sys.exit()
path, folder = sys.argv[1:]
try:
    size = os.path.getsize(path)
    with open(path, "rb") as f: head = f.read(16)
except OSError: done(error="Director cannot read this file.")
if not (head.startswith(b"\\x89PNG\\r\\n\\x1a\\n") or head.startswith(b"\\xff\\xd8\\xff") or (head[:4] == b"RIFF" and head[8:12] == b"WEBP")):
    done(error="Choose a PNG, JPEG or WebP picture.")
if size > 5 * 1024 * 1024: done(error="This picture is %.1f MB. The limit is 5 MB." % (size / 1e6))
os.makedirs(folder, mode=0o700, exist_ok=True)
for name in os.listdir(folder):
    old = os.path.join(folder, name)
    if time.time() - os.path.getmtime(old) > 3600: os.unlink(old)
def new(suffix):
    fd, out = tempfile.mkstemp(suffix=suffix, dir=folder)
    os.close(fd)
    return out
out = new(".png")
def run(*args): return subprocess.run(args, capture_output=True, text=True, timeout=8, check=True).stdout
try:
    if shutil.which("sips"):
        info = run("sips", "-g", "pixelWidth", "-g", "pixelHeight", path).split()
        side = min(int(info[info.index(key) + 1]) for key in ("pixelWidth:", "pixelHeight:"))
        run("sips", "-s", "format", "png", "-c", str(side), str(side), path, "--out", out)
        if side > 512: run("sips", "-z", "512", "512", out)
    elif shutil.which("magick"):
        run("magick", path, "-auto-orient", "-resize", "512x512^", "-gravity", "center", "-extent", "512x512", out)
    with open(out, "rb") as f: width, height = struct.unpack(">II", f.read(24)[16:])
    if width == height > 0: done(path=out)
except (OSError, ValueError, struct.error, subprocess.SubprocessError): pass
os.unlink(out)
out = new(".png" if head[:4] == b"\\x89PNG" else ".webp" if head[:4] == b"RIFF" else ".jpg")
shutil.copyfile(path, out)
done(path=out)`;

export class TeamPart {
  // owner: the Herdr view this page is drawn in. root: the main checkout. openTicket(id, cx): optional.
  constructor(root, owner, { openTicket } = {}) {
    Object.assign(this, { root, owner, openTicket, team: null, error: null, form: null, saving: false, searching: false });
  }

  init(cx) {
    this.scroll = ScrollHandle.new();
    this.importScroll = ScrollHandle.new();
    initControls(this, cx, [], true);
    this.list = createList(this, "team-list");
  }
  close() {
    for (const [key] of this.texts) left.set(key, { ...this.form, draft: this.draft });
    this.closeForm();
    if (!this.directorFocus) return;
    releaseControls(this);
    this.scroll.release();
    this.importScroll.release();
    this.directorFocus = this.scroll = this.importScroll = this.list = null;
  }
  // A project switch waits for this, as it waits for an open ticket.
  get busy() { return Boolean(this.saving || (this.form && this.dirty)); }
  get texts() {
    if (!this.form) return [];
    const { draft } = this, { base, blank } = this.form, trim = value => typeof value === "string" ? value.trim() : value;
    const changed = Object.keys(base).some(key => trim(draft[key]) !== trim((blank || base)[key]));
    return changed ? [[this.formKey(this.form), "changed"]] : [];
  }
  formKey({ lead, name }) { return this.root + "\n" + (lead ? "The lead" : name || "new"); }

  // The router of the tab asks for these.
  pageKeys() {
    if (this.form) return { escape: cx => this.escape(cx), "mod-enter": cx => this.submit(cx) };
    if (this.importing) return { escape: cx => { if (!this.saving) this.leave(cx); }, "mod-enter": cx => { if (this.importing.picked?.size) this.importPicked(cx); } };
    return { "/": cx => this.members.length ? this.search(cx) : false, escape: cx => this.searching ? this.endSearch(cx) : false };
  }
  pageList() { return this.form || this.importing ? null : this.list; }
  pageCommands() {
    if (!this.team || this.form || this.importing || this.members.length >= MAX_MEMBERS) return [];
    return [{ id: "team-new", label: "New teammate", icon: "plus", section: "Team", keywords: "add person", run: cx => this.startForm({}, cx) },
      ...this.others?.length ? [{ id: "team-copy", label: "Import teammates", icon: "team", section: "Team", keywords: "copy project", run: cx => this.startImport(cx) }] : []];
  }

  poll(cx) {
    if (!this.directorFocus) this.init(cx);
    const now = Date.now();
    if (this.reading || this.saving || (this.lastAt != null && now - this.lastAt < POLL_MS)) return;
    this.lastAt = now;
    this.reading = true;
    cx.spawn(async cx => {
      try {
        // allowed and problem also depend on Settings and on the installed agents.
        const files = await Promise.all([teamPath(this.root), ...["state.json", "config.json", "agents.json", "acp/agents.json"].map(name => `${dataDir()}/${name}`)]
          .map(path => readTextFile(path).catch(() => undefined)));
        const seen = JSON.stringify(files);
        if (seen !== this.seen || now >= this.retryAt) await this.load(cx, seen);
      } finally { this.reading = false; }
      if (!this.others) await this.loadOthers(cx);
    });
  }
  async load(cx, seen = null) {
    const writes = this.writes;
    try {
      const file = JSON.parse(await teamCommand(this.root, ["list", "--json"]));
      if (!Array.isArray(file?.members)) throw new Error("The team file is not readable.");
      await markLost([file.lead, ...file.members]);
      if (writes !== this.writes) return; // a save started while this read was in flight
      this.team = file;
      this.retryAt = Infinity;
      this.error = null;
      this.seen = seen;
      if (this.form) this.mergeForm(file);
      await readTeam(this.root);
    } catch (e) {
      this.error = message(e);
      this.seen = seen;
      this.retryAt = Date.now() + RETRY_MS;
    }
    cx.notify();
  }
  async loadOthers(cx) {
    this.others = [];
    try {
      const found = JSON.parse(await teamCommand(this.root, ["teams", "--json"]));
      this.others = (Array.isArray(found) ? found : found?.teams || []).filter(team => words(team?.root) && team.root !== this.root && team.members > 0);
    } catch {} // an offer, never an error
    if (this.others.length) cx.notify();
  }

  // Everything that writes. Nothing else is read or drawn as saved until the command has answered.
  write(cx, action) {
    if (this.saving) return;
    this.saving = true;
    this.writes = (this.writes || 0) + 1;
    this.failed = null;
    cx.notify();
    cx.spawn(async cx => {
      try { await action(cx); } catch (e) { this.failed = message(e); }
      this.saving = false;
      await this.load(cx);
      cx.notify();
    });
  }

  // ── Form ──
  get members() { return this.team?.members || []; }
  member(id) { return this.members.find(m => m.id === id); }
  get draft() {
    const f = this.form;
    return { ...Object.fromEntries(["name", "role", "focus", "instructions"].map(key => [key, f.input[key]?.value() ?? f.base[key]])),
      avatar: avatarArg(f.avatar), agents: agentsJson(f.agents), active: f.active, reusable: f.reusable };
  }
  get dirty() {
    const draft = this.draft, { base, blank } = this.form;
    return Object.keys(base).some(key => draft[key] !== (blank || base)[key]);
  }
  // Never drop typed text for another click.
  held(cx) {
    if (!this.form || !this.dirty) return false;
    this.form.hold = `Save or cancel your changes${this.form.name ? " to " + this.form.name : ""} first.`;
    cx.notify();
    return true;
  }
  // { member } edits, { copy } starts from a teammate's values, { lead: true } edits the lead's name and picture.
  startForm({ member, copy, lead } = {}, cx) {
    if (this.saving || this.held(cx)) return;
    this.closeForm();
    this.importing = null;
    const source = lead ? this.team.lead : member || copy, base = memberFields(source);
    if (copy) base.name = freeName(copy.name, this.members);
    const form = this.form = { lead: Boolean(lead), id: member?.id ?? null, name: member?.name, base, avatar: source?.avatar ?? null,
      // A copy is worth saving as it is, and nothing typed is lost by closing it.
      blank: member || lead ? null : { ...base }, agents: JSON.parse(base.agents),
      active: base.active, reusable: base.reusable, conflicts: new Set(), scroll: ScrollHandle.new(), sideScroll: ScrollHandle.new(), input: {} };
    const make = (key, options) => {
      form.input[key] = createInput(this, "team-" + key, { value: base[key], ...options, onChange: () => { form.error = form.hold = null; } });
    };
    const submit = (_, cx) => this.submit(cx);
    make("name", { placeholder: lead ? "Tech lead" : "Name", onSubmit: submit });
    if (!lead) {
      make("role", { placeholder: "Role, such as Frontend", onSubmit: submit });
      make("focus", { placeholder: "Screens, components, forms…", rows: [2, 8] });
      make("instructions", { placeholder: "Habits, checks, what to avoid", rows: [6, 24] });
    }
    this.bringBack(copy);
    // A page that is only read leaves the keyboard to its keys.
    if (member || (lead && base.name)) this.owner.keys?.focus();
    else form.input.name.focus();
    cx.notify();
  }
  // What a closed page left. The fields that changed in the file since are named, as in an open form.
  bringBack(copy) {
    const { form } = this, key = this.formKey(form), was = copy ? null : left.get(key);
    if (!was) return;
    left.delete(key);
    for (const field of ["base", "blank", "avatar", "agents", "active", "reusable"]) form[field] = was[field];
    for (const [field, input] of Object.entries(form.input)) input.set_value(was.draft[field]);
    this.mergeForm(this.team);
    form.hold = "These are the changes you did not save. Save or cancel them.";
  }
  closeForm() {
    const form = this.form;
    if (!form) return;
    for (const [key, field] of Object.entries(form.input)) { field.blur(); removeInput(this, "team-" + key); }
    form.scroll.release();
    form.sideScroll.release();
    this.form = null;
  }
  leave(cx) {
    this.closeForm();
    this.importing = this.failed = null;
    this.owner.keys?.focus(); // the list remembers its row
    cx.notify();
  }
  escape(cx) {
    if (this.saving) return;
    if (this.form && this.dirty) {
      const state = JSON.stringify(this.draft);
      if (state !== this.form.discard) { this.form.discard = state; cx.notify(); return; }
    }
    this.leave(cx);
  }
  // The file changed while the form is open: follow the fields left alone, keep the draft of the others and say so.
  mergeForm(file) {
    const form = this.form, now = form.lead ? file.lead : file.members.find(m => m.id === form.id);
    if (!form.lead && form.id && !now) {
      form.id = null;
      form.blank = null;
      form.error = ["name", `${form.name} was removed meanwhile. Save to add them again.`];
      return;
    }
    if (!now && !form.lead) return;
    const next = memberFields(now), draft = this.draft;
    for (const [key, value] of Object.entries(next)) {
      if (value === form.base[key]) continue;
      if (draft[key] === form.base[key]) {
        if (form.input[key]) form.input[key].set_value(value);
        else if (key === "avatar") form.avatar = now?.avatar ?? null;
        else if (typeof value === "boolean") form[key] = value;
        else form.agents = JSON.parse(value);
      } else if (draft[key] !== value) form.conflicts.add(key);
      form.base[key] = value;
    }
  }
  choosePreset(item, cx) {
    const { input } = this.form;
    input.role.set_value(item.role);
    for (const key of ["focus", "instructions"]) {
      const value = input[key].value().trim();
      if (!value || ROLES.some(role => role[key] === value)) input[key].set_value(item[key]);
    }
    cx.notify();
  }
  useImage(paths, cx) {
    const form = this.form;
    if (!form || !paths?.length) return;
    if (paths.length > 1) { form.pictureError = "Drop one picture at a time."; cx.notify(); return; }
    cx.spawn(async cx => {
      let error, path;
      try { ({ error, path } = JSON.parse((await exec("python3", ["-I", "-c", PREPARE_IMAGE, paths[0], `${appHome()}/${DRAFTS}`],
        { timeout: 20000 })).stdout)); }
      catch { error = "Director cannot read this file."; }
      if (this.form !== form) return;
      form.pictureError = error;
      if (path) form.avatar = { kind: "image", path, preview: `${DRAFTS}/${path.split("/").pop()}` };
      cx.notify();
    });
  }
  pickImage(cx) {
    const form = this.form;
    cx.spawn(async cx => {
      try { this.useImage(await pickFiles({ prompt: "Use picture" }), cx); }
      catch (e) { if (this.form === form) { form.pictureError = `Could not open the file picker: ${message(e)}`; cx.notify(); } }
    });
  }

  submit(cx) {
    const form = this.form;
    if (!form || this.saving) return;
    const error = form.lead ? length(this.draft.name.trim()) > LIMITS.name && ["name", `Keep the name to ${LIMITS.name} characters or fewer.`]
      : memberError(this.draft, this.members.filter(m => m.id !== form.id));
    if (error) {
      form.error = error;
      form.input[error[0]].focus();
      cx.notify();
      return;
    }
    const existing = form.lead || form.id;
    if (existing && !this.dirty) return this.leave(cx);
    form.conflicts.clear(); // the person has read the warning and pressed Save again
    this.write(cx, async cx => {
      // The revision covers the whole file. When another teammate changed, only the revision was old: send it again.
      for (let turn = 0; ; turn++) {
        const draft = this.draft, same = untouched(() => this.draft);
        for (const key of ["name", "role", "focus", "instructions"]) draft[key] = draft[key].trim();
        const target = form.lead ? ["lead"] : form.id ? ["set", form.id] : ["add"];
        const args = memberArgs(draft, form.lead || form.id ? form.base : null);
        const revision = this.team.revision, typed = JSON.stringify(this.draft), key = this.formKey(form);
        try {
          const saved = await teamCommand(this.root, [...target, ...args, "--json",
            ...(target[0] === "add" ? ["--", draft.name] : ["--if-revision", String(revision)])]);
          if (this.form !== form) { // the page closed meanwhile
            if (JSON.stringify(left.get(key)?.draft) === typed) left.delete(key);
            return;
          }
          if (same()) return this.leave(cx);
          // The next Save edits this teammate, even if we just added them.
          if (!existing) Object.assign(form, { id: JSON.parse(saved).id, name: draft.name, blank: null });
          form.base = draft;
          return;
        } catch (e) {
          if (e.code !== 4 || !existing || turn > 2) throw e;
          const file = JSON.parse(await teamCommand(this.root, ["list", "--json"]));
          if (file.revision === revision) throw e; // refused for another reason
          this.team = file;
          this.mergeForm(file);
          if (!form.id && !form.lead) return;
          if (form.conflicts.size) return; // the page now names what changed
        }
      }
    });
  }
  change(cx, args) {
    this.write(cx, () => teamCommand(this.root, [...args, "--json"]));
  }
  move(id, step, cx) {
    const at = this.members.findIndex(m => m.id === id), before = this.members[at + (step < 0 ? -1 : 2)];
    this.change(cx, ["move", id, ...(before ? ["--before", before.id] : ["--last"])]);
  }
  remove(cx) {
    const { id } = this.form;
    this.write(cx, async cx => {
      await teamCommand(this.root, ["rm", id, "--json"]);
      if (this.form?.id === id) this.leave(cx);
    });
  }
  createTeam(team, cx) {
    this.write(cx, async () => {
      let done = 0;
      try {
        for (const m of team.members) {
          await teamCommand(this.root, ["add", ...memberArgs(memberFields(m)), "--json", "--", m.name]);
          done++;
        }
      } catch (e) { throw done ? new Error(`Added ${done} of ${team.members.length} teammates. ${message(e)}`) : e; }
    });
  }

  // ── Import ──
  startImport(cx) {
    if (this.held(cx)) return;
    this.closeForm();
    this.importScroll.scroll_to_item(0);
    this.importing = {};
    cx.notify();
    if (this.others?.length === 1) this.openSource(this.others[0], cx);
  }
  openSource(source, cx) {
    const state = this.importing = { source, picked: new Set() };
    cx.notify();
    cx.spawn(async cx => {
      try {
        state.members = JSON.parse(await teamCommand(source.root, ["list", "--json"])).members;
        await markLost(state.members);
        for (const m of state.members) if (!this.taken(m)) state.picked.add(m.id);
      } catch (e) { state.error = message(e); }
      if (this.importing === state) cx.notify();
    });
  }
  taken(m) { return this.members.some(own => own.name.toLowerCase() === m.name.toLowerCase()); }
  importPicked(cx) {
    const { source, picked } = this.importing;
    this.write(cx, async cx => {
      const out = JSON.parse(await teamCommand(this.root, ["import", "--from", source.root, "--json", ...picked]) || "{}");
      this.importing = null;
      const skipped = Array.isArray(out?.skipped) ? out.skipped.map(m => m?.reason ? `${m.name} (${m.reason.replace(/\.$/, "")})` : m?.name ?? m) : [];
      if (skipped.length) showToast(this, cx, { text: `Not imported: ${skipped.join(", ")}.` });
    });
  }

  // ── Drawing ──
  // work(id): the live devs of a teammate. rules: what Settings says, see teamPageRules in main.js.
  render(t, cx, { work = () => [], rules = null } = {}) {
    const narrow = (this.width || 960) < NARROW;
    const parts = !this.team ? { header: viewHeader(t, this, {}), body: this.error
      ? emptyState(t, "Your team cannot be read", this.error, button(t, this, "team-retry", "Try again", (_, cx) => this.retry(cx)))
      : text(t, "Loading your team…", "control", t.muted).p(24) }
      : this.form ? this.editor(t, cx, rules, work, narrow) : this.importing ? this.importer(t) : this.page(t, work, rules, narrow);
    const root = pageFrame(t, this, parts).id("team-page").on_size_change(({ width }, cx) => {
      const logical = Math.round(width / (settings().zoom || 1));
      if (this.width !== logical) { this.width = logical; cx.notify(); }
    });
    syncControls(this, cx);
    return root;
  }
  retry(cx) {
    this.error = this.seen = this.lastAt = null;
    cx.notify();
    this.poll(cx);
  }
  // Every line of a page shares one centered column.
  column(width = PAGE) { return v_flex().flex_none().w_full().max_w(width).mx("auto"); }
  // Something to know before the list, or before saving.
  notice(t, id, words, color, more) {
    return line(8).id(id).w_full().min_h(36).px(12).py(4).role("alert").items_center()
      .child(text(t, words, "control", color).flex_1().min_w(0).whitespace_normal()).when(more, el => el.child(more));
  }
  settingsButton(t, id, label, section) {
    return smallButton(t, this, id, label, (_, cx) => { cx.stop_propagation(); this.owner.openSettings(section); }, "ghost");
  }

  // ── The list ──
  page(t, work, rules, narrow) {
    const full = this.members.length >= MAX_MEMBERS, some = this.members.length > 0, search = this.searching ? this.directorInputs.get("team-search").value().trim().toLowerCase() : "";
    const found = search ? this.members.filter(m => search.split(/\s+/).every(word => `${m.name} ${m.role} ${m.focus}`.toLowerCase().includes(word))) : this.members;
    const shown = search ? found : [null, ...found], notices = this.notices(t);
    this.list.set([shown.map(m => m ? m.id : LEAD)]);
    this.list.on = { open: (id, cx) => this.openRow(id, cx), move: id => this.scroll.scroll_to_item(notices.length + this.list.shown().indexOf(id)) };
    const header = viewHeader(t, this, { count: some ? `${this.members.length} teammate${this.members.length === 1 ? "" : "s"}` : null, left: [some && this.assignMenu(t, narrow)], right: [
      this.members.length > 3 && iconButton(t, this, "team-find", uiIcon(t, "search"), "Search (/)", (_, cx) => this.search(cx)),
      this.others?.length > 0 && button(t, this, "team-import", "Import", this.saving || full ? null : (_, cx) => this.startImport(cx), "ghost", null, { tip: "Copy teammates from another project" }),
      iconButton(t, this, "team-add", uiIcon(t, "plus"), full ? `A team has up to ${MAX_MEMBERS} teammates` : "New teammate", this.saving || full ? null : (_, cx) => this.startForm({}, cx))] });
    const filters = this.searching && line(8).w_full().child(input(t, this, "team-search", { label: "Search teammates", icon: "search", bare: true }))
      .child(iconButton(t, this, "team-search-close", uiIcon(t, "close", buttonSize.smallIcon), "Close (Esc)", (_, cx) => this.endSearch(cx), { small: true }));
    const body = v_flex().id("team-scroll").flex_1().w_full().min_h(0).track_scroll(this.scroll).overflow_y_scrollbar().px(narrow ? 0 : 4).py(8)
      .children(followTab(this.scroll, [...notices, ...shown.map(m => m ? this.memberRow(t, m, work(m.id), rules, narrow) : this.leadRow(t, rules, narrow)), ...(some ? [] : this.welcome(t, narrow)),
        some && search && !found.length && text(t, `No teammate matches “${search}”.`, "control", t.muted).px(12).py(8)].filter(Boolean).map(el => this.column().child(el))));
    return { header, filters, body };
  }
  notices(t) {
    const out = [], dismiss = (id, clear) => iconButton(t, this, id, uiIcon(t, "close", buttonSize.smallIcon), "Dismiss", (_, cx) => { clear(); cx.notify(); }, { small: true });
    if (this.failed) out.push(this.notice(t, "team-failed", this.failed, t.danger, dismiss("team-dismiss-error", () => { this.failed = null; })));
    if (this.error) out.push(this.notice(t, "team-read", `Showing the last team read. ${this.error}`, t.attention, dismiss("team-dismiss-read", () => { this.error = null; })));
    if (!this.members.length) return out;
    if (this.team.assign === "lead") out.push(this.notice(t, "team-waits", "Your team is waiting: the lead picks the agents itself for now.", t.secondary));
    if (this.team.assign === "team" && !this.members.some(m => m.active !== false && m.allowed !== false)) {
      const off = this.members.every(m => m.active === false);
      out.push(this.notice(t, "team-stuck", `Nobody can take a ticket now. ${off ? "Every teammate is off: give work again to one of them."
        : "No agent of your teammates can run here: choose another one, or allow theirs."}`, t.attention, !off && this.settingsButton(t, "team-stuck-settings", "Open Settings", "agents")));
    }
    return out;
  }
  // One choice for the project. It has no effect without a teammate, so it waits for one.
  assignMenu(t, narrow) {
    const now = ASSIGN.find(([value]) => value === this.team.assign) || ASSIGN[1];
    return menu(t, this, "team-assign", { label: "How the lead assigns work", width: 240,
      items: ASSIGN.map(([id, label, tip]) => ({ id, label, tip, checked: id === now[0] })),
      onPick: ({ id }, cx) => { if (id !== now[0]) this.change(cx, ["assign", id]); },
      trigger: (toggle, open) => button(t, this, "team-assign", "", this.saving ? null : toggle, "ghost", null, { tip: `How the lead assigns work. ${now[2]}` })
        .when(open, el => el.bg(t.selected)).accessibility_label(`How the lead assigns work: ${now[1]}`)
        .when(!narrow, el => el.child(text(t, "How the lead assigns work", "control", t.muted)))
        .child(text(t, now[1], "control", t.text).font_medium()).child(uiIcon(t, "chevron-down", 12, t.muted)) });
  }
  openRow(id, cx) { this.startForm(id === LEAD ? { lead: true } : { member: this.member(id) }, cx); }
  person(t, id, { who, name, about, color = t.text, tone = t.muted, label, runs, now, items, narrow }) {
    const { list } = this, active = list.cursor === id, key = id === LEAD ? "team-lead" : "team-card-" + id, menuId = id === LEAD ? "team-lead-menu" : "team-menu-" + id;
    const open = (_, cx) => { list.focus(id, cx, { ring: false }); this.openRow(id, cx); };
    return row(t, this, key, { active, ring: active && list.ring, height: ROW, onOpen: open, label }).gap(12)
      .on_mouse_down("right", (_, cx) => { if (!this.saving) openMenu(this, menuId, cx); })
      .child(who).child(v_flex().flex_1().min_w(0).child(text(t, name, "control", color).font_medium().truncate())
        .child(text(t, about, "small", tone).truncate().when(tone !== t.muted, el => el.id(key + "-problem").tooltip(about))))
      .when(!narrow, el => el.child(cell(RUNS).child(runs || div()))).child(cell(narrow ? 128 : DOES).child(now || div()))
      .child(this.more(t, menuId, `More for ${name}`, items));
  }
  // The button of a menu, inside something that is itself a button.
  more(t, id, label, items) {
    return menu(t, this, id, { label, anchor: "right", items, trigger: (toggle, open) => iconButton(t, this, id, uiIcon(t, "more"), label,
      this.saving ? null : (e, cx) => { cx.stop_propagation(); toggle(e, cx); }, { small: true, active: open }) });
  }
  leadRow(t, rules, narrow) {
    const lead = this.team.lead || {}, name = lead.name || "Tech lead";
    return this.person(t, LEAD, { narrow, who: avatar(t, { id: "lead", name, avatar: lead.avatar }, 28), name, about: lead.name ? "Tech lead · splits the work and reviews it" : "Splits the work and reviews it",
      label: `${name}, tech lead. Edit`, items: [{ id: "edit", label: "Edit", run: cx => this.startForm({ lead: true }, cx) },
        { id: "engine", label: "Engine and model", run: () => this.owner.openSettings("lead") }],
      runs: rules?.lead && line(6).id("team-lead-runs").tooltip(rules.lead.label).child(engineIcon(t, rules.lead.engine, 16, t.secondary)).child(rowText(t, rules.lead.label, t.secondary)) });
  }
  memberRow(t, m, work, rules, narrow) {
    const devs = work?.length ? work : [null], off = m.active === false;
    return this.person(t, m.id, { narrow, who: avatar(t, m, 28).when(off, pic => pic.opacity(0.5)), name: m.name, color: off ? t.muted : t.text,
      about: m.problem || [m.role, m.reusable === true && "several tickets at once"].filter(Boolean).join(" · "), tone: m.problem ? t.attention : t.muted,
      label: `${m.name}, ${m.role}. ${devs.map(dev => devLine(m, dev, devs)).join(", ")}. Edit`, items: this.memberItems(m),
      runs: this.runsText(t, m, rules), now: this.nowText(t, m, devs) });
  }
  memberItems(m) {
    const at = this.members.indexOf(m), off = m.active === false;
    return [{ id: "edit", label: "Edit", run: cx => this.startForm({ member: m }, cx) },
      { id: "active", label: off ? "Give work again" : "Stop giving work", run: cx => this.change(cx, ["set", m.id, "--active", off ? "yes" : "no"]) }, "-",
      { id: "up", label: "Move up", disabled: at <= 0, run: cx => this.move(m.id, -1, cx) },
      { id: "down", label: "Move down", disabled: at >= this.members.length - 1, run: cx => this.move(m.id, 1, cx) }, ...this.copyItems(m)];
  }
  copyItems(m) {
    return [{ id: "copy", label: "Duplicate", disabled: this.members.length >= MAX_MEMBERS || Boolean(this.form && this.dirty), run: cx => this.startForm({ copy: m }, cx) }, "-",
      { id: "remove", label: "Remove…", danger: true, run: cx => { if (this.form?.id !== m.id) this.startForm({ member: m }, cx); if (this.form?.id === m.id) this.form.removing = true; cx.notify(); } }];
  }
  // The agents a teammate can run on, best first: every icon, then the first one's name.
  runsText(t, m, rules) {
    const el = line(6).id(`team-runs-${m.id}`), agents = m.agents || [];
    if (!agents.length) return el.tooltip("Any agent that Settings allows").child(rowText(t, "Any agent"));
    const name = a => rules?.name?.(a.engine) || this.owner.engineName(a.engine), model = a => a.model && (rules?.model?.(a.engine, a.model) || a.model);
    const [first] = agents, label = agents.length > 1 ? `${name(first)} +${agents.length - 1}` : [model(first) || name(first), first.effort].filter(Boolean).join(" · ");
    return el.tooltip(agents.map((a, i) => `${agents.length > 1 ? `${i + 1}. ` : ""}${name(a)} · ${model(a) || "Model from Settings"} · ${a.effort || "Effort from Settings"}${a.problem ? `\n${a.problem}` : ""}`).join("\n"))
      .children(agents.slice(0, 3).map(a => engineIcon(t, a.engine, 16, t.secondary).flex_none().when(a.allowed === false, el => el.opacity(0.4)))).child(rowText(t, label, t.secondary));
  }
  signal(t, state) {
    return line(0).flex_none().size(14).justify_center().child(state === "working" ? statusIcon(t, "working") : div().size(6).rounded_full()
      .when(state === "off", dot => dot.border_1().border_color(t.muted)).when(state !== "off", dot => dot.bg(state === "blocked" ? t.attention : t.muted)));
  }
  // What they do now. A click opens the ticket.
  nowText(t, m, devs, { id = "team-now-" + m.id, full = false } = {}) {
    const [dev] = devs, { state, label } = doing(m, dev), on = dev && [dev.ticket || dev.slug, dev.title].filter(Boolean).join(" "), ticket = dev?.ticket;
    const el = line(6).id(id).max_w("100%").tooltip(devs.map(dev => [devLine(m, dev, devs), dev?.title].filter(Boolean).join(" · ")).join("\n")).child(this.signal(t, state))
      .child(rowText(t, state === "working" && on ? on : full && dev?.title ? `${label} ${dev.title}` : label, state === "blocked" ? t.attention : state === "working" ? t.text : t.muted))
      .when(devs.length > 1, el => el.child(rowText(t, `+${devs.length - 1}`).flex_none()));
    if (!ticket || !this.openTicket) return el;
    return pressable(t, this, el.hover(s => s.bg(t.selected)).rounded(radius.mark), id, (_, cx) => { cx.stop_propagation(); this.openTicket(ticket, cx); }, `${label}. Open ${ticket}`, radius.mark);
  }
  search(cx) {
    if (!this.searching) createInput(this, "team-search", { placeholder: "Name, role or what they do" });
    this.searching = true;
    this.directorInputs.get("team-search").focus();
    cx.notify();
  }
  endSearch(cx) {
    this.searching = false;
    removeInput(this, "team-search");
    this.owner.keys?.focus();
    cx.notify();
  }

  welcome(t, narrow) {
    const names = people => people.map(m => m.name).join(", ").replace(/, ([^,]*)$/, " and $1");
    return spaced(8, [v_flex().pt(24).px(12).pb(8).gap(4).child(text(t, "Build your team", "section", t.text).font_semibold())
        .child(text(t, "Give your devs a name, a role and a way of working. Start with one of these, or with a new teammate, and change anything later.", "control", t.secondary).max_w(560).whitespace_normal()),
      ...READY_TEAMS.map(({ id, title, hint, members }) => line(12).id(`team-ready-${id}-row`).w_full().min_h(ROW).px(12).py(8)
        .child(line(0).flex_none().w(72).children(members.map((m, i) => div().flex_none().when(i, el => el.ml(-6)).rounded_full().border_2().border_color(t.panel).child(avatar(t, m, 24)))))
        .child(v_flex().flex_1().min_w(0).child(text(t, title, "control", t.text).font_medium().truncate())
          .child(text(t, narrow ? hint : `${hint} ${names(members)}, ${members.length > 1 ? "with their roles" : members[0].role.toLowerCase()}.`, "small", t.muted).when(!narrow, el => el.truncate()).when(narrow, el => el.whitespace_normal())))
        .child(button(t, this, "team-ready-" + id, members.length > 1 ? "Create this team" : `Add ${members[0].name}`, this.saving ? null : (_, cx) => this.createTeam({ members }, cx)).flex_none()))]);
  }

  // ── The page of a teammate, or of the lead ──
  editor(t, cx, rules, work, narrow) {
    const form = this.form, { dirty } = this, fresh = !form.lead && !form.id, who = form.id && this.member(form.id);
    const notices = [], say = (id, words, color = t.attention, more) => notices.push(this.notice(t, id, words, color, more).px(0));
    if (form.removing) say("team-removing", `Remove ${form.name} from the team? Tickets keep the name.`, t.text, line(8).flex_none()
      .child(smallButton(t, this, "team-keep", "Keep", (_, cx) => { form.removing = false; cx.notify(); }, "ghost"))
      .child(smallButton(t, this, "team-remove", "Remove", this.saving ? null : (_, cx) => this.remove(cx), "danger")));
    if (form.discard === JSON.stringify(this.draft)) say("team-discard", "Discard changes? Press Esc again to discard them.");
    if (form.hold) say("team-hold", form.hold);
    if (form.conflicts.size) say("team-conflict", `Changed elsewhere meanwhile: ${[...form.conflicts].map(key => FIELD_LABEL[key]).join(", ")}. Save again to keep your version.`);
    if (this.failed) say("team-failed", this.failed, t.danger);
    const header = viewHeader(t, this, { title: crumbs(t, this, "team-back", "Team", form.lead ? form.base.name || "Tech lead" : form.name || "New teammate", cx => this.escape(cx)), back: cx => this.escape(cx), right: [
      who && this.more(t, "team-form-menu", `More for ${form.name}`, this.copyItems(who)),
      (fresh || dirty) && button(t, this, "team-cancel", "Cancel", this.saving ? null : (_, cx) => this.leave(cx), "ghost"),
      button(t, this, "team-save", fresh ? "Add" : "Save", fresh || dirty ? (_, cx) => this.submit(cx) : null, "primary", null, { loading: this.saving, tip: `${fresh ? "Add" : "Save"} (${keyText("mod-enter")})` })] });
    const side = this.side(t, cx, rules, form.id ? work(form.id) : [], who), pad = narrow ? 16 : 32;
    const above = narrow ? 16 : 24, texts = [this.identity(t), ...(form.lead
      ? [text(t, "The lead splits the work, briefs the devs and reviews what they do. The name and the picture show wherever it speaks.", "control", t.secondary).whitespace_normal()]
      : [this.area(t, "focus", "What to give them", "Your lead reads this to pick someone."), this.area(t, "instructions", "How they work", "They read this before each task.")])];
    // In a narrow page the properties go under the texts and scroll with them.
    const body = v_flex().id("team-form").flex_1().w_full().min_h(0).track_scroll(form.scroll).overflow_y_scrollbar().children(followTab(form.scroll, [
      ...texts.map((el, i) => this.column(size.readMax + 2 * pad).px(pad).pt(i ? 24 : above).when(i === texts.length - 1, el => el.pb(above)).child(el)),
      ...(narrow ? side.map((el, i) => el.when(!i, el => el.border_t_1().border_color(t.divider))) : [])]));
    return { header, filters: notices.length > 0 && v_flex().flex_1().min_w(0).children(notices), body,
      side: !narrow && v_flex().flex_none().id("team-side").w(size.properties).h_full().track_scroll(form.sideScroll).overflow_y_scrollbar().children(followTab(form.sideScroll, side)) };
  }
  problem(t, key) {
    const [name, words] = this.form.error || [];
    return name === key ? text(t, words, "small", t.danger).role("alert").whitespace_normal() : null;
  }
  identity(t) {
    const form = this.form, wrong = key => this.form.error?.[0] === key, said = [this.problem(t, "name"), this.problem(t, "role"),
      form.pictureError && text(t, form.pictureError, "small", t.danger).role("alert").whitespace_normal()].filter(Boolean);
    return line(16).w_full().items_start().child(this.picture(t)).child(v_flex().flex_1().min_w(0).gap(8)
      .child(input(t, this, "team-name", { label: "Name", step: "title", high: 36, error: wrong("name") }))
      .when(!form.lead, el => el.child(line(8).child(div().flex_1().min_w(0).child(input(t, this, "team-role", { label: "Role", error: wrong("role") })))
        .child(menu(t, this, "team-roles", { label: "Roles", anchor: "right", items: () => ROLES.map(item => ({ id: item.role.toLowerCase(), label: item.role, tip: item.focus, checked: this.draft.role === item.role, item })),
          onPick: ({ item }, cx) => this.choosePreset(item, cx), search: false,
          trigger: (toggle, open) => button(t, this, "team-roles", "Roles", toggle, "secondary", null, { tip: "Fill the role and its texts" }).when(open, el => el.bg(t.selected)).child(uiIcon(t, "chevron-down", 12, t.muted)) }))))
      .children(said));
  }
  area(t, key, title, hint) {
    const used = length(this.form.input[key].value()), limit = LIMITS[key];
    return v_flex().w_full().gap(6).child(line(8).child(text(t, title, "control", t.text).font_medium().flex_none()).child(text(t, hint, "small", t.muted).flex_1().min_w(0).truncate())
      .when(used > limit * 0.8, el => el.child(text(t, `${used}/${limit}`, "small", used > limit ? t.danger : t.muted).flex_none())))
      .child(textarea(t, this, "team-" + key, { label: title, error: this.form.error?.[0] === key })).children([this.problem(t, key)].filter(Boolean));
  }
  picture(t) {
    const form = this.form, { name } = this.draft, who = { id: form.id || (form.lead ? "lead" : name), name: name || (form.lead ? "Tech lead" : "?"), avatar: form.avatar };
    const color = avatarColor(who), kind = form.avatar?.kind, pick = (pic, cx) => { form.avatar = pic; form.pictureError = null; cx.notify(); };
    const choice = (id, box, on, click, label, content) => pressable(t, this, line(0).id(id).flex_none().size(box + 8).justify_center().rounded_full()
      .border_2().border_color(on ? t.text : "#00000000").when(!on, el => el.hover(s => s.border_color(t.control))), id, click, on ? label + ", selected" : label, (box + 8) / 2).tooltip(label).child(content);
    return popover(t, this, "team-picture", { label: "Picture", width: 304,
      trigger: (toggle, open) => pressable(t, this, div().id("team-picture").flex_none().size(64).rounded_full().tooltip("Change the picture, or drop one here")
        .on_drop((event, cx) => this.useImage(event.paths, cx)).when(open, el => el.opacity(0.8)), "team-picture", toggle, "Change the picture", 32).child(avatar(t, who, 64)),
      content: () => v_flex().w_full().gap(12)
        .child(line(0).flex_wrap().children(avatarIds.map(id => choice("team-avatar-" + id, 36, kind === "preset" && form.avatar.id === id,
          (_, cx) => pick({ kind: "preset", id, color }, cx), id[0].toUpperCase() + id.slice(1), avatar(t, { avatar: { kind: "preset", id, color } }, 36)))))
        .when(kind === "preset", el => el.child(line(2).flex_wrap().children(avatarColors.map(([name, hex]) => choice("team-color-" + name.toLowerCase(), 16, form.avatar.color.toLowerCase() === hex.toLowerCase(),
          (_, cx) => pick({ ...form.avatar, color: hex }, cx), name, div().size(16).rounded_full().bg(hex))))))
        .child(line(8).child(smallButton(t, this, "team-picture-file", "Choose a file", (_, cx) => this.pickImage(cx), "secondary"))
          .when(kind, el => el.child(smallButton(t, this, "team-picture-none", "Use initials", (_, cx) => pick(null, cx), "ghost")))) });
  }

  // What is not text: where they run, how they get work, what they do now. A list of rows: what scrolls holds them directly.
  side(t, cx, rules, work, who) {
    const form = this.form, group = (title, ...kids) => spaced(8, [text(t, title, "small", t.muted), ...kids]);
    const rows = groups => groups.flatMap((group, i) => group.map((el, j) => v_flex().w_full().flex_none().px(16).pt(j ? 0 : i ? 24 : 16).when(i === groups.length - 1 && j === group.length - 1, el => el.pb(16)).child(el)));
    if (form.lead) return rows([group("Runs on", rules?.lead && line(8).child(engineIcon(t, rules.lead.engine, 16)).child(text(t, rules.lead.label, "control", t.text).min_w(0).whitespace_normal()),
      line(0).child(this.settingsButton(t, "team-form-lead-settings", "Change in Settings", "lead").ml(-8)))]);
    const choice = (id, label, hint, value, change) => v_flex().w_full().gap(2)
      .child(line(8).min_h(24).child(text(t, label, "control", t.text).flex_1().min_w(0)).child(toggle(t, id, label, value, change, false, true)))
      .child(text(t, hint, "small", t.muted).whitespace_normal());
    const now = who && work?.length && group("Now", ...work.map((dev, i) => this.nowText(t, who, [dev], { id: `team-now-${who.id}-${i}`, full: true })));
    return rows([...(now ? [now] : []), group("Runs on", ...this.runsOn(t, cx, rules)),
      group("Assignment", choice("team-active", "Gets work", form.active ? "The lead can hand them tasks." : "They stay on the team, but the lead gives them nothing.", form.active, value => { form.active = value; }),
        choice("team-reusable", "Several tickets at once", form.reusable ? "One dev for each. The project's dev limit still applies." : "One ticket at a time.", form.reusable, value => { form.reusable = value; }))]);
  }
  runsOn(t, cx, rules) {
    const { agents } = this.form, quiet = (words, color = t.muted) => text(t, words, "small", color).whitespace_normal();
    if (!rules?.engines) return [quiet(rules?.error || "Loading the agents allowed in Settings…", rules?.error ? t.danger : t.muted)];
    const find = key => rules.engines.find(e => e.key === key), name = key => find(key)?.name || rules.name(key);
    // Two agents can have one name, on their own and through ACP: the word Settings says for each.
    const kind = e => !e || !rules.engines.some(other => other !== e && other.name === e.name) ? "" : e.key.startsWith("acp:") ? "ACP" : e.support === "basic" ? "Basic" : "";
    // Agents installed but not allowed are named: Settings is where that changes.
    const free = rules.engines.filter(e => e.installed && !agents.some(a => a.engine === e.key)), full = agents.length >= MAX_AGENTS;
    const items = free.filter(e => e.allowed || e.support !== "basic").sort((a, b) => Boolean(b.allowed) - Boolean(a.allowed))
      .map(e => ({ id: e.key, label: e.name, icon: t => engineIcon(t, e.key), disabled: !e.allowed, hint: [kind(e), !e.allowed && "Not allowed"].filter(Boolean).join(" · "), tip: e.allowed ? "" : "Allow it in Settings → Agents" }));
    return [...agents.length ? agents.map((a, i) => this.agentBlock(t, cx, rules, a, i, find(a.engine), name(a.engine), kind(find(a.engine))))
      : [v_flex().id("team-any-agent").gap(2).child(text(t, "Any agent", "control", t.text).font_medium()).child(quiet(`Same as Settings (${rules.any}).`))],
    agents.length > 1 && quiet(rules.spread ? "Each task goes to the one with the most plan left. The order decides between equals." : "Each task goes to the first one that can run and has plan left."),
    full ? quiet(`A teammate has up to ${MAX_AGENTS} agents.`) : items.length > 0 && menu(t, this, "team-engine", { label: "Agents", items,
      onPick: ({ id }, cx) => { agents.push({ engine: id, model: "", effort: "" }); cx.notify(); },
      trigger: (toggle, open) => smallButton(t, this, "team-engine", agents.length ? "Add another agent" : "Choose their agents", toggle, "secondary", uiIcon(t, "plus", 12)).when(open, el => el.bg(t.selected)) }),
    quiet(rules.facts(agents.length === 1 ? agents[0].engine : "")),
    line(0).child(this.settingsButton(t, "team-facts-settings", "Open Settings", "agents").ml(-8))];
  }
  // One agent of the list, with its model and effort. An empty choice follows Settings.
  agentBlock(t, cx, rules, a, i, engine, name, kind) {
    const { agents } = this.form, id = "team-agent-" + a.engine, alone = agents.length === 1, can = { model: supports(engine, "model"), effort: supports(engine, "effort") };
    const problem = !engine ? `${name} is not on this machine any more.` : !engine.installed ? engine.acp?.problem || `${name} is not installed.`
      : !engine.allowed ? `${name} is not allowed in Settings → Agents.` : "";
    const drop = cx => { agents.splice(i, 1); cx.notify(); }, shift = step => cx => { agents.splice(i, 1); agents.splice(i + step, 0, a); cx.notify(); };
    const { rows, note } = can.model || can.effort ? rules.pickers(t, cx, id, a, can, (cx, run) => { Object.assign(a, run); cx.notify(); }) : { rows: [], note: "Uses its own model." };
    return v_flex().id(id).w_full().gap(4).child(line(8).h(24).when(!alone, el => el.child(text(t, i + 1, "small", t.muted).flex_none().w(8)))
      .child(engineIcon(t, a.engine, 16).when(problem, el => el.opacity(0.5))).child(line(8).flex_1().min_w(0).child(text(t, name, "control", t.text).font_medium().min_w(0).truncate()).when(kind, el => el.child(text(t, kind, "small", t.muted).flex_none())))
      .child(alone ? iconButton(t, this, id + "-remove", uiIcon(t, "close", buttonSize.smallIcon), `Remove ${name}`, (_, cx) => drop(cx), { small: true })
        : this.more(t, id + "-more", `More for ${name}`, [{ id: "up", label: "Move up", disabled: !i, run: shift(-1) }, { id: "down", label: "Move down", disabled: i === agents.length - 1, run: shift(1) },
          "-", { id: "remove", label: "Remove", run: drop }])))
      .when(problem, el => el.child(text(t, problem, "small", t.attention).whitespace_normal()))
      .children(rows.map(({ label, control }) => line(0).w_full().child(text(t, label, "small", t.muted).flex_none().w(64).truncate()).child(control)))
      .when(note, el => el.child(text(t, note, "small", t.muted).whitespace_normal()));
  }

  importer(t) {
    const { source, members, picked, error } = this.importing, name = root => root.replace(/\/+$/, "").split("/").pop() || root;
    const header = viewHeader(t, this, { title: crumbs(t, this, "team-import-leave", "Team", "Import teammates", cx => this.escape(cx)), back: cx => this.escape(cx), count: source && `from ${name(source.root)}`, right: [
      source && this.others?.length > 1 && button(t, this, "team-import-back", "Other project", (_, cx) => { this.importing = {}; cx.notify(); }, "ghost"),
      source && button(t, this, "team-import-go", picked.size ? `Import ${picked.size}` : "Import", picked.size ? (_, cx) => this.importPicked(cx) : null, "primary", null, { loading: this.saving, tip: keyText("mod-enter") })] });
    const rows = [], add = el => rows.push(this.column().child(el));
    const said = (words, color) => text(t, words, "control", color).px(12).py(8).whitespace_normal();
    if (this.failed) add(said(this.failed, t.danger));
    if (!source && !this.others?.length) return { header, body: line(0).flex_1().justify_center().child(emptyState(t, { icon: "team", title: "No teammate to import",
      text: "Your other projects have no team yet. Teammates you add there can be copied here." })) };
    if (members?.length && members.every(m => this.taken(m))) add(said(`Everyone in ${name(source.root)} is already here.`, t.secondary));
    if (!source) {
      add(said("Copy teammates from another project.", t.secondary));
      this.others.forEach((team, i) => add(row(t, this, "team-source-" + i, { height: 44, onOpen: (_, cx) => this.openSource(team, cx), label: `${name(team.root)}, ${team.members} teammates` })
        .child(rowTitle(t, name(team.root))).child(rowText(t, `${team.members} teammate${team.members === 1 ? "" : "s"}`)).child(uiIcon(t, "chevron-right", 12, t.muted)).tooltip(team.root)));
    } else if (!members) add(said(error || "Loading…", error ? t.danger : t.muted));
    for (const m of members || []) {
      const taken = this.taken(m), on = picked.has(m.id), open = taken ? null : (_, cx) => { on ? picked.delete(m.id) : picked.add(m.id); cx.notify(); };
      add(row(t, this, "team-pick-" + m.id, { height: ROW, onOpen: open, label: `${m.name}, ${on ? "selected" : "not selected"}` }).gap(12)
        .child(checkMark(t, on).when(taken, el => el.opacity(0))).child(avatar(t, m, 28).when(taken, el => el.opacity(0.5)))
        .child(v_flex().flex_1().min_w(0).child(text(t, m.name, "control", taken ? t.muted : t.text).font_medium().truncate()).child(text(t, m.role, "small", t.muted).truncate()))
        .when(taken, el => el.child(rowText(t, "Already here"))));
    }
    return { header, body: v_flex().id("team-import-list").flex_1().w_full().min_h(0).track_scroll(this.importScroll).overflow_y_scrollbar().px(12).py(8).children(followTab(this.importScroll, rows)) };
  }
}
