"""n8n's workflow JSON as the small graph Director shows, and small edits back (see CONTRACT.md, "Workflows").

Nothing here talks to n8n or to the disk.
"""
from __future__ import annotations

import copy
import json
import re
import unicodedata
import uuid
from datetime import datetime, timezone

OUTPUT_BYTES = 64 * 1024
MAX_NODES = 500
BRIDGE = "http://director.bridge"  # stands for the bridge's address in a file
BRIDGE_CREDENTIAL = "Director bridge"  # and for the project's token
BRIDGE_CALL = re.compile(r"/v1/(dev|lead|ask|ticket|tickets|command)/?")

NODE_KEYS = {"id", "name", "webhookId", "disabled", "notesInFlow", "notes", "type", "typeVersion", "executeOnce", "alwaysOutputData",
             "retryOnFail", "maxTries", "waitBetweenTries", "continueOnFail", "onError", "position", "parameters", "credentials"}
SETTING_KEYS = {"saveExecutionProgress", "saveManualExecutions", "saveDataErrorExecution", "saveDataSuccessExecution", "executionTimeout",
                "errorWorkflow", "timezone", "executionOrder", "callerPolicy", "callerIds", "timeSavedMode", "timeSavedPerExecution",
                "redactionPolicy", "redactCallerExecutions", "availableInMCP"}

BASE = "n8n-nodes-base."
NOTE = BASE + "stickyNote"
HTTP = BASE + "httpRequest"
GROUPS = {
    "flow": "if switch filter merge wait splitInBatches splitOut limit noOp executeWorkflow stopAndError compareDatasets respondToWebhook",
    "data": "set aggregate summarize sort removeDuplicates itemLists dateTime renameKeys html markdown xml crypto convertToFile "
            "extractFromFile spreadsheetFile dataTable postgres mySql microsoftSql mongoDb redis questDb timescaleDb crateDb snowflake "
            "readWriteFile compression",
    "code": "code function functionItem executeCommand ssh",
}
GROUP_OF = {BASE + name: group for group, names in GROUPS.items() for name in names.split()}
TRIGGERS = {BASE + n for n in ("webhook", "start", "cron", "interval", "emailReadImap")}
LABELS = {BASE + k: v for k, v in {
    "manualTrigger": "Start by hand", "scheduleTrigger": "Schedule", "if": "If", "noOp": "Do nothing", "set": "Edit fields",
    "httpRequest": "HTTP request", "splitInBatches": "Loop", "postgres": "Postgres", "mySql": "MySQL", "mongoDb": "MongoDB",
    "github": "GitHub", "githubTrigger": "GitHub event", "gitlab": "GitLab", "respondToWebhook": "Answer the webhook",
    "executeWorkflow": "Run a workflow", "executeWorkflowTrigger": "Called by a workflow", "stopAndError": "Stop with an error",
    "formTrigger": "Form", "errorTrigger": "When a workflow fails", "emailReadImap": "New email", "html": "HTML", "xml": "XML"}.items()}
AGENT_LABELS = {"dev": "Ask a dev", "lead": "Ask the lead", "ask": "Ask you", "ticket": "Add a ticket", "tickets": "List tickets",
                "command": "Run a command"}
# Nodes that never work without a credential.
NEEDS = {BASE + k: v for k, v in {
    "postgres": "postgres", "mySql": "mySql", "mongoDb": "mongoDb", "redis": "redis", "github": "githubApi", "githubTrigger": "githubApi",
    "gitlab": "gitlabApi", "slack": "slackApi", "gmail": "gmailOAuth2", "googleSheets": "googleSheetsOAuth2Api", "notion": "notionApi",
    "linear": "linearApi", "jira": "jiraSoftwareCloudApi", "airtable": "airtableTokenApi", "telegram": "telegramApi"}.items()}

SECRET_NAME = re.compile(r"pass(word|wd|phrase)?$|secret|token|api.?key|authori[sz]ation|credential|private.?key|cookie|signature", re.I)
SECRET_VALUE = re.compile(r"\b(Bearer|Basic)\s+[\w.+/=-]{8,}|\b(sk|pk|rk)[-_][\w-]{12,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bxox[abeoprs]-[\w-]{10,}"
                          r"|\bAKIA[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.|://[^/\s:@{}]+:[^/\s@{}]+@|-----BEGIN [A-Z ]*PRIVATE KEY"
                          r"|[?&](api_?key|token|access_token|secret|password|signature)=[^&\s{]{6,}", re.I)
# Settings that decide which other settings exist, or n8n's own bookkeeping.
STRUCTURE = {"id", "type", "resource", "operation", "mode", "authentication", "genericAuthType", "nodeCredentialType", "specifyBody",
             "specifyHeaders", "specifyQuery", "sendBody", "sendHeaders", "sendQuery", "contentType", "language", "operator", "version",
             "caseSensitive", "typeValidation", "looseTypeValidation", "cachedResultName", "cachedResultUrl", "schema",
             "matchingColumns", "defineBelow", "resume", "responseMode", "renameOutput", "notice", "singleValue", "bodyContentType",
             "attemptToConvertTypes", "convertFieldsToString", "mappingMode", "incomingAuthentication", "webhookNotice"}
CODE = {"jsCode", "pythonCode", "functionCode", "query", "jsonBody", "jsonOutput", "jsonHeaders", "jsonQuery", "command"}
METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]
CHOICES = {"method": METHODS, "httpMethod": METHODS, "requestMethod": METHODS, "combinator": ["and", "or"],
           "unit": ["seconds", "minutes", "hours", "days"]}
FIELD_LABELS = {"url": "Address", "jsCode": "Code", "pythonCode": "Code", "query": "Query", "httpMethod": "Method", "triggerAtHour": "Hour",
                "triggerAtMinute": "Minute", "leftValue": "Value", "rightValue": "Compared with", "combinator": "Match", "jsonBody": "Body",
                "expression": "Cron expression", "triggerAtDayOfMonth": "Day of the month", "field": "Repeat", "owner": "Owner",
                "repository": "Repository"}
