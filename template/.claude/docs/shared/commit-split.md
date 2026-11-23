# Commit 分類：讓每個 commit 都能單獨回退

> 硬規則在 [shared.md 的 Git 節](../../rules/shared.md)。這份是判斷方法與範例。
> 目的：出事時能只回退那一件事。

## 1. 判斷標準

**只 `git revert` 這一個 commit，系統還能正常嗎？**

| 問題 | 不行的例子 |
|---|---|
| 還能 check / build？ | 程式引用了新圖片，圖片卻在另一個 commit → revert 圖片那個就 build 失敗 |
| 畫面不破圖、不出現 i18n 鍵名？ | 刪 i18n 鍵與刪使用處分在兩個 commit → revert 後者會顯示鍵名 |
| 產生的型別 / OpenAPI 還一致？ | DTO 改了，產物放在另一個 commit |
| 會不會連帶回退不相干的東西？ | 部署腳本修正和文案在同一個 commit → 為了回退文案連部署修正一起撤掉 |

前三題答「不行」→ 要**合併**；第四題答「會」→ 要**拆開**。

## 2. 必須同一個 commit

| 組合 | 原因 |
|---|---|
| 程式 ＋ 它新引用的檔案（圖片、字型、i18n 鍵） | 分開就有一邊 revert 後破圖或缺鍵 |
| 刪除使用處 ＋ 刪除被用的東西（元件、常數、i18n 鍵、CSS） | 同上，反方向 |
| controller / DTO ＋ 產生的 OpenAPI 與前端型別 | 產物過期 |
| 同一個說法的多語系 ＋ 後端信件 ＋ Swagger 說明 | 只回退一部分會變成新舊說法並存 |
| migration ＋ schema 文件 ＋ DB 驗證斷言 | schema、文件、驗收要同步 |
| 計畫檔的進度更新 ＋ 它對應的改動 | revert 時進度跟著退回，不會說謊 |

## 3. 必須分開

| 分開的兩邊 | 原因 |
|---|---|
| 不同功能（不同 scope） | 一件出事只回退一件 |
| 部署腳本與系統功能 | 部署出事要能只回退腳本 |
| 文案修正與程式邏輯 | 文案常要再改，邏輯回退不該連帶文案 |
| 規則文件（`CLAUDE.md`、`.claude/`＋同步產生的 `.cursor/`） | `docs(rules)` 獨立 |
| 純刪死碼 | `refactor` / `chore` 獨立，revert 時一眼看出不影響功能 |

## 4. 順序

- **被依賴的先**：共用 hook / 元件 → 使用它的頁面；素材 → 引用它的頁面；規則文件 → 照規則做的改動
- 每個 commit 單獨都要能過 check；中間版本是拆 hunk 組出來的，就用暫存 worktree 檢查那個 commit，不要只檢查 HEAD

## 5. 同一個檔案混了兩件事

- 不要整檔塞進其中一個 commit
- 拆 hunk：先組出「只有第一件事」的中間版本 → 寫進 index（`git hash-object -w` ＋ `git update-index --cacheinfo`）→ commit → 再 `git add` 完整檔案 commit 第二件
- ❌ AI 環境不支援互動式 `git add -p`

## 6. 不進 commit

- mockup（`tmp/mockups/**`、比稿 HTML）
- 只有換行符差異的檔案（`git diff --stat` 是空的）
- 別的 session 還在改的檔案：先確認對方做完再收

## 7. 回退

```bash
git revert <sha>              # 產生新的 commit，歷史保留
git revert <新sha> <舊sha>    # 多個時從新到舊
```

- ❌ 不用 `git reset --hard`、不 force push（main 已部署，別人的環境有那段歷史）
- 有 migration 的 commit 不能只靠 revert：migration 只能往前，要另寫一支
