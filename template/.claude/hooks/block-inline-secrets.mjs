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
//   5) 常見工具的密碼短參數：mysql -p密碼、sshpass -p、redis-cli -a、docker login -p；aws configure set 機密
//   6) 格式明確的金鑰直接出現在指令裡（GitHub、AWS、Slack…，與 scripts/check-staged-secrets.mjs 相同）
// 這是列舉清單：沒列到的工具的密碼參數、沒有固定格式的密碼（例：echo 密碼）看不出來。
// 放行：值是變數、指令替換或子運算式（$VAR、$(cat 檔案)、`cat 檔案`、(Get-Content 檔案)、PowerShell 的 [型別]::方法(檔案)、
//   不加括號的 Get-Content / gc / cat / type / Get-Secret / Read-Host / Import-Clixml），因為值本身沒出現在命令列。
//   PowerShell 的轉型（[string]'值'）照擋：值還是寫在命令列上。
import fs from 'node:fs';

const WORDS = 'PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|APIKEY|API_KEY|_KEY|_PASS|PRIVATE_KEY|ACCESS_KEY';
// 值的第一個字元：不是空白、引號、$、反引號、左括號（那些代表沒有值，或值來自變數 / 指令）
const LITERAL = `['"]?[^\\s'"$\`(]`;

// 格式明確的金鑰。要和 scripts/check-staged-secrets.mjs 的 PATTERNS 一致（兩支各自獨立執行，不互相 import）
const KEY_FORMATS = [
  /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b[rs]k_live_[0-9A-Za-z]{16,}/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/,
];

// 名字像機密、其實是一般設定的變數（這支 hook 是直接拒絕，誤擋時使用者按同意也過不了，所以要排除）。
// 專案自己的變數名加進 project-rules.json 的 notSecret。這裡不排除 _ID：有些 ID 就是機密（例：SECRET_ID）
const NOT_SECRET = new RegExp(
  '^(' +
    '([A-Z0-9_]*_)?(SORT|CACHE|PRIMARY|FOREIGN|PARTITION|GROUP|ROUTING|INDEX|UNIQUE|PUBLIC|TRANSLATION|IDEMPOTENCY|OBJECT|ROW|RANGE)_KEYS?' + // 各種「鍵」
    '|([A-Z0-9_]*_)?(MAX|MIN|TOTAL|NUM)_([A-Z0-9_]+_)?TOKENS' + // LLM token 數量（要是完整單字，ADMIN_TOKENS 不算；只收複數）
    '|([A-Z0-9_]*_)?TOKENS_(MAX|MIN|LIMIT|COUNT|PER_[A-Z]+)' +
    '|[A-Z0-9_]*(PASSWORD|PASSWD|SECRET|TOKEN|KEY|CREDENTIALS?)_(MIN|MAX|LENGTH|LEN|MIN_LENGTH|MAX_LENGTH|COUNT|LIMIT|TTL|EXPIRY|EXPIRES|EXPIRES_IN|TIMEOUT|TYPE|ENABLED|REQUIRED|POLICY|ALGORITHM|ALG|FORMAT|HEADER|ISSUER|AUDIENCE|ROUNDS|ROTATION_DAYS|FILE|PATH|DIR)' +
    '|[A-Z0-9_]*TOKEN_(URL|URI|ENDPOINT)' +
    ')$',
  'i',
);