SCHEDULE = {  # the settings of each kind of interval, with n8n's defaults
    "seconds": [("secondsInterval", 30)], "minutes": [("minutesInterval", 5)],
    "hours": [("hoursInterval", 1), ("triggerAtMinute", 0)],
    "days": [("daysInterval", 1), ("triggerAtHour", 0), ("triggerAtMinute", 0)],
    "weeks": [("weeksInterval", 1), ("triggerAtHour", 0), ("triggerAtMinute", 0)],
    "months": [("monthsInterval", 1), ("triggerAtDayOfMonth", 1), ("triggerAtHour", 0), ("triggerAtMinute", 0)],
    "cronExpression": [("expression", "")]}
DAYS = ("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")


class Failure(Exception):
    """A sentence for the user, with the command's exit code."""
    code = 1


class Invalid(Failure):
    """A value that cannot be used."""
    code = 2


class Unknown(Failure):
    """No workflow or run has this id."""
    code = 3


class Refused(Failure):
    """Changed meanwhile, or not possible in this state."""
    code = 4


class Down(Failure):
    """n8n is not set up or not running."""
    code = 5


# ---------------------------------------------------------------- reading


def visible(text: str) -> str:
    """Without what a terminal obeys, what hides or turns text around, and half an emoji, which no file can hold.
    The two joiners stay: emoji and Persian are written with them."""
    return "".join(c for c in text if c.isspace() or c in "\u200c\u200d" or unicodedata.category(c) not in ("Cc", "Cf", "Cs"))


