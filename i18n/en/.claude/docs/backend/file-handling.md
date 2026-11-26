# File Uploads, Temp Files and External Programs

> Read this before handling files the user uploads, creating temp files, or calling external programs (conversion, compression, audio / video processing).
> These bugs do not show up in normal testing: small files, a single user and normal file names all pass; they break after release.

## 1. File names and paths (CRITICAL)

File names and fields like `output_name` from the user **must never be joined into a path directly**:

- ❌ `tmp_dir / upload.filename`: an absolute file name replaces the base directory; `../` writes anywhere
- ✅ Take only the file name itself (basename); strip `..`, drive letters, reserved names (`CON`, `NUL`…) and control characters; **use one shared** sanitize function across the whole project
- ✅ If you can use an ID you generate as the file name, don't use the user's file name; store the original name separately, for display only
- Origin (real project): a sanitize function existed, but only one handler used it; other places used the name from the user directly

## 2. Size and memory

- MUST: set an upload size limit, **enforced in both the multipart parsing layer and the service layer** (enforce it in one layer only and another entry point bypasses it)
- MUST: stream writes to disk; don't `read()` the whole file into memory; one large file can take the service down
- Decide the file type by **parsing the content** (actually open it, read the header); don't trust the extension or the MIME type the client sends
- On parse failure return 400 with a readable message; don't let the exception become a 500

## 3. Extracting archives

- MUST: limit the **total extracted size** and the **number of files**, and filter paths (prevent zip slip: archive entries with `../` paths)
- Python `tarfile`: `extractall(filter="data")` (not the default before 3.14); for `zipfile`, check every member's path yourself (🛡️ tarfile without filter is blocked by the commit check in [code-checks.md](../shared/code-checks.md))
- Extract into a dedicated temp directory; delete the whole directory when done

## 4. Temp file lifecycle

Every temp directory needs a **clear owner**; pick one:

- Delete it in `finally` (when it's not needed after synchronous processing)
- Hand it to a cleanup job with a TTL (results the user will download): delete after download, delete after a timeout, **clear orphans on service startup**
- ❌ `finally: pass  # let the OS clean it up`: Windows does not clean `%TEMP%` automatically; every upload leaves a copy behind
- Put a desktop program's runtime data (working directory, cache, settings) in the **user data folder** (Windows `%APPDATA%`, macOS `~/Library/Application Support`); ❌ don't use the "current directory": launch the exe from a different place and the current directory changes

## 5. External programs (subprocess)

- MUST: **every** call to an external program has a timeout; a conversion with no timeout hangs forever on a broken file
- MUST: when the user cancels, **kill the child process**; if you only set a "cancelled" flag, the external program runs to the end and holds resources
- Pass arguments as an array; ❌ don't build a command string and hand it to a shell (file names with spaces, quotes or `;` break it)
- Treat a non-zero exit code as failure, and keep stderr for the log (don't just show "Conversion failed")
- Office COM automation (Windows): initialize on each thread, turn off `DisplayAlerts`, close the file and Quit in `finally`; otherwise `WINWORD.EXE` piles up in the background

## 6. Concurrency limits

- Use a fixed-size worker pool or a queue; ❌ don't start one thread / process per request: a burst of requests brings the machine down
- Process large files in chunks: report progress, and check for cancellation **between chunks**
- When input files share a name (`a.pdf` from different folders), rename them before putting them in the same working directory, so outputs don't overwrite each other

## 7. Local servers get attacked too

Desktop tools often run a local HTTP server for their own web page; **any website can send requests to it**:

- Bind only to `127.0.0.1`, not `0.0.0.0`
- Check the `Host` header (prevents DNS rebinding); add a token to state-changing requests; don't rely on "only I call it"
- ❌ Don't add `Access-Control-Allow-Origin: *` for convenience

## 8. Checklist

- [ ] Every file name from the user goes through the same sanitize function, or is replaced by an ID you generate
- [ ] Uploads have a size limit (two layers) and are written as a stream
- [ ] Archives have limits on total size, file count and paths
- [ ] Every temp directory has an owner that deletes it; orphans are cleared on startup
- [ ] Every external program has a timeout; cancelling kills the child process
- [ ] Concurrent processing has an upper limit
