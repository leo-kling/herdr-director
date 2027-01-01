# Safety

Director starts agents that change files and run commands on your computer. This guide says what they may do, how far you can rely on their rules,
what Director reads, and what leaves your computer.

## What agents may do

By default, the lead and the devs run **without asking and without a sandbox**. They can read and change any file you can, use the network and
run any command. Use this on projects you trust, on a computer where that is acceptable.

In **Settings → Tech lead**, choose the lead's permissions. In **Settings → Agents**, set permissions for each agent allowed to run as a dev.
**Restart the lead** for the change to take effect. [Step by step](getting-started.md#to-be-asked-first).

| Choice | What happens |
| --- | --- |
| **Auto-approve** (the default) | The agent acts without asking. |
| **Ask first** | The agent uses its own rules for asking. You answer the lead's questions, and the lead answers the devs'. On an agent you added, it is named **Pass on its questions**: some never ask. |
| **Engine review** (devs on Claude Code or Codex) | Claude Code or Codex reviews the requests itself. The lead answers those that remain. |

The lead takes a new choice only when it restarts: click the project's name in the bar and choose **Restart lead**. Two arrows to the right at the top of **Tech lead**
mean that the lead runs without asking. In a wide column, **Auto-approve** is written beside them. For devs, it applies to those that start next: a dev
that is already running keeps the old one.

**If Director opens with each project, no agent starts by itself in a project where you have never used Director.** Its lead waits until you click **Start lead**. [More](getting-started.md#open-director-with-each-project).

**With Ask first, the lead approves the devs' commands, not you.** It is told to stay within the task. If you want to approve each command
yourself, do that work with one agent, outside Director.

On Codex, a dev asks more often when its project uses links to folders kept elsewhere.

## What is protected, and how

**Each dev starts in its own copy** of the project, in `.director/worktrees/`, on its own `director/…` branch. So its work stays apart from
your files until a merge. The merge adds the dev's commits to your branch. Ask the lead if you want them undone.

**The copy also receives some files that Git ignores:** the `.env`, `.env.*` and `mise.local.toml` files at the root of the project, or those that
`.worktreeinclude` lists. A dev can read the passwords they hold. Only the tokens of your [A2A](a2a.md#where-the-token-is) bots are left out. [Choose which files are copied](mise.md#files-that-git-does-not-hold).

**That copy is not a wall.** Without a sandbox, a dev could still write anywhere on your computer. That includes your other projects. The rules below are instructions. Agents
are told to follow them, but nothing blocks one that does not:

- A dev changes files and commits only in its own copy, and never pushes.
- The lead reads all the changes and runs the checks again before a merge.
- The lead asks before the actions below, unless you allow them in [Decisions](decisions.md).
- With **Ask** or **Local**, the lead does not push by itself. See [Integration](integration.md).

What agents write on Git, GitHub and GitLab goes out under your name. Director [signs it as automated](integration.md#what-your-team-signs).

For a protection that cannot be forgotten, use the tool that owns the thing: protect your main branch on GitHub or GitLab, and keep production
keys off the computer where agents run.

## Programs that Director installs

An agent you add is a program of its publisher. **It runs with your rights, like the other agents.** Some also need Node.js. Director then installs its own,
in its data folder, and does not touch the Node.js or mise you may have.

- **Nothing is installed before you accept.** The page says what, from where, and how big when that is known.
- **Versions are exact.** A download that does not match its checksum is deleted. For the few agents that publish none, Director remembers the first download and
  holds one that differs.
- **npm packages are installed without their install scripts,** outside your projects. A project's settings cannot change what is installed.
- **An update waits 24 hours,** because many bad releases are found on their first day. The version that works runs meanwhile. If the publisher or
  the content of a version changes, it waits for your review.
- **A checksum is not a review.** It proves that the file is the one published, not that the program is safe. A package also brings the packages it depends on.

## What the lead asks first

All of these are off at the start, so the lead asks you. Click the two marks at the right of the bar, then **Customize**, to allow one.

- Delete files of the project or your data, change migrations, CI or dependencies.
- Use or create passwords, keys and accounts.
- Spend money, for example with a paid API.
- Change data outside the project, such as a shared database.
- Rewrite Git history that was already pushed.
- Publish, deploy to production, or post outside your project.

When you allow one, the lead goes on without asking and leaves a note on the ticket, which starts with **Flagged**.

## Stop the work

- **One ticket, for now:** right-click it and choose **Pause**. Director interrupts its dev, which keeps its conversation. **Resume** starts it again.
- **One ticket, for good:** right-click it and choose **Cancel ticket**, with a reason. Director interrupts its dev at once, and the lead decides what to clean.
- **The lead and all the devs of this project:** click the project's name in the bar and choose **Exit Director**. Do it in each open project.
- **Workflows:** one that runs by itself goes on after **Exit Director**, and it can start a dev. Turn it off on the **Workflows** page first. To stop those of
  all your projects, run `director-workflow stop`, which stops the n8n that Director started.
- **A bot on Discord, Slack or Telegram:** turn it off in **Settings → A2A**. Nothing is read or sent there any more.

None of these deletes files. What a dev already changed stays in its copy.
Stopping one dev leaves shared services running, including account checks and any [automatic issue reports](#auto-issue) you enabled.

## Privacy

Director has no account and no server, and it sends no usage statistics.

**What stays on your computer:**

- Tickets and decisions, in `.director/` in your project. The lead keeps this folder out of your commits.
- Conversations between agents, notes and settings, in Herdr's data folder: `~/.config/herdr-app/data/director/`.
- A copy of each exchange that you [pin](overview.md#pin-an-exchange), in the `pins` folder there. Only your account can read it. It leaves out a message or an answer that may contain a password or a key.

**What Director reads.** To show your account and how much of your plan is used, it reads the local files of Claude Code, Codex and Antigravity, including the email of the
account. It does not keep or show your sign-in tokens. For **Brief**, it reads the lead's conversation from the files that Claude Code or Codex keep. To pin an exchange and to go back to it, it reads the same files and the lead's terminal.
It reads your clipboard only when you choose **Pin copied message**, to find the exchange. It does not save, show or send the text you copied.

**The lead also reads the instructions you wrote for your other agents, and so sends them to its own provider.** For example, a lead on Antigravity sends
your `~/.claude/CLAUDE.md` to Google. When it starts, each lead runs `director-dev context`, which shows it the first
3,000 characters of these files and where the rest is:

- `CLAUDE.md` in `~/.claude`, `AGENTS.md` in `~/.codex`, and `AGENTS.md` and `GEMINI.md` in `~/.gemini` and `~/.gemini/config`. It does not get those of its own agent
  this way. If you chose another account folder for Claude Code or Codex, Director looks there.
- The `CLAUDE.md` and `AGENTS.md` of your project.
- The list of what Claude Code remembers about this project, `MEMORY.md`.

To stop it for the first two, write `"shared_instructions": []` in `~/.config/herdr-app/data/director/config.json`. You can also list the files to give instead. The
lead still gets project memory (`.director/memory.md`) and `MEMORY.md` when present. An agent can also open a file by itself.

**What uses the network:**

| What | When |
| --- | --- |
| Your agents, with their own providers | All the time. They send what they read, as they do without Director. |
| The Git remote of your Director clone, or GitHub if a package manager installed it | About once an hour, to look for a new version |
| Google, through `agy` | If you use Antigravity, to read its models and usage |
| GitHub through `gh`, or GitLab through `glab` | If you let the lead open or handle [pull requests](integration.md#work-with-pull-requests) or issues, turn on **Follow GitHub CI** or **Auto issue**, or ask the lead to work there |
| The public registry of agents | When you open **Add agent**. If you add one, Director downloads the agent and its updates |
| npm's registry, or your company's if your `~/.npmrc` names one | If you add an agent that is an npm package, for the agent and its updates |
| nodejs.org and GitHub | When you accept an install that lists Node.js or mise |
| Hugging Face and GitHub | When you set up a [local model](local-models.md), to download the model and the program that runs it |
| Docker's registry | If you start n8n from Director, to download it |
| Discord, Slack or Telegram | If you add a bot in [A2A](a2a.md), while Director is open on the project |
| Your own tools | If you add them in [Connections](connections.md), when they are checked or used |

## Messages from outside

With [A2A](a2a.md), people and agents can write to your lead from Discord, Slack or Telegram. It is off until you add a bot. You choose who is heard, and at first
each reply waits for you. Only people you pick can ask for changes, and only in the mode **Talk and work**. A message can still try to trick the lead, and agents without a sandbox can read the token
of the bot: read [what the rights do not protect against](a2a.md#what-the-rights-do-not-protect-against) before you open it to everybody.

## Auto issue

Director can report its own faults as public issues. **This is off until you turn it on**, in **Settings → General**, for each project.

When it is on, Director posts in [its issue tracker](https://github.com/leo-kling/herdr-director/issues) **from your GitHub account**. Anyone can see your name and the report.

- **After a crash,** a report has the versions of Director, Herdr and your system, the agent, the command and its first known subcommand, the type of error and the places in Director's code. It has no error message, no path and nothing from your project.
- **The lead can describe a fault** in three short lines. Director refuses a text with a path, an email address, a link, a likely secret or a name from your project, such as a branch or a ticket title. This filter cannot recognize every private detail.

Each issue ends with a line that says it was automated with Director. Director looks for the same fault first, and opens three issues a day at most. It uses the account `gh` is signed in to, and never asks you for a key.

To stop, turn it off. The reports not sent yet for this project are deleted. The issues already published stay public.

If **Settings** shows a problem beside it, run `gh auth login` in a terminal. Reports wait until GitHub can be reached, 20 at most.

## If you find a security problem

Write in private, not in an issue: [SECURITY.md](../SECURITY.md) says how, and what counts.

Next: [Updating](updating.md)
