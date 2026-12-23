# .claude/ — AI development rules (authoritative source)

Claude Code and Cursor share the same rule set. **Edit only here (and the root `CLAUDE.md`)**, then sync to `.cursor/`.

## Directory

```
.claude/
├── settings.json          # registers hooks, dangerous commands that need confirmation, secret files that must not be read
├── trust.json             # trust mode (strict / ladder / auto); only the user can switch it: node scripts/trust.mjs
├── TEMPLATE_VERSION       # template version applied (install.mjs --update uses it to find the old template)
├── hooks/
│   ├── check-remote-on-start.mjs       # SessionStart: runs git fetch automatically; if local is behind the remote, tells the AI to stop and report first
│   ├── block-inline-secrets.mjs        # PreToolUse: blocks commands that put passwords / tokens on the command line
│   ├── feedback-reminder.mjs           # UserPromptSubmit: when the user repeats a correction or pastes an error log, reminds the AI to propose a programmatic fix; when the user walks it through the same procedure again, reminds it to propose a skill
│   ├── guard-dangerous-commands.mjs    # PreToolUse: asks first for dangerous commands (including PowerShell), destructive SQL, write SQL via MCP, messages to others, changes to the guardrails, and commands whose content can't be read (Cursor blocks); relaxes commit / push by trust mode
│   ├── project-rules.json              # this project's own guardrail rules (read by the hooks; kept when the template is upgraded)
│   ├── require-dev-proc.mjs            # PreToolUse: blocks dev servers started in the background without scripts/dev-proc.mjs and says to use dev-proc (so only what you started gets stopped)
│   ├── require-code-review.mjs         # PostToolUse + Stop: runs checkCommand after code changes; if the 6-aspect Code Review is missing, asks for the review before finishing
│   └── sync-cursor-rules-on-edit.mjs   # PostToolUse: syncs to .cursor/ automatically after editing CLAUDE.md / .claude/
├── rules/                 # core rules (short; only MUST / MUST NOT)
│   ├── shared.md          # all platforms (no paths → always loaded)
│   ├── backend.md         # paths: backend/**
│   ├── database.md        # paths: migration, SQL
│   ├── frontend.md        # paths: frontend/**, mobile/** (shared frontend)
│   ├── mobile.md          # paths: mobile/** (mobile PWA only)
│   ├── mobile-native.md   # paths: ios/**, android/**, app config (native apps only)
│   ├── python.md          # paths: **/*.py, packaging config (Python scripts, desktop tools)
│   └── plan-docs.md       # paths: docs/plan/**
├── docs/                  # detailed guides (examples, reasons, checklists; read on demand, not loaded automatically)
│   ├── backend/   api-conventions, audit-log, migration, dev-server-testing, file-handling, web-security, points-and-rewards
│   ├── frontend/  forms-and-input, ui-mockups
│   ├── mobile/    pwa, native-release
│   ├── python/    packaging
│   ├── shared/    money-and-time, idempotency-and-locking, pre-commit-review, commit-split, rules-maintenance, ai-agent-security, observability, trust-ladder, overnight, parallel-work
│   └── gotchas/   pitfalls we've hit: README (index) + one file per topic (windows, javascript-typescript, nestjs, postgresql, frontend, deploy-and-scripts)
├── agents/
│   └── reviewer.md        # independent reviewer (read-only): reviews before commits, PRs and merges; an L3 merge needs its PASS
└── skills/
    ├── validate-plan/     # /validate-plan <plan file>
    ├── verify-app/        # starts the app, drives it, collects evidence (a skeleton: done only once every placeholder is filled in)
    ├── trust/             # /trust: view or switch the trust mode (only the user runs it), /trust sample to spot-check, /trust open for time-limited wide open
    └── scan-findings/     # /scan-findings: background scan, findings are only appended to the findings file, no code changes
```

## Loading

| File | Claude Code | Cursor (after sync) |
|---|---|---|
| `CLAUDE.md` | Loaded automatically in every conversation | `00-project-overview.mdc` (Always) |
| `rules/*.md` without `paths` | Loaded automatically in every conversation | Always |
| `rules/*.md` with `paths` | Loaded only when reading / editing matching files | Attached automatically via `globs` |
| `docs/**` | Not loaded automatically; read only when linked from a rule | Agent reads on demand based on description |

## Design Principles

- **rules/ is short**: only hard rules and 1–2 line bad examples, to keep context load low
- **docs/ is detailed**: full examples, reasons, checklists; read only when needed
- **Accurate**: rules must match the actual code. Mark tools that don't exist yet; if the name differs once built, go back and fix it
- **If code can enforce it, enforce it with code** (hooks, lint, check scripts), and mark the rule with `🛡️ enforced by <check>`
- **Hooks are written in Node**: no dependency on bash / jq, so they also run on Windows

## Update Process

1. Edit `CLAUDE.md`, `.claude/rules/`, or `.claude/docs/`
2. Sync to `.cursor/`: edits made with Claude Code are synced automatically by a hook; edits made with Cursor or by hand need you to run `node scripts/sync-cursor-rules.mjs`
   - Claude Code treats `.claude/` as a sensitive directory: editing it shows a confirmation prompt, and the write and sync happen only after you approve; in non-interactive mode (`claude -p`) the edit is rejected outright
3. Put the changes to `.claude/`, `CLAUDE.md`, and `.cursor/` in the same `docs(rules)` commit (the pre-commit hook runs `--check` as a gate)

Full "if you change A, also update B" table: "Sync table" in [docs/shared/rules-maintenance.md](docs/shared/rules-maintenance.md)

How to decide whether to add a rule, and the health-check process: [docs/shared/rules-maintenance.md](docs/shared/rules-maintenance.md)
