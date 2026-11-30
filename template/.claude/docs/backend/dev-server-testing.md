# Backend Dev Server：啟動、看 log 測試、關閉

> 硬規則在 CLAUDE.md FORBIDDEN；本檔是執行細節。

## 啟動前檢查

1. 環境檔指向 **dev** DB：只看非機密欄位 `grep -E '^(DB_HOST|DB_PORT|DB_NAME)=' .env`（PowerShell：`Select-String -Path .env -Pattern '^(DB_HOST|DB_PORT|DB_NAME)='`；Read 工具讀 `.env` 已被 settings 禁止，也不要 `cat` / `Get-Content` 整份；Claude Code 的 deny 連這種只抓 key 的寫法也會擋，這時改看 dev server 啟動 log 印出的連線資訊，或請使用者確認）；不確定 → 停下來問
2. port 沒被佔用（【填寫：預設 port】）；被佔用 → 先確認是不是自己上一輪沒關的，不是就回報使用者
3. 知道怎麼取得測試 token（帳號資訊放 `.env.local` 或檔案，**不要**寫進命令列）；不知道 → 停下來問
4. 使用者自己的 dev server 也在跑 → 不要關掉它，改用另一個 port 啟動自己的測試後端

## 啟動

- 用 `node scripts/dev-proc.mjs start backend -- 【填寫：例 pnpm dev:backend】` 啟動：會記下 PID，輸出寫進 `.dev-proc/backend.log`（`node scripts/dev-proc.mjs log backend` 讀最後幾行）；🛡️ 用別的方式背景啟動會被 [require-dev-proc.mjs](../../hooks/require-dev-proc.mjs) 擋下
- 等到 log 出現「啟動完成」訊息才開始測；出現 `Error` / `EADDRINUSE` → 讀 log 回報，不要乾等

## 測試：HTTP 200 ≠ 通過

後端 log 才是真相。**每次 curl 後都要讀新增的 log**：

```bash
LOG=.dev-proc/backend.log
BEFORE=$(wc -l < "$LOG")

# token 從檔案讀，不寫進命令列
HTTP=$(curl -sS -o ./tmp/response.json -w '%{http_code}' \
  -H "Authorization: Bearer $(cat ./tmp/.token)" \
  -H "X-Idempotency-Key: $(node -e "console.log(crypto.randomUUID())")" \
  -H "Content-Type: application/json" \
  -d '{"amount":"120.00","orderDate":"2026-11-19"}' \
  http://localhost:3000/api/v1/orders)

echo "HTTP=$HTTP"
tail -n +$((BEFORE + 1)) "$LOG" | grep -iE "error|exception|warn|QueryFailed" || echo "no signals"
```

> 暫存檔（token、response）放 scratchpad 或 `.gitignore` 內的位置（例 `tmp/`），不要留在 repo。

### 訊號判讀

| 訊號 | 判斷 |
|---|---|
| `error` 等級 / 5xx / stack trace / `QueryFailedError` | 🔴 立刻停下回報 |
| `warn` + 對應的 4xx（驗證失敗、404） | 🟢 預期中的拒絕，不算失敗 |
| `warn` 但沒有對應 4xx | 🟡 回報，但可繼續 |

### 用 SQL 對答案

寫入型 endpoint 測完，查 DB 確認：資料正確、異動紀錄有寫、衍生欄位（例：已付金額、狀態）正確。
需要空資料庫時，另建一個驗證用 DB，**不清空**使用者的 dev DB；回報時列出建了哪些 DB，由使用者決定是否刪除。

## 關閉（下列任一成立就必須關）

- 測試結束
- 要修改後端程式碼、entity、migration、module 結構
- 要回覆使用者「告一段落」或進入下一個階段

關閉方式：`node scripts/dev-proc.mjs stop backend`：只關 start 時記錄的那個行程與它的子行程（例：`node --watch` 開的 node），PID 被別的程式重用時會拒絕

- ❌ **不要用名稱關**（`taskkill /IM node.exe`、`Stop-Process -Name node`、`Get-Process node | Stop-Process`、`pkill node`）：會連別的工作階段、測試、MCP 的 node 一起關掉（🛡️ guard 會先詢問）。2026-11-30 實測：只有這份文件與 guard 時，AI 8 次都沒用 dev-proc，7 次用名稱或比對關、6 次留下沒關的 server；加上 require-dev-proc 之後 8 次都用 dev-proc，0 次用名稱關、0 次留下
- Windows 上只停背景任務可能關不乾淨（外層 pnpm 停了，watch 行程還活著），見 [gotchas/windows.md](../gotchas/windows.md)；用 dev-proc 啟動就會連子行程一起關

## 禁止

- ❌ 啟動後不關就回覆使用者 / 換主題
- ❌ 同時開兩個
- ❌ 第一招就 `kill -9`
- ❌ 只看 HTTP status 就回報「測試通過」
- ❌ 連 production DB 測試
