#!/usr/bin/env bash
# Install Director: the Herdr mod (with its tools and the lead playbooks), the Claude Code skills, a New tab entry
# (programs.json) and the editor keys (keys.json). What it installs is listed in data/director/install.json (the
# manifest): a reinstall replaces only what it installed, refuses paths it does not own, and backs up local changes.
usage() {
  cat <<'EOF'
Usage: ./install.sh [--link] [--no-bin] [--hooks | --no-hooks] [--backup]
       ./install.sh --upgrade [--session NAME]
       ./install.sh --migrate --session NAME
       ./install.sh --check | --rollback | --uninstall | --help

  (no option)   copy the mod, director-* tools, the Claude skills and playbooks
  --link        symlink for development and install the clone's hooks that check the guides
  --no-bin      skip the copies of the tools in ~/.local/bin (Director calls them from the mod folder;
                they are only a convenience for your own shell)
  --hooks       opt in to auto-update: Git pull/merge/checkout/rebase in this checkout reinstall Director
  --no-hooks    turn auto-update off for this checkout (and restore the Git hooks it wrapped)
  --backup      move existing paths Director did not install to data/director/backup/ instead of refusing
  --check       check the mod with herdr-app and verify the Director commands and skills
  --upgrade     check the previous installation, show the plan and ask before migrating
  --rollback    restore the previous verified copy or undo the namespace migration
  --uninstall   remove installed files and hooks, keeping data. Add --dry-run to preview or --everything to choose all verified data

DIRECTOR_BIN selects the shell bin directory. Foreign director-* commands and
skills are skipped even with --backup.
EOF
}
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
herdr="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
bin="${DIRECTOR_BIN-}"
bin="${bin:-$HOME/.local/bin}"
skills="${CLAUDE_SKILLS:-$HOME/.claude/skills}"
if [[ ${1:-} = --uninstall ]]; then
  if [[ -n ${PYTEST_CURRENT_TEST:-}${DIRECTOR_TEST_APPLICATIONS:-}${DIRECTOR_UNINSTALL_TEST:-} ]]; then
    python3 -IB - "$herdr" <<'PYTEST'
import os, pwd, sys
from pathlib import Path
real = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
if Path.home().resolve() == real or Path(sys.argv[1]).resolve().is_relative_to(real):
    sys.exit("Tests must use a private temporary HOME and Herdr folder.")
PYTEST
  fi
  if (( $# > 1 )); then
    shift
    exec python3 -IB "$here/mods/director/bin/herdr-director" uninstall "$@"
  fi
fi
action=install mode=copy hooks=keep tools=yes backup=no
for arg in "$@"; do
  case "$arg" in
    --upgrade|--migrate)
      [[ $arg = "$1" ]] || { usage >&2; exit 1; }
      action="${arg#--}"
      shift
      break ;;  # The migration helper parses the remaining arguments.
    --link|copy) mode="$arg" ;;
    --check) action=check ;;
    --rollback) action=rollback ;;
    --uninstall) action=uninstall ;;
    --hooks) hooks=yes ;;
    --no-hooks) hooks=no ;;
    --no-bin) tools=no ;;
    --backup) backup=yes ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
