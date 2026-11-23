# CLAUDE.md（開發這個範本 repo）

這個 repo 是 AI 規則範本本身。**要套用到其他專案的規則在 [template/](template/)**；本檔只規範「怎麼開發這個 repo」。

## 這個 repo 自己也用範本的防護（dogfooding）

| 防護 | 設定 | 說明 |
|---|---|---|
| Claude Code hooks | [.claude/settings.json](.claude/settings.json) | 直接引用 `template/.claude/hooks/`：危險操作先詢問、擋命令列機密、開工時檢查遠端 |
| 權限 | 同上 | 與範本相同的 `ask` / `deny`（🛡️ `tests/rules-consistency.test.mjs` 檢查兩邊一致） |
| git hooks | [.githooks/](.githooks/) | pre-commit：機密掃描 + `template/.cursor` 同步檢查；commit-msg：AI 署名 |

每個 clone 設一次：`git config core.hooksPath .githooks`

改規則時的自動同步 hook（`sync-cursor-rules-on-edit.mjs`）只認得專案根目錄的 `.claude/`，在這個 repo 不適用；改了 `template/` 的規則要自己跑同步，忘了會被 pre-commit 擋下。

## 規則

- 一般開發照 [template/CLAUDE.md](template/CLAUDE.md) 的 4 條最高原則與 FORBIDDEN；這個 repo 沒有 backend / frontend，相關章節不適用
- **先驗證再修**：修防護缺口前，先在真的 Claude Code（`claude -p` 沙盒）重現問題，屬實才改；改完用同一個情境證明修好，懷疑錯了就照實回報、不改
- 改了 `template/` 的規則 → 在 `template/` 內跑 `node scripts/sync-cursor-rules.mjs`
- 改了 `template/` → [CHANGELOG.md](CHANGELOG.md) 新增版本、同步 `template/.claude/TEMPLATE_VERSION`（🛡️ 測試擋）
- 發新版前跑完整 e2e（`npm run test:e2e`），通過後更新 README 的「最後一次完整 e2e 通過」紀錄（🛡️ 測試擋）
- 新增含【填寫】的檔案 → 補 [examples/fill-in-example.md](examples/fill-in-example.md)（🛡️ 測試擋）
- 驗證：`npm test`；跨平台問題用 Docker（`node:22`）在 Linux 再跑一次；CI 跑 Ubuntu / Windows / macOS
