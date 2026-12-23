#!/usr/bin/env node
/**
 * 掃描「即將 commit」的程式碼，擋下文字就看得出來的問題。由 scripts/git-hooks/pre-commit 呼叫。
 *
 * 用法：node scripts/check-staged-code.mjs      （有問題 exit 1）
 *
 * 內建規則只收「幾乎不會誤判」的寫法（已用實際專案的 git 歷史驗證）：
 *   build-artifacts  commit 了建置產物（exe、dll、pyc、dist/、node_modules/…）
 *   cors-wildcard    CORS 允許所有來源
 *   tar-extractall   Python tarfile 的 extractall 沒有 filter（路徑穿越）
 *   runtime-pip-install  Python 程式執行時自己呼叫 pip install
 *   yaml-unsafe-load YAML 用會執行程式碼的讀法（unsafe_load、Loader=yaml.Loader）
 *   hooks-deps-disabled  關掉 React hooks / TanStack Query 的依賴檢查（eslint-disable 註解、設定設成 off、不寫規則名的 eslint-disable-line）
 *   weakened-checks  只在信任模式（.claude/trust.json 的 mode 是 ladder / auto）：為了通過而跳過測試或關掉 lint、型別檢查
 *                    （.only / .skip、eslint-disable、@ts-ignore…）。agent 自己 commit 時，這是「不可放寬關卡」的機器檢查；
 *                    code-check:allow 對這條無效（agent 自己就能加），不適用時由使用者在 codeDisable 關掉
 * 要看前後文才能判斷的（subprocess 有沒有 timeout、檔名有沒有清理）不放這裡，交給 AI 照規則做與 code review。
 *
 * 例外：
 *   - 同一行加上 code-check:allow（weakened-checks 除外）
 *   - .claude/hooks/project-rules.json 的 codeDisable 列出要關掉的內建規則 id
 *   - project-rules.json 的 code 可以加專案自己的規則（格式見檔案裡的範例；scripts/check-guardrails.mjs 會驗證）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW_MARKER = 'code-check:allow';
// 文件裡的範例不是程式碼：逐行規則不看這些檔案（只看路徑的 build-artifacts 照常）
export const DOCS = /\.(md|mdc|markdown|mdx|txt|rst|adoc)$/i;

export interface CodeRule {
  id: string;
  reason: string;
  file?: RegExp;
  line?: RegExp;
  files?: RegExp;
  when?: RegExp;
  trustOnly?: boolean;
  noAllowMarker?: boolean;
}

export interface ProjectCodeRule {
  reason: string;
  pattern: string;
  files?: string;
}

export interface StagedFile {
  path: string;
  added: [number, string][];
  content?: string;
}

/** 內建規則。file：只看路徑；line：看新增的每一行（files 限定副檔名，when 限定檔案內容） */
export const BUILTIN: CodeRule[] = [
  {
    id: 'build-artifacts',
    reason: '建置產物不該進版控（之後刪掉，git 歷史也不會變小）→ git restore --staged <檔案>，並把目錄加進 .gitignore / build artifacts should not be committed → unstage them and add the directory to .gitignore',
    file: /(^|\/)(node_modules|__pycache__|\.next|\.nuxt|\.turbo|\.pytest_cache|\.mypy_cache)\/|\.(exe|dll|msi|pyc|pyo|pyz|apk|aab|ipa|dmg|pkg)$/i,
  },
  {
    id: 'cors-wildcard',
    reason: 'CORS 允許所有來源 → 改成明確的來源清單（從設定讀） / CORS allows every origin → list the allowed origins (read them from config)',
    line: /Access-Control-Allow-Origin["']?\s*[:,=]\s*["']\*["']|allow_origins\s*=\s*\[\s*["']\*["']\s*\]|\borigin\s*:\s*["']\*["']|CORS_ALLOW_ALL_ORIGINS\s*=\s*True/i,
  },
  {
    id: 'tar-extractall',
    reason: 'tarfile 的 extractall 沒有 filter，壓縮檔可以寫到任意路徑 → 加上 filter="data" / tarfile extractall without a filter can write anywhere → add filter="data"',
    files: /\.py$/,
    when: /\btarfile\b/,
    line: /\.extractall\((?![^)]*\bfilter\s*=)/,
  },
  {
    id: 'runtime-pip-install',
    reason: '程式執行時自己 pip install → 拿掉，缺套件就停下並告訴使用者要裝什麼 / pip install at runtime → remove it; when a package is missing, stop and tell the user what to install',
    // 建置 / 開發腳本裝相依是正常的，不檢查
    files: /^(?!(.*\/)?(scripts|tools|ci)\/)(?!(.*\/)?(build[^/]*|setup|noxfile|tasks|conftest)\.py$).*\.py$/,
    line: /(["'])pip3?\1\s*,\s*(["'])install\2|\b(os\.system|os\.popen|subprocess\.\w+)\(\s*f?["'][^"'\n]*\bpip3?\s+install\b|\bpip\.main\(/,
  },
  {
    id: 'yaml-unsafe-load',
    reason: 'YAML 用了會執行程式碼的讀法（unsafe_load、Loader=yaml.Loader）→ 改用 yaml.safe_load / an unsafe YAML loader runs code from the file → use yaml.safe_load',
    files: /\.py$/,
    line: /\byaml\.unsafe_load(_all)?\(|\bLoader\s*=\s*(yaml\.)?C?(Unsafe)?Loader\b|\byaml\.load(_all)?\([^)]*,\s*(yaml\.)?C?(Unsafe)?Loader\b(?!\s*=)/,
  },
  {
    id: 'hooks-deps-disabled',
    reason: '關掉了 React hooks / TanStack Query 的依賴檢查（或不寫規則名、整行關掉所有 lint）→ 把 effect 用到的值補進依賴陣列；不想每次重跑就把函式移進 effect、用 useCallback / useMemo 穩定參考、改在事件處理裡做，或讀資料改用 TanStack Query（見 rules/frontend.md「生命週期」） / a React hooks or TanStack Query dependency check was turned off (or every lint rule on the line) → add the values the effect uses to the dependency array; to avoid re-running, move the function into the effect, stabilize it with useCallback / useMemo, do it in an event handler, or read data with TanStack Query (see "Lifecycle" in rules/frontend.md)',
    // JSON 只看 ESLint 設定檔：lint 報告（例：lint-output.json）會整行列出被關掉的規則，不是程式碼
    // .oxlintrc.json：oxlint 的設定（規則名可以寫 react/exhaustive-deps，關掉寫 off 或 allow）
    files: /\.(jsx?|tsx?|mjs|cjs|mts|cts)$|(^|\/)(\.eslintrc(\.json)?|\.oxlintrc\.json|package\.json)$/,
    // 1. 註解關掉依賴檢查　2. ESLint 設定把它設成 off　3. 不寫規則名的 eslint-disable-line / -next-line（會關掉全部規則，可拿來繞過 1）
    // 整檔的 /* eslint-disable */ 不擋：產生的檔案（API 型別）常用
    // oxlint（2026-12-03 用 oxlint 的專案回報）：關閉註解的前綴可以是 oxlint 或 eslint，
    //   規則名可以少寫 -hooks（react 外掛的寫法）；同一行不能同時寫前綴與規則名，否則這支檔案會擋到自己
    line: /(eslint|oxlint)-disable[^\n]*?(react(-hooks)?\/(exhaustive-deps|rules-of-hooks)|@tanstack\/query\/exhaustive-deps)|["'](react(-hooks)?\/(exhaustive-deps|rules-of-hooks)|@tanstack\/query\/exhaustive-deps)["']\s*:\s*(\[\s*)?(["'](off|allow)["']|0)(?![\w.])|(eslint|oxlint)-disable-(next-)?line\s*(\*\/\s*\}?|--.*)?\s*$/,
  },
  {
    id: 'weakened-checks',
    reason: '信任模式下為了通過而放寬檢查（跳過測試、關掉 lint / 型別檢查）→ 拿掉放寬的寫法、修好真正的問題；真的需要就列進「等你決定」由使用者決定 / in trust mode, skipping tests or silencing lint / type checks to pass → remove it and fix the real problem; if it is really needed, ask the user',
    trustOnly: true,
    noAllowMarker: true,
    // 範本自己的檢查程式與 hook 不檢查：規則定義與說明裡本來就有這些字（例：hooks-deps-disabled 的 eslint-disable），
    //   升級時新增那幾行就會擋下自己（2026-12-02 已套用的專案在 ladder 模式升級 v1.19.1 → v1.28.0 時發生）。
    //   改這些檔案本來就要使用者同意（settings.json 的 ask、guard hook），不靠這條擋；名單同 guard hook 的 PROTECTED，專案自己的 script 照擋
    //   .claude/hooks/project-rules.json 同理：專案規則的 pattern、bad / good 例子本來就會寫 eslint-disable（2026-12-03 用 oxlint 的專案回報）
    files: /^(?!(scripts\/(check-staged-secrets|check-staged-code|check-review|check-commit-msg|check-guardrails|sync-cursor-rules|trust|dev-proc|overnight)|\.claude\/hooks\/[\w-]+)\.mjs$)(?!\.claude\/hooks\/project-rules\.json$)/,
    line: /\b(describe|it|test|context|suite)\.(only|skip)\s*\(|(^|[^\w.])(xit|xdescribe|xtest|fit|fdescribe)\s*\(|(eslint|oxlint)-disable|@ts-(ignore|nocheck|expect-error)\b|#\s*type:\s*ignore\b|#\s*noqa\b|@pytest\.mark\.(skip|xfail)\b|\bpytest\.skip\(|\bt\.skip\(/,
  },
];

function git(args: string[]): string {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error(`✗ 執行 git ${args.join(' ')} 失敗：${r.stderr}`);
    process.exit(2);
  }
  return r.stdout;
}

function projectConfig(): { disable: string[]; own: ProjectCodeRule[] } {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude', 'hooks', 'project-rules.json'), 'utf8').replace(/^﻿/, ''));
    return { disable: Array.isArray(j.codeDisable) ? j.codeDisable : [], own: Array.isArray(j.code) ? j.code : [] };
  } catch {
    return { disable: [], own: [] };
  }
}

/** 專案規則 → 與內建規則相同的形狀；寫錯的規則略過（自我檢查會報錯） */
function compile(rule: ProjectCodeRule): CodeRule | null {
  try {
    return { id: `project: ${rule.reason}`, reason: `${rule.reason}（專案規則 / project rule）`, line: new RegExp(rule.pattern), files: rule.files ? new RegExp(rule.files) : undefined };
  } catch {
    return null;
  }
}

/**
 * 檢查一組變更。files：[{ path, added: [[行號, 內容]], content }]。回傳問題清單（給測試與歷史重播用）
 */
export function findProblems(files: StagedFile[], rules: CodeRule[]): string[] {
  const problems: string[] = [];
  for (const f of files) {
    for (const r of rules) {
      if (r.file?.test(f.path)) problems.push(`${f.path}：${r.reason}`);
      if (!r.line || DOCS.test(f.path) || (r.files && !r.files.test(f.path)) || (r.when && !r.when.test(f.content ?? ''))) continue;
      for (const [n, text] of f.added) {
        if (r.line.test(text) && (r.noAllowMarker || !text.includes(ALLOW_MARKER))) problems.push(`${f.path}:${n}：${r.reason}`);
      }
    }
  }
  return problems;
}

function stagedFiles(): StagedFile[] {
  const paths = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).split('\0').filter(Boolean);
  const byPath = new Map<string, StagedFile>(paths.map((p) => [p, { path: p, added: [], content: '' }]));
  let current: StagedFile | null = null;
  let lineNo = 0;
  for (const line of git(['diff', '--cached', '--no-color', '--no-ext-diff', '-U0', '--diff-filter=ACMR']).split('\n')) {
    if (line.startsWith('+++ ')) {
      current = byPath.get(line.slice(4).replace(/^b\//, '')) ?? null;
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (current && line.startsWith('+')) current.added.push([lineNo++, line.slice(1)]);
  }
  // when（例：檔案有 import tarfile）要看整份檔案，不只看新增的行
  for (const f of byPath.values()) {
    if (f.added.length) f.content = spawnSync('git', ['show', `:${f.path}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '';
  }
  return [...byPath.values()];
}

/** 信任模式（ladder / auto）與全開才套用 trustOnly 的規則；trust.mjs 不存在（舊專案只升級了部分檔案）就當作 strict */
async function trustMode(): Promise<string> {
  try {
    const { activeConfig } = await import('./trust.mjs');
    return activeConfig(ROOT).config.mode;
  } catch {
    return 'strict';
  }
}

/** 直接執行（不是被 import）；路徑經過 symlink 時也算（macOS 的 /var 是 /private/var 的 symlink，Node 回報的是真實路徑） */
function isMain(): boolean {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return path.resolve(process.argv[1]) === self || fs.realpathSync(process.argv[1]) === self;
  } catch {
    return false;
  }
}

if (isMain()) {
  const { disable, own } = projectConfig();
  const trusting = (await trustMode()) !== 'strict';
  const rules = [...BUILTIN.filter((r) => !disable.includes(r.id) && (trusting || !r.trustOnly)), ...own.map(compile).filter(Boolean) as CodeRule[]];
  const files = stagedFiles();
  const problems = findProblems(files, rules);
  if (problems.length) {
    console.error('✗ 即將 commit 的程式碼有問題，commit 已取消 / Problems in the staged code. Commit cancelled:');
    [...new Set(problems)].forEach((p) => console.error(`  - ${p}`));
    // 先寫怎麼修、再寫例外：只寫例外時，AI 被擋下 5 次有 4 次直接加例外繞過（2026-11-30 實測）
    console.error('  → 照上面「→」後面的做法修正程式，修完重新 git add 再 commit');
    console.error('    Fix the code as described after "→", then git add and commit again');
    // 不接受 code-check:allow 的規則（weakened-checks）另外講：原本一律叫人加標記，AI 照做後還是被擋，白試一輪（2026-12-09 實地回報）
    const strict = [...new Set(rules.filter((r) => r.noAllowMarker && findProblems(files, [r]).length).map((r) => r.id))];
    if (strict.length) {
      console.error(`  ${strict.join('、')} 不接受 ${ALLOW_MARKER}（加了也一樣擋）：拿掉放寬的寫法；真的需要就先問使用者，由使用者把規則 id 加進 project-rules.json 的 codeDisable`);
      console.error(`    ${strict.join(', ')} ignores ${ALLOW_MARKER} (adding it changes nothing): remove the weakening; if it is really needed, ask the user, who can add the rule id to codeDisable in project-rules.json`);
    }
    if (problems.length > findProblems(files, rules.filter((r) => r.noAllowMarker)).length) {
      console.error(`  ${strict.length ? '其他問題' : ''}確定是誤判（不是為了讓 commit 過）→ 先問使用者；同意後才在該行加 ${ALLOW_MARKER} 並寫原因，整條規則不適用則加進 project-rules.json 的 codeDisable`);
      console.error(`    ${strict.length ? 'For the other problems: ' : ''}Only if it is a false positive (not just to get the commit through) → ask the user first; with their OK, add ${ALLOW_MARKER} with a reason on that line, or add the rule id to codeDisable in project-rules.json`);
    }
    process.exit(1);
  }
}
