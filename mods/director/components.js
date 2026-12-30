// GPUI builders. The owning view holds hover and keyboard focus. See docs/DESIGN.md.
import { div, image, svg } from "gpui-kit";
import { agentIdentity, dark, type } from "./director.js";
import { directorIcon, gaugeIcon, modeIcon, modeInk, priorityIcon, priorityName, statusIcon, statusName, uiIcon } from "./icons.js";
import { boxRows, button, checkbox, checkMark, createInput, emptyState, focusKey, followTab, hideToast, hover, iconButton, initControls, input, keycap, keyText, labelChip, labelDot, line, own, pressable, releaseControls, removeInput, runToast, scrollPage, segmented, settingGroup, settingRow, settingRows, showToast, smallButton, spaced, switchMark, syncControls, text, textarea, toastLayer, toggle, transition, typedSince, typing, viewport } from "./controls.js";
import { closeMenu, closePopover, commandMenu, menu, menuKey, menuOpen, openCommands, openMenu, openPopover, popover, popoverOpen, propertyRow, rank, select, terminalBack } from "./menu.js";
import { card, cell, createList, groupHeader, row, rowList, rowText, rowTitle } from "./rows.js";
import { chords, keyRouter } from "./keys.js";
// One place to import from: each part lives in its own file, and docs/DESIGN.md has an example of each.
export { directorIcon, gaugeIcon, modeIcon, modeInk, priorityIcon, priorityName, statusIcon, statusName, uiIcon };
export { boxRows, button, checkbox, checkMark, createInput, emptyState, focusKey, followTab, hideToast, hover, iconButton, initControls, input, keycap, keyText, labelChip, labelDot, line, own, pressable, releaseControls, removeInput, runToast, scrollPage, segmented, settingGroup, settingRow, settingRows, showToast, smallButton, spaced, switchMark, syncControls, text, textarea, toastLayer, toggle, transition, typedSince, typing, viewport };
export { closeMenu, closePopover, commandMenu, menu, menuKey, menuOpen, openCommands, openMenu, openPopover, popover, popoverOpen, propertyRow, rank, select, terminalBack };
export { card, cell, createList, groupHeader, row, rowList, rowText, rowTitle };
export { chords, keyRouter };

/* Draw the root of a dialog in it: escapeMenus(root, [view, part], back). Herdr hears Escape before the page and closes the dialog with its
 * action overlay.close. The root needs an id, or it never hears that action. While one of these views has a menu or a popover open, Escape
 * closes that one only, the menu first, and a second level goes back to the first. back(cx): what Escape does then, on a page that is not
 * the first one. Without it, the dialog closes. */
export function escapeMenus(el, views, back) {
  const open = views.filter(view => view && (menuOpen(view) || popoverOpen(view))), view = open.find(menuOpen);
  return el.when(open.length > 0 || Boolean(back), el => el.on_action("overlay.close", (_, cx) => {
    cx.stop_propagation();
    if (view?.directorMenu.path.length) {
      view.directorMenu.path.pop();
      view.directorMenu.at = null;
      view.directorMenu.input.set_value("");
      cx.notify();
    } else if (view) closeMenu(view, cx);
    else if (open.length) closePopover(open[0], cx);
    else back(cx);
  }));
}

// For a notice alone: Herdr draws it with image() at 18 px, which is the width the file says.
export const directorMarkPath = "mods/director/brand/Director.svg";
// Always svg(): image() makes one large picture from the file and shrinks it without smoothing, so a small D has steps at scale 1.
// At 16 px and its multiples, the drawing made on whole pixels.
export function directorMark(t, { compact = false, size = 28, tint = t.mark } = {}) {
  const side = compact ? 16 : size;
  return svg(`mods/director/brand/Director-mono${side % 16 ? "" : "-16"}.svg`).size(side).flex_none().text_color(tint || dark.action);
}
// The title of a page inside another one: "Board › T-11". from: the page that back(cx) returns to.
export const crumbs = (t, view, id, from, title, back) => line(2).min_w(0)
  .child(smallButton(t, view, id, from, (_, cx) => back(cx), "ghost").flex_none().px(6).ml(-6).font_normal().text_color(t.secondary).accessibility_label("Back to " + from))
  .child(uiIcon(t, "chevron-right", 12, t.muted)).child(text(t, title, "control", t.text).id(id + "-title").font_medium().ml(6).min_w(0).truncate().tooltip(title).role("heading"));
