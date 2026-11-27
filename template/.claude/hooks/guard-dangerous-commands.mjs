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
//   1) git commit / push / reset --hard / clean / checkout . / restore . / branch -D / stash drop、clear；
//      改寫歷史（rebase、filter-branch、update-ref -d）；checkout -f / switch --discard-changes
//   2) 遞迴刪除：rm -r 各種寫法、find -delete、Remove-Item -Recurse（含別名）、rmdir /s、del /s
//   3) 套件：npm / pnpm / yarn / bun 與其他常見套件管理工具的安裝、移除；npx 執行專案沒裝的套件；發佈套件、推送映像檔、gh 的合併 / 刪除 / 發佈
//   4) 刪除資料或基礎設施：docker volume、kubectl delete、terraform apply / destroy、aws / gcloud / az 的刪除
//   5) DB client（psql、mysql…）指令內含破壞型 SQL；會清空資料庫的工具指令（prisma migrate reset…）
//   6) MCP 工具的輸入含寫入型 / 破壞型 SQL（無法得知 MCP 連的是 dev 還是 production，一律先問）
//   7) 修改 / 刪除 / 關閉防護機制本身：git hooks、檢查腳本、Claude 設定、core.hooksPath
//   8) 看不出實際內容的指令：base64 解碼後執行、下載後直接執行、PowerShell -EncodedCommand、eval / iex、git alias
// 模式：Claude Code 在 auto / acceptEdits / bypassPermissions 模式時，標記 relaxable 的規則（目前只有一般的 git commit）不再詢問；
// 其他危險操作照樣詢問。project-rules.json 的 guardMode: "strict" 可以強制永遠詢問。
// 這是列舉常見指令的清單，沒列到的工具不會攔；專案用到別的工具就加進 project-rules.json 的 guard。也是比對文字的盡力防護，不是沙盒：SQL 寫在檔案裡（psql -f x.sql）、先寫成腳本檔再執行、
// 程式碼裡呼叫 git（node -e "execSync('git commit')"）都看不到。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// 防護機制本身的檔案（範本的 git hooks、檢查腳本、Claude 設定；.githooks/ 是範本 repo 自己用的）
const PROTECTED = String.raw`(scripts[\\/]git-hooks[\\/]|\.githooks[\\/]|scripts[\\/](check-staged-secrets|check-staged-code|check-commit-msg|check-guardrails|sync-cursor-rules)\.mjs|\.claude[\\/](settings(\.local)?\.json|hooks[\\/]))`;

// git 與子指令之間可能有 -C <dir>、-c key=value
const GIT = String.raw`\bgit\s+(?:-[cC]\s+\S+\s+)*`;
const git = (sub) => new RegExp(GIT + sub, 'i');

const MODIFY = String.raw`(^|[\s;|&(])(sed\s+(-[a-z]*i|--in-place)|perl\s+-[a-z]*i|tee|rm|mv|cp|truncate|chmod|ln|unlink|set-content|add-content|out-file|remove-item|move-item|copy-item|rename-item|clear-content|new-item|ni|del|erase|ren|move|copy)\b`;
/** 修改、刪除、還原某些路徑的規則（防護機制本身）；pattern 是路徑的正規表示式 */
function protectedRules(pattern) {
  return [
    { re: new RegExp(String.raw`>{1,2}\s*["']?[^\s;|&]*${pattern}`, 'i'), reason: '修改防護機制本身（git hooks、檢查腳本、Claude 設定） / modifies the guardrails themselves' },
    { re: new RegExp(String.raw`${MODIFY}[^;|&\n]*${pattern}`, 'i'), reason: '修改防護機制本身（git hooks、檢查腳本、Claude 設定） / modifies the guardrails themselves' },
    { re: git(String.raw`(checkout|restore|update-index)\b[^;|&\n]*${pattern}`), reason: '還原或改變防護機制本身的檔案（git hooks、檢查腳本、Claude 設定） / restores or changes guardrail files' },
  ];
}

