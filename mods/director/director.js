// Director tokens. Keep this module independent of the host so contrast and identity can be tested locally.
import { actionColor, dark, defaultAccent, light, mix, parseAccent } from "./accent.js";
export { dark, light };

// Sizes with their line height: title 28, section 22, body 22, control 18, small 16, micro 14 (see lineHeight).
export const type = Object.freeze({
  ui: "Helvetica Neue,Helvetica,Arial,sans-serif", data: "Menlo,Consolas,monospace",
  title: 20, section: 15, body: 14, control: 13, small: 12, micro: 11, code: 13,
});
// With their unit: GPUI reads a bare number as a multiple of the text size.
export const lineHeight = Object.freeze({ title: "28px", section: "22px", body: "22px", control: "18px", small: "16px", micro: "14px" });
export const buttonSize = Object.freeze({ height: 28, small: 24, padding: 10, smallPadding: 6, gap: 6, icon: 16, smallIcon: 14 });
export const size = Object.freeze({
  row: 36, compactRow: 32, group: 32, menuItem: 28, property: 28, input: 28,
  viewHeader: 44, filterBar: 36, paneHeader: 36, devRow: 52, barItem: 28,
  pageMax: 1200, readMax: 720, properties: 264, peek: 440,
});
export const radius = Object.freeze({ mark: 4, action: 6, card: 8, panel: 10, dialog: 12 });
export const motionMs = Object.freeze({ hover: 80, menu: 100, view: 120, drawer: 160, move: 180, confirm: 240, activityCycle: 1100, activityStep: 333 });

function tokens(c, reducedMotion, swatch = defaultAccent) {
  const isLight = c === light, custom = swatch !== defaultAccent;
  const action = custom ? actionColor(swatch, c) : c.action;
  const primary = custom ? action : defaultAccent;
  const ink = custom && isLight ? light.panel : "#0E1013";
  // Hover and selection stay neutral with a custom accent. The older names below map to the same roles.
  return Object.freeze({
    ...c, type, reducedMotion, appearance: isLight ? "light" : "dark",
    swatch, action, primary, ink, mark: custom ? action : null,
    scrim: dark.backdrop + (isLight ? "66" : "B0"), // Herdr greys a light window by about 40%
    primaryHover: custom ? mix(primary, isLight ? "#000000" : "#FFFFFF", 0.24) : "#FF997A",
    background: c.backdrop, foreground: c.text, chrome: c.panel, popover: c.raised,
    border: c.stroke, input: c.control, dim: c.muted, accent: action, accent_foreground: custom ? ink : c.backdrop,
    ansi1: c.danger, ansi2: c.working, ansi3: c.attention, ansi4: c.doing, ansi5: c.review,
    ansi6: c.doing, ansi9: c.danger,
  });
}
let customSwatch;
const variants = new Map();
const palettes = {
  light: [tokens(light, false), tokens(light, true)],
  dark: [tokens(dark, false), tokens(dark, true)],
};

// appearance: "light", "dark", or Herdr's theme, whose background tells which one it is.
export function palette(appearance, reducedMotion = false, accent) {
  const bg = appearance?.background;
  let mode = appearance?.appearance ?? appearance;
  if (mode !== "light" && mode !== "dark" && /^#[\da-f]{6}/i.test(bg)) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(bg.slice(i, i + 2), 16));
    mode = 0.299 * r + 0.587 * g + 0.114 * b >= 150 ? "light" : "dark";
  }
  const key = mode === "light" ? "light" : "dark", index = reducedMotion ? 1 : 0;
  const swatch = parseAccent(accent);
  if (!swatch || swatch === defaultAccent) return palettes[key][index];
  // Retain at most the four appearance/motion variants of the last custom color.
  if (customSwatch !== swatch) { variants.clear(); customSwatch = swatch; }
  const id = key + index;
  if (!variants.has(id)) variants.set(id, tokens(key === "light" ? light : dark, Boolean(index), swatch));
  return variants.get(id);
}

export const validDevSlug = slug => typeof slug === "string" && /^[a-z0-9_](?:[a-z0-9_-]{0,27}[a-z0-9_])?$/.test(slug);
// The prefix is part of the terminal name. A slug beginning with dr- keeps all its characters.
export const devTerminalName = slug => `dr-${slug}`;
// A role default describes future launches. It cannot identify a running or past dev.
export const devEngine = (dev, status) => status?.engine || dev.labels?.["director.engine"];

// The pages under the bar, as the saved view of a project names them.
export const boardPages = ["board", "decisions", "chat", "team", "workflows", "a2a"];

/* Work that several views wait for: the first one that asks starts it, the others share its answer.
 * Herdr drops the answers a view waits for when it closes, even in a task without an owner. So a job knows
 * the view that started it: once that view is gone, the next one that asks starts the work again, and one
 * already waiting takes over. */
// A view that asks is there, whatever the clock says after the machine slept.
export const lostJob = (job, view) => Boolean(job && !job.settled && job.view !== view && job.view?.gone?.());
export async function shareWork(jobs, key, view, cx, start) {
  for (;;) {
    let job = jobs.get(key);
    if (!job || lostJob(job, view)) {
      jobs.set(key, job = { view });
      const settled = () => { job.settled = true; if (jobs.get(key) === job) jobs.delete(key); };
      job.answer = (async () => start())();
      job.answer.then(settled, settled);
    }
    if (job.view === view) return job.answer;
    while (!job.settled && !lostJob(job, view)) await cx.sleep(50);
    if (job.settled) return job.answer;
  }
}

/* Starts a command of bin/ through cached.py, which keeps its compiled code. While an update has not brought it yet, without it.
 * run: exec of Herdr. home: Herdr's folder. env: variables as "NAME=value". */
export async function cachedPython(run, home, name, args, options, env = []) {
  const mod = `${home}/mods/director`, [command, ...before] = [...(env.length ? ["env", ...env] : []), "python3"];
  const start = (...launcher) => run(command, [...before, ...launcher, `${mod}/bin/${name}`, ...args], options);
  const r = await start(`${mod}/cached.py`);
  return r?.code === 2 && /can't open file .*cached\.py/.test(r.stderr) ? start() : r;
}

// Why a command of bin/ failed. argparse prints its usage first and Python its traceback: the last line says what went wrong.
export function toolError(name, r) {
  const said = (r?.stderr || "").trim().split("\n").at(-1).replace(new RegExp(`^${name}(?: [\\w-]+)?: (?:error: )?`), "");
  return Object.assign(new Error(said || `${name} stopped with code ${r?.code}.`), { code: r?.code });
}

export function agentIdentity(t, engine) {
  if (engine === "claude") return { symbol: "asterisk", color: t.appearance === "light" ? light.action : dark.action, name: "Claude Code" };
  if (engine === "codex") return { symbol: "slashes", color: t.doing, name: "Codex" };
  if (engine === "agy" || engine === "antigravity") return { symbol: "sparkle", color: t.attention, name: "Antigravity" };
  return { symbol: "grid", color: t.review, name: engine || "Unknown engine" };
}

// font_family accepts one installed family. Use Herdr's configured fonts for the generic fallbacks.
export function resolveType(installed, settings = {}) {
  const available = new Set(installed);
  const pick = (stack, fallback) => stack.split(",").find(name => available.has(name)) || fallback;
  return Object.freeze({ ...type, ui: pick(type.ui, settings.ui_font_family || settings.ui_font || "Geist"), data: pick(type.data, settings.font_family || settings.font || "JetBrains Mono") });
}
