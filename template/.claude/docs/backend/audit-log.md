# 異動紀錄（Audit Log / Data Change Log）

## 目的

業務資料被改過、刪過，日後一定要能回答：**誰、什麼時候、改了哪個欄位、從什麼改成什麼**。

## 規則

**MUST**：
- 業務資料的 CREATE / UPDATE / DELETE（含 soft delete）、狀態變更（作廢、封存、送審、核准）都要寫紀錄
- 在 **service 層**呼叫，與業務寫入放**同一個 DB transaction**
- UPDATE 只記「有變動的欄位」；沒有任何變動就不寫
- 新增一種 entity 時，同步新增它的「欄位中文名稱對照」（讓異動紀錄畫面看得懂）

**MUST NOT**：
- ❌ 在 controller 呼叫
- ❌ 記錄密碼雜湊、token 等敏感欄位
- ❌ 業務程式直接 `INSERT INTO audit_logs`（一律透過共用 `AuditLogService`）

> 【填寫：二選一】
> - 財務 / 重要資料：**異動紀錄與業務資料同時成功或同時失敗**（同一個 transaction，紀錄寫不進去整筆失敗）
> - 一般資料：異動紀錄失敗不阻擋業務，但必須記 error log

## 資料表範例

```sql
CREATE TABLE audit_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NULL,                           -- 系統排程可為 NULL
  entity_type   varchar(50)  NOT NULL,               -- 例：invoice
  entity_id     uuid         NOT NULL,
  entity_label  varchar(200) NULL,                   -- 人看得懂的識別，例：INV-2026-0003
  action        varchar(20)  NOT NULL,               -- create | update | delete | void | archive | ...
  changes       jsonb        NOT NULL,               -- update：{ field: { from, to } }；create/delete：完整快照
  request_id    varchar(64)  NULL,
  ip            inet         NULL,
  created_at    timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_entity ON audit_logs (entity_type, entity_id, created_at DESC);
```

## Service 介面範例

```ts
// 一律傳入 transaction 的 EntityManager 與操作者（從登入身分取得，明確傳入）
await this.auditLog.logCreate(manager, ctx, { entityType: 'invoice', entity: saved, fields: invoiceAuditFields, label });
const written = await this.auditLog.logUpdate(manager, ctx, { entityType: 'invoice', before, after, fields: invoiceAuditFields, label });
await this.auditLog.logAction(manager, ctx, { entityType: 'invoice', entityId, action: 'void', label, changes: { reason } });
```

- `before` 要在修改前複製（`Object.assign(new Entity(), current)`，不要用 spread 以免失去 class prototype）
- diff 寫成純函式（`snapshotOf` / `diffOf`）並寫單元測試

## 欄位白名單與中文名稱

每個 entity 在自己的模組放 `<entity>.audit-fields.ts`，同時是：

- **白名單**：只有列出的欄位會被記錄 → 敏感欄位沒列就不會出現，不靠「記得排除」
- **型別**：依型別正規化後比較：`money`（`"100.0"` 與 `"100.00"` 相同）、`date`、`timestamp`、`number`、`boolean`、`text`

```ts
export const invoiceAuditFields: AuditFields<Invoice> = {
  status: { label: '狀態' },
  issueDate: { label: '開立日期', type: 'date' },
  amount: { label: '金額', type: 'money' },
  note: { label: '備註' },
};
```

需要隱藏值的變更（例：改密碼）用 `logAction`，值記成「（已隱藏）」。
