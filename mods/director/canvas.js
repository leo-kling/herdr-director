// The workflow drawing: a view of its own inside the Workflows page, so moving a step draws 60 nodes and nothing else.
// Herdr's cx.notify() wakes only the view whose handler runs. What the page must know goes through part.act(), which
// runs in a task of the page, and the page redraws this view with part.redraw(). See RECIPE.md, "Workflows".
import { PathBuilder, View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";
import { lineHeight, radius, type } from "./director.js";
import { directorIcon, statusIcon, text } from "./components.js";
import { directorTheme } from "./theme.js";
import { GRID, NAME, NODE, curveBox, edgeKey, fit, hit, inPoint, inputAt, isMain, links, names, neighbour, nodeById, onScreen, opening, outPoint, ports, reveal, sameEdge, snap, toWorld, zoomAt } from "./flow.js";

export const canvasParts = new Map(); // by the key in the props: a view cannot be handed an object
const DRAG = 4, LINE = 1.5;

const ICONS = [[/question|ask/i, "choice"], [/ticket/i, "board"], [/schedule|cron|wait/i, "clock"], [/webhook/i, "webhook"], [/\bif\b|switch|filter|merge/i, "branch"],
  [/postgres|mysql|sql|redis|mongo|sheet|table/i, "database"], [/\bcode\b|function|command/i, "code"], [/http/i, "globe"]];
const GROUPS = { trigger: "bolt", agent: "team", flow: "branch", data: "database", code: "code", app: "layers" };
const TEAM = { "Ask a dev": "team", "Ask the lead": "team", "Ask you": "choice", "Add a ticket": "board", "List tickets": "board", "Run a command": "code" };
export const nodeIcon = node => (node.group === "agent" && TEAM[node.label]) || ICONS.find(([match]) => match.test(node.label || ""))?.[1] || GROUPS[node.group] || "layers";
const RUN_COLOR = { success: "working", error: "danger", running: "doing", waiting: "attention", queued: "muted", canceled: "muted" };
const RUN_ICON = { success: ["done", "Succeeded"], error: ["error", "Failed"], running: ["working", "Running"], waiting: ["blocked", "Waiting"], queued: ["queued", "Queued"],
  canceled: ["canceled", "Canceled"] };
export const runName = state => RUN_ICON[state]?.[1] || state || "Never run";
export const runIcon = (t, state, size = 14) => statusIcon(t, state ? RUN_ICON[state]?.[0] : "todo", { size, label: runName(state) });

const local = e => { const zoom = settings().zoom || 1; return { x: e.local_position.x / zoom, y: e.local_position.y / zoom }; };

// Built paths are kept: dragging one step only builds its own links again.
const built = new Map();
function path(key, build) {
  let found = built.get(key);
  if (!found) {
    if (built.size > 600) built.clear();
    built.set(key, found = build());
  }
  return found;
}
function drawLink({ a, curve }, view, color, { dash = false, width = LINE } = {}) {
  const box = curveBox(a, curve), pad = 4, at = (p, axis) => (p - box[axis]) * view.z + pad;
  const points = [[a.x, a.y], ...curve].map(list => list.map((v, i) => Math.round(at(v, i % 2 ? "y" : "x") * 10) / 10));
  const shape = path(`${width}${dash}${points}`, () => {
    const p = PathBuilder.stroke(width);
    if (dash) p.dash_array([5, 4]);
    p.move_to(points[0][0], points[0][1]);
    for (const [x, y, ax, ay, bx, by] of points.slice(1)) p.cubic_bezier_to(x, y, ax, ay, bx, by);
    return p.build();
  });
  return window.paint_path(shape, color).absolute().left(view.x + box.x * view.z - pad).top(view.y + box.y * view.z - pad)
    .w(box.w * view.z + pad * 2).h(box.h * view.z + pad * 2);
}
// One dashed line per row makes a field of dots from a single path. It moves with the view by less than one step.
function drawDots(t, view, width, height) {
  let step = GRID * view.z;
  while (step < 18) step *= 2;
  const w = Math.ceil(width / 200) * 200 + 200, h = Math.ceil(height / 200) * 200 + 200, rounded = Math.round(step * 100) / 100;
  const shape = path(`dots ${rounded} ${w} ${h}`, () => {
    const p = PathBuilder.stroke(LINE).dash_array([LINE, rounded - LINE]);
    for (let y = 0; y <= h; y += rounded) p.move_to(0, y + 1).line_to(w, y + 1);
    return p.build();
  });
  const offset = v => ((v % rounded) + rounded) % rounded - rounded;
  return window.paint_path(shape, t.stroke).absolute().left(offset(view.x)).top(offset(view.y)).w(w).h(h);
}

export class FlowCanvas extends View {
  init(props, cx) {
    this.part = canvasParts.get(props.key);
    this.part.canvasView = this;
    this.handle = cx.focus_handle();
  }
  update() {}
  focus() { this.handle.focus(); }
  get open() { return this.part.open; }
  get graph() { return this.open.history.graph; }

  resized({ width, height }, cx) {
    const zoom = settings().zoom || 1, w = Math.round(width / zoom), h = Math.round(height / zoom), o = this.open;
    this.size = { width: w, height: h }; // the next workflow may open at the same size, with no event
    if (!o || (o.width === w && o.height === h)) return;
    const first = !o.view;
    Object.assign(o, { width: w, height: h });
    if (o.history) {
      if (first || o.fitted) this.fit(o.fitted !== "all");
      else if (o.sel?.node && nodeById(this.graph, o.sel.node)) o.view = reveal(o.view, nodeById(this.graph, o.sel.node), w, h);
    }
    cx.notify();
  }
  fit(start = false) {
    const o = this.open;
    o.view = (start ? opening : fit)(this.graph, o.width, o.height, o.width < 500 ? 16 : 48);
    o.fitted = start ? "start" : "all"; // stays so while the page is resized, until the person moves it
  }
  zoom(factor, p, cx) {
    const o = this.open;
    if (!o.view) return;
    o.view = zoomAt(o.view, factor, p || { x: o.width / 2, y: o.height / 2 });
    o.fitted = false;
    cx.notify();
  }

  // ── Pointer. One handler for the whole drawing: flow.js says what is under it ──
  down(e, cx) {
    const o = this.open, at = local(e);
    if (!o.view) return;
    const found = hit(this.graph, toWorld(o.view, at), o.view.z);
    o.linking = null;
    this.drag = { at, view: o.view, found, moved: false };
    if (found?.kind === "node") this.drag.start = nodeById(this.graph, found.node);
    cx.notify();
  }
  pan(e, cx) { if (this.open?.view) this.drag = { at: local(e), view: this.open.view, moved: false, found: null }; cx.notify(); }
  move(e, cx) {
    const { drag, open: o } = this, at = local(e);
    if (!drag) return;
    // Released outside the window: Herdr tells no one.
    if (!e.pressed_button) return this.up(e, cx);
    const dx = at.x - drag.at.x, dy = at.y - drag.at.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG) return;
    drag.moved = true;
    const { found } = drag;
    if (found?.kind === "node") {
      if (this.part.saving) return;
      const x = snap(drag.start.x + dx / o.view.z), y = snap(drag.start.y + dy / o.view.z), now = nodeById(this.graph, found.node);
      o.sel = { node: found.node };
      if (!now || (now.x === x && now.y === y)) return;
      o.history.do([{ op: "move", node: found.node, x, y }], "drag " + found.node);
    } else if (found?.kind === "out") {
      const p = toWorld(o.view, at);
      drag.to = p;
      drag.target = inputAt(this.graph, p, found.node, o.view.z);
    } else {
      o.view = { ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy };
      o.fitted = false;
    }
    cx.notify();
  }
  up(_e, cx) {
    const { drag, open: o } = this;
    if (!drag) return;
    this.drag = null;
    const { found, moved, target } = drag;
    if (found?.kind === "node") {
      if (moved) o.history.seal();
      this.part.act(cx => moved ? this.part.moved(found.node, cx) : this.part.select({ node: found.node }, cx));
    } else if (found?.kind === "out") {
      if (target) this.part.act(cx => this.part.edit([{ op: "connect", from: found.node, out: found.out, ...target }], null, cx));
      else if (!moved) this.part.act(cx => this.part.select({ node: found.node }, cx));
    } else if (!moved) this.part.act(cx => this.part.select(found ? { edge: found.edge } : null, cx));
    cx.notify();
  }
  over(e, cx) {
    const o = this.open;
    if (this.drag || !o.view) return;
    const found = hit(this.graph, toWorld(o.view, local(e)), o.view.z);
    const key = found && (found.node ? found.kind + found.node + (found.out ?? "") : edgeKey(found.edge));
    if (key === this.hovered?.key) return;
    this.hovered = found && { ...found, key };
    cx.notify();
  }
  wheel(e, cx) {
    const o = this.open;
    if (!o.view) return;
    cx.stop_propagation();
    if (e.modifiers.platform || e.modifiers.control) return this.zoom(Math.exp(e.delta.y * 0.01), local(e), cx);
    const across = e.modifiers.shift && !e.delta.x; // a plain mouse wheel
    o.view = { ...o.view, x: o.view.x + (across ? e.delta.y : e.delta.x), y: o.view.y + (across ? 0 : e.delta.y) };
    o.fitted = false;
    cx.notify();
  }

  // ── Keyboard ──
  key(e, cx) {
    const o = this.open, { part } = this, { modifiers: m } = e, id = o.sel?.node, graph = this.graph;
    if (!o.view || m.platform || m.control) return; // Save, Undo and Redo belong to the page
    const arrow = ["left", "right", "up", "down"].includes(e.key), done = () => cx.stop_propagation();
    if (o.linking) {
      done();
      const link = o.linking;
      if (arrow) {
        const next = neighbour(graph, link.to || link.from, e.key);
        if (next) { link.to = next === link.from ? null : next; this.show(next); }
      } else if (e.key === "c") link.out = (link.out + 1) % ports(graph).get(link.from).outputs.length;
      else if (e.key === "escape") o.linking = null;
      else if (e.key === "enter" && link.to && ports(graph).get(link.to).inputs) {
        o.linking = null;
        part.act(cx => part.edit([{ op: "connect", from: link.from, out: link.out, to: link.to, in: 0 }], null, cx));
      }
      return cx.notify();
    }
    if (arrow && (m.shift || m.alt) && id) {
      done();
      const n = nodeById(graph, id), step = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[e.key];
      part.act(cx => part.edit([{ op: "move", node: id, x: snap(n.x) + step[0] * GRID, y: snap(n.y) + step[1] * GRID }], "keys " + id, cx));
      return;
    }
    if (arrow) {
      done();
      const next = neighbour(graph, id, e.key);
      if (!next) return;
      this.show(next);
      part.act(cx => part.select({ node: next }, cx, o.panel === "step"));
      return;
    }
    const run = {
      enter: id && (() => part.act(cx => part.select({ node: id }, cx, true, true))),
      escape: () => part.act(cx => part.escape(cx)),
      delete: o.sel && (() => part.act(cx => part.remove(cx))),
      d: id && (() => part.act(cx => part.edit([{ op: "disable", node: id, value: !nodeById(this.graph, id).disabled }], null, cx))),
      c: id && ports(graph).get(id).outputs.length && (() => { o.linking = { from: id, out: 0, to: null }; }),
      "+": () => this.zoom(1.25, null, cx), "-": () => this.zoom(0.8, null, cx), "0": () => this.zoom(1 / o.view.z, null, cx), "1": () => this.fit(),
    }[{ backspace: "delete", "=": "+" }[e.key] || e.key];
    if (!run) return;
    done();
    run();
    cx.notify();
  }
  show(id) {
    const o = this.open, next = reveal(o.view, nodeById(this.graph, id), o.width, o.height);
    if (next !== o.view) { o.view = next; o.fitted = false; }
  }

  // ── Drawing ──
  render(cx) {
    const t = directorTheme(cx, this.part.reducedMotion), o = this.open;
    const root = div().id("flow-canvas").relative().size_full().overflow_hidden().bg(t.backdrop).text_color(t.text).font_family(t.type.ui)
      .on_size_change((size, cx) => this.resized(size, cx));
    if (!o?.history || !o.view) return root;
    const { view, width, height } = o, { graph } = this, { drag } = this, known = ports(graph), run = o.shown && new Map((o.run?.nodes || []).filter(n => !["pending", "skipped"].includes(n.state)).map(n => [n.id, n]));
    root.track_focus(this.handle).tab_index(0).role("group")
      .accessibility_label("Workflow drawing. Arrow keys choose a step, Enter opens it, Shift and arrows move it, C connects it, D turns it off, Delete removes it.")
      .focus(s => s.border_1().border_color(t.action))
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", (e, cx) => { this.handle.focus(); this.down(e, cx); }).on_mouse_down("middle", (e, cx) => this.pan(e, cx))
      .on_scroll_wheel((e, cx) => this.wheel(e, cx)).on_pinch((e, cx) => this.zoom(1 + e.delta, local(e), cx));
    if (drag) root.on_window_mouse_move((e, cx) => this.move(e, cx)).on_window_mouse_up("left", (e, cx) => this.up(e, cx))
      .on_window_mouse_up("middle", (e, cx) => this.up(e, cx));
    else root.on_mouse_move((e, cx) => this.over(e, cx));
    const over = drag ? null : this.hovered;
    if (drag?.moved && drag.found?.kind === "node") root.cursor_grabbing();
    else if (drag?.moved && !drag.found) root.cursor_grabbing();
    else if (over?.kind === "out" || drag?.found?.kind === "out") root.cursor_crosshair();
    else if (over) root.cursor_pointer();

    root.child(drawDots(t, view, width, height));
    for (const note of graph.notes || []) if (onScreen(view, note, width, height)) root.child(this.note(t, note, view));
    const named = names(graph, view.z, known), taken = new Set();
    for (const link of links(graph, known, view.z, named)) {
      const { edge } = link, box = curveBox(link.a, link.curve);
      if (!onScreen(view, box, width, height)) continue;
      const picked = o.sel?.edge && sameEdge(o.sel.edge, edge), from = run?.get(edge.from), to = run?.get(edge.to);
      const ran = from && to && ["success", "error"].includes(from.state);
      if (ran) taken.add(`${edge.from} ${edge.out || 0}`);
      const color = picked ? t.text : ran ? t.working : over?.kind === "edge" && over.key === edgeKey(edge) ? t.secondary : t.muted + (run ? "70" : "B0");
      root.child(drawLink(link, view, color, { dash: !isMain(edge), width: picked ? 2.5 : LINE }));
    }
    for (const n of graph.nodes) if (onScreen(view, { x: n.x - 40, y: n.y, w: NODE + 80, h: NODE + 56 }, width, height))
      root.child(this.node(t, n, view, known.get(n.id), run?.get(n.id), over));
    // An output nobody uses still says what it is for.
    for (const [key, name] of named) if (onScreen(view, { x: name.x, y: name.y - NODE, w: NODE * 2, h: NODE * 2 }, width, height))
      root.child(this.name(t, name, view, taken.has(key) ? t.working : name.used ? t.secondary : t.muted));
    const link = drag?.moved && drag.found?.kind === "out" ? { from: drag.found.node, out: drag.found.out, to: drag.target?.to, in: drag.target?.in, at: drag.to } : o.linking;
    if (link) root.child(this.pending(t, link, view, known, named));
    return root;
  }

  pending(t, link, view, known, named) {
    const from = nodeById(this.graph, link.from), a = outPoint(from, link.out, known.get(from.id).outputs.length), to = link.to && nodeById(this.graph, link.to);
    const b = to ? inPoint(to, link.in || 0, known.get(to.id).inputs) : link.at || { x: a.x + NODE * 0.6, y: a.y };
    const name = named.get(`${link.from} ${link.out}`);
    if (name) a.x += (NAME.gap + name.width + NAME.after) / view.z;
    const bend = Math.max(24, Math.abs(b.x - a.x) / 2);
    return drawLink({ a, curve: [[b.x, b.y, a.x + bend, a.y, b.x - bend, b.y]] }, view, t.text, { dash: !to, width: 2 });
  }
  name(t, { text: said, x, y, width }, view, color) {
    return text(t, said, "micro", color).absolute().left(view.x + x * view.z + NAME.gap).top(view.y + y * view.z - NAME.high / 2).w(width).truncate();
  }
  note(t, note, view) {
    const z = view.z, size = Math.max(9, Math.min(13, 12 * z));
    const lines = z < 0.3 ? [] : String(note.text || "").split("\n").slice(0, 40);
    return v_flex().absolute().left(view.x + note.x * z).top(view.y + note.y * z).w(note.w * z).h(note.h * z).p(10 * z).overflow_hidden()
      .rounded(radius.action).border_1().border_color(t.attention + "38").bg(t.attention + "0F").text_size(size).line_height(`${Math.round(size * 1.4)}px`).text_color(t.secondary)
      .children(lines.map(line => {
        const title = /^#+\s*/.test(line);
        return div().flex_none().min_h(size).whitespace_normal().when(title, el => el.font_medium().text_color(t.text)).child(line.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "") || " ");
      }));
  }

  node(t, n, view, { inputs, outputs }, ran, over) {
    const o = this.open, z = view.z, size = NODE * z, picked = o.sel?.node === n.id, target = (this.drag?.target?.to || o.linking?.to) === n.id;
    const state = ran?.state, live = state === "running" || state === "waiting", quiet = n.disabled || (o.shown && o.run && !ran);
    const border = picked || target ? t.text : state ? t[RUN_COLOR[state]] : over?.node === n.id ? t.muted : t.stroke;
    const round = Math.max(3, 10 * z), mark = Math.max(12, Math.min(18, 18 * z));
    const box = div().relative().size(size).flex().items_center().justify_center().bg(t.raised).rounded(round)
      .when(n.group === "trigger", el => el.rounded_l(size * 0.38)).when(picked || target || live, el => el.border_2()).when(!(picked || target || live), el => el.border_1())
      .border_color(border)
      .child(directorIcon(t, nodeIcon(n), t.secondary, Math.max(10, 32 * z)).when(quiet, el => el.opacity(0.45)));
    const badge = state ? runIcon(t, state, mark) : n.problem ? statusIcon(t, "external", { size: mark, label: "Needs attention" }) : null;
    // On a disc of the background, so that the edge of the step does not run through it.
    if (badge) box.child(h_flex().absolute().right(-mark / 2).bottom(-mark / 2).size(mark + 4).items_center().justify_center().rounded_full().bg(t.backdrop).child(badge));
    const dot = Math.max(5, 9 * z), show = z >= 0.3;
    if (show && inputs) for (let i = 0; i < inputs; i++) box.child(div().absolute().left(-dot / 4 - 1).top(size * (i + 1) / (inputs + 1) - dot * 0.75).w(dot / 2).h(dot * 1.5).rounded(1.5).bg(target ? t.text : t.muted));
    if (show) outputs.forEach((_, i) => {
      const hot = over?.kind === "out" && over.node === n.id && over.out === i, d = hot ? dot + 6 : dot;
      box.child(div().absolute().left(size - d / 2 - 1).top(size * (i + 1) / (outputs.length + 1) - d / 2 - 1).size(d).rounded_full()
        .bg(hot ? t.text : t.muted));
    });
    const wide = Math.max(size, 208 * z), text = Math.max(10, Math.min(14, 13 * z)), note = ran?.would || (ran?.how ? n.summary : ran?.waiting ? "Waiting" : ran && state !== "running" ? this.part.took(ran.duration) : n.disabled ? "Off" : n.summary);
    const el = v_flex().id("flow-node-" + n.id).absolute().left(view.x + n.x * z).top(view.y + n.y * z).w(size).items_center().role("button")
      .accessibility_label([n.name, n.label, n.disabled && "off", state].filter(Boolean).join(", ")).child(box);
    if (z >= 0.3) el.child(v_flex().absolute().top(size + 6 * z).left((size - wide) / 2).w(wide).items_center()
      .child(div().max_w("100%").truncate().text_size(text).line_height(`${Math.round(text * 1.35)}px`).font_medium().text_color(quiet ? t.muted : t.text)
        .when(n.disabled, name => name.line_through()).child(n.name))
      .when(z >= 0.7 && note, el => el.child(div().max_w("100%").truncate().text_size(type.micro).line_height(lineHeight.micro).text_color(state ? t[RUN_COLOR[state]] : t.muted).child(note))));
    return el;
  }
}
