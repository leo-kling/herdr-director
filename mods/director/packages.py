"""npm packages for Director's agents: exact versions, installed once in a private folder, then started without npm.

npx runs in the dev's project: it obeys that project's .npmrc and starts the project's own copy of the package. Here npm runs once, in a
folder of Director's, without install scripts. What starts afterwards is Node.js by its full path, then the package's program.

A folder holds one agent, with one complete folder per version: `<version>-<hash>/`. The caller says where Node.js is, and remembers the
`packages` of a row to have the same content again. Errors are a ValueError or an OSError whose text can be shown.
"""
from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import unquote, urlsplit

WAIT = 1800  # seconds, for one npm command or for another process that installs the same agent
# A name and one exact version. Ranges, tags, files and addresses do not match.
SPEC = re.compile(r"((?:@[a-z0-9~-][a-z0-9._~-]*/)?[a-z0-9~][a-z0-9._~-]*)@(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)", re.I)
# npm reads the user's own ~/.npmrc. Each of these would let the terminal's project change what is installed.
OUTSIDE = re.compile(r"NPM_CONFIG_.*|NODE_(?!EXTRA_CA_CERTS$).*|LD_.*|DYLD_.*", re.I)
OPTIONS = ("--ignore-scripts", "--allow-git=none", "--allow-file=none", "--allow-directory=none", "--global=false", "--dry-run=false",
           "--package-lock=true", "--install-strategy=hoisted", "--omit=dev", "--include=optional", "--include=peer", "--no-audit",
           "--no-fund", "--no-update-notifier", "--no-progress", "--json", "--loglevel=error", "--fetch-retries=1", "--fetch-retry-mintimeout=1000")
NO_ANSWER = re.compile(r"ENOTFOUND|EAI_AGAIN|E?CONN\w+|E\w*TIMEDOUT|ERR_SOCKET\w*|E(?:HOST|NET)(?:UNREACH|DOWN)|FETCH_ERROR")
NOT_TRUSTED = re.compile(r".*(?:CERT|LEAF_SIGNATURE).*")


class Changed(ValueError):
    """The registry now gives something else than what was expected. `row` says what."""

    def __init__(self, row: dict, expect: dict):
        names = ", ".join(row["packages"])
        super().__init__(f"What {names} needs has changed since the plan. Nothing was installed." if same(row, {"packages": expect.get("packages")})
                         else f"{names} came back with different content. Nothing was replaced.")
        self.row = row


# ---------------------------------------------------------------- what the caller uses


def plan(specs: list[str], node: Path, tick: Callable[[], object] = lambda: None) -> dict:
    """What install would put in place: a row without its home, with the size on disk (about). Nothing is kept."""
    with tempfile.TemporaryDirectory(prefix="director-npm-") as tmp:
        return resolve(Path(os.path.realpath(tmp)), specs, node, tick)


def install(folder: Path, specs: list[str], node: Path, expect: dict | None = None, tick: Callable[[], object] = lambda: None) -> dict:
    """The row of these versions, installed first when they are missing. The first spec is the agent, the others are programs it calls.
    expect is an earlier plan or row, or its packages alone: other content raises Changed. tick is called while waiting, and can raise to cancel."""
    with locked(folder, tick) as lock:
        found = find(folder, specs, expect)
        if found:
            os.utime(found["home"])
            return found
        for left in folder.glob(".tmp-*"):  # with the lock held, these have no owner
            shutil.rmtree(left, ignore_errors=True)
        tmp = Path(tempfile.mkdtemp(prefix=".tmp-", dir=os.path.realpath(folder)))  # npm writes a wrong lock file through a link
        try:
            row = resolve(tmp, specs, node, tick, lock)
            if not same(row, expect):
                raise Changed(row, expect)
            free = shutil.disk_usage(tmp).free
            if free < 2 * row["size"]:  # the archives are there at the same time
                raise ValueError(f"It needs {2 * row['size'] / 1e6:.0f} MB while it installs, and {free / 1e6:.0f} MB are free.")
            npm(tmp, "ci", node, tick, lock)
            for spec in specs:
                command(tmp / "files", spec, node)
            home = folder / f"{SPEC.fullmatch(specs[0])[2]}-{digest(row['packages'])}"
            if home.exists():  # find refused it: damaged
                shutil.rmtree(home)
            os.rename(tmp / "files", home)
            return read(home)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


def find(folder: Path, specs: list[str], expect: dict | None = None) -> dict | None:
    """The row of these versions when they can start now. No network, no lock, no change."""
    for row in versions(folder):
        if list(row["packages"]) == specs and same(row, {"packages": (expect or {}).get("packages")}):
            try:
                for spec in specs:
                    command(row["home"], spec, Path("node"))
                return row
            except (OSError, ValueError):
                continue
    return None


