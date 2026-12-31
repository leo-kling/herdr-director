"""Reaching n8n through director-connect, and the local copy in Docker (see CONTRACT.md, "Workflows")."""
from __future__ import annotations

import http.client
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

from .graph import Down, Failure, Invalid, Refused, Unknown, one_line

STARTS = 180  # seconds until it has to answer
VERSION = "3.7.6"
# The digest pins the exact image: a tag can be pushed again.
IMAGE = f"n8nio/n8n:{VERSION}@sha256:159f0a34add1ebc16dfc788997f2c2d7efafc505527ce735564245520df7d7b4"
CONTAINER = "director-n8n"
OWNER = "owner@director.local"
PORTS = range(5678, 5700)
LABEL = "director.n8n"
KEY_LABEL = "Director"
SCOPES = [f"{kind}:{verb}" for kind, verbs in {
    "workflow": "create read list update delete activate deactivate execute", "execution": "read list delete retry stop",
    "tag": "create read list", "workflowTags": "update list", "credential": "create read list update delete"}.items()
          for verb in verbs.split()]
BIN = Path(__file__).resolve().parents[1] / "bin"


def tool(name: str, *args: str, timeout: float = 30, cwd: str | None = None, given: str = "") -> subprocess.CompletedProcess:
    """One of Director's own commands, with this Python. given is its input: no secret ever goes through a file or an argument."""
    try:
        return subprocess.run([sys.executable, str(BIN.parent / "cached.py"), str(BIN / name), *args], capture_output=True, text=True, timeout=timeout, check=False, cwd=cwd, input=given)
    except subprocess.TimeoutExpired as exc:
        raise Failure(f"{name} did not answer in {timeout:g} seconds.") from exc


def reason(done: subprocess.CompletedProcess) -> str:
    """The last line of an error, without the command's name."""
    lines = [x for x in (done.stderr or done.stdout or "").splitlines() if x.strip()]
    return re.sub(r"^director-[a-z]+: ", "", lines[-1])[:500] if lines else f"exit {done.returncode}"


# ---------------------------------------------------------------- the connection


class N8n:
    """The connected n8n. Its keys stay with director-connect: this class never sees them."""

    def __init__(self, data: Path, connection: str):
        self.data, self.connection = data, connection

    def send(self, method: str, path: str, body: object = None, timeout: int = 60) -> dict:
        """One request, as {ok, status, text, json, error}."""
        request = json.dumps({"path": path, "method": method, "timeout": timeout, **({} if body is None else {"body": body})})
        done = tool("director-connect", "--data", str(self.data), "call", self.connection, "--file", "-", "--json", timeout=timeout + 15, given=request)
        try:
            answer = json.loads(done.stdout)
        except ValueError:
            answer = None
        if not isinstance(answer, dict) or "ok" not in answer:
            if done.returncode == 3:
                raise Down(f"The connection {self.connection} no longer exists. Set up n8n again.")
            raise (Refused if done.returncode == 4 else Failure)(reason(done))
        return answer

    def api(self, method: str, path: str, body: object = None, **query: object) -> dict:
        """The public API. Its errors are sentences meant for people, so they are passed on."""
        wanted = {k: v for k, v in query.items() if v is not None}
        answer = self.send(method, f"/api/v1{path}" + (f"?{urlencode(wanted)}" if wanted else ""), body)
        if answer["ok"]:
            found = answer.get("json")
            return found if isinstance(found, dict) else {"data": found}
        status = answer.get("status")
        said = answer.get("json") if isinstance(answer.get("json"), dict) else {}
        text = one_line(said.get("message") or answer.get("error") or f"n8n answered {status}", 500)
        if status == 404:
            raise Unknown(text)
        if status in (401, 403):
            raise Failure(f"n8n refused the API key ({text}). Check the connection in Settings.")
        if status is None or status >= 502:
            raise Down(f"n8n does not answer: {text}")
        raise (Refused if status in (400, 409, 422, 423) else Failure)(text)

    def pages(self, path: str, limit: int = 1000, **query: object) -> list[dict]:
        rows, cursor = [], None
        while len(rows) < limit:
            page = self.api("GET", path, limit=min(250, limit - len(rows)), cursor=cursor, **query)
            if not isinstance(page.get("data"), list):  # cut on its way: not an empty list
                raise Refused("n8n sent a list that cannot be read. Try again.")
            rows += page["data"]
            cursor = page.get("nextCursor")
            if not cursor:
                break
        return rows

    def workflow(self, workflow_id: str) -> dict:
        return self.api("GET", f"/workflows/{quote(workflow_id, safe='')}")

    def credentials(self) -> dict[str, dict]:
        return {str(c["id"]): c for c in self.pages("/credentials")}

    def mcp(self, name: str, arguments: dict) -> dict:
        """A tool of n8n's own MCP server: the one supported way to start a workflow."""
        answer = self.send("POST", "/mcp-server/http", {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                                        "params": {"name": name, "arguments": arguments}})
        message = answer.get("json")
        if not answer["ok"] or not isinstance(message, dict):
            if answer.get("status") is None:
                raise Down(f"n8n does not answer: {answer.get('error')}")
            raise Refused("This n8n does not let Director start workflows. In n8n, turn on MCP access in Settings, "
                          "then add its access token to the connection in Director.")
        if message.get("error"):
            raise Failure(one_line(message["error"].get("message"), 500))
        result = message.get("result") or {}
        text = "\n".join(c.get("text", "") for c in result.get("content") or [] if isinstance(c, dict))
        if result.get("isError"):
            raise Failure(one_line(text, 500))
        return result.get("structuredContent") or {"text": text}

    def unknown_types(self, kinds: set[str]) -> set[str]:
        """The step types this n8n does not have. Without MCP access nobody can tell, so none is reported."""
        if not kinds:
            return set()
        try:
            text = json.dumps(self.mcp("get_node_types", {"nodeIds": [{"nodeId": k} for k in sorted(kinds)]}))
        except Failure:
            return set()
        return {k for k in kinds if re.search(rf"'{re.escape(k)}' not found", text)}

    def start(self, workflow_id: str, trigger: str, inputs: dict | None) -> str:
        args = {"workflowId": workflow_id, "executionMode": "manual", "triggerNodeName": trigger, **({"inputs": inputs} if inputs else {})}
        result = self.mcp("execute_workflow", args)
        if not result.get("executionId"):
            raise Refused(one_line(result.get("error") or "n8n did not start the workflow.", 500))
        return str(result["executionId"])


