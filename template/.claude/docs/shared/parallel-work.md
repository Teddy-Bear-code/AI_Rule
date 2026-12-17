# 平行開發：多個 agent / session 同時改同一個 repo

> 起因：兩個 session 各自在 feature 分支上升版號（版本檔、CHANGELOG 最上面），衝突躲不掉；兩邊又都在等對方先 merge，互相卡住，最後是使用者發現才解開。
> 原則：**開工不用等，merge 才排隊**；會衝突的共用檔案留到 merge / 發版時才決定；等待一定有時限並回報使用者。

## 1. 一個工作一個分支與 worktree

- 每個工作一個分支，從最新的 `origin/main` 開；同時做的工作各用一個 worktree（Claude Code：`claude --worktree <名稱>`；或 `git worktree add ../<專案>-wt/<名稱> -b <分支> origin/main`），做完清掉（Windows 上裝過相依的 worktree 先看 [windows.md](../gotchas/windows.md)「刪除裝過相依的 worktree」）
- 新的 worktree 沒有 `.env`（不進版控）：❌ AI 不複製 `.env`（裡面是機密）；開工第一步請使用者準備，或先做不需要它的部分
- commit 前 `git branch --show-current` 確認是自己的分支（實地回報：功能 commit 進了別人的文件分支，事後才 revert）
- 共用的暫存資料夾（例：Claude Code 的 scratchpad）裡，暫存檔名帶工作名稱（例：`pr-body-timer.md`），不要用 `pr-body.md` 這類通用名稱（實地回報：PR 內文被另一個 agent 的同名檔蓋掉，開出去的是別人的內文）
- 每個 worktree 的 dev server 用不同的 port（見 [verify-app](../../skills/verify-app/SKILL.md)「Launch」）
- 開工前先看還有誰在改：`git worktree list`、遠端還沒 merge 的分支與 PR；工具能列出其他 session 時（例：Claude Code 的 `ListAgents`）也看一下

## 2. 哪些工作適合平行

| 適合 | 不適合（排先後） |
|---|---|
| 不同模組、改不同檔案的功能點 | 會改到同一份檔案、同一個共用元件的 API |
| 同一個畫面的幾種 mockup | 前端要用、後端還沒定的 API（等後端產生型別） |
| 補測試、補文件 | migration：同一時間只有一個分支新增 migration |

拆不清楚 → 先排先後，不要硬平行。

## 3. 共用檔案留到 merge / 發版時才決定

| 檔案 | feature 分支上 | merge / 發版時 |
|---|---|---|
| 版本號（`package.json` version、版本檔） | 不改 | 發版的 commit / PR 一次改 |
| CHANGELOG | 只在最上面的 `## [Unreleased]` 加條目 | 發版時把 `[Unreleased]` 改成版本號 |
| lockfile | 不需要就不動；需要裝套件照 FORBIDDEN #5 先問 | 後 merge 的重新產生，不手動合併 lockfile |
| migration | 照 [migration.md](../backend/migration.md) 用真實時間戳，不搶下一個流水號 | 同步最新 main 後確認沒有重複、執行順序正確 |

## 4. 協調：直接講好，不要被動等

- 發現有人在改同一批檔案、或你要等對方先 merge → **直接告訴對方**：你要改哪些檔案、打算的 merge 順序、需要對方做什麼
  - 能互傳訊息時（例：同一台電腦的 Claude Code session 用 `SendMessage`）直接傳，對方回覆前先做不依賴它的部分
  - 不能互傳時（Claude Code 與 Cursor、不同電腦）→ 回報使用者，由使用者轉達或決定順序
- 每次等待都要有時限（例：30 分鐘、或 CI 跑完一次）；時間到還沒結果 → 回報使用者現況與選項，不要一直等
- ❌ 兩邊都在等對方先 merge：先 merge 的應該是「改動小、不依賴對方」的那個；決定不了就問使用者

## 5. 後 merge 的那個

1. 對方 merge 後，把最新的 main 同步進自己的分支：`git fetch` → `git merge origin/main`（rebase 屬於改寫歷史，要使用者同意；見 CLAUDE.md FORBIDDEN #1）
2. 解決衝突：CHANGELOG 的 `[Unreleased]` 兩邊條目都留；版本號、lockfile、migration 照上表處理
3. **重跑驗證**（check、build、實測）：對方的改動可能讓你的程式壞掉，衝突解完不等於可以 merge
4. 回報時說明同步了哪些 commit、解了哪些衝突
5. PR 疊在別的 PR 上（base 是對方的分支）：對方 merge **之前**先把自己的 base 改成 main（`gh pr edit <PR> --base main`）；否則對方 merge 後刪掉分支，GitHub 會直接關閉你的 PR（2026-12-01 實測，rebase merge）
