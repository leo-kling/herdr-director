"""Pull requests, merge requests and issues of a project, on GitHub (gh) and on GitLab (glab).

`connect` finds the repository from the project's own remotes, never from a link found in a text. The host it returns gives every
request and issue in one form, so that director-forge and director-watch do not know which site it is. What other people wrote is
data: nothing here follows it.
"""
from __future__ import annotations

import json
import os
import re
import runpy
import subprocess
from pathlib import Path
from urllib.parse import quote, urlsplit

HERE = Path(__file__).resolve().parent
load = runpy.run_path(str(HERE / "cached.py"))["load"]
_mark = load(str(HERE / "bin/director-sign"))
inactive_cli = load(str(HERE / "bin/director-issue")).inactive_cli
marked, signed, with_trailer = _mark.marked, _mark.signed, _mark.with_trailer

KINDS = ("request", "issue")
PAGE, PAGES, BATCH = 50, 5, 20  # open items in one call, calls at most, items whose text is read in one call
TALK = 30  # the latest comments and reviews that are read
SILENCE = 3  # answers of Director in a thread without a person in between
WAKES, DAY = 5, 86400  # how often a person who cannot write in the repository wakes the lead in a day
SHA = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
# Changes that need a key of the decisions, whoever sends them.
GUARDED = {"repo_changes": re.compile(
    r"(^|/)(\.github/(workflows|actions)/|\.gitlab-ci|\.gitlab/ci/|\.circleci/|\.buildkite/|\.husky/|\.githooks/|hooks/(pre|post|commit|prepare)-|"
    r"\.git(attributes|modules)$|\.npmrc$|\.yarnrc|\.pypirc$|Jenkinsfile|azure-pipelines|\.travis\.yml$|lefthook|\.pre-commit-config|"
    r"package\.json$|package-lock\.json$|npm-shrinkwrap\.json$|yarn\.lock$|pnpm-lock|pnpm-workspace|bun\.lock|deno\.(json|lock)|"
    r"requirements[^/]*\.txt$|pyproject\.toml$|setup\.(py|cfg)$|uv\.lock$|poetry\.lock$|Pipfile|Cargo\.(toml|lock)$|build\.rs$|go\.(mod|sum)$|"
    r"Gemfile|[^/]*\.gemspec$|composer\.(json|lock)$|pom\.xml$|[^/]*\.gradle|gradle/|Package\.(swift|resolved)$|Podfile|mix\.(exs|lock)$|"
    r"[^/]*\.csproj$|packages\.lock\.json$|flake\.(nix|lock)$|(?:\.?mise|(?:\.config/)?mise/config)(?:\.[^/]+)?\.toml$|\.tool-versions$|Dockerfile|docker-compose)", re.I),
    # The three in the middle are in both: they say where packages come from, and hold the token for it.
    "secrets": re.compile(r"(^|/)(\.env|\.npmrc$|\.yarnrc|\.pypirc$|[^/]*\.(pem|key)$)", re.I)}


class Trouble(ValueError):
    """The host did not answer as expected. why: missing, inactive, signed-out, rate, network, none or error."""

    def __init__(self, text, why="error", tool=""):
        super().__init__(text)
        self.why, self.tool = why, tool


# ---------------------------------------------------------------- the project's repository

