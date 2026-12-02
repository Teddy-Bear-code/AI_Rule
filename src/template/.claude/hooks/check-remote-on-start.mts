#!/usr/bin/env node
// SessionStart hook：session 開始時自動 git fetch，本機落後遠端就提醒 AI（shared.md「與遠端同步」）。
// 實測：只有文字規則時，AI 2 次都沒有先 fetch，直接在舊進度上改檔案；所以用 hook 把「現況」直接告訴 AI。
//
// 行為：
//   - 範本的 git hooks 沒啟用（沒設 core.hooksPath）→ 提醒 AI 告訴使用者怎麼啟用（2026-11-29：使用者的 4 個專案都沒設，
//     commit 時的機密掃描、AI 署名檢查、信任階梯的證據全都沒有執行）
//   - trust.json 的 checkCommand 沒填、但 package.json 有檢查用的 script → 提醒 AI 告訴使用者建議值
//   - 落後遠端 → 用 additionalContext 告訴 AI 落後幾個 commit、遠端新 commit 清單，並要求先停下來回報
//   - 已是最新、只領先（還沒 push）→ 不輸出
//   - 不是 git repo、目前分支沒有追蹤遠端、fetch 失敗（離線、需要登入、逾時）→ 安靜略過，不卡住 session
// 限制：SessionStart hook 只能「告知」不能「阻擋」，AI 收到後仍要照規則停下來。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

interface SessionStartInput {
  cwd?: string;
}

const FETCH_TIMEOUT_MS = 8000;
const MAX_LOG = 10;

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 防護沒設好時的提醒：git hooks 沒啟用、checkCommand 沒填（2026-12-02 實測：沒填時 3 次有 1 次改壞了還回報通過）。
 * 判斷與 scripts/trust.mjs 共用，讀不到（舊專案只升級了部分檔案）就不提醒
 */
async function setupWarnings(root: string): Promise<string[]> {
  try {
    const trust: typeof import('../../scripts/trust.mjs') = await import(new URL('../../scripts/trust.mjs', import.meta.url).href);
    const hint = trust.checkCommandHint?.(root); // 舊版 trust.mjs 沒有這個函式
    return [trust.gitHooksActive(root) === false ? `⚠️ ${trust.HOOKS_HINT}` : null, hint ? `⚠️ ${hint}` : null].filter((m): m is string => !!m);
  } catch {
    return [];
  }
}

const messages: string[] = [];
// 防護沒設好的提醒也用 systemMessage 直接顯示給使用者：只交給 AI 轉告，2026-12-02 實測 3 次只轉告 1 次
let userMessage = '';
const emit = () => {
  if (messages.length) {
    process.stdout.write(JSON.stringify({ ...(userMessage && { systemMessage: userMessage }), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: messages.join('\n\n') } }));
  }
  process.exit(0);
};

try {
  let input: SessionStartInput = {};
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    // 輸入不是 JSON 也照樣檢查目前目錄
  }
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const warnings = await setupWarnings(root);
  messages.push(...warnings);
  userMessage = warnings.join('\n\n');

  // 不讓 git 跳出輸入帳密 / passphrase 的提示（hook 沒有人能回答，只會卡到逾時）
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const git = (args: string[], timeout = 5000) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8', env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!env.GIT_SSH_COMMAND && !git(['config', 'core.sshCommand']).stdout.trim()) {
    env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'; // 使用者自訂過 SSH 指令就不覆蓋
  }

  if (git(['rev-parse', '--is-inside-work-tree']).stdout.trim() !== 'true') emit();
  const upstream = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (upstream.status !== 0) emit(); // 目前分支沒有追蹤遠端
  if (git(['fetch', '--quiet'], FETCH_TIMEOUT_MS).status !== 0) emit(); // 離線、需要登入、逾時

  const [ahead, behind] = git(['rev-list', '--left-right', '--count', 'HEAD...@{u}']).stdout.trim().split(/\s+/).map(Number);
  if (!behind) emit();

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
  messages.push(message);
} catch {
  // 提醒型 hook：任何錯誤都安靜放行，不影響 session 開始
}
emit();
