---
description: Deploy and script gotchas: set -e swallows error messages, CLI usage changed but docs not updated, auto-rollback does not roll back config, resources released on connection close, rate limiting vs idempotent resends, systemd MemoryHigh without swap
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
