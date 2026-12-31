"""Git discovery and reversible, fingerprinted worktree and branch operations."""
import hashlib
import os
import re
import stat
import subprocess
from pathlib import Path

from .records import digest, exists, file_hash, identity, owned, slug_ok, sync


def run(cwd, *args, allow_missing=False):
    # Don't inherit a caller's index, repository, trace targets or config overrides.
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT="0",
               GIT_NO_LAZY_FETCH="1", GIT_OPTIONAL_LOCKS="0")
    result = subprocess.run(["git", "-c", "core.hooksPath=" + os.devnull, "-c", "core.fsmonitor=false",
                             *args], cwd=cwd, env=env, stdin=subprocess.DEVNULL, capture_output=True)
    if allow_missing and result.returncode == 1:
        return None
    if result.returncode:
        raise ValueError(f"git {args[0]} failed in {cwd}")
    return result.stdout


def tree_hash(root, skip=()):
    """Include ignored files, empty directories, modes and literal link targets."""
    total = hashlib.sha256()

    def visit(directory):
        for path in sorted(directory.iterdir()):
            if path in skip:
                continue
            st = path.lstat()
            if st.st_uid != os.getuid() or st.st_dev != device or path.name.casefold() == ".git":
                raise ValueError(f"unsafe or nested project content: {path}")
            total.update(os.fsencode(path.relative_to(root)) + b"\0" + str(st.st_mode).encode() + b"\0")
            if stat.S_ISDIR(st.st_mode):
                visit(path)
            elif stat.S_ISLNK(st.st_mode):
                total.update(os.fsencode(os.readlink(path)) + b"\0")
            elif stat.S_ISREG(st.st_mode):
                total.update(file_hash(path))
            else:
                raise ValueError(f"unsupported file in migration: {path}")

    device = identity(root)["dev"]
    visit(root)
    return total.hexdigest()


def _pointer(path, prefix=""):
    owned(path)
    text = path.read_text().removesuffix("\n")
    if not text.startswith(prefix) or "\n" in text:
        raise ValueError(f"invalid Git pointer: {path}")
    return Path(os.path.abspath(path.parent / text[len(prefix):]))


def _idle(admin):
    for name in ("config", "config.worktree", "index", "HEAD"):
        if exists(admin / name):
            owned(admin / name)
    for name in ("index.lock", "HEAD.lock", "config.lock", "packed-refs.lock", "MERGE_HEAD",
                 "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_LOG"):
        if exists(admin / name):
            raise BlockingIOError(f"Git operation in progress: {admin / name}")


def _records(root, common):
    raw = run(root, "worktree", "list", "--porcelain", "-z").decode()
    trees = {}
    for block in raw.rstrip("\0").split("\0\0"):
        fields = {}
        for line in block.split("\0"):
            key, _, value = line.partition(" ")
            if key in fields:
                raise ValueError(f"duplicate worktree field in {root}")
            fields[key] = value
        if ("worktree" not in fields or not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", fields.get("HEAD", ""))
                or not fields.get("branch", "refs/heads/").startswith("refs/heads/")):
            raise ValueError(f"invalid worktree registration in {common}")
        path = Path(fields["worktree"])
        if not trees:
            # With --separate-git-dir Git may print the admin path for the main tree.
            if path not in (root, common):
                raise ValueError(f"not the main checkout: {root}")
            path = root
        if (not path.is_absolute() or path in trees or "bare" in fields
                or ("branch" in fields) == ("detached" in fields)):
            raise ValueError(f"ambiguous Git registration: {path}")
        if "locked" in fields:
            raise ValueError(f"locked worktree: {path}")
        trees[path] = fields
    return trees


def _refs(root):
    refs, config = {}, {}
    for line in run(root, "for-each-ref", "--format=%(refname:strip=2) %(objectname) %(symref)",
                    "refs/heads").decode().splitlines():
        name, oid, symbolic = line.split(" ", 2)
        if symbolic and name.startswith(("claudex/", "director/")):
            raise ValueError(f"symbolic branch in {root}: {name}")
        refs[name] = oid
    # Keep upstream and other branch settings bound without journaling their values.
    for entry in run(root, "config", "--local", "--null", "--list").split(b"\0"):
        key, _, value = entry.partition(b"\n")
        if key.startswith(b"branch."):
            name, _, field = key[7:].rpartition(b".")
            config.setdefault(name.decode(), []).append(digest(field + b"\0" + value))
    return refs, config


