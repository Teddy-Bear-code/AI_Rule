# AI 規則範本（Claude Code + Cursor）

[English](README.md) | **繁體中文**

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933?logo=node.js&logoColor=white)
![Claude Code](https://img.shields.io/badge/Claude_Code-supported-D97757)
![Cursor](https://img.shields.io/badge/Cursor-2.4%2B-000000)
[![Tests](https://github.com/Teddy-Bear-code/AI_Rule/actions/workflows/test.yml/badge.svg)](https://github.com/Teddy-Bear-code/AI_Rule/actions/workflows/test.yml)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

> 一套從三個正式專案整理出來、有測試的 AI 開發規則與防護機制。放進任何專案後，AI 助理會遵守團隊的工程規範；**沒遵守時，會直接被程式擋下來。**

---

## 為什麼做這個

AI 寫程式很快，但在正式專案裡常重複犯同樣的錯：

- 金額用浮點數、多表寫入忘記 transaction
- 沒先詢問就執行危險指令（`git reset --hard`、`rm -rf`）
- 把機密直接寫進命令列，結果留在 log 和對話紀錄裡
- 團隊同時用多套 AI 工具（Claude Code + Cursor）時，規則越改越不一致

把規則寫成 markdown 有幫助，但**文字規則可能被忽略**。這個專案把 AI 規則當成正式程式碼來管理：單一來源、自動同步、執行期防護，再加上一套測試，驗證規則真的有被執行。

## 主要功能

| 功能 | 說明 |
|---|---|
| **Single Source of Truth** | 規則只在 `.claude/` 維護一次，同步腳本自動產生 `.cursor/rules/*.mdc` |
| **Context Engineering** | 規則用 `paths` frontmatter 限定範圍，碰到後端檔案才載入後端規則——干擾更少、token 更省 |
| **AI Guardrails** | `PreToolUse` hook 擋下寫進命令列的機密；`settings.json` 讓危險指令需要確認、禁止讀取 `.env` |
| **Policy as Code** | git `pre-commit` hook 擋下規則沒同步、被手改、超過大小限制的 commit——不管用哪個工具、是不是人工操作都會擋 |
| **安全的安裝程式** | `install.mjs` 絕不覆蓋既有檔案；`--dry-run` 先列出會複製哪些檔案 |
| **有測試** | 120+ 個單元與一致性測試，加上用真實 Claude Code session 跑的 e2e 測試 |
| **零相依套件** | 只用 Node.js 內建模組（`node:test`、`node:fs`），不需要安裝任何東西 |

## 專案結構

```
rule/
├── README.md                 # 英文版說明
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

## 運作方式

### 規則同步流程

```mermaid
flowchart LR
    edit["修改 .claude/ 規則<br/>（唯一來源）"]
    hook["PostToolUse hook<br/>（Claude Code 自動觸發）"]
    sync["sync-cursor-rules.mjs"]
    cursor[".cursor/rules/*.mdc<br/>（自動產生）"]
    commit["git commit"]
    check{"pre-commit<br/>sync --check"}
    ok["允許 commit"]
    block["擋下 commit"]

    edit --> hook --> sync --> cursor
    edit -. "手動執行" .-> sync
    commit --> check
    check -- "已同步" --> ok
    check -- "沒同步 / 被手改 / 檔案過大" --> block
```

### 多層防護（Defense in depth）

每一層負責攔下上一層漏掉的。e2e 測試會驗證：**就算 AI 沒遵守文字規則**，第 2、3 層仍然擋得住。

| 層 | 機制 | 擋什麼 | 適用範圍 |
|---|---|---|---|
| 1. 文字規則 | `CLAUDE.md` FORBIDDEN、`.claude/rules/` | 讓 AI 知道什麼不能做 | Claude Code、Cursor |
| 2. 權限設定 | `settings.json` 的 `ask` / `deny` | 危險指令需要確認；不能讀 `.env` | Claude Code |
| 3. 執行期 hook | `block-inline-secrets.mjs`（`PreToolUse`） | 寫進 Bash / PowerShell 指令的密碼、token、API key | Claude Code |
| 4. Git hook | `scripts/git-hooks/pre-commit` | 沒同步或被手改的規則檔 | 所有人（任何工具、人工操作） |
| 5. 測試 | `npm test` | 規則內容跟實際腳本、設定或其他規則矛盾 | 範本維護者 |

### 載入機制（為什麼這樣分層）

| 檔案 | Claude Code | Cursor（同步後） | 放什麼 |
|---|---|---|---|
| `CLAUDE.md` | 每次對話載入 | `00-project-overview.mdc`（Always） | 每次都要知道的事，≤200 行 |
| `rules/*.md` 沒有 `paths` | 每次對話載入 | Always | 全平台硬規則，要短 |
| `rules/*.md` 有 `paths` | 碰到符合的檔案才載入 | `globs` 自動附加 | 平台專屬硬規則 |
| `docs/**` | 不自動載入，被連結時才讀 | Agent 依 description 讀取 | 範例、原因、檢查清單 |

## 快速開始

**需求：** Node.js ≥ 22.5、Git。不需要 `npm install`。

```bash
# 1. 先看會複製哪些檔案（不寫檔）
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
   - 專案已經用 husky 等工具管 git hook 的話，不要改 `hooksPath`，改成把 `node scripts/sync-cursor-rules.mjs --check` 加進既有的 pre-commit
   - 團隊有人用 macOS / Linux 時，commit 這個檔案前先給執行權限（git 會忽略沒有執行權限的 hook）：
     ```bash
     git add scripts/git-hooks/pre-commit
     git update-index --chmod=+x scripts/git-hooks/pre-commit
     ```
   - 換行符：Windows 上 hook 是 CRLF 也能正常執行（已測試）；但 **macOS / Linux 遇到 CRLF 會無法執行**（`#!/bin/sh\r` 找不到直譯器，已在 Linux 驗證）。團隊跨平台的話，要在 `.gitattributes` 加 `scripts/git-hooks/* text eol=lf`
6. **`.gitignore` 加 `tmp/`**（mockup、測試暫存檔放這裡）
7. **確認 Cursor**：Settings → Rules 看得到 Project Rules，且沒被手動關閉
8. **規則檔獨立一個 commit**：`docs(rules): 導入通用 AI 規則範本`

### 套用到既有專案（已經有自己規則檔的）

`install.mjs` 不會覆蓋既有檔案，會列出衝突清單。建議做法：

1. 用 `--dry-run` 看哪些是新檔（可以直接複製）、哪些已存在
2. 已存在的檔案**以專案現有內容為準**，只把範本裡專案缺少的條目搬過去
3. 專案的 sync 腳本若還是寫死 `CORE` 陣列的舊版，可換成範本的 `scripts/sync-cursor-rules.mjs`（會改讀 `paths`，記得先在每份 rule 加上 `paths`）
4. 舊的 `inject-rules-reminder.mjs` hook 可以在 rules 都加上 `paths` 後移除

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
- **CI**：[GitHub Actions](.github/workflows/test.yml) 會在每次 push 到 `main`、每個 PR 時，於 Ubuntu、Windows、macOS 跑 `npm test`。不跑 `test:e2e`，因為它需要 API key 而且會花 token
- **Cursor 端沒有自動化測試**（沒有可程式化呼叫的 CLI），改用「讓 Cursor Agent 自己測」：
  1. `node tests/cursor/setup-cursor-test.mjs D:\tmp\cursor-rule-test` 建立測試專案
  2. 用 Cursor 開啟該資料夾，照 [tests/cursor/CURSOR_TEST_PROMPT.md](tests/cursor/CURSOR_TEST_PROMPT.md) 貼上第一段、再貼第二段
  3. 驗證：規則依 globs 載入（含 brace 展開格式）、按需讀取指南、文字規則被遵守、同步與 pre-commit hook

## 設計取捨

| 決策 | 原因 |
|---|---|
| 用 `paths` 限定規則範圍，不全部載入 | 無關的內容越少，AI 越能遵守重要的規則，也更省 token |
| `CLAUDE.md` ≤ 200 行，細節放 `docs/` | 每次都載入的內容必須短；細節被連結到時才讀 |
| `.cursor/` 由程式產生，不手改 | 只維護一處；同步腳本會偵測手動修改並拒絕覆蓋 |
| 規則旁標註由哪個檢查擋（`🛡️ 由 <檢查> 擋`） | 一眼看出哪些規則有程式保證、哪些靠 AI 自律 |
| 安裝程式絕不覆蓋 | 導入範本不能毀掉團隊既有的規則 |
| 連規則本身也要測試 | 寫了但不是真的的規則，比沒寫更糟 |

## 已知限制

- **規則內容以繁體中文撰寫。** 架構、腳本、測試與語言無關。
- **hook 只在 Claude Code 生效**：Cursor 沒有等價機制，機密規則在 Cursor 只能靠文字約束。
- **`settings.json` 的 `ask` 只比對 Bash 指令開頭**：用 PowerShell 執行同樣的危險指令不會被攔，仍要靠 FORBIDDEN 文字規則。
- **使用者全域規則**（`~/.claude/CLAUDE.md`）只對 Claude Code 有效；Cursor 要另外在 Settings → Rules → User Rules 設定。這套範本把「每個專案都需要」的規則放進專案裡，所以兩個工具都吃得到。
- **Cursor `globs` 格式**：sync 腳本預設輸出 `globs: a/**,b/**`（Cursor 規則編輯器存檔的格式），已在 Cursor 2.4.21 驗證可用（含 brace 展開、讀檔即附加）。若其他版本不吃，把腳本頂端的 `GLOBS_STYLE` 改成 `'list'`。

## 來源

從三個正式專案整理出通用的部分（專案名稱不公開）：

| 來源專案 | 主要貢獻 |
|---|---|
| 專案 A | 整體架構（4 條最高原則、FORBIDDEN、rules / docs 分層）、Commit 前 Code Review、金額時間、冪等與鎖、Migration、Audit Log、Mockup 流程、validate-plan |
| 專案 B | commit 依「能不能單獨 revert」拆分、scope 寫功能、踩坑紀錄（gotchas）、`--check` 同步檢查、環境變數分前後端 |
| 專案 C | 溝通與交付經驗規則、用 `paths` frontmatter 取代提醒 hook、CLAUDE.md ≤200 行、Policy as Code（規則標「由 X 擋」）、計畫文件的 F / T 對應 |

## 維護這套範本

- 在某個專案踩到**通用的坑**或想到**通用的規則** → 回來更新 `template/`，再同步到其他專案
- 專案專屬的規則留在專案裡，不要放進範本
- 改完範本後在 `template/` 內跑一次 `node scripts/sync-cursor-rules.mjs`，讓 `.cursor/` 保持最新
- 規則怎麼寫、放哪一層、怎麼體檢：[template/.claude/docs/shared/rules-maintenance.md](template/.claude/docs/shared/rules-maintenance.md)

## 名詞

| 名詞 | 意思 | 在這套範本 |
|---|---|---|
| Rules files | AI 規則檔，最通用的叫法 | 這些檔案的統稱 |
| Project Rules | Cursor 的官方叫法 | `.cursor/rules/*.mdc` |
| Memory（Project memory） | Claude Code 把 `CLAUDE.md` 歸在 memory 底下 | `CLAUDE.md`、`.claude/rules/` |
| AGENTS.md | 跨工具的通用格式，Codex、Cursor 等都能讀 | `AGENTS.md` |
| **Context Engineering** | 設計 AI 每次工作時看得到哪些資訊、規則、範例，讓它穩定做對 | 分層 + `paths` + docs 按需讀 |
| **AI Guardrails** | 用程式擋住 AI 犯錯 | `.claude/hooks/`、`ask` / `deny`、git pre-commit hook |
| **Policy as Code** | 把規則寫成可自動檢查的程式（lint、check） | 規則旁標 `🛡️ 由 <檢查> 擋` |
| **Single Source of Truth** | 規則只在一處維護，其他地方自動同步 | `.claude/` → `sync-cursor-rules.mjs` → `.cursor/` |

> 一句話：寫好 AI 規則檔叫 **Context Engineering**；讓規則用程式自動檢查，叫 **Guardrails 或 Policy as Code**。

## 授權

[MIT](LICENSE) © 2026 Teddy
