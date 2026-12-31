---
description: Rules shared across all platforms (verification, Git, type sync, security, time and money, testing, error handling)
---

# Shared Development Rules

> No `paths`, so this is loaded in every conversation. Keep it short. Examples and reasons go in `.claude/docs/`.

## Verification After Code Changes (MUST)

| What changed | Must run |
|---|---|
| backend | [FILL IN: e.g. `pnpm --filter backend typecheck` + `build`] |
| frontend / mobile | [FILL IN: e.g. `pnpm --filter <app> check` + `build`] |
| Shared package | [FILL IN], **then run check for every app that uses it** |
| controller / DTO | `pnpm gen:api`; the generated output goes in the same commit as the API change |
| migration | See [database.md](database.md) |
| Backend endpoint | Actually hit it with curl, **and read the server log** |
| `CLAUDE.md`, `.claude/**` | Synced to `.cursor/` automatically (hook); for other "if you change A, update B" cases see "Sync table" in [rules-maintenance.md](../docs/shared/rules-maintenance.md) |

- Report "done / ready to test" only after all verification passes. If anything fails, paste the error output as-is
- `check` (tsc / lint) can't catch problems that only break at build time (dynamic import, circular imports, service worker). Build is part of verification
- [FILL IN: does this project have CI? If not, write "No CI. Don't assume 'CI will catch it'"]

**MUST NOT**:
- ❌ Commit dead code, commented-out code blocks, `.env`, or any secret
- ❌ Bypass git hooks with `--no-verify`
- ❌ Loosen checks just to pass: skipping tests (`.only`, `.skip`), adding `eslint-disable` / `@ts-ignore`, lowering thresholds, turning failures into warnings; if it's really needed, ask the user first (🛡️ blocked at commit time in trust mode, see [trust-ladder.md](../docs/shared/trust-ladder.md))

## Git

- Branches: `main` (deployable), `feat/*`, `fix/*`, `docs/*`, `chore/*`. If a PR's base is not `main` (e.g. a long-lived integration branch) → confirm with the user first and agree when it merges back into `main`: CI, branch protection and the ask before pushing to `main` all key on `main` and do nothing on an integration branch (field report: work stayed on an integration branch for weeks)
- Commit messages use Conventional Commits: `feat:` / `fix:` / `refactor:` / `docs:` / `chore:` / `test:` / `perf:` (🛡️ the type, the space after the colon and a BOM in the subject are checked by the commit-msg hook; a commit with more than 40 code files or 5000 lines needs "Not split: reason" in the body)
- **The scope names the feature, not the directory**: ✅ `feat(order):`, `fix(ci):` ❌ `feat(frontend):`, `fix(backend):` (🛡️ subproject directory names are blocked by the commit-msg hook)
- Write the body in your team's language; say "what was done" and "why"
- **Every commit must be revertible on its own with `git revert`**: code + the new files it references, DTO + generated types, migration + its docs go in the same commit; separate different features, deploy scripts, rule docs, and pure dead-code removal. Details in [commit-split.md](../docs/shared/commit-split.md)
- `git add` files one by one. Don't use `git add -A` / `git add .` (to avoid pulling in mockups and temp files). Chain git writes (`add`, `commit`, `push`) that follow another command with `&&`; if a pipe comes first (`… | tail`), `set -o pipefail` first. ❌ Don't follow a command that can fail with `;` or a new line (field report: pre-commit blocked the commit, and the push on the next line ran anyway)
- ❌ Don't commit on your own, don't add AI attribution (see FORBIDDEN in CLAUDE.md)

### Sync with the remote (MANDATORY)

> Why: another computer had already pushed new work. This machine started work on the old state without fetching, which caused many file conflicts and duplicate migrations.

