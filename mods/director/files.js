// The side panel of a Director tab (copy {space, folder, part: "files"}, pane "Inspector"). Files shows the changed files
// and their +/− lines in the main checkout or a dev's worktree, Tickets the project's tickets, Notes what is asked of the
// worktree's dev. One line at the bottom sums up the plan usage of each polled account (view.planUsage(): no poll of its own).
// The worktree menu says which dev works where (a dev's terminal cwd under a `git worktree list` path).
// Click a file to edit it in Director's editor. A click never takes the keyboard from a terminal.
// Stats: the main checkout is measured against HEAD (the empty tree before the first commit); a dev worktree from
// merge-base(HEAD, <main checkout branch>) by default (its commits plus its uncommitted work), or against HEAD.
// Untracked files count all their lines as added. Every git call is read-only (READ, see gitstat.js).
// Refresh: watch the shown worktree, poll Git every 10 s and the project ticket count every 2 s on either tab.
// While files keep changing, scans leave a pause (REST_MS, or as long as the last scan took). A change during a
// scan or a pause stays in dirtyAt, so one more scan always follows the last one.
// Must not import main.js: the view it gets is the main class's instance (devs(), folder(), space(), onScreen()).
import { avatar, button, cell, createList, emptyState, engineIcon, iconButton, initControls, line, menu, priorityIcon, progressBar, releaseControls, row, rowList, rowText, rowTitle, segmented, smallButton, statusIcon, statusName, syncControls, text, toastLayer, transition, uiIcon } from "./components.js";
import { buttonSize, devEngine, devTerminalName, radius, size } from "./director.js";
import { directorTheme } from "./theme.js";
import { div } from "gpui-kit";
import { v_flex, Input, InputState } from "gpui-base";
import { exec, props, run, settings, terminals, watchFolder } from "herdr";
import { READ, EMPTY_TREE, EMPTY_TREE_SHA256, RANK, worktreeList, parseNumstatZ, parseNameStatusZ, parseStatusZ, parseSubmodulesZ, parseCounts, totals, devWorktree, stateOf as fileState } from "./gitstat.js";
import { openEditor } from "./editor.js";
import { TicketsPart } from "./tickets.js";
import { listTickets } from "./ticket-model.js";
import { NotesPart } from "./notes.js";
import { teammate } from "./team.js";
import { SIGNED_OUT, limitName, signInTip, usageAge, usageBars, usageLimits, usageLine, usageStatus, usageTone } from "./terms.js";

const VIEW_KEY = "director.files.view";      // localStorage: { "<abs folder>": { sel, filter, base, usage } }
const PER_FOLDER = 500, TOTAL = 5000;       // "All" tree limits
const MAX_UNTRACKED = 400;                  // untracked files whose lines are counted
const MAX_ROWS = 2000;                      // rows of the "Changed" list
const POLL_MS = 10000, DEBOUNCE_MS = 300, REST_MS = 2000;
// Changes that Git does not report for the main checkout: files inside a dev's worktree and Git's own storage.
// They show only in All, in an open folder (showsInTree).
const ELSEWHERE = /^(\.director\/worktrees\/[^/]+|\.git\/objects|\.git\/worktrees\/[^/]+)\//;
const FILE_HEIGHT = 28, CHANGED = "director-files-changed", TREE = "director-files-tree";
const TABS = ["files", "tickets", "notes"];
const LIST_STATUSES = ["review", "doing", "blocked", "todo", "backlog", "done", "canceled"]; // closest to done first
const MARK = { M: "M", T: "M", A: "A", C: "A", "?": "A", D: "D", R: "R", U: "U" };

const norm = (p) => (p ?? "").replace(/\/+$/, "");
const cut = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
const base = (p) => norm(p).split("/").pop() || p;
const parent = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const real = (p) => p.replace(/^\/private\//, "/"); // macOS reports /private/tmp for /tmp
const termState = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) || null;
const thousands = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const plural = (n, word) => `${thousands(n)} ${word}${n === 1 ? "" : "s"}`;
// A changed file by what happened to it. A folder takes the color of its most severe child.
const gitColor = (state, t) => t[{ conflict: "danger", deleted: "danger", renamed: "doing", added: "working", modified: "attention" }[state]] ?? null;

// The entries of folders of root, all in one command (no .git, at most 501 each): Map path → [{ name, kind }], null for a
// folder that is gone. kind: "d" a folder, "l" a link to a folder, "f" the rest. This machine only.
const LIST = 'cd "$1" || exit; shift; for d do if [ ! -d "./$d" ]; then printf "!\\0%s\\0" "$d"; continue; fi; printf "=\\0%s\\0" "$d"; n=0; '
  + 'for p in "./$d"/* "./$d"/.[!.]* "./$d"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; '
  + 'if [ ! -d "$p" ]; then k=f; elif [ -L "$p" ]; then k=l; else k=d; fi; printf "%s\\0%s\\0" "$k" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; done; true';
async function directories(root, paths) {
  const r = await exec("sh", ["-c", LIST, "files", root, ...paths], { timeout: 10000 });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), found = new Map();
  let entries;
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [kind, name] = [fields[i], fields[i + 1]];
    if (kind === "=" || kind === "!") found.set(name, entries = kind === "=" ? [] : null);
    else entries.push({ name, dir: kind !== "f", link: kind === "l" });
  }
  return found;
}

// What Git ignores in folders [{ path, entries }], in one command: a Set of paths.
async function ignoredPaths(root, folders) {
  // Herdr's exec has no stdin option. Pass each folder as "/path" then its names, and feed Git NUL-separated
  // worktree paths. The ./ also protects names beginning with a pathspec magic colon.
  const script = `for a do case $a in /) at=./ ;; /*) at=.$a/ ;; *) printf '%s%s\\0' "$at" "$a" ;; esac; done | LC_ALL=C git ${READ.join(" ")} check-ignore --stdin -z`;
  const names = folders.flatMap(({ path, entries }) => ["/" + path, ...entries.map(e => e.name)]);
  const r = await exec("sh", ["-c", script, "files", ...names], { cwd: root, timeout: 5000 });
  // One path in a submodule and Git answers for none: then each folder is asked from the inside.
  if (/ is in submodule /.test(r.stderr) && folders.some(({ path }) => path)) {
    const each = await Promise.all(folders.map(async ({ path, entries }) => [...await ignoredPaths(root + "/" + path, [{ path: "", entries }])].map(name => path ? path + "/" + name : name)));
    return new Set(each.flat());
  }
  return new Set(r.code === 0 ? r.stdout.split("\0").filter(Boolean).map(path => path.slice(2)) : []);
}

// Walk one directory at a time without following links out of the selected worktree.
// O_EXCL decides who created the file even if a dev writes it at the same time.
const CREATE_FILE = String.raw`
import os, stat, sys
root, path = sys.argv[1:]
*parents, name = path.split("/")
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
folder = os.open(root, flags)
for part in parents:
    try:
        os.mkdir(part, dir_fd=folder)
    except FileExistsError:
        pass
    child = os.open(part, flags, dir_fd=folder)
    os.close(folder)
    folder = child
try:
    os.close(os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o666, dir_fd=folder))
except FileExistsError:
    print("file" if stat.S_ISREG(os.lstat(name, dir_fd=folder).st_mode) else "exists")
`;

// Run grep on untracked files, except symlinks: Git stores a link as one line of text, so "<link><mark>" stands for it.
// -cH counts lines, a last line without a newline included, as Git does. -lI lists the text files that are not empty.
// (Listing the binary ones with -L fails on macOS.) A file over 16 MiB is left out: it would be read whole at each scan.
// find finds them all at once, for names it is given as "./name".
const GREP = 'flags=$1 mark=$2; shift 2; for f do shift; if [ -L "$f" ]; then printf "%s%s\\n" "$f" "$mark"; else set -- "$@" "./$f"; fi; done; '
  + '[ $# -eq 0 ] || LC_ALL=C exec find "$@" -prune ! -size +16777216c -exec grep "$flags" -s "" {} +';
