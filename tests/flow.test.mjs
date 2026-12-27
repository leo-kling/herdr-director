// The graph behind the Workflows page: places, links, edits, history and conflicts. No host needed.
import test from "node:test";
import assert from "node:assert/strict";
import * as flow from "../mods/director/flow.js";

const node = (id, x, y, extra = {}) => ({ id, name: id, x, y, group: "app", inputs: 1, outputs: [""], disabled: false,
  fields: [{ path: "url", label: "URL", kind: "text", value: "https://acme.test" }], ...extra });
const edge = (from, to, out = 0, extra = {}) => ({ from, out, to, in: 0, label: "", ...extra });
const shop = () => ({ id: "w1", name: "Nightly", revision: "r1", notes: [],
  nodes: [node("start", 0, 0, { group: "trigger", inputs: 0 }), node("check", 224, 0, { outputs: ["true", "false"] }),
    node("mail", 448, -96), node("ticket", 448, 96)],
  edges: [edge("start", "check"), edge("check", "mail", 0, { label: "true" }), edge("check", "ticket", 1, { label: "false" })] });

test("zooming keeps the point under the pointer, within limits", () => {
  const view = { x: 40, y: 25, z: 0.8 }, at = { x: 300, y: 210 };
  const world = flow.toWorld(view, at);
  for (const factor of [1.25, 0.5, 100, 0.001]) {
    const next = flow.zoomAt(view, factor, at), back = flow.toScreen(next, world);
    assert.ok(Math.abs(back.x - at.x) < 1e-9 && Math.abs(back.y - at.y) < 1e-9);
    assert.ok(next.z >= flow.ZOOM_MIN && next.z <= flow.ZOOM_MAX);
  }
});

test("fit shows the whole workflow and never enlarges a small one", () => {
  const graph = shop(), box = flow.bounds(graph);
  for (const [w, h] of [[1200, 700], [320, 240], [90, 60]]) {
    const view = flow.fit(graph, w, h), start = flow.toScreen(view, box);
    assert.ok(view.z <= 1);
    if (view.z > flow.ZOOM_MIN) assert.ok(start.x >= 0 && start.y >= 0 && start.x + box.w * view.z <= w && start.y + box.h * view.z <= h);
  }
  assert.equal(flow.fit({ nodes: [node("one", 5000, 5000)], edges: [] }, 1200, 700).z, 1);
  assert.deepEqual(flow.fit({ nodes: [], edges: [], notes: [] }, 1200, 700), { x: 32, y: 32, z: 1 });
  assert.equal(flow.fit(graph, 0, 0).z, 1); // before the first layout
  assert.deepEqual(flow.opening(graph, 1200, 700, 32), flow.fit(graph, 1200, 700, 32));
  const long = { nodes: Array.from({ length: 20 }, (_, i) => ({ ...node("s" + i, i * 224, 0), group: i ? "app" : "trigger" })), edges: [] };
  const view = flow.opening(long, 420, 600), start = flow.toScreen(view, long.nodes[0]);
  assert.equal(view.z, 0.4); // names stay readable
  assert.ok(start.x >= 32 && start.x < 100 && start.y > 0 && start.y < 600);
});

test("reveal moves the view only when the node is outside", () => {
  const view = { x: 0, y: 0, z: 1 };
  assert.equal(flow.reveal(view, { x: 200, y: 200 }, 800, 600), view);
  assert.deepEqual(flow.reveal(view, { x: 900, y: 200 }, 800, 600), { x: 800 - 48 - 900 - 96, y: 0, z: 1 });
  assert.equal(flow.reveal(view, { x: -300, y: 200 }, 800, 600).x, 348);
});

test("links start and end on their ports, and one that goes back passes below", () => {
  const graph = shop(), [first, yes, no] = flow.links(graph);
  assert.deepEqual([first.a, first.b], [{ x: 96, y: 48 }, { x: 224, y: 48 }]);
  assert.deepEqual([yes.a.y, no.a.y], [32, 64]);
  assert.deepEqual(flow.curvePoint(no.a, no.curve, 0), no.a);
  assert.deepEqual(flow.curvePoint(no.a, no.curve, 1), no.b);
  const back = flow.links({ ...graph, edges: [edge("ticket", "check")] })[0];
  assert.equal(back.curve.length, 2);
  assert.ok(flow.curvePoint(back.a, back.curve, 0.5).y > 96 + 96);
  // Edges to a node that is not there are left out, not drawn from nowhere.
  assert.equal(flow.links({ ...graph, edges: [edge("ghost", "check")] }).length, 0);
});

