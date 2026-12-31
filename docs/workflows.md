# Workflows: work that runs by itself

The tests failed at 02:00. When you sit down, a dev has found the cause, and the fix waits on its own branch. A workflow did that. It is a chain of steps that starts at a time, on a button or on a message from another tool. Its steps can ask your lead (the agent you talk to), a dev (an agent that does a ticket) or you. Several are ready to pick.

Workflows run in [n8n](https://n8n.io), a separate tool for automation. You need one of these:

- **Docker, on this computer.** Director installs its own n8n for you. It downloads about 310 MB.
- **An n8n you already have.** Give its address and an API key in **Settings → Connections**. To start runs from Director, also create an MCP access token in n8n. On another machine, it cannot ask your team or run commands.

Before you switch to another n8n, let any runs waiting for an answer finish. Director skips the reply if you switch first. To see or cancel a run, select the n8n that started it.

If you run your own n8n with Docker Engine on Linux, a published port lets Director call n8n. For steps that call Director back, run n8n with `--network host` and `-e N8N_LISTEN_ADDRESS=127.0.0.1`, then connect it again. Other workflows can run without this change.

n8n is free for your own use and inside your company, with [limits](https://docs.n8n.io/sustainable-use-license/) beyond that.

## Your first workflow

1. Start Docker, open **Workflows** in the bar and press **Start n8n**.
2. Choose **From an example**, then **Nightly tests, fixed by a dev**, then **Use this**. It is added turned off.
3. A line shows what Director filled in, such as your test command. To change it, click **Run the tests**, then save with ⌘S.
4. This workflow runs commands in your project. Press **Allow commands** if you agree.
5. Press **Run** to try it now. If the tests fail, a ticket appears on the [Board](tickets.md) and a dev starts.
6. If you like the result, turn on the switch at the top right. It then runs every night at 02:00. To change the hour, click **Every night**.

[![A workflow open in Director, its steps linked from left to right. In a run, a test fails, a dev fixes it, and the last question waits for you](screenshots/workflows.png)](https://leok.dev/director/media/workflows.mp4)

*One run of a similar workflow: a test fails, a dev fixes it, and you decide on the merge. [Watch the video](https://leok.dev/director/media/workflows.mp4), 8 seconds, no sound.*

In a number field, type `1000` for one thousand. Director refuses a comma followed by three digits because `1,000` could also mean one. Use a point for decimals such as `1.005`.

It runs only while your computer is awake, with Docker and n8n started. After a restart, open Director once: until then, it cannot run commands or ask your team. A dev started at night uses your plan.

You can close Herdr: commands and devs go on, and a question waits for you in **Decisions**. A step that asks the lead needs Herdr and the Director tab open, and so does a dev that has a question for the lead.

## The ready-made examples

"Commands" means that you allow them in the project. "gh" is GitHub's command, installed and signed in.

| Example | What you get | Needs |
| --- | --- | --- |
| **Every day** | | |
| Morning brief | A summary of what waits for you | Nothing |
| Nightly tests, fixed by a dev | A fix on a branch when tests fail | Commands |
| Flaky tests, hunted at night | A dev on tests that fail only sometimes | Commands |
| **Every week** | | |
| Weekly dependency check | Safe updates on a branch | Nothing |
| Guides that no longer match the code | Corrected pages on a branch | Nothing |
| Tickets asleep for two weeks | A proposal, and you decide | Nothing |
| Release notes, drafted for you | A draft in a ticket | Nothing |
| Dead links in your guides | A ticket with the dead links | Commands |
| **When something happens** | | |
| CI failed on the main branch | A dev on the cause | Commands, gh |
| New pull requests, reviewed for you | A review in a ticket. Every 30 minutes, it looks at the 20 newest open ones and takes three at most, the oldest first. From a fork, you are asked first | Commands, gh |
| New GitHub issues, triaged with you | The lead's opinion, then you choose. Every 30 minutes, it takes three at most, the oldest first | For a private repository, a GitHub credential in n8n |
| **From another tool** | | |
| A ticket from any tool | An address that adds tickets | A tool that can reach this computer |
| An error becomes a ticket | A ticket, if you say yes | A tool that can reach this computer |
| Your Linear issues become tickets | Your issues in **Backlog** | A Linear credential in n8n |
| Weekly database report | The result of a query in a ticket | A Postgres credential in n8n |

Director fills in your test command, GitHub repository, main branch and time zone when it finds them. Each example says when it runs, and one that misses something says what it needs.

A tool on the internet cannot reach the n8n that Director installs.

## Make your own

- **Ask for it.** Finish the sentence **Create a workflow that** and press **Ask the lead**. It comes back turned off.
- **Add a ready-made one from a terminal**, in your project. `director-workflow examples` lists them, and `director-workflow example pr-review --save` adds one, turned off.
- **Upload** one n8n workflow file at a time, or draw one with **Open in n8n**.
- **Start from pieces.** A piece is a short chain of steps: ask a dev, the lead or you, run a command, or add a ticket only once. All but the last wait for the answer.

In a terminal, `director-workflow pieces` lists them. This adds one after the step you name:

```sh
director-workflow piece ask-you --into WORKFLOW_ID --after "Run the tests"
```

`director-workflow list` gives the id. Without `--into`, it prints the piece, to paste in n8n.

## What never happens without you

- **Installing n8n, or deleting its data.**
- **Turning a workflow on.** The lead does it only if you asked for that.
- **Running commands in your project.** Off for each project until you press **Allow commands**.

For the lead, these are instructions, not a lock.

No example merges, pushes or posts anything. A dev's work stays on its branch, and the lead treats it like any other: see [Integration](integration.md).

> [!WARNING]
> There is no test mode: running a workflow does its steps for real. Once allowed, any workflow of the project can run commands, with your rights on this computer.

## When a run waits

**Waiting for your answer**: the question is on the [Decisions](decisions.md) page. **Waiting for the lead** or **a dev**: the run names the ticket. A dev has up to 7 days.

If your answer cannot reach the run, Director says so in a ticket for you, with the reason. It sends an answer only when it knows which step waits for it: in a workflow you draw, put the Wait step right after the step that asks, and let that step ask one question at a time. When the run ends first, its question leaves the page.

**Runs** shows past runs. On a failed one, press **See the error**, then **Retry**. If Director cannot tell whether n8n retried it, it says so: look at the runs before you retry again. **Cancel** ends a run. A dev already at work is left to the lead.

## What has been tried

We ran fourteen of the examples on n8n 3.7.6, in Docker Desktop on macOS, with stand-ins for the agents, the `gh` command and Linear. Others ran with real Claude Code agents.

Not tried for real: the database report, a Linear account, Docker on Linux, n8n Cloud, and an n8n on another machine.

## If something goes wrong

- **"n8n is stopped".** Nothing runs until you start it from the page.
- **Docker is not found.** Press **Get Docker**, start it, then **Check again**.
- **n8n refuses a change.** The page shows the reason that n8n gives, and keeps your changes. Correct what it names, then save again.
- **You want to remove it.** Ask the lead, or run `director-workflow remove`: it keeps your workflows. With `--data-too`, it deletes them for good.

Next: [Connections](connections.md), to let your agents use a database or another tool.
