// UI sandbox harness (scripts/ui-sandbox open …), installed only in the sandbox's HERDR_APP_HOME as mods/director-uitest.
// Herdr has no command that clicks inside a mod, so this opens Director's own views (its real modules, unchanged) in
// states that only a click reaches: a ticket form, an agent's detail, the Changelog, and
// the pages of the bar, in a dialog of any size (`page NAME` turns the page of the real bar instead).
// scripts/ui-sandbox opens this mod as a small overlay without props; it reads data/director-uitest/next.json, opens
// what it describes, and closes itself.
import { div } from "gpui-kit";
import { props, readTextFile, writeTextFile, appHome, openOverlay, closeOverlay, setShared, settings, spaces } from "herdr";
import { h_flex, v_flex } from "gpui-base";
import { accentKey } from "./accent.js";
import { directorTheme } from "./theme.js";
import { radius, size, type } from "./director.js";
import { avatar, badge, button, card, cell, checkbox, closePopover, commandMenu, createInput, createList, data, emptyState, gaugeIcon, iconButton, initControls, input, keycap, keyRouter, labelChip, line, menu, modeIcon, openCommands, openMenu, openPopover, popover, priorityIcon, priorityName, progressBar, propertyRow, releaseControls, row, rowList, rowText, rowTitle, segmented, select, settingGroup, settingRow, showToast, smallButton, statusIcon, statusName, syncControls, text, textarea, titleLines, toastLayer, toggle, uiIcon } from "./components.js";
import { appKeys } from "./commands.js";
import { DECISION_PRESETS, INTEGRATIONS, decisionLevel } from "./common.js";
import { iconNotice, projectsNotice, startupNotice } from "./offer.js";
import { changeLayout } from "./settings.js";
import { addonState, changeAddon } from "./addons.js";
import { endThenQuit, quitHerdr } from "./power.js";
import { openPower } from "./power-button.js";
import Director from "./director-main.js";
import { pictureAt } from "./a2a-model.js";
import { openFile } from "./a2a-talk.js";
import { WorkflowsPart, cli, workflowCommand } from "./workflows.js";
import { agentsCli } from "./agents.js";
import { LOCAL, localCli } from "./local.js";
import { webLink } from "./markdown.js";

const updates = globalThis[Symbol.for("director.updates")] ??= {};

// What a click on the notices of the bar does: "open" shows them, "close" hides them, and any other word is an action of the offer of
// the icon. "now" ends the first minute of the lead, before which nothing is offered. It runs in the bar's own timer, as a click would:
// a command started from this overlay would be lost when it closes.
function noticeOf(bar, what) {
  bar.followPage = cx => {
    delete bar.followPage;
    if (what === "now") bar.leadSince = 1;
    else if (what === "open") openPopover(bar, "director-notice", cx, { back: null });
    else {
      closePopover(bar, cx);
      [iconNotice, projectsNotice, startupNotice].flatMap(notice => notice(bar)?.actions ?? []).find(([id]) => id === what)?.[2](cx);
    }
    cx.notify();
  };
}

// The sandbox opens behind the person's windows. macOS says that a covered window is not visible, and Director then waits to
// set itself up. Here, only the tab in front counts: every part of Director shares this method, and its own timers do the rest.
// After each step of the setup it waits for a picture of draw_frames: Herdr moves a border from where it was last drawn.
// A reload brings new code without this change, and a new bar: the list of the bars passes each one here before it is used.
function workCovered(bar) {
  const bars = globalThis[Symbol.for("director.bars")];
  if (!Object.hasOwn(bars, "set")) bars.set = function (space, next) { workCovered(next); return Map.prototype.set.call(this, space, next); };
  const from = Date.now();
  let built = false, said = false;
  Object.getPrototypeOf(bar).onScreen = function () {
    const me = this.mine(), step = this.building?.waiting;
    if (this.part === "main") {
      if (this.building) [built, said] = [true, false];
      // Tells draw_frames that the tab is complete. A window opened again may have nothing to build.
      else if (!said && !this.cover && (built || Date.now() - from > 4000)) { said = true; writeTextFile(`${appHome()}/data/director-uitest/set`, "", null); }
    }
    if (step && !this.balancing && Date.now() - step < 300) return false;
    return Boolean(me) && spaces().find(x => x.active)?.tabs?.find(x => x.active)?.id === me.tab && (this.part === "main" || !me.zoomed);
  };
}

export default class UiTest extends Director {
  init(p, cx) {
    const P = props() || {};
    if (!P.space) {
      this.opener = true;
      cx.spawn(async () => {
        let next = {};
        try { next = JSON.parse(await readTextFile(`${appHome()}/data/director-uitest/next.json`)) || {}; } catch {}
        const base = { space: next.space, folder: next.folder, uitest: next };
        const bars = () => globalThis[Symbol.for("director.bars")]?.get(next.space);
        if (next.covered) for (let i = 0; i < 100 && !bars(); i++) await cx.sleep(100);
        const bar = bars();
        if (next.covered) workCovered(bar);
        else if (next.layout) { bar.setFilesWanted(true); bar.showFiles(); } // the bar's own timer then does what Reset the layout does
        else if (next.page) bar?.goTo(next.page);
        else if (next.notice) noticeOf(bar, next.notice);
        else if (next.view === "gallery") {
          openOverlay({ mod: "director-uitest", kind: "dialog", width: next.width || 0.96, height: next.height || 0.94, props: { ...base, part: "gallery" } });
        } else if (["board", "decisions", "team", "chat", "a2a"].includes(next.view) || next.real) {
          openOverlay({ mod: "director-uitest", kind: "dialog", width: next.width || 0.96, height: next.height || 0.94,
            props: { ...base, part: "board" } });
        } else if (next.view === "workflows" && !next.real) {
          openOverlay({ mod: "director-uitest", kind: "dialog", width: next.width || 0.96, height: next.height || 0.94, props: { ...base, part: "workflows" } });
        } else if (next.view === "report") {
          openOverlay({ mod: "director-uitest", kind: "window", key: "director-editor", width: next.width || 1100, height: next.height || 760,
            props: { ...base, part: "editor", root: next.folder, read: true, file: `${next.folder}/${next.file || ".director/runs/orders-slow/findings.md"}` } });
        } else if (next.view === "files") {
          openOverlay({ mod: "director-uitest", kind: "dialog", width: next.width || 352, height: next.height || 0.9,
            props: { ...base, part: "files" } });
        } else if (next.view === "away" || next.view === "exit") {
          openOverlay({ mod: "director-uitest", kind: "dialog", frame: "none", width: next.width || (next.view === "away" ? 480 : 440), props: { ...base, part: next.view } });
        } else if (next.view === "power" && !next.press) openPower(); // what a click on the button does
        else if (next.view === "power") {
          openOverlay({ mod: "director-uitest", kind: "dialog", frame: "none", width: 480, props: { ...base, part: "power" } });
        } else {
          const section = next.section || (next.agent || next.agents || next.local ? "agents" : next.connections ? "connections" : next.changelog ? "changelog" : next.models === "lead" ? "lead" : undefined);
          openOverlay({ mod: "director-uitest", kind: "dialog", frame: "none", width: next.width || 960, height: next.height || (window.viewport_size().height / (settings().zoom || 1) * 0.86 > 680 ? 680 : 0.86), props: { ...base, part: "settings", section, target: next.agent } });
        }
        if (P.overlay) closeOverlay(P.overlay);
      });
      return;
    }
    if (P.part === "gallery") {
      this.gallery = new Gallery(P.uitest || {}, cx);
      return;
    }
    if (P.part === "workflows") return this.initWorkflows(P, cx);
    if (P.part === "exit") return this.initExitDemo(P, cx);
    this.uitest = P.uitest || {};
    if (P.part === "settings") [agentsCli.path, localCli.path] = [this.uitest.agentsCli, this.uitest.localCli];
    super.init(p, cx);
    if (P.part === "board") this.initPages(P, cx);
    cx.timer.every(300, (cx) => this.drive(cx));
  }

