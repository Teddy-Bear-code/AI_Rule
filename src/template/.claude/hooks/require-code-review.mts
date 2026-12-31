#!/usr/bin/env node
// 改完程式、回報完成之前先做 Code Review（CLAUDE.md「溝通與交付」、docs/shared/pre-commit-review.md）。
// 實測：只有文字規則時，haiku 與 sonnet 做完小實作各 3 次都沒有做 Code Review（沒被要求 commit 時）；所以用 hook 提醒。
//
// 同一支檔案註冊在兩個時機：
//   - PostToolUse（Edit|Write|MultiEdit|NotebookEdit|edit|apply_patch）：記下這一輪改了哪些程式檔（文件不算），存在系統暫存資料夾、依 session 分開
//   - Stop：這一輪有改程式檔時
//       1) .claude/trust.json 有設 checkCommand → 先跑一次，失敗就要求修好再結束（信任階梯 L1：agent 自己驗證）
//       2) 最後的回覆沒提到 8 個面向中至少 7 個 → 要求先做 Code Review 再結束
//     兩件事一次說完，避免來回好幾輪。
// 不會無限循環：已經被這個 hook 要求繼續過一次（stop_hook_active）就放行；Claude Code 本身連續 8 次也會強制結束。
// 限制：用 Bash 改的檔案記不到；只檢查回覆有沒有提到 8 個面向，不判斷審查做得好不好。出錯一律放行。
// Cursor CLI 不會執行 Stop hook（2026-11-29 實測；2026-12-01 再測，Cursor 原生的 stop 也不會），傳來的事件名稱也是 postToolUse（小寫開頭），
//   所以這支在 Cursor 沒有作用：commit 時 pre-commit 會跑 checkCommand，並由 scripts/check-review.mjs 要求 agent 先做 Code Review。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_input?: { file_path?: string; filePath?: string; notebook_path?: string; patch?: string };
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  // Grok Build 的 Stop 只給 camelCase（其他欄位有 snake_case 的別名）
  stopHookActive?: boolean;
  lastAssistantMessage?: string;
}

// 文件不需要 Code Review（與 scripts/check-staged-code.mjs 的 DOCS 相同）
const DOCS = /\.(md|mdc|markdown|mdx|txt|rst|adoc)$/i;
// 每個面向接受中英文說法；回覆提到至少 MIN_ASPECTS 個才算有審查
const ASPECTS = [/耦合|coupling/i, /冪等|idempoten/i, /併發|concurren/i, /孤兒|orphan/i, /重造輪子|reinvent/i, /bug/i, /資安|security/i, /風險|risk/i];
const MIN_ASPECTS = 7;

function readInput(): HookInput {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

const stateFile = (sessionId: string | undefined) =>
  path.join(os.tmpdir(), 'claude-code-review', `${String(sessionId || 'unknown').replace(/[^\w-]/g, '_')}.json`);

function readEdited(file: string): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function clear(file: string) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // 刪不掉也不影響下一輪：下次 Stop 會再判斷一次
  }
}

/** PostToolUse：記下改過的程式檔 */
function recordEdit(input: HookInput) {
  const ti = input.tool_input;
  // Grok Build 的 opencode 用 filePath；codex 的 apply_patch 把路徑寫在 patch 裡
  const patched = [...String(ti?.patch ?? '').matchAll(/^[ \t]*\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)].map((m) => m[1].trim());
  const file = stateFile(input.session_id);
  const edited = readEdited(file);
  const added = [ti?.file_path ?? ti?.filePath ?? ti?.notebook_path, ...patched].filter((p): p is string => typeof p === 'string' && p !== '' && !DOCS.test(p) && !edited.includes(p));
  if (!added.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([...edited, ...new Set(added)]));
}

/**
 * trust.json 的 checkCommand（沒設、讀不到 → null）；設定讀取與 scripts/trust.mjs 相同。
 * 相依還沒裝、而且不是 L2 以上的信任模式 → 不跑（跑不起來只會一直要求「修好」，與 trust.mjs check 的判斷相同）
 */
async function checkCommand(root: string): Promise<string | null> {
  try {
    const { readConfig, dependenciesMissing, checkRequired }: typeof import('../../scripts/trust.mjs') = await import(new URL('../../scripts/trust.mjs', import.meta.url).href);
    const { config } = readConfig(root);
    if (!config.checkCommand) return null;
    if (dependenciesMissing?.(root, config.checkCommand) && !checkRequired?.(config)) return null;
    return config.checkCommand;
  } catch {
    return null;
  }
}

/** 跑 checkCommand；通過回傳 null，失敗回傳輸出的最後幾行 */
function runCheck(root: string, command: string): string | null {
  const r = spawnSync(command, { cwd: root, shell: true, encoding: 'utf8', timeout: 9 * 60 * 1000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (r.status === 0) return null;
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-30).join('\n');
  return tail || (r.error ? String(r.error.message) : `結束碼 ${r.status}`);
}

/** Stop：有改程式檔、檢查失敗或回覆沒有審查結果 → 要求繼續 */
async function checkReview(input: HookInput) {
  const file = stateFile(input.session_id);
  const edited = readEdited(file);
  if (!edited.length) return;
  if (input.stop_hook_active ?? input.stopHookActive) return clear(file);
  const reply = String(input.last_assistant_message ?? input.lastAssistantMessage ?? '');
  const reviewed = ASPECTS.filter((re) => re.test(reply)).length >= MIN_ASPECTS;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const command = await checkCommand(root);
  const failed = command ? runCheck(root, command) : null;
  if (reviewed && !failed) return clear(file);
  const rel = (p: string) => {
    const r = path.relative(root, p);
    return !r || r.startsWith('..') || path.isAbsolute(r) ? p : r;
  };
  const shown = edited.slice(0, 5).map(rel).join('、');
  const more = edited.length > 5 ? ` 等 ${edited.length} 個檔案` : '';
  const parts: string[] = [];
  if (failed) {
    parts.push(
      `這一輪改了程式（${shown}${more}），檢查沒有通過（${command}）。先修好再回報完成；不可以為了通過而跳過測試、加 eslint-disable / @ts-ignore 或放寬門檻。輸出最後幾行：\n${failed}\n` +
        ` / Checks failed (${command}). Fix them before reporting done; do not skip tests, add eslint-disable / @ts-ignore, or loosen thresholds to pass.`,
    );
  }
  if (!reviewed) {
    parts.push(
      `這一輪改了程式（${shown}${more}），回報完成之前要先做 Code Review（CLAUDE.md「溝通與交付」）：` +
        '依 .claude/docs/shared/pre-commit-review.md 審查耦合、冪等、高併發、孤兒、重造輪子、BUG、資安、風險，並照「依改動類型加查」查；疑似問題先驗證屬實才修，修完重跑驗證；' +
        '回覆列出這 8 項的結果（含沒發現問題的面向）。' +
        ' / You changed code; before reporting done, review it for coupling, idempotency, concurrency, orphans, reinventing the wheel, bugs, security, and risks, plus the extra checks by type of change; verify problems before fixing; list the results for all 8.',
    );
  }
  process.stdout.write(JSON.stringify({ decision: 'block', reason: parts.join('\n\n') }));
}

try {
  const input = readInput();
  if (input.hook_event_name === 'Stop') await checkReview(input);
  else if (input.hook_event_name === 'PostToolUse') recordEdit(input);
} catch {
  // fail-open：hook 出錯不能卡住使用者
}
process.exit(0);
