---
description: PostgreSQL 的坑：bigint 回傳字串、序號用 text 比大小、function 參數改型別產生 overload、raw SQL snake_case、沒有內建 textrange、冪等 migration 被記錄
---

# PostgreSQL 的坑

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### `bigint` 經 node-postgres 回傳字串

- **症狀**：前端用 `===` 比對 id 永遠是 false
- **原因**：node-postgres 預設把 `int8` 轉成字串（避免超過 JS 安全整數）
- **解法**：在 API 入口統一正規化；型別守衛接受字串 id

### raw SQL 回傳 snake_case

- **症狀**：前端拿到 `undefined`，TypeScript 不會報錯
- **原因**：PostgreSQL 回傳欄位名是 snake_case，前端 interface 是 camelCase
- **解法**：`SELECT created_at AS "createdAt"`；寫完用 curl 確認回傳 key

### 序號用 text 直接比大小是錯的

- **症狀**：區間查詢查出錯誤資料
- **原因**：字串比較下 `'A100' < 'A99'` 成立
- **解法**：寫一個正規化函式把數字部分補零成定長字串再比

### 修改 function 參數型別產生兩個 overload

- **症狀**：呼叫時 `function is not unique`，或呼叫到舊版
- **原因**：`CREATE OR REPLACE` 只在簽章相同時取代；參數型別改了就變成新的 function
- **解法**：先 `DROP FUNCTION <舊簽章>` 再建立
- **判斷方式**：`SELECT proname, pg_get_function_identity_arguments(oid) FROM pg_proc WHERE proname = '<name>';` 應只有 1 列

### 沒有內建的 `textrange`

- **症狀**：`function textrange(...) does not exist`
- **解法**：`CREATE TYPE <schema>.textrange AS RANGE (subtype = text, collation = "C");`（`"C"` collation 是必要的）

### 冪等 migration 會「成功地」被記錄

- **症狀**：清掉 migrations 紀錄重建後，某支 migration 被跳過，下一支失敗
- **原因**：`IF NOT EXISTS` / `CREATE OR REPLACE` 的 migration 在舊 schema 上也會成功並被記錄
- **解法**：清理 migrations 紀錄表時，連這些部分套用成功的一起清
