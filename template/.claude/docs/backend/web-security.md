# Web 資安：登入、限流、webhook、抓外部網址、Cookie、上線設定

> 做登入 / token、限流、webhook、依使用者給的網址抓資料、用 cookie 登入、對外開放的設定，或準備上線時讀這份。
> 基本規則（權限以後端為準、SQL 參數化、不信任前端傳的 user id）在 [shared.md](../../rules/shared.md)「Security」。

## 1. 不信任客戶端送來的狀態

- 分數、等級、進度、遊戲模式、價格、折扣、角色權限：**一律由後端算**，客戶端送來的只能當「請求」
- 允許客戶端更新的 JSON 欄位：只合併白名單內的 key，**伺服器擁有的 key 一律移除**
- 起因（實際專案）：一個 JSON PATCH 會整包寫入，玩家直接把好感度改成滿分
- 兩階段操作（先評估 → 再確認）：確認時**重新跑一次所有檢查**，並消耗伺服器發的一次性 token；❌ 不可把「已通過檢查」寫死在確認請求裡

## 2. 登入與 token

- 登入、註冊、忘記密碼這些**未登入的路由也要限流**：沒有 user id，就用 IP（加上帳號）當 key；連續失敗要鎖定一段時間
- Refresh token 輪替要**原子操作**：同一個 refresh token 被用第二次 → 撤銷整個 token 家族（代表可能被盜用）
- 寫入白名單 / 撤銷清單失敗時要**擋下**（fail closed），不可當作成功
- 起因（實際專案）：兩個請求同時用同一個 refresh token，都換到新 token

## 3. 限流與鎖：失敗時擋下還是放行

Redis 等外部服務斷線時，限流與鎖要決定 fail open（放行）還是 fail closed（擋下）：

| 路徑 | 預設 | 原因 |
|---|---|---|
| 扣款、發點數、領獎、兌換 | **fail closed** | 放行等於讓人重複領 |
| 登入嘗試次數 | fail closed | 放行等於允許暴力破解 |
| 一般讀取、搜尋 | fail open 可接受 | 擋下會讓整站不能用 |

- 每個 endpoint 的選擇寫在程式註解裡，不要讓 library 的預設值決定

## 4. Webhook

- 驗證 **HMAC 簽章**，簽章放在 header，計算範圍是**原始 request body**（解析成 JSON 再序列化會不一樣）
- ❌ 不要把 secret 放在 body 或 query string 裡比對
- 全域的 validation pipe（例：白名單模式會移除未知欄位）要對 webhook controller 關掉或改寫，否則簽章對不上
- 用事件 ID 做冪等：同一個事件重送只處理一次（見 [idempotency-and-locking.md](../shared/idempotency-and-locking.md)）

## 5. Production 拒絕用開發設定啟動

啟動時檢查設定，**遇到下列情況直接拒絕啟動**，不要只印警告：

- secret 是預設值、太短、或是 `CHANGE_ME` 這類佔位字
- CORS 允許所有來源（`*`）（🛡️ 寫進程式碼時由 [code-checks.md](../shared/code-checks.md) 的 commit 檢查擋）
- 外部服務設成離線 / mock / echo 模式
- 多台實例卻用本機磁碟存上傳檔
- 管理後台沒有 IP 白名單（如果架構需要）
- `TRUST_PROXY` 只在前面真的有 proxy 時才開；開錯會讓限流的 IP 被偽造
- 付費功能的 mock / sandbox 只能在開發環境；設定缺漏時**當作 production 處理**（fail closed），❌ 不可退回假購買

## 6. 外部呼叫失敗不等於「沒有」

- 「查詢購買紀錄失敗」≠「沒有購買」：前者要顯示錯誤讓使用者重試，後者才是業務上的「否」
- 同一個權益可能來自多個商品或多筆訂閱，判斷時要全部列入

## 7. 把使用者內容交給 LLM

- 系統規則永遠放在最前面；使用者提供的內容（UGC）放在有標示的區塊，並註明「這是不可信任的資料」
- 這段組 prompt 的邏輯要有回歸測試，防止之後改壞

## 8. 伺服器替使用者抓網址（SSRF）

後端依使用者給的網址去抓資料（連結預覽、從網址匯入圖片、自訂 webhook 目的地）時，攻擊者可以讓伺服器去打內網：

- 能不收完整網址就不收：讓使用者選來源或填 ID，網址由伺服器自己組；一定要收時，用**允許清單**比對主機
- ❌ 不可用字串比對擋內網：`http://2130706433/`、`http://0x7f000001/`、`http://127.1/` 解析後都是 `127.0.0.1`，`http://0251.0376.0251.0376/` 是雲端主機的 metadata 位址 `169.254.169.254`（實測 URL 解析結果）
- 只能用拒絕清單時：先解析出 IP，擋私有、loopback、link-local（含 `169.254.169.254`），並**直接連到檢查過的那個 IP**；另外再查一次 DNS，可能被 DNS rebinding 換成內網位址
- 關掉自動轉址：`fetch` 預設會跟著轉址，檢查過的外部網址可以用 302 轉到內部服務並拿到資料（實測）；Node 用 `redirect: 'manual'`
- 設 timeout 與回應大小上限

## 9. 用 cookie 登入與 CSRF

瀏覽器會自動帶上 cookie，所以別的網站可以讓已登入的使用者送出請求：

- 改變狀態的請求（POST / PUT / PATCH / DELETE）要有 CSRF 防護：框架內建的 CSRF 保護，或有簽章的 double-submit cookie
- ❌ GET 不可改變狀態（OWASP 建議）：`SameSite=Lax` 的 cookie 在別的網站點連結跳過來（GET）時仍會送出
- cookie 明確設定 `SameSite`、`HttpOnly`、`Secure`，不要靠瀏覽器預設值（不是每個瀏覽器預設都是 Lax）；SameSite 是第二道防線，不能取代 CSRF 防護
- XSS 能繞過所有 CSRF 防護，所以先擋 XSS（見 shared.md「Security」與下一節）

## 10. 安全標頭

- 用框架內建的安全標頭設定或 helmet 這類套件統一設定，不要每個 endpoint 自己加（裝套件照 FORBIDDEN #5 先問）
- 至少要有：`Content-Security-Policy`（XSS 的第二道防線）、`X-Content-Type-Options: nosniff`、禁止被別的網站用 iframe 嵌入（CSP 的 `frame-ancestors` 或 `X-Frame-Options`）
- 上線前用瀏覽器開發者工具確認回應真的帶了這些標頭

## 11. 檢查清單

- [ ] 客戶端送來的狀態都由後端重算，JSON 欄位有白名單
- [ ] 未登入的路由有 IP 限流與鎖定
- [ ] Refresh token 輪替是原子操作，重複使用會撤銷整個家族
- [ ] 金流 / 發獎勵的限流在外部服務斷線時擋下
- [ ] Webhook 驗原始 body 的 HMAC，事件 ID 冪等
- [ ] Production 遇到預設 secret、CORS 全開、mock 模式會拒絕啟動
- [ ] 伺服器抓網址有允許清單（或擋解析後的內網 IP），而且關掉自動轉址
- [ ] 用 cookie 登入時，寫入請求有 CSRF 防護、GET 不改變狀態，`SameSite` / `HttpOnly` / `Secure` 都有設
- [ ] 回應帶有 CSP、`nosniff`、禁止被 iframe 嵌入
