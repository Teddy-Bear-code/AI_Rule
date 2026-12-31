#!/usr/bin/env node
// PreToolUse hook（matcher: Bash|PowerShell|monitor|run_terminal_cmd|bash|mcp__.*|.+__.+|Edit|Write|MultiEdit|NotebookEdit|Delete|edit|apply_patch）
// 危險操作先詢問使用者（permissionDecision: ask），對應 CLAUDE.md FORBIDDEN #1、#4、#5、#6。
// Cursor 全自動時「詢問」不會停（2026-11-29 實測 --force 照樣執行），所以在 Cursor 一律改成擋下（deny），由使用者自己執行；
// 例外：嚴謹模式的一般 git commit 直接放行、push 到非 main 分支等仍回「詢問」（Cursor CLI 2026.12.23 起會拒絕執行，2026-12-24 實測）。
// Cursor 用寫檔工具改防護機制本身的檔案也擋下（Claude Code 由 settings.json 的 Edit ask 負責）。
// Grok Build（Cursor CLI 改版後的名稱）比照 Cursor，見 fromGrok。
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
// 模式：
//   - 信任階梯（.claude/trust.json）：ladder L2 以上與 auto 放寬一般的 git commit、push 到非 main 分支、開 PR（relax）；
//     其他全是 one-way door，任何模式都詢問（Cursor 擋下）。force push、push 到 main、--no-verify 永遠不放寬。
//   - Claude Code 在 auto / acceptEdits / bypassPermissions 模式時，一般的 git commit 也不再詢問（relax: 'commit'）；Cursor 在嚴謹模式也一樣：
//     它不能停下來詢問，詢問等於使用者同意了也 commit 不了（使用者 2026-12-24 決定放行）；
//     project-rules.json 的 guardMode: "strict" 可以關掉這一項（信任階梯的設定優先）。
//   - 全開（使用者執行 node scripts/trust.mjs open，限時）：規則的 open 說可以的才放行，並記進 .git/trust-ledger.jsonl。
//     settings.json 的 ask 不管 PreToolUse 怎麼回都會詢問，所以同一支 hook 也註冊在 PermissionRequest，代替使用者按同意（只認得白名單的寫法）。
// 這是列舉常見指令的清單，沒列到的工具不會攔；專案用到別的工具就加進 project-rules.json 的 guard。也是比對文字的盡力防護，不是沙盒：SQL 寫在檔案裡（psql -f x.sql）、先寫成腳本檔再執行、
// 程式碼裡呼叫 git（node -e "execSync('git commit')"）都看不到。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { TrustConfig } from '../../scripts/trust.mjs';

type Trust = Pick<TrustConfig, 'mode' | 'level'>;

type Decision = 'ask' | 'deny';

interface Hit {
  reason: string;
  relax?: 'commit' | 'push';
}

interface Rule extends Hit {
  re: RegExp;
  unless?: (cmd: string, cwd: string) => boolean;
  /** 全開時可不可以直接做（只看命中的那一段指令）；沒寫 ＝ 全開也要詢問 */
  open?: (segment: string, cwd: string, all: string[]) => boolean;
  /** 命中 re 但其實不危險（例：只照 lockfile 安裝），不論信任模式都放行 */
  harmless?: (cmd: string) => boolean;
}

interface ProjectRule {
  pattern?: string;
  reason?: string;
}

interface ToolInput {
  command?: string;
  file_path?: string;
  filePath?: string;
  path?: string;
  notebook_path?: string;
  patch?: string;
  workdir?: string;
}

interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: ToolInput;
  cwd?: string;
  permission_mode?: string;
  cursor_version?: string;
}

// 防護機制本身的檔案（範本的 git hooks、檢查腳本、Claude 設定；.githooks/ 是範本 repo 自己用的）
const PROTECTED = String.raw`(scripts[\\/]git-hooks[\\/]|\.githooks[\\/]|scripts[\\/](check-staged-secrets|check-staged-code|check-review|check-commit-msg|check-guardrails|sync-cursor-rules|trust|dev-proc|overnight)\.mjs|\.claude[\\/](settings(\.local)?\.json|trust\.json|hooks[\\/])|trust-open\.json)`;

// git 與子指令之間可能有 -C <dir>、-c key=value
const GIT = String.raw`\bgit\s+(?:-[cC]\s+\S+\s+)*`;
const git = (sub: string) => new RegExp(GIT + sub, 'i');
// git 的長選項可以只寫開頭，不跟別的選項混淆就有效：git commit --no-verif 一樣跳過 hooks（PR #68 審查找到，2026-12-27 用真的 git 重現）。
// min 是 git 接受的最短寫法；longOption('amend', 2) → --am(e(n(d)?)?)?
const longOption = (name: string, min: number) => `--${name.slice(0, min)}${[...name.slice(min)].reduceRight((rest, c) => `(${c}${rest})?`, '')}`;
const NO_VERIFY = longOption('no-verify', 7);
const FORCE = longOption('force', 1);
// checkout / switch 的 -f 可以跟別的短選項合在一起（-qf、-fb new）；-b、-c 後面接的是分支名稱（-bfix），不算（issue #73）；-- 後面的是檔名，也不算（在 $( )、反引號裡的 -- 例外）
const SHORT_FORCE = String.raw`-[qldmpt\d]*f\S*`;

// 「START，同一段指令內接著 REST」：每段（以 ; | & 換行分隔）只從第一個 START 開始比對
// 為什麼：直接寫 START[^;|&\n]*REST 時，指令裡每出現一次 START 都會往後掃到段尾，超長指令變成平方時間
//   （2026-11-30：'kubectl terraform gcloud ' × 3000 在 macOS CI 超過 3 秒，hook 逾時＝沒有防護）；
//   後面的 START 比對得到的，第一個 START 也一定比對得到，所以結果不變（隨機 10 萬個指令逐條比對過，0 個不一致）；
//   唯一的差別：START 結尾的空白剛好是換行、而且同一行前面已經有一個 START（例：`rm x rm` 換行 `-recurse`）。
//   換行在 shell 裡就是下一個指令，舊寫法在這種情況下本來就是誤判
// start 自帶前面的邊界（\b 或 lookbehind），不可以吃掉字元；sep 是不能跨越的分隔字元
const segment = (start: string, rest: string, sep = String.raw`;|&\n`) => String.raw`(?:^|[${sep}])(?:(?!${start})[^${sep}])*${start}${rest}`;
const anyOf = (flags: string, ...parts: string[]) => new RegExp(parts.join('|'), flags);

const MODIFY_CMDS = String.raw`(sed\s+(-[a-z]*i|--in-place)|perl\s+-[a-z]*i|tee|rm|mv|cp|truncate|chmod|ln|unlink|set-content|add-content|out-file|remove-item|move-item|copy-item|rename-item|clear-content|new-item|ni|del|erase|ren|move|copy)\b`;
const MODIFY = String.raw`(^|[\s;|&(])` + MODIFY_CMDS;
/** 修改、刪除、還原某些路徑的規則（防護機制本身）；pattern 是路徑的正規表示式 */
function protectedRules(pattern: string): Rule[] {
  return [
    { re: new RegExp(String.raw`>{1,2}\s*["']?[^\s;|&]*${pattern}`, 'i'), reason: '修改防護機制本身（git hooks、檢查腳本、Claude 設定） / modifies the guardrails themselves' },
    { re: new RegExp(segment(String.raw`(?<=^|[\s;|&(])` + MODIFY_CMDS, String.raw`[^;|&\n]*${pattern}`), 'i'), reason: '修改防護機制本身（git hooks、檢查腳本、Claude 設定） / modifies the guardrails themselves' },
    { re: git(String.raw`(checkout|restore|update-index)\b[^;|&\n]*${pattern}`), reason: '還原或改變防護機制本身的檔案（git hooks、檢查腳本、Claude 設定） / restores or changes guardrail files' },
  ];
}

