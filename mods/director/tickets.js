/*
 * The tickets of a project: reading them, and the state of every view that shows them. The Board and the List are drawn in
 * ticket-board.js, the top of their page in ticket-toolbar.js, what one can do to a ticket in ticket-actions.js, the open ticket
 * in ticket-page.js. Reading, sorting and saving are in ticket-model.js.
 * Keep one new TicketsPart(root, { layout: "board" }) per bar. Files uses
 * layout: "panel" (default). Files supplies the rows, this part the list, menus and open ticket. root is the project's absolute main checkout or local folder.
 * layout: "dialog" is New ticket alone, in an overlay.
 * render(t, live, cx) returns the full tab, or a flex child for Files while its form is set. Pass the Director palette and
 * a Map of live devs keyed by full slug from TicketsPart.liveDevs().
 * Call poll(cx) on mount and every 500 ms while visible (checks the files every 2 s, see readBoard in ticket-model.js).
 * Notify on dev changes, defer project switches during edits and call close() on Board teardown.
 * The tab's key router asks pageKeys(), pageList() and pageDialog(), and its command menu pageCommands().
 */
import { div } from "gpui-kit";
import { v_flex, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { terminals } from "herdr";
import { commandMenu, createList, initControls, keyRouter, menuOpen, openCommands, openMenu, releaseControls, rowList, showToast, syncControls, terminalBack, toastLayer } from "./components.js";
import { radius } from "./director.js";
import { readTeam, teammate } from "./team.js";
import { OWNERS, STATUSES, blockedReason, canUndo, ciBadge, closed, decisionCount, devNumber, expectsDev, forgetChanges, investigationReview, leaveChanges, listTickets, liveDevs, matchDev, message, readBoard, reportActions, savedChanges, sortTickets, takeChanges, termState, ticketCommand, ticketQueue } from "./ticket-model.js";
import { readView, viewOf } from "./ticket-filters.js";
import { MORE, askingNow, confirmChange, openActions, ticketMenus } from "./ticket-actions.js";
import { boardCommands, boardDialog, boardKeys, presets, setupSearch } from "./ticket-toolbar.js";
import { boardPage, boardShows, cancelDrag, followDrag, placeOf, readyColumns } from "./ticket-board.js";
import { closePage, commitEdit, currentTicket, editTicket, leaveTexts, openPage, pageDirty, pageKeys, pageTexts, readCurrent, ticketSheet } from "./ticket-page.js";
import { checkOffer, closeDraft, draftDirty, draftForm, draftKeys, draftText, keepDraft, openDraft } from "./new-ticket.js";
import { dateTime } from "./terms.js";
const POLL_MS = 2000;
const REASON_RETRY_MS = 10000;
const DEV_START_MS = 2 * 60 * 1000;

export class TicketsPart {
  static decisionCount(decisions) { return decisionCount(decisions); }
  static ciBadge(t, ticket, location) { return ciBadge(t, ticket, location); }

  // A report survives worktree cleanup and remains reviewable while its dev waits for another brief.
  static addInvestigations(cards, tickets) {
    const reports = tickets.filter(item => investigationReview(item) && /^T-\d+$/.test(item.id));
    if (!reports.length) return;
    const ids = new Set(reports.map(item => item.id));
    cards.reviews = cards.reviews.filter(item => !ids.has(item.id)).concat(reports);
  }
  static reportActions(t, host, root, ticket, onDone, disabled, view) { return reportActions(t, host, root, ticket, onDone, disabled, view); }
  static liveDevs(root, devs, statusOf) { return liveDevs(root, devs, statusOf); }
  static matchDev(ticket, live) { return matchDev(ticket, live); }

  static devSig(devs) {
    return JSON.stringify(devs.map(d => [d.address, d.name, d.created_ms, termState(d),
      d.cwd || d.foreground?.cwd, d.labels?.["director.project"], d.labels?.["director.slug"],
      d.labels?.["director.instance"], d.labels?.["director.engine"], d.labels?.["director.number"], d.labels?.["director.task"], d.labels?.["director.member"]]));
  }
  static devNumber(value) { return devNumber(value); }
  // ticket-model.js asks the view: the page of the team imports the shell, which imports ticket-model.js.
  teammate(id) { return teammate(this.teamRoot, id); }

  // owner: the Herdr view this part is drawn in.
  constructor(root, { layout = "panel", owner } = {}) {
    this.root = this.teamRoot = root;
    this.owner = owner;
    this.layout = layout;
    this.path = `${root}/.director/tickets.json`;
    this.viewKey = `director.tickets.view.${root}`;
    this.view = readView(this.viewKey);
    this.bindings = new Map();
    this.columnScrolls = new Map();
    this.reasons = new Map();
    this.reasonRetryAt = 0;
  }

  binding(ticket) {
    let binding = this.bindings.get(ticket.id);
    if (!binding || binding.dev !== ticket.dev || binding.instance !== ticket.dev_instance) {
      binding = { dev: ticket.dev, instance: ticket.dev_instance };
      this.bindings.set(ticket.id, binding);
    }
    return binding;
  }

  starting(ticket) {
    if (!expectsDev(ticket)) return false;
    const binding = this.binding(ticket);
    if (binding.seen) return false;
    const at = Date.parse(binding.at ?? ticket.created_at), now = Date.now();
    if (!(at <= now && now < at + DEV_START_MS)) return false;
    this.nextDevDeadline = Math.min(this.nextDevDeadline, at + DEV_START_MS);
    return true;
  }

  async readBindings(items) {
    const live = liveDevs(this.root, terminals());
    const open = new Set(items.filter(t => t.dev && !closed(t.status)).map(t => t.id));
    for (const id of this.bindings.keys()) if (!open.has(id)) this.bindings.delete(id);
    for (const ticket of items) {
      if (!open.has(ticket.id)) continue;
      const binding = this.binding(ticket);
      if (matchDev(ticket, live)) binding.seen = true;
      if (!expectsDev(ticket) || binding.seen || binding.at) continue;
      // Board omits history. Only a recent change could include a new binding.
      // Read that ticket once per binding, never time startup from the edit.
      if (ticket.created_at === ticket.updated_at || Date.parse(ticket.updated_at) <= Date.now() - DEV_START_MS) {
        binding.at = ticket.created_at;
        continue;
      }
      const full = await this.readTicket(ticket.id).catch(() => null);
      if (full?.dev !== ticket.dev || full.dev_instance !== ticket.dev_instance || !Array.isArray(full.history)) continue;
      const change = [...full.history].reverse().find(e => e?.field === "dev");
      binding.at = change?.to === ticket.dev ? change.at : ticket.created_at;
    }
  }

  // Never edit from a snapshot that can no longer be read. An open draft waits for the next good read.
  get locked() {
    return this.error ? "Wait until tickets can be read again"
      : this.form || this.prompt || this.saving ? "Finish editing the current ticket first" : null;
  }
  // What keeps the project from changing under the user: typed text on the Board, any open ticket in the side panel.
  get form() {
    const open = this.layout !== "board" || pageDirty(this) || draftDirty(this);
    return !open ? null : this.draft ? { ticket: null } : this.current ? { ticket: currentTicket(this) ?? { id: this.current.id } } : null;
  }

  get texts() { return [...pageTexts(this), ...(this.draft ? [[this.root + "\nnew", draftText(this)]] : [])]; }
  nameOf(id) { return [id, this.byId?.get(id)?.title].filter(Boolean).join(" "); }

  setView(changes, cx) {
    this.move = this.drag = null;
    // Files and Board can be open at once. Preserve the other view's latest preferences, but only a click changes a Board's page.
    this.view = viewOf({ ...readView(this.viewKey), ...(this.layout === "board" && { boardView: this.view.boardView, layout: this.view.layout }), ...changes });
    localStorage.setItem(this.viewKey, JSON.stringify(this.view));
    this.readyColumns();
    cx.notify();
  }
  fold(key, cx) {
    const { folded } = this.view;
    this.setView({ folded: folded.includes(key) ? folded.filter(k => k !== key) : [...folded, key] }, cx);
  }
  hideColumn(key, hide, cx) {
    const { hiddenColumns } = this.view;
    this.setView({ hiddenColumns: hide ? [...hiddenColumns, key] : hiddenColumns.filter(k => k !== key) }, cx);
  }

  // From another page back to the Board or the List, whichever was used last.
  showTickets(cx) {
    this.setView({ boardView: this.view.layout }, cx);
  }

  // ── The Board page: its keys, and what an action is for ──
  get onTickets() { return this.layout === "board" && ["board", "list"].includes(this.view.boardView); }
  get ticketView() { return this.search?.trim() ? { ...this.view, view: "all" } : this.view; }
  get allDone() {
    return this.layout === "board" ? this.view.boardView === "decisions" || this.onTickets && this.ticketView.view === "all" : this.view.showDone;
  }
  // A question about a change, open on a ticket. See requestChange in ticket-actions.js.
  get prompt() { return askingNow(this); }
  pageKeys() {
    if (this.layout === "panel" && !this.current) {
      if (this.locked) return {};
      const { s, p, a, l, m } = boardKeys(this);
      const actions = cx => openActions(this, cx);
      return { s, p, a, l, m, "shift-f10": actions, menu: actions };
    }
    if (!this.current) return this.onTickets ? boardKeys(this) : {};
    return this.current.peek ? { ...boardKeys(this), ...pageKeys(this) } : pageKeys(this);
  }
  pageList() { return this.onTickets && this.file?.length && (!this.current || this.current.peek) ? this.list : null; }
  pageDialog() { return boardDialog(this); }
  pageCommands() { return this.onTickets && this.items ? boardCommands(this) : []; }
  targetIds() { return this.current ? [this.current.id] : this.list?.targets() ?? []; }
  readyColumns() { if (this.layout === "board" && this.list) readyColumns(this, () => VirtualListScrollHandle.new()); }
  cancelDrag(cx) { cancelDrag(this, cx); }

  openTicket(id, cx, options) {
    if (this.layout === "board" && !this.onTickets) this.showTickets(cx);
    if (this.draft) closeDraft(this, cx);
    openPage(this, id, cx, options);
  }
  // Space opens the sheet and closes it. The cursor then moves under it.
  peekTicket(id, cx) { this.current?.peek && this.current.id === id ? closePage(this, cx) : openPage(this, id, cx, { peek: true }); }
  followPeek(id, cx) { if (this.current?.peek && this.current.id !== id) openPage(this, id, cx, { peek: true }); }
  editTicket(key, cx) { editTicket(this, key, cx); }
  // A letter opens the menu of the property on the page.
  openPageMenu(id, cx) { if (currentTicket(this) && !this.error) openMenu(this, id, cx, { back: (this.owner?.keys ?? this.keys)?.handle }); }
  // preset: the values it starts with, over those of the filters.
  newTicket(cx, preset = {}) {
    if (this.layout === "board" && !this.onTickets) this.showTickets(cx);
    openDraft(this, cx, { ...(this.layout === "board" && presets(this)), ...preset });
  }
  // For the views that open one from outside.
  startForm(ticket, cx) { ticket ? this.openTicket(ticket.id, cx) : this.newTicket(cx); }
  // The panel shows its files instead: what is typed in the title or the description is saved, the rest stays.
  blurForm(cx) { if (this.current?.editing) commitEdit(this, cx); }
  // The conversation outside that a ticket comes from, on the A2A page.
  openTalk(id, cx) { this.owner?.openItem?.({ id, folder: this.owner.folder() }, cx); }
  showDecision(decision, cx) {
    if (this.owner?.showDecision) return this.owner.showDecision(decision.id, cx);
    this.owner?.openItem?.({ id: decision.id, folder: this.owner.folder() }); // from the side panel
  }

  // What changeTickets asks of the view, see ticket-model.js.
  tell(said, cx) { showToast(this, cx, said); }
  confirmChange(ids, patch, cx) { confirmChange(this, ids, patch, cx); }
  // Leaves them checked, so that the same key tries again.
  showFailed(failed, cx) {
    this.failures = failed;
    this.list.checked = new Set(failed.map(({ id }) => id));
    this.list.focus(failed[0].id, cx);
  }

  close() {
    leaveChanges(this);
    keepDraft(this);
    leaveTexts(this);
    this.drag = this.move = null;
    this.current = this.draft = this.pageScroll = this.sideScroll = null;
    if (this.directorFocus) releaseControls(this);
    for (const handle of [...this.columnScrolls.values(), this.boardScroll]) handle?.release();
    this.columnScrolls.clear();
    this.boardScroll = this.list = null;
  }

  poll(cx) {
    if (this.layout === "board" && !this.list) {
      initControls(this, cx, [], true);
      this.list = createList(this, "tickets");
      this.boardScroll = ScrollHandle.new();
      setupSearch(this);
      this.readyColumns();
      // The tab's own router asks this part. Without one, such as in the sandbox's dialog, the part answers by itself.
      if (!this.owner?.keys) {
        this.keys = keyRouter(this, cx, { page: () => this.pageKeys(), list: () => this.pageList(), dialog: () => this.pageDialog(),
          global: () => this.onTickets ? { c: cx => this.newTicket(cx), "mod-k": cx => openCommands(this, cx, { back: this.keys.handle }) } : {} });
        this.keys.focus();
      }
    }
    if (this.layout !== "board") {
      if (!this.directorFocus) {
        initControls(this, cx, [], true);
        if (this.layout === "panel") this.list = createList(this, "director-files-tickets-list");
        this.keys = keyRouter(this, cx, { page: () => this.pageKeys(), dialog: () => this.draft ? draftKeys(this) : null,
          list: () => this.form ? null : this.list, quiet: () => !this.form });
      } else if (this.layout === "dialog" && this.directorDrawn?.size) syncControls(this, cx);
    }
    const now = Date.now();
    // Files polls every 500 ms, but an unchanged board and dev list don't trigger a render.
    if (now >= this.nextDevDeadline) {
      this.nextDevDeadline = Infinity;
      cx.notify();
    }
    if (this.layout === "board" && this.items && !this.error) takeChanges(this, cx);
    if (!this.reading && !this.saving && (this.lastAt == null || this.allDone && this.omitted && !this.readAll || now - this.lastAt >= POLL_MS)) this.refresh(cx);
    else if (!this.saving && !this.reading && !this.loadingReason && now >= this.reasonRetryAt && this.onTickets) {
      // Resolve at most one ambiguous reason per tick, independent of layout callbacks.
      const ticket = this.open?.find(item => item.status === "blocked" && item.comments?.length > 1
        && !this.reasons.has(item.id) && this.shows(item));
      if (ticket) this.readReason(ticket, cx);
    }
  }

  refresh(cx) {
    if (this.reading || this.saving) { this.lastAt = null; return; }
    this.reading = true; this.lastAt = Date.now();
    this.readAll = this.allDone;
    const saved = savedChanges(this); // this read holds them
    cx.spawn(async (cx) => {
      try {
        const text = await readBoard(this.root, { queue: ticketQueue(), done: this.readAll ? "all" : undefined }, this.owner, cx);
        if (this.lastAt == null || this.saving) return; // a save started while this read was in flight
        if (text !== this.text || this.error || saved.length) {
          const board = JSON.parse(text), items = board?.tickets;
          if (!Array.isArray(items) || items.some((t) => !/^T-\d+$/.test(t?.id) || typeof t.title !== "string"
            || typeof t.created_at !== "string" || !STATUSES.includes(t.status) || !OWNERS.some(([k]) => k === t.assignee)))
            throw new Error("invalid ticket list");
          for (const item of items) { // a file changed by hand: the Board still opens
            if (item.comments != null && !Array.isArray(item.comments)) item.comments = [];
            if (item.detail != null && typeof item.detail !== "string") item.detail = "";
          }
          await this.readBindings(items);
          if (this.lastAt == null || this.saving) return;
          if (board.path) this.path = board.path;
          if (board.root) this.teamRoot = board.root;
          this.watch = board.watch;
          this.omitted = board.omitted_done || 0;
          this.file = items; // the order of the file settles every tie
          this.items = sortTickets(items);
          this.decisions = items.flatMap(t => t.decisions || []);
          this.pendingByTicket = new Map();
          for (const d of this.decisions) {
            if (d.status !== "open" && d.status !== "deferred") continue;
            for (const id of d.linked_tickets) {
              if (this.pendingByTicket.get(id)?.status !== "open") this.pendingByTicket.set(id, d);
            }
          }
          this.byId = new Map(Object.entries(board.omitted_dependencies ?? {}));
          for (const ticket of items) this.byId.set(ticket.id, ticket);
          this.onDecisions?.();
          if (this.layout === "board") for (const ticket of items) placeOf(this, ticket); // before the draw that needs it
          for (const [id, reason] of this.reasons) {
            const ticket = this.byId.get(id);
            if (ticket?.status !== "blocked" || reason.updated !== ticket.updated_at) this.reasons.delete(id);
          }
          this.open = this.items.filter((item) => !closed(item.status));
          this.text = text; this.error = null;
          forgetChanges(this, saved);
          // Once the lead picked up a change, it can no longer be taken back.
          if (this.directorToast?.action?.label === "Undo" && !canUndo(this)) this.directorToast.action = null;
          this.readyColumns();
          if (this.drawn) followDrag(this, cx);
          const created = this.byId.get(this.created);
          if (created) {
            this.created = null;
            this.tell(this.layout === "dialog" ? { text: `${created.id} created` } : { text: this.shows(created) ? `${created.id} created` : `${created.id} created. The current filters hide it.`,
              action: { label: "Open", run: cx => this.openTicket(created.id, cx) } }, cx);
          }
          if (this.current) readCurrent(this, cx);
          checkOffer(this);
          cx.notify();
        } else if (this.current?.error) readCurrent(this, cx);
        // Names and pictures on cards. One small file, no process.
        const team = await readTeam(this.teamRoot);
        if (team !== this.team) { this.team = team; this.readyColumns(); cx.notify(); }
        const at = new Date(Date.now());
        this.synced = dateTime(at);
      } catch (e) {
        const error = `Cannot read tickets.json: ${message(e)}` + (this.synced ? " · Last sync " + this.synced : "");
        if (this.error !== error) { this.error = error; cx.notify(); }
      } finally {
        this.reading = false;
      }
    });
  }

  shows(ticket) {
    return this.layout === "board" ? boardShows(this, ticket) : listTickets([ticket], this.view.showDone).length > 0;
  }

  async readTicket(id) {
    const ticket = JSON.parse(await ticketCommand(["show", id, "--root", this.root, "--json", "--with-revision"]));
    if (ticket?.id !== id || !STATUSES.includes(ticket.status) || !OWNERS.some(([k]) => k === ticket.assignee)
      || typeof ticket.title !== "string" || typeof ticket.revision !== "string" || !ticket.revision)
      throw new Error(`Cannot verify ${id}. Try again.`);
    return ticket;
  }

  pendingDecision(ticket) {
    return this.pendingByTicket?.get(ticket.id);
  }

  // Board omits history. Only fetch it when multiple comments could obscure
  // the block reason, and keep the result across unchanged polling snapshots.
  readReason(ticket, cx) {
    this.loadingReason = true;
    const state = { updated: ticket.updated_at, text: null };
    this.reasons.set(ticket.id, state);
    cx.spawn(async cx => {
      const current = await this.readTicket(ticket.id).catch(() => null);
      this.loadingReason = false;
      if (this.reasons.get(ticket.id) !== state) return;
      if (!current) {
        this.reasons.delete(ticket.id);
        this.reasonRetryAt = Date.now() + REASON_RETRY_MS;
      }
      if (current?.status !== "blocked") return;
      state.text = blockedReason(current);
      if (state.text) cx.notify();
    });
  }

  render(t, live, cx) {
    this.reducedMotion = t.reducedMotion;
    this.nextDevDeadline = Infinity;
    // "5 min ago" is on the List, on an open ticket and beside a CI result.
    if (this.current || this.view.layout === "list" || this.items?.some(ticket => ticket.ci)) this.nextDevDeadline = Date.now() + 60000;
    for (const ticket of this.open || []) {
      if (matchDev(ticket, live)) this.binding(ticket).seen = true;
    }
    if (this.layout !== "board") return this.panel(t, live);
    if (!this.list) return div().size_full().bg(t.panel);
    const page = boardPage(t, this, live);
    if (this.keys) this.keys.root(page).when(this.onTickets, el => el.child(commandMenu(t, this, { commands: () => this.pageCommands() })));
    if (cx) syncControls(this, cx);
    return page;
  }

  // New ticket alone, in an overlay of Herdr. See initNewTicket in overview.js.
  dialog(t) {
    const root = v_flex().id("ticket-new").w_full().overflow_hidden().rounded(radius.dialog).bg(t.raised).text_color(t.text).font_family(t.type.ui);
    return this.keys.root(this.draft ? root.relative().child(draftForm(t, this, { project: this.project })).child(toastLayer(t, this)) : root);
  }
  // Files supplies the groups and cells. Keep the cursor, keyboard and menus together on this part.
  panelRows(t, options) {
    const rows = rowList(t, this, this.list.id, { ...options, menus: ticketMenus(t, this),
      onMenu: (_, cx) => {
        if (this.locked) return;
        cx.stop_propagation();
        openActions(this, cx, { back: terminalBack(this) });
      } });
    // Herdr can return focus to the terminal between the press and the release.
    return this.keys.root(rows).on_window_mouse_up("right", () => {
      if (menuOpen(this) === MORE) this.directorMenu.list.focus();
    });
  }
  // The ticket open in the side panel, or the one being written. The list is drawn in files.js.
  panel(t, live) {
    const back = "the tickets";
    return this.keys.root(v_flex().id("director-tickets-panel").min_h(0).min_w(0).flex_1().relative().text_color(t.text).font_family(t.type.ui)
      .child(this.draft ? draftForm(t, this, { back }) : ticketSheet(t, this, live, { back })).child(toastLayer(t, this)));
  }
}
