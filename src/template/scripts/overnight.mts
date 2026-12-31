#!/usr/bin/env node
/**
 * 整夜執行：照 todos.md 的任務一個一個做，早上只看「等你決定」。說明見 .claude/docs/shared/overnight.md。
 *
 * 用法：
 *   node scripts/overnight.mjs [--until 07:00] [--max-tasks N] [--dry-run]   睡前執行（--dry-run 只列出會做哪些任務）
 *   node scripts/overnight.mjs report [--run <id>]                           早上看報告（預設最近一次）
 *
 * 每個任務：獨立 worktree 與分支 agent/<編號>-<hash> → claude -p 做事（不跳過權限確認：沒人能按同意，one-way door 會被擋下）
 * → 腳本自己跑 checkCommand（不採信 agent 說通過）→ 唯讀 reviewer 審查 → 依信任模式留分支 / 開 PR / 合併 → 記進 .git/trust-ledger.jsonl。
 * 全部做完後，把留下來的分支與 PR 合起來再測一次（各自通過，合起來不一定）。
 * 設定在 .claude/trust.json 的 overnight；CLAUDE_BIN 指定 claude 的路徑。OVERNIGHT_CLAUDE_BIN 只給測試用（一支代替 claude 的 node 腳本）。
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendLedger, checkRequired, dependenciesMissing, detectForge, evidence, forgeCli, ledgerPath, prInfo, readConfig, readLedger, sampleCandidates, sampleReminder, suggestion } from './trust.mjs';
import type { Bilingual, BlockedEntry, CombinedEntry, Forge, LedgerEntry, OvernightEntry, SpawnResult, Target, TaskEntry, TaskStatus, TrustConfig } from './trust.mjs';

interface TodoItem {
  n: number;
  open: boolean;
  title: string;
  detail: string[];
}

export interface TodoTask extends TodoItem {
  body: string;
  verify: string | undefined;
  id: string;
}

interface Denial {
  tool_name: string;
  tool_input?: { command?: string; file_path?: string };
}

interface ClaudeOptions {
  model?: string;
  minutes: number;
  permissionMode?: string;
  allowedTools?: string;
  env?: Record<string, string>;
}

type ClaudeResult = { error: Bilingual; text?: undefined } | { error?: undefined; text: string; denials: Denial[]; timedOut: boolean; isError: boolean; raw?: string };

interface BaseBranch {
  name: string | null;
  ref: string;
}

type TaskDraft = Omit<TaskEntry, 'at' | 'status'> & { status?: TaskStatus };

export type TaskResult = Omit<TaskEntry, 'at'>;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TODOS = 'todos.md';
// 這些狀態做過就不再重做；要重做就改寫任務文字（hash 會變）
const FINAL = new Set(['branch', 'pr', 'merged', 'no-change', 'needs-review']);
const say = (...lines: string[]) => console.log(lines.join('\n'));

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : null;
}
const sh = (cwd: string, command: string, timeout = 30 * 60 * 1000) => spawnSync(command, { cwd, shell: true, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const hash = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);

/** todos.md：「1. [ ] 任務」；[x] 完成、[-] 取消的跳過；縮排的下一行（例：完成條件）併進同一個任務 */
export function parseTodos(text: string): TodoTask[] {
  const tasks: TodoItem[] = [];
  let cur: TodoItem | null = null;
  // <!-- --> 裡的是範例或暫時不做的，不算任務
  for (const line of text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const m = line.match(/^(\d+)\.\s+\[( |x|X|-)\]\s+(.+)$/);
    if (m) {
      cur = { n: Number(m[1]), open: m[2] === ' ', title: m[3].trim(), detail: [] };
      tasks.push(cur);
    } else if (cur && /^\s{2,}\S/.test(line)) cur.detail.push(line.trim());
    else if (line.trim()) cur = null;
  }
  return tasks.map((t) => {
    const body = [t.title, ...t.detail].join('\n');
    // 「驗證：<指令>」：完成條件寫成可以檢查的指令，由腳本自己跑（pstack：a duration is not a finish condition）
    const verify = t.detail.map((d) => d.match(/^(?:驗證|Verify)\s*[:：]\s*(.+)$/i)?.[1].trim()).find(Boolean);
    return { ...t, body, verify, id: `${t.n}-${hash(body)}` };
  });
}

/** 還要做的任務：沒打勾、而且之前沒有做完（中斷、出錯的會重做） */
export function pendingTasks(tasks: TodoTask[], ledger: LedgerEntry[]): TodoTask[] {
  const done = new Set(ledger.filter((e): e is TaskEntry => e.type === 'task' && FINAL.has(e.status)).map((e) => e.id));
  return tasks.filter((t) => t.open && !done.has(t.id));
}

