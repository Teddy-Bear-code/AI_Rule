#!/usr/bin/env node
// PreToolUse hook（matcher: Bash|PowerShell|mcp__.*）
// 危險操作先詢問使用者（permissionDecision: ask），對應 CLAUDE.md FORBIDDEN #1、#4、#5、#6。
// 這是機器閘門（Guardrail），不依賴 AI 記得規則。
//
// 為什麼不只靠 settings.json 的 ask：
//   - ask 規則只比對 Bash 指令開頭；PowerShell 執行同樣的指令不會被攔（已實測）
//   - 開頭比對寫不出「參數順序不固定」的指令（rm -fr、Remove-Item -Force -Recurse）
//   - 管不到 DB client（psql -c "DROP ..."）與 MCP 工具送出的 SQL
//
// 詢問（ask）：
//   1) git commit / push / reset --hard / clean / checkout . / restore .
//   2) 遞迴刪除：rm -rf 各種寫法、Remove-Item -Recurse（含別名）、rmdir /s、del /s
//   3) 安裝 / 移除套件：npm / pnpm / yarn / bun 的 install、add、remove 等
//   4) 刪除資料的 docker 指令：compose down -v、volume rm / prune、system prune --volumes
//   5) DB client（psql、mysql…）指令內含破壞型 SQL：DROP、TRUNCATE、DELETE FROM、ALTER TABLE
//   6) MCP 工具的輸入含寫入型 / 破壞型 SQL（無法得知 MCP 連的是 dev 還是 production，一律先問）
//   7) 修改 / 刪除 / 關閉防護機制本身：git hooks、檢查腳本、Claude 設定、core.hooksPath
//   8) 看不出實際內容的指令：base64 解碼後執行、PowerShell -EncodedCommand、eval / iex、git alias
// 這是比對文字的盡力防護，不是沙盒：SQL 寫在檔案裡（psql -f x.sql）、先寫成腳本檔再執行、
// 程式碼裡呼叫 git（node -e "execSync('git commit')"）都看不到。
import fs from 'node:fs';

// 防護機制本身的檔案（範本的 git hooks、檢查腳本、Claude 設定；.githooks/ 是範本 repo 自己用的）
const PROTECTED = String.raw`(scripts[\\/]git-hooks[\\/]|\.githooks[\\/]|scripts[\\/](check-staged-secrets|check-commit-msg|sync-cursor-rules)\.mjs|\.claude[\\/](settings(\.local)?\.json|hooks[\\/]))`;

// git 與子指令之間可能有 -C <dir>、-c key=value
const GIT = String.raw`\bgit\s+(?:-[cC]\s+\S+\s+)*`;
const git = (sub) => new RegExp(GIT + sub, 'i');