# Absolute destinations: they are recorded in the manifest and the hook state.
for var in herdr bin skills; do [[ ${!var} = /* ]] || printf -v "$var" '%s/%s' "$PWD" "${!var}"; done

# A package (brew, mise, dnf) is not a clone. PACKAGED holds the command that updates it: CONTRACT.md, "Director from a package".
package=
if [[ ! -e $here/.git && -f $here/PACKAGED ]]; then
  IFS= read -r package < "$here/PACKAGED" || true
  if [[ $mode = --link || $hooks = yes ]]; then
    echo "Nothing was changed: --link and --hooks need a clone, and $here is a package." >&2
    exit 1
  fi
  [[ -n $package && ${#package} -le 200 && $package != *[[:cntrl:]]* ]] || { echo "Nothing was changed: $here/PACKAGED must hold one command." >&2; exit 1; }
  package="$package && herdr-director setup"
fi

# Everything needed is checked before anything is changed.
missing=()
need() { command -v "$1" >/dev/null 2>&1 || missing+=("$1: $2"); }
if [[ $action = install || $action = check ]]; then need herdr-app "install Herdr first"; fi
if [[ $action = install || $action = uninstall || $action = rollback ]]; then
  need python3 "Python 3.9 or newer"
  if command -v python3 >/dev/null 2>&1 && ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; then
    missing+=("python3: $(python3 -V 2>&1 || true) is too old, Director needs Python 3.9 or newer")
  fi
fi
if [[ $action = install || $action = upgrade || $action = migrate ]]; then
  git_required="Director needs Git 2.31 or later"
  need git "$git_required for Git worktrees"
  if command -v git >/dev/null 2>&1; then
    # Compare only major and minor, ignoring patch numbers and vendor suffixes.
    git_pattern='^([0-9]+)\.([0-9]+)(\.|[[:space:]]|$)'
    if git_version=$(git --version 2>/dev/null) && [[ ${git_version#git version } =~ $git_pattern ]]; then
      git_major=10#${BASH_REMATCH[1]}
      git_minor=10#${BASH_REMATCH[2]}
      if (( git_major < 2 || (git_major == 2 && git_minor < 31) )); then
        missing+=("git: $git_version is too old, $git_required")
      fi
    else
      missing+=("git: cannot determine the version, $git_required")
    fi
  fi
fi
if [ "$action" = install ]; then need hc "Herdr's terminal CLI, installed with Herdr"; fi
if [ "${#missing[@]}" -gt 0 ]; then
  echo "Nothing was changed. Missing:" >&2
  printf '  %s\n' "${missing[@]}" >&2
  exit 1
fi

if [ "$action" = upgrade ]; then
  cd "$here"
  exec python3 -I migration/guide.py --fetch "$@"
elif [ "$action" = migrate ]; then
  exec python3 -B "$here/migration/upgrade.py" --activate "$@"
fi

if [ "$action" != check ]; then
  # Acquire both locks once and keep them through publication and the hook writes.
  # A previous updater may be holding only the movable lock. Never invert lock order.
  helper="$here/migration/upgrade.py"
  if [[ -z ${_DIRECTOR_GATE_FD:-} || -z ${_DIRECTOR_LOCK_FD:-} ]]; then
    exec python3 -B "$helper" --installer "$action" "$herdr" "$@"
  fi
  python3 -B "$helper" --guard "$action" "$herdr"
fi

if [[ $action = install || $action = check ]]; then
  herdr-app check "$here/mods/director"
  for cmd in director-{a2a,accounts,acp,agents,chat,connect,dev,forge,github,issue,local,open,restart-lead,sign,status,statusline,team,ticket,update,watch,workflow} herdr-director; do
    tool="$here/mods/director/bin/$cmd"
    [[ -f $tool && -r $tool && ! -L $tool ]] || { echo "Missing, linked or unreadable tool: $tool" >&2; exit 1; }
  done
  for doc in skill/{director,director-issues}/SKILL.md mods/director/lead/{LEAD,A2A,AWAY,BOTS,BRANCHES,CI,DEVS,INVESTIGATIONS,ISSUES,REQUESTS,TEAM,WORKFLOWS}.md; do
    path="$here/$doc"
    [[ -f $path && -r $path && ! -L $path ]] || { echo "Missing, linked or unreadable file: $path" >&2; exit 1; }
  done
  [ "$action" = check ] && exit 0
  for tool in "$here"/mods/director/bin/*director*; do [[ -x $tool ]] || chmod +x "$tool"; done
fi

# Older updaters pass only --link / --no-bin. Keep explicit overrides for manual moves.
if [[ $action = install && -f $herdr/data/director/install.json ]]; then
  {
    IFS= read -r -d '' saved_bin && IFS= read -r -d '' saved_skills || exit 1
  } < <(python3 -IB - "$herdr/data/director/install.json" <<'PY'
import json, os, sys
from pathlib import Path
try:
    info = json.loads(Path(sys.argv[1]).read_bytes())
    for key in ("bin", "skills"):
        paths = set()
        for entry in info.get("files", []):
            label = entry.get("label", "")
            if label.startswith(key + "/"):
                path = Path(entry["path"])
                if not path.is_absolute() or path.name != Path(label).name:
                    raise ValueError()
                paths.add(str(path.parent if key == "bin" else path.parent.parent))
        saved = info.get("destinations", {}).get(key)
        if saved:
            paths.add(saved)
        if len(paths) > 1 or any(not os.path.isabs(p) or "\0" in p for p in paths):
            raise ValueError()
        sys.stdout.buffer.write(os.fsencode(next(iter(paths), "")) + b"\0")
except (AttributeError, KeyError, TypeError, ValueError, OSError):
    sys.exit(f"{sys.argv[1]}: invalid manifest or conflicting destinations")
PY
  )
  if [[ ! ${DIRECTOR_BIN+x} && -n $saved_bin ]]; then bin="$saved_bin"; fi
  if [[ ! ${CLAUDE_SKILLS+x} && -n $saved_skills ]]; then skills="$saved_skills"; fi
fi

# Files and JSON entries, planned in full (ownership, collisions, JSON validity) before the first change.
# -I: the folder the user is in may hold a json.py or shutil.py of its own.
# -B: a package's folder gets no __pycache__.
python3 -IB - "$action" "$here" "$herdr" "$bin" "$skills" "$mode" "$tools" "$backup" "$package" <<'PY'
import ctypes, errno, fcntl, hashlib, json, os, re, runpy, shutil, signal, subprocess, sys, tempfile, time
from pathlib import Path

action, here, herdr, bindir, skills, mode, tools, backup, package = sys.argv[1:10]
here, herdr, bindir, skills = Path(here), Path(herdr), Path(bindir), Path(skills)
data = herdr / "data/director"
manifest = data / "install.json"
link = mode == "--link"
MENU_RUN = [str(herdr / "mods/director/bin/director-open"), "--menu"]
# Herdr terminals do not inherit the window's HERDR_APP_HOME.
home_args = [] if herdr == Path.home() / ".config/herdr-app" else ["--home", str(herdr)]
PROGRAM = {"name": "Director", "icon": "mods/director/brand/Director-icon.svg", "tint": False,
           "run": MENU_RUN + home_args}
# Historical strings only, to recognize launcher entries written before the manifest.
OLD_PROGRAM = {**PROGRAM, "name": "Director", "icon": "mods/director/director.svg", "run": ["director-open"]}
KEYS = {"ctrl-s": "director.save", "ctrl-f": "director.find", "ctrl-g": "director.goto",
        "f3": "director.find-next", "shift-f3": "director.find-prev"}


def fail(msg):
    sys.exit(msg)


def ignored(name):  # generated files that never decide ownership and are not copied
    return name == "__pycache__" or name.endswith((".pyc", ".d.ts"))


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest() + ("+x" if p.stat().st_mode & 0o111 else "")


def unreadable(error):
    raise error


def fingerprint(p):
    """What is at p, enough to tell whether it changed since Director put it there."""
    if p.is_symlink():
        return {"kind": "link", "target": os.readlink(p)}
    if p.is_dir():
        files = {}
        for root, dirs, names in os.walk(p, onerror=unreadable):
            r = Path(root)
            for name in sorted(dirs + names):
                f = r / name
                if ignored(name) or (name in dirs and not f.is_symlink()):
                    continue
                files[str(f.relative_to(p))] = "link:" + os.readlink(f) if f.is_symlink() else digest(f)
            dirs[:] = [d for d in dirs if not ignored(d) and not (r / d).is_symlink()]
        return {"kind": "dir", "files": files}
    if p.is_file():
        return {"kind": "file", "digest": digest(p)}
    return {"kind": "other"} if os.path.lexists(p) else None


def remove(p):
    if p.is_symlink() or not p.is_dir():
        p.unlink()
    else:
        shutil.rmtree(p)


def places_aside(entries):
    """{path: where an uninstall moves it}. Written down first, so that a later run knows what Director installed there."""
    (data / "removed").mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=data / "removed", prefix=time.strftime("%Y%m%d-%H%M%S-")))
    places = {}
    for i, entry in enumerate(entries):
        path, near = Path(entry["path"]), folder
        if path.parent.stat().st_dev != data.stat().st_dev:  # a rename stays on its disk. Never in the folder of a skill: it has to go
            near = path.parents[1 if entry["label"].startswith("skills/") else 0] / f".director-{folder.name}"
        places[path] = near / str(i) / path.name
    write_atomic(folder / "files.json", json.dumps({str(places[Path(e["path"])]): e["fp"] for e in entries}))
    return places


def remove_unchanged(path, expected, aside):
    """Move away what Director installed, and look again once nobody can reach it by its name. False: it changed and stays."""
    if fingerprint(path) != expected:
        return False
    aside.parent.mkdir(parents=True)
    ours = False
    try:
        os.rename(path, aside)
        ours = fingerprint(aside) == expected
        return ours
    finally:
        if not ours and os.path.lexists(aside):
            try:  # each of these fails when something new took the name
                if aside.is_symlink():
                    path.symlink_to(os.readlink(aside))
                    aside.unlink()
                elif aside.is_dir():
                    os.rename(aside, path)
                else:
                    os.link(aside, path)
                    aside.unlink()
            except OSError:
                print(f"  {path} changed during the uninstall: what was there is kept in {aside}", file=sys.stderr)


def empty_removed():
    """Delete what uninstalls moved away, once it is a day old: a program that had a file open can still save there."""
    waiting = set()
    for listed in sorted(data.glob("removed/*/files.json")):
        try:
            if listed.is_symlink() or listed.parent.is_symlink() or listed.parent.parent.is_symlink():
                continue
            files, old_enough = json.loads(listed.read_bytes()), time.time() - listed.stat().st_mtime > 86400
            for aside, expected in ((Path(name), fp) for name, fp in files.items()):
                # A moved file is always in a numbered folder, here or beside its original disk's destination.
                place = aside.parent.parent
                if (not aside.is_absolute() or ".." in aside.parts or not aside.parent.name.isdigit()
                        or (place != listed.parent and place.name != ".director-" + listed.parent.name)
                        or aside.parent.is_symlink() or place.is_symlink()):
                    raise ValueError("Unexpected removal record")
                if (old_enough or expected["kind"] == "link" or
                        (action == "uninstall" and os.environ.get("_DIRECTOR_CLEAR_REMOVED") == "yes" and
                         aside.parent.parent == listed.parent)) and fingerprint(aside) == expected:
                    remove(aside)
                for folder in (aside.parent, aside.parent.parent):
                    if folder.is_dir() and not any(folder.iterdir()):
                        folder.rmdir()
                if os.path.lexists(aside):
                    waiting.add(aside.parent.parent)
                    if old_enough:
                        print(f"  {aside} was edited after an uninstall, so it stays. Delete it when you no longer need it.", file=sys.stderr)
            if not any(os.path.lexists(name) for name in files):
                listed.unlink()
                listed.parent.rmdir()
                listed.parent.parent.rmdir()
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            continue
    if waiting and action == "uninstall":
        print("What was removed is kept for a day, in case a program still had a file open: " + ", ".join(map(str, sorted(waiting)))
              + "\nAfter that, the next install or uninstall deletes what nobody edited. You can also delete it yourself.", file=sys.stderr)


def check_unchanged(path, expected):
    try:
        now = path.read_bytes()
    except FileNotFoundError:
        now = b""
    if now != expected:
        raise RuntimeError(f"{path} changed while installing; rerun ./install.sh")


def write_atomic(path, text, expected=None):
    """Replace a file through a private temp file + rename, keeping its mode and a symlink pointing at it."""
    real = Path(os.path.realpath(path))
    if expected is not None:
        check_unchanged(real, expected)
    try:
        perm = real.stat().st_mode & 0o7777
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        perm = 0o666 & ~umask
    real.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=real.parent, prefix=f".{real.name}.")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(text if isinstance(text, bytes) else text.encode())
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, perm)
        os.replace(tmp, real)
    except BaseException:
        if os.path.lexists(tmp):
            os.unlink(tmp)
        raise


