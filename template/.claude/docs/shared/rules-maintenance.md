# 規則維護（Context Engineering）

> 改 `CLAUDE.md`、`.claude/rules/`、`.claude/docs/` 之前讀這份。

## 名詞

| 名詞 | 意思 | 在本專案 |
|---|---|---|
| Rules files | AI 規則檔的統稱 | 本專案所有規則檔 |
| Project Rules | Cursor 的官方叫法 | `.cursor/rules/*.mdc` |
| Memory（Project memory） | Claude Code 把 `CLAUDE.md` 歸在 memory 底下 | `CLAUDE.md`、`.claude/rules/` |
| AGENTS.md | 跨工具的通用格式（Codex、Cursor 等都能讀） | `AGENTS.md` |
| Context Engineering | 設計 AI 每次工作時看得到哪些資訊、規則、範例，讓它穩定做對 | 分層、`paths`、按需讀 docs |
| AI Guardrails | 用程式擋住 AI 犯錯 | `.claude/hooks/`、`settings.json` 的 `ask` / `deny` |
| Policy as Code | 把規則寫成可自動檢查的程式（lint、check） | 規則旁標 `🛡️ 由 <檢查> 擋` |
| Single Source of Truth | 規則只在一處維護，其他地方自動同步 | `.claude/` → `sync-cursor-rules.mjs` → `.cursor/` |

## 新規則放哪裡

```
每次對話都必須知道？（禁止事項、最高原則、專案事實）
├─ 是 → CLAUDE.md（≤200 行）
└─ 否 → 只有碰到某些檔案才需要？
         ├─ 是 → .claude/rules/<area>.md，用 paths 限定範圍
         └─ 否 → 全平台都要、但很短？
                  ├─ 是 → .claude/rules/shared.md
                  └─ 否（範例、原因、檢查清單）→ .claude/docs/<area>/，從 rules 連過去
```

- **能用程式擋就用程式擋**：hook、lint、check 腳本 > 文字規則。擋得住之後，規則只留一句「🛡️ 由 X 擋」；程式碼裡文字就看得出來的問題，加進 commit 時的檢查（[code-checks.md](code-checks.md)）
- rules 只放 MUST / MUST NOT 與 1–2 行錯誤示範；完整範例放 docs
- 新增「使用者要求」的規則時寫上日期與起因（例：「2026-11-20 使用者要求：…」），日後才知道為什麼

## 寫法

- 一條規則一件事，寫成可判斷對錯的句子（「金額用字串」✅，「注意金額精度」❌）
- 寫錯誤示範時同時寫正確做法
- 不要寫做不到或沒人執行的規則；**寫了但沒執行的規則比沒寫更糟**（會侵蝕對其他規則的信任）
- 工具還沒建立時標明「Phase N 建立」，建立後名稱不同要回頭改
- 規則彼此矛盾時不要自己挑一條，告訴使用者決定

## 新增一份規則 / 指南

1. 核心規則：`.claude/rules/<name>.md`，frontmatter 寫 `description`（與需要時的 `paths`）
2. 詳細指南：`.claude/docs/<area>/<name>.md`，第一行 `# 標題` 會變成 Cursor 的 description
3. 在 `CLAUDE.md` 的「高風險功能必讀」或「規則檔導覽」加入口
4. 跑 `node scripts/sync-cursor-rules.mjs`
5. 規則文件獨立一個 `docs(rules)` commit

## 不適用的規則與待填寫的佔位文字

- 整份用不到（技術棧不同，例：沒有 NestJS 就刪 `gotchas/nestjs.md`）→ 刪掉，跑同步會一起移除 `.cursor/` 的產生檔
- 檔案要留，但某一節或某個待填寫的佔位文字這個專案決定不採用 → 改寫成「不採用：<原因>（YYYY-MM-DD 使用者決定）」，不要留著佔位文字或直接刪掉那一節：之後分得出「忘了做」與「決定不做」
- 套用範本、或補完一批佔位文字之後：`node scripts/sync-cursor-rules.mjs --check --strict` 通過才算完成（🛡️ 佔位文字沒填完、`checkCommand` 沒設、git hooks 沒啟用就失敗）；不以 AI 回報「完成」為準

## 什麼時候寫成 skill

- 使用者第 2 次手動交代同一套流程 → 照做完後提議寫成 skill（🛡️ feedback-reminder hook 會提醒），使用者同意才建立
- 能確定判斷的步驟（列出 commit、改版號、跑測試）先寫成 `scripts/` 的腳本；skill 只寫「什麼時候用、照什麼順序、怎麼判讀結果」
- 內容從實際做過的對話整理，不憑空寫；寫完實際用一次，確認照著做得出來
- 團隊共用放 `.claude/skills/<名稱>/SKILL.md`（Cursor 2.4+ 也會讀）；只有自己用的放 `~/.claude/skills/`

