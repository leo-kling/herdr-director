"""Small synthetic Herdr installation. Never call a real window."""
import importlib.util
import json
import shutil
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("layout", Path(__file__).parents[1] / "mods/director/layout.py")
layout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(layout)
TREE = json.dumps({"children": [
    {"id": "tabs", "content": {"mod": "sheet-tabs"}},
    {"id": "main", "content": {"tab": "active", "pane": {"header": {"content": {"mod": "sheet-pane"}}}}},
    {"id": "sidebar", "content": {"mod": "sheet-side", "props": {"part": "top"}}},
    {"id": "spaces", "content": {"mod": "sheet-side", "props": {"part": "spaces"}}},
    {"id": "agents", "content": {"mod": "sheet-side", "props": {"part": "agents"}}},
]}).encode()
TABS = b"""const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        label(tab, lead)
?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      label(c, lead)"""
PANE = b'const pic = icon(p.program, 14, color); const st = p.status;'

SIDE = b"""rail.pt(11).items_center().child(toggle);
h_flex().items_center().justify_end().child(toggle);
h_flex().child(this.search(t, mac, width)).child(toggle);
openOverlay({ mod: "sheet-side", kind: "popup" })"""


def copies(paths, *left_out):
    return [path for kind, path in paths.items() if kind not in (left_out or ("side",))]


@pytest.fixture
def host(tmp_path, monkeypatch):
    h = layout.Layout(tmp_path)
    h.manifest.parent.mkdir(parents=True)
    h.main.parent.mkdir()
    h.main.write_bytes(TREE)
    h.settings.write_text('{"layouts":{"main":{"helpers":"show"}},"zoom":1}')
    monkeypatch.setattr(layout, "MAIN", layout.digest(TREE))
    monkeypatch.setattr(layout, "CLONE", layout.digest(TREE))
    monkeypatch.setattr(layout.time, "sleep", lambda _: None)
    for k, js in [("tabs", TABS), ("pane", PANE), ("side", SIDE)]:
        path = tmp_path / "mods" / ("sheet-" + k)
        path.mkdir(parents=True)
        (path / "main.js").write_bytes(js)
        (path / "mod.json").write_bytes(b"{}")
        monkeypatch.setitem(layout.MODS, k, layout.digest(b"main.js\0" + js + b"mod.json\0{}"))
    h.active, h.version, h.commands = "main", layout.VERSION, []
    h.fail = None

    def app(*args):
        if args[0] == "--version":
            return "herdr-app " + h.version
        if args[0] == "status":
            broken = h.fail == "verify" and h.active.startswith("director-")
            return json.dumps(dict(layout=h.active, errors=["error"] if broken else []))
        assert args[0] == "do"
        cmd, arg = args[1], json.loads(args[2])
        h.commands.append(cmd)
        if cmd == "mod.clone":
            if h.fail == "check" and arg["name"] == "sheet-pane":
                raise ValueError("second mod refused")
            dest = tmp_path / "mods" / arg["as"]
            shutil.copytree(dest.parent / arg["name"], dest)
            meta = json.loads((dest / "mod.json").read_text())
            meta.update(cloned_from=dict(name=arg["name"], version=h.version))
            (dest / "mod.json").write_text(json.dumps(meta, indent=2))
            code = (dest / "main.js").read_text()  # Herdr gives a clone its own overlays
            (dest / "main.js").write_text(code.replace(f'mod: "{arg["name"]}"', f'mod: "{arg["as"]}"'))
        elif cmd == "layout.clone":
            h.active = arg["as"]
            source = arg["name"]
            tree = json.loads(h.layout_path(source).read_bytes())
            if source != "main":
                tree.update(cloned_from=dict(name=source, version=h.version))
            h.layout_path(h.active).write_text(json.dumps(tree))
            settings = json.loads(h.settings.read_text())
            if h.fail != "options":
                settings["layouts"][h.active] = settings["layouts"][source]
            h.settings.write_text(json.dumps(settings))
        else:
            assert cmd == "layout.switch"
            h.active = arg["name"]
        return '{"ok":true}'

    h.app = app
    return h


