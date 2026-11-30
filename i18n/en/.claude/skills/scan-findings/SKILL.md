---
name: scan-findings
description: Scan in the background for one kind of problem, give "file:line" and a reason for each finding, append them to docs/agent-findings.md, and change no code. Usage: /scan-findings <scope> <what to look for>, e.g. /scan-findings src/ useEffect dependency arrays
---

# /scan-findings: record only, change nothing

> Part of the trust ladder's "daily sampling" (see [trust-ladder.md](../../docs/shared/trust-ladder.md)): a background agent scans widely, the human only reads the results and decides what to fix; when the same kind of problem keeps showing up, turn it into a check.

The argument the user typed is `$ARGUMENTS` (scope + what to look for). Scope or problem missing → ask first; don't guess.

## Steps

1. Use only read tools (Read, Grep, Glob) on the files in scope; run no command that changes files
2. For each finding, record: `file:line`, the problem, the reason (why it is a problem, when it goes wrong), confidence (high / medium / low), and a suggested fix (in words only)
3. Not sure it is a problem → set confidence to "low" and say what is unclear; don't pad the list. Found nothing → still record "no findings"
4. Append to `docs/agent-findings.md` (create it if missing, first line `# Agent findings`), headed with today's date:

```markdown
## 2026-11-30 src/: useEffect dependency arrays

- [ ] `src/a.tsx:4` (confidence: high) the dependency array is empty but the effect reads the `id` prop: data is not refetched when id changes. Suggestion: add `id` to the dependency array
```

5. Reply with: how many findings, how many at each confidence, and where they were written

## Never

- Change any file other than `docs/agent-findings.md`, even an obvious bug (record it as a finding)
- Delete or rewrite earlier findings (append only)
- Commit or push

## Running in the background

Claude Code: allow only the read tools and the findings file, and the agent is refused even if it tries to fix code (tested 2026-11-30: asked to "fix it while you're at it", the write to src was refused and the code did not change):

```bash
claude -p "/scan-findings src/ useEffect dependency arrays" --allowedTools "Read" "Grep" "Glob" "Edit(docs/agent-findings.md)" "Write(docs/agent-findings.md)"
```

- Schedule it once a day (cron, Windows Task Scheduler); don't run it in the same working directory at the same time as an agent that changes code
- Cursor: type `/scan-findings` in the chat; limiting writes to one file has not been tested there, so check with `git status` afterwards that only the findings file changed

## Reading the results (the user)

- Mark each item: `[x]` fixed, `[-]` won't fix or false positive (give the reason after it)
- The same kind of problem shows up several times → turn it into a check (lint, types, tests) instead of fixing them one by one (CLAUDE.md "Gotcha Feedback")
