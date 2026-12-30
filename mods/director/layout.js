// Herdr 0.1.21 shares a JS realm across mods. Keep identity data in this window only.
// The two personal renderers call this hook solely at their picture lookups.
import { div, svg } from "gpui-kit";
import { accentKey, actionColor, dark, defaultAccent, parseAccent } from "./accent.js";
import { appHome, exec, notify, setShared, shared, terminals } from "herdr";

// Drawn in every color: image() would shrink the large icon without smoothing. The icon stays for personal renderers with
// different image builders.
// The tile has its own dark background even on light tabs and terminal-colored headers.
let lastColor, tint;
const mark = {
  icon: "mods/director/brand/Director-icon.svg", tint: false,
  directorIcon() {
    const color = parseAccent(shared(accentKey)) || defaultAccent;
    if (lastColor !== color) {
      tint = color === defaultAccent ? color : actionColor(color, dark);
      lastColor = color;
    }
    // The drawing has its own margin and fills the tile, so its edges are on whole pixels.
    return div().size(14).flex_none().rounded(3).bg(dark.backdrop)
      .child(svg("mods/director/brand/Director-mono-14.svg").size(14).text_color(tint));
  },
};
const registry = globalThis[Symbol.for("director.layout.owners.v1")] ??= { bars: new Map(), rows: [] };
const redraw = () => setShared("director.rev", (Number(shared("director.rev")) || 0) + 1);

export function registerBar(view) {
  const pins = owner => {
    const bar = view.live.bar;
    if (view.closed || bar?.tab !== owner.tab || bar.pane !== owner.pane) return [];
    return [view.owned.lead, view.owned.feed].filter(i => Number.isFinite(i?.created) &&
      (i.marker === null || (typeof i.marker === "string" && i.marker.length)));
  };
  registry.bars.set(view.spaceId, pins);
  view.releasePicture = () => {
    if (registry.bars.get(view.spaceId) === pins) registry.bars.delete(view.spaceId);
  };
  redraw();
}

export function picture(all, tab, pane) {
  if (pane?.mod === "director") return mark;
  const owner = registry.rows.find(r => r.tab === tab &&
    all.some(p => p.tab === tab && p.pane === r.pane && p.mod === "director"));
  if (!owner) return;
  if (!pane) return mark;
  if (owner.part !== "main" || pane.tab !== tab || !pane.terminal || pane.mod) return;
  const pins = registry.bars.get(owner.space)?.(owner);
  const id = pins?.find(i => i.tab === tab && i.pane === pane.pane && i.terminal === pane.terminal);
  if (!id || id.terminal.includes("/")) return;
  const term = terminals().find(t => t.address === id.terminal);
  if (term?.state !== "live" || term.machine || term.created_ms !== id.created) return;
  if (id.marker === null || term.labels?.["director.marker"] === id.marker ||
      (Array.isArray(term.argv) && term.argv.includes(id.marker))) return mark;
}

async function request(action, source) {
  const home = appHome();
  const args = [home + "/mods/director/layout.py", home, action];
  if (source) args.push(source);
  const r = await exec("python3", args, { timeout: 240000 });
  if (r.code !== 0) throw new Error(r.stderr?.trim() || "Could not verify the Director icon layout.");
  return JSON.parse(r.stdout);
}

// A tab can be visible in the strip long before Herdr mounts its content. Check props
// on changes to the set of Director panes, including unvisited tabs after a restart.
let stamp, warned, retryAt = 0;
// layout.py writes the import of this one in Herdr's own tabs mod.
export function syncTabs(cx, all) {
  globalThis[Symbol.for("director.picture")] = picture;
  const next = JSON.stringify(all.filter(p => p.mod === "director").map(p => [p.tab, p.pane]));
  if (stamp === next || Date.now() < retryAt) return;
  stamp = next;
  cx.spawn(async cx => {
    try {
      // A split can reach panes() just before the local core commits its document.
      await cx.sleep(300);
      if (stamp !== next) return;
      const rows = await request("owners");
      if (stamp !== next) return;
      registry.rows = rows.filter(r => all.some(p => p.tab === r.tab && p.pane === r.pane && p.mod === "director"));
      redraw();
    } catch {
      if (stamp === next) {
        registry.rows = [];
        stamp = null;
        retryAt = Date.now() + 5000;
        redraw();
      }
      return;
    }
    if (!warned) {
      warned = true;
      const state = await request("status").catch(() => null);
      if (state?.stale) notify({ title: "Director icon in tabs is out of date", level: "warning",
        body: "Open Director Settings to refresh it or turn it off." });
    }
  });
}

export function layoutAction(view, cx, action) {
  const previous = view.chrome;
  view.chrome = { busy: true };
  cx.notify();
  // layout.clone switches immediately and can dismiss its own dialog.
  cx.spawn(async cx => {
    try {
      view.chrome = await request(action, previous?.source);
    } catch (e) {
      view.chrome = { ...previous, confirm: false, message: e.message };
      if (action.startsWith("disable")) {
        const current = await request("status").catch(() => null);
        if (current?.missing) view.chrome = current;
      }
      if (action !== "status") notify({ title: "Director icon in tabs", body: e.message, level: "warning" });
    }
    if (!view.closed) cx.notify();
  }, { owner: null });
}
