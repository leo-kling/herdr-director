// The notes of one dev: the list and the field to add one. The side panel shows them in a tab, a dev's row in a dialog.
// Never import main.js.
import { v_flex } from "gpui-base";
import { createInput, emptyState, iconButton, line, removeInput, smallButton, statusIcon, text, textarea, uiIcon } from "./components.js";
import { size } from "./director.js";
import { modFault, noteCommand, readNotes } from "./common.js";
import { ago } from "./terms.js";

const NOTES_MS = 2000, ANSWER_MS = 13000; // the command of a note has ended by then
const STATES = { pending: ["todo", "Not read yet"], read: ["doing", "Read"], done: ["done", "Done"], cancelled: ["canceled", "Canceled"] };

/* What was typed for each dev and has not reached it, by folder and dev. Every field and the question of Update read it here.
 * text: in the field. sent: on their way, { words, at }. Herdr drops the answer that a closed view waits for, so the dev's list says what
 * arrived. read: how many of its notes were looked at. It only grows, so a new note settles one send, whatever the clock says. */
const boxes = new Map();
const unsent = box => [...box.sent.map(send => send.words), box.text].filter(Boolean).join("\n");
export const leftNotes = () => [...boxes].map(([key, box]) => [key, unsent(box)]);
function arrived(box, notes, at) {
  for (const { text } of notes.slice(box.read)) {
    const i = box.sent.findLastIndex(send => send.words.trim() === text);
    if (i >= 0) box.sent.splice(i, 1);
  }
  box.read = Math.max(box.read, notes.length);
  // What did not arrive goes back in the field, in order, before what was typed since.
  if (box.sent.every(send => Math.abs(at - send.at) > ANSWER_MS)) Object.assign(box, { text: unsent(box), sent: [] });
}

// owner: the view that holds the focus handles and the field. Make it in init or in an event, never in a render.
export class NotesPart {
  constructor(owner, { folder, slug }) {
    const key = folder + "\n" + slug, box = boxes.get(key) ?? { text: "", sent: [], read: 0 };
    boxes.set(key, box);
    Object.assign(this, { owner, folder, slug, box, notes: null, error: null, readError: null, saving: false, turn: 0, at: 0, shown: box.text });
    this.input = createInput(owner, "director-note", { placeholder: "Leave an instruction for this dev…", rows: [2, 6], value: box.text,
      onChange: words => { if (this.current()) box.text = this.shown = words; } });
  }
  is(target) { return this.folder === target?.folder && this.slug === target?.slug; }
  close() {
    if (!this.closed) removeInput(this.owner, "director-note");
    this.closed = true;
  }
  // The panel and the dialog can show the same dev: a field left behind first shows the words of the other one.
  current() { return this.shown === this.box.text || this.show(); }
  show() {
    this.shown = this.box.text;
    if (!this.closed && this.input.value() !== this.shown) this.input.set_value(this.shown);
  }
  // action: the arguments of director-dev, such as ["inbox", "--read", "3"]. words: the note it sends.
  refresh(cx, action, words) {
    if (this.saving || (this.loading && !action)) return;
    if (action) { this.saving = true; this.error = null; }
    this.loading = true;
    this.at = Date.now();
    const turn = ++this.turn, { box, folder, slug, sig: before } = this, send = words && { words, at: this.at };
    if (send) Object.assign(box, { text: "", sent: [...box.sent, send] });
    this.show();
    const read = async () => {
      this.directory ||= await noteCommand(folder, "inbox", "--path");
      const at = Date.now(), notes = await readNotes(this.directory, folder, slug);
      arrived(box, notes, at);
      if (turn === this.turn) { this.notes = notes; this.readError = null; }
    };
    cx.spawn(async cx => {
      try {
        if (action) await noteCommand(folder, action[0], slug, ...action.slice(1));
        box.sent.sort((a, b) => (a === send) - (b === send)); // its note settles this one, not the same words from another field
        await read();
        box.sent = box.sent.filter(other => other !== send);
      } catch (e) {
        modFault(folder, "inbox", e);
        if (action) this.error = e.message;
        else this.readError = e.message;
        if (send) {
          send.at = -Infinity; // no longer on its way, but a command that ran out of time can have written it
          await read().catch(() => {});
        }
      } finally {
        if (turn === this.turn) {
          this.loading = this.saving = false;
          this.show();
          this.sig = JSON.stringify([this.notes, this.error, this.readError]);
          if (!this.closed && (action || this.sig !== before)) cx.notify();
        }
      }
    });
  }
  poll(cx) { this.show(); if (Date.now() - this.at >= NOTES_MS) this.refresh(cx); }
  // Not before the list is read: it says later whether the note arrived.
  add(cx) {
    const words = this.input.value();
    if (!this.current() || this.saving || !this.notes || !words.trim()) return;
    this.refresh(cx, ["note", "--", words.trim()], words);
    this.input.focus(); // the next note can be typed at once
  }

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
        .child(line().justify_end().child(smallButton(t, this.owner, "director-note-add", "Add note", field && this.notes && !this.saving ? (_, cx) => this.add(cx) : null,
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
