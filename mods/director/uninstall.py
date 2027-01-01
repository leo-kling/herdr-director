"""Plan before stopping anything. A caller can select group IDs, never paths to delete."""
from __future__ import annotations

import fcntl
import hashlib
import heapq
import json
import os
import re
import runpy
import signal
import stat
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager, suppress
from itertools import groupby
from pathlib import Path
from types import SimpleNamespace

disk = SimpleNamespace(**runpy.run_path(str(Path(__file__).with_name("disk.py"))))

FOLDER = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
HOME = Path.home()
APP = Path(os.environ.get("HERDR_APP_HOME") or HOME / ".config/herdr-app").absolute()
DATA = APP / "data/director"
CACHE = Path(os.environ.get("XDG_CACHE_HOME") or HOME / ".cache") / "director"
AWAKE = re.compile(r"awake-[0-9a-f]{32}\.lock")
SETTINGS = set("""acp-queue.json addons.json agents.json auto-issue.json chat config.json disk.json events forge
    icon-offer.json inboxes issue-queue.json layout.lock lead-prompts lead-sessions leads.json pins reader side.json sign startup.json
    state.json tasks team team-drafts ticket-queue.json update.json""".split())
NOTES = set("""tickets.json tickets.lock dev-number.lock lead-state.md learned.md memory.md github.json disk.json
    .gitignore""".split())
RUN_NOTE = re.compile(r"(?:brief|role|implement|notes|goal|fix|(?:round|answer|tests)-[0-9]+)\.md|(?:worktree|report)\.json|log\.txt|(?:bridge|dev)\.log|.+\.out")
TEMP = re.compile(r"\.(.+)\.[a-f0-9]{12}\.tmp")
HOOKS = {"post-merge": "auto-update", "post-rewrite": "auto-update", "post-checkout": "auto-update",
         "commit-msg": "commit-msg-docs", "pre-push": "pre-push"}
PACKAGE = {"mise": "mise unuse -g github:leo-kling/herdr-director && mise uninstall --all github:leo-kling/herdr-director",
           "brew": "brew uninstall herdr-director", "apt": "sudo apt remove herdr-director",
           "dnf": "sudo dnf remove herdr-director"}


class Refused(Exception):
    pass


