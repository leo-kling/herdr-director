// The dialog of the power button: quits Herdr, and first stops the agents if the user says so.
// Herdr's core runs the agents, not its window: a window that closes stops nothing.
import { agents, closeOverlay, exec, panes, props, run, spaces, terminals, window } from "herdr";
import { button, keyRouter, line, statusIcon, text, uiIcon } from "./components.js";
import { PROJECT, ROLE, localTerminal, once, stateOf, toolPath } from "./common.js";
import { dialogBlock, dialogFrame } from "./dialogs.js";

const SPACES_MS = 5000, END_MS = 5000, KILL_MS = 8000, QUIT_MS = 10000, STEP_MS = 100;
const isDevTerminal = term => term.labels?.[ROLE] === "dev";
const several = (count, one, more = one + "s") => `${count} ${count === 1 ? one : more}`;
const listed = names => names.length < 4 ? names.join(", ").replace(/, ([^,]*)$/, " and $1") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;

const spacesHere = () => spaces().filter(space => !space.machine);

// Of what closing the tabs ends: the agents, Director's devs too, which have no tab of their own, then the other programs that run in a tab.
function runningHere() {
  const ends = toEnd(spacesHere());
  const states = new Map(once(terminals).filter(term => localTerminal(term) && isDevTerminal(term)).map(term => [term.address, stateOf(term)]));
  for (const agent of agents()) if (ends.has(agent.address)) states.set(agent.address, agent.status);
  const count = state => [...states.values()].filter(found => found === state).length, working = count("working"), waiting = count("blocked");
  const ours = new Set(once(terminals).filter(term => Object.keys(term.labels || {}).some(key => key.startsWith("director."))).map(term => term.address));
  const programs = once(panes).filter(pane => pane.terminal && !pane.terminal.includes("/") && !states.has(pane.terminal) && !ours.has(pane.terminal)
    && pane.program && !pane.program.shell && !pane.program.agent).map(pane => pane.program.name);
  return { working, waiting, open: states.size - working - waiting, programs: [...new Set(programs)] };
}
function runningWords({ working, waiting, open, programs }) {
  const others = [waiting && `${waiting} ${waiting === 1 ? "waits" : "wait"} for you`, open && `${open} ${open === 1 ? "is" : "are"} idle`].filter(Boolean).join(" and ");
  return [`${working ? several(working, "agent is", "agents are") : "No agent is"} working now.`, others && others + ".", programs.length && `Also running: ${listed(programs)}.`].filter(Boolean).join(" ");
}

// Everything that closing the tabs must end. It is listed before: a terminal without its space no longer says where it was.
function toEnd(here) {
  const ids = new Set(here.map(space => space.id)), tabs = new Set(here.flatMap(space => space.tabs.map(tab => tab.id)));
  const shown = new Set(panes().filter(pane => pane.terminal && tabs.has(pane.tab)).map(pane => pane.terminal)), all = terminals().filter(localTerminal);
  const found = new Map(all.filter(term => shown.has(term.address) || ids.has(term.labels?.["herdr.space"]) || isDevTerminal(term)).map(term => [term.address, term]));
  for (let size = -1; size !== found.size;) { // the helpers that an agent started, and theirs
    size = found.size;
    for (const term of all) if (found.has(term.parent)) found.set(term.address, term);
  }
  return found;
}
const terminalName = term => term.labels?.["director.slug"] ? `the dev “${term.labels["director.slug"]}”` : `${term.program?.name || term.name || "a terminal"} (${term.address})`;

