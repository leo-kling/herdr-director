"""One reading for a new dev, and the same check for the lead's wake-up."""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

MIB = 1 << 20
MINIMUM = 1024  # MiB. A dev alone takes about 0.5 to 1 GB before running tests.
PROC = Path("/proc")


def available() -> int | None:
    """Bytes available to apps. A missing reading is different from zero."""
    try:
        if sys.platform == "darwin":
            result = subprocess.run(["/usr/sbin/sysctl", "-n", "hw.memsize", "kern.memorystatus_level"],
                                    capture_output=True, text=True, timeout=1, check=True)
            total, percent = map(int, result.stdout.split())
            if total > 0 and 0 <= percent <= 100:
                return total * percent // 100
        elif sys.platform.startswith("linux"):
            match = re.search(r"^MemAvailable:\s*(\d+) kB$", (PROC / "meminfo").read_text(encoding="ascii"), re.M)
            if match:
                return int(match[1]) * 1024
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None


def pressure() -> float:
    """Linux PSI: percent of the last ten seconds all active tasks stalled on memory."""
    if sys.platform.startswith("linux"):
        try:
            text = (PROC / "pressure/memory").read_text(encoding="ascii")
            full = re.search(r"^full avg10=(\d+(?:\.\d+)?)\s", text, re.M)
            if full and float(full[1]) <= 100:
                return float(full[1])
        except (OSError, ValueError):
            pass
    return 0


def shortage() -> str | None:
    free = available()
    if free is None or free >= 2 * MINIMUM * MIB:
        return None
    stalled = pressure()
    limit = MINIMUM * (2 if stalled >= 10 else 1)
    if free >= limit * MIB:
        return None
    why = f" with memory stalls at {stalled:.1f}%" if stalled >= 10 else ""
    return f"{free // MIB} MiB available, {limit} MiB needed{why}. Close some apps."


if __name__ == "__main__":
    sys.exit(75 if shortage() else 0)
