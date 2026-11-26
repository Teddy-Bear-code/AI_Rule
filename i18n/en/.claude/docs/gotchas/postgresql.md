---
description: PostgreSQL gotchas: bigint returned as a string, comparing sequence numbers as text, changing function parameter types creates an overload, raw SQL snake_case, no built-in textrange, idempotent migrations get recorded
---

# PostgreSQL Gotchas

> Entry format: see [README.md](README.md). File limit: 150 lines.

### `bigint` comes back from node-postgres as a string

- **Symptom**: the frontend's `===` id comparison is always false
- **Cause**: node-postgres converts `int8` to a string by default (to avoid exceeding the JS safe integer range)
- **Fix**: normalize at the API entry point; type guards accept string ids

### Raw SQL returns snake_case

- **Symptom**: the frontend gets `undefined`, and TypeScript does not complain
- **Cause**: PostgreSQL returns column names in snake_case, while frontend interfaces use camelCase
- **Fix**: `SELECT created_at AS "createdAt"`; after writing it, confirm the returned keys with curl

### Comparing sequence numbers as text is wrong

- **Symptom**: range queries return the wrong rows
- **Cause**: with string comparison, `'A100' < 'A99'` is true
- **Fix**: write a normalize function that zero-pads the numeric part to a fixed-length string, then compare

### Changing a function's parameter types creates two overloads

- **Symptom**: calls fail with `function is not unique`, or hit the old version
- **Cause**: `CREATE OR REPLACE` replaces only when the signature is the same; changing a parameter type creates a new function
- **Fix**: `DROP FUNCTION <old signature>` first, then create it
- **How to tell**: `SELECT proname, pg_get_function_identity_arguments(oid) FROM pg_proc WHERE proname = '<name>';` should return exactly 1 row

### No built-in `textrange`

- **Symptom**: `function textrange(...) does not exist`
- **Fix**: `CREATE TYPE <schema>.textrange AS RANGE (subtype = text, collation = "C");` (the `"C"` collation is required)

### Idempotent migrations get recorded as "successful"

- **Symptom**: after clearing and rebuilding the migrations table, one migration is skipped and the next one fails
- **Cause**: migrations using `IF NOT EXISTS` / `CREATE OR REPLACE` succeed and get recorded even on an old schema
- **Fix**: when cleaning the migrations table, also clear these partially applied ones
