# Parallel Work: Several Agents / Sessions Changing the Same Repo

> Why: two sessions each bumped the version on their feature branch (version file, top of the CHANGELOG), so a conflict was unavoidable; both then waited for the other to merge first and got stuck, until the user noticed.
> Principle: **start without waiting; only merges queue up**. Shared files that would conflict are settled at merge / release time. Every wait has a time limit and is reported to the user.

## 1. One branch and worktree per job

- One branch per job, from the latest `origin/main`; jobs running at the same time each get a worktree (Claude Code: `claude --worktree <name>`; or `git worktree add ../<project>-wt/<name> -b <branch> origin/main`). Remove it when done (on Windows, for a worktree with dependencies installed, first read "Removing a worktree with dependencies installed" in [windows.md](../gotchas/windows.md))
- A new worktree has no `.env` (it is not in version control): ❌ the AI does not copy `.env` (it holds secrets); as the first step ask the user to provide it, or start with the work that doesn't need it
- Before committing, run `git branch --show-current` to confirm you are on your own branch (field report: a feature commit landed on someone else's docs branch and was reverted afterwards)
- In a shared temp folder (e.g. Claude Code's scratchpad), put the job name in temp file names (e.g. `pr-body-timer.md`), not a generic name like `pr-body.md` (field report: a PR body was overwritten by another agent's file of the same name, and the PR went out with someone else's text)
- Each worktree's dev server uses a different port (see "Launch" in [verify-app](../../skills/verify-app/SKILL.md))
- Before starting, check who else is working: `git worktree list`, unmerged remote branches and PRs; if your tool can list other sessions (e.g. Claude Code's `ListAgents`), check those too

## 2. What can run in parallel

| Fits | Doesn't fit (do in order) |
|---|---|
| Features in different modules, changing different files | Changes to the same file or the same shared component's API |
| Several mockups of the same screen | Frontend work that needs an API the backend hasn't settled (wait for the generated types) |
| Adding tests, adding docs | Migrations: only one branch adds migrations at a time |

If the split isn't clear → do them in order; don't force parallel work.

## 3. Shared files are settled at merge / release time

| File | On a feature branch | At merge / release |
|---|---|---|
| Version number (`package.json` version, version file) | Don't change | Changed once, in the release commit / PR |
| CHANGELOG | Only add entries under `## [Unreleased]` at the top | At release, turn `[Unreleased]` into the version number |
| Lockfile | Don't touch unless needed; installing a package needs approval first (FORBIDDEN #5) | Whoever merges later regenerates it; don't merge lockfiles by hand |
| Migrations | Use a real timestamp as in [migration.md](../backend/migration.md); don't grab the next sequence number | After syncing with the latest main, check there are no duplicates and the run order is right |

## 4. Coordinate directly; don't wait passively

- You notice someone changing the same files, or you need them to merge first → **tell them directly**: which files you'll change, the merge order you propose, what you need from them
  - If you can message each other (e.g. Claude Code sessions on the same computer via `SendMessage`), send it directly, and work on what doesn't depend on them until they reply
  - If you can't (Claude Code and Cursor, different computers) → report to the user, who relays it or decides the order
- Every wait has a time limit (e.g. 30 minutes, or one CI run); if there's no result by then → report the current state and options to the user; don't keep waiting
- ❌ Both sides waiting for the other to merge first: the one that should merge first is the smaller change that doesn't depend on the other; if you can't decide, ask the user

## 5. Whoever merges later

1. After the other side merges, bring the latest main into your branch: `git fetch` → `git merge origin/main` (rebase rewrites history and needs the user's approval; see FORBIDDEN #1 in CLAUDE.md)
2. Resolve conflicts: keep both sides' entries under the CHANGELOG's `[Unreleased]`; handle the version number, lockfile and migrations as in the table above
3. **Re-run verification** (check, build, real testing): the other side's changes may break yours; resolving the conflicts doesn't mean it's ready to merge
4. In your report, say which commits you synced and which conflicts you resolved
5. A PR stacked on another PR (its base is the other branch): **before** the other one merges, change your base to main (`gh pr edit <PR> --base main`); otherwise, when the other branch is deleted after merging, GitHub closes your PR (tested 2026-12-01 with a rebase merge)
