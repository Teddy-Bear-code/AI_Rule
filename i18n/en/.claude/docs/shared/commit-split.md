# Commit Categories: Make Every Commit Revertable on Its Own

> The hard rules are in [the Git section of shared.md](../../rules/shared.md). This file covers how to decide, with examples.
> Goal: when something goes wrong, revert only that one thing.

## 1. The test

**If you `git revert` only this one commit, does the system still work?**

| Question | Example of a failure |
|---|---|
| Does check / build still pass? | Code references a new image, but the image is in another commit → reverting the image commit breaks the build |
| No broken images, no raw i18n keys on screen? | Deleting an i18n key and deleting its usages are in two commits → reverting the latter shows the key name |
| Are generated types / OpenAPI still consistent? | The DTO changed, but the generated output is in another commit |
| Does it also revert unrelated things? | A deploy script fix and copy changes are in the same commit → reverting the copy also undoes the deploy fix |

If any of the first three is "no" → **combine**; if the fourth is "yes" → **split**.

## 2. Must be in the same commit

| Combination | Reason |
|---|---|
| Code + the files it newly references (images, fonts, i18n keys) | If separated, reverting one side leaves broken images or missing keys |
| Deleting the usages + deleting what they used (components, constants, i18n keys, CSS) | Same as above, in reverse |
| controller / DTO + the generated OpenAPI and frontend types | Generated output goes stale |
| All locales of the same wording + backend emails + Swagger descriptions | Reverting only part leaves old and new wording side by side |
| migration + schema docs + DB verification assertions | Schema, docs, and acceptance checks must stay in sync |
| Progress updates in a plan file + the changes they describe | On revert, the progress rolls back too, so it never lies |

## 3. Must be separate

| The two sides | Reason |
|---|---|
| Different features (different scopes) | When one goes wrong, revert only that one |
| Deploy scripts and system features | When a deploy goes wrong, you can revert only the script |
| Copy fixes and program logic | Copy often changes again; reverting logic shouldn't take the copy with it |
| Rule docs (`CLAUDE.md`, `.claude/` + the synced `.cursor/`) | `docs(rules)` on its own |
| Pure dead-code removal | `refactor` / `chore` on its own, so on revert it's obvious it doesn't affect features |

## 4. Order

- **Dependencies first**: shared hook / component → pages that use it; assets → pages that reference them; rule docs → changes made per the rules
- Each commit must pass check on its own; if an intermediate version was built from split hunks, check that commit in a temporary worktree, not just HEAD

## 5. One file mixes two things

- Don't put the whole file into one of the commits
- Split hunks: first build an intermediate version with "only the first thing" → write it into the index (`git hash-object -w` + `git update-index --cacheinfo`) → commit → then `git add` the full file and commit the second thing
- ❌ The AI environment doesn't support interactive `git add -p`

## 6. Keep out of commits

- mockups (`tmp/mockups/**`, HTML design comparisons)
- Files with only line-ending differences (`git diff --stat` is empty)
- Files another session is still editing: confirm that session is done before including them

## 7. Reverting

```bash
git revert <sha>                # creates a new commit, history is kept
git revert <new-sha> <old-sha>  # for several, go from newest to oldest
```

- ❌ Don't use `git reset --hard`, don't force push (main is already deployed; other people's environments have that history)
- A commit with a migration can't be undone by revert alone: migrations only go forward, so write a new one
