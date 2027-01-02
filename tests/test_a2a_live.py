"""Tests of a2a/live.py, which shows a Discord bot as online, against a stand-in Gateway on loopback."""
import json
import os
import runpy
import signal
import ssl
import stat
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

HELPERS = Path(__file__).resolve().parent / "helpers"
sys.path.insert(0, str(HELPERS))
sys.path.insert(0, str(HELPERS.parent / "acp"))
from gateway import BOT, SESSION, TOKEN, Gateway, Socket  # noqa: E402
from registry import certificate  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
BIN = REPO / "mods/director/bin"
KEY = "a" * 64
CLOCK = {"LEASE": 8, "LOOK": 0.05, "ANSWER": 2, "LONGEST": 0.05, "STEADY": 60, "GAP": 0, "BEAT": [0.01, 300], "SPACE": 0.01}
A2A = SimpleNamespace(**runpy.run_path(str(BIN / "director-a2a")))


def wait(true, seconds=8):
    limit = time.monotonic() + seconds
    while time.monotonic() < limit:
        if found := true():
            return found
        time.sleep(0.01)
    raise AssertionError("it did not happen in time")


@pytest.fixture
def gateway():
    made = Gateway()
    yield made
    made.stop()


@pytest.fixture
def live(monkeypatch):
    module = A2A.connect.load("../a2a/live.py")
    for name, value in CLOCK.items():
        monkeypatch.setattr(module, name, tuple(value) if isinstance(value, list) else value)
    return module


# ---------------------------------------------------------------- the session


class Run:
    """The process of a bot, in this one, until it ends."""

    def __init__(self, live, gateway, data):
        self.live, self.gateway, self.data = live, gateway, data
        live.home(data).mkdir(parents=True)
        self.lease = live.home(data) / f"{BOT}.{KEY}.lease"
        self.lease.touch()
        self.waits, self.states = [], []

    def __call__(self, *plan, token=TOKEN, url=None):
        """Each connection does one thing of the plan. After the last one nobody asks for the bot any more."""
        self.gateway.plan = [*plan, self.leave]
        self.made = self.live.Live(self.data, BOT, token, url or self.gateway.url)
        real, say = self.made.pause, self.made.say
        self.made.pause = lambda seconds: (self.waits.append(seconds), real(min(seconds, 0.02)))[1]

        def said(state, *args, **more):
            self.states.append(state)
            say(state, *args, **more)
        self.made.say = said

        def late(*_):
            raise self.live.Cut("no answer in time")
        before = signal.signal(signal.SIGALRM, late)
        try:
            self.made.run()
        except self.live.End as end:
            for text in (self.live.home(self.data) / f"{BOT}.json").read_text(), str(end):
                assert TOKEN not in text
            return end.why
        finally:
            signal.signal(signal.SIGALRM, before)

    def leave(self, socket):
        socket.welcome()
        self.lease.unlink()
        while socket.hear():
            socket.say(11)


@pytest.fixture
def run(live, gateway, tmp_path):
    return Run(live, gateway, tmp_path / "data")


def test_the_bot_comes_online_and_leaves_with_the_code_that_ends_the_session(run, gateway):
    assert run() == "closed"
    (asked,) = gateway.sent(2)
    assert asked["intents"] == 0, "no message is received here"
    assert asked["token"] == TOKEN and asked["presence"]["status"] == "online" and "online" in run.states
    assert gateway.closed == [1000], "any other code would leave the green dot for minutes"


def snapshot(run, age, waiting=0, key=KEY):
    path = run.data / "a2a" / f"{key}.load.json"
    now = int(time.time())
    path.write_text(json.dumps(dict(state="working", started=now - age, at=now, waiting=waiting)))
    return path


def test_the_dot_waits_twenty_seconds_and_skips_short_turns(run, live, monkeypatch):
    monkeypatch.setattr(live, "LEASE", 120)
    bot = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    clock = SimpleNamespace(monotonic=lambda: now, time=time.time)
    monkeypatch.setattr(live, "time", clock)
    now, sent = 100, []
    wire = SimpleNamespace(send=lambda body: sent.append((now, json.loads(body))))
    bot.look()
    bot.introduce(wire)
    bot.up = now

    def look(at):
        nonlocal now
        now = at
        bot.look()
        bot.update_presence(wire)

    snapshot(run, 61)
    look(105)
    look(124)
    snapshot(run, 1)
    look(125)
    snapshot(run, 1, waiting=3)
    look(130)
    look(149)
    look(150)
    look(175)
    snapshot(run, 1)
    look(180)
    look(200)
    assert [(at, packet["op"], packet["d"].get("status")) for at, packet in sent] == [
        (100, 2, None), (150, 3, "dnd"), (200, 3, "online")]
    assert sent[-1][1]["d"]["activities"] == []