  async close(cx) {
    if (this.gallery) releaseControls(this.gallery);
    else if (this.flows) this.flows.close();
    else if (!this.opener) await super.close(cx);
  }

  // The bar and its pages as in Director, but in this dialog: always a page, and no terminal behind it.
  initPages(P, cx) {
    Object.assign(this, { part: "main", spaceId: P.space, owned: {}, live: { folder: P.folder, view: this }, wanted: P.uitest.real ? "workflows" : P.uitest.view });
    this.mine = () => ({ tab: "uitest", pane: "uitest", zoomed: true });
    this.inTab = () => [];
    this.onScreen = () => true;
    this.goTo = (page, cx, item = null) => {
      if (page === "overview") return;
      Object.assign(this, { asked: item, wanted: page });
      this.turnPage(cx || { notify() {} });
    };
    this.keys = appKeys(this, cx);
    cx.spawn(async cx => { await this.loadSettings(cx); this.ready = true; cx.notify(); });
  }

  // The page alone, over the stand-in for director-workflow. The states come from --n8n, --flow and the others.
  initWorkflows(P, cx) {
    const u = P.uitest, said = what => () => { this.flows.failed = "Sandbox: " + what; };
    cli.path = u.cli;
    const demo = (...args) => workflowCommand(P.folder, ["demo", ...args]);
    this.flows = new WorkflowsPart(P.folder, { openTicket: said("opens the ticket on the Board"), openDecision: said("opens Decisions"), openConnections: said("opens Settings → Connections") });
    cx.spawn(async cx => {
      await demo(u.n8n || "ready");
      cx.timer.every(500, cx => this.flows.poll(cx));
      this.flows.poll(cx);
      this.showFlow(this.flows, u, demo, cx);
    });
  }
  showFlow(part, u, demo, cx) {
    cx.spawn(async cx => {
      const until = async ready => { for (let i = 0; i < 300 && !ready(); i++) await cx.sleep(100); };
      if (u.examples) { await until(() => part.ready); part.showExamples(cx); }
      if (!u.flow) return;
      await until(() => part.list);
      part.openFlow(u.flow);
      part.redraw(cx);
      await until(() => part.open?.view && part.list);
      await cx.sleep(600);
      if (u.edit) part.edit(u.edit, null, cx);
      if (u.runs) part.showRuns(cx);
      if (u.test) { part.test(u.flow, cx, u.take); await until(() => part.open.run); }
      if (u.run) { part.run(u.flow, cx); await until(() => part.open.run); }
      if (u.step) part.select({ node: u.step }, cx);
      if (u.leave) part.leave(cx);
      if (u.clash) { await demo("touch", u.flow); part.save(cx); }
      if (u.drag) this.measureDrag(part);
    });
  }
  // The same events a pointer sends, from a task of the drawing, and how long each redraw took. A mouse reports about
  // 120 times a second. A timer of one frame would wait after each draw and miss every other one.
  measureDrag(part) {
    const view = part.canvasView, node = part.graph.nodes[23] || part.graph.nodes[0], { view: at } = part.open, zoom = settings().zoom || 1;
    const event = (x, y) => ({ local_position: { x: (at.x + (node.x + 40) * at.z + x) * zoom, y: (at.y + (node.y + 40) * at.z + y) * zoom }, pressed_button: "left", modifiers: {} });
    const draws = [], gaps = [], draw = view.render.bind(view), whole = part.render.bind(part);
    let page = 0, last = 0, started = false, done = false;
    const end = () => {
      delete view.render;
      delete part.render;
      const sorted = list => list.slice(1).sort((a, b) => a - b), mean = list => +(list.reduce((a, b) => a + b, 0) / list.length).toFixed(2);
      const row = list => ({ mean: mean(list), p95: list[Math.floor(list.length * 0.95)], max: list.at(-1) });
      writeTextFile(`${appHome()}/data/director-uitest/drag-${Date.now()}.json`,
        JSON.stringify({ steps: part.graph.nodes.length, frames: draws.length, page, draw_ms: row(sorted(draws)), frame_ms: row(sorted(gaps)) }), null);
    };
    part.render = (t, cx) => { page++; return whole(t, cx); };
    view.render = cx => {
      const from = Date.now(), el = draw(cx);
      draws.push(Date.now() - from);
      if (last) gaps.push(from - last);
      last = from;
      if (!started) {
        started = true;
        const from = Date.now();
        cx.spawn(async cx => {
          await cx.sleep(0);
          view.down(event(0, 0), cx);
          cx.timer.every(4, cx => {
            const ms = Date.now() - from;
            if (ms < 3000) view.move(event(260 * Math.sin(ms / 400), 130 * (1 - Math.cos(ms / 500))), cx);
            else if (view.render !== draw && !done) { done = true; view.up(null, cx); end(); }
          });
        });
      }
      return el;
    };
    part.redraw({ notify() {} });
  }