def one_line(value: object, limit: int = 90) -> str:
    text = " ".join(visible(str(value)).split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def words(key: str) -> str:
    """triggerAtHour → Trigger at hour."""
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|[_-]+", " ", key).strip()
    return text[:1].upper() + text[1:].lower() if text else ""


def stamp(value: object) -> str | None:
    """Any time n8n gives (ms or ISO) as UTC seconds."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        moment = datetime.fromtimestamp(value / 1000, timezone.utc)
    elif isinstance(value, str) and value:
        try:
            moment = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
        except ValueError:
            return None
    else:
        return None
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def milliseconds(start: object, end: object) -> int | None:
    try:
        a, b = (datetime.fromisoformat(str(v).replace("Z", "+00:00")) for v in (start, end))
        return max(0, round((b - a).total_seconds() * 1000))
    except (ValueError, TypeError):
        return None


def nodes_of(workflow: dict) -> list[dict]:
    return [n for n in workflow.get("nodes") or [] if isinstance(n, dict)]


def params(node: dict) -> dict:
    found = node.get("parameters")
    return found if isinstance(found, dict) else {}


def is_trigger(node: dict) -> bool:
    kind = str(node.get("type", ""))
    return kind in TRIGGERS or kind.endswith("Trigger")


def bridge_call(node: dict, bridge: str | None = None) -> str | None:
    """Which bridge call a node makes. Only an address written in full counts, never an expression."""
    url = params(node).get("url")
    if node.get("type") != HTTP or not isinstance(url, str):
        return None
    for base in filter(None, (BRIDGE, bridge)):
        if url.startswith(base + "/"):
            match = BRIDGE_CALL.fullmatch(url[len(base):])
            return match[1] if match else None
    return None


def uses_bridge(workflow: dict, bridge: str | None) -> bool:
    return any(bridge_call(n, bridge) and not n.get("disabled") for n in nodes_of(workflow))


def type_label(kind: str) -> str:
    name = kind.rsplit(".", 1)[-1]
    if kind in LABELS:
        return LABELS[kind]
    if name.endswith("Trigger") and name != "Trigger":
        return words(name[:-7]) + " event"
    return words(name) or "Step"


def group_of(node: dict, call: str | None) -> str:
    kind = str(node.get("type", ""))
    if call:
        return "agent"
    if is_trigger(node):
        return "trigger"
    if kind in GROUP_OF:
        return GROUP_OF[kind]
    return "agent" if "langchain" in kind else "app"


def outputs_of(node: dict, used: int) -> list[str]:
    """The label of each output. `used` is how many the links already need."""
    kind, p = str(node.get("type", "")).replace(BASE, ""), params(node)
    if kind == "if":
        labels = ["true", "false"]
    elif kind == "splitInBatches":
        labels = ["done", "loop"]
    elif kind == "compareDatasets":
        labels = ["in A only", "same", "different", "in B only"]
    elif kind == "stopAndError":
        labels = []
    elif kind == "switch":
        if p.get("mode") == "expression":
            count = p.get("numberOutputs", 4)
            labels = [str(i) for i in range(count if isinstance(count, int) and 0 < count <= 50 else 4)]
        else:
            rules = p.get("rules") if isinstance(p.get("rules"), dict) else {}
            rows = rules.get("values") or rules.get("rules") or []
            labels = [str((r.get("outputKey") if isinstance(r, dict) else None) or i) for i, r in enumerate(rows)]
            if (p.get("options") or {}).get("fallbackOutput") == "extra":
                labels.append("other")
    else:
        labels = [""]
    if node.get("onError") == "continueErrorOutput":
        labels = ["success" if x == "" else x for x in labels] + ["error"]
    if used > len(labels):
        labels += [str(i) for i in range(len(labels), used)]
        labels = ["0" if x == "" else x for x in labels]
    return labels


def inputs_of(node: dict) -> int:
    kind = str(node.get("type", ""))
    if is_trigger(node):
        return 0
    if kind == BASE + "merge":
        count = params(node).get("numberInputs", 2)
        return count if isinstance(count, int) and 1 < count <= 10 else 2
    return 2 if kind == BASE + "compareDatasets" else 1


def links(workflow: dict):
    """Every link as (from name, output, target name, input, type)."""
    connections = workflow.get("connections")
    for source, kinds in (connections.items() if isinstance(connections, dict) else ()):
        for kind, outs in (kinds.items() if isinstance(kinds, dict) else ()):
            for index, targets in enumerate(outs or []):
                for target in targets or []:
                    if isinstance(target, dict) and isinstance(target.get("node"), str):
                        yield source, index, target["node"], target.get("index", 0), kind


# ---------------------------------------------------------------- what starts it


def clock(hour: object, minute: object) -> str:
    return f"{hour:02d}:{minute:02d}" if isinstance(hour, int) and isinstance(minute, int) else f"{hour}:{minute}"


def every(count: object, unit: str) -> str:
    return f"Every {unit}" if count == 1 else f"Every {count} {unit}s"


def cron_words(expression: str) -> str:
    parts = expression.split()
    if len(parts) == 6 and parts[0] == "0":
        parts = parts[1:]
    if len(parts) == 5 and parts[2:4] == ["*", "*"]:
        minute, hour, day = parts[0], parts[1], parts[4]
        step = re.fullmatch(r"\*/(\d+)", minute)
        if step and hour == day == "*":
            return every(int(step[1]), "minute")
        if minute.isdigit() and hour == day == "*":
            return "Every hour" if minute == "0" else f"Every hour at minute {int(minute)}"
        if minute.isdigit() and hour.isdigit():
            when = clock(int(hour), int(minute))
            if day == "*":
                return f"Every day at {when}"
            if day.upper() in ("1-5", "MON-FRI"):
                return f"Every weekday at {when}"
            if day.isdigit() and int(day) <= 7:
                return f"Every {DAYS[int(day) % 7]} at {when}"
    return f"On the schedule {one_line(expression, 40)}" if expression.strip() else "On a schedule"


def interval_words(rule: dict) -> str:
    kind = rule.get("field", "days")
    if kind not in SCHEDULE:
        return "On a schedule"
    v = {k: rule.get(k, default) for k, default in SCHEDULE[kind]}
    if kind == "cronExpression":
        return cron_words(str(v["expression"]))
    if kind in ("seconds", "minutes"):
        return every(v[kind + "Interval"], kind[:-1])
    if kind == "hours":
        return every(v["hoursInterval"], "hour") + (f" at minute {v['triggerAtMinute']}" if v["triggerAtMinute"] else "")
    when = clock(v["triggerAtHour"], v["triggerAtMinute"])
    if kind == "days":
        return f"{every(v['daysInterval'], 'day')} at {when}"
    if kind == "weeks":
        days = rule.get("triggerAtDay")
        days = [DAYS[d % 7] for d in days if isinstance(d, int)] if isinstance(days, list) else []
        if v["weeksInterval"] == 1:
            return f"Every {' and '.join(days) or 'Sunday'} at {when}"
        return f"{every(v['weeksInterval'], 'week')} on {' and '.join(days) or 'Sunday'} at {when}"
    return f"{every(v['monthsInterval'], 'month')} on day {v['triggerAtDayOfMonth']} at {when}"


def trigger_words(node: dict) -> str:
    """n8n keeps what an agent wrote: a value that cannot be read must not hide the other workflows."""
    try:
        return read_trigger(node)
    except (TypeError, ValueError, LookupError, AttributeError):
        return "Unknown trigger"


def read_trigger(node: dict) -> str:
    kind, p = str(node.get("type", "")).replace(BASE, ""), params(node)
    if kind in ("manualTrigger", "start"):
        return "By hand"
    if kind == "scheduleTrigger":
        rows = (p.get("rule") or {}).get("interval") if isinstance(p.get("rule"), dict) else None
        return ", ".join(interval_words(r) for r in rows or [{}] if isinstance(r, dict)) or "On a schedule"
    if kind == "cron":
        return "On a schedule"
    if kind == "webhook":
        return f"When {p.get('httpMethod', 'GET')} /{one_line(p.get('path', ''), 40)} is called"
    if kind == "formTrigger":
        return "When its form is sent"
    if kind == "executeWorkflowTrigger":
        return "When another workflow calls it"
    if kind == "errorTrigger":
        return "When a workflow fails"
    if kind == "emailReadImap":
        return "When an email arrives"
    if kind.endswith("chatTrigger"):
        return "When a chat message arrives"
    if kind == "githubTrigger":
        events = ", ".join(str(e).replace("_", " ") for e in p.get("events") or [] if e != "*")
        return f"On GitHub: {one_line(events, 50)}" if events else "On any GitHub event"
    return "On " + type_label(str(node.get("type", ""))).replace(" event", "") + " events"


def trigger_sentence(workflow: dict) -> str:
    """What starts it. Starting by hand is only worth saying when nothing else does."""
    found = [trigger_words(n) for n in nodes_of(workflow) if is_trigger(n) and not n.get("disabled")]
    other = [t for t in dict.fromkeys(found) if t != "By hand"]
    return " · ".join(other) or ("By hand" if found else "Nothing starts it")


# ---------------------------------------------------------------- settings worth showing


def field(path: str, label: str, value: object, key: str = "", choices: list | None = None) -> dict | None:
    """One editable setting, or None when it may hold a secret."""
    if isinstance(value, bool):
        kind = "toggle"
    elif isinstance(value, (int, float)):
        kind = "number"
    elif isinstance(value, str):
        if SECRET_VALUE.search(value):
            return None
        kind = "code" if key in CODE else "text"
        if choices and not value.startswith("="):
            kind = "select"
    else:
        return None
    return {"path": path, "label": label, "kind": kind, "value": value, "options": choices if kind == "select" else None}


def walk(value: object, path: str, label: str, key: str, out: list[dict], depth: int = 0) -> None:
    if len(out) >= 60 or depth > 6 or key in STRUCTURE or SECRET_NAME.search(key):
        return
    if isinstance(value, dict):
        if value.get("__rl"):  # a value picked from a list, by id or by name
            found = field(f"{path}.value", label, value.get("value"), key)
            if found:
                out.append(found)
            return
        # {name, value} pairs: the name is the label, and tells whether the value is a secret.
        name = value.get("name") if isinstance(value.get("name"), str) else None
        if name is not None and "value" in value:
            if not SECRET_NAME.search(name):
                found = field(f"{path}.value", words(name) or label, value["value"], name)
                if found:
                    out.append(found)
            return
        single = isinstance(value.get("operator"), dict) and value["operator"].get("singleValue")
        for k, v in value.items():
            if "." in k or "[" in k or (isinstance(v, dict) and "typeValidation" in v) or (k == "rightValue" and single):
                continue  # how a comparison is read is not a setting anybody looks for
            walk(v, f"{path}.{k}" if path else k, FIELD_LABELS.get(k) or words(k), k, out, depth + 1)
    elif isinstance(value, list):
        for i, item in enumerate(value):
            walk(item, f"{path}[{i}]", f"{label} {i + 1}" if len(value) > 1 else label, "", out, depth + 1)
    else:
        found = field(path, label, value, key, CHOICES.get(key))
        if found:
            out.append(found)


def fields_of(node: dict, call: str | None = None) -> list[dict]:
    p, out = params(node), []
    if node.get("type") == BASE + "scheduleTrigger":
        rows = (p.get("rule") or {}).get("interval") if isinstance(p.get("rule"), dict) else None
        for i, rule in enumerate((rows or [{}]) if isinstance(rows or [], list) else []):
            kind, base = rule.get("field", "days") if isinstance(rule, dict) else None, f"rule.interval[{i}]"
            if not isinstance(kind, str):
                continue
            out.append(field(f"{base}.field", "Repeat", kind, choices=list(SCHEDULE)))
            out += [field(f"{base}.{k}", FIELD_LABELS.get(k) or words(k), rule.get(k, default)) for k, default in SCHEDULE.get(kind, [])]
        return [f for f in out if f]
    if call:  # the address and the token are Director's
        body = (p.get("bodyParameters") or {}).get("parameters")
        for i, row in enumerate(body if isinstance(body, list) else []):
            if isinstance(row, dict) and row.get("name") not in ("resume", "id"):
                walk(row, f"bodyParameters.parameters[{i}]", "", "", out)
        return out
    walk(p, "", "", "", out)
    return out


def said(value: object) -> str:
    """n8n writes = before a value it has to work out."""
    text = str(value)
    return text[1:] if text.startswith("=") else text


def summary_of(node: dict, call: str | None, shown: list[dict]) -> str:
    kind, p = str(node.get("type", "")).replace(BASE, ""), params(node)
    if call:
        values = {f["label"].lower(): f["value"] for f in shown}
        text = values.get("title") or values.get("question") or values.get("run") or values.get("task") or ""
        who = values.get("member")
        text = said(text)
        return one_line(f"{who}: {text}" if who and text else text or AGENT_LABELS[call])
    if is_trigger(node):
        return trigger_words(node)
    if kind == "wait":
        if p.get("resume") in ("webhook", "form"):
            return "Until it gets an answer"
        if p.get("resume") == "specificTime":
            return one_line(f"Until {p.get('dateTime', '')}")
        return f"{p.get('amount', 5)} {p.get('unit', 'seconds')}"
    if kind == "httpRequest":
        url = next((f["value"] for f in shown if f["path"] == "url"), "")
        return one_line(f"{p.get('method', 'GET')} {said(url)}")
    if kind in ("if", "filter"):
        rows = (p.get("conditions") or {}).get("conditions") if isinstance(p.get("conditions"), dict) else None
        rows = [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []
        if not rows:
            return ""
        operator = rows[0].get("operator") if isinstance(rows[0].get("operator"), dict) else {}
        right = "" if operator.get("singleValue") else f" {said(rows[0].get('rightValue', ''))}"
        text = f"{said(rows[0].get('leftValue', ''))} {words(str(operator.get('operation', ''))).lower()}{right}"
        return "" if SECRET_VALUE.search(text) else one_line(text + (f" (+{len(rows) - 1})" if len(rows) > 1 else ""))
    if kind == "set":
        rows = (p.get("assignments") or {}).get("assignments") if isinstance(p.get("assignments"), dict) else None
        names = [str(r.get("name")) for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []
        return one_line(", ".join(names))
    if isinstance(p.get("operation"), str) or isinstance(p.get("resource"), str):
        done = " ".join(words(str(p[k])).lower() for k in ("operation", "resource") if isinstance(p.get(k), str))
        code = next((f["value"] for f in shown if f["kind"] == "code"), "")
        return one_line(f"{done[:1].upper()}{done[1:]}" + (f": {code}" if code else ""))
    first = next((f for f in shown if isinstance(f["value"], str) and f["value"].strip()), None)
    return one_line(said(first["value"])) if first else ""


# ---------------------------------------------------------------- the graph


def missing_credentials(node: dict, known: dict[str, dict] | None) -> list[dict]:
    """Credentials the node names that this n8n does not hold, or needs and does not name."""
    found = []
    named = node.get("credentials") if isinstance(node.get("credentials"), dict) else {}
    for kind, ref in named.items():
        ref = ref if isinstance(ref, dict) else {"name": str(ref)}
        if known is not None and known.get(str(ref.get("id")), {}).get("type") != kind:
            found.append({"node": node.get("name"), "type": kind, "name": ref.get("name") or None})
    if not named and not node.get("disabled"):
        p, wanted = params(node), NEEDS.get(str(node.get("type")))
        if p.get("authentication") == "genericCredentialType":
            wanted = p.get("genericAuthType") or "httpHeaderAuth"
        elif p.get("authentication") == "predefinedCredentialType":
            wanted = p.get("nodeCredentialType")
        if wanted:
            found.append({"node": node.get("name"), "type": wanted, "name": None})
    return found


def problem_of(node: dict, unknown: set[str], known: dict[str, dict] | None) -> str | None:
    if node.get("type") in unknown:
        return f"This n8n does not have the step “{one_line(node.get('type'), 60)}”. Install its package in n8n, or replace it."
    missing = missing_credentials(node, known)
    if not missing:
        return None
    if missing[0]["name"]:
        return f"The credential “{one_line(missing[0]['name'], 40)}” is not in this n8n. Choose one in n8n."
    return "This step needs a credential. Choose one in n8n."


def graph(workflow: dict, *, bridge: str | None = None, unknown: set[str] = frozenset(), credentials: dict[str, dict] | None = None,
          mine: bool = False) -> dict:
    """The contract's normalized graph."""
    nodes, notes, ids, labels = [], [], {}, {}
    all_links = list(links(workflow))
    for node in nodes_of(workflow):
        name = str(node.get("name", ""))
        position = node.get("position") if isinstance(node.get("position"), list) and len(node["position"]) == 2 else [0, 0]
        node_id = ids[name] = str(node.get("id") or name)
        if node.get("type") == NOTE:
            p = params(node)
            notes.append({"id": node_id, "x": position[0], "y": position[1], "w": p.get("width", 240), "h": p.get("height", 160),
                          "text": str(p.get("content", ""))})
            continue
        call = bridge_call(node, bridge)
        shown = fields_of(node, call)
        used = max((i + 1 for source, i, _, _, kind in all_links if source == name and kind == "main"), default=0)
        side = [kind for source, _, _, _, kind in all_links if source == name and kind != "main"]
        helper = bool(side) and not used  # a model or a tool plugged into an agent carries no items
        labels[name] = [] if helper else outputs_of(node, used)
        named = node.get("credentials") if isinstance(node.get("credentials"), dict) else {}
        nodes.append({
            "id": node_id, "name": name, "type": node.get("type"), "label": AGENT_LABELS[call] if call else type_label(str(node.get("type", ""))),
            "group": group_of(node, call), "x": position[0], "y": position[1], "disabled": bool(node.get("disabled")),
            "summary": summary_of(node, call, shown), "problem": problem_of(node, unknown, credentials),
            "inputs": 0 if helper else inputs_of(node), "outputs": labels[name],
            "credentials": [str(c.get("name") if isinstance(c, dict) else c) for c in named.values()], "fields": shown})
    edges = [{"from": ids[a], "out": out, "to": ids[b], "in": into, "type": kind,
              "label": labels[a][out] if kind == "main" and len(labels.get(a, [])) > max(1, out) else ""}
             for a, out, b, into, kind in all_links if a in ids and b in ids]
    return {"id": workflow.get("id"), "name": workflow.get("name"), "active": bool(workflow.get("active")),
            "archived": bool(workflow.get("isArchived")), "mine": mine, "revision": workflow.get("versionId"),
            "trigger": trigger_sentence(workflow), "updated_at": stamp(workflow.get("updatedAt")),
            "nodes": nodes, "edges": edges, "notes": notes}


# ---------------------------------------------------------------- writing


def body_of(workflow: dict) -> dict:
    """What n8n's API accepts for a workflow it already holds."""
    body = {"name": workflow.get("name"), "connections": workflow.get("connections") or {},
            "nodes": [{k: v for k, v in n.items() if k in NODE_KEYS and v is not None} for n in nodes_of(workflow)],
            "settings": {k: v for k, v in (workflow.get("settings") or {}).items() if k in SETTING_KEYS and v is not None}}
    if workflow.get("nodeGroups"):
        body["nodeGroups"] = workflow["nodeGroups"]
    return body


def parse_upload(text: str) -> tuple[dict, list[str]]:
    """A workflow file as n8n, its template site or a forum post gives it. Returns it cleaned, with what was left out."""
    try:
        data = json.loads(text)
    except (ValueError, RecursionError) as exc:
        raise Invalid(f"This file is not JSON: {exc}.") from exc
    if isinstance(data, list) and len(data) == 1:
        data = data[0]
    for _ in range(2):  # n8n.io wraps it once or twice
        if isinstance(data, dict) and isinstance(data.get("workflow"), dict) and not isinstance(data.get("nodes"), list):
            data = {**data["workflow"], "name": data["workflow"].get("name") or data.get("name")}
    if not isinstance(data, dict) or not isinstance(data.get("nodes"), list) or not isinstance(data.get("connections", {}), dict):
        raise Invalid("This is not an n8n workflow: it has no steps. Export it from n8n with Download.")
    if len(data["nodes"]) > MAX_NODES:
        raise Invalid(f"This workflow has more than {MAX_NODES} steps.")
    names, ids, nodes = set(), set(), []
    for i, node in enumerate(data["nodes"]):
        if not isinstance(node, dict) or not isinstance(node.get("type"), str) or not node["type"] \
                or not isinstance(node.get("name"), str) or not node["name"].strip():
            raise Invalid(f"Step {i + 1} has no name or no type.")
        node = {k: copy.deepcopy(v) for k, v in node.items() if k in NODE_KEYS and v is not None}
        if node["name"] in names:
            raise Invalid(f"Two steps are named “{one_line(node['name'], 60)}”.")
        if not isinstance(node.get("id"), str) or not node["id"] or node["id"] in ids:
            node["id"] = str(uuid.uuid4())
        spot = node.get("position")
        if not isinstance(spot, list) or len(spot) != 2 or not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in spot):
            node["position"] = [i * 220, 0]
        node["parameters"] = params(node)
        node.setdefault("typeVersion", 1)
        names.add(node["name"])
        ids.add(node["id"])
        nodes.append(node)
    dropped = []
    if data.get("pinData"):
        dropped.append("pinned data")  # it would stand in for the real steps
    settings = {k: v for k, v in (data.get("settings") or {}).items() if k in SETTING_KEYS} if isinstance(data.get("settings"), dict) else {}
    if settings.pop("errorWorkflow", None):
        dropped.append("error workflow")  # an id from another n8n
    settings = {"executionOrder": "v1", **settings, "availableInMCP": True, "saveExecutionProgress": True, "saveManualExecutions": True}
    name = one_line(data.get("name") or "Workflow", 128)
    return {"name": name, "nodes": nodes, "connections": copy.deepcopy(data.get("connections") or {}), "settings": settings}, dropped


