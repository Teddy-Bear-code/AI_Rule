---
description: JavaScript / TypeScript / 建置的坑：String.replace 吃掉 $$、toISOString 日期差一天、tsBuildInfo 使 tsc 不輸出、esbuild 不支援 emitDecoratorMetadata
---

# JavaScript / TypeScript / 建置的坑

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### `String.replace()` 會吃掉 `$$`

- **症狀**：腳本產生的 SQL 執行到一半報語法錯誤，檔案「看起來」是對的
- **原因**：`replace()` 第二個參數中 `$$` 代表一個字面 `$`：`'X'.replace('X', 'DO $$')` → `'DO $'`，dollar-quote 不成對
- **解法**：改用 `split().join()`，或第二個參數用函式形式
- **判斷方式**：`cat -A` 看實際輸出

### `toISOString().slice(0, 10)` 不是「今天」

- **症狀**：台灣早上 8 點前建立的資料日期變成昨天
- **原因**：`toISOString()` 是 UTC
- **解法**：用共用的時區 helper，見 [money-and-time.md](../shared/money-and-time.md)

### tsBuildInfo 放在 outDir 外，刪掉 dist 後 tsc 不產生輸出

- **症狀**：`rm -rf dist` 後 build 成功、沒有錯誤，但 `dist/` 是空的
- **原因**：`incremental: true` 的快取檔在 outDir 外（例 `node_modules/.cache/`），tsc 依快取判定「已是最新」
- **解法**：`"tsBuildInfoFile"` 放進 outDir，與 dist 一起被刪

### `rootDir` 沒涵蓋所有 include 的檔案

- **症狀**：`.js` 被產生在 `.ts` 原始碼旁邊，接著被 `git add` 帶進版控
- **原因**：tsc 報 `TS6059` 但仍然輸出
- **解法**：`rootDir` 涵蓋所有 include 的檔案；`.gitignore` 擋住誤產生的 `.js`

### esbuild 不支援 `emitDecoratorMetadata`

- **症狀**：NestJS 用 `tsx` / esbuild 執行時 DI 壞掉，錯誤訊息難懂
- **原因**：NestJS DI 靠 `design:paramtypes` metadata，esbuild 不產生
- **解法**：後端用 `tsc` / `nest build`，開發用 `nest start --watch`；前端 Vite 不受影響

### 根目錄 `"type": "module"` 讓 CommonJS 輸出跑不起來

- **症狀**：`ReferenceError: exports is not defined in ES module scope`
- **原因**：整個目錄樹下的 `.js` 都被當成 ESM
- **解法**：在輸出目錄放一個 `{"type": "commonjs"}` 的 `package.json`（Node 會找最近的一份）
