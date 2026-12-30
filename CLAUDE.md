# CLAUDE.md（開發這個範本 repo）

這個 repo 是 AI 規則範本本身。**要套用到其他專案的規則在 [template/](template/)**；本檔只規範「怎麼開發這個 repo」。

## 這個 repo 自己也用範本的防護（dogfooding）

| 防護 | 設定 | 說明 |
|---|---|---|
| Claude Code hooks | [.claude/settings.json](.claude/settings.json) | 直接引用 `template/.claude/hooks/`：危險操作先詢問、擋命令列機密、開工時檢查遠端、改完程式要求 code review、重複糾正時提醒程式化 |
| 權限 | 同上 | 與範本相同的 `ask` / `deny`（🛡️ `tests/rules-consistency.test.ts` 檢查兩邊一致） |
| git hooks | [.githooks/](.githooks/) | pre-commit：機密掃描 + `src/` 與 `.mjs` 一致 + 型別檢查 + 防護自我檢查 + `template/.cursor` 同步檢查；commit-msg：AI 署名 |

每個 clone 設一次：`git config core.hooksPath .githooks`、`npm ci`（只有 TypeScript 與 @types/node；需要 Node 22.18 以上）

改規則時的自動同步 hook（`sync-cursor-rules-on-edit.mjs`）只認得專案根目錄的 `.claude/`，在這個 repo 不適用；改了 `template/` 的規則要自己跑同步，忘了會被 pre-commit 擋下。

## 規則