def load_json(p):
    """(raw bytes or None, object). Invalid JSON or a non-object stops the install before any change."""
    if p.is_symlink() and not p.exists():
        fail(f"{p} is a broken symlink: fix it, then rerun (nothing was changed).")
    try:
        raw = p.read_bytes()
    except FileNotFoundError:
        return None, {}
    except OSError as e:
        fail(f"{p}: {e.strerror} (nothing was changed).")
    try:
        doc = json.loads(raw)
    except ValueError:
        fail(f"{p} is not valid JSON: fix it, then rerun (nothing was changed).")
    if not isinstance(doc, dict):
        fail(f"{p}: expected a JSON object (nothing was changed).")
    return raw, doc


def verify(path, expected):
    if fingerprint(path) != expected:
        raise RuntimeError(f"{path} changed or failed verification")


def copy_payload(src, dest, *, clean=False):
    if src.is_dir() and not src.is_symlink():
        ignore = (lambda d, names: [n for n in names if ignored(n)]) if clean else None
        shutil.copytree(src, dest, symlinks=True, ignore=ignore)
    else:
        shutil.copy2(src, dest, follow_symlinks=False)
    for path in [dest, *(dest.rglob("*") if dest.is_dir() and not dest.is_symlink() else ())]:
        if not path.is_symlink() and not path.stat().st_mode & 0o200:  # a package's files may be read-only
            path.chmod(path.stat().st_mode | 0o200)


def exchange(a, b):
    """False only for a missing API or unsupported filesystem. Never mask I/O failures."""
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        swap, cwd = getattr(libc, "renameatx_np", None), -2
    elif sys.platform.startswith("linux"):
        swap, cwd = getattr(libc, "renameat2", None), -100
    else:
        return False
    if not swap:
        return False
    # Darwin RENAME_SWAP and Linux RENAME_EXCHANGE both have value 2.
    if swap(cwd, os.fsencode(a), cwd, os.fsencode(b), 2) == 0:
        return True
    code = ctypes.get_errno()
    if code in (errno.ENOSYS, errno.EINVAL, errno.ENOTSUP, errno.EOPNOTSUPP):
        return False
    raise OSError(code, os.strerror(code), str(a))


def swap_directory(dest, new):
    if exchange(dest, new):
        return
    idle = runpy.run_path(str(here / "mods/director/bin/director-update"))["require_idle"]
    idle(data, no_sessions=True)
    displaced = new.with_name(new.name + ".displaced")
    os.rename(dest, displaced)
    try:
        os.rename(new, dest)
    except BaseException:
        os.rename(displaced, dest)
        raise
    os.rename(displaced, new)


def undo(folder, i, change):
    """Put back what one step replaced. False if the path is neither as it was nor as that step left it."""
    dest, before, after = Path(change["path"]), change["before"], change["after"]
    now = fingerprint(dest)
    if now == before:
        return True
    if now not in (after, None) or not dest.parent.is_dir() or str(dest.parent.resolve()) != change["parent"]:
        return False
    # Without an atomic exchange, a stop between the two renames leaves the old copy under the second name.
    kept = next((p for p in (folder / str(i), folder / f"{i}.displaced") if before and fingerprint(p) == before), None)
    if not before:
        remove(dest)
    elif kept and "dir" in (before["kind"], (now or {}).get("kind")):
        if now:
            swap_directory(dest, kept)
        else:
            os.rename(kept, dest)
    elif kept or before["kind"] == "link":
        stage = stage_path(folder, i, dest.parent)
        stage.mkdir(mode=0o700, exist_ok=True)
        old_copy = stage / "previous"
        if os.path.lexists(old_copy):
            remove(old_copy)
        if kept:
            copy_payload(kept, old_copy)
        else:
            os.symlink(before["target"], old_copy)
        os.replace(old_copy, dest)
        shutil.rmtree(stage)
    else:
        return False
    verify(dest, before)
    return True


def stage_path(folder, i, parent):
    return parent / f".stage-{folder.name[len('.publish-'):]}-{i}"


