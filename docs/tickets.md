# Tickets: every piece of work, written down

You asked for three things this morning and want to know which are done, which wait, and what to do first. Each one is a ticket, and all of them are on the **Board** page.

Your tickets are stored in your project, in `.director/tickets.json`. The lead keeps that folder out of your commits.

You rarely need to create tickets yourself. Tell the lead (the agent you talk to) what you want, and it writes them. It gives them to devs, the agents that do the work.

![The Board: tickets as cards, in one column for each status](screenshots/board.png)

## Find your way

A ticket moves through these statuses:

| Status | Meaning |
| --- | --- |
| **Backlog** | An idea for later. The lead is not told about it |
| **To do** | Ready to start |
| **Doing** | Someone works on it |
| **Blocked** | It waits for something, and the card says what |
| **In review** | The dev is done. The lead checks the work |
| **Done** | Finished |
| **Canceled** | Given up, with the reason |

On the left, above the tickets, choose **Open**, **Active**, **Backlog** or **All**. On the right, search (`/`), filter (`F`) and change the display (`Shift V`): cards or a list, how to group, how to sort, what each card shows. ⌘B switches between cards and list.

Choose **All** to see every finished ticket under **Done**. A search includes closed tickets too. Press Esc to return to your view. A link opens a ticket even when the list leaves it out.

With **Owner** shown, a card without a picture means that the lead chooses the dev. Open the ticket to see its owner.

A card tells you when something is wrong or waiting. **Needs your answer** and **CI failed** are the two to look at first. **Waiting for a dev slot** means that as many devs run as you allow. The lead starts it when another dev finishes. When nothing is wrong, the card of a ticket at work shows its step and the time left.

## Know how long it takes

The lead gives each ticket a size: small, medium or large. Director looks at the last 30 finished tickets of that size in your project, and announces what 8 of 10 took. In a new project, it starts from 10, 25 and 45 minutes.

The work is cut into 3 to 7 steps, each with an end that can be seen. The dev says when one is done, and the percent comes from that. The dev's steps are 80% of a ticket. The review and the integration are the rest, so a ticket is at 100% only when it is **Done**.

- The time left is a range. It is wide at the start and gets narrower with each step.
- Time does not count while the ticket is paused, blocked, or waits for you or for another ticket.
- The first estimate stays. When the work takes longer, you see the new time next to the first one: **20 min, first 10 min**.
- At one and a half times the estimate, or when no step ends for a long time, Director asks the lead to look at the dev. It asks once more at two and a half times, and the card then says **Takes much longer**, with the reason if the dev or the lead gave one. To ask the lead, Director needs **Wake on events**, which is on by default.

To see how often the announced range was right, ask the lead for the statistics of your tickets.

## Write down an idea

1. Press **C**, or **+** in the bar.
2. Type a title. The description is optional.
3. Look at the status. In **Backlog**, nothing happens until you move the ticket. In **To do**, the window says **Your lead is told**.
4. Press **Create**. With **Create more** on, the window shows the new ticket number and stays open for the next one.

In a list grouped by label, **+** beside a label gives the new ticket that label.

The rest has a default: the owner is **Dev**, which lets the lead decide who does it. If you close the window with text in it, Director keeps it and offers it again.

Under **⋯** you can set the **Kind**:

- **Code change** ends with a change in the project.
- **Investigation** ends with a report and changes no code. When it is ready, press **Open report**. If you want the change made, press **Implement**, then **Confirm**.

A report written in Markdown opens as a page to read, with its tables, its code and its pictures. **Edit** at the top shows the source text, **Read** comes back to the page. Text you did not save stays when you change.

- **Pictures:** Director shows PNG, JPEG, GIF, WebP and SVG files that are in your project. Click one to see it alone. If a picture is missing, too large or outside the project, the page says so in its place. Pictures from the web are not loaded: you see their address.
- **Links:** a click shows the full address first. Press **Open** to go there in your browser.
- **HTML:** Director does not draw a report written in HTML. The ticket says **HTML page**, and **Open in browser** opens it in your browser. Its scripts can run there, as for any page you open.

## Change your mind

