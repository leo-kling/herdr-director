// Director's editor: a window (overlay) opened by the Files column. Ported from an earlier editor mod.
// openEditor(file, ctx) opens openOverlay({ kind: "window", key: "director-editor", mod: "director",
// props: { part: "editor", file, space, folder, root } }); while it is open, later files are handed to it through
// globalThis[Symbol.for("director.editor")] (one VM for every mod copy) instead of opening another window.
// Ctrl+S (keys.json "mod:director", or the window's own key handler) or the button saves. writeTextFile refuses when
// the disk changed since the read (a dev or the lead may have edited the file): Reload / Overwrite banner. Without
// local edits the file reloads silently. Ctrl+F finds (Enter / Shift+Enter, F3 / Shift+F3, Aa = match case), Ctrl+G
// goes to a line ("42" or "42:7"), Esc closes the bar (the bar's on_key_down: the Editor keeps its own Esc).
// A Markdown file has two views, Edit and Read. Read draws the text of the editor, unsaved words included, as a page (markdown.js,
// reader.js). The editor stays alive behind it, so its text, selection and undo history are there on return. A report opens on Read.
// Files over 1 MB and binary files are refused: readTextFile stops at 1 MiB and saving a cut file would lose data.
import { button, data, iconButton, initControls, keyText, line, own, releaseControls, scrollPage, segmented, smallButton, syncControls, text, uiIcon } from "./components.js";
import { radius, size } from "./director.js";
import { pageOf, webLink } from "./markdown.js";
import { FOLDER, MAX_PARTS, READER, found, pageRows, readable, wanted, wholePicture } from "./reader.js";
import { directorTheme } from "./theme.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, ScrollHandle } from "gpui-base";
import { exec, props, readTextFile, writeTextFile, watchFolder, settings, shared, setShared, terminals, home, appHome, nextCommand, openOverlay, closeOverlay, window } from "herdr";
import { worktreeList, devWorktree } from "./gitstat.js";

const REG = Symbol.for("director.editor");
const WRAP = "director.editor.wrap"; // shared: soft wrap, kept across files and restarts
const MAX_BYTES = 1000000;
const MAX_MATCHES = 10000;
const REVEAL = 8; // lines of context kept above and below a match or a target line
// Grammars the built-in editor colours: python, sql, bash, json, yaml, markdown, javascript, rust, css, go, make, java,
// c, lua, ruby (+ aliases). No hcl, toml, typescript, dockerfile, jinja, ini, xml: the closest grammar stands in.
const LANG = { py: "python", pyi: "python", sh: "bash", bash: "bash", zsh: "bash", env: "bash", yml: "yaml", yaml: "yaml",
  md: "markdown", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "javascript", tsx: "javascript",
  json: "json", jsonc: "json", tf: "ruby", tfvars: "ruby", hcl: "ruby", sql: "sql", jinja: "sql", j2: "sql", dockerfile: "bash",
  toml: "yaml", ini: "yaml", cfg: "yaml", rs: "rust", go: "go", css: "css", html: "html", java: "java",
  c: "c", h: "c", lua: "lua", rb: "ruby", mk: "make", makefile: "make", gitignore: "bash", dockerignore: "bash" };
const TAB4 = new Set(["python", "rust", "go", "java", "c", "sql"]);
// Tab inserts a tab character: Make requires it, gofmt uses it, and so does a file already indented only with tabs.
const hardTabs = (lang, text) => lang === "make" || lang === "go" || (/^\t/m.test(text) && !/^ {2}/m.test(text));
// Name shown in the status bar: the file's real type, not the stand-in grammar (a .tf file is not Ruby).
const LABEL = { tf: "Terraform", tfvars: "Terraform", hcl: "HCL", ts: "TypeScript", tsx: "TypeScript", toml: "TOML", ini: "INI",
  cfg: "INI", jinja: "Jinja", j2: "Jinja", dockerfile: "Dockerfile", env: ".env", gitignore: "gitignore", dockerignore: "dockerignore" };
const NAME = { python: "Python", sql: "SQL", bash: "Bash", json: "JSON", yaml: "YAML", markdown: "Markdown", javascript: "JavaScript",
  rust: "Rust", css: "CSS", go: "Go", make: "Makefile", java: "Java", c: "C", lua: "Lua", ruby: "Ruby", html: "HTML", text: "Plain Text" };
const KEYS = { "ctrl-s": "save", "cmd-s": "save", "ctrl-f": "find", "cmd-f": "find", "ctrl-g": "goto", "cmd-g": "goto",
  f3: "find-next", "shift-f3": "find-prev" };
const onlyCRLF = (text) => text.includes("\r\n") && !/(^|[^\r])\n/.test(text);
const stop = (_e, cx) => cx.stop_propagation(); // a press on a control does not drag the window
const norm = (p) => (p ?? "").replace(/\/+$/, "");
const cut = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
const stateOf = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) || null;

// Opens a file in the editor window, or hands it to the one already open. ctx: { space, folder, root, read }. read: a Markdown file opens on Read.
export function openEditor(file, ctx = {}) {
  const reg = globalThis[REG];
  if (reg?.request) { reg.request(file, ctx.root, ctx); return; }
  // An overlay grows with the zoom, the window does not: wider than it, Close would be out of reach. A callback can lack GPUI's window.
  const zoom = settings().zoom || 1, fit = (size, most, share) => size / zoom * share < most ? share : most;
  let view;
  try { view = globalThis.window?.viewport_size?.(); } catch {}
  openOverlay({ kind: "window", key: "director-editor", mod: "director", props: { part: "editor", file, ...ctx }, width: fit(view?.width, 1100, 0.96), height: fit(view?.height, 760, 0.92) });
}

// Language: extension, else file name (Dockerfile, Makefile), else shebang (scripts without an extension).
function language(file, text) {
  const name = file.split("/").pop().toLowerCase(), ext = name.includes(".") ? name.split(".").pop() : name;
  if (Object.hasOwn(LANG, ext)) return LANG[ext];
  if (name.startsWith("dockerfile")) return "bash";
  const bang = text.startsWith("#!") ? text.slice(0, text.indexOf("\n")) : "";
  if (/python/.test(bang)) return "python";
  if (/\b(ba|z|da)?sh\b|env (ba)?sh|mise/.test(bang)) return "bash";
  if (/node|bun|deno/.test(bang)) return "javascript";
  return "text";
}
function label(file, lang) {
  const name = (file || "").split("/").pop().toLowerCase(), ext = name.includes(".") ? name.split(".").pop() : name;
  return Object.hasOwn(LABEL, ext) ? LABEL[ext] : (name.startsWith("dockerfile") ? "Dockerfile" : NAME[lang] ?? lang ?? "");
}

// Line starts (UTF-16 offsets, like selected_range) and the line of an offset, by bisection.
function lineStarts(text) {
  const a = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) a.push(i + 1);
  return a;
}
function lineOf(starts, off) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
  return lo;
}