def test_resuming_cannot_send_two_updates_within_fifteen_seconds(run, live, monkeypatch):
    bot = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    now, sent = 100, []
    monkeypatch.setattr(live, "time", SimpleNamespace(monotonic=lambda: now, time=time.time))
    wire = SimpleNamespace(send=lambda body: sent.append((now, json.loads(body)["op"])))
    bot.look()
    bot.introduce(wire)
    bot.up = now
    snapshot(run, 100)
    bot.update_presence(wire, resumed=True)
    now += 1
    snapshot(run, 930)
    bot.update_presence(wire, resumed=True)
    now += 14
    bot.update_presence(wire)
    assert sent == [(100, 2), (100, 3), (115, 3)]


@pytest.mark.parametrize("resume", [True, False])
def test_the_dot_is_current_immediately_after_reconnection(run, gateway, resume):
    def cut(socket):
        socket.welcome()
        snapshot(run, 920)
        socket.close(4000 if resume else 4007)

    def back(socket):
        socket.welcome()
        socket.sock.settimeout(0.7)
        while resume and (said := socket.hear()) and said["op"] == 1:
            socket.say(11)
        socket.close(4004)
    run(cut, back)
    if resume:
        assert len(gateway.sent(6)) == 1
        assert [p["status"] for p in gateway.sent(3)] == ["dnd"]
    else:
        assert [p["presence"]["status"] for p in gateway.sent(2)] == ["online", "dnd"]


def test_one_bot_shows_the_busiest_open_project_and_clears_the_line(world, monkeypatch):
    monkeypatch.setenv("LIVE_CLOCK", json.dumps({**CLOCK, "HOLD": 0.1, "UPDATE_GAP": 0.1}))
    shop, other = world.project(), world.project("other")
    now = int(time.time())
    shop.scan(dict(state="working", started=now - 100))
    world.keep(shop)
    wait(lambda: world.state() == "online")
    other.scan(dict(state="working", started=now - 930))
    world.keep(other)

    def updates():
        return [p["status"] for p in world.gateway.sent(3)]
    wait(lambda: updates() == ["dnd"], 2)
    other.lease.unlink()
    wait(lambda: updates() == ["dnd", "idle"], 2)
    shop.scan(dict(state="idle", started=0))
    wait(lambda: updates() == ["dnd", "idle", "online"], 2)
    assert len(world.started) == 1 and not world.gateway.sent(3)[-1]["activities"]


def test_old_broken_or_linked_load_file_cannot_set_the_dot(run, live):
    bot = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    path = snapshot(run, 920)
    bot.look()
    assert bot.busiest() == "very_busy"
    private = path.with_suffix(".other")
    path.rename(private)
    assert bot.busiest() == "free"
    path.symlink_to(private)
    assert bot.busiest() == "free"
    path.unlink()
    for bad in ("[", "[]", json.dumps(dict(state="working", started=1, at=int(time.time()) - 80, waiting=5)),
                json.dumps(dict(state="working", started=1, at=int(time.time()), waiting="private"))):
        path.write_text(bad)
        assert bot.busiest() == "free"
    snapshot(run, 930)
    os.utime(run.lease, (1, 1))
    bot.next_look = 0
    bot.look()
    assert bot.busiest() == "free"


def test_heartbeats_follow_the_clock_of_the_service_with_the_last_number(run, gateway):
    gateway.every, seen = 50, []

    def beats(socket):
        socket.welcome()
        socket.say(0, {}, s=7, t="SOMETHING_NEW")
        for _ in range(4):
            assert socket.hear()["op"] == 1
            socket.say(11)
        socket.say(1)  # it can ask for one at once
        socket.hear()
        seen.extend(gateway.sent(1))
        socket.close(4000)
    run(beats)
    assert len(seen) == 5 and seen[1:] == [7] * 4


def test_a_heartbeat_without_an_answer_cuts_and_goes_on_with_the_session(run, gateway):
    gateway.every = 50

    def silent(socket):
        socket.welcome()
        while socket.hear():
            pass
        assert len(gateway.sent(1)) == 1
        gateway.every = 40000
    assert run(silent) == "closed"
    assert gateway.closed == [4000, 1000]
    assert gateway.sent(6) == [{"token": TOKEN, "session_id": SESSION, "seq": 1}] and len(gateway.sent(2)) == 1
    assert gateway.asked == 1, "a session goes on without a new start"


@pytest.mark.parametrize("end", ["reconnect", "resumable", "cut", "gone", 4000, 4001, 4002, 4005, 4008, 1001])
def test_what_can_go_on_goes_on(run, gateway, end):
    def over(socket):
        socket.welcome()
        if end == "reconnect":
            socket.say(7)
        elif end == "resumable":
            socket.say(9, True)
        elif end == "gone":
            socket.frame(b"", 8)
        elif end != "cut":
            socket.close(end)
    run(over)
    assert (len(gateway.sent(2)), len(gateway.sent(6))) == (1, 1)


@pytest.mark.parametrize("end", ["invalid", 4003, 4007, 4009])
def test_what_cannot_go_on_starts_again(run, gateway, end):
    def over(socket):
        socket.welcome()
        socket.say(9, False) if end == "invalid" else socket.close(end)
    run(over)
    assert (len(gateway.sent(2)), len(gateway.sent(6))) == (2, 0)


