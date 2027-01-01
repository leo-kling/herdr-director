// Run with node --test tests/editor_files.test.mjs. Filesystem and Git checks use temporary folders.
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import { directorHost, moduleSource } from "./director-host.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import * as git from "../mods/director/gitstat.js";
import * as terms from "../mods/director/terms.js";
import { strict } from "./helpers/strict.mjs";
import { host as ticketHost, ticket } from "./ticket-host.js";

// Inject Herdr's bare imports without installing packages or touching the live mod.
function load(name, part, imports) {
  return Function(...Object.keys(imports), `{ ${moduleSource(name)}\nreturn ${part} }`)(...Object.values(imports));
}

function ui() {
  const icons = [], labels = [], clicks = new Map(), lists = [], heights = new Map();
  const tooltips = [], loops = [], keys = new Map(), colors = new Map(), transitions = [], fills = [], limits = new Map(), rounded = new Map(), scrolls = new Map(), ids = new WeakMap();
  let settingsCalls = 0, inRow = false;
  function element(path) {
    if (typeof path === "string" && path.endsWith(".svg")) icons.push(path);
    let id, color;
    const el = strict({}, { get: (_, method) => (...args) => {
      if (method === "id") ids.set(el, id = args[0]);
      if (method === "overflow_x_scroll") scrolls.set(id, []);
      if (method === "child" && scrolls.has(id)) scrolls.get(id).push(ids.get(args[0]));
      if (method === "text_color") color = args[0];
      if (method === "bg") fills.push(args[0]);
      if (method === "transition") transitions.push([id, args[0], args[1].duration]);
      if (method === "h") heights.set(id, args[0]);
      if (method === "max_h") limits.set(id, args[0]);
      if (method === "rounded") rounded.set(id, args[0]);
      if (method === "on_size_change") args[0]({ width: 480, height: 600 }, { notify() {} });
      if (method === "child" && ["string", "number"].includes(typeof args[0])) { labels.push(String(args[0])); colors.set(args[0], color); }
      if (method === "on_key_down") keys.set(id, args[0]);
      if (method === "tooltip") tooltips.push(args[0]);
      if (method === "loop") loops.push(args[0]);
      if (method === "on_click" || method === "on_item_click") {
        assert.equal(inRow, false, "lazy rows cannot register handlers");
        clicks.set(id, args[0]);
      }
      return el;
    } });
    return el;
  }
  const v_virtual_list = (id, count, height, key, draw) => {
    lists.push({ id, count, height, key, draw(start, end) {
      inRow = true;
      try { return draw({ start, end }); } finally { inRow = false; }
    } });
    return element().id(id);
  };
  // A popup draws its trigger, then its content once it is open.
  const Popup = { new: (_, trigger) => element().child(trigger) };
  const imports = {
    div: element, v_flex: element, h_flex: element, Editor: { new: element }, Scrollbar: { vertical: element }, v_virtual_list,
    settings() { settingsCalls++; return { font_family: "Test", zoom: 1.5 }; },
    ...directorHost(element, undefined, undefined, { ui: { v_virtual_list, Popup } }), shared: () => false, home: () => "/home", props: () => ({}),
  };
  return { imports, icons, labels, clicks, keys, lists, heights, tooltips, loops, colors, transitions, fills, limits, rounded, scrolls, settingsCalls: () => settingsCalls };
}

function fixture(t) {
  const dir = mkdtempSync(tmpdir() + "/director-test-"), file = dir + "/__proto__", drafts = dir + "/data/director/drafts";
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(file, "disk");
  const tasks = [], cx = { notify() {}, stop_propagation() {}, spawn(fn) { tasks.push(fn(cx)); } };
  async function flush() { while (tasks.length) await tasks.shift(); }
  const view = ui(), controls = {};
  const read = path => existsSync(path) ? readFileSync(path, "utf8") : null;
  const EditorPart = load("editor", "EditorPart", {
    ...view.imports, appHome: () => dir, closeOverlay: id => { controls.closed = id; },
    exec: async (cmd, args) => {
      assert.equal(cmd, "python3");
      if (controls.stat && args[2].includes("os.stat(")) return controls.stat;
      return { code: 0, stdout: execFileSync(cmd, args, { maxBuffer: 8 << 20 }).toString() };
    },
    readTextFile: async path => read(path),
    writeTextFile: async (path, text, expected) => {
      if (path === file) await controls.beforeSave?.();
      else {
        assert.ok(path.startsWith(drafts + "/"));
        await controls.beforeDraft?.();
      }
      if (read(path) !== expected) throw Error("stale snapshot");
      writeFileSync(path, text);
    },
    EditorState: { new: ({ value, syntax }) => ({
      syntax, selected_range() { return this.selection; }, set_selected_range(sel) { this.selection = sel; },
      value: () => value, on(name, fn) { this[name] = fn; }, release() {},
      type(text) { value = text; this.change(null, cx); },
    }) },
  });
  async function open(path = file) {
    const editor = new EditorPart();
    editor.follow = () => {};
    editor.findInput = { release() {} };
    editor.overlay = "overlay";
    editor.open(path, cx);
    await flush();
    return editor;
  }
  async function click(editor, id) {
    view.clicks.clear();
    editor.render();
    assert.ok(view.clicks.has(id), id);
    view.clicks.get(id)({}, cx);
    await flush();
  }
  return { file, drafts, controls, cx, open, flush, click, view, read, names: () => readdirSync(drafts) };
}

test("changing appearance recolors syntax without reopening the file or losing a selection or draft", async t => {
  const { open, flush, read, file, view } = fixture(t);
  const editor = await open();
  editor.code.type("unsaved changes");
  editor.code.set_selected_range({ start: 2, end: 5 });
  const old = editor.code;
  const light = view.imports.directorTheme({ theme: () => ({ appearance: "light" }) });
  editor.applyPalette(light);
  assert.notEqual(old.syntax.keyword, editor.code.syntax.keyword);
  assert.equal(editor.code.syntax.keyword, light.review);
  assert.deepEqual(editor.code.selected_range(), { start: 2, end: 5 });
  assert.equal(editor.code.value(), "unsaved changes");
  assert.ok(editor.dirty);
  editor.code.type("edited again");
  assert.equal(editor.text, "edited again");
  assert.equal(read(file), "disk");
  await flush();
});

test("portable size check separates missing, command, permission, oversize and binary errors", async t => {
  const { open, file, controls } = fixture(t);
  assert.equal((await open(file + ".missing")).error, "File not found");
  writeFileSync(file, "é".repeat(500001));
  assert.match((await open()).error, /Too large/);
  writeFileSync(file, "a\0b");
  assert.match((await open()).error, /Binary/);
  for (const [result, message] of [
    [{ code: 1, stderr: "PermissionError: Permission denied" }, /Permission denied/],
    [{ code: 127, stderr: "" }, /python3 exited/], [{ code: 0, stdout: "?" }, /Invalid file size/],
  ]) {
    controls.stat = result;
    assert.match((await open()).error, message);
  }
});

test("checkpoint while dirty, final edit on host close, recovery, failed save and retry", async t => {
  const { open, file, names, drafts, cx, controls, view, read, flush, click } = fixture(t);
  const a = await open();
  assert.equal(a.lang, "text");
  a.code.type("first");
  await flush();
  assert.equal(statSync(drafts).mode & 0o777, 0o700);
  assert.equal(statSync(drafts + "/" + names()[0]).mode & 0o777, 0o600);
  assert.equal(JSON.parse(read(drafts + "/" + names()[0])).text, "first");
  a.code.type("latest");
  await a.close();
  assert.equal(names().length, 1);
  const b = await open();
  b.command("save", null, cx);
  await flush();
  assert.equal(read(file), "disk");
  await b.close(); // dismissing the prompt also preserves the draft
  const c = await open();
  await click(c, "director-editor-recover");
  assert.equal(c.code.value(), "latest");
  controls.beforeSave = () => { throw Error("Permission denied"); };
  c.save(cx);
  await flush();
  c.render();
  assert.ok(view.labels.some(label => /^Failed: .*Permission denied/.test(label)));
  assert.equal(c.dirty, true);
  assert.equal(names().length, 1);
  controls.beforeSave = null;
  c.save(cx);
  await flush();
  assert.equal(c.saveError, null);
  assert.equal(c.dirty, false);
  assert.equal(read(file), "latest");
  assert.deepEqual(names(), []);
});

test("saving one of two editors leaves the other editor's draft available on reopen", async t => {
  const { open, cx, flush, names, read, file, click } = fixture(t);
  const a = await open(), b = await open();
  a.code.type("alpha");
  await flush();
  b.code.type("beta");
  await flush();
  b.backup(cx);
  await flush();
  b.save(cx);
  await flush();
  await a.close();
  await b.close();
  const c = await open();
  assert.equal(read(file), "beta");
  assert.ok(c.recovery && c.conflict);
  assert.equal(c.code.value(), "alpha");
  await click(c, "director-editor-recover");
  c.save(cx);
  await flush();
  assert.equal(read(file), "beta");
  assert.equal(names().length, 1);
});

test("the first editor can close after a second recovered and saved its own version", async t => {
  const { open, flush, cx, click, read, file } = fixture(t);
  const a = await open();
  a.code.type("alpha");
  await flush();
  const b = await open();
  await click(b, "director-editor-recover");
  b.code.type("beta");
  b.save(cx);
  await flush();
  await b.close();
  await a.close();
  const c = await open();
  assert.equal(read(file), "beta");
  assert.ok(c.recovery && c.conflict);
  assert.equal(c.code.value(), "alpha");
});

test("recovery lets me see both drafts and discard just the selected one", async t => {
  const { open, flush, names, drafts, click, view } = fixture(t);
  const a = await open(), b = await open();
  a.code.type("alpha");
  await flush();
  await a.close();
  const [name] = names();
  // A checkpoint from before editors had their own IDs.
  renameSync(drafts + "/" + name, drafts + "/" + name.split(".")[0] + ".7");
  b.code.type("beta");
  await flush();
  await b.close();
  const c = await open();
  const first = c.code.value();
  await click(c, "director-editor-next-draft");
  assert.deepEqual([first, c.code.value()].sort(), ["alpha", "beta"]);
  assert.ok(view.labels.some(label => String(label).includes(first)));
  await click(c, "director-editor-discard");
  assert.equal(names().length, 1);
  assert.equal(c.recovery, true);
  assert.equal(c.code.value(), first);
  await click(c, "director-editor-recover");
  c.code.type("updated");
  await flush();
  await c.close();
  assert.equal(names().length, 1);
  assert.equal((await open()).code.value(), "updated");
});

test("discarding a recovered revision leaves a newer edit in the original window", async t => {
  const { open, flush, cx, click } = fixture(t);
  const a = await open();
  a.code.type("alpha");
  await flush();
  const b = await open();
  a.code.type("alpha and more");
  a.backup(cx);
  await flush();
  await click(b, "director-editor-discard");
  assert.equal(b.code.value(), "alpha and more");
  assert.ok(b.recovery);
});

test("changed disk on reopen requires explicit overwrite, even with Ctrl+S", async t => {
  const { open, file, names, cx, read, flush, click } = fixture(t);
  const a = await open();
  a.code.type("mine");
  await flush();
  await a.close();
  writeFileSync(file, "theirs");
  const b = await open();
  await click(b, "director-editor-recover");
  assert.equal(b.conflict, true);
  assert.equal(b.base, "disk");
  b.save(cx);
  await flush();
  assert.equal(read(file), "theirs");
  await click(b, "director-editor-force");
  assert.equal(read(file), "mine");
  assert.deepEqual(names(), []);
});

test("discard from prompt, pending switch, undo and confirmed Close clear only this file", async t => {
  const { open, file, names, controls, cx, flush, click } = fixture(t);
  const other = file + ".txt";
  writeFileSync(other, "other");
  const a = await open();
  a.code.type("mine");
  await flush();
  await a.close();
  const b = await open(other);
  assert.equal(b.recovery, false);
  b.code.type("temp");
  await flush();
  assert.equal(names().length, 2);
  b.request(file, null, cx);
  await click(b, "director-editor-pend-drop");
  assert.equal(names().length, 1);
  await click(b, "director-editor-discard");
  assert.equal(b.code.value(), "disk");
  assert.deepEqual(names(), []);
  b.code.type("temp");
  await flush();
  b.code.type("disk");
  await flush();
  assert.deepEqual(names(), []);
  b.code.type("temp");
  const later = [];
  cx.timer = { ...cx.timer, after: (ms, fn) => later.push([ms, fn]) };
  b.closeEditor(cx);
  await flush();
  assert.equal(names().length, 1);
  assert.ok(later.length === 1 && later[0][0] > 3000, "the button is drawn again once it no longer asks");
  b.closeEditor(cx);
  await flush();
  assert.equal(controls.closed, "overlay");
  await b.close();
  assert.deepEqual(names(), []);
});

test("edits during Save survive as a draft against the newly saved text, including large files", async t => {
  const { open, file, controls, cx, flush, click } = fixture(t);
  const big = "é".repeat(400000);
  writeFileSync(file, big);
  const a = await open();
  a.code.type(big + "1");
  controls.beforeSave = () => a.code.type(big + "2");
  a.save(cx);
  await flush();
  await a.close();
  const b = await open();
  await click(b, "director-editor-recover");
  assert.equal(b.conflict, false);
  assert.equal(b.code.value(), big + "2");
  assert.equal(b.base, big + "1");
});