def require(ok, why):
    if not ok:
        raise Refused(why)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def run(*args, ok=(0,), timeout=30, data=None):
    """No command output in errors. Git must never inherit the caller's repository."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    try:
        done = subprocess.run(args, input=data, stdin=subprocess.DEVNULL if data is None else None, capture_output=True, timeout=timeout,
                              cwd=HOME, env={**env, "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_REPLACE_OBJECTS": "1"})
    except (OSError, subprocess.TimeoutExpired):
        raise Refused(f"Cannot run {args[0]} {args[1]}.") from None
    require(done.returncode in ok, f"Could not verify or finish {args[0]} {args[1]}.")
    return done


def git(root, *args, data=None):
    return os.fsdecode(run("git", "-C", root, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                           "-c", "core.untrackedCache=false", *args, data=data).stdout).rstrip("\n")


@contextmanager
def directory(path):
    """Pin each component, including the parent of the entry about to go."""
    require(path.is_absolute() and ".." not in path.parts, f"Unsafe path {path}")
    fd = os.open("/", FOLDER)
    try:
        for part in path.parts[1:]:
            child = os.open(part, FOLDER, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def children(path):
    try:
        with directory(path) as fd:
            return sorted(path / name for name in os.listdir(fd))
    except FileNotFoundError:
        return []


def read(path):
    try:
        with directory(path.parent) as fd:
            with open(os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), "rb") as file:
                require(stat.S_ISREG(os.fstat(file.fileno()).st_mode), f"Not a file: {path}")
                return file.read()
    except FileNotFoundError:
        return b""


def record(path):
    value = json.loads(read(path) or b"{}")
    require(isinstance(value, dict), f"Cannot read {path}")
    return value


def metadata(name, info):
    return os.fsencode(repr((name, info.st_mode, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)))


def inspect(path, *, erase=None, repo=False, copy=False):
    """Size and revision from metadata only, even for private files. No directory links or mounted trees."""
    size, stamp = 0, hashlib.sha256()

    def walk(parent, name, device, depth=0):
        nonlocal size
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        mode = info.st_mode
        is_dir = stat.S_ISDIR(mode)
        require(info.st_dev == device and info.st_uid == os.geteuid()
                and (is_dir or stat.S_ISREG(mode) or stat.S_ISLNK(mode)), f"Different owner, disk or special file in {path}")
        require(name.casefold() != ".git" or (depth == 1 and ((repo and is_dir) or (copy and stat.S_ISREG(mode)))),
                f"Nested Git repository in {path}")
        require(depth or not stat.S_ISLNK(mode), f"Link at {path}")
        entries = {}
        size += info.st_blocks * 512
        stamp.update(metadata(name, info))
        if is_dir:
            fd = os.open(name, FOLDER, dir_fd=parent)
            try:
                require(os.path.samestat(info, os.fstat(fd)), f"Changed while checking {path}")
                for part in sorted(os.listdir(fd)):
                    node = walk(fd, part, device, depth + 1)
                    if erase:
                        entries[part] = node
            finally:
                os.close(fd)
        return info, entries

    def delete(parent, name, node):
        before, entries = node
        now = os.stat(name, dir_fd=parent, follow_symlinks=False)
        require(os.path.samestat(before, now) and before.st_mtime_ns == now.st_mtime_ns and before.st_mode == now.st_mode,
                f"Changed while removing {path}")
        if stat.S_ISDIR(now.st_mode):
            fd = os.open(name, FOLDER, dir_fd=parent)
            try:
                require(os.path.samestat(before, os.fstat(fd)), f"Changed while removing {path}")
                for part, child in entries.items():
                    delete(fd, part, child)
            finally:
                os.close(fd)
            os.rmdir(name, dir_fd=parent)
        else:
            os.unlink(name, dir_fd=parent)

    with directory(path.parent) as fd:
        node = walk(fd, path.name, os.fstat(fd).st_dev)
        if erase:
            require(erase == stamp.hexdigest(), f"{path} changed. Check the list again.")
            delete(fd, path.name, node)
    return size, stamp.hexdigest()


def agents(pids=None):
    """hc ls omits labels. Match local live addresses again with hc get, including their creation time."""
    found = []
    leads = record(DATA / "leads.json")
    terms = json.loads(run("hc", "ls", "--json").stdout)["terminals"]
    for row in terms:
        address = row.get("address", "")
        if not re.fullmatch("t[0-9a-z]+", address) or row.get("machine"):
            continue
        result = run("hc", "get", address, "--json", ok=(0, 3))
        if result.returncode == 3:
            continue
        term = json.loads(result.stdout)
        labels = term.get("labels") or {}
        root = labels.get("director.project") or (leads.get(address) or {}).get("project")
        if term.get("state") != "live" or term.get("machine") or term.get("address") != address or not root:
            continue
        slug, marker = labels.get("director.slug"), labels.get("director.marker", "")
        if labels.get("director.role") == "dev" and slug and term.get("name") == "dr-" + slug and labels.get("director.task"):
            role = "Dev " + slug
        elif marker.startswith("director-lead-") and not labels.get("director.role"):
            role = "Lead"
        else:
            continue
        if pids is not None and type(term.get("pid")) is int and term["pid"] > 1:
            pids.add(term["pid"])
        found.append(dict(address=address, owner=root, role=role, created=term.get("created_ms"),
                          identity=digest([marker, labels.get("director.instance"), term.get("pid")])))
    return sorted(found, key=lambda a: a["address"])


def preview_programs(stopping):
    """Match working directories and ancestry at the same time. A dev can start and finish children during a long scan."""
    try:
        folders = disk.running()
        if not stopping:
            return folders
        children = {}
        for line in run("ps", "-axo", "pid=,ppid=").stdout.splitlines():
            pid, parent = map(int, line.split())
            children.setdefault(parent, []).append(pid)
        pending = list(stopping)
        while pending:
            for pid in children.get(pending.pop(), ()):
                if pid not in stopping:
                    stopping.add(pid)
                    pending.append(pid)
        stopping.discard(os.getpid())  # check_programs needs its own entry to know the system answered
        live = disk.running()
        return {pid: cwd for pid, cwd in folders.items() if pid not in stopping and live.get(pid) == cwd}
    except (OSError, AttributeError, Refused, ValueError):
        return None  # Fall back to the strict check.


def projects(extra, running):
    roots = {str(Path(r).absolute()) for r in extra}
    roots.update(a["owner"] for a in running)
    for name in ("config", "state", "auto-issue", "acp/proposals"):
        roots.update(record(DATA / (name + ".json")).get("projects") or {})
    for row in record(DATA / "leads.json").values():
        roots.add(row.get("project"))
    for row in record(DATA / "workflows/settings.json").get("projects", {}).values():
        roots.add(row.get("root"))
    queue = record(DATA / "ticket-queue.json")
    roots.update(row.get("root") for row in queue.get("events", []))
    roots.update(queue.get("away") or {})
    for folder in ("events", "team", "a2a", "lead-sessions"):
        for path in children(DATA / folder):
            if re.fullmatch(r"[a-f0-9]{64}\.json", path.name) or (folder == "lead-sessions" and path.suffix == ".json"):
                saved = record(path)
                roots.add(saved.get("root") or saved.get("folder"))
    return sorted({Path(r) for r in roots if isinstance(r, str) and r.startswith("/") and r != "/"})


def docker(name):
    """Ask only for identity, ownership and mount, never the container environment."""
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]+", name), "Unknown n8n container.")
    fmt = '{{.Id}} {{index .Config.Labels "director.n8n"}} {{range .Mounts}}{{if eq .Destination "/home/node/.n8n"}}{{.Name}}{{end}}{{end}}'
    result = run("docker", "container", "inspect", "--format", fmt, name, ok=(0, 1))
    if result.returncode and b"no such" in result.stderr.lower():
        return None
    parts = result.stdout.decode().split()
    require(not result.returncode and len(parts) == 3 and parts[1:] == ["1", name] and re.fullmatch("[0-9a-f]{64}", parts[0]),
            f"Cannot verify Director’s n8n and its volume. Check Docker and {name}.")
    return parts[0]


def remove_volume(plan):
    """Keep the volume identity across an interruption between the two Docker commands."""
    folder = DATA / "workflows"
    receipt = folder / "removing-volume.json"
    volume = run("docker", "volume", "inspect", "--format", "{{.Name}} {{.CreatedAt}}", plan.name, ok=(0, 1))
    if volume.returncode and b"no such volume" in volume.stderr.lower() and not plan.container:
        return
    name, _, created = volume.stdout.decode().strip().partition(" ")
    require(not volume.returncode and name == plan.name and created, "Cannot verify the n8n volume.")
    expected = {"name": name, "created": created}
    if plan.container and not read(receipt):
        with directory(folder) as parent:
            fd = os.open(receipt.name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            with os.fdopen(fd, "w") as file:
                json.dump(expected, file)
                file.flush()
                os.fsync(file.fileno())
        plan.paths["workflows"][folder] = inspect(folder)[1]
    require(record(receipt) == expected, "Cannot verify the original n8n volume.")
    if plan.container:
        run("docker", "rm", plan.container)
    run("docker", "volume", "rm", plan.name)


def identical(work, root, name):
    """Compare two regular files in place. Never follow a link or include bytes in a diagnostic."""
    if Path(name).parts[0].casefold() in (".git", ".director"):
        return False
    try:
        with ExitStack() as stack:
            files = []
            for path in (root / name, work / name):
                parent = stack.enter_context(directory(path.parent))
                info = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
                if not stat.S_ISREG(info.st_mode):
                    return False
                fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                files.append(stack.enter_context(os.fdopen(fd, "rb")))
                if not os.path.samestat(info, os.fstat(fd)):
                    return False
            while True:
                block = files[0].read(65536)
                if block != files[1].read(65536):
                    return False
                if not block:
                    return True
    except OSError:
        return False


def changes(work, root=None):
    files = git(work, "status", "--porcelain", "-z", "--untracked-files=all", "--ignored",
                "--ignore-submodules=none", "--no-renames").split("\0")[:-1]
    require(all(line.startswith("H ") for line in git(work, "ls-files", "-v", "-z").split("\0") if line),
            "Git may be hiding changes.")
    if not root or not any(line.startswith("!! ") for line in files):
        return files
    dev = record(DATA / "state.json").get("projects", {}).get(str(root), {}).get("dev") or {}
    names = dev.get("caches", [])
    require(isinstance(names, list) and all(isinstance(n, str) for n in names), "Cannot read the project cache list.")
    caches = tuple(name + "/" for name in disk.find(work, names)[0])
    return [line for line in files if not line.startswith("!! ") or
            not (line[3:].startswith(caches) or identical(work, root, line[3:]))]


def history(root, tip):
    """Keep the parents just beyond the unmerged commits for the final ref transaction."""
    lines = git(root, "log", "--format=%H%x09%P%x09%h %s", tip, "--not", "--exclude=director/*",
                "--branches", "--remotes").splitlines()
    commits, covered = {}, {tip}
    for line in lines:
        commit, parents, title = line.split("\t", 2)
        commits[commit] = title
        covered.update(parents.split())
    return list(commits.values()), covered - commits.keys()


def delete_ref(root, ref, row):
    commits, covered = history(root, row["tip"])
    require(commits == row["commits"], "The list of unmerged commits changed.")
    # Lock one surviving ref for each boundary commit in the same transaction as the deletion.
    verify = set()
    for commit in covered:
        refs = git(root, "for-each-ref", "--contains=" + commit, "--format=%(refname) %(objectname) %(symref)",
                   "refs/heads", "refs/remotes").splitlines()
        witness = next((r.rstrip() for r in refs if r.endswith(" ") and not r.startswith("refs/heads/director/")), None)
        require(witness, "A branch that held the work moved.")
        verify.add("verify " + witness)
    commands = [*sorted(verify), f"delete {ref} {row['tip']}", ""]
    git(root, "update-ref", "--no-deref", "--stdin", data=os.fsencode("\n".join(commands)))


def check_admin(root, work):
    link = os.fsdecode(read(work / ".git")).strip()
    admin = Path(link.removeprefix("gitdir: "))
    require(link.startswith("gitdir: ") and admin.parent == root / ".git/worktrees"
            and read(admin / "gitdir").rstrip() == os.fsencode(work / ".git") and read(admin / "commondir").strip() == b"../..",
            "The worktree does not point back to this project.")
    require(not any(p.name in ("rebase-apply", "rebase-merge", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "index.lock")
                    or p.is_symlink() for p in children(admin)), "Git is busy or its files are linked.")


def copy_info(root, slug, trees, heads, *, programs=None):
    """A prefix is not proof. Match the launch record, registration, ref and original branch creation."""
    branch = "director/" + slug
    work = root / ".director/worktrees" / slug
    ref = "refs/heads/" + branch
    tip = heads.get(ref)
    path = root / ".director/runs" / slug / "worktree.json"
    require(tip, "Missing branch.")
    require(not git(root, "for-each-ref", "--format=%(symref)", ref), "The branch is symbolic.")
    saved = {}
    with suppress(ValueError, OSError, Refused):
        saved = record(path)
    start, base = saved.get("commit"), saved.get("base")
    verified = False
    if (saved.get("branch") == branch and isinstance(base, str) and base
            and isinstance(start, str) and re.fullmatch("[0-9a-f]{40,64}", start)):
        with suppress(Refused):
            born = git(root, "reflog", "show", "--format=%H %gs", ref).splitlines()
            git(root, "merge-base", "--is-ancestor", start, tip)
            verified = bool(born and born[-1] == f"{start} branch: Created from {start}")
    commits, _ = history(root, tip)
    checkouts = [p for p, tree in trees.items() if tree.get("branch") == ref]
    require(not checkouts or checkouts == [work], "Checked out somewhere else.")
    files, size, stamp = [], 0, None
    if work in trees or os.path.lexists(work):
        tree = trees.get(work, {})
        require(checkouts and tree.get("HEAD") == tip and "locked" not in tree and "prunable" not in tree,
                "The copy is locked, missing or on a different branch.")
        check_admin(root, work)
        size, stamp = inspect(work, copy=True)
        disk.check_programs(work, snapshot=programs)
        files = changes(work, root)
    return dict(branch=branch, tip=tip, base=base, verified=verified, files=files, commits=commits,
                bytes=size, revision=stamp, path=str(work) if stamp else None)


def repository(root):
    with directory(root / ".git"):
        require(git(root, "rev-parse", "--show-toplevel") == str(root), "Not the main checkout.")
    require(not any((root / ".git" / folder).is_symlink() for folder in
                    ("worktrees", "logs", "refs", "refs/heads", "refs/heads/director", "info", "objects")), "Linked Git metadata.")
    require(not git(root, "ls-files", "--", ".director") and not git(root, "ls-tree", "HEAD", "--", ".director"),
            "The project tracks .director.")
    trees = {}
    for entry in git(root, "worktree", "list", "--porcelain", "-z").split("\0\0"):
        if entry:
            row = dict(line.partition(" ")[::2] for line in entry.split("\0") if line)
            trees[Path(row["worktree"])] = row
    heads = dict(line.split(" ", 1) for line in git(root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").splitlines())
    return trees, heads


class Inventory:
    def __init__(self, source, saved, extra):
        self.source, self.saved = source, saved
        self.groups, self.kept, self.paths = [], [], {}
        self.reasons, self.sizes = {}, {}
        pids = set()
        self.running, self.container, self.name = agents(pids), None, None
        self.programs = preview_programs(pids)
        self.roots = projects(extra, self.running)
        for root in self.roots:
            try:
                self.project(root)
            except (OSError, Refused, ValueError) as error:
                self.keep(root, error)
        self.computer()

    def keep(self, path, why, size=0):
        self.sizes[str(path)] = size
        self.kept.append(f"{path} · {why}")
        self.reasons.setdefault(str(why), []).append(str(path))

    def group(self, key, title, paths=(), owner="Computer", measured=(), **more):
        ident = key if owner == "Computer" else f"{key}-{digest(str(owner))[:12]}"
        row = dict(id=ident, title=title, owner=str(owner), bytes=0, items=[])
        row.update(more)
        self.paths[ident] = {}
        for path in paths:
            try:
                size, stamp = inspect(path)
                if owner != "Computer" or path.suffix in (".json", ".lock"):
                    require(stat.S_ISREG(path.lstat().st_mode), f"Unexpected folder at {path}")
            except FileNotFoundError:
                continue
            except (Refused, OSError) as exc:
                self.keep(path, exc)
                continue
            self.paths[ident][path] = stamp
            row["items"].append(str(path))
            self.sizes[str(path)] = size
            row["bytes"] += size
        for path, size, stamp in measured:
            self.paths[ident][path] = stamp
            row["items"].append(path)
            row["bytes"] += size
        self.groups.append(row)
        return row

    def run_files(self, runs):
        """One open folder per batch. Keep the same metadata stamp that inspect checks at removal."""
        notes, others, records = [], [], []
        with directory(runs.parent) as parent:
            device = os.fstat(parent).st_dev
            pending = [(str(runs), 0, os.stat(runs.name, dir_fd=parent, follow_symlinks=False))]
        user = os.geteuid()
        while pending:
            folder, depth, before = pending.pop()
            try:
                require(stat.S_ISDIR(before.st_mode) and before.st_dev == device and before.st_uid == user,
                        "Unknown run folder.")
                with directory(Path(folder)) as fd:
                    require(os.path.samestat(before, os.fstat(fd)), "Run folder changed.")
                    names = sorted(os.listdir(fd))
                    require(not any(name.casefold() == ".git" for name in names), "Nested Git repository in runs.")
                    for name in names:
                        path = folder + "/" + name
                        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                        if stat.S_ISDIR(info.st_mode):
                            if depth == 1 and disk.saved_work(name):
                                self.keep(path, "Local files saved from a copy.")
                            else:
                                pending.append((path, depth + 1, info))
                            continue
                        if not stat.S_ISREG(info.st_mode) or info.st_uid != user or info.st_dev != device:
                            self.keep(path, "Link, special file, different owner or disk in runs.", info.st_size)
                            continue
                        self.sizes[path] = info.st_size
                        item = (path, info.st_blocks * 512, hashlib.sha256(metadata(name, info)).hexdigest())
                        if depth == 1 and (RUN_NOTE.fullmatch(name) or
                                           ((temp := TEMP.fullmatch(name)) and RUN_NOTE.fullmatch(temp[1]))):
                            notes.append(item)
                            if name == "worktree.json":
                                records.append(info.st_mtime)
                        else:
                            others.append(item)
            except (OSError, Refused) as exc:
                self.keep(folder, exc)
        others.sort(key=lambda item: (-self.sizes[item[0]], item[0]))
        return notes, others, records

    def project(self, root):
        private = root / ".director"
        entries = children(private)
        trees, heads = repository(root)
        work = private / "worktrees"
        slugs = {p.name for p in children(work)}
        slugs.update(p.name for p in trees if p.parent == work)
        slugs.update(ref[20:] for ref in heads if ref.startswith("refs/heads/director/"))
        verified = False
        for slug in sorted(slugs):
            branch = "director/" + slug
            if not re.fullmatch("[a-z0-9_-]+", slug):
                self.keep(f"{root} · {branch}", "Unknown branch.")
                continue
            try:
                info = copy_info(root, slug, trees, heads, programs=self.programs)
            except (OSError, Refused, ValueError, disk.Keep) as exc:
                self.keep(f"{root} · {branch}", str(exc))
                continue
            verified |= info["verified"]
            protected = not info["verified"] or bool(info["files"] or info["commits"])
            self.group("copy-" + slug, branch, owner=root, protected=protected, **info)
        notes, logs, others, records = [], [], [], []
        for entry in entries:
            if entry.name == "runs":
                logs, others, records = self.run_files(entry)
            elif entry.name == ".gitignore" and read(entry) != b"/.gitignore\n/lead-state.md\n/memory.md\n/.lead-state.md.*.tmp\n/.memory.md.*.tmp\n":
                self.keep(entry, "Personal ignore rules.")
            elif stat.S_ISREG(entry.lstat().st_mode) and (entry.name.removesuffix(".lock") in NOTES or entry.name in NOTES
                    or ((temp := TEMP.fullmatch(entry.name)) and temp[1] in NOTES)):
                notes.append(entry)
            elif entry != work:
                self.keep(entry, "Unknown project file.", entry.lstat().st_size)
        if notes or logs:
            self.group("notes", "Tickets, runs and notes", notes, root, measured=logs)
        if others:
            row = self.group("runs", "Other files in runs", owner=root, measured=others, protected=True)
            prefix = str(private / "runs") + "/"
            row["files"] = [path.removeprefix(prefix) for path in row["items"]]
            row["count"] = len(row["files"])
        exclude = root / ".git/info/exclude"
        raw = read(exclude)
        if b"/.director/" in raw.splitlines():
            # A pre-existing rule is not ours. Worktree add appends immediately before writing its first record.
            when = exclude.stat().st_mtime
            near = any(0 <= created - when <= 2 for created in records)
            if verified and near and raw.endswith(b"/.director/\n") and raw.splitlines().count(b"/.director/") == 1:
                self.group("exclude", "Git exclude line /.director/", owner=root, bytes=len(b"/.director/\n"), revision=digest(raw.hex()))
            else:
                self.keep(exclude, "Cannot verify the /.director/ line.")

    def computer(self):
        require(not any((APP / name).is_symlink() for name in ("keys.json", "programs.json", "windows.json", "layouts",
                                                               "mods", "settings.json", "data/director/removed")),
                "A Herdr file or folder is linked. Check the installation first.")
        require(not (self.source / ".git/hooks").is_symlink(), "The Git hooks folder is linked.")
        install = self.group("install", "Director, commands, skills, menu, shortcuts and Git hooks", required=True)
        install["revision"] = digest(self.saved)
        for entry in self.saved["files"]:
            path, label = Path(entry["path"]), entry["label"]
            dest = self.saved.get("destinations", {})
            require((label in ("mods/director", "data/director/migration", "data/director/lead") and path == APP / label)
                    or (re.fullmatch(r"bin/(herdr-director|director-[a-z0-9-]+)", label) and
                        path == Path(dest.get("bin", HOME / ".local/bin")) / Path(label).name)
                    or (re.fullmatch(r"skills/director(-issues)?/[A-Z-]+\.md", label) and
                        path == Path(dest.get("skills", HOME / ".claude/skills")) / label[7:])
                    or (label in ("account/director", "account/director-issues") and path.name == Path(label).name
                        and entry["fp"]["kind"] == "link" and path.parent.name == "skills"),
                    f"Unexpected entry in install.json for {path}")
            try:
                with directory(path.parent):
                    self.sizes[str(path)] = path.lstat().st_blocks * 512 if path.is_symlink() else inspect(path)[0]
                    install["bytes"] += self.sizes[str(path)]
                install["items"].append(str(path))
            except FileNotFoundError:
                pass
        for name, tool in HOOKS.items():
            path = self.source / ".git/hooks" / name
            if self.source.joinpath(".git").is_dir() and path.is_file() and not path.is_symlink():
                if read(path) == read(self.source / "hooks" / tool):
                    install["items"].append(str(path))
                    self.sizes[str(path)] = path.stat().st_blocks * 512
                    install["bytes"] += self.sizes[str(path)]
        settings = record(DATA / "workflows/settings.json")
        local = settings.get("local")
        if local:
            self.name = local["container"]
            self.container = docker(self.name)
        workflow = self.group("workflows", "Workflows and n8n data", [DATA / "workflows"], container=self.container)
        if self.name:
            workflow["items"].append(f"Docker · {self.name} (volume size unknown)")
        if settings.get("connection") and not local:
            self.keep("External n8n", "Turn off its workflows there.")
        connections = [c["id"] for c in record(DATA / "connections.json").get("connections", [])]
        links = [f"a2a.{file.name[:12]}.{c['id']}" for file in children(DATA / "a2a") if re.fullmatch(r"[a-f0-9]{64}\.json", file.name)
                 for c in record(file).get("connections", [])]
        secrets = children(DATA / "secrets")
        for path in secrets:
            if path.name not in {f"{key}.json" for key in connections + links} and path.stem != "_" + str(self.name):
                self.keep(path, "Unknown private file.", path.lstat().st_size)
        for key, title, files in (
            ("connections", "Connections and secrets", ["connections.json", "connections.lock"]),
            ("a2a", "A2A links and conversations", ["a2a"]),
            ("agents", "Added agents and runtimes", ["acp", "runtimes"]),
            ("models", "Local models", ["local"]),
            ("backups", "Backups and copies held after removal", ["backup"]),
        ):
            paths = [DATA / name for name in files]
            if key in ("connections", "a2a"):
                ids = links if key == "a2a" else connections
                paths.extend(p for p in secrets if p.suffix == ".json" and p.stem in ids)
            group = self.group(key, title, paths)
            if key == "connections":
                group["names"] = connections
            elif key == "a2a":
                group["names"] = [name.split(".")[-1] for name in links]
            elif key == "agents":
                group["names"] = [a["id"] for a in record(DATA / "acp/agents.json").get("agents", [])]
        if self.name:
            password = DATA / "secrets" / ("_" + self.name + ".json")
            if password in secrets:
                size, stamp = inspect(password)
                self.paths["workflows"][password] = stamp
                workflow["bytes"] += size
        prefs = []
        self.timers, self.awake = {}, False
        managed = {p.name for g in self.groups if g["owner"] == "Computer" for p in self.paths[g["id"]] if p.parent == DATA}
        for path in children(DATA):
            if AWAKE.fullmatch(path.name):
                try:
                    with directory(DATA) as parent, timer_file(parent, path) as file:
                        self.timers[path] = os.fstat(file.fileno())
                        self.awake |= locked(file)
                    prefs.append(path)
                except FileNotFoundError:
                    continue
                except (Refused, OSError) as exc:
                    self.keep(path, exc)
            elif (path.name in SETTINGS or path.name.removesuffix(".lock") in SETTINGS
                    or re.fullmatch(r"(restart(-t[0-9a-f]+)?|store(-[a-f0-9]{16})?)\.json", path.name)):
                prefs.append(path)
            elif path.name not in {"install.json", "install.lock", "layout.json", "lead", "migration", "startup-window.json",
                                  "removed", "secrets", *managed} and path.name != self.saved.get("rollback"):
                self.keep(path, "Draft or unknown file.", path.lstat().st_size)
        self.group("settings", "Settings, team and history", prefs)
        self.group("cache", "Cache", [p for p in children(CACHE) if p.name in ("compiled", "claude", "status-cache.lock") or
                                       re.fullmatch(r"(status-cache|agy-path|agy-usage|agy-models|claude-limits|codex-usage-[0-9a-f]{20})\.json(\.lock)?", p.name)])
        if self.saved.get("package"):
            self.package = next((v for k, v in PACKAGE.items() if re.search(r"\b" + k + r"\b", self.saved["package"])),
                                "Use the tool that installed the package.")
            self.keep(self.source, self.package)
        else:
            self.package = None
            try:
                size, revision = clone_info(self.source, self.saved)
                self.group("clone", "Downloaded clone", bytes=size, revision=revision, items=[str(self.source)])
            except (OSError, Refused) as exc:
                self.keep(self.source, exc)

    def preview(self):
        rows = [g for g in self.groups if g["items"] or g["id"] == "backups" or g.get("branch") or g["bytes"] or g.get("required")]
        value = dict(groups=rows, agents=self.running, kept=self.kept, reasons=self.reasons, projects=list(map(str, self.roots)), package=self.package)
        if self.awake:
            value["awake"] = True
        value["preview"] = digest([value, {key: list(paths.values()) for key, paths in self.paths.items()
                                          if key not in ("cache", "settings")}])
        name = f".director-removal-{value['preview'][:12]}"
        suffix = 0
        value["report"] = name + ".log"
        while os.path.lexists(HOME / value["report"]):
            suffix += 1
            value["report"] = f"{name}-{suffix}.log"
        return value

    def short(self, value):
        """Send only what the dialog shows. The digest already binds the full inventory."""
        def largest(items):
            return heapq.nlargest(5, items, key=lambda path: self.sizes.get(path, 0))

        def changed_files(work, files):
            if len(files) <= 5:
                return files
            sizes = {}
            for parent, paths in groupby(files, key=lambda line: os.path.dirname(line[3:])):
                with suppress(OSError, Refused), directory(Path(work) / parent) as fd:
                    for line in paths:
                        with suppress(OSError):
                            sizes[line] = os.stat(os.path.basename(line[3:]), dir_fd=fd, follow_symlinks=False).st_size
            return heapq.nlargest(5, files, key=lambda line: sizes.get(line, 0))

        groups = []
        for row in value["groups"]:
            group = {k: row[k] for k in ("id", "title", "owner", "bytes", "required", "protected", "verified", "container", "count") if k in row}
            if row.get("protected"):
                commits, files = row.get("commits", []), row["files"]
                sample = changed_files(row["path"], files) if row.get("path") and len(commits) < 5 else files[:5]
                group.update(items=(commits[:5] + sample)[:5], total=len(commits) + len(files))
            else:
                items = row.get("names") or row["items"]
                group.update(items=largest(items), total=len(items))
            groups.append(group)
        reasons = {why: dict(items=largest(paths), total=len(paths)) for why, paths in self.reasons.items()}
        return dict(value, groups=groups, kept=len(self.kept), reasons=reasons)


def clone_info(source, saved):
    require(source == Path(os.environ.get("XDG_DATA_HOME") or HOME / ".local/share") / "herdr-director" and saved.get("mode") == "copy", "Personal checkout.")
    trees, heads = repository(source)
    origin = git(source, "config", "--get", "remote.origin.url")
    require(origin == "https://github.com/leo-kling/herdr-director.git" and list(trees) == [source]
            and heads == {"refs/heads/main": saved["commit"]} and not changes(source)
            and not git(source, "stash", "list") and not git(source, "rev-list", "--all", "--not", "--remotes=origin"),
            "Clone has local work or its origin changed.")
    for hook in children(source / ".git/hooks"):
        require(hook.name.endswith(".sample") or (hook.name in HOOKS and read(hook) == read(source / "hooks" / HOOKS[hook.name])),
                "Clone has personal Git hooks.")
    return inspect(source, repo=True)


def keychain(plan, selected):
    """Delete only the named accounts. Never request a value from the Keychain."""
    if sys.platform != "darwin" or os.environ.get("DIRECTOR_SECRETS") == "file":
        return
    accounts = []
    if "connections" in selected:
        for entry in record(DATA / "connections.json").get("connections", []):
            accounts.extend(f"{entry['id']}.{name}.{entry['key']}" for name in entry["secrets"])
    if "a2a" in selected:
        for file in children(DATA / "a2a"):
            if re.fullmatch("[a-f0-9]{64}\\.json", file.name):
                for entry in record(file).get("connections", []):
                    if entry.get("token_in") == "private":
                        accounts.append(f"a2a.{file.name[:12]}.{entry['id']}.token.{entry['key']}")
    if "workflows" in selected and plan.name:
        accounts.append("_" + plan.name)
    for account in accounts:
        run("/usr/bin/security", "delete-generic-password", "-s", "director", "-a", account, ok=(0, 44))


def locked(file):
    """Try the same inode again after unlink, even if a new file now has its name."""
    try:
        fcntl.flock(file, fcntl.LOCK_SH | fcntl.LOCK_NB)
        return False
    except BlockingIOError:
        return True


@contextmanager
def timer_file(parent, path):
    with open(os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent), "rb") as file:
        info = os.fstat(file.fileno())
        if not info.st_nlink:
            raise FileNotFoundError(path)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_size
                and info.st_uid == os.geteuid() and info.st_dev == os.fstat(parent).st_dev, f"Unexpected timer file at {path}")
        yield file


def stop_timers(plan):
    # A pulse changes both times. Check the original file instead, and never signal a PID.
    with directory(DATA) as parent, ExitStack() as opened:
        pending = []
        for path, before in plan.timers.items():
            try:
                file = opened.enter_context(timer_file(parent, path))
                require(os.path.samestat(before, os.fstat(file.fileno())), f"Timer changed at {path}. Check the list again.")
                if not locked(file):
                    continue  # An inactive file goes with Settings if selected.
                require(os.path.samestat(before, os.stat(path.name, dir_fd=parent, follow_symlinks=False)),
                        f"Timer changed at {path}. Check the list again.")
                os.unlink(path.name, dir_fd=parent)
                pending.append(file)
            except FileNotFoundError:
                pass  # The timer expired during removal.
            plan.paths["settings"].pop(path, None)
        end = time.monotonic() + 3
        while any(locked(file) for file in pending):
            require(time.monotonic() < end, "Still waiting for the keep-awake timer. Try again.")
            time.sleep(0.05)


def holder(path):
    """Which process holds this helper's exclusive lock? Refuse an ambiguous answer."""
    with directory(path.parent) as parent:
        with open(os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent), "rb") as file:
            if not locked(file):
                return None
            info = os.fstat(file.fileno())
    if sys.platform == "darwin":
        candidates = run("lsof", "-t", str(path)).stdout.decode().split()
    else:
        key = f"{os.major(info.st_dev):02x}:{os.minor(info.st_dev):02x}:{info.st_ino}"
        candidates = [parts[4] for parts in map(str.split, Path("/proc/locks").read_text().splitlines())
                      if len(parts) > 5 and parts[5] == key and parts[1] == "FLOCK"]
    require(len(candidates) == 1 and int(candidates[0]) > 1, f"Cannot identify the process using {path}.")
    return int(candidates[0])