@pytest.mark.parametrize("code, why", [(4004, "token"), (4010, "refused"), (4011, "refused"), (4012, "refused"), (4013, "intents"), (4014, "intents")])
def test_a_refusal_that_will_not_change_is_not_tried_again(run, gateway, live, code, why):
    def refuse(socket):
        socket.hello()
        socket.hear()
        socket.close(code)
    with pytest.raises(live.End) as end:
        run.gateway.plan = [refuse]
        live.Live(run.data, BOT, TOKEN, gateway.url).run()
    assert end.value.why == why and end.value.until > time.time() + 80000 and len(gateway.sent(2)) == 1


BAD = {
    "too large": lambda s: s.raw(b"\x81\x7f" + (1 << 40).to_bytes(8, "big")),
    "too large in parts": lambda s: [s.frame(b" " * 65000, 1 if n == 0 else 0, last=False) for n in range(20)],
    "masked": lambda s: s.raw(b"\x81\x81aaaab"), "compressed": lambda s: s.raw(b"\xc1\x01a"), "binary": lambda s: s.frame(b"{}", 2),
    "a part of nothing": lambda s: s.frame(b"{}", 0), "not text": lambda s: s.frame(b"\xff\xff"), "a long ping": lambda s: s.raw(b"\x89\x7e\x00\x80"),
    "not JSON": lambda s: s.frame(b"{"), "a list": lambda s: s.frame(b"[]"), "deep": lambda s: s.frame(b"[" * 60000)}


@pytest.mark.parametrize("name", BAD)
def test_what_cannot_be_read_ends_the_connection_only(run, gateway, name):
    def bad(socket):
        socket.welcome()
        BAD[name](socket)
        while socket.hear():
            pass
    assert run(bad) == "closed"
    assert gateway.closed[-1] == 1000 and len(gateway.sent(6)) == 1


@pytest.mark.parametrize("hello", [{"op": 10, "d": {"heartbeat_interval": 0}}, {"op": 10, "d": {"heartbeat_interval": "x"}}, {"op": 10, "d": {"heartbeat_interval": True}},
                                   {"op": 10}, {"op": 0, "d": []}])
def test_a_greeting_that_makes_no_sense_never_gets_the_token(run, gateway, hello):
    def greet(socket):
        socket.frame(json.dumps(hello).encode())
        assert socket.hear() is None
    run(greet)
    assert len(gateway.sent(2)) == 1


def test_a_message_in_parts_with_a_ping_between_is_read(run, gateway):
    gateway.every = 50

    def parts(socket):
        socket.hello()
        socket.hear()
        whole = json.dumps({"op": 0, "s": 1, "t": "READY", "d": {"user": {"id": BOT}, "session_id": SESSION, "resume_gateway_url": gateway.wss, "é": 1}}, ensure_ascii=False).encode()
        socket.frame(whole[:-5], last=False)
        socket.frame(b"still there?", 9)
        socket.frame(whole[-5:], 0)
        while not gateway.pongs:
            socket.hear()
        socket.close(4000)
    run(parts)
    assert gateway.pongs == [b"still there?"] and len(gateway.sent(6)) == 1


@pytest.mark.parametrize("url", ["wss://gateway.discord.gg", "ws://example.com:80", "ws://127.0.0.1:9/elsewhere", 7, None])
def test_the_token_goes_nowhere_else(run, gateway, url):
    """A resume address, or the one of /gateway/bot."""
    gateway.rest = [(200, {}, {"url": url, "session_start_limit": gateway.limit})]
    run(lambda socket: (socket.welcome(resume_gateway_url=url), socket.hear()))
    assert not gateway.sent(6) and len(gateway.sent(2)) == 2


def test_only_the_addresses_of_discord_are_used(live):
    assert live.place("wss://gateway-us-east1-b.discord.gg", False) == ("gateway-us-east1-b.discord.gg", 443)
    for url in ("ws://gateway.discord.gg", "wss://evildiscord.gg", "wss://discord.gg.example.com", "wss://discord.gg@example.com", "wss://gateway.discord.gg:99",
                "wss://127.0.0.1:443", "wss://gateway.discord.gg/?x", "wss://gateway.discord.gg\n"):
        with pytest.raises(live.Cut):
            live.place(url, False)


@pytest.mark.parametrize("known", [True, False])
def test_the_certificate_is_verified(live, monkeypatch, known):
    """The real path with TLS, on this machine: a server that nobody vouches for never gets a word."""
    cert, key = certificate()
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key)
    gateway = Gateway(tls=server)
    if known:
        monkeypatch.setenv("SSL_CERT_FILE", str(cert))
    try:
        port = gateway.server.server_port
        if not known:
            with pytest.raises(live.Cut, match="certificate"):
                live.Wire("127.0.0.1", port, live.Live.trusted(), "x")
            assert gateway.opened == 0
            return
        wire = live.Wire("127.0.0.1", port, live.Live.trusted(), "x")
        assert json.loads(wire.receive(2))["op"] == 10 and wire.receive(0.05) is None
        wire.close(1000)
        assert wait(lambda: gateway.closed) == [1000]
    finally:
        gateway.stop()


