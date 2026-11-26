# Migration 詳細做法

> 硬規則在 [database.md](../../rules/database.md)。這份是指令與範例。

## 產生

```bash
# 【填寫：依專案實際指令】時間戳由框架產生
pnpm --filter backend migration:generate src/database/migrations/<Name>
pnpm --filter backend migration:create   src/database/migrations/<Name>
```

- 手寫時先取得真實時間：`node -e "console.log(Date.now())"`，用輸出當時間戳
- ❌ 禁止「比上一支大一點」「大概今天是這個數字」——時間戳決定執行順序
- 產生後**一定要讀過內容**：自動產生的 SQL 可能包含意料之外的 drop / alter

## DB Function（單號產生）

需要「每年流水號」這類序號時，用 DB function + advisory lock（不要在應用層 `MAX()+1`）：

```sql
CREATE OR REPLACE FUNCTION next_doc_no(p_scope text, p_prefix text, p_year int)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_next int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_scope || p_prefix || p_year::text));
  INSERT INTO doc_sequences (scope, prefix, year, last_no)
  VALUES (p_scope, p_prefix, p_year, 1)
  ON CONFLICT (scope, prefix, year) DO UPDATE SET last_no = doc_sequences.last_no + 1
  RETURNING last_no INTO v_next;
  RETURN p_prefix || '-' || p_year || '-' || lpad(v_next::text, 4, '0');
END $$;
```

- 修改既有 function 時參數型別若改變，**先 DROP 舊簽章**，否則會產生兩個 overload
- 用腳本產生含 `$$` 的 SQL 時小心 `String.replace()`（見 [gotchas/javascript-typescript.md](../gotchas/javascript-typescript.md)）

## 執行後驗證（dev DB）

```sql
-- 1. 表結構
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns WHERE table_name = '<table>' ORDER BY ordinal_position;

-- 2. function 沒有重複簽章（應該只有 1 列）
SELECT proname, pg_get_function_identity_arguments(oid) FROM pg_proc WHERE proname = '<function>';

-- 3. constraint / index
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = '<table>'::regclass;
SELECT indexname, indexdef FROM pg_indexes WHERE tablename = '<table>';
```

再跑一次 `migration:revert` + `migration:run`，確認 `down()` 可用。

## 破壞性 schema 變更

改欄位名、改型別、刪欄位時走 expand → 改用 → contract：

1. **expand**：新增新欄位 / 新表，舊的保留；寫入時兩邊都寫（或用 trigger / backfill）
2. **改用**：程式全部改讀新欄位，部署並觀察
3. **contract**：至少一個發佈週期後，另一支 migration 刪除舊欄位

## 冪等 migration 的陷阱

`IF NOT EXISTS` / `CREATE OR REPLACE` 的 migration 在舊 schema 上會「成功地」被記錄。清理 migrations 紀錄表重建時，要連這些一起考慮，否則下次 migrate 會跳過它們。

## migration 只放 schema

- migration 只改結構；業務資料（價格表、預設設定）放 seed 或後台，❌ 不要寫在 migration 裡（之後在後台改了，重跑會被蓋回去）
- migration 工具管不到的部分（部分索引、`REVOKE`、extension、手寫 SQL）：部署時用**冪等**的方式套用，並寫在部署流程裡，不要靠人記得
- CI 要從**空的 DB** 跑完全部 migration + seed：後面的 migration 拿掉欄位預設值，可能讓 seed 壞掉，只有從頭跑才發現
- DB enum 新增的值會排在最後；需要排序（例：等級）時用程式裡的排序常數，❌ 不要依賴 enum 在 DB 裡的順序
