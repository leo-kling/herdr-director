// Git output parsers and worktree lookup for Files and the editor. No imports, testable with node.
// Every git call made with them is read-only: READ goes first in the argv (no optional locks, no fsmonitor, no
// index refresh), and nothing here ever writes to a repository.

export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
// The empty tree: what a repository without any commit is compared with. Its name depends on the object format.
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";
// Unmerged pairs of `git status --porcelain` (XY).
const CONFLICTS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

const trim = (p) => String(p ?? "").replace(/\/+$/, "");

// `git worktree list --porcelain` → [{ path, head, branch, detached, prunable, bare }]. branch drops "refs/heads/".
export function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  for (const line of String(porcelain ?? "").split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = { path: trim(line.slice(9)), head: null, branch: null, detached: false, prunable: false, bare: false };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line === "") cur = null;
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5).trim();
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.detached = true;
    else if (line === "bare") cur.bare = true;
    else if (line === "prunable" || line.startsWith("prunable ")) cur.prunable = true;
  }
  return out;
}

// Git sometimes lists the private Git directory first. Ask for the working tree only when
// the space is outside that first path. From a linked submodule checkout Git resolves
// core.worktree relative to the common directory when run there.
export async function worktreeList(exec, folder, timeout = 10000) {
  const git = (cwd, ...args) => exec("env", ["LC_ALL=C", "git", ...READ, ...args], { cwd, timeout });
  const wt = await git(folder, "worktree", "list", "--porcelain");
  const list = wt.code === 0 ? parseWorktrees(wt.stdout).filter(w => !w.bare && !w.prunable) : [];
  const main = list[0];
  if (main && !under(trim(folder), main.path)) {
    const found = await git(folder, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel");
    if (found.code !== 0) throw new Error(found.stderr?.trim() || "Cannot find the main checkout");
    const [dir, common, top] = found.stdout.split("\n");
    if (main.path === common) {
      const root = dir === common ? top : (await git(common, "rev-parse", "--show-toplevel")).stdout.replace(/\n$/, "");
      if (!root?.startsWith("/")) throw new Error("Cannot find the main checkout");
      main.path = root;
    }
    // Git resolved the folder, which may be a symlink to a subfolder of a linked checkout.
    const current = list.find(w => w.path === top);
    if (current && !under(trim(folder), top)) current.alias = trim(folder);
  }
  return { wt, list };
}

// `git diff --numstat -z [-M]` → { "<rel>": { a, d } | { bin: true } }. A rename is "a\td\t" then the old path and
// the new path as two more fields; it is keyed by the new path, with `from` set to the old one.
export function parseNumstatZ(out) {
  const res = Object.create(null);
  const f = String(out ?? "").split("\0");
  for (let i = 0; i < f.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(f[i]);
    if (!m) continue;
    let rel = m[3], from = null;
    if (!rel) { from = f[i + 1] || null; rel = f[i + 2]; i += 2; }
    if (!rel) continue;
    const v = m[1] === "-" ? { bin: true } : { a: +m[1], d: +m[2] };
    if (from) v.from = from;
    res[rel] = v;
  }
  return res;
}

// `git diff --name-status -z [-M]` or `--raw -z [-M]` → { "<rel>": "M"|"A"|"D"|"R"|"C"|"T"|"U"|… }. "R100\0old\0new" is
// keyed by new. Raw entries start with ":<old mode> <new mode> <old id> <new id> ".
const RAW = /^:(\d+) (\d+) \S+ \S+ (?=[A-Z])/;
export function parseNameStatusZ(out) {
  const res = Object.create(null);
  const f = String(out ?? "").split("\0");
  for (let i = 0; i < f.length; i++) {
    const code = f[i].replace(RAW, "");
    if (!/^[A-Z][0-9]*$/.test(code)) continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") {
      const rel = f[i + 2];
      i += 2;
      if (rel) res[rel] = letter;
    } else {
      const rel = f[i + 1];
      i += 1;
      if (rel) res[rel] = letter;
    }
  }
  return res;
}

// `git diff --raw -z [-M]` → the changed paths that are submodules (mode 160000).
export function parseSubmodulesZ(out) {
  const res = new Set(), f = String(out ?? "").split("\0");
  for (let i = 0; i < f.length; i++) {
    const m = RAW.exec(f[i]);
    if (!m) continue;
    i += /^[RC]/.test(f[i].slice(m[0].length)) ? 2 : 1;
    if (m[1] === "160000" || m[2] === "160000") res.add(f[i]);
  }
  return res;
}

// `git status --porcelain=v1 -z --untracked-files=all` → { untracked: [rel], conflicts: [rel] }.
// With -z a rename or copy ("R ", " R", "C ") carries its original path in the next field, which is skipped.
export function parseStatusZ(out) {
  const untracked = [], conflicts = [];
  const f = String(out ?? "").split("\0");
  for (let i = 0; i < f.length; i++) {
    const entry = f[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2), rel = entry.slice(3);
    if (/[RC]/.test(xy)) i++;
    if (xy === "??") untracked.push(rel);
    else if (CONFLICTS.has(xy)) conflicts.push(rel);
  }
  return { untracked, conflicts };
}

// `grep -c -H '' -- files…` (lines per file, a last line without a newline included, as git counts them)
// → { "<path>": n }. The count follows the last ":" (a path may contain one).
export function parseCounts(out) {
  const res = Object.create(null);
  for (const row of String(out ?? "").split("\n")) {
    const k = row.lastIndexOf(":");
    if (k <= 0) continue;
    const n = row.slice(k + 1);
    if (/^\d+$/.test(n)) res[row.slice(0, k)] = +n;
  }
  return res;
}

// Sum of a { rel: {a, d} | {bin} } map: { files, a, d, bin } (files = entries, binaries included).
export function totals(lines) {
  const sum = { files: 0, a: 0, d: 0, bin: 0 };
  for (const v of Object.values(lines || {})) {
    sum.files++;
    if (!v) continue;
    if (v.bin) sum.bin++;
    else { sum.a += v.a || 0; sum.d += v.d || 0; }
  }
  return sum;
}

const under = (cwd, path) => cwd === path || cwd.startsWith(`${path}/`);
// On macOS terminal paths may start with /tmp while Git reports /private/tmp.
const macAlias = path => path.startsWith("/tmp/") ? "/private" + path : path.startsWith("/private/tmp/") ? path.slice(8) : "";

// The worktree a dev works in: the longest worktree path that is its cwd or a parent of it (a dev's worktree sits
// inside the main checkout, under .director/worktrees/<slug>). worktrees: paths or { path }. null when none.
export function devWorktree(devCwd, worktrees) {
  const cwd = trim(devCwd);
  if (!cwd) return null;
  const alias = macAlias(cwd);
  let best = null, mac = null;
  for (const w of worktrees || []) {
    const p = trim(typeof w === "string" ? w : w?.path);
    if (!p) continue;
    if (w.alias === cwd) return p;
    if (under(cwd, p) && (!best || p.length > best.length)) best = p;
    if (alias && under(alias, p) && (!mac || p.length > mac.length)) mac = p;
  }
  return best || mac;
}

// A one-letter status → the colour key the views use.
export function stateOf(letter) {
  if (letter === "?" || letter === "A" || letter === "C") return "added";
  if (letter === "U") return "conflict";
  if (letter === "R") return "renamed";
  if (letter === "D") return "deleted";
  return "modified";
}
// Severity, for the colour of a folder (its most severe child wins).
export const RANK = { added: 1, renamed: 2, deleted: 3, modified: 4, conflict: 5 };
