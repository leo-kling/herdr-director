"""What this computer can run. The rules: CONTRACT.md, "Local models", "Choosing".

Nothing here changes a file or asks anything outside this computer."""
from __future__ import annotations

import http.client
import json
import os
import platform
import re
import shutil
import stat
import struct
import subprocess
import threading
import time
import urllib.error
import urllib.request
from contextlib import suppress
from datetime import date
from pathlib import Path
from typing import BinaryIO
from urllib.parse import urlsplit

import local
import runtimes

SYSTEMS = ("macos-arm64", "linux-x64", "linux-arm64")  # those with a build of llama.cpp
OLDEST_MACOS = (13, 3)
OLD = 90  # days
NEAR = 0.9  # the system often reports a little less memory than what the computer was sold with
LEAST = local.CONTEXTS[-1]  # tokens, for an agent
SERVERS = {"ollama": ("Ollama", 11434), "lmstudio": ("LM Studio", 1234), "llama": ("Llama app", 9931)}
RAISE = "raise the context length in its settings"
SAYS_CONTEXT = (0, 40, 20)  # the version of Ollama from which it says the context of a model that is not loaded
ANSWER = 8 << 20  # bytes, the longest answer of a server that is read


# ---------------------------------------------------------------- this computer


def computer(data: Path) -> dict:
    """{system, chip, memory, available, disk}: `macos-arm64`, "Apple M2", and bytes. `available` is the memory that apps
    could get now, `disk` what is free where `data` is. CannotRun where llama.cpp has no build, and when the system does not say its memory."""
    system = runtimes.machine()
    if system not in SYSTEMS:
        raise local.CannotRun(runtimes.rosetta_advice() or
                              "A local model needs a Mac with an Apple chip, or a common Linux such as Ubuntu, Debian or Fedora.")
    chip, memory, available = mac() if system.startswith("macos") else linux()
    if not memory:
        raise local.CannotRun("This computer does not say how much memory it has, so Director cannot choose a model.")
    there = next(p for p in (data, *data.parents) if p.exists())
    return {"system": system, "chip": chip, "memory": memory, "available": available, "disk": shutil.disk_usage(there).free}


def mac() -> tuple[str, int, int]:
    names = ("machdep.cpu.brand_string", "hw.memsize", "kern.memorystatus_level", "kern.osproductversion")
    try:
        said = subprocess.run(["/usr/sbin/sysctl", *names], capture_output=True, text=True, timeout=5, check=False).stdout
    except (OSError, subprocess.SubprocessError):
        said = ""
    found = dict(line.split(": ", 1) for line in said.splitlines() if ": " in line)
    version = tuple(int(n) for n in re.findall(r"\d+", found.get("kern.osproductversion", "")))
    if version and version < OLDEST_MACOS:
        raise local.CannotRun("A local model needs macOS 13.3 or later. Update macOS, then try again.")
    memory = number(found.get("hw.memsize"))
    return found.get("machdep.cpu.brand_string", "Apple chip"), memory, memory * min(number(found.get("kern.memorystatus_level")), 100) // 100


def linux() -> tuple[str, int, int]:
    found: dict[str, str] = {}
    for name in ("/proc/meminfo", "/proc/cpuinfo"):
        with suppress(OSError), open(name, encoding="utf-8", errors="replace") as lines:
            for line in lines:
                key, _, value = line.partition(":")
                found.setdefault(key.strip(), value.strip())
    return found.get("model name") or platform.machine(), number(found.get("MemTotal")) * 1024, number(found.get("MemAvailable")) * 1024


def number(text: str | None) -> int:
    said = re.match(r"\d+", text or "")
    return int(said[0]) if said else 0


# ---------------------------------------------------------------- what fits


def gb(size: float, unit: int = 10 ** 9) -> str:
    return f"{size / unit:.1f}".removesuffix(".0")


