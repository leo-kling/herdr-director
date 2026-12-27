// The notes of one dev: the list and the field to add one. The side panel shows them in a tab, a dev's row in a dialog.
// Never import main.js.
import { v_flex } from "gpui-base";
import { createInput, emptyState, iconButton, line, removeInput, smallButton, statusIcon, text, textarea, typedSince, uiIcon } from "./components.js";
import { size } from "./director.js";
import { modFault, noteCommand, readNotes } from "./common.js";
import { ago } from "./terms.js";

const NOTES_MS = 2000, ANSWER_MS = 13000; // the command of a note has ended by then
const STATES = { pending: ["todo", "Not read yet"], read: ["doing", "Read"], done: ["done", "Done"], cancelled: ["canceled", "Canceled"] };

// What was typed and not sent, by folder and dev. The panel can move to another worktree, and the dialog can close.
const drafts = new Map();
/* Sent by a view that closed before the answer: Herdr drops that answer, so the dev's list says whether the note arrived. Only one that
 * did not is offered again. */
const unsure = new Map();
const received = (key, words) => { unsure.delete(key); if (drafts.get(key) === words) drafts.delete(key); };
export const leftNotes = () => [...drafts].map(([key, words]) => [key.replace("\0", "\n"), words]);

// owner: the view that holds the focus handles and the field. Make it in init or in an event, never in a render.
export class NotesPart {
  constructor(owner, { folder, slug }) {
    Object.assign(this, { owner, folder, slug, notes: null, error: null, readError: null, saving: false, turn: 0, at: 0 });
    this.opened = drafts.get(this.key) ?? "";
    this.input = createInput(owner, "director-note", { placeholder: "Leave an instruction for this dev…", rows: [2, 6], value: this.opened });
  }
  get key() { return this.folder + "\0" + this.slug; }
  get root() { return this.folder; }
  get texts() { return this.closed ? [] : [[this.folder + "\n" + this.slug, this.input.value()]]; }
  is(target) { return this.folder === target?.folder && this.slug === target?.slug; }
  close() {
    if (this.closed) return;
    this.closed = true;
    const typed = this.input.value(), words = typedSince(typed, this.sending ?? "");
    if (this.sending) unsure.set(this.key, { words: this.sending, at: this.at });
    // The panel and the dialog can show the same notes: an untouched or emptied field leaves what the other one has kept since.
    if (this.sending || typed !== this.opened) {
      if (words.trim()) drafts.set(this.key, words);
      else if (drafts.get(this.key) === this.opened) drafts.delete(this.key);
    }
    removeInput(this.owner, "director-note");
  }
  // action: the arguments of director-dev, such as ["inbox", "--read", "3"].
  refresh(cx, action) {
    if (this.saving || (this.loading && !action)) return;
    if (action) { this.saving = true; this.error = null; }
    this.sending = action?.[1] === "--" ? action[2] : null;
    this.loading = true;
    this.at = Date.now();
    const turn = ++this.turn, { folder, slug, sig: before } = this;
    cx.spawn(async cx => {
      try {
        if (action) {
          await noteCommand(folder, action[0], slug, ...action.slice(1));
          if (!this.closed && this.sending) this.input.set_value(typedSince(this.input.value(), this.sending));
          if (this.sending) received(this.key, this.sending);
          this.sending = null;
        }
        this.directory ||= await noteCommand(folder, "inbox", "--path");
        const notes = await readNotes(this.directory, folder, slug);
        if (turn === this.turn) { this.notes = notes; this.readError = null; this.settle(); }
      } catch (e) {
        modFault(folder, "inbox", e);
        if (this.closed && this.sending) { // it was not sent after all
          unsure.delete(this.key);
          drafts.set(this.key, this.sending + (drafts.get(this.key) ?? ""));
        }
        if (action) this.error = e.message;
        else this.readError = e.message;
      } finally {
        if (turn === this.turn) {
          this.loading = this.saving = false;
          this.sending = null;
          this.sig = JSON.stringify([this.notes, this.error, this.readError]);
          if (!this.closed && (action || this.sig !== before)) cx.notify();
        }
      }
    });
  }
  settle() {
    const late = unsure.get(this.key);
    if (!late || this.closed) return;
    if (this.notes.some(note => note.at >= late.at && note.text === late.words.trim())) return received(this.key, late.words);
    if (this.at - late.at < ANSWER_MS) return; // it can still arrive
    unsure.delete(this.key);
    this.input.set_value([late.words, this.input.value()].filter(Boolean).join("\n"));
  }
  poll(cx) { if (Date.now() - this.at >= NOTES_MS) this.refresh(cx); }
  add(cx) { if (!this.saving && this.input.value().trim()) this.refresh(cx, ["note", "--", this.input.value()]); }

