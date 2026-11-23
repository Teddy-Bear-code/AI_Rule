---
description: Windows / Git Bash 的坑：pkill 無效、TaskStop 關不乾淨、heredoc、控制字元使檔案變 binary、MSYS 路徑轉換、目錄改名被鎖、CRLF 換行符
---

# Windows / Git Bash 的坑

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### `pkill` 沒有作用、TaskStop 關不乾淨

- **症狀**：以為重啟了服務，測試結果卻還是舊行為；port 一直被佔用
- **原因**：Git Bash 的 `pkill -f "node ..."` 在 Windows 上不會終止行程也不會報錯；背景任務只停外層 `pnpm`，`nest start --watch` 與 `dist/main` 還活著
- **解法**：用專案的 `dev-stop` 腳本，或用 PowerShell 依 port 找行程：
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

### 換行符（CRLF）

- **症狀**：重新 clone 到 Windows 後 patch 套用失敗、`pnpm install` 出錯；diff 出現整檔變更
- **原因**：`core.autocrlf=true` 且沒有 `.gitattributes`，工作區被轉成 CRLF
- **解法**：加 `.gitattributes`：
  ```
  * text=auto eol=lf
  *.patch -text
  *.png binary
  ```
