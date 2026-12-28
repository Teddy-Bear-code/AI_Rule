#!/usr/bin/env node
// PostToolUse hook（matcher: Edit|Write|MultiEdit|edit|apply_patch）
// Claude 改完 CLAUDE.md 或 .claude/rules|docs|skills 之後，自動執行 scripts/sync-cursor-rules.mjs，
// 讓 Cursor 的 .cursor/rules 立刻跟上（Single Source of Truth，不依賴 AI 記得要同步）。
// 同步結果（含大小超標、手動修改衝突）以 additionalContext 回給 Claude；任何錯誤都不阻擋編輯。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

interface PostToolUseInput {
  cwd?: string;
  tool_input?: { file_path?: string; filePath?: string; patch?: string };
}

const WATCHED = /^(CLAUDE\.md|\.claude\/(rules|docs|skills)\/.+\.md)$/;

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

try {
  const input: PostToolUseInput = JSON.parse(readStdin() || '{}');
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const ti = input.tool_input ?? {};
  // Grok Build 的 opencode 用 filePath；codex 的 apply_patch 把路徑寫在 patch 裡
  const files = [String(ti.file_path ?? ti.filePath ?? ''), ...[...String(ti.patch ?? '').matchAll(/^[ \t]*\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)].map((m) => m[1].trim())];
  const rel = files.filter(Boolean).map((f) => path.relative(root, path.resolve(root, f)).split(path.sep).join('/')).find((f) => WATCHED.test(f));
  if (!rel) process.exit(0);

  const script = path.join(root, 'scripts', 'sync-cursor-rules.mjs');
  if (!fs.existsSync(script)) process.exit(0);

  const r = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', timeout: 20000 });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  const ok = r.status === 0;
  const summary = ok
    ? `已自動同步 .cursor/（因為改了 ${rel}） / Synced .cursor/ after editing ${rel}: ${output.split('\n').pop()}`
    : `⚠ 改了 ${rel}，自動同步 .cursor/ 有問題，請處理後回報使用者 / Syncing .cursor/ after editing ${rel} failed; fix it and report to the user:\n${output}`;

  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: summary } }),
  );
} catch {
  // 同步型 hook：任何錯誤都安靜放行；commit 前的 --check 會再擋一次
  process.exit(0);
}
