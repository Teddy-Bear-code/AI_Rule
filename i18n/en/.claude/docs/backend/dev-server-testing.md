# Backend Dev Server: Start, Test by Reading Logs, Stop

> The hard rules are in CLAUDE.md FORBIDDEN; this file covers the execution details.

## Pre-start checks

1. The env file points to the **dev** DB: check only non-secret keys with `grep -E '^(DB_HOST|DB_PORT|DB_NAME)=' .env` (PowerShell: `Select-String -Path .env -Pattern '^(DB_HOST|DB_PORT|DB_NAME)='`; reading `.env` with the Read tool is already blocked by settings, and do not `cat` / `Get-Content` the whole file); not sure → stop and ask
2. The port is free ([FILL IN: default port]); taken → first check whether it is yours from a previous round that you did not stop; if not, report to the user
3. You know how to get a test token (account info goes in `.env.local` or a file, **never** on the command line); you don't → stop and ask
4. The user's own dev server is also running → do not stop it; start your own test backend on another port

## Start

- Start [FILL IN: e.g. `pnpm dev:backend`] in the background (`run_in_background`) and note the output file path
- Wait until the log shows the "started" message before testing; if `Error` / `EADDRINUSE` appears → read the log and report; do not just keep waiting

## Testing: HTTP 200 ≠ pass

The backend log is the truth. **After every curl, read the new log lines**:

```bash
LOG=<output_file>
BEFORE=$(wc -l < "$LOG")

# Read the token from a file; never put it on the command line
HTTP=$(curl -sS -o ./tmp/response.json -w '%{http_code}' \
  -H "Authorization: Bearer $(cat ./tmp/.token)" \
  -H "X-Idempotency-Key: $(node -e "console.log(crypto.randomUUID())")" \
  -H "Content-Type: application/json" \
  -d '{"amount":"120.00","orderDate":"2026-11-19"}' \
  http://localhost:3000/api/v1/orders)

echo "HTTP=$HTTP"
tail -n +$((BEFORE + 1)) "$LOG" | grep -iE "error|exception|warn|QueryFailed" || echo "no signals"
```

> Put temp files (token, response) in the scratchpad or a location covered by `.gitignore` (e.g. `tmp/`); do not leave them in the repo.

### Reading the signals

| Signal | Verdict |
|---|---|
| `error` level / 5xx / stack trace / `QueryFailedError` | 🔴 Stop immediately and report |
| `warn` + matching 4xx (validation failure, 404) | 🟢 Expected rejection; not a failure |
| `warn` with no matching 4xx | 🟡 Report it, but you may continue |

### Check the answer with SQL

After testing a write endpoint, query the DB to confirm: the data is correct, the audit log was written, and derived fields (e.g. paid amount, status) are correct.
If you need an empty database, create a separate verification DB; **do not wipe** the user's dev DB. In your report, list which DBs you created and let the user decide whether to delete them.

## Stop (you must stop if any of these is true)

- Testing is done
- You are about to change backend code, entities, migrations, or module structure
- You are about to tell the user "this part is done" or move on to the next phase

How to stop: [FILL IN: e.g. stop the background task first, then run `node scripts/dev-stop.mjs`; it must print that the port is released]

- On Windows, stopping only the background task may not stop everything (the outer pnpm stops, but the watch process is still alive); see [gotchas/windows.md](../gotchas/windows.md)
- The stop script only handles this project's processes and does not affect other projects on the machine

## Forbidden

- ❌ Replying to the user / switching topics without stopping the server you started
- ❌ Running two at once
- ❌ Reaching for `kill -9` first
- ❌ Reporting "tests passed" based only on the HTTP status
- ❌ Testing against the production DB