def test_another_bot_is_not_shown_in_its_place(run, gateway):
    assert run(lambda socket: (socket.welcome(user={"id": "900000000000000009"}), socket.hear())) == "other_bot"
    assert gateway.closed == [1000] and "online" not in run.states


@pytest.mark.parametrize("answer", ["HTTP/1.1 503 Busy\r\n\r\n", "HTTP/1.1 101 Fine\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: no\r\n\r\n",
                                    "hello\r\n\r\n", "x" * 20000])
def test_a_door_that_does_not_open_is_tried_again(run, gateway, answer):
    gateway.answer = answer

    def shut(socket):
        gateway.answer = None
    assert run(shut) == "closed" and len(gateway.sent(2)) == 1


def test_a_network_that_is_down_waits_longer_each_time_with_chance(run, gateway, live, monkeypatch):
    monkeypatch.setattr(live, "LONGEST", 300)
    gateway.rest = [(500, {}, {})] * 10 + [(429, {"Retry-After": "900"}, {})]
    run()
    waits = run.waits[1:12]
    assert all(min(300, 2 ** n) / 2 <= wait <= min(300, 2 ** n) for n, wait in enumerate(waits[:10], 1)), waits
    assert waits[10] == 900 and len(gateway.sent(2)) == 1
    assert len({round(wait / min(300, 2 ** n), 3) for n, wait in enumerate(waits[:10], 1)}) > 1


def test_nobody_answers_there(run, gateway):
    closed = Gateway()
    closed.stop()
    gateway.rest = [(200, {}, {"url": closed.wss, "session_start_limit": gateway.limit})]
    assert run() == "closed" and "connecting" in run.states


def test_a_door_that_says_nothing_has_a_limit(run, gateway, live, monkeypatch):
    monkeypatch.setattr(live, "ANSWER", 0.15)
    assert run(lambda socket: socket.hear(), lambda socket: (socket.hello(), socket.hear(), socket.hear())) == "closed"
    assert gateway.closed[:1] == [4000]


# ---------------------------------------------------------------- 1000 starts a day


def test_a_service_that_always_ends_it_cannot_use_up_the_day(run, gateway, live, monkeypatch):
    monkeypatch.setattr(live, "STARTS", 5)

    def over(socket):
        socket.welcome()
        socket.say(9, False)
    assert run(*[over] * 9) == "limit" and len(gateway.sent(2)) == 5
    # Another process goes on with the same count.
    assert run(*[over] * 9) == "limit" and len(gateway.sent(2)) == 5


def test_the_starts_of_other_programs_count_too(run, gateway):
    gateway.limit["remaining"] = 100
    assert run() == "limit" and not gateway.sent(2)
    assert run.live.read(run.data, BOT)["starts"] == []


def test_a_token_refused_before_the_connection_uses_no_start(run, gateway):
    gateway.rest = [(401, {}, {"message": "401: Unauthorized"})]
    assert run() == "token" and gateway.opened == 0


def test_starts_are_apart(run, gateway, live, monkeypatch):
    monkeypatch.setattr(live, "GAP", 5.5)
    run(lambda socket: (socket.welcome(), socket.say(9, False)))
    assert any(5 < wait <= 5.5 for wait in run.waits)


# ---------------------------------------------------------------- the lease and the process


class Project:
    """A project with one Discord connection whose bot is known, and `director-watch` as Director runs it."""

    def __init__(self, tmp, name="acme-shop", data=None):
        self.root, self.data = (tmp / name).resolve(), data or tmp / "app/data/director"
        self.root.mkdir()
        self.data.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        self.token(TOKEN)
        self.store = A2A.Store(self.data, str(self.root))
        self.edit(lambda saved: saved["connections"].append({
            "id": "team", "provider": "discord", "name": "Team", "enabled": True, "token_env": "DISCORD_BOT_TOKEN", "token_in": "env_file", "channels": [],
            "listen": "mentions", "people": "listed", "allowed": [], "rights": {}, "limits": {}, "every": 300, "key": "k" * 12, "bot": {"id": BOT, "name": "acme-helper"}}))

    def token(self, value):
        (self.root / ".env").write_text(f"DISCORD_BOT_TOKEN={value}\n")

    def edit(self, change, quiet=False):
        with self.store.edit(quiet=quiet) as box:
            change(box.data)
            box.save()
            A2A.schedule(self.store, box)

    def turn(self, on):
        self.edit(lambda saved: saved["connections"][0].update(enabled=on))

    def scan(self, lead=None):
        extra = ["--lead", json.dumps(lead)] if lead is not None else []
        done = subprocess.run([sys.executable, BIN / "director-watch", "scan", "--root", self.root, "--data", self.data, "--devs", "[]", *extra],
                              capture_output=True, text=True, check=False)
        assert done.returncode == 0, done.stderr
        return json.loads(done.stdout)

    @property
    def box(self):
        return self.data / "a2a" / f"{self.store.name}.live.json"

    @property
    def lease(self):
        return self.data / "a2a/live" / f"{BOT}.{self.store.name}.lease"


