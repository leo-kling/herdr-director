"""Mirror project activity as lead helper terminals, without reporting on the watcher pane."""
from dataclasses import dataclass, field
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

HELPER_ROLE = "activity"
BG_KEY = "background"
RETRY_DELAY = 2.0
HC_TIMEOUT = 5.0
KILL_DONE_CODES = (0, 3, 11)  # ok, not_found, finished
MAX_NAME_LEN = 32


@dataclass
class Terminal:
    """Only keep routing and activity facts, never commands, messages or titles."""
    parent: str = ""
    name: str = ""
    launched_lead: bool = False
    lead_tab: str = ""
    dev: bool = False
    helper: bool = False
    helper_tab: str = ""
    project: str = ""
    number: str = ""
    slug: str = ""
    working: bool = False
    background: bool = False
    plain: bool = False

    def labels(self, data):
        labels = data.get("labels") or {}
        role = labels.get("director.role")
        self.dev = role == "dev"
        self.helper = role == HELPER_ROLE
        self.helper_tab = labels.get("director.tab", "") if self.helper else ""
        self.project = labels.get("director.project", "")
        self.number = labels.get("director.number", "")
        self.slug = labels.get("director.slug", "")
        lead = self.launched_lead or labels.get("director.marker", "").startswith("director-lead-")
        self.lead_tab = labels.get("herdr.tab", "") if lead and not self.dev and not self.helper else ""

    def status(self, data):
        self.working = (data.get("status") or {}).get("state") == "working"
        self.background = any(r.get("state") == "working" for r in (data.get("records") or {}).values())
        self.plain = not data.get("reported") and not data.get("status")

    @classmethod
    def read(cls, data):
        # The marker label can arrive later than the split, especially off screen.
        argv = data.get("argv") or []
        lead = len(argv) == 4 and argv[:2] == ["bash", "-c"] and argv[-1].startswith("director-lead-")
        term = cls(data.get("parent") or "", data.get("name") or "", lead)
        term.labels(data)
        term.status(data)
        return term


@dataclass(frozen=True)
class HelperSpec:
    key: str
    lead: str
    base_name: str
    message: str
    label: str = ""  # a dev whose screen the helper shows
    # Changes in place through a flag file: never a reason to recreate or retry a helper.
    working: bool = field(default=True, compare=False)


@dataclass
class OwnedHelper:
    address: str
    lead: str
    name: str
    spawn_seq: int


def _sanitize_name(text):
    return re.sub(r"[^a-z0-9_-]+", "-", text.lower()).strip("-")


def _clean_text(text):
    return re.sub(r"[\x00-\x1f\x7f-\x9f]+", " ", str(text)).strip()


def unique_name(base, taken, attempt=0):
    base = _sanitize_name(base)[:MAX_NAME_LEN].rstrip("-") or "activity"
    if attempt == 0 and base not in taken:
        return base
    for n in range(max(2, attempt + 1), 1000):
        suffix = f"-{n}"
        candidate = f"{base[:MAX_NAME_LEN - len(suffix)].rstrip('-')}{suffix}"
        if candidate not in taken:
            return candidate
    return base


def _dev_label(address, dev):
    num = dev.number if dev.number.isdecimal() else ""
    slug = _clean_text(dev.slug)
    if num and slug:
        return f"dev{num}-{slug}", f"Dev #{num} ({slug})"
    if num:
        return f"dev{num}", f"Dev #{num}"
    if slug:
        return f"dev-{slug}", f"Dev {slug}"
    fallback = dev.name[3:] if dev.name.startswith("dr-") and len(dev.name) > 3 else (dev.name or address)
    fallback = _clean_text(fallback)
    return f"dev-{fallback}", f"Dev {fallback}"


def _dev_sort_key(item):
    address, dev = item
    return (0, int(dev.number), dev.slug, address) if dev.number.isdecimal() else (1, 0, dev.slug, address)


