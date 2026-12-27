// Workflow graphs without the host: places, links, edits and what changed. workflows.js draws them. See CONTRACT.md, "Workflows".
// World units are n8n's: x and y are the top left corner of a 96 px node, on a 16 px grid. A graph is never changed in
// place, so a step of the history is just the graph before it.
export const NODE = 96, GRID = 16, ZOOM_MIN = 0.15, ZOOM_MAX = 2;
const REACH = 40; // how far a link leaves a port before it turns

export const nodeById = (graph, id) => graph.nodes.find(n => n.id === id);
const main = edge => !edge.type || edge.type === "main";
export const isMain = main;
export const sameEdge = (a, b) => a.from === b.from && a.to === b.to && (a.out || 0) === (b.out || 0) && (a.in || 0) === (b.in || 0)
  && (a.type || "main") === (b.type || "main");
export const edgeKey = e => [e.from, e.out || 0, e.to, e.in || 0, e.type || "main"].join("\u0000");

// An n8n that does not say how many ports a node has still shows the ones in use.
export function ports(graph) {
  const found = new Map(graph.nodes.map(n => [n.id, { inputs: n.inputs ?? (n.group === "trigger" ? 0 : 1),
    outputs: Array.isArray(n.outputs) ? [...n.outputs] : [""] }]));
  // A model or a tool only serves the step above it.
  for (const e of graph.edges) if (!main(e) && found.has(e.from)) found.get(e.from).outputs = [];
  for (const e of graph.edges) {
    if (!main(e)) continue;
    const from = found.get(e.from), to = found.get(e.to);
    while (from && from.outputs.length <= (e.out || 0)) from.outputs.push("");
    if (to) to.inputs = Math.max(to.inputs, (e.in || 0) + 1);
  }
  return found;
}
// Ports share the side of the node evenly.
const along = (index, count) => NODE * (index + 1) / (Math.max(1, count) + 1);
export const outPoint = (node, index, count) => ({ x: node.x + NODE, y: node.y + along(index, count) });
export const inPoint = (node, index, count) => ({ x: node.x, y: node.y + along(index, count) });

