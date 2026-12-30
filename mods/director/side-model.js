// The left sidebar with groups: what goes where. Nothing here reads Herdr or the disk, so node can test it alone. side.js draws it.
export const OTHER = "other"; // the tab of what no group holds
const NAME_MAX = 40;

const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
// Without the / at the end. "" is no folder.
export const clean = path => typeof path !== "string" || !path ? "" : path.replace(/\/+$/, "") || "/";
const under = (folder, root) => Boolean(folder && root) && (folder === root || folder.startsWith(root === "/" ? "/" : root + "/"));
// The deepest of these folders that holds this one, or is it.
export function holder(roots, folder) {
  let found = null;
  for (const root of roots) if (under(folder, root) && (found === null || root.length > found.length)) found = root;
  return found;
}
export const lastName = folder => folder.split("/").pop() || folder;

// ── The file: data/director/side.json ──
const readable = group => object(group) && typeof group.id === "string" && group.id && group.id !== OTHER && typeof group.name === "string" && group.name.trim();
// data keeps all that the file says, also what this version does not know. groups: what can be drawn.
export function parseSide(words) {
  let data;
  try { data = JSON.parse(words ?? "{}"); } catch {}
  if (!object(data) || (data.groups !== undefined && !Array.isArray(data.groups))) throw new Error("Cannot read side.json.");
  const seen = new Set(), groups = [];
  for (const group of data.groups ?? []) {
    if (!readable(group) || seen.has(group.id)) continue;
    seen.add(group.id);
    groups.push({ id: group.id, name: group.name.trim(), color: /^#[\da-f]{6}$/i.test(group.color) ? group.color : "#6B7686",
      folders: [...new Set((Array.isArray(group.folders) ? group.folders : []).map(clean).filter(path => path.startsWith("/")))] });
  }
  return { data, groups };
}
// Why this name cannot be given, or "".
export function nameProblem(groups, id, name) {
  const word = name.trim().toLowerCase();
  if (!word) return "Give the group a name.";
  if (name.trim().length > NAME_MAX) return `Use ${NAME_MAX} characters or fewer.`;
  if (word === OTHER) return "“Other” is the tab for everything outside your groups. Choose another name.";
  return groups.some(group => group.id !== id && group.name.toLowerCase() === word) ? "Another group has this name." : "";
}
// The file with this group added or changed. A folder is in one group only: the last one it was given to.
export function withGroup(data, { id, name, color, folders }) {
  const mine = new Set(folders.map(clean)), next = { name: name.trim(), color, folders: [...mine] };
  const others = group => object(group) && group.id !== id && Array.isArray(group.folders) && group.folders.some(path => mine.has(clean(path)))
    ? { ...group, folders: group.folders.filter(path => !mine.has(clean(path))) } : group;
  const list = (data.groups ?? []).map(others), at = list.findIndex(group => object(group) && group.id === id);
  if (at < 0) list.push({ id, ...next }); else list[at] = { ...list[at], ...next };
  return { ...data, version: 1, groups: list };
}
export const withoutGroup = (data, id) => ({ ...data, version: 1, groups: (data.groups ?? []).filter(group => !object(group) || group.id !== id) });
// step: -1 or 1. Among the groups that are drawn.
export function movedGroup(data, id, step) {
  const list = [...data.groups ?? []], spots = list.flatMap((group, i) => readable(group) ? [i] : []), at = spots.findIndex(i => list[i].id === id), from = spots[at], to = spots[at + step];
  if (at < 0 || to === undefined) return data;
  [list[from], list[to]] = [list[to], list[from]];
  return { ...data, version: 1, groups: list };
}

// ── The folders on the disk ──
/* One command for all of them. After it: the folders of the groups, "--", then the folders of the open spaces.
 * It answers with pairs that end with a zero byte: gone, git (a repository), child (a repository in a folder of a group), here. */
export const SCAN = `groups=1
for d; do
  if [ "$groups" = 1 ] && [ "$d" = -- ]; then groups=; continue; fi
  if [ ! -d "$d" ]; then printf 'gone\\0%s\\0' "$d"; continue; fi
  printf 'here\\0%s\\0' "$d"
  [ -n "$groups" ] || continue
  if [ -e "$d/.git" ]; then printf 'git\\0%s\\0' "$d"; continue; fi
  for c in "\${d%/}"/*/; do if [ -e "$c.git" ]; then printf 'child\\0%s\\0' "$c"; fi; done
done
:`;
export function readScan(words) {
  const scan = { gone: new Set(), here: new Set(), git: new Set(), children: new Set() }, parts = words.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) (parts[i] === "child" ? scan.children : scan[parts[i]])?.add(clean(parts[i + 1]));
  return scan;
}
// A folder of a group is one project when it is a repository or holds none. Else each repository in it is one.
function projectsIn(folder, scan) {
  if (!scan.here.has(folder)) return [];
  const inside = scan.git.has(folder) ? [] : [...scan.children].filter(path => path !== folder && path.slice(0, path.lastIndexOf("/")) === (folder === "/" ? "" : folder));
  return inside.length ? inside : [folder];
}

