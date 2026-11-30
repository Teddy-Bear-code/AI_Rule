# Todos

整夜執行（`node scripts/overnight.mjs`）的任務清單，做法見 [overnight.md](.claude/docs/shared/overnight.md)。
一行一個任務；縮排的下一行寫「完成的條件」，能寫成指令的加一行「驗證：<指令>」（腳本會自己跑）。`[x]` 完成、`[-]` 取消的不會再做；改寫任務文字就會重做。

## Inbox

<!-- 範例（拿掉這段註解的開頭與結尾才會執行）：
1. [ ] 修好登入頁在 375px 寬時按鈕跑版
   完成的條件：375px 與 1280px 的截圖都正常、checkCommand 通過
   驗證：pnpm test --filter login
-->