test("a host close during an unfinished checkpoint keeps the newest revision", async t => {
  const { open, flush, controls, click } = fixture(t);
  const a = await open();
  let resume;
  controls.beforeDraft = () => new Promise(resolve => { resume = resolve; });
  a.code.type("old");
  controls.beforeDraft = null;
  a.code.type("new");
  await a.close();
  resume();
  await flush();
  const b = await open();
  await click(b, "director-editor-recover");
  assert.equal(b.code.value(), "new");
});

test("draft write failure is visible and a retry protects the edit", async t => {
  const { open, cx, controls, flush, view, names } = fixture(t);
  const a = await open();
  controls.beforeDraft = () => { throw Error("No space"); };
  a.code.type("mine");
  await flush();
  a.render();
  assert.ok(view.labels.some(label => /Draft failed.*No space/.test(label)));
  assert.equal(a.code.value(), "mine");
  controls.beforeDraft = null;
  a.backup(cx);
  await flush();
  assert.equal(a.draftError, null);
  assert.equal(names().length, 1);
});

test("undo while a checkpoint runs clears the obsolete draft", async t => {
  const { open, names, flush } = fixture(t);
  const a = await open();
  a.code.type("transient");
  a.code.type("disk");
  await flush();
  assert.deepEqual(names(), []);
});

test("stale Save then open stays put until explicit reload and never writes the waiting file", async t => {
  const { open, file, read, names, cx, flush, click } = fixture(t);
  const a = await open(), other = file + ".txt";
  writeFileSync(other, "untouched");
  a.code.type("mine");
  await flush();
  writeFileSync(file, "external");
  a.request(other, null, cx);
  await click(a, "director-editor-pend-save");
  assert.equal(a.conflict, true);
  assert.equal(a.file, file);
  assert.equal(names().length, 1);
  await click(a, "director-editor-reload");
  assert.equal(a.code.value(), "external");
  assert.deepEqual(names(), []);
  assert.equal(read(other), "untouched");
});

// The real disk watcher loop, on a real file. fire(paths) stands for one batch of folder events.
function following(t, { name = "notes.txt", text = "disk" } = {}) {
  const dir = mkdtempSync(tmpdir() + "/director-follow-"), file = dir + "/" + name, view = ui(), waiting = [], batches = [], controls = { python: 0, writes: 0 };
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(file, text);
  const sleep = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
  // As Herdr does, measured in a real window: a call goes on after its view closes or the mod reloads, but its result
  // never comes back, not even to a task without owner. Herdr still answers for about 0.2 s while close() runs; here
  // only the calls made by close() itself are answered, as nothing else can count on it.
  const scope = new AsyncLocalStorage(), alive = task => !task?.closed;
  const hosted = run => (...args) => {
    const task = scope.getStore(), result = run(...args);
    return new Promise((resolve, reject) => result.then(value => alive(task) && resolve(value), error => alive(task) && reject(error)));
  };
  controls.view = {};
  const cx = { notify() {}, stop_propagation() {}, sleep, timer: { after() {} },
    spawn: fn => scope.run(controls.view, fn, cx) };
  const read = path => existsSync(path) ? readFileSync(path, "utf8") : null;
  const module = () => load("editor", "EditorPart", {
    ...view.imports, appHome: () => dir + "/home", closeOverlay() {}, terminals: () => [],
    exec: hosted(async (cmd, args) => {
      controls.python++;
      if (controls.attributes && args[2].includes("listxattr")) return controls.attributes;
      return { code: 0, stdout: execFileSync(cmd, args).toString() };
    }),
    readTextFile: hosted(async path => {
      const found = read(path);
      if (path === file) await controls.afterRead?.();
      return found;
    }),
    writeTextFile: hosted(async (path, text, expected) => {
      if (path === file) {
        controls.writes++;
        await controls.beforeSave?.();
      }
      if (read(path) !== expected) throw Error("The file changed outside Herdr. Reload before saving.");
      // As Herdr does: a new file with the same mode takes the place of the old one.
      const real = existsSync(path) ? realpathSync(path) : path;
      writeFileSync(path + ".new", text);
      if (existsSync(path)) chmodSync(path + ".new", statSync(path).mode);
      renameSync(path + ".new", real);
    }),
    watchFolder: () => {
      const next = batches.length ? Promise.resolve(batches.shift()) : new Promise(resolve => waiting.push(resolve));
      next.cancel = () => {};
      return next;
    },
    EditorState: { new: options => {
      let { value } = options;
      controls.options = options;
      return { selected_range: () => ({ start: 0, end: 0 }), set_selected_range() {}, value: () => value, set_value(v) { value = v; },
        on(event, fn) { this[event] = fn; }, release() {}, type(v) { value = v; this.change(null, cx); } };
    } },
  });
  let EditorPart = module();
  const create = () => Object.assign(new EditorPart(), { findInput: { release() {}, value: () => "" } });
  const editor = create();
  // Closes the window as Herdr does. Without close(), it is a mod reload.
  function shut(reload) {
    controls.view.closed = true;
    if (reload) EditorPart = module(); else return editor.close();
  }
  // The same file in a new editor.
  function reopen() {
    controls.view = {};
    const next = create();
    t.after(() => { next.gen = -1; });
    next.open(file, cx);
    return next;
  }
  async function until(check, what) {
    for (let i = 0; i < 2000 && !check(); i++) await sleep();
    assert.ok(check(), what);
  }
  const fire = (...paths) => waiting.length ? waiting.shift()(paths) : batches.push(paths);
  const draw = () => { view.labels.length = 0; view.clicks.clear(); editor.render(); return view.labels; };
  const start = async () => { editor.open(file, cx); await until(() => editor.code && waiting.length, "the file opens"); return editor; };
  t.after(() => { editor.gen = -1; });
  return { ...view, dir, file, controls, cx, editor, read, until, fire, draw, start, sleep, shut, reopen };
}

test("a disk read that overlaps Save never brings the old text back", async t => {
  const { file, controls, cx, read, until, fire, start } = following(t);
  const editor = await start();
  editor.code.type("mine");
  let resume;
  controls.afterRead = () => new Promise(resolve => { resume = resolve; });
  fire(file);
  await until(() => resume, "the watcher reads the file");
  controls.afterRead = null;
  editor.save(cx);
  await until(() => !editor.saving && !editor.dirty, "saved");
  resume();
  writeFileSync(file, "theirs");
  await until(() => editor.code.value() !== "mine", "the read is repeated, without another event");
  assert.equal(editor.code.value(), "theirs");
  assert.equal(editor.base, read(file));
});

test("the open editor reads the disk only for changes to its file or a folder above it", async t => {
  const { dir, file, controls, cx, until, fire, start, sleep, draw } = following(t);
  const editor = await start();
  const reads = controls.python;
  for (const path of [dir + "/other.txt", dir + "/build/notes.txt", file + ".swp", dir + "/notes"]) {
    fire(path);
    await sleep(30);
  }
  assert.equal(controls.python, reads, "nothing started for other files");
  let text = 0;
  const real = realpathSync(file);
  for (const paths of [[file], [real], [dir + "/other.txt", file], [dir], [dir + "/"], ["/"], [real.toUpperCase()]]) {
    writeFileSync(file, `version ${++text}`);
    fire(...paths);
    await until(() => editor.code.value() === `version ${text}`, paths.join());
  }
  // The next watch starts before the read, so a change during it is not lost.
  let resume;
  controls.afterRead = () => new Promise(resolve => { resume = resolve; });
  writeFileSync(file, "during 1");
  fire(file);
  await until(() => resume, "reading");
  controls.afterRead = null;
  writeFileSync(file, "during 2");
  fire(file);
  resume();
  await until(() => editor.code.value() === "during 2", "the last change shows");
  assert.ok(draw().includes("Reloaded: changed on disk"));
});

test("a failed save is a disk conflict only when the disk really changed, whatever the file is called", async t => {
  const { file, controls, cx, until, start } = following(t, { name: "stale-match-changed.txt" });
  const editor = await start();
  editor.code.type("mine");
  controls.beforeSave = () => { throw Error(`Permission denied: ${file}`); };
  editor.save(cx);
  await until(() => editor.saveError && !editor.saving, "failed");
  assert.match(editor.saveError, /Permission denied/);
  assert.equal(editor.conflict, false);
  controls.beforeSave = () => { throw Error("Refused"); };
  writeFileSync(file, "theirs");
  editor.save(cx);
  await until(() => /Refused/.test(editor.saveError) && !editor.saving, "failed again");
  assert.equal(editor.conflict, true);
});

test("a file deleted on disk is announced, and Save recreates it", async t => {
  const { file, controls, cx, read, until, fire, draw, start } = following(t);
  const editor = await start(), notice = "This file was deleted on disk. Save creates it again.";
  assert.ok(!draw().includes(notice));
  rmSync(file);
  fire(file);
  await until(() => draw().includes(notice), "announced without edits");
  assert.ok(draw().includes("Save  ⌘S"));
  // A Git checkout or an atomic save can delete a file for a moment.
  writeFileSync(file, "disk");
  fire(file);
  await until(() => !draw().includes(notice), "it is back");
  rmSync(file);
  editor.code.type("mine");
  fire(file);
  await until(() => draw().includes(notice), "announced with edits");
  editor.save(cx);
  await until(() => !editor.saving, "saved");
  assert.equal(read(file), "mine");
  assert.ok(!draw().includes(notice));
  assert.equal(editor.conflict, false);
  assert.equal(editor.dirty, false);
  // Never replace a file that came back with other content.
  rmSync(file);
  fire(file);
  await until(() => draw().includes(notice), "announced again");
  writeFileSync(file, "theirs");
  editor.code.type("mine 2");
  editor.save(cx);
  await until(() => !editor.saving && editor.conflict, "conflict");
  assert.equal(read(file), "theirs");
});

test("Save leaves an unmodified file alone but still opens the waiting file", async t => {
  const { file, dir, controls, cx, until, start } = following(t), other = dir + "/other.txt";
  writeFileSync(other, "other");
  const editor = await start();
  editor.save(cx);
  await until(() => !editor.saving, "done");
  assert.equal(controls.writes, 0);
  editor.code.type("mine");
  editor.request(other, null, cx);
  editor.code.type("disk");
  editor.save(cx, false, editor.pending);
  await until(() => editor.file === other && editor.code?.value() === "other", "the waiting file opens");
  assert.equal(controls.writes, 0);
});

test("a CRLF file keeps CRLF on typed lines, in the file and in its draft; other files are untouched", async t => {
  const { dir, file, controls, cx, read, until, fire, start } = following(t, { text: "a\r\nb\r\n" });
  const editor = await start(), drafts = dir + "/home/data/director/drafts";
  editor.code.type("a\nnew\r\nb\r\n"); // Enter inserts a bare line feed
  await until(() => editor.draft.saved, "draft");
  assert.equal(JSON.parse(read(drafts + "/" + readdirSync(drafts)[0])).text, "a\r\nnew\r\nb\r\n");
  editor.save(cx);
  await until(() => !editor.saving && !editor.dirty, "saved and clean");
  assert.equal(read(file), "a\r\nnew\r\nb\r\n");
  await until(() => !editor.draft.saved, "draft cleared");
  editor.backup(cx);
  editor.save(cx);
  await until(() => !editor.saving, "nothing to save");
  assert.equal(controls.writes, 1);
  assert.deepEqual(readdirSync(drafts), []);
  // Mixed and LF files keep exactly what was typed.
  for (const text of ["a\r\nb\n", "a\nb\n"]) {
    writeFileSync(file, text);
    fire(file);
    await until(() => editor.code.value() === text, "reloaded");
    editor.code.type(text + "c\nd\r\n");
    editor.save(cx);
    await until(() => !editor.saving && !editor.dirty, "saved");
    assert.equal(read(file), text + "c\nd\r\n");
  }
});

test("Save keeps the file's extended attributes", async t => {
  const { file, controls, cx, until, start } = following(t);
  const attribute = value => process.platform === "darwin"
    ? spawnSync("xattr", value ? ["-w", "org.example.tag", value, file] : ["-p", "org.example.tag", file], { encoding: "utf8" })
    : spawnSync("python3", ["-c", value ? "import os,sys; os.setxattr(sys.argv[1], 'user.example.tag', sys.argv[2].encode())"
      : "import os,sys; print(os.getxattr(sys.argv[1], 'user.example.tag').decode())", file, ...(value ? [value] : [])], { encoding: "utf8" });
  if (attribute("blue é").status !== 0) return t.skip("no extended attributes here");
  const editor = await start();
  editor.code.type("mine");
  editor.save(cx);
  await until(() => !editor.saving && !editor.dirty, "saved");
  assert.equal(attribute().stdout.trim(), "blue é");
  assert.equal(controls.writes, 1);
});

const saves = {
  "Ctrl+S": (editor, { cx }) => editor.key("save", cx, "window"),
  "the Save button": (editor, { cx, draw, clicks }) => { draw(); clicks.get("director-editor-save")({}, cx); },
  "Overwrite": (editor, { file, cx, draw, clicks }) => {
    writeFileSync(file, "theirs");
    editor.conflict = true;
    draw();
    clicks.get("director-editor-force")({}, cx);
  },
};
for (const [name, save] of Object.entries(saves)) {
  test(`${name}, then closing the window at once, still writes the file with its attributes`, async t => {
    const host = following(t), { file, read, start, until, shut, reopen } = host;
    const tag = process.platform === "darwin" && spawnSync("xattr", ["-w", "org.example.tag", "blue", file]).status === 0;
    const editor = await start();
    editor.code.type("mi");
    editor.code.type("mine");
    save(editor, host);
    await shut();
    assert.equal(read(file), "mine");
    if (tag) assert.equal(spawnSync("xattr", ["-p", "org.example.tag", file], { encoding: "utf8" }).stdout.trim(), "blue");
    const next = reopen();
    await until(() => next.code, "it opens again");
    assert.deepEqual([next.recovery, next.conflict, next.code.value(), next.draft.saved], [false, false, "mine", null]);
  });
}

