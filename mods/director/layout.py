"""Opt-in Herdr chrome. Only operate on the window selected by the calling mod.

One copied layout holds every part that is on: the Director icon in tabs ("icon"), the power button ("power") and the groups of the sidebar ("groups")."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time

VERSION = "0.1.21"
MAIN = "08cdd5c44005cc9ab5c12ced4b085ecd10c9e3bf55b3db2873c03cd3c8e25036"
CLONE = "318a937fd383ac7c3d425743b3db1d7ddfbe3c4b071a01178910c761cd5f4fd0"
MODS = {
    "tabs": "210e70ff63570c2ca0ec9c1064b02534533c5af8d2c6bfd88e0fc58a37b51bff",
    "pane": "48d90956538fdb799ec7c5cc3e895219f512c4a535211619e52fa6df60dc49a3",
    "side": "7b64af0b54d8ac340118526803a260d1feb31c8dd71851166e6c8d1e2181a866",
}
PARTS = {"icon": ("tabs", "pane"), "power": ("side",), "groups": ()}  # what each part copies. The groups are Director's own view: no copy
LISTS = ("spaces", "agents")  # the blocks of the sidebar where the groups go
UNSUPPORTED = "Unrecognized Herdr version or files. Director icon in tabs requires Herdr 0.1.21."
NO_SIDE = f"Unrecognized Herdr version or files. The power button in the sidebar requires Herdr {VERSION}."
NO_LISTS = f"Unrecognized Herdr version or files. Groups in the sidebar require Herdr {VERSION}."
NO_SIDEBAR = "This layout has no left sidebar of Herdr."
OWN_SIDEBAR = "Your left sidebar is your own (“{}”). Director does not change it."
OTHER_LAYOUT = "Another layout is active. Switch back to Director’s copy, or turn off what uses it, then try again."
NO_TABS = "Cannot turn on Director icon in tabs. This tab renderer is missing, customised or unsupported."
MISSING = "The original layout was deleted. Choose Turn off to main in Director Settings."
EDITED = "The Director copy has changes. It was kept. Switch layouts in Herdr and review your copy."
HELPERS = {"tabs": ("layout.js", "accent.js"), "side": ("power-button.js",)}
PICTURE = 'globalThis[Symbol.for("director.picture")]?.'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def tree_digest(tree):
    # Herdr reorders fields when saving a clone.
    return digest(json.dumps(tree, sort_keys=True).encode())


def read(path):
    if not os.path.lexists(path):
        return None
    require(not path.is_symlink() and path.is_file(), f"Unexpected link or file at {path.name}.")
    return path.read_bytes()


def replace(path, before, after):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(after)
    try:
        require(read(path) == before, f"{path.name} changed. Please retry.")
        os.replace(out.name, path)
    finally:
        Path(out.name).unlink(missing_ok=True)


def files(folder):
    require(not folder.is_symlink() and folder.is_dir(), EDITED)
    return {str(p.relative_to(folder)): read(p) for p in sorted(folder.rglob("*"))
            if p.is_symlink() or not p.is_dir()}


def fingerprint(folder):
    return {name: digest(raw) for name, raw in files(folder).items()}


def once(raw, old, new, message=UNSUPPORTED):
    require(raw.count(old.encode()) == 1, message)
    return raw.replace(old.encode(), new.encode())


def patch(kind, raw):
    # Personal renderers can use different icon builders. Only wrap exact stock lookups.
    def wrap(code, var, lookup):
        if code.count(lookup.encode()) != 1:
            return code
        before, image = lookup.split(" : ")
        return once(code, lookup, f"{before} : ({var}.directorIcon?.() ?? {image})")

    if kind == "pane":
        raw = wrap(raw, "p", "p.tint ? svg(p.icon).size(size).flex_none().text_color(color)"
                   " : image(p.icon).w(size).h(size).flex_none()")
        return once(raw, "const pic = icon(p.program, 14,",
                    f"const pic = icon({PICTURE}(all, p.tab, p) ?? p.program, 14,")
    if kind == "side":  # beside the button that folds the sidebar, and as narrow as the foot's two buttons once it is folded
        raw = b'import { powerButton } from "./power-button.js";\n' + raw
        raw = once(raw, "rail.pt(11).items_center().child(toggle)", "rail.pt(11).items_center().child(toggle.w(22)).child(powerButton(t).w(22))", NO_SIDE)
        raw = once(raw, ".items_center().justify_end().child(toggle)", ".items_center().justify_end().gap(3).child(powerButton(t)).child(toggle)", NO_SIDE)
        return once(raw, ".child(this.search(t, mac, width)).child(toggle)",
                    ".child(this.search(t, mac, width)).child(powerButton(t)).child(toggle)", NO_SIDE)
    raw = b'import { syncTabs } from "./layout.js";\n' + raw
    raw = once(raw, "const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();",
               "if (!checking()) syncTabs(cx, allPanes);\n    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();")
    for var, pad, color in [("tab", "\n        ", "t.muted"), ("c", "\n      ", "ink")]:
        raw = wrap(raw, "program", f"program.tint ? svg(program.icon).size(14).text_color({color})"
                   " : image(program.icon).size(14)")
        anchor = 'const program = lead?.program;'
        # Use the distinct finder at each site. label(), sheet colors and status still see the real lead.
        finder = f'?? allPanes.find(p => p.tab === {var}.id);'
        raw = once(raw, finder + pad + anchor,
                   finder + pad + f'const program = {PICTURE}(allPanes, {var}.id) ?? lead?.program;')
    return raw


def owners():
    # PaneInfo omits mod props. Read them on pane changes from the window's local core.
    env = {k: v for k, v in os.environ.items() if not k.startswith("HC_") or k == "HC_SESSION"}
    request = {"jsonrpc": "2.0", "id": 1, "method": "doc.get", "params": {"name": "herdr-app"}}
    reply = subprocess.run(["hc", "connect"], input=json.dumps(request) + "\n", text=True, env=env,
                           capture_output=True, check=True, timeout=4)
    result = []
    for space in json.loads(reply.stdout)["result"]["value"]["spaces"]:
        if space.get("machine"):
            continue
        for tab in space["tabs"]:
            stack = [tab["root"]]
            while stack:
                node = stack.pop()
                stack.extend(node.get("children", []))
                content = node.get("content", {})
                props = content.get("props") or {}
                if content.get("mod") == "director" and isinstance(props, dict) and props.get("space") == space["id"]:
                    if props.get("part", "main") == "main":
                        result.append(dict(space=space["id"], tab=tab["id"], pane=node["id"], part="main"))
    return result


HEADER = object()


def contents(tree):
    """What each block shows, headers of tab panes included. Never option declarations, props or other mod references."""
    stack = [tree]
    while stack:
        node = stack.pop()
        stack.extend(node.get("children", []))
        content = node.get("content") or {}
        yield node.get("id"), content
        if content.get("tab") == "active":
            yield HEADER, ((content.get("pane") or {}).get("header") or {}).get("content") or {}


def lists(tree):
    """The two lists of the sidebar: {name: content}. Herdr's own, or the copy with the power button. One that the person made or changed is theirs."""
    found = {name: content for name, content in contents(tree) if name in LISTS}
    require(len(found) == len(LISTS), NO_SIDEBAR)
    for name, content in found.items():
        mod = str(content.get("mod") or "")
        require(mod == "sheet-side" or re.fullmatch(r"director-[0-9a-f]{12}-side", mod), OWN_SIDEBAR.format(mod))
        require(content == dict(mod=mod, props=dict(part=name)), OWN_SIDEBAR.format(name))
    return found