def stop_helper(plan, path, tail):
    if not path.exists():
        return
    pid = holder(path)
    if pid is None:
        return
    command = run("ps", "-ww", "-p", str(pid), "-o", "command=").stdout.decode().strip()
    require(any(command.endswith(" " + str(mod / tail)) for mod in (plan.source / "mods/director", APP / "mods/director"))
            and holder(path) == pid, f"Cannot identify the process using {path}.")
    os.kill(pid, signal.SIGTERM)
    for _ in range(100):
        time.sleep(0.1)
        if holder(path) is None:
            return
    raise Refused(f"Still waiting for {path}. Try again.")


def stop(plan, selected):
    for key in selected & {"connections", "a2a", "workflows"}:
        for path, stamp in plan.paths[key].items():
            require(inspect(path)[1] == stamp, f"{path} changed. Check the list again.")
    stop_timers(plan)
    for terminal in sorted(plan.running, key=lambda a: a["role"] != "Lead"):
        require(terminal in agents(), "An agent changed. Check the list again.")
        run("hc", "kill", terminal["address"], ok=(0, 3))
    if DATA / "local" in plan.paths["models"] and read(DATA / "local/server.json"):
        require(inspect(DATA / "local")[1] == plan.paths["models"][DATA / "local"], "Local models changed.")
        run(sys.executable, "-IB", str(plan.source / "mods/director/bin/director-local"), "--data", str(DATA), "stop")
        plan.paths["models"][DATA / "local"] = inspect(DATA / "local")[1]
    stop_helper(plan, DATA / "workflows/bridge.lock", f"bin/director-workflow bridge --serve --data {DATA}")
    if plan.container:
        require(docker(plan.name) == plan.container, "The n8n container changed.")
        run("docker", "stop", plan.container, timeout=90)
    if plan.name and "workflows" in selected:
        remove_volume(plan)
    for path in children(DATA / "a2a/live"):
        if path.suffix == ".lock":
            stop_helper(plan, path, f"a2a/live.py --data {DATA} --bot {path.stem}")
    require(not agents(), "A Director agent is still running. Check the list again.")
    keychain(plan, selected)


