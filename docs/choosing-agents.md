# Agents: who leads, who codes, and with what rights

You have one or two coding agents installed and wonder which can do what. One of them leads: it is the agent you talk to. The others are devs: they do the tickets, each in its own copy of the project. The same agent can do both.

## Which agent can do what

| Agent | Can lead | Can be a dev |
| --- | --- | --- |
| **Claude Code** | Yes | Yes |
| **Codex** | Yes | Yes |
| **Antigravity** | Yes, tried once with stand-in devs | Yes |
| Agents you add | Yes, tested with stand-ins only | Yes |
| Other agents that Herdr knows | No | Yes, with limits |

You choose the model and effort of Claude Code, Codex and Antigravity, and Director shows how much of their plan is used. An agent you add offers its own models, or none, and its usage is not shown. Only Claude Code and Codex can use several accounts.

If Director finds only one of Claude Code and Codex, that agent leads and does the tickets in a new project. Sign in to it separately.
With both installed, Claude Code leads and Codex is the first choice for devs. Director [shares the work](#usage-limits) between them. To use only one, make it the default for devs and turn off **Allowed** for the other in **Settings → Agents**.

The last line of the table is **Basic support**. Director starts these agents and follows their activity, no more. They cannot lead, because they tell Director too little about their work. Some versions never tell Herdr what they are doing. Those cannot take a ticket. If the same agent exists in the list of agents to add, prefer that one.

Gemini CLI is not listed, because Antigravity replaces it.

## Choose the agents

- **The lead:** **Settings → Tech lead**. Choose the agent, the model, the effort and the permissions. Beside Claude Code and Codex, the list shows the agents that are on this computer. A running lead keeps its old settings until you choose **Restart lead** in the project menu.
- **The devs:** **Settings → Agents**. Open an agent, turn on **Allowed**, and set its model and effort. **Use by default** makes it the first choice. The [local model](local-models.md) cannot be the default, and its page has no model or effort for one project.
- **To exchange them:** **Swap lead and devs**, in the project menu. It works when the dev's agent can lead, and not while the devs use **Engine review**.

Changes for devs apply to the next dev. Running devs keep their settings.

Effort is how long the model thinks before it acts. Codex calls it **Reasoning**. More effort is slower and uses more of your plan.

## The lead

The lead plans, gives out the work, checks it and merges it.

**We tested Claude Code and Codex as leads.** Settings lists Antigravity and agents you add under **Not tested yet**.

- **Antigravity** was tried once with the real agent, on December 26, 2026. It gave two small changes to two stand-in devs, refused a wrong one, restarted and
  merged both after a yes. This took 10 minutes and about 16% of the weekly limit of the plan we used. One run does not say how often it works, and yours can use more.
- **Agents you add** were tried as leads in Director with stand-ins only.

Before you use one, Settings says what will be different:

| | Claude Code, Codex | Antigravity | Agents you add |
| --- | --- | --- | --- |
| After a restart | Same conversation | New conversation | Same conversation, if the agent can reopen it |
| Messages in **Brief** | Shown | Not shown | Not shown |
| [Pinned exchanges](overview.md#pin-an-exchange) | Yes | No new pins | No new pins |
| Usage | Shown | Shown | Not shown |

A new conversation does not lose the work: the lead starts again from its handoff, the note that says where things stand. It is told to say so when something waits for you, such as a merge.

These leads also need **Wake on events**, in **Settings → Automation**, because Director wakes them when a dev finishes. If it is off, Settings offers to turn it on.

If the agent needs you to sign in, or stops, the bar says so. [Troubleshooting](troubleshooting.md#the-lead) says what to do for each message.

### An agent you added, as lead

It gets a shorter playbook than Claude Code, so that a small model can follow it. A small model still leads less well: it can split the work badly, or accept code that passes its tests and is not what you asked. Give it one small, clear task at a time, with an example of the right result, and look at the result before you build on it.

**It asks you before each merge.** The question is in **Decisions**, for one version of the code. Only your click there is a yes: a yes in the conversation merges nothing. If you answer **Not yet**, that version stays out until you say yes to it, also when another agent becomes the lead.

**Two commands do the delicate parts for it.** One gives a task to a dev, the other checks the work and merges it:

- They run the tests, show the agent the code before a merge, and refuse work that fails, that is not committed, or that the lead changed itself.
- Work that fails its tests goes back to the dev, twice at most. Then the agent tells you what fails. If it chose a test command that cannot work, give it the right one.
- If the tests fail after the merge, the merge is undone.
- If the agent tries to prepare a dev by hand, Director refuses and answers with the command to use.

**This is not a lock.** Director refuses `git merge` and `git push` to this agent only when the agent asks before it runs a command, or when it is OpenCode 2 or later. Another agent that runs Git without asking is not stopped.

If it does the same thing five times in a row, Director stops it and says so. Write to it to go on.

We tried a small local model (9B) as a lead in five whole runs. It merged nothing before the yes, but it finished the work in none of them: it chose test commands that could not work. A small model still does not finish the work alone.

Start with a small task, and read what it merges. To go back, choose Claude Code or Codex again, then **Restart lead**. Your tickets stay.

## Permissions

This setting decides whether an agent stops to ask before it runs a command.

| Setting | What happens |
| --- | --- |
| **Auto-approve** (default) | The agent runs commands without asking |
| **Ask first** | The agent asks. The lead answers its devs, and you answer the lead |
| **Engine review** | For devs on Claude Code or Codex. The agent's own automatic review decides what may run |

**Auto-approve is the default for the lead and the devs.** Work goes on without you, and an agent can run anything that you can run. A dev works in its own copy of the project, but that copy is not a wall: a command can still reach the rest of your computer. If that worries you, choose **Ask first** for the lead and for each agent you allow, choose **Restart lead** in the project menu, and read [Safety](safety.md).

**Ask first** depends on each agent:

- On Claude Code and Codex, it also applies to a command that you wrote yourself in Settings: Director leaves out the options that let the agent act without asking, such as `--yolo`, or that let its automatic review answer for you. If your command is a script, its own options stay.
- On Antigravity, it uses Antigravity's own mode, which runs edits and safe commands without asking.
- On an agent you added, this choice is named **Pass on its questions**. The agent decides itself what it asks about, and some never ask. This is not a sandbox. To choose a permanent permission, type its number or use the up or down arrow, then press Enter.
- OpenClaw, in its own "ask" mode, refuses to run Python tests by itself, without asking you. That mode is one of OpenClaw's settings, not of Director's.

The settings of [Decisions](decisions.md#choose-what-the-lead-decides-alone) are something else. They say what the lead should bring to you. Permissions say what an agent can run.

## Add another agent

Many agents speak the Agent Client Protocol (ACP), a common language between agents and tools.

1. Go to **Settings → Agents** and press **Add agent**.
2. Search for it. The agents you can add come first, starting with those on your computer. Those you already added are below. The list comes from the public ACP registry, and nothing is installed yet. Crush, Hermes, oh-my-pi and OpenClaw are not in that registry: Director adds them, and their page says so.
3. Read the page. It names the publisher and says what will be installed, from where and how big. Many agents need Node.js: Director then installs its own copy, only for its agents. Yours does not change. Two cases need you first:
   - Director cannot install Hermes. Press **Open its website**, install it from there, then come back and press **Look again**.
   - OpenClaw works through its Gateway, a program that must already run. **Open its page** says how to set it up.
4. Press **Install and add**, or **Add** when nothing must be installed. **This runs code from that publisher, with your rights, now and at each update.** You can leave the page while it installs. **Cancel** stops it, and nothing is added.
5. Director starts the agent once, without a task, to see what it offers. If it says **Sign-in needed**, press **Sign in**. It uses your own account or API key.
6. If it offers several models, choose one. Then press **Use in this project**. On the agent's own page, **Allowed** waits for that choice too.

**Some models run on their provider's servers, and the text of your project goes there.** This is true of OpenCode's own models, whose names start with `opencode/`, even without an account: the page says so. For other models, Director does not know where they run. Ask their provider.

![The page of an agent to add: its publisher, what will be installed with the sizes, and the button Install and add](screenshots/add-agent.png)

If the install fails, the page says why. Press **Continue** or **Try again**: the parts already installed stay.

You can also ask your lead: "I want Kimi as a dev", or "I want a model on my computer." It cannot add an agent itself. A notice appears in the bar, with its reason. **See it** opens the page of that agent, and nothing is installed before you press the button there. **No thanks** ends it: your lead cannot propose that agent again until you add it yourself.

A private agent works too: **Use a custom command**. The command is shown on its page, so do not put a key in it. Director hides keys it recognizes in startup errors.

The agents that Director installs update by themselves, a day after Director first sees a new version: many bad releases are withdrawn on their first day. **Update now**, on the agent's page, ends the wait. Turn off **Update automatically** to stay on a version. If the publisher or the download changes, the update waits for your review.

We tested this mostly with stand-in agents. Many agents of the registry have never been tried with Director. Give a new one a small ticket first.

To run a model on your own computer instead, without a plan or a key, read [Local model](local-models.md).

## Usage limits

Every agent uses your own plan, and several devs use it faster than one. The last line of the [Inspector](overview.md#the-inspector) shows how much is used.

- **Settings → Dev team → Max concurrent devs** limits how many run at once. Empty means no limit. An idle dev counts until it is closed. The lead closes the devs it no longer needs. To free a place now, tell it: "Stop the idle devs."
- **Spread load across providers**, on by default, sends the next dev to the allowed agent with the most plan left. A report less than six hours old counts in full. At 95% or more, Director skips that agent unless every available agent is at 95% or more. A window that has reset counts as 0%. Reports six hours old or older, or without a date, can only break a tie. Director skips signed-out agents.

If a dev stops because its agent reached its limit, its work stays in its copy of the project. Tell the lead whether to wait or to use another agent.

### When memory runs low

A new dev takes about 0.5 to 1 GB before it runs any tests. **Wait for memory** in **Settings → Dev team** keeps the ticket in **To do** if less than 1 GB is available. On Linux the minimum rises to 2 GB when all active tasks spent at least 10% of the last ten seconds waiting for memory.

Close some apps. With **Wake on events** on, Director reminds the lead to retry when memory is available, even if no dev has finished. With it off, ask the lead to retry. The lead checks that the ticket is still ready and authorized.

The check applies to all agents in this project. It never stops a dev or reserves memory for tests. You can turn it off. If the computer cannot report available memory, Director lets the dev start.

### Accounts

If you have two accounts for Claude Code or Codex, choose the lead's in **Settings → Tech lead**. Devs on the same agent use the same account: their page shows **Same as lead**.

**Allow multiple account devs**, in **Settings → Dev team**, lets devs use another account than the lead. It is off by default and not recommended: it can break the terms of your provider, so read them. The switch stays locked until you turn on **I have read and understood**.

## If something goes wrong

- **The usage of Codex is blank.** Click the last line of the Inspector, then **Refresh**. If Codex cannot report the limits, Director uses the latest report from a session of that account. After a change of account, you may need to wait for the first new session.
- **An agent is not in the list.** Install it, start it once by itself, and sign in.
- **"It did not start"** or **"Cannot run on this machine"** comes with the reason. Fix it, then press **Check again**.
- **"It needs its gateway running."** Some agents, such as OpenClaw, work through a program of their own that must already run. Start it as its guide says, outside the terminals of your devs, then press **Check again**.
- **"This project has 2 leads."** With such an agent as the lead, Director cannot tell which of the two sent a command. Close one of them.
- **The lead still uses the old model.** Choose **Restart lead** in the project menu.

Next: [Local model](local-models.md), to run a model on your own computer.