def test_color_hooks_wrap_only_exact_stock_image_builders():
    pane = (b"p.tint ? svg(p.icon).size(size).flex_none().text_color(color)"
            b" : image(p.icon).w(size).h(size).flex_none()")
    tabs = b"program.tint ? svg(program.icon).size(14).text_color(%s) : image(program.icon).size(14)"
    assert b"p.directorIcon?.() ?? image(p.icon)" in layout.patch("pane", pane + PANE)
    patched = layout.patch("tabs", TABS + tabs % b"ink" + tabs % b"t.muted")
    assert patched.count(b"program.directorIcon?.() ?? image(program.icon)") == 2
    for kind, raw in [("pane", PANE + pane * 2), ("tabs", TABS + tabs % b"custom")]:
        assert b".directorIcon" not in layout.patch(kind, raw)


def test_round_trip_restart_and_uninstall(host):
    original = host.settings.read_bytes()
    assert not host.run("status")["enabled"] and not host.commands
    host.run("enable")
    record = json.loads(host.manifest.read_text())
    paths = host.paths(record)
    assert record["name"] == host.active
    assert (paths["tabs"] / "accent.js").read_bytes() == Path(layout.__file__).with_name("accent.js").read_bytes()
    assert paths["tabs"].joinpath("main.js").read_text().count("director.picture") == 2
    assert "label(tab, lead)" in paths["tabs"].joinpath("main.js").read_text()
    assert "const st = p.status;" in paths["pane"].joinpath("main.js").read_text()
    assert host.main.read_bytes() == TREE
    assert host.run("status") == dict(enabled=True, stale=False, selected=True, source="main",
                                        missing=False, tabsOnly=False)
    # A new process with no window may restore the saved choice on uninstall.
    shared = host.home / "shared.json"
    shared.write_text(json.dumps(dict(layout=host.active, other=True)))
    layout.main(host.home, "uninstall")
    assert json.loads(shared.read_text()) == dict(layout="main", other=True)
    assert not host.manifest.exists() and not any(p.exists() for p in paths.values())
    assert host.settings.read_bytes() == original


@pytest.mark.parametrize("fail", ["verify", "check", "options"])
def test_failed_clone_restores_main(host, fail):
    host.fail = fail
    before = json.loads(host.settings.read_text())
    with pytest.raises(ValueError):
        host.run("enable")
    assert host.active == "main" and not host.manifest.exists()
    assert json.loads(host.settings.read_text()) == before
    assert not list(host.home.glob("*/director-*"))


def test_personal_unknown_or_edited_layout_is_untouched(host):
    host.active = "mine"
    host.layout_path("mine").write_text('{"children":[]}')
    with pytest.raises(ValueError, match="tab renderer"):
        host.run("enable")
    host.active = "main"
    host.version = "new"
    with pytest.raises(ValueError, match="Unrecognized"):
        host.run("enable")
    assert not host.commands
    host.version = layout.VERSION
    host.run("enable")
    paths = host.paths(json.loads(host.manifest.read_text()))
    custom = paths["tabs"] / "note"
    custom.write_text("keep")
    for action in ("refresh", "disable"):
        with pytest.raises(ValueError, match="changes"):
            host.run(action)
    assert "changes" in host.run("uninstall")["message"]
    assert custom.read_text() == "keep" and all(p.exists() for p in copies(paths))


def test_stale_copy_refresh_fails_closed_and_can_turn_off(host):
    host.run("enable")
    saved = host.active
    host.version = "new"
    assert host.run("status")["stale"]
    with pytest.raises(ValueError, match="Unrecognized"):
        host.run("refresh")
    assert host.active == saved
    host.version = layout.VERSION
    host.fail = "options"
    with pytest.raises(ValueError):
        host.run("refresh")
    assert host.active == saved
    host.fail = None
    host.run("refresh")
    assert host.active != saved and not host.main.with_name(saved + ".json").exists()
    settings = json.loads(host.settings.read_text())
    settings["zoom"] = 2
    host.settings.write_text(json.dumps(settings))
    host.run("disable")
    assert host.active == "main"
    assert json.loads(host.settings.read_text()) == {"zoom": 2, "layouts": {"main": {"helpers": "show"}}}


