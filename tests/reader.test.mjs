// Run with node --test tests/reader.test.mjs. The Read view of the editor: a Markdown file cut into parts, its pictures, its links.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { directorHost, moduleSource } from "./director-host.js";
import { strict } from "./helpers/strict.mjs";
import { devWorktree } from "../mods/director/gitstat.js";
import * as markdown from "../mods/director/markdown.js";

const { pageOf, webLink } = markdown;
const JOINER = "\u2060";
const shape = source => pageOf(source).parts.map(part => part.kind === "picture" ? `[${part.at}${part.label ? " " + part.label : ""}]` : part.kind === "code" ? `{${part.lang}|${part.text}}` : part.text.trim());
const load = (name, result, imports) => Function(...Object.keys(imports), `{ ${moduleSource(name)}\nreturn ${result} }`)(...Object.values(imports));

test("a picture on its own line takes its place, and one inside a text comes under it with a number", () => {
  assert.deepEqual(shape("# Title\n\n![Chart](chart.png)\nAfter ![the *old* page](a.png \"t\") it."),
    ["# Title", "[0]", "After Picture 1: the \\*old\\* page it.", "[1 Picture 1]"]);
  assert.deepEqual(pageOf("![A b](<my shot.png>) ![](x(1).png)").pictures, [{ path: "my shot.png", alt: "A b" }, { path: "x(1).png", alt: "" }]);
  assert.deepEqual(shape("| Before | After |\n| - | - |\n| ![b](b.png) | ![a](a.png) |\n\nEnd"),
    ["| Before | After |\n| - | - |\n| Picture 1: b | Picture 2: a |", "[0 Picture 1]", "[1 Picture 2]", "End"]);
  assert.deepEqual(shape("See ![r][shot].\n\n[shot]: shots/r.png"), ["See Picture 1: r.", "[0 Picture 1]"]);
});

test("a list goes on after a picture or a code block, with its numbers and its indent", () => {
  const { parts } = pageOf("1. One\n\n   ![x](x.png)\n\n   More\n2. Two\n   ```js\n   a\n     b\n   ```\n   - Nested\n3. Three");
  assert.deepEqual(parts.map(part => [part.kind, part.indent, part.text?.trim()]), [["text", 0, "1. One"], ["picture", 3, undefined], ["text", 3, "More"], ["text", 0, "2. Two"],
    ["code", 3, "a\n  b"], ["text", 3, "- Nested"], ["text", 0, "3. Three"]]);
});

test("code is never read as Markdown, and a definition reaches the part that uses it", () => {
  assert.deepEqual(shape("```md\n![a](a.png)\n```\n\n    ![b](b.png)\n\nText `![c](c.png)`"), ["{md|![a](a.png)}", "{|![b](b.png)}", `Text \`!${JOINER}[c](c.png)\``]);
  assert.deepEqual(shape("---\nname: x\n---\nBody"), ["{yaml|name: x}", "Body"]);
  assert.deepEqual(shape("~~~\nopen"), ["{|open}"]);
  assert.match(shape("[Guide][g]\n\n![p](p.png)\n\n[g]: https://a.example\nEnd")[0], /\[g\]: https:\/\/a\.example/);
});

test("a picture of the web is its text and its address, and the renderer never gets one", () => {
  assert.deepEqual(shape("![Logo](https://x.example/a|b.png)"), ["Logo (picture not loaded: <https://x.example/a%7Cb.png>)"]);
  assert.deepEqual(shape("[![CI](https://x.example/ci.svg)](https://ci.example)"), ["[CI](https://ci.example) (picture not loaded: <https://x.example/ci.svg>)"]);
  for (const path of ["file:///etc/passwd", "data:image/png;base64,AAAA", "//x.example/a.png", "javascript:alert(1)"]) {
    const page = pageOf(`![a](${path})`);
    assert.deepEqual([page.pictures, page.parts[0].text], [[], "a (picture not shown: only files of the project are)"], path);
  }
  const hostile = ["![a](https://x.example/a.png", "\\![a](https://x.example/a.png)", "`![a](u)` ``![", "![a\n](https://x.example/a.png)", "> ```\n> ![a](https://x.example/a.png)", "- ```\n  ![a](https://x.example/a.png)",
    "![![a](https://x.example/a.png)](https://x.example/b.png)", "!".repeat(9) + "[".repeat(9) + "a](https://x.example)", "[a]: https://x.example/![b](c)\n\n[a]", "![a](x.png)" + "y".repeat(30000), "![](x) ".repeat(900)];
  for (const source of hostile) for (const part of pageOf(source).parts) if (part.kind === "text") assert.ok(!part.text.includes("!["), JSON.stringify(source.slice(0, 60)));
});

