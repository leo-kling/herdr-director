// Director: the words each engine uses for its own settings, and small formatters for the headers.
import { agentIdentity } from "./director.js";

export function engineTint(key, t) {
  return agentIdentity(t, key).color;
}

export function engineReview(engine) {
  const tip = engine === "codex"
    ? "Codex reviews requests. Writes outside the workspace may need approval."
    : "Claude reviews tools. Access outside the project may need approval.";
  return { label: "Engine review", tip, danger: false };
}

// Keep every real ID addressable, including saved values and pins. Only collapse rows
// when both the ID stem and the visible name agree, and the CLI knows the level.
function groupVariants(rows, order, defaultId, pinned) {
  const groups = new Map();
  for (const { id, label } of rows.values()) {
    const match = /^(.+) \(([^()]+)\)$/.exec(label);
    const level = match?.[2].toLowerCase();
    if (!order.includes(level) || !id.endsWith("-" + level)) continue;
    const stem = id.slice(0, -level.length - 1);
    if (!stem) continue;
    const key = JSON.stringify([stem, match[1]]);
    const group = groups.get(key) || { stem, label: match[1], variants: new Map() };
    group.variants.set(level, id);
    groups.set(key, group);
  }
  for (const { stem, label, variants } of groups.values()) {
    const ids = [...variants.values()];
    const efforts = order.filter(e => variants.has(e));
    const bare = rows.get(stem)?.label === label ? stem : "";
    const id = bare || pinned.find(p => ids.includes(p)) || (ids.includes(defaultId) && defaultId) || ids[0];
    const row = { id, label, variants, efforts, bare };
    if (bare) rows.set(bare, row);
    for (const [level, value] of variants) {
      // A single fixed variant keeps its original name in the menu.
      rows.set(value, { ...row, label: !bare && ids.length === 1 ? rows.get(value).label : label, level });
    }
  }
}

// Settings reads a projection of the draft. Only an explicit choice writes back to it.
export function modelPicker(engine, draft, catalog, defaults, pinned, savedId) {
  const agy = engine === "agy", rows = new Map(catalog.models.map(m => [m.id, m]));
  // The defaults lookup can precede the first agy catalog refresh and only know a label.
  const defaultId = agy && !rows.has(defaults.modelId)
    ? catalog.models.find(m => m.label === defaults.model)?.id : defaults.modelId;
  if (agy) groupVariants(rows, catalog.efforts, defaultId, pinned);
  const menuId = id => rows.get(id)?.id || id;
  const ids = new Set([...pinned, ...rows.keys(), draft.model].filter(Boolean).map(menuId));
  // Hide only menu entries. Default still needs the exact model's effort and permission settings.
  const fixedIds = new Set();
  if (engine === "claude") {
    for (const { target } of rows.values()) {
      if (!target || rows.get(target)?.target) continue;
      if (target === draft.model || target === savedId || pinned.includes(target)) fixedIds.add(target);
      else ids.delete(target);
    }
  }
  const current = menuId(draft.model);
  const selected = rows.get(draft.model || defaultId);
  const levelsFor = row => Array.isArray(row?.efforts) ? row.efforts : catalog.efforts;
  const levels = levelsFor(selected);
  const level = (draft.model && selected?.level) || draft.effort;
  let fallback = defaults.effort;
  if (agy && draft.model) {
    if (!selected?.variants || selected.bare) fallback = "";
  } else if (defaults.effortSource !== "config") {
    if (draft.model && draft.model !== defaultId && defaults.effortSource === "last_session") fallback = "";
    fallback = selected?.default_effort || fallback;
  }
  if (selected && !levels.includes(fallback)) fallback = "";

  function chooseModel(value) {
    if (current === value) return;
    const next = rows.get(value || defaultId);
    const keep = catalog.loading || levelsFor(next).includes(level);
    draft.model = (value && keep && next?.variants?.get(level)) || value;
    draft.effort = keep && !(value && next?.variants) ? level : "";
  }
  function chooseEffort(value) {
    if (!selected?.variants) {
      draft.effort = value;
      return;
    }
    // Never invent a bare ID. Without one, Default hands both choices back to agy.
    draft.model = value ? selected.variants.get(value) : draft.model && selected.bare;
    draft.effort = "";
  }
  return { rows, ids, fixedIds, current, selected, levels, level, fallback, chooseModel, chooseEffort };
}