  // Exit asks Director's own bar, which lives in another mod: this stands in for it.
  initExitDemo(P, cx) {
    const u = P.uitest, dev = (slug, state, i) => ({ address: "t-" + slug, state: "live", status: state, labels: { "director.slug": slug, "director.number": String(i + 1) } });
    const devs = [["refund-export", "working"], ["search-filters", "blocked"], ["invoice-dates", "idle"], ["cart-total", "working"]].slice(0, u.devs ?? 4);
    this.part = "exit";
    initControls(this, cx, [], true);
    this.exitRequest = { root: P.folder, main: { ready: true, live: {}, exitCurrent: () => true, exitDevs: () => devs.map(([slug, state], i) => dev(slug, state, i)),
      paneShell: () => false, leadOf() {}, inTab() {} } };
    this.exitTrees = u.clean ? [] : [{ name: "main", changes: ["uncommitted"] }, { name: "director/refund-export", changes: ["uncommitted", "unmerged"] },
      { name: "director/search-filters", changes: ["unmerged"] }, { name: "director/invoice-dates", changes: ["uncommitted"] }];
    this.exitDetails = u.details;
    this.keys = keyRouter(this, cx, {});
    cx.timer.after(0, () => this.keys.focus());
  }

  // --state new|active|back|empty|none|no-lead: a mandate that never reaches the project's own queue.
  showAway(u, cx) {
    this.awaySet = true;
    const now = Math.floor(Date.now() / 1000), scope = Object.fromEntries(this.awayReady.map(ticket => [ticket.id, ticket]));
    const tickets = Object.keys(scope).slice(0, 4), done = { id: "M-1", revision: 2, until: now - 7200, returned_at: now - 3600, max_concurrent: 2, tickets, scope, summary: {
      verified: "T-12 The export keeps the filters. 214 tests pass.\nT-15 Refund amounts are rounded once.", integrated: "T-12 and T-15 merged into main, not pushed.",
      failed: "T-18 The payment sandbox did not answer.", decisions: "D-4 Keep the old CSV columns?", flagged: "T-15 changed a shared helper." } };
    if (u.state === "active") this.mandates = [done, { id: "M-2", revision: 1, until: now + 12600, max_concurrent: 3, tickets, scope, changed: tickets.slice(1, 2), note: "Finish the refunds first. Leave the design tickets alone." }];
    else if (u.state === "back") this.mandates = [{ ...done, id: "M-0" }, { ...done, returned_at: null }];
    else if (u.state === "empty") { this.awayReady = []; this.selectedTickets = new Set(); }
    else if (u.state === "none") this.selectedTickets.clear();
    // The lead belongs to Director's own bar, in another mod: this stands in for one whose lead has ended.
    else if (u.state === "no-lead") Object.defineProperty(this, "cockpit", { value: { inTab: () => [], leadOf: () => null } });
    if (u.custom != null) { this.preset = "custom"; this.awayFields.custom.set_value(u.custom); }
    if (u.history) this.awayHistory = true;
    cx.notify();
  }

  // The Local model page, then the buttons of --then, one after the other.
  showLocal(u, part, cx) {
    const model = part.localModel, ready = () => this.engines && part.list && !model.busy && !part.busy;
    if (this.localSet || !this.engines) return;
    this.localSet = true;
    const press = {
      "set-up": cx => model.setUp(cx), pause: cx => model.run(cx, "pause", ["pause"]), resume: cx => model.run(cx, "resume", ["resume"]), cancel: cx => model.cancel(cx),
      others: () => { model.others = true; }, mine: () => { model.mine = true; }, small: cx => model.select(cx, { id: "qwen3.5-4b" }), server: cx => model.select(cx, { url: "http://127.0.0.1:1234/v1", name: "gemma-4-12b", title: "LM Studio" }),
      try: cx => model.wake(cx, "try", ["try"]), start: cx => model.wake(cx, "start", ["ensure"]), stop: () => { model.forcing = true; }, change: cx => model.open(cx, true), use: cx => part.useHere(cx, LOCAL), remove: () => { part.removing = LOCAL; },
      settings: cx => { part.view = null; part.owner.showAgent(LOCAL, cx); }, wait: cx => cx.sleep(4000),
    };
    cx.spawn(async cx => {
      const until = async done => { for (let i = 0; i < 300 && !done(); i++) await cx.sleep(100); };
      if (!u.agent) { part.open(cx); await until(() => part.list?.agents.length); if (u.agents !== "list") model.open(cx); }
      for (const step of (u.then || "").split(",").filter(Boolean)) {
        await until(() => ready() && !model.plan?.loading && model.now && (u.agent || model.offer || model.cannot));
        await cx.sleep(300);
        await press[step](cx);
        cx.notify();
      }
    });
  }

  // open report --mode edit|picture|link, or --keys pagedown,end: what a click or a key does in the editor.
  showReport(u, cx) {
    this.readSet = true;
    const part = this.sub, file = part.page.files?.findIndex(file => file.src) ?? -1;
    cx.spawn(async cx => {
      await cx.sleep(600);
      if (u.mode === "edit") part.turn(false, cx);
      else if (u.mode === "picture") part.whole = { asked: part.page.pictures[file], file: part.page.files[file], full: Boolean(u.full) };
      else if (u.mode === "link") part.link = webLink("https://www.postgresql.org/docs/current/indexes-ordering.html");
      cx.notify();
      for (const keystroke of (u.keys || "").split(",").filter(Boolean)) { part.scrollBy({ keystroke }, cx); await cx.sleep(400); }
    });
  }

