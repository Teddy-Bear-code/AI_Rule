---
description: Windows / Git Bash gotchas: pkill does nothing, TaskStop does not stop everything, heredoc, control characters turn files binary, MSYS path conversion, directory rename blocked by a lock, CRLF line endings, PowerShell encoding and BOM, non-ASCII paths, EPERM file locks, Gradle daemon, os.replace access denied, pythonw hides missing-console problems, removing a worktree with dependencies installed only half-deletes it
---

# Windows / Git Bash Gotchas

> Entry format: see [README.md](README.md). File limit: 150 lines.

### `pkill` does nothing, TaskStop does not stop everything

- **Symptom**: you think you restarted the service, but tests still show the old behavior; the port stays in use
- **Cause**: on Windows, Git Bash's `pkill -f "node ..."` neither kills the process nor reports an error; the background task stops only the outer `pnpm`, while `nest start --watch` and `dist/main` stay alive
- **Fix**: start with `node scripts/dev-proc.mjs start` and stop with `stop` (it stops the child processes too); if it was not started that way, find the process by port in PowerShell (❌ do not stop `node` by name; it stops other sessions too):
  ```powershell
  Get-NetTCPConnection -LocalPort 3000 -State Listen |
    ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
  ```
- **How to tell**: check the uptime from `/health`; if it is not 0, it is the old process

### Large heredocs are unreliable

- **Symptom**: `unexpected EOF`, or `file xxx.ts` on the written file shows `data` instead of `text`
- **Cause**: large heredocs containing Chinese text and special characters can fail to parse, or write backslash escape sequences as real control characters
- **Fix**: write large files with the Write tool, not a heredoc

### File contains control characters, so grep treats the whole file as binary

- **Date**: 2026-11-23 (happened in a real project's gotchas.md)
- **Symptom**: `grep` only returns `Binary file xxx.md matches` and shows no content; the AI searching the rule files concludes there is no relevant entry
- **Cause**: one line of the file contains a control character such as NUL (ironically, the entry describing "heredoc writes control characters" itself contained a NUL)
- **Fix**: find and remove the control characters: `node -e "..."` checking each line against `/[\x00-\x08\x0b\x0c\x0e-\x1f]/`
- **How to tell**: grep prints `Binary file ... matches`
- **Prevention**: `sync-cursor-rules.mjs` checks `CLAUDE.md` and `.claude/` for control characters, and `--check` blocks them

### Git Bash automatic path conversion

- **Symptom**: the argument `/foo/bar` passed to a program becomes `C:/Program Files/Git/foo/bar`
- **Cause**: MSYS automatically converts arguments and environment variable values that start with `/` into Windows paths
- **Fix**: add `MSYS_NO_PATHCONV=1`; use `pwd -W` when you need a Windows path

### Directory rename blocked by a file lock

- **Symptom**: `mv` / `Rename-Item` returns `Access denied`
- **Cause**: the editor's TypeScript server holds a handle on the directory
- **Fix**: `robocopy 'old' 'new' /E /MOVE`

### Removing a worktree with dependencies installed only half-deletes it

- **Date**: 2026-12-09, 2026-12-10 (field report; one project hit it 5+ times)
- **Symptom**: `git worktree remove` fails with `Directory not empty` or `Filename too long`; the worktree is already unregistered but the folder is half-deleted
- **Cause**: pnpm's `node_modules` holds junctions to workspace packages and paths longer than 260 characters; `git worktree remove` unregisters first and deletes files after, so once it fails the folder can only be removed by hand
- **Fix**: first `git -C <worktree> status --short` to confirm it is clean and `find <worktree> -type l` to confirm every link points inside the worktree, then `cmd /c rmdir /s /q "\\?\<full path>"` (only the `\\?\` prefix handles long paths), then `git worktree prune`
- **How to tell**: the error is `Directory not empty` or `Filename too long`, and `git worktree list` no longer shows the worktree
- **Prevention**: if a link points outside the worktree (e.g. to the main checkout), don't delete; report first. Whether `rmdir /s` or `Remove-Item -Recurse` follows a junction and deletes its target is untested, so the link check can't be skipped

### Line endings (CRLF)

- **Symptom**: after re-cloning on Windows, patches fail to apply and `pnpm install` errors; diffs show whole-file changes
- **Cause**: `core.autocrlf=true` and no `.gitattributes`, so the working tree is converted to CRLF
- **Fix**: add `.gitattributes`:
  ```
  * text=auto eol=lf
  *.patch -text
  *.png binary
  ```

### PowerShell 5.1 encoding: Chinese text garbled, `.env` not read

- **Symptom**: Chinese text read by a script comes out garbled; dotenv cannot read the first variable; a commit subject starts with an invisible character (`git commit -F` reading a message file PowerShell wrote)
- **Cause**: in PowerShell 5.1, `Get-Content` / `Set-Content` default to the system ANSI encoding; UTF-8 files it writes carry a BOM, dotenv treats the BOM as part of the variable name, and git stores it in the commit as is
- **Fix**: add `-Encoding utf8` for both reads and writes; save `.env` as UTF-8 **without a BOM**; write commit message files with `[IO.File]::WriteAllText()` (no BOM by default), or just use `git commit -m` (🛡️ a BOM in the subject is blocked by the commit-msg hook)
- **How to tell**: check in a hex viewer whether the file starts with `EF BB BF`

### Native builds fail on non-ASCII paths

- **Symptom**: Android / native module builds fail, or Node's `fs.cpSync` crashes outright
- **Cause**: some native toolchains cannot handle paths that contain Chinese characters or spaces
- **Fix**: put the project in a path with only letters and digits (e.g. `D:\\dev\\app`)
- **Prevention**: state the path restriction in the README's environment requirements

### Files locked (EPERM), temp files keep piling up

- **Symptom**: `EPERM` when regenerating the ORM client; the temp folder keeps growing
- **Cause**: a dev server that is still running locks the native module (`.dll`), and the failed regeneration leaves temp files behind
- **Fix**: stop the dev server before regenerating; delete leftover temp files with the project's cleanup script

### Gradle build hangs or runs out of memory

- **Symptom**: the Android build runs for a long time and then fails, or the next build keeps hanging
- **Cause**: Gradle and Kotlin daemons stay in the background holding memory and file locks
- **Fix**: raise the memory in `org.gradle.jvmargs` in `gradle.properties`; when it hangs, run `gradlew --stop` first, then kill the leftover Kotlin daemon process

### `os.replace` gives "Access is denied" while the file is being read

- **Symptom**: atomic writes (write a temp file, then `os.replace`) sometimes fail with `PermissionError [WinError 5]`
- **Cause**: on Windows, the target can't be replaced while something else still has it open (e.g. another request reading it)
- **Fix**: a failed write must be retried or keep the old file, not end the program as a bug; close files you read as soon as possible

### Launching `pythonw` from a terminal hides missing-console problems

- **Symptom**: tests with `pythonw` in a terminal work, but after a double-click the `console=False` exe never starts the server and only shows an "Unhandled exception in script" error window
- **Cause**: launched from a terminal, it reuses the terminal's output, so `sys.stdout` is not `None`; it is `None` only when double-clicked
- **Fix**: test with PowerShell `Start-Process pythonw -ArgumentList app.py` or a double-click in File Explorer; how to handle it: see [packaging.md](../python/packaging.md)