// Resolves with the names of what is still there. Nobody asks again: the user has just said yes.
async function endAll(cx) {
  const here = spacesHere(), found = toEnd(here);
  const left = () => terminals().filter(term => localTerminal(term) && found.get(term.address)?.created_ms === term.created_ms);
  const open = () => spaces().filter(space => here.some(({ id }) => id === space.id));
  const until = async (done, ms) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await cx.sleep(STEP_MS); };
  const ask = (name, args) => { try { run(name, args); } catch {} }; // what is still there at the end says that it was refused
  // The leads go first: one that works could start another dev.
  for (const { id } of here) ask("space.close", { id, confirmed: true });
  await until(() => !open().length, SPACES_MS);
  // Director's own stop also says on the ticket that its dev has gone.
  await Promise.all(left().filter(term => isDevTerminal(term) && term.labels["director.slug"] && term.labels[PROJECT]).map(term =>
    exec("python3", [toolPath("director-dev"), "stop", "--", term.labels["director.slug"]], { cwd: term.labels[PROJECT], timeout: 15000 }).catch(() => {})));
  await until(() => !left().length, END_MS);
  for (const term of left()) ask("terminal.kill", { terminal: term.address });
  await until(() => !left().length, KILL_MS);
  return [...open().map(space => `the space “${space.name}”`), ...left().map(terminalName)];
}

export function quitHerdr(view, cx) {
  view.power = { step: "quitting" };
  cx.notify();
  cx.timer.after(QUIT_MS, cx => { view.power = { step: "stuck" }; cx.notify(); });
  run(window()?.platform === "macos" ? "app.quit" : "window.close");
}
// Escape closes the dialog, and Herdr then drops this task: nothing quits after that.
export function endThenQuit(view, cx) {
  view.power = { step: "ending" };
  cx.notify();
  cx.spawn(async cx => {
    const left = await endAll(cx).catch(error => [String(error?.message ?? error)]);
    if (view.closed) return;
    if (!left.length) return quitHerdr(view, cx);
    view.power = { step: "left", left };
    view.directorFocus.get("power-cancel")?.focus();
    cx.notify();
  });
}

export function initPower(view, cx) {
  view.keys = keyRouter(view, cx, {});
  // The keyboard starts on the choice that stops no agent.
  cx.timer.after(0, () => { if (!view.closed) view.directorFocus.get("power-quit")?.focus(); });
}
export function renderPower(view, t) {
  const { step, left = [] } = view.power ?? {}, busy = step === "ending" || step === "quitting", body = [];
  const say = (words, color = t.text) => body.push(dialogBlock(text(t, words, "control", color).whitespace_normal()));
  const warn = words => body.push(dialogBlock(line(8).items_start().child(line(0).h(18).flex_none().child(statusIcon(t, "warning")))
    .child(text(t, words, "control", t.attention).min_w(0).whitespace_normal())));
  const choice = (label, words) => body.push(dialogBlock(text(t, label, "control", t.text).font_medium(), text(t, words, "control", t.secondary).whitespace_normal()).gap(2));
  if (step === "left") {
    warn(`Herdr is still open, because this did not stop: ${listed(left)}.`);
    say("Try again, or quit and let it go on in the background.", t.secondary);
  } else if (step === "stuck") warn("Herdr did not close. Close its window yourself.");
  else if (step === "ending") say("Closing every tab…");
  else if (step === "quitting") say("Quitting Herdr…");
  else {
    say(runningWords(runningHere()));
    choice("Close all tabs and quit", "Stops the agents and terminals of every tab on this computer, and Director’s devs. What a program has not saved is lost.");
    choice("Quit only", "Agents and terminals go on in the background. They are there when you open Herdr again.");
    const texts = view.unsavedTexts();
    if (texts.length) warn(`What you typed in Director and did not send is lost with both: ${listed(texts)}.`);
    if (once(spaces).some(space => space.machine)) say("Spaces on other machines are not touched.", t.muted);
  }
  return dialogFrame(view, t, "power", { title: "Quit Herdr?", icon: uiIcon(t, "power", 16, t.secondary), about: "", close: !busy, body, actions: [
    button(t, view, "power-cancel", "Cancel", busy ? null : () => closeOverlay(props().overlay), "ghost", null, { tip: "Keep Herdr open (Esc)" }),
    button(t, view, "power-all", step === "left" ? "Try again" : "Close all tabs and quit", busy ? null : (_, cx) => endThenQuit(view, cx), "danger", null, { loading: step === "ending", tip: "Agents stop" }),
    button(t, view, "power-quit", "Quit only", busy ? null : (_, cx) => quitHerdr(view, cx), "primary", null, { loading: step === "quitting", tip: "Agents go on" }),
  ] });
}