const label = (t, text, size = type.control) => div().font_family(t.type.ui).text_size(size).child(String(text));
export const data = (t, text, size = type.code) => label(t, text, size).font_family(t.type.data);
// GPUI only ellipsizes single lines. Estimate the first break in ems, then let
// native text layout ellipsize the remainder. The tooltip keeps the exact title.
// How wide a letter is, for one of the size of the text. Read for every ticket at every draw of the Board.
const LETTERS = Array.from({ length: 128 }, (_, code) => {
  const ch = String.fromCharCode(code);
  return /[ ilI.,'!:|]/.test(ch) ? 0.3 : /[MWmw@]/.test(ch) ? 0.9 : /[A-Z]/.test(ch) ? 0.73 : 0.57;
});
const letterWidth = ch => { const code = ch.codePointAt(0); return LETTERS[code] ?? (code >= 0x2e80 ? 1 : 0.57); };
const oneLine = title => title.trim().replace(/\s+/g, " ");
// The whole title on one line, for a text of size 1: titleLines makes two of it when this is wider than the place.
export function titleWidth(title) {
  let used = 0;
  for (const ch of oneLine(title)) used += letterWidth(ch);
  return used;
}
export function titleLines(title, width, size) {
  const text = oneLine(title);
  let used = 0, index = 0, space = 0;
  for (const ch of text) {
    if (ch === " ") space = index;
    used += letterWidth(ch);
    if (used * size > width && index) {
      const split = space || index;
      return [text.slice(0, split), text.slice(split).trimStart()];
    }
    index += ch.length;
  }
  return [text];
}

export const badge = (t, text, color = t.secondary) => label(t, text, 12).flex_none().rounded(6).px(8).py(4)
  .bg(t.tile).text_color(color).font_semibold();
// Filled by main.js: the ACP agents the user added (CONTRACT.md, "ACP agents") by engine key, and Herdr's own icons
// { path, tint } by its program key.
export const acpAgents = new Map();
export const programIcons = new Map();
export const isAcp = key => typeof key === "string" && key.startsWith("acp:");
// Never the raw key, not even for an agent that was removed: acp:qwen-code reads Qwen Code.
export const acpName = key => acpAgents.get(key)?.name
  || key.slice(4).split("-").filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(" ") || "ACP agent";
const identity = (t, engine) => isAcp(engine) ? { symbol: "grid", color: t.secondary,
  icon: programIcons.get(engine.slice(4)) || programIcons.get(engine.slice(4).replace(/-acp$/, "")) } : agentIdentity(t, engine);

// tint: one color for every engine, for a list. Without it, the engine's own, for a picker.
export function engineIcon(t, engine, size = 16, tint) {
  const { symbol, color: own, icon } = identity(t, engine), color = tint || own;
  if (icon?.tint) return svg(icon.path).text_color(tint || t.text).size(size).flex_none();
  // Herdr's icons with their own colors are made for a dark tile: Kimi's is a white K.
  if (icon && t.appearance === "light") return line(0).flex_none().size(size).justify_center().rounded(Math.round(size / 4)).bg(dark.tile)
    .child(image(icon.path).size(Math.round(size * 0.75)).flex_none());
  if (icon) return image(icon.path).size(size).flex_none();
  return directorIcon(t, symbol, color, size);
}

// Pictures drawn for Director in brand/avatars, one cream and one ink on the color the person picks.
export const avatarIds = ["owl", "fox", "cat", "bear", "rabbit", "panda", "koala", "dog", "penguin", "frog", "ghost", "robot"];
export const avatarColors = [["Blue", "#5B8DEF"], ["Coral", "#E4694B"], ["Green", "#2FA084"], ["Violet", "#8E6BE0"],
  ["Amber", "#D9942B"], ["Pink", "#D4568C"], ["Teal", "#3C9DB8"], ["Slate", "#6B7686"]];
// Without a picture the color comes from the id (or the name), so a teammate keeps it across views.
export function avatarColor({ id, name, avatar } = {}) {
  if (/^#[\da-f]{6}$/i.test(avatar?.color)) return avatar.color;
  let sum = 0;
  for (const ch of String(id || name || "").toLowerCase()) sum = (sum * 31 + ch.codePointAt(0)) % 9973;
  return avatarColors[sum % avatarColors.length][1];
}
export function initials(name) {
  const words = String(name || "").trim().split(/[\s_-]+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words.at(-1)].map(word => [...word][0]) : [...(words[0] || "?")].slice(0, 1);
  return letters.join("").toUpperCase();
}
// A round picture: people are round, engines are square. who: { id, name, avatar } from the team file.
// A copied picture has a fixed name. Anything else in the file is ignored, never opened.
export const avatarFile = pic => pic?.kind === "image" && /^[\da-f]{64}\.(png|jpg|webp)$/.test(pic.file) ? "data/director/team/images/" + pic.file : "";
export function avatar(t, who, size = 36) {
  const pic = who?.avatar, box = line().relative().flex_none().size(size).gap(0).justify_center().rounded_full().overflow_hidden();
  const file = pic?.kind === "image" && !pic.lost && (pic.preview || avatarFile(pic));
  const drawn = file || (pic?.kind === "preset" && avatarIds.includes(pic.id) && "mods/director/brand/avatars/" + pic.id + ".svg");
  const color = avatarColor(who), [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  // Herdr loads a picture after the first frame. One letter waits under a shipped character, which covers it. A photo can
  // be see-through, so readTeam marks the ones that are gone instead.
  const letters = file || (drawn && !who?.name) ? "" : initials(who?.name);
  return box.bg(color).when(letters, el => el.child(div().font_family(t.type.ui).font_bold().text_size(Math.max(8, Math.round(size * 0.38)))
    .text_color(0.299 * r + 0.587 * g + 0.114 * b > 120 ? "#14171C" : "#FFFFFF").child(drawn ? [...letters][0] : letters)))
    .when(drawn, el => el.child(image(drawn).absolute().top(0).left(0).size(size).when(file, img => img.rounded_full())));
}

export function progressBar(t, percent, color = t.working) {
  const value = Math.min(100, Math.max(0, Number(percent) || 0));
  return div().w_full().h(5).rounded(3).bg(t.stroke).overflow_hidden().tooltip(value + "%")
    .child(div().h_full().rounded(3).w(value + "%").bg(color));
}
