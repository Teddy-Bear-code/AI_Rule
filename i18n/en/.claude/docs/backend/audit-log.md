# Audit Log (Data Change Log)

## Purpose

When business data is changed or deleted, you must later be able to answer: **who, when, which field, and from what to what**.

## Rules

**MUST**:
- Write an audit log for CREATE / UPDATE / DELETE (including soft delete) of business data and for status changes (cancel, archive, submit for review, approve)
- Call it in the **service layer**, in the **same DB transaction** as the business write
- For UPDATE, log only the fields that changed; if nothing changed, write nothing
- When adding a new entity, also add its field display-name map (so the audit log screen is readable)

**MUST NOT**:
- ❌ Call it in the controller
- ❌ Log sensitive fields such as password hashes or tokens
- ❌ Have business code run `INSERT INTO audit_logs` directly (always go through the shared `AuditLogService`)

> [FILL IN: pick one]
> - Financial / critical data: **the audit log and the business data succeed or fail together** (same transaction; if the log cannot be written, the whole write fails)
> - Regular data: an audit log failure does not block the business write, but it must be recorded in the error log

## Table example

```sql
CREATE TABLE audit_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NULL,                           -- NULL for system scheduled jobs
  entity_type   varchar(50)  NOT NULL,               -- e.g. order
  entity_id     uuid         NOT NULL,
  entity_label  varchar(200) NULL,                   -- human-readable identifier, e.g. ORD-2026-0003
  action        varchar(20)  NOT NULL,               -- create | update | delete | cancel | archive | ...
  changes       jsonb        NOT NULL,               -- update: { field: { from, to } }; create/delete: full snapshot
  request_id    varchar(64)  NULL,
  ip            inet         NULL,
  created_at    timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_entity ON audit_logs (entity_type, entity_id, created_at DESC);
```

## Service interface example

```ts
// Always pass the transaction's EntityManager and the actor (taken from the logged-in identity, passed explicitly)
await this.auditLog.logCreate(manager, ctx, { entityType: 'order', entity: saved, fields: orderAuditFields, label });
const written = await this.auditLog.logUpdate(manager, ctx, { entityType: 'order', before, after, fields: orderAuditFields, label });
await this.auditLog.logAction(manager, ctx, { entityType: 'order', entityId, action: 'cancel', label, changes: { reason } });
```

- Copy `before` before modifying (`Object.assign(new Entity(), current)`; do not use spread, or you lose the class prototype)
- Write the diff as pure functions (`snapshotOf` / `diffOf`) and give them unit tests

## Field whitelist and display names

Each entity keeps `<entity>.audit-fields.ts` in its own module. It is both:

- **Whitelist**: only listed fields are logged → sensitive fields that are not listed never appear; you do not rely on "remembering to exclude" them
- **Type**: values are normalized by type before comparing: `money` (`"100.0"` equals `"100.00"`), `date`, `timestamp`, `number`, `boolean`, `text`

```ts
export const orderAuditFields: AuditFields<Order> = {
  status: { label: 'Status' },
  orderDate: { label: 'Order date', type: 'date' },
  amount: { label: 'Amount', type: 'money' },
  note: { label: 'Note' },
};
```

For changes whose values must be hidden (e.g. changing a password), use `logAction` and record the value as "(hidden)".
