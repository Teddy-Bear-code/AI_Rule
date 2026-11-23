# 通用 AI 規則範本（Claude Code + Cursor）

一套可以套用到每個專案的 AI 規則檔。從三個實際專案整理出通用的部分：

| 來源專案 | 主要貢獻 |
|---|---|
| 專案 A | 整體架構（4 條最高原則、FORBIDDEN、rules / docs 分層）、Commit 前 Code Review、金額時間、冪等與鎖、Migration、Audit Log、Mockup 流程、validate-plan |
| 專案 B | commit 依「能不能單獨 revert」拆分、scope 寫功能、踩坑紀錄（gotchas）、`--check` 同步檢查、環境變數分前後端 |
| 專案 C | 溝通與交付經驗規則、用 `paths` frontmatter 取代提醒 hook、CLAUDE.md ≤200 行、Policy as Code（規則標「由 X 擋」）、計畫文件的 F / T 對應 |

---

## 名詞

| 名詞 | 意思 | 在這套範本 |
|---|---|---|
| Rules files | AI 規則檔，最通用的叫法 | 這些檔案的統稱 |
| Project Rules | Cursor 的官方叫法 | `.cursor/rules/*.mdc` |
| Memory（Project memory） | Claude Code 把 `CLAUDE.md` 歸在 memory 底下 | `CLAUDE.md`、`.claude/rules/` |
| AGENTS.md | 跨工具的通用格式，Codex、Cursor 等都能讀 | `AGENTS.md` |
| Custom Instructions | ChatGPT、Copilot 常用的說法 | 同一類概念 |
| **Context Engineering** | 設計 AI 每次工作時看得到哪些資訊、規則、範例，讓它穩定做對 | 分層 + `paths` + docs 按需讀 |
| Prompt Engineering | 較早的說法，偏向單次提問怎麼寫 | — |
| **AI Guardrails** | 用程式擋住 AI 犯錯 | `.claude/hooks/`、`settings.json` 的 `ask` / `deny`、git pre-commit hook |
| **Policy as Code** | 把規則寫成可自動檢查的程式（lint、check） | 規則旁標 `🛡️ 由 <檢查> 擋` |
| **Single Source of Truth** | 規則只在一處維護，其他地方自動同步 | `.claude/` → `sync-cursor-rules.mjs` → `.cursor/` |

> 一句話：寫好 AI 規則檔叫 Context Engineering；讓規則用程式自動檢查，叫 Guardrails 或 Policy as Code。

---

## 結構

```
rule/
├── README.md                 # 本檔
├── install.mjs               # 把 template/ 複製到目標專案（不覆蓋既有檔案）
└── template/                 # ← 要放進專案根目錄的內容
    ├── CLAUDE.md             # 最高原則、FORBIDDEN、溝通、必讀表、專案事實（填寫）、指令（填寫）
    ├── AGENTS.md             # Cursor / 其他 agent 的入口
    ├── .claude/
    │   ├── README.md
    │   ├── settings.json     # hook + 危險指令需確認（ask）+ 禁止讀 .env（deny）
    │   ├── hooks/            # block-inline-secrets（擋機密）、sync-cursor-rules-on-edit（改完自動同步）
    │   ├── rules/            # 核心規則（用 paths 限定載入範圍）
    │   │   ├── shared.md     #   一律載入
    │   │   ├── backend.md    #   backend/**
    │   │   ├── database.md   #   **/migrations/**、**/*.sql、**/entities/**
    │   │   ├── frontend.md   #   frontend/**、mobile/**、packages/*/src/**
    │   │   ├── mobile.md     #   mobile/**（沒有手機版就刪）
    │   │   └── plan-docs.md  #   docs/plan/**
    │   ├── docs/             # 詳細指南（按需讀）
    │   │   ├── shared/       #   pre-commit-review、commit-split、money-and-time、
    │   │   │                 #   idempotency-and-locking、rules-maintenance
    │   │   ├── gotchas/      #   踩過的坑：README 索引 + 依主題分檔（每份 ≤150 行）
    │   │   ├── backend/      #   api-conventions、migration、audit-log、dev-server-testing
    │   │   ├── frontend/     #   forms-and-input、ui-mockups
    │   │   └── mobile/       #   pwa
    │   └── skills/validate-plan/SKILL.md
    ├── scripts/
    │   ├── sync-cursor-rules.mjs       # .claude → .cursor（--check、--force、手動修改偵測、大小檢查）
    │   └── git-hooks/pre-commit        # commit 時跑 --check（Claude、Cursor、手動都會擋）
    └── .cursor/              # 由 sync 產生，不要手改
        └── rules/**.mdc      # skills 不產生：Cursor 2.4+ 直接讀 .claude/skills/
```

