"""A stand-in ACP agent. Its first arguments say how it starts, each prompt says how it behaves.

acp_agent.py [FLAG...]   flags: see the `if "..." in flags` lines. A prompt is one of the turns below, else it is echoed.
Everything received is appended to $ACP_LOG.
"""
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.request

flags = set(sys.argv[1:])
# With the settings of the local model, it offers their models, like OpenCode.
local = json.loads(os.environ.get("OPENCODE_CONFIG_CONTENT") or "null") if "opencode" in flags else None
out = sys.stdout.buffer
session = "s-1"
last_id = 100


def raw(data):
    out.write(data)
    out.flush()


def send(**m):
    raw(json.dumps({"jsonrpc": "2.0", **m}).encode() + b"\n")


def update(_what, **fields):
    send(method="session/update", params={"sessionId": session, "update": {"sessionUpdate": _what, **fields}})


def say(text, **fields):
    update("agent_message_chunk", content={"type": "text", "text": text}, **fields)


def read():
    line = sys.stdin.buffer.readline()
    if not line:
        sys.exit(0)
    with open(os.environ["ACP_LOG"], "ab") as log:
        log.write(line)
    return json.loads(line)


def ask(method, wait=True, **params):
    """Send a request and return its answer, handling a cancel on the way."""
    global last_id
    last_id += 1
    send(id=last_id, method=method, params={"sessionId": session, **params})
    while wait:
        m = read()
        if m.get("id") == last_id:
            return m.get("result") or m.get("error")


def permission(title="Run rm -rf build", options=None, **tool):
    options = [("yes", "Allow once", "allow_once"), ("always", "Always allow", "allow_always"),
               ("no", "Reject", "reject_once")] if options is None else options
    return ask("session/request_permission", toolCall={"toolCallId": "p1", "title": title, **tool},
               options=[{"optionId": i, "name": n, "kind": k} for i, n, k in options])


def form(**properties):
    return ask("elicitation/create", mode="form", message="Some details", requestedSchema={
        "type": "object", "properties": properties, "required": [k for k, p in properties.items() if not p.pop("optional", 0)]})