def to_file(workflow: dict, bridge: str | None) -> dict:
    """The workflow without this machine's addresses, to keep or to share."""
    body = copy.deepcopy(body_of(workflow))
    for node in body["nodes"]:
        if bridge_call(node, bridge):
            node["parameters"]["url"] = f"{BRIDGE}/v1/{bridge_call(node, bridge)}"
            node["credentials"] = {"httpHeaderAuth": {"id": "director-bridge", "name": BRIDGE_CREDENTIAL}}
    return body


def copied(workflow: dict) -> dict:
    """A second workflow with its own addresses: two cannot listen on the same one."""
    body = copy.deepcopy(body_of(workflow))
    body["name"] = one_line(f"{body['name']} copy", 128)
    for node in body["nodes"]:
        old = node.get("webhookId")
        if old:
            node["webhookId"] = str(uuid.uuid4())
        if is_trigger(node) and isinstance(params(node).get("path"), str):
            path = node["parameters"]["path"]
            node["parameters"]["path"] = node["webhookId"] if old and path == old else f"{path}-{uuid.uuid4().hex[:6]}"
    return body


def fill(workflow: dict, known: dict[str, str]) -> tuple[dict, list[dict], list[str]]:
    """An example with what the project already says written in its steps: the copy, what was written, and what is left to
    the user. `fill` in its file says where each value goes, and `as` the words around it."""
    flow, filled, left = copy.deepcopy(workflow), [], []
    for row in ((flow.get("meta") or {}).get("director") or {}).get("fill") or []:
        value = known.get(row["what"])
        if not value:
            left += [row["need"]] if row.get("need") else []
            continue
        node = next(n for n in nodes_of(flow) if n.get("name") == row["step"])
        assign(node["parameters"], row["path"], row.get("as", "{}").replace("{}", value))
        filled.append({"step": row["step"], "label": row["label"], "value": value})
    zone = known.get("timezone")
    if zone and any(n.get("type") == BASE + "scheduleTrigger" for n in nodes_of(flow)):
        flow["settings"] = {**(flow.get("settings") or {}), "timezone": zone}
        filled.append({"step": None, "label": "Time zone", "value": zone})
    return flow, filled, left


