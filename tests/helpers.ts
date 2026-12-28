// 測試共用工具：建立沙盒（複製 template 到暫存資料夾）、執行腳本 / hook、讀寫檔案、檢查連結
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { findRuleRoot } from '../evals/lib.ts';

export const RULE_ROOT = findRuleRoot(import.meta.url);
export const TEMPLATE = path.join(RULE_ROOT, 'template');

const toPosix = (p: string): string => p.split(path.sep).join('/');

/** 複製 template 到暫存資料夾，測試結束自動刪除 */
export function makeSandbox(t: TestContext, { from = TEMPLATE }: { from?: string } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-test-'));
  fs.cpSync(from, dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function makeEmptyDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 執行測試的 agent（Claude Code、Cursor、Grok Build）帶進來的變數 */
const AGENT_ENV = /^(CLAUDE|CURSOR_|GROK_(AGENT|HOOK|SESSION|WORKSPACE))/;
// 一載入就從這個程序拿掉：沒有經過 cleanEnv 的 spawn、直接 import 進來測的模組也不受影響。
// 在 Grok Build 或 Cursor 的終端機裡執行時，模擬「人的 commit」會被當成 agent 的而擋下，出現一堆假的失敗（2026-12-28）
// 只拿掉範本用來認 agent 的；CLAUDE_BIN 等設定留著，e2e 與評估要用
for (const k of ['CLAUDECODE', 'CURSOR_AGENT', 'GROK_AGENT', 'GROK_HOOK_EVENT']) delete process.env[k];

/** 子行程環境：移除 agent 帶進來的變數，避免影響被測的 hook */
export function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (AGENT_ENV.test(k)) delete env[k];
  return { ...env, ...extra };
}

/** 執行結果：code 是結束碼（被訊號終止或無法執行時為 null），out = stdout + stderr */
export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  out: string;
}

export type RunOptions = Omit<SpawnSyncOptions, 'encoding'>;

export function run(cmd: string, args: readonly string[] = [], opts: RunOptions = {}): RunResult {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: cleanEnv(), ...opts });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export const runNode = (script: string, args: readonly string[] = [], opts: RunOptions = {}): RunResult => run(process.execPath, [script, ...args], opts);
export const sync = (dir: string, ...args: string[]): RunResult => runNode(path.join(dir, 'scripts', 'sync-cursor-rules.mjs'), args, { cwd: dir });

/** 執行 hook：把 input 以 JSON 從 stdin 傳入，回傳解析後的輸出 */
/** hook 的 JSON 輸出（只列出測試會看的欄位） */
export interface HookOutput {
  decision?: string;
  reason?: string;
  hookSpecificOutput?: {
    hookEventName?: string;
    permissionDecision?: string;
    permissionDecisionReason?: string;
    additionalContext?: string;
    decision?: { behavior?: string };
  };
}

export function runHook(hookPath: string, input: unknown, { env = {}, cwd }: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): RunResult & { json: HookOutput | null } {
  const stdin = typeof input === 'string' ? input : JSON.stringify(input);
  const r = run(process.execPath, [hookPath], { input: stdin, env: cleanEnv(env), cwd });
  let json: HookOutput | null = null;
  try {
    json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  } catch {
    // 輸出不是 JSON：留一個字串標記（讀不到任何欄位），assert 失敗時看得出原因
    json = 'INVALID_JSON' as unknown as HookOutput;
  }
  return { ...r, json };
}

export const abs = (dir: string, rel: string): string => path.join(dir, ...rel.split('/'));
export const exists = (dir: string, rel: string): boolean => fs.existsSync(abs(dir, rel));
export const read = (dir: string, rel: string): string => fs.readFileSync(abs(dir, rel), 'utf8');
export function write(dir: string, rel: string, content: string | NodeJS.ArrayBufferView): void {
  fs.mkdirSync(path.dirname(abs(dir, rel)), { recursive: true });
  fs.writeFileSync(abs(dir, rel), content);
}
export const append = (dir: string, rel: string, text: string): void => fs.appendFileSync(abs(dir, rel), text);
export const remove = (dir: string, rel: string): void => fs.rmSync(abs(dir, rel), { recursive: true, force: true });

/** 列出 root/sub 底下符合 filter 的檔案（posix 相對路徑，相對於 root） */
export function listFiles(root: string, sub = '', filter: (rel: string) => boolean = () => true): string[] {
  const start = abs(root, sub || '.');
  if (!fs.existsSync(start)) return [];
  const walk = (d: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
      if (e.name === '.git' || e.name === 'node_modules') return [];
      const full = path.join(d, e.name);
      return e.isDirectory() ? walk(full) : [full];
    });
  return walk(start)
    .map((f) => toPosix(path.relative(root, f)))
    .filter(filter);
}

/** 產生 n 行內容（每行結尾換行） */
export const lines = (n: number, prefix = 'line'): string => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

/** 取出 frontmatter 區塊文字 */
export const frontmatterOf = (text: string): string | null => text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? null;

/** 找出 markdown 檔案中指向不存在檔案的相對連結（略過 code block、網址、錨點） */
export function brokenLinks(root: string, relFiles: string[]): string[] {
  const broken: string[] = [];
  for (const rel of relFiles) {
    const text = read(root, rel).replace(/```[\s\S]*?```/g, '');
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1].split('#')[0];
      if (!target || /^(https?:|mailto:)/.test(target)) continue;
      if (!fs.existsSync(path.resolve(path.dirname(abs(root, rel)), target))) broken.push(`${rel} → ${m[1]}`);
    }
  }
  return broken;
}

export function gitAvailable(): boolean {
  return run('git', ['--version']).code === 0;
}

export const git = (dir: string, ...args: string[]): RunResult => run('git', args, { cwd: dir });

export function initRepo(dir: string): void {
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@example.invalid'], ['config', 'core.autocrlf', 'false'], ['config', 'commit.gpgsign', 'false']]) {
    git(dir, ...args);
  }
}

/** 改範本（內容 null ＝ 刪掉）、commit、打 v<版本> tag。路徑含 template/ 或 i18n/en/ 前綴 */
export function release(repo: string, version: string, changes: Record<string, string | null> = {}, { executable = [] }: { executable?: string[] } = {}): void {
  for (const [rel, content] of Object.entries({ ...changes, 'template/.claude/TEMPLATE_VERSION': `${version}\n` })) {
    if (content === null) remove(repo, rel);
    else write(repo, rel, content);
  }
  git(repo, 'add', '-A');
  for (const rel of executable) git(repo, 'update-index', '--chmod=+x', rel);
  const r = git(repo, 'commit', '-q', '-m', `v${version}`);
  assert.equal(r.code, 0, r.out);
  git(repo, 'tag', `v${version}`);
}

/** 假的範本 repo：放 install.mjs 與 lib/update.mjs，範本內容發布成 v1.0.0 */
export function makeRuleRepo(t: TestContext, files: Record<string, string | null>): string {
  const repo = makeEmptyDir(t);
  fs.copyFileSync(path.join(RULE_ROOT, 'install.mjs'), path.join(repo, 'install.mjs'));
  fs.mkdirSync(path.join(repo, 'lib'));
  fs.copyFileSync(path.join(RULE_ROOT, 'lib', 'update.mjs'), path.join(repo, 'lib', 'update.mjs'));
  initRepo(repo);
  release(repo, '1.0.0', files);
  return repo;
}
