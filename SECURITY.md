# Security

## Report a problem

**Write in private:** [Report a vulnerability](https://github.com/leo-kling/herdr-director/security/advisories/new). You need a GitHub account.
Do not open an issue, and do not write about it on Discord before it is corrected.

Say what somebody could do with it, how to see it, and your version of Director: it is in the project menu. Leave out real passwords and keys.

## What happens next

One person maintains Director, in their free time, so an answer can take a few days. It goes in the same private page:

1. You are told if it counts, and why if it does not.
2. The correction goes out as a normal version. You are asked to try it if you want.
3. The advisory is then published, with your name if you wish. There is no reward in money.

## Versions

Only [the last version](https://github.com/leo-kling/herdr-director/releases/latest) gets corrections. [How to update](docs/updating.md).

## What counts

By default, **the agents that Director starts run commands without asking and without a sandbox**. This is how it works, not a fault.
[Safety](docs/safety.md) says what it means, and [To be asked first](docs/getting-started.md#to-be-asked-first) how to change it.

| Report it | It is known |
| --- | --- |
| Director does something that you did not allow in its settings, such as a push or a message sent | An agent does not follow its instructions, and Director had no part in it |
| Somebody you did not list on the **A2A** page can wake your lead or give it work | An agent reads a file that you can read, such as `.env` |
| A password or a token shows in a ticket, a log, an error or a message | A fault of Herdr, Claude Code, Codex or another program: write to its publisher |
| `get.sh`, `install.sh`, an update or a file of a release can be made to install something else | |
| Opening a project is enough to run a command that it holds, before you start anything | |

You are not sure? Report it in private.

## Check a file you downloaded

The archive, the .deb and the rpm of a release are made by [a workflow of this repository](.github/workflows/release.yml), which signs that it made them.
With the [GitHub CLI](https://cli.github.com):

```bash
gh attestation verify herdr-director.deb --repo leo-kling/herdr-director
```

It fails if the file was changed, or if another repository made it. Versions up to 0.1.92 are not signed. The .deb and the rpm have no signature of their own,
so apt and dnf do not check this for you. `get.sh` takes Director with Git, not from these files.
