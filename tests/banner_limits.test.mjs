// Render the real headers of the lead and of the team, and the row of a dev, against a small GPUI tree recorder.
import test from "node:test";
import { directorHost, moduleSource } from "./director-host.js";
import { palette, size } from "../mods/director/director.js";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as terms from "../mods/director/terms.js";
import { strict } from "./helpers/strict.mjs";

const source = moduleSource("main");
const theme = palette("dark");
const five = { label: "5h", percent: 13.2, resets_at: 1893456000 };
const week = { label: "week", percent: 54, resets_at: 1893459600 };
const lead = { engine: "claude", limits: [five, week], model: "Opus", effort: "high", mode: "yolo",
  cost_usd: 2, skill: "director", context: { percent: 42 }, account: { label: "long-account@example.org" } };
const dev = { ...lead, engine: "codex", limits: [week], model: "GPT", tokens: { total: 1234 } };

function element(path) {
  const node = { path, kids: [], attrs: {} };
  const el = strict(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "child" || key === "content") node.kids.push(args[0]);
      else if (key === "children") node.kids.push(...args[0]);
      else node.attrs[key] = args[0] ?? true;
      return el;
    };
  } });
  return el;
}

function tree(el) {
  return [el, ...el.kids.filter(child => typeof child !== "string").flatMap(tree)];
}

function render(slot, width, { theme: t = theme, zoom = 1, opened = false, focused, status = lead, program, multi = false, session = dev, state = "working", progress, tickets,
  created_ms, engines = ["codex"], agents = null, profiles = { codex: { profile: dev, account: "default" } }, devRole = {}, devLabels = {} } = {}) {
  const TicketsPart = { devNumber: (n) => /^[1-9]\d*$/.test(String(n ?? "")) ? Number(n) : null, liveDevs: () => new Map(), matchDev: () => ({ address: "t2" }) };
  const Popup = { new: (_, trigger) => element().child(trigger) };
  const h = { ...directorHost(element, undefined, undefined, { ui: { Popup } }), ...terms, View: class {}, TicketsPart, div: element, h_flex: element, v_flex: element, svg: element, image: element,
    props: () => ({ slot, space: "s", folder: "/repo" }), spaces: () => [{ id: "s" }], panes: () => [{ pane: "p1", terminal: "t1", program }],
    settings: () => ({ zoom }),
    terminals: () => [{ address: "t2", state: "live", cwd: "/repo", name: "dr-task", status: state, created_ms,
      labels: { "director.role": "dev", "director.slug": "task", "director.task": "A long task title ".repeat(10), ...devLabels } }] };
  const { Director, live, setPrograms } = vm.runInNewContext(source + "\n({ Director, live, setPrograms: (m) => { programs = m; } })", h);
  if (agents) setPrograms(new Map(agents.map(a => [a.key, a])));
  live.set("s", { batch: { lead: "t1", status: { t1: status, t2: session }, profiles }, review: { cards: { progress: { task: progress }, tasks: tickets } } });
  const view = Object.assign(new Director(), { ready: true, spaceId: "s", shownDev: () => opened ? "t2" : null,
    roles: () => ({ lead, dev: { engine: "codex", account: "default", mode: "yolo", multi_account: { enabled: multi }, engines,
      agents: { claude: { account: "/claude-b", mode: "safe" }, codex: { account: "default", mode: "yolo" } }, ...devRole } }) });
  h.initControls(view, { focus_handle: () => ({ focus() {}, release() {}, is_focused: () => false }) }, [], true);
  const header = tree(view.renderHead(t)).find(el => el.attrs.id === "director-head-" + slot);
  header.attrs.on_size_change({ width: width * zoom, height: 36 * zoom }, { notify() {} });
  if (focused) view.directorFocus.set(focused, { is_focused: () => true });
  const nodes = tree(view.renderHead(t));
  return Object.assign(id => tree(nodes.find(el => el.attrs.id === id)), { view });
}

const labels = nodes => nodes.flatMap(el => el.kids.filter(child => typeof child === "string").map(String));
const tips = nodes => nodes.map(el => el.attrs.tooltip).filter(Boolean);
const leadHead = (width, options) => render("lead", width, options)("director-head-lead");
const devRow = (width, options) => render("feed", width, options)("director-dev-t2");

test("the headers are one line of 36, a dev is a row of 52, and nothing depends on the width", () => {
  for (const width of [280, 960]) {
    for (const slot of ["lead", "feed"]) {
      const [header] = render(slot, width)("director-head-" + slot);
      assert.equal(header.attrs.h, size.paneHeader);
      assert.equal(header.attrs.border_color, theme.divider);
    }
    for (const opened of [false, true]) assert.equal(devRow(width, { opened })[0].attrs.h, size.devRow);
  }
});

