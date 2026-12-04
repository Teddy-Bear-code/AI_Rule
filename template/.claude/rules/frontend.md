---
description: 前端共用規則（桌機 frontend 與手機 mobile 都適用）
paths:
  - "frontend/**"
  - "mobile/**"
  - "packages/*/src/**"
---

# Frontend Core Rules

> 【填寫：技術棧，例 React + Vite + TypeScript + Tailwind + shadcn/ui + TanStack Query + Zustand + React Hook Form + zod】
> 手機專屬規則見 [mobile.md](mobile.md)。

## 規範等級

| 標籤 | 意思 |
|---|---|
| `CRITICAL` | 已知踩坑的唯一可行解，直接照做 |
| `MUST USE`（共用元件） | 預設用既有元件；要偏離先列選項問使用者，不自行判斷「不適用」 |
| 一般建議 | 依情境判斷 |

## ⚠️ 高風險功能必讀

| 功能 | 必讀 | 不讀會壞 |
|---|---|---|
| 新頁面 / 新功能 / 明顯改版 | [ui-mockups.md](../docs/frontend/ui-mockups.md) | 沒給使用者選就做 |
| 表單、Select、搜尋框、Dialog | [forms-and-input.md](../docs/frontend/forms-and-input.md) | 中文輸入法壞掉、值被清空、誤送出 |
| 寫入型操作 | [idempotency-and-locking.md](../docs/shared/idempotency-and-locking.md) | 連點重複建立 |
| 金額 / 日期顯示 | [money-and-time.md](../docs/shared/money-and-time.md) | 金額誤差、差一天 |

## UI/UX 設計流程（MANDATORY）

1. 新頁面、新功能、明顯改版：先做**至少 3 種**方案的 mockup 讓使用者選或混搭；**選定前不寫該畫面的程式**
2. 實作完成後、刪 mockup 前：確認**沒有改這邊壞另一邊**（列出改到的共用元件的所有使用者並實測）＋**確實落實選定方案**（逐項對照 ✅）
3. ❌ mockup 不進版控（放 `tmp/mockups/`，`tmp/` 在 `.gitignore`）

## UI 套件（CRITICAL）

- ✅ 【填寫：例 Tailwind + shadcn/ui；Icon 只用 lucide-react】
- ❌ 不引入其他 UI / icon 套件（Bootstrap、MUI、Ant Design、Font Awesome）
- 寫新元件前先找 `components/common/` 有沒有可用的，**不要重複造**
- 顏色用主題 token（`bg-background`、`text-foreground`、`bg-primary`）；❌ 任意色值 `bg-[#...]`、inline style 色彩
- className 組合用 `cn()`，不用樣板字串串接

## API 型別（CRITICAL）

- API 型別一律來自產生的型別（`pnpm gen:api`），或以實際 curl 回應為準
- 回應與型別不一致 → **先回報問題**，不要用 `as` 硬轉
- ❌ 憑 entity 欄位名猜 API 回傳 key；❌ 手寫後端 DTO 型別或 enum 字串聯集
- ❌ 在 render 中直接呼叫 API；頁面不直接用 axios / fetch，一律經共用 API client
- request body 不混入顯示用欄位，送出前用 `toXxxPayload()` 轉換；不送 `undefined`

## State Management（CRITICAL）

| 狀態類型 | 放哪裡 |
|---|---|
| 分頁、排序、篩選、搜尋字 | **URL search params**（可分享、可返回） |
| Server 資料 | **TanStack Query** |
| 表單輸入值與驗證 | **React Hook Form** + zod schema |
| 純 UI 偏好（sidebar 收合） | **Zustand** |

- queryKey 包含 queryFn 用到的所有變數，用 key factory / `queryOptions()` 集中定義
- 篩選變更時回到第 1 頁；列表換頁用 `placeholderData: keepPreviousData`
- mutation 成功後 invalidate 相關 query（列表、詳情、彙總）；頁面不再另外 `refetch()`
- 全域 query 預設值只在一處設定，個別 query 不覆寫
- ❌ Zustand store 內呼叫 API、導頁、操作 DOM；❌ 把 server 資料複製進 Zustand / useState

## 生命週期（CRITICAL）

> 依賴陣列漏掉值，畫面會拿舊資料做事（例：切換客戶後，送出的還是上一個客戶的 ID）