  drive(cx) {
    const u = this.uitest;
    // The real buttons: this quits the sandbox window, and "all" ends what runs in the sandbox's own core.
    if (this.part === "power" && u.press?.length && !this.closed) {
      const press = u.press.shift();
      if (press === "cancel") closeOverlay(props().overlay);
      else (press === "all" ? endThenQuit : quitHerdr)(this, cx);
    }
    if (this.part === "editor" && !this.readSet && (this.sub.page?.long || this.sub.page?.files || this.sub.page?.pictures?.length === 0)) this.showReport(u, cx);
    if (this.part === "away" && this.awayFields && !this.awaySet) this.showAway(u, cx);
    if (this.part === "settings") {
      if (u.accent != null && this.accentInput && !this.accentSet) {
        this.accentSet = true;
        this.accentInput.set_value(u.accent);
        this.applyAccent(u.accent, cx);
      }
      if (u.icon && this.ready && this.chrome && !this.chrome.busy && !this.iconSet) {
        this.iconSet = true;
        changeLayout(this, cx, u.icon);
      }
      if (u.addon && this.ready && !this.addonSet && !addonState("power").busy) {
        this.addonSet = true;
        changeAddon(this, cx, "power", u.addon);
      }
      if (u.models && this.ready && this.engines && !this.modelSet) {
        this.modelSet = true;
        cx.timer.after(600, cx => openMenu(this, `s-${u.models}-model`, cx));
      }
      if (u.scroll && this.engines && !u.connections && !this.bottomSet) {
        this.bottomSet = true;
        cx.timer.after(600, cx => { this.pageScroll.scroll_to_bottom?.(); cx.notify(); });
      }
      const page = this.connections;
      if (u.connections && !this.connectionSet && page.list && page.providers.length) {
        this.connectionSet = true;
        const entry = page.list.find(row => [row.id, row.name].includes(u.connections)), provider = page.provider(entry?.provider || u.connections);
        if (provider) page.startForm(provider, entry, cx);
        else if (u.connections === "add") page.view = "add";
        if (u.scroll) cx.timer.after(600, cx => { page.scroll.scroll_to_item(page.view === "form" ? 3 : 2); cx.notify(); });
        cx.notify();
      }
      const part = this.agentsPart;
      if (u.local) this.showLocal(u, part, cx);
      if (u.agents && this.engines && !this.pageSet) { this.pageSet = true; part.open(cx); }
      if (this.pageSet && !this.pickSet && part.list?.agents.length) {
        this.pickSet = true;
        if (u.search) { part.input.search.set_value(u.search); part.filter(); }
        if (u.agents === "custom") part.view = "custom";
        else if (u.agents !== "list") part.pick(part.known(u.agents), cx);
        cx.notify();
      }
      if (u.add && this.pickSet && !this.addSet && part.needs?.items && !part.needs.loading) {
        this.addSet = true;
        part.add(cx, "acp:" + u.agents, ["add", u.agents], part.needs);
      }
      if (!u.local && u.then === "stop" && part.busy?.now) part.stop(cx);
      const first = part.added("acp:" + u.agents)?.options?.models?.[0]?.id;
      if (["use", "model"].includes(u.then) && this.addSet && !part.busy && !this.useSet) {
        this.useSet = true;
        if (first) part.model = { key: "acp:" + u.agents, id: first };
        if (u.then === "use") part.useHere(cx, "acp:" + u.agents, first);
        cx.notify();
      }
    }
    if (this.part === "main") {
      this.syncPage(cx);
      const tickets = this.board;
      if (u.real && this.board) {
        cli.path = null;
        if (!this.flowSet) this.showFlow(this.workflows, this.flowSet = u, null, cx);
        return;
      }
      if (u.view === "team" && this.board) {
        const team = this.team;
        if (!team?.team || this.teamSet) return;
        this.teamSet = true;
        if (u.teammate === "new") team.startForm({}, cx);
        else if (u.teammate === "lead") team.startForm({ lead: true }, cx);
        else if (u.teammate) team.startForm({ member: team.members.find(m => m.id === u.teammate) }, cx);
        if (u.import) cx.spawn(async cx => { await team.loadOthers(cx); team.startImport(cx); });
        if (u.picture) team.useImage([u.picture], cx);
        if (u.menu) openMenu(team, u.menu.startsWith("team-") ? u.menu : "team-menu-" + u.menu, cx);
        if (u.popover) openPopover(team, u.popover, cx);
        if (u.scroll) cx.timer.after(600, cx => { team.form?.scroll.scroll_to_bottom?.(); cx.notify(); });
        return;
      }
      if (u.view === "a2a" && this.board) {
        const { a2a } = this;
        if (!a2a?.list || this.a2aSet) return;
        this.a2aSet = true;
        if (u.connection?.startsWith("new:")) a2a.startForm(u.connection.slice(4), cx);
        else if (u.connection) a2a.openOne(a2a.list.find(row => row.id === u.connection || row.provider === u.connection).id, cx);
        if (u.mode === "add") a2a.adding = true;
        if (["channels", "people"].includes(u.mode)) a2a.startPick(u.mode, cx);
        if (u.mode === "token") a2a.startForm(a2a.entry().provider, cx, a2a.entry());
        if (u.mode === "work") a2a.setMode(cx, "work");
        if (["more", "remove"].includes(u.mode)) a2a.more = true;
        if (u.mode === "check") a2a.check(cx, a2a.openId); // what the page says after Check now
        if (u.mode === "remove") a2a.removing = true;
        if (["talk", "forget", "files", "picture"].includes(u.mode)) a2a.openTalk(u.talk ?? [...a2a.data.items].find(([, item]) => !u.connection || item.connection === a2a.openId)[0], cx);
        if (u.mode === "files") for (const m of a2a.talk.messages) for (const file of [...m.files, ...m.forward?.files ?? []]) if (file.ref && file.what !== "other") openFile(a2a, a2a.talkId, file, a2a.act(a2a.talk), cx);
        if (u.mode === "picture") cx.spawn(async cx => {
          while (!a2a.a2aImages?.get(a2a.talkId)?.rows) await cx.sleep(100);
          a2a.enlarge(a2a.a2aImages.get(a2a.talkId).rows.map(row => ({ ...row, src: pictureAt(a2a.root, row.path) })), u.at ?? 0, cx);
          a2a.shown.full = u.full === true;
          cx.notify();
        });
        if (u.mode === "forget") a2a.forgetting = true;
        if (u.on != null) cx.timer.after(600, cx => { a2a.scroll.scroll_to_item(u.on); cx.notify(); }); // a row of the page
        cx.notify();
        return;
      }
      if (u.view === "chat" && this.board) {
        if (!this.chat.chats || this.chatSet) return;
        this.chatSet = true;
        const chat = u.chat && this.chat.chats.find(c => c.id === u.chat);
        if (chat) this.chat.select(chat, cx);
        if (u.mode === "invite") { openMenu(this.chat, "chat-invite", cx); cx.spawn(cx => this.chat.loadAgents(cx)); }
        else if (u.mode === "question" || u.mode === "poll") this.chat.setKind(u.mode, cx);
        else if (u.mode && !["why", "keys"].includes(u.mode)) this.chat.setMode(u.mode, cx);
        if (u.on) cx.spawn(async cx => {
          // A covered window is drawn for a picture only, and a message can take the keyboard once it is drawn.
          for (let i = 0; i < 100 && !this.chat.directorFocus.get("chat-log"); i++) await cx.sleep(100);
          if (u.mode === "keys") { this.chat.log.cursor = u.on; this.chat.directorFocus.get("chat-log")?.focus(); }
          else this.chat.over = u.on;
          if (u.mode === "why") this.chat.mark(this.chat.log.items[u.on - 1], "disagree", cx);
          if (u.details) this.chat.log.unfolded.add(u.on);
          cx.notify();
        });
        if (u.type) { this.chat.composer.focus(); this.chat.composer.set_value(u.type); this.chat.composer.set_selected_range({ start: u.type.length, end: u.type.length }); this.chat.typed(u.type, cx); if (u.send) this.chat.send(cx); }
        return;
      }
      if (!tickets?.items) return;
      if (u.popover && !this.popoverSet) { this.popoverSet = true; openPopover(this, u.popover, cx); } // of the bar, such as director-autonomy
      if (u.view === "decisions") {
        if (!this.decisionSet) {
          this.decisionSet = true;
          this.showDecision(tickets.decisions.find(d => d.id === u.decision || d.linked_tickets.includes(u.decision))?.id, cx);
          if (u.mode === "new") this.decisions.newForm(cx);
          else if (u.mode) this.decisions.setMode(u.mode, cx);
        }
        return;
      }
      const boardView = u.board == null ? null : u.board ? "board" : "list"; // the page's own Board | List
      if (boardView && tickets.view.boardView !== boardView) tickets.setView({ boardView }, cx);
      if (u.showDone && !this.doneSet) { this.doneSet = true; tickets.setView({ view: "all" }, cx); }
      // Besides the saved view, --set takes what only the keyboard or a click reaches: { keys: ["down", "x"], search, menu, popover, peek: "T-11" }.
      if (u.set && !this.viewSet) {
        this.viewSet = true;
        const { keys = [], search, menu, popover, peek, ...view } = u.set;
        tickets.setView(view, cx);
        cx.timer.after(400, cx => {
          for (const key of keys) (this.keys ?? tickets.keys).key({ key: key.replace(/^shift-/, ""), keystroke: key, key_char: key.length === 1 ? key : null,
            modifiers: { shift: key.startsWith("shift-") } }, { ...menuContext(cx), stop_propagation() {} });
          if (search != null) { tickets.pageKeys()["/"](cx); tickets.directorInputs.get("tickets-search").set_value(search); tickets.search = search; }
          if (menu) openMenu(tickets, menu, cx);
          if (peek) tickets.peekTicket(peek, cx);
          if (popover) openPopover(tickets, popover, cx);
          cx.notify();
        });
      }
      if (u.form !== undefined && !this.formSet) {
        this.formSet = true;
        tickets.startForm(u.form ? tickets.items.find((item) => item.id === u.form) : null, cx);
      }
      return;
    }
    if (this.part === "files" && this.sub) {
      if (!this.sub.showTickets) this.sub.switchTab("tickets", cx);
      const tickets = this.sub.tickets;
      if (!tickets?.items) return;
      if (u.board != null && tickets.view.board !== u.board) tickets.setView({ board: u.board }, cx);
      if (u.showDone != null && tickets.view.showDone !== u.showDone) tickets.setView({ showDone: u.showDone }, cx);
      if (u.set && !this.viewSet) { this.viewSet = true; tickets.setView(u.set, cx); }
      if (u.form !== undefined && !this.formSet) {
        this.formSet = true;
        tickets.startForm(u.form ? tickets.items.find((item) => item.id === u.form) : null, cx);
      }
    }
  }