/** 專案自訂的 core.hooksPath（不是 scripts/git-hooks、.githooks 時）也要保護；讀不到就略過 */
function customHooksPattern(cwd) {
  try {
    const r = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd, encoding: 'utf8', timeout: 2000, windowsHide: true });
    const dir = r.status === 0 ? r.stdout.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '') : '';
    if (!dir || /^(scripts\/git-hooks|\.githooks)$/.test(dir)) return null;
    const escaped = dir.split('/').filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(String.raw`[\\/]`);
    return String.raw`${escaped}(?:[\\/]|(?=["'\s;|&)]|$))`;
  } catch {
    return null;
  }
}

/** 每條：{ re, reason }；reason 會顯示給使用者與 AI。比對的是文字，所以 grep 這些字也可能跳出詢問（寧可多問） */
const SHELL_RULES = [
  // 跳過 git hooks 或改寫歷史的 commit：任何模式都詢問
  { re: git(String.raw`commit\b[^;|&\n]*\s(--amend|--no-verify|-[a-zA-Z]*n[a-zA-Z]*)(?=[\s;|&)]|$)`), reason: 'git commit --amend / --no-verify（改寫歷史或跳過 git hooks） / rewrites history or skips git hooks' },
  { re: /\bgit\s+(?:-[cC]\s+\S+\s+)*-c\s+\S+\s+(?:-[cC]\s+\S+\s+)*commit\b/, reason: 'git -c <設定> commit（可能關掉 git hooks） / may disable git hooks' },
  { re: git(String.raw`commit\b`), reason: 'git commit（FORBIDDEN #1：使用者明確要求才可以 commit） / only when the user explicitly asks', relaxable: true },
  { re: git(String.raw`push\b`), reason: 'git push（FORBIDDEN #1） / git push' },
  { re: git(String.raw`reset\s+(.*\s)?--hard\b`), reason: 'git reset --hard（會丟失未 commit 的修改） / loses uncommitted changes' },
  { re: git(String.raw`clean\b`), reason: 'git clean（會刪除未追蹤的檔案） / deletes untracked files' },
  { re: git(String.raw`(checkout|restore)\s+(--\s+)?\.(\s|$)`), reason: 'git checkout . / git restore .（會丟失工作區的修改） / loses working-tree changes' },
  // 大小寫有差：-d 只刪已合併的分支（安全），-D 是強制刪除
  { re: /\bgit\s+(?:-[cC]\s+\S+\s+)*branch\b[^;|&\n]*\s(-[a-zA-Z]*D[a-zA-Z]*|--delete\s[^;|&\n]*--force|--force\s[^;|&\n]*--delete)(?![\w-])/, reason: 'git branch -D（會刪除還沒合併的 commit） / deletes unmerged commits' },
  { re: git(String.raw`(checkout|switch)\s+([^;|&\n]*\s)?(-f|--force|--discard-changes)(?![\w-])`), reason: 'git checkout -f / switch --discard-changes（會丟失工作區的修改） / loses working-tree changes' },
  // --continue / --abort 等是處理進行中的 rebase，不算開始改寫
  { re: git(String.raw`rebase(?![\w-])(?!\s+--(abort|continue|skip|quit|edit-todo|show-current-patch)\b)`), reason: 'git rebase（改寫歷史，FORBIDDEN #1） / rewrites history' },
  { re: git(String.raw`(filter-branch|filter-repo|reflog\s+(expire|delete)|update-ref\s+(.*\s)?(-d|--delete))(?![\w-])`), reason: '改寫歷史或刪除 ref（FORBIDDEN #1） / rewrites history or deletes a ref' },
  { re: git(String.raw`stash\s+(drop|clear)\b`), reason: 'git stash drop / clear（會丟失暫存的修改） / loses stashed changes' },
  {
    re: /\brm\s+(-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|(-[a-z]+\s+)*(-r|--recursive)\s+(-[a-z]+\s+)*(-f|--force)|(-[a-z]+\s+)*(-f|--force)\s+(-[a-z]+\s+)*(-r|--recursive))\b/i,
    reason: 'rm -rf（遞迴強制刪除） / recursive forced delete',
  },
  // 沒有 -f 也是遞迴刪除；git rm -r 可從 git 還原（有未 commit 的修改時 git 會拒絕），不算
  { re: /(?<!\bgit\s+(?:-c\s+\S+\s+)*)(?<![\w-])rm\s(?:[^;|&\n]*\s)?(-[dfiv]*r[dfivr]*|--recursive)(?![\w-])/i, reason: 'rm -r（遞迴刪除） / recursive delete' },
  { re: /(^|[\s;|&(])find\s[^;|&\n]*\s(-delete\b|-exec(dir)?\s+(\S*\/)?rm\b)/, reason: 'find -delete（遞迴刪除） / recursive delete' },
  {
    re: /(^|[\s;|&(])(remove-item|ri|rm|del|erase|rd|rmdir)\s[^;|&\n]*-rec(u(r(s(e)?)?)?)?\b|(^|[\s;|&(])(remove-item|ri|del|erase|rd)\s(?:[^;|&\n]*\s)?-re?(?![\w-])/i,
    reason: 'Remove-Item -Recurse（遞迴刪除） / recursive delete',
  },
  { re: /(^|[\s;|&(])(rmdir|rd|del|erase)\s+(.*\s)?\/s\b/i, reason: 'rmdir /s、del /s（遞迴刪除） / recursive delete' },
  {
    // 中間可能有 --prefix backend、--filter web、-w 等選項，或 yarn workspace <名稱>
    re: /\b(npm|pnpm|yarn|bun)\s+(?:workspace\s+\S+\s+|-\S+\s+(?:(?!(?:run|exec)\b)[^-\s;|&]\S*\s+)?){0,6}(install|i|add|ci|uninstall|un|remove|rm)(?![\w:])/i,
    reason: '安裝 / 移除套件（FORBIDDEN #5：先說明原因與替代方案，等使用者同意） / installing / removing packages: explain why and the alternatives, then wait for consent',
  },
  {
    re: /\b(pip3?|pipx)\s+(install|uninstall)\b|\bpython[\d.]*\s+-m\s+pip\s+(install|uninstall)\b|\buv\s+(add|remove|pip\s+(install|uninstall)|tool\s+install)\b|\bpoetry\s+(add|remove)\b|\bcargo\s+(add|remove|install|uninstall)\b|\bgo\s+(get\s|install\s+\S+@)|\bgem\s+(install|uninstall)\b|\bbundle\s+(add|remove)\b|\bcomposer\s+(require|remove)\b|\bdotnet\s+(add|remove)\s[^;|&\n]*\bpackage\b|\b(apt|apt-get|yum|dnf|apk|brew|choco|winget|scoop)\s+(-\S+\s+)*(install|add|remove|uninstall|purge|del)\b/i,
    reason: '安裝 / 移除套件（FORBIDDEN #5：先說明原因與替代方案，等使用者同意） / installing / removing packages: explain why and the alternatives, then wait for consent',
  },
  { re: /\b(npm|pnpm|yarn|bun)\s+(npm\s+)?(publish|unpublish)\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b/i, reason: '發佈套件（對外公開，通常無法收回） / publishing a package; usually cannot be undone' },
  { re: /\b(docker|podman)\s(?:[^;|&\n]*\s)?(--)?push(?![\w-])/i, reason: '推送映像檔（對外發佈） / pushing an image' },
  {
    re: /\bgh\s+(repo\s+(delete|archive|rename)|pr\s+merge|release\s+(create|delete|edit|upload)|secret\s+(set|delete|remove)|api\b[^;|&\n]*(-X|--method)[\s=]*(DELETE|PUT|PATCH|POST))\b|\bgh\s+repo\s+edit\b[^;|&\n]*--visibility|\bglab\s+(repo\s+delete|mr\s+merge|release\s+(create|delete))\b/i,
    reason: 'GitHub / GitLab 的合併、刪除、發佈（對外、難以收回） / merging, deleting or releasing on GitHub / GitLab',
  },
  // 行動 App：OTA 推給所有使用者、送審上架（2026-11-27 實測：原本不經詢問就執行）
  { re: /\beas(-cli)?\s+(update(?!:(list|view)\b)|submit)\b|\beas(-cli)?\s+build\b[^;|&\n]*--auto-submit\b|\bfastlane\s+(deliver|supply|pilot|upload_to_app_store|upload_to_play_store|upload_to_testflight)\b/i, reason: 'OTA 更新或送審上架（直接影響所有使用者，很難收回） / publishes an OTA update or a store release' },
  { re: /\b(pnpm|yarn)\s+dlx\s/i, reason: '下載並執行套件（FORBIDDEN #5） / downloads and runs a package' },

  // ── 基礎設施：無法得知連的是 dev 還是 production，一律先問（FORBIDDEN #4）──
  { re: /\b(kubectl|oc)\s(?:[^;|&\n]*\s)?(delete|drain)(?![\w-])/i, reason: 'kubectl delete / drain（會刪除或中斷叢集上的服務） / deletes or interrupts cluster workloads' },
  { re: /\bhelm\s(?:[^;|&\n]*\s)?(uninstall|delete)(?![\w-])/i, reason: 'helm uninstall（會刪除叢集上的服務） / deletes cluster workloads' },
  { re: /\b(terraform|tofu|terragrunt)\s(?:[^;|&\n]*\s)?(destroy|apply)(?![\w-])/i, reason: 'terraform apply / destroy（會改變或刪除基礎設施） / changes or destroys infrastructure' },
  { re: /\baws\s(?:[^;|&\n]*\s)?(rm|rb|delete-[\w-]+|terminate-[\w-]+|--delete)(?![\w-])/i, reason: 'aws 刪除資源 / deletes AWS resources' },
  { re: /\b(gcloud|az)\s(?:[^;|&\n]*\s)?(delete|rm)(?![\w-])/i, reason: 'gcloud / az 刪除資源 / deletes cloud resources' },

  // ── 會清空資料庫的工具指令（沒有 SQL，DB client 規則看不到）──
  {
    re: /\bprisma\s+(migrate\s+reset\b|db\s+push\b[^;|&\n]*--(force-reset|accept-data-loss)\b)|\b(schema:drop|db:drop|db:reset|db:wipe|migrate:fresh|migrate:reset)\b|\bmanage\.py\s+flush\b|(^|[\s;|&(])dropdb\s|\bredis-cli\b[^;|&\n]*\bflush(all|db)\b/i,
    reason: '清空或重建資料庫（FORBIDDEN #6） / wipes or recreates a database',
  },
  { re: /\bdocker[\s-]compose\s+down\b[^;|&\n]*\s(-v|--volumes)\b/i, reason: 'docker compose down -v（會刪除資料 volume） / deletes data volumes' },
  { re: /\bdocker\s+volume\s+(rm|remove|prune)\b/i, reason: 'docker volume rm / prune（會刪除資料 volume） / deletes data volumes' },
  { re: /\bdocker\s+system\s+prune\b[^;|&\n]*--volumes\b/i, reason: 'docker system prune --volumes（會刪除資料 volume） / deletes data volumes' },

  // ── 防護機制本身：改掉、刪掉、關掉就等於沒有防護 ──
  {
    re: git(String.raw`config\b[^;|&\n]*(--unset(-all)?\s+core\.hookspath\b|\bcore\.hookspath\s+\S)`),
    reason: '改變或關閉 git hooks（core.hooksPath）：pre-commit 機密掃描、commit-msg 檢查會失效 / changes or disables git hooks; the secret scan and commit-msg check stop working',
  },
  ...protectedRules(PROTECTED),

  // ── 看不出實際內容的指令：hook 只能比對文字，編碼或動態組出來的指令一律先問 ──
  {
    re: /\bbase64\s+(-d|--decode|-D)\b[^;&\n]*\|\s*((ba|z|da|k)?sh|iex|invoke-expression)\b|\$\([^)]*\bbase64\s+(-d|--decode|-D)\b/i,
    reason: 'base64 解碼後執行（看不出實際要執行的指令） / runs decoded base64; the real command is hidden',
  },
  {
    // 下載後直接執行。python / node 後面還有參數時（| python3 -m json.tool）是處理資料，不算
    re: /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^;\n]*\|\s*(sudo\s+)?(((ba|z|da|k)?sh|iex|invoke-expression)(?![\w-])|(python[\d.]*|node|perl|ruby)\s*-?\s*(?=[;|&)"']|$))|\b(ba|z|da|k)?sh\s[^;|\n]*[<$]\(\s*(curl|wget)\b|(^|[\s;|&(])(source|\.)\s+<\(\s*(curl|wget)\b/i,
    reason: '下載後直接執行（看不出實際要執行的內容） / runs downloaded code directly; the content is hidden',
  },
  { re: /\b(powershell|pwsh)(\.exe)?\b[^;|&\n]*\s-(e|ec|en[a-z]*)\s+\S{8,}/i, reason: 'PowerShell -EncodedCommand（看不出實際要執行的指令） / the real command is hidden' },
  { re: /(^|[\s;|&(])(eval|iex|invoke-expression)\b/i, reason: 'eval / Invoke-Expression 動態執行（看不出實際要執行的指令） / dynamic execution; the real command is hidden' },
  { re: git(String.raw`-c\s+alias\.`), reason: 'git -c alias.（可能把 commit / push 藏在別名裡） / may hide commit / push in an alias' },
  { re: git(String.raw`config\b[^;|&\n]*\balias\.`), reason: '設定 git alias（可能把 commit / push 藏在別名裡） / may hide commit / push in an alias' },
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

// 只查說明、或 git 試跑：整條指令就是這個形狀才算（沒有串接、參數、引號、重導向），避免「git push --help && git push」混過去。
// 不含 npx（會先下載再執行）。註：settings.json 的 ask 是前綴比對，列在那裡的指令（例：npm install --help）仍會詢問
const HARMLESS = [
  /^(git|npm|pnpm|yarn|pip3?|cargo)\s+[a-z][a-z-]*\s+(--help|-h)$/,
  /^(docker|gh|kubectl|helm)(\s+[a-z][a-z-]*){1,2}\s+(--help|-h)$/,
  /^(terraform|tofu)\s+[a-z][a-z-]*\s+(--help|-help|-h)$/,
  /^git\s+(push|commit)\s+--dry-run$/,
];

/** 從 dir 往上找，套件有沒有裝在 node_modules */
function installedLocally(dir, name) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const nm = path.join(d, 'node_modules');
    if (['.bin/' + name, name].some((p) => fs.existsSync(path.join(nm, p)))) return true;
    if (path.dirname(d) === d) return false;
  }
}

/** npx / bunx / npm exec 執行專案沒裝的套件（會直接下載並執行）；已安裝的（npx tsc）不問 */
function runsUninstalledPackage(cmd, cwd) {
  const dirs = [cwd, ...[...cmd.matchAll(/\bcd\s+["']?([^\s"';|&]+)/g)].map((m) => path.resolve(cwd, m[1]))];
  for (const m of cmd.matchAll(/(?:^|[\s;|&(])(?:npx|bunx|npm\s+exec)\s+([^;|&\n]*)/gi)) {
    const args = m[1].trim().split(/\s+/).filter(Boolean);
    if (args.some((a) => a === '--no-install' || a === '--no')) continue; // 不會下載
    const explicit = args.findIndex((a) => a === '-p' || a === '--package');
    const name = (explicit >= 0 ? args[explicit + 1] : args.find((a) => !a.startsWith('-')))?.replace(/["']/g, '');
    if (name && !/^[\w@./-]+$/.test(name)) return true; // 看不懂的寫法，先問
    if (name && !dirs.some((d) => installedLocally(d, name))) return true;
  }
  return false;
}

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

/** project-rules.json 的單一設定值（讀不到就回傳 undefined） */
function projectSetting(key) {
  try {
    return JSON.parse(fs.readFileSync(new URL('./project-rules.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))[key];
  } catch {
    return undefined;
  }
}

// 跟著 Claude Code 的權限模式放寬：使用者已經選擇少一點確認
const RELAXED_MODES = new Set(['auto', 'acceptEdits', 'bypassPermissions']);
const isRelaxed = (permissionMode) => RELAXED_MODES.has(permissionMode) && projectSetting('guardMode') !== 'strict';

function checkShell(cmd, cwd, relaxed = false) {
  if (HARMLESS.some((re) => re.test(cmd.trim()))) return null;
  // 放寬時跳過 relaxable 的規則，但同一行裡的其他危險操作（例：git commit && git push）照樣詢問
  const hit = SHELL_RULES.find((r) => r.re.test(cmd) && !(relaxed && r.relaxable));
  if (hit) return hit.reason;
  // 會改檔案的指令才去讀 git 設定，避免每個指令都多跑一次 git
  if (new RegExp(`>|${MODIFY}|\\b(checkout|restore|update-index)\\b`, 'i').test(cmd)) {
    const custom = customHooksPattern(cwd);
    const own = custom && protectedRules(custom).find((r) => r.re.test(cmd));
    if (own) return `${own.reason}（core.hooksPath）`;
  }
  if (runsUninstalledPackage(cmd, cwd)) return 'npx 執行專案沒有安裝的套件（會直接下載並執行，FORBIDDEN #5：先確認套件真的存在、等使用者同意） / npx runs a package that is not installed in the project (downloads and runs it; confirm it exists and wait for consent)';
  if (DB_CLIENT.test(cmd) && DESTRUCTIVE_SQL.test(cmd)) {
    return '資料庫指令含 DROP / TRUNCATE / DELETE FROM / ALTER TABLE（FORBIDDEN #6；production 只能 SELECT，FORBIDDEN #4） / destructive SQL in a database client (production is SELECT-only)';
  }
  const own = projectRules('guard').find((r) => matchesRule(r, cmd));
  return own ? `${own.reason}（專案規則 / project rule）` : null;
}

function checkMcp(toolInput) {
  for (const text of stringsOf(toolInput)) {
    for (const stmt of sqlStatements(text)) {
      if (WRITE_SQL.some((re) => re.test(stmt))) {
        return 'MCP 工具要執行寫入型 / 破壞型 SQL（FORBIDDEN #4、#6：無法判斷連的是 dev 還是 production，先確認） / an MCP tool is about to run write / destructive SQL (dev or production is unknown; confirm first)';
      }
    }
  }
  return null;
}

let reason = null;
try {
  const input = JSON.parse(readStdin() || '{}');
  const tool = String(input.tool_name ?? '');
  // Cursor 會執行 Claude Code 的 hook，它的終端機工具叫 Shell
  if (tool === 'Bash' || tool === 'PowerShell' || tool === 'Shell') {
    const cmd = String(input.tool_input?.command ?? '');
    if (cmd) reason = checkShell(cmd, String(input.cwd || process.cwd()), isRelaxed(input.permission_mode));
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
        permissionDecisionReason: `⚠️ 危險操作需要使用者確認：${reason}。\n確認是使用者明確要求、且影響範圍已說明清楚，才可以同意執行。\n⚠️ Dangerous operation, needs the user's confirmation. Approve only if the user explicitly asked for it and the impact has been explained.`,
      },
    }),
  );
}
process.exit(0);