@pytest.fixture
def world(live, gateway, tmp_path, monkeypatch):
    """Processes as Director starts them, with a short clock. None is left at the end."""
    monkeypatch.setenv("DIRECTOR_A2A_DISCORD_URL", gateway.url)
    monkeypatch.setenv("DIRECTOR_SECRETS", "file")
    monkeypatch.setenv("LIVE_CLOCK", json.dumps(CLOCK))
    started, real = [], subprocess.Popen

    def popen(*args, **kwargs):
        started.append(real(*args, **kwargs))
        return started[-1]
    monkeypatch.setattr(live, "subprocess", SimpleNamespace(Popen=popen, PIPE=subprocess.PIPE, DEVNULL=subprocess.DEVNULL))
    monkeypatch.setattr(live, "command", lambda: [sys.executable, str(HELPERS / "live_clock.py")])
    data = tmp_path / "app/data/director"

    def state():
        return (live.status(data, BOT) or {}).get("state")
    made = SimpleNamespace(gateway=gateway, live=live, started=started, data=data, state=state, project=lambda name="acme-shop": Project(tmp_path, name, data),
                           keep=lambda project, enabled=True: live.keep(A2A, project.store, enabled))
    yield made
    for process in started:
        if process.poll() is None:
            process.kill()
        process.wait(5)
    for path in data.rglob("*"):
        assert not path.is_file() or TOKEN not in path.read_text(), path


def test_it_starts_once_whatever_the_number_of_windows(world):
    shop = world.project()
    assert world.keep(shop) == {"bots": {BOT: "waiting"}}
    wait(lambda: world.state() == "online")
    for _ in range(3):
        assert world.keep(shop) == {"bots": {BOT: "running"}}
    assert len(world.started) == 1 and len(world.gateway.sent(2)) == 1
    for path in [*(world.data / "a2a/live").iterdir(), shop.box]:
        assert stat.S_IMODE(path.stat().st_mode) == 0o600, path


def test_it_ends_with_its_lease(world, monkeypatch):
    monkeypatch.setenv("LIVE_CLOCK", json.dumps({**CLOCK, "LEASE": 0.5}))
    shop = world.project()
    world.keep(shop)
    wait(lambda: world.state() == "online")
    # Director is gone, or crashed: nothing tells the process.
    assert world.started[0].wait(5) == 0
    assert world.gateway.closed == [1000]
    assert world.live.status(world.data, BOT)["why"] == "closed" and not shop.lease.exists()


def test_a_lease_that_is_renewed_goes_on(world, monkeypatch):
    monkeypatch.setenv("LIVE_CLOCK", json.dumps({**CLOCK, "LEASE": 1}))
    shop = world.project()
    world.keep(shop)
    wait(lambda: world.state() == "online")
    until = time.monotonic() + 1.5
    while time.monotonic() < until:
        os.utime(shop.lease)
        time.sleep(0.1)
    assert world.started[0].poll() is None and len(world.gateway.sent(2)) == 1


def test_two_windows_at_the_same_moment_make_one_connection(world):
    shop = world.project()
    world.keep(shop)
    for _ in range(3):
        world.live.start(world.data, BOT, TOKEN)
    wait(lambda: world.state() == "online" and sum(p.poll() is None for p in world.started) == 1)
    assert len(world.gateway.sent(2)) == 1


def test_a_connection_turned_off_goes_offline_and_comes_back(world):
    shop = world.project()
    world.keep(shop)
    wait(lambda: world.state() == "online")
    shop.turn(False)
    assert world.keep(shop) == {"bots": {}}
    assert world.started[0].wait(5) == 0, "before the end of its lease"
    assert world.gateway.closed == [1000]
    shop.turn(True)
    world.keep(shop)
    wait(lambda: world.state() == "online")


def test_a_bot_of_two_projects_stays_while_one_of_them_wants_it(world):
    shop, blog = world.project(), world.project("acme-blog")
    world.keep(shop)
    world.keep(blog)
    wait(lambda: world.state() == "online" and sum(p.poll() is None for p in world.started) == 1)
    first = next(p for p in world.started if p.poll() is None)
    shop.turn(False)
    world.keep(shop)
    time.sleep(0.3)
    assert first.poll() is None and world.state() == "online"
    world.keep(blog, enabled=False)  # Wake on events is off there: no message is read
    assert first.wait(5) == 0


def test_a_process_that_was_killed_is_started_again(world):
    shop = world.project()
    world.keep(shop)
    wait(lambda: world.state() == "online")
    world.started[0].kill()
    world.started[0].wait(5)
    assert not world.live.running(world.data, BOT)
    world.keep(shop)
    wait(lambda: len(world.gateway.sent(2)) == 2)
    assert len(world.live.read(world.data, BOT)["starts"]) == 2, "the count of the day goes on"


