# Getting started

This guide takes you from nothing to a first finished ticket. After each step it says what you should see, and what to
do if you see something else.

- [1. Install](#1-install)
  - [Before you open the tab](#before-you-open-the-tab)
- [2. Open Director](#2-open-director)
- [3. Choose your agents](#3-choose-your-agents)
- [4. Ask for something small](#4-ask-for-something-small)
- [5. Read the result](#5-read-the-result)
- [Stop for the day](#stop-for-the-day)
- [What to try next](#what-to-try-next)

## 1. Install

You need a Mac with an Apple chip, or Linux. Open the app called **Terminal**, paste this line and press Enter:

```bash
curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh
```

It first looks at what your computer has. Then it says what it will install and from where, and asks one question: type `y` and press Enter to go on.
**Nothing is changed before you say yes.** It then installs what is missing:

- **Git and Python**, two tools that Director uses. On a Mac, a window from Apple opens: click **Install**, and wait until it has finished. On Linux, the line stops and
  gives you the command to type.
- **[Herdr](https://herdr.dev)**, the app where your agents run, with Herdr's own installer.
- **Director**, in the folder `~/.local/share/herdr-director`. Keep this folder: updates go through it.

> [!IMPORTANT]
> **By default, agents run commands without asking and without a sandbox.** The lead, the agent you talk to, starts that way when you open the tab in step 2.
> [Choose what to share before opening the tab](#before-you-open-the-tab). You can change [command permissions](#to-be-asked-first) in the tab.

**You should see** `Director … is installed`, then what to do next. It offers to open Herdr.

If it stops, read its last line: it says why. Then paste the same line again. It goes on from where it was.

**You have no coding agent yet?** That is fine. Director can [add one](choosing-agents.md#add-another-agent) from its settings once it is open. To be the lead,
[Claude Code](https://claude.com/claude-code) and the [Codex CLI](https://github.com/openai/codex) are the two we tested: one is enough. In a terminal, run `claude` or `codex` once on its own to check that you are signed in.
Director can also set up [a model that runs on your computer](local-models.md), for small tasks. That model cannot lead.

Director is free. The lead and each dev are separate sessions that use the plans you already have, so several devs reach a limit sooner than one
agent. If you pay by use, with an API key for example, each session adds to your bill. [Usage limits](choosing-agents.md#usage-limits) says how to hold them back.

### I already have Herdr

Paste the same line. It sees your Herdr, leaves it as it is and only adds Director. If you have Director too, it updates it.

**Or tell your agent.** Give this to an agent that runs in Herdr, such as Claude Code. It is the line of [Director's page in Herdr's gallery](https://herdr.dev/mods/leo-kling/herdr-director):

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: herdr.dev/mods/leo-kling/herdr-director
```

1. The agent reads Director's files, then **should ask you before it installs anything**. It tells you that Director's agents run commands without asking and without a sandbox
   by default, and what it adds to your computer. Read [what the lead checks at startup](#before-you-open-the-tab) before you open Director.
2. After your yes, it runs the line above with `--yes`, which means that you have already answered. Your agent may ask if it can run this command.

**You should see** `Director … is installed` in what the agent did, and **Director** in **New tab**. If you already had Director, it says `updated` or `up to date`. If **Director** is not there, the agent may have copied the files without running the installer.
Paste the line of [step 1](#1-install) yourself: it adds what is missing, and keeps the copy in `~/.config/herdr-app/data/director/backup/` if it is different.

To do it yourself, you need Herdr 0.1.21 or later, Git 2.31 or later and Python 3.9 or later. Then:

```bash
git clone https://github.com/leo-kling/herdr-director.git
cd herdr-director
./install.sh
```

**You should see** a list of the installed files, then `Open it in Herdr: New tab -> Director`. Keep the `herdr-director` folder.

### With mise, Homebrew, apt or dnf

If you already use one of these tools, it can install Director in place of the line above. It brings Director's files, then
**`herdr-director setup` installs Herdr if you do not have it, adds Director to it, and asks first.** If you already have Herdr, from Homebrew for example, you keep it.

**mise**, on macOS and Linux:

```bash
mise use -g --minimum-release-age 0s github:leo-kling/herdr-director && mise exec github:leo-kling/herdr-director -- herdr-director setup
```

By default, mise waits a day before it installs a new version. `--minimum-release-age 0s` takes the last one now.

This line works even if mise is not activated in your terminal. To type `herdr-director` later, for an update for example,
[activate mise](https://mise.jdx.dev/getting-started.html#activate-mise), then open a new terminal.

**Homebrew**, on macOS and Linux:

```bash
brew install leo-kling/tap/herdr-director && herdr-director setup
```

**apt**, on Debian and Ubuntu:

```bash
curl -fsSL https://github.com/leo-kling/herdr-director/releases/latest/download/herdr-director.deb -o /tmp/herdr-director.deb && sudo apt install /tmp/herdr-director.deb && herdr-director setup
```

The first part downloads a file of Director's last release, not a repository. So `apt upgrade` does not update Director: you type the same line again.
The file is not signed. Its checksum is in `SHA256SUMS`, on [the page of the release](https://github.com/leo-kling/herdr-director/releases/latest).

**dnf**, on Fedora:

```bash
sudo dnf install https://github.com/leo-kling/herdr-director/releases/latest/download/herdr-director.noarch.rpm && herdr-director setup
```

This is a file of Director's last release, not a repository. So `dnf install herdr-director` does not find it, and `dnf upgrade` does not update it: you type the
same line again. The file is not signed. Its checksum is in `SHA256SUMS`, on [the page of the release](https://github.com/leo-kling/herdr-director/releases/latest).

**You should see** `Director … is installed`. To update or remove it, use the same tool, in the order that [Updating](updating.md#if-a-package-manager-installed-director) gives.

### If you see something else

| Message | What to do |
| --- | --- |
| `Director needs: git` or `python3` | On Linux, type the command it gives, then paste the line again. |
| `Git … is too old` or `Python … is too old` | Update it, then paste the line again. |
| `Herdr … is too old` | Open Herdr and update it, then paste the line again. |
| `Herdr is not finished` or `was never opened` | Open Herdr once: it installs its last part. Then paste the line again. |
| `Herdr is installed but does not start here` | Usually a Linux without a desktop, such as a server. Install the library it names, then paste the line again. |
| `Herdr needs a Mac with an Apple chip` | Herdr has no version for Macs with an Intel processor. |
| `Director does not run on Windows` | Director runs on macOS and Linux only. WSL may work: nobody has tested it. |
| `There is no terminal to ask you in` | Paste the line in a terminal. In a script, end it with `sh -s -- --yes`: it then asks nothing. With a package, end it with `herdr-director setup --yes`. |
| `Herdr's installer did not download` | Check your connection, then paste the line again. |
| `Herdr is not installed` or `Herdr is not there` | Read the lines above it, from Herdr's installer. Then paste the line again, or install Herdr from [herdr.dev](https://herdr.dev) first. |
| `its last release could not be checked` | An earlier install was cut before its end. Nothing was installed. Check your connection, then paste the line again. |
| `… has changes of its own` | Files were changed or added in the `herdr-director` folder. Move it elsewhere, then paste the line again. |
| `… was already there and stays` | A folder beside `herdr-director`, which the installer never deletes. If a download that was cut left it, you can delete it. |
| `… is ahead of the last release` | The folder holds changes that no release has yet. Nothing was changed. To get a release again, move the folder, then paste the line again. |
| `… appeared during the download` | Something else made the `herdr-director` folder meanwhile, such as a second install. Wait for its end, then paste the line again. |
| `Nothing was changed. Missing:` | Install or update the tools it lists, then run `./install.sh` again. |
| `Only Director's files are in Herdr` | Its files were copied, but its installer never ran. Paste the line that the message gives. |
| `… is unmanaged` | A command in Director's folder was changed or replaced. Move the folder `~/.config/herdr-app/mods/director` elsewhere, then do the same again. |
| `these paths exist and were not installed by Director` | Look at the files it names. To move them to a backup folder and go on, run `./install.sh --backup` in the `herdr-director` folder. |
| `Optional: add … to your PATH` | Nothing to do. You need it only to run Director's commands in your own terminal. |

To see what is there and what is missing at any time, run `~/.local/bin/herdr-director doctor`. It changes nothing.

### Before you open the tab

Open Director only on a project you trust. Before you type, a lead on Claude Code or Codex reads the handoff, project memory and lessons from earlier work.
It checks the team, tickets, active devs, pending decisions and whether you're away.
It can send what it reads to its provider, including instructions you wrote for other agents and Claude Code's memory index (`MEMORY.md`).

To stop Director from including other agents' instructions and the project's instruction files, add `"shared_instructions": []` to `~/.config/herdr-app/data/director/config.json` before you open Director.
If the file does not exist, create it with this content.

```json
{"shared_instructions": []}
```

This still shares project memory and `MEMORY.md` when present. An agent can also read files itself. [Safety](safety.md#privacy) lists the files.

## 2. Open Director

A space is Herdr's place for one project: it keeps a folder, its terminals and its agents together.

Choose a project that is a Git repository, on this computer. Director does not work in Herdr's remote spaces.
For a first try, take a project you know well, with your own work committed.
**A dev needs a first commit to make its copy.** If you just ran `git init`, you can talk to the lead now. Make the first commit yourself before asking for a dev.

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
After the [startup checks](#before-you-open-the-tab), Claude Code or Codex greets you and waits for your request.

About a minute later, the bar may offer to **put the Director logo on this tab**. It is optional: [Appearance](settings.md#appearance) says what it changes in Herdr.
After your answer, it may ask once if you want to [open Director with each project](#open-director-with-each-project).

**If you see something else:**

| What you see | What to do |
| --- | --- |
| **Start anyway** in the bar | The folder is not a Git repository. Close the tab, go to your project's folder in the terminal and open Director again. **Start anyway** runs the lead there without Git. |
| **Start lead** in the bar | The lead is not running. Click it. If it stops again, read the message in the left terminal: the agent may be missing or signed out. |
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

**One agent is enough.** If Director finds only one of Claude Code and Codex, it uses that agent for both the lead and the devs in a new project.
The bar tells you which one. Open the agent on its own to sign in. If you have both, Claude Code leads and Director shares the work between them.

Director keeps your earlier choices. To change one, click the sliders at the right of the bar. Each change is saved at once.

- **Lead** — In **Settings → Tech lead**, choose the **Agent**. Close Settings and click **Start lead** if it stopped. If it is running, choose **Restart lead** in the project menu.
- **Devs** — In **Settings → Agents**, open the agent you want and click **Use by default**.

### To be asked first

By default, the lead and devs run commands without asking you. **Ask first** applies to the lead after a restart. The first startup checks have already run.

1. Click the sliders at the right of the bar. In **Settings → Tech lead**, choose **Ask first**.
2. In **Settings → Agents**, choose **Ask first** for each agent allowed to run as a dev.
3. Close Settings, click the project's name at the left of the bar and choose **Restart lead**. Keep the tab visible. Director waits up to 30 minutes for the lead to be idle. You can cancel from **Restart queued** in the bar.

**Until it restarts, the lead still runs without asking.** To check, look at the top of **Tech lead**: two arrows to the right, or **Auto-approve**, mean that the lead runs without asking. They must be gone.

You then answer the lead's requests, and **the lead answers the devs'**: you are not asked about each command of a dev.

The setting is called **Permissions** for Claude Code and **Approvals** for Codex. [Safety](safety.md#what-agents-may-do) says what each choice does.

## 4. Ask for something small

Click the terminal on the left, type this and press Enter:

> Have a dev add a short overview to README.md. Check it against the code, and don't merge it until I've read it.

**You should see,** within a few minutes:

1. The lead writes a **ticket**: one piece of work, with an ID such as `T-1`. You can find it on **Board**.
2. On **Overview**, **Dev #1** appears in **Dev team**, under **Working**.
3. Click its row to see its terminal. The arrow takes you back to the list.

In a narrow tab, open the page menu under **More** or the current page's name to see the counts. A dot means another page needs you.

You have nothing to type in the dev's terminal. If the dev has a question, its row says **Needs lead** and the lead answers.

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

If your project is also on GitHub or another server, look in **Decisions** for the lead's question about pushing. You can say no, and the work stays on your computer.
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
- **Questions from outside.** Connect Discord, Slack or Telegram: the lead writes a reply, and you send it. See [A2A](a2a.md).
- **Your tools.** Let your agents read a database or Linear, without a password in the chat: see [Connections](connections.md).
- **The right tools for each project.** If your project needs its own version of Node.js, Python or another tool, mise can keep it apart from the
  rest of your computer. It is optional: see [One toolbox per project](mise.md).

## If something goes wrong

[Troubleshooting](troubleshooting.md) lists the messages you can meet.

Next: [How it works](how-it-works.md)
