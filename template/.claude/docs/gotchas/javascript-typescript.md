---
description: JavaScript / TypeScript / 建置的坑：String.replace 吃掉 $$、toISOString 日期差一天、tsBuildInfo 使 tsc 不輸出、esbuild 不支援 emitDecoratorMetadata、正規表示式 \b 遇到中文、monorepo 解析到 .d.ts、產生器改掉換行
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

### 正規表示式的 `\b` 在中文旁邊不會成立

- **症狀**：用 `\b關鍵字\b` 比對中文，永遠比對不到
- **原因**：`\b` 只認英數字與底線，中文字前後不算單字邊界
- **解法**：中文用前後字元判斷（例：`(?<![\p{L}])` 加 `u` flag），或直接 `includes`

### monorepo 的共用套件在執行時變成 `.d.ts`

- **症狀**：編譯通過，執行時找不到模組，或 import 到型別宣告檔
- **原因**：tsconfig `paths` 或套件的 `exports` 指到型別檔，執行環境照著解析
- **解法**：`exports` 的執行條件指到編譯後的 `.js`，型別放在 `types` 條件

### 程式產生器改掉整個檔案的換行與縮排

- **症狀**：只改一行，diff 卻是整個檔案
- **原因**：產生器用固定的換行符號與縮排重寫檔案
- **解法**：產生器沿用檔案原本的換行符號（`\r\n` / `\n`）與縮排
- **判斷方式**：`git diff --stat` 的行數遠大於實際修改
