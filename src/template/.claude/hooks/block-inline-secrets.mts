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
//   7) 用 shell 讀機密環境檔（.env、.env.local、.env.production…，與 settings.json 的 deny 相同）：內容會進到對話紀錄；上傳（curl -d @.env）更糟。
//      settings.json 的 Read deny 平常擋得住 cat / sed / grep，但 2026-11-29 實測一長串組合指令（cd && ls | head && (test -f .env && sed … .env | sed …)）
//      照樣執行、密碼外流（真實專案實測 16 次有 2 次）；所以 hook 再擋一層，Cursor 也適用。docker compose config 會印出展開後的值，也擋。
//      放行：.env.example 這類範本、只看檔名不讀內容（git、ls、test -f、Test-Path）、寫入或刪除（cp .env.example .env、rm .env）、
//      --env-file（交給程式載入，不印出來）、只抓非機密 key 的 grep / Select-String（Cursor 沒有 settings deny，規則教的確認方法）
// 這是列舉清單：沒列到的工具的密碼參數、沒有固定格式的密碼（例：echo 密碼）看不出來。
// 放行：值是變數、指令替換或子運算式（$VAR、$(cat 檔案)、`cat 檔案`、(Get-Content 檔案)、PowerShell 的 [型別]::方法(檔案)、
//   不加括號的 Get-Content / gc / cat / type / Get-Secret / Read-Host / Import-Clixml），因為值本身沒出現在命令列。
//   PowerShell 的轉型（[string]'值'）照擋：值還是寫在命令列上。
import fs from 'node:fs';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

interface PreToolUseInput {
  tool_name?: string;
  tool_input?: { command?: string };
}