def config(model="small", effort="low"):
    if "opencode" in flags:
        named = [f"{p}/{m}" for p, row in ((local or {}).get("providers") or {}).items() for m in row["models"]]
        current = "opencode/free" if "stray" in flags or not local else local["model"] if model == "small" else model
        return [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": current,
                 "options": [{"value": v, "name": v} for v in ["opencode/free", *named]]}]
    return [{"id": "m", "name": "Model", "category": "model", "type": "select", "currentValue": model, "options": [
                {"group": "g", "name": "All", "options": [{"value": "small", "name": "Small One"}, {"value": "big", "name": "Big One"}]}]},
            {"id": "t", "name": "Thinking", "category": "thought_level", "type": "select", "currentValue": effort,
             "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]},
            {"id": "z", "name": "New", "category": "from the future", "type": "dial", "currentValue": 3}]


def turn(text):  # returns the stop reason, or None to give no answer
    word, _, rest = text.partition(" ")
    if word == "tool":
        update("agent_thought_chunk", content={"type": "text", "text": "secret thought"})
        say("I look. ")
        update("tool_call", toolCallId="t1", title="Read app.py", kind="read", status="in_progress")
        update("tool_call_update", toolCallId="t1", status="completed",
               content=[{"type": "content", "content": {"type": "text", "text": "line one\nline two"}}])
        update("tool_call", toolCallId="t2", title="Edit app.py", kind="edit", status="completed",
               content=[{"type": "diff", "path": "app.py", "oldText": "a\nb\n", "newText": "a\nc\n"}])
        update("tool_call", toolCallId="t3", title="Run tests", status="pending")
        update("tool_call_update", toolCallId="t3", status="failed", rawOutput="2 failed")
        update("plan", entries=[{"content": "Look", "priority": "high", "status": "completed"},
                                {"content": "Fix", "priority": "high", "status": "in_progress"}])
        update("usage_update", used=34000, size=100000, cost={"amount": 0.12, "currency": "USD"})
        say("Fixed.")
    elif word in ("permission", "slow-permission"):
        time.sleep(0.5 * (word != "permission"))  # slow: the test has the time to type before the question
        say(json.dumps(permission(rest or "Run rm -rf build", kind="execute", rawInput={"command": "rm -rf build\nls"})))
    elif word == "no-options":
        say(json.dumps(permission(options=[])))
    elif word == "only-always":
        say(json.dumps(permission(options=[("always", "Always", "allow_always")])))
    elif word == "order":  # one choice of each kind, in the worst order
        say(json.dumps(permission(options=[(k, k.replace("_", " "), k) for k in (
            "reject_always", "future", "reject_once", "allow_always", "allow_once")])))
    elif word == "options":
        say(json.dumps(ask("elicitation/create", mode="form", message="Options", requestedSchema={"type": "object", "properties": {
            "size": {"type": "string", "title": "Size", "enum": ["S", "M"]},
            "tags": {"type": "array", "title": "Tags", "items": {"type": "string", "enum": ["a", "b", "c"]}, "default": ["b", "c"]},
            "force": {"type": "boolean", "title": "Force", "default": False}}})))
    elif word == "die-asking":
        ask("session/request_permission", wait=False, toolCall={"toolCallId": "p", "title": "Go"},
            options=[{"optionId": "a", "name": "A", "kind": "allow_once"}])
        time.sleep(float(rest))
        os._exit(3)
    elif word == "form":
        say(json.dumps(form(
            color={"type": "string", "title": "Color", "enum": ["red", "blue"]},
            tags={"type": "array", "title": "Tags", "items": {"type": "string", "enum": ["a", "b", "c"]}, "maxItems": 2},
            count={"type": "integer", "title": "Count", "minimum": 2}, name={"type": "string", "title": "Name", "optional": 1},
            password={"type": "string", "title": "Password"}, sure={"type": "boolean", "title": "Sure", "default": True})))
    elif word == "url":
        say(json.dumps(ask("elicitation/create", mode="url", message="Sign the form", elicitationId="e", url="https://example.com/x")))
    elif word == "wait":
        while read().get("method") != "session/cancel":
            pass
        return "cancelled"
    elif word == "repeat":  # small models can go in circles. "repeat 12 git config,git push": 12 actions, these in turn
        count, _, names = rest.partition(" ")
        names = names.split(",")
        for i in range(int(count)):
            title = names[i % len(names)]
            tool = {"kind": "execute", "rawInput": {"command": title}}
            if title.startswith("edit"):  # each change is another one: "edit" says it in its input, "edit-diff" in what it shows
                tool = {"kind": "edit", "rawInput": {"path": "app.py", "newString": f"x = {i}"}} if title == "edit" else {
                    "kind": "edit", "content": [{"type": "diff", "path": "app.py", "oldText": "x", "newText": f"x = {i}"}]}
            update("tool_call", toolCallId=f"s{i}", title=title, status="in_progress", **tool)
            update("tool_call_update", toolCallId=f"s{i}", status="completed")
        say("I go on")
        return turn("wait")
    elif word == "model":  # one request to the model, as its settings say
        row = local["providers"]["director"]["settings"]
        key = re.sub(r"\{env:(\w+)\}", lambda m: os.environ[m[1]], row["apiKey"])
        request = urllib.request.Request(row["baseURL"] + "/chat/completions", b"{}", {"Authorization": f"Bearer {key}"})
        with urllib.request.urlopen(request, timeout=10) as answer:
            say(answer.read().decode())
    elif word == "drift":
        update("config_option_update", configOptions=config("opencode/free"))
        return turn("wait")
    elif word == "hang":
        time.sleep(600)
    elif word == "crash":
        print("API_TOKEN=hunter2 boom", file=sys.stderr, flush=True)
        os._exit(3)
    elif word == "leave":
        send(id=current, result={"stopReason": "end_turn"})
        time.sleep(0.8)
        sys.exit(4)
    elif word == "stderr":
        for _ in range(500):
            sys.stderr.write("noise " * 2000)
        say("still here")
    elif word == "late":
        send(id=current, result={"stopReason": "end_turn"})
        time.sleep(1)
        say("background news")
        return None
    elif word == "last-words":
        send(id=current, result={"stopReason": "end_turn"})
        say("last words")
        return None
    elif word == "stop":
        return rest
    elif word == "error":
        send(id=current, error={"code": -32603, "message": "Internal error", "data": {"details": "quota used up"}})
        return None
    elif word == "lost":  # as OpenCode 2.6.7 says it when llama-server is killed
        send(id=current, error={"code": -32603, "message": "Internal error", "data": {"details": "ECONNREFUSED: Unable to connect. Is the computer able to access the url?"}})
        return None
    elif word == "expired":
        send(id=current, error={"code": -32000, "message": "Authentication required"})
        return None
    elif word == "escape":
        say("\x1b]0;pwned\x07\x1b[2J\x1b[31mred\x9b5n \x1b]7501;state=idle:app=x\x07ok\u202e\r\n")
        update("tool_call", toolCallId="e\x1b[2J", title="\x1b[2Jtitle\nsecond", status="completed")
    elif word == "flood":
        for i in range(int(rest)):
            say(f"line {i}\n")
    elif word == "junk":
        raw(b"not json\n[]\n[1,2]\nnull\n{}\n\xff\xfe\n" + b"[" * 100000 + b"\n" + b'{"id":' + b"9" * 100000 + b"}\n")
        for u in ({}, {"sessionUpdate": 3}, {"sessionUpdate": "tool_call"}, {"sessionUpdate": "plan", "entries": "x"},
                  {"sessionUpdate": "from_the_future", "a": 1}, {"sessionUpdate": "agent_message_chunk", "content": None},
                  {"sessionUpdate": "usage_update", "used": "x", "size": None}, {"sessionUpdate": "agent_message_chunk",
                                                                                "content": {"type": "hologram"}}):
            send(method="session/update", params={"sessionId": session, "update": u})
        send(method="session/update", params=None)
        send(method="session/update", params={"sessionId": "other", "update": {
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "WRONG SESSION"}}})
        send(id=999, result={})
        send(id=current - 1, result={"stopReason": "end_turn"})
        send(method="from/the/future", params={})
        say(json.dumps([ask("fs/read_text_file", path="/etc/passwd"), ask("session/request_permission"), ask("elicitation/create")]))
        send(id=current, result={"stopReason": "from_the_future"})
    elif word == "same-id":
        for _ in range(3):
            send(id="same", method="session/request_permission", params={"sessionId": session, "toolCall": {"toolCallId": "p"},
                                                                         "options": [{"optionId": "a", "name": "A", "kind": "allow_once"}]})
        say(json.dumps(read()))
    elif word == "huge":
        raw(b'{"x":"' + b"x" * 20_000_000 + b'"}\n')
        say("after")
    elif word == "split":
        data = json.dumps({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": {
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "déjà 漢字 🎉"}}}}, ensure_ascii=False).encode()
        for i in range(0, len(data)):
            raw(data[i:i + 1])
        raw(b"\n")
    elif word == "child":
        child = subprocess.Popen(["sleep", "600"])
        say(f"child {child.pid}")
    elif word == "withdraw":
        ask("session/request_permission", wait=False, toolCall={"toolCallId": "p"},
            options=[{"optionId": "a", "name": "A", "kind": "allow_once"}])
        time.sleep(float(rest))
        send(method="$/cancel_request", params={"requestId": last_id})
        say(json.dumps(read()))
    elif word == "wide":
        say("漢字" * 60 + " " + "x" * 200 + "\n# Title\n```\ncode\n```\nend")
    else:
        say(f"echo: {text}")
    return "end_turn"


