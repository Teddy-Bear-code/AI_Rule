# 整夜執行：睡前交代，早上只看「等你決定」

> 起源：Poteto 的 pstack [07-overnight](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/docs/guide/07-overnight.md)（完成條件是可以檢查的條件、每一步用實際結果驗證、寫決策紀錄、早上只稽核決定）與 [autonomous-run](https://github.com/cursor/plugins/blob/4d5593ed7f5d978ab643800443aad3d8c131d289/pstack/skills/poteto-mode/playbooks/autonomous-run.md)，以及 [noodle](https://github.com/poteto/noodle)（backlog → 每個任務一個 worktree → 驗證 → 合併）。
> 跟 noodle 不同的地方：不跳過權限確認（它的範例設定讓 Claude 用 `--dangerously-skip-permissions`），one-way door 一律留給人。

## 睡前

1. 在 [todos.md](../../../todos.md) 寫任務：一行一個，縮排的下一行寫「完成的條件」，能寫成指令的再加一行 `驗證：<指令>`（腳本最後自己跑，失敗就不算完成；「做到早上」不是完成條件）。一個任務＝一個能單獨驗證的小改動；需求不清楚的，agent 會停下來問，早上才看得到
2. 第一次先跑 `node scripts/overnight.mjs --dry-run`，看會做哪些任務
3. `node scripts/overnight.mjs --until 07:00`（電腦不能睡眠；要固定時間開始，用 Windows 工作排程器或 cron 執行同一行）

第一次用之前：
- Claude Code CLI 已登入（找不到 `claude` 就用 `CLAUDE_BIN` 指定路徑）；git hooks 已啟用（`git config core.hooksPath scripts/git-hooks`）
- `.claude/trust.json` 的 `checkCommand` 已設定；Node 專案在 `overnight.setupCommand` 填安裝指令（例 `pnpm install --frozen-lockfile`）。不填的話 worktree 裡沒有 `node_modules`，檢查跑不起來，L2 以上連 commit 都會被擋
- L2 以上：`gh` 或 `glab` 已登入（push 分支、開 PR）

## 整夜做什麼

| 步驟 | 做法 |
|---|---|
| 隔離 | 每個任務一個 worktree（`<專案>.overnight/<編號>`）與分支 `agent/<編號>-<hash>`，從遠端的 main 開始（還沒 push 的 commit 不包含，開跑時會提醒；沒有遠端就用本機的）；你目前的工作目錄不會被動 |
| 做事 | `claude -p --permission-mode auto`（模型：`overnight.model`，預設 sonnet）。沒人能按同意，「先詢問」等於擋下；🛡️ guard hook 擋下的 one-way door 自動記進 `.git/trust-ledger.jsonl`，被拒絕的工具呼叫也一起收進報告，不靠 agent 自己記得 |
| 做事的規則 | 每一步做證據支持的最小改動、用實際結果驗證；可以回頭的事自己做完，只把不可逆的事、偏好或產品取捨、真的卡住的地方留給你；不可以放寬完成條件來宣告完成；回覆附「決策紀錄」 |
| 檢查 | 腳本自己跑 `checkCommand` 與任務的 `驗證：` 指令，不採信 agent 說「通過了」 |
| 審查 | 另一個唯讀的 [reviewer](../../agents/reviewer.md) 看 diff，用不同的模型（`overnight.reviewModel`，預設 opus），避免跟寫的人有同樣的盲點；第一行 PASS / FAIL，沒照格式就不算通過 |
| 收尾 | 檢查或完成條件沒過、reviewer 沒有 PASS → 分支留在本機等你；strict / L1 → 分支留在本機；L2 → push 分支、開 PR；L3 / 全自動 → 照 [trust-ladder.md](trust-ladder.md) L3 的規則 merge（不符合就留 PR） |
| 合起來測 | 最後把這次留下來、各自通過的分支與 PR（含 GitLab 已設 auto-merge、GitHub 還在 merge queue 排隊，還沒進 main 的）合到最新的 main 上（用完就刪的 worktree，不動任何分支），再跑一次 `checkCommand` 與各任務的 `驗證：` 指令。每個任務都從 main 開始、看不到彼此的修改，各自通過不代表合起來能動（例：A 改了函式名稱，B 新增的程式還在呼叫舊名）；失敗或有衝突就列進「等你決定」，並指出加入哪一個之後開始失敗，或 main 自己就沒通過。`--until` 到了仍會測這一次，只是不再找是哪一個 |
| 停止 | `--until` 的時間到了、做完 `overnight.maxTasks` 個、連續 `overnight.maxFailures` 次失敗（檢查沒過、沒有 PASS、出錯）；單一任務超過 `overnight.taskMinutes` 分鐘就中止 |

做過的任務不會再做（ledger 有紀錄）；出錯、被中斷的下一次會重做；要重做做過的，改寫任務文字。

## 早上

`node scripts/overnight.mjs report`（跑完時也會印出，並存在 `.git/overnight/<編號>.md`）：

1. **先看「等你決定」**：被擋下的 one-way door（完整指令與原因）、agent 的問題（附建議與風險）、需要你 review 的 PR、檢查沒過的分支、合起來才壞的分支、claude 執行失敗
2. 每個任務的「決策紀錄」：稽核不明顯的決定，不用重讀整個過程
3. 看 PR 與分支，合併或要求修改；L3 已經合併的照「每天抽樣」抽查（`node scripts/trust.mjs sample`）
4. 在 todos.md 把確認過的任務打勾

## 限制

- 只支援 Claude Code；Cursor 還沒有
- 一次只跑一個任務；報告只在本機（`.git/overnight/`），沒有推播
- 費用約是每個任務兩次 session（做事＋審查，審查預設用 opus）；先用 `--max-tasks 1` 小量試
- 指令比對是盡力防護（見 [ai-agent-security.md](ai-agent-security.md)）：整夜沒人看著，L3 / 全自動前先照 [trust-ladder.md](trust-ladder.md) 累積證據
