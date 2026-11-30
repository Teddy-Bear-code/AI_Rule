// 測試 install.mjs：複製範本到目標專案、不覆蓋既有檔案、dry-run 不寫檔
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { listFiles, makeEmptyDir, read, RULE_ROOT, runNode, sync, TEMPLATE, write } from './helpers.mjs';

const INSTALL = path.join(RULE_ROOT, 'install.mjs');
const templateFiles = listFiles(TEMPLATE);

describe('install.mjs', () => {
  test('--dry-run 只列出、不寫任何檔案', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [dir, '--dry-run']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`將複製 ${templateFiles.length} 個檔案`));
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('空專案：複製全部檔案，內容與範本相同，裝完 --check 通過', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [dir]);
    assert.equal(r.code, 0, r.out);
    for (const f of templateFiles) assert.equal(read(dir, f), read(TEMPLATE, f), f);
    const check = sync(dir, '--check');
    assert.equal(check.code, 0, check.out);
  });

  test('既有檔案不覆蓋，並列出來', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, 'CLAUDE.md', '我自己的 CLAUDE.md\n');
    write(dir, '.claude/settings.json', '{"mine":true}\n');
    const r = runNode(INSTALL, [dir]);
    assert.equal(r.code, 0);
    assert.equal(read(dir, 'CLAUDE.md'), '我自己的 CLAUDE.md\n');
    assert.equal(read(dir, '.claude/settings.json'), '{"mine":true}\n');
    assert.match(r.out, /2 個檔案已存在，未覆蓋/);
    assert.match(r.out, /CLAUDE\.md/);
  });

  test('既有 settings.json 沒被覆蓋時，要提醒 hook 沒有註冊', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, '.claude/settings.json', '{"mine":true}\n');
    const r = runNode(INSTALL, [dir]);
    assert.match(r.out, /settings\.json.*hook/s, '沒提醒的話，機密攔截與自動同步會在不知不覺中失效');
  });

  test('安裝時一起複製版本標記，並印出範本版本', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [dir]);
    const version = read(TEMPLATE, '.claude/TEMPLATE_VERSION').trim();
    assert.equal(read(dir, '.claude/TEMPLATE_VERSION').trim(), version);
    assert.match(r.out, new RegExp(`範本版本：${version.replace(/\./g, '\\.')}`));
  });

  test('--diff：列出缺少與內容不同的檔案，不寫任何檔案', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [dir]);
    write(dir, 'CLAUDE.md', '我填寫過的 CLAUDE.md\n');
    write(dir, '.claude/TEMPLATE_VERSION', '1.0.0\n');
    fs.rmSync(path.join(dir, 'AGENTS.md'));
    const before = listFiles(dir).map((f) => [f, read(dir, f)]);

    const r = runNode(INSTALL, [dir, '--diff']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /專案版本：1\.0\.0/);
    assert.match(r.out, /--update --dry-run/, '版本落後時要提示可以用 --update 自動合併');
    assert.match(r.out, /\+ AGENTS\.md/);
    assert.match(r.out, /≠ CLAUDE\.md/);
    assert.match(r.out, /≠ \.claude\/TEMPLATE_VERSION/);
    assert.doesNotMatch(r.out, /\.cursor\//, '.cursor/ 是產生的檔案，不列入比較');
    assert.deepEqual(listFiles(dir).map((f) => [f, read(dir, f)]), before, '--diff 不可寫入任何檔案');
  });

  test('--diff：只有換行符不同（CRLF）不算內容不同', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [dir]);
    write(dir, 'AGENTS.md', read(TEMPLATE, 'AGENTS.md').replace(/\n/g, '\r\n'));
    const r = runNode(INSTALL, [dir, '--diff']);
    assert.doesNotMatch(r.out, /≠ AGENTS\.md/);
    assert.match(r.out, /✓ 版本相同/);
  });

  test('--diff <檔案>：顯示內容差異（- 範本、+ 專案），不寫任何檔案', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [dir]);
    write(dir, 'CLAUDE.md', read(TEMPLATE, 'CLAUDE.md').replace('## Project Overview', '## Project Overview\n\nDIFF_MARKER_專案說明'));
    const before = read(dir, 'CLAUDE.md');

    const list = runNode(INSTALL, [dir, '--diff']);
    assert.match(list.out, /--diff CLAUDE\.md/, '清單模式要提示怎麼看內容差異');

    const r = runNode(INSTALL, [dir, '--diff', 'CLAUDE.md', 'AGENTS.md', 'nope.md']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^\+DIFF_MARKER_專案說明$/m);
    assert.match(r.out, /──── AGENTS\.md ────\n內容相同/);
    assert.match(r.out, /──── nope\.md ────\n範本沒有這個檔案/);
    assert.equal(read(dir, 'CLAUDE.md'), before);
  });

  test('--diff <檔案>：只有換行符不同（CRLF）→ 內容相同', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [dir]);
    write(dir, 'AGENTS.md', read(TEMPLATE, 'AGENTS.md').replace(/\n/g, '\r\n'));
    assert.match(runNode(INSTALL, [dir, '--diff', 'AGENTS.md']).out, /內容相同/);
  });

  test('--diff：沒有版本標記的舊專案要說明', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [dir, '--diff']);
    assert.equal(r.code, 0);
    assert.match(r.out, /沒有版本標記/);
  });

  test('沒給路徑、路徑不存在、路徑是檔案 → 失敗', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, 'a-file.txt', 'x');
    assert.equal(runNode(INSTALL, []).code, 1);
    assert.equal(runNode(INSTALL, [path.join(dir, 'nope')]).code, 1);
    assert.equal(runNode(INSTALL, [path.join(dir, 'a-file.txt')]).code, 1);
  });
});