const listed = out => String(out ?? "").replace(/^\.\//gm, "");

export class FilesPart {
  // The progress and the reviews of the devs, from the tickets and worktrees Files (or pollDevCards) has read.
  static devCards(files) {
    const tickets = files.tickets?.error ? [] : files.tickets?.open || [];
    const progress = Object.create(null);
    for (const { status, dev, dev_instance, progress: pct, progress_at } of tickets) {
      if ((status !== "doing" && status !== "blocked") || typeof dev !== "string" || !dev
        || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
      // One dev can have several tickets. Show its most recent report.
      const at = typeof progress_at === "string" ? Date.parse(progress_at) : NaN;
      if (!progress[dev] || at > (progress[dev].at ?? -Infinity))
        progress[dev] = { dev, dev_instance, pct, at: Number.isFinite(at) ? at : null };
    }
    const reviews = tickets.filter((t) => t.status === "review" && typeof t.dev === "string" && t.dev
      && typeof t.title === "string" && /^T-\d+$/.test(t.id));
    if (!reviews.length) return { progress, reviews: [] };
    const branches = new Set(files.worktrees.slice(1).map((w) => w.branch));
    const cards = reviews.map(({ id, title, dev, dev_instance, dev_number }) =>
      ({ id, title, dev, dev_instance, dev_number, branch: `director/${dev}` }))
      .filter((card) => branches.has(card.branch));
    return { progress, reviews: cards };
  }

  constructor(view) {
    this.view = view;
    this.worktrees = []; this.mainPath = null; this.sel = null;
    this.filter = "changed"; this.baseMode = "branch"; this.tab = "files";
    this.stats = null;
    this.entries = new Map(); this.folders = new Set(); this.treeRoot = null;
    this.ignored = new Map();
    this.dirtyAt = this.restUntil = 0;
  }

  get showTickets() { return this.tab === "tickets"; }

  init(cx) {
    initControls(this, cx, [], true);
    for (const id of [CHANGED, TREE]) createList(this, id);
    this.folded = new Set();
    this.ready = true;
    this.tabKey = `director.files.tab.${this.view.space()?.id || props()?.space || this.view.folder()}`;
    const tab = localStorage.getItem(this.tabKey);
    this.tab = TABS.includes(tab) ? tab : "files";
    this.loadView();
    if (!this.followReview(cx)) this.refresh(cx);
    cx.timer.every(500, (cx) => {
      if (this.closed) return;
      const on = this.view.onScreen(), back = on && this.wasOff;
      this.wasOff = !on;
      if (!on) { this.cancelWatch(); return; }
      const usage = JSON.stringify([this.view.planUsage?.(), this.view.cockpit?.refreshPlans]); // the main copy's poll, every 4 s
      if (usage !== this.usageSig) { this.usageSig = usage; cx.notify(); }
      if (this.followReview(cx)) return;
      if (this.fromFiles && !this.tickets?.form && !this.tickets?.saving) {
        this.switchTab("files", cx);
        return;
      }
      this.tickets?.poll(cx);
      this.syncNotes(cx);
      const now = Date.now(), changed = this.dirtyAt && now - this.dirtyAt >= DEBOUNCE_MS && now >= this.restUntil;
      if (back || (!this.loading && (changed || now - this.lastAt >= POLL_MS))) { this.refresh(cx); return; }
      if (this.local && this.tab === "files") return;
      const sig = this.devSig(); // Follow devs even when tickets.json hasn't changed.
      if (sig !== this.sig) { this.sig = sig; cx.notify(); }
    });
  }

  async close() {
    this.closed = true;
    this.notesPart?.close();
    this.endFile();
    if (this.directorFocus) releaseControls(this);
    const state = this.view.reviewState();
    if (state?.files === this) delete state.files;
    this.tickets?.close();
    this.cancelWatch();
  }

  followReview(cx) {
    const state = this.view.reviewState();
    if (!state) return false;
    state.files = this;
    // Follow a newly displayed live terminal once. A manual checkout choice then sticks.
    const address = this.view.shownDev?.(), changed = address !== this.shown;
    this.shown = address;
    if (!state.branch) {
      if (!address || !changed || this.tickets?.form || this.tickets?.saving || this.newFile) return false;
      const dev = this.devs().find(d => d.address === address);
      const path = devWorktree(dev?.cwd || dev?.foreground?.cwd, this.worktrees);
      if (!path) { this.shown = null; return false; }
      this.select(path, cx);
      return true;
    }
    this.reviewBranch = state.branch;
    delete state.branch;
    if (this.tab !== "files") this.switchTab("files", cx);
    else this.refresh(cx);
    return true;
  }

  switchTab(tab, cx) {
    if (tab === this.tab) return;
    this.endFile();
    this.fromFiles = false;
    this.tab = tab;
    localStorage.setItem(this.tabKey, tab);
    this.cancelWatch();
    if (tab !== "tickets") this.tickets?.blurForm(cx);
    this.syncNotes(cx);
    // The checkout is already known while a potentially slow diff is still running.
    if (tab === "tickets" && this.tickets) this.tickets.poll(cx);
    else if (tab !== "notes" || !this.worktrees.length) this.refresh(cx);
    cx.notify();
  }

  // The notes of the selected worktree's dev. The field needs a focus handle, so never call this from a render.
  notesTarget() {
    const w = this.worktrees.find(x => x.path === this.sel), slug = w && this.inspectorAgent(w)?.slug, folder = this.tickets?.root;
    return folder && slug && /^[a-z0-9_-]+$/.test(slug) ? { folder, slug } : null;
  }
  syncNotes(cx) {
    if (this.closed || this.tab !== "notes") return;
    const target = this.notesTarget();
    if (target ? !this.notesPart?.is(target) : this.notesPart) {
      this.notesPart?.close();
      this.notesPart = target && new NotesPart(this, target);
      cx.notify();
    }
    this.notesPart?.poll(cx);
  }

  // ── Saved view (per project): selected worktree, filter, base ──
  loadView() {
    this.endFile();
    const all = Object.create(null);
    try { Object.assign(all, JSON.parse(localStorage.getItem(VIEW_KEY) || "{}")); } catch {}
    const v = all[this.view.folder()] || {};
    this.sel = typeof v.sel === "string" ? v.sel : null;
    this.filter = v.filter === "all" ? "all" : "changed";
    this.baseMode = v.base === "head" ? "head" : "branch";
    this.usageOpen = v.usage === true;
  }
  saveView() {
    const all = Object.create(null);
    try { Object.assign(all, JSON.parse(localStorage.getItem(VIEW_KEY) || "{}")); } catch {}
    all[this.view.folder()] = { sel: this.sel, filter: this.filter, base: this.baseMode, ...(this.usageOpen ? { usage: true } : {}) };
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  }
  select(path, cx) {
    this.reviewBranch = null;
    if (path !== this.sel) {
      this.endFile();
      this.sel = path; this.stats = null; this.error = null; this.saveView();
      if (!this.showTickets) this.refresh(cx);
    }
    if (this.showTickets) this.switchTab("files", cx);
    this.syncNotes(cx);
    cx.notify();
  }
  collapse() {
    // Let the bar remember the native pane closure, just as when using Herdr's close control.
    // Never close the focused pane implicitly or guess between two copies.
    if (props()?.overlay || this.tickets?.form || this.tickets?.saving || this.newFile || !this.view.onScreen()) return;
    const matches = this.view.inTab().filter(p => this.view.filesOf([p]));
    if (matches.length !== 1 || !matches[0].pane) return;
    // The bar also gives the lead its half of the room.
    if (!this.view.cockpit?.hideFiles?.()) run("pane.close", { pane: matches[0].pane });
  }
  setFilter(f, cx) {
    if (f !== this.filter) { this.filter = f; this.saveView(); if (f === "all") this.refresh(cx); }
    cx.notify();
  }
  showUsage(on, cx) {
    if (this.usageOpen === on) return;
    this.usageOpen = on; this.saveView();
    cx.notify();
  }
  setBase(m, cx) {
    if (m !== this.baseMode) { this.baseMode = m; this.stats = null; this.saveView(); this.refresh(cx); }
    cx.notify();
  }

  devs() {
    try {
      const all = terminals();
      // In a linked worktree, devs carry the main checkout's project label.
      if (this.showTickets && this.tickets && this.tickets.root !== this.view.folder())
        return all.filter((d) => d.state === "live" && d.labels?.["director.role"] === "dev"
          && norm(d.labels["director.project"]) === this.tickets.root);
      return this.view.devs(all);
    } catch { return []; }
  }
  devSig() {
    return TicketsPart.devSig(this.devs());
  }

  // ── Watch the selected worktree while Files is visible. ──
  watch(root, cx) {
    if (this.watching?.root === root) return;
    this.cancelWatch();
    const w = this.watching = { root };
    cx.spawn(async (cx) => {
      while (this.watching === w && !this.closed) {
        try {
          w.pending = watchFolder(root);
          const paths = await w.pending;
          if (this.watching !== w) return;
          const inside = real(root) + "/";
          const matters = (p) => !p.startsWith(inside) || !ELSEWHERE.test(p.slice(inside.length)) || this.showsInTree(root, p.slice(inside.length));
          if (paths.some((p) => matters(real(p)))) this.dirtyAt ||= Date.now();
        } catch {
          if (this.watching !== w) return;
          await cx.sleep(60000); // missing or too big to watch: the timer polls meanwhile
        }
      }
    });
  }
  // Whether a change at rel can add or remove a row of All: it is in an open folder, is one, or holds one.
  showsInTree(root, rel) {
    if (this.filter !== "all" || this.treeRoot !== root) return false;
    return this.folders.has(parent(rel)) || [...this.folders].some((f) => f === rel || f.startsWith(`${rel}/`));
  }
  cancelWatch() {
    this.watching?.pending?.cancel();
    this.watching = null;
    this.dirtyAt = 0;
  }

  // ── Refresh: worktrees, then the stats of the selected one ──
  refresh(cx) {
    if (this.closed) return;
    if (this.loading) { this.again = true; return; }
    this.loading = true; this.again = false; this.dirtyAt = 0; this.lastAt = Date.now();
    const folder = this.view.folder();
    cx.spawn(async (cx) => {
      try {
        const { wt, list } = await worktreeList(exec, folder);
        if (this.closed) return;
        // Git lists the main checkout first, even when the space itself is inside a linked worktree.
        const main = list[0];
        this.worktrees = list; this.mainPath = main?.path || null;
        this.local = wt.code !== 0 && /not a git repository/i.test(wt.stderr);
        const project = this.local ? folder : this.mainPath;
        if (!project) {
          this.endFile();
          this.cancelWatch();
          // A failed worktree lookup shouldn't discard a draft for the known checkout.
          if (!this.tickets?.form) { this.tickets?.close(); this.tickets = null; }
          // Keep the saved selection until a successful lookup can validate it.
          this.stats = null;
          this.error = wt.code === 0 ? "No worktree" : cut(wt.stderr.trim(), 200) || "git worktree list failed";
          return;
        }
        this.error = null;
        if (this.tickets?.root !== project) {
          this.tickets?.close();
          this.tickets = new TicketsPart(project, { owner: this.view });
        }
        if (this.view.onScreen()) this.tickets.poll(cx);
        if (this.reviewBranch) {
          const target = list.find((w) => w !== main && w.branch === this.reviewBranch);
          if (target) { this.sel = target.path; this.stats = null; this.saveView(); cx.notify(); }
          this.reviewBranch = null;
        }
        if (!list.some((w) => w.path === this.sel)) this.sel = devWorktree(folder, list) || project;
        if (this.newFile && (this.local || this.newFile.root !== this.sel)) this.endFile();
        if (this.local) this.stats = null;
        if (this.tab !== "files") return;
        if (this.local) { this.cancelWatch(); this.ignored.clear(); await this.loadTree(folder, cx); return; }
        const root = this.sel;
        this.watch(root, cx);
        const mode = this.baseMode, stats = await this.measure(root, main);
        if (this.closed || this.tab !== "files") return;
        if (this.sel !== root || mode !== this.baseMode) { this.again = true; return; }
        this.stats = stats; this.error = stats.error || null;
        if (this.filter === "all") await this.loadTree(root, cx);
      } catch (e) {
        if (!this.closed) this.error = (this.stats ? "Showing the last list read. " : "") + cut(String(e?.message ?? e), 200);
      } finally {
        this.loading = false;
        this.restUntil = Date.now() + Math.max(REST_MS, Date.now() - this.lastAt);
        if (!this.closed) { cx.notify(); if (this.again) this.refresh(cx); }
      }
    });
  }

  async measure(root, main) {
    const git = (args) => exec("git", [...READ, ...args], { cwd: root, timeout: 20000 });
    const isMain = root === main?.path, head = this.worktrees.find(w => w.path === root)?.head || "";
    let against = head, label;
    if (/^0*$/.test(head)) { // all zeros before the first commit, as long as the names of this repository
      label = "No commits yet: every file is new";
      against = head.length === 64 ? EMPTY_TREE_SHA256 : EMPTY_TREE;
    }
    else if (isMain || this.baseMode === "head") label = "Uncommitted changes (vs HEAD)";
    else {
      const name = main?.branch || main?.head?.slice(0, 7) || "main", key = `${head} ${main?.head}`;
      // Two commits always have the same fork: ask again only when one of them moved.
      if (this.fork?.key !== key) {
        const mb = await git(["merge-base", head, main?.head]);
        this.fork = mb.code === 0 && mb.stdout.trim() ? { key, at: mb.stdout.trim() } : null;
      }
      if (this.fork) { against = this.fork.at; label = `Since ${name}: its commits and uncommitted work`; }
      else label = `No common history with ${name}: uncommitted changes only`;
    }
    const [ns, st, us] = await Promise.all([
      git(["diff", "--numstat", "-z", "-M", against, "--"]),
      git(["diff", "--raw", "--abbrev=4", "-z", "-M", against, "--"]),
      git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    ]);
    if (ns.code !== 0) return { root, label, items: [], error: cut(ns.stderr.trim(), 200) || "git diff failed" };
    // exec() keeps the first 8 MiB and reports success: drop the half record and say that files are missing.
    let partial = false;
    for (const r of [ns, st, us]) {
      const end = r.stdout.lastIndexOf("\0") + 1;
      if (r.code === 0 && (end < r.stdout.length || end >= 8 << 20)) { partial = true; r.stdout = r.stdout.slice(0, end); }
    }
    const lines = parseNumstatZ(ns.stdout);
    const codes = st.code === 0 ? parseNameStatusZ(st.stdout) : Object.create(null);
    const status = us.code === 0 ? parseStatusZ(us.stdout) : { untracked: [], conflicts: [] };
    const items = new Map();
    // numstat compares contents: a name-status entry it leaves out only had its stat info change, and is dropped.
    for (const [rel, v] of Object.entries(lines)) items.set(rel, { rel, code: codes[rel] || (v.from ? "R" : "M"), ...v });
    for (const rel of status.conflicts) { const it = items.get(rel); if (it) it.code = "U"; else items.set(rel, { rel, code: "U" }); }
    const untracked = status.untracked.filter((rel) => !items.has(rel));
    const counted = untracked.slice(0, MAX_UNTRACKED);
    let counts = Object.create(null), binary = new Set();
    if (counted.length) {
      const grep = (flags, mark) => exec("sh", ["-c", GREP, "files", flags, mark, ...counted], { cwd: root, timeout: 10000 }).catch(() => null);
      const [c, l] = await Promise.all([grep("-cH", ":1"), grep("-lI", "")]);
      counts = parseCounts(listed(c?.stdout));
      const text = l && l.code >= 0 && l.code <= 2 && new Set(listed(l.stdout).split("\n")); // else stopped before the end
      binary = new Set(text ? counted.filter((rel) => counts[rel] > 0 && !text.has(rel)) : []);
    }
    for (const rel of untracked) {
      const n = counts[rel];
      items.set(rel, { rel, code: "?", ...(n == null ? {} : binary.has(rel) ? { bin: true } : { a: n, d: 0 }) });
    }
    // Another repository: a changed submodule, or an untracked folder with its own .git ("<rel>/").
    for (const rel of st.code === 0 ? parseSubmodulesZ(st.stdout) : []) if (items.has(rel)) items.get(rel).dir = true;
    for (const rel of untracked) if (rel.endsWith("/")) items.get(rel).dir = true;
    const list = [...items.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const dirLines = Object.create(null), dirStates = Object.create(null);
    for (const it of list) {
      const state = fileState(it.code);
      for (let dir = parent(it.rel); dir; dir = parent(dir)) {
        if (!it.bin && (it.a || it.d)) { const d = dirLines[dir] ??= { a: 0, d: 0 }; d.a += it.a || 0; d.d += it.d || 0; }
        if ((RANK[dirStates[dir]] ?? 0) < RANK[state]) dirStates[dir] = state;
      }
    }
    const sum = totals(list);
    const unread = us.code === 0 ? null : cut(us.stderr?.trim(), 200) || "git status failed";
    return { root, label, isMain, unread, items: list, byRel: new Map(list.map((it) => [it.rel, it])), dirLines, dirStates, sum, partial,
      uncounted: untracked.filter(rel => counts[rel] == null && !rel.endsWith("/")).length };
  }

  // ── "All": a lazy tree of the selected worktree ──
  resetTree(root) {
    if (this.treeRoot === root) return;
    this.treeRowsCache = this.selected = this.reveal = null;
    this.directorLists.get(TREE).cursor = null;
    this.treeRoot = root; this.entries = new Map(); this.folders = new Set();
    this.ignored.clear();
  }
  async loadTree(root, cx) {
    this.resetTree(root);
    this.limited = false;
    await this.loadFolders(["", ...this.folders], root, cx);
    if (this.reveal && !this.closed && this.treeRoot === root) {
      this.treeRowsCache = this.treeRows("", 0, []);
      const index = this.treeRowsCache.findIndex(row => row.path === this.reveal);
      if (index >= 0) {
        const list = this.directorLists.get(TREE);
        list.cursor = "f" + this.reveal;
        list.scroll.scroll_to_item(index, "center");
        this.reveal = null;
      }
    }
  }
  async loadFolders(paths, root, cx) {
    const found = await directories(root, paths);
    if (this.closed || this.tab !== "files" || this.treeRoot !== root) return;
    this.treeRowsCache = null;
    const read = [];
    for (const path of paths) {
      const all = found.get(path);
      if (path && !this.folders.has(path)) continue; // closed meanwhile
      if (!all) {
        if (!path) throw new Error("Cannot list this folder");
        this.folders.delete(path); this.entries.delete(path); this.ignored.delete(path);
        continue;
      }
      let used = 0;
      for (const [other, { length }] of this.entries) if (other !== path) used += length;
      const entries = all.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used)))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      this.entries.set(path, entries);
      if (all.length > entries.length) this.limited = true;
      read.push({ path, entries });
    }
    if (!this.local) this.checkIgnored(read, root, cx);
  }
  // Git refuses a path that goes through a link.
  throughLink(path) {
    for (; path; path = parent(path)) if (this.entries.get(parent(path))?.some(e => e.link && e.name === base(path))) return true;
    return false;
  }
  checkIgnored(folders, root, cx) {
    // Keep the last result visible through a refresh. Only the Git check waits for parents.
    let asked;
    const ask = () => asked ??= ignoredPaths(root, folders.filter(({ path, entries }) => entries.length && !this.throughLink(path))).catch(() => new Set());
    for (const { path, entries } of folders) {
      const above = path && this.ignored.get(parent(path)), previous = this.ignored.get(path)?.names ?? new Set();
      const batch = { names: previous, ready: (async () => {
        if (above && (await above.ready).has(base(path))) return new Set(entries.map(e => e.name));
        if (!entries.length) return new Set();
        const paths = await ask(), at = path ? path + "/" : "";
        return new Set(entries.map(e => e.name).filter(name => paths.has(at + name)));
      })() };
      this.ignored.set(path, batch);
      cx.spawn(async cx => {
        const names = await batch.ready;
        if (this.closed || this.ignored.get(path) !== batch) return;
        batch.names = names;
        if (entries.some(e => previous.has(e.name) !== names.has(e.name))) cx.notify();
      });
    }
  }
  toggleFolder(path, cx) {
    this.treeRowsCache = null;
    this.reveal = null;
    this.selected = this.folders.has(path) ? parent(path) : path;
    if (this.folders.has(path)) {
      for (const f of [...this.folders]) if (f === path || f.startsWith(`${path}/`)) {
        this.folders.delete(f); this.entries.delete(f); this.ignored.delete(f);
      }
    } else {
      this.folders.add(path);
      const root = this.treeRoot;
      cx.spawn(async (cx) => {
        try { await this.loadFolders([path], root, cx); } catch (e) { this.error = `${path} cannot be listed: ${cut(String(e?.message ?? e), 200)}`; }
        cx.notify();
      });
    }
    cx.notify();
  }

  open(rel) {
    if (!this.sel) return;
    if (this.treeRoot === this.sel) this.selected = rel;
    openEditor(`${this.sel}/${rel}`, { space: (props() || {}).space, folder: this.view.folder(), root: this.sel });
  }

  // ── New file ──
  endFile() {
    const form = this.newFile;
    if (!form) return;
    this.newFile = null;
    form.input.blur();
    form.input.release();
  }

  beginFile(cx) {
    if (this.newFile) return this.newFile.input.focus();
    const selected = this.filter === "all" && this.treeRoot === this.sel ? this.selected || "" : "";
    const dir = this.folders.has(selected) ? selected : parent(selected);
    const value = dir && this.folders.has(dir) ? dir + "/" : "";
    const input = InputState.new({ placeholder: "path/to/name.ext", value });
    const form = this.newFile = { root: this.sel, input };
    input.set_selected_range({ start: value.length, end: value.length });
    input.on("change", (_e, cx) => { form.error = form.existing = null; cx.notify(); });
    input.on("submit", (_e, cx) => this.submitFile(form, cx));
    input.on("blur", (_e, cx) => { if (this.newFile === form) { this.endFile(); cx.notify(); } });
    input.focus();
    cx.notify();
  }

  submitFile(form, cx) {
    if (this.newFile !== form || form.root !== this.sel || form.busy) return;
    const rel = form.input.value().trim();
    if (!rel || rel.includes("\0") || /^(?:[a-z]:[\\/]|\\\\)/i.test(rel)
      || rel.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) {
      form.error = "Enter a relative file path without .. or .git";
      cx.notify(); return;
    }
    form.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", ["-I", "-c", CREATE_FILE, form.root, rel], { timeout: 5000 });
        if (this.newFile !== form || form.root !== this.sel) return;
        if (r.code !== 0) throw new Error(r.stderr?.trim().split("\n").pop() || "Cannot create file");
        if (r.stdout.trim()) {
          form.error = "Already exists";
          if (r.stdout.trim() === "file") form.existing = rel;
        } else {
          this.endFile();
          this.resetTree(form.root);
          const dirs = [];
          for (let dir = parent(rel); dir; dir = parent(dir)) dirs.push(dir);
          for (const dir of dirs.reverse()) this.folders.add(dir);
          this.reveal = rel;
          this.filter = "all"; this.saveView(); this.refresh(cx);
          this.open(rel);
        }
      } catch (e) { form.error = cut(String(e?.message ?? e), 200); }
      finally { form.busy = false; if (!this.closed) cx.notify(); }
    });
  }

  newFileRow(t, form, warnings) {
    return v_flex().id("director-files-new-row").flex_none().px(12).py(4).gap(4)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.endFile(); cx.notify(); }
      })
      .on_mouse_down_out((_e, cx) => { this.endFile(); cx.notify(); })
      .children(warnings.map(words => text(t, words, "small", t.attention).whitespace_normal()))
      .child(line(0).h(size.input).px(7).rounded(radius.action).bg(t.tile).border_2().border_color(form.error ? t.danger : t.action)
        .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(form.input).h_full().w_full().font_family(t.type.data).text_size(t.type.code).text_color(t.text).accessibility_label("Path of the new file")))
      .when(Boolean(form.error), el => el.child(line(8).child(text(t, form.error, "small", t.danger).flex_1().min_w(0).whitespace_normal())
        .when(Boolean(form.existing), el => el.child(smallButton(t, this, "director-files-open-existing", "Open", (_, cx) => {
          if (form === this.newFile) { this.endFile(); this.open(form.existing); cx.notify(); }
        }, "ghost", null, { tip: form.existing }).on_mouse_down("left", (_e, cx) => cx.stop_propagation())))));
  }

  // ── Drawing ──
  counts(t, v) {
    if (!v || (!v.bin && !v.a && !v.d)) return null;
    if (v.bin) return rowText(t, "binary").flex_none();
    return line(6).flex_none().when(v.a != null, el => el.child(rowText(t, `+${thousands(v.a)}`, t.working)))
      .when(v.d != null, el => el.child(rowText(t, `−${thousands(v.d)}`, t.danger)));
  }

  devTag(d, live = TicketsPart.liveDevs(this.tickets?.root || this.mainPath, [d])) {
    const st = termState(d), eng = devEngine(d, this.view.statusOf?.(d.address));
    const slug = d.labels?.["director.slug"];
    const tickets = this.tickets?.error ? [] : (this.tickets?.open || []).filter(ticket =>
      TicketsPart.matchDev(ticket, live)?.address === d.address);
    const task = d.labels?.["director.task"];
    const number = TicketsPart.devNumber(d.labels?.["director.number"])
      ?? tickets.map((ticket) => TicketsPart.devNumber(ticket.dev_number)).find(Boolean);
    const member = teammate(this.tickets?.root || this.mainPath, d.labels?.["director.member"]);
    const name = member?.name || (number ? `Dev #${number}` : d.name || slug || d.address);
    const identity = slug && name !== devTerminalName(slug) && name !== slug ? `${name} · ${slug}` : name;
    const state = st === "blocked" ? "waiting" : ["working", "idle", "done"].includes(st) ? st === "done" ? "idle" : st : st || "unknown";
    const lines = [`${identity} · ${eng ? this.view.engineName(eng) : "Unknown engine"} · ${statusName(state)}`];
    if (task && task !== slug && !tickets.some((ticket) => ticket.title === task)) lines.push(task);
    for (const ticket of tickets) lines.push(`${ticket.id} · ${ticket.title}`);
    return { state, engine: eng, member, tip: lines.join("\n"), name, number, tickets, address: d.address,
      slug: slug && live.get(slug)?.address === d.address ? slug : null };
  }

  // Follow the selected terminal when several share a checkout. A stopped review may
  // still own its branch, but never borrow its number for a replacement terminal.
  inspectorAgent(w, tags = this.worktreeTags().get(w.path) || []) {
    const tag = tags.find(tag => tag.address === this.shown) || tags[0];
    const ticket = tag ? tag.tickets[0] : !this.tickets?.error && w.path !== this.mainPath
      && this.tickets?.open?.find(item => item.status === "review" && item.dev && w.branch === `director/${item.dev}`);
    if (!tag && !ticket) return null;
    return { tag, ticket, number: tag ? tag.number : TicketsPart.devNumber(ticket.dev_number),
      slug: tag ? tag.slug : ticket.dev };
  }

  openTicket(ticket, path, cx) {
    if (this.sel !== path || !this.tickets || this.tickets.error || this.tickets.saving || this.tickets.form) return;
    const current = this.tickets.open?.find(item => item.id === ticket.id);
    if (!current) return;
    this.switchTab("tickets", cx);
    this.tickets.startForm(current, cx);
    this.fromFiles = true;
  }

  worktreeName(w) {
    return w.path === this.mainPath ? w.branch || w.head?.slice(0, 7) || "detached"
      : w.branch ? w.branch.replace(/^director\//, "") : base(w.path);
  }

  worktreeTags() {
    const paths = this.worktrees.map((w) => w.path), byWt = new Map();
    const devs = this.devs(), live = TicketsPart.liveDevs(this.tickets?.root || this.mainPath, devs);
    for (const d of devs) {
      const p = devWorktree(d.cwd || d.foreground?.cwd, paths);
      if (p) { if (!byWt.has(p)) byWt.set(p, []); byWt.get(p).push(this.devTag(d, live)); }
    }
    return byWt;
  }

  // Every worktree with its dev and state, the main checkout and the busy ones first. Then what a worktree is compared with.
  worktreeItems(byWt) {
    const main = this.worktrees.find(w => w.path === this.mainPath), rank = w => w === main ? 0 : byWt.has(w.path) ? 1 : 2;
    const items = [...this.worktrees].sort((a, b) => rank(a) - rank(b)).map(w => {
      const tags = byWt.get(w.path) || [], tag = tags[0];
      return { id: w.path, label: this.worktreeName(w), checked: w.path === this.sel, icon: tag ? t => statusIcon(t, tag.state) : "branch",
        hint: tag ? `${tag.name}${tags.length > 1 ? ` +${tags.length - 1}` : ""} · ${statusName(tag.state)}` : w === main ? "Main checkout" : "",
        keywords: tags.flatMap(tag => [tag.name, ...tag.tickets.map(ticket => ticket.id)]).join(" "),
        tip: [w.path, w.branch ? `Branch ${w.branch}` : w.detached ? "Detached HEAD" : "", ...tags.map(tag => tag.tip)].filter(Boolean).join("\n"),
        run: cx => this.select(w.path, cx) };
    });
    if (this.tab === "files" && this.sel !== this.mainPath) items.push("-",
      { id: "base-branch", label: `Since ${cut(main?.branch || "main", 18)}`, icon: "branch", checked: this.baseMode === "branch",
        tip: `Its commits and its uncommitted work, from where it left ${main?.branch || "main"}`, run: cx => this.setBase("branch", cx) },
      { id: "base-head", label: "Uncommitted", icon: "file", checked: this.baseMode === "head", tip: "Only the changes not committed yet", run: cx => this.setBase("head", cx) });
    return [...items, "-", { id: "refresh", label: this.loading ? "Refreshing…" : "Refresh", icon: "clock", disabled: this.loading,
      run: cx => { this.tickets?.refresh(cx); this.refresh(cx); } }];
  }
  worktreeLine(t, w, byWt, ...right) {
    const name = this.worktreeName(w);
    return line(8).flex_none().w_full().h(size.filterBar + 4).px(8)
      .child(div().flex_1().min_w(0).child(menu(t, this, "director-files-worktree", { quiet: true, label: "Worktree", fill: true, width: 300, items: () => this.worktreeItems(byWt),
        trigger: (toggle, open) => button(t, this, "director-files-worktree", "", toggle, "ghost", null, { quiet: true, tip: `${w.path}\nBranch ${w.branch || "detached"}` })
          .w_full().px(6).justify_start().when(open, el => el.bg(t.selected)).accessibility_label(`Worktree: ${name}`)
          .child(uiIcon(t, "branch", buttonSize.smallIcon, t.secondary)).child(text(t, name, "control", t.text).min_w(0).truncate()).child(uiIcon(t, "chevron-down", 12, t.muted)) })))
      .children(right);
  }

  // Whose worktree it is, and its ticket.
  devLine(t, w, { tag, ticket }) {
    const busy = this.tickets?.form || this.tickets?.saving, member = tag?.member || teammate(this.tickets?.root, ticket?.member);
    const open = ticket && !busy ? (_, cx) => this.openTicket(ticket, w.path, cx) : null;
    const state = tag?.state ?? "review";
    return row(t, this, "director-files-ticket", { height: size.compactRow, onOpen: open, label: ticket && `Open ${ticket.id}: ${ticket.title}` })
      .child(cell(16, "center").child(statusIcon(t, state === "idle" && ticket?.status === "review" ? "review" : state, { pct: ticket?.progress })))
      .child(cell(20, "center").child(member ? avatar(t, member, 20) : tag?.engine ? engineIcon(t, tag.engine, 16, t.secondary) : uiIcon(t, "team", 16, t.secondary)))
      .child(rowTitle(t, ticket?.title || tag.name).font_normal().tooltip(tag?.tip || ticket.title))
      .child(rowText(t, ticket ? ticket.id : statusName(state)).flex_none());
  }

  fileRow(t, it) {
    const color = gitColor(fileState(it.code), t) || t.muted, deleted = it.code === "D", folder = parent(norm(it.rel)), nums = this.counts(t, it);
    const tip = deleted ? `${it.rel} · Deleted` : it.dir ? `${it.rel} · Another Git repository` : it.from ? `${it.rel}\nRenamed from ${it.from}` : it.rel;
    return [cell(16, "center").child(uiIcon(t, it.dir ? "folder" : "file", 14, t.muted)),
      line(6).flex_1().min_w(0).overflow_hidden().tooltip(tip)
        .child(text(t, base(it.rel), "control", deleted ? t.muted : t.text).min_w(0).truncate().when(deleted, el => el.line_through()))
        .when(folder, el => el.child(rowText(t, folder).flex_1().min_w(24).text_ellipsis_middle())),
      nums, cell(14, "center").child(rowText(t, MARK[it.code] || it.code, color))];
  }

  // Cache the flattened paths until a folder changes, then build only the visible rows with the current theme and Git snapshot.
  treeRows(prefix, depth, out) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      out.push({ id: (entry.dir ? "d" : "f") + path, path, entry, depth, open });
      if (entry.dir && open) this.treeRows(path, depth + 1, out);
    }
    return out;
  }

  treeRow(t, { path, entry, depth, open }, S) {
    const ignored = this.ignored.get(parent(path))?.names.has(entry.name);
    const it = entry.dir ? null : S?.byRel?.get(path);
    const state = entry.dir ? S?.dirStates?.[path] : it ? fileState(it.code) : null;
    const color = ignored ? t.muted : gitColor(state, t) || t.text, nums = this.counts(t, entry.dir ? S?.dirLines?.[path] : it);
    return [div().flex_none().w(depth * 12 - (depth ? 8 : 0)),
      cell(16, "center").child(entry.dir ? uiIcon(t, open ? "chevron-down" : "chevron-right", 12, t.muted) : uiIcon(t, "file", 14, t.muted)),
      text(t, entry.name, "control", color).flex_1().min_w(0).truncate().when(ignored, el => el.opacity(0.7).tooltip("Ignored by Git")),
      nums && line(0).flex_none().when(entry.dir, el => el.opacity(0.7)).child(nums),
      it && cell(14, "center").child(rowText(t, MARK[it.code] || it.code, color))];
  }

  fileList(t, tree, S, items) {
    const root = this.sel;
    return rowList(t, this, tree ? TREE : CHANGED, { items, height: FILE_HEIGHT, label: tree ? "Files" : "Changed files",
      row: item => tree ? this.treeRow(t, item, S) : this.fileRow(t, item.it),
      onOpen: (id, cx) => {
        if (root !== this.sel || (!this.local && !this.mainPath)) return;
        if (id[0] === "f") this.open(id.slice(1));
        else if (id[0] === "d" && this.treeRoot === root) this.toggleFolder(id.slice(1), cx);
      } });
  }

  header(t, editing) {
    const count = this.tickets?.error ? null : this.tickets?.open?.length;
    return line(8).id("director-files-header").w_full().h(size.paneHeader).flex_none().overflow_hidden().px(8).border_b_1().border_color(t.divider)
      // In a narrow column the tabs scroll, and the button that closes it stays on screen.
      .child(line(0).id("director-files-tabs").flex_1().min_w(0).overflow_x_scroll().child(segmented(t, this, "director-files-tab", { label: "Inspector", value: this.tab, onChange: (tab, cx) => this.switchTab(tab, cx),
        options: [{ value: "files", label: "Files" }, { value: "tickets", label: !count ? "Tickets" : `Tickets ${count}`, tip: this.tickets?.error || null }, { value: "notes", label: "Notes" }] })))
      .when(!props()?.overlay && !editing && !this.newFile, el => el.child(iconButton(t, this, "director-files-collapse", uiIcon(t, "close"),
        "Hide the Inspector. The panel icon of Dev team shows it again", () => this.collapse(), { quiet: true })));
  }

  // The branch and list share one transition. Never pair a new checkout with stale rows.
  render(t = directorTheme(), cx) {
    const editing = this.showTickets && (this.tickets?.form || this.tickets?.saving);
    const root = v_flex().id("director-files").size_full().min_h(0).overflow_hidden().bg(t.panel).text_color(t.text).font_family(t.type.ui);
    if (!this.ready) return root;
    const w = this.worktrees.find(x => x.path === this.sel);
    const pending = w && this.tab === "files" && !this.stats && this.loading;
    const body = v_flex().id("director-files-inspection").flex_1().min_h(0).overflow_hidden().opacity(pending && !t.reducedMotion ? 0.65 : 1).child(this.header(t, editing));
    if (this.showTickets && this.tickets) this.renderTickets(body, t, editing);
    else if (this.tab === "notes") this.renderNotes(body, t, w);
    else this.renderFiles(body, t, w);
    root.child(transition(t, body, "opacity", "view")).when(!editing, el => el.child(this.usageCard(t)));
    syncControls(this, cx);
    if (this.tickets) syncControls(this.tickets, cx);
    return root;
  }

  // ── Tickets ──
  owner(t, ticket, live) {
    const member = teammate(this.tickets.root, ticket.member), dev = TicketsPart.matchDev(ticket, live);
    if (member) return avatar(t, member, 20);
    if (dev?.engine) return engineIcon(t, dev.engine, 14, t.secondary);
    return ticket.assignee === "lead" ? uiIcon(t, "lead", 14, t.muted) : null;
  }
  ticketItems(shown) {
    const waiting = ticket => ticket.status !== "done" && ticket.status !== "canceled" && this.tickets.pendingDecision(ticket)?.status === "open";
    const groups = [["decision", "Needs you", shown.filter(waiting)],
      ...LIST_STATUSES.map(status => [status, statusName(status), shown.filter(ticket => ticket.status === status && !waiting(ticket))])].filter(([, , list]) => list.length);
    return groups.flatMap(([group, label, list]) => {
      const open = !this.folded.has(group);
      return [{ group, label, count: list.length, open, icon: t => statusIcon(t, group) }, ...open ? list.map(ticket => ({ id: ticket.id, ticket, place: group })) : []];
    });
  }
  renderTickets(body, t, editing) {
    const { tickets } = this, live = TicketsPart.liveDevs(tickets.root, this.devs(), d => this.view.statusOf?.(d.address));
    if (editing) return body.child(tickets.render(t, live));
    const note = (words, color = t.muted) => body.child(text(t, words, "control", color).px(12).py(8).whitespace_normal());
    const add = tickets.locked ? null : (_, cx) => tickets.startForm(null, cx), { showDone } = tickets.view;
    body.child(line(4).flex_none().w_full().h(size.filterBar + 4).pl(12).pr(8)
      .child(text(t, tickets.open ? `${tickets.open.length} open` : "", "small", t.muted).flex_1().min_w(0).truncate())
      .child(menu(t, this, "director-files-display", { quiet: true, label: "Display", anchor: "right", items: [
        { id: "done", label: "Show done and canceled", checked: showDone, run: cx => tickets.setView({ showDone: !showDone }, cx) },
        ...this.view.openBoard ? [{ id: "board", label: "Open the Board", icon: "board", run: () => this.view.openBoard() }] : []],
      trigger: (toggle, open) => iconButton(t, this, "director-files-display", uiIcon(t, "display"), "Display", toggle, { quiet: true, active: open }) }))
      .child(iconButton(t, this, "director-tickets-new", uiIcon(t, "plus"), tickets.locked || "New ticket", add, { quiet: true })));
    if (tickets.error) note(tickets.error, t.danger);
    if (!tickets.items) return tickets.error ? body : note("Loading tickets…");
    const shown = listTickets(tickets.items, showDone);
    if (!shown.length) return body.child(emptyState(t, { icon: "board", title: "No open ticket", text: "Add one, or describe a goal to the lead." }));
    return body.child(tickets.panelRows(t, { items: this.ticketItems(shown), height: size.compactRow, label: "Tickets",
      onToggle: (group, cx) => { if (!this.folded.delete(group)) this.folded.add(group); cx.notify(); },
      onOpen: (id, cx) => {
        const ticket = !tickets.form && !tickets.saving && tickets.items.find(item => item.id === id);
        if (ticket) { this.fromFiles = false; tickets.startForm(ticket, cx); cx.notify(); }
      },
      row: ({ ticket, place }) => [
        cell(16, "center").child(statusIcon(t, place === "decision" ? "decision" : ticket.status, { pct: ticket.progress, paused: Boolean(ticket.paused_at) && ticket.status === "doing" })),
        rowTitle(t, ticket.title, ticket.paused_at || place === "done" || place === "canceled" ? t.muted : t.text).font_normal()
          .tooltip([`${ticket.id} · ${ticket.title}`, ticket.paused_at && "Paused", ticket.waiting_on?.length && "Waiting for " + ticket.waiting_on.join(", ")].filter(Boolean).join("\n")),
        ["now", "high"].includes(ticket.priority) && cell(16, "center").child(priorityIcon(t, ticket.priority, 14)),
        cell(20, "center").children([this.owner(t, ticket, live)].filter(Boolean))] })).relative().child(toastLayer(t, tickets)); // what the last ticket said, once it is closed
  }

  // ── Notes ──
  renderNotes(body, t, w) {
    if (!w && !this.error && this.local) return body.child(emptyState(t, { icon: "note", title: "No notes here", text: "Notes need a Git project with a dev." }));
    if (!w) return body.child(text(t, this.error || "Loading…", "control", this.error ? t.danger : t.muted).px(12).py(8).whitespace_normal());
    const tags = this.worktreeTags(), agent = this.inspectorAgent(w, tags.get(w.path));
    body.child(this.worktreeLine(t, w, tags));
    if (agent) body.child(this.devLine(t, w, agent));
    return body.child(this.notesPart && this.notesTarget() ? this.notesPart.render(t)
      : emptyState(t, { icon: "note", title: "No dev in this worktree", text: "Choose the worktree of a dev to leave them a note." }));
  }

  // ── Plan usage: one line, and the windows of each account once unfolded ──
  usageBar(t, limit, id, stacked) {
    const used = Math.max(0, Math.min(100, Number(limit.percent))), age = usageAge(limit), tone = !limit.stale && usageTone(used);
    const bar = line(8).id(id).tooltip(usageLine(limit));
    return (stacked ? bar.flex_none().w_full() : bar.flex_1())
      .child(rowText(t, (limit.label === "week" ? "Week" : limitName(limit.label)) + (limit.model ? ` ${cut(limit.model, 7)}` : "")).flex_none())
      .child(div().flex_1().min_w(0).child(progressBar(t, used, tone ? t[tone] : t.secondary)))
      .child(cell(age ? 120 : 32, "right").child(rowText(t, `${Math.round(used)}%${age ? " · " + age : ""}`, tone ? t[tone] : t.secondary)));
  }
  usageRow(t, row, index) {
    const bars = usageBars(row.limits), stacked = bars.some(l => usageAge(l));
    const status = usageStatus(row.limits), id = `director-files-usage-${row.engine}-${index}`;
    const account = row.account ? `${row.account.label}${row.account.default ? " (default account)" : ""}` : "Default account";
    const who = row.roles.length > 1 ? "Lead and devs" : row.roles[0] === "lead" ? "Lead" : "Devs";
    const tip = [`${row.name} · ${who}`, `Account: ${account}`, ...row.limits.map(l => usageLine(l)), row.signedOut ? signInTip(row.signedOut) : status?.text].filter(Boolean).join("\n");
    return v_flex().id(id).flex_none().px(12).py(6).gap(4).tooltip(tip)
      .child(line(8).child(engineIcon(t, row.engine, 14, t.secondary)).child(text(t, row.name, "small", t.text).font_medium().flex_none())
        .child(rowText(t, row.account?.label ?? "default").flex_1().min_w(0))
        .child(row.signedOut ? this.signedOutMark(t, true)
          : rowText(t, status?.label ?? "", status && status.level !== "ok" ? t.attention : t.muted).flex_none()))
      .child(row.signedOut ? this.signInLine(t, row.signedOut, id) :
        (stacked ? v_flex().gap(4) : line(16)).pl(22).children(bars.map((l, i) => this.usageBar(t, l, `${id}-${i}`, stacked))));
  }
  signedOutMark(t, words) {
    return line(4).flex_none().child(statusIcon(t, "warning", { size: 12, label: SIGNED_OUT }))
      .when(words, el => el.child(rowText(t, SIGNED_OUT, t.attention)));
  }
  // The command wraps in a narrow panel: the user has to type all of it. A click copies it.
  signInLine(t, command, id) {
    const copy = (_, cx) => { cx.write_to_clipboard(command); this.copiedCommand = command; cx.notify(); };
    return v_flex().items_start().pl(22).child(text(t, "To sign in, type this in a terminal:", "small", t.secondary).whitespace_normal())
      .child(smallButton(t, this, `${id}-sign-in`, "", copy, "ghost").px(6).ml(-6).max_w_full().min_w(0).h("auto").min_h(24)
        .tooltip(this.copiedCommand === command ? "Copied" : "Copy the command").accessibility_label(`Copy ${command}`)
        .child(text(t, command, "small", t.text).font_family(t.type.data).min_w(0).whitespace_normal()));
  }
  usageCard(t) {
    const rows = this.view.planUsage?.(), open = this.usageOpen, engines = new Map();
    for (const { engine, name, limits, signedOut, account } of rows || []) {
      const all = engines.get(engine) ?? { name, most: null, out: [] };
      if (signedOut) all.out.push(account?.label);
      else for (const limit of usageLimits(limits)) {
        if (all.most == null || limit.percent > all.most || limit.percent === all.most && (limit.measured_at ?? 0) > all.at) {
          all.most = limit.percent;
          all.at = limit.measured_at ?? 0;
          all.age = usageAge(limit);
          all.tone = !limit.stale && usageTone(limit.percent);
        }
      }
      engines.set(engine, all);
    }
    // Signed out first, then the fullest. The ones that do not fit wrap to a line that is not shown, so no name is cut.
    const each = [...engines.values()].sort((a, b) => (b.out.length > 0) - (a.out.length > 0) || b.most - a.most);
    const share = ({ most, age }) => most == null ? "" : `${Math.round(most)}%${age ? " · " + age : ""}`;
    // A character takes about 6 px, a gap 12, the sign 16. The words of the sign go before the name of another agent does.
    const need = each.reduce((sum, e) => sum + 12 + 6 * (e.name.length + share(e).length) + (e.out.length ? 20 + (e.most == null ? 6 * SIGNED_OUT.length : 0) : 0), 0);
    const words = need <= (this.usageW ?? 0) - 52;
    const sums = each.map(e => {
      const tone = e.tone;
      return line(4).flex_none().child(rowText(t, e.name)).when(e.most != null, el => el.child(rowText(t, share(e), tone ? t[tone] : t.text)))
        .when(e.out.length, el => el.child(this.signedOutMark(t, words && e.most == null)));
    });
    // One account of several can be signed out: name it then.
    const gone = each.filter(e => e.out.length).map(e => `${e.name}${e.most != null || e.out.length > 1 ? ` (${e.out.map(l => l ?? "default").join(", ")})` : ""}: ${SIGNED_OUT}`);
    const said = rows?.length ? [...gone, ...each.filter(e => e.most != null).map(e => `${e.name} ${share(e)}`)].join(", ") : "not reported yet";
    const head = row(t, this, "director-files-usage-line", { height: size.compactRow, onOpen: (_, cx) => this.showUsage(!open, cx), label: `Plan usage: ${said}` })
      .tooltip(gone.length ? [...gone, open ? "The command to sign in is below" : "Click for the command to sign in"].join("\n")
        : rows?.length ? "The highest limit of each agent. Click for every limit" : "Click to show Refresh")
      .child(line(12).flex_1().min_w(0).h(16).flex_wrap().overflow_hidden().children(sums.length ? sums : [rowText(t, "Plan usage: not reported yet")]))
      .child(uiIcon(t, open ? "chevron-down" : "chevron-right", 12, t.muted));
    return v_flex().id("director-files-usage").on_size_change(({ width }, cx) => {
      const w = width / (settings()?.zoom || 1);
      if (Math.abs((this.usageW ?? -100) - w) > 8) { this.usageW = w; cx.notify(); }
    }).flex_none().border_t_1().border_color(t.divider)
      .child(open ? line(4).pr(8).child(div().flex_1().min_w(0).child(head))
        .child(smallButton(t, this, "director-files-refresh-usage", "Refresh", (_, cx) => {
          this.view.cockpit?.refreshUsage();
          this.usageSig = null;
          cx.notify();
        }, "ghost", null, { quiet: true, loading: this.view.cockpit?.refreshPlans, tip: "Check Codex and Antigravity and read the last Claude Code report" })) : head)
      .when(open && rows?.length, el => el.child(v_flex().id("director-files-usage-rows").max_h(this.newFile ? 96 : 176).overflow_y_scrollbar().pb(4)
        .children([...rows].sort((a, b) => Boolean(b.signedOut) - Boolean(a.signedOut)).map((row, i) => this.usageRow(t, row, i)))));
  }

  // ── Files ──
  renderFiles(body, t, w) {
    const S = this.stats?.root === this.sel ? this.stats : null;
    const list = v_flex().id("director-files-list").flex_1().min_h(0).overflow_hidden();
    const note = (words, color) => text(t, words, "control", color || t.muted).flex_none().px(12).py(8).whitespace_normal();
    if (!w && this.error) return body.child(list.child(note(this.error, t.danger)));
    if (!this.local && !w) return body.child(list.child(note("Loading…")));
    if (this.local) {
      body.child(line(8).flex_none().h(size.filterBar + 4).px(12).tooltip(this.sel).child(uiIcon(t, "folder", 14, t.secondary))
        .child(text(t, base(this.sel), "control", t.text).min_w(0).truncate()).child(rowText(t, "Outside Git").flex_none()));
      return this.renderTree(body, list, note, t);
    }
    const byWt = this.worktreeTags(), tags = byWt.get(w.path) || [], agent = this.inspectorAgent(w, tags);
    const warnings = tags.map(tag => `${tag.name} uses this worktree`);
    body.child(this.worktreeLine(t, w, byWt,
      segmented(t, this, "director-files-filter", { label: "Show", value: this.filter, onChange: (filter, cx) => this.setFilter(filter, cx),
        options: [{ value: "changed", label: "Changed", tip: "Changed files only" }, { value: "all", label: "All", tip: "Browse files, including unchanged ones" }] }),
      iconButton(t, this, "director-files-new", uiIcon(t, "plus"), [`New file in ${this.worktreeName(w)}`, ...warnings].join("\n"), (_, cx) => this.beginFile(cx), { quiet: true, active: Boolean(this.newFile) })));
    if (agent) body.child(this.devLine(t, w, agent));
    if (this.newFile) list.child(this.newFileRow(t, this.newFile, warnings));
    if (!S) return body.child(list.child(note(this.error || "Loading…", this.error && t.danger)));
    if (S.error) return body.child(list.child(note(S.error, t.danger)));
    if (this.error) body.child(note(this.error, t.danger));
    if (S.items.length) body.child(line(6).id("director-files-totals").flex_none().h(28).pl(12).pr(16).when(S.label, el => el.tooltip(S.label))
      .child(rowText(t, plural(S.sum.files, "changed file")).flex_1().min_w(0))
      .child(rowText(t, `+${thousands(S.sum.a)}`, t.working).flex_none()).child(rowText(t, `−${thousands(S.sum.d)}`, t.danger).flex_none()));
    const unborn = /^No commits/.test(S.label || "");
    const firstCommit = "A dev needs a first commit to make its copy.";
    if (unborn && (S.items.length || this.filter === "all")) body.child(note("No commits yet. " + firstCommit, t.attention));
    else if (/^No common/.test(S.label || "")) body.child(note(S.label, t.attention));
    if (this.filter === "all") return this.renderTree(body, list, note, t);
    if (S.items.length) list.child(this.fileList(t, false, S, S.items.slice(0, MAX_ROWS).map(it => ({ id: (it.code === "D" || it.dir ? "x" : "f") + it.rel, it }))));
    else if (unborn) list.child(emptyState(t, { icon: "file", title: "No files yet", text: firstCommit }));
    else list.child(emptyState(t, { icon: "check", title: "No changes", text: S.isMain || this.baseMode === "head" ? "Everything is committed." : S.label?.startsWith("Since") ? `Nothing changed since ${cut(this.worktrees[0]?.branch || "main", 24)}.` : "" }));
    return body.child(list
      .when(Boolean(S.unread), (el) => el.child(note(`New files cannot be listed: ${S.unread}`, t.attention)))
      .when(Boolean(S.partial), (el) => el.child(note("Too many files for Git to list here: some are missing", t.attention)))
      .when(S.items.length > MAX_ROWS, (el) => el.child(note(`Showing ${thousands(MAX_ROWS)} of ${thousands(S.items.length)} files`)))
      .when(S.uncounted > 0, (el) => el.child(note(`Lines not counted for ${plural(S.uncounted, "untracked file")}: more than ${MAX_UNTRACKED}, or too large`))));
  }

  renderTree(body, list, note, t) {
    const rows = this.treeRoot === this.sel ? (this.treeRowsCache ??= this.treeRows("", 0, [])) : [];
    if (rows.length) list.child(this.fileList(t, true, this.stats?.root === this.sel ? this.stats : null, rows));
    else list.child(note(this.loading ? "Loading files…" : "No files"));
    return body.child(list
      .when(Boolean(this.limited), (el) => el.child(note("List limited to 500 entries per folder and 5,000 in all"))));
  }
}
