# Commit 前置作業與 Code Review（MANDATORY）

> 視角是「10 年資深全端工程師」。Code Review 做**兩次**：
> - **實作完成、回報「完成」之前**：照下方「Code Review 流程」審查本次修改（**沒被要求 commit 也要做**；🛡️ 這一輪改了程式、回覆卻沒有 6 面向的結果時，[require-code-review.mjs](../../hooks/require-code-review.mjs) 會要求補上，Cursor 不會執行它）
> - **每次 commit 前**：照下面的順序做前置作業，步驟 8 再對 staged diff 審查一次（🛡️ AI agent commit 程式碼時，pre-commit 的 [check-review.mjs](../../../scripts/check-review.mjs) 要求這次 staged 內容的審查紀錄，Claude Code 與 Cursor 都一樣，格式見下方「回報格式」）
> 適用 AI 與人工 commit；只改文件的 commit 也要做（檢查項目依內容調整）。

## Commit 前置作業（照順序）

| # | 步驟 | 做法 | 不通過時 |
|---|---|---|---|
| 1 | 確認有被要求 commit | 使用者明確說「幫我 commit」才進行（CLAUDE.md FORBIDDEN）；信任模式 L2 以上、全自動可以自己 commit，步驟 8 另外請 [reviewer](../../agents/reviewer.md) 審查一次（[trust-ladder.md](trust-ladder.md)） | 停下，只回報改了什麼 |
| 2 | 確認分支與遠端 | `git fetch` → `git status -sb`；確認目前分支是否正確、是否在 `main` 上 | `behind N` → 停下回報，不在舊基礎上 commit；分支不對 → 先問使用者 |
| 3 | 驗證通過 | 依 [shared.md](../../rules/shared.md)「改完 code 的驗證」跑 check + build；改了 API → 產生的型別已更新；改了 migration → dev 驗證過；改了規則 → `node scripts/sync-cursor-rules.mjs --check` | 如實回報錯誤輸出，修好前不 commit |
| 4 | 分清楚哪些變更是本次的 | `git status` 列出全部變更，區分「本次修改」與「不是本次的」（使用者自己改的、別的 session 還在改的） | 不是本次的不收、不動、不還原，回報給使用者 |
| 5 | 排除不該進版控的 | `.env` 與機密、`tmp/`、mockup、只有換行差異的檔、除錯用暫存檔 | 從清單移除；該進 `.gitignore` 的提醒使用者 |
| 6 | 決定怎麼拆 commit | 依 [commit-split.md](commit-split.md) 判斷；要拆成多個時，先列出計畫（順序、scope、每個 commit 的檔案）給使用者看 | 多個功能混在一起 → 提醒並拆開 |
| 7 | 逐一加入暫存區 | `git add <檔案>`（不用 `-A` / `.`）→ `git diff --staged` 確認內容只有這個 commit 該有的 | 多了就 `git restore --staged <檔案>` 移出 |
| 8 | Code Review | 依下方「6 個審查面向」審查 staged diff → 驗證 → 修正 → 再驗證 | 修正後回到步驟 3 重跑驗證 |
| 9 | 寫 commit message 並 commit | Conventional Commits、scope 寫功能、內文繁中寫「做了什麼、為什麼」、**不加 AI 署名** | — |
| 10 | 確認結果 | `git status` 確認還剩哪些變更沒收、`git log --oneline -n <數量>` 確認 commit 正確 | 回報剩下的變更給使用者 |

**push 前**（使用者要求 push 時才做）：
- 再 `git fetch` 一次；`behind N` → 先合併、解決衝突、重跑驗證（步驟 3）再 push
- 【填寫：本地 CI 指令，例 `pnpm ci:local`；沒有就刪掉這行】
- ❌ 不可 `--force`、不可 `--no-verify`

## Code Review 流程（實作完成時、commit 前的步驟 8）

```
1. 審查    → 先「逐行審查」看過每一行修改、查改到的函式的呼叫端，再依 6 個面向與「依改動類型加查」整體檢查
             （實作完成時看 git diff，commit 前看 git diff --staged）
2. 驗證    → 每個疑似問題都要「實際證明屬實」才算問題（見「驗證方式」）
3. 修正    → 只修已驗證屬實的問題；推測但無法證明的，列為「待觀察」並說明原因
4. 再驗證  → 修正後重跑相關檢查（typecheck / lint / test / build / 實測），確認問題消失且沒引入新問題
5. 回報    → 列出審查結果（含「沒發現問題」的面向），再回報完成或 commit
```

**禁止**：
- ❌ 沒驗證就修（「看起來像 bug」不算證據）
- ❌ 修完沒重跑驗證就 commit
- ❌ 為了通過審查順手重構無關程式碼（違反 Surgical Changes）
- ❌ 審查發現問題卻不回報、默默改掉

## 逐行審查（每一行修改都要看）

面向式審查抓得到架構問題，抓不到藏在某一行的細節；兩種都要做：

