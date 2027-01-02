// Shared by tests/lead_*.test.mjs. Only fake engines, tools and hc in temporary projects.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { moduleSource } from "../director-host.js";
import { boardPages, size } from "../../mods/director/director.js";

export const devTool = fileURLToPath(new URL("../../mods/director/bin/director-dev", import.meta.url));
const source = moduleSource("main") + "\nreturn { Director, live, quitLead, rememberExit };";

// macOS has no /bin/true; merged-/usr Linux has both.
const TRUE = ["/usr/bin/true", "/bin/true"].find(existsSync);

// The mod types text as no terminal: env -u HC_TERMINAL_ID -u HC_SCOPE hc <args>, never with Herdr's inherited id.
const anonHc = (args, hc) => {
  assert.equal(args.slice(0, 5).join(" "), "-u HC_TERMINAL_ID -u HC_SCOPE hc"); // the mod runs in another realm
  return hc(args.slice(5));
};

export function fixture(t) {
  // realpath: on macOS tmpdir() is a symlink (/var -> /private/var) and git reports resolved paths.
  const home = mkdtempSync(realpathSync(tmpdir()) + "/lead-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = home + "/main repo", folder = home + "/other's tree/sub", account = home + "/.work dir";
  const app = home + "/app's home", data = app + "/data/director", mod = app + "/mods/director", bin = mod + "/bin";
  const state = data + "/state.json", config = data + "/config.json", log = home + "/log";
  for (const dir of [root, account, bin, data + "/lead", mod + "/lead"]) mkdirSync(dir, { recursive: true });
  const env = { HOME: home, SHELL: TRUE, PATH: home + ":/usr/bin:/bin", CODEX_HOME: "inherited",
    CLAUDE_CONFIG_DIR: "inherited", GIT_CONFIG_NOSYSTEM: "1", LOG: log };
  // Keep even the one-use launch scripts inside this fixture's private home.
  const sandbox = (s) => s.replaceAll("/tmp/director.", home + "/director.");
  const exec = (command, args) => {
    assert.notEqual(command, "hc");
    const result = spawnSync(command, args.map(sandbox), { env, cwd: home, encoding: "utf8" });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const ok = (command, ...args) => {
    const r = exec(command, args);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  ok("git", "init", "-q", root);
  ok("git", "-C", root, "-c", "user.name=Test", "-c", "user.email=t@example.org", "commit", "-qm", "base", "--allow-empty");
  ok("git", "-C", root, "worktree", "add", "-q", "--detach", folder.slice(0, -4));
  mkdirSync(folder);
  for (const engine of ["codex", "claude"]) {
    writeFileSync(mod + "/lead/" + engine + "-lead-prompt.md", "Start {{PROJECT}} {{LEAD_MD}}");
    writeFileSync(home + "/" + engine, `#!/usr/bin/python3
import json, os, sys, subprocess
tools = [subprocess.check_output([name], text=True).strip() for name in
         ["director-dev", "director-ticket", "director-restart-lead", "director-issue"]]
# Like Claude Code: an unknown option or a missing prompt file is an error with exit code 1.
flag, prompt = "--append-system-prompt-file", None
if flag in sys.argv and "OLD_CLAUDE" not in os.environ and os.path.isfile(sys.argv[sys.argv.index(flag) + 1]):
    prompt = open(sys.argv[sys.argv.index(flag) + 1]).read()
with open(os.environ["LOG"], "a") as log:
    print(json.dumps(dict(args=sys.argv[1:], prompt=prompt, cwd=os.getcwd(), tools=tools, env=dict(os.environ))), file=log)
if flag in sys.argv and prompt is None:
    sys.exit(1)
if "FAKE_EXIT" in os.environ:
    sys.exit(int(os.environ["FAKE_EXIT"]))
sys.exit(int("resume" in sys.argv or "--resume" in sys.argv))
`, { mode: 0o700 });
  }
  writeFileSync(mod + "/lead/LEAD.md", "playbook");
  // Use the real account resolver during preparation, with a stub CLI in the fake terminal.
  writeFileSync(bin + "/director-dev", `import runpy
if __name__ == "__main__":
    print("dev")
else:
    globals().update(runpy.run_path(${JSON.stringify(devTool)}))
`);
  for (const name of ["ticket", "statusline", "restart-lead", "issue"])
    writeFileSync(bin + "/director-" + name, 'print("' + name + '")');
  copyFileSync(devTool.replace(/dev$/, "sign"), bin + "/director-sign");
  writeFileSync(bin + "/director-accounts", `import json
print(json.dumps({"codex": [{"dir": ${JSON.stringify(account)}, "label": "work"}]}))
`);
  writeFileSync(bin + "/director-status", `import json, sys
out = {"args":sys.argv[1:], "t":{"engine":"codex","session_id":"test-session","account":{"dir":${JSON.stringify(account)}}}}
if "--profiles" in sys.argv:
    requested = json.loads(sys.argv[sys.argv.index("--profiles") + 1])
    out = {"status": out, "profiles": [{"engine": engine, "dir": directory, "refresh": "--refresh" in sys.argv} for engine, directory in requested]}
print(json.dumps(out))
`);
  const pane = { tab: "tab", pane: "p", terminal: "t", program: { shell: true } }, sent = [], commands = [], pub = {};
  const term = { address: "t", state: "live", status: null, created_ms: 1, argv: ["lead-marker"],
    pid: 42, foreground: { pid: 42, argv: ["/bin/bash", "-i"] } };
  const probe = { calls: [], dirs: [], get: () => ({ ...term }) };
  let now = 10000;
  const hc = async (args) => {
    sent.push(args);
    if (args[0] === "keys") {
      pane.program = { shell: true };
      term.status = null;
      probe.afterKeys?.(term);
    } else if (pane.typed && !args[2].startsWith("bash -c '")) pane.typed.push(args[2]); // a message, where the test expects some
    else {
      assert.match(args[2], /^bash -c '/);
      const dir = sandbox(args[2].match(/\/tmp\/director\.\w+/)[0]);
      if (pane.failSend) return { code: 1 };
      if (pane.dropSend) return { code: 0 };
      ok("/bin/sh", "-c", args[2]);
      assert.equal(existsSync(dir), false);
    }
    return { code: 0 };
  };
  const read = (file) => existsSync(file) ? readFileSync(file, "utf8") : null;
  const stubs = { createHash, boardPages, size, View: class {}, hc: (args) => { assert.notEqual(args[0], "send"); return hc(args); }, home: () => home, appHome: () => app, readTextFile: async (file) => read(file),
    async exec(cmd, args, options) {
      commands.push([cmd, ...args]);
      if (cmd === "env" && args[4] === "hc") return anonHc(args, hc);
      if (cmd === "hc") {
        probe.calls.push({ args, options, now, dirs: probe.dirs.length });
        return { code: 0, stdout: JSON.stringify(probe.get(probe.calls.length)) };
      }
      const r = exec(cmd, args);
      if (cmd === "mktemp") {
        probe.dirs.push(r.stdout.trim());
        r.stdout = r.stdout.replace(home + "/", "/tmp/");
      }
      return r;
    },
    writeTextFile: async (file, text, expected) => {
      file = sandbox(file);
      if (read(file) !== expected) throw new Error("stale");
      writeFileSync(file, sandbox(text));
    },
    shared: (key) => pub[key], setShared: (key, val) => { pub[key] = val; }, Date: { now: () => now },
    panes: () => [pane], terminals: () => [term], localStorage: { setItem() {} },
    run: (name, args) => { if (name === "pane.rename") pane.name = args.name; } };
  const { Director, live, quitLead, rememberExit } = Function(...Object.keys(stubs), source)(...Object.values(stubs));
  const view = (part = "main") => {
    const data = { bar: { tab: "tab" } };
    if (part === "main") live.set("s", data);
    data.view = Object.assign(new Director(), { part, ready: true, folder: () => folder, live: data, spaceId: "s",
      owned: { lead: { tab: "tab", pane: "p", terminal: "t", created: 1, marker: "lead-marker" } },
      inTab: () => [pane], onScreen: () => true, space: () => ({ id: "s" }), mine: () => ({ tab: "tab", pane: "bar" }), config: {}, stateFile: {} });
    return data.view;
  };
  const cx = { spawn(fn) { this.task = fn(cx); }, notify() {}, get now() { return now; },
    async sleep(ms) { now += ms; probe.onSleep?.(now, term); } };
  const restart = async (v) => {
    term.status = "idle";
    assert.ok(v.restartLead(cx, "test"));
    for (let i = 0; i < 4; i++) { now += 500; v.checkRestart(cx); }
    await cx.task;
  };
  const save = (roles) => writeFileSync(state, JSON.stringify({ projects: { [root]: roles } }));
  const records = () => read(log)?.trim().split("\n").map((line) => JSON.parse(line)) || [];
  return { root, folder, mod, app, data, config, state, account, env, pane, term, pub, sent, commands, view, cx, ok, save, records, restart, probe, quitLead, rememberExit };
}

// Antigravity and an added agent, "opencode", as stand-ins that record how they were started.
export function otherLeads(f) {
  const source = new URL("../../mods/director/lead/", import.meta.url), home = f.env.HOME;
  for (const name of ["engines.json", "event-lead-prompt.md", "short-lead-prompt.md", "SHORT.md"])
    writeFileSync(f.mod + "/lead/" + name, readFileSync(new URL(name, source)));
  const standIn = readFileSync(home + "/codex", "utf8");
  writeFileSync(home + "/agy", standIn, { mode: 0o700 });
  writeFileSync(f.mod + "/bin/director-acp", standIn);
  mkdirSync(f.data + "/acp/live", { recursive: true });
  const live = (data, terminal = "t") => writeFileSync(`${f.data}/acp/live/${terminal}.json`, JSON.stringify(data));
  const leads = data => writeFileSync(f.data + "/leads.json", JSON.stringify(data));
  return { live, leads };
}
