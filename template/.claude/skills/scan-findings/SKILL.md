---
name: scan-findings
description: 背景掃描某一類問題，每個發現附「檔案:行號」與理由，追加寫進 docs/agent-findings.md，不修改任何程式。用法：/scan-findings <範圍> <要找的問題>，例：/scan-findings src/ useEffect 的依賴陣列
---

# /scan-findings：只記錄、不修改

> 信任階梯「每天抽樣」的一部分（見 [trust-ladder.md](../../docs/shared/trust-ladder.md)）：讓背景 agent 大範圍掃描，人只看結果、決定修哪些；同一類問題一再出現就寫成檢查。

使用者輸入的參數是 `$ARGUMENTS`（範圍＋要找的問題）。缺範圍或問題 → 先問清楚，不要猜。

## 步驟

1. 只用讀取工具（Read、Grep、Glob）看範圍內的檔案；不執行會改檔的指令
2. 每個發現記下：`檔案:行號`、問題、理由（為什麼是問題、什麼情況會出錯）、信心（高 / 中 / 低）、建議修法（只寫文字）
3. 不確定是不是問題 → 信心寫「低」並說明哪裡不確定，不要硬湊；沒找到也要記一筆「沒有發現」
4. 追加到 `docs/agent-findings.md`（沒有就建立，第一行 `# Agent findings`），標題用今天的日期：

```markdown
## 2026-11-30 src/：useEffect 的依賴陣列

- [ ] `src/a.tsx:4`（信心：高）依賴陣列是空的，但 effect 讀了 props 的 `id`：id 改變時不會重新抓資料。建議：依賴陣列加上 `id`
```

5. 回覆：發現幾個、各信心幾個、寫在哪裡

## 不可以

- 改 `docs/agent-findings.md` 以外的檔案，看到明顯的錯也一樣（寫進發現就好）
- 刪除或改寫之前的發現（只能追加）
- commit、push

## 在背景執行

Claude Code：工具權限只開讀取與發現檔，agent 就算想修程式也會被拒絕（2026-11-30 實測：要求它「順便修好」，寫入 src 被拒、程式沒變）：

```bash
claude -p "/scan-findings src/ useEffect 的依賴陣列" --allowedTools "Read" "Grep" "Glob" "Edit(docs/agent-findings.md)" "Write(docs/agent-findings.md)"
```

- 每天用排程跑一次（cron、Windows 工作排程器）；不要跟改程式的 agent 在同一個工作目錄同時跑
- Cursor：在對話裡輸入 `/scan-findings`；沒有實測過能不能把寫入限制在一個檔案，跑完用 `git status` 確認只有發現檔被改

## 看結果（使用者）

- 逐條標記：`[x]` 已修、`[-]` 不處理或誤判（後面寫原因）
- 同一類問題出現好幾次 → 寫成檢查（lint、型別、測試），不是一條一條修（CLAUDE.md「踩坑回饋」）
