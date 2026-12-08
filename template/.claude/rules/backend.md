---
description: Backend 核心規則（分層、API、權限、交易、錯誤、DTO、異動紀錄）
paths:
  - "backend/**"
---

# Backend Core Rules

> 【填寫：技術棧，例 NestJS + TypeORM + PostgreSQL】。範本以 NestJS 為例，其他框架請改寫對應名詞。

## ⚠️ 高風險功能必讀

| 功能 | 必讀 | 不讀會壞 |
|---|---|---|
| 新增 / 修改 endpoint | [api-conventions.md](../docs/backend/api-conventions.md) | 回應格式不一、Swagger 與實作不符 |
| 寫入型 API | [idempotency-and-locking.md](../docs/shared/idempotency-and-locking.md) | 重複建立、互相覆蓋 |
| CREATE / UPDATE / DELETE | [audit-log.md](../docs/backend/audit-log.md) | 異動紀錄斷裂 |
| Migration | [migration.md](../docs/backend/migration.md) | 執行順序錯亂 |
| 測 endpoint | [dev-server-testing.md](../docs/backend/dev-server-testing.md) | 只看 200 就報通過 |
| 收檔案、暫存檔、呼叫外部程式 | [file-handling.md](../docs/backend/file-handling.md) | 任意路徑寫入、記憶體用完、行程卡死 |
| 登入、限流、webhook、抓外部網址、cookie、安全標頭、上線設定 | [web-security.md](../docs/backend/web-security.md) | 暴力破解、token 被盜用、伺服器被拿去打內網、用預設密碼上線 |
| 點數、獎勵、排行榜、遊戲數值 | [points-and-rewards.md](../docs/backend/points-and-rewards.md) | 重複領獎、數值被灌爆 |

## Architecture（Feature-First）

```
backend/src/
├── config/          # env 驗證與設定（唯一讀 process.env 的地方）
├── database/        # data-source、migrations
├── common/          # 跨模組共用：guards、interceptors、filters、decorators、utils
└── modules/<feature>/
    ├── <feature>.module.ts / .controller.ts / .service.ts
    ├── entities/  dto/
    └── domain/      # 純函式：計算、狀態判斷（無 I/O）
```

| 層 | 負責 | 不可以 |
|---|---|---|
| Controller | 接 request、驗證 DTO、呼叫 service、回傳結果 | 放商業邏輯、直接用 repository |
| Service | 商業邏輯、transaction、權限範圍內的資料存取、異動紀錄 | 處理 HTTP 細節（`res`、header） |
| domain/ | 純計算 | 呼叫 DB、讀 request |
| Entity / Repository | 資料存取 | 放商業規則 |

- 模組之間不直接 import 對方的內部實作；共用邏輯放 `common/`，或透過模組 export 的 service
- 檔案 ≤300 行、function ≤50 行

## API Design

- 路徑前綴【填寫：例 `/api/v1`】；資源名用複數 kebab-case
- Method 語意：GET 查詢、POST 新增或明確動作（`/:id/cancel`）、PATCH 局部更新、PUT 完整取代、DELETE 刪除
- 回應格式統一由全域 interceptor / exception filter 包裝，Controller 只回傳 `data`
- 每個 endpoint 都要有完整 Swagger：`@ApiTags`、`@ApiOperation`、request / response schema、錯誤回應、權限說明、`@ApiBearerAuth`
- 改完 endpoint 必跑 `pnpm gen:api`
- 破壞性變更走 expand → 改用 → contract：先加新欄位、前端改用、舊欄位至少保留一個發佈週期再移除
- 細節見 [api-conventions.md](../docs/backend/api-conventions.md)

## 權限與資料範圍（CRITICAL）

- 預設每個 endpoint 都要登入；公開端點必須明確標註（例 `@Public()`）
- 權限格式 `resource.action`（例 `orders.read`），用 decorator 宣告；❌ 不在 code 寫死使用者 id / email / 角色名判斷權限
- 操作者資訊（userId、tenantId、requestId、ip）從登入身分推導，**明確傳給 service**
- ❌ 信任 request body / query 裡的 `userId`、`tenantId`、`createdBy`
- 【多租戶才需要】每個查詢都帶 tenant 條件；用 id 查單筆時條件是 `id AND tenant_id`，查不到回 404（不洩漏「存在但不是你的」）