// Claude Code permission modes (`permissionMode` in its transcript): [label, tooltip].
const PERMISSION = {
  default: ["Default permissions", "Asks before edits and commands"],
  acceptEdits: ["Accept edits", "Edits files without asking; asks before commands"],
  plan: ["Plan mode", "Read-only: plans, does not edit"],
  auto: ["Engine review", engineReview("claude").tip],
  bypassPermissions: ["Bypass permissions", "--dangerously-skip-permissions: acts without asking"],
  dontAsk: ["Don't ask", "Refuses anything not pre-approved"],
};

// {label, tip, danger} of a Claude Code permission mode (raw string from director-status).
export function claudePermission(mode) {
  const p = PERMISSION[mode];
  if (p) return { label: p[0], tip: p[1], danger: mode === "bypassPermissions" };
  return { label: String(mode), tip: "Permission mode", danger: false };
}

// Codex access preset from its approval policy and sandbox (turn_context of the rollout).
export function codexAccess(approval, sandbox) {
  if (approval === "never" && sandbox === "danger-full-access") {
    return { label: "Full access", tip: "--dangerously-bypass-approvals-and-sandbox: no approvals, no sandbox", danger: true };
  }
  if (approval === "on-request" && sandbox === "workspace-write") {
    return { label: "Auto", tip: "Approvals: on-request · Sandbox: workspace-write", danger: false };
  }
  if (approval === "on-request" && sandbox === "read-only") {
    return { label: "Read only", tip: "Approvals: on-request · Sandbox: read-only", danger: false };
  }
  const text = `Approvals: ${approval || "?"} · Sandbox: ${sandbox || "?"}`;
  return { label: text, tip: text, danger: sandbox === "danger-full-access" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");

// "Dec 8", and "Dec 8, 2025" in another year.
export function shortDate(at, now = Date.now()) {
  const d = new Date(at), year = d.getFullYear();
  return `${MONTHS[d.getMonth()]} ${d.getDate()}` + (year === new Date(now).getFullYear() ? "" : `, ${year}`);
}

// Minutes as "42 min", "2 h" or "1 h 46 min". Nothing for none.
export function duration(minutes) {
  if (!Number.isInteger(minutes) || minutes <= 0) return "";
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(" ");
}

// "14:05" when the reset is today, else "Dec 8, 14:05" (local time, 24 h).
export function fmtReset(epochSec, now = Date.now()) {
  if (epochSec == null || !Number.isFinite(Number(epochSec))) return null;
  const d = new Date(Number(epochSec) * 1000), n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return same ? hm : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hm}`;
}

// Token counts: "950", "92k", "1.2M", "1M" (no trailing ".0").
export function tok(n) {
  if (n == null || !Number.isFinite(Number(n))) return "?";
  const v = Number(n);
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(Math.round(v));
}

// "Dec 8, 14:05", or nothing without a date.
export function dateTime(at) {
  const d = new Date(at);
  return at && Number.isFinite(d.getTime()) ? `${MONTHS[d.getMonth()]} ${d.getDate()}, ${pad(d.getHours())}:${pad(d.getMinutes())}` : "";
}

// How every page writes a moment, given in ms or as an ISO date: "just now", "5 min ago", "2 h ago", then the date.
export function ago(at, now = Date.now()) {
  const ms = typeof at === "string" ? Date.parse(at) : at;
  if (ms == null || !Number.isFinite(Number(ms))) return null;
  const s = Math.max(0, Math.round((now - Number(ms)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return shortDate(Number(ms), now);
}

// Tooltip name of a usage limit window ("5h", "week", "week opus", "day"…).
export function limitTip(label) {
  if (label === "5h") return "5-hour usage limit";
  if (label === "week") return "Weekly usage limit";
  if (label === "day") return "Daily usage limit";
  const m = /^week (.+)$/.exec(label || "");
  if (m) return `Weekly ${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} usage limit`;
  return `${label} usage limit`;
}

// ── Plan usage words, shared by the Dev Team badge tooltips and the side panel's Plan usage card ──
export function usageAge(limit, now = Date.now()) {
  if (!limit?.show_age && !limit?.stale) return null;
  return limit.measured_at ? ago(limit.measured_at * 1000, now) : "age unknown";
}

const USAGE_HIGH = 75, USAGE_OUT = 90; // % used: "Getting high", then "Nearly out"
// Projected % used at the reset, at the current rate: "Getting high" from 85, "Burning fast" from 100, "Plenty left" up to 60.
const PACE_HIGH = 85, PACE_OUT = 100, PACE_PLENTY = 60, USAGE_PLENTY = 50;
const PACE_MIN = 0.05; // share of the window that must be gone before its rate means anything

// Window length in seconds from its label ("5h", "week", "week opus", "day", "2d", "90m"); null when unknown.
export function windowSeconds(label) {
  const text = String(label ?? "");
  if (/^week\b/.test(text)) return 7 * 86400;
  if (text === "day") return 86400;
  const m = /^(\d+)([mhd])$/.exec(text);
  return m ? Number(m[1]) * { m: 60, h: 3600, d: 86400 }[m[2]] : null;
}

// What the window is called in "31% of the week gone".
function windowNoun(label) {
  const text = String(label ?? "");
  if (/^week\b/.test(text)) return "week";
  if (text === "day" || /^\d+h$/.test(text)) return text;
  return `${text} window`;
}

// How fast a window is being used (now in ms): {used, elapsed, projected, outAt}.
// elapsed: share of the window gone (0–1), null without a known length and a reset within it;
// projected: % used at the reset at this rate, counting at least PACE_MIN of the window as gone;
// outAt: epoch seconds when it would reach 100% at that same rate, only if that comes before the reset.
export function usagePace(limit, now = Date.now()) {
  const used = Number(limit?.percent);
  const length = windowSeconds(limit?.label), reset = Number(limit?.resets_at);
  const pace = { used, elapsed: null, projected: null, outAt: null };
  if (limit?.stale || !Number.isFinite(used) || !length || limit?.resets_at == null || !Number.isFinite(reset)) return pace;
  const nowSec = now / 1000, left = reset - nowSec;
  if (left > length * 1.02) return pace; // a reset further away than the window is long: not this window's
  pace.elapsed = Math.max(0, Math.min(1, 1 - left / length));
  // Early in a window, floor the time gone so a burst still projects (conservatively) instead of reading calm.
  const gone = Math.max(pace.elapsed, PACE_MIN);
  pace.projected = used / gone;
  if (used > 0 && used < 100) {
    const outAt = nowSec + ((100 - used) / used) * gone * length;
    if (outAt < reset) pace.outAt = Math.round(outAt);
  }
  return pace;
}

// Verdict of one window: {level: "ok"|"high"|"out", label, text, rank} (rank: higher is worse).
function windowVerdict(limit, now) {
  const { used, projected, outAt } = usagePace(limit, now);
  if (used >= USAGE_OUT) return { level: "out", label: "Nearly out", text: "Nearly out", rank: 4 };
  if (projected != null && projected >= PACE_OUT) {
    const at = outAt != null ? fmtReset(outAt, now) : null;
    return { level: "high", label: "Burning fast", rank: 3,
      text: at ? `Burning fast: out around ${at} at this pace` : "Burning fast" };
  }
  if (used >= USAGE_HIGH || (projected != null && projected >= PACE_HIGH)) {
    return { level: "high", label: "Getting high", text: "Getting high", rank: 2 };
  }
  // Without a pace (no reset time, or too early in the window), the share used alone decides.
  if (used < USAGE_PLENTY && (projected == null || projected <= PACE_PLENTY)) {
    return { level: "ok", label: "Plenty left", text: "Plenty left", rank: 0 };
  }
  return { level: "ok", label: "On track", text: "On track", rank: 1 };
}

// Overall verdict over the windows that report a percentage, from the worst one; null when none does.
// {level, label (short, for tight rows), text (full, names the window when several are shown), window}.
export function usageStatus(limits, now = Date.now()) {
  const shown = usageLimits(limits).filter(l => !l.stale);
  if (!shown.length) return null;
  let worst = null, window = null;
  for (const l of shown) {
    const v = windowVerdict(l, now);
    if (!worst || v.rank > worst.rank) [worst, window] = [v, l];
  }
  const named = shown.length > 1 && worst.rank > 0;
  return { level: worst.level, label: worst.label, window: window.label,
    text: named ? `${limitTitle(window)}: ${worst.text}` : worst.text };
}

// The two limits a row has room for: the first two, or the first and the worst one when it comes later.
export function usageBars(limits, now = Date.now()) {
  const rank = (l) => l.stale ? -1 : windowVerdict(l, now).rank;
  const [first, ...rest] = usageLimits(limits);
  if (!rest.length) return first ? [first] : [];
  const worst = rest.reduce((a, b) => rank(b) > rank(a) ? b : a);
  return [first, rank(worst) > Math.max(rank(first), rank(rest[0])) ? worst : rest[0]];
}

// An account whose sign-in is gone. command: what director-status says to type, for this very account.
export const SIGNED_OUT = "Signed out";
export const signInTip = command => `${SIGNED_OUT}. To sign in, type this in a terminal: ${command}`;

// Plain verdict text ("Plenty left", "Week: Burning fast: out around Dec 21 14:00 at this pace"…); null without data.
export function usageVerdict(limits, now = Date.now()) {
  return usageStatus(limits, now)?.text ?? null;
}

// "danger", "attention" or null for a share used: what turns red or amber in a line that has room for one number.
export const usageTone = percent => percent >= 95 ? "danger" : percent >= 80 ? "attention" : null;

// "31% of the week gone", or null when the window's length or reset is unknown.
export function usagePaceText(limit, now = Date.now()) {
  const { elapsed } = usagePace(limit, now);
  return elapsed == null ? null : `${Math.round(elapsed * 100)}% of the ${windowNoun(limit.label)} gone`;
}

// Text bar of the share used: "▓▓▓░░░░░░░" for 31 % on 10 cells.
export function usageBar(percent, cells = 10) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  const full = Math.round((p / 100) * cells);
  return "▓".repeat(full) + "░".repeat(cells - full);
}

// Short window name: "5h", "Week", "Day", "Week opus"…
export function limitName(label) {
  const text = String(label ?? "?");
  return /^\d/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1);
}

// The windows that report a percentage, 5h first, then day, then week, then the others in their order.
// `model`: the model group of a limit whose window another limit of the account also has (Antigravity).
export function usageLimits(limits) {
  const rank = (l) => ({ "5h": 0, day: 1, week: 2 })[l.label] ?? 3;
  const shown = (Array.isArray(limits) ? limits : []).filter((l) => Number.isFinite(l?.percent));
  return shown.map((l, i) => [l.group && shown.some((o) => o !== l && o.label === l.label) ? { ...l, model: l.group } : l, i])
    .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j).map(([l]) => l);
}
const limitTitle = (limit) => limitName(limit.label) + (limit.model ? ` · ${limit.model}` : "");

// "Week ▓▓▓▓▓▓░░░░ 58% used · 31% of the week gone · resets Dec 22 09:00".
export function usageLine(limit, now = Date.now()) {
  const age = usageAge(limit, now);
  if (age) return `${limitTitle(limit)} ${Math.round(limit.percent)}% · ${age}`;
  const reset = fmtReset(limit.resets_at, now), pace = usagePaceText(limit, now);
  return `${limitTitle(limit)} ${usageBar(limit.percent)} ${Math.round(Number(limit.percent))}% used`
    + (pace ? ` · ${pace}` : "") + (reset ? ` · resets ${reset}` : "");
}