## 同步對照表（改了 A，要一起更新 B）

| 改了什麼 | 要一起更新 | 怎麼確保 |
|---|---|---|
| `CLAUDE.md`、`.claude/rules\|docs/**` | `.cursor/rules/`（skills 由 Cursor 直接讀 `.claude/skills/`，不用同步） | 🛡️ Claude：PostToolUse hook 自動同步；Cursor / 手動：pre-commit hook 跑 `--check` 擋 |
| 在 Cursor 直接改了 `.mdc` | 把修改搬回 `.claude/` 的來源，再 `--force` 同步 | 🛡️ 同步時比對 hash，偵測到手動修改就不覆蓋並警告 |
| 新增 / 刪除 / 改名 rule 或 doc | `CLAUDE.md`「高風險功能必讀」「規則檔導覽」、gotchas 索引、引用它的連結 | 手動；文件體檢時檢查連結 |
| 新增 / 改名目錄 | 對應 rules 的 `paths`、`CLAUDE.md` Project Overview | 手動 |
| `package.json` scripts | `CLAUDE.md` Essential Commands、`shared.md` 驗證表、docs 裡的指令 | 手動（grep `pnpm <指令名>`） |
| 共用元件 / hook / util 的 API | 引用它的規則檔（同一個 commit） | 手動 |
| lint 規則、檢查腳本、hook | 規則旁的「🛡️ 由 X 擋」、`.claude/README.md`、`AGENTS.md` | 手動 |
| 新增 / 改變啟動、操作 app 的方式 | `.claude/skills/verify-app/SKILL.md` 的 Launch、Drive 與功能地圖 | 手動；地圖過時，驗證就會漏 |
| `.claude/trust.json` 的 `protectedPaths` | `.github/CODEOWNERS` | 手動 |
| controller / DTO | 產生的 OpenAPI 與前端型別 | `pnpm gen:api`（【填寫：有 drift 檢查就寫「🛡️ 由 X 擋」】） |
| 環境變數 | `.env.example`（前後端各自） | 手動 |
| migration | schema 文件、DB 驗證斷言 | 手動 |
| 共用的規則範本有更新 | 已套用範本的專案（`.claude/TEMPLATE_VERSION` 由更新程式改） | 手動執行；用範本 repo 的 `node install.mjs <專案> --update` 三方合併（衝突放在 `.template-update/`，解完用 `--continue`），對照 CHANGELOG |

- 標「手動」的項目在 commit 前置作業的 Code Review「孤兒」面向一起檢查（規則提到但已不存在的檔案、指令、元件）
- 手動項目能改成程式檢查的，列成待辦；改完把「怎麼確保」改成 🛡️

## 檔案大小與拆分（MANDATORY）

### 上限

| 檔案 | 上限 | 依據 |
|---|---|---|
| `CLAUDE.md` | 200 行 | Claude Code 官方建議 |
| 每次對話都載入的合計（`CLAUDE.md` + 沒有 `paths` 的 rules） | 300 行 | 本範本慣例（官方只說合計過大會警告，沒給數字） |
| 每份 `.claude/rules/**/*.md` | 200 行 | 本範本慣例（Cursor 官方上限 500 行） |
| 每份 `.claude/docs/**/*.md` | 300 行 | 本範本慣例 |
| 每份 `.claude/docs/gotchas/*.md` | 150 行 | 本範本慣例：踩坑紀錄只增不減，要提早拆 |

🛡️ 由 `node scripts/sync-cursor-rules.mjs --check` 擋（同時檢查控制字元）；上限數字在腳本頂端的 `LIMITS`，可依專案調整。

### 為什麼要限制