def fits(here: dict, model: dict, have: int = 0) -> dict:
    """{fit, context, why} for one model on computer(), of which `have` bytes are downloaded. `fit` is `yes`, `try` (against our advice), `memory` or `disk`,
    `context` the largest of CONTEXTS that fits, or None, `why` one sentence when `fit` is not `yes`, else None."""
    memory = {context: model["memory"][str(context)] for context in local.CONTEXTS if str(context) in model["memory"]}

    def largest(keep: int) -> int | None:
        return next((context for context, needed in memory.items() if needed <= here["memory"] - keep), None)

    fit, context = "yes", largest(local.KEEP_MEMORY)
    if context is None:
        fit, context = "try", largest(local.TRY_MEMORY)
    least = min(memory.values())
    why = None if fit == "yes" else (f"Needs {gb(least + local.KEEP_MEMORY, local.GB)} GB of memory: {gb(least, local.GB)} for the model and "
                                     f"{gb(local.KEEP_MEMORY, local.GB)} for your other apps. This computer has {gb(here['memory'], local.GB)}.")
    if context is None:
        return {"fit": "memory", "context": None, "why": why}
    missing = 0 if model["source"] == "file" else local.size(model) - have
    if missing > 0 and missing > here["disk"] - local.KEEP_DISK:
        return {"fit": "disk", "context": context,
                "why": f"Needs {gb(missing + local.KEEP_DISK)} GB free: {gb(missing)} for {'the rest of ' if have else ''}the model and "
                       f"{gb(local.KEEP_DISK)} for your computer. You have {gb(here['disk'])}."}
    return {"fit": fit, "context": context, "why": why}


def choose(here: dict, listed: dict, today: str, have: dict[str, int]) -> dict:
    """{models, recommended, reason, checked, old}: the rows of the list with what fits() says, the id of the one to
    propose or None, and one sentence for the user. `today` is `2026-12-26`, `have` the bytes downloaded for each id."""
    models = [{**m, **fits(here, m, have.get(m["id"], 0))} for m in listed["models"]]
    reached = [m for m in models if m["recommend_from"] and here["memory"] >= NEAR * m["recommend_from"] * local.GB]
    best = max((m for m in reached if m["fit"] == "yes"), key=lambda m: m["recommend_from"], default=None)
    full = min((m for m in reached if m["fit"] == "disk"), key=local.size, default=None)
    has = f"This computer has {here['memory'] / local.GB:.0f} GB of memory."
    if best:
        reason = f"{has} {best['title']} fits and leaves room for your other apps."
    elif full:
        reason = f"There is not enough free disk space. {full['why']}"
    elif reached:
        reason = f"{has} No model of our list leaves enough of it for your other apps. Use an agent with a plan instead."
    else:
        reason = (f"{has} A model that can code would leave almost nothing for your other apps. We do not recommend it. "
                  "Use an agent with a plan instead.")
    age = (date.fromisoformat(today) - date.fromisoformat(listed["checked"])).days
    return {"models": models, "recommended": best["id"] if best else None, "reason": reason, "checked": listed["checked"], "old": age > OLD}


# ---------------------------------------------------------------- the servers already here


class Stay(urllib.request.HTTPRedirectHandler):
    """A redirect is an error: it could lead out of this computer."""

    def redirect_request(self, *_args):  # pylint: disable=arguments-differ
        return None


