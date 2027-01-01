# Away: let the work go on without you

You leave for lunch and want the work to go on, but only the work you chose. **I'm away** gives the lead, the agent that runs the work, a list of tickets and an end time.

## Before you leave

1. Answer the open [decisions](decisions.md). A question that waits for you now will still wait while you are out.
2. Check that the tickets you want are in **To do**. Only ready tickets are offered: one that waits for another ticket or for an answer is not in the list.
3. Click the moon in the bar: **I'm away**.
4. Choose the end: **1 hour**, **4 hours**, **Tomorrow 09:00** or **Custom**.
5. To prevent automatic sleep until then, turn on **Keep this computer awake**. It starts off.
6. Check the tickets. They are all selected at first. Clear the ones you want to keep for later.
7. Set **Devs at once** if you want fewer at the same time. Devs are the agents that do the tickets.
8. Add a note if the lead should know something, then press **Start**.

Use **Tab** and **Shift Tab** to move through the window. Press **Space** on a ticket to select it or clear it. **Esc** closes the window.

The window also shows what the lead may do with finished work, for example ask before it pushes. **Autonomy** changes it.

![The window I'm away: the end time, the switch to keep the computer awake, the tickets that can start, the number of devs, a note and the Start button](screenshots/away.png)

### What to leave open

Leave **Herdr and this Director tab open**, with **Wake on events** on in **Settings → Automation**. Another tab can be in front. You can lock the screen and let it go dark. Plug in the computer and leave the lid open.

With the switch on, check **Awake until** in the bar or the moon window. If Director cannot start the timer, the window says why and the mandate has not started. You can turn the switch off, keep the computer awake yourself and press **Start** again.

- **Stop timer** in the bar lets the computer sleep again. Work continues while it is awake. **Stop** in the moon window ends the mandate and its timer. A separate [Workflows timer](workflows.md#overnight-runs) or another project's timer can still keep the computer awake.
- Closing the tab or quitting Herdr ends its timers. An agent can finish its turn, but Director can no longer tell the lead when a dev finishes. After a restart, reopen the project and check the moon. Timers do not restart.
- Sleep pauses local work. No timer wakes the computer, keeps it running through a shutdown, flat battery or power cut, or guarantees work with the lid shut. On Linux, a timer can also block sleep you choose yourself. Stop it first.

### Keep the computer awake by hand

For one hour, run one command in a separate terminal and leave it open. Change `3600` to the number of seconds you need. **Ctrl+C** ends it early. Director's **Stop** only ends its own timer.

On [macOS](https://github.com/apple-oss-distributions/PowerManagement/blob/main/caffeinate/caffeinate.8) use

```sh
caffeinate -i -t 3600
```

On [Linux with systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd-inhibit.html) use

```sh
systemd-inhibit --no-ask-password --what=sleep --mode=block --why="Director" sleep 3600
```

If the command fails, check your computer's automatic sleep settings before you leave.

## While you are out

- The lead starts only the tickets you selected. A ticket added after you left waits for you.
- If a selected ticket changes, it shows **On hold: it changed**, and does not start.
- Questions for you go to **Decisions** and wait. What the lead [may decide alone](decisions.md#choose-what-the-lead-decides-alone), it still decides.
- An investigation ends with its report. It does not turn into a change.
- Finished work follows your usual rules. Being away does not allow more merges or pushes than before.

The moon shows **Away** during that time. Click it to see the list, or press **Stop** to end early. Stopping prevents new starts. An agent in the middle of something can finish it.

## When you come back

From the end time on, no new dev starts and no new merge begins. A merge that already began is finished. If the clock of the computer is set back later, the mandate stays over.
If the disk fills up while Director saves the end time, new work stays on hold. Director tells you why. Free some space and open **I'm away** again.
A project without a mandate can still send work if Director can read its queue. Once the lead writes your summary, Director stops reminding it that the mandate ended. The moon shows **Summary**. Click it to read what the lead wrote for you:

- what is done and verified
- what was merged or pushed
- what failed or is not finished
- the decisions that wait for you
- what the lead flagged for you to check

[![Two devs work through the night, then the return summary lists what is done, what was merged, what failed and what waits for you](screenshots/clip-away.png)](https://leok.dev/director/media/away.mp4)

*A night of work, then the summary. [Watch the video](https://leok.dev/director/media/away.mp4), 9 seconds, no sound.*

Then choose:

- **Resume** goes back to normal: the lead can start new devs again.
- **New mandate** opens the same window for another absence.

Until you press one of them, no new dev starts. If the team seems stuck after a break, look at the moon first.

## What it does not do

These rules are instructions that the lead follows. They do not change what an agent is able to run on your computer. If your agents run without asking permission, they still do while you are out. See [Permissions](choosing-agents.md#permissions) and [Safety](safety.md).

## If something goes wrong

- **Start is off.** The window says why: the lead is not running, no ticket is ready, or none is selected.
- **A ticket changed while the window was open.** It is no longer selected. Read it again, select it if it is still right, then press **Start**.
- **The window warns about Wake on events.** Without it, the lead may not notice that a dev has finished, and the work can stop. Turn it on in **Settings → Automation**.
- **Little was done.** Look at **Decisions** and at your [plan usage](overview.md#the-inspector). A question or a usage limit is the usual reason.

Next: [Team](team.md), to choose who does the work.