- 一般開發照 [template/CLAUDE.md](template/CLAUDE.md) 的 4 條最高原則與 FORBIDDEN；這個 repo 沒有 backend / frontend，相關章節不適用
- **程式用 TypeScript 寫**：範本的 hooks、scripts 與 `install.mjs`、`lib/update.mjs` 都是 `src/**/*.mts` 產生的，改 `src/` 再跑 `npm run build`，產生的 `.mjs` 一起 commit；不要直接改 `.mjs`（🛡️ pre-commit 與 CI 的 `build --check` 擋）。`src/` 只能用擦得掉的型別語法（`erasableSyntaxOnly`），產生的 `.mjs` 要能在 Node 18 跑、不需要安裝套件。tests、evals、tools 直接寫 `.ts`。驗證加跑 `npm run typecheck`
- **先驗證再修**：修防護缺口前，先在真的 Claude Code（`claude -p` 沙盒）重現問題，屬實才改；改完用同一個情境證明修好，懷疑錯了就照實回報、不改
- **維護模式（v2.0.0 起）**：`template/.claude/TEMPLATE_VERSION` 是 2.0.0 以上就適用。只有三種情況才改 `template/`：套用範本的專案實地回報、Claude Code / Cursor 改版讓防護失效、誤擋干擾日常工作。自己想到或審查找到的「理論上可以繞過」只開 issue 記錄，不馬上修；發版累積一批再發（每次發版要跑 1 小時以上的評估）
- **`block-inline-secrets` 的漏擋回報先問「AI 平常會這樣寫嗎」**：會（一般的讀檔指令、常見的轉向與管線）→ 照「先驗證再修」處理；要刻意變形才寫得出來（shell 展開、指令替換、部分加引號、分成兩條指令）→ 指向 [ai-agent-security.md](template/.claude/docs/shared/ai-agent-security.md) 第 4 節的已知限制，不開 PR（2026-12-10 使用者決定：PR #53 三輪獨立審查都 FAIL，每輪修完都有新變形與新誤擋）。這類變形也不開 issue（同日使用者決定），回報時指向第 4 節即可。獨立審查找到這類變形寫成 NOTES，不算 FAIL
- 改了 `block-inline-secrets` → 跑 `tests/secrets-snapshot.test.ts`（一大組讀 `.env` 的指令與快照比對，🛡️ `npm test` 擋）：原本擋、現在放行 = 退步，先找出原因；真的要放寬，逐條確認不會讀出內容後用 `UPDATE_SNAPSHOT=1` 更新快照，PR 說明列出 `deny` 變 `allow` 的指令；擋得更嚴也要更新快照
- 改了 `template/` 的規則 → 在 `template/` 內跑 `node scripts/sync-cursor-rules.mjs`，並同步改 `i18n/en/` 的英文版（逐行對應，🛡️ `tests/i18n.test.ts` 擋結構不一致；意思要自己核對）
- 改了 `template/` → 在 [CHANGELOG.md](CHANGELOG.md) 最上面的 `## [Unreleased]` 加條目；**feature 分支不升版**：不動 `template/.claude/TEMPLATE_VERSION`、README 的 e2e / Cursor 紀錄
- **GitHub 上的文字要讓外國人看得懂**（2026-12-30 使用者決定）：CHANGELOG 每一條的第一行寫一句英文摘要（結尾加 `<br>`），下一行開始寫中文（🛡️ `tests/rules-consistency.test.ts` 擋 v2.2.2 之後的條目；舊版本不回頭翻）；issue 與 PR 的標題用英文（PR 照 `type(scope): 主旨` 的格式），內文維持中文
- **發版另開 release PR**（從最新 main 開 `release/v<版本>`）：把 `[Unreleased]` 改成版本號、同步 `TEMPLATE_VERSION`（🛡️ 測試擋）；跑完整 e2e（`npm run test:e2e`）與 Cursor（`npm run test:cursor`，會用 Cursor 額度），通過後更新 README 的紀錄（🛡️ 測試擋）
- 改了防護機制或規則重點 → 發版的 release PR 重跑量化評估（新增情境的 PR 先用 `--only <id>` 跑那個情境；`npm run eval`，約 306 次 haiku 呼叫、1 小時以上，執行前要先問使用者；不載入也不動 `~/.claude/CLAUDE.md`（沙盒放在家目錄外，Windows 是 `C:\rule-eval-tmp`），其他 session 照常工作），更新 [evals/RESULTS.md](evals/RESULTS.md)（🛡️ 新增情境沒重跑會被測試擋）
- **改動一律走 PR，不直接 push 到 `main`**（🛡️ GitHub branch protection 擋，管理員也一樣）：從最新的 `origin/main` 開分支 → `git push -u origin <分支>` → `gh pr create` → CI 的「All tests」通過、**獨立審查 PASS** 才 `gh pr merge <PR> --rebase --delete-branch --match-head-commit <PASS 的 sha>`（維持線性歷史；審查後才 push 的 commit 不會被合併）。獨立審查：先 rebase 到最新 main，再開一個新的子代理（不是寫這個 PR 的 session），先讀 [reviewer.md](template/.claude/agents/reviewer.md) 照它做（唯讀、不留言），審查 `gh pr diff <PR>`；審查的 commit 用 PR 的 `headRefOid`，`trust.mjs verdict` 那行不適用（這個 repo 沒有）。交辦的 session 把結果（第一行 PASS / PASS+NOTES / FAIL、問題附證據）用 `gh pr comment` 留在 PR。`PASS+NOTES` 算 PASS，NOTES 驗證屬實的再開 PR 修；FAIL 先驗證屬實再修，不屬實就附證據回報使用者決定；PR 有新的 commit（包含只有 rebase）要重新審查；審查超過 30 分鐘沒有結果就回報使用者（2026-12-01：交叉審查抓到作者自審漏掉的問題，例 #9）。`main` 有新 commit 時要先 rebase 再推（branch protection 要求分支是最新的），CI 會重跑。push 與 merge 前都要使用者同意。CI 的 job 一步都沒執行就被取消、annotation 寫「not acquired by Runner」→ GitHub 分配不到機器（macOS arm64 常見），不是測試失敗：`gh run rerun <run id> --failed` 重跑
- 新版 merge 後打 tag：`git switch main`、`git pull --ff-only`，在 merge 後的 commit 上 `git tag -a v<版本> -m "v<版本>"`，再 `git push origin v<版本>`（push 前一樣要使用者同意）
- **多個 session 同時改這個 repo**（照 [parallel-work.md](template/.claude/docs/shared/parallel-work.md)）：開工不用等別人 merge，merge 才排隊；要等對方或會改到同一批檔案 → 用 `ListAgents` / `SendMessage` 直接講好順序與檔案，不被動等待；每次等待都要有時限，時間到就回報使用者。後 merge 的照上面「改動一律走 PR」rebase 到最新 main（這個 repo 用 rebase，範本文件寫的 `git merge origin/main` 是給套用的專案）
- 新增含【填寫】的檔案 → 補 [examples/fill-in-example.md](examples/fill-in-example.md)（🛡️ 測試擋）
- 驗證：`npm test`；跨平台問題用 Docker（`node:22`）在 Linux 再跑一次；CI 跑 Ubuntu / Windows / macOS