def ask(base: str, path: str, timeout: float, body: dict | None = None) -> dict:
    """The JSON object that a server gives for one GET request, without a proxy. With a `body`, a POST: for a question that only reads."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), Stay())
    try:
        with opener.open(urllib.request.Request(base + path, body and json.dumps(body).encode(), {"User-Agent": "Director"}), timeout=timeout) as answer:
            found = json.loads(answer.read(ANSWER))
    except urllib.error.HTTPError as exc:
        exc.close()
        if exc.code in (401, 403):
            raise local.Invalid("This server asks for a key. Director can only use a server on this computer without one.") from exc
        raise ValueError(f"This is not a model server that Director knows (HTTP {exc.code}).") from exc
    except (OSError, http.client.HTTPException) as exc:
        raise ValueError(f"Nothing answers at {base}. Start your model server, then try again.") from exc
    except (ValueError, RecursionError) as exc:
        raise ValueError("This is not a model server that Director knows.") from exc
    return found if isinstance(found, dict) else {}


# The models of an answer, those that have a name.
def rows(answer: dict, field: str, name: str) -> list[dict]:
    found = answer.get(field)
    if not isinstance(found, list):
        raise ValueError("This is not a model server that Director knows.")
    return [m for m in found if isinstance(m, dict) and isinstance(m.get(name), str) and m[name]]


def tokens(value: object) -> int | None:
    return value if type(value) is int and value > 0 else None


def too_small(title: str, context: int, how: str) -> str | None:
    return None if context >= LEAST else f"{title} gives this model {context:,} tokens and an agent needs {LEAST:,}, so {how}."


def not_loaded(base: str, name: str, timeout: float) -> int | None:
    """The context that Ollama will give a model that is not loaded, or None. It says it only when the user chose one. Else it takes
    4,096 with less than 23 GB of graphics memory: sure on a Mac with less memory than that, and from the version that says it."""
    with suppress(ValueError):
        said = tokens(ask(base, "/api/show", timeout, {"model": name}).get("serving_context_length"))
        version = tuple(int(n) for n in re.findall(r"\d+", str(ask(base, "/api/version", timeout).get("version")))[:3])
        if said or version < SAYS_CONTEXT:
            return said
        if runtimes.machine().startswith("macos") and 0 < mac()[1] < 23 * local.GB:
            return 4096
    return None


CLOUD = ("-cloud", ":cloud")  # Models that run on Ollama's servers.


def ollama(base: str, timeout: float) -> list[dict]:
    """A cloud model runs on Ollama's own servers: it is left out."""
    end = time.monotonic() + timeout / 3  # the last ones of a long list are not asked about
    loaded = {m["name"]: tokens(m.get("context_length")) for m in rows(ask(base, "/api/ps", timeout), "models", "name")}
    found = []
    for m in rows(ask(base, "/api/tags", timeout), "models", "name"):
        if m.get("remote_host") or m.get("remote_model") or m["name"].endswith(CLOUD):
            continue
        context, details = loaded.get(m["name"]), m.get("details")
        if context is None and time.monotonic() < end:
            context = not_loaded(base, m["name"], timeout / 6)
        if context is None:
            problem = ("Ollama gives 4,096 tokens by default on small computers, too few for an agent, and can lose tool calls of some models, "
                       "so check the context length in its settings.")
        else:
            problem = too_small("Ollama", context, RAISE)
            if not problem and isinstance(details, dict) and str(details.get("family")).startswith("qwen"):
                problem = "Ollama can lose tool calls of this model, so an agent may stop before the end."
        found.append({"name": m["name"], "context": context, "problem": problem})
    return found


def lmstudio(base: str, timeout: float) -> list[dict]:
    found = []
    for m in rows(ask(base, "/api/v1/models", timeout), "models", "key"):
        if m.get("type") != "llm":
            continue
        known = [tokens(copy["config"].get("context_length")) for copy in m.get("loaded_instances") or []
                 if isinstance(copy, dict) and isinstance(copy.get("config"), dict)]
        context = min(filter(None, known), default=None)  # loaded twice: we cannot know which one answers
        found.append({"name": m["key"], "context": context,
                      "problem": context and too_small("LM Studio", context, "load it again with a longer context")})
    return found


# llama-server, also inside the Llama app. /props also says whether a key is needed: the list of models never does.
def llama(base: str, timeout: float) -> list[dict]:
    models = rows(ask(base, "/v1/models", timeout), "data", "id")
    if not any(m.get("owned_by") == "llamacpp" for m in models):
        raise ValueError("This is not a model server that Director knows.")
    settings = ask(base, "/props", timeout).get("default_generation_settings")
    context = tokens(settings.get("n_ctx")) if len(models) == 1 and isinstance(settings, dict) else None  # with several, it speaks of none
    return [{"name": m["id"], "context": context, "problem": context and too_small("This server", context, "start it with a longer context")} for m in models]


READ = {"llama": llama, "lmstudio": lmstudio, "ollama": ollama}  # llama first: only it can be told by its list


def found(timeout: float = 1.0) -> list[dict]:
    """The model servers already running here, as {kind, title, url, models: [{name, context, problem}]}. It only reads,
    on 127.0.0.1, all at the same time. One that does not answer is left out."""
    here: dict[str, list[dict]] = {}

    def read(kind: str, port: int) -> None:
        with suppress(OSError, ValueError):
            here[kind] = READ[kind](f"http://127.0.0.1:{port}", timeout)

    threads = [threading.Thread(target=read, args=(kind, port), daemon=True) for kind, (_, port) in SERVERS.items()]
    end = time.monotonic() + timeout
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(max(0, end - time.monotonic()))
    return [{"kind": kind, "title": title, "url": f"http://127.0.0.1:{port}/v1", "models": here[kind]}
            for kind, (title, port) in SERVERS.items() if kind in here]