def show(content, **shown):
    content.clear()
    content.update(shown)


def dump(tree):
    return (json.dumps(tree, indent=2, ensure_ascii=False) + "\n").encode()


def parts_of(record):
    return record.get("parts", ["icon"])  # a copy made before there was another part


def source_of(record):
    stamp = record.get("source") or {}
    return dict(zip(("layout", *PARTS["icon"]), stamp)) if isinstance(stamp, list) else stamp


def tabs_only(kinds):
    return "tabs" in kinds and "pane" not in kinds


class Layout:
    def __init__(self, home):
        self.home = home
        self.manifest = home / "data/director/layout.json"
        self.settings = home / "settings.json"
        self.main = home / "layouts/main.json"
        self.endpoint = home / "herdr-app.sock"

    def app(self, *args):
        env = dict(os.environ, HERDR_APP_HOME=str(self.home))
        result = subprocess.run(["herdr-app", *args], env=env, capture_output=True, text=True, timeout=10)
        require(result.returncode == 0, result.stderr.strip() or "Herdr did not confirm the layout change.")
        return result.stdout.strip()

    def status(self, clean=False):
        status = json.loads(self.app("status"))
        if clean:
            require(not status.get("errors"), "Herdr reported errors. Check Herdr status before retrying.")
        return status["layout"]

    def command(self, active, command, **args):
        require(self.status() == active, "Layout changed. Please retry.")
        require(json.loads(self.app("do", command, json.dumps(args))).get("ok") is True,
                f"Herdr refused {command}.")

    def layout_path(self, name):
        require(isinstance(name, str) and name and Path(name).name == name and name not in (".", ".."),
                "Invalid layout name.")
        return self.main.with_name(name + ".json")

    def surfaces(self, tree, parts):
        """The blocks that each kind of copy takes over: {kind: [content, …]}."""
        found, blocks = {}, list(contents(tree))
        if "icon" in parts:
            tabs, headers, other = [], [], []
            for name, content in blocks:
                mod = content.get("mod")
                if name is HEADER:
                    headers.append(content)
                elif mod and (name == "tabs" or mod == "sheet-tabs"):
                    tabs.append(content)
                elif isinstance(mod, str) and Path(mod).name == mod and mod not in ("", ".", ".."):
                    other.append(content)
            if not tabs:
                # A personal layout may rename both the tab block and its mod.
                for content in other:
                    folder = self.home / "mods" / content["mod"]
                    if folder.is_symlink():
                        continue
                    try:
                        patch("tabs", read(folder / "main.js") or b"")
                    except (ValueError, OSError):
                        continue
                    tabs.append(content)
            require(len(tabs) == 1, NO_TABS)
            found.update(tabs=tabs, pane=headers if len(headers) == 1 else [{}])
        if "power" in parts:
            # Only Herdr's own sidebar. One that the person made or changed is theirs.
            top = {content.get("mod") for name, content in blocks
                   if name == "sidebar-top" or (content.get("props") or {}).get("part") == "top"} - {None}
            require(top, NO_SIDEBAR)
            require(top == {"sheet-side"}, OWN_SIDEBAR.format(next(iter(top - {"sheet-side"}), "")))
            found["side"] = [content for _, content in blocks if content.get("mod") == "sheet-side"]
        if "groups" in parts:
            lists(tree)
        return found

    def sources(self, name, parts):
        unsupported = UNSUPPORTED if "icon" in parts else NO_SIDE if "power" in parts else NO_LISTS
        require(self.app("--version") == "herdr-app " + VERSION, unsupported)
        raw = read(self.layout_path(name))
        require(raw, MISSING)
        require(name != "main" or digest(raw) == MAIN, unsupported)
        installed = json.loads(read(self.home / "installed.json") or b"{}")
        sources = {}
        stamp = {"layout": digest(raw)}
        for kind, (content, *_) in self.surfaces(json.loads(raw), parts).items():
            mod = content.get("mod")
            try:
                require(isinstance(mod, str) and Path(mod).name == mod and mod not in ("", ".", ".."), NO_TABS)
                src = files(self.home / "mods" / mod)
                data = b"".join(k.encode() + b"\0" + v for k, v in src.items()
                                if k not in ("gpui-kit.d.ts", "jsconfig.json"))
                stamp[kind] = digest(data)
                if mod in installed or mod in ("sheet-tabs", "sheet-pane", "sheet-side"):
                    require(mod == "sheet-" + kind and digest(data) == MODS[kind], UNSUPPORTED)
                require("mod.json" in src and not set(HELPERS.get(kind, ())).intersection(src), NO_TABS)
                patch(kind, src["main.js"])  # Require every anchor before any clone switches the window.
                sources[kind] = (mod, src)
            except (KeyError, ValueError, OSError):
                if kind != "pane":
                    raise ValueError(NO_TABS if kind == "tabs" else NO_SIDE) from None
                # A custom or absent header does not prevent patching tabs.
        return sources, stamp

    def paths(self, record):
        name = record["name"]
        self.layout_path(record["previous"])
        require(re.fullmatch(r"director-[0-9a-f]{12}", name) and record["previous"] != name,
                "Invalid Director layout record.")
        return {"layout": self.layout_path(name),
                **{k: self.home / "mods" / (name + "-" + k) for k in MODS}}

    def unchanged(self, path, kind, expected):
        if kind == "layout":
            return digest(read(path) or b"") == expected
        actual = fingerprint(path)
        # Herdr regenerates its types in personal mods on updates. Accept only the
        # exact replacement shipped by the current host, never arbitrary edits.
        types = "gpui-kit.d.ts"
        if types in actual and actual[types] != expected.get(types):
            if actual[types] == digest(read(self.home / types) or b""):
                expected = {**expected, types: actual[types]}
        return actual == expected

    def check(self, record):
        paths = self.paths(record)
        for kind, expected in record["files"].items():
            require(self.unchanged(paths[kind], kind, expected), EDITED)
        settings = json.loads(read(self.settings) or b"{}")
        require(settings.get("layouts", {}).get(record["name"]) == record["options"], EDITED)

    def restore(self, record, target, offline=False):
        name = record["name"]
        if offline:
            path = self.home / "shared.json"
            raw = read(path)
            shared = json.loads(raw or b"{}")
            if shared.get("layout") == name:
                require(self.layout_path(target).is_file(), MISSING)
                shared["layout"] = target
                replace(path, raw, json.dumps(shared).encode())
        elif self.status() == name:
            require(self.layout_path(target).is_file(), MISSING)
            self.command(name, "layout.switch", name=target)
            require(self.status() == target, "Could not restore the previous layout.")
        raw = read(self.settings)
        settings = json.loads(raw or b"{}")
        options = settings.get("layouts", {})
        removed = name in options and options[name] == record["options"]
        if removed:
            del options[name]
        original = record["settings"].encode()
        if raw and raw != original and settings == json.loads(original):
            replace(self.settings, raw, original)
        elif removed:
            replace(self.settings, raw, (json.dumps(settings, indent=2, ensure_ascii=False) + "\n").encode())
        self.drop(record, record["files"])

    def drop(self, record, kinds):
        """Delete these copies, unless the person changed them."""
        for kind, path in self.paths(record).items():
            if kind not in kinds or not os.path.lexists(path):
                continue
            if not self.unchanged(path, kind, record["files"][kind]):
                continue
            if kind == "layout":
                path.unlink()
            else:
                for child in sorted(path.rglob("*"), reverse=True):
                    if child.is_dir():
                        child.rmdir()
                    elif str(child.relative_to(path)) in record["files"][kind] or child.name == "gpui-kit.d.ts":
                        child.unlink()
                path.rmdir()

    def clone(self, active, record, sources):
        paths = self.paths(record)
        for kind, (source, src) in sources.items():
            dest = paths[kind]
            meta = dict(json.loads(src["mod.json"]), cloned_from=dict(name=source, version=VERSION))
            src["mod.json"] = json.dumps(meta, indent=2, ensure_ascii=False).encode()
            # Herdr retargets a clone's own assets and overlay launches.
            for filename, code in src.items():
                if filename.endswith(".js"):
                    code = code.replace(f"mods/{source}/".encode(), f"mods/{dest.name}/".encode())
                    src[filename] = code.replace(f'mod: "{source}"'.encode(), f'mod: "{dest.name}"'.encode())
            record["files"][kind] = {k: digest(v) for k, v in src.items()}
            self.command(active, "mod.clone", name=source, **{"as": dest.name})
            require(files(dest) == src, EDITED)
            patched = patch(kind, src["main.js"])
            for filename in HELPERS.get(kind, ()):
                helper = read(Path(__file__).with_name(filename))
                with (dest / filename).open("xb") as out:
                    out.write(helper)
                record["files"][kind][filename] = digest(helper)
            replace(dest / "main.js", src["main.js"], patched)
            record["files"][kind]["main.js"] = digest(patched)
            require(fingerprint(dest) == record["files"][kind], EDITED)

    def point(self, tree, record, sources):
        """In this tree, the blocks of these mods show their copies."""
        paths, targets = self.paths(record), self.surfaces(tree, parts_of(record))
        for kind, (mod, _) in sources.items():
            for content in targets[kind]:
                require(content.get("mod") == mod, EDITED)
                content["mod"] = paths[kind].name
        if "groups" in parts_of(record):  # last: the lists are Director's, whatever the copy did to them
            for name, content in lists(tree).items():
                show(content, mod="director", props=dict(part="side", list=name))

    def loaded(self, path, layout):
        # Herdr records the last successfully parsed tree beside its private clicks.
        # Read only. A window with no clicks may have no state file yet.
        state = path.parent / ".state" / path.name
        for attempt in range(10):
            time.sleep(0.5)
            saved = read(state)
            if (saved is None and attempt >= 1) or (saved and json.loads(saved).get("file") == json.loads(layout)):
                break
        else:
            raise ValueError("Herdr did not load the Director renderers.")
        require(self.status(clean=True) == path.stem, "Herdr did not activate the copy.")

    def enable(self, old, raw, active, original, parts):
        sources, stamp = self.sources(original, parts)
        self.status(clean=True)
        name = "director-" + secrets.token_hex(6)
        settings = (read(self.settings) or b"{}").decode()
        options = json.loads(settings).get("layouts", {})
        record = dict(name=name, previous=original, version=VERSION, parts=parts, files={}, options=options.get(original),
                      source=stamp, settings=old["settings"] if old else settings)
        paths = self.paths(record)
        require(name not in options and not any(os.path.lexists(p) for p in paths.values()), EDITED)
        pending = None
        try:
            self.clone(active, record, sources)
            # Save the previous choice and options before the first command which can switch windows.
            record["files"]["layout"] = CLONE if original == "main" else None
            source = read(self.layout_path(original))
            require(source and digest(source) == stamp["layout"], "The original layout changed. Please retry.")
            meta = dict(name=original, version=VERSION)
            base = tree_digest(dict(json.loads(source), cloned_from=meta))
            pending = json.dumps(dict(pending=record, previous=old, base=base)).encode()
            replace(self.manifest, raw, pending)
            self.command(active, "layout.clone", name=original, **{"as": name})
            before = read(paths["layout"])
            require(before, "Herdr did not create the layout.")
            tree = json.loads(before)
            if original == "main":
                require(digest(before) == CLONE, UNSUPPORTED)
            else:
                require(tree_digest(tree) == base, EDITED)
            record["files"]["layout"] = digest(before)
            self.check(record)
            self.point(tree, record, sources)
            layout = dump(tree)
            # Record both exact versions before publication for interruption recovery.
            updated = json.dumps(dict(pending=record, previous=old, patched=digest(layout))).encode()
            replace(self.manifest, pending, updated)
            pending = updated
            replace(paths["layout"], before, layout)
            record["files"]["layout"] = digest(layout)
            self.loaded(paths["layout"], layout)
            self.check(record)
            if old:
                self.check(old)  # Keep edits made while Herdr was loading the replacement.
            replace(self.manifest, pending, json.dumps(record).encode())
        except Exception:
            self.restore(record, active)
            if pending and read(self.manifest) == pending:
                self.finish_pending(pending, old)
            raise
        if old:
            self.restore(old, original)
        return dict(enabled=True, selected=True, source=original, tabsOnly=tabs_only(sources))

    def add(self, old, raw, part):
        """One more part in the copy on screen, without another switch: sizes, clicks and open windows stay."""
        sources, stamp = self.sources(old["previous"], [part])
        self.status(clean=True)
        record = dict(old, parts=[*parts_of(old), part], files=dict(old["files"]), source={**stamp, **source_of(old)})
        paths = self.paths(record)
        if any(os.path.lexists(paths[kind]) for kind in sources):  # left by a change that was cut short
            return self.enable(old, raw, old["name"], old["previous"], record["parts"])
        try:
            self.clone(old["name"], record, sources)
            tree = json.loads(read(paths["layout"]))
            self.point(tree, dict(record, parts=[part]), sources)
            self.publish(old, raw, record, tree)
        except Exception:
            self.drop(record, [kind for kind in sources if kind in record["files"]])
            raise
        return dict(enabled=True, selected=True, source=old["previous"], tabsOnly=tabs_only(sources))

    def remove(self, old, raw, part):
        """Takes one part out of the copy. The others stay, whatever became of the original layout."""
        paths, kinds = self.paths(old), [kind for kind in PARTS[part] if kind in old["files"]]
        names = {}
        for kind in kinds:
            source = json.loads(read(paths[kind] / "mod.json"))["cloned_from"]["name"]
            require((self.home / "mods" / source).is_dir(), f"“{source}” was deleted from Herdr. Turn off every option that uses the copied layout.")
            names[paths[kind].name] = source
        tree = json.loads(read(paths["layout"]))
        for _, content in contents(tree):
            if content.get("mod") in names:
                content["mod"] = names[content["mod"]]
        if part == "groups":
            side = paths["side"].name if "side" in old["files"] else "sheet-side"
            for name, content in contents(tree):
                if name in LISTS and content.get("mod") == "director":
                    show(content, mod=side, props=dict(part=name))
        kept = {kind: value for kind, value in old["files"].items() if kind not in kinds}
        self.publish(old, raw, dict(old, parts=[p for p in parts_of(old) if p != part], files=kept,
                                    source={k: v for k, v in source_of(old).items() if k not in PARTS[part]}), tree)
        self.drop(old, kinds)

    def publish(self, old, raw, record, tree):
        """Another tree for the same copy. A change cut short is undone at the next call."""
        path, layout = self.paths(old)["layout"], dump(tree)
        before = read(path)
        pending = json.dumps(dict(pending=dict(record, files={**old["files"], **record["files"]}), previous=old,
                                  undo=before.decode(), patched=digest(layout))).encode()
        replace(self.manifest, raw, pending)
        try:
            replace(path, before, layout)
            if self.status() == old["name"]:
                self.loaded(path, layout)
            record["files"]["layout"] = digest(layout)
            self.check(record)
            replace(self.manifest, pending, json.dumps(record).encode())
        except Exception:
            self.undo(pending)
            raise

    def undo(self, raw, offline=False):
        state = json.loads(raw)
        record, old = state["pending"], state["previous"]
        path, before = self.paths(old)["layout"], state["undo"].encode()
        now = read(path)
        require(now == before or digest(now or b"") == state["patched"], EDITED)
        if now != before:
            replace(path, now, before)
            if not offline and self.status() == old["name"]:
                try:
                    self.loaded(path, before)
                except ValueError:
                    pass  # it is the file that counts: Herdr reads it again
        self.finish_pending(raw, old)
        self.drop(record, [kind for kind in record["files"] if kind not in old["files"]])

    def window_closed(self):
        if not os.path.lexists(self.endpoint):
            return True
        require(self.endpoint.is_socket() and not self.endpoint.is_symlink(), "Cannot verify the Herdr window.")
        with socket.socket(socket.AF_UNIX) as probe:
            probe.settimeout(1)
            try:
                probe.connect(str(self.endpoint))
            except (FileNotFoundError, ConnectionRefusedError):
                return True
        return False

    def finish_pending(self, pending, previous):
        if previous:
            replace(self.manifest, pending, json.dumps(previous).encode())
        else:
            self.manifest.unlink()

    def run(self, action, expected=None, part="icon"):
        raw = read(self.manifest)
        old = json.loads(raw) if raw else None
        offline = action == "uninstall" and self.window_closed()
        if old and "undo" in old:
            self.undo(raw, offline)
            raw = read(self.manifest)
            old = json.loads(raw)
        if old and "pending" in old:
            # A quit interrupted cloning. Accept only the exact original or patched copy.
            record, previous = old["pending"], old["previous"]
            paths = self.paths(record)
            if previous:
                self.paths(previous)
            target = previous["name"] if previous else record["previous"]
            tree = read(paths["layout"])
            if tree:
                actual = digest(tree)
                if record["files"]["layout"] is None:
                    # Quit between layout.clone and its first readback.
                    require(tree_digest(json.loads(tree)) == old["base"], EDITED)
                else:
                    require(actual in (record["files"]["layout"], old.get("patched")), EDITED)
                record["files"]["layout"] = actual
            if not self.layout_path(target).is_file():
                if action == "status":
                    return dict(enabled=True, missing=True, source=target)
                require(action == "disable-main" and self.main.is_file(), MISSING)
                target = "main"
            self.restore(record, target, offline)
            self.finish_pending(raw, previous)
            old, raw = previous, read(self.manifest)
            if not old and action == "disable-main":
                return dict(enabled=False, source=target)
        if old:
            self.paths(old)
            parts = parts_of(old)
        if action in ("disable", "disable-main", "uninstall"):
            if not old or (action != "uninstall" and part not in parts):
                return {"enabled": False}
            try:
                self.check(old)
            except (ValueError, OSError):
                if action != "uninstall":
                    raise
                return {"message": EDITED}
            target = old["previous"]
            if action != "uninstall" and len(parts) > 1:
                self.remove(old, raw, part)
                return dict(enabled=False, source=target)
            if not self.layout_path(target).is_file():
                require(action == "disable-main" and self.main.is_file(), MISSING)
                target = "main"
            current = None if offline else self.status()
            self.restore(old, target, offline)
            self.manifest.unlink()
            return dict(enabled=False, source=target if offline or current == old["name"] else current)
        active = self.status()
        original = old["previous"] if old else active
        if old:
            self.check(old)
        if action == "status":
            if not old or part not in parts:
                require(not old or active == old["name"], OTHER_LAYOUT)
                sources, _ = self.sources(original, [part])
                return dict(enabled=False, source=original, tabsOnly=tabs_only(sources))
            missing = not self.layout_path(original).is_file()
            try:
                _, stamp = self.sources(original, parts)
                options = json.loads(read(self.settings) or b"{}").get("layouts", {})
                stale = (old["version"] != VERSION or stamp != source_of(old) or
                         options.get(original) != old["options"] or
                         any(old["files"][kind].get(f) != digest(read(Path(__file__).with_name(f)))
                             for kind, helpers in HELPERS.items() if kind in old["files"] for f in helpers))
            except (ValueError, OSError):
                stale = True
            return dict(enabled=True, source=original, stale=stale, selected=active == old["name"],
                        missing=missing, tabsOnly=part == "icon" and tabs_only(old["files"]))
        added = action == "enable" and old and part not in parts
        require(not added or active == old["name"], OTHER_LAYOUT)
        require((expected is None or expected == original) and
                ((action == "enable" and (not old or added)) or (action == "refresh" and old and active == old["name"])),
                "Layout changed. Reopen Settings to confirm the new layout.")
        if added:
            return self.add(old, raw, part)
        return self.enable(old, raw, active, original, parts if old else [part])


