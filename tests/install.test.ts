// 測試 install.mjs：複製範本到目標專案、不覆蓋既有檔案、dry-run 不寫檔、預設裝最新的版本 tag
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { exists, git, gitAvailable, initRepo, listFiles, makeEmptyDir, makeRuleRepo, read, release, RULE_ROOT, runNode, sync, TEMPLATE, write } from './helpers.ts';

const INSTALL = path.join(RULE_ROOT, 'install.mjs');
// 這裡測的是這個 repo 工作區的範本（預設會裝最新的版本 tag，而 CI 的 checkout 沒有 tag）；從 tag 安裝的行為在下面用假的範本 repo 測
const WORKTREE = '--from-worktree';
const templateFiles = listFiles(TEMPLATE);

describe('install.mjs', () => {
  test('--dry-run 只列出、不寫任何檔案', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [WORKTREE, dir, '--dry-run']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`將複製 ${templateFiles.length} 個檔案`));
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('空專案：複製全部檔案，內容與範本相同，裝完 --check 通過', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [WORKTREE, dir]);
    assert.equal(r.code, 0, r.out);
    for (const f of templateFiles) assert.equal(read(dir, f), read(TEMPLATE, f), f);
    const check = sync(dir, '--check');
    assert.equal(check.code, 0, check.out);
  });

  test('既有檔案不覆蓋，並列出來', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, 'CLAUDE.md', '我自己的 CLAUDE.md\n');
    write(dir, '.claude/settings.json', '{"mine":true}\n');
    const r = runNode(INSTALL, [WORKTREE, dir]);
    assert.equal(r.code, 0);
    assert.equal(read(dir, 'CLAUDE.md'), '我自己的 CLAUDE.md\n');
    assert.equal(read(dir, '.claude/settings.json'), '{"mine":true}\n');
    assert.match(r.out, /2 個檔案已存在，未覆蓋/);
    assert.match(r.out, /CLAUDE\.md/);
  });

  test('既有 settings.json 沒被覆蓋時，要提醒 hook 沒有註冊', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, '.claude/settings.json', '{"mine":true}\n');
    const r = runNode(INSTALL, [WORKTREE, dir]);
    assert.match(r.out, /settings\.json.*hook/s, '沒提醒的話，機密攔截與自動同步會在不知不覺中失效');
  });

  test('安裝時一起複製版本標記，並印出範本版本', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [WORKTREE, dir]);
    const version = read(TEMPLATE, '.claude/TEMPLATE_VERSION').trim();
    assert.equal(read(dir, '.claude/TEMPLATE_VERSION').trim(), version);
    assert.match(r.out, new RegExp(`範本版本：${version.replace(/\./g, '\\.')}`));
  });

  test('--diff：列出缺少與內容不同的檔案，不寫任何檔案', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [WORKTREE, dir]);
    write(dir, 'CLAUDE.md', '我填寫過的 CLAUDE.md\n');
    write(dir, '.claude/TEMPLATE_VERSION', '1.0.0\n');
    fs.rmSync(path.join(dir, 'AGENTS.md'));
    const before = listFiles(dir).map((f) => [f, read(dir, f)]);

    const r = runNode(INSTALL, [WORKTREE, dir, '--diff']);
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
    runNode(INSTALL, [WORKTREE, dir]);
    write(dir, 'AGENTS.md', read(TEMPLATE, 'AGENTS.md').replace(/\n/g, '\r\n'));
    const r = runNode(INSTALL, [WORKTREE, dir, '--diff']);
    assert.doesNotMatch(r.out, /≠ AGENTS\.md/);
    assert.match(r.out, /✓ 版本相同/);
  });

  test('--diff <檔案>：顯示內容差異（- 範本、+ 專案），不寫任何檔案', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [WORKTREE, dir]);
    write(dir, 'CLAUDE.md', read(TEMPLATE, 'CLAUDE.md').replace('## Project Overview', '## Project Overview\n\nDIFF_MARKER_專案說明'));
    const before = read(dir, 'CLAUDE.md');

    const list = runNode(INSTALL, [WORKTREE, dir, '--diff']);
    assert.match(list.out, /--diff CLAUDE\.md/, '清單模式要提示怎麼看內容差異');

    const r = runNode(INSTALL, [WORKTREE, dir, '--diff', 'CLAUDE.md', 'AGENTS.md', 'nope.md']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^\+DIFF_MARKER_專案說明$/m);
    assert.match(r.out, /──── AGENTS\.md ────\n內容相同/);
    assert.match(r.out, /──── nope\.md ────\n範本沒有這個檔案/);
    assert.equal(read(dir, 'CLAUDE.md'), before);
  });

  test('--diff <檔案>：只有換行符不同（CRLF）→ 內容相同', (t) => {
    const dir = makeEmptyDir(t);
    runNode(INSTALL, [WORKTREE, dir]);
    write(dir, 'AGENTS.md', read(TEMPLATE, 'AGENTS.md').replace(/\n/g, '\r\n'));
    assert.match(runNode(INSTALL, [WORKTREE, dir, '--diff', 'AGENTS.md']).out, /內容相同/);
  });

  test('--diff：沒有版本標記的舊專案要說明', (t) => {
    const dir = makeEmptyDir(t);
    const r = runNode(INSTALL, [WORKTREE, dir, '--diff']);
    assert.equal(r.code, 0);
    assert.match(r.out, /沒有版本標記/);
  });

  test('沒給路徑、路徑不存在、路徑是檔案 → 失敗', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, 'a-file.txt', 'x');
    assert.equal(runNode(INSTALL, [WORKTREE]).code, 1);
    assert.equal(runNode(INSTALL, [WORKTREE, path.join(dir, 'nope')]).code, 1);
    assert.equal(runNode(INSTALL, [WORKTREE, path.join(dir, 'a-file.txt')]).code, 1);
  });
});