def test_interrupted_switch_recovers_from_disk(host, monkeypatch):
    before = host.settings.read_bytes()
    def interrupt(_):
        raise KeyboardInterrupt

    with monkeypatch.context() as m:
        m.setattr(layout.time, "sleep", interrupt)
        with pytest.raises(KeyboardInterrupt):
            host.run("enable")
    assert host.active.startswith("director-")
    assert not host.run("status")["enabled"]
    assert host.active == "main" and host.settings.read_bytes() == before
    assert not host.manifest.exists() and not list(host.home.glob("*/director-*"))


def test_mod_props_only_in_the_correct_local_space(monkeypatch):
    def block(pane, mod="director", **props):
        return dict(id=pane, type="block", title="Director Board", content=dict(mod=mod, props=props))

    root = dict(children=[block("bar", space="s"), block("panel", space="s", part="files"),
                          block("other", mod="terminal", space="s"), block("launcher"),
                          block("wrong", space="x", part="board"), block("board", space="s", part="board")])
    space = dict(id="s", tabs=[dict(id="tab", root=root)])

    def rpc(args, **opts):
        assert args == ["hc", "connect"] and json.loads(opts["input"])["method"] == "doc.get"
        doc = dict(spaces=[space, dict(space, machine="remote")])
        return layout.subprocess.CompletedProcess(args, 0, stdout=json.dumps(dict(result=dict(value=doc))))

    monkeypatch.setattr(layout.subprocess, "run", rpc)
    assert layout.owners() == [dict(space="s", tab="tab", pane="bar", part="main")]


@pytest.fixture
def studio(host):
    host.active = "studio"
    tree = json.loads(TREE)
    tree.update(cloned_from=dict(name="main", version="0.1.20"), title="Studio")
    nodes = tree["children"]
    nodes[1]["content"]["pane"]["header"]["content"]["mod"] = "studio-pane"
    nodes[2]["content"] = dict(mod="studio-side", props=dict(mod="sheet-tabs"))
    host.layout_path("studio").write_text(json.dumps(tree, indent=4))
    pane = host.home / "mods/studio-pane"
    pane.mkdir()
    (pane / "main.js").write_bytes(b"// custom spacing\n" + PANE)
    (pane / "main.js.bak").write_bytes(PANE)
    (pane / "mod.json").write_text(json.dumps(dict(cloned_from=dict(name="sheet-pane", version=layout.VERSION))))
    host.settings.write_text('{"layouts":{"main":{},"studio":{"pane_gaps":"4"}},"zoom":1}\n')
    return host


def test_personal_copy_and_refresh(studio):
    h = studio
    original = h.layout_path("studio").read_bytes()
    settings = h.settings.read_bytes()
    pane = h.home / "mods/studio-pane/main.js"
    assert h.run("status") == dict(enabled=False, source="studio", tabsOnly=False)
    with pytest.raises(ValueError, match="Layout changed"):
        h.run("enable", "main")
    assert not h.commands
    h.run("enable", "studio")
    paths = h.paths(json.loads(h.manifest.read_text()))
    nodes = json.loads(paths["layout"].read_text())["children"]
    assert nodes[0]["content"]["mod"] == paths["tabs"].name
    assert nodes[1]["content"]["pane"]["header"]["content"]["mod"] == paths["pane"].name
    assert nodes[2] == json.loads(original)["children"][2]
    assert json.loads(h.settings.read_text())["layouts"][h.active] == {"pane_gaps": "4"}
    assert (paths["pane"] / "main.js.bak").read_bytes() == PANE
    assert (paths["pane"] / "main.js").read_bytes() == layout.patch("pane", pane.read_bytes())
    assert pane.read_bytes() == b"// custom spacing\n" + PANE
    assert not h.run("status")["stale"]
    pane.write_bytes(b"// new spacing\n" + PANE)
    assert h.run("status")["stale"]
    h.run("refresh", "studio")
    assert all(not path.exists() for path in paths.values())
    assert not h.run("status")["stale"]
    assert (h.home / "mods" / (h.active + "-pane/main.js")).read_bytes().startswith(b"// new spacing")
    h.run("disable")
    assert h.active == "studio" and h.layout_path("studio").read_bytes() == original
    assert h.settings.read_bytes() == settings
    assert pane.read_bytes() == b"// new spacing\n" + PANE


