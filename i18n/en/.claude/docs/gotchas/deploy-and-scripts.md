---
description: Deploy and script gotchas: set -e swallows error messages, CLI usage changed but docs not updated, auto-rollback does not roll back config, resources released on connection close, rate limiting vs idempotent resends, systemd MemoryHigh without swap, build reuses old artifacts, artifacts in git history, a .gitignore rule without a leading slash ignoring deeper folders, CI checks that run empty, git runs even though the step before failed, cloud agents without node_modules
---

# Deploy and Script Gotchas

> Entry format: see [README.md](README.md). File limit: 150 lines.

### Under `set -e`, a failing `VAR="$(cmd)"` exits immediately

- **Symptom**: the script aborts without printing the expected error message
- **Cause**: when command substitution fails, `set -e` exits immediately, so the following `[ -n "$VAR" ] || fail "…"` never runs
- **Fix**: put `VAR="$(cmd)" || fail "…"` on the same line

### CLI usage changed, but the commands in the docs did not

- **Symptom**: following the docs gets rejected by the script
- **Fix**: when you change the arguments of `scripts/*.mjs`, grep for `pnpm <command-name>` and update the rule files and docs together

### Auto-rollback rolls back the code but not the config

- **Symptom**: the new version has a problem and rolls back, but the previous version won't start either; misdiagnosed as a database or permission problem
- **Cause**: the previous version's code runs under the new version's config (systemd unit, environment variables)
- **Fix**: back up config files before overwriting them; roll back the config together with the code

### Slots / budget released on connection `close`

- **Symptom**: at peak load the gate lets even more requests in, and memory blows up
- **Cause**: the proxy in front (CDN / load balancer) times out and cuts the connection first, while the server is still processing
- **Fix**: release when processing actually finishes (e.g. rxjs `finalize`); if the client disconnected while queued for a slot → check `req.destroyed` right after getting the slot

### Rate limiting blocks idempotent resends

- **Symptom**: the first request actually succeeded, but the frontend resend gets 429, and the user never gets the result
- **Cause**: the guard runs before the interceptor, so every resend uses up one unit of rate-limit quota
- **Fix**: design idempotency together with rate limiting (e.g. resends with the same idempotency key do not count toward the limit)

### Setting systemd `MemoryHigh` on a machine without swap

- **Symptom**: the service is half-dead and never gets restarted
- **Cause**: above `MemoryHigh` the kernel reclaims aggressively, but without swap Node's anonymous memory cannot be reclaimed, and it never reaches `MemoryMax`
- **Fix**: set only `MemoryMax`

### Script config does not prefer `process.env`

- **Symptom**: on the server, a migration ran against a different database
- **Cause**: the server has no `.env`; config comes from environment variables, but the script only reads `.env`
- **Fix**: for scripts that run on the server, always prefer `process.env`; use `.env` only as local defaults

### Build script reuses old artifacts

- **Symptom**: the installer contains an old version
- **Cause**: the script skips the build when it sees files already in `dist/`
- **Fix**: rebuild every time, or compare version numbers. ❌ Do not decide whether to build based on "the file exists"

### Build artifacts ended up in git history

- **Symptom**: clone is slow, `.git` is several hundred MB
- **Cause**: there was no `.gitignore` before the first commit, so exe files, `dist/`, and `__pycache__/` were committed; untracking them later does not make the history smaller
- **Fix**: set up `.gitignore` before the first commit; anything already committed can only be removed by rewriting history (everyone has to re-clone); 🛡️ common artifacts are blocked by the commit check in [code-checks.md](../shared/code-checks.md)

### A `.gitignore` folder rule without a leading slash also ignores same-named folders deeper down

- **Symptom**: the build is missing files after cloning on another machine; `git status` doesn't show it (the files are ignored, not untracked)
- **Cause**: `ios/` ignores every folder named `ios` at any depth (e.g. the source of a native module in `modules/<module>/ios/`), not only the one at the root
- **Fix**: to ignore only one level, add a leading slash (`/ios/` in `apps/mobile/.gitignore` ignores only `apps/mobile/ios/`)
- **How to tell**: `git check-ignore -v <file>` shows which rule ignores it; `git ls-files --others --ignored --exclude-standard <dir>` lists the ignored files

### The CI step's name says it checks something, but it doesn't

- **Symptom**: you assumed CI would block it, and only found out when something broke that the step had always run empty
- **Cause**: the directory or file path being checked is mistyped or does not exist, and the script passes when it finds nothing
- **Fix**: every CI check needs proof that it fails when something is deliberately broken; scripts must error when a path they reference does not exist

