// node --test tests/side_model.test.mjs — the groups of the left sidebar: which folder goes where, what is closed, who waits.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OTHER, SCAN, agentName, arrange, clean, holder, movedGroup, nameProblem, parseSide, readScan, withGroup, withoutGroup } from "../mods/director/side-model.js";

const work = { id: "w", name: "Work", color: "#5B8DEF", folders: ["/code", "/code/lab/billing"] }, lab = { id: "l", name: "Lab", color: "#2FA084", folders: ["/code/lab"] };
const groups = [work, lab];
const scan = ({ git = [], children = [], gone = [], here = [...git, ...children] } = {}) => ({ git: new Set(git), children: new Set(children), gone: new Set(gone), here: new Set(here) });
const space = (id, folder, more) => ({ id, name: id, folder, machine: null, active: false, status: null, branch: null, ...more });
const agent = (address, space, status = "idle", more) => ({ address, space, status, pane: "p-" + address, ...more });
const names = list => list.map(item => item.name ?? item.address);

test("a folder goes to the group with the longest path that holds it, by whole names", () => {
  const roots = ["/code", "/code/lab", "/code/lab/billing"];
  assert.equal(holder(roots, "/code/lab/billing/src"), "/code/lab/billing");
  assert.equal(holder(roots, "/code/lab"), "/code/lab");
  assert.equal(holder(roots, "/code/laboratory"), "/code");
  assert.equal(holder(roots, "/codex"), null);
  assert.equal(holder(roots, ""), null);
  assert.equal(holder(["/"], "/any"), "/");
  assert.deepEqual([clean("/code//"), clean("/"), clean(""), clean(undefined)], ["/code", "/", "", ""]);
  const seen = arrange({ groups, spaces: [space("a", "/code/shop"), space("b", "/code/lab/x/"), space("c", "/code/lab/billing/api"), space("d", "/else"), space("e", "")] });
  assert.deepEqual(seen.tabs.map(({ name, count }) => [name, count]), [["Work", 2], ["Lab", 1], ["Other", 2]]);
});

test("without a group there is one plain list, without tabs", () => {
  const seen = arrange({ spaces: [space("a", "/x"), space("b", "/y", { machine: "vps" })], agents: [agent("t1", "a")] });
  assert.deepEqual([seen.tabs, seen.shown, names(seen.open), names(seen.projects)], [[], null, ["a", "b"], ["x"]]);
  assert.deepEqual(arrange().open, []);
});

test("Other is there only when something is in it, and a space on another machine is always in it", () => {
  assert.deepEqual(names(arrange({ groups, spaces: [space("a", "/code/shop")] }).tabs), ["Work", "Lab"]);
  assert.equal(arrange({ groups, spaces: [space("a", "/code/shop", { machine: "vps" })] }).tabs.at(-1).id, OTHER);
});

test("the tab follows the space on screen, until the person picks another one", () => {
  const spaces = [space("a", "/code/shop"), space("b", "/code/lab/x", { active: true })];
  const shown = picked => arrange({ groups, spaces, picked }).shown.id;
  assert.equal(shown(), "l");
  assert.equal(shown({ group: "w", space: "b" }), "w");
  assert.equal(shown({ group: "w", space: "a" }), "l", "another space came on screen since");
  assert.equal(shown({ group: "deleted", space: "b" }), "w", "a group that is gone: the first one");
  assert.equal(arrange({ groups, spaces: [], picked: { group: "l", space: null } }).shown.id, "l");
});

test("closed projects: the repositories in a folder, or the folder itself, without those that are open", () => {
  const disk = scan({ here: ["/code", "/code/lab", "/code/lab/billing"], children: ["/code/shop", "/code/api 10", "/code/api 2", "/code/lab"], git: ["/code/lab/billing"] });
  const spaces = [space("a", "/code/shop/packages/web", { active: true })];
  assert.deepEqual(names(arrange({ groups, spaces, scan: disk }).closed), ["api 2", "api 10", "billing"], "a space inside a project opens it");
  assert.deepEqual(names(arrange({ groups, spaces, scan: disk, picked: { group: "l", space: "a" } }).closed), ["lab"], "a folder without a repository is one project");
  assert.deepEqual(arrange({ groups, spaces }).closed, [], "nothing before the disk was read");
  const remote = [space("a", "/code/lab/billing", { machine: "vps" })];
  assert.ok(names(arrange({ groups, spaces: remote, scan: disk, picked: { group: "w", space: null } }).closed).includes("billing"), "the same path on another machine is another project");
});

test("a folder that is gone is said, for a space and for a group", () => {
  const seen = arrange({ groups, spaces: [space("a", "/code/old", { active: true }), space("b", "/code/old", { machine: "vps" })], scan: scan({ here: ["/code"], gone: ["/code/old", "/code/lab/billing", "/code/lab"] }) });
  assert.deepEqual([seen.open[0].gone, seen.gone], [true, ["/code/lab/billing"]]);
  assert.equal(arrange({ spaces: [space("b", "/code/old", { machine: "vps" })], scan: scan({ gone: ["/code/old"] }) }).open[0].gone, false);
});

