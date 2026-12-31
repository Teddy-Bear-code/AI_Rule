---
description: 全平台共用規則（驗證、Git、型別同步、安全、時間金額、測試、錯誤處理）
---

# Shared Development Rules

> 沒有 `paths`，每次對話都會載入，請保持精簡。範例與原因放 `.claude/docs/`。

## 改完 code 的驗證（MUST）

| 改了什麼 | 必跑 |
|---|---|
| backend | 【填寫：例 `pnpm --filter backend typecheck` + `build`】 |
| frontend / mobile | 【填寫：例 `pnpm --filter <app> check` + `build`】 |
| 共用套件 | 【填寫】，**再跑所有使用它的 app 的 check** |
| controller / DTO | `pnpm gen:api`，產物與 API 變更同一個 commit |
| migration | 見 [database.md](database.md) |
| 後端 endpoint | 實際 curl 打過，**並且讀伺服器 log** |
| `CLAUDE.md`、`.claude/**` | 自動同步到 `.cursor/`（hook）；其他「改 A 要更新 B」見 [rules-maintenance.md](../docs/shared/rules-maintenance.md)「同步對照表」 |

- 驗證全部通過才能回報「完成 / 可以測了」；有失敗就如實貼出錯誤輸出
- `check`（tsc / lint）抓不到 build 期才會壞的問題（動態 import、循環匯入、service worker），build 是驗證的一部分
- 【填寫：本專案有沒有 CI？沒有就寫「沒有 CI，不要寫『CI 會擋』這種前提」】

**MUST NOT**：
- ❌ commit dead code、註解掉的程式碼區塊、`.env` 或任何機密
- ❌ 用 `--no-verify` 繞過 git hook
- ❌ 為了通過而放寬檢查：跳過測試（`.only`、`.skip`）、加 `eslint-disable` / `@ts-ignore`、調低門檻、把失敗改成警告；真的需要就先問使用者（🛡️ 信任模式下 commit 時擋，見 [trust-ladder.md](../docs/shared/trust-ladder.md)）

## Git

- Branch：`main`（可上線）、`feat/*`、`fix/*`、`docs/*`、`chore/*`；PR 的 base 不是 `main`（例：長期的整合分支）→ 先跟使用者確認，並講好什麼時候合回 `main`：CI、branch protection、push 到 `main` 的詢問都只認 `main`，在整合分支上全部沒作用（實地回報：工作幾週都留在整合分支）
- Commit message 用 Conventional Commits：`feat:` / `fix:` / `refactor:` / `docs:` / `chore:` / `test:` / `perf:`（🛡️ type、冒號後的空格、主旨的 BOM 由 commit-msg hook 擋；程式超過 40 個檔案或 5000 行要在內文寫「不拆：原因」）
- **scope 寫「功能」不寫「目錄」**：✅ `feat(order):`、`fix(ci):` ❌ `feat(frontend):`、`fix(backend):`（🛡️ 子專案目錄名稱由 commit-msg hook 擋）
- 內文用繁體中文，寫「做了什麼」與「為什麼」
- **每個 commit 都要能單獨 `git revert`**：程式＋它引用的新檔、DTO＋產生的型別、migration＋對應文件放同一個；不同功能、部署腳本、規則文件、純刪死碼分開。細節見 [commit-split.md](../docs/shared/commit-split.md)
- `git add` 逐一指定檔案，不用 `git add -A` / `git add .`（避免帶進 mockup、暫存檔）；git 寫入（`add`、`commit`、`push`）接在別的指令後面一律用 `&&`；前面有管線（`… | tail`）先 `set -o pipefail`。❌ 用 `;` 或換行接在可能失敗的指令後面（實地回報：commit 被 pre-commit 擋下，下一行的 push 照樣執行）
- ❌ 不自行 commit、不加 AI 署名（見 CLAUDE.md FORBIDDEN）

### 與遠端同步（MANDATORY）

> 起因：另一台電腦已經 push 新進度，本機沒有 fetch 就在舊進度上開工，結果大量檔案衝突，還產生重複的 migration。

1. **開始任何會修改檔案的工作前**：`git fetch` → `git status -sb`；顯示 `behind N` → **先停下來回報使用者**（列出 `git log HEAD..origin/<branch>`），不要在舊的基礎上開工（🛡️ session 開始時由 [check-remote-on-start.mjs](../hooks/check-remote-on-start.mjs) 自動 fetch，落後就提醒）
2. **push 前**：再 `git fetch` 一次；`behind N` → 先合併、解決衝突、重跑驗證再 push；❌ 不可 force push
3. **多個 agent / session 同時改**：開工不用等，merge 才排隊；版本號、CHANGELOG 版本、lockfile、migration 留到 merge / 發版時才決定；要等對方就直接講（不能互傳訊息就回報使用者），每次等待都有時限；❌ 兩邊互等（[parallel-work.md](../docs/shared/parallel-work.md)）

