# Integration

Integration is what the lead does with work once it is reviewed. Read this to choose when work is merged, when it is pushed, and how to use
Director on a project with pull requests.

## Choose when work is pushed

Click the two marks at the right of the bar, such as **Ask** and **Cautious**, to open **Autonomy**. **Integration** has three levels:

| Level | Its icon | When it pushes |
| --- | --- | --- |
| **Local** | Laptop | Only when you ask for it. The lead tells you what is not pushed, and never brings it up as a question. |
| **Ask** (the default) | Question in a bubble | The lead asks you first, once for a group of tickets. |
| **Auto push** | Arrow in a full circle, amber | As soon as the checks pass. |

The first mark in the bar shows the level. The setting belongs to the project, and it applies at once. It is also in **Settings → Autonomy**.

![Settings, Autonomy: Integration set to Ask, with Branches and Open PR/MR off, above the list of what the lead decides](screenshots/autonomy.png)

**To stop the lead from pushing,** choose **Local**.

**No level asks before a local merge.** To read some work before it is merged, say so in your request:

> Don't merge the export until I've read it.

## What happens before each merge

1. The lead reads all the changes of the dev.
2. It puts the finished tickets together and runs the full checks on the result.
3. It merges into the branch your project was on when the work started. That can be `main` or any other branch.

A failed check stops the merge, at every level. If two tickets are in conflict, or if a check cannot run on your computer, the lead asks you, unless you let it
[decide these alone](decisions.md).

## Work with pull requests

Some projects never push to their main branch. In **Autonomy**, turn on:

- **Branches**: the lead puts each ticket on its own branch, such as `feat/t-12-invoice-export`. It never commits to your main branch, merges into it or pushes it.
- **Open PR/MR**: when it pushes the branch, the lead also opens the pull request (GitHub) or the merge request (GitLab). It needs **Branches**.

A pull request shows a branch to the people of a project, so that they can read it before it is merged. GitLab calls it a merge request. Here, "pull request" means both.

The level still decides the push: **Local** keeps the branch on your computer, **Ask** asks before pushing it, and **Auto push** pushes it.
The icon in the bar stays the same with these two options. Point at it to read whether they are on.

To open and follow a request, the lead uses `gh` for GitHub or `glab` for GitLab. Install the one you need and sign in yourself, with `gh auth login` or `glab auth login`. If a setting needs it and it does not work, **Settings → Pull requests and issues** says so.
Without it, the lead gives you the link to create the request, and nobody follows it.

> [!NOTE]
> We tried **Branches** and **Open PR/MR** on a private GitHub repository. Director's commands opened a draft, answered a comment and a question,
> marked it ready and merged it after approval. We checked a failed test and its fix, a conflict, closing and reopening, and the ticket through to **Done**.
> We ran the commands ourselves with one account. We have yet to try the whole process with a live lead or on GitLab.

### Choose when the request opens

Once **Branches** and **Open PR/MR** are on, **When to open it** shows under them:

| Choice | What happens | Choose it when |
| --- | --- | --- |
| **As a draft, from the start** (the default) | The request opens as a draft, once the lead has read a first part of the work. The rest goes to the same branch. The lead marks it as ready at the end | You want to follow the work on GitHub or GitLab, or have the project's checks run early |
| **Once finished** | The request opens when the work is reviewed and the checks pass | People should see only finished work |

A draft tells people that the work is not ready to be merged.

### What the lead does with its own requests

| It does alone | It asks you |
| --- | --- |
| It follows the checks, and corrects what fails | Before the first push of the branch, with **Ask**. Your yes covers the opening and the later pushes to that branch, and nothing else |
| It answers the comments, and corrects on the same branch | When a comment asks for something that is not in the ticket, unless you let it decide that |
| It marks a draft as ready, once the work is finished and the checks pass | Before each merge, always. Your yes counts for one request |