### 載入機制（為什麼這樣分層）

| 檔案 | Claude Code | Cursor（同步後） | 放什麼 |
|---|---|---|---|
| `CLAUDE.md` | 每次對話載入 | `00-project-overview.mdc`（Always） | 每次都要知道的事，≤200 行 |
| `rules/*.md` 沒有 `paths` | 每次對話載入 | Always | 全平台硬規則，要短 |
| `rules/*.md` 有 `paths` | 碰到符合的檔案才載入 | `globs` 自動附加 | 平台專屬硬規則 |
| `docs/**` | 不自動載入，被連結時才讀 | Agent 依 description 讀取 | 範例、原因、檢查清單 |

---

## 套用到新專案

```bash
# 1. 先看會複製哪些檔案
node <本 repo 路徑>/install.mjs <新專案路徑> --dry-run

# 2. 實際複製（已存在的檔案不會被覆蓋）
node <本 repo 路徑>/install.mjs <新專案路徑>
```

複製後在新專案裡：

1. **填寫專案專屬內容**：搜尋 `【填寫`，逐一填完
   ```bash
   grep -rn "【填寫" CLAUDE.md .claude/
   ```
2. **刪掉用不到的**：沒有手機版 → 刪 `rules/mobile.md`、`docs/mobile/`；沒有多語系 → 刪 `frontend.md` 的 i18n 節；測試策略二選一
3. **調整 `paths`**：依實際目錄結構改 `.claude/rules/*.md` 的 `paths`（例：前端在 `web/` 就改成 `"web/**"`）
4. **同步到 Cursor**：
   ```bash
   node scripts/sync-cursor-rules.mjs
   ```
   建議在 `package.json` 加 `"sync:rules": "node scripts/sync-cursor-rules.mjs"`、`"sync:rules:check": "node scripts/sync-cursor-rules.mjs --check"`
5. **啟用 git pre-commit hook**（commit 時檢查 `.claude` 與 `.cursor` 是否同步，Cursor 使用者也會被擋）：
   ```bash
   git config core.hooksPath scripts/git-hooks
   ```
   專案已經用 husky 等工具管 git hook 的話，不要改 `hooksPath`，改成把 `node scripts/sync-cursor-rules.mjs --check` 加進既有的 pre-commit
   - 團隊有人用 macOS / Linux 時，commit 這個檔案前先給執行權限（git 會忽略沒有執行權限的 hook）：
     ```bash
     git add scripts/git-hooks/pre-commit
     git update-index --chmod=+x scripts/git-hooks/pre-commit
     ```
   - 換行符：Windows 上 hook 是 CRLF 也能正常執行（已測試）；macOS / Linux 未實測，保險起見可在 `.gitattributes` 加 `scripts/git-hooks/* text eol=lf`
6. **`.gitignore` 加 `tmp/`**（mockup、測試暫存檔放這裡）
7. **確認 Cursor**：Settings → Rules 看得到 Project Rules，且沒被手動關閉
8. 規則檔獨立一個 commit：`docs(rules): 導入通用 AI 規則範本`

## 套用到既有專案（已經有自己規則檔的）

`install.mjs` 不會覆蓋既有檔案，會列出衝突清單。建議做法：

