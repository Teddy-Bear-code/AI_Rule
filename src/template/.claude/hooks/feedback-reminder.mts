#!/usr/bin/env node
// UserPromptSubmit hook：使用者重複糾正、或手動貼錯誤 log 時，提醒 AI 照「踩坑回饋」提議程式化的做法（CLAUDE.md「踩坑回饋」）；
//   又手動交代一次同一套流程時，提醒 AI 提議寫成 skill（rules-maintenance.md「什麼時候寫成 skill」）。
// 實測（2026-11-30，haiku，隔離使用者規則）：CLAUDE.md 已經寫了「同一類錯第二次 → 先提議寫進結構」，
//   但使用者第二次糾正 console.log 時，9 次只有 1 次提議加檢查（還有 2 次記到 AI 個人 memory）；
//   使用者第二次手動貼 log 時，9 次都沒有提議讓 AI 自己讀 log。所以用 hook 在當下提醒。
//
// 只附加提醒（additionalContext），不擋任何東西；偵測刻意從嚴，寧可漏提醒也不要每句話都提醒。出錯一律放行。
// 限制：用文字比對，看不懂換句話說的糾正；Cursor 沒有對應的時機，只能靠文字規則。
import fs from 'node:fs';

interface UserPromptSubmitInput {
  prompt?: string;
}

// 重複糾正：「之前說過」「第二次了」「又用了」這類說法（單獨一個「又」不算，太常見）
const REPEAT =
  /之前(就|已經)?(有)?(說|講|提|交代)過|上次(也|就)?(說|講|提)過|(已經|這是)第\s*[二三四五2-5]\s*次|說過(了|很多次|不要)|又(犯|錯|忘了|用了|在用|寫了|把)|一直(犯|用|寫)同|told you (before|already)|already told you|said (this|that) before|same mistake again/i;
// 錯誤 log：堆疊、例外、ERROR 等特徵行
const LOG_LINE = /^\s*at\s+\S+.*[(:]\S*\d+|Traceback \(most recent call last\)|^\s*File ".*", line \d+|\b\w*(Error|Exception)\b:|\[(ERROR|FATAL)\]|\bERROR\b/;
const MIN_LOG_LINES = 2;
// 重複交代同一套流程：3 個以上的編號步驟，加上「再講一次」「跟上次一樣」「之前教過」這類說法
// （2026-11-30 實測：使用者第 2 次手動交代 5 步驟的流程，15 次都只是照做，0 次提議寫成 skill）
const STEP_LINE = /^\s*\d+\s*[.、)）]\s*\S/;
const MIN_STEPS = 3;
const AGAIN =
  /(再|重新)(講|說|交代|列|教)(你)?(一)?(次|遍)|(跟|和|照)(上次|上週|之前|以前)(一樣|那樣)|(上次|上週|之前|昨天|以前)[^。\n]{0,20}(講|說|交代|教|列)(過|給你)|又要(做|跑|整理|發)|每(次|週|天|個月)都要|same (steps|as (last time|before))|\bagain\b/i;
// 其他 agent（subagent）的回報會以使用者訊息的形式送進來，不是使用者說的話（2026-12-01：研究 agent 的回報被當成「又交代一次流程」）
const FROM_AGENT = /<agent-message\b|\[Subagent hand-back\]/;

function readInput(): UserPromptSubmitInput {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

try {
  const prompt = String(readInput().prompt ?? '');
  if (FROM_AGENT.test(prompt)) process.exit(0);
  const notes: string[] = [];
  if (REPEAT.test(prompt)) {
    notes.push(
      '使用者在重複糾正同一類錯誤。修好之後，回報時要附**一個程式化的提議**，讓這類錯寫不出來或 commit 前就被擋：' +
        'project-rules.json 的 code 規則（附 bad / good 例子）、lint 規則、型別或共用 helper；使用者同意才改。' +
        '紀錄要寫在 repo（gotchas / rules），不要只記在 AI 的個人 memory（CLAUDE.md「踩坑回饋」）。' +
        ' / The user is correcting the same kind of mistake again: after fixing it, propose one programmatic check (a project-rules.json code rule with bad / good examples, a lint rule, a type or shared helper); change it only after the user agrees. Record it in the repo, not only in your personal memory.',
    );
  }
  const logLines = prompt.split(/\r?\n/).filter((l) => LOG_LINE.test(l)).length;
  if (logLines >= MIN_LOG_LINES) {
    notes.push(
      '使用者手動貼了錯誤 log。處理完之後，提議一個讓你下次能自己讀到 log 的做法（例：dev server 的輸出寫進 log 檔、讀 log 的指令或腳本），' +
        '不要讓使用者一直手動搬資料；使用者同意才改。' +
        ' / The user pasted an error log by hand: after handling it, propose a way for you to read the logs yourself next time (e.g. write the dev server output to a log file, a command or script to read it); change it only after the user agrees.',
    );
  }
  const steps = prompt.split(/\r?\n/).filter((l) => STEP_LINE.test(l)).length;
  if (steps >= MIN_STEPS && AGAIN.test(prompt)) {
    notes.push(
      '使用者又手動交代了一次同一套多步驟流程。照做完之後，提議把它寫成 skill（.claude/skills/<名稱>/SKILL.md，寫什麼時候用、照什麼順序、怎麼判讀結果），' +
        '能確定判斷的步驟（例：列出 commit、改版號、跑測試）寫成 scripts/ 的腳本，skill 只負責呼叫與判讀；使用者同意才建立（rules-maintenance.md「什麼時候寫成 skill」）。' +
        ' / The user walked you through the same multi-step procedure again: after doing it, propose turning it into a skill (.claude/skills/<name>/SKILL.md: when to use it, the order, how to read the results), with the deterministic steps as scripts in scripts/ that the skill calls; create it only after the user agrees.',
    );
  }
  if (notes.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: notes.join('\n') } }));
} catch {
  // fail-open：hook 出錯不能卡住使用者
}
process.exit(0);
