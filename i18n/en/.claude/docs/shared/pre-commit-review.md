# Pre-commit Steps and Code Review (MANDATORY)

> The perspective is a "senior full-stack engineer with 10 years of experience". Do the Code Review **twice**:
> - **When the implementation is done, before reporting "done"**: review this change with the "Code Review process" below (**even if nobody asked for a commit**; 🛡️ if code was changed this turn and the reply has no results for the 8 aspects, [require-code-review.mjs](../../hooks/require-code-review.mjs) asks for them; Cursor doesn't run it)
> - **Before every commit**: follow the steps below; step 8 reviews the staged diff again (🛡️ when an AI agent commits code, [check-review.mjs](../../../scripts/check-review.mjs) in pre-commit requires a review record for the staged content, in both Claude Code and Cursor; format under "Report format" below)
> Applies to both AI and human commits; docs-only commits too (adjust the checks to the content).

## Pre-commit steps (in order)

| # | Step | How | If it fails |
|---|---|---|---|
| 1 | Confirm a commit was requested | Proceed only when the user explicitly says "commit this for me" (CLAUDE.md FORBIDDEN); in trust mode L2 and above or full auto you may commit yourself, and at step 8 also ask the [reviewer](../../agents/reviewer.md) for a review ([trust-ladder.md](trust-ladder.md)) | Stop; only report what changed |
| 2 | Confirm branch and remote | `git fetch` → `git status -sb`; confirm the current branch is correct and whether you're on `main` | `behind N` → stop and report, don't commit on an old base; wrong branch → ask the user first |
| 3 | Verification passes | Run check + build per [shared.md](../../rules/shared.md) "Verification After Code Changes"; changed an API → generated types are updated; changed a migration → verified in dev; changed rules → `node scripts/sync-cursor-rules.mjs --check` | Report the error output as-is; don't commit until it's fixed |
| 4 | Separate this task's changes | `git status` lists all changes; separate "changes from this task" from "not from this task" (the user's own edits, edits another session is still making) | Don't include, touch, or revert what isn't from this task; report it to the user |
| 5 | Exclude what shouldn't be versioned | `.env` and secrets, `tmp/`, mockups, files with only line-ending differences, temporary debug files | Remove them from the list; remind the user of anything that belongs in `.gitignore` |
| 6 | Decide how to split commits | Decide per [commit-split.md](commit-split.md); when splitting into several, first show the user a plan (order, scope, files in each commit) | Several features mixed together → point it out and split them |
| 7 | Stage files one by one | `git add <file>` (not `-A` / `.`) → `git diff --staged` to confirm it contains only what this commit should have | If there are extra files, move them out with `git restore --staged <file>` |
| 8 | Code Review | Review the staged diff using the "8 review aspects" below → verify → fix → verify again | After fixing, go back to step 3 and re-run verification |
| 9 | Write the commit message and commit | Conventional Commits, scope names the feature, body in your team's language says "what was done and why", **no AI attribution** | — |
| 10 | Confirm the result | `git status` to see which changes are left, `git log --oneline -n <count>` to confirm the commit is correct | Report the remaining changes to the user |

