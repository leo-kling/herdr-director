// The command lines of tool() and of cachedPython(), run by the real Python. The other tests see them without the launcher (director-host.js).
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedPython } from "../mods/director/director.js";
import { moduleSource } from "./director-host.js";

function installed(t) {
  const home = mkdtempSync(join(tmpdir(), "director-launcher-")), mod = join(home, "mods/director"), calls = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(mod, "bin"), { recursive: true });
  cpSync(new URL("../mods/director/cached.py", import.meta.url), join(mod, "cached.py"));
  for (const name of ["director-status", "director-watch", "director-dev", "director-ticket", "director-local"])
    writeFileSync(join(mod, "bin", name), "import json, sys\nprint(json.dumps(sys.argv))\nsys.exit(2 if 'refuse' in sys.argv else 0)\n");
  const exec = (cmd, args) => new Promise(done => {
    calls.push(args);
    execFile(cmd, args, { env: { ...process.env, XDG_CACHE_HOME: join(home, "cache") } }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
  });
  const tool = Function("exec", "appHome", "cachedPython", moduleSource("common", true) + "\nreturn tool;")(exec, () => home, cachedPython);
  return { home, mod, exec, calls, tool };
}

test("commands the window starts again and again go through the launcher, the others start directly", async t => {
  const { mod, calls, tool } = installed(t);
  for (const name of ["director-status", "director-watch", "director-dev", "director-ticket", "director-local"]) {
    const path = join(mod, "bin", name), r = await tool(name, ["a", "--b"], 5000);
    assert.deepEqual([r.code, JSON.parse(r.stdout)], [0, [path, "a", "--b"]], r.stderr);
    assert.deepEqual(calls.splice(0), [[...(name === "director-local" ? [] : [join(mod, "cached.py")]), path, "a", "--b"]]);
  }
  assert.equal((await tool("director-status", ["refuse"], 5000)).code, 2);
  assert.equal(calls.length, 1, "a command that refuses its arguments is not started twice");
});

test("a command that needs a variable goes through the launcher too", async t => {
  const { home, mod, exec, calls } = installed(t), path = join(mod, "bin/director-ticket");
  const r = await cachedPython(exec, home, "director-ticket", ["a"], {}, ["HERDR_APP_HOME=" + home]);
  assert.deepEqual([r.code, JSON.parse(r.stdout)], [0, [path, "a"]]);
  assert.deepEqual(calls, [["HERDR_APP_HOME=" + home, "python3", join(mod, "cached.py"), path, "a"]]);
});

test("a status still comes while an update has not brought the launcher yet", async t => {
  const { mod, calls, tool } = installed(t);
  rmSync(join(mod, "cached.py"));
  const r = await tool("director-status", ["a"], 5000);
  assert.deepEqual([r.code, JSON.parse(r.stdout)], [0, [join(mod, "bin/director-status"), "a"]]);
  assert.equal(calls.length, 2);
});

test("the shared test host drops the launcher and nothing else", async () => {
  const calls = [], tool = Function("exec", "appHome", moduleSource("common") + "\nreturn tool;")(async (...args) => { calls.push(args); return { code: 0 }; }, () => "/app");
  for (const name of ["director-status", "director-ticket"]) await tool(name, ["a"], 9);
  assert.deepEqual(calls, ["director-status", "director-ticket"].map(name => ["python3", [`/app/mods/director/bin/${name}`, "a"], { timeout: 9 }]));
});

// Each page as it is in the window, with the parts of the others that it needs here.
const pages = {
  "director-team": ["team", "teamCommand", (run, root) => run(root, ["list"]), ["--root", "/acme-shop", "list"]],
  "director-workflow": ["workflows", "workflowCommand", (run, root, exec) => run(root, ["list"], { run: exec }), ["--root", "/acme-shop", "list", "--json"]],
  "director-local": ["local", "toolCommand", run => run("director-local", null, ["add", "--", "a"]), ["add", "--json", "--", "a"]],
};
for (const [name, [part, command, start, words]] of Object.entries(pages))
  test(`the page of ${name} starts it through the launcher, and without it while an update has not brought it`, async t => {
    const { home, mod, exec, calls } = installed(t), path = join(mod, "bin", name);
    writeFileSync(path, "import json, os, sys\nprint(json.dumps([os.environ['HERDR_APP_HOME'], *sys.argv]))\n");
    const source = moduleSource(part, true).match(new RegExp(`^async function ${command}\\(.*?^}`, "ms"))[0];
    const run = Function("exec", "appHome", "cachedPython", "cli", `${source}\nreturn ${command};`)(exec, () => home, cachedPython, { path: null });
    const answer = async () => { const out = await start(run, "/acme-shop", exec); return typeof out === "string" ? JSON.parse(out) : out; };
    assert.deepEqual(await answer(), [home, path, ...words]);
    assert.deepEqual(calls.splice(0), [["HERDR_APP_HOME=" + home, "python3", join(mod, "cached.py"), path, ...words]]);
    rmSync(join(mod, "cached.py"));
    assert.deepEqual(await answer(), [home, path, ...words]);
    assert.equal(calls.length, 2);
  });
