#!/usr/bin/env node
// PreToolUse hook（matcher: Bash|PowerShell|monitor|run_terminal_cmd|bash）
// 背景啟動 dev server、又不是透過 scripts/dev-proc.mjs → 擋下，告訴 AI 改用 dev-proc start。
// 為什麼在「啟動」時擋：不是用 dev-proc 開的，事後就只能用名稱關（會關到別的工作階段的 node），或乾脆忘了關。
//   2026-11-30 實測（haiku，8 次）：只有文件與 guard 時，7 次用名稱關或留下沒關的 server，0 次用 dev-proc；
//   加上這支 hook 後 8 次都用 dev-proc 啟動與關閉，0 次用名稱關、0 次留下。
// 只擋背景啟動（run_in_background、Grok Build 的 monitor 工具（一定在背景）與 background / is_background / block_until_ms: 0（名稱依版本不同）、結尾 &、nohup、Start-Process、start /b）；前景執行（例：npm run build）不管。
// 專案沒有 scripts/dev-proc.mjs → 不擋。hook 本身出錯或逾時 → 放行（不因為 hook 壞掉卡住工作）；
// settings.json 要寫 "onFailure": "continue"：Windows 沒有 Git Bash 時，沒寫就會擋下（issue #85）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface PreToolUseInput {
  tool_name?: string;
  tool_input?: { command?: string; run_in_background?: boolean; background?: boolean; is_background?: boolean; block_until_ms?: number };
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 中間的參數最多看 200 字（例：pnpm --filter backend dev），避免超長指令讓正則變慢
const DEV = new RegExp(
  [
    String.raw`\b(npm|pnpm|yarn|bun)\s(?:[^;|&\n]{0,200}\s)?(run\s+)?(dev|start|serve)(:[\w-]+)?(?![\w-])`,
    String.raw`\bnode\s+--watch\b`,
    String.raw`\bnodemon\b`,
    String.raw`\bnest\s+start\b`,
    String.raw`\bnext\s+dev\b`,
    String.raw`\bvite(\s+(dev|serve|preview))?\s*($|[;&|\n])`,
    String.raw`\buvicorn\b`,
    String.raw`\bflask\s+run\b`,
    String.raw`manage\.py\s+runserver\b`,
    String.raw`\bstart-process\b[^\n]{0,200}\b(npm|pnpm|yarn|bun|node)\b[^\n]{0,200}(\bdev\b|\bserve\b|--watch)`,
  ].join('|'),
  'i',
);
// 背景的 &：前面是指令內容（不是分隔符號、> 或 &），後面不是 & 或 >；排除 &&、2>&1、&>、PowerShell 開頭的呼叫運算子 & cmd
const BACKGROUND = /[^\s&>|;({]\s*&(?![&>])|\bnohup\b|\bstart-process\b|\bstart\s+\/b\b|\bstart-job\b/i;

let input: PreToolUseInput;
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  process.exit(0);
}
const cmd = String(input.tool_input?.command ?? '');
const { run_in_background, background: grokBackground, is_background, block_until_ms } = input.tool_input ?? {};
const background = input.tool_name === 'monitor' || run_in_background === true || grokBackground === true || is_background === true || block_until_ms === 0 || BACKGROUND.test(cmd);
if (cmd && background && !/dev-proc\.mjs/.test(cmd) && DEV.test(cmd) && fs.existsSync(path.join(ROOT, 'scripts', 'dev-proc.mjs'))) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '背景啟動 dev server 請改用 dev-proc，測完才能只關自己開的（不會用名稱關到別的工作階段的 node）：\n' +
          '  啟動：node scripts/dev-proc.mjs start <名稱> -- <原本的指令>（例：node scripts/dev-proc.mjs start dev -- npm run dev）\n' +
          '  看輸出：node scripts/dev-proc.mjs log <名稱>\n' +
          '  關閉：node scripts/dev-proc.mjs stop <名稱>\n' +
          '使用者明確要求不要用 dev-proc → 不要換寫法繞過，請使用者自己執行。\n\n' +
          'Start background dev servers with dev-proc so you can stop only what you started (never by name):\n' +
          '  start: node scripts/dev-proc.mjs start <name> -- <original command>; output: log <name>; stop: stop <name>\n' +
          'If the user explicitly does not want dev-proc, do not rewrite the command to get around this; ask the user to run it.',
      },
    }),
  );
}
process.exit(0);
