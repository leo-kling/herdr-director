---
name: publish-version
description: Use when the user asks to publish, release or push a version of Director to main. Covers the changelog and what to check afterwards.
---

# Publish a version

Only when the user asked for it: a push to `main` is a release that people install. [Versioning in CONTRIBUTING.md](../../../CONTRIBUTING.md#versioning) has the rules.

1. Run `mise run ready` and read `git log origin/main..HEAD`. Each subject becomes a line of the changelog: it must make sense to a user.
   Run `scripts/pinned` too: if something is old, tell the user, and `scripts/pinned update NAME` takes the new version once they agree.
2. **Many commits?** Write the section yourself instead of one line for each. Put the new number in `VERSION`, and in `CHANGELOG.md`, under the introduction,
   add `## [X.Y.Z] - YYYY-MM-DD` with bullets grouped by what the user gets. The workflow keeps a section that is already there.
3. Push. The hook runs the last checks. Never use `--no-verify`.
4. Follow the run: `gh run watch "$(gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId')" --exit-status`.
5. Then check, in this order:
   - `git pull --ff-only` brings the commit `release: vX.Y.Z`, and `git describe --tags` prints that version.
   - `CHANGELOG.md` has one section for it, once.
   - `scripts/check-docs --site` says that the site has the guides of this version. A release is not finished before that. The site copies them by itself every
     six hours, and the maintainer's push hook starts it at once. If it is still older, start its workflow, or tell the user why you cannot.
6. If the run failed, look at which job. Before or in `release`: nothing was published. Read its log, correct it on `main` with a new commit and push again. After it, the version is out,
   and only its files or its message on Discord are missing: [Versioning](../../../CONTRIBUTING.md#versioning) says how to run that part again. Never move a tag.
