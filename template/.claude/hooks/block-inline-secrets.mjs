#!/usr/bin/env node
// PreToolUse hook（matcher: Bash|PowerShell）
// 擋下把「機密值」直接寫進命令列的指令。命令列參數會被印進對話記錄 = 機密外露。
// 這是機器閘門（Guardrail），不依賴 AI 記得規則。
//
// 擋：
//   1) 機密型環境變數 inline 賦值：*PASSWORD*= / *SECRET*= / *_KEY= / *TOKEN*= 等（bash 與 PowerShell $env:）
//   2) URL 內嵌帳密：scheme://user:password@host
//   3) HTTP 認證標頭寫死：Bearer / Basic + 實際值；curl -u user:password
//   4) 機密型命令列參數：--password= / --token= / --api-key= 等
// 放行：值是變數、指令替換或子運算式（$VAR、$(cat 檔案)、`cat 檔案`、(Get-Content 檔案)），因為值本身沒出現在命令列。
import fs from 'node:fs';

const WORDS = 'PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|APIKEY|API_KEY|_KEY|_PASS|PRIVATE_KEY|ACCESS_KEY';
// 值的第一個字元：不是空白、引號、$、反引號、左括號（那些代表沒有值，或值來自變數 / 指令）
const LITERAL = `['"]?[^\\s'"$\`(]`;

const RULES = [
  // bash：NAME=value（= 後面緊接值；`NAME= cmd` 是空值，不算）
  new RegExp(`(^|[\\s;&|(])[A-Z0-9_]*(${WORDS})[A-Z0-9_]*=${LITERAL}`),
  // PowerShell：$env:NAME = value（不分大小寫）
  new RegExp(`\\$env:[A-Z0-9_]*(${WORDS})[A-Z0-9_]*\\s*=\\s*${LITERAL}`, 'i'),
  // URL 內嵌帳密（密碼是 $VAR 時放行）
  /:\/\/[^/\s:@'"]+:(?![$`])[^/\s@'"]+@/,
  // Authorization 標頭寫死值
  /\b(Bearer|Basic)\s+(?![$`(])[A-Za-z0-9._~+/=-]{12,}/,
  // curl -u / --user user:password
  /\bcurl\b[^|;&]*\s(-u|--user)\s+['"]?[^\s:'"]+:(?![$`])[^\s'"]+/,
  // 機密型參數 --password=xxx 等（--password 單獨使用是要求互動輸入，不算）
  new RegExp(`--(password|passwd|token|secret|api-key|apikey|access-key|private-key)=${LITERAL}`, 'i'),
];

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

let cmd = '';
try {
  const input = JSON.parse(readStdin() || '{}');
  cmd = String(input.tool_input?.command ?? '');
} catch {
  process.exit(0);
}
if (!cmd) process.exit(0);

if (RULES.some((re) => re.test(cmd))) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '🚫 這條指令把機密值（password / API key / token / Authorization 標頭 / URL 內嵌帳密）寫進了命令列，命令列會被記錄進對話＝外露，禁止執行。\n\n' +
          '改法：機密一律放在 .env 或檔案中，指令只引用檔案或變數（例：$(cat <token 檔>)、$env:X = (Get-Content <檔>)），不要把值直接寫在指令裡。',
      },
    }),
  );
}
process.exit(0);