### Commit 前置作業與 Code Review（MANDATORY）

每次 commit 前照 [pre-commit-review.md](../docs/shared/pre-commit-review.md) 的 10 個步驟做：
確認有被要求 → fetch 確認分支與遠端 → 驗證通過 → 分清楚本次變更 → 排除不該進版控的 → 決定怎麼拆 → 逐一 add → Code Review → 寫 message → 確認結果。

- Code Review 以「10 年資深全端工程師」角度審查 8 個面向：**耦合、冪等、高併發、孤兒、重造輪子、BUG、資安、風險**
- 問題**先驗證屬實**才修；修完重跑驗證，才回報完成或 commit

## Security

- 權限檢查**以後端為準**，前端隱藏按鈕只是 UX；不信任前端傳入的 user id / tenant id
- 密碼用 bcrypt / argon2 雜湊，禁止明文或可逆加密
- SQL 一律參數化，禁止字串拼接；不用 `dangerouslySetInnerHTML` 顯示使用者輸入
- 設定只在 config 模組讀取並驗證；`config/` 以外不直接讀 `process.env`
- 新增環境變數時同步更新 `.env.example`（前後端各自的都要）；前端公開變數（`VITE_*`）**每個值都會出現在瀏覽器**，絕不放密碼、內網位址
- 相依套件要掃描已知弱點：CI 跑 `npm audit --audit-level=high`（Python 用 `pip-audit`），高風險以上就讓 CI 失敗

## 時間、日期、金額（CRITICAL）

詳見 [money-and-time.md](../docs/shared/money-and-time.md)。底線：
- 金額：DB `numeric(18,2)`（SQLite / D1 沒有這種型別 → 整數最小單位）、API **字串**（`"1250.00"`）、運算用 decimal 函式庫；不能裝套件時用整數最小單位（分）加 `BigInt`
- 業務日期：DB `date`、API `YYYY-MM-DD`；時間點：DB `timestamptz`（SQLite / D1 → UTC 的 ISO 8601 字串）、API ISO 8601
- 「今天」以業務時區計算（【填寫：預設 `Asia/Taipei`】），一律用共用 helper
- ❌ `parseFloat(amount)` / `Number(amount)` 後做加減乘除
- ❌ `new Date().toISOString().slice(0, 10)` 當成「今天」（台灣 00:00–07:59 會變昨天）

## Testing

【填寫：二選一，刪掉另一個】
- **策略 A（領域計算寫單元測試）**：金額計算、狀態判斷、彙總等純函式 MUST 寫單元測試；修這類 bug 先寫出會失敗的測試。Endpoint 與畫面靠實測
- **策略 B（不寫單元測試）**：使用者明確要求才寫測試檔；驗證靠實測。純函式在上方用註解寫「行為對照表」（輸入 → 輸出＋邊界）

- 測行為，不測實作：不寫照抄實作的測試（tautological test），它證明不了任何事；測使用者看得到的結果。不論選哪個策略，**金額、權限、付款的邏輯一定要有自動測試**；改到畫面、API、主要流程（登入、付款、下單），commit 前跑相關的 e2e（見 [pre-commit-review.md](../docs/shared/pre-commit-review.md)「依改動類型加查」）

實測方式：
- Endpoint：dev server + curl + **讀 log** + SQL 對答案（見 [dev-server-testing.md](../docs/backend/dev-server-testing.md)）
- 畫面：桌機實際操作；手機 375px 寬 + 至少一台實機

## Error Handling 與 Logging

- 使用者看到的錯誤要**看得懂、知道下一步**，不要只回 `[object Object]` 或錯誤代碼
- 開發者細節（stack、SQL、內部路徑）只記在後端 log，不回傳前端
- ❌ 不吞錯誤（`catch {}`）：catch 了就記 log 並轉成明確的錯誤回應
- ❌ log 不記密碼、token、cookie、身分證字號、銀行帳號；個資（姓名、Email、電話、地址）也不記
- production code 不用 `console.log`，用專案的 logger

## 型別與相依

- ❌ `any`、`as any`、`as unknown as X` 掩蓋資料問題；形狀不明用 `unknown` + 驗證
- ❌ 為了讓編譯過而放寬型別
- 新增第三方 import 前確認 `package.json` 有該依賴（含 `@types`）；沒有 → 照 FORBIDDEN 先問；❌ 手寫框架產生的檔案（migration 快照、產生的 API 型別、路由 / importMap）：產生指令跑不了就停下，列進「等你決定」並註明會擋住 merge（實地回報：手寫的 migration 快照只有幾百 bytes，下一支 migration 會把資料表刪掉）
- 每個 package 只用一種 lockfile

## 註解

- 註解寫「為什麼」與不直覺的地方（踩過的坑、看似多餘其實必要的 code）
- 不寫改動歷史（交給 git）；不為顯而易見的 code 加註解
- 改程式時順手核對描述它的註解，值與行為要一致