test("a hostile file is cut in a moment", () => {
  for (const source of ["![".repeat(100000), "a`b``c ".repeat(28000), "[".repeat(200000), "> ".repeat(100000), "[a][r] ".repeat(28000) + "\n[r]: x", "[a]: " + " ".repeat(199000), "![a](" + "(".repeat(190000)]) {
    const from = Date.now();
    pageOf(source);
    assert.ok(Date.now() - from < 1000, `${JSON.stringify(source.slice(0, 20))}: ${Date.now() - from} ms`);
  }
});

test("only a web address opens, and it says its real host", () => {
  assert.deepEqual(webLink("https://good.example@bad.example/x y"), { href: "https://good.example@bad.example/x%20y", host: "bad.example" });
  for (const link of ["javascript:alert(1)", "file:///etc/passwd", "other.md", "#title", "http://", "vscode://x", "", null, undefined]) assert.equal(webLink(link), null, String(link));
});

// ── In the editor ──
const PNG = Buffer.from("89504e470d0a1a0a0000000d494844520000000400000002080200000000", "hex"); // the head of a picture of 4 × 2
function fixture(t, text, name = "report.md") {
  const dir = mkdtempSync(tmpdir() + "/director-read-"), root = dir + "/shop", run = root + "/.director/runs/slow", file = run + "/" + name;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(run, { recursive: true });
  writeFileSync(file, text);
  const h = { dir, root, run, file, opened: [], copied: [], home: dir + "/home", scrolled: [] };
  let nodes = [];
  const element = first => {
    const node = { image: typeof first === "string" ? first : null };
    nodes.push(node);
    return node.el = strict({}, { get: (_, method) => (...args) => {
      if (method === "child" && typeof args[0] === "string") node.text = args[0];
      else if (method === "id") node.name = args[0];
      else node[method] = args[0] ?? true;
      return node.el;
    } });
  };
  const timers = [];
  const cx = { notify() {}, stop_propagation() {}, sleep: async () => {}, timer: { after: (_, fn) => timers.push(fn), every() {} }, spawn: fn => { fn(cx).catch(error => { h.failed = error; }); }, focus_handle: () => ({ focus() { h.focused = this; }, blur() {}, release() {}, is_focused: () => h.focused === this }),
    open_url: url => h.opened.push(url), write_to_clipboard: words => h.copied.push(words) };
  h.cx = cx;
  // Every fake answers at once, so a few turns are enough. The watch of the disk and the wait for a command never end.
  h.settle = async () => { for (let i = 0; i < 40; i++) { await new Promise(setImmediate); timers.splice(0).forEach(fn => fn(cx)); } if (h.failed) throw h.failed; };
  const host = directorHost(element), read = path => existsSync(path) ? readFileSync(path, "utf8") : null;
  const imports = { ...host, ...markdown, div: element, h_flex: element, v_flex: element, image: element, Editor: { new: element }, Input: { new: element },
    TextView: { markdown: (id, words) => { const el = element().id(id); nodes.at(-1).markdown = words; return el; } } };
  const reader = load("reader", "({ FOLDER, MAX_PARTS, READER, found, pageRows, readable, wanted, wholePicture })", imports);
  const EditorPart = load("editor", "EditorPart", { ...imports, ...reader, shared: () => false, setShared() {}, home: () => "/home", appHome: () => h.home, terminals: () => [], devWorktree, worktreeList: async () => ({ list: [] }),
    window: () => ({ active: true }), nextCommand: () => new Promise(() => {}), props: () => h.props, closeOverlay: () => { h.closed = true; }, watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
    InputState: { new: () => ({ on() {}, value: () => "", set_value() {}, set_selected_range() {}, focus() { h.focused = "field"; }, release() {} }) },
    ScrollHandle: { new: () => ({ offset: () => ({ y: h.at ?? 0 }), viewport_size: () => ({ height: 400 }), content_size: () => ({ height: 1000 }), scroll_to_item: i => h.scrolled.push(i), release() {} }) },
    exec: async (cmd, args) => { h.python = (h.python ?? 0) + 1; return { code: 0, stdout: execFileSync(cmd, args, { maxBuffer: 8 << 20 }).toString() }; },
    readTextFile: async path => read(path), writeTextFile: async (path, words, expected) => { assert.equal(read(path), expected); writeFileSync(path, words); },
    EditorState: { new: ({ value }) => ({ value: () => value, on(event, fn) { this["on_" + event] = fn; }, set_selected_range(r) { this.at = r; }, selected_range() { return this.at ?? { start: 0, end: 0 }; }, focus() { h.focused = "code"; }, release() { this.gone = true; },
      set_value(next) { value = next; }, set_soft_wrap() {}, type(next) { value = next; this.on_change({}, cx); } }) } });
  h.props = { overlay: "o", file, root, folder: root, read: true };
  h.open = async () => { h.part = new EditorPart(); h.part.init(cx); await h.settle(); h.draw(); await h.settle(); return h.draw(); };
  h.draw = () => { nodes = []; h.part.render(undefined, cx); return h; };
  h.node = id => nodes.find(node => node.name === id);
  h.texts = () => nodes.map(node => node.text).filter(Boolean);
  h.has = words => h.texts().some(said => said.includes(words));
  h.pages = () => nodes.filter(node => node.markdown != null);
  h.images = () => nodes.map(node => node.image).filter(Boolean).filter(path => path.startsWith("data/"));
  h.nodes = () => nodes;
  h.copies = () => { const at = h.home + "/data/director/reader"; return existsSync(at) ? readdirSync(at).flatMap(own => readdirSync(at + "/" + own)) : []; };
  h.click = async id => { const node = h.draw().node(id); assert.ok(node?.on_click, id); node.on_click({}, cx); await h.settle(); return h.draw(); };
  h.press = async keystroke => { h.draw().node("director-editor-page").on_key_down({ keystroke, key: keystroke }, cx); await h.settle(); return h.draw(); };
  return h;
}

