"""Issue handling with an isolated gh. Only fixtures see the simulated writes."""
import concurrent.futures
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys

import pytest

BIN = Path(__file__).parents[1] / "mods/director/bin"
REPO = "sample/project"
URL = f"https://github.com/{REPO}/issues/"
LABEL = "🤖 Director (AI)"
SHA = "1234567890" * 4
NOW = datetime.now(timezone.utc)
FAKE = '''#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path

home = Path(os.environ["HOME"])
assert os.environ["GH_PROMPT_DISABLED"] == "1"
store = home / "github"
db = json.loads(store.read_text())
if db.get("offline"):
    sys.exit(db["offline"])
if sys.argv[1] == "repo":
    assert sys.argv[2:] == ["view", "--json", "nameWithOwner"]
    print(json.dumps({"nameWithOwner": "sample/project"}))
    sys.exit()
assert sys.argv[1:4] == ["api", "--hostname", "github.com"]
path = sys.argv[4]
payload = json.load(sys.stdin) if "--input" in sys.argv else None
with (home / "calls").open("a") as out:
    print(json.dumps([path, payload]), file=out)

def page(nodes, cursor=None):
    start = int(cursor or 0)
    end = start + db.get("size", 100)
    info = dict(hasNextPage=end < len(nodes), endCursor=str(end))
    return dict(nodes=nodes[start:end], pageInfo=info)

def issue(item):
    result = dict(item)
    for field in ("comments", "labels", "userContentEdits"):
        result[field] = page(item[field])
    return result

if path == "graphql":
    q, v = payload["query"], payload["variables"]
    assert q.startswith("query") and "mutation" not in q
    assert v["owner"] + "/" + v["name"] == db.get("repo", "sample/project")
    repo = dict(defaultBranchRef=dict(target=dict(oid="f"*40)),
                question=dict(name="question") if db.get("question") else None,
                director=dict(name="🤖 Director (AI)") if db.get("label") else None)
    if "state" in v:
        assert "issues(" in q and "UPDATED_AT" in q and "states: [$state]" in q
        rows = [issue(i) for i in db["issues"] if i["state"] == v["state"]]
        repo["issues"] = page(sorted(rows, key=lambda i:i["updatedAt"], reverse=True), v["cursor"])
    else:
        row = next((i for i in db["issues"] if i["number"] == v["number"]), None)
        if "cursor" in v:
            field = next(k for k in ("comments", "labels", "userContentEdits") if k + "(" in q)
            repo["issue"] = {field:page(row[field], v["cursor"])}
        else:
            repo["issue"] = issue(row) if row else None
    if db.get("slow"):
        time.sleep(.2)
    print(json.dumps(dict(data=dict(viewer=dict(login="viewer"), repository=repo))))
elif "/compare/" in path:
    assert "--method" not in sys.argv and "..." + "f"*40 in path
    if db.get("compare") == "unknown":
        sys.exit("HTTP 404")
    print(json.dumps(dict(base_commit=dict(sha="1234567890"*4), status=db.get("compare","ahead"))))
else:
    assert sys.argv[5:] == ["--method", "PATCH" if path.endswith("/1") else "POST", "--input", "-"]
    if path == db.get("fail"):
        sys.exit("HTTP 403")
    if path.endswith("/comments"):
        item = db["issues"][0]
        item["comments"].append(dict(id="posted", url=item["url"]+"#posted", body=payload["body"],
                                      author=dict(login="viewer", __typename="User"),
                                      authorAssociation="NONE", createdAt=item["updatedAt"]))
        store.write_text(json.dumps(db))
    print(json.dumps(dict(html_url="posted-url")))
'''