The ticket stays **In review** until the request is merged. Then it is **Done**. You can merge it on the site yourself, or tell the lead: "Merge pull request 12." Tickets that depend on it wait.
If checks are still running, Director refuses the merge. When they pass, it wakes the lead to check again if you have left the alerts on.
If somebody closes the request without a merge, the lead tells you. The branch and the ticket stay.

To answer and correct yourself, turn off **Answer and correct on its own PR/MR** in **Settings → Pull requests and issues**.

### Handle the requests of other people

**This is off until you turn it on.** Go to **Settings → Pull requests and issues** and turn on **Handle PR/MR from others**. It needs **Wake on events**, and an account that can write in the repository.

> [!IMPORTANT]
> From then on, the lead writes comments **in public, from your account**, without showing them to you first. Each one says that it was automated.

1. The first time, the lead tells you how many requests are already open, and asks which ones to handle.
2. For each new one, it reads the text and all the changes. It can thank the author, or say what blocks the request.
3. It asks you what to do, in [Decisions](decisions.md#answer-a-question), with its advice:

| Your answer | What the lead does |
| --- | --- |
| **Accept as it is** | It merges the request on the site, with its author's name |
| **Accept, then correct** | It merges, then corrects the rest in a ticket of its own |
| **Ask for changes** | It writes to the author what to change |
| **Comment and wait** | It writes a comment. Nothing else happens |
| **Refuse** | It closes the request and says why |

Your answer counts for the version you saw and the branch that the question names. If the author adds something, or if the request now goes into another branch, the lead asks again.

If you opened a request yourself, the lead tells you what it found privately. It writes there only if you ask.
Your account can leave a review comment on its own request. It cannot formally request changes from itself.

> [!NOTE]
> We tried all five answers on GitHub through the code of the Decisions page. We checked a new commit after an answer, a change to a CI file,
> a skipped test and a project with no active checks. We opened the requests from the same account without Director's signature.
> We sent **Ask for changes** as a review comment. We have yet to try a formal request for changes, a second account or a fork on GitHub.

**To let the lead choose alone,** turn on **Merge or refuse PR/MR from others**. It then merges and closes without asking you, and shows its choice under **Lead chose**. Others see it at once, and a merge stays in the history.

Whoever chooses, Director refuses to merge a request with a conflict, with checks that fail, still run or did not start, with a review that somebody still owes, or against a rule of the branch.

Two kinds of requests come to you even then:

- **Your project has no checks at all.** Nothing proves that the request works, so only your answer accepts it. The question says **This project has no checks**.
- **It changes or renames a file of the project's CI or dependencies, or a file that holds keys.** Each has its own switch in [the decisions](decisions.md#choose-what-the-lead-decides-alone): **Files, CI, migrations and dependencies**, and **Secrets and credentials**.

The lead asks you before it approves such a request too, because an approval can start the merge. It never approves one on which the project's checks fail, still run or did not start. If a check starts again or fails while Director reads the request, it approves and merges nothing.

The lead is told never to run the code of somebody else before it has read all of it. For a person who never had a change merged in your project, it asks you first. This is an instruction, not a lock: see [Safety](safety.md).

### What keeps it quiet

- Director looks every 2 minutes while it is open. When something new happens, it wakes the lead, which uses your plan. When nothing changed, it does not.
- Other bots never wake the lead. Neither do its own messages.
- After three answers without a person in between, it writes nothing more there until somebody does.
- Somebody who cannot write in your repository wakes it 5 times a day at most.

### Stop it

| To stop | Do this |
| --- | --- |
| The answers to other people | Turn off **Handle PR/MR from others** and **Handle new issues** |
| The answers on its own requests | Turn off **Answer and correct on its own PR/MR** |
| One request | **Pause** its ticket |
| New requests | Turn off **Open PR/MR** |
| Automatic checks for new work | Turn off **Wake on events** in **Settings → Automation**. Your ticket actions, your chat mentions and reminders when you return from **I'm away** can still wake the lead |

What is already written stays on GitHub or GitLab: delete it there.

For issues, see [Tickets](tickets.md#github-issues).

## What your team signs

Your team works from your Git name and your GitHub or GitLab account. So that nobody takes its work for yours, Director signs what the lead and the devs write. No setting turns it off.

| What | How it is signed |
| --- | --- |
| Commits, merges and annotated tags | A last line in the message: `Automated-by: Director (https://github.com/leo-kling/herdr-director)`. The other lines, such as `Co-Authored-By`, stay. |
| Pull and merge requests, issues, comments, reviews and releases | A small last line: "🤖 Automated with Director, an AI dev team." |
| Closing a request or an issue without a word | A comment with that line |

- **Your own terminals do not change.** Director signs only in the terminals of the lead and of the devs. It writes nothing in your Git settings, your shell files or your project, and the Git hooks of your project
  still run.
- **The commits of other people keep their message** when an agent only moves them, with a rebase or a cherry-pick.
- **The tests of your project are signed too.** If one makes a commit and compares the whole message, it can fail when an agent runs it. Let that test start Git by its full path, such as `/usr/bin/git`, and without the variable `GIT_CONFIG_PARAMETERS`.

**What has no signature:** labels, assignees, titles, a push, and a merge that waits in a merge queue. There is no place to write it, or GitHub writes the message.

**Where it stops:** Director signs what goes through `git`, `gh` and `glab`. An agent that starts `gh` by its full path, or that posts with another program, is not signed by Director. The lead is told to add the line itself then,
and nothing blocks one that does not.

## What these settings do not do

They are instructions to the lead. Director does not block Git commands. If your main branch must never receive a direct push, protect it on GitHub or GitLab too.

An away session follows the same level. With **Ask**, the push waits for you in **Decisions**. See [I'm away](away.md).

Director follows the checks of the requests it opened by itself. For any other pushed commit, turn on [Follow GitHub CI](tickets.md#follow-github-ci). It works with GitHub only.

## If something goes wrong

- **The lead merged something you wanted to read first.** Nothing has left your computer unless you use **Auto push**. Ask the lead to undo the merge.
- **The lead does not push.** Look at the first mark in the bar, or point at it: **Local** never pushes by itself. With **Ask**, the question is in **Decisions**.
- **The lead asks you to move a file first.** Your project's folder has a file that is not in Git, and the work adds one with the same name. The merge would replace yours, so nothing is merged until you move it.
- **The lead says that a merge stays although its tests fail.** Something came after it, or going back would replace a file of yours that is not in Git. The lead names it. Move that file, or ask the lead what to correct.
- **The lead says that a dev's copy stays.** Something was saved or committed there after the merge, or Herdr could not tell if a dev still runs there. The work that was read is merged. The lead gives the folder: look at what is new, then ask the lead to merge it or to remove the copy.
- **The lead asks you to go back to a branch.** Your project's folder changed branch before the last tests ended. The work is merged into the first branch, and the lead has not closed it yet. Go back to that branch, and the lead runs the tests there.
- **A ticket that you took back stays open after its merge.** You moved it, or gave it to somebody else, while the last tests ran. The dev's work is merged, and the ticket stays as you left it.
- **The lead asks you to push a submodule first.** The dev made commits in a Git repository inside your project, and only its copy has them. They would be lost when the copy is removed.
- **You are not sure which level is on.** Run `director-dev integration` in your project. It prints `merge` for **Local**, `ask` or `push`, then `+branches`, `+pr` and `+draft` when they are on.
- **Nothing is pushed with Auto push.** A check failed, or Git refused the push: ask the lead. With **Branches** on, look for a branch: your main branch is never pushed.
- **The lead does not see a new comment, request or issue.** Run `director-forge list` in your project: its answer says what is wrong. If `gh` or `glab` is missing or signed out, the bar and **Settings → Pull requests and issues** say it too, with the
  command to run. Director looks again within 5 minutes. After another failure it looks less often, so wait up to 30 minutes, or ask the lead to look now. Nothing is lost.

Next: [Safety](safety.md)
