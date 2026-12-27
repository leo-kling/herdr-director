---
name: retake-pictures
description: Use when scripts/check-docs says "Look again", or when a change alters what a picture of docs/screenshots or preview.png shows.
---

# Take the pictures again

Follow [Pictures in CONTRIBUTING.md](../../../CONTRIBUTING.md#pictures). What goes wrong most often:

- **Take only what changed.** `scripts/check-docs` lists the pictures older than their code. Open each one beside the screen: many are still right.
- **One sandbox at a time.** If `/tmp/acme` or `/tmp/director-ui-sandbox` exists, someone is using it. Wait, or ask.
- **The window can stay behind the others:** `scripts/ui-sandbox` sets Director up there too. Open each picture: if it shows the screen before, take it again.
- **Overview comes first,** before the lead's terminal fills up.
- **`preview.png` is not a screenshot.** `scripts/cover` makes it from pieces of `overview.png` and `list.png`. Run it after you take one of them again,
  and check that each piece is still cut in the right place.
- **Never the user's own window.** Their projects, accounts and paths must not appear in a public repository.
- **Open every file with Read before you commit it,** and look for a real name, an account, a path or a cut text.
- **Stop the sandbox** when you finish: `scripts/ui-sandbox stop`, with the same `DIRECTOR_UI_SANDBOX`.
