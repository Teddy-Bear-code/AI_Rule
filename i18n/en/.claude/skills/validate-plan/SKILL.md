---
name: validate-plan
description: Check that a plan document under docs/plan/ follows the project rules, fix errors directly, fill in gaps, and rewrite the verification section into runnable test cases for each feature point
argument-hint: "<plan-file-path>"
---

# Skill: validate-plan

**Purpose**: check the plan document, **fix problems directly** (not just list them), and finally output a validation report.

> Core principle: when you find an error, fix it directly and mark it "auto-fixed" in the report.
> Only items that need the user's decision (architecture choices, requirement scope) go under "pending confirmation"; do not decide for the user.
> This skill only changes the plan document; it does not change code or run migrations.

---

## Phase 0: Scope detection

Read the plan document and decide which parts it touches; the later Phases apply based on this:

| Flag | Based on |
|---|---|
| backend | Adds / changes tables, endpoints, services |
| frontend | Has desktop pages, components |
| mobile | Has mobile screens, components, PWA settings |

Print the detection result at the top of the report.

## Phase 1: Structure check

Following the standard structure in [.claude/rules/plan-docs.md](../../rules/plan-docs.md), add any missing sections:
- Created date, requirement source, status
- "In scope / Out of scope"
- Decision log table (agreed items say "agreed + date + scope")
- Feature point list F1..Fn, test cases T1..Tn, acceptance criteria (DoD)
- Every implementation step says "can run in parallel" or "depends on <step>"; fill in missing ones using "What can run in parallel" in [parallel-work.md](../../docs/shared/parallel-work.md), and when it can't be split cleanly, write the dependency
- Leftover "confirm during implementation" or "depending on the situation" in the plan → list as pending confirmation and ask the user to decide now

## Phase 2: Tables and SQL (backend)

Check against [.claude/rules/database.md](../../rules/database.md):
- [ ] Existing table / column names mentioned in the plan: check migrations or entities to confirm they exist and are spelled correctly
- [ ] New tables have the standard columns (`id`, `created_at`, `updated_at`, `created_by`, `updated_by`, and `deleted_at` for deletable ones)
- [ ] Money amounts `numeric(18,2)`, business dates `date`, points in time `timestamptz`
- [ ] Foreign keys, unique keys, `CHECK` are defined at the DB level; list queries have matching indexes
- [ ] Document numbers use a DB function + advisory lock
- [ ] Breaking schema changes have expand → migrate → contract steps

## Phase 3: Backend rules (backend)

Check against [.claude/rules/backend.md](../../rules/backend.md):
- [ ] Each endpoint states: method, path, path / query params, request body, response, error codes, permissions
- [ ] Data scope conditions (user / tenant)
- [ ] Writes: idempotency key, optimistic lock (updates), transaction scope, audit log
- [ ] Read-then-write flows take a row lock (`FOR UPDATE`)
- [ ] Business errors have a `code` and a message in the users' language
- [ ] Lists have pagination and a sort whitelist
- [ ] Implementation steps include "run `pnpm gen:api`" ([FILL IN: actual command])
- [ ] Functions / methods mentioned in the plan have a signature

**Look at it again as a senior backend engineer**: Concurrency? Data consistency? Rollback on failure? N+1? Over-engineering (violates Simplicity First)?

## Phase 4: Frontend rules (frontend / mobile)

Check against [.claude/rules/frontend.md](../../rules/frontend.md), [.claude/rules/mobile.md](../../rules/mobile.md), [.claude/docs/frontend/](../../docs/frontend/):
- [ ] New screens → the first task is "at least 3 mockups → the user picks one", the last task is deleting the mockups
- [ ] Filters / pagination / sorting live in the URL
- [ ] Forms: zod schema matches the backend DTO, `defaultValues`, when to `reset`, payload conversion
- [ ] Search boxes use the shared `SearchInput` (IME); Select handles the empty-value issue
- [ ] Money amounts / dates use the shared utilities
- [ ] It is written down which queries are invalidated after a mutation succeeds
- [ ] Mobile: redesigned screens (cards, bottom sheets), touch targets ≥44px, safe area, keyboard does not cover the save button, offline behavior

**Look at it again as a senior UI/UX designer**:
1. **Complete states**: loading / error / empty / no permission / submitting / success / 409 conflict
2. **Interaction cost**: how many steps does the most common action take? Can it be fewer?
3. **Mistakes**: do irreversible actions have a confirmation? Accidental submit on Enter? Input lost by clicking outside?
4. **Recovery from interruption**: what happens if the user leaves halfway through a form, or the network drops, and then comes back?
5. **Copy**: buttons name the action, statuses use readable labels in the users' language, error messages give a next step
6. **Consistency**: wording, layout, and button positions match existing pages

## Phase 5: File line count estimate

- List the files to be added / changed, their current line counts (actually measured), and estimated line counts
- Over the CLAUDE.md "File Size Limits" → write the split plan into the plan document

## Phase 6: Add "Key rule reminders"

In the "⚠️ Key rule reminders" section at the top of the plan, insert the **relevant** rules based on the flags (do not paste whole documents):

```markdown
| Rule | Document | Where it applies in this plan |
|---|---|---|
| Money amount strings, date strings | .claude/docs/shared/money-and-time.md | Payment amount, due date |
```

## Phase 7: Rewrite the verification section (MANDATORY)

Each feature point F maps to at least one test case T, and every T must be runnable:

**backend**:
```markdown
#### T3: Add payment (partial payment) — maps to F2
- Setup: create an order for 1000.00 (order number ORD-2026-0003)
- Command: curl POST /api/v1/orders/:id/payments  body {"amount":"300.00"}
- Expected: 201; data.status = "partially_paid"; data.paidAmount = "300.00"
- Check log: no errors
- SQL check: payments has one new row of 300.00; audit_logs has a record
- Negative case: pay another 800.00 → 422 ORDER_OVER_PAID
```

**frontend / mobile**:
```markdown
#### T5: Add payment on mobile — maps to F4
- Viewport: 375×812
- Steps: order detail → tap "Add payment" → enter 300 → tap "Confirm payment"
- Expected: toast "Payment added"; the paid amount on the detail becomes 300
- Negative: leave the amount empty and tap confirm → the field shows "Enter an amount", nothing is sent
```

❌ Never write only "start the dev server and verify" or "test it".

## Output report format

```markdown
## 🧭 Scope detection
backend ✅ / frontend ✅ / mobile ❌

## ✅ Auto-fixed
- ...

## ❓ Pending the user's confirmation
- ...

## ⚠️ Risk reminders
- ...
```
