# Investigations: diagnose, audit, plan

An investigation answers a question with evidence and changes nothing. Implementing its answer is a separate decision.

## Dispatch

1. Look at the evidence that exists first. Follow the kind that `director-ticket show <ID>` gives. For a new question:
   `director-ticket add "<question>" --kind investigation --assignee dev --estimate <minutes>`.
2. Take a slug of its own, make the worktree, write its steps (`director-ticket steps <ID> "…" "…" "…"`), and set `--dev <slug>
   --status doing` before you dispatch. If the ticket is yours, keep the same slug and run folder for the report.
3. `director-dev start`, then `ask` with `--expect <run folder>/report.json`. The dev's address, for the brief, is in `director-dev ls`.
   Keep the dev alive while its answer may be implemented.

```markdown
# <Question to investigate>

Investigation only. Answer <question> with reproducible evidence and limitations.
Use <absolute worktree path> from <branch> at <full commit ID>. Your dev address is <address>.
Read <absolute paths to conventions and context>. Work read-only by default.
Allowed experiments are <none, or exact checks and scratch files inside this worktree only>.
Do not implement, commit, push or deploy. Leave unrelated work untouched.
Steps: <3 to 7, the same as on the ticket, each with a visible end>. When one is done, run `director-ticket step done` from the worktree.
After each step and before you report, run `director-dev inbox --mine` there. Do each note that fits the investigation, then run `director-dev inbox --mine --done N`. A note that is no longer listed was canceled. Name in the report those you did not do.
If you need a decision, ask it plainly and stop: your lead answers.
Write <absolute run folder>/findings.md with method, evidence, findings, uncertainties,
recommendation, experiments left behind and open decisions (or explicitly none).
Write <absolute run folder>/report.json last
  {"status":"done|partial|blocked","report":"<absolute run folder>/findings.md",
   "summary":"...","commits":[],"checks":[],"questions":[]}
```

## Review

Set the ticket to `review` when the report is ready. Read the Markdown file that `director-ticket report <ID>` names. Check its evidence
yourself, and look at the Git status and history for changes nobody asked for. No diff and no commit is normal.

Ask for what is missing and keep the experiments. Before you close the ticket, put each open decision on a ticket of its own. Show the user
the findings. **Never integrate an investigation.** When the user asked only for a report, or is away, stop at the report.

## Implement

Settle an unclear scope first (`scope`). Then:

- **`investigations` on**: record the recommendation you checked, as a choice of yours, and implement it. Do not wait for **Implement**.
- **Off**: leave the report in `review` and ask with `--category investigations`, unless the user already approved. Make **Implement** one
  of the answers, because the question disables the button. An approval is the button, an answer on the Board or a direct instruction.
  Never infer one from a changed kind, the history, a pending flag or the report.

1. **Implement** turns the ticket into a change in `todo`. For your own decision, or another form of approval, read the ticket again and do
   it yourself:
   `director-ticket set <ID> --if-status review --if-ready --kind change --status todo --comment "<report path>"`.
2. Read the report again, and check the assignee, comments, pauses and waits. Write a **new** brief, `implement.md`, with the path of the
   report, the agreed scope, the checks and the rules for commits. Write the new steps on the ticket too.
3. Set `doing`. If the dev is idle, with the same address and folder, and the same base branch is checked out:
   `director-dev ask <slug> --if-clean <original commit ID> --file <new brief> --expect <report.json> --log <log>`.
4. If the dev is gone, you cannot check who it is, the base moved or the worktree is not clean: leave the old worktree as it is. Make a new
   slug and worktree from the current base, set `--dev`, then `start` and `ask` with the path of the original report and the new paths.
   Never copy experiments into the change.
5. After a failed send, check that no turn runs before you try again. Then review and integrate it as any change.