def insert(workflow: dict, piece: dict, after: str, out: int = 0) -> tuple[dict, list[str]]:
    """The workflow with a ready chain behind one output of a step. What followed that output now follows the first output
    of the chain's last step. Returns it with the names of the new steps."""
    flow, taken = copy.deepcopy(workflow), {str(n.get("name")) for n in nodes_of(workflow)}
    source = next((n for n in nodes_of(flow) if n.get("name") == after), None) or find(flow, after)
    chain = copy.deepcopy({"nodes": nodes_of(piece), "connections": piece.get("connections") or {}})
    for node in list(chain["nodes"]):
        name, count = node["name"], 2
        while name in taken:
            name, count = f"{node['name']} {count}", count + 1
        taken.add(name)
        rename(chain, node, name)
        node["id"] = str(uuid.uuid4())
        if node.get("webhookId"):
            node["webhookId"] = str(uuid.uuid4())
    first, last = chain["nodes"][0], chain["nodes"][-1]
    used = max((i + 1 for a, i, _, _, kind in links(flow) if a == source["name"] and kind == "main"), default=0)
    if source.get("type") == NOTE or not 0 <= out < len(outputs_of(source, used)):
        raise Invalid(f"“{one_line(source['name'], 40)}” has no output {out}.")
    left, top = source.get("position") or [0, 0]
    first_x = first["position"][0]
    width = last["position"][0] - first_x + 240
    for node in nodes_of(flow):  # make room, without moving what stands before
        spot = node.get("position")
        if isinstance(spot, list) and len(spot) == 2 and spot[0] > left:
            node["position"] = [spot[0] + width, spot[1]]
    for node in chain["nodes"]:
        node["position"] = [left + 240 + node["position"][0] - first_x, top + node["position"][1] + out * 200]
    connections = flow["connections"] = {**(flow.get("connections") or {}), **chain["connections"]}
    outs = connections.setdefault(source["name"], {}).setdefault("main", [])
    while len(outs) <= out:
        outs.append([])
    after_it, outs[out] = outs[out] or [], [{"node": first["name"], "type": "main", "index": 0}]
    if after_it:
        ends = connections.setdefault(last["name"], {}).setdefault("main", [[]])
        ends[0] = [*(ends[0] or []), *after_it]
    flow["nodes"] = [*flow["nodes"], *chain["nodes"]]
    return flow, [n["name"] for n in chain["nodes"]]