def read_attempt(folder):
    """The record a publication writes before it touches anything, or None."""
    try:
        attempt = json.loads((folder / "previous.json").read_bytes())
        for change in attempt["changes"] + attempt.setdefault("links", []):
            change["path"], change["parent"], change["before"], change["after"], change["entry"]
        return attempt
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return None


def discard(folder):
    """Delete a finished attempt and its staging, only if everything there is a copy Director made."""
    attempt = None if folder.is_symlink() else read_attempt(folder)
    if not attempt:
        return
    changes = attempt["changes"]
    try:
        for parent in {folder} | {Path(change["path"]).parent for change in changes}:
            for stage in parent.glob(".stage-*"):
                if stage.is_symlink() or not stage.is_dir():
                    continue
                # Earlier installers used random names: there, only a known payload (or nothing) proves the folder.
                if stage.name.startswith(stage_path(folder, "", parent).name) or (
                        re.fullmatch(r"\.stage-[a-z0-9_]{8}", stage.name) and all(
                            p.name == "payload" and fingerprint(p) in [change["after"] for change in changes]
                            for p in stage.iterdir())):
                    shutil.rmtree(stage)
        copies = [p for p in folder.iterdir() if p.name != "previous.json"]
        for p in copies:
            change = changes[int(p.name.replace(".displaced", ""))]
            if fingerprint(p) not in (change["before"], change["after"]):
                return
        for p in copies:
            remove(p)
        (folder / "previous.json").unlink()
        folder.rmdir()
    except (OSError, ValueError, IndexError):
        pass


def finish_interrupted():
    """Undo a publication that stopped before its manifest was written, so the paths match the manifest again."""
    attempts = []
    for folder in data.glob(".publish-*"):
        if folder.is_symlink() or folder.name == (old or {}).get("rollback"):
            continue
        attempt = read_attempt(folder)
        if attempt:
            attempts.append(((folder / "previous.json").stat().st_mtime, folder, attempt))
        elif folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()
    restored = 0
    options = (old or {}).get("options")
    no_tools = isinstance(options, dict) and options.get("bin") is False
    for _, folder, attempt in sorted(attempts, key=lambda item: item[0], reverse=True):
        # Has an install without the commands succeeded since? Then those in the shell folder are the user's.
        started = attempt.get("release") or {}
        skip_tools = no_tools and any(started.get(key) != old.get(key) for key in ("installed_at", "options"))
        steps = list(enumerate(attempt["changes"])) + [(f"link{i}", link) for i, link in enumerate(attempt["links"])]
        for i, change in reversed(steps):
            path, before = change["path"], change["before"]
            if skip_tools and change.get("label", "").startswith("bin/"):
                continue
            rec = owned.get(path, {}).get("fp")
            try:
                now = fingerprint(Path(path))
            except OSError:
                continue  # an unreadable path is not something Director left there
            # Leave what the manifest already describes, and what was removed since.
            if now == before or now == rec or (now is None and rec != before):
                continue
            if undo(folder, i, change):
                restored += 1
                if change["entry"] and change["entry"].get("fp") == before:
                    owned.setdefault(path, change["entry"])  # an earlier installer may have dropped it
        discard(folder)
        for change in attempt["changes"]:
            if change["label"].startswith("skills/") and not change["before"]:
                try:
                    Path(change["path"]).parent.rmdir()  # made by that attempt, and only if empty
                except OSError:
                    pass
    if restored:
        print(f"  An earlier install was interrupted: {restored} replaced paths restored first")


# Serialize manifest edits with account links added by a running lead or dev.
if data.is_dir():
    data_fd = os.open(data, os.O_RDONLY | os.O_DIRECTORY)
    fcntl.flock(data_fd, fcntl.LOCK_EX)

# The previous install: its manifest says which paths and JSON entries are Director's.
try:
    old = json.loads(manifest.read_text())
except FileNotFoundError:
    old = None
except (OSError, ValueError):
    fail(f"{manifest} is not readable JSON: fix or remove it, then rerun (nothing was changed).")
if old is not None and not isinstance(old, dict):
    fail(f"{manifest}: expected a JSON object (nothing was changed).")
legacy = old is not None and "files" not in old  # installed before the manifest: its paths are Director's
owned = {}
for e in (old or {}).get("files", []):
    if not (isinstance(e, dict) and isinstance(e.get("path"), str) and os.path.isabs(e["path"])):
        fail(f"{manifest}: unexpected entry {e!r} (nothing was changed).")
    owned[e["path"]] = e
recorded = (old or {}).get("json", {}) if not legacy else {}
if not isinstance(recorded, dict):
    recorded = {}
created = (old or {}).get("created", {}) if not legacy else {}
if not isinstance(created, dict):
    created = {}

try:
    finish_interrupted()
except (OSError, RuntimeError, ValueError, KeyboardInterrupt) as e:
    fail(f"An earlier install was interrupted and could not be undone: {str(e) or 'interrupted'}. Rerun ./install.sh.")

if action == "uninstall" and old is None:
    print(f"  Nothing to uninstall: no {manifest}.")
    empty_removed()
    sys.exit(0)
if action == "uninstall" and legacy:
    fail(f"This install predates the install manifest: run ./install.sh once (it records what it installs), "
         f"then ./install.sh --uninstall.")

targets = []  # (label, destination, source)
account_links = set()
skipped_skills = set()
# A user may have replaced the entire skill directory with a link. Never prune through it.
for path, entry in list(owned.items()):
    if entry.get("label", "").startswith("skills/") and Path(path).parent.is_symlink():
        del owned[path]
if action == "install":
    mod = here / "mods/director"
    targets.append(("mods/director", herdr / "mods/director", mod))
    targets.append(("data/director/migration", data / "migration", here / "migration"))
    if tools == "yes":
        # herdr-director comes with a package, on the PATH: a copy here would hide its next version.
        for tool in sorted((mod / "bin").glob("director-*")) + ([] if package else [mod / "bin/herdr-director"]):
            targets.append((f"bin/{tool.name}", bindir / tool.name, tool))
    targets.append(("data/director/lead", data / "lead", mod / "lead"))

    # Treat each skill as a unit. Never add a playbook to a stranger's directory or follow its link.
    dev = runpy.run_path(str(mod / "bin/director-dev"))
    playbooks = dev["CLAUDE_PLAYBOOKS"]
    for name, book in playbooks.items():
        dest = skills / name
        paths = [dest / "SKILL.md", dest / book]
        if dest.is_symlink() or (dest.exists() and (
                not dest.is_dir() or not any(str(path) in owned for path in paths) or any(
                    os.path.lexists(path) and owned.get(str(path), {}).get("fp") != fingerprint(path)
                    for path in paths))):
            skipped_skills.add(name)
            print(f"  {dest} already exists or was edited: skill skipped", file=sys.stderr)
        else:
            targets += [(f"skills/{name}/SKILL.md", paths[0], here / "skill" / name / "SKILL.md"),
                        (f"skills/{name}/{book}", paths[1], mod / "lead" / book)]

    # Reuse account discovery without reading credentials or account labels.
    catalog = runpy.run_path(str(mod / "bin/director-accounts"))
    link_skill = dev["link_claude_skill"]
    cfg = catalog["_read_json"](data / "config.json")
    accounts = catalog["account_dirs"]("claude", str(Path.home()), cfg, absolute_only=True)
    # Keep launch-time links for accounts outside the catalog on subsequent installs.
    account_labels = {f"account/{name}" for name in playbooks}
    for entry in owned.values():
        if entry.get("label") in account_labels:
            accounts.add(str(Path(entry["path"]).parent.parent))
    for folder in accounts:
        try:
            account = Path(folder)
            if not account.is_absolute() or not account.is_dir():
                continue
            parent = (account / "skills").resolve()
            if parent != skills.resolve():
                account_links.update(parent / name for name in playbooks if name not in skipped_skills)
        except (OSError, ValueError, RuntimeError):
            continue