def look(url: str, name: str) -> dict:
    """{kind, url, model, context} for a server that the user runs, `url` ending in /v1. Invalid when the address is not on this
    computer, or when the context is too small. ValueError when nothing answers or the model is not there."""
    base, timeout = loopback(url), 3.0
    listed = [m["id"] for m in rows(ask(base, "/v1/models", timeout), "data", "id") if not m["id"].endswith(CLOUD)]
    kind, models = "other", [{"name": each, "context": None} for each in listed]
    for each, read in READ.items():
        try:
            kind, models = each, read(base, timeout)
            break
        except local.Invalid:
            raise
        except ValueError:  # another kind of server
            continue
    model = next((m for m in models if m["name"] in (name, f"{name}:latest")), None)
    if model is None:
        names = ", ".join(m["name"] for m in models[:10])
        raise ValueError(f"This server has no model {name} on this computer. " + (f"It has {names}." if names else "It has none."))
    if kind == "ollama" and model["context"] is None:
        model["context"] = not_loaded(base, model["name"], timeout)
        model["problem"] = model["context"] and too_small("Ollama", model["context"], RAISE)
    if model["context"] and model["context"] < LEAST:
        raise local.Invalid(model["problem"])
    return {"kind": kind, "url": f"{base}/v1", "model": model["name"], "context": model["context"] or LEAST}


# The address without /v1, when it is on this computer.
def loopback(url: str) -> str:
    try:
        parts = urlsplit(url)
        host, port = parts.hostname, parts.port
    except ValueError:
        host = None
    if (host not in ("127.0.0.1", "::1", "localhost") or parts.scheme != "http" or parts.username is not None or parts.query or parts.fragment
            or parts.path.rstrip("/") not in ("", "/v1")):
        raise local.Invalid("Only a server on this computer can be used, at an address such as http://127.0.0.1:11434/v1.")
    return f"http://{'[::1]' if host == '::1' else host}" + (f":{port}" if port else "")


# ---------------------------------------------------------------- a file of the user


WIDTHS = {0: "B", 1: "b", 2: "H", 3: "h", 4: "I", 5: "i", 6: "f", 7: "?", 10: "Q", 11: "q", 12: "d"}  # the kinds of number in a GGUF header
TEXT, LIST = 8, 9
PART = re.compile(r"(.+)-(\d{5})-of-(\d{5})\.gguf")
CELL = 34 / 32  # bytes for each number of the context, kept in q8_0
REST = 10 ** 9  # what llama-server needs beside the model and the context


def from_file(path: Path) -> dict:
    """The model row of a GGUF file of the user, read where it is: {id: "file", title, source: "file", path, files: [{name,
    size}], memory}. Invalid when it is not one, or is the second part of a model in several files."""
    path = Path(path)
    if not path.is_absolute():
        raise local.Invalid("Give the whole path of the file, from the first folder.")
    try:
        files = parts_of(path)
        with open(path, "rb") as opened:
            said = header(opened, files[0]["size"])
    except OSError as exc:
        raise local.Invalid(f"{path.name} cannot be read: {exc.strerror or exc}.") from exc
    except (struct.error, OverflowError, RecursionError) as exc:
        raise local.Invalid(f"{path.name} is damaged or not complete.") from exc
    if said.get("split.no"):
        raise local.Invalid(f"{path.name} is not the first part of its model. Choose the one with 00001 in its name.")
    if said.get("split.count", 1) != len(files):
        raise local.Invalid(f"{path.name} is one part of a model, and the names of the parts were changed. Download them again.")
    title = said.get("general.name")
    title = " ".join(title.split())[:80] if isinstance(title, str) and title.isprintable() else ""
    memory = {str(context): sum(f["size"] for f in files) + needed + REST for context, needed in contexts(path, said).items()}
    return {"id": "file", "title": title or path.stem, "source": "file", "path": str(path), "files": files, "memory": memory}