- 先列出本次改到的**每個檔案與函式**，一個一個看完，不跳過；diff 很大時也一樣，只是先看風險高的（金額、權限、寫入、刪除）
- 每一行都問：
  - **輸入邊界**：`null` / `undefined` / 空字串 / 空陣列 / `0` / 負數 / 超大值會怎樣
  - **錯誤路徑**：失敗時會怎樣；有沒有吞掉錯誤、漏了 `await`、沒處理的 Promise
  - **型別與單位**：金額、日期與時區、字串與數字轉換、分頁的起訖（差一）
  - **重複與併發**：同時執行兩次、重試時會怎樣
- **查呼叫端**：改了函式的行為、參數或回傳值 → `grep` 找出所有呼叫的地方，確認它們沒有因此壞掉（很多隱患不在被修改的那幾行；實測審查不是自己寫的修改時最常漏掉）

## 依改動類型加查

| 改了什麼 | 加查 |
|---|---|
| 邏輯、計算 | **測試缺口**：有沒有對應的測試；沒有就補，或在回報寫「未測試」 |
| API | request / response、DTO、Swagger、產生的前端型別是否一致；錯誤回應有沒有文件化 |
| 畫面 | loading、disabled（附原因）、錯誤提示、空資料狀態 |
| 權限、資料範圍 | 後端有沒有檢查；用 id 查單筆時有沒有帶 tenant / 使用者條件 |
| 登入、webhook、付款 | **怎麼確認對方是誰**：ID Token 驗簽章、發行者、audience、期限；webhook 驗簽章或回頭向來源查證，不信 body 裡的使用者 id；審查紀錄多寫一行「身分驗證：」（🛡️ agent commit 時由 `check-review.mjs` 擋） |
| 收緊驗證、修 bug | **不該擋的也要測**：列出原本合法、改完會被擋的輸入，寫成測試；更新 API 套用新規則時，既有資料（舊格式的值）不會讓無關的修改失敗；修完確認原本正常的流程還能走（實際專案：修正本身帶進新問題） |
| 資料庫 | migration 能不能回滾、有沒有 index、大量資料時會不會鎖表 |

## 6 個審查面向

| 面向 | 要找什麼 | 例子 |
|---|---|---|
| **耦合** | 模組 / 分層之間不該有的依賴 | controller 直接用 repository；frontend import mobile；共用套件放了 UI；設定寫死在多處 |
| **冪等** | 重複執行會不會產生不同結果或副作用 | 寫入 API 沒走 idempotency；腳本重跑會重複插入；migration 重跑失敗；重試換了新 key |
| **孤兒** | 沒人用、或因本次修改失去用途的東西 | 未使用的 import / 變數 / 函式 / 檔案 / 套件 / 環境變數 / 文件連結；規則提到但不存在的檔案 |
| **重造輪子** | 已有現成工具卻自己再寫一份 | 重寫已有的 API hook；自己寫日期格式化；框架已內建卻另寫 |
| **BUG** | 邏輯錯誤、邊界條件、時區、金額、錯誤處理、型別硬轉 | 日期差一天；用 number 算金額；catch 後吞錯；`as any`；漏 await |
| **風險** | 安全、資料遺失、效能、跨平台、相容性 | 機密進 log / git；刪除沒確認；N+1；Windows / macOS 行為不同；套件版本相容性 |

## 驗證方式（每個問題至少一種）

| 問題類型 | 驗證方法 |
|---|---|
| 孤兒 | `grep` 確認沒有任何引用；套件用 `pnpm why` / 搜尋 import |
| BUG | 寫出能重現的測試或指令（unit test、curl、操作步驟），先看到它失敗 |
| 耦合 | 指出具體的 import / 呼叫路徑 |
| 冪等 | 實際重跑兩次，比較結果 |
| 重造輪子 | 指出現成工具的位置（檔案路徑或官方文件） |
| 風險 | 說明觸發條件與影響；能重現就重現 |

## 回報格式

```markdown
### Code Review（實作完成 / commit 前）：<主題>

| 面向 | 結果 |
|---|---|
| 耦合 | ✅ 無 / ⚠️ 已修：... |
| 冪等 | ... |
| 孤兒 | ... |
| 重造輪子 | ... |
| BUG | ... |
| 風險 | ... |

**已驗證並修正**：問題 → 驗證證據 → 修正 → 重新驗證結果
**待觀察（無法證明，未修改）**：...
**修正後驗證**：typecheck / lint / test / build / 實測 結果
**踩坑紀錄**：本次踩到的坑已記到 <檔案>／無（判斷方式見 rules-maintenance.md「踩坑後更新規則」）
```

AI agent commit 程式碼前，把同一張表寫進 `.ai-review/review.md`（不會被 commit），第一行加 `tree: <git write-tree 的結果>`；staged 內容改了就要重新審查，commit 後在回覆裡貼給使用者。