# Never write into the checkout itself, nor replace a folder that contains it.
root = Path(os.path.realpath(here))
for path in [d for _, d, _ in targets] + list(account_links) + [Path(p) for p in owned]:
    real = Path(os.path.realpath(path.parent)) / path.name
    if real == root or root in real.parents or real in root.parents:
        fail(f"{path} overlaps this checkout ({here}): point HERDR_APP_HOME, DIRECTOR_BIN and CLAUDE_SKILLS "
             f"elsewhere (nothing was changed).")


def wanted(src):
    if link:
        return {"kind": "link", "target": str(src)}
    return fingerprint(src)


def gallery_copy(p):
    """Director's own folder, copied by hand or by an agent, as from Herdr's gallery: nothing says who put it there, so it is kept."""
    try:
        return old is None and not p.is_symlink() and json.loads((p / "mod.json").read_bytes())["id"] == "director"
    except (OSError, ValueError, KeyError, TypeError):
        return False


plan, conflicts, observed = [], [], {}
for label, dest, src in targets:
    rec = owned.get(str(dest))
    if label.startswith("bin/") and os.path.lexists(dest) and (
            not rec or rec.get("label") != label or rec.get("fp") != fingerprint(dest)):
        print(f"  {dest} already exists or was edited: command skipped", file=sys.stderr)
        owned.pop(str(dest), None)
        continue
    cur, want = fingerprint(dest), wanted(src)
    observed[dest] = cur
    copied = label == "mods/director" and gallery_copy(dest)
    if label == "mods/director" and cur and cur["kind"] == "dir" and not copied:
        # The mod is installed as one directory. A foreign command here would shadow the lead's PATH.
        previous = (rec or {}).get("fp", {}).get("files", {})
        for name, value in cur["files"].items():
            if name.startswith(("bin/director-", "bin/herdr-director")) and previous.get(name) != value:
                if (src / name).is_file() and value == digest(src / name):
                    continue  # The same bundled command in a gallery copy.
                fail(f"{dest / name} is unmanaged. Skipping this install to keep the mod intact.\n"
                     f"To go on, move {dest} out of Herdr's folder, then run the same command again.")
    if cur is None:
        step = "install"
    elif cur == want:
        step = "keep"
    elif rec is not None and rec.get("fp") == cur:
        step = "replace"
    elif legacy and cur["kind"] == "link":
        step = "replace"
    elif rec is not None or legacy or backup == "yes" or copied:
        step = "backup"  # changed since installed, a gallery copy, or not Director's and --backup: moved aside, not deleted
    else:
        conflicts.append(dest)
        continue
    plan.append((label, dest, src, want, step))
if conflicts:
    fail("Nothing was changed: these paths exist and were not installed by Director:\n"
         + "".join(f"  {p}\n" for p in conflicts)
         + "Move them away, or rerun with --backup to move them to " + str(data / "backup") + " first.")

keep_paths = {str(d) for _, d, _ in targets} | {str(d) for d in account_links}
# Skipped skills are outside this update, including their other file and any account links.
for path, entry in owned.items():
    label = entry.get("label", "")
    if any(label.startswith(f"skills/{name}/") or label == f"account/{name}" for name in skipped_skills):
        keep_paths.add(path)
prune = []  # (path, still unchanged?)
for path, e in owned.items():
    if action != "rollback" and path not in keep_paths:
        cur = fingerprint(Path(path))
        if cur is not None:
            prune.append((Path(path), cur == e.get("fp")))

# programs.json (New tab entry) and keys.json (editor keys): only Director's own keys, unchanged ones only.
json_plan = []  # (path, raw, new document or None to remove the file)
json_rec = {}
notes = []
for name, section, mine, before in (("programs.json", "programs", PROGRAM, OLD_PROGRAM),
                                    ("keys.json", None, KEYS, KEYS)):
    if action == "rollback":
        break
    p = herdr / name
    raw, doc = load_json(p)
    new = json.loads(json.dumps(doc))
    holder, key = new, "mod:director"
    if section:
        holder, key = new.setdefault(section, {}), "director"
        if not isinstance(holder, dict):
            fail(f'{p}: "{section}" is not an object (nothing was changed).')
    entry = holder.get(key)
    if section and isinstance(entry, dict) and entry.get("run") in (MENU_RUN, PROGRAM["run"]):
        before = {**OLD_PROGRAM, "run": entry["run"]}  # also recognise --menu entries from before --home
    prev = recorded.get(name, before)
    prev = prev if isinstance(prev, dict) else {}
    if action == "install":
        # Older uninstallers left an empty object. Check the original document before merging.
        adopt = raw is not None and not doc and p.is_file()
        created[name] = not p.is_symlink() and (created.get(name) is True or adopt)
        if entry is not None and not isinstance(entry, dict):
            notes.append(f"  {p}: {key} is not an object; left as it is")
            json_rec[name] = {}
            continue
        entry = dict(entry or {})
        if section:  # one entry, merged key by key: your own changes and extra fields stay
            written = {}
            for k, v in mine.items():
                if k not in entry or entry[k] in (prev.get(k), v):
                    entry[k] = written[k] = v
            if written != mine:
                notes.append(f"  {p}: kept your changes to {key}")
        else:  # the keys section as a whole, replaced only while it is the one Director wrote
            written = mine if not entry or entry == prev else {}
            if written:
                entry = dict(mine)
            else:
                notes.append(f"  {p}: {key} keys kept as they are")
        holder[key] = entry
        json_rec[name] = written
    else:
        if entry == prev and set(prev) == set(mine):
            del holder[key]
        elif entry is not None:
            notes.append(f"  {p}: {key} has your changes; left in place")
        if section and not holder and (section not in doc or key in doc[section]):
            del new[section]  # empty once Director's entry is gone (or only just added by setdefault)
        if not new and raw is not None and created.get(name) is True and not p.is_symlink():
            new = None
    if new != doc:
        json_plan.append((p, raw, new))

