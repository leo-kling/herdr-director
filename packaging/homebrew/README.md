# Homebrew tap for Director

[Director](https://github.com/leo-kling/herdr-director) adds a team of coding agents to [Herdr](https://herdr.dev), an app where they run.

## Install

```bash
brew install leo-kling/tap/herdr-director && herdr-director setup
```

`herdr-director setup` installs Herdr if you do not have it, with Herdr's own installer, then adds Director to it. It asks before it changes anything.
If you have Herdr from Homebrew, you keep it.

> [!IMPORTANT]
> **By default, the agents that Director starts run commands without asking and without a sandbox.**
> [To be asked first](https://leok.dev/director/docs/getting-started/#to-be-asked-first) says how to change it.

## Update

```bash
brew update && brew upgrade leo-kling/tap/herdr-director && herdr-director setup
```

A new version is here about a day after its release at most. Until then, `brew` says that nothing is newer.

## Uninstall

First, [stop your agents and remove your workflows and connections](https://leok.dev/director/docs/updating/#uninstall). Then, in this order:

```bash
herdr-director uninstall
brew uninstall herdr-director
brew untap leo-kling/tap
```

## How it is updated

Each day, [a workflow](.github/workflows/update.yml) looks for a new release of Director. It compares the archive with the checksum of the release, writes the formula,
installs it, tests it, then pushes it. It can also be started by hand.

The files of this repository come from [packaging/homebrew](https://github.com/leo-kling/herdr-director/tree/main/packaging/homebrew). Report a problem
[in Director's repository](https://github.com/leo-kling/herdr-director/issues/new).

Director is free, under the MIT license.
