# 【填寫】範例：填完長什麼樣子

範本裡有 48 處【填寫】（與 `node scripts/sync-cursor-rules.mjs` 列出的數字相同）。這份用一個**虛構專案**示範每一處怎麼填，套用時照自己的專案改。
看不懂某一處要填什麼，搜尋那個檔名就能找到對應範例。

> 🛡️ `tests/rules-consistency.test.ts` 會檢查：範本新增了含【填寫】的檔案，這份也要補上範例。

專案決定不採用某一處 → 改寫成「不採用：<原因>（日期、使用者決定）」，不要留著【填寫】；整份用不到就刪掉檔案。全部處理完跑 `node scripts/sync-cursor-rules.mjs --check --strict`，通過才算套用完成（見 `rules-maintenance.md`「不適用的規則與待填寫的佔位文字」）。

## 虛構專案設定

| 項目 | 設定 |
|---|---|
| 名稱 | OrderHub：小型網路商店的內部訂單管理系統，給客服與倉儲人員用，已上線、持續加功能 |
| 結構 | pnpm monorepo：`backend/`（NestJS）、`frontend/`（React）、`packages/shared/`（前後端共用） |
| 手機版 | **沒有** → 刪掉 `mobile.md`、`docs/mobile/` |
| 測試策略 | 策略 A（領域計算寫單元測試） |
| CI | GitHub Actions 跑 `pnpm check:all` |

---

## `CLAUDE.md`（10 處）

**衝突時的優先順序**：

```
docs/spec/訂單狀態規格.md（業務規格，與規則衝突時以規格為準）
4 條最高原則 > 本檔 > .claude/rules/ > .claude/docs/ > 計畫文件
```

**Project Overview**：

```markdown
OrderHub 是小型網路商店的內部訂單管理系統，給客服查單、改單，給倉儲出貨。已上線，持續加功能；目前在做什麼見 `docs/plan/`。

| 目錄 | 角色 | 技術棧 |
|---|---|---|
| `backend/` | 訂單、付款、出貨 API（:3000） | NestJS 10 + TypeORM + PostgreSQL 16 + Swagger |
| `frontend/` | 客服與倉儲用的桌機網頁（:5173） | React 18 + Vite + TypeScript + Tailwind + shadcn/ui |
| `packages/shared/` | 前後端共用的 zod schema、金額日期工具 | TypeScript |
| `docs/` | 人讀的文件、架構、計畫 | Markdown |

- 環境：dev = 本機 docker（`localhost:5432` / `orderhub_dev`）；staging = `orderhub_staging`；production = `orderhub_prod`（AI 不連線）
- 架構文件：docs/architecture/
```

（`mobile/` 那一列整列刪掉）

**Essential Commands**：把範例指令換成 `package.json` 實際有的 scripts，沒有的刪掉。

**File Size Limits**：

```markdown
- 🛡️ 單檔行數由 ESLint `max-lines` 擋、function 行數由 `max-lines-per-function` 擋
```

**Important Notes**：

```markdown
- Database Schema 一律用 migration，禁止 `synchronize: true`
- 金額 DB 用 `numeric(18,2)`、API 用字串；業務日期用 `date` + `YYYY-MM-DD`；時間點用 `timestamptz`
- 訂單狀態只能透過 `OrderStateMachine` 改，不可直接 UPDATE status
- 單號格式 `ORD-YYYY-NNNN`，由 DB function `next_doc_no()` 產生
- 客戶的電話、地址是個資：不進 log、列表頁遮罩顯示
```

## `.claude/rules/shared.md`（6 處）

```markdown
| backend | `pnpm --filter backend typecheck` + `pnpm --filter backend build` |
| frontend / mobile | `pnpm --filter frontend check` + `pnpm --filter frontend build` |
| 共用套件 | `pnpm --filter shared build`，**再跑所有使用它的 app 的 check** |

- 有 CI（GitHub Actions 跑 `pnpm check:all`），但 push 前仍要在本機跑過，不要把 CI 當成第一道檢查
```

- 業務時區：`Asia/Taipei`
- Testing：保留「策略 A」，刪掉「策略 B」

## `.claude/rules/backend.md`（2 處）

- 技術棧：`NestJS 10 + TypeORM 0.3 + PostgreSQL 16`
- 路徑前綴：`/api/v1`

## `.claude/rules/database.md`（4 處）

- 開頭說明：`PostgreSQL 16、TypeORM 0.3、migration 放 backend/src/database/migrations/`
- 確認連到 dev 的變數名：`DB_HOST`、`DB_PORT`、`DB_NAME`（跟範本一樣就把【填寫】刪掉）
- 主鍵：用 `uuid`，跟範本一樣就把【填寫】刪掉
- DB 斷言：`新增約束時同時在 backend/scripts/assert-schema.sql 補一條斷言`；沒有這種腳本就刪掉這行

## `.claude/rules/frontend.md`（2 處）