if "stubborn" in flags:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
if "crash" in flags:
    sys.exit("cannot find module 'x'")
if "no-gateway" in flags:
    print("Error: connect ECONNREFUSED 127.0.0.1:18977\n    at TCPConnectWrap.afterConnect\n\nNode.js v24.16.0", file=sys.stderr)
    sys.exit(1)
if "deaf" in flags:
    time.sleep(600)
if "chatty" in flags:
    raw(b"Welcome to the agent!\n" * 300)
    time.sleep(600)
if "banner" in flags:
    raw(b"Welcome to the agent!\n")
values = {"m": "small", "t": "low"}
signed_in = "sign-in" not in flags or os.path.exists("signed-in")
if "login" in flags:  # its own sign-in screen, run in the terminal
    print("code? ", end="", flush=True)
    if input() != "42":
        sys.exit(1)
    open("signed-in", "w").close()
    sys.exit(0)

while True:
    message = read()
    method, current = message.get("method"), message.get("id")
    params = message.get("params") or {}
    if method == "initialize":
        send(id=current, result={
            "protocolVersion": 2 if "v2" in flags else 1, "agentInfo": {"name": "fake", "version": "9.9"},
            "agentCapabilities": {"loadSession": "load" in flags, **({"sessionCapabilities": {
                **({"resume": {}} if "resume" in flags else {}), **({"systemPrompt": {}} if "system" in flags else {})}}
                if flags & {"resume", "system"} else {})},
            "authMethods": [{"id": "web", "name": "Browser"}, {"id": "tty", "name": "Terminal", "type": "terminal", "args": ["login"]}]
            if "sign-in" in flags else []})
    elif method in ("session/new", "session/load", "session/resume"):
        if "hang-session" in flags:
            time.sleep(600)
        if not signed_in and "late" not in flags:
            send(id=current, error={"code": -32000, "message": "Authentication required"})
            continue
        if "refuse-system" in flags and "systemPrompt" in params or "forget" in flags and method != "session/new":
            send(id=current, error={"code": -32602, "message": "too long" if "systemPrompt" in params else "no such session"})
            continue
        session = params.get("sessionId", session)
        if method == "session/load":
            say("OLD CONVERSATION")
        send(id=current, result={"sessionId": session, **({} if "bare" in flags else {"models": {
            "currentModelId": "old", "availableModels": [{"modelId": "old", "name": "Old"}, {"modelId": "new", "name": "New"}]}}
            if "models" in flags else {"configOptions": config()})})
        update("available_commands_update", availableCommands=[])
    elif method == "session/set_config_option":
        if "refuse-model" in flags:
            send(id=current, error={"code": -32602, "message": "not on your plan"})
        else:
            values[params["configId"]] = params["value"]
            send(id=current, result={"configOptions": config(values["m"], values["t"])})
    elif method == "session/set_model":
        send(id=current, result={})
    elif method == "authenticate":
        print("Open https://example.com/device and type AB-12", file=sys.stderr, flush=True)
        time.sleep(0.3)
        signed_in = True
        send(id=current, result={})
    elif method == "session/prompt" and not signed_in:
        send(id=current, error={"code": -32000, "message": "Authentication required"})
    elif method == "session/prompt":
        reason = turn(params["prompt"][0]["text"])
        if reason:
            send(id=current, result={"stopReason": reason})
