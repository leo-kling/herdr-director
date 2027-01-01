// Feed GPUI recorders through the same component and theme code as the native views.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as accent from "../mods/director/accent.js";
import { oneLine, plain } from "../mods/director/chat-model.js";
import * as tokens from "../mods/director/director.js";
import * as flow from "../mods/director/flow.js";
import * as terms from "../mods/director/terms.js";

// A screen's code is spread over several files that import each other. The tests run them as one script.
const PARTS = {
  tickets: ["ticket-request", "ticket-model", "ticket-filters", "ticket-page", "new-ticket", "ticket-actions", "ticket-toolbar", "ticket-board", "tickets"],
  chat: ["chat-model", "chat"],
  notes: ["common", "notes"], // for a side panel loaded on its own
  workflows: ["awake", "workflows"],
  main: ["common", "awake", "notes", "dialogs", "power-button", "addons", "power", "settings", "pins", "overview", "commands", "proposal", "startup", "offer", "shell", "cover", "ticket-request", "decisions", "main"],
};
const read = part => readFileSync(new URL("../mods/director/" + part + ".js", import.meta.url), "utf8");
// The fakes of exec read the command and its arguments: the launcher that cachedPython puts before some of them is dropped here, once.
const withoutLauncher = (run, home, name, args, options, env = []) =>
  run(env.length ? "env" : "python3", [...env, ...env.length ? ["python3"] : [], `${home}/mods/director/bin/${name}`, ...args], options);