def test_a_process_that_keeps_crashing_waits_longer(live, tmp_path):
    live.home(tmp_path).mkdir(parents=True)
    firsts = []
    for _ in range(4):
        made = live.Live(tmp_path, BOT, TOKEN, "http://127.0.0.1:9")
        firsts.append(made.fails)
        made.say("connecting")  # and killed there
    assert firsts == [0, 1, 2, 3]


def test_an_update_of_director_ends_the_old_code(run, live, monkeypatch):
    versions = iter([(1,), (1,)])
    monkeypatch.setattr(live.Live, "version", staticmethod(lambda: next(versions, (2,))))
    assert run(Socket.serve) == "updated"


def test_a_process_that_is_asked_to_end_says_goodbye(world):
    world.keep(world.project())
    wait(lambda: world.state() == "online")
    world.started[0].terminate()
    assert world.started[0].wait(5) == 0 and world.gateway.closed == [1000]


def test_a_refused_token_waits_for_another_one_or_for_the_user(world):
    shop = world.project()
    refuse = lambda socket: (socket.hello(), socket.hear(), socket.close(4004))  # noqa: E731
    world.gateway.plan = [refuse, refuse]
    world.keep(shop)
    wait(lambda: world.state() == "stopped")
    world.started[0].wait(5)
    world.keep(shop)
    assert len(world.started) == 1 and json.loads(shop.box.read_text())["bots"][BOT]["again"] > time.time() + 80000
    shop.edit(lambda saved: saved["connections"][0].update(name="Shop"))  # the user changed the connection: once more
    world.keep(shop)
    world.started[-1].wait(5)
    world.keep(shop)
    assert len(world.started) == 2


def test_a_token_replaced_by_hand_takes_over(world, monkeypatch):
    shop, blog = world.project(), world.project("acme-blog")
    world.keep(shop)
    wait(lambda: world.state() == "online")
    world.keep(blog)
    monkeypatch.setattr(sys.modules["gateway"], "TOKEN", "another-discord-token")
    shop.token("another-discord-token")
    world.keep(shop)
    wait(lambda: len(world.gateway.sent(2)) == 2 and world.state() == "online")
    assert world.gateway.sent(2)[1]["token"] == "another-discord-token" and world.started[0].wait(5) == 0
    world.keep(blog)  # it still has the token from before
    time.sleep(0.2)
    assert world.started[1].poll() is None and len(world.started) == 2


def test_the_day_s_limit_holds_whatever_the_user_changes(world):
    shop = world.project()
    world.gateway.limit["remaining"] = 3
    world.keep(shop)
    wait(lambda: world.state() == "stopped")
    world.started[0].wait(5)
    shop.edit(lambda saved: saved["connections"][0].update(name="Shop"))
    world.keep(shop)
    assert len(world.started) == 1 and not world.gateway.sent(2)


@pytest.mark.parametrize("change", [{"provider": "slack"}, {"enabled": False}, {"bot": None}, {"proved": None}, {"stopped": "abc"}, {"bot": {"id": "../x"}}])
def test_only_a_discord_bot_whose_token_was_accepted_is_shown(world, change):
    shop = world.project()
    shop.edit(lambda saved: saved["connections"][0].update(change))
    assert world.keep(shop) == {"bots": {}} and not world.started


def test_a_missing_token_starts_nothing_and_says_so_without_it(world):
    shop = world.project()
    (shop.root / ".env").write_text("DISCORD_BOT_TOKEN=not a token\n")
    done = world.keep(shop)
    assert done["bots"] == {} and "does not look like" in done["trouble"][0] and "not a token" not in done["trouble"][0]
    (shop.root / ".env").unlink()
    assert world.keep(shop) == {"bots": {}} and not world.started


def test_the_token_is_in_no_argument_and_no_variable(world):
    world.keep(world.project())
    wait(lambda: world.state() == "online")
    assert TOKEN not in " ".join(world.started[0].args) and TOKEN not in json.dumps(dict(os.environ))
    said = subprocess.run(["ps", "-ww", "-o", "command=", "-p", str(world.started[0].pid)], capture_output=True, text=True, check=False).stdout
    assert BOT in said and TOKEN not in said


def test_an_error_nobody_expected_is_kept_by_its_name_only(live, gateway, tmp_path, monkeypatch):
    data = tmp_path / "data"
    live.home(data).mkdir(parents=True)
    (live.home(data) / f"{BOT}.{KEY}.lease").touch()

    def broken(self):
        raise RuntimeError(f"Bot {TOKEN}")
    monkeypatch.setattr(live.Live, "connection", broken)
    monkeypatch.setattr(live.signal, "signal", lambda *_: None)
    monkeypatch.setattr(sys, "stdin", SimpleNamespace(buffer=SimpleNamespace(read=lambda _: TOKEN.encode())))
    monkeypatch.setenv("DIRECTOR_A2A_DISCORD_URL", gateway.url)
    assert live.main(["--data", str(data), "--bot", BOT]) == 1
    assert live.status(data, BOT)["text"] == "Director stopped on an error (RuntimeError)."
    assert TOKEN not in (live.home(data) / f"{BOT}.json").read_text()