def number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) < 1e7


def assign(target: dict, path: str, value: object) -> None:
    """Write at a.b[0].c, making what is missing."""
    keys = [int(k[1:-1]) if k.startswith("[") else k for k in re.findall(r"\[\d+\]|[^.\[\]]+", path)]
    for i, key in enumerate(keys[:-1]):
        empty: object = [] if isinstance(keys[i + 1], int) else {}
        if isinstance(key, int):
            while len(target) <= key:
                target.append({})
        elif not isinstance(target.get(key), (dict, list)):
            target[key] = empty
        target = target[key]
    if isinstance(keys[-1], int) and keys[-1] >= len(target):
        target.append(value)
    else:
        target[keys[-1]] = value


def renamed(value: object, old: str, new: str) -> object:
    """Follow a renamed step in the expressions and code that name it."""
    if isinstance(value, dict):
        return {k: renamed(v, old, new) for k, v in value.items()}
    if isinstance(value, list):
        return [renamed(v, old, new) for v in value]
    if not isinstance(value, str) or "$" not in value:
        return value

    def swap(match: re.Match) -> str:
        quote = match[2]
        return match[1] + quote + new.replace("\\", "\\\\").replace(quote, "\\" + quote) + quote

    for quote in "'\"`":
        written = old.replace("\\", "\\\\").replace(quote, "\\" + quote)  # as swap writes it
        names = "|".join(re.escape(name) for name in dict.fromkeys((written, old)))
        value = re.sub(r"(\$\(\s*|\$node\[\s*|\$items\(\s*)(" + quote + ")(?:" + names + ")" + quote, swap, value)
    return value


def apply(workflow: dict, ops: object, bridge: str | None = None) -> dict:
    """The page's edits, all or nothing: the workflow given is never changed."""
    if not isinstance(ops, list) or not ops or len(ops) > 2000:
        raise Invalid("Give a list of 1 to 2000 changes.")
    flow = copy.deepcopy(workflow)
    flow["connections"] = flow.get("connections") or {}
    for n, op in enumerate(ops, 1):
        if not isinstance(op, dict):
            raise Invalid(f"Change {n} is not an object.")
        try:
            change(flow, op, bridge)
        except Invalid as exc:
            raise Invalid(f"Change {n} ({one_line(op.get('op'), 20)}): {exc}") from exc
    return flow


def find(flow: dict, node_id: object) -> dict:
    found = next((n for n in nodes_of(flow) if str(n.get("id") or n.get("name")) == node_id), None)
    if not found:
        raise Invalid(f"there is no step {one_line(node_id, 60)}.")
    return found