test("a line starts after the name of its output, whichever way it goes and at any zoom", () => {
  for (const [mail, ticket] of [[-96, 96], [96, -96], [-600, -300], [0, 0]]) for (const z of [0.5, 0.85, 1, 2]) {
    const graph = shop();
    Object.assign(graph.nodes[2], { y: mail });
    Object.assign(graph.nodes[3], { y: ticket, x: ticket === 0 ? -200 : 448 }); // one that goes back too
    const named = flow.names(graph, z), lines = flow.links(graph, flow.ports(graph), z);
    assert.deepEqual([...named.values()].map(n => n.text), ["true", "false"]);
    for (const name of named.values()) {
      const right = name.x * z + flow.NAME.gap + name.width, { a, curve } = lines.find(l => l.edge.from === "check" && l.edge.out === name.out);
      assert.ok(name.width >= 20);
      for (const at of [0, 0.01, 0.05, 0.2]) {
        const p = flow.curvePoint(a, curve, at);
        assert.ok(p.x * z >= right || Math.abs(p.y - name.y) * z > flow.NAME.high / 2, `${name.text} at zoom ${z}`);
      }
    }
  }
  assert.equal(flow.names(shop(), 0.3).size, 0);
  const tight = shop();
  tight.nodes[2].x = 224 + flow.NODE + 20; // no room for the name: the line keeps its own
  assert.equal(flow.names(tight, 1).size, 0);
  assert.equal(flow.links(tight)[1].a.x, 224 + flow.NODE);
});

test("ports follow the links when n8n does not say how many there are", () => {
  const graph = shop();
  for (const n of graph.nodes) { delete n.inputs; delete n.outputs; }
  const known = flow.ports(graph);
  assert.deepEqual([known.get("start").inputs, known.get("mail").inputs], [0, 1]);
  assert.equal(known.get("check").outputs.length, 2);
});

test("the pointer finds outputs, nodes and links at any zoom", () => {
  const graph = shop();
  for (const z of [0.25, 1, 2]) {
    assert.deepEqual(flow.hit(graph, { x: 224 + 96 + 2, y: 32 }, z), { kind: "out", node: "check", out: 0 });
    assert.deepEqual(flow.hit(graph, { x: 260, y: 48 }, z), { kind: "node", node: "check" });
    assert.equal(flow.hit(graph, { x: 160, y: 48 }, z).kind, "edge");
    assert.equal(flow.hit(graph, { x: 160, y: 400 }, z), null);
  }
  // A model attached to an agent is n8n's business: it cannot be picked up here.
  const attached = { ...graph, edges: [edge("mail", "check", 0, { type: "ai_tool" })] };
  const [link] = flow.links(attached), middle = flow.curvePoint(link.a, link.curve, 0.5);
  assert.notEqual(flow.hit(attached, middle, 1)?.kind, "edge");
});

test("a link can be dropped anywhere on a node that has an input", () => {
  const graph = shop();
  graph.nodes[2].inputs = 2;
  assert.deepEqual(flow.inputAt(graph, { x: 500, y: -90 }, "check"), { to: "mail", in: 0 });
  assert.deepEqual(flow.inputAt(graph, { x: 500, y: -10 }, "check"), { to: "mail", in: 1 });
  assert.equal(flow.inputAt(graph, { x: 40, y: 40 }, "check"), null); // a trigger
  assert.equal(flow.inputAt(graph, { x: 260, y: 48 }, "check"), null); // itself
});

test("arrow keys reach every node", () => {
  const graph = shop();
  assert.equal(flow.neighbour(graph, null, "right"), "start");
  assert.equal(flow.neighbour(graph, "start", "right"), "check");
  assert.equal(flow.neighbour(graph, "check", "up"), "mail");
  assert.equal(flow.neighbour(graph, "mail", "down"), "ticket");
  assert.equal(flow.neighbour(graph, "ticket", "left"), "check");
  assert.equal(flow.neighbour(graph, "start", "left"), null);
});