**Before push** (only when the user asks to push):
- `git fetch` again; `behind N` → merge first, resolve conflicts, re-run verification (step 3), then push
- [FILL IN: local CI command, e.g. `pnpm ci:local`; delete this line if there isn't one]
- ❌ No `--force`, no `--no-verify`

## Code Review process (when the implementation is done, and step 8 before a commit)

```
1. Review    → first do the "Line-by-line review" of every changed line and check the callers of changed functions, then check the 8 aspects and "Extra checks by type of change"
             (git diff when the implementation is done, git diff --staged before a commit)
2. Verify    → a suspected problem counts only once it is "actually proven true" (see "Verification methods")
3. Fix       → fix only verified problems; list suspected but unprovable ones as "to watch" with the reason
4. Re-verify → after fixing, re-run the relevant checks (typecheck / lint / test / build / manual test) to confirm the problem is gone and nothing new was introduced
5. Report    → list the review results (including aspects with "no problems found"), then report done or commit
```

**Forbidden**:
- ❌ Fixing without verifying ("looks like a bug" is not evidence)
- ❌ Committing after a fix without re-running verification
- ❌ Refactoring unrelated code while passing the review (violates Surgical Changes)
- ❌ Finding a problem in review and silently fixing it without reporting

## Line-by-line review (look at every changed line)

Aspect checks catch design problems but miss details hidden in a single line; do both:

- First list **every file and function** this change touches and go through each one without skipping; for a large diff too, just start with the risky ones (money, permissions, writes, deletes)
- For every line, ask:
  - **Input edges**: what happens with `null` / `undefined` / empty string / empty array / `0` / negative / very large values
  - **Error paths**: what happens on failure; is an error swallowed, an `await` missing, a Promise unhandled
  - **Types and units**: money, dates and time zones, string / number conversion, page start and end (off by one)
  - **Repeats and concurrency**: what happens when it runs twice at once, or on retry
- **Check the callers**: changed a function's behavior, parameters, or return value → `grep` for every place that calls it and confirm none of them broke (many hidden problems are not in the changed lines; in tests, this was missed most often when reviewing changes someone else wrote)

## Extra checks by type of change

| What changed | Also check |
|---|---|
| Logic, calculations | **Test gaps**: is there a matching test; if not, add one or say "not tested" in the report. **Money, permissions, and payments must have tests**; "not tested" alone is not enough; add a line "Tests:" to the review record (test file and result; if none of that logic changed, say why it isn't needed) (🛡️ blocked by `check-review.mjs` when an agent commits) |
| API | request / response, DTO, Swagger, and generated frontend types agree; error responses are documented |
| Screens | loading, disabled (with the reason), error messages, empty state |
| Permissions, data scope | the backend checks it; a lookup by id includes the tenant / user condition |
| Login, webhooks, payments | **How the caller is verified**: check the ID Token's signature, issuer, audience and expiry; verify the webhook signature or confirm with the source, and don't trust a user id in the body; add a line "Identity:" to the review record (🛡️ blocked by `check-review.mjs` when an agent commits) |
| Screens, APIs, main flows (login, payment, ordering) | **e2e**: before committing, run the e2e tests related to this change and add a line "e2e:" to the review record (which ones, and the result); leave the full suite for before merging or releasing. No e2e in the project → say why and how you tested instead ([verify-app](../../skills/verify-app/SKILL.md)); for login, payment, and ordering, first ask the user whether to add e2e (in trust mode, list it under "waiting on you") (🛡️ a missing line is blocked by `check-review.mjs` when an agent commits; it goes by file path, so write the line yourself when the path doesn't show it) |
| Queries, loops, lists | **Performance**: is there a database query or API call inside a loop (N+1); is there paging or a limit, or does it load everything at once; do common query conditions have an index |
| Calls to external services (payment, email, third-party APIs) | **External service failure**: is there a timeout; when the other side times out, disconnects, or returns an error, what does the user see and what state is the data left in; does a retry run it twice (double charge, duplicate email) |
| API format, tables, config, background job message format | **Rollout compatibility**: does anything break while old and new versions run together during a deploy (old frontend calling the new API, old code reading a new column); can you go back to the previous version; to delete or rename a column, add the new one and migrate first, delete later |
| Tightening validation, fixing a bug | **Test what must still pass**: list inputs that were valid and would now be rejected, and write them as tests; when an update API applies the new rule, existing data (values in the old format) must not make unrelated edits fail; after the fix, confirm the flows that worked still work (in a real project, the fixes themselves brought in new problems) |
| Database | the migration can be rolled back, indexes exist, it won't lock tables on large data |

## 8 review aspects

| Aspect | What to look for | Examples |
|---|---|---|
| **Coupling** | Dependencies that shouldn't exist between modules / layers | controller uses repository directly; frontend imports mobile; UI in a shared package; config hard-coded in several places |
| **Idempotency** | Whether running it again gives different results or side effects | Write API doesn't use idempotency; re-running a script inserts duplicates; re-running a migration fails; a retry uses a new key |
| **Concurrency** | Whether it breaks when run at the same time | Submitted twice at once; two people competing for the same record and overwriting each other; check-then-write with no lock or unique key; double charge, overselling |
| **Orphans** | Things nobody uses, or that lost their purpose because of this change | Unused imports / variables / functions / files / packages / environment variables / doc links; files the rules mention that don't exist |
| **Reinventing the wheel** | Writing your own version when a ready-made tool exists | Rewriting an existing API hook; hand-writing date formatting; writing something the framework already has built in |
| **Bugs** | Logic errors, edge cases, time zones, amounts, error handling, forced type casts | Date off by one day; using number for amounts; swallowing errors after catch; `as any`; missing await |
| **Security** | Access beyond permission, injection, leaked secrets or personal data | Someone else's data can be read by id; SQL built by string concatenation; user input output directly as HTML (XSS); secrets or personal data in logs / git / the frontend |
| **Risk** | Data loss, performance, cross-platform, compatibility | Delete without confirmation; N+1; different behavior on Windows / macOS; package version compatibility |

## Verification methods (at least one per problem)

| Problem type | How to verify |
|---|---|
| Orphans | `grep` to confirm there are no references; for packages use `pnpm why` / search imports |
| Bugs | Write a test or command that reproduces it (unit test, curl, steps) and see it fail first |
| Coupling | Point to the specific import / call path |
| Idempotency | Actually run it twice and compare the results |
| Concurrency | Send two or more requests at once (`Promise.all`, two sessions) and check the row count and result; if you can't run it, write out the execution order that breaks |
| Security | Actually try it as another user and with malicious input; for a leaked secret, point to the line |
| Reinventing the wheel | Point to where the existing tool is (file path or official docs) |
| Risk | Explain the trigger condition and impact; reproduce it if you can |

## Report format

```markdown
### Code Review (implementation done / before commit): <subject>

| Aspect | Result |
|---|---|
| Coupling | ✅ None / ⚠️ Fixed: ... |
| Idempotency | ... |
| Concurrency | ... |
| Orphans | ... |
| Reinventing the wheel | ... |
| Bugs | ... |
| Security | ... |
| Risk | ... |
| Tests (only when money, permissions, or payments changed) | <test file, result> |
| e2e (only when screens, APIs, or main flows changed) | <which ones, result; if none, why and how you tested> |

**Verified and fixed**: problem → evidence → fix → re-verification result
**To watch (unprovable, not changed)**: ...
**Verification after fixes**: typecheck / lint / test / build / manual test results
**Pitfall log**: pitfalls hit this time were recorded in <file> / none (how to decide: rules-maintenance.md "Update rules after a gotcha")
```

Before an AI agent commits code, write the same table to `.ai-review/review.md` (never committed) with `tree: <output of git write-tree>` as the first line; if the staged content changes, review again; after committing, paste it to the user in your reply.
