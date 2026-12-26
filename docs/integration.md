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

The level still decides the push: **Local** keeps the branch on your computer, **Ask** asks before pushing it, and **Auto push** pushes it.
The icon in the bar stays the same with these two options. Point at it to read whether they are on.

To open the request, the lead uses `gh` for GitHub or `glab` for GitLab. Install the one you need and sign in yourself. Without it, the lead gives you the link to
create the request.

The ticket stays **In review** until the branch is merged. The lead does not merge the request unless you ask it to. Tickets that depend on it wait.

> [!NOTE]
> We have not tried **Branches** and **Open PR/MR** from start to end on a real project yet, on GitHub or GitLab. Read the first branch and request yourself.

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

To follow the checks of a pushed commit, turn on [Follow GitHub CI](tickets.md#follow-github-ci). It works with GitHub only.

## If something goes wrong

- **The lead merged something you wanted to read first.** Nothing has left your computer unless you use **Auto push**. Ask the lead to undo the merge.
- **The lead does not push.** Look at the first mark in the bar, or point at it: **Local** never pushes by itself. With **Ask**, the question is in **Decisions**.
- **You are not sure which level is on.** Run `director-dev integration` in your project. It prints `merge` for **Local**, `ask` or `push`, then `+branches` and `+pr` when they are on.
- **Nothing is pushed with Auto push.** A check failed, or Git refused the push: ask the lead. With **Branches** on, look for a branch: your main branch is never pushed.

Next: [Safety](safety.md)