test("undo and redo walk the edits, and typing in a field is one step", () => {
  const history = new flow.History(shop());
  const type = value => history.do([{ op: "set", node: "mail", path: "url", value }], "set mail url");
  type("a"); type("ab"); type("abc");
  history.seal();
  type("abcd");
  history.do([{ op: "move", node: "mail", x: 480, y: 0 }]);
  assert.equal(history.past.length, 3);
  history.undo(); history.undo();
  assert.equal(flow.nodeById(history.graph, "mail").fields[0].value, "abc");
  history.redo();
  assert.equal(flow.nodeById(history.graph, "mail").fields[0].value, "abcd");
  history.do([{ op: "disable", node: "mail", value: true }]);
  assert.equal(history.redo(), false); // a new edit ends the redo line
  while (history.undo());
  assert.equal(history.dirty, false);
  assert.deepEqual(history.ops, []);
});

test("an edit that changes nothing is not a step", () => {
  const history = new flow.History(shop());
  assert.equal(history.do([{ op: "move", node: "mail", x: 448, y: -96 }]), false);
  assert.equal(history.do([edgeAs("connect", "start", "check")]), false);
  assert.equal(history.past.length, 0);
});
const edgeAs = (op, from, to, out = 0) => ({ op, from, out, to, in: 0 });

test("save sends the fewest operations, whatever happened before", () => {
  const history = new flow.History(shop());
  for (const x of [460, 470, 480]) history.do([{ op: "move", node: "mail", x, y: -96 }]);
  history.do([{ op: "rename", node: "ticket", name: "Open a ticket" }]);
  history.do([edgeAs("disconnect", "check", "ticket", 1)]);
  history.do([edgeAs("connect", "mail", "ticket")]);
  history.do([{ op: "disable", node: "check", value: true }]);
  history.do([{ op: "disable", node: "check", value: false }]);
  assert.deepEqual(history.ops, [edgeAs("disconnect", "check", "ticket", 1), { op: "move", node: "mail", x: 480, y: -96 },
    { op: "rename", node: "ticket", name: "Open a ticket" }, edgeAs("connect", "mail", "ticket")]);
  assert.deepEqual(flow.diff(history.graph, flow.applyOps(history.base, history.ops)), []);
  // Deleting a step takes its links with it: they are not sent.
  history.do([{ op: "delete", node: "ticket" }]);
  assert.deepEqual(history.ops, [{ op: "delete", node: "ticket" }, { op: "move", node: "mail", x: 480, y: -96 }]);
});

test("names that move from one step to another are sent in an order n8n takes", () => {
  // As director-workflow does: one operation after the other, and never the same name twice.
  const send = (base, ops) => ops.reduce((graph, op) => {
    if (op.op === "rename") assert.equal(flow.renameError(graph, op.node, op.name), null);
    return flow.applyOps(graph, [op]);
  }, base);
  const names = graph => Object.fromEntries(graph.nodes.map(n => [n.id, n.name]));
  const rename = (node, name) => ({ op: "rename", node, name });
  for (const order of [["mail", "check", "ticket"], ["ticket", "check", "mail"], ["check", "ticket", "mail"]]) {
    const history = new flow.History(shop()), was = names(history.graph), [a, b, c] = order;
    history.do([rename(a, "Free"), rename(b, was[a]), rename(c, was[b])]); // a chain
    assert.deepEqual(names(send(history.base, history.ops)), names(history.graph));
    assert.equal(history.ops.length, 3);
    history.do([rename(a, was[c])]); // a circle
    assert.deepEqual(names(send(history.base, history.ops)), names(history.graph));
  }
});

test("the setting that decides on others is sent after them", () => {
  const field = (path, kind, value) => ({ path, label: path, kind, value });
  const graph = { nodes: [node("start", 0, 0, { fields: [field("rule.field", "select", "days"), field("rule.hour", "number", 2)] })], edges: [], notes: [] };
  const history = new flow.History(graph);
  history.do([{ op: "set", node: "start", path: "rule.field", value: "hours" }]);
  history.do([{ op: "set", node: "start", path: "rule.hour", value: 5 }]);
  assert.deepEqual(history.ops.map(op => op.path), ["rule.hour", "rule.field"]);
});

test("a name is needed and is unique", () => {
  assert.match(flow.renameError(shop(), "mail", "  "), /name/);
  assert.match(flow.renameError(shop(), "mail", "ticket"), /Another step/);
  assert.equal(flow.renameError(shop(), "mail", "mail"), null);
});

