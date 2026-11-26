# Idempotency Key 與 Optimistic Locking

兩個機制解決兩種不同問題：

| 問題 | 機制 | 例子 |
|---|---|---|
| **同一個操作送了兩次**（連點、網路重試） | Idempotency Key | 按兩次「確認付款」變成扣了兩次款 |
| **兩個人同時改同一筆**（或同一人開兩個分頁） | Optimistic Locking | A 改金額、B 改備註，後存的蓋掉先存的 |

---

## 1. Idempotency Key

### 前端

- 所有 POST / PATCH / PUT / DELETE 帶 `X-Idempotency-Key: <UUID v4>`；GET 不帶
- 由 API client interceptor **統一注入**；頁面 / hook 不自己產生
- **同一次使用者操作的重試沿用同一個 key**：key 在「按下送出」時產生；自動重試、401 續期後重送都沿用
- 使用者修改內容後再按送出 = 新的操作 = 新的 key
- Idempotency key 是最後一道防線，UI 仍要：送出中 disable 按鈕 + 顯示 loading

### 後端

由全域 interceptor 處理，業務 service 不用自己處理。流程：

1. 寫入型 request 沒帶 key → 400 `IDEMPOTENCY_KEY_REQUIRED`
2. 以 `(user_id, key)` 查紀錄：
   - 不存在 → 插入「處理中」，執行業務邏輯，完成後存 response（狀態碼 + body）
   - 已完成且 request hash 相同 → **直接回傳存下的 response，不再執行業務邏輯**
   - request hash 不同（同 key 不同內容）→ 409 `IDEMPOTENCY_KEY_REUSED`
   - 仍在處理中 → 409 `REQUEST_IN_PROGRESS`
3. 業務邏輯失敗（4xx / 5xx）→ 刪掉「處理中」紀錄，允許同 key 重試
4. 紀錄保留 24 小時，排程清除

注意事項（實作時踩過的）：
- `request_hash` 用 **HMAC-SHA256**（key 由伺服器機密衍生），不要用單純 sha256：body 可能含密碼，存進 DB 可被字典比對
- **回應含 token 的端點一定要排除**（例 `@SkipIdempotency('理由')`），否則 token 會被存進 DB；公開端點與天生冪等的端點也排除
- 業務成功但「存結果」失敗時不刪紀錄（刪掉會讓重送再執行一次）
- 用 DB 表而不是記憶體：重啟不遺失、多 instance 也能用
- 限流 guard 在 interceptor 之前跑：前端自動重送每次都會吃一格限流額度，冪等設計要連限流一起想

```sql
CREATE TABLE idempotency_keys (
  user_id        uuid        NOT NULL,
  key            uuid        NOT NULL,
  method         varchar(10) NOT NULL,
  path           text        NOT NULL,
  request_hash   char(64)    NOT NULL,
  status         varchar(20) NOT NULL,         -- processing | completed
  response_code  int         NULL,
  response_body  jsonb       NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
```

---

## 2. Optimistic Locking

- 可編輯的資料表有 `version int`（建議全專案統一用 version，不用 `updated_at` 比對，避免精度誤判）
- PATCH / 狀態變更的 request **必須帶**取得資料時的 `version`
- 後端在 transaction 內 `FOR UPDATE` 鎖列 → 找不到 404 → version 不符 409 `VERSION_CONFLICT`（`details.currentVersion`）→ 修改後 `version + 1`
- 共用成一個工具函式（例 `lockForUpdate(manager, Entity, where, expectedVersion)`），不要每個 service 各寫一份
- 內容沒有任何變動時不更新、不加 version、不寫異動紀錄

### 前端

- 編輯表單載入時記下 `version`，送出時帶上
- 收到 409 `VERSION_CONFLICT` → 提示「這筆資料已在其他地方被修改，請重新載入後再編輯」＋「重新載入」按鈕；**不要自動覆蓋**

---

## 3. 讀取後寫入：用列鎖

「先檢查再寫入」（例：檢查未付餘額 → 新增付款）要在同一個 transaction 內用 `SELECT ... FOR UPDATE` 鎖住被檢查的列，避免兩個請求同時通過檢查：

```ts
await this.dataSource.transaction(async (manager) => {
  const doc = await manager
    .getRepository(Order)
    .createQueryBuilder('d')
    .setLock('pessimistic_write')
    .where('d.id = :id', { id })
    .getOne();
  // 檢查未付餘額 → 新增付款 → 更新狀態 → 異動紀錄
});
```

## 4. 非同步結果 + 可取消的操作

非同步工作（例：圖片壓縮）進行中使用者按了「取消」：取消時把世代編號加一，非同步結果回來時世代變了就作廢，否則取消的資料會被加回去。

## 5. 時間比鎖還長的操作、多台實例

- 整段串流（LLM 回應、長時間匯出）都持有的鎖，要**定期續約**（例：Redis 用 Lua 比對持有者後延長 TTL）；TTL 比操作短，鎖會中途過期，使用者被扣兩次
- 寫在 API 行程裡的排程與背景工作，開兩台實例就跑兩次 → 用分散式鎖，或拆成獨立 worker（見 [observability.md](observability.md)）
- 發點數、領獎勵這類「給出去」的動作比扣款更容易重複，做法見 [points-and-rewards.md](../backend/points-and-rewards.md)
