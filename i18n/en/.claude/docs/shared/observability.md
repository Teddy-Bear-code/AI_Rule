# Monitoring, Alerts and Backups

> Read this when preparing a release, adding background jobs, or dealing with "something broke and nobody knew".

## 1. It's only monitoring if it alerts

- ❌ Errors only written to the DB or a log file: nobody reads them, so there is no monitoring
- MUST: **notify people proactively** (email, Slack, phone) in these cases:
  - The 5xx rate goes up, response times get slower
  - An external service (payments, LLM, SMS) fails repeatedly
  - Granting points / charging fails
  - Redis or the DB can't be reached, the connection pool is exhausted
  - Disk space is low
- Connect `/health` to external uptime monitoring; the health check must really check the DB and required external services, not always return 200
- Set budget alerts for paid external APIs (LLM, etc.)

## 2. Background jobs and async errors must be reported too

- Errors from background jobs, schedules and fire-and-forget side effects go to monitoring too; ❌ swallowing them with `catch {}`
- Read the monitoring environment name (production / staging) from the **build config**; ❌ don't rely on an environment variable nobody sets
- Origin (real project): the monitoring environment variable was never set, so every error was tagged as development and no alert fired
- Programs with no console (the windowed build of a desktop app, services) must write logs to a file; "see the console for details" means the details are lost when there is no console

## 3. Background jobs after scaling out

- A schedule written inside the API process **runs twice** with two instances (duplicate notifications, duplicate settlement)
- Fix: a distributed lock / leader election, or split it into a separate worker process (only one runs)

## 4. Backups need restore drills

- A backup that has never been restored is not a backup: regularly restore it in **another environment** and confirm the data is usable
- Write the restore steps or script (dry-run) in advance; follow them when something breaks instead of looking things up on the spot
- Back up things that can't be regenerated separately: e.g. the Android signing key (lose it and you can never update the app again), encryption keys

## 5. Checklist

- [ ] Errors, external service failures and payment failures notify people proactively
- [ ] `/health` is connected to uptime monitoring and really checks dependencies
- [ ] Background job errors go to monitoring; the monitoring environment name is read from the build config
- [ ] With multiple instances, a schedule runs only once
- [ ] Backups have regular restore drills; things that can't be rebuilt, like signing keys, are backed up separately