export const moduleSource = (name, launcher = false) => (PARTS[name] ?? [name]).map(part =>
  (launcher ? read(part) : read(part).replaceAll("cachedPython(", () => `(${withoutLauncher})(`)).replace(/^import {.*$/gm, "").replace(/^export (default )?/gm, "")).join("\n");

// Without a result, all that the module itself exports: a new component needs no change here.
function load(name, result, imports) {
  const own = () => [...read(name).matchAll(/^export (?:async )?(?:const|let|function|class) (\w+)/gm)].map(match => match[1]);
  // In a block, so a module may use a name that another one exports.
  return Function(...Object.keys(imports), `{ ${moduleSource(name)}\nreturn ${result || `({ ${own().join(", ")} })`} }`)(...Object.values(imports));
}

/* Measured in a real window: a command or a sleep belongs to the view it was started from, even in a task without an
 * owner. Once that view has closed, the command still runs to its end but its answer is never delivered, and nothing
 * after the await runs. Reading or writing a file does answer. A reload can also replace a view without calling its
 * close(), and keep the module when two reloads follow closely: tests set view.dropped for that. */
export function viewScope() {
  const scope = new AsyncLocalStorage();
  const over = store => Boolean(store?.view.closed || store?.view.dropped);
  const within = (store, fn) => (...args) => scope.run(store, () => fn(...args));
  return {
    run: (view, fn) => scope.run({ view }, fn),
    view: () => scope.getStore()?.view,
    // A timer of a closed view never fires again.
    closed: () => { const store = scope.getStore(); return () => over(store); },
    // A callback keeps the view that registered it.
    bind(fn) {
      const store = scope.getStore();
      return store && typeof fn === "function" ? within(store, fn) : fn;
    },
    // The result of drain() must not wait for a task that can never go on.
    task(fn) {
      const store = scope.getStore();
      if (!store) return fn();
      return new Promise((resolve, reject) => {
        scope.run({ view: store.view, stop: resolve }, async () => { try { resolve(await fn()); } catch (error) { reject(error); } });
      });
    },
    host: fn => async (...args) => {
      const store = scope.getStore();
      try { return await fn(...args); } finally {
        if (over(store)) { store.stop?.(); await new Promise(() => {}); }
      }
    },
  };
}

// host: what team.js, chat.js and agents.js take from Herdr and gpui-base beyond the plain elements. Without it, no project has a team.
// The words for the time of a ticket: the overview takes them from ticket-model.js, which needs a window.
const timeSource = read("ticket-model"), timeStart = timeSource.indexOf("export const overEstimate");
export const timeWords = Function("duration", timeSource.slice(timeStart, timeSource.indexOf("export const commentRequired")).replace(/^export /gm, "")
  + "\nreturn { estimateWords, isLate, lateWords, leftWords, stepWords };")(terms.duration);

export function directorHost(element, shared = () => null, viewport = { height: 800, zoom: 1 }, host = {}) {
  const directorTheme = load("theme", "directorTheme", {
    ...tokens, ...accent, shared, fonts: () => ["Helvetica Neue", "Menlo"], settings: () => ({}), theme: () => host.theme?.() ?? {},
  });
  // Rows of a lazy list are drawn at once here: all of them, unless the test says which part is on screen.
  const lazy = (id, count, sizes, key, render) => element().id(id).children(render(host.range?.(id, count) ?? { start: 0, end: count }));
  const State = { new: ({ value = "" } = {}) => ({ on() {}, value: () => value, set_value(next) { value = next; }, set_selected_range() {}, selected_range: () => ({ start: 0, end: 0 }), set_auto_grow() {}, focus() {}, blur() {}, release() {} }) };
  const path = () => new Proxy({}, { get: (_, method) => (...args) => { if (method === "build") return host.path?.() ?? {}; host.draw?.(method, args); return path(); } });
  const base = { ...tokens, window: { viewport_size: () => ({ width: 1300, ...viewport }), paint_path: () => element() }, settings: () => ({ zoom: viewport.zoom }),
    hostWindow: () => ({ platform: host.platform ?? "macos" }), focused: () => host.focused?.() ?? null, panes: () => host.panes?.() ?? [], run: (...args) => host.run?.(...args), PathBuilder: { fill: path, stroke: path }, v_virtual_list: lazy, Scrollbar: { vertical: () => element() },
    ScrollHandle: { new: () => ({ scroll_to_item() {}, release() {} }) },
    VirtualListScrollHandle: { new: () => ({ scroll_to_item() {}, offset: () => ({ x: 0, y: 0 }), release() {} }) }, InputState: State, TextareaState: State,
    ...Object.fromEntries(["Switch", "Input", "Textarea", "Popup"].map(name => [name, { new: element }])),
    ...Object.fromEntries(["div", "h_flex", "v_flex", "image", "svg"].map(name => [name, element])), ...host.ui };
  const components = {};
  for (const name of ["icons", "controls", "menu", "rows", "keys", "components"]) Object.assign(components, load(name, null, { ...base, ...components }));
  // The frame of a page of the Board tab: the one of the running view (host.page), or alone when the owner is only a stand-in.
  const alone = load("shell", "({ viewHeader, pageFrame })", { ...base, ...components, localStorage: { getItem: () => null } });
  const page = Object.fromEntries(Object.keys(alone).map(name => [name, (...args) => (host.page?.() ?? alone)[name](...args)]));
  const team = load("team", "({ TeamPart, leftMembers, readTeam, teamOf, teammate, teamPath, parseTeam, memberArgs, memberFields, memberError, avatarArg, freeName, doing, ROLES, READY_TEAMS })", {
    ...tokens, ...components, ...page, div: element, h_flex: element, v_flex: element, createHash, settings: () => ({ zoom: viewport.zoom }),
    ...Object.fromEntries(["Popup", "Input", "Textarea", "ScrollHandle"].map(name => [name, { new: element }])),
    pickFiles: async () => null, exec: async () => ({ code: 1 }), readTextFile: async () => null,
    appHome: () => "/app", ...host });
  const local = load("local", null, { ...tokens, ...components, ...terms, div: element, h_flex: element, v_flex: element, pickFiles: async () => null, exec: async () => ({ code: 1 }), appHome: () => "/app", ...host });
  const agents = load("agents", "({ AgentsPart, acpCatalog, acpDefaults, addRows, agentsCommand, asksModel, hostedModel, splitCommand })", {
    ...tokens, ...components, ...terms, ...local, div: element, h_flex: element, v_flex: element, v_virtual_list: (id, count, sizes, key, render) =>
      element().id(id).children(render({ start: 0, end: count })), Scrollbar: { vertical: () => element() }, Input: { new: element },
    ScrollHandle: { new: () => ({ scroll_to_item() {}, release() {} }) }, VirtualListScrollHandle: { new: () => ({ scroll_to_item() {}, release() {} }) }, InputState: { new: () => ({ on() {}, value: () => "", blur() {}, release() {} }) },
    settings: () => ({ zoom: viewport.zoom }), exec: async () => ({ code: 1 }), appHome: () => "/app", ...host });
  const connections = load("connections", "({ ConnectionsPart, connectCommand, connectionState, passPrivately })", {
    ...tokens, ...components, ...agents, ...terms, div: element, h_flex: element, v_flex: element, Input: { new: element }, ScrollHandle: { new: () => ({ scroll_to_item() {}, release() {} }) },
    InputState: {}, writeTextFile: async () => null, settings: () => ({ zoom: viewport.zoom }), exec: async () => ({ code: 1 }), appHome: () => "/app", ...host });
  const chat = load("chat", "({ ChatPart, leftChats, chatPath, blocks, excerpt, plain, pieces, handlesOf, rowsOf, dayName, sections, mentionAt, listed, addressed, foldOf, standing, statusOf, waited, pollOf, keptOf, MARKS })", {
    ...tokens, ...components, ...page, ...team, ...terms, div: element, h_flex: element, v_flex: element, settings: () => ({ zoom: viewport.zoom }),
    ScrollHandle: { new: element }, exec: async () => ({ code: 1 }), readTextFile: async () => null, appHome: () => "/app", ...host });
  const a2a = { oneLine, plain };
  for (const name of ["a2a-model", "a2a-talk", "a2a"]) Object.assign(a2a, load(name, null, { ...tokens, ...components, ...page, ...terms, ...connections, ...a2a, div: element, v_flex: element, image: element, watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }), createHash,
    settings: () => ({ zoom: viewport.zoom }), ScrollHandle: { new: () => ({ scroll_to_item() {}, release() {} }) }, exec: async () => ({ code: 1 }), readTextFile: async () => null, appHome: () => "/app", ...host }));
  // The header and the frame of a page, without the rest of the shell.
  const shell = read("shell").match(/^export function viewHeader[\s\S]*?^export function pageFrame[\s\S]*?^}/m)[0].replace(/^export /gm, "");
  const frame = Function("tokens", "components", "h_flex", "v_flex", "div", `const { size, type } = tokens, { iconButton, keyText, line, text, toastLayer, uiIcon } = components;\n${shell}\nreturn { viewHeader, pageFrame };`)(tokens, components, element, element, element);
  return { settings: () => ({ zoom: viewport.zoom }), Popup: base.Popup, ...tokens, ...accent, ...terms, ...timeWords, ...components, ...team, ...local, ...agents, ...connections, ...chat, ...a2a, ...frame, directorTheme, svg: element, theme: () => host.theme?.() ?? {}, layout: () => host.layout?.() ?? null,
    v_virtual_list: base.v_virtual_list, Scrollbar: base.Scrollbar, VirtualListScrollHandle: base.VirtualListScrollHandle };
}

// The Workflows page and its drawing. host: exec, the input states and the ticket helpers.
export function workflowsHost(element, host) {
  const base = directorHost(element, undefined, undefined, { ui: { InputState: host.InputState, TextareaState: host.TextareaState } });
  const path = () => new Proxy({}, { get: (_, key) => key === "build" ? () => "path" : () => path() });
  const shared = { ...base, ...flow, div: element, h_flex: element, v_flex: element, settings: () => ({ zoom: 1 }), appHome: () => "/app", ...terms };
  const canvas = load("canvas", "({ FlowCanvas, canvasParts, nodeIcon, runIcon, runName })", { ...shared, View: class {}, PathBuilder: { stroke: path },
    window: { paint_path: element } });
  return { ...base, ...canvas, ...load("workflows", "({ WorkflowsPart, cli, workflowCommand, when, took, liveRun, waitingFor, askTicket, readField })", { ...shared, ...canvas,
    ...Object.fromEntries(["ScrollHandle"].map(name => [name, { new: element }])), pickFiles: async () => null, ...host }) };
}
