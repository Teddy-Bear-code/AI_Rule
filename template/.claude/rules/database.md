---
description: 資料庫 schema、migration、SQL 規則
paths:
  - "**/migrations/**"
  - "**/*.sql"
  - "**/entities/**"
---

# Database Rules

> 【填寫：DB 種類與版本、ORM、migration 目錄】。詳細做法見 [migration.md](../docs/backend/migration.md)。

## 環境（CRITICAL）

- AI 只能對 **dev** DB 執行 migration；執行前確認連線指向 dev：只看非機密欄位 `grep -E '^(DB_HOST|DB_PORT|DB_NAME)=' .env`（PowerShell：`Select-String -Path .env -Pattern '^(DB_HOST|DB_PORT|DB_NAME)='`；【填寫：實際變數名】；Read 工具讀 `.env` 已被 settings 禁止；Claude Code 連這個也會擋 → 請使用者確認），不確定就停下來問
- production：只能 SELECT；migration 由使用者執行，執行前先備份
- ❌ 不改環境檔本身去切換 dev / production 連線

## Migration

- schema 變更**只能**透過 migration；❌ `synchronize: true`、❌ 手動改 DB
- **已在任何共用環境（staging / production）執行過的 migration 不可修改**，要改就新增一支
- 每支都要有可用的 `down()`；一支只做一件事
- 自動產生的 migration **一定要讀過內容**（可能包含意料之外的 drop / alter）
- 時間戳**禁止自己編**：用框架指令產生，或先跑 `node -e "console.log(Date.now())"` 取真實值
  - 檔名前綴、`export class Xxx<timestamp>`、`name = 'Xxx<timestamp>'` 三處完全一致
  - 已 run 過才要改 → 先 `migration:revert` 再改；❌ 不直接改 migrations 紀錄表
- 有 migration 的 commit 不能只靠 `git revert` 回退：migration 只能往前，要另寫一支

## 欄位型別

| 資料 | PostgreSQL 型別 |
|---|---|
| 主鍵 | `uuid DEFAULT gen_random_uuid()`（【填寫：若用 bigint 註明】） |
| 金額 | `numeric(18,2)`；❌ `float` / `real` / `double precision` / `money` |
| 匯率 | `numeric(18,8)` |
| 業務日期 | `date` |
| 時間點 | `timestamptz` |
| 列舉 | `varchar(30)` + `CHECK (col IN (...))`（比 PG enum 好改） |

- PG `bigint` 經 node-postgres 預設回**字串**；前端比對 id 前要正規化
- 列表查詢欄位要有對應 index；不要用 `DATE(col)` 包欄位（index 失效）

## 刪除

- 業務資料用 soft delete（`deleted_at`）；被引用的主檔用封存（`is_archived`），不硬刪
- 批次更新 / 批次刪除前先提醒風險、說明影響筆數

## 執行後驗證（dev）

- 查 `information_schema.columns`、`pg_constraint`、`pg_indexes` 確認結構
- 跑一次 `revert` + `run`，確認 `down()` 可用
- 【填寫：有 DB 斷言腳本就寫「新增約束時同時在 <腳本> 補一條斷言」】
