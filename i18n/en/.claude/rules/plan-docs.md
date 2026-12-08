---
description: Rules for writing plan documents in docs/plan
paths:
  - "docs/plan/**"
---

# Plan Document Rules

## Validate after finishing the first draft

```
/validate-plan docs/plan/<filename>.md
```

## Where to put the file

1. Run `ls docs/plan/` first; if there is a folder for the same topic, put the file there
2. If not → put it directly at `docs/plan/<name>.md` (single file); **do not create a new folder for a single plan**
3. Create a folder only when several plans on the same topic pile up (name it after the module / topic, not after a single plan)
4. Keep the status in step with the implementation; the agent doing the implementation updates it in the same change (commit / PR): implementation starts → "In progress"; every DoD item checked → "Done", and move the file to `docs/implementation/completed-plans/`
5. To judge whether a plan is still live, check the actual code and git log, not just the status field

## Standard structure

```markdown
# Feature name

**Created**: YYYY-MM-DD
**Requirement source**: [description]
**Status**: Draft | Pending confirmation | Ready to implement | In progress | Done

---

## ⚠️ Key rule reminders (read before implementing)
[filled in by /validate-plan]

## Background
[current state, problem, expectation]

## Scope
### In scope
### Out of scope

## Decision log
| # | Question | Options and trade-offs | Decision | Status (agreed + date) |

## Technical design
### Tables (columns, types, constraints, indexes)
### Backend API (method, path, request, response, errors, permissions)
### Frontend screens (pages, components, states, desktop / mobile differences)

## Feature point list
F1 … Fn (each endpoint and each screen action counts as one feature point)

## Implementation steps
Each step says "can run in parallel" or "depends on <step>"
### Phase 1: Backend
### Phase 2: Frontend
### Phase 3: Verification

## Test cases
T1 … Tn (each F maps to at least one T)

## Acceptance criteria (DoD)
- [ ] Each item must be verifiable by actually using it or by running a command

## References
### Project files (existing)
### New files (this implementation)
### Rule documents (must read)
```

## Writing requirements

- **Granularity**: each step is small enough to "finish and verify within half a day"
- **Each step says whether it can run in parallel**: write "can run in parallel" or "depends on <step>"; decide using "What can run in parallel" in [parallel-work.md](../docs/shared/parallel-work.md), and when it can't be split cleanly, write the dependency
- **Every step has a way to verify it**: endpoints get a curl example + expected response + logs to check + SQL to confirm the result; screens get steps + expected result
- ❌ The verification section only says "start the dev server and verify" or "test it" — it must list each case T1..Tn
- **Research and lock in every decision during planning**; ❌ do not leave "confirm during implementation" or "pick A or B depending on the situation"
- Write items the user already agreed to as "agreed + date + scope"; do not write "needs approval" for them
- **State clearly what is in and out of scope**, to avoid scope creep
- **Functions come with a signature**: for every function / hook / component the plan mentions, write the parameters and return type
- **SQL / column names must match**: when you reference existing tables, check the actual schema first (migration or DB)
- **Use human-readable data**: test cases use real order numbers, customer names, etc., not just UUIDs
- When "following module X", copy only what is clearly needed; do not copy all its fields / state machine wholesale
- **New screens**: the first frontend task is "make at least 3 mockups → the user picks one" (the plan document records how many were made, which was picked, and the date), the last task is deleting the mockups
- **File line counts**: first measure the line count and function lengths of files you will change; list every file over the limit in one file-split section
- Plan documents are not subject to file line limits