def remove_copy(row):
    root, branch = Path(row["owner"]), row["branch"]
    slug = branch.split("/", 1)[1]
    if row["path"]:
        deadline = time.monotonic() + 2
        while True:
            try:
                disk.check_programs(Path(row["path"]))
                break
            except disk.Keep:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.1)
    require(all(row[k] == v for k, v in copy_info(root, slug, *repository(root)).items()),
            f"{branch} changed. Check the list again.")
    if row["path"]:
        require(not Path.cwd().is_relative_to(row["path"]), f"Leave {row['path']} first.")
        git(root, "worktree", "remove", *(["--force"] if row["files"] else []), "--", row["path"])
    trees, heads = repository(root)
    ref = "refs/heads/" + branch
    require(not any(tree.get("branch") == ref for tree in trees.values()) and heads.get(ref) == row["tip"],
            f"The branch moved. Kept {branch}.")
    delete_ref(root, ref, row)
    if row["path"]:
        rmdir(root / ".director/worktrees")


def remove_line(root, row):
    path = root / ".git/info/exclude"
    raw = read(path)
    require(digest(raw.hex()) == row["revision"], f"{path} changed.")
    with directory(path.parent) as parent:
        with open(os.open(path.name, os.O_RDWR | os.O_NOFOLLOW, dir_fd=parent), "r+b") as file:
            require(os.fstat(file.fileno()).st_nlink == 1 and file.read() == raw, f"{path} changed.")
            file.truncate(len(raw) - row["bytes"])


