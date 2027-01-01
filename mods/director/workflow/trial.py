"""A test of a workflow: a copy of it in which nothing can leave n8n (see CONTRACT.md, "A test run").

Only the steps of a short list run as they are. Every other step, known or not, is replaced before n8n sees the copy: by a call
that Director's bridge checks and answers without doing anything, or by a few lines that give sample data.
Nothing here talks to n8n or to the disk.
"""
from __future__ import annotations

import copy
import json
import re
from functools import lru_cache

from . import graph, ready
from .graph import BASE

LIMIT = 60  # seconds: a loop that a chosen branch never leaves ends here
SAMPLE_BYTES = 200_000
DETAILS = 12
START = "Test starts here"
# Steps that only look at their items: no network, no file, no memory between runs, no program of their own.
PURE = {BASE + k for k in ("if switch filter merge splitInBatches splitOut limit noOp stopAndError compareDatasets set aggregate summarize "
                           "sort removeDuplicates dateTime renameKeys html markdown xml").split()}
ASKS = ("dev", "lead", "ask", "command")
STAND_IN = {"test": True}


# ---------------------------------------------------------------- what may run


def nameless(code: str) -> str:
    """Code without the names of the steps it reads: a renamed step changes them."""
    return re.sub(r"\$\(\s*(['\"`])(?:\\.|(?!\1).)*\1\s*\)", "$()", code)


@lru_cache(maxsize=1)
def shipped() -> tuple[set[tuple], dict[str, object]]:
    """The code that comes with Director, and the sample data of its examples by the id of their step."""
    code, samples = set(), {}
    for flow in [*ready.files("example").values(), *ready.files("piece").values()]:
        given = flow["meta"]["director"].get("samples") or {}
        for node in graph.nodes_of(flow):
            p = graph.params(node)
            if node["type"] == BASE + "code":
                code.add((nameless(p["jsCode"]), p.get("mode")))
            if node["name"] in given:
                samples[node["id"]] = given[node["name"]]
    return code, samples


def runs(node: dict) -> bool:
    """Whether a step runs as it is in a test. In doubt it does not."""
    kind, p = node.get("type"), graph.params(node)
    if node.get("credentials"):
        return False
    if kind == BASE + "code":  # n8n lets code call the network, so only code we know runs
        return set(p) <= {"jsCode", "mode"} and isinstance(p.get("jsCode"), str) and (nameless(p["jsCode"]), p.get("mode")) in shipped()[0]
    if kind not in PURE:
        return False
    if kind == BASE + "removeDuplicates":  # its other operations remember, or forget, what earlier runs took
        return p.get("operation", "removeDuplicateInputItems") == "removeDuplicateInputItems"
    # Two of them can hold a program: a sort by code, and a merge by SQL.
    return not (kind == BASE + "sort" and p.get("type", "simple") not in ("simple", "random")) \
        and not (kind == BASE + "merge" and p.get("mode", "append") not in ("append", "combine", "chooseBranch"))


def choices(node: dict, used: int) -> list[str] | None:
    """The outputs a person can choose between. A loop is not one: it would never end."""
    found = graph.outputs_of(node, used)
    return found if len(found) > 1 and node.get("type") != BASE + "splitInBatches" and not graph.is_trigger(node) else None


# ---------------------------------------------------------------- the copy


def script(sample: object) -> str:
    """Code that gives the sample: a list once, as it is, and one object for each item that comes in."""
    text = json.dumps(json.dumps(sample))  # read by JSON.parse, so no word of it is ever code
    if isinstance(sample, list):
        return f"const last = $input.all().length - 1;\nreturn JSON.parse({text}).map((json, i) => ({{ json, pairedItem: Math.min(i, last) }}));"
    return f"return $input.all().map((_, i) => ({{ json: JSON.parse({text}), pairedItem: i }}));"