def change(flow: dict, op: dict, bridge: str | None) -> None:
    kind, connections = op.get("op"), flow["connections"]
    if kind in ("connect", "disconnect"):
        source, target = find(flow, op.get("from")), find(flow, op.get("to"))
        out, into = op.get("out", 0), op.get("in", 0)
        if type(out) is not int or type(into) is not int or out < 0 or into < 0:
            raise Invalid("an output and an input are numbers from 0.")
        used = max((i + 1 for a, i, _, _, t in links(flow) if a == source["name"] and t == "main"), default=0)
        if NOTE in (source.get("type"), target.get("type")):
            raise Invalid("a note has no links.")
        if out >= len(outputs_of(source, used)):
            raise Invalid(f"“{one_line(source['name'], 40)}” has no output {out}.")
        if into >= inputs_of(target):
            raise Invalid(f"“{one_line(target['name'], 40)}” has no input {into}.")
        outs = connections.setdefault(source["name"], {}).setdefault("main", [])
        while len(outs) <= out:
            outs.append([])
        rows = [t for t in outs[out] or [] if (t.get("node"), t.get("type", "main"), t.get("index", 0)) != (target["name"], "main", into)]
        if kind == "connect":
            rows.append({"node": target["name"], "type": "main", "index": into})
        elif len(rows) == len(outs[out] or []):
            raise Invalid("this link does not exist.")
        outs[out] = rows
        return
    node = find(flow, op.get("node"))
    if kind == "move":
        if not number(op.get("x")) or not number(op.get("y")):
            raise Invalid("a position needs x and y.")
        node["position"] = [round(op["x"]), round(op["y"])]
    elif kind == "disable":
        if not isinstance(op.get("value"), bool):
            raise Invalid("value is true or false.")
        node["disabled"] = op["value"]
    elif kind == "set":
        set_field(node, op, bridge)
    elif kind == "rename":
        rename(flow, node, op.get("name"))
    elif kind == "delete":
        flow["nodes"] = [n for n in flow["nodes"] if n is not node]
        connections.pop(node["name"], None)
        for kinds in connections.values():
            for outs in kinds.values():
                outs[:] = [[t for t in row or [] if t.get("node") != node["name"]] for row in outs or []]
        for group in flow.get("nodeGroups") or []:
            group["nodeIds"] = [i for i in group.get("nodeIds") or [] if i != node.get("id")]
        if flow.get("nodeGroups"):
            flow["nodeGroups"] = [g for g in flow["nodeGroups"] if g.get("nodeIds")]
    else:
        raise Invalid("this change is unknown.")


def set_field(node: dict, op: dict, bridge: str | None) -> None:
    path, value = op.get("path"), op.get("value")
    if node.get("type") == NOTE:
        shown = {"content": "text", "width": "number", "height": "number"}
    else:
        rows = {f["path"]: f for f in fields_of(node, bridge_call(node, bridge))}
        shown = {p: f["kind"] for p, f in rows.items()}
    if path not in shown:
        raise Invalid(f"{one_line(path, 60)} cannot be changed here. Open the workflow in n8n.")
    kind = shown[path]
    # Any setting of n8n can hold an expression instead of its value.
    expression = isinstance(value, str) and value.startswith("=")
    if kind == "toggle" and not (isinstance(value, bool) or expression):
        raise Invalid("this setting is true or false.")
    if kind == "number" and not (number(value) or expression):
        raise Invalid("this setting is a number.")
    if kind in ("text", "code", "select") and not isinstance(value, str):
        raise Invalid("this setting is text.")
    if kind == "select" and not expression and value not in rows[path]["options"]:
        raise Invalid(f"choose one of {', '.join(rows[path]['options'])}.")
    if isinstance(value, str) and len(value) > 200_000:
        raise Invalid("this text is too long.")
    node["parameters"] = params(node)
    assign(node["parameters"], path, value)


def rename(flow: dict, node: dict, name: object) -> None:
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 128 or "\n" in name:
        raise Invalid("a name has 1 to 128 characters.")
    old, new = node["name"], name.strip()
    if new == old:
        return
    if any(n is not node and n.get("name") == new for n in nodes_of(flow)):
        raise Invalid(f"another step is named “{one_line(new, 60)}”.")
    node["name"] = new
    flow["connections"] = {new if k == old else k: v for k, v in flow["connections"].items()}
    for kinds in flow["connections"].values():
        for outs in kinds.values():
            for row in outs or []:
                for target in row or []:
                    if target.get("node") == old:
                        target["node"] = new
    for other in nodes_of(flow):
        other["parameters"] = renamed(params(other), old, new)


# ---------------------------------------------------------------- runs

STATES = {"new": "queued", "running": "running", "waiting": "waiting", "success": "success", "error": "error", "crashed": "error",
          "canceled": "canceled", "unknown": "error"}
ENDED = ("success", "error", "crashed")  # as n8n says it: nothing waits any more


def run_row(execution: dict, names: dict[str, str]) -> dict:
    status = STATES.get(execution.get("status"), "error")
    live = status in ("queued", "running", "waiting")
    retried = execution.get("retryOf")
    return {"id": str(execution.get("id")), "workflow": execution.get("workflowId"), "name": names.get(str(execution.get("workflowId"))),
            "status": status, "mode": execution.get("mode"), "started_at": stamp(execution.get("startedAt")),
            "stopped_at": None if live else stamp(execution.get("stoppedAt")),
            "duration": None if live else milliseconds(execution.get("startedAt"), execution.get("stoppedAt")),
            "retry_of": str(retried) if retried else None, "test": False}


def error_text(error: object) -> str | None:
    if not isinstance(error, dict):
        return one_line(error, 500) if error else None
    parts = [str(error.get("message") or error.get("name") or "It failed")]
    detail = error.get("description")
    if isinstance(detail, str) and detail.strip() and detail.strip() != parts[0]:
        # n8n's sentence for any refused request says less than the answer it got.
        parts = [detail.strip()] if parts[0].startswith("Your request is invalid") else [*parts, detail.strip()]
    return "\n".join(parts)[:4000]


def hide(text: str) -> str:
    """The address that resumes a run is a key to it."""
    return re.sub(r"(signature=)[0-9a-f]{16,}", r"\1…", text)


