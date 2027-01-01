# Decisions: what is yours to choose

The work stops on a question only you can answer, or the lead has chosen something and you want to check it. Both are on the **Decisions** page. The lead is the agent you talk to, and it runs the work.

It asks because the default level is **Cautious**. To be asked less, [choose what the lead decides alone](#choose-what-the-lead-decides-alone).

| Group | What it holds | What you do |
| --- | --- | --- |
| **Needs you** | Questions the lead asks you | Answer |
| **Lead chose** | Choices it made alone. The work already follows them | Keep or revert, when you like |
| **Later** | Questions you put off | Nothing until the day you chose |
| **Done** | Settled questions and choices you kept | Nothing |

Closing a ticket leaves its open questions in **Needs you** until you answer them, choose **Later** or drop them.

Only **Needs you** counts in the orange number beside **Decisions**. In a narrow tab, a dot means another page needs you. Open the page menu to see which one.

Press **/** to search by ticket, question, answer or note.

## Answer a question

1. Open **Decisions** and read the question. Under it, the lead says what it recommends and why.
2. Compare the options. Each one says what it costs or changes.
3. Click one, or press **1** to **9** to choose an option and bring it into view. Press the same number again to clear it. You can add a note, or write your own answer and choose no option.
4. Press **Send answer** (⌘Enter).

[![A question on the Decisions page: its options and the recommended one. In the video, one is picked, then Send answer gives it to the lead](screenshots/decision.png)](https://leok.dev/director/media/decisions.mp4)

*One question, from its options to the answer. [Watch the video](https://leok.dev/director/media/decisions.mp4), 9 seconds, no sound.*

The lead gets your answer and the work goes on. If another agent becomes the lead meanwhile, it gets the open questions and your answers too. Most answers settle just that question. They leave merging and pushing to a separate decision.

- If the lead asks to **push**, a yes lets it push the work described in the question. Check the branch and what the push includes before you agree.
- If the lead asks to **merge** a version locally, a yes lets it merge that version. Nothing is pushed.

**A question about somebody else's pull request** also shows its state, its author, its size and its checks, with a button to read it on GitHub or GitLab. The line beside
**Send answer** says what your choice does there: a merge, a message or the end of the request. If newer commits came since the question, the page says so, and the lead asks you again before any merge. [What each answer does](integration.md#handle-the-requests-of-other-people) is in Integration.

Not ready to answer?

- **Later** brings the question back on the day you choose. Tickets that wait for the answer keep waiting.
- **⋯ → Ask the lead…** sends it a question, as a comment on the ticket.
  The decision stays open. If the ticket is in **Backlog**, the lead is not told.
- **⋯ → Drop the question…** removes it. Its tickets stop waiting, and nothing is approved.

## Check what the lead chose

You allowed the lead to decide some things without you. Each choice it makes that way is listed under **Lead chose**, with the options it had and its reason. **The work does not wait for you.**

- **OK** keeps the choice. It moves to **Done**. **OK to all** keeps every one.
- **Revert…** takes it back.

If you do nothing, the choice stands.

Some things the lead did are not a choice between options, such as canceling a ticket. Those appear on the ticket as **Flagged**, followed by what it did.

## Take a choice back

1. Open the choice, under **Lead chose** or **Done**.
2. Press **Revert…**, then **Revert choice**.

This creates a new ticket in **To do** and tells the lead. **No code changes at that moment**: the lead has the work undone like any other ticket. An action already done outside the project, such as a message sent, may not be possible to undo.

You can revert a choice of the lead even after **OK**. You cannot revert your own answer this way. If you change your mind, tell the lead.

## Choose what the lead decides alone

Click the two marks at the right of the bar, such as **Ask** and **Cautious**, or go to **Settings → Autonomy**. Under **The lead decides**, choose a level:

| Level | Its icon | What happens |
| --- | --- | --- |
| **Cautious** (default) | Hand | The lead asks you about everything in the list below |
| **Product** | Box | It settles ordinary product choices alone and asks about the rest |
| **Free** | Lightning bolt, always amber | It decides everything, sensitive actions included |

**Custom**, a checklist, takes the place of the level when you change a switch yourself. It is amber when a sensitive decision is on.
The second mark in the bar always shows the level.

![Settings, Autonomy: the level Cautious, and under it the switches of the list](screenshots/autonomy.png)

Each line of the list has its own switch. Settings shows them all. In the menu of the bar, press **Customize** to see them.

- **Everyday work:** product choices that are not sensitive, merge conflicts, checks that cannot run, turning an investigation into a change, canceled or closed work, canceled dependencies, unclear scope, changes to files, CI, migrations and dependencies, its own follow-up work, and starting work on issues.
- **Sensitive:** secrets and credentials, spending, data outside the repository, Git history, public actions, and merging or refusing the pull requests of others.

The last one of each line needs **Handle new issues** and **Handle PR/MR from others**, in [Settings](settings.md#pull-requests-and-issues).
They are off until you turn them on yourself, even in a project that was on **Free** before they existed: it then shows **Custom**. Choose **Free** again to turn them on.

Read the sensitive ones twice before you turn them on. Some of these actions cannot be undone.

At every level:

- The lead decides ordinary technical matters itself: how to split the work, names, tests, the design inside what you asked for. These do not appear on the page.
- It merges reviewed work on your computer when the checks pass, unless you turned on **Branches**. A failed check stops the merge.
- Pushing is a separate setting, **Integration**, in the same window. By default it is **Ask**: the lead asks you before it pushes. See [Integration](integration.md).

These settings are instructions that the lead follows. They are not a lock: what an agent is able to run depends on its [permissions](choosing-agents.md#permissions).

## Add a question yourself

You have a choice to make and want it kept with its ticket. Press **+** on the Decisions page. Fill in the question, its ticket, the options and why you recommend one. **Its tickets wait for the answer** is on by default: turn it off if the work can go on meanwhile.

## If something goes wrong

- **"This question changed while you were answering. Read it again."** The lead updated it. Read it, then press **Keep my answer** or choose again.
- **The tickets cannot be read.** You can still read the last questions. Your draft stays on the page. Wait for the error to clear before sending.
- **You closed the page before sending.** Your answer is kept. The question shows **Draft** in the list.
- **You closed the tab while it was sending.** If the answer was saved, it counts and no draft stays.
- **You answered but nothing moves.** Check on [Overview](overview.md) that the lead is running.

Next: [Away](away.md), to let the work go on while you are out.