test("edits survive a change made in n8n, and the page can say what met", () => {
  const history = new flow.History(shop()), theirs = shop();
  theirs.revision = "r2";
  theirs.nodes = theirs.nodes.filter(n => n.id !== "ticket");
  theirs.edges.pop();
  flow.nodeById(theirs, "mail").fields[0].value = "https://theirs.test";
  history.do([{ op: "set", node: "mail", path: "url", value: "https://mine.test" }]);
  history.do([{ op: "rename", node: "ticket", name: "Open a ticket" }]);
  history.do([{ op: "move", node: "start", x: -32, y: 0 }]);
  const { clash, lost } = history.rebase(theirs);
  assert.deepEqual(clash, ["mail · URL"]);
  assert.deepEqual(lost, ["Open a ticket (deleted in n8n)"]);
  assert.equal(history.base.revision, "r2");
  assert.equal(history.graph.revision, "r2");
  assert.deepEqual(history.ops, [{ op: "move", node: "start", x: -32, y: 0 }, { op: "set", node: "mail", path: "url", value: "https://mine.test" }]);
  history.undo();
  assert.equal(history.dirty, false);
  assert.equal(flow.nodeById(history.graph, "mail").fields[0].value, "https://theirs.test");
});

test("two steps that traded names keep them over a change made in n8n", () => {
  const history = new flow.History(shop()), [mail, check] = ["mail", "check"].map(id => flow.nodeById(history.graph, id).name);
  history.do([{ op: "rename", node: "mail", name: check }, { op: "rename", node: "check", name: mail }]);
  const theirs = flow.applyOps(shop(), [{ op: "move", node: "ticket", x: 0, y: 0 }]);
  assert.deepEqual(history.rebase(theirs).lost, []);
  assert.deepEqual(["mail", "check"].map(id => flow.nodeById(history.graph, id).name), [check, mail]);
  // The name was taken there meanwhile: nothing is left half renamed.
  const again = new flow.History(shop());
  again.do([{ op: "rename", node: "mail", name: check }, { op: "rename", node: "check", name: "Look" }]);
  const { graph, lost } = again.rebase(flow.applyOps(shop(), [{ op: "rename", node: "ticket", name: "Look" }]));
  assert.deepEqual(lost, ["the name “Look”", `the name “${check}”`]);
  assert.deepEqual(["mail", "check"].map(id => flow.nodeById(graph, id).name), [mail, check]);
});

test("the same edit made on both sides is not a conflict", () => {
  const history = new flow.History(shop()), theirs = shop();
  flow.nodeById(theirs, "mail").fields[0].value = "https://same.test";
  history.do([{ op: "set", node: "mail", path: "url", value: "https://same.test" }]);
  assert.deepEqual(history.rebase(theirs), { graph: theirs, clash: [], lost: [] });
  assert.equal(history.dirty, false);
});

test("a graph of 60 steps is searched and compared well within a frame", () => {
  const nodes = Array.from({ length: 60 }, (_, i) => node("n" + i, i % 10 * 224, Math.floor(i / 10) * 208));
  const graph = { nodes, edges: nodes.slice(1).map((n, i) => edge("n" + i, n.id)), notes: [] };
  const history = new flow.History(graph), start = process.cpuUsage(); // not the clock: a busy computer must not fail it
  for (let i = 0; i < 200; i++) {
    history.do([{ op: "move", node: "n30", x: i * 3, y: i }], "drag");
    flow.links(history.graph);
    flow.hit(history.graph, { x: i * 7, y: i * 5 }, 0.6);
    void history.ops;
  }
  const { user, system } = process.cpuUsage(start);
  assert.ok((user + system) / 1000 / 200 < 4);
});

for (const zoom of [0.3, 0.4, 0.6]) test(`the nearest output wins at ${zoom * 100}% zoom`, () => {
  const n = node("A", 0, 0, { outputs: ["a", "b", "c", "d"] });
  for (const i of n.outputs.keys()) {
    assert.equal(flow.hit({ nodes: [n], edges: [] }, flow.outPoint(n, i, 4), zoom).out, i);
  }
});

test("reloading keeps a rename that uses the name of a deleted step", () => {
  const base = shop();
  const mine = flow.applyOps(base, [{ op: "delete", node: "mail" }, { op: "rename", node: "ticket", name: "mail" }]);
  const theirs = flow.applyOps(base, [{ op: "move", node: "start", x: 16, y: 0 }]);
  const result = flow.rebase(base, mine, theirs);
  assert.deepEqual(result.lost, []);
  assert.equal(result.graph.nodes.find(n => n.id === "ticket").name, "mail");
});