test("a report opens on Read, and unsaved words stay when the view changes", async t => {
  const h = await fixture(t, "# Why\n\nOld words").open();
  assert.deepEqual(h.pages().map(node => [node.markdown, node.raw_html]), [["# Why\n\nOld words", false]]);
  const { code } = h.part;
  await h.click("director-editor-view-1");
  assert.equal(h.pages().length, 0);
  assert.equal(h.focused, "code");
  code.type("# Why\n\nNew words");
  await h.settle();
  await h.click("director-editor-view-0");
  assert.equal(h.pages()[0].markdown, "# Why\n\nNew words");
  assert.ok(h.has("Modified") && h.node("director-editor-save"));
  assert.ok(h.part.code === code && !code.gone, "the editor keeps its undo history");
  assert.equal(readFileSync(h.file, "utf8"), "# Why\n\nOld words");
  await h.click("director-editor-save");
  assert.equal(readFileSync(h.file, "utf8"), "# Why\n\nNew words");
  assert.equal(h.pages().length, 1, "Save keeps the view");
});

test("only a Markdown file has two views, and one from Files opens on Edit", async t => {
  const plain = fixture(t, "# a comment", "run.py");
  await plain.open();
  assert.ok(!plain.node("director-editor-view") && !plain.pages().length);
  const h = fixture(t, "# Title");
  h.props.read = undefined;
  await h.open();
  assert.ok(h.node("director-editor-view") && !h.pages().length);
  // The report asked for while the same file is open turns the page.
  h.part.request(h.file, h.root, h.cx, { read: true });
  await h.settle();
  assert.equal(h.draw().pages().length, 1);
});