/**
 * 回覆裡「## 等你決定」那一段，整段原樣保留（agent 常用小標題與多行說明，逐行拆開會變成碎片，2026-11-30 實測）；寫「無」就是空字串
 */
export function decisionsFromReply(text?: string | null): string {
  const m = String(text ?? '').match(/^##\s*(?:🙋\s*)?(?:等你決定|Waiting on you)[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im);
  const block = m?.[1].trim() ?? '';
  return /^(?:[-*]\s*)?(無|沒有|none|n\/a)[。.]?$/i.test(block) ? '' : block;
}

const section = (text: string, re: string): string => String(text ?? '').match(new RegExp(`^##\\s*${re}[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'im'))?.[1].trim() ?? '';

/** reviewer 回覆的第一行：PASS、PASS+NOTES（記成 PASS）、FAIL；其他都不算通過 */
export function verdictOf(text?: string | null): 'PASS' | 'FAIL' | 'UNKNOWN' {
  const first = String(text ?? '').split('\n').map((l) => l.replace(/[*`#]/g, '').trim()).find(Boolean) ?? '';
  const m = first.match(/^(PASS\+NOTES|PASS|FAIL)\b/i);
  return m ? (m[1].toUpperCase() === 'FAIL' ? 'FAIL' : 'PASS') : 'UNKNOWN';
}

/** --until 07:00：今天已經過了就是明天 */
export function deadline(until?: string, now = new Date()): Date | null {
  if (!until) return null;
  const m = String(until).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) throw new Error(`--until 格式是 HH:MM（例 07:00） / --until must be HH:MM: ${until}`);
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}

function claudeBin(): { cmd: string; pre: string[] } {
  if (process.env.OVERNIGHT_CLAUDE_BIN) return { cmd: process.execPath, pre: [process.env.OVERNIGHT_CLAUDE_BIN] };
  return { cmd: process.env.CLAUDE_BIN || 'claude', pre: [] };
}

/** claude -p（--output-format json）：{ text, denials, error, timedOut } */
function claude(cwd: string, prompt: string, { model, minutes, permissionMode, allowedTools, env = {} }: ClaudeOptions): ClaudeResult {
  const { cmd, pre } = claudeBin();
  const args = [...pre, '-p', '--output-format', 'json'];
  if (model) args.push('--model', model);
  if (permissionMode) args.push('--permission-mode', permissionMode);
  if (allowedTools) args.push('--allowedTools', allowedTools);
  const r: SpawnResult = spawnSync(cmd, args, { cwd, input: prompt, encoding: 'utf8', timeout: minutes * 60 * 1000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error?.code === 'ENOENT') return { error: `找不到 claude（${cmd}）：安裝 Claude Code CLI，或用 CLAUDE_BIN 指定路徑 / claude not found; set CLAUDE_BIN` };
  const timedOut = r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM';
  try {
    const j = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
    return { text: String(j.result ?? ''), denials: j.permission_denials ?? [], timedOut, isError: j.is_error === true };
  } catch {
    return { text: r.stdout ?? '', denials: [], timedOut, isError: true, raw: (r.stderr || r.stdout || '').slice(-500) };
  }
}

const workerPrompt = (task: TodoTask, branch: string, config: TrustConfig) => `你在「整夜執行」：沒有人可以回答問題或按同意。 / You are in an unattended overnight run: nobody can answer or approve.

任務（todos.md 第 ${task.n} 項） / Task:
${task.body}

做法 / How（參考 pstack 的 autonomous-run）:
- 照 CLAUDE.md 與 .claude/rules 做，只做這個任務；每一步做證據支持的最小改動，用實際的結果驗證（跑起來、讀輸出），「能編譯」不算證據
- ${task.verify ? `完成條件：\`${task.verify}\` 通過（腳本最後會自己再跑一次）` : '完成條件照任務寫的；寫不清楚就停下來，寫進「等你決定」'}；不可以放寬完成條件來宣告完成
- 改完程式要驗證${config.checkCommand ? `（checkCommand：${config.checkCommand}）` : ''}並修到通過；改 UI 或 API 就用 verify-app 收集證據
- 可以回頭的事自己做完，不要留給人；只把不可逆的事、只有使用者能決定的偏好或產品取捨、真的卡住的地方寫進「等你決定」
- commit 到目前的分支 ${branch}（訊息照 Conventional Commits，不加 AI 署名）；不要 push、不要開 PR、不要切換分支
- one-way door（deploy、刪資料、push 到 main、裝套件、對外發訊息）被擋下時不要換寫法繞過，寫進「等你決定」，先把其他能做的做完
- 最後的回覆用這四段 / End with exactly these sections:
## 做了什麼
## 證據
## 決策紀錄
（表格：決定 | 理由 | 證據 | 結果；每個不明顯的選擇一列，讓早上看的人稽核決定、不用重讀整個過程）
## 等你決定
（沒有就寫「無」；每一項寫：要做什麼、為什麼、你的建議、風險）`;

const reviewerPrompt = (task: TodoTask, baseSha: string | null, check: string | undefined) => `你是獨立審查員，不是寫這段程式的人：先讀 .claude/agents/reviewer.md，完全照它做（唯讀，不改任何檔案）。 / You are the independent reviewer defined in .claude/agents/reviewer.md (read-only).
審查這個分支相對 ${baseSha} 的變更：git diff ${baseSha}...HEAD，再查改到的函式的呼叫端。
任務 / Task: ${task.body}
腳本已經跑過 checkCommand：${check ?? '沒有設定'}
回覆第一行只寫 PASS、PASS+NOTES 或 FAIL。 / The first line of your reply must be PASS, PASS+NOTES or FAIL.`;

function defaultBranch(root: string): BaseBranch {
  const remote = git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (remote) return { name: remote.replace(/^origin\//, ''), ref: remote };
  // git init 加 remote add 建的 repo 沒有 origin/HEAD：本機的 main 不會跟著 fetch 更新，先用遠端的
  for (const b of ['main', 'master']) if (git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`])) return { name: b, ref: `origin/${b}` };
  for (const b of ['main', 'master']) if (git(root, ['rev-parse', '--verify', '--quiet', b])) return { name: b, ref: b };
  return { name: git(root, ['rev-parse', '--abbrev-ref', 'HEAD']), ref: 'HEAD' };
}

