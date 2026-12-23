# .claude/ — AI 開發規則（權威來源）

Claude Code 與 Cursor 共用同一套規則。**只改這裡（與根目錄 `CLAUDE.md`）**，再同步到 `.cursor/`。

## 目錄

```
.claude/
├── settings.json          # 註冊 hooks、需要確認的危險指令、禁止讀取的機密檔
├── trust.json             # 信任模式（strict / ladder / auto）；只有使用者能切換：node scripts/trust.mjs
├── TEMPLATE_VERSION       # 套用的範本版本（install.mjs --update 用它找出舊版範本）
├── hooks/
│   ├── check-remote-on-start.mjs       # SessionStart：自動 git fetch，本機落後遠端就提醒 AI 先停下來回報
│   ├── block-inline-secrets.mjs        # PreToolUse：擋下把密碼 / token 寫進命令列的指令
│   ├── feedback-reminder.mjs           # UserPromptSubmit：使用者重複糾正、手動貼錯誤 log 時，提醒 AI 提議程式化的做法；又交代一次同一套流程時，提醒提議寫成 skill
│   ├── guard-dangerous-commands.mjs    # PreToolUse：危險指令（含 PowerShell）、破壞型 SQL、MCP 寫入型 SQL、對外發訊息、修改防護機制、看不出內容的指令先詢問（Cursor 擋下）；依信任模式放寬 commit / push
│   ├── project-rules.json              # 本專案自己的防護規則（hook 會讀進來；範本升級時保留）
│   ├── require-dev-proc.mjs            # PreToolUse：背景啟動 dev server 卻沒用 scripts/dev-proc.mjs → 擋下，改用 dev-proc（測完才能只關自己開的）
│   ├── require-code-review.mjs         # PostToolUse + Stop：改了程式就跑 checkCommand；沒做 6 面向 Code Review，就要求先審查再結束
│   └── sync-cursor-rules-on-edit.mjs   # PostToolUse：改完 CLAUDE.md / .claude/ 後自動同步到 .cursor/
├── rules/                 # 核心規則（精簡、只放 MUST / MUST NOT）
│   ├── shared.md          # 全平台（沒有 paths → 一律載入）
│   ├── backend.md         # paths: backend/**
│   ├── database.md        # paths: migration、SQL
│   ├── frontend.md        # paths: frontend/**、mobile/**（前端共用）
│   ├── mobile.md          # paths: mobile/**（手機 PWA 專屬）
│   ├── mobile-native.md   # paths: ios/**、android/**、app 設定（原生 App 專屬）
│   ├── python.md          # paths: **/*.py、打包設定（Python 腳本、桌面工具）
│   └── plan-docs.md       # paths: docs/plan/**
├── docs/                  # 詳細指南（範例、原因、檢查清單；按需查閱，不自動載入）
│   ├── backend/   api-conventions、audit-log、migration、dev-server-testing、file-handling、web-security、points-and-rewards
│   ├── frontend/  forms-and-input、ui-mockups
│   ├── mobile/    pwa、native-release
│   ├── python/    packaging
│   ├── shared/    money-and-time、idempotency-and-locking、pre-commit-review、commit-split、rules-maintenance、ai-agent-security、observability、trust-ladder、overnight、parallel-work
│   └── gotchas/   踩過的坑：README（索引）＋依主題分檔（windows、javascript-typescript、nestjs、postgresql、frontend、deploy-and-scripts）
├── agents/
│   └── reviewer.md        # 獨立審查員（唯讀）：commit、開 PR、merge 前審查；L3 的 merge 需要它的 PASS
└── skills/
    ├── validate-plan/     # /validate-plan <計畫檔>
    ├── verify-app/        # 啟動 app、實際操作、收集證據（骨架：佔位都填完才算完成）
    ├── trust/             # /trust：查看或切換信任模式（只有使用者能下）、/trust sample 抽查、/trust open 限時全開
    └── scan-findings/     # /scan-findings：背景掃描，發現只追加到發現檔，不改程式
```

## 載入機制

| 檔案 | Claude Code | Cursor（同步後） |
|---|---|---|
| `CLAUDE.md` | 每次對話自動載入 | `00-project-overview.mdc`（Always） |
| `rules/*.md` 沒有 `paths` | 每次對話自動載入 | Always |
| `rules/*.md` 有 `paths` | 讀 / 改到符合的檔案時才載入 | `globs` 自動附加 |
| `docs/**` | 不自動載入，被規則連結時才去讀 | Agent 依 description 按需讀取 |

## 設計理念

- **rules/ 精簡**：只放硬規則與 1–2 行錯誤示範，降低 context 負擔
- **docs/ 詳細**：完整範例、原因、檢查清單，需要時才讀
- **寫實**：規則必須與實際程式碼一致；工具還沒建立要標明，建立後名稱不同要回頭改
- **能用程式擋的就用程式擋**（hook、lint、check 腳本），並在規則旁標 `🛡️ 由 <檢查> 擋`
- **hooks 用 Node 寫**：不依賴 bash / jq，Windows 也能跑

## 更新流程

1. 修改 `CLAUDE.md`、`.claude/rules/` 或 `.claude/docs/`
2. 同步到 `.cursor/`：用 Claude Code 改的會由 hook 自動同步；用 Cursor 或手動改的要自己跑 `node scripts/sync-cursor-rules.mjs`
   - Claude Code 把 `.claude/` 視為敏感目錄：修改時會跳出確認，同意後才會寫入並觸發同步；非互動模式（`claude -p`）下會直接被拒絕
3. 把 `.claude/`、`CLAUDE.md` 與 `.cursor/` 的變更放同一個 `docs(rules)` commit（pre-commit hook 會跑 `--check` 把關）

「改了 A 要一起更新 B」的完整對照：[docs/shared/rules-maintenance.md](docs/shared/rules-maintenance.md)「同步對照表」

新增規則的判斷方法與體檢流程：[docs/shared/rules-maintenance.md](docs/shared/rules-maintenance.md)
