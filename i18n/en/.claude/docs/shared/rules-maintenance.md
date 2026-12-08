# Rules Maintenance (Context Engineering)

> Read this before changing `CLAUDE.md`, `.claude/rules/`, or `.claude/docs/`.

## Terms

| Term | Meaning | In this project |
|---|---|---|
| Rules files | General name for AI rule files | All rule files in this project |
| Project Rules | Cursor's official name | `.cursor/rules/*.mdc` |
| Memory (Project memory) | Claude Code puts `CLAUDE.md` under memory | `CLAUDE.md`, `.claude/rules/` |
| AGENTS.md | A common cross-tool format (Codex, Cursor, and others can read it) | `AGENTS.md` |
| Context Engineering | Designing which information, rules, and examples the AI sees each time it works, so it gets things right consistently | Layering, `paths`, reading docs on demand |
| AI Guardrails | Using code to block AI mistakes | `.claude/hooks/`, `ask` / `deny` in `settings.json` |
| Policy as Code | Writing rules as automatically checkable code (lint, check) | Mark the rule with `🛡️ enforced by <check>` |
| Single Source of Truth | Rules are maintained in one place and synced everywhere else automatically | `.claude/` → `sync-cursor-rules.mjs` → `.cursor/` |

## Where new rules go

```
Must every conversation know it? (forbidden items, top principles, project facts)
├─ Yes → CLAUDE.md (≤200 lines)
└─ No → Only needed when touching certain files?
         ├─ Yes → .claude/rules/<area>.md, scoped with paths
         └─ No → Needed on all platforms, but very short?
                  ├─ Yes → .claude/rules/shared.md
                  └─ No (examples, reasons, checklists) → .claude/docs/<area>/, linked from rules
```

- **If code can block it, use code**: hook, lint, check script > text rule. Once it's blocked, the rule keeps only one line: "🛡️ enforced by X". Problems you can spot in the code from the text alone go into the commit-time check ([code-checks.md](code-checks.md))
- rules contain only MUST / MUST NOT and 1–2 lines of wrong examples; full examples go in docs
- When adding a rule "requested by the user", include the date and cause (e.g. "2026-11-20 requested by the user: …"), so you know why later

## How to write

- One rule, one thing, written as a sentence you can judge right or wrong ("amounts are strings" ✅, "watch amount precision" ❌)
- When writing a wrong example, also write the correct approach
- Don't write rules that can't be done or that nobody enforces; **a rule that's written but not enforced is worse than no rule** (it erodes trust in the other rules)
- When a tool doesn't exist yet, mark it "created in Phase N"; if its name differs once created, go back and fix it
- When rules contradict each other, don't pick one yourself; tell the user to decide

## Adding a rule / guide

1. Core rule: `.claude/rules/<name>.md`, with `description` in the frontmatter (and `paths` when needed)
2. Detailed guide: `.claude/docs/<area>/<name>.md`; the first line `# Title` becomes the Cursor description
3. Add an entry in `CLAUDE.md` under "Must-Read for High-Risk Features" or "Rule File Guide"
4. Run `node scripts/sync-cursor-rules.mjs`
5. Put rule docs in their own `docs(rules)` commit

## Rules that don't apply and placeholders left to fill in

- A whole file you don't need (different tech stack, e.g. no NestJS → delete `gotchas/nestjs.md`) → delete it; syncing removes the generated `.cursor/` file too
- The file stays, but this project decides not to adopt a section or a placeholder → rewrite it as "Not adopted: <reason> (YYYY-MM-DD, user's decision)"; don't leave the placeholder or silently delete the section, so you can later tell "forgot to do it" from "decided not to"
- After applying the template, or filling in a batch of placeholders: it counts as done only when `node scripts/sync-cursor-rules.mjs --check --strict` passes (🛡️ fails while a placeholder is left, `checkCommand` is not set, or git hooks are not enabled); don't go by the AI reporting "done"

## When to write a skill

- The user walks you through the same procedure by hand a second time → after doing it, propose turning it into a skill (🛡️ the feedback-reminder hook reminds you); create it only after the user agrees
- Steps with a definite answer (listing commits, bumping the version, running tests) go into `scripts/` first; the skill only says "when to use it, in what order, how to read the results"
- Write it from conversations where it was actually done, not from scratch; after writing it, use it once to confirm it can be followed
- Shared with the team: `.claude/skills/<name>/SKILL.md` (Cursor 2.4+ reads it too); just for yourself: `~/.claude/skills/`

