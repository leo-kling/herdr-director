// The bar owns both timers, even when neither the dialog nor the page is visible.
import { appHome, exec } from "herdr";
import { dateTime } from "./terms.js";

export const awakeLabel = "Keep this computer awake";
export const awakeHint = "Keep this tab and the lid open. The screen can lock and turn off.";
export const batteryWarning = "On battery. Plug in to avoid running out of power.";
export const awakeUntil = timer => `Awake until ${dateTime(timer.until * 1000)}`;
export function awayDeadline(preset, custom) {
  const now = Date.now();
  if (preset === "1h" || preset === "4h") return Math.floor(now / 1000) + (preset === "1h" ? 3600 : 14400);
  const date = new Date(now);
  if (preset === "tomorrow") {
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
  } else {
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(custom)) return null;
    const [y, m, d, h, min] = custom.split(/\D/).map(Number);
    date.setFullYear(y, m - 1, d);
    date.setHours(h, min, 0, 0);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d
      || date.getHours() !== h || date.getMinutes() !== min || date.getTime() <= now) return null;
  }
  return date.getTime() / 1000;
}

async function awakeCall(action, value) {
  const home = appHome();
  try {
    const r = await exec("python3", ["-IS", home + "/mods/director/awake.py", home + "/data/director", action,
      ...(value == null ? [] : [String(value)])], { timeout: 8000 });
    if (r.code === 0) return JSON.parse(r.stdout);
  } catch {}
  return { error: "Cannot check the keep-awake timer. This computer may sleep." };
}

export function checkBattery(view, cx) {
  cx.spawn(async cx => {
    view.onBattery = (await awakeCall("battery")).battery;
    cx.notify();
  });
}

export async function startTimer(owner, until) {
  if (!owner?.folder || owner.view?.closed) throw new Error("Return to this project's Director tab.");
  const folder = owner.folder;
  const { id, error } = await awakeCall("start", until);
  if (!id) throw new Error(error || "Could not start the keep-awake timer.");
  if (owner.folder !== folder || owner.view?.closed) {
    await awakeCall("stop", id);
    throw new Error("Return to this project's Director tab.");
  }
  return { id, until, folder, last: Date.now() };
}

export const cancelTimer = timer => awakeCall("stop", timer.id);

export async function stopTimer(owner, key, timer = owner?.[key]) {
  if (!timer || owner[key] !== timer) return;
  delete owner[key];
  await cancelTimer(timer); // no more pulses even if cleanup failed
}

export function releaseTimers(owner) {
  return Promise.all([stopTimer(owner, "awakeAway"), stopTimer(owner, "awakeFlows")]);
}

export function followTimers(owner, cx) {
  if (!owner?.awakeAway && !owner?.awakeFlows) return;
  const now = Date.now();
  for (const key of ["awakeAway", "awakeFlows"]) {
    const timer = owner[key];
    if (!timer) continue;
    if (timer.folder !== owner.folder || now >= timer.until * 1000) {
      cx.spawn(() => stopTimer(owner, key, timer));
      cx.notify();
    } else if (!timer.error && !timer.checking && (now < timer.last || now - timer.last >= 15000)) {
      timer.last = now;
      timer.checking = true;
      cx.spawn(async cx => {
        const { error } = await awakeCall("pulse", timer.id);
        timer.checking = false;
        if (error && owner[key] === timer) {
          timer.error = error;
          cx.notify();
        }
      });
    }
  }
}
