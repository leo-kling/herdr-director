"""Plan before stopping anything. A caller can select group IDs, never paths to delete."""
from __future__ import annotations

import fcntl
import hashlib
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
from pathlib import Path

FOLDER = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
HOME = Path.home()
APP = Path(os.environ.get("HERDR_APP_HOME") or HOME / ".config/herdr-app").absolute()
DATA = APP / "data/director"
CACHE = Path(os.environ.get("XDG_CACHE_HOME") or HOME / ".cache") / "director"
SETTINGS = set("""acp-queue.json addons.json agents.json auto-issue.json chat config.json disk.json events forge
    icon-offer.json inboxes issue-queue.json lead-prompts lead-sessions leads.json pins reader side.json sign startup.json
    state.json tasks team team-drafts ticket-queue.json update.json""".split())
NOTES = set("""tickets.json tickets.lock dev-number.lock lead-state.md learned.md memory.md github.json disk.json
    .gitignore""".split())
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


def run(*args, ok=(0,), timeout=30):
    """No command output in errors. Git must never inherit the caller's repository."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    try:
        done = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                              cwd=HOME, env={**env, "LC_ALL": "C", "GIT_OPTIONAL_LOCKS": "0"})
    except (OSError, subprocess.TimeoutExpired):
        raise Refused(f"Cannot run {args[0]} {args[1]}.") from None
    require(done.returncode in ok, f"Could not verify or finish {args[0]} {args[1]}.")
    return done


def git(root, *args):
    return os.fsdecode(run("git", "-C", root, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                           "-c", "core.untrackedCache=false", *args).stdout).rstrip("\n")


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
        stamp.update(os.fsencode(repr((name, mode, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns))))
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


def agents():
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
        found.append(dict(address=address, owner=root, role=role, created=term.get("created_ms"),
                          identity=digest([marker, labels.get("director.instance"), term.get("pid")])))
    return sorted(found, key=lambda a: a["address"])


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


def changes(work):
    files = git(work, "-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all", "--ignored",
                "--ignore-submodules=none", "--no-renames").splitlines()
    require(all(line.startswith("H ") for line in git(work, "ls-files", "-v", "-z").split("\0") if line),
            "Git may be hiding changes.")
    return files


def check_admin(root, work):
    link = os.fsdecode(read(work / ".git")).strip()
    admin = Path(link.removeprefix("gitdir: "))
    require(link.startswith("gitdir: ") and admin.parent == root / ".git/worktrees"
            and read(admin / "gitdir").rstrip() == os.fsencode(work / ".git") and read(admin / "commondir").strip() == b"../..",
            "The worktree does not point back to this project.")
    require(not any(p.name in ("rebase-apply", "rebase-merge", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "index.lock")
                    or p.is_symlink() for p in children(admin)), "Git is busy or its files are linked.")


def copy_info(root, slug, trees, heads):
    """A prefix is not proof. Match the launch record, registration, ref and original branch creation."""
    branch = "director/" + slug
    work = root / ".director/worktrees" / slug
    ref = "refs/heads/" + branch
    tip = heads.get(ref)
    path = root / ".director/runs" / slug / "worktree.json"
    saved = record(path)
    start, base = saved.get("commit", ""), saved.get("base", "")
    require(tip and saved.get("branch") == branch and re.fullmatch("[0-9a-f]{40,64}", start)
            and base in heads and not base.startswith("refs/heads/director/"), "No matching Director record and local base.")
    require(not git(root, "for-each-ref", "--format=%(symref)", ref), "The branch is symbolic.")
    born = git(root, "reflog", "show", "--format=%H %gs", ref).splitlines()
    require(born and born[-1] == f"{start} branch: Created from {start}", "Cannot verify who created the branch.")
    git(root, "merge-base", "--is-ancestor", start, tip)
    commits = git(root, "log", "--format=%h %s", heads[base] + ".." + tip).splitlines()
    checkouts = [p for p, tree in trees.items() if tree.get("branch") == ref]
    require(not checkouts or checkouts == [work], "Checked out somewhere else.")
    files, size, stamp = [], 0, None
    if work in trees or os.path.lexists(work):
        tree = trees.get(work, {})
        require(checkouts and tree.get("HEAD") == tip and "locked" not in tree and "prunable" not in tree,
                "The copy is locked, missing or on a different branch.")
        check_admin(root, work)
        size, stamp = inspect(work, copy=True)
        files = changes(work)
    return dict(branch=branch, tip=tip, base=base, into=heads[base], files=files, commits=commits,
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
        self.running, self.container, self.name = agents(), None, None
        self.roots = projects(extra, self.running)
        for root in self.roots:
            try:
                self.project(root)
            except (OSError, Refused, ValueError) as error:
                self.keep(root, error)
        self.computer()

    def keep(self, path, why):
        self.kept.append(f"{path} · {why}")

    def group(self, key, title, paths=(), owner="Computer", **more):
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
            row["bytes"] += size
        self.groups.append(row)
        return row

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
                self.keep(root, branch + " · unknown branch")
                continue
            try:
                info = copy_info(root, slug, trees, heads)
            except (OSError, Refused, ValueError) as exc:
                # A legacy copy can hold work too. Report it even though it cannot be selected.
                details = []
                if "refs/heads/" + branch in heads:
                    with suppress(Refused):
                        details.extend(git(root, "log", "--format=%h %s", "HEAD.." + heads["refs/heads/" + branch]).splitlines())
                checkout = work / slug
                if checkout in trees:
                    with suppress(Refused, OSError):
                        size, _ = inspect(checkout, copy=True)
                        details.append(f"{size:,} bytes")
                        check_admin(root, checkout)
                        details.extend(changes(checkout))
                self.keep(root, " · ".join([branch, str(exc), *details]))
                continue
            verified = True
            self.group("copy-" + slug, branch, owner=root, protected=bool(info["files"] or info["commits"]), **info)
        notes = []
        for entry in entries:
            if entry.name == "runs":
                for run_dir in children(entry):
                    if run_dir.is_symlink() or not run_dir.is_dir():
                        self.keep(run_dir, "Unknown run file.")
                        continue
                    for file in children(run_dir):
                        if file.name in ("brief.md", "report.json", "worktree.json", "role.md", "implement.md", "bridge.log", "dev.log", "notes.md"):
                            notes.append(file)
                        else:
                            self.keep(file, "Unknown run file.")
            elif entry.name == ".gitignore" and read(entry) != b"/.gitignore\n/lead-state.md\n/memory.md\n/.lead-state.md.*.tmp\n/.memory.md.*.tmp\n":
                self.keep(entry, "Personal ignore rules.")
            elif entry.name.removesuffix(".lock") in NOTES or entry.name in NOTES:
                notes.append(entry)
            elif entry != work:
                self.keep(entry, "Unknown project file.")
        if notes:
            self.group("notes", "Tickets, runs and notes", notes, root)
        exclude = root / ".git/info/exclude"
        raw = read(exclude)
        if b"/.director/" in raw.splitlines():
            # A pre-existing rule is not ours. Worktree add appends immediately before writing its first record.
            when = exclude.stat().st_mtime
            near = any(0 <= path.stat().st_mtime - when <= 2 for path in self.paths.get("notes-" + digest(str(root))[:12], {})
                       if path.name == "worktree.json")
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
                    install["bytes"] += path.lstat().st_blocks * 512 if path.is_symlink() else inspect(path)[0]
                install["items"].append(str(path))
            except FileNotFoundError:
                pass
        for name, tool in HOOKS.items():
            path = self.source / ".git/hooks" / name
            if self.source.joinpath(".git").is_dir() and path.is_file() and not path.is_symlink():
                if read(path) == read(self.source / "hooks" / tool):
                    install["items"].append(str(path))
                    install["bytes"] += path.stat().st_blocks * 512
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
                self.keep(path, "Unknown private file.")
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
        for path in children(DATA):
            if path.name.removesuffix(".lock") in SETTINGS or re.fullmatch(r"(restart(-t[0-9a-f]+)?|store(-[a-f0-9]{16})?)\.json", path.name):
                prefs.append(path)
            elif path.name not in {"install.json", "install.lock", "layout.json", "lead", "migration", "startup-window.json",
                                  "removed", "secrets", *(p.name for paths in self.paths.values() for p in paths)} and path.name != self.saved.get("rollback"):
                self.keep(path, "Draft or unknown file.")
        self.group("settings", "Settings, team and history", prefs)
        self.group("cache", "Cache", [p for p in children(CACHE) if p.name in ("compiled", "claude") or
                                       re.fullmatch(r"(status-cache|agy-path|agy-usage|agy-models|claude-limits)\.json(\.lock)?", p.name)])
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
        value = dict(groups=rows, agents=self.running, kept=self.kept, projects=list(map(str, self.roots)), package=self.package)
        value["preview"] = digest([value, {key: list(paths.values()) for key, paths in self.paths.items()
                                          if key not in ("cache", "settings")}])
        name = f".director-removal-{value['preview'][:12]}"
        suffix = 0
        value["report"] = name + ".log"
        while os.path.lexists(HOME / value["report"]):
            suffix += 1
            value["report"] = f"{name}-{suffix}.log"
        return value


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


def holder(path):
    """Which process holds this helper's exclusive lock? Refuse an ambiguous answer."""
    with directory(path.parent) as parent:
        with open(os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent), "rb") as file:
            try:
                fcntl.flock(file, fcntl.LOCK_SH | fcntl.LOCK_NB)
                return None
            except BlockingIOError:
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
    require(all(row[k] == v for k, v in copy_info(root, slug, *repository(root)).items()),
            f"{branch} changed. Check the list again.")
    if row["path"]:
        require(not Path.cwd().is_relative_to(row["path"]), f"Leave {row['path']} first.")
        git(root, "worktree", "remove", *(["--force"] if row["files"] else []), "--", row["path"])
    trees, heads = repository(root)
    ref = "refs/heads/" + branch
    require(not any(tree.get("branch") == ref for tree in trees.values()) and heads.get(row["base"]) == row["into"],
            f"The branch or its base moved. Kept {branch}.")
    git(root, "update-ref", "--no-deref", "-d", ref, row["tip"])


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
        if key.startswith(("notes-", "exclude-")):
            root = Path(row["owner"])
            trees, heads = repository(root)
            if children(root / ".director/worktrees") or any(p.parent == root / ".director/worktrees" for p in trees) or any(
                    ref.startswith("refs/heads/director/") for ref in heads):
                plan.keep(root, "Kept project records while copies or branches remain.")
                continue
            if key.startswith("exclude-"):
                if not children(root / ".director"):
                    remove_line(root, row)
                else:
                    plan.keep(root, "Kept the exclude line while project data remains.")
                continue
        for path, stamp in plan.paths[key].items():
            inspect(path, erase=stamp)
            if key.startswith("notes-") and path.parent.parent.name == "runs":
                rmdir(path.parent)
        if key.startswith("notes-"):
            for name in ("worktrees", "runs", ""):
                rmdir(root / ".director" / name)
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
    plan.kept.extend(line.strip() for line in done.stdout.splitlines() if "left in place" in line or "your changes" in line)
    if "clone" in selected:
        _, stamp = clone_info(plan.source, plan.saved)
        inspect(plan.source, repo=True, erase=stamp)
    if "settings" in selected:
        with suppress(FileNotFoundError):
            if children(DATA) == [DATA / "install.lock"]:
                with directory(DATA) as parent:
                    os.unlink("install.lock", dir_fd=parent)
                rmdir(DATA)
    kept = [f"{g['owner']} · {g['title']}" for g in plan.preview()["groups"] if g["id"] not in selected]
    return dict(removed=True, kept=plan.kept + kept, package=plan.package)


