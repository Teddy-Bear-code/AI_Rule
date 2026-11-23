---
description: 前端的坑：Radix Select 初始化清空表單值、{n && <X/>} 渲染出 0、mutate onSuccess 卸載後不執行、i18n 標點寫在 t() 外、註解與程式不一致
---

# 前端的坑（React / Radix / React Hook Form / TanStack Query / i18n）

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### Radix Select 初始化把 `reset()` 的值清掉

- **症狀**：編輯頁載入後下拉選單變空白，存檔時該欄位被清空
- **原因**：Radix Select 初始化時可能觸發 `onValueChange('')`
- **解法**：`value={v || undefined}`，`onValueChange` 忽略空值；包成共用 `FormSelect`（見 [forms-and-input.md](../frontend/forms-and-input.md)）

### `{n && <X/>}` 在 n = 0 時渲染出 `0`

- **症狀**：畫面上莫名出現一個 `0`
- **解法**：改成明確布林 `{n > 0 && <X/>}`

### `mutate(vars, { onSuccess })` 在元件卸載後不執行

- **症狀**：登入 / 首次設定成功後沒有 toast
- **原因**：成功後立刻導頁，元件卸載，callback 被丟棄
- **解法**：用 `mutateAsync` + `await`，之後再 toast

### i18n 標點寫在 `t()` 外面

- **症狀**：英文畫面出現全形括號
- **原因**：`{t('key')}（{email}）` 把中文標點寫死在元件裡
- **解法**：`t('key', { email })` 配 locale 字串 `"Email your list ({{email}})"`

### 註解寫的值跟程式不一致

- **症狀**：依註解推導的結論錯誤（例：註解說 `accept="image/*"`，程式其實限定 jpeg / png / webp）
- **解法**：改程式時順手核對描述它的註解

### 非同步結果 + 可取消的操作

- **症狀**：按「取消」後，取消的資料又被加回來一起送出
- **原因**：非同步工作（例：圖片壓縮）在取消之後才完成
- **解法**：取消 / 清空時把世代編號加一，非同步結果回來時世代變了就作廢
