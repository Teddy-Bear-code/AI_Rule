/**
 * install.mjs --update：把已套用範本的專案升級到新版範本（三方合併）。
 *
 * 每個檔案比對三份內容：
 *   舊版範本（專案 .claude/TEMPLATE_VERSION 對應的 tag）、新版範本（本機最新的版本 tag）、專案現在的檔案。
 *   專案沒改過 → 換成新版；只有專案改過 → 保留；兩邊都改過 → git merge-file 合併。
 *
 * 安全設計：
 *   - 舊版、新版範本都從 git tag 取，不讀範本 repo 的工作區（避免把還沒發布的修改裝進專案）；開發測試用 --from-worktree
 *   - 目標專案必須是 git repo 且工作區乾淨（更新結果都能用 git 檢查、還原）；不是 git repo 要加 --no-git-check
 *   - 衝突不寫進原檔（settings.json、hook 被寫進衝突標記，防護會整個失效）：放到 .template-update/，
 *     解完後 --continue 檢查（沒有衝突標記、JSON 能解析、.mjs 語法正確）才搬回原位
 *   - 還有衝突沒解完就不改 TEMPLATE_VERSION（先改了，下次會用新版當基準，範本的修改就漏掉了）
 *   - 不刪除任何檔案：範本移除的檔案、專案刪掉的檔案都只列出來
 *   - JSON 不逐行合併（合併結果可能是壞掉的 JSON），兩邊都改過就交給你確認
 *   - .cursor/ 是產生的檔案，不合併；更新完重跑 scripts/sync-cursor-rules.mjs，再跑防護自我檢查
 */
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION_FILE = '.claude/TEMPLATE_VERSION';
const STAGING_DIR = '.template-update';
const STATE_FILE = 'state.json';
const MAX_BUFFER = 256 * 1024 * 1024;
// 刪掉之後範本的防護會失效的檔案：專案刪掉了、範本又有更新時要特別提醒
const CRITICAL = /^(CLAUDE\.md|AGENTS\.md|\.claude\/settings\.json|\.claude\/hooks\/|scripts\/git-hooks\/|scripts\/check-[^/]+\.mjs$)/;
// 只認 <<<<<<< 與 >>>>>>>：======= 可能是 Markdown 標題底線，不能當成衝突標記
const CONFLICT_MARKER = /^(<{7}|>{7})( |$)/m;

class UpdateError extends Error {}

export type Lang = 'zh-TW' | 'en';

export type UpdateAction = 'update' | 'continue' | 'abort';

export interface UpdateOptions {
  ruleRoot: string;
  target: string;
  lang: Lang;
  langExplicit: boolean;
  dryRun: boolean;
  action: UpdateAction;
  fromWorktree: boolean;
  baseVersion: string | null;
  noGitCheck: boolean;
}

export interface TemplateFile {
  content: Buffer;
  executable: boolean;
}

export interface Snapshot {
  template: Map<string, TemplateFile>;
  en: Map<string, TemplateFile>;
}

const toPosix = (p: string) => p.split(path.sep).join('/');
const abs = (root: string, rel: string) => path.join(root, ...rel.split('/'));
const hashOf = (buf: Buffer | null) => (buf ? createHash('sha256').update(buf).digest('hex') : null);
export const normalize = (buf: Buffer) => buf.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const parseVersion = (v: unknown): number[] | null => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim())?.slice(1).map(Number) ?? null;

function compareVersions(a: string, b: string): number {
  const [x, y] = [parseVersion(a)!, parseVersion(b)!];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function readFileIfExists(file: string): Buffer | null {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file) : null;
  } catch {
    return null;
  }
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = path.join(dir, ent.name);
    return ent.isDirectory() ? walk(full) : [full];
  });
}

