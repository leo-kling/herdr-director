# Upgrading Director

You need this page only if your version is older than 0.1.52, when the project had another name. For any other version, see [Updating](updating.md).

## Upgrading from Claudex

Do this **before you pull**. The upgrade renames the installation, so no agent may run while it does.

**1. Finish what is running.**

- Save your drafts, and ask the lead to save its handoff.
- Let the devs finish, then quit every agent.
- Quit every Herdr window that uses this installation. Leave Herdr's background service running.

**2. Start the guide.** Open a terminal **outside Herdr**, in Bash or Zsh. Go to the folder you cloned as `herdr-claudex` and run:

```bash
git fetch && python3 -I <(git show '@{u}:migration/guide.py')
```

This runs code from the clone's remote, so check that you trust it. GitHub sends the old address to the new one.

**3. Read the plan.** The guide may ask for the `HC_SESSION` of the window you closed. Check the version, the folder and the session it shows, then type `y`.
Enter alone cancels and changes nothing.

**4. Open Herdr again.** Each project is upgraded the first time you open it. If a project still has a busy agent, let it finish, then open the project again.

**5. Tell a lead that was already running** to read its playbook again, then run `director-dev lead-sync --ack` and `director-dev context`.

If you set variables that start with `CLAUDEX_`, rename them to `DIRECTOR_`.

**If you already pulled,** let that finish, then run `./install.sh --upgrade`. Some commands do not work until it is done.

**If it stops,** it prints two commands: one to go on, one to go back. A project with a `director/…` branch that has the same name as a renamed one stops the upgrade: rename or
delete that branch first.

<details>
<summary>Upgrade by hand, and recovery</summary>

Set `HC_SESSION` to the session of the closed window. Read the plan before you go on, and stop at the first error.
An install without its list of installed files (`install.json`) must first be installed again with the version it came from.

```bash
git fetch
target=$(git rev-parse '@{upstream}')
helper=$(mktemp -d)
git archive "$target" migration mods/director/bin/director-update | tar -xf - -C "$helper"
python3 -B "$helper/migration/upgrade.py" --plan --target "$target" --session "${HC_SESSION:?}"
python3 -B "$helper/migration/upgrade.py" --resume --target "$target" --session "$HC_SESSION"
./install.sh --migrate --session "$HC_SESSION"
```

Keep the folder `data/.director-migration/`: it is what makes going back possible.

- **To go back before the clone has changed version:** `python3 -B "$helper/migration/upgrade.py" --rollback --session "$HC_SESSION"`.
- **To go back after:** close Herdr, make sure every upgraded project is on disk, and run `./install.sh --rollback` before any other update. The clone stays on its new version.
  A `director/…` branch that a project had before its upgrade keeps its name. Those made since become `claudex/…` again.

Drafts you did not save and the memory of running agents cannot be brought back.

</details>