# The files of the model, the first one first. llama-server finds the others by their names.
def parts_of(path: Path) -> list[dict]:
    names, split = [path.name], PART.fullmatch(path.name)
    if split:
        if int(split[2]) != 1:
            raise local.Invalid(f"{path.name} is not the first part of its model. Choose the one with 00001 in its name.")
        names = [f"{split[1]}-{n:05}-of-{split[3]}.gguf" for n in range(1, int(split[3]) + 1)]
    files = []
    for name in names:
        try:
            about = os.stat(path.with_name(name))
        except FileNotFoundError as exc:
            raise local.Invalid(f"{name} is missing. Put all the parts of the model in the same folder." if split else f"There is no file {path}.") from exc
        if not stat.S_ISREG(about.st_mode):
            raise local.Invalid(f"{name} is not a file.")
        files.append({"name": name, "size": about.st_size})
    return files


# What a GGUF file says of itself. Long texts and lists, such as its words, are passed over.
def header(opened: BinaryIO, size: int) -> dict:
    def take(kind: str) -> tuple:
        return struct.unpack(f"<{kind}", opened.read(struct.calcsize(f"<{kind}")))

    def text(most: int) -> str | None:
        length = take("Q")[0]
        if length > size - opened.tell():
            raise struct.error
        if length > most:
            opened.seek(length, os.SEEK_CUR)
            return None
        return opened.read(length).decode("utf-8", "replace")

    def value(kind: int, depth: int = 0) -> object:
        if kind == TEXT:
            return text(1000)
        if kind != LIST:
            return take(WIDTHS[kind])[0]
        inner, count = take("IQ")
        if count > size - opened.tell() or depth > 2:  # each one takes a byte or more
            raise struct.error
        if inner in WIDTHS and count > 10000:
            opened.seek(count * struct.calcsize(WIDTHS[inner]), os.SEEK_CUR)
            return None
        if inner in WIDTHS:
            return list(take(f"{count}{WIDTHS[inner]}"))
        for _ in range(count):
            value(inner, depth + 1)
        return None

    if opened.read(4) != b"GGUF":
        raise local.Invalid("This is not a model file. Choose a file whose name ends in .gguf.")
    version, _, count = take("IQQ")
    if version not in (2, 3):
        raise local.Invalid("Director cannot read this kind of GGUF file.")
    found = {}
    try:
        for _ in range(count):
            name = text(1000)
            found[name] = value(take("I")[0])
    except KeyError as exc:  # a kind of value that does not exist
        raise struct.error from exc
    return found


# The bytes that each context takes: two numbers for each token, layer and head. A layer that only keeps a summary of
# the text (`recurrent`) takes almost nothing, and one with a window only keeps the last tokens. When a file does not
# say it, every layer counts in full, which is too much rather than too little.
def contexts(path: Path, said: dict) -> dict[int, int]:
    def its(name: str, default: object = None) -> object:
        return said.get(f"{said.get('general.architecture')}.{name}", default)

    def each(name: str, default: object = None) -> list:
        one = its(name, default)
        return one if isinstance(one, list) else [one] * layers

    layers = its("block_count")
    if said.get("general.type", "model") != "model" or type(layers) is not int or not 0 < layers < 10000:
        raise local.Invalid(f"{path.name} is not a whole model that can write text. It may be an addition to one.")
    longest = its("context_length")
    if type(longest) is int and longest < LEAST:
        raise local.Invalid(f"This model was made for {longest:,} tokens and an agent needs {LEAST:,}. Choose another one.")
    try:
        heads, every = each("attention.head_count"), its("full_attention_interval")
        held = each("attention.head_count_kv", its("attention.head_count"))
        summary = each("attention.recurrent_layers", False) if every is None else [(n + 1) % every != 0 for n in range(layers)]
        window, slides = its("attention.sliding_window"), its("attention.sliding_window_pattern")
        slides = slides if window and isinstance(slides, list) else [False] * layers
        needed = {}
        for context in local.CONTEXTS:
            if type(longest) is int and context > longest:
                continue
            total = 0
            for n in range(layers):
                if summary[n] or held[n] == 0:
                    continue
                size = its("embedding_length") // heads[n]
                width = its("attention.key_length", size) + its("attention.value_length", size)
                total += held[n] * width * (min(context, window + 2048) if slides[n] else context)
            needed[context] = int(total * CELL)
        return needed
    except (TypeError, IndexError, ZeroDivisionError) as exc:
        raise local.Invalid(f"{path.name} does not say how much memory it needs.") from exc