  render(cx) {
    if (this.flows) return v_flex().size_full().child(this.flows.render(directorTheme(cx), cx));
    return this.gallery ? this.gallery.render(cx) : this.opener ? div() : super.render(cx);
  }
}

const menuContext = cx => ({ notify: () => cx.notify(), timer: cx.timer, spawn: fn => cx.spawn(fn), focus_handle: () => cx.focus_handle(), write_to_clipboard() {} });
const PAGES = [["icons", "Icons"], ["controls", "Controls"], ["rows", "Rows"], ["cards", "Cards"], ["property", "Properties"], ["older", "Older"]];
const STATUSES = ["review", "doing", "blocked", "todo", "backlog", "done", "canceled"];
const LABELS = [{ name: "backend", color: "#5B8DEF" }, { name: "checkout", color: "#2FA084" }, { name: "design", color: "#D4568C" }];
const TITLES = ["Refactor session handling into an auth service with refresh-token rotation", "Export invoices as CSV", "Paginate the orders page",
  "Sweep the docs for outdated API examples", "Rate-limit the public API", "Upgrade to Node 24", "Translate checkout into French and German"];
// 1,000 tickets, the same ones each time.
const TICKETS = Array.from({ length: 1000 }, (_, i) => ({ id: "T-" + (1000 - i), title: TITLES[i % TITLES.length], status: STATUSES[Math.floor(i / 9) % 7],
  pct: i * 15 % 105, priority: ["now", "high", null, "medium", "low", null, null][i % 7], label: LABELS[i % 5], who: ["Sam", "Mia", "Noa"][i % 3],
  estimate: [45, 30, 0, 15, 60][i % 5], age: ["5 min ago", "2 h ago", "Dec 8"][i % 3], waits: i === 4 }));