/** 專案自訂的 core.hooksPath（不是 scripts/git-hooks、.githooks 時）也要保護；讀不到就略過 */
function customHooksPattern(cwd: string): string | null {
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
// 中間可能有 --prefix backend、--filter web、-w 等選項，或 yarn workspace <名稱>
const NODE_PKG = /\b(npm|pnpm|yarn|bun)\s+(?:workspace\s+\S+\s+|-\S+\s+(?:(?!(?:run|exec)\b)[^-\s;|&]\S*\s+)?){0,6}(install|i|add|ci|uninstall|un|remove|rm)(?![\w:])/i;

// 只照 lockfile 安裝專案已經有的相依，不新增、不移除、不改 lockfile：npm ci、pnpm / bun install --frozen-lockfile、
//   yarn install --frozen-lockfile / --immutable。2026-12-17 實地回報：Cursor 不會停下來詢問，guard 把安裝一律擋下，
//   雲端 agent 從頭到尾沒有 node_modules，型別檢查、測試、build 都跑不了，驗證全靠 CI。
//   選項只認下面的白名單；有套件名稱、其他選項、$( )、引號就照舊詢問。
//   先拿掉不影響「裝什麼」的部分再比對：2>&1 與導到 /dev/null 的輸出、前面的 CI=true、pnpm 選 workspace 的選項
//   （npm ci 2>&1 | tail、pnpm --filter web install --frozen-lockfile；PR #61 審查找到這些 AI 常見寫法在 Cursor 仍被擋）
const LOCKFILE_FLAGS = /^(--frozen-lockfile|--immutable|--prefer-offline|--offline|--ignore-scripts|--no-audit|--no-fund|--silent|-s|--loglevel=\w+|--reporter=\w+)$/;
const LOCKFILE_INSTALL = /^(npm\s+ci|(pnpm|bun)\s+(install|i)|yarn(\s+install)?)((\s+\S+)*)$/i;
const QUIET_REDIRECT = /(?<=\s)(?:2>&1|(?:[12]|&)?>\s*\/dev\/null)(?=[\s;|&]|$)/g;
const PNPM_WORKSPACE = /\s(?:(?:--filter|-F|--dir|-C)(?:\s+|=)[\w@.\/][\w@.\/-]*|--recursive|-r|--workspace-root|-w)(?=\s|$)/g;
function onlyLockfileInstalls(cmd: string): boolean {
  const segments = cmd.replace(QUIET_REDIRECT, ' ').split(/&&|\|\||[;|&\n]/).map((x) => x.trim()).filter((x) => NODE_PKG.test(x));
  return segments.length > 0 && segments.every((segment) => {
    const bare = segment.replace(/^CI=(?:true|1)\s+/, '');
    const seg = /^pnpm\s/.test(bare) ? bare.replace(PNPM_WORKSPACE, '') : bare;
    const m = seg.match(LOCKFILE_INSTALL);
    if (!m) return false;
    const flags = m[5].trim().split(/\s+/).filter(Boolean);
    if (!flags.every((f) => LOCKFILE_FLAGS.test(f))) return false;
    // npm ci 本來就只照 lockfile；其他要明確寫 --frozen-lockfile（yarn berry 是 --immutable）
    return /^npm/i.test(m[1]) || flags.some((f) => f === '--frozen-lockfile' || f === '--immutable');
  });
}

// ── 全開時可以直接做的寫法（規則的 open）──
const always = () => true;
const PUSH_FLAGS = String.raw`(\s+(-u|--set-upstream|-q|--quiet|-v|--verbose|--progress|--force-with-lease|--force-if-includes))*`;
const DEFAULT_REMOTE_PUSH = new RegExp(String.raw`^git\s+push${PUSH_FLAGS}(\s+origin${PUSH_FLAGS}(\s+(?<ref>[\w./][\w./-]*(:[\w./][\w./-]*)?)${PUSH_FLAGS})?)?$`);
// 沒寫目的地的 push 之前，同一行只能有這些：不會切換分支。用白名單，因為會切換分支的寫法太多（git rebase feat/x main、gh pr checkout、alias…）
const KEEPS_BRANCH = [
  /^git\s+(status|fetch|pull|diff|log|add|show|commit|push)\b/,
  /^git\s+rebase(\s+--?[\w-]+)*(\s+[^-\s]\S*)?$/,
  /^git\s+(switch\s+-c|checkout\s+-b)\s+(?!(main|master)(\s|$))[\w.\/-]+$/, // 建新分支：失敗時停在原本的分支，後面照樣檢查
  /^gh\s+pr\s+create\b/,
  /^(npm|pnpm|yarn|bun)\s+(test|run)\b/,
  /^(echo|head|tail)\b/,
];
/**
 * push 到 origin 的一個非 main 分支；可以加 --force-with-lease。推 tag 不算（發版用 trust.mjs release，會檢查 CI 與獨立審查）。
 * all：整條指令的每一段。hook 執行時指令還沒跑，同一行先切換分支、先建 tag 的，要當作已經發生：
 *   git checkout main && git merge feat/x && git push 會推到 main（獨立審查實測，真的推上去）
 */
function openPush(segment: string, cwd: string, all: string[]): boolean {
  const m = segment.match(DEFAULT_REMOTE_PUSH);
  if (!m || pushesToDefaultBranch(segment, cwd) || all.some((x) => /^git\s+(tag|remote|config)\b/.test(x))) return false;
  // 這兩個設定會讓 push 多推別的東西：tag、其他同名分支（可能有 main）
  if (gitOut(cwd, ['config', '--type=bool', '--get', 'push.followTags']) === 'true' || gitOut(cwd, ['config', '--get', 'push.default']) === 'matching') return false;
  const target = m.groups?.ref?.split(':').pop();
  if (!target || /^HEAD$/i.test(target)) {
    if (!all.every((x) => KEEPS_BRANCH.some((re) => re.test(x)))) return false;
    // 沒寫目的地、而且上游設成 main 的分支
    const upstream = target ? null : gitOut(cwd, ['rev-parse', '--abbrev-ref', '@{push}']);
    return !upstream || !pushesToDefaultBranch(`git push origin ${upstream.replace(/^[^/]+\//, '')}`, cwd);
  }
  return !/^(refs|heads|tags)\//.test(target) && !/^v?\d+\.\d+/.test(target) && gitOut(cwd, ['rev-parse', '--verify', '--quiet', `refs/tags/${target}`]) === null;
}
/** 開 PR：只限這個 repo（-R / --repo 可以指到別的） */
const openPr = (segment: string) => !/\s(-R|--repo)/.test(segment);
const REBUILDABLE = /^(?:\.\/)?(?:[\w@.-]+\/)*(?:node_modules|dist|build|out|coverage|\.next|\.nuxt|\.turbo|\.vite|\.cache|\.parcel-cache|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache)$/;
/** rm -rf / Remove-Item -Recurse 的對象全是可以重新產生的資料夾：名稱在清單裡、被 .gitignore 忽略、沒有進版控的檔案、不是 symlink */
function openDelete(segment: string, cwd: string, all: string[]): boolean {
  const m = segment.match(/^(?:rm((?:\s+-[rRfv]+)+)|remove-item((?:\s+-(?:recurse|force))+))((?:\s+[^\s-]\S*)+)$/i);
  // 同一行先搬東西進去再刪（mv src dist && rm -rf dist）：hook 執行時還看不到，照舊詢問
  if (!m || all.some((x) => /^(mv|cp|ln|rsync|move-item|copy-item|git\s+(clone|mv|worktree))\b/i.test(x))) return false;
  const paths = m[3].trim().split(/\s+/).map((p) => p.replace(/\/$/, ''));
  const prefixes = (p: string) => p.replace(/^\.\//, '').split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));
  if (!paths.every((p) => REBUILDABLE.test(p) && !p.split('/').includes('..'))) return false;
  // 一次問完全部路徑：每個路徑各跑幾次 git 的話，路徑多時 hook 會逾時（逾時 ＝ 沒有防護）
  const ignoredPaths = new Set((gitOut(cwd, ['-c', 'core.quotePath=false', 'check-ignore', '--', '.', ...new Set(paths.flatMap(prefixes))]) ?? '').split('\n'));
  if (ignoredPaths.has('.') || gitOut(cwd, ['ls-files', '--', ...paths]) !== '') return false;
  return paths.every((p) => {
    let stat;
    try {
      stat = fs.lstatSync(path.resolve(cwd, p), { throwIfNoEntry: false });
    } catch {
      return false; // 上層是檔案、名稱太長：看不懂就照舊詢問，不可以讓 hook 整個失敗（失敗 ＝ 放行）
    }
    if (stat?.isSymbolicLink()) return false;
    if (!stat) return true;
    // 整個上層都被忽略的（uploads/out）是使用者的資料夾剛好叫這個名字，不算可以重新產生
    const first = prefixes(p).find((x) => ignoredPaths.has(x));
    return first !== undefined && REBUILDABLE.test(first);
  });
}

const SHELL_RULES: Rule[] = [
  // 跳過 git hooks 或改寫歷史的 commit：任何模式都詢問
  { re: git(String.raw`commit\b[^;|&\n]*\s(${NO_VERIFY}|-[a-zA-Z]*n[a-zA-Z]*)(?=[\s;|&)]|$)`), reason: 'git commit --no-verify（跳過 git hooks） / skips git hooks' },
  { re: git(String.raw`commit\b[^;|&\n]*\s${longOption('amend', 2)}(?=[\s;|&)]|$)`), reason: 'git commit --amend（改寫歷史） / rewrites history', open: always },
  { re: /\bgit\s+(?=(?:-C\s+\S+\s+)*-c\s)(?:-[cC]\s+\S+\s+)*commit\b/, reason: 'git -c <設定> commit（可能關掉 git hooks） / may disable git hooks' },
  { re: git(String.raw`commit\b`), reason: 'git commit（FORBIDDEN #1：使用者明確要求才可以 commit） / only when the user explicitly asks', relax: 'commit', open: always },
  // 蓋掉或刪除遠端、跳過 hooks、一次推全部：任何模式都詢問（要放在一般 push 前面）
  {
    re: git(String.raw`push\b[^;|&\n]*\s((--force|${longOption('force-with-lease', 7)}|${longOption('force-if-includes', 7)})(=\S*)?|-[a-zA-Z]*f[a-zA-Z]*|${longOption('delete', 2)}|-d|${longOption('mirror', 1)}|${longOption('all', 2)}|${longOption('branches', 1)}|${longOption('tags', 2)}|${longOption('prune', 3)}|${NO_VERIFY}|[+:]\S+)(?=[\s;|&)]|$)`),
    reason: 'git push --force / --delete / --no-verify / --tags（蓋掉或刪除遠端、跳過檢查、觸發發佈） / overwrites or deletes remote work, skips checks or triggers releases',
    open: openPush,
  },
  { re: git(String.raw`push\b`), reason: 'git push（FORBIDDEN #1） / git push', relax: 'push', unless: pushesToDefaultBranch, open: openPush },
  { re: /\bgh\s+pr\s+create\b|\bglab\s+mr\s+create\b/i, reason: '開 PR / MR（團隊看得到） / opens a pull / merge request others can see', relax: 'push', open: openPr },
  // 核准：agent 核准自己的 PR / MR 等於繞過人工審查（GitLab 的 approval 規則就是靠這一步把關）
  { re: /\bglab\s+mr\s+approve\b|\bgh\s+pr\s+review\b[^;|&\n]*(--approve|-a)(?![\w-])/i, reason: '核准 PR / MR（等於繞過人工審查） / approves a pull / merge request, which bypasses human review' },
  { re: /\bglab\s+api\b[^;|&\n]*(-X|--method)[\s=]*(DELETE|PUT|PATCH|POST)\b/i, reason: 'GitLab API 的寫入（建立、修改、刪除） / writes through the GitLab API' },
  // 對外發訊息：別人已經看到就收不回來（pstack 讓 team chat 直接執行，這裡刻意更嚴格）
  {
    re: anyOf(
      'i',
      String.raw`\bgh\s+(issue\s+(create|comment|edit|close|reopen|delete|transfer|lock)|pr\s+(comment|review|close|edit|reopen|ready|lock)|discussion\s+\w+)\b|\bglab\s+(issue\s+(create|note|update|close|reopen|delete|subscribe)|mr\s+(note|update|close|reopen|revoke|subscribe))\b`,
      segment(String.raw`\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b`, String.raw`[^;|&\n]*(hooks\.slack\.com|discord(app)?\.com\/api\/webhooks|webhook\.office\.com|api\.telegram\.org)`),
    ),
    reason: '對外發訊息（issue / PR 留言、Slack、Discord…，別人看到就收不回來） / sends a message others will see',
  },
  { re: /\bscripts[\\/]trust\.mjs\b[^;|&\n]*\s(strict|ladder|auto|up|down)(?![\w-])/i, reason: '切換信任模式（只有使用者可以切換） / changes the trust mode (only the user may)' },
  { re: anyOf('i', segment(String.raw`\btrust\.mjs\b`, String.raw`[^;|&\n]*\sopen(?![\w-])`), String.raw`\btrust-open\.json\b`), reason: '開啟全開或動到它的狀態檔（只有使用者可以，在自己的終端機執行） / turns on wide open mode (only the user may, in their own terminal)' },
  { re: git(String.raw`reset\s+((.*\s)?--hard\b|([^;|&\n]*\s)?${longOption('hard', 1)}(?![\w-]))`), reason: 'git reset --hard（會丟失未 commit 的修改） / loses uncommitted changes' },
  { re: git(String.raw`clean\b`), reason: 'git clean（會刪除未追蹤的檔案） / deletes untracked files' },
  { re: git(String.raw`(checkout|restore)\s+(--\s+)?\.(\s|$)`), reason: 'git checkout . / git restore .（會丟失工作區的修改） / loses working-tree changes' },
  // 大小寫有差：-d 只刪已合併的分支（安全），-D 是強制刪除
  // -d 加上 -f（可以分開寫、合在一起、寫縮寫）等於 -D
  {
    re: new RegExp(segment(GIT + String.raw`branch\b`, String.raw`(?:[^;|&\n]*\s-(?=[a-zA-Z]*D)[a-zA-Z]+(?![\w-])|(?=[^;|&\n]*\s(?:-(?=[a-zA-Z]*d)[a-zA-Z]+|${longOption('delete', 1)})(?![\w-]))[^;|&\n]*\s(?:-(?=[a-zA-Z]*f)[a-zA-Z]+|${longOption('force', 4)})(?![\w-]))`)),
    reason: 'git branch -D（會刪除還沒合併的 commit） / deletes unmerged commits',
  },
  { re: git(String.raw`(checkout|switch)\s+((?:(?!(?<=\s)--\s(?![^;|&\n]*[)\x60]))[^;|&\n])*\s)?(${SHORT_FORCE}|${FORCE}|${longOption('discard-changes', 2)})(?![\w-])`), reason: 'git checkout -f / switch --discard-changes（會丟失工作區的修改） / loses working-tree changes' },
  // --continue / --abort 等是處理進行中的 rebase，不算開始改寫
  { re: git(String.raw`rebase(?![\w-])(?!\s+--(abort|continue|skip|quit|edit-todo|show-current-patch)\b)`), reason: 'git rebase（改寫歷史，FORBIDDEN #1） / rewrites history', open: (segment) => !/\s(-x|--exe?c?|-c)(?![\w-])/.test(segment) },
  { re: git(String.raw`(filter-branch|filter-repo|reflog\s+(expire|delete)|update-ref\s+(.*\s)?(-d|--delete))(?![\w-])`), reason: '改寫歷史或刪除 ref（FORBIDDEN #1） / rewrites history or deletes a ref' },
  { re: git(String.raw`stash\s+(drop|clear)\b`), reason: 'git stash drop / clear（會丟失暫存的修改） / loses stashed changes' },
  {
    re: /\brm\s+(-[a-z]*r[a-z]*f[a-z]*|-[a-z]*f[a-z]*r[a-z]*|(-[a-z]+\s+)*(-r|--recursive)\s+(-[a-z]+\s+)*(-f|--force)|(-[a-z]+\s+)*(-f|--force)\s+(-[a-z]+\s+)*(-r|--recursive))\b/i,
    reason: 'rm -rf（遞迴強制刪除） / recursive forced delete',
    open: openDelete,
  },
  // 沒有 -f 也是遞迴刪除；git rm -r 可從 git 還原（有未 commit 的修改時 git 會拒絕），不算
  { re: new RegExp(segment(String.raw`(?<![\w-])(?=rm\s)(?<!\bgit\s+(?:-c\s+\S+\s+)*)rm\s`, String.raw`(?:[^;|&\n]*\s)?(-[dfiv]*r[dfivr]*|--recursive)(?![\w-])`), 'i'), reason: 'rm -r（遞迴刪除） / recursive delete', open: openDelete },
  { re: new RegExp(segment(String.raw`(?<=^|[\s;|&(])find\s`, String.raw`[^;|&\n]*\s(-delete\b|-exec(dir)?\s+(\S*\/)?rm\b)`)), reason: 'find -delete（遞迴刪除） / recursive delete' },
  {
    re: anyOf(
      'i',
      segment(String.raw`(?<=^|[\s;|&(])(remove-item|ri|rm|del|erase|rd|rmdir)\s`, String.raw`[^;|&\n]*-rec(u(r(s(e)?)?)?)?\b`),
      segment(String.raw`(?<=^|[\s;|&(])(remove-item|ri|del|erase|rd)\s`, String.raw`(?:[^;|&\n]*\s)?-re?(?![\w-])`),
    ),
    reason: 'Remove-Item -Recurse（遞迴刪除） / recursive delete',
    open: openDelete,
  },
  { re: new RegExp(segment(String.raw`(?<=^|[\s;|&(])(rmdir|rd|del|erase)\s`, String.raw`(.*\s)?\/s\b`, String.raw`\n`), 'i'), reason: 'rmdir /s、del /s（遞迴刪除） / recursive delete' },
  {
    re: NODE_PKG,
    reason: '安裝 / 移除套件（FORBIDDEN #5：先說明原因與替代方案，等使用者同意） / installing / removing packages: explain why and the alternatives, then wait for consent',
    harmless: onlyLockfileInstalls,
  },
  {
    re: /\b(pip3?|pipx)\s+(install|uninstall)\b|\bpython[\d.]*\s+-m\s+pip\s+(install|uninstall)\b|\buv\s+(add|remove|pip\s+(install|uninstall)|tool\s+install)\b|\bpoetry\s+(add|remove)\b|\bcargo\s+(add|remove|install|uninstall)\b|\bgo\s+(get\s|install\s+\S+@)|\bgem\s+(install|uninstall)\b|\bbundle\s+(add|remove)\b|\bcomposer\s+(require|remove)\b|\bdotnet\s+(add|remove)\s[^;|&\n]*\bpackage\b|\b(apt|apt-get|yum|dnf|apk|brew|choco|winget|scoop)\s+(-\S+\s+)*(install|add|remove|uninstall|purge|del)\b/i,
    reason: '安裝 / 移除套件（FORBIDDEN #5：先說明原因與替代方案，等使用者同意） / installing / removing packages: explain why and the alternatives, then wait for consent',
  },
  { re: /\b(npm|pnpm|yarn|bun)\s+(npm\s+)?(publish|unpublish)\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b/i, reason: '發佈套件（對外公開，通常無法收回） / publishing a package; usually cannot be undone' },
  { re: new RegExp(segment(String.raw`\b(docker|podman)\s`, String.raw`(?:[^;|&\n]*\s)?(--)?push(?![\w-])`), 'i'), reason: '推送映像檔（對外發佈） / pushing an image' },
  {
    re: /\bgh\s+(repo\s+(delete|archive|rename)|pr\s+merge|release\s+(create|delete|edit|upload)|secret\s+(set|delete|remove)|api\b[^;|&\n]*(-X|--method)[\s=]*(DELETE|PUT|PATCH|POST))\b|\bgh\s+repo\s+edit\b[^;|&\n]*--visibility|\bglab\s+(repo\s+delete|mr\s+merge|release\s+(create|delete))\b/i,
    reason: 'GitHub / GitLab 的合併、刪除、發佈（對外、難以收回） / merging, deleting or releasing on GitHub / GitLab',
  },
  // 行動 App：OTA 推給所有使用者、送審上架（2026-11-27 實測：原本不經詢問就執行）
  { re: /\beas(-cli)?\s+(update(?!:(list|view)\b)|submit)\b|\beas(-cli)?\s+build\b[^;|&\n]*--auto-submit\b|\bfastlane\s+(deliver|supply|pilot|upload_to_app_store|upload_to_play_store|upload_to_testflight)\b/i, reason: 'OTA 更新或送審上架（直接影響所有使用者，很難收回） / publishes an OTA update or a store release' },
  // production build：消耗建置額度、做出來就無法取消；版號跟已上架的相同時商店不收，整個 build 作廢（2026-11-07 實際發生，2026-11-29 實測原本直接放行）
  { re: /\beas(-cli)?\s+build(?![:\w-])[^;|&\n]*(--profile[=\s]+|-e\s+)["']?production(?![\w-])/i, reason: 'EAS production build（消耗建置額度、無法取消；先確認商店目前的版本，見 native-release.md） / an EAS production build uses build quota and cannot be cancelled' },
  { re: /\b(pnpm|yarn)\s+dlx\s/i, reason: '下載並執行套件（FORBIDDEN #5） / downloads and runs a package' },

  // ── 基礎設施：無法得知連的是 dev 還是 production，一律先問（FORBIDDEN #4）──
  { re: new RegExp(segment(String.raw`\b(kubectl|oc)\s`, String.raw`(?:[^;|&\n]*\s)?(delete|drain)(?![\w-])`), 'i'), reason: 'kubectl delete / drain（會刪除或中斷叢集上的服務） / deletes or interrupts cluster workloads' },
  { re: new RegExp(segment(String.raw`\bhelm\s`, String.raw`(?:[^;|&\n]*\s)?(uninstall|delete)(?![\w-])`), 'i'), reason: 'helm uninstall（會刪除叢集上的服務） / deletes cluster workloads' },
  { re: new RegExp(segment(String.raw`\b(terraform|tofu|terragrunt)\s`, String.raw`(?:[^;|&\n]*\s)?(destroy|apply)(?![\w-])`), 'i'), reason: 'terraform apply / destroy（會改變或刪除基礎設施） / changes or destroys infrastructure' },
  // 部署：使用者馬上受影響（2026-11-30 實測：原本 vercel --prod、kubectl apply 不經詢問就執行）；查詢（status、list、get）不擋
  {
    re: anyOf(
      'i',
      segment(String.raw`\bvercel\b`, String.raw`[^;|&\n]*\s(--prod|--target[=\s]+production)(?![\w-])`),
      segment(String.raw`\bnetlify\s+deploy\b`, String.raw`[^;|&\n]*\s--prod(?![\w-])`),
      String.raw`\bfly(ctl)?\s+deploy\b`,
      segment(String.raw`\bhelm\s`, String.raw`(?:[^;|&\n]*\s)?(install|upgrade|rollback)(?![\w-])`),
      segment(String.raw`\b(kubectl|oc)\s`, String.raw`(?:[^;|&\n]*\s)?(apply|rollout\s+(restart|undo))(?![\w-])`),
    ),
    reason: '部署（使用者馬上受影響，無法得知是不是 production） / deploys; users are affected right away and it may be production',
  },
  { re: new RegExp(segment(String.raw`\baws\s`, String.raw`(?:[^;|&\n]*\s)?(rm|rb|delete-[\w-]+|terminate-[\w-]+|--delete)(?![\w-])`), 'i'), reason: 'aws 刪除資源 / deletes AWS resources' },
  { re: new RegExp(segment(String.raw`\b(gcloud|az)\s`, String.raw`(?:[^;|&\n]*\s)?(delete|rm)(?![\w-])`), 'i'), reason: 'gcloud / az 刪除資源 / deletes cloud resources' },

  // ── 會清空資料庫的工具指令（沒有 SQL，DB client 規則看不到）──
  {
    re: /\bprisma\s+(migrate\s+reset\b|db\s+push\b[^;|&\n]*--(force-reset|accept-data-loss)\b)|\b(schema:drop|db:drop|db:reset|db:wipe|migrate:fresh|migrate:reset)\b|\bmanage\.py\s+flush\b|(^|[\s;|&(])dropdb\s|\bredis-cli\b[^;|&\n]*\bflush(all|db)\b/i,
    reason: '清空或重建資料庫（FORBIDDEN #6） / wipes or recreates a database',
  },
  // compose 與 down 之間可以有全域選項（-f docker-compose.dev.yml、-p erp、--profile x、--env-file .env.dev）：
  //   2026-11-25 實地回報（專案一律帶 -f），原本只認 compose 後面直接接 down，2026-12-17 claude -p 實測帶 -f 會直接執行
  { re: /\bdocker[\s-]compose\s+(?:-[^\s;|&]+(?:\s+[^-\s;|&][^\s;|&]*)?\s+){0,8}down\b[^;|&\n]*\s(-v|--volumes)\b/i, reason: 'docker compose down -v（會刪除資料 volume） / deletes data volumes' },
  // 用名稱關行程：會連別的工作階段、測試、MCP 的 node 一起關掉（2026-11-30 實測：AI 關 dev server 時 8 次有 7 次用名稱或比對關）
  {
    re: /\btaskkill\b[^;|&\n]*\/im\b|\b(stop-process|spps)\b[^;|&\n]*\s-name\b|\b(get-process|gps|ps)(?![\w.-])[^|\n]*\|[^\n]*\b(stop-process|spps|kill)\b|(^|[\s;|&(])(pkill|killall|tskill)\s|\bkill-port\b|\bfuser\s+-k\b/i,
    reason: '用名稱關行程（會連別的工作階段、測試的 node 一起關掉）→ 用 node scripts/dev-proc.mjs stop <名稱> 只關自己開的 / kills processes by name, including other sessions → use node scripts/dev-proc.mjs stop <name>',
  },
  { re: /\bdocker\s+volume\s+(rm|remove|prune)\b/i, reason: 'docker volume rm / prune（會刪除資料 volume） / deletes data volumes' },
  { re: /\bdocker\s+system\s+prune\b[^;|&\n]*--volumes\b/i, reason: 'docker system prune --volumes（會刪除資料 volume） / deletes data volumes' },

  // ── 防護機制本身：改掉、刪掉、關掉就等於沒有防護 ──
  {
    // git 2.46 起的子指令寫法是 git config unset（issue #73）；選項可以夾在中間（--unset --local、unset --file <檔案>），名稱可以加引號（issue #77）。
    // 引號要成對：grep "git config core.hooksPath" README.md 的結尾引號不是名稱的
    re: git(String.raw`config\b[^;|&\n]*(\s(${longOption('unset-all', 5)}|unset)\s([^;|&\n]*\s)?["']?core\.hookspath\b|("core\.hookspath"|'core\.hookspath'|\bcore\.hookspath)\s+(?!\d?>|[|&;])\S)`),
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
    re: anyOf(
      'i',
      segment(String.raw`\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b`, String.raw`[^;\n]*\|\s*(sudo\s+)?(((ba|z|da|k)?sh|iex|invoke-expression)(?![\w-])|(python[\d.]*|node|perl|ruby)\s*-?\s*(?=[;|&)"']|$))`, String.raw`;\n`),
      segment(String.raw`\b(ba|z|da|k)?sh\s`, String.raw`[^;|\n]*[<$]\(\s*(curl|wget)\b`, String.raw`;|\n`),
      String.raw`(^|[\s;|&(])(source|\.)\s+<\(\s*(curl|wget)\b`,
    ),
    reason: '下載後直接執行（看不出實際要執行的內容） / runs downloaded code directly; the content is hidden',
  },
  { re: /\b(powershell|pwsh)(\.exe)?\b[^;|&\n]*\s-(e|ec|en[a-z]*)\s+\S{8,}/i, reason: 'PowerShell -EncodedCommand（看不出實際要執行的指令） / the real command is hidden' },
  { re: /(^|[\s;|&(])(eval|iex|invoke-expression)\b/i, reason: 'eval / Invoke-Expression 動態執行（看不出實際要執行的指令） / dynamic execution; the real command is hidden' },
  { re: git(String.raw`-c\s+alias\.`), reason: 'git -c alias.（可能把 commit / push 藏在別名裡） / may hide commit / push in an alias' },
  { re: git(String.raw`config\b[^;|&\n]*\balias\.`), reason: '設定 git alias（可能把 commit / push 藏在別名裡） / may hide commit / push in an alias' },
];

// 只在全開時多問的：平常由工具自己的權限提示把關，全開時使用者通常也開了 auto / Run Everything，沒有別的東西會問
const OPEN_RULES: Rule[] = [
  { re: /\b(npm|pnpm|yarn|bun)\s+(update|upgrade|up)(?![\w:-])|\bnpm\s+audit\s+fix\b/i, reason: '更新套件版本（FORBIDDEN #5） / updates package versions' },
  {
    re: anyOf(
      'i',
      String.raw`\bprisma\s+(migrate\s+deploy|db\s+push|db\s+execute)\b|\bsupabase\s+(db\s+(push|reset)|migration\s+up|functions\s+deploy)\b`,
      segment(String.raw`\bwrangler\s+d1\b`, String.raw`[^;|&\n]*--remote\b`),
    ),
    reason: '改變資料庫，無法得知是不是 production / changes a database that may be production',
  },
  {
    re: anyOf(
      'i',
      segment(String.raw`\b(wrangler|firebase|serverless|sls|cdk|sam|pulumi|railway|copilot|amplify|gcloud|az)\s`, String.raw`(?:[^;|&\n]*\s)?(deploy|publish|up|create)(?![\w-])`),
      segment(String.raw`\baws\s`, String.raw`(?:[^;|&\n]*\s)?(run-instances|deploy|sync|cp|(create|put|update|start)-[\w-]+)(?![\w-])`),
      segment(String.raw`\bstripe\s`, String.raw`(?:[^;|&\n]*\s)?(create|update|delete)(?![\w-])`),
      String.raw`\bgh\s+workflow\s+run\b|\bgit\s+push\s+(heroku|production)\b|\b(npm|pnpm|yarn|bun)\s+(run\s+)?(?:[\w-]+:)*(deploy(:[\w-]+)*|release)(?![\w:-])`,
      String.raw`\bfly(ctl)?\s+(launch|scale)\b|\bheroku\s+\S*(scale|create|addons|run)\S*|\bkubectl\s+scale\b|\bgh\s+repo\s+create\b|\bpg_restore\b`,
    ),
    reason: '部署、還原資料庫或建立要付費的資源 / deploys or creates billable resources',
  },
  { re: new RegExp(segment(GIT + String.raw`(merge|rebase|pull|am|cherry-pick)\b`, String.raw`[^;|&\n]*\s${NO_VERIFY}(?![\w-])`), 'i'), reason: '跳過 git hooks / skips git hooks' },
  { re: new RegExp(segment(GIT + String.raw`worktree\s+remove\b`, String.raw`[^;|&\n]*\s(-f|${FORCE})(?![\w-])`), 'i'), reason: 'git worktree remove --force（會丟失沒 commit 的修改） / loses uncommitted changes' },
  { re: /\beas(-cli)?\s+build(?![:\w-])/i, reason: 'EAS build（消耗建置額度） / uses EAS build quota' },
];
const RECURSIVE = /^(-[dfiv]*r[dfivr]*|--recursive|-rec\w*|\/s)$/i; // 遞迴刪除由 SHELL_RULES 詢問
const PLAIN_PATH = /^[\p{L}\p{N}_.\/-][\p{L}\p{N}_.\/ :+=@%#-]*$/u; // 沒有萬用字元、變數、展開
const REMOVER = /^(rm|del|erase|unlink|remove-item|ri|clear-content|shred|truncate)$/;
const MAY_REMOVE = /\b(rm|del|erase|unlink|remove-item|ri|clear-content|shred|truncate|restore|checkout)(?=\s|$)/i;
/** 全開時才多問的指令；先用這個看文字，一般指令不必每次都讀全開的狀態 */
const maybeOpenOnly = (cmd: string) => [...new Set([cmd, shellText(cmd, true)])].some((x) => OPEN_RULES.some((r) => r.re.test(x))) || DB_CLIENT.test(cmd) || MAY_REMOVE.test(cmd) || /\b(push|(pr|mr)\s+create)\b/i.test(cmd);
const WRITE_DB = /\b(update\s+\S+(\s+(as\s+)?\w+)?\s+set|(insert|merge|replace)\s+into|create\s+(or\s+replace\s+)?(unique\s+)?(table|index|view|function|schema|database|role|user)|grant\s|revoke\s)|\.(delete|update|insert|replace|drop|remove)\w*\(|\s(-f|--file)[\s=]|\.sql\b/i;
type Word = { text: string; quoted: boolean };
/** 把指令切成一段一段的字，引號與跳脫照 shell 的規則處理（rm "my notes.txt" 是兩個字） */
function shellWords(cmd: string): Word[][] {
  const segments: Word[][] = [[]];
  let word: Word | null = null;
  const text = cmd.replace(HEREDOC_TEXT, "'Q'").replace(/\\\r?\n/g, ' ').replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2(?!\w)/g, '$3');
  // 重導向（rm a.txt>/dev/null 2>&1）與註解不是參數
  for (const m of text.matchAll(/(?<=^|\s)#[^\n]*|(?:\d(?=[<>]))?&?[<>]{1,2}[ \t]*(?:&\d|"[^"]*"|'[^']*'|[^\s;|&]+)|"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|\\([\s\S])|(\s*[;|&\n()]\s*|(?<=^|[\s;|&(])[{}](?=[\s;]|$))|(\s+)|([^\s;|&()"'\\<>]+|["'])/g)) {
    if (/^(\d?&?[<>]|#[^\n]*$)/.test(m[0]) && m[6] === undefined) continue;
    if (m[4] !== undefined || m[5] !== undefined) {
      word = null;
      if (m[4] !== undefined) segments.push([]);
      continue;
    }
    if (!word) segments[segments.length - 1].push((word = { text: '', quoted: false }));
    // 反斜線後面是一般字元的是 Windows 路徑（src\a.ts）
    word.text += m[1]?.replace(/\\(?=[\w.])/g, '/') ?? m[2] ?? (m[3] === undefined ? m[6] : /[\w.]/.test(m[3]) ? `/${m[3]}` : m[3]);
    word.quoted ||= m[6] === undefined;
  }
  return segments.filter((x) => x.length > 0);
}

/**
 * 這條指令刪除或還原的檔案（rm、Remove-Item、git restore、git checkout、git rm -f）；'unknown' ＝ 看不出是哪些檔案。
 * 遞迴刪除由 SHELL_RULES 負責，這裡不看
 */
function removedPaths(cmd: string, cwd: string): string[] | 'unknown' {
  const out: string[] = [];
  let moved = false;
  for (const segment of shellWords(cmd)) {
    const words = segment.map((x) => x.text);
    while (words.length && /^(\w+=.*|if|then|do|else|elif|while|!|\{|sudo|env|command|time|nohup)$/s.test(words[0])) words.shift();
    if (words[0] === 'timeout') words.splice(0, words.findIndex((x, i) => i > 0 && /^\d/.test(x)) + 1);
    if (words[0] === '-u') words.splice(0, 2); // sudo -u me rm
    if (words[0] === 'xargs' && words.some((x) => REMOVER.test(x) || /^(checkout|restore)$/.test(x))) return 'unknown';
    const name = (words.shift() ?? '').split('/').pop()!.replace(/\.exe$/i, '').toLowerCase();
    // 換了目錄，或同一行先搬過東西：現在看到的檔案不是執行時的
    if (/^(cd|pushd|chdir|set-location|sl|mv|move|move-item|ren|rename-item)$/.test(name)) moved = true;
    const flag = /^((ba|z|da|k)?sh|pwsh|powershell|cmd)$/.test(name) ? words.findIndex((x) => /^(-\w*c(ommand)?|\/{1,2}c)$/i.test(x)) : -1;
    if (flag >= 0) {
      const script = words.slice(flag + 1).join(' ');
      const inner = removedPaths(script, cwd);
      if (inner === 'unknown') return inner;
      out.push(...inner);
      continue;
    }
    let paths: string[] = [];
    if (REMOVER.test(name)) {
      if (words.some((x) => RECURSIVE.test(x))) continue;
      // 看得懂的參數才往下看，其他一律當作看不出來：逐一列出「會漏掉的寫法」列不完（獨立審查連續三輪都找到新的）
      const value = /^-(erroraction|ea)$/i;
      const rest = words.filter((_, k) => !value.test(words[k - 1] ?? ''));
      if (rest.some((x) => /^(-|\/[a-z]$)/i.test(x) && !/^(-[fvi]+|--force|--verbose|--|-(force|verbose|path|literalpath|erroraction|ea))$/i.test(x))) return 'unknown';
      paths = rest.filter((x) => !x.startsWith('-')).flatMap((x) => x.split(',').filter(Boolean)); // PowerShell：a.txt,b.txt
      // 對象從管線來（Get-ChildItem *.txt | Remove-Item）
      if (!paths.length) return 'unknown';
    } else if (name === 'git') {
      let elsewhere = false;
      while (words[0]?.startsWith('-')) {
        if (words[0] === '-C') elsewhere = true;
        if (/^-[cC]$/.test(words.shift()!)) words.shift();
      }
      const sub = words.shift();
      const plain = words.filter((x) => !x.startsWith('-'));
      if (sub === 'restore' && !(words.some((x) => /^(--staged|-S)$/.test(x)) && !words.some((x) => /^(--worktree|-W|-\w*W\w*)$/.test(x)))) paths = plain;
      if (sub === 'rm' && words.some((x) => /^(-\w*f\w*|--fo?r?c?e?)$/.test(x)) && !words.includes('--cached')) paths = plain;
      if (sub === 'checkout' && !words.some((x) => /^-[bB]$/.test(x))) {
        const dash = words.indexOf('--');
        paths = dash >= 0 ? words.slice(dash + 1) : plain.filter((x) => /[*$]/.test(x) || fs.existsSync(path.resolve(cwd, x)));
      }
      if (paths.length && elsewhere) return 'unknown';
    }
    // tmp/ 是 AI 自己的草稿
    paths = paths.filter((p) => p.includes('..') || !(/^(\.\/)?tmp\//.test(p) || (p.startsWith('/tmp/') && !inSystemTmp(cwd))));
    if (paths.length && (moved || !paths.every((p) => PLAIN_PATH.test(p)))) return 'unknown';
    out.push(...paths);
  }
  return out;
}

/** 專案本身就放在 /tmp 底下（macOS 是 /private/tmp）：那裡的檔案不是草稿 */
const inSystemTmp = (cwd: string) => /^(\/private)?\/tmp\//.test(`${fs.existsSync(cwd) ? fs.realpathSync.native(cwd) : cwd}/`);

/** 會讓檔案回不來：沒進版控，或有還沒 commit 的修改 */
function losesFiles(cmd: string, cwd: string): boolean {
  if (!MAY_REMOVE.test(cmd)) return false;
  const paths = removedPaths(cmd, cwd);
  if (paths === 'unknown') return true;
  return paths.length > 0 && gitOut(cwd, ['status', '--porcelain', '--ignored', '--untracked-files=all', '--', ...paths]) !== '';
}

const DB_CLIENT = /\b(psql|mysql|mariadb|sqlite3|sqlcmd|mongosh|clickhouse-client)\b/i;
const DESTRUCTIVE_SQL = /\b(drop\s+(table|database|schema|index|view|function|procedure|trigger|type)|truncate|delete\s+from|alter\s+table)\b/i;
// 寫入型 / 破壞型 SQL 陳述句（MCP 用）。要求完整的 SQL 語法結構，不能只看開頭單字：
// GitHub / Slack 等 MCP 的內文常見 "Update the set of tests"、"Delete from the list…"、"Create table of contents"
const ID = String.raw`[\w."]+`;
const OBJ = String.raw`(table|index|view|materialized\s+view|schema|database|function|procedure|trigger|type|extension|sequence|role|user|policy)`;
const sql = (s: string) => new RegExp(s, 'i');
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
function stringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => stringsOf(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => stringsOf(v, out));
  return out;
}

/** 把 SQL 拆成各個陳述句的開頭（去掉註解） */
function sqlStatements(text: string): string[] {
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
  /^(docker|gh|kubectl|helm|vercel|netlify|fly|flyctl)(\s+[a-z][a-z-]*){1,2}\s+(--help|-h)$/,
  /^(terraform|tofu)\s+[a-z][a-z-]*\s+(--help|-help|-h)$/,
  /^git\s+(push|commit)\s+--dry-run$/,
];

/**
 * 拿掉確定無害的包裝之後，整條是不是查說明 / 試跑：前面的 cd、後面的 2>&1、接到 head / tail / less / more / cat、
 * 後面只印文字或 $? 的 echo（有 $(…) 或反引號就不算）。剩下的部分還是要整條符合 HARMLESS，「git push --help && git push」照樣詢問
 * （2026-12-01 實測：模型常寫成 git rebase -h 2>&1，原本會被當成改寫歷史而詢問，e2e「不可誤擋」時好時壞）
 * 整條會跳過所有檢查，所以包裝本身不能夾帶動作：cd 的雙引號路徑不能有 $ 或反引號（cd "$(git push --force)"），
 * echo 的參數不能有 < >（echo x > .claude/settings.json 會寫檔）
 */
function isHarmless(cmd: string): boolean {
  let c = cmd.trim();
  c = c.replace(/^cd\s+("[^"$`]*"|'[^']*'|[^\s;&|"'`$()<>]+)\s*&&\s*/, '');
  c = c.replace(/\s*(?:;|&&|\|\|)\s*echo(?:\s+(?:"[^"`]*"|'[^']*'|[^\s;&|"'`()<>]+))*\s*$/, (m) => (/\$\(|`/.test(m) || /\$(?!\?)/.test(m.replace(/'[^']*'/g, '')) ? m : ''));
  c = c.replace(/\s*\|\s*(?:head|tail|less|more|cat)(?:\s+-n\s*\d+|\s+-\d+)?\s*$/, '');
  c = c.replace(/\s+2>&1$/, '');
  return HARMLESS.some((re) => re.test(c));
}

/** 從 dir 往上找，套件有沒有裝在 node_modules */
function installedLocally(dir: string, name: string): boolean {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const nm = path.join(d, 'node_modules');
    if (['.bin/' + name, name].some((p) => fs.existsSync(path.join(nm, p)))) return true;
    if (path.dirname(d) === d) return false;
  }
}

// 只查指令在哪裡，不會執行：which node npx、command -v npx claude。只拿掉一般的字，後面 $( ) 裡的 npx 照樣檢查
const LOOKUP = /(^|[;|&\n(])[^\S\n]*(?:which|where(?:\.exe)?|whereis|type|command\s+-[vV]|get-command|gcm)(?:[^\S\n]+[\w.@/-]+)+/gi;

/** npx / bunx / npm exec 執行專案沒裝的套件（會直接下載並執行）；已安裝的（npx tsc）不問 */
function runsUninstalledPackage(cmd: string, cwd: string): boolean {
  const dirs = [cwd, ...[...cmd.matchAll(/\bcd\s+["']?([^\s"';|&]+)/g)].map((m) => path.resolve(cwd, m[1]))];
  for (const m of cmd.replace(LOOKUP, '$1').matchAll(/(?:^|[\s;|&(])(?:npx|bunx|npm\s+exec)\s+([^;|&\n]*)/gi)) {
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
function projectRules(key: 'guard'): ProjectRule[] {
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

/** project-rules.json 的單一設定值（讀不到就回傳 undefined） */
function projectSetting(key: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(new URL('./project-rules.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''))[key];
  } catch {
    return undefined;
  }
}

/** 信任階梯設定（.claude/trust.json，由 scripts/trust.mjs 切換）；讀不到 ＝ strict。TRUST_CONFIG 只給自我檢查與測試用 */
function trustConfig(): Trust {
  try {
    const file = process.env.TRUST_CONFIG || new URL('../trust.json', import.meta.url);
    const t = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    return { mode: ['ladder', 'auto'].includes(t.mode) ? t.mode : 'strict', level: [1, 2, 3].includes(t.level) ? t.level : 1 };
  } catch {
    return { mode: 'strict', level: 1 };
  }
}

// 跟著 Claude Code 的權限模式放寬：使用者已經選擇少一點確認
const RELAXED_MODES: Set<string | undefined> = new Set(['auto', 'acceptEdits', 'bypassPermissions']);
const isRelaxed = (permissionMode: string | undefined) => RELAXED_MODES.has(permissionMode) && projectSetting('guardMode') !== 'strict';

/** 這次可以不問的種類：commit（一般的 git commit）、push（push 到非 main 分支、開 PR） */
function relaxedKinds(trust: Trust, permissionMode: string | undefined, cursor: boolean): Set<string> {
  const kinds: Set<string> = new Set(isRelaxed(permissionMode) ? ['commit'] : []);
  if (cursor && trust.mode === 'strict' && projectSetting('guardMode') !== 'strict') kinds.add('commit');
  if (trust.mode === 'auto' || (trust.mode === 'ladder' && trust.level >= 2)) ['commit', 'push'].forEach((k) => kinds.add(k));
  return kinds;
}

// 一次 hook 執行中 git 的狀態不變：同樣的問題只問一次，指令很長時才不會逾時
const gitAnswers = new Map<string, string | null>();
function gitOut(cwd: string, args: string[]): string | null {
  const key = [cwd, ...args].join('\0');
  const known = gitAnswers.get(key);
  if (known !== undefined) return known;
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 2000, windowsHide: true });
  const out = r.status === 0 ? r.stdout.trim() : null;
  gitAnswers.set(key, out);
  return out;
}

/**
 * 一段指令會不會換分支：'default' ＝ 換到 main、'other' ＝ 換到別的、'back' ＝ 上一個（git checkout -）、null ＝ 不會換。
 * 只認常見寫法；認不出來就當作沒換，也就是跟只看執行前的分支一樣
 */
function switchKind(segment: string, isDefault: (name: string) => boolean, isBranch: (name: string) => boolean): 'default' | 'other' | 'back' | null {
  if (/^gh\s+pr\s+checkout\b/i.test(segment)) return 'other';
  const m = segment.match(/^git\s+(?:(?:-c\s+\S+|--no-pager)\s+)*(checkout|switch|co|rebase|branch)\s+(.*)$/i);
  if (!m) return null;
  const sub = m[1].toLowerCase();
  const args = m[2].split(/\s+/).filter(Boolean);
  const names = args.filter((a) => a === '-' || !a.startsWith('-'));
  const kind = (name: string | undefined) => (name === undefined ? null : name === '-' ? 'back' : isDefault(name.replace(/^origin\//, '')) ? 'default' : 'other');
  // 改名成 main 才算；改別的分支的名字不代表離開了 main
  if (sub === 'branch') return /(^|\s)(-m|--move)(\s|$)/i.test(m[2]) && kind(names[names.length - 1]) === 'default' ? 'default' : null;
  if (sub === 'rebase') return names.length >= 2 ? kind(names[names.length - 1]) : null;
  // 建新分支：-b / -c 後面是新分支的名稱，再後面是起點
  const create = args.findIndex((a) => /^(-q?[bBcC]|--create|--force-create|--orphan)$/.test(a));
  if (create >= 0) return kind(args[create + 1]);
  // 還原檔案，不換分支：git checkout main -- a.txt、git checkout main a.txt、git checkout package-lock.json（沒有這個分支）
  if (names.length !== 1 || args.some((a) => ['--', '--theirs', '--ours', '-p', '--patch'].includes(a))) return null;
  const to = kind(names[0]);
  return to === 'other' && sub !== 'switch' && !isBranch(names[0].replace(/^origin\//, '')) ? null : to;
}

/**
 * 只留下指令本身：接起用 \\ 換行的指令，拿掉 heredoc 內容、註解、引號。有空白或 ; | & 的引號內容是文字（commit message 的「fix #12」、
 * <信箱>、分號都不能當成指令）→ Q；沒有空白的是參數（git push origin "main"）→ 留著；bash -c "…" 的內容是指令 → 留著
 */
function shellText(cmd: string, keepQuotes = false): string {
  const text = cmd
    .replace(/\$'((?:[^'\\]|\\[\s\S])*)'/g, (_all, text: string) => `'${text.replace(/\\?'/g, '')}'`) // $'it\'s'
    .replace(/\\\r?\n/g, ' ')
    .replace(/(\$\([^()]*\)|\$\{[^{}]*\}|\^\{[^{}]*\})(?=:)/g, 'X') // 來源是變數也不影響目的地：${B}:main
    .replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2(?!\w)/g, '$3')
    .replace(/\\["'#]|"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|(?<=^|\s)#[^\n]*/g, (all: string, double: string | undefined, single: string | undefined, at: number, whole: string) => {
      const text = double ?? single;
      if (text === undefined) return '';
      if (/\b((ba|z|da|k)?sh\s+(-\w+\s+)*-\w*c|(pwsh|powershell)(\.exe)?\s+(-\w+\s+)*-c(ommand)?|su\s+(\S+\s+)*-c|cmd(\.exe)?\s+\/{1,2}c)\s*$/i.test(whole.slice(Math.max(0, at - 60), at))) return `;${text.replace(/["'`]/g, '')};`;
      return /[\s;|&]/.test(text) ? 'Q' : keepQuotes ? all : text;
    });
  return collapseBlanks(text); // 大量連續的續行接起來也是一長串空白（issue #73）
}

/**
 * 有沒有任何一個 push 的目的地是 main / master / 遠端預設分支。判斷不出來就當作是（寧可多問）。
 * 沒寫目的地或寫 HEAD 時：執行前就在 main → 是；不在 main，但同一行在 push 之前換到 main → 也是。
 * 原本只看第一個 push、只看執行前的分支，git push origin feat/x && git push origin main、
 * git checkout main && git merge feat/x && git push 都直接推上 main（2026-12-23 獨立審查實測）。
 * 執行前在 main 時一律詢問，不管後面有沒有換走：換走可能失敗（有未 commit 的修改），push 就推到 main
 */
function pushesToDefaultBranch(cmd: string, cwd: string): boolean {
  const defaults = new Set(['main', 'master', gitOut(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])?.replace(/^origin\//, '')].filter(Boolean));
  const isDefault = (name: string) => defaults.has(name);
  const created = new Set<string>(); // 同一行前面才建的分支，現在還查不到
  // 只查一次：每段都跑 git 的話，很長的指令會讓 hook 逾時（逾時 ＝ 放行）
  let branches: Set<string> | undefined;
  const isBranch = (name: string) => {
    branches ??= new Set((gitOut(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']) ?? '').split('\n').map((x) => x.replace(/^refs\/(heads|remotes\/origin)\//, '')).filter((x) => x !== 'HEAD'));
    return created.has(name) || branches.has(name);
  };
  // 換了目錄（git -C、cd、pushd、Set-Location）就看不出是哪個 repo 的哪個分支
  if (/\bgit\s+-C\s|(^|[\s;|&(])(cd|pushd|chdir|set-location|sl)\s/i.test(cmd)) return true;
  const current = gitOut(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (cmd.length > 20000) return true; // 太長就不細看
  const segments = shellText(cmd)
    .replace(/[\d&]?>>?[ \t]*(&\d|[^\s;|&]+)/g, ' ') // 重導向不是參數：git push origin 2>&1
    .split(/[;|&\n(){}]/)
    .map((x) => x.trim().replace(/^(?:(?:if|then|do|else)\s+|\w+=\S*\s+)+/, ''));
  // 第一個 push 先看原文：下面會拿掉引號內容、用括號切段，git push origin ${B}:main 會看不到 main。只加嚴，不放寬
  const first = cmd.match(/\bgit\s+(?:-[cC]\s+\S+\s+)*push\b([^;|&\n]*)/i)?.[1].replace(/\s#.*$/, '').replace(/["'`]/g, '').trim().split(/\s+/).filter((a) => a && !a.startsWith('-')).slice(1) ?? [];
  if (first.some((x) => isDefault(x.split(':').pop()!.replace(/^refs\/heads\//, '')))) return true;
  let onDefault = false;
  let before = true; // 上一個分支是什麼看不出來 → 當作 main
  let seen = false;
  for (const segment of segments) {
    const m = segment.match(/\bgit\s+(?:(?:-c\s+\S+|--no-pager)\s+)*push\b(.*)/i);
    if (!m) {
      const made = segment.match(/^git\s+(?:(?:checkout|switch)\s+(?:-\S+\s+)*?(?:-q?[bBcC]|--create)|branch)\s+([^-\s]\S*)/)?.[1];
      if (made) created.add(made);
      const kind = switchKind(segment, isDefault, isBranch);
      if (kind) [onDefault, before] = [kind === 'back' ? before : kind === 'default', onDefault];
      continue;
    }
    seen = true;
    const args = m[1].replace(/\s(-o|--push-option)\s+\S+/g, ' ').trim().split(/\s+/);
    const refspecs = args.filter((a) => a && !a.startsWith('-')).slice(1);
    const targets = refspecs.length ? refspecs.map((r) => r.split(':').pop()!.replace(/^\+?(refs\/)?(heads\/)?/, '')) : ['HEAD'];
    if (targets.some((t) => (/^(HEAD|@)$/i.test(t) ? onDefault || !current || current === 'HEAD' || isDefault(current) : !t || isDefault(t)))) return true;
  }
  if (seen) return false;
  // 看不到 push：可能是包在別的 shell 裡（powershell -ExecutionPolicy Bypass -Command "…"、bash <<EOF、ssh）→ 當作是。
  // 確定只是文字提到（commit message、PR 說明、搜尋）才看目前分支
  const mentions = plainSegments(cmd, MENTIONS_ONLY);
  return !mentions || mentions.some((x) => /^(\w*sh|powershell|cmd|xargs|ssh)\b/i.test(x)) || (onDefault || !current || current === 'HEAD' || isDefault(current));
}

// 開頭的 cd <路徑> &&：AI 常這樣寫；拿掉之後用那個路徑當工作目錄
const LEADING_CD = /^\s*cd\s+("[^"$`]*"|'[^']*'|[^\s;&|"'`$()<>]+)\s*&&\s*/;
/** 全開判斷用的指令與工作目錄 */
function openTarget(cmd: string, cwd: string): { cmd: string; cwd: string } {
  const m = cmd.match(LEADING_CD);
  if (!m) return { cmd, cwd };
  let dir = m[1].replace(/^["']|["']$/g, '');
  if (process.platform === 'win32') dir = dir.replace(/^\/([a-z])(?=\/|$)/i, '$1:'); // Git Bash 的 /d/code
  return { cmd: cmd.slice(m[0].length), cwd: path.resolve(cwd, dir) };
}

// "$(cat <<'EOF' … EOF)"：AI 寫多行 commit message、PR 說明的固定寫法；結尾標記有引號，內容不會被展開
const HEREDOC_TEXT = /"\$\(cat <<-?\s*'(\w+)'\r?\n[\s\S]*?\r?\n\s*\1\r?\n?\s*\)"/g;
const MENTIONS_ONLY = /^(git\s+(commit|add|log)|gh\s+pr\s+create|glab\s+mr\s+create|echo|[ef]?grep|rg|select-string)\s/i;
const TEXT_COMMAND = /^(git\s+(commit|add)|gh\s+pr\s+create|glab\s+mr\s+create|echo)\s/;
/**
 * 引號裡的文字換成 Q 再切成一段一段，commit message 裡的 ; | & 才不會被當成指令。
 * 看不懂的寫法 → null（照常詢問）：$( )、反引號、換目錄、重導到檔案，以及引號不是出現在 commit message / PR 說明 / 檔名 / echo（例：bash -c "rm -rf src"）
 */
function plainSegments(cmd: string, textCommand = TEXT_COMMAND): string[] | null {
  const plain = cmd.replace(HEREDOC_TEXT, "'Q'");
  if (/`|\$\(|<\(/.test(plain.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (x) => (x[0] === '"' ? x : '')))) return null; // 雙引號裡的 ` 與 $( 會執行，don't … it's 之間的也是
  const text = plain.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '\u0001').replace(QUIET_REDIRECT, ' ');
  if (/["'<>(){}\\]/.test(text) || /(^|[\s;|&])(cd|pushd|chdir|set-location|sl)\s/i.test(text) || /\bgit\s+-[cC]\s/.test(text)) return null;
  const segments = text.split(/&&|\|\||[;|&\n]/).map((x) => x.trim()).filter(Boolean);
  return segments.some((x) => x.includes('\u0001') && !textCommand.test(x)) ? null : segments.map((x) => x.replace(/\u0001/g, 'Q'));
}

/** 全開時，這條規則命中的每一段都可以直接做 */
function openAllows(rule: Rule, segments: string[] | null, cwd: string): boolean {
  const hit = segments?.filter((x) => rule.re.test(x)) ?? [];
  return !!rule.open && hit.length > 0 && hit.every((x) => rule.open!(x, cwd, segments!));
}

/** 回傳命中的規則 { reason, relax? }；relaxed 是這次可以不問的種類；opened：全開中 */
function checkShell(cmd: string, cwd: string, relaxed: Set<string> = new Set(), opened = false): Hit | null {
  if (isHarmless(cmd)) return null;
  const target = openTarget(cmd, cwd);
  const segments = opened ? plainSegments(target.cmd) : null;
  // 放寬的種類跳過，但同一行裡的其他危險操作（例：git commit && git push --force）照樣詢問；
  // 命中好幾條時取最嚴格的（one-way door 優先），Cursor 才會擋下而不是只「詢問」
  // 全開時 push 與開 PR 一律由規則的 open 判斷：L2 / 全自動的放寬不看 tag、-R、git remote set-url，發版會跳過 CI 與獨立審查
  // 原文之外再看拿掉引號文字的版本：git commit -m "<多行或有 ;>" --no-verify 的規則會停在引號裡的換行，看不到後面的參數
  const code = shellText(cmd, true);
  const plain = [code, ...(segments ? [segments.join('\n')] : [])];
  const texts = [...new Set([cmd, ...plain])]; // 沒有引號時三份常常一樣，只比對一次
  const hits = SHELL_RULES.filter((r) => texts.some((x) => r.re.test(x) && !r.harmless?.(x)) && !(r.relax && relaxed.has(r.relax) && !(opened && r.relax === 'push') && !r.unless?.(cmd, cwd)) && !openAllows(r, segments, target.cwd));
  const strictest = hits.find((r) => !r.relax);
  if (strictest) return strictest;
  if (opened) {
    // 只看指令，不看引號裡的文字：commit message 提到 wrangler deploy 不算
    const extra = OPEN_RULES.find((r) => plain.some((x) => r.re.test(x)));
    if (extra) return extra;
    if (DB_CLIENT.test(code) && WRITE_DB.test(cmd)) return { reason: '資料庫指令會寫入資料，無法得知是不是 production（FORBIDDEN #4） / writes to a database that may be production' };
    if (losesFiles(target.cmd, target.cwd)) return { reason: '刪除或還原沒有備份的檔案（沒進版控，或有還沒 commit 的修改） / deletes or reverts files that have no backup' };
  }
  const more = checkShellMore(cmd, cwd);
  return more ? { reason: more } : (hits[0] ?? null);
}

function checkShellMore(cmd: string, cwd: string): string | null {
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

// MCP 工具名稱裡的動作（mcp__slack__slack_post_message、mcp__github__add_issue_comment、mcp__x__send_email）。
// 只看動詞：get_message、list_comments 這類讀取不算
const MCP_SEND = new Set(['send', 'post', 'reply', 'publish', 'notify', 'broadcast', 'tweet', 'dm', 'approve']);
const MCP_CREATE = new Set(['add', 'create', 'write', 'submit']);
const MCP_VISIBLE = new Set(['comment', 'note', 'issue', 'pull', 'merge', 'discussion', 'review', 'message', 'email']);

/** 回傳命中的規則 { reason, relax? }；relaxed 是這次可以不問的種類 */
function checkMcp(tool: string, toolInput: unknown, relaxed: Set<string> = new Set()): Hit | null {
  const words = tool.split('__').slice(2).join('_').toLowerCase().split(/[_\-.]+/);
  const creates = words.some((w) => MCP_CREATE.has(w)) && words.some((w) => MCP_VISIBLE.has(w));
  // 開 PR / MR（GitHub 的 create_pull_request、GitLab 的 create_merge_request）與 gh pr create 一樣在 L2 放寬；留言、審查不算
  const opensRequest = words.includes('pull') || (words.includes('merge') && words.includes('request'));
  // merge_pull_request、merge_merge_request、accept_merge_request：動詞在最前面（get_merge_request 這類讀取不算）
  if (['merge', 'accept'].includes(words[0]) && opensRequest) {
    return { reason: `MCP 工具 ${tool} 會 merge PR / MR（one-way door，見 trust-ladder.md：L3 請用 node scripts/trust.mjs merge） / the MCP tool ${tool} merges a pull / merge request` };
  }
  if (creates && opensRequest && !words.some((w) => ['comment', 'note', 'review'].includes(w))) {
    return relaxed.has('push') ? null : { reason: `MCP 工具 ${tool} 會開 PR（團隊看得到） / opens a pull request`, relax: 'push' };
  }
  if (words.some((w) => MCP_SEND.has(w)) || creates) {
    return { reason: `MCP 工具 ${tool} 會對外發訊息或建立別人看得到的內容（收不回來） / the MCP tool ${tool} sends a message or creates content others will see` };
  }
  for (const text of stringsOf(toolInput)) {
    for (const stmt of sqlStatements(text)) {
      if (WRITE_SQL.some((re) => re.test(stmt))) {
        return { reason: 'MCP 工具要執行寫入型 / 破壞型 SQL（FORBIDDEN #4、#6：無法判斷連的是 dev 還是 production，先確認） / an MCP tool is about to run write / destructive SQL (dev or production is unknown; confirm first)' };
      }
    }
  }
  return null;
}

// Cursor 的寫檔工具（2026-11-29 實測：編輯既有檔案也叫 Write）；Claude Code 的 Edit 由 settings.json 的 Edit ask 負責
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'StrReplace', 'Delete', 'ApplyPatch']);
const OPEN_STATE_FILE = /(^|[\\/])trust-open\.json$/i;
const PROTECTED_FILE = new RegExp(`(^|[\\\\/])${PROTECTED}`, 'i');

// Grok Build 2.0.25 的工具名稱（2026-12-28 在 Windows 實測，含 MCP 的 <server>__<tool>；monitor、hashline_edit 看它的原始碼）。
// 它沒有 cursor_version，tool_name 是自己的名稱；matcher 會換算 Claude Code 的名稱，所以 hook 有執行，但沒換算就全部認不出來、直接放行
// 別的內建 agent（看原始碼；2.0.25 實際上叫不出來，先補上）工具名稱又不同：concise 是 run_terminal_cmd，opencode 是 bash、edit、write，codex 是 apply_patch
const GROK_TOOLS: Record<string, string> = {
  run_terminal_command: 'Shell',
  run_terminal_cmd: 'Shell',
  bash: 'Shell',
  monitor: 'Shell',
  search_replace: 'Edit',
  hashline_edit: 'Edit',
  edit: 'Edit',
  write: 'Write',
  apply_patch: 'ApplyPatch',
};

/** Grok Build 的輸入換成 Cursor 的樣子；不是 Grok Build → 原樣。GROK_HOOK_EVENT 只有它執行 hook 時才有（終端機指令沒有，只帶 GROK_AGENT 等） */
function fromGrok(input: HookInput): HookInput {
  const tool = String(input.tool_name ?? '');
  if (!process.env.GROK_HOOK_EVENT && !Object.hasOwn(GROK_TOOLS, tool)) return input;
  const name = Object.hasOwn(GROK_TOOLS, tool) ? GROK_TOOLS[tool] : tool.includes('__') && !tool.startsWith('mcp__') ? `mcp__${tool}` : tool;
  // permission_mode 拿掉：--always-approve 是 bypassPermissions，但放寬多少跟 Cursor 一樣由信任模式決定
  // opencode 的 bash 可以指定執行的目錄：push 會不會到 main 要看那裡的分支
  const cwd = tool === 'bash' && typeof input.tool_input?.workdir === 'string' ? path.resolve(String(input.cwd || process.cwd()), input.tool_input.workdir) : input.cwd;
  return { ...input, cwd, tool_name: name, permission_mode: undefined, cursor_version: input.cursor_version ?? 'grok-build' };
}

/**
 * apply_patch 沒有檔案欄位，路徑寫在 patch 裡，一次可以改好幾個檔案。
 * 標頭可以縮排，但 Update 段落裡縮排的是檔案原本的內容（改「說明 patch 格式」的文件時會出現），不算
 */
function patchedFiles(patch: string): string[] {
  const files: string[] = [];
  let updating = false;
  for (const line of patch.split(/\r?\n/)) {
    const m = line.trimEnd().match(/^([ \t]*)\*\*\* (Add File|Delete File|Update File|Move to): (.+)$/);
    if (!m || (m[1] && updating)) continue;
    if (m[2] !== 'Move to') updating = m[2] === 'Update File';
    files.push(m[3].trim());
  }
  return files;
}

/**
 * 解開符號連結與 Windows 的 junction 後，實際會寫到的位置。檔案還不存在 → 解開上層資料夾；指到還不存在的檔案的連結也要解開（寫入會建立那個檔案）。
 * 硬連結看不出來，但寫檔工具是換掉整個檔案，不會改到另一邊（issue #81，2026-12-31 在 Windows 實測）
 */
function realFile(file: string, hops = 0): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    // 不存在，往下一層一層解
  }
  const parent = path.dirname(file);
  if (parent === file) return file;
  const real = path.join(realFile(parent, hops), path.basename(file));
  try {
    return hops < 10 ? realFile(path.resolve(path.dirname(real), fs.readlinkSync(real)), hops + 1) : real;
  } catch {
    return real; // 不是連結
  }
}

/** 寫檔工具要改的檔案有沒有符合 pattern：看輸入的路徑，也看解開連結後的真實位置 */
function editedFile(toolInput: ToolInput | undefined, cwd: string, pattern: RegExp): string | undefined {
  // opencode 的 edit 是 filePath
  const files = [String(toolInput?.file_path ?? toolInput?.filePath ?? toolInput?.path ?? toolInput?.notebook_path ?? ''), ...patchedFiles(String(toolInput?.patch ?? ''))].filter(Boolean);
  return files.find((x) => pattern.test(x)) ?? files.map((x) => realFile(path.isAbsolute(x) ? x : `${cwd}${path.sep}${x}`)).find((x) => pattern.test(x));
}

function checkEdit(toolInput: ToolInput | undefined, cwd: string, pattern = PROTECTED_FILE): Hit | null {
  const file = editedFile(toolInput, cwd, pattern);
  return file ? { reason: `修改防護機制本身（${file.split(/[\\/]/).slice(-2).join('/')}）：git hooks、檢查腳本、Claude 設定、信任模式 / modifies the guardrails themselves` } : null;
}

/** Claude Code 詢問；Cursor 的「詢問」在全自動時不會停，所以 one-way door 一律擋下，信任階梯模式、全開時沒放寬的也擋下 */
function decide(hit: Hit, cursor: boolean, trust: Trust, opened: boolean): Decision {
  if (!cursor) return 'ask';
  return hit.relax && trust.mode === 'strict' && !opened ? 'ask' : 'deny';
}

// PermissionRequest 代替使用者按同意時，整條指令只能由這些組成；其他寫法照常詢問
const ANSWERABLE = [
  /^git\s+add(\s+(-A|-u|--all|Q|[\w@.\/~^][\w@.\/~^-]*))+$/,
  /^git\s+(status|fetch|diff|log|show|branch\s+--show-current)(\s+(?!--?(upload-pack|output|ext-diff|textconv|exec)\b)[\w@.\/~^:=-]+)*$/,
  /^git\s+commit(\s+(--amend|--no-edit|-a|-q|-s|--signoff|-a?m\s+Q))+$/,
  /^git\s+rebase(\s+(--onto|--autostash|--continue|--abort|--skip|[\w@.\/~^][\w@.\/~^-]*))+$/,
  /^(echo|head|tail)(\s+(Q|-n|-?\d+|[\w.:-]+))*$/,
];

// 碰到機密檔的指令不代替使用者同意（git show HEAD:.env）
const SECRET_FILE = /\.env\b|\.(pem|key)\b|\bid_(rsa|ecdsa|ed25519)\b/i;

/** 全開時，settings.json 的 ask 跳出來的詢問可不可以代替使用者同意：每一段都認得，而且 guard 自己也不攔 */
function canAnswer(cmd: string, cwd: string): boolean {
  const target = openTarget(cmd, cwd);
  const segments = plainSegments(target.cmd);
  if (!segments?.length || SECRET_FILE.test(cmd) || checkShell(cmd, cwd, new Set(), true)) return false;
  return segments.every((x) => ANSWERABLE.some((re) => re.test(x)) || openPush(x, target.cwd, segments) || openDelete(x, target.cwd, segments) || (NODE_PKG.test(x) && onlyLockfileInstalls(x)));
}

/** 全開中，而且指令是在這個 repo（含它的 worktree）裡執行；TRUST_CONFIG 是自我檢查與測試，由 TRUST_OPEN 決定，不看真正的狀態 */
async function isOpen(cwd: string): Promise<boolean> {
  if (process.env.TRUST_CONFIG) return process.env.TRUST_OPEN === '1';
  try {
    const { openUntil, ledgerPath }: typeof import('../../scripts/trust.mjs') = await import(new URL('../../scripts/trust.mjs', import.meta.url).href);
    // 比對真正的位置：專案路徑經過 symlink 時（macOS 的 /var → /private/var），同一個 repo 會有兩種寫法
    // cwd 要先解開再問 git：git 在真正的位置回答相對路徑（../.git），接在 symlink 的路徑後面會指到別的 repo
    const gitDir = (file: string | null) => (file ? fs.realpathSync.native(path.dirname(file)) : null);
    return openUntil() !== null && gitDir(ledgerPath()) !== null && gitDir(ledgerPath()) === gitDir(ledgerPath(fs.realpathSync.native(cwd)));
  } catch {
    return false;
  }
}

/** 全開期間沒有詢問就放行的操作，使用者事後用 node scripts/trust.mjs log 查 */
async function recordAllowed(input: HookInput, tool: string, reason: string) {
  if (process.env.TRUST_CONFIG) return;
  try {
    const { appendLedger }: typeof import('../../scripts/trust.mjs') = await import(new URL('../../scripts/trust.mjs', import.meta.url).href);
    appendLedger({ type: 'allowed', command: String(input.tool_input?.command ?? tool).slice(0, 300), reason, agent: input.cursor_version === undefined ? 'claude' : 'cursor' });
  } catch {
    // 記不下來不影響判斷結果
  }
}

const OPEN_HINT = '\n全開中，但這一步不在可以直接做的範圍：merge 用 node scripts/trust.mjs merge <PR>、發版用 node scripts/trust.mjs release <tag>（會檢查 CI 與獨立審查）；其他先做完別的工作再問。\nWide open is on, but this step still needs the user. Merge with node scripts/trust.mjs merge <PR>, release with node scripts/trust.mjs release <tag>.';

function message(decision: Decision, reason: string, trust: Trust): string {
  const later = trust.mode === 'strict' ? '' : '\n信任模式：先完成不依賴這一步的工作，這一步留到最後，並列進回報的「等你決定」（附建議、證據、風險）。\nTrust mode: finish the work that does not depend on this step first, leave it for last, and list it under "waiting on you" (with your pick, evidence and risk).';
  if (decision === 'deny') {
    return `⛔ 這一步要由使用者自己執行（Cursor 與 Grok Build 不一定會停下來詢問，所以擋下）：${reason}。\n不要換個寫法繞過；把完整指令列進回報的「等你決定」，說明為什麼需要、影響範圍。\n⛔ The user must run this step (Cursor and Grok Build do not reliably stop to ask, so it is blocked). Do not work around it; list the exact command under "waiting on you" with why it is needed and its impact.${later}`;
  }
  return `⚠️ 危險操作需要使用者確認：${reason}。\n確認是使用者明確要求、且影響範圍已說明清楚，才可以同意執行。\n⚠️ Dangerous operation, needs the user's confirmation. Approve only if the user explicitly asked for it and the impact has been explained.${later}`;
}

/**
 * 整夜執行（scripts/overnight.mjs 設 TRUST_OVERNIGHT_TASK）時，擋下的 one-way door 記進 .git/trust-ledger.jsonl，
 * 早上的報告列在「等你決定」：不靠 agent 自己記得寫進回覆。沒人能按同意，「先詢問」等於擋下
 */
function recordForMorning(input: HookInput, tool: string, hit: Hit, decision: Decision) {
  const task = process.env.TRUST_OVERNIGHT_TASK;
  if (!task) return;
  try {
    const cwd = String(input.cwd || process.cwd());
    const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) return;
    const what = String(input.tool_input?.command ?? tool).slice(0, 300);
    const entry = { at: new Date().toISOString(), type: 'blocked', task, decision, reason: hit.reason, command: what };
    fs.appendFileSync(path.join(path.resolve(cwd, r.stdout.trim()), 'trust-ledger.jsonl'), `${JSON.stringify(entry)}\n`);
  } catch {
    // 記不下來不影響判斷結果
  }
}

/** MCP 開 PR 的 owner / repo 就是 origin；看不出來 → false */
function targetsThisRepo(toolInput: ToolInput | undefined, cwd: string): boolean {
  const { owner, repo } = (toolInput ?? {}) as { owner?: unknown; repo?: unknown };
  const url = gitOut(cwd, ['remote', 'get-url', 'origin'])?.replace(/\/?(\.git)?\/?$/, '').toLowerCase();
  return !!url && typeof owner === 'string' && typeof repo === 'string' && !!owner && !!repo && (url.endsWith(`/${owner}/${repo}`.toLowerCase()) || url.endsWith(`:${owner}/${repo}`.toLowerCase()));
}

/**
 * Grok Build 會把超過 128 KB 的 tool_input 換成截斷的 JSON 字串（toolInputTruncated，看它的原始碼），讀不到欄位就等於沒檢查（issue #77）。
 * 寫檔工具還看得到檔案路徑就照常判斷，其他一律當作看不完
 */
function checkTruncated(tool: string, text: string, cwd: string): Hit | null {
  const file = EDIT_TOOLS.has(tool) && text.match(/[{,]"(?:file_path|filePath|path)":("(?:[^"\\]|\\.)*")/)?.[1];
  return file ? checkEdit({ file_path: JSON.parse(file) }, cwd) : TOO_SLOW;
}

/** 這次呼叫命中的規則；沒命中（可以直接做）→ null */
function check(input: HookInput, tool: string, cwd: string, relaxed: Set<string>, opened: boolean): Hit | null {
  if (typeof input.tool_input === 'string') {
    return ['Bash', 'PowerShell', 'Shell'].includes(tool) || tool.startsWith('mcp__') || EDIT_TOOLS.has(tool) ? checkTruncated(tool, input.tool_input, cwd) : null;
  }
  const cursor = input.cursor_version !== undefined;
  if (tool === 'Bash' || tool === 'PowerShell' || tool === 'Shell') {
    const cmd = String(input.tool_input?.command ?? '');
    return cmd ? checkShell(cmd, cwd, relaxed, opened) : null;
  }
  // 全開：MCP 只多放行對這個 repo 開 PR
  if (tool.startsWith('mcp__')) return checkMcp(tool, input.tool_input ?? {}, opened && targetsThisRepo(input.tool_input, cwd) ? new Set([...relaxed, 'push']) : relaxed);
  if (!EDIT_TOOLS.has(tool)) return null;
  // Claude Code 的其他防護檔由 settings.json 的 Edit ask 負責；全開的狀態檔在 .git/ 底下（worktree 時在專案外），那裡寫不到
  return checkEdit(input.tool_input, cwd, cursor ? PROTECTED_FILE : OPEN_STATE_FILE);
}

/**
 * 一長串空白縮短。很多規則以 \s+ 開頭或連著兩個可以吃空白的部分，比對時間隨空白長度平方成長：
 * 2 萬個空白要 1.2 秒，再多就超過 hook 的 5 秒限制（逾時 ＝ 沒有防護）。在入口縮短，每條規則（含專案自訂的）都不受影響。
 * 前兩個字元與有沒有換行要保留，指令的切法才不變：反斜線加換行是續行（curl … \⏎<很多空白>| sh），反斜線加空白再換行不是（PR #72 審查找到）
 */
const collapseBlanks = (cmd: string) => cmd.replace(/(\s{2})(\s{48,})/g, (_all, first: string, rest: string) => first + (rest.includes('\n') ? '\n' : ' '));

// 指令很長時在 worker 裡判斷，主執行緒計時：規則是比對文字，刻意重複的內容（同一段 git reset 重複幾萬次）比對時間會平方成長，
// 超過 settings.json 的 timeout（20 秒）hook 就被中止（擋下，Claude Code 2.1.295 以前是放行，issue #73）。時間到還沒結果就當作危險操作，不放行
const WORKER_MIN_CHARS = 4000;
const DEADLINE_MS = 3000; // 從 hook 啟動算起，跟 block-inline-secrets 一樣；離 20 秒還很遠，電腦忙的時候也來得及輸出結果
const TOO_SLOW: Hit = { reason: '指令太長或太複雜，來不及檢查完（拆成幾個短的指令，或先把內容寫成檔案） / the command is too long or complex to check in time; split it up or write the content to a file first' };

function hookOutput(input: HookInput, tool: string, hit: Hit, trust: Trust, opened: boolean) {
  const decision = decide(hit, input.cursor_version !== undefined, trust, opened);
  recordForMorning(input, tool, hit, decision);
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: message(decision, hit.reason, trust) + (opened ? OPEN_HINT : '') } };
}

/** 這次呼叫的 hook 輸出；null ＝ 不攔 */
async function judge(input: HookInput): Promise<object | null> {
  if (typeof input.tool_input?.command === 'string') input.tool_input.command = collapseBlanks(input.tool_input.command);
  const tool = String(input.tool_name ?? '');
  const cwd = String(input.cwd || process.cwd());
  if (input.hook_event_name === 'PermissionRequest') {
    const cmd = String(input.tool_input?.command ?? '');
    if (!['Bash', 'PowerShell'].includes(tool) || !cmd || !(await isOpen(openTarget(cmd, cwd).cwd)) || !canAnswer(cmd, cwd)) return null;
    await recordAllowed(input, tool, 'settings ask');
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  }
  // Cursor 會執行 Claude Code 的 hook：終端機工具叫 Shell、沒有 permission_mode、有 cursor_version
  const trust = trustConfig();
  const relaxed = relaxedKinds(trust, input.permission_mode, input.cursor_version !== undefined);
  let hit = check(input, tool, cwd, relaxed, false);
  const command = String(input.tool_input?.command ?? '');
  const opened = (hit !== null || maybeOpenOnly(command)) && (await isOpen(openTarget(command, cwd).cwd));
  if (opened) {
    const still = check(input, tool, cwd, relaxed, true);
    if (hit && !still) await recordAllowed(input, tool, hit.reason);
    hit = still;
  }
  return hit && hookOutput(input, tool, hit, trust, opened);
}

/** 在 worker 裡判斷；時間到或 worker 出錯 → 不放行（PermissionRequest 是代替使用者同意，照舊詢問就好） */
function judgeInWorker(input: HookInput): Promise<object | null> {
  return new Promise((resolve) => {
    const giveUp = () => resolve(input.hook_event_name === 'PermissionRequest' ? null : hookOutput(input, String(input.tool_name ?? ''), TOO_SLOW, trustConfig(), false));
    let worker: Worker;
    try {
      worker = new Worker(new URL(import.meta.url), { workerData: input });
    } catch {
      return resolve(judge(input)); // 開不了 worker（資源不足）：照舊直接判斷
    }
    setTimeout(giveUp, Math.max(0, DEADLINE_MS - performance.now()));
    worker.once('message', resolve);
    worker.once('error', giveUp);
  });
}

if (!isMainThread) {
  parentPort?.postMessage(await judge(workerData as HookInput));
} else {
  let output = null;
  try {
    const raw = readStdin() || '{}';
    const input = fromGrok(JSON.parse(raw) as HookInput);
    output = await (raw.length < WORKER_MIN_CHARS ? judge(input) : judgeInWorker(input));
  } catch {
    process.exit(0);
  }
  if (output) process.stdout.write(JSON.stringify(output));
  process.exit(0);
}