def command(home: str | Path, spec: str, node: Path) -> list[str]:
    """What starts a package of this home: Node.js, its options and the package's program, chosen as npx does."""
    name = SPEC.fullmatch(spec)[1]
    package = Path(home) / "node_modules" / name
    offers = json.loads((package / "package.json").read_text(encoding="utf-8")).get("bin")
    offers = offers if isinstance(offers, dict) else {name: offers} if isinstance(offers, str) else {}
    chosen = next(iter(offers.values())) if len(set(offers.values())) == 1 else offers.get(name.rpartition("/")[2])
    program = os.path.realpath(package / chosen) if chosen else ""
    if not program.startswith(os.path.realpath(home) + os.sep) or not os.path.isfile(program):
        raise ValueError(f"{name} has no program to start.")
    with open(program, "rb") as file:
        first = file.readline(500).decode(errors="replace")
    starter = [w for w in first[2:].split() if w != "-S" and not w.endswith("/env")] if first.startswith("#!") else ["node"]
    if not starter or os.path.basename(starter[0]) != "node" or not (first.startswith("#!") or program.endswith((".js", ".cjs", ".mjs"))):
        raise ValueError(f"The program of {name} does not run on Node.js.")
    return [str(node), *starter[1:], program]


def versions(folder: Path) -> list[dict]:
    """The row of each version installed, the last used first: {home, packages: {spec: sha512}, lock, count, size}."""
    rows = []
    for home in folder.glob("[0-9]*"):
        try:
            rows.append((home.stat().st_mtime, read(home)))
        except (OSError, ValueError, LookupError, TypeError, AttributeError):  # damaged: the next install replaces it
            continue
    return [row for _, row in sorted(rows, key=lambda r: r[0], reverse=True)]


def remove(folder: Path, home: str | Path | None = None, tick: Callable[[], object] = lambda: None) -> None:
    """Remove one version, or all of them."""
    if home and Path(home).parent != folder:
        raise ValueError(f"{home} is not a version of this agent.")
    if folder.is_dir():
        with locked(folder, tick):
            for old in [Path(home)] if home else list(folder.iterdir()):
                if old.exists():
                    gone = Path(tempfile.mkdtemp(prefix=".tmp-", dir=folder))
                    os.rename(old, gone / "files")  # at once: a removal that is killed leaves no half version
                    shutil.rmtree(gone, ignore_errors=True)


def size(home: str | Path) -> int:
    """What a version takes on the disk, in bytes."""
    return sum(os.lstat(os.path.join(at, name)).st_blocks * 512 for at, folders, files in os.walk(home) for name in (*folders, *files))


# ---------------------------------------------------------------- how it is done


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:12]


def same(row: dict, expect: dict | None) -> bool:
    return all(row[key] == expect[key] for key in ("packages", "lock") if (expect or {}).get(key))


@contextmanager
def locked(folder: Path, tick: Callable[[], object]) -> Iterator[int]:
    """One process at a time changes a folder. npm inherits the lock: if this process is killed, nobody touches npm's files until it ends."""
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        end = time.monotonic() + WAIT
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > end:
                    raise ValueError("Another install of this agent does not end.") from None
                tick()
                time.sleep(0.1)
        yield fd
    finally:
        os.close(fd)


def npm(tmp: Path, action: str, node: Path, tick: Callable[[], object], lock: int | None, *more: str) -> None:
    """Run the npm that comes with this Node.js in tmp/files, with a cache of its own. Its error becomes one sentence."""
    script = Path(node).parents[1] / "lib/node_modules/npm/bin/npm-cli.js"
    files = tmp / "files"
    with open(tmp / "answer", "w+", encoding="utf-8") as answer, open(tmp / "errors", "w+", encoding="utf-8") as errors:
        with subprocess.Popen([node, script, action, *more, "--prefix", files, "--cache", tmp / "cache", *OPTIONS], cwd=files,
                              env={**{k: v for k, v in os.environ.items() if not OUTSIDE.fullmatch(k)}, "TMPDIR": str(tmp)}, stdin=subprocess.DEVNULL,
                              stdout=answer, stderr=errors, start_new_session=True, pass_fds=() if lock is None else (lock,)) as process:
            try:
                end = time.monotonic() + WAIT
                while process.poll() is None:
                    if time.monotonic() > end:
                        raise ValueError(f"npm did not finish within {WAIT / 60:.0f} minutes.")
                    tick()
                    try:
                        process.wait(0.2)
                    except subprocess.TimeoutExpired:
                        pass
            finally:
                if process.returncode is None:
                    os.killpg(process.pid, signal.SIGKILL)
        if process.returncode:
            answer.seek(0)
            errors.seek(0)
            raise ValueError(reason(answer.read(), errors.read(4000)) or f"npm stopped (exit code {process.returncode}).")