// Every component of the design system in every state: scripts/ui-sandbox open gallery [--accent HEX] [--width PX] [--set JSON].
// The JSON: { page, open, commands, popover, toast, scroll, keys: ["down", ...], reduce }.
class Gallery {
  constructor(start, cx) {
    Object.assign(this, { start, page: start.set?.page || "icons", reduce: Boolean(start.set?.reduce), folded: new Set(), view: "open", status: "doing",
      priority: "high", labels: new Set(["backend"]), autonomy: "ask", on: true, checks: true, draws: 0 });
    if (start.accent != null) setShared(accentKey, start.accent);
    initControls(this, cx, [], true);
    createInput(this, "name", { value: "acme-shop", placeholder: "Name" });
    createInput(this, "find", { placeholder: "Search tickets" });
    createInput(this, "bad", { value: "0", placeholder: "Limit" });
    createInput(this, "about", { value: "Move the cookie and session code into one service.\nKeep the public API.", rows: [3, 8] });
    this.list = createList(this, "tickets");
    createList(this, "short");
    this.log = [];
    this.keys = keyRouter(this, cx, { list: () => this.page === "rows" ? this.list : null, page: () => ({
      s: cx => openMenu(this, "status-at", cx, { back: this.keys.handle }), c: cx => showToast(this, cx, { text: "T-27 created", action: { label: "Open", run() {} } }) }),
      global: () => ({ "mod-k": cx => openCommands(this, cx, { back: this.keys.handle }), ...Object.fromEntries(PAGES.map(([id, name], i) => ["g " + (i + 1), cx => this.go(id, cx)])) }) });
    cx.timer.after(300, cx => { this.keys.focus(); this.begin(cx); });
  }
  go(page, cx) { this.page = page; cx.notify(); }
  // States that only a click or a key reaches.
  begin(cx) {
    const set = this.start.set || {};
    for (const key of set.keys || []) this.keys.key({ key, keystroke: key, modifiers: {} }, { stop_propagation() {}, notify() {}, timer: cx.timer, focus_handle: () => cx.focus_handle() });
    if (set.scroll) this.list.scroll.scroll_to_item(set.scroll);
    if (set.open) openMenu(this, set.open, cx);
    if (set.popover) openPopover(this, set.popover, cx);
    if (set.commands) openCommands(this, cx);
    if (set.toast) showToast(this, cx, { text: "T-6 moved to Review", action: { label: "Undo", run() {} } });
    if (set.focus) this.directorFocus.get(set.focus)?.focus();
    cx.notify();
  }
  render(cx) {
    const t = directorTheme(cx, this.reduce), width = window.viewport_size().width / (settings().zoom || 1) * (this.start.width ? 0 : 0.96) + (this.start.width || 0);
    this.narrow = width < 640;
    const body = { icons: this.icons, controls: this.controls, rows: this.rows, cards: this.cards, property: this.properties, older: this.older }[this.page].call(this, t);
    const root = this.keys.root(v_flex().id("gallery").relative().size_full().bg(t.panel).text_color(t.text).font_family(t.type.ui).overflow_hidden())
      .child(line(4).flex_none().h(size.viewHeader).px(12).border_b_1().border_color(t.divider)
        .child(segmented(t, this, "pages", { label: "Page", value: this.page, options: PAGES.map(([value, label]) => ({ value, label })), onChange: (page, cx) => this.go(page, cx) }))
        .child(div().flex_1())
        .when(!this.narrow, el => el.child(button(t, this, "motion", this.reduce ? "Reduced motion" : "Motion on", (_, cx) => { this.reduce = !this.reduce; cx.notify(); }, "ghost")))
        .child(iconButton(t, this, "close", uiIcon(t, "close", 14), "Close", () => closeOverlay(props().overlay))))
      .child(this.page === "rows" ? body : v_flex().id("gallery-scroll").flex_1().min_h(0).overflow_y_scroll().p(this.narrow ? 16 : 24).gap(20).child(body))
      .child(toastLayer(t, this)).child(this.keys.hint(t))
      .child(commandMenu(t, this, { commands: () => this.commands() }));
    syncControls(this, cx);
    return root;
  }
  commands() {
    const run = () => {};
    return [{ id: "status", label: "Set status", icon: "board", section: "This ticket", keys: "s", items: () => this.statuses() }, { id: "new", label: "New ticket", icon: "plus", section: "Create", keys: "c", run },
      ...[["overview", "Overview", "g o"], ["board", "Board", "g b"], ["team", "Team", "g t"], ["settings", "Settings", "g s"]].map(([icon, label, keys]) => ({ id: "go-" + icon, label, icon, section: "Go to", keys, run })),
      { id: "restart", label: "Restart lead", icon: "lead", section: "Lead", run }, { id: "away", label: "I'm away", icon: "moon", section: "Lead", run },
      ...TICKETS.slice(0, 30).map(ticket => ({ id: ticket.id, label: `${ticket.id} ${ticket.title}`, icon: t => statusIcon(t, ticket.status, { pct: ticket.pct }), section: "Tickets", typed: true, run }))];
  }
  statuses() {
    return STATUSES.map(id => ({ id, label: statusName(id), icon: t => statusIcon(t, id, { pct: 60 }), checked: this.status === id }));
  }
  part(t, title, ...children) {
    return v_flex().gap(12).child(text(t, title, "section", t.text).font_semibold()).children(children);
  }
  wrap(...children) { return h_flex().flex_wrap().items_center().gap(12).children(children); }
  icons(t) {
    const named = (icon, name) => line(8).w(this.narrow ? 150 : 170).h(24).child(icon).child(text(t, name, "small", t.secondary));
    const big = name => line(12).child(statusIcon(t, name, { pct: 60, size: 28 })).child(statusIcon(t, name, { pct: 60 }));
    return v_flex().gap(24)
      .child(this.part(t, "Status", this.wrap(...["decision", "backlog", "todo", "doing", "blocked", "review", "done", "canceled"].map(id => named(statusIcon(t, id, { pct: 60 }), statusName(id))),
        named(statusIcon(t, "doing", { paused: true }), "Paused"))))
      .child(this.part(t, "Progress", this.wrap(...[null, 5, 25, 40, 50, 60, 75, 90, 100].map(pct => line(4).w(56).child(statusIcon(t, "doing", { pct })).child(text(t, pct == null ? "none" : pct + "%", "small", t.muted))))))
      .child(this.part(t, "Sessions", this.wrap(...["working", "starting", "waiting", "external", "review", "idle", "queued", "stopped", "disconnected", "error", "quota", "warning"].map(id => named(statusIcon(t, id), statusName(id))))))
      .child(this.part(t, "Gauge", this.wrap(...[3, 12, 34, 50, 75, 90, 100].map(pct => line(4).w(56).child(gaugeIcon(t, pct)).child(text(t, pct + "%", "small", t.muted))))))
      .child(this.part(t, "Priority", this.wrap(...["now", "high", "medium", "low", null].map(id => named(priorityIcon(t, id), priorityName(id))))))
      .child(this.part(t, "Modes of Autonomy", this.wrap(...[...INTEGRATIONS, ...DECISION_PRESETS, decisionLevel({ decisions: { conflicts: true } })].map(mode => named(modeIcon(t, mode), mode.label)))))
      .child(this.part(t, "Large", this.wrap(...["decision", "backlog", "todo", "doing", "blocked", "review", "done", "canceled", "disconnected", "error"].map(big)),
        this.wrap(...["now", "high", "medium", "low", null].map(id => priorityIcon(t, id, 32)))))
      .child(this.part(t, "Interface", this.wrap(...["overview", "board", "list", "chat", "team", "workflow", "settings", "search", "filter", "display", "comment", "invite", "link", "chevron-right", "chevron-down",
        "check", "more", "label", "back", "external", "play", "pause", "note", "plus", "close", "clock", "branch", "folder", "file", "lead", "fast-forward", "shield", "moon", "panel", "ask", "thumb-up", "thumb-down", "eye", "reply", "poll"].map(name => named(uiIcon(t, name), name)))));
  }
  controls(t) {
    const go = (_, cx) => cx.notify(), field = el => div().w(200).child(el);
    const autonomy = value => segmented(t, this, "autonomy", { label: "Integration", value: this.autonomy, options: [{ value: "local", label: "Local" }, { value: "ask", label: "Ask" }, { value: "auto", label: "Auto push" }],
      onChange: value => { this.autonomy = value; } });
    return v_flex().gap(24)
      .child(this.part(t, "Buttons", this.wrap(button(t, this, "b1", "New ticket", go, "primary", uiIcon(t, "plus", 14, t.ink)), button(t, this, "b2", "Open ticket", go), button(t, this, "b3", "Cancel", go, "ghost"),
        button(t, this, "b4", "Remove", go, "danger"), button(t, this, "b5", "Remove Mia", go, "danger-solid"), button(t, this, "b6", "Disabled", null), button(t, this, "b7", "Send answer", go, "primary", null, { loading: true }),
        button(t, this, "b8", "Import", go, "secondary", uiIcon(t, "external", 14), { loading: true })),
        this.wrap(smallButton(t, this, "b9", "Retry", go), smallButton(t, this, "b10", "Undo", go, "ghost"), iconButton(t, this, "b11", uiIcon(t, "filter"), "Filter", go), iconButton(t, this, "b12", uiIcon(t, "display"), "Display", go, { active: true }),
          iconButton(t, this, "b13", uiIcon(t, "more", 14), "More", go, { small: true }), keycap(t, "mod-k"), keycap(t, "g b"), keycap(t, "shift-f"), keycap(t, "escape"))))
      .child(this.part(t, "Choices", this.wrap(autonomy(), segmented(t, this, "layout", { label: "Layout", value: this.view, options: [{ value: "open", label: "List", icon: "list" }, { value: "board", label: "Board", icon: "board" }],
        onChange: value => { this.view = value; } }), segmented(t, this, "off", { label: "Files", value: "a", disabled: true, options: [{ value: "a", label: "Changed" }, { value: "b", label: "All" }], onChange() {} })),
        this.wrap(checkbox(t, this, "c1", { label: "Show empty groups", checked: this.checks, onChange: value => { this.checks = value; } }), checkbox(t, this, "c2", { label: "Estimate", checked: false, onChange() {} }),
          toggle(t, "t1", "Wake on events", this.on, value => { this.on = value; }), toggle(t, "t2", "Follow GitHub CI", false, () => {}), toggle(t, "t3", "Not available", true, () => {}, true))))
      .child(this.part(t, "Fields", this.wrap(field(input(t, this, "name", { label: "Name" })), field(input(t, this, "find", { label: "Search", icon: "search" })), field(input(t, this, "bad", { label: "Limit", error: true })),
        select(t, this, "model", { label: "Model", value: "opus", items: [{ id: "opus", label: "Opus 5.5", hint: "Default" }, { id: "sonnet", label: "Sonnet 5.5" }], onPick() {} })),
        div().w_full().max_w(420).child(textarea(t, this, "about", { label: "Description" }))))
      .child(this.part(t, "Menus", this.wrap(
        menu(t, this, "status-menu", { label: "Status", trigger: (toggle, open) => button(t, this, "status-menu", "Status", toggle, "secondary", statusIcon(t, this.status, { pct: 60 })).when(open, el => el.bg(t.selected)), items: () => this.statuses(), onPick: item => { this.status = item.id; } }),
        menu(t, this, "more-menu", { label: "Ticket actions", trigger: toggle => iconButton(t, this, "more-menu", uiIcon(t, "more"), "Ticket actions", toggle), items: [{ id: "open", label: "Open", icon: "external", keys: "enter", run() {} },
          { id: "status", label: "Set status", icon: "board", keys: "s", items: () => this.statuses() }, { id: "copy", label: "Copy ID", icon: "link", hint: "T-6", run() {} }, { id: "term", label: "Open dev terminal", icon: "panel", disabled: true, tip: "The dev has stopped" }, "-",
          { id: "cancel", label: "Cancel ticket", icon: "close", danger: true, run() {} }] }),
        menu(t, this, "depends", { label: "Depends on", multi: true, trigger: toggle => button(t, this, "depends", "Depends on", toggle), items: () => TICKETS.slice(0, 150).map(ticket => ({ id: ticket.id, label: ticket.title, hint: ticket.id,
          icon: t => statusIcon(t, ticket.status, { pct: ticket.pct }), checked: this.labels.has(ticket.id) })), onPick: item => { this.labels.delete(item.id) || this.labels.add(item.id); } }),
        menu(t, this, "loading", { label: "Models", loading: true, trigger: toggle => button(t, this, "loading", "Loading", toggle), items: [] }),
        menu(t, this, "failed", { label: "Models", error: "Cannot read the models.", onRetry() {}, trigger: toggle => button(t, this, "failed", "Error", toggle), items: [] }),
        popover(t, this, "display", { label: "Display options", trigger: toggle => button(t, this, "display", "Display", toggle), content: () => v_flex().gap(12)
          .child(line().justify_between().child(text(t, "Group by", "control", t.secondary)).child(select(t, this, "group", { label: "Group by", width: 140, value: "status", items: [{ id: "status", label: "Status" }, { id: "owner", label: "Owner" }], onPick() {} })))
          .child(line().justify_between().child(text(t, "Show empty groups", "control", t.secondary)).child(toggle(t, "empty", "Show empty groups", this.checks, value => { this.checks = value; }, false, true))) }),
        button(t, this, "commands", "Command menu", (_, cx) => openCommands(this, cx)), button(t, this, "toast", "Toast", (_, cx) => showToast(this, cx, { text: "T-6 moved to Review", action: { label: "Undo", run() {} } })))));
  }
  cells(t, ticket) {
    const waits = ticket.waits && !["done", "canceled"].includes(ticket.status);
    return [cell(16, "center").when(ticket.priority, el => el.child(priorityIcon(t, ticket.priority))), cell(48).child(rowText(t, ticket.id)),
      cell(16, "center").child(statusIcon(t, waits ? "decision" : ticket.status, { pct: ticket.pct })), rowTitle(t, ticket.title),
      !this.narrow && ticket.label && labelChip(t, ticket.label), !this.narrow && cell(64, "right").child(rowText(t, ticket.estimate ? ticket.estimate + " min" : "")),
      !this.narrow && cell(72, "right").child(rowText(t, ticket.age)), cell(24, "right").child(avatar(t, { name: ticket.who }, 20))];
  }
  rows(t) {
    const items = STATUSES.flatMap(status => {
      const mine = TICKETS.filter(ticket => ticket.status === status), open = !this.folded.has(status);
      return [{ group: status, label: statusName(status), icon: t => statusIcon(t, status, { pct: 60 }), count: mine.length, open }, ...open ? mine : []];
    });
    return v_flex().flex_1().min_h(0).pt(8).child(rowList(t, this, "tickets", { items, label: "Tickets", checks: true, onOpen: id => { this.opened = id; },
      row: ticket => { this.draws++; return this.cells(t, ticket); }, onToggle: (group, cx) => { this.folded.delete(group) || this.folded.add(group); cx.notify(); }, onAdd() {},
      menus: [menu(t, this, "status-at", { label: "Status", items: () => this.statuses(), onPick: item => { this.status = item.id; } })] }));
  }
  cards(t) {
    const ticketCard = (ticket, state = {}) => {
      const [first, second] = titleLines(ticket.title, 210, type.control);
      return card(t, this, "card-" + ticket.id, { ...state, label: ticket.title, onOpen() {} }).w(272)
        .child(line().child(rowText(t, ticket.id).flex_1()).child(avatar(t, { name: ticket.who }, 18)))
        .child(line().items_start().child(div().flex_none().pt(2).child(statusIcon(t, state.waits ? "decision" : ticket.status, { pct: 60, paused: state.paused })))
          .child(v_flex().flex_1().min_w(0).child(rowTitle(t, first, state.paused ? t.muted : t.text)).when(second, el => el.child(rowTitle(t, second, state.paused ? t.muted : t.text)))))
        .when(state.waits, el => el.child(rowText(t, "Needs your answer", t.action))).when(ticket.status === "blocked", el => el.child(rowText(t, "Needs the CI image update", t.attention)))
        .child(line().h(20).when(ticket.priority, el => el.child(priorityIcon(t, ticket.priority))).when(ticket.label, el => el.child(labelChip(t, ticket.label)))
          .child(line(4).child(uiIcon(t, "comment", 14, t.muted)).child(rowText(t, "3"))).child(rowText(t, "45 min")));
    };
    const pick = (i, status) => ({ ...TICKETS[i], status });
    return h_flex().flex_wrap().items_start().gap(8).child(v_flex().p(4).gap(8).rounded(radius.card).bg(t.backdrop)
      .child(line().h(size.filterBar).px(8).child(statusIcon(t, "doing", { pct: 60 })).child(text(t, "Doing", "control").font_medium()).child(text(t, "5", "small", t.muted)))
      .child(ticketCard(pick(0, "doing"))).child(ticketCard(pick(1, "review"), { waits: true })).child(ticketCard(pick(2, "todo"))))
      .child(v_flex().p(4).gap(8).rounded(radius.card).bg(t.backdrop).child(ticketCard(pick(5, "blocked"))).child(ticketCard(pick(3, "todo"), { active: true }))
        .child(ticketCard(pick(4, "backlog"), { checked: true })).child(ticketCard(pick(6, "doing"), { paused: true })));
  }
  properties(t) {
    const prop = (id, options) => propertyRow(t, this, "p-" + id, options);
    return h_flex().flex_wrap().items_start().gap(32)
      .child(v_flex().w(size.properties).gap(2)
        .child(prop("status", { label: "Status", icon: t => statusIcon(t, this.status, { pct: 60 }), value: statusName(this.status), keys: "s", items: () => this.statuses(), onPick: item => { this.status = item.id; } }))
        .child(prop("priority", { label: "Priority", icon: t => priorityIcon(t, this.priority), value: priorityName(this.priority), keys: "p", onPick: item => { this.priority = item.id; },
          items: ["now", "high", "medium", "low", null].map(id => ({ id, label: priorityName(id), icon: t => priorityIcon(t, id), checked: id === this.priority })) }))
        .child(prop("owner", { label: "Owner", icon: t => avatar(t, { name: "Sam" }, 18), value: "Sam", onOpen() {} }))
        .child(prop("labels", { label: "Labels", value: line(6).flex_wrap().children(LABELS.map(label => labelChip(t, label))), onOpen() {} }))
        .child(prop("estimate", { label: "Estimate", icon: "clock", empty: "Set estimate", onOpen() {} }))
        .child(prop("depends", { label: "Depends on", icon: "link", empty: "Add ticket", onOpen() {} })))
      .child(v_flex().w_full().max_w(560).gap(24)
        .child(settingGroup(t, "Tech lead", [
          settingRow(t, { label: "Integration", hint: "Ask before each push to the main branch.", narrow: this.narrow, saved: true, control: segmented(t, this, "s-int", { label: "Integration", value: this.autonomy, options: [{ value: "local", label: "Local" }, { value: "ask", label: "Ask" }, { value: "auto", label: "Auto push" }], onChange: value => { this.autonomy = value; } }) }),
          settingRow(t, { label: "Model", narrow: this.narrow, control: select(t, this, "s-model", { label: "Model", value: "opus", items: [{ id: "opus", label: "Opus 5.5" }, { id: "sonnet", label: "Sonnet 5.5" }], onPick() {} }) }),
          settingRow(t, { label: "Wake on events", hint: "The lead reads new events by itself.", error: "Cannot save. The file changed elsewhere.", control: toggle(t, "s-wake", "Wake on events", this.on, value => { this.on = value; }, false, true) })]))
        .child(emptyState(t, { icon: "board", title: "No tickets yet", text: "Tell your lead what to build, or create one.", action: button(t, this, "e-new", "New ticket", () => {}, "primary"), keys: "c" })));
  }
  older(t) {
    return v_flex().gap(16)
      .child(card(t, true).child(line(12).child(badge(t, "Default")).child(data(t, "T-11")).child(div().flex_1().text_size(type.body).child("Export invoices as CSV"))
        .child(data(t, "65%").text_color(t.working))).child(progressBar(t, 65)));
  }
}
