---
description: 部署與腳本的坑：set -e 吃掉錯誤訊息、改 CLI 用法沒改文件、自動回退沒回退設定、資源在連線 close 時歸還、限流與冪等重送、systemd MemoryHigh 無 swap、建置沿用舊產物、產物進 git 歷史、.gitignore 沒有開頭斜線忽略到深層資料夾、CI 空跑、前一步失敗 git 照樣執行、雲端 agent 沒有 node_modules
---

# 部署與腳本的坑

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### `set -e` 下 `VAR="$(cmd)"` 失敗會直接結束

- **症狀**：腳本中止，卻沒有印出預期的中文錯誤原因
- **原因**：指令替換失敗時 `set -e` 立刻結束，後面的 `[ -n "$VAR" ] || fail "…"` 永遠跑不到
- **解法**：`VAR="$(cmd)" || fail "…"` 接在同一行

### 改了 CLI 用法，文件裡的指令沒改

- **症狀**：照文件操作被腳本拒絕
- **解法**：改 `scripts/*.mjs` 的參數時 grep 一次 `pnpm <指令名>`，規則檔與文件一起改

### 自動回退只回退程式，沒回退設定

- **症狀**：新版有問題回退到上一版，上一版也起不來，誤判成資料庫或權限問題
- **原因**：上一版的程式跑在新版的設定檔（systemd unit、環境變數）下
- **解法**：覆蓋設定檔前先備份，回退時連設定一起回退

### 名額 / 預算掛在連線 `close` 上歸還

- **症狀**：最忙的時候閘門反而多放人進來，記憶體爆掉
- **原因**：前面的代理（CDN / load balancer）逾時會先切斷連線，但伺服器還在處理
- **解法**：在「處理真正結束」時歸還（例：rxjs `finalize`）；排隊等名額時客戶已斷線 → 拿到名額後先檢查 `req.destroyed`

### 限流擋掉冪等重送

- **症狀**：第一次請求其實成功了，前端重送卻拿到 429，使用者永遠拿不到結果
- **原因**：guard 在 interceptor 之前執行，每次重送都吃一格限流額度
- **解法**：冪等設計要連限流一起想（例：同一個 idempotency key 的重送不計入限流）

### 沒有 swap 的機器設 systemd `MemoryHigh`

- **症狀**：服務半死不活，也不會被重啟
- **原因**：超過 `MemoryHigh` 時核心拚命回收，但沒有 swap 時 Node 的匿名記憶體收不回來，又到不了 `MemoryMax`
- **解法**：只設 `MemoryMax`

### 腳本設定沒有以 `process.env` 優先

- **症狀**：伺服器上 migration 跑到另一個資料庫
- **原因**：伺服器沒有 `.env`，設定是用環境變數帶入，腳本卻只讀 `.env`
- **解法**：會在伺服器上跑的腳本，設定一律 `process.env` 優先，`.env` 只當本機預設

### 建置腳本沿用了舊的產物

- **症狀**：安裝程式裡是舊版
- **原因**：腳本看到 `dist/` 裡已經有檔案就跳過建置
- **解法**：每次都重新建置，或比對版本號；❌ 不要用「檔案存在」判斷要不要建置

### 建置產物進了 git 歷史

- **症狀**：clone 很慢，`.git` 好幾百 MB
- **原因**：第一個 commit 前沒有 `.gitignore`，exe、`dist/`、`__pycache__/` 被 commit；之後 untrack 也不會讓歷史變小
- **解法**：第一個 commit 前就建好 `.gitignore`；已經進去的只能改寫歷史（要所有人重新 clone）；🛡️ 常見產物由 [code-checks.md](../shared/code-checks.md) 的 commit 檢查擋

### `.gitignore` 的資料夾規則沒有開頭斜線，連深層的同名資料夾也忽略

- **症狀**：別台電腦 clone 後建置缺檔；`git status` 看不出來（檔案是被忽略，不是沒追蹤）
- **原因**：`ios/` 會忽略任何深度叫 `ios` 的資料夾（例：原生模組 `modules/<模組>/ios/` 的原始碼），不只根目錄那個
- **解法**：只想忽略某一層就加開頭斜線（寫在 `apps/mobile/.gitignore` 的 `/ios/` 只忽略 `apps/mobile/ios/`）
- **判斷方式**：`git check-ignore -v <檔案>` 看是哪一條規則忽略它；`git ls-files --others --ignored --exclude-standard <目錄>` 列出被忽略的檔案

### CI 步驟的名字說有檢查，其實沒有

- **症狀**：以為 CI 會擋，出事才發現那個步驟一直是空跑
- **原因**：檢查的目錄或檔案路徑打錯、不存在，腳本找不到東西就直接通過
- **解法**：每個 CI 檢查都要有一個「故意弄壞時會失敗」的證明；腳本引用的路徑不存在時要報錯

### 前一步失敗了，後面的 git 照樣執行

