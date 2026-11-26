# Idempotency Key and Optimistic Locking

The two mechanisms solve two different problems:

| Problem | Mechanism | Example |
|---|---|---|
| **The same operation is sent twice** (double click, network retry) | Idempotency Key | Clicking "Confirm payment" twice charges twice |
| **Two people edit the same record at once** (or one person in two tabs) | Optimistic Locking | A changes the amount, B changes the note; the later save overwrites the earlier one |

---

## 1. Idempotency Key

### Frontend

- Every POST / PATCH / PUT / DELETE sends `X-Idempotency-Key: <UUID v4>`; GET does not
- The API client interceptor **injects it centrally**; pages / hooks do not generate it
- **Retries of the same user action reuse the same key**: the key is generated when the user clicks submit; automatic retries and resends after a 401 refresh reuse it
- The user edits the content and submits again = a new action = a new key
- The idempotency key is the last line of defense; the UI must still disable the button and show loading while submitting

### Backend

Handled by a global interceptor; business services do not handle it themselves. Flow:

1. A write request without a key → 400 `IDEMPOTENCY_KEY_REQUIRED`
2. Look up the record by `(user_id, key)`:
   - Not found → insert "processing", run the business logic, then store the response (status code + body)
   - Completed and the request hash matches → **return the stored response directly; do not run the business logic again**
   - Request hash differs (same key, different content) → 409 `IDEMPOTENCY_KEY_REUSED`
   - Still processing → 409 `REQUEST_IN_PROGRESS`
3. Business logic fails (4xx / 5xx) → delete the "processing" record so the same key can be retried
4. Keep records for 24 hours; a scheduled job cleans them up

Notes (lessons learned during implementation):
- Use **HMAC-SHA256** for `request_hash` (key derived from a server secret), not plain sha256: the body may contain passwords, and a hash stored in the DB can be matched with a dictionary
- **Always exclude endpoints whose response contains a token** (e.g. `@SkipIdempotency('reason')`), or the token gets stored in the DB; also exclude public endpoints and endpoints that are naturally idempotent
- If the business logic succeeds but storing the result fails, do not delete the record (deleting it would make a resend run the logic again)
- Use a DB table, not memory: it survives restarts and works across multiple instances
- The rate-limit guard runs before the interceptor: every automatic frontend resend uses up one unit of rate-limit quota, so design idempotency together with rate limiting

```sql
CREATE TABLE idempotency_keys (
  user_id        uuid        NOT NULL,
  key            uuid        NOT NULL,
  method         varchar(10) NOT NULL,
  path           text        NOT NULL,
  request_hash   char(64)    NOT NULL,
  status         varchar(20) NOT NULL,         -- processing | completed
  response_code  int         NULL,
  response_body  jsonb       NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
```

---

## 2. Optimistic Locking

- Editable tables have `version int` (use version consistently across the project instead of comparing `updated_at`, to avoid precision errors)
- PATCH / status-change requests **must send** the `version` from when the data was fetched
- The backend locks the row with `FOR UPDATE` inside a transaction → not found: 404 → version mismatch: 409 `VERSION_CONFLICT` (`details.currentVersion`) → after the update, `version + 1`
- Share this as one utility function (e.g. `lockForUpdate(manager, Entity, where, expectedVersion)`); do not write a copy in each service
- If nothing changed, do not update, do not bump the version, and do not write an audit log

### Frontend

- The edit form records `version` on load and sends it on submit
- On 409 `VERSION_CONFLICT` → show "This record was changed elsewhere. Reload it before editing." plus a "Reload" button; **do not overwrite automatically**

---

## 3. Read then write: use row locks

"Check then write" (e.g. check the unpaid balance → add a payment) must lock the checked row with `SELECT ... FOR UPDATE` in the same transaction, so two requests cannot pass the check at the same time:

```ts
await this.dataSource.transaction(async (manager) => {
  const doc = await manager
    .getRepository(Order)
    .createQueryBuilder('d')
    .setLock('pessimistic_write')
    .where('d.id = :id', { id })
    .getOne();
  // check unpaid balance → add payment → update status → audit log
});
```

## 4. Async results + cancellable operations

The user clicks "Cancel" while async work (e.g. image compression) is still running: on cancel, increment a generation counter; when the async result comes back and the generation has changed, discard it, or the cancelled data gets added back.

## 5. Operations that outlast the lock, multiple instances

- A lock held for an entire stream (LLM response, long-running export) must be **renewed periodically** (e.g. in Redis, a Lua script that checks the holder and then extends the TTL); if the TTL is shorter than the operation, the lock expires midway and the user is charged twice
- Schedules and background jobs written inside the API process run twice when you start two instances → use a distributed lock, or split them into a separate worker (see [observability.md](observability.md))
- "Giving out" actions such as granting points or claiming rewards are even easier to duplicate than charges; see [points-and-rewards.md](../backend/points-and-rewards.md) for how to handle them
