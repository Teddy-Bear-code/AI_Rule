# 原生 App 的發佈：OTA、上架、建置

> 推 OTA 更新、送審上架、設定建置環境之前讀這份。規則摘要在 [mobile-native.md](../../rules/mobile-native.md)。
> 這些操作都是**直接影響所有使用者**而且很難收回的：🛡️ `eas update`、`eas submit`、`eas build` 的 production profile（消耗建置額度、無法取消）、`fastlane` 上架指令由 guard hook 先詢問。

## 1. OTA 更新（JS 熱更新）

OTA 只能更新 JS 與資源，**原生部分要和使用者手上的版本相容**：

- 推之前比對原生指紋（fingerprint / runtime version）與目標版本是否一致
- 新增原生目錄或原生資源時，要加進指紋的計算來源；prebuild / CI 產生的檔案要排除，只跟工具有關的檔案（npm scripts、`.gitignore`）也要排除
- 起因（實際專案）：指紋算錯，結果不是使用者默默收不到更新，就是 JS 被推到不相容的版本上

### 不可以走 OTA 的

- ❌ **裝置上的資料庫 schema migration**：OTA 可以退回，裝置上的資料庫不能 → 會遺失資料；CI 要比對「實際的 migration 路徑」與商店版本
- ❌ 新功能、價格、付費牆的改動：商店規範只允許 OTA 修 bug
- 起因（實際專案）：檢查 migration 的 CI 步驟檢查的是一個不存在的目錄，一直都是空跑

### 怎麼推

- 先推到 preview 頻道驗證，再分階段推到 production，事先寫好退回方式
- 指令與環境變數照 CI 的設定**複製**，❌ 不要憑記憶打

## 2. 上架

- 商店版本**只能往前**，沒辦法把 binary 退回上一版：事先規劃分階段上架、暫停條件、當天的 hotfix 流程
- build number 交給雲端自動遞增，❌ 不要手動改
- 送審說明只描述**送審版本**實際有的行為
- 商店關鍵字的長度限制是**位元組**（中文一個字佔 3 個位元組），不是字數
- App 名稱在商店是全域唯一的，別人保留但還沒上架的名稱也算
- 截圖尺寸以**目前**商店後台的要求為準，❌ 不要憑記憶
- 隱私權政策、商店文字要和實際功能一致；移除功能時，字串、路由、規格文件與商店文字在**同一個變更**裡一起清掉

## 3. 建置環境

- 雲端建置與 OTA 只從**乾淨、真實的 `node_modules`** 執行；❌ 不要用 symlink / junction 的工作目錄（工具解析到的路徑會不一樣）
- 開了混淆的 release build 要保留 mapping 檔，當成建置產物存起來，否則當機紀錄看不懂
- Android 簽署金鑰（keystore）要**另外備份**：遺失就再也無法更新同一個 App
- Windows 上的原生建置問題（非 ASCII 路徑、Gradle 記憶體）見 [gotchas/windows.md](../gotchas/windows.md)

## 4. 檢查清單

- [ ] OTA：指紋與目標版本一致；沒有包含裝置資料庫的 migration；只修 bug
- [ ] OTA：先 preview，再分階段 production，退回方式寫好了
- [ ] 上架：release build 在實機測過；權限與白名單一致；原生字串每個語系都有
- [ ] 上架：送審說明只描述這個版本；商店文字與實際功能一致
- [ ] 建置：乾淨的 `node_modules`、CI 的環境變數照抄、mapping 檔與 keystore 有備份
