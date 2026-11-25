# 金額、日期、時區

## 金額（CRITICAL）

### 為什麼

JavaScript `number` 是浮點數：`0.1 + 0.2 === 0.30000000000000004`。財務資料一分錢都不能差。

### 各層規則

| 層 | 規則 |
|---|---|
| DB | `numeric(18,2)`；金額欄位 `CHECK (amount > 0)`（正負由 `kind` / `direction` 表示） |
| ORM | 欄位型別 `numeric`，TS 型別宣告為 `string`（pg driver 本來就回字串，不要加 transformer 轉 number） |
| 後端運算 | 用 decimal 函式庫（`decimal.js` / `big.js`），集中在 `common/money/`；彙總盡量交給 SQL `SUM()` |
| API | 一律**字串**，固定 2 位小數：`"1250.00"` |
| 前端顯示 | 共用 `formatMoney()`（【填寫：顯示慣例，例 `$1,250`】） |
| 前端輸入 | 共用 `<MoneyInput>` 以字串保存；送出前正規化成 2 位小數字串 |
| 前端計算 | 盡量不在前端算；真的要算也用 decimal 函式庫 |
| 不能裝套件時 | 用**整數最小單位**（分）加 `BigInt`，以字串拆出整數與小數部分；❌ 不要 `Number(x) * 100`（`1.005 * 100` 會變 `100.49999999999999`） |

### 禁止

```ts
// ❌
const total = items.reduce((s, i) => s + Number(i.amount), 0);
const remaining = parseFloat(doc.amount) - parseFloat(doc.paidAmount);

// ✅（後端）
const remaining = Money.of(doc.amount).minus(doc.paidAmount).toFixed2();
```

### 正負號與幣別

- 金額**永遠是正數**，方向由類型決定（例：`payment | refund`）
- 報表淨額在 SQL 算：`SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END)`
- 【填寫：單一幣別或多幣別】；多幣別需要匯率表與換算規則，未啟用前不要預留換算邏輯

## 日期與時間

### 兩種完全不同的東西

| | 業務日期 | 時間點 |
|---|---|---|
| 意義 | 「哪一天」：下單日、到期日 | 「哪一刻」：建立時間、修改時間 |
| DB | `date` | `timestamptz` |
| API | `"2026-11-19"` | `"2026-11-19T03:15:00.000Z"` |
| 時區 | 不需要（就是那一天） | 存 UTC，顯示時轉業務時區 |

### 「今天」怎麼算

- 以業務時區計算（【填寫：預設 `Asia/Taipei`】）
- 前後端各有一個共用 helper（例 `todayInZone(tz)` / `today()`），回傳 `"YYYY-MM-DD"`
- 時區字面值只出現在 helper 裡；不依伺服器是 UTC 手算 cron 或 +8 小時

```ts
// ❌ 台灣早上 8 點前會變成昨天
new Date().toISOString().slice(0, 10);
// ❌ date 字串轉 Date 會被當成 UTC 午夜，在某些時區顯示成前一天
new Date('2026-11-19').toLocaleDateString();
// ✅ 業務日期全程保持字串；只有要顯示時才用共用 formatDate()
formatDate('2026-11-19'); // → 2026/11/19
```

### 會隨時間改變的狀態

- 例：「逾期」= `due_date < 今天` 且未結清 → **不存進 DB**，查詢或顯示時即時計算

### 日期區間

- `dateFrom`、`dateTo` 兩端都包含
- `date` 欄位：`col >= :from AND col <= :to`
- `timestamptz` 欄位：半開區間 `col >= (:from 當天 00:00 業務時區) AND col < (:to 隔天 00:00 業務時區)`，用共用 helper 產生，不手拼
- 不要用 `DATE(col)` 包欄位（index 失效）