- **日期**：2026-12-13（實地回報，同類第二次）
- **症狀**：`git commit -F - <<'EOF' … EOF` 被 pre-commit 擋下，下一行的 `git push` 還是推出一個空分支；`node scripts/sync-cursor-rules.mjs | tail -3 && …; git add …` 同步其實失敗，含衝突標記的檔照樣被 add
- **原因**：`;` 與換行後面的指令不管前面成敗都會跑；管線的結束碼是最後一個指令（`tail`）的，`&&` 看不到前面的失敗
- **解法**：git 寫入前一律用 `&&` 串；有管線先 `set -o pipefail`
- **防再犯**：[shared.md](../../rules/shared.md)「Git」

### 雲端 agent 沒有 `node_modules`，型別檢查、測試、build 都沒跑

- **日期**：2026-12-17（實地回報：Cursor 雲端 agent 一整個專案的 PR 都寫「未取得」，驗證全靠 CI；跑不了產生指令，還手寫了 migration 快照的存根）
- **症狀**：PR 說明寫「typecheck / build 未執行」，pre-commit 印「缺 node_modules，略過 checkCommand」
- **原因**：雲端 agent 每次重新 clone；Cursor 不會停下來詢問，guard hook 以前把所有安裝指令一律擋下
- **解法**：在雲端環境的設定裡先裝好相依（Cursor：`.cursor/environment.json` 的 `install`；Claude Code 雲端：環境的 setup script）；session 裡也可以直接跑只照 lockfile 安裝的 `npm ci`、`pnpm install --frozen-lockfile`（Cursor 的 guard hook 放行，Claude Code 仍會詢問確認；可以接 `2>&1 | tail`、前面加 `CI=true`、用 pnpm 的 `--filter` / `-C` / `-r`，夾帶套件名稱或 `--legacy-peer-deps` 等其他選項在 Cursor 仍會被擋。`pnpm --filter web install --frozen-lockfile` 這種選項寫在 `install` 前面的，Claude Code 的詢問清單比對不到，由權限模式決定）
- **判斷方式**：`ls node_modules` 不存在；`trust.mjs check` 的輸出有「略過」
- **防再犯**：git hooks 也不會自己啟用 → `package.json` 加 `prepare`（README「快速開始」第 5 步，`sync-cursor-rules.mjs --check --strict` 會檢查）

### 本機 commit-msg 擋了 AI 署名，squash merge 之後 main 還是有

- **日期**：2026-12-23（實地回報：同一天 4 個 squash commit 都帶 `Co-authored-by: Cursor Agent`，committer 是 GitHub）
- **症狀**：分支上的 commit 都通過 commit-msg，`main` 的 commit 卻有 AI 署名
- **原因**：squash commit 是 GitHub 在伺服器上建立的，不會跑本機的 git hooks；GitHub 會把 PR 裡每個 commit 的作者都列成 `Co-authored-by`（2019-12 起）。雲端 agent 用自己的身分 commit（例：作者是 `Cursor Agent`）就會被列進去，message 本身沒有署名也一樣
- **解法**：按 Squash and merge 時，在確認前把訊息框裡的 `Co-authored-by` 行刪掉；雲端環境的設定步驟先跑 `git config user.name` / `user.email` 設成自己的，commit 作者就不會是 agent（從 GitHub 的規則推論，沒有在真的雲端 agent 實測）。已經進 `main` 的不改寫歷史
- **判斷方式**：開 PR 後跑 `git log --format='%an <%ae>' origin/main..HEAD | sort -u`，看作者有沒有 agent

### `git lfs install` 說 `Hook already exists: post-commit`

- **日期**：2026-12-23（實地回報用 LFS 的專案要自己補 hook；用範本的 hooks 實測重現）
- **症狀**：設了 `core.hooksPath` 之後跑 `git lfs install` 失敗，`scripts/git-hooks/` 多出沒進版控的 `pre-push`、`post-checkout`
- **原因**：LFS 把自己的 4 個 hook（`pre-push`、`post-checkout`、`post-commit`、`post-merge`）寫進 `core.hooksPath` 指的資料夾；範本已經有 `post-commit`，內容不同就停下來
- **解法**：在範本的 `post-commit` 的 `exit 0` 前面加一行 `git lfs post-commit "$@"`，其他 LFS hook 用 `git lfs update --manual` 印出的內容建立，一起 commit（改防護機制本身，要使用者同意）。合併後再跑 `git lfs install` 還是會報同一個錯；新電腦用 `git lfs install --skip-repo`，只設定 filter、不碰 hook。❌ 照提示跑 `git lfs update --force`：會蓋掉範本的 `post-commit`，信任階梯的 commit 紀錄與審查紀錄的存檔就沒了
- **判斷方式**：`git status --short scripts/git-hooks` 沒有未追蹤的檔案；推送後在另一個 clone 跑 `git lfs pull`，圖片打得開
