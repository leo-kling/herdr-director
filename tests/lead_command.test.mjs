// node --test tests/lead_command.test.mjs. The lead's command, prompts and saved roles. The fixture is in helpers/lead.mjs.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { fixture } from "./helpers/lead.mjs";

test("the full Claude playbook survives both Bash launch paths, Codex gets just the core and path", async t => {
  const f = fixture(t), v = f.view();
  const source = name => readFileSync(new URL("../mods/director/lead/" + name, import.meta.url), "utf8");
  for (const name of ["claude-lead-prompt.md", "codex-lead-prompt.md", "LEAD.md"])
    writeFileSync(f.mod + "/lead/" + name, source(name));
  const core = source("claude-lead-prompt.md").trim()
    .replace("{{PROJECT}}", f.folder).replace("{{LEAD_MD}}", f.mod + "/lead/LEAD.md");
  assert.match(core, /Director lead.*Do not implement.*director-dev.*review.*integrate/s);
  assert.match(core, /LEAD.md.*before your first action.*director-dev lead-sync --ack/is);
  assert.match(core, /lead-sync --ack`\. Before acting, run `director-dev context` and read the handoff/);
  assert.match(core, /previous lead's state, project memory and user instructions from other engines/);
  f.save({ lead: { engine: "claude", account: f.account } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  const argv = v.leadArgv();
  assert.ok(Buffer.byteLength(argv[2]) < 64 * 1024); // the whole bash -c script is one argument
  f.ok(...argv);
  const book = source("LEAD.md");
  for (const instructions of [book, core]) {
    assert.ok(instructions.includes("Use the bundled `director-*` commands"));
    assert.ok(instructions.includes("Generated messages start with `Director:`"));
  }
  assert.ok(book.includes("`Director: event`") && book.includes("`Director: the user`"));
  const update = book + "\nIt's literal: '$HOME' $(exit 19) `exit 20` {{PROJECT}} \"$&\"\n";
  writeFileSync(f.mod + "/lead/LEAD.md", update);
  await v.launchLead(v.owned.lead, "previous", f.cx);
  const records = f.records();
  assert.equal(records.length, 3);
  for (const [i, { args, env, prompt }] of records.entries()) {
    const index = args.indexOf("--append-system-prompt-file");
    assert.ok(index >= 0);
    assert.equal(prompt, core + "\n\n" + (i ? update : book));
    assert.equal(statSync(args[index + 1]).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(args[index + 1])).mode & 0o777, 0o700);
    assert.equal(env.CLAUDE_CONFIG_DIR, f.account);
  }
  assert.doesNotMatch(JSON.stringify(f.sent), /playbook|lead-sync/);
  f.save({ lead: { engine: "codex" } });
  assert.ok(await v.loadSettings());
  f.ok(...v.leadArgv());
  const message = f.records().at(-1).args.at(-1);
  assert.ok(message.startsWith(core));
  assert.ok(message.length < 1024 && message.includes("greet the user"));
});

test("no command line carries the playbook, on the first start, a restart or a resume", async t => {
  const f = fixture(t), v = f.view(), secret = "run the whole vitest suite";
  writeFileSync(f.mod + "/lead/LEAD.md", secret);
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  for (const first of [true, false]) for (const resume of [null, "previous"])
    assert.ok(!v.leadArgv(resume, first)[2].includes(secret));
  f.ok(...v.leadArgv());
  await v.launchLead(v.owned.lead, "previous", f.cx);
  const records = f.records();
  assert.equal(records.length, 3);
  for (const { args, prompt } of records) {
    assert.ok(prompt.endsWith(secret));
    assert.ok(!args.join(" ").includes(secret));
  }
  assert.ok(!JSON.stringify([f.sent, f.commands]).includes(secret));
  // A temporary file never stays behind, and an unchanged playbook is not written again.
  const folder = f.data + "/lead-prompts", [name, ...rest] = readdirSync(folder);
  assert.deepEqual(rest, []);
  const before = statSync(folder + "/" + name).ino;
  await v.loadPrompts();
  assert.equal(statSync(folder + "/" + name).ino, before);
});

test("a Claude Code without the prompt file option still starts, on its session, and is told to read the playbook", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  f.env.OLD_CLAUDE = "1";
  await v.launchLead(v.owned.lead, "previous", f.cx);
  const [file, fresh, resumed, last, ...more] = f.records().map(r => r.args);
  assert.deepEqual(more, []);
  for (const args of [file, fresh]) assert.ok(args.includes("--append-system-prompt-file"));
  assert.ok(file.includes("--resume") && !fresh.includes("--resume"));
  assert.equal(resumed[resumed.indexOf("--resume") + 1], "previous");
  assert.ok(!last.includes("--resume")); // the stand-in refuses every session
  for (const args of [resumed, last]) {
    const text = args[args.indexOf("--append-system-prompt") + 1];
    assert.ok(text.includes(`Read ${f.mod}/lead/LEAD.md in full before acting`));
    assert.ok(text.includes("director-dev lead-sync --ack"));
  }
});

test("a prompt file deleted after the launch was prepared does not stop the lead", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  rmSync(f.data + "/lead-prompts", { recursive: true });
  f.ok(...v.leadArgv());
  assert.match(f.records().at(-1).args.join(" "), /--append-system-prompt You are the Director tech lead/);
});

test("a prompt file that cannot be written leaves a lead that reads the playbook itself, and says so", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  writeFileSync(f.data + "/lead-prompts", "in the way");
  await v.loadPrompts();
  assert.match(v.notice, /Could not write the lead's prompt file/);
  f.ok(...v.leadArgv());
  const [{ args }, ...more] = f.records();
  assert.deepEqual(more, []);
  assert.ok(args[args.indexOf("--append-system-prompt") + 1].includes(`Read ${f.mod}/lead/LEAD.md in full`));
});

test("a Claude command with its own --append-system-prompt still gives the lead its instructions, last", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "claude" } });
  writeFileSync(f.config, JSON.stringify({ claude: "claude --append-system-prompt 'Be brief.'" }));
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  f.ok(...v.leadArgv());
  const [{ args }] = f.records();
  assert.ok(!args.includes("--append-system-prompt-file")); // which of the two options wins is not documented
  assert.match(args[args.lastIndexOf("--append-system-prompt") + 1], /^You are the Director tech lead/);
});

test("a lead that ends on its own is never started again by the prompt fallback", async t => {
  for (const code of ["0", "2", "143"]) {
    const f = fixture(t), v = f.view();
    f.save({ lead: { engine: "claude" } });
    assert.ok(await v.loadSettings());
    await v.loadPrompts();
    f.env.FAKE_EXIT = code;
    f.ok(...v.leadArgv());
    assert.equal(f.records().length, 1, code);
  }
});

test("a lead started by an earlier version with the playbook in its command is still recognised", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  const text = `Start ${f.folder} ${f.mod}/lead/LEAD.md\n\nplaybook`.replaceAll("'", "'\\''");
  const stamped = v.leadArgv(null, true, true, true), plain = v.leadArgv(null, true, false);
  // The exact end of those commands: the engine with the text, the end record, then the shell.
  const shell = '\n)\nexec "${SHELL:-bash}" -i';
  assert.ok(plain[2].endsWith(` '--append-system-prompt' '${text}'${shell}`));
  assert.match(stamped[2].slice(stamped[2].lastIndexOf(text) + text.length), /^'\nCLAUDE_CONFIG_DIR='' python3 '.*\/director-dev' _lead end '.*' claude\n\)\nexec "\$\{SHELL:-bash\}" -i$/s);
  for (const argv of [stamped, plain]) {
    assert.ok(v.legacyLead(argv));
    assert.ok(!v.legacyLead([...argv.slice(0, 2), argv[2].replace("playbook", "another text")]));
  }
  assert.ok(v.legacyLead(v.leadArgv()));
});

test("wrapper checks follow each lead launch path and exclude private command values", async t => {
  const f = fixture(t), v = f.view();
  for (const [engine, command, marker] of [
    ["claude", "VAR=private mise run lead --option private", "system:mise run lead"],
    ["claude", "bash /bin/launch.sh private", "system:bash launch.sh"],
    ["codex", "/bin/wrapper --option private", "playbook:wrapper"],
  ]) {
    f.save({ lead: { engine } });
    writeFileSync(f.config, JSON.stringify({ [engine]: command }));
    assert.ok(await v.loadSettings());
    v.prompts = { [engine]: "Run director-dev context" };
    const script = v.leadArgv("previous", false)[2];
    const stamps = [...script.matchAll(/--wrapper '([^']+)'/g)].map(m => m[1]);
    assert.deepEqual(stamps, [marker.replace(/^\w+:/, "resume:"), marker]);
    v.prompts = {};
    assert.doesNotMatch(v.leadArgv()[2], /--wrapper/);
  }
});

test("Director lead overrides use the configured command when the environment value is empty", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "codex" } });
  f.env.DIRECTOR_CODEX = "codex --new-private";
  assert.ok(await v.loadSettings());
  assert.ok(v.leadBase.argv.includes("--new-private"));
  f.env.DIRECTOR_CODEX = "";
  assert.ok(await v.loadSettings());
  assert.ok(!v.leadBase.argv.includes("--new-private"));
});

test("environment beats config, Claude settings and safe mode on all paths, default account", async (t) => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { model: "opus", effort: "max", mode: "safe" } });
  writeFileSync(f.config, JSON.stringify({ claude: "wrong", projects: { [f.root]: { claude: "wrong" } } }));
  f.env.DIRECTOR_CLAUDE = `'CLAUDE_CONFIG_DIR=/stale account' env --unset=CLAUDE_CONFIG_DIR claude --model=old -m=old --effort low --effort=high --dangerously-skip-permissions --permission-mode bypassPermissions --permission-mode=bypassPermissions --settings='{"keep":true,"permissions":{"defaultMode":"bypassPermissions"}}'`;
  assert.ok(await v.loadSettings(), v.settingsError);
  f.ok(...v.leadArgv());
  await v.launchLead(v.owned.lead, "test-session", f.cx);
  const launches = f.records();
  assert.equal(launches.length, 3);
  for (const { args, env } of launches) {
    assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
    assert.doesNotMatch(JSON.stringify(args), /bypass|dangerously/);
    // Whole values only: temporary paths may contain "old" (macOS "folders").
    assert.ok(!args.some((a) => /(^|=)(old|low|high)$/.test(a)), JSON.stringify(args));
    assert.deepEqual(args.slice(2, 6), ["--model", "opus", "--effort", "max"]);
    assert.equal(args[0], "--settings");
    const settings = JSON.parse(args[1]);
    assert.ok(settings.keep);
    assert.equal(f.ok("bash", "-c", settings.statusLine.command).trim(), "statusline");
  }
  f.env.DIRECTOR_CODEX = "codex --yolo --dangerously-bypass-approvals-and-sandbox";
  f.save({ lead: { engine: "codex" } });
  assert.ok(await v.loadSettings());
  assert.deepEqual(v.leadBase.argv.slice(0, 3),
    ["codex", "--dangerously-bypass-approvals-and-sandbox", "--no-daemon"]);
});

test("recognized launchers preserve unrelated options, opaque commands own mode", (t) => {
  const v = fixture(t).view();
  const lead = { engine: "codex", mode: "safe" };
  for (const cmd of ["mise codex", "mise x node -- codex", "bunx --bun @openai/codex@latest", "npx -y codex@1"]) {
    const prefix = cmd.split(" ");
    assert.deepEqual(v.leadEngineFlags(lead, [...prefix, "--yolo", "--no-alt-screen", "-anever", "-sdanger-full-access"]),
      [...prefix, "--no-alt-screen", "--no-daemon"]);
  }
  assert.deepEqual(v.leadEngineFlags(lead, ["wrapper", "codex", "--yolo"]), ["wrapper", "codex", "--yolo"]);
  const claude = { engine: "claude", mode: "safe" };
  const launcher = ["mise", "exec", "node", "--", "npx", "--yes", "@anthropic-ai/claude-code"];
  assert.deepEqual(v.leadEngineFlags(claude, [...launcher, "--permission-mode=bypassPermissions", "--settings=data.json"]),
    [...launcher, "--settings", "data.json"]);
});

test("Ask first gives the lead what it gives a dev", (t) => {
  const v = fixture(t).view();
  const cases = JSON.parse(readFileSync(new URL("ask_first.json", import.meta.url), "utf8")); // test_director_dev.py reads it too
  for (const [engine, command, asks] of cases) {
    const offset = v.engineOffset(engine, command);
    assert.deepEqual(offset ? [...command.slice(0, offset), ...v.askFirst(engine, command.slice(offset))] : command, asks, command.join(" "));
  }
});

test("Director's options go before the agent's own separator", (t) => {
  const v = fixture(t).view(), tui = ["-c", 'tui.alternate_screen="never"'];
  for (const [mode, more] of [["safe", []], ["yolo", ["--dangerously-bypass-approvals-and-sandbox"]]])
    assert.deepEqual(v.leadEngineFlags({ engine: "codex", mode, model: "m" }, ["codex", "--search", "--", "--yolo"]),
      ["codex", "--search", ...more, "--no-daemon", ...tui, "-m", "m", "--", "--yolo"]);
  assert.deepEqual(v.leadEngineFlags({ engine: "codex", mode: "safe", model: "m" }, ["my-agent", "--", "codex"]), ["my-agent", "--", "codex", "-m", "m"]);
  const said = ["--append-system-prompt", "--dangerously-skip-permissions"];
  for (const mode of ["safe", "yolo"])
    assert.deepEqual(v.leadEngineFlags({ engine: "claude", mode }, ["claude", ...said]).slice(0, 3), ["claude", ...said]);
});

test("missing settings are optional, malformed and unreadable settings stop auto-start and restart", async (t) => {
  const f = fixture(t), v = f.view();
  assert.ok(await v.loadSettings());
  f.pane.program = { key: "claude" };
  for (const file of [f.state, f.config]) {
    for (const text of ["{", "null", "[]", '{"projects":[]}', null]) {
      if (text === null) { rmSync(file); mkdirSync(file); } else writeFileSync(file, text);
      assert.equal(await v.loadSettings(), false);
      assert.match(v.settingsError, /\.json/);
      f.ok(...v.leadArgv());
      await f.restart(v);
      assert.deepEqual(f.sent, []);
      assert.deepEqual(f.records(), []);
    }
    rmSync(file, { recursive: true });
  }
  f.save({ lead: { mode: "typo" } });
  assert.equal(await v.loadSettings(), false);
  f.save({ lead: { mode: "safe" } });
  assert.ok(await v.loadSettings());
  assert.equal(v.settingsError, null);
});

test("merge only edited fields, preserve unknowns, reject concurrent conflicts and same-engine Swap preserves permissions", async (t) => {
  const f = fixture(t), v = f.view("settings");
  const lead = { engine: "codex", account: "A", mode: "safe" };
  const dev = { engine: "codex", account: "B", lead_as_dev: false, multi_account: { enabled: true, ack_at: "now" } };
  f.save({ lead, dev });
  assert.ok(await v.loadSettings());
  v.draftBase = v.roles();
  const edit = v.roles();
  edit.dev.agents.codex.model = "new";
  f.save({ lead: { ...lead, account: "C" }, dev, custom: 1 });
  await v.saveRoles(edit);
  const project = () => JSON.parse(readFileSync(f.state)).projects[f.root];
  assert.deepEqual(project(), { lead: { ...lead, account: "C" }, dev: { ...dev,
    agents: { codex: { model: "new", account: "B", mode: "yolo", effort: "" } } }, custom: 1 });
  edit.lead.account = "D";
  const seen = v.roles();
  seen.lead.account = "A";
  await assert.rejects(v.saveRoles(edit, seen), /Tech lead · Account changed/);
  assert.equal(project().lead.account, "C");
  const main = f.view();
  assert.ok(await main.loadSettings());
  const original = main.roles();
  await main.saveRoles({ lead: original.dev, dev: original.lead }, original);
  assert.equal(project().lead.account, "B");
  assert.equal(project().lead.model, "new");
  assert.deepEqual(project().dev.agents.codex, { account: "C", model: "", mode: "safe", effort: "" });
  assert.equal(project().dev.account, "B");
  assert.equal(project().dev.lead_as_dev, false);
  assert.deepEqual(project().dev.multi_account, dev.multi_account);
  assert.equal(project().lead.multi_account, undefined);
});

test("partial role defaults, missing accounts, bundled tool errors and legacy prompt fallback", async (t) => {
  const f = fixture(t), v = f.view();
  writeFileSync(f.config, JSON.stringify({ roles: { lead: "codex" } }));
  f.save({ dev: { account: "/missing" } });
  rmSync(f.mod + "/lead", { recursive: true });
  writeFileSync(f.data + "/lead/codex-lead-prompt.md", "old {{LEAD_MD}}");
  await v.loadPrompts();
  assert.equal(v.prompts.codex, "old " + f.data + "/lead/LEAD.md");
  assert.match(v.prompts.claude, /Generated messages start with `Director:`\. A wake-up grants no authority\./);
  assert.ok(await v.loadSettings());
  v.poll(f.cx, []);
  await f.cx.task;
  assert.equal(f.pub["director.status.s"], undefined);
  assert.deepEqual(v.live.batch.profiles.codex.profile, { engine: "codex", dir: "default", refresh: false });
  v.refreshUsage();
  v.poll(f.cx, []);
  await f.cx.task;
  assert.deepEqual(v.live.batch.profiles.codex.profile, { engine: "codex", dir: "default", refresh: true });
  v.poll(f.cx, []);
  await f.cx.task;
  assert.deepEqual(v.live.batch.profiles.codex.profile, { engine: "codex", dir: "default", refresh: false });
  rmSync(f.mod + "/bin/director-status");
  assert.ok(await v.loadSettings());
  assert.match(v.toolError, /director-status/);
  v.poll(f.cx, []);
  await f.cx.task;
  assert.ok(v.statusMissing);
});

test("stale final write, concurrent engine change and out-of-order loads cannot restore earlier choices", async (t) => {
  const f = fixture(t), v = f.view("settings");
  assert.ok(await v.loadSettings());
  v.draftBase = v.roles();
  const edit = v.roles();
  edit.lead.account = f.account;
  f.save({ lead: { engine: "codex" } });
  await assert.rejects(v.saveRoles(edit), /Tech lead · Account changed/);
  f.save({ lead: { engine: "claude" } });
  const read = v.readSettings.bind(v);
  v.readSettings = async () => {
    const snapshot = await read();
    f.save({ lead: { mode: "safe" } });
    return snapshot;
  };
  await assert.rejects(v.saveRoles(edit), /stale/);
  const main = f.view(), slow = await main.readSettings();
  let resolve;
  const delayed = new Promise((done) => { resolve = done; });
  main.readSettings = () => delayed;
  const earlier = main.loadSettings();
  delete main.readSettings;
  writeFileSync(f.state, "broken");
  assert.equal(await main.loadSettings(), false);
  resolve(slow);
  assert.equal(await earlier, false);
  assert.match(main.settingsError, /state.json/);
  f.ok(...main.leadArgv());
  assert.deepEqual(f.records(), []);
});

test("rules match the main checkout from a subdirectory and safe options stay in place", async (t) => {
  const f = fixture(t), v = f.view();
  mkdirSync(f.root + "/sub");
  v.folder = () => f.root + "/sub";
  f.save({ lead: { engine: "codex", mode: "safe", effort: "high", model: "custom" } });
  writeFileSync(f.config, JSON.stringify({ codex: "wrong", rules: [
    { prefix: f.root.split("/main repo")[0], codex: "wrong" },
    { prefix: "~/main repo/", codex: 'codex -m=old -cmodel_reasoning_effort=low --config=model=old --sandbox read-only --ask-for-approval=on-request --config=sandbox_mode=danger-full-access --no-alt-screen' }
  ] }));
  assert.ok(await v.loadSettings());
  assert.deepEqual(v.leadBase.argv, ["codex", "--sandbox", "read-only", "--ask-for-approval=on-request", "--no-alt-screen",
    "--no-daemon", "-m", "custom", "-c", 'model_reasoning_effort="high"']);
});

test("in config.json the exact path of a project comes before a link to it, even when it is empty", async t => {
  const f = fixture(t), v = f.view(), link = f.root + "-link";
  symlinkSync(f.root, link);
  f.save({ lead: { engine: "codex" } });
  for (const [own, command] of [[{}, "codex"], [undefined, "other"]]) {
    writeFileSync(f.config, JSON.stringify({ projects: { [link]: { codex: "other" }, [f.root]: own } }));
    assert.ok(await v.loadSettings());
    assert.equal(v.leadBase.argv[0], command);
  }
});

test("a lead whose agent is not installed says what to do next, and keeps quiet otherwise", async t => {
  const f = fixture(t), v = f.view(), missing = /^Director: claude is not installed\. Install it, or choose another agent in Settings/m;
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  await v.loadPrompts();
  assert.doesNotMatch(f.ok(...v.leadArgv()), missing);
  rmSync(f.env.HOME + "/claude");
  assert.match(f.ok(...v.leadArgv()), missing);
});

test("one installed agent starts both roles and keeps its settings after Ask first", async t => {
  for (const [only, missing, name] of [["codex", "claude", "Codex"], ["claude", "codex", "Claude Code"]]) {
    const f = fixture(t), v = f.view();
    rmSync(f.env.HOME + "/" + missing);
    assert.ok(await v.loadSettings());
    assert.equal(v.roles().lead.engine, only);
    assert.equal(v.roles().dev.engine, only);
    assert.equal(v.leadBase.argv[0], only);
    assert.match(v.notice, new RegExp(name + ".*lead.*devs.*sign in", "i"));
    await v.loadPrompts();
    f.ok(...v.leadArgv());
    assert.equal(f.records().length, 1);
    const settings = f.view("settings");
    assert.ok(await settings.loadSettings());
    assert.equal(settings.roles().dev.engine, only);
    assert.equal(settings.roles().lead.engine, only);
    await settings.saveRoles({ lead: { mode: "safe" } });
    assert.ok(await v.loadSettings());
    assert.equal(v.roles().lead.mode, "safe");
    await settings.saveRoles({ lead: { model: "custom" } });
    assert.ok(await v.loadSettings());
    assert.equal(v.roles().lead.model, "custom");
    assert.equal(v.roles().lead.engine, only);
    assert.equal(v.roles().dev.engine, only);
  }
});

test("one installed agent leaves explicit choices and custom launchers alone", async t => {
  const f = fixture(t), v = f.view();
  rmSync(f.env.HOME + "/claude");
  for (const config of [{ roles: { lead: "claude" } }, { claude: "my-wrapper" }, { rules: [{ prefix: f.root, claude: "my-wrapper" }] }]) {
    writeFileSync(f.config, JSON.stringify(config));
    assert.ok(await v.loadSettings());
    assert.equal(v.roles().lead.engine, "claude");
    assert.equal(v.leadBase.argv[0], config.roles ? "claude" : "my-wrapper");
  }
  rmSync(f.config);
  f.env.DIRECTOR_CLAUDE = "other-wrapper";
  assert.ok(await v.loadSettings());
  assert.equal(v.leadBase.argv[0], "other-wrapper");
  delete f.env.DIRECTOR_CLAUDE;
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  assert.equal(v.roles().lead.engine, "claude");
  assert.equal(v.notice, undefined);
});

test("the Claude lead keeps existing hooks and tests a project file before starting Python", async t => {
  const f = fixture(t), v = f.view();
  f.save({ lead: { engine: "claude" } });
  assert.ok(await v.loadSettings());
  const custom = { hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "true" }] }], Stop: [] }, statusLine: { type: "command", command: "mine" } };
  const flags = v.leadEngineFlags({ engine: "claude" }, ["claude", "--settings", JSON.stringify(custom)]);
  const settings = JSON.parse(flags[flags.indexOf("--settings") + 1]);
  const hook = settings.hooks.PostToolUse.pop().hooks[0];
  assert.deepEqual(settings, custom);
  assert.equal(hook.type, "command");
  assert.ok(hook.timeout <= 2);
  writeFileSync(f.mod + "/bin/director-a2a", "import sys, json\nprint(json.dumps(sys.argv[1:]))\nraise SystemExit(2)");
  assert.equal(f.ok("sh", "-c", hook.command), "");
  mkdirSync(f.data + "/a2a");
  writeFileSync(f.data + "/a2a/" + createHash("sha256").update(f.root).digest("hex") + ".now", "");
  assert.deepEqual(JSON.parse(f.ok("sh", "-c", hook.command)), ["_remind", f.data, f.root]);
  assert.ok(!v.leadEngineFlags({ engine: "codex" }, ["codex"]).join(" ").includes("_remind"));
});
