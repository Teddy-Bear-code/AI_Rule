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

  test('沒給路徑、路徑不存在、路徑是檔案 → 失敗', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, 'a-file.txt', 'x');
    assert.equal(runNode(INSTALL, []).code, 1);
    assert.equal(runNode(INSTALL, [path.join(dir, 'nope')]).code, 1);
    assert.equal(runNode(INSTALL, [path.join(dir, 'a-file.txt')]).code, 1);
  });
});