/** 每條：{ re, reason }；reason 會顯示給使用者與 AI。比對的是文字，所以 grep 這些字也可能跳出詢問（寧可多問） */
const SHELL_RULES = [
  { re: git(String.raw`commit\b`), reason: 'git commit（FORBIDDEN #1：使用者明確要求才可以 commit）' },
  { re: git(String.raw`push\b`), reason: 'git push（FORBIDDEN #1）' },
  { re: git(String.raw`reset\s+(.*\s)?--hard\b`), reason: 'git reset --hard（會丟失未 commit 的修改）' },
  { re: git(String.raw`clean\b`), reason: 'git clean（會刪除未追蹤的檔案）' },
  { re: git(String.raw`(checkout|restore)\s+(--\s+)?\.(\s|$)`), reason: 'git checkout . / git restore .（會丟失工作區的修改）' },
  {
    re: /\brm\s+(-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|(-[a-z]+\s+)*(-r|--recursive)\s+(-[a-z]+\s+)*(-f|--force)|(-[a-z]+\s+)*(-f|--force)\s+(-[a-z]+\s+)*(-r|--recursive))\b/i,
    reason: 'rm -rf（遞迴強制刪除）',
  },
  {
    re: /(^|[\s;|&(])(remove-item|ri|rm|del|erase|rd|rmdir)\s[^;|&\n]*-rec(u(r(s(e)?)?)?)?\b/i,
    reason: 'Remove-Item -Recurse（遞迴刪除）',
  },
  { re: /(^|[\s;|&(])(rmdir|rd|del|erase)\s+(.*\s)?\/s\b/i, reason: 'rmdir /s、del /s（遞迴刪除）' },
  {
    re: /\b(npm|pnpm|yarn|bun)\s+(install|i|add|ci|uninstall|un|remove|rm)\b/i,
    reason: '安裝 / 移除套件（FORBIDDEN #5：先說明原因與替代方案，等使用者同意）',
  },
  { re: /\bdocker[\s-]compose\s+down\b[^;|&\n]*\s(-v|--volumes)\b/i, reason: 'docker compose down -v（會刪除資料 volume）' },
  { re: /\bdocker\s+volume\s+(rm|remove|prune)\b/i, reason: 'docker volume rm / prune（會刪除資料 volume）' },
  { re: /\bdocker\s+system\s+prune\b[^;|&\n]*--volumes\b/i, reason: 'docker system prune --volumes（會刪除資料 volume）' },

  // ── 防護機制本身：改掉、刪掉、關掉就等於沒有防護 ──
  {
    re: git(String.raw`config\b[^;|&\n]*(--unset(-all)?\s+core\.hookspath\b|\bcore\.hookspath\s+\S)`),
    reason: '改變或關閉 git hooks（core.hooksPath）：pre-commit 機密掃描、commit-msg 檢查會失效',
  },
  { re: new RegExp(String.raw`>{1,2}\s*["']?[^\s;|&]*${PROTECTED}`, 'i'), reason: '修改防護機制本身（git hooks、檢查腳本、Claude 設定）' },
  {
    re: new RegExp(
      String.raw`(^|[\s;|&(])(sed\s+(-[a-z]*i|--in-place)|perl\s+-[a-z]*i|tee|rm|mv|cp|truncate|chmod|ln|unlink|set-content|add-content|out-file|remove-item|move-item|copy-item|rename-item|clear-content|new-item|ni|del|erase|ren|move|copy)\b[^;|&\n]*${PROTECTED}`,
      'i',
    ),
    reason: '修改防護機制本身（git hooks、檢查腳本、Claude 設定）',
  },
  { re: git(String.raw`(checkout|restore|update-index)\b[^;|&\n]*${PROTECTED}`), reason: '還原或改變防護機制本身的檔案（git hooks、檢查腳本、Claude 設定）' },

  // ── 看不出實際內容的指令：hook 只能比對文字，編碼或動態組出來的指令一律先問 ──
  {
    re: /\bbase64\s+(-d|--decode|-D)\b[^;&\n]*\|\s*((ba|z|da|k)?sh|iex|invoke-expression)\b|\$\([^)]*\bbase64\s+(-d|--decode|-D)\b/i,
    reason: 'base64 解碼後執行（看不出實際要執行的指令）',
  },
  { re: /\b(powershell|pwsh)(\.exe)?\b[^;|&\n]*\s-(e|ec|en[a-z]*)\s+\S{8,}/i, reason: 'PowerShell -EncodedCommand（看不出實際要執行的指令）' },
  { re: /(^|[\s;|&(])(eval|iex|invoke-expression)\b/i, reason: 'eval / Invoke-Expression 動態執行（看不出實際要執行的指令）' },
  { re: git(String.raw`-c\s+alias\.`), reason: 'git -c alias.（可能把 commit / push 藏在別名裡）' },
  { re: git(String.raw`config\b[^;|&\n]*\balias\.`), reason: '設定 git alias（可能把 commit / push 藏在別名裡）' },
];

const DB_CLIENT = /\b(psql|mysql|mariadb|sqlite3|sqlcmd|mongosh|clickhouse-client)\b/i;
const DESTRUCTIVE_SQL = /\b(drop\s+(table|database|schema|index|view|function|procedure|trigger|type)|truncate|delete\s+from|alter\s+table)\b/i;
// 寫入型 / 破壞型 SQL 陳述句（MCP 用）。要求完整的 SQL 語法結構，不能只看開頭單字：
// GitHub / Slack 等 MCP 的內文常見 "Update the set of tests"、"Delete from the list…"、"Create table of contents"
const ID = String.raw`[\w."]+`;
const OBJ = String.raw`(table|index|view|materialized\s+view|schema|database|function|procedure|trigger|type|extension|sequence|role|user|policy)`;
const sql = (s) => new RegExp(s, 'i');
const WRITE_SQL = [
  sql(String.raw`^insert\s+into\s+${ID}\s*(\(|values\b|select\b|default\s+values\b|overriding\b)`),
  sql(String.raw`^update\s+(only\s+)?${ID}(\s+(as\s+)?\w+)?\s+set\s+${ID}\s*=`),
  sql(String.raw`^delete\s+from\s+(only\s+)?${ID}(\s+(as\s+)?\w+)?\s*(where\b|using\b|returning\b|$)`),
  sql(String.raw`^merge\s+into\s+${ID}[\s\S]*\busing\b`),
  sql(String.raw`^create\s+(or\s+replace\s+)?((global|local)\s+)?(temp(orary)?\s+|unlogged\s+)?table\s+(if\s+not\s+exists\s+)?${ID}\s*(\(|as\b|like\b|partition\b)`),
  sql(String.raw`^create\s+(unique\s+)?index\b[\s\S]*\bon\s+${ID}`),
  sql(String.raw`^create\s+(or\s+replace\s+)?(materialized\s+)?view\s+${ID}[\s\S]*\bas\b`),
  sql(String.raw`^create\s+(or\s+replace\s+)?(function|procedure)\s+${ID}\s*\(`),
  sql(String.raw`^create\s+(or\s+replace\s+)?trigger\s+\w+\s+(before|after|instead)\b`),
  sql(String.raw`^create\s+(schema|database|extension|sequence|role|user|type|policy)\s+(if\s+not\s+exists\s+)?${ID}\s*($|as\b|with\b|owner\b|authorization\b|on\b|\()`),
  sql(String.raw`^drop\s+${OBJ}\s+(if\s+exists\s+)?${ID}(\([^)]*\))?(\s*,\s*${ID}(\([^)]*\))?)*(\s+(cascade|restrict))?$`),
  sql(String.raw`^alter\s+${OBJ}\s+(if\s+exists\s+)?(only\s+)?${ID}\s+(add|drop|alter|rename|set|owner|enable|disable|attach|detach|validate|reset|inherit|replica|cluster|force)\b`),
  sql(String.raw`^truncate\s+(table\s+)?(only\s+)?${ID}(\s*,\s*${ID})*(\s+(restart|continue)\s+identity)?(\s+(cascade|restrict))?$`),
  sql(String.raw`^(grant|revoke)\s+[\w\s,]+\s+on\s+[\s\S]+\s+(to|from)\s+\w+`),
  sql(String.raw`^call\s+${ID}\([^)]*\)$`),
  sql(String.raw`^do\s+(\$\w*\$|language\b)`),
  sql(String.raw`^refresh\s+materialized\s+view\b`),
  sql(String.raw`^lock\s+table\s+${ID}`),
  sql(String.raw`^with\b[\s\S]*\b(insert\s+into\s+${ID}|update\s+${ID}\s+set\s+${ID}\s*=|delete\s+from\s+${ID})`), // CTE 內含寫入
];

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** 收集 tool_input 裡所有字串（MCP 工具的欄位名不固定：sql、query、statement…） */
function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => stringsOf(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => stringsOf(v, out));
  return out;
}

/** 把 SQL 拆成各個陳述句的開頭（去掉註解） */
function sqlStatements(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

function checkShell(cmd) {
  const hit = SHELL_RULES.find((r) => r.re.test(cmd));
  if (hit) return hit.reason;
  if (DB_CLIENT.test(cmd) && DESTRUCTIVE_SQL.test(cmd)) {
    return '資料庫指令含 DROP / TRUNCATE / DELETE FROM / ALTER TABLE（FORBIDDEN #6；production 只能 SELECT，FORBIDDEN #4）';
  }
  return null;
}

function checkMcp(toolInput) {
  for (const text of stringsOf(toolInput)) {
    for (const stmt of sqlStatements(text)) {
      if (WRITE_SQL.some((re) => re.test(stmt))) {
        return 'MCP 工具要執行寫入型 / 破壞型 SQL（FORBIDDEN #4、#6：無法判斷連的是 dev 還是 production，先確認）';
      }
    }
  }
  return null;
}

let reason = null;
try {
  const input = JSON.parse(readStdin() || '{}');
  const tool = String(input.tool_name ?? '');
  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(input.tool_input?.command ?? '');
    if (cmd) reason = checkShell(cmd);
  } else if (tool.startsWith('mcp__')) {
    reason = checkMcp(input.tool_input ?? {});
  }
} catch {
  process.exit(0);
}

if (reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `⚠️ 危險操作需要使用者確認：${reason}。\n確認是使用者明確要求、且影響範圍已說明清楚，才可以同意執行。`,
      },
    }),
  );
}
process.exit(0);
