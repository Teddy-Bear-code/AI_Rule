// tools/build.ts：src/**/*.mts 擦掉型別產生 .mjs（排版不變）、--check 抓不一致與沒有來源的 .mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { build, eraseTypes, ROOT } from '../tools/build.ts';

function tempRoot(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(root: string, rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

test('擦掉型別後和手寫的 JS 一樣（排版、空行、註解都不變）', () => {
  const ts = [
    '#!/usr/bin/env node',
    '// 說明',
    "import type { Stats } from 'node:fs';",
    "import fs from 'node:fs';",
    '',
    'interface Options {',
    '  verbose?: boolean;',
    '}',
    '',
    'type Pair = [string, number];',
    '',
    'export function size(file: string, opts: Options = {}): number {',
    '  const stat = fs.statSync(file) as Stats;',
    '  const seen = new Map<string, Pair>();',
    '  const label = `  ${file}  `; // 字串裡的空白要保留',
    '  return opts.verbose ? stat.size + seen.size + label.length : stat.size!;',
    '}',
    '',
    'function over(a: string): string;',
    'function over(a: number): number;',
    'function over(a: any) {',
    '  return a;',
    '}',
    '',
    'export const cfg = { a: 1 } satisfies Record<string, number>;',
    'export const pick = (o: { a?: number }, k?: string) => o.a ?? k;',
    '',
  ].join('\n');
  const js = [
    '#!/usr/bin/env node',
    '// 說明',
    "import fs from 'node:fs';",
    '',
    'export function size(file, opts = {}) {',
    '  const stat = fs.statSync(file);',
    '  const seen = new Map();',
    '  const label = `  ${file}  `; // 字串裡的空白要保留',
    '  return opts.verbose ? stat.size + seen.size + label.length : stat.size;',
    '}',
    '',
    'function over(a) {',
    '  return a;',
    '}',
    '',
    'export const cfg = { a: 1 };',
    'export const pick = (o, k) => o.a ?? k;',
    '',
  ].join('\n');
  assert.equal(eraseTypes(ts), js);
});

test('泛型箭頭函式保留前面的空白；轉型後面接收尾符號時不留空白', () => {
  assert.equal(eraseTypes('const shuffle = <T,>(list: T[]) => list;\n'), 'const shuffle = (list) => list;\n');
  assert.equal(eraseTypes('const f = async <T>(x: T) => x;\n'), 'const f = async (x) => x;\n');
  assert.equal(eraseTypes('g(x as T, y);\nh(a as T);\nconst v = [a as T];\n'), 'g(x, y);\nh(a);\nconst v = [a];\n');
});

test('型別在檔案開頭時不留空行；CRLF 檔案維持 CRLF', () => {
  assert.equal(eraseTypes("import type { A } from './a.mjs';\nexport const x = 1;\n"), 'export const x = 1;\n');
  assert.equal(eraseTypes('const a = 1;\r\n\r\ninterface I {\r\n  a: string;\r\n}\r\n\r\nconst b = 2;\r\n'), 'const a = 1;\r\n\r\nconst b = 2;\r\n');
});

test('不能擦掉的語法（enum）直接報錯，不產生半套的檔案', () => {
  assert.throws(() => eraseTypes('enum Color { Red }\n'));
});

test('build：產生 .mjs、重跑不再寫檔；--check 抓到不一致與沒有來源的 .mjs', (t) => {
  const root = tempRoot(t);
  put(root, 'src/template/scripts/a.mts', 'export const a: number = 1;\n');
  put(root, 'src/install.mts', "import { a } from './template/scripts/a.mjs';\nconsole.log(a as number);\n");

  assert.deepEqual(build({ check: true, root }).length, 2, '還沒產生 → 兩個都不一致');
  assert.deepEqual(build({ root }), []);
  assert.equal(fs.readFileSync(path.join(root, 'template/scripts/a.mjs'), 'utf8'), 'export const a = 1;\n');
  assert.equal(fs.readFileSync(path.join(root, 'install.mjs'), 'utf8'), "import { a } from './template/scripts/a.mjs';\nconsole.log(a);\n");
  assert.deepEqual(build({ check: true, root }), []);

  const before = fs.statSync(path.join(root, 'install.mjs')).mtimeMs;
  build({ root });
  assert.equal(fs.statSync(path.join(root, 'install.mjs')).mtimeMs, before, '內容沒變就不重寫');

  put(root, 'template/scripts/a.mjs', 'export const a = 2;\n');
  put(root, 'template/.claude/hooks/hand-written.mjs', 'export {};\n');
  const problems = build({ check: true, root });
  assert.equal(problems.length, 2);
  assert.match(problems.join('\n'), /template\/scripts\/a\.mjs 和 src\/template\/scripts\/a\.mts 不一致/);
  assert.match(problems.join('\n'), /template\/\.claude\/hooks\/hand-written\.mjs 沒有對應的 src\//);
  assert.equal(fs.readFileSync(path.join(root, 'template/scripts/a.mjs'), 'utf8'), 'export const a = 2;\n', '--check 不寫檔');
});

test('這個 repo 的 .mjs 都和 src/ 一致（直接改 .mjs 會被擋）', () => {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'tools', 'build.ts'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('src/ 每個 .mts 都有被型別檢查（tsconfig 的 ** 不會進入 .claude 這種 . 開頭的資料夾）', (t) => {
  if (!fs.existsSync(path.join(ROOT, 'node_modules', 'typescript'))) return t.skip('沒有 npm ci，略過');
  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const r = spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'tsconfig.json'), '--listFilesOnly'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const checked = new Set(r.stdout.split(/\r?\n/).map((f) => path.resolve(f.trim())));
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const sources = walk(path.join(ROOT, 'src')).filter((f) => f.endsWith('.mts'));
  assert.ok(sources.some((f) => f.includes(`${path.sep}.claude${path.sep}`)), '應該包含 hooks');
  assert.deepEqual(sources.filter((f) => !checked.has(path.resolve(f))), []);
});

test('Node 18 / 20 用的測試清單和 test:scripts 一致', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const files = (cmd: string) => cmd.split(' ').filter((w) => /\.test\.(ts|js)$/.test(w)).map((w) => path.basename(w).replace(/\.(ts|js)$/, ''));
  assert.ok(files(scripts['test:scripts']).length > 0);
  assert.deepEqual(files(scripts['test:old-node']), files(scripts['test:scripts']));
  assert.match(scripts['test:old-node'], /^tsc -p tsconfig\.build-tests\.json && /);
});

test('CI 的 Windows 分 3 份跑：每份涵蓋的檔案和 npm test 相同，--test-shard 放在路徑前面', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
  const glob = scripts.test.match(/^node --test (".+")$/)?.[1];
  assert.ok(glob, scripts.test);
  assert.ok(workflow.includes(`node --test --test-shard=\${{ matrix.shard }} ${glob}`), '分份跑的指令和 npm test 的路徑不一致');
  for (const part of ['1/3', '2/3', '3/3']) assert.ok(workflow.includes(`shard: ${part}`), part);
});