test("closing during a save never replaces another change, and the text is offered again", async t => {
  const { file, cx, read, until, start, shut, reopen } = following(t), editor = await start();
  editor.code.type("mine");
  writeFileSync(file, "theirs");
  editor.save(cx);
  await shut();
  assert.equal(read(file), "theirs");
  const next = reopen();
  await until(() => next.code, "it opens again");
  assert.deepEqual([next.recovery, next.conflict, next.code.value()], [true, true, "mine"]);
});

test("text typed after Save is offered again on top of the saved one", async t => {
  const { file, cx, read, until, start, shut, reopen } = following(t), editor = await start();
  editor.code.type("mine");
  editor.save(cx);
  editor.code.type("mine, and more");
  await shut();
  assert.equal(read(file), "mine");
  const next = reopen();
  await until(() => next.code, "it opens again");
  assert.deepEqual([next.recovery, next.conflict, next.base, next.code.value()], [true, false, "mine", "mine, and more"]);
});

test("a mod reload right after Save still writes the file", async t => {
  const { file, cx, read, until, start, shut, reopen } = following(t), editor = await start();
  editor.code.type("mine");
  editor.save(cx);
  shut(true); // Herdr does not call close()
  await until(() => read(file) === "mine", "the file is written");
  const next = reopen();
  await until(() => next.code, "it opens again");
  assert.deepEqual([next.recovery, next.code.value()], [false, "mine"]);
});

test("closing on another file during a save never mixes the two texts", async t => {
  const { dir, file, controls, cx, read, until, start, shut, reopen } = following(t), other = dir + "/other.txt";
  writeFileSync(other, "other text");
  const editor = await start();
  let resume;
  controls.beforeSave = () => new Promise(resolve => { resume = () => { controls.beforeSave = null; resolve(); }; });
  editor.code.type("mine");
  editor.save(cx);
  editor.code.type("disk"); // undone: nothing holds the editor on this file
  editor.request(other, null, cx);
  await until(() => editor.code?.value() === "other text", "the other file opens");
  await shut();
  resume();
  await until(() => read(file) === "mine", "the file is written");
  assert.equal(read(other), "other text");
  const next = reopen();
  await until(() => next.code, "it opens again");
  assert.deepEqual([next.recovery, next.code.value()], [false, "mine"]);
});

test("attributes set while the file is open are kept by the next Save", async t => {
  const { file, cx, until, fire, start } = following(t);
  if (process.platform !== "darwin" || spawnSync("xattr", ["-w", "org.example.tag", "blue", file]).status !== 0) return t.skip("no xattr here");
  const editor = await start(), before = editor.attributes;
  spawnSync("xattr", ["-w", "org.example.tag", "red", file]);
  fire(file);
  await until(() => editor.attributes !== before, "the new value is read");
  editor.code.type("mine");
  editor.save(cx);
  await until(() => !editor.saving && !editor.dirty, "saved");
  assert.equal(spawnSync("xattr", ["-p", "org.example.tag", file], { encoding: "utf8" }).stdout.trim(), "red");
});

test("Save says so when the extended attributes cannot be read", async t => {
  const { file, controls, cx, read, until, start } = following(t);
  controls.attributes = { code: 1, stdout: "", stderr: "busy" };
  const editor = await start();
  editor.code.type("mine");
  editor.save(cx);
  await until(() => !editor.saving && !editor.dirty, "saved");
  assert.equal(read(file), "mine");
  assert.match(editor.msg, /, without its extended attributes$/);
});

test("the open editor reads the file again when a watch gives no path", async t => {
  const { file, editor, until, fire, start } = following(t);
  await start();
  writeFileSync(file, "one");
  fire();
  await until(() => editor.code.value() === "one", "a batch without paths");
  assert.equal(editor.touches([], file), true);
});

test("the editor says when Save replaces a read-only file or separates hard links", async t => {
  const { dir, file, cx, until, fire, draw, start } = following(t);
  const editor = await start(), readonly = "This file is read-only. Save replaces it anyway.",
    linked = "This file has other hard links. Save separates it from them.";
  assert.ok(!draw().some(label => [readonly, linked].includes(label)));
  linkSync(file, dir + "/other");
  if (process.getuid() !== 0) chmodSync(file, 0o444);
  fire(file);
  await until(() => draw().includes(linked), "hard link");
  if (process.getuid() !== 0) assert.ok(draw().includes(readonly));
  editor.code.type("mine");
  editor.save(cx);
  await until(() => !editor.saving && !editor.dirty, "saved");
  await until(() => !draw().includes(linked), "separated");
  assert.equal(readFileSync(dir + "/other", "utf8"), "disk");
});

test("the editor leaves its corners to Herdr's dialog frame", t => {
  const { draw, rounded } = following(t);
  draw();
  assert.equal(rounded.get("director-editor"), undefined);
});

test("text that is not UTF-8 is refused in plain words", async t => {
  const { file, cx, controls, editor, until } = following(t);
  controls.afterRead = () => { throw Error("`herdr.readTextFile`: stream did not contain valid UTF-8"); };
  editor.open(file, cx);
  await until(() => editor.error, "refused");
  assert.equal(editor.error, "Not UTF-8 text: not editable here");
});

test("every F3 press moves to the next match, and one press delivered twice moves once", async t => {
  const { editor, cx } = following(t);
  let moves = 0;
  editor.command = () => { moves++; };
  for (let i = 0; i < 5; i++) editor.key("find-next", cx, "window");
  assert.equal(moves, 5);
  for (let i = 0; i < 5; i++) { editor.key("find-prev", cx, "keys.json"); editor.key("find-prev", cx, "window"); }
  assert.equal(moves, 10);
});

test("a folder is refused with its reason", async t => {
  const { dir, cx, editor, until } = following(t);
  mkdirSync(dir + "/module");
  editor.open(dir + "/module", cx);
  await until(() => editor.error, "refused");
  assert.equal(editor.error, "This is a folder, not a file");
});

test("Tab inserts a tab character in Makefiles, Go and files already indented with tabs", async t => {
  for (const [name, text, hard] of [["Makefile", "", true], ["rules.mk", "all:\n", true], ["main.go", "package main\n", true],
    ["tabs.js", "if (a) {\n\tb();\n}\n", true], ["app.py", "def f():\n    pass\n", false], ["new.js", "", false],
    ["mixed.sh", "if a; then\n\tb\n  c\nfi\n", false]]) {
    const { controls, start } = following(t, { name, text });
    await start();
    assert.equal(controls.options.hard_tabs, hard, name);
  }
});

test("Ctrl+S with a file waiting saves, then opens it", async t => {
  const { file, dir, cx, read, until, start, draw } = following(t), other = dir + "/other.txt";
  writeFileSync(other, "other");
  const editor = await start();
  editor.code.type("mine");
  editor.request(other, null, cx);
  assert.ok(draw().some(label => label.startsWith("Unsaved changes: other.txt")));
  editor.command("save", null, cx);
  await until(() => editor.file === other && editor.code?.value() === "other", "the waiting file opens");
  assert.equal(read(file), "mine");
  assert.ok(!draw().some(label => label.startsWith("Unsaved changes")));
});

test("a file asked for while the changes are being discarded opens once they are", async t => {
  const { dir, cx, until, start, draw } = following(t), wanted = dir + "/wanted.txt", first = dir + "/first.txt";
  writeFileSync(wanted, "wanted");
  writeFileSync(first, "first");
  const editor = await start();
  editor.code.type("mine");
  await until(() => editor.draft?.saved && !editor.draft.writing, "a draft is kept");
  editor.request(first, null, cx);
  editor.discard(cx, editor.pending);
  assert.ok(editor.discarding);
  editor.request(wanted, null, cx);
  await until(() => editor.code && !editor.discarding, "it opens");
  assert.equal(editor.file, wanted);
  assert.ok(!draw().some(label => label.startsWith("Unsaved changes")));
});

test("a conflict ends when the disk is back to what the edits started from", async t => {
  const { file, cx, read, until, fire, start } = following(t), editor = await start();
  editor.code.type("mine");
  writeFileSync(file, "theirs");
  fire(file);
  await until(() => editor.conflict, "conflict");
  writeFileSync(file, "disk");
  fire(file);
  await until(() => !editor.conflict, "no conflict left");
  assert.equal(editor.code.value(), "mine");
  editor.save(cx);
  await until(() => !editor.saving, "saved");
  assert.equal(read(file), "mine");
});

test("a file read again after an undo is not in conflict", async t => {
  const { file, cx, read, until, fire, start } = following(t), editor = await start();
  editor.code.type("mine");
  writeFileSync(file, "theirs");
  fire(file);
  await until(() => editor.conflict, "conflict");
  editor.code.type("disk"); // undo
  writeFileSync(file, "theirs again");
  fire(file);
  await until(() => editor.code.value() === "theirs again", "reloaded");
  assert.equal(editor.conflict, false);
  editor.code.type("theirs and mine");
  editor.save(cx);
  await until(() => !editor.saving, "saved");
  assert.equal(read(file), "theirs and mine");
});

test("the editor says when a link leads outside the project", async t => {
  const { dir, file, cx, until, fire, draw, editor } = following(t), root = dir + "/shop", says = () => draw().filter(label => /outside the project/.test(label));
  mkdirSync(root + "/src", { recursive: true });
  writeFileSync(root + "/src/a.txt", "a");
  symlinkSync(file, root + "/out.txt");
  symlinkSync("src/a.txt", root + "/in.txt");
  editor.where = () => {}; // asks Git which worktree this is
  symlinkSync(root, dir + "/link"); // the project itself is behind a link
  for (const [name, found] of [["out.txt", [`This link leads outside the project. Save changes ${realpathSync(file)}.`]], ["in.txt", []], ["src/a.txt", []]]) {
    editor.open(dir + "/link/" + name, cx, dir + "/link");
    await until(() => editor.code, name);
    assert.deepEqual(says(), found, name);
  }
  rmSync(root + "/src/a.txt");
  symlinkSync(file, root + "/src/a.txt");
  for (let i = 0; i < 3; i++) fire(dir + "/link/src/a.txt"); // the two files before it still have a watch
  await until(() => says().length, "a file that becomes such a link");
});

test("a file that could not be opened opens when it is asked for again", async t => {
  const { file, open, cx, flush } = fixture(t), later = file + ".later", editor = await open(later);
  assert.equal(editor.error, "File not found");
  writeFileSync(later, "now here");
  editor.request(later, null, cx);
  await flush();
  assert.deepEqual([editor.error, editor.code.value()], [null, "now here"]);
});

test("a damaged draft is said, and the next edits are kept again", async t => {
  const { drafts, names, open, flush, click } = fixture(t);
  let editor = await open();
  editor.code.type("mine");
  await flush();
  await editor.close();
  writeFileSync(drafts + "/" + names()[0], '{"file":"');
  editor = await open();
  assert.match(editor.draftError, /damaged/);
  editor.code.type("an hour of work");
  await flush();
  assert.equal(editor.draftError, null);
  await editor.close();
  assert.equal(names().length, 2); // keep the damaged revision for manual recovery
  editor = await open();
  await click(editor, "director-editor-recover");
  assert.equal(editor.code.value(), "an hour of work");
});

// The notes of a dev, as notes.js gives them to the panel.
class Notes {
  constructor(owner, target) { Object.assign(this, target, { made: true }); Notes.all.push(this); }
  is(target) { return target?.slug === this.slug && target.folder === this.folder; }
  close() { this.closed = true; }
  poll() { this.polls = (this.polls || 0) + 1; }
  render() { return ui().imports.div(); }
}
Notes.all = [];

function files(exec, store = new Map(), extra = {}) {
  const view = ui(), opened = [];
  const localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  const board = load("tickets", "({ TicketsPart, listTickets })", { ...view.imports, localStorage });
  const FilesPart = load("files", "FilesPart", {
    ...board, NotesPart: Notes, ...git, ...terms, fileState: git.stateOf, ...view.imports, exec, localStorage, openEditor: path => opened.push(path), ...extra,
  });
  const part = new FilesPart({ folder: () => "/repo", engineName: key => ({ claude: "Claude Code", codex: "Codex" })[key] ?? key });
  // What init makes, without its timers and its first scan.
  view.imports.initControls(part, { focus_handle: () => ({ release() {} }) }, [], true);
  for (const id of ["director-files-changed", "director-files-tree"]) view.imports.createList(part, id);
  part.folded = new Set();
  Object.assign(part, { sel: "/repo", mainPath: "/repo", worktrees: [{ path: "/repo" }], tickets: { root: "/repo" }, ready: true });
  return { part, opened, TicketsPart: board.TicketsPart, ...view };
}