// ── What the sidebar shows ──
const RANK = { blocked: 4, error: 4, done: 3, working: 2, idle: 1 };
export const urgency = status => RANK[status] ?? 0;
export const waits = status => urgency(status) === 4;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
const EMPTY = readScan("");

/* spaces and agents: as Herdr gives them. helpers: running agents without a pane, { address, status, name, parent, folder }: folder is the project
 * of a dev of Director, parent the terminal that started it. picked: { group, space }, the last tab clicked and the space on screen at that moment.
 * Another space on screen brings its own group back. */
export function arrange({ groups = [], spaces = [], agents = [], helpers = [], scan, picked } = {}) {
  const disk = scan ?? EMPTY, homes = new Map(groups.flatMap(group => group.folders.map(folder => [folder, group.id])));
  const groupOf = (folder, machine) => (!machine && homes.get(holder(homes.keys(), folder))) || OTHER; // the folders of a group are on this computer
  const known = [...new Set(groups.flatMap(group => group.folders).flatMap(folder => projectsIn(folder, disk)))];

  const open = spaces.map(space => {
    const folder = clean(space.folder), machine = space.machine ?? null;
    return { id: space.id, name: space.name, active: Boolean(space.active), status: space.status ?? null, branch: space.branch ?? null, machine, folder,
      group: groupOf(folder, machine), gone: !machine && disk.gone.has(folder), project: (!machine && holder(known, folder)) || folder };
  });
  const used = new Set(open.filter(space => !space.machine).map(space => space.project));
  const closed = known.filter(folder => !used.has(folder)).map(folder => ({ folder, name: lastName(folder), group: groupOf(folder) })).sort(byName);

  // Agents, under the project of their space. A helper goes where its dev works, else where its parent is.
  const places = new Map(open.map(space => [space.id, space])), projects = new Map(), at = new Map();
  const place = (folder, machine, group, name) => {
    const key = JSON.stringify([machine, folder || name]);
    if (!projects.has(key)) projects.set(key, { key, folder, machine, group, name: folder ? lastName(folder) : name, agents: [] });
    return projects.get(key);
  };
  const put = (project, agent) => { project.agents.push({ ...agent, group: project.group }); at.set(agent.address, project); };
  for (const agent of agents) {
    const space = places.get(agent.space);
    put(space ? place(space.project, space.machine, space.group, space.name) : place("", null, OTHER, agent.space_name || "Other"), agent);
  }
  let left = helpers;
  for (let size = -1; left.length && size !== left.length;) { // a helper can have a helper
    size = left.length;
    left = left.filter(helper => {
      const folder = clean(helper.folder), parent = at.get(helper.parent);
      const project = folder ? place(holder(known, folder) ?? folder, null, groupOf(folder), "") : parent;
      if (!project) return true;
      put(project, { ...helper, helper: true });
      return false;
    });
  }
  const order = new Map([...groups.map(group => group.id), OTHER].map((id, i) => [id, i]));
  const byProject = [...projects.values()].sort((a, b) => order.get(a.group) - order.get(b.group) || byName(a, b));
  for (const project of byProject) {
    // Helpers stay under the agents. In each part, who waits comes first, then who has finished. Equal ones stay in the order of Herdr.
    project.agents.sort((a, b) => Boolean(a.helper) - Boolean(b.helper) || urgency(b.status) - urgency(a.status));
  }

  const shownSpace = open.find(space => space.active), all = byProject.flatMap(project => project.agents);
  const tab = (id, name, color) => {
    const mine = all.filter(agent => agent.group === id);
    return { id, name, color, count: open.filter(space => space.group === id).length, agents: mine,
      waiting: mine.filter(agent => waits(agent.status)), finished: mine.filter(agent => agent.status === "done") };
  };
  const tabs = groups.map(group => tab(group.id, group.name, group.color)), other = tab(OTHER, "Other", null);
  if (tabs.length && (other.count || other.agents.length)) tabs.push(other);
  const wanted = picked && picked.space === (shownSpace?.id ?? null) ? picked.group : shownSpace?.group;
  const shown = tabs.length ? tabs.find(({ id }) => id === wanted) ?? tabs[0] : null, here = item => !shown || item.group === shown.id;
  return { tabs, shown, open: open.filter(here), closed: closed.filter(here), projects: byProject, agents: all,
    gone: groups.filter(group => !shown || group.id === shown.id).flatMap(group => group.folders).filter(folder => disk.gone.has(folder)) };
}

// The words for an agent: what the person called it, else its work, else its program.
export function agentName({ name, pane_name, tab_name, tab_named, title, program }) {
  const work = (title ?? "").replace(/^[^\p{L}\p{N}~/([]+/u, "").trim(), app = program?.name ?? "";
  const says = work && !/^(?:[~/]|[A-Za-z]:\\)/.test(work) && ![app, program?.key].some(word => word?.toLowerCase() === work.toLowerCase());
  return name || pane_name || (tab_named && tab_name !== app && tab_name) || (says && work) || app || "Agent";
}