def answer_script(sample: object) -> str:
    """What a Wait step gives out once it has its answer: the sample, else the one that the bridge sent along."""
    text = json.dumps(json.dumps(sample if isinstance(sample, dict) else {"ok": True, **STAND_IN}))
    return ("const said = $input.first().json;\nreturn [{ json: { headers: {}, params: {}, query: {}, "
            f"body: {'' if isinstance(sample, dict) else 'said.answer ?? said.body?.answer ?? '}JSON.parse({text}) }}, pairedItem: 0 }}];")


def code_step(text: str) -> dict:
    return {"type": BASE + "code", "typeVersion": 2, "parameters": {"jsCode": text}}


def bridge_step(node: dict, address: str, credential: dict) -> dict:
    """The same words, sent to an address that only answers what would happen. Nothing else of the step is kept: an option of a
    request can send it elsewhere."""
    p = graph.params(node)
    kept = {k: p[k] for k in ("sendBody", "contentType", "specifyBody", "bodyParameters", "jsonBody", "body", "rawContentType") if k in p}
    answer = (p.get("options") or {}).get("response") if isinstance(p.get("options"), dict) else None
    return {"type": graph.HTTP, "typeVersion": node.get("typeVersion", 4.2), "credentials": {"httpHeaderAuth": credential},
            "parameters": {**copy.deepcopy(kept), "method": p.get("method", "GET"), "url": address, "authentication": "genericCredentialType",
                           "genericAuthType": "httpHeaderAuth", "options": {"response": copy.deepcopy(answer)} if answer else {}}}


def asks_later(node: dict) -> bool:
    return "resume" in json.dumps([graph.params(node).get("bodyParameters"), graph.params(node).get("jsonBody")])


def probe(node: dict) -> dict | None:
    """A step beside one that is held back, which only works out the settings it would have used."""
    rows = [f for f in graph.fields_of(node) if isinstance(f["value"], str) and f["value"].startswith("=")][:DETAILS]
    if not rows:
        return None
    return {"type": BASE + "set", "typeVersion": 3.4, "onError": "continueRegularOutput",
            "parameters": {"mode": "manual", "includeOtherFields": False, "options": {"dotNotation": False, "ignoreConversionErrors": True},
                           "assignments": {"assignments": [{"id": str(i), "name": f["path"], "type": "string", "value": f["value"]}
                                                           for i, f in enumerate(rows)]}}}


def sample_for(node: dict, call: str | None, given: dict[str, object], pinned: dict, past: dict[str, list]) -> tuple[object, str]:
    """The data a held step gives, and where it comes from: you, n8n's pinned data, the example, or the last run that succeeded."""
    name, known = node["name"], shipped()[1]
    if name in given:
        return given[name], "given"
    later = call in ASKS and asks_later(node)  # its data is only the word that it was taken: the answer comes after
    rows = [r.get("json") if isinstance(r, dict) and isinstance(r.get("json"), dict) else r for r in pinned.get(name) or [] if isinstance(r, dict)]
    if rows and not later:
        return rows, "pinned"
    if node.get("id") in known:
        return known[node["id"]], "example"
    if past.get(name) and not later and len(json.dumps(past[name])) <= SAMPLE_BYTES:
        return past[name], "last run"
    return None, "director" if call else "none"


def trigger_item(node: dict, sample: object, inputs: object) -> object:
    """What a trigger hands over, in the shape n8n gives it."""
    kind = str(node.get("type", "")).replace(BASE, "")
    value = inputs if inputs is not None else sample
    if kind == "webhook" and not (isinstance(value, list) or (inputs is None and isinstance(value, dict) and "body" in value)):
        return {"headers": {}, "params": {}, "query": {}, "body": value if value is not None else {}}
    if value is None:
        return {"timestamp": "2026-01-01T02:00:00.000+00:00"} if kind == "scheduleTrigger" else {}
    return value if isinstance(value, (dict, list)) else {"value": value}