// Drive the actual Files handlers against a temporary linked checkout and the real creation command.
function newFileFixture(t) {
  const main = mkdtempSync(tmpdir() + "/director-files-"), root = main + "/linked";
  mkdirSync(root);
  t.after(() => rmSync(main, { recursive: true, force: true }));
  const tasks = [], cx = { notify() {}, stop_propagation() {}, spawn(fn) { tasks.push(fn(cx)); } };
  async function flush() { while (tasks.length) await tasks.shift(); }
  const jumps = [], controls = {};
  const view = files(async (cmd, args, options) => {
    if (cmd === "python3") controls.beforeCreate?.();
    return { code: 0, stdout: execFileSync(cmd, args, { ...options, encoding: "utf8", stdio: "pipe" }) };
  }, new Map(), {
    Input: { new: () => ui().imports.div() },
    InputState: { new: ({ placeholder, value }) => {
      const events = {};
      return {
        placeholder, value: () => value, on(key, fn) { events[key] = fn; },
        set_selected_range(range) { this.range = range; }, focus() { this.focused = true; },
        blur() { events.blur({}, cx); }, release() { this.released = true; },
        type(text) { value = text; events.change({}, cx); }, submit() { events.submit({}, cx); },
      };
    } },
  });
  const { part, clicks } = view;
  part.directorLists.get("director-files-tree").scroll.scroll_to_item = i => jumps.push(i);
  part.view.folder = () => main;
  part.mainPath = main;
  part.sel = root;
  part.worktrees = [{ path: main, branch: "main" }, { path: root, branch: "director/topic" }];
  part.stats = { root, items: [], sum: git.totals([]) };
  part.refresh = cx => cx.spawn(() => part.loadTree(part.sel, cx));
  function draw() { clicks.clear(); view.labels.length = view.tooltips.length = 0; part.render(); }
  function begin() { draw(); clicks.get("director-files-new")({}, cx); draw(); return part.newFile.input; }
  return { ...view, main, root, cx, controls, jumps, flush, draw, begin };
}

test("Files + creates in the selected checkout, reveals the file in All and opens it like a click", async t => {
  const { part, root, main, begin, opened, flush, jumps, clicks, cx, draw } = newFileFixture(t);
  for (const rel of ["Makefile", "__proto__/more files/hello's.js", "Dockerfile"]) {
    const input = begin();
    assert.equal(input.placeholder, "path/to/name.ext");
    assert.equal(input.focused, true);
    input.type(" " + rel + " ");
    input.submit();
    await flush();
    assert.equal(input.released, true);
    assert.equal(readFileSync(root + "/" + rel, "utf8"), "");
    assert.equal(existsSync(main + "/" + rel), false);
    assert.equal(part.filter, "all");
    assert.equal(part.selected, rel);
    assert.equal(part.treeRowsCache[jumps.at(-1)].path, rel);
    assert.equal(opened.at(-1), root + "/" + rel);
  }
  assert.equal(opened.length, 3);
  assert.deepEqual([...part.folders], ["__proto__", "__proto__/more files"]);
  draw();
  clicks.get("director-files-tree")("rd__proto__/more files", cx);
  clicks.get("director-files-tree")("rd__proto__/more files", cx);
  await flush();
  const prefill = begin();
  assert.equal(prefill.value(), "__proto__/more files/");
  assert.deepEqual(prefill.range, { start: prefill.value().length, end: prefill.value().length });
});

test("Files + warns only for devs on this worktree and cancels on Escape, blur or checkout switch", async t => {
  const { part, root, main, begin, keys, cx, labels, tooltips, opened, flush } = newFileFixture(t);
  part.devs = () => [root + "/src", main].map((cwd, i) => ({
    state: "live", status: "done", cwd, address: "t" + i, labels: { "director.number": String(i + 1) },
  }));
  const input = begin(), warning = "Dev #1 uses this worktree"; // true for a dev at rest too
  assert.ok(tooltips.includes("New file in topic\n" + warning));
  assert.ok(labels.includes(warning));
  input.type("cancel.txt");
  keys.get("director-files-new-row")({ key: "escape" }, cx);
  assert.equal(input.released, true);
  begin().blur();
  assert.equal(part.newFile, null);
  const stale = begin();
  stale.type("cancel.txt");
  part.select(main, cx);
  stale.submit();
  await flush();
  assert.deepEqual(opened, []);
  assert.deepEqual(readdirSync(root), []);
  assert.deepEqual(readdirSync(main), ["linked"]);
});

test("Files + refuses unsafe paths before making folders and never follows parent symlinks", async t => {
  const { part, root, main, begin, opened, flush, controls } = newFileFixture(t);
  const input = begin();
  let calls = 0;
  controls.beforeCreate = () => calls++;
  for (const rel of ["", "  ", "/", main + "/outside", "C:\\bad", "..", "src/../file", ".git", "a/.git/config",
    ".GIT/hooks", "src/", "src//name", "a/.", "a\0b"]) {
    input.type(rel);
    input.submit();
    await flush();
    assert.match(part.newFile.error, /relative file path/);
  }
  assert.equal(calls, 0);
  symlinkSync(main, root + "/link");
  input.type("link/sub/file");
  input.submit();
  await flush();
  assert.ok(part.newFile.error);
  assert.deepEqual(readdirSync(root), ["link"]);
  assert.deepEqual(readdirSync(main), ["linked"]);
  assert.deepEqual(opened, []);
});

test("Files + preserves a concurrent writer, offers Open for a file and rejects a directory", async t => {
  const { root, begin, controls, opened, flush, draw, clicks, labels, cx } = newFileFixture(t);
  const input = begin();
  mkdirSync(root + "/src");
  input.type("src");
  input.submit();
  await flush();
  draw();
  assert.ok(labels.includes("Already exists"));
  assert.ok(!clicks.has("director-files-open-existing"));
  const file = root + "/src/config.json";
  controls.beforeCreate = () => writeFileSync(file, "dev edits", { flag: "wx" });
  input.type("src/config.json");
  input.submit();
  await flush();
  draw();
  assert.ok(labels.includes("Already exists"));
  assert.deepEqual(opened, []);
  clicks.get("director-files-open-existing")({}, cx);
  assert.deepEqual(opened, [file]);
  assert.equal(readFileSync(file, "utf8"), "dev edits");
});

test("the side panel's tabs give the open tickets, or the reason they cannot be read", () => {
  const { part, labels, tooltips, clicks } = files(), saved = [];
  for (const [tickets, name] of [[{}, "Tickets"], [{ open: [] }, "Tickets"], [{ open: Array(19) }, "Tickets 19"],
    [{ error: "Board unavailable", open: [] }, "Tickets"]]) {
    labels.length = 0;
    part.tickets = tickets;
    part.render();
    const start = labels.indexOf("Files");
    assert.deepEqual(labels.slice(start, start + 3), ["Files", name, "Notes"]);
    if (tickets.error) assert.ok(tooltips.includes(tickets.error));
  }
  part.switchTab = tab => { saved.push(tab); };
  clicks.get("director-files-tab-1")({}, { notify() {} });
  clicks.get("director-files-tab-2")({}, { notify() {} });
  assert.deepEqual(saved, ["tickets", "notes"]);
});

test("the worktree menu lists each worktree with its dev and state, then what it is compared with", () => {
  const { part, labels } = files(), cx = { notify() {} };
  const path = "/repo/.director/worktrees/auth", task = "Refactor session handling into an auth service";
  part.worktrees = [{ path: "/repo/.director/worktrees/old", branch: "director/old" }, { path: "/repo", branch: "main" }, { path, branch: "director/auth" }];
  part.devs = () => [
    { address: "t1", name: "dr-auth", state: "live", cwd: path + "/src", status: { state: "working" },
      labels: { "director.role": "dev", "director.project": "/repo", "director.slug": "auth", "director.task": task, "director.engine": "claude" } },
    { address: "t2", name: "dr-docs", foreground: { cwd: path }, status: "blocked" },
  ];
  part.tickets.open = [{ id: "T-6", dev: "auth", title: "Rotate refresh tokens" }];
  const items = () => part.worktreeItems(part.worktreeTags());
  assert.deepEqual(items().map(item => item === "-" ? "-" : [item.label, item.hint, item.checked]), [
    ["main", "Main checkout", true], ["auth", "dr-auth +1 · Working", false], ["old", "", false], "-", ["Refresh", undefined, undefined]]);
  const auth = items().find(item => item.label === "auth");
  for (const text of [path, "director/auth", "dr-auth", "Claude Code", "Working", task, "T-6", "Rotate refresh tokens", "dr-docs", "Needs lead"])
    assert.ok(auth.tip.includes(text), text);
  assert.ok(auth.keywords.includes("T-6"), "a ticket finds its worktree");
  part.select = value => { part.sel = value; };
  auth.run(cx);
  assert.deepEqual(items().filter(item => item.checked).map(item => item.label), ["auth", "Since main"]);
  part.tab = "notes";
  assert.ok(!items().some(item => item.id === "base-branch"), "a note has no base");
  part.tab = "files";
  part.stats = { root: path, items: [], sum: git.totals([]), label: "Since main" };
  part.render();
  assert.ok(labels.includes("auth"));
});

test("a repository without a commit says so once, and never that everything is committed", () => {
  const { part, labels } = files();
  const draw = items => { labels.length = 0; part.stats = { root: "/repo", items, sum: git.totals(items), isMain: true, label: "No commits yet: every file is new" }; part.render(); return labels; };
  for (const filter of ["changed", "all"]) {
    part.filter = filter;
    for (const items of [[], [{ rel: "a.txt", a: 1, d: 0, code: "A" }]]) {
      const shown = draw(items);
      assert.equal(shown.filter(label => /dev.*first commit/i.test(label)).length, 1);
      assert.ok(!shown.includes("Everything is committed."));
      if (!items.length && filter === "changed") assert.ok(shown.includes("No files yet"));
    }
  }
});