def reason(answer: str, errors: str) -> str:
    """Why npm failed, in one sentence."""
    try:
        error = json.loads(answer)["error"]
        code, summary = str(error.get("code")), str(error.get("summary"))
    except (ValueError, LookupError, TypeError, AttributeError):
        code, summary = "", next((line for line in errors.splitlines() if "rror" in line), "")
    address = re.search(r"https?://[^\s,)]+", summary)
    parts = urlsplit(address[0]) if address else None
    host = (parts and parts.hostname) or "The npm registry"
    summary = " ".join("".join(c if c.isprintable() else " " for c in re.sub(r"//[^/\s@]+@", "//", summary)).split())[:300].rstrip(".")
    if NO_ANSWER.fullmatch(code):
        return f"{host} did not answer. Check the connection. A company network can also block it."
    if NOT_TRUSTED.fullmatch(code):
        return f"{host} shows a certificate that Node.js does not trust. On a company network, set cafile in your ~/.npmrc."
    if code in ("E401", "E403", "E407", "ENEEDAUTH"):
        return f"{host} refused access. Check the registry, the proxy and the sign-in in your ~/.npmrc."
    if code == "E404" and parts:
        return f"{host} does not have {unquote(parts.path).strip('/')}."
    if re.fullmatch(r"E5\d\d", code):
        return f"{host} has a problem of its own ({code[1:]}). Try again later."
    if code == "EINTEGRITY":
        return "A download is not the one its registry describes. It was deleted."
    if code == "ENOSPC":
        return "The disk is full."
    if code.startswith("EALLOW"):
        return "It needs a package from outside a registry, which Director does not install."
    return f"npm could not install it: {summary}." if summary else ""


def resolve(tmp: Path, specs: list[str], node: Path, tick: Callable[[], object], lock: int | None = None) -> dict:
    """Choose every dependency and write the lock file. No package is downloaded."""
    found = [SPEC.fullmatch(spec) for spec in specs]
    if not specs or not all(found) or len({f[1] for f in found}) != len(specs):
        raise ValueError("It does not name exact package versions.")
    files = tmp / "files"
    files.mkdir(mode=0o700)
    (files / "package.json").write_text(json.dumps({"name": "agent", "private": True, "dependencies": {f[1]: f[2] for f in found}}, indent=2) + "\n")
    npm(tmp, "install", node, tick, lock, "--package-lock-only")
    try:
        return {**read(files), "home": None, "size": announced(tmp)}
    except (LookupError, TypeError) as exc:
        raise ValueError("npm wrote a lock file that Director cannot read.") from exc


def read(home: Path) -> dict:
    """The row of a folder, from its lock file. Raises ValueError when a package in it cannot be checked."""
    raw = (home / "package-lock.json").read_text(encoding="utf-8")
    listed = {path: entry for path, entry in json.loads(raw)["packages"].items() if path}
    wanted = json.loads((home / "package.json").read_text(encoding="utf-8"))["dependencies"]
    packages = {f"{name}@{version}": listed[f"node_modules/{name}"] for name, version in wanted.items()}
    registries = {urlsplit(entry["resolved"]).netloc for entry in packages.values()}
    for path, entry in listed.items():
        source = urlsplit(entry.get("resolved") or "")
        if not entry.get("inBundle") and (not entry.get("integrity") or source.scheme != "https" and source.netloc not in registries):
            raise ValueError(f"{path.rpartition('node_modules/')[2]} has no checksum or no HTTPS address, so Director does not install it.")
    sums = {spec: next((s for s in entry["integrity"].split() if s.startswith("sha512-")), "") for spec, entry in packages.items()}
    if not all(sums.values()):
        raise ValueError("Its registry gives no sha512 for it, so Director could not see a change.")
    return {"home": str(home), "packages": sums, "lock": digest(raw), "count": len(listed), "size": None}


def announced(tmp: Path) -> int:
    """The unpacked size that the registry announces for the packages this computer needs. npm keeps the answers in its cache."""
    machine = {"aarch64": "arm64", "x86_64": "x64", "amd64": "x64"}.get(platform.machine().lower(), platform.machine().lower())
    here = {"os": sys.platform, "cpu": machine, "libc": "glibc" if platform.libc_ver()[0] == "glibc" else "musl"}

    def fits(entry: dict) -> bool:
        rules = [(value, entry.get(key) or []) for key, value in here.items() if key != "libc" or sys.platform == "linux"]
        return all(not rule or value in rule or f"!{value}" not in rule and any(r[0] == "!" for r in rule) for value, rule in rules)

    needed: dict[str, list[str]] = {}
    for path, entry in json.loads((tmp / "files/package-lock.json").read_text(encoding="utf-8"))["packages"].items():
        if path and fits(entry):
            needed.setdefault(entry.get("name") or path.rpartition("node_modules/")[2], []).append(entry.get("version"))
    total = 0
    for index in (tmp / "cache/_cacache/index-v5").rglob("*"):
        try:
            note = json.loads(index.read_text(encoding="utf-8").splitlines()[-1].partition("\t")[2])
            name = unquote(note["key"]).partition("://")[2]
            name = next(n for n in ("/".join(name.split("/")[-2:]), name.rpartition("/")[2]) if n in needed)
            kind, _, checksum = note["integrity"].partition("-")
            checksum = base64.b64decode(checksum).hex()
            known = json.loads((tmp / "cache/_cacache/content-v2" / kind / checksum[:2] / checksum[2:4] / checksum[4:]).read_bytes())["versions"]
            total += sum(known[v]["dist"].get("unpackedSize") or 0 for v in needed[name])
        except (OSError, ValueError, LookupError, TypeError, StopIteration):  # not a package's page
            continue
    return total