def rmdir(path):
    with suppress(FileNotFoundError, OSError):
        with directory(path.parent) as fd:
            os.rmdir(path.name, dir_fd=fd)


def apply(plan, selected):
    """Share the installer's locks all the way through removing its clone."""
    acquire = runpy.run_path(str(plan.source / "mods/director/bin/director-update"))["installation_locks"]
    gate, lock = acquire(DATA)
    try:
        require(record(DATA / "install.json") == plan.saved, "The installation changed. Check the list again.")
        with ExitStack() as locks:
            for root in plan.roots:
                if not any(row["id"] in selected and row["owner"] == str(root) for row in plan.groups):
                    continue
                try:
                    parent = locks.enter_context(directory(root / ".director"))
                    fd = os.open("dev-number.lock", os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
                except FileNotFoundError:
                    continue
                locks.callback(os.close, fd)
                require(stat.S_ISREG(os.fstat(fd).st_mode), "Unknown project lock.")
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return remove_selected(plan, selected, gate, lock)
    finally:
        os.close(lock)
        os.close(gate)


def remove_selected(plan, selected, gate, lock):
    """Do the installer step last so an interrupted cleanup still has its command."""
    stop(plan, selected)
    for row in plan.groups:
        key = row["id"]
        if key in selected and row.get("branch"):
            remove_copy(row)
    for row in plan.groups:
        key = row["id"]
        if key not in selected or key in ("clone", "install") or row.get("branch"):
            continue
        project = key.startswith(("notes-", "runs-", "exclude-"))
        if project:
            root = Path(row["owner"])
            private = root / ".director"
            trees, heads = repository(root)
            if key.startswith("exclude-"):
                if not children(private):
                    remove_line(root, row)
                else:
                    plan.keep(root, "Kept the exclude line while project data remains.")
                continue
        folders = set()
        for path, stamp in plan.paths[key].items():
            if project:
                path = Path(path)
            if path == DATA / "layout.lock":  # The installer still takes this lock.
                continue
            if key.startswith("notes-") and path.name == "worktree.json":
                slug = path.parent.name
                work = private / "worktrees" / slug
                if work in trees or os.path.lexists(work) or "refs/heads/director/" + slug in heads:
                    plan.keep(path, "The copy or branch remains.")
                    continue
            inspect(path, erase=stamp)
            if project:
                folders.update(p for p in path.parents if p.is_relative_to(private))
        if project:
            folders.update([private / "worktrees", private / "runs", private])
            for folder in sorted(folders, key=lambda p: -len(p.parts)):
                rmdir(folder)
    if "cache" in selected:
        rmdir(CACHE)
    if selected & {"connections", "a2a", "workflows"}:
        rmdir(DATA / "secrets")
    require(record(DATA / "install.json") == plan.saved, "The installation changed. Check the list again.")
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(_DIRECTOR_GATE_FD=str(gate), _DIRECTOR_LOCK_FD=str(lock))
    env.pop("_DIRECTOR_CLEAR_REMOVED", None)
    if "backups" in selected:
        env["_DIRECTOR_CLEAR_REMOVED"] = "yes"
    done = subprocess.run(["bash", str(plan.source / "install.sh"), "--uninstall"], cwd=HOME, env=env, pass_fds=(gate, lock),
                          stdin=subprocess.DEVNULL, capture_output=True, text=True, errors="replace")
    if done.stderr:
        print(done.stderr, end="", file=sys.stderr)
    require(not done.returncode, "The installer stopped. Run the same command again.")
    for line in done.stdout.splitlines():
        if "left in place" in line or "your changes" in line:
            plan.keep(line.strip(), "Edited installation file.")
    if "clone" in selected:
        _, stamp = clone_info(plan.source, plan.saved)
        inspect(plan.source, repo=True, erase=stamp)
    if "settings" in selected:
        layout = DATA / "layout.lock"
        with suppress(FileNotFoundError):
            if layout in plan.paths["settings"]:
                inspect(layout, erase=plan.paths["settings"][layout])
            if children(DATA) == [DATA / "install.lock"]:
                with directory(DATA) as parent:
                    os.unlink("install.lock", dir_fd=parent)
                rmdir(DATA)
    result = plan.preview()
    for group in result["groups"]:
        if group["id"] not in selected:
            plan.keep(f"{group['owner']} · {group['title']}", "Not selected.")
    return dict(removed=True, groups=result["groups"], agents=plan.running, selected=sorted(selected),
                kept=plan.kept, reasons=plan.reasons, package=plan.package)


def show(items):
    for item in items[:5]:
        print("    " + " ".join(item.splitlines()))
    if len(items) > 5:
        print(f"    and {len(items) - 5} more")


def stays(value):
    for reason, paths in value["reasons"].items():
        print(f"Keep · {reason} ({len(paths)})")
        show(paths)


def describe(value, selected):
    print("Remove Director from Herdr. Herdr stays installed.")
    if value.get("awake"):
        print("Director will stop keeping this computer awake.")
    for agent in value["agents"]:
        print(f"  Stop {agent['role']} ({agent['address']}) in {agent['owner']}")
    for row in value["groups"]:
        mark = "x" if row["id"] in selected else " "
        count = f" ({row['count']})" if "count" in row else ""
        print(f"[{mark}] {row['owner']} · {row['title']}{count} · {row['bytes']:,} bytes  ({row['id']})")
        items = row.get("names") or row["items"]
        if row["id"] == "install":
            items = [item for item in items if "/.git/hooks/" in item]
        if row.get("verified") is False:
            print("    Director cannot prove that it made this branch.")
        show(row.get("commits", []) + row.get("files", []) if row.get("protected") else items)
        if row.get("container"):
            print("    Stop Director’s n8n even if you keep its data.")
        if row.get("protected"):
            print("    Separate confirmation required. Excluded from Remove everything.")
    stays(value)
    print(flush=True)


def choose(value, args, agree):
    optional = {r["id"] for r in value["groups"] if not r.get("protected") and not r.get("required")}
    protected = {r["id"] for r in value["groups"] if r.get("protected")}
    selected = optional.copy() if args.everything else set(args.remove)
    require(selected <= optional and set(args.discard) <= protected, "Unknown or protected choice. Check the list again.")
    if args.preview:
        require(args.preview == value["preview"], "The list changed. Preview again before removing Director.")
    preview = args.dry_run or (args.json and not args.yes)
    if args.json and preview:
        print(json.dumps({**value, "selected": sorted(selected | {"install"})}))
    elif not args.json:
        describe(value, selected | {"install"})
    if preview:
        return None
    if not args.yes and not (args.everything or args.remove or args.discard):
        try:
            with open("/dev/tty", "r+b", buffering=0) as tty:
                tty.write(b"Enter to remove Director and keep my data, all to remove everything, or group IDs separated by spaces. Type n to cancel.\n> ")
                reply = tty.readline()
        except OSError:
            raise Refused("Run in a terminal to choose, or use --yes. Nothing was changed.") from None
        answer = reply.decode().strip()
        require(reply and answer not in ("n", "no"), "Nothing was changed.")
        selected = optional if answer == "all" else set(answer.split())
        require(selected <= optional | protected, "Unknown group. Nothing was changed.")
        if selected:
            describe(value, selected | {"install"})
    selected.update(args.discard)
    if selected & protected:
        confirmed = args.preview and args.confirm_work == value["preview"]
        agree("Permanently discard " + ", ".join(sorted(selected & protected)) + "?", confirmed)
    agree("Remove Director and the selected data?", args.yes)
    return selected | {"install"}


def main(args, source, saved, agree):
    try:
        for key in list(os.environ):
            if key.startswith("GIT_"):
                del os.environ[key]
        os.environ["GIT_OPTIONAL_LOCKS"] = "0"
        extra = [str(Path(project).absolute()) for project in args.project]
        if (Path.cwd() / ".director").is_dir():
            extra.append(str(Path.cwd()))
        plan = Inventory(source, saved, extra)
        value = plan.preview()
        if args.short:
            require(args.json and args.dry_run, "Use --short with --dry-run --json.")
            value = plan.short(value)
        selected = choose(value, args, agree)
        if selected is None:
            return
        own = any(agent["address"] == os.environ.get("HC_TERMINAL_ID") for agent in plan.running)
        if args.detach or own:
            if args.detach:
                require(args.preview and args.yes, "Preview and confirm first.")
            path = HOME / value["report"]
            command = [sys.executable, "-IB", str(source / "mods/director/bin/herdr-director"),
                       "uninstall", "--json", "--yes", "--preview", value["preview"]]
            for root in extra:
                command.extend(["--project", root])
            for group in value["groups"]:
                if group["id"] in selected and not group.get("required"):
                    command.extend(["--discard" if group.get("protected") else "--remove", group["id"]])
            if "--discard" in command:
                command.extend(["--confirm-work", value["preview"]])
            env = dict(os.environ, DIRECTOR_SHARED="1")
            env.pop("DIRECTOR_JOB", None)
            env.pop("HC_TERMINAL_ID", None)
            with directory(HOME) as home:
                fd = os.open(path.name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=home)
            with os.fdopen(fd, "w") as out:
                subprocess.Popen(command, cwd=HOME, env=env, stdin=subprocess.DEVNULL,
                                 stdout=out, stderr=out, start_new_session=True)
            print(json.dumps({"result": str(path)}) if args.json else f"Removal continues. Read the report in {path}", flush=True)
            return
        result = apply(plan, selected)
        if args.json:
            print(json.dumps(result))
        else:
            print("Director is removed from Herdr.")
            stays(result)
            if plan.package:
                print("Now use the tool that installed the package. " + plan.package)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, Refused, disk.Keep) as exc:
        sys.exit(f"Removal stopped. {exc}")