test("Files tracks live dev numbers in worktree tooltips and the ticket form", () => {
  const { part } = files();
  const labels = { "director.role": "dev", "director.project": "/repo", "director.number": "5", "director.slug": "auth", "director.task": "Fix login" };
  part.devs = () => [{ address: "t1", name: "dr-auth", state: "live", cwd: "/repo", status: "working", labels }];
  part.tickets.open = [{ id: "T-1", dev: "auth", title: "Check sessions", dev_number: 2 }];
  const { tip } = part.worktreeItems(part.worktreeTags())[0];
  for (const text of ["Dev #5 · auth", "Fix login", "T-1 · Check sessions"]) assert.ok(tip.includes(text), text);
  part.tab = "tickets";
  part.tickets.form = {};
  let live;
  part.tickets.render = (_t, devs) => { live = devs.get("auth"); return ui().imports.div(); };
  part.render();
  assert.equal(live.number, 5);
  assert.equal(live.task, "Fix login");
  assert.match(part.devTag({ ...part.devs()[0], status: null }).tip, / · Unknown\n/);
  const sig = part.devSig();
  labels["director.number"] = "2x";
  assert.notEqual(part.devSig(), sig);
  part.render();
  assert.equal(live.number, null);
  assert.match(part.devTag(part.devs()[0]).tip, /^Dev #2 · auth/);
  part.tickets.open[0].dev_instance = "first";
  labels["director.instance"] = "replacement";
  assert.doesNotMatch(part.devTag(part.devs()[0]).tip, /T-1|Dev #2/);
  delete part.tickets.open[0].dev_instance;
  delete labels["director.slug"];
  assert.doesNotMatch(part.devTag(part.devs()[0]).tip, /T-1|Dev #2/);
});

test("Files keeps the ticket's dev number for review cards after exit", async () => {
  const { part } = files();
  part.worktrees.push({ branch: "director/auth" });
  part.tickets.open = [{ id: "T-1", status: "review", dev: "auth", dev_number: 3, title: "Check sessions" }];
  const { reviews } = part.constructor.devCards(part);
  assert.equal(reviews[0].dev_number, 3);
});

test("the editor window fits Herdr's window at any zoom, so Close stays in reach", () => {
  const opened = [], view = ui();
  const open = (viewport, zoom) => {
    const window = { viewport_size: () => { if (!viewport) throw Error("no window here"); return viewport; } };
    load("editor", "openEditor", { ...view.imports, globalThis: { window }, settings: () => ({ zoom }), openOverlay: options => opened.push(options) })("/repo/a.js", { root: "/repo" });
    const { width, height } = opened.at(-1);
    return [width, height];
  };
  assert.deepEqual(open({ width: 1280, height: 772 }, 1.25), [0.96, 0.92]);
  assert.deepEqual(open({ width: 1600, height: 1000 }, 1), [1100, 760]);
  assert.deepEqual(open(null, 1), [1100, 760]);
  assert.deepEqual(opened[0].props, { part: "editor", file: "/repo/a.js", root: "/repo" });
});

test("dev cards read a dev's progress from the open tickets", () => {
  const { part } = files();
  const open = [{ id: "T-1", status: "doing", dev: "fix", progress: 40, progress_at: "2026-01-01T00:00:00Z" }];
  const { progress, reviews } = part.constructor.devCards({ tickets: { open }, worktrees: [] });
  assert.equal(progress.fix.pct, 40);
  assert.equal(reviews.length, 0);
});

test("Files closes its ticket view when it closes, changes project or loses the project, but keeps an open edit", async () => {
  let git = { code: 0, stdout: "worktree /one\nbranch refs/heads/main\n" };
  const events = [], tasks = [], cx = { notify() {}, spawn(fn) { tasks.push(fn(cx)); } };
  const { part } = files(async () => git, new Map(), {
    TicketsPart: class {
      constructor(root) { this.root = root; events.push("open " + root); }
      poll() {}
      closeForm() {}
      close() { events.push("close " + this.root); }
    },
  });
  Object.assign(part.view, { onScreen: () => true, reviewState: () => null });
  Object.assign(part, { tickets: null, tab: "tickets" });
  const refresh = async () => { events.length = 0; part.refresh(cx); while (tasks.length) await tasks.shift(); return events.slice(); };
  assert.deepEqual(await refresh(), ["open /one"]);
  assert.deepEqual(await refresh(), [], "the same project keeps its view");
  git = { code: 0, stdout: "worktree /two\nbranch refs/heads/main\n" };
  assert.deepEqual(await refresh(), ["close /one", "open /two"]);
  git = { code: 1, stderr: "busy" };
  part.tickets.form = {};
  assert.deepEqual(await refresh(), []);
  assert.equal(part.tickets.root, "/two");
  part.tickets.form = null;
  assert.deepEqual(await refresh(), ["close /two"]);
  assert.equal(part.tickets, null);
  git = { code: 0, stdout: "worktree /two\nbranch refs/heads/main\n" };
  await refresh();
  events.length = 0;
  await part.close();
  assert.deepEqual(events, ["close /two"]);
});

test("Files restores the saved worktree on startup, even after a failed initial Git lookup", async () => {
  const root = "/private/tmp/acme-shop", path = root + "/.director/worktrees/auth-refactor";
  const saved = JSON.stringify({ [root]: { sel: path, filter: "changed", base: "head" } });
  const main = "worktree " + root + "\nbranch refs/heads/main\n\n";
  const both = { code: 0, stdout: main + "worktree " + path + "\nbranch refs/heads/director/auth-refactor\n" };
  let result = both;
  const FilesPart = load("files", "FilesPart", {
    ...ui().imports, ...git, exec: async () => result,
    localStorage: { getItem: key => key === "director.files.view" ? saved : null },
    TicketsPart: class { constructor(root) { this.root = root; } poll() {} },
  });
  const tasks = [], cx = { focus_handle: () => ({ release() {} }), timer: { every() {} }, notify() {}, spawn(fn) { tasks.push(fn(cx)); } };
  async function start() {
    const part = new FilesPart({ folder: () => root, space: () => ({ id: "s" }), reviewState: () => ({}), onScreen: () => true });
    part.watch = () => {};
    part.measure = async root => ({ root });
    part.init(cx);
    await tasks.shift();
    return part;
  }
  assert.equal((await start()).stats.root, path);
  result = { code: 1, stderr: "Temporary Git failure" };
  const part = await start();
  assert.equal(part.error, result.stderr);
  result = both;
  part.refresh(cx);
  await tasks.shift();
  assert.equal(part.stats.root, path);
  assert.equal(part.baseMode, "head");
  result = { code: 0, stdout: main };
  part.refresh(cx);
  await tasks.shift();
  assert.equal(part.stats.root, root, "a successful lookup still drops a removed worktree");
});

test("Git names colliding with Object.prototype remain ordinary files and directories", async () => {
  const names = ["__proto__", "constructor", "toString", "hasOwnProperty"];
  for (const name of names) {
    assert.equal(git.parseNameStatusZ("R100\0old\0" + name + "\0")[name], "R");
    assert.equal(git.parseCounts(name + ":12")[name], 12);
    assert.deepEqual(git.parseNumstatZ("3\t4\t" + name + "\0")[name], { a: 3, d: 4 });
  }
  const { part } = files(async (cmd, args) => {
    assert.equal(cmd, "git");
    if (args.includes("--name-status")) return { code: 1 };
    const stdout = args.includes("--numstat") ? names.map(name => "3\t4\t" + name + "/f\0").join("") + "1\t2\t__proto__\0" : "";
    return { code: 0, stdout };
  });
  const data = await part.measure("/repo", { path: "/repo" });
  assert.equal(data.byRel.get("__proto__").code, "M");
  assert.deepEqual(data.sum, { files: 5, a: 13, d: 18, bin: 0 });
  for (const name of names) {
    assert.deepEqual(data.dirLines[name], { a: 3, d: 4 });
    assert.equal(data.dirStates[name], "modified");
    assert.equal(Object.hasOwn(({})[name], "a"), false);
  }
  assert.equal(Object.hasOwn(Object.prototype, "d"), false);
});

// A temporary repository measured with the real Git and system tools.
function repository(t, ...init) {
  const home = mkdtempSync(tmpdir() + "/director-git-"), root = home + "/shop", calls = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(root);
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: home + "/.gitconfig", GIT_CONFIG_NOSYSTEM: "1" };
  const run = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "protocol.file.allow=always", ...args],
    { cwd, env, encoding: "utf8", stdio: "pipe" });
  run(root, "init", "-q", ...init);
  const view = files(async (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    const r = spawnSync(cmd, args, { ...opts, env, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  });
  return { ...view, root, home, calls, run: (...args) => run(root, ...args), runIn: run,
    measure: () => {
      view.part.worktrees = git.parseWorktrees(run(root, "worktree", "list", "--porcelain")).map((w, i) => i ? w : { ...w, path: root });
      return view.part.measure(root, view.part.worktrees[0]);
    } };
}

test("Files finds the working tree of a submodule, its linked checkout and a separate Git directory", async t => {
  const { root, home, run, runIn } = repository(t);
  writeFileSync(root + "/a.txt", "one");
  run("add", "a.txt");
  run("commit", "-qm", "Start");
  const sub = root + "/sub", linked = home + "/linked", separate = home + "/separate";
  run("submodule", "add", "-q", root, "sub");
  runIn(sub, "worktree", "add", "-q", "-b", "topic", linked);
  run("init", "-q", "--separate-git-dir=" + home + "/private", separate);
  const exec = async (cmd, args, opts) => {
    const r = spawnSync(cmd, args, { ...opts, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  for (const [folder, main] of [[root, root], [sub, sub], [linked, sub], [separate, separate]]) {
    const { list } = await git.worktreeList(exec, folder);
    assert.equal(list[0].path, realpathSync(main));
    assert.equal(git.devWorktree(realpathSync(folder), list), realpathSync(folder));
  }
});

test("Files selects the linked checkout through an alias, keeping Git's listed path", async t => {
  const { root, home, run } = repository(t);
  run("commit", "--allow-empty", "-qm", "Start");
  const copy = root + "/.director/worktrees/cart", alias = home + "/alias";
  run("worktree", "add", "-q", "-b", "cart", copy);
  mkdirSync(copy + "/src");
  symlinkSync(root, alias);
  const folder = alias + "/.director/worktrees/cart/src";
  const { list } = await git.worktreeList(async (cmd, args, opts) => {
    assert.equal(opts.cwd, folder);
    const r = spawnSync(cmd, args, { ...opts, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }, folder);
  assert.equal(git.devWorktree(folder, list), realpathSync(copy));
  assert.equal(git.devWorktree(root, list), realpathSync(root));
  assert.equal(git.devWorktree("/tmp/shop/cart/sub", ["/private/tmp/shop", "/private/tmp/shop/cart"]), "/private/tmp/shop/cart");
  assert.equal(git.devWorktree("/tmp/shop/cart2", ["/private/tmp/shop/cart"]), null);
});

test("new binary files count as binary, new symlinks as one line and new text as its lines", async t => {
  const { root, measure } = repository(t);
  writeFileSync(root + "/logo.png", Buffer.from([0, 10, 2, 10]));
  writeFileSync(root + "/-notes.txt", "a\nb");
  writeFileSync(root + "/latin1.txt", Buffer.from([0x63, 0xe9, 10]));
  writeFileSync(root + "/empty", "");
  symlinkSync("-notes.txt", root + "/link");
  symlinkSync("missing", root + "/dangling");
  const { byRel, sum } = await measure();
  assert.deepEqual(byRel.get("logo.png"), { rel: "logo.png", code: "?", bin: true });
  for (const [rel, a] of [["-notes.txt", 2], ["latin1.txt", 1], ["empty", 0], ["link", 1], ["dangling", 1]])
    assert.deepEqual(byRel.get(rel), { rel, code: "?", a, d: 0 }, rel);
  assert.deepEqual(sum, { files: 6, a: 5, d: 0, bin: 1 });
});

test("a very large new file is listed without its lines, and never read", async t => {
  const { root, measure } = repository(t);
  writeFileSync(root + "/dump.sql", "a\n");
  writeFileSync(root + "/small.sql", "a\nb\n");
  truncateSync(root + "/dump.sql", 17 * 1024 ** 2);
  const { byRel, sum, uncounted } = await measure();
  assert.deepEqual(byRel.get("dump.sql"), { rel: "dump.sql", code: "?" });
  assert.deepEqual([sum.files, sum.a, uncounted], [2, 2, 1]);
});

test("a list that cannot be read again stays, and says that it is the last one", async () => {
  let late = false;
  const { part, labels, lists } = files(async (cmd, args) => {
    if (args.includes("worktree")) return { code: 0, stderr: "", stdout: `worktree /repo\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n` };
    if (late) throw new Error("timed out");
    return { code: 0, stderr: "", stdout: args.includes("--numstat") ? "1\t2\told.js\0" : args.includes("--raw") ? ":100644 100644 aaaa bbbb M\0old.js\0" : "" };
  });
  const tasks = [], cx = { notify() {}, spawn(run) { tasks.push(run(cx)); }, sleep: () => new Promise(() => {}) };
  Object.assign(part.view, { onScreen: () => true, devs: () => [], space: () => ({ id: "s" }), reviewState: () => null });
  Object.assign(part, { tickets: { root: "/repo", poll() {} }, watch() {} });
  const scan = async () => { part.refresh(cx); await tasks.shift(); labels.length = 0; part.render(); lists.at(-1).draw(0, 1); return [...labels]; };
  const said = "Showing the last list read. timed out";
  let shown = await scan();
  assert.ok(shown.includes("old.js") && !shown.includes(said));
  late = true;
  shown = await scan();
  assert.ok(shown.includes("old.js") && shown.includes(said));
  late = false;
  assert.ok(!(await scan()).includes(said));
});

test("a folder that cannot be listed says so", async () => {
  const { part, labels } = files(async cmd => cmd === "sh" ? { code: 1, stdout: "", stderr: "Permission denied" } : { code: 0, stdout: "", stderr: "" });
  const tasks = [], cx = { notify() {}, spawn(run) { tasks.push(run(cx)); } };
  Object.assign(part, { filter: "all", treeRoot: "/repo", entries: new Map([["", [{ name: "big", dir: true }]]]), stats: { root: "/repo", items: [], sum: git.totals([]) } });
  part.toggleFolder("big", cx);
  await tasks.shift();
  labels.length = 0;
  part.render();
  assert.ok(labels.some(label => /^big cannot be listed: .*Permission denied/.test(label)), labels.join("\n"));
});

// The real refresh loop on a fake clock: 100 ms steps, each scan taking scanMs. events: { <ms>: [paths] }.
async function scanning({ events = {}, until = 30000, scanMs = 300, root = "/repo", filter = "changed", open = [] }) {
  let now = 1e6, disk = 0;
  const waits = [], watchers = [], scans = [], ticks = [];
  const sleep = ms => new Promise(resolve => waits.push([now + ms, resolve]));
  const settle = async () => { for (let i = 0; i < 30; i++) await null; };
  const { part } = files(async (cmd, args) => ({ code: 0, stderr: "", stdout: args.includes("worktree")
    ? "worktree /repo\nbranch refs/heads/main\n\nworktree /repo/.director/worktrees/fix\nbranch refs/heads/director/fix\n" : "" }), new Map(), {
    Date: class extends Date { static now() { return now; } },
    watchFolder: () => { const w = new Promise(resolve => watchers.push(resolve)); w.cancel = () => {}; return w; },
  });
  const cx = { notify() {}, sleep, spawn: fn => fn(cx), focus_handle: () => ({ release() {}, on() {} }), timer: { every: (ms, fn) => ticks.push([ms, fn]) } };
  Object.assign(part.view, { space: () => ({ id: "s" }), reviewState: () => null, onScreen: () => true, devs: () => [] });
  part.tickets = { root: "/repo", poll() {} };
  part.loadView = () => { Object.assign(part, { sel: root, filter, treeRoot: root, folders: new Set(open) }); };
  part.measure = async checkout => {
    const scan = { at: now - 1e6, seen: disk };
    scans.push(scan);
    await sleep(scanMs);
    return { root: checkout, items: [], sum: git.totals([]), seen: scan.seen };
  };
  part.init(cx);
  for (const start = now; now - start <= until; now += 100) {
    const paths = events[now - start];
    if (paths) { disk++; watchers.splice(0).forEach(resolve => resolve(paths)); }
    for (const due of waits.filter(([at]) => at <= now)) { waits.splice(waits.indexOf(due), 1); due[1](); }
    await settle();
    for (const [ms, fn] of ticks) if ((now - start) % ms === 0) fn(cx);
    await settle();
  }
  part.closed = true;
  return { scans, disk, shown: part.stats.seen };
}
const every = (step, from, to, ...paths) => Object.fromEntries(Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => [from + i * step, paths]));

test("Files leaves about 2 s between scans while files change, and always ends on the last change", async () => {
  const idle = await scanning({});
  assert.deepEqual(idle.scans.map(s => s.at), [0, 10000, 20000, 30000]);
  // A single change still shows at once.
  const one = await scanning({ events: { 5000: ["/repo/a"] }, until: 8000 });
  assert.ok(one.scans[1].at <= 5500, String(one.scans[1].at));
  assert.equal(one.shown, 1);
  for (const step of [100, 200, 700, 1100]) {
    const busy = await scanning({ events: every(step, 1000, 21000, "/repo/a") });
    const during = busy.scans.filter(s => s.at >= 1000 && s.at <= 21000).map(s => s.at);
    for (let i = 1; i < during.length; i++) {
      assert.ok(during[i] - during[i - 1] >= 2000, `${step} ms: ${during}`);
      assert.ok(during[i] - during[i - 1] <= 3500, `${step} ms: ${during}`);
    }
    assert.equal(busy.shown, busy.disk, step + " ms: the last change is shown");
    assert.ok(busy.scans.find(s => s.seen === busy.disk).at <= 21000 + 3000, step + " ms: soon after it");
  }
});

test("a change during a scan, or during the pause after it, is never missed", async () => {
  for (const at of [100, 200, 300, 400, 500, 1000, 2200, 2300, 2400, 2500]) {
    const { shown, scans } = await scanning({ events: { 5000: ["/repo/a"], [5000 + at]: ["/repo/a"] }, until: 9900 });
    assert.equal(shown, 2, `${at} ms after the first: ${JSON.stringify(scans)}`);
  }
  const slow = await scanning({ events: { 5000: ["/repo/a"], 7000: ["/repo/a"] }, scanMs: 4000, until: 19000 });
  assert.equal(slow.shown, 2, "during a slow scan");
});

test("the main checkout ignores files inside dev worktrees and Git's object store", async () => {
  const inside = await scanning({ until: 9900, events: every(700, 1000, 9000,
    "/repo/.director/worktrees/fix/src/a.js", "/private/repo/.git/worktrees/fix/index", "/repo/.git/objects/ab/cdef") });
  assert.equal(inside.scans.length, 1);
  for (const path of ["/repo/.director/worktrees/fix", "/repo/.git/index", "/repo/.git/HEAD", "/repo/.director/tickets.json", "/repo", "/"]) {
    const { scans } = await scanning({ until: 9900, events: { 5000: ["/repo/.git/objects/ab/cdef", path] } });
    assert.equal(scans.length, 2, path);
  }
  const own = await scanning({ root: "/repo/.director/worktrees/fix", until: 9900, events: { 5000: ["/repo/.director/worktrees/fix/src/a.js"] } });
  assert.equal(own.scans.length, 2, "its own files");
});

test("All shows a file created or deleted in an open folder of a dev worktree at once, and only then", async () => {
  const dev = ".director/worktrees/fix", open = [".director", ".director/worktrees", dev, dev + "/src"];
  const scans = async (path, more) => (await scanning({ until: 9900, filter: "all", open, events: { 5000: [path] }, ...more })).scans.map(s => s.at);
  // In an open folder, the folder itself, or one that holds an open folder: only those can change the rows.
  for (const path of [`/repo/${dev}/new.js`, `/repo/${dev}/src/new.js`, `/private/repo/${dev}/src/new.js`, `/repo/${dev}/src`]) {
    const at = await scans(path);
    assert.equal(at.length, 2, path);
    assert.ok(at[1] <= 5500, `${path}: ${at}`);
  }
  assert.equal((await scans(`/repo/${dev}/src`, { open: [dev + "/src/deep"] })).length, 2, "above an open folder");
  // Everything else still waits for the poll.
  for (const path of [`/repo/${dev}/lib/deep.js`, `/repo/${dev}/src/deep/a.js`, `/repo/${dev}/src-old/a.js`, "/repo/.director/worktrees/other/src/new.js",
    "/repo/.git/objects/ab/cdef", "/repo/.git/worktrees/fix/index"]) assert.deepEqual(await scans(path), [0], path);
  assert.deepEqual(await scans(`/repo/${dev}/src/new.js`, { filter: "changed" }), [0], "Changed does not show it");
  assert.deepEqual(await scans(`/repo/${dev}/src/new.js`, { open: [".director", ".director/worktrees"] }), [0], "closed folder");
});

test("a file list cut at Herdr's output limit says so and shows no half name", async () => {
  const limit = 8 << 20, name = i => `folder/file-${String(i).padStart(8, "0")}.txt`;
  let list = "";
  for (let i = 0; list.length <= limit; i++) list += `?? ${name(i)}\0`;
  const status = { full: "?? a\0", half: list.slice(0, limit), whole: list.slice(0, limit - 32) + "?? " + "b".repeat(28) + "\0" };
  for (const [kind, stdout] of Object.entries(status)) {
    const { part, imports, labels } = files(async (cmd, args) => ({ code: 0, stderr: "",
      stdout: args.includes("rev-parse") ? "abc\n" : args.includes("status") ? stdout : "" }));
    if (kind !== "full") assert.equal(stdout.length, limit);
    part.stats = await part.measure("/r", { path: "/r", branch: "main" });
    assert.ok(part.stats.items.every(({ rel }) => /^(a|b{28}|folder\/file-\d{8}\.txt)$/.test(rel)), kind);
    Object.assign(part, { sel: "/r", mainPath: "/r", worktrees: [{ path: "/r", branch: "main" }], tickets: { root: "/r" } });
    part.render(imports.directorTheme());
    assert.equal(labels.includes("Too many files for Git to list here: some are missing"), kind !== "full", kind);
  }
});

test("submodules and nested repositories are shown as folders and never open in the editor", async t => {
  const { part, root, home, run, runIn, measure, lists, tooltips, clicks, opened, calls } = repository(t, "-b", "main");
  mkdirSync(home + "/lib");
  runIn(home + "/lib", "init", "-q");
  writeFileSync(home + "/lib/a", "a\n");
  runIn(home + "/lib", "add", "a");
  runIn(home + "/lib", "commit", "-qm", "Library");
  writeFileSync(root + "/old name", "same\n");
  run("add", ".");
  run("commit", "-qm", "Shop");
  run("submodule", "add", "-q", home + "/lib", "vendor lib");
  run("commit", "-qm", "Submodule");
  writeFileSync(root + "/vendor lib/a", "changed\n");
  mkdirSync(root + "/nested");
  runIn(root + "/nested", "init", "-q");
  writeFileSync(root + "/nested/b", "b\n");
  run("mv", "old name", "new name");
  part.stats = await measure();
  assert.deepEqual(part.stats.items.map(({ rel, code, dir }) => [rel, code, Boolean(dir)]),
    [["nested/", "?", true], ["new name", "R", false], ["vendor lib", "M", true]]);
  assert.equal(calls.filter(([, ...args]) => args.includes("diff")).length, 2, "no extra process");
  Object.assign(part, { sel: root, mainPath: root, worktrees: [{ path: root, branch: "main" }] });
  part.tickets = { root };
  part.render();
  const list = lists.at(-1);
  list.draw(0, 3);
  for (const rel of ["nested/", "vendor lib"]) assert.ok(tooltips.includes(rel + " · Another Git repository"), rel);
  for (let i = 0; i < 3; i++) clicks.get("director-files-changed")(list.key(i), { notify() {} });
  assert.deepEqual(opened, [root + "/new name"]);
});

test("a new repository shows its files with either Git object format", async t => {
  for (const format of ["sha1", "sha256"]) {
    const { root, run, measure } = repository(t, "--object-format=" + format);
    writeFileSync(root + "/a", "1\n2\n");
    run("add", "a");
    const { error, items } = await measure();
    assert.equal(error, undefined, format);
    assert.deepEqual(items, [{ rel: "a", code: "A", a: 2, d: 0 }], format);
  }
});

test("a scan asks Git for the fork of a dev only when a commit moved it, and nothing twice", async t => {
  const { part, root, home, calls, run, runIn } = repository(t, "-b", "main"), dev = home + "/fix";
  writeFileSync(root + "/a", "1\n");
  run("add", "."); run("commit", "-qm", "a");
  run("worktree", "add", "-q", "-b", "director/fix", dev);
  writeFileSync(dev + "/b", "2\n");
  runIn(dev, "add", "."); runIn(dev, "commit", "-qm", "b");
  const jobs = [], cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); } }, main = realpathSync(root);
  Object.assign(part.view, { folder: () => root, onScreen: () => true });
  Object.assign(part, { watch() {}, sel: realpathSync(dev), tab: "files", tickets: { root: main, poll() {} } });
  const scan = async () => {
    calls.length = 0;
    part.refresh(cx);
    while (jobs.length) await jobs.shift();
    assert.equal(part.error, null);
    return calls.map(call => ["merge-base", "rev-parse", "worktree", "diff", "status"].find(word => call.includes(word))).join(" ");
  };
  const shown = () => [part.stats.label, ...part.stats.items.map(item => item.rel)].join("|"), since = "Since main: its commits and uncommitted work";
  assert.equal(await scan(), "worktree merge-base diff diff status");
  assert.equal(shown(), since + "|b");
  assert.equal(await scan(), "worktree diff diff status", "nothing moved");
  // main takes the work of the dev: the fork moves, and nothing is left to show.
  run("merge", "-q", "--ff-only", "director/fix");
  assert.equal(await scan(), "worktree merge-base diff diff status");
  assert.equal(shown(), since);
  runIn(dev, "checkout", "-q", "--orphan", "director/new");
  assert.match(await scan(), /^worktree diff/);
  assert.match(shown(), /^No commits yet: every file is new\|a\|b$/);
});

test("Changed says when Git cannot list the new files, and still shows the rest", async () => {
  const { part, labels, imports } = files(async (_, args) => args.includes("status") ? { code: 128, stdout: "", stderr: "fatal: index file corrupt\n" }
    : { code: 0, stderr: "", stdout: args.includes("--numstat") ? "1\t0\ta\0" : "" });
  part.worktrees = [{ path: "/repo", head: "abc" }];
  part.stats = await part.measure("/repo", part.worktrees[0]);
  assert.deepEqual(part.stats.items.map(item => item.rel), ["a"]);
  part.render(imports.directorTheme());
  assert.ok(labels.includes("New files cannot be listed: fatal: index file corrupt"));
});

test("All reads every open folder with two commands, and tells ignored files through links too", async t => {
  const { part, root, home, calls, run, tooltips, lists, imports } = repository(t, "-b", "main"), cx = { notify() {}, spawn(fn) { jobs.push(fn(cx)); } }, jobs = [];
  const names = Array.from({ length: 10 }, (_, i) => "d" + i);
  for (const name of names) { mkdirSync(`${root}/${name}/in`, { recursive: true }); writeFileSync(`${root}/${name}/in/a.log`, ""); writeFileSync(`${root}/${name}/b.js`, ""); }
  mkdirSync(home + "/outside");
  writeFileSync(home + "/outside/c.log", "");
  symlinkSync(home + "/outside", root + "/link");
  symlinkSync(".", root + "/loop");
  writeFileSync(root + "/.gitignore", "*.log\nd9/\n");
  Object.assign(part, { sel: root, filter: "all", worktrees: [{ path: root }] });
  part.resetTree(root);
  part.folders = new Set([...names.flatMap(name => [name, name + "/in"]), "link", "gone"]);
  const load = async () => { calls.length = 0; await part.loadTree(root, cx); while (jobs.length) await jobs.shift(); };
  await load();
  assert.deepEqual(calls.map(([command]) => command), ["sh", "sh"]);
  assert.ok(!part.folders.has("gone"), "a folder that is gone closes");
  const ignored = [...part.ignored].flatMap(([path, { names }]) => [...names].map(name => path + "/" + name)).sort();
  assert.deepEqual(ignored, ["/d9", ...names.map(name => name + "/in/a.log"), "d9/b.js", "d9/in"].sort());
  assert.deepEqual(part.entries.get("link").map(entry => entry.name), ["c.log"]);
  assert.deepEqual(part.entries.get("").slice(-3).map(entry => [entry.name, entry.dir]), [["link", true], ["loop", true], [".gitignore", false]]);
});

test("Changed draws only visible rows, ignores deleted and stale clicks", () => {
  const { part, opened, clicks, lists, labels } = files(), cx = { notify() {} };
  const items = Array.from({ length: 2100 }, (_, i) => ({ rel: "file" + i, a: 1, code: i ? "M" : "D" }));
  part.stats = { root: part.sel, items, sum: git.totals(items) };
  part.render();
  const list = lists[0];
  assert.equal(list.count, 2000);
  assert.deepEqual([...new Set(list.height)], [28]);
  assert.equal(labels.includes("file0"), false);
  assert.equal(list.draw(1, 21).length, 20);
  assert.ok(labels.includes("file20") && !labels.includes("file21"));
  const click = clicks.get("director-files-changed");
  click(list.key(0), cx);
  click(list.key(17), cx);
  part.mainPath = null; // a failed Git lookup keeps the selection but invalidates the displayed rows
  click(list.key(19), cx);
  part.mainPath = "/repo";
  part.sel = "/another";
  click(list.key(18), cx);
  assert.deepEqual(opened, ["/repo/file17"]);
});

test("All reuses flattened paths across redraws and refreshes on folder toggles and loaded entries", async () => {
  const { part, opened, clicks, lists } = files(async () => ({ code: 0, stdout: "=\0d1\0f\0new\0" })), cx = { notify() {} };
  part.local = true;
  part.treeRoot = part.sel;
  const dirs = Array.from({ length: 10 }, (_, i) => ({ name: "d" + i, dir: true }));
  part.entries.set("", dirs);
  for (const { name } of dirs) {
    part.folders.add(name);
    part.entries.set(name, Array.from({ length: 499 }, (_, i) => ({ name: "f" + i, dir: false })));
  }
  part.render();
  const flat = part.treeRowsCache;
  part.render();
  assert.equal(part.treeRowsCache, flat);
  assert.equal(lists[1].count, 5000);
  assert.equal(lists[1].draw(5, 15).length, 10);
  const click = clicks.get("director-files-tree");
  click(lists[1].key(1), cx);
  assert.deepEqual(opened, ["/repo/d0/f0"]);
  click(lists[1].key(0), cx);
  part.render();
  assert.equal(lists[2].count, 4501);
  await part.loadFolders(["d1"], part.sel, cx);
  part.render();
  assert.equal(lists[3].count, 4003);
  assert.equal(lists[3].key(2), "rfd1/new");
});

test("an open folder of a submodule does not take away what Git ignores elsewhere", async t => {
  const home = mkdtempSync(tmpdir() + "/director-submodule-"), root = home + "/main", tasks = [], cx = { notify() {}, spawn(fn) { tasks.push(fn(cx)); } };
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "protocol.file.allow=always", ...args], { cwd, env });
  for (const name of ["lib", "main"]) {
    mkdirSync(`${home}/${name}/src`, { recursive: true });
    git(`${home}/${name}`, "init", "-q");
    writeFileSync(`${home}/${name}/.gitignore`, name === "lib" ? "*.tmp\n" : "*.log\n");
    git(`${home}/${name}`, "add", ".");
    git(`${home}/${name}`, "commit", "-qm", "Initial");
  }
  git(root, "submodule", "--quiet", "add", home + "/lib", "lib");
  for (const name of ["a.log", "src/b.log", "lib/c.tmp", "lib/d.log"]) writeFileSync(root + "/" + name, "");
  const { part } = files(async (cmd, args, opts) => {
    const r = spawnSync(cmd, args, { ...opts, env, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  });
  Object.assign(part, { filter: "all", tickets: null, watch() {} });
  Object.assign(part.view, { onScreen: () => false, folder: () => root });
  const flush = async () => { while (tasks.length) await tasks.shift(); };
  part.refresh(cx);
  await flush();
  for (const folder of ["src", "lib"]) part.toggleFolder(folder, cx);
  await flush();
  part.refresh(cx);
  await flush();
  const ignored = [...part.ignored].flatMap(([path, { names }]) => [...names].map(name => [path, name].filter(Boolean).join("/")));
  assert.deepEqual(ignored.sort(), ["a.log", "lib/c.tmp", "src/b.log"]);
});

test("All checks one batch per folder in the selected worktree without delaying the tree", async t => {
  const home = mkdtempSync(tmpdir() + "/director-ignore-"), root = home + "/main", linked = home + "/linked";
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: home + "/.gitconfig", GIT_CONFIG_NOSYSTEM: "1" };
  const run = (...args) => execFileSync("git", args, { cwd: root, env });
  mkdirSync(root);
  run("init", "-q");
  run("config", "--global", "core.excludesFile", home + "/global");
  writeFileSync(home + "/global", "global.txt\n");
  writeFileSync(root + "/.git/info/exclude", "private.txt\n");
  writeFileSync(root + "/tracked.log", "tracked");
  run("add", "tracked.log");
  run("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Initial");
  run("worktree", "add", "-q", "--detach", linked);
  mkdirSync(root + "/build/out", { recursive: true });
  mkdirSync(root + "/src");
  writeFileSync(root + "/.gitignore", "*.log\nbuild/\n");
  writeFileSync(root + "/src/.gitignore", "*.tmp\n!keep.tmp\n");
  for (const name of ["private.txt", "global.txt", "line\nbreak.log", "build/out/file", "src/a b.tmp", "src/keep.tmp"])
    writeFileSync(root + "/" + name, "");
  writeFileSync(linked + "/line\nbreak.log", "");

  const checks = [], tasks = [], cx = { notify() {}, spawn(fn) { tasks.push(fn(cx)); } };
  async function flush() { while (tasks.length) await tasks.shift(); }
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const { part, lists, tooltips, colors, imports } = files(async (cmd, args, opts) => {
    if (args.some(arg => arg.includes("check-ignore"))) {
      checks.push(opts.cwd);
      await wait;
    }
    const r = spawnSync(cmd, args, { ...opts, env, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  });
  part.filter = "all";
  part.tickets = null;
  part.view.onScreen = () => false;
  part.watch = () => {};
  part.view.folder = () => root;
  function draw() {
    assert.ifError(part.error);
    lists.length = 0;
    colors.clear();
    tooltips.length = 0;
    part.render({ ...imports.directorTheme(), muted: "#888888", working: "#00ff00" });
    const list = lists.at(-1);
    list.draw(0, list.count);
    return tooltips.filter(tip => tip === "Ignored by Git").length;
  }
  part.refresh(cx);
  await tasks.shift();
  assert.equal(draw(), 0);
  assert.ok(colors.has("build"), "rows are visible while Git is pending");
  part.toggleFolder("build", cx);
  part.toggleFolder("src", cx);
  release();
  await flush();
  part.toggleFolder("build/out", cx);
  await flush();
  assert.equal(draw(), 7);
  for (const name of ["build", "out", "file", "line\nbreak.log", "a b.tmp", "private.txt", "global.txt"])
    assert.equal(colors.get(name), "#888888", name);
  for (const name of ["tracked.log", "src", "keep.tmp"]) assert.notEqual(colors.get(name), "#888888", name);
  draw();
  assert.deepEqual(checks, [part.sel, part.sel], "only root and src, including after redraw");
  writeFileSync(root + "/src/.gitignore", "");
  part.refresh(cx);
  await flush();
  assert.equal(draw(), 6);
  assert.equal(colors.get("a b.tmp"), "#00ff00");
  part.select(part.worktrees[1].path, cx);
  await flush();
  assert.equal(draw(), 0);
  assert.equal(colors.get("line\nbreak.log"), "#00ff00");
  assert.equal(checks.at(-1), part.sel);

  const local = home + "/local";
  mkdirSync(local);
  writeFileSync(local + "/global.txt", "");
  part.view.folder = () => local;
  const before = checks.length;
  part.refresh(cx);
  await flush();
  assert.equal(part.local, true);
  assert.equal(draw(), 0);
  assert.ok(colors.has("global.txt"));
  assert.equal(checks.length, before);
});

test("plan usage is one line with the highest limit of each agent, and unfolds to every window of each account", () => {
  const store = new Map(), cx = { notify() {} };
  const { part, labels, tooltips, clicks, colors, imports } = files(undefined, store), theme = imports.directorTheme();
  const draw = () => { labels.length = 0; tooltips.length = 0; clicks.clear(); part.render(theme); };
  draw();
  assert.ok(labels.includes("Plan usage: not reported yet"));
  part.view.planUsage = () => [];
  draw();
  assert.ok(labels.includes("Plan usage: not reported yet"));
  const five = { label: "5h", percent: 31.4, resets_at: null }, week = { label: "week", percent: 92, resets_at: null };
  part.view.planUsage = () => [
    { engine: "claude", name: "Claude Code", roles: ["devs", "lead"], account: null, limits: [{ ...five, percent: 10 }] },
    { engine: "codex", name: "Codex", roles: ["devs"], account: { label: "c@example.org", default: false }, limits: [five, week] },
    { engine: "codex", name: "Codex", roles: ["lead"], account: { label: "d@example.org", default: false }, limits: [{ ...week, percent: 12 }] }];
  draw();
  assert.deepEqual(labels.slice(-4), ["Codex", "92%", "Claude Code", "10%"], "the fullest first");
  assert.equal(colors.get("92%"), theme.attention);
  assert.equal(colors.get("10%"), theme.text);
  clicks.get("director-files-usage-line")({}, cx);
  assert.deepEqual(JSON.parse(store.get("director.files.view"))["/repo"], { sel: "/repo", filter: "changed", base: "branch", usage: true });
  draw();
  for (const label of ["c@example.org", "d@example.org", "Nearly out", "5h", "31%", "Week", "92%", "default", "Plenty left", "12%"])
    assert.ok(labels.includes(label), label);
  assert.ok(tooltips.includes("5h ▓▓▓░░░░░░░ 31% used"));
  assert.ok(tooltips.includes("Codex · Devs\nAccount: c@example.org\n5h ▓▓▓░░░░░░░ 31% used\nWeek ▓▓▓▓▓▓▓▓▓░ 92% used\nWeek: Nearly out"));
  assert.ok(tooltips.some(tip => tip.startsWith("Claude Code · Lead and devs\nAccount: Default account\n")));
  const again = files(undefined, store).part;
  again.loadView();
  assert.equal(again.usageOpen, true);
  clicks.get("director-files-usage-line")({}, cx);
  assert.equal(JSON.parse(store.get("director.files.view"))["/repo"].usage, undefined);
  draw();
  assert.ok(!labels.includes("c@example.org"));
  // A ticket being edited in the panel takes the whole height.
  Object.assign(part, { tab: "tickets", tickets: { form: {}, render: () => ui().imports.div() } });
  draw();
  assert.ok(!labels.includes("Codex"));
});

test("a signed-out agent shows a sign in place of a percentage, and unfolds to the command for its account", () => {
  const cx = { notify() {}, write_to_clipboard: words => copied.push(words) }, copied = [];
  const { part, labels, tooltips, clicks, colors, imports } = files(), theme = imports.directorTheme();
  const draw = () => { labels.length = 0; tooltips.length = 0; clicks.clear(); part.render(theme); };
  const week = percent => [{ label: "week", percent, resets_at: null }], command = "CODEX_HOME=~/.codex-work codex login";
  const codex = { engine: "codex", name: "Codex", roles: ["devs"], account: { label: "work", default: false }, limits: [], signedOut: command };
  const claude = { engine: "claude", name: "Claude Code", roles: ["lead"], account: null, limits: week(98), signedOut: null };
  part.view.planUsage = () => [claude, codex];
  part.usageW = 300;
  draw();
  assert.deepEqual(labels.slice(-4), ["Codex", "Signed out", "Claude Code", "98%"], "before the fullest, and never 0%");
  assert.equal(colors.get("Signed out"), theme.attention);
  assert.ok(tooltips.includes("Codex: Signed out\nClick for the command to sign in"));
  part.usageW = 200;
  draw();
  assert.deepEqual(labels.slice(-3), ["Codex", "Claude Code", "98%"], "a narrow panel keeps the sign only");
  assert.ok(tooltips.some(tip => tip.startsWith("Codex: Signed out")));
  clicks.get("director-files-usage-line")({}, cx);
  draw();
  for (const label of ["work", "Signed out", "To sign in, type this in a terminal:", command]) assert.ok(labels.includes(label), label);
  assert.ok(tooltips.includes(`Codex · Devs\nAccount: work\nSigned out. To sign in, type this in a terminal: ${command}`));
  clicks.get("director-files-usage-codex-0-sign-in")({}, cx);
  assert.deepEqual(copied, [command]);
  draw();
  assert.ok(tooltips.includes("Copied"));
  // Two accounts: the other one still has its percentage, and the tooltip says which one is out.
  part.usageW = 300;
  part.view.planUsage = () => [codex, { ...codex, account: { label: "home", default: true }, limits: week(12), signedOut: null }];
  part.showUsage(false, cx);
  draw();
  assert.deepEqual(labels.slice(-2), ["Codex", "12%"]);
  assert.ok(tooltips.includes("Codex (work): Signed out\nClick for the command to sign in"));
  part.view.planUsage = () => [{ ...codex, limits: week(12), signedOut: null }];
  draw();
  assert.ok(!tooltips.some(tip => tip.includes("Signed out")), "gone at the next look");
});

test("Plan usage names the model group when two limits share a window, and always shows the worst one", () => {
  const { part, imports, labels, tooltips } = files();
  const limit = (label, percent, group) => ({ label, percent, resets_at: null, group });
  const draw = (...limits) => {
    labels.length = tooltips.length = 0;
    part.usageRow(imports.directorTheme(), { engine: "agy", name: "Antigravity", roles: ["devs"], account: null, limits: terms.usageLimits(limits) }, 0);
    return labels.join("|");
  };
  assert.match(draw(limit("week", 95, "Gemini Models"), limit("week", 20, "Other Models")), /Nearly out\|Week Gemini…\|95%\|Week Other …\|20%$/);
  assert.ok(tooltips.some(tip => /\nWeek · Gemini Models ▓+░* 95% used\nWeek · Other Models ▓+░* 20% used\nWeek · Gemini Models: Nearly out$/.test(tip)), tooltips.join("\n\n"));
  assert.match(draw(limit("5h", 10, "A"), limit("5h", 5, "B"), limit("week", 30, "A"), limit("week", 92, "B")), /5h A\|10%\|Week B\|92%$/);
  // One group needs no name.
  assert.match(draw(limit("week", 40, "Gemini Models")), /\|Week\|40%$/);
  assert.ok(tooltips.includes("Week ▓▓▓▓░░░░░░ 40% used"));
});

test("the side panel follows the displayed dev once, switches branch and rows together and respects reduced motion", () => {
  const { part, imports, labels, lists, transitions, heights } = files();
  const path = "/repo/auth", cx = { notify() {} };
  part.worktrees.push({ path, branch: "director/auth" });
  part.view.reviewState = () => ({});
  part.view.shownDev = () => "t2";
  part.devs = () => [{ cwd: path + "/src", address: "t2", labels: { "director.number": "2" } }];
  part.stats = { root: part.sel, items: [{ rel: "old.txt" }], sum: git.totals([]) };
  part.refresh = () => { part.loading = true; };
  assert.equal(part.followReview(cx), true);
  assert.equal(part.sel, path);
  part.render();
  assert.equal(heights.get("director-files-header"), imports.size.paneHeader);
  assert.ok(labels.includes("Dev #2") && labels.includes("auth"));
  assert.equal(lists.length, 0);
  assert.ok(transitions.some(([id, prop, ms]) => id === "director-files-inspection" && prop === "opacity" && ms === imports.motionMs.view));
  transitions.length = 0;
  const items = [{ rel: "src/login.js", a: 12, d: 3, code: "M" }];
  part.stats = { root: path, items, sum: git.totals(items) };
  part.render(imports.directorTheme(null, true));
  lists.at(-1).draw(0, 1);
  for (const text of ["1 changed file", "login.js", "src", "+12", "−3", "M"]) assert.ok(labels.includes(text), text);
  assert.deepEqual(transitions, []);
  part.select("/repo", cx);
  assert.equal(part.followReview(cx), false, "manual selection sticks");
});

test("the side panel shows the ticket and the notes of a verified dev, and preserves a hidden draft", () => {
  const { part, labels, clicks } = files();
  const path = "/repo/auth", ticket = { id: "T-9", dev: "auth", title: "Login", status: "review", dev_instance: "first", dev_number: 4 };
  const dev = { address: "t2", state: "live", cwd: path, labels: { "director.role": "dev", "director.project": "/repo",
    "director.number": "2", "director.slug": "auth", "director.task": ticket.title, "director.instance": "first" } };
  part.worktrees.push({ path, branch: "director/auth" });
  part.sel = path;
  part.tabKey = "tab";
  part.refresh = () => {};
  part.devs = () => [dev];
  const cx = { notify() {} }, draw = () => { labels.length = 0; clicks.clear(); part.render(); };
  Object.assign(part.tickets, { open: [ticket], poll() {}, blurForm() {}, startForm(item) { this.form = { ticket: item }; } });
  draw();
  assert.ok(labels.includes("Login") && labels.includes("T-9"));
  Notes.all.length = 0;
  part.switchTab("notes", cx);
  assert.deepEqual([Notes.all[0].folder, Notes.all[0].slug, Notes.all[0].polls], ["/repo", "auth", 1]);
  part.syncNotes(cx);
  assert.equal(Notes.all.length, 1, "the same dev keeps its field");
  part.sel = "/repo";
  part.syncNotes(cx);
  assert.ok(Notes.all[0].closed && !part.notesPart);
  draw();
  assert.ok(labels.includes("No dev in this worktree"));
  part.sel = path;
  part.switchTab("files", cx);
  draw();
  const open = clicks.get("director-files-ticket");
  part.tickets.form = { ticket: { id: "T-5" } };
  open({}, cx);
  assert.equal(part.tickets.form.ticket.id, "T-5");
  part.tickets.form = null;
  open({}, cx);
  assert.equal(part.showTickets, true);
  assert.equal(part.tickets.form.ticket, ticket);
  part.tickets.form = null;
  part.tab = "files";
  dev.labels["director.instance"] = "replacement";
  draw();
  assert.ok(!labels.includes("T-9") && !clicks.has("director-files-ticket"));
  part.devs = () => [];
  draw();
  assert.ok(labels.includes("Login") && clicks.has("director-files-ticket"), "a review keeps its worktree after its dev left");
  part.tickets.error = "Cannot read the board";
  draw();
  assert.ok(!clicks.has("director-files-ticket"));
});

test("the Tickets tab groups open tickets, puts decisions first, and opens one in the panel", () => {
  const { part, labels, lists, clicks, tooltips, TicketsPart } = files(), cx = { notify() {}, focus_handle: () => ({}) }, started = [];
  part.tickets = new TicketsPart("/repo");
  part.tickets.lastAt = Date.now();
  part.tickets.poll(cx);
  const items = [{ id: "T-1", title: "Ship it", status: "todo", priority: "high" }, { id: "T-2", title: "Look at it", status: "review" },
    { id: "T-3", title: "Choose it", status: "doing" }, { id: "T-4", title: "Closed", status: "done" }, { id: "T-5", title: "Later", status: "doing", paused_at: "2026-01-01T00:00:00Z" }];
  Object.assign(part.tickets, { items, open: items.filter(item => item.status !== "done"), view: { showDone: false }, setView(patch) { this.view = patch; },
    pendingDecision: ticket => ticket.id === "T-3" ? { status: "open" } : ticket.id === "T-1" ? { status: "deferred" } : null, startForm: ticket => started.push(ticket?.id ?? null) });
  part.tab = "tickets";
  const draw = () => { labels.length = tooltips.length = 0; clicks.clear(); part.render(); const list = lists.filter(list => list.id === "director-files-tickets-list").at(-1); list.draw(0, list.count); return Array.from({ length: list.count }, (_, i) => list.key(i)); };
  assert.deepEqual(draw(), ["gdecision", "rT-3", "greview", "rT-2", "gdoing", "rT-5", "gtodo", "rT-1"]);
  for (const text of ["4 open", "Needs you", "Choose it", "In review", "To do"]) assert.ok(labels.includes(text), text);
  assert.ok(tooltips.includes("T-5 · Later\nPaused"));
  clicks.get("director-files-tickets-list")("rT-2", cx);
  clicks.get("director-tickets-new")({}, cx);
  assert.deepEqual(started, ["T-2", null]);
  clicks.get("director-files-tickets-list")("gdoing", cx);
  assert.deepEqual(draw(), ["gdecision", "rT-3", "greview", "rT-2", "gdoing", "gtodo", "rT-1"]);
  part.tickets.view.showDone = true;
  assert.ok(draw().includes("rT-4"));
  part.tickets.error = "Cannot read the board";
  draw();
  assert.ok(labels.includes("Cannot read the board"));
  assert.ok(!clicks.has("director-tickets-new"));
  Object.assign(part.tickets, { items: [], open: [], error: null });
  labels.length = 0;
  part.render();
  assert.ok(labels.includes("No open ticket"));
  part.tickets.items = null;
  part.render();
  assert.ok(labels.includes("Loading tickets…"));
});

test("the Inspector opens the shared actions on the right-clicked ticket and on the keyboard cursor", async () => {
  const h = ticketHost({ width: 260 }), id = "director-files-tickets-list";
  h.items = [ticket(1, "review"), ticket(2, "todo"), ticket(3, "doing", { paused_at: "2026-01-01" })];
  await h.open("panel");
  const { part } = files();
  Object.assign(part, { tab: "tickets", tickets: h.part });
  const draw = h.draw;
  h.draw = () => { draw(); if (!h.part.form) part.render(undefined, h.cx); };
  await h.render();
  const right = async key => { h.elements.get(id).on_item_secondary_click(key, {}, h.cx); await h.render(); };
  await right("gtodo");
  assert.equal(h.part.directorMenu.open, null);
  await h.resize({ width: 216, height: 360 }, id + "-list");
  h.part.error = "Cannot read the board";
  await right("rT-2");
  assert.equal(h.part.directorMenu.open, null);
  h.part.error = null;
  await right("rT-2");
  h.part.keys.focus(); // Herdr can move focus again before the button comes up.
  h.elements.get(id + "-list").on_window_mouse_up({}, h.cx);
  assert.equal(h.focused, h.part.directorMenu.list);
  assert.equal(h.elements.get("tickets-more-surface").width, 200);
  assert.equal(h.part.form, null);
  assert.deepEqual(h.choices("tickets-more"), ["Open", "Comment", "Status", "Priority", "Owner", "Labels", "Force now", "Pause", "Copy ID", "Cancel ticket"]);
  await h.pick("tickets-more", "Priority");
  await h.pick("tickets-more", "High");
  assert.deepEqual(h.writes(), [["T-2", "--priority", "high"]]);
  await right("rT-2");
  part.folded.add("todo");
  await h.render();
  assert.notEqual(h.part.list.cursor, "T-2");
  await h.pick("tickets-more", "Labels");
  assert.deepEqual(h.part.acting, ["T-2"], "a refresh cannot move a label change to another ticket");
  await h.key("escape", "home", "down", "shift-f10");
  assert.ok(h.has("Resume") && !h.has("Pause"));
  await h.pick("tickets-more", "Cancel ticket");
  assert.deepEqual(h.part.prompt.ids, ["T-3"]);
  assert.ok(h.has("Cancel T-3"));
  assert.equal(h.writes().length, 1, "Cancel waits for the same reason as on the Board");
  h.imports.closePopover(h.part, h.cx);
  await h.key("s");
  assert.equal(h.part.directorMenu.open, "tickets-set-status");
  await h.key("escape", "menu");
  await h.pick("tickets-more", "Comment");
  assert.equal(h.part.current.id, "T-3");
  assert.equal(h.part.directorTyping, "ticket-comment");
});

test("a row of the Tickets tab shows the engine of a live dev, the lead, or nobody", () => {
  const { part, imports, icons } = files(), t = imports.directorTheme();
  const live = new Map([["auth", { engine: "codex", address: "t1" }]]);
  const drawn = ticket => { icons.length = 0; const mark = part.owner(t, ticket, live); return mark && [...icons]; };
  assert.deepEqual(drawn({ id: "T-1", assignee: "dev", dev: "auth" }), ["mods/director/brand/slashes.svg"]);
  assert.deepEqual(drawn({ id: "T-2", assignee: "lead" }), ["mods/director/brand/lead.svg"]);
  assert.equal(drawn({ id: "T-3", assignee: "dev", dev: "gone" }), null);
  assert.equal(drawn({ id: "T-4", assignee: "user" }), null);
});

test("in a narrow Inspector the tabs scroll and the button that closes it stays out of them", () => {
  const { part, scrolls, clicks } = files();
  part.render();
  assert.deepEqual(scrolls.get("director-files-tabs"), ["director-files-tab"]);
  assert.ok(clicks.has("director-files-collapse"));
});

test("Hide Inspector only closes a unique Files pane on screen and protects ticket drafts", () => {
  const calls = [], { part, clicks } = files(undefined, new Map(), { run: (...args) => calls.push(args) });
  const panes = [{ pane: "terminal" }, { pane: "inspector", files: true }];
  Object.assign(part.view, { onScreen: () => true, inTab: () => panes, filesOf: list => list.find(p => p.files) });
  part.render();
  const hide = clicks.get("director-files-collapse");
  part.tickets.form = {};
  hide();
  part.tickets.form = null;
  panes.push({ pane: "second", files: true });
  hide();
  panes.pop();
  assert.deepEqual(calls, []);
  hide();
  assert.deepEqual(calls, [["pane.close", { pane: "inspector" }]]);
});

test("plan bars are quiet until a window nears its end", () => {
  const { part, imports, fills } = files();
  for (const appearance of ["dark", "light"]) {
    const theme = imports.directorTheme({ theme: () => ({ appearance }) });
    for (const [engine, percent, color] of [["claude", 12, theme.secondary], ["codex", 79, theme.secondary], ["agy", 80, theme.attention], ["claude", 98, theme.danger]]) {
      fills.length = 0;
      part.usageRow(theme, { engine, name: engine, roles: ["lead"], limits: [{ label: "5h", percent }] }, 0);
      assert.equal(fills.at(-1), color);
    }
  }
});

test("Editor shows the full relative path and save state through editing, a failed write and retry", async t => {
  const { open, file, view, cx, controls, flush } = fixture(t);
  const editor = await open();
  editor.root = file.slice(0, file.lastIndexOf("/"));
  const draw = () => { view.labels.length = 0; view.clicks.clear(); editor.render(); };
  draw();
  assert.deepEqual(view.icons, ["mods/director/brand/file.svg", "mods/director/brand/close.svg"]);
  assert.ok(view.labels.includes(file.split("/").slice(-2).join("/")) && view.labels.includes("Saved"));
  editor.code.type("local edit");
  await flush();
  draw();
  assert.ok(view.labels.includes("Modified") && view.clicks.has("director-editor-save"));
  controls.beforeSave = () => { throw Error("Read-only"); };
  view.clicks.get("director-editor-save")({}, cx);
  draw();
  assert.ok(view.labels.includes("Saving…"));
  await flush();
  draw();
  assert.ok(view.labels.includes("Save failed") && view.labels.some(s => s.includes("Read-only")));
  controls.beforeSave = null;
  view.clicks.get("director-editor-save")({}, cx);
  await flush();
  draw();
  assert.ok(view.labels.some(s => s.startsWith("Saved at ")) && !view.labels.includes("Save failed"));
});

for (const changed of [false, true]) test(`closing after Undo ignores a pending draft, disk changed: ${changed}`, async t => {
  const { open, flush, controls, file } = fixture(t), a = await open();
  let resume;
  controls.beforeDraft = () => new Promise(resolve => { resume = resolve; });
  a.code.type("half a thought");
  controls.beforeDraft = null;
  a.code.type("disk");
  await a.close();
  resume();
  await flush();
  if (changed) writeFileSync(file, "written by a dev");
  const b = await open();
  assert.equal(b.recovery, false);
  assert.equal(b.code.value(), changed ? "written by a dev" : "disk");
});

test("old plan usage shows its age in the summary and each window and offers Refresh", () => {
  const { part, labels, clicks, colors, imports } = files(), theme = imports.directorTheme();
  const old = { percent: 87, label: "week", stale: true, measured_at: Date.now() / 1000 - 11 * 3600 };
  part.view.planUsage = () => [{ engine: "codex", name: "Codex", roles: ["lead"], limits: [old] }];
  let calls = 0;
  part.view.cockpit = { refreshUsage() { calls++; } };
  part.usageOpen = true;
  part.render(theme);
  assert.equal(labels.filter(l => l === "87% · 11 h ago").length, 2);
  assert.notEqual(colors.get("87% · 11 h ago"), theme.attention);
  assert.ok(!labels.includes("Getting high"));
  clicks.get("director-files-refresh-usage")({}, { notify() {}, timer: { after() {} } });
  assert.equal(calls, 1);
});

test("the Inspector still warns about a limit reported ten minutes ago", () => {
  const { part, labels, colors, imports } = files(), theme = imports.directorTheme();
  const limit = { percent: 98, label: "week", stale: false, show_age: true, measured_at: Date.now() / 1000 - 600 };
  part.view.planUsage = () => [{ engine: "claude", name: "Claude Code", roles: ["lead"], limits: [limit] }];
  part.usageOpen = true;
  part.render(theme);
  assert.equal(labels.filter(l => l === "98% · 10 min ago").length, 2);
  assert.equal(colors.get("98% · 10 min ago"), theme.danger);
  assert.ok(labels.includes("Nearly out"));
});