def update(live, message):
    # hc events starts with a snapshot and can replace it after a gap.
    if "terminals" in message:
        live.clear()
        for term in message["terminals"]:
            if term["state"] == "live" and "/" not in term["address"]:
                live[term["address"]] = Terminal.read(term)
        return True
    event = message.get("params", {})
    address, kind = event.get("terminal"), event.get("type")
    if not address or "/" in address:
        return False
    if kind == "created":
        live[address] = Terminal.read(event["data"])
    elif kind in ("finished", "removed"):
        live.pop(address, None)
    elif kind == "status" and address in live:
        live[address].status(event["data"])
    elif kind == "labels" and address in live:
        live[address].labels(event["data"])
    else:
        return False
    return True


def desired_helpers(live, tab, root):
    """Return (lead_address, {key: HelperSpec}) for this tab's current project."""
    # Follow the same project switch as the bar. Without a lead there is no parent row to attach under.
    lead_addr = None
    lead = None
    for address, term in live.items():
        if term.lead_tab == tab:
            lead_addr, lead = address, term
            break
    if not lead_addr:
        return None, {}
    if lead.project.startswith("/"):
        root = lead.project
    specs = {}
    for dev_addr, dev in sorted(
            ((addr, t) for addr, t in live.items() if t.dev and t.project == root),
            key=_dev_sort_key):
        base_name, label = _dev_label(dev_addr, dev)
        specs[dev_addr] = HelperSpec(
            key=dev_addr,
            lead=lead_addr,
            base_name=base_name,
            message=f"{label} — open it in Director's Dev team column.",
            label=label,
            working=dev.working,
        )
    # Herdr already shows a working lead. Plain hc commands have no agent report and run until exit.
    if not lead.working and not any(s.working for s in specs.values()) and (lead.background or any(
            child.parent == lead_addr and not child.dev and not child.helper
            and (child.working or child.plain)
            for child in live.values())):
        specs[BG_KEY] = HelperSpec(
            key=BG_KEY,
            lead=lead_addr,
            base_name=f"background-{lead_addr}",
            message="Lead background work is running — check the lead's tasks or children.",
        )
    return lead_addr, specs


def _set_flag(path, on):
    """A helper reports working while its flag file exists, else idle."""
    try:
        if on:
            os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
            with open(path, "w"):
                pass
        else:
            os.unlink(path)
    except OSError:
        pass


def _run_hc(args):
    try:
        return subprocess.run(
            ["hc", *args],
            capture_output=True,
            text=True,
            check=False,
            timeout=HC_TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError):
        return None


# What a helper runs. Its line, the watcher's PID and the flag file, then for a dev the start of the command that shows
# its screen: nothing is shell-interpolated.
# Wait with the builtin read on the helper's own terminal: sleep would start a process every second. Closed or incoming
# input ends read at once, so sleep whenever the clock has not moved. The first sleep is short: a click sends the focus
# just before the new size.
# A headless terminal has another size only while a pane shows it. So nothing watches the dev until somebody looks.
HELPER_SCRIPT = r"""
line=$1 pid=$2 flag=$3; shift 3
printf "%s\n" "$line"
old= looked= unseen= early=
if [ $# -gt 0 ]; then
  trap "looked=1" WINCH
  stty -echo -icanon -isig -ixon 2>/dev/null
  unseen=$(stty size 2>/dev/null) && printf "\033[?1004h"
fi
while kill -0 "$pid" 2>/dev/null; do
  new=idle; [ -e "$flag" ] && new=working
  [ "$new" = "$old" ] || printf "\033]7501;state=%s:app=director\007" "$new"
  old=$new
  if [ -n "$looked" ]; then
    looked=
    if [ -n "$unseen" ] && [ "$(stty size 2>/dev/null)" != "$unseen" ]; then
      "$@" "$pid" "$flag" "$unseen" 2>/dev/null
      printf "\033[0m\033[?7h\033[?25h\033[H\033[2J\033[3J%s\n" "$line"
      old=
    fi
    continue
  fi
  at=$SECONDS
  read -r -s -n 3 -t 1 _ 2>/dev/null
  if [ "$SECONDS" != "$at" ]; then early=
  elif [ -z "$early" ]; then early=1; sleep 0.1
  else early=; sleep 1
  fi
done
"""


