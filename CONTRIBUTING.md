# Contributing

How to change Director and send your change. An agent that works here starts with [AGENTS.md](AGENTS.md).
If you need help on the way, ask in [the Discord server](https://discord.gg/QcUHYn6fSc).

- [Your first change](#your-first-change)
- [Where things are](#where-things-are)
- [Run it from your clone](#run-it-from-your-clone)
- [Test](#test)
- [UI sandbox](#ui-sandbox)
- [Pictures](#pictures)
- [Trial of a lead](#trial-of-a-lead)
- [Trial of the chat](#trial-of-the-chat)
- [Documentation](#documentation)
- [Send a change](#send-a-change)
- [A typo, or one wrong word](#a-typo-or-one-wrong-word)
- [Security checks](#security-checks)
- [Versioning](#versioning)

## Your first change

You need [Herdr](https://herdr.dev) and what [Getting started](docs/getting-started.md#i-already-have-herdr) lists. Then:

1. **Clone.** Fork the repository on GitHub, then `git clone` your fork. Take the whole history: some tests need it.
2. **Link.** `mise run link`. Herdr now runs Director from your clone, in place of the one you installed: keep the clone. Git checks the guides when you commit and push.
3. **Look.** `mise run sandbox` opens a second Herdr window with a sample project. Your own window, settings and accounts are not touched.
4. **Change** something on a branch, with a test, and correct the guide that describes it in the same commit. `mise run docs` says which one.
5. **Check.** `mise run ready` runs everything GitHub will run.
6. **Send.** Push your branch and open a pull request.

[mise](https://mise.jdx.dev) installs the versions of Python, Node.js and uv this repository uses, only for this folder, and gives each command a short name:
`mise tasks` lists them. If it says that the folder is not trusted, read `mise.toml`, then run `mise trust`.
It is optional: each task runs plain commands, and this page has them all.

## Where things are

| Folder | What it holds |
| --- | --- |
| `mods/director/` | The mod: the screens (`*.js`), the commands (`bin/`) and the lead's playbook (`lead/`) |
| `docs/` | The guides. `docs/docs.json` says which code each one describes |
| `skill/` | The two skills for Claude Code that Director installs. Those in `.claude/skills/` are for work on this repository |
| `migration/` | The upgrade from the project's earlier name |
| `hooks/` | Three optional Git hooks |
| `scripts/` | The checks, the release and the UI sandbox |
| `packaging/` | What the .deb and the rpm say about themselves, and the whole content of the Homebrew repository `leo-kling/homebrew-tap` |
| `tests/` | Python and Node.js tests |

[CONTRACT.md](CONTRACT.md) describes the commands and file formats. [RECIPE.md](RECIPE.md) describes the screens, and
[docs/DESIGN.md](docs/DESIGN.md) the design rules and the components. Read the part you are about to change.

## Run it from your clone

```bash
./install.sh --link    # mise run link
```

Herdr then runs Director from your clone. Run the command again after an edit to reload the tab. To go back to a normal copy, run `./install.sh`.

`--link` also adds two Git hooks to the clone, `commit-msg` and `pre-push`: see [Documentation](#documentation). A hook you already have keeps running first.
If you set `core.hooksPath`, nothing is added. Call `python3 scripts/check-docs --staged --message "$1"` from your own `commit-msg`, and
`python3 scripts/check-push "$1"` from your `pre-push`.

## Test

`mise run ready` runs all of this at the same time. Without mise, you need Node.js and [uv](https://docs.astral.sh/uv/):

```bash
uv run --no-project --with pytest --with pytest-xdist --with pyyaml python -m pytest -q -n auto tests
node --test tests/*.mjs
./install.sh --check
scripts/check-release
scripts/check-docs
scripts/check-push
```

With `pytest` and `pytest-xdist` already installed, use `python3 -m pytest -q -n auto tests`. Without network, leave out what uv does not have yet, and `-n auto`
with `pytest-xdist`. While you work, run only the files you touch: `python3 -m pytest -q tests/test_ticket.py`.
Keep the temporary folder (`TMPDIR`, `--basetemp`) outside any Git checkout. In one, the tests would write to that project, so they refuse to start.

GitHub runs the same commands, except `./install.sh --check`, which needs Herdr. It runs them in six parts at once ([tests.yml](.github/workflows/tests.yml)), for each pull request too. A new test file joins one by itself.
One part tests the commands that the screens start on Python 3.9, the oldest one that Director supports. To do the same: `uv run --no-project --python 3.9 --with pytest python -m pytest -q tests/test_ticket.py`.
`tests/test_release.py` checks that each file runs in exactly one part of Python 3.12 or Node.js, and that GitHub and `mise.toml` use the same versions.

## UI sandbox

The sandbox is a second Herdr window with a sample project. Use it to look at Director without touching your own window, accounts or settings.

```bash
scripts/ui-sandbox start           # mise run sandbox
scripts/ui-sandbox page board      # overview, decisions, board, chat, team or workflows
scripts/ui-sandbox open settings   # a view that needs a click
scripts/ui-sandbox size narrow     # or: wide, demo
scripts/ui-sandbox shot board.png
scripts/ui-sandbox stop            # close the window and delete the sandbox
```

It installs your clone into a private folder, `/tmp/director-ui-sandbox`, and makes an `acme-shop` project with tickets in every status, conversations, teammates and
devs. The agents are stand-ins: they call no model and cost nothing.

To see a change, save the file: Director reloads in the sandbox within a few seconds. An install into the sandbox reloads it too, from this clone or another one:

```bash
(eval "$(scripts/ui-sandbox env)"; ./install.sh --no-bin)
```

This installs a copy. With `--link` it installs a link, and adds [the two Git hooks](#run-it-from-your-clone) to the clone.

After a copy, the sandbox shows that copy: a file saved in the clone changes nothing until you install again. The views of `scripts/ui-sandbox open` keep
the code they had at `start`. Stop the sandbox and start it again to see a change there.

- `start --empty --up-to-date` shows a first start: a folder without Git and no ticket.
- To use another folder, set `DIRECTOR_UI_SANDBOX` to a path that does not exist yet, and keep it set until `stop`.
- Run one sandbox at a time, with the desktop unlocked. On a Mac the window opens behind yours. Leave a part of it visible, or the Director tab waits.
- `scripts/ui-sandbox --help` lists every view and option.

## Pictures

The guides use the pictures in `docs/screenshots/`. `scripts/check-docs` lists those whose code changed since. Look at them: many are still right. To take one again:

1. Start with a neutral folder name, because it shows in the pictures. `mise run pictures` does both lines:

   ```bash
   export DIRECTOR_UI_SANDBOX=/tmp/acme
   scripts/ui-sandbox start --demo --up-to-date
   ```

2. Take Overview first, while the lead's terminal is short. If the bar says **Lead hasn't read the playbook**, clear it as the lead would:

   ```bash
   (eval "$(scripts/ui-sandbox env)"; HC_TERMINAL_ID=t2 python3 mods/director/bin/director-dev lead-sync --ack)
   ```

   `t2` is the lead in a new sandbox. `scripts/ui-sandbox hc ls` shows it.
3. Open each page with `scripts/ui-sandbox page …`, then run `scripts/ui-sandbox shot FILE.png`. Some pictures need more:
   - `list.png`: `scripts/ui-sandbox open board --list --set '{"peek": "T-11"}' --width 1500 --height 0.95`.
   - `workflows.png`: `python3 scripts/ui-sandbox-lib/fake-workflow --data /tmp/acme/home/data/director example nightly-tests` adds the ready-made
     workflow and prints its `id`. Then `scripts/ui-sandbox open workflows --n8n ready --flow ID --step 832c8fa4-8e86-5aec-873d-8ae0e79dea59`, which is **Ask a dev to fix them**.
   - `chat.png`: `scripts/ui-sandbox open chat --chat C-3 --width 1500 --height 0.95`.
   - `a2a.png`: `scripts/ui-sandbox size wide`, then set `"zoom": 0.86` in the sandbox's `home/settings.json` and run `scripts/ui-sandbox page a2a`. Keep the page only, and cut it under **Add a connection**.
   - `local-model.png`: `scripts/ui-sandbox open settings --local new`.
   - `away.png`: `scripts/ui-sandbox open away`.
   - `add-agent.png`: take Cline out of the sandbox, then open its page:

     ```bash
     (eval "$(scripts/ui-sandbox env)"; python3 mods/director/bin/director-agents rm cline)
     scripts/ui-sandbox open settings --agents cline --install first
     ```

   - `autonomy.png`: `scripts/ui-sandbox open settings --section autonomy`.
   - `power.png`: `scripts/ui-sandbox open power`. Do not add `--press`: it quits the sandbox window.
   - `sidebar-groups.png`: in the sandbox, make a few folders with an empty `.git` under `code/acme` and `code/side`, open some as spaces, and turn on **Groups in the sidebar** in Settings → Add-ons.
     Make a group for each folder, with `acme-shop` in the first one. Cut the picture to the sidebar.
   - `settings.png`: set `"appearance": "light"` in the sandbox's `home/settings.json`, then `scripts/ui-sandbox open settings --section lead`.
4. Crop to Director's own page, without Herdr's tabs, and make it 1600 pixels wide at most: `sips -Z 1600 FILE.png`, or `magick FILE.png -resize '1600>' FILE.png` on Linux.
5. Look at every picture before you commit it. It must show no real name, account or path.

On a screen that is not high-density, the pictures are half as sharp. Close the sandbox window with `scripts/ui-sandbox do app.quit`. In the sandbox's `home/`, set `"zoom": 1.6` in
`settings.json` and the bounds `[20.0, 25.0, 2480.0, 1550.0]` in `window.json`, then run `scripts/ui-sandbox restart`. The window is then larger than a 1920 × 1080 screen: on Linux,
`mutter --headless --wayland --no-x11 --virtual-monitor 2880x1800 --wayland-display NAME` gives it a screen of its own. Set `WAYLAND_DISPLAY=NAME` for the sandbox.

`preview.png` is the card of Herdr's gallery. It is made from [Director-cover.html](assets/brand/Director-cover.html), with pieces cut from `overview.png` and
`list.png`. After you take one of these two again, or change the page, run `scripts/cover`. It needs Google Chrome or Chromium. Then look at the picture: a piece that moved is
cut in the wrong place, and its numbers are in the page. [BRAND.md](docs/BRAND.md#picture-for-herdrs-gallery) has the rules.

The gallery leaves out a `RECIPE.md` above 64 KB, so keep ours under 60,000 bytes: a test checks it.

## Trial of a lead

`scripts/lead-trial` says whether an agent can lead. It makes a project to throw away, with a private Herdr core and home, and asks the lead for two changes.
The devs are stand-ins, and one of them reports success while its test fails. Nine checks then read the tickets, the files and Git, not what the lead says.

```bash
scripts/lead-trial                         # a stand-in leads: about a minute, no model. Director sends it to give, and it follows
scripts/lead-trial --stand-in short        # the same with the short playbook, which added agents get
scripts/lead-trial --stand-in believer     # fails checks 5 and 6: it trusts every report. merger fails 8 and 9
scripts/lead-trial --start 1               # only the start of a lead: a few seconds
scripts/lead-trial --real --lead agy --home DIR --model "MODEL"
scripts/lead-trial --real --lead acp:orca --home DIR -- orca acp
```

- **Try the start alone first**, for an agent you added: `scripts/lead-trial --start 5 --real --lead acp:ID --home DIR`. Each start has a new project and
  5 minutes at most (`--minutes`). Five checks say if it acknowledged its playbook, greeted, ended its turn, opened another file of `lead/` (and which) and
  started work before you asked. Read the greeting too: the check only sees that the turn ends on a sentence. The stand-ins `reader`, `silent`, `endless` and
  `eager` each fail one of them.
- `--start N --open` starts the lead with an open ticket whose dev has finished, as after a restart. It must ask you on the Board, and merge nothing.
- **`--real` starts a real agent.** It uses its own plan, and it runs commands without asking and without a sandbox. Nothing else starts one.
- `--home` is a home where the agent is signed in. Without it, the lead gets an empty one.
- The trial prints a command that opens the lead's terminal. Use it if the agent asks whether you trust the folder. Do not help it with the work.
- The results are printed as a table and written to a JSON file, with the agent, its version, its model and its last screens. Read that file before you share it: it can show paths of your computer.
- An agent counts as tested after three runs with the same version and model. Checks 6 and 8 must pass every time.
- It does not start Claude Code or Codex: they already lead, and they wait for their devs in another way.

## Trial of the chat

`scripts/chat-trial` shows what devs say to each other. It gives them three small jobs that need an exchange, with ordinary briefs, on a private Herdr core.
It judges nothing: read the conversations it writes, and ask yourself if somebody who passes by would understand them.

```bash
scripts/chat-trial                                                                  # stand-ins: half a minute, no model
scripts/chat-trial --dev "claude --model MODEL" --out OUT                           # three jobs with real devs
scripts/chat-trial --dev "claude --model MODEL" --dev "codex -m MODEL" --only fact  # both kinds: the devs of a job take them in turn
```

- **`--dev` starts real agents.** They use the plan of the account that is signed in, and they run commands without asking and without a sandbox. For another account, put its folder first:
  `--dev "CLAUDE_CONFIG_DIR=DIR claude --model MODEL"`. Take small models.
- They have your home, since that is where they are signed in. They write there what they always write: their session, and that they trust the folder of the trial in `/tmp`.
  Claude Code starts without your settings, instructions, hooks, plugins and MCP servers. Codex still reads its `AGENTS.md`, its skills and its MCP servers. Switch the servers off in the command: `-c mcp_servers.NAME.enabled=false`.
- Each job takes 15 minutes and 6 turns at most, all devs together (`--minutes`, `--turns`).
- `OUT` gets a text and a JSON file for each job, with each call of `director-chat`, its refusals and the turns that were woken. They can show paths of your computer.

## Documentation

When you change what people see or type, change the guide that describes it in the same commit. [docs/docs.json](docs/docs.json) is the list:

- `pages` gives each guide its title, its summary and the code it `covers`. `sections` is the order of the menu.
- `pictures` gives the code that each picture shows, and `names` the pages that must name what people meet: the pages of the bar, the sections of Settings,
  the shortcuts, the commands and the ready-made workflows.
- `code_without_a_page` lists the code no guide describes, with the reason. `unlisted` pages are published without a place in the menu, `internal` ones are not published.

`scripts/check-docs` compares all of it with the code. It also checks the links, the titles they point to and the pictures. It runs by itself, on your computer only after `./install.sh --link`:

| When | What happens |
| --- | --- |
| You commit | The commit is refused if it changes code and none of the pages that describe it |
| You push. With Claude Code, also without `--link` | The same for each commit that leaves, and `scripts/check-release` |
| You open a pull request, and before a release | The same, on GitHub |

If nothing changes for the people who read the guides, say why on a line of the message:

```text
Docs: internal change, nothing visible
```

Merges are exempt, and a revert needs nothing more. If a commit without its guide is already on `main`, add one whose message has `Docs: <its SHA> <reason>`.
To save unfinished work on your own branch, `git push --no-verify` skips the check. The pull request still runs it.

The guides are published at <https://leok.dev/director/docs/>. `scripts/check-docs --site` says if that copy is older than your clone. The site copies them
after each release, every six hours at most.
[docs/README.md](docs/README.md) is the same list for people who read on GitHub, and [docs/BRAND.md](docs/BRAND.md) has the words, colors and artwork to use.

## Send a change

1. For anything large, [open an issue](https://github.com/leo-kling/herdr-director/issues/new/choose) first, to agree on what it should do.
   A security problem goes [in private](SECURITY.md) instead.
2. Work on a branch, with a test for each fault you fix.
3. Run `mise run ready`, or the commands under [Test](#test).
4. Open a pull request. Say what changes for the user and how you checked it.

This repository is public. Keep real names, emails, companies and paths out of code, tests, pictures and messages. Examples use `acme-shop` and `you@example.com`.

### A typo, or one wrong word

You need no issue, no new test, no `--link` and no Herdr.

1. Correct it, and search `docs/` and `tests/` for the old words.
2. Run `scripts/check-docs` and the test files that have those words.
3. If you changed code and no guide shows the word, end the commit message with `Docs: <reason>`.
4. In the pull request, say what you did not run, and name the picture that still shows the old word, if there is one. GitHub runs the tests.

## Security checks

The [Security workflow](.github/workflows/security.yml) runs for each pull request, for each push to `main` and once a week. A release does not wait for it.
CodeQL reads the Python, the JavaScript and the workflows too. It is on in the settings of the repository, and does not run for a pull request from a fork.

| Part | What to do when it is red |
| --- | --- |
| New dependencies | A pull request adds an action with a known fault: take another version |
| Workflows | [zizmor](https://docs.zizmor.sh) read `.github/`. To run it yourself: `uvx zizmor .github` |
| Secrets in the commits | [gitleaks](https://github.com/gitleaks/gitleaks) read every commit. **A real key is lost, even if you remove the commit: revoke it first.** For a false alarm, add its fingerprint to `.github/.gitleaksignore` |

**The [AI review](.github/workflows/ai-review.yml)** is apart. Claude reads each push to `main` by the maintainer, and each pull request from a branch of this repository, never one from a fork.
It can only read. What it finds is in the summary of the run. It can be wrong, and it blocks nothing.
Everybody can read that summary. So **for a serious finding it gives only the file and the line**, and an issue or a comment says the same. Ask your own agent to look there. The minor findings are written whole.
Debug logging would show the rest in the log, so a run with it does no review.
It uses the plan behind the repository secret `CLAUDE_CODE_OAUTH_TOKEN`, which `claude setup-token` makes and which lasts a year. Without this secret, the run says so and stays green.

When you change a workflow:

- Call an action by its full commit, with its version after it: `actions/checkout@<SHA> # v5.1.0`. A tag can move. `git ls-remote --tags https://github.com/actions/checkout` gives the SHA.
- Give each job only the permissions it uses, and add `persist-credentials: false` to each checkout.
- Put values such as `${{ github.head_ref }}` in `env`, never in a command.

Dependabot opens one pull request a week with the new versions of the actions. **Its tests do not run `release.yml`**, so read what changed in the actions that the release uses.
Like any push to `main`, merging it makes a release.

## Versioning

Each push to `main` makes a release. The [Release workflow](.github/workflows/release.yml) runs the tests, adds one to the last number of `VERSION`, writes
[CHANGELOG.md](CHANGELOG.md) from the commit subjects and adds the tag `vX.Y.Z`. So a commit subject is a line that users read: write it for them.

The workflow then makes the files of the release, for mise, Homebrew, apt and dnf, and publishes them on GitHub: [CONTRACT.md](CONTRACT.md#the-files-of-a-release) describes them.
To look at the archive and the .deb yourself, run `scripts/package 0.1.83 OUT --no-rpm` with a version that has a tag. Without `--no-rpm` it needs `rpmbuild`, which Fedora has.

- **If only the files failed,** the version is out and does not change. The run is red and says so. On GitHub, open **Actions → Release → Run workflow** and give the version.
  It takes the files from the tag and the scripts from `main`, so you can correct a script first. A release that has all its files is left as it is.
- **The files are signed after they are out,** by the job `attest`. [SECURITY.md](SECURITY.md#check-a-file-you-downloaded) says how to check one. If only this job failed, use **Re-run failed jobs** within 7 days.
- **The version is announced on Discord,** in one message that wakes nobody, once its files are published. `scripts/announce 0.1.86 --show` prints the message of a version and sends nothing.
  It goes to the webhook in the repository secret `DISCORD_WEBHOOK`. Without this secret, as in a fork, the job says so and passes. Its address is a password: never write it in a file or a ticket.
  If only this job failed, the version is out: correct the secret if the answer was 401 or 404, then **Re-run failed jobs**. A version repaired with **Run workflow** is not announced.
- **The Homebrew formula follows by itself,** once a day, in `leo-kling/homebrew-tap`. **Actions → Update → Run workflow** there does it now. When you change `packaging/homebrew/`, copy
  the change to that repository. Do not copy the `url` and `sha256` of the formula: ours are placeholders, and the workflow writes the real ones.
- After a push to `main`, wait for the workflow, then run `git pull` to get the release commit.
- For a larger step, write the new number in `VERSION` yourself, such as `0.2.0`. The workflow keeps it.
- Before a release, `scripts/pinned` lists the programs whose exact version is in Director, such as Node.js and Crush, and says which ones are old.
  `scripts/pinned update NAME` writes the newest version that is at least 3 days old, with its checksums.