const UNPUSHED = (n: number) => `⚠ 本機的 main 有 ${n} 個 commit 還沒 push，任務從遠端的 main 開始，不會包含這些 / ${n} unpushed commit(s) on local main are not in the tasks`;

/** 本機的 main 比遠端多幾個 commit；沒有遠端、或沒有本機的 main 就是 0 */
function unpushed(root: string): number {
  const { name, ref } = defaultBranch(root);
  return ref.startsWith('origin/') ? Number(git(root, ['rev-list', '--count', `${ref}..refs/heads/${name}`]) ?? 0) : 0;
}

/** worktree 放在專案旁邊（<專案>.overnight/），不動使用者目前的工作目錄 */
const worktreeDir = (root: string, id: string) => path.join(path.dirname(root), `${path.basename(root)}.overnight`, id);
const label = (c: Target) => (c.mode === 'ladder' ? `ladder L${c.level}` : c.mode);

function openPr(root: string, forge: Forge, wt: string, branch: string, base: string, task: TodoTask, summary: string): { pr: number; url: string } {
  if (git(wt, ['push', '-q', '-u', 'origin', branch]) === null) throw new Error(`push ${branch} 失敗 / push failed`);
  const title = task.title.slice(0, 70);
  const body = `整夜執行：todos.md 第 ${task.n} 項 / Overnight run: todos.md #${task.n}\n\n${summary}`;
  const out = forge === 'gitlab'
    ? forgeCli(wt, forge, ['mr', 'create', '--source-branch', branch, '--target-branch', base, '--title', title, '--description', body, '--yes'])
    : forgeCli(wt, forge, ['pr', 'create', '--head', branch, '--base', base, '--title', title, '--body', body]);
  const n = out.match(/(?:pull|merge_requests)\/(\d+)/)?.[1];
  if (!n) throw new Error(`看不出 PR 編號 / could not read the PR number: ${out.slice(0, 200)}`);
  return { pr: Number(n), url: out.split('\n').find((l) => /https?:\/\//.test(l))?.trim() ?? '' };
}

function runTask(root: string, config: TrustConfig, task: TodoTask, run: string): TaskResult {
  const o = config.overnight;
  const started = Date.now();
  const rec: TaskDraft = { type: 'task', run, id: task.id, n: task.n, title: task.title, pending: [] };
  const hasRemote = git(root, ['remote', 'get-url', 'origin']) !== null;
  if (hasRemote) git(root, ['fetch', '-q', 'origin']);
  const base = defaultBranch(root);
  const branch = `agent/${task.id}`;
  const wt = worktreeDir(root, task.id);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  if (git(root, ['worktree', 'add', '-q', '-b', branch, wt, base.ref]) === null) return { ...rec, status: 'error', error: `建不了 worktree（分支 ${branch} 已經存在？） / could not create the worktree` };
  rec.branch = branch;
  if (o.setupCommand) {
    const s = sh(wt, o.setupCommand);
    if (s.status !== 0) return { ...rec, status: 'error', worktree: wt, error: `setupCommand 失敗：${o.setupCommand}\n${(s.stderr || s.stdout).slice(-400)}` };
  }
  const baseSha = git(wt, ['rev-parse', 'HEAD']);
  const work = claude(wt, workerPrompt(task, branch, config), { model: o.model, minutes: o.taskMinutes, permissionMode: 'auto', env: { TRUST_OVERNIGHT_TASK: task.id } });
  if (work.error) return { ...rec, status: 'abort', error: work.error };
  rec.summary = section(work.text, '做了什麼').slice(0, 800) || work.text.slice(0, 800);
  rec.evidence = section(work.text, '證據').slice(0, 800);
  rec.log = section(work.text, '決策紀錄').slice(0, 2000);
  rec.decisions = decisionsFromReply(work.text).slice(0, 4000);
  for (const d of work.denials) rec.pending.push(`被拒絕的操作 / refused：${d.tool_name} ${String(d.tool_input?.command ?? d.tool_input?.file_path ?? '').slice(0, 200)}`);
  if (work.timedOut) rec.pending.push(`超過 ${o.taskMinutes} 分鐘被中止，做到一半 / stopped after ${o.taskMinutes} minutes`);
  rec.commits = Number(git(wt, ['rev-list', '--count', `${baseSha}..HEAD`]) ?? 0);
  rec.dirty = (git(wt, ['status', '--porcelain']) ?? '') !== '';
  // claude 當掉、API 錯誤、輸出看不懂：不能記成「沒有改動」（2026-11-30 實測：早上會以為沒事）
  if (work.isError && !rec.commits) {
    rec.pending.push(`claude 執行失敗 / claude failed：${String(work.raw || work.text).trim().slice(0, 300)}`);
    if (!rec.dirty) git(root, ['worktree', 'remove', '--force', wt]);
    else rec.worktree = wt;
    git(root, ['branch', '-D', branch]);
    return { ...rec, status: 'error', branch: undefined };
  }
  if (rec.dirty) rec.pending.push(`有沒有 commit 的修改留在 ${wt} / uncommitted changes left in the worktree`);
  if (rec.commits) {
    if (config.checkCommand) {
      if (dependenciesMissing(wt, config.checkCommand)) rec.check = 'skipped';
      else rec.check = sh(wt, config.checkCommand).status === 0 ? 'pass' : 'fail';
    }
    if (task.verify) rec.done = sh(wt, task.verify).status === 0 ? 'pass' : 'fail';
    // 審查用不同的模型（pstack：寫的人跟審查的人不要有同樣的盲點）
    const review = claude(wt, reviewerPrompt(task, baseSha, rec.check), { model: o.reviewModel || o.model, minutes: 20, allowedTools: 'Read,Grep,Glob,Bash(git diff:*),Bash(git log:*),Bash(git show:*),Bash(git rev-parse:*)' });
    rec.verdict = review.error ? 'UNKNOWN' : verdictOf(review.text);
    rec.review = (review.text ?? '').slice(0, 800);
  }
  rec.head = git(wt, ['rev-parse', 'HEAD']);
  rec.status = finish(root, config, task, rec, { wt, branch, base, hasRemote });
  if (!rec.dirty) git(root, ['worktree', 'remove', '--force', wt]);
  else rec.worktree = wt;
  // 沒有 commit、也沒留下修改：空分支只會讓分支清單變亂（2026-11-30 實測）
  if (!rec.commits && !rec.dirty) {
    git(root, ['branch', '-D', branch]);
    rec.branch = undefined;
  }
  rec.minutes = Math.round((Date.now() - started) / 60000);
  return rec as TaskResult;
}

/** 依結果與信任模式收尾：檢查沒過、reviewer 沒有 PASS → 留分支等人；strict / L1 → 留分支；L2 → 開 PR；L3 / 全自動 → 照 trust.mjs merge 的規則合併 */
function finish(root: string, config: TrustConfig, task: TodoTask, rec: TaskDraft, { wt, branch, base, hasRemote }: { wt: string; branch: string; base: BaseBranch; hasRemote: boolean }): TaskStatus {
  if (!rec.commits) return 'no-change';
  if (rec.check === 'fail' || rec.done === 'fail' || rec.verdict !== 'PASS') {
    rec.pending.push(
      rec.check === 'fail' ? `checkCommand 沒有通過，分支 ${branch} 留在本機 / checks failed`
        : rec.done === 'fail' ? `完成條件沒有通過（\`${task.verify}\`），分支 ${branch} 留在本機 / the finish condition failed`
          : `reviewer 沒有 PASS（${rec.verdict}），分支 ${branch} 留在本機 / no PASS from the reviewer`,
    );
    return 'needs-review';
  }
  if (rec.check === 'skipped') rec.pending.push('相依沒裝，checkCommand 沒有跑：在 trust.json 的 overnight.setupCommand 設定安裝指令 / dependencies missing; set overnight.setupCommand');
  if (!checkRequired(config)) return 'branch';
  const forge = hasRemote ? detectForge(root, config) : null;
  if (!forge) {
    rec.pending.push('沒有 remote 或判斷不出 GitHub / GitLab，分支留在本機 / no remote or forge');
    return 'branch';
  }
  try {
    const { pr, url } = openPr(root, forge, wt, branch, base.name!, task, rec.summary ?? '');
    Object.assign(rec, { pr, url });
    appendLedger({ type: 'verdict', pr, head: rec.head, result: 'PASS', agent: 'overnight-reviewer' }, root);
  } catch (e: any) {
    rec.pending.push(`開 PR 失敗，分支留在本機 / could not open a PR：${e.message.slice(0, 300)}`);
    return 'branch';
  }
  if (!(config.mode === 'auto' || config.level >= 3)) {
    rec.pending.push(`PR #${rec.pr} 等你 review 與 merge ${rec.url}`);
    return 'pr';
  }
  const m = spawnSync(process.execPath, [path.join(root, 'scripts', 'trust.mjs'), 'merge', String(rec.pr)], { cwd: root, encoding: 'utf8', timeout: 40 * 60 * 1000, windowsHide: true });
  if (m.status === 0) return 'merged';
  rec.pending.push(`PR #${rec.pr} 不能自動 merge / cannot merge automatically ${rec.url}\n${(m.stderr || m.stdout).trim().slice(0, 600)}`);
  return 'pr';
}

/**
 * 把這次留下來、各自通過的分支（留在本機的、開了 PR 還沒合併的）合到最新的 main 上再測一次。
 * 每個任務都從 main 開始做，看不到彼此的修改：A 改了函式名稱、B 新增的程式還在呼叫舊名，各自測都過、git 也沒有衝突，合起來才壞。
 * 只在用完就刪的 worktree 裡做，不動任何分支；不到兩個任務可以合就不用測，回傳 null
 */
export function combine(root: string, config: TrustConfig, results: TaskResult[], todo: Pick<TodoTask, 'id' | 'verify'>[], run: string, until: Date | null): Omit<CombinedEntry, 'at'> | null {
  // GitLab 的 merge 只是設定 auto-merge、GitHub 用 merge queue 時只是開始排隊，可能還沒進 main：還沒進的也要一起測；查不到狀態就當作還沒進
  const waiting = (r: TaskResult) => {
    const forge = r.status === 'merged' && r.pr ? detectForge(root, config) : null;
    if (!forge) return false;
    try {
      return prInfo(root, forge, String(r.pr)).state !== 'MERGED';
    } catch {
      return true;
    }
  };
  const left = results.filter((r) => r.head && r.branch && (['branch', 'pr'].includes(r.status) || waiting(r)));
  if (!left.length || left.length + results.filter((r) => r.status === 'merged' && !left.includes(r)).length < 2) return null;
  const rec: Omit<CombinedEntry, 'at'> = { type: 'combined', run, included: [], conflicts: [], check: 'none' };
  if (git(root, ['remote', 'get-url', 'origin']) !== null && git(root, ['fetch', '-q', 'origin']) === null) rec.stale = true;
  const wt = worktreeDir(root, `combined-${run}`);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  if (git(root, ['worktree', 'add', '-q', '--detach', wt, defaultBranch(root).ref]) === null) return { ...rec, check: 'skipped', error: '建不了 worktree / could not create the worktree' };
  try {
    const base = git(wt, ['rev-parse', 'HEAD'])!;
    // 用完就刪的合併：不跑專案的 hook（會記成 agent 的 commit）、不簽章
    const mergeIn = (r: TaskResult) => {
      // 上一次檢查可能改了檔案或留下產生的檔案，會擋住下一次合併；被忽略的（node_modules）留著
      git(wt, ['reset', '-q', '--hard']);
      git(wt, ['clean', '-fdq']);
      return git(wt, ['-c', `core.hooksPath=${path.join(wt, '.no-hooks')}`, 'merge', '-q', '--no-ff', '--no-gpg-sign', '-m', `combined: ${r.branch}`, r.head!]) !== null;
    };
    const verify = (tasks: TaskResult[]): Pick<CombinedEntry, 'check' | 'command' | 'output' | 'error'> => {
      const { setupCommand } = config.overnight;
      const tail = (r: { stdout?: string; stderr?: string }) => `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().slice(-600);
      if (setupCommand) {
        const s = sh(wt, setupCommand);
        if (s.status !== 0) return { check: 'skipped', error: `setupCommand 失敗 / failed：${setupCommand}`, output: tail(s) };
      }
      const commands = [config.checkCommand, ...tasks.map((r) => todo.find((t) => t.id === r.id)?.verify)].filter((c): c is string => !!c);
      if (!commands.length) return { check: 'none' };
      if (config.checkCommand && dependenciesMissing(wt, config.checkCommand)) return { check: 'skipped', error: '相依沒裝：在 trust.json 的 overnight.setupCommand 設定安裝指令 / dependencies missing; set overnight.setupCommand' };
      for (const command of new Set(commands)) {
        const r = sh(wt, command);
        if (r.status !== 0) return { check: 'fail', command, output: tail(r) };
      }
      return { check: 'pass' };
    };
    const merged: TaskResult[] = [];
    for (const r of left) {
      if (mergeIn(r)) {
        merged.push(r);
        continue;
      }
      rec.conflicts.push({ n: r.n, branch: r.branch!, files: (git(wt, ['-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=U']) ?? '').split('\n').filter(Boolean) });
      git(wt, ['merge', '--abort']);
    }
    rec.included = merged.map((r) => r.n);
    if (!merged.length) return rec;
    Object.assign(rec, verify(merged));
    if (rec.check !== 'fail') return rec;
    // 找出加到哪一個才開始壞；過了 --until 就不找，不拖到早上
    if (until && new Date() >= until) return rec;
    git(wt, ['reset', '-q', '--hard', base]);
    // main 自己就壞了（任務做到一半時別人推的），不能怪第一個任務
    const alone = verify([]);
    if (alone.check === 'fail') return { ...rec, ...alone, baseFails: true };
    for (const [i, r] of merged.entries()) {
      if (until && new Date() >= until) break;
      if (!mergeIn(r)) break;
      // 只剩最後一個還沒加：前面都過，就是它，不用再跑一次
      const check = i === merged.length - 1 ? 'fail' : verify(merged.slice(0, i + 1)).check;
      if (check === 'fail') rec.culprit = r.n;
      if (check === 'fail' || check === 'skipped') break;
    }
    return rec;
  } finally {
    git(root, ['worktree', 'remove', '--force', wt]);
  }
}

function start(root: string, argv: string[]): number {
  const { config, problems } = readConfig(root);
  if (problems.length) {
    problems.forEach((p) => console.error(`✗ ${p}`));
    return 1;
  }
  const file = path.join(root, TODOS);
  if (!fs.existsSync(file)) {
    console.error(`✗ 找不到 ${TODOS}：照 .claude/docs/shared/overnight.md 的格式寫任務 / ${TODOS} not found`);
    return 1;
  }
  const opt = (k: string) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);
  const until = deadline(opt('--until'));
  const maxTasks = Number(opt('--max-tasks') ?? config.overnight.maxTasks);
  const todo = pendingTasks(parseTodos(fs.readFileSync(file, 'utf8')), readLedger(root)).slice(0, maxTasks);
  say(`模式 / Mode：${label(config)}；要做 ${todo.length} 個任務 / tasks to run${until ? `；做到 ${until.toLocaleString()}` : ''}`);
  todo.forEach((t) => say(`  ${t.n}. ${t.title}  → agent/${t.id}`));
  if (todo.length && git(root, ['remote', 'get-url', 'origin']) !== null) git(root, ['fetch', '-q', 'origin']);
  const ahead = todo.length ? unpushed(root) : 0;
  if (ahead) say(UNPUSHED(ahead));
  if (argv.includes('--dry-run') || !todo.length) return 0;
  const run = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  appendLedger({ type: 'overnight', run, event: 'start', mode: label(config), ...(ahead ? { unpushed: ahead } : {}) }, root);
  let failures = 0;
  const results: TaskResult[] = [];
  let reason = '任務都做完了 / queue done';
  for (const task of todo) {
    if (until && new Date() >= until) {
      reason = `到了 ${opt('--until')} / reached --until`;
      break;
    }
    say(`\n▶ ${task.n}. ${task.title}`);
    const rec = runTask(root, config, task, run);
    appendLedger(rec, root);
    results.push(rec);
    say(`  → ${rec.status}${rec.pr ? ` PR #${rec.pr}` : ''}${rec.error ? `：${rec.error}` : ''}`);
    if (rec.status === 'abort') {
      reason = rec.error!;
      break;
    }
    failures = ['error', 'needs-review'].includes(rec.status) ? failures + 1 : 0;
    if (failures >= config.overnight.maxFailures) {
      reason = `連續失敗 ${failures} 次 / ${failures} failures in a row`;
      break;
    }
  }
  const combined = combine(root, config, results, todo, run, until);
  if (combined) appendLedger(combined, root);
  appendLedger({ type: 'overnight', run, event: 'end', reason }, root);
  say(`\n結束 / Done：${reason}`);
  return report(root, run);
}

const STATUS: Record<TaskStatus, string> = { branch: '分支留在本機 / local branch', pr: '開了 PR / PR opened', merged: '已合併 / merged', 'no-change': '沒有改動 / no change', 'needs-review': '需要你看 / needs review', error: '出錯 / error', abort: '中止 / aborted' };

/** 合起來測的結果：有問題就列進「等你決定」（problems），沒問題只在開頭寫一行（line） */
function combinedReport(c: CombinedEntry | undefined): { line: string | null; problems: string[]; output?: string } {
  if (!c) return { line: null, problems: [] };
  const names = c.included.map((n) => `#${n}`).join('、');
  const problems = c.conflicts.map((x) => `#${x.n}（\`${x.branch}\`）跟 main 或前面的任務有衝突，合不進去：${x.files.join('、') || '？'} / merge conflict`);
  if (c.check === 'fail' && c.baseFails) problems.push(`最新的 main 自己就沒有通過 \`${c.command}\`，還沒加入這次的分支；先修好 main，再把 ${names} 合起來測 / main itself fails; fix main first`);
  else if (c.check === 'fail') problems.push(`${names} 各自檢查都通過，合到最新的 main 後 \`${c.command}\` 失敗${c.culprit ? `；加入 #${c.culprit} 之後開始失敗` : ''}。先修好再合併 / they pass alone but fail together; fix before merging`);
  if (c.check === 'skipped') problems.push(`沒有合起來測：${c.error} / the combined check did not run`);
  const result = !c.included.length && c.check === 'none' ? '每個分支都有衝突，沒有可以測的 / every branch conflicts, nothing to test' : { pass: '通過 / pass', fail: '**失敗 / fail**', none: '沒有設定檢查指令，只確認了有沒有衝突 / no check command, conflicts only', skipped: '沒有跑 / not run' }[c.check];
  return { line: `- 合起來測（${names || '—'}）/ Combined：${result}${c.conflicts.length ? `；${c.conflicts.length} 個有衝突 / conflicts` : ''}${c.stale ? '；⚠ fetch 失敗，用的可能不是最新的 main / fetch failed, main may be out of date' : ''}`, problems, output: c.output?.replace(/```/g, "'''") };
}

/** 早上的報告：「等你決定」在最上面，每一項附上任務與分支；寫到 .git/overnight/<run>.md */
export function renderReport(ledger: LedgerEntry[], run: string, extras: { other?: string[] } = {}): string {
  const tasks = ledger.filter((e): e is TaskEntry => e.type === 'task' && e.run === run);
  const events = ledger.filter((e): e is OvernightEntry => e.type === 'overnight' && e.run === run);
  const startAt = events.find((e) => e.event === 'start');
  const end = events.find((e) => e.event === 'end');
  const blocked = ledger.filter((e): e is BlockedEntry => e.type === 'blocked' && tasks.some((t) => t.id === e.task) && (!startAt || e.at >= startAt.at));
  const out = [`# 整夜執行報告 / Overnight report：${run}`, '', `- 模式 / Mode：${startAt?.mode ?? '?'}；${startAt?.at ?? '?'} → ${end?.at ?? '（沒有正常結束：被中斷或還在跑） / not finished'}`];
  if (startAt?.unpushed) out.push(`- ${UNPUSHED(startAt.unpushed)}`);
  if (end) out.push(`- 結束原因 / Stopped：${end.reason}`);
  const count = (s: TaskStatus) => tasks.filter((t) => t.status === s).length;
  // 同一個指令擋下好幾次只列一次
  const blockedOf = (id: string) => [...new Map(blocked.filter((b) => b.task === id).map((b) => [`${b.command}\n${b.reason}`, b])).values()];
  const itemsOf = (t: TaskEntry) => [...blockedOf(t.id).map((b) => `被擋下的 one-way door / blocked：\`${b.command}\` — ${b.reason}`), ...t.pending, ...(t.error ? [`錯誤 / error：${t.error}`] : [])];
  const waiting = tasks.filter((t) => itemsOf(t).length || t.decisions);
  const combined = combinedReport(ledger.find((e): e is CombinedEntry => e.type === 'combined' && e.run === run));
  out.push(`- 任務 / Tasks：${tasks.length} 個；**需要你決定 ${waiting.length + (combined.problems.length ? 1 : 0)} 個** / need you；合併 ${count('merged')}、PR ${count('pr')}、分支 ${count('branch')}、沒改動 ${count('no-change')}、出錯 ${count('error') + count('abort')}`, '');
  if (combined.line) out.splice(-1, 0, combined.line);
  out.push('## 🙋 等你決定 / Waiting on you', '');
  if (combined.problems.length) out.push('### 合起來的問題 / Problems when combined', ...combined.problems.map((p) => `- ${p}`), ...(combined.output ? ['', '輸出 / Output：', '```', combined.output, '```'] : []), '');
  const decisions = waiting.map((t) => [
    `### ${t.n}. ${t.title}（${STATUS[t.status] ?? t.status}${t.branch ? `，${t.branch}` : ''}）`,
    ...itemsOf(t).map((i) => `- ${i}`),
    // agent 的小標題降兩級，才不會跟任務標題同級
    ...(t.decisions ? ['', 'agent 的問題與建議 / The agent asks：', '', t.decisions.replace(/^(#{1,4}) /gm, '$1## ')] : []),
    '',
  ]).flat();
  out.push(...(decisions.length || combined.problems.length ? decisions : ['沒有 / none', '']));
  out.push('## ✅ 結果 / Results', '');
  for (const t of tasks) {
    out.push(`### ${t.n}. ${t.title}`, `- ${STATUS[t.status] ?? t.status}${t.branch ? `：\`${t.branch}\`` : ''}${t.pr ? `，PR #${t.pr} ${t.url ?? ''}` : ''}`);
    if (t.commits !== undefined) out.push(`- commit ${t.commits} 個；checkCommand：${t.check ?? '沒有設定 / not set'}；完成條件：${t.done ?? '沒有寫驗證指令 / no verify command'}；reviewer：${t.verdict ?? '—'}；${t.minutes ?? '?'} 分鐘`);
    if (t.summary) out.push('', t.summary);
    if (t.evidence) out.push('', `證據 / Evidence：\n${t.evidence}`);
    if (t.log) out.push('', `決策紀錄 / Decision log：\n${t.log}`);
    out.push('');
  }
  out.push('## 其他 / Other', '', ...(extras.other?.length ? extras.other.map((l) => `- ${l}`) : ['- 沒有 / none']), '');
  out.push('做完確認後：在 todos.md 把任務打勾 `[x]`；要重做就改寫任務文字。 / After checking: tick the task in todos.md; reword a task to run it again.', '');
  return out.join('\n');
}

function report(root: string, run?: string): number {
  const ledger = readLedger(root);
  const runs = ledger.filter((e): e is OvernightEntry => e.type === 'overnight' && e.event === 'start').map((e) => e.run);
  const id = run ?? runs.at(-1);
  if (!id) {
    say('還沒有整夜執行的紀錄 / no overnight runs yet');
    return 0;
  }
  const { config } = readConfig(root);
  const ev = evidence(ledger, git(root, ['log', '--all', '--format=%B']) ?? '');
  const other = [suggestion(config, ev), sampleReminder(config, ev, sampleCandidates(ledger).length)].filter(Boolean) as string[];
  const findings = path.join(root, 'docs', 'agent-findings.md');
  if (fs.existsSync(findings)) {
    const open = (fs.readFileSync(findings, 'utf8').match(/^- \[ \]/gm) ?? []).length;
    if (open) other.push(`docs/agent-findings.md 有 ${open} 個發現還沒處理 / open findings`);
  }
  const todos = path.join(root, TODOS);
  if (fs.existsSync(todos)) {
    const left = pendingTasks(parseTodos(fs.readFileSync(todos, 'utf8')), ledger).length;
    if (left) other.push(`todos.md 還有 ${left} 個任務沒做 / tasks left`);
  }
  const text = renderReport(ledger, id, { other });
  const file = path.join(path.dirname(ledgerPath(root)!), 'overnight', `${id}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  say(text, `（存在 / saved to ${file}）`);
  return 0;
}

function main(argv: string[]): number {
  if (argv[0] === 'report') return report(ROOT, argv.includes('--run') ? argv[argv.indexOf('--run') + 1] : undefined);
  return start(ROOT, argv);
}

const self = fileURLToPath(import.meta.url);
const isMain = () => {
  try {
    return !!process.argv[1] && (path.resolve(process.argv[1]) === self || fs.realpathSync(process.argv[1]) === self);
  } catch {
    return false;
  }
};
if (isMain()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e: any) {
    console.error(`✗ ${e.message}`);
    process.exitCode = 1;
  }
}