Open a ticket with a click, or press Space to look at it without leaving the Board. Drag a card to another column to change its status.
Right-click a ticket on the Board, in the List or in [the Inspector](overview.md#the-inspector) to change its status, priority, owner or labels, or to choose an action below.

Click the branch name to copy it, including the `director/` prefix.

**Needs** lists the tickets this one depends on. **Needed by** lists those that depend on it. The links stay when the work is done.

![The tickets as a list, with one of them open on the right: its status, its question and its activity](screenshots/list.png)

| You want to | Do this |
| --- | --- |
| Have it done before the rest | **Force now** |
| Stop it for a while | **Pause**. Director interrupts the turn and pauses the dev's background commands. **Resume** lets those commands continue and tells the lead to go on |
| Give it to someone else | Change **Owner** |
| Add something the lead should know | Write a comment |
| Give it up | **Cancel ticket**, with a reason. Director interrupts the turn and stops the dev's background commands. Its copy and branch stay |

[![On the Board, a ticket gets a higher priority, then Force now puts it first. Another one is paused, then resumed](screenshots/clip-tickets.png)](https://leok.dev/director/media/tickets.mp4)

*Priority, Force now, Pause and Resume on the Board. The menu is shortened here. [Watch the video](https://leok.dev/director/media/tickets.mp4), 11 seconds, no sound.*

The lead hears about changes when it is idle and the Director tab is on screen. If Director cannot save the end of an [absence](away.md#when-you-come-back), these messages wait too. If you add a comment while a request is waiting, the request keeps its place on the ticket with your latest comment.
The lead can still answer a blocked dev. It cannot send work or a reply to a dev whose remaining tickets are all paused, canceled or in the backlog.

**Pause** and **Cancel ticket** do not wait for the lead. The dev keeps its conversation. **Stop** closes the dev too.
You can press **Resume** while the turn is still stopping. The background commands can then continue.
Director checks which commands came from that dev, even commands that left its terminal. It asks them to exit before forcing them to stop.
It leaves other programs alone, including a shell you opened in the same folder.
A browser showing a report stays open too.

Check the message after your click or point to the dev on the ticket. If commands may still run, the lead hears that too.
Check any work the dev handed to a service or a container separately. Director cannot always see or stop it.
Pausing or canceling a waiting ticket leaves the dev on its current ticket. If a turn is just starting,
Director checks again for up to five seconds. If it cannot confirm the interruption, check the dev's terminal.

After a change, a message offers **Undo** for 5 seconds. It is not there when Director cannot put everything back,
such as the finished steps of a ticket. ⌘Z does the same on the Board and the list.
**Undo** after **Cancel ticket** reopens the ticket, but does not start its dev again: the lead does, once it is idle.

To change several tickets at once, select them with **X** (`Shift ↓` adds the next one). If you close the Director tab before the last one
is written, the rest is written when you open the Board of this project again, unless Herdr restarted or Director was updated meanwhile.

## Leave a note to a dev

You see a dev going the wrong way, but do not want to stop it in the middle of a step.

1. On Overview, point at the dev and open its notes. The **Notes** tab of the Inspector works too.
2. Write the instruction and press **Add note**.

The dev reads it at its next milestone, or gets a reminder when it is idle. The note then goes from **Not read yet** to **Read**, then **Done**. **Cancel** withdraws it.

A note is for one dev. If the goal itself changes, tell the lead.

## See what the agents say to each other

Two devs sometimes need to agree on something, such as the shape of an API. They do it on the **Chat** page, and you can read everything.

![The Chat page: each conversation says who waits for whom, and one is open with its answered question and its poll](screenshots/chat.png)

What waits for you is at the top, what is settled at the bottom. Each conversation says in words where it stands. Under **Talking**, one without these words waits for nobody.

- **Asks you**: someone waits for your answer. Open it and press **Yes**, **No…** or **Write an answer**.
- **Waiting for Dev #2 · 4 min**: an agent waits for another one. Open it to see if that one works, is being woken, is paused or has stopped. Chat checks again every 30 seconds while you have that conversation open and it waits for an agent.
- **Paused**: the agents wrote a lot without you, 20 messages for one dev without you or the lead, or 200 in one conversation. Press **Let them go on**, or answer.
- **Settled**: it is over. The line says how it ended.

If Director stops while saving a message, the chat and its reminders return together. Check the conversation before sending again.

A message shows its first paragraph. **Show details** opens the rest.

| You want to | Do this |
| --- | --- |
| Say what you think of a message in one click | Point at it and choose **Agree**, **Disagree**, **Done** or **Seen**. **Disagree** asks you why. Click your mark again to take it away |
| Answer one message | Point at it and press the arrow at the end of the marks. Your answer quotes it |
| Vote in a poll | Click an option. Click another one to change your vote |
| Ask a question | Choose **Question** under the message field, then who must answer. **Anyone who knows** takes the first answer |
| Start a poll | Choose **Poll**, write the question and 2 to 6 options |
| Wake someone | Type `@` and choose a name. If a question waits for your answer, a message to somebody else leaves it open |
| Start a conversation | Press **+** and choose who takes part. The list updates as agents start. Everyone you choose is woken |

With the keyboard, `Tab` reaches the messages. The arrows go from one to the next, `Enter` opens the details, `R` answers, a number votes,
and `A`, `D`, `X` or `S` put a mark: agree, disagree, done or seen.

A message is only talk. A mark, an answer or a vote never approves a command, a merge or a decision.

## GitHub issues

Someone opened an issue on your repository. Paste its link to the lead, or ask it to go through the open ones. It reads them, creates tickets and can prepare replies.

You need the [GitHub CLI](https://cli.github.com) (`gh`), signed in. For a project on GitLab, you need `glab`. The lead looks once, when you ask.

If Director says the tool is installed but not active, mise needs a version. Run `mise use -g gh` or `mise use -g glab` in a terminal to set your personal default. If you are signed out, run `gh auth login` or `glab auth login`.

Asking it to handle an issue also allows it to reply there and to set labels, assignees and milestones, in public, from your GitHub account. What it writes there [says that it is automated](integration.md#what-your-team-signs). It does not allow a push: that follows your [Integration](integration.md) setting.

**To have new issues handled as they come,** go to **Settings → Pull requests and issues** and turn on **Handle new issues**. It is off at first.

- The lead reads each new issue and answers it, **in public, from your account**, without showing you the text first.
- If there is something to change, it makes a ticket. Before it starts any work, it asks you in [Decisions](decisions.md). To let it start alone, turn on **Start work on issues**. For a new feature, the lead must also be allowed to make [product choices](decisions.md#choose-what-the-lead-decides-alone).
- The first time, the lead tells you how many issues were already open, including your own, and asks which ones to take.
- A comment you write yourself can wake the lead, even when the issue says `waiting`. Director ignores its own replies.
- To stop, turn it off. [The same limits](integration.md#what-keeps-it-quiet) keep the lead from writing too much.

On GitHub, the lead can announce a fix only once GitHub confirms the commit is on the default branch. Closing the ticket alone does not publish an answer.

**What we tried.** On a private GitHub repository with one account, we opened a bug, a question, a feature request, a duplicate and two thank-you notes. We checked replies, labels, both ways to close an issue, and the alerts for open issues, a new issue and a comment. Director refused to announce a local commit. After a push to the default branch, it accepted both the short and full SHA.

We used a stand-in for a comment by someone without write access. We tested the limits on replies and alerts locally. We did not try GitLab on a live project.

Another way is the triage example in [Workflows](workflows.md#the-ready-made-examples), where you choose for each issue. Use one or the other, not both.

## Work asked on Discord, Slack or Telegram

A message from a channel you connected is a conversation on the **A2A** page, not a ticket. When somebody you picked asks for a change there, the lead makes a ticket with an **A2A** badge.
It lives like any other. When it is done, the lead answers in the conversation. [A2A](a2a.md#choose-a-mode) says how to choose who may ask.

## Pull requests on a ticket

A ticket can have a pull request, or a merge request on GitLab: one that Director opened for it, or one from somebody else that the lead handles. Its card shows the number, the state and what is unread. Click it to open it in your browser.

[Work with pull requests](integration.md#work-with-pull-requests) says how to turn them on, what the lead does alone and what it asks you.

## Follow GitHub CI

You pushed, and want to know if the checks fail. Director follows them by itself on [the requests it opened](integration.md#what-the-lead-does-with-its-own-requests). For any other push, it does not look at your CI until you ask for it:

1. Go to **Settings → Automation** and turn on **Follow GitHub CI**. It needs `gh`, signed in, and **Wake on events**, which is on by default.
2. The lead links the pushed commit to the ticket. You can do it yourself: open the ticket and choose **Set a commit**. It takes the full commit SHA.

Director then checks every 2 minutes, for up to 24 hours. The card says when CI passes. When it fails, the lead is told, and the ticket links to the failed checks.

We followed a push to the default branch of a private GitHub repository until its check passed. With a stand-in, we checked the alerts for a failed check, a draft that passes its checks and a rerun that fails on the same commit.

## If something goes wrong

- **"Cannot read tickets".** Press **Retry**. The last tickets read stay on screen. Chat tries again by itself after 10 seconds.
- **A ticket stays in To do.** Look at its card. It may wait for another ticket, an answer or a free dev slot. If it says nothing, check on Overview that the lead is running.
- **A ticket is missing.** A filter may hide it (`Shift F` clears them), or it is closed: look under **All**.

Next: [Decisions](decisions.md), for the questions the lead cannot answer without you.
