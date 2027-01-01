"""One private, short lease per request. Only the Director tab can keep renewing it."""
import fcntl
import json
import math
import os
import sys
import time

LEASE = 45
EXPIRED = "Choose an end time in the future."
LOST = "The keep-awake timer stopped. This computer may sleep."


def battery():
    if sys.platform == "darwin":
        import subprocess
        try:
            return b"Battery Power" in subprocess.check_output(
                ["/usr/bin/pmset", "-g", "batt"], timeout=2, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            return False
    from pathlib import Path
    from contextlib import suppress
    for device in Path("/sys/class/power_supply").glob("*"):
        with suppress(OSError):
            if (device / "type").read_text().strip() != "Battery":
                continue
            scope = device / "scope"
            if scope.exists() and scope.read_text().strip() == "Device":  # e.g. a wireless mouse
                continue
            if (device / "status").read_text().strip() == "Discharging":
                return True
    return False


def remaining(until, deadline):
    # A clock change can shorten the request, never extend it.
    return min(until - time.time(), deadline - time.monotonic())


def inhibit(seconds):
    import select
    import subprocess
    mac = sys.platform == "darwin"
    if mac:
        # Either limit releases the assertion, including a crash of this process.
        command = ["caffeinate", "-i", "-t", str(math.ceil(seconds)), "-w", str(os.getpid())]
    else:
        # Inhibit sleep itself. Blocking idle too would suppress logind's idle lock action.
        # cat only starts once logind grants the lock. EOF releases it even on SIGKILL.
        command = ["systemd-inhibit", "--no-ask-password", "--what=sleep", "--mode=block",
                   "--who=Director", "--why=Keep this computer awake", "/bin/cat"]
    try:
        tool = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except FileNotFoundError:
        raise ValueError(f"{command[0]} is missing. This computer may sleep.") from None
    try:
        if mac:
            try:
                tool.wait(timeout=0.25)
            except subprocess.TimeoutExpired:
                return tool
        else:
            tool.stdin.write(b"1")
            tool.stdin.flush()
            if select.select([tool.stdout], [], [], min(seconds, 4))[0] and tool.stdout.read(1) == b"1":
                return tool
    except BrokenPipeError:
        pass
    tool.kill()
    tool.wait()
    raise ValueError(f"{command[0]} could not prevent sleep. Check your power settings.")


def hold(folder, name, until, deadline):
    import subprocess
    fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=folder)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        left = remaining(until, deadline)
        if left <= 0:
            raise ValueError(EXPIRED)
        tool = inhibit(left)
        try:
            changed = os.fstat(fd).st_mtime_ns
            renewed = time.monotonic()
            if remaining(until, deadline) <= 0:
                raise ValueError(EXPIRED)
            print(json.dumps({"id": name}), flush=True)
            sys.stdout.close()
            while tool.poll() is None:
                info = os.fstat(fd)
                if not info.st_nlink or time.monotonic() >= renewed + LEASE:
                    break
                if info.st_mtime_ns != changed:
                    changed, renewed = info.st_mtime_ns, time.monotonic()
                left = remaining(until, min(deadline, renewed + LEASE))
                if left <= 0:
                    break
                time.sleep(min(left, 0.5))
        finally:
            tool.stdin.close()
            if sys.platform == "darwin":
                tool.terminate()
            try:
                tool.wait(timeout=1)
            except subprocess.TimeoutExpired:
                tool.kill()
                tool.wait()
    finally:
        try:
            if os.fstat(fd).st_nlink:
                os.unlink(name, dir_fd=folder)
        finally:
            os.close(fd)


def start(data, until):
    import select
    import subprocess
    left = until - time.time()
    if left <= 0 or until > 253402300799:
        raise ValueError(EXPIRED)
    deadline = time.monotonic() + left
    name = "awake-" + os.urandom(16).hex() + ".lock"
    # Herdr waits only for the answer. No inherited pipes to keep its command open.
    env = dict(os.environ, DIRECTOR_SHARED="1")
    env.pop("DIRECTOR_JOB", None)
    child = subprocess.Popen(
        [sys.executable, "-IS", os.path.abspath(__file__), os.path.abspath(data), "hold", name, str(until), str(deadline)],
        cwd="/", env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    if select.select([child.stdout], [], [], 6)[0]:
        reply = child.stdout.readline()
        if reply:
            return json.loads(reply)
    child.kill()
    child.wait()
    raise ValueError("Could not start the keep-awake timer.")


def change(folder, action, name):
    import stat
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    except FileNotFoundError:
        if action == "stop":
            return {}
        raise ValueError(LOST) from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise ValueError(LOST)
        if action == "stop":
            os.unlink(name, dir_fd=folder)
            return {}
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.utime(fd)
            return {}
        # A forced termination can leave an empty file, never a live lock.
        os.unlink(name, dir_fd=folder)
        raise ValueError(LOST)
    finally:
        os.close(fd)


def main(data, action, *args):
    counts = {"battery": 0, "start": 1, "hold": 3, "stop": 1, "pulse": 1}
    if counts.get(action) != len(args):
        raise ValueError(LOST)
    if action == "battery":
        return {"battery": battery()}
    if action == "start":
        return start(data, int(args[0]))
    name = args[0]
    if (len(name) != 43 or not name.startswith("awake-") or not name.endswith(".lock")
            or any(c not in "0123456789abcdef" for c in name[6:-5])):
        raise ValueError(LOST)
    folder = os.open(data, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if action == "hold":
            until, deadline = int(args[1]), float(args[2])
            if not math.isfinite(deadline) or until > 253402300799:
                raise ValueError(EXPIRED)
            return hold(folder, name, until, deadline)
        return change(folder, action, name)
    finally:
        os.close(folder)


if __name__ == "__main__":
    try:
        result = main(*sys.argv[1:])
    except (ValueError, OSError) as exc:
        result = {"error": str(exc) if isinstance(exc, ValueError) else "Cannot use the keep-awake timer on this computer."}
    if result is not None and not sys.stdout.closed:
        print(json.dumps(result))
