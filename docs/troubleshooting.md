# Troubleshooting

Find the words you see on screen, then do what is beside them. Most messages are in the bar: click one to read it in full, with its buttons.

- [Nothing moves](#nothing-moves)
- [Install and open](#install-and-open)
- [The lead](#the-lead)
- [The devs](#the-devs)
- [The screen](#the-screen)
- [GitHub, updates and other tools](#github-updates-and-other-tools)
- [Still stuck](#still-stuck)

## Nothing moves

Look in this order:

1. The top of **Tech lead** says **Needs you**, or its terminal asks a question. Answer it there.
2. **Decisions** in the bar shows a number. A question waits for you: answer it.
3. The moon in the bar shows **Summary**. Click it, then **Resume**. No new dev starts before that.
4. The bar shows **Start lead**. Click it.
5. A ticket says **Waiting for a dev slot**. Tell the lead: "Stop the idle devs."
6. The last line of the Inspector is near 100%. If it shows an age, click the line and choose **Refresh**. If you have reached a limit, wait or tell the lead to use another agent.
7. None of these. Tell the lead: "Nothing moves. Check the devs and the open tickets."

## Install and open

**Director is not in New tab.**
Search for `Director` in Herdr's command palette. If you added Director from Herdr's gallery, also run [the line of the guide](getting-started.md#1-install): it adds the menu entry,
the editor's shortcuts and the skills for Claude Code.

**The installer says a tool is missing.**
Nothing was changed. Install what it lists, then run it again. Git must be 2.31 or later and Python 3.9 or later.

**"This folder is not a Git repository" and Start anyway.**
Open a Herdr space on your project's folder. **Start anyway** runs the lead there, but devs need Git to have their own copies.

**"Director needs a local space."**
The space is on another machine. Director works only on this computer.

**"Setting up Director…" does not end.**
Keep the tab and the window on screen: Director creates its panes only while you can see them. After 25 seconds on screen at most, it shows the tab as it is.
Then choose **Reset the layout** in the project menu, at the left of the bar.

## The lead

**The left side is a plain terminal, and the bar shows Start lead.**
The lead is not running. Click **Start lead**. If it stops again, read the last lines in the terminal. The usual causes are an agent that is not installed or not signed in.

**"… is not installed."**
Install that agent, or open **Settings → Tech lead** and choose another one. Then click **Start lead**.

**"… needs you to sign in."**
The lead's terminal shows the ways to sign in. Type the number of one, press Enter, and follow what it says. To use another agent instead, choose it in
**Settings → Tech lead**, then **Restart lead** in the project menu.

**"… stopped. The lead's terminal says why."**
Read the last lines in the terminal, then choose **Restart lead** in the project menu. If it stops again, choose another agent in **Settings → Tech lead**
and restart the lead once more. Your tickets stay.

**"… needs Wake on events to lead."**
Director wakes this lead when a dev finishes. Without that, the lead waits and the work stops. Turn on **Wake on events** in **Settings → Automation**.

**The lead works with an old model or other old settings.**
It takes them when it restarts. Choose **Restart lead** in the project menu.

**"Lead outdated" or "Lead hasn't read the playbook".**
Director was updated and the lead still has its old instructions. Click the message, then **Tell it to re-read**. See [Updating](updating.md#lead-outdated).

**"Restart queued. Waiting for the lead to be idle."**
Keep the Director tab on screen and let the lead finish its turn. If the lead asked to restart itself while another tab was open, its request waits until you return. If the turn never ends, press Esc in its terminal to stop the turn.

**The lead started a new conversation after a restart.**
Antigravity always does. For another agent, Director could not take up the last one, for example because the agent or the account changed. The lead reads [its notes](settings.md#what-the-lead-remembers) and goes on from there.

**The model, effort or permissions you chose are ignored.**
Look for a warning in **Settings → Tech lead** or **Dev team**. If you start the agent through a script of your own, that script must pass on what it receives, for example
`exec claude "$@"`.

**Your ticket action has no effect.**
Director tells the lead once it is idle, and only while the Director tab is on screen. Open the tab and let the lead finish. While Herdr is closed, nothing
reaches the lead: agents finish what they are doing, and new work waits.

**The lead does not push.**
It depends on the level you chose. [Integration](integration.md#if-something-goes-wrong) gives the cause for each one.

## The devs

**Needs lead.**
The dev asks something. The lead answers technical questions and brings you the rest. If nothing moves, tell the lead: "Dev #2 waits for you."

**Waiting for a dev slot.**
You set a limit in **Settings → Dev team → Max concurrent devs**. The ticket starts when a dev exits. A dev that is idle still holds its place.
The lead closes the devs it no longer needs. To free a place now, tell it: "Stop the idle devs."

**Dev stopped.**
The dev ended before its ticket did. Its copy and its branch are still there. Ask the lead to look at the ticket.

**No dev starts.**
Read the lead's terminal: it says why. The agent may not be installed, not signed in, or not allowed in **Settings → Agents**. In a project with a team set to **Team only**, someone must be
able to take the ticket: see [Team](team.md).

**"Signed out", or "… is signed out, so no dev was started."**
The agent has no sign-in any more, or its provider refused it. Open any terminal and type the command that the message gives, such as `codex login`. With several accounts, the command names the folder of the one that is out.
The warning goes away by itself within a minute, without a restart. Until then, Director gives the new work to your other allowed agents if **Spread load across providers** is on. A dev that is already running stays open.
If there is no network, or if Director cannot tell, it says nothing.

**"Engine review unavailable."**
Your version of Claude Code or Codex does not offer it, or you start it through a script. Update the agent, or choose **Auto-approve** or **Ask first** in **Settings → Agents**.

**A dev's tests fail for lack of a setting or a tool, but they pass in your folder.**
The dev works in a copy, which has only what Git holds and [a few local files](mise.md#files-that-git-does-not-hold). List the others in `.worktreeinclude`.
If the versions of the tools differ, [give the project its own](mise.md).

**"Only 5 GB free, under the limit of 20 GB…"**
Your disk is nearly full. Director has already emptied what it could in the copies where nobody works, and the devs still start. The message names the copy that takes the most room: ask the lead if it is still needed. If it says that the
room is taken elsewhere, the space is used by something else on your computer, such as other projects or the trash. To change the limit, go to **Settings → Disk**.

**A build takes much longer than the last time.**
The disk was short of room, so Director may have emptied the files of the last build in that copy. The ticket has a comment that says so. See [Disk](settings.md#disk).

## The screen

**A column is missing or has an odd size.**
Choose **Reset the layout** in the project menu.

**"Unverified panes."**
Herdr may still be connecting. Wait a few seconds. If the message stays, click it and choose **Reset the layout**.

**"This view could not be re-rendered."**
This banner comes from Herdr when a page took too long to draw, for example with many tickets on a busy computer. Go to another page and back.

**"No usage limit reported yet".**
Claude Code reports its usage after its first answer. If the message stays, the lead was started outside Director: choose **Restart lead** in the project menu.

**After a restart of your computer.**
Open the Director tab again. The lead starts by itself and takes up its last conversation when it can. Antigravity begins a new one. Outside Git, click **Start anyway**.

## GitHub, updates and other tools

**"CI not followed."**
Turn on **Wake on events** and **Follow GitHub CI** in **Settings → Automation**, and check that `gh auth status` works. See [Tickets](tickets.md#follow-github-ci).

**"gh is not signed in", "gh is not installed", or the same for glab.**
A setting needs this program to read GitHub or GitLab. Run the command that the message gives, in any terminal. Director looks again within 5 minutes, and the message goes away. To do without it, turn off what you do not use in
**Settings → Pull requests and issues**, and **Open PR/MR** in **Settings → Autonomy**.

**A pull request or an issue on a ticket does not change any more, or the lead does not see a new one.**
Run `director-forge list` in your project. If it asks you to sign in, run `gh auth login` for GitHub or `glab auth login` for GitLab. Director then looks again within 5 minutes. If it lists what you expect, check the switches in
**Settings → Pull requests and issues**, and **Wake on events** in **Settings → Automation**. See [Integration](integration.md#if-something-goes-wrong).

**The lead says that your account cannot write or merge in the repository.**
The account `gh` or `glab` is signed in to has no right to write in that repository. Ask its owner for the right, or sign in with another account.

**The update does not go through.**
[Updating](updating.md#if-the-update-does-not-go-through) lists each message.

**n8n or a connection does not answer.**
See [Workflows](workflows.md#if-something-goes-wrong) and [Connections](connections.md#if-something-goes-wrong).

**The bot does not answer on Discord, Slack or Telegram.**
Open **A2A** in the bar, then its connection: **Next step** says what is missing. See [A2A](a2a.md#if-something-goes-wrong).

**A workflow says "mise: No such file or directory".**
Write the full path of mise in that step. `command -v mise` shows it. See [One toolbox per project](mise.md#what-changes-with-director).

## Still stuck

These commands change nothing. Run them in your project:

```bash
director-dev ls              # the devs that are running
director-dev engines         # the agents Director can use
director-ticket list         # the tickets
herdr-director doctor        # what is there and what is missing
```

If the shell does not find `director-dev`, use its full path: `~/.config/herdr-app/mods/director/bin/director-dev`.

Then [open an issue](https://github.com/leo-kling/herdr-director/issues/new). Say what you did, what you expected and what you saw. Add your version of Director: it is in the project menu, and a click copies it.
Issues are public: remove names, paths and keys first.

Back to [all the guides](README.md)
