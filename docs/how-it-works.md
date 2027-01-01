# How it works

This guide follows one request from the sentence you type to the merged code. Read it once and the rest of Director makes sense.

## The words

- **Lead**: the agent you talk to. It plans, hands out the work, reviews it and merges it. If you have both Claude Code and Codex, Claude Code leads by default. See [Agents](choosing-agents.md#which-agent-can-do-what).
- **Dev**: an agent that does one piece of work for the lead. There can be several at once.
- **Ticket**: one piece of work, with an ID such as `T-12`. All of them are on the **Board**.
- **Worktree**: a second copy of your project's files, made by Git, on its own branch. Each dev has one.
- **Integration**: what happens to work once it is reviewed: merged, pushed, or sent as a pull request.

## The whole path

```mermaid
flowchart TD
  You(["You type a request"]) --> Lead["The lead splits it into tickets"]
  Lead --> A["Dev #1<br/>worktree and branch 1"]
  Lead --> B["Dev #2<br/>worktree and branch 2"]
  A --> Review["The lead reads the changes<br/>and runs the checks again"]
  B --> Review
  Review -->|something is wrong| Lead
  Lead -->|a choice is yours| Decide(["You answer in Decisions"])
  Decide --> Lead
  Review -->|all good| Merge["Merge into your branch,<br/>on your computer"]
  Merge --> Ask{"Push?"}
  Ask -->|you say yes| Push["Push to your remote"]
  Ask -->|not now| Stay["It stays on your computer"]
```

[![A request is typed, three devs start, each with its own copy and branch, and the project's own files stay untouched](screenshots/clip-how-it-works.png)](https://leok.dev/director/media/how-it-works.mp4)

*From one sentence to three devs at work, each in its own copy. [Watch the video](https://leok.dev/director/media/how-it-works.mp4), 15 seconds, no sound.*

## One request, step by step

Say your project is a shop, and you type this in the lead's terminal:

> Let customers export their invoices as CSV, and fix the slow search page.

### 1. The lead splits the work

It reads the project and finds two pieces of work that do not touch the same files. It writes a ticket for each.

*On screen:* two tickets appear on the **Board**.

### 2. Each dev gets its own copy

For each ticket, the lead creates a worktree in `.director/worktrees/` and a branch named `director/…`. The copy also receives
[a few local files](mise.md#files-that-git-does-not-hold) that Git ignores, such as `.env`. The lead writes a **brief**: a short
file with the goal, the steps, the files the dev may change and the checks that must pass. Then it starts the devs together.
If Director loses the receipt for a brief, it asks the lead to check the dev's terminal before trying again.

Your own files do not change. You can keep working in them.

*On screen:* **Dev #1** and **Dev #2** appear in **Dev team**, under **Working**. A row shows the task, the ticket and the progress
that comes from [the steps the dev has done](tickets.md#know-how-long-it-takes). Click it to see its terminal.
If you [pause a ticket](tickets.md#change-your-mind), Director keeps track of the dev's suspended commands across restarts.
**Resume** lets them continue. If the dev has gone, Director ends them when the lead lists the devs again.

### 3. Devs ask the lead, not you

Dev #1 wants to know which date format the project uses. The lead looks at the code and answers.

*On screen:* the row says **Needs lead** for a moment, then goes back to **Working**.

### 4. A choice that is yours

What should an export with no invoice contain? That is a product choice, so by default the lead does not make it. It asks you, with
the options, what each one costs and what it recommends. Tickets that do not depend on the answer go on.

*On screen:* **Decisions** in the bar shows **1**. Choose an option and click **Send answer**.

You can let the lead make such choices. It then shows you what it chose, and you can take it back. See [Decisions](decisions.md).

### 5. The lead reviews

A dev finishes by writing a short report. The lead does not take its word for it: it reads all the changes and runs the checks again. If
something is wrong, it sends the dev back to work.

*On screen:* the ticket is **In review**. In **Inspector → Files**, choose the dev's branch to read the same changes.

### 6. The merge

Both tickets are good. The lead puts them together, runs the full checks on the result, and merges into the branch your project was on
when the work started. If a check fails after the merge, Director tries to undo it. If you staged changes while the checks ran, the merge stays and the lead tells you why. Your staged version and the file on disk both stay as you left them.

*On screen:* the tickets become **Done** and leave the open tickets of the **Board**. The lead tells you what it merged and what it checked.

If a dev starts another turn or gets a new note during the checks, Director keeps the dev and its copy open. The lead can check the new work.

The lead then removes each finished dev's copy and branch. The command it uses refuses while a dev still runs there, also after you moved the project's folder, or when work would be lost.

If you leave an uncommitted change or a new file that Git shows, the lead tells you which file kept the copy.

**Files Git ignores.** Director saves a note, a log or an edited `.env` in `.director/runs/<slug>/left/`. If that folder exists, it uses `left-2/`, then `left-3/` and so on.
The command and the ticket give you the path. Files keep their names, folders and permissions. Links stay links.
If a move fails, the copy stays and the message tells you where to look.

These can go with the copy when Git ignores them:

- Local files Director copied that still match what it wrote.
- Dependencies and build results in `node_modules`, `.venv`, `dist`, `build`, `out`, `target`, `coverage`, `.next`, `.nuxt`, `.turbo`, `.cache`, `.gradle`, `.mypy_cache` and `.ruff_cache`.
- Environments with `pyvenv.cfg`, folders marked with a valid `CACHEDIR.TAG` and Python's `__pycache__` and `.pytest_cache` with only the usual cache files.

After a cherry-pick or rebase, Director checks each change against the destination. The patch must match down to the indentation, line endings and surrounding lines. If it differs, the copy and branch stay.

To see which copies remain, run `director-dev worktree ls`. Director checks each base branch once per list, even when many copies share it.

### 7. The push

By default the lead merges without asking, then asks before it pushes. You can choose **Local**, where it never asks to push, or **Auto push**. If your
project works with pull requests, turn on **Branches**: the lead then never merges into your main branch. It can also open the pull request, answer the comments and correct the work there until somebody merges it. See [Integration](integration.md#work-with-pull-requests).

## What can change the path

- **You want to see the work before it is merged.** Say so in your request. The lead keeps it in review.
- **Two pieces of work touch the same files.** The lead does one after the other.
- **You only want an answer.** Ask for an [investigation](tickets.md): the dev writes a report and changes no code.
- **The change is tiny.** For about ten lines or fewer, the lead may do it itself, without a dev.
- **The work comes from GitHub or GitLab.** If you turn it on, the lead also handles [pull requests](integration.md#handle-the-requests-of-other-people) and [issues](tickets.md#github-issues) from other people. By default it asks you before it merges one or starts work.
- **The question comes from Discord, Slack or Telegram.** If you connect a bot, the lead writes a reply. At first, you send it. See [A2A](a2a.md).
- **The work comes back.** A [workflow](workflows.md) can start it every night, or on each new issue.
- **You are leaving.** [I'm away](away.md) lets the lead go on with the tickets you choose.

The lead keeps its notes in the `.director/` folder of your project, so a new lead can go on from there. To add a preference, tell the lead.
[Settings](settings.md#what-the-lead-remembers) has the details.

## What the lead cannot promise

The lead and the devs are AI agents. They can misread a request, miss a bug in review or write a wrong report. Read what matters to you before you
push it. The rules in this guide are instructions the lead follows, not locks: [Safety](safety.md) says what that means for you.

Next: [Overview](overview.md)