test("Find and Line leave Read for the text", async t => {
  const h = await fixture(t, "# Title").open();
  await h.click("director-editor-st-find");
  assert.ok(!h.part.reading && h.part.findOpen && h.focused === "field");
});

test("the pictures of the project show, and what cannot says why in its place", async t => {
  const h = fixture(t, "![Good](shot%201.png)\n\n![Link](link.png)\n\n![Up](../../../../secret.png)\n\n![Fake](fake.png)\n\n![Gone](gone.png)\n\n![Web](https://x.example/a.png)\n\n![Root](" + "ROOT/logo.svg)");
  writeFileSync(h.file, readFileSync(h.file, "utf8").replace("ROOT", h.root));
  writeFileSync(h.run + "/shot 1.png", PNG);
  writeFileSync(h.dir + "/secret.png", PNG);
  writeFileSync(h.run + "/fake.png", "SECRET=1");
  symlinkSync(h.dir + "/secret.png", h.run + "/link.png");
  writeFileSync(h.root + "/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 10"/>');
  await h.open();
  const files = h.part.page.files.map(file => file.error ?? `${file.width}x${file.height}`);
  assert.deepEqual(files, ["4x2", "This file is outside the project, so it is not shown.", "This file is outside the project, so it is not shown.", "Director cannot show this file as a picture.", "This file does not exist.", "30x10"]);
  assert.equal(h.images().length, 2);
  for (const src of h.images()) assert.match(src, /^data\/director\/reader\/[a-z0-9]{8,40}\/[0-9a-f]{32}\.(png|svg)$/);
  assert.ok(h.has("gone.png") && h.has("This file does not exist."));
  assert.ok(h.pages().some(node => node.markdown.includes("picture not loaded: <https://x.example/a.png>")));
  assert.equal(h.copies().length, 2);
  // A click shows one whole, and Escape comes back.
  await h.click("director-read-0");
  assert.ok(h.node("director-editor-whole") && h.has("4 × 2"));
  await h.press("escape");
  assert.ok(!h.node("director-editor-whole") && h.images().length === 2);
});

test("the copies go with the page that needed them, and with the window", async t => {
  const h = fixture(t, "![a](a.png)");
  const old = h.home + "/data/director/reader/abandoned1", mine = h.home + "/data/director/reader/stillopen1";
  for (const folder of [old, mine]) mkdirSync(folder, { recursive: true });
  utimesSync(old, 1, 1);
  writeFileSync(h.run + "/a.png", PNG);
  writeFileSync(h.run + "/other.md", "# Nothing");
  await h.open();
  assert.equal(h.copies().length, 1);
  assert.ok(!existsSync(old) && existsSync(mine));
  h.part.request(h.run + "/other.md", h.root, h.cx, { read: true });
  await h.settle();
  assert.equal(h.copies().length, 0);
  h.part.request(h.file, h.root, h.cx, { read: true });
  await h.settle();
  assert.equal(h.copies().length, 1);
  await h.part.close();
  assert.equal(h.copies().length, 0);
});

test("at most 20 pictures are read, whatever the page asks", async t => {
  const h = fixture(t, "![a](a.png)\n\n".repeat(22));
  writeFileSync(h.run + "/a.png", PNG);
  await h.open();
  assert.deepEqual(h.part.page.files.map(file => Boolean(file.src)), [...Array(20).fill(true), false, false]);
  assert.ok(h.has("Only the first 20 pictures of a page are shown."));
  assert.equal(h.copies().length, 1);
});

test("a picture too large to draw is refused before it is copied", async t => {
  const big = Buffer.from(PNG), h = fixture(t, "![a](a.png)\n\n![b](b.svg)\n\n![c](c.svg)\n\n![d](d.svg)");
  big.writeUInt32BE(50000, 16);
  writeFileSync(h.run + "/a.png", big);
  writeFileSync(h.run + "/b.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="99999" height="99999"/>');
  writeFileSync(h.run + "/c.svg", '<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  writeFileSync(h.run + "/d.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="/etc/a.png"/></svg>');
  await h.open();
  assert.deepEqual(h.part.page.files.map(file => file.error.split(" ")[0]), ["This", "This", "Director", "Director"]);
  assert.equal(h.copies().length, 0);
});

test("a link shows its address before anything opens, and only a web page does", async t => {
  const h = await fixture(t, "[Click](https://good.example@bad.example/x)").open(), follow = url => { h.draw().pages()[0].on_link_click(url, h.cx); h.draw(); };
  follow("https://good.example@bad.example/x");
  assert.deepEqual(h.opened, []);
  assert.ok(h.has("Open a page of bad.example in your browser?") && h.has("https://good.example@bad.example/x"));
  await h.click("director-editor-link-close");
  assert.ok(!h.has("bad.example"));
  follow("https://ok.example/");
  await h.click("director-editor-link-open");
  assert.deepEqual(h.opened, ["https://ok.example/"]);
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "other.md"]) {
    follow(url);
    assert.ok(h.has("Only links to web pages open from here.") && h.has(url) && !h.node("director-editor-link-open"), url);
  }
  assert.equal(h.opened.length, 1);
});

