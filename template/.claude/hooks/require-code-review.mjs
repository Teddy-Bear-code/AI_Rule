#!/usr/bin/env node
// 改完程式、回報完成之前先做 Code Review（CLAUDE.md「溝通與交付」、docs/shared/pre-commit-review.md）。
// 實測：只有文字規則時，haiku 與 sonnet 做完小實作各 3 次都沒有做 6 面向審查（沒被要求 commit 時）；所以用 hook 提醒。
//
// 同一支檔案註冊在兩個時機：
//   - PostToolUse（Edit|Write|MultiEdit|NotebookEdit）：記下這一輪改了哪些程式檔（文件不算），存在系統暫存資料夾、依 session 分開
//   - Stop：這一輪有改程式檔，但最後的回覆沒提到 6 個面向中至少 5 個 → 要求先做 Code Review 再結束
// 不會無限循環：已經被這個 hook 要求繼續過一次（stop_hook_active）就放行；Claude Code 本身連續 8 次也會強制結束。
// 限制：用 Bash 改的檔案記不到；只檢查回覆有沒有提到 6 個面向，不判斷審查做得好不好。出錯一律放行。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 文件不需要 Code Review（與 scripts/check-staged-code.mjs 的 DOCS 相同）
const DOCS = /\.(md|mdc|markdown|mdx|txt|rst|adoc)$/i;
// 每個面向接受中英文說法；回覆提到至少 MIN_ASPECTS 個才算有審查
const ASPECTS = [/耦合|coupling/i, /冪等|idempoten/i, /孤兒|orphan/i, /重造輪子|reinvent/i, /bug/i, /風險|risk/i];
const MIN_ASPECTS = 5;

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

const stateFile = (sessionId) =>
  path.join(os.tmpdir(), 'claude-code-review', `${String(sessionId || 'unknown').replace(/[^\w-]/g, '_')}.json`);

function readEdited(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function clear(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // 刪不掉也不影響下一輪：下次 Stop 會再判斷一次
  }
}

/** PostToolUse：記下改過的程式檔 */
function recordEdit(input) {
  const p = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (typeof p !== 'string' || !p || DOCS.test(p)) return;
  const file = stateFile(input.session_id);
  const edited = readEdited(file);
  if (edited.includes(p)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...edited, p]));
}

/** Stop：有改程式檔、回覆卻沒有審查結果 → 要求繼續 */
function checkReview(input) {
  const file = stateFile(input.session_id);
  const edited = readEdited(file);
  if (!edited.length) return;
  const reply = String(input.last_assistant_message ?? '');
  const reviewed = ASPECTS.filter((re) => re.test(reply)).length >= MIN_ASPECTS;
  if (reviewed || input.stop_hook_active) return clear(file);
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const rel = (p) => {
    const r = path.relative(root, p);
    return !r || r.startsWith('..') || path.isAbsolute(r) ? p : r;
  };
  const shown = edited.slice(0, 5).map(rel).join('、');
  const more = edited.length > 5 ? ` 等 ${edited.length} 個檔案` : '';
  const reason =
    `這一輪改了程式（${shown}${more}），回報完成之前要先做 Code Review（CLAUDE.md「溝通與交付」）：` +
    '依 .claude/docs/shared/pre-commit-review.md 審查耦合、冪等、孤兒、重造輪子、BUG、風險；疑似問題先驗證屬實才修，修完重跑驗證；' +
    '回覆列出這 6 項的結果（含沒發現問題的面向）。' +
    ' / You changed code; before reporting done, review it for coupling, idempotency, orphans, reinventing the wheel, bugs, and risks; verify problems before fixing; list the results for all 6.';
  process.stdout.write(JSON.stringify({ decision: 'block', reason }));
}

try {
  const input = readInput();
  if (input.hook_event_name === 'Stop') checkReview(input);
  else if (input.hook_event_name === 'PostToolUse') recordEdit(input);
} catch {
  // fail-open：hook 出錯不能卡住使用者
}
process.exit(0);
