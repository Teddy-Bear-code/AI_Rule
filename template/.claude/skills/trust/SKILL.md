---
name: trust
description: 查看或切換信任模式（嚴謹 / 信任階梯 / 全自動）。用法：/trust、/trust strict、/trust ladder、/trust auto、/trust up、/trust down、/trust sample（抽查 agent 做的 commit / merge）、/trust open（限時全開）、/trust close、/trust log。只有使用者能下這個指令。
disable-model-invocation: true
---

# /trust：信任模式

說明見 [trust-ladder.md](../../docs/shared/trust-ladder.md)。使用者輸入的參數是 `$ARGUMENTS`。

## 步驟

1. 沒有參數，或參數是 `status`：執行 `node scripts/trust.mjs`，用白話說明目前模式、不用問就能做的事、證據、建議
2. 參數是 `strict`、`ladder`、`auto`、`up`、`down`：
   - 執行 `node scripts/trust.mjs <參數>`（不要自己加 `--yes`）
   - Claude Code 會跳出確認：這是使用者自己下的指令，照實說明要切換到哪裡
   - Cursor 會擋下：請使用者在自己的終端機執行同一行指令，不要換寫法繞過
   - 列出前置條件時：逐項說明 ❌ 與 ❓ 代表什麼、怎麼補，然後停下來等使用者決定；使用者看過、明確說要切換，才執行加上 `--yes` 的同一行指令（Claude Code 會再確認一次；Cursor 請使用者自己執行）
3. 切換成功後，照輸出提醒工具本身的權限模式（Claude Code 的 auto 模式、Cursor 的 Run Everything）
4. 參數是 `sample`：執行 `node scripts/trust.mjs sample`，逐項說明要怎麼像使用者一樣實際操作（哪個畫面、哪個 API）；結果請使用者在自己的終端機執行 `node scripts/trust.mjs sampled <sha 或 pr7> OK|BAD [說明]`（agent 記的 OK 不算證據）
5. 參數是 `open`：不要自己執行（只能由使用者開），請使用者在自己的終端機執行 `node scripts/trust.mjs open [小時]`，並說明直接做與仍然詢問的範圍；`close`、`log` 可以直接執行
6. 其他參數：說明可用的參數，不要猜

## 不可以

- 自己修改 `.claude/trust.json`
- 沒有使用者這一次的指令就切換模式；使用者還沒看過前置條件、明確說要切換，就加上 `--yes`
- 用別的寫法繞過確認（例：先寫成腳本再執行）