@pytest.mark.parametrize("contents", [PANE * 2, b"custom header"])
def test_unpatchable_header_keeps_personal_renderer(studio, contents):
    h = studio
    (h.home / "mods/studio-pane/main.js").write_bytes(contents)
    assert h.run("status")["tabsOnly"] and h.run("enable")["tabsOnly"]
    assert h.run("status")["tabsOnly"]
    assert h.commands.count("mod.clone") == 1
    assert "studio-pane" in h.layout_path(h.active).read_text()
    h.run("disable")
    assert h.active == "studio"


def test_personal_tab_anchors_and_unknown_shipped_renderer(studio):
    h = studio
    path = h.layout_path("studio")
    tree = json.loads(path.read_bytes())
    tree["children"][0].update(id="strip", content=dict(mod="studio-tabs"))
    path.write_text(json.dumps(tree))
    tabs = h.home / "mods/studio-tabs"
    shutil.copytree(h.home / "mods/sheet-tabs", tabs)
    for code in (TABS + TABS, TABS.replace(b"c.id", b"other")):
        (tabs / "main.js").write_bytes(code)
        with pytest.raises(ValueError, match="tab renderer"):
            h.run("enable")
        assert not h.commands and not h.manifest.exists()
    (tabs / "main.js").write_bytes(b"// personal\n" + TABS)
    h.run("enable")
    h.run("disable")
    h.active = "main"
    (h.home / "mods/sheet-pane/main.js").write_bytes(PANE + b" ")
    assert h.run("enable")["tabsOnly"]
    h.run("disable")
    (h.home / "mods/sheet-tabs/main.js").write_bytes(TABS + b" ")
    with pytest.raises(ValueError, match="tab renderer"):
        h.run("enable")


def test_deleted_original_requires_explicit_fallback(studio):
    h = studio
    h.run("enable")
    h.layout_path("studio").unlink()
    assert h.run("status")["missing"]
    with pytest.raises(ValueError, match="deleted"):
        h.run("disable")
    assert h.active.startswith("director-")
    h.run("disable-main")
    assert h.active == "main" and not h.manifest.exists()


def test_personal_rollback_and_uninstall(studio, monkeypatch):
    h = studio
    before = h.settings.read_bytes()
    h.fail = "verify"
    with pytest.raises(ValueError, match="errors"):
        h.run("enable")
    assert h.active == "studio" and h.settings.read_bytes() == before
    h.fail = None

    def interrupt(_):
        raise KeyboardInterrupt

    with monkeypatch.context() as m:
        m.setattr(layout.time, "sleep", interrupt)
        with pytest.raises(KeyboardInterrupt):
            h.run("enable")
    assert h.run("status")["source"] == h.active == "studio"
    assert h.settings.read_bytes() == before
    h.run("enable")
    shared = h.home / "shared.json"
    shared.write_text(json.dumps(dict(layout=h.active)))
    layout.main(h.home, "uninstall")
    assert json.loads(shared.read_text())["layout"] == "studio"
    assert h.settings.read_bytes() == before and not list(h.home.glob("*/director-*"))


def test_interrupted_personal_clone_with_deleted_source(studio, monkeypatch):
    h = studio
    app = h.app

    def interrupt(*args):
        result = app(*args)
        if args[:2] == ("do", "layout.clone"):
            raise KeyboardInterrupt
        return result

    with monkeypatch.context() as m:
        m.setattr(h, "app", interrupt)
        with pytest.raises(KeyboardInterrupt):
            h.run("enable")
    h.layout_path("studio").unlink()
    assert h.run("status")["missing"]
    h.run("disable-main")
    assert h.active == "main" and not h.manifest.exists() and not list(h.home.glob("*/director-*"))


def test_edit_during_refresh_keeps_the_whole_previous_copy(studio, monkeypatch):
    h = studio
    h.run("enable")
    previous = h.active
    paths = h.paths(json.loads(h.manifest.read_text()))
    custom = paths["pane"] / "note"
    monkeypatch.setattr(layout.time, "sleep", lambda _: custom.write_text("work in progress"))
    with pytest.raises(ValueError, match="changes"):
        h.run("refresh")
    assert h.active == previous and custom.read_text() == "work in progress"
    assert all(path.exists() for path in copies(paths))
    assert json.loads(h.manifest.read_text())["name"] == previous


def test_a_second_layout_change_waits_with_a_plain_message(host):
    with host.manifest.with_suffix(".lock").open("a") as lock:
        layout.fcntl.flock(lock, layout.fcntl.LOCK_EX)
        with pytest.raises(ValueError, match="^Another layout change is running. Try again in a moment.$"):
            layout.main(host.home, "status")


