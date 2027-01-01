# Overview: see where the work stands

You come back to your desk and want to know three things: what is happening, whether anything waits for you, and what to say next. Overview is the page for that.

The **lead** is the agent you talk to. The **devs** are the agents it gives the work to, each in its own copy of the project (a Git worktree).

![The Overview page: the lead's terminal on the left, the dev team in the middle, the Inspector on the right](screenshots/overview.png)

## Read the page in ten seconds

1. **Look at the bar**, at the top. An orange number next to **Decisions** means a question waits for you. Open it first: work may be held until you answer. See [Decisions](decisions.md).
2. **Look at Tech lead**, on the left. Its header says **Working**, **Idle** or **Needs you**.
3. **Look at Dev team**, in the middle. **Needs attention** comes first, then who is working and how far they are.
4. **Talk to the lead.** Type in its terminal, as you would with any coding agent. Say what you want, not who should do it.

You do not need to talk to the devs. The lead tells them what to do, answers them and checks their work.

## The lead

The header shows its agent, model and effort. In a narrow column, it keeps only what fits: point at it to read the rest. A small gauge shows how full its context is, which is the amount of conversation it can keep in mind. It turns amber from 85%. Two arrows to the right, with **Auto-approve** when there is room, mean that the lead runs commands without asking you. See [Agents](choosing-agents.md).

Two views share the same space:

- **Terminal** is the lead's real session.
- **Brief** is the short version: what needs you, the latest exchange, results, who is working and what waits. You can write to the lead from there. Press Enter or **Send**.

The **⋯** menu has **Pin last exchange**, **Pin copied message**, **Lead settings** and **Restart lead**. Keep the tab visible. Director waits up to 30 minutes for the lead to be idle. To stop waiting, open **Restart queued** in the bar and choose **Cancel**.

### Pin an exchange

Pin a message you sent, with the lead's answer, to come back to it later. There are three ways:

- Open the **⋯** menu and choose **Pin last exchange**.
- In **Brief**, click the pin beside your message.
- For an older exchange, copy your message or the answer in the lead's terminal, all of it or a part. Then open the **⋯** menu, or search with Cmd K (Ctrl K on Linux), and choose **Pin copied message**.

**Pin copied message** pins the whole exchange that has this text. If several have it, choose one in the list, or press Esc to close it. If more than eight have it, Director asks you to copy more. It only looks in the lead's current conversation.

Once you have a pin, a pin button shows in the header. It lists the pins of the project, newest first, with the start of each message and answer. The pin on a row unpins it, and **Undo** brings it back for one minute.

Click a pin to go back to the message in the lead's terminal. If Director cannot be sure to find it, it opens a saved copy of the exchange and says why. For example, the message is from another conversation, or the terminal no longer goes back that far.

- A project can have 50 pins. Director never removes one for you: it asks you to unpin one first.
- A copy keeps the first 20,000 characters of your message, and of the answer.
- If a message or an answer may contain a password or a key, Director leaves it out of the copy and tells you.
- Pins stay when you close Director or restart the lead.
- Only a lead on Claude Code or Codex has pins, because Director cannot read the conversations of the others.

## The dev team

Each row is one dev: the title of its ticket, its progress and its step, and who it is (a [teammate](team.md), or **Dev #3**). The groups are **Needs attention**, **Working**, **In review**, **Waiting to start** and **Idle**.

- Click a row to see that dev's terminal. **All devs** brings the list back.
- Point at a row for its notes and its ticket. **More** has its terminal and its files.
- Point at the second line to see when the dev started and how full its context is. From 85%, the percentage stays on the row.
- **Needs lead** means the dev asked the lead something. You have nothing to do.

To tell a dev something, prefer [a note](tickets.md#leave-a-note-to-a-dev) to typing in its terminal. A note does not interrupt it.

Herdr's own sidebar also has one line for each dev. It says **Working** or **Idle**, never that something is wrong. The Dev team does.

Click that line to watch the dev without leaving your tab: its screen, as it changes, with its last 1,000 lines above. You can only watch.
What you type there reaches nobody, and closing it stops nothing. To answer, write to the lead, or open the dev in the Dev team.
If you only see the dev's name, your Herdr cannot show its screen: open the dev in the Dev team.

## The Inspector

The Inspector, on the right, has three tabs.

- **Files** shows what changed. The menu at the top picks whose files you see: yours or a dev's. **Changed** lists the changed files only. **All** shows up to 500 entries per folder and 5,000 in all. If the list stops early, open the same copy in your file manager. Click a file to read or edit it. A Markdown file (`.md`) has two views at the top of the editor: **Edit** for its text, **Read** for the page. In the editor, ⌘S saves, ⌘F finds and ⌘G goes to a line. **+** creates a file in the copy you are looking at. When you open a dev’s copy through a link outside the project, Files shows that copy. If your project is a Git submodule, **All** lists its own files.
- **Tickets** lists open tickets. Click one to open it. Right-click it for the same [actions as on the Board](tickets.md#change-your-mind).
- **Notes** holds the notes for the dev whose files you are looking at.

Each editor keeps its own draft. Open the file again to preview your unsaved work. If there are several drafts, use **Next draft** to compare them.
**Recover draft** opens the version shown. **Discard draft** removes just that version. A window that still has unsaved edits keeps them again when it closes. If the file changed on disk, check it before choosing **Overwrite with my version**.

With the keyboard in the Inspector, press Tab to reach the list. Use ↑ or ↓ to choose a ticket, then press Shift F10 to open its menu. Esc closes it.

![The Inspector with a ticket’s menu open and Priority highlighted](screenshots/inspector-tickets.png)

The last line is your **plan usage**: the highest limit of each agent. Click it to see every limit and a verdict, from **Plenty left** to **Nearly out**.
A figure at least five minutes old shows its age, as in **87% · 11 h ago**. If the time is missing, it says **age unknown**. Warnings and **Quota reached** still apply to reports less than six hours old. At six hours, or if the time is missing, the figure alone no longer triggers a warning. A window that has reset shows 0%.
Director reads the team’s account profiles with the terminal status about every 16 seconds. Click the line, then **Refresh** to check again. Director asks Codex and Antigravity for their limits in the background. For Claude Code, it reads the last report from a session. None of these checks sends a prompt.
An agent that is no longer signed in shows a warning sign and **Signed out** in place of a percentage. Click the line to see the account and the command to type.

The cross hides the Inspector, and the two other columns share its room. To bring it back, click **Show the Inspector**, the panel icon on the right of the Dev team header.
It takes about a second, and the lead's terminal is not restarted.

## The bar

The project's name, at the far left, opens a menu with the search, Settings, the changelog, updates, **Restart lead**, **Reset the layout**, **Exit Director** and [**Remove Director…**](updating.md#uninstall). Then come the pages: Overview, Decisions, Board, Chat, Team, Workflows and [A2A](a2a.md).

**In a narrow window, open the page menu under More or the current page’s name to see the counts.** A dot means another page needs you. The two marks of Autonomy then lose their words and keep their icons. Point at them to read both modes.

On the right:

| On screen | What it does |
| --- | --- |
| A short message or a number of notices | Something to know, such as an update. Click it for the details and what to do |
| Two marks, such as **Ask** and **Cautious** | Autonomy: whether the lead may push, then how much it decides alone. Click them to change either one |
| Moon | [I'm away](away.md): let chosen tickets go on without you |
| **+** | A new ticket |
| Sliders | [Settings](settings.md) |

### The two marks of Autonomy

The first mark says when finished work is pushed. The second says how much the lead decides alone. Each mode has its own icon:

| Mark | Mode | What it means |
| --- | --- | --- |
| First: push | Laptop, **Local** | The lead pushes only when you ask |
| | Question in a bubble, **Ask** | The lead asks you before it pushes |
| | Arrow in a full circle, **Auto push** | Reviewed work is pushed when checks pass |
| Second: decisions | Hand, **Cautious** | The lead asks you before it decides anything on its list |
| | Box, **Product** | The lead makes the product choices and asks you about the rest |
| | Lightning bolt, **Free** | The lead decides everything, sensitive actions included |
| | Checklist, **Custom** | You chose the decisions one by one |

**Amber means that the lead goes ahead without asking you**: it pushes, or it may take a sensitive decision. The other marks are gray.
The same icons are in the menu of the marks and in **Settings → Autonomy**. More about each: [push](integration.md), [decisions](decisions.md#choose-what-the-lead-decides-alone).

The two arrows at the top of **Tech lead** (**Auto-approve**) are something else: they are about the commands the lead runs, not about what it pushes or decides.

### Search and shortcuts

⌘K (Ctrl K outside macOS) searches pages, tickets, settings and actions, such as **Show the brief** or **Show the lead's terminal**. **?** lists every shortcut. While you type in a terminal, every key goes to that terminal: click outside it first.

## Two projects at once

Open each project in its own Herdr space, with its own Director tab. Each one has its own lead, devs, tickets and team. The limit on devs is also set for each project, but your plan is shared: two projects use it faster.

The projects also share the computer’s memory. When it runs low, [new devs wait](choosing-agents.md#when-memory-runs-low).

The devs' news reaches a lead even when its tab is hidden. What you change on a ticket reaches it only while its tab is on screen.

## If something goes wrong

- **The lead says "Not running".** Press **Start lead** in the bar.
- **The columns are too narrow to read.** Widen the window. At around 700 pixels the three columns do not fit well. Hiding the Inspector helps.
- **A column is missing.** After a restart, wait about ten seconds: Director puts back what is missing. Then open the project menu and choose **Reset the layout**.
- **The bar shows "!".** Director could not read the tickets. The devs keep the details they had, until the next check.
- **The page shows another project.** The lead started work in another repository, and the page followed it. The name in the bar tells you where you are.
- **The bar says "Only … GB free".** Your disk is nearly full. The devs still work. See [Troubleshooting](troubleshooting.md#the-devs).
- **The plan usage says "not reported yet".** Click the line, then **Refresh**. Claude Code reports its limits after it answers.
- **The plan usage says "Signed out".** Click the line, then type the command it gives in a terminal. See [Troubleshooting](troubleshooting.md#the-devs).

For anything else, see [Troubleshooting](troubleshooting.md).

Next: [Tickets](tickets.md), where every piece of work is written down.