def _branch(fields):
    return fields.get("branch", "").removeprefix("refs/heads/") or None


def _conflicts(name, others):
    name = name.casefold()
    return any(name == other.casefold() or name.startswith(other.casefold() + "/")
               or other.casefold().startswith(name + "/") for other in others)


def _snapshot(path, admin):
    index = run(path, "ls-files", "--stage", "-z")
    if any(entry.startswith(b"160000 ") for entry in index.split(b"\0")) or exists(admin / "modules"):
        raise ValueError(f"submodule worktree: {path}")
    return {"identity": identity(path), "admin": str(admin), "admin_id": identity(admin),
            "index": digest(index), "status": digest(run(path, "status", "--porcelain", "--ignored", "-z")),
            "files": tree_hash(path, (path / ".git",))}


def discover(root):
    if not exists(root / ".git"):
        if any(exists(parent / ".git") for parent in root.parents) or (
                exists(root / "HEAD") and exists(root / "objects")):
            raise ValueError(f"not a verified project root: {root}")
        return None
    return Repo(root)


class Repo:
    def __init__(self, root):
        self.root = root
        dot = root / ".git"
        common = dot if stat.S_ISDIR(dot.lstat().st_mode) else _pointer(dot, "gitdir: ")
        if common.resolve() != common or any(common.is_relative_to(root / name)
                                             for name in (".claudex", ".director")):
            raise ValueError(f"unsafe Git directory: {common}")
        self.common = common
        self.identity = identity(common)
        _idle(common)
        paths = run(root, "rev-parse", "--path-format=absolute", "--git-common-dir",
                    "--git-dir", "--show-toplevel").decode().splitlines()
        if paths != [str(common), str(common), str(root)]:
            raise ValueError(f"expected main checkout: {root}")
        self.exclude = common / "info/exclude"
        if exists(self.exclude.parent):
            owned(self.exclude.parent, directory=True)
            if exists(self.exclude):
                owned(self.exclude)

    def untracked(self, stage=None):
        names = [".claudex", ".director"]
        if stage:
            names.append(stage.name.casefold())
        tracked = run(self.root, "ls-files", "-z", "--", *[":(icase,literal)" + name for name in names])
        if run(self.root, "rev-parse", "--verify", "--quiet", "HEAD", allow_missing=True):
            heads = run(self.root, "ls-tree", "--name-only", "-z", "HEAD").split(b"\0")
            tracked = tracked or any(os.fsdecode(path).casefold() in names for path in heads)
        if tracked:
            raise ValueError(f"tracked metadata or stage under {self.root}")

    def slug_branches(self, prefix):
        refs = run(self.root, "for-each-ref", "--format=%(refname:strip=2)", f"refs/heads/{prefix}/")
        return [name for name in os.fsdecode(refs).splitlines() if slug_ok(name.partition("/")[2])]

    def initial_branches(self):
        """Bind a new project without planning moves or inspecting unrelated worktrees."""
        self.untracked()
        for name in self.slug_branches("claudex"):
            raise ValueError(f"orphan branch {name} in {self.root}")
        return self.slug_branches("director")

    def ignored(self, names):
        for name in names:
            if run(self.root, "check-ignore", "--no-index", "-q", "--", name + "/", allow_missing=True) is None:
                raise ValueError(f"migration path not ignored: {self.root / name}")

    def inventory(self, displaced=None, registrations=None):
        """Check all reciprocal pointers. Allow only the specific mid-move mismatch."""
        self.trees = registrations or _records(self.root, self.common)
        self.refs, self.config = _refs(self.root)
        self.owners, self.admins = {}, {}
        worktrees = self.common / "worktrees"
        if exists(worktrees):
            owned(worktrees, directory=True)
        for registered, fields in self.trees.items():
            path = displaced[1] if displaced and registered == displaced[0] else registered
            if ("prunable" in fields and registered == path or not exists(path)
                    or path.resolve() != path):
                raise ValueError(f"missing or unsafe registered worktree: {registered}")
            owned(path, directory=True)
            branch = _branch(fields)
            if branch:
                if branch in self.owners or self.refs.get(branch, "0" * len(fields["HEAD"])) != fields["HEAD"]:
                    raise ValueError(f"ambiguous branch at {path}: {branch}")
                self.owners[branch] = path
            if path == self.root:
                self.admins[path] = self.common
                continue
            admin = _pointer(path / ".git", "gitdir: ")
            if admin.parent != worktrees or admin in self.admins.values():
                raise ValueError(f"invalid admin directory for {path}")
            owned(admin, directory=True)
            if (_pointer(admin / "gitdir") != registered / ".git"
                    or _pointer(admin / "commondir") != self.common):
                raise ValueError(f"broken backlink between {path} and {admin}")
            _idle(admin)
            self.admins[path] = admin
        if exists(worktrees) and set(worktrees.iterdir()) != set(self.admins.values()) - {self.common}:
            raise ValueError(f"unrecognized registration in {worktrees}")

    def _tip(self, name):
        return {"oid": self.refs[name], "config": self.config.get(name, [])}

    def _branch_state(self, name, other):
        names = set(self.refs) | set(self.config) | set(self.owners)
        if name not in self.refs or _conflicts(other, names) or _conflicts(name, names - {name}):
            raise ValueError(f"branch missing or collision: {name} -> {other} in {self.root}")
        for branch in (name, other):
            ref = self.common / "refs/heads" / branch
            for directory in (self.common / "refs", self.common / "refs/heads", ref.parent):
                if exists(directory):
                    owned(directory, directory=True)
            if exists(ref):
                owned(ref)
                if branch == other:
                    raise ValueError(f"occupied branch target: {ref}")
            if exists(ref.with_suffix(".lock")):
                raise BlockingIOError(f"branch update in progress: {ref}")
        path = self.owners.get(name)
        return {"name": name, "tip": self._tip(name), "owner": str(path) if path else None,
                "snapshot": _snapshot(path, self.admins[path]) if path and path != self.root else None}

    def _move_state(self, path, registered):
        fields = self.trees[registered]
        name = _branch(fields)
        admin = self.admins[path]
        # Absolute pointers make an interrupted directory rename provable from
        # the two original files before asking Git to repair the backlink.
        if (name and name not in self.refs or (path / ".git").read_text() != f"gitdir: {admin}\n"
                or (admin / "gitdir").read_text() != f"{registered / '.git'}\n"):
            raise ValueError(f"unverified worktree pointers or tip: {path}")
        return {"head": fields["HEAD"], "branch": name, "tip": self._tip(name) if name else None,
                "snapshot": _snapshot(path, admin), "gitfile": (path / ".git").read_text()}

    def plan(self, meta, stage, *, downgrade=False, preserve_branches=()):
        self.inventory()
        self.untracked(stage)
        has_metadata = exists(meta)
        old = self.root / ".claudex"
        new = self.root / ".director"
        if downgrade:
            old, new = new, old
        prefix = meta.name[1:] + "/"
        moves, returns, branches, paths = [], [], [], set()
        for path in self.trees:
            if path == self.root:
                continue
            if path.is_relative_to(stage) or any(
                    path != other and other != self.root and path.is_relative_to(other) for other in self.trees):
                raise ValueError(f"nested worktree: {path}")
            if not (path.is_relative_to(old) or path.is_relative_to(new)):
                continue
            slug = path.name
            if (not slug_ok(slug) or path.parent != meta / "worktrees"
                    or _branch(self.trees[path]) not in (None, prefix + slug)
                    or identity(path)["dev"] != identity(self.root)["dev"]):
                raise ValueError(f"unexpected worktree: {path}")
            paths.add(path)
            snapshot = self._move_state(path, path)
            if meta == old:
                for source, dest, steps in ((path, stage / slug, moves),
                                            (stage / slug, new / "worktrees" / slug, returns)):
                    steps.append({"kind": "project.move",
                                  "args": {"src": str(source), "dst": str(dest), "slug": slug},
                                  "before": dict(snapshot, path=str(source), backlink=str(source / ".git") + "\n"),
                                  "after": dict(snapshot, path=str(dest), backlink=str(dest / ".git") + "\n")})
        source_prefix, dest_prefix = old.name[1:] + "/", new.name[1:] + "/"
        for name in self.refs:
            if not has_metadata and name.startswith(dest_prefix) and slug_ok(name[len(dest_prefix):]):
                raise ValueError(f"orphan branch {name} in {self.root}")
            if not name.startswith(source_prefix) or not slug_ok(name[len(source_prefix):]):
                continue
            if meta != old or not has_metadata:
                raise ValueError(f"orphan branch {name} in {self.root}")
            if downgrade and name in preserve_branches:
                if self.owners.get(name) in paths:
                    raise ValueError(f"pre-existing branch now in a managed worktree: {name}")
                continue
            slug = name[len(source_prefix):]
            target = dest_prefix + slug
            before = self._branch_state(name, target)
            if self.owners.get(name) in paths:
                before["owner"] = str(new / "worktrees" / slug)
            branches.append({"kind": "project.branch", "args": {"slug": slug},
                             "before": before, "after": dict(before, name=target)})
        return paths, moves, returns, branches

    def branch(self, action, downgrade=False):
        slug = action["args"]["slug"]
        if not slug_ok(slug):
            raise ValueError(f"invalid branch slug in {self.root}")
        self.inventory()
        old, new = "claudex/" + slug, "director/" + slug
        if downgrade:
            old, new = new, old
        reverse = new in self.refs
        name, target = (new, old) if reverse else (old, new)
        state = self._branch_state(name, target)
        current, other = ("after", "before") if reverse else ("before", "after")
        if action[current] != state or action[other] != dict(state, name=target):
            raise ValueError(f"changed branch: {name}")
        owner = self.owners.get(name)
        return current, lambda: run(owner or self.root, "branch", "-m", name, target)

    def move(self, action, stage, downgrade=False):
        origin, target_meta = ((".director", ".claudex") if downgrade else (".claudex", ".director"))
        args = action["args"]
        src, dst, slug = Path(args["src"]), Path(args["dst"]), args["slug"]
        if not slug_ok(slug) or (src, dst) not in (
                (self.root / origin / "worktrees" / slug, stage / slug),
                (stage / slug, self.root / target_meta / "worktrees" / slug)):
            raise ValueError(f"invalid worktree move: {src} -> {dst}")
        for parent in (src.parent, dst.parent):
            if parent.resolve() != parent or identity(parent)["dev"] != identity(self.root)["dev"]:
                raise ValueError(f"unsafe move parent: {parent}")
        if exists(src) == exists(dst):
            raise ValueError(f"ambiguous move: {src} -> {dst}")
        path = src if exists(src) else dst
        self.untracked(stage)
        self.ignored([stage.name, ".claudex", ".director"])
        raw = _records(self.root, self.common)
        if (src in raw) == (dst in raw):
            raise ValueError(f"ambiguous registrations: {src}, {dst}")
        registered, target = (src, dst) if src in raw else (dst, src)
        self.inventory((registered, path), raw)
        snapshot = self._move_state(path, registered)
        if snapshot["branch"] not in (None, origin[1:] + "/" + slug):
            raise ValueError(f"unexpected branch in {path}")
        for key, location in (("before", src), ("after", dst)):
            if action[key] != dict(snapshot, path=str(location), backlink=str(location / ".git") + "\n"):
                raise ValueError(f"changed worktree: {path}")
        admin = self.admins[path]
        current = "before" if registered == src else "after"

        def execute():
            if registered != path:
                run(self.root, "worktree", "repair", str(path))
            else:
                run(self.root, "worktree", "move", str(path), str(target))
            for directory in (admin, src.parent, dst.parent):
                sync(directory)

        return current, execute