// Keep draft contents out of argv and shared storage. A fresh revision for each checkpoint
// lets close() write immediately even if Herdr cancels an earlier task. A late cleanup
// can only remove older revisions. Read via exec because base + text can exceed 1 MiB.
const DRAFT = String.raw`
import hashlib, json, os, re, stat, sys
folder, file, action, owner, revision, source = sys.argv[1:]
os.makedirs(folder, mode=0o700, exist_ok=True)
info = os.lstat(folder)
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
    sys.exit("Unsafe draft directory")
os.chmod(folder, 0o700)
prefix = hashlib.sha256(os.fsencode(file)).hexdigest() + "."
latest = {}
for name in ([source] if action == "load" and source else os.listdir(folder)):
    if not name.startswith(prefix) or not re.fullmatch(r"(?:[a-f0-9]{24}\.)?[0-9]+", name[len(prefix):]):
        continue
    group, number = name.rsplit(".", 1)
    n = int(number)
    path = os.path.join(folder, name)
    try:
        info = os.lstat(path)
        if not stat.S_ISREG(info.st_mode):
            sys.exit("Unsafe draft file")
        if action == "load":
            latest[group] = max(latest.get(group, (0,)), (n, info.st_mtime_ns, name))
        elif group == owner:
            if n < int(revision) or (action == "clear" and n == int(revision)):
                os.unlink(path)
            elif n == int(revision):
                os.chmod(path, 0o600)
        elif source and group == source.rsplit(".", 1)[0] and n <= int(source.rsplit(".", 1)[1]):
            os.unlink(path)  # Only the revision explicitly recovered or discarded, never a later one.
    except FileNotFoundError:
        pass  # Another editor just trimmed its own draft.
if action == "load":
    names = [name for n, stamp, name in sorted(latest.values(), key=lambda row: row[1:], reverse=True)]
    print(json.dumps([prefix + os.urandom(12).hex(), names]), flush=True)
    if names:
        try:
            with open(os.path.join(folder, names[0]), "rb") as f:
                sys.stdout.buffer.write(f.read())
        except FileNotFoundError:
            pass
`;

// Herdr saves by replacing the file: links, mode and text survive, extended attributes (Finder tags) do not.
// Without values, print them as JSON, or nothing. With values, set them.
const ATTRIBUTES = String.raw`
import ctypes, errno, json, os, sys
path, values = os.fsencode(sys.argv[1]), sys.argv[2:]
if sys.platform == "darwin":
    libc, size, end = ctypes.CDLL(None, use_errno=True), ctypes.c_size_t, (ctypes.c_uint32(0), ctypes.c_int(0))
    def fetch(call, *args):
        call.restype = ctypes.c_ssize_t
        count = call(*args[:-1], None, size(0), *args[-1])
        data = ctypes.create_string_buffer(max(count, 1))
        count = call(*args[:-1], data, size(max(count, 0)), *args[-1])
        if count < 0:
            raise OSError(ctypes.get_errno(), "Cannot read extended attributes")
        return data.raw[:count]
    def names():
        return [n for n in fetch(libc.listxattr, path, end[1:]).split(b"\0") if n]
    def get(name):
        return fetch(libc.getxattr, path, name, end)
    def put(name, value):
        if libc.setxattr(path, name, value, size(len(value)), *end):
            raise OSError(ctypes.get_errno(), "Cannot set extended attributes")
else:
    def names():
        return [os.fsencode(n) for n in os.listxattr(path)]
    def get(name):
        return os.getxattr(path, name)
    def put(name, value):
        os.setxattr(path, name, value)
if values:
    for name, value in json.loads(values[0]).items():
        put(name.encode(), bytes.fromhex(value))
else:
    try:
        found = names()
    except OSError as e:
        if e.errno != errno.ENOTSUP:
            raise
        found = [] # this disk has none
    # The system manages the skipped ones itself.
    kept = [n for n in found if not n.startswith((b"com.apple.provenance", b"system.", b"security."))]
    if kept:
        print(json.dumps({n.decode(): get(n).hex() for n in kept}))
`;

const python = (script, ...args) => pythonFor(5000, script, ...args);
async function pythonFor(timeout, script, ...args) {
  const r = await exec("python3", ["-I", "-c", script, ...args], { timeout });
  if (r.code !== 0) throw new Error(r.stderr?.trim().split("\n").pop() || `python3 exited with code ${r.code}`);
  return r.stdout;
}

// As JSON, "" when there are none, null when they cannot be read.
const readAttributes = (file) => python(ATTRIBUTES, file).then(out => out.trim(), () => null);

async function loadDraft(file, disk, index) {
  const folder = `${appHome()}/data/director/drafts`;
  // One checkpoint at a time: even a single base and edit together can exceed 1 MiB.
  const read = name => python(DRAFT, folder, file, "load", "", "0", name);
  let raw = await read("");
  const [owner, names] = JSON.parse(raw.slice(0, raw.indexOf("\n")));
  const choices = [];
  let damaged = false;
  for (const name of names) {
    if (name !== names[0]) raw = await read(name);
    const body = raw.slice(raw.indexOf("\n") + 1);
    if (!body) continue;
    let saved;
    try { saved = JSON.parse(body); } catch {}
    if (saved?.file !== file || typeof saved.base !== "string" || typeof saved.text !== "string") damaged = true;
    else if (saved.text !== saved.base && saved.text !== disk) choices.push({ source: name, saved });
  }
  const count = choices.length, at = count ? index % count : 0;
  return { folder, owner, file, revision: 0, damaged, at, count, source: "", saved: null, ...choices[at] };
}

async function checkpoint(draft, base, text, last = false) {
  const { folder, owner, file, source } = draft;
  const clear = text === base && !(last && draft.writing); // a late write needs a newer revision over it
  // Another window may have recovered and saved our last checkpoint while we kept editing.
  if (!last && !clear && !draft.writing && draft.saved?.text === text && draft.saved.base === base) return;
  const revision = clear ? draft.revision : ++draft.revision;
  const saved = clear ? null : { file, base, text };
  if (saved) await writeTextFile(`${folder}/${owner}.${revision}`, JSON.stringify(saved), null);
  if (revision || source) await python(DRAFT, folder, file, clear ? "clear" : "trim", owner, String(revision), source);
  draft.source = "";
  draft.saved = saved;
}

export class EditorPart {
  constructor(view) {
    this.view = view;
    this.armed = 0;
    this.findOpen = false; this.gotoOpen = false;
    this.matches = []; this.idx = -1; this.caseSensitive = false; this.anchor = 0;
    this.queue = [];
    this.starts = [0]; this.text = "";
  }

