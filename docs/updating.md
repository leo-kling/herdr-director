# Updating

How to get a new version, go back to the one before, or remove Director.

> [!IMPORTANT]
> Is your version older than 0.1.52? The project had another name then. Follow [the upgrade guide](UPGRADING.md) **before you pull**.

## Update from the bar

Director looks for a new version when it starts, then about once an hour.

1. When **Update to v…** appears in the bar, click it. You see what changed.
2. Click **Update**.
3. When the bar says **Updated to v…**, click it, then **Restart lead**. Director waits up to 30 minutes for the lead to be idle, then restarts it and keeps its conversation when it can. Keep the tab visible. To cancel, open **Restart queued** and choose **Cancel**.

Your agents keep running during the update. If you typed a text and did not save it, Director lists it and asks before it is lost.

To look for a version yourself, click the project's name in the bar and choose **Check for updates**. **Changelog**, in the same menu, says what each version changed.

## If the update does not go through

The bar says why. The clone below is the `herdr-director` folder you installed from.

| Message | What to do |
| --- | --- |
| `Uncommitted changes to tracked files` | You changed files in the clone. Set them aside with `git stash`, then update. To keep them in Director, see [below](#if-you-change-the-clone-yourself). |
| `The untracked file … is in the way` | Move that file out of the clone, then update. |
| `Cannot fast-forward from upstream` | The clone has commits of its own, and there is a new version. See [below](#if-you-change-the-clone-yourself). |
| `Nothing to update: origin has nothing new` | The clone has commits of its own, and you have the last version. To install them, run `./install.sh` in the clone. |
| `This clone is on …, which does not contain v…` | Run `git switch main` in the clone, then update. |
| `Update deferred` | A message is being sent, or an agent is busy. Wait a moment and click **Update** again. |
| `Could not fetch updates` | Check your connection, and that `git fetch` works in the clone. |

### If you change the clone yourself

**Update** refuses a clone that has commits of its own, also after a rebase. Commit your changes, then run this in the clone for each new version:

```bash
git pull --rebase && ./install.sh
```

Add the options you installed with, such as `--link` or `--no-bin`.

## If a package manager installed Director

Then Director cannot update itself. When a version is out, the bar says **Director v… is out**. Click it, then **Copy the command**, and paste the command in a terminal.
Then choose **Restart lead** in the project menu.

The command has two parts. The first one updates the package, and `herdr-director setup` then puts the new version in Herdr:

| Installed with | Command |
| --- | --- |
| mise | `mise upgrade --minimum-release-age 0s github:leo-kling/herdr-director && herdr-director setup` |
| Homebrew | `brew update && brew upgrade leo-kling/tap/herdr-director && herdr-director setup` |
| apt | `curl -fsSL https://github.com/leo-kling/herdr-director/releases/latest/download/herdr-director.deb -o /tmp/herdr-director.deb && sudo apt install /tmp/herdr-director.deb && herdr-director setup` |
| dnf | `sudo dnf install https://github.com/leo-kling/herdr-director/releases/latest/download/herdr-director.noarch.rpm && herdr-director setup` |

- **After `mise upgrade` or `brew upgrade` for all your tools,** run `herdr-director setup` too. Until then, Herdr keeps the version it had.
- **If your terminal does not know `herdr-director`** after an install with mise, [activate mise](https://mise.jdx.dev/getting-started.html#activate-mise), then open a new terminal.
- **mise** leaves out a version that is less than a day old. `--minimum-release-age 0s` takes it now, for Director only.
- **Homebrew** gets a new version about a day after its release at most. If it says that Director is already up to date, try again the next day.
- **apt and dnf** install a file of the release, not a repository. `apt upgrade` and `dnf upgrade` never find a new version: the lines above do.

### Check a file before you install it

After version 0.1.92, GitHub signs the archive, the .deb and the rpm of each release. If you downloaded one yourself, the [GitHub CLI](https://cli.github.com) says whether it is
the one that Director's repository made:

```bash
gh attestation verify herdr-director.deb --repo leo-kling/herdr-director
```

It fails if the file was changed. [SECURITY.md](../SECURITY.md#check-a-file-you-downloaded) says more.

## If your agent added Director from Herdr's gallery

It should have used the installer, and then everything on this page works. If it only copied the files, Director has no updates and no uninstall.
Run `python3 ~/.config/herdr-app/mods/director/bin/herdr-director doctor`: it then says `Only Director's files are in Herdr` and gives the line to paste.
Your settings and tickets stay.

## Update by hand

Run `~/.local/bin/herdr-director update`. It does the same as the button.

If you installed with one line, you can paste [that line](getting-started.md#1-install) again. It only ever installs a release that is on GitHub: a tag you made in the clone does not count. If your clone is already ahead of
the last one, it leaves it as it is and says so.

Or, in the clone:

```bash
git pull --ff-only && ./install.sh
```

Add the options you installed with, such as `--link` or `--no-bin`. Without them, the installer goes back to a normal copy with the commands, and says so.

To install again after each `git pull`, run `./install.sh --hooks` once. If the installer itself has changed, nothing runs: you are told what to read first.
`./install.sh --no-hooks` turns this off.

## "Lead outdated"

After an update, the bar can say **Lead outdated** or **Lead hasn't read the playbook**. The playbook is the lead's instructions, and it is still working from the old one.
It has a main part, read at the start of each session, and chapters for special cases, read when they are needed. The reminder names what changed, so the lead reads only that again.

Director reminds the lead by itself once it is idle. You can also click the message and choose **Tell it to re-read** or **Restart lead**.

## Go back to the previous version

In the clone:

```bash
./install.sh --rollback
```

This puts back the version that was installed before the last update. Your settings, tickets and projects do not change. It stops if the installed files were edited since.
It works for a normal install, not with `--link`, and goes back one version only.

Then click the project's name in the bar and choose **Restart lead**. The bar offers the newer version again: leave it until a later one corrects your problem.

## What is installed

| Where | What |
| --- | --- |
| `~/.config/herdr-app/mods/director/` | Director itself |
| `~/.config/herdr-app/data/director/` | Your settings, conversations, backups and the list of installed files |
| `~/.config/herdr-app/programs.json` and `keys.json` | The **New tab** entry and the editor's shortcuts |
| `~/.local/bin/herdr-director` and `director-…` | The commands, for your own terminal. `--no-bin` leaves them out |
| `~/.local/share/herdr-director/` | The clone, if you installed with one line. Otherwise it is where you put it |
| `~/.claude/skills/director/` and `director-issues/` | Two skills for Claude Code. They are linked into your other Claude accounts too |

If you edited one of these files, the installer copies it to `data/director/backup/` before it replaces it.
If an install is interrupted, run it again: it first puts back what it had moved.

## Uninstall

Do this in order: after step 3, the commands of step 2 are gone.

1. In each open project, click its name in the bar and choose **Exit Director**. This stops its lead and devs, not its workflows.
2. If you used workflows or connections, remove them. Start from the folder of one of your projects: from your home folder, the first command refuses.

   ```bash
   cd ~/code/acme-shop                     # one of your projects
   ~/.local/bin/director-workflow remove   # the n8n that Director started
   ~/.local/bin/director-connect list      # your connections, with their ID
   ~/.local/bin/director-connect rm ID     # one connection and its secret
   ```

   `remove` keeps the data of your workflows in Docker. Add `--data-too` to delete it for good. If you use an n8n of your own, turn the workflows off there.
   If you installed with `--no-bin`, these commands are in `~/.config/herdr-app/mods/director/bin/`.
3. Run:

   ```bash
   ~/.local/bin/herdr-director uninstall
   ```

   With `--no-bin`, run `./install.sh --uninstall` in the clone.

   If mise, Homebrew, apt or dnf installed Director, first run `herdr-director uninstall`, **then** remove the package. The other way round, the command is gone and Director stays in Herdr.

   | Installed with | After `herdr-director uninstall` |
   | --- | --- |
   | mise | `mise unuse -g github:leo-kling/herdr-director`, then `mise uninstall --all github:leo-kling/herdr-director` |
   | Homebrew | `brew uninstall herdr-director`, then `brew untap leo-kling/tap` |
   | apt | `sudo apt remove herdr-director` |
   | dnf | `sudo dnf remove herdr-director` |

It removes the files it installed, the **New tab** entry, the shortcuts and what opens Director with each project. **These stay:**

- Your settings and backups, in `~/.config/herdr-app/data/director/`. Agents you added are there too, in `acp/bin/` and
  `acp/npm/`, with the Node.js and mise that Director installed for them, in `runtimes/`. They can be large.
- n8n and the secrets of your connections, if you skipped step 2. n8n keeps running, with its workflows.
- The clone, and Herdr. You can delete the clone.
- Installed files that you edited, also while the uninstall runs. If a new file has taken the place of one, the uninstall says where the edited one is.
- What it removed, for a day, in case an editor still had a file open. It is in `~/.config/herdr-app/data/director/removed/`, or in a `.director-…` folder that the
  uninstall names if the file was on another disk. After that day, the next install or uninstall deletes it, except what was edited. You can delete it yourself.
- A small cache, in `~/.cache/director/`.
- In each project: the `.director/` folder, with its tickets and the devs' copies, and the `director/…` branches.

Before you delete a `.director/` folder, look for work that was never merged: `git worktree list` shows each dev's copy.

Next: [Troubleshooting](troubleshooting.md)
