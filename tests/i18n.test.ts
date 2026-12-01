// 英文版（i18n/en/）與中文版（template/）要逐行對應：改了一邊忘了另一邊，這裡會失敗
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { brokenLinks, frontmatterOf, listFiles, makeEmptyDir, read, RULE_ROOT, runNode, sync, TEMPLATE } from './helpers.ts';

const EN = path.join(RULE_ROOT, 'i18n', 'en');
const enFiles = listFiles(EN);
const lines = (root: string, f: string): string[] => read(root, f).replace(/\r\n/g, '\n').split('\n');
const CJK = /[㄀-ㄯ㐀-鿿（），：、。]/;
// 刻意保留的中文：注音輸入法的例子、全形括號的 i18n 例子
const ALLOWED_CJK = [/ㄘㄢ/, /\{t\('key'\)\}（\{email\}）/];

/** 每一行的結構：標題 / 清單 / 引言 / 程式碼區塊開頭、表格格數、連結目標、emoji、【填寫】數量 */
function shape(line: string): Record<string, string | number | boolean> {
  return {
    prefix: line.match(/^(\s*)(#{1,6} |[-*] |\d+\. |> |```|\|)?/)![0].replace(/\d+/, 'N'),
    pipes: (line.replace(/`[^`]*`/g, '').match(/(?<!\\)\|/g) ?? []).length,
    links: [...line.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]).join(' '),
    emoji: [...line.matchAll(/🛡️|❌|✅|⚠|🚨|🔴|🟡|🟢/gu)].map((m) => m[0]).join(''),
    fill: (line.match(/【填寫/g) ?? []).length,
    blank: line.trim() === '',
  };
}

describe('英文版 i18n/en', () => {
  test('每個翻譯檔都對應到範本裡存在的檔案', () => {
    assert.ok(enFiles.length >= 30);
    assert.deepEqual(enFiles.filter((f) => !fs.existsSync(path.join(TEMPLATE, f))), []);
  });

  test('範本的每一份規則文件（CLAUDE.md、AGENTS.md、.claude/ 的 md）都有英文版', () => {
    const md = listFiles(TEMPLATE, '', (f) => f.endsWith('.md') && !f.startsWith('.cursor/'));
    assert.deepEqual(md.filter((f) => !enFiles.includes(f)), []);
  });

  for (const f of enFiles.filter((x) => !x.endsWith('.json'))) {
    test(`逐行對應：${f}`, () => {
      const zh = lines(TEMPLATE, f);
      const en = lines(EN, f);
      assert.equal(en.length, zh.length, '行數不同');
      const diff: string[] = [];
      zh.forEach((line, i) => {
        const a = shape(line);
        const b = shape(en[i]);
        b.fill = (en[i].match(/\[FILL IN/g) ?? []).length;
        for (const k of Object.keys(a)) if (a[k] !== b[k]) diff.push(`第 ${i + 1} 行 ${k}：${JSON.stringify(a[k])} ≠ ${JSON.stringify(b[k])}`);
      });
      assert.deepEqual(diff, []);
    });
  }

  test('沒有殘留中文（刻意保留的例子除外）', () => {
    const left = enFiles.flatMap((f) => lines(EN, f).map((l, i): [string, number, string] => [f, i + 1, l])).filter(([, , l]) => CJK.test(l) && !ALLOWED_CJK.some((re) => re.test(l)));
    assert.deepEqual(left.map(([f, n, l]) => `${f}:${n} ${l.slice(0, 80)}`), []);
  });

  test('frontmatter 的 paths 與中文版相同（規則載入範圍不能因為語言改變）', () => {
    for (const f of enFiles.filter((x) => x.startsWith('.claude/rules/'))) {
      const paths = (root: string): string => (frontmatterOf(read(root, f)) ?? '').split('\n').filter((l) => !/^description:/.test(l)).join('\n');
      assert.equal(paths(EN), paths(TEMPLATE), f);
    }
  });

  test('project-rules.json：格式與中文版相同，_examples 可以直接用', () => {
    const zh = JSON.parse(read(TEMPLATE, '.claude/hooks/project-rules.json'));
    const en = JSON.parse(read(EN, '.claude/hooks/project-rules.json'));
    for (const k of ['guardMode', 'guard', 'secret', 'notSecret', 'code', 'codeDisable']) assert.deepEqual(en[k], zh[k]);
    assert.equal(en._notes.length, zh['_說明'].length);
    const strip = (rules: unknown): string => JSON.stringify(rules, (key, v) => (key === 'reason' ? undefined : v));
    assert.equal(strip(en._examples), strip(zh['_範例']));
  });

  test('trust.json：設定值與中文版相同，只有說明是英文', () => {
    const zh = JSON.parse(read(TEMPLATE, '.claude/trust.json'));
    const en = JSON.parse(read(EN, '.claude/trust.json'));
    const { _說明: zhNotes, ...zhRest } = zh;
    const { _notes: enNotes, ...enRest } = en;
    assert.deepEqual(enRest, zhRest);
    assert.equal(enNotes.length, zhNotes.length);
  });

  test('.cursorignore 的規則與中文版相同', () => {
    const rules = (root: string): string[] => lines(root, '.cursorignore').filter((l) => l && !l.startsWith('#'));
    assert.deepEqual(rules(EN), rules(TEMPLATE));
  });
});

describe('install.mjs --lang en', () => {
  test('裝出來的是英文版：連結有效、.cursor 已產生並同步、防護自我檢查通過', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(path.join(RULE_ROOT, 'install.mjs'), ['--from-worktree', dir, '--lang', 'en']);
    assert.equal(r.code, 0, r.out);
    for (const f of enFiles) assert.equal(read(dir, f), read(EN, f), f);
    assert.match(read(dir, 'CLAUDE.md'), /4 Top Principles/);
    assert.deepEqual(brokenLinks(dir, listFiles(dir, '', (f) => f.endsWith('.md'))), []);
    assert.match(read(dir, '.cursor/rules/00-project-overview.mdc'), /4 Top Principles/);
    const check = sync(dir, '--check');
    assert.equal(check.code, 0, check.out);
    assert.match(check.out, /\[FILL IN\] placeholders left/);
    const guard = runNode(path.join(dir, 'scripts', 'check-guardrails.mjs'), [], { cwd: dir });
    assert.equal(guard.code, 0, guard.out);
  });

  test('不覆蓋既有的 .cursor：列出來，不自動產生', (t) => {
    const dir = makeEmptyDir(t);
    fs.mkdirSync(path.join(dir, '.cursor', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.cursor', 'rules', 'mine.mdc'), 'mine\n');
    const r = runNode(path.join(RULE_ROOT, 'install.mjs'), ['--from-worktree', dir, '--lang', 'en']);
    assert.equal(r.code, 0, r.out);
    assert.equal(read(dir, '.cursor/rules/mine.mdc'), 'mine\n');
    assert.ok(!fs.existsSync(path.join(dir, '.cursor', 'rules', 'shared.mdc')));
    assert.match(r.out, /sync-cursor-rules\.mjs/);
  });

  test('--lang 只接受 zh-TW 或 en', (t) => {
    const r = runNode(path.join(RULE_ROOT, 'install.mjs'), ['--from-worktree', makeEmptyDir(t), '--lang', 'fr']);
    assert.notEqual(r.code, 0);
    // 物件原型上的名稱不是語言（以前用 in 檢查，toString 會被接受）
    for (const lang of ['toString', 'constructor', '__proto__']) {
      const dir = makeEmptyDir(t);
      const p = runNode(path.join(RULE_ROOT, 'install.mjs'), ['--from-worktree', dir, '--lang', lang]);
      assert.notEqual(p.code, 0, lang);
      assert.match(p.stderr, /Unsupported language/, lang);
      assert.deepEqual(fs.readdirSync(dir), [], `${lang}：不應該寫入任何檔案`);
    }
  });

  test('--diff --lang en 用英文版比對', (t) => {
    const dir = makeEmptyDir(t);
    runNode(path.join(RULE_ROOT, 'install.mjs'), ['--from-worktree', dir, '--lang', 'en']);
    const r = runNode(path.join(RULE_ROOT, 'install.mjs'), ['--from-worktree', dir, '--diff', '--lang', 'en']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /內容不同（0）/);
  });
});
