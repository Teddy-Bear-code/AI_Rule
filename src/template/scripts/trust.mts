#!/usr/bin/env node
/**
 * 信任階梯（.claude/trust.json）：查看狀態、切換模式、記錄證據、L3 / 全自動時的 merge。說明見 .claude/docs/shared/trust-ladder.md。
 *
 * 用法：
 *   node scripts/trust.mjs                         目前模式、等級、升降級證據
 *   node scripts/trust.mjs strict|ladder|auto      切換模式（只有使用者可以；前置條件不足時列出來，確認後加 --yes）
 *   node scripts/trust.mjs up|down                 信任階梯升一級 / 降一級
 *   node scripts/trust.mjs open [小時]              全開：限時（預設 4、最多 24 小時）讓檢查、CI、獨立審查都過的操作直接做；只能由使用者在自己的終端機開
 *   node scripts/trust.mjs close                   關閉全開（誰都可以關）
 *   node scripts/trust.mjs log                     最近一次全開期間，沒有詢問就做的操作
 *   node scripts/trust.mjs release <tag>           全開時發版：main 的 CI、獨立審查都過才打 tag 並推送，否則列出原因
 *   node scripts/trust.mjs check                   檢查 trust.json、執行 checkCommand（pre-commit 會呼叫）
 *   node scripts/trust.mjs verdict <PR> PASS|FAIL [--head <sha>]   記錄獨立 reviewer 對這個 PR 的結果
 *   node scripts/trust.mjs merge <PR>              符合條件才 merge（GitHub：等 required checks 通過、head 沒變才 gh pr merge；GitLab：glab mr merge 設定 auto-merge），否則列出原因
 *   node scripts/trust.mjs sample [N]              隨機挑 N 個（預設 3）agent 做的 merge / commit 讓使用者抽查
 *   node scripts/trust.mjs sampled <sha|pr7> OK|BAD [說明]   記錄抽查結果（agent 記的 OK 不算證據）
 *   node scripts/trust.mjs record-commit           post-commit hook 呼叫：記下這個 commit 是不是 agent 做的
 *
 * 證據記在 .git/trust-ledger.jsonl：不進版控、同一個 repo 的 worktree 共用。
 * agent 的判斷：Claude Code 執行的指令帶 CLAUDECODE，Cursor 帶 CURSOR_AGENT（2026-11-29 實測），
 *   Grok Build（Cursor CLI 改版後的名稱）帶 GROK_AGENT=1，2.0.25 兩個都帶（2026-12-28 實測），記成 cursor；
 *   其他值是使用者自己設的預設 agent 名稱，不算 agent。
 */
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Mode = 'strict' | 'ladder' | 'auto';

export type Level = 1 | 2 | 3;

export type Forge = 'github' | 'gitlab';

export type Bilingual = `${string} / ${string}`;

export interface OvernightConfig {
  model: string;
  reviewModel: string;
  setupCommand: string;
  taskMinutes: number;
  maxTasks: number;
  maxFailures: number;
}

export interface TrustConfig {
  mode: Mode;
  level: Level;
  forge: 'auto' | Forge;
  mainAutoDeploys: boolean | null;
  protectedPaths: string[];
  lowRiskPaths: string[];
  checkCommand: string;
  promote: { toL2: { agentCommits: number }; toL3: { agentCommits: number } };
  overnight: OvernightConfig;
}

export interface ConfigResult {
  config: TrustConfig;
  problems: string[];
}

export interface Target {
  mode: Mode;
  level: number;
}

export type TargetResult = (Target & { error?: undefined }) | { error: Bilingual; mode?: undefined; level?: undefined };

export interface PrInfo {
  number: number;
  state: string;
  headRefOid: string;
  files: string[];
}

export interface MergeDecision {
  ok: boolean;
  reasons: string[];
}

export interface Prerequisite {
  ok: boolean | null;
  text: string;
}

interface LedgerBase {
  at: string;
  agent?: string | null;
}

export interface ModeEntry extends LedgerBase {
  type: 'mode';
  mode: Mode;
  level: number;
}

export interface CommitEntry extends LedgerBase {
  type: 'commit';
  sha: string;
  mode: Mode;
  level: number;
}

export interface CheckEntry extends LedgerBase {
  type: 'check';
  ok: boolean | null;
  skipped?: string;
}

export interface VerdictEntry extends LedgerBase {
  type: 'verdict';
  pr: number;
  head?: string | null;
  result: string;
}

export interface MergeEntry extends LedgerBase {
  type: 'merge';
  pr: number;
  head: string;
  forge: Forge;
}

export interface SampleEntry extends LedgerBase {
  type: 'sample';
  ref: string;
  result: string;
  note?: string;
}

export interface OvernightEntry extends LedgerBase {
  type: 'overnight';
  run: string;
  event: 'start' | 'end';
  /** 開跑時本機 main 還沒 push 的 commit 數：任務從遠端的 main 開始，看不到這些 */
  unpushed?: number;
  mode?: string;
  reason?: string;
}

/** 整夜執行最後把留下的分支合起來測的結果 */
export interface CombinedEntry extends LedgerBase {
  type: 'combined';
  run: string;
  /** 合進去的任務編號 */
  included: number[];
  /** 合不進去的任務與衝突的檔案 */
  conflicts: { n: number; branch: string; files: string[] }[];
  /** none：沒有設定任何檢查指令；skipped：檢查跑不起來（原因在 error） */
  check: 'pass' | 'fail' | 'none' | 'skipped';
  /** 失敗的指令與輸出的最後幾行 */
  command?: string;
  output?: string;
  /** fetch 失敗：用的可能不是最新的 main */
  stale?: boolean;
  /** 還沒加入任何分支，main 自己就失敗（command、output 是 main 失敗的那次） */
  baseFails?: boolean;
  /** 逐一加入時，加到第幾項才開始失敗；沒有找就是 undefined */
  culprit?: number;
  error?: string;
}

export interface BlockedEntry extends LedgerBase {
  type: 'blocked';
  task: string;
  decision: string;
  reason: string;
  command: string;
}

export type TaskStatus = 'branch' | 'pr' | 'merged' | 'no-change' | 'needs-review' | 'error' | 'abort';

export interface TaskEntry extends LedgerBase {
  type: 'task';
  run: string;
  id: string;
  n: number;
  title: string;
  pending: string[];
  status: TaskStatus;
  error?: string;
  branch?: string;
  worktree?: string;
  summary?: string;
  evidence?: string;
  log?: string;
  decisions?: string;
  commits?: number;
  dirty?: boolean;
  check?: 'pass' | 'fail' | 'skipped';
  done?: 'pass' | 'fail';
  verdict?: 'PASS' | 'FAIL' | 'UNKNOWN';
  review?: string;
  head?: string | null;
  pr?: number;
  url?: string;
  minutes?: number;
}

/** 全開的開關（open / close） */
export interface OpenEntry extends LedgerBase {
  type: 'open';
  event: 'open' | 'close';
  until?: string;
}

/** 全開期間沒有詢問就放行的操作（guard hook 記）；發版由 trust.mjs release 記 */
export interface AllowedEntry extends LedgerBase {
  type: 'allowed';
  command: string;
  reason: string;
}

export type LedgerEntry = OpenEntry | AllowedEntry | ModeEntry | CommitEntry | CheckEntry | VerdictEntry | MergeEntry | SampleEntry | OvernightEntry | CombinedEntry | BlockedEntry | TaskEntry;

type WithoutAt<T> = T extends unknown ? Omit<T, 'at'> : never;

export type NewLedgerEntry = WithoutAt<LedgerEntry>;

export interface Evidence {
  since: string | null;
  agentCommits: number;
  reverted: string[];
  failedChecks: number;
  samplesOk: number;
  samplesBad: string[];
  lastSample: string | null;
}

export interface SampleCandidate {
  ref: string;
  kind: 'merge' | 'commit';
  head?: string | null;
}

