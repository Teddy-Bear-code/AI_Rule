#!/usr/bin/env node
/**
 * 檢查 commit message 有沒有 AI 署名（CLAUDE.md FORBIDDEN #2）。由 scripts/git-hooks/commit-msg 呼叫。
 *
 * 用法：node scripts/check-commit-msg.mjs <commit message 檔案>
 * 擋：Co-Authored-By 是 AI 工具、"Generated with/by <AI 工具>"、Anthropic 的 noreply 信箱。
 * 不擋：主旨或內文正常提到工具名稱（例：「docs: 說明 Claude Code 設定」）。
 */
import fs from 'node:fs';

const AI = '(claude|anthropic|copilot|cursor|chatgpt|openai|gpt-?\\d*|gemini|codex|devin|aider|windsurf|codeium)';
const RULES = [
  { re: new RegExp(`^co-authored-by:.*\\b${AI}\\b`, 'im'), label: 'Co-Authored-By AI 工具' },
  { re: new RegExp(`\\bgenerated\\s+(with|by)\\b.*\\b${AI}\\b`, 'im'), label: 'Generated with / by AI 工具' },
  { re: /noreply@anthropic\.com/i, label: 'Anthropic noreply 信箱' },
];

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/check-commit-msg.mjs <commit message 檔案>');
  process.exit(2);
}

// git 會在 commit-msg 之後才去掉 # 註解行（verbose 模式的 diff 也在註解裡），先排除避免誤判
const message = fs
  .readFileSync(file, 'utf8')
  .replace(/\r\n/g, '\n')
  .split('\n')
  .filter((line) => !line.startsWith('#'))
  .join('\n');

const hits = RULES.filter((r) => r.re.test(message));
if (hits.length) {
  console.error(`✗ commit message 含有 AI 署名（${hits.map((h) => h.label).join('、')}），commit 已取消。`);
  console.error('  專案規則禁止在 commit 加任何 AI 署名（CLAUDE.md FORBIDDEN #2），請移除後再 commit。');
  console.error('✗ The commit message contains AI attribution. Commit cancelled. Remove it and commit again (CLAUDE.md FORBIDDEN #2).');
  process.exit(1);
}