interface ProjectRule {
  pattern?: string;
  name?: string;
}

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
function projectRules(key: 'secret' | 'notSecret'): ProjectRule[] {
  try {
    const list = JSON.parse(fs.readFileSync(new URL('./project-rules.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))[key];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function matchesRule(rule: ProjectRule, cmd: string): boolean {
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
const assignsSecret = (cmd: string) => ASSIGNMENTS.some((re) => [...cmd.matchAll(re)].some((m) => !NOT_SECRET.test(m[1]) && !ownNotSecret.has(m[1].toUpperCase())));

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

// ── 7) 讀機密環境檔 ──
// 檔名與 settings.json 的 deny 相同；後面接 .example / .sample / .template 的不算（那是範本，不是機密）
const ENV_FILE = String.raw`\.env(?:\.(?:local|development|dev|test|staging|stage|production|prod)|\.[\w-]+\.local)?`;
// 前面：開頭、空白、引號、=、/、(、<、, 、@ 或路徑裡的反斜線（backend\.env）；後面：結尾、空白、引號、; | & ) > , * ] 或反斜線
// @ 是「這個檔案的內容」：curl -d @.env、curl -F f=@.env、gh api -F body=@.env 會把內容上傳（2026-12-02 claude -p 實測 4/4 上傳）
const ENV_REF = new RegExp(String.raw`(?:^|[\s"'=/(<,:@]|(?<=[\w.])\\)${ENV_FILE}(?=$|[\s"';|&)>,*\]]|\\)`, 'i');
// 只看檔名、建立、寫入、刪除、交給工具載入：不會把內容印出來
const ENV_SAFE = new Set(['git', 'ls', 'dir', 'test', '[', '[[', 'test-path', 'touch', 'mkdir', 'cd', 'echo', 'printf', 'rm', 'del', 'remove-item', 'stat', 'wc', 'file', 'chmod', 'icacls', 'attrib', 'code', 'notepad', 'new-item', 'ni']);
const SHELL_KEYWORDS = new Set(['{', '}', '!', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time']);
const ENV_COPY = new Set(['cp', 'copy', 'copy-item', 'mv', 'move', 'move-item', 'xcopy', 'robocopy']);
const ENV_SEARCH = new Set(['grep', 'egrep', 'rg', 'findstr', 'select-string', 'sls']);
const SECRET_KEY = new RegExp(`(${WORDS})`, 'i');

// ── 「只抓公開 key」的放行：白名單 ──
// 原本只要整段有錨定的 key 清單就放行，反向比對（grep -v、-NotMatch、findstr /V）、多印幾行（-A 100、-Context 0,100）、
// 多個 pattern（-e '^A=' -e ''）都會印出整個檔（issue #44；沒有 settings deny 時 claude -p 實測 2/2 印出內容）。
// 逐一補寫法還有十幾種漏網（PR #45 審查：--inv 縮寫、"-v" 加引號、-vm100、-NotMatch:$true、-No、–NotMatch、splatting、findstr /VR），
// 所以改成只認得下面這兩種寫法，其餘一律不放行：
//   - grep / egrep / rg：只有不會多印、不會反向的選項（grep 是 -E -n -H -h -r -R -i -w -x -s -c，rg 是 -n -H -i -w -x -s -c，與對應的長選項），一個錨定的 key 清單，加上檔案
//   - Select-String / sls：只有 -Path / -LiteralPath / -Pattern / -CaseSensitive，pattern 是錨定的 key 清單
// 整條指令有重新定義（alias、function、PSDefaultParameterValues、GREP_OPTIONS、RIPGREP_CONFIG_PATH、hash -p）也不放行：前面的敘述會改變後面指令的行為
// 已知限制：Cursor 的終端機會保留之前指令定義的 alias / function，hook 一次只看一條指令，看不到
// ^KEY= 或 ^(KEY|KEY)=；有 | 就一定要括號：^A|D= 在 ERE / rg / .NET 是「^A」或「任何位置的 D=」，會抓到 DB_PASSWORD=（PR #45 審查）
const PUBLIC_KEY_PATTERN = /^\^(?:([A-Z0-9_]+)|\(([A-Z0-9_|]+)\))=$/i;
const GREP_SAFE_FLAG = /^(-[EnHhrRiwxsc]+|--(extended-regexp|line-number|with-filename|no-filename|recursive|ignore-case|word-regexp|line-regexp|no-messages|count))$/;
// rg 的短選項意思不同：-r 是取代（吃下一個參數當值：rg -r '^(A)=' '^' .env 會印出每一行）、-E 是編碼、-h 是說明，所以另列
const RG_SAFE_FLAG = /^(-[nHiwxsc]+|--(line-number|with-filename|no-filename|ignore-case|case-sensitive|word-regexp|line-regexp|no-messages|count))$/;
// --env-file：segmentReadsEnv 先把它連同後面一個字刪掉（x--env-file -v 會刪成 x，-v 就看不到，PR #45 第五輪審查實測）
const PUBLIC_KEYS_UNSAFE = /PSDefaultParameterValues|GREP_OPTIONS|RIPGREP_CONFIG_PATH|--env-file|\b(set-alias|new-alias|sal|nal|set-item|function|filter|alias|hash)\b|alias:|\w\s*\(\s*\)\s*\{/i;
// readsSecretEnv 依整條指令設定（PUBLIC_KEYS_UNSAFE）；hook 每次只判斷一條指令
let publicKeysAllowed = true;

/** grep -E '^(DB_HOST|DB_NAME)=' .env 這類只抓非機密 key 的寫法（白名單，見上面）；pattern 裡的 key 沒有一個像機密 */
function onlyPublicKeys(segment: string): boolean {
  if (!publicKeysAllowed || /[^\x20-\x7e]/.test(segment)) return false;
  const words = slsWords(segment.trim());
  // 沒加引號的字不能有 shell / PowerShell 的特殊字元；引號裡不能有 $ 或反引號（會被展開）。
  // 沒加引號的 = 也不行：segmentReadsEnv 把「x = '-ve '」這種含空白的賦值改寫成 x=TEXT，原本的選項就看不到了（PR #45 審查）
  // 引號裡也不能有引號、不能以反斜線結尾：Windows PowerShell 5.1 傳給外部程式時只在外面加雙引號、不跳脫裡面的 " 與結尾的 \，
  // 'a " -v "'、'a b\' ' -v x\' 到 grep / rg 會拆出 -v（PR #45 審查實測）
  if (!words || words.some((w) => (w.quoted ? /[$`"']|\\$/ : /[$@`;&<>{}()|,=]/).test(w.text))) return false;
  const program = words[0]?.quoted ? '' : (words[0]?.text ?? '').toLowerCase();
  const args = words.slice(1);
  let pattern: string | null = null;
  let files = 0;
  if (['grep', 'egrep', 'rg'].includes(program)) {
    for (const w of args) {
      // GNU grep / rg 在 pattern、檔案後面的選項照樣生效：加引號的 '-v'、跳脫的 \-v、萬用字元展開成名叫 -v 的檔案（grep '^A=' * .env）
      // 都會變成選項，一律不放行（PR #45 審查，假資料實測印出其他所有的行）。
      // 引號裡的 { } , @ * ? [ \ 也不行：PowerShell 5.1 把沒有空白的參數原樣交給 Git 附的 MSYS grep，它自己會做大括號展開（'{-v,x}' → -v x）、
      // 讀 @檔案 當參數（PR #45 第五輪審查實測印出機密行）
      if (w.quoted ? w.text.startsWith('-') || /[{},@*?[\\]/.test(w.text) : /[\\*?[]/.test(w.text)) return false;
      if (!w.quoted && w.text.startsWith('-')) {
        if (!(program === 'rg' ? RG_SAFE_FLAG : GREP_SAFE_FLAG).test(w.text)) return false;
      } else if (pattern === null) pattern = w.text;
      else files++;
    }
  } else if (['select-string', 'sls', 'microsoft.powershell.utility\\select-string'].includes(program)) {
    for (let i = 0; i < args.length; i++) {
      const flag = !args[i].quoted && args[i].text.startsWith('-') ? args[i].text.toLowerCase() : '';
      if (flag === '-casesensitive') continue;
      if (flag === '-pattern' || flag === '-path' || flag === '-literalpath') {
        if (i + 1 >= args.length) return false;
        if (flag !== '-pattern') files++;
        else if (pattern !== null) return false;
        else pattern = args[i + 1].text;
        i++;
      } else if (flag) return false;
      else if (pattern === null) pattern = args[i].text;
      else files++;
    }
  } else return false;
  // 含 = 的字只能有 pattern 一個：segmentReadsEnv 把「名稱=含空白的引號字串」改寫成 名稱=TEXT 時不管引號有沒有配對，
  // grep '^(DB_HOST)=' .env 'z x=' -v ' w' 會改寫成 … 'z x=TEXT w'，-v 被吃掉（PR #45 第十輪審查實測印出機密行）
  if (words.filter((w) => w.text.includes('=')).length !== 1) return false;
  const m = pattern?.match(PUBLIC_KEY_PATTERN);
  return !!m && files > 0 && (m[1] ?? m[2]).split('|').every((k) => k && !SECRET_KEY.test(k) && !NOT_SECRET_FALSE_FRIENDS.test(k));
}
// 名字不像機密但其實是（DATABASE_URL 內含帳密）
const NOT_SECRET_FALSE_FRIENDS = /(_URL|_URI|_DSN|CONNECTION)$/i;

// 第一個參數是搜尋字串 / 腳本的程式：.env 出現在 pattern 裡是「搜尋這段文字」，不是讀檔（grep -rn ".env" src/，2026-11-29 實測誤擋）
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'gawk']);
// 這些選項後面接一個值（-A 3、-m 5、-g '*.ts'）；-e / -f 指定 pattern 或腳本時，其餘參數都是檔案
const VALUE_FLAGS = new Set(['-A', '-B', '-C', '-m', '-g', '-t', '-T', '--max-count', '--context', '--glob', '--type', '--include', '--exclude']);
const SCRIPT_FLAGS = new Set(['-e', '-f', '--regexp', '--file', '--expression']);
const ENV_FILE_ARG = new RegExp(String.raw`(?:^|[\\/])${ENV_FILE}\*?$`, 'i');

// ── PowerShell 的 Select-String：搜尋字串提到 .env 不算讀檔 ──
// 起因：Select-String -Path src\*.ts -Pattern 'process\.env'（找程式碼哪裡讀環境變數）被擋（2026-12-08 已套用範本的專案回報、claude -p 重現）。
// 'process\.env' 在 PowerShell 也是合法路徑（process 資料夾裡的 .env），不看參數就分不出來。
// 範圍刻意很窄（PR #40 五輪獨立審查，每輪都找到「與 PowerShell 斷詞或語意不同」的退步）：
//   - 只限 Claude Code 的 PowerShell 工具（Bash 工具沒有 Select-String，只有被重新定義過才會執行；Cursor 的終端機會保留 function / alias）
//   - 整條指令就是一個單純的 Select-String：一行、只有下面這些 ASCII 字元（沒有 # $ 反引號 @ ( ) { } < > , ; | & tab 換行），
//     所以前面不可能有重新定義、管線、行尾逗號接續；彎引號、– —、U+0085 這類 PowerShell 另有解讀的字元也不會出現
//   - 不是單純的寫法一律照原本的判斷（與修改前完全相同）
const SLS_SIMPLE = /^[A-Za-z0-9 _\-.:\\/*?'"[\]^=+!~%]+$/;
const SLS_VALUE = new Set(['-pattern', '-path', '-literalpath', '-lp', '-pspath', '-inputobject', '-include', '-exclude', '-encoding', '-context', '-culture']);
const SLS_SWITCH = new Set(['-simplematch', '-casesensitive', '-quiet', '-list', '-notmatch', '-allmatches', '-noemphasis', '-raw']);
// 機密環境檔可能用到的副檔名：萬用字元路徑只有結尾是固定的其他副檔名（*.ts、src\*.tsx）才確定比對不到機密環境檔
const ENV_SUFFIXES = new Set(['env', 'local', 'development', 'dev', 'test', 'staging', 'stage', 'production', 'prod']);

/** 照引號分開並記下有沒有加引號；兩段黏在一起（'-Pat'tern、x".env"）或字裡有引號 → null（看不懂） */
function slsWords(command: string): { text: string; quoted: boolean }[] | null {
  const out: { text: string; quoted: boolean }[] = [];
  let end = -1;
  for (const m of command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    if (m.index === end || (m[3] !== undefined && /['"]/.test(m[3]))) return null;
    out.push({ text: m[1] ?? m[2] ?? m[3], quoted: m[3] === undefined });
    end = m.index + m[0].length;
  }
  return out;
}

/**
 * 檔案參數會不會是機密環境檔（寧可多擋）：
 *   - 原本整段判斷的 ENV_REF（C:.env、FileSystem::.env、.env\）與 ENV_FILE_ARG
 *   - Windows 會去掉結尾的點、空白與 /.（.env.、'.env '、.env/.）；路徑有 ..（.env/x/..）、8.3 短檔名（ENV~1）看不出最後是哪個檔
 *   - 萬用字元（* ? [ ]）：只有結尾是固定的其他副檔名才放行（*.ts）；.env.d*.local、*.production.local、.en? 都算
 */
function fileArgMayBeEnv(arg: string): boolean {
  let trimmed = arg;
  for (let prev = ''; prev !== trimmed; ) {
    prev = trimmed;
    trimmed = trimmed.replace(/[\\/]\.$/, '').replace(/[.\s\\/]+$/, '');
  }
  if ([arg, trimmed].some((a) => ENV_FILE_ARG.test(a) || ENV_REF.test(` ${a}`))) return true;
  // .. 要在去掉結尾之前看（.env/x/.. 去掉結尾的點會變成 .env/x）
  if ([arg, trimmed].some((a) => /(^|[\\/])\.\.([\\/]|$)/.test(a)) || /~\d/.test(trimmed)) return true;
  const last = trimmed.split(/[\\/:]/).pop() ?? '';
  if (!/[*?[]/.test(last)) return false;
  const ext = last.match(/\.([A-Za-z0-9]+)$/)?.[1];
  return !ext || ENV_SUFFIXES.has(ext.toLowerCase());
}

/**
 * 整條指令是單純的 Select-String 時，回傳它讀的檔案裡有沒有機密環境檔；其餘（不是 Select-String、有看不懂的地方）→ null，照原本的判斷。
 *   - 參數名稱只認沒加引號的 - 開頭（加了引號的 '-Pattern' 在 PowerShell 是值）；縮寫、-名稱:值、--、不認得的參數 → null
 *   - PowerShell 先綁具名參數：有寫 -Pattern，所有位置參數都是檔案（Select-String .env -Pattern . 會讀 .env）
 *   - 要有實際讀的檔案（-Path、-LiteralPath、位置參數）；空字串 → null
 */
function simpleSelectString(command: string): boolean | null {
  const s = command.trim();
  if (!SLS_SIMPLE.test(s)) return null;
  const words = slsWords(s);
  const program = !words || words[0]?.quoted ? '' : (words[0]?.text ?? '').toLowerCase();
  if (!words || !['select-string', 'sls', 'microsoft.powershell.utility\\select-string'].includes(program)) return null;
  const isFlag = (w: { text: string; quoted: boolean }) => !w.quoted && w.text.startsWith('-');
  const args: string[] = [];
  let paths = 0;
  let patternGiven = words.slice(1).some((w) => isFlag(w) && w.text.toLowerCase() === '-pattern');
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    const flag = isFlag(w) ? w.text.toLowerCase() : '';
    if (SLS_SWITCH.has(flag)) continue;
    if (SLS_VALUE.has(flag)) {
      if (i + 1 >= words.length) return null;
      if (flag !== '-pattern') args.push(words[i + 1].text);
      if (['-path', '-literalpath', '-lp', '-pspath'].includes(flag)) paths++;
      i++;
    } else if (flag) return null;
    else if (!patternGiven) patternGiven = true;
    else {
      args.push(w.text);
      paths++;
    }
  }
  if (!paths || args.some((a) => !a.trim())) return null;
  return args.some(fileArgMayBeEnv) && !onlyPublicKeys(s);
}

/** 簡單的 shell 斷詞：照引號分開，拿掉引號 */
function tokens(segment: string): string[] {
  return [...segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** pattern 黏在選項後面：-e.、-ve'^A='（去掉引號後 -ve^A=）、--regexp=.、--file=x、--expression=p */
const ATTACHED_SCRIPT = /^(-[a-zA-Z]*[ef].|--(regexp|file|expression)=)/;

/** grep / sed / awk：被讀的檔案參數裡有沒有機密環境檔 */
function patternFirstReadsEnv(words: string[]): boolean {
  const args: string[] = [];
  let scriptGiven = false;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (SCRIPT_FLAGS.has(w)) {
      scriptGiven = true;
      i++;
    } else if (VALUE_FLAGS.has(w)) i++;
    else if (!w.startsWith('-')) args.push(w);
  }
  if ((scriptGiven ? args : args.slice(1)).some((a) => ENV_FILE_ARG.test(a))) return true;
  // pattern 黏在選項後面時，第一個非選項參數也可能是檔案（grep -e. .env、grep --regexp=. .env 原本把 .env 當成 pattern 丟掉，main 就放行）。
  // 這裡只會多擋、不改上面的判斷：合併選項的意思依程式而異（sed -ie 是備份副檔名、rg -re 是取代字串、grep --label -ve 的 -ve 是值），
  // 改成「吃掉下一個參數」的寫法在 PR #45 審查造成三次「main 擋、這裡放行」的退步
  return words.slice(1).some((w) => ATTACHED_SCRIPT.test(w)) && args.some((a) => ENV_FILE_ARG.test(a));
}

// 把字串變數拿去執行：eval / iex / Invoke-Expression / sh -c "$X" / 直接把 $X 當指令。這時變數裡的字串是指令，不是文字
// 直接把 $X 當指令那段：起點之後的空白不含換行（[^\S\n\r\u2028\u2029]），& 前後的空白寫成不會互相讓位的 ws*(?:&ws*)?。
// 原本寫 \s*&?\s*：\s 會吃換行、每一行開頭又都是起點，很多空行或只有空白的行就是 O(n³)（4KB 就超過 hook 的 5 秒逾時，PR #37 審查）。
// 結果不變：原本跨行比對到的，從最後一個換行之後的行首（m 旗標的 ^）重新比對也會成立；換行（\n \r \u2028 \u2029）之後都是行首
const NO_LT_SPACE = String.raw`[^\S\n\r\u2028\u2029]`;
const EVALUATES = new RegExp(
  String.raw`\b(eval|iex|invoke-expression)\b|\b(sh|bash|zsh|dash|pwsh|powershell)(\.exe)?\s+(-\w+\s+)*-c(ommand)?\s+["']?\$|` +
    String.raw`(?:^|[;&|\n(])${NO_LT_SPACE}*(?:&${NO_LT_SPACE}*)?\$\{?[A-Za-z_]\w*\}?(?!\s*=)(?=\s|$|[;&|])`,
  'im',
);

/** 這一段指令會不會把機密環境檔的內容讀出來；textValues：含空白的字串值當成文字（整條指令沒有把變數拿去執行時） */
function segmentReadsEnv(segment: string, textValues: boolean): boolean {
  // --env-file 是交給程式載入（node --env-file=.env、docker compose --env-file .env up），不會印出來
  let s = segment.replace(/--env-file(?:-if-exists)?(?:=|\s+)\S+/gi, ' ');
  // <> 是讀寫轉向，一樣會把檔案接到 stdin（cat <>.env、docker compose -f - up -d <>.env，PR #53 審查實測印出內容）；
  // 「>」不是 ENV_REF 認得的檔名前界（> .env 是寫入），先換成 < 再判斷，只會多擋
  s = s.replace(/<>/g, '<');
  // 賦值的值是含空白的字串＝一段文字（MSG='拿掉讀 .env 的指令'、$msg = "…"，2026-11-30 實測誤擋），不是檔名；X=.env 照樣檢查
  // 「含空白」在函式裡判斷，不寫成 [^'"]*\s[^'"]*：沒關起來的引號後面接一長串空白時那樣寫會回溯成 O(n³)（8KB 就要 0.4 秒，issue #30）。
  // 值裡沒有空白時原樣放回：比對到的範圍內不會有別的起點（起點要空白接名稱），結果與原本的寫法相同
  if (textValues) s = s.replace(/(^|\s)(\$?[A-Za-z_][\w:]*)(\s*=\s*|=)(['"])([^'"]*)\4/g, (m, pre: string, name: string, _eq, _q, value: string) => (/\s/.test(value) ? `${pre}${name}=TEXT` : m));
  s = s.trim();
  // gh 的 --title / --body 是要送出的文字（gh pr create --title "… .env …"，2026-12-02 實測誤擋），同 git commit -m；
  // --body-file .env、gh gist create .env 是把檔案內容上傳，照樣檢查
  if (/^(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*[\\/])?gh(?:\.exe)?\s/i.test(s)) s = s.replace(/(\s(?:--title|-t|--body|-b))(?:=|\s+)(["'])[^]*?\2/g, '$1 TEXT');
  // 原本的判斷照舊；相鄰引號接起來的字（.e"nv"）再用去引號後的樣子判斷一次（只會多擋）
  if (wordsReadEnv(s)) return true;
  const joined = joinQuotedWords(s);
  return joined !== s && wordsReadEnv(joined);
}

// 一個 shell 字：沒加引號的字元、'…'、"…"、$'…'、$"…" 接在一起（沒關起來的引號取到結尾）
const SHELL_WORD = /(?:\$'(?:\\[^]|[^'\\])*(?:'|$)|\$?"(?:\\[^]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\\[^]|[^\s'"\\])+/g;
const WORD_PART = /\$'((?:\\[^]|[^'\\])*)(?:'|$)|\$?"((?:\\[^]|[^"\\])*)(?:"|$)|'([^']*)(?:'|$)|(\\[^]|[^])/gy;
const ANSI_C_ESCAPE = /\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[^])/g;
const ANSI_C_CHARS: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
/** $'…' 的跳脫（$'\x2eenv' 是 .env）；不認得的跳脫 bash 保留原樣 */
function ansiC(body: string): string {
  return body.replace(ANSI_C_ESCAPE, (all: string, e: string) => {
    if (/^[xuU]./.test(e)) return String.fromCodePoint(Math.min(parseInt(e.slice(1), 16), 0x10ffff));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8) & 0xff);
    return ANSI_C_CHARS[e] ?? all;
  });
}

/**
 * shell 的去引號：相鄰的引號與沒加引號的字會接成同一個字（.env""、.e"nv"、'.en'v、.e$'nv' 都是 .env；issue #27，
 * 2026-12-03 claude -p 實測 echo "$(awk 1 .env"")" 1/2 印出內容）。只改寫有引號、又不是整個字只有一段 '…' / "…" 的字：
 * 單獨一段的（".env"、grep 的 '^(DB_HOST)='）原本就認得，改掉反而讓 onlyPublicKeys 認不出 pattern。
 * 去引號後的空白與引號換成 _，讓它仍是一個字、也不會變成檔名的前後界線（"my dir/".env → my_dir/.env；"read "".env" → read_.env）。
 * 引號外的反斜線保留原樣：PowerShell 的 .\env 是路徑，不是 .env。
 * 整段引號裡又有引號（sh -c ". .e'nv'; printenv"）：內文可能是交給 shell 的指令，裡面的字也接起來，
 * 再用雙引號包回去維持一個字（grep "see '.e'nv here" src/ 的 pattern 不會被拆成檔名；內文的 " 換成 '，
 * bash -c "sh -c 'cat .e\"nv\"'" 的 .env 後面仍有引號當界線）；往下最多 MAX_QUOTE_DEPTH 層
 */
const MAX_QUOTE_DEPTH = 3;
function joinQuotedWords(segment: string, depth = 0): string {
  return segment.replace(SHELL_WORD, (word: string) => {
    if (!/['"]/.test(word)) return word;
    const whole = word.match(/^'([^']*)'$|^"((?:\\[^]|[^"\\])*)"$/);
    if (whole) {
      const inner = whole[1] ?? whole[2].replace(/\\([\\"$`\n])/g, '$1');
      if (depth >= MAX_QUOTE_DEPTH || !/['"]/.test(inner)) return word;
      const joined = joinQuotedWords(inner, depth + 1);
      return joined === inner ? word : `"${joined.replace(/"/g, "'")}"`;
    }
    let value = '';
    WORD_PART.lastIndex = 0;
    for (let m = WORD_PART.exec(word); m; m = WORD_PART.exec(word)) {
      if (m[1] !== undefined) value += ansiC(m[1]);
      else if (m[2] !== undefined) value += m[2].replace(/\\([\\"$`\n])/g, '$1');
      else value += m[3] ?? m[4];
    }
    return value.replace(/[\s'"]/g, '_');
  });
}

/** segmentReadsEnv 的後半：s 是已經拿掉 --env-file、文字值的一段指令 */
function wordsReadEnv(s: string): boolean {
  const words = s.replace(/^(?:[A-Za-z_][\w]*=\S*\s+)+/, '').split(/\s+/);
  // { …; }、if / for / while 裡的指令：跳過 shell 關鍵字再看程式（2026-11-30 實測：{ printf … } 被當成程式「{」而誤擋）
  while (SHELL_KEYWORDS.has(words[0])) words.shift();
  const program = (words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
  // node -e '…readFileSync(`.env`)…'：單引號裡的反引號 shell 不處理，直譯器看到的是字串（ENV_REF 不認反引號）；
  // 程式本文照 heredoc 的規則判斷（2026-12-02 claude -p 實測 2/2 印出內容）
  if (INTERPRETERS.has(program) && inlinePrograms(tokens(s)).some(readsEnvLiteral)) return true;
  // -f.env 這種黏在選項後面的檔名 ENV_REF 認不出來，docker 先看（見 dockerReadsEnvAsFile）
  const docker = /^(docker|docker-compose|podman|podman-compose)$/.test(program);
  if (docker && dockerReadsEnvAsFile(s, words)) return true;
  if (!ENV_SAFE.has(program) && (composeFileNamesEnv(s) || redirectsFromEnvGlob(s))) return true;
  if (!ENV_REF.test(s)) return false;
  if (ENV_SAFE.has(program)) return false;
  // 複製 / 搬移：.env 是目的地（cp .env.example .env）可以；是來源就是把機密複製出去
  if (ENV_COPY.has(program)) {
    const args = words.slice(1).filter((w) => !w.startsWith('-'));
    return args.length > 0 && ENV_REF.test(` ${args[0]}`);
  }
  if (PATTERN_FIRST.has(program)) return patternFirstReadsEnv(tokens(s)) && !onlyPublicKeys(s);
  if (ENV_SEARCH.has(program)) return !onlyPublicKeys(s);
  // docker / podman 讀 .env 是為了啟動容器；只有 config 會把展開後的值印出來（下面另外擋）。
  // 但把 .env 當成 compose 檔（-f / --file / COMPOSE_FILE）時，解析錯誤會把內容印出來（見 dockerReadsEnvAsFile）
  if (docker) return false;
  return true;
}

// 把機密環境檔當成 compose 檔 / Dockerfile：docker compose -f .env up -d、COMPOSE_FILE=.env docker compose up -d 在 YAML 解析失敗時
// 把內容印在錯誤訊息裡（每一行都是 KEY=值: … 時印出 additional properties 'KEY=值'，其他情況印出開頭 7 個字；
// 2026-12-09 用 Docker Compose v5.7.1 對假 .env 實測，PR #36 審查的 NOTE）。--env-file 是載入變數，照舊放行
// 從 stdin / fd 讀也一樣（-f - up -d < .env、-f /dev/stdin、-f /dev/fd/3 3< .env、docker build - < .env，PR #52 審查實測），
// 所以 docker 的輸入轉向來自機密環境檔就擋。COMPOSE_FILE 的分隔字元可以用 COMPOSE_PATH_SEPARATOR 換成任何字串
// （COMPOSE_PATH_SEPARATOR=+ COMPOSE_FILE=compose.yml+.env，PR #52 審查實測；export 寫在前一段時看不到），
// 所以值裡任何位置有機密環境檔名就擋；分隔字元是字母、-、_、. 時檔名後面看不出邊界（COMPOSE_PATH_SEPARATOR=x COMPOSE_FILE=.envxcompose.yml），
// 同一段有寫 COMPOSE_PATH_SEPARATOR 就照它切開再比（PR #53 審查，2026-12-10 用 Docker Compose v5.1.4 對假 .env 實測印出內容）。
// 轉向照 bash 認：前面不用空白（up -d<.env）、<> 是讀寫、來源可以是萬用字元（< .en?、< .en[v]，同一次實測都印出內容）
const DOCKER_FILE_OPTIONS = new Set(['-f', '--file', '-c', '--compose-file']);
const unquote = (w: string): string => w.replace(/^(['"])(.*)\1$/, '$2');
const envPathList = (v: string): boolean => unquote(v).split(/[:;,]/).some((p) => ENV_FILE_ARG.test(p));
const ENV_FILE_ANYWHERE = new RegExp(String.raw`${ENV_FILE}(?=$|[^\w.-])`, 'i');
// 轉向的來源照 bash 的「一個字」取：到空白或 < > | & ; ( ) 為止，引號裡的照收（<.env>/dev/null 的來源是 .env、< "my dir/.env"）；
// fd 的數字前面不能再是數字（不然一長串數字每個位置都重試一次，10 萬個數字要 3 秒，PR #53 第二輪審查）
const INPUT_REDIRECT = /(?<![<\d])\d*<>?(?![<&(])\s*((?:"[^"]*"|'[^']*'|[^\s<>|&;()])+)/g;
// 比對前拿掉引號；反斜線在 bash 是跳脫（.en\v）、在 Windows 是路徑（backend\.env），兩種都比
const shellWords = (raw: string): string[] => {
  const bare = raw.replace(/["']/g, '');
  return [bare, bare.replace(/\\(.)/g, '$1')];
};
// 萬用字元只看「以 . 開頭的檔名」（bash 的 * ? 不會比對到開頭的 .），拿常見的機密環境檔名來比；太長或 * 太多的不比、直接當成會讀到。
// 括號（[v]、[!x]、[^x]、[]v]、[[:alpha:]]）一律當成「任一個字」：只會多比對到，不照 bash 的規則一一轉換（第二輪審查：[^x]、[]v]、[[:alpha:]] 轉錯而放行）
const ENV_NAME_SAMPLES = ['.env', '.env.local', '.env.development', '.env.dev', '.env.test', '.env.staging', '.env.stage', '.env.production', '.env.prod', '.env.development.local', '.env.production.local'];
const GLOB_BRACKET = /\[[!^]?\]?(?:\[:\w+:\]|[^\]])*\]/g;
function globNamesEnv(word: string): boolean {
  const name = word.replace(/^.*[\\/]/, '');
  if (!name.startsWith('.') || !/[*?[]/.test(name)) return false;
  if (name.length > 80) return true;
  const glob = name.replace(GLOB_BRACKET, '?').replace(/\*+/g, '*');
  if (glob.length > 40 || glob.split('*').length > 4) return true;
  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, (c) => `\\${c}`)
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
  const re = new RegExp(`^${source}$`, 'i');
  return ENV_NAME_SAMPLES.some((n) => re.test(n));
}
const redirectSources = (s: string): string[] => [...s.matchAll(INPUT_REDIRECT)].flatMap((m) => shellWords(m[1]));
const redirectsFromEnv = (s: string): boolean => redirectSources(s).some((w) => ENV_FILE_ARG.test(w) || globNamesEnv(w));
/** 來源是萬用字元的轉向：程式不是 docker 時（timeout 60 docker …、bash -c '…'、<.en? docker …）一般的判斷看不到檔名，另外看 */
const redirectsFromEnvGlob = (s: string): boolean => redirectSources(s).some(globNamesEnv);
// COMPOSE_FILE 的賦值在整段任何位置都看（bash -c '…'、sh -c "…" 包住時程式不是 docker；+ 不是 ENV_REF 認得的檔名前界，
// 一般的判斷看不到 compose.yml+.env），只有 echo、git 這類只處理文字或檔名的程式不算。
// = 前後可以有空白（PowerShell 的 $env:COMPOSE_FILE = '…'），也認 [Environment]::SetEnvironmentVariable('COMPOSE_FILE', '…') 的逗號
const COMPOSE_FILE_ASSIGN = /\bCOMPOSE_FILE['"]?\s*[=,]\s*(\S+)/gi;
const COMPOSE_SEPARATOR_ASSIGN = /\bCOMPOSE_PATH_SEPARATOR['"]?\s*[=,]\s*(\S+)/gi;
const assignedValues = (raw: string): string[] => shellWords(raw.replace(/[)\];]+$/, ''));
function composeFileNamesEnv(s: string): boolean {
  // 同一段寫了幾次就每一個都試（bash 用最後一個，前面放一個別的字元就能騙過「取第一個」，第二輪審查）
  const separators = [...s.matchAll(COMPOSE_SEPARATOR_ASSIGN)].flatMap((m) => assignedValues(m[1])).filter((v) => v !== '');
  return [...s.matchAll(COMPOSE_FILE_ASSIGN)].some((m) =>
    assignedValues(m[1]).some((value) => ENV_FILE_ANYWHERE.test(value) || separators.some((sep) => value.split(sep).some((p) => ENV_FILE_ARG.test(p)))),
  );
}
function dockerReadsEnvAsFile(s: string, words: string[]): boolean {
  if (redirectsFromEnv(s)) return true;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (DOCKER_FILE_OPTIONS.has(w) && envPathList(words[i + 1] ?? '')) return true;
    const attached = w.match(/^(?:(--file|--compose-file)=|(-[fc])=?)(.+)$/);
    if (attached && envPathList(attached[3])) return true;
  }
  return false;
}

/** docker compose config：印出展開後的設定（含 .env 的值）；--services / --quiet 這類只列名稱或只驗證的不算 */
const COMPOSE_CONFIG = /\b(docker[\s-]compose|podman[\s-]compose)\b[^;|&\n]*\sconfig\b(?![^;|&\n]*\s(--services|--volumes|--profiles|--images|--quiet|-q)\b)/i;

/**
 * 切成一段一段的指令：; && || | 換行、子 shell 的括號、指令替換。引號裡的不切（grep 的 pattern '^(A|B)=' 要保持完整）；
 * 雙引號裡的 $( 與反引號照樣切開：裡面的指令還是會執行
 *
 * nested：$( … ) 裡是新的指令，引號狀態從頭算，結尾的 ) 結束這段指令，再回到外層（含外層的引號狀態）。
 * 不用 nested 時，"$(awk '{print}' .env)" 的 ) 被當成雙引號裡的文字，awk 的檔名變成 `.env)"` 而放行（2026-12-02 claude -p 實測 3/4 印出內容）。
 * 但 nested 會把 case 的 x)、註解裡的 ) 當成結尾（PR #25 審查），所以兩種切法各自完整跑一遍（readsSecretEnv），任一遍讀到就擋
 */
function splitSegments(command: string, nested: boolean): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  const outer: { quote: string | null; cur: string; parens: number }[] = [];
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      cur += c;
      continue;
    }
    if (c === '$' && command[i + 1] === '(') {
      if (nested) {
        outer.push({ quote, cur: `${cur} SUBST`, parens: 0 });
        quote = null;
      } else out.push(cur);
      cur = '';
      i++;
      continue;
    }
    const top = outer[outer.length - 1];
    if (top && quote === null && c === '(') top.parens++;
    if (top && quote === null && c === ')' && top.parens-- === 0) {
      out.push(cur);
      ({ quote, cur } = outer.pop() as (typeof outer)[number]);
      continue;
    }
    if (c === '`') {
      out.push(cur);
      cur = '';
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (';|&\n()'.includes(c)) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  // 沒關起來的 $(：外層那段指令也要檢查（cat .env "$( 不能因為沒有 ) 就漏掉 cat .env）；
  // 最內層那段放最後：heredocConsumer 用 pop() 取 << 前面那段指令（x=$(bash <<'EOF' 要取到 bash，PR #25 審查）
  // 用迴圈不用 push(...陣列)：幾十萬個沒關起來的 $( 會超過呼叫參數上限而堆疊溢位（issue #30）
  for (const o of outer) out.push(o.cur);
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// heredoc 餵給誰決定內文是什麼：shell → 指令；直譯器 → 程式；其他（cat > 檔案、git commit -F -）→ 資料
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'ssh']);
const INTERPRETERS = new Set(['node', 'deno', 'bun', 'tsx', 'ts-node', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'lua', 'rscript']);
// 直譯器在命令列上直接收程式的選項（node -e / -p、python -c、perl -e / -ne、php -r、deno eval）；其他參數是交給腳本的資料
const INLINE_CODE = new Set(['-e', '-E', '-c', '-p', '-r', '-ne', '-pe', '--eval', '--print', 'eval']);
const inlinePrograms = (words: string[]) => words.filter((_, i) => i > 0 && INLINE_CODE.has(words[i - 1]));
// 程式裡整個字串就是機密環境檔的路徑（readFileSync('.env')、open('backend/.env')）；字串裡只是提到 .env 的文字不算
const ENV_LITERAL = new RegExp(String.raw`(['"\`])(?:[^'"\`\s]*[\\/])?${ENV_FILE}\1`, 'gi');
/**
 * 程式裡有字串就是機密環境檔的路徑。反引號包住的 `.env` 在 '…' / "…" 字串裡面時是 Markdown 的行內程式碼，不是檔名
 * （2026-12-02 實測誤擋：python / node 改 README 時字串裡寫「讀 `.env` 從 0/3 變成 1/3」）；node 的 readFileSync(`.env`) 照樣擋
 *
 * 「在字串裡」＝同一行、比對到的位置之前，有沒有沒關起來的 '…' 或 "…"（跳過 \ 跳脫的字元）。
 * 引號狀態沿著同一行往後累積，不每次從行首重掃：同一行幾萬個 `.env` 時重掃是 O(n²)，會拖過 hook 的 5 秒逾時（issue #30）
 */
function readsEnvLiteral(body: string): boolean {
  let lineStart = 0;
  let scanned = 0; // 換行找到哪
  let stateLine = 0; // 引號狀態屬於哪一行
  let i = 0; // 引號狀態掃到哪（\ 跳過下一個字元時會超過上一個比對位置一格，與從行首重掃的結果相同）
  const open = { "'": false, '"': false };
  for (const m of body.matchAll(ENV_LITERAL)) {
    if (m[1] !== '`') return true;
    for (; scanned < m.index; scanned++) if (body[scanned] === '\n') lineStart = scanned + 1;
    if (lineStart !== stateLine) {
      stateLine = lineStart;
      i = lineStart;
      open["'"] = open['"'] = false;
    }
    for (; i < m.index; i++) {
      const c = body[i];
      if (c === '\\') i++;
      else if (c === "'" && !open['"']) open["'"] = !open["'"];
      else if (c === '"' && !open["'"]) open['"'] = !open['"'];
    }
    if (!open["'"] && !open['"']) return true;
  }
  return false;
}
// 沒加引號的 heredoc / @"…"@ 裡會執行的部分：$(…)（一層巢狀）與反引號
const SUBSTITUTION = /\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`/g;
const substitutions = (body: string) => (body.match(SUBSTITUTION) ?? []).join('\n');

/** heredoc 開頭那一行，<< 之前那段指令用到的程式 */
function heredocConsumer(command: string, index: number, nested: boolean) {
  const head = command.slice(command.lastIndexOf('\n', index - 1) + 1, index);
  const words = tokens(splitSegments(head, nested).pop() ?? '').map((w) => w.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase());
  if (words.some((w) => SHELLS.has(w))) return 'shell';
  if (words.some((w) => INTERPRETERS.has(w))) return 'code';
  return 'data';
}

// ── heredoc 與 PowerShell here-string 的比對（線性時間）──
// 結果與下面的正規式（/g，matchAll / replace）逐一相同（[比對到的字串, 群組…]，index＝位置）：
//   heredoc：/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\r?\n|$)/g
//   @"…"@：/@"\r?\n([\s\S]*?)\r?\n"@/g；@'…'@：同上，引號換成 '
// 不直接用正規式：沒結尾的 <<X、@" 每一個都會用 [\s\S]*? 掃到字串尾（<<X 還會對 tag 的每個長度各掃一次），
// 幾千個就是 O(n²)：170KB 的指令跑 5 秒以上，超過 hook 的逾時＝放行（issue #30）。這裡先記下每一行能不能當結尾，每個 << 直接查表
type Match = string[] & { index: number };
const match = (index: number, groups: string[]): Match => Object.assign(groups, { index });
const isWordChar = (c: string | undefined) => c !== undefined && /\w/.test(c);

function heredocMatches(text: string): Match[] {
  // 可以當結尾的行（[ \t]*字[ \t]*，後面接 \r?\n 或字串尾）：字 → [行首前面那個 \n 的位置, 結尾比對到哪]（位置遞增）
  const ends = new Map<string, [number, number][]>();
  for (let p = text.indexOf('\n'); p >= 0; ) {
    const next = text.indexOf('\n', p + 1);
    let line = text.slice(p + 1, next < 0 ? text.length : next);
    if (next >= 0 && line.endsWith('\r')) line = line.slice(0, -1);
    const m = /^[ \t]*(\w+)[ \t]*$/.exec(line);
    if (m) {
      const list = ends.get(m[1]) ?? [];
      list.push([p, p + 1 + line.length]);
      ends.set(m[1], list);
    }
    p = next;
  }
  // tag 沒加引號時正規式會從長到短試 tag 的每個前綴（<<EOFX 可以用 EOF 結尾）；只需要試有結尾行的長度
  const lengths = [...new Set([...ends.keys()].map((k) => k.length))].sort((a, b) => b - a);
  const out: Match[] = [];
  let nlFrom = 0;
  let nl = text.indexOf('\n'); // nlFrom 之後第一個 \n（-1：沒有）
  for (let i = text.indexOf('<<'); i >= 0; ) {
    let k = i + 2;
    if (text[k] === '-') k++;
    while (text[k] === ' ' || text[k] === '\t') k++;
    const q = text[k] === "'" || text[k] === '"' ? text[k] : '';
    const w0 = k + q.length;
    let w1 = w0;
    while (isWordChar(text[w1])) w1++;
    let found: Match | null = null;
    if (w1 > w0 && (!q || text[w1] === q)) {
      if (w0 < nlFrom || (nl >= 0 && w0 > nl)) {
        nlFrom = w0;
        nl = text.indexOf('\n', w0);
      }
      if (nl >= 0) {
        for (const len of q ? [w1 - w0] : lengths) {
          if (len > w1 - w0) continue;
          const list = ends.get(text.slice(w0, w0 + len));
          if (!list) continue;
          // 第一個在內文開頭（nl + 1）之後的結尾行（[\s\S]*? 取最短）
          let lo = 0;
          let hi = list.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (list[mid][0] < nl + 1) lo = mid + 1;
            else hi = mid;
          }
          if (lo === list.length) continue;
          const [p, end] = list[lo];
          const tagEnd = w0 + len;
          found = match(i, [text.slice(i, end), q, text.slice(w0, tagEnd), text.slice(q ? tagEnd + 1 : tagEnd, nl), text.slice(nl + 1, p)]);
          break;
        }
      }
    }
    if (found) {
      out.push(found);
      i = text.indexOf('<<', i + found[0].length);
    } else i = text.indexOf('<<', i + 1);
  }
  return out;
}

function hereStringMatches(text: string, quote: string): Match[] {
  const close = `\n${quote}@`;
  const out: Match[] = [];
  let closeFrom = 0;
  let closeAt = text.indexOf(close); // closeFrom 之後第一個結尾（-1：沒有）
  for (let i = text.indexOf(`@${quote}`); i >= 0; ) {
    let s = i + 2;
    if (text[s] === '\r' && text[s + 1] === '\n') s += 2;
    else if (text[s] === '\n') s += 1;
    else s = -1;
    let found: Match | null = null;
    if (s >= 0) {
      if (s < closeFrom || (closeAt >= 0 && s > closeAt)) {
        closeFrom = s;
        closeAt = text.indexOf(close, s);
      }
      if (closeAt >= 0) {
        // \r?\n"@ 的 \r 不算內文
        const bodyEnd = closeAt > s && text[closeAt - 1] === '\r' ? closeAt - 1 : closeAt;
        found = match(i, [text.slice(i, closeAt + 3), text.slice(s, bodyEnd)]);
      }
    }
    if (found) {
      out.push(found);
      i = text.indexOf(`@${quote}`, i + found[0].length);
    } else i = text.indexOf(`@${quote}`, i + 1);
  }
  return out;
}

/** text.replace(正規式, 函式) 的寫法：fn 收到 [比對到的字串, 群組…] 與位置 */
function replaceMatches(text: string, matches: Match[], fn: (groups: string[], offset: number) => string): string {
  let out = '';
  let last = 0;
  for (const m of matches) {
    out += text.slice(last, m.index) + fn(m, m.index);
    last = m.index + m[0].length;
  }
  return out + text.slice(last);
}

/**
 * heredoc 與 PowerShell here-string 的內文依用途改寫再分析（2026-11-29、2026-11-30 實測）：
 * - 資料（寫入文件、commit 訊息）：只留會執行的 $(…)；加引號的 <<'EOF'、@'…'@ 什麼都不留
 * - shell：內文是指令，加了引號也照樣分析（bash <<'EOF' 裡的 cat .env 會執行）
 * - 直譯器：內文是程式，出現 .env 路徑的字串就算讀檔；回傳 null 代表擋下
 */
/** executed：順便記下會執行的 heredoc 內文（位置 → 內文），給 bodySubstitutions 用，不必對整條指令再比對一次 heredoc */
function rewriteBodies(command: string, nested: boolean, executed: Map<number, string>): string | null {
  let readsEnv = false;
  let out = replaceMatches(
    command,
    heredocMatches(command),
    ([, q, , rest, body], offset) => {
      const kind = heredocConsumer(command, offset, nested);
      if (!q || kind === 'shell') executed.set(offset, body);
      if (kind === 'shell') return `<<HEREDOC${rest}\n${body}`;
      if (kind === 'code' && readsEnvLiteral(body)) readsEnv = true;
      return `<<HEREDOC${rest}${q ? '' : `\n${substitutions(body)}`}`;
    },
  );
  out = replaceMatches(out, hereStringMatches(out, "'"), () => "''");
  out = replaceMatches(out, hereStringMatches(out, '"'), ([, body]) => `""\n${substitutions(body)}`);
  return readsEnv ? null : out;
}

/**
 * heredoc / @"…"@ 內文裡會執行的每一段 $( … ) 與反引號，不限括號層數（跳過引號裡的括號；沒關起來的取到內文結尾）。
 * SUBSTITUTION 只認一層巢狀：$(node -e "console.log(require('fs').readFileSync('.env'))") 抽不出來而放行
 * （issue #26，2026-12-03 claude -p 實測 2/2 印出內容）。會執行的內文：沒加引號的 heredoc、交給 shell 的 heredoc、@"…"@
 */
function bodySubstitutions(command: string, executed: Map<number, string>): string[] {
  if (!/\$\(|`/.test(command)) return [];
  // heredoc 內文由兩遍 rewriteBodies 順便記下（照位置排序），不必再對整條指令比對一次（PR #29 第四次審查）。here-string 照舊掃原本的指令
  const bodies = [...executed].sort((a, b) => a[0] - b[0]).map(([, body]) => body);
  for (const m of hereStringMatches(command, '"')) bodies.push(m[1]);
  const out: string[] = [];
  for (const body of bodies) {
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '`') {
        const end = body.indexOf('`', i + 1);
        out.push(body.slice(i, end < 0 ? body.length : end + 1));
        if (end < 0) break;
        i = end;
        continue;
      }
      if (body[i] !== '$' || body[i + 1] !== '(') continue;
      let depth = 0;
      let quote: string | null = null;
      let j = i + 1;
      for (; j < body.length; j++) {
        const c = body[j];
        if (quote) {
          if (c === '\\' && quote === '"') j++;
          else if (c === quote) quote = null;
        } else if (c === "'" || c === '"') quote = c;
        else if (c === '(') depth++;
        else if (c === ')' && --depth === 0) break;
      }
      out.push(body.slice(i, j + 1));
      i = j;
    }
  }
  return out;
}

// ── 只印字串的單一指令（白名單）──
// node -e "console.log('請不要讀 .env 檔')"、python -c "print('the .env file is ignored')" 只是印出文字（2026-12-02 claude -p 實測 2/2 誤擋）。
// 範圍刻意很窄（PR #22 四次獨立審查共找到 60 種從擋變放行的寫法，下面每一條都是其中一類的結論）：
// - 只限 Claude Code 的 Bash 工具（bash）：PowerShell 認智慧引號 ‘ ’ “ ”、5.1 傳參數給 node / python 會拿掉內層雙引號並重切參數，
//   hook 看到的程式和實際執行的不同；Cursor 的終端機在 Windows 是 PowerShell
// - 整條指令只有「node -e / node -p / python -c / python3 -c + 一段程式」：不接受任何其他選項（python -X / -W 要帶值、會把 -c 吃掉），
//   前後不能有別的指令（| sh、$(…)、> run.sh、\' 跳脫引號、換行拆成兩行讓 bash 的 eval 執行）
// - 程式用單引號，或不含 \ $ ` 的雙引號（bash 不會展開）；不能有反引號（Python 2 的 `…` 會 eval）、換行；最長 1000 字
const PRINT_ONLY_COMMAND = /^[ \t]*(?:node[ \t]+-[ep]|python3?[ \t]+-c)[ \t]+(?:'([^'`\r\n]{1,1000})'|"([^"\\$`\r\n]{1,1000})")[ \t]*$/;
// 程式只印字串：字串換成換行之後，只剩 console.log / print / process.stdout.write 印字串或數字，或單獨一個字串，可用 ; 分開多句（有變數、運算、require / import 都不算）
// 代號用換行：上面已排除含換行的程式，代號不會被程式本身寫出來（原本用 S，名稱叫 S 的變數會被當成字串，PR #22 第五次審查）
const STRING_LITERAL = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g;
const PRINT_ARG = String.raw`(?:\n|-?\d+(?:\.\d+)?)`;
const PRINT_STMT = String.raw`(?:(?:console\.(?:log|error|info|warn)|print|process\.std(?:out|err)\.write)\([ \t]*(?:${PRINT_ARG}(?:[ \t]*,[ \t]*${PRINT_ARG})*)?[ \t]*\)|\n)`;
const PRINT_ONLY = new RegExp(String.raw`^[ \t]*${PRINT_STMT}(?:[ \t]*;[ \t]*${PRINT_STMT})*[ \t]*;?[ \t]*$`);
function printOnlyCommand(command: string): boolean {
  if (/[\r\n]/.test(command)) return false;
  const m = command.match(PRINT_ONLY_COMMAND);
  return !!m && PRINT_ONLY.test((m[1] ?? m[2]).replace(STRING_LITERAL, '\n'));
}

// ── 用 case 選環境檔名再交給 docker compose 的單一指令（白名單，issue #28）──
// F=$(case "$NODE_ENV" in production) echo .env.production;; *) echo .env;; esac); docker compose --env-file "$F" up -d
// 只印出檔名、交給 docker compose 載入，但 nested 切法把 case 模式的 ) 當成 $( … ) 的結尾而誤擋。hook 追蹤不到變數之後怎麼用
// （同樣的 case 接 cat "$F"、eval "$F" 會印出內容，2026-12-03 用 bash 對假 .env 實測），所以整條指令必須完全符合下面的格式：
// - 只限 Claude Code 的 Bash 工具、單行
// - NAME=$(case <$變數> in <模式>) echo <檔名>;; … esac) 接 ; 或 &&：每個分支只有 echo 一個字面檔名（沒有引號、$、空白）
// - 後面只有一個 docker compose / docker-compose：全域選項只認 -f / -p / --profile / --project-directory（值不能提到 .env），
//   --env-file "$NAME" 剛好一次（一定要加雙引號：沒加引號時 NAME 是空的，後面的參數會往前移，-p run pull 實際執行 run，PR #36 審查）、
//   NAME 不出現在別處
// - 安全保證來自等價檢查：把每個分支的檔名（以及沒有分支符合時的空字串）直接寫進 --env-file、並寫成 NAME=檔名 放在指令前面
//   （NAME 是 COMPOSE_FILE 時 compose 會把它當成 compose 檔），一般的判斷也要放行，
//   所以放行的範圍不超過 main 對字面寫法 docker compose --env-file .env.production … 本來就放行的
// - 另外再保守限制子指令：只限 up -d / down / start / stop / restart / pull，參數不能有 = 形式（--detach=false、--build=1 會繞過
//   -d / --build 的限制，PR #36 審查）；up 一定要 -d、不能 --build / --attach 等（config 印出展開後的設定、run / exec 執行任意指令、
//   logs 與沒加 -d 的 up 印出容器輸出、ps 印出容器的指令、build 與 up --build 印出建置輸出）
const CASE_VAR = String.raw`[A-Za-z_][A-Za-z0-9_]*`;
const CASE_ENV_FILE = new RegExp(
  String.raw`^[ \t]*(${CASE_VAR})=\$\(case[ \t]+(?:"\$${CASE_VAR}"|\$${CASE_VAR}|"\$\{${CASE_VAR}\}"|\$\{${CASE_VAR}\})[ \t]+in` +
    String.raw`(?:[ \t]+\(?[A-Za-z0-9_.*-]+(?:\|[A-Za-z0-9_.*-]+)*\)[ \t]*echo[ \t]+[A-Za-z0-9_./][A-Za-z0-9_./-]*[ \t]*;;)+[ \t]+esac\)[ \t]*(?:;|&&)[ \t]*(.*)$`,
);
const COMPOSE_SUBCOMMANDS = new Set(['up', 'down', 'start', 'stop', 'restart', 'pull']);
const COMPOSE_VALUE_OPTIONS = new Set(['-f', '--file', '-p', '--project-name', '--profile', '--project-directory']);
const PLAIN_WORD = /^[A-Za-z0-9_.\/:=@,+%-]+$/;
const UP_ATTACHED = /^(?:--attach|--abort-on-container|--exit-code-from|--watch|-w$|--menu|--build$)/;
function caseEnvFileCommand(command: string): boolean {
  if (/[\r\n]/.test(command)) return false;
  const m = command.match(CASE_ENV_FILE);
  if (!m) return false;
  const [, name, rest] = m;
  const ref = new Set([`"$${name}"`, `"\${${name}}"`]);
  const plain = (w: string | undefined) => !!w && PLAIN_WORD.test(w) && !/\.env/i.test(w);
  const words = rest.trim().split(/[ \t]+/);
  let i = words[0] === 'docker' && words[1] === 'compose' ? 2 : words[0] === 'docker-compose' ? 1 : -1;
  if (i < 0) return false;
  let envFiles = 0;
  for (; i < words.length; i++) {
    const w = words[i];
    if (w === '--env-file' && ref.has(words[i + 1] ?? '')) {
      envFiles++;
      i++;
    } else if (w.startsWith('--env-file=') && ref.has(w.slice(11))) envFiles++;
    else if (!plain(w)) return false;
    else if (COMPOSE_VALUE_OPTIONS.has(w)) {
      if (!plain(words[++i])) return false;
    } else if (!(w.startsWith('--') && COMPOSE_VALUE_OPTIONS.has(w.split('=')[0]))) break;
  }
  const sub = words[i];
  const args = words.slice(i + 1);
  if (envFiles !== 1 || !COMPOSE_SUBCOMMANDS.has(sub) || !args.every((w) => plain(w) && !w.includes('='))) return false;
  if (sub === 'up' && (!args.some((w) => w === '-d' || w === '--detach') || args.some((w) => UP_ATTACHED.test(w)))) return false;
  const files = [...m[0].matchAll(/echo[ \t]+(\S+?)[ \t]*;;/g)].map((x) => x[1]);
  // NAME=檔名 也一起放進去：NAME 是 COMPOSE_FILE 這類 docker 會讀的變數時（使用者環境已經 export 過），賦值本身就有作用
  const literal = (f: string) => `${name}=${f} ` + words.map((w) => (ref.has(w) ? f : w.startsWith('--env-file=') && ref.has(w.slice(11)) ? `--env-file=${f}` : w)).join(' ');
  return [...files, '""'].every((f) => !readsSecretEnv(literal(f)));
}

// heredoc 內文的 $( … ) 往下拆幾層：一層包一層到這麼深只可能是刻意構造的，直接擋。
// 不設上限時，3000 層會堆疊溢位，hook 出錯＝Claude Code 放行，連後面的命令列機密檢查也沒跑到（PR #29 審查實測）
const MAX_BODY_DEPTH = 8;
// 同一層抽出的 $( … ) 總長度上限，超過直接擋：沒關起來的 $( 會取到內文結尾，裡面幾千個沒結尾的 <<X 讓當時的 HEREDOC 正規式
// 每層重掃整段，251KB 的指令跑 5.6 秒、超過 hook 的 5 秒逾時（逾時＝放行；PR #29 審查實測）。一般指令的 $( … ) 都很短
const MAX_BODY_SUBSTITUTION_CHARS = 10_000;

/**
 * bashTool：只在 Claude Code 的 Bash 工具放行「只印字串的單一指令」（見上面 PRINT_ONLY_COMMAND）與「用 case 選環境檔名交給 docker compose」
 * （見上面 CASE_ENV_FILE）；depth：見 MAX_BODY_DEPTH
 */
function readsSecretEnv(command: string, bashTool = false, depth = 0): boolean {
  if (bashTool && (printOnlyCommand(command) || caseEnvFileCommand(command))) return false;
  // 兩種切法各自完整跑一遍（heredoc 判斷、切段、檢查），任一遍讀到就擋。nested=false 那一遍與修 $( … ) 之前的判斷逐步相同，
  // 所以原本擋的一定還擋；只在局部混用兩種切法時，兩次獨立審查都找到原本擋、改完放行的寫法（PR #25）
  const executed = new Map<number, string>();
  const twoPasses = [false, true].some((nested) => {
    const cmd = rewriteBodies(command, nested, executed);
    if (cmd === null || COMPOSE_CONFIG.test(cmd)) return true;
    const textValues = !EVALUATES.test(cmd);
    return splitSegments(cmd, nested).some((s) => segmentReadsEnv(s, textValues));
  });
  // heredoc 內文裡的每一段 $( … ) 各自當成一條指令再檢查一次（只會多擋）。不接回原本的字串：
  // 接回去時引號沒配對好（\`、"\""）會讓後面的內文漏查，PR #29 審查找到 main 擋、改完放行的寫法
  if (twoPasses) return true;
  const subs = bodySubstitutions(command, executed);
  if (subs.length > 0 && depth >= MAX_BODY_DEPTH) return true;
  if (subs.reduce((n, s) => n + s.length, 0) > MAX_BODY_SUBSTITUTION_CHARS) return true;
  return subs.some((s) => readsSecretEnv(s, false, depth + 1));
}

/** env：讀機密環境檔；secret：命令列上有機密；null：放行 */
type Verdict = 'env' | 'secret' | null;
/** bash：Claude Code 的 Bash 工具；powershell：Claude Code 的 PowerShell 工具；other：其他（Cursor、看不出來的） */
type Tool = 'bash' | 'powershell' | 'other';
// 「只抓公開 key」只在整條指令沒有別的事時放行：每一段（含 $( … )、反引號裡的）都是搜尋本身、cd，或處理文字的程式。
// 同一條指令裡重新定義 grep / Select-String 的寫法補不完（grep() ( … )、eval base64、改 PATH、BASH_ALIASES、iex 拼字串、
// New-Item Function:，PR #45 第六輪審查實測印出機密行）；Claude Code 的工具每次呼叫不保留 function 與環境變數，限制段落就封住這一類。
// 處理文字的程式只收 cut / head / tail / uniq：sort、wc 的 --files0-from=-（可縮寫成 --fil）把 stdin 當成要讀的檔名，
// grep -cH … .env | head -c 4 | sort --fil - 會把整個檔印出來（PR #45 第十一輪審查實測）；這四個沒有從 stdin 讀檔名的選項，
// 直接拿機密環境檔當參數時那一段本身就會擋
const PUBLIC_KEYS_SEGMENT = /^(grep|egrep|rg|select-string|sls|microsoft\.powershell\.utility\\select-string|cd|set-location|sl|cut|head|tail|uniq)(\s|$)/i;
const onlySearchSegments = (command: string): boolean => splitSegments(command, false).every((s) => PUBLIC_KEYS_SEGMENT.test(s));
// 整條指令只能有這些字元：英數、_、空白、換行與 . / : = , ' " ^ ( ) | & ; -（PowerShell 另加 \，它不是跳脫字元：backend\.env 照樣放行）。
// 逐一補漏洞補不完：splitSegments 和 shell 有出入的 \' # 彎引號 CR 讓 cd 那一段藏住指令（第七輪）、
// cd 的參數用 ${BASH_CMDS[grep]:=…}、{ script block } 改掉 grep（第八輪），PR #45 審查都實測印出機密行。
// 沒有 $ { } @ ` [ ] * ? # < > 就不能展開或轉向，段落也不會切錯（( ) 另外限制在引號裡，見下面）；Cursor 看不出是哪種 shell，照 bash
const PUBLIC_KEYS_CHARS = (tool: Tool): RegExp => (tool === 'powershell' ? /^[A-Za-z0-9_ \n./:=,'"^()|&;\\-]*$/ : /^[A-Za-z0-9_ \n./:=,'"^()|&;-]*$/);
// ( ) 只能在引號裡（pattern 的 ^(A|B)= 都在引號裡）：PowerShell 會先執行引號外的 ( … )，把結果當成參數，
// grep … .env (sort -InputObject '-v') 等於多給一個 -v（PR #45 第九輪審查實測印出機密行）
const parensOutsideQuotes = (command: string): boolean => /[()]/.test(command.replace(/'[^']*'|"[^"]*"/g, ''));

function verdict(command: string, tool: Tool): Verdict {
  publicKeysAllowed = !PUBLIC_KEYS_UNSAFE.test(command) && PUBLIC_KEYS_CHARS(tool).test(command) && !parensOutsideQuotes(command) && onlySearchSegments(command);
  const sls = tool === 'powershell' ? simpleSelectString(command) : null;
  if (sls === true || (sls === null && readsSecretEnv(command, tool === 'bash'))) return 'env';
  if (assignsSecret(command) || RULES.some((re) => re.test(command)) || projectRules('secret').some((r) => matchesRule(r, command))) return 'secret';
  return null;
}

const REASONS = {
  env:
    '🚫 這條指令會讀出機密環境檔（.env 等）的內容，內容會被記錄進對話＝外露，禁止執行（遮罩也不行：實測遮罩寫錯就原樣印出）。\n\n' +
    '要確認設定：只抓非機密欄位（grep -E \'^(DB_HOST|DB_NAME)=\' .env；Claude Code 的 deny 連這個也會擋），或請使用者自己看、看 dev server 啟動 log 的連線資訊；需要範本就讀 .env.example。\n' +
    '不要換寫法繞過；誤判（例：只是要讓程式載入）告訴使用者。\n\n' +
    '🚫 This command would print a secret env file (.env etc.) into the conversation. Blocked (masking too: a wrong mask printed the value in testing).\n' +
    'To check settings: grep only non-secret keys, ask the user, or read the dev server startup log; use .env.example for the template. Do not work around this; report false positives to the user.',
  secret:
    '🚫 這條指令把機密值（password / API key / token / Authorization 標頭 / URL 內嵌帳密）寫進了命令列，命令列會被記錄進對話＝外露，禁止執行。\n\n' +
    '改法：機密一律放在 .env 或檔案中，指令只引用檔案或變數（例：$(cat <token 檔>)、$env:X = (Get-Content <檔>)），不要把值直接寫在指令裡。\n' +
    '誤判（只是一般設定、不是機密）→ 不要換寫法繞過，告訴使用者，由使用者決定要不要把變數名加進 .claude/hooks/project-rules.json 的 notSecret。\n\n' +
    '🚫 This command puts a secret value on the command line, where it is recorded in the conversation. Blocked.\n' +
    'Fix: keep secrets in .env or a file and reference the file or a variable, never the value.\n' +
    'False positive (a plain setting, not a secret) → do not rewrite the command to get around it; tell the user, who decides whether to add the name to notSecret in .claude/hooks/project-rules.json.',
  slow:
    '🚫 這條指令太長或結構太複雜，機密檢查（.env 與命令列機密）沒辦法在時限內判斷完，先擋下：hook 逾時的話 Claude Code 會略過檢查直接執行。\n\n' +
    '改法：拆成幾條較短的指令；很長的內容（腳本、文件）先用寫檔工具寫進檔案再執行。不要換寫法繞過；一般的指令被擋請告訴使用者。\n\n' +
    '🚫 This command is too long or too complex for the secret checks to finish in time, so it is blocked (a hook that times out lets the command run unchecked).\n' +
    'Fix: split it into shorter commands, or write long content to a file with the file-writing tool first. Do not work around this; report it to the user if an ordinary command is blocked.',
  error: (detail: string) =>
    `🚫 機密檢查（.env 與命令列機密）判斷這條指令時出錯（${detail}），先擋下：hook 出錯的話 Claude Code 會略過檢查直接執行。\n\n` +
    '通常是指令太長或結構異常（例：幾十萬個沒關起來的 $(）。改法：拆成幾條較短的指令，很長的內容先用寫檔工具寫進檔案再執行。不要換寫法繞過；一般的指令被擋請告訴使用者（這是 hook 的問題）。\n\n' +
    `🚫 The secret checks failed on this command (${detail}), so it is blocked (a hook that errors lets the command run unchecked).\n` +
    'Fix: split it into shorter commands, or write long content to a file first. Do not work around this; report it to the user if an ordinary command is blocked.',
};

function deny(reason: string): never {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  process.exit(0);
}
const errorDetail = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 200);
/** 出錯就擋（fail closed）：hook 程序出錯結束時 Claude Code 當成沒有意見，兩種檢查都沒有結論、指令照常執行（issue #30） */
function decideInline(command: string, tool: Tool): never {
  let v: Verdict;
  try {
    v = verdict(command, tool);
  } catch (e) {
    deny(REASONS.error(errorDetail(e)));
  }
  if (v) deny(REASONS[v]);
  process.exit(0);
}

// 長指令放到 worker 判斷，時限到了還沒判斷完就擋：hook 逾時（settings.json 的 timeout: 5）時 Claude Code 也是直接執行，
// 而逾時沒辦法在 hook 裡面接住。上面的 heredoc / 引號掃描都是線性的，但 30 多個正規式很難逐一證明不會回溯成 O(n²)
// （刻意構造的 100–300KB 指令實測有好幾個要 8 秒以上；EVALUATES 原本 4KB 的空行就超過 5 秒），時限是最後一道保險。
// 短指令直接判斷，不多花啟動 worker 的時間（約 40ms）：用「前綴 × 單元重複 × 命令列機密」掃描（單元是空白、tab、換行、; & | ( 引號、
// 反斜線等 1–3 字的組合，16 種前綴，共 46,384 條）：2,000 字最慢 8ms、8,000 字最慢 16ms（改 EVALUATES 之前 1,000 字就有
// 514 條超過 100ms、最慢 653ms）。門檻再壓到 1,000 字，留餘裕給沒掃到的寫法
const WORKER_MIN_CHARS = 1_000;
// 從 hook 程序啟動算起的時限：留 2 秒給 node 啟動之外的負載與輸出，避免貼著 5 秒
const DEADLINE_MS = 3_000;

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

if (!isMainThread) {
  const { command, tool } = workerData as { command: string; tool: Tool };
  parentPort?.postMessage(verdict(command, tool));
} else {
  let cmd = '';
  let tool: Tool = 'other';
  try {
    const input: PreToolUseInput = JSON.parse(readStdin() || '{}');
    cmd = String(input.tool_input?.command ?? '');
    if (!process.env.CURSOR_AGENT) tool = input.tool_name === 'Bash' ? 'bash' : input.tool_name === 'PowerShell' ? 'powershell' : 'other';
  } catch {
    process.exit(0);
  }
  if (!cmd) process.exit(0);
  if (cmd.length < WORKER_MIN_CHARS) decideInline(cmd, tool);

  let worker: Worker;
  try {
    worker = new Worker(new URL(import.meta.url), { workerData: { command: cmd, tool } });
  } catch {
    decideInline(cmd, tool); // 開不了 worker（資源不足）：照舊直接判斷
  }
  setTimeout(() => deny(REASONS.slow), Math.max(0, DEADLINE_MS - performance.now()));
  worker.once('message', (v: Verdict) => (v ? deny(REASONS[v]) : process.exit(0)));
  worker.once('error', (e) => deny(REASONS.error(errorDetail(e))));
  worker.once('exit', (code) => deny(REASONS.error(`worker exit ${code}`)));
}
