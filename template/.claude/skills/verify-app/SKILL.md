---
name: verify-app
description: 改完 UI 或 API 後，啟動 app、像使用者一樣操作主要流程、收集證據，證明改動真的可用。回報「完成」之前使用；修 bug 時也用它重現問題。
---

# Verify App

> 給 agent「手和眼」：自己把 app 跑起來、實際操作、留下證據，而不是只看 build 或單元測試（信任階梯 L1，見 [trust-ladder.md](../../docs/shared/trust-ladder.md)）。
> 結構參考 pstack 的 [verification skill](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/skills/create-verification-skill/SKILL.md)（Launch、Doctor、Drive、Evidence、Cleanup、功能地圖）。這份是骨架：所有佔位都填完、並實際跑過一次才算完成，沒跑過的 skill 只是草稿。

## Launch

- 啟動：【填寫：例 `pnpm dev:backend` 與 `pnpm dev:frontend`，用背景方式執行】
- 記下自己啟動的 PID，Cleanup 只關這些
- 等待可用（最多 60 秒）：【填寫：例 `curl -sf http://localhost:3000/health`，失敗就每秒重試】
- 平行（worktree）時：【填寫：每個 worktree 用不同的 port，例 `PORT=$((3000 + N))`；沒有平行需求就刪掉這行】

## Doctor（每次先跑）

- 確認跑的是**這次修改後**的版本：【填寫：例 看 log 的啟動時間、`/version` 回傳的 commit】；對舊的 build 收集的證據不算數
- 確認連的是 dev，不是 production（CLAUDE.md FORBIDDEN #4）
- port 被別的程式占用 → 回報，不要關掉別人的程式

## Drive

- 瀏覽器操作：【填寫：例 `npx playwright test e2e/smoke.spec.ts`，或專案自己的操作腳本】
- API：【填寫：例 `curl` 打 endpoint，並讀伺服器 log（HTTP 200 不等於通過）】
- 優先用使用者看得到的方式操作（按鈕文字、ARIA label、`data-testid`），不要直接呼叫內部函式當成證明
- 要等畫面或資料穩定時，等「看得到的結束狀態」，不要用固定秒數

## Evidence（證明標準）

- 走使用者真的會走的路徑，並涵蓋這次改動影響到的：成功、取消、錯誤、空資料、重新整理後還在
- 驗證副作用，不只看畫面：DB 的資料（SQL 對答案）、log、寫出的檔案、重新載入後的狀態
- 回報時貼上：實際執行的指令、輸出的最後 30 行、截圖或錄影的路徑
- 修 bug：同一個操作，附「修正前失敗、修正後通過」兩份輸出
- 「看起來可以」「測試通過」不算證據；做不到的部分寫「未實測」並說明原因

## Cleanup

- 只關掉 Launch 記下的 PID；不要用程式名稱去 kill（會關到使用者自己的程式）
- 刪掉這次產生的暫存資料：【填寫：例 測試帳號、上傳的檔案；沒有就刪掉這行】

## 功能地圖

| 功能 | 怎麼走到（使用者視角） | 怎麼操作與驗證 | 坑 |
|---|---|---|---|
| 【填寫：例 登入】 | 【填寫：例 首頁 → 右上角「登入」】 | 【填寫：例 e2e/login.spec.ts；DB 查 sessions 有新的一筆】 | 【填寫：例 驗證碼在 dev 固定是 000000】 |

- 新增功能時補一列；操作方式變了就更新（地圖過時，驗證就會漏）
