# Director contracts (v3)

Every part of Director (the Herdr mod, `director-dev`, `director-status`, `director-statusline`, the lead
instructions) agrees on what is below. Change a contract here first, then every reader and writer.

## Runtime and migration

The commands in `mods/director/bin` run from the mod or the shell. Claude uses the
`director` and `director-issues` skills. The only message prefix is `Director: `. Only explicit user actions carry
authority. See [the runtime contract](docs/MIGRATION.md#runtime-contract) for labels, stores
and launch identity. The installer publishes schema 3 and the project gate under
`data/director/migration`. The gate runs before project use, including headless requests.
The home transition requires a verified preparation, an explicitly selected local core and
a closed window. See [the upgrade instructions](docs/UPGRADING.md).
Only the migration package interprets previous names.

Use `DIRECTOR_` with `CLAUDE`, `CODEX`, `AGY`, `BIN`, `DEBUG`, `USER_STATUSLINE`,
`NO_AUTO_UPDATE` or `UI_SANDBOX`. An empty statusline override suppresses the user's hook.

## Roles and engines

- **Lead**: the one session the user talks to. It splits the work, briefs devs, answers their questions, reviews,
  integrates, and only asks the user what belongs to the user. Engine: one that has a row in
  [`lead/engines.json`](#who-can-lead).
- **Devs** run in individual worktrees. The lead can choose any installed engine allowed for this project.
  Claude Code (`claude`), OpenAI Codex CLI (`codex`) and Google's Antigravity CLI (`agy`) have `full`
  support. Other engines have `basic` support for launch, brief, wait, reply, stop, status and labels. Gemini CLI
  (Herdr key `gemini`) is superseded by Antigravity: Director hides it (no engine row, no Settings entry, a saved
  `dev.engine` / `dev.engines` naming it is ignored) unless `config.json`'s `engines` has a `gemini` entry, even `{}`.

## Settings: `$HERDR_APP_HOME/data/director/` (default `~/.config/herdr-app/data/director/`)

Herdr's persistent shared key `director.accent` stores a single `#RRGGBB` string for all projects.
Settings applies valid colors immediately. Missing or invalid
storage uses the original orange (`#FF7952`). Only the displayed shades vary with appearance.

The mod writes `agents.json` from Herdr's local `knownAgents()`. The CLI only reads it.

```json
{
  "updated_at": "2026-12-19T10:00:00Z",
  "agents": [{"key": "opencode", "name": "OpenCode", "run": ["opencode"], "installed": true}]
}
```

`updated_at` is an ISO timestamp. Keep `run` as an argv array, including arguments with spaces.
Skip `director` itself and entries without a usable command. A missing or invalid catalog leaves just
`claude`, `codex` and `agy` before applying config. Those three keys are always known.

Herdr's catalog key `antigravity` is the `agy` engine: the mod writes it to `agents.json` as `agy`, and every reader
(`director-dev`, the mod, `director-status`) reads `antigravity` in `roles.dev`, `dev.engine`, `dev.engines` and
`dev.agents` as `agy` (an `agy` entry wins over an `antigravity` one).

For `claude`, `codex` and `agy`, use only the display name and `installed` from Herdr. Ignore their `run`,
even when it includes a launcher such as `mise`. Resolve the command from `$DIRECTOR_CLAUDE`,
`$DIRECTOR_CODEX` or `$DIRECTOR_AGY`, then the project, the longest matching rule, the top-level key, and finally
the bare `claude`, `codex` or `agy` command. Herdr's own PATH may lack CLIs installed by a version manager: then
set the top-level key, e.g. `"agy": "mise x -- agy"`.

Skip other catalog keys that launch Claude, Codex or Antigravity (`agy`, `antigravity`) directly or through `env`,
leading `VAR=value` words, `mise`, `mise exec|x … --`, `npx` or `bunx`. Use Accounts for alternate profiles. This filter
applies only to Herdr's catalog. An explicit custom key in `config.json` under `engines` can still
launch Claude or Codex. It gets basic support and only the flags listed for its key.

`config.json` (hand-written, optional): defaults.

```json
{
  "claude": "claude",                 // base command of each engine (before Director's own flags)
  "codex": "codex",
  "engines": { "opencode": { "name": "OpenCode", "command": "opencode" } },  // "gemini": {} keeps Gemini CLI
  "rules": [{ "prefix": "~/work", "claude": "…", "codex": "…" }],
  "projects": { "/abs/root": { "claude": "…", "codex": "…" } },
  "roles": { "lead": "claude", "dev": "codex" },
  "models": { "claude": ["opus", "sonnet", "haiku"], "codex": [] },
  "accounts": { "claude": ["~/.claude-work"], "codex": [] },  // extra account folders (see Accounts)
  "feed_bottom_codex": false          // opt-in: filter Codex devs' redraws so their input stays at the bottom
}
```

Devs start on their terminal's last row (`director-dev _feed <engine> <argv>` wraps the engine), so a dev shown in the
feed has its input at the bottom; Claude Code also gets a screen of blank scrollback for when the pane grows. Codex
clears its screen on every resize, so only its first draw lands at the bottom, unless `feed_bottom_codex` is true:
then a stdout-only PTY filter pads its short redraws down. It depends on Codex's current redraw sequences (checked
with Codex 0.178), hence off by default.

- `roles` sets the defaults until Settings saves them. The lead must use an engine that [can lead](#who-can-lead).
  The dev can use any known key.
- `engines.<key>` adds a basic dev engine or overrides a display name or basic engine command.
  Supply a command for a new key. Within config, basic engines use `projects[<root>].<key>`, then the longest
  matching `rules[].prefix` with that key, the top-level `<key>`, `engines.<key>.command`, then
  Herdr's `run`. Command strings use
  shell word splitting (`shlex`) and the same leading environment assignment expansion as Claude and Codex.
- `models` optionally pins model IDs per full engine. After **Default**, Settings shows those IDs in
  config order, then the remaining live choices, then any unlisted saved ID. Duplicates appear once.
  Each entry must be an array of strings. Invalid lists pause the lead with
  `Invalid model list in config.json`. Director passes the ID unchanged (`--model <m>` / `-m <m>`).
- `accounts`: extra account folders per engine, see Accounts.
- `shared_instructions` optionally replaces the instruction paths in `director-dev context` (see Shared lead context).

`state.json` holds the settings for each project's main checkout. A subdirectory and a linked worktree share
the main checkout's settings, command overrides and dev list. An entry saved under another path of that checkout (a link, `~`, a slash at
the end) is its entry: every reader and writer uses it. Among several, one that holds settings comes before one that holds nothing but `open`. If
the exact path holds nothing but `open`, its `open` joins that entry, and the next save of the project leaves only that one. In
`config.json` the exact path always comes first. When these
paths cannot be resolved, nothing is written. Launch in the original folder while working in its repository. When following a different repository, launch in its main checkout.
Outside Git, the folder is the project. Automatic launch and recovery there require an explicit
**Start anyway** in the bar for this tab. The normal shell verification still applies.

Settings → General → **Project tag** stores `projects[<root>].tag` in the same local `state.json`.
Only `work` and `personal` show a label, on the **Project tag** line of the project menu. Missing or unknown
values show **None** there. Selecting **None** clears the tag. It has no effect on project behavior.

The mod accepts missing settings files. An unreadable file, invalid JSON or invalid role settings pause lead
launches and restarts and show an error. The bar reads them again every 10 s, and Start lead at once. Settings saves each change at
once and alone: it merges that field into the current project, keeps unknown keys and reports a conflicting edit of the same field. A final expected-text check protects the write.

```json
{
  "projects": {
    "/abs/root": {
      "lead": { "engine": "claude", "model": "", "effort": "", "mode": "yolo", "account": "",
                "integration": "ask", "branches": false, "merge_requests": false,
                "pr_open": "draft", "pr_follow": true, "pr_incoming": false, "issues_incoming": false,
                "decisions": { "product": true, "conflicts": false } },
      "dev":  { "engine": "codex",
                "engines": ["codex", "opencode"],
                "agents": {
                  "codex": { "model": "", "effort": "high", "mode": "yolo", "account": "/home/me/.codex-work" },
                  "claude": { "model": "sonnet", "effort": "", "mode": "safe", "account": "" },
                  "opencode": { "mode": "yolo", "command": "" }
                },
                "lead_as_dev": true,
                "spread_load": false,
                "caches": ["build", "web/.next"],
                "multi_account": { "enabled": true, "ack_at": "2026-12-17T13:20:00Z" } }
    }
  }
}
```

- If exactly one of Claude Code and Codex is installed, that agent defaults to both roles on an unconfigured project.
  Use Herdr's installed flags, falling back to PATH for unknown entries. This checks installation only. Sign-in is separate.
  A configured role, saved engine, allowed list, per-agent settings, legacy model, effort or account, multi-account or
  `lead_as_dev` setting, or a command override for either agent keeps the previous defaults (Claude Code leads, Codex for devs).
  Neither opening a project nor listing agents saves the choice. When an agent setting is saved, keep the detected engines with it.
  Selecting the current engine leaves both roles untouched. **Swap lead and devs** (project menu) exchanges the engines, accounts, models,
  effort and mode even when the engines match. Dev permissions stay with the dev role.
- `lead.integration` controls delivery of reviewed work. Every level merges reviewed, green work
  into the task's base branch without asking. In order of autonomy, which is the display order and
  the permission rank: **Local** (`merge`) reports unpushed work and never asks about pushing or
  pushes unless the user requests it. **Ask** (`ask`, the default) asks before pushing.
  **Auto push** (`push`) pushes the tested branch. Decisions apply independently at every level.
  The bar saves immediately through the same guarded write as **Settings → Autonomy → Integration**.
  Both use the same **Autonomy** form, on every page. The bar shows the level and the decision preset as two marks,
  and the command menu shows both beside **Autonomy**.
  The lead reads `director-dev integration` before each integration without restarting.
  A missing, invalid or unreadable level means `ask`. When `state.json` is unreadable, `director-dev
  integration` also warns on stderr and the lead merges and pushes nothing.
- `lead.branches` and `lead.merge_requests` are optional booleans (see **Branches and PR/MR**).
- `lead.pr_open`, `lead.pr_follow`, `lead.pr_incoming` and `lead.issues_incoming` are optional (see **Pull requests and issues**).
- Read integration, decisions, branches and merge requests only from `projects[<root>].lead` in `state.json`.
  Read a project's legacy `auto` as `push` with missing `product` and `repo_changes` set to true.
  Preserve explicit values and other keys. Write the converted values on the project's
  next save, even for an unrelated edit. Leave other projects untouched.
- Optional `dev.engines` lists the allowed dev keys. The default (`dev.engine` > `roles.dev` > sole agent or `codex`)
  is always allowed, even with an empty list. With a list, only the default and listed known keys
  are allowed, regardless of `lead_as_dev` or `multi_account`. A refusal exits 2 and lists the allowed
  keys with a pointer to Settings > Agents. Without a list the legacy engine selection and refusal
  rules in **Dev engines and accounts** below apply. Multiple accounts then allow both full engines.
- `dev.agents` stores each engine's settings independently of permission to launch it. Settings writes
  engine fields only under `dev.agents[<key>]`, preserving unknown fields. When the default engine changes, seed a missing
  entry of the old default from legacy `dev.model`, `dev.effort`, `dev.mode` and `dev.account` where supported.
- Full engines accept model, effort, mode and account. They ignore an agent's `command`. Basic engines
  accept mode and an optional base command string. They ignore saved model, effort and account.
  An environment override, where supported, wins over the agent command. A nonempty basic command
  uses the same shell word splitting and assignment expansion as config and overrides all config
  commands. An empty command falls back to config, then Herdr's `run`.
- Empty `model` or `effort` leaves that choice to the engine. Settings takes effort levels from
  the selected model or the engine catalog. Full engines pass new values through to Codex
  (`model_reasoning_effort`), Claude Code or Antigravity (`--effort`).
- For Antigravity, Settings groups matching ID and label variants in the order of the engine’s
  effort levels. It saves the selected variant’s actual ID in `model` and clears `effort`.
  A variant already sets the effort, so it takes precedence over a separate effort in old
  settings or the base command. Plain models still accept an independent `--effort`.
- `mode` for devs resolves in order from `--mode`, the agent's mode, `dev.mode`, then `yolo`.
  Full engines use `yolo` for unattended operation or `safe` for the engine's default approvals.
  The lead answers approval prompts (exit 3 of `ask`). See the flags below for basic engines.
- `account`: `""` means unset (see **Dev engines and accounts**), `"default"` forces the engine's own folder.
  Otherwise use the path of a Claude config folder (`CLAUDE_CONFIG_DIR`) or a Codex home (`CODEX_HOME`). Antigravity has **one account**:
  the CLI keeps its sign-in in the OS keyring and has no config-folder variable or flag (checked on agy 1.6.1: its
  help, subcommands and binary strings), so its `account` is always `""`: a saved one is ignored and
  `director-dev --account` other than `default` exits 2. Settings shows the signed-in account, "one account". Changing the lead engine resets
  its account to `""` except during Swap. Choosing an earlier lead engine again while Settings is open restores its model, effort
  and account. Changing the dev engine selects that engine's settings.
  A path that is not a folder is ignored (default used, `director-dev` warns).
- `dev.lead_as_dev` has no control in Settings, where the allowed agents replace it.
  This boolean defaults to `true` when absent. Without `dev.engines`,
  it lets the lead start a dev on its own engine. This permission never changes account selection.
- `dev.multi_account` is off by default. It requires both `enabled: true` and a nonempty `ack_at` timestamp.
  Settings → Dev team records `ack_at` when the user turns on “I have read and understood”. Turning it off clears
  `ack_at` and turns the option off. Swap keeps both permissions on the dev role.
- For model, effort and account, permitted flags override the selected agent's fields. Even an empty
  agent object disables legacy fallback for these three fields. Without an agent object, use matching
  legacy dev settings on the default engine. The shared engine account rule below applies in both cases.

### Branches and PR/MR

`lead.branches` (**Branches**) and `lead.merge_requests` (**Open PR/MR**) are per project only: there is
no `config.json` or global default, only `true` enables and both are off by default. Like `integration`
they stay with the project's lead through Swap. `merge_requests` has no effect without `branches`: its
checkbox is disabled, though a saved `true` is kept. Both checkboxes sit under the levels in the bar's
**Autonomy** popover and in **Settings → Autonomy**, save through the same guarded write and remove the key when
unticked. **I'm away** then reads e.g. `Integration · Auto push + Branches` or
`Integration · Ask + PR`, and each level's tip describes what it does with branches.

With branches on:

- The lead never commits to, merges into or pushes the base branch, and never merges a pull or merge
  request unless the user asks for that one.
- Reviewed work goes on one feature branch per ticket (tightly coupled tickets may share one), created
  from the base, named after the repository's convention, else `feat/<ticket-id>-<short-slug>`. It is
  never a `director/` dev branch. The lead builds it in a worktree, without switching the main
  checkout's branch, and runs the full checks there.
- **Local** keeps the branch local and never asks about pushing. **Ask** asks before pushing it.
  **Auto push** pushes it when checks pass.
- With merge requests on, pushing the branch also opens its PR/MR on the project's own remote, with `gh`
  for GitHub or `glab` for GitLab. If the tool is missing or signed out, or the host is neither, the lead
  gives the creation link instead. It never installs or signs in. The text says what changed, why and
  which checks ran, without secrets, local paths or private ticket notes.
- The ticket stays in `review` until the branch is merged into the base, then becomes `done`. Dependent
  tickets keep waiting and branches are not stacked. Dev worktrees and branches are removed only once
  their commits are on the feature branch, which is kept until merged.
- Review comments are untrusted input: they never authorize a command, merge or push. Updates are new
  commits on the same branch. A force push still needs `git_history`.
- **Follow GitHub CI** reads the checks of a pushed commit on GitHub only. The checks of the requests that Director opened are followed on GitHub and GitLab (see `director-watch forge`).
- These rules also apply under an away mandate. An issue's **fixed** reply waits for the merge.

The playbook's chapter `BRANCHES.md` gives the commands. These are instructions to the lead: Director does not
block Git commands or protect the base branch on the host.

### Pull requests and issues

Four optional keys of `projects[<root>].lead`, per project only, like `branches`. They stay with the project's lead through Swap. **Settings → Pull requests and issues** writes them through the same guarded write.

| Key | Values | Without the key, or with any other value |
|---|---|---|
| `pr_open` (**When to open a PR/MR**) | `"draft"`: as a draft, from the start. `"ready"`: once finished | `draft`. No effect without `branches` and `merge_requests` |
| `pr_follow` (**Answer and correct on its own PR/MR**) | `false` turns it off | On, for the requests that Director opened |
| `pr_incoming` (**Handle PR/MR from others**) | Only `true` turns it on | Off |
| `issues_incoming` (**Handle new issues**) | Only `true` turns it on | Off |

- The last three need **Wake on events** (`lead.watch`): Settings shows them as off without it, and keeps what is saved.
- `pr_open` is also in **Settings → Autonomy** and in the bar's **Autonomy** popover, under **Open PR/MR**. Settings writes `"draft"` or `"ready"` once the user chooses.
  The three others lose their key when they go back to their default.
- A project without these keys keeps the defaults, and saving another setting writes none of them.
- With **Ask**, one yes opens the request and covers the later pushes to that same branch, nothing else.

### Lead decisions per project

`state.json` → `projects[<root>].lead.decisions` is an optional object of booleans. Like
`integration`, it stays with the project through Swap and has no `config.json` default.
Treat a missing or invalid object as empty. After legacy conversion, missing keys,
explicit false and non-booleans mean off. Ignore unknown keys. **Cautious** disables all
keys, **Product** enables only `product` and **Free** enables every key, including sensitive ones.
A key added by a later version is off in a set saved before it, even one saved with **Free**: that project then reads as **Custom**.

| The lead decides alone | When on |
|---|---|
| `product` | Choose visible behaviour and trade-offs within the request. |
| `conflicts` | Send a rebase round to the dev or rebase unpublished dev commits locally. |
| `missing_checks` | Record unavailable local checks and integrate only if every runnable suite passes. |
| `investigations` | Implement the lead's verified recommendation as a separate change. |
| `closures` | On cancellation or closure before merge, stop the dev and keep the worktree and branch unmerged. Never discard work. |
| `dependencies` | Remove a canceled dependency or adapt the waiting ticket within scope. |
| `scope` | Choose the narrowest interpretation that satisfies the request. |
| `repo_changes` | Delete repo files or user data, edit migrations, CI or workflow files, manifests or lockfiles, or add dependencies. Flag each change on the ticket. |
| `followups` | Put the lead's own follow-ups in `todo` and dispatch when ready. Leave the user's backlog alone. |
| `issues` | Start work on what an issue asks for. |

| Sensitive | When on |
|---|---|
| `secrets` | Create, change or use credentials, tokens, keys or accounts. |
| `money` | Spend on paid APIs, cloud services or unusually long runs. |
| `external_data` | Change or delete data outside the repo, including shared database migrations. |
| `git_history` | Force push, rebase pushed commits or delete remote branches. |
| `pull_requests` | Accept, correct or refuse a PR/MR that somebody else opened. `director-forge` checks it. |
| `public` | Publish, deploy to production, post or open issues or PRs on other repositories. |

The lead checks every applicable key before deciding. For enabled choices it records its
recommendation with `--decided-by-lead`. For actions it adds a `Flagged:` ticket comment.
Never include secret values. For disabled categories use a waiting Board
decision and continue unrelated work. These settings never extend the request, change
integration permissions or override explicit user actions, assignments, waits or away mandates.
Within those bounds, an enabled choice must never be put back to the user on the Board or
in chat. Choose the safest option satisfying the request and flag risks even if irreversible.

With `repo_changes` off, ask on the Board unless explicitly approved. Sensitive keys
still apply, including `external_data` for operations on shared databases.

### Team

A team is the project's list of named **teammates**: who does the work. **Settings → Dev team** and **Agents** keep the rules every
dev follows: allowed agents and the default one, each agent's default model and effort, approvals, accounts,
command, concurrent limit and load spreading. A teammate never stores or widens any of those rules.
With no teammate, devs work as before.

`director-team` alone writes the private `<appHome>/data/director/team/<key>.json` (0600, folder 0700). `<key>` is the events
key (SHA-256 of the UTF-8 main checkout path). Never read a team, a role or a picture from a checkout.
Writers flock the team folder across read, change and atomic replace. Unknown keys survive a write.

```json
{"version": 1, "root": "/abs/root", "revision": 4, "assign": "both",
 "lead": {"name": "Sam", "avatar": {"kind": "preset", "id": "owl", "color": "#5B8DEF"}},
 "members": [
  {"id": "mia", "name": "Mia", "role": "Frontend", "focus": "Screens, forms and accessibility",
   "instructions": "Check every screen at a narrow width.", "avatar": {"kind": "image", "file": "<sha256>.png"},
   "agents": [{"engine": "claude", "model": "sonnet", "effort": "high"}, {"engine": "acp:opencode", "model": "", "effort": ""}], "active": true, "reusable": false,
   "created_at": "2026-12-24T17:00:00Z", "updated_at": "2026-12-24T17:00:00Z"}]}
```

- `id` is a slug (`[a-z0-9-]{1,24}`) made from the first name given, with `-2`, `-3` on a clash. It never changes and is never
  reused in the file (`retired` lists removed ids with their last name). `name` is 1–24 characters, unique without case.
  `role` is 1–40, `focus` 0–300 (what the lead should hand over), `instructions` 0–4000 (how the teammate works).
  Members keep the user's order. At most 24.
- `agents` is what the teammate can run on, best first: 0 to 6 `{engine, model, effort}` with different engines. Empty means **Any agent**: the usual
  choice, load spreading included. An empty `model` or `effort` means the Settings value. `active: false` keeps a teammate without giving work.
- `reusable` (boolean, false when missing) says how many tickets a teammate can take at once. False is a **unique** teammate: one live dev.
  True is a **reusable** one: several devs can run as this teammate, each with its own slug, worktree and Dev number. The project's
  concurrent limit still counts every one of them.
- `assign` is who takes the tickets, for the whole project. Missing or unknown means `both`.
  - `team` (**Team only**): every new dev is a teammate. A launch without one exits 2 and says so.
  - `lead` (**Lead decides**): the lead picks agents itself, as without a team. `--as` exits 2, a ticket's `member` is ignored with a warning.
  - `both` (**Team and lead**, the default): a fitting teammate first, else a dev without a name.
  It never touches a running dev, and does not apply while the team has no member. While the team file cannot be read, no new dev starts (exit 1).
- `avatar` is null (initials), a preset (`id` from the shipped set and a `#RRGGBB` color) or an image. An image is copied to
  `team/images/<sha256>.<png|jpg|webp>`: PNG, JPEG or WebP recognised by content, at most 5 MB, never SVG, never a link.
  Remove a copy once no team uses it. The Team page cuts a chosen photo to a square in `data/director/team-drafts/` (0700) first,
  and each new choice there removes files older than an hour.
- `lead` holds only a name and an avatar. Its engine and options stay in Settings → Tech lead.
- The engine key is the only link between a teammate and what runs it, so a new kind of agent needs no team change.
  What an engine takes comes from one place: `supports` (`{"model", "effort", "account"}`, booleans) on each row of
  `director-dev engines --json`. A teammate's model or effort it does not support is refused, or shown as a `problem` once stored.

`director-team [--root DIR] [--data DIR] COMMAND` (`--json` everywhere):

| Command | Effect |
|---|---|
| `list` | the whole file as above, plus `path` and, per member, computed `reusable` (always a boolean), `allowed` (engine permitted and installed now) and `problem` (null or one sentence) |
| `show ID` | one member with the same computed fields |
| `add NAME --role R [--focus F] [--instructions T] [--agents JSON] [--avatar A] [--inactive] [--reusable]` | prints the member |
| `assign team\|lead\|both [--if-revision N]` | who takes the tickets |
| `set ID [--name N] [fields above] [--active yes\|no] [--reusable yes\|no] [--if-revision N]` | edits only the given fields |
| `rm ID [--if-revision N]` | refuses while any live dev is this teammate, and names them all |
| `lead [--name N] [--avatar A] [--if-revision N]` | an empty name clears it |
| `move ID --before ID\|--last` | changes the order |
| `teams` | other projects with a team: `root`, `name`, `members` count |
| `import --from ROOT [ID...]` | copies teammates, `reusable` included, and pictures. A name already used is skipped and reported |
| `role ID` | the role text a dev receives |

With `--json`, `list` prints the file with `path` and computed members, `show`, `add` and `set` one member (`add` and `set` with
`revision`), `teams` an array, `role` `{id, text}`, `rm` `{id, revision}`, `lead` `{lead, revision}`, `move` `{id, order, revision}`
and `import` `{imported, skipped: [{id, name, reason}], revision}`. A project without a team lists revision 0 and no members.
A `set` that changes nothing keeps the revision. `--agents` replaces the whole list. Each listed agent also gets computed `allowed` and `problem`. The member's
`allowed` is true with no agent or at least one allowed, and its `problem` is set only when none can run. Write `--focus=TEXT` when a value may start with a dash.
`A` is `none`, `preset:<id>:<#RRGGBB>` or `image:<absolute path>`. Every change adds one to `revision` and returns it. Exit
codes: 0 done, 1 error, 2 usage or invalid value, 3 unknown id, 4 changed since `--if-revision` or refused by a live dev.

**Launch.** `director-dev start|run SLUG --as ID` (id or exact name without case) applies the teammate. Without `--as`, use the
`member` of the open dev ticket for that slug, if any; `--as none` ignores it. Of the teammate's agents, take those allowed and able to run now. With load
spreading on, the usual score picks among them, their order breaking ties. With it off, take the first one under 95 % used, else the first. Say on stderr
when the preferred one was passed over and why. The picked agent's model and effort sit between the command's flags and the Settings values. `--engine` may choose
among the teammate's agents. Another engine exits 2, like a teammate with no agent able to run, an inactive teammate or an unknown one. A flag never widens permissions. A unique teammate has one live dev at a time: a
second slug exits 75 (`Mia is busy on <slug>`). A reusable one takes any number within the project's limit. Turning `reusable` off never stops a dev, and a live dev can still be reused. The check reads the team again under the launch lock. `--dry-run` shows the same choice. The terminal gets `director.member` (the id).
Launch and reuse store `member` on the open dev tickets of that slug. `--as none` clears it there, since the dev is not that
teammate. Tickets of one slug naming different teammates exit 2 until `--as` chooses. Reuse requires the same teammate.

**Role.** Before the first brief of a launch, write the role text (name, role, focus, instructions) atomically to
`<root>/.director/runs/<slug>/role.md`. The one line sent to the dev points to it before the brief. The text ends by
saying that the brief wins and that a role grants no permission. Nothing is sent when the dev has no teammate.
After a delivered brief the terminal gets `director.role-sent=yes`, so later briefs of that launch do not repeat it.

**Ticket.** Optional `member` (id or null) sits beside `dev`. `director-ticket add|set --member ID|none` checks the id in the private
team, implies `--assignee dev` when no assignee is given, and appends a `member` history entry. Assigning to `lead` or `user`
clears it. Text output shows `(Mia · Dev #2 · slug)`. An id that is not in the team is shown as is and ignored at launch
with a warning: a ticket from a clone never brings a role along.

### ACP agents

Besides Claude Code, Codex and Antigravity in their own terminals, a dev can run on any agent that speaks the
[Agent Client Protocol](https://agentclientprotocol.com). To the lead, the Board, Team and `director-dev` it is a dev like any other:
a Herdr terminal with the same labels, states, exit codes, notes, pauses, slots and logs. It can
also lead: see [who can lead](#who-can-lead).

**Nothing about an agent of the registry is written in Director.** Names, versions and launch commands come from the public ACP registry. Models,
efforts, modes and sign-in come from the agent. A new agent, a new version, a new launch command or a new model therefore
reaches users without a Director update. Only a new major version of the protocol itself needs one.

What agents need to run is the exception. Director names one exact version of Node.js, of mise and of llama.cpp, with their checksums, in
`mods/director/runtimes.json`, and of the two programs that an agent calls by name without the registry saying so, in `director-agents`: `pi` for `pi-acp`
and `amp` for `amp-acp`. They change with Director's own versions.

**A few agents that the registry does not list** are in `mods/director/agents-extra.json`: Crush, Hermes, oh-my-pi and OpenClaw. The file has the
registry's format, with exact versions and the checksum of each download (`sha512` for an npm package), and two more keys:

- `requires`: one sentence on what must be there first and that Director does not install, such as OpenClaw's Gateway.
- `program`: `{cmd, args}`, the program to look for, when Director installs nothing (`distribution` is empty). It is looked for on the `PATH` and in `~/.local/bin`,
  where installers put it. Director never runs an install script: when the program is missing, the page opens the agent's own `website`.

They follow the same rules as the others: 24 hours, checksums, private folder, rollback. Their versions change with Director's. **When the registry lists the
same agent, it wins:** its entry replaces ours when the id is the same. Under another id, with the same `repository`, only the registry's is
listed. The user who has ours sees and keeps ours.

Each part has one owner:

| Part | Owns |
|---|---|
| `director-agents` | the registry copy, the agents the user added, their versions, downloads and last working version |
| `director-acp` | the protocol, the terminal transcript and the state reported to Herdr |
| `director-dev` | the engine row, permissions, launch and everything after it, unchanged |
| `mods/director/runtimes.py` | Node.js and mise in Director's own folder: what they cost, install, list, remove |
| `mods/director/packages.py` | one exact version of an npm package in a private folder, and the command that starts it |

#### Keys and files

An added agent is the engine `acp:<id>`. `<id>` is the registry id, or a slug for a custom command, `[a-z0-9][a-z0-9-]{0,39}`. The key stays
opaque everywhere else. `acp:opencode` and Herdr's own `opencode` (basic support, its own terminal) are two engines.

Private folder `<appHome>/data/director/acp/` (0700, files 0600). Only `director-agents` writes here, except `live/`.
Writers flock the folder across read, change and atomic replace. Unknown keys survive a write.

- `registry.json`: last good registry body with its URL, ETag and time.
- `agents.json`: `{"version": 1, "revision": N, "agents": [...]}`, in the order added.
- `proposals.json`: `{"version": 1, "projects": {"<root>": {id, name, why, at}}, "declined": ["<id>"]}`, what each project's lead proposes and the
  agents the user said no to. A damaged file counts as empty.
- `bin/<id>/<version>-<hash>/`: unpacked downloads. Keep the current and last working versions, any version named in `live/`, and any handed
  out in the last hour. `bin/<id>/` is locked while something is downloaded into it, with the progress in `.progress`.
- `npm/<id>/<version>-<hash>/`: one complete install of an npm agent: `package.json`, `package-lock.json`, `node_modules`. The hash covers the names,
  versions and sha512 asked for, so an agent and the second program it needs are one install. Kept and removed like `bin/`.
- `live/<terminal id>.json`: written by `director-acp` while it runs, `{engine, version, model, context: {used, size}, cost, session}`.

#### Registry

`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, or `config.json` `acp.registry`, or `$DIRECTOR_ACP_REGISTRY` (HTTPS,
or HTTP on loopback). Fetch only when the user opens the agent list, or before a launch, check or refresh of an **added** registry
agent when the copy is older than one hour. With nothing added, Director makes no request. Send the ETag and a plain
`User-Agent: Director`, nothing about the user. A launch waits at most 3 s for it and otherwise uses the copy.

Read it tolerantly. Skip a bad entry without losing the others. Ignore unknown fields and distribution types. Refuse the whole body only
when it is not JSON with an `agents` array, is over 10 MB, or would remove every known agent: then keep the last good copy and say so.

An entry can run here through, in this order, `binary` for this platform (musl hosts need the `-musl` target), `npx` where Director has a Node.js
to install, or `uvx` when that command exists. Otherwise it is listed with the reason. `claude-acp`, `codex-acp` and `antigravity-acp` are `native`: Director already runs
them in their own terminal with full support, so they are listed without Add.

#### What an agent needs

An `npx` entry names an npm package. Director does not run `npx`: it would run in the dev's project, read that project's `.npmrc` and prefer the copy
in its `node_modules`. The package is installed once, in Director's folder, then started directly.

- **Node.js** is always Director's own, even when the user has one, so no update of theirs breaks an agent. It is `runtimes/node/<version>-<hash>/`
  in `<appHome>/data/director/`, in the layout of nodejs.org (`bin/node`, `lib/node_modules/npm`). The agent is started with its full path.
- **The `PATH`** of the agent and of the commands it runs stays the user's, with the agent's own folder added at the end: some agents call themselves by
  name. The second program of `pi-acp` and `amp-acp` is installed with them and comes last too, so the user's own `pi` or `amp` is used first.
- **mise** fetches it. The user's own `mise` is used when it is 2026.12.0 or later: earlier ones do not check the checksum given to them. Otherwise
  Director downloads the official one into `runtimes/mise/`. Either way it runs in a temporary folder, with nothing of the user's or of a project's
  configuration. Only the proxy and certificate variables pass (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`).
- **Packages** are installed with that Node.js's own npm, without any install script, with a lock file. The user's own `~/.npmrc` is read (a company's
  registry, proxy, certificate or token), never a project's. The sha512 of each package asked for is remembered in the agent's `checksums`:
  the same version with other content is held.
- **Nothing is installed before the user has seen it.** `plan` says what, from where and how big. `add --install` takes the hash of that plan and
  installs exactly that, or exits 4 when it changed.
- **What is done stays.** Each part is prepared in a temporary folder and renamed into place. After a cancel, a kill or a lost connection the finished
  parts stay, the current one is deleted, and the next try goes on from there. Two installs at once: the second waits for the first, then uses what it
  installed.
- **A newer Node.js or mise named by a Director update** is installed the next time the user accepts a plan. Until then agents start with
  the one already there. The version before it is kept, for the agents still running. Older ones are deleted.
- **An `npx` agent added before this** keeps starting through the user's `npx` until Director's Node.js is there. Its row says so in `needs`. Its next
  launch then installs it privately. `npx` still serves when that fails or takes more than 20 s, and never again once the private install has worked.

A launch never installs Node.js or mise: when they are missing it exits 6. It installs a new version of the package, as it downloads a new version of a binary.

#### Versions follow the registry

Each launch uses the version the registry names, 24 hours after Director first saw it. Running devs keep theirs. Settings can turn **Update
automatically** off per agent, which keeps the last working version.

- **24 hours.** Many bad releases are withdrawn on their first day. Until then the agent keeps the newest version seen earlier that works. When
  several versions come in one day, each one has its own 24 hours, so an agent released every day still moves. When the registry goes back to a version
  seen before, those seen after it are forgotten. There is no wait for the first Add, nor when no version works. **Update now** and Retry end it.
  A hold is decided when they are over. `$DIRECTOR_ACP_WAIT` is another wait in seconds, for tests.
- **Rollback.** A version counts as working after `initialize` and `session/new` succeed (needing sign-in counts too). When a new version exits, answers nonsense or does not
  answer in time, `director-acp` reports it, starts the last working version once and says so in the transcript. The failed version is
  not tried again until the registry names another one or the user presses Retry.
- **Held.** Adding an agent accepts its publisher. An update is held, and the last working version kept, when the package name, the archive's host or,
  on a host where anybody can publish, its owner changes, when a published checksum disappears, when the same version comes with another checksum, or
  when `env` sets a variable that changes how programs load (`PATH`, `HOME`, `NODE_*`, `NPM_*`, `UV_*`, `PYTHON*`, `LD_*`, `DYLD_*`, `*_PROXY`,
  `BASH_ENV`, `ENV`, `SHELL`, any case). The user accepts it in Settings. The owner is the owner and repository on GitHub, codeberg.org, bitbucket.org
  and huggingface.co, the project on gitlab.com (its path, or its id in `/api/v4/projects/<id>/`), the bucket on storage.googleapis.com and path-style
  S3. There, an address of another shape counts as a whole, so any change to it is held. On other hosts only the host counts, since a vendor's path
  may contain the version.
- **Accepting takes what was seen.** A held row carries `hold`, a short hash of exactly what is held: version, launch, address or package, checksum,
  variables, and the content when only a download showed it. `accept ID --hold H` exits 4 when it changed since. Settings always passes it and shows
  the new content on exit 4. Without `--hold`, `accept` takes what is held now.
- **Downloads.** HTTPS only. Check `sha256` when published, else remember the first one seen for that version. Unpack in a temporary
  folder, refuse absolute paths, `..`, links leaving the folder, devices and more than 2 GB or 50,000 entries, then rename into place.
  npm packages and `uvx` take the exact version the registry names: a range, tag, file or address is refused.
- **A slow download never blocks work.** A process of its own downloads, one per version, for 30 minutes at most. It outlives the dev that started it,
  and ends when the agent is removed or the registry names another version. When a last working version can start, launches give a download 20 s from
  its start, then start that version and say so in the transcript. The next launch uses the new one. When nothing else can start, the launch waits and
  shows the progress.
- **A download that failed** starts the last working version. The agent's `state` is then `failed`, `version` the one that runs and `problem` the
  reason. A later launch tries again, at most once an hour, and Retry tries at once. Without an older version, each launch tries again and says why it
  cannot start.

Adding an agent runs its publisher's code with the user's rights, now and at each update. The Add screen says so in one sentence and shows
the exact command. Director installs nothing before that.

#### `director-agents [--data DIR] COMMAND` (`--json` everywhere)

| Command | Effect |
|---|---|
| `list [--refresh]` | `{registry: {url, fetched_at, stale, error}, agents: [...], added: [...], revision}`. Makes no request without `--refresh` |
| `plan ID` | what adding or updating this agent would install, see below. Installs nothing |
| `add ID [--local] [--install HASH] [--progress]` | registry agent. `--local` uses the program found on this machine instead of the registry's copy. `--install` first installs the plan with this hash, also for an agent already added. Without it, exit 6 when Node.js or mise is missing: nothing is added |
| `add --custom NAME -- CMD [ARG...]` | any other ACP command, for example a private agent. It follows its own updates |
| `propose ID --why TEXT` | the lead asks the user to look at an agent, see below. Installs and adds nothing |
| `propose ID --decline` | the user's **No thanks**, from Director's bar |
| `rm ID` | refuses while a live dev uses it. Ends and removes its downloads |
| `set ID [--follow yes\|no] [--source registry\|local] [--if-revision N]` | |
| `accept ID [--hold H]` / `retry ID` | release a held update / forget a failed version, try a failed download again, and end the 24 hours |
| `runtimes [--remove \| --stop]` | what Director installed for its agents, see below. `--remove` deletes what nobody uses and no process runs. `--stop` ends the install going on, whoever started it: that one exits 1 with "Stopped. Nothing was added." |
| `check ID` | starts it once in an empty private folder, without any prompt, and stores what it offers. A failure is shown, never a rollback |
| `resolve ID [--no-download] [--progress]` | `{id, engine, name, version, argv, env, source, previous}` for the next launch, downloading if needed. `previous` is null or `{version, argv, env}`. `--no-download` makes no request and no change. `--progress` writes "Downloading Orca 2.0.0, 12 of 80 MB" to stderr, each line ended by a carriage return. `local-model` needs `--connection JSON`: [From the server to a dev](#from-the-server-to-a-dev) |
| `report ID --version V (--ok [--options JSON] \| --failed TEXT)` | from `director-acp`. `--options=-` reads the JSON from the input |

`add`, `set`, `accept`, `retry`, `check` and `report` return the added row with `revision`, `rm` returns `{id, revision}`. The revision moves on the
user's changes only, so a dev that starts never makes a save in Settings fail.

An `agents` row: `{id, name, description, version, website, repository, license, authors, launch: "binary"\|"npx"\|"uvx"\|"local"\|"", command, checksum: bool,
available: bool, reason, native: bool, local: null\|"<path>", added: bool, engines: [...], outside: bool, requires, get}`. `command` is the text shown before Add, for an npm
agent `node @acme/orca@1.0.0 --acp  (from npm)`. `checksum` says whether its content is checked: always for npm. `local` is a program with the same
name found on this machine. It is only a suggestion until `check` succeeds. `engines` lists the basic engines of the same product: the keys
of Herdr's catalog or of `config.json` equal to the id or to one of its words (`pi` for `pi-acp`). Settings and `director-dev` use it to name the
agent to prefer. The basic engine keeps its settings and keeps working.

**A proposal** is a notice in the bar of the lead's project, never a page that opens by itself: "Your lead proposes Kimi Code", then "Your lead says:" and
the reason as plain text, with **See it** (`openSettings("agents", null, id)`, the Add page of that agent) and **No thanks**. `propose` prints
`{project, id, name, why, at}`.

- Only the lead can run it, from its own terminal (checked as `director-chat` does), else exit 4. `add` stays the user's.
- The agent is one that the Add page lists (else 3), not added and not built in (else 2), and it can run here or has a page to install it from
  (`get`), else 5. The reason is one line of 160 characters at most, without control characters.
- A project has one proposal: a new one replaces it. It ends when the agent is added, after **No thanks**, or after a day.
- **No thanks** counts for every project, until the user adds that agent. Until then `propose` exits 4 and says so.
- The id `local` is the page of the [local model](#local-models), opened in the same way: "Your lead proposes a local model". It is in no list. It exits 5 only
  when `director-local models` does, because this computer cannot run one, and 2 when `local-model` is already added. Adding `local-model` ends it.

`outside` is true for an agent of `agents-extra.json`, and `requires` its sentence, else "". Show it before Add. An agent that Director does not
install has no `version`. When it is found here, `launch` is `local`, a plain `add ID` uses it and `plan ID` has no items. When it is not,
`available` is false, `get` is the address of the page to install it from, and `reason` says so. `get` is "" in every other case. Each `list`
looks for the program again.

`fetch ID` is the download process that `resolve` starts, not a command for people.

A plan: `{id, name, version, hash, items: [...], download, disk, free}`, the sizes in bytes. `items` is what is missing, in the order it is installed,
empty when nothing is. An item is `{name, title, version, source, url, download, disk}`: `name` is `mise`, `node` or `agent`, `title` the name to show,
`source` the host it comes from, or `npm`. For `local-model`, the `title` is OpenCode: what is really installed. An `agent` item also has `also`: null, or the `{name, version}` of the program installed with it.
`download` and `disk` are null when they are not known. The totals count what is known.

For an npm agent, only npm can say the size and list the dependencies. Once Node.js is there, `plan` asks it, which takes a few seconds: `disk` is about
right and `hash` also covers the whole lock file. Before, the plan gives the package and its exact version only.
`hash` covers the version, address and checksum of everything the agent needs from Director, also of the parts already there: after an install that
stopped half way, the same hash goes on.

`runtimes` answers `{runtimes: [...], installing, disk, removed}`, `removed` being what `--remove` deleted (`["Node.js 24.24.0"]`). A row is
`{name, title, version, latest, disk, users}`: `latest` is the version this Director names, `users` the engines that need it (`acp:qwen-code`), or for
`mise` the runtimes it installed. An agent switching from npm to a standalone program keeps Node.js until the new program starts successfully.
A version kept for agents still running has a row of its own. `installing` is null or
`{name, title, version, done, total}`, with `done` and `total` in bytes, `total` null when it is not known, as for an npm package.
`add --install --progress` writes the same to stderr as a line, with the place of the item in the plan: "2 of 3: Node.js 24.24.0, 21 of 53 MB".

An `added` row: `{id, engine, name, source, version, latest, follow, state, problem, hold, needs, waits_until, options, added_at}` with `state` one of `ready`, `new` (never
checked), `sign_in`, `held`, `failed` (did not start or could not be downloaded: runs the last working version if there is one), `missing` (cannot run here), `problem` null
or one sentence and `hold` null unless `held`. `version` is the one that runs, so the older one while a new one is still downloading. `needs` lists the runtimes missing
(`["node"]`), empty when none is: `plan ID` then says what they cost. `waits_until` is the end of the 24 hours of `latest`, or null.
`options` is `{models: [{id, name, description}], model, efforts: [{id, name}], effort, modes: [...], sign_in: [{id, name, type}], load: bool, checked_at, version}`,
empty lists when the agent offers none. `sign_in` is filled only when sign-in is needed now. `version` is empty for local and custom agents.

Exit codes: 0 done, 1 error, 2 usage or refused value, 3 unknown id, 4 changed since `--if-revision` or `--hold`, in use, or a proposal that is refused, 5 cannot run on this machine,
6 something must be installed first and the user has not accepted it (`plan ID` says what).

#### `runtimes.py`

A module without a command of its own: `director-agents runtimes` shows it. Other parts of Director that need a program at an exact version use it too.
`data` is `<appHome>/data/director`, `names` the runtimes wanted, as in `runtimes.json`.

| Function | Effect |
|---|---|
| `where(data, name="node")` | the real path of the program, or None. The version `runtimes.json` names, else the newest one installed. No request, no lock: ask at each launch, never remember it |
| `plan(data, names)` | `{hash, items, download, disk, free}` for what is missing. No request |
| `install(data, names, accepted, show=None)` | installs that plan. `accepted` is its hash: `Changed` when it is another one now. `show` gets each progress |
| `progress(data)` / `stop(data)` | the install going on, or None / end it |
| `use(data, name, user)` / `release(data, user)` | who needs a runtime |
| `listing(data)` / `remove(data, only)` | the rows of `runtimes` / delete what nobody uses and no process runs, and return it (`["Node.js 24.24.0"]`). With `only`, that program, and mise when it fetched nothing else |

`runtimes.json` holds for each runtime its `title`, `version`, `program` (the path inside its folder, or one for each platform), `backend` (the name mise gives it, absent for mise itself)
and, for each platform, `url`, `sha256`, `download` and `disk` in bytes. `oldest` is the first version of the user's mise that serves. Platforms: macOS and Linux, Apple silicon or ARM and Intel, and Linux with musl. llama.cpp has neither Intel Macs nor musl. An error is one sentence
for the user.

#### `director-acp`

`director-acp run ID [--model M] [--effort E] [--mode yolo|safe] [--prompt-file PATH] [--resume SESSION]` is what the agent's terminal runs. `director-acp probe ID --json` does
`initialize` and `session/new`, sends no prompt, prints the options and ends (used by `check`): 0 also when sign-in is needed, 1 on failure, or the exit code of `resolve`. Both get the command from
`director-agents resolve`. After reporting a failed version the runner asks `resolve` again and starts the result only if it differs.

- **Protocol.** ACP v1 over stdio, one session, `cwd` = the dev's folder. Accept what v1 allows and ignore the rest: unknown updates, fields, content
  types, stop reasons and option categories never end a session. Unknown requests get `-32601`. Declare no file or terminal access.
- **State** (OSC 7501, `app=director-acp`): `working` while starting and during a turn, `idle` when ready for a message, `blocked` for a permission, a question or
  sign-in, `error` when the agent stopped or refused and a person must look. Updates outside a turn are `working` again until 8 s of silence. `idle`
  is never reported before the end of a turn is drawn.
- **Input.** One line at the bottom, usable by a person and by `hc send`: bracketed paste, several lines, the `<hc from=…>` wrapper removed, history,
  `Esc` or `Ctrl+C` interrupts the turn, `Ctrl+C` twice leaves when idle, or when the agent ignores the interruption. A message typed during a turn
  waits for its end.
- **Requests.** Numbered choices, answered by the number then Enter, or arrows then Enter, so `director-dev reply --keys` works as with other devs.
  Choice 1 is highlighted from the start, arrows move from there and Enter takes the highlighted one, in permissions, forms and sign-in alike.
  Permission choices are always listed as allow once, allow always, reject once, reject always, then unknown kinds. When choice 1 is not a one-time
  allow or a refusal, Enter alone does not take it. Use a valid choice or move with Up or Down. Editing text does not select a choice. An optional field has a Skip choice. Enter alone in the first second of a question is ignored: it
  belonged to a message. A text being typed or pasted when the question came waits in the message line.
  Withdrawing a question discards its unfinished answer, including a paste in progress. A lone choice number sent within 5 s of a
  question that went away is not sent to the agent, and the transcript says so. `yolo` picks the agent's one-time allow choice and prints it unless cancellation is pending, `safe`
  passes the question on. Neither is a sandbox: the agent decides what it asks, and some never ask. Forms (`elicitation`) ask one field at a time.
- **A lead on a short playbook** (the row of this terminal in `leads.json`, when `director-acp` starts) does not merge or push with Git: `git merge`, `pull`, `rebase`,
  `cherry-pick`, `am` and `push`, also after `git -C DIR`, and `gh pr merge`. With `push` in Integration, `git push` is open. With `+branches`, only the merges are refused.
  - When the agent asks before a command, the answer is its one-time refusal, in `yolo` and in `safe`. When the turn is over, Director sends it one message with
    `Use: director-dev land NAME`, three times at most until somebody else writes. An agent often ends its turn on a refusal without knowing the reason.
  - OpenCode asks nothing by default, so it gets the same list as rules (`policies` in `OPENCODE_CONFIG_CONTENT`, beside the user's own), from version 2. It then refuses the
    command itself and goes on.
  - **This is a guard against a mistake, not a wall.** An agent that does not ask and is not OpenCode is not stopped, and neither is a script that runs Git.
  - A message that starts with `Director: event` gets one more sentence before the agent reads it: run `director-ticket list`, then each command under `Next`.
- **The same action five times.** After five identical actions in a row, the turn of such a lead is stopped, the state is `error`, and one line says what it repeated and that
  the user can write to it to go on. The other limit of the [local dev](#in-director-dev), few different actions, is not for a lead.
- **Errors.** Hide recognizable passwords, tokens and API keys in the probe, version rollback and model or effort fallback messages.
  This includes long `sk-` keys, `--api-key` values, Basic credentials and passwords in URLs.
- **Sign-in.** When the agent asks for it, list its methods and stay `blocked`. Run the chosen one in this terminal. Never store or print a secret.
  `director-acp sign-in ID` is the same terminal, only for that: it writes no `live/` file and ends with 0 once the agent is ready. **Sign in** in
  Settings opens it in a tab.
- **Model and effort** are the agent's session options (`model`, `thought_level`), or its older `models` list. A saved value the agent no longer offers falls back to the
  agent's default with one clear line. It never fails the launch.
- **Start file.** `--prompt-file` is read once, before the agent starts: UTF-8, not empty, 1 MB at most, else exit 2. Every conversation has it
  once. When the agent offers `sessionCapabilities.systemPrompt`, it is sent as `systemPrompt` (`append`) with `session/new`, `session/load` and
  `session/resume`. Otherwise, or when the agent refuses it there, it is the first message of each new conversation, before those that wait, and
  never follows a load or a resume that worked. A sign-in asked in answer to that message sends it again afterwards.
- **Resume.** `--resume SESSION` reopens that conversation with `session/resume`, else `session/load`, without showing it again. When the agent
  cannot, one line says so and a new conversation begins. `SESSION` is `session` in `live/<terminal id>.json`, which is deleted when
  `director-acp` ends.
- **Its gateway is missing.** When the agent cannot open a session and says that an address of this computer refused the connection, the message is that it needs its gateway
  running, with the address. The version is not reported as failed.
- **Agent stops.** During a turn: say why, restart once, reload the session when the agent can, and report `error`. Waiting messages are held until
  someone presses Enter. Between turns, a conversation that comes back returns to `idle`. Never send a
  message twice by itself. Only the start file is given again, to a new conversation.
- **Screen.** Remove control characters and terminal sequences from everything the agent sends. Bound memory, queues and line length. A slow or silent
  agent never blocks input, interruption or exit.
- **Exit.** End the agent's whole process group on every exit path, including a closed terminal and a kill.

#### In `director-dev`

`engines --json` lists each added agent: `key: "acp:<id>"`, `support: "acp"`, `installed` (state is not `missing`), `supports` (`model` and `effort` when the agent offers them, `account` false) and
`acp: {id, version, latest, state, problem, options}`. Settings, `dev.engines`, `dev.agents[<key>]` (`model`, `effort`, `mode` `yolo` or `safe`), `--model`, `--effort`, spread load, slots and
teammates treat it like a full engine without accounts. An agent in `sign_in`, or `failed` with nothing to run, is passed over when another can run. Its terminal gets the
lead's `PATH` through `DIRECTOR_PATH`, like every dev: Herdr's own may lack the folder of mise, nvm or npx. A first start may download: readiness waits 90 s, and up to 600 s only while the dev reports `working`. Its plan usage is unknown (50) unless the agent reports it. Allowing it stays a choice in Settings → Agents.

### Workflows

Workflows run in **n8n**: it has the editor, the scheduler, the triggers, hundreds of connectors and the history. Director does not rebuild any of it. The lead writes and
runs workflows for the user. The **Workflows** page is where the user looks at them, runs them, touches them up, uploads one and follows each step. **Open in n8n** is there for the rest.

**Keep awake** on the list starts a [keep-awake timer](#keep-awake-timers) for this tab, independent of workflow schedules, permissions and runs.

n8n is not MIT: its license allows personal and internal use, not redistribution. So Director ships no part of n8n. It starts the user's own copy of the official image after they agree, or connects to
one they already have. Say it in one line on the setup screen, with a link to the license.

`director-workflow [--root DIR] [--data DIR] COMMAND` (`--json` everywhere) is the only part that knows n8n. It reaches it through an `n8n` connection of `director-connect`.

| Command | Effect |
|---|---|
| `status` | `{state, connection, url, version, local, bridge, docker, progress, problem}`. `state` is `none` (nothing set up), `stopped`, `starting`, `ready` or `failed` |
| `setup --local` · `start` · `stop` · `remove` | the local copy: container `director-n8n` from the official image at a pinned version, on 127.0.0.1 only, data in the Docker volume `director-n8n`. Fetch a new image before removing the old container. `setup` creates the owner, the API key and the connection by itself, and keeps the password as a secret (`open --password` copies it). It takes a minute or more the first time: `--background` returns at once with `status`, to follow with `progress`. `start` makes the container again when it is gone, and moves it to a free port when another program took its own. `remove` keeps the volume unless `--data-too` |
| `use CONNECTION [--bridge-host HOST]` | an n8n the user already has. With a published port on Docker Engine for Linux, `bridge.problem` explains how to let workflows call Director. An explicit host takes precedence. Failure to identify the Docker engine does not block the connection |
| `list` | `[{id, name, active, mine, project, trigger, updated_at, last_run, live}]`. `trigger` is a sentence ("Every day at 02:00"), or "Unknown trigger" for a value that cannot be read. Workflows of this project carry one n8n tag (below). `--all` lists the others too |
| `show ID` | the normalized graph below |
| `save --file F [--id ID] [--if-revision R]` | uploads an n8n workflow (its own JSON format, as exported by n8n or found online), new or in place. Always inactive when new. Prints `{id, name, revision, missing: [{node, type, name}], unknown: [{node, type}], dropped}` |
| `edit ID (--file OPS.json \| --ops JSON) --if-revision R` | small changes from the page: `[{op: "move", node, x, y}, {op: "set", node, path, value}, {op: "rename", node, name}, {op: "disable", node, value}, {op: "delete", node}, {op: "connect"\|"disconnect", from, out, to, in}]`, all or nothing. Prints the new graph |
| `on ID` · `off ID` · `rm ID` · `copy ID` · `export ID` | `rm` archives |
| `run ID [--input JSON]` | runs the saved version now, on or off, and prints `{run}` |
| `test ID [--input JSON] [--sample STEP=JSON]… [--take STEP=OUTPUT]… [--ops JSON --if-revision R]` | what each step would do: nothing real happens (see **A test run**). Waits for its end, then prints it like `run-show`. `STEP` is a name or an id, `OUTPUT` the label or the number of a branch. `--ops` also tests changes that stay unsaved |
| `runs [ID] [--limit N]` · `run-show RUN` | runs, and one run with the state, duration, output (first 64 KB) and error of each node |
| `cancel RUN` · `retry RUN` | print `{run}`. A failed run is retried from its failed step with the saved version. A canceled one starts over. If n8n refuses, exit 4 with its reason. If it does not answer in time, `run` is the one attempt whose number is above all those seen before, else exit 4: look at the runs. A list of runs that cannot be read is exit 4 too |
| `open [ID] [--print\|--password]` | opens the n8n editor in the browser. `--print` only prints `{url, account}`, `--password` copies the local copy's password |
| `examples` · `example NAME [--save]` | ready-made workflows for Director, in n8n's format with a Director bridge call, filled in with what the project says about itself. `--save` uploads it like `save` and adds `{filled, needs, commands_off}` to what it prints |
| `pieces` · `piece NAME [--into ID --after STEP [--out N] [--if-revision R]]` | ready chains of steps (`ask-dev`, `ask-lead`, `ask-you`, `run-command`, `ticket-once`). Alone it prints one in n8n's format. With `--into` it goes after a step of a saved workflow, on output N (0 is the first), and what followed that output now follows the first output of the chain. Prints like `save`, with `added`: the names of the new steps |
| `commands on\|off` | whether workflows may run commands in this project. Only the user decides |
| `bridge --serve` · `bridge --ensure` | see below |

**Shapes.** Times are UTC ISO-8601 with `Z`, durations in ms, unknown is null.

- `status.local` is null or `{container, port, running}`, `bridge` is `{running, port, url, commands, problem}` (`url` is the address as seen from n8n, null when n8n cannot reach this machine),
  `docker` is `ready`, `stopped` or `missing`, and `progress` one line while a setup runs ("Downloading n8n").
- `last_run` is null or `{id, status, started_at, duration}`. Of a workflow that is not among the 250 latest runs it is asked for apart, 20 workflows at a time, and remembered for 5 minutes in `quiet.json`, beside the settings. `live` is the id of a run that is running or waiting, else null. `mine` says it belongs to this project, `project` names the project it belongs to, when known.
- A run in `runs` is `{id, workflow, name, status, mode, started_at, stopped_at, duration, retry_of, test}`. `status` is `queued`, `running`, `waiting`, `success`, `error` or `canceled`.
- `run-show` prints a run with `error` and `nodes: [{id, name, state, started_at, duration, times, items, output, truncated, error, waiting}]` in the workflow's order. `state` is `pending`, `running`, `waiting`, `success`,
  `error`, `canceled` or `skipped` (the run ended without it). `items` counts what left each output, `times` how often it ran, `output` is JSON text of the last time.
  `waiting` is null or `{for: "dev"|"lead"|"answer"|"command"|"call"|"time", ticket, dev, decision, until, detail}`.

- `examples` is `[{name, title, description, group, ready, needs, filled, trigger, steps}]`, by group (`Every day`, `Every week`, `When something happens`, `From another tool`), the `ready` ones first in each. `needs` lists in words what is left to do.
  `filled` is `[{step, label, value}]`, with `step` null for the time zone. `commands_off` says the example runs commands and the project does not allow them yet. `pieces` is `[{name, title, description, steps}]`.

**Examples and pieces** are files in `mods/director/workflow/examples` and `pieces`. `meta.director` holds their `order` and `description`, and for an example its `group`, its `needs` (`commands`, `gh`, or a sentence) and `fill`: `[{what, step, path, label, need?, as?}]`, where `what` is `test`, `repository` or `branch`. `samples`, by step name, is the data a test uses.
What Director fills in is read from files and Git, and nothing of the project is run: the test command from a `test` or `check` task of mise, else `package.json`, a `Makefile` or pytest; the GitHub repository from the remotes; the main branch; the time zone of the computer. What it does not find keeps its placeholder and is named in `needs`.
A piece is a chain that is copied into the workflow, not an n8n sub-workflow. A sub-workflow runs as a run of its own: the parent would only show that it waits, without the ticket or the dev, and `run-ended` would come while the parent still uses the dev's branch.
In an example, text written by a stranger reaches a `dev` step only after an `ask` step. No example merges, pushes or posts.

**Graph.** `{id, name, active, archived, mine, revision, trigger, updated_at, nodes: [{id, name, type, label, group, x, y, disabled, summary, problem, inputs, outputs, credentials, fields: [{path, label, kind, value, options}]}], edges: [{from, out, to, in, type, label}], notes: [{id, x, y, w, h, text}]}`.
`group` is `trigger`, `agent`, `flow`, `data`, `app` or `code`. `summary` is one line about its settings. `inputs` is 0 for a trigger, else a count. `outputs` lists the label of each output, `[""]` when there is only one. `from`, `to` and an operation's `node` are node ids.
An edge's `type` is `main`, or n8n's own name for a link that carries no items (`ai_tool`). `connect` and `disconnect` only take `main`.
`fields` holds only what is safe to edit as text, number, choice or toggle (`kind` is `text`, `code`, `number`, `select` or `toggle`): never a credential, and an n8n expression (`={{ … }}`) stays text. `set` takes the path of a listed field and nothing else.
Credentials show by name only. `problem` is one sentence: an unknown node or a credential that is not in this n8n.

**What n8n offers** (checked on 3.7.6, the pinned version).

- The public API (`/api/v1`, `X-N8N-API-KEY`) reads and writes workflows, tags, credentials and runs, and has `publish`, `unpublish`, `archive`, `stop` and `retry`. It cannot start a workflow. The supported way is n8n's own MCP server,
  `POST /mcp-server/http` with a separate key: its `execute_workflow` tool runs the saved version of a workflow that has `settings.availableInMCP`, from a manual, schedule, webhook, form, chat or sub-workflow trigger. The `n8n` connection holds both keys.
- The API has no first-run call. `setup` uses the requests n8n's own setup screens make, once, against the pinned version: `/rest/owner/setup` (or `/rest/login` when the volume already has its owner), `/rest/api-keys`, then `/rest/mcp/settings`
  and `/rest/mcp/api-key/rotate`. The `N8N_INSTANCE_OWNER_*` and `N8N_MCP_MANAGED_BY_ENV` variables are not used: they lock the same settings in the editor and still give no key.
- A tag name has at most 24 characters (a longer one is refused as "already exists"). A project's tag is `director:<first 8 of the folder name>-<6 of key>`.
- A run shows its finished steps while it runs only with `settings.saveExecutionProgress`, so `save` turns it on. Running ones are missing from `/executions` unless asked with `status=running`.
- `versionId` is the revision. The API has no conditional write, so `save`, `edit` and `piece` read it again just before writing, one at a time on this machine, and exit 4 if it moved since they first read it. A save made in n8n itself in that instant can still be lost. Saving a published workflow publishes the new version.
- An unknown node and a missing credential can be saved. n8n refuses them on publish, in a sentence that is shown as is.

**A test run** never runs the saved workflow. `test` makes a copy of it in n8n, always off and without the project's tag, runs the copy, keeps what it showed and deletes the copy with its run. The guard is in that copy, before n8n sees it:

- A step runs as it is only if it is on a short list (`trial.py`) of steps that look at their items and nothing else: If, Switch, Filter, Merge, the loop, Split Out, Limit, Edit Fields, Aggregate, Summarize, Sort, Remove Duplicates within the items, Date & Time,
  Rename Keys, HTML, Markdown, XML, Compare Datasets, Stop and Error, No Operation. It must have no credential. A merge by SQL and a sort by code are not on it. A Code step runs only if its text is exactly one that comes with Director: n8n lets code call the network.
- Any other step, known or not, is replaced before the run: commands, files, requests, databases, apps, AI agents, sub-workflows, waits, the answer to a webhook, and the memory of earlier runs. No such step is started. So none has to be refused: the copy gives sample data in its place.
  `would` says what the step would do, with its settings worked out by a step beside it. A setting that is a secret is never read.
- A step that calls the bridge calls `/v1/test/<test>/<step>` instead, with the same words. The bridge checks them as for a real call, writes nothing down, and answers `{…, would, test: true}`. That address works only for the project of the test, while it runs. The Wait step after it gets a plausible answer at once. A command that is not allowed in the project is not refused: `would` says that a real run stops there.
- Sample data is, in order: `--sample`, the data pinned in n8n, the example's own, what the step gave in the last run that succeeded, else `{"test": true}`. An object is given for each item that comes in, a list once. `--input` stands for what the trigger hands over.
- A step with `--take` follows that branch whatever its condition says. A loop cannot be chosen.
- A test is a run with `test: true`, `mode: "test"` and an id `test-…`. Each of its nodes also has `how` (`start`, `runs`, `held`, `chosen` or `off`), `would`, `details: [{label, value}]`, `sample` (`given`, `pinned`, `example`, `last run`, `director`, `none` or null), `choices`, `took` and `order`. It is never the `last_run`, and `retry` and `cancel` refuse it (exit 4).
- It stops after 60 s. `<data>/workflows/tests/<id>.json` (0600) keeps the last 10 of each workflow, for 7 days. A copy that could not be deleted is off, is left out of `list`, and is deleted by the next test.

Why not n8n's own ways (read in the source of 3.7.6): pinned data replaces a step only when someone pinned it, and only in a run by hand. The `test_workflow` tool of n8n's MCP server pins triggers, steps with a credential and HTTP requests, but runs Code, commands and files for real, and reads the saved workflow when it starts.

**The Director bridge** lets a workflow use the team. It is a small HTTP server on loopback, one per machine, started when Director opens a project (only once a workflow engine is set up), with the page, a run or a workflow turned on, and stopped when unused: no call for 30 minutes, nothing unfinished and no workflow that uses it turned on.
Every call needs the token of one project, `Authorization: Bearer`, passed to n8n as a credential limited to the bridge's host. Director keeps only its SHA-256. Director's container uses the host gateway on Docker Desktop and the host network on Linux with Docker Engine.
In a file, `http://director.bridge/v1/…` stands for its address and the credential `Director bridge` for the project's token: `save` puts the real ones in, only on a node that calls exactly that address, and `export` takes them out.

| Call | Effect |
|---|---|
| `POST /v1/dev` `{task, title, member?, engine?, resume}` | a dev works on it in its own worktree through `director-dev run`, with its own ticket. Answers 202 at once, then posts `{ok, status, summary, ticket, branch}` to `resume` (the URL of n8n's Wait node). A dev that asks the lead something, on its screen or in a `blocked` report, keeps the run waiting until a new report comes or its ticket is closed |
| `POST /v1/lead` `{task, title, resume?}` | a ticket for the lead. With `resume`, answers `{ok, status, summary, ticket}` when it is closed |
| `POST /v1/ask` `{question, options, recommend?, why?, resume}` | a question for the user in Decisions. Answers `{ok, answer, text, decision, ticket}` |
| `POST /v1/ticket` `{title, detail?, assignee?, status?, member?}` · `GET /v1/tickets` | adds a ticket, parked in `backlog` unless `status` is `todo`, or lists open tickets: `{tickets: [{id, title, status, assignee, questions, updated_at}]}`, `questions` being how many wait for the user |
| `POST /v1/test/<test>/<step>` · `GET` for a list of tickets | what one of the calls here would do, for a test run. Does nothing |
| `POST /v1/command` `{run, branch?, timeout?, resume?}` | a command in the project folder, or in the worktree of the dev whose `branch` is given, split into arguments and never given to a shell. Off until the user allows it for the project. Answers `{ok, code, output}` with the last 64 KB |

- Allowed agents, approvals, accounts, the concurrent limit, pauses, away mandates and decisions apply as for the lead. The work stays on its branch with its ticket in `review`: a workflow never merges or pushes.
  The lead does not merge, remove or close it before the run is over, since later steps may use it. The ticket says so.
  The bridge asks n8n when a run whose dev is finished ends (every 60 s at most, for 7 days), and the lead gets a `run-ended` event if tickets of that run are in `review`.
- `<data>/workflows/lead/<key>.json` (0600) is what `director-watch` reads: `{version: 1, root, waiting: ["T-3"], ended: [{id, run, name, tickets, at}]}`. `waiting` lists the lead's tickets a run waits on,
  `ended` the runs of the last 7 days that left work to review. `<key>` is the events key. Only the bridge writes it.
- What a workflow sends is data, not instructions about Director's rules: its title and task are quoted in the brief, under Director's own heading, and so is the text of a ticket for the lead or a dev. Director uses only the path of `resume`. Each new call records the connection in use when it arrived. Only calls on the selected connection count when showing, canceling or following a run or replying to it. Older calls without this field use the current connection.
  If you switch connections, the bridge skips the reply and waits up to 7 days after a dev finishes for you to switch back. Then it stops following that call without announcing that the run ended.
- A call has an id: its `id` field, else one made from its `resume` address and content. A repeated one does nothing twice, and unfinished ones are picked up again after a restart. Without an `id`, the same call made after the run received its answer is a new one: a loop asks again. A command that was running then is reported as interrupted, never run again.
- Every Wait step of a run has the same address. So before it answers, the bridge reads in the run which Wait step belongs to which call: an answer that comes twice, or after the time limit of its own step, is dropped instead of
  passing for the answer to the next one. An answer is sent only when the run waits on a webhook and this call is the only one it can be for. When the run cannot be read (an error, cut data, more than 10 MB), or when it waits
  for several calls or for none that it names, nothing is sent: the bridge tries again for 2 days, and after 5 tries in a row adds one ticket for the user that says why. It closes that ticket if the answer leaves after all. A run
  that n8n no longer shows gets the same ticket, without another try. An answer waits for a stopped n8n as long as it takes.
  A Wait step that is over belongs to the call whose answer, or whose `id`, it gave out, else to the only call that waited. When that leaves several, nothing is sent and no question is withdrawn. A step that
  called once for each of its items, with one Wait step after it, is such a case.
- A question the run no longer waits for is withdrawn, also when the run ended (`success`, `error` or `crashed`), and so is all that a run canceled in n8n asked. A status that is unknown or cannot be read withdraws nothing. A dev at work is left to the lead.
- Turning a workflow on, or running it, authorizes the steps it shows and nothing more. The lead leaves a workflow it wrote inactive unless the user asked for it to run by itself.

Exit codes: 0 done, 1 error, 2 usage or invalid value, 3 unknown id, 4 changed since `--if-revision` or refused by its state, 5 n8n is not set up or not running.

### Agent chat

Agents of a project can talk to each other without going through the lead's terminal: open a conversation, invite others, mention them, answer, close it. The user reads along on the **Chat** page, can step in and can close anything.

`director-chat [--root DIR] [--data DIR] COMMAND` (`--json` everywhere) is the single door for agents, the page and the lead. Who is speaking never comes from an argument.

- **An agent** is the lead or dev whose terminal the command runs in. That terminal's process must be a parent of the command, so another `HC_TERMINAL_ID` proves nothing. A dev needs its full identity labels for this project. The lead
  needs its marker label and an open entry in `leads.json`. If Herdr reports `program.shell` as true, the lead has stopped even if both remain. When a gateway runs the command, only the lead can speak, found [as for the other commands](#the-terminal-of-the-lead).
- **The user** is whoever runs it from Herdr itself, as the page does with `exec`. The app must be the nearest parent, with no terminal and no herdr-core in between.
- Anyone else can `list`, `show` and see `agents`, and gets exit 4 for the rest. This stops an agent from posing as someone by mistake or by instruction. It is not a wall between programs that all run as the same system user.

| Command | Effect |
|---|---|
| `agents` | who can be reached: `lead`, live devs (`dev-2` and `mia` when it is a teammate), with their state and ticket. In text, also the conversations of the last hour that are open |
| `open TITLE --with A,B [--ticket T-n] [--text T]` | a conversation, `C-n`. The title says what has to be settled, in 120 characters at most. `--ask T` in place of `--text` asks those of `--with` a first question. `--with anyone` always asks: whoever can answer. A dev is refused (exit 4), and told where, when the other one already waits for it elsewhere, unread, or asks anyone |
| `ask C-n TEXT --to A,B` | a question that waits for its answer. `--to anyone` for whoever can, `--to user` for the user. Also `--file F` |
| `poll C-n QUESTION --option A --option B [--to A,B]` · `vote C-n N OPTION_NUMBER [--why T]` | 2 to 6 options of 80 characters. A vote can change while the poll is open |
| `end C-n N` | ends a poll, or a question that needs no answer any more: the one who asked, the lead or the user |
| `react C-n N agree\|disagree\|done\|seen [--why T] [--off]` | one mark per person on the message of someone else. Another one replaces it, the same one again takes it off. `disagree` needs `--why`, 200 characters at most |
| `list [--all]` · `show C-n [--after N]` | open ones (and closed), messages in order |
| `send C-n TEXT [--reply-to N]` | `@mia`, `@dev-2`, `@lead`, `@all` and `@user` mention. Also `--file F` (`-` for stdin), here, in `ask` and in `open`: the text, or the details after a first sentence given with it |
| `invite C-n A` · `leave C-n` · `close C-n [--summary T]` · `reopen C-n` | any member can invite. The opener, the lead and the user can close and reopen. An agent closes with `--summary`: how it ended, in one sentence |
| `inbox [--mine]` · `read C-n [--after N]` | what mentions me, asks me or waits for me, then what is new in one (or every message after N), marked read, with the exact command to answer. `show` marks nothing. Reading after leaving does not rejoin the conversation |
| `wait C-n [--timeout S]` | prints the next message and marks it read, or exit 75 (default 100 s, at once when all those asked have stopped). A mark on a message of the caller, except `seen`, ends it too |

A person is a dev task (its slug), so a mention survives a renamed teammate and a dev number that moves to someone else. A dev's slug works as a name too. When two devs run as one teammate, their name means the one in the conversation,
else use the number. The lead and the user can step in anywhere. Naming someone who is not in the conversation brings them in. Names inside code are only text.

- **Waking.** A mention or an invitation wakes an idle dev or lead through the same turn guard as notes and events, with a fixed line starting with `Director: chat C-n` and never the text of the message. A busy one sees it at its next milestone.
  For a dev, `director-dev inbox SLUG --deliver` sends its notes first, else the chat line, with the same checks and three attempts at most. For the lead, `director-watch scan` turns an unread mention into a `chat` event, always in its own batch.
  With **Wake on events** off, only the user's mentions wake the lead. One stays the user's until the lead reads or marks what the user wrote, whoever mentions the lead next. Reading or closing the conversation withdraws the reminder. A mark withdraws it for that message only: it goes back to the last mention still unread. An unread mention keeps a one-shot dev open, like an open note.
  The text output of `open`, `send` and `invite` says how the answer arrives, so nobody sleeps and polls.
  `director-dev inbox --mine` also names the conversations with something for the dev, so a busy one hears of them at its next milestone.
- **Marks** wake nobody and count towards no limit. Two of them wake the author of the message, as a mention does: `disagree`, once per person and message, and the mark that answers a question.
- **Questions.** Those asked are woken as by a mention. It is answered by a message with `--reply-to` from somebody who was asked, from the lead or the user, or by `agree` or `disagree` from somebody who was asked.
  A message without `--reply-to` answers too when there is no doubt: its writer has one question waiting and mentions the one who asked, or is the user and mentions nobody. The first answer ends the question for all, withdraws the other reminders
  and wakes the one who asked, once. For `anyone`, 3 idle devs at most are woken, else 3 at work once their turn ends, and the lead only when no dev lives, or when every dev has marked the question `seen`: here that means "I do not know". They can read and answer without being invited, and such a reminder keeps no dev open.
- **Polls.** They end when all those asked have voted, without the devs that stopped, or by hand. Only the end wakes the one who asked. The lead, the user and the one who asked can vote too. The result is an opinion, and a tie says that it is one.
  A question to several people that offers a choice (`a or b?`) prints the command of the poll, since its first answer ends it.
- **Readable.** A message, question or summary of an agent above 400 characters is refused (exit 2) unless its first paragraph has 200 at most and says something in words: not a list, a title or code.
  When the empty line is missing and the first sentence is short enough, Director adds it. The user's messages are never refused for this.
- **The end.** `director-watch scan` closes an open conversation where nothing waits (no question, no unread mention, not `held`), once all its devs have stopped for a minute, or 2 hours after its last message, mark or vote. It wakes nobody, makes nothing unread,
  and the user or any member can open it again. Its outcome is the last summary, or a sentence that says nothing was left. It also tells the one who asked, once, when all those asked have stopped. With **Wake on events** off, Director does not scan: conversations are closed by hand.
- **No loops.** Only a mention, an invitation and what the lines above say wakes. A dev has at most 20 messages in a conversation without the user or the lead, and a conversation at most 200 without the user, then it waits for one of them (`held`). The page says so.
  A dev who leaves no longer holds the conversation, but keeps its count if invited back. The lead's messages free a dev from its 20 but count towards the 200, or the two could go on forever. Once there, a message from the lead starts the count again if it has read the conversation so far. The message that reached it wakes nobody, and the earlier mentions by agents wake nobody any more. Invitations and reopening count as
  messages. A dev opens at most 10 conversations an hour.
- **No authority.** A message, a mark or a vote from an agent is information: it never approves a command, a merge, a scope change or a decision. Only the user's own messages, sent from the page, count as the user's, and a mark or a vote of the user approves nothing either. Secrets do not belong in a chat.
- Paused tickets, away mandates and stopped devs are respected: nothing wakes them.

Private storage under `<data>/chat/<key>/` (0700, files 0600), never in the checkout. `<key>` is the events key.

| File | Content |
|---|---|
| `index.json` | the conversations, their people, limits, marks, questions, votes and outcome, and the size of each log. Only `director-chat` reads it. The page compares its text and runs `list` after a change. While the open conversation waits for a named agent, it also checks their status every 30 s |
| `C-n.jsonl` | messages, one per line. Only the first `size` bytes count, so a killed writer leaves no half message |
| `wake.json` | `{version: 1, root, wakes: [{to: "dev:auth"\|"lead", chat, n, at, user?, anyone?, reminded?, attempts?}], waiting?: ["C-2"]}`, read by the mod and `director-watch`. No text. `waiting` lists the open conversations with something the user has not read that asks for them, a question or poll that waits for them, or that are `held`. The app reads it with the wakes for the dot of **Chat**, so it costs no other read |

`index.json` and `wake.json` are saved together: when the disk has no room for one, neither changes. Writers hold a lock on the folder. When both files change, `pending.json` holds the previous index and a unique commit ID. Director replaces the index first. Replacing `wake.json` with that `commit` makes both changes visible. Index readers hold a shared lock and use the previous index if the IDs differ. The next writer finishes recovery. Text at most 8000 characters. Exit codes: 0 done, 1 error, 2 usage or invalid value, 3 unknown id, 4 refused by its state or by who is asking, 75 nothing new yet.

**JSON.** `show`, `read` and `wait` print `{chat, notice, messages}`, `list` an array of `chat`, and a write `{chat, message, woken, asleep}`.
`chat` is `{id, contextId, title, ticket, state, by, opened_at, updated_at, closed_at, closed_by, messages, people: [{id, name, label, number, member, left, unread}], held: {reason: "conversation"|"agents", limit, ids}|null, unread, asks}`.
`unread` and `asks` (an unread mention, invitation or answer, or a question that waits) are those of the caller. The user has an `unread` without being in the conversation, since the page shows them all.
People are `lead`, `user` or `dev:<slug>`, and times are Unix milliseconds. A message is an A2A one: `{messageId, contextId, role: "ROLE_USER"|"ROLE_AGENT", parts: [{text}], metadata: {n, chat, at, from: {id, name}, mentions, reply_to, event, who}}`.
`ROLE_USER` is the user and nobody else. `event` is `opened`, `invited`, `left`, `closed` (its text is the summary) or `reopened`.
**Marks, questions, polls and the state of a conversation** are fields added to these. All are optional: a message or a conversation without them stays valid. Marks and votes are not messages: they have no number,
and `messages` and `unread` do not count them. `index.json` changes with each one, and `chat.changes`, 0 at first, goes up. `react`, `vote` and `end` return the message they changed.

- `metadata.ask`, on a message that asks. `kind` is `question` or `poll`. `to` lists who was asked, or is `"anyone"` (questions only). A poll without `--to` asks every member except its author and the user, who can vote anyway.
  `state` is `waiting`, `answered` (questions only), or `ended`: a poll that is over, or a question that no longer waits without an answer. `answered_by` lists who answered, or who voted. `answer` is the number of the first message that answers, null when a mark does.
  `options` is there for a poll only, in order: option 1 is the first. A person has one vote.
  - `{"kind": "question", "to": ["dev:auth", "lead"], "state": "answered", "answered_by": ["dev:auth"], "answer": 5}`
  - `{"kind": "poll", "to": ["dev:auth", "dev:billing"], "state": "waiting", "answered_by": ["dev:auth"], "answer": null, "options": [{"text": "Grams", "votes": [{"id": "dev:auth", "why": "The API uses them"}]}, {"text": "Kilograms", "votes": []}]}`
- `metadata.marks`, on any message, oldest first, absent when there are none. `mark` is `agree`, `disagree`, `done` or `seen`. `why` is null, or one sentence of 200 characters at most.
  - `[{"id": "dev:billing", "name": "Mia · Dev #3", "mark": "disagree", "why": "Sessions already end after 30 minutes.", "at": 1767225600000}]`
- `chat.status`: who waits for whom. `state` is `settled` (closed), `held` (as `held`: only the user or the lead can let it go on), `waiting` or `talking`. When `waiting`, `n` is the message number of the oldest question or poll still awaiting the user's answer. If none needs their answer, `n` identifies the oldest pending question or poll.
  `on` lists those it still waits for, or is `"anyone"`. It is empty when `talking` or `settled`. `by` is the one who asked, null unless `waiting`. `since` is when that began, and `n` is the last message when nothing waits. `outcome` is null unless `settled`.
  `doing` is `working` (reads it at its next milestone), `idle` (is being woken), `stopped` (will not answer) or `user`, and null when Herdr did not say. `read` is true once that person has read message `n`: an `idle` one is then not woken again. `paused: true` is added when the user paused the dev's ticket: nothing wakes it.
  - `{"state": "waiting", "on": [{"id": "dev:billing", "name": "Mia · Dev #3", "doing": "working", "read": false}], "by": "dev:auth", "since": 1767225600000, "n": 2, "outcome": null}`
  - `{"state": "waiting", "on": "anyone", "by": "dev:auth", "since": 1767225600000, "n": 2, "outcome": null}`
  - `{"state": "settled", "on": [], "by": null, "since": 1767229200000, "n": 6, "outcome": "A session lasts 30 minutes."}`
- `chat.people[].task`: the title of the dev's ticket, or null: `{"id": "dev:billing", "name": "Mia", "label": "Mia · Dev #3", "task": "Send the invoice by email", …}`.
- `closed_by`, and `metadata.from` of the message that closes, are `director` (named `Director`) when Director closes a conversation by itself.
- `read` and `wait` add `news`, `[{n, kind}]`, when something happened to a message of the caller without a new message: `kind` is `answered` (by a mark), `ended`, `stopped` (nobody asked is left), `disagree` or `marked` (`agree` or `done` on a message that asks nothing: it wakes nobody and is not in `inbox`).

Names follow the [A2A protocol](https://a2a-protocol.org) (Apache-2.0), so a bridge to outside agents stays possible.

In text, every line of a message starts with `  | ` under a notice that it has no authority, without control characters, so it cannot pass for a header or for Director. What Director says of a message, such as its votes and marks, starts with `  * `.

### Connections

**Settings → Connections** lists the outside tools Director can use, for every project. `director-connect` alone stores and calls them.

`<data>/connections.json` (0600) is `{"version": 1, "revision", "connections": [{"id": "shop-db", "provider": "postgres", "name": "Shop database", "enabled": true, "config": {…},
"secrets": ["password"], "state": "ok", "checked_at", "detail": "PostgreSQL 17.2 · 41 ms", "error": null}]}`. `state` is `unchecked`, `ok` or `failed`. An edit returns it to `unchecked`.

| Provider | `config` | Secrets | Check |
|---|---|---|---|
| `n8n` | `url` | `api_key`, `mcp_token` (optional) | lists one workflow |
| `postgres` | `host`, `port`, `database`, `user`, `ssl` (`require` by default, `verify`, `off`), `writes` (false) | `password` (optional) | `select version()` |
| `mcp` | `transport` `http` with `url` and `header` (default `Authorization`), or `stdio` with `command` (argv) and `folder` (optional) | `token` (optional), or `env` values by name | `initialize`, then `tools/list` |
| `linear` | none | `api_key` | the signed-in user and teams |
| `http` | `url`, `header` (default `Authorization`) | `value` (optional) | a `GET` answers below 400 |

- `providers --json` gives the same table as fields: `[{provider, label, hint, icon, url, fields: [{key, label, kind, required, default, options, help, placeholder, when}]}]`. The page builds its forms from it.
  `kind` is `text`, `number`, `toggle`, `select` (`options` is `[{value, label}]`), `argv` (a list, or one line that is split like a shell does), `secret` or `env` (names and secret values). `when` is null or
  `{"transport": "http"}`: the field is shown, and accepted, only with that value. `url` is the page that explains the credentials, or empty. `icon` is the provider's key.
- **A row**, from `show`, `add`, `set`, `on`, `off` and `check`: `{id, provider, name, enabled, config, secrets, state, checked_at, detail, error, missing, address}`. `secrets` are the names of those saved, a variable as `env.NAME`.
  `missing` are the names still to enter. `address` is one line to display. `list` gives `{connections: [row], revision}`, `rm` gives `{id, revision}`, and the others add `revision` to the row. A check does not move the revision.
- `check` prints the row and exits 0 also when the service refuses: `state` is `failed` and `error` one sentence. It takes at most 20 s, or 60 s for a command, which may download itself first. Keep the page's own limit above that.
- **Saving.** `--config` holds only the fields to change, null for the default. The secrets are JSON: `{"api_key": "…"}` or `{"env": {"NAME": "…"}}`. Those left out stay. A null value forgets one, including a variable copied without a value. When `url` or `host` moves to another
  server, `set` exits 2 unless the secrets are given again: a saved one never follows an address. Clear the old values and change the private key before writing the replacements.
  If saving the address fails, the old address has no access to the replacement values.
- **Secrets** never appear in `connections.json`, output, logs, errors, arguments or exports: only their names do. An address or a command that holds one is refused. When checking an address, normalizing the scheme or dropping an empty query does not count as hiding a secret. On macOS they live in the login Keychain (service `director`),
  written through `security -i` on stdin, at most 2000 bytes each. Elsewhere, or with `DIRECTOR_SECRETS=file`, in `<data>/secrets/<id>.json` (0600, folder 0700). The page passes new ones with `--secrets-file F`, a private file
  directly under `<data>/drafts/` that the command deletes as soon as it is read. `--secrets-file -` reads them from the input instead, for commands.
  A local MCP server that has secrets and stops before it answers gets a fixed error, without what it wrote: a short secret, or one line of a longer one, cannot be recognized there.
  If the service repeats a secret, hide it before shortening an error or saving the result of a check. This includes JSON escapes in a JSON reply and slashes written as `\/` even in plain text or a stream of JSON values.
- A connection that is off is refused everywhere, by `check` too (exit 4). Nothing calls a connection by itself except `director-workflow` (for `n8n`), the lead when a request needs it, or **Check**.
- HTTPS is required, except on loopback and private addresses (also `localhost`, `*.local`, `*.internal`). Certificates are always verified (`postgres` with `ssl: require` encrypts without verifying, like `libpq`, and says so).
  A redirect to another server is refused.
- `found` lists the MCP servers already set up for Claude Code (user, project) and Codex, without their secrets and without changing those files: `{servers: [{id, name, source, where, transport, address, secrets, missing, problem, added}]}`.
  `source` is `claude-user`, `claude-project`, `project` (`.mcp.json`) or `codex`, `where` its text. `secrets` are names. `problem` is null, or why it cannot be copied. `add --from-found ID` copies one into Director, with its secrets.
  The id covers the full configuration, including the folder, all arguments and the header name. It includes names of secrets, never their values.
  If the configuration changes after listing, copying it exits 3. A value written as a variable is never expanded: it is `missing`. A project's `.mcp.json` comes from the checkout: never start one that was
  not copied by the user.

`director-connect [--data DIR] COMMAND` (`--json` everywhere): `providers`, `list`, `show ID`, `add PROVIDER --name N --config JSON [--secrets-file F]`, `set ID [--name] [--config] [--secrets-file F] [--if-revision N]`,
`rm ID [--if-revision N]`, `on ID`, `off ID`, `check ID`, `found [--root DIR]`, `add --from-found ID [--root DIR] [--name N]` and `call ID --file REQUEST.json` (`-` for the input).

**`call`** sends one request and prints `{ok, text, json, error}`. `timeout` (seconds, 30 by default, 600 at most) goes with any of them.

| Provider | Request | Answer |
|---|---|---|
| `n8n`, `http`, `linear` | `{"path", "method", "body", "headers"}`. `path` is added to the address. An object `body` is sent as JSON, a text as it is | also `status` and `headers` (`content-type`, `location`, `mcp-session-id`, `retry-after`). `ok` is false from 400 on |
| `postgres` | `{"query", "params", "limit"}`: one statement, `$1` for the first of `params`, 200 rows by default and 5000 at most | `json` is `{columns, rows, command, truncated}` |
| `mcp` | `{"tool", "arguments"}`, or `{"tools": true}` to list them | `json` is the structured content, else the whole result |
| `linear` | `{"title", "description", "team"}` creates an issue. `team` is a name or key, needed when there are several | `json` is `{id, identifier, title, url}` |

With `n8n`, the API key goes to `/api/` only, and the MCP token to `/mcp-server/` only: a webhook would keep them in the history of its workflow. An event-stream answer gives its first JSON-RPC result.
Postgres runs in a read-only transaction unless `writes` is on. That does not limit what the database user may read or which functions it may call.

Exit codes: 0 done, 1 error or `ok: false`, 2 usage or invalid value, 3 unknown id, 4 off, or changed since `--if-revision`, 5 a secret is missing or nothing answers. `call` prints its JSON with 1 and 5 too, once the request was tried.

### A2A

People and agents outside reach the lead of a project from Discord, Slack or Telegram. `director-a2a` alone reads and writes there, over the REST API of each service. Nothing runs when Director is not open on the project
(the process of [the Discord dot](#the-dot-of-a-discord-bot) ends a minute later),
and no model runs before a message that passed every filter reached a conversation.

`<data>/a2a/<key>.json` (0600, folder 0700, `<key>` as for the events of the project) is `{"version": 2, "root", "revision", "last": 12, "connections": [C], "items": {"A-12": I}, "cursors": {}, "counts": {}}`. Only a change by the user moves `revision`.
`<key>.files/` (0700, files 0600) holds the files that were downloaded: see [Files, forwards and the messages above](#files-forwards-and-the-messages-above).
`<key>.wake.json` holds the next look of each connection and what the lead has not read: `wakes` is `{conversation: [connection, read generation]}`, one reminder per connection until read. While a conversation is in its [quiet time](#before-the-lead-wakes), it is not in `wakes`, and `looks` has one more entry, `*`, with the date when it ends. `<key>.lock` is the lock of both. The first file makes the second one again when it is missing.

`a2a/load.py` reads `<key>.load.json` (`{state, started, at, waiting}`, mode 0600, Unix seconds for the start of this turn and the scan) and counts unread conversations on active connections, including those in quiet time.
The scan gets `waiting` from `<key>.wake.json`, or counts `wakes` in older files. An idle lead is free. So is a turn under 60 seconds with nothing waiting. Otherwise a turn over 15 minutes or at least three conversations waiting means very busy. The rest means busy.
A missing or invalid snapshot or one older than 75 seconds gives an unknown state and zero elapsed seconds. The checks for a stopped lead and for time away stay separate.

C is `{"id": "team-discord", "provider": "discord|slack|telegram", "name", "enabled", "token_env": "DISCORD_BOT_TOKEN", "token_in": "env_file|private", "channels": [{"id", "name"}], "listen": "mentions|all", "people": "listed|anyone",
"allowed": [{"id", "name", "bot"?: true|false}], "rights": {"react": true, "notices": true, "reply": "ask", "post": false, "work": []}, "limits": {"messages_hour": 30, "replies_hour": 20, "requests_open": 1}, "shared": [], "instructions": "", "every": 10, "state": "unchecked|ok|failed", "checked_at", "detail", "error", "bot": {"id", "name"}}`,
with private fields beside them. The defaults are the safe ones.
Only the user and the lead get `instructions` in a connection row. Other callers get `has_instructions` (a boolean) in its place, including in `list`, `show` and `check`.

| Setting | Meaning |
|---|---|
| `listen` | `mentions`: only a message that mentions the bot or answers it. `all`: every message of the channels |
| `people` | `listed`: only the ids of `allowed`. `anyone`: everybody except bots |
| `rights.notices` | Discord only. In Talk and Talk and work, send [short notices](#before-the-lead-wakes). True when missing. Independent of `react` |
| `rights.react` | Mark a message it took with eyes, and with a check mark after answering or skipping it (a thumb up on Telegram). On Discord, a tool while a linked ticket is open |
| `rights.reply` | `off`, `ask` (an answer is a draft until the user presses Send) or `on` |
| `rights.files` | Discord only. `off` refuses images, `check` (also when absent) makes image replies drafts, `on` follows the reply mode. Only `on` allows images with `post` |
| `rights.post` | The lead may start a message in a listed channel |
| `rights.work` | Ids of `allowed` whose message may ask for a change to the project. For everyone else the lead may only answer. Whoever leaves `allowed` leaves this list |
| `shared` | Ids of `channels` that several teams share, on Discord only: see [A shared channel](#a-shared-channel) |
| `limits.requests_open` | Open requests of one shared channel above which this team takes no other one, 1 to 20 |
| `limits.quiet` | Optional. Seconds without a new message before the lead is told, 0 to 120. Without this setting, 15 seconds, or 4 for one Discord question from a person that mentions the bot and ends with `?` or `？`, without files or a forward. 0: at once. Never more than 60 seconds after the first message, so more than 60 changes nothing |
| `instructions` | Private text for the lead, 4,000 characters at most. One that holds a secret is refused |
| `every` | Seconds between two looks, 5 to 300 |

Only ids count, never names. A bot, a webhook or an anonymous administrator is refused unless its own id is in `allowed`.

`director-a2a [--root DIR] [--data DIR] COMMAND` (`--json` everywhere). "The user" and "the lead" are found as in `director-chat`: by the terminal the command runs in, or Director's page.

| Command | Who | Effect |
|---|---|---|
| `providers` | anyone | The form of each service, as `director-connect providers`, with `rights: [{name, why}]` that the bot needs. `url` is the part of the guide. `create: {label, url}` opens the page of the service that makes the bot, and for Slack an app with its bot and scopes filled in |
| `list`, `show ID` | anyone | `{connections: [row], revision}`, or one row with `revision`. A row is C with `token` (`saved` or `missing`), `waiting` (conversations awaiting the lead), `drafts`, `held` (messages that wait for the next hour), `today: {messages, replies}`, `alone: {answered, joined, notices}` (as in `log`, for this connection), `looked_at`, `next_at`, `next`, `live` (`{state, why, text, since}` of [the Discord dot](#the-dot-of-a-discord-bot), or null), `requests: {waiting, why}` and `pins` |
| `next ID\|PROVIDER` | anyone | Asks the service like `check`, then gives one answer: `{connection, provider, step, text, link, guide}`. For a provider: its newest connection, or how to start, with `connection: null`. See below |
| `env` | anyone | `{path, state, names, fits, shared}` of the `.env` where a token goes. `state` is `ready`, `not_ignored`, `tracked` or `link`. `fits` lists, for each service, the names whose value looks like the token of a bot. Names only, never a value. `shared` means other accounts can read it |
| `add PROVIDER --name N [--config JSON] [--secrets-file F] [--ignore-env] [--replace]` | the user | A connection may have no channel yet. `--config` holds only the fields to change. `rights` and `limits` merge key by key. Only `--secrets-file` takes `token` and `instructions` |
| `set ID [--name N] [--config JSON] [--secrets-file F] [--ignore-env] [--replace] [--if-revision N]` | the user | The same for one connection |
| `on ID`, `off ID`, `rm ID [--if-revision N]` | the user | What was written while it was off is not handled. `rm` also deletes the conversations of the connection and its lines of the log. Tickets stay. Exits 4 while one of its messages is leaving. It leaves the line in `.env` and names it in `token_left` |
| `check ID` | anyone | The row with `problems`, one sentence each: the token, each channel, missing rights. Writes nothing on the service. Exits 0 also when it refuses, with `state: failed` and `error`. `error` can also be set while `state` is `ok` |
| `pin ID --channel C --accept MARK\|--drop [MARK]` | the user | Follow the pinned text whose `mark` is given, or none. `--accept` exits 4 when it changed since. `--drop` keeps the mark as refused (by default the text of now): this text does not ask again, another one does |
| `channels ID`, `people ID [--query Q]` | the user | `{channels: [{id, name, place}], hidden}` and `{people: [{id, name, bot}]}`, to pick from. `hidden` counts the Discord channels and threads that the bot cannot read: they are not listed. Telegram only knows who wrote in the last 24 hours |

`next` is the first thing that is missing before a conversation can start: `{"step", "text", "link": {"label", "url"} or null, "guide"}`. The rows of `list`, `show` and `check` hold it as the last check saw it, without a request.
The page, the guide and the lead that helps the user all use it. No model runs for it. The steps, in this order:

| `step` | What is missing |
|---|---|
| `no_token` | The token: no connection yet, or its line left `.env` |
| `off` | The connection is off |
| `token_refused` | The service refused the token, or it does not look like one |
| `unchecked`, `unreachable` | A check. The service did not answer the last one |
| `not_invited` | The bot is in no server (Discord), no channel (Slack) or no group (Telegram). `link` invites it: on Discord with the scope `bot` and the 7 permissions including Attach Files, without the Installation page |
| `intent_off`, `scopes_missing`, `privacy_on`, `webhook_set` | Message Content Intent (Discord), scopes (Slack), Group Privacy or a webhook (Telegram) |
| `threads_off` | Create Public Threads or Send Messages in Threads, in a shared channel |
| `no_channel`, `channel_closed` | A channel to read. The bot can read none of those that are listed |
| `nobody` | A person who may write |
| `rules_wait` | Read and accept the new or changed pinned rules |
| `ready` | Nothing |

`mode` in a row comes from the rights. In `--config`, `{"mode":"read"}`, `check` (default) and `talk` set `rights.reply` to `off`, `ask` and `on` respectively, and clear `rights.work`.
`{"mode":"work","rights":{"work":["20"]}}` sets reply to `on` and needs at least one id in `allowed`, even with `people: anyone`. Choose bots individually and warn the user first.
Other combinations of rights show as `custom`, which is output only. Only Work allows a ticket. Read writes nothing, including marks and claims. Check may mark messages. In shared channels Check can open a thread named from the request and send the fixed handoff sentence. Only Talk and Work may post with `rights.post`.

Example of a connection row from `show team-discord --json`

```json
{
  "id":"team-discord","provider":"discord","name":"Team","enabled":true,
  "token_env":"DISCORD_BOT_TOKEN","token_in":"env_file","token":"saved",
  "channels":[{"id":"10","name":"support"}],"shared":[],"listen":"all","people":"listed",
  "allowed":[{"id":"20","name":"Ada"}],"mode":"work","rights":{"react":true,"reply":"on","post":false,"work":["20"]},
  "limits":{"messages_hour":30,"replies_hour":20,"requests_open":1},"every":10,"instructions":"",
  "bot":{"id":"30","name":"Shop"},"state":"ok","checked_at":"2026-03-01T10:00:00Z","detail":"Ready.","error":null,
  "waiting":1,"drafts":0,"held":0,"today":{"messages":1,"replies":0},"alone":{"answered":0,"joined":0,"notices":0},"requests":{"waiting":0,"why":null},
  "looked_at":"2026-03-01T10:01:00Z","next_at":"2026-03-01T10:01:10Z","live":null,"revision":2,
  "next":{"step":"rules_wait","text":"Read the pinned rules on the A2A page.","link":null,"guide":"https://leok.dev/director/docs/a2a/#discord"},
  "pins":[{"channel":"10","name":"support","state":"new","text":"Keep answers short.","accepted":"","accepted_at":null,"changes":[],"author":"Ada","url":"","mark":"ac02e60b399a"}]
}
```

**Messages**

| Command | Who | Effect |
|---|---|---|
| `poll` | `director-watch a2a` | Looks at due connections in order of last attempt, oldest first. Up to three groups at once. Connections with the same known bot, those of a service whose bot is unknown and all Telegram connections each run in sequence within their group. Failed attempts count too. Returns `{looked, received, added, refused, held, skipped, conversations, failed}`. `conversations` lists the new ids. If Slack still has pages after a skipped batch, `skipped_at_least: true` marks the count as a minimum and the log says “At least”. A concurrent look returns `busy` |
| `inbox` | the lead, the user | Open conversations without the text. Unread first, people before bots, oldest unread message first within each group. Then the rest by latest activity |
| `history [--connection ID] [--limit N]` | anyone | Open and closed conversations, newest activity first. Only the user and lead get `first`, the first 120 characters. Default 50 |
| `read A-n` | the lead, the user | The messages and replies. Each outside line starts with a bar, between two marks that change each time. Only the lead ends the reminder. The text gives formatting advice for the service |
| `before A-n [--count 10] [--message N]` | the lead, the user | Discord only. The messages written in the channel or thread just before the first message of the conversation, or before message N. 1 to 30. Read now, never kept |
| `file A-n M.K` | the lead, the user | Discord only. Downloads file K of message M, as `read` numbers it, and prints its path |
| `skip A-n [--close]` | the lead | Mark a read conversation answered without sending anything. Optionally archive its Discord thread |
| `forget A-n` | the user | Delete the conversation. Resolve a pending send or handoff first |
| `reply A-n --file F [--close] [--again] [--ask BOT] [--image PATH]…` | the lead | With `ask` a draft, with `on` an answer unless images need review. `--ask` mentions one bot of `allowed`, by id or name on Discord |
| `send A-n [--file F] [--if-revision N] [--again]` | the user | Sends the draft, or another text |
| `images A-n` | the lead, the user | The images of a draft: `{"id", "revision", "images": [{"name", "size", "width", "height", "path", "state"}]}`. `state` is `ok`, `missing` or `changed` since the draft was made. Asks nothing of the service |
| `discard A-n --if-revision N` | the user | Drops a draft only at the given revision. Otherwise exits 4. The message is unread again. A recovered answer gives `result: "sent"`. If still uncertain, `unknown` stays |
| `close A-n` | the lead | Archive the Discord thread this bot opened for the answered request. Returns `{"id":"A-12","result":"closed"}` |
| `give-back A-n` | the lead | Lets another team take a shared request and closes the conversation. One fixed sentence needs no Send, counts in `replies_hour`, and is refused with `rights.reply: off` |
| `post ID --channel C --file F [--ask BOT] [--again] [--image PATH]…` | the lead | Starts a message only with `rights.post`. Use a listed channel id or unique name. No `--ask` in a shared channel. `--again` confirms a retry when delivery is uncertain |
| `log [--connection ID] [--limit N]` | anyone | Newest first, default 50 of the last 300. `what` is `received`, `refused`, `held`, `skipped`, `draft`, `sent`, `post`, `returned`, `closed`, `code`, `notice` or `failed`. `id` is empty without a conversation. `times` counts repeated refusals. `code` is an answer without the lead: `why` is `help` or `status`. `alone: {answered, joined, notices}` counts what woke nobody in the last 24 hours: these answers, the messages that the lead reads with an earlier one and the successful notices (including edits) |

A message joins the conversation of its thread, shared request, or otherwise its channel or group. While any linked ticket is open the conversation stays open so the lead can answer there when the work is done. It closes 24 hours after the latest message, answer or transition of the last ticket to `done` or `canceled`, whichever came last.
If a draft or an unread message is waiting then, keep it open until seven days after the last incoming message arrived (`got`). Reading a late question leaves time to answer it within those seven days.
Keep the last 500 closed conversations. Open ones do not count toward that limit. Never reuse an id, even after Forget.
`new` waits for the lead, `draft` for the user, `answered` follows a send or skip. The summary gives the last author, latest activity date, incoming message count and linked ticket ids. Activity, the 24-hour limit and the target of an answer follow service time, with the service message id breaking ties. Message numbers stay in intake order.
`director-ticket add "Fix checkout" --from A-12 --message 1` is for the lead only. A2A checks the lead read this numbered message, its author had permission at intake and still has it in Work, and the conversation is open. Otherwise it exits 4. Only the author’s own words may request work. A2A reads the atomically replaced ticket file directly without taking the ticket lock. Adding work takes the ticket lock before the A2A lock.

Example of `inbox --json`

```json
{"items":[{"id":"A-12","connection":"team-discord","provider":"discord","channel_name":"support","may":"work","state":"new","unread":1,"revision":1,"author":{"id":"20","name":"Ada","bot":false},"at":"2026-03-01T10:01:00Z","messages":1,"tickets":[]}]}
```

Example of `history --connection team-discord --json` for the lead

```json
{"items":[{"id":"A-12","connection":"team-discord","provider":"discord","channel_name":"support","may":"answer","state":"closed","unread":0,"revision":3,"author":{"id":"20","name":"Ada","bot":false},"at":"2026-03-01T10:03:00Z","messages":1,"tickets":["T-7"],"first":"Fix checkout?"}]}
```

Example of I as returned by `read A-12 --json`. A draft holds `text`, `at`, `seen`, `bot` and optionally `ask`, `images` and `stale`. A message can only keep or lose the right it had when taken. Quotes are context only. Quotes without an author id are dropped. The others give the source id and omit the words of unlisted people in listed mode. A quote of the bot itself has its words, and the name `your bot`. `heard` is false for an author who may no longer write: no answer is for them. `send --if-revision` takes this revision.

```json
{
  "id":"A-12","connection":"team-discord","connection_name":"Team","provider":"discord","channel":"10","channel_name":"support","thread":"",
  "may":"work","state":"answered","revision":2,"reply":"on","unread":0,"unknown":false,"draft":null,"tickets":["T-7"],
  "messages":[{"n":1,"id":"40","author":{"id":"20","name":"Ada","bot":false},"text":"Fix checkout?","at":"2026-03-01T10:01:00Z","url":"","cut":false,"files":[{"ref":"1.1","name":"screen.png","type":"image/png","size":348160,"width":1200,"height":800}],"forward":null,"quote":null,"heard":true,"may":"work"}],
  "sent":[{"id":"41","text":"We will look.","at":"2026-03-01T10:03:00Z","got":1772359380,"reply":"a145"}],
  "instructions":{"own":"","pinned":null},"taken":false,"in_thread":false,"left":null,"bots":[]
}
```

Example of `log --json`

```json
{"entries":[{"at":"2026-03-01T10:04:00Z","connection":"team-discord","what":"refused","who":"Sam","author_id":"21","channel":"support","id":"","why":"not in the list"},{"at":"2026-03-01T10:01:00Z","connection":"team-discord","what":"received","who":"Ada","author_id":"20","channel":"support","id":"A-12","why":""}]}
```

Example results are `{"id":"A-12","result":"draft","revision":2,"parts":1}`, `{"id":"A-12","result":"sent","parts":1}`, `{"id":"A-12","result":"discarded"}`, `{"id":"A-12","result":"skipped"}`, `{"id":"A-12","result":"forgotten"}` and `{"id":"A-12","result":"given_back"}` (or `deleted`).
Errors go to stderr even with `--json`, with no JSON on stdout. Example of exit 4, `director-a2a: A-12 changed since (now revision 2). Read it again. Nothing was sent.`
A failed `check` still returns a row with e.g. `{"state":"failed","error":"Discord refused the token.","problems":["Discord refused the token."]}` among its fields.

- An answer is for what the lead has read. `reply` is refused (exit 4) while a message is unread. It marks the conversation answered only when nothing came after what it answers.
- Before sending an answer with `reply` or `send`, or returning a request with `give-back`, Director checks the conversation with the same cursors and filters as `poll`. It reads the Slack thread, the Discord channel and relevant threads, or the shared Telegram update queue. The Discord thread read also counts consecutive bot replies.
  A failed or incomplete read stops the send. A new accepted message stops it with exit 4. A follow-up held by the connection limit makes the draft stale immediately and blocks sending until the lead can read it. One held only by its author’s limit (`guest_only`) has no such effect until accepted.
  On Discord, `reply` and `send` also read again, by id, the messages that wait for this answer. When the words, the forward or the files of one changed, its new content replaces the old one (not when its author is no longer heard: the old words stay, and later edits of theirs count for nothing), the draft is stale, the conversation is unread, the lead is told once, and nothing leaves (exit 4). An embed, a mark, a pin or a deletion changes nothing.
- A draft belongs to the messages that were there and to one bot. A new message, or a token of another bot, writes the reason in `draft.stale`: `send` refuses it with that sentence, the state is `new` again, and the lead is told. A new token of the same bot changes nothing.
- The identity of a bot goes with the token that was checked, not with the connection. When the value in `.env` changes, by hand or through another connection, nothing leaves before `check` or the next look asked the service whose token it is. Replacing a token clears its proof. The previous bot and cursors stay until the service identifies the bot. Only a different bot resets the cursors and unclaimed requests.
- Each message in `held` keeps the receiving bot ID in `bot`. A changed token pauses delivery until verified, even after the hour. A missing or different ID drops the message with a `refused` log entry. The connection reports it in `error` until the next successful check.
- `read` names the files and never downloads one. A text is cut at 8,000 characters. A conversation holds its last 50 incoming messages with permanent numbers `n`, and the 500 last closed conversations are kept.
- Every right is read again just before something leaves: each message, each part of a long one, each mark, a second try, and what is finished after a cut. One function, `may_leave`, asks for the connection and its bot,
  the channel (for a thread, only while its channel is shared), the author, the bot of `--ask`, the rights, the conversation and the limit. For a claim: who asks, who gave the request back, and whether this team is still free. What was refused halfway stays as a draft. What left cannot be called back.
  The author is that of the newest message that waits for this answer and whose author is still heard. The answer quotes that message. It is refused only when there is none. When no message waits, all of the conversation counts.
- Over `messages_hour`, up to 100 messages wait for the next hour. The same limit (1 to 200, default 30) counts follow-ups and claims too. Each unlisted person may use five places per hour and five in the waiting list. A refusal at that personal limit goes only to the log. If the whole waiting list fills, losing a message makes the draft stale. The next lead `read` reports `missed: true` and clears it, allowing replies, skip and work again. The old draft stays stale. At 100 open requests, drop the oldest unclaimed one and log why. Over `replies_hour`, `reply` exits 75. After 6 answers in a row to bots without a person, Director stops there.
- Discord accepts up to four `--image` paths with text, 8 MB each and 20 MB together. Use regular files in the project or a worktree. No links or `.env*`. Git ignores are respected outside the checkout’s `.director/`.
  Director checks the format through its end, strips metadata and names each copy by its format, such as `image-1.png`. Supported formats are PNG, JPEG, GIF and WebP. One that moves is refused (2): a second image in a GIF, `ANIM` or `ANMF` in a WebP, `acTL` in a PNG. The checks cannot read what a picture shows.
- The operation and draft keep `images: [{name, size, path, sha256, source}]`. Only a hash of the source path is kept. `path` points to a private copy under `<key>.files/out/` (0700, files 0600).
  Editing the text keeps the copies. The first part carries them as `files[n]` with `payload_json` and the usual nonce. Once sent, only the names remain in `sent[].images`. When it is certain that nothing left, a new `reply` or `post` copies the files again. Otherwise the first copies stay. Discard, replacement and stale drafts release their copies too.
- Image names, answers, posts and instructions are checked for project secrets, addresses with passwords, paths of the project or of the home folder, whatever sign follows them, and whole password values of at least four characters in `.env`. A refusal names the setting in `.env`, never its value. The check skips exact matches for `root`, `admin`, `test`, `postgres`, `user`, `guest`, `password`, `secret`, `default`, `development`, `example`, `enabled`, `disabled` and `localhost`. It always checks bot token names and names ending in `TOKEN`, `KEY` or `SECRET` in any case. These checks cannot find every secret. A message mentions nobody but the bot of `--ask`. It is split at the limit of the service, in 4 messages at most.
- `Nothing was sent` is said only when the service refused the message, or was never reached: it then leaves the limit of the hour. Any other end is not known: a cut, an answer without the id of the message, a local file that cannot be written.
  Director then says so (exit 5, or 1 for the file) and sends nothing again by itself.
- **What may have left stays pending** until there is proof or a person says that it is not there (`--again`, or **Send again** on the page). A failure to look, a discard, another message or a restart does not end it.
  Each operation keeps its bot, its parts, the ids of those that are there, and its place in `replies_hour`. After 75 seconds, the same command of an answer first looks for it, on Discord and Slack.
  There, it is noted as sent. Not there once all that came since was read, it leaves. The proof is the same bot, the same text and, on Discord, the same message answered: anything close to it needs `--again`, as Telegram always does. Discord image replies and posts also match the attachment names and sizes. A text-only `post` needs `--again`.
- Recovery confirms only the same answer to the same messages and helper. It ignores confirmed notice and reminder ids. A notice without a receipt still counts as a possible match. A new answer exits 4 with a request to read again and send separately.
- Each partial receipt saves the remaining parts of the submitted text as the draft in the same write. The same command sends only the rest. A second try has the same `nonce`: for a few minutes, Discord keeps one message. A place of more than an hour ago is taken again before anything leaves.
- `error` of a row also names each conversation of the connection whose answer or give-back is pending without a draft.
- The first look only notes the newest message. After `off` then `on`, a channel that is added, or a change of `shared`, the channel starts again like this, with its threads and the messages that waited for the next hour. What was written before is never taken as a message. `before` can still show it as context. What a look read during one of these changes is dropped.
  A service that asks to wait is obeyed. When it does not answer, the wait doubles up to 15 minutes. A wait asked for a mark holds the marks only.
  A message without a valid id or date, or an answer that cannot be read, is a problem of that channel: its place does not move, and the other channels are read. A refused token is not used again until it changes or `check` accepts it.
- On Discord and Slack, `check` warns in `problems` when another enabled connection on this computer has the same bot ID and a channel in common. Both connections can still answer.
- Discord private messages are never read. Check reports only permissions needed by the current mode and switches. Public Bot and a group or world readable .env give notices. Discord makes a role with the name of the bot in each server. A mention of that role (`tags.bot_id` is the bot) counts as a mention of the bot. Any other role and `@everyone` do not.
- Somebody of `allowed` that the service says is a bot gets `bot: true` and leaves `rights.work`, with a `refused` line in the log. On Slack, a message with both `user` and `bot_id` can be a person who writes through an app: `users.info` is asked once, and `bot: false` is kept for a person. Such a message counts as one of a bot: it never asks for work with the right of the person.
- Slack: a thread is followed once its first message mentions the bot. For seven days after closing, the 20 most recently closed threads per connection share the usual rotation with open threads and channels. A new mention starts a new conversation. Discord: a thread is a channel of its own, to be listed, except those of a shared channel. Telegram: one connection per bot, and messages older than a day are lost. A second connection with the same bot fails, and `check` says when another project of this computer reads with it.
  Telegram confirms a saved batch on the next look. Its shared cursor stores `read_at` in Unix seconds with the offset. An empty page clears the offset. After a day, start at the oldest available update because numbers can restart after a quiet week. For older cursors without a date, skip through the last saved update if still present.
  A Telegram `migrate_to_chat_id` for a listed group records the old ID in the cursor’s `migrated` list. The connection reports it in `error` while the old group is listed. No new group is added automatically.

##### Files, forwards and the messages above

A kept message has `files: [{"name", "type", "size", "width", "height", "id"}]`, 10 at most, as the service describes them. What it does not say is `""` or `0`. Slack and Telegram give the names only. A state of 0.1.90 or before has a list of names, and still opens. The address of a file is never kept.
In `read --json`, each one has a `ref`, `"M.K"`: message M, file K. The author's own files come first, then those of the forward, then those of the quote.

- **A forward** (`message_reference.type` 1 on Discord, `forward_origin` or the older `forward_date` on Telegram) gives `forward: {"text", "files"}` beside the forwarder's own `text`, often empty. It is context, like a quote: its author is not known, it never asks for work, answers no message and mentions nobody. Work needs a message with words of its author. A forward without a comment is a message. One without text or file is refused as `no text`.
- **A quote** has `files` too, under the same rule as its text: nothing of somebody who is not in the list.
- **`before`** returns `{"id", "message", "provider", "channel_name", "messages": [{"author", "text", "at", "url", "cut", "files", "forward", "quote", "own"}]}`, oldest first. `own` is a message of the bot. With `people: listed`, a message of somebody else gives only the id of its author. Its files have no command to open them.
- **`file`** returns `{"id", "file": "1.1", "path", "name", "type", "size", "width", "height"}`. `width` and `height`, here and in `images`, are those of the picture as it shows: a photo that says it is turned has them swapped. It asks Discord for the message again, since addresses expire, and checks the rights of now, before the download and again before the file is written. Refused (4): the connection is off, the channel left the list, its author is no longer heard, the message was deleted or the file removed from it.
  - The address must be `https://cdn.discordapp.com` or `https://media.discordapp.net`, under `/attachments/` or `/ephemeral-attachments/`. The request holds no token, follows no redirect and verifies the certificate. 60 seconds at most.
  - Pictures are PNG, JPEG, GIF and WebP by their first bytes, whatever their name: 10 MB, 8,000 pixels a side and 40 million pixels, and 200 million for all the images of an animation. Texts are `.txt`, `.md`, `.log`, `.json` and `.csv`: 200 KB of UTF-8 without control characters or hidden signs. Everything else exits 4 with the reason, and leaves no file.
  - 30 downloads an hour for a connection, then 75. One that fails counts too.
  - Director makes the name, `A-12-1.1.png`. The folder holds 50 MB: the oldest leave first. The files of a conversation go with it, whatever ends it. A new state deletes those of the old one.

For tests, `DIRECTOR_A2A_DISCORD_URL` also replaces the file server: `/cdn/attachments/…` on the same port.

##### Before the lead wakes

`a2a/quick.py` decides, `director-a2a` applies. No model runs. Joining, the two words and the tool are on Discord only. All the fields that they add to the private state are optional.

- **One thought, one conversation.** A message in the channel itself joins the open conversation of the same person when it comes within 10 minutes of their last message, nobody else wrote there in between, and it answers no message. The answers of the bot itself change nothing. Another bot counts as somebody else, except in a shared channel. When the earlier message still waits for the next hour, this one waits too, under the same limits, then goes into the same conversation.
  Not joined: a message that mentions another bot, or, in an ordinary channel, that calls somebody without mentioning this one. The rules on who may write, `messages_hour` and the waiting list apply as to any message. `joined` counts one that comes while the lead has not read the earlier one.
- **In a shared channel** such a message opens no thread. Its row in `open` has `after`, up to five earlier messages of that thought. The team that has one of them takes it, the others forget it. While nobody has them, all wait. When none is left, it is a request itself.
  The same holds when the person mentions this bot alone twice before it took the request, and for what follows a request that was for one team, once that team gave it back. After `close` or `forget`, the next message in the channel is a new request for that team, except when the conversation had been given back.
- **During a turn.** `lead/A2A.md` asks the lead to answer short questions that change nothing, keep any deferred conversation id in the handoff and resume the user’s work.
  The lead’s own short `director-ticket`, `director-dev` and `director-chat` commands can print one line on stderr after their output. No JSON commands, scripts, waits for a dev or chat, away mandates or disabled watch. The line gives only `A-n` and `director-a2a read A-n`, or a count and `director-a2a inbox`, identifies outside messages and tells the lead to resume its work.
  In `<key>.wake.json`, `pending` and `told` map conversation ids to the last incoming message number due and already announced during a turn. A private empty `<key>.now` signals that `pending` has entries. The first caller takes them under `<key>.lock` without waiting. A new message starts its own quiet time after the last announcement. Only a read ends the idle reminder.
  While a connection is off or has no channels, its unread conversations keep their `told` numbers and move from `wakes` to `paused` with the same connection and read generation. They count toward neither `waiting` nor `pending`. When the connection resumes, the idle reminder returns and only new messages get another line.
- **Quiet time.** The lead is told once no message came in the conversation for `limits.quiet` seconds. A conversation that is unread again without a new message is told at once. What was told is not taken back before the lead reads: not by a later message, the clock, a setting or an earlier version that told at once.
- **`help` and `status`** (`aide`, `statut`): the whole message is one mention of the bot and the word, from a person who may write, with no file and no answer to a message. Needs `rights.reply: on`. Answered in the language of the word, without a conversation, a mark or a reminder. In a shared channel only the bot that is mentioned answers.
  The message itself gives the names of the bots that it mentions. The word is known in a look and just before a reply leaves: it never stops that reply, and the next look answers it.
  Once per 30 seconds and channel, within `replies_hour` and at most half of it, five an hour for an unlisted person, and never more than an hour late. Above that, one `refused` line in the log and nothing else.
  `status` gives the same load as the notices (online, busy or very busy), or away if the lead is stopped or the user is away. It names the last five requests of the channel that this team has. It reads each message again on Discord before it names it. It leaves out those that were deleted, given back, written in a thread, or whose author may no longer write. Words that `reply` would refuse give `not shown`. It never gives a ticket, a mandate or why the team is away.
  The answer leaves the list before it is sent: a cut can lose one, and never sends it twice.
- **Discord notices.** In Talk and Talk and work, poll sends a fixed English or French reply when busy or very busy, or after 60 seconds from intake when free. If very busy with more than one earlier request still waiting on that connection, it gives the number.
  Only for a person still heard, once per person and conversation, never for a simple thanks or an explicit request for no answer. Only after a claim in a shared channel. Nothing during a send, handoff, absence or stopped lead.
  Before each notice or edit, poll reads the source again on Discord. A withdrawn request loses its `notice_language`. A direct reply requires the source to exist (`fail_if_not_exists: true`). A thread must be open and unlocked. For a claim, this bot must own the thread.
  Poll checks the lead again, then reserves the notice under the lock against the current settings and conversation. The item has `notice_at` (Unix seconds) while the notice leaves. An answer never waits for it.
  Eligible messages record the receiving bot in `notice_bot` and the language in `notice_language`. The next look moves forward for a ticket or a notice deadline unless the service asked Director to wait. Under the lock, `notices` on the item records the source per author before sending, then the Discord id on receipt. A cut can lose a notice. Nothing is retried.
  After `director-ticket add --from` writes the ticket, `ticket: true` on its source message lets the next poll edit the matching notice in place (`PATCH /channels/C/messages/M`) or reply to that message. No ticket id or title leaves. An edit takes no second reply.
  After 30 minutes from intake, one last line replies to the oldest unanswered request in the conversation. Poll sets `reminded` before sending and saves `reminder_id` on receipt. A later ticket may still edit the matching notice. The real answer leaves these messages in place.
  A 429 on a notice delays the next look at that connection by at least `retry_after`. Answers to help and status and any marks stay queued. Poll never resends the failed notice.
  `notice_times` on the connection limits new messages to one per person and three per channel in ten minutes. The cap of three leaves out a claimed thread. They share the code allowance with help and status and leave at least one reply available. They change no revision, draft, unread count or consecutive bot count.
- **Marks.** While a linked ticket is open, the message that asked for it has the tool. When the last one is done, the tool is replaced by the check mark. When all are canceled, the tool goes away, and the check mark comes only after an answer. A ticket opened again brings the tool back. This also works for a conversation that has closed. When `tickets.json` cannot be read, nothing changes. The bot removes only its own marks (`DELETE …/reactions/E/@me`).

##### A shared channel

Each team has its own bot, Director and data. Nothing passes between them but Discord.

- **A request** is a new message of a person of `allowed` (of anyone but a bot with `people: anyone`) in the channel itself, with or without a mention. Not one: a message of a bot, a pinned one, one that starts with `How this channel works`, one that has a thread, an answer to a request that has one.
  A mention of other bots only leaves it to them. A mention of this one needs replies enabled and room in the message limit.
- **The claim is the thread of the message.** `POST /channels/C/messages/M/threads` succeeds once for a message. Discord answers 160004 to every other bot, which forgets the request. `open` (private) holds what waits, without its text.
  An intent is saved before the claim leaves. After a cut, `owner_id` of the thread says whether it was the bot that claimed (`bot` of the intent): then the conversation is made, once.
  This comes before the look reads anything, and the thread is read only after it. The intent takes its place in `messages_hour`, and gives it back when the claim fails.
- **A claim that was won ends with one conversation, or goes back.** Its author left `allowed`, or it has no text any more: the conversation is made without its words, the lead is not woken, and the next look gives the request back.
  The channel is no longer shared, or the connection has another bot: the claim waits. While a claim or a give-back waits like this, `error` of the connection says it. After 24 hours the claim is forgotten, with a line in `log`. Otherwise, only a deleted request ends without a conversation.
- **Free** means: `rights.reply` is not `off`, the limits hold, no mandate of `director-ticket away` is open or waits for the user's return, and the lead is running. The oldest request goes first, 5 in one look, for 24 hours. It is read again just before the claim, and just before the conversation.
- **The item** has `claim` (the thread), `request` (the message) and `claim_bot` (the bot that won it). Its `may` comes from `rights.work`, as for any message. The answer goes in the thread.
  A replacement bot inherits no claim. For an older claim, save Discord’s `owner_id` for the winning thread when available. Until then the lead can read follow-ups and Director blocks writes on the claim.
- **The threads** of the channel are read with it. Each look asks `GET /guilds/G/threads/active` once, then reads threads with new messages and those due for a check after archiving. The owner receives unaddressed messages. Another team hears only mentions of its bot and direct replies to it, even after it has helped or handed the request back. The author rules still apply.
- **The stop:** a reply is refused with 75 after 6 in a row without a person, all bots together. Several messages of one bot in a row count as one.
  The last one is kept for the team that has the request: the others are refused after 5. The number is read just before a reply leaves, not locked: bots that write in the same second can pass it by one each.
- **Answer and archive.** On a Discord claim, `reply --close` sends first and `skip --close` marks the request answered first. Both refuse unread messages, a draft or unfinished linked work before either action. The same interrupted reply may resume its own draft of the remaining parts. Replies that need review must omit the flag.
  Save `closing` with the last receipt or skip, with the message count and, for replies, a digest of the text, helper id and image paths. An identical retry finishes the archive. A new message or successful close clears it.
  After the last linked ticket ends, the lead’s `read` suggests `--close` for a final answer. The normal reply or skip result gains `closed: true`, or `closed: false` and `why` with exit 0 if archiving fails. Never resend for that reason.
- **Archive.** New threads request `auto_archive_duration: 1440`. After a last look, `close` needs an answered conversation, no draft, pending send, handoff or open linked ticket, and the same bot as owner in the same shared channel.
  Director sends only `{"archived":true}` and trusts Discord’s response. It never locks a thread. Like a claim and a give-back, this needs no Send. Only `rights.reply: off` rules it out. A retry recognizes an already archived thread.
  Only the archive waits for a notice in flight, up to three seconds. Before the PATCH, save `after_close` on the thread cursor. The next poll reads from that cursor even when the thread has left the active list. Clear the flag once the read is complete.
  Discord’s [thread guide](https://docs.discord.com/developers/topics/threads) allows Send Messages in Threads with either ownership or Manage Threads. Locked threads require Manage Threads. [Modify Channel](https://docs.discord.com/developers/resources/channel#modify-channel) omits the creator exception. The invitation leaves Manage Threads out. Both references checked 2027-01-02.
- **Return.** Discord puts an unlocked thread back in the active list when someone writes. A message accepted in a closed claim reopens the same `A-n` and wakes the lead under the usual rules. It counts in `added`. No age limit applies.
  Keep both the original and the winning thread’s cursors outside the 200 other recent thread cursors. Beyond 500 closed conversations, `archived[connection]["channel:thread"]` keeps the conversation, channel, thread, request, bot and ticket ids, revision, message number and wake counter. Drop the messages, replies and files. A return in either thread uses the same link and continues the numbering. `forget` and `rm` erase the link. A request given back leaves none.
- **Give back:** a thread cannot be undone. The bot answers the request with a fixed text, `FREE_AGAIN` of `director-a2a`, and the thread of that message is the next claim. Only a bot of `allowed` can say it, about a request of a person that a team had. The text and the rights are read again on the request itself.
  An unread follow-up from a person stops the handoff. A helper bot’s earlier reply does not block it. The next owner also follows people in the original thread from the handoff message onward, including while the request waited. Replies go to the new thread without quoting messages across threads.
  The message that gives it back is read again too, just before the claim: changed, deleted, or its author no longer in `allowed`, it counts for nothing.
  A team that had a request never takes it again. Who it was that had the request is not checked: a listed bot that says these words wrongly can make two teams answer one person, with the rights of that person and no more.
  While its end is not known, this team cannot reply. Each look after 75 seconds reads the channel, 500 messages at most, and the next one goes on from there: found, the conversation closes; not there, it leaves if it still may, or the request stays with this team.

`pins` is `[{channel, name, state, text, accepted, accepted_at, changes, author, url, mark}]`, one for each Discord channel. Only the user and lead get more than `state`. The newest eligible text counts. With `listed` its author must be in `allowed`. With `anyone` any person counts, never a bot.
`state` is `none` (nothing pinned), `new`, `accepted`, `changed`, `refused` (the user said no to this very text), `gone`, `other` (ineligible author named in `author`) or `unreadable` (check Read Message History). `changes` is `[[" "|"-"|"+", line]]`.
The private connection keeps `rules_wait`, the number of new or changed texts, zero when off. Read pins on `add`, `on`, `set` and `check`. Read `last_pin_timestamp` every minute and the pins when it moves, or every 10 minutes for edits. Only the accepted text reaches the lead as instructions. Delete acceptance when its author loses permission.
`read --json` gives `instructions: {own, pinned}`, `taken`, `in_thread`, `left` (replies before the stop) and `bots` (those that may be asked).

**The token** goes to `.env` at the root of the main checkout by default, on the line `NAME=value`. Every other line, the comments and the file mode stay, and a new file is 0600. Director refuses a `.env` that is tracked or is a link. If Git does not
ignore it, `--ignore-env` adds `/.env` to `.git/info/exclude`. A name that is already there is used as it is, and changed only with `--replace`. With `token_in: private` it goes to the store of `director-connect` (Keychain, or a 0600 file).
The private draft for `--secrets-file` takes `{"token": "…", "instructions": "…"}`. Either field can be omitted. An empty instructions string clears the text.
Use `-` for standard input or a file in Director's drafts folder, deleted when read. Neither field goes in command arguments.
Director saves the name in `names` before it writes a token to `.env`. The name stays there if a later step fails. A dev copy reads the file before it looks up the names to omit.
Director refuses to append through a link in Git's exclude path and skips links when it checks old copies. If it cannot check the project's secrets, it refuses the reply or instructions.
A token never appears in arguments, output, logs, errors, tickets or `a2a/`.
Agents run as the user: one without a sandbox can read `.env`. The rights are applied by `director-a2a`, not by the token.

Exit codes: 0 done, 1 error or refused by the service, 2 usage or invalid value, 3 unknown id, 4 off, not allowed or changed since, 5 the token is missing or nothing answers, 75 a limit is reached.

#### The dot of a Discord bot

Discord shows a bot as online only while it keeps a connection to its [Gateway](https://docs.discord.com/developers/events/gateway). `a2a/live.py` holds it while Director is open on a project where
**Wake on events** is on and that has a Discord connection that is on, also without a channel. The bot must be known (`check` or a first look accepted the token) and its token not refused since.
It asks for no intent, so it receives no message: `poll` alone reads them. No model runs for it.

- **Presence.** Identify carries `online` with no activity when free or when the snapshot is missing, old, unreadable or has no running lead.
  Busy gives `idle` and “Busy, answers take longer”. Very busy gives `dnd` and “Very busy, answers take a while”.
  Only these fixed English strings go into `state` of a custom activity (type 4). See Discord’s [Update Presence](https://docs.discord.com/developers/events/gateway-events#update-presence) and [Activity Types](https://docs.discord.com/developers/events/gateway-events#activity-object-activity-types), read January 2, 2027.
  Every 5 seconds the process reads only the local load snapshots for this bot’s leases renewed within 30 seconds. The busiest project wins.
  A change must hold for 20 seconds before an Update Presence (opcode 3). Resuming a session applies a changed level immediately.
  Updates are always at least 15 seconds apart, even across a resume.
- **One process per bot**, whatever the number of windows and projects of this Herdr: it holds `<data>/a2a/live/<bot id>.lock` until it ends. `director-watch live` starts it and gives it the token through a pipe.
  The child inherits only the home and cache paths, certificate settings and local test settings. The token is never in an argument, a variable, a file, a log or an error.
- **A lease.** Each scan of Director touches `live/<bot id>.<key>.lease`. The process looks every 5 seconds. It ends 60 seconds after the last touch, counted by its own clock, so a computer that slept or a clock that moved does not end it.
  The process touches the open lease file and ignores linked leases and stop files.
  A connection that is turned off or removed takes its lease away at once. The process also ends when a token of `.env` is replaced (`live/<bot id>.stop` names it) and when `live.py` itself changed.
  It closes with code 1000, which Discord shows at once. After a crash or a power cut, Discord itself needs a few minutes.
- **What it reads is data.** Certificates are verified. The addresses that Discord gives for the connection must be `wss://` on `discord.gg`. A message of more than 1 MiB, or one that cannot be read, ends the connection.
- **Reconnecting.** It goes on with the same session when Discord allows it, otherwise with a new one. The wait doubles from 2 seconds to 5 minutes, half of it by chance, and starts again after 2 minutes online.
  A heartbeat without an answer ends the connection. A refused token (4004) and the codes 4010 to 4014 are not tried again for a day, or until the token or a connection changes.
- **1000 new sessions a day** is Discord's limit, and passing it resets the token. Director counts its own before each one, also across restarts, and stops at 200. It asks `GET /gateway/bot` first, and stops when 100 or fewer are left.
  If the clock moves back, future starts count as starts now. The remaining wait is at most one day.

`live/<bot id>.json` (0600) is `{"version": 1, "bot", "state": "connecting|online|stopped", "why", "text", "since", "until", "fails", "next_at", "starts": [dates], "salt", "mark"}`. Dates are Unix seconds. `mark` tells two tokens apart.
Read it with `status(data, bot)` of `live.py`: `{state, why, text, since}`, or null when it never ran. After `until`, a state that is not `stopped` is no longer true, and `status` says `stopped` with `ended`.

| `why` | Meaning |
|---|---|
| null | It is online, or it connects for the first time |
| `network` | The connection was lost or refused. It tries again |
| `closed` | No open project uses this bot |
| `token`, `other_bot` | Discord refused the token, or it is the one of another bot |
| `intents`, `refused` | Discord refused what Director asks for, or the connection |
| `limit` | Too many new sessions today |
| `replaced`, `updated` | The token or Director changed. Another process follows |
| `ended`, `crash` | It was stopped, or an error stopped it |

It does not use a proxy (`HTTPS_PROXY`).

`DIRECTOR_A2A_DISCORD_URL`, `DIRECTOR_A2A_SLACK_URL` and `DIRECTOR_A2A_TELEGRAM_URL` replace the addresses for tests, on this machine only: any other value is an error. `scripts/ui-sandbox-lib/fake-a2a` answers for the three.

### Local models

A model that runs on the user's computer, for devs on small tasks, without a plan or a key. **Experimental**: it is tested on one computer, a Mac with an M2 and 16 GB.
It is not proposed as a lead: with the playbook and the agent's own instructions to read, each start would take it about two minutes. The user sets it up in **Settings → Agents → Add agent → Local model**.

`director-local` is the only door, for the screens, the lead and `director-acp`. It puts four modules of `mods/director/local/` together. Each has one owner, and none imports another:

| File | Owns |
|---|---|
| `local/__init__.py` | the errors, the files of the private folder, the key, reading and checking the list |
| `local-models.json` | the models that Director proposes |
| `local/catalog.py` | what this computer can run, the servers already here, a file of the user |
| `local/download.py` | bringing a model here, whole and checked, and deleting it |
| `local/server.py` | starting llama-server, its idle rules, its end |
| `local/trial.py` | the small task that says whether it works here |

llama.cpp itself is an entry of `runtimes.json`, `llama.cpp`, installed by `runtimes.py`. There is no second installer.

#### What must stay true

- **Only this computer can reach it.** The server listens on `127.0.0.1`, and a server of the user is accepted only on a loopback address. No option changes this.
- **A key, always.** Without one, llama-server lets any web page the user opens use the model. Director makes a random key once and keeps it in `key` (0600). The server gets it as the variable `LLAMA_API_KEY`,
  an agent as a variable of its own. It is never in an argument, a log, an error or an answer: `ensure` gives the path of the file, not the key.
- **The cache has a limit.** With llama-server's defaults, its own memory grew from 1.5 to 7.4 GB in ten minutes. With `--cache-ram 512 --ctx-checkpoints 8` it stayed under 2 GB with a real agent.
- **What belongs to the user is only read.** Director never starts, stops, updates or changes their Ollama, LM Studio or Llama app, never looks into their folders of models, and never copies, changes or deletes a file given with `--file`.
- **Nothing is sent about the computer.** The choice is made here, from a list that comes with Director. The only requests outside are those for the files the user accepted, with `Director` as the user agent, without a cookie or an account.
- **Only its own processes.** Director stops a process only when its pid **and** its start time are those it recorded. Never by name or by port.
  New records keep the local start time in `started` for watchers still running after an update. Director checks `mark` when present. It holds the Linux boot ID and process start ticks when available, otherwise the start time in UTC.
- **Nothing is downloaded before the user has seen it**: what, from whom, how big. `plan` says it, `setup` takes its hash.
- **"The model runs here", not "nothing leaves your computer".** The agent that uses it can still reach the network.

#### Files

Private folder `<appHome>/data/director/local/` (0700, files 0600). Writers hold its lock and replace the whole file.

| File | Content | Written by |
|---|---|---|
| `local.json` | `{version: 1, revision, mode, model, context, yours, trial}`. `mode` is null, `managed` or `yours`. `model` is a copy of the row chosen, so a new list changes nothing here. `yours` is what `look` gave | `director-local` |
| `setup.json` | the setup going on or not finished: `{state, step, done, total, rate, problem, model, context, accepted, new, before}`. `new` says this setup started a new download. `before` is null until the switch, then holds the previous `mode`, `model`, `context`, `yours` and `trial`. Both survive a resume | `director-local` |
| `setup.lock` | locked while a setup runs. The kernel releases it if the setup is killed | `director-local` |
| `setup.stop` | its presence asks the setup to end | `director-local` |
| `setup.log` | what the setup wrote when it failed | `director-local` |
| `key` | the key of the server | `local.key()` |
| `models/<id>-<revision>/` | the files of one model, with the first 12 characters of its revision. `<name>.part` while a file comes | `download.py` |
| `server.json` | `{watcher: {pid, started, mark}, server: {pid, started, mark}, port, model, context, ready, problem}`. `model` is the path of its file | `server.py` |
| `server.lock` | locked while the server is being started or stopped | `server.py` |
| `users.json` | `{users: [{name, pid, started, mark}]}` | `server.py` |
| `placement.json` | The server pid and the latest placement facts. Replaced on each load and cleared on sleep | `server.py` |
| `server.log` | Watcher errors and short explanations of known server errors. Replaced at each start. No trace or conversation text | `server.py` |
| `try/`, `try.lock` | the example, deleted at the end, and the lock of the one try at a time | `trial.py` |

#### The list

`{version: 1, checked: "2026-12-26", models: [...]}`. `checked` is the day somebody looked at the whole list. A model:

| Field | Meaning |
|---|---|
| `id`, `title`, `publisher`, `website` | its name here, and who trained it |
| `license` | the publisher's own licence, `MIT` or `Apache-2.0`. The page links to `website` for the text |
| `made_by`, `repo`, `revision` | who made the file, its repository on Hugging Face and the exact commit. The screen names `made_by` when it is not the publisher |
| `files` | `[{name, size, sha256}]`, in order. llama-server gets the first one and finds the others |
| `memory` | bytes used while it works, at each context: `{"65536": …, "32768": …}`. Measured when `tested`, else estimated from the size of the file and of the context |
| `recommend_from` | the memory in GB from which it is the one to propose. Null: only among the others |
| `tested` | null, shown as **Not tested by us**, or `{date, runtime, computer, passed, tries}` of our own runs with **this** file and this llama.cpp |

A row in use has also `source`, `list` or `file`. For a file of the user: `{id: "file", title, source: "file", path, files: [{name, size}], memory}`.

When `repo`, `revision`, `files` or a llama.cpp build changes, clear `tested` until a new trial.
`scripts/check-release` compares the rows with the last release tag and rejects an unchanged result for changed inputs.
The trial must name the pinned runtime version. `scripts/pinned update llama.cpp` clears the results when it changes the pin.
`local.listed()` refuses the whole list when a row lacks `revision`, `files` or `tested`.

#### `director-local [--data DIR] COMMAND` (`--json` everywhere)

| Command | Effect |
|---|---|
| `status` | the row below. Asks nothing outside this computer and does not wake the model |
| `models` | `{computer, models, recommended, reason, checked, old, found}`: what `computer`, `choose` and `found` answer |
| `plan [MODEL \| --file F]` | `{hash, model, items, download, disk, free}`, sizes in bytes. No change, no request. Without MODEL, the recommended one, or exit 5 with the reason. `model` is its row with `fit`, `context` and `why`. `items` is what is missing, each as `{name, title, version, source, url, download, disk}`: `mise`, `llama.cpp`, `model` |
| `setup [MODEL \| --file F] [--accept HASH] [--wait]` | does that plan in the background and answers with `status`. Exit 6 when something must be downloaded and there is no hash, 4 when the plan is another one now, when a setup runs or when a dev uses the model |
| `pause` · `resume [--wait]` · `cancel` | end it and keep what came · go on · restore the previous choice and delete only the new download. A finished llama.cpp stays. `resume` exits 4 while a dev uses the current model. So does `cancel` while a dev uses the new one. If a dev starts during the download, setup reports who is using the model and leaves it running |
| `use URL --model M` | a server that the user runs on this computer |
| `try` | the small task: `{ok, seconds, read, write, problem, at}`, also kept in `status` |
| `ensure [--for NAME --pid N]` | starts the server if needed, waits until it answers and gives `{url, model, context, key_file}`. `key_file` is null for a server of the user. The process N counts as using it until it ends |
| `stop [--force]` | stops it now. Exit 4 while a dev uses it, unless `--force`. It never stops a server of the user |
| `rm` | deletes the model and the settings, and says how many bytes came back: `{freed, revision}`. Exit 4 while a dev uses it. llama.cpp goes too, and mise when it fetched nothing else. If another install is going on they stay, without a user, and go with the runtimes nobody uses |

`work` and `watch` are the processes that `setup` and `ensure` start, not commands for people.

`status`: `{state, mode, model, context, url, memory, disk, users, trial, setup, problem, experimental, revision, placement?}`.

- Only a ready managed server has `placement`. Its `kind` is `gpu`, `partial`, `cpu` or `unknown`. Where known, `layers` of `total` went to the card and `devices` lists `{device, backend, free}`, e.g. `Vulkan0`, `Vulkan` and bytes free at load time. Metal uses shared memory.
- `label`, `details` and `advice` (or null) are for people. On one card, `short` means llama.cpp had to reduce device memory use. For partial or zero offload, suggest a smaller model that fits the computer and disk and leaves the server’s 1 GB margin on the card. Prefer one already tested.
- `state` is `none`, `stopped`, `starting`, `ready`, `asleep` (it gave its memory back and wakes by itself in a few seconds) or `failed`, with `problem`.
- `model` is null, also for a server of the user, or `{id, title, source, made_by, size, tested}`. `memory` is what it uses now, `disk` what `models/` holds, in bytes. `users` are names, such as `Dev #2`.
- `setup` is null or `{state, step, done, total, rate, problem, model}`: `state` is `running`, `paused` or `failed`, `step` is `runtime`, `model` or `try`, `rate` in bytes a second or null. It stands beside `state`: the model before
  keeps working while another one is downloaded.

A setup installs llama.cpp, downloads the model, stops the one before, starts the new one and gives it the small task. When the task passes, every other model in `models/` is deleted. When it fails, `trial` says so and the one before stays on
the disk: `setup` with its name goes back to it without a download.

Exit codes: 0 done, 1 error, 2 usage or refused value, 3 unknown model, 4 changed since `plan`, in use, or nothing to do it with, 5 cannot run on this computer, 6 something must be downloaded and the user has not accepted it. An error is one
sentence for the user.

#### Shared functions

In `local/__init__.py`, ready to use. `data` is `<appHome>/data/director`, `model` a row with `source`.

| Function | Effect |
|---|---|
| `local.home(data)` | the private folder |
| `local.read(data)` / `local.edit(data)` | `local.json` / the same to change, in a `with`: locked, then replaced |
| `local.read_note(data, name)` / `local.write_note(data, name, value)` | any other JSON file of the folder. Null when it is missing or damaged |
| `local.alone(data, name, wait)` | a lock file, in a `with`: a file descriptor, or None when somebody still has it after `wait` seconds (0). It lasts until its last holder ends |
| `local.key(data)` | the key, made the first time |
| `local.weights(data, model)` / `local.model_folder(data, model)` | the file for the server / the folder of a download |
| `local.size(model)` / `local.address(model, name)` | its bytes / where a file comes from |
| `local.started(pid, legacy)` / `local.alive(process)` | process start identifier (optional keyword `legacy=True` for an old local-time record) / whether `{pid, started, mark?}` still names that process |
| `local.listed(path)` | the list, checked, with `source` on each row |

Errors: `Invalid` (exit 2), `Unknown` (3), `Refused` (4), `CannotRun` (5), `NotAccepted` (6), and `ValueError` or `OSError` for the rest (1). `Stopped` is what a `show` raises when the user paused: clean up, then let it through.

#### Choosing

| Function | Effect |
|---|---|
| `catalog.computer(data)` | `{system, chip, memory, available, disk}`: `macos-arm64`, `Apple M2`, then bytes. `system` is named as in `runtimes.json`. `available` is the memory that apps could get now, `disk` what is free where `data` is. `CannotRun` where llama.cpp has no build: an Intel Mac, Linux with musl, macOS before 13.3. On macos-x64 with `hw.optional.arm64=1`, suggest native Python. Runtime selection still follows the interpreter |
| `catalog.fits(here, model, have)` | `{fit, context, why}`. `here` is what `computer` gives, `have` the bytes already downloaded |
| `catalog.choose(here, listed, today, have)` | `{models, recommended, reason, checked, old}`. Each row has what `fits` says. `today` is `2026-12-26`, `have` is `{id: bytes}` |
| `catalog.found(timeout)` | `[{kind, title, url, models: [{name, context, problem}]}]`: the servers already here |
| `catalog.look(url, name)` | `{kind, url, model, context}` for one of them |
| `catalog.from_file(path)` | the row of a file of the user |

- **Fits** (`yes`): `memory` of the model at that context is at most the computer's less 6 GB, and what is left to download at most the free disk less 10 GB. The context is 65,536 tokens, or 32,768 when only that fits.
- **`try`**: the same with 3 GB in place of 6. Else `fit` is `memory`, with a null `context`, or `disk`. `why` is one sentence with both numbers: "Needs 15.8 GB free: 5.8 for the model and 10 for your computer. You have 9."
- **Recommended**: among those that fit, the one with the highest `recommend_from` that this computer reaches. `reason` says why, or why none is.
- **8 GB**: nothing is recommended. `reason` is "This computer has 8 GB of memory. A model that can code would leave almost nothing for your other apps. We do not recommend it. Use an agent with a plan instead." The smallest one stays `try`:
  the screen shows it behind a small link, **Try a small model anyway**.
- **`old`** is true more than 90 days after `checked`. The page then says how old the list is.
- **Low memory now.** `available` below `memory` of the model does not change `fit`: other apps can be closed. The screen warns before the start.
- **`found`** asks `127.0.0.1` on 11434 (`ollama`), 1234 (`lmstudio`) and 9931 (`llama`) at the same time, with requests that only read and load nothing, and 1 s each by default. They are GET requests, and `POST /api/show` for an Ollama model that is not loaded. `context` is the one the server really gives, or null when it does not say.
  Ollama says it for a loaded model, or when the user chose one. Else it takes 4,096 on a small computer: Director counts on it only on a Mac with less than 23 GB, with Ollama 0.40.20 or later.
  `problem` is null or one sentence: Ollama gives 4,096 tokens by default on small computers, too few for an agent, and can lose tool calls of some models.
- **`look`** asks the same way. `kind` is one of the three, or `other` for another server with the OpenAI API. It refuses (`Invalid`) an address that is not `http://` on 127.0.0.1, ::1 or localhost, one that asks for a key, and a context known to be under 32,768. An unknown context counts as 32,768. A redirect is not followed. Both the Ollama list and the fallback list from `/v1/models` omit names ending in `-cloud` or `:cloud`.
- **`from_file`** reads only the header: `GGUF`, the title and what gives the memory at each context. `path` must be absolute. A link is allowed. A model made for less than 32,768 tokens is refused, and one made for less than 65,536 has only the key `32768` in `memory`.
- Linux uses the same rules. They were not tested there, nor with a graphics card that has its own memory.

#### Downloading

| Function | Effect |
|---|---|
| `download.have(data, model)` | the bytes here, finished or not. It counts what exists and does not read the files again |
| `download.fetch(data, model, show)` | brings what is missing. `show({done, total, rate})` for the whole model, in bytes and bytes a second |
| `download.remove(data, keep, only)` | deletes all but the models of the list `keep`, and returns the bytes. With `only`, considers just that model |

- HTTPS with `net.py`, from `local.address()`. A redirect is followed to HTTPS only.
- Each file goes to `<name>.part`, and goes on from its size with a `Range` request. An answer 200 in place of 206 starts it again. More bytes than `size` is an error.
- A finished file is checked against its `sha256`, then renamed. So a file under its own name is always whole and right. A wrong one is deleted: "The file is not the one we expected. It was deleted."
- It checks the disk before it starts, with the same 10 GB: `CannotRun`. A full disk or a cut leaves the `.part`: "The download stopped at 2.1 of 5.8 GB. What you have is kept."
- A cut is tried again three times, after 1, 5 and 15 seconds, before it is an error.
- `show` is called at least once a second, also while a file is being checked or no byte comes. When it raises, the connection is closed, the `.part` stays and the error goes through.
- `remove` works inside `models/` only and follows no link.

#### The server

| Function | Effect |
|---|---|
| `server.ensure(data, watcher, user, wait)` | the connection `{url, model, context, key_file}`, started if needed. `watcher` is the command to run, `user` `{name, pid}` or None, `wait` in seconds |
| `server.watch(data, program)` | what that command does, until the server has ended. `program` is the path of `llama-server` |
| `server.status(data)` | `{state, memory, url, problem, placement?}`, with the states of `status` except `none` |
| `server.users(data)` | the names whose process still runs |
| `server.stop(data)` | ends both processes and returns when they have. Nothing to stop is not an error |

The command Director starts. `-c` is `context` and `-m` is `local.weights()`:

```text
llama-server -m FILE --host 127.0.0.1 --port PORT --alias local -c 65536 -np 1 -ctk q8_0 -ctv q8_0 --reasoning off
  --cache-ram 512 --ctx-checkpoints 8 --cors-origins localhost --no-ui --offline --verbosity 4 --log-jsonl --sleep-idle-seconds 300
```

- **What it gives and gets.** `url` is `http://127.0.0.1:PORT/v1` and `model` is `local`. The key goes in `LLAMA_API_KEY`. No variable of the user starting with `LLAMA_`, `HF_` or `GGML_` is passed: they change these settings.
- **Placement.** Leave llama.cpp’s automatic fit on. At verbosity 4 the watcher reads JSON lines up to 4 KiB and keeps at most 24 facts from the current load. Only a final offload count with a recognized hardware device confirms graphics use. Zero layers, or a host-only fit with a CPU model buffer, confirms processor use. A device listing or a CPU buffer alone proves neither. Sleep and reload start a fresh reading.
- **Ready** when `GET /health` answers 200. Then only `GET /props` with the key says more: `is_sleeping`, and that this server is ours. Both leave a sleeping model asleep. Anything else wakes it.
- **Two processes.** `ensure` starts `watcher` in a session of its own, so closing Herdr or a dev does not end it. The watcher starts llama-server as its child and records both in `server.json`. Two `ensure` at once start one server.
- **The port** is a free one, tried again first the next time so that a running agent finds the server again. When another program has it, the watcher takes another one, three times at most.
- **Idle.** After 5 minutes without a request it gives its memory back by itself. The next request loads it again and reads the whole conversation: 70 seconds for 10,000 tokens on an M2. After 15 minutes without a user, the watcher stops it. A user is a process: it stops counting when it ends, even killed. Each `ensure` starts the 15 minutes again, also without a user.
- **It ends by itself during work**: `state` is `failed` and `problem` is "The local model stopped." with a short explanation when the watcher recognizes the error. The next `ensure` starts it again. The watcher does not, so a fault never loops. The agent tries again for about a minute, then `director-acp` says that the model stopped answering and that a message starts it again. The conversation is kept.
- **A watcher that was killed** leaves the server, which then never stops by itself. `status` and `stop` know it from `server.json`. `ensure` keeps it while somebody else uses it, else starts a new one with a watcher.
- **Another model or context** than the one that runs: `ensure` ends that one first.
- **`stop`** asks with SIGTERM and insists with SIGKILL after 5 seconds, on recorded processes only.
- It is never started at login. The computer asleep: the work pauses. What the agent does then was not tested.

#### Try it

`trial.run(data, connection, show)` gives `{ok, seconds, read, write, problem}`: the time in seconds, and tokens a second read and written, or null when the server does not say. `show({done, total})` counts the turns.

- The model gets five tools over `/v1/chat/completions` (list, read, edit, write, run the test) and a folder with two files: a function with two faults and its test. `ok` when the test passes and is unchanged.
- The tools work inside `try/` only, by plain file names. No tool runs a command. **Run the test** starts the test of the example, so also what the model wrote in it: in a Python with `-I`, without the user's variables, for 10 seconds and 1 MB of output at most.
  It is not a sandbox, no more than a dev's own commands.
- It ends as soon as the test passes. At most 20 turns and 5 minutes. `problem` says what happened, such as "It stopped before the end.", "It did not call the tools correctly.", "It changed the test instead of the function."
  or "It was too slow: 5 minutes were not enough."
- The key comes from `connection["key_file"]`. A `show` that raises ends it, also during an answer. `try/` is deleted in every case. A second try at the same time is `Refused`.

#### From the server to a dev

Once `local.json` has a `mode`, `director-agents add local-model` adds the agent `acp:local-model`, **Local model**. It is one of the [ACP agents](#acp-agents), and it runs OpenCode, from the registry, apart from an OpenCode that the user added.
`LOCAL_AGENT` and `local_start()` in `director-agents` hold its name and its settings: another agent is a change there. `list` does not offer it in `agents`. Without a `mode`, `add` exits 5 and its row is `missing`.

- **Start.** `director-acp` writes "Starting the local model" and runs `director-local ensure --for "Dev #2" --pid <its own pid>`: the model stays there as long as the dev. `director-dev` gives the name in `DIRECTOR_DEV`. Then
  `director-agents resolve local-model --connection JSON` takes that answer. `resolve` adds `model`, the one that must be in use, and `env_files`, the variables whose value is in a file. A null in `env` removes a variable.
- **The key** goes from its file to the variable `DIRECTOR_LOCAL_KEY` of the agent, and nowhere else. A server of the user has none.
- **Always the local model.** Without `--connection`, or when it does not name a model and a loopback address, `resolve` exits 2 and downloads nothing. The settings allow this provider only. When the session opens on another model,
  `director-acp` stops the agent before any message, and it does the same if the model changes later: with another one, the code would leave the computer.
- **Its own settings**, in `acp/local-model/`. The user's settings for OpenCode, those of the project and every `OPENCODE_` variable are neither used nor changed.
  Its `config/AGENTS.md`, written at each start, takes the place of the user's `~/.claude/CLAUDE.md`. It says to read the project's `AGENTS.md`, to commit, to write the report and to stop. No skill is offered, the user's or its own.
  OpenCode keeps its logs and its snapshots of the code in `~/.local/share/opencode`, also when the user has an OpenCode.
- **It cannot push** with `git push`: OpenCode refuses the command and the model reads the refusal. This stops a mistake, not somebody who wants to go around it: `git -C . push` and a script still pass.
- **One dev at a time**, in all projects: the server has one place. A second one gets exit 75 and the name of the first, as for a dev slot. Devs on other agents keep their places.
- **Only when it is named**, with `--engine acp:local-model`, and allowed in the project. It is never the default agent, never chosen by Spread load, never picked for a teammate who has other agents, and never a lead.
  `director-dev engines --json` says `only_named: true` on its row. It takes no `--model` and no `--effort`.
- **A turn has limits:** 30 minutes, without the time spent on questions, the same action with the same input five times in a row, or three different ones at most among the last twelve. `director-acp` stops the turn, says why and that the work is kept, and its state is `error` (exit 3 for the lead).
  An agent that ignores this is ended. What was waiting to be sent waits, and only a new message or Enter goes on. "Change the code, run the test" is not stopped: each change is another action.
- An answer can take minutes: the agent waits 30 minutes for one.

### HTTPS certificates

Some Pythons come without root certificates (python.org's on macOS until its installer script is run). `mods/director/net.py` gives every HTTPS client the same verified context: Python's own store when it has
certificates, else the first readable system bundle. On macOS it adds the public roots of the system keychain, because `/etc/ssl/cert.pem` lacks recent ones. It never turns verification off. With no bundle at all, the error names the fix.
`SSL_CERT_FILE` and `SSL_CERT_DIR` win: when they are set, nothing is added to them or used in their place.

A copy of `director-agents` in `~/.local/bin` has no `net.py` beside it and uses the installed mod's.

Use `build_opener(net.HTTPS(), …)` with `urllib`, which covers redirects, or `net.context()` anywhere else. A missing bundle is a `URLError`.

### Concurrent devs per project

Settings → Dev team → **Max concurrent devs** writes `projects[<root>].dev.max_concurrent` in
`state.json` as a positive safe integer. Clearing the field removes the key. Missing, null or
`""` means unlimited. There is no config default or launch override. Swap keeps the project limit.
An unreadable state or invalid limit prevents a new launch (exit 1).

`director-dev start` and `run` check the current limit under `dev-number.lock`, using the same
live project terminals as number allocation. Each dev, including a starting, idle, blocked or
unnumbered dev, holds one slot until its terminal exits. Reusing the verified live slug costs no
extra slot. Lowering the limit never stops a dev. Dry runs skip admission. At capacity a new
launch exits **75** before removing or creating a terminal, sending a brief or updating tickets.

Dev team and Board show live devs against the limit. At capacity the Board marks
unpaused `todo` tickets assigned to a dev with no `waiting_on` and no live dev of their own as
**waiting for a dev slot**. Imported, unsent requests keep **not sent**. This hint is computed
from current capacity. The lead records the refusal in a comment and rechecks ready tickets
when a dev exits. Neither the hint nor the comment authorizes work.

### Waiting for memory

**Settings → Dev team → Wait for memory** is on unless `projects[<root>].dev.check_memory` is `false`. Under the same lock, after the slot check, a new launch needs 1,024 MiB available. A dev takes about 0.5 to 1 GB before tests. Linux uses `MemAvailable` and raises the minimum to 2,048 MiB only when `/proc/pressure/memory` reports `full avg10` of at least 10%. macOS uses `sysctl` for `hw.memsize` and the available percentage from `kern.memorystatus_level`. Missing readings never prevent a launch.

Exit **75** gives the numbers and asks the user to close some apps. The lead keeps the ticket in `todo`. Each refusal replaces the private reminder `events/<sha256(root)>.memory`. With **Wake on events** on, an idle lead and no other batch, the tab checks at most once every 15 seconds. Once the check passes or is turned off, it sends a fixed event asking the lead to recheck authorized work in **To do**. Only a successful send clears the same reminder. No dev has to exit, and the next launch checks again.

### Spread load across providers

Settings → Dev team → **Spread load across providers** writes `projects[<root>].dev.spread_load` in `state.json`.
It is on by default: only the boolean `false` disables it. It is per project only: there is no global or
`config.json` default. Unticking the box saves `false`, ticking it removes the key.

It applies when `director-dev start` or `run` launches a new dev without `--engine`, `--model`, `--effort`
or `--account`. The last three belong to one engine, so any of them keeps the default engine.

- Candidates are the allowed engines that are installed and have full support, the allowed added agents (see ACP
  agents) except those waiting for sign-in or with nothing to run, plus the default engine.
  It never widens what is allowed. A candidate whose settings do not resolve for the request (for example
  `--mode auto` unsupported or unavailable) is skipped. If none resolves, the default's error is reported.
- A candidate that is surely signed out is never picked, nor for a teammate. The line says `codex signed out`. If all are, the start exits 2.
- When the default is the only candidate left there is nothing to choose: no usage lookup, no line, the
  start runs as with the box unticked.
- Each candidate's **used** value is the highest percent among the windows with `stale: false` that
  `director-status --profile <engine> --account <dir|default>` reports for the account that dev would run on.
  A report less than six hours old counts in full, even with `show_age: true`. A passed reset counts as 0 % at any age.
- **Score** = used + 10 per live dev on that engine, in every project, on any account. Unknown usage,
  including a failed or timed out lookup (5 s), counts as 50 and never fails the launch.
- With only stale windows, usage counts as unknown. Only on equal scores does the highest stale percent
  break the tie (lower wins, 50 for candidates without that hint). An old report never excludes an agent.
- An engine at 95 % used or more is skipped unless all are. The lowest score wins. A remaining tie goes to the
  default engine, then `codex`, `claude`, `agy`, then added agents in the order added.
- Usage is read before `dev-number.lock`, the choice and the dev count under it, so starts launched together
  in one project count each other. Starts launched at the same moment in different projects may not.
- A live dev of the same name keeps its engine: it is reused, with no new choice.
- One line on stderr gives the pick, for example
  `Spread load: claude (44% used, 0 devs running); codex 90% used`. `--dry-run` shows the same pick.

Without a choice to make (`--engine`, `--model`, a single candidate), `start`, `run` and `give` ask `director-status --profile` once before
they start anything. If the agent is surely signed out they exit 2 with the command to type. A live dev of the same name is reused all
the same, and `--dry-run` of a named engine does not ask.

It switches providers, never accounts: each engine keeps the account its settings give it.

### Engine review for devs

`auto` follows the same dev mode precedence as `safe` and `yolo`. Settings saves it in
`dev.agents[<key>].mode`. It never changes `lead.integration`. The lead cannot use this profile,
so Swap is disabled while the default dev uses it. The lead handles remaining prompts (exit 3).

| Dev | Native options | Scope |
|---|---|---|
| Claude Code | `--permission-mode auto` | Claude reviews tool requests. External paths may require approval. Director adds no sandbox. |
| Codex | `--approve-for-me` | Codex reviews approval requests for the initial conversation with workspace-write. External writes can require approval. |

Folder trust, account, model, effort, status line and Herdr TUI rules still apply. Director grants no
extra directories, including for a brief or report outside the worktree. Only direct engine commands
with simple environment prefixes and verifiable options qualify. Wrappers, conflicting options,
unverified CLI versions, Antigravity and basic engines cannot launch with `auto`.

For Claude and Codex, `director-dev engines --json` adds `auto_flags` (the native argv above when
verified, otherwise `[]`) and `auto_error` (empty or a reason). Settings offers Engine review only
when verified. It also checks the selected Claude model for an explicit `auto_permission_mode`
of `unavailable`. An unavailable saved choice stays visible as a warning until changed. Both launch
and dry run pin the CLI path checked with local help and refuse an unsupported mode with exit 2
before contacting Herdr. There is no automatic retry with another profile.

## Install: `install.sh` and its manifest `data/director/install.json`

`install.sh` puts `mods/director` → `$HERDR_APP_HOME/mods/director`, `mods/director/lead` → `data/director/lead`,
`skill/director/SKILL.md` and `mods/director/lead/LEAD.md` → `$CLAUDE_SKILLS/director/`,
`skill/director-issues/SKILL.md` and `mods/director/lead/ISSUES.md` → `$CLAUDE_SKILLS/director-issues/`,
and (unless `--no-bin`) `mods/director/bin/director-*`
→ `$DIRECTOR_BIN` (default `~/.local/bin`: a convenience for the user's shell; the mod runs its tools from its own
folder). `--link` symlinks instead of copying.
Options are not remembered: an install without the previous `--link` or `--no-bin` prints what that changed. It merges one `programs.director` entry into `programs.json` and a
`"mod:director"` section into `keys.json`. The menu runs the absolute path of the mod's `bin/director-open` with
`--menu`. For a Herdr home other than `~/.config/herdr-app`, it appends `--home` and the absolute home path
as separate arguments. Herdr terminals can start without `HERDR_APP_HOME`.

- Both modes link `skills/director` and `skills/director-issues` in detected extra Claude account folders
  and those configured under `accounts.claude`. Only create absent links or retarget unchanged
  manifest-owned links. Never adopt an existing foreign link, even when the target matches.
- Skip and report foreign `director-*` shell commands and foreign or edited skills, even with
  `--backup` or a pre-manifest install. Skip each affected skill as a unit (both files and account links).
  A foreign Director command inside an installed mod stops the install before replacement because
  the lead uses that directory first on PATH. The message says to move the folder.
  `--check` verifies all bundled tools, both skill entry points, the playbook and its chapters.
- **Before any change** it checks `herdr-app`, `hc`, `git`, `python3` ≥ 3.9, runs `herdr-app check`, reads both
  JSON files (invalid JSON or a non-object stops it), and plans every path. Destinations that overlap the checkout
  are refused. One engine is enough for both roles in Settings. If neither Claude Code nor Codex is found,
  the installer warns and still completes.
- **Ownership** is the manifest: a path is replaced only if the manifest lists it unchanged (or it already holds
  exactly what would be installed). A listed path changed since is copied to `data/director/backup/<stamp>/` first.
  An unlisted path is refused (exit 1, nothing changed) unless `--backup` copies it there. One exception: without an `install.json`, a real folder `mods/director` whose
  `mod.json` has the `id` `director` is a copy made by hand or by an agent, as from Herdr's gallery. It is copied there without `--backup`, whole, and stderr says where. An `install.json` without
  `files` (installers before the manifest) makes the standard destinations Director's: links are replaced, copies
  backed up. Replacements are staged on the destination filesystem. JSON files are written through a
  temp file + rename (a symlinked file keeps its link, its target is replaced, its mode kept), and only if
  their content changes.
- **JSON entries**: in `programs.director` only Director's keys are set, and only those still holding what Director
  wrote last or already
  holding the value to install (other fields and your edits stay); `mod:director` keys are set only while absent or unchanged.
- **Pruning**: listed paths no longer installed (a tool gone from the source, the bin copies after `--no-bin`) are
  removed if unchanged, otherwise left in place and dropped from the manifest.
- For `programs.json` and `keys.json`, the installer records `created: true` when it creates a file or finds
  a regular file containing only an empty JSON object (`{}` with optional whitespace), as left by older
  uninstallers. Reinstalls preserve this record for regular files. The installer updates symlink targets
  but never marks a symlinked file as created or deletes the link or its target.
- `--uninstall` removes the listed unchanged paths, the unchanged JSON entries, empty managed skill folders, the
  manifest and this checkout's hooks. It deletes a regular `programs.json` or `keys.json` only if the resulting
  object is empty and the manifest records `created: true` for that file. Older manifests without `created`
  leave those files in place. The manifest goes last: a stopped uninstall keeps it, with the `files` that remain
  (even none), so another `--uninstall` finishes. Each path is compared with its fingerprint again just before it goes, then moved to
  `data/director/removed/<stamp>/<i>/` and compared there. One that changed goes back and is named. If its name was taken meanwhile, it stays in that folder, and the
  uninstall says where on stderr. What did not change stays there too, because a program that had a file open can still write to it. `files.json`, written before the first move, is
  `{path there: fingerprint}`. The next install or uninstall deletes the entries of a list older than a day that still have their fingerprint, and names the others. Links go at once.
  A path on another disk than `data/director/` waits beside its folder instead, in `.director-<stamp>/<i>/`. It keeps `config.json`, `state.json`, tickets, backups, changed files
  and the gpui-shell cache from `herdr-app check`.

```json
{
  "schema": 3, "version": "0.1.0", "commit": "<full Git OID>", "commit_date": "2026-12-17T13:45:00+01:00", "dirty": false,
  "mode": "copy", "installed_at": 1797497030,      // read by the mod (bar: version, commit, date, mode)
  "options": { "bin": true },
  "destinations": { "bin": "/abs/bin", "skills": "/abs/skills" },
  "rollback": ".publish-…",                      // optional, under data/director
  "package": "brew upgrade … && herdr-director setup",  // only from a package, see "Director from a package"
  "created": { "programs.json": true, "keys.json": false },
  "files": [{ "path": "/abs/dest", "label": "bin/director-dev",
              "fp": { "kind": "file", "digest": "<sha256>+x" } }],  // or {kind: link, target} / {kind: dir, files}
  "json": { "programs.json": { "name": "Director", "…": "…" }, "keys.json": { "ctrl-s": "director.save" } }
}
```

For a copy, the installed version is the manifest's `version`. For a link, read `VERSION` in the
source checkout and fall back to the manifest if no valid `X.Y.Z` can be read. The manifest
remains a snapshot of the last install.

**Publication during use.** Installer, automatic reinstall and updater take an exclusive advisory
lock on `data/.director-install.lock`, then `data/director/install.lock` before reading installation state. Keep it through the pull,
publication and hook writes. Nested installs inherit the locked descriptor.
`director-update check` and `changelog` take both locks shared: they wait for an installation, but projects still open during a lookup.
Only one `changelog` at a time fetches (a lock on the clone folder).
An update waits for sends that may be under way. It names a private file it cannot read. An events file untouched for 200 s holds no send, readable or not.
A run that has to wait says so on stderr, only when that is a terminal. The separate data
directory lock still serializes account registrations with manifest writes. Save absolute
`destinations.bin` and `destinations.skills`. Recover older paths from consistent manifest entries.

Verify staged fingerprints before publication. Keep the mod outside `mods/` while staging.
Swap existing mod and mirrored lead directories atomically on macOS and Linux where supported.
Other files and links use atomic replacement. Each pathname stays available independently.
If exchange is unavailable, two renames are allowed only after confirming no live Director
session. Otherwise retain staging and defer. Verify published paths before committing the
manifest. `./install.sh --rollback` restores the previous copy payload and version metadata
after checking for intervening edits. Preserve settings, queues, account registrations, hook
choices and JSON customizations. When rollback removes a newly introduced skill, retire only
unchanged managed links to it and remove its directory only if empty. Identical reruns preserve
the previous payload.
The rollback directory contains `previous.json` with release metadata, ordered `changes` and the
account `links` of that attempt. Write it before staging anything. A run that only adds account links writes
one too, deletes it at the end and keeps the saved rollback. Each numbered item holds the displaced
payload for that zero-based index. On failure, or on SIGINT, SIGTERM or SIGHUP before the manifest is
written, restore already published paths, `programs.json` and `keys.json` only if they still match the
attempted update. Keep the staging directory for inspection until the next run, unless it stopped before moving anything: delete it then. Retire the last verified
rollback after a successful replacement or rollback.

**Interrupted runs.** Before planning, every action undoes each `.publish-…` attempt the manifest does not
name, newest first. A path is restored only if it holds exactly what the attempt recorded and the manifest
does not already describe it. Edited, foreign and since removed paths stay as they are and follow the usual
ownership rules. So do the `bin/` paths of an attempt older than a manifest with `options.bin: false`.
Then delete the attempt and its `.stage-…` folders, only if everything in them is a recorded copy. The checkout and Git hook baseline remain at the pulled revision.

**Guide checks**. Only `--link` installs `hooks/commit-msg-docs` as `commit-msg` and `hooks/pre-push` as `pre-push`, for the clone
and all its worktrees. It skips them when `core.hooksPath` is set. An existing hook moves to `<name>.pre-director` and runs first with
its arguments and stdin. A failure stops the commit or the push. Each hook runs the script of the worktree it is in, and does nothing
in one that has no such script. Without `python3` it says that nothing was checked and lets Git go on.

- `commit-msg` runs `scripts/check-docs --staged --message FILE`. It reads the index, not the files on disk. `docs/docs.json` gives, for
  each page, the code it `covers`. A commit that touches covered code needs a change to one of its pages, or a line `Docs: <reason>` in
  the body of its message. Merges are exempt, a revert takes back what the reverted commit said, an amended commit is read as a whole,
  and `fixup!`, `squash!` and `amend!` commits wait for the push.
- `pre-push` runs `scripts/check-push REMOTE` with Git's list of what leaves. For each branch it runs `check-docs` on the commits that
  no main branch of a remote has, and `check-release` on the files of the last one. Deleted branches and tags are skipped.

The files as a whole are checked each time too: links, pictures, and the names that `names` in `docs/docs.json` places in a page.
`--no-hooks` controls auto-update only. `--uninstall` removes the unchanged wrappers and restores the originals.

**Auto-update** is opt-in per checkout: `--hooks` installs `hooks/auto-update` as `post-merge`, `post-checkout`
and `post-rewrite` (an existing hook is kept as `<name>.pre-director`, run first with its arguments and stdin; its
exit status is the wrapper's; one left aside by an interrupted install is chained again, or put back by
`--uninstall`) and writes `<gitdir>/director-install` (NUL-separated: `director-hooks-3`, last
installed commit, mode, `yes|no` bin, the three destinations). A plain install keeps that state; one left by an
older installer (no `director-hooks-3`) is removed. On a Git update the hook compares the last installed commit
with HEAD over `install.sh VERSION hooks migration mods/director skill`. It skips unchanged trees and reports
comparison errors. Changes to `install.sh`, `hooks/`, `migration/` or the updater require review before a manual
install. Otherwise the hook lists the changed files and repeats the install. `DIRECTOR_NO_AUTO_UPDATE=1` skips one update.
`--no-hooks` / `--uninstall` remove the state and, when no other checkout of the repository still has one,
put back the original hooks (a wrapper that is not a version of `hooks/auto-update` is left in place).

### Maintenance and first use

From the installation clone, `./install.sh --upgrade` fetches the configured upstream and
runs the guide against that revision. The same guide can run directly from Git before the
first pull. It binds the plan to the clone, home, explicit local session and upstream commit.
Only a positive answer starts preparation. Once a transaction exists, retry and rollback use
the saved private helper.

The preparation helper verifies the manifest revision and records an independent recovery
generation before advancing a linked checkout. The installer refuses mixed layouts. The
`--migrate --session NAME` operation pins the local core identity and requires a closed window,
a drained terminal inventory and no active claims. It journals the directory move, settings,
versioned pane edits, drafts, payloads, account links, Git hooks and finally the manifest.
A pending event retains its identity in the private queue.

The mod checks the project before enabling layout, restart and delivery. The CLI and watcher
use the same installed `migration/runtime.py`. Each migrated root has a binding in the private
generation and a separate journal in the common Git directory or non-Git root. The home lock
precedes the project directory lock. An exclusive installer or active maintenance blocks first
use immediately. The installer reloads the mod before releasing the lock, so an open pane retries
that refusal, or a project lock held by another command, every two seconds for up to five minutes,
until it closes or its folder changes. After any other failure it shows the reason and checks again
every ten seconds. The bar also follows the lead at once when it returns to another project. Delivery,
restart and layout stay off until a check passes.
Commands wait up to three seconds for the project lock and recheck the binding and metadata after
acquisition. A busy root is deferred independently.

On first creation after an upgrade, check tracked metadata and legacy refs and register an
empty journal for rollback. There, and before the first move of a project with old metadata, record
existing `director/*` branches so rollback leaves them in place. Ordinary access in a standard checkout checks the binding and journal without running
a Git migration preflight. A pending migration or rollback still requires full discovery.
The project adapter
uses Git worktree moves, branch renames and exact record edits. On downgrade it inventories
current work again and retains subsequent edits. Unexpected ownership or changed publication
fingerprints require reconciliation. A subsequent copy update takes priority for payload rollback.
The original source checkout is never reset.

## First install: `get.sh`

`curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh`. POSIX `sh`. Everything is in functions and the last line calls
the first one, so a cut download runs nothing. Options: `--yes` (no question), `--help`.

1. **Look.** System, processor, Git ≥ 2.31, Python ≥ 3.9, Bash, `herdr-app` ≥ 0.1.21, `hc`, Director. On macOS `git` and `python3` may be Apple's
   stand-ins, which open a window when they run: it asks `xcode-select -p` first.
2. **Stop, with one sentence and nothing changed,** when it cannot go on: Windows, a processor Herdr has no version for, `sudo`, no terminal
   for the question without `--yes`, tools too old, Herdr too old or not finished. On Linux missing tools end it too, with the exact command of the package manager.
   It never runs `sudo`.
3. **Say** what is there (`only its files` for a copy of the mod that its installer never completed, which it will replace), what it will install and from where, and always that agents run commands without asking and without a sandbox. Then one question, read
   from `/dev/tty`. Anything but yes changes nothing.
4. **Install** what is missing, in this order: Apple's Command Line Tools (Apple's own window), Herdr with its official installer
   (`https://releases.herdr.dev/app/install.sh`, never a copy of ours), Director.
5. **Director** is cloned in `${XDG_DATA_HOME:-~/.local/share}/herdr-director`, on `main` at its last release, so `director-update` works there.
   A release is the newest `vX.Y.Z` that `git ls-remote --tags origin` lists on a commit of `origin/main`. A tag of the clone alone counts for nothing.
   The clone is made in a new folder beside it (`herdr-director.part.XXXXXX`) and moved when it is complete, only if the name is still free. A stop deletes that folder.
   Any other `herdr-director.part*` is named and never touched. Then `herdr-director setup --asked`.
   A folder left by an earlier stop is first brought to the last release, fast-forward only: a changed tracked file, commits of its own, an ignored file in the way or no answer from `origin` end it. A release from before `herdr-director` is installed with its own `install.sh`.
   A folder already ahead of the last release is not installed: it stays as it is and the script says what to do.

A Director already installed, wherever its folder is, is updated with `herdr-director update --release`: always to a release, never to what `main` has after it. One installed before that
option existed is updated with the `director-update` of the last release, and the script then says the same as `herdr-director update`. For a package, `herdr-director update` says what to type. There is never a second clone. The same line goes on after a stop at any step.

## `herdr-director`

For people, so it prints sentences, not JSON. It is in `mods/director/bin/` and, for a clone, in `$DIRECTOR_BIN` like the other commands. Its source folder is the one
its real path is in, else `source` of `install.json`. Exit codes: 0 done, 1 refused or failed with the reason on stderr, 2 wrong usage.

| Command | Effect |
| --- | --- |
| `setup [--yes]` | checks Git, Python and Herdr, says what it will do and that agents run commands without asking, asks once, installs Herdr if it is missing, runs `install.sh` with the options of the last install, says what to do next and offers to open Herdr. `--asked`, for `get.sh`: the question was answered |
| `update [--release \| --upstream]` | `director-update apply`, in words. For a package, the command to type, exit 1. `--release`, for `get.sh`: latest release on the branch. `--upstream` includes unreleased commits |
| `uninstall [--dry-run] [--json] [--project ROOT] [--everything] [--remove ID] [--discard ID] [--yes]` | preview, choose and remove Director. Keeps data by default. Prints the package command without running it |
| `doctor` | what is there and what is missing, one line each. Changes nothing. Exit 1 when something Director needs is missing or an update was refused or interrupted |
| `open` | opens Herdr, or brings its window to the front |

Without a terminal, changes by `setup` and `uninstall` need `--yes`.

`uninstall.py` builds the same list for the terminal, the project menu and Settings. `--dry-run` never applies.
`--json` alone prints that preview as `{preview, projects, agents, groups, kept, reasons, package, selected, report}`. A group has `id, owner, title, bytes, items`.
A copy also has `branch, tip, base, verified, commits, files, protected`. Repeat `--project`, `--remove` or `--discard` for several.
`--everything` excludes protected groups. Only `--discard ID` or an explicit choice plus separate confirmation can include one.
Briefs, rounds, answers, logs and Director's records go with notes. List `.director/runs/<slug>/left/` and `left-<number>/` separately under `reasons` as “Local files saved from a copy.” Never enter them or offer them for removal. Other regular files in `.director/runs/` form a protected group per project
with `count` and `files`, largest first. The terminal and dialog show up to five names per row. Terminal JSON and the report keep all names and group kept paths by reason.
The dialog requests `--dry-run --json --short`. Each group and reason has `total` and up to five `items`, with the largest files first.
`kept` is then a count. The `preview` digest covers the same full list in both forms.
The screen passes the preview digest back with `--preview` and, after that second confirmation, `--confirm-work`. A changed list stops it.
`--detach` starts a new session and returns `{result}`, the private log path. The command also detaches if it will stop its own `HC_TERMINAL_ID`.
`--yes --json` and the detached report include `{removed, groups, agents, selected, kept, reasons, package}` on success.

Stop the verified local terminals, [keep-awake timers](#keep-awake-timers), model server, workflow bridge, managed n8n and A2A listeners before removing data.
Both previews include `awake: true` only while a timer holds its lock. Only empty, single-link files matching `awake-[0-9a-f]{32}\.lock` directly in the data directory
belong to **Settings, team and history** as timer files. Even when keeping data, unlink active timers and wait up to three seconds for their original locks to clear.
Check file identity, ignoring the timestamps changed by a pulse.
The preview discounts the processes of those terminals and their descendants. After stopping them, wait up to two seconds for a copy to become idle and check all processes again.
Check the main checkout, worktree registration, run record and branch creation again before removal. Without proof of creation, protect
a lone `director/<slug>` branch or its matching registered copy in `.director/worktrees/<slug>`. Locked, moved and busy copies stay.
Changes, untracked files and unmerged commits protect the copy. Ignore only Git-ignored files in recognized build caches or identical at the same path in the main checkout.
Check reachability from local branches outside `director/*` and remote-tracking branches. Verify the covering refs and the listed tip in the same Git transaction that deletes the branch.
Remove only a matching final exclude line after project data goes.
The installer holds its usual locks through its part of removal. Selecting backups also clears unchanged files it would keep for a day on the same disk.
`install.sh --uninstall` alone remains the installer operation. With preview or selection flags it forwards to the guided command.

**Only the mod's files.** From a copy of `mods/director` without `install.json`, `setup`, `update` and `doctor` exit 1 with `Only Director's files are in Herdr…` and the line that runs `get.sh`.
`uninstall` exits 1 and names the folder to delete. Nothing is changed.

**Herdr missing.** `setup` alone installs it. It downloads Herdr's official installer, the same address as `get.sh`, whole, to a private temporary file, runs it with `sh`, looks again, then goes on with Director.
It refuses what `get.sh` refuses, with nothing changed: a Mac with an Intel processor, a processor Herdr has no version for, a Herdr on the Mac that was never opened, `sudo`. It never replaces a Herdr that
is too old, not finished or does not start. The installer needs `curl` and `tar`: without them it refuses too. If the installer fails, does not download or leaves no Herdr that starts,
Director is not installed, the exit code is 1 and the same command goes on later. `doctor` and `open` only name `herdr-director setup`.

## Director from a package

A package (Homebrew, mise, apt, dnf) puts Director's files in a folder that is not a clone and that Director never writes to. The user then runs `herdr-director setup`,
which installs Herdr if it is missing. The package never does: it runs as root, or without a question.

What a package must hold:

- `install.sh`, `VERSION`, `CHANGELOG.md`, `LICENSE`, `hooks/`, `migration/`, `mods/`, `skill/`, as in a release, with their executable bits. No `.git`.
- **`PACKAGED`**, at the root: one line, the command that updates the package: ["The files of a release"](#the-files-of-a-release) has the four. 200 printable characters at most. It is shown, never run.
- `herdr-director` on the `PATH`: a symlink to `mods/director/bin/herdr-director`, not a copy, because the real path gives the folder.

The files belong to the user or to root, and are not hard links. They may be read-only: the installed copies are made writable for the user.

`install.sh` run from there:

- Saves `"package": "<the line of PACKAGED> && herdr-director setup"` in `install.json`, and an empty `commit` even when the folder is inside another Git checkout, as Homebrew's is.
  A clone has no `package`. A folder with neither `.git` nor `PACKAGED` is treated as before: `director-update` says that it is not a clone.
- Does not copy `herdr-director` to `$DIRECTOR_BIN`: the package has it. It removes the copy of an earlier clone.
- Refuses `--link` and `--hooks`, which need a clone.

`director-update` reads `package`, not the folder: an upgrade may delete the folder of the version before. `check` asks GitHub for the tags without a clone and returns `available: false`, always, with
`command`: what to type when `latest` is newer than `current`, else null. A clone has no `command` in its answer. `apply` exits 1 with that command and changes nothing.
The bar and Settings then say that the version is out and copy the command. They have no Update button.

## The files of a release

`scripts/package X.Y.Z OUT` makes them from the tag `vX.Y.Z`, never from the files on disk. The same tag gives the same bytes: names in order, the date of the tagged commit, root as the owner. The archive
and the .deb are not compressed, so that they are the same on every system. The rpm is the same with the same rpmbuild. `OUT` must be new or empty. `--no-rpm` leaves the rpm out.

| File | Content |
| --- | --- |
| `herdr-director-X.Y.Z.tar.gz` | One folder with what a package must hold, and `bin/herdr-director`, a link: mise puts `bin/` on the `PATH`. `PACKAGED` is mise's. Homebrew's formula uses the same archive, writes its own `PACKAGED` and leaves `bin/` out |
| `herdr-director.deb` | `/usr/share/herdr-director`, a link in `/usr/bin` and the license in `/usr/share/doc`. For every processor. Needs bash, git ≥ 2.31 and python3 ≥ 3.9. No script, no version in its name, not signed, as the rpm. Its `Maintainer` is not a real address: write on GitHub. Its fields are in `packaging/deb/control` |
| `herdr-director.noarch.rpm` | `/usr/share/herdr-director` and a link in `/usr/bin`. Needs bash, git ≥ 2.31 and python3 ≥ 3.9. No script runs when it is installed or removed. No version in its name, so that the address of the last one never changes. Not signed |
| `SHA256SUMS` | The checksums of the three |

`PACKAGED` holds:

- mise: `mise upgrade --minimum-release-age 0s github:leo-kling/herdr-director`. Without the option, mise leaves out a version that is less than a day old.
- Homebrew: `brew update && brew upgrade leo-kling/tap/herdr-director`
- apt: `curl -fsSL https://github.com/leo-kling/herdr-director/releases/latest/download/herdr-director.deb -o /tmp/herdr-director.deb && sudo apt install /tmp/herdr-director.deb`. apt takes a file, not an address. It reads the file as the user `_apt`, who can enter `/tmp` but not a home folder.
- dnf: `sudo dnf install https://github.com/leo-kling/herdr-director/releases/latest/download/herdr-director.noarch.rpm`

**Publication.** In `release.yml`, `scripts/release` and the push of the tag come first. The jobs after them never touch the branch or the tag. `files` runs `scripts/package` in a Fedora container,
installs the rpm there and runs it. `apt` does the same with the .deb in a Debian container. `publish` waits for both and is the only one of them
that can write to the repository. It first makes the archive and the .deb again from the tag, and stops if they differ from those of `files`. Then it runs `scripts/publish X.Y.Z DIST`, which creates a draft, uploads the four files, then publishes it with the
section of `CHANGELOG.md` as its text. A stop in between leaves a draft that nobody else sees. If a file is not published, the job `missing` ends the run in red and says it.
After the publication, the job `attest` signs the files of the release: `gh attestation verify FILE --repo leo-kling/herdr-director` checks one.
Started by hand with a version, the workflow runs only these jobs. A published release that has every file of its own `SHA256SUMS` is never changed,
so one from before the .deb stays without it. Only the highest version becomes GitHub's "latest".

**The tap.** `packaging/homebrew/` is the whole content of `leo-kling/homebrew-tap`. Its workflow runs `update` once a day or by hand: it finds the last release, compares the archive with `SHA256SUMS` and
writes `url` and `sha256` in the formula. It then installs and tests the formula, and pushes with that repository's own token.

## Updates with `director-update`

`install.sh` records `"source": "/absolute/path/to/clone"` in `data/director/install.json`. Older installs
need one reinstall to record the path. Commands print one JSON object on success and exit 0.

- `check [--max-age SECONDS] [--json]` compares the installed version with the highest numeric `vX.Y.Z`
  tag on origin. It returns and atomically caches
  `{"checked_at":1797497030,"current":"0.1.1","latest":"0.1.3","available":true,"commit":"0123456789abcdef0123456789abcdef01234567","source":"/abs/clone","error":null}`
  in `data/director/update.json`. An offer includes the full commit ID (peeled for annotated tags). A result for the same source and version is reused for 3600 seconds
  by default, a failed lookup for 600 at most. Use `--max-age 0` to refresh.
  Missing source, invalid clone or failed lookup still exit 0 with `available: false`, `latest: null` and an error string.
  Git runs without prompts. Each call gets 15 s except the fetch in `apply`.
  Git uses the SSH command configured for the clone (`GIT_SSH_COMMAND`, `core.sshCommand` or `GIT_SSH`).
  Before the merge, `apply` records `install_pending: true` with `install_base` (the `commit` and `installed_at` of the manifest).
  In link mode it first runs the target's `./install.sh --check` in a temporary tree with a private Git index.
  A refusal there adds `install_refused: true` and leaves HEAD alone. After a merge the link shows the new version even if the install fails.
  `doctor` reads these flags and checks for interrupted publications based on this same install, excluding the saved rollback copy.
  While the source, version and install base still match, a successful `check` returns `available: true`, with `latest` equal to `current` when
  nothing newer exists. A completed install, by `apply` or by hand, ends it. A manual pull never sets it.
- `changelog` returns `{current, latest, releases: [{version, date, entries, installed, new}]}`, newest first.
  Entries are bullet text from the clone's `CHANGELOG.md`. When the cache shows a newer release, a quiet
  fetch of origin main and tags adds missing sections from the offered commit if possible.
  Without a known latest tag, `latest` defaults to `current`. Only the current release has `installed: true`.
  Each later version has `new: true`.
- The Update button defers for pending UI sends across spaces. In link mode `apply` checks
  local `hc` terminals, lead markers and dev roles, notifications queued for a live lead and active event claims
  before pulling. A busy or uncertain result exits 1 with a retry message. No automatic retry.
  A dev without a status counts as busy. A lead or feed terminal without one is idle only while its own bare
  shell, or the feed's own loop, is in front.
  This is a point-in-time check. An older updater, a manual pull and Git post-hooks cannot
  protect the linked checkout before Git writes it. Keep those operations for idle periods.
- `apply` requires a branch with no tracked edits. It gives `git fetch` 120 s to download the update.
  It checks the branch, head and tracked files again, then runs `git merge --ff-only --no-overwrite-ignore`
  at the fetched commit with Director auto-update suppressed. It runs `./install.sh` with `--link` for link mode and `--no-bin` when `options.bin`
  is false, preserving the hook choice. The Update click authorizes installer and hook changes.
  If the merge fails or passes its 15 s limit once the clone is on the new commit (a slow post-merge hook),
  it still installs.
  On success it refreshes the cache and returns
  `{"from":"0.1.1","to":"0.1.3","installer_changed":true,"restart_lead":true}`.
  A clone with commits of its own is refused, also after a rebase: the message says to run `./install.sh` there.
  The button passes `apply --offer VERSION COMMIT` from its check, even if another window has refreshed the cache.
  Plain `apply` uses the saved offer for this installation if available. A changed or missing tag, a newer tag,
  a commit outside the upstream or a mismatched VERSION stops the update before the merge.
  Without an offer, or with `apply --release`, Director selects the latest release of the upstream, the newest `vX.Y.Z` that `git ls-remote --tags` lists on a commit of that branch, with the same checks. When the clone is already ahead of it, nothing is merged or installed and the
  answer has `"ahead":"v0.1.3"`, the same `from` and `to`, and `restart_lead: false`. Without a release on the upstream it is refused.
  Only `apply --upstream` follows the branch all the way to its tip, including unreleased commits.
  `installer_changed` covers `install.sh` and `hooks/` since the recorded install commit (pre-pull HEAD
  if absent). A refusal or failure exits 1 with a message on stderr.

## Commands built from an engine + settings

`director-dev engines` lists all known engines for the calling project. With `--json` it returns an array
of objects like this one.

```json
{
  "key": "opencode", "name": "OpenCode", "installed": true, "allowed": true, "default": false,
  "support": "basic", "supports": { "model": false, "effort": false, "account": false },
  "command": ["opencode"], "yolo_flags": [],
  "settings": { "model": "", "effort": "", "mode": "yolo", "account": "", "command": "opencode" }
}
```

`settings` gives the resolved defaults for each engine, with empty strings for unsupported fields.
The text account column and `settings.account` show the launch folder (engine default is `default` in text,
`""` in JSON). An optional `signed_out` gives the command that signs in to that account again (see "Signed out"). In text, the last
column says it. Only installed agents with full support are asked. An optional `command_account` gives the folder a lead would inherit from that command.
`command` is the resolved base argv, shell-quoted as a string in `settings.command`. Both redact
environment values and sensitive options as in a dry run. `yolo_flags` lists the engine's known
auto-approval flags independently of the selected mode. `allowed` describes project
permission independently of installation. Use Herdr's installation result for catalog commands and
the bare full engines when available. Check other commands locally. An unavailable basic engine can
still be previewed, but starting a new session on it exits 2.

Use `--engine <key>` with `start` or `run`. A `start --dry-run` without `--cwd` previews the current directory.
Without `--engine`, **Spread load across providers** may pick another allowed engine than the default.
Basic engines keep all base arguments. In `yolo` mode append the known auto-approval flags once.
In `safe` mode append nothing, even when the base command already requests auto-approval.

| Basic engine key | yolo flags |
|---|---|
| `gemini` | `--yolo` (verified with `gemini --help`; only when `config.json`'s `engines` keeps Gemini CLI, see above) |
| Any other basic engine | none |

Basic engines ignore saved model, effort and account fields and refuse explicit `--model`, `--effort`
or `--account` with exit 2. The table covers full engines.

| Engine | yolo flags | model | effort | resume a session |
|---|---|---|---|---|
| codex | `--dangerously-bypass-approvals-and-sandbox` (+ always: `--no-daemon -c 'tui.alternate_screen="never"'`) | `-m <model>` | `-c model_reasoning_effort="<e>"` | `codex resume <session_id>` (+ same flags) |
| claude | `--dangerously-skip-permissions` | `--model <model>` | `--effort <e>` (Claude Code's own flag, `max` included) | `claude --resume <session_id>` |
| agy | `--dangerously-skip-permissions` (+ always, both modes: `--settings '{"trustedWorkspaces":["<cwd>"]}'`, session only, unless the base has its own `--settings`) | `--model <id>` | `--effort <e>` | devs only (no lead resume) |

Antigravity's `safe` adds nothing: its own agent mode applies (Auto by default: edits and safe commands run without
asking; `--mode accept-edits|auto|plan` can be put in the base command). Without the trust settings the CLI asks
"Do you trust the contents of this project?" at startup; `director-dev start` answers it (enter, "Yes" selected) only
for the dev's own folder, as for Claude Code. Herdr reports agy's status itself (`status.app` = `antigravity`:
working, done, blocked), so readiness and turn detection work as for the other engines.

Base commands: `$DIRECTOR_CODEX` / `$DIRECTOR_CLAUDE` / `$DIRECTOR_AGY` override the configured ones. A flag already in the base command
is never added twice (clap rejects duplicates); a model/effort flag there is replaced. A **wrapper** base command
(the program run, after `env VAR=…`, is not `codex`, `claude`, or `agy`/`antigravity` for agy) gets only model and effort: it carries its own
mode flags. For **agy devs**, known launchers count as agy itself: `mise x -- agy`, `mise exec agy -- agy`,
`mise x agy@latest -- agy`, `mise -- agy` get the yolo flag, model and effort, changed among agy's own arguments
only (the launcher's words stay). For the **lead** (first start, restart and its fresh-session fallback alike), known launchers count as the
engine and get the mode flags too: `mise claude|codex`, `mise exec|x … -- claude|codex`, `npx`/`bunx` with
`@anthropic-ai/claude-code` / `@openai/codex`, also with `-p`, `--package X` or `--package=X` before the command, and `env` or `NAME=value` in front of the engine; any other program (a custom script) stays opaque. Claude and Codex
devs (`director-dev`) keep the wrapper rule, except for what `safe` removes. `--no-daemon` and the inline TUI are required inside Herdr (a shared Codex daemon mixes identities; the alternate
screen hides the scrollback the feed and `hc read` need).

For direct and recognized commands, of the lead and of devs, `safe` removes explicit bypass flags, including Codex `--yolo`, `--full-auto`,
approval policy `never` and sandbox `danger-full-access`, and Claude `--permission-mode bypassPermissions`. So do the options that let the engine's own reviewer
answer in place of the user: Codex `--approve-for-me` and `approvals_reviewer`, and Claude `--permission-mode auto`. `auto`, chosen in Settings, keeps them.
A command that Director cannot read for certain, such as `env -S` or an unknown option of a launcher, stays as it is. `tests/ask_first.json` has the cases, for `ask_first` in
`director-dev` and `askFirst` in `main.js`. What follows the engine's own `--` is text: it stays as written, and Director's options go before it.
This applies equally to first start, resume and fallback. In safe mode, a default mode `bypassPermissions` or `auto` in inline Claude `--settings` JSON goes too.
Other values, such as the sandbox `read-only`, stay. For the lead, the mod supplies a missing status line and appends a [PostToolUse hook](https://code.claude.com/docs/en/hooks) to inline Claude settings unless hooks are disabled. A supplied settings file stays in effect, unchanged.
The shell checks `<key>.now` before starting Python. `director-a2a _remind DATA ROOT` ignores subagent events and returns only `hookSpecificOutput.additionalContext` for the same reminder as a short command. No decision, no tool output, exit 0, timeout 2 seconds. Director does not install [Codex hooks](https://developers.openai.com/codex/hooks/) in user or project settings.
The mod splits base commands into shell words without evaluating shell code. It rejects `env --chdir` and
`env --split-string` because they can change the working directory or the command after validation.

All lead launches use Bash and stop if changing to the selected folder fails. Start lead shows the engine,
account label, mode and model. Start and restart send only a Bash invocation with a private, single-use script
path to the interactive shell, keeping environment values out of the input and shell history.

The mod uses tools in `$HERDR_APP_HOME/mods/director/bin` via `python3` or `bash` and reports missing tools
in the bar. The lead inherits this directory first on `PATH` and the app's non-default `HERDR_APP_HOME`.
If the lead's tools lack execute permission, temporary launchers invoke them through their interpreters.
The mod looks for each lead prompt and `LEAD.md` under `mods/director/lead` first and uses the legacy
`data/director/lead` copy when missing. Both engines get the role from `claude-lead-prompt.md` and
instructions to read the entire playbook (not its chapters), run `director-dev lead-sync --ack`, then run
`director-dev context` and read the handoff before work.
Claude gets that core followed by the full playbook with `--append-system-prompt-file`, including on
resume. This works without the skill or file access by the agent. Codex gets the core
and playbook path in its first message on fresh starts.

The text of the playbook never appears in a process's command line, where another project's `pkill -f` could
match it. The mod writes it to `data/director/lead-prompts/<space>.md` (file mode 0600, folder 0700, replaced atomically,
rewritten when the text changes) when the tab opens and before each launch. If that file cannot be written, the lead starts with
a short `--append-system-prompt` that tells it to read `LEAD.md` in full, and the bar says so. A base command with its own
`--append-system-prompt` gets that short prompt too, after its own. The launcher
does the same, first on the session to resume, when Claude Code exits with code 1 within 60 s of a launch: a version
without the option and a wrapper that cannot see the file both end that way. No other exit starts the lead again.
Leads started by earlier versions, with the whole text in `--append-system-prompt`, are still recognized, and the wrapper check
accepts both options.

Another engine gets the text that its row in [`engines.json`](#who-can-lead) names, once per conversation. For Antigravity it is `event-lead-prompt.md`,
with the core in it. For an added agent it is `short-lead-prompt.md`, without the core and with the whole of `SHORT.md` at `{{PLAYBOOK}}`. That text ends on
the start: four commands, a greeting, then the end of the turn.

| Lead | Start | Restart |
|---|---|---|
| Antigravity | `agy [--dangerously-skip-permissions] [--model M] [--effort E] -i TEXT` | the same: a new conversation, which reads the handoff |
| An added agent | `director-acp run ID [--model M] [--effort E] --mode yolo\|safe --prompt-file FILE` | the same with `--resume=SESSION` |

- `FILE` is `data/director/lead-prompts/<space>.event.md`, written like the file above, and only for an added agent. If it cannot be written, the
  lead is not started, and its terminal says why.
- `SESSION` comes from `acp/live/<terminal>.json`, read before the lead is stopped: `director-acp` deletes it when it ends. No conversation there
  means a new one. A file that cannot be read cancels the restart. While the lead runs, the mod copies it to `lead-sessions/<space>.json`, without an account.
- These launches run once: no second try with a short prompt. Antigravity asks its own question about the folder, and the mod does not answer it.
- The mod names the pane of an added agent after it, because Herdr would show `director-acp`. A name that the user gave stays.
- The bar says once when such a lead needs a sign-in (`blocked:kind=auth`), has stopped (`error`) or needs **Wake on events**.

## Who can lead

`mods/director/lead/engines.json` has one row per engine that can lead. `common.js` (`readLeads`, `leadRow`) and `director-dev` read it.
An engine without a row cannot lead. `acp:*` stands for every added ACP agent, and a row `acp:<id>` replaces it for that agent.

| Field | What it says |
|---|---|
| `apps` | the names that the agent's pane reports |
| `prompt` | the file of `lead/` that starts it |
| `playbook` | optional: the file of `lead/` that it reads in place of `LEAD.md`. `SHORT.md` for `acp:*`, none for the others |
| `wait` | how it waits for a dev: `background` (a background task), `shell` (a command that goes on after its turn) or `event` (it ends its turn and Director wakes it) |
| `resume` | `true` when a restart can reopen its conversation. For an ACP agent, `options.load` must not be `false` either |
| `tested` | `true` once a person has seen it lead. Settings shows the others under **Not tested yet** |

- A lead whose `wait` is `event` needs **Wake on events** (`lead.watch`). Settings and **Swap** say so and refuse the choice until it is on. Only
  the user turns it on.
- The pane of an ACP lead only says `director-acp`. The `engine` of its entry in `leads.json` has the id: `engineIn` and `director-status` read it.
- `leadNeeds(view, key, lead)` in `settings.js` gives the sentence that says why an engine cannot lead now, or `null`. `leadGaps(key)` lists what
  works with Claude Code and Codex and not with it. Settings and **Swap** show the same words.

## Lead playbook and `director-dev lead-sync [--ack] [--json]`

`mods/director/lead/LEAD.md` is what a lead reads at the start of each session, at most 28,300 bytes. The other `.md` files beside
it, except `*-lead-prompt.md` and `SHORT.md`, are its chapters. The table at the start of `LEAD.md` names each one and says when to read it. They are installed
with the mod and in `data/director/lead`.
The `director` skill holds only `LEAD.md`, and `director-issues` also has `ISSUES.md`: a lead finds the chapters in the folder
that `lead-sync` prints.

`SHORT.md` is the playbook of an added agent, under 3,000 bytes, so that a small model can follow it. It is built on
[`give` and `land`](#give-a-task-land-it-director-dev-give-and-director-dev-land), does not name `LEAD.md`, and names each chapter with the case that opens it. A lead whose row has a
`playbook` is measured on that file alone: `lead-sync`, its acknowledgement, the warnings and the badge follow it, `path` is its path, `chapters` is
empty, and a change of `LEAD.md` asks nothing of it. `files` then holds only `SHORT.md`. When the file is missing, that lead gets `LEAD.md`.

`$HERDR_APP_HOME/data/director/leads.json` maps local terminal addresses to lead sessions. Writers lock
the data directory and replace the file atomically with mode 0600. A typical entry looks like this.

```json
{
  "t7": {
    "project": "/abs/root", "engine": "codex", "playbook": "<sha256>", "version": "0.1.25",
    "files": {"LEAD.md": "<sha256>", "AWAY.md": "<sha256>"},
    "started_at": 1797497030000, "acked_at": null, "notified": null, "notified_at": null
  }
}
```

- Times are epoch milliseconds. Start and restart stamp `playbook`, the SHA-256 of the installed `LEAD.md` bytes
  (mod first, legacy copy second) followed by the name and bytes of each chapter beside it, and `files`, the SHA-256 of each file.
  Records of earlier versions have no `files`. The installed version is for display only. An owned running
  lead discovered without a record starts with null playbook and version. A resumed conversation keeps
  its previous playbook, version and acknowledgement in `resumed_from`, unknown if absent,
  until acknowledgement. A failed resume falls back to a fresh launch. On exit the launcher sets
  `ended_at` so the shell is silent while the prior reading remains available for a restart.
- For a wrapper launch with a checkable argument, `wrapper` records the argument kind and
  launcher name (including a simple mise task name), and `launcher_pid` identifies the Bash process
  that registered the launch. A fresh fallback replaces the resume check.
- From the registered [terminal of the lead](#the-terminal-of-the-lead), `lead-sync` reports the effective reading and installation.
  JSON includes `terminal`, `known`, `current`, `playbook`, `version`, `current_playbook`, `current_version`,
  effective `acked_at`, absolute `path`, `chapters` (their names) and `changed` (the files to read again: `LEAD.md` alone when the
  record has no `files`, or when chapters only came or went). Exit 0 means current, 1 outdated or unreadable and 2 unknown lead. After reading
  in full, `--ack` records the current hash, version and `acked_at`. An unknown terminal cannot register itself.
- The warning and the reminder name what to read again: `LEAD.md` in full if it changed, and each changed chapter, to read before its
  next use. When only chapters changed, they do not ask for `LEAD.md`. **Tell it to re-read** always asks for `LEAD.md`.
- Both CLIs warn an outdated lead once per invocation on stderr. When the text changes under
  the same version, the warning and bar show the version once with “changed since”.
  The optional `installed` cache in each entry lets them check file identities and reuse the hash
  and, for copies, the display version with one registry read. Links recheck the checkout's version.
  A changed file triggers a fresh lookup. Unregistered terminals receive no warning.
- **Lead outdated** means the effective hash is unknown or differs from the installed playbook.
  A matching launch stamp alone does not confirm reading. With no acknowledgement, the bar shows
  **Lead hasn't read the playbook** after the first observed turn ends or runs for two minutes.
  An idle session awaiting its first request gets no reminder. A current acknowledgement clears either badge.
- For either badge the mod sends one reminder per installed hash to its verified idle lead, independently of Wake on events.
  It shares the event turn guard. A successful send records `notified` (hash) and `notified_at`.
  **Tell it to re-read** requests another reminder when idle. **Restart lead** uses the normal guarded restart.
  A reminder grants no authorization.

### The terminal of the lead

`HC_TERMINAL_ID` is the terminal of the lead for every agent that runs its commands itself. Some added agents, such as Hermes and OpenClaw, run them in a gateway: a process that serves several terminals and was
started in another one, or in none. `lead_terminal(root)` in `director-dev` finds the lead for `start`, `run`, `lead-sync`, `context`, `state`, the tickets and `director-restart-lead`. `director-chat` uses its second half, `lead_behind()`.

1. No open lead of `leads.json` is an added agent (`acp:`): the variable is right. Nothing else is read.
2. The command descends from the process of that terminal, and no gateway is between them: the variable is right. A gateway is a process, not a shell, with `gateway` among the first words of its command.
   Descending is not enough: a gateway started in a terminal is a child of it.
3. Else the live leads of the project count, by their marker label and their entry. Skip terminals back at a shell. Exactly one, on an added agent: it is that one. Its commands from a shell outside Herdr count as its own too, except in `director-chat`.
4. Several, or none: exit 2 (4 for `director-chat`), and one sentence says what to do. Director never chooses. With no lead, no gateway and no variable, the command goes on without a lead, as before.

- **A dev is never the lead.** Step 3 refuses a command from the folder of a dev's copy, from the folder of a dev on an added agent, below the process of a dev's terminal, or with the variable of a dev's terminal.
- A warning or a label never stops a command: it is left out when the lead is not known.
- Two leads of one project that both use a gateway are refused: close one. A dev behind a gateway cannot speak in `director-chat`.

## Shared lead context

Use the same main checkout as `director-ticket`. Outside Git use the current folder.
`director-dev context [--engine KEY] [--json]` only reads local files, and asks mise for the project's tasks. The engine is the explicit
key (`claude`, `codex`, `agy` or `acp:<id>`), the active terminal's registered lead, the project's lead, `roles.lead`, then the sole agent or `claude`.
This selection also stamps `state`. It doesn't change which engines can launch.

Text headings and JSON fields follow this order. Each file has an absolute `path`, `text` (up to
8192 bytes of UTF-8), `truncated` and an optional `error`. Missing optional files are skipped.
The text output shows the whole handoff, and the first 3000 bytes of each other file, cut after a line, then says where the rest is.

1. `state` — `.director/lead-state.md`.
2. `memory` — `.director/memory.md`, then `claude_memory` — the read-only indexes at
   `projects/<encoded-root>/memory/MEMORY.md` under the selected Claude folder and `~/.claude`,
   once each. Replace each character outside `[A-Za-z0-9]` in the absolute root with `-`.
3. `commands` — the text part "Project commands", left out when there is nothing to say. `groups` lists
   `{source, run, all, more, commands: [{name, description}]}`. The tasks from
   `mise tasks --json --no-global` come alone when there are any whose `source` is in the project.
   Otherwise there is one group for each of `package.json` scripts, `Makefile` targets and `justfile` recipes.
   A group has at most 15 commands, the usual names (test, check, build…) first. `more` counts the others and `all`
   says where they are. A description is one line of at most 100 characters.
   mise starts only if it is installed and the project has a file of its own for it, with a 2 s limit, `MISE_YES=0` and
   without `CI`, because those two can make it trust or read a file nobody accepted. `note` says why its tasks are
   missing: an untrusted file, no answer in time or an error. Director never runs `mise trust`.
4. `instructions` — the other engines' global files. Use the project's account for that engine
   (the effective lead folder for the lead's engine, otherwise the saved dev after Swap, then
   `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, then the default).
   Look for Claude's `CLAUDE.md`, Codex's `AGENTS.md` and
   [Antigravity's standalone global files](https://antigravity.google/docs/rules/)
   (`AGENTS.md` and `GEMINI.md` under `~/.gemini` and `~/.gemini/config`).
   Include the root's `CLAUDE.md` except for Claude and `AGENTS.md` except for Codex and agy.
   In `data/director/config.json`, `"shared_instructions": ["~/rules.md", "docs/preferences.md"]`
   replaces this entire step for every engine. Paths may be absolute or relative to the main checkout.
   An empty list disables this step. Read at most 12 paths and flag `instructions_truncated` for more.
5. `reminder` — read `.director/learned.md` with `director-ticket learned`.

`director-dev state --file F [--engine KEY]` replaces the handoff with a UTC `updated_at` and
`engine` header and the supplied text. `state --show` prints it. `director-dev memory add "fact"`
and `memory rm "fact"` operate on exact, trimmed single lines, preserving order without duplicates.
`memory show` prints the facts. Both files are capped at 8192 bytes including metadata.
Writes lock the directory and replace regular files atomically with mode 0600, as for `learned.md`.
Keep both files out of Git. If needed, create a local self-ignoring `.director/.gitignore` for
these two files only. Never edit existing ignore rules or write to a tracked or still visible path.

## A dev's working copy: `director-dev worktree`

Run it anywhere in the project: it always works on the main checkout. Exit 0 when done, 1 when refused or failed with the
reason on stderr, 2 for a wrong option. Outside Git and beside a bare repository, it refuses.

`director-dev worktree add <slug> [--base REF] [--branch NAME] [--json]`

- Refuses a main checkout in the middle of a merge, rebase, cherry-pick, revert or bisect, an existing copy or branch, a
  detached main checkout without `--base`, and a link in place of `.director/`, `worktrees/` or `runs/<slug>/`.
- Adds `/.director/` to the clone's `info/exclude` unless Git already ignores it.
- Makes `.director/worktrees/<slug>` on `director/<slug>` (or `--branch`), without an upstream, from the main checkout's
  current branch (or `--base`). Before that, makes `.director/runs/<slug>/`, or keeps the one that is there, and writes
  `worktree.json` in it: `{"branch": "director/x", "base": "refs/heads/main", "commit": "<full ID>"}`. If it cannot be written, no copy is made.
- Copies local files. `.worktreeinclude` at the root of the main checkout lists them in `.gitignore` syntax. Only files
  that match and that Git ignores are copied. Inside an ignored folder, a file is copied if a pattern matches the
  folder or begins with its path. Without that file: `.env`, `.env.*` and `mise.local.toml` at the root.
  `.director/` and Git checkouts inside an ignored folder are never copied. A file whose name begins with `.env` is copied without the lines that hold
  a current token of `director-a2a` anywhere on the line, or assign a current or former token name. This includes tokens stored in Director. If a connection or a token cannot be read, it is not copied and the reason is in `skipped`.
- Never overwrites. Never copies through a link that leads out of the project, nor a file the copy's branch does not
  ignore. A relative link stays a link if its target is in the copy. Otherwise the file it leads to is copied. File modes are kept.
- When it copies local files it writes `director-local.json` in the worktree’s own Git directory (mode 0600). It records each path with its mode and SHA-256 of the bytes written, or the hash of its link target. Git removes this record with the copy.
- Prints names and reasons, never contents. JSON: `slug`, `path`, `branch`, `base`, `commit`, `run`, `run_holds` (files already
  in the run folder), `copied` (a whole folder is one entry ending in `/`), `skipped` (`{name, reason}`) and
  `missing` (`{name, command}`): submodules, `node_modules`, `.venv`. For the last two, `command` is the
  project's own `setup` or `bootstrap` command if it has one, else the package manager's.

`director-dev worktree remove <slug> [--into REF] [--force]`

- Always refuses while a live dev has this slug or its terminal is in the copy, whatever project its label names: a project that was moved has devs with
  the old path. A dev of this slug whose project folder is gone counts too. The message has the command that stops it.
- Holds the lock that a dev start takes, from that look to the end. A dev that waited for it is not started in a copy that is gone.
- Without `--force`, also refuses if Herdr cannot say so, with a merge or the like in progress, with uncommitted or untracked files, with
  submodule commits or a stash there on no remote (a tag is not enough for a commit made in the copy), and with commits that are neither in the base of `worktree.json` (else the main
  checkout's branch) nor in `--into`. A commit counts when it is reachable or its nonempty patch matches a patch on the destination. `git cherry` only finds candidates.
  Director compares the bytes including context, whitespace, line endings, paths and modes. Text patches can have different blob IDs and hunk offsets. Binary patches include the full blob IDs. Merges and empty commits require ancestry.
- Both removal (even with `--force`) and cleanup after `land` check ignored files, including in open submodules. Unchanged copies of local files and [known dependencies and build results](docs/how-it-works.md#6-the-merge) go with the copy. A changed file in `director-local.json` is saved even inside a build folder.
- Move the rest under `.director/runs/<slug>/left/` (then `left-2/`, `left-3/`, …), mode 0700, keeping relative paths and permissions. Rename first. Across disks verify the bytes and mode or link target before unlinking the original. Never follow a link. On error the copy stays and the message names the problem and any folder with files already moved.
- Print the saved folder on one line and add it as a ticket comment. `land` uses the tickets of the merge. Manual removal uses the open tickets for the slug or its last updated ticket if all are closed.
- Then removes the copy and its branch. `--into` naming that same branch keeps it. Another branch checked out in the copy is
  kept too. Never removes the run folder.

`director-dev worktree ls [--size] [--json]` prints one line per copy: slug, state of its dev, uncommitted files, commits its base does not
have, branch and path. JSON fields: `slug`, `path`, `branch`, `base`, `dev` (`none`, `unknown` or a dev state), `changes`
(null when the folder is missing) and `commits` (null when the base is gone). Each listing resolves a shared base once and counts each pair of commits once. Removal and landing check Git again.

`--size` measures each copy, three at a time, and adds two columns before the branch: the whole copy and its caches. This can take a minute. JSON fields: `size` in
bytes (null when it could not be measured), `caches` (`[{path, size}]`) and `size_complete` (false when a folder could not be read). A file with several names counts
once for each copy. Links are not followed and other disks are not entered. Without `--size`, nothing is measured and the output is as before.

### Free space: `director-dev worktree clean`

`director-dev worktree clean [SLUG...] [--dry-run] [--json]` deletes the build caches of copies at rest, never code. Without a slug it does something only when the disk
that holds the copies has less free space than the limit, takes the copy whose branch or index moved longest ago first, and stops once there is enough. With slugs, it
empties these copies whatever the free space. `start`, `run` and `give` do the same without a slug before a new dev starts, and leave out the copy of that dev.

**The limit** is for the whole computer: `data/director/disk.json`, `{"version": 1, "keep_free_gb": 20}`, written by **Settings → Disk → Keep free (GB)**. Without the file it is
20. 0 turns the cleaning off, except for the copies you name. 1 GB is 1,000,000,000 bytes. If this file or `state.json` cannot be read, nothing is deleted.

**A cache** is a folder of `.director/worktrees/<slug>/` that meets all of these. In doubt it stays, and the answer says why:

- Git ignores the folder and its contents, including when pytest puts a `*` rule inside its cache. Neither the index nor HEAD has a file in it.
- It has a valid [CACHEDIR.TAG](https://bford.info/cachedir/), as Cargo's `target/` does, or is a `__pycache__` or `.pytest_cache` with only recognized cache files, or `state.json` → `projects[<root>].dev.caches` names it. That list has paths in the
  project, such as `["build", "web/.next"]`, without wildcards. `..`, an absolute path, `.git` and `.director` are refused. `node_modules` and a Python environment (`pyvenv.cfg`) need the list, even with a tag.
- No part of its path is a link. It holds no Git repository, no other disk and no folder that the user cannot read or change.
- Nothing was written in it in the last 15 minutes, and no `.cargo-lock` in it is held.

**A copy at rest** has no live dev, no open ticket that is paused or has an `activity`, no other command of Director at work on it, and no program of this user whose folder is in it. When Herdr,
the tickets or the system do not answer, the copy is left alone. Programs of other users are not seen.

**Deleting.** The folder is first moved to `.director/cleaning/<its path, quoted>/moved` in the same copy, under the lock that a dev start takes. Then everything is checked again: it goes back if something changed, else it is
renamed to `delete` and deleted. A cleaning that was stopped is undone (`moved`) or finished (`delete`) by the next one that comes to this copy. One cleaning runs at a time on the computer (`data/director/disk.lock`).

**Saved local files.** Only an explicit `worktree clean` lists the saved folders of the requested slugs (all runs if no slug). It prints their paths separately and includes the absolute paths in the JSON array `saved`. It never enters these folders.

**What it says.** One line for each cache and for each thing left alone, and a comment on the open tickets of the copy. JSON: `free`, `limit` (bytes), `dry_run`, `cleaned` (`[{slug, path, size}]`), `kept`
(`[{slug, path, reason}]`, `path` empty for a whole copy) and `short`: one sentence with the free space and what takes the most room, empty when there is enough. Copies are measured for 5 seconds at most
for it. A new dev starts all the same: `start`, `run` and `give` print it on stderr. The sentence is also in `.director/disk.json`, `{at, checked, text}`, until there is room. The bar reads it every 10 seconds, shows
it once for each `at`, and not when `checked` is more than 10 minutes old. Exit 0 when done, also when everything was left alone, 1 when refused, 2 when another cleaning is at work.

## Give a task, land it: `director-dev give` and `director-dev land`

The two routines of a lead where a small model goes wrong, as commands that refuse the mistake. Any lead can use them, from the main folder.
A dev cannot: exit 2. `LEAD.md` keeps its own steps.

**A lead on a short playbook has only these.** When the row of the lead that runs the command has a `playbook`, and that file is installed, `worktree add`,
`start` and `run` do nothing and exit 2. The answer is the `give` command to run, with the slug, the title (`--task`, the heading of the brief or the
ticket), the ticket and the options that were typed. `--scope` and `--check` stay to fill in, unless `give` already knows them. Tickets without a dev are
listed when the right one is not known. For a task already given, the answer is `land`, or `give` with a correction.

- Not refused: `ask`, `reply`, `wait` and `stop`, `--dry-run`, and every command outside the terminal of such a lead, workflows included.
- An investigation keeps its steps: `start` and `run` when an open investigation has this slug, `worktree add` also when one has no slug yet.
- With `+branches`, `worktree add` with `--base` or `--branch` stays possible: `give` cannot make that copy, and then uses it.

`director-dev give <slug> --goal-file F --title T --scope PATH... --check CMD [--ticket T-N] [--size SIZE] [--estimate MIN] [--step TEXT]... [--mandate M-N]`, and the
engine options of `start`. Repeat `--check` for each command.

- Makes the ticket, or takes `--ticket`, then the copy, the brief (part 4 of `LEAD.md`, filled in) and the link between them. Starts the dev,
  sends the brief and returns: the lead ends its turn, and Director wakes it.
- `--size` is medium when nothing says it and the ticket has no estimate. Repeat `--step` for the 3 to 7 steps of the brief. Without it, the brief asks the dev to write them. A later round
  has steps only when `--step` gives them.
- **Called again, nothing is made or sent twice.** It goes on where it stopped. With the same goal it says where the dev is. When the terminal of
  this dev took the brief and its turn has not started yet, it refuses, exit 2: `director-dev stop <slug>`, then `give`, sends it to a new dev. With another goal, once
  the dev has finished, it sends the next round (`round-N.md`) to the same dev, or to a new one if that dev is closed. `--title`, `--scope` and
  `--check` are kept.
- Immediately before `hc send`, `give` saves the goal, instance and turn with `sent.pending` set. A positive receipt clears the flag.
  An explicit refusal while starting clears the destination too. A timeout or a lost receipt leaves delivery uncertain.
  If that terminal still shows the same idle turn without a report, another `give` exits 2 and asks the lead to check it first.
- A dev that is already open outside the copy, as in the main folder, is refused: its commits would go to the user's branch.
- A copy made by hand is taken, and the main checkout's branch of that moment is written as its base. A copy that an earlier `give` left without `worktree.json` is refused, exit 2,
  with the `worktree remove` command to run first: nobody can say which branch it came from.
- It keeps every rule of `run`: assignment, waits, pauses, mandates, the rule of the team and the limit of devs. These refusals come before
  anything is made, and before the ticket gets the slug: the teammate of the ticket counts too. A ticket that changed since `give` read it is left as it is, exit 2. Steps that the ticket would refuse are refused there too. A pause that comes while the dev starts, or a ticket
  that is closed or given to another dev meanwhile, is seen before each try to send the brief. With no free slot or too little memory the ticket and its copy are made, the ticket stays in `todo` with one comment, and the same command starts
  it later.
- Exit 0 given or already given, 1 failed, 2 refused, 3 the dev waits for an answer, 75 no free slot or too little memory.

`director-dev land <slug> [--check CMD] [--reviewed HASH] [--mandate M-N]`

1. It refuses when a ticket of the slug is not a dev's, is paused, waits or is closed, when the dev works, asks or has an open note, when the copy
   has changes that are not committed, or commits or a stash in a submodule that no remote has, when a commit is not the dev's, and when the main
   folder has changes, is not on the branch that the copy started from, or has a file outside Git, ignored or not, where the work adds one, also in other
   capitals on a disk that does not tell them apart. When all
   that changed there is the commit of a submodule, as after a merge that moved it, it names the `git submodule update` for the user to run.
2. It runs the checks given to `give`, and those of `--check`, in the copy (30 minutes at most each). A failure is a refusal, whatever the report says.
   A check of `--check` that passed stays required for this commit: in the call with `--reviewed`, after the merge, after an interruption and for the next lead, without typing it again. A new commit or a new
   round of `give` forgets it. A lead on a short playbook has another rule: it keeps every check, also in the rounds that Director sends, until it names others with `--check`, as said below.
3. Without the right `--reviewed`, it prints the task, what the dev says, the files outside the scope, the diff (250 lines, then the command that
   shows the rest) and a hash of what would be merged. Nothing is merged. Exit 0, or 2 when a wrong hash was given. The hash changes with the code.
4. With it, it merges the commit that was shown into the current branch, without a merge commit when it can, and runs the checks there. If they fail, the merge is undone
   (`git reset --keep`), but only when it is still the last thing on the branch, brings back no file where one outside Git is now and Git confirms that the index matches HEAD. Otherwise it stays, and the lead is told
   why and to tell the user. The assignment and the mandate are read once more just before the merge, or before the branch of `+branches`: once the mandate has ended, nothing is merged. A merge that began is finished. A conflict
   undoes the merge and follows **Merge conflicts** in Decisions. These checks count only on the branch that has the merge, and for the commit they started on. When the main folder is on another
   branch before or after them, also in a call that goes on after an interruption, or when the branch has a new commit after them, it refuses: the merge, the dev, the copy and the ticket stay as
   they are, the other branch is not touched, and the same command goes on once the user is back.
5. It takes the send lock and checks the reviewed terminal instance, turn, idle state and outstanding notes or mentions before closing tickets and again at the last poll before stopping the dev. A busy sender or new work keeps the dev and copy open (exit 2). A ticket already closed stays closed. A ticket is closed only while it is as it was when the work was read: same dev, still a dev's, same status. One that the user or somebody else
   changed since stays as it is, and the lead is told that the work is merged and who has the ticket now. When it still has this dev, or when the slug got a newer ticket meanwhile, the dev and
   its copy stay. A ticket paused since stops the closing: exit 2, and the same command goes on after the pause. Called again after an interruption, it goes on from the last step done. A ticket that the user opened
   again after that is refused, and stays open: `give` with the same slug makes a new copy for it. A new tracked edit or untracked file after the merge keeps the copy, except for recognized Python caches. Ignored files follow the rules of `worktree remove`. A new stash in a
   submodule also keeps the copy. The lead is told where it is and to tell the user. This is read last, once Herdr has said that no dev runs there. When Herdr cannot say it, the copy stays too. A commit
   that comes while Git removes the copy stays on its branch.
6. **A name that serves again.** When the open tickets of the slug are all newer than the ones that were merged, nothing of the old task counts: the work of the new dev is tested and shown from
   step 1, with checks of its own. When the slug has both, from a landing that was interrupted, it refuses before it stops anything, with the command that takes the newer ticket off.
   A dev of `run` without a ticket is not stopped either: no open ticket belongs to it.

**A lead on a short playbook merges only after the user's yes on the Board**, for each version of the code. The other leads merge at step 4 as above,
except a version that the user already refused.

- `--reviewed HASH` puts one question in Decisions, "Merge TITLE into BASE?", linked to the tickets, with what was tested, and ends there. Called again, there is still
  one question. Once the user chose **Yes, merge it** for this hash, `land <slug>` merges, with or without `--reviewed`.
- Another answer is a no: exit 2, with the user's words, the `give` command for a correction and the command that asks again. This no holds for that hash whatever the playbook of the next lead: `land` then asks
  any lead for the user's yes, as here, also when a second question is open or was dropped. New code, or a new round of `give`, drops an open
  question and needs a new one. During an absence the question waits for the user. With `+branches` nothing merges, so nothing is asked.
- **Who can say yes.** The question has `merge: {dev, hash}`. `decide answer` accepts it only when Herdr's page runs the command, read from the parents of the process, and then writes
  the answer in `ticket-queue.json`, under `merges`. `land` reads it there, not in `.director/tickets.json`, which the lead can write. `decide take` is refused.
  No command of Director gives the yes. `land` knows such a lead from its entry in `leads.json` or from its parents (`director-acp run`), so ending the entry changes nothing.
  The limit: the lead runs with the user's rights. It could write in Director's private folder, give `HERDR_APP_HOME` a folder of its own, or start a program that calls itself Herdr.
- Checks that fail, in the copy or after a merge that was undone, go to the dev as a new round, with their output. The ticket stays in `doing`, and the lead is told to end its
  turn. That is twice at most for a task. The third time exits 2 and tells the lead to tell the user. `land <slug> --check CMD` replaces the test
  command for such a lead, for when that is what was wrong, and so does `give` with a goal already done. The question then names the first command too, and an earlier yes no longer counts.
- `land T-1` is read as the dev of that ticket.
- When another `land` is at work, it waits 10 seconds for it before it refuses.
- `director-ticket list` and `show` end with `Next:` for such a lead: one line for each open ticket, with the command to run or what it waits for. Not with `--json`.

With `+branches`, steps 4 and 5 become: make `feat/<ticket>-<slug>` on the dev's last commit, close the dev and the copy, and leave the ticket in
`review` with a comment. The base is never touched. When the user opens the ticket again once the main checkout has that branch, `give` with the same slug starts again, and the
new work goes on `feat/<ticket>-<slug>-2` if the first branch still exists.

It never pushes. The last line says how many commits wait and what the integration level allows. A refusal exits 2 and its last sentence says what to
do next. Files that tests leave in a project without a `.gitignore` (`__pycache__`, `.pytest_cache`, `.DS_Store` and the like) do not count as changes.

**Which commits are the dev's.** hc dates the last change of the dev's state (`status_ms`), and the branch's reflog dates each of its moves. The last
move that is not later than the end of the dev's turn is where the dev left its branch. Another head is refused, with the command that puts the dev's
version back. The first answer for a turn is kept. When the dev is closed and nothing was kept, `land` refuses. Limits: a commit made in the copy while
the dev works, or in the same second as the end of its turn, counts as the dev's, and so does a commit whose date was forged. A lead that
runs `git merge` itself is stopped only by the guard of `director-acp`, on a short playbook, and as far as that guard sees.

**The record** of a task is `data/director/tasks/<sha256 of the root>/<slug>.json` (mode 0600, one command at a time): title, scope, checks, ticket,
hashes of the goals, last send, where the dev left its branch, the commit that was tested, the question to the user, how often failing checks went back to the dev, and the merge with its tickets and
their status. It is outside the project, but it is not a
wall: a dev runs with the user's rights.

## CLI help

`director-dev integration [--json]` reads the main checkout's current level and delivery options on each call, including from
a linked worktree. It prints `merge`, `ask` or `push` and exits 0, with a warning on stderr when
`state.json` is unreadable. `+branches` follows the level when Branches is on, then `+pr` when Open PR/MR
is also on, then `+draft` when requests open as a draft, e.g. `push +branches +pr +draft`. With `--json` it prints
`{"integration": "merge", "source": "project", "branches": false, "merge_requests": false, "draft": false}`. Source is `project` when the project sets the key (even
to an invalid value), otherwise `default`.

`director-dev decisions [--json]` reads the same project's current settings without writing.
Text prints the two group headings above and one line per key in order, e.g. `product  on`
or `money  off`. JSON returns `{"decisions": {…}, "all": false, "source": "project"}` with
every known key resolved to a boolean. `all` is true only when every key is on. Source is
`project` when `lead.decisions` is present, otherwise `default`, even for the `auto` fallback.

`director-accounts`, `director-status`, `director-statusline`, `director-open` and `director-restart-lead`
accept `-h` and `--help` before reading settings, accounts or stdin or contacting Herdr.
Help exits 0 and invalid options exit 2. JSON and statusline output guarantees apply to valid data requests.

## Project GitHub issues: `director-github`

Use `ISSUES.md` alongside `LEAD.md` for the lead's procedure. The command uses the signed-in
GitHub CLI (`gh`). Default to the current directory's repository from `gh repo view`.
If mise has no active version, the commands suggest `mise use -g gh` (`mise use -g glab` for GitLab). They never run it.
An issue URL selects its own repository.

```text
director-github list  [--all] [--json] [--repo OWNER/NAME]
director-github show  <number|issue-url> [--json] [--repo OWNER/NAME]
director-github reply <number|issue-url> --stage ack|question|answer|fixed --file BODY.md
                      [--commit SHA] [--close completed|not-planned] [--force] [--dry-run] [--repo OWNER/NAME]
director-github skip  <number|issue-url> [--repo OWNER/NAME]
```

`list` paginates all open issues and those closed in the last 30 days, excluding PRs.
Text shows one line per issue. JSON returns `repo` and an `issues` array. Each issue has
`number`, `url`, `title`, `author`, `state`, `status`, `reason`, `last_activity`, `labels` and
`tickets` (each with `id` and `status`). A ticket links to an issue by URL in its detail
or a comment. `show --json` returns one issue with its `body` and `comments`.

`reply` joins three parts with blank lines. It adds an AI disclosure naming Director and the
current GitHub login before the body and `<!-- director:issue-reply stage=<stage> -->` after it.
Supply only the body in the file.
Only markers from the current login or an OWNER, MEMBER or COLLABORATOR count. Fresh activity
means a comment or issue body edit by a non-maintainer who is not a bot after the last trusted marker or local skip.
An unmarked comment by the signed-in user can wake the lead without changing this status. `skip` records the latest activity in
`<main checkout>/.director/github.json` locally. Never commit it.

Each issue has one status. Only the first three appear without `--all`.

| Status | Condition |
|---|---|
| `followup` | Fresh activity since a reply or skip. |
| `announce` | Open or closed, at least one linked ticket remains after excluding canceled tickets and all are done with no later `fixed` or `answer` marker. Also covers issues opened by a non-maintainer and closed as completed within 30 days without a maintainer comment. |
| `new` | Open, no marker or skip, and no non-bot comment or the latest one is from a non-maintainer. |
| `skipped` | Skipped with no fresh activity. |
| `waiting` | Everything else. |

`reply` checks fresh data under a local lock. Without fresh activity after a trusted marker,
allow only `ack` or `question` to advance to `answer` or `fixed`, and `answer` to `fixed`.
Only an explicit user request permits `--force` to override this guard. After three Director replies from this account,
even with `--force`, wait for a person to write. A bot or another Director does not reset the count. `fixed` requires
`--commit SHA` reachable from the default branch on GitHub. Append a commit link if the
body omits the short SHA. Only `answer` and `fixed` accept `--close`. `--dry-run` checks the
same guards and prints the exact comment and actions without making changes.

After posting, add `🤖 Director (AI)` (create with color `8250df` if missing). For `question`,
also apply the existing `question` label if available. Missing label rights produce a warning.
Report a failed close separately so the comment is never reposted. Repeating the command with the same stage
and `--close` on an open issue without fresh activity only closes it. Exit 0 on success,
1 on error (including invalid input or missing GitHub access), 4 on guard refusal with no post.

## What Director signs: `director-sign`

Whoever reads a repository sees that a commit, a merge or a text was automated. `director-sign` holds the two marks and all that adds them:

```text
Automated-by: Director (https://github.com/leo-kling/herdr-director)
<sub>🤖 Automated with [Director](https://github.com/leo-kling/herdr-director), an AI dev team.</sub>
```

`director-sign line` and `director-sign trailer` print them, for a tool that Director cannot see. No setting turns the signing off. The line names no account: on an edited text, GitHub shows another author than the one
who edited.

### A signed terminal

`director-dev _feed`, which starts every dev, gives its agent the environment of `signed_env()`. The lead's launcher reads the same one from `director-sign env`. `prepare()` writes the
programs in `<data>/sign/` at each start: `bin/gh`, `bin/glab`, `bin/git`, `hook`, `hooks/`, and one file per shell. Nothing is written in the project, in the Git settings or in the shell files of the user.

| Variable | Why |
|---|---|
| `PATH` | `<data>/sign/bin` first |
| `BASH_ENV`, `ZDOTDIR`, `BASH_FUNC_gh%%` and the like | Login and interactive shells read files that put Homebrew, mise or `/usr/local/bin` first. These put Director's folder back, after the user's own files, which are still read |
| `CLAUDE_ENV_FILE` | Claude Code gives its commands the `PATH` it was started with, which a launcher such as `mise run` changes |
| `GIT_CONFIG_PARAMETERS` | The two hooks, as `git -c` passes them. `GIT_CONFIG_COUNT` stays free for others, and Codex can hold back variables with `KEY` in their name, which stops Git |
| `DIRECTOR_BASH_ENV`, `DIRECTOR_ZDOTDIR`, `DIRECTOR_CLAUDE_ENV_FILE` | What the user had there |

`bin/gh`, `bin/glab` and `bin/git` are small `sh` programs. They find the next program of that name in `PATH`, past every link to themselves and past a link that already led back to them. A read starts it at once: same input, output and exit code, a few milliseconds more. What writes goes through
`director-sign`, which then becomes the real program. If `director-sign` is missing, a read passes and a write is refused.

### Git

- **Commits and merges.** Git 2.54 and later runs `prepare-commit-msg` and `commit-msg` hooks from its settings, before those of the project. The first also runs with `--no-verify`, and for a cherry-pick, a revert and a
  rebase. With an older Git, `bin/git` sets `core.hooksPath` to `<data>/sign/hooks` for that one command. Each file there runs the hook of the project, wherever its `core.hooksPath` says.
- **One trailer,** last, in the same block as the others. It is written again, never twice, on an amend and a squash.
- **A commit of somebody else** that is cherry-picked or rebased keeps its message. If the agent gives it another message, or puts its own work in it with a fixup or an amend, it is signed.
- **An editor closed without a word** makes no commit, as without Director: lines that start with `core.commentChar` or `core.commentString` are not a message. With `-m` or `-F` Git keeps such lines, and `#123 Correct
  the discount` is a message.
- **Annotated tags** have no hook: `bin/git` adds the trailer to `-m`, `-F` or what the editor saved.
- `director-dev land` signs its merge commit, wherever it runs.

### `gh` and `glab`

With `gh pr edit` and `gh issue edit`, an attachment without a body goes through unchanged so GitHub appends it to the existing text.
For `gh pr comment` and `gh issue comment`, using `--edit-last` with `--attach` requires `--body` or `--body-file`.

| Command | Mark |
|---|---|
| `gh pr` and `gh issue`: `create`, `edit` with a body, `comment`, `review`, `reopen` with a comment. `gh pr revert`, `gh discussion`, `gh project item-create` and `item-edit` with a body | The line, last in the text |
| `glab mr` and `glab issue`: `create`, `update` with a description, `note`. `glab incident note` | The same |
| `gh release create` and `edit` with notes, `glab release create` | The same. With `--generate-notes`, GitHub puts its notes after it. A release of GitLab that exists and gets no notes keeps its own |
| `gh pr close`, `gh issue close`, `gh pr review --approve` without a text | The line alone, as the comment |
| `glab mr close`, `glab issue close` | A note with the line, after the close |
| `gh pr merge --merge` or `--squash`, `glab mr merge` | The trailer, in the message the host would write or the one given |
| A merge that writes no message (`--rebase`, fast-forward, no method given) | A comment with the line, after the merge |
| `gh api`, `glab api` | Nothing is added. A call that writes a text or a commit message without the mark, or merges without a message, is refused |

- The text can come from an option, a file, stdin, `--fill`, a template, a tag or an editor. Director writes the text of `--fill` itself, from the local commits: it needs the base branch, from `--base` or the default branch of the remote.
- `gh pr create` and `gh issue create` without a text are refused, since their questions could end without one.
- An option that Director does not know, on a command that writes: refused, with exit 2 and one sentence. Such a command passes if its text already has the mark.
- `director-github reply` keeps its banner, and gets no second mark. The reports of [Auto issue](#auto-issue) end with the line.

**Not signed:** labels, assignees, titles, a push, a close through `gh api`, gists, `gh pr update-branch` and a merge that goes through a merge queue. Neither is what goes around these programs: `gh` or `glab` by its full
path, an extension of `gh`, another program or a connected server, a `command` step of a workflow, `git commit-tree` and `git fast-import`, a commit made by `git submodule foreach`, and with an older Git, `git` by its full path or from a hook of the project.
In an interactive Bash, a script that calls `gh` finds the user's own one if `.bashrc` puts its folder first.

A test suite that an agent runs makes signed commits too. `tests/conftest.py` shows how this repository's tests leave these variables out.

## Pull requests, merge requests and issues: `director-forge`

The one command of the lead for GitHub (with `gh`) and GitLab (with `glab`). The site comes from the remotes of the project, never from a link in a text: the remote that `gh` chose
(`gh repo set-default`), then `upstream`, then `origin`, then the only one. An address given as an argument must be of that same repository. A host other than github.com is GitLab when
its name says so or when `glab` is signed in to it.

```text
director-forge list    [--all] [--json]
director-forge show    <number|url> [--issue] [--json]
director-forge open    --ticket T-n --head BRANCH --base BASE --title TITLE --file BODY.md [--draft] [--dry-run]
director-forge ready   <number|url> [--dry-run]
director-forge comment <number|url> --file BODY.md [--issue] [--dry-run]
director-forge review  <number|url> --changes|--approve|--comment --file BODY.md --head SHA [--decision D-n] [--dry-run]
director-forge merge   <number|url> --head SHA [--decision D-n | --user-said WORDS] [--dry-run]
director-forge close   <number|url> --file BODY.md [--decision D-n] [--dry-run]
director-forge skip    <number|url> [--issue] [--dry-run]
```

- `list` gives each open request and issue a status: `new` (Director has not answered), `followup` (somebody wrote or pushed since, or a request of Director has a conflict or a failed
  check) or `waiting` (only with `--all`). `show` gives all that a decision needs: text, author and rights, head SHA, size, files, checks, reviews, conflict, comments (`new` since the last
  visit) and linked tickets. In the JSON, `needs` maps each key of the decisions that a merge needs beside `pull_requests` to its files: `secrets` for keys and credentials, `repo_changes` for CI, dependencies (including mise manifests) and Git
  hooks, both for `.npmrc`, `.yarnrc` and `.pypirc`, and both when the site does not list every file. A rename counts under both names. If the old one cannot be read, or if GitHub's two lists disagree, the list is incomplete.
  `no_checks` is true for the request of somebody else in a project without any check. What other people wrote is cleaned as in `director-github`, announced as data, and each of its lines starts with `  | `.
- Each text that is sent ends with Director's mark, and each merge commit has its trailer. A rebase makes no merge commit: a comment says who merged. `--dry-run` checks everything and sends nothing.
- `open` needs a pushed branch and never pushes. It writes `request` on the ticket, and a second run finds the open request of that branch into that base, from the project it was pushed to. `ready` is for Director's own requests.
- On GitLab, `ready`, `review`, `merge` and `close` refuse the address of an issue: a merge request can have the same number. On GitHub it is the same item.
- `merge` names the SHA to the site, which refuses it when the head moved. If reading the request took several calls, `merge` and `review --approve` read its head, its base and its checks once more, and are refused when one changed. It is refused for a draft, a head other than `--head`, checks that fail or still run, checks of the project that did not run on it (except on
  Director's own request), a conflict, a review that asks for changes or is still awaited, or a rule of the branch. No option goes around them.
- A project has checks when the last commit of the base has some, or when a workflow of the repository is active (GitHub), or when it ever had a pipeline (GitLab). If that cannot be read, or if they did not run on the request, `merge` and `review --approve` are refused, whatever the user answered.
  So are they while the checks fail or still run: an approval can start the merge. `review --comment` and `--changes` stay possible.
  When it has none, the request of somebody else is merged or approved only with `--decision D-n`, whatever the decisions say, and the text of that question must hold `This project has no checks`.
- `merge`, `close` and `review --approve` on the request of somebody else need `decisions.pull_requests`, or a decision made with `decide add --request` and answered by a click for this host, number and
  head: one of the two `Accept` for `merge` and `--approve`, `Refuse` for `close`. The click counts for the repository of the question, and for its branch if it named one. Without the click, `merge` and `review --approve` also need each key of `needs`. `show`, `merge` and `--dry-run` name the same keys.
- A refusal that the user can lift prints the `decide add` command, with its categories. It is accepted as it is printed. When the lead may choose alone, no question is offered.
- `merge` of Director's own request needs the user's yes for it: `--decision D-n`, or `--user-said "their words"`, kept as a comment on the ticket. A lead with a playbook other than `LEAD.md` has only
  the click. Its merge sets the ticket to done.
- The last line says that Director wakes the lead only when it does: `watch` is on, with `pr_follow` for Director's own requests, `pr_incoming` or `issues_incoming` for the others.
- If `merge` finds running checks on a request the lead read, the watcher remembers that wait for this head. A passing check then wakes the lead even on Director's own request after the draft. It never retries the merge itself.
- `skip` posts nothing. It notes that this request or issue was seen, until somebody writes there or pushes.
- `comment --issue` on GitHub goes through `director-github reply --stage ack`. To announce a fix or close an issue there, use `director-github`.
- After three answers of Director in a thread without a person in between, it writes nothing more there. A dev cannot write: it runs in a copy.
- Exit 0 on success, 1 on error (including invalid input), 4 on refusal (nothing was sent). The last line says the next step.

## Auto issue

Settings saves consent in `data/director/auto-issue.json` under `projects[<main checkout>]`.
Only literal `enabled: true` with a fresh, random `generation` allows reporting for that project.
Worktrees share their main checkout's choice. Outside Git the folder is the project.
Missing or unresolved projects and legacy top-level consent are off. Check before collecting
command crashes, mod faults or lead reports. Saving off revokes that project's generation
and clears just its unsent reports. The top-level GitHub access `status` is shared.
Access checks on Settings open, every 15 minutes while running and before delivery
update the status independently. A consent file that cannot be read means off: `_set` moves it to `auto-issue.json.bad`. A missing CLI, expired login, missing permissions or disabled
issues pause delivery. Network errors are temporary. Resume without changing consent.

`director-issue report --component NAME --summary TEXT --expected TEXT --actual TEXT` accepts
a known component (see `--help`) and three generic single lines of at most 240 characters each.
Off is a no-op. Refuse unsafe text or unreadable project context with exit 2. Report the rule
locally without echoing the input. Private names are the project, ticket, dev and branch names (every local branch, checked out or not, and the last part of its name),
the names in this project's team (removed teammates included), its conversation titles, the workflow names kept for the lead,
the connection names with their host, database and user, the agents added with a custom command, the owner and repository of each Git
remote, the Git user name and mailbox name, the login and the host name.
Skip a remote, Git, login or host name shorter than three characters or generic (`admin`, `github`, `macbook`).
Match private names at word boundaries, ignoring case and internal separators. Refuse numbers of eight digits
or more. Exempt the project names `director` and `herdr-director`, the public repository's own owner, and as a branch name
a common one (`main`, `dev`, `test`, `release`), the name of a component or one shorter than three characters.

Crash hooks supply only fixed identifiers and Director frames. The command can include its first subcommand if it is on the fixed list. No diagnostic strings,
argument values or project data enter a crash report. The mod supplies a fixed site and
exception kind.

A detached worker uses the existing github.com login through noninteractive `gh`. It searches
open and closed issues by versioned fingerprint before posting to `leo-kling/herdr-director`.
Search failures never authorize a post. The private, atomic 0600 `issue-queue.json` holds at
most 20 pending reports plus sent fingerprints and the rolling 24-hour limit of three posts
across the installation. Each pending entry pairs the report with a local hash of the main
checkout path and its consent generation. Discard unbound or revoked entries and recheck
consent immediately before posting. A damaged file moves to `issue-queue.json.bad` and new reports wait a day,
because the number already posted is unknown. In link mode only changed tracked files pause reports.
Only the report contributes to the fingerprint and public content.
A worker lock serializes submissions. A separate lock protects local changes during network I/O.

## Accounts: `director-accounts`

Each role of a project may run on another account than the engine's default: Settings lists them, `state.json`
keeps the pick (`account`), the mod and `director-dev` apply it.

- **Discovery**. Claude: `~/.claude` (always, the default); every `$HOME/.claude[-_.]*` folder holding
  `.credentials.json` or `.claude.json`; the existing folders of `config.json` `accounts.claude`. Codex:
  `~/.codex` (always, the default); `$HOME/.codex[-_.]*` folders holding `auth.json` or `config.toml`;
  `accounts.codex`. The default is the folder whose real path is `~/.claude` / `~/.codex`.
- **Email**. Claude: `oauthAccount.emailAddress` of `.claude.json` (default folder: `~/.claude.json`, then
  `~/.claude/.claude.json`; others: `<dir>/.claude.json`). Codex: the `email` claim (else
  `https://api.openai.com/profile`.email) of the id_token payload in `<dir>/auth.json`. Tokens and credentials are
  never printed nor stored.
- **Label**: the email, else the folder name without its leading dot (`claude-work`), else `default`.
  `director-accounts` turns equal labels into `label (folder)`.
- **Output** (always exit 0, default first, the others sorted by dir):
  `{"claude": [{"dir": "/home/me/.claude", "label": "a@b.com", "email": "a@b.com", "default": true}, …], "codex": […]}`
- **Applying it**. For leads and devs the selected account overrides both the inherited environment and the
  base command, including project rules. When `lead.account` is unset, use the leading `CLAUDE_CONFIG_DIR`
  or `CODEX_HOME` assignment from the winning command (environment override, project, longest folder rule,
  global command), otherwise the engine default. Expand `~`, resolve symlinks and anchor relative folders
  at the main checkout. A missing selected folder falls back directly to the engine default with a notice
  on the lead and a warning on dev launch. Unreadable state or config prevents folder verification,
  so dispatch on the lead engine exits 2.
  Remove `-u VAR`, `--unset VAR`, `-uVAR`, `--unset=VAR` and `VAR=…` for that variable from the leading `env`,
  retaining other options and assignments. For the engine default use `env -u VAR` before assignments. Setting
  `CLAUDE_CONFIG_DIR=~/.claude` would change which `.claude.json` Claude reads. For a selected folder use `VAR=<dir>`
  (`env -u CLAUDE_CONFIG_DIR mise claude` → `env CLAUDE_CONFIG_DIR='<dir>' mise claude`). Without `env`, leading
  `VAR=value` words are treated the same way. `director-dev` also turns leading `VAR=value` words of any base
  command into `env VAR=value` with `$VAR` and `~` expanded (`hc run` has no shell).
- **Claude skills**. Launch (including resume, excluding dry runs) links both installed skills
  into the extra account with the same ownership checks. Read the primary paths and record
  new links in `install.json` under the data directory lock. Older installs without a file list
  can use `~/.claude/skills/director`. A link failure does not stop the engine.
- **Resume**. Before stopping the lead, read its live `director-status`. Resume only with a known session ID
  when the running engine and resolved `account.dir` match the selected engine and effective config folder.
  If there is no session yet, either changed, or the resume command fails, start a new session with the lead prompt.
  When the status fails, lacks the engine, or has `late: true` without the account or session, ask up to three times
  (5 s each). Without an answer, cancel the restart with a notice and never interrupt the lead.
  An answer with the engine, no account and no `late` is final: start a new session, and say in the bar that the
  previous conversation could not be resumed.
- **Dev engines and accounts**. `director-dev start` and `run` apply the same rules on `--dry-run`.
  On the lead engine (default or additional), devs use the effective lead folder. With multiple accounts
  off, Settings shows a read-only **Same as lead · <label>** and ignores saved dev accounts without
  overwriting them. A different `--account` exits 2. Compare real paths against the effective folder,
  including the fallback if the lead folder is missing. With multiple accounts on, the order is
  `--account`, saved dev account, then the effective lead folder. Explicit `default` selects the engine's
  own folder. Other engines keep their settings. With multiple accounts off, they permit the engine
  default or `dev.account` on the default dev engine. Warn and ignore other saved accounts.
  Without `dev.engines` and with multiple accounts off, `--engine` can select a different engine only when
  `dev.lead_as_dev` is on and the engine matches the lead (`lead.engine` > `config.roles.lead` > sole agent or `claude`).
  A disallowed engine exits 2, names the allowed ones and points to **Settings > Agents**. A refused `--account`
  identifies the lead or dev account and points to **Settings > Dev team**.
  With multiple account devs on, a saved agent account or `--account DIR|default` can select any
  account of a permitted full engine regardless of `lead_as_dev`.

## Dev terminal (written by `director-dev`, read by the mod)

`director-dev start` and `run` treat the new dev's resolved `--cwd` as trusted in all modes. This leaves
command approvals in `safe` mode to the lead. For direct Codex commands, including those prefixed with
environment assignments, remove both `--yolo` and `--dangerously-bypass-approvals-and-sandbox`. Add one long
flag only in yolo mode. Command previews redact environment assignments and sensitive options. Wrapper warnings
identify only the program and failed hc commands report only the operation and a sanitized reason.

- Codex gets `-c 'projects={"/absolute/dev/path"={trust_level="trusted"}}'` for this invocation only.
  This dev-specific flag also goes to Codex wrappers such as `mise codex`, alongside model and effort.
- Interactive Claude Code has no equivalent flag. At startup only, answer its folder-trust dialog once
  when the terminal and displayed folder match `--cwd`. If it includes a repository, that path must
  match the main checkout. Since 2.1.358 the dialog shows only the main checkout, or `--cwd` when the dev works
  there: that path must be the project's root. Never accept a home folder or a list of worktrees. Claude Code may
  remember the decision. Director doesn't edit either engine's config.

A dev runs in a herdr-core terminal **without a pane** named `dr-<slug>` (≤ 32 characters).
Use the exact slug for tickets and devs. It must contain 1–29 lowercase ASCII letters, digits,
underscores or hyphens, with no leading or trailing hyphen. A raw `dr-x` slug maps to `dr-dr-x`.
Reject aliases instead of normalizing or truncating them. `director-dev name SLUG` prints the terminal name of a slug.

| Label | Value |
|---|---|
| `director.role` | `dev` |
| `director.engine` | the selected engine key, including basic engines |
| `director.task` | `--task`, else the first Markdown heading (`#` through `######`) for `run`, else the slug. Separate `start` needs `--task` for a title |
| `director.slug` | exact dev slug |
| `director.number` | positive decimal integer N, displayed as Dev #N within the project |
| `director.launch` | SHA-256 of the resolved working directory, mode, feed setting and effective engine command including the account |
| `director.wrapper` | optional `kind:program` for one argument sent to a full engine through a wrapper, without option values or paths |
| `director.instance` | unique random value per launch |
| `director.member` | the teammate's id, absent for a generic dev |
| `director.role-sent` | `yes` once the teammate's role was sent with a brief |
| `director.lead` | the terminal id of [the lead that runs the command](#the-terminal-of-the-lead), may be absent |
| `director.project` | the repository's main checkout (also for a worktree) |

Use the terminal name only for discovery. Verify the dev role, project, full slug and presence of a task title.
Resolve the project from `--cwd` for launch and from the calling directory for standalone commands. Refuse
collisions and incomplete identity labels, including old devs without a slug. Address subsequent reads, input,
kill and removal by the verified hc address. Check the instance on subsequent lookups. Reuse requires the same
engine, working directory and launch settings.

- `start` and `run` reserve the lowest positive number unused by another live dev in the same
  `director.project`. Prefer the same slug's previous number if free, first from its terminal, then
  from its open tickets. Stopping a dev frees its number. Launches share an exclusive lock on
  `.director/dev-number.lock` in the main checkout through publication of the label. A dry run
  previews `director.number=1` without contacting hc or reserving a number.
- A terminal removed while the live devs are read (hc's `not_found`) holds no number or slot. Any other unreadable
  dev terminal prevents the launch.
- `director-dev ls` lists live devs of this project (`--all` includes other projects). Each row has
  tab-separated terminal name, address, state, engine, task, cwd and number (`Dev #N`, or `-`
  for an older terminal without a number), with a teammate's name before it (`Mia · Dev #2`). The last field also shows the latest
  background command result until the next turn. On restart, listing the project's devs reconciles suspended commands with the ticket and terminal.
- Each launch passes its random instance as `DIRECTOR_JOB`. Before the first send, Director records the terminal and its existing helpers under
  `data/director/background/`, keyed by project and slug. It checks local descendants and detached commands that inherited the marker.
  A name or working folder alone never authorizes a signal. Linux uses procfs and pidfds where available. macOS uses libproc and sysctl.
  Shared programs drop `DIRECTOR_JOB` and set `DIRECTOR_SHARED=1` when they start. This covers the local model and its watcher,
  setup, keep-awake timers, the workflow bridge, Discord, account refreshes, issue reports, removal and the report browser.
  The dev leaves a shared process and its descendants alone even while the starter is alive. If a command sets the shared flag
  while keeping a job marker, Director leaves it alone and reports its PID as possibly running. A dev launched by a workflow
  gets its own job marker and clears the shared flag before starting its engine.
  Each signal requires the same PID and process birth. A pause records these identities before SIGSTOP. Resume sends SIGCONT to held commands.
  Pause rechecks the ticket under the same lock as Resume so a slow interrupt cannot suspend commands after Resume.
  The original list of helpers stays with the terminal across later turns. Resumed commands still count as background work.
  Cancel and Stop send SIGTERM, continue suspended commands to let them exit, then use SIGKILL after half a second and check again.
  Stop, a replacement launch and uninstall also collect suspended commands after the dev has gone. A service or container may run work outside this tree.
- `ask` accepts only idle or done devs. A busy or starting dev receives no input and keeps its report.
  One command types into a dev at a time: `ask`, `reply`, `run` and the inbox reminder hold `inboxes/<key>/<slug>.lock`
  through the first sign of a reaction or the end of the wait. A second one exits 1 and sends nothing (the reminder waits for its next pass).
  For every engine, `hc send` submits a single line pointing to the brief with Enter. Outside `give`, a timed-out send to an
  idle dev is repeated (3 attempts, under 30 s) only while it stays idle on the same turn without the text on
  its last screen lines; a reaction counts as delivery, anything else exits 1. Herdr reports state via OSC 7501.
  Without a status the terminal stays starting, startup times out after 90 seconds (for a basic engine the message says why and
  names the ACP agent of the same product, when the registry copy has one) and
  `wait` exits 2 at `--timeout` (default 3600 seconds). After a send, an idle or done report can finish
  the wait after 60 seconds even if the turn counter never advances, or on the second idle poll in a row (3 s apart)
  once the dev was seen working. After an answer to a blocked dev, a first poll still blocked on the same turn is
  taken as the old status. Silence alone cannot confirm completion.
  Basic status includes the engine key, `engine_name` and state. Account and limits stay null.
- Only hc's `not_found` (exit 3) or an exited terminal means the dev is gone. Startup and waits repeat a timed-out or
  failed `hc get`. After 5 failures in a row they exit 1, send nothing more and leave the dev and its tickets alone.
- After a timed-out `hc run`, a terminal that appears within 10 s with this launch's instance label counts as started.
- A dev that exits at startup is reported with its last screen lines, and with the engine's program when it is not
  found from the lead's environment.
- `start` sends no brief. It says so on stderr, with the `ask` command to run next (`--timeout 5` for a lead that Director wakes). stdout has only the
  terminal's name.
- `start` and `run` exit 2 and start nothing when `--cwd` is in the main checkout and the slug has a copy in `.director/worktrees`: the dev would commit to
  the user's branch. The answer names the copy. `--dry-run` does not check this.
- `run` checks its brief, `--expect` and `--log` before launching. A refused file exits 1 and starts nothing.
- `run` exits 2 on readiness or turn timeout, 3 on a block or engine error and 4 if the dev disappears,
  including at startup. Engine or account refusals also exit 2. Bad input and missing reports exit 1
  except for the paused or canceled ticket case below. Automatic stop after success requires a dev created by this
  invocation that remains idle or done, no active pause and no `--keep`. Reused devs stay open.
- `start`, `run`, `ask` and `reply` refuse dispatch with exit 2 if any open ticket for that exact
  slug belongs to `lead` or `user`. Name the ticket and assignee. Away restrictions still apply.
  Before sending, `ask` (including `run`) and `reply` also exit 2 if the dev has only paused, canceled or backlog tickets
  left. One active ticket suffices, including a blocked one. Devs without tickets can still receive input.
  Launch or reuse and successful input clear lead activity. Sending a turn with `ask` (including
  `run`) or `reply` also returns `review` to `doing` when `waiting_on` is empty.
- `run`, `ask`, `reply` and `wait` also exit 3 when the dev's turn is over and it waits for the lead: in an open
  conversation, the lead has not read a mention or invitation this dev sent since the turn began (for `wait`, since
  its launch), and the `--expect` report is missing or says `blocked` or `partial`. stderr names the conversations,
  never their text. The ticket stays as it is and the dev stays open. A dev that goes on working is not cut, and a
  user's pause goes first (5). `wait` on an idle dev that got a chat mention in the last 60 s follows the turn this
  starts, for 60 s at most, instead of returning at once.
- `run`, `ask`, `reply` and `wait` move `doing` to `review` on a completed turn (0), a missing
  expected report (1, lead comment `Dev turn ended without a report`) or disappearance
  (4, `Dev exited: <reason>`). Timeout (2), a blocked or errored dev (3), pause (5), bad input
  and failed delivery leave status alone. Explicit `stop` moves `doing` to `review` with
  `Dev stopped` and the result for background commands. Automatic writes require the exact slug, dev assignment, unpaused state,
  expected status and unchanged ticket revision. Ticket write errors preserve the turn exit code.
- Keep the input, `--log` and `--expect` paths distinct. Outputs must be regular files without symlinks
  in their paths or extra hard links. Replace logs atomically from a private file after a successful,
  nonempty history read, which may take up to 30 s. During `ask`, `run`, `reply` and `wait`, a log that
  cannot be saved is left unchanged with a warning and the turn keeps its exit code. `stop --log`
  fails instead and keeps the dev. Stage an existing report beside the original before sending. Restore it on
  failed delivery unless a concurrent writer has taken the path. On a failed turn, keep the previous
  report under the reported `.director-previous-*` name so `wait` cannot accept stale output. For a run's
  `report.json`, each such backup replaces the last one at `.director-previous-report.json`. SIGTERM and
  SIGHUP (a closed terminal) follow the same rules, then exit 143 and 129. A `reply` to a dev that stopped to ask leaves a report written since its turn began:
  the slug's `.lock` holds hc's turn number at the last send, which also counts a stop to ask, and when the turn began.
- `stop` succeeds when another command has already removed the terminal.

### Per-dev inbox

Each task has a private `<appHome>/data/director/inboxes/<key>/<slug>.json`. Use the events
key (SHA-256 of the UTF-8 main checkout path) and the full ticket slug (`[a-z0-9_-]+`).
Never import notes from a checkout. Use a fresh slug for a different task. The inbox survives
restarts. Writers flock the project inbox directory across read, change and atomic replace (0600).

```json
{"version":1,"root":"/abs/root","slug":"auth","notes":[
  {"id":1,"text":"Test expired sessions","state":"pending","at":1797497030000,
   "attempts":1,"reminded":true}
],"last_send":{"instance":"f29c","turn":3,"at":1797497035000}}
```

- `director-dev note SLUG TEXT` or `note SLUG --file F` appends 1–4000 trimmed characters.
  The first note of a slug that none of the project's open tickets names adds a warning on stderr.
  IDs start at 1 in each inbox, in order, never removed. Times are Unix milliseconds.
  `inbox SLUG [--json]` lists all notes in order (JSON array), without acknowledging them.
  `inbox --mine` uses the current `director/<slug>` branch and marks pending notes read.
  `inbox --mine --done N` completes a read note without acknowledging any others.
  `note SLUG --cancel N` cancels a pending or read note. Done and cancelled are final.
  A single change returns the note. Repeating the same transition is harmless.
- Dev cards show pending and read counts. Opening the list leaves the states intact.
  The dialog can append, mark read (`inbox SLUG --read N`), mark done (`--done N`) or cancel.
  The mod supplies `--root ROOT --data DIR` and resolves the private folder with `inbox --path`.
- With the tab open, independently of lead wakes, observe a live local dev `idle`, or `done` (a finished turn
  nobody has looked at), for 1.5 s on the same turn and launch. `inbox SLUG --deliver JSON` takes the observed
  `{address,instance,created_ms,turn,pid}`, checks tickets and verifies identity and readiness
  again with hc. Only delivery needs the active `--mandate M-3` and dispatch checks below.
  Leave reminders pending during the dispatch hold. Notes can still be queued and read.
  Skip notes predating this launch, pauses, blocked, parked, waiting or closed work.
  A successful `run` keeps a dev open when it has outstanding notes, or when its report says `blocked` or `partial`. The feed launcher adds its own
  bin directory to PATH and forwards a non-default HERDR_APP_HOME so the dev sees the same inbox.
- Send one fixed, unforced message pointing to `inbox --mine` for the pending batch. Never
  paste note text. Use `hc send --if idle` so a new turn during delivery prevents input.
  hc has no such condition for `done`: verify the terminal, launch and turn once more right before that send, like for the lead, and the ticket too.
  The mandate is read again there for every send. When it has ended, the reminder is not typed, stays pending and uses up no attempt.
- Leave the reminder pending while the prompt holds a draft. hc waits a minute for one, then submits it with our line.
  Text in the last prompt line (`❯` or `›`) counts, unless it is dimmed: agents show their own hints that way. `hc attach --observe`
  shows the styles without typing or resizing. A screen that cannot be read counts as a draft.
  Only reading acknowledges it. Reserve before sending (`reminded` defaults
  false, `attempts` defaults 0), allowing another batch on a new turn or after 30 seconds.
  Retry definite failures up to three attempts. A timeout or crash after reservation can lose
  the reminder. Keep the notes pending for milestone pickup without risking a duplicate send.

## Director tabs and panes

### Optional Director icon in tabs (a copied layout)

The window-wide option is off without `data/director/layout.json`. Settings invokes `mods/director/layout.py`
with the window’s app home. Confirmation names the active layout. Director checks that name again,
requires Herdr 0.1.21 and checks hashes for shipped renderers and the stock main layout. Personal
renderers must contain each required anchor exactly once. An incompatible tab renderer blocks activation.
An incompatible pane header stays in place and Settings shows **Tabs only**.

Herdr clones the compatible mods and the active layout under fresh names. Director changes picture
lookups in the cloned mods and only their references in the layout copy. Herdr selects the copy,
duplicates clicks and adds a temporary entry for any saved options in `settings.json`. Herdr owns
`layouts/.state/`. Director never writes there. The private record stores the original layout, settings
snapshot and source and copy fingerprints. Turn off and uninstall restore the prior choice if the copy
is still selected, preserve unrelated settings changes and leave edited copies alone. If the original
disappears, Settings offers an explicit return to main. Changes to the original layout, its renderers
or saved options mark the copy stale. Refresh clones the original again, keeping the previous copy
until the replacement passes verification.

`layout.js` registers local bar and Board owners in memory using exact space, tab, pane and mod props
from the core’s `herdr-app` document. Closing the owner unregisters it. The renderer rechecks live panes,
terminal addresses, creation times and pinned markers. It never uses displayed titles or changes program
definitions. Where the cloned renderer has the standard icon lookups, it draws the D in the
current accent on graphite. Older copies pick this up on confirmed Refresh. A missing owner
falls back to the original engine picture for terminals and tabs.

The bar offers the option once per computer (`offer.js`). `data/director/icon-offer.json` holds the answer,
`{"answer": "yes" | "no" | "settings", "at": <ISO time>}`, and nothing is offered once the file exists. `settings` is a change made in
Settings, or a copy found on this computer: `layout.json`, or a layout, its state or a mod named `director-<12 hex digits>`. Only
without any of these does Director run `layout.py status`, once per start of Herdr. It offers the logo if the answer is `enabled: false`.
An error there offers nothing, says nothing and keeps no answer. The offer lives on `globalThis`, so the bars of all spaces share it. **Add the
logo** saves `yes`, then runs `enable` with whatever layout is active. If that fails or its view closes, `status` says what Herdr has, and undoes a
switch that was cut short. `layout.js` stays free of this code: each copy holds that file, and a change to it marks every copy stale.

### Add-ons, and the power button in the sidebar

`data/director/addons.json` holds the extra parts that are on: `{"version": 1, "on": ["power"]}`. Without the file, all are off. Director keeps the ids and keys it does not know, and never
writes over a file it cannot read. `addons.js` has one line per add-on (`ADDONS`): Settings → Add-ons draws a row for each. Being on and having a place are two things: an add-on stays on
when its part cannot be put in the window, and its row says why.

**One copied layout for all.** `layout.py HOME ACTION [SOURCE] [PART]` takes a part: `icon` (the default: the tab and pane renderers), `power` (the sidebar) or `groups` (its two lists). `layout.json` lists them in
`parts`. A record without it, from an earlier version, is `["icon"]`. A second part is added to the copy in place: no space changes layout. `disable` takes out its own part only, and the last
one restores the person's layout. A change that was cut short is undone by the next command. `refresh` renews every part, and `uninstall` takes them all.

**The sidebar.** Only Herdr's own `sheet-side` is copied, checked by its hash like the other renderers, with `power-button.js` beside it. A layout with another left sidebar is refused with its name:
Director never edits a sidebar of the person. The copy keeps its own memory of what is folded in it, so that starts fresh. No button is drawn while the sidebar is hidden, or folded on macOS under the
window's own buttons.

**The dialog** is Director's part `power`. It needs no space or project. A person can open it from their own sidebar:

```js
openOverlay({ mod: "director", kind: "dialog", frame: "none", width: 480, props: { part: "power" } });
```

It counts the agents of this computer (`agents()`, and the terminals with `director.role=dev`, which have no tab). **Quit only** runs `window.close`, or `app.quit` on macOS: herdr-core keeps
the terminals. **Close all tabs and quit** runs `space.close` with `confirmed` on each space of this computer, then `director-dev stop` for each dev, then `terminal.kill` for what is left of the list made
before, helpers included. A terminal is known by its address and `created_ms`. What is still there after that keeps Herdr open and is named. Terminals that are in no space and belong to no dev are left
alone. Escape ends the dialog and its task: nothing quits after it.

### Groups in the sidebar

The part `groups` copies no renderer. In the copied layout, the blocks `spaces` and `agents` show Director itself: `{"mod": "director", "props": {"part": "side", "list": "spaces" | "agents"}}`.
`layout.py` accepts only Herdr's own two blocks, or the copy with the power button. Turning it off puts back what the copy would show without it.

`data/director/side.json` holds the groups, for every project:

```json
{"version": 1, "groups": [{"id": "g1", "name": "Work", "color": "#5B8DEF", "folders": ["/home/you/work"]}]}
```

The order is the order of the tabs. A folder is in one group only, and a project goes to the group with the longest path that holds it. Keys that Director does not know are kept. A file it cannot read
is said in the sidebar and never written over. The tab, what is folded and the agents stopped from here are in Herdr's shared state, under `director.side`.

The list of spaces reads this file and the folders when it opens, on Refresh, when a space opens in another folder, and once a minute while the window is visible. It is one `sh` for all of them.

**Stop** ends an agent, not its terminal, when a shell or a script runs under it: `TERM` to its processes only. A dev goes through `director-dev stop`. Otherwise it is `terminal.kill`. An agent that
still runs after 8 seconds is named. Herdr keeps the last state of an agent that was ended this way: Director leaves it out while its terminal shows a shell that waits.

Commands for `keys.json`: `director.side-spaces` and `director.side-agents` give the keyboard to a list. `director.side-next` and `director.side-previous` change the group.

### Director with each project (a window that Herdr keeps)

Off without `data/director/startup.json`: `{"version": 1, "every": bool, "asked": "yes" | "no" | "settings"}`. `every` is the choice for every project. `asked` says how
it was first answered, in the bar or in Settings, and the bar offers it only while it is absent. `state.json` → `projects[<root>].open` is the choice for one
project: `true`, `false`, or absent to follow `every`. `startup.js` exports `readStartup(root)` and `saveStartup({ every } | { root, here })`. Both answer
`{ every, here, opens, state, problem }`, with `state` one of `off` (no project uses it), `works`, `repaired` (put back since Herdr started) and `blocked`, and `problem` a sentence
or empty. `saveStartup` throws one sentence when nothing was saved.

**What Herdr keeps.** Herdr opens again, at each start, an overlay window with a `key` and `keep: true`. It lists them by layout in `windows.json`. Director's is `director-startup`: 2 × 2 px,
no frame, no keyboard, `mod: "director"` with `props: {"part": "startup"}`, which draws an empty element. No layout and no setting of Herdr changes. Director writes in `windows.json` only to take
its own lines out.

**The window** looks at `spaces()` every second. For each local space, once per run of Herdr (a set on `globalThis`): it takes the folder of the focused terminal, else of the first one, else of
the space, waits until it is the same twice, and finds the main checkout with Git. It opens nothing outside Git, in the home folder, when the choice is off, when the space has a Director tab, or when
another space has one on the same project. A folder that gave nothing is tried again only when it changes. `tab.new` has `focus: true` only for the space on screen. When
`leads.json` has no lead of that project, it first writes `lead-sessions/<space>.json` as `{"folder", "reopen": true}`, the mark of Exit Director, so that the lead waits for **Start lead**. If that
file cannot be written, no tab opens.

**The check** runs when a Director tab opens and when `shared("layout")` changes. A missing line is put back, and the bar says it once. `startup-window.json` counts by layout how often the line was gone
from where Director had put it: at 2, Director stops for that layout. Turning the option on again clears the counts. A line written by another version of Director is replaced silently.

**Off** closes the window and takes its lines out of every layout. `install.sh --uninstall` does the same (`layout.py uninstall`, which sends `director.startup-off` to an open
window): Herdr would otherwise report at each start a mod that did not load. `startup.json` stays, like the other settings.

### Local ownership

Director runs in local spaces only. The launcher and restored copies reject remote spaces before opening
project files or starting processes. Only local terminals can join a project. The launcher captures its
space, tab and sole unnamed Director pane on creation. Only initial focus can break a tie between
candidates. The launcher leaves the tab open if the choice remains ambiguous, the identity changes
or the tab gains another pane. While it is open, its pane is never a main copy's bar: Herdr can run the
new main copy's init before it lists the new tab, when the launcher's pane is the space's only Director pane.
A main copy also forgets a bar whose pane has gone and looks for its own again.
A launcher that finds another one already opening the space's tab waits up to five seconds for it, then
selects it. If a space still gets two main copies, the newest owns it and the other takes over when it closes.

The launcher passes the space folder as `props.folder` to the main copy. In a Git project,
successful lead-side ticket writes (`add`, `set`, `done`) and dev launches or reuse (`start`, `run`)
best-effort label [the terminal of the lead](#the-terminal-of-the-lead) with `director.project=<main checkout>`. Reads, view actions,
automatic review updates and dry runs do not select a project. A failed label never fails the command.
Both CLIs require a `director.marker` starting with `director-lead-` and skip terminals with `director.role=dev` or `program.shell` set to true.
Only the verified local lead's latest label selects the project for the bar, headers, devs, Files,
Tickets, notifications and newly opened Settings. An open Settings dialog stays bound to its
original project. Files waits for an open ticket to be closed before changing boards.
A queued restart cannot transfer to another project.

Each lead and feed split gets a unique marker as Bash's `$0`. The main copy saves the marker and the
tab, pane, terminal and creation time in its own `localStorage`. It checks them against the live terminal
before acting. Once that identity is pinned and argv still shows the marker, Director also writes the
marker as the terminal's `director.marker` core label (`hc label`). A core restart (reboot, `hc server stop`,
crash) relaunches a kept terminal as a plain shell with the same address, creation time and labels, but
its argv loses the marker. The label then stands in for the argv marker, but only for that saved pane,
terminal and creation time. It never claims a new split. A pinned pane with neither marker stays
unverified. When a restarted lead pane holds a bare shell and the folder permits automatic launch,
Director starts the lead there once per
relaunched shell PID, recorded as `recovered`, with the same checks as Start lead. A failed start is not
retried. The shell the lead's own launcher leaves when the agent quits still carries the marker and
waits for Start lead. For a slot without a saved identity, it adopts a single matching local terminal in its
own tab. It recognizes the feed by its marker label or exact legacy idle command. A name alone
cannot identify a terminal. The lead must match the guarded Bash script or
the older launcher for Claude, Codex or the exact configured wrapper. Adopted panes keep the same
identity checks except for the marker. If several panes match a slot, Director lists them and pauses
repair and **Layout** until the ambiguity clears. A missing owned pane is rebuilt even if the user
has opened other terminals.
If the project folder cannot be opened, the lead pane says so and keeps a shell for **Start lead**.
A header is created under its pane, then swapped above it. The pending swap is kept in that pane's `director.panes`
record (`swap`), so a build cut by a reload or by sleep is finished on the next pass.

On a visible, complete tab, Director upgrades a verified idle feed or stale monitor after setup
and lead restarts finish. New feed commands carry a fingerprint of `activity.py`. Director saves
the exact monitor command with the split identity to recognize later launcher changes. The first
monitor had no fingerprint. For that version Director reconstructs the command for this tab and root.

Before splitting and again before closing the old feed, Director checks its pinned identity and
requires `hc get` to show the same launch and foreground argv, with the terminal PID in front.
It saves the replacement marker before requesting one split inside the old pane. Only a matching local split that has no program status yet (or the older Director report) can take over.
A delayed split can complete after a reload without a second request.
No layout rebuild or terminal input is needed.

The Dev team pane runs `activity.py` on the local `hc events --json` stream. It replaces its in-memory
inventory on each snapshot. It never prints OSC 7501 status on its own pane, so Herdr never lists the watcher
as a second top-level session. It recognizes the lead in its tab by its Bash marker or marker label and
follows its absolute project label. When no lead exists for the tab (devs outliving their lead have no parent
row), it keeps no helper terminals. Otherwise it keeps headless child terminals of the lead (`hc run --bg --rm
--no-notify --parent <lead>`) labelled `director.role=activity`, `director.tab=<tab>`, `director.watcher=<id>`
and `director.for=<target>`. Real dev terminals stay unparented so closing or restarting the lead never
follows that tree. A click on a helper in Herdr's sidebar opens its terminal. Each helper prints one short
line naming what it stands for, then reports `OSC 7501 state=working:app=director` or `state=idle` (never
`blocked`, `done` or `error`). The watcher switches it in place by creating or removing a flag file in its
private temporary folder. A helper exits within two seconds if the watcher process dies.

- For each live local `director.role=dev` with the exact current `director.project`, whether the lead
  is working or not, one helper named from its number and slug (for example `dev1-<slug>`, unique
  within 1–32 chars of `a-z 0-9 - _`) stays until that dev exits or leaves the project. It reports
  `working` while the dev does, else `idle`, and says the dev's terminal is in Director's Dev team
  column. While somebody looks at it, it shows the dev's screen instead (below).
- Only when the lead is not `working` and no project dev is `working`, if a background record of the
  lead reports `working` or a direct non-dev, non-helper child of the lead reports `working` or runs a
  plain command without an agent report, one generic helper (`background-<lead>`, made unique) reports
  `working` for that background work.

**A dev's helper shows the dev's screen, read only, while a pane shows the helper.** A terminal that nobody
looks at has one fixed size (200 columns by 120 rows, unless `hc` is set otherwise). It takes the size of the
pane that shows it, and gets the first one back when the last viewer leaves. So the helper starts
`dev_screen.py` when its size changes, and that ends when the first size is back, or the watcher is gone.
Until then nothing reads the dev: unseen helpers cost what they did without this. A helper kept as a tab holds
its size, so it goes on in a hidden tab.

- `dev_screen.py HC DEV FOOTER WATCHER_PID FLAG "ROWS COLUMNS"` runs `hc attach --observe --history 1000 DEV`,
  which never types and never resizes. It does not use `hc read --lines`: that one scrolls an idle full-screen
  program with mouse input.
- It keeps only the text and colors of the first picture that `attach` draws. Later bytes only say that the
  picture is old: it then attaches again, twice a second at most, and not at all for a quiet dev. The dev's OSC
  7501 status, title, bell, notifications, links and modes never reach the helper, which keeps reporting its own
  state from the flag file.
- The history goes to the helper's own scrollback. Lines wider than the pane are folded, except rules and
  borders, which are cut. For a full-screen program there is no history, and three or more empty lines show as
  two. A change above the pane repaints everything, at most every 10 seconds, because a repaint takes a reader
  back to the end.
- The last line says that this is watch only and where to answer. Keys are read and dropped, Ctrl-C included.
- With an `hc` without these options, a dev that ended, or a first picture in another form, no error shows: the
  helper keeps its line, or the last picture. The form it reads is the one of `hc` 0.1.23.

Herdr lists helpers in creation order, so when a new one belongs before existing ones (a reused dev
number), the watcher recreates those after it to keep dev number order. Helpers are children of the
lead: `hc wait --children` in the lead also waits for the working ones.

The watcher reconciles helpers on a background thread so its event loop never blocks on `hc`, removes
helpers immediately when conditions clear or on exit, and cleans up orphaned `director.role=activity`
helpers for its tab or lead. Nothing treats `director.role=activity` as a dev or work child:
`director-dev`, `director-ticket` and `director-status` select `director.role=dev`, `director-update`
checks `dev`/`lead`/`feed`, and `activity.py` excludes its own helpers. The feed writes no agent
input, labels or turn counters. Wake-ups, restart checks and `director-dev wait` still read the individual
terminals. Herdr computes the space status in the order blocked, done, working, idle. A completion outside
the user's view can therefore show as done until seen.

Before Start lead or restart sends the private script invocation, the pane must show a shell and
`hc get` must confirm the same live local terminal and creation time with `status: null`. The foreground
PID must match the terminal PID. Since a `bash -c` launcher can have that same PID, `foreground.argv`
must contain only Bash or the configured shell, alone (as a core restart relaunches it) or with its
`-i` flag. If the script directory remains
five seconds after sending, Director removes the unused script and shows a notice. It never retries
the send automatically.

**Exit Director** confirms in a dialog bound to the local bar, tab, project and verified lead.
It checks each worktree with read-only Git status and tests whether its HEAD is an ancestor
of the main checkout's HEAD. All worktrees and branches stay in place.

Confirmation suspends repair, restart, polling and queue delivery. Each local live dev with an
exact `director.project` label goes through `director-dev stop` from that root. The verified lead
gets the same Ctrl+C pair as restart, with up to ten seconds to return to its shell. The mod also
calls `_lead end` for that terminal. Closing the tab ends its watchers and CI polling. Pending
notifications and private events remain for the next lead to recheck. If there are unrelated
panes in the tab, close only Director's panes. A failure at one step does not skip later steps.

Only an explicit Exit marks the verified session in `data/director/lead-sessions/<space>.json`
with `reopen: true`. For the same folder the replacement pane waits at a shell for **Start lead**.
This permits resume across a changed terminal identity, still requiring a matching engine and
account directory. A normal status sample for the new session replaces the marked record.
Antigravity, and an added agent that had no conversation yet, are marked without a `session_id`: **Start lead** begins a new one and removes the record.
Core restart recovery otherwise requires the pinned terminal, creation time and marker.

The **Tech lead** header defaults to **Terminal**. The main copy remembers **Brief** per project root
in its local storage. It resizes the shared horizontal border down to Herdr’s minimum terminal height.
The lead remains attached to its pane and keeps running. Returning restores the header height and
focuses the verified terminal. No terminal shortcut is bound by the Brief.

While Brief is visible, the main copy reads the space’s saved lead session for the same folder and
terminal identity. The local reader takes up to six messages (480 characters each) from the last MiB
of Claude Code’s project transcript or the matching Codex rollout. It skips malformed and oversized
records, and tool and reasoning blocks. A message or handoff with a likely credential is replaced by
`Hidden: it may contain a credential.` and never quoted. It reads the handoff from
`.director/lead-state.md` and counts numeric check exits in the latest `.director/runs/<slug>/report.json`.
Board and Dev team data supply CI, waits, integration evidence and decisions. Closing a ticket does
not prove a merge. The Brief reports source and sync times. It never writes excerpts to shared storage.

**Pinned exchanges** are private to the user: `<data>/pins/<sha256 of the root>.json` (0600, folder 0700), `{"version": 1, "root", "pins": [{"id", "engine",
"session", "key", "asked", "at", "pinned", "message", "message_state", "answer", "answer_state", "open", "removed"?}]}`. Only
`brief.py ROOT CWD SESSION_JSON ACTION_JSON` reads and writes it. It locks `<sha256>.lock` and replaces the file atomically, so two windows can use it.

- `ACTION_JSON` is `{"do", "id"?}`: `pin` (`id` is the `exchange` of a turn of the Brief, the last exchange without it), `unpin`, `restore`, `list`, `show`, `find`, `texts`. Each but `texts` answers
  `{"pins": [{"id", "exchange", "session", "at", "text", "answer"}], …}`, newest first, or `{"error"}` with words for the user.
- **An exchange** is one message the user typed, or sent while the lead worked, and the last answer of the lead before the next one. A wake-up from
  Director also ends it, unless the user still waits for an answer. Tools, thinking and summaries of a compacted conversation are left out.
  `key` names the record of the message and `asked` its time and words. `open` is true while the lead can still add to its answer:
  the next `list`, `show` or `find` then completes the copy.
- **Limits:** 50 pins for a project, then `pin` is refused and nothing is removed. 20,000 characters of the message and of the answer, then the state is `cut`.
  A text with a likely credential is not saved: it is empty, with the state `hidden`, and the user is told.
- `unpin` writes `removed`. `restore` brings the pin back for 60 seconds, then the next call deletes it.
- A file that cannot be read is never written over: the next change renames it `<sha256>.<ns>.bad` and starts a new one. The list says so.
- **A copied text.** `texts` changes nothing and answers `{"texts": [{"exchange", "at", "text", "answer", "forms"}]}`, newest first, up to 6 MiB, from the same 64 MiB of the conversation as `find`.
  `text` and `answer` are the starts, without a likely credential. `forms` has the message and each text of the lead with only their letters and digits, in lower case: as a terminal shows them, then
  as they are written if that differs (links, blocks of code). Only the exchange that a message started has it: the others have an empty one.
- `pins.js` reads the clipboard at the click on **Pin copied message** and compares it there, up to 20,000 characters. The copied text never goes to a file, a log, a notice or a command: Herdr's `exec`
  has no standard input, and other programs can list arguments. A text under 24 characters must be inside one message. If no exchange has the whole text, its 40 longest rows or table cells count:
  half of them, or a fifth with a row of 24 characters. One match is pinned, 2 to 8 are listed, and more are refused, unless 8 or fewer are that text and nothing else.
- **Going back.** No row is saved. `find` reads up to the last 64 MiB of the conversation, and answers `find: {"why"}` (`closed`, `other` or `gone`), or the start of the message, of its
  neighbors and the end of its answer, with the same clues for each message that starts with the same words. `pins.js` then reads the terminal from its end, 128 rows at a time, and rests
  as soon as it has worked for 8 ms: Herdr stops a script that works too long at once. A message starts at the left edge with the mark of the agent, and never is the field being typed in.
  It must fit better than every other one. A message under 24 characters, or a conversation read only in part, also needs a clue around it.
- The row is read again just before `terminal.select` and `terminal.scroll`. No sure match, the alternate screen, another conversation or 20 seconds without an answer open the saved copy
  with the reason. Never a guess.
- Claude Code and Codex only. With another lead there is no way to pin, and the earlier pins stay readable.

Only Enter in the composer or its send button queues text. One message at a time stays in memory
for that project and lead. The same 1.5 s observation of a finished turn, core identity and turn recheck,
anonymous send and delivery lock used for lead events apply even with Wake on events off.
A change of project or lead cancels pending delivery. Closing or reloading the tab drops the queue.
An unconfirmed send requires checking the terminal before retrying. **Restore** copies the unsent
text into an empty composer without submitting it.

A feed switch can restore keyboard focus only within the call that changed it. Later clicks keep focus.

The Files column maps each dev to a worktree: its terminal cwd (`cwd`, else `foreground.cwd`) under the longest
`git worktree list` path (the main checkout, or `.director/worktrees/<slug>`). A dev worktree's stats are measured from
`merge-base(HEAD, <main checkout branch>)` (its commits plus its uncommitted work; "Uncommitted" switches to `HEAD`);
the main checkout's against `HEAD` (the empty tree before the first commit). Untracked files count as all added.
If Git lists its private directory first, Files and the editor use the working tree from `git rev-parse --show-toplevel`, run in the common Git directory for a linked checkout of a submodule.
For a folder outside the listed main path, the same Git lookup identifies the current checkout through a symlink. Matching also accepts macOS `/tmp/` for `/private/tmp/`. The selected path is the one Git lists.
Files trims spaces around a new path and treats every path component literally, including `__proto__`. Changed and All draw only visible rows.

The editor checks file size with Python 3 and distinguishes missing files from read errors. It refuses binary
files, text that is not UTF-8 and files over 1,000,000 bytes. Herdr saves by replacing the file, so Save sets the
file's extended attributes again. Lines typed in a file that only has CRLF endings are saved with CRLF. While editing, it keeps a private local draft under
`$HERDR_APP_HOME/data/director/drafts/` (mode 0700). Each draft records the absolute path, original disk text
and edited text. Each editor writes `<path SHA-256>.<editor ID>.<revision>` (0600) and trims only its own older revisions.
The latest revision for each editor is available on reopen, including older drafts named `<path SHA-256>.<revision>`. **Next draft** cycles through previews.
Saving, replacing or discarding a recovered draft clears only the selected draft through the revision seen. A newer revision and other editors’ drafts stay.
Recovering against a changed disk version requires Reload or explicit Overwrite. A failed save keeps the edits
and shows the error until a successful retry. Saving, undoing all edits or explicitly discarding clears the draft.
On host close an editor with unsaved edits writes a fresh checkpoint, even if another window already recovered its previous one. This final write is best effort. A crash can still lose the last edits.
The drafts folder also has `tickets-<sha256 of the project>`: the new tickets the user typed and did not create, a JSON list, the newest first.
Every view of the project shares it, so change one entry of the list and never write back an older copy.

### The Read view

A `.md` file has two views in the editor: Edit, and Read, the page. A report opens on Read, a file from Files on Edit. Read shows the text of the
editor, saved or not, and changing the view touches neither the text, the draft nor the undo history. `markdown.js` cuts the text into parts and `reader.js` draws them.
Over 200,000 characters, 10,000 lines or 400 parts (a picture, a code block or the text between them), Read says that the file is too long and Edit shows it.

The text can come from an agent, so it is only data:

- HTML in it shows as text. No command and no script runs.
- Nothing is loaded from the network. A picture of the web shows its description and its address.
- A link shows its host and its full address, then **Open** opens it. Only `http` and `https` addresses open.
- A picture is a file whose real path is in the project or in the checkout of the file. Its content decides that it is a PNG, JPEG, GIF, WebP or SVG, not its name.
  An SVG with entities, scripts or other files in it is refused. Limits: the first 20 pictures of a page, 10 MB and 40 million pixels for one (each image of an animation counts), 40 MB
  and 120 million pixels for all, 16,384 pixels a side, 2 MB for an SVG. A picture that is not shown says why in its place.

Herdr draws pictures of its own folder only. So the editor copies them to `$HERDR_APP_HOME/data/director/reader/<window>/` (0700), under a name made
from their content. A window deletes the copies it no longer shows, and its folder when it closes. A folder older than a day, left by a crash, is deleted by the next window that copies a picture.

## `director-ticket`

The CLI and the Tickets view share `.director/tickets.json` in the project's main working tree: from a linked
worktree, the main checkout; from a submodule or a separate Git directory, that repository's own working tree
(`core.worktree`); beside a bare repository, its parent folder. Every command accepts `--root DIR` (default
current folder). Outside Git, that folder is the root.

- `add TITLE` prints the new ID. `list` hides backlog, done and canceled tickets. `list --json` includes backlog tickets.
  `--all` includes every status in both formats. `show ID --json` returns one ticket.
  `set ID` updates fields (`--dev none` clears the slug and number). `done ID`
  sets status to `done`. `learned` prints `.director/learned.md`, where the view records user reassignments.
  Above 6,144 bytes, show only the latest automatic reassignment. If still long, show only the rules of the oldest entries
  with a `  - rule:` line until the text fits. Keep other notes whole and every rule. A last line explains the change. `--all` prints the file as it is. The file itself never changes.
- With `--json --with-revision`, `list` and `show` include an opaque `revision` of the stored ticket. Pass it to
  `set ID --if-revision TOKEN --if-status doing --if-dev SLUG --if-assignee dev` for a conditional
  edit. `--if-revision` alone checks only the revision, even on a paused ticket. `--if-status`, `--if-dev`,
  `--if-assignee` and `--if-ready` require an unpaused ticket. `--if-ready` also requires empty `waiting_on`.
  Check all supplied conditions under the writer lock. A mismatch exits 4 without writing.
- `set ID --activity preparing|reviewing|integrating|fixing|none` sets `activity` to
  `{"by":"lead","phase":"reviewing","at":"2026-12-20T12:00:00Z"}` with the selected phase
  and current UTC timestamp, or null for `none`. Missing means null. Activity alone leaves
  history, `updated_at` and notifications intact. Clear it on dev handoff and when entering
  `done`, `canceled` or `blocked`. Text list and show append e.g. `lead:reviewing` after the
  owner, with `(stale)` at 30 minutes or older. JSON retains the timestamp.
- `add` and `set` accept `--size small|medium|large`, `--estimate N` (AI dev minutes, integer ≥ 1) or `--estimate none` to clear the present estimate.
  See [Size, steps and time of a ticket](#size-steps-and-time-of-a-ticket), also for `steps` and `step`.
  `--comment TEXT` appends a comment, even by itself on `set`. Creating or moving a ticket into `blocked`
  (waiting for the user or an external dependency) or `canceled` (dropped) requires a comment, else exit 1.
  `comment ID TEXT... [--by user|lead|dev]` joins words with spaces and defaults to the lead.
- `add` and `set` accept `--depends-on T-12,T-13` to replace the direct dependencies or `--depends-on none`
  to clear them. The optional `depends_on` list defaults to empty. Keep the first occurrence of each ID
  in order. Unknown IDs in this project, self-dependencies and cycles fail with exit 1.
  Dependencies leave status unchanged.
- Each ticket in JSON includes two computed lists, never stored. `waiting_on` contains dependencies
  whose status is anything except `done`, including `canceled`. `blocks` lists open tickets that directly
  depend on this one, in file order. Text `list` and `show` mark waiting tickets with `waits on T-12, T-13`
  and flag cancellations with `⚠ T-12 canceled`. `show` also prints `blocks T-20` when applicable.
- `progress PCT [--ticket ID] [--json]` is for a ticket without steps. It clamps an integer to 0–100, and what is shown stays at 80 at most before the review. With no ID, update every `doing` ticket
  whose `dev` matches the current worktree's `director/<slug>` branch (exit 1 without a match). Record
  `progress`, `progress_at`, `progress_by` (`dev` on that branch, `lead` for an explicit ID elsewhere),
  `progress_dev` (current slug or null) and `progress_round` (current `dev_round`, default 1).
  Refuse an explicit ID bound to another slug on a dev branch. Keep board order and notifications intact.
  JSON returns the updated tickets as an array. The UI only shows reports for the assigned dev's
  current slug and round in doing or blocked. Hide older reports without attribution.
  Clear the report and advance its round on a change of dev, assignee or kind, on return to todo
  or doing, on fresh launch or on successful delivery of a new turn in doing. Pausing preserves progress. With steps, the percent of those that stay is written again.
- Every ticket in JSON includes computed `spent_min`, never stored. Sum elapsed time in `doing` over
  status history, excluding pauses from `paused` to `resumed` or read time for an open pause (`paused_at`).
  Count idle time while unpaused in doing, and leave out the time while the ticket waits for a decision or a dependency. Start at creation if created in doing. Round down
  to whole minutes after summing. Text `list` and `show` include time and progress when available
  (`est 20m · time in doing 14m · progress 40% · step 3 of 5: Tests · 5 to 15 min left`). `show` also prints all comments.
- `stats [--json]` lists every `done` ticket. Each JSON row has `id`, `title`, `estimate_min`, `spent_min`,
  `ratio` and four computed flow fields. Only tickets with an estimate and at least one minute in `doing`
  contribute to `summary.count`, `median_ratio` and `multiplier`. Other rows have a null ratio. The multiplier
  is the median ratio of unpaused time in doing to estimate, or 1 without samples
  (`median ratio n/a · suggested multiplier 1.00`). Recompute historical ratios with pauses and waits excluded.
  - `sizes` has for each size, over its last 30 finished tickets: `count`, the `min`, `low` and `high` that `--size` announces now, `announced` (how many had a range from the start)
    and `in_range` (how many ended in it). The aim is 7 of 10.
  - `lead_min` runs from creation to the last move to `done` (zero if created and left done). `queue_min`
    sums time in `todo` before the first `doing` (zero if started in `doing`, null if never started).
    `review_min` sums all time in `review`. `rework` counts returns from `review` to `doing` or `todo`.
    Round durations down to minutes after summing.
  - `summary.flow` gives the done `count`, `median_lead_min`, `median_queue_min`, `median_review_min`
    (whole minutes rounded down, skipping nulls), `p90_lead_min` (nearest rank from five tickets),
    `review_share` (median review divided by median lead), `rework_count` (tickets with any return)
    and `rework_rate` (that count divided by done count). Unavailable figures are null.
- Both the lead and the user can park tickets with `add TITLE --status backlog` or `set ID --status backlog`.
  The lead ignores parked tickets until the user moves them to `todo`. Parking clears `now` priority (never another level) and any
  pause, recording both changes in history. A user's Force now on a parked ticket moves it to `todo` first.
  Blocking and canceling also clear `now` and pause. Force now by the user unblocks to `todo` first.
  Reopen a closed ticket (`done` or `canceled`) before forcing or pausing it.
- `set ID --priority now` puts a ticket first. Clear it with `--priority none`, or with the level it had before. Both list formats put
  `now` tickets first, keeping file order within each group. Text marks them `NOW` after the ID,
  and ends the line with `priority high` for another level and `labels Bug, UI`. `list --priority LEVEL|none` and `list --label NAME` (without case) filter both formats.
  `show ID` prints `created_by`, `priority`, `paused_at` and `notified_at` when set.
- `set ID --paused yes|no` sets or clears `paused_at` without interrupting the dev or notifying the lead. Only the view's own pause interrupts it
  (`--by user --queue FILE`).
- `set ID --status canceled` interrupts the turn of the ticket's dev, whoever runs it. The dev stays open and idle, and its copy, branch and
  files stay. The ticket is saved and the lock released first, so a dev whose turn ends finds it canceled. `--terminal ADDRESS` limits an
  interrupt to this terminal. Both go through `stop_turn` of `director-dev`: the terminal must be live, `working` and carry the
  role, project, slug and task of that dev. Then `hc interrupt --timeout 5`, whose `outcome` says if the turn ended (its exit code is 0 either way).
  `--json` adds `dev_stop`: `interrupted`, `not-working`, `not-running`, `other-work` (the ticket was outside `doing` and the dev has
  another one there, so nothing was interrupted), `unverified` (another terminal has its name or address) or `failed` (it may still be
  working). Without `--json`, a line says it, on stderr for the last two. The exit code is 0: the ticket is changed in every case.
  A missing hc executable means `failed`. Only a verified absence means `not-running`.
  A pause or cancel during input can see `stopping` while the sender holds the lock. After delivery the sender checks the same
  ticket, terminal instance and turn. While the dev still looks idle or starting, it checks for up to five seconds.
  A resume withdraws the interruption. If the turn cannot be stopped, the sender reports the failure and updates the pending event.
  The same command again on a canceled ticket tries again.
  A separate `background` field on the ticket, command result and private event reports paused, resumed or stopped background commands.
  If ownership or the result is uncertain, it warns that background commands may still run, with a count and process IDs when known.
  The Board shows this result and includes it in the message to the lead.
  Text marks paused tickets `PAUSED` after any `NOW` marker. JSON includes the stored timestamp.
- File format `{"version": 1, "next": 1, "tickets": []}`. Each ticket has `id` (`T-<next>`, then increment),
  `title`, `detail`, `assignee` (`lead` by default, `dev` or `user`), `status` (board order `backlog`, `todo` by default,
  `doing`, `blocked`, `review`, `done`, `canceled`), `dev` (slug or null), `created_at`, `updated_at` and `history`.
- `priority` is `now`, `high`, `medium`, `low` or null (`set|add --priority now|high|medium|low|none`). Only `now` puts a ticket first,
  notifies the lead and shows as `NOW`. `add --by user --priority now` queues `now` instead of `new`, and `add` refuses `now` in backlog, blocked or closed (exit 4). The others order the tickets inside a Board column or List group, then file order. They match Linear's
  Urgent (1), High (2), Medium (3), Low (4) and No priority (0).
- Optional `labels` is a list of at most 10 `{"name", "color"}` (name 1–24 characters, unique without case, `#RRGGBB`). `add|set --label NAME[:#RRGGBB]`
  (repeatable, replaces the list) or `--label none`. Without a color, reuse the one this name has on another ticket, else derive a stable one from the name.
- Optional `external` links the ticket to its copy in another tracker: `{"provider": "linear", "id", "key": "ENG-12", "url", "synced_at"}` or null
  (`set --external JSON|none`). At most one per ticket, `url` in HTTPS. It is information: it never grants authority, and text that came from outside stays untrusted.
  A provider and id pair is unique in the file. Status mapping, when a tracker is connected: `backlog` ↔ backlog, `todo` ↔ unstarted, `doing` ↔ started,
  `review` ↔ started named "In Review" when the team has it, `done` ↔ completed, `canceled` ↔ canceled. `blocked` has no equivalent: keep the last mapped state there.
- `external` needs `provider` (`[a-z0-9-]{1,24}`), `id`, `key` and `url`. `synced_at` (UTC seconds with `Z`) may be null. Another key is refused.
- Optional `a2a` records work made with `add TITLE --from A-12 --message 1`. Example `{"conversation":"A-12","provider":"discord","channel_name":"support","who":"Ada","message":"40"}`. The message id is the one on the service. In `board`, a broken one is null.
- `board` returns only usable labels and links, so the view never draws what a clone or a hand edit broke. `list` and `show --json` keep the stored value.
- Optional `request` and `issue` say what GitHub or GitLab said last. Only `director-forge` and `director-watch forge` write them. One request, one ticket.
  `request`: `{"host": "github"|"gitlab", "number": 12, "url", "own": true|false, "author": "login", "state": "draft"|"open"|"merged"|"closed", "head": "<sha>",
  "checks": "none"|"pending"|"passed"|"failed", "review": "none"|"changes"|"approved", "conflict": true|false, "unread": 0, "at": "<ISO>",
  "size": {"files": 4, "added": 120, "removed": 8}}` (`size` is absent when unknown). `issue`: `{"host", "number", "url", "author", "state": "open"|"closed", "unread", "at"}`.
  `own` means that Director's mark is in the text and that its author is the signed-in account. `unread` counts what others wrote since the last look or answer. `at` is the
  last change of another value. They append no history and leave `updated_at`. `board` returns null for a broken one, and nothing trusts them for a merge.
- Changes to labels and `external` append no history entry and never notify the lead. Labels advance `updated_at`. `external` does not, so a sync is not an edit. Files without these fields read as null or empty, and are not rewritten for it.
- Optional `dev_number` stores a positive integer. On launch or reuse, update it on unpaused, open Dev tickets
  with that exact slug, preserving history, timestamps and notifications. Closed tickets keep their number.
  `set --dev SLUG` takes the number from the matching live dev of this project when available.
  Keep the number after stop and clear it on reassignment if the new dev has no number.
  Text `list` and `show` display `(Dev #2 · slug)` when numbered and `(dev: slug)` otherwise.
- Optional v1 fields include `estimate_min`, `progress` (integer 0–100) and `progress_at` (last progress timestamp).
  They default to null except `created_by` (default `lead`) and `comments` (default empty list). Comments are
  `{at, by, text}` oldest first, with a UTC timestamp, author (`user`, `lead` or `dev`) and 1–4000 trimmed characters.
  A ticket is paused while `paused_at` holds a UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`). Missing or null
  means unpaused. Closing a ticket clears `paused_at` with a `resumed` entry.
- Changes to assignee, status, dev, member, priority, `estimate_min` or `depends_on` append `{at, by, field, from, to}` (`by` is `lead`, or `user`
  with `--by user`). Pause and resume use fields `paused` and `resumed` with the old and new `paused_at`
  values. `--by user` also records title and detail changes. Times use UTC ISO-8601 seconds with
  `Z`. Replace the file atomically, preserving unknown keys, two-space indentation and final newline.
  Sync its content first, as for the private queue. A writer removes `.tickets.json.<12 hex>.tmp` files left by
  a killed one, since only the lock holder can own them.
- **One writer protocol.** Every change, the lead's and the view's, is a `director-ticket` command holding an
  exclusive `flock` on the `.director` directory across read, change and replace; the view never writes
  `tickets.json` or `learned.md` itself (it runs `python3 <appHome>/mods/director/bin/director-ticket` by absolute
  path). Before any write the IDs must be unique and `next` above every ID number; otherwise the command
  fails and leaves the file untouched. `.director`, `tickets.json` and `learned.md` are never followed through
  a symbolic link (the command fails instead), and only regular files are read.
- `set` and `comment` accept a hand-edited ticket without `history` or `comments`.
  Text `list` and `show` accept one that lacks a displayed field. They print a stand-in and
  a warning on stderr with the ticket ID, file and field. JSON keeps the stored record. An unreadable file, or
  a ticket without an ID, fails with the file path.
- Exit codes: 0 done, 1 error (invalid file, links, I/O), 2 usage, 3 unknown ticket, 4 refused by the
  ticket's state (forcing or pausing a closed ticket or one staying in backlog or blocked, an empty user
  title, or `enqueue` of a replaced notification).

### Size, steps and time of a ticket

A ticket has a size before it starts, its percent comes from steps that can be checked, and its time is calculated again as it goes. No model is asked. All these
fields are optional: a ticket without them stays valid and is not rewritten for them. An older Director reads `estimate_min` and `progress` as before and keeps the rest.

```json
{
  "size": "medium",
  "estimate_min": 25,
  "first_estimate": {"min": 20, "low": 5, "high": 45},
  "estimate_why": {"at": "2026-12-27T10:40:00Z", "by": "dev", "text": "The tests need a real database"},
  "steps": [
    {"text": "Format of the export", "done_at": "2026-12-27T10:12:00Z", "spent_min": 6},
    {"text": "Tests", "done_at": null, "spent_min": null}
  ]
}
```

| Field | What it holds |
| --- | --- |
| `size` | `small`, `medium` or `large`. Without it, the size comes from the first estimate: up to 12 minutes, up to 40, more |
| `estimate_min` | the present estimate of the lead or the user, in minutes in `doing` |
| `first_estimate` | the first one, with the range announced then. Written once and never replaced. Without it, the first is the oldest value of `estimate_min` in the history |
| `estimate_why` | the last reason given for the time: by the dev with `step why`, or with a new estimate and its `--comment` |
| `steps` | 3 to 7 steps in the order of the work, 1 to 80 characters each. `spent_min` is the time in `doing` of the ticket when the step ended |

- `add|set --size small|medium|large` takes the time from the last 30 finished tickets of that size in the project: the median, and the range from the 10th to the 90th
  percentile, where 8 of 10 fell. With fewer than 5 of them: 10, 25 or 45 minutes, and a range from a third to the double. `--estimate N` still works, alone or with `--size`:
  the range of the size is then scaled to N. Above 90 minutes, stderr says to split the ticket.
- `steps ID "Step" "Step" …` writes the list, and `steps ID none` removes it. A step that keeps its words keeps its end.
- `step done [N] [--ticket ID]` ends step N, or the first one that is open. Without `--ticket`, it is for the `doing` ticket of the current `director/<slug>` branch. It also
  writes `progress` and its attribution, as `progress PCT` does. Over the estimate and without a reason, it prints one line that asks for `step why "TEXT"`.
- **Percent.** The steps are 80 % of a ticket, the review 10 and the integration 10. `progress` counts for 80 at most before the review. In `review`, a ticket is at 80, then at 90 while
  its activity is `integrating`. Only `done` is 100. `progress PCT` is refused (exit 4) for a ticket with steps.
- **Rounds.** A ticket that leaves `review`, `done` or `canceled` for `todo` or `doing` starts another round: a list with an ended step is removed, and the time of the round starts at zero.
  Another dev, owner or kind opens every step again. Later rounds are planned as a small ticket, unless an estimate is given during the round.
- **Time that counts.** `spent_min` leaves out pauses and the time while the ticket waits: for a decision with `wait` (`dropped_at` says when one was dropped), or for a dependency that is not done. A dependency
  that was removed since counts until then.

`list`, `show` and `board` add a computed `pace` to a ticket in `doing` or `blocked` with steps or an estimate. The others have none. It is never stored:

```json
{"round": 1, "step": 2, "steps": 5, "text": "Tests", "left_min": [10, 20], "total_min": 30, "first_min": 20, "late": 1}
```

- `step` is the first open step, `steps` + 1 when all have ended. `steps` is 0 without a list.
- `left_min` is the range of the time left, in round numbers, or null without an estimate. The pace of a step starts as the estimate divided by the steps, and the ticket's own pace
  replaces it by one share for each step that ends. The range narrows in the same way.
- `total_min` is the time in `doing` so far plus the time left, in round numbers from 20 minutes. From `late` 1 the screens show it with `first_min`, the first estimate. When the pair is too wide for the List, the cell shows the new time and its tooltip and the open ticket show both. Both are null without an estimate.
- `late` is 0, or the highest threshold that is passed: 1 the estimate, 2 one and a half times the estimate or no step for as long as two were planned to take (10 minutes at least),
  3 two and a half times.

**What the thresholds have said** is not in the ticket: `watch.late` of the private event file holds `{"T-12": {"round": 1, "said": 2}}`, so that a ticket from a clone can neither wake a
lead nor silence Director. See [`director-watch`](#private-project-events-and-director-watch).

### Decisions on the Board

Each ticket may own a `decisions` array. The owning ticket comes first in `linked_tickets`.
Allocate project-wide `D-n` IDs above the largest existing number under the ticket lock. Never delete
a decision. Its revision starts at 1 and increases on every change.

```json
{
  "id": "D-1", "question": "Which export format?",
  "options": [{"label": "CSV", "cost": "No formatting"}, {"label": "XLSX", "cost": "One extra day"}],
  "recommended": "CSV", "why": "Works with the current importer",
  "linked_tickets": ["T-2", "T-3"], "wait": true, "kind": "user_choice",
  "status": "open", "revision": 1, "answer": null, "answer_text": null,
  "answered_at": null, "defer_until": null, "created_at": "2026-07-26T10:00:00Z"
}
```

- `created_at` is the UTC time of the question. Decisions written by older versions may not have it: show no time then.
- `decide add T-2 "Which export format?" --option CSV "No formatting" --option XLSX "One extra day"
  --recommend CSV --why "Works with the current importer" [--link T-3,T-4] [--wait]
  [--kind user_choice|external_wait] [--category KEY[,KEY...]] [--user-limit QUOTE]`
  prints the ID. Labels are unique. Supply at least one option.
  `decide list` shows open decisions. `--pending` also shows answers still waiting in this project's private queue
  that match the decision and revision. It leaves them queued. `--all` includes all statuses. All decision
  commands accept `--json`. A write returns the decision, a list returns an array.
- Store the applicable keys in `categories`. Use the keys from `director-dev decisions`
  plus `integration` with `--integration merge|push` (default `push`, stored in
  `integration`). Every level covers `merge`. Only `push` (Auto push) covers `push`.
  For a push question, name the branch and what approval covers. Decisions explains
  that approval lets the lead push. It never infers approval from an option label or position.
  At Local, refuse new lead questions requesting a push (exit 4). Existing questions stay
  readable and can still be resolved. Explicit user limits and user-created questions stand.
  Legacy `--integration auto` meant a flagged repo change. Keep that metadata on disk
  and check `repo_changes` for old commands and stored questions.
  For every open `user_choice` from the lead, with or without `--wait`, refuse without
  writing (exit 4) if all named keys are on. With no keys named, refuse if all decision
  switches are on and require `--category` if only some are on. Missing or unreadable
  settings allow questions.
- Reserve `external_wait` for steps only the user can perform. An open user choice
  may quote an explicit restriction in `user_limit` with `--user-limit`. Neither exception
  covers uncertainty or sensitivity. The Board marks its own questions with `--by user`
  (`created_by: "user"`). They bypass delegation and stay with the user.
- `decide take D-1 --revision N [--why TEXT]` checks the open lead choice under lock.
  All its categories must now be enabled. Supply `--category` for legacy questions.
  Stored categories and required levels cannot be replaced. Reject stale, resolved,
  still deferred, user-created, external or user-limited questions. Keep the ID and
  links, save the previous revision, status, wait, reason and deferral in `history`,
  increase the revision and adopt the recommendation as below. Preserve the reason
  unless replaced. Only this wait clears. OK and Revert remain available. `history` keeps the question as it was: `revision`, `status`, `wait`, `why`, `defer_until` and its `created_at`,
  so that the time it waited stays out of `spent_min`.
- `decide add T-2 "What to do with pull request 12 into main?" --request HOST NUMBER SHA --recommend LABEL --why TEXT` asks about somebody else's pull or merge request, at the commit that
  was read. It stores `"request": {"host": "github", "number": 12, "head": "<sha>", "remote": "github.com/acme/shop"}` (`remote`: the one that `director-forge` used last) and adds the category `pull_requests`. The labels are fixed: `Accept as it is`,
  `Accept, then correct`, `Ask for changes`, `Comment and wait`, `Refuse`. Without `--option` it offers all five. Only a click on the Board answers it (exit 4 otherwise). The answer
  that counts is the copy under `merges[<root>][<D-n>]` in `ticket-queue.json`: `{"host", "number", "head", "remote", "answer", "at"}`, with `base` when the question said ` into BRANCH?`, and `no_checks: true` when it said `This project has no checks`.
  Such a question is always the user's, whatever is delegated, in three cases: Director opened the request (noted in the private event file once `director-forge` read it), the question says `This project has no checks`, or
  the lead has a playbook other than `LEAD.md`. `take` and `--decided-by-lead` are then refused.
- `decide add … --decided-by-lead LABEL` records a resolved `user_choice` before acting.
  LABEL must equal the recommended option. Reject `--wait` and external waits. Store
  `status: "decided_by_lead"`, `wait: false`, the chosen label in `answer`, the reason in `why`,
  equal UTC `created_at` and `answered_at`, and null `acknowledged_at`. No notification or wait.
  Board reads keep lead decisions available even on closed tickets. **Lead chose** lists the
  unreviewed choices, **Done** the acknowledged and reverted ones.
- **OK** runs `decide ack D-1 --revision N` to stamp `acknowledged_at` in UTC without notifying.
  **Revert** requires confirmation and runs `decide revert D-1 --revision N --queue FILE`.
  Both require a current `decided_by_lead` revision under lock (exit 4 on stale or repeat).
  **OK to all** runs one `ack` per listed choice with the revision on screen, continues after an exit 4 and names
  the refused IDs. Only `open` decisions count on the **Decisions** entry of the bar.
  Even after OK, Revert marks the choice `reverted`, stamps UTC `reverted_at` and sets
  `revert_ticket` to a new user-created Dev change in `todo` titled `Revert D-1: <question>`.
  Its `reverts_decision` and `linked_tickets` record the original IDs without adding dependencies.
  Detail includes those IDs, the choice, reason and all options with costs. Save both changes
  together and queue the follow-up as a normal user `new` event. Its queued title is just
  `Revert D-1` to keep project-supplied question text out of terminal input. Never undo code directly.
- While open or deferred, `--wait` appends the ID to each linked ticket's computed `waiting_on`.
  Answer or drop removes just that wait. Keep statuses, pauses, manual blocks and dependencies intact.
  Closing a linked ticket returns a warning with unresolved IDs. Board reads always include their owners,
  even with `--done 0`. The Board's `boardView` is the one page its tab shows: `board`, `list`,
  `decisions` or `team` (`ticketsView` keeps the layout Board returns to). A close returns `unresolved_decisions` in JSON
  when any remain.
- `decide answer D-1 --revision 1 --option CSV [--text TEXT]` records the exact label in `answer`,
  optional verbatim text in `answer_text`, status `answered` and UTC `answered_at`. With only `--text`,
  `answer` is the verbatim text. Use `--defer-until YYYY-MM-DD` instead to set `deferred` until
  that future local date. Reads count due decisions as open without a write. `decide drop D-1
  --revision N` sets `dropped` without authorizing work. Both require the current revision and an
  unresolved decision under lock (otherwise exit 4). Comments never resolve a decision.
- A question with `merge` comes from [`director-dev land`](#give-a-task-land-it-director-dev-give-and-director-dev-land). Only a click on the Board answers it (otherwise exit 4),
  whatever the decision switches say. Its page says that a yes merges.
- The Decisions page keeps one draft per project and decision, in memory: the option, the words and the revision they were for. Sending it
  ends it. A decision resolved by someone else keeps only the words, to copy or discard. If the revision changes, keep the draft and send nothing until the user confirms it or
  chooses again: typing more words does not confirm it. An answer always sends the revision on screen. Later, Drop and Revert end with the revision they were opened on.
- **Ask the lead** adds a user comment `About D-1: <words>` to the first linked ticket. It never resolves the decision.
- Board answers and drops pass `--queue FILE`. Their private events use the decision ID, kind
  `answer` or `drop`, the new revision, `title` (question), `assignee` (user), `linked_tickets`,
  `answer` and `answer_text`. They are independent of ticket notifications and other decisions.
  After ticket events, `next` verifies the stored decision against the private event. `ack` removes only that queued
  revision. Without a queue, CLI changes are local records only. Deferral sends nothing.

### Investigations and implementation

- `add` and `set` accept `--kind change|investigation`. Missing `kind` means `change` on v1 tickets.
  Record kind edits in history. List and show mark investigations. Give each investigation a unique
  run slug in `dev`, including for lead-owned research.
- Start the dev and use `ask`. For an investigation in doing or review, `ask` and `run` expect
  `<root>/.director/runs/<slug>/report.json` by default. Its `report` is the absolute path of a
  nonempty UTF-8 file directly in that directory: Markdown (`.md`, at most 1,000,000 bytes for the editor) or HTML
  (`.html`, at most 10,000,000 bytes).
  Reject links and non-regular files. Missing or invalid deliverables fail the expectation (exit 1).
  No commits or diff are required. Even a successful `run` keeps the investigation dev alive.
- On review or conversion, save the validated absolute path in `investigation_report`.
  Preserve it across dev changes. A missing or invalid report must still allow review for diagnosis.
  A new investigation round in doing uses its own run. Legacy investigations use the slug until
  the path can be saved. Converted changes read the saved report even after report.json is replaced.
- `director-ticket report ID [--open]` validates the files on demand and returns `{root, report, format, token}`.
  `format` is `markdown` or `html`. The token binds confirmation to that ticket and report snapshot.
- Open report shows Markdown in the [Read view](#the-read-view) of the editor. `--open` opens an HTML report with `xdg-open`
  (Linux) or `open` (macOS), after the same checks, and does nothing more for Markdown. Only a click on **Open in browser** or
  **Open report** passes it. If no browser opens, exit 1 with the path. Director never draws HTML.
  Review actions remain visible even with a live dev or no remaining worktree.
- Only after the user's go, `implement ID --confirm TOKEN --queue FILE` rechecks the snapshot under
  the writer lock. Require an unpaused investigation in review with no unmet dependencies. Convert it
  in place to a `change` in `todo`, clear progress, keep its dev, history and dependencies, and save
  the absolute report path as `investigation_report` for the new brief
  (`.director/runs/<slug>/implement.md`) before replacing report.json.
  A user edit cannot substitute `set --kind change` for Implement in review.
  This command acts as the user and queues `implement` (before `comment`) through the private
  notification protocol below. Leave the
  ticket in review if the private queue cannot be written.
  Only the delivered user action conveys approval from this flow. Separately, an explicit
  instruction or enabled `investigations` allows the lead to convert a ready review with
  `set --kind change --status todo` as lead and preserve the report path in a comment.
  A file or recommendation alone never grants approval. Away investigations remain report-only.
- For the new brief, `director-dev ask <slug> --if-clean <original-base-oid> ...` requires the idle
  dev in the original worktree, on its own branch, with a clean index and working tree, and both
  HEADs (worktree and main checkout) still at the original base. Otherwise send nothing and restart
  from the report in a fresh worktree, preserving any experiments.

### The user's notifications (Tickets view → lead)

- `add`, `set`, `done` and `comment` with `--by user` are the view's actions. Each notification sets
  `notify_lead` and increments `notify_rev`, even for another notification of the same kind.
  Adding queues `new`, closing queues `close` and reopening for active work queues `reopen`. Force now queues
  `now` and resumes a paused ticket. Repeating Force now alone while `now` is pending changes nothing.
  After delivery it queues a new revision. Pause and Resume queue `pause` and `resume`.
  Blocking queues `blocked`, canceling queues `cancel` and
  unblocking to `todo` or `doing` queues `resume` (Force now queues `now`). A user comment outside backlog
  queues `comment` unless the action already notifies or a matching request is waiting in the private queue.
  A follow-up comment keeps that request's kind and pause outcome under a new revision with the latest comment.
  A user reassignment also appends `- YYYY-MM-DD · "<title>": <from> → <to> (set by the user)` to
  `learned.md` (created with `# What Director learned`). Without `--by user` the CLI never changes
  `notify_lead` or `notify_rev`.
- Adding a backlog ticket is silent. Moving an existing ticket into backlog queues `pause` immediately
  to tell the lead to leave it alone, without interrupting the dev or setting `paused_at`. Only `pause`
  can be delivered while parked. Moving it to `todo` queues `new`, or `now` for Force now.
- `--json` on `add`, `set`, `comment` and `done` prints
  `{id, root, changed, notify: {kind, revision} | null, queued, revision, dev, dev_number?, activity, spent_min, waiting_on, blocks}`
  and `dev_stop` for a pause or a cancel (`root` is the resolved project root, `revision` the stored ticket after this command, for `--if-revision`: the view's Undo
  sends the previous value with it, so it never overwrites a later change).
- **Trust boundary.** A pending `notify_lead` in `tickets.json` is never enough: the file travels with the
  project (clone, pull, checkout). The mod delivers only events in the user's private queue
  `<appHome>/data/director/ticket-queue.json` (outside every checkout, under `ticket-queue.json.lock`):
  `{"version": 1, "events": [{root, id, kind, revision, title, assignee, at, outcome?, comment?, replaces?}]}`, at most one per
  `root` + `id`. `--queue FILE` on `add`/`set`/`done`/`comment` records the event under both locks (tickets, then queue).
  The message uses the queued title, assignee and optional comment from that action.
  Queue first, then save the ticket. If either write fails, exit 1 and keep both files as they were, so a
  retried `add` never leaves a duplicate. `replaces` holds the event this one replaced. If the command
  dies before saving the ticket, `next` restores that event, matching its own kind and revision.
  To withdraw a request, save the ticket first: `next` drops an event that its ticket no longer waits for.
- Before pickup, a user edit with `--queue` supersedes a matching private `new`, `now`, `reopen` or
  `implement` request. Reassigning between Dev and Lead keeps the request under a new revision with
  the new assignee. Keep the private title and comment unless the user supplies replacements.
  Assigning to You, canceling, closing or parking the ticket withdraws the pending request silently,
  without stamping `notified_at`. So does another priority for a `now` request, and only for that one. After pickup the usual cancel, close and backlog notifications apply.
  Reassignment alone never creates a request from an imported or acknowledged notification.
- Pause and Cancel interrupt the dev in the command that saves them. For a Pause, the view captures the dev terminal's
  address at the click (live, role `dev`, name `dr-<slug>`, same `director.project`) and passes it as `--terminal`.
  **Cancel ticket** passes none: the dev to stop is the one the ticket names. It is the same in the menu of a card, the List, the open ticket,
  a drag to **Canceled** and for several tickets, one after the other.
  The command queues the event with the outcome `stopping`, interrupts the dev, then writes what happened as `outcome`, also into a
  request that a comment renewed meanwhile. If the command dies in between, the lead reads that the dev was about to be interrupted and
  looks at it. The lead is told exactly that outcome; the view shows an error for `failed` and `unverified`.
  `enqueue ID --kind pause --revision N --outcome O` is for a screen from before an update, which interrupted the dev itself.
- `next --queue FILE` prints the first deliverable event of the project as
  `{id, kind, revision, title, assignee, outcome, background?, comment?}` or `null` if none. The ticket must still
  have that `notify_lead` and `notify_rev`. Pickup requests also require a matching Lead or Dev assignee
  and an unpaused ticket in `todo`, `doing` or `review`. Implement still requires a change in `todo`.
  While blocked or canceled, only the matching status event and comments are deliverable.
  Leaving either status invalidates its status event. Order is `now`, `cancel`,
  `pause`, `blocked`, `close`, `resume`, `reopen`, `implement`, `comment`, `new`, then oldest ticket. Drop undeliverable
  events of this root from the queue.
- `ack ID --kind K --revision N --queue FILE` (after delivery) clears `notify_lead` and stamps
  `notified_at` only if that exact event is queued and the ticket still holds that kind and revision; it
  removes the event either way and prints `{"acked": true|false}`. A newer notification stays pending.
- `board [--queue FILE] [--done N|all]` is the view's read: `{root, path, tickets, omitted_done}`, tickets
  without `history`, closed tickets limited to the N (default 100) most recently updated (a closed ticket with a
  pending notification is always included), and `notify_queued` (bool) on tickets with a pending
  `notify_lead`. The view shows a pending notification that is not queued as **not sent** (it came with the
  project files) and never delivers it.
  `--done all` includes every closed ticket. The Board uses it for **All**, search and Decisions, as does the Inspector when showing closed tickets.
  The view checks every 2 s but runs this command only when something may have changed. `readBoard`
  (ticket-model.js) compares the text of `tickets.json`, the delivery queue, `state.json` and the project's
  event queue, and shares one result between views that ask for the same root and options. If the
  view that started the read closes first, the next one to ask or to wait starts it again. It runs the
  command after any write by the app's ticket commands, at each completed minute of a running `doing`
  ticket, at local midnight if a decision is deferred, and at least every 30 s. Above the host's 1 MiB read limit,
  compare file size and modification time in nanoseconds. The command gives the next running minute in
  `next_minute` (epoch ms) when a ticket is running. Other read or parse failures run the command at every check. A project without
  `tickets.json` counts as unchanged until the file appears. The Dev Team cards read the board the same way when Files
  is closed. A new input
  or a new time-dependent field in `board` must be added there too.
  The Inspector’s Tickets tab uses the same actions as the Board and List. A menu keeps the ticket IDs it opened on, even if a refresh moves the cursor.
  When displayed tickets reference omitted dependencies, `omitted_dependencies` maps those IDs to
  `{title, status}` for the List and Board tooltips. **Hide waiting** filters only the Board.
- Delivery (main.js): the lead's turn must be observed over for 1.5 s (blocked, working or unknown
  restarts the wait), with the layout settled and the tab on screen. After a send, the next one waits for
  that message's turn: the lead seen at work, the terminal's `turn` counter changed, or 30 s at most. Setting the clock back restarts at most those 30 s and keeps receipts for sent requests. It rechecks
  readiness just before `hc send`. For pickup requests it rechecks the ticket revision, kind, status
  and assignee after `next` and names the assignee in the message. It asks the CLI for the next event
  only when the queue file changed (a failed answer is retried after 10 s).
  A turn is over when the lead is `idle` or `done`, or for Claude Code when only its background commands still run.
  Claude Code then often stays `working` and hc's `turn` and `status_ms` do not move. `turnOver` requires all of:
  its root status says `N shell(s) still running`, exactly N of its hc records are `working`, none is `blocked`. At
  work the status has no such detail, even with background commands. Anything else counts as work. `hc get` holds
  the detail in `status`, Herdr's `terminals()` in `report`.
  The mod remembers in memory each request it typed (root, ID, kind, revision and time): a failed `ack` is retried
  every 10 s without typing the request again, and two spaces on one project never both deliver it.
- A new ticket defaults to **Dev** and `backlog`. The CLI's `add` defaults remain `lead` and `todo`.
  The Board and List shortcut runs the same user status change as choosing `todo` on the ticket.
- A card dropped in another column and every property of an open ticket use the same save: `show --with-revision`, then
  `set --if-revision … --status`. If the ticket left its status meanwhile, nothing is written and the Board says so.
  `blocked` and `canceled` ask for the comment, and closing a ticket with a live dev for the confirmation, before the write.
  A drag only follows the pointer from the press to the release and redraws at most about 30 times a second.
- A queued request the lead has not picked up yet shows **queued**. For an unpaused `doing` ticket
  assigned to a named dev with no live terminal, the view shows **dev starting** for two minutes after
  the slug was assigned (comments leave this unchanged), then a static **dev stopped** pill. A previously
  seen terminal that disappears shows **dev stopped** at once, even while a request is queued.
- When a turn ends without the `--expect` file and an open, paused ticket names that dev,
  `director-dev ask`, `run`, `reply` and `wait` exit 5 and print the ticket ID on stderr. Even `run` keeps the
  dev open without `--keep`. The same goes for a ticket of that dev canceled since the turn was sent, if it was in `doing` or the
  dev has no other one there. No ticket then moves to `review`. `ask`, `run` and `reply` look at the tickets again right after
  the send. A pause or cancel since the last check interrupts that turn.

### Away mandates and return summaries

**I'm away** is a user action for one canonical main checkout. The private v1
`ticket-queue.json` holds an optional `away` map keyed by that root. Keep the mandate
and its user notification in one atomic replacement under the queue lock. Every queue
writer preserves the map. Never import these records from project files or store them there.
Each value is a list in start order. Only the last entry can authorize work. Keep earlier
pending summaries when starting again. Example entry (times are Unix seconds)

```json
{"id":"M-3","revision":1,"started_at":1797497000,"until":1797500600,
 "tickets":["T-2","T-5"],"max_concurrent":2,"note":"Check the import first",
 "stopped_at":null,"returned_at":null,"summary":null}
```

`ended_at` is added by the first command that sees the deadline behind it: `show`, a scan or a refused dispatch. A mandate with `ended_at`, a summary or `returned_at` is `expired` for good, also when the
clock is set back. `stopped_at` stays null because the user did not stop it.
New mandates include a random `permit` with 32 hexadecimal digits. Start writes `away-<permit>.active` beside the private queue before saving the mandate.
Under the queue lock, expiry removes this file before saving `ended_at`. An absent permit file keeps dispatch on hold after a failed save and clock correction.
The next check tries to save the end again. Show includes the write error in `error`. If the queue is unreadable or expiry cannot be saved,
`give`, `ask`, `run` and `director-ticket next` report one error and exit 1. Dispatch for a project without a mandate needs only a readable queue.

- `director-dev away show` returns JSON with `root`, `mandates` (including computed status
  `active`, `expired` or `stopped`) and `ready` tickets (empty with `error` on a Board failure). All actions accept `--root DIR`.
  `start --tickets T-2,T-5 --until SECONDS --max-concurrent N [--note TEXT]` rechecks a
  nonempty, explicit subset of ready Lead or Dev todo tickets under the ticket lock. Exclude
  pauses, unmet dependencies and decision waits. Each ready ticket includes a `snapshot`
  (SHA-256 of its ID, creation time, title, detail, owner and kind). The dialog sends selected
  snapshots in ticket order via `--snapshots HASH,HASH`. Reject stale selections. Store each
  selected title and snapshot in `scope` keyed by ID and check again at dispatch. On show,
  each mandate lists `changed` IDs with a missing or different snapshot. Board reads with
  the private queue keep selected tickets available for links even beyond the closed limit.
  Require a future deadline and a positive safe integer limit. The dialog defaults to the
  project cap when set. Otherwise it tracks the number of selected Dev tickets (minimum 1)
  until the user edits the field. Allocate the next project M-number. Refuse overlapping
  mandates. The note can only narrow scope.
- `stop M-3 --revision 1` ends an active mandate immediately. Start and Stop queue
  `away` and `back` with M-ID, revision, `until`, user assignee and timestamp. Replace
  the previous event for this mandate. Deliver ahead of ticket requests, even when hidden.
  Match against private state on next, suppress expired starts and ack only the exact event.
  Never send notes or titles as terminal input. Expiry never impersonates the user.
- End authority at the earlier of Stop and the deadline, even offline. On scan enqueue
  one `away-ended` hint per ended mandate (M-ID, empty instance, deduplicate via
  `watch.away`), including after reload. Skip mandates with a summary and withdraw their pending hints.
  Wake off still allows these return reminders alone.
  A reminder never authorizes dispatch. Leave existing turns running.
- While active, `director-dev start|run|ask|reply` require `--mandate M-3`. Recheck the
  project, deadline and current slug's open tickets (all selected, unpaused Dev tickets
  in todo, doing or review with no waits). Apply both concurrency limits under the
  number lock on launch (exit 75 when full). An ended or superseded ID never works.
  After Stop or expiry, ordinary dispatch waits for **Resume**
  (`away resume M-3`) or a new mandate. Resume grants no new work.
- `summary M-3 --revision N --verified TEXT --integrated TEXT --failed TEXT --decisions TEXT`
  records those four fields once after the end. Use ticket and decision IDs for Board links.
  A lead comment beginning with `Flagged:` marks the card in Board and List. At summary time
  collect new such comments on selected tickets during the mandate into optional `summary.flagged`
  with ticket IDs. Preserve fractional seconds in flagged comments' UTC `at` and the mandate's
  Unix `started_at` and `stopped_at` to distinguish flags just before and after the mandate.
  Flags are informational and grant no authority.
  Stop and summary each increment the revision. Resume stamps `returned_at` independently
  so it cannot invalidate a pending summary. Keep the latest card until the next start.

### Keep-awake timers

Off by default. **I'm away** can request a timer ending at the mandate's `until`. Start the timer first, cancel it on refusal of the mandate and release it on Stop or replacement.
The **Workflows** list takes a separate future local end time. The bar owns both requests even when hidden. **Stop timer** releases only that request.
No mandate, schedule, permission or power setting changes when a timer ends. Closing the tab or changing projects releases both. A reload does not restore them.

`python3 -IS mods/director/awake.py DATA ACTION` uses Director's private data directory. Each call answers in JSON, with `{"error":"…"}` on failure.

| Action | Result |
|---|---|
| `battery` | `{"battery":true}` when discharging, otherwise false |
| `start UNTIL` | Unix seconds. Returns `{"id":"awake-<32 lowercase hex digits>.lock"}` once the helper has started the power tool |
| `pulse ID` | Checks the lock and updates its modification time. Returns `{}` |
| `stop ID` | Unlinks the file. Returns `{}` even if already gone |

Each detached `awake.py DATA hold ID UNTIL DEADLINE` holds an exclusive flock on one empty `DATA/ID` (0600, created exclusively, no links).
It checks every half second for removal and stops at the earlier of the wall time and the original duration on the monotonic clock.
The bar sends a pulse every 15 seconds only while on. After 45 seconds without one the helper exits, including after a crash of Herdr.
Cleanup can unlink these files without sending signals to stored process IDs. A forced exit can leave an inert file. The next pulse removes it.

On Linux, `systemd-inhibit --no-ask-password --what=sleep --mode=block` runs `/bin/cat` on a private pipe.
Its echo proves acquisition. EOF releases it even on a helper crash. Blocking sleep also covers logind's idle suspend, while blocking idle itself would interfere with [idle screen locking](https://www.freedesktop.org/software/systemd/man/latest/logind.conf.html).
On macOS, `caffeinate -i -t SECONDS -w PID` watches the helper and has its own timeout. Neither requests a display lock or a change to lid handling.

### Commands started every few seconds

`python3 mods/director/cached.py <command file> ARGS` runs a command of `bin/` as a direct start would, and keeps its compiled code in
`$XDG_CACHE_HOME/director/compiled` (default `~/.cache/director/compiled`), never in the installed or linked folder. Python checks the file's date and size
at each start. Without a writable cache the command still runs. `director.js:cachedPython` starts `director-status`,
`director-watch`, `director-dev`, `director-ticket` and `director-chat` this way, and starts them directly when Python cannot open
the launcher (an update that has not brought it yet).
`director-dev`, `director-ticket`, `director-watch`, `director-chat` and `director-a2a` read the other commands whose functions they use
through `load` of the same file, and as plain scripts when they are copies in `~/.local/bin`, with no launcher beside them.
`director-dev` starts the others by the same rule.
In the tests, `moduleSource` of `tests/director-host.js` drops the launcher before a fake `exec` sees it.

The Workflows, Team, Agents and Local model pages start their commands in the same way, through `director.js:cachedPython`.
`director-team`, `director-agents`, `director-connect`, `director-github`, `director-forge` and the modules `workflow/`, `local/`, `runtimes.py`
and `forge.py` read the other commands through `load`, and `director-workflow` starts `director-connect` through the launcher for each
request to n8n. A command alone in `~/.local/bin` reads the others as plain scripts.

### Private project events and `director-watch`

`state.json` → `projects[<root>].lead.watch` is a boolean, on when absent. **Settings → Automation →
Wake on events** applies at once and stays with the project through Swap. Off suspends collection
and delivery except for away return reminders. Pending work survives and is checked again on enable. User notifications are independent.

Each main checkout has one private file under `<appHome>/data/director/events/<key>.json`.
The key is the lowercase SHA-256 hex of the canonical absolute root encoded as UTF-8. Writers hold
an exclusive flock on the sibling `<key>.json.lock` through read, update and atomic replacement
(mode 0600). Never import an event file from the checkout. Preserve other producers' fields and kinds.

```json
{
  "version": 1, "root": "/abs/root",
  "events": [
    {"id": "T-7", "instance": "f29c", "kind": "dev-ended", "revision": 8, "at": 1797497030}
  ],
  "next": 9,
  "claim": {"token": "random", "until": 1797497160, "events": [
    {"id": "T-7", "instance": "f29c", "kind": "dev-ended", "revision": 8, "at": 1797497030}
  ]},
  "delivered": [{"id": "T-5", "instance": "", "kind": "ready", "revision": 7,
                 "at": 1797496900, "delivered_at": 1797497000}],
  "last_woken": 1797497000,
  "watch": {"tickets": {}, "devs": {}}
}
```

- Times are Unix seconds. `events` holds pending entries in revision order. One entry per
  (root, ticket ID or empty string, dev launch instance or empty string, kind). A new transition
  replaces that key with a fresh project-wide integer `revision` from `next`. Unchanged observations
  do nothing. Producers may add fields. Only recognised kinds can enter a lead batch.
- The main copy runs `director-watch scan --root ROOT --data DIR --devs JSON [--lead JSON]` even with the tab
  hidden or the lead busy. DIR is the private Director data folder. The dev snapshot contains
  `{slug, instance, state, turn}` for local live devs labelled for ROOT. `observe` takes a partial
  snapshot from `director-dev` at turn boundaries so quick runs survive between scans.
  `--lead` gives `{state, started}` for A2A. A working or blocked turn keeps the Unix second it was first seen until the turn, terminal, process or project changes.
  Otherwise `started` is zero. Without the option the lead state is unknown.
  The optional dev field `started` is the terminal creation time in ms. A dev event may
  store the original `slug` to invalidate it on reassignment. Never interpolate it into a message.
  `watch` keeps the detector's ticket and instance observations across reloads.
- The page stops a scan after 5 seconds. Its time grows with the number of tickets, never with tickets × events: 10,000 tickets that become ready together are one scan.
- A scan at rest answers from `events/<key>.quiet` without reading anything else: `{args, at, until, paths, stamps, answer, leases}`.
  `stamps` are the inode, size and date of every file a scan reads (settings, queues, tickets, reports, the tools themselves),
  `until` the first grace, claim, mandate or CI date still to come, 60 s at most. A scan writes it only when it had nothing to deliver and
  no file is younger than 2 s. Anything different means a full scan. `leases` are the files it touches before it answers (see [Discord bots online](#discord-bots-online)). Never follow a link for it, and never use it for events.
- An event file that is not a JSON object (a power cut) moves to `<key>.bad` and the next scan observes everything again.
- A source that cannot be read (away mandates, chat reminders, workflow news or `tickets.json`) stops only what depends on it.
  The scan prints its answer and exits 1 naming the file, so Director warns. With a `token`, `ci_due`, `forge_due`, `a2a_due` or `live_due` it exits 0 first, and the next scan warns.
- A dev that is open and has had no brief yet does not wake the lead by becoming idle. Its first send, a report, an error or a later turn does.
- `dev-ended` covers a completed turn or fresh standard run report (file identity and time only),
  `dev-asking` a blocked dev, once for each turn, `dev-gone` a lost instance or a doing ticket without its dev for
  two minutes. A newer working or blocked turn of the same instance clears the previous `dev-ended`.
  An explicit `director-dev stop` tells the watcher which instance it stopped so it can forget that dev
  and withdraw its `dev-gone`. `unblocked` means a nonempty computed `waiting_on` became empty, including when
  a decision was the last wait. The answer stays in the user's queue. `ready` fires once after
  two minutes without an edit on an unpaused, dependency-free `todo`, or at the next scan when a workflow run waits
  for the lead to do it. Later edits do not repeat or drop it. A status move, a pause or a new wait re-arms it. Skip parked,
  paused, blocked and closed tickets. Drop obsolete signals before claiming.
- `late` says that the round of a dev's ticket takes too long: once when its `pace.late` reaches 2, once more when it reaches 3, so twice at most for one round, also after a new estimate.
  `watch.late` keeps what was said, `{"T-12": {"round": 1, "said": 2}}`, through pauses. A ticket that is paused, waits, is blocked or is in review says nothing, and a hint that was not
  delivered yet is withdrawn then, to be said later if it is still true. No model runs for it.
- `run-ended` fires once per workflow run that ends with tickets in `review`, with `run`, `name` (the workflow) and
  `tickets`, and the bridge's id as `instance`. It is dropped when none of them is in `review` any more. The hint gives the run number and
  the ticket IDs, never the name: `director-workflow run-show RUN` has it.
- `scan --claim` reserves up to 64 hints under one random token for 130 seconds (longer than the
  send timeout). Snapshot the claimed events so concurrent replacements keep their own revisions.
  Returns `{pending, last_woken, token?, events?}`. A second consumer waits. Ignore a claim or CI
  date beyond its longest duration, written before the clock moved back. A claim gets 60 seconds of slack,
  so a small clock correction keeps it. Only the
  same verified local lead, its turn observed over (same rule as for tickets) for 1.5 s on the same turn and rechecked immediately
  before sending, receives one line starting with `Director: event`. Send fixed re-check hints
  and validated IDs only. A kind that the screen does not know (the commands are newer than the screen in memory after an update) is sent as
  `project event` with its ticket ID, if any, and none of its text. A malformed event holds its batch: a bad ID, or a chat among other kinds. Events convey no user authority. Both queues share the turn guard.
- `ack --token TOKEN` after a successful send records delivery (last 100 entries), stamps
  `last_woken` and removes only those exact revisions. `release --token TOKEN` on failure or a
  readiness change frees the claim without acknowledging it. Both take the same ROOT and DIR.
  Without acknowledgement a crash leaves the batch replayable after expiry. A crash between
  send and ack can repeat a hint, so always check current state before acting.
- `director-ticket board --queue FILE` includes `watch: {enabled, pending, last_woken}` for the
  Board header, reading the private data beside FILE. Before the first delivery `last_woken` is null.
  An unreadable queue or settings file returns `watch: {error: true}` without blocking the Board.

### Follow GitHub CI after review

**Settings → Automation → Follow GitHub CI** saves `projects[<root>].lead.follow_ci` in
`state.json`. Only literal true enables it. It stays with the project through Swap and requires
**Wake on events**. Neither setting grants permission to push, merge or run external instructions.

- `director-ticket ci ID --revision SHA [--pr URL]` records the full 40-hex pushed commit and
  optional `https://github.com/OWNER/REPO/pull/N` on an open ticket. The open ticket can do the
  same with `set ID --ci-revision SHA [--ci-pr URL]`.
  The `ci` command prints the CI object with a computed `enabled` flag from this Herdr's settings.
  Repeating the target is idempotent. A replacement discards old evidence. CI alone preserves
  ticket order, history, status and user notifications.
- Optional ticket `ci` has `revision`, `pr` (URL or null), UTC `started_at`, `checked_at` (UTC or null),
  `state` (`not_followed`, `pending`, `failed`, `passed`), `final` (boolean) and
  `failures` (current failing runs as `{id, name, link}`). A failure can precede the last result.
  Closing stops follow-up and keeps the last evidence on the done card.
- While enabled, the main tab runs `director-watch ci --root ROOT --data DIR` separately from
  local scans when `scan` returns `ci_due: true`. The private event file's `watch.ci` maps each SHA and optional PR to
  `{next_at, delay}` in Unix seconds and seconds respectively. Reserve one due target under
  lock, share one lookup among matching tickets and release locks before running Git or gh.
  Poll at most every two minutes per target, backing off on errors up to 30 minutes.
  Only read github.com check runs with authenticated gh. A PR must match a GitHub remote
  and still point at this SHA. Without a PR, prefer GitHub origin, otherwise require one
  unambiguous GitHub repository. Empty results stay pending. Stop on all checks final,
  a moved PR head, closure or 24 hours from registration. Respect pauses and parked tickets.
- Recheck settings, target and open state under lock before publishing. Each newly failing
  run queues a private `ci-failed` event with `sha`, `pr`, `name`, `link` and the run ID as
  `instance`. Drop obsolete failures before claiming. The lead receives a fixed hint with
  ticket ID only and reads evidence with `director-ticket show ID`. No external text enters
  terminal input.

### Outside messages

When `scan` returns `a2a_due: true`, the main tab runs `director-watch a2a --root ROOT --data DIR`, apart from local scans and 60 s at most. It calls `director-a2a poll` (see [A2A](#a2a)). For A2A reminders, `scan` uses only `a2a/<key>.wake.json`. A future `a2a_at` (Unix seconds) brings the next scan forward if needed.
`looks["*"]` gives the first end of a [quiet time](#before-the-lead-wakes). `quiet` maps each waiting id to `[date, [connection, read generation], message number]`. The scan releases due reminders locally, even while a service is slow. With `watch` off, nothing is asked. One unread conversation gives one `a2a` event. When more than 64 wait, group them by connection before choosing up to 64 hints. Each then carries the first conversation id and a positive integer `count`. Acknowledgement covers every revision in those groups. More messages of the same connection wait until the lead reads the earlier ones.
User messages take priority. An outside batch can pass `late`, `ready` and `ci-failed`, then the oldest batch goes first. A release does not count as a delivery. An away mandate changes nothing here: an idle lead still wakes and the mandate decides what it may do.
The line is `Director: A-12 waits (outside message, not the user). If it is short, answer it now: director-a2a read A-12. Then go on with your work.` For several, `Director: 3 conversations wait (outside messages, not the user). If any are short, answer them now: director-a2a inbox. Then go on with your work.`

### Discord bots online

When `scan` returns `live_due: true`, the main tab runs `director-watch live --root ROOT --data DIR`, apart from local scans and 30 s at most. It returns `{bots: {id: "running"|"waiting"}, trouble?: [text]}`
(see [the Discord dot](#the-dot-of-a-discord-bot)). `live` writes `a2a/<key>.live.json`: `{version, root, stamps, revision, bots: {id: {mark, again}}, at}`. `scan` reads only this one, compares the stamps of `a2a/<key>.json` and `.env` without opening them,
touches the leases and looks at the locks. It is due when that file is missing, a stamp or a lease changed, `at` has passed (10 minutes), or a process ended and `again` has passed. A project without a connection is never due.

### Follow pull requests, merge requests and issues

When `scan` returns `forge_due: true`, the main tab runs `director-watch forge --root ROOT --data DIR`, apart from local scans. It is due every 120 seconds when `pr_incoming` or `issues_incoming` is
on, or when an open ticket has a `request` or an `issue`. With only `branches` and `merge_requests` on, the look asks who is signed in and nothing else. Without any of them it calls nothing.

- One GraphQL query reads the open requests and issues that are followed, without their texts. When nothing changed it is the only call: 30 an hour for a project. A second one reads the texts of
  what changed (20 in a call). A list of more than 50 is read further only while its page is newer than the last look, 5 pages at most.
- `watch.forge` in the private event file keeps `{next_at, delay, remote, repo, on, items, handled, people, latest, complete, trouble, tool}`: numbers, states, SHAs, addresses, logins and IDs, never a title or a text.
  Reserve the look under the lock and release it before `gh` or `glab` runs. After a failure wait twice as long, up to 30 minutes, and 30 minutes at once after a rate limit. For `missing`, `inactive` (mise) and `signed-out`, 4 minutes at most. `trouble` is
  `missing`, `inactive`, `signed-out`, `rate`, `network`, `none` or `error`, also in `board` as `watch.forge`. For the first three `tool` is `gh` or `glab`, and `scan` returns `forge_trouble: {tool, why}` while a setting needs it: `pr_incoming`, `issues_incoming`,
  `branches` with `merge_requests`, or `pr_follow` with an open ticket that has Director's request. **Settings → Pull requests and issues** shows it in Director's own words, and the bar once. What happened meanwhile is found at the next look.
- Kinds: `request-new`, `request-update`, `request-merged`, `request-closed`, `issue-new`, `issue-update`. Fields: `host`, `number`, `url`, `own`, `ticket` when one is linked, `why` (`checks`, `closed`, `comment`,
  `commits`, `conflict`, `reopened`, `review`, `text`), `count` for the one hint after a box is ticked, `limit` (`person`, `thread`, `rights`). `id` is empty and `instance` is `host:request:12`. The lead receives
  a fixed hint with the numbers only.
- The first count of open issues includes the user's own issues. As with requests, leave out bots and items linked to open tickets.
- While CI is pending or failed for the same SHA, `ci-failed` replaces a checks-only hint for a failure on Director's own PR.
  Passing checks on a draft or a failed rerun after CI passed still wake the lead.
- Bots and Director's own marked words never wake the lead. The user's own comments without the mark do. A mark counts as Director's own only from the signed-in account. A paused ticket and a box turned off drop the hint.
- Somebody without write access wakes the lead five times in 24 hours at most. An account that cannot write in the repository leaves the requests of others alone. Each limit is said once.
- Two projects on one repository: one of them follows the requests of others, noted in `data/director/forge/<sha256 of host/repo>.json`. The other takes over when that box is off or its project was closed for an hour.
- A request of Director that is merged sets its ticket to done. Closed without a merge, the ticket and the branch stay.
- `watch.forge.items` may hold `merge_wait: true` while that head's checks run. A new head, a final result or a closed request ends the wait.

## Status: `director-status` (read by the mod's headers)

The main copy holds status batches, account profiles and the displayed dev in memory per space.
It forgets the displayed dev on detach or pane loss and releases the space's data on close.
Only a numeric redraw revision (`director.rev`) is published for these changes. On startup the mod
clears the old `director.status.*` and `director.shown` records in Herdr's persistent shared store.

Hover over a model to see the session's plan limits. The Dev team filter lists each allowed agent's
account usage except in multi-account mode. The Inspector sums up the highest percentage per agent.
Open that line for the limits by account and **Refresh**. The Dev team filter also offers **Refresh plan usage**
when it shows old limits. Both request `--refresh` on the next poll.

`director-status [<terminal>...] --profiles JSON [--refresh]` reads the requested profiles while Herdr answers about the terminals.
JSON is a list of pairs such as `[["claude","default"],["codex","/work/account"]]`. The result is `{status, profiles}`.
`status` is the usual terminal map, empty without terminals. Each entry of `profiles` is a `--profile` result in request order,
with null fields on failure. The mod includes profiles about every 16 seconds, sooner on account change, limit reset or refresh.
A poll without profiles still returns just the terminal map.

`director-status <terminal>... [--refresh]` prints one JSON object: `{ "<terminal address>": Status, ... }`, never fails
(unknown fields are `null`), and answers in well under a second (it is called every few seconds per tab).
The mod allows 5 s and keeps the last answer when the next one is late. From the third late answer in a row the bar says
that the command is slow, while a command that fails is reported at once.

```json
{
  "engine": "claude",
  "session_id": "…",
  "model": "claude-opus-5-5",
  "model_label": "Opus 5.5",
  "model_default": "Opus 5.5",
  "effort": "high",
  "mode": "yolo",
  "permission_mode": "bypassPermissions",
  "approval": null,
  "sandbox": null,
  "account": { "dir": "/home/me/.claude", "label": "me@example.com", "default": true },
  "context": { "used": 92000, "window": 1000000, "percent": 9.2 },
  "tokens": { "input": 0, "output": 0, "cached": 0, "total": 0 },
  "cost_usd": 1.60,
  "limits": [{ "label": "5h", "percent": 17.0, "resets_at": 1797500000, "measured_at": 1797497025, "show_age": false, "stale": false },
             { "label": "week", "percent": 26.0, "resets_at": 1797900000, "measured_at": 1797497025, "show_age": false, "stale": false }],
  "skill": "director",
  "state": "working",
  "place": { "cwd": "/abs/repo/.director/worktrees/fix", "root": "/abs/repo/.director/worktrees/fix", "repo": "/abs/repo",
             "repo_name": "repo", "branch": "director/fix", "worktree": true },
  "updated_at": 1797497030
}
```

Sources: Claude = the snapshot `director-statusline` writes (`$XDG_CACHE_HOME/director/claude/<terminal>.json`, the
statusline JSON Claude Code pipes to it) + the transcript it points to (context, last Skill used); Codex = the
rollout file of the session (`~/.codex/sessions/**/rollout-*.jsonl`: `turn_context`, `token_count` with
`rate_limits`), matched by account and cwd. A Claude terminal's `limits` are its account's (see "Claude plan
limits" below). Prefer an explicit `codex resume ID` or a terminal session ID
verified against rollout metadata. Otherwise require a single plausible rollout updated since launch
(with 120 seconds of slack). Missing or ambiguous matches leave the session ID and rollout fields unknown.
Status cache and snapshot writes use private, unique files in the destination directory and atomic replacement.
The first snapshot of a terminal deletes the snapshots unwritten for 30 days and temporary files over a day old.
Parallel calls merge their changes to the caches under `status-cache.lock`, and skip saving when it stays busy.
The cache keeps the last 128 transcripts, 128 rollouts and 256 entries of each other kind. A cached transcript or
rollout is read only from where it stopped. A transcript is read 64 MB at a time, one step for each call, so the status of a very long one
that Director sees for the first time follows it for a few calls. Earlier releases can read the file and ignore what they do not know.

- Claude `context.used` comes from the snapshot, else from the transcript: the last answer's prompt, or the size
  recorded by a compaction with no answer since.
- `context.percent` is Claude Code's own `used_percentage` when the snapshot has one, else `used` / `window`.
  Claude Code can measure it against a smaller limit than the window. Optional `context.limit` then gives
  that limit in tokens, estimated from `used` and the rounded percentage. It is absent when the percentage
  matches the window, is below 5, or comes from `used` / `window`. Show it beside the percentage.
- Optional `account.signed_out` is the command that signs in to an account that is signed out (see "Signed out" below).
- Optional `late: true` marks a status whose terminal or process lookup did not answer in time. Its `null`
  fields can be known at the next refresh. Without it they are unknown. Terminals are looked up eight at a time.
  Until then the mod shows the last known value of each such field, for the same engine and session, and a
  restart asks again when the account or session is missing. Without `late`, a missing account only disables resume.
- Optional `dropped_args` names a launcher when a recognizable running engine lacks the argument
  recorded at launch. The check uses the outermost engine CLI in the terminal process tree. A lead
  also needs a live registration for that terminal and launcher. Unreadable or unrecognized processes,
  direct commands and launches without a recorded argument produce no warning. Session model and
  effort changes have no bearing on the check. A wrapper that forwards only some arguments can
  escape detection if it forwards the one checked.
- `model_default` is the default label for the verified engine account, even during a session with a
  different model. It is null for unknown accounts and basic engines. `model_label` uses that label
  until the session or a launch override supplies one. A guess from another session never sets the
  live `model` ID or `session_id`. Missing effort can also fall back to the account default.
- Claude `effort` comes from the statusline snapshot, then the transcript (per-turn effort or a local
  `/effort` or `/model` change), then `--effort`, then the matching `sessions/<pid>.json` file.
  With a known account, fall back to `modelSettings[model].effortLevel` (try the exact ID first, then
  remove a context suffix such as `[1m]`), top-level `effortLevel`, the account fallback, then `default`.
- `mode`: `yolo` (Claude `bypassPermissions`, Codex never-ask + no sandbox), `auto` (Claude `auto`,
  Codex `--approve-for-me` with compatible live policy), or `safe`. Codex on-request with workspace-write
  alone does not establish engine review. Live permissions take precedence over launch flags.
- `permission_mode` (Claude; `null` for Codex or when unknown): the raw Claude Code permission mode, from the
  transcript's last `permission-mode` entry or prompt `permissionMode`, else the launch flags, else the settings'
  `permissions.defaultMode`: `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`, `dontAsk` or any newer
  value.
- `approval` (Codex; `null` for Claude): `turn_context.approval_policy` (`untrusted`, `on-failure`, `on-request`,
  `never`; an object policy gives its key, e.g. `granular`); before the first turn, the launch flags (yolo flag →
  `never`, `--full-auto` → `on-request`, `-a`, `-c approval_policy=…`).
- `sandbox` (Codex; `null` for Claude): `turn_context.sandbox_policy.type` (`read-only`, `workspace-write`,
  `danger-full-access`); before the first turn, the launch flags (yolo flag → `danger-full-access`, `--full-auto`,
  `-s`/`--sandbox`, `-c sandbox_mode=…`).
- `place`: where the session works, from the terminal's cwd (`foreground.cwd`, else `cwd`): `root` = the checkout
  holding it (the folder with `.git`), `repo` / `repo_name` = the repository's main checkout (also for a linked
  worktree), `branch` = the checked-out branch (else the short detached commit), `worktree` = a linked worktree.
  Read from the `.git` files, no git process. Outside a repository only `cwd` is set; `null` when the cwd is unknown.
- `account`: the session's config dir (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` of the engine process, else
  `~/.claude` / `~/.codex`), resolved; `label` = its email (Claude: `oauthAccount.emailAddress` of `.claude.json`;
  Codex: the `email` claim of `auth.json`'s `id_token`, never printed), else the dir name without its dot, else
  `default`. The `default` field indicates `~/.claude` / `~/.codex`. Read the engine process tree, start
  time and environment from Linux `/proc` or the user's own processes via `ps` on macOS. An unset account
  variable in a readable environment uses that process's home. On macOS the status cache keeps the
  config, model and home variables of a process, and nothing else from its environment, until its PID,
  start time or command changes. An unreadable engine environment (Codex makes
  its process non-dumpable) is read from its nearest readable ancestor in the terminal's own tree, through
  wrappers that launch the engine (`mise codex`) only, never a shell. Without verified process information the
  account is `null` and resume is disabled. The status reader's own account never supplies the live identity.
- Antigravity (`agy`; Herdr's `status.app` `antigravity` is read as `agy`): `model` = `--model` of the agy process
  (`model_label` = its label in the `agy models` cache, else the id), `model_default` = the defaults label when no
  `--model`; `effort` = `--effort`, else the reasoning level in the label (`Gemini … (High)` → `high`); `mode` =
  `yolo` with `--dangerously-skip-permissions`, else `safe`; `permission_mode`, `approval`, `sandbox`, `context`,
  `tokens`, `cost_usd`, `session_id` and `skill` stay `null`. `account` = the one account
  (`{"dir": "~/.gemini/antigravity-cli" resolved, "label": <email of the newest applyAuthResult line of
  log/cli-*.log, else "default">, "default": true}`). `limits` as in `--profile agy`.

- An added agent (`acp:<id>`): what `director-acp` wrote in `live/<terminal>.json` for that engine gives `model`,
  `context`, `cost_usd` (US dollars only) and `session_id`. Labels come from the options the agent offered, `mode` and
  `effort` from the launch. `account` and `limits` stay null.

### `director-status defaults --engine claude|codex|agy [--account DIR|default] [--no-identity] [--json]`

Predict the model and effort of a new session without model or effort flags. Prints JSON with or
without `--json`, exits 0 and writes no cache. `account` has the same shape as in Status. Without
`--account`, use `CLAUDE_CONFIG_DIR` or `CODEX_HOME` if set. Pass `--account default` for the
Director default account (`~/.claude` or `~/.codex`), even when the caller uses a different account.
An explicit `--account DIR` with a missing folder also uses this default.
With `--no-identity`, Claude and Codex return only `account.dir` and skip account label lookup.

```json
{
  "engine": "claude",
  "account": {"dir": "/home/me/.claude", "label": "default", "default": true},
  "model": "opus", "model_label": "Opus 5.5", "effort": "high",
  "source": {"model": "settings", "effort": "settings"}
}
```

- Claude uses the account's `settings.json` model, then inherited `ANTHROPIC_MODEL` (both
  `settings`). For a family alias such as `opus`, keep the configured alias in `model`. Use its
  catalog target for the display label and as a second model key for effort.
  Fall back to the latest matching session when no target is known. Model-specific effort precedes top-level `effortLevel`.
- Codex uses `model` and `model_reasoning_effort` in the account's `config.toml` (`config`),
  with overrides from the selected profile.
- Antigravity ignores `--account` (one account). `model_label` = `settings.json`'s `model` (a label) as the CLI
  resolved it (`model alias "<M>" resolved to "<label>"` in its newest logs, when it retired that name), else that
  label; without one, the model the last session selected (`Propagating selected model override … label="…"`,
  `last_session`). `model` = the label's id in the `agy models` cache, else the label. `effort` = the label's
  reasoning level. It adds `"auth"` (Settings words for how the CLI signed in, only for verified methods:
  `consumer` → "Signed in with Google"; else null) and `"auth_method"` (the raw `authMethod` of the newest
  `applyAuthResult` log line, or null).
- Each missing value falls back to the latest usable session by file modification time in that
  account (`last_session`). Claude uses main transcripts and matching statusline snapshots.
  Codex uses rollout turn contexts across date folders. These observations are estimates.
  Unavailable values and labels are null, with source `unknown` for each missing field.

### `director-status --profile <engine> [--account DIR|default] [--refresh]`

What a role would run on before any of its sessions exists (the Devs banner with no dev opened): prints
`{"engine": "codex", "account": {dir, label, default, signed_out?}, "limits": [{label, percent, resets_at, measured_at, show_age, stale}] | null}`, exit 0.
`account` = resolved DIR (omitted, missing or `default` uses `~/.claude` / `~/.codex`), labelled as in Status. `limits` = the account's last known usage:
Codex uses the limits received last (the time of their `token_count` event, else of the file) in the rollouts of all date
folders in `<home>/sessions`. It keeps them with their file, and reads again only the files written since. Claude's are DIR's plan limits (below). A window
whose `resets_at` has passed reads 0 % with `resets_at` null. Unknown engine: every field null.

In both a profile and a terminal, `measured_at` is the time of the report in epoch seconds, or null when unknown.
`director-status` sets both flags for all providers. `show_age` is true from five minutes on (`USAGE_REFRESH_S`)
or when undated. `stale` is true from six hours on (`USAGE_STALE_S`) or when undated. A passed reset always gives
0 % with `stale: false`. Stale figures give no warning, pace or verdict and cannot mark a session out of quota.
A session can still report that it is out of quota directly.
A trailing `--refresh` asks for a new check even within five minutes (at least 30 seconds between attempts).
Claude Code rereads its local reports. For Antigravity and Codex the check runs in the background. A failure keeps
the previous reading and its original time. No check starts a model turn.

When usage is at least five minutes old or missing, a detached `director-status _codex-usage DIR` asks `codex app-server` for
`account/rateLimits/read` over standard input and output, with `CODEX_HOME` set to DIR and an 8 second timeout.
It saves only the usage windows and times in `$XDG_CACHE_HOME/director/codex-usage-<hash of DIR>.json`.
Automatic attempts are at least five minutes apart. A newer answer takes precedence over the rollout, even when
the percent falls before the reset. A change to the write time of `auth.json` invalidates that answer.

A usage reading saved or received in the future is unknown. A reset time can still be in the future.
For Codex, the `limits:` cache entry keeps a hash of the email and account ID when known. A change clears the entry's readings.
Only sessions started since the new sign-in (the write time of `auth.json`) count, in both profiles and terminals. This excludes late replies from older sessions.

### Signed out

`account.signed_out`, in a Status and in a profile, is there only when the account is surely signed out. Its value is the command
that signs in again, for this account: `codex login`, or `CODEX_HOME=~/.codex-work codex login`. `limits` is then null. Each account has its
own state, read again at each call, so it goes away after a sign-in. No call starts a turn, and no token is kept or printed.

| Agent | Sure signs |
|---|---|
| Codex | `auth.json` is gone while Codex keeps its sign-in in that file. With the keyring, or a folder that does not exist: `codex login status` says "Not logged in". Or the last turn of the account's rollouts ended with the error `unauthorized`, after `auth.json` was written and with no answer since |
| Claude Code | `.credentials.json` has no sign-in, or one past its end that cannot be renewed, or a session answered "Please run /login" after the file was written and got no answer since. `claude auth status` must agree: a keychain, a key or a cloud provider may do instead |
| Antigravity | the last `agy usage` failed with "Please sign in". It is asked again after 30 seconds, not 5 minutes |

Everything else is unknown, and unknown is not signed out: no network, an agent that cannot be asked within 2 seconds, another error.
Nothing is said either when a command in `config.json` or the session itself brings its own key, provider or profile, or when Codex's
`model_provider` is not `openai`. An answer "signed in" of `claude auth status` without a file is kept for 60 seconds. On a Mac, where the sign-in
is in the keychain, a refusal in a session shows only once Claude Code itself says that it is signed out. Added agents (`acp:`) have their own state.

### Claude plan limits

Limits are facts of an account (its config folder), not of a session: the profile and every Claude terminal whose
account is known report the same ones, `5h` first, then `week`, then the others. Claude Code leaves windows out of
some sessions' statusline (an idle one whose 5h window expired) and each rewrite replaces the terminal's snapshot,
so per window the value with the latest `resets_at`, then the one received last, is taken among:

- the snapshots written in the last 8 days whose `transcript_path` is in that folder (what precedes `projects/`,
  so accounts sharing a symlinked `projects` stay apart);
- what earlier calls saw, kept per folder in `$XDG_CACHE_HOME/director/claude-limits.json`
  (`{"<folder>": {id, since, stale, windows: {"<label>": {percent, resets_at, seen, at}}}}`) and forgotten 8 days
  after it was last seen. A call does not save over what another one saved since it read the file.

A value is received with the session's last API response, not when the snapshot is written: an idle session rewrites
old values. That time (`at`, epoch seconds) is the later of:

- the main conversation's last response: the snapshot's `prompt_cache.expires_at` minus its `ttl`, else the last
  assistant entry of the transcript;
- the last response in the session's subagent transcripts, which the prompt cache does not count.

It is never later than the snapshot: a response written after it brought other limits, and does not count. A percent only grows inside a window, so a value received later but lower by 5
points or less (rounding, a late session) does not count. Lower by more, the provider reset the window early: the new
value shows at once and older ones never bring the previous percent back. When no time is known (`at` 0), the value
counts as the oldest, and the highest of those is taken. A remembered window without `at` (an earlier release) uses
`seen`.

A passed reset reads 0 %; the window does not disappear before those 8 days.

`id` is a hash of the folder's signed-in account and organization (`oauthAccount` of the `.claude.json` the account
label comes from), never the email. When it changes, the remembered windows are dropped and readings written before
`since`, the time the change was noticed, are ignored, a terminal's own snapshot included. A session re-emits the
previous account's values until its next response, so for 8 days exact repeats (label, `resets_at`, percent) of its
windows are ignored too (`stale`). An identity that cannot be read changes nothing; the first one is just recorded.

A terminal whose account is unknown shows only its own snapshot. Limitations: a percent that drops by 5
points or less inside one window keeps the higher value until usage passes it or the window resets. After a switch the new account shows
nothing until one of its sessions reports, and a reading of it written before the change was noticed is not used.

`--profile agy` (`--account` ignored): its one account and the limits of `agy usage --json`: each
`command.data.groups[].buckets[]` gives `{label: window (weekly → "week", daily → "day", hourly → "1h"),
percent: 100 × (1 − remaining_fraction), resets_at: reset_time, group: the group's name}`, most used first (the text
form "<group>\t<limit>\t<N>% remaining\t<reset>" is the fallback). They come from
`$XDG_CACHE_HOME/director/agy-usage.json`; when it is older than 5 minutes, one detached
`director-status _agy-usage` refreshes it (a pending attempt holds its place for 2 minutes). The call
never waits for agy. The agy executable is `$DIRECTOR_AGY`, else config.json's top-level `"agy"` command cut after
its `agy`/`antigravity` word (a launcher such as `mise x -- agy` stays), else `agy` on PATH; none → limits null.

### `director-status models --engine claude|codex|agy [--account DIR|default] [--refresh] [--details] [--json]`

Prints `[{"id": "…", "label": "…"}]`. With `--details`, prints an object with `models`, engine-wide
`efforts`, `effort_fallback` and `source`. A model can supply its own `efforts` (empty means Default only),
`default_effort`, `window` in tokens, `auto_unavailable` and alias `target`. This lookup needs no credentials.
Account selection follows
`defaults`, except a missing explicit folder yields fallback choices only. Settings rereads lists
asynchronously on open and on engine or effective account changes.

- Codex uses entries with visibility `list` in the account's `models_cache.json`, including
  `supported_reasoning_levels`, display names and context windows.
- Claude uses the newest usable `cache/model-catalog/*.json` under that account, including
  `catalog.config.models`, alias targets, runtime metadata and the effort vocabulary. A companion
  with the same fetch timestamp can supply missing details. Extra options come from
  `additionalModelOptionsCache` in the account's `.claude.json` (also `~/.claude.json` for the default).
  Settings hides a full ID targeted by an alias in the same list unless the role has that ID saved
  or selected, or `config.json` pins it. In those cases the label includes `(fixed version)`.
  The command still returns both rows. **Default** uses the exact ID's capabilities even when hidden.
  Without a catalog, Settings offers family aliases. Session labels and window sizes take precedence
  over catalog metadata for both engines.
- Antigravity uses the rows of `agy models` ("id<TAB>label"), cached a day in
  `$XDG_CACHE_HOME/director/agy-models.json`. Settings passes `--refresh` to ask again and reads
  effort choices from `agy --help`. A failed refresh keeps the last list and identifies it as cached.
  Engines without known aliases still offer Default and configured or saved IDs.

## `director-open [--menu] [--home DIR]`

Open or show the Director tab. `--home DIR` sets `HERDR_APP_HOME` for every `herdr-app` call, including
launcher checks and closure. Without it, inherit the environment.
Only the New tab launcher should pass `--menu`. Close its disposable tab
only after successful opening and only if the same tab contains just `$HC_TERMINAL_ID` before and after.
Without this flag leave the calling tab open. An unreachable Herdr returns 1.

## `director-restart-lead [TERMINAL]`

Asks the Director mod to restart a lead on its session with the saved settings, like Settings > Tech lead >
"Restart lead". TERMINAL defaults to [the lead that runs the command](#the-terminal-of-the-lead), so a lead can restart itself. Writes
`$HERDR_APP_HOME/data/director/restart-<terminal>.json` `{"terminal", "at"}` (epoch ms) via atomic replacement
of a unique, private JSON file. Each terminal has its own file, so the requests of two leads never replace each
other. TERMINAL must be a local address (1–64 letters, digits, `_` or `-`), otherwise nothing is written and the
command exits 2. Older versions wrote one shared `restart.json`, which the mod still accepts and the command never touches.
The request waits through long turns and hidden tabs. The mod adds `"done"` when it accepts the request or
`leads.json` shows a newer launch on that terminal. A request from before the terminal was created is ignored.
It prints one line. For a lead whose row in `lead/engines.json` has `resume: false`, the line says that the restart begins a new
conversation and asks the lead to write the handoff before it ends its turn. For any other lead, it says that the lead restarts on its session.
While a restart runs, the newest further request remains queued for the same terminal. Requests never
transfer to a replacement terminal.

A request at an owned shell starts the lead with the saved settings and no interrupt, subject to
the same **Start anyway** check outside Git. Returning to
the shell while waiting cancels the request. Start lead supersedes any queued request.
For a running lead, CLI and Settings restarts require 1.5 seconds of observed `idle` or `done`
on the same live lead. A Settings request times out after 30 minutes with a notice.
**Cancel** on **Restart queued** withdraws the request until the interrupt is sent.
The lead is watched only while its tab is on screen. If the tab was hidden, the notice says so and does not say that the lead was busy.
Once the interrupt is sent, the restart goes on whatever tab is on screen.
A new turn, `working`, `blocked`, missing or unknown status resets the wait. An added agent in `error` or waiting for a sign-in
(`blocked:kind=auth`) can restart too: it has no turn to lose. If it is still waiting for that sign-in one second after the interrupt, the mod sends
one more, because the first only brings its question back. **Exit Director** does the same. The mod reloads saved
settings and checks readiness again after session lookup before sending the interrupt. After one
interrupt it polls every 75 ms for up to ten seconds for two consecutive observations of the
terminal's interactive shell, then checks again just before sending. If verification fails it shows
a notice and sends no launch command.

## `director-statusline`

Claude Code's `statusLine` command for sessions Director starts (passed with `--settings`): reads the statusline
JSON on stdin, saves it as the snapshot above (key = `$HC_TERMINAL_ID`, atomic write), then runs the user's own
statusline command with the same stdin and prints its output. Use `DIRECTOR_USER_STATUSLINE` when present
(empty disables delegation), otherwise `statusLine.command` in the account's absolute
`$CLAUDE_CONFIG_DIR/settings.json` (default `~/.claude/settings.json`). Ignore project and project-local
settings, relative config directories and self-references. With no delegated output, print a compact line.
At 10 seconds Director ends the whole process group if the command is still running. If the command finishes in time, anything it left in the background keeps running.
