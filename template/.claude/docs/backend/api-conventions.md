# API Conventions（回應格式、錯誤、分頁、Swagger）

## 1. 路徑與 Method

- 前綴：【填寫：例 `/api/v1`】
- 資源名：複數、kebab-case：`/invoices`、`/purchase-orders`
- 子資源：`/invoices/:id/payments`
- 明確動作（不是單純 CRUD）用 `POST /:id/<動詞>`：`/:id/void`、`/:id/archive`、`/:id/submit`

| Method | 用途 | 成功狀態碼 | 需要 Idempotency Key |
|---|---|---|---|
| GET | 查詢 | 200 | 否 |
| POST | 新增 / 執行動作 | 201（新增）/ 200（動作） | **是** |
| PATCH | 局部更新 | 200 | **是** |
| PUT | 完整取代（少用） | 200 | **是** |
| DELETE | 刪除（soft delete） | 200 | **是** |

## 2. 回應格式（由全域 interceptor / filter 統一包裝）

Controller **只回傳 data**，不要自己組 `{ success, data }`。同一支 API 不可回傳多種結構。

```jsonc
// 成功
{ "success": true, "data": { }, "message": "OK" }

// 失敗
{
  "success": false,
  "data": null,
  "message": "收款金額超過未收餘額",          // 使用者看得懂的訊息
  "error": {
    "code": "INVOICE_OVER_PAID",              // 前端判斷用，大寫 snake case
    "details": { "remaining": "300.00" }      // 選填
  },
  "requestId": "b3f1..."                      // 對應後端 log
}
```

【填寫：若專案已有不同格式，以實際格式為準並改寫本節】

## 3. 錯誤狀態碼

| 狀態碼 | 何時用 | 範例 code |
|---|---|---|
| 400 | 格式錯誤（DTO 驗證失敗） | `VALIDATION_FAILED`（details 列出欄位錯誤） |
| 401 | 未登入、token 過期 | `UNAUTHENTICATED` |
| 403 | 已登入但無權限 | `FORBIDDEN` |
| 404 | 資料不存在（或不屬於此使用者 / 租戶） | `NOT_FOUND` |
| 409 | 版本衝突、重複、idempotency key 衝突 | `VERSION_CONFLICT`、`DUPLICATE`、`IDEMPOTENCY_KEY_REUSED` |
| 422 | 格式正確但業務規則不允許 | `INVOICE_OVER_PAID` |
| 500 | 未預期錯誤（訊息不帶內部細節） | `INTERNAL_ERROR` |

400 的 details 格式（前端可直接對應到表單欄位）：

```json
{ "code": "VALIDATION_FAILED", "details": { "fields": { "amount": ["金額必須大於 0"] } } }
```

## 4. 分頁、排序、篩選

| 參數 | 型別 | 預設 | 說明 |
|---|---|---|---|
| `page` | int ≥1 | 1 | 第幾頁 |
| `limit` | int 1–100 | 20 | 每頁筆數 |
| `sort` | string | 各 endpoint 定義 | `欄位:asc\|desc`；只允許白名單欄位 |
| `dateFrom` / `dateTo` | `YYYY-MM-DD` | 各 endpoint 定義 | **兩端都包含** |
| `q` | string | — | 關鍵字搜尋 |

回應 data：

```json
{ "items": [], "page": 1, "limit": 20, "total": 135, "totalPages": 7 }
```

- 排序欄位用白名單 map 到 SQL 欄位，**禁止**把 query 字串直接拼進 `ORDER BY`
- 排序要有穩定的第二鍵（通常 `id`），避免換頁時資料重複或遺漏

## 5. Swagger（OpenAPI）寫法

```ts
@ApiTags('Invoices 發票')
@ApiBearerAuth()
@Controller('invoices')
export class InvoicesController {
  @Post()
  @RequirePermissions('invoices.create')
  @ApiOperation({
    summary: '新增發票',
    description: '需權限 invoices.create。同一個 X-Idempotency-Key 重送會回傳第一次的結果。',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'UUID v4；重試時沿用同一個值' })
  @ApiCreatedResponse(wrapped(InvoiceDto))
  @ApiBadRequestResponse(errorSchema)
  @ApiUnauthorizedResponse(errorSchema)
  @ApiForbiddenResponse(errorSchema)
  @ApiUnprocessableEntityResponse(errorSchema)
  create(@Body() dto: CreateInvoiceDto) { /* ... */ }
}
```

- **泛型回應**：TypeScript 泛型 runtime 會被抹掉，**不可**寫 `type: ApiResponseDto<InvoiceDto>`。在 `common/swagger/` 建共用 helper，用 `allOf` + `getSchemaPath` 組出 `wrapped(Dto)` / `wrappedArray(Dto)` / `wrappedPage(Dto)`
- **DTO 欄位**：
  - 必填 `@ApiProperty`、選填 `@ApiPropertyOptional`，與 `@IsOptional()` 一致
  - enum：`@ApiProperty({ enum: InvoiceStatus, enumName: 'InvoiceStatus', description: 'draft=草稿、issued=已開立、void=已作廢' })`
  - 陣列：`@ApiProperty({ type: [ItemDto] })`
  - 金額：`@ApiProperty({ type: String, example: '1250.00', description: '金額，字串，最多 2 位小數' })`
  - 日期：`@ApiProperty({ type: String, format: 'date', example: '2026-11-19' })`
- 檔案上傳：`@ApiConsumes('multipart/form-data')` + body schema，說明大小限制與允許格式
- 重要操作在 description 寫業務限制：是否可重複送出、需要什麼權限、是否覆蓋資料

## 6. 新增 endpoint 檢查清單

- [ ] Controller 只做 I/O，邏輯在 service
- [ ] 掛權限 decorator；公開端點明確標註
- [ ] 資料範圍條件（使用者 / 租戶）
- [ ] 寫入型：idempotency、optimistic lock（更新）、transaction、audit log
- [ ] DTO 驗證規則與 Swagger 一致
- [ ] 錯誤回應有文件化，業務錯誤有 `code` 與中文訊息
- [ ] 列表有分頁、排序白名單、穩定第二鍵
- [ ] 跑 `pnpm gen:api`，所有前端 app build 通過
- [ ] curl 實測 + 讀 log