// The names of the outputs, such as true and false. A name stands right of its port and its lines start after it, whichever
// way they go. So it needs a width before it is drawn: a little more than the letters take. gap, after and width are pixels.
export const NAME = Object.freeze({ gap: 10, after: 4, high: 14, most: 110 });
const nameWidth = text => Math.min(NAME.most, Math.ceil([...text].reduce((sum, c) => sum + (/[mwMW@%\u2E80-\uFFFF]/.test(c) ? 11 : /[iljtfrI.,:;'|!() ]/.test(c) ? 3.8 : /[A-Z]/.test(c) ? 8 : 6.3), 2)));
export function names(graph, z = 1, known = ports(graph)) {
  const found = new Map();
  if (z < 0.45) return found;
  const nodes = new Map(graph.nodes.map(n => [n.id, n])), leaving = new Map();
  for (const e of graph.edges) if (main(e) && nodes.has(e.to)) leaving.set(e.from, [...leaving.get(e.from) || [], e]);
  for (const node of graph.nodes) {
    const { outputs } = known.get(node.id), edges = leaving.get(node.id) || [], count = outputs.length;
    if (NODE / (count + 1) * z < NAME.high) continue;
    const said = outputs.map((name, i) => (count > 1 && name) || edges.find(e => (e.out || 0) === i && e.label)?.label || "");
    if (!said.some(Boolean)) continue;
    // One width for the node, so that the line of one output does not cross the name of the next.
    let width = Math.max(...said.filter(Boolean).map(nameWidth));
    for (const e of edges) {
      const across = (nodes.get(e.to).x - node.x - NODE) * z;
      if (across > 0) width = Math.min(width, across - NAME.gap - NAME.after - 16);
    }
    if (width < 14) continue; // no room: the step's panel still names it
    said.forEach((text, out) => {
      if (text) found.set(node.id + " " + out, { node: node.id, out, text, width, used: edges.some(e => (e.out || 0) === out), ...outPoint(node, out, count) });
    });
  }
  return found;
}

// Every link with the points it runs between, once per drawing.
export function links(graph, known = ports(graph), z = 1, named = names(graph, z, known)) {
  const nodes = new Map(graph.nodes.map(n => [n.id, n])), result = [];
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    if (!from || !to) continue;
    // A model or a tool sits under the step that uses it. Its link stops below the name.
    const [a, b] = main(edge) ? [outPoint(from, edge.out || 0, known.get(from.id).outputs.length), inPoint(to, edge.in || 0, known.get(to.id).inputs)]
      : [{ x: from.x + NODE / 2, y: from.y }, { x: to.x + NODE / 2, y: to.y + NODE + 44 }];
    const name = main(edge) && named.get(`${from.id} ${edge.out || 0}`);
    if (name) a.x += (NAME.gap + name.width + NAME.after) / z;
    result.push({ edge, a, b, curve: curve(a, b, !main(edge)) });
  }
  return result;
}
// A smooth link, as cubic pieces [x, y, ax, ay, bx, by] after its first point. One that goes back passes below both nodes.
export function curve(a, b, upright = false) {
  if (upright) {
    const bend = Math.max(REACH / 2, Math.abs(a.y - b.y) / 2);
    return [[b.x, b.y, a.x, a.y - bend, b.x, b.y + bend]];
  }
  const dx = b.x - a.x;
  if (dx >= -NODE / 4) {
    const bend = Math.max(Math.min(REACH, Math.abs(dx) + Math.abs(b.y - a.y)), dx / 2);
    return [[b.x, b.y, a.x + bend, a.y, b.x - bend, b.y]];
  }
  const low = Math.max(a.y, b.y) + NODE, middle = (a.x + b.x) / 2;
  return [[middle, low, a.x + REACH * 2.5, a.y, a.x + REACH * 2.5, low], [b.x, b.y, b.x - REACH * 2.5, low, b.x - REACH * 2.5, b.y]];
}
export function curveBox(a, pieces) {
  // The control points hold the curve: no need for its exact extent.
  const xs = [a.x], ys = [a.y];
  for (const p of pieces) { xs.push(p[0], p[2], p[4]); ys.push(p[1], p[3], p[5]); }
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
export function curvePoint(a, pieces, at) {
  const total = pieces.length, i = Math.min(total - 1, Math.floor(at * total)), t = at * total - i, u = 1 - t;
  const from = i ? { x: pieces[i - 1][0], y: pieces[i - 1][1] } : a, [x, y, ax, ay, bx, by] = pieces[i];
  const mix = (p, c, d, q) => u ** 3 * p + 3 * u * u * t * c + 3 * u * t * t * d + t ** 3 * q;
  return { x: mix(from.x, ax, bx, x), y: mix(from.y, ay, by, y) };
}

// ── View: { x, y, z } puts a world point at x + wx * z ──
export const toWorld = (view, p) => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
export const toScreen = (view, p) => ({ x: view.x + p.x * view.z, y: view.y + p.y * view.z });
const clampZoom = z => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
// Zoom around a point of the screen: what is under the pointer stays there.
export function zoomAt(view, factor, p) {
  const z = clampZoom(view.z * factor), at = toWorld(view, p);
  return { x: p.x - at.x * z, y: p.y - at.y * z, z };
}
export function bounds(graph) {
  // Names sit under the nodes and are wider than them.
  const boxes = [...graph.nodes.map(n => ({ x: n.x - 36, y: n.y, w: NODE + 72, h: NODE + 48 })), ...(graph.notes || [])];
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}
export function fit(graph, width, height, pad = 32) {
  const box = bounds(graph);
  if (!box || !(width > 0) || !(height > 0)) return { x: pad, y: pad, z: 1 };
  // A small workflow is shown at its size, never blown up.
  const z = clampZoom(Math.min(1, Math.max(1, width - pad * 2) / box.w, Math.max(1, height - pad * 2) / box.h));
  return { x: (width - box.w * z) / 2 - box.x * z, y: (height - box.h * z) / 2 - box.y * z, z };
}
// What a workflow opens on: all of it when its names stay readable, else its start.
export function opening(graph, width, height, pad = 32, least = 0.4) {
  const all = fit(graph, width, height, pad), box = bounds(graph);
  if (all.z >= least || !box) return all;
  const first = graph.nodes.filter(n => n.group === "trigger").sort((a, b) => a.x - b.x || a.y - b.y)[0] || box, z = least;
  // Half a name sticks out on the left of a step.
  return { x: pad + 48 * z - Math.min(first.x, box.x + 48) * z, y: box.h * z <= height - pad * 2 ? (height - box.h * z) / 2 - box.y * z : Math.min(pad - box.y * z, height / 3 - first.y * z), z };
}
// Move the view as little as possible to show a node, for example one reached with the keyboard.
export function reveal(view, node, width, height, pad = 48) {
  const at = toScreen(view, node), size = NODE * view.z;
  const shift = (start, room) => room < size + pad * 2 ? room / 2 - start - size / 2
    : start < pad ? pad - start : start + size > room - pad ? room - pad - start - size : 0;
  const dx = shift(at.x, width), dy = shift(at.y, height);
  return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view;
}
export const onScreen = (view, box, width, height) => {
  const at = toScreen(view, box);
  return at.x < width && at.y < height && at.x + box.w * view.z > 0 && at.y + box.h * view.z > 0;
};
export const snap = value => Math.round(value / GRID) * GRID;

// ── What is under a point ──
// Ports keep the same reach on screen at any zoom, but never swallow the node.
const portReach = z => Math.min(12 / z, NODE / 4);
export function hit(graph, p, z = 1, known = ports(graph)) {
  const inside = n => p.x >= n.x && p.x <= n.x + NODE && p.y >= n.y && p.y <= n.y + NODE;
  for (const n of [...graph.nodes].reverse()) { // the last one is drawn on top
    const { outputs } = known.get(n.id);
    // At low zoom the circles overlap. Pick the closest port.
    let out = -1, reach = portReach(z);
    for (let i = 0; i < outputs.length; i++) {
      const at = outPoint(n, i, outputs.length), distance = Math.hypot(p.x - at.x, p.y - at.y);
      if (distance <= reach) { out = i; reach = distance; }
    }
    if (out >= 0) return { kind: "out", node: n.id, out };
    if (inside(n)) return { kind: "node", node: n.id };
  }
  const reach = 7 / z;
  for (const { edge, a, curve } of links(graph, known, z)) {
    const box = curveBox(a, curve);
    if (!main(edge) || p.x < box.x - reach || p.x > box.x + box.w + reach || p.y < box.y - reach || p.y > box.y + box.h + reach) continue;
    let last = a;
    for (let i = 1; i <= 24; i++) {
      const next = curvePoint(a, curve, i / 24);
      if (toSegment(p, last, next) <= reach) return { kind: "edge", edge };
      last = next;
    }
  }
  return null;
}
function toSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
// Where a link dropped here would go: anywhere on a node takes its nearest input.
export function inputAt(graph, p, from, z = 1, known = ports(graph)) {
  const margin = portReach(z);
  for (const n of [...graph.nodes].reverse()) {
    const { inputs } = known.get(n.id);
    if (!inputs || n.id === from || p.x < n.x - margin || p.x > n.x + NODE || p.y < n.y || p.y > n.y + NODE) continue;
    const gaps = Array.from({ length: inputs }, (_, i) => Math.abs(p.y - inPoint(n, i, inputs).y));
    return { to: n.id, in: gaps.indexOf(Math.min(...gaps)) };
  }
  return null;
}
// The node an arrow key goes to: the closest one in that direction, sideways distance counting double.
export function neighbour(graph, id, direction) {
  const [ux, uy] = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[direction];
  const from = nodeById(graph, id);
  if (!from) return graph.nodes.reduce((best, n) => !best || n.x < best.x || (n.x === best.x && n.y < best.y) ? n : best, null)?.id ?? null;
  let best = null, least = Infinity;
  for (const n of graph.nodes) {
    const dx = n.x - from.x, dy = n.y - from.y, ahead = dx * ux + dy * uy, aside = Math.abs(dx * uy) + Math.abs(dy * ux);
    if (n === from || ahead <= 0 || aside > ahead * 3) continue;
    if (ahead + aside * 2 < least) { least = ahead + aside * 2; best = n.id; }
  }
  return best;
}

// ── Edits. Each one is an operation of `director-workflow edit` ──
const patch = (graph, id, change) => ({ ...graph, nodes: graph.nodes.map(n => n.id === id ? { ...n, ...change(n) } : n) });
function applyOp(graph, op) {
  switch (op.op) {
    case "move": return patch(graph, op.node, () => ({ x: op.x, y: op.y }));
    case "rename": return patch(graph, op.node, () => ({ name: op.name }));
    case "disable": return patch(graph, op.node, () => ({ disabled: op.value }));
    case "set": return patch(graph, op.node, n => ({ fields: n.fields.map(f => f.path === op.path ? { ...f, value: op.value } : f) }));
    case "delete": return { ...graph, nodes: graph.nodes.filter(n => n.id !== op.node), edges: graph.edges.filter(e => e.from !== op.node && e.to !== op.node) };
    case "connect": {
      const edge = { from: op.from, out: op.out, to: op.to, in: op.in, label: ports(graph).get(op.from)?.outputs[op.out] || "" };
      return graph.edges.some(e => sameEdge(e, edge)) ? graph : { ...graph, edges: [...graph.edges, edge] };
    }
    case "disconnect": return { ...graph, edges: graph.edges.filter(e => !sameEdge(e, op)) };
  }
  throw new Error("unknown operation " + op.op);
}
export const applyOps = (graph, ops) => ops.reduce(applyOp, graph);

export function renameError(graph, id, name) {
  const wanted = name.trim();
  if (!wanted) return "Give this step a name.";
  // n8n finds steps by their name, in links and in expressions.
  if (graph.nodes.some(n => n.id !== id && n.name === wanted)) return `Another step is called “${wanted}”.`;
  return null;
}

// n8n takes one new name at a time and never the same name twice: a name is given once its step has left it.
function renames(base, wanted, gone) {
  const names = new Map(base.nodes.filter(n => !gone.has(n.id)).map(n => [n.id, n.name])), ops = [], left = [...wanted];
  const give = (node, name) => { ops.push({ op: "rename", node, name }); names.set(node, name); };
  while (left.length) {
    const used = new Set(names.values()), at = left.findIndex(w => !used.has(w.name)), [first] = left;
    if (at < 0 && left.some(w => names.get(w.node) === first.name)) { // two steps trade names: the first one steps aside
      let n = 1;
      while (used.has("Step " + n) || left.some(w => w.name === "Step " + n)) n++;
      give(first.node, "Step " + n);
    } else {
      const [w] = left.splice(Math.max(0, at), 1);
      give(w.node, w.name);
    }
  }
  return ops;
}

// The fewest operations from one graph to the other, whatever happened in between. plain: names in any order.
export function diff(base, next, plain = false) {
  const ops = [], now = new Map(next.nodes.map(n => [n.id, n])), before = new Map(base.edges.map(e => [edgeKey(e), e]));
  const after = new Set(next.edges.map(edgeKey)), gone = new Set(), named = [];
  for (const n of base.nodes) if (!now.has(n.id)) { gone.add(n.id); ops.push({ op: "delete", node: n.id }); }
  for (const e of base.edges) if (!after.has(edgeKey(e)) && !gone.has(e.from) && !gone.has(e.to)) ops.push(edgeOp("disconnect", e));
  for (const n of base.nodes) {
    const m = now.get(n.id);
    if (!m || m === n) continue;
    if (m.x !== n.x || m.y !== n.y) ops.push({ op: "move", node: n.id, x: m.x, y: m.y });
    if (m.name !== n.name) named.push({ op: "rename", node: n.id, name: m.name });
    if (Boolean(m.disabled) !== Boolean(n.disabled)) ops.push({ op: "disable", node: n.id, value: Boolean(m.disabled) });
    const old = new Map((n.fields || []).map(f => [f.path, f.value]));
    const set = (m.fields || []).filter(f => old.has(f.path) && old.get(f.path) !== f.value);
    // A choice goes last: with another one, such as days for hours, n8n no longer has the settings beside it.
    for (const last of [false, true]) for (const f of set) if ((f.kind === "select") === last) ops.push({ op: "set", node: n.id, path: f.path, value: f.value });
  }
  ops.push(...(plain ? named : renames(base, named, gone)));
  for (const e of next.edges) if (!before.has(edgeKey(e))) ops.push(edgeOp("connect", e));
  return ops;
}
const edgeOp = (op, e) => ({ op, from: e.from, out: e.out || 0, to: e.to, in: e.in || 0 });

// The workflow changed in n8n while it was edited here. Put the edits on top of the new one. `clash` names what both
// changed: the edit made here wins, and the person sees it before saving. `lost` names what has nowhere to go.
export function rebase(base, mine, theirs) {
  const clash = [], lost = [], kept = [];
  const all = diff(base, mine, true), moving = new Map(all.filter(op => op.op === "rename").map(op => [op.node, op]));
  // A name is free when its step gives it up here too, or goes.
  const dropped = new Set(all.filter(op => op.op === "delete").map(op => op.node));
  const taken = op => renameError({ nodes: theirs.nodes.filter(n => !moving.has(n.id) && !dropped.has(n.id)) }, op.node, op.name);
  for (let op; (op = [...moving.values()].find(taken));) moving.delete(op.node);
  const name = id => nodeById(mine, id)?.name ?? nodeById(base, id)?.name ?? nodeById(theirs, id)?.name ?? id;
  for (const op of all) {
    const ids = op.node ? [op.node] : [op.from, op.to];
    if (ids.some(id => !nodeById(theirs, id))) {
      if (op.op !== "delete" && op.op !== "disconnect") lost.push(op.node ? `${name(op.node)} (deleted in n8n)` : `the link from ${name(op.from)} to ${name(op.to)}`);
      continue;
    }
    const now = op.node && nodeById(theirs, op.node), old = op.node && nodeById(base, op.node);
    if (op.op === "rename" && !moving.has(op.node)) { lost.push(`the name “${op.name}”`); continue; }
    if (op.op === "set") {
      const field = now.fields?.find(f => f.path === op.path);
      if (!field) { lost.push(`${name(op.node)} · ${old.fields.find(f => f.path === op.path).label}`); continue; }
      if (field.value !== old.fields.find(f => f.path === op.path).value && field.value !== op.value) clash.push(`${name(op.node)} · ${field.label}`);
    }
    if (op.op === "rename" && now.name !== old.name && now.name !== op.name) clash.push(`${name(op.node)} · name`);
    if (op.op === "delete" && JSON.stringify([now.name, now.fields]) !== JSON.stringify([old.name, old.fields])) clash.push(`${name(op.node)} · deleted here`);
    kept.push(op);
  }
  const unique = list => [...new Set(list)];
  return { graph: applyOps(theirs, kept), clash: unique(clash), lost: unique(lost) };
}

// ── Undo and redo ──
const MAX_STEPS = 200;
export class History {
  constructor(graph) { this.reset(graph); }
  reset(graph) { this.base = this.graph = graph; this.past = []; this.future = []; this.key = null; }
  // key: edits with the same one, such as the letters typed in a field, are undone together.
  do(ops, key = null) {
    const next = applyOps(this.graph, ops);
    if (next === this.graph || !diff(this.graph, next).length) return false;
    if (!key || key !== this.key) this.past.push(this.graph);
    if (this.past.length > MAX_STEPS) this.past.shift();
    this.key = key;
    this.future = [];
    this.graph = next;
    return true;
  }
  // Stop adding to the last step: the pointer was released, or another field took the keyboard.
  seal() { this.key = null; }
  undo() { return this.step(this.past, this.future); }
  redo() { return this.step(this.future, this.past); }
  step(from, to) {
    if (!from.length) return false;
    to.push(this.graph);
    this.graph = from.pop();
    this.key = null;
    return true;
  }
  get ops() {
    // Drawing asks several times per change.
    if (this.seen?.base !== this.base || this.seen.graph !== this.graph) this.seen = { base: this.base, graph: this.graph, ops: diff(this.base, this.graph) };
    return this.seen.ops;
  }
  get dirty() { return this.ops.length > 0; }
  rebase(theirs) {
    const result = rebase(this.base, this.graph, theirs);
    // The steps before belong to the old graph. One undo drops every edit at once.
    this.reset(theirs);
    if (diff(theirs, result.graph).length) { this.past.push(theirs); this.graph = result.graph; }
    return result;
  }
}
