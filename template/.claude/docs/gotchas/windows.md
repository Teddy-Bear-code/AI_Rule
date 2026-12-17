---
description: Windows / Git Bash 的坑：pkill 無效、TaskStop 關不乾淨、heredoc、控制字元使檔案變 binary、MSYS 路徑轉換、目錄改名被鎖、CRLF 換行符、PowerShell 編碼與 BOM、非 ASCII 路徑、EPERM 檔案鎖、Gradle daemon、os.replace 被拒、pythonw 測不出無主控台、刪除裝過相依的 worktree 只刪一半
---

# Windows / Git Bash 的坑

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### `pkill` 沒有作用、TaskStop 關不乾淨

- **症狀**：以為重啟了服務，測試結果卻還是舊行為；port 一直被佔用
- **原因**：Git Bash 的 `pkill -f "node ..."` 在 Windows 上不會終止行程也不會報錯；背景任務只停外層 `pnpm`，`nest start --watch` 與 `dist/main` 還活著
- **解法**：用 `node scripts/dev-proc.mjs start` 啟動、`stop` 關閉（會連子行程一起關）；不是用它啟動的，用 PowerShell 依 port 找行程（❌ 不要用名稱關 `node`，會關到別的工作階段）：
  ```powershell
  Get-NetTCPConnection -LocalPort 3000 -State Listen |
    ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
  ```
- **判斷方式**：看 `/health` 的 uptime，不是 0 就是舊行程

### 大段 heredoc 不可靠

- **症狀**：`unexpected EOF`，或寫出來的檔案 `file xxx.ts` 顯示 `data` 而不是 `text`
- **原因**：含中文與特殊字元的大段 heredoc 會解析失敗，或把反斜線跳脫序列寫成實際的控制字元
- **解法**：寫大檔案用 Write 工具，不用 heredoc

### 檔案含控制字元，grep 把整份當成 binary

- **日期**：2026-11-23（實際專案的 gotchas.md 發生過）
- **症狀**：`grep` 只回 `Binary file xxx.md matches`，看不到任何內容；AI 搜尋規則檔時以為沒有相關紀錄
- **原因**：檔案某一行含有 NUL 等控制字元（諷刺的是，正是描述「heredoc 會寫出控制字元」的那筆紀錄本身含有 NUL）
- **解法**：找出並刪掉控制字元：`node -e "..."` 逐行比對 `/[\x00-\x08\x0b\x0c\x0e-\x1f]/`
- **判斷方式**：grep 出現 `Binary file ... matches`
- **防再犯**：`sync-cursor-rules.mjs` 會檢查 `CLAUDE.md` 與 `.claude/` 是否含控制字元，`--check` 會擋

### Git Bash 的路徑自動轉換

- **症狀**：傳給程式的參數 `/foo/bar` 變成 `C:/Program Files/Git/foo/bar`
- **原因**：MSYS 會把以 `/` 開頭的參數與環境變數值自動轉成 Windows 路徑
- **解法**：加 `MSYS_NO_PATHCONV=1`；需要 Windows 路徑時用 `pwd -W`

### 目錄改名被檔案鎖擋住

- **症狀**：`mv` / `Rename-Item` 回 `Access denied`
- **原因**：編輯器的 TypeScript server 握著目錄 handle
- **解法**：`robocopy 'old' 'new' /E /MOVE`

### 刪除裝過相依的 worktree 只刪一半

