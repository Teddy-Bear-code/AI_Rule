---
description: Backend core rules (layering, API, permissions, transactions, errors, DTO, audit log)
paths:
  - "backend/**"
---

# Backend Core Rules

> [FILL IN: tech stack, e.g. NestJS + TypeORM + PostgreSQL]. The template uses NestJS as the example; for other frameworks, rewrite the matching terms.

## ⚠️ Must-Read for High-Risk Features

| Feature | Must read | What breaks if you skip it |
|---|---|---|
| Add / change an endpoint | [api-conventions.md](../docs/backend/api-conventions.md) | Inconsistent response formats, Swagger doesn't match the implementation |
| Write APIs | [idempotency-and-locking.md](../docs/shared/idempotency-and-locking.md) | Duplicate records, writes overwrite each other |
| CREATE / UPDATE / DELETE | [audit-log.md](../docs/backend/audit-log.md) | Broken audit log |
| Migration | [migration.md](../docs/backend/migration.md) | Wrong execution order |
| Testing endpoints | [dev-server-testing.md](../docs/backend/dev-server-testing.md) | Reporting a pass based only on 200 |
| Receiving files, temp files, calling external programs | [file-handling.md](../docs/backend/file-handling.md) | Writes to arbitrary paths, running out of memory, hung processes |
| Login, rate limiting, webhooks, fetching external URLs, cookies, security headers, production config | [web-security.md](../docs/backend/web-security.md) | Brute-force attacks, stolen tokens, the server used to attack the internal network, going live with default passwords |
| Points, rewards, leaderboards, game values | [points-and-rewards.md](../docs/backend/points-and-rewards.md) | Rewards claimed twice, values inflated |

## Architecture (Feature-First)

```
backend/src/
├── config/          # env validation and settings (the only place that reads process.env)
├── database/        # data-source, migrations
├── common/          # shared across modules: guards, interceptors, filters, decorators, utils
└── modules/<feature>/
    ├── <feature>.module.ts / .controller.ts / .service.ts
    ├── entities/  dto/
    └── domain/      # pure functions: calculations, status checks (no I/O)
```

| Layer | Responsible for | Must not |
|---|---|---|
| Controller | Receive the request, validate the DTO, call the service, return the result | Contain business logic, use repositories directly |
| Service | Business logic, transactions, data access within permission scope, audit log | Handle HTTP details (`res`, headers) |
| domain/ | Pure calculations | Call the DB, read the request |
| Entity / Repository | Data access | Contain business rules |

- Modules don't import each other's internal implementation directly. Put shared logic in `common/`, or go through a service the module exports
- Files ≤300 lines, functions ≤50 lines

## API Design

- Path prefix [FILL IN: e.g. `/api/v1`]; resource names are plural kebab-case
- Method semantics: GET to query, POST to create or for an explicit action (`/:id/cancel`), PATCH for partial update, PUT for full replacement, DELETE to delete
- The response format is wrapped uniformly by a global interceptor / exception filter; the Controller returns only `data`
- Every endpoint must have complete Swagger: `@ApiTags`, `@ApiOperation`, request / response schema, error responses, permission notes, `@ApiBearerAuth`
- After changing an endpoint, always run `pnpm gen:api`
- Breaking changes go expand → migrate → contract: add the new field first, switch the frontend to it, keep the old field for at least one release cycle, then remove it
- Details in [api-conventions.md](../docs/backend/api-conventions.md)

## Permissions and Data Scope (CRITICAL)

- By default every endpoint requires login. Public endpoints must be marked explicitly (e.g. `@Public()`)
- Permission format is `resource.action` (e.g. `orders.read`), declared with a decorator. ❌ Don't hard-code user ids / emails / role names in code to decide permissions
- Operator info (userId, tenantId, requestId, ip) is derived from the logged-in identity and **passed explicitly to the service**
- ❌ Trust `userId`, `tenantId`, `createdBy` from the request body / query
- [Multi-tenant only] Every query includes the tenant condition. When fetching one record by id, the condition is `id AND tenant_id`; if not found, return 404 (don't leak "it exists but isn't yours")

## Transaction (CRITICAL)

**MUST be wrapped in the same DB transaction**:
- Writing to multiple tables at once (e.g. header + lines, payment record + order status update)
- Reading and then writing based on the result (e.g. check balance, then charge) → add `SELECT ... FOR UPDATE` to lock the rows being checked
- Audit log and business writes (if the business write fails, the log entry rolls back too)

Inside a transaction always use `manager`. Don't mix in outside repositories.

## Error Handling

```ts
// Business rule violation → a clear 4xx + a message the user can understand
throw new UnprocessableEntityException({ code: 'ORDER_OVER_PAID', message: 'Payment amount exceeds the unpaid balance' });
```

- 400 bad format, 401 not logged in, 403 no permission, 404 not found, 409 conflict (version / duplicate), 422 not allowed by business rules, 500 unexpected
- Reject bad input in the validation layer with 400: wrong types, unparsable dates, unknown time zones or enum values must not reach the code or the DB and turn into a 500, and must not be stored as is
- A response states only what was actually done: an unimplemented feature does not return `queued: true`; when calling an external API, only a clear success counts as success (❌ treating any 4xx from the other side as "revoked")
- Error `code` is upper snake case, defined centrally in each module's `*.errors.ts`
- Unexpected errors: log them (with context, without sensitive data), then let the global filter turn them into 500

## Logging

- Use the injected logger (one context per class), not `console.log`
- Every request carries a request id, so logs and error responses can be matched

## Database

- Schema changes always go through migrations (see [database.md](database.md)); ❌ `synchronize: true`
- Foreign keys, unique keys, and CHECKs live in the DB layer, not only in the application layer
- Standard columns for business tables: `id`, `created_at`, `updated_at`, `created_by`, `updated_by`, (if deletable) `deleted_at`, (multi-tenant) `tenant_id`
- **Raw SQL** result columns use `AS "camelCase"` aliases (PostgreSQL returns snake_case, so the frontend gets `undefined` and TypeScript doesn't complain); after writing it, confirm the keys with curl
- ❌ Generate document numbers with `MAX(no)+1` in the application layer (duplicates under concurrency). Use a DB function + advisory lock
- ❌ Update "derived columns" directly (e.g. amount paid). Update them only through the matching service flow

## DTO Validation

- Keep Request DTOs and Response DTOs separate
- Every field has a class-validator rule + `@ApiProperty`, and the two must not contradict each other (`@IsOptional()` ↔ `@ApiPropertyOptional`)
- Money amounts: string + `@IsDecimal({ decimal_digits: '0,2' })`, not `@IsNumber()`; dates: restrict to `YYYY-MM-DD`
- enum: `@IsEnum()` + `@ApiProperty({ enum, enumName })`, and the description explains what each value means in your team's language
- Import `PartialType` / `PickType` / `OmitType` from `@nestjs/swagger` so Swagger shows them correctly
- Global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`
- class-validator decorators run bottom-up, so watch the order of error messages (see [gotchas/nestjs.md](../docs/gotchas/nestjs.md))

## Audit Log

Write an audit log entry for every CREATE / UPDATE / DELETE / status change of business data: in the **service layer**, in the **same transaction** as the business write. See [audit-log.md](../docs/backend/audit-log.md).

## Header + Lines

- Create: send the header and lines together (same transaction)
- Edit: lines go through their own endpoints; the detail GET expands `lines[]`

## Performance

- List APIs always paginate + sort (default `limit=20`, max `100`)
- Avoid N+1 queries (use joins or batch queries). Don't await writes one by one inside a loop; use a batch API
- Measure before optimizing. Don't add caching without data to back it up
