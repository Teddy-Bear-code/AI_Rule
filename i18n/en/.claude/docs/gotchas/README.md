---
description: Gotcha index: find the file by topic, the entry format, and the split rules
---

# Gotchas (Index)

Record only problems that **actually happened** and took time to find the cause of — not theoretical warnings.
When you hit a strange build / runtime problem, **find the topic in the table below first and read only that file**.

## Topic index

| File | Covers |
|---|---|
| [windows.md](windows.md) | Windows / Git Bash: processes that won't stop, heredoc, control characters, path conversion, file locks, line endings, PowerShell encoding, non-ASCII paths, Gradle, os.replace, pythonw, removing worktrees |
| [javascript-typescript.md](javascript-typescript.md) | JS / TS / build: `$$` in `String.replace`, dates, tsBuildInfo, esbuild, `\b` next to Chinese text, monorepo resolution |
| [nestjs.md](nestjs.md) | NestJS / class-validator / Swagger |
| [postgresql.md](postgresql.md) | PostgreSQL: bigint, string comparison, function overload, snake_case |
| [frontend.md](frontend.md) | React / Radix / React Hook Form / TanStack Query / i18n |
| [deploy-and-scripts.md](deploy-and-scripts.md) | Deploy, shell scripts, config rollback, concurrency and releasing resources, build artifacts, `.gitignore` rules, CI checks that run empty, chaining git commands, dependencies for cloud agents, AI attribution added by squash merges, Git LFS hooks |

A new topic that does not fit any file above → create a new file (name it in English kebab-case) and **add a row to this table**.

## Adding an entry (MANDATORY: record a gotcha after you fix it)

1. First grep for keywords (error message, package name); if a similar entry exists, **update that entry** instead of adding a duplicate
2. Put it in the matching topic file, using the format below
3. "Wrong AI approach / missing rule" does not go here; change `.claude/rules/` instead (see "Update rules after a gotcha" in [rules-maintenance.md](../shared/rules-maintenance.md))
4. Already recorded here but hit again → promote it to `rules/` (auto-loaded via `paths`) or turn it into a code check
5. After writing, run `node scripts/sync-cursor-rules.mjs`

```markdown
### <One-line title: what breaks under what condition>

- **Date**: YYYY-MM-DD
- **Symptom**: what you saw (exact error message, screen behavior)
- **Cause**: the real cause
- **Fix**: how to fix it
- **How to tell**: how to quickly confirm next time that it is the same problem
- **Prevention**: which rule it was written into / which check was added (write "none" if none)
```

## Split rules

- Each topic file **≤150 lines** (🛡️ enforced by `node scripts/sync-cursor-rules.mjs --check`)
- When a file goes over, split it by subtopic (e.g. `postgresql.md` → `postgresql-migration.md`, `postgresql-query.md`) and update the index above
- Before splitting, delete first: gotchas that can no longer happen (e.g. package upgraded, code removed); explain why in the commit
- The `description` at the top of each file must list the keywords it covers; Cursor uses it to decide whether to read the file
- ❌ Do not paste actual control characters (`\0`, `\x1b`) into entries; describe them in words. grep treats a file containing control characters as binary, so nothing in it can be found
