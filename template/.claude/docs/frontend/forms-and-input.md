# 表單、Select、搜尋框、Dialog

## 1. 搜尋框：中文輸入法（CRITICAL）

**問題**：
1. `onChange` 直接寫進 URL / 觸發查詢，會打斷注音、拼音的組字
2. 只做 debounce 不夠：注音選字時停頓超過 300ms，還沒選字的「ㄘㄢ」會被送出查詢

**解法**：本地 state + 300ms debounce，**組字中暫停**，選字完成才開始計時。
做成共用 hook（例 `useDebouncedCommit()`）＋共用 `<SearchInput>`；**頁面一律用 `<SearchInput>`，不要自己實作。**

```tsx
const search = useDebouncedCommit(value, onCommit);
<Input
  value={search.value}
  onChange={(e) => search.setValue(e.target.value)}
  {...search.compositionProps}   // onCompositionStart / End：組字中不 commit
/>
```

- ❌ `<Input onChange={(e) => setSearchParams({ q: e.target.value })} />`
- ❌ 自己寫 debounce 卻沒處理 composition

## 2. React Hook Form 基本要求

- 每個表單有 zod schema（`zodResolver`），與後端 DTO 規則一致（必填、長度、金額格式）
- `defaultValues` 一定要完整給（選填欄位用 `''` 或 `null`），不要給 `undefined`
- 編輯頁：資料載入完成後用 `reset(data)` 一次設定，**不要**逐欄 `setValue`
- 用 `useWatch`，不用 `watch()` 回傳值做訂閱
- 送出前把表單值轉成 API payload（`toPayload()`）：
  - 空字串的選填欄位 → 不送或送 `null`（依 API 定義），**不要送 `undefined` 或 `''`**
  - 不要把顯示用欄位（例：分類名稱）混進 request body
  - 只在前端比對的欄位（例：確認密碼）要移除
- 送出中 `disabled`，避免重複送出

## 3. Enter 鍵誤送出

單行 `<input>` 在 `<form>` 內按 Enter 會觸發提交，填到一半就送出很容易建錯資料。

- 表單送出一律靠按鈕點擊
- 做成全域攔截（例 `useGlobalEnterGuard()`，掛在 `App.tsx`）：只攔 `<form>` 內 `<input>` 的 Enter；IME 組字中放行；textarea、按鈕、checkbox 不受影響
- 掛上後頁面**不要**再各自加 `onKeyDown` 擋 Enter

## 4. Radix Select（shadcn Select）+ React Hook Form（CRITICAL）

Radix Select 初始化時可能觸發 `onValueChange('')`，把 `reset()` 設好的值清掉。

```tsx
// ✅
const categoryId = useWatch({ control, name: 'categoryId' });   // 放元件頂層，不放條件渲染裡
<Select
  value={categoryId || undefined}                                // 空值傳 undefined，不傳 ''
  onValueChange={(v) => { if (v) setValue('categoryId', v, { shouldDirty: true }); }}
>

// ❌
<Select value={watch('categoryId')} onValueChange={(v) => setValue('categoryId', v)}>
```

- 最好包成共用 `<FormSelect>` 統一處理
- 呼叫端確保 value 在 options 內，對不到就傳 `null` / `undefined`

## 5. 「有沒有改過」的判斷基準（CRITICAL）

- 「已存基準」交給 RHF：載入完成、存檔成功時呼叫 `reset(values)`；判斷用 `formState.isDirty` / `dirtyFields`
- ❌ 不要自己維護一份 baseline state，也不要寫 `if (!isDirty) setBaseline(currentValue)`：watch 的值與 isDirty 是兩條獨立訂閱，會差一個 render，**一次性寫入**（貼上、瀏覽器自動填入、程式 `setValue`）會被誤當成基準
- 驗收時要測「貼上」與「自動填入」，不能只手打

## 6. Dialog / Modal

- 一律接 `onOpenChange={(open) => !open && onClose()}`，否則右上角 X 與 Esc 關不掉
- 表單 Dialog：點外部**不關閉**（避免誤觸丟失內容），Esc 與 X 可關閉；有未存內容時先確認
- 表單 Dialog 內送出：`<form onSubmit={handleSubmit(onSubmit)}>`
- 開啟時聚焦交給 Radix 預設，不手寫 `autoFocus`
- 手機上較長的表單改用全螢幕頁面或底部抽屜，不要硬塞 Dialog
- 確認型 Dialog（作廢、刪除）：標題寫動作，內文寫後果，確認按鈕用 destructive 樣式並寫明動作（「作廢這張發票」）

## 7. 數字與金額輸入

- 金額用共用 `<MoneyInput>`：`inputMode="decimal"`、以字串保存、限制小數位數、禁止負號
- 不用 `<input type="number">` 輸入金額（滾輪會改值、接受 `e`、值是 number）
- 日期用共用 `<DateInput>`，值為 `YYYY-MM-DD` 字串，預設今天（業務時區）