# ---------------------------------------------------------------- one secret of our own


def _security(line: str) -> subprocess.CompletedProcess:
    return subprocess.run(["/usr/bin/security", "-i"], input=line + "\n", capture_output=True, text=True, timeout=20, check=False)


def _keychain() -> bool:
    return sys.platform == "darwin" and os.environ.get("DIRECTOR_SECRETS") != "file"


def keep_password(data: Path, name: str, value: str | None) -> None:
    """The owner's password, stored where director-connect keeps its secrets. None forgets it."""
    account = f"_{name}"  # connection ids never start with an underscore
    if _keychain():
        if value is None:
            _security(f"delete-generic-password -s director -a {account}")
            return
        _security(f"add-generic-password -U -s director -a {account} -w {value}")  # its exit code says nothing about the line
        if read_password(data, name) != value:
            raise Failure("The Keychain did not accept the n8n password. Unlock it and try again.")
        return
    path = data / "secrets" / f"{account}.json"
    if value is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"password": value}, f)
    os.replace(tmp, path)


def read_password(data: Path, name: str) -> str | None:
    if _keychain():
        done = subprocess.run(["/usr/bin/security", "find-generic-password", "-s", "director", "-a", f"_{name}", "-w"],
                              capture_output=True, text=True, timeout=20, check=False)
        return done.stdout.strip() or None if done.returncode == 0 else None
    try:
        return json.loads((data / "secrets" / f"_{name}.json").read_text(encoding="utf-8"))["password"]
    except (OSError, ValueError, KeyError):
        return None


# ---------------------------------------------------------------- the local copy


def docker_program() -> str | None:
    """A window's PATH often lacks the folders where Docker puts its command."""
    extra = ["/usr/local/bin", "/opt/homebrew/bin", str(Path.home() / ".docker/bin"), "/Applications/Docker.app/Contents/Resources/bin"]
    return shutil.which("docker", path=os.pathsep.join([os.environ.get("PATH", ""), *extra]))


def docker(*args: str, timeout: float = 20) -> subprocess.CompletedProcess:
    program = docker_program()
    if not program:
        raise Down("Docker is not installed. Install Docker Desktop, then try again.")
    try:
        return subprocess.run([program, *args], capture_output=True, text=True, timeout=timeout, check=False, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired as exc:
        raise Down("Docker does not answer. Restart it, then try again.") from exc


def docker_state() -> str:
    """ready, stopped or missing."""
    if not docker_program():
        return "missing"
    try:
        done = docker("version", "--format", "{{.Server.Version}}", timeout=6)
    except Failure:
        return "stopped"
    return "ready" if done.returncode == 0 and done.stdout.strip() else "stopped"


def container_state(name: str) -> str | None:
    """running, exited, … or None. A container Director did not create is never touched."""
    done = docker("container", "inspect", "--format", "{{.State.Status}} {{index .Config.Labels \"" + LABEL + "\"}}", name)
    if done.returncode:
        if "no such" in done.stderr.lower():
            return None
        raise Down(f"Docker: {reason(done)}")
    status, _, label = done.stdout.strip().partition(" ")
    if label != "1":
        raise Refused(f"Another container is already named {name}. Rename or remove it, then try again.")
    return status


def up_for(name: str) -> float:
    """How long a running container has been up, in seconds."""
    said = docker("container", "inspect", "--format", "{{.State.StartedAt}}", name).stdout.strip()
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(said[:19] + "+00:00")).total_seconds()
    except ValueError:
        return 0


