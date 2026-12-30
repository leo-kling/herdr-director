import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as accent from "../mods/director/accent.js";
import { palette } from "../mods/director/director.js";
import { strict } from "./helpers/strict.mjs";

test("the D follows registered owners and pinned terminals only, even after renames or address reuse", async () => {
  const code = readFileSync(new URL("../mods/director/layout.js", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  const bar = { tab: "a", pane: "1", mod: "director", name: "Custom" };
  const lead = { tab: "a", pane: "3", terminal: "t1" }, feed = { ...lead, pane: "4", terminal: "t2" };
  const other = { ...lead, name: "Director", pane: "5", terminal: "t3" };
  const all = [bar, lead, feed, other, { ...bar, tab: "c", pane: "6" }];
  const owners = [{ ...bar, space: "s", part: "main" }];
  const terms = [lead, feed].map(p => ({ address: p.terminal, created_ms: 10, state: "live", argv: ["pin"] }));
  let color, tint, sizes, files;
  const element = path => {
    if (path) files.push(path);
    return strict({}, { get: (_, method) => value => {
      if (method === "text_color") tint = value;
      if (method === "size") sizes.push(value);
      return element();
    } });
  };
  const { picture, registerBar, syncTabs } = vm.runInNewContext(code + "\n({ picture, registerBar, syncTabs })", {
    ...accent, div: element, svg: element, appHome: () => "/app",
    shared: key => key === "director.accent" ? color : null, setShared() {}, terminals: () => terms,
    exec: async () => ({ code: 0, stdout: JSON.stringify(owners) }),
  });
  const pin = p => ({ ...p, marker: "pin", created: 10 });
  const main = { spaceId: "s", part: "main", live: { bar }, owned: { lead: pin(lead), feed: pin(feed) } };
  let task;
  const cx = { async sleep() {}, spawn(fn) { task = fn(cx); } };
  registerBar(main);
  syncTabs(cx, all);
  await task;
  const icon = (tab, p) => picture(all, tab, p)?.icon;
  assert.ok(icon("a") && icon("a", lead) && icon("a", feed) && icon("a", bar));
  assert.equal(icon("c"), undefined);
  for (const mark of [picture(all, "a"), picture(all, "a", lead)]) {
    for (color of [null, "#FF7952", "invalid", "#000000", "#FF8791", "#539BFF"]) {
      [sizes, files] = [[], []];
      mark.directorIcon();
      assert.equal(tint, palette("dark", false, accent.parseAccent(color) || "#FF7952").action);
      assert.deepEqual(files, ["mods/director/brand/Director-mono-14.svg"], "drawn, never the large icon made smaller");
      assert.deepEqual(sizes, [14, 14], "the drawing fills the tile: a margin of 1.5 px would blur each edge");
    }
  }
  for (const p of [other, { ...lead, terminal: "t3" }, { ...lead, pane: "other" }, { ...lead, tab: "b" }])
    assert.equal(icon("a", p), undefined);
  terms[0].created_ms++;
  assert.equal(icon("a", lead), undefined);
  terms[1].argv = [];
  assert.equal(icon("a", feed), undefined);
  terms[1].labels = { "director.marker": "pin" };
  assert.ok(icon("a", feed));
  bar.mod = "other";
  assert.equal(icon("a"), undefined);
  bar.mod = "director";
  main.releasePicture();
  assert.equal(icon("a", feed), undefined);
});