function git(cwd: string, args: string[]): SpawnSyncReturns<string>;
function git(cwd: string, args: string[], options: { input: Buffer; encoding: 'buffer' }): SpawnSyncReturns<Buffer>;
function git(cwd: string, args: string[], { input, encoding = 'utf8' }: { input?: Buffer; encoding?: 'utf8' | 'buffer' } = {}): SpawnSyncReturns<string | Buffer> {
  const r = spawnSync('git', ['-C', cwd, ...args], { input, encoding, maxBuffer: MAX_BUFFER });
  if (r.error) throw new UpdateError(`無法執行 git（需要安裝 git）：${r.error.message}`);
  return r;
}

// ---------- 範本快照：某個版本的 template/ 與 i18n/en/ ----------

/** 從 git tag 取出範本的所有檔案（用一個 git cat-file --batch 讀全部內容，不用每個檔案各開一次 git） */
export function snapshotFromTag(ruleRoot: string, tag: string): Snapshot | null {
  const ls = git(ruleRoot, ['ls-tree', '-r', '-z', '--full-tree', tag, '--', 'template', 'i18n/en']);
  if (ls.status !== 0) return null;
  const entries = ls.stdout
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [meta, file] = line.split('\t');
      const [mode, type, oid] = meta.split(' ');
      return { mode, type, oid, file };
    })
    .filter((e) => e.type === 'blob');
  const blobs = readBlobs(ruleRoot, entries.map((e) => e.oid));
  const snap: Snapshot = { template: new Map(), en: new Map() };
  for (const e of entries) {
    const [bucket, rel]: [keyof Snapshot, string] = e.file.startsWith('template/') ? ['template', e.file.slice('template/'.length)] : ['en', e.file.slice('i18n/en/'.length)];
    snap[bucket].set(rel, { content: blobs.get(e.oid)!, executable: e.mode === '100755' });
  }
  // tag 裡沒有 template/：不是這個範本 repo 的 tag（例：範本放在別的 git repo 底下，讀到外層 repo 的 tag）
  return snap.template.size ? snap : null;
}

