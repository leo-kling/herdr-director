"""Publish a prepared installation under the home gate. No live processes are restarted."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import time

import home
from home import journal, herdr
import recovery
import runtime


def fingerprint(path):
    if path.is_symlink():
        if path.lstat().st_uid != os.geteuid():
            raise ValueError(f"Foreign link: {path}")
        return dict(kind="link", target=os.readlink(path))
    if not os.path.lexists(path):
        return None
    if path.is_dir():
        return dict(kind="dir", files=recovery.inventory(path, installed=True))
    mode = journal.owned(path).st_mode
    return dict(kind="file", digest=recovery.digest(path.read_bytes()) + ("+x" if mode & 0o111 else ""))


def move(src, dst, fp):
    return dict(kind="home.publish", args=dict(src=str(src), dst=str(dst)),
                before={"src": fp, "dst": None}, after={"src": None, "dst": fp})


class Adapter(home.Adapter):
    def inspect(self, action):
        if action["kind"] == "home.cache":
            actual = {k: journal.identity(Path(v)) if os.path.lexists(v) else None
                      for k, v in action["args"].items()}
            return "before" if action["before"] == actual else "after" if action["after"] == actual else "conflict"
        if action["kind"] != "home.publish":
            return super().inspect(action)
        pair = {}
        for key in ("src", "dst"):
            path = Path(action["args"][key])
            journal.owned(path.parent, directory=True)
            pair[key] = fingerprint(path)
        for side in ("before", "after"):
            if pair == action[side]:
                return side
        raise ValueError(f"Changed migration target: {action['args']['dst']}")

    def apply(self, action, *, reverse):
        if action["kind"] not in ("home.publish", "home.cache"):
            return super().apply(action, reverse=reverse)
        if self.inspect(action) != ("after" if reverse else "before"):
            raise ValueError("Unexpected publication state")
        src, dst = (Path(action["args"][k]) for k in ("src", "dst"))
        if reverse:
            home._rename(dst, src)
        else:
            home._rename(src, dst)
        journal.sync_directory(dst.parent)


def relocate(value):
    """Only call for schema fields whose type is a managed absolute path."""
    if isinstance(value, str) and value.startswith("/") and value.count("/.claudex/worktrees/") == 1:
        return value.replace("/.claudex/worktrees/", "/.director/worktrees/")
    return value


class Publication:
    def __init__(self, app, generation, record, api, session):
        self.app, self.generation, self.record, self.api = app, generation, record, api
        self.source = Path(record["source"])
        self.old, self.data = app / "data/claudex", app / "data/director"
        self.info = runtime.read(self.old / "install.json")
        self.vault = generation / ("publish-" + secrets.token_hex(10))
        self.vault.mkdir(mode=0o700)
        self.actions = home.plan(app)
        self.files = []
        self.session = session
        self.retired = set()

    def original(self, path):
        return self.old / path.relative_to(self.data) if path.is_relative_to(self.data) else path

    def check_parent(self, path):
        parent = self.original(path).parent
        if journal.owned(parent, directory=True).st_dev != self.vault.stat().st_dev:
            raise ValueError(f"Cross-device destination: {path}")

    def retire(self, path, expected=None):
        self.check_parent(path)
        fp = fingerprint(self.original(path))
        if not fp or (expected and fp != expected) or path in self.retired:
            raise ValueError(f"Unverified installation file: {path}")
        self.actions.append(move(path, self.vault / f"saved-{len(self.actions)}", fp))
        self.retired.add(path)

    def put(self, path, *, source=None, raw=None, mode=0o600, link=False, label=None):
        self.check_parent(path)
        if path not in self.retired and os.path.lexists(self.original(path)):
            raise ValueError(f"Occupied migration destination: {path}")
        tmp = self.vault / f"new-{len(self.actions)}"
        if raw is not None:
            journal.atomic_write(tmp, raw, mode, lambda: None)
        elif link:
            tmp.symlink_to(source)
        elif source.is_dir():
            shutil.copytree(source, tmp, symlinks=True, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.d.ts"))
        else:
            shutil.copy2(source, tmp)
        fp = fingerprint(tmp)
        if source and not link and fp != fingerprint(source):
            raise ValueError(f"Staging failed: {path}")
        self.actions.append(move(tmp, path, fp))
        if label:
            self.files.append(dict(label=label, path=str(path), fp=fp))

    def replace(self, path, obj):
        orig = self.original(path)
        mode = stat.S_IMODE(journal.owned(orig).st_mode)
        self.retire(path)
        self.put(path, raw=(json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode(), mode=mode)

    def documents(self):
        doc = runtime.preflight(self.app, self.session)
        ids = set()
        for name, content in herdr._blocks(doc["value"]).items():
            if content.get("mod") == "claudex":
                props = content.get("props", {})
                if not isinstance(props, dict) or props.get("part", "main") not in (
                        "main", "head", "files", "board", "launcher", "settings", "editor", "loader", "inbox", "away", "exit"):
                    raise ValueError(f"Unrecognized pane: {name}")
                ids.add(name)
        if ids:
            updated = home.rebind(doc, pane_ids=ids)
            self.actions.append(dict(kind="home.document", args=dict(core_id=self.session, pane_ids=sorted(ids),
                                     version=doc["version"]), before=dict(value=doc["value"]),
                                     after=dict(value=updated["value"])))

    def catalog(self):
        previous = self.info["json"]
        menu = [str(self.app / "mods/director/bin/director-open"), "--menu"]
        if self.app != Path.home() / ".config/herdr-app":
            menu += ["--home", str(self.app)]
        icon = "mods/director/brand/Director-icon.svg"
        for name in ("programs.json", "keys.json"):
            path = self.app / name
            doc = runtime.read(path)
            program = name == "programs.json"
            holder = doc["programs"] if program else doc
            src, dst = ("claudex", "director") if program else ("mod:claudex", "mod:director")
            if dst in holder or not isinstance(holder.get(src), dict):
                raise ValueError(f"Conflicting or missing entry in {path}")
            entry = holder.pop(src)
            if program:
                launcher = str(self.app / "mods/claudex/bin/claudex-open")
                if entry.get("run") not in (["claudex-open"], [launcher, "--menu"],
                                           [launcher, "--menu", "--home", str(self.app)]):
                    raise ValueError(f"Custom launcher in {path}")
                if entry.get("icon") not in ("mods/claudex/claudex.svg", "mods/claudex/brand/Director-icon.svg"):
                    raise ValueError(f"Custom icon in {path}")
                entry.update(run=menu, icon=icon)
                if entry.get("name") == "Claudex":
                    entry["name"] = "Director"
                previous[name] = {k: v for k, v in dict(run=menu, icon=icon, name="Director", tint=False).items()
                                  if entry.get(k) == v}
            else:
                def translate(value):
                    if value in ("claudex." + a for a in ("save", "find", "goto", "find-next", "find-prev")):
                        return "director." + value.split(".", 1)[1]
                    return value
                entry = {k: translate(v) for k, v in entry.items()}
                previous[name] = {k: translate(v) for k, v in previous.get(name, {}).items()}
            holder[dst] = entry
            self.replace(path, doc)

    def stores(self):
        # The window is closed here. Live Files instances must never race a
        # conversion on disk. A blocked project cannot consume the new path.
        for action in list(self.actions):
            if action["kind"] != "home.settings":
                continue
            path = Path(action["args"]["path"])
            original = self.original(path).read_bytes()
            converted = home._patch(original, action["args"]["changes"], False)
            obj = journal.decode(converted, path)
            before = journal.encode(obj)
            if path.name == "shared.json":
                for key in list(obj):
                    if key in ("claudex.pick", "claudex.restart", "claudex.shown") or key.startswith("claudex.status."):
                        del obj[key]  # Quarantined in the reversible original.
            elif "director.files.view" in obj:
                raw = obj["director.files.view"]
                views = journal.decode(raw.encode(), path) if isinstance(raw, str) else raw
                if isinstance(views, dict):
                    for root, values in views.items():
                        if isinstance(values, dict) and isinstance(values.get("sel"), str) and (
                                values["sel"].startswith(root + "/.claudex/worktrees/")):
                            values["sel"] = relocate(values["sel"])
                    if isinstance(raw, str) and views != json.loads(raw):
                        obj["director.files.view"] = json.dumps(views, ensure_ascii=False)
            if before != journal.encode(obj):
                self.actions.remove(action)
                self.replace(path, obj)

    def drafts(self):
        folder = self.old / "drafts"
        if not os.path.lexists(folder):
            return
        journal.owned(folder, directory=True)
        for file in sorted(folder.iterdir()):
            if not re.fullmatch(r"[a-f0-9]{64}\..+", file.name):
                continue
            draft = runtime.read(file)
            old = draft["file"]
            new = relocate(old)
            if old == new:
                continue
            prefix, suffix = file.name.split(".", 1)
            if recovery.digest(os.fsencode(old)) != prefix:
                raise ValueError(f"Draft hash mismatch: {file}")
            dest = self.data / "drafts" / (recovery.digest(os.fsencode(new)) + "." + suffix)
            self.retire(self.data / "drafts" / file.name)
            self.put(dest, raw=journal.encode(dict(draft, file=new)), mode=stat.S_IMODE(file.stat().st_mode))

    def issues_skill(self, skills, link):
        # No prior release owned this directory. Publish it in one journal step
        # so an interrupted cutover or a downgrade cannot leave an empty skill.
        dest = skills / "director-issues"
        sources = (self.source / "skill/director-issues/SKILL.md", self.source / "mods/director/lead/ISSUES.md")
        for src in sources:
            journal.owned(src)
        if os.path.lexists(dest):
            print(f"{dest} already exists: skill skipped", file=sys.stderr)
            return
        self.check_parent(dest)
        staged = self.vault / dest.name
        staged.mkdir()
        for src in sources:
            tmp = staged / src.name
            if link:
                tmp.symlink_to(src)
            else:
                shutil.copy2(src, tmp)
                if fingerprint(tmp) != fingerprint(src):
                    raise ValueError(f"Staging failed: {src}")
            self.files.append(dict(label=f"skills/{dest.name}/{src.name}", path=str(dest / src.name),
                                   fp=fingerprint(tmp)))
        journal.sync_directory(staged)
        self.actions.append(move(staged, dest, fingerprint(staged)))
        accounts = {Path(e["path"]).parent for e in self.files if e["label"] == "account/director"}
        for parent in sorted(accounts):
            path = parent / dest.name
            if os.path.lexists(path):
                print(f"{path} already exists: left in place", file=sys.stderr)
            else:
                self.put(path, source=dest, link=True, label="account/director-issues")

    def payload(self):
        info = self.info
        link = info["mode"] == "link"
        roots = info.setdefault("destinations", {})
        accounts = []
        for entry, dest, rel in recovery.destinations(info, self.app):
            label = entry["label"]
            if label.startswith("skills/"):
                roots.setdefault("skills", str(dest.parent.parent))
            if label.startswith("bin/"):
                roots.setdefault("bin", str(dest.parent))
            if dest.is_relative_to(self.old):
                dest = self.data / dest.relative_to(self.old)
            self.retire(dest, entry["fp"])
        skills = Path(roots["skills"])
        for entry in info["files"]:
            if entry["label"].startswith("account/"):
                path = Path(entry["path"])
                if not path.parent.parent.exists():
                    continue
                if (path.parent.name != "skills" or entry["label"] != "account/" + path.name
                        or path.name not in ("claudex", "director")
                        or entry["fp"] != dict(kind="link", target=str(skills / path.name))):
                    raise ValueError(f"Invalid account link: {path}")
                if path.name == "director":
                    if fingerprint(path) != entry["fp"]:
                        raise ValueError(f"Account link changed: {path}")
                    self.files.append(entry)
                else:
                    self.retire(path, entry["fp"])
                    accounts.append(path.with_name("director"))
        mod = self.source / "mods/director"
        for label, src in (("mods/director", mod), ("data/director/lead", mod / "lead"),
                           ("data/director/migration", self.source / "migration")):
            self.put(self.app / label, source=src, link=link, label=label)
        if info["options"]["bin"]:
            for tool in [*sorted((mod / "bin").glob("director-*")), mod / "bin/herdr-director"]:
                path = Path(roots["bin"]) / tool.name
                if path not in self.retired and os.path.lexists(path):
                    print(f"{path} already exists: command skipped", file=sys.stderr)
                    continue
                self.put(path, source=tool, link=link, label="bin/" + tool.name)
        for src in (self.source / "skill/director/SKILL.md", mod / "lead/LEAD.md"):
            self.put(skills / "director" / src.name, source=src, link=link, label="skills/director/" + src.name)
        for path in accounts:
            if not any(e["path"] == str(path) for e in self.files):
                self.put(path, source=skills / "director", link=True, label="account/director")
        self.issues_skill(skills, link)
        info["files"] = self.files

    def hooks(self):
        git = self.api["git"]
        gitdir = Path(git(self.source, "rev-parse", "--absolute-git-dir"))
        common = Path(git(self.source, "rev-parse", "--path-format=absolute", "--git-common-dir"))
        state = gitdir / "claudex-install"
        for other in [common / state.name, *(common / "worktrees").glob("*/claudex-install")]:
            if other != state and os.path.lexists(other):
                raise ValueError(f"Shared checkout needs separate hook review: {other}")
        hooks = common / "hooks"
        enabled = os.path.lexists(state)
        custom = subprocess.run(["git", "-C", self.source, "config", "--get", "core.hooksPath"],
                                capture_output=True, timeout=5)
        if custom.returncode != 1:
            if enabled or custom.returncode:
                raise ValueError("Check custom core.hooksPath before migrating hooks")
            return
        if enabled:
            journal.owned(state)
            parts = state.read_bytes().split(b"\0")
            if (len(parts) != 8 or parts[0] != b"claudex-hooks-2" or parts[-1]
                    or parts[4] != os.fsencode(self.app)):
                raise ValueError(f"Unknown hook state: {state}")
            parts[:2] = [b"director-hooks-3", self.record["target"].encode()]
            self.retire(state)
            self.put(gitdir / "director-install", raw=b"\0".join(parts))
        for name in ("post-merge", "post-rewrite", "post-checkout", "commit-msg"):
            hook = hooks / name
            if not os.path.lexists(hook):
                continue
            template = "commit-msg-docs" if name == "commit-msg" else "auto-update"
            journal.owned(hook)
            if hook.read_bytes() != (self.generation / "payload/hooks" / template).read_bytes():
                if enabled and name != "commit-msg" or b"# Claudex" in hook.read_bytes()[:100]:
                    raise ValueError(f"Edited hook: {hook}")
                continue
            chain = hook.with_name(name + ".pre-claudex")
            if os.path.lexists(chain):
                journal.owned(chain)
                self.retire(chain)
                self.put(hook.with_name(name + ".pre-director"), source=chain)
            self.retire(hook)
            self.put(hook, source=self.source / "hooks" / template)

    def build(self):
        if recovery.checkout(self.api, self.source) != {**self.record["checkout"], "head": self.record["target"]}:
            raise ValueError("Prepared checkout changed")
        if self.api["git"](self.source, "ls-files", "--others", "--exclude-standard", "--", "mods/director", "migration", "skill"):
            raise ValueError("Untracked installation source")
        subprocess.run(["herdr-app", "check", self.source / "mods/director"], check=True, timeout=30)
        original = (self.generation / "install.json").read_bytes()
        if recovery.digest(original) != self.record["manifest"]:
            raise ValueError("Changed original manifest")
        _, expected = recovery.pins(self.app, original, self.generation / "payload", self.record["files"])
        if (self.old / "install.json").read_bytes() != expected:
            raise ValueError("Changed prepared manifest")
        cache = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
        if os.path.lexists(cache / "claudex"):
            if os.path.lexists(cache / "director"):
                raise ValueError(f"Both cache directories exist in {cache}")
            action = move(cache / "claudex", cache / "director", journal.identity(cache / "claudex"))
            action["kind"] = "home.cache"
            self.actions.append(action)
        cfg = runtime.read(self.old / "config.json", {})
        if "director" in cfg.get("engines", {}):
            raise ValueError("Rename the conflicting custom director engine before migration")
        self.stores()
        self.documents()
        self.catalog()
        self.drafts()
        self.payload()
        self.hooks()
        info = self.info
        info.pop("rollback", None)
        info.update(schema=3, recovery=self.generation.name, version=(self.source / "VERSION").read_text().strip(),
                    commit=self.record["target"], commit_date=self.api["git"](self.source, "log", "-1", "--format=%cI"),
                    installed_at=int(time.time()))
        self.replace(self.data / "install.json", info)
        journal.sync_directory(self.vault)
        return self.actions


def verify_publication(adapter, actions):
    """Check every final destination and saved original before starting a downgrade."""
    paths = {}
    for action in actions:
        if action["kind"] == "home.publish":
            for key, path in action["args"].items():
                paths[path] = action["after"][key]
        elif adapter.inspect(action) != "after":
            raise ValueError(f"Changed migration state: {action['kind']}")
    for path, fp in paths.items():
        if fingerprint(Path(path)) != fp:
            raise ValueError(f"Changed since upgrade, cannot overwrite: {path}")


def cutover(app, api, session, *, rollback=False, checkpoint=None):
    state = app / "data/.director-migration"
    marker, current = state / "active", state / "current"
    journal.owned(state, directory=True)
    pointer = runtime.read(current)
    if not marker.exists() and not pointer:
        raise ValueError("Missing preparation. Run migration/upgrade.py --plan then --resume first.")
    selected = recovery.read_record(marker) if marker.exists() else pointer
    name = selected["generation"]
    if not re.fullmatch("generation-[0-9a-f]{32}", name) or not journal.same_identity(selected["home"], journal.identity(app)):
        raise ValueError("Invalid upgrade identity")
    generation = state / name
    record = recovery.read_record(generation / "record.json")
    if record["generation"] != name or record["home"] != selected["home"] or (
            marker.exists() and selected != record):
        raise ValueError("Upgrade record mismatch")
    old, new = app / "data/claudex", app / "data/director"
    if os.path.lexists(old) == os.path.lexists(new):
        raise ValueError("Expected exactly one installation directory")
    data = old if old.exists() else new
    if not journal.same_identity(record["data"], journal.identity(data)):
        raise ValueError("Installation identity changed")
    api["installation_locks"](data, maintenance=True)
    fd = os.open(data, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(fd, fcntl.LOCK_EX)
    if (not journal.same_identity(record["data"], journal.identity(data)) or runtime.read(current) != pointer
            or runtime.read(marker) != (record if selected == record else None)):
        raise ValueError("Concurrent maintenance detected")
    if recovery.inventory(generation / "payload") != record["files"]:
        raise ValueError("Damaged recovery generation")
    config = generation / "switch.json"
    saved = runtime.read(config)
    if saved:
        if session and saved["session"] != session:
            raise ValueError("Wrong core session")
        session = saved["session"]
    if not session:
        raise ValueError("Specify --session NAME for the closed window's local core")
    def check():
        runtime.drain(app, session)

    core = runtime.core_id(session)
    if saved and core != saved["core"]:
        raise ValueError("Selected local core has changed")
    adapter = Adapter(app, rpc=runtime.rpc_for(session))
    log = generation / "switch"
    if pointer and not marker.exists() and not rollback:
        print("Director migration is already complete.")
        return
    check()
    if not saved:
        if rollback:
            raise ValueError("No cutover to roll back")
        actions = Publication(app, generation, record, api, session).build()
        if not (generation / "projects").exists():
            (generation / "projects").mkdir(mode=0o700)
        saved = dict(version=1, actions=actions, session=session, home=journal.identity(app), core=core)
        runtime.save(config, saved)
    if not journal.same_identity(saved["home"], journal.identity(app)):
        raise ValueError("Wrong application home")
    actions = saved["actions"]
    transaction = runtime.read(log / "journal.json")
    if rollback and pointer:
        entries = [runtime.read(p) for p in (generation / "projects").iterdir()]
        for entry in entries:
            root = Path(entry["root"])
            runtime.journal_path(root, entry)
            runtime.drain(app, session, root)
        if not marker.exists():
            if runtime.core_id(session) != core:
                raise ValueError("Unstable local core")
            verify_publication(adapter, actions)
            runtime.save(marker, record)
        if transaction["phase"] != "rolled_back":
            for entry in entries:
                runtime.migrate(app, Path(entry["root"]), undo=True)
    if not rollback or transaction:
        home.run(log, scope="home", root=app, actions=actions, inspect=adapter.inspect, apply=adapter.apply,
                 check=check, reverse=rollback, checkpoint=checkpoint)
    if rollback:
        if pointer:
            for entry in entries:
                directory = runtime.journal_path(Path(entry["root"]), entry)
                # Restartable even if killed after archiving just one project.
                archived = directory.with_name(".director-undo-" + name)
                if os.path.lexists(directory):
                    home._rename(directory, archived)
            current.unlink()
        marker.unlink()
        journal.sync_directory(state)
        print("Home restored. Prior linked tools remain pinned to the verified recovery generation.")
        return
    verify_publication(adapter, actions)
    if not pointer:
        runtime.save(current, dict(version=1, generation=name, session=session, home=record["home"], core=core))
    marker.unlink()
    journal.sync_directory(state)
    print("Director installed. Reopen Herdr. Each project will migrate on first use.")
