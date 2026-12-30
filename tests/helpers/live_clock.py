"""a2a/live.py with the short clock of the tests: LIVE_CLOCK is {"LEASE": 1, …}. The rest of the arguments are its own."""
import json
import os
import runpy
import sys
from pathlib import Path

MOD = Path(__file__).resolve().parents[2] / "mods/director"
live = runpy.run_path(str(MOD / "cached.py"))["load"](str(MOD / "a2a/live.py"))
vars(live).update({name: tuple(value) if isinstance(value, list) else value for name, value in json.loads(os.environ["LIVE_CLOCK"]).items()})
sys.exit(live.main(sys.argv[1:]))