def starting_point(flow: dict, inputs: object) -> dict:
    """The trigger of a test. Any will do: what it hands over is a sample."""
    found = [n for n in graph.nodes_of(flow) if graph.is_trigger(n) and not n.get("disabled")]
    if not found:
        raise graph.Refused("Nothing starts this workflow. Add a “Start by hand” step.")
    hand = [n for n in found if n.get("type") in (BASE + "manualTrigger", BASE + "scheduleTrigger")]
    other = [n for n in found if n not in hand]
    return (other or hand if inputs is not None else sorted(hand, key=lambda n: n["type"] != BASE + "manualTrigger") or other)[0]


def build(flow: dict, test: str, *, bridge: str | None, credential: dict | None, given: dict[str, object], take: dict[str, int], inputs: object,
          past: dict[str, list]) -> tuple[dict, list[dict]]:
    """The copy to run, and what each step of the workflow is in it."""
    nodes = [n for n in graph.nodes_of(flow) if n.get("type") != graph.NOTE and isinstance(n.get("name"), str)]
    names, all_links = {n["name"] for n in nodes}, [x for x in graph.links(flow) if x[4] == "main"]
    helpers = {a for a, _, _, _, kind in graph.links(flow) if kind != "main"} - {a for a, *_ in all_links}
    first, pinned = starting_point(flow, inputs), flow.get("pinData") if isinstance(flow.get("pinData"), dict) else {}

    def free(name: str) -> str:
        while name in names:
            name += "·"
        names.add(name)
        return name

    start, made, steps, beside, single = free(START), [], [], {}, {}
    for index, node in enumerate(nodes):
        name, call = node["name"], graph.bridge_call(node, bridge)
        used = max((i + 1 for a, i, *_ in all_links if a == name), default=0)
        step = {"id": str(node.get("id") or name), "name": name, "how": "held", "call": call, "sample": None, "choices": choices(node, used), "took": take.get(name)}
        new = {k: copy.deepcopy(node[k]) for k in ("id", "name", "position", "disabled", "executeOnce", "alwaysOutputData", "onError", "continueOnFail") if k in node}
        quiet = {"type": BASE + "noOp", "typeVersion": 1, "parameters": {}}
        if node.get("disabled") or name in helpers or (graph.is_trigger(node) and node is not first):
            step["how"] = "off"
            new.update(quiet)
        elif name in take:  # the branch was chosen, so what decides it does not run
            step["how"] = "chosen"
            single[name] = take[name]
            new.update(quiet)
        elif node is first:
            sample, source = sample_for(node, None, given, pinned, past)
            step.update(how="start", sample="given" if inputs is not None else None if source == "none" else source)
            new.update(code_step(script(trigger_item(node, sample, inputs))))
        elif call and credential and bridge:
            sample, step["sample"] = sample_for(node, call, given, pinned, past)
            step["reply"] = sample[0] if isinstance(sample, list) and sample else sample
            new.update(bridge_step(node, f"{bridge}/v1/test/{test}/{index}", credential))
        elif runs(node):
            step["how"] = "runs"
            new.update({k: copy.deepcopy(node[k]) for k in ("type", "typeVersion", "parameters") if k in node})
        else:
            new.update(stand_in(node, step, given, pinned, past))
            single[name] = 0
            extra = probe(node)
            if extra:
                beside[name] = free(f"{name} (would)")
                spot = node.get("position") if isinstance(node.get("position"), list) and len(node["position"]) == 2 else [0, 0]
                made.append({**extra, "id": f"would-{index}", "name": beside[name], "position": [spot[0], spot[1] + 40]})
        step["probe"] = beside.get(name)
        made.append(new)
        steps.append(step)
    made.append({"id": "test-start", "name": start, "type": BASE + "manualTrigger", "typeVersion": 1, "position": [-400, 0], "parameters": {}})
    connections: dict[str, dict] = {start: {"main": [[{"node": first["name"], "type": "main", "index": 0}]]}}
    idle = {s["name"] for s in steps if s["how"] == "off" and not next(n for n in nodes if n["name"] == s["name"]).get("disabled")}
    for a, out, b, into, _ in all_links:
        if a not in names or b not in names or a in idle or (a in single and single[a] != out):
            continue
        outs = connections.setdefault(a, {"main": []})["main"]
        at = 0 if a in single else out
        while len(outs) <= at:
            outs.append([])
        outs[at] += [{"node": t, "type": "main", "index": i} for t, i in ((b, into), (beside.get(b), 0)) if t]
    old = flow.get("settings") if isinstance(flow.get("settings"), dict) else {}
    return {"name": graph.one_line(f"Director test {test} · {flow.get('name')}", 128), "nodes": made, "connections": connections,
            # Not the workflow that handles its errors, nor anything else a setting can call.
            "settings": {**{k: old[k] for k in ("executionOrder", "timezone") if k in old}, "availableInMCP": True, "saveManualExecutions": True,
                         "saveDataSuccessExecution": "all", "saveDataErrorExecution": "all", "executionTimeout": LIMIT}}, steps