def _helper_args(spec, name, tab, watcher_id, pid, flag):
    screen = []
    hc = shutil.which("hc")
    if spec.label and hc:
        screen = [sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "dev_screen.py"),
                  hc, spec.key, f"Watch only. To answer, write to the lead, or open {spec.label} in Director's Dev team."]
    return [
        "run", "--bg", "--rm", "--no-notify", "--json",
        "--parent", spec.lead,
        "--name", name,
        "--label", f"director.role={HELPER_ROLE}",
        "--label", f"director.tab={tab}",
        "--label", f"director.watcher={watcher_id}",
        "--label", f"director.for={spec.key}",
        "--", "bash", "-c",
        HELPER_SCRIPT,
        "director-activity", spec.message, str(pid), flag, *screen,
    ]


class HelperManager:
    """Reconcile desired helper terminals on a background thread so stdin never blocks."""

    def __init__(self, tab, hc_call=_run_hc, retry_delay=RETRY_DELAY, pid=None):
        self.tab = tab
        self._hc = hc_call
        self._retry_delay = retry_delay
        self._pid = os.getpid() if pid is None else pid
        self.watcher_id = f"{self._pid}-{secrets.token_hex(4)}"
        self._flags = tempfile.mkdtemp(prefix="director-activity-")
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._stopping = False
        self._desired = {}
        self._taken = {}
        self._live_addrs = set()
        self._orphans = set()
        self._snapshot_seq = 0
        self._thread = threading.Thread(target=self._loop, name="director-activity-helpers", daemon=True)
        self._thread.start()

    def sync(self, desired, live, lead_addr, is_snapshot=False):
        # Our own too: hc can create a helper and answer too late. The loop knows the ones it keeps.
        orphans = {
            addr for addr, term in live.items()
            if term.helper
            and (term.helper_tab == self.tab or (lead_addr and term.parent == lead_addr))
        }
        taken = {addr: term.name for addr, term in live.items() if term.name}
        for key, spec in desired.items():
            _set_flag(os.path.join(self._flags, key), spec.working)
        live_addrs = set(live.keys())
        with self._cond:
            if is_snapshot:
                self._snapshot_seq += 1
            self._desired = dict(desired)
            self._taken = taken
            self._live_addrs = live_addrs
            self._orphans = orphans
            self._cond.notify()

    def stop(self, timeout=3.0):
        with self._cond:
            self._stopping = True
            self._desired = {}
            self._cond.notify()
        self._thread.join(timeout=timeout)
        shutil.rmtree(self._flags, ignore_errors=True)

    def _kill(self, address):
        res = self._hc(["kill", address])
        return res is not None and res.returncode in KILL_DONE_CODES

    def _spawn(self, spec, name):
        flag = os.path.join(self._flags, spec.key)
        res = self._hc(_helper_args(spec, name, self.tab, self.watcher_id, self._pid, flag))
        if res is None or res.returncode != 0:
            return None
        try:
            data = json.loads(res.stdout) if res.stdout.strip() else {}
        except ValueError:
            return None
        address = data.get("address")
        return address if isinstance(address, str) and address and "/" not in address else None

    def _loop(self):
        owned = {}           # key -> OwnedHelper, oldest first
        killed = set()       # killed helpers still in the inventory: their names are free
        pending_kills = {}   # addr -> next retry monotonic time
        kill_seqs = {}       # addr -> snapshot seq when kill succeeded
        failed_spawns = {}   # key -> (spec, attempt, next retry monotonic time)

        while True:
            with self._cond:
                now = time.monotonic()
                stopping = self._stopping
                desired = dict(self._desired)
                taken = dict(self._taken)
                live_addrs = set(self._live_addrs)
                orphans = set(self._orphans)
                seq = self._snapshot_seq

                # Drop helpers that were removed or missing from a newer snapshot.
                for key, helper in list(owned.items()):
                    if helper.address in live_addrs:
                        helper.spawn_seq = -1  # confirmed seen in live inventory
                    elif helper.spawn_seq == -1 or seq > helper.spawn_seq:
                        owned.pop(key)

                killed &= live_addrs
                for addr in list(kill_seqs):
                    if addr not in live_addrs or seq > kill_seqs[addr]:
                        kill_seqs.pop(addr)

                # Clear stale failure records when a spec changes or is no longer wanted.
                for key in list(failed_spawns):
                    prev_spec, _, _ = failed_spawns[key]
                    if key not in desired or desired[key] != prev_spec:
                        failed_spawns.pop(key)

                action = None
                wait_until = None
                if stopping:
                    if owned:
                        _, helper = owned.popitem()
                        action = ("kill", helper.address, seq)
                    elif pending_kills:
                        addr = next(iter(pending_kills))
                        pending_kills.pop(addr)
                        action = ("kill", addr, seq)
                    else:
                        return
                else:
                    owned_addrs = {h.address for h in owned.values()}
                    stale = ((orphans - set(kill_seqs)) | set(pending_kills)) - owned_addrs
                    ready_kills = sorted(a for a in stale if pending_kills.get(a, 0) <= now)
                    if ready_kills:
                        addr = ready_kills[0]
                        pending_kills.pop(addr, None)
                        action = ("kill", addr, seq)
                    else:
                        for addr in stale:
                            retry_at = pending_kills.get(addr, 0)
                            if retry_at > now:
                                wait_until = retry_at if wait_until is None else min(wait_until, retry_at)
                        # Remove helpers no longer wanted. Herdr lists helpers in creation order, so
                        # also recreate one that is older than a helper that must come before it.
                        rank = {key: i for i, key in enumerate(desired)}
                        first = len(rank)
                        for key, helper in reversed(list(owned.items())):
                            spec = desired.get(key)
                            if spec is None or spec.lead != helper.lead or rank[key] > first:
                                owned.pop(key)
                                action = ("kill", helper.address, seq)
                                break
                            first = rank[key]
                        if action is None:
                            reserved = {n for a, n in taken.items() if a not in killed}
                            reserved |= {h.name for h in owned.values()}
                            for key, spec in desired.items():
                                if key in owned:
                                    continue
                                failed = failed_spawns.get(key)
                                if failed and failed[2] > now:
                                    wait_until = failed[2] if wait_until is None else min(wait_until, failed[2])
                                    continue
                                attempt = failed[1] if failed else 0
                                name = unique_name(spec.base_name, reserved, attempt)
                                action = ("spawn", spec, (name, seq, attempt))
                                break

                if action is None:
                    timeout = None if wait_until is None else max(0.0, wait_until - time.monotonic())
                    self._cond.wait(timeout=timeout)
                    continue

            kind, target, meta = action
            if kind == "kill":
                if not self._kill(target) and not stopping:
                    pending_kills[target] = time.monotonic() + self._retry_delay
                else:
                    pending_kills.pop(target, None)
                    killed.add(target)
                    kill_seqs[target] = meta
            else:
                spec = target
                name, spawn_seq, attempt = meta
                address = self._spawn(spec, name)
                if address:
                    owned[spec.key] = OwnedHelper(address, spec.lead, name, spawn_seq)
                    failed_spawns.pop(spec.key, None)
                else:
                    failed_spawns[spec.key] = (spec, attempt + 1, time.monotonic() + self._retry_delay)


def monitor(lines, tab, root, manager=None):
    own_manager = manager is None
    if own_manager:
        manager = HelperManager(tab)
    live = {}

    stopping = False

    def _on_term(_signum, _frame):
        nonlocal stopping
        if not stopping:  # a second signal must not interrupt the cleanup
            stopping = True
            raise SystemExit(0)

    previous = {}
    if threading.current_thread() is threading.main_thread():
        # Closing the pane hangs up instead of terminating.
        previous = {sig: signal.signal(sig, _on_term) for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)}

    try:
        for line in lines:
            message = json.loads(line)
            is_snapshot = "terminals" in message
            if not update(live, message):
                continue
            lead_addr, desired = desired_helpers(live, tab, root)
            manager.sync(desired, live, lead_addr, is_snapshot=is_snapshot)
    finally:
        if own_manager:
            manager.stop()
        for sig, handler in previous.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    monitor(sys.stdin, *sys.argv[1:])