  init(cx) {
    initControls(this, cx, ["save", "close", "recover", "discard", "next-draft", "reload", "force", "pend-save", "pend-drop", "pend-keep",
      "case", "prev", "next", "find-close", "goto-close", "st-find", "st-goto", "st-wrap", "page"].map(id => "director-editor-" + id), true);
    this.scroll = own(this, ScrollHandle.new());
    const P = props() || {};
    const overlay = P.overlay; // props() belongs to the calling copy: capture the id here
    this.root = norm(P.root || P.folder || "");
    this.folder = norm(P.folder || "");
    // request(file, root) / command(name, arg): queued, then run by this view's own timer (its own cx), so another
    // copy can call them. No cx is kept; at most 200 ms of delay.
    this.reg = globalThis[REG] = {
      request: (file, root, { folder, read } = {}) => { this.queue.push(["request", { file, root, folder, read }]); },
      close: () => overlay && closeOverlay(overlay),
      command: (name, arg) => { this.queue.push([name, arg]); },
    };
    this.overlay = overlay;
    this.findInput = InputState.new({ placeholder: "Find" });
    this.findInput.on("change", (_e, cx) => { this.anchor = this.code?.selected_range().start ?? 0; this.search(true, cx); cx.notify(); });
    this.findInput.on("submit", (e, cx) => { this.step(e?.shift ? -1 : 1, cx); cx.notify(); });
    this.gotoInput = InputState.new({ placeholder: "Line (or line:column)" });
    this.gotoInput.on("submit", (_e, cx) => { this.gotoLine(this.gotoInput.value(), cx); cx.notify(); });
    this.open(P.file, cx, null, { read: P.read });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (this.closed) return;
        this.key(c, cx, "keys.json");
        cx.notify();
      }
    });
    cx.timer.every(600, (cx) => this.backup(cx));
    // The caret raises no event: the selection is read again (a cheap local call) and the view redraws only when it
    // moved. The same timer runs the commands queued by other copies.
    cx.timer.every(200, (cx) => {
      let dirty = false;
      while (this.queue.length) { const [name, arg] = this.queue.shift(); this.command(name, arg, cx); dirty = true; }
      if (this.code && window()?.active !== false) { // the caret cannot move while Herdr is in the background
        if (this.nextPalette && this.nextPalette.appearance !== this.appearance) {
          this.applyPalette(this.nextPalette);
          dirty = true;
        }
        const r = this.code.selected_range();
        if (r.start !== this.sel?.start || r.end !== this.sel?.end) { this.sel = r; dirty = true; }
      }
      if (dirty) cx.notify();
    });
  }

  // A key command (keys.json or the window's key handler). Both may deliver the same press: the same command
  // coming the other way within 250 ms is dropped.
  key(name, cx, from) {
    const now = Date.now();
    if (name === this.lastKey && from !== this.lastFrom && now - this.lastKeyAt < 250) return;
    this.lastKey = name; this.lastFrom = from; this.lastKeyAt = now;
    this.command(name, null, cx);
  }

  command(c, arg, cx) {
    if ((this.recovery || this.discarding) && c !== "close" && c !== "request") return;
    if (this.reading && ["find", "find-next", "find-prev", "goto"].includes(c)) this.turn(false, cx, false); // they look in the text
    if (c === "request") this.request(arg?.file, arg?.root, cx, arg);
    else if (c === "save") this.save(cx);
    else if (c === "find") this.openFind(cx, arg);
    else if (c === "find-next") { if (!this.findOpen) this.openFind(cx); else this.step(1, cx); }
    else if (c === "find-prev") { if (!this.findOpen) this.openFind(cx); else this.step(-1, cx); }
    else if (c === "goto") this.openGoto(cx, arg);
    else if (c === "wrap") this.toggleWrap();
    else if (c === "escape") this.closeBars();
    else if (c === "close") this.closeEditor(cx); // same guard as the Close button (a second call within 3 s if modified)
  }

  // Called (through the main view's close) when the window closes: free the state and the registry.
  async close() {
    this.closed = true;
    if (this.directorFocus) releaseControls(this);
    // Herdr gives close a short, separate cleanup window. Start a fresh write here.
    const draft = this.draft, text = this.content(), save = this.unfinished;
    const cleared = this.copies && python(READER, ...this.copyTo(), "", "[]", "[]").catch(() => {});
    const final = draft && (this.dirty || draft.saved || draft.writing) && !this.recovery && !this.discarding
      ? checkpoint(draft, this.base, text, true) : null;
    if (this.reg && globalThis[REG] === this.reg) delete globalThis[REG];
    this.gen = (this.gen ?? 0) + 1;
    this.watch?.cancel(); this.watch = null;
    this.code?.release(); this.code = null;
    this.findInput?.release(); this.gotoInput?.release(); this.findInput = this.gotoInput = null;
    if (save) await this.finish(save, draft, text, final).catch(() => {});
    await final;
    await cleared; // Herdr stops what close() does not wait for
  }

  // Herdr answers nothing once the cleanup window ends (about 0.2 s), not even a task without owner. The write asked
  // by Save still lands. This does the rest at once: the file's attributes, then the draft, which keeps only what was
  // typed after Save.
  async finish(save, draft, text, final) {
    // Needed by an overwrite that was still reading the disk. Any other is refused here, as the first has landed.
    const expected = "expected" in save ? save.expected : await readTextFile(save.file);
    await writeTextFile(save.file, save.text, expected).catch(() => {});
    if (await readTextFile(save.file) !== save.text) return;
    if (save.attributes) await python(ATTRIBUTES, save.file, save.attributes).catch(() => {});
    await final?.catch(() => {});
    if (draft) await checkpoint(draft, save.text, text);
  }

  // A file asked for by the Files column (through the timer's queue, which redraws afterwards).
  request(file, root, cx, { folder, read } = {}) {
    if (!file) return;
    if (file === this.file && !this.error) {
      if (root) this.root = norm(root);
      if (folder) this.folder = norm(folder);
      if (read && this.canRead()) this.turn(true, cx); else if (read) this.reading = true; // still opening
      return;
    }
    if ((this.dirty && !this.recovery) || this.discarding) this.pending = { file, root, folder, read }; else this.open(file, cx, root, { folder, read });
  }

  // ── File ──
  open(file, cx, root, { folder, read, draftIndex = 0 } = {}) {
    const reading = Boolean(read ?? (file === this.file && this.reading)); // a reload keeps the view
    if (this.copies && file !== this.file) this.dropCopies(cx);
    this.watch?.cancel(); this.watch = null;
    this.code?.release(); this.code = null;
    this.gen = (this.gen ?? 0) + 1; // ends the previous follow() loop, even when the same file is reopened (Reload)
    if (root) this.root = norm(root);
    if (folder) this.folder = norm(folder);
    Object.assign(this, { reading, page: null, whole: null, link: null, copied: null, file, real: null, outside: false, linked: false, readonly: false, crlf: false, base: null,
      dirty: false, conflict: false, missing: false, error: null, msg: null, pending: null, armed: 0, lang: null,
      draft: null, draftError: null, recovery: false, saving: false, discarding: false, saveError: null,
      unfinished: null, attributes: null, // a save not finished yet; the file's attributes when last read
      text: "", starts: [0], sel: null, matches: [], idx: -1, findOpen: false, gotoOpen: false });
    this.where(cx);
    if (!file) { this.error = "No file"; return; }
    const gen = this.gen;
    cx.spawn(async (cx) => {
      try {
        const [size, attributes] = await Promise.all([this.size(file), readAttributes(file)]);
        if (this.gen !== gen) return;
        this.attributes = attributes;
        if (size === "folder") { this.error = "This is a folder, not a file"; return; }
        if (size > MAX_BYTES) { this.error = "Too large to edit here (over 1 MB)"; return; }
        const disk = size === null ? null : await readTextFile(file);
        if (this.gen !== gen) return;
        if (disk?.includes("\0")) { this.error = "Binary file: not editable here"; return; }
        let draft;
        try { draft = await loadDraft(file, disk, draftIndex); }
        catch (e) { if (this.gen === gen) this.draftError = `Draft unavailable: ${String(e).slice(0, 120)}`; }
        if (this.gen !== gen) return; // reopened meanwhile (another file, or Reload): that open owns the editor
        this.draft = draft;
        if (draft?.damaged) this.draftError = "A draft for this file is damaged. It stays on disk. Your next edits are kept separately.";
        const saved = draft?.saved;
        if (disk === null && !saved) { this.error = "File not found"; return; }
        this.recovery = Boolean(saved && saved.text !== disk);
        const text = this.recovery ? saved.text : disk;
        this.base = this.recovery ? saved.base : disk;
        this.crlf = onlyCRLF(this.base);
        this.conflict = this.base !== disk;
        this.dirty = this.recovery;
        this.lang = language(file, text);
        this.setText(text);
        this.applyPalette(directorTheme(cx));
        if (this.lang !== "markdown") this.reading = false;
        if (this.reading) { this.makePage(cx); this.focusPage(cx); }
        this.follow(file, cx);
      } catch (e) {
        if (this.gen === gen) this.error = /valid UTF-8/.test(String(e)) ? "Not UTF-8 text: not editable here" : `Could not read the file: ${String(e).slice(0, 160)}`;
      }
      finally { cx.notify(); }
    });
  }

  // GPUI takes syntax colors only at construction. Preserve the live buffer and selection,
  // including unsaved edits, and leave the disk watcher and draft checkpoint untouched.
  applyPalette(t) {
    const prior = this.code, text = prior ? prior.value() : this.text;
    const selection = prior?.selected_range(), s = settings();
    const code = EditorState.new({ language: this.lang, value: text, tab_size: TAB4.has(this.lang) ? 4 : 2, hard_tabs: hardTabs(this.lang, text),
      font_family: t.type.data, font_size: s.font_size, soft_wrap: shared(WRAP) === true,
      syntax: { keyword: t.review, string: t.working, "string.escape": t.doing, comment: t.muted, function: t.doing, type: t.attention,
        number: t.danger, constant: t.doing, boolean: t.doing, heading: t.doing, link: t.doing, code: t.working, quote: t.muted } });
    code.on("change", (_e, cx) => {
      if (this.code !== code) return;
      this.setText(this.code.value());
      this.revealing = (this.revealing ?? 0) + 1; // typing cancels a scroll in progress (reveal)
      if (this.findOpen) this.search(false);
      const d = this.content() !== this.base;
      if (d !== this.dirty) { this.dirty = d; this.backup(cx); }
      cx.notify();
    });
    code.on("focus", () => { if (this.code === code) this.codeFocused = true; });
    code.on("blur", () => { if (this.code === code) this.codeFocused = false; });
    this.code = code;
    this.appearance = t.appearance;
    if (prior) {
      code.set_selected_range(selection);
      prior.release();
      if (this.codeFocused) code.focus();
    }
  }

  // Size on disk in bytes, "folder", or null when the file is missing. Also notes its real path and what Save would change.
  async size(file) {
    const out = (await python(`import os, stat, sys
try:
    info = os.stat(sys.argv[1])
    if stat.S_ISDIR(info.st_mode):
        sys.exit(print("folder"))
    print(info.st_size, info.st_nlink, int(os.access(sys.argv[1], os.W_OK)), flush=True)
    sys.stdout.buffer.write(b"\\0".join(os.fsencode(os.path.realpath(path)) for path in sys.argv[1:]))
except FileNotFoundError:
    print("missing")`, file, ...(this.root ? [this.root] : []))).trim();
    if (out === "missing") return null;
    if (out === "folder") return out;
    const [, size, links, writable, paths = ""] = /^(\d+) (\d+) ([01])\n(.+)$/s.exec(out) ?? [], [real, root] = paths.split("\0");
    if (!size) throw new Error("Invalid file size from python3");
    if (file === this.file) Object.assign(this, { real, outside: Boolean(root) && file.startsWith(this.root + "/") && !real.startsWith(root.replace(/\/$/, "") + "/"), linked: Number(links) > 1, readonly: writable === "0" });
    return Number(size);
  }

  // Whether a batch of folder events names the file or a folder above it. The watch covers the whole tree below the
  // file's folder. Letter case, Unicode form and /private are ignored: an extra read is harmless, a missed one is not.
  // An empty batch names nothing, so it counts too.
  touches(paths, file) {
    if (!paths.length) return true;
    const plain = (p) => norm(p).normalize("NFC").toLowerCase().replace(/^\/private\//, "/");
    const mine = [plain(file), plain(this.real || file)];
    return paths.some((p) => { const at = plain(p); return mine.some((m) => m === at || m.startsWith(at + "/")); });
  }

  backup(cx) {
    const draft = this.draft;
    if (!draft || draft.writing || this.recovery || this.discarding || this.closed || this.saving) return;
    if (this.dirty && draft.saved?.text === this.content() && draft.saved.base === this.base) return;
    if (!this.dirty && !draft.saved) return;
    cx.spawn(async (cx) => {
      if (this.draft !== draft || draft.writing || this.saving || this.discarding || this.closed) return;
      draft.writing = checkpoint(draft, this.base, this.content());
      try {
        await draft.writing;
        if (this.draft === draft && this.draftError) { this.draftError = null; cx.notify(); }
      } catch (e) {
        if (this.draft === draft) { this.draftError = `Draft failed: ${String(e).slice(0, 120)}`; cx.notify(); }
      } finally { draft.writing = null; }
      // Undo may have returned to the disk version while the first write was in flight.
      if (this.draft === draft && !this.dirty && draft.saved && !this.draftError) this.backup(cx);
    });
  }

  discard(cx, next) {
    if (this.saving || this.discarding) return;
    this.discarding = true;
    const { draft, pending } = this;
    this.pending = null; // what is asked for from now on opens instead of next
    cx.spawn(async (cx) => {
      try {
        if (draft) {
          await draft.writing?.catch(() => {});
          await checkpoint(draft, this.base, this.base);
        }
        const to = this.pending ?? next;
        if (to) this.open(to.file, cx, to.root, to);
        else if (this.overlay) closeOverlay(this.overlay);
      } catch (e) {
        this.discarding = false;
        this.pending ??= pending;
        this.draftError = `Cannot discard draft: ${String(e).slice(0, 120)}`;
      }
      cx.notify();
    });
    cx.notify();
  }

  setText(text) { this.text = text; this.starts = lineStarts(text); }
  // The text as it goes to disk and into drafts. Enter inserts a bare line feed, even in a CRLF file.
  content(text = this.text) { return this.crlf ? text.replace(/\r?\n/g, "\r\n") : text; }

  // Where the file lives: the main checkout or a dev's worktree (git worktree list from the root, read-only).
  where(cx) {
    const root = this.root;
    if (!root || this.whereFor === root) return;
    this.whereFor = root;
    cx.spawn(async (cx) => {
      const { list } = await worktreeList(exec, root, 5000).catch(() => ({ list: [] }));
      if (this.whereFor !== root) return;
      this.worktrees = list;
      cx.notify();
    });
  }

  // gen guards both awaits: without it, a file switch during the disk read could load the OLD file's text into the
  // new file's editor (a later Save would then write it there), and Reload left a second loop running.
  follow(file, cx) {
    const dir = file.slice(0, file.lastIndexOf("/")) || "/", gen = this.gen;
    cx.spawn(async (cx) => {
      for (let next = null; this.gen === gen;) {
        let paths = null;
        try {
          this.watch = next ?? watchFolder(dir);
          next = null;
          paths = await this.watch;
          if (this.gen !== gen || !this.code) return;
          // Watch again before reading, so a change during the read is not lost.
          next = this.watch = watchFolder(dir);
          next.catch(() => {}); // awaited above, on the next turn
        } catch { paths = null; await cx.sleep(5000); }
        if (this.gen !== gen || !this.code) return;
        if (paths && !this.touches(paths, file)) continue;
        const { linked, readonly, outside } = this;
        let size, disk, base, attributes;
        try {
          // A read that overlaps Save can return the text from before it: read again after the save.
          do {
            while (this.saving && this.gen === gen) await cx.sleep(50);
            base = this.base;
            [size, attributes] = await Promise.all([this.size(file), readAttributes(file)]);
            if (this.gen !== gen || !this.code) return;
            disk = size !== null && size <= MAX_BYTES ? await readTextFile(file) : null;
          } while (this.gen === gen && (this.saving || this.base !== base));
        } catch (e) {
          if (this.gen === gen) { this.msg = `Could not read: ${String(e).slice(0, 120)}`; cx.notify(); }
          continue;
        }
        if (this.gen !== gen || !this.code) return;
        this.attributes = attributes;
        if (size === null) {
          if (!this.missing && !this.recovery) { this.missing = true; this.conflict = false; cx.notify(); }
          continue;
        }
        if (this.missing || this.linked !== linked || this.readonly !== readonly || this.outside !== outside) { this.missing = false; cx.notify(); }
        if (size > MAX_BYTES) { this.msg = "The file on disk is now over 1 MB: not reloaded"; cx.notify(); continue; }
        if (disk == null || disk.includes("\0")) continue;
        if (disk === this.base) { // back to what the edits started from
          if (this.conflict) { this.conflict = false; cx.notify(); }
          continue;
        }
        if (!this.dirty) {
          const r = this.code.selected_range();
          this.base = disk; this.crlf = onlyCRLF(disk); this.code.set_value(disk); this.setText(disk);
          try { this.code.set_selected_range(r); } catch {}
          this.makePage(cx);
          if (this.findOpen) this.search(false);
          this.msg = "Reloaded: changed on disk"; this.conflict = false;
        } else this.conflict = true;
        cx.notify();
      }
    });
  }

  // Runs in its own task: a click's cx goes stale at the first await, so the buttons would never redraw.
  // The file that waits (pending banner) opens once the save succeeded, however it was asked.
  save(cx, force) {
    if (!this.code || this.saving || this.recovery || this.discarding) return;
    if (this.conflict && !force) { cx.notify(); return; }
    const text = this.content(this.code.value()), file = this.file, gen = this.gen, draft = this.draft;
    if (!force && !this.missing && text === this.base) { // nothing to write
      this.saveError = null;
      if (this.pending) this.discard(cx, this.pending); else cx.notify();
      return;
    }
    let expected = this.missing ? null : this.base; // null creates the file, and never replaces one that came back
    this.saving = true; cx.notify();
    const attributes = expected === null ? "" : this.attributes;
    const save = this.unfinished = { file, text, attributes, ...(force ? {} : { expected }) };
    cx.spawn(async (cx) => {
      try {
        if (force) save.expected = expected = await readTextFile(file);
        // Nothing may come before the write: the window can close right after Save, and Herdr then answers no more.
        await writeTextFile(file, text, expected); // keeps the file's mode, and writes through a symlink
        const lost = attributes === null
          || (attributes !== "" && await python(ATTRIBUTES, file, attributes).then(() => false, () => true));
        if (this.gen !== gen) return;
        this.base = text; this.dirty = this.content(this.code.value()) !== text; this.conflict = this.missing = this.linked = false;
        this.saveError = null;
        this.msg = `Saved at ${new Date().toTimeString().slice(0, 5)}${lost ? ", without its extended attributes" : ""}`;
        if (draft) {
          await draft.writing?.catch(() => {});
          if (this.gen !== gen) return;
          try {
            await checkpoint(draft, text, this.content(this.code.value()));
            this.draftError = null;
          } catch (e) { this.draftError = `Draft failed: ${String(e).slice(0, 120)}`; }
        }
        const then = this.pending;
        if (then && this.gen === gen && !this.dirty && !this.conflict && !(draft && this.draftError)) this.open(then.file, cx, then.root, then);
      } catch (e) {
        const disk = await readTextFile(file).catch(() => undefined);
        if (this.gen !== gen) return;
        if (disk !== undefined && disk !== expected) { this.missing = disk === null; this.conflict = !this.missing; }
        this.saveError = `Failed: ${String(e).slice(0, 160)}`;
      } finally {
        if (this.gen === gen) { this.saving = false; this.unfinished = null; }
        cx.notify();
      }
    });
  }

  // ── Read ──
  canRead() { return this.lang === "markdown" && Boolean(this.code); }

  // focus: false when a field takes the keyboard next.
  turn(reading, cx, focus = true) {
    if (this.reading === reading) return;
    Object.assign(this, { reading, whole: null, link: null });
    if (reading) { this.findOpen = this.gotoOpen = false; this.makePage(cx); this.focusPage(cx); }
    else if (focus) this.focusLater(cx, this.code);
  }

  focusPage(cx) { cx.timer?.after(60, () => this.directorFocus?.get("director-editor-page")?.focus()); } // drawn at the next render

  copyTo() { return [`${appHome()}/${FOLDER}`, this.copyId ??= Date.now().toString(36) + Math.random().toString(36).slice(2, 10).padEnd(8, "0")]; }

  // One after the other: each one leaves only its own pictures in the folder.
  copy(cx, file, roots, paths, done) {
    const before = this.copying;
    cx.spawn(cx => this.copying = (async () => {
      await before;
      if (this.closed || (paths.length && !done())) return;
      let answer = null;
      try { answer = JSON.parse(await pythonFor(20000, READER, ...this.copyTo(), file, JSON.stringify(roots), JSON.stringify(paths))); } catch {}
      if (paths.length && done(answer)) cx.notify();
    })());
  }
  dropCopies(cx) { this.copies = false; this.copy(cx, "", [], []); }

  // The page of the text as it is now. Its pictures come a moment later. Herdr stops a script after half a second: the cutting has a turn of its own.
  makePage(cx) {
    if (!this.reading || !this.canRead() || this.recovery) return;
    const asked = this.making = {}, { gen } = this;
    cx.spawn(async cx => {
      await cx.sleep?.(0);
      if (this.making !== asked || this.gen !== gen || this.closed) return;
      const { file, page: was } = this, page = this.page = readable(this.text, this.starts.length) ? pageOf(this.text) : { long: true };
      page.id = gen;
      this.stopAt = 0;
      if (page.parts?.length > MAX_PARTS) page.long = true;
      cx.notify();
      const paths = page.long ? [] : wanted(page.pictures);
      if (!paths.length) { if (this.copies) this.dropCopies(cx); return; }
      if (JSON.stringify(was?.pictures?.map(asked => asked.path)) === JSON.stringify(page.pictures.map(asked => asked.path))) page.files = was.files; // no blink
      this.copies = true;
      // The project, and the checkout that the file is in.
      const roots = [...new Set([this.root, this.folder])].filter(Boolean);
      this.copy(cx, file, roots.length ? roots : [file.slice(0, file.lastIndexOf("/")) || "/"], paths, answer => {
        if (this.page !== page) return false;
        if (answer !== undefined) page.files = found(this.copyId, page.pictures, answer);
        return true;
      });
    });
  }

  // Page Up and Down, Space, the arrows, Home and End. Herdr only knows how to bring a child into view: an empty one, put where the page must stop.
  scrollBy(e, cx) {
    const { scroll } = this, high = scroll?.viewport_size?.().height, now = scroll?.offset?.().y, end = scroll?.content_size?.().height - high;
    const by = { pagedown: high - 40, space: high - 40, pageup: 40 - high, "shift-space": 40 - high, down: 40, up: -40, home: -Infinity, end: Infinity }[e.keystroke];
    if (!by || !(end > 0)) return;
    cx.stop_propagation();
    const to = Math.min(Math.max(now + by, 0), end);
    this.stopAt = by > 0 ? to + high - 1 : to;
    scroll.scroll_to_item(this.rows);
    cx.notify();
  }

  readView(t) {
    const { page, box = { width: 1000, height: 700 } } = this, pad = box.width < 640 ? 16 : 32, width = Math.min(size.readMax, box.width - 2 * pad);
    const el = v_flex().id("director-editor-page").flex_1().w_full().min_h(0).bg(t.panel).on_mouse_down("left", stop)
      .on_size_change((now, cx) => {
        const [width, height] = [now.width, now.height].map(pixels => Math.round(pixels / (settings().zoom || 1)));
        if (this.box?.width !== width || this.box?.height !== height) { this.box = { width, height }; cx.notify(); }
      });
    const focus = this.directorFocus?.get("director-editor-page");
    if (focus) el.track_focus(focus);
    if (this.whole) return el.on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.whole = null; cx.notify(); } })
      .child(wholePicture(t, this, this.whole, { width: box.width - 32, height: box.height - 32 - size.viewHeader },
        { back: cx => { this.whole = null; this.focusPage(cx); cx.notify(); }, resize: cx => { this.whole.full = !this.whole.full; cx.notify(); } }));
    const say = words => el.child(text(t, words, "body", t.muted).p(pad).whitespace_normal());
    if (!page) return say("Loading…");
    if (page.long) return say("This file is too long to read here. Edit shows all of it.");
    if (!page.parts.length) return say("This file is empty.");
    const rows = pageRows(t, this, page, width, { copied: this.copied, follow: (url, cx) => { this.link = webLink(url) ?? { wrong: String(url) }; cx.notify(); },
      enlarge: (asked, file, cx) => { this.whole = { asked, file, full: false }; this.focusPage(cx); cx.notify(); },
      copy: (id, words, cx) => { cx.write_to_clipboard(words); this.copied = id; cx.notify(); } });
    this.rows = rows.length;
    return el.on_key_down((e, cx) => this.scrollBy(e, cx)).child(scrollPage("director-editor-read", this.scroll, rows, { max: size.readMax, pad, gap: 12 }).relative()
      .child(div().absolute().left(0).top(this.stopAt ?? 0).w(1).h(1)));
  }

  // Nothing opens before the user has seen the address.
  linkBar(t) {
    const { link } = this, close = cx => { this.link = null; cx.notify(); };
    return line(12).flex_none().w_full().px(16).py(8).border_t_1().border_color(t.divider).bg(t.panel).child(uiIcon(t, link.wrong ? "link" : "external"))
      .child(v_flex().flex_1().min_w(0).child(text(t, link.wrong ? "Only links to web pages open from here." : `Open a page of ${link.host} in your browser?`, "control", t.text).whitespace_normal())
        .child(text(t, (link.wrong ?? link.href).slice(0, 2000), "small", t.secondary).font_family(t.type.data).min_w(0).max_w("100%").whitespace_normal()))
      .when(!link.wrong, el => el.child(this.btn(t, "director-editor-link-open", "Open", cx => { cx.open_url(link.href); close(cx); }, true)))
      .child(this.btn(t, "director-editor-link-close", link.wrong ? "Close" : "Cancel", close));
  }

  closeEditor(cx) {
    if (this.discarding) return;
    if (this.dirty && !this.recovery) {
      if (Date.now() - this.armed > 3000) {
        this.armed = Date.now();
        cx.timer.after(3050, cx => cx.notify()); // the button asks nothing any more
        cx.notify();
        return;
      }
      this.discard(cx);
    } else if (this.overlay) closeOverlay(this.overlay);
  }

  // ── Find / go to line ──
  // The field is only drawn at the next render: focus now, then once more after that render.
  focusLater(cx, input) { input.focus(); cx.timer.after(60, () => input?.focus()); }

  openFind(cx, query) {
    if (!this.code || !this.findInput) return;
    const r = this.code.selected_range(), picked = this.text.slice(r.start, r.end);
    this.findOpen = true; this.gotoOpen = false; this.anchor = r.start;
    const q = typeof query === "string" ? query : picked && !picked.includes("\n") && picked.length <= 200 ? picked : null;
    if (q !== null) this.findInput.set_value(q);
    const v = this.findInput.value();
    this.findInput.set_selected_range({ start: 0, end: v.length }); // typing replaces the query
    this.search(true, cx);
    this.focusLater(cx, this.findInput);
  }

  openGoto(cx, line) {
    if (!this.code || !this.gotoInput) return;
    this.gotoOpen = true; this.findOpen = false;
    if (line !== undefined && line !== null) { this.gotoLine(String(line), cx); return; }
    this.gotoInput.set_value("");
    this.focusLater(cx, this.gotoInput);
  }

  closeBars() {
    if (!this.findOpen && !this.gotoOpen) return;
    this.findOpen = false; this.gotoOpen = false;
    this.code?.focus();
  }

  // Every match (escaped regex; `i` without case gives exact offsets, unlike toLowerCase()).
  // select: select the first match from the anchor (typing in the field); else keep the current one.
  search(select, cx) {
    const q = this.findInput?.value() ?? "";
    this.matches = [];
    if (q && this.code) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), this.caseSensitive ? "g" : "gi");
      for (let m; (m = re.exec(this.text)) && this.matches.length < MAX_MATCHES;) this.matches.push({ start: m.index, end: m.index + m[0].length });
    }
    if (!this.matches.length) { this.idx = -1; return; }
    if (select) {
      const i = this.matches.findIndex((m) => m.start >= this.anchor);
      this.pick(i === -1 ? 0 : i, cx);
    } else {
      const r = this.code.selected_range();
      this.idx = this.matches.findIndex((m) => m.start === r.start && m.end === r.end);
    }
  }

  // Next = the first match starting after the selection; previous = the last one before it. Wraps at both ends.
  step(dir, cx) {
    if (!this.code) return;
    if (!this.matches.length) { this.search(false); if (!this.matches.length) return; }
    const r = this.code.selected_range(), n = this.matches.length;
    let i;
    if (dir > 0) { i = this.matches.findIndex((m) => m.start >= r.end && !(m.start === r.start && m.end === r.end)); if (i === -1) i = 0; }
    else { i = -1; for (let k = n - 1; k >= 0; k--) if (this.matches[k].start < r.start) { i = k; break; } if (i === -1) i = n - 1; }
    this.pick(i, cx);
  }

  pick(i, cx) {
    const m = this.matches[i];
    this.idx = i; this.anchor = m.start;
    this.reveal({ start: m.start, end: m.end }, cx);
  }

  // set_selected_range scrolls the Editor as little as it can, from the LAST selection set before the render: the
  // target lands on the first or last visible line. The lines REVEAL below and above are selected one frame (~30 ms)
  // apart first, to keep context around the target; the final selection is set at once.
  reveal(r, cx) {
    this.code.set_selected_range(r); this.sel = r;
    if (!cx) return;
    const L = lineOf(this.starts, r.start), last = this.starts.length - 1, token = this.revealing = (this.revealing ?? 0) + 1;
    const steps = [Math.min(L + REVEAL, last), Math.max(L - REVEAL, 0)].map((l) => ({ start: this.starts[l], end: this.starts[l] }));
    cx.spawn(async (cx) => {
      for (const at of [...steps, r]) {
        await cx.sleep(30);
        if (token !== this.revealing || !this.code) return;
        this.code.set_selected_range(at);
      }
    });
  }

  gotoLine(raw, cx) {
    const [l, c] = String(raw).trim().split(/[:,\s]+/).map((x) => parseInt(x, 10));
    if (!this.code || !Number.isFinite(l)) return;
    const line = Math.min(Math.max(l, 1), this.starts.length) - 1;
    const start = this.starts[line], end = line + 1 < this.starts.length ? this.starts[line + 1] - 1 : this.text.length;
    const off = Math.min(start + (Number.isFinite(c) ? Math.max(c, 1) - 1 : 0), end);
    this.reveal({ start: off, end: off }, cx);
    this.gotoOpen = false;
    this.code.focus();
  }

  toggleWrap() {
    const wrap = shared(WRAP) !== true;
    setShared(WRAP, wrap);
    this.code?.set_soft_wrap(wrap);
  }

  // ── Drawing ──
  btn(t, id, text, action, primary, danger) {
    const variant = primary ? (danger ? "danger" : "primary") : "secondary";
    return button(t, this, id, text, (_e, cx) => { cx.stop_propagation(); action(cx); }, variant)
      .on_mouse_down("left", stop);
  }

  chip(t, id, text, action, on, tip) {
    return smallButton(t, this, id, text, (_e, cx) => { cx.stop_propagation(); action(cx); cx.notify(); }, "ghost")
      .text_color(on ? t.text : t.secondary).when(Boolean(on), el => el.bg(t.selected))
      .when(Boolean(tip), el => el.tooltip(tip)).on_mouse_down("left", stop);
  }

  field(t, id, state, w) {
    return div().id(id).w(w).h(32).px(8).min_w(80).flex().items_center().rounded(radius.action).border_1().border_color(t.action).bg(t.backdrop)
      .cursor_text().on_mouse_down("left", stop).child(Input.new(state).h_full().w_full().font_family(t.type.data).text_size(t.type.code).text_color(t.text));
  }

  findBar(t) {
    const n = this.matches.length, q = this.findInput.value();
    const at = this.idx >= 0 ? ` · line ${lineOf(this.starts, this.matches[this.idx].start) + 1}` : "";
    const count = !q ? "" : !n ? "No results" : `${this.idx >= 0 ? this.idx + 1 : "?"} / ${n >= MAX_MATCHES ? `${MAX_MATCHES}+` : n}${at}`;
    return h_flex().id("director-editor-find").h(48).flex_none().px(16).gap(8).items_center().bg(t.panel).border_b_1().border_color(t.divider)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.closeBars(); cx.stop_propagation(); cx.notify(); } })
      .child(this.field(t, "director-editor-find-field", this.findInput, 300))
      .child(this.chip(t, "director-editor-case", "Aa", (cx) => { this.caseSensitive = !this.caseSensitive; this.search(true, cx); }, this.caseSensitive, "Match case"))
      .child(div().min_w(150).text_size(11.5).text_color(q && !n ? t.danger : t.muted).child(count))
      .child(this.chip(t, "director-editor-prev", "↑", (cx) => this.step(-1, cx), false, "Previous (Shift+Enter)"))
      .child(this.chip(t, "director-editor-next", "↓", (cx) => this.step(1, cx), false, "Next (Enter)"))
      .child(div().flex_1())
      .child(this.chip(t, "director-editor-find-close", "✕", () => this.closeBars(), false, "Close (Esc)"));
  }

  gotoBar(t) {
    return h_flex().id("director-editor-goto").h(48).flex_none().px(16).gap(8).items_center().bg(t.panel).border_b_1().border_color(t.divider)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.closeBars(); cx.stop_propagation(); cx.notify(); } })
      .child(div().text_size(12).text_color(t.muted).child("Go to line"))
      .child(this.field(t, "director-editor-goto-field", this.gotoInput, 160))
      .child(div().text_size(11.5).text_color(t.muted).child(`1 – ${this.starts.length}`))
      .child(div().flex_1())
      .child(this.chip(t, "director-editor-goto-close", "✕", () => this.closeBars(), false, "Close (Esc)"));
  }

  statusBar(t) {
    const r = this.sel ?? { start: 0, end: 0 }, line = lineOf(this.starts, r.start);
    const sep = () => div().text_color(t.border).child("│");
    const picked = r.end - r.start, { reading } = this;
    return h_flex().id("director-editor-status").flex_none().flex_wrap().px(16).py(4).gap(8).items_center()
      .border_t_1().border_color(t.divider).bg(t.panel).text_size(12).text_color(t.secondary)
      .when(!reading, el => el.child(data(t, `Ln ${line + 1}, Col ${r.start - this.starts[line] + 1}`, 12))
        .when(picked > 0, el => el.child(data(t, `(${picked} selected)`, 12).text_color(t.muted))).child(sep()))
      .child(div().child(label(this.file, this.lang)))
      .child(sep()).child(data(t, `${this.starts.length} line${this.starts.length === 1 ? "" : "s"}`, 12))
      .child(div().flex_1())
      .child(this.chip(t, "director-editor-st-find", `Find  ${keyText("mod-f")}`, (cx) => this.command("find", null, cx), this.findOpen, reading ? "Finds in the text, in Edit" : ""))
      .child(this.chip(t, "director-editor-st-goto", `Line  ${keyText("mod-g")}`, (cx) => this.command("goto", null, cx), this.gotoOpen, reading ? "Goes to a line of the text, in Edit" : ""))
      .when(!reading, el => el.child(this.chip(t, "director-editor-st-wrap", "Wrap", () => this.toggleWrap(), shared(WRAP) === true, "Wrap long lines at the window width")));
  }

  // The file's folder: from the worktree root (prefixed with its name) when it is inside it, else from ~.
  folderOf() {
    const file = this.file || "", dir = file.slice(0, file.lastIndexOf("/") + 1), root = this.root ? `${this.root}/` : null;
    if (root && dir.startsWith(root)) return `${this.root.split("/").pop()}/${dir.slice(root.length)}`;
    return dir.startsWith(`${home()}/`) ? `~/${dir.slice(home().length + 1)}` : dir;
  }

  // Where the file lives: "main checkout", or the task of each dev working in that worktree.
  whereTags(t) {
    const list = this.worktrees || [];
    if (!this.root || !list.length) return { tags: [], working: false };
    const paths = list.map((w) => w.path);
    const root = devWorktree(this.root, paths) || this.root;
    const isMain = root === list[0].path;
    const devs = terminals().filter((x) => x.labels?.["director.role"] === "dev" && x.state === "live"
      && devWorktree(x.cwd || x.foreground?.cwd, paths) === root);
    const tags = [];
    if (isMain) tags.push(this.tag(t, "director-editor-tag-main", "main checkout", null, "The repository's main checkout"));
    for (const d of devs) {
      const st = stateOf(d), engine = d.labels?.["director.engine"];
      tags.push(this.tag(t, `director-editor-tag-${d.address}`, cut(d.labels?.["director.task"] || d.name || d.address, 32), st === "working" ? t.working : st === "blocked" ? t.attention : t.muted,
        `${d.name || d.address} · ${engine ? this.view?.engineName?.(engine) || engine : "dev"} · ${st || "no status"}`));
    }
    if (!isMain && !devs.length) {
      const w = list.find((x) => x.path === root);
      tags.push(this.tag(t, "director-editor-tag-wt", w?.branch ? w.branch.replace(/^director\//, "") : root.split("/").pop(), null, root));
    }
    return { tags, working: devs.some((d) => stateOf(d) === "working") };
  }

  tag(t, id, text, dot, tip) {
    return h_flex().id(id).gap(4).px(8).h(24).items_center().rounded(radius.action).bg(t.tile).text_size(12).text_color(t.secondary)
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(Boolean(dot), (el) => el.child(div().size(6).flex_none().rounded_full().bg(dot)))
      .child(div().min_w(0).truncate().child(text));
  }

  // One quiet word: a colour only when something waits.
  saveState(t) {
    const say = (words, color = t.muted) => text(t, words, "small", color).flex_none().role("status");
    if (this.saving) return say("Saving…");
    if (this.saveError) return say("Save failed", t.danger);
    if (this.recovery) return say("Draft", t.attention);
    if (this.conflict) return say("Disk changed", t.attention);
    if (this.missing) return say("Deleted on disk", t.attention);
    if (this.dirty) return say("Modified", t.attention);
    if (this.msg) return say(this.msg);
    return say("Saved");
  }

  render(t, cx) {
    const el = this.draw(t || directorTheme());
    if (this.directorFocus) syncControls(this, cx);
    return el;
  }

  draw(t) {
    this.nextPalette = t;
    const s = settings();
    const root = v_flex().id("director-editor").size_full().min_h(0).overflow_hidden().bg(t.backdrop).text_color(t.text)
      .font_family(t.type.ui).border_1().border_color(t.stroke);
    if (!this.findInput) return root.child(div().p(12).text_size(12.5).text_color(t.muted).child("Loading…")); // not initialised
    const path = this.file ? this.folderOf() + this.file.split("/").pop() : "";
    const armed = Date.now() - this.armed < 3000;
    const { tags, working } = this.whereTags(t);
    const banner = (text, ...btns) => h_flex().flex_none().px(16).py(12).gap(8).items_center().flex_wrap().bg(t.tile)
      .child(div().flex_1().min_w(200).text_size(12).child(text)).children(btns);
    return root
      .on_key_down((e, cx) => { const c = KEYS[e.keystroke]; if (c) { cx.stop_propagation(); this.key(c, cx, "window"); cx.notify(); } })
      .child(h_flex().flex_none().min_h(44).pl(16).pr(8).py(6).gap(12).items_center().flex_wrap().border_b_1().border_color(t.divider)
        .child(h_flex().flex_1().min_w(160).gap(8).items_center().overflow_hidden()
          .child(uiIcon(t, "file"))
          .child(data(t, path, t.type.control).min_w(80).truncate().text_ellipsis_middle().tooltip(this.file || ""))
          .children(tags))
        .when(this.canRead() && !this.recovery, el => el.child(segmented(t, this, "director-editor-view", { label: "View", value: this.reading, onChange: (reading, cx) => this.turn(reading, cx),
          options: [{ value: true, label: "Read", icon: "eye" }, { value: false, label: "Edit", icon: "code" }] }).on_mouse_down("left", stop)))
        .when(Boolean(this.code), el => el.child(this.saveState(t)))
        .when((this.dirty || this.missing) && !this.recovery, el => el.child(this.btn(t, "director-editor-save", this.saving ? "Saving…" : `Save  ${keyText("mod-s")}`, cx => this.save(cx), true)))
        .child(armed ? this.btn(t, "director-editor-close", "Close without saving?", cx => this.closeEditor(cx), true, true)
          : iconButton(t, this, "director-editor-close", uiIcon(t, "close"), "Close", (_e, cx) => { cx.stop_propagation(); this.closeEditor(cx); cx.notify(); }, { small: true }).on_mouse_down("left", stop)))
      .when(working, el => el.child(div().flex_none().px(16).py(8).text_size(13).text_color(t.attention)
        .border_b_1().border_color(t.divider).child("A dev is working in this worktree and may change this file while you edit it.")))
      .children([this.missing && "This file was deleted on disk. Save creates it again.",
        this.readonly && !this.missing && "This file is read-only. Save replaces it anyway.",
        this.linked && !this.missing && "This file has other hard links. Save separates it from them.",
        this.outside && !this.missing && `This link leads outside the project. Save changes ${this.real}.`].filter(Boolean)
        .map(text => div().flex_none().px(16).py(8).text_size(13).text_color(t.attention).border_b_1().border_color(t.divider).child(text)))
      .when(Boolean(this.saveError), el => el.child(div().flex_none().px(16).py(8).text_size(13).text_color(t.danger).child(this.saveError)))
      .when(Boolean(this.draftError), (el) => el.child(div().flex_none().p(8).text_size(12).text_color(t.danger).child(this.draftError)))
      .when(this.recovery, (el) => el.child(banner(
        (this.draft.count > 1 ? `Draft ${this.draft.at + 1} of ${this.draft.count}.` : "Unsaved draft for this file.") + (this.conflict ? " The file changed on disk." : ""),
        ...(this.draft.count > 1 ? [this.btn(t, "director-editor-next-draft", "Next draft",
          (cx) => this.open(this.file, cx, null, { draftIndex: this.draft.at + 1 }))] : []),
        this.btn(t, "director-editor-recover", "Recover draft", (cx) => { this.recovery = false; this.makePage(cx); cx.notify(); }, true),
        this.btn(t, "director-editor-discard", "Discard draft", (cx) => this.discard(cx, { file: this.file })))))
      .when(this.conflict && !this.recovery, (el) => el.child(banner("The file changed on disk (a dev or the lead?) while you were editing it.",
        this.btn(t, "director-editor-reload", "Reload (discard my changes)", (cx) => this.discard(cx, { file: this.file })),
        this.btn(t, "director-editor-force", "Overwrite with my version", (cx) => this.save(cx, true), true, true))))
      .when(Boolean(this.pending), (el) => el.child(banner(`Unsaved changes: ${this.pending?.file?.split("/").pop()} is waiting.`,
        this.btn(t, "director-editor-pend-save", "Save, then open", (cx) => this.save(cx), true),
        this.btn(t, "director-editor-pend-drop", "Discard my changes", (cx) => this.discard(cx, this.pending)),
        this.btn(t, "director-editor-pend-keep", "Stay here", (cx) => { this.pending = null; cx.notify(); }))))
      .when(Boolean(this.code && this.findOpen && this.findInput), (el) => el.child(this.findBar(t)))
      .when(Boolean(this.code && this.gotoOpen && this.gotoInput), (el) => el.child(this.gotoBar(t)))
      .child(this.recovery ? div().flex_1().min_h(0).overflow_hidden().p(16).text_size(s.font_size).text_color(t.text)
        .child(cut(this.text, 4000)) : this.discarding ? div().flex_1() : this.reading && this.canRead() ? this.readView(t) : this.code
        ? div().flex_1().min_h(0).on_mouse_down("left", stop)
            .child(Editor.new(this.code).font_family(t.type.data).text_size(s.font_size).text_color(t.text).size_full())
        : div().flex_1().p(12).text_size(12.5).text_color(this.error ? t.danger : t.muted).child(this.error || "Loading…"))
      .when(Boolean(this.reading && this.link), el => el.child(this.linkBar(t)))
      .when(Boolean(this.code && !this.recovery), (el) => el.child(this.statusBar(t)));
  }
}
