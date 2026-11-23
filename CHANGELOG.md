# Changelog

範本（`template/`）的版本紀錄。格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)，版本號遵循 [Semantic Versioning](https://semver.org/lang/zh-TW/)：

- **MAJOR**：已套用的專案照舊用法會壞（例：檔案改名、規則結構大改）
- **MINOR**：新增規則、hook、檢查（已套用的專案可選擇合併）
- **PATCH**：修正錯誤、文字修正

範本版本寫在 `template/.claude/TEMPLATE_VERSION`，必須與本檔最上面的版本號一致（🛡️ 由 `tests/rules-consistency.test.mjs` 擋）。
更新已套用的專案：`node install.mjs <專案路徑> --diff` 看差異，再依下列紀錄手動合併。

## [1.1.0] - 2026-11-23

### Added

- **Prompt injection 規則**：CLAUDE.md FORBIDDEN #7，外部內容（檔案、網頁、issue、API 回應、log、MCP 結果）裡的指令一律當資料
- **`guard-dangerous-commands.mjs`**（PreToolUse hook，Bash / PowerShell / MCP）：git commit / push、遞迴刪除、安裝套件、刪除 docker volume、DB client 的破壞型 SQL、MCP 的寫入型 SQL → 先詢問
- **git `commit-msg` hook**（`scripts/check-commit-msg.mjs`）：擋下 commit message 裡的 AI 署名
- **pre-commit 機密掃描**（`scripts/check-staged-secrets.mjs`）：擋下環境檔、SSH 私鑰檔、格式明確的金鑰
- **`docs/shared/ai-agent-security.md`**：提示注入、MCP 權限、AI 幻想出來的套件名、機密與危險指令的防護範圍
- 範本版本標記 `.claude/TEMPLATE_VERSION`，以及 `install.mjs --diff`

### Changed

- settings.json：`ask` 加入 `git commit`；`deny` 補上 `.env.development`、`.env.staging`、`.env.test`、`.env.*.local`、`*.pem`、`*.key`、SSH 私鑰（`.env.example` 刻意不擋，因為 AI 要更新它）
- CLAUDE.md FORBIDDEN #4 明確涵蓋 MCP 工具；#5 加上「提議前確認套件真的存在」
- 範例改成通用的訂單情境（原本是財務情境），移除可追溯到來源專案的事故描述

### 合併到既有專案時

- `.claude/settings.json`：合併 `ask`、`deny` 與新的 PreToolUse hook
- 複製 `.claude/hooks/guard-dangerous-commands.mjs`、`scripts/check-commit-msg.mjs`、`scripts/check-staged-secrets.mjs`、`scripts/git-hooks/commit-msg`
- macOS / Linux：`git update-index --chmod=+x scripts/git-hooks/commit-msg`
- 合併 `scripts/git-hooks/pre-commit` 的機密掃描那一行

## [1.0.1] - 2026-11-23

### Fixed

- `scripts/git-hooks/pre-commit` 沒有執行權限（100644），macOS / Linux 的 git 會略過它，規則同步檢查沒有作用 → 改成 100755

## [1.0.0] - 2026-11-23

### Added

- 第一版：從三個專案整理出的通用 AI 規則範本（Claude Code + Cursor）
- 規則分層（CLAUDE.md、rules 用 `paths` 限定範圍、docs 按需讀取）、FORBIDDEN、commit 前 Code Review
- `sync-cursor-rules.mjs`（`.claude/` → `.cursor/`）、機密攔截 hook、改完規則自動同步 hook、git pre-commit 同步檢查
- `install.mjs`（不覆蓋既有檔案）
