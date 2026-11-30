---
name: verify-app
description: After UI or API changes, start the app, drive the main flows like a user, and collect evidence that the change really works. Use before reporting "done"; when fixing a bug, also use it to reproduce the problem.
---

# Verify App

> Give the agent "hands and eyes": run the app itself, actually use it, and leave evidence, instead of only looking at the build or unit tests (trust ladder L1, see [trust-ladder.md](../../docs/shared/trust-ladder.md)).
> Structure follows pstack's [verification skill](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/skills/create-verification-skill/SKILL.md) (Launch, Doctor, Drive, Evidence, Cleanup, feature map). This is a skeleton: it's done only after every placeholder is filled in and it was actually run once; a skill that was never run is just a draft.

## Launch

- Start: [FILL IN: e.g. `pnpm dev:backend` and `pnpm dev:frontend`, run in the background]
- Note the PIDs you started; Cleanup stops only those
- Wait until ready (up to 60 seconds): [FILL IN: e.g. `curl -sf http://localhost:3000/health`, retry every second on failure]
- Parallel (worktrees): [FILL IN: a different port per worktree, e.g. `PORT=$((3000 + N))`; delete this line if not needed]

## Doctor (run first, every time)

- Confirm it's running the version **after this change**: [FILL IN: e.g. check the start time in the log, the commit returned by `/version`]; evidence collected against an old build doesn't count
- Confirm it's connected to dev, not production (CLAUDE.md FORBIDDEN #4)
- Port taken by another program → report it; don't kill someone else's program

## Drive

- Browser: [FILL IN: e.g. `npx playwright test e2e/smoke.spec.ts`, or the project's own driver script]
- API: [FILL IN: e.g. hit the endpoint with `curl` and read the server log (HTTP 200 is not a pass)]
- Prefer what the user can see (button text, ARIA labels, `data-testid`); don't call internal functions directly as the proof
- When waiting for the screen or data to settle, wait for a visible end state, not a fixed number of seconds

## Evidence (proof bar)

- Walk the path a user really takes, and cover what this change affects: success, cancel, error, empty data, still there after reload
- Verify side effects, not just the screen: DB data (check the answer with SQL), logs, files written, state after reload
- In the report, paste: the commands actually run, the last 30 lines of output, the screenshot or recording path
- Bug fix: for the same steps, attach both outputs, "fails before the fix, passes after"
- "Looks fine" and "tests pass" are not evidence; for parts you couldn't do, write "not tested" and say why

## Cleanup

- Stop only the PIDs noted in Launch; don't kill by program name (it would stop the user's own programs)
- Delete the temporary data this run created: [FILL IN: e.g. test accounts, uploaded files; delete this line if none]

## Feature map

| Feature | How to get there (user's view) | How to drive and verify it | Gotchas |
|---|---|---|---|
| [FILL IN: e.g. Sign in] | [FILL IN: e.g. Home → "Sign in" at the top right] | [FILL IN: e.g. e2e/login.spec.ts; the DB has a new row in sessions] | [FILL IN: e.g. the verification code is always 000000 in dev] |

- Add a row for each new feature; update it when the way to drive it changes (an outdated map means verification misses things)
