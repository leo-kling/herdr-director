"""Common first-use gate for the installed tools and the Herdr window."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import sys
import time

# Only load the packages shipped beside this file, never modules from a project.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import home
from home import journal
import project


PROJECT_LOCK_TIMEOUT = 3.0  # Leave time for the CLI's five-second ticket subprocesses.


def read(path, default=None):
    if not os.path.lexists(path):
        return default
    journal.owned(path)
    return journal.decode(path.read_bytes(), path)


def save(path, value):
    def verify():
        if os.path.lexists(path):
            raise ValueError(f"Record already exists: {path}")
    journal.atomic_write(path, journal.encode(value), 0o600, verify)


def hc(session, *args, request=None):
    if not isinstance(session, str) or not re.fullmatch(r"[a-zA-Z0-9._-]+", session):
        raise ValueError("Select the local core explicitly with HC_SESSION")
    env = {k: v for k, v in os.environ.items() if not k.startswith("HC_")}
    env["HC_SESSION"] = session
    result = subprocess.run(["hc", *args], env=env, input=journal.encode(request) + b"\n" if request else b"",
                            capture_output=True, timeout=5)
    if result.returncode:
        raise BlockingIOError("Cannot verify the selected local core")
    return journal.decode(result.stdout, "hc " + args[0])


def rpc_for(session):
    def rpc(method, params):
        response = hc(session, "connect", request=dict(jsonrpc="2.0", id=1, method=method, params=params))
        if response.get("id") != 1 or "result" not in response:
            raise ValueError(f"Core rejected {method}. Check document version and session.")
        return response["result"]
    return rpc


def core_id(session):
    status = hc(session, "server", "status", "--json")
    identifier = status["core"]["id"]
    if not isinstance(identifier, str) or not identifier:
        raise ValueError("Missing local core identity")
    return identifier


def window_closed(app):
    path = app / "herdr-app.sock"
    if not os.path.lexists(path):
        return True
    st = path.lstat()
    if not stat.S_ISSOCK(st.st_mode) or st.st_uid != os.getuid():
        return False
    # Herdr leaves its endpoint behind on macOS even after a clean app.quit.
    with socket.socket(socket.AF_UNIX) as probe:
        probe.settimeout(1)
        try:
            probe.connect(str(path))
        except (ConnectionRefusedError, FileNotFoundError):
            return True
    return False


def preflight(app, session):
    obsolete = sorted(k for k in os.environ if k.startswith("CLAUDEX_"))
    if obsolete:
        raise ValueError("Resolve old environment overrides: " + ", ".join(obsolete))
    drain(app, session)
    core_id(session)
    doc = home.read_document(rpc_for(session))
    view = read(app / "view.json", {})
    if view.get("active") and view["active"] not in {space["id"] for space in doc["value"]["spaces"]}:
        raise ValueError("Selected core does not match the saved active space")
    if any(space.get("machine") for space in doc["value"]["spaces"]):
        raise ValueError("Remote core documents require a separate migration")
    return doc


def drain(app, session, root=None):
    def probe():
        closed = root is None and window_closed(app)
        data = app / "data/director"
        if not data.exists():
            data = app / "data/claudex"
        journal.owned(data, directory=True)
        terms = []
        for row in hc(session, "ls", "--json")["terminals"]:
            address = row["address"]
            if not isinstance(address, str) or not address or address.startswith("-") or "/" in address:
                raise ValueError("Unverified or remote terminal")
            term = hc(session, "get", address, "--json")
            if term["address"] != address or term["state"] != row["state"]:
                raise BlockingIOError("Terminal changed during migration")
            fg = term.get("foreground")
            if (isinstance(fg, dict) and type(term.get("pid")) is int and fg.get("pid") == term["pid"]
                    and fg.get("argv") == term.get("argv") and fg.get("cwd") == term.get("cwd")):
                # The foreground process is the shell itself, not a child of that shell.
                term.pop("foreground")
            terms.append(term)
        blockers = []
        events = data / "events"
        if os.path.lexists(events):
            journal.owned(events, directory=True)
            for path in events.glob("*.json"):
                event = read(path)
                if (event.get("claim") or {}).get("until", 0) > time.time():
                    blockers.append({"project": event.get("root"), "reason": "active delivery claim"})
        return dict(complete=True, window_closed=closed, terminals=terms,
                    leads=read(data / "leads.json", {}), blockers=blockers)
    home.gate(app, project=root, probe=probe)


@contextlib.contextmanager
def locked(path, *, shared=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        deadline = time.monotonic() + PROJECT_LOCK_TIMEOUT
        while True:
            try:
                fcntl.flock(fd, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                # Only an installer can block the shared home lock.
                if shared:
                    raise BlockingIOError("Director installation or maintenance in progress. Retry later.") from None
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise BlockingIOError(f"Timed out waiting for the project lock at {path}. "
                                          "Retry after the other command or migration finishes.") from None
                time.sleep(min(0.025, remaining))
        if not os.path.samestat(os.fstat(fd), path.lstat()):
            raise BlockingIOError(f"Changed lock: {path}")
        yield
    finally:
        os.close(fd)


def project_dir(root, *, lookup=False):
    # In a standard main checkout the journal location is known without running
    # Git. Separate admin directories and actual migrations need full discovery.
    dot = root / ".git"
    if lookup and dot.is_dir() and not os.path.lexists(dot / "commondir"):
        journal.owned(dot, directory=True)
        return dot / ".director-migration"
    repo = project.git.discover(root)
    return (repo.common if repo else root) / ".director-migration"


def journal_path(root, record, *, lookup=False):
    path = project_dir(root, lookup=lookup)
    if path != Path(record["journal"]) or not journal.same_identity(record["identity"], journal.identity(root)):
        raise ValueError(f"Project binding changed: {root}")
    return path


def migrate(app, root, *, undo=False, creating=False):
    app = app.resolve()
    root = root.resolve(strict=True)
    state = app / "data/.director-migration"
    old, new = root / ".claudex", root / ".director"
    if not undo and os.path.lexists(state / "active"):
        raise BlockingIOError("Director maintenance in progress. Resume it before opening projects.")
    active = read(state / "current")
    if not active and not os.path.lexists(old) and not undo:
        return
    if not active:
        raise BlockingIOError(f"Previous metadata at {old}. Finish the home upgrade first.")
    if not journal.same_identity(active["home"], journal.identity(app)):
        raise ValueError("Wrong migration home")
    if not re.fullmatch("generation-[0-9a-f]{32}", active["generation"]):
        raise ValueError("Invalid project generation")
    generation = state / active["generation"]
    journal.owned(generation, directory=True)
    index = generation / "projects"
    entry = index / hashlib.sha256(os.fsencode(root)).hexdigest()
    with contextlib.ExitStack() as stack:
        if not undo:
            stack.enter_context(locked(state.parent / ".director-install.lock", shared=True))
            if os.path.lexists(state / "active") or read(state / "current") != active:
                raise BlockingIOError("Director maintenance in progress")
        journal.owned(index, directory=True)
        # A creator publishes the binding before .director. Observe in reverse order.
        has_new = os.path.lexists(new)
        if not undo and not os.path.lexists(old) and not os.path.lexists(entry):
            if has_new:
                journal.owned(new, directory=True)
                if os.path.lexists(project_dir(root, lookup=True)):
                    raise ValueError(f"Different installation owns project migration: {root}")
                return
            if not creating:
                return
        stack.enter_context(locked(root))
        # Another command may have completed first use while we waited.
        record = read(entry)
        fresh = (creating and not undo and (record is None or record.get("created"))
                 and not os.path.lexists(old) and not os.path.lexists(new))
        if record is not None:
            directory = journal_path(root, record, lookup=not undo)
        else:
            repo = project.git.discover(root)
            directory = (repo.common if repo else root) / ".director-migration"
        log = read(directory / "journal.json")
        if log and not record:
            raise ValueError(f"Project belongs to another migration: {directory}")
        if record and (record["generation"] != active["generation"] or record["root"] != str(root)):
            raise ValueError(f"Wrong project journal: {directory}")
        if undo and record and not log and os.path.lexists(old) and not os.path.lexists(new):
            # The index was saved before the very first journal write.
            return
        if record and record.get("created") and not os.path.lexists(new) and not os.path.lexists(old):
            if not creating or (log and log["phase"] == "committed"):
                return
        if log and log["phase"] == "committed" and not undo:
            if os.path.lexists(old) or not new.is_dir() or new.is_symlink():
                raise ValueError(f"Unexpected metadata after migration: {root}")
            return
        if record and not undo:
            # Revalidate the repository before resuming an incomplete journal.
            journal_path(root, record)
        if undo and log and log["phase"] == "committed":
            # Use today's files and refs. The forward journal proves the binding,
            # but its original snapshots must never replace later work.
            inverse = directory / "downgrade"
            reverse_log = read(inverse / "journal.json")
            actions = [] if reverse_log else project.plan(
                root, stage=root / (".director-stage-" + secrets.token_hex(12)), downgrade=True,
                preserve_branches=record.get("existing_branches", ()))
            if not actions and not reverse_log:
                raise ValueError(f"Missing migrated metadata: {root}")
            adapter = project.Adapter(root, downgrade=True)
            home.run(inverse, scope="project", root=root, actions=actions,
                     inspect=adapter.inspect, apply=adapter.apply,
                     check=lambda: drain(app, active["session"], root))
            return
        if not record:
            if os.path.lexists(directory):
                raise ValueError(f"Occupied project journal: {directory}")
            journal.owned(index, directory=True)
            record = dict(root=str(root), identity=journal.identity(root), journal=str(directory),
                          generation=active["generation"])
            if fresh:
                branches = repo.initial_branches() if repo else []
                save(entry, dict(record, created=True, existing_branches=branches))
        if fresh:
            if log and log["steps"]:
                raise ValueError(f"Unexpected migration steps for new project: {root}")
            adapter = project.Adapter(root)
            home.run(directory, scope="project", root=root, actions=[], inspect=adapter.inspect,
                     apply=adapter.apply, check=lambda: journal.identity(root))
            return
        if core_id(active["session"]) != active["core"]:
            raise ValueError("Different core from the home migration")
        def check():
            drain(app, active["session"], root)
        check()
        actions = [] if log else project.plan(root, stage=root / (".director-stage-" + secrets.token_hex(12)))
        if not log and not actions:
            raise ValueError(f"Missing original project: {root}")
        if not entry.exists():
            # Before any move: a rollback renames the other director/ branches only.
            save(entry, dict(record, existing_branches=repo.slug_branches("director") if repo else []))
        adapter = project.Adapter(root)
        home.run(directory, scope="project", root=root, actions=actions, reverse=undo,
                 inspect=adapter.inspect, apply=adapter.apply, check=check)


def root_for(folder):
    folder = folder.resolve(strict=True)
    if not any(os.path.lexists(path / ".git") for path in (folder, *folder.parents)):
        return folder
    dot, common, top = project.git.run(folder, "rev-parse", "--path-format=absolute",
                                      "--git-dir", "--git-common-dir", "--show-toplevel").decode().splitlines()
    if dot == common:
        return Path(top)
    if Path(common).name == ".git":
        return Path(common).parent
    main = project.git.run(folder, "worktree", "list", "--porcelain", "-z").split(b"\0")[0]
    if not main.startswith(b"worktree "):
        raise ValueError("Cannot resolve the main worktree")
    candidate = Path(os.fsdecode(main[9:]))
    if candidate == Path(common):
        raise ValueError("Cannot verify a separate Git directory from this worktree. Open its main checkout first.")
    return candidate


def historical_message(text):
    return text.startswith(("Claudex:", "You are the Claudex lead for ", "You are the Claudex tech lead of "))


if __name__ == "__main__":
    try:
        app, folder = map(Path, sys.argv[1:])
        root = root_for(folder)
        migrate(app, root)
        print(json.dumps({"root": str(root), "git": (root / ".git").exists()}))
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        sys.exit(f"Director: project unavailable. {exc}")