export type SpawnResult = SpawnSyncReturns<string> & { error?: NodeJS.ErrnoException };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = '.claude/trust.json';
export const MODES: readonly Mode[] = ['strict', 'ladder', 'auto'];
export const DEFAULTS: TrustConfig = {
  mode: 'strict', level: 1, forge: 'auto', mainAutoDeploys: null, protectedPaths: [], lowRiskPaths: [], checkCommand: '',
  promote: { toL2: { agentCommits: 10 }, toL3: { agentCommits: 20 } },
  // 整夜執行（scripts/overnight.mjs）：setupCommand 在每個任務的 worktree 先跑（例：pnpm install --frozen-lockfile），由使用者決定
  overnight: { model: 'sonnet', reviewModel: 'opus', setupCommand: '', taskMinutes: 45, maxTasks: 10, maxFailures: 3 },
};
// 不管專案怎麼設定，改到這些就一定要人審：相依套件（供應鏈）、CI 與防護設定（等於放寬關卡）、migration
export const BUILTIN_PROTECTED = [
  '**/package.json', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/bun.lock', '**/bun.lockb', '**/requirements*.txt', '**/pyproject.toml', '**/poetry.lock', '**/uv.lock', '**/Pipfile', '**/Pipfile.lock', '**/go.mod', '**/go.sum', '**/Cargo.toml', '**/Cargo.lock', '**/Gemfile.lock', '**/composer.lock',
  '.github/**', '.gitlab/**', '.gitlab-ci.yml', '.claude/**', '.cursor/**', 'scripts/git-hooks/**', 'scripts/check-*.mjs', 'scripts/trust.mjs', 'scripts/overnight.mjs', 'todos.md', 'scripts/sync-cursor-rules.mjs', 'CLAUDE.md', 'AGENTS.md', '**/migrations/**',
];

const say = (...lines: string[]) => console.log(lines.join('\n'));
const readText = (file: string) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '');

export function readConfig(root = ROOT): ConfigResult {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) return { config: { ...DEFAULTS }, problems: [] };
  try {
    const raw = JSON.parse(readText(file));
    return { config: { ...DEFAULTS, ...raw, promote: { ...DEFAULTS.promote, ...raw.promote }, overnight: { ...DEFAULTS.overnight, ...raw.overnight } }, problems: validate(raw) };
  } catch (e: any) {
    return { config: { ...DEFAULTS }, problems: [`${CONFIG_FILE} 不是有效的 JSON（視為 strict） / is not valid JSON (treated as strict): ${e.message}`] };
  }
}

export function validate(raw: Record<string, any>): string[] {
  const p: string[] = [];
  if (raw.mode !== undefined && !MODES.includes(raw.mode)) p.push(`mode 只能是 ${MODES.join(' / ')} / mode must be one of them: ${JSON.stringify(raw.mode)}`);
  if (raw.level !== undefined && ![1, 2, 3].includes(raw.level)) p.push(`level 只能是 1、2、3 / level must be 1, 2 or 3: ${JSON.stringify(raw.level)}`);
  if (raw.mainAutoDeploys !== undefined && ![true, false, null].includes(raw.mainAutoDeploys)) p.push('mainAutoDeploys 只能是 true、false、null / must be true, false or null');
  if (raw.forge !== undefined && !['auto', 'github', 'gitlab'].includes(raw.forge)) p.push(`forge 只能是 auto、github、gitlab / forge must be auto, github or gitlab: ${JSON.stringify(raw.forge)}`);
  for (const k of ['protectedPaths', 'lowRiskPaths']) {
    if (raw[k] !== undefined && !(Array.isArray(raw[k]) && raw[k].every((g) => typeof g === 'string' && g))) p.push(`${k} 必須是字串陣列 / must be an array of strings`);
  }
  if (raw.checkCommand !== undefined && typeof raw.checkCommand !== 'string') p.push('checkCommand 必須是字串 / must be a string');
  const o = raw.overnight;
  if (o !== undefined) {
    if (typeof o !== 'object' || o === null || Array.isArray(o)) p.push('overnight 必須是物件 / must be an object');
    else {
      for (const k of ['model', 'reviewModel', 'setupCommand']) if (o[k] !== undefined && typeof o[k] !== 'string') p.push(`overnight.${k} 必須是字串 / must be a string`);
      for (const k of ['taskMinutes', 'maxTasks', 'maxFailures']) if (o[k] !== undefined && !(Number.isInteger(o[k]) && o[k] > 0)) p.push(`overnight.${k} 必須是正整數 / must be a positive integer`);
    }
  }
  return p;
}

/** glob → RegExp：** 跨目錄、* 不跨目錄、? 一個字元；路徑一律用 / */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const matchesAny = (file: string, globs: string[]) => globs.some((g) => globToRegExp(g).test(file));

/** PR 改的檔案：哪些一定要人審、是不是全部都是低風險 */
export function classifyFiles(files: string[], config: Partial<Pick<TrustConfig, 'protectedPaths' | 'lowRiskPaths'>>): { protectedHits: string[]; allLowRisk: boolean } {
  const protectedGlobs = [...BUILTIN_PROTECTED, ...(config.protectedPaths ?? [])];
  return {
    protectedHits: files.filter((f) => matchesAny(f, protectedGlobs)),
    allLowRisk: files.length > 0 && files.every((f) => matchesAny(f, config.lowRiskPaths ?? [])),
  };
}

// ── 全開（trust-ladder.md「全開」）──
// 狀態檔在 .git/ 底下：不進版控（不會跟著 clone 或 PR 帶到別的地方）、同一個 repo 的 worktree 共用、只對這個 repo 有效
export const OPEN_HOURS = { default: 4, max: 24 };
const HOUR = 60 * 60 * 1000;
const openFile = (root: string): string | null => {
  const dir = git(root, ['rev-parse', '--git-common-dir']);
  return dir ? path.join(path.resolve(root, dir), 'trust-open.json') : null;
};

/** 全開中 → 到期時間；沒開、過期、檔案看不懂、期限超過上限 → null。整夜執行有自己的分級，不套用全開 */
export function openUntil(root = ROOT, now = Date.now()): Date | null {
  if (process.env.TRUST_OVERNIGHT_TASK) return null;
  try {
    const { openedAt, until } = JSON.parse(readText(openFile(root)!));
    const from = Date.parse(openedAt);
    const to = Date.parse(until);
    return from <= now && now < to && to - from <= OPEN_HOURS.max * HOUR ? new Date(to) : null;
  } catch {
    return null;
  }
}

/** 檢查用的設定：全開靠檢查放手，所以跟全自動一樣嚴（checkCommand 不能沒有、不能為了通過而放寬檢查） */
export function activeConfig(root = ROOT): ConfigResult {
  const { config, problems } = readConfig(root);
  return { config: openUntil(root) ? { ...config, mode: 'auto' } : config, problems };
}

// 全開時改到仍要人審：放寬關卡本身（CI、防護設定、規則），不然 AI 可以先改掉檢查再自己 merge
const OPEN_PROTECTED = [...BUILTIN_PROTECTED.filter((g) => /^(\.|scripts\/|todos\.md|CLAUDE\.md|AGENTS\.md)/.test(g)), '.githooks/**', '.husky/**', 'scripts/dev-proc.mjs'];
const isMigration = (file: string) => globToRegExp('**/migrations/**').test(file);

/** 全開能不能 merge：獨立審查 PASS 必要；CI 由 merge() 等 required checks */
function openMergeReasons(config: TrustConfig, files: string[]): string[] {
  const reasons: string[] = [];
  const hits = files.filter((f) => matchesAny(f, [...OPEN_PROTECTED, ...(config.protectedPaths ?? [])]));
  if (hits.length) reasons.push(`改到防護、CI 或 protectedPaths，全開也要人審：${hits.slice(0, 5).join('、')} / touches guardrails, CI or protectedPaths, which need a human review even when wide open`);
  if (!files.length) reasons.push('看不到 PR 改了哪些檔案 / cannot see which files the PR changes');
  if (config.mainAutoDeploys !== false && files.some(isMigration)) reasons.push('有 migration，而且 main 會自動部署（或 mainAutoDeploys 還沒填）：merge 可能動到正式環境的資料庫 / has a migration and main deploys automatically (or mainAutoDeploys is unset): merging may change the production database');
  return reasons;
}

export const agentOf = (env: NodeJS.ProcessEnv = process.env): 'claude' | 'cursor' | null => (env.CLAUDECODE ? 'claude' : env.CURSOR_AGENT || env.GROK_AGENT === '1' ? 'cursor' : null);

/** L3 / 全自動能不能自動 merge 這個 PR。pr：{ state, headRefOid, files: [path] }；verdicts：ledger 裡的 verdict 紀錄 */
export function decideMerge(config: TrustConfig, pr: PrInfo, verdicts: VerdictEntry[], open = false): MergeDecision {
  const reasons: string[] = open ? openMergeReasons(config, pr.files) : modeMergeReasons(config, pr.files);
  if (pr.state && pr.state !== 'OPEN') reasons.push(`PR 不是開啟狀態：${pr.state} / the PR is not open`);
  if (!hasPass(verdicts, pr.number, pr.headRefOid)) reasons.push(`沒有獨立 reviewer 對目前 head（${String(pr.headRefOid ?? '?').slice(0, 7)}）的 PASS；CI 綠燈不算 / no PASS from an independent reviewer for the current head; green CI is not a verdict`);
  return { ok: reasons.length === 0, reasons };
}