test("lost arguments of the launch command show an icon with the fix", () => {
  const header = leadHead(380, { status: { ...lead, dropped_args: "mise run lead" } });
  assert.ok(tips(header).includes('mise run lead drops arguments. Forward "$@".'));
  assert.ok(tips(devRow(320, { session: { ...dev, dropped_args: "launch" } })).includes('launch drops arguments. Forward "$@".'));
});

test("the context tooltip names the limit behind the percentage when it is not the window", () => {
  const tip = (context, engine = "claude") => tips(leadHead(900, { status: { ...lead, engine, context } })).find(text => /^Context:/.test(text));
  assert.equal(tip({ used: 227430, window: 1000000, percent: 57, limit: 400000 }),
    "Context: 227k / 1M tokens\n57% of about 400k, the limit behind Claude Code's own percentage");
  assert.match(tip({ used: 313395, window: 1000000, percent: 78, limit: 400000 }), /of about 400k/);
  assert.equal(tip({ used: 24000, window: 200000, percent: 13, limit: 180000 }),
    "Context: 24k / 200k tokens\n13% of about 180k, the limit behind Claude Code's own percentage");
  // Without a limit from director-status, and for other engines, keep the short text. The two figures alone name a wrong one.
  for (const context of [{ used: 10000, window: 1000000, percent: 3 }, { used: 227430, window: 1000000, percent: 57 },
    { used: 92000, window: 1000000, percent: 9.2 }, { used: 4000, window: 1000000, percent: 1 },
    { used: 144000, window: 200000, percent: 72.4 }, { used: 0, window: 200000, percent: 0 }, { used: 50000, window: 200000 }])
    assert.match(tip(context), /^Context: \S+ \/ \S+ tokens$/);
  assert.match(tip({ used: 100000, window: 400000, percent: 40, limit: 250000 }, "codex"), /tokens$/);
});

test("a header and a row draw without any figure of the session", () => {
  for (const context of [null, undefined, {}]) {
    assert.ok(!labels(leadHead(900, { status: { ...lead, context, limits: null } })).some(text => text.endsWith("%")));
    assert.ok(!labels(devRow(400, { session: { ...dev, context, limits: null } })).some(text => text.startsWith("context")));
  }
  assert.ok(labels(leadHead(900, { status: null })).includes("Claude Code · Opus · high"), "the settings it starts with");
});

test("the lead's state and model leave a narrow header whole words first, never the switch", () => {
  const header = width => labels(leadHead(width, { state: "idle" }));
  for (const width of [280, 337, 620, 1000]) for (const label of ["Brief", "Terminal"]) assert.ok(header(width).includes(label), `${width} ${label}`);
  assert.ok(header(337).includes("Idle") || header(337).includes("Working") || header(337).includes("Unknown"));
  assert.ok(!header(337).some(text => text.includes("Opus")));
  assert.ok(header(620).some(text => text === "Claude Code · Opus · high"), header(620).join("|"));
  for (const zoom of [0.56, 1, 1.5]) assert.ok(labels(leadHead(620, { zoom })).includes("Claude Code · Opus · high"), "logical pixels at zoom " + zoom);
  // What the header has no room for stays on hover.
  const tip = tips(leadHead(280)).join("\n");
  for (const words of [lead.account.label, "Model: Opus · Session status", "Effort: high · Session status", "Session cost: $2.00", "Skill: director", "13.2% used"])
    assert.ok(tip.includes(words), words);
});

test("a lead whose pane only has its shell is not running, whatever its last status said", () => {
  assert.ok(labels(leadHead(900, { program: { shell: true } })).includes("Not running"));
  assert.ok(!labels(leadHead(900, { program: { key: "claude" } })).includes("Not running"));
});

test("the place of the lead shows on hover, with its worktree", () => {
  const place = { cwd: "/work/acme-shop", repo_name: "acme-shop", branch: "main", worktree: true };
  for (const width of [280, 1000]) {
    const nodes = leadHead(width, { status: { ...lead, place } });
    assert.ok(tips(nodes).some(tip => tip.includes("Folder: acme-shop · main · worktree\n/work/acme-shop")));
    assert.ok(!labels(nodes).some(text => text.includes("acme-shop")));
  }
});

test("a limit shows only near its end: an icon from 80%, a red one from 95%", () => {
  const icons = percent => [leadHead(337, { status: { ...lead, limits: [five, { ...week, percent }] } }), devRow(337, { session: { ...dev, limits: [{ ...week, percent }] } })]
    .map(nodes => nodes.filter(el => /^Weekly usage limit|^Your 5-hour|usage limit ·/m.test(el.attrs.tooltip || "") && !/Model:/.test(el.attrs.tooltip)).length);
  assert.deepEqual(icons(79), [0, 0]);
  assert.deepEqual(icons(80), [1, 1]);
  assert.deepEqual(icons(97), [1, 1]);
  assert.deepEqual([null, 0, 79.9, 80, 94.9, 95, 100].map(terms.usageTone), [null, null, null, "attention", "attention", "danger", "danger"]);
  // The figures stay in the tooltip of the row.
  assert.ok(tips(devRow(337)).some(tip => tip.includes(`Weekly usage limit · 54% used · resets ${terms.fmtReset(week.resets_at)}`)));
});