- **日期**：2026-12-09、2026-12-10（實地回報，同一個專案踩了 5 次以上）
- **症狀**：`git worktree remove` 回 `Directory not empty` 或 `Filename too long`；worktree 的登記已經移除，資料夾卻刪一半
- **原因**：pnpm 的 `node_modules` 裡有指向 workspace 套件的 junction，以及超過 260 字元的路徑；`git worktree remove` 先移除登記才刪檔，失敗後只能手動刪資料夾
- **解法**：先 `git -C <worktree> status --short` 確認乾淨、`find <worktree> -type l` 確認連結都指向 worktree 自己，再 `cmd /c rmdir /s /q "\\?\<完整路徑>"`（`\\?\` 開頭才吃得下長路徑），最後 `git worktree prune`
- **判斷方式**：錯誤訊息是 `Directory not empty` 或 `Filename too long`，`git worktree list` 已經沒有這個 worktree
- **防再犯**：連結指向 worktree 以外（例：主目錄）時不要刪，先回報；`rmdir /s`、`Remove-Item -Recurse` 遇到指向外面的 junction 會不會連目標一起刪沒有實測，所以連結檢查不能省

### 換行符（CRLF）

- **症狀**：重新 clone 到 Windows 後 patch 套用失敗、`pnpm install` 出錯；diff 出現整檔變更
- **原因**：`core.autocrlf=true` 且沒有 `.gitattributes`，工作區被轉成 CRLF
- **解法**：加 `.gitattributes`：
  ```
  * text=auto eol=lf
  *.patch -text
  *.png binary
  ```

### PowerShell 5.1 的編碼：中文變亂碼、`.env` 讀不到

- **症狀**：腳本讀出來的中文是亂碼；dotenv 讀不到第一個變數；commit 主旨開頭多了看不見的字元（`git commit -F` 讀 PowerShell 寫的 message 檔）
- **原因**：PowerShell 5.1 的 `Get-Content` / `Set-Content` 預設用系統 ANSI 編碼；用它寫出的 UTF-8 檔案帶 BOM，dotenv 會把 BOM 當成變數名稱的一部分，git 也原樣存進 commit
- **解法**：讀寫都加 `-Encoding utf8`；`.env` 要存成**沒有 BOM** 的 UTF-8；commit message 檔用 `[IO.File]::WriteAllText()`（預設不帶 BOM）寫，或直接 `git commit -m`（🛡️ 主旨的 BOM 由 commit-msg hook 擋）
- **判斷方式**：用 hex 檢視器看檔案開頭是不是 `EF BB BF`

### 原生建置在非 ASCII 路徑失敗

- **症狀**：Android / 原生模組建置失敗，或 Node 的 `fs.cpSync` 直接當掉
- **原因**：部分原生工具鏈處理不了含中文或空白的路徑
- **解法**：專案放在只有英數字的路徑（例：`D:\\dev\\app`）
- **防再犯**：README 的環境需求寫明路徑限制

### 檔案被鎖住（EPERM）、暫存檔一直增加

- **症狀**：重新產生 ORM client 時出現 `EPERM`；暫存資料夾越來越大
- **原因**：還在執行的開發伺服器鎖住了原生模組（`.dll`），重新產生失敗時留下暫存檔
- **解法**：先停掉開發伺服器再重新產生；用專案的清理腳本刪掉殘留的暫存檔

### Gradle 建置卡住或記憶體不足

- **症狀**：Android 建置跑很久後失敗，或下一次建置一直卡住
- **原因**：Gradle 與 Kotlin 的 daemon 留在背景佔用記憶體與檔案鎖
- **解法**：在 `gradle.properties` 調高 `org.gradle.jvmargs` 的記憶體；卡住時先 `gradlew --stop`，再關掉殘留的 Kotlin daemon 行程

### 檔案被讀取中，`os.replace` 出現「存取被拒」

- **症狀**：原子寫入（先寫暫存檔再 `os.replace`）偶爾出現 `PermissionError [WinError 5]`
- **原因**：Windows 上目標檔還被別的地方開著（例：另一個請求正在讀）時，不能被取代
- **解法**：寫入失敗要能重試或保留舊檔，不要當成程式錯誤直接結束；讀檔的地方盡快關閉

### 從終端機啟動 `pythonw`，測不出無主控台的問題

- **症狀**：在終端機用 `pythonw` 測都正常，打包成 `console=False` 的 exe 雙擊後，伺服器沒有起來，只跳出英文的「Unhandled exception in script」錯誤視窗
- **原因**：從終端機啟動會沿用終端機的輸出，`sys.stdout` 不是 `None`；雙擊啟動時才是 `None`
- **解法**：用 PowerShell `Start-Process pythonw -ArgumentList app.py` 或檔案總管雙擊測試；處理方式見 [packaging.md](../python/packaging.md)