/** 最後一次 verdict 是 PASS，而且是對這個 head */
function hasPass(verdicts: VerdictEntry[], pr: number, head: string): boolean {
  const last = verdicts.filter((v) => String(v.pr) === String(pr)).at(-1);
  return last?.result === 'PASS' && !!head && last.head === head;
}

function modeMergeReasons(config: TrustConfig, files: string[]): string[] {
  const reasons: string[] = [];
  if (!(config.mode === 'auto' || (config.mode === 'ladder' && config.level >= 3))) reasons.push('目前模式不允許自動 merge（需要 ladder L3 或 auto） / the current mode does not allow auto-merge (needs ladder L3 or auto)');
  const { protectedHits, allLowRisk } = classifyFiles(files, config);
  if (protectedHits.length) reasons.push(`改到一律要人審的檔案：${protectedHits.slice(0, 5).join('、')} / touches files that always need a human review`);
  if (!allLowRisk && config.mode !== 'auto') reasons.push('不是低風險類別：L3 只自動 merge 只改 lowRiskPaths 的 PR / not low-risk: at L3 only PRs that touch lowRiskPaths alone merge automatically');
  if (!allLowRisk && config.mode === 'auto' && config.mainAutoDeploys !== false) reasons.push('main 會自動部署（或 mainAutoDeploys 還沒填），一般程式的 merge 等於 deploy，要使用者核准 / main deploys automatically (or mainAutoDeploys is unset): merging code is a deploy and needs the user');
  return reasons;
}

