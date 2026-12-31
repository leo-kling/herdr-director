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
- **[Work that comes back by itself](https://leok.dev/director/docs/workflows/).** Ready-made workflows run in your own n8n, a tool for automation. Tests
  fail at night: a dev looks for the cause. A GitHub issue arrives: the lead gives its opinion.
- **[One toolbox per project](https://leok.dev/director/docs/mise/).** With mise, which is optional, each project has its own tools and commands. Agents do not need to install them
  for the whole computer.
- **[Questions from outside](https://leok.dev/director/docs/a2a/).** Connect Discord, Slack or Telegram: the lead drafts a reply, and you choose who it answers.
- **Its work is signed.** Commits, pull requests and comments of your team [say that they were automated](https://leok.dev/director/docs/integration/#what-your-team-signs).
- **You set the limits.** Choose [what the lead decides alone](https://leok.dev/director/docs/decisions/) and [when it may push](https://leok.dev/director/docs/integration/).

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
> **By default, agents run commands without asking and without a sandbox.** Use Director on projects you trust, or
> [choose to be asked first](https://leok.dev/director/docs/getting-started/#to-be-asked-first) before your first request.
>
> **Every session uses your own plan** or API key. Several devs reach its limits sooner than one agent.

1. In Herdr, click **+** beside **Spaces** and go to your project's folder with `cd`. Then choose **New tab → Director**.
2. If you have only one of Claude Code and Codex, [change one setting](https://leok.dev/director/docs/getting-started/#3-choose-your-agents).
3. Ask for something small, in the terminal on the left:

   > Have a dev add a short overview to README.md. Check it against the code, and don't merge it until I've read it.

**Dev #1** appears in the middle. Click it to watch it work. The lead merges on your computer, and by default asks before it pushes.

## Go further

- **Guides:** <https://leok.dev/director/docs/>. To read them offline, they are also in [docs/](docs/README.md).
- **Update:** click **Update to v…** when the bar shows it. [Updating](https://leok.dev/director/docs/updating/)
- **Uninstall:** stop the agents, then run `~/.local/bin/herdr-director uninstall`. [Do these steps first](https://leok.dev/director/docs/updating/#uninstall)
- **Ask, compare or show what you made:** [the Discord server](https://discord.gg/QcUHYn6fSc).
- **Something is wrong:** [Troubleshooting](https://leok.dev/director/docs/troubleshooting/), or [open an issue](https://github.com/leo-kling/herdr-director/issues/new).
- **Contribute:** [CONTRIBUTING.md](CONTRIBUTING.md).
- **Agents:** read <https://leok.dev/director/llms.txt> to install or use Director, [AGENTS.md](AGENTS.md) to change it.

Director is free, under the [MIT license](LICENSE).