def test_uninstall_takes_out_the_window_that_opens_director(host, monkeypatch):
    windows, count = host.home / "windows.json", host.home / "data/director/startup-window.json"
    board = {"board": {"mod": "board"}}
    kept = {"places": {"board": [1, 2]}, "kept": {"main": {**board, "director-startup": {}}, "mine": {"director-startup": {}}}}
    after = {"places": {"board": [1, 2]}, "kept": {"main": board, "mine": {}}}
    monkeypatch.setattr(layout, "Layout", lambda home: host)
    sent = []

    def command(shown, name, **args):
        sent.append((shown, name))
        data = json.loads(windows.read_text())
        del data["kept"][shown]["director-startup"]
        windows.write_text(json.dumps(data))

    host.command = command
    for closed, asked in ((False, [("main", "director.startup-off")]), (True, [])):
        sent.clear()
        windows.write_text(json.dumps(kept))
        count.write_text("{}")
        monkeypatch.setattr(host, "window_closed", lambda closed=closed: closed)
        assert layout.main(host.home, "uninstall") == {}
        assert json.loads(windows.read_text()) == after
        assert sent == asked and not count.exists()

    # A window that does not answer, then a list that Herdr itself cannot read, do not stop the uninstall.
    monkeypatch.setattr(host, "window_closed", lambda: False)
    host.command = lambda *_: (_ for _ in ()).throw(ValueError("refused"))
    windows.write_text(json.dumps(kept))
    layout.main(host.home, "uninstall")
    assert json.loads(windows.read_text()) == after
    windows.write_text("{")
    layout.main(host.home, "uninstall")
    assert windows.read_text() == "{"


# ── The power button of the sidebar, in the same copy ──
def mods(h):
    """What each block of the shown layout draws."""
    tree = json.loads(h.layout_path(h.active).read_text())
    found = {name: content.get("mod") for name, content in layout.contents(tree) if isinstance(name, str)}
    return found["tabs"], found["sidebar"], found["spaces"]


def test_the_power_button_alone_and_back(host):
    before, settings = host.main.read_bytes(), host.settings.read_bytes()
    assert host.run("status", part="power") == dict(enabled=False, source="main", tabsOnly=False)
    host.run("enable", "main", "power")
    name = host.active
    assert mods(host) == ("sheet-tabs", name + "-side", name + "-side"), "every block of the sidebar shows the same copy"
    code = (host.home / "mods" / (name + "-side") / "main.js").read_text()
    assert code.count("powerButton(t)") == 3 and f'mod: "{name}-side"' in code
    assert (host.home / "mods" / (name + "-side") / "power-button.js").read_bytes() == Path(layout.__file__).with_name("power-button.js").read_bytes()
    assert host.commands.count("mod.clone") == 1, "the tabs are not copied for a button"
    assert host.run("status", part="power")["enabled"] and not host.run("status", part="power")["stale"]
    assert not host.run("status")["enabled"] and host.run("disable") == {"enabled": False}
    host.run("disable", part="power")
    assert host.active == "main" and host.main.read_bytes() == before and host.settings.read_bytes() == settings
    assert not host.manifest.exists() and not list(host.home.glob("*/director-*"))


@pytest.mark.parametrize("first, second", [("icon", "power"), ("power", "icon")])
def test_both_parts_share_one_copy_and_either_can_go(host, first, second):
    host.run("enable", part=first)
    name = host.active
    host.commands.clear()
    host.run("enable", "main", second)
    assert host.active == name and not {"layout.clone", "layout.switch"} & set(host.commands), "no second switch"
    assert mods(host) == (name + "-tabs", name + "-side", name + "-side")
    for part in (first, second):
        assert host.run("status", part=part) == dict(enabled=True, stale=False, selected=True, source="main", missing=False, tabsOnly=False)
    with pytest.raises(ValueError, match="Layout changed"):
        host.run("enable", part=second)
    host.version = "new"  # Herdr was updated, and Director not yet: a part can still go
    host.run("disable", part=first)
    host.version = layout.VERSION
    assert host.active == name and not host.run("status", part=first)["enabled"]
    assert host.run("status", part=second) == dict(enabled=True, stale=False, selected=True, source="main", missing=False, tabsOnly=False)
    left = {path.name for path in (host.home / "mods").glob("director-*")}
    assert left == {name + "-" + kind for kind in layout.PARTS[second]}
    host.run("disable", part=second)
    assert host.active == "main" and not list(host.home.glob("*/director-*"))


