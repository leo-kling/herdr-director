# Director, for agents

Director is a mod for [Herdr](https://herdr.dev), an app for running coding agents. The user talks to one agent, the lead, which splits the
work into tickets, gives each one to another agent (a dev, in its own Git worktree), then reviews and merges what comes back.

## You are asked to install or explain Director

You do not change this repository. Use these sources, not your memory:

- The guides: <https://leok.dev/director/docs/>. For agents: <https://leok.dev/director/llms.txt>. Without network, the same guides are in [docs/](docs/README.md).
- The screens, for Herdr's gallery: [RECIPE.md](RECIPE.md). Commands and file formats: [CONTRACT.md](CONTRACT.md).

You were given the line of Herdr's gallery (`add this mod: herdr.dev/mods/leo-kling/herdr-director`)? Do the same as below. Do not only copy `mods/director/`: updates,
uninstall, the **New tab** entry and the commands would be missing.

**Tell the user this before you install:** by default, the agents that Director starts run commands without asking and without a sandbox.
[To be asked first](docs/getting-started.md#to-be-asked-first) says how to change it. Wait for their yes.

1. macOS with an Apple chip, or Linux. Run this. It looks at what is there, installs Herdr if it is missing, then Director. Without `--yes` it asks its question in a terminal,
   which you may not have:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh -s -- --yes
   ```

2. If it stops, its last line says why. A missing tool on Linux needs `sudo`: give the user the command it prints. The other messages are in
   [the table](docs/getting-started.md#if-you-see-something-else). The same line goes on from where it was.
3. It worked if it says `Director … is installed`, or `updated` or `up to date` if it was there. `~/.local/bin/herdr-director doctor` says what is there and what is missing.
   Do not run `./install.sh --backup` without asking: it moves the user's files.
4. Tell the user to keep the folder `~/.local/share/herdr-director`, open a space on their project in Herdr, choose **New tab → Director**, and read
   [step 3](docs/getting-started.md#3-choose-your-agents) if they have only one of Claude Code and Codex.

To update or uninstall: [docs/updating.md](docs/updating.md).

## You change Director

If you are a Director lead or dev, follow your playbook or your brief first. This page adds the rules of this repository.

| Where | What |
| --- | --- |
| `mods/director/` | The mod: screens (`*.js`), commands (`bin/`, Python 3.9 and the standard library only), the lead's playbook (`lead/LEAD.md` and its chapters) |
| `docs/` | The guides. [docs/docs.json](docs/docs.json) says which page and which picture describe which file |
| `CONTRACT.md` | Commands and file formats. Screens and design: [docs/DESIGN.md](docs/DESIGN.md) |
| `skill/`, `hooks/`, `migration/` | Skills for Claude Code, Git hooks, the upgrade from the earlier name |
| `tests/` | `test_*.py` and `*.test.mjs` |

[CONTRIBUTING.md](CONTRIBUTING.md) has the details. In short:

- **Before you say it is done:** `mise run ready`. Without mise, run the commands listed under [Test](CONTRIBUTING.md#test).
- **Code and guide move together, in the same commit.** `scripts/check-docs` says which page, picture or contract entry is missing. The pull request
  is refused without it. If nothing changes for the people who read the guides, end the message with `Docs: <reason>`.
  Do not go around it with `--no-verify`.
- **Without `./install.sh --link`, no Git hook checks your commits.** Run `scripts/check-docs --staged` before each one and `scripts/check-push` after.
- **Do not run `mise run link` or `./install.sh`** (`--check` is fine) unless the user asks: they replace the Director the user
  works with. Look at your change in `scripts/ui-sandbox`.
- **For a typo,** follow [the short path](CONTRIBUTING.md#a-typo-or-one-wrong-word).
- **Never push, open a pull request or publish unless the user asked for it.** A push to `main` is a release: a workflow tests it, raises `VERSION`,
  writes `CHANGELOG.md` from the commit subjects and adds the tag. So write each subject for a user, in plain English.
- **This repository is public.** No real name, email, company, account or home path in code, tests, pictures or messages. Use `acme-shop` and `you@example.com`.
- **Never touch the user's own Herdr window, settings or projects** to try something. `scripts/ui-sandbox` opens a separate window with stand-in agents.
  One at a time, and stop it when you finish.
- **Installed files are not the source.** Change this repository, not `~/.config/herdr-app/mods/director/`.
- **Text people read:** short plain sentences, true and checked. No marketing words. Words to use: [docs/BRAND.md](docs/BRAND.md).
- **RECIPE.md stays under 60,000 bytes,** and `RECIPE.md`, `preview.png` and `mods/director/` stay where they are: Herdr's gallery reads them.
