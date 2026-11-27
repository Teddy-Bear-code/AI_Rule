# AGENTS.md — Cursor / 其他 AI agents

本專案在 **Cursor** 與 **Claude Code** 使用同一套規則。
**權威來源是 `CLAUDE.md` 與 `.claude/`**，`.cursor/rules/` 由腳本產生；skills 由 Cursor 直接讀 `.claude/skills/`。

- 最高原則、禁止事項、指令、規則導覽：[CLAUDE.md](CLAUDE.md)

## Cursor Rules 套用方式

| 來源（權威） | 產生到 | 套用方式 |
|---|---|---|
| `CLAUDE.md` | `.cursor/rules/00-project-overview.mdc` | Always |
| `.claude/rules/<name>.md`（沒有 `paths`） | `.cursor/rules/<name>.mdc` | Always |
| `.claude/rules/<name>.md`（有 `paths`） | `.cursor/rules/<name>.mdc` | `paths` 轉成 `globs`，編輯符合的檔案時自動附加 |
| `.claude/docs/**/*.md` | `.cursor/rules/docs/**/*.mdc` | Agent 依 description 按需讀取 |
| `.claude/skills/<s>/SKILL.md` | 不產生（Cursor 2.4+ 直接讀 `.claude/skills/`） | Cursor slash command（例：`/validate-plan`）；再產生 `.cursor/commands/` 會出現兩筆 |

## 同步（改完 `CLAUDE.md` 或 `.claude/` 後必跑）

```bash
node scripts/sync-cursor-rules.mjs          # 產生 / 更新
node scripts/sync-cursor-rules.mjs --check  # 只檢查是否同步（不寫檔，不同步時 exit 1）
node scripts/sync-cursor-rules.mjs --force  # 連被手動改過的 .mdc 也覆蓋（先把修改搬回 .claude/）
```

| 誰改的 | 怎麼同步 |
|---|---|
| Claude Code | PostToolUse hook 改完自動同步 |
| Cursor / 手動 | **改完自己跑上面的指令**；忘了的話 git pre-commit hook 會擋下 commit |

其他「改了 A 要一起更新 B」（scripts、目錄、共用元件、環境變數…）見 `.claude/docs/shared/rules-maintenance.md`「同步對照表」。

## 請勿

- 不要直接改 `.cursor/rules/` 的 `.mdc`；要改請改 `CLAUDE.md` / `.claude/` 再同步
  - 真的改了：同步時會偵測到並**不覆蓋**，提示你把修改搬回 `.claude/` 後再 `--force`
- 不要自行 commit、不要在 commit 加 AI 署名、不要把機密寫進命令列（詳見 CLAUDE.md FORBIDDEN）

## Cursor 的防護範圍

Cursor 會讀 `.claude/settings.json` 並執行 Claude Code 的 hook（2026-11-25 在 Windows 的 Cursor CLI 實測；Cursor 編輯器沒有測）：
- ✅ 會擋：機密寫進命令列（`block-inline-secrets.mjs` 的 deny）；讀檔工具讀機密檔（`.cursorignore`）；改規則後會自動同步
- ✅ 改完程式沒做 Code Review 就要結束時，會被要求補上（`require-code-review.mjs`；2026-11-27 Cursor CLI 實測：有 hook 2/2 有審查，拿掉 hook 0/1）
- ❌ **不會停下來問**：`guard-dangerous-commands.mjs` 的「先詢問」在 Cursor 全自動模式（`--force` / Run Everything）不生效，危險指令只能靠文字規則與 Cursor 自己的核准設定，**不要開全自動**
- ❌ settings.json 的 `ask` / `deny` 是 Claude Code 的權限，Cursor 不認得
- ⚠ Windows 從 Git Bash 啟動 Cursor CLI 時，只要有 PreToolUse hook，所有終端機指令都會被擋（Cursor CLI 的問題），請從 PowerShell 啟動
- 開工前要自己 `git fetch` 確認沒有落後遠端（見 `.claude/rules/shared.md`「與遠端同步」）
- git hooks 不分工具都會執行，在 commit 時把關：
  - `scripts/git-hooks/pre-commit`：機密掃描、程式碼檢查、防護機制自我檢查、`.claude` 與 `.cursor` 是否同步
  - `scripts/git-hooks/commit-msg`：commit message 不可有 AI 署名