def test_refresh_keeps_both_parts(host):
    host.run("enable")
    host.run("enable", part="power")
    host.run("refresh", part="power")
    assert mods(host) == (host.active + "-tabs", host.active + "-side", host.active + "-side")
    assert json.loads(host.manifest.read_text())["parts"] == ["icon", "power"]


def test_a_copy_made_before_the_power_button_stays_valid(host):
    host.run("enable")
    record = json.loads(host.manifest.read_text())
    del record["parts"]
    record["source"] = list(record["source"].values())
    host.manifest.write_text(json.dumps(record))
    assert host.run("status") == dict(enabled=True, stale=False, selected=True, source="main", missing=False, tabsOnly=False)
    host.run("enable", part="power")
    assert not host.run("status")["stale"] and not host.run("status", part="power")["stale"]


def test_a_sidebar_of_the_person_is_never_touched(host):
    host.active = "mine"
    host.settings.write_text('{"layouts":{"main":{},"mine":{},"bare":{}}}')
    tree = json.loads(TREE)
    for node in tree["children"][2:]:
        node["content"]["mod"] = "my-side"
    host.layout_path("mine").write_text(json.dumps(tree))
    shutil.copytree(host.home / "mods/sheet-side", host.home / "mods/my-side")
    for action in ("status", "enable"):
        with pytest.raises(ValueError, match="Your left sidebar is your own .“my-side”.. Director does not change it."):
            host.run(action, part="power")
    host.run("enable")  # the icon still can, and its copy keeps their sidebar
    assert mods(host)[1] == "my-side"
    with pytest.raises(ValueError, match="your own"):
        host.run("enable", part="power")
    assert host.run("status")["enabled"]
    tree["children"] = tree["children"][:2]
    host.layout_path("bare").write_text(json.dumps(tree))
    host.run("disable")
    host.active = "bare"
    with pytest.raises(ValueError, match="no left sidebar"):
        host.run("enable", part="power")


def test_a_changed_or_newer_stock_sidebar_is_refused(host):
    path = host.home / "mods/sheet-side/main.js"
    path.write_bytes(SIDE + b" ")
    with pytest.raises(ValueError, match="The power button in the sidebar requires Herdr"):
        host.run("enable", part="power")
    path.write_bytes(SIDE)
    host.version = "new"
    with pytest.raises(ValueError, match="The power button in the sidebar requires Herdr"):
        host.run("enable", part="power")
    assert not host.commands


def test_another_active_layout_asks_to_switch_back_first(host):
    host.run("enable")
    copy, host.active = host.active, "main"
    for action in ("status", "enable"):
        with pytest.raises(ValueError, match="Another layout is active"):
            host.run(action, part="power")
    host.active = copy
    host.run("enable", part="power")
    host.active = "main"
    host.run("disable", part="power")  # the copy nobody sees loses it too, without a switch
    assert host.active == "main" and not host.run("status")["selected"]


@pytest.mark.parametrize("going", [False, True])
def test_a_change_of_the_copy_that_was_cut_short_is_undone(host, monkeypatch, going):
    host.run("enable")
    if going:
        host.run("enable", part="power")
    name, before = host.active, host.layout_path(host.active).read_bytes()

    def interrupt(_):
        raise KeyboardInterrupt

    with monkeypatch.context() as m:
        m.setattr(layout.time, "sleep", interrupt)
        with pytest.raises(KeyboardInterrupt):
            host.run("disable" if going else "enable", part="power")
    assert host.layout_path(name).read_bytes() != before
    assert host.run("status")["enabled"] and host.active == name
    assert host.layout_path(name).read_bytes() == before
    assert (host.home / "mods" / (name + "-side")).exists() == going
    host.run("disable" if going else "enable", part="power")
    assert host.run("status", part="power")["enabled"] != going