- 技術棧：`React 18 + Vite + TypeScript + Tailwind + shadcn/ui + TanStack Query + Zustand + React Hook Form + zod`
- UI 套件：`✅ Tailwind + shadcn/ui；Icon 只用 lucide-react`

## `.claude/rules/mobile.md`（2 處）

OrderHub 沒有手機版 → **整份刪除**（連同 `.claude/docs/mobile/`、CLAUDE.md 導覽的那一列）。有手機版時：

- 共用套件：`packages/shared`
- 連不到伺服器的提示：`請確認手機已連上公司 Wi-Fi 或 VPN`

## `.claude/docs/backend/api-conventions.md`（2 處）

- 前綴：`/api/v1`
- 回應格式：專案的格式跟範本相同 → 刪掉【填寫】那行；不同 → 改寫成實際格式

## `.claude/docs/backend/audit-log.md`（1 處）

二選一後刪掉另一個。OrderHub 的訂單與付款牽涉金額 → 選「**異動紀錄與業務資料同時成功或同時失敗**」。

## `.claude/docs/backend/dev-server-testing.md`（2 處）

- 預設 port：`3000`
- 啟動指令：`pnpm dev:backend`（關閉不用填：一律用 `node scripts/dev-proc.mjs stop backend`）

## `.claude/docs/backend/migration.md`（1 處）

```bash
pnpm --filter backend migration:generate src/database/migrations/<Name>
pnpm --filter backend migration:create   src/database/migrations/<Name>
```

## `.claude/docs/mobile/pwa.md`（1 處）

OrderHub 沒有 PWA → **整份刪除**。有 PWA 時：`HTTPS：production 由 Nginx + Let's Encrypt 提供；開發時用 vite preview + localhost`

## `.claude/docs/shared/money-and-time.md`（3 處）

- 顯示慣例：`NT$1,250`（整數不顯示小數；有小數時顯示 2 位）
- 幣別：`單一幣別（新台幣）`
- 業務時區：`Asia/Taipei`

## `.claude/docs/shared/pre-commit-review.md`（1 處）

- 本地 CI 指令：`pnpm check:all`；沒有就刪掉這行

## `.claude/docs/shared/rules-maintenance.md`（1 處）

- 同步對照表 controller / DTO 那列：有 drift 檢查 → `pnpm gen:api（🛡️ 由 CI 的 pnpm gen:api --check 擋）`；沒有 → 刪掉【填寫】

## `.claude/skills/validate-plan/SKILL.md`（1 處）

- 產生 API 型別的指令：`pnpm gen:api`

## `.claude/skills/verify-app/SKILL.md`（8 處）

- 啟動：`pnpm dev:backend` 與 `pnpm dev:frontend`，用背景方式執行
- 等待可用：`curl -sf http://localhost:3000/health`，失敗就每秒重試
- 平行：OrderHub 不平行跑 → 刪掉這行
- Doctor：`curl -s http://localhost:3000/version` 回傳的 commit 要等於 `git rev-parse --short HEAD`
- 瀏覽器操作：`pnpm --filter frontend exec playwright test e2e/smoke.spec.ts`
- API：`curl` 打 endpoint，並讀 `backend/logs/dev.log`
- 暫存資料：刪掉 e2e 建立的 `e2e-` 開頭的訂單
- 功能地圖第一列：

| 功能 | 怎麼走到（使用者視角） | 怎麼操作與驗證 | 坑 |
|---|---|---|---|
| 建立訂單 | 訂單列表 → 右上角「新增訂單」 | `e2e/order-create.spec.ts`；DB 查 `orders` 有新的一筆、`order_logs` 有 `created` | 金額欄位要輸入字串，`1250` 會被補成 `1250.00` |

## 信任階梯（`.claude/trust.json`、`.github/`，選用）

這幾個不是【填寫】，但要放手給 agent 之前要先設好（說明見 `.claude/docs/shared/trust-ladder.md`）：

- `trust.json`：`"checkCommand": "pnpm check:all"`、`"mainAutoDeploys": false`（OrderHub 合併後由人手動部署）、`"protectedPaths": ["backend/src/auth/**", "backend/src/payment/**"]`
- `.github/CODEOWNERS`：`@your-team` 換成 `@orderhub/leads`，再加上 `/backend/src/auth/` 與 `/backend/src/payment/`
- `.github/workflows/ci.yml`：安裝步驟留下 `corepack enable` 與 `pnpm install --frozen-lockfile`
- 用 GitLab 的話改成：`trust.json` 加 `"forge": "gitlab"`、`.gitlab/ci/trust-checks.yml` 留下同樣的安裝步驟、`.gitlab-ci.yml` 加上 `include: - local: .gitlab/ci/trust-checks.yml`，並刪掉 `.github/`
- 模式維持 `strict`，等 verify skill 跑過幾次再執行 `node scripts/trust.mjs ladder`

---

## 填完之後

```bash
grep -rn "【填寫" CLAUDE.md .claude/      # 應該沒有任何結果
node scripts/sync-cursor-rules.mjs         # 同步到 .cursor/
```
