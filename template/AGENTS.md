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
| `.claude/agents/<a>.md` | 不產生（Cursor 直接讀 `.claude/agents/`，2026-11-29 CLI 實測可以委派） | subagent（例：`reviewer`） |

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
- 不要自行 commit（信任模式 L2 以上除外，見 `.claude/docs/shared/trust-ladder.md`）、不要在 commit 加 AI 署名、不要把機密寫進命令列（詳見 CLAUDE.md FORBIDDEN）

## Cursor 的防護範圍

Cursor 會讀 `.claude/settings.json` 並執行 Claude Code 的 hook（2026-11-25 在 Windows 的 Cursor CLI 實測；Cursor 編輯器沒有測）：
- ✅ 會擋：機密寫進命令列（`block-inline-secrets.mjs` 的 deny）；讀檔工具讀機密檔（`.cursorignore`）；改規則後會自動同步
- ✅ **one-way door 一律擋下**：「先詢問」在 Cursor 全自動（`--force` / Run Everything）時不會停（2026-11-29 實測），所以 `guard-dangerous-commands.mjs` 在 Cursor 回 deny，由使用者自己執行；用寫檔工具改防護機制的檔案、`.claude/trust.json` 也擋下
- ⚠ 嚴謹模式的一般 `git commit` 不會先問就執行（要擋就在 `project-rules.json` 設 `"guardMode": "strict"`），規則不變：使用者要求才 commit。push 到非 main 分支、開 PR 仍是「詢問」：Cursor CLI 2026.12.23 起直接拒絕執行（2026-12-24 用 `--force` 實測；以前的版本照樣執行；編輯器沒有測），由使用者自己做；要讓 agent 做就用信任模式（`node scripts/trust.mjs ladder` 或 `auto`），放寬多少由模式決定
- ❌ **Stop hook 不會執行**（2026-11-29 用真的範本實測：改了程式只回覆 DONE；2026-11-27 記錄的「2/2 有審查」沒有重現，當時應是文字規則的效果）：改完程式的 Code Review 與 checkCommand 不會被 hook 要求，改由 pre-commit 把關：checkCommand 在 commit 時執行（CI 也會），Code Review 要在 commit 前寫進 `.ai-review/review.md`（`scripts/check-review.mjs`）；沒有 commit 就回報完成時沒有機器檢查
- ❌ **UserPromptSubmit hook（`feedback-reminder.mjs`）推論不會執行**：它沒有 matcher，而 Cursor 只執行有 matcher 的項目（見下方 2026-11-29 實測；這支本身沒有在 Cursor 測過）；重複糾正、手動貼 log 時只能靠文字規則
- ❌ settings.json 的 `ask` / `deny` 是 Claude Code 的權限，Cursor 不認得
- ⚠ Cursor 只執行有 `matcher` 的 hook 項目（2026-11-29 實測：沒有 matcher 的 PreToolUse 完全不會執行）
- ⚠ Windows 從 Git Bash 啟動 Cursor CLI 時，只要有 PreToolUse hook，所有終端機指令都會被擋（Cursor CLI 的問題），請從 PowerShell 啟動
- ⚠ **Grok Build**（Cursor CLI 改版後的名稱，2026-12-28 在 Windows 實測 2.0.25）跟上面不同的地方：**專案要先信任**（`/hooks-trust` 或啟動時加 `--trust`），沒信任時 hook 與規則都不會載入、也不會提醒；危險操作比照 Cursor 擋下；Stop hook 會執行；一開始就載入整個 `.claude/rules/`（不看 `paths`）；認得 settings.json 的 `deny` 與終端機指令的 `ask`，`--always-approve` 時不理會改檔案的 `ask`（由 guard hook 擋下）
- 開工前要自己 `git fetch` 確認沒有落後遠端（見 `.claude/rules/shared.md`「與遠端同步」）
- git hooks 不分工具都會執行，在 commit 時把關：
  - `scripts/git-hooks/pre-commit`：機密掃描、程式碼檢查、防護機制自我檢查、`.claude` 與 `.cursor` 是否同步、`trust.json` 的 checkCommand
  - `scripts/git-hooks/commit-msg`：commit message 不可有 AI 署名
  - `scripts/git-hooks/post-commit`：記下 commit 是不是 agent 做的（信任階梯的證據）