def stand_in(node: dict, step: dict, given: dict, pinned: dict, past: dict) -> dict:
    """What takes the place of a step that would reach outside n8n, wait or remember."""
    kind, p = str(node.get("type", "")).replace(BASE, ""), graph.params(node)
    sample, step["sample"] = sample_for(node, None, given, pinned, past if kind != "wait" else {})
    if kind == "wait" and p.get("resume") in ("webhook", "form"):
        step["sample"] = step["sample"] if step["sample"] in ("given", "example") else None
        return code_step(answer_script(sample))
    if kind in ("wait", "removeDuplicates", "respondToWebhook") and step["sample"] not in ("given", "pinned"):
        step["sample"] = None
        return {"type": BASE + "noOp", "typeVersion": 1, "parameters": {}}  # its items go through
    return code_step(script(STAND_IN if sample is None else sample))


# ---------------------------------------------------------------- what it says


def would(node: dict, call: str | None, known: dict[str, str]) -> tuple[str | None, list[dict]]:
    """What a held step would do, with the settings it would have used: a sentence, and each setting worked out."""
    kind, done = str(node.get("type", "")).replace(BASE, ""), copy.deepcopy(node)
    done["parameters"] = graph.params(done)
    for path, value in known.items():
        graph.assign(done["parameters"], path, value)
    shown = graph.fields_of(done)
    details = [{"label": f["label"], "value": graph.hide(f["value"])[:2000]} for f in shown if f["path"] in known and isinstance(f["value"], str)]  # fields_of leaves secrets out
    about, label = graph.summary_of(done, None, shown), graph.type_label(str(node.get("type", "")))
    if node.get("type") == BASE + "manualTrigger":
        return None, details
    if graph.is_trigger(node):
        return f"Would start it: {graph.trigger_words(node)}", details
    if kind == "wait":
        return "Would wait for the answer" if p_resume(node) in ("webhook", "form") else f"Would wait: {about}", details
    if kind == "removeDuplicates":
        return "Would skip what earlier runs already took. In a test, everything is new", details
    if kind == "respondToWebhook":
        return "Would answer the tool that called", details
    if kind in ("code", "function", "functionItem"):
        return "Would run its code", details
    if kind in ("sort", "merge"):
        return f"Would run the code of “{label}”", details
    if kind == "httpRequest":
        return f"Would send: {about}", details
    return f"Would run: {label}" + (f" · {about}" if about else ""), details


def p_resume(node: dict) -> object:
    return graph.params(node).get("resume", "timeInterval")