1. **Before starting any work that changes files**: `git fetch` → `git status -sb`. If it shows `behind N` → **stop and report to the user first** (list `git log HEAD..origin/<branch>`). Don't start work on the old base (🛡️ at session start, [check-remote-on-start.mjs](../hooks/check-remote-on-start.mjs) fetches automatically and warns if you're behind)
2. **Before pushing**: run `git fetch` again. If `behind N` → merge first, resolve conflicts, re-run verification, then push. ❌ Never force push
3. **Several agents / sessions at once**: start without waiting; only merges queue up. Version number, CHANGELOG version, lockfile and migrations are settled at merge / release time. If you need the other side, tell them directly (report to the user if you can't message each other); every wait has a time limit. ❌ Both sides waiting for each other ([parallel-work.md](../docs/shared/parallel-work.md))

### Pre-commit Preparation and Code Review (MANDATORY)

Before every commit, follow the 10 steps in [pre-commit-review.md](../docs/shared/pre-commit-review.md):
Confirm you were asked → fetch to check the branch against the remote → verification passes → identify exactly what this change includes → exclude what shouldn't be under version control → decide how to split → add files one by one → Code Review → write the message → confirm the result.

- Code Review from the viewpoint of a "full-stack engineer with 10 years of experience", covering 8 areas: **coupling, idempotency, concurrency, orphans, reinventing the wheel, bugs, security, risks**
- **Verify a problem is real** before fixing it. After fixing, re-run verification before reporting done or committing

## Security

- **The backend is the source of truth** for permission checks. Hiding a button in the frontend is only UX. Don't trust user id / tenant id sent from the frontend
- Hash passwords with bcrypt / argon2. Plain text or reversible encryption is forbidden
- Always parameterize SQL. String concatenation is forbidden. Don't use `dangerouslySetInnerHTML` to display user input
- Read and validate settings only in the config module. Don't read `process.env` directly outside `config/`
- When adding an environment variable, update `.env.example` too (both frontend and backend ones). **Every value** of a public frontend variable (`VITE_*`) **ends up in the browser**, so never put passwords or internal network addresses there
- Scan dependencies for known vulnerabilities: CI runs `npm audit --audit-level=high` (`pip-audit` for Python) and fails on high severity or above

## Time, Dates, Money Amounts (CRITICAL)

See [money-and-time.md](../docs/shared/money-and-time.md). The bottom line:
- Money amounts: DB `numeric(18,2)` (SQLite / D1 has no such type → integer minor units), API **string** (`"1250.00"`), calculate with a decimal library; when you cannot install packages, use integer minor units (cents) with `BigInt`
- Business dates: DB `date`, API `YYYY-MM-DD`; points in time: DB `timestamptz` (SQLite / D1 → an ISO 8601 string in UTC), API ISO 8601
- "Today" is calculated in the business time zone ([FILL IN: default `Asia/Taipei`]), always with the shared helper
- ❌ `parseFloat(amount)` / `Number(amount)` followed by arithmetic
- ❌ Using `new Date().toISOString().slice(0, 10)` as "today" (it becomes yesterday between 00:00 and 07:59 in UTC+8)

## Testing

[FILL IN: pick one and delete the other]
- **Strategy A (unit tests for domain calculations)**: pure functions for money calculations, status checks, aggregation, etc. MUST have unit tests; when fixing such a bug, write a failing test first. Endpoints and screens are tested manually
- **Strategy B (no unit tests)**: write test files only when the user explicitly asks; verify by actually running it. Above pure functions, write a "behavior table" in a comment (input → output + edge cases)

- Test behavior, not implementation: don't write tests that just copy the implementation (tautological tests); they prove nothing. Test results the user can see. Whichever strategy you pick, **money, permission, and payment logic must have automated tests**; when screens, APIs, or main flows (login, payment, ordering) change, run the related e2e tests before committing (see "Extra checks by type of change" in [pre-commit-review.md](../docs/shared/pre-commit-review.md))

How to test for real:
- Endpoint: dev server + curl + **read the log** + check the answer with SQL (see [dev-server-testing.md](../docs/backend/dev-server-testing.md))
- Screens: actually use them on desktop; on mobile, 375px width + at least one real device

## Error Handling and Logging

- Errors the user sees must be **understandable and say what to do next**. Don't return only `[object Object]` or an error code
- Developer details (stack, SQL, internal paths) go only in the backend log, never back to the frontend
- ❌ Don't swallow errors (`catch {}`): if you catch, log it and turn it into a clear error response
- ❌ Don't log passwords, tokens, cookies, national ID numbers, or bank account numbers; don't log personal data (name, email, phone, address) either
- Don't use `console.log` in production code. Use the project's logger

## Types and Dependencies

- ❌ `any`, `as any`, `as unknown as X` to hide data problems. If the shape is unknown, use `unknown` + validation
- ❌ Loosen types just to make it compile
- Before adding a third-party import, confirm `package.json` has the dependency (including `@types`). If not → ask first, per FORBIDDEN. ❌ Don't hand-write files a framework generates (migration snapshots, generated API types, route / importMap files): if the generate command can't run, stop and list it under "waiting on you", noting it blocks the merge (field report: a hand-written migration snapshot of a few hundred bytes would make the next migration drop tables)
- Use only one kind of lockfile per package

## Comments

- Comments explain "why" and anything non-obvious (pitfalls we've hit, code that looks redundant but is necessary)
- Don't write change history (that's git's job). Don't comment obvious code
- When changing code, check the comments that describe it; values and behavior must match
