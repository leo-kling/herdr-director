![Director: an open coral D with a forward arrow on graphite](assets/brand/Director-banner.png)

# You direct. Your AI team delivers.

**Director** adds a team to [Herdr](https://herdr.dev), an app where you run coding agents such as Claude Code and Codex. You talk to one agent, the
**lead**. It splits your request into tickets, gives each one to another agent, a **dev**, then reviews and merges what comes back.

**[Read the guides](https://leok.dev/director/docs/)** · [Watch the video](https://youtu.be/hQsPNk3Fm7k) · [Join the Discord](https://discord.gg/QcUHYn6fSc) · [Install](#install)

![The Director tab on a demo project: the lead's terminal on the left, four devs grouped by state in the middle, and the changed files on the right](docs/screenshots/overview.png)

## Why use it

- **One conversation, several devs at work.** The lead answers their technical questions and brings you the choices that are yours.
- **Your files stay apart.** Each dev works in its own copy of the project, on its own Git branch.
- **A review before each merge.** The lead reads the changes and runs the checks again itself.
- **You set the limits.** Choose [what the lead decides alone](https://leok.dev/director/docs/decisions/#choose-what-the-lead-decides-alone) and [when it pushes](https://leok.dev/director/docs/integration/).

## What it can do

| You want to | Director has |
| --- | --- |
| Answer questions on Discord, Slack or Telegram | **[A2A](https://leok.dev/director/docs/a2a/)**: the lead writes a reply and, at first, you send it |
| Have work start by itself | **[Workflows](https://leok.dev/director/docs/workflows/)**, in your own n8n: tests fail at night, and a dev looks for the cause |
| Let agents read a database or Linear | **[Connections](https://leok.dev/director/docs/connections/)**: the password stays out of the chat |
| Let work go on while you are out | **[I'm away](https://leok.dev/director/docs/away/)**: the tickets you pick, until the time you set |
| Work with pull requests | **[On GitHub or GitLab](https://leok.dev/director/docs/integration/#work-with-pull-requests)**. This is new: read its first answers yourself |
| Choose who does the work | **[A team](https://leok.dev/director/docs/team/)** with names and roles, [other agents](https://leok.dev/director/docs/choosing-agents/), or [a model on your computer](https://leok.dev/director/docs/local-models/) for small tasks |
| Keep the tools of each project apart | **[mise](https://leok.dev/director/docs/mise/)**, which is optional |

Commits, pull requests and comments of your team [say that they were automated](https://leok.dev/director/docs/integration/#what-your-team-signs).

## Install

You need a Mac with an Apple chip, or Linux. Paste this line in a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh
```

It says what it will install and from where, then asks before it changes anything. If you do not have Herdr, it installs it with Herdr's own installer. If you do, it only adds Director.
You can add a coding agent later, from Director.

**Already in Herdr? Tell your agent:**

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: herdr.dev/mods/leo-kling/herdr-director
```

It asks you first, then runs the line above for you. Say no if you do not want agents that [run commands without asking](#your-first-request).

[Step by step](https://leok.dev/director/docs/getting-started/), or [with Git](docs/getting-started.md#i-already-have-herdr).

You can also install it [with mise, Homebrew, apt or dnf](docs/getting-started.md#with-mise-homebrew-apt-or-dnf).

If you installed Director under its earlier name, read [the upgrade guide](docs/UPGRADING.md) **before you pull**.

## Your first request

> [!IMPORTANT]
> **By default, agents run commands without asking and without a sandbox.** Open Director only on projects you trust.
> The lead starts when you open the tab. It can send project memory and other agents' instructions to its provider before you type.
> [Choose what to share before opening the tab](docs/getting-started.md#before-you-open-the-tab), then [set command permissions](docs/getting-started.md#to-be-asked-first).
>
> **Every session uses your own plan** or API key. Several devs reach its limits sooner than one agent.

1. Open Claude Code or Codex on its own and sign in. If Director finds only one of the two, it uses that agent for both the lead and the devs in a new project.
2. In Herdr, click **+** beside **Spaces** and use `cd` to open a local Git project. A dev needs a first commit to make its copy. Then choose **New tab → Director**.
3. Ask for something small, in the terminal on the left:

   > Have a dev add a short overview to README.md. Check it against the code, and don't merge it until I've read it.

**Dev #1** appears in the middle. Click it to watch it work. After you read the changes, tell the lead **Merge it**. It merges on your computer and by default asks before it pushes.

## Go further

- **Guides:** <https://leok.dev/director/docs/>, or offline in [docs/](docs/README.md).
- **Update:** click **Update to v…** when the bar shows it. [Updating](https://leok.dev/director/docs/updating/)
- **Uninstall:** stop the agents, then run `~/.local/bin/herdr-director uninstall`. [Do these steps first](https://leok.dev/director/docs/updating/#uninstall)
- **Ask, compare or show what you made:** [the Discord server](https://discord.gg/QcUHYn6fSc).
- **Something is wrong:** [Troubleshooting](https://leok.dev/director/docs/troubleshooting/), or [open an issue](https://github.com/leo-kling/herdr-director/issues/new).
- **You found a security problem:** [write in private](SECURITY.md).
- **Contribute:** [CONTRIBUTING.md](CONTRIBUTING.md).
- **Agents:** read <https://leok.dev/director/llms.txt> to install or use Director, [AGENTS.md](AGENTS.md) to change it.

Director is free, under the [MIT license](LICENSE).