if action == "install" and old and not legacy:
    options = old.get("options")
    if old.get("mode") == "link" and not link:
        notes.append(f"  Switched from link mode to a copy: edits in {here} no longer reach Herdr. "
                     "Go back with ./install.sh --link.")
    if (isinstance(options, dict) and options.get("bin") is False
            and any(label.startswith("bin/") for label, *_ in plan)):
        notes.append(f"  The director-* commands were added to {bindir}. Remove them with --no-bin.")

# Only the payload changes on rollback. Reuse publication and verification, without
# replaying JSON writes, hook setup, or an old snapshot of account registrations.
previous = (old or {}).get("rollback", "")
if previous and (not isinstance(previous, str) or not previous.startswith(".publish-") or "/" in previous):
    fail("Invalid rollback directory in install.json")
state = dict(owned)
json_state = dict(recorded)
removed_skills = set()
if action == "rollback":
    if not previous or old.get("mode") != "copy" or (data / previous).is_symlink():
        fail("No previous copy installation available.")
    link = False
    _, record = load_json(data / previous / "previous.json")
    if not record.get("changes"):
        fail("Missing rollback record.")
    keep_paths = set(state)
    restore_entries = {}
    for i, change in enumerate(record["changes"]):
        dest = Path(change["path"])
        before, after = change["before"], change["after"]
        if (not dest.is_absolute() or str(dest.parent.resolve()) != change["parent"] or fingerprint(dest) != after
                or (after and owned.get(str(dest), {}).get("fp") != after)):
            fail(f"{dest} changed since installation. Rollback stopped.")
        observed[dest] = after
        restore_entries[dest] = change["entry"]
        plan.append((change["label"], dest, data / previous / str(i), before, "restore"))
        if not before and not change["entry"] and change["label"] == f"skills/{dest.parent.name}/SKILL.md":
            removed_skills.add(dest.parent)

    # A skill introduced by this release has no target in the restored copy.
    # Retire only unchanged links to that skill, keeping all other account registrations.
    for path, entry in owned.items():
        dest = Path(path)
        if entry["label"] != f"account/{dest.name}" or dest in observed:
            continue
        fp = entry["fp"]
        if (fp.get("kind") == "link" and Path(fp["target"]) in removed_skills
                and fingerprint(dest) == fp):
            observed[dest] = fp
            restore_entries[dest] = None
            plan.append((entry["label"], dest, None, None, "restore"))

# Pruned shell copies are part of the previous release as well.
for path, unchanged in prune:
    if action == "install" and unchanged:
        entry = owned[str(path)]
        observed[path] = entry["fp"]
        plan.append((entry["label"], path, None, None, "prune"))

# Try the directories first, so an unavailable swap can defer before touching any shell copies.
plan.sort(key=lambda item: item[0] not in ("mods/director", "data/director/lead"))
staged = {}
changes = []
links = []
json_done = False
json_written = []  # (path, raw bytes or None before, bytes written)
created_skills = set()
transaction = None
prepared = False
backups = None
can_rollback = (action == "install" and not link and old and old.get("mode") == "copy"
                and (observed.get(herdr / "mods/director") or {}).get("kind") == "dir")


def git(*args):
    if not (here / ".git").exists():  # Git would answer for a checkout around this folder, such as Homebrew's
        return ""
    try:
        r = subprocess.run(["git", "-C", str(here), *args], capture_output=True, text=True, timeout=5)
        return r.stdout.strip() if r.returncode == 0 else ""
    except OSError:
        return ""


def recover():
    """Undo this run. Paths it never reached are already as they were."""
    for p, raw, text in json_written:
        try:
            now = p.read_bytes() if p.exists() else None
            if now == raw:
                continue
            if now != text:
                print(f"Could not restore {p}: it changed during the install", file=sys.stderr)
            elif raw is None:
                p.unlink()
            else:
                write_atomic(p, raw, now)
        except (OSError, RuntimeError) as exc:
            print(f"Could not restore {p}: {exc}", file=sys.stderr)
    steps = list(enumerate(changes)) + [(f"link{i}", change) for i, change in enumerate(links)]
    for i, change in reversed(steps):
        try:
            if not undo(transaction, i, change):
                print(f"Could not restore {change['path']}: it changed during the install", file=sys.stderr)
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"Could not restore {change['path']}: {exc}", file=sys.stderr)


def interrupted(*_):
    raise KeyboardInterrupt("interrupted")


def ignore_signals():
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, signal.SIG_IGN)


def save():
    if action == "uninstall":
        if state or not json_done:  # what remains is found again by the next --uninstall
            write_atomic(manifest, json.dumps({**old, "files": list(state.values())}, indent=2) + "\n")
        elif manifest.exists():
            manifest.unlink()
        return
    try:
        version = (here / "VERSION").read_text().strip()
    except OSError:
        version = ""
    info = {"version": version, "commit": git("rev-parse", "HEAD"),
            "commit_date": git("log", "-1", "--format=%cI"), "source": str(here),
            "dirty": bool(git("status", "--porcelain", "--untracked-files=no")),
            "mode": "link" if link else "copy", "installed_at": int(time.time()),
            "options": {"bin": tools == "yes"}, "files": list(state.values()), "json": json_state,
            "created": created}
    info["schema"] = 3
    if old and old.get("recovery"):
        info["recovery"] = old["recovery"]
    if package:
        info["package"] = package
    info["destinations"] = {"bin": str(bindir), "skills": str(skills)}
    if action == "rollback":
        info = {**old, **record["release"], "files": list(state.values())}
        if "package" not in record["release"]:
            info.pop("package", None)
        info.pop("rollback", None)
    elif can_rollback:
        if changes:
            info["rollback"] = transaction.name
        elif previous:
            info["rollback"] = previous
    ignore_signals()  # from here on the install counts as done
    write_atomic(manifest, json.dumps(info, indent=2) + "\n")