def forget_startup(layout):
    """Before the mod leaves: Herdr would open its window again at each start (startup.js), and say that it did not load."""
    path, key = layout.home / "windows.json", "director-startup"

    def lists():
        raw = read(path)
        data = json.loads(raw or b"{}")
        return raw, data, [group for group in [*data.get("kept", {}).values(), data.get("places", {})] if key in group]

    try:
        if lists()[2] and not layout.window_closed():
            shown = layout.status()
            if key in lists()[1].get("kept", {}).get(shown, {}):
                layout.command(shown, "director.startup-off")  # the window closes itself
                for _ in range(20):
                    if key not in lists()[1]["kept"].get(shown, {}):
                        break
                    time.sleep(0.1)
    except (ValueError, OSError, subprocess.SubprocessError):
        pass  # Herdr did not answer: the lists below are what counts at its next start
    try:
        raw, data, found = lists()
    except (ValueError, AttributeError, TypeError):
        found = []  # Herdr takes an unreadable list for an empty one
    for group in found:
        del group[key]
    if found:
        replace(path, raw, (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode())
    (layout.home / "data/director/startup-window.json").unlink(missing_ok=True)


def main(home, action, expected=None, part="icon"):
    if action == "owners":
        return owners()
    layout = Layout(home)
    if action == "uninstall":
        forget_startup(layout)
    if action == "uninstall" and not layout.manifest.exists():
        return {}
    with layout.manifest.with_suffix(".lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another layout change is running. Try again in a moment.") from None
        return layout.run(action, expected or None, part)


if __name__ == "__main__":
    try:
        print(json.dumps(main(Path(sys.argv[1]), *sys.argv[2:])))
    except Exception as error:
        sys.exit(str(error))
