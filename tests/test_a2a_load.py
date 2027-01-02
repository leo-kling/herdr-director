"""The same local measure for an answer and the Discord dot."""
import json
import runpy
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

BIN = Path(__file__).resolve().parents[1] / "mods/director/bin"
api = SimpleNamespace(**runpy.run_path(str(BIN / "director-a2a")))


@pytest.fixture
def load():
    return api.connect.load("../a2a/load.py")


@pytest.mark.parametrize("state, since, waiting, expected", [
    ("idle", 0, 3, "free"), ("working", 59, 0, "free"), ("working", 60, 0, "busy"),
    ("working", 1, 1, "busy"), ("working", 900, 2, "busy"), ("working", 901, 0, "very_busy"),
    ("working", 10, 3, "very_busy"),
])
def test_level(load, state, since, waiting, expected):
    assert load.level(dict(state=state, since=since, waiting=waiting)) == expected


def test_local_snapshot(load, tmp_path, monkeypatch):
    store = api.Store(tmp_path / "data", str(tmp_path / "acme-shop"))
    store.path.mkdir(parents=True)
    path = store.path / f"{store.name}.load.json"
    monkeypatch.setattr(time, "time", lambda: 2000)
    item = dict(state="new", read=1, messages=[{"n": 2}, {"n": 3}], connection="one")
    saved = {"connections": [dict(id="one", enabled=True, channels=["room"])],
             "items": dict(a=item, b=dict(item, read=3), c=dict(item, giving=True),
                           d=dict(item, connection="off"), e=dict(item, state="draft"))}
    for state in ("idle", "working", "stopped"):
        path.write_text(json.dumps(dict(state=state, started=1000, at=1999)))
        assert load.facts(api, store, saved) == dict(state=state, since=1000 if state == "working" else 0, waiting=1)
    for bad in ("{}", "[", "[]", "x" * 2048, '{"at":1000,"started":5,"state":"working"}'):
        path.write_text(bad)
        assert load.facts(api, store, saved) == dict(state="unknown", since=0, waiting=1)
    path.unlink()
    assert load.facts(api, store, {}) == dict(state="unknown", since=0, waiting=0)