test("a limit on course to run out says so on hover", () => {
  const burning = { label: "week", percent: 40, resets_at: Math.round(Date.now() / 1000 + 5 * 86400) };
  assert.ok(tips(leadHead(380, { status: { ...lead, limits: [burning] } }))
    .some(tip => /Weekly usage limit · 40% used · 29% of the week gone · resets .+\nBurning fast: out around .+ at this pace/.test(tip)));
});

test("a session that asks for no permission shows two arrows, in a neutral color, and nothing shows for one that asks", () => {
  const mark = nodes => nodes.find(el => el.attrs.tooltip?.startsWith("Bypass permissions"));
  const status = { ...lead, mode: null, permission_mode: "bypassPermissions" }, arrows = "mods/director/brand/fast-forward.svg";
  const icon = nodes => tree(mark(nodes)).find(el => el.path);
  for (const width of [205, 337, 900]) {
    const nodes = leadHead(width, { status });
    assert.deepEqual([icon(nodes).path, icon(nodes).attrs.text_color], [arrows, theme.secondary], String(width));
    assert.equal(mark(nodes).attrs.tooltip, "Bypass permissions\n--dangerously-skip-permissions: acts without asking");
  }
  const row = devRow(900, { session: status });
  assert.deepEqual([icon(row).path, icon(row).attrs.text_color], [arrows, theme.muted]);
  assert.ok(!labels(row).includes("Auto-approve"), "the icon alone on a row");
  for (const nodes of [leadHead(900, { status: { ...status, permission_mode: "default" } }), devRow(900, { session: { ...status, permission_mode: "default" } })])
    assert.ok(!mark(nodes) && !labels(nodes).includes("Auto-approve") && !nodes.some(el => el.path === arrows));
});

test("Auto-approve is written in the lead's header when there is room, and goes after the agent's name but before the model", () => {
  const at = (width, state) => labels(leadHead(width, { status: { ...lead, state }, state, program: { key: "claude" } }));
  assert.ok(at(620, "working").includes("Auto-approve") && at(620, "working").includes("Claude Code · Opus · high"));
  assert.ok(!at(337, "working").includes("Auto-approve"));
  for (let width = 200; width <= 900; width += 5) {
    const [working, idle] = ["working", "idle"].map(state => at(width, state));
    if (working.includes("Auto-approve")) assert.ok(working.includes("Working") && working.some(label => /^(Claude Code · )?Opus · high$/.test(label)), `${width}: the state and the model stay`);
    assert.equal(idle.includes("Auto-approve"), working.includes("Auto-approve"), `${width}: it stays from one turn to the next`);
  }
});

test("a dev is known by its number or name, its slug and its model, with its engine in a quiet mark", () => {
  for (const [number, engine, label, symbol] of [[1, "codex", "claude", "slashes"], [2, "claude", "codex", "asterisk"], [4, null, "codex", "slashes"],
    [5, "agy", null, "sparkle"], [6, "custom", null, "grid"]]) {
    const nodes = devRow(440, { session: engine && { ...dev, engine }, devLabels: { "director.number": String(number), "director.engine": label } });
    assert.ok(labels(nodes).some(text => text.startsWith(`Dev #${number} · task`)), labels(nodes).join("|"));
    const icon = nodes.find(node => node.path === `mods/director/brand/${symbol}.svg`);
    assert.equal(icon?.attrs.text_color, theme.secondary);
  }
});

test("a row keeps progress visible and puts the time since launch in its tooltip", () => {
  for (const opened of [true, false]) for (const [minutes, expected, progress] of [[0, "<1 min"], [12, "12 min"], [65, "1 h", { pct: 42 }], [3000, "2 d"]]) {
    const row = devRow(320, { opened, created_ms: Date.now() - minutes * 60000, progress });
    assert.ok(!labels(row).includes(expected));
    assert.ok(tips(row).some(tip => tip.includes(`Started ${expected} ago`)));
    assert.equal(labels(row).includes("42%"), Boolean(progress));
  }
});

test("only high context stays on the row, and focus keeps session details in the accessible name", () => {
  const created_ms = Date.now() - 13 * 60000;
  for (const context of [{ percent: 22 }, { used: 22, window: 100 }, { percent: 85 }]) {
    const options = { session: { ...dev, context }, created_ms }, row = devRow(440, options);
    const words = `context ${context.percent ?? 22}%`;
    assert.equal(labels(row).includes(words), context.percent === 85);
    assert.ok(tips(row).some(tip => tip.includes(words) && tip.includes("Started 13 min ago")));
    const focused = devRow(440, { ...options, focused: "director-dev-t2" });
    assert.ok(focused.some(({ attrs }) => attrs.accessibility_label?.includes(words) && attrs.accessibility_label.includes("Started 13 min ago")));
    assert.deepEqual(labels(focused), labels(row));
  }
});

