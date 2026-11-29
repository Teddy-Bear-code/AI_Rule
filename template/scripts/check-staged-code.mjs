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
const DOCS = /\.(md|mdc|markdown|mdx|txt|rst|adoc)$/i;

/** 內建規則。file：只看路徑；line：看新增的每一行（files 限定副檔名，when 限定檔案內容） */
export const BUILTIN = [
  {
    id: 'build-artifacts',
    reason: '建置產物不該進版控（之後刪掉，git 歷史也不會變小） / build artifacts should not be committed',
    file: /(^|\/)(node_modules|__pycache__|\.next|\.nuxt|\.turbo|\.pytest_cache|\.mypy_cache)\/|\.(exe|dll|msi|pyc|pyo|pyz|apk|aab|ipa|dmg|pkg)$/i,
  },
  {
    id: 'cors-wildcard',
    reason: 'CORS 允許所有來源 / CORS allows every origin',
    line: /Access-Control-Allow-Origin["']?\s*[:,=]\s*["']\*["']|allow_origins\s*=\s*\[\s*["']\*["']\s*\]|\borigin\s*:\s*["']\*["']|CORS_ALLOW_ALL_ORIGINS\s*=\s*True/i,
  },
  {
    id: 'tar-extractall',
    reason: 'tarfile 的 extractall 要加 filter="data"，否則壓縮檔可以寫到任意路徑 / tarfile extractall needs filter="data"',
    files: /\.py$/,
    when: /\btarfile\b/,
    line: /\.extractall\((?![^)]*\bfilter\s*=)/,
  },
  {
    id: 'runtime-pip-install',
    reason: '程式執行時不要自己 pip install：缺套件就停下並告訴使用者要裝什麼 / do not pip install at runtime; tell the user what to install',
    // 建置 / 開發腳本裝相依是正常的，不檢查
    files: /^(?!(.*\/)?(scripts|tools|ci)\/)(?!(.*\/)?(build[^/]*|setup|noxfile|tasks|conftest)\.py$).*\.py$/,
    line: /(["'])pip3?\1\s*,\s*(["'])install\2|\b(os\.system|os\.popen|subprocess\.\w+)\(\s*f?["'][^"'\n]*\bpip3?\s+install\b|\bpip\.main\(/,
  },
  {
    id: 'yaml-unsafe-load',
    reason: 'YAML 要用 yaml.safe_load；unsafe_load、Loader=yaml.Loader 讀到惡意檔案會執行程式碼 / use yaml.safe_load; unsafe loaders run code from the file',
    files: /\.py$/,
    line: /\byaml\.unsafe_load(_all)?\(|\bLoader\s*=\s*(yaml\.)?C?(Unsafe)?Loader\b|\byaml\.load(_all)?\([^)]*,\s*(yaml\.)?C?(Unsafe)?Loader\b(?!\s*=)/,
  },
  {
    id: 'weakened-checks',
    reason: '信任模式下不可為了通過而放寬檢查（跳過測試、關掉 lint / 型別檢查）；真的需要就列進「等你決定」由使用者決定 / in trust mode, do not skip tests or silence lint / type checks to pass; ask the user instead',
    trustOnly: true,
    noAllowMarker: true,
    line: /\b(describe|it|test|context|suite)\.(only|skip)\s*\(|(^|[^\w.])(xit|xdescribe|xtest|fit|fdescribe)\s*\(|eslint-disable|@ts-(ignore|nocheck|expect-error)\b|#\s*type:\s*ignore\b|#\s*noqa\b|@pytest\.mark\.(skip|xfail)\b|\bpytest\.skip\(|\bt\.skip\(/,
  },
];

function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error(`✗ 執行 git ${args.join(' ')} 失敗：${r.stderr}`);
    process.exit(2);
  }
  return r.stdout;
}

function projectConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude', 'hooks', 'project-rules.json'), 'utf8').replace(/^﻿/, ''));
    return { disable: Array.isArray(j.codeDisable) ? j.codeDisable : [], own: Array.isArray(j.code) ? j.code : [] };
  } catch {
    return { disable: [], own: [] };
  }
}

/** 專案規則 → 與內建規則相同的形狀；寫錯的規則略過（自我檢查會報錯） */
function compile(rule) {
  try {
    return { id: `project: ${rule.reason}`, reason: `${rule.reason}（專案規則 / project rule）`, line: new RegExp(rule.pattern), files: rule.files ? new RegExp(rule.files) : undefined };
  } catch {
    return null;
  }
}

/**
 * 檢查一組變更。files：[{ path, added: [[行號, 內容]], content }]。回傳問題清單（給測試與歷史重播用）
 */
export function findProblems(files, rules) {
  const problems = [];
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

function stagedFiles() {
  const paths = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).split('\0').filter(Boolean);
  const byPath = new Map(paths.map((p) => [p, { path: p, added: [], content: '' }]));
  let current = null;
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

/** 信任模式（ladder / auto）才套用 trustOnly 的規則；trust.mjs 不存在（舊專案只升級了部分檔案）就當作 strict */
async function trustMode() {
  try {
    const { readConfig } = await import('./trust.mjs');
    return readConfig(ROOT).config.mode;
  } catch {
    return 'strict';
  }
}

/** 直接執行（不是被 import）；路徑經過 symlink 時也算（macOS 的 /var 是 /private/var 的 symlink，Node 回報的是真實路徑） */
function isMain() {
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
  const rules = [...BUILTIN.filter((r) => !disable.includes(r.id) && (trusting || !r.trustOnly)), ...own.map(compile).filter(Boolean)];
  const problems = findProblems(stagedFiles(), rules);
  if (problems.length) {
    console.error('✗ 即將 commit 的程式碼有問題，commit 已取消 / Problems in the staged code. Commit cancelled:');
    [...new Set(problems)].forEach((p) => console.error(`  - ${p}`));
    console.error(`  確定沒問題 → 該行加上 ${ALLOW_MARKER}；整條規則不適用 → project-rules.json 的 codeDisable 加上規則 id`);
    console.error(`  Intentional → add ${ALLOW_MARKER} on that line; rule does not apply → add its id to codeDisable in project-rules.json`);
    process.exit(1);
  }
}
