# Deliver with branches (`+branches`)

The user's base branch changes only through branches and pull or merge requests. This replaces every merge into `<base>` in
`LEAD.md` §8. Review, checks, sensitive actions and the other guards there still apply.

- **Never commit to, merge into or push `<base>`.** Your own edits, however small, go on a feature branch too.
- `<base>` is where the PR/MR goes. Before you make a dev's worktree, run `git fetch`. If the local base is only behind its remote,
  start from there: `director-dev worktree add <slug> --base <remote>/<base>`.

## Build the feature branch

One branch per ticket, from `<base>`. Closely tied tickets may share one. Follow the repository's own naming, else
`feat/<ticket-id>-<short-slug>`. Never deliver a `director/` branch, and never switch the branch of the main checkout.

```bash
director-dev worktree add t-12-branch --branch <branch> --base <base>
git -C .director/worktrees/t-12-branch cherry-pick <base>..director/<slug>
```

Run the full checks there. For more work on the same branch, `cherry-pick` only the new commits.

## Push it

The level decides. Push that branch only, by name: `git push -u <remote> <branch>`.

- `merge`: the branch stays local. Never ask. Push only if the user asks.
- `ask`: ask first (`--category integration --integration push`). With `+pr`, say in the question that you also open the PR/MR. **One yes
  covers the first push, the opening and the later pushes to that same branch.** Nothing else: no other branch, no merge, no force push.
- `push`: push once the checks pass.

**With `+pr`**, read `REQUESTS.md`: it opens the PR/MR and follows it until the merge. With `+draft`, push each reviewed part, even before
the full checks pass. Without `+pr`, name the pushed branch and stop there.

## Until it is merged

- **The ticket stays in `review`** until the branch is in `<base>` on the remote, by its PR/MR or by the user. Then set `done`. Put the
  branch and the link in a ticket comment.
- Without a PR/MR, `git fetch` tells you, when you are woken or asked. Ask if you cannot tell.
- Tickets that depend on it keep waiting. Do not stack branches.
- A force push still needs `git_history`.

## Clean up

Stop the dev, then remove its copy and the feature branch's. With `+pr`, keep the feature branch's copy until the merge: corrections go
there. Keep the feature branch itself until it is merged.

```bash
director-dev worktree remove <slug> --into <branch>        # refuses while a commit is not on the feature branch
director-dev worktree remove t-12-branch --into <branch>   # after the push, or the merge. Keeps the branch
```

If the first one refuses because you changed a commit on the way, compare the diffs. Use `--force` only when nothing is lost.