test("a row says the step of its ticket, and its hover the time left", () => {
  const pace = { step: 3, steps: 5, text: "Tests", left_min: [5, 15], total_min: 20, first_min: 15, late: 0 };
  const row = devRow(900, { progress: { pct: 32 }, tickets: [{ id: "T-1", title: "Export", dev: "task", status: "doing", progress: 32, pace }] });
  assert.ok(labels(row).some(words => words.includes("T-1 · Step 3 of 5 · Tests")), labels(row).join("|"));
  assert.ok(tips(row).some(words => String(words).startsWith("Step 3 of 5 · Tests\n5 to 15 min left")));
});

test("a very narrow column keeps the title, the progress and the state, and cuts no word in the second line", () => {
  const row = devRow(205, { progress: { pct: 42 }, created_ms: Date.now() - 720000 });
  assert.ok(labels(row).includes("42%") && !labels(row).includes("12 min"));
  assert.ok(!labels(row).some(label => String(label).startsWith("context ")));
  const waiting = labels(devRow(205, { state: "blocked", session: { ...dev, state: "blocked" } }));
  assert.ok(waiting.includes("Needs lead") && !waiting.some(label => /^Dev \d/.test(label)), waiting.join("|"));
  const head = leadHead(205);
  assert.ok(labels(head).includes("Brief") && labels(head).includes("Terminal"));
  assert.ok(!labels(head).some(label => /^\d+%$/.test(label)), "the context stays on hover");
});

test("every state of a dev has its icon and its name, and only work turns", () => {
  const turning = row => row.filter(el => el.attrs.frames).length;
  for (const [state, percent, name, shown] of [["working", 100, "Working", false], ["blocked", 99, "Needs lead", true], ["idle", 100, "Quota reached", true],
    ["idle", 10, "Idle", false], ["disconnected", 100, "Disconnected", true], ["exited", 12, "Stopped", true], ["starting", 0, "Starting", true],
    ["queued", 0, "Queued", true]]) {
    const row = devRow(430, { session: { ...dev, state, limits: [{ ...week, percent }] }, state });
    assert.ok(row.some(el => el.attrs.accessibility_label === name || el.attrs.accessibility_label?.endsWith(`. ${name}. Show terminal`)), name);
    assert.equal(labels(row).includes(name), shown, `${name}: plain work is told by its icon`);
    assert.equal(turning(row), ["working", "starting"].includes(state) ? 1 : 0, name);
  }
});

test("a dev without agent status says Unknown, never Idle", () => {
  for (const opened of [false, true]) {
    const row = devRow(640, { state: null, opened, session: { ...dev, state: "live" } });
    assert.ok(labels(row).includes("Unknown"));
    assert.ok(!labels(row).includes("Idle"));
  }
});

test("a paused ticket says so on the row of its dev", () => {
  const ticket = { id: "T-1", title: "Export", status: "doing", paused: true };
  assert.ok(labels(devRow(430, { state: "idle", session: { ...dev, state: "idle" }, tickets: [ticket] })).includes("Paused"));
});

// The team's header: how many devs, a filter with every allowed agent, the way to its settings.
const catalog = [{ key: "claude", name: "Claude", installed: true }, { key: "codex", name: "Codex", installed: true },
  { key: "agy", name: "Antigravity", installed: false }, { key: "pi", name: "Pi", installed: true }];
const claudeProfile = { engine: "claude", account: { label: "b@example.org", dir: "/claude-b" }, limits: [five, week] };
const codexProfile = { ...dev, account: { label: "c@example.org", dir: "/codex-c" }, limits: [{ ...week, percent: 30 }] };
// The agents of the filter's menu, as its rows show them once it is open.
const agentMenu = (options = {}) => {
  const feed = render("feed", 337, { engines: ["agy", "pi", "claude", "codex"], agents: catalog,
    profiles: { codex: { profile: codexProfile, account: "default" }, claude: { profile: claudeProfile, account: "" } }, ...options });
  const trigger = feed("director-head-feed").find(el => el.attrs.id === "director-team-filter" && el.attrs.on_click);
  trigger.attrs.on_click({}, { notify() {}, spawn() {}, stop_propagation() {}, timer: { after() {} } });
  const rows = tree(feed.view.renderHead(theme)).filter(el => el.attrs.role === "menu_item" || el.attrs.role === "menu_item_checkbox" || el.attrs.role === "menu_item_radio");
  return { feed, rows, row: name => rows.find(el => labels(tree(el)).includes(name)) };
};
const tipOf = (menu, name) => tips(tree(menu.row(name))).join("\n");

test("the team's header counts the devs and names what waits", () => {
  const head = options => labels(render("feed", 280, options)("director-head-feed"));
  assert.ok(head({}).includes("1 dev · 1 working"));
  assert.ok(head({ state: "blocked" }).includes("1 dev · 1 waiting"));
  assert.ok(head({ state: "blocked", devRole: { max_concurrent: 6 } }).includes("1/6 devs · 1 waiting"));
  assert.ok(head({ state: "idle" }).includes("1 dev"));
});

