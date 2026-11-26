#!/usr/bin/env node
// SessionStart hook：session 開始時自動 git fetch，本機落後遠端就提醒 AI（shared.md「與遠端同步」）。
// 實測：只有文字規則時，AI 2 次都沒有先 fetch，直接在舊進度上改檔案；所以用 hook 把「現況」直接告訴 AI。
//
// 行為：
//   - 落後遠端 → 用 additionalContext 告訴 AI 落後幾個 commit、遠端新 commit 清單，並要求先停下來回報
//   - 已是最新、只領先（還沒 push）→ 不輸出
//   - 不是 git repo、目前分支沒有追蹤遠端、fetch 失敗（離線、需要登入、逾時）→ 安靜略過，不卡住 session
// 限制：SessionStart hook 只能「告知」不能「阻擋」，AI 收到後仍要照規則停下來。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const FETCH_TIMEOUT_MS = 8000;
const MAX_LOG = 10;

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

try {
  let input = {};
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    // 輸入不是 JSON 也照樣檢查目前目錄
  }
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();

  // 不讓 git 跳出輸入帳密 / passphrase 的提示（hook 沒有人能回答，只會卡到逾時）
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const git = (args, timeout = 5000) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8', env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!env.GIT_SSH_COMMAND && !git(['config', 'core.sshCommand']).stdout.trim()) {
    env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'; // 使用者自訂過 SSH 指令就不覆蓋
  }

  if (git(['rev-parse', '--is-inside-work-tree']).stdout.trim() !== 'true') process.exit(0);
  const upstream = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (upstream.status !== 0) process.exit(0); // 目前分支沒有追蹤遠端
  if (git(['fetch', '--quiet'], FETCH_TIMEOUT_MS).status !== 0) process.exit(0); // 離線、需要登入、逾時

  const [ahead, behind] = git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']).stdout.trim().split(/\s+/).map(Number);
  if (!behind) process.exit(0);

  const up = upstream.stdout.trim();
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const log = git(['log', '--oneline', '-n', String(MAX_LOG), 'HEAD..@{u}']).stdout.trim();
  const diverged = ahead ? `，而且本機有 ${ahead} 個 commit 還沒 push（兩邊已經分岔）` : '';
  const message = [
    `⚠️ 目前分支 ${branch} 落後遠端 ${up} ${behind} 個 commit${diverged}（session 開始時自動 git fetch 的結果）。`,
    '依專案規則（shared.md「與遠端同步」）：開始任何會修改檔案的工作前，先停下來回報使用者，不要在舊的基礎上開工。',
    `遠端的新 commit${behind > MAX_LOG ? `（最新 ${MAX_LOG} 個）` : ''}：`,
    log,
    '',
    `⚠️ Branch ${branch} is ${behind} commit(s) behind ${up}${ahead ? `, and ${ahead} local commit(s) are not pushed (diverged)` : ''} (git fetch at session start).`,
    'Project rule (shared.md, "sync with the remote"): before any work that changes files, stop and report to the user. Do not build on the old base.',
  ].join('\n');

  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: message } }));
} catch {
  // 提醒型 hook：任何錯誤都安靜放行，不影響 session 開始
}
process.exit(0);
