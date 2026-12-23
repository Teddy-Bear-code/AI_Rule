---
description: 踩坑紀錄索引：依主題找對應檔案、新增紀錄的格式與拆分規則
---

# 踩過的坑（索引）

只記錄**實際發生過**、花了時間才找出原因的問題，不是理論上的注意事項。
遇到奇怪的建置 / 執行問題時，**先看下表找主題，只讀相關的那一份**。

## 主題索引

| 檔案 | 涵蓋 |
|---|---|
| [windows.md](windows.md) | Windows / Git Bash：行程關不掉、heredoc、控制字元、路徑轉換、檔案鎖、換行符、PowerShell 編碼、非 ASCII 路徑、Gradle、os.replace、pythonw、刪除 worktree |
| [javascript-typescript.md](javascript-typescript.md) | JS / TS / 建置：`String.replace` 的 `$$`、日期、tsBuildInfo、esbuild、`\b` 遇到中文、monorepo 解析 |
| [nestjs.md](nestjs.md) | NestJS / class-validator / Swagger |
| [postgresql.md](postgresql.md) | PostgreSQL：bigint、字串比較、function overload、snake_case |
| [frontend.md](frontend.md) | React / Radix / React Hook Form / TanStack Query / i18n |
| [deploy-and-scripts.md](deploy-and-scripts.md) | 部署、shell 腳本、設定回退、併發與資源歸還、建置產物、`.gitignore` 規則、CI 空跑、git 指令的串接、雲端 agent 的相依、squash merge 帶進 AI 署名、Git LFS 的 hook |

新主題放不進上面任何一份 → 開新檔（檔名用主題英文 kebab-case），並**在這張表加一列**。

## 新增紀錄（MANDATORY：踩坑修好後要記）

1. 先用 grep 搜尋關鍵字（錯誤訊息、套件名），有相近的紀錄就**更新那一筆**，不重複新增
2. 放進對應主題的檔案，照下面的格式
3. 屬於「AI 做法錯誤 / 規則缺漏」的不記這裡，要改 `.claude/rules/`（見 [rules-maintenance.md](../shared/rules-maintenance.md)「踩坑後更新規則」）
4. 已經記在這裡卻又踩到 → 提升到 `rules/`（用 `paths` 自動載入）或改成程式檢查
5. 寫完跑 `node scripts/sync-cursor-rules.mjs`

```markdown
### <一句話標題：什麼東西在什麼情況下會壞>

- **日期**：YYYY-MM-DD
- **症狀**：看到什麼現象（錯誤訊息原文、畫面表現）
- **原因**：真正的原因
- **解法**：怎麼修
- **判斷方式**：下次怎麼快速確認是不是同一個問題
- **防再犯**：已寫入哪條規則 / 已加哪個檢查（沒有就寫「無」）
```

## 拆分規則

- 每份主題檔 **≤150 行**（🛡️ 由 `node scripts/sync-cursor-rules.mjs --check` 擋）
- 超過時依子主題再拆（例：`postgresql.md` → `postgresql-migration.md`、`postgresql-query.md`），並更新上方索引
- 拆之前先刪：已經不會再發生的坑（例：套件已升級、程式已移除），刪除時在 commit 說明原因
- 每份檔案開頭的 `description` 要列出涵蓋的關鍵字，Cursor 靠它決定要不要讀
- ❌ 不要在紀錄裡貼出實際的控制字元（`\0`、`\x1b`），用文字描述；含控制字元的檔案會被 grep 當成 binary，整份搜尋不到
