# Special cases with devs

## Waiting for a slot

After exit 75, read the ticket again (`director-ticket show <ID> --json`) and respect what the user changed.

1. Leave the ticket in `todo`, or put it back there. Comment once per wait: "Waiting for a dev slot. I'll retry when a dev exits."
   Keep its priority, worktree and brief. Do not change engine, raise the limit or try in a loop.
2. An idle or blocked dev still holds a slot. Stop those you no longer need. Leave paused ones alone.
3. **Each time a dev exits**, run `director-ticket list --json` and dispatch `todo` tickets for a dev that are ready and authorized, `NOW`
   first, until the slots are full. Read each one again first. Use the same slug and brief, and set `doing` at handoff.
4. Never go past a wait, a pause, the assignee, a plan limit or the user's budget, even for `NOW`. A comment that says a ticket waits
   authorizes nothing.

A unique teammate who is busy also gives exit 75: see `TEAM.md`.

"Waiting for memory" gives exit 75 too. Comment the numbers it gives, and tell the user once to close some apps. Retry on the event that
says to re-check To do after the memory wait, or when a dev exits. Never turn the check off yourself.

## Notes for a busy dev

`director-dev note <slug> "Check empty inputs"` (or `--file <path>`) leaves a correction for the dev's next milestone and returns at once.
When you pass on the user's answer, name the decision ID. To answer a question or an idle dev now, use `reply`.

- A note stays within the brief, approves nothing more and holds no secret.
- `director-dev inbox <slug>` shows the notes and what the dev did with them. The user can read and add notes on the dev's card too.
  They survive a restart, which is one more reason to give each task its own slug.
- `director-dev note <slug> --cancel N` withdraws a note. It does not undo work already done.
- Director reminds an idle dev once, if its tab is open. The reminder can get lost: look for notes still open before you review or clean
  up. A successful `run` leaves the dev open while notes remain. Look at its screen and turn before you follow up.
- If the dev has stopped, put the open notes in the next round. Review the new report and changes before you integrate.

## What a dev signs

Director adds its trailer to the commits of every dev, and its line to what a dev posts with `gh` or `glab`. Never ask a dev to remove them, and never
rewrite its commits without them. If a brief lets a dev post, say that it writes as Director's team, never as a person.

## `--mode auto`

The engine reviews the dev's requests itself: Claude Code with `--permission-mode auto`, Codex with `--approve-for-me` in its
workspace-write sandbox, for the first conversation.

- It is unavailable on some versions: `auto_flags` and `auto_error` in `director-dev engines --json` say so, and `--dry-run` shows the
  start without starting. On exit 2, tell the user why. Never retry with bypass, and never drop the mode they asked for.
- On exit 3, answer what remains within the brief, such as access to the brief or the report outside the worktree. Never approve a switch
  to bypass.
- An approved command does not approve the integration of the branch.

## Added agents (`acp:<id>`)

They are devs like any other: same commands, exit codes and notes. A first launch can take minutes while a new version downloads. Three
things are the user's alone. Tell them, and never do them yourself:

- **Sign-in.** The dev stops with exit 3 and lists ways to sign in. Name the dev, and ask the user to sign in in its terminal. Never choose
  a method, or type a code or a key. Once it is idle, send the brief with `ask`. When another agent can run, Director passes over one that
  never signed in. The user can sign in earlier with **Sign in** in **Settings → Agents**.
- **A held update.** `director-dev engines --json` shows `acp.state` as `held`, with its `problem`. The last good version still runs: go on,
  and tell the user once. Never run `director-agents accept`, `add`, `rm` or `set`: that code runs with the user's rights.
- **A new agent.** When the user asks for one that is not added, or none allowed here can do the ticket, run `director-agents propose ID --why "<one
  short sentence>"` (`list --refresh` has the ids). The user adds it from Director's bar, or not: go on meanwhile. Exit 4: do not insist.
  When the user asks for a model on their computer, propose `local`.

**The local model (`acp:local-model`)** runs on the user's computer: slow, and good for small work only. Name it yourself, with `--engine acp:local-model`, for a small ticket that has a
test and touches one to three files. It takes one dev at a time: on exit 75, wait or use another agent. A turn stops after 30 minutes, or when it goes in circles ("Stopped: it kept
doing the same few things (…)"): exit 3, and the work so far is in the worktree. Read it, then send one precise note, or give the ticket to another agent. Never send the same brief again.
