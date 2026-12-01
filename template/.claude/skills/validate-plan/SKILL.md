---
name: validate-plan
description: 驗證 docs/plan/ 下的計畫文件是否符合專案規範，直接修正錯誤、補齊缺漏，並把驗證章節改寫成逐功能點可執行的實測案例
argument-hint: "<plan-file-path>"
---

# Skill: validate-plan

**用途**：檢查計畫文件、**直接修正**問題（不是只列清單），最後輸出驗證報告。

> 核心原則：發現錯誤直接改好，在報告中標記「已自動修正」。
> 只有需要使用者做決定的事項（架構選擇、需求範圍）才列為「待確認」，不要替使用者決定。
> 本 skill 只改計畫文件，不改程式、不跑 migration。

---

## Phase 0：範圍偵測

讀計畫文件，判斷涉及哪些部分，後續 Phase 依此套用：

| 旗標 | 判斷依據 |
|---|---|
| backend | 有新增 / 修改資料表、endpoint、service |
| frontend | 有桌機頁面、元件 |
| mobile | 有手機畫面、元件、PWA 設定 |

報告開頭印出偵測結果。

## Phase 1：結構檢查

依 [.claude/rules/plan-docs.md](../../rules/plan-docs.md) 的標準結構，缺的章節補上：
- 建立日期、需求來源、狀態
- 「本計畫做 / 不做」
- 決策紀錄表（已同意的寫「已同意＋日期＋範圍」）
- 功能點清單 F1..Fn、驗證案例 T1..Tn、驗收條件（DoD）
- 實作步驟每一步都註明「可平行」或「依賴 <步驟>」；缺的照 [parallel-work.md](../../docs/shared/parallel-work.md)「哪些工作適合平行」補上，拆不清楚就寫依賴
- 計畫中殘留「實作時再確認」「視情況」→ 列為待確認，請使用者現在決定

## Phase 2：資料表與 SQL（backend）

對照 [.claude/rules/database.md](../../rules/database.md)：
- [ ] 計畫提到的既有表名 / 欄位名，對照 migration 或 entity 確認存在且拼字正確
- [ ] 新表有標準欄位（`id`、`created_at`、`updated_at`、`created_by`、`updated_by`、可刪除者 `deleted_at`）
- [ ] 金額 `numeric(18,2)`、業務日期 `date`、時間點 `timestamptz`
- [ ] 外鍵、唯一鍵、`CHECK` 寫在 DB 層；列表查詢有對應 index
- [ ] 單號用 DB function + advisory lock
- [ ] 破壞性 schema 變更有 expand → 改用 → contract 步驟

## Phase 3：後端規範（backend）

對照 [.claude/rules/backend.md](../../rules/backend.md)：
- [ ] 每個 endpoint 寫清楚：method、path、path / query params、request body、response、錯誤碼、權限
- [ ] 資料範圍條件（使用者 / 租戶）
- [ ] 寫入型：idempotency key、optimistic lock（更新）、transaction 範圍、audit log
- [ ] 讀後寫流程有列鎖（`FOR UPDATE`）
- [ ] 業務錯誤有 `code` 與中文訊息
- [ ] 列表有分頁、排序白名單
- [ ] 實作步驟有「跑 `pnpm gen:api`」（【填寫：實際指令】）
- [ ] 計畫提到的 function / method 有 signature

**資深後端工程師角度再看一次**：併發？資料一致性？失敗回滾？N+1？是否過度設計（違反 Simplicity First）？

## Phase 4：前端規範（frontend / mobile）

對照 [.claude/rules/frontend.md](../../rules/frontend.md)、[.claude/rules/mobile.md](../../rules/mobile.md)、[.claude/docs/frontend/](../../docs/frontend/)：
- [ ] 有新畫面 → 第一個任務是「至少 3 種 mockup → 使用者選定」，最後一個任務是刪除 mockup
- [ ] 篩選 / 分頁 / 排序放 URL
- [ ] 表單：zod schema 與後端 DTO 一致、`defaultValues`、`reset` 時機、payload 轉換
- [ ] 搜尋框用共用 `SearchInput`（IME）；Select 處理空值問題
- [ ] 金額 / 日期用共用工具
- [ ] mutation 成功後 invalidate 哪些 query 有寫清楚
- [ ] 手機：畫面重新設計（卡片、底部抽屜）、觸控 ≥44px、safe area、鍵盤不遮儲存按鈕、離線行為

**資深 UI/UX 設計師角度再看一次**：
1. **狀態完整**：loading / error / empty / 權限不足 / 送出中 / 成功 / 409 衝突
2. **互動成本**：最常用的操作要幾步？能不能更少？
3. **誤操作**：不可逆操作有確認？Enter 誤送？點外部關閉丟失輸入？
4. **中斷恢復**：填到一半切出、網路斷線，回來會怎樣？
5. **文案**：按鈕寫動作、狀態用中文、錯誤訊息有下一步
6. **一致性**：與既有頁面的用語、版面、按鈕位置一致

## Phase 5：檔案行數預估

- 列出預計新增 / 修改的檔案、目前行數（實際量）與預估行數
- 超過 CLAUDE.md「File Size Limits」→ 在計畫中寫好拆分方式

## Phase 6：補「重要規範提醒」

在計畫開頭的「⚠️ 重要規範提醒」章節，依旗標插入**相關的**規範（不要整份貼上）：

```markdown
| 規範 | 文件 | 本計畫相關處 |
|---|---|---|
| 金額字串、日期字串 | .claude/docs/shared/money-and-time.md | 付款金額、到期日 |
```

## Phase 7：驗證章節改寫（MANDATORY）

每個功能點 F 至少對應一個驗證案例 T，每個 T 都要可執行：

**backend**：
```markdown
#### T3：新增付款（部分付款）— 對應 F2
- 前置：建立一張訂單 1000.00（單號 ORD-2026-0003）
- 指令：curl POST /api/v1/orders/:id/payments  body {"amount":"300.00"}
- 預期：201；data.status = "partially_paid"；data.paidAmount = "300.00"
- 看 log：無 error
- SQL 對答案：payments 多一筆 300.00；audit_logs 有紀錄
- 反向案例：再付 800.00 → 422 ORDER_OVER_PAID
```

**frontend / mobile**：
```markdown
#### T5：手機版新增付款 — 對應 F4
- 視窗：375×812
- 步驟：訂單詳情 → 點「新增付款」→ 輸入 300 → 按「確認付款」
- 預期：toast「已新增付款」；詳情的已付金額變 300
- 反向：金額留空按確認 → 欄位顯示「請輸入金額」，不送出
```

❌ 不可只寫「起 dev server 驗證」「實測一下」。

## 輸出報告格式

```markdown
## 🧭 範圍偵測
backend ✅ / frontend ✅ / mobile ❌

## ✅ 已自動修正
- ...

## ❓ 待使用者確認
- ...

## ⚠️ 風險提醒
- ...
```
