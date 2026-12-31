# Overnight runs: hand off before bed, read only "waiting on you" in the morning

> Origin: Poteto's pstack [07-overnight](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/docs/guide/07-overnight.md) (a checkable finish condition, verify every step against the real result, keep a decision log, audit decisions in the morning) and [autonomous-run](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/skills/poteto-mode/playbooks/autonomous-run.md), plus [noodle](https://github.com/poteto/noodle) (backlog → one worktree per task → verify → merge).
> What differs from noodle: permission prompts are not skipped (its sample config runs Claude with `--dangerously-skip-permissions`), and one-way doors always stay with a person.

## Before bed

1. Write tasks in [todos.md](../../../todos.md): one per line, with "done when" on the indented next line, plus a `Verify: <command>` line when it can be a command (the script runs it at the end, and the task is not done if it fails; "until morning" is not a finish condition). One task = one small change that can be verified on its own; if requirements are unclear the agent stops and asks, and you see it in the morning
2. The first time, run `node scripts/overnight.mjs --dry-run` to see which tasks will run
3. `node scripts/overnight.mjs --until 07:00` (the computer must not sleep; to start at a fixed time, run the same command from Windows Task Scheduler or cron)

Before the first run:
- The Claude Code CLI is logged in (if `claude` is not found, set its path with `CLAUDE_BIN`); git hooks are enabled (`git config core.hooksPath scripts/git-hooks`)
- `checkCommand` is set in `.claude/trust.json`; for Node projects set an install command in `overnight.setupCommand` (e.g. `pnpm install --frozen-lockfile`). Without it the worktree has no `node_modules`, the checks can't run, and at L2 and above even commits are blocked
- L2 and above: `gh` or `glab` is logged in (pushing branches, opening PRs)

## What happens overnight

| Step | How |
|---|---|
| Isolation | Each task gets a worktree (`<project>.overnight/<id>`) and a branch `agent/<id>-<hash>` starting from the remote main (unpushed commits are not included, and the run warns about them at the start; without a remote, the local one); your current working directory is not touched |
| Work | `claude -p --permission-mode auto` (model: `overnight.model`, sonnet by default). Nobody can approve, so "ask" acts as a block; 🛡️ one-way doors blocked by the guard hook are recorded in `.git/trust-ledger.jsonl` automatically, and refused tool calls go into the report too, without relying on the agent to remember |
| Working rules | Each step makes the smallest change the evidence supports and is verified against the real result; reversible work is finished, not parked, and only irreversible actions, preference or product calls, and real dead ends are left for you; the finish condition is never relaxed to declare victory; the reply includes a "decision log" |
| Checks | The script runs `checkCommand` and the task's `Verify:` command itself instead of trusting the agent's "it passes" |
| Review | A separate read-only [reviewer](../../agents/reviewer.md) reads the diff with a different model (`overnight.reviewModel`, opus by default) so it does not share the author's blind spots; first line PASS / FAIL, and anything else does not count as a pass |
| Wrap-up | Checks or the finish condition failed, or no reviewer PASS → the branch stays local for you; strict / L1 → the branch stays local; L2 → push the branch and open a PR; L3 / full auto → merge under the L3 rules in [trust-ladder.md](trust-ladder.md) (otherwise the PR stays open) |
| Combined check | At the end, the branches and PRs left from this run that passed on their own (including GitLab MRs with auto-merge armed and GitHub PRs still in the merge queue, not yet on main) are merged onto the latest main (in a throwaway worktree; no branch is touched), and `checkCommand` plus each task's `Verify:` command run once more. Every task starts from main and can't see the others' changes, so passing alone does not mean working together (e.g. A renames a function while B adds code that calls the old name); a failure or conflict goes under "waiting on you", naming the task after which it starts to fail, or saying main itself fails. Past `--until` this check still runs once, but it no longer looks for which task |
| Stopping | The `--until` time is reached, `overnight.maxTasks` tasks are done, or `overnight.maxFailures` failures in a row (checks failed, no PASS, error); a single task is stopped after `overnight.taskMinutes` minutes |

Finished tasks are not run again (the ledger records them); tasks that errored or were interrupted run again next time; to redo a finished task, reword it.

## In the morning

`node scripts/overnight.mjs report` (also printed when the run ends and saved to `.git/overnight/<id>.md`):

1. **Read "waiting on you" first**: blocked one-way doors (the full command and reason), the agent's questions (with its pick and the risk), PRs that need your review, branches whose checks failed, branches that only break together, claude failures
2. Each task's "decision log": audit the non-obvious decisions instead of re-reading the whole run
3. Review the PRs and branches, merge or ask for changes; spot-check what L3 already merged under "daily sampling" (`node scripts/trust.mjs sample`)
4. Tick the tasks you checked in todos.md

## Limits

- Claude Code only; Cursor is not supported yet
- One task at a time; the report is local only (`.git/overnight/`), with no push notification
- Cost is about two sessions per task (work + review, the review on opus by default); start small with `--max-tasks 1`
- Command matching is best-effort (see [ai-agent-security.md](ai-agent-security.md)): nobody is watching overnight, so build up evidence under [trust-ladder.md](trust-ladder.md) before L3 / full auto
