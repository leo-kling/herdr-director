# Updating

How to get a new version, go back to the one before, or remove Director.

> [!IMPORTANT]
> Is your version older than 0.1.52? The project had another name then. Follow [the upgrade guide](UPGRADING.md) **before you pull**.

## Update from the bar

Director looks for a new version when it starts, then about once an hour.

1. When **Update to v…** appears in the bar, click it. You see what changed.
2. Click **Update**.
3. When the bar says **Updated to v…**, click it, then **Restart lead**. Director waits up to 30 minutes for the lead to be idle, then restarts it and keeps its conversation when it can. Keep the tab visible. To cancel, open **Restart queued** and choose **Cancel**.

Director installs the release you saw. If the release changes before you click **Update**, Director stops. Choose **Check for updates** again to see the new offer.

Your agents keep running during the update. If you typed a text and did not save it, Director lists it and asks before it is lost.

To look for a version yourself, click the project's name in the bar and choose **Check for updates**. **Changelog**, in the same menu, says what each version changed.

## If the update does not go through

The bar says why. Run `~/.local/bin/herdr-director doctor` to see whether an update was refused or interrupted.
Look for **failed** and the last completed version. Fix the problem the update reported, then try again.
If you installed with `--link`, Director checks the new release in a temporary folder first. If Herdr refuses it there, your clone stays on its previous commit.

The clone below is the `herdr-director` folder you installed from.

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

Run `~/.local/bin/herdr-director update`. It installs the release Director offered. Without an offer it takes the latest release on your branch.

To follow every commit on the branch, including changes awaiting release on `main`, run `~/.local/bin/herdr-director update --upstream`.

If you installed with one line, you can paste [that line](getting-started.md#1-install) again. It only ever installs a release that is on GitHub: a tag you made in the clone does not count. If your clone is already ahead of
the last one, it leaves it as it is and says so.

You can also follow the branch from the clone:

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

Save your drafts first. Click the project's name in the bar and choose **Remove Director…**. You can also open **Settings → Changelog → Remove Director…**.
**Exit Director** only stops one project.

![Remove Director with the list of projects and the space each choice takes](screenshots/remove-director.png)

1. Check the projects and the agents that will stop. You can cancel while Director measures the files.
   Expand **Stays on this computer** to see anything Director could not verify.
2. **Remove Director, keep my data** is the default. It stops Director's agents, [paused commands](tickets.md), [keep-awake timers](away.md#what-to-leave-open) and local n8n, removes Director from Herdr and restores the Git hooks it wrapped.
   Your settings, copies, branches, tickets and connections stay. Herdr stays installed.
3. To delete data too, check individual boxes or choose **Remove everything**. That includes verified dev copies and their branches, tickets, runs, notes,
   local workflows and their Docker volume, connections and private secrets, A2A, added agents, runtimes, local models, settings, backups, cache and the downloaded clone.
   The sizes are local estimates. Docker data can take more space.
4. Review the selection and click **Remove Director**. Removal continues after the tab closes and the devs stop. The dialog gives the name of a report in your home folder.

**Remove everything leaves three kinds of items in place.** To discard any of them, select it yourself and confirm separately.

- **Unfinished work.** A commit is safe if a local branch outside `director/*` or a remote-tracking branch contains it.
  Changes and new files stay. Ignored files count too, except [build caches](settings.md#disk) and files identical to the ones at the same path in the main checkout.
- **Older copies and branches** whose origin Director cannot verify. Check the branch name before you select one.
  A locked or moved copy stays. Director stops its agents first. If another program still uses the copy, such as a shell you opened there, the copy stays.
  If a copy or branch stays, Director keeps its worktree record.
- **Other files in runs.** Your only copy of a picture, film or report might be in `.director/runs/`. The list shows the largest files first.
  Briefs, logs and Director's own records go with **Tickets, runs and notes**.

**Stays on this computer** lists [local files saved from a copy](how-it-works.md#6-the-merge) separately. Even **Remove everything** keeps `.director/runs/<slug>/left/` and its numbered folders.

Director keeps edited installation files and names them in the result. Unless you select backups, it also keeps removed files for a day in
`data/director/removed/` in case an editor still has one open. The next install or uninstall after that day clears unchanged copies.
A personal checkout, unknown files, drafts, your own model server and secrets you put in the project's environment stay.
If you connected your own n8n, turn off its workflows there.

### From a terminal

```bash
herdr-director uninstall --dry-run
herdr-director uninstall
```

With `--no-bin`, use `python3 ~/.config/herdr-app/mods/director/bin/herdr-director uninstall`.
The list comes from Director's records and the current project. For a missing project, add `--project "$HOME/code/acme-shop"` with the full path of its main checkout.
Use it again for another project. The preview shows up to five names per row. Add `--json` for the full list.

Press Enter to keep your data, type `all` or enter group IDs from the list. Confirm once. You can also start with `--everything` or repeat `--remove ID`.
Use `--discard ID` for an item that needs separate confirmation. Even with `--yes` it asks separately.
If you ask a lead or dev to remove Director, the command prints the report path and continues after the agent stops.
If removal stops, correct the problem it names and run the command again. If the command has already gone, run `./install.sh --uninstall` in the clone to finish removing the installed files.

### Remove the package last

If a package manager installed Director, run the command shown in the result yourself.

| Installed with | After `herdr-director uninstall` |
| --- | --- |
| mise | `mise unuse -g github:leo-kling/herdr-director`, then `mise uninstall --all github:leo-kling/herdr-director` |
| Homebrew | `brew uninstall herdr-director` |
| apt | `sudo apt remove herdr-director` |
| dnf | `sudo dnf remove herdr-director` |

Next: [Troubleshooting](troubleshooting.md)
