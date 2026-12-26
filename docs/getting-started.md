# Getting started

This guide takes you from nothing to a first finished ticket. After each step it says what you should see, and what to
do if you see something else.

- [Before you start](#before-you-start)
- [1. Install](#1-install)
- [2. Open Director](#2-open-director)
- [3. Choose your agents](#3-choose-your-agents)
- [4. Ask for something small](#4-ask-for-something-small)
- [5. Read the result](#5-read-the-result)
- [Stop for the day](#stop-for-the-day)
- [What to try next](#what-to-try-next)

## Before you start

Run these commands in a terminal. Each one must print a version.

```bash
herdr-app --version
hc --version
git --version        # 2.31 or later
python3 --version    # 3.9 or later
claude --version     # or: codex --version
```

- `herdr-app` and `hc` come with Herdr. If one is not found, install Herdr from [its download page](https://herdr.dev/download/), then open a new terminal.
- One of [Claude Code](https://claude.com/claude-code) and the [Codex CLI](https://github.com/openai/codex) is enough. Open it once by itself to check that you are signed in.
- You need macOS or Linux, with Bash. Herdr also runs on Windows, but Director does not. WSL may work: nobody has tested it.

Director is free. The lead and each dev are separate sessions that use the plans you already have, so several devs reach a limit sooner than one
agent. If you pay by use, with an API key for example, each session adds to your bill. [Usage limits](choosing-agents.md#usage-limits) says how to hold them back.

Choose a project that is a Git repository, on this computer. Director does not work in Herdr's remote spaces.
For a first try, take a project you know well, with your own work committed.

> [!IMPORTANT]
> **By default, agents run commands without asking and without a sandbox.** The lead, the agent you talk to, starts that way as soon as you open the
> Director tab in step 2. You can only change it once the tab is open. Until your first request, the lead only reads its own instructions, so
> [choose to be asked first](#to-be-asked-first) before you type one.

## 1. Install

```bash
git clone https://github.com/leo-kling/herdr-director.git
cd herdr-director
./install.sh
```

**You should see** a list of the installed files, then this line:

```text
Open it in Herdr: New tab -> Director (or search Director in the palette).
```

Keep the `herdr-director` folder. Updates and the uninstall go through it.

**If you see something else:**

| Message | What to do |
| --- | --- |
| `Nothing was changed. Missing:` | Install or update the tools it lists, then run `./install.sh` again. |
| `these paths exist and were not installed by Director` | Look at the files it names. To move them to a backup folder and go on, run `./install.sh --backup`. |
| `Optional: add … to your PATH` | Nothing to do. You need it only to run the `director-…` commands in your own terminal. |
| `Auto-update is off` | Nothing to do. The bar tells you when there is a new version. |
| `Codex CLI not found` or `Claude Code not found` | One of them is enough. You choose it in [step 3](#3-choose-your-agents). |

## 2. Open Director

A space is Herdr's place for one project: it keeps a folder, its terminals and its agents together.

1. In Herdr, click **+** beside **Spaces**, at the top left. A terminal opens. Type `cd` and the path of your project, such as `cd ~/code/acme-shop`, and press Enter.
   The space takes the name of the folder.
2. Click **+** at the end of the tabs and choose **Director**. This guide calls it **New tab → Director**.
3. Keep the tab on screen while it says **Setting up Director…**. This takes a few seconds, then the whole tab appears at once. Director creates its panes only while
   you can see the tab: if you go to another one, it goes on when you come back.

**You should see** three columns under a bar:

- **Tech lead**, on the left: the terminal of the agent you talk to.
- **Dev team**, in the middle: **No dev running** for now.
- **Inspector**, on the right: the files that changed in your project.

Claude Code may ask if you trust the folder. Say yes only if you trust what is in the project.
The lead then reads its instructions and greets you in one line.

About a minute later, the bar may offer to **put the Director logo on this tab**. It is optional: [Appearance](settings.md#appearance) says what it changes in Herdr.
After your answer, it may ask once if you want to [open Director with each project](#open-director-with-each-project).

**If you see something else:**

| What you see | What to do |
| --- | --- |
| **Start anyway** in the bar | The folder is not a Git repository. Close the tab, go to your project's folder in the terminal and open Director again. **Start anyway** runs the lead there without Git. |
| **Start lead** in the bar | The lead is not running. **If you have only Codex, this is expected: go to [step 3](#3-choose-your-agents).** Otherwise click it. If it stops again, read the message in the left terminal: the agent may be missing or signed out. |
| No **Director** in **New tab** | Search for `Director` in Herdr's command palette. |

### Open Director with each project

Director can open its tab by itself when you open a project in Herdr. This is off until you turn it on:

- Click **Open with each project** when the bar asks **Open Director with each project?** It asks once for this computer.
- Or open **Settings → Startup** at any time. **Settings → General** has the choice for one project: **Always** or **Never**.

Then:

- **The tab opens once for each space,** when you start Herdr or when a space's terminal enters a Git project on this computer. If you close the tab or
  choose **Exit Director**, it does not come back before you start Herdr again.
- **You stay where you are.** The tab comes to the front only in the space you are looking at. In another space, its lead starts when you go to the tab.
- **In a project where you have never used Director, the lead waits.** Click **Start lead** when you trust what is in the folder.
- **One tab for each project.** If two spaces show the same project, Director opens in one of them. The projects that are open when you turn this on stay as they are.
- It does not open in your home folder, outside Git or on another machine.

**Director checks that it still works** each time its tab opens and each time you change Herdr's layout. If Herdr has lost what it needs, Director puts it back and the bar says
**Director opens with your projects again**. If that fails, or if it was removed twice, the bar says **Director does not open by itself** and why. To use it
again, turn it off, then on, in **Settings → Startup**.

**What it cannot check:** Herdr keeps this separately for each layout. After you change to a layout where Director has never been open, nothing of Director runs there.
Open its tab once by hand: it then adds what is missing.

When you turn this off, and when you uninstall Director, what it added to Herdr is removed. Your layouts are never changed. An update of Director keeps your choice.

## 3. Choose your agents

Claude Code leads. Devs run on Codex or Claude Code, whichever has more of your plan left. If you have both, you have nothing to change here.

To open **Settings**, click the sliders, the last icon at the right of the bar. Each change is saved at once.

- **You have only Claude Code.** Open **Agents**, click **Claude Code**, then **Use by default**.
- **You have only Codex.** Open **Tech lead** and choose **Codex** beside **Agent**. Close Settings, then click **Start lead** in the bar.

### To be asked first

The lead started by itself in step 2, and **it runs commands without asking you**. So do the devs. To change that before your first request:

1. Click the sliders at the right of the bar. In **Settings → Tech lead**, choose **Ask first**.
2. In **Settings → Agents**, open **Claude Code**, then **Codex**, and choose **Ask first** in both. A new dev can run on either one.
3. Close Settings, click the project's name at the left of the bar and choose **Restart lead**. The lead restarts once it is idle.

**Until it restarts, the lead still runs without asking.** To check, look at the top of **Tech lead**: two arrows to the right, or **Auto-approve**, mean that the lead runs without asking. They must be gone.

You then answer the lead's requests, and **the lead answers the devs'**: you are not asked about each command of a dev.

The setting is called **Permissions** for Claude Code and **Approvals** for Codex. [Safety](safety.md#what-agents-may-do) says what each choice does.

## 4. Ask for something small

Click the terminal on the left, type this and press Enter:

> Have a dev add a short overview to README.md. Check it against the code, and don't merge it until I've read it.

**You should see,** within a few minutes:

1. The lead writes a **ticket**: one piece of work, with an ID such as `T-1`. The number beside **Board** in the bar goes up.
2. **Dev #1** appears in **Dev team**, under **Working**.
3. Click its row to see its terminal. The arrow takes you back to the list.

You have nothing to type there. If the dev has a question, its row says **Needs lead** and the lead answers.

**If no dev appears,** read what the lead says in its terminal. It may be asking you something, or the agent chosen for
the devs may not be installed: go back to [step 3](#3-choose-your-agents).

## 5. Read the result

When the dev has finished, its row moves to **In review**. The lead reads the changes, runs the checks again and tells you what it found.

To read the changes yourself, open the menu at the top of **Inspector → Files** and choose the dev's branch. Click `README.md` to open it.

Then tell the lead what you want:

> Merge it.

or

> Make it half as long, then show me again.

**You should see** the ticket leave the open tickets of the **Board** once the work is merged. The merge is on your computer only.

If your project is also on GitHub or another server, **Decisions** in the bar then shows a number: the lead asks if it may push. You can say no, and the work stays on your computer.
[Integration](integration.md) changes when it asks.

That is a whole ticket. Next time, ask for two or three things in one message: the lead gives them to several devs at once.

## Stop for the day

You can close Herdr: an agent that is working goes on. But Director then no longer tells the lead that a dev has finished, so new work
waits until you open Herdr again. To let work go on while you are out, use [I'm away](away.md) and leave Herdr and the Director tab open.

To stop the lead and the devs, click the project's name at the left of the bar and choose **Exit Director**. It says how many agents stop, and
warns you when a dev's copy holds work that is not committed. Copies, branches, tickets and settings all stay.

To come back, open **New tab → Director** in the same project. If the bar shows **Start lead**, click it. The lead takes up the same
conversation when it can.

## What to try next

- **Work that comes back by itself.** Open **Workflows** in the bar and pick a ready-made one, such as **Morning brief**. It runs in n8n, a separate
  tool: [Workflows](workflows.md#your-first-workflow) says what you need and how to start.
- **The right tools for each project.** If your project needs its own version of Node.js, Python or another tool, mise can keep it apart from the
  rest of your computer. It is optional: see [One toolbox per project](mise.md).

## If something goes wrong

[Troubleshooting](troubleshooting.md) lists the messages you can meet.

Next: [How it works](how-it-works.md)
