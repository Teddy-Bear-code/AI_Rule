// 測試共用工具：建立沙盒（複製 template 到暫存資料夾）、執行腳本 / hook、讀寫檔案、檢查連結
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATE = path.join(RULE_ROOT, 'template');

const toPosix = (p) => p.split(path.sep).join('/');

/** 複製 template 到暫存資料夾，測試結束自動刪除 */
export function makeSandbox(t, { from = TEMPLATE } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-test-'));
  fs.cpSync(from, dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function makeEmptyDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 子行程環境：移除這個 Claude session 帶進來的變數，避免影響被測的 hook */
export function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE') || k === 'CLAUDECODE') delete env[k];
  return { ...env, ...extra };
}

export function run(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: cleanEnv(), ...opts });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export const runNode = (script, args = [], opts = {}) => run(process.execPath, [script, ...args], opts);
export const sync = (dir, ...args) => runNode(path.join(dir, 'scripts', 'sync-cursor-rules.mjs'), args, { cwd: dir });

/** 執行 hook：把 input 以 JSON 從 stdin 傳入，回傳解析後的輸出 */
export function runHook(hookPath, input, { env = {}, cwd } = {}) {
  const stdin = typeof input === 'string' ? input : JSON.stringify(input);
  const r = run(process.execPath, [hookPath], { input: stdin, env: cleanEnv(env), cwd });
  let json = null;
  try {
    json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  } catch {
    json = 'INVALID_JSON';
  }
  return { ...r, json };
}

export const abs = (dir, rel) => path.join(dir, ...rel.split('/'));
export const exists = (dir, rel) => fs.existsSync(abs(dir, rel));
export const read = (dir, rel) => fs.readFileSync(abs(dir, rel), 'utf8');
export function write(dir, rel, content) {
  fs.mkdirSync(path.dirname(abs(dir, rel)), { recursive: true });
  fs.writeFileSync(abs(dir, rel), content);
}
export const append = (dir, rel, text) => fs.appendFileSync(abs(dir, rel), text);
export const remove = (dir, rel) => fs.rmSync(abs(dir, rel), { recursive: true, force: true });

/** 列出 root/sub 底下符合 filter 的檔案（posix 相對路徑，相對於 root） */
export function listFiles(root, sub = '', filter = () => true) {
  const start = abs(root, sub || '.');
  if (!fs.existsSync(start)) return [];
  const walk = (d) =>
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
export const lines = (n, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

/** 取出 frontmatter 區塊文字 */
export const frontmatterOf = (text) => text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? null;

/** 找出 markdown 檔案中指向不存在檔案的相對連結（略過 code block、網址、錨點） */
export function brokenLinks(root, relFiles) {
  const broken = [];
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

export function gitAvailable() {
  return run('git', ['--version']).code === 0;
}

export const git = (dir, ...args) => run('git', args, { cwd: dir });