### git runs even though the step before it failed

- **Date**: 2026-12-13 (field report; the second time for this kind of mistake)
- **Symptom**: `git commit -F - <<'EOF' … EOF` was blocked by pre-commit, and the `git push` on the next line still pushed an empty branch; in `node scripts/sync-cursor-rules.mjs | tail -3 && …; git add …` the sync actually failed, and files with conflict markers were added anyway
- **Cause**: commands after `;` or a new line run whether or not the earlier ones succeeded; a pipeline's exit code is the last command's (`tail`), so `&&` never sees the earlier failure
- **Fix**: chain every git write with `&&`; with a pipe, `set -o pipefail` first
- **Prevention**: "Git" in [shared.md](../../rules/shared.md)

### Cloud agents have no `node_modules`, so typecheck, tests and build never ran

- **Date**: 2026-12-17 (field report: every PR from Cursor cloud agents in one project said "not run", all verification was left to CI, and since the generate command could not run, migration snapshots were hand-written as stubs)
- **Symptom**: the PR description says "typecheck / build not run"; pre-commit prints "node_modules missing, skipping checkCommand"
- **Cause**: cloud agents clone afresh every time; Cursor does not stop to ask, and the guard hook used to block every install command
- **Fix**: install dependencies in the cloud environment's setup (Cursor: `install` in `.cursor/environment.json`; Claude Code on the web: the environment's setup script); inside a session you can also run a lockfile-only install directly, `npm ci` or `pnpm install --frozen-lockfile` (the guard hook allows it in Cursor, while Claude Code still asks to confirm; you can add `2>&1 | tail`, prefix `CI=true`, or use pnpm's `--filter` / `-C` / `-r`, while package names or other options such as `--legacy-peer-deps` are still blocked in Cursor. Forms with the options before `install`, such as `pnpm --filter web install --frozen-lockfile`, do not match Claude Code's ask list and follow the permission mode)
- **How to tell**: `ls node_modules` finds nothing; the `trust.mjs check` output says "skipping"
- **Prevention**: git hooks don't enable themselves either → add `prepare` to `package.json` (step 5 of "Quick Start" in the README; `sync-cursor-rules.mjs --check --strict` checks it)

### The local commit-msg hook blocks AI attribution, but `main` still has it after a squash merge

- **Date**: 2026-12-23 (field report: 4 squash commits on the same day all carry `Co-authored-by: Cursor Agent`, with GitHub as the committer)
- **Symptom**: every commit on the branch passed commit-msg, yet the commit on `main` has AI attribution
- **Cause**: GitHub creates the squash commit on its servers, so local git hooks never run; GitHub lists the author of every commit in the PR as `Co-authored-by` (since 2019-12). A cloud agent that commits under its own identity (e.g. the author is `Cursor Agent`) gets listed, even when the messages themselves have no attribution
- **Fix**: on Squash and merge, delete the `Co-authored-by` lines from the message box before confirming; in the cloud environment's setup step, run `git config user.name` / `user.email` with your own identity so the agent is not the commit author (inferred from GitHub's behavior, not tested on a real cloud agent). Do not rewrite history for commits already on `main`
- **How to tell**: after opening the PR, run `git log --format='%an <%ae>' origin/main..HEAD | sort -u` and look for an agent among the authors

### `git lfs install` says `Hook already exists: post-commit`

- **Date**: 2026-12-23 (field report: a project using LFS had to add the hooks itself; reproduced with the template's hooks)
- **Symptom**: with `core.hooksPath` set, `git lfs install` fails, and untracked `pre-push` and `post-checkout` files appear in `scripts/git-hooks/`
- **Cause**: LFS writes its 4 hooks (`pre-push`, `post-checkout`, `post-commit`, `post-merge`) into the folder `core.hooksPath` points to; the template already has a different `post-commit`, so it stops
- **Fix**: add the line `git lfs post-commit "$@"` before `exit 0` in the template's `post-commit`, create the other LFS hooks from what `git lfs update --manual` prints, and commit them together (this changes the guardrails, so the user must agree). After merging, `git lfs install` still reports the same error; on a new machine use `git lfs install --skip-repo`, which sets up the filters without touching the hooks. ❌ Following the hint to run `git lfs update --force`: it overwrites the template's `post-commit`, losing the trust ladder's commit records and the archived reviews
- **How to tell**: `git status --short scripts/git-hooks` shows no untracked files; after pushing, `git lfs pull` in another clone gives images that open