function readBlobs(ruleRoot: string, oids: string[]): Map<string, Buffer> {
  const unique = [...new Set(oids)];
  const blobs: Map<string, Buffer> = new Map();
  if (!unique.length) return blobs;
  const r = git(ruleRoot, ['cat-file', '--batch'], { input: Buffer.from(`${unique.join('\n')}\n`), encoding: 'buffer' });
  if (r.status !== 0) throw new UpdateError(`讀取範本內容失敗：${r.stderr.toString()}`);
  // 輸出格式：每個物件是「<oid> <type> <size>\n<內容>\n」
  let pos = 0;
  for (const oid of unique) {
    const nl = r.stdout.indexOf(0x0a, pos);
    const size = Number(r.stdout.subarray(pos, nl).toString().split(' ')[2]);
    blobs.set(oid, r.stdout.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
  return blobs;
}

/** --from-worktree：直接讀範本 repo 工作區的檔案（開發、測試還沒發布的版本用） */
export function snapshotFromDisk(ruleRoot: string): Snapshot {
  const snap: Snapshot = { template: new Map(), en: new Map() };
  for (const [bucket, dir] of [['template', path.join(ruleRoot, 'template')], ['en', path.join(ruleRoot, 'i18n', 'en')]] as const) {
    if (!fs.existsSync(dir)) continue;
    for (const full of walk(dir)) {
      snap[bucket].set(toPosix(path.relative(dir, full)), { content: fs.readFileSync(full), executable: (fs.statSync(full).mode & 0o111) !== 0 });
    }
  }
  return snap;
}

export const snapshotVersion = (snap: Snapshot): string | null => (snap.template.has(VERSION_FILE) ? normalize(snap.template.get(VERSION_FILE)!.content).trim() : null);

/** 範本每個檔案在某個語言的內容：有翻譯用翻譯，沒有（腳本、設定）用範本原檔。只列 template/ 有的檔案 */
export function sourcesFor(snap: Snapshot, lang: Lang): Map<string, TemplateFile> {
  return new Map([...snap.template].map(([rel, entry]): [string, TemplateFile] => [rel, lang === 'en' && snap.en.has(rel) ? snap.en.get(rel)! : entry]));
}

/** --update 要合併的檔案：.cursor/ 是產生的、TEMPLATE_VERSION 由更新程式改，都不列入（第一次安裝兩者都要複製，見 install.mjs） */
function filesFor(snap: Snapshot, lang: Lang): Map<string, TemplateFile> {
  return new Map([...sourcesFor(snap, lang)].filter(([rel]) => !rel.startsWith('.cursor/') && rel !== VERSION_FILE));
}

function latestVersionTag(ruleRoot: string): string | null {
  const r = git(ruleRoot, ['tag', '--list', 'v*']);
  const tags = r.stdout.split('\n').map((t) => t.trim()).filter((t) => parseVersion(t));
  return tags.sort(compareVersions).at(-1) ?? null;
}

/**
 * 第一次安裝（install.mjs 不加 --update）用：本機最新版本 tag 的範本，跟 --update 升級到的版本相同。
 * 取不到時回傳原因（沒有 git、不是 git clone 下來的範本 repo、沒有版本 tag），由呼叫端改用工作區
 */
/** 範本資料夾本身是 git repo 的根目錄：zip 解壓縮在別的 git repo 底下時，git 看到的是外層 repo（和它的 tag） */
function isRepoRoot(ruleRoot: string): boolean {
  const prefix = git(ruleRoot, ['rev-parse', '--show-prefix']);
  return prefix.status === 0 && prefix.stdout.trim() === '';
}

export function latestRelease(ruleRoot: string): { tag: string; snap: Snapshot } | { reason: string } {
  try {
    if (!isRepoRoot(ruleRoot)) return { reason: '不是 git clone 下來的範本 repo' };
    const tag = latestVersionTag(ruleRoot);
    if (!tag) return { reason: '範本 repo 沒有版本 tag' };
    const snap = snapshotFromTag(ruleRoot, tag);
    if (!snap) return { reason: `${tag} 裡沒有 template/` };
    return { tag, snap };
  } catch (e) {
    if (e instanceof UpdateError) return { reason: e.message };
    throw e;
  }
}

/** 專案當初裝的是中文還是英文：拿專案的 CLAUDE.md 跟舊版範本的中、英兩版比，相同的行比較多的就是 */
function detectLang(target: string, baseSnap: Snapshot): Lang | null {
  const raw = readFileIfExists(abs(target, 'CLAUDE.md'));
  if (!raw) return null;
  const projectLines = new Set(normalize(raw).split('\n').map((l) => l.trim()).filter((l) => l.length > 8));
  const score = (entry: TemplateFile | undefined) => (entry ? normalize(entry.content).split('\n').filter((l) => projectLines.has(l.trim())).length : 0);
  const zh = score(baseSnap.template.get('CLAUDE.md'));
  const en = score(baseSnap.en.get('CLAUDE.md'));
  if (!zh && !en) return null;
  return en > zh ? 'en' : 'zh-TW';
}

// ---------- 目標專案 ----------

function targetGitState(target: string): { isRepo: boolean; dirty: string[] } {
  const inside = git(target, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') return { isRepo: false, dirty: [] };
  const status = git(target, ['status', '--porcelain', '--', '.']);
  return { isRepo: true, dirty: status.stdout.split('\n').filter(Boolean) };
}

/** 寫回時保留專案原本的換行（CRLF）與 BOM */
function inProjectStyle(text: string, raw: Buffer | null): string {
  let out = text;
  if (raw && raw.toString('utf8').includes('\r\n')) out = out.replace(/\n/g, '\r\n');
  if (raw && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) out = `\uFEFF${out}`;
  return out;
}

function withTempFiles<T>(files: [string, string][], fn: (paths: string[]) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-update-'));
  try {
    return fn(files.map(([name, text]) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, text);
      return p;
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function merge3(project: string, base: string, next: string, labels: string[]): { text: string; conflicts: number } {
  return withTempFiles([['project', project], ['base', base], ['next', next]], ([p, b, n]) => {
    // cwd 設在暫存資料夾：不受使用者目前所在資料夾影響（例如那裡是壞掉的 git repo）
    const r = spawnSync('git', ['merge-file', '-p', '-L', labels[0], '-L', labels[1], '-L', labels[2], p, b, n], { cwd: path.dirname(p), encoding: 'utf8', maxBuffer: MAX_BUFFER });
    if (r.error || r.status === null || r.status > 127) throw new UpdateError(`git merge-file 失敗：${r.error?.message ?? r.stderr}`);
    return { text: r.stdout, conflicts: r.status };
  });
}

/** .mjs / .js 用 node --check 檢查語法；其他檔案不檢查 */
function syntaxError(rel: string, text: string): string | null {
  const ext = path.extname(rel);
  if (!['.mjs', '.cjs', '.js'].includes(ext)) return null;
  return withTempFiles([[`check${ext}`, text]], ([file]) => {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    return r.status === 0 ? null : (r.stderr.split('\n').find((l) => /Error/.test(l)) ?? 'JavaScript 語法錯誤').trim();
  });
}

function jsonError(text: string): string | null {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ''));
    return null;
  } catch (e: any) {
    return `JSON 格式錯誤：${e.message}`;
  }
}

// ---------- 規劃：每個檔案要做什麼 ----------

type PlanKind = 'update' | 'merge' | 'add' | 'stage' | 'keep' | 'current' | 'deleted-updated' | 'deleted-same' | 'removed' | 'removed-unchanged' | 'unrelated';

interface PlanBase {
  rel: string;
  raw: Buffer | null;
  next: TemplateFile | undefined;
  text?: string;
  reason?: string;
}

type StagedItem = PlanBase & { kind: 'stage'; text: string; reason: string };

type PlanItem = StagedItem | (PlanBase & { kind: 'update' | 'merge'; text: string }) | (PlanBase & { kind: Exclude<PlanKind, 'stage' | 'update' | 'merge'> });

/**
 * 回傳每個檔案的處理方式（kind）：
 *   update 專案沒改過 → 換成新版        merge 兩邊都改過、自動合併成功      add 範本新增
 *   stage  要你處理（放 .template-update/）  keep 只有專案改過                 current 已是新版內容
 *   deleted-updated 專案刪掉、範本有更新   deleted-same 專案刪掉、範本沒改
 *   removed 範本移除了（專案改過）         removed-unchanged 範本移除了（專案沒改過）
 *   unrelated 範本新增的檔案、專案剛好有同名檔案
 */
function planFiles(base: Map<string, TemplateFile>, next: Map<string, TemplateFile>, target: string, labels: string[]): PlanItem[] {
  const rels = [...new Set([...base.keys(), ...next.keys()])].sort();
  return rels.map((rel): PlanItem | null => {
    const raw = readFileIfExists(abs(target, rel));
    const [b, n, p] = [base.get(rel)?.content, next.get(rel)?.content, raw].map((x) => (x ? normalize(x) : null));
    const item = { rel, raw, next: next.get(rel) };
    if (n === null) {
      if (p === null) return null;
      return { ...item, kind: p === b ? 'removed-unchanged' : 'removed' };
    }
    if (b === null) {
      if (p === null) return { ...item, kind: 'add' };
      return { ...item, kind: p === n ? 'current' : 'unrelated' };
    }
    if (p === null) return { ...item, kind: b === n ? 'deleted-same' : 'deleted-updated' };
    if (p === n) return { ...item, kind: 'current' };
    if (p === b) return { ...item, kind: 'update', text: n };
    if (b === n) return { ...item, kind: 'keep' };
    const merged = merge3(p, b, n, labels);
    if (rel.endsWith('.json')) {
      const reason = merged.conflicts ? `衝突 ${merged.conflicts} 處` : 'JSON 兩邊都改過，請確認合併結果';
      return { ...item, kind: 'stage', text: merged.text, reason };
    }
    if (merged.conflicts) return { ...item, kind: 'stage', text: merged.text, reason: `衝突 ${merged.conflicts} 處` };
    const error = syntaxError(rel, merged.text);
    if (error) return { ...item, kind: 'stage', text: merged.text, reason: `合併後語法錯誤：${error}` };
    return { ...item, kind: 'merge', text: merged.text };
  }).filter(Boolean) as PlanItem[];
}

const GROUPS: [PlanKind, string, (n: number) => string][] = [
  ['update', '↑', (n) => `更新 ${n} 個：專案沒改過，換成新版`],
  ['merge', '⇄', (n) => `合併 ${n} 個：你和範本都改過，自動合併成功（請用 git diff 看一下結果）`],
  ['add', '+', (n) => `新增 ${n} 個：範本新增的檔案`],
  ['stage', '!', (n) => `需要你處理 ${n} 個：合併結果放在 ${STAGING_DIR}/files/，原檔沒有動`],
  ['unrelated', '?', (n) => `範本新增、但專案已有同名檔案 ${n} 個：沒有動，請自己比對（--diff <檔案>）`],
  ['deleted-updated', '-', (n) => `你刪掉的檔案、範本有更新 ${n} 個：沒有補回來（要的話用 --diff <檔案> 看內容）`],
  ['removed', '×', (n) => `範本已移除、你改過的檔案 ${n} 個：沒有刪除，請自己決定`],
  ['removed-unchanged', '×', (n) => `範本已移除、你沒改過的檔案 ${n} 個：沒有刪除，用不到可以直接刪`],
];

function printPlan(items: PlanItem[]) {
  for (const [kind, mark, title] of GROUPS) {
    const group = items.filter((i) => i.kind === kind);
    if (!group.length) continue;
    console.log(`\n${title(group.length)}`);
    for (const i of group) {
      const notes = [i.reason, CRITICAL.test(i.rel) && kind === 'deleted-updated' ? '⚠ 這是防護相關檔案，刪掉後範本的防護不會生效' : null].filter(Boolean);
      console.log(`  ${mark} ${i.rel}${notes.length ? `（${notes.join('；')}）` : ''}`);
    }
  }
  const count = (kind: PlanKind) => items.filter((i) => i.kind === kind).length;
  console.log(`\n＝ 保留 ${count('keep')} 個（只有你改過，範本這段期間沒改）、已是新版 ${count('current')} 個、你刪掉且範本沒改 ${count('deleted-same')} 個`);
}

// ---------- 寫入 ----------

export function writeProjectFile(target: string, rel: string, content: string | Buffer, executable = false) {
  const dest = abs(target, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
  if (executable) fs.chmodSync(dest, 0o755);
}

function writeVersion(target: string, version: string) {
  const raw = readFileIfExists(abs(target, VERSION_FILE));
  writeProjectFile(target, VERSION_FILE, inProjectStyle(`${version}\n`, raw));
}

interface UpdateState {
  from: string;
  to: string;
  lang: Lang;
  files: { rel: string; reason: string; original: string | null }[];
}

function stage(target: string, state: UpdateState, items: StagedItem[]) {
  const dir = abs(target, STAGING_DIR);
  fs.mkdirSync(dir, { recursive: true });
  // 自己帶 .gitignore：這個資料夾不會出現在 git status，也不會被誤 commit
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  for (const i of items) writeProjectFile(dir, `files/${i.rel}`, inProjectStyle(i.text, i.raw));
  fs.writeFileSync(path.join(dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
  fs.writeFileSync(
    path.join(dir, '說明.txt'),
    [
      `範本更新 ${state.from} → ${state.to} 還沒完成。`,
      '',
      'files/ 底下是需要你處理的檔案（合併結果），專案裡的原檔沒有動。',
      '1. 打開每個檔案，找 <<<<<<< 和 >>>>>>> 標記，留下要的內容、刪掉標記',
      '   （<<<<<<< 到 ======= 是你的專案，======= 到 >>>>>>> 是新版範本）',
      '2. 想保留專案原本的版本：直接刪掉 files/ 裡的那個檔案',
      '3. 執行 node <範本 repo>/install.mjs <專案> --update --continue',
      '   會檢查沒有衝突標記、JSON 能解析、.mjs 語法正確，才搬回原位並更新 .claude/TEMPLATE_VERSION',
      '放棄這次更新：node <範本 repo>/install.mjs <專案> --update --abort',
      '',
    ].join('\n'),
  );
}

function runPostSteps(target: string): boolean {
  let ok = true;
  const steps: [string, string, () => boolean][] = [
    ['scripts/sync-cursor-rules.mjs', '重新產生 .cursor/rules', () => fs.existsSync(abs(target, '.cursor/rules'))],
    ['scripts/check-guardrails.mjs', '防護自我檢查', () => true],
  ];
  for (const [script, label, when] of steps) {
    if (!fs.existsSync(abs(target, script)) || !when()) continue;
    const r = spawnSync(process.execPath, [script], { cwd: target, encoding: 'utf8', maxBuffer: MAX_BUFFER });
    if (r.status === 0) {
      console.log(`✓ ${label}（${script}）`);
    } else {
      ok = false;
      console.log(`✗ ${label}失敗（${script}）：\n${`${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd()}`);
    }
  }
  return ok;
}

// ---------- 三個動作 ----------

function startUpdate({ ruleRoot, target, lang, langExplicit, dryRun, fromWorktree, baseVersion, noGitCheck }: UpdateOptions): number {
  if (fs.existsSync(abs(target, STAGING_DIR))) {
    throw new UpdateError(`上一次更新還沒完成（${STAGING_DIR}/ 還在）：解完後用 --update --continue，或用 --update --abort 放棄`);
  }
  if (!isRepoRoot(ruleRoot)) {
    throw new UpdateError('--update 要從 git clone 下來的範本 repo 執行（需要用版本 tag 找出舊版範本）；範本資料夾放在別的 git repo 底下時，會讀到那個 repo 的 tag，請另外 git clone 範本 repo');
  }
  const projectVersion = normalize(readFileIfExists(abs(target, VERSION_FILE)) ?? Buffer.from('')).trim() || null;
  const from = baseVersion ?? projectVersion;
  if (!from) {
    throw new UpdateError(`專案沒有 ${VERSION_FILE}（很早期安裝的，或沒有安裝過），沒辦法三方合併：\n  用 --diff 手動合併，或用 --base <版本> 指定當初安裝的版本`);
  }
  if (!parseVersion(from)) throw new UpdateError(`版本格式不正確：${from}（應該像 1.18.0）`);

  let nextSnap: Snapshot;
  let to: string;
  if (fromWorktree) {
    nextSnap = snapshotFromDisk(ruleRoot);
    to = snapshotVersion(nextSnap)!;
  } else {
    const tag = latestVersionTag(ruleRoot);
    if (!tag) throw new UpdateError('範本 repo 沒有任何版本 tag：先執行 git fetch --tags');
    const snap = snapshotFromTag(ruleRoot, tag);
    if (!snap) throw new UpdateError(`範本 repo 的 ${tag} 裡沒有 template/：這個 tag 不是範本的版本`);
    nextSnap = snap;
    to = tag.slice(1);
    const order = compareVersions(from, to);
    if (order > 0) throw new UpdateError(`專案版本 ${from} 比範本 repo 最新的 tag ${tag} 還新：範本 repo 太舊，先執行 git pull --tags`);
    if (order === 0) {
      console.log(`✓ 專案已是最新版本（${to}），不需要更新`);
      return 0;
    }
  }

  const baseSnap = snapshotFromTag(ruleRoot, `v${from.replace(/^v/, '')}`);
  if (!baseSnap) {
    throw new UpdateError(`範本 repo 找不到 v${from} 這個 tag：先執行 git fetch --tags；還是沒有的話，用 --base <版本> 指定最接近的版本，或用 --diff 手動合併`);
  }

  const detected = detectLang(target, baseSnap);
  if (langExplicit && detected && detected !== lang) {
    throw new UpdateError(`專案的 CLAUDE.md 看起來是 ${detected} 版，但指定了 --lang ${lang}：請確認後改用 --lang ${detected}`);
  }
  const finalLang = langExplicit ? lang : (detected ?? lang);
  if (finalLang === 'en' && !baseSnap.en.size) throw new UpdateError(`v${from} 還沒有英文版範本，請確認專案的語言（--lang zh-TW）`);

  const gitState = noGitCheck ? null : targetGitState(target);
  if (gitState && !gitState.isRepo) throw new UpdateError('專案不是 git repo：更新之後沒辦法用 git 檢查或還原。確定要更新的話，加上 --no-git-check');
  if (gitState && !dryRun && gitState.dirty.length) {
    const list = gitState.dirty.slice(0, 10).map((l) => `  ${l}`).join('\n');
    throw new UpdateError(`專案有還沒 commit 的修改，先 commit 或 stash 再更新（更新的內容才不會跟你的修改混在一起）：\n${list}${gitState.dirty.length > 10 ? '\n  …' : ''}`);
  }

  const labels = ['你的專案', `範本 v${from}`, `範本 v${to}`];
  const items = planFiles(filesFor(baseSnap, finalLang), filesFor(nextSnap, finalLang), target, labels);
  const staged = items.filter((i) => i.kind === 'stage');

  console.log(`目標：${path.resolve(target)}${dryRun ? '（--dry-run，沒有寫入任何檔案）' : ''}`);
  console.log(`範本：v${from} → v${to}${fromWorktree ? '（--from-worktree：讀範本 repo 的工作區，不是正式發布的版本）' : ''}`);
  console.log(`語言：${finalLang}${langExplicit ? '' : detected ? '（依專案的 CLAUDE.md 判斷）' : '（預設）'}`);
  if (gitState && dryRun && gitState.dirty.length) console.log(`⚠ 專案有 ${gitState.dirty.length} 個還沒 commit 的修改：實際更新前要先 commit 或 stash`);
  printPlan(items);

  if (dryRun) {
    console.log(`\n這是預覽。實際更新：拿掉 --dry-run 再執行一次。對照 CHANGELOG.md 看 v${from} 之後改了什麼。`);
    return 0;
  }

  for (const i of items) {
    if (i.kind === 'update' || i.kind === 'merge') writeProjectFile(target, i.rel, inProjectStyle(i.text, i.raw));
    if (i.kind === 'add') writeProjectFile(target, i.rel, i.next!.content, i.next!.executable);
  }
  if (staged.length) {
    // 記下原檔當時的 hash：--continue 時原檔若被改過，就不蓋掉那些修改
    stage(target, { from, to, lang: finalLang, files: staged.map((i) => ({ rel: i.rel, reason: i.reason, original: hashOf(i.raw) })) }, staged);
    console.log(`\n⚠ 還沒完成：${staged.length} 個檔案要你處理，說明在 ${STAGING_DIR}/說明.txt`);
    console.log(`  處理完執行：node ${path.join(ruleRoot, 'install.mjs')} ${target} --update --continue`);
    console.log(`  ${VERSION_FILE} 維持 ${from}，處理完才會改成 ${to}`);
    return 1;
  }
  writeVersion(target, to);
  console.log(`\n✓ 已更新到 ${to}（${VERSION_FILE}）\n`);
  const ok = runPostSteps(target);
  console.log('\n下一步：用 git diff 檢查修改內容，沒問題再 commit。');
  return ok ? 0 : 1;
}

function readState(target: string): UpdateState {
  const raw = readFileIfExists(abs(target, `${STAGING_DIR}/${STATE_FILE}`));
  if (!raw) throw new UpdateError(`沒有進行中的更新（找不到 ${STAGING_DIR}/${STATE_FILE}）`);
  return JSON.parse(normalize(raw));
}

function continueUpdate({ target, dryRun }: UpdateOptions): number {
  const state = readState(target);
  const dir = abs(target, STAGING_DIR);
  const problems: string[] = [];
  const resolved: { rel: string; content: Buffer | null }[] = [];
  for (const { rel, original } of state.files) {
    // state.json 可以被手動改：只接受專案內的相對路徑，避免寫到專案外面
    if (typeof rel !== 'string' || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
      throw new UpdateError(`${STAGING_DIR}/${STATE_FILE} 裡有不合法的路徑：${rel}`);
    }
    if (hashOf(readFileIfExists(abs(target, rel))) !== original) {
      problems.push(`  ✗ ${rel}：專案裡的原檔在開始更新之後被改過，--continue 會蓋掉這些修改 → 先把修改搬到 ${STAGING_DIR}/files/${rel}，再用 git restore ${rel} 還原原檔`);
      continue;
    }
    const staged = readFileIfExists(abs(dir, `files/${rel}`));
    if (!staged) {
      resolved.push({ rel, content: null });
      continue;
    }
    const text = normalize(staged);
    const error = CONFLICT_MARKER.test(text) ? '還有衝突標記（<<<<<<< 或 >>>>>>>）' : rel.endsWith('.json') ? jsonError(text) : syntaxError(rel, text);
    if (error) problems.push(`  ✗ ${rel}：${error}`);
    else resolved.push({ rel, content: staged });
  }
  if (problems.length) {
    console.log(`還不能完成更新，以下檔案要先修好（都在 ${STAGING_DIR}/files/）：\n${problems.join('\n')}`);
    return 1;
  }
  console.log(`範本：v${state.from} → v${state.to}${dryRun ? '（--dry-run，沒有寫入任何檔案）' : ''}`);
  for (const r of resolved) console.log(r.content ? `  ✓ ${r.rel}：換成你處理好的版本` : `  = ${r.rel}：files/ 裡已刪除 → 保留專案原本的版本`);
  if (dryRun) return 0;

  for (const r of resolved) if (r.content) writeProjectFile(target, r.rel, r.content);
  writeVersion(target, state.to);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n✓ 已更新到 ${state.to}（${VERSION_FILE}），${STAGING_DIR}/ 已刪除\n`);
  const ok = runPostSteps(target);
  console.log('\n下一步：用 git diff 檢查修改內容，沒問題再 commit。');
  return ok ? 0 : 1;
}

function abortUpdate({ target, dryRun }: UpdateOptions): number {
  const state = readState(target);
  if (!dryRun) fs.rmSync(abs(target, STAGING_DIR), { recursive: true, force: true });
  console.log(`${dryRun ? '將刪除' : '✓ 已刪除'} ${STAGING_DIR}/（v${state.from} → v${state.to} 的更新已放棄），${VERSION_FILE} 維持 ${state.from}。`);
  console.log('注意：沒有衝突、已經自動更新的檔案還在專案裡。要全部還原，用 git diff 確認後自己用 git restore 還原（會丟掉這些檔案目前的修改）。');
  return 0;
}

/** @returns {number} exit code：0 完成；1 失敗或還有檔案要你處理 */
export function runUpdate(options: UpdateOptions): number {
  try {
    if (options.action === 'continue') return continueUpdate(options);
    if (options.action === 'abort') return abortUpdate(options);
    return startUpdate(options);
  } catch (e) {
    if (!(e instanceof UpdateError)) throw e;
    console.error(`✗ ${e.message}`);
    return 1;
  }
}