test("agents of all groups by project, the most urgent first, and who waits in each tab", () => {
  const seen = arrange({ groups, scan: scan({ here: ["/code"], children: ["/code/shop"] }), spaces: [space("web", "/code/shop/web", { active: true }), space("api", "/code/shop/api"), space("x", "/code/lab/x"), space("home", "/home")],
    agents: [agent("t1", "web"), agent("t2", "api", "done"), agent("t3", "x", "blocked"), agent("t4", "home", "working"), agent("t5", "web", "working"), agent("t6", "gone", "idle", { space_name: "Old" })],
    helpers: [{ address: "h2", parent: "h1", status: "idle" }, { address: "h1", parent: "t3", status: "error" }, { address: "d1", folder: "/code/shop", status: "blocked" }, { address: "lost", parent: "nobody", status: "blocked" }] });
  assert.deepEqual(seen.projects.map(({ name, group, status, agents }) => [name, group, status, agents.map(({ address }) => address).join(" ")]), [
    ["shop", "w", "blocked", "d1 t2 t5 t1"], ["x", "l", "blocked", "t3 h1 h2"], ["home", OTHER, "working", "t4"], ["Old", OTHER, "idle", "t6"]]);
  assert.deepEqual(seen.tabs.map(({ name, waiting, finished }) => [name, waiting.length, finished.length]), [["Work", 1, 1], ["Lab", 2, 0], ["Other", 0, 0]]);
  assert.deepEqual(seen.agents.length, 9, "one whose parent is gone is not drawn");
});

test("the same folder on two machines is two projects", () => {
  const seen = arrange({ spaces: [space("a", "/srv/shop"), space("b", "/srv/shop", { machine: "vps" })], agents: [agent("t1", "a"), agent("vps/t1", "b")] });
  assert.deepEqual(seen.projects.map(({ name, machine }) => [name, machine]), [["shop", null], ["shop", "vps"]]);
});

test("the file: what is not known is kept, and what cannot be read is refused", () => {
  assert.deepEqual(parseSide(null), { data: {}, groups: [] });
  for (const bad of ["{", "[]", "null", '{"groups": {}}']) assert.throws(() => parseSide(bad), /Cannot read/);
  const file = { later: 1, groups: [{ id: "w", name: " Work ", color: "red", folders: ["/code/", "/code", "code", 4], icon: "star" }, { id: "w", name: "Twice" }, { name: "No id" }, 7] };
  const { data, groups: [only, ...rest] } = parseSide(JSON.stringify(file));
  assert.deepEqual([only, rest], [{ id: "w", name: "Work", color: "#6B7686", folders: ["/code"] }, []]);
  const next = withGroup(data, { id: "w", name: " Job ", color: "#123456", folders: ["/a/"] });
  assert.deepEqual(next, { later: 1, version: 1, groups: [{ id: "w", name: "Job", color: "#123456", folders: ["/a"], icon: "star" }, ...file.groups.slice(1)] });
});

test("a folder is in one group: giving it to another takes it out of the first", () => {
  const data = { groups: [{ ...work }, { ...lab }] }, next = withGroup(data, { ...lab, folders: ["/code/lab", "/code/lab/billing/"] });
  assert.deepEqual(next.groups.map(({ folders }) => folders), [["/code"], ["/code/lab", "/code/lab/billing"]]);
  assert.deepEqual(data.groups[0].folders, work.folders, "the first object is not changed");
  assert.deepEqual(names(withoutGroup(next, "w").groups), ["Lab"]);
  assert.deepEqual(names(movedGroup({ groups: [work, 7, lab] }, "l", -1).groups), ["Lab", 7, "Work"].map(item => item === 7 ? undefined : item));
  assert.deepEqual(movedGroup(data, "w", -1), data);
});

test("a name that cannot be used says why", () => {
  assert.equal(nameProblem(groups, "w", "Work"), "");
  assert.match(nameProblem(groups, "l", " work "), /Another group/);
  assert.match(nameProblem(groups, null, " "), /name/);
  assert.match(nameProblem(groups, null, "other"), /Other/);
  assert.match(nameProblem(groups, null, "x".repeat(41)), /40/);
});

test("the words for an agent", () => {
  const program = { key: "claude", name: "Claude Code" };
  assert.equal(agentName({ title: "✳ Fix the login", program, tab_name: "2" }), "Fix the login");
  assert.equal(agentName({ title: "~/code/shop", program }), "Claude Code");
  assert.equal(agentName({ title: "claude", program }), "Claude Code");
  assert.equal(agentName({ title: "✳ Fix", program, tab_name: "Login", tab_named: true }), "Login");
  assert.equal(agentName({ title: "Fix", pane_name: "Lead", program }), "Lead");
  assert.equal(agentName({}), "Agent");
});

test("one command reads the disk, whatever the names of the folders", t => {
  const root = mkdtempSync(join(tmpdir(), "director-side-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const path of ["code/shop/.git", "code/new\nline's/.git", "code/notes", "code/.hidden/.git", "one/.git", "one/inside/.git", "empty"]) mkdirSync(join(root, path), { recursive: true });
  const read = (...args) => readScan(execFileSync("sh", ["-c", SCAN, "sh", ...args], { encoding: "utf8" })), at = path => join(root, path);
  const disk = read(at("code"), at("one"), at("empty"), at("lost"), "--", at("code/notes"), at("left"));
  assert.deepEqual([...disk.children].sort(), [at("code/new\nline's"), at("code/shop")]);
  assert.deepEqual([[...disk.git], [...disk.gone]], [[at("one")], [at("lost"), at("left")]]);
  assert.ok(disk.here.has(at("code/notes")));
  assert.deepEqual([...read("--").here], []);
  const seen = arrange({ groups: [{ ...work, folders: [at("code"), at("one"), at("empty"), at("lost")] }], scan: disk });
  assert.deepEqual(names(seen.closed), ["empty", "new\nline's", "one", "shop"]);
});