function git(root: string, args: string[]): string | null {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * 範本的 git hooks 有沒有啟用：有 scripts/git-hooks/pre-commit 卻沒設 core.hooksPath，pre-commit、commit-msg、post-commit 都不會執行
 * （2026-11-29：使用者的 4 個專案都沒設）。回傳 null ＝ 不是 git repo 或沒裝範本的 git hooks，不用提醒
 */
export function gitHooksActive(root = ROOT): boolean | null {
  if (!fs.existsSync(path.join(root, 'scripts', 'git-hooks', 'pre-commit'))) return null;
  const dir = git(root, ['rev-parse', '--git-path', 'hooks']);
  if (dir === null) return null;
  const hooksPath = git(root, ['config', '--get', 'core.hooksPath']);
  const hooks = path.resolve(root, hooksPath || dir);
  // 用 husky 等工具、把檢查加進既有 pre-commit 的也算（看內容有沒有呼叫範本的檢查）；
  // husky v9 的 core.hooksPath 是 .husky/_，裡面的 pre-commit 只是轉呼叫 .husky/pre-commit（PR #41 審查）
  const candidates = [path.join(hooks, 'pre-commit'), ...(path.basename(hooks) === '_' ? [path.join(hooks, '..', 'pre-commit')] : [])];
  return candidates.some((f) => fs.existsSync(f) && /check-staged-secrets/.test(readText(f)));
}

/**
 * checkCommand 沒填時，從 package.json 的 scripts 找建議值：有 check:all / check 就用它，否則把 typecheck、lint、test 串起來。
 * 找不到（沒有 package.json、沒有這些 script）→ null。套件管理工具看 lockfile
 */
export function suggestCheckCommand(root = ROOT): string | null {
  let scripts: Record<string, unknown>;
  try {
    scripts = JSON.parse(readText(path.join(root, 'package.json'))).scripts ?? {};
  } catch {
    return null;
  }
  const pm = fs.existsSync(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm'
    : fs.existsSync(path.join(root, 'yarn.lock')) ? 'yarn'
    : fs.existsSync(path.join(root, 'bun.lock')) || fs.existsSync(path.join(root, 'bun.lockb')) ? 'bun'
    : 'npm';
  // npm init 產生的 test 是「沒有測試就失敗」的佔位，不算
  const usable = (name: string) => typeof scripts[name] === 'string' && !/no test specified/.test(scripts[name] as string);
  const all = ['check:all', 'check'].find(usable);
  const names = all ? [all] : ['typecheck', 'lint', 'test'].filter(usable);
  return names.length ? names.map((n) => `${pm} run ${n}`).join(' && ') : null;
}

/** checkCommand 沒填、但找得到建議值時的提醒（SessionStart）；已填、沒裝範本、找不到建議值 → null */
export function checkCommandHint(root = ROOT): string | null {
  if (!fs.existsSync(path.join(root, CONFIG_FILE)) || readConfig(root).config.checkCommand) return null;
  const suggested = suggestCheckCommand(root);
  if (!suggested) return null;
  return `.claude/trust.json 的 checkCommand 沒有設定：改完程式後不會自動檢查，AI 漏跑測試也不會被擋下（2026-12-02 實測：漏跑另一個測試檔、改壞了還回報通過，3 次有 1 次）。建議設成 "${suggested}"；這是防護設定，由使用者決定，AI 不自己改 / checkCommand in .claude/trust.json is not set, so nothing checks the code after a change. Suggested: "${suggested}". It is a guardrail setting: the user decides, the AI does not change it`;
}

export const HOOKS_HINT = 'git hooks 沒有啟用：commit 時的機密掃描、AI 署名檢查、checkCommand、信任階梯的證據都不會執行。請使用者執行 git config core.hooksPath scripts/git-hooks（改防護設定，使用者同意才執行） / git hooks are not enabled: the commit-time secret scan, AI attribution check, checkCommand and trust ladder evidence do not run. Ask the user to run git config core.hooksPath scripts/git-hooks';

export function ledgerPath(root = ROOT): string | null {
  const dir = git(root, ['rev-parse', '--git-common-dir']);
  return dir ? path.join(path.resolve(root, dir), 'trust-ledger.jsonl') : null;
}

export function readLedger(root = ROOT): LedgerEntry[] {
  const file = ledgerPath(root);
  if (!file || !fs.existsSync(file)) return [];
  return readText(file).split('\n').flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
}

export function appendLedger(entry: NewLedgerEntry, root = ROOT): void {
  const file = ledgerPath(root);
  if (file) fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

/** 目前等級（最後一次切換之後）的證據 */
export function evidence(ledger: LedgerEntry[], revertedText = ''): Evidence {
  const lastMode = ledger.findLastIndex((e) => e.type === 'mode');
  const since = lastMode >= 0 ? ledger[lastMode].at : null;
  const recent = ledger.slice(lastMode + 1);
  const commits = recent.filter((e) => e.type === 'commit' && e.agent) as CommitEntry[];
  const reverted = commits.filter((c) => [...revertedText.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].some((m) => c.sha.startsWith(m[1]) || m[1].startsWith(c.sha)));
  const failedChecks = recent.filter((e) => e.type === 'check' && e.agent && e.ok === false).length; // ok: null 是相依沒裝而略過
  // 抽樣是人的工作：agent 自己記的 OK 不算；BAD 誰記的都算（寧可保守）
  const samples = recent.filter((e) => e.type === 'sample');
  const samplesOk = samples.filter((e) => e.result === 'OK' && !e.agent).length;
  const samplesBad = samples.filter((e) => e.result === 'BAD').map((e) => e.ref);
  const lastSample = samples.filter((e) => !e.agent).at(-1)?.at ?? null;
  return { since, agentCommits: commits.length, reverted: reverted.map((c) => c.sha), failedChecks, samplesOk, samplesBad, lastSample };
}

export function suggestion(config: TrustConfig, ev: Evidence): string | null {
  if (ev.reverted.length && config.mode !== 'strict') return `agent 的 commit 被 revert 了 ${ev.reverted.length} 次：建議降一級（node scripts/trust.mjs down，全自動改 ladder） / agent commits were reverted: consider going down a level`;
  if (ev.samplesBad?.length && config.mode !== 'strict') return `抽樣抽到 ${ev.samplesBad.length} 個有問題（${ev.samplesBad.map((r) => r.slice(0, 7)).join('、')}）：建議降一級（node scripts/trust.mjs down），並把那一類錯誤寫成檢查 / spot checks found problems: consider going down a level and turn that kind of mistake into a check`;
  if (config.mode !== 'ladder' || config.level >= 3) return null;
  const need = config.level === 1 ? config.promote.toL2.agentCommits : config.promote.toL3.agentCommits;
  if (ev.agentCommits >= need) return `已有 ${ev.agentCommits} 個 agent commit、沒有被 revert：可以考慮升級（node scripts/trust.mjs up） / enough clean agent commits: consider going up`;
  return `升到 L${config.level + 1} 還差 ${need - ev.agentCommits} 個沒被 revert 的 agent commit / ${need - ev.agentCommits} more clean agent commits before L${config.level + 1}`;
}

const revertedText = (root: string) => git(root, ['log', '--all', '--format=%B']) ?? '';

// ── 抽樣（trust-ladder.md「每天抽樣」：人的工作從「每筆都看」變成「抽樣、修環境」）──
// PR / MR 寫成 pr7：shell 裡 #7 會被當成註解
const SAMPLE_REF = /^(pr\d+|[0-9a-f]{7,40})$/i;
const isSha = (r: string) => /^[0-9a-f]+$/i.test(r);
const sameRef = (a: string, b: string) => a === b || (isSha(a) && isSha(b) && (a.startsWith(b) || b.startsWith(a)));

/** 可以抽查的：目前等級以來 agent 的 merge（每個 PR 一次）與 commit，抽過的不算；merge 排前面 */
export function sampleCandidates(ledger: LedgerEntry[]): SampleCandidate[] {
  const recent = ledger.slice(ledger.findLastIndex((e) => e.type === 'mode') + 1);
  const done = recent.filter((e) => e.type === 'sample').map((e) => e.ref);
  const items = new Map<string, SampleCandidate>();
  for (const e of recent) if (e.type === 'merge') items.set(`pr${e.pr}`, { ref: `pr${e.pr}`, kind: 'merge', head: e.head });
  for (const e of recent) if (e.type === 'commit' && e.agent) items.set(e.sha, { ref: e.sha, kind: 'commit' });
  return [...items.values()].filter((x) => !done.some((d) => sameRef(d, x.ref)));
}

const shuffle = (list: SampleCandidate[], rand: () => number): SampleCandidate[] => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
/** 隨機挑 n 個，merge 優先（merge 進 main 的才是使用者會碰到的） */
export const pickSamples = (candidates: SampleCandidate[], n: number, rand: () => number = Math.random): SampleCandidate[] =>
  [...shuffle(candidates.filter((c) => c.kind === 'merge'), rand), ...shuffle(candidates.filter((c) => c.kind === 'commit'), rand)].slice(0, n);

/** L2 以上（agent 自己 commit、merge）而且有東西可抽，24 小時內沒有人抽樣過就提醒 */
export function sampleReminder(config: TrustConfig, ev: Evidence, candidateCount: number, now = new Date()): string | null {
  if (!checkRequired(config) || candidateCount === 0) return null;
  if (ev.lastSample && now.getTime() - new Date(ev.lastSample).getTime() < 24 * 60 * 60 * 1000) return null;
  return `今天還沒抽樣：有 ${candidateCount} 個 agent 做的 commit / merge 可以抽查（node scripts/trust.mjs sample） / no spot check in the last 24 hours`;
}

function sample(root: string, n?: string): number {
  const count = n === undefined ? 3 : Number(n);
  if (!Number.isInteger(count) || count < 1) return fail(['用法 / Usage：node scripts/trust.mjs sample [個數，預設 3]']);
  const candidates = sampleCandidates(readLedger(root));
  if (!candidates.length) {
    say('沒有可以抽查的：目前等級以來 agent 做的 commit / merge 都抽過了，或還沒有 / nothing to spot-check');
    return 0;
  }
  const picked = pickSamples(candidates, count);
  say(`抽查這 ${picked.length} 個（還有 ${candidates.length} 個沒抽過）：像使用者一樣實際操作，不是只看 diff / spot-check these by using the app, not just reading the diff`);
  for (const p of picked) {
    if (p.kind === 'merge') say(`  - ${p.ref}：PR / MR #${p.ref.slice(2)}（merge 時的 head ${String(p.head ?? '?').slice(0, 7)}）`);
    else say(`  - ${git(root, ['log', '-1', '--format=%h %s', p.ref]) ?? `${p.ref.slice(0, 7)}（這個 clone 找不到，可能在別的分支或被改寫） / not found here`}`);
  }
  say(
    '',
    '看完記下結果 / record the result：node scripts/trust.mjs sampled <sha 或 pr編號> OK|BAD [說明]',
    'BAD → revert 或修好，並把那一類錯誤寫成檢查（lint、型別、測試），不是只修這一次 / BAD → revert or fix it, and turn that kind of mistake into a check',
  );
  return 0;
}

function sampled(root: string, [ref, result, ...note]: string[]): number {
  if (!SAMPLE_REF.test(ref ?? '') || !['OK', 'BAD'].includes(result)) return fail(['用法 / Usage：node scripts/trust.mjs sampled <sha 或 pr編號（例 pr7）> OK|BAD [說明]']);
  const full = isSha(ref) ? (git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) ?? ref.toLowerCase()) : ref.toLowerCase();
  const agent = agentOf();
  appendLedger({ type: 'sample', ref: full, result, note: note.join(' ') || undefined, agent }, root);
  say(`✓ 已記錄 ${full.slice(0, 7)} 的抽查結果：${result} / recorded`);
  if (agent && result === 'OK') say('⚠️ agent 記的 OK 不算進證據：抽樣是使用者的工作 / an OK recorded by an agent does not count as evidence');
  return 0;
}

function runCheckCommand(root: string, command: string): boolean {
  const r = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit', timeout: 15 * 60 * 1000, windowsHide: true });
  return r.status === 0;
}

/** 進入 L2 / L3 / 全自動前的前置條件；ok：true / false / null（無法自動確認，要使用者自己確認） */
export function prerequisites(root: string, config: TrustConfig, target: Target, { run = runCheckCommand }: { run?: (root: string, command: string) => boolean } = {}): Prerequisite[] {
  const items: Prerequisite[] = [];
  const add = (ok: boolean | null, text: string) => items.push({ ok, text });
  add(config.checkCommand ? run(root, config.checkCommand) : false, `checkCommand 已設定，而且現在通過（baseline 全綠）：${config.checkCommand || '（沒填）'} / checkCommand is set and passes now`);
  add(gitHooksActive(root) !== false, 'git hooks 已啟用（core.hooksPath）：pre-commit 跑 checkCommand、post-commit 記錄證據 / git hooks are enabled');
  if (target.level === 2) return items;
  const verify = path.join(root, '.claude/skills/verify-app/SKILL.md');
  add(fs.existsSync(verify) && !/【填寫|\[FILL IN/.test(readText(verify)), 'verify skill 已填寫完（.claude/skills/verify-app/SKILL.md 沒有佔位文字），而且實際跑過一次 / the verify skill is filled in and was run once');
  const forge = detectForge(root, config);
  add(ciRunsChecks(root, forge), forge === 'gitlab'
    ? 'CI 跑範本的檢查（.gitlab-ci.yml include 了 .gitlab/ci/trust-checks.yml），每個 MR 都會跑 / CI runs the checks on every MR'
    : 'CI 有 workflow（.github/workflows/），每個 PR 都會跑檢查 / CI runs checks on every PR');
  const bp = branchProtected(root, forge);
  add(bp.ok, forge === 'gitlab'
    ? 'GitLab 的 main 是 protected branch，而且開了 Pipelines must succeed / main is protected and pipelines must succeed'
    : `GitHub 的 main 有 branch protection（CI 必須通過、protectedPaths 要 CODEOWNERS 審、admin 也不能繞過）${bp.missing?.length ? `；缺：${bp.missing.join('、')}` : ''}${bp.note ? `；${bp.note}` : ''} / main has branch protection that really blocks`);
  if (target.mode === 'auto') add(config.mainAutoDeploys !== null, `mainAutoDeploys 已填寫：${config.mainAutoDeploys} / mainAutoDeploys is set`);
  add(null, '你自己做過一次這類工作，或看 agent 做過一次，知道「好」長什麼樣 / you did this kind of work once yourself, or watched an agent do it');
  add(null, '讀過幾份 agent 的對話紀錄，重複出現的錯誤已經變成檢查（lint、型別、測試） / repeated agent mistakes have become checks');
  return items;
}

function ciRunsChecks(root: string, forge: Forge | null): boolean {
  if (forge === 'gitlab') {
    const ci = path.join(root, '.gitlab-ci.yml');
    return fs.existsSync(ci) && /trust-checks|scripts\/trust\.mjs/.test(readText(ci));
  }
  const wf = path.join(root, '.github/workflows');
  return fs.existsSync(wf) && fs.readdirSync(wf).some((f) => /\.ya?ml$/.test(f));
}

const notFound = (e: Error) => /\b404\b|Not Found|Branch not protected/i.test(e.message);

// 沒開的話，兩個 PR 各自通過、git 沒有衝突，合起來卻可能壞掉（A 改函式名稱，B 新增的程式還在呼叫舊名）：main 變了，CI 不會重跑
const UP_TO_DATE = '分支要是最新的才能 merge（Require branches to be up to date before merging）';

interface BranchRule {
  type: string;
  parameters?: { strict_required_status_checks_policy?: boolean };
}
/** Rulesets 有沒有保證測的是合併後的結果；merge queue 會在合併結果上跑檢查，也算。回應裡看不出來是 undefined */
function rulesUpToDate(rules: BranchRule[]): boolean | undefined {
  if (rules.some((r) => r.type === 'merge_queue')) return true;
  const strict = rules.filter((r) => r.type === 'required_status_checks').map((r) => r.parameters?.strict_required_status_checks_policy);
  return strict.includes(true) ? true : strict.includes(false) ? false : undefined;
}

/**
 * main 的保護真的擋得住嗎：{ ok: true / false / null, missing: [缺的設定], note }；查不到（沒安裝 CLI、沒登入、離線）ok 是 null，讓使用者自己確認。
 * GitHub 要看內容，不能只看「有沒有 protection」（2026-11-30 實測：沒要求 CI、admin 可以繞過的保護原本也打勾，auto-merge 就不用等 CI）
 */
function branchProtected(root: string, forge: Forge | null): { ok: boolean | null; missing?: string[]; note?: string } {
  try {
    if (forge === 'gitlab') {
      const project = JSON.parse(forgeCli(root, forge, ['api', 'projects/:id']));
      const branch = encodeURIComponent(project.default_branch);
      forgeCli(root, forge, ['api', `projects/:id/protected_branches/${branch}`]);
      return { ok: project.only_allow_merge_if_pipeline_succeeds === true };
    }
    if (forge !== 'github') return { ok: null };
    const { nameWithOwner, defaultBranchRef } = JSON.parse(forgeCli(root, forge, ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef']));
    const base = `repos/${nameWithOwner}`;
    const branchRules = (): BranchRule[] => JSON.parse(forgeCli(root, forge, ['api', `${base}/rules/branches/${defaultBranchRef.name}`]));
    let p;
    try {
      p = JSON.parse(forgeCli(root, forge, ['api', `${base}/branches/${defaultBranchRef.name}/protection`]));
    } catch (e: any) {
      if (!notFound(e)) throw e;
      // 沒有傳統的 branch protection：可能用 Rulesets。rules 查得到有沒有 required checks，查不到誰能繞過
      const rules = branchRules();
      if (!rules.some((r) => r.type === 'required_status_checks')) return { ok: false };
      const note = '用 Rulesets：請確認 Bypass list 沒有 admin / uses Rulesets: confirm admins are not in the bypass list';
      const upToDate = rulesUpToDate(rules);
      if (upToDate) return { ok: null, note };
      // 回應裡沒有這個值就不猜，請使用者自己確認
      return upToDate === false ? { ok: false, missing: [UP_TO_DATE], note } : { ok: null, note: `${note}；也請確認${UP_TO_DATE}` };
    }
    const checks = p.required_status_checks;
    const missing: string[] = [];
    if (!(checks?.contexts?.length || checks?.checks?.length)) missing.push('必須通過的 status check（Require status checks，選 CI 的 job）');
    else if (checks.strict !== true) {
      // 傳統的保護與 Rulesets 可以並存，任一個有要求就算
      let rules: BranchRule[] = [];
      try {
        rules = branchRules();
      } catch { /* 查不到就只看傳統的保護 */ }
      if (!rulesUpToDate(rules)) missing.push(UP_TO_DATE);
    }
    if (p.enforce_admins?.enabled !== true) missing.push('admin 也不能繞過（Do not allow bypassing）');
    const codeowners = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'].some((f) => fs.existsSync(path.join(root, f)));
    if (codeowners && p.required_pull_request_reviews?.require_code_owner_reviews !== true) missing.push('Code Owners 審查（Require review from Code Owners）');
    return { ok: missing.length === 0, missing };
  } catch (e: any) {
    return { ok: notFound(e) ? false : null };
  }
}

/** 只改 mode / level 兩個值，保留檔案其他內容與排版 */
function writeMode(root: string, mode: Mode, level: number): void {
  const file = path.join(root, CONFIG_FILE);
  let text = fs.existsSync(file) ? readText(file) : `${JSON.stringify({ ...DEFAULTS }, null, 2)}\n`;
  const set = (key: string, value: string | number) => {
    const re = new RegExp(`("${key}"\\s*:\\s*)("[^"]*"|\\d+)`);
    text = re.test(text) ? text.replace(re, `$1${JSON.stringify(value)}`) : text.replace(/\{/, `{\n  "${key}": ${JSON.stringify(value)},`);
  };
  set('mode', mode);
  set('level', level);
  JSON.parse(text);
  fs.writeFileSync(file, text);
}

export function targetOf(config: TrustConfig, arg: string): TargetResult {
  if (arg === 'strict' || arg === 'auto') return { mode: arg, level: config.level };
  if (arg === 'ladder') return { mode: 'ladder', level: config.mode === 'ladder' ? config.level : 1 };
  if (config.mode !== 'ladder') return { error: `up / down 只用在 ladder 模式（目前是 ${config.mode}）；先執行 node scripts/trust.mjs ladder / up and down only work in ladder mode` };
  const level = config.level + (arg === 'up' ? 1 : -1);
  if (level > 3) return { error: '已經是 L3；要全自動請執行 node scripts/trust.mjs auto / already L3; for full auto run node scripts/trust.mjs auto' };
  if (level < 1) return { error: '已經是 L1；要回到嚴謹模式請執行 node scripts/trust.mjs strict / already L1; to go back run node scripts/trust.mjs strict' };
  return { mode: 'ladder', level };
}

const isRaise = (from: Target, to: Target) => to.mode === 'auto' ? from.mode !== 'auto' : to.mode === 'ladder' && (from.mode === 'strict' ? to.level > 1 : to.level > from.level);

function setMode(root: string, arg: string, yes: boolean): number {
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  const target = targetOf(config, arg);
  if (target.error) return fail([target.error]);
  if (isRaise(config, target)) {
    const items = prerequisites(root, config, target);
    const ev = evidence(readLedger(root), revertedText(root));
    if (target.mode === 'ladder') {
      const need = target.level === 2 ? config.promote.toL2.agentCommits : config.promote.toL3.agentCommits;
      items.unshift({ ok: config.mode === 'ladder' && ev.agentCommits >= need && !ev.reverted.length, text: `證據：目前等級有 ${ev.agentCommits}/${need} 個 agent commit、${ev.reverted.length} 次被 revert / evidence: agent commits and reverts at this level` });
    }
    say(`前置條件 / Prerequisites（→ ${label(target)}）：`, ...items.map((i) => `  ${i.ok === true ? '✅' : i.ok === false ? '❌' : '❓'} ${i.text}`));
    if (items.some((i) => i.ok !== true) && !yes) {
      return fail(['有前置條件沒有滿足或要你自己確認。確定要切換的話，在指令後面加 --yes / Some prerequisites are not met or need your confirmation. To switch anyway, add --yes']);
    }
  }
  writeMode(root, target.mode, target.level);
  appendLedger({ type: 'mode', mode: target.mode, level: target.level, agent: agentOf() }, root);
  say(`✓ 已切換到 ${label(target)} / Switched to ${label(target)}`, ...afterSwitch(target));
  return 0;
}

const label = (c: Target) => (c.mode === 'ladder' ? `ladder L${c.level}` : c.mode);

const TOOL_MODE = [
  '  要真的不被打斷，工具本身也要切成自動 / for no interruptions, switch the tool itself too:',
  '  - Claude Code：Shift+Tab 切到 auto 模式，或 claude --permission-mode auto',
  '  - Cursor：設定開 Run Everything（auto-run）',
];

function afterSwitch(target: Target): string[] {
  if (target.mode === 'strict' || (target.mode === 'ladder' && target.level === 1)) return ['  工具維持一般的權限模式即可 / keep your tool in its normal permission mode'];
  return [
    ...TOOL_MODE,
    '  one-way door 一樣會停：Claude Code 先問你，Cursor 直接擋下由你自己執行 / one-way doors still stop: Claude Code asks, Cursor blocks and you run them',
  ];
}

function status(root: string): number {
  const { config, problems } = readConfig(root);
  const ledger = readLedger(root);
  const ev = evidence(ledger, revertedText(root));
  const suggested = config.checkCommand ? null : suggestCheckCommand(root);
  const free ={ strict: '沒有（commit、push 都先問） / none', ladder: { 1: '沒有（commit、push 都先問；開始累積證據） / none (collecting evidence)', 2: 'commit、push 到非 main 分支、開 PR / commit, push to non-main branches, open PRs', 3: 'L2 + 低風險 PR 的 merge（node scripts/trust.mjs merge） / L2 + merging low-risk PRs' }, auto: 'one-way door 以外全部 / everything except one-way doors' };
  say(
    `模式 / Mode：${label(config)}${ev.since ? `（${ev.since.slice(0, 10)} 起 / since）` : ''}`,
    `不用問就能做 / No confirmation needed：${config.mode === 'ladder' ? free.ladder[config.level] : free[config.mode]}`,
    'one-way door：一律停下（Claude Code 先問、Cursor 擋下） / always stops',
    `證據 / Evidence：agent commit ${ev.agentCommits} 個、被 revert ${ev.reverted.length} 次、檢查失敗 ${ev.failedChecks} 次、抽樣 OK ${ev.samplesOk} 個 / BAD ${ev.samplesBad.length} 個`,
    `checkCommand：${config.checkCommand || `（沒填，改完程式不會自動檢查${suggested ? `；建議 ${suggested}` : ''}） / not set`}`,
  );
  const until = openUntil(root);
  if (until) say(`🔓 全開中，到 ${localTime(until)} 自動關閉；立刻關閉：node scripts/trust.mjs close / wide open until then`);
  const s = suggestion(config, ev);
  if (s) say(`建議 / Suggestion：${s}`);
  const reminder = sampleReminder(config, ev, sampleCandidates(ledger).length);
  if (reminder) say(`提醒 / Reminder：${reminder}`);
  if (gitHooksActive(root) === false) say(`⚠️ ${HOOKS_HINT}`);
  problems.forEach((p) => console.error(`✗ ${p}`));
  return problems.length ? 1 : 0;
}

/**
 * checkCommand 跑不起來的情況：用 npm / pnpm / yarn / bun 的指令，但專案根目錄有 package.json 卻沒有 node_modules
 * （2026-11-29：還沒裝相依的 clone，pre-commit 擋下每一個 commit，錯誤是「tsc 不是內部或外部命令」）
 */
export function dependenciesMissing(root: string, command: string): boolean {
  if (!/^\s*(npm|pnpm|yarn|bun|npx|pnpx|bunx)\b/.test(command)) return false;
  return fs.existsSync(path.join(root, 'package.json')) && !fs.existsSync(path.join(root, 'node_modules'));
}

/** 信任模式 L2 以上 / 全自動靠檢查放手，不能略過 */
export const checkRequired = (config: Pick<TrustConfig, 'mode' | 'level'>): boolean => config.mode === 'auto' || (config.mode === 'ladder' && config.level >= 2);

/**
 * checkCommand 沒設定：信任模式 L2 以上 / 全自動靠檢查放手，直接擋；strict / L1 照常通過，但講明「沒有跑專案的測試」。
 * 起因：2026-12-08 已套用範本的專案（auto 模式）checkCommand 是空字串，CI 一直是綠燈，實際沒跑任何測試，事後才發現測試早就壞了
 */
function noCheckCommand(root: string, config: TrustConfig): number {
  const suggested = suggestCheckCommand(root);
  const how = `在 .claude/trust.json 設定 checkCommand${suggested ? `（建議 "${suggested}"）` : ''}；這是防護設定，由使用者決定 / set checkCommand in .claude/trust.json${suggested ? ` (suggested: "${suggested}")` : ''}; the user decides`;
  if (checkRequired(config)) return fail([`checkCommand 沒有設定：信任模式 ${label(config)} 靠檢查放手，沒設就沒有任何測試把關 / checkCommand is not set, and this trust mode relies on it`, how]);
  const message = `checkCommand 沒有設定：這次只跑了範本的防護檢查，沒有跑專案自己的測試 / checkCommand is not set: only the template's guardrail checks ran, not the project's tests`;
  say(`⚠️ ${message}`, `  ${how}`);
  // GitHub Actions 的 annotation：綠燈的 run 也會在摘要頁顯示黃色警告
  if (process.env.GITHUB_ACTIONS === 'true') say(`::warning title=checkCommand::${message}`);
  return 0;
}

function check(root: string): number {
  const { config, problems } = activeConfig(root);
  if (problems.length) return fail(problems);
  if (!config.checkCommand) return noCheckCommand(root, config);
  if (dependenciesMissing(root, config.checkCommand)) {
    if (checkRequired(config)) return fail([`相依套件還沒裝（沒有 node_modules），checkCommand 跑不起來；信任模式 ${label(config)} 不能略過檢查，請先安裝相依 / dependencies are not installed and this trust mode cannot skip checkCommand`]);
    say(`⚠️ 相依套件還沒裝（沒有 node_modules），這次略過 checkCommand：${config.checkCommand}。裝好之後才會檢查 / dependencies are not installed; skipping checkCommand this time`);
    appendLedger({ type: 'check', ok: null, skipped: 'dependencies', agent: agentOf() }, root);
    return 0;
  }
  const ok = runCheckCommand(root, config.checkCommand);
  appendLedger({ type: 'check', ok, agent: agentOf() }, root);
  if (!ok) return fail([`checkCommand 失敗：${config.checkCommand}。修好再 commit；不可以為了通過而放寬檢查 / checkCommand failed; fix it, do not loosen the checks`]);
  return 0;
}

// ── GitHub / GitLab（PR = GitLab 的 MR）──
// TRUST_GH_BIN / TRUST_GLAB_BIN：指到一支 node 腳本代替 gh / glab，只給測試用（回傳假的 PR 資料、記錄收到的參數）
export function forgeCli(root: string, forge: Forge, args: string[], { timeout = 60000 }: { timeout?: number } = {}): string {
  const name = forge === 'gitlab' ? 'glab' : 'gh';
  // 靜態讀取：Expo 的 ESLint（expo/no-dynamic-env-var）不接受 process.env[動態名稱]（2026-11-29 實測）
  const fake = forge === 'gitlab' ? process.env.TRUST_GLAB_BIN : process.env.TRUST_GH_BIN;
  const r: SpawnResult = fake
    ? spawnSync(process.execPath, [fake, ...args], { cwd: root, encoding: 'utf8', timeout, windowsHide: true })
    : spawnSync(name, args, { cwd: root, encoding: 'utf8', timeout, windowsHide: true });
  if (r.error?.code === 'ENOENT') throw new Error(`找不到 ${name}，請先安裝並登入（${forge === 'gitlab' ? 'glab auth login' : 'gh auth login'}） / ${name} is not installed`);
  if (r.status !== 0) throw new Error(`${name} ${args.join(' ')}：${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout.trim();
}

/** 平台：trust.json 的 forge 指定優先；否則看 remote 網址與 CI 設定檔（公司自架的 GitLab 網址不一定有 gitlab 字樣） */
export function detectForge(root: string, config: Pick<TrustConfig, 'forge'>): Forge | null {
  if (config.forge === 'github' || config.forge === 'gitlab') return config.forge;
  const url = git(root, ['remote', 'get-url', 'origin']) ?? '';
  if (/github\.com/i.test(url)) return 'github';
  if (/gitlab/i.test(url) || fs.existsSync(path.join(root, '.gitlab-ci.yml'))) return 'gitlab';
  if (fs.existsSync(path.join(root, '.github', 'workflows'))) return 'github';
  return null;
}

/** 從 diff 取得改到的檔案（含刪除、改名前後）：API 的檔案清單有筆數上限，檔案多時會漏，可能把高風險的 PR 當成低風險 */
export function filesFromDiff(diff: string): string[] {
  const files = new Set<string>();
  for (const m of diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) [m[1], m[2]].forEach((f) => files.add(f));
  return [...files];
}

/** 統一成 decideMerge 用的形狀：{ number, state: OPEN / MERGED / CLOSED, headRefOid, files } */
export function prInfo(root: string, forge: Forge, pr: string): PrInfo {
  if (forge === 'gitlab') {
    const mr: { iid: number; state: 'opened' | 'merged' | 'closed' | 'locked'; sha: string } = JSON.parse(forgeCli(root, forge, ['mr', 'view', pr, '-F', 'json']));
    const state = { opened: 'OPEN', merged: 'MERGED', closed: 'CLOSED', locked: 'LOCKED' }[mr.state] ?? String(mr.state).toUpperCase();
    return { number: mr.iid, state, headRefOid: mr.sha, files: filesFromDiff(forgeCli(root, forge, ['mr', 'diff', pr, '--raw'])) };
  }
  const info = JSON.parse(forgeCli(root, forge, ['pr', 'view', pr, '--json', 'number,state,headRefOid']));
  return { ...info, files: forgeCli(root, forge, ['pr', 'diff', pr, '--name-only']).split('\n').map((f) => f.trim()).filter(Boolean) };
}

const requireForge = (root: string, config: TrustConfig): Forge => detectForge(root, config) ?? (() => { throw new Error('判斷不出是 GitHub 還是 GitLab：在 .claude/trust.json 設 "forge": "github" 或 "gitlab" / set "forge" in .claude/trust.json'); })();

function verdict(root: string, [pr, result]: string[], head: string | undefined): number {
  if (!/^\d+$/.test(pr ?? '') || !['PASS', 'FAIL'].includes(result)) return fail(['用法 / Usage：node scripts/trust.mjs verdict <PR 編號> PASS|FAIL [--head <sha>]']);
  const sha = head ?? prInfo(root, requireForge(root, readConfig(root).config), pr).headRefOid;
  appendLedger({ type: 'verdict', pr: Number(pr), head: sha, result, agent: agentOf() }, root);
  say(`✓ 已記錄 PR #${pr} 在 ${sha.slice(0, 7)} 的結果：${result} / recorded`);
  return 0;
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * 等 required checks 跑完：通過回傳 null，否則回傳錯誤訊息。
 * PR 剛開時 GitHub 還沒登記 checks，gh pr checks 直接回「no checks reported」（2026-11-30 實測）→ 每 10 秒再看一次，最多 2 分鐘
 * TRUST_POLL_MS：只給測試用，縮短等待
 */
function waitForChecks(root: string, forge: Forge, pr: string): string | null {
  const poll = Number(process.env.TRUST_POLL_MS) || 10000;
  for (let i = 0; ; i++) {
    try {
      forgeCli(root, forge, ['pr', 'checks', pr, '--required', '--watch', '--fail-fast'], { timeout: 30 * 60 * 1000 });
      return null;
    } catch (e: any) {
      if (!/no (required )?checks reported/i.test(e.message) || i >= 12) return e.message;
      sleep(poll);
    }
  }
}

function merge(root: string, pr: string): number {
  if (!/^\d+$/.test(pr ?? '')) return fail(['用法 / Usage：node scripts/trust.mjs merge <PR 編號>']);
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  const forge = requireForge(root, config);
  const info = prInfo(root, forge, pr);
  const decide = () => decideMerge(config, info, readLedger(root).filter((e) => e.type === 'verdict'), openUntil(root) !== null);
  const decision = decide();
  if (!decision.ok) return fail([`PR #${pr} 不能自動 merge，請列進「等你決定」 / PR #${pr} cannot be merged automatically; list it under "waiting on you":`, ...decision.reasons.map((r) => `  - ${r}`)]);
  if (forge === 'gitlab') {
    // 鎖定驗證過的 head（--sha）。沒有在真的 GitLab 實測過：GitHub 的 auto-merge 實測會合併設定之後才 push 的 commit
    forgeCli(root, forge, ['mr', 'merge', pr, '--auto-merge', '--squash', '--sha', info.headRefOid, '--yes']);
    appendLedger({ type: 'merge', pr: Number(pr), head: info.headRefOid, forge, agent: agentOf() }, root);
    say(`✓ MR !${pr} 已設定 auto-merge（GitLab 的 pipeline 通過後才會真的合併） / auto-merge armed`);
    return 0;
  }
  // GitHub 不用 auto-merge：2026-11-30 在真的 GitHub 實測，設定之後才 push 的 commit（reviewer 沒看過）也會被合併，
  // --match-head-commit 只在設定當下檢查。改成等 required checks 跑完、確認 head 還是驗證過的那個，再直接 merge；
  // 直接 merge 時 --match-head-commit 由 GitHub 在合併當下比對，head 變了就拒絕
  say(`等 PR #${pr} 的 required checks 跑完再 merge（可能要幾分鐘） / waiting for the required checks before merging`);
  const failed = waitForChecks(root, forge, pr);
  if (failed) return fail([`PR #${pr} 的 required checks 沒有通過（或 main 沒設定 required checks），不 merge / required checks did not pass:`, `  ${failed.slice(0, 300)}`]);
  const now = prInfo(root, forge, pr);
  if (now.headRefOid !== info.headRefOid) return fail([`PR #${pr} 在等 checks 的時候有新的 commit（${String(now.headRefOid).slice(0, 7)}），reviewer 沒驗證過，不 merge；請重新驗證 / PR #${pr} got a new commit while waiting; re-verify it`]);
  // 等 checks 可能要很久：全開已經到期、或 reviewer 改判 FAIL，就不能再 merge
  if (!decide().ok) return fail([`PR #${pr} 在等 checks 的時候條件變了（全開到期或審查改判），不 merge / the conditions changed while waiting; not merged:`, ...decide().reasons.map((r) => `  - ${r}`)]);
  forgeCli(root, forge, ['pr', 'merge', pr, '--squash', '--match-head-commit', info.headRefOid]);
  appendLedger({ type: 'merge', pr: Number(pr), head: info.headRefOid, forge, agent: agentOf() }, root);
  say(`✓ PR #${pr} 已 merge（${info.headRefOid.slice(0, 7)}，required checks 通過） / merged`);
  return 0;
}

const localTime = (d: Date) => d.toLocaleString('sv-SE').slice(0, 16);

/** 全開只能由使用者在自己的終端機開：agent 執行的指令沒有終端機，也帶著 CLAUDECODE / CURSOR_AGENT / GROK_AGENT=1 */
function open(root: string, arg?: string): number {
  const hours = arg === undefined ? OPEN_HOURS.default : Number(arg);
  if (!(hours > 0 && hours <= OPEN_HOURS.max)) return fail([`用法 / Usage：node scripts/trust.mjs open [小時，預設 ${OPEN_HOURS.default}，最多 ${OPEN_HOURS.max}]`]);
  if (agentOf() || !process.stdin.isTTY || !process.stdout.isTTY) return fail(['全開只能由使用者在自己的終端機執行（不能由 AI、也不能用 Claude Code 的 ! 執行） / only the user can open it, in their own terminal']);
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  const file = openFile(root);
  if (!file) return fail(['這裡不是 git repo / not a git repository']);
  if (!config.checkCommand) return fail(['checkCommand 沒有設定：全開靠測試把關，沒有測試就不能開 / checkCommand is not set, and wide open relies on it']);
  if (gitHooksActive(root) !== true) return fail([HOOKS_HINT]);
  say(`先跑一次 checkCommand：${config.checkCommand} / running checkCommand first`);
  if (!runCheckCommand(root, config.checkCommand)) return fail(['checkCommand 現在沒有通過，先修好再開 / checkCommand does not pass now; fix it first']);
  say(
    '',
    `全開 ${hours} 小時（只對這個 repo） / wide open for ${hours} hours, this repo only`,
    '  直接做：commit、push 到非 main 分支、開 PR、rebase、測試＋CI＋獨立審查都過的 merge 與發版、只照 lockfile 安裝、刪除可以重新產生的資料夾',
    '  仍然會問：force push 到 main、刪除沒有備份的檔案或資料、正式環境、花錢、安裝新套件、對外發訊息、改防護本身',
    '  永遠擋：把機密寫進命令列或送出去',
  );
  if (question('確定要開，輸入 yes / type yes to confirm：') !== 'yes') return fail(['沒有開啟 / not opened']);
  const now = new Date();
  const until = new Date(now.getTime() + hours * HOUR);
  fs.writeFileSync(file, `${JSON.stringify({ openedAt: now.toISOString(), until: until.toISOString() })}\n`);
  appendLedger({ type: 'open', event: 'open', until: until.toISOString() }, root);
  say(`🔓 已全開，到 ${localTime(until)} 自動關閉 / wide open`, '  立刻關閉：node scripts/trust.mjs close；事後查：node scripts/trust.mjs log', ...TOOL_MODE);
  return 0;
}

/** 讀終端機的一行（結尾的換行去掉） */
function question(text: string): string {
  process.stdout.write(text);
  const buffer = Buffer.alloc(256);
  return buffer.toString('utf8', 0, fs.readSync(0, buffer)).trim();
}

function close(root: string): number {
  const file = openFile(root);
  if (!file || !fs.existsSync(file)) {
    say('全開沒有開啟 / not open');
    return 0;
  }
  fs.rmSync(file);
  appendLedger({ type: 'open', event: 'close', agent: agentOf() }, root);
  say('🔒 已關閉全開，回到原本的模式 / closed');
  return 0;
}

function openLog(root: string): number {
  const ledger = readLedger(root);
  const from = ledger.findLastIndex((e) => e.type === 'open' && e.event === 'open');
  if (from < 0) {
    say('沒有全開過 / never opened');
    return 0;
  }
  const time = (e: LedgerEntry) => localTime(new Date(e.at));
  const start = ledger[from] as OpenEntry;
  say(`全開 / opened：${time(start)} → ${localTime(new Date(start.until!))}`);
  let count = 0;
  let last = '';
  for (const e of ledger.slice(from + 1)) {
    // 同一個指令會記兩次：PreToolUse 放行、PermissionRequest 代替同意
    if (e.type === 'allowed' && e.command === last) continue;
    last = e.type === 'allowed' ? e.command : '';
    if (e.type === 'allowed') say(`  ${time(e)}  ${e.command.replace(/\s*\n\s*/g, ' ⏎ ')}`);
    else if (e.type === 'merge') say(`  ${time(e)}  merge PR #${e.pr}（${e.head.slice(0, 7)}）`);
    else if (e.type === 'open') say(`  ${time(e)}  關閉 / closed`);
    else continue;
    count++;
  }
  if (!count) say('  沒有紀錄 / nothing recorded');
  return 0;
}

/** 這個 commit 的 CI：全部跑完而且沒有失敗、至少一個成功，才回傳 null */
function ciProblem(root: string, sha: string): string | null {
  const { total_count, check_runs }: { total_count: number; check_runs: { name: string; status: string; conclusion: string | null }[] } = JSON.parse(forgeCli(root, 'github', ['api', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`]));
  if (total_count > check_runs.length) return 'CI 的 check 超過 100 個，看不完 / too many checks to verify';
  const bad = check_runs.filter((c) => c.status !== 'completed' || !['success', 'skipped', 'neutral'].includes(c.conclusion ?? ''));
  if (bad.length) return `CI 沒有全部通過：${bad.slice(0, 5).map((c) => `${c.name}（${c.conclusion ?? c.status}）`).join('、')} / CI has not passed`;
  // 有些 CI 不用 check run，只回報舊的 commit status
  const status: { state: string; total_count: number } = JSON.parse(forgeCli(root, 'github', ['api', `repos/{owner}/{repo}/commits/${sha}/status`]));
  if (status.total_count > 0 && status.state !== 'success') return `commit status 是 ${status.state} / the commit status is not success`;
  return status.total_count > 0 || check_runs.some((c) => c.conclusion === 'success') ? null : 'main 最新的 commit 沒有 CI 結果 / no CI result for the latest commit on main';
}

/** 全開時發版：只對遠端 main 的最新 commit 打 tag */
function release(root: string, tag?: string): number {
  if (!/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag ?? '')) return fail(['用法 / Usage：node scripts/trust.mjs release <tag，例 v1.2.3>']);
  if (!openUntil(root)) return fail(['只有全開時可以用；平常打 tag 請使用者決定 / only while wide open']);
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  if (requireForge(root, config) !== 'github') return fail(['目前只支援 GitHub；GitLab 請使用者自己打 tag / GitHub only for now']);
  if (git(root, ['fetch', '--quiet', '--tags', 'origin']) === null) return fail(['git fetch 失敗 / git fetch failed']);
  const branch: string = JSON.parse(forgeCli(root, 'github', ['api', 'repos/{owner}/{repo}'])).default_branch;
  const sha = git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]);
  if (!sha) return fail([`找不到 origin/${branch} / origin/${branch} not found`]);
  if (git(root, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])) return fail([`${tag} 已經存在 / the tag already exists`]);
  const reasons: string[] = [];
  const ci = ciProblem(root, sha);
  if (ci) reasons.push(ci);
  const verdicts = readLedger(root).filter((e) => e.type === 'verdict');
  const prs: { number: number; merged_at: string | null; head: { sha: string } }[] = JSON.parse(forgeCli(root, 'github', ['api', `repos/{owner}/{repo}/commits/${sha}/pulls`]));
  if (!prs.some((p) => p.merged_at && hasPass(verdicts, p.number, p.head.sha))) reasons.push(`${branch} 最新的 commit（${sha.slice(0, 7)}）不是來自獨立審查 PASS 的 PR / the latest commit did not come from a PR with an independent PASS`);
  const previous = git(root, ['describe', '--tags', '--abbrev=0', sha]);
  const changed = git(root, previous ? ['diff', '--name-only', previous, sha] : ['ls-tree', '-r', '--name-only', sha]);
  if (changed === null || changed.split('\n').some(isMigration)) reasons.push(`${previous ?? '第一版'} 之後有 migration：打 tag 可能觸發部署、動到正式環境的資料庫 / migrations since the last tag: the tag may deploy and change the production database`);
  if (reasons.length) return fail([`${tag} 不能自動發版，請列進「等你決定」 / cannot be released automatically; list it under "waiting on you":`, ...reasons.map((r) => `  - ${r}`)]);
  if (git(root, ['tag', '-a', tag!, '-m', tag!, sha]) === null) return fail(['git tag 失敗 / git tag failed']);
  const pushed = spawnSync('git', ['push', 'origin', `refs/tags/${tag}`], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (pushed.status !== 0) {
    git(root, ['tag', '-d', tag!]);
    return fail([`tag 推送失敗，已刪掉本機的 tag / pushing the tag failed; the local tag was removed：${(pushed.stderr ?? '').trim()}`]);
  }
  appendLedger({ type: 'allowed', command: `release ${tag}（${sha.slice(0, 7)}）`, reason: 'release', agent: agentOf() }, root);
  say(`✓ 已在 ${sha.slice(0, 7)} 打 ${tag} 並推送 / tagged and pushed`);
  return 0;
}

function recordCommit(root: string): number {
  const sha = git(root, ['rev-parse', 'HEAD']);
  const { config } = readConfig(root);
  if (sha) appendLedger({ type: 'commit', sha, agent: agentOf(), mode: config.mode, level: config.level }, root);
  return 0;
}

function fail(lines: string[]): number {
  lines.forEach((l) => console.error(l.startsWith('  ') ? l : `✗ ${l}`));
  return 1;
}

function main(argv: string[]): number {
  const yes = argv.includes('--yes');
  const headAt = argv.indexOf('--head');
  const head = headAt >= 0 ? argv[headAt + 1] : undefined;
  const args = argv.filter((a, i) => !a.startsWith('--') && !(headAt >= 0 && i === headAt + 1));
  const [cmd = 'status', ...rest] = args;
  if (cmd === 'status') return status(ROOT);
  if ([...MODES, 'up', 'down'].includes(cmd)) return setMode(ROOT, cmd, yes);
  if (cmd === 'open') return open(ROOT, rest[0]);
  if (cmd === 'close') return close(ROOT);
  if (cmd === 'log') return openLog(ROOT);
  if (cmd === 'release') return release(ROOT, rest[0]);
  if (cmd === 'check') return check(ROOT);
  if (cmd === 'verdict') return verdict(ROOT, rest, head);
  if (cmd === 'merge') return merge(ROOT, rest[0]);
  if (cmd === 'record-commit') return recordCommit(ROOT);
  if (cmd === 'sample') return sample(ROOT, rest[0]);
  if (cmd === 'sampled') return sampled(ROOT, rest);
  return fail([`不認得的指令 / Unknown command：${cmd}（可用：status、strict、ladder、auto、up、down、open、close、log、release、check、verdict、merge、sample、sampled）`]);
}

/** 直接執行（不是被 import）；路徑經過 symlink 時也算（macOS 的 /var 是 /private/var 的 symlink，Node 回報的是真實路徑） */
function isMain(): boolean {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return path.resolve(process.argv[1]) === self || fs.realpathSync(process.argv[1]) === self;
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e: any) {
    console.error(`✗ ${e.message}`);
    process.exitCode = 1;
  }
}