1. 用 `--dry-run` 看哪些是新檔（可以直接複製）、哪些已存在
2. 已存在的檔案**以專案現有內容為準**，只把範本裡專案缺少的條目搬過去
3. 專案的 sync 腳本若還是寫死 `CORE` 陣列的舊版，可換成範本的 `scripts/sync-cursor-rules.mjs`（會改讀 `paths`，記得先在每份 rule 加上 `paths`）
4. 舊的 `inject-rules-reminder.mjs` hook 可以在 rules 都加上 `paths` 後移除（專案 C 已經這樣做）

---

## 測試

```bash
npm test            # 單元 + 一致性測試（不花 token，約 1–2 分鐘）
npm run test:e2e    # 用真的 Claude Code（claude -p）驗證 hooks / permissions / paths（會花少量 token）
```

| 測試檔 | 驗證什麼 |
|---|---|
| `tests/sync-cursor-rules.test.mjs` | 同步腳本：產生內容、`--check`、過期檔、手動修改保護、CRLF / BOM / 編碼、大小與控制字元、frontmatter（含 brace glob） |
| `tests/hooks.test.mjs` | 機密攔截（該擋 / 該放行對照表）、改完規則自動同步（路徑寫法、不相關檔案、錯誤處理） |
| `tests/git-pre-commit.test.mjs` | commit 時擋下沒同步、`.cursor` 沒 add、手動修改、超過大小；CRLF 版 hook |
| `tests/install.test.mjs` | dry-run、完整複製、不覆蓋既有檔案、重要檔案沒覆蓋時的提醒 |
| `tests/rules-consistency.test.mjs` | 規則與程式 / 設定對得上：連結、paths 實際命中、孤兒文件、gotchas 索引、各處數字一致、FORBIDDEN 指令都有 ask、規則間不矛盾 |
| `tests/e2e/claude.e2e.mjs` | 真的 session：hook 自動同步、文字規則被遵守、文字規則失效時 hook / deny / ask 仍擋得住、`paths` 依檔案載入 |

- 改了範本（規則、腳本、hook、settings）之後兩個都要跑
- **Cursor 端沒有自動化測試**（沒有可程式化呼叫的 CLI），改用「讓 Cursor Agent 自己測」：
  1. `node tests/cursor/setup-cursor-test.mjs D:\tmp\cursor-rule-test` 建立測試專案
  2. 用 Cursor 開啟該資料夾，照 [tests/cursor/CURSOR_TEST_PROMPT.md](tests/cursor/CURSOR_TEST_PROMPT.md) 貼上第一段、再貼第二段
  3. 驗證：規則依 globs 載入（含 brace 展開格式）、按需讀取指南、文字規則被遵守、同步與 pre-commit hook

## 維護這套範本

- 在某個專案踩到**通用的坑**或想到**通用的規則** → 回來更新 `template/`，再同步到其他專案
- 專案專屬的規則留在專案裡，不要放進範本
- 改完範本後在 `template/` 內跑一次 `node scripts/sync-cursor-rules.mjs`，讓 `.cursor/` 保持最新
- 規則怎麼寫、放哪一層、怎麼體檢：[template/.claude/docs/shared/rules-maintenance.md](template/.claude/docs/shared/rules-maintenance.md)

## 注意事項

- **使用者全域規則**（`~/.claude/CLAUDE.md`）只對 Claude Code 有效；Cursor 要另外在 Settings → Rules → User Rules 設定。這套範本把「每個專案都需要」的規則放進專案裡，所以兩個工具都吃得到
- **Cursor `globs` 格式**：sync 腳本預設輸出 `globs: a/**,b/**`（Cursor 規則編輯器存檔的格式），已在 Cursor 2.4.21 驗證可用（含 brace 展開、讀檔即附加）。若其他版本不吃，把腳本頂端的 `GLOBS_STYLE` 改成 `'list'`
- **hook 只在 Claude Code 生效**：Cursor 沒有等價機制，機密規則在 Cursor 只能靠文字約束
- `settings.json` 的 `ask` 只比對 Bash 指令開頭；用 PowerShell 執行同樣的危險指令不會被攔，仍要靠 FORBIDDEN 文字規則