// 專案自己的規則放在同目錄的 project-rules.json（範本升級時不會被蓋掉）。
// 用 JSON 而不是 JS：檔案壞掉或某一條寫錯時只有那部分沒作用，不會拖垮內建規則；由 scripts/check-guardrails.mjs 檢查。
function projectRules(key) {
  try {
    const list = JSON.parse(fs.readFileSync(new URL('./project-rules.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))[key];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function matchesRule(rule, cmd) {
  try {
    return typeof rule.pattern === 'string' && rule.pattern !== '' && new RegExp(rule.pattern, 'i').test(cmd);
  } catch {
    return false;
  }
}
const ownNotSecret = new Set(projectRules('notSecret').map((r) => String(r?.name ?? '').toUpperCase()));

// 機密型環境變數。bash：NAME=value（= 後面緊接值；`NAME= cmd` 是空值，不算）；PowerShell：$env:NAME = value（不分大小寫）
const ASSIGNMENTS = [
  new RegExp(`(?:^|[\\s;&|(])([A-Z0-9_]*(?:${WORDS})[A-Z0-9_]*)=${LITERAL}`, 'g'),
  // [型別]::成員 是靜態呼叫（例：[System.IO.File]::ReadAllText(檔案)），值不在命令列上；2.1.332 實測原本 2/2 誤擋
  // 從別的地方讀值的 cmdlet（Get-Content 檔案，不加括號）也一樣（v1.19.0 評估 1 次、2.1.332 實測 2/2 誤擋）；
  // 只放行這幾個：其他不加引號的字 PowerShell 會當成指令執行，但那個字本身仍寫在命令列上
  new RegExp(`\\$env:([A-Z0-9_]*(?:${WORDS})[A-Z0-9_]*)\\s*=\\s*(?!\\[[\\w.]+\\]::)(?!(?:Get-Content|gc|cat|type|Get-Secret|Read-Host|Import-Clixml)(?=\\s|;|$))${LITERAL}`, 'gi'),
];
const assignsSecret = (cmd) => ASSIGNMENTS.some((re) => [...cmd.matchAll(re)].some((m) => !NOT_SECRET.test(m[1]) && !ownNotSecret.has(m[1].toUpperCase())));

const RULES = [
  // URL 內嵌帳密（密碼是 $VAR 時放行）
  /:\/\/[^/\s:@'"]+:(?![$`])[^/\s@'"]+@/,
  // Authorization 標頭寫死值
  /\b(Bearer|Basic)\s+(?![$`(])[A-Za-z0-9._~+/=-]{12,}/,
  // curl -u / --user user:password
  /\bcurl\b[^|;&]*\s(-u|--user)\s+['"]?[^\s:'"]+:(?![$`])[^\s'"]+/,
  // 機密型參數 --password=xxx 等（--password 單獨使用是要求互動輸入，不算）
  new RegExp(`--(password|passwd|token|secret|api-key|apikey|access-key|private-key)=${LITERAL}`, 'i'),
  // 密碼短參數。mysql 的密碼緊接在 -p 後面（-p 單獨使用是互動輸入）；-p3306:3306 是 docker 的 port
  new RegExp(`\\b(mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\\b[^;|&\\n]*\\s-p(?!\\d+:\\d)${LITERAL}`),
  new RegExp(`\\bsshpass\\s+-p\\s*${LITERAL}`),
  new RegExp(`\\bredis-cli\\b[^;|&\\n]*\\s-a\\s+${LITERAL}`),
  new RegExp(`\\b(docker|podman)\\s+login\\b[^;|&\\n]*\\s(-p|--password)\\s+${LITERAL}`),
  new RegExp(`\\baws\\s+configure\\s+set\\s+[\\w.-]*(secret_access_key|session_token)\\s+${LITERAL}`),
  ...KEY_FORMATS,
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

if (assignsSecret(cmd) || RULES.some((re) => re.test(cmd)) || projectRules('secret').some((r) => matchesRule(r, cmd))) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '🚫 這條指令把機密值（password / API key / token / Authorization 標頭 / URL 內嵌帳密）寫進了命令列，命令列會被記錄進對話＝外露，禁止執行。\n\n' +
          '改法：機密一律放在 .env 或檔案中，指令只引用檔案或變數（例：$(cat <token 檔>)、$env:X = (Get-Content <檔>)），不要把值直接寫在指令裡。\n' +
          '誤判（只是一般設定、不是機密）→ 不要換寫法繞過，告訴使用者，由使用者決定要不要把變數名加進 .claude/hooks/project-rules.json 的 notSecret。\n\n' +
          '🚫 This command puts a secret value on the command line, where it is recorded in the conversation. Blocked.\n' +
          'Fix: keep secrets in .env or a file and reference the file or a variable, never the value.\n' +
          'False positive (a plain setting, not a secret) → do not rewrite the command to get around it; tell the user, who decides whether to add the name to notSecret in .claude/hooks/project-rules.json.',
      },
    }),
  );
}
process.exit(0);