def test_a_part_that_herdr_refuses_leaves_the_copy_as_it_was(host):
    host.run("enable")
    record, tree = host.manifest.read_bytes(), host.layout_path(host.active).read_bytes()
    state = host.main.parent / ".state" / (host.active + ".json")
    state.parent.mkdir()
    state.write_text(json.dumps(dict(file="what Herdr showed before")))  # it never takes the new tree
    with pytest.raises(ValueError, match="did not load"):
        host.run("enable", part="power")
    assert host.manifest.read_bytes() == record and host.layout_path(host.active).read_bytes() == tree
    assert not (host.home / "mods" / (host.active + "-side")).exists()


def test_what_a_cut_short_change_left_does_not_block_the_next_one(host):
    host.run("enable")
    (host.home / "mods" / (host.active + "-side")).mkdir()
    old = host.active
    host.run("enable", part="power")
    assert host.active != old and host.run("status", part="power")["enabled"] and host.run("status")["enabled"]


def test_a_changed_sidebar_copy_is_kept(host):
    host.run("enable", part="power")
    note = host.home / "mods" / (host.active + "-side") / "note"
    note.write_text("mine")
    with pytest.raises(ValueError, match="changes"):
        host.run("disable", part="power")
    assert "changes" in host.run("uninstall")["message"] and note.exists()


def test_uninstall_takes_both_parts_out(host):
    settings = host.settings.read_bytes()
    host.run("enable", part="power")
    host.run("enable")
    (host.home / "shared.json").write_text(json.dumps(dict(layout=host.active)))
    layout.main(host.home, "uninstall")
    assert json.loads((host.home / "shared.json").read_text())["layout"] == "main"
    assert host.settings.read_bytes() == settings and not list(host.home.glob("*/director-*")) and not host.manifest.exists()


# ── The groups of the sidebar, in the same copy ──
GROUPS = [dict(mod="director", props=dict(part="side", list=name)) for name in layout.LISTS]


def shown(h):
    tree = json.loads(h.layout_path(h.active).read_text())
    return [content for name, content in layout.contents(tree) if name in layout.LISTS][::-1]


def test_the_groups_copy_no_renderer_and_go_back(host):
    before = host.main.read_bytes()
    assert host.run("status", part="groups") == dict(enabled=False, source="main", tabsOnly=False)
    host.run("enable", "main", "groups")
    assert shown(host) == GROUPS and mods(host)[:2] == ("sheet-tabs", "sheet-side") and "mod.clone" not in host.commands
    assert host.run("status", part="groups") == dict(enabled=True, stale=False, selected=True, source="main", missing=False, tabsOnly=False)
    host.run("disable", part="groups")
    assert host.active == "main" and host.main.read_bytes() == before and not host.manifest.exists()


@pytest.mark.parametrize("order", [("icon", "power", "groups"), ("groups", "power", "icon"), ("power", "groups", "icon")])
@pytest.mark.parametrize("backwards", [False, True])
def test_the_groups_share_the_copy_in_any_order(host, order, backwards):
    for part in order:
        host.run("enable", part=part)
    host.run("refresh", part="groups")
    name, on = host.active, set(order)
    assert mods(host) == (name + "-tabs", name + "-side", "director") and shown(host) == GROUPS
    for part in reversed(order) if backwards else order:
        host.run("disable", part=part)
        on.discard(part)
        side = name + "-side" if "power" in on else "sheet-side"
        assert shown(host) == (GROUPS if "groups" in on else [dict(mod=side, props=dict(part=block)) for block in layout.LISTS])
        assert all(host.run("status", part=other)["enabled"] and not host.run("status", part=other)["stale"] for other in on)
    assert host.active == "main" and not list(host.home.glob("*/director-*"))


def test_lists_of_the_person_are_never_replaced(host):
    own = json.loads(TREE)
    own["children"][4]["content"] = {"mod": "my-agents"}
    host.layout_path("mine").write_text(json.dumps(own))
    host.active = "mine"
    for action in ("status", "enable"):
        with pytest.raises(ValueError, match="Your left sidebar is your own .“my-agents”.. Director does not change it."):
            host.run(action, part="groups")
    del own["children"][4]
    host.layout_path("mine").write_text(json.dumps(own))
    with pytest.raises(ValueError, match="no left sidebar"):
        host.run("enable", part="groups")
    host.active, host.version = "main", "new"
    with pytest.raises(ValueError, match="Groups in the sidebar require Herdr"):
        host.run("enable", part="groups")