def stamp(days):
    return (NOW - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


def actor(login):
    return dict(login=login, __typename="Bot" if login == "robot" else "User")


def marker(stage):
    return f"<!-- director:issue-reply stage={stage} -->"


def comment(login="reporter", association="NONE", stage=None, days=2):
    key = f"{login}-{association}-{stage}-{days}"
    return dict(id=key, author=actor(login), authorAssociation=association, createdAt=stamp(days),
                body=marker(stage) if stage else "More info", url=URL + "1#" + key)


def issue(number=1, *comments, closed=None, association="NONE", reason="COMPLETED", edits=()):
    return dict(number=number, url=URL + str(number), author=actor("reporter"), authorAssociation=association,
                title=f"Report {number}", body="Description", comments=comments, labels=[dict(name="bug")],
                state="OPEN" if closed is None else "CLOSED", stateReason=reason if closed is not None else None,
                createdAt=stamp(90), updatedAt=stamp(closed or 0),
                closedAt=stamp(closed) if closed is not None else None,
                userContentEdits=[dict(editor=actor(who), editedAt=stamp(days)) for who, days in edits])


class Project:
    def __init__(self, path):
        self.home = path
        self.project = path / "checkout"
        self.project.mkdir()
        self.env = dict(PATH=str(path), HOME=str(path), HERDR_APP_HOME=str(path))
        (path / "python3").symlink_to(sys.executable)
        (path / "git").symlink_to(shutil.which("git"))
        self.gh = path / "gh"
        self.gh.write_text(FAKE)
        self.gh.chmod(0o700)
        self.body = path / "reply.md"
        self.body.write_text("Thanks!\n")
        self.state = self.project / ".director/github.json"
        self.calls = path / "calls"
        self.set(issue())

    def set(self, *issues, **options):
        (self.home / "github").write_text(json.dumps(dict(issues=issues, **options)))

    def writes(self):
        calls = [json.loads(row) for row in self.calls.read_text().splitlines()]
        return [(path, body) for path, body in calls if path != "graphql" and body is not None]

    def run(self, *args, code=0, cwd=None, tool="github"):
        result = subprocess.run([BIN / ("director-" + tool), *args], env=self.env, cwd=cwd or self.project,
                                capture_output=True, text=True, timeout=20)
        if code is not None:
            assert result.returncode == code, result
        assert "Traceback" not in result.stderr
        return result

    def reply(self, stage, *args, **opts):
        return self.run("reply", "1", "--stage", stage, "--file", self.body, *args, **opts)

    def rows(self, *args, **opts):
        result = json.loads(self.run("list", "--json", *args, **opts).stdout)
        assert result["repo"] == REPO
        return {r["number"]: r for r in result["issues"]}

    def worktree(self):
        other = self.home / "other"
        for args in (["init", "-q"], ["-c", "user.name=test", "-c", "user.email=test@example.invalid",
                                      "commit", "-q", "--allow-empty", "-m", "init"],
                     ["worktree", "add", "-q", "--detach", other]):
            subprocess.run(["git", *args], cwd=self.project, env=self.env, check=True, capture_output=True)
        return other


@pytest.fixture
def app(tmp_path):
    return Project(tmp_path)


def test_paginated_list_statuses_and_cutoff(app):
    ack = comment("viewer", stage="ack", days=5)
    app.set(issue(1, comment(stage="fixed")), issue(2, comment("team", "OWNER"), comment("robot")),
            issue(3, ack, comment(stage="ack"), comment("team", "MEMBER")),
            issue(4, ack, comment("robot"), comment("team", "COLLABORATOR")),
            issue(5, closed=2), issue(6, closed=31), issue(7, closed=4, association="MEMBER"),
            issue(8, closed=4, reason="NOT_PLANNED"), issue(9, comment("viewer"), closed=1),
            issue(10, comment("team", "OWNER", "question"), comment("reporter", days=1)),
            dict(issue(11, closed=41), updatedAt=stamp(0)), issue(12, comment("team", "MEMBER"), comment()),
            size=2)
    rows = app.rows("--all")
    assert {n: r["status"] for n, r in rows.items()} == {
        1: "new", 2: "waiting", 3: "followup", 4: "waiting", 5: "announce", 7: "waiting", 8: "waiting",
        9: "waiting", 10: "followup", 12: "new"}
    assert set(app.rows()) == {1, 3, 5, 10, 12}
    assert set(rows[1]) == {"number", "url", "title", "author", "state", "status", "reason",
                            "last_activity", "labels", "tickets"}
    assert rows[1]["labels"] == ["bug"] and rows[1]["author"] == "reporter"
    assert not app.writes()


def test_only_external_body_edits_count_even_before_a_later_maintainer_edit(app):
    ack = comment("team", "COLLABORATOR", "ack", days=5)
    app.set(issue(1, ack, edits=[("team", 1), ("reporter", 2)]),
            issue(2, ack, edits=[("viewer", 1), ("robot", 2), ("reporter", 6)]),
            issue(3, ack, association="OWNER", edits=[("reporter", 1)]), size=1)
    assert set(app.rows()) == {1}
    app.reply("question", "--dry-run")
    assert not app.writes()


def test_show_url_overrides_repository_and_sanitizes_text(app):
    title = "\033[31m$(touch bad)\n\u202eTitle\x9b"
    app.set(dict(issue(1, dict(comment(), body="\rHello\a")), title=title, body="\033]0;test\a\nBody",
                 labels=[dict(name="a"), dict(name="b")]), size=1)
    row = json.loads(app.run("show", URL + "1#issuecomment-2", "--repo", "other/repo", "--json").stdout)
    assert row["title"] == title and row["comments"][0]["body"] == "\rHello\a"
    assert row["labels"] == ["a", "b"]
    text = app.run("show", "1").stdout
    assert "Body" in text and "Hello" in text
    assert not any(c in text for c in "\033\u202e\x9b\r\a")
    assert len(app.run("list", "--repo", REPO).stdout.splitlines()) == 1
    assert not (app.project / "bad").exists()


@pytest.mark.parametrize("stage", ["answer", "fixed"])
def test_only_tickets_created_after_resolution_need_another_announcement(app, stage):
    app.set(issue(1, comment("viewer", stage=stage, days=6)))
    app.run("add", "Original", "--detail", URL + "1", tool="ticket")
    path = app.state.with_name("tickets.json")
    data = json.loads(path.read_text())
    data["tickets"][0].update(created_at=stamp(10), updated_at=stamp(10))
    path.write_text(json.dumps(data))
    app.run("set", "T-1", "--status", "done", tool="ticket")
    assert app.rows("--all")[1]["status"] == "waiting"
    app.run("add", "Later", "--detail", URL + "1", tool="ticket")
    assert app.rows("--all")[1]["status"] == "waiting"
    app.run("set", "T-2", "--status", "done", tool="ticket")
    assert app.rows()[1]["status"] == "announce"


def test_linked_tickets_done_history_canceled_and_later_answer(app):
    app.set(issue(1, comment("viewer", stage="answer", days=11)), issue(11), issue(2), issue(3),
            issue(4, comment("team", "OWNER", "fixed", days=1)))
    app.run("add", "Work", "--detail", URL + "11", tool="ticket")
    app.run("add", "More", "--detail", URL + "2", tool="ticket")
    app.run("add", "Closed", "--status", "canceled", "--comment", URL + "3 " + URL + "1", tool="ticket")
    app.run("add", "Done", "--status", "done", "--detail", URL + "2 " + URL + "4",
            "--comment", f"See [{URL}1]({URL}1#discussion)", tool="ticket")
    path = app.state.with_name("tickets.json")
    data = json.loads(path.read_text())
    done = data["tickets"][-1]
    done.update(created_at=stamp(10), history=[dict(field="status", at=stamp(4), to="done", **{"from": "doing"})])
    path.write_text(json.dumps(data))
    rows = app.rows("--all")
    assert rows[1]["tickets"] == [dict(id="T-3", status="canceled"), dict(id="T-4", status="done")]
    assert {n: r["status"] for n, r in rows.items()} == {
        1: "announce", 11: "new", 2: "new", 3: "new", 4: "waiting"}


def test_skip_after_ack_only_suppresses_announcements_already_due(app):
    ack = comment("viewer", stage="ack", days=5)
    thanks = dict(comment(days=4), body="Thanks!")
    app.set(issue(1, ack, thanks))
    app.run("add", "Work", "--detail", URL + "1", tool="ticket")
    app.run("skip", "1")
    assert app.rows("--all")[1]["status"] == "skipped"
    app.run("set", "T-1", "--status", "done", tool="ticket")
    assert app.rows("--all")[1]["status"] == "announce"
    app.run("skip", "1")
    assert app.rows("--all")[1]["status"] == "skipped"
    app.set(issue(1, ack, thanks, comment(days=1)))
    assert app.rows()[1]["status"] == "followup"


def test_skip_before_completed_closure_allows_announcement(app):
    app.run("skip", "1")
    skips = json.loads(app.state.read_text())
    skips[URL + "1"]["skipped_at"] = stamp(2)
    app.state.write_text(json.dumps(skips))
    app.set(issue(1, closed=1))
    assert app.rows("--all")[1]["status"] == "announce"
    app.run("skip", "1")
    assert app.rows("--all")[1]["status"] == "skipped"


def test_skip_shared_across_worktrees_until_fresh_activity(app):
    other = app.worktree()
    app.set(issue(1, comment()), issue(2, closed=1))
    app.run("skip", "1", cwd=other)
    app.run("skip", "2")
    assert app.state.exists() and not (other / ".director").exists()
    assert not app.rows()
    app.set(issue(1, comment(), comment("robot"), comment("member", "MEMBER")), issue(2, closed=1))
    assert {r["status"] for r in app.rows("--all").values()} == {"skipped"}
    app.set(issue(1, comment(), comment("visitor", days=1)), issue(2, closed=1, edits=[("reporter", 1)]))
    assert [r["status"] for r in app.rows(cwd=other).values()] == ["followup", "followup"]
    assert not app.writes()


def test_skip_after_reply_ignores_deletion_but_not_new_comment_in_same_second(app):
    ack = comment("viewer", stage="ack", days=5)
    old = comment(days=4)
    app.set(issue(1, ack, old, comment(days=3)))
    app.run("skip", "1")
    app.set(issue(1, ack, old))
    assert app.rows("--all")[1]["status"] == "skipped"
    app.set(issue(1, ack, old, comment("visitor", days=3)))
    assert app.rows()[1]["status"] == "followup"
    app.set(issue(1, ack, old, comment("viewer", stage="answer")))
    assert app.rows("--all")[1]["status"] == "waiting"


def test_damaged_skips_name_their_file(app):
    app.run("skip", "1")
    app.state.write_text("{")
    assert f"cannot read {app.state}" in app.run("list", code=1).stderr


def test_skip_refuses_symlinks(app):
    target = app.home / "outside"
    target.write_text("{}")
    app.state.parent.mkdir()
    app.state.symlink_to(target)
    app.run("skip", "1", code=1)
    assert target.read_text() == "{}" and app.state.is_symlink()
    app.state.unlink()
    app.state.parent.rmdir()
    app.state.parent.symlink_to(app.home)
    app.run("skip", "1", code=1)
    assert not (app.home / "github.json").exists()


def test_only_a_trailing_marker_line_counts(app):
    token = marker("fixed")
    bodies = [f"> {token}", f"Example: {token}", f"{token}\nMore text", f"Reply\r\n{token} \t\r\n"]
    app.set(issue(1, *(dict(comment("team", "MEMBER"), body=body) for body in bodies)))
    row = json.loads(app.run("show", "1", "--json").stdout)
    assert [c["stage"] for c in row["comments"]] == [None, None, None, "fixed"]


def test_exact_dry_run_and_question_labels(app):
    app.set(issue(1, comment(stage="answer")), question=True)
    body = "Thanks! 👩‍💻\n\n\tExample"
    app.body.write_text(body + "\n")
    director = "https://github.com/" + runpy.run_path(str(BIN / "director-issue"))["REPO"]
    expected = (f"> [!IMPORTANT]\n> 🤖 **AI reply: written and posted by [Director]({director})**, "
                f"an AI dev team, from @viewer's account.\n\n{body}\n\n{marker('question')}")
    result = app.reply("question", "--dry-run")
    assert result.stdout == expected + "\n"
    assert LABEL in result.stderr and "question" in result.stderr and "8250df" in result.stderr
    assert not app.writes() and not app.state.parent.exists()
    app.reply("question")
    assert app.writes() == [
        (f"repos/{REPO}/issues/1/comments", {"body": expected}),
        (f"repos/{REPO}/labels", dict(name=LABEL, color="8250df")),
        (f"repos/{REPO}/issues/1/labels", dict(labels=[LABEL, "question"]))]
    app.reply("question", code=4)
    assert len(app.writes()) == 3


@pytest.mark.parametrize(("previous", "stage", "code"), [
    ("ack", "question", 4), ("question", "ack", 4), ("question", "question", 4), ("answer", "answer", 4),
    ("answer", "ack", 4), ("fixed", "answer", 4), ("fixed", "fixed", 4), ("ack", "answer", 0),
    ("question", "answer", 0), ("answer", "fixed", 0), ("ack", "fixed", 0), ("question", "fixed", 0),
])
def test_forward_only_without_fresh_activity(app, previous, stage, code):
    app.set(issue(1, comment(), comment("team", "MEMBER", previous), comment("robot")), size=1)
    app.reply(stage, "--commit", SHA, "--dry-run", code=code)
    assert not app.writes()


def test_direct_reply_obeys_the_same_three_answer_limit_as_the_watcher(app):
    banner = runpy.run_path(str(BIN / "director-sign"))["BANNER"]

    def posted(by, day):
        return dict(comment(by, days=day), body=banner + "\nThanks!\n" + marker("ack"))

    thread = [posted("viewer", 7), posted("visitor", 6), posted("viewer", 5), comment("robot", days=4),
              posted("viewer", 3), posted("visitor", 2)]
    app.set(issue(1, *thread))
    assert "stays silent" in app.reply("answer", "--dry-run", code=4).stderr
    app.set(issue(1, *thread, comment(days=1)))
    app.reply("answer", "--dry-run")
    assert not app.writes()


def test_force_and_fresh_activity(app):
    app.set(issue(1, comment("viewer", stage="fixed")), label=True)
    app.reply("ack", "--force", "--dry-run")
    app.reply("ack", "--force", "--close", "completed", code=4)
    app.reply("fixed", "--force", code=4)
    assert not app.writes()
    app.set(issue(1, comment("team", "OWNER", "fixed"), comment(stage="answer", days=1)), label=True)
    app.reply("question")
    assert app.writes()[-1][1] == dict(labels=[LABEL])


@pytest.mark.parametrize("compare", ["behind", "diverged", "unknown"])
def test_fixed_requires_reachable_sha_even_with_force(app, compare):
    app.set(issue(), compare=compare)
    app.reply("fixed", "--force", "--commit", SHA, "--dry-run", code=4)
    app.reply("fixed", "--commit", "main", code=4)
    assert not app.writes()


def test_fixed_link_and_close(app):
    app.set(issue(), label=True, compare="identical")
    preview = app.reply("fixed", "--commit", SHA[:7], "--close", "completed", "--dry-run")
    assert f"[{SHA[:7]}](https://github.com/{REPO}/commit/{SHA})" in preview.stdout
    assert "completed" in preview.stderr and not app.writes()
    app.body.write_text("Fixed by " + SHA[:8])
    app.reply("fixed", "--commit", SHA, "--close", "not-planned")
    assert "/commit/" not in app.writes()[0][1]["body"]
    assert app.writes()[-1] == (f"repos/{REPO}/issues/1", dict(state="closed", state_reason="not_planned"))


@pytest.mark.parametrize("endpoint", ["labels", "issues/1/labels"])
def test_missing_label_rights_only_warn(app, endpoint):
    app.set(issue(), fail=f"repos/{REPO}/{endpoint}")
    assert "Warning" in app.reply("answer", "--close", "completed").stderr
    assert app.writes()[-1][1]["state"] == "closed"


def test_failed_close_does_not_repost(app):
    app.set(issue(), fail=f"repos/{REPO}/issues/1")
    error = app.reply("answer", "--close", "completed", code=1).stderr
    assert "Comment posted" in error and "closing failed" in error
    # The same command again only retries the close.
    assert "already posted" in app.reply("answer", "--close", "completed", code=1).stderr
    app.reply("answer", code=4)
    assert sum(path.endswith("/comments") for path, _ in app.writes()) == 1


def test_close_after_a_posted_reply_never_posts_again(app):
    app.set(issue(1, comment("viewer", stage="answer")), label=True)
    app.reply("fixed", "--close", "completed", code=4)  # a later stage still needs its own commit and comment
    preview = app.reply("answer", "--close", "completed", "--dry-run")
    assert "only close" in preview.stderr and not preview.stdout and not app.writes()
    assert "Closed" in app.reply("answer", "--close", "not-planned").stdout
    assert app.writes() == [(f"repos/{REPO}/issues/1", dict(state="closed", state_reason="not_planned"))]
    # New activity needs a new answer first, and a closed issue has nothing left to do.
    app.set(issue(1, comment("viewer", stage="answer"), comment(days=1)), label=True)
    app.reply("answer", "--close", "completed", "--dry-run")
    app.set({**issue(1, comment("viewer", stage="answer")), "state": "CLOSED"}, label=True)
    app.reply("answer", "--close", "completed", code=4)
    assert len(app.writes()) == 1


def test_failed_post_stops_before_labels_and_close(app):
    app.set(issue(), fail=f"repos/{REPO}/issues/1/comments")
    app.reply("answer", "--close", "completed", code=1)
    assert len(app.writes()) == 1 and app.writes()[0][0].endswith("/comments")


def test_concurrent_replies_refetch_under_shared_lock(app):
    other = app.worktree()
    app.set(issue(), slow=True)
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda cwd: app.reply("ack", cwd=cwd, code=None), [other, app.project]))
    assert sorted(result.returncode for result in results) == [0, 4]
    assert sum(path.endswith("/comments") for path, _ in app.writes()) == 1


