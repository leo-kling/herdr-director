# Away: let the work go on without you

You leave for lunch and want the work to go on, but only the work you chose. **I'm away** gives the lead, the agent that runs the work, a list of tickets and an end time.

## Before you leave

1. Answer the open [decisions](decisions.md). A question that waits for you now will still wait while you are out.
2. Check that the tickets you want are in **To do**. Only ready tickets are offered: one that waits for another ticket or for an answer is not in the list.
3. Click the moon in the bar: **I'm away**.
4. Choose the end: **1 hour**, **4 hours**, **Tomorrow 09:00** or **Custom**.
5. Check the tickets. They are all selected at first. Clear the ones you want to keep for later.
6. Set **Devs at once** if you want fewer at the same time. Devs are the agents that do the tickets.
7. Add a note if the lead should know something, then press **Start**.

The window also shows what the lead may do with finished work, for example ask before it pushes. **Autonomy** changes it.

![The window I'm away: the end time, the tickets that can start, the number of devs, a note and the Start button](screenshots/away.png)

### What to leave open

- **Herdr and the Director tab: open.** Another tab can be in front. If you close Herdr, an agent at work can finish what it is doing, but Director no longer tells the lead that a dev is done, so new work waits for you to come back.
- **The computer: awake.** If it sleeps, everything stops.

## While you are out

- The lead starts only the tickets you selected. A ticket added after you left waits for you.
- If a selected ticket changes, it shows **On hold: it changed**, and does not start.
- Questions for you go to **Decisions** and wait. What the lead [may decide alone](decisions.md#choose-what-the-lead-decides-alone), it still decides.
- An investigation ends with its report. It does not turn into a change.
- Finished work follows your usual rules. Being away does not allow more merges or pushes than before.

The moon shows **Away** during that time. Click it to see the list, or press **Stop** to end early. Stopping prevents new starts. An agent in the middle of something can finish it.

## When you come back

From the end time on, no new dev starts and no new merge begins. A merge that already began is finished. If the clock of the computer is set back later, the mandate stays over. Once the lead writes your summary, Director stops reminding it that the mandate ended. The moon shows **Summary**. Click it to read what the lead wrote for you:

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
