# Money Amounts, Dates, Time Zones

## Money amounts (CRITICAL)

### Why

JavaScript `number` is floating point: `0.1 + 0.2 === 0.30000000000000004`. Financial data cannot be off by even one cent.

### Rules by layer

| Layer | Rule |
|---|---|
| DB | `numeric(18,2)`; money amount columns have `CHECK (amount > 0)` (the sign is expressed by `kind` / `direction`) |
| ORM | Column type `numeric`, TS type declared as `string` (the pg driver already returns strings; do not add a transformer to convert to number) |
| Backend math | Use a decimal library (`decimal.js` / `big.js`), centralized in `common/money/`; push aggregation to SQL `SUM()` where possible |
| API | Always a **string** with exactly 2 decimal places: `"1250.00"` |
| Frontend display | Shared `formatMoney()` ([FILL IN: display convention, e.g. `$1,250`]) |
| Frontend input | Shared `<MoneyInput>` keeps the value as a string; normalize it to a 2-decimal string before submit |
| Frontend math | Avoid doing math on the frontend; if you must, use a decimal library too |
| When you cannot install packages | Use **integer minor units** (cents) with `BigInt`, splitting the integer and fraction parts from the string; ❌ do not use `Number(x) * 100` (`1.005 * 100` becomes `100.49999999999999`) |

### Forbidden

```ts
// ❌
const total = items.reduce((s, i) => s + Number(i.amount), 0);
const remaining = parseFloat(doc.amount) - parseFloat(doc.paidAmount);

// ✅ (backend)
const remaining = Money.of(doc.amount).minus(doc.paidAmount).toFixed2();
```

### Sign and currency

- Money amounts are **always positive**; the direction comes from the type (e.g. `payment | refund`)
- Compute report net amounts in SQL: `SUM(CASE WHEN kind='payment' THEN amount ELSE -amount END)`
- [FILL IN: single currency or multi-currency]; multi-currency needs an exchange rate table and conversion rules; do not pre-build conversion logic before it is enabled

## Dates and time

### Two completely different things

| | Business date | Timestamp |
|---|---|---|
| Meaning | "Which day": order date, due date | "Which moment": created time, modified time |
| DB | `date` | `timestamptz` |
| API | `"2026-11-19"` | `"2026-11-19T03:15:00.000Z"` |
| Time zone | Not needed (it is just that day) | Store UTC; convert to the business time zone for display |

### How to compute "today"

- Compute it in the business time zone ([FILL IN: default `Asia/Taipei`])
- Frontend and backend each have one shared helper (e.g. `todayInZone(tz)` / `today()`) that returns `"YYYY-MM-DD"`
- Time zone literals appear only inside the helper; do not hand-compute cron times or add +8 hours because the server runs in UTC

```ts
// ❌ Before 08:00 in UTC+8 this becomes yesterday
new Date().toISOString().slice(0, 10);
// ❌ Converting a date string to Date treats it as UTC midnight, which shows as the previous day in some time zones
new Date('2026-11-19').toLocaleDateString();
// ✅ Keep business dates as strings end to end; use the shared formatDate() only for display
formatDate('2026-11-19'); // → 2026/11/19
```

### Status that changes over time

- Example: "overdue" = `due_date < today` and not settled → **do not store it in the DB**; compute it at query or display time

### Date ranges

- `dateFrom` and `dateTo` are both inclusive
- `date` columns: `col >= :from AND col <= :to`
- `timestamptz` columns: half-open range `col >= (:from at 00:00, business time zone) AND col < (day after :to at 00:00, business time zone)`; build it with the shared helper, do not build it by hand
- Do not wrap the column in `DATE(col)` (the index stops being used)
