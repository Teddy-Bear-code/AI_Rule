# PWA 與靜態資源

> 只有手機 app 是 PWA；桌機是一般網頁，不註冊 service worker。專案沒有 PWA 就刪掉本檔。

## 1. 範圍（建議第一版）

| 項目 | 第一版 | 說明 |
|---|---|---|
| 可安裝到主畫面 | ✅ | manifest + icons + service worker |
| App 外殼離線可開 | ✅ | precache build 產物，離線時顯示提示 |
| 離線讀取資料 | ❌ | 業務資料以 server 為準，避免顯示過期資料 |
| 離線新增（同步佇列） | ❌ | 衝突處理複雜，需求明確再做 |
| 推播通知 | ❌ | iOS 需安裝成 PWA 才支援 |

## 2. 技術選型

- `vite-plugin-pwa`（Workbox），`registerType: 'prompt'`
- **API 回應不進 service worker cache**（`/api/**` 一律 `NetworkOnly`）
- 只 precache 前端 build 產物

## 3. 新版本更新流程（CRITICAL）

使用者把 PWA 開著不關，常一直跑舊版。

- 偵測到新版 service worker → 顯示「有新版本」+「立即更新」按鈕
- 使用者按下 → `updateServiceWorker(true)` → 重新載入
- **不要**在使用者填表單時自動 reload（會丟失輸入）
- 在畫面某處（例：「更多 → 關於」）顯示 build 版本，方便確認是否已更新

## 4. HTTPS 是必要條件

- PWA 安裝與 service worker 只在 **HTTPS** 或 `localhost` 生效
- 用區網 IP（`http://192.168.x.x`）開啟**無法安裝 PWA**
- 【填寫：部署的 HTTPS 方案】
- service worker 只在 production build 後生效，用 `preview` 測

## 5. 靜態資源放哪裡（CRITICAL）

```
要加圖片 / icon / 字型？
├─ URL 可以變（沒有人從外部寫死引用）→ 99% 的情況
│    放 src/assets/，用 import 引用 → 檔名帶 hash，換版自動失效舊快取
└─ URL 必須固定 → PWA manifest icons、favicon.ico、apple-touch-icon、robots.txt
     放 public/
```

- `public/` 的檔案換內容時 URL 不變，瀏覽器 / CDN / service worker 會一直用舊的；**有疑慮就放 `src/assets/`**
- 看到 `<img src="/xxx.png">` 這種斜線開頭的寫死路徑要警覺

## 6. iOS 注意事項

- `apple-touch-icon` 要另外提供（180×180 PNG）
- `<meta name="apple-mobile-web-app-capable" content="yes">` 與 status bar 樣式
- iOS 的 PWA storage 可能被系統清除 → 重要資料不要只存在前端
- 底部 home indicator：bottom tab bar 加 `padding-bottom: env(safe-area-inset-bottom)`

## 7. 驗證清單

- [ ] DevTools → Application → Manifest 無錯誤，可安裝
- [ ] 離線開啟：顯示 App 外殼 + 離線提示，不是白畫面
- [ ] 部署新版後：舊分頁出現更新提示，按下後為新版
- [ ] iPhone Safari「加入主畫面」後圖示、啟動畫面、safe area 正常
