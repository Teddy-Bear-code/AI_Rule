# 信任階梯（Trust Ladder）

> 起源：Poteto（[pstack](https://github.com/cursor/plugins/tree/main/pstack) 作者，MIT 授權）一個月 merge 幾千個 PR 的做法：先讓 agent 能自己驗證，再一階一階放手，越信任就交給它越大、越多的工作。
> 套用這份規則不等於可以不看：放手要用證據換，one-way door 永遠要人決定。
> 設定檔：[trust.json](../../trust.json)；查看狀態與切換：`node scripts/trust.mjs`

## 三種模式

| 模式 | 適合 | 不用問就能做 |
|---|---|---|
| `strict`（預設） | 剛套用、驗證還沒建好、要大改金流這類地方 | 沒有（與 1.17 以前相同） |
| `ladder` L1 | 開始放手、累積證據 | 沒有；agent 自己驗證、附證據回報 |
| `ladder` L2 | L1 的證據夠了 | 一般的 commit、push 到非 main 分支、開 PR |
| `ladder` L3 | L2 的證據夠了、GitHub 設好了 | L2 ＋ 低風險 PR 的 merge |
| `auto`（全自動） | 個人專案、prototype、確定驗證夠用 | one-way door 以外全部 |

- 驗證（下方「L1」）在所有模式都一樣，不會因為放手而放鬆：人看得越少，驗證越是唯一的檢查
- 階梯和全自動的差別：階梯要用證據換下一階，出事時會建議降級；全自動直接跳到最上面，由使用者自己承擔判斷

## one-way door：任何模式都要人決定

| 類別 | 例子 |
|---|---|
| production、deploy | 啟停服務、production migration；main 會自動部署時的 merge |
| 刪資料 | `DROP` / `TRUNCATE` / `DELETE`、`docker volume rm`、`rm -rf`、刪雲端資源、`git reset --hard` |
| 改寫共用的歷史 | force push、push 到 main、刪遠端分支、`push --tags`、`--no-verify` |
| 對外發訊息 | issue / PR 留言、review、Slack、email、MCP 的 send / post 類工具 |
| 安裝或升級套件 | `npm install`、`pip install`…（`postinstall` 安裝當下就會執行任意程式） |
| 機密外露 | 機密寫進命令列、檔案、log |
| 修改防護本身 | hooks、檢查腳本、settings、`trust.json`、切換信任模式 |
| 一律要人審的 merge | 改到相依套件、CI、防護設定、migration、`protectedPaths` 的 PR |

| 工具 | 碰到 one-way door |
|---|---|
| Claude Code | 先詢問（default、acceptEdits、auto、bypassPermissions 模式都有效，2026-11-29 實測） |
| Cursor | 擋下，由使用者自己執行（Cursor 全自動時「詢問」不會停下來，2026-11-29 實測） |

### 「等你決定」（ladder / auto）

信任模式下，one-way door 不卡住整個任務（pstack 的[「Never block on the human」](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/skills/principle-never-block-on-the-human/SKILL.md)）：
1. 先完成不依賴這一步的工作
2. 依賴它的部分停在原地，不換寫法繞過
3. 回報的最後列出「等你決定」，每一項寫：要做什麼（完整指令）、為什麼需要、建議、證據、風險、不做會怎樣

`strict` 與 L1 不延後，當場詢問：使用者本來就在旁邊。

## 切換：只有使用者可以

```bash
node scripts/trust.mjs                 # 目前模式、等級、證據、建議
node scripts/trust.mjs ladder          # 進入信任階梯（L1）
node scripts/trust.mjs up | down       # 升一級 / 降一級
node scripts/trust.mjs auto            # 全自動
node scripts/trust.mjs strict          # 回到嚴謹模式
```

- AI 改 `trust.json` 或執行切換：Claude Code 先詢問、Cursor 擋下（🛡️ guard hook、settings.json 的 Edit ask）
- 往上切換前會列出前置條件；有沒滿足或要自己確認的項目時，看過之後在指令後面加 `--yes`
- 往下切換不需要確認
- 工具本身的權限模式也要配合，L2 以上才真的不會被打斷：
  - Claude Code：Shift+Tab 切到 auto 模式，或 `claude --permission-mode auto`（settings 的 `defaultMode` 設 `auto` 沒有作用，2026-11-29 實測）
  - Cursor：開 Run Everything（auto-run）

### 證據與升降級

- post-commit hook 記下每個 commit 是不是 agent 做的（Claude Code 執行的指令帶 `CLAUDECODE`、Cursor 帶 `CURSOR_AGENT`、Grok Build 帶 `GROK_AGENT=1`）；pre-commit 記下 checkCommand 的結果
- 紀錄在 `.git/trust-ledger.jsonl`：不進版控、worktree 共用；revert 從 git log 的「This reverts commit」找
- 升級門檻在 `trust.json` 的 `promote`（起始值，用一陣子再調）：L1 → L2 要 10 個、L2 → L3 要 20 個目前等級內的 agent commit，而且都沒有被 revert
- agent 的 commit 被 revert → `node scripts/trust.mjs` 會建議降一級
- 升級、降級都只會提議，由使用者執行

### 進入 L3 / 全自動前

照 pstack [「Earn the trust before the loop」](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/docs/guide/07-overnight.md)，切換時會逐項列出（第 4、5 項改寫自那份清單）：
1. `checkCommand` 已設定，而且現在通過（baseline 全綠）
2. verify skill 填好，而且實際跑過一次
3. CI 每個 PR 都跑檢查；main 有 branch protection
4. 你自己做過一次這類工作，或看 agent 做過一次，知道「好」長什麼樣
5. 讀過幾份 agent 的對話紀錄，重複出現的錯誤已經變成檢查
6. 全自動：`mainAutoDeploys` 已填寫

## L1：agent 自己驗證（所有模式）

- **checkCommand**：在 `trust.json` 填上檢查指令（例 `pnpm check:all`）；沒填時 L2 以上與全自動的 commit、CI 一律失敗（🛡️ `trust.mjs check`），strict / L1 會講明「沒有跑專案自己的測試」
  - Claude Code 在回合結束前跑（🛡️ Stop hook，失敗就要求修好再結束）
  - commit 時 pre-commit 再跑一次（🛡️ Cursor 不會執行 Stop hook，這裡是它的關卡），CI 再跑一次
- **verify skill**：填好 [verify-app](../../skills/verify-app/SKILL.md)，改 UI 或 API 後用它啟動 app、像使用者一樣操作、收集證據
- **回報附證據**：執行的指令與輸出的最後幾行、截圖路徑；修 bug 附「修正前失敗、修正後通過」兩份輸出；沒實際跑過就寫「未實測」
- **測行為，不測實作**：不寫照抄實作的測試（tautological test），它證明不了任何事
- **不可為了通過而放寬檢查**：跳過測試（`.only`、`.skip`）、加 `eslint-disable` / `@ts-ignore`、調低門檻、把失敗改成警告；真的需要就列進「等你決定」（🛡️ 信任模式下 commit 時由 `weakened-checks` 擋）
- **同一類錯誤出現兩次 → 寫進結構**：架構 → 型別 → lint（錯誤訊息寫出修法）→ 測試，最後才是文件（CLAUDE.md「踩坑回饋」）

## L2：獨立審查與平行

- **reviewer subagent**（[reviewer.md](../../agents/reviewer.md)，唯讀）：寫程式的 agent 自己審查不算數；commit、開 PR 前請它看一次
- **平行**：照 [parallel-work.md](parallel-work.md) 每個任務一個分支與 worktree；平行本身在每個模式都可以（只是在自己的分支 / worktree 做本機工作），信任等級只決定 commit、push、開 PR、merge 由誰做
- commit、push 到非 main 分支、開 PR 由 agent 自己做；push 到 main、merge 仍要使用者

## L3：抽樣制

merge 流程：
1. 開 PR，CI 跑檢查
2. 不是寫這段程式的 reviewer 實際驗證（跑 app、操作、看 diff），記下結果：`node scripts/trust.mjs verdict <PR> PASS|FAIL`
3. `node scripts/trust.mjs merge <PR>`：符合下面全部才 merge，否則列出原因，放進「等你決定」
   - GitHub：等 required checks 通過、確認 head 還是驗證過的那個，才用 `gh pr merge --match-head-commit` 直接合併。不用 auto-merge：2026-11-30 實測，設定 auto-merge 之後才 push 的 commit（沒驗證過）也會被合併
   - GitLab：`glab mr merge --auto-merge --sha` 設定 auto-merge，鎖定驗證過的 head
   - 只改 `lowRiskPaths`（預設：文件、測試）
   - 沒有改到一律要人審的檔案（相依套件、CI、`.claude/`、migration、`protectedPaths`）
   - 有 reviewer 對**目前 head** 的 PASS；PR 有新的 commit，舊的 PASS 就不算
- CI 綠燈不算驗證結果：它沒有像使用者一樣操作過

讓功能程式也能自動 merge（`trust.json` 只有使用者能改，AI 改會先詢問或被擋下）：
- 某個目錄的 agent 改動抽樣都 OK、沒被 revert 後，一次放寬一個目錄到 `lowRiskPaths`（例 `"src/features/report/**"`）；金流、認證、權限這類放進 `protectedPaths`，它比 `lowRiskPaths` 優先
- 或改用全自動（`auto`）並把 `mainAutoDeploys` 設成 `false`：一般程式的 PR 也能 merge（見下方「全自動」）

GitHub 設定（真正擋得住的關卡，由使用者自己設定，或同意後再請 AI 用 `gh` 設定）：
- Settings → Branches（或 Rules → Rulesets）保護 main：Require status checks（選 CI 的 job，並勾 Require branches to be up to date before merging）、Require review from Code Owners、Do not allow bypassing the above settings（admin 預設可以繞過）；`trust.mjs` 會逐項檢查，缺哪一項就列出來（用 Rulesets 時查不到誰能繞過，要自己確認）
- 沒勾「up to date」時，平行開的兩個 PR 各自通過就都能合併，合起來卻可能壞掉（main 變了，CI 不會重跑）。勾了之後，`trust.mjs merge` 會被 GitHub 拒絕 → 把最新的 main 同步進分支、CI 重跑、reviewer 重新審查目前的 head 再 merge
- 範本：[ci.yml](../../../.github/workflows/ci.yml)、[CODEOWNERS](../../../.github/CODEOWNERS)

GitLab 設定（平台由 `trust.json` 的 `forge` 決定，`auto` 會看 remote 網址與 `.gitlab-ci.yml`；公司自架、網址看不出來的請填 `gitlab`）：
- 安裝並登入 `glab`（`glab auth login`，自架的加 `--hostname`）
- `.gitlab-ci.yml` 加上 `include: - local: .gitlab/ci/trust-checks.yml`（範本：[trust-checks.yml](../../../.gitlab/ci/trust-checks.yml)）
- Settings → Merge requests：勾 Pipelines must succeed；Settings → Repository → Protected branches：保護 main，Allowed to push 設成 No one
- 同樣的「分支要最新」：Settings → Merge requests 的 Merge method 選 Merge commit with semi-linear history 或 Fast-forward merge；不要開 automatic rebase（合併時才 rebase，CI 不會重跑）；`trust.mjs` 不檢查這一項，要自己確認
- Code Owners（[CODEOWNERS](../../../.gitlab/CODEOWNERS)）要 Premium 以上才會擋 merge；Free 方案只靠 `trust.mjs merge` 擋一律要人審的檔案
- 只用其中一個平台：刪掉用不到的 `.github/` 或 `.gitlab/`

每天抽樣（人的工作從「每筆都看」變成「抽樣、修環境」）：
- `node scripts/trust.mjs sample`：從目前等級以來 agent 做的 merge（優先）與 commit 隨機挑 3 個還沒抽過的；L2 以上 24 小時內沒有抽樣，`node scripts/trust.mjs` 會提醒
- 像使用者一樣實際操作，然後在自己的終端機記下結果：`node scripts/trust.mjs sampled <sha 或 pr7> OK|BAD [說明]`（agent 記的 OK 不算證據；BAD 誰記的都算，會建議降一級）
- 有問題就 revert，並把那一類錯誤寫成檢查
- 好幾個 agent 犯同一個錯 → 修環境（規則、lint、型別），不是只修那一次
- 背景 agent 只記錄不修改：[/scan-findings](../../skills/scan-findings/SKILL.md) 把發現追加到 `docs/agent-findings.md`；背景執行時工具權限只開讀取與那個檔案，想修程式也會被拒絕（2026-11-30 實測）
- 整夜執行（睡前交代任務、早上只看「等你決定」）：[overnight.md](overnight.md)；做完的工作依目前的模式留分支、開 PR 或合併

## 全自動

L3 的權限，再加上：`mainAutoDeploys` 是 `false`（main 不會自動部署）時，一般程式的 PR 也可以 merge（仍要 reviewer 的 PASS）。不需要累積證據，但前置條件不足時會列出來，讓使用者在知道缺什麼的情況下決定。

## 全開（限時）

不想被詢問打斷時，由使用者在**自己的終端機**開啟（AI 開不了，Claude Code 的 `!` 也不行）：

```bash
node scripts/trust.mjs open 4          # 全開 4 小時（預設 4、最多 24），時間到自動關閉
node scripts/trust.mjs close           # 立刻關閉
node scripts/trust.mjs log             # 事後查：全開期間沒有詢問就做的操作
```

| 全開時 | 操作 |
|---|---|
| 直接做 | commit（含 `--amend`）、rebase、push 到非 main 分支（含 `--force-with-lease`）、開 PR、`trust.mjs merge`、`trust.mjs release`、只照 lockfile 安裝、刪除被 `.gitignore` 忽略又能重新產生的資料夾（`node_modules`、`dist`…） |
| 仍然詢問（Cursor 擋下） | push 到 main、`--force`、刪除沒有備份的檔案或資料（沒進版控或有還沒 commit 的修改；`tmp/` 底下的單一檔案不問）、production 與部署、會花錢的操作、安裝新套件、對外發訊息、改防護本身、切換信任模式（照指令文字比對，列得到的常見寫法；沒列到的靠權限提示） |
| 永遠擋 | 機密寫進命令列、讀出 `.env` 內容（跟平常一樣，全開不影響） |

- 開啟條件：`checkCommand` 已設定而且現在通過、git hooks 已啟用。沒有測試就沒有東西把關
- 只對這個 repo 有效（含它的 worktree）；狀態在 `.git/trust-open.json`，不進版控，不改 `trust.json`；整夜執行不套用
- 期間 commit 的檢查跟全自動一樣嚴（`weakened-checks`、`checkCommand` 不能略過）
- merge：required checks 通過、有獨立 reviewer 對目前 head 的 PASS 就可以，不限低風險；改到 CI、防護設定、規則檔、`protectedPaths`，或可能部署到正式環境的 migration，仍要人審。main 會自動部署的專案，一般程式 merge 之後就會上線，不想這樣就不要全開；從別的分支部署的專案（例 push 到 `production`），把那條規則加進 `project-rules.json` 的 `guard`
- 發版：`node scripts/trust.mjs release v1.2.3` 確認 main 最新 commit 的 CI 全過、來自獨立審查 PASS 的 PR、上一版之後沒有 migration，才打 tag 並推送（只支援 GitHub）；直接 `git push` tag 仍會詢問
- AI 不確定有沒有全開 → 執行 `node scripts/trust.mjs` 看狀態；全開不代表可以做沒被要求的事
- Claude Code 的 `settings.json` `ask` 一定會跳詢問，hook 回答「允許」也沒用（[官方文件](https://code.claude.com/docs/en/permissions)），所以由 `PermissionRequest` hook 代替使用者同意，只認得上表的固定寫法；其他沒列在 `ask` 的詢問要靠 Claude Code 自己的 auto 模式。Cursor 要自己開 Run Everything，hook 關不掉它的詢問

## 限制

- 全開擋得住一般情況的 AI，擋不住刻意偽造狀態檔（先寫成腳本再執行就看不到）；真正擋住的是平台的 branch protection

- verdict 由 agent 記錄，hook 分不出 reviewer 是不是寫程式的那一個；真正擋住的是平台的設定（GitHub 的 required checks 與 CODEOWNERS、GitLab 的 Pipelines must succeed）
- GitHub 的流程 2026-11-30 在真的 GitHub 實測過（低風險 PR 合併、一般程式拒絕、等 checks 時被 push 新 commit 拒絕）；GitLab 只用假的 `glab` 測過，沒有對真的 GitLab 實際 merge 過，auto-merge 會不會合併之後才 push 的 commit 也還不知道
- 「留到最後」是文字規則：hook 只能擋，不能排順序；沒照做最多是比較早停下來等你
- Cursor CLI 不執行 Stop hook（2026-11-29 實測），Cursor 的檢查關卡是 pre-commit 與 CI
- 指令比對是盡力防護：先寫成腳本再執行、程式碼裡呼叫 git 都看不到（見 [ai-agent-security.md](ai-agent-security.md)）
- 「她一個月幾千個 PR」是自述、沒有成本與 revert 率；PR 數量不能當作放權的依據，該看的是證據與能不能回頭
