# Settings: change how Director works

Something does not work the way you want, and you look for the switch. Open **Settings** with the sliders at the end of the bar, or press `G` then `S`.

![The Settings page: on the left, the pages in five categories, under Search settings. On the right, one page](screenshots/settings.png)

Each change is saved at once. There is no button to press. If a change cannot be saved, the page says so and offers **Retry**.

## Find the right section

Press `/`, or click **Search settings** at the top, and type a word such as `push` or `limit`. Each line says which page holds the setting. Choose one to open that page.
From the keyboard, `↑` and `↓` go through the list on the left, and `Tab` goes on to the settings of the page.

The list on the left has five categories:

- **Projects**: **General** and **Startup**.
- **Lead**: **Tech lead**, **Autonomy** and **Automation**. The lead is the agent you talk to.
- **Devs**: **Dev team**, **Agents** and **Disk**. The devs are the agents the lead gives work to.
- **Remote & A2A**: **A2A**, **Connections** and **Pull requests and issues**. This is what reaches outside your computer.
- **Director**: **Appearance**, **Add-ons**, **Keyboard** and **Changelog**.

**Before you change something, look under the title of the page.** It says what the change applies to: **This project**, with its name, or **Every project**.

| You want to | Go to | Guide |
| --- | --- | --- |
| Change the lead's agent, model or permissions | **Tech lead** | [Agents](choosing-agents.md) |
| Let the lead decide more, or less | **Autonomy** | [Decisions](decisions.md#choose-what-the-lead-decides-alone) |
| Let the lead push, or stop it | **Autonomy** | [Integration](integration.md) |
| Open pull requests as drafts, or let the lead answer those of others and issues | **Pull requests and issues** | [Integration](integration.md#work-with-pull-requests) |
| Stop the lead from starting a turn by itself | **Automation** | [Below](#automation) |
| Be told when GitHub CI fails | **Automation** | [Tickets](tickets.md#follow-github-ci) |
| Limit how many devs run at once | **Dev team** | [Agents](choosing-agents.md#usage-limits) |
| Choose which agents can be devs, or add one | **Agents** | [Agents](choosing-agents.md#add-another-agent) |
| Turn a Discord, Slack or Telegram bot on or off | **A2A** | [Below](#a2a) |
| Connect a database or another tool | **Connections** | [Connections](connections.md) |
| Change the accent color | **Appearance** | [Below](#appearance) |
| Quit Herdr from a button, with or without its agents | **Add-ons** | [Below](#add-ons) |
| Sort your spaces and agents into groups | **Add-ons** | [Below](#groups-in-the-sidebar) |
| See every shortcut | **Keyboard** | [Below](#keyboard) |
| Choose how much of the disk stays free | **Disk** | [Below](#disk) |
| Read what changed, or report a problem | **Changelog** | [Below](#changelog) |
| Open Director by itself when you open a project | **Startup** | [Below](#startup) |

**Startup**, **Disk**, **Connections**, **Appearance** and **Add-ons** are the same in every project. The other pages belong to one project. **Agents** has a part of each. You add an agent once, for every project. Then each project chooses to use it or not. On the page of an agent you added, the rows are under **In this project** and **In every project**.

## What you start with

If Director finds only one of Claude Code and Codex, that agent takes both roles in a new project. With both installed, you start with these settings.

| Setting | Default |
| --- | --- |
| The lead's agent | Claude Code |
| The devs' agent | Codex first. The lead's agent is allowed too |
| Permissions, for both | **Auto-approve** |
| **Integration** | **Ask**: the lead asks before it pushes |
| **The lead decides** | **Cautious**: it asks you |
| **When to open a PR/MR** | **As a draft, from the start**. It needs **Branches** and **Open PR/MR**, which are off |
| **Answer and correct on its own PR/MR** | On |
| **Handle PR/MR from others**, **Handle new issues** | Off |
| **Wake on events** | On |
| **Follow GitHub CI** | Off |
| **Max concurrent devs** | Empty: no limit |
| [**Wait for memory**](choosing-agents.md#when-memory-runs-low) | On |
| **Spread load across providers** | On |
| **Auto issue** | Off |
| **Open Director with each project** | Off |
| **Keep free (GB)** | 20 |

## The sections with no guide of their own

### General

- **Project tag** marks the project as **Work** or **Personal**. You see it in the project menu. It changes nothing else.
- **Auto issue** reports Director's own errors. When it is on, it posts **public** issues to Director's repository, from your GitHub account. It includes versions, your system, the agent, the command, the type of error and, in some cases, a filtered description from the lead. Leave it off if your project's details must stay private. [Safety](safety.md#auto-issue) says exactly what is sent.
- **Open Director with this project** changes, for this project only, what [Startup](#startup) says. **As everywhere** follows it, and shows if it is on or off. **Always** and **Never** do not.

### A2A

People outside can write to your lead through a bot on Discord, Slack or Telegram. The page lists the bots of this project. Each one says if it works, or what is wrong, such as a token that was refused. The switch turns it on or off at once: when it is off, nothing is read or sent.

**Open A2A** goes to the **A2A** tab for the rest: connect a bot, choose its channels, its people and its mode, send the replies that wait, and read what was said. [A2A](a2a.md) explains it.

### Pull requests and issues

What the lead does on GitHub or GitLab. [Work with pull requests](integration.md#work-with-pull-requests) explains it step by step, and [Tickets](tickets.md#github-issues) does it for issues. **It writes in public, from your account.** Each message says that it was automated. Each time something new wakes the lead, it uses your plan.

| Setting | What it does |
| --- | --- |
| **When to open a PR/MR** | **As a draft, from the start**: the request opens with the first part of the work, the rest goes there too, and the lead marks it as ready at the end. **Once finished**: it opens when the work is reviewed and the checks pass. It is in **Autonomy** too, under **Open PR/MR**. The choice shows once **Branches** and **Open PR/MR** are on |
| **Answer and correct on its own PR/MR** | For a request that Director opened. The lead follows its checks, answers the comments and corrects on the same branch, until it is merged or closed |
| **Handle PR/MR from others** | The lead reads each new one and answers. Then it asks you what to do with it, in [Decisions](decisions.md) |
| **Merge or refuse PR/MR from others** | It chooses without asking you. This one is sensitive |
| **Handle new issues** | The lead reads each new one and answers. It asks you before it starts any work |
| **Start work on issues** | It starts without asking you |

If one of these settings needs `gh` or `glab` and it is missing or signed out, the page says so at the top, with the command to run.

The two that let it choose alone are also in **Autonomy**, with the other [decisions](decisions.md#choose-what-the-lead-decides-alone).

- With **Ask**, the lead asks before each batch it pushes. If it [opens a PR/MR](integration.md#what-the-lead-does-with-its-own-requests), your yes covers opening it and later pushes to that branch. Merging needs a separate yes.
- Some rows need another setting. The row then names the one to turn on: **Wake on events**, **Branches** or **Open PR/MR**.

### Automation

**Wake on events** tells the lead when a dev finishes or a ticket changes, so the work goes on without a message from you. A dev the lead stopped on purpose does not wake it. Once the dev starts a new round, the previous round no longer wakes the lead. Each wake uses your plan. With it off, your ticket actions, your chat mentions and reminders when you return from **I'm away** can still wake the lead. Every lead except Claude Code and Codex needs it: see [The lead](choosing-agents.md#the-lead).

### Startup

**Open Director with each project** opens the Director tab by itself when you open a project. It is off at first. To choose otherwise for one project, go to **General** in that project.

When it is on, the page says if it works, or that something it needs was missing and that Director put it back. If it cannot work, the page says why.

### Disk

Each dev works in its own copy of the project. The files that tools build there can take a lot of room: tens of GB for some projects.

**Keep free (GB)** is the free space you want on your disk. It is 20 at first. Just before a dev starts, if less is free, Director deletes what the tools can build again in the copies where nobody works. It begins with the oldest work and stops when there is enough room.

- **It never deletes code**, nor a file that Git knows or would show you. It also leaves alone your own folder of the project, a copy with a dev, a paused ticket, and what changed in the last 15 minutes.
- **The next build in that copy takes longer**, because it starts again from the beginning. A comment on the ticket says what was emptied.
- **If there is still not enough room**, the dev starts anyway. The bar says how much is free and what takes the most room.
- To turn it off, type 0.

Director recognizes folders that tools mark as caches, such as Rust's `target`. It also recognizes `__pycache__` and `.pytest_cache` when they hold only the usual cache files.
For another tool, go to **Dev team** and write the name of its folder in **Folders your tools can build again**, such as `build` or `web/.next`. Put a comma between two names. Name only folders that a command makes again for this project.

To see what each copy takes, or to make room now, ask the lead. It runs these, and so can you:

```bash
director-dev worktree ls --size          # what each copy takes. It can last a minute
director-dev worktree clean --dry-run    # what would be deleted
director-dev worktree clean              # deletes until there is enough room
director-dev worktree clean fix-cart     # empties this copy, even when there is enough room
```

`worktree clean` lists [local files saved from a copy](how-it-works.md#6-the-merge) separately. It never empties `.director/runs/<slug>/left/` or the numbered folders beside it.

### Appearance

The accent color, and **Director icon in tabs**: the Director logo on its tab, in place of the agent's icon. It is off at first. Herdr has no setting for the icon of a tab, so Director
switches every space to a copy of your current layout. It asks you to confirm. **Turn off** brings your own layout back.

The bar also offers it, once for this computer: **Put the Director logo on this tab?** Click **Add the logo** or **No thanks**. If you do neither, it stays in the bar. It never comes back
after your answer, or after a change you make here. If your version of Herdr or your tabs cannot show the logo, nothing is offered.

### Add-ons

Extra parts of Director. Each one is off until you turn it on, for every project.

**Power button** puts an on/off sign at the top of Herdr's left sidebar. A click never quits at once. It first says how many agents work now, then asks:

![Quit Herdr: how many agents work, what each choice does, then Cancel, Close all tabs and quit, and Quit only](screenshots/power.png)

- **Close all tabs and quit** stops the agents and terminals of every tab on this computer, and Director's devs. What a program has not saved is lost. Your files, worktrees
  and tickets stay. If something does not stop, Herdr stays open and says what.
- **Quit only** closes Herdr. The agents go on in the background, and you find them when you open Herdr again.
- **Cancel**, or Esc, changes nothing. The keyboard starts on **Quit only**, which stops no agent.

Spaces on other machines are never touched.

To show the button, Director switches every space to a copy of your current layout, as for **Director icon in tabs**. Both use the same copy: turning one off keeps the other, and turning
off the last one brings your own layout back.

If you changed your left sidebar yourself, Director leaves it alone and the page says why. You can still turn the add-on on: **Quit Herdr** is then in the command menu (⌘K). Use it too when
the sidebar is hidden, or folded on macOS, where the button has no room.

#### Groups in the sidebar

**Groups in the sidebar** replaces the two lists of Herdr's left sidebar, spaces and agents. The search at its top and the foot stay. Without a group, you see plain lists.

To make a group, click the layers icon beside **Spaces**. Give it a name, a color and one folder or more. Every project in these folders is then in this group. When two groups hold a folder,
the longest path wins. **Other** takes the rest. Esc goes back to the list of groups, and keeps the form open while it has changes that are not saved.

![The left sidebar with two groups, Acme and Side projects: the open spaces of Acme, its closed projects in grey, and below them the agents of both groups](screenshots/sidebar-groups.png)

- **The tabs** show one group at a time, with its number of open spaces. A mark says that an agent of a group you do not see waits for you, or has finished.
- **Spaces** lists the open spaces of the group, then **Closed**: the projects in its folders that are not open. Click one to open it. **Folder gone** means that the folder was moved or deleted.
- **Agents** lists the agents of every group by project, Director's lead and devs included. A small letter in the color of the group says which one. Click an agent to go to it.
- **To stop an agent,** point at its row, click the square, then click **Stop it?**. The square beside **Agents** stops those of the group on screen, and also asks. What an agent has not
  saved is lost. The shell it ran in stays open.

To use the lists without the mouse, give keys to `director.side-spaces` and `director.side-agents` in Herdr's `keys.json`, under `"global"`: they bring the keyboard to a list. There, `↑` and `↓` move, `Enter` opens,
`[` and `]` change the group, `R` reads the folders again, and `Esc` goes back to the terminal. `N` makes a space, `M` opens the menu of a space, and `X` stops an agent.
`director.side-next` and `director.side-previous` change the group from anywhere.

The groups are the same in every project. It uses the same copy of your layout as the power button. If you changed your left sidebar yourself, Director leaves it alone, and this add-on cannot be turned on.

### Keyboard

Press **Page Down** or **Page Up** to read the shortcuts. **Home** and **End** take you to the first and last ones. You can also [read the list here](#every-shortcut).

These five are enough to start.

| Keys | What they do |
| --- | --- |
| ⌘K | Search pages, tickets, settings and actions |
| `C` | New ticket |
| `G` then a letter | Go to a page: `O` Overview, `D` Decisions, `B` Board, `C` Chat, `T` Team, `W` Workflows, `A` A2A, `S` Settings |
| ⌘Enter | Send, create or save |
| Esc | Close or go back |

In **Inspector → Tickets**, use ↑ or ↓ to choose a ticket. **Shift F10** opens its menu. The ticket keys **S**, **P**, **A**, **L** and **M** work here too.

In Settings, Esc first closes an open menu, then leaves a page that says **Back**, then closes Settings. Outside macOS, use Ctrl in place of ⌘. While you type in a terminal, such as the lead's, every key goes to that terminal. Click outside it first. The shortcuts cannot be changed.

### Changelog

Read what changed in each version as plain text. Below the notes, choose **GitHub**, **Report a problem** or **MIT license**. To install a new version, see [Updating](updating.md).
**Remove Director…** opens the [uninstall preview](updating.md#uninstall) for this computer. You can cancel while Director measures the files.
For long lists the dialog shows a count and up to five names per row. The report includes all the names.

## What the lead remembers

The lead can lose its conversation, or you can change the agent that leads. So it keeps what matters in files, in the `.director/` folder of your project:

| File | What it holds |
| --- | --- |
| `lead-state.md` | Where the work stands: running tickets, what waits, next steps |
| `memory.md` | Facts and preferences about the project, one per line |
| `learned.md` | Lessons from tickets that went wrong or changed hands |
| `tickets.json` | Tickets and decisions |

Each new lead reads the first three before it starts. When `learned.md` gets long, the lead sees the older lessons in short. The file keeps everything, and `director-ticket learned --all` prints it.

A new lead also reads the instructions you wrote for the other agents, such as `CLAUDE.md` or `AGENTS.md`, and [sends them to its provider](safety.md#privacy).

To add a preference, tell the lead, or run this in your project:

```bash
director-dev memory add "Write commit messages in English"
director-dev memory show
director-dev memory rm "Write commit messages in English"
```

`director-dev state --show` prints where the work stands. Do not put secrets in these files. The lead keeps `.director/` out of your commits.
To choose which instruction files are read, see [Shared lead context](../CONTRACT.md#shared-lead-context).

## What the page does not offer

A few rare choices live in a file you write yourself: `~/.config/herdr-app/data/director/config.json`. You do not need it to use Director. [CONTRACT.md](../CONTRACT.md) says what it can hold, such as another command to start an agent.

## Every shortcut

Outside macOS, use Ctrl in place of ⌘.

| Where | Keys | What they do |
| --- | --- | --- |
| Everywhere | `⌘K` | Command menu |
| Everywhere | `?` | These shortcuts |
| Everywhere | `C` | New ticket |
| Everywhere | `Esc` | Close, or go back |
| Everywhere | `⌘Enter` | Send, create or save |
| Everywhere | `G` then `O` | Go to Overview |
| Everywhere | `G` then `D` | Go to Decisions |
| Everywhere | `G` then `B` | Go to Board |
| Everywhere | `G` then `C` | Go to Chat |
| Everywhere | `G` then `T` | Go to Team |
| Everywhere | `G` then `W` | Go to Workflows |
| Everywhere | `G` then `A` | Go to A2A |
| Everywhere | `G` then `S` | Go to Settings |
| Lists | `/` | Search in this view |
| Lists | `↑` or `K` | Move up |
| Lists | `↓` or `J` | Move down |
| Lists | `Home` | First |
| Lists | `End` | Last |
| Lists | `Enter` | Open |
| Board and List | `⌘B` | Board or List |
| Board and List | `←` | Column to the left |
| Board and List | `→` | Column to the right |
| Board and List | `Space` | Peek |
| Board and List | `X` | Check a ticket |
| Board and List | `Shift ↑` | Extend up |
| Board and List | `Shift ↓` | Extend down |
| Board and List | `⌘A` | Check all that are shown |
| Board and List | `F` | Add a filter |
| Board and List | `Shift F` | Clear the filters |
| Board and List | `Shift V` | Display options |
| Board and List | `T` | Fold the group |
| Board and List | `⌘Z` | Undo the last change |
| Ticket | `S` | Status |
| Ticket | `P` | Priority |
| Ticket | `A` | Owner |
| Ticket | `L` | Labels |
| Ticket | `E` | Edit the title and the description |
| Ticket | `M` | Comment |
| Ticket | `J` | Next ticket |
| Ticket | `K` | Previous ticket |
| Decisions | `1` | Choose an option, up to 9 |
| Decisions | `H` | Later |
| Workflows | `A` | Write a request |
| Workflows | `E` | Start from an example |
| Workflows | `U` | Open a file |
| Workflows | `O` | Turn on or off |
| Workflows | `N` | Open in n8n |
| Workflows | `⌘Enter` | Run |
| Workflows | `T` | Test |
| Workflows | `H` | Past runs |
| Workflows | `⌘S` | Save to n8n |
| Workflows | `⌘Z` | Undo |
| Workflows | `Shift ⌘Z` | Redo |
| Workflow drawing | `←` | Choose a step, with any arrow |
| Workflow drawing | `Shift ←` | Move the step, with any arrow |
| Workflow drawing | `Enter` | Open the step |
| Workflow drawing | `C` | Connect the step to another |
| Workflow drawing | `D` | Turn the step off or on |
| Workflow drawing | `Delete` | Remove the step or the link |
| Workflow drawing | `1` | Show everything |
| Workflow drawing | `0` | Actual size |
| Workflow drawing | `+` | Zoom in |
| Workflow drawing | `-` | Zoom out |
| Editor | `⌘S` | Save |
| Editor | `⌘F` | Find |
| Editor | `⌘G` | Go to line |
| Editor | `F3` | Next match |
| Editor | `Shift F3` | Previous match |

The messages in **Chat** have [keys of their own](tickets.md#see-what-the-agents-say-to-each-other), to answer, vote or put a mark.

## If something goes wrong

- **A change has no effect.** Changes for the lead need **Restart lead**, in the project menu. Director waits up to 30 minutes for the lead to be idle. Open **Restart queued** in the bar and choose **Cancel** to keep the current session running. Changes for devs apply to the next one.
- **The settings of another project appear.** Most pages belong to one project. Its name is under the title, after **This project**.

Next: [Integration](integration.md), for how finished work reaches your branch and GitHub.