- Claude Code 官方：「target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence.」按需載入的規則檔超過字數上限時「Claude receives only the start of it」（[memory](https://code.claude.com/docs/en/memory)）
- Cursor 官方：每份 rule 建議 500 行以內，太大要拆成多份可組合的 rule（[rules](https://cursor.com/docs/rules)）
- 研究：同時給的指令越多遵守率越低，且偏向遵守前面的指令（[IFScale, arXiv:2507.11538](https://arxiv.org/abs/2507.11538)）；長內容中間的資訊最容易被忽略（[Lost in the Middle, arXiv:2307.03172](https://arxiv.org/abs/2307.03172)）
- 實例：某專案的單一 gotchas.md 長到 272 行、混 10 種主題，其中一行含 NUL 控制字元，整份被 grep 當成 binary，28 個坑全部搜尋不到

### 怎麼拆才有效

目標是「**同一時間載入的內容變少**」，不是檔案變多：

- ✅ 依平台 / 目錄拆成多份 rules，**各自設 `paths`**
- ✅ 範例、原因、檢查清單移到 `docs/`，rules 只留一句＋連結
- ✅ docs 依主題拆，每份開頭的 `description`（或第一個標題）寫清楚涵蓋什麼，Cursor 靠它決定要不要讀
- ❌ 用 `@import` 拆 `CLAUDE.md`：官方說明 imported files 會一起載入，不會減少 context
- ❌ 拆成多份沒有 `paths` 的 rules：還是每次全部載入
- 拆之前先刪：過時、重複、從未被執行的規則（見下方「文件體檢」）
- 拆完更新入口（`CLAUDE.md` 導覽、rules 裡的連結）並跑 sync

## 踩坑後更新規則（錯誤回饋流程）

> 目的：同一個坑不踩兩次。只修不記，下次換個 session、換台電腦、換成 Cursor，還是會再踩一次。

### 1. 什麼情況要記（任一成立）

| 情況 | 例子 |
|---|---|
| 花了不只一次嘗試才找出原因 | build 沒報錯卻沒有輸出，查了三輪才發現是 tsBuildInfo 位置 |
| 原因不直覺，看 code 看不出來 | Windows 上 `pkill` 不報錯但沒關掉行程 |
| 規則沒寫、寫錯、或與現況不符 | 規則寫的指令已經改名，照做直接失敗 |
| 使用者糾正了做法 | 「不要用 `git add .`」「之前說過 mockup 不進版控」 |
| 已經記過卻又踩到 | gotchas 有寫，但這次沒讀到 |
| 使用者手動幫 AI 搬資料 | 「這是剛剛的 server log」，但 AI 本來可以自己讀 log 檔（🛡️ feedback-reminder hook 會提醒） |

**不用記**：打錯字、一次就修好的明顯錯誤、只跟這次任務有關的一次性狀況。

### 2. 記到哪裡

```
這個坑是什麼性質？
├─ 工具 / 框架 / 環境的怪行為（不是 AI 做法的問題）
│    → .claude/docs/gotchas/ 對應主題檔（直接寫，回報時說明；格式見 gotchas/README.md）
├─ AI 做法錯誤、規則缺漏
│    → 對應的 .claude/rules/<area>.md 加一條 MUST / MUST NOT
│      （先把擬新增的條文給使用者看，同意後再寫）
├─ 規則本身寫錯或過時
│    → 改那一條（不要另加一條互相矛盾的）；先告訴使用者
├─ 防護 hook 漏攔危險指令、或誤擋一般指令
│    → 照 ai-agent-security.md 第 7 節，提議加進 .claude/hooks/project-rules.json（使用者同意才改）
├─ 能用程式判斷對錯（lint、check 腳本、hook）
│    → 提議加檢查；加了之後規則只留一句「🛡️ 由 <檢查> 擋」
└─ 使用者手動搬資料（貼 log、截圖、查詢結果）
     → 提議讓 AI 自己拿得到（log 寫進檔案、讀 log 的指令或腳本），使用者同意才改
```

**已經記過卻又踩到** → 代表放的位置不夠顯眼，往上提升一層：
`docs/` → `rules/`（用 `paths` 自動載入）→ `CLAUDE.md` → 程式檢查。

### 3. 怎麼寫

- 先搜尋有沒有相同或相近的紀錄，有就更新那一筆，不要重複新增
- gotchas 用固定格式：標題 → 日期 → 症狀 → 原因 → 解法 → 判斷方式 → 防再犯（見 [gotchas/README.md](../gotchas/README.md)）
- 規則條文寫成可判斷對錯的句子，附日期與起因（例：「2026-11-23 起因：…」）
- 記在 repo 的檔案裡；❌ 只記在 AI 個人 memory（Cursor、其他電腦、其他人都看不到）
- 寫完跑 `node scripts/sync-cursor-rules.mjs`

### 4. 回報

修好問題後的回報要包含：症狀、原因、怎麼修、**記到哪個檔案**（或說明為什麼不用記）。

## 文件體檢（每半年一次，或大改版後）

重點不是「文字順不順」，而是「**規則是否還是真的**」：

- [ ] 拿 `package.json` scripts 對帳 CLAUDE.md 的 Essential Commands
- [ ] 規則提到的檔案、函式、元件、指令都還存在（grep）
- [ ] 每條 MUST / FORBIDDEN 在 code 裡真的被遵守；從未被執行的刪掉或改成寫實描述
- [ ] `node scripts/sync-cursor-rules.mjs --check` 通過（含檔案大小與控制字元檢查）
- [ ] 接近上限的檔案（超過八成）先規劃怎麼拆
- [ ] gotchas 裡已經不會再發生的坑（套件已升級、程式已移除）刪掉
- [ ] 能改成程式檢查的規則，列成待辦