def host_network() -> bool:
    """Docker's own engine on Linux gives a container no way to this machine's loopback, except by sharing its network."""
    if not sys.platform.startswith("linux"):
        return False
    return "Docker Desktop" not in docker("info", "--format", "{{.OperatingSystem}}").stdout


def free_port(ports: range = PORTS) -> int:
    import socket
    for port in ports:
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise Refused(f"No free port between {ports[0]} and {ports[-1]}.")


def port_taken(done: subprocess.CompletedProcess) -> bool:
    return bool(done.returncode and re.search(r"port is already allocated|address already in use|ports are not available", done.stderr, re.I))


def timezone_name() -> str:
    """n8n's schedules follow this machine's clock."""
    if re.fullmatch(r"[A-Za-z_+-]+(/[A-Za-z0-9_+-]+)*", os.environ.get("TZ", "")):
        return os.environ["TZ"]
    match = re.search(r"zoneinfo/(.+)$", os.path.realpath("/etc/localtime"))
    return match[1] if match else "UTC"


def run_command(name: str, port: int, shared: bool) -> list[str]:
    address = f"http://127.0.0.1:{port}/"
    env = {"N8N_DIAGNOSTICS_ENABLED": "false", "N8N_VERSION_NOTIFICATIONS_ENABLED": "false", "N8N_PERSONALIZATION_ENABLED": "false",
           "N8N_HIRING_BANNER_ENABLED": "false", "N8N_SECURE_COOKIE": "false",  # plain HTTP, on this machine only
           "N8N_EDITOR_BASE_URL": address, "WEBHOOK_URL": address, "GENERIC_TIMEZONE": timezone_name(), "TZ": timezone_name()}
    if shared:
        env.update(N8N_PORT=str(port), N8N_LISTEN_ADDRESS="127.0.0.1")
    network = ["--network", "host"] if shared else ["-p", f"127.0.0.1:{port}:5678"]
    return ["run", "-d", "--name", name, "--label", f"{LABEL}=1", "--restart", "unless-stopped", *network, "-v", f"{name}:/home/node/.n8n",
            *(x for k, v in env.items() for x in ("-e", f"{k}={v}")), IMAGE]


def direct(url: str, method: str, path: str, body: object = None, headers: dict | None = None, timeout: float = 20) -> tuple[int, dict, str]:
    """A request to the local copy while it has no key yet, or to an address anybody can read."""
    parts = urlsplit(url)
    kind = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    link = kind(parts.hostname, parts.port, timeout=timeout)
    try:
        link.request(method, parts.path.rstrip("/") + path, None if body is None else json.dumps(body),
                     {"Content-Type": "application/json", "browser-id": "director", **(headers or {})})
        answer = link.getresponse()
        return answer.status, dict(answer.getheaders()), answer.read(4_000_000).decode("utf-8", "replace")
    finally:
        link.close()


def healthy(url: str) -> bool:
    try:
        return direct(url, "GET", "/healthz/readiness", timeout=3)[0] == 200
    except (OSError, http.client.HTTPException):
        return False


