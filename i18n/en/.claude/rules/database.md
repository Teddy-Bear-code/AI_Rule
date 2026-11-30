---
description: Database schema, migration, and SQL rules
paths:
  - "**/migrations/**"
  - "**/*.sql"
  - "**/entities/**"
---

# Database Rules

> [FILL IN: DB type and version, ORM, migration directory]. Detailed steps in [migration.md](../docs/backend/migration.md).

## Environments (CRITICAL)

- AI may run migrations only on the **dev** DB. Before running, confirm the connection points to dev by looking only at non-secret fields: `grep -E '^(DB_HOST|DB_PORT|DB_NAME)=' .env` (PowerShell: `Select-String -Path .env -Pattern '^(DB_HOST|DB_PORT|DB_NAME)='`; [FILL IN: actual variable names]; reading `.env` with the Read tool is already blocked by settings; Claude Code blocks this too → ask the user). If unsure, stop and ask
- production: SELECT only. Migrations are run by the user, after taking a backup
- ❌ Don't edit the env file itself to switch between dev / production connections

## Migration

- Schema changes go **only** through migrations; ❌ `synchronize: true`, ❌ editing the DB by hand
- **A migration that has run in any shared environment (staging / production) must not be modified**. To change it, add a new one
- Each one must have a working `down()`; one migration does one thing
- **Always read the contents** of auto-generated migrations (they may contain unexpected drops / alters)
- **Never make up** the timestamp: generate it with the framework command, or run `node -e "console.log(Date.now())"` first to get the real value
  - The filename prefix, `export class Xxx<timestamp>`, and `name = 'Xxx<timestamp>'` must match exactly
  - Need to change one that has already run → `migration:revert` first, then change it; ❌ don't edit the migrations table directly
- A commit with a migration can't be rolled back with `git revert` alone: migrations only go forward, so write a new one

## Column Types

| Data | PostgreSQL type |
|---|---|
| Primary key | `uuid DEFAULT gen_random_uuid()` ([FILL IN: note it if you use bigint]) |
| Money amount | `numeric(18,2)`; ❌ `float` / `real` / `double precision` / `money` |
| Exchange rate | `numeric(18,8)` |
| Business date | `date` |
| Point in time | `timestamptz` |
| Enum | `varchar(30)` + `CHECK (col IN (...))` (easier to change than a PG enum) |

- PG `bigint` comes back as a **string** from node-postgres by default; normalize ids in the frontend before comparing them
- Columns used in list queries need matching indexes. Don't wrap a column in `DATE(col)` (the index stops working)

## Deletion

- Business data uses soft delete (`deleted_at`); referenced master records are archived (`is_archived`), never hard-deleted
- Before batch updates / batch deletes, warn about the risk and state how many rows are affected

## Verification After Running (dev)

- Query `information_schema.columns`, `pg_constraint`, `pg_indexes` to confirm the structure
- Run `revert` + `run` once to confirm `down()` works
- [FILL IN: if there is a DB assertion script, write "when adding a constraint, also add an assertion in <script>"]