## Sync table (if you change A, also update B)

| What changed | Also update | How it's ensured |
|---|---|---|
| `CLAUDE.md`, `.claude/rules\|docs/**` | `.cursor/rules/` (skills: Cursor reads `.claude/skills/` directly, no sync needed) | 🛡️ Claude: the PostToolUse hook syncs automatically; Cursor / manual: the pre-commit hook runs `--check` and blocks |
| Edited a `.mdc` directly in Cursor | Move the change back to the source in `.claude/`, then sync with `--force` | 🛡️ Sync compares hashes; if it detects a manual edit, it doesn't overwrite and warns |
| Added / deleted / renamed a rule or doc | `CLAUDE.md` "Must-Read for High-Risk Features" and "Rule File Guide", the gotchas index, links that reference it | Manual; check links during the doc health check |
| Added / renamed a directory | `paths` of the matching rules, `CLAUDE.md` Project Overview | Manual |
| `package.json` scripts | `CLAUDE.md` Essential Commands, the verification table in `shared.md`, commands in docs | Manual (grep `pnpm <script-name>`) |
| API of a shared component / hook / util | Rule files that reference it (same commit) | Manual |
| Lint rules, check scripts, hooks | "🛡️ enforced by X" next to the rule, `.claude/README.md`, `AGENTS.md` | Manual |
| Adding / changing how the app is started or driven | Launch, Drive and the feature map in `.claude/skills/verify-app/SKILL.md` | Manual; an outdated map means verification misses things |
| `protectedPaths` in `.claude/trust.json` | `.github/CODEOWNERS` | Manual |
| controller / DTO | Generated OpenAPI and frontend types | `pnpm gen:api` ([FILL IN: if there's a drift check, write "🛡️ enforced by X"]) |
| Environment variables | `.env.example` (backend and frontend each) | Manual |
| migration | Schema docs, DB verification assertions | Manual |
| The shared rules template was updated | Projects that already applied the template (the updater changes `.claude/TEMPLATE_VERSION`) | Run by hand; `node install.mjs <project> --update` from the template repo does a three-way merge (conflicts go to `.template-update/`; resolve them, then `--continue`); compare with the CHANGELOG |

- Items marked "Manual" are checked together with the "Orphans" aspect of the Code Review in the pre-commit steps (files, commands, components the rules mention but that no longer exist)
- Manual items that could become automated checks go on the to-do list; once done, change "How it's ensured" to 🛡️

## File size and splitting (MANDATORY)

### Limits

| File | Limit | Basis |
|---|---|---|
| `CLAUDE.md` | 200 lines | Claude Code official recommendation |
| Total loaded in every conversation (`CLAUDE.md` + rules without `paths`) | 300 lines | This template's convention (the official docs only say a large total triggers a warning, with no number) |
| Each `.claude/rules/**/*.md` | 200 lines | This template's convention (Cursor's official limit is 500 lines) |
| Each `.claude/docs/**/*.md` | 300 lines | This template's convention |
| Each `.claude/docs/gotchas/*.md` | 150 lines | This template's convention: gotcha records only grow, so split early |

🛡️ enforced by `node scripts/sync-cursor-rules.mjs --check` (also checks control characters); the limits are in `LIMITS` at the top of the script and can be adjusted per project.

### Why limit

- Claude Code official: "target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence." When an on-demand rule file exceeds the size limit, "Claude receives only the start of it" ([memory](https://code.claude.com/docs/en/memory))
- Cursor official: keep each rule under 500 lines; split large ones into multiple composable rules ([rules](https://cursor.com/docs/rules))
- Research: the more instructions given at once, the lower the compliance, with a bias toward earlier instructions ([IFScale, arXiv:2507.11538](https://arxiv.org/abs/2507.11538)); information in the middle of long content is the most easily ignored ([Lost in the Middle, arXiv:2307.03172](https://arxiv.org/abs/2307.03172))
- Real case: one project's single gotchas.md grew to 272 lines mixing 10 topics; one line contained a NUL control character, grep treated the whole file as binary, and none of the 28 gotchas could be found by search

### How to split effectively

The goal is **less content loaded at the same time**, not more files:

- ✅ Split rules by platform / directory, **each with its own `paths`**
- ✅ Move examples, reasons, and checklists to `docs/`; rules keep one line + a link
- ✅ Split docs by topic; each one's opening `description` (or first heading) states clearly what it covers, and Cursor uses it to decide whether to read it
- ❌ Splitting `CLAUDE.md` with `@import`: the official docs say imported files are loaded along with it, so context isn't reduced
- ❌ Splitting into multiple rules without `paths`: they're still all loaded every time
- Delete before splitting: outdated, duplicate, and never-enforced rules (see "Doc health check" below)
- After splitting, update the entry points (`CLAUDE.md` guide, links in rules) and run sync

## Update rules after a gotcha (error feedback process)

> Goal: never hit the same pitfall twice. If you only fix it without recording it, you'll hit it again next time in a new session, on another computer, or in Cursor.

### 1. When to record (any one applies)

| Case | Example |
|---|---|
| It took more than one attempt to find the cause | The build reported no error but produced no output; three rounds of digging found it was the tsBuildInfo location |
| The cause isn't intuitive and can't be seen from the code | On Windows, `pkill` reports no error but doesn't stop the process |
| The rule was missing, wrong, or out of date | The command a rule mentions was renamed; following the rule fails outright |
| The user corrected the approach | "Don't use `git add .`", "I said before that mockups don't go into version control" |
| Already recorded but hit again | It's in gotchas, but wasn't read this time |
| The user hand-carries data for the AI | "Here's the server log from just now", when the AI could read the log file itself (🛡️ the feedback-reminder hook reminds you) |

**No need to record**: typos, obvious mistakes fixed on the first try, one-off situations only relevant to this task.

### 2. Where to record

```
What kind of pitfall is it?
├─ Odd behavior of a tool / framework / environment (not a problem with the AI's approach)
│    → the matching topic file in .claude/docs/gotchas/ (write it directly, mention it in the report; format in gotchas/README.md)
├─ Wrong AI approach, missing rule
│    → add a MUST / MUST NOT to the matching .claude/rules/<area>.md
│      (show the proposed text to the user first; write it after they agree)
├─ The rule itself is wrong or outdated
│    → change that rule (don't add a contradicting one); tell the user first
├─ A guardrail hook missed a dangerous command, or falsely blocked an ordinary one
│    → per section 7 of ai-agent-security.md, propose adding it to .claude/hooks/project-rules.json (change only after the user agrees)
├─ Right or wrong can be judged by code (lint, check script, hook)
│    → propose adding a check; once added, the rule keeps only one line: "🛡️ enforced by <check>"
└─ The user hand-carries data (pastes logs, screenshots, query results)
     → propose a way for the AI to get it itself (write logs to a file, a command or script to read them); change it only after the user agrees
```

**Already recorded but hit again** → the location isn't visible enough; move it up one level:
`docs/` → `rules/` (auto-loaded with `paths`) → `CLAUDE.md` → automated check.

### 3. How to write

- First search for the same or a similar record; if there is one, update it instead of adding a duplicate
- gotchas use a fixed format: title → date → symptom → cause → fix → how to tell → prevention (see [gotchas/README.md](../gotchas/README.md))
- Write rule text as sentences you can judge right or wrong, with date and cause (e.g. "2026-11-23 cause: …")
- Record it in a file in the repo; ❌ not only in the AI's personal memory (Cursor, other computers, and other people can't see it)
- When done, run `node scripts/sync-cursor-rules.mjs`

### 4. Report

After fixing the problem, the report includes: symptom, cause, how it was fixed, **which file it was recorded in** (or why it didn't need recording).

## Doc health check (every six months, or after a major overhaul)

The point isn't whether the text reads smoothly, but **whether the rules are still true**:

- [ ] Check CLAUDE.md Essential Commands against `package.json` scripts
- [ ] Files, functions, components, and commands the rules mention still exist (grep)
- [ ] Every MUST / FORBIDDEN is actually followed in the code; delete never-enforced ones or rewrite them to describe reality
- [ ] `node scripts/sync-cursor-rules.mjs --check` passes (including file size and control character checks)
- [ ] For files close to the limit (over 80%), plan how to split them
- [ ] Delete gotchas that can no longer happen (package upgraded, code removed)
- [ ] List rules that could become automated checks as to-dos
