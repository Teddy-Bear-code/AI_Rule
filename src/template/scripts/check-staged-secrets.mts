#!/usr/bin/env node
/**
 * 掃描「即將 commit」的內容有沒有機密（CLAUDE.md FORBIDDEN #3）。由 scripts/git-hooks/pre-commit 呼叫。
 *
 * 用法：node scripts/check-staged-secrets.mjs      （有問題 exit 1）
 *
 * 擋：
 *   1) 環境檔本身被 git add（.env、.env.local、.env.production…）；.env.example / .sample / .template 放行
 *   2) SSH 私鑰檔（id_rsa、id_ed25519…）
 *   3) 新增的內容含有「格式明確」的金鑰：私鑰區塊、AWS、GitHub、Slack、Google、Stripe、Anthropic、OpenAI
 * 只看格式明確的金鑰，避免把 .env.example、文件範例當成機密；要完整掃描請另外使用 gitleaks 等工具。
 * 測試資料真的需要長得像金鑰時，在同一行加上 secret-scan:allow。
 * 輸出只顯示前 4 個字元，不會把機密印進終端機或 log。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ALLOW_MARKER = 'secret-scan:allow';
const ENV_FILE = /^\.env(\..+)?$/;
const ENV_TEMPLATE = /^\.env\.(example|sample|template|dist)$/;
const SSH_KEY_FILE = /^id_(rsa|dsa|ecdsa|ed25519)$/;

const PATTERNS = [
  { name: '私鑰區塊', re: /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/ },
  { name: 'AWS Access Key', re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\b(gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Stripe live key', re: /\b[rs]k_live_[0-9A-Za-z]{16,}/ },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI API key', re: /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/ },
];

function git(args: string[]): string {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error(`✗ 執行 git ${args.join(' ')} 失敗：${r.stderr}`);
    process.exit(2);
  }
  return r.stdout;
}

const problems: string[] = [];

// 1、2：檔名
const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).split('\0').filter(Boolean);
for (const file of staged) {
  const base = path.posix.basename(file);
  if (ENV_FILE.test(base) && !ENV_TEMPLATE.test(base)) problems.push(`${file}：環境檔不可進版控（範本請用 .env.example）`);
  if (SSH_KEY_FILE.test(base)) problems.push(`${file}：SSH 私鑰檔不可進版控`);
}

// 3：新增的每一行內容
const diff = git(['diff', '--cached', '--no-color', '--no-ext-diff', '-U0', '--diff-filter=ACMR']);
let current = '';
let lineNo = 0;
for (const line of diff.split('\n')) {
  if (line.startsWith('+++ ')) {
    current = line.slice(4).replace(/^b\//, '');
    continue;
  }
  const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
  if (hunk) {
    lineNo = Number(hunk[1]);
    continue;
  }
  if (!line.startsWith('+')) continue;
  const text = line.slice(1);
  if (!text.includes(ALLOW_MARKER)) {
    for (const p of PATTERNS) {
      const m = text.match(p.re);
      if (m) problems.push(`${current}:${lineNo}：疑似 ${p.name}（${m[0].slice(0, 4)}…）`);
    }
  }
  lineNo += 1;
}

if (problems.length) {
  console.error('✗ 即將 commit 的內容疑似含有機密，commit 已取消 / Possible secrets in the staged changes. Commit cancelled:');
  problems.forEach((p) => console.error(`  - ${p}`));
  console.error('  機密請放 .env（不進版控）；已經外流的金鑰要到對應服務撤銷並重新產生。');
  console.error('  Keep secrets in .env (not committed). A leaked key must be revoked and regenerated at its service.');
  console.error(`  確定是假資料（例：測試用）→ 在該行加上 ${ALLOW_MARKER}；環境檔請 git restore --staged <檔案>。`);
  console.error(`  Fake data (e.g. tests) → add ${ALLOW_MARKER} on that line; for env files run git restore --staged <file>.`);
  process.exit(1);
}