class Local:
    """Director's own container: one per machine."""

    def __init__(self, data: Path, name: str, say: Callable[[str], None]):
        self.data, self.name, self.say = data, name, say

    def ensure_container(self, port: int | None) -> int:
        """Create, replace or start it. The data stays in its volume whatever happens to the container."""
        state = container_state(self.name)
        if state is not None:
            image = docker("container", "inspect", "--format", "{{.Config.Image}}", self.name)
            self.check(image)
            if image.stdout.strip() == IMAGE and port is not None:
                if state == "running":
                    return port
                done = docker("start", self.name, timeout=60)
                if not port_taken(done):
                    self.check(done)
                    return port
                port = free_port(range(port + 1, PORTS[-1] + 20))
        # Keep the existing container until its replacement is available.
        if docker("image", "inspect", IMAGE).returncode:
            self.say("Downloading n8n (about 310 MB)")
            self.check(docker("pull", "--quiet", IMAGE, timeout=1800))
        if state is not None:
            self.drop()
        self.say("Creating n8n")
        shared = host_network()
        for _ in range(5):
            port = port or free_port()
            done = docker(*run_command(self.name, port, shared), timeout=120)
            if done.returncode == 0:
                break
            self.drop()
            if not port_taken(done):
                self.check(done)
            port = free_port(range(port + 1, PORTS[-1] + 20))  # taken between the look and the start
        else:
            self.check(done)
        return port

    def drop(self) -> None:
        """The container only: the data is in its volume."""
        docker("rm", "-f", self.name, timeout=60)

    @staticmethod
    def check(done: subprocess.CompletedProcess) -> None:
        if done.returncode:
            raise Failure(f"Docker: {reason(done)}")

    def wait(self, port: int, seconds: float = STARTS) -> str:
        url, end = f"http://127.0.0.1:{port}", time.monotonic() + seconds
        self.say("Starting n8n")
        while not healthy(url):
            if container_state(self.name) not in ("running", "restarting", "created"):
                raise Failure(f"n8n stopped while starting. Read its log with: docker logs {self.name}")
            if time.monotonic() > end:
                raise Failure(f"n8n did not start in {seconds:g} seconds. Read its log with: docker logs {self.name}")
            time.sleep(1)
        return url

    def keys(self, url: str) -> dict[str, str]:
        """The owner, then a key for the API and one to start workflows, as n8n's own setup screens do."""
        self.say("Creating your n8n account")
        password = read_password(self.data, self.name)
        fresh = password or secrets.token_urlsafe(24) + "-A1"
        if not password:
            keep_password(self.data, self.name, fresh)  # first, so an account never exists without it
        owner = {"email": OWNER, "firstName": "Director", "lastName": "Owner", "password": fresh}
        status, headers, text = direct(url, "POST", "/rest/owner/setup", owner)
        if status == 400 and "already" in text:
            status, headers, text = direct(url, "POST", "/rest/login", {"emailOrLdapLoginId": OWNER, "password": fresh})
            if status == 401:
                raise Refused("This n8n already has an account that Director did not create. In n8n, create an API key, add it in "
                              "Settings → Connections, then choose it here. Or remove n8n with its data and set it up again.")
        cookie = next((v for k, v in headers.items() if k.lower() == "set-cookie"), "").split(";")[0]
        if status != 200 or not cookie:
            raise Failure(f"n8n did not accept the new account ({status}: {one_line(text, 200)}).")

        def ask(method: str, path: str, body: object = None) -> dict:
            status, _, text = direct(url, method, path, body, {"Cookie": cookie})
            if status not in (200, 201):
                raise Failure(f"n8n refused {path} ({status}: {one_line(text, 200)}).")
            return json.loads(text)["data"]

        self.say("Connecting Director to n8n")
        rows = ask("GET", "/rest/api-keys")
        for row in rows if isinstance(rows, list) else rows.get("items") or []:
            if row.get("label") == KEY_LABEL:
                ask("DELETE", f"/rest/api-keys/{quote(str(row['id']), safe='')}")
        api = ask("POST", "/rest/api-keys", {"label": KEY_LABEL, "expiresAt": None, "scopes": SCOPES})["rawApiKey"]
        ask("PATCH", "/rest/mcp/settings", {"mcpAccessEnabled": True, "autoExposeNewWorkflows": True})
        return {"api_key": api, "mcp_token": ask("POST", "/rest/mcp/api-key/rotate")["apiKey"]}


def save_connection(data: Path, connection: str | None, url: str, keys: dict[str, str]) -> str:
    """Add or refresh the connection."""
    config, base = json.dumps({"url": url}), ("--data", str(data))
    known = connection and tool("director-connect", *base, "show", connection, "--json").returncode == 0
    verb = ["set", connection, "--config", config] if known else ["add", "n8n", "--name", "n8n", "--config", config]
    done = tool("director-connect", *base, *verb, "--secrets-file", "-", "--json", given=json.dumps(keys))
    if done.returncode:
        raise Failure(f"The connection could not be saved: {reason(done)}")
    return json.loads(done.stdout)["id"]


def connection_row(data: Path, connection: str) -> dict | None:
    """The stored connection, None when it is gone."""
    done = tool("director-connect", "--data", str(data), "show", connection, "--json")
    if done.returncode == 3:
        return None
    if done.returncode:
        raise Failure(reason(done))
    row = json.loads(done.stdout)
    if row.get("provider") != "n8n":
        raise Invalid(f"{connection} is not an n8n connection.")
    return row


def version_of(url: str) -> str | None:
    """n8n writes its version at the top of its public API description."""
    try:
        status, _, text = direct(url, "GET", "/api/v1/openapi.yml", timeout=10)
    except (OSError, http.client.HTTPException, ValueError):
        return None
    match = re.search(r"^\s*x-n8n-version: ['\"]?([\w.-]+)", text[:4000], re.M) if status == 200 else None
    return match[1] if match else None