def view(flow: dict, test: str, steps: list[dict], execution: dict) -> dict:
    """The run of the copy, told with the steps of the workflow it stands for."""
    data = execution.get("data") if isinstance(execution.get("data"), dict) else {}
    result = data.get("resultData") or {}
    ran = result.get("runData") or {}
    told = {}
    for step in steps:
        turns = copy.deepcopy(ran.get(step["name"]) or [])
        for turn in turns:
            outs = (turn.get("data") or {}).get("main")
            if step["how"] == "chosen" and outs:
                turn["data"]["main"] = [[] for _ in range(step["took"])] + outs
        if turns:
            told[step["name"]] = turns
    out = graph.run_view({**execution, "workflowId": flow.get("id"), "workflowData": flow, "data": {"resultData": {"runData": told, "error": result.get("error")}}})
    nodes = {str(n.get("name")): n for n in graph.nodes_of(flow)}
    for row, step in zip(out["nodes"], steps):
        row.update(how=step["how"], would=None, details=[], sample=step["sample"], choices=step["choices"], took=step["took"],
                   order=min((t.get("executionIndex", 0) for t in ran.get(step["name"]) or [] if isinstance(t, dict)), default=None))
        if step["how"] not in ("held", "start") or row["state"] not in ("success", "error"):
            continue
        if step["call"]:
            row["would"] = said_by_bridge(ran.get(step["name"]) or [])
        known = {k: v for k, v in first_item(ran.get(step["probe"]) or []).items() if isinstance(v, str)} if step["probe"] else {}
        if not row["would"]:
            row["would"], row["details"] = would(nodes[step["name"]], step["call"], known)
    return {**out, "id": f"test-{test}", "test": True, "mode": "test", "retry_of": None, "error": graph.hide(out["error"]) if out["error"] else None}


def first_item(turns: list[dict]) -> dict:
    """The last time a step ran, the first thing it gave."""
    try:
        found = turns[-1]["data"]["main"][0][0]["json"]
    except (LookupError, TypeError):
        return {}
    return found if isinstance(found, dict) else {}


def said_by_bridge(turns: list[dict]) -> str | None:
    found = first_item(turns)
    found = found["body"] if isinstance(found.get("body"), dict) else found
    return found["would"] if isinstance(found.get("would"), str) else None


# ---------------------------------------------------------------- what the bridge answers


def reply(call: dict, kind: str, later: bool, sample: object, commands: bool) -> dict:
    """What a call would do and a plausible answer to it. call holds its input, checked as for a real one."""
    title, text = call.get("title"), ""
    if kind == "dev":
        who = f" ({call['member']})" if call.get("member") else ""
        text, answer = f"Would ask a dev{who}: {title}", {"ok": True, "status": "done", "summary": "Test: no dev worked on this.", "ticket": "T-0", "branch": "director/test"}
    elif kind == "lead":
        text, answer = f"Would ask the lead: {title}", {"ok": True, "status": "done" if later else "open", "summary": "Test: the lead was not asked." if later else "", "ticket": "T-0"}
    elif kind == "ask":
        text = f"Would ask you: {call['question']} ({' · '.join(row[0] for row in call['options'])})"
        answer = {"ok": True, "status": "answered", "answer": call["recommend"], "text": None, "decision": "D-0", "ticket": "T-0"}
    elif kind == "command":
        text = "Would run: " + " ".join(call["argv"]) + (f", on {call['branch']}" if call.get("branch") else "")
        text += "" if commands else ". Commands are off in this project: a real run stops here"
        answer = {"ok": True, "code": 0, "output": "Test: this command did not run."}
    elif kind == "ticket":
        text, answer = f"Would add a ticket for {'you' if call['assignee'] == 'user' else 'the lead' if call['assignee'] == 'lead' else 'a dev'}: {title}", {"ok": True, "ticket": "T-0"}
    else:
        text = "Would read the open tickets"
        answer = {"tickets": [{"id": "T-0", "title": "A sample ticket", "status": "review", "assignee": "user", "dev": None, "member": None,
                               "updated_at": "2026-01-01T09:00:00Z", "questions": 1}]}
    answer = {**answer, **(sample if isinstance(sample, dict) else {}), **STAND_IN}
    text = graph.one_line(text, 400)
    return {"id": "test", "status": "accepted", "would": text, "answer": answer, **STAND_IN} if later else {**answer, "would": text}
