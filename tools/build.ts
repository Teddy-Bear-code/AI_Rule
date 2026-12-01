#!/usr/bin/env node
/**
 * 把 src/**\/*.mts 轉成範本實際執行的 .mjs（template/**、install.mjs、lib/），結果一起 commit。
 *
 * 用法：
 *   node tools/build.ts           產生 .mjs
 *   node tools/build.ts --check   只檢查：.mjs 是否和 src/ 一致、有沒有沒有來源的 .mjs（pre-commit 與測試用）
 *
 * 為什麼不用 tsc 產生：tsc 會重排版（縮排改 4 格、刪掉空行），使用者專案裡的 hook 會變得難讀，
 * 也沒辦法用 diff 證明「只加了型別」。這裡用 Node 內建的 stripTypeScriptTypes 把型別換成空白（位置不變），
 * 再把那些空白收掉，排版和註解跟原始碼一樣。型別檢查另外由 tsc --noEmit 做（npm run typecheck）。
 */
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 會放編譯結果的地方：這些位置的 .mjs 一定要有 src/ 來源，不能直接手寫 */
const OUTPUT_DIRS = ['template', 'lib'];
const OUTPUT_FILES = ['install.mjs'];

const toPosix = (p: string) => p.split(path.sep).join('/');
const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isWord = (c: string | undefined) => c !== undefined && /[\w$'"`]/.test(c);
const newlines = (s: string) => (s.match(/\n/g) ?? []).length;

/**
 * 移除 TypeScript 型別，保留原本的排版。
 * stripTypeScriptTypes 把型別換成等長的空白：找出「輸出是空白、原始碼不是」的區段，
 * 整段換成原始碼前後本來就有的空白（換行最多保留一個空行，縮排沿用後面那一行）。
 */
export function eraseTypes(source: string): string {
  const stripped = stripTypeScriptTypes(source, { mode: 'strip' });
  if (stripped.length !== source.length) throw new Error('stripTypeScriptTypes 改變了長度，無法對齊原始碼');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let out = '';
  let i = 0;
  while (i < source.length) {
    if (!isSpace(stripped[i])) {
      out += stripped[i++];
      continue;
    }
    let j = i;
    while (j < source.length && isSpace(stripped[j])) j++;
    const original = source.slice(i, j);
    if (/^\s*$/.test(original)) {
      out += original;
    } else {
      const lead = original.match(/^\s*/)![0];
      const trail = original.match(/\s*$/)![0];
      const lines = Math.min(Math.max(newlines(lead), newlines(trail)), 2);
      if (lines > 0) out += eol.repeat(lines) + trail.slice(trail.lastIndexOf('\n') + 1);
      else if (trail) out += trail;
      // 型別後面直接接下一個字：前面的空白要保留（= <T>(x) → = (x)），除非接的是收尾符號（h(a as T) → h(a)）
      else if (lead && j < source.length && !/[)\]},;.]/.test(stripped[j])) out += lead;
      else if (isWord(out.at(-1)) && isWord(stripped[j])) out += ' ';
    }
    i = j;
  }
  // 型別在開頭（例如 import type）時會多出空行
  if (/^\r?\n/.test(out) && !/^\r?\n/.test(source)) out = out.replace(/^(\r?\n)+/, '');
  verifySameTokens(stripped, out);
  return out;
}

/**
 * 安全檢查：清理只能動空白，而且不能讓兩個字黏在一起（a b → ab）。
 * token = 一串識別字字元或單一個非空白字元，所以 Map () → Map() 不算改變，a b → ab 會被抓到。
 */
function verifySameTokens(stripped: string, out: string) {
  const tokens = (s: string) => s.match(/[\w$]+|\S/g)?.join(' ') ?? '';
  if (tokens(stripped) !== tokens(out)) throw new Error('清理空白時改到了程式內容（或讓相鄰的字黏在一起）');
}

const listFiles = (dir: string): string[] =>
  !fs.existsSync(dir)
    ? []
    : fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? (e.name === 'node_modules' ? [] : listFiles(p)) : [p];
      });

/** src/a/b.mts → a/b.mjs（相對於 repo 根目錄） */
const outputOf = (srcDir: string, srcFile: string) => toPosix(path.relative(srcDir, srcFile)).replace(/\.mts$/, '.mjs');

/** 回傳問題清單（空的代表一致）；check 為 false 時寫入有變的 .mjs。root 預設是這個 repo（測試傳暫存資料夾） */
export function build({ check = false, root = ROOT }: { check?: boolean; root?: string } = {}) {
  const SRC = path.join(root, 'src');
  const sources = listFiles(SRC).filter((f) => f.endsWith('.mts'));
  const problems: string[] = [];
  const outputs = new Set<string>();
  for (const file of sources) {
    const rel = outputOf(SRC, file);
    outputs.add(rel);
    const js = eraseTypes(fs.readFileSync(file, 'utf8'));
    const target = path.join(root, rel);
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (current === js) continue;
    if (check) problems.push(`${rel} 和 src/${toPosix(path.relative(SRC, file))} 不一致`);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, js);
      console.log(`✓ ${rel}`);
    }
  }
  const generated = [...OUTPUT_DIRS.flatMap((d) => listFiles(path.join(root, d))), ...OUTPUT_FILES.map((f) => path.join(root, f))]
    .map((f) => toPosix(path.relative(root, f)))
    .filter((f) => f.endsWith('.mjs') && fs.existsSync(path.join(root, f)));
  for (const f of generated) if (!outputs.has(f)) problems.push(`${f} 沒有對應的 src/${f.replace(/\.mjs$/, '.mts')}（請改 src/ 再執行 node tools/build.ts）`);
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const problems = build({ check });
  if (problems.length) {
    console.error('✗ 編譯產生的 .mjs 和 src/ 不一致：');
    for (const p of problems) console.error(`  - ${p}`);
    console.error('  .mjs 是產生的檔案：請改 src/ 裡的 .mts，再執行 node tools/build.ts，把產生的 .mjs 一起 git add。');
    process.exit(1);
  }
  if (check) console.log('✓ 編譯產生的 .mjs 與 src/ 一致');
}
