---
description: 手機 PWA（mobile/）專屬規則；專案沒有手機版就刪掉本檔，原生 App 改用 mobile-native.md
paths:
  - "mobile/**"
---

# Mobile（手機 PWA）Core Rules

> 先讀 [frontend.md](frontend.md)。本檔只放**手機專屬**規則。
> 手機版**不是**桌機版縮小：功能相同，畫面與操作流程重新設計。

## ⚠️ 必讀

| 功能 | 必讀 | 不讀會壞 |
|---|---|---|
| PWA、更新、離線、靜態資源 | [pwa.md](../docs/mobile/pwa.md) | 使用者卡在舊版、白畫面 |

## 與桌機的界線

- ❌ 不 import `frontend/` 的任何東西；桌機元件（DataTable、Sidebar 等）不搬過來用
- 兩個 app 都需要且與畫面無關的邏輯（API、query hooks、schema、金額日期工具）放共用套件【填寫：套件名，沒有就刪】

## 版面

- 設計寬度 360–430px；最小支援 320px；**不可出現整頁水平捲動**
- 每個畫面一個主要目的；主要動作放底部固定按鈕列（拇指可及）
- 清單用卡片，**不用表格**；長清單用無限捲動，不用頁碼
- 篩選、選擇器、短表單用底部抽屜；長表單用全螢幕畫面或高抽屜（送出按鈕固定在底部）
- 詳情單欄，由上往下：重點數字 → 資訊 → 明細

## 觸控與輸入

- 觸控目標 ≥ 44×44px；相鄰按鈕間距 ≥ 8px
- 金額輸入用 `inputMode="decimal"`，不跳完整鍵盤
- 不用 hover、右鍵、長按作為唯一操作方式
- ❌ 不做滑動刪除（容易誤觸）；刪除 / 取消放詳情畫面並確認
- 輸入框聚焦時，虛擬鍵盤不可遮住輸入框與儲存按鈕

## Safe area

- `index.html` viewport 加 `viewport-fit=cover`
- 底部 tab bar / 按鈕列加 `padding-bottom: env(safe-area-inset-bottom)`；頂部加 `env(safe-area-inset-top)`

## 效能

- 每個 screen 用 `React.lazy` 分割；首頁要快
- 驗證時用 DevTools 限速「Fast 4G」+ 實機至少一台

## 連線狀態

- 離線：顯示離線提示，寫入按鈕 disable 並說明「目前離線，無法儲存」
- 連不到伺服器：錯誤畫面寫明原因與下一步（【填寫：例「請確認 VPN 已連線」】）+ 重試