test("the filter lists every allowed agent, the default first, then the Settings order", () => {
  const menu = agentMenu(), names = menu.rows.map(el => labels(tree(el))[0]);
  assert.deepEqual(names, ["All devs", "Codex", "Claude", "Pi", "Antigravity"]);
  const accountLine = ({ account }) => `Account: ${account.label} (${account.dir})`;
  assert.ok(tipOf(menu, "Codex").startsWith([
    "Codex · Default for new devs", "Running now: 1 dev (A long task title A lon…)", accountLine(codexProfile),
    "Model and reasoning: Default · Default", "Mode: Full access", "", "Plan usage", "",
  ].join("\n")));
  assert.match(tipOf(menu, "Codex"), /\nWeek ▓▓▓░{7} 30% used · resets .+\nPlenty left$/);
  assert.ok(tipOf(menu, "Claude").startsWith([
    "Claude · Allowed for new devs", "No dev running on it", accountLine(claudeProfile),
    "Model and effort: Default · Default", "Mode: Default permissions", "",
  ].join("\n")));
  assert.match(tipOf(menu, "Claude"), /\nPlan usage\n5h ▓░{9} 13% used · resets .+\nWeek ▓{5}░{5} 54% used · resets .+\nWeek: On track$/);
  assert.match(tipOf(menu, "Antigravity"), /Not installed/);
  assert.match(tipOf(menu, "Pi"), /Configured mode: Auto-approve[\s\S]*\nPlan usage\nBasic agent: no usage data$/);
  assert.ok(labels(tree(menu.row("Claude"))).some(text => text.includes("b@example.org")));
});