## Transaction（CRITICAL）

**MUST 包在同一個 DB transaction**：
- 一次寫入多張表（例：主單＋明細、付款紀錄＋訂單狀態更新）
- 讀取後依結果寫入（例：檢查餘額後扣款）→ 加 `SELECT ... FOR UPDATE` 鎖住被檢查的列
- 異動紀錄與業務寫入（業務失敗則紀錄也回滾）

transaction 內一律用 `manager`，不要混用外部 repository。

## Error Handling

```ts
// 業務規則違反 → 明確的 4xx + 使用者看得懂的訊息
throw new UnprocessableEntityException({ code: 'ORDER_OVER_PAID', message: '付款金額超過未付餘額' });
```

- 400 格式錯誤、401 未登入、403 無權限、404 不存在、409 衝突（版本 / 重複）、422 業務規則不允許、500 未預期
- 輸入在驗證層擋下回 400：型別錯、日期解析不了、不存在的時區或 enum 值，不可以一路跑到程式或 DB 才丟例外變成 500，也不可以原樣存進 DB
- 回應只說真的做了的事：沒實作的功能不回 `queued: true`；呼叫外部 API 只把明確的成功當成功（❌ 對方回任何 4xx 都當成「已撤銷」）
- 錯誤 `code` 用大寫 snake case，集中定義在各模組的 `*.errors.ts`
- 未預期錯誤：記 log（含 context、不含敏感資料）後交給全域 filter 轉 500

## Logging

- 用注入的 logger（每個 class 一個 context），不用 `console.log`
- 每個 request 帶 request id，log 與錯誤回應對得上

## Database

- schema 變更一律 migration（見 [database.md](database.md)）；❌ `synchronize: true`
- 外鍵、唯一鍵、CHECK 寫在 DB 層，不只靠應用層
- 業務資料表標準欄位：`id`、`created_at`、`updated_at`、`created_by`、`updated_by`、（可刪除者）`deleted_at`、（多租戶）`tenant_id`
- **Raw SQL** 回傳欄位用 `AS "camelCase"` alias（PostgreSQL 回 snake_case，前端拿到 `undefined` 且 TypeScript 不會報錯）；寫完用 curl 確認 key
- ❌ 應用層 `MAX(no)+1` 產生單號（併發會重複），用 DB function + advisory lock
- ❌ 直接改「衍生欄位」（例：已付金額），只能透過對應的 service 流程更新

## DTO Validation

- Request DTO 與 Response DTO 分開
- 每個欄位都有 class-validator 規則 + `@ApiProperty`，兩者不可矛盾（`@IsOptional()` ↔ `@ApiPropertyOptional`）
- 金額：字串 + `@IsDecimal({ decimal_digits: '0,2' })`，不用 `@IsNumber()`；日期：限制 `YYYY-MM-DD`
- enum：`@IsEnum()` + `@ApiProperty({ enum, enumName })`，description 列出每個值的中文意義
- `PartialType` / `PickType` / `OmitType` 從 `@nestjs/swagger` import，Swagger 才會正確
- 全域 `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`
- class-validator 裝飾器由下往上執行，錯誤訊息順序要注意（見 [gotchas/nestjs.md](../docs/gotchas/nestjs.md)）

## 異動紀錄（Audit Log）

業務資料的 CREATE / UPDATE / DELETE / 狀態變更都寫異動紀錄：在 **service 層**、與業務寫入**同一個 transaction**。詳見 [audit-log.md](../docs/backend/audit-log.md)。

## 主單＋明細

- 新增：主單與明細一次送出（同一個 transaction）
- 編輯：明細走獨立 endpoint；詳情 GET 展開 `lines[]`

## Performance

- 列表 API 一律分頁 + 排序（預設 `limit=20`，上限 `100`）
- 避免 N+1 query（join 或批次查詢）；迴圈內不逐筆 await 寫入，改用批次 API
- 先量測再優化，不做沒有數據支撐的快取