@pytest.mark.parametrize("args", [[], ["--data", "/x", "--bot", "../x"], ["--bot", BOT, "--data", "/x"]])
def test_only_director_watch_starts_it(args):
    done = subprocess.run([sys.executable, str(REPO / "mods/director/a2a/live.py"), *args], capture_output=True, text=True, input="", check=False)
    assert done.returncode == 1 and "Only `director-watch live`" in done.stderr


@pytest.mark.parametrize("url", ["https://example.com", "http://example.com:80", "http://127.0.0.1:1@example.com"])
def test_a_test_never_reaches_another_address(tmp_path, url):
    done = subprocess.run([sys.executable, str(REPO / "mods/director/a2a/live.py"), "--data", str(tmp_path), "--bot", BOT], text=True,
                          input=TOKEN, env={**os.environ, "DIRECTOR_A2A_DISCORD_URL": url}, capture_output=True, check=False)
    assert done.returncode == 2 and not list(tmp_path.iterdir())


def test_an_old_state_is_not_shown_as_online(live, tmp_path):
    live.home(tmp_path).mkdir(parents=True)
    assert live.status(tmp_path, BOT) is None
    made = live.Live(tmp_path, BOT, TOKEN, "http://127.0.0.1:9")
    made.say("online", lasts=-5)
    assert live.status(tmp_path, BOT)["state"] == "stopped" and live.status(tmp_path, BOT)["why"] == "ended"
    for text in ("", "[]", "{", '{"version": 1}', '{"version": 1, "state": "online", "since": "x"}'):
        (live.home(tmp_path) / f"{BOT}.json").write_text(text)
        assert live.read(tmp_path, BOT) == {}


# ---------------------------------------------------------------- the scan


@pytest.mark.parametrize("age, status, text", [
    (90, "idle", "Busy, answers take longer"), (910, "dnd", "Very busy, answers take a while"),
])
def test_the_scan_sets_the_initial_presence(world, age, status, text):
    shop = world.project()
    shop.scan(dict(state="working", started=int(time.time()) - age, msg="private"))
    path = shop.store.path / f"{shop.store.name}.load.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600 and "private" not in path.read_text()
    load = A2A.connect.load("../a2a/load.py")
    assert load.facts(A2A, shop.store, shop.store.read())["since"] >= age
    world.keep(shop)
    wait(lambda: world.state() == "online")
    presence = world.gateway.sent(2)[0]["presence"]
    assert presence["status"] == status and presence["afk"] is False
    assert presence["activities"] == [{"type": 4, "name": "Custom Status", "state": text}]
    assert (isinstance(presence["since"], int) if status == "idle" else presence["since"] is None)
    shop.scan()  # a tab from before the update
    assert load.facts(A2A, shop.store, shop.store.read())["state"] == "unknown"


def test_the_scan_asks_for_a_look_only_when_something_changed(world):
    shop = world.project()
    assert shop.scan()["live_due"], "never looked"
    world.keep(shop)
    wait(lambda: world.state() == "online")
    os.utime(shop.lease, (1, 1))
    assert "live_due" not in shop.scan()
    assert shop.lease.stat().st_mtime > 1, "a scan renews the lease"
    for change in (lambda: shop.turn(True) or shop.edit(lambda saved: saved.update(names=["X"])), lambda: shop.token(TOKEN + "x"), shop.lease.unlink,
                   lambda: shop.box.write_text("{"), shop.box.unlink):
        change()
        assert shop.scan()["live_due"]
        shop.token(TOKEN)
        world.keep(shop)
        assert "live_due" not in shop.scan()


def test_the_scan_sees_a_process_that_ended(world):
    shop = world.project()
    world.keep(shop)
    wait(lambda: world.state() == "online")
    world.started[0].kill()
    world.started[0].wait(5)
    assert "live_due" not in shop.scan(), "it leaves the time to start"
    box = json.loads(shop.box.read_text())
    box["bots"][BOT]["again"] = 0
    shop.box.write_text(json.dumps(box))
    assert shop.scan()["live_due"]


def test_a_scan_at_rest_renews_the_lease_too(world):
    shop = world.project()
    world.keep(shop)
    wait(lambda: world.state() == "online")
    past = time.time() - 60
    quiet = world.data / "events" / f"{shop.store.name}.quiet"
    for path in (shop.data / "a2a" / f"{shop.store.name}.json", shop.root / ".env"):
        os.utime(path, (past, past))
    world.keep(shop)
    for _ in range(2):  # what a scan writes itself is too recent to rely on
        for path in world.data.rglob("*"):
            if path.suffix != ".lease":
                os.utime(path, (past, past))
        for path in (shop.root, *shop.root.rglob("*")):
            os.utime(path, (past, past))
        shop.scan()
    saved = json.loads(quiet.read_text())
    assert saved["leases"] == [str(shop.lease)]
    quiet.write_text(json.dumps({**saved, "answer": {"pending": 99}}))
    os.utime(shop.lease, (1, 1))
    assert shop.scan() == {"pending": 99} and shop.lease.stat().st_mtime > 1
    shop.lease.unlink()
    assert shop.scan()["live_due"], "without its lease a scan does the whole work"