test("legacy settings allow the lead engine, and a dev on a removed agent still shows", () => {
  const names = options => agentMenu(options).rows.map(el => labels(tree(el))[0]).slice(1);
  const legacy = { engines: null, session: { engine: "pi" } };
  assert.deepEqual(names(legacy), ["Codex", "Claude", "Pi"]);
  assert.match(tipOf(agentMenu(legacy), "Pi"), /^Pi · No longer allowed for new devs\nRunning now: 1 dev \(/);
  assert.deepEqual(names({ engines: null, devRole: { lead_as_dev: false } }), ["Codex"]);
});

test("a profile for another account is ignored, multiple accounts keep the warning and hide usage", () => {
  const stale = agentMenu({ profiles: { claude: { profile: claudeProfile, account: "/other" } } });
  assert.match(tipOf(stale, "Claude"), /\nPlan usage\nNo usage report yet$/);
  const multi = agentMenu({ multi: true });
  assert.ok(tips(multi.feed("director-head-feed")).some(tip => tip.startsWith("Multiple account devs are on")));
  assert.match(tipOf(multi, "Codex"), /\nPlan usage\nMultiple account devs: each dev's row shows its own usage$/);
  assert.ok(!tipOf(multi, "Codex").includes("Account:"));
});

test("an agent's tooltip names its devs, warns as usage climbs and says why usage is missing", () => {
  const tip = (options, name = "Codex") => tipOf(agentMenu(options), name);
  const high = { ...codexProfile, limits: [{ ...five, percent: 80 }, { ...week, percent: 40 }] };
  const codex = tip({ devLabels: { "director.number": "3" }, profiles: { codex: { profile: high, account: "default" } } });
  assert.match(codex, /\nRunning now: 1 dev \(Dev #3\)\n/);
  assert.match(codex, /\n5h ▓{8}░░ 80% used · resets .+\nWeek ▓{4}░{6} 40% used · resets .+\n5h: Getting high$/);
  const out = { ...codexProfile, limits: [{ ...week, percent: 95 }] };
  assert.match(tip({ profiles: { codex: { profile: out, account: "default" } } }), /\nNearly out$/);
  assert.match(tip({ profiles: {} }), /\nAccount: default account\n[\s\S]*\nPlan usage\nNo usage report yet$/);
  assert.match(tip({ profiles: { codex: { profile: { ...codexProfile, limits: null }, account: "default" } } }),
    /\nPlan usage\nNo usage report yet for this account$/);
});

test("an Antigravity dev and its team tooltip show its weekly limit, effort and permission mode", () => {
  const agyWeek = { label: "week", percent: 40, resets_at: 1893459600, group: "Gemini Models" }, agyDay = { label: "day", percent: 80, resets_at: 1893459600 };
  const account = { label: "user@example.org", dir: "/home/u/.gemini/antigravity-cli", default: true };
  const session = { engine: "agy", engine_name: "Antigravity", model: "model-a-low", model_label: "Model A (Low)", effort: "low", mode: "yolo", limits: [agyWeek], account };
  const row = devRow(900, { opened: true, session });
  assert.ok(labels(row).some(text => text.endsWith("Model A")));
  const tip = tips(row).join("\n");
  for (const words of ["Weekly usage limit · 40% used", "Effort: low", "Skip permissions"]) assert.ok(tip.includes(words), words);
  const agents = [...catalog.slice(0, 2), { key: "agy", name: "Antigravity", installed: true }];
  const menu = limits => agentMenu({ engines: ["agy"], agents, profiles: { agy: { profile: { engine: "agy", account, limits }, account: "" } },
    devRole: { agents: { codex: { account: "default", mode: "yolo" }, agy: { account: "", mode: "safe" } } } });
  assert.match(tipOf(menu([agyWeek]), "Antigravity"),
    /^Antigravity · Allowed for new devs\n[\s\S]*\nAccount: user@example.org \(default account\)\n[\s\S]*\nMode: Agent mode\n\nPlan usage\nWeek ▓{4}░{6} 40% used · resets .+\nPlenty left$/);
  // A day window, when agy reports one, shows before the week.
  assert.match(tipOf(menu([agyWeek, agyDay]), "Antigravity"), /\nPlan usage\nDay ▓{8}░░ 80% used · resets .+\nWeek ▓{4}░{6} 40% used · resets .+\nDay: Getting high$/);
  const [row2] = render("feed", 1200, { profiles: { agy: { profile: { engine: "agy", account, limits: [agyWeek, agyDay] }, account: "" } } }).view.planUsage()
    .filter(r => r.engine === "agy");
  assert.deepEqual([row2.name, row2.limits.map(l => l.label).join(","), row2.roles.join("+")], ["Antigravity", "day,week", "devs"]);
});

test("the filter keeps the configured default and the shown terminal, and always leads back to all devs", () => {
  const feed = render("feed", 337, { engines: ["claude", "codex"] }), all = () => tree(feed.view.renderHead(theme));
  feed.view.teamFilter = "claude";
  assert.ok(labels(all()).includes("No live dev on Claude") && !all().some(el => el.attrs.id === "director-dev-t2"));
  assert.equal(feed.view.roles().dev.engine, "codex");
  assert.equal(feed.view.shownDev(), null);
  all().find(el => el.attrs.id === "director-all-devs" && el.attrs.on_click).attrs.on_click({}, { notify() {} });
  assert.equal(feed.view.teamFilter, null);
  assert.ok(all().some(el => el.attrs.id === "director-dev-t2"));
});

test("an opened dev keeps its row above its terminal, with the way back and no other place to click", () => {
  const devLabels = { "director.number": "5", "director.slug": "task", "director.project": "/repo" };
  const [opened, listed] = [true, false].map(opened => devRow(430, { devLabels, opened }));
  assert.ok(opened.some(el => el.attrs.id === "director-back" && el.attrs.on_click));
  assert.ok(!listed.some(el => el.attrs.id === "director-back"));
  assert.ok(!opened[0].attrs.on_click && listed[0].attrs.on_click);
  for (const row of [opened, listed]) assert.ok(row.some(el => el.attrs.id === "director-dev-t2-notes"));
});

test("usage words: levels at 75 and 90 %, ten-cell bars, 5h before week, rounded percentages", () => {
  assert.deepEqual([0, 74.9, 75, 89.9, 90, 100].map(percent => terms.usageStatus([{ label: "5h", percent }]).level), ["ok", "ok", "high", "high", "out", "out"]);
  assert.equal(terms.usageVerdict([{ label: "5h", percent: 20 }, { label: "week", percent: 76 }]), "Week: Getting high");
  assert.equal(terms.usageVerdict([{ label: "week", percent: 91 }]), "Nearly out");
  assert.equal(terms.usageVerdict([{ label: "5h", percent: null }]), null);
  assert.equal(terms.usageBar(31), "▓▓▓░░░░░░░");
  assert.equal(terms.usageBar(0), "░".repeat(10));
  assert.equal(terms.usageBar(140), "▓".repeat(10));
  assert.deepEqual(terms.usageLimits([{ label: "week opus", percent: 3 }, week, { label: "day", percent: null }, five])
    .map(l => l.label), ["5h", "week", "week opus"]);
  assert.equal(terms.usageLine({ ...five, percent: 31.4 }), `5h ▓▓▓░░░░░░░ 31% used · resets ${terms.fmtReset(five.resets_at)}`);
  assert.equal(terms.usageLine({ label: "week", percent: 54, resets_at: null }), "Week ▓▓▓▓▓░░░░░ 54% used");
});

// A fixed "now" (ms) and resets placed relative to it: the share of each window gone is exact.
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const inWindow = (label, percent, gone, length) => ({ label, percent, resets_at: NOW / 1000 + (1 - gone) * length });
const weekAt = (percent, gone) => inWindow("week", percent, gone, 7 * 86400);
const fiveAt = (percent, gone) => inWindow("5h", percent, gone, 5 * 3600);

test("usage pace: window lengths, share gone, projection at the reset and when it would run out", () => {
  assert.deepEqual(["5h", "week", "week opus", "day", "2d", "90m", "?", null].map(terms.windowSeconds),
    [18000, 604800, 604800, 86400, 172800, 5400, null, null]);
  const pace = terms.usagePace(weekAt(58, 2 / 7), NOW);
  assert.ok(Math.abs(pace.elapsed - 2 / 7) < 1e-9 && Math.abs(pace.projected - 203) < 1e-9);
  assert.equal(pace.outAt, Math.round(NOW / 1000 + (42 / 58) * 2 * 86400));
  assert.deepEqual(terms.usagePace(weekAt(10, 0.5), NOW).outAt, null, "on course to stay under 100%: no run-out time");
  const early = terms.usagePace(fiveAt(30, 0.04), NOW);
  assert.ok(Math.abs(early.elapsed - 0.04) < 1e-9 && Math.abs(early.projected - 600) < 1e-9, "early in the window: time gone floored at 5%");
  assert.equal(terms.usagePace({ label: "week", percent: 40, resets_at: null }, NOW).elapsed, null);
  assert.equal(terms.usagePace({ label: "?", percent: 40, resets_at: NOW / 1000 + 60 }, NOW).elapsed, null);
  assert.equal(terms.usagePace({ label: "5h", percent: 40, resets_at: NOW / 1000 + 86400 }, NOW).elapsed, null,
    "a reset further away than the window is long gives no pace");
  assert.equal(terms.usagePace({ label: "5h", percent: 40, resets_at: NOW / 1000 - 60 }, NOW).elapsed, 1);
});

test("a few percent used right after a reset never announce running out now", () => {
  for (const [percent, gone, outAfter] of [[5, 0, 0.95], [6, 0.01, 47 / 60]]) {
    const { outAt, projected } = terms.usagePace(fiveAt(percent, gone), NOW);
    assert.ok(projected >= 100, "still burning fast");
    assert.ok(Math.abs(outAt - (NOW / 1000 + outAfter * 5 * 3600)) <= 1, `${percent}%: ${(outAt - NOW / 1000) / 60} min`);
  }
});

test("usage verdicts follow the pace: plenty, on track, getting high, burning fast, nearly out", () => {
  const one = (limit) => terms.usageVerdict([limit], NOW);
  assert.equal(one(weekAt(20, 0.5)), "Plenty left");
  assert.equal(one(weekAt(40, 0.5)), "On track");
  assert.equal(one(weekAt(55, 0.9)), "On track", "half used but on course: not plenty");
  assert.equal(one(weekAt(45, 0.5)), "Getting high", "projected 90%");
  assert.equal(one(weekAt(76, 0.95)), "Getting high", "75% used, whatever the pace");
  const outAt = terms.usagePace(weekAt(58, 2 / 7), NOW).outAt;
  assert.equal(one(weekAt(58, 2 / 7)), `Burning fast: out around ${terms.fmtReset(outAt, NOW)} at this pace`);
  assert.equal(one(weekAt(91, 0.99)), "Nearly out");
  assert.ok(one(fiveAt(55, 0.02)).startsWith("Burning fast"), "a burst early in the window still projects");
  assert.equal(one(fiveAt(2, 0.02)), "Plenty left");
  // The reported case: 58% and 67% of the week used a third of the way in are not "Plenty left".
  assert.match(terms.usageVerdict([fiveAt(10, 0.5), weekAt(58, 0.31)], NOW), /^Week: Burning fast: out around .+ at this pace$/);
  assert.match(terms.usageVerdict([weekAt(67, 0.31)], NOW), /^Burning fast/);
  assert.equal(terms.usageVerdict([fiveAt(10, 0.5), weekAt(20, 0.5)], NOW), "Plenty left", "no window to name");
  assert.equal(terms.usageVerdict([fiveAt(95, 0.5), weekAt(58, 0.31)], NOW), "5h: Nearly out", "the worst window wins");
  const status = terms.usageStatus([fiveAt(10, 0.5), weekAt(58, 0.31)], NOW);
  assert.deepEqual([status.level, status.label, status.window], ["high", "Burning fast", "week"]);
  assert.deepEqual([weekAt(20, 0.5), weekAt(40, 0.5), weekAt(45, 0.5), weekAt(58, 0.31), weekAt(91, 0.99)]
    .map((l) => terms.usageStatus([l], NOW).level), ["ok", "ok", "high", "high", "out"]);
});

test("each usage line shows how much of its window is gone", () => {
  const week58 = weekAt(58, 2 / 7);
  assert.equal(terms.usageLine(week58, NOW),
    `Week ▓▓▓▓▓▓░░░░ 58% used · 29% of the week gone · resets ${terms.fmtReset(week58.resets_at, NOW)}`);
  assert.equal(terms.usagePaceText(fiveAt(30, 0.5), NOW), "50% of the 5h gone");
  assert.equal(terms.usagePaceText(inWindow("week opus", 5, 0.1, 7 * 86400), NOW), "10% of the week gone");
  assert.equal(terms.usagePaceText(inWindow("day", 5, 0.25, 86400), NOW), "25% of the day gone");
  assert.equal(terms.usagePaceText({ label: "week", percent: 5, resets_at: null }, NOW), null);
});

test("planUsage lists each polled account with usage once, then the lead's own account", () => {
  const usage = options => render("feed", 1200, options).view.planUsage();
  const leadAccount = { label: "lead@example.org", dir: "/claude-lead", default: true };
  const rows = usage({ status: { ...lead, account: leadAccount },
    profiles: { codex: { profile: codexProfile, account: "default" }, claude: { profile: claudeProfile, account: "" },
      pi: { profile: { engine: "pi", account: null, limits: null }, account: "" } } });
  assert.deepEqual(JSON.parse(JSON.stringify(rows)).map(r => [r.engine, r.account?.label, r.roles.join("+"), r.limits.map(l => l.label).join(",")]), [
    ["codex", "c@example.org", "devs", "week"], ["claude", "b@example.org", "devs", "5h,week"],
    ["claude", "lead@example.org", "lead", "5h,week"]]);
  assert.equal(rows[2].account.default, true);
  const shared = usage({ status: { ...lead, account: claudeProfile.account },
    profiles: { claude: { profile: claudeProfile, account: "" } } });
  assert.equal(JSON.stringify(shared.map(r => r.roles)), '[["devs","lead"]]');
  assert.equal(usage({ status: { ...lead, limits: null }, profiles: {} }).length, 0);
});

test("a signed-out account has its row in planUsage without limits, and the Dev team menu says it", () => {
  const out = { ...codexProfile, account: { ...codexProfile.account, signed_out: "codex login" }, limits: null };
  const profiles = { codex: { profile: out, account: "default" } };
  const rows = options => JSON.parse(JSON.stringify(render("feed", 1200, options).view.planUsage()));
  const [row] = rows({ status: { ...lead, limits: null }, profiles });
  assert.deepEqual([row.engine, row.signedOut, row.limits, row.roles], ["codex", "codex login", [], ["devs"]]);
  // Another account of the same agent keeps its own state.
  const mine = { ...lead, engine: "codex", account: { label: "lead@example.org", dir: "/other", default: false } };
  assert.deepEqual(rows({ status: mine, profiles }).map(r => [r.account.label, r.signedOut]), [[out.account.label, "codex login"], ["lead@example.org", null]]);
  const menu = agentMenu({ profiles });
  assert.match(tipOf(menu, "Codex"), /\nPlan usage\nSigned out\. To sign in, type this in a terminal: codex login$/);
});

test("an old report says when, without a quota warning, pace or prediction", () => {
  const limit = { ...week, percent: 100, measured_at: Date.now() / 1000 - 11 * 3600, stale: true };
  const session = { ...dev, limits: [limit] };
  assert.equal(terms.usageLine(limit), "Week 100% · 11 h ago");
  assert.equal(terms.usageAge({ ...limit, measured_at: null }), "age unknown");
  assert.equal(terms.usageStatus([limit]), null);
  assert.equal(terms.usagePaceText(limit), null);
  const nodes = devRow(420, { state: "idle", session: { ...session, state: "idle" } });
  assert.ok(!labels(nodes).includes("Quota reached"));
  assert.equal(tips(nodes).filter(tip => tip.includes("100% · 11 h ago")).length, 1);
  const menu = agentMenu({ profiles: { codex: { profile: session, account: "default" } } });
  assert.ok(menu.row("Refresh plan usage"));
  assert.match(tipOf(menu, "Codex"), /Week 100% · 11 h ago$/);
});

test("the age appears while a full plan still warns, then the quota mark goes away", () => {
  const full = { ...week, percent: 100, show_age: true, stale: false, measured_at: Date.now() / 1000 - 600 };
  const row = limit => devRow(420, { state: "idle", session: { ...dev, state: "idle", limits: [limit] } });
  assert.equal(terms.usageLine(full), "Week 100% · 10 min ago");
  assert.equal(terms.usageStatus([full]).level, "out");
  assert.ok(labels(row(full)).includes("Quota reached"));
  assert.equal(tips(row(full)).filter(tip => tip.includes("100% · 10 min ago\nNearly out")).length, 2);
  const old = { ...full, stale: true, measured_at: Date.now() / 1000 - 7 * 3600 };
  assert.equal(terms.usageLine(old), "Week 100% · 7 h ago");
  assert.equal(terms.usageStatus([old]), null);
  assert.ok(!labels(row(old)).includes("Quota reached"));
  assert.ok(!labels(row({ ...old, stale: false, percent: 0, resets_at: null })).includes("Quota reached"));
  const menu = agentMenu({ profiles: { codex: { profile: { ...dev, limits: [full] }, account: "default" } } });
  assert.ok(menu.row("Refresh plan usage"));
  assert.match(tipOf(menu, "Codex"), /Week 100% · 10 min ago\nNearly out$/);
});
