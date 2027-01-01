# Workflows: work that runs by itself

The tests failed at 02:00. When you sit down, a dev has found the cause, and the fix waits on its own branch. A workflow did that. It is a chain of steps that starts at a time, on a button or on a message from another tool. Its steps can ask your lead (the agent you talk to), a dev (an agent that does a ticket) or you. Several are ready to pick.

Workflows run in [n8n](https://n8n.io), a separate tool for automation. You need one of these:

- **Docker, on this computer.** Director installs its own n8n for you. It downloads about 310 MB.
- **An n8n you already have.** Give its address and an API key in **Settings → Connections**. To start runs from Director, also create an MCP access token in n8n. On another machine, it cannot ask your team or run commands.

n8n is free for your own use and inside your company, with [limits](https://docs.n8n.io/sustainable-use-license/) beyond that.

## Your first workflow

1. Start Docker, open **Workflows** in the bar and press **Start n8n**.
2. Choose **From an example** (in **More** on a narrow screen) or press **E**. Select **Nightly tests, fixed by a dev**, then **Use this**. It is added turned off.
3. A line shows what Director filled in, such as your test command. To change it, click **Run the tests**, then save with ⌘S.
4. This workflow runs commands in your project. Press **Allow commands** if you agree.
5. Press **Test** to see what each step would do. Nothing real happens: see [Test a workflow](#test-a-workflow).
6. Press **Run** to do it now. If the tests fail, a ticket appears on the [Board](tickets.md) and a dev starts.
7. If you like the result, turn on the switch at the top right. On a narrow screen, choose **More → Turn on**. It then runs every night at 02:00. To change the hour, click **Every night**.

[![A workflow open in Director, its steps linked from left to right. In the video, a test fails, a dev fixes it, and the question about the merge waits for you](screenshots/workflows.png)](https://leok.dev/director/media/workflows.mp4)

*One run of a similar workflow: a test fails, a dev fixes it, and you decide on the merge. [Watch the video](https://leok.dev/director/media/workflows.mp4), 9 seconds, no sound.*

## Overnight runs

For the nightly tests, leave the computer plugged in and awake with the lid open, Docker and n8n running. Check the workflow's time zone. A dev started at night uses your plan.

1. In the **Workflows** list, click **Keep awake**. Enter a local date and time after the work should finish, then press **Start timer**. For a run at 02:00, try 09:00 the following morning. The timer starts now and covers the wait too.
2. Check **Awake until** in the bar. Leave Herdr and this Director tab open. You can lock the screen and let it turn off. If the timer fails, the page says so. You can also [keep the computer awake by hand](away.md#keep-the-computer-awake-by-hand).
3. **Stop timer** ends this request early. The workflow stays on. Each timer runs once, even for a daily schedule. Other projects and **I'm away** have separate timers.

Pausing a ticket or stopping its dev leaves the timer and the connection to n8n running.

![The Workflows timer set to 09:00 for the tests scheduled at 02:00](screenshots/keep-awake.png)

Closing the tab or quitting Herdr ends its timer. While the computer stays awake, commands and independent devs can go on. A step that asks the lead, or a dev with a question for the lead, needs the tab. A question for you waits in **Decisions**.

Sleep pauses local work. A timer cannot wake the computer, protect against a closed lid, a flat battery or a power cut, or restart a missed run. On Linux, stop the timer before putting the computer to sleep yourself. After a restart, start Docker and n8n and reopen Director to reconnect the team. Set a new timer if needed.

If **I'm away** is active for this project, a workflow that needs a new dev can wait until you press **Resume**, even after the mandate ends. For an unattended fix, avoid overlapping the two.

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

## Test a workflow

Press **Test** or **T**. The button comes just before **Run**, even on a narrow screen. With unsaved changes, **Save and run** saves them to n8n and runs the workflow for real.

During a test, Director shows each step and what it would do, such as "Would ask a dev: Fix the nightly test failures". No command runs, no message leaves, and no ticket, question or dev is made. Your workflow, its switch and your unsaved changes stay as they are.

![A test of the nightly tests, with the branch "false" chosen. The panel lists each step and what it would do: run the tests, wait, ask a dev to fix them](screenshots/workflow-test.png)

- **What really runs:** conditions, loops and steps that only reshape data.
- **What is replaced:** every other step. It gives sample data to the next one. Code runs only if it is the code of a ready-made example: n8n lets code use the network.
- **The other branch:** under a condition, press the branch to follow, such as **false**. The test starts again that way.
- **The sample data** is what you pinned in n8n, else the example's own, else what the step gave in the last run that succeeded. When a step has none, the page says so, and a later step can fail for that reason alone.

To give your own data, use a terminal. `STEP` is the name of a step:

```sh
director-workflow test WORKFLOW_ID --sample 'Run the tests={"ok": false, "output": "1 test failed"}'
```

A test shows the way through the workflow. It does not show that an account works, that an address answers or that a command succeeds.

Director makes a copy of the workflow in n8n for the test, turned off, and deletes it at the end. If n8n stops in the middle, the next test deletes what is left.

## If you use your own n8n

- **Before you switch to another n8n,** let the runs that wait for an answer finish: after the switch, the answer is not sent. To see or cancel a run, select the n8n that started it.
- **With Docker Engine on Linux,** a published port is enough for Director to call n8n. For the steps that call Director back, such as asking a dev or you, start n8n with `--network host` and `-e N8N_LISTEN_ADDRESS=127.0.0.1`, then connect it again.

## What never happens without you

- **Installing n8n, or deleting its data.**
- **Turning a workflow on.** The lead does it only if you asked for that.
- **Running commands in your project.** Off for each project until you press **Allow commands**.

For the lead, these are instructions, not a lock.

No example merges, pushes or posts anything. A dev's work stays on its branch, and the lead treats it like any other: see [Integration](integration.md).

> [!WARNING]
> **Run** does the steps for real. To only look, press [**Test**](#test-a-workflow). Once allowed, any workflow of the project can run commands, with your rights on this computer.

## When a run waits

**Waiting for your answer**: the question is on the [Decisions](decisions.md) page. **Waiting for the lead** or **a dev**: the run names the ticket. A dev has up to 7 days.

If your answer cannot reach the run, Director says so in a ticket for you, with the reason. It sends an answer only when it knows which step waits for it: in a workflow you draw, put the Wait step right after the step that asks, and let that step ask one question at a time. When the run ends first, its question leaves the page.

**Runs** shows past runs and your last tests, marked "test". On a narrow screen, choose **More → Runs** or press **H**. The list and the history keep updating while a run is in progress, even if n8n is slow.

On a failed run, press **See the error**, then **Retry**. If Director cannot tell whether n8n retried it, it says so: look at the runs before you retry again. **Cancel** ends a run. A dev already at work is left to the lead.

## What has been tried

We ran fourteen of the examples on n8n 3.7.6, in Docker Desktop on macOS, with stand-ins for the agents, the `gh` command and Linear. Others ran with real Claude Code agents.

We tested all fifteen with **Test** on n8n 3.7.6, in Docker on Linux. We also tested a workflow made of steps with real effects, such as requests, code, a command, a file and a ticket. A server of ours counted what reached it: nothing during the test. The same workflow, started with **Run**, reached it four times and added a ticket.

Not tried for real: the database report, a Linear account, a dev or a question from Docker on Linux, n8n Cloud, and an n8n on another machine.

## If something goes wrong

- **"n8n is stopped".** Nothing runs until you start it from the page.
- **Docker is not found.** Press **Get Docker**, start it, then **Check again**.
- **A number is refused.** Type `1000` for one thousand, and `1.5` with a point: `1,000` can be read in two ways.
- **n8n refuses a change.** The page shows the reason that n8n gives, and keeps your changes. Correct what it names, then save again.
- **You want to remove it.** Ask the lead, or run `director-workflow remove`: it keeps your workflows. With `--data-too`, it deletes them for good.

Next: [Connections](connections.md), to let your agents use a database or another tool.