def test_a_project_without_a_connection_pays_nothing(world, tmp_path):
    root = tmp_path / "plain"
    root.mkdir()
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    args = [sys.executable, BIN / "director-watch"], ["--root", root, "--data", world.data]
    world.data.mkdir(parents=True)
    said = subprocess.run([*args[0], "scan", *args[1], "--devs", "[]"], capture_output=True, text=True, check=True).stdout
    assert "live_due" not in json.loads(said)
    assert json.loads(subprocess.run([*args[0], "live", *args[1]], capture_output=True, text=True, check=True).stdout) == {"bots": {}}
    assert not (world.data / "a2a").exists()


def test_director_watch_live_starts_the_real_process(world):
    """The command itself, with its own clock. A signal ends the process, since its lease lasts a minute."""
    shop = world.project()
    done = subprocess.run([sys.executable, BIN / "director-watch", "live", "--root", shop.root, "--data", shop.data], capture_output=True, text=True, check=False)
    assert done.returncode == 0 and json.loads(done.stdout)["bots"].keys() == {BOT}, done.stderr
    found = wait(lambda: subprocess.run(["pgrep", "-f", f"live.py --data {shop.data} --bot"], capture_output=True, text=True, check=False).stdout.split())
    try:
        wait(lambda: world.state() == "online")
    finally:
        for pid in found:
            os.kill(int(pid), signal.SIGTERM)
    wait(lambda: not world.live.running(world.data, BOT))
    assert world.gateway.closed == [1000]


def test_a_clock_rollback_keeps_the_daily_stop(run, live, monkeypatch):
    now = int(time.time())
    bot = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    bot.starts = [now - 10] * live.STARTS
    bot.say("stopped", "limit", next_at=now + live.DAY)
    now -= 120
    monkeypatch.setattr(time, "time", lambda: now)
    monkeypatch.setattr(live, "start", lambda *_: pytest.fail("the day is not over"))
    assert live.held(run.data, BOT, TOKEN, now, new=False, asked=True) == now + live.DAY
    again = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    assert again.starts == [now] * live.STARTS
    with pytest.raises(live.End) as end:
        bot.gateway()
    assert end.value.why == "limit" and end.value.until == now + live.DAY
    assert not run.gateway.asked


def test_the_process_only_inherits_what_it_uses(live, monkeypatch, tmp_path):
    import io
    found = {}

    def capture(*args, **kwargs):
        found.update(kwargs.get("env", os.environ))
        return SimpleNamespace(stdin=io.BytesIO())

    monkeypatch.setenv("DISCORD_BOT_TOKEN", TOKEN)
    monkeypatch.setenv("OTHER_KEY", "stand-in")
    monkeypatch.setenv("DIRECTOR_JOB", "first")
    monkeypatch.setenv("DIRECTOR_A2A_DISCORD_URL", "http://localhost:9000")
    monkeypatch.setattr(subprocess, "Popen", capture)
    live.start(tmp_path, BOT, TOKEN)
    assert "OTHER_KEY" not in found and TOKEN not in found.values()
    assert "DIRECTOR_JOB" not in found and found["DIRECTOR_SHARED"] == "1"
    assert found["DIRECTOR_A2A_DISCORD_URL"] == "http://localhost:9000"


def test_a_stop_file_cannot_be_a_link(run, live, tmp_path):
    bot = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    elsewhere = tmp_path / "elsewhere"
    elsewhere.write_text(live.mark(bot.salt, TOKEN))
    stop = live.home(run.data) / f"{BOT}.stop"
    stop.symlink_to(elsewhere)
    bot.look()
    assert stop.is_symlink()


def test_a_lease_link_is_not_an_open_project(run, live):
    bot = live.Live(run.data, BOT, TOKEN, run.gateway.url)
    run.lease.unlink()
    run.lease.symlink_to("elsewhere")
    with pytest.raises(live.End, match="No open project"):
        bot.look()


def test_a_link_cannot_redirect_a_lease_touch(world, tmp_path, monkeypatch):
    shop = world.project()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.touch()
    os.utime(elsewhere, (1, 1))
    original = os.utime

    def swap(path, *args, **kwargs):
        shop.lease.unlink()
        shop.lease.symlink_to(elsewhere)
        original(path, *args, **kwargs)

    monkeypatch.setattr(world.live, "held", lambda *a, **kw: 0)
    monkeypatch.setattr(os, "utime", swap)
    world.keep(shop)
    assert elsewhere.stat().st_mtime == 1


def test_a_linked_live_directory_gets_no_leases(world, tmp_path, monkeypatch):
    shop = world.project()
    other = tmp_path / "elsewhere"
    other.mkdir()
    shop.lease.parent.symlink_to(other)
    monkeypatch.setattr(world.live, "held", lambda *a, **kw: 0)
    with pytest.raises(OSError):
        world.keep(shop)
    assert not list(other.iterdir())