def git(root, *args):
    done = subprocess.run(["git", "-C", str(root), *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, errors="replace", timeout=10)
    return done.stdout if done.returncode == 0 else ""


def remotes(root):
    """[(name, host, path)] of the remotes whose address names a repository of a site."""
    found = []
    for line in git(root, "remote", "-v").splitlines():
        name, _, rest = line.partition("\t")
        address, _, use = rest.rpartition(" ")
        if use != "(fetch)":
            continue
        if "://" in address:
            try:
                parts = urlsplit(address)
                host, path = parts.hostname, parts.path
            except ValueError:
                continue
            if parts.scheme not in ("https", "http", "ssh", "git+ssh") or not host:
                continue
        else:
            short = re.fullmatch(r"(?:[\w.-]+@)?([\w.-]+):(?!//)(.+)", address)
            if not short:
                continue
            host, path = short.groups()
        path = re.sub(r"\.git$", "", path.strip("/"))
        host = {"ssh.github.com": "github.com", "www.github.com": "github.com", "altssh.gitlab.com": "gitlab.com"}.get(host.lower(), host.lower())
        words = path.split("/")
        if len(words) >= 2 and all(re.fullmatch(r"[\w.-]+", w, re.ASCII) and w not in (".", "..") for w in words):
            found.append((name, host, path))
    return found


def connect(root):
    """The host of this project. With a fork and its source, requests live in the source: gh's own choice, then upstream, then origin."""
    found = remotes(root)
    if not found:
        raise Trouble("This project has no remote on GitHub or GitLab.", "none")
    chosen = [name.split(".")[1] for name in git(root, "config", "--get-regexp", r"^remote\..*\.gh-resolved$").split() if name.startswith("remote.")]
    order = [*chosen, "upstream", "origin"]
    first = min(found, key=lambda row: order.index(row[0]) if row[0] in order else len(order))
    if first[0] not in order and len({row[1:] for row in found}) > 1:
        raise Trouble("This project has several remotes and none is named origin: Director cannot tell which one holds the requests.", "none")
    _, host, path = first
    if host == "github.com" and path.count("/") == 1:
        return GitHub(root, host, path, found)
    if "gitlab" in host.split(".") or known_to_glab(host):
        return GitLab(root, host, path, found)
    raise Trouble(f"{host} is neither GitHub nor a GitLab that glab is signed in to.", "none")


def known_to_glab(host):
    try:
        return subprocess.run(["glab", "auth", "status", "--hostname", host], stdin=subprocess.DEVNULL, capture_output=True, timeout=20,
                              env=GitLab.environment()).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def count(value):
    return value if type(value) is int and value >= 0 else 0


class Host:
    """What both sites share. An item is a request or an issue in Director's own form."""

    name = title = tool = noun = sign = ""

    def __init__(self, root, hostname, path, found):
        self.root, self.hostname, self.repo, self.remote, self.remotes = root, hostname, path, path, found
        self.viewer, self.can_push = "", False
        self.calls = self.read = 0  # all of them, and how many when a request was last read

    @staticmethod
    def environment():
        # Past the gh and glab that Director puts first in its terminals: what is sent from here has its mark, and they refuse the calls that
        # have no text for it, such as a merge by rebase.
        path = [p for p in os.environ.get("PATH", os.defpath).split(os.pathsep) if not os.path.exists(os.path.join(p or ".", ".director-sign"))]
        return dict(os.environ, LC_ALL="C", NO_COLOR="1", PATH=os.pathsep.join(path))

    def run(self, *args, payload=None, timeout=25):
        self.calls += 1
        try:
            done = subprocess.run([self.tool, *args], input=json.dumps(payload) if payload is not None else "", cwd=self.root, text=True,
                                  errors="replace", capture_output=True, timeout=timeout, env=self.environment())
        except FileNotFoundError:
            raise Trouble(f"Install the command line tool of {self.title} ({self.tool}), then sign in with: {self.tool} auth login", "missing", self.tool) from None
        except subprocess.TimeoutExpired:
            raise Trouble(f"{self.title} did not answer.", "network") from None
        try:
            data = json.loads(done.stdout) if done.stdout.strip() else None
        except ValueError:
            data = None
        return done.returncode, data, done.stderr.strip()

    def failure(self, said, data=None):
        if message := inactive_cli(said, self.tool):
            return Trouble(message, "inactive", self.tool)
        text = said or (json.dumps(data) if data else "") or f"{self.title} refused."
        low = text.lower()
        if "rate limit" in low or "rate_limited" in low or re.search(r"\b429\b", low):
            return Trouble(f"{self.title} limits the number of calls. Wait before the next one.", "rate")
        if "could not resolve to a repository" in low:
            return Trouble(f"{self.title} does not show {self.repo} to this account.")
        if "auth login" in low or "not logged" in low or "bad credentials" in low or re.search(r"\b401\b", low):
            return Trouble(f"Sign in to {self.title} first: {self.tool} auth login", "signed-out", self.tool)
        if any(word in low for word in ("dial tcp", "no such host", "connection", "timeout", "tls", "could not resolve host", "http 5")):
            return Trouble(f"{self.title} cannot be reached: {text[:300]}", "network")
        return Trouble(text[:600])

    def api(self, method, endpoint, payload=None):
        body = ["--method", method, "--input", "-"] if payload is not None else ["--method", method]
        code, data, said = self.run("api", "--hostname", self.hostname, endpoint, *body, payload=payload)
        if code:
            raise self.failure(said, data)
        return data

    def original_paths(self, files, route):
        """Put `old_path` on the renamed ones, from the list of changes at `route`. False when it does not name exactly these files."""
        remaining = {f["path"]: f for f in files}
        for page in range(1, (len(files) + 99) // 100 + 1):
            try:
                rows = self.api("GET", f"{route}?per_page=100&page={page}")
            except Trouble:
                return False
            if not isinstance(rows, list):
                return False
            for row in rows:
                old, new = self.names(row) if isinstance(row, dict) else (None, None)
                if not old or new not in remaining:
                    return False
                file = remaining.pop(new)
                if old != new:
                    file["old_path"] = old
        return not remaining

    def graphql(self, query, optional=(), **variables):
        """optional: names of fields that this account may not read. They are then missing from the answer."""
        code, data, said = self.run("api", "--hostname", self.hostname, "graphql", "--method", "POST", "--input", "-", payload=dict(query=query, variables=variables))
        if not isinstance(data, dict) or not isinstance(data.get("data"), dict):
            raise self.failure(said, data)
        errors = data.get("errors") or []
        if errors and not all(isinstance(e, dict) and set(optional) & {str(p).rstrip("0123456789") for p in e.get("path") or []} for e in errors):
            raise self.failure(said, errors)
        if code and not errors:
            raise self.failure(said)
        return data["data"]

    def item(self, kind, number, **fields):
        fields["own"] = kind == "request" and fields["mine"] and marked(fields["body"])
        for entry in fields["talk"]:
            entry["marked"] = marked(entry["body"])
            entry["ours"] = entry["marked"] and entry["by"] == self.viewer
        fields["talk"].sort(key=lambda e: e["at"])
        return dict(kind=kind, host=self.name, number=number, **fields)

    def look(self, lists, picked, since=""):
        """One call: what is open, newest change first, and the picked numbers. More calls only when a page is full of news.

        {"items": {(kind, number): light}, "total": {kind: n}, "complete": {kind: bool}}. A light has no text."""
        wanted, cursors = {k: list(picked.get(k, ()))[:100] for k in KINDS}, {k: None for k in KINDS if lists.get(k)}
        out = dict(items={}, total={}, complete={})
        for _ in range(PAGES):
            for kind, (rows, total, cursor) in self.page(cursors, wanted).items():
                out["items"].update({(kind, row["number"]): row for row in rows})
                if kind not in cursors:
                    continue
                out["total"][kind], out["complete"][kind] = total, not cursor
                listed = [row for row in rows if row["listed"]]
                if cursor and (not since or listed and listed[-1]["updated"] >= since):
                    cursors[kind] = cursor
                else:
                    del cursors[kind]
            wanted = {k: [] for k in KINDS}
            if not cursors:
                break
        return out

    def details(self, keys):
        """{(kind, number): item} with the texts, for those that changed."""
        found, keys = {}, sorted(keys)
        for i in range(0, len(keys), BATCH):
            found.update(self.batch(keys[i:i + BATCH]))
        return found


def text_of(value):
    return value if isinstance(value, str) else ""


def nodes(connection):
    return [n for n in ((connection or {}).get("nodes") or []) if isinstance(n, dict)]


# ---------------------------------------------------------------- GitHub

WRITERS = ("OWNER", "MEMBER", "COLLABORATOR")
WHO = "author { login __typename }"
OPINIONS = "latestOpinionatedReviews(first: 20) { nodes { state author { login __typename } } }"
ROLLUP = "statusCheckRollup { state }"
LIGHT = {
    "request": f"number url updatedAt state isDraft headRefOid mergeable reviewDecision viewerDidAuthor {WHO} {ROLLUP} {OPINIONS}",
    "issue": f"number url updatedAt state viewerDidAuthor {WHO}",
}
SAID = f"id url body authorAssociation {WHO}"
TEXTS = f"""title body createdAt lastEditedAt authorAssociation editor {{ login __typename }}
    comments(last: {TALK}) {{ nodes {{ createdAt {SAID} }} }}"""
MORE = {
    "request": f"""{TEXTS} additions deletions changedFiles baseRefName headRefName isCrossRepository
        reviews(last: {TALK}) {{ nodes {{ submittedAt state {SAID} }} }}
        reviewRequests(first: 20) {{ nodes {{ requestedReviewer {{ __typename ... on User {{ login }} ... on Team {{ name }} }} }} }}""",
    "issue": TEXTS,
}
WHOLE = """id mergeStateStatus isInMergeQueue
    reviewThreads(last: 50) { nodes { isResolved path line comments(last: 20) { nodes { createdAt %s } } } }
    files(first: 100) { pageInfo { hasNextPage endCursor } nodes { path changeType additions deletions } }
    mergeBody: viewerMergeBodyText(mergeType: MERGE) mergeTitle: viewerMergeHeadlineText(mergeType: MERGE)
    squashBody: viewerMergeBodyText(mergeType: SQUASH) squashTitle: viewerMergeHeadlineText(mergeType: SQUASH)
    commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { __typename
        ... on CheckRun { name status conclusion detailsUrl } ... on StatusContext { context state targetUrl } } } } } } }""" % SAID


class GitHub(Host):
    name, title, tool, noun, sign = "github", "GitHub", "gh", "pull request", "#"
    FIELD = {"request": "pullRequest", "issue": "issue"}

    @staticmethod
    def environment():
        return dict(Host.environment(), GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1", GH_HOST="github.com")

    def url(self, kind, number):
        return f"https://github.com/{self.repo}/{'pull' if kind == 'request' else 'issues'}/{number}"

    def ask(self, fields, **variables):
        owner, name = self.repo.split("/")
        params = "".join(f", ${key}: {'Int!' if isinstance(value, int) else 'String'}" for key, value in variables.items())
        data = self.graphql(f"query($owner: String!, $name: String!{params}) {{ viewer {{ login }} repository(owner: $owner, name: $name) "
                            f"{{ nameWithOwner viewerPermission {fields} }} }}", ("statusCheckRollup", "request", "issue"), owner=owner, name=name, **variables)
        found = data.get("repository")
        if not found:
            raise Trouble(f"GitHub does not show {self.repo} to this account.")
        self.viewer, self.repo = data["viewer"]["login"], found["nameWithOwner"]  # a renamed repository answers with its new name
        self.can_push = found.get("viewerPermission") in ("ADMIN", "MAINTAIN", "WRITE")
        return found

    def page(self, cursors, picked):
        fields = [f"{kind}{n}: {self.FIELD[kind]}(number: {n}) {{ {LIGHT[kind]} }}" for kind in KINDS for n in picked[kind]]
        for kind in cursors:
            fields.append(f"{kind}List: {self.FIELD[kind]}s(first: {PAGE}, after: ${kind}After, states: [OPEN], orderBy: {{field: UPDATED_AT, direction: DESC}}) "
                          f"{{ totalCount pageInfo {{ hasNextPage endCursor }} nodes {{ {LIGHT[kind]} }} }}")
        data = self.ask("\n".join(fields), **{f"{kind}After": cursor for kind, cursor in cursors.items()})
        out = {}
        for kind in KINDS:
            rows = [self.light(kind, data[f"{kind}{n}"], False) for n in picked[kind] if data.get(f"{kind}{n}")]
            listed = data.get(f"{kind}List") or {}
            rows += [self.light(kind, node, True) for node in nodes(listed)]
            page = listed.get("pageInfo") or {}
            if rows or kind in cursors:
                out[kind] = rows, count(listed.get("totalCount")), page.get("endCursor") if page.get("hasNextPage") else None
        return out

    def light(self, kind, node, listed=True):
        who = node.get("author") or {}
        row = dict(number=node["number"], updated=node["updatedAt"], mine=node["viewerDidAuthor"], bot=self.bot(who), listed=listed,
                   state=node["state"].lower())
        if kind == "request":
            reviews = {(r.get("author") or {}).get("login", "ghost"): {"APPROVED": "approved", "CHANGES_REQUESTED": "changes"}.get(r["state"], "none")
                       for r in nodes(node.get("latestOpinionatedReviews")) if not self.bot(r.get("author") or {})}
            said = {"CHANGES_REQUESTED": "changes", "APPROVED": "approved"}.get(node.get("reviewDecision"))
            row.update(
                state="draft" if node["state"] == "OPEN" and node["isDraft"] else row["state"], head=node["headRefOid"],
                conflict={"CONFLICTING": True, "MERGEABLE": False}.get(node["mergeable"]), checks=self.checks(node.get("statusCheckRollup")),
                reviews={login: state for login, state in reviews.items() if login != self.viewer and state != "none"},
                review="changes" if "changes" in reviews.values() else said or ("approved" if "approved" in reviews.values() else "none"))
        return row

    @staticmethod
    def checks(rollup):
        return {"SUCCESS": "passed", "FAILURE": "failed", "ERROR": "failed", "PENDING": "pending", "EXPECTED": "pending"}.get((rollup or {}).get("state"), "none")

    @staticmethod
    def bot(who):
        return who.get("__typename") == "Bot" or text_of(who.get("login")).lower().endswith("[bot]")

    def said(self, node, what, **more):
        who = node.get("author") or {}
        return dict(id=node["id"], at=node.get("submittedAt") or node.get("createdAt") or "", by=who.get("login", "ghost"), bot=self.bot(who),
                    trusted=node.get("authorAssociation") in WRITERS, what=what, body=text_of(node.get("body")), url=text_of(node.get("url")), **more)

    def whole(self, kind, node):
        light, editor = self.light(kind, node), node.get("editor") or {}
        talk = [self.said(c, "comment") for c in nodes(node.get("comments"))]
        more = {}
        if kind == "request":
            talk += [self.said(r, "review", state=r["state"].lower()) for r in nodes(node.get("reviews")) if r["state"] != "PENDING"]
            asked = [n.get("requestedReviewer") or {} for n in nodes(node.get("reviewRequests"))]
            more = dict(base=node["baseRefName"], branch=node["headRefName"], fork=node["isCrossRepository"],
                        size=dict(files=node["changedFiles"], added=node["additions"], removed=node["deletions"]),
                        asked=[a.get("login") or a.get("name") for a in asked if a.get("login") or a.get("name")])
        del light["number"], light["listed"]
        return self.item(kind, node["number"], **light, **more, url=node["url"], title=node["title"], body=text_of(node.get("body")),
                         author=(node.get("author") or {}).get("login", "ghost"), trusted=node["authorAssociation"] in WRITERS,
                         known=node["authorAssociation"] in (*WRITERS, "CONTRIBUTOR"), created=node["createdAt"], edited=node.get("lastEditedAt"),
                         editor=None if self.bot(editor) else editor.get("login"), talk=talk)

    def batch(self, keys):
        data = self.ask("\n".join(f"{kind}{n}: {self.FIELD[kind]}(number: {n}) {{ {LIGHT[kind]} {MORE[kind]} }}" for kind, n in keys))
        return {(kind, n): self.whole(kind, data[f"{kind}{n}"]) for kind, n in keys if data.get(f"{kind}{n}")}

    def full(self, number):
        """All that a decision on this request needs."""
        data = self.ask(f"viewerDefaultMergeMethod request0: pullRequest(number: $number) {{ {LIGHT['request']} {MORE['request']} {WHOLE} }}", number=number)
        node, self.read = data.get("request0"), self.calls
        if not node:
            raise Trouble(f"There is no {self.noun} {number} in {self.repo}.", "none")
        files, page = nodes(node["files"]), node["files"]["pageInfo"]
        while page["hasNextPage"] and len(files) < 3000:
            again = self.ask("request0: pullRequest(number: $number) { files(first: 100, after: $after) { pageInfo { hasNextPage endCursor } "
                             "nodes { path changeType additions deletions } } }", number=number, after=page["endCursor"])["request0"]["files"]
            files, page = files + nodes(again), again["pageInfo"]
        item = self.whole("request", node)
        for thread in nodes(node.get("reviewThreads")):
            for said in nodes(thread["comments"]):
                entry = self.said(said, "code", path=thread["path"], line=thread.get("line"), resolved=thread["isResolved"])
                entry["marked"] = marked(entry["body"])
                item["talk"].append(dict(entry, ours=entry["marked"] and entry["by"] == self.viewer))
        item["talk"].sort(key=lambda e: e["at"])
        commit = (nodes(node["commits"]) or [{}])[0].get("commit") or {}
        runs = [dict(name=r.get("name") or r.get("context") or "?", url=text_of(r.get("detailsUrl") or r.get("targetUrl")),
                     state=(r.get("conclusion") or r.get("status") or r.get("state") or "?").lower())
                for r in nodes((commit.get("statusCheckRollup") or {}).get("contexts"))]
        blocked = {"BLOCKED": "a rule of the branch says no (a review, a check or a protection)", "BEHIND": "the branch must first be brought up to date with its base",
                   "DIRTY": "it has a conflict"}.get(node["mergeStateStatus"], "")
        kinds = {f["path"]: f.get("changeType") for f in files}
        renamed = {path for path, kind in kinds.items() if kind == "RENAMED"}
        files = [dict(path=f["path"], added=f["additions"], removed=f["deletions"]) for f in files]
        complete = not page["hasNextPage"] and len(files) == item["size"]["files"] and None not in kinds.values() and (  # the old name could need either key
            not renamed or self.original_paths(files, f"repos/{self.repo}/pulls/{number}/files") and renamed == {f["path"] for f in files if "old_path" in f})
        return dict(item, runs=runs, files=files, all_files=complete, blocked="it is in the merge queue" if node["isInMergeQueue"] else blocked,
                    unsure=node["mergeStateStatus"] == "UNKNOWN" and item["state"] in ("open", "draft"),
                    way=data["viewerDefaultMergeMethod"].lower(), node=node["id"], texts={k: text_of(node[k]) for k in ("mergeBody", "mergeTitle", "squashBody", "squashTitle")})

    def has_checks(self, base):
        """Do checks run in this project at all: on the last commit of the base, or as a workflow?"""
        ref = self.ask(f"checked: ref(qualifiedName: {json.dumps('refs/heads/' + base)}) {{ target {{ ... on Commit {{ statusCheckRollup {{ state }} }} }} }}").get("checked") or {}
        flows = self.api("GET", f"repos/{self.repo}/actions/workflows?per_page=100").get("workflows") or []
        return bool((ref.get("target") or {}).get("statusCheckRollup")) or any(
            f.get("state") == "active" and text_of(f.get("path")).startswith(".github/") for f in flows)

    def rights(self, login):
        """What this person may do here: admin, write, read or none. "" when this account may not ask."""
        try:
            return text_of(self.api("GET", f"repos/{self.repo}/collaborators/{quote(login, safe='')}/permission").get("permission"))
        except (Trouble, AttributeError):
            return ""

    def names(self, row):
        """The old and the new name in a list of changes."""
        return row.get("filename") if row.get("status") != "renamed" else row.get("previous_filename"), row.get("filename")

    def of_branch(self, head, base):
        owner = self.repo.split("/")[0]
        rows = self.api("GET", f"repos/{self.repo}/pulls?state=open&head={quote(head if ':' in head else f'{owner}:{head}', safe=':')}&base={quote(base, safe='')}")
        return rows[0]["number"] if rows else None

    def head_name(self, remote, branch):
        """The name of this branch for the site: with its owner when it is in a fork."""
        path = next((p for name, _, p in self.remotes if name == remote), self.remote)
        return branch if path.lower() in (self.remote.lower(), self.repo.lower()) else f"{path.split('/')[0]}:{branch}"

    def create(self, head, base, title, body, draft):
        return self.api("POST", f"repos/{self.repo}/pulls", dict(title=title, head=head, base=base, body=body, draft=draft))["number"]

    def ready(self, item):
        self.graphql("mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }", id=item["node"])

    def comment(self, kind, number, body):
        return self.api("POST", f"repos/{self.repo}/issues/{number}/comments", dict(body=body))["html_url"]

    def review(self, item, event, sha, body):
        event = {"changes": "REQUEST_CHANGES", "approve": "APPROVE", "comment": "COMMENT"}[event]
        return self.api("POST", f"repos/{self.repo}/pulls/{item['number']}/reviews", dict(commit_id=sha, event=event, body=body))["html_url"], ""

    def merge(self, item, sha):
        """True when a commit of the merge has the mark. A rebase makes none: the commits stay their author's."""
        way = item["way"]
        payload = dict(sha=sha, merge_method=way)
        if way != "rebase":
            title = item["texts"][f"{way}Title"]
            # The trailer of a commit without a text needs its title above it.
            payload.update(commit_title=title, commit_message=with_trailer(f"{title}\n\n{item['texts'][f'{way}Body']}").split("\n", 1)[1].strip("\n"))
        self.api("PUT", f"repos/{self.repo}/pulls/{item['number']}/merge", payload)
        return way != "rebase"

    def close(self, item):
        self.api("PATCH", f"repos/{self.repo}/pulls/{item['number']}", dict(state="closed"))


# ---------------------------------------------------------------- GitLab

GL_WHO = "author { username bot }"
GL_LIGHT = {
    "request": f"""iid webUrl updatedAt state draft diffHeadSha conflicts detailedMergeStatus headPipeline {{ status }} {GL_WHO}
        approvedBy {{ nodes {{ username bot }} }} reviewers {{ nodes {{ username bot mergeRequestInteraction {{ reviewState }} }} }}""",
    "issue": f"iid webUrl updatedAt state {GL_WHO}",
}
GL_TEXTS = f"title description createdAt notes(last: {TALK}) {{ nodes {{ id url body system createdAt maxAccessLevelOfAuthor {GL_WHO} }} }}"
GL_MORE = {
    "request": f"{GL_TEXTS} sourceBranch targetBranch sourceProject {{ fullPath }} diffStatsSummary {{ additions deletions fileCount }}",
    "issue": GL_TEXTS,
}
GL_WHOLE = """squashOnMerge defaultMergeCommitMessage defaultSquashCommitMessage diffStats { path additions deletions }
    headPipeline { status jobs(first: 100) { nodes { name status webPath } } }"""
GL_SAYS = {
    "CI_MUST_PASS": "its pipeline must pass", "CI_STILL_RUNNING": "its pipeline still runs", "DISCUSSIONS_NOT_RESOLVED": "a discussion is not resolved",
    "DRAFT_STATUS": "it is a draft", "NOT_OPEN": "it is not open", "NOT_APPROVED": "it still needs an approval", "BLOCKED_STATUS": "another merge request blocks it",
    "CONFLICT": "it has a conflict", "NEED_REBASE": "the branch must first be brought up to date with its base", "REQUESTED_CHANGES": "a review asks for changes",
}


class GitLab(Host):
    name, title, tool, noun, sign = "gitlab", "GitLab", "glab", "merge request", "!"
    FIELD = {"request": "mergeRequests", "issue": "issues"}

    @staticmethod
    def environment():
        return dict(Host.environment(), NO_PROMPT="1", GLAB_NO_PROMPT="1", GLAB_CHECK_UPDATE="false", GLAB_SEND_TELEMETRY="false")

    def url(self, kind, number):
        return f"https://{self.hostname}/{self.repo}/-/{'merge_requests' if kind == 'request' else 'issues'}/{number}"

    def ask(self, fields, **variables):
        params = "".join(f", ${key}: {'[String!]' if isinstance(value, list) else 'String'}" for key, value in variables.items())
        data = self.graphql(f"query($path: ID!{params}) {{ currentUser {{ username }} project(fullPath: $path) "
                            f"{{ fullPath userPermissions {{ pushCode }} {fields} }} }}", ("headPipeline", "jobs"), path=self.repo, **variables)
        if not data.get("currentUser"):
            raise self.failure("glab auth login")
        found = data.get("project")
        if not found:
            raise Trouble(f"GitLab does not show {self.repo} to this account. If it was renamed, correct the remote.")
        self.viewer, self.repo, self.can_push = data["currentUser"]["username"], found["fullPath"], bool(found["userPermissions"]["pushCode"])
        return found

    def page(self, cursors, picked):
        fields, variables = [], {}
        for kind in KINDS:
            if picked[kind]:
                variables[f"{kind}Ids"] = [str(n) for n in picked[kind]]
                fields.append(f"{kind}Picked: {self.FIELD[kind]}(iids: ${kind}Ids, first: 100) {{ nodes {{ {GL_LIGHT[kind]} }} }}")
        for kind, cursor in cursors.items():
            variables[f"{kind}After"] = cursor
            fields.append(f"{kind}List: {self.FIELD[kind]}(state: opened, sort: UPDATED_DESC, first: {PAGE}, after: ${kind}After) "
                          f"{{ count pageInfo {{ hasNextPage endCursor }} nodes {{ {GL_LIGHT[kind]} }} }}")
        data = self.ask("\n".join(fields), **variables)
        out = {}
        for kind in KINDS:
            listed = data.get(f"{kind}List") or {}
            rows = [self.light(kind, node, False) for node in nodes(data.get(f"{kind}Picked"))] + [self.light(kind, node, True) for node in nodes(listed)]
            page = listed.get("pageInfo") or {}
            if rows or kind in cursors:
                out[kind] = rows, count(listed.get("count")), page.get("endCursor") if page.get("hasNextPage") else None
        return out

    def light(self, kind, node, listed=True):
        who = node.get("author") or {}
        state = {"opened": "open", "locked": "open"}.get(node["state"], node["state"])
        row = dict(number=int(node["iid"]), updated=node["updatedAt"], mine=who.get("username") == self.viewer, bot=bool(who.get("bot")), listed=listed, state=state)
        if kind == "request":
            reviews = {r["username"]: "approved" for r in nodes(node.get("approvedBy")) if not r.get("bot")}
            for r in nodes(node.get("reviewers")):
                if (r.get("mergeRequestInteraction") or {}).get("reviewState") == "REQUESTED_CHANGES" and not r.get("bot"):
                    reviews[r["username"]] = "changes"
            status = node.get("detailedMergeStatus")
            row.update(
                state="draft" if state == "open" and node["draft"] else state, head=node.get("diffHeadSha") or "",
                conflict=None if status in ("UNCHECKED", "CHECKING", "PREPARING") else bool(node["conflicts"]),
                checks=self.checks((node.get("headPipeline") or {}).get("status")), reviews={k: v for k, v in reviews.items() if k != self.viewer},
                review="changes" if "changes" in reviews.values() else "approved" if reviews else "none")
        return row

    @staticmethod
    def checks(status):
        if status in (None, "SKIPPED"):
            return "none"
        return {"SUCCESS": "passed", "FAILED": "failed", "CANCELED": "failed", "CANCELING": "failed"}.get(status, "pending")

    def whole(self, kind, node):
        light, who = self.light(kind, node), node.get("author") or {}
        talk = [dict(id=n["id"], at=n["createdAt"], by=(n.get("author") or {}).get("username", "ghost"), bot=bool((n.get("author") or {}).get("bot")),
                     trusted=text_of(n.get("maxAccessLevelOfAuthor")).lower() in ("developer", "maintainer", "owner"), what="comment",
                     body=text_of(n.get("body")), url=text_of(n.get("url"))) for n in nodes(node.get("notes")) if not n.get("system")]
        more, name = {}, who.get("username", "ghost")
        # The branch of somebody who can push is in the project itself, not in a fork.
        trusted = light["mine"] or any(e["trusted"] for e in talk if e["by"] == name)
        if kind == "request":
            fork = text_of((node.get("sourceProject") or {}).get("fullPath")).lower() != self.repo.lower()
            sizes = node.get("diffStatsSummary") or {}
            more = dict(base=node["targetBranch"], branch=node["sourceBranch"], fork=fork, asked=[
                            r["username"] for r in nodes(node.get("reviewers")) if (r.get("mergeRequestInteraction") or {}).get("reviewState") in ("UNREVIEWED", "REVIEW_STARTED")],
                        size=dict(files=count(sizes.get("fileCount")), added=count(sizes.get("additions")), removed=count(sizes.get("deletions"))))
            trusted = trusted or not fork
        del light["number"], light["listed"]
        return self.item(kind, int(node["iid"]), **light, **more, url=node["webUrl"], title=node["title"], body=text_of(node.get("description")), author=name,
                         trusted=trusted, known=trusted, created=node["createdAt"], edited=None, editor=None, talk=talk)

    def batch(self, keys):
        numbers = {kind: [str(n) for k, n in keys if k == kind] for kind in KINDS}
        data = self.ask("\n".join(f"{kind}Picked: {self.FIELD[kind]}(iids: ${kind}Ids, first: 100) {{ nodes {{ {GL_LIGHT[kind]} {GL_MORE[kind]} }} }}"
                                  for kind in KINDS if numbers[kind]), **{f"{kind}Ids": ids for kind, ids in numbers.items() if ids})
        return {(kind, int(node["iid"])): self.whole(kind, node) for kind in KINDS for node in nodes(data.get(f"{kind}Picked"))}

    def full(self, number):
        found = nodes(self.ask(f"requestPicked: mergeRequests(iids: $requestIds, first: 1) {{ nodes {{ {GL_LIGHT['request']} {GL_MORE['request']} {GL_WHOLE} }} }}",
                               requestIds=[str(number)]).get("requestPicked"))
        self.read = self.calls
        if not found:
            raise Trouble(f"There is no {self.noun} {number} in {self.repo}.", "none")
        node, item = found[0], self.whole("request", found[0])
        if not item["known"]:
            again = self.ask("merged: mergeRequests(authorUsername: $who, state: merged, first: 1) { count }", who=item["author"])
            item["known"] = count((again.get("merged") or {}).get("count")) > 0
        files = [dict(path=f["path"], added=f["additions"], removed=f["deletions"]) for f in node.get("diffStats") or []]
        status = node.get("detailedMergeStatus") or "UNCHECKED"
        complete = len(files) == item["size"]["files"] and self.original_paths(files, f"{self.project()}/merge_requests/{number}/diffs")  # diffStats only gives the new name
        return dict(item, files=files, all_files=complete, way="squash" if node.get("squashOnMerge") else "merge", node="",
                    runs=[dict(name=j["name"], state=text_of(j["status"]).lower(), url=f"https://{self.hostname}{text_of(j.get('webPath'))}")
                          for j in nodes((node.get("headPipeline") or {}).get("jobs"))],
                    unsure=status in ("UNCHECKED", "CHECKING", "PREPARING", "APPROVALS_SYNCING"),
                    blocked="" if status == "MERGEABLE" else GL_SAYS.get(status, f"GitLab says {status.lower().replace('_', ' ')}"),
                    texts=dict(merge=text_of(node.get("defaultMergeCommitMessage")), squash=text_of(node.get("defaultSquashCommitMessage"))))

    def names(self, row):
        return row.get("old_path"), row.get("new_path")

    def has_checks(self, base):
        return bool(nodes(self.ask("pipelines(first: 1) { nodes { id } }").get("pipelines")))

    def rights(self, login):
        return ""

    def project(self, path=None):
        return f"projects/{quote(path or self.repo, safe='')}"

    def of_branch(self, head, base):
        fork, _, branch = head.rpartition(":")
        rows = self.api("GET", f"{self.project()}/merge_requests?state=opened&per_page=100&source_branch={quote(branch, safe='')}&target_branch={quote(base, safe='')}")
        source = self.api("GET", self.project(fork))["id"] if fork and rows else None
        return next((r["iid"] for r in rows if r["source_project_id"] == (source or r["target_project_id"])), None)  # a fork can have the same branch

    def head_name(self, remote, branch):
        path = next((p for name, _, p in self.remotes if name == remote), self.remote)
        return branch if path.lower() in (self.remote.lower(), self.repo.lower()) else f"{path}:{branch}"

    def create(self, head, base, title, body, draft):
        fork, _, branch = head.rpartition(":")
        payload = dict(source_branch=branch, target_branch=base, title=f"Draft: {title}" if draft else title, description=body)
        if fork:
            payload["target_project_id"] = self.api("GET", self.project())["id"]
        return self.api("POST", f"{self.project(fork)}/merge_requests", payload)["iid"]

    def mutate(self, name, number, more=""):
        data = self.graphql(f"mutation($path: ID!, $iid: String!) {{ {name}(input: {{projectPath: $path, iid: $iid{more}}}) {{ errors }} }}", path=self.repo, iid=str(number))
        if (data.get(name) or {}).get("errors", ["no answer"]):
            raise Trouble("; ".join(map(str, (data.get(name) or {}).get("errors", ["GitLab did not answer."]))))

    def ready(self, item):
        self.mutate("mergeRequestSetDraft", item["number"], ", draft: false")

    def comment(self, kind, number, body):
        place = "merge_requests" if kind == "request" else "issues"
        return f"{self.url(kind, number)}#note_{self.api('POST', f'{self.project()}/{place}/{number}/notes', dict(body=body))['id']}"

    def review(self, item, event, sha, body):
        link, warning = self.comment("request", item["number"], body), ""
        try:
            if event == "approve":
                self.api("POST", f"{self.project()}/merge_requests/{item['number']}/approve", dict(sha=sha))
            elif event == "changes":
                self.mutate("mergeRequestRequestChanges", item["number"])
        except Trouble as exc:
            warning = f"The comment is posted, but GitLab did not record the review ({exc}). Do not post it again."
        return link, warning

    def merge(self, item, sha):
        way = item["way"]
        payload = dict(sha=sha, merge_commit_message=with_trailer(item["texts"]["merge"]))
        if way == "squash":
            payload.update(squash=True, squash_commit_message=with_trailer(item["texts"]["squash"]))
        done = self.api("PUT", f"{self.project()}/merge_requests/{item['number']}/merge", payload)
        return bool(done.get("merge_commit_sha") or done.get("squash_commit_sha"))

    def close(self, item):
        self.api("PUT", f"{self.project()}/merge_requests/{item['number']}", dict(state_event="close"))


# ---------------------------------------------------------------- what waits for the lead

def key_of(kind, number):
    return f"{kind}:{number}"


def of_others(item):
    """What people, or their own Director, wrote."""
    return [e for e in item["talk"] if not e["bot"] and not e["ours"]]


def answered_at(item, handled):
    """The last time Director spoke there, or put it aside."""
    return max([e["at"] for e in item["talk"] if e["ours"]] + [text_of((handled or {}).get("at"))], default="")


def streak(item):
    """Answers of Director since a person last wrote. A text with Director's mark is no person's, whoever sent it."""
    found = 0
    for entry in item["talk"]:
        if entry["ours"]:
            found += 1
        elif not entry["bot"] and not entry["marked"]:
            found = 0
    return found


def unseen(item, handled):
    """What others wrote since the lead last read the thread, or since Director's last answer when it never did. An answer proves no reading:
    somebody can write just before it."""
    since = text_of((handled or {}).get("seen")) or answered_at(item, handled)
    return [e for e in of_others(item) if e["at"] > since]


def unread(item, handled):
    return len(unseen(item, handled))


def position(item, handled):
    """(new, followup or waiting, why), from the thread itself and from what director-forge did there."""
    handled = handled or {}
    last = answered_at(item, handled)
    if item["state"] in ("merged", "closed"):
        return "waiting", f"It is {item['state']}"
    if any(e["at"] > last for e in of_others(item)) or handled.get("seen") and unseen(item, handled):
        # A first comment by somebody else on a request nobody answered is still a new request.
        if last or item["own"]:
            return "followup", "Somebody wrote since the last answer"
    if item["own"]:
        for wrong, why in ((item["conflict"], "It has a conflict"), (item["checks"] == "failed", "Its checks fail")):
            if wrong:
                return "followup", why
        return "waiting", "It waits for its checks or for a person"
    if item["bot"]:
        return "waiting", "A bot opened it"
    if item["state"] == "draft":
        return "waiting", "It is a draft"
    if not last:
        return "new", "Director has not answered yet"
    if item["kind"] == "request" and handled.get("head") and handled["head"] != item["head"]:
        return "followup", "It has new commits since the last answer"
    return "waiting", "It waits for its author or for the user"


def link_of(item, handled, at):
    """The field `request` or `issue` of a ticket."""
    out = dict(host=item["host"], number=item["number"], url=item["url"], author=item["author"], state=item["state"], unread=unread(item, handled), at=at)
    if item["kind"] == "request":
        out.update(own=item["own"], head=item["head"], checks=item["checks"], review=item["review"], conflict=item["conflict"] is True, size=item["size"])
    return out


# ---------------------------------------------------------------- what changed since the last look

def remember(item, old=None):
    """What the next look is compared with. No text."""
    kept = {k: item[k] for k in ("updated", "state", "head", "checks", "conflict", "reviews", "edited", "url") if k in item}
    if old and old.get("merge_wait") and item.get("checks") == "pending" and old.get("head") == item["head"] and item["state"] in ("open", "draft"):
        kept["merge_wait"] = True
    return dict(kept, own=item["own"], talk=[e["id"] for e in item["talk"]], talk_at=max([e["at"] for e in item["talk"]], default=""))


def remember_own(old, read, now, state):
    """After Director wrote: its own words and `state`, what it did, are known. All else stays as it was, so that a comment or a push that
    came in between still wakes the lead at the next look. read: the item just before, now: just after."""
    old, fresh = old or remember(read), remember(now)
    missed = [e for e in of_others(now) if e["id"] not in old["talk"] and e["at"] >= old["talk_at"]]
    gone = {e["id"] for e in missed}
    kept = {**fresh, **{k: old[k] for k in ("head", "checks", "conflict", "reviews", "edited") if k in old}, "talk": [i for i in fresh["talk"] if i not in gone]}
    if old.get("merge_wait") and state in ("open", "draft"):
        kept["merge_wait"] = True  # the checks might have finished while Director posted its answer
    if missed:
        kept["talk_at"] = min(e["at"] for e in missed)
    if now["state"] != state:
        kept["state"] = old["state"]
    if missed or any(kept.get(k) != fresh.get(k) for k in fresh if k not in ("talk", "talk_at")):
        kept["updated"] = ""  # the next look reads it whole
    return kept


def differs(old, light):
    if not old:
        return True
    return any(old.get(k) != light[k] for k in ("updated", "state", "head", "checks", "reviews") if k in light) or (
        light.get("conflict") is not None and old.get("conflict") != light["conflict"])


def reasons(item, old, since, viewer, ours):
    """[(why, who, trusted)] and whether Director stays silent in this thread. ours: the head is a commit of this computer."""
    found, silent = [], False
    seen, start = set((old or {}).get("talk", ())), (old or {}).get("talk_at") or since
    for entry in of_others(item):
        if entry["id"] in seen or entry["at"] < start:
            continue
        if entry["marked"] and streak(item) >= SILENCE:
            silent = True
            continue
        found.append(("review" if entry["what"] == "review" else "comment", entry["by"], entry["trusted"]))
    if old and item.get("edited") and item["edited"] != old.get("edited") and item["editor"] not in (None, viewer):
        found.append(("text", item["editor"], item["trusted"] or item["editor"] != item["author"]))
    if item["kind"] == "issue" or not old:
        return found, silent
    found += [("review", login, True) for login, said in item["reviews"].items()
              if old.get("reviews", {}).get(login) != said and not any(w == "review" and by == login for w, by, _ in found)]
    if item["bot"] or item["state"] == "draft" and not item["own"]:
        return found, silent
    who = (None, True) if item["own"] else (item["author"], item["trusted"])
    moved = old.get("head") != item["head"]
    if moved and not ours:
        found.append(("commits", *who))
    if item["conflict"] and not old.get("conflict"):
        found.append(("conflict", *who))
    before = "pending" if moved else old.get("checks")
    # A check that passes matters when a merge, or the end of the draft, waits for it.
    waiting = not item["own"] or item["state"] == "draft" or old.get("merge_wait") and not moved
    if item["checks"] != before and (item["checks"] == "failed" or item["checks"] == "passed" and waiting):
        found.append(("checks", *who))
    return found, silent


def allowed(state, found, now):
    """Without the reasons of those who already woke the lead often today. Also says whether somebody just reached the limit."""
    people = state.setdefault("people", {})
    for login in list(people):
        people[login]["at"] = [t for t in people[login]["at"] if now - DAY < t <= now]
        if not people[login]["at"]:
            del people[login]
    kept, over = [], False
    for why, login, trusted in found:
        person = people.get(login)
        if not trusted and person and len(person["at"]) >= WAKES:
            over |= not person.get("told")
            person["told"] = True
        else:
            kept.append((why, login, trusted))
    for login in {login for _, login, trusted in kept if not trusted}:
        people.setdefault(login, {"at": []})["at"].append(now)
    return kept, over


def observe(state, seen, items, wants, linked, viewer, ours, now, can_push=True):
    """Compare a look with the last one, keep it in `state`, and return the wake-ups, in Director's words only.

    seen: what `look` returned. items: the whole items among those that changed. wants: own, request and issue. linked: {(kind, number): ticket ID}.
    ours: heads that are commits of this computer."""
    events, kept, on, since = [], state.setdefault("items", {}), state.setdefault("on", {}), state.get("latest", "")

    def tell(what, **fields):
        events.append(dict(kind=what, **fields))

    refused = {kind for kind in KINDS if wants[kind] and not can_push}
    wants = dict(wants, **dict.fromkeys(refused, False))
    fresh = {kind for kind in KINDS if wants[kind] and on.get(kind) is not True}
    for kind in KINDS:
        if kind in refused and on.get(kind) != "rights":
            tell(f"{kind}-new", limit="rights")
        elif kind in fresh:
            listed = [row for (k, n), row in seen["items"].items() if k == kind and row["listed"] and not row["bot"]
                      and (kind == "issue" or not row["mine"]) and (k, n) not in linked]
            number = len(listed) if seen["complete"].get(kind) else seen["total"].get(kind, 0)
            if number:
                tell(f"{kind}-new", count=number)
            # What was open before is only noted. Its text is read once something happens there.
            for (k, n), row in seen["items"].items():
                if k == kind and (k, n) not in items:
                    kept[key_of(k, n)] = dict({f: v for f, v in row.items() if f not in ("number", "mine", "bot", "listed")}, talk=[], talk_at=row["updated"], told=True)
        on[kind] = "rights" if kind in refused else wants[kind]
    for (kind, number), item in items.items():
        key, ticket = key_of(kind, number), linked.get((kind, number))
        old = kept.get(key)
        kept[key] = dict(remember(item, old), told=bool(old and old.get("told")))
        if old and item.get("conflict") is None:
            kept[key]["conflict"] = old.get("conflict")  # the site is still computing it
        follows = wants["own"] and ticket if item["own"] else wants[kind]
        if not follows or kind in fresh and not item["own"]:
            kept[key]["told"] = True
            continue
        fields = dict(host=item["host"], number=number, url=item["url"], own=item["own"], **({"ticket": ticket} if ticket else {}))
        was = (old or {}).get("state")
        if item["state"] in ("merged", "closed"):
            if ticket and was in ("open", "draft"):
                tell("issue-update" if kind == "issue" else f"request-{item['state']}", **fields, why=["closed"] if kind == "issue" else [])
            continue
        found, silent = reasons(item, old, since, viewer, item.get("head") in ours)
        if was in ("merged", "closed"):
            found.append(("reopened", item["author"], item["trusted"]))
        starts = not item["own"] and not item["bot"] and item["state"] != "draft" and not kept[key]["told"] and (not old or was == "draft") and (
            was == "draft" or state.get("complete", {}).get(kind) or item["created"] >= since)
        if starts:
            found.append(("new", item["author"], item["trusted"]))
        quiet = silent and not (old or {}).get("silent")
        kept[key]["silent"] = silent or bool((old or {}).get("silent")) and streak(item) >= SILENCE
        found, over = allowed(state, found, now)
        kept[key]["told"] |= starts
        why = sorted({w for w, _, _ in found} - {"new"})
        if any(w == "new" for w, _, _ in found):
            tell(f"{kind}-new", **fields, why=[])
        elif why:
            tell(f"{kind}-update", **fields, why=why)
        if over or quiet:
            tell(f"{kind}-update", **fields, why=why, limit="person" if over else "thread")
    for kind, complete in seen["complete"].items():
        if complete:  # what is no longer in the list, and has no ticket, is closed
            for key in [k for k in kept if k.startswith(kind + ":")]:
                at = kind, int(key.partition(":")[2])
                if at not in seen["items"] and at not in linked:
                    del kept[key]
    state["complete"] = {**state.get("complete", {}), **seen["complete"]}
    state["latest"] = max([row["updated"] for row in seen["items"].values()] + [since])
    return events
