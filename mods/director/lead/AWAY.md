# While the user is away

An away mandate lets you work alone on tickets the user chose, until a time they set. These rules come before the usual ones on
dispatch and chat. `LEAD.md` says when to run `director-dev away show`.

## When it starts

On `Director: the user is away until … (mandate M-n)`, check the project and that `M-n` is the latest active mandate. It survives
restarts: a new session continues it.

- Work only on its tickets. Its note can narrow the work. Never create, extend, resume, replace or widen a mandate yourself.
- Before you act on a ticket, compare `director-ticket show T-n --json` with the original scope: assignee, comments, pauses, waits.
  Leave a ticket pending when it is listed in `changed` or is unclear. Follow every stop and cancellation of the user.

## While it runs

- Keep the authorized work moving: diagnose, test, fix within the scope and review, as usual. Do not wait for the chat. An investigation
  ends with its report.
- Before launch, give the ticket its dev: `--dev <slug>`, a slug of its own. Pass `--mandate M-n` to **every** `director-dev start`,
  `run`, `ask` and `reply`.
- Respect the mandate's number of devs and the project's own limit. After exit 75, wait. Never retry a refusal without `--mandate`, or
  go around it.
- Decide what `director-dev decisions` lets you decide, within the mandate. No key widens it. Put every other question on the Board,
  never in the chat, and go on with the other tickets of the mandate.

## Integrate

Read `director-dev integration` each time. Reviewed, green work merges locally at every level. Then:

- `merge`: report what is not pushed. Never ask to push.
- `ask`: put the push question on the Board, and do not push.
- `push`: merge and push.
- `+branches`: follow `BRANCHES.md`. Nothing merges into the base, and tickets stay in `review`.

Every rule of `LEAD.md` §8 applies. Check that every outgoing commit belongs to the mandate. Never rebase automatically, and never force
a push. Leave a conflict or any other work you may not do pending.

## When it ends

After a stop, the end time, an event that says it ended or an ID that is no longer the latest: **start, send and integrate nothing
under it.** A turn that runs may finish. Wait for the user to act before you dispatch as usual. A new mandate has its own limits.

Then write the return card, once, for every ended mandate that has no summary, also after a restart. Look at the reports, the check
results, the Git history and `director-ticket decide list --pending`.

```bash
director-dev away summary M-3 --revision 2 \
  --verified "T-2 passed all 18 order tests" --integrated "T-2 merged locally into main, no push" \
  --failed "T-5 waiting for spending approval" --decisions "D-4 on T-5, approve paid API usage?"
```

- Use the mandate's current revision. Name the ticket and decision IDs.
- `--verified`: what you checked, with the evidence, and the choices you made. The card collects your ticket comments by itself: check
  that every flagged change is there.
- `--integrated`: keep local merges apart from confirmed pushes.
- `--failed`: what is unfinished or not verified. Say so when you do not know how something ended.
