// The keyboard of a page. Herdr's keymap belongs to the whole application, so nothing is bound there: the page's root
// hears what its focused parts did not take. In a terminal every key goes to the program.
import { div } from "gpui-kit";
import { isMac, keycap, line, own, runToast, text } from "./controls.js";
import { menuOpen, popoverOpen } from "./menu.js";
import { radius } from "./director.js";

const LEAD_MS = 1000; // to press the letter after G
const EDITING = new Set(["mod-a", "mod-c", "mod-v", "mod-x", "mod-z"]); // the field's own, while typing

/* The chords an event can be, the best first: "mod-k", "shift-f", "?", "g". A printed character counts as typed, so "/" and "?"
 * work on every layout. A letter with Shift is "shift-f". A digit that needs Shift is just the digit. */
export function chords(e) {
  const mods = e.modifiers || {}, mod = isMac() ? mods.platform : mods.control, other = isMac() ? mods.control : mods.platform;
  const key = (e.key || "").toLowerCase(), typed = e.key_char || "";
  if (other) return [];
  if (mod) return mods.alt ? [] : [`mod-${mods.shift ? "shift-" : ""}${key}`];
  // Alt types a character on some layouts, and moves between panes with the arrows.
  const printed = typed.length === 1 && typed !== " " ? typed : "", letter = printed.toLowerCase() !== printed.toUpperCase();
  if (letter) return mods.alt ? [] : [(mods.shift ? "shift-" : "") + printed.toLowerCase()];
  if (printed) return [printed];
  return mods.alt ? [] : [(mods.shift ? "shift-" : "") + key];
}
const typingNow = (views, e) => views.map(view => {
  const typed = view.directorTyped;
  view.directorTyped = null;
  return Boolean(typed && typed.key === e.keystroke && Date.now() - typed.at < 1000);
}).some(Boolean);

/* Make it in init: this.keys = keyRouter(this, cx, { page, list, dialog, global }), then draw the page in this.keys.root(el).
 * page and global are maps of { chord: cx => ... }, or functions that return one. A chord is "c", "shift-f", "mod-k", "escape" or
 * "g b". An action that returns false did not want the key. list is the list on screen, or a function that returns it.
 * dialog is the map of an open dialog, or null: while there is one, only its keys work.
 * quiet: a click never takes the keyboard, true or a function that says it. Use it for a bar that shares its tab with a terminal.
 * part: a function that returns the object that draws the page, when it holds its own menus, fields and toast. */
export function keyRouter(view, cx, { page, list, dialog, global, part, quiet = false }) {
  const handle = own(view, cx.focus_handle()), read = part => typeof part === "function" ? part() : part;
  const views = () => [view, read(part)].filter((item, i, all) => item && all.indexOf(item) === i);
  let lead = null, turn = 0;
  const leave = () => { lead = null; turn++; };
  const act = (map, names, e, cx) => {
    for (const name of names) {
      const run = map && Object.hasOwn(map, name) && map[name];
      if (!run) continue;
      if (e.is_held) { cx.stop_propagation(); return true; }
      if (run(cx) === false) continue;
      cx.stop_propagation();
      return true;
    }
    return false;
  };
  const router = {
    handle,
    // The first key of a sequence such as G B, while its second one is awaited.
    get pending() { return lead; },
    // Call it from an event or a timer when the page appears and when a dialog closes, never from a render.
    focus() { handle.focus(); },
    key(e, cx) {
      const typed = typingNow(views(), e);
      if (views().some(item => menuOpen(item) || popoverOpen(item))) return false;
      const names = chords(e), first = lead;
      const maps = read(dialog) ? [read(dialog)] : [read(page), read(global)];
      if (first) {
        leave();
        cx.notify();
        // Any other key only cancels.
        if (!typed && names.length && maps.some(map => act(map, names.map(name => `${first} ${name}`), e, cx))) return true;
        cx.stop_propagation();
        return true;
      }
      if (typed) {
        const kept = names.filter(name => (name.startsWith("mod-") && !EDITING.has(name)) || name === "escape");
        return maps.some(map => act(map, kept, e, cx));
      }
      if (!read(dialog) && read(list)?.key(e, cx)) return true;
      if (maps.some(map => act(map, names, e, cx))) return true;
      if (names.includes("mod-z") && views().some(item => item.directorToast?.action?.label === "Undo" && runToast(item, cx))) { cx.stop_propagation(); return true; }
      const start = names.find(name => maps.some(map => map && Object.keys(map).some(chord => chord.startsWith(name + " "))));
      if (!start || e.is_held) return false;
      cx.stop_propagation();
      lead = start;
      const mine = ++turn;
      cx.timer.after(LEAD_MS, cx => { if (turn === mine) { leave(); cx.notify(); } });
      cx.notify();
      return true;
    },
    // The root of the page. It hears the keys and, unless quiet, gets the keyboard when its background is clicked.
    root(el) {
      el.on_key_down((e, cx) => { router.key(e, cx); });
      return read(quiet) ? el.relative().child(div().absolute().size(0).track_focus(handle).tab_index(-1)) : el.track_focus(handle).tab_index(-1);
    },
    // "G …" at the bottom of the page. Draw it last in the page's root, which must be relative().
    hint(t) {
      if (!lead) return div();
      return line(6).absolute().bottom(16).left("50%").ml(-40).h(32).px(12).rounded(radius.card).bg(t.raised).border_1().border_color(t.stroke).shadow_lg()
        .role("status").child(keycap(t, lead)).child(text(t, "then a letter", "small", t.muted));
    },
  };
  view.directorKeys = router;
  return router;
}
