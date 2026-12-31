# Trust Ladder

> Origin: how Poteto (author of [pstack](https://github.com/cursor/plugins/tree/main/pstack), MIT-licensed) merges thousands of PRs a month: first let the agent verify its own work, then let go one step at a time; the more you trust it, the bigger and more numerous the tasks you hand it.
> Applying these rules does not mean you can stop looking: each step of letting go is earned with evidence, and one-way doors are always the user's call.
> Config file: [trust.json](../../trust.json); view status and switch: `node scripts/trust.mjs`

## Three modes

| Mode | Fits | Allowed without asking |
|---|---|---|
| `strict` (default) | Just applied, verification not built yet, big changes to payments and the like | Nothing (same as before 1.17) |
| `ladder` L1 | Starting to let go, collecting evidence | Nothing; the agent verifies its own work and reports with evidence |
| `ladder` L2 | Enough evidence at L1 | Plain commits, pushes to non-main branches, opening PRs |
| `ladder` L3 | Enough evidence at L2, GitHub set up | L2 + merging low-risk PRs |
| `auto` (full auto) | Personal projects, prototypes, when you're sure verification is enough | Everything except one-way doors |

- Verification ("L1" below) is the same in every mode and is never loosened by letting go: the less a person looks, the more verification is the only check
- Ladder vs full auto: the ladder makes you earn the next step with evidence and suggests going down when something goes wrong; full auto jumps straight to the top, and the user owns that judgment

## One-way doors: the user decides, in every mode

| Category | Examples |
|---|---|
| Production, deploys | Starting / stopping services, production migrations; merging when main deploys automatically |
| Deleting data | `DROP` / `TRUNCATE` / `DELETE`, `docker volume rm`, `rm -rf`, deleting cloud resources, `git reset --hard` |
| Rewriting shared history | Force push, push to main, deleting remote branches, `push --tags`, `--no-verify` |
| Messages to others | Issue / PR comments, reviews, Slack, email, MCP tools of the send / post kind |
| Installing or upgrading packages | `npm install`, `pip install`… (`postinstall` runs arbitrary code at install time) |
| Leaking secrets | Secrets on the command line, in files, in logs |
| Changing the guardrails themselves | hooks, check scripts, settings, `trust.json`, switching the trust mode |
| Merges that always need a human review | PRs touching dependencies, CI, guardrail settings, migrations, `protectedPaths` |

| Tool | On a one-way door |
|---|---|
| Claude Code | Asks first (works in default, acceptEdits, auto and bypassPermissions modes, tested 2026-11-29) |
| Cursor | Blocks; the user runs it (in Cursor's full auto, "ask" does not stop, tested 2026-11-29) |

### "Waiting on you" (ladder / auto)

In trust mode, a one-way door does not stall the whole task (pstack's ["Never block on the human"](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/skills/principle-never-block-on-the-human/SKILL.md)):
1. Finish the work that does not depend on this step first
2. Leave the parts that depend on it where they are; don't rewrite the command to get around it
3. At the end of the report, list "waiting on you"; for each item: what to do (the exact command), why it's needed, your pick, evidence, risk, what happens if it's not done

`strict` and L1 don't defer; they ask on the spot: the user is right there anyway.

## Switching: only the user can

```bash
node scripts/trust.mjs                 # current mode, level, evidence, suggestion
node scripts/trust.mjs ladder          # enter the trust ladder (L1)
node scripts/trust.mjs up | down       # one level up / down
node scripts/trust.mjs auto            # full auto
node scripts/trust.mjs strict          # back to strict mode
```

- The AI editing `trust.json` or running a switch: Claude Code asks first, Cursor blocks (🛡️ guard hook, the Edit ask in settings.json)
- Before switching up, the prerequisites are listed; if any are unmet or need your own confirmation, review them and add `--yes` to the command
- Switching down needs no confirmation
- The tool's own permission mode has to match, or L2 and above will still interrupt you:
  - Claude Code: Shift+Tab to auto mode, or `claude --permission-mode auto` (setting `defaultMode` to `auto` in settings has no effect, tested 2026-11-29)
  - Cursor: turn on Run Everything (auto-run)

### Evidence and moving up or down

- The post-commit hook records whether each commit was made by an agent (commands run by Claude Code carry `CLAUDECODE`, Cursor's carry `CURSOR_AGENT`, Grok Build's carry `GROK_AGENT=1`); pre-commit records the checkCommand result
- Records live in `.git/trust-ledger.jsonl`: not under version control, shared by worktrees; reverts are found from "This reverts commit" in git log
- The thresholds are `promote` in `trust.json` (starting values; adjust after using it a while): L1 → L2 needs 10 and L2 → L3 needs 20 agent commits at the current level, none of them reverted
- An agent commit gets reverted → `node scripts/trust.mjs` suggests going down a level
- Moving up or down is only ever suggested; the user runs it

### Before L3 / full auto

Following pstack's ["Earn the trust before the loop"](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/docs/guide/07-overnight.md), switching lists each item (items 4 and 5 are adapted from that checklist):
1. `checkCommand` is set and passes now (the baseline is green)
2. The verify skill is filled in and was actually run once
3. CI runs checks on every PR; main has branch protection
4. You did this kind of work once yourself, or watched an agent do it, and know what good looks like
5. You read a few agent transcripts and repeated mistakes have become checks
6. Full auto: `mainAutoDeploys` is filled in

## L1: the agent verifies its own work (every mode)

- **checkCommand**: put the check command in `trust.json` (e.g. `pnpm check:all`); when it is empty, commits and CI fail at L2+ and full auto (🛡️ `trust.mjs check`), and strict / L1 say that the project's own tests did not run
  - Claude Code runs it before ending the turn (🛡️ Stop hook; on failure it asks for a fix before finishing)
  - pre-commit runs it again at commit time (🛡️ Cursor does not run the Stop hook, so this is its gate), and CI runs it again
- **verify skill**: fill in [verify-app](../../skills/verify-app/SKILL.md); after UI or API changes, use it to start the app, drive it like a user, and collect evidence
- **Reports carry evidence**: the commands run and the last lines of output, screenshot paths; for a bug fix, both outputs, "fails before the fix, passes after"; if it wasn't actually run, say "not tested"
- **Test behavior, not implementation**: don't write tests that copy the implementation (tautological tests); they prove nothing
- **Don't loosen checks to pass**: skipping tests (`.only`, `.skip`), adding `eslint-disable` / `@ts-ignore`, lowering thresholds, turning failures into warnings; if it's really needed, list it under "waiting on you" (🛡️ blocked at commit time in trust mode by `weakened-checks`)
- **The same kind of mistake twice → build it into the structure**: architecture → types → lint (the error message says how to fix it) → tests, and docs last ("Gotcha Feedback" in CLAUDE.md)

## L2: independent review and parallel work

- **reviewer subagent** ([reviewer.md](../../agents/reviewer.md), read-only): the agent that wrote the code reviewing itself doesn't count; ask it to look before committing and before opening a PR
- **Parallel work**: one branch and worktree per task, following [parallel-work.md](parallel-work.md); parallel work itself is allowed in every mode (it is just local work on your own branch / worktree), the trust level only decides who commits, pushes, opens PRs and merges
- The agent commits, pushes to non-main branches and opens PRs itself; pushing to main and merging still need the user

## L3: sampling

Merge flow:
1. Open the PR; CI runs the checks
2. A reviewer that did not write the code actually verifies it (runs the app, drives it, reads the diff) and records the result: `node scripts/trust.mjs verdict <PR> PASS|FAIL`
3. `node scripts/trust.mjs merge <PR>`: merges only when all of the following hold; otherwise it lists the reasons, which go under "waiting on you"
   - GitHub: waits for the required checks to pass and confirms the head is still the verified one, then merges directly with `gh pr merge --match-head-commit`. No auto-merge: tested 2026-11-30, a commit pushed after auto-merge was armed (never verified) got merged too
   - GitLab: `glab mr merge --auto-merge --sha` arms auto-merge pinned to the verified head
   - Only `lowRiskPaths` are touched (default: docs, tests)
   - No files that always need a human review (dependencies, CI, `.claude/`, migrations, `protectedPaths`)
   - There is a reviewer PASS for the **current head**; once the PR gets a new commit, the old PASS no longer counts
- Green CI is not a verdict: it never drove the change the way a user would

Letting feature code merge automatically too (only the user edits `trust.json`; an AI edit is asked first or blocked):
- Once the agent's changes in a directory have sampled OK and none were reverted, widen `lowRiskPaths` one directory at a time (e.g. `"src/features/report/**"`); put money, authentication, authorization and the like in `protectedPaths`, which takes precedence over `lowRiskPaths`
- Or switch to full auto (`auto`) and set `mainAutoDeploys` to `false`: PRs with ordinary code can merge too (see "Full auto" below)

GitHub settings (the gate that actually holds; set by the user, or by the AI with `gh` after the user agrees):
- Settings → Branches (or Rules → Rulesets) protect main: Require status checks (pick the CI job, and tick Require branches to be up to date before merging), Require review from Code Owners, Do not allow bypassing the above settings (admins can bypass by default); `trust.mjs` checks each one and lists what is missing (with Rulesets it can't see who may bypass, so confirm that yourself)
- Without "up to date", two PRs opened in parallel can both merge once each passes, yet break together (CI does not rerun when main moves). With it on, GitHub refuses `trust.mjs merge` → sync the latest main into the branch, let CI rerun, have the reviewer review the current head again, then merge
- Templates: [ci.yml](../../../.github/workflows/ci.yml), [CODEOWNERS](../../../.github/CODEOWNERS)

GitLab settings (the platform comes from `forge` in `trust.json`; `auto` looks at the remote URL and `.gitlab-ci.yml`; for a self-hosted GitLab whose URL doesn't show it, set `gitlab`):
- Install and log in to `glab` (`glab auth login`, add `--hostname` for self-hosted)
- Add `include: - local: .gitlab/ci/trust-checks.yml` to `.gitlab-ci.yml` (template: [trust-checks.yml](../../../.gitlab/ci/trust-checks.yml))
- Settings → Merge requests: tick Pipelines must succeed; Settings → Repository → Protected branches: protect main, set Allowed to push to No one
- The same "up to date" rule: in Settings → Merge requests, set Merge method to Merge commit with semi-linear history or Fast-forward merge; leave automatic rebase off (it rebases at merge time without rerunning CI); `trust.mjs` does not check this one, so confirm it yourself
- Code Owners ([CODEOWNERS](../../../.gitlab/CODEOWNERS)) only block merges on Premium or above; on the Free tier only `trust.mjs merge` blocks files that always need a human
- Using only one platform: delete the unused `.github/` or `.gitlab/`

Daily sampling (the human's job changes from "look at every one" to "sample, fix the environment"):
- `node scripts/trust.mjs sample`: picks 3 not-yet-sampled agent merges (first) and commits since the current level began, at random; at L2 and above, `node scripts/trust.mjs` reminds you when nothing was sampled in the last 24 hours
- Use them as a user would, then record the result in your own terminal: `node scripts/trust.mjs sampled <sha or pr7> OK|BAD [note]` (an OK recorded by an agent is not evidence; a BAD counts whoever records it and suggests going down a level)
- If something is wrong, revert it and turn that kind of mistake into a check
- Several agents making the same mistake → fix the environment (rules, lint, types), not just that one instance
- Background agents only record, never change: [/scan-findings](../../skills/scan-findings/SKILL.md) appends findings to `docs/agent-findings.md`; run in the background with tool permissions for reading and that one file only, so an attempt to fix code is refused (tested 2026-11-30)
- Overnight runs (hand off tasks before bed, read only "waiting on you" in the morning): [overnight.md](overnight.md); finished work stays on a branch, becomes a PR or is merged, depending on the current mode

## Full auto

L3's permissions, plus: when `mainAutoDeploys` is `false` (main does not deploy automatically), PRs with ordinary code can merge too (a reviewer PASS is still required). No evidence needs to be collected, but unmet prerequisites are listed so the user decides knowing what is missing.

## Wide open (time-limited)

When you don't want to be interrupted, turn it on in **your own terminal** (the AI can't, and neither can Claude Code's `!`):

```bash
node scripts/trust.mjs open 4          # wide open for 4 hours (default 4, at most 24), closes by itself
node scripts/trust.mjs close           # close now
node scripts/trust.mjs log             # afterwards: what was done without asking while open
```

| While open | Operations |
|---|---|
| Done directly | commit (including `--amend`), rebase, push to non-main branches (including `--force-with-lease`), opening PRs, `trust.mjs merge`, `trust.mjs release`, lockfile-only installs, deleting folders that `.gitignore` ignores and that can be regenerated (`node_modules`, `dist`…) |
| Still asks (Cursor blocks) | push to main, `--force`, deleting files or data that have no backup (untracked, or with uncommitted changes; single files under `tmp/` are not asked about), production and deploys, operations that cost money, installing new packages, messages to others, changing the guardrails, switching the trust mode (matched on command text, common forms only; anything not listed relies on the permission prompt) |
| Always blocked | Secrets on the command line, reading out `.env` contents (same as usual; wide open doesn't affect it) |

- To open: `checkCommand` is set and passes now, and the git hooks are enabled. Without tests nothing holds the line
- Applies to this repo only (including its worktrees); the state is in `.git/trust-open.json`, not under version control, and `trust.json` is not changed; overnight runs don't use it
- Checks at commit time are as strict as in full auto (`weakened-checks`; `checkCommand` can't be skipped)
- Merge: allowed once the required checks pass and an independent reviewer gave the current head a PASS, not only for low-risk PRs; touching CI, guardrail settings, rule files or `protectedPaths`, or a migration that may deploy to production, still needs a human review. If main deploys automatically, ordinary code goes live once merged; if you don't want that, don't open it. If you deploy from another branch (e.g. pushing to `production`), add a rule for it to `guard` in `project-rules.json`
- Release: `node scripts/trust.mjs release v1.2.3` tags and pushes only when the latest commit on main has passed all CI, came from a PR with an independent PASS, and there is no migration since the last version (GitHub only); a plain `git push` of a tag still asks
- The AI isn't sure whether it is open → run `node scripts/trust.mjs` to see the status; wide open is not permission to do things nobody asked for
- In Claude Code, `ask` in `settings.json` always prompts, even when a hook answers "allow" ([official docs](https://code.claude.com/docs/en/permissions)), so a `PermissionRequest` hook approves on the user's behalf and only recognizes the fixed forms in the table above; prompts not listed in `ask` depend on Claude Code's own auto mode. In Cursor, turn on Run Everything yourself; a hook can't turn its prompts off

## Limits

- Wide open holds against an AI in ordinary use, not against a deliberately forged state file (writing a script first and running it can't be seen); what actually holds is the platform's branch protection

- The verdict is recorded by an agent; the hook can't tell whether the reviewer is the one that wrote the code; what actually holds is the platform's settings (GitHub's required checks and CODEOWNERS, GitLab's Pipelines must succeed)
- The GitHub flow was tested on real GitHub on 2026-11-30 (a low-risk PR merged, a code PR refused, a commit pushed while waiting for checks refused); the GitLab flow was tested only against a fake `glab` and has not merged anything on a real GitLab, and whether its auto-merge also merges commits pushed afterwards is not known yet
- "Leave it for last" is a written rule: hooks can block but can't set the order; if it's not followed, the worst case is stopping earlier to wait for you
- The Cursor CLI does not run the Stop hook (tested 2026-11-29); Cursor's gates are pre-commit and CI
- Command matching is best-effort: writing a script first and running it, or calling git from code, can't be seen (see [ai-agent-security.md](ai-agent-security.md))
- "Thousands of PRs a month" is self-reported, with no cost or revert rate; PR count is no basis for granting authority, what matters is the evidence and whether you can go back
