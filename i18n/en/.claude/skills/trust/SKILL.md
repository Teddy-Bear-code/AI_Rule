---
name: trust
description: View or switch the trust mode (strict / trust ladder / full auto). Usage: /trust, /trust strict, /trust ladder, /trust auto, /trust up, /trust down, /trust sample (spot-check agent commits / merges), /trust open (time-limited wide open), /trust close, /trust log. Only the user may run this command.
disable-model-invocation: true
---

# /trust: trust mode

See [trust-ladder.md](../../docs/shared/trust-ladder.md). The argument the user typed is `$ARGUMENTS`.

## Steps

1. No argument, or the argument is `status`: run `node scripts/trust.mjs` and explain in plain words the current mode, what is allowed without asking, the evidence, and the suggestion
2. The argument is `strict`, `ladder`, `auto`, `up` or `down`:
   - Run `node scripts/trust.mjs <argument>` (don't add `--yes` yourself)
   - Claude Code shows a confirmation: this is the user's own command; state plainly what it switches to
   - Cursor blocks it: ask the user to run the same command in their own terminal; don't rewrite the command to get around it
   - When prerequisites are listed: explain each ❌ and ❓ and how to fix it, then stop and wait for the user to decide; only after the user has read them and clearly says to switch, run the same command with `--yes` (Claude Code confirms again; in Cursor, ask the user to run it)
3. After a successful switch, remind the user of the tool's own permission mode, per the output (Claude Code's auto mode, Cursor's Run Everything)
4. The argument is `sample`: run `node scripts/trust.mjs sample` and explain for each item how to use it as a user would (which screen, which API); ask the user to record the result in their own terminal with `node scripts/trust.mjs sampled <sha or pr7> OK|BAD [note]` (an OK recorded by an agent is not evidence)
5. The argument is `open`: don't run it yourself (only the user can open it); ask the user to run `node scripts/trust.mjs open [hours]` in their own terminal, and explain what is done directly and what still asks; `close` and `log` can be run directly
6. Any other argument: explain the available arguments; don't guess

## Never

- Edit `.claude/trust.json` yourself
- Switch modes without the user's command this time; add `--yes` before the user has read the prerequisites and clearly said to switch
- Get around the confirmation another way (e.g. write it into a script first and run that)