- 讀 server 資料用 TanStack Query；❌ 在 `useEffect` 裡 fetch 再 `setState`（沒處理競態，晚到的舊回應會蓋掉新資料）
- 從 props / state 算得出來的值，render 時直接算（太耗時才用 `useMemo`）；❌ 用 `useEffect` + `setState` 同步
- 使用者操作引起的事（送出、導頁、toast）寫在事件處理裡，不寫在 `useEffect`
- 依賴陣列列出 effect 用到的所有值；不想每次重跑 → 把函式移進 effect、用 `useCallback` / `useMemo` 穩定參考，或改用上面的做法
- ❌ 用 `eslint-disable` 關掉依賴檢查（🛡️ commit 時擋下，見 [code-checks.md](../docs/shared/code-checks.md)）
- 表單初始化：資料載入完成後 `reset(data)` 一次（見 [forms-and-input.md](../docs/frontend/forms-and-input.md)）
- `useEffect` 裡開的 timer、訂閱、事件監聽，在 cleanup 移除；請求用 `AbortController` 或 queryFn 的 `signal` 取消
- ESLint 用現成規則：`react-hooks/rules-of-hooks`、`react-hooks/exhaustive-deps` 設成 `error`；用 TanStack Query 時加 `@tanstack/eslint-plugin-query` 的 recommended（含 `@tanstack/query/exhaustive-deps`）。還沒裝 → 照 FORBIDDEN 先問使用者

## 表單送出

- 送出按鈕：`disabled={form.formState.isSubmitting || mutation.isPending}`
- 成功後畫面會被卸載的操作：用 `mutateAsync` + `await` 後再 toast（`mutate` 的 `onSuccess` 在卸載後不會執行）
- 後端欄位錯誤對應回表單欄位；沒有對應欄位時顯示在表單上方
- 寫入用 `useMutation`（`isPending`），不自建 loading state

## 頁面必備狀態

- **Loading**：骨架或 spinner（不要整頁空白）
- **Error**：使用者看得懂的訊息 + 重試按鈕；錯誤訊息經共用 `getErrorMessage()`，不直接顯示 `error.message`
- **Empty**：說明為什麼是空的 + 下一步動作
- **權限不足**：隱藏或 disable，**disabled 按鈕要有原因提示**（tooltip）

## 寫入操作

- 送出中：按鈕 loading + disabled，防重複送出
- 成功：toast + 刷新相關資料 + 導向合理畫面
- 失敗：顯示後端的 `message`；409 `VERSION_CONFLICT` 提示「資料已在其他地方被修改，請重新載入」
- 刪除 / 取消等不可逆操作：確認對話框寫清楚後果（用共用 ConfirmDialog，不用 `window.confirm()`）
- Idempotency key 由 API client interceptor 統一注入，頁面不要自己產生

## 金額與日期

- 格式化與正規化一律用共用工具（例 `formatMoney()`、`formatDate()`、`today()`）
- 金額以字串保存，不轉 `number` 運算；正負向金額（例：付款 / 退款）用顏色 + 正負號或文字**同時**表示
- 日期輸入用共用 `DateInput`，不直接寫 `type="date"`

## 導航與文案

- 從列表進詳情再返回，要保留原本的篩選與分頁（URL 狀態）
- 表單存檔後導向詳情用 `navigate(path, { replace: true })`
- 按鈕寫動作與對象：「新增訂單」「確認付款」，不要只寫「送出」「OK」
- 狀態顯示中文；錯誤訊息說明原因與下一步

## 無障礙與鍵盤

- 所有互動元件可鍵盤操作；icon 按鈕要有 `aria-label`
- Dialog 要有標題（可只給螢幕閱讀器）；Esc 可關閉
- 不靠 hover 才看得到重要資訊

## 靜態資源

- 圖片放 `src/assets/` 用 import（檔名帶 hash）；只有 favicon、PWA icons、`robots.txt` 這類固定 URL 的放 `public/`

## i18n（有多語系才需要，沒有就刪掉）

- 使用者可見文字一律走 `t()`；key 用字面值，各語系 key 一致
- 標點與插值放進 locale 字串（`t('key', { email })`），不要在元件裡把標點寫在 `t()` 旁邊
- locale 檔**依功能拆**：每個功能一個檔（例 `locales/zh-TW/order.json`；取字照專案既有的寫法，例 i18next 是 `t('order:title')`），共用的字放 `common.json`；❌ 每個語系只有一個大檔。新功能新增自己的檔並在 i18n 設定（namespace、loader）註冊，各語系的檔名與 key 一致（多人同時開發不會在同一個大檔衝突，也能跟著功能一起刪、按頁面載入）。既有專案已是單一大檔就沿用，要改先問使用者

## File Size

- `.ts/.tsx` ≤350 行、`.css` ≤300 行、function ≤50 行
- 拆法：JSX 區塊抽成同檔小元件、送出 / 狀態邏輯抽成 hook；只搬位置不改行為