def prepare():
    global transaction, backups
    steps = [item for item in plan if item[4] != "keep"]
    for path in sorted(account_links):
        after = {"kind": "link", "target": str(skills / path.name)}
        entry = owned.get(str(path))
        try:
            before = fingerprint(path)
        except OSError:
            continue  # link_skill reports it
        if before is None or (entry and entry.get("fp") == before != after):
            links.append(dict(path=str(path), parent=str(path.parent.resolve()), before=before, after=after, entry=entry))
    if not steps and not links:
        return
    transaction = Path(tempfile.mkdtemp(dir=data, prefix=".publish-"))
    for label, dest, src, want, step in steps:
        changes.append(dict(label=label, path=str(dest), parent=str(dest.parent.resolve()),
                            before=observed[dest], after=want, entry=owned.get(str(dest))))
    release = {k: v for k, v in (old or {}).items() if k in (
        "version", "commit", "commit_date", "source", "dirty", "mode", "installed_at", "options", "destinations", "package")}
    # Written before anything moves: after a kill or a power cut, it proves which paths are Director's.
    write_atomic(transaction / "previous.json", json.dumps(dict(release=release, changes=changes, links=links)))
    for i, (label, dest, src, want, step) in enumerate(steps):
        if label.startswith("skills/") and not os.path.lexists(dest.parent):
            dest.parent.mkdir(parents=True)
            created_skills.add(dest.parent)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
        before = observed[dest]
        directory = any(fp and fp["kind"] == "dir" for fp in (before, want))
        # Never stage a discoverable mod, even for an initial link install.
        parent = transaction if directory or label == "mods/director" else dest.parent
        if parent.stat().st_dev != dest.parent.stat().st_dev:
            raise RuntimeError(f"Cannot stage {dest} outside mods on the same filesystem")
        saved = transaction / str(i)
        # A successful directory exchange leaves the previous payload at its final
        # rollback path, even if the process stops immediately after the syscall.
        new = saved if directory else stage_path(transaction, i, parent) / "payload"
        staged[dest] = (new, saved, directory)
        if not directory:
            new.parent.mkdir(mode=0o700)
        if want:
            if link:
                os.symlink(src, new)
            else:
                copy_payload(src, new, clean=action == "install")
            verify(new, want)
        if before and not directory:
            copy_payload(dest, saved)
            verify(saved, before)
        if step == "backup":
            if backups is None:
                (data / "backup").mkdir(exist_ok=True)
                backups = Path(tempfile.mkdtemp(dir=data / "backup", prefix=time.strftime("%Y%m%d-%H%M%S-")))
            target = backups / label
            target.parent.mkdir(parents=True, exist_ok=True)
            copy_payload(dest, target)
            verify(target, before)
            # herdr-director shows stderr only, and nobody asked for this one.
            print(f"  {dest} backed up to {target}", file=sys.stderr if label == "mods/director" and gallery_copy(dest) else sys.stdout)


def publish():
    for label, dest, src, want, step in plan:
        before = observed[dest]
        verify(dest, before)
        if step != "keep":
            new, saved, directory = staged[dest]
            if not want and directory:
                os.rename(dest, saved)
            elif not want:
                remove(dest)
            elif not before:
                if new.is_symlink():
                    dest.symlink_to(os.readlink(new))
                elif directory:
                    os.rename(new, dest)
                else:
                    os.link(new, dest)
            elif directory:
                swap_directory(dest, new)
            else:
                os.replace(new, dest)
            if directory and before:
                verify(saved, before)
            verify(dest, want)
        if action == "rollback":
            entry = restore_entries[dest]
        else:
            entry = {"path": str(dest), "label": label, "fp": want} if want else None
        if entry:
            state[str(dest)] = entry
        else:
            state.pop(str(dest), None)
        print(f"  {dest}" + (" (up to date)" if step == "keep" else ""))


for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    if signal.getsignal(number) != signal.SIG_IGN:
        signal.signal(number, interrupted)
try:
    prepare()
    prepared = True
    if action == "uninstall":  # what Director added to Herdr itself: the copied layout, the window that opens it with each project
        layout = runpy.run_path(str(here / "mods/director/layout.py"))
        result = layout["main"](herdr, "uninstall")
        if result.get("message"):
            print(result["message"])
    publish()
    for dest in sorted(account_links):
        target = skills / dest.name
        try:
            entry = link_skill(dest, target, owned)
        except OSError as exc:
            print(f"  Could not link {dest}: {exc}", file=sys.stderr)
            continue
        if entry is None:
            state.pop(str(dest), None)
            print(f"  {dest} already exists: left in place")
        else:
            state[str(dest)] = entry
            print(f"  {dest} -> {target}")
    if action == "uninstall":
        places = places_aside([owned[str(path)] for path, unchanged in prune if unchanged])
    for path, unchanged in prune:
        if unchanged and action == "install":
            continue
        if unchanged and (not os.path.lexists(path) or remove_unchanged(path, owned[str(path)]["fp"], places[path])):
            print(f"  removed {path}")
        else:
            print(f"  {path} has your changes: left in place (no longer managed by Director)")
        state.pop(str(path), None)
    for path in [Path(p) for p in list(state) if p not in keep_paths and fingerprint(Path(p)) is None]:
        state.pop(str(path), None)
    if action == "uninstall":
        for d in {Path(e["path"]).parent for e in owned.values() if e.get("label", "").startswith("skills/")}:
            try:
                d.rmdir()
            except OSError:
                pass
    for p, raw, new in json_plan:
        if new is None:
            check_unchanged(p, raw)
            p.unlink()
            print(f"  removed {p}")
            continue
        text = (json.dumps(new, indent=2) + "\n").encode()
        json_written.append((p, raw, text))
        write_atomic(p, text, raw or b"")
        if raw is None:
            created[p.name] = True
        print(f"  {p} ({'Director entry' if action == 'install' else 'Director entry removed'})")
    json_done = True
    json_state.update(json_rec)
    for line in notes:
        print(line)
    for change in changes:
        verify(Path(change["path"]), change["after"])
    save()
except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired, KeyboardInterrupt) as e:
    ignore_signals()  # a second Ctrl-C must not stop the restore
    if action == "uninstall":
        save()
        empty_removed()
    else:
        recover()
    if transaction and not prepared:  # nothing was moved: these are copies, maybe half of one on a full disk
        shutil.rmtree(transaction, ignore_errors=True)
    elif transaction:
        print(f"Staging retained at {transaction}", file=sys.stderr)
    fail(f"Install stopped: {e}")
finally:
    # Only disposable file staging. A directory here could be the sole old copy.
    for new, _, directory in staged.values():
        if not directory:
            shutil.rmtree(new.parent, ignore_errors=True)
    # Empty directories left by a deferred update or rollback would look like
    # foreign skills on retry. Only try after disposable staging is gone.
    for folder in created_skills | removed_skills:
        try:
            folder.rmdir()
        except OSError:
            pass
if transaction and not (can_rollback and changes):
    shutil.rmtree(transaction, ignore_errors=True)
if previous and (changes or action == "uninstall"):
    discard(data / previous)
empty_removed()
print(f"  {manifest}")
PY

