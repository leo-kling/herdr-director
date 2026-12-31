# One toolbox per project

Many computers have one Node.js or one Python for everything. When two projects need different versions, one of them breaks, and an agent that
installs another version to fix its own project changes it for all the others.

[mise](https://mise.jdx.dev) is a separate tool that avoids this. Each project says in a file which versions it needs and which commands it has. Director
works well with it, and works without it too.

## What mise does

- **Versions.** A file named `mise.toml`, at the root of the project, lists its tools: Node.js 24 here, Node.js 20 in another project. mise installs
  each version in its own folder and uses the one the project asks for.
- **Tasks.** The same file gives names to the project's commands. `mise run test` runs the tests, whatever is behind that name. It uses the project's
  versions, and first installs those that are missing.

To install mise, follow [its own guide](https://mise.jdx.dev/getting-started.html). Director never installs it for you.

## An example

This is the `mise.toml` of `acme-shop`:

```toml
[tools]
node = "24"
python = "3.13"

[tasks.test]
description = "Run the tests"
run = "npm test"

[tasks.check]
description = "Look for mistakes in the code"
run = "npm run lint"

[tasks.dev]
description = "Start the shop on this computer"
run = "npm run dev"
```

Commit this file. Type `mise tasks` to see the list, and `mise run test` to run one.

What is only for you, such as a setting of your computer, goes in `mise.local.toml`. Add that name to `.gitignore`.

## What changes with Director

- **Same versions for every dev.** Each dev works in its own copy of the project. The copy has the same `mise.toml`, so `mise run` uses the same versions
  there.
- **The lead knows your commands.** It gets the names and descriptions of your tasks with `director-dev context`, which it runs when it starts. It can then put them in a
  dev's brief, and run them again when it reviews the work.
- **A workflow can use them.** In the step that runs a command, write `mise run test`. See [Workflows](workflows.md). If the
  step answers `mise: No such file or directory`, write the full path of mise instead. `command -v mise` shows it.

A command typed without mise, such as `npm test`, can still use the computer's own version. Prefer tasks. You can also
[activate mise in your terminal](https://mise.jdx.dev/getting-started.html#activate-mise).

Director's own commands use the `python3` of the folder they run in, and need Python 3.9 or later. A project that pins an older version stops them. If
the pinned version is not installed yet, mise's settings decide: it installs that version first, or the computer's own Python is used.

## Ask the lead to set it up

Install mise, then write to the lead:

> Set up mise for this project. Find the versions we use today and put them in mise.toml, with tasks for test, check and dev. Run each task before you
> show me the file.

Read the file before you accept it: its tasks are commands that run on your computer.

## Files that Git does not hold

A new copy of the project has only what Git holds. So when Director prepares one with `director-dev worktree add`, it also copies the `.env`, `.env.*` and `mise.local.toml` files
found at the root, if Git ignores them. The lines that hold the token of an [A2A](a2a.md#where-the-token-is) bot are left out.

To choose other files, add a file named `.worktreeinclude` at the root of the project. Claude Code reads the same file. It is written like a `.gitignore`:

```text
.env
config/secrets.json
```

Only files that Git ignores are copied. Director shows their names, never what is in them. It does not follow a link that leads out of the project.

> [!NOTE]
> Every dev can read the files in its copy. Keep production passwords out of them.

## When mise asks for trust

A `mise.toml` can do more than list versions and tasks: it can also set variables or run code when it is loaded. mise does not load such a file until it is trusted. `mise run` trusts
the file of the project it runs in, without asking. When the file of your main folder is trusted, the devs' copies are trusted too, even if a dev changes the file in its copy.

Director never runs `mise trust`. If the file is not trusted yet, the lead sees a line that says so instead of the tasks.

## What mise does not do

- **It is not a wall around agents.** With mise or not, an agent can touch the same files and run the same commands. See [Safety](safety.md).
  mise has [an optional sandbox](https://mise.jdx.dev/sandboxing.html) for the commands it starts. It is off by default, and Director does not turn it on.
- **It does not check a task.** `mise run` runs what the file says.

## Without mise

Nothing is missing in Director. The lead then reads the commands in your `package.json`, `Makefile` or `justfile`.

Next: [Settings](settings.md), for everything else you can change.