def describe(value, selected):
    print("Remove Director from Herdr. Herdr stays installed.")
    for agent in value["agents"]:
        print(f"  Stop {agent['role']} ({agent['address']}) in {agent['owner']}")
    for row in value["groups"]:
        mark = "x" if row["id"] in selected else " "
        print(f"[{mark}] {row['owner']} · {row['title']} · {row['bytes']:,} bytes  ({row['id']})")
        for name in row.get("names", []):
            print("    " + name)
        items = row["items"]
        if row["id"] == "install":
            items = [item for item in items if "/.git/hooks/" in item]
        for item in items[:6]:
            print("    " + item)
        if row.get("container"):
            print("    Stop Director’s n8n even if you keep its data.")
        if row.get("protected"):
            print("    Separate confirmation required. Excluded from Remove everything.")
        for line in row.get("commits", []) + row.get("files", []):
            print("    " + line)
    for item in value["kept"]:
        print("Keep · " + item)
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
        agree("Permanently discard the listed work in " + ", ".join(sorted(selected & protected)) + "?", confirmed)
    agree("Remove Director and the selected data?", args.yes)
    return selected | {"install"}


def main(args, source, saved, agree):
    try:
        extra = list(args.project)
        if (Path.cwd() / ".director").is_dir():
            extra.append(str(Path.cwd()))
        plan = Inventory(source, saved, extra)
        value = plan.preview()
        selected = choose(value, args, agree)
        if selected is None:
            return
        if args.detach:
            require(args.preview and args.yes, "Preview and confirm first.")
            path = HOME / value["report"]
            with directory(HOME) as home:
                fd = os.open(path.name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=home)
            with os.fdopen(fd, "w") as out:
                subprocess.Popen([sys.executable, "-IB", str(source / "mods/director/bin/herdr-director"),
                                  *[arg for arg in sys.argv[1:] if arg != "--detach"]], stdin=subprocess.DEVNULL,
                                 stdout=out, stderr=out, start_new_session=True)
            print(json.dumps({"result": str(path)}))
            return
        result = apply(plan, selected)
        if args.json:
            print(json.dumps(result))
        else:
            print("Director is removed from Herdr.")
            for line in result["kept"]:
                print("Keep · " + line)
            if plan.package:
                print("Now use the tool that installed the package. " + plan.package)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, Refused) as exc:
        sys.exit(f"Removal stopped. {exc}")