def test_mise_without_an_active_version(app):
    app.set(issue(), offline="mise ERROR No version is set for shim: gh. Run `mise use -g gh@2.97.0` to set a default, "
            "or `mise x gh@2.97.0 -- gh` to run it once.\nmise ERROR Version: 1\nmise ERROR Run with --verbose for more information")
    for args in [("list",), ("show", "1", "--repo", REPO)]:
        assert app.run(*args, code=1).stderr.strip() == "director-github: GitHub CLI is installed but not active, so run mise use -g gh."


def test_invalid_inputs_and_gh_failures(app):
    for body in (" ", "hello\033[31m", marker("answer"), "> [!IMPORTANT]\n> 🤖 **AI reply: written and posted by [Director]"):
        app.body.write_text(body)
        app.reply("ack", code=1)
    assert not app.writes()
    app.run("reply", "1", "--stage", "bad", code=1)
    app.run("show", "https://github.com/sample/project/pull/1", code=1)
    app.run("skip", "0", code=1)
    app.run("list", "--repo", "../project", code=1)
    app.set(issue(), offline="To get started with GitHub CLI, please run: gh auth login\nOr use a token.")
    assert app.run("list", code=1).stderr.strip() == "director-github: Sign in to GitHub with gh auth login."
    app.gh.unlink()
    assert "gh" in app.run("list", code=1).stderr