  row(t, { id, state, text: words, at }) {
    const { owner } = this, [icon, name] = STATES[state] ?? ["backlog", state], over = state === "done" || state === "cancelled";
    const act = (key, label, tip, args) => smallButton(t, owner, `director-note-${key}-${id}`, label,
      this.saving ? null : (_, cx) => this.refresh(cx, args), "ghost", null, { quiet: true, tip });
    const mark = ["inbox", state === "pending" ? "--read" : "--done", String(id)];
    return v_flex().w_full().flex_none().gap(4).py(8).border_b_1().border_color(t.divider)
      .child(line().h(24).child(statusIcon(t, icon, { label: name }))
        .child(text(t, [name, ago(at)].filter(Boolean).join(" · "), "small", t.muted).flex_1().min_w(0).truncate())
        .when(state === "pending", el => el.child(act("read", "Mark read", "Acknowledge it for the dev and stop the reminders", mark)))
        .when(state === "read", el => el.child(act("done", "Mark done", "Mark this instruction complete", mark)))
        .when(!over, el => el.child(act("cancel", "Cancel", "Withdraw this instruction", ["note", "--cancel", String(id)]))))
      .child(text(t, words, "control", over ? t.muted : t.text).pl(22).whitespace_normal());
  }
  render(t) {
    const list = v_flex().id("director-notes-list").flex_1().min_h(0).overflow_y_scrollbar().px(12), error = this.error || this.readError;
    if (this.notes?.length) list.children([...this.notes].reverse().map(note => this.row(t, note)));
    else list.child(this.notes ? emptyState(t, { icon: "note", title: "No notes yet", text: "The dev reads them at the next milestone, and gets a reminder when idle." })
      : text(t, this.readError ? "" : "Loading notes…", "control", t.muted).py(12));
    const field = this.input.value().trim();
    return v_flex().flex_1().min_h(0).w_full().child(list)
      .child(v_flex().flex_none().gap(8).p(12).border_t_1().border_color(t.divider)
        .when(error, el => el.child(text(t, error, "small", t.danger).whitespace_normal().role("alert")))
        .child(v_flex().w_full().child(textarea(t, this.owner, "director-note", { label: "Note for this dev", step: "control" }))
          .on_key_down((e, cx) => {
            if (e.key !== "enter" || !(e.modifiers?.platform || e.modifiers?.control)) return;
            cx.stop_propagation();
            this.add(cx);
          }))
        .child(line().justify_end().child(smallButton(t, this.owner, "director-note-add", "Add note", field && !this.saving ? (_, cx) => this.add(cx) : null,
          "secondary", null, { loading: this.saving, quiet: true, tip: "It never interrupts the dev" }))));
  }
}

// The dialog of one dev, opened from its row.
export function notesDialog(t, view, notes, label, close) {
  return v_flex().size_full().bg(t.raised).text_color(t.text).font_family(t.type.ui)
    .child(line().flex_none().h(size.viewHeader).pl(16).pr(8).border_b_1().border_color(t.divider)
      .child(text(t, "Notes", "section", t.text).font_semibold().flex_none())
      .child(text(t, label || notes.slug, "control", t.muted).flex_1().min_w(0).truncate().tooltip(notes.slug))
      .child(iconButton(t, view, "director-notes-close", uiIcon(t, "close"), "Close", close)))
    .child(notes.render(t));
}