def output_text(run: dict, labels: list[str]) -> tuple[list[int], str | None, bool]:
    """How many items left each output, and the last ones as JSON."""
    outs = (run.get("data") or {}).get("main") or []
    counts = [len(o or []) for o in outs]
    rows = []
    for out in outs:
        rows.append([{**(i.get("json") if isinstance(i.get("json"), dict) else {}), **({"binary": sorted(i["binary"])} if i.get("binary") else {})}
                     for i in out or [] if isinstance(i, dict)])
    filled = [i for i, r in enumerate(rows) if r]
    if not filled:
        return counts, None, False
    shown = rows[filled[0]] if len(filled) == 1 else {labels[i] if i < len(labels) and labels[i] else str(i): rows[i] for i in filled}
    text = hide(json.dumps(shown, ensure_ascii=False, indent=2))
    raw = text.encode("utf-8", "replace")
    if len(raw) <= OUTPUT_BYTES:
        return counts, text, False
    return counts, raw[:OUTPUT_BYTES].decode("utf-8", "ignore"), True


def reached(workflow: dict, done: dict[str, list]) -> set[str]:
    """Steps whose turn has come: a finished step sent them something."""
    found = set()
    for source, out, target, _, kind in links(workflow):
        if kind == "main" and target not in done and done.get(source):
            outs = (done[source][-1].get("data") or {}).get("main") or []
            if out < len(outs) and outs[out]:
                found.add(target)
    return found


def run_view(execution: dict, waits: list[dict] = ()) -> dict:
    """One run, step by step. `waits` is what the bridge knows about this run's open calls."""
    workflow = execution.get("workflowData") or {}
    result = (execution.get("data") or {}).get("resultData") or {}
    done = {k: [r for r in v or [] if isinstance(r, dict)] for k, v in (result.get("runData") or {}).items()}
    row = run_row(execution, {str(execution.get("workflowId")): workflow.get("name")})
    live = row["status"] in ("queued", "running", "waiting")
    now = reached(workflow, done) if row["status"] == "running" else set()
    if row["status"] == "running" and not done:
        now = {str(n.get("name")) for n in nodes_of(workflow) if is_trigger(n)} if len([n for n in nodes_of(workflow) if is_trigger(n)]) == 1 else set()
    nodes = []
    for node in nodes_of(workflow):
        if node.get("type") == NOTE:
            continue
        name, runs = str(node.get("name", "")), done.get(str(node.get("name", ""))) or []
        last = runs[-1] if runs else {}
        items, output, cut = output_text(last, outputs_of(node, 0)) if runs else ([], None, False)
        error = error_text(last.get("error"))
        if name in now:
            state = "running"
        elif not runs:
            state = "pending" if live else "skipped"
        elif error or last.get("executionStatus") in ("error", "crashed"):
            state = "error"
        elif last.get("executionStatus") == "waiting":
            state = "waiting" if live else "canceled"
        else:
            state = "canceled" if last.get("executionStatus") == "canceled" else "success"
        if state in ("waiting", "canceled"):
            items, output, cut = [], None, False  # n8n repeats what came in
        nodes.append({"id": str(node.get("id") or name), "name": name, "state": state, "started_at": stamp(last.get("startTime")),
                      "duration": last.get("executionTime") if state in ("success", "error") else None, "times": len(runs), "items": items,
                      "output": output, "truncated": cut, "error": error,
                      "waiting": waiting_for(node, execution, waits) if state == "waiting" else None})
    return {**row, "error": error_text(result.get("error")), "nodes": nodes}


def past_calls(execution: dict, results: dict[str, dict | None], bridge: str | None) -> tuple[set[str], set[str] | None]:
    """The bridge calls whose Wait step is over, answered or past its time limit, and those that the run waits for now.
    Every Wait step of a run has the same address, so an answer that comes late or twice would wake the next one, and pass
    for its answer. The second set is None when no Wait step waits, and empty when nobody can tell whose it is.
    In doubt a call is in neither."""
    nodes = {n["name"]: n for n in nodes_of(execution.get("workflowData") or {}) if isinstance(n.get("name"), str)}
    ran = ((execution.get("data") or {}).get("resultData") or {}).get("runData") or {}
    turns = [(run.get("startTime") or 0, run.get("executionIndex") or 0, name, run) for name, runs in ran.items() if name in nodes for run in runs or []]
    waited, past, holds = [], set(), False  # one group of calls for each time a step called: they share one Wait step
    for _, _, name, run in sorted(turns, key=lambda t: t[:2]):
        out = ((run.get("data") or {}).get("main") or [[]])[0] or []
        rows = [i["json"] for i in out if isinstance(i, dict) and isinstance(i.get("json"), dict)]
        bodies = [r.get("body") for r in rows]
        if bridge_call(nodes[name], bridge):
            ids = {r.get("id") for r in [*rows, *(b for b in bodies if isinstance(b, dict))] if isinstance(r.get("id"), str)} & results.keys()
            if ids:
                waited, past = [*(g for g in waited if not g & ids), ids], past - ids
        elif nodes[name].get("type") == BASE + "wait" and params(nodes[name]).get("resume") == "webhook":
            if run.get("executionStatus") == "waiting":
                holds = True
            elif waited:
                # It gave out the answer it got, or past its time limit what came in: the words that the call was accepted with.
                given = {r["id"] for r in rows if isinstance(r.get("id"), str)}
                over = [g for g in waited if g & given or any(results[i] is not None and results[i] in bodies for i in g)] or waited
                if len(over) > 1:
                    return past, set()
                past |= over[0]
                waited = [g for g in waited if g is not over[0]]
    return past, (waited[0] if len(waited) == 1 and len(waited[0]) == 1 else set()) if holds else None


def waiting_for(node: dict, execution: dict, waits: list[dict]) -> dict:
    blank = {"for": "call", "ticket": None, "dev": None, "decision": None, "until": None, "detail": None}
    if waits:
        return {**blank, **waits[0]}
    if params(node).get("resume", "timeInterval") in ("timeInterval", "specificTime"):
        return {**blank, "for": "time", "until": stamp(execution.get("waitTill"))}
    return blank
