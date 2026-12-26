// node --test tests/lead_engines.test.mjs. Which agent runs in the lead's pane, from lead/engines.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { moduleSource } from "./director-host.js";

const table = readFileSync(new URL("../mods/director/lead/engines.json", import.meta.url), "utf8");
const common = files => Function("appHome", "readTextFile",
  moduleSource("common") + "\nreturn { LEAD_ENGINES, engineIn, leadRow, readLeads };")(() => "/app", async path => files[path] ?? null);

test("each row is recognized in its pane, an added agent by the id its lead registered", async () => {
  const files = { "/app/mods/director/lead/engines.json": table, "/app/data/director/leads.json": JSON.stringify({
    t1: { engine: "acp:opencode" }, t2: { engine: "acp:goose", ended_at: 5 }, t3: { engine: "claude" } }) };
  const c = common(files);
  await c.readLeads();
  for (const [key, row] of Object.entries(JSON.parse(table))) for (const app of row.apps) if (key !== "acp:*") {
    assert.equal(c.engineIn({ app }), key);
    assert.equal(c.engineIn({ app, program: { shell: true } }), null);
  }
  assert.equal(c.engineIn({ program: { key: "antigravity" } }), "agy");
  assert.equal(c.engineIn({ app: "director-acp", terminal: "t1" }), "acp:opencode");
  for (const terminal of ["t2", "t3", "t4", undefined]) assert.equal(c.engineIn({ app: "director-acp", terminal }), null);
  assert.equal(c.engineIn({ app: "constructor", program: { key: "nvim" } }), null);
  assert.equal(c.engineIn(null), null);
  assert.equal(c.leadRow("acp:opencode").wait, "event");
  assert.equal(c.leadRow("gemini"), undefined);
  assert.equal(c.leadRow("acp:local-model"), undefined);
  assert.equal(c.leadRow("constructor"), undefined);
  // A row of its own describes one added agent. The pane still says who it is.
  files["/app/mods/director/lead/engines.json"] = JSON.stringify({ "acp:goose": { apps: ["director-acp"], tested: true }, ...JSON.parse(table) });
  await c.readLeads();
  assert.equal(c.leadRow("acp:goose").tested, true);
  assert.equal(c.leadRow("acp:opencode").tested, false);
  assert.equal(c.engineIn({ app: "director-acp", terminal: "t1" }), "acp:opencode");
});

test("Claude Code and Codex need no table, and only they can be chosen for now", async () => {
  for (const text of [undefined, "{", "[]"]) {
    const c = common({ "/app/mods/director/lead/engines.json": text, "/app/data/director/leads.json": text });
    await c.readLeads();
    assert.equal(c.engineIn({ app: "claude-code" }), "claude");
    assert.equal(c.engineIn({ program: { key: "codex" } }), "codex");
    assert.equal(c.engineIn({ app: "antigravity" }), null);
  }
  assert.deepEqual(common({}).LEAD_ENGINES, ["claude", "codex"]);
});