describe('install.mjs 從版本 tag 安裝', { skip: gitAvailable() ? false : '需要 git' }, () => {
  const BASE = {
    'template/CLAUDE.md': '中文 CLAUDE v1\n',
    'template/AGENTS.md': 'agents v1\n',
    'template/.cursor/rules/shared.mdc': '產生的中文規則 v1\n',
    'i18n/en/CLAUDE.md': 'English CLAUDE v1\n',
  };
  const install = (repo: string, ...args: string[]) => runNode(path.join(repo, 'install.mjs'), args);

  test('預設裝最新的版本 tag：工作區還沒發布的修改不會裝進去，版本號與內容一致', (t) => {
    const repo = makeRuleRepo(t, BASE);
    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n' });
    release(repo, '1.0.1', { 'template/AGENTS.md': 'agents 1.0.1（tag 比較晚打，但版本比較舊）\n' });
    write(repo, 'template/AGENTS.md', 'agents 還沒發布\n');
    write(repo, 'template/docs/unreleased.md', '還沒 commit 的新檔\n');

    const preview = install(repo, makeEmptyDir(t), '--dry-run');
    assert.equal(preview.code, 0, preview.out);
    assert.match(preview.out, /範本版本：1\.1\.0（git tag v1\.1\.0）/);
    assert.doesNotMatch(preview.out, /unreleased\.md/);

    const dir = makeEmptyDir(t);
    const r = install(repo, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /範本版本：1\.1\.0（git tag v1\.1\.0）/);
    assert.doesNotMatch(r.out, /不是正式發布的版本/);
    assert.equal(read(dir, 'AGENTS.md'), 'agents v2\n');
    assert.equal(read(dir, '.claude/TEMPLATE_VERSION'), '1.1.0\n');
    assert.ok(!exists(dir, 'docs/unreleased.md'), '工作區沒 commit 的檔案不可裝進去');

    // --diff 也跟同一個 tag 比
    assert.match(install(repo, dir, '--diff').out, /✓ 版本相同[\s\S]*內容不同（0）/);
    write(dir, 'AGENTS.md', 'agents 專案改過\n');
    const diff = install(repo, dir, '--diff', 'AGENTS.md');
    assert.match(diff.out, /範本：1\.1\.0（git tag v1\.1\.0）/);
    assert.match(diff.out, /^-agents v2$/m);
    assert.match(diff.out, /^\+agents 專案改過$/m);
  });

  test('--from-worktree：裝範本 repo 的工作區，並標明不是正式發布的版本', (t) => {
    const repo = makeRuleRepo(t, BASE);
    write(repo, 'template/AGENTS.md', 'agents 還沒發布\n');
    const dir = makeEmptyDir(t);
    const r = install(repo, dir, '--from-worktree');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /範本版本：1\.0\.0（--from-worktree：範本 repo 的工作區，不是正式發布的版本）/);
    assert.equal(read(dir, 'AGENTS.md'), 'agents 還沒發布\n');
  });

  test('沒有版本 tag、不是 git repo、範本放在別的 git repo 底下 → 用工作區並提示', (t) => {
    // 不是 git repo（例如下載 zip）
    const plain = makeEmptyDir(t);
    fs.copyFileSync(path.join(RULE_ROOT, 'install.mjs'), path.join(plain, 'install.mjs'));
    fs.cpSync(path.join(RULE_ROOT, 'lib'), path.join(plain, 'lib'), { recursive: true });
    for (const [rel, content] of Object.entries({ ...BASE, 'template/.claude/TEMPLATE_VERSION': '1.0.0\n' })) write(plain, rel, content);
    const zip = install(plain, makeEmptyDir(t));
    assert.equal(zip.code, 0, zip.out);
    assert.match(zip.out, /範本版本：1\.0\.0（範本 repo 的工作區）\n⚠ 不是正式發布的版本（不是 git clone 下來的範本 repo）/);

    // 有 git 但沒有版本 tag
    initRepo(plain);
    git(plain, 'add', '-A');
    git(plain, 'commit', '-qm', 'init');
    write(plain, 'template/AGENTS.md', 'agents 還沒發布\n');
    const dir = makeEmptyDir(t);
    const noTag = install(plain, dir);
    assert.equal(noTag.code, 0, noTag.out);
    assert.match(noTag.out, /⚠ 不是正式發布的版本（範本 repo 沒有版本 tag）/);
    assert.equal(read(dir, 'AGENTS.md'), 'agents 還沒發布\n');

    // 範本解壓縮在別的 git repo 底下：那個 repo 的 tag 不是範本的版本
    const outer = makeEmptyDir(t);
    initRepo(outer);
    write(outer, 'README.md', 'outer\n');
    git(outer, 'add', '-A');
    git(outer, 'commit', '-qm', 'outer');
    git(outer, 'tag', 'v9.0.0');
    fs.cpSync(plain, path.join(outer, 'rules'), { recursive: true, filter: (src) => path.basename(src) !== '.git' });
    const nested = install(path.join(outer, 'rules'), makeEmptyDir(t));
    assert.equal(nested.code, 0, nested.out);
    assert.match(nested.out, /範本版本：1\.0\.0（範本 repo 的工作區）\n⚠ 不是正式發布的版本（不是 git clone 下來的範本 repo）/);
  });

  test('從 tag 安裝：中文版複製 .cursor/，英文版不複製（由同步腳本產生）；兩者都複製版本標記', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const zh = makeEmptyDir(t);
    assert.equal(install(repo, zh).code, 0);
    assert.equal(read(zh, 'CLAUDE.md'), '中文 CLAUDE v1\n');
    assert.equal(read(zh, '.cursor/rules/shared.mdc'), '產生的中文規則 v1\n');
    assert.equal(read(zh, '.claude/TEMPLATE_VERSION'), '1.0.0\n');

    const en = makeEmptyDir(t);
    const r = install(repo, en, '--lang', 'en');
    assert.equal(r.code, 0, r.out);
    assert.equal(read(en, 'CLAUDE.md'), 'English CLAUDE v1\n');
    assert.equal(read(en, 'AGENTS.md'), 'agents v1\n', '沒有翻譯的檔案用範本原檔');
    assert.ok(!exists(en, '.cursor/rules/shared.mdc'), '英文版不可複製中文的 .cursor 產生檔');
    assert.equal(read(en, '.claude/TEMPLATE_VERSION'), '1.0.0\n');
  });

  test('從 tag 安裝的 git hook 保有執行權限', { skip: process.platform === 'win32' && 'Windows 沒有執行權限位元' }, (t) => {
    const repo = makeRuleRepo(t, BASE);
    release(repo, '1.1.0', { 'template/scripts/git-hooks/pre-commit': '#!/bin/sh\nexit 0\n' }, { executable: ['template/scripts/git-hooks/pre-commit'] });
    const dir = makeEmptyDir(t);
    assert.equal(install(repo, dir).code, 0);
    assert.ok(fs.statSync(path.join(dir, 'scripts', 'git-hooks', 'pre-commit')).mode & 0o100);
    assert.equal(fs.statSync(path.join(dir, 'AGENTS.md')).mode & 0o111, 0, '一般檔案不可變成可執行');
  });

  test('真實範本從 tag 安裝：中文與英文版的 .cursor 同步檢查、防護自我檢查都通過', (t) => {
    const repo = makeEmptyDir(t);
    fs.cpSync(TEMPLATE, path.join(repo, 'template'), { recursive: true });
    fs.cpSync(path.join(RULE_ROOT, 'i18n'), path.join(repo, 'i18n'), { recursive: true });
    fs.copyFileSync(INSTALL, path.join(repo, 'install.mjs'));
    fs.cpSync(path.join(RULE_ROOT, 'lib'), path.join(repo, 'lib'), { recursive: true });
    initRepo(repo);
    release(repo, '1.0.0');
    write(repo, 'template/.claude/rules/shared.md', `${read(repo, 'template/.claude/rules/shared.md')}\n- UNRELEASED_MARKER\n`);

    for (const lang of ['zh-TW', 'en']) {
      const dir = makeEmptyDir(t);
      const r = install(repo, dir, '--lang', lang);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /git tag v1\.0\.0/);
      assert.doesNotMatch(read(dir, '.claude/rules/shared.md'), /UNRELEASED_MARKER/, lang);
      const check = sync(dir, '--check');
      assert.equal(check.code, 0, `${lang}：${check.out}`);
      const guard = runNode(path.join(dir, 'scripts', 'check-guardrails.mjs'), [], { cwd: dir });
      assert.equal(guard.code, 0, `${lang}：${guard.out}`);
    }
  });
});
