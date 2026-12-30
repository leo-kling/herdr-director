---
name: change-director
description: Use when changing Director's own code, screens, commands, hooks or guides in this repository. Says what to read first, what must change together and what to run before you say it is done.
---

# Change Director

1. Read [CONTRIBUTING.md](../../../CONTRIBUTING.md) and the part of [CONTRACT.md](../../../CONTRACT.md) about what you change. For a screen, read
   [docs/DESIGN.md](../../../docs/DESIGN.md) too.
2. Find the guides: `docs/docs.json` says which page describes which file (`covers`) and which picture shows it (`pictures`).
3. Change these in the same commit:

   | You change | Also change |
   | --- | --- |
   | A section of Settings, a shortcut | `docs/settings.md` |
   | A page of the bar | `docs/overview.md`, and the shortcuts in `docs/settings.md` |
   | A `director-*` command or subcommand | `CONTRACT.md` and its guide. A new command: also the list in `scripts/check-release` |
   | A ready-made workflow | The table in `docs/workflows.md` |
   | A new file | `covers` of a page in `docs/docs.json`, or `code_without_a_page` with the reason |
   | What a picture shows | The picture: see the `retake-pictures` skill |
   | What the lead must do | `mods/director/lead/LEAD.md` or the chapter beside it, and `SHORT.md` if a lead on the short playbook must do it too |
   | The brief of a dev | Part 4 of `LEAD.md` and `brief_text` in `director-dev`: the same sentences in both |

4. For a typo, follow [the short path](../../../CONTRIBUTING.md#a-typo-or-one-wrong-word) and stop here. Otherwise, add a test that fails without your change. Run the files you touched first, then everything with `mise run ready`.
5. Look at a screen in `scripts/ui-sandbox`, never in the user's own Herdr window. `mise run link` changes that window: run it only if the user asks.

`scripts/check-docs` tells you what is missing. Write `Docs: <reason>` in the message only when nothing changes for the people who read the guides.
A reason such as "internal" on a change they can see is a fault.