test("a code block keeps its columns and is copied as it is", async t => {
  const h = await fixture(t, "```py\ndef a():\n    return 1\n```").open();
  assert.ok(h.texts().includes("def a():\n    return 1"));
  await h.click("director-read-0-copy");
  assert.deepEqual(h.copied, ["def a():\n    return 1"]);
  assert.ok(h.has("Copied"));
});

test("the page scrolls with the keyboard, and never past its ends", async t => {
  const h = await fixture(t, "# Long").open();
  const stops = [];
  for (const [at, key] of [[0, "pagedown"], [500, "end"], [500, "pageup"], [100, "home"], [0, "up"]]) { h.at = at; await h.press(key); stops.push(h.part.stopAt); }
  assert.deepEqual(stops, [759, 999, 140, 0, 0]); // going down, the line that must be the last one on screen
  assert.deepEqual(h.scrolled, [1, 1, 1, 1, 1]);
  await h.press("a");
  assert.equal(h.scrolled.length, 5);
});

test("a file too long to draw says so, and Edit still has all of it", async t => {
  const h = await fixture(t, "word ".repeat(41000)).open();
  assert.ok(h.has("This file is too long to read here. Edit shows all of it.") && !h.pages().length);
  await h.click("director-editor-view-1");
  assert.equal(h.part.code.value().length, 205000);
});

test("a draft to recover comes first, then its words are on the page", async t => {
  const h = await fixture(t, "Disk").open();
  h.part.code.type("Draft");
  await h.settle();
  await h.part.close();
  await h.open();
  assert.ok(h.node("director-editor-recover") && !h.pages().length && !h.node("director-editor-view"));
  await h.click("director-editor-recover");
  assert.equal(h.pages()[0].markdown, "Draft");
});

test("every control of the page has a name and a focus handle", async t => {
  const h = fixture(t, "```js\na\n```\n\n![a](a.png)");
  writeFileSync(h.run + "/a.png", PNG);
  await h.open();
  h.part.link = webLink("https://a.example");
  h.draw();
  await h.settle();
  h.draw();
  const ids = ["director-editor-view", "director-read-0-copy", "director-read-1", "director-editor-link-open", "director-editor-link-close"];
  for (const id of ids) {
    const node = h.node(id + "-key") ?? h.node(id);
    assert.ok(node.track_focus && node.track_focus === h.part.directorFocus.get(id), id);
    assert.ok((node.accessibility_label || node.text) && node.on_key_down, id);
  }
});