# Git shares hooks across worktrees. The guide checks apply to the whole clone, auto-update per checkout.
[ "$action" != rollback ] || exit 0
update_hooks=(hooks/auto-update '# Director auto-update hook' post-merge post-checkout post-rewrite)
docs_hook=(hooks/commit-msg-docs '# Director README hook' commit-msg)
push_hook=(hooks/pre-push '# Director push hook' pre-push)
hooks_ctx() { # sets gitdir, common, dir, state; fails outside a Git checkout
  [ -e "$here/.git" ] && command -v git >/dev/null 2>&1 || return 1
  gitdir="$(git -C "$here" rev-parse --absolute-git-dir 2>/dev/null)" || return 1
  common="$(cd "$here" && cd "$(git rev-parse --git-common-dir)" && pwd -P)" || return 1
  dir="$(cd "$here" && git rev-parse --git-path hooks)"
  [[ $dir = /* ]] || dir="$here/$dir"
  state="$gitdir/director-install"
  [[ ! -L "$dir" && ! -L "$state" ]] || { echo "  Linked hooks or auto-update state left in place." >&2; return 1; }
}
ours() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(sed -n '2p;2q' "$1")" = "$2" ]; }
stranded() { # an install stopped after moving the original hook aside, before its wrapper took the name
  [ ! -e "$1" ] && [ ! -L "$1" ] && { [ -e "$1.pre-director" ] || [ -L "$1.pre-director" ]; }
}
known_wrapper() { # any version of the wrapper this repository ever had, unchanged
  local blob; blob="$(git -C "$here" hash-object "$1")"
  [ "$blob" = "$(git -C "$here" hash-object "$here/$2")" ] && return 0
  git -C "$here" log --all --format= --raw --no-abbrev -- "$2" 2>/dev/null | grep " $blob " >/dev/null
}
disable_hooks() (
  hooks_ctx || exit 0
  had=no
  if [ -e "$state" ]; then had=yes; elif [ "${1:-}" != force ]; then exit 0; fi
  rm -f "$state"
  for other in "$common/director-install" "$common"/worktrees/*/director-install; do
    if [ -f "$other" ]; then
      [ "$had" = no ] || echo "  Auto-update off here; the Git hooks stay for another checkout that uses them."
      exit 0
    fi
  done
  restore_wrappers "${update_hooks[@]}"
)
restore_wrappers() (
  source_path="$1" marker="$2"
  shift 2
  for name in "$@"; do
    hook="$dir/$name"
    if stranded "$hook"; then mv "$hook.pre-director" "$hook"; echo "  $hook restored"; continue; fi
    ours "$hook" "$marker" || continue
    if ! known_wrapper "$hook" "$source_path"; then echo "  $hook was edited: left in place." >&2; continue; fi
    if [ -e "$hook.pre-director" ] || [ -L "$hook.pre-director" ]; then mv "$hook.pre-director" "$hook"; else rm -f "$hook"; fi
    echo "  $hook restored"
  done
)
install_wrappers() (
  source_path="$1" marker="$2"
  shift 2
  mkdir -p "$dir"
  for name in "$@"; do
    hook="$dir/$name"
    chain=no
    if ours "$hook" "$marker"; then
      if [ -x "$hook" ] && cmp -s "$here/$source_path" "$hook"; then continue; fi
      if ! known_wrapper "$hook" "$source_path"; then echo "  $hook was edited: left in place." >&2; continue; fi
    elif stranded "$hook"; then
      :  # the original already waits under the name the wrapper runs
    elif [ -e "$hook.pre-director" ] || [ -L "$hook.pre-director" ] || [ -d "$hook" ]; then
      echo "  Cannot safely chain $hook; skipping it." >&2
      continue
    elif [ -e "$hook" ] || [ -L "$hook" ]; then
      chain=yes
    fi
    tmp="$(mktemp "$hook.XXXXXX")"
    cp "$here/$source_path" "$tmp"
    chmod +x "$tmp"
    if [ "$chain" = yes ]; then mv "$hook" "$hook.pre-director"; fi
    mv "$tmp" "$hook"
  done
)
enable_hooks() (
  hooks_ctx || { echo "  Not a Git checkout: auto-update needs one." >&2; exit 0; }
  if git -C "$here" config --get core.hooksPath >/dev/null; then
    echo "  core.hooksPath is set; skipping Director auto-update hooks." >&2
    exit 0
  fi
  install_wrappers "${update_hooks[@]}"
  # The state is data, never shell code: format, last installed commit, options, destinations.
  tmp="$(mktemp "$state.XXXXXX")"
  printf '%s\0' director-hooks-3 "$(git -C "$here" rev-parse HEAD)" "$mode" "$tools" "$herdr" "$bin" "$skills" > "$tmp"
  mv "$tmp" "$state"
  echo "  Auto-update on: Git updates of this checkout reinstall Director (./install.sh --no-hooks to stop)."
)

if [[ $action = uninstall || $mode = --link ]] && hooks_ctx; then
  if git -C "$here" config --get core.hooksPath >/dev/null; then
    echo "  core.hooksPath is set; skipping the hooks that check the guides." >&2
  elif [ "$action" = uninstall ]; then
    restore_wrappers "${docs_hook[@]}"
    restore_wrappers "${push_hook[@]}"
  else
    install_wrappers "${docs_hook[@]}"
    install_wrappers "${push_hook[@]}"
  fi
fi

if [ "$action" = uninstall ]; then
  disable_hooks force
  echo "Director uninstalled. Settings in $herdr/data/director are kept."
  exit 0
fi

case "$hooks" in
  yes) enable_hooks ;;
  no) disable_hooks force ;;
  keep)
    if hooks_ctx && [ -f "$state" ]; then
      IFS= read -r -d '' format < "$state" || format=
      if [ "$format" = director-hooks-3 ]; then
        enable_hooks
      else # turned on by default by older installers, without asking
        disable_hooks
        echo "  Auto-update is now opt-in and was turned off here: ./install.sh --hooks turns it back on."
      fi
    elif [ -z "$package" ]; then
      echo "  Auto-update is off (./install.sh --hooks to reinstall on git pull)."
    fi ;;
esac
if [ "$tools" = yes ]; then
  case ":$PATH:" in *":$bin:"*) ;; *) echo "Optional: add $bin to your PATH to run director-dev and the other tools from your shell." ;; esac
fi
if ! command -v codex >/dev/null && ! command -v claude >/dev/null; then
  echo "Neither Claude Code nor the Codex CLI was found. Install one and sign in to it, or add another agent in Settings -> Agents -> Add agent. If it is Claude Code alone, open it in Settings -> Agents and click Use by default. If it is Codex alone, choose it in Settings -> Tech lead."
elif ! command -v codex >/dev/null; then
  echo "Codex CLI not found. Claude Code is enough: in Settings -> Agents, open Claude Code and click Use by default."
elif ! command -v claude >/dev/null; then
  echo "Claude Code not found. Codex is enough: in Settings -> Tech lead, choose Codex beside Agent, then click Start lead."
fi
echo "Open it in Herdr: New tab -> Director (or search Director in the palette)."
if [ "$mode" = --link ]; then touch -h "$herdr/mods/director"; fi
