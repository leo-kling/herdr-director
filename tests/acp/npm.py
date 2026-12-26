"""A stand-in for Node.js and its npm. A package is a file `<name>@<version>.json` (with / as _): {"program": "Python code", "bin": {...}}, or {"error": [code, text]}.
While a file named `wait` is there, npm does not finish."""
import runpy
import sys
from functools import lru_cache
from pathlib import Path

NODE = """#!{python}
import base64, hashlib, json, os, sys
from pathlib import Path
store, args = Path({store!r}), sys.argv[1:]
if args == ["--version"]:
    sys.exit(print("{version}"))
if not args[0].endswith("npm-cli.js"):
    os.execv({python!r}, [{python!r}, *args])
def fail(code, summary):
    sys.exit(print(json.dumps({{"error": {{"code": code, "summary": summary}}}})) or 1)
with open(store / "npm.log", "a") as log:
    log.write(json.dumps({{"argv": args[1:], "cwd": os.getcwd()}}) + "\\n")
files = Path(args[args.index("--prefix") + 1])
lock = {{"packages": {{"": {{}}}}}}
for name, version in json.loads((files / "package.json").read_text())["dependencies"].items():
    source = store / (f"{{name}}@{{version}}".replace("/", "_") + ".json")
    if not source.exists():
        fail("E404", f"Not Found - GET https://registry.example.com/{{name}} - Not found")
    body = source.read_bytes()
    package = json.loads(body)
    if "error" in package:
        fail(*package["error"])
    lock["packages"][f"node_modules/{{name}}"] = {{"version": version, "resolved": f"https://registry.example.com/{{name}}-{{version}}.tgz",
                                                 "integrity": "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode()}}
    if args[1] == "ci":
        while (store / "wait").exists():
            __import__("time").sleep(0.05)
        home = files / "node_modules" / name
        home.mkdir(parents=True)
        (home / "package.json").write_text(json.dumps({{"name": name, "version": version, "bin": package.get("bin", "cli.js")}}))
        (home / "cli.js").write_text("#!/usr/bin/env node\\n" + package.get("program", ""))
if args[1] == "install":
    (files / "package-lock.json").write_text(json.dumps(lock))
"""


def node(store, version="v24.24.0"):
    """The text of the program: it runs a package as Python, and plays npm when it is asked to start it."""
    return NODE.format(python=sys.executable, store=str(store), version=version)


@lru_cache(maxsize=1)
def wanted():
    """The Node.js that Director names for this computer."""
    return runpy.run_path(str(Path(__file__).resolve().parents[2] / "mods/director/runtimes.py"))["spec"]("node")


def put(data, store):
    """The same, in the place where Director installs Node.js: it has nothing more to fetch."""
    version = wanted()["version"]
    home = data / f"runtimes/node/{version}-{wanted()['sha256'][:12]}"
    (home / "bin").mkdir(parents=True)
    (home / "lib/node_modules/npm/bin").mkdir(parents=True)
    (home / "lib/node_modules/npm/bin/npm-cli.js").touch()
    (home / "bin/node").write_text(node(store, "v" + version))
    (home / "bin/node").chmod(0o755)
    return (home / "bin/node").resolve()
