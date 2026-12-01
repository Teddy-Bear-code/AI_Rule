// 測試 install.mjs --update：三方合併升級
// 自己建假的範本 repo 並打版本 tag，不依賴這個 repo 的真實歷史（CI 的 checkout 沒有 tag）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { exists, git, gitAvailable, initRepo, listFiles, makeEmptyDir, makeRuleRepo, read, release, remove, RULE_ROOT, runNode, sync, TEMPLATE, write } from './helpers.ts';

const skip = gitAvailable() ? false : '需要 git';

function commitAll(dir: string, message: string): void {
  git(dir, 'add', '-A');
  const r = git(dir, 'commit', '-q', '-m', message);
  assert.equal(r.code, 0, r.out);
}

/** 用範本 repo 最新的版本 tag 安裝一個專案並 commit（模擬「當初安裝的專案」） */
function installProject(t: TestContext, repo: string, ...args: string[]): string {
  const dir = makeEmptyDir(t);
  const r = runNode(path.join(repo, 'install.mjs'), [dir, ...args]);
  assert.equal(r.code, 0, r.out);
  initRepo(dir);
  commitAll(dir, 'install');
  return dir;
}

const update = (repo: string, dir: string, ...args: string[]) => runNode(path.join(repo, 'install.mjs'), [dir, '--update', ...args]);
const snapshot = (dir: string): [string, string][] => listFiles(dir, '', (f) => !f.startsWith('.git/')).map((f) => [f, read(dir, f)]);
const version = (dir: string): string => read(dir, '.claude/TEMPLATE_VERSION').trim();

const CLAUDE_V1 = '# 專案規則\n\n## 專案概述\n\n【填寫】專案名稱\n\n## 原則\n\n- 第一條原則：資料安全優先\n- 第二條原則：正確性優先\n- 第三條原則：可維護性優先\n';
const SETTINGS_V1 = '{\n  "permissions": {\n    "ask": [\n      "Bash(git push:*)"\n    ],\n    "deny": [\n      "Read(./**/.env)"\n    ]\n  }\n}\n';
const HOOK_V1 = 'export const a = 1;\n// 1\n// 2\n// 3\n// 4\nexport const b = 2;\n';
const BASE = {
  'template/CLAUDE.md': CLAUDE_V1,
  'template/AGENTS.md': 'agents v1\n',
  'template/.claude/settings.json': SETTINGS_V1,
  'template/.claude/rules/python.md': 'python v1\n',
  'template/.claude/hooks/guard.mjs': HOOK_V1,
  'template/docs/old.md': 'old doc\n',
  'template/docs/other.md': 'other v1\n',
};

describe('install.mjs --update', { skip }, () => {
  test('專案沒改過 → 換成新版；只有專案改過 → 保留；範本新增 → 補上；版本改成新版', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'docs/other.md', '專案自己改的 other\n');
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n', 'template/docs/new.md': 'new\n' });

    const r = update(repo, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /v1\.0\.0 → v1\.1\.0/);
    assert.match(r.out, /↑ AGENTS\.md/);
    assert.match(r.out, /\+ docs\/new\.md/);
    assert.equal(read(dir, 'AGENTS.md'), 'agents v2\n');
    assert.equal(read(dir, 'docs/other.md'), '專案自己改的 other\n');
    assert.equal(read(dir, 'docs/new.md'), 'new\n');
    assert.equal(version(dir), '1.1.0');
  });

  test('--dry-run：列出會做什麼，不寫任何檔案（專案有未 commit 的修改也可以預覽）', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'docs/other.md', '還沒 commit\n');
    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n', 'template/docs/new.md': 'new\n' });
    const before = snapshot(dir);

    const r = update(repo, dir, '--dry-run');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /↑ AGENTS\.md/);
    assert.match(r.out, /還沒 commit 的修改/);
    assert.deepEqual(snapshot(dir), before, '--dry-run 不可寫入任何檔案');
  });

  test('兩邊改不同地方 → 自動合併；專案是 CRLF 就維持 CRLF', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'CLAUDE.md', CLAUDE_V1.replace('【填寫】專案名稱', '訂單系統').replace(/\n/g, '\r\n'));
    commitAll(dir, 'fill in');
    release(repo, '1.1.0', { 'template/CLAUDE.md': CLAUDE_V1.replace('可維護性優先', '可維護性與可讀性優先') });

    const r = update(repo, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /⇄ CLAUDE\.md/);
    const merged = read(dir, 'CLAUDE.md');
    assert.match(merged, /訂單系統/, '專案填寫的內容要保留');
    assert.match(merged, /可維護性與可讀性優先/, '範本的修改要合併進來');
    assert.doesNotMatch(merged.replace(/\r\n/g, ''), /\n/, '換行要維持 CRLF');
  });

  test('衝突：放到 .template-update/、原檔不動、版本不改；--continue 擋衝突標記，解完才搬回', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'CLAUDE.md', CLAUDE_V1.replace('正確性優先', '正確性優先（專案版）'));
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/CLAUDE.md': CLAUDE_V1.replace('正確性優先', '正確性優先（範本版）'), 'template/AGENTS.md': 'agents v2\n' });
    const projectClaude = read(dir, 'CLAUDE.md');

    const r = update(repo, dir);
    assert.equal(r.code, 1, '還有檔案要處理時 exit 1');
    assert.match(r.out, /! CLAUDE\.md（衝突 1 處）/);
    assert.equal(read(dir, 'CLAUDE.md'), projectClaude, '原檔不可寫入衝突標記');
    assert.equal(read(dir, 'AGENTS.md'), 'agents v2\n', '沒有衝突的檔案照常更新');
    assert.equal(version(dir), '1.0.0', '還有衝突就不改版本（不然下次會用新版當基準，範本的修改就漏掉了）');
    const staged = read(dir, '.template-update/files/CLAUDE.md');
    assert.match(staged, /^<<<<<<< 你的專案$/m);
    assert.match(staged, /^>>>>>>> 範本 v1\.1\.0$/m);
    assert.doesNotMatch(git(dir, 'status', '--porcelain').stdout, /template-update/, '暫存區自己帶 .gitignore，不會被誤 commit');

    assert.match(update(repo, dir).out, /上一次更新還沒完成/, '暫存區還在時不可以再開始一次更新');
    const blocked = update(repo, dir, '--continue');
    assert.equal(blocked.code, 1);
    assert.match(blocked.out, /CLAUDE\.md：還有衝突標記/);

    const resolved = CLAUDE_V1.replace('正確性優先', '正確性優先（合併後）');
    write(dir, '.template-update/files/CLAUDE.md', resolved);
    const done = update(repo, dir, '--continue');
    assert.equal(done.code, 0, done.out);
    assert.equal(read(dir, 'CLAUDE.md'), resolved);
    assert.equal(version(dir), '1.1.0');
    assert.ok(!exists(dir, '.template-update'), '完成後刪掉暫存區');
  });

  test('JSON 兩邊都改過 → 不自動寫入、交給你確認；--continue 擋壞掉的 JSON；刪掉暫存檔 ＝ 保留專案版本', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    const projectSettings = SETTINGS_V1.replace('"Bash(git push:*)"', '"Bash(git push:*)",\n      "Bash(terraform apply:*)"');
    write(dir, '.claude/settings.json', projectSettings);
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/.claude/settings.json': SETTINGS_V1.replace('"Read(./**/.env)"', '"Read(./**/.env)",\n      "Read(./**/*.pem)"') });

    const r = update(repo, dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /! \.claude\/settings\.json（JSON 兩邊都改過/);
    assert.equal(read(dir, '.claude/settings.json'), projectSettings);
    const staged = read(dir, '.template-update/files/.claude/settings.json');
    assert.match(staged, /terraform apply/);
    assert.match(staged, /\*\.pem/, '暫存檔是合併結果，方便確認');

    write(dir, '.template-update/files/.claude/settings.json', staged.replace('"Bash(terraform apply:*)"', '"Bash(terraform apply:*)",'));
    const blocked = update(repo, dir, '--continue');
    assert.equal(blocked.code, 1);
    assert.match(blocked.out, /JSON 格式錯誤/);

    remove(dir, '.template-update/files/.claude/settings.json');
    const done = update(repo, dir, '--continue');
    assert.equal(done.code, 0, done.out);
    assert.match(done.out, /保留專案原本的版本/);
    assert.equal(read(dir, '.claude/settings.json'), projectSettings);
    assert.equal(version(dir), '1.1.0');
  });

  test('合併後 .mjs 語法錯誤 → 不寫入，交給你處理', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, '.claude/hooks/guard.mjs', HOOK_V1.replace('export const a = 1;', 'export const a = (1;'));
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/.claude/hooks/guard.mjs': HOOK_V1.replace('export const b = 2;', 'export const b = 3;') });

    const r = update(repo, dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /! \.claude\/hooks\/guard\.mjs（合併後語法錯誤/);
    assert.match(update(repo, dir, '--continue').out, /guard\.mjs：.*Error/);
  });

  test('--abort：刪掉暫存區、版本不變，提醒已更新的檔案要自己用 git 還原', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'CLAUDE.md', CLAUDE_V1.replace('正確性優先', '正確性優先（專案版）'));
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/CLAUDE.md': CLAUDE_V1.replace('正確性優先', '正確性優先（範本版）') });
    update(repo, dir);

    const r = update(repo, dir, '--abort');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /git restore/);
    assert.ok(!exists(dir, '.template-update'));
    assert.equal(version(dir), '1.0.0');
    assert.match(update(repo, dir, '--continue').out, /沒有進行中的更新/);
  });

  test('--continue：原檔在放進暫存區之後被改過 → 拒絕，不蓋掉那些修改', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'CLAUDE.md', CLAUDE_V1.replace('正確性優先', '正確性優先（專案版）'));
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/CLAUDE.md': CLAUDE_V1.replace('正確性優先', '正確性優先（範本版）') });
    update(repo, dir);
    write(dir, '.template-update/files/CLAUDE.md', CLAUDE_V1);
    const edited = `${read(dir, 'CLAUDE.md')}- 更新途中又手動加的規則\n`;
    write(dir, 'CLAUDE.md', edited);

    const r = update(repo, dir, '--continue');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /CLAUDE\.md：.*被改過/);
    assert.equal(read(dir, 'CLAUDE.md'), edited, '手動加的修改不可被蓋掉');
    assert.equal(version(dir), '1.0.0');
  });

  test('--base 沒有接版本號 → 拒絕（不可默默改用專案的版本）', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    const r = update(repo, dir, '--base');
    assert.equal(r.code, 1);
    assert.match(r.out, /--base 後面要接版本號/);
  });

  test('--continue：state.json 被改成專案外的路徑 → 拒絕，不寫檔', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'CLAUDE.md', CLAUDE_V1.replace('正確性優先', '正確性優先（專案版）'));
    commitAll(dir, 'customize');
    release(repo, '1.1.0', { 'template/CLAUDE.md': CLAUDE_V1.replace('正確性優先', '正確性優先（範本版）') });
    update(repo, dir);
    const state = JSON.parse(read(dir, '.template-update/state.json'));
    state.files = [{ rel: '../outside.md' }];
    write(dir, '.template-update/state.json', JSON.stringify(state));
    write(dir, '.template-update/outside.md', '不該被搬出去\n');

    const r = update(repo, dir, '--continue');
    assert.equal(r.code, 1);
    assert.match(r.out, /不合法的路徑/);
    assert.ok(!fs.existsSync(path.join(dir, '..', 'outside.md')));
    assert.equal(version(dir), '1.0.0');
  });

  test('不刪任何檔案：專案刪掉的不補回（防護檔案要警告）、範本移除的只列出來', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    remove(dir, '.claude/rules/python.md');
    remove(dir, '.claude/hooks/guard.mjs');
    commitAll(dir, 'remove unused');
    release(repo, '1.1.0', {
      'template/.claude/rules/python.md': 'python v2\n',
      'template/.claude/hooks/guard.mjs': HOOK_V1.replace('= 2', '= 3'),
      'template/docs/old.md': null,
    });

    const r = update(repo, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /- \.claude\/rules\/python\.md/);
    assert.match(r.out, /- \.claude\/hooks\/guard\.mjs（⚠ 這是防護相關檔案/);
    assert.match(r.out, /× docs\/old\.md/);
    assert.ok(!exists(dir, '.claude/rules/python.md'), '專案刪掉的檔案不可補回來');
    assert.ok(exists(dir, 'docs/old.md'), '範本移除的檔案不可自動刪除');
  });

  test('安全檢查：專案有未 commit 的修改 → 拒絕；不是 git repo → 拒絕，除非加 --no-git-check', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    write(dir, 'docs/other.md', '還沒 commit\n');
    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n' });

    const dirty = update(repo, dir);
    assert.equal(dirty.code, 1);
    assert.match(dirty.out, /還沒 commit 的修改/);
    assert.equal(read(dir, 'AGENTS.md'), 'agents v1\n', '拒絕時不可寫入任何檔案');

    const plain = makeEmptyDir(t);
    runNode(path.join(repo, 'install.mjs'), [plain]);
    write(plain, '.claude/TEMPLATE_VERSION', '1.0.0\n');
    const notRepo = update(repo, plain);
    assert.equal(notRepo.code, 1);
    assert.match(notRepo.out, /不是 git repo.*--no-git-check/s);
    assert.equal(update(repo, plain, '--no-git-check').code, 0);
    assert.equal(read(plain, 'AGENTS.md'), 'agents v2\n');
  });

  test('版本：已是最新 → 不動；專案比範本新 → 拒絕；找不到 tag 或沒有版本標記 → 提示 --base / --diff', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    assert.match(update(repo, dir).out, /已是最新版本/);

    write(dir, '.claude/TEMPLATE_VERSION', '9.0.0\n');
    commitAll(dir, 'newer');
    assert.match(update(repo, dir).out, /比範本 repo 最新的 tag v1\.0\.0 還新/);

    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n' });
    write(dir, '.claude/TEMPLATE_VERSION', '0.9.0\n');
    commitAll(dir, 'unknown');
    const noTag = update(repo, dir);
    assert.equal(noTag.code, 1);
    assert.match(noTag.out, /找不到 v0\.9\.0.*--base/s);

    remove(dir, '.claude/TEMPLATE_VERSION');
    commitAll(dir, 'no marker');
    assert.match(update(repo, dir).out, /沒有 \.claude\/TEMPLATE_VERSION.*--diff.*--base/s);
    const withBase = update(repo, dir, '--base', '1.0.0');
    assert.equal(withBase.code, 0, withBase.out);
    assert.equal(read(dir, 'AGENTS.md'), 'agents v2\n');
    assert.equal(version(dir), '1.1.0');
  });

  test('範本放在別的 git repo 底下 → 拒絕，不會用外層 repo 的 tag 把版本改成不存在的版本', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    // 外層 repo 剛好有專案的版本與更新的 tag（2026-12-01 實測：以前會顯示成功、把專案改成 9.9.9）
    const outer = makeEmptyDir(t);
    initRepo(outer);
    write(outer, 'README.md', 'outer\n');
    commitAll(outer, 'outer');
    git(outer, 'tag', 'v1.0.0');
    git(outer, 'commit', '-q', '--allow-empty', '-m', 'newer');
    git(outer, 'tag', 'v9.9.9');
    const nested = path.join(outer, 'vendor', 'rules');
    fs.cpSync(repo, nested, { recursive: true, filter: (src) => path.basename(src) !== '.git' });

    for (const args of [['--dry-run'], []]) {
      const r = update(nested, dir, ...args);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /要從 git clone 下來的範本 repo 執行.*別的 git repo 底下/s);
    }
    assert.equal(version(dir), '1.0.0');
    assert.equal(git(dir, 'status', '--porcelain').out.trim(), '');
  });

  test('最新的 tag 裡沒有 template/ → 拒絕，不把空的範本當成新版', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    const empty = git(repo, 'commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', 'empty').out.trim();
    git(repo, 'tag', 'v2.0.0', empty);
    const r = update(repo, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /v2\.0\.0 裡沒有 template\//);
    assert.equal(version(dir), '1.0.0');
  });

  test('只裝正式發布的版本：範本 repo 工作區沒 commit 的修改不會裝進去；--from-worktree 才會', (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n' });
    write(repo, 'template/AGENTS.md', 'agents 還沒發布\n');

    assert.equal(update(repo, dir, '--dry-run').code, 0);
    assert.equal(update(repo, dir).code, 0);
    assert.equal(read(dir, 'AGENTS.md'), 'agents v2\n');

    const other = installProject(t, repo);
    write(other, '.claude/TEMPLATE_VERSION', '1.0.0\n');
    write(other, 'AGENTS.md', 'agents v1\n');
    commitAll(other, 'pretend v1.0.0');
    const r = update(repo, other, '--from-worktree');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /--from-worktree/);
    assert.equal(read(other, 'AGENTS.md'), 'agents 還沒發布\n');
  });

  test('語言：依專案的 CLAUDE.md 判斷用英文版；--lang 跟專案不一致 → 拒絕', (t) => {
    const repo = makeRuleRepo(t, {
      ...BASE,
      'i18n/en/CLAUDE.md': '# Project Rules\n\n## Project Overview\n\n[FILL IN] project name\n\n## Principles\n\n- First principle: data safety first\n- Second principle: correctness first\n',
      'i18n/en/AGENTS.md': 'agents en v1\n',
    });
    const dir = installProject(t, repo, '--lang', 'en');
    release(repo, '1.1.0', { 'template/AGENTS.md': 'agents v2\n', 'i18n/en/AGENTS.md': 'agents en v2\n' });

    const wrong = update(repo, dir, '--lang', 'zh-TW');
    assert.equal(wrong.code, 1);
    assert.match(wrong.out, /看起來是 en 版/);

    const r = update(repo, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /語言：en（依專案的 CLAUDE\.md 判斷）/);
    assert.equal(read(dir, 'AGENTS.md'), 'agents en v2\n');
    assert.equal(read(dir, '.claude/settings.json'), SETTINGS_V1, '沒有翻譯的檔案用範本原檔');
  });

  test('新增的 git hook 保有執行權限', { skip: process.platform === 'win32' && 'Windows 沒有執行權限位元' }, (t) => {
    const repo = makeRuleRepo(t, BASE);
    const dir = installProject(t, repo);
    release(repo, '1.1.0', { 'template/scripts/git-hooks/post-commit': '#!/bin/sh\nexit 0\n' }, { executable: ['template/scripts/git-hooks/post-commit'] });
    assert.equal(update(repo, dir).code, 0);
    assert.ok(fs.statSync(path.join(dir, 'scripts', 'git-hooks', 'post-commit')).mode & 0o100);
  });

  test('真實範本：更新完重新產生 .cursor/rules、防護自我檢查通過', (t) => {
    const repo = makeEmptyDir(t);
    fs.cpSync(TEMPLATE, path.join(repo, 'template'), { recursive: true });
    fs.cpSync(path.join(RULE_ROOT, 'i18n'), path.join(repo, 'i18n'), { recursive: true });
    fs.copyFileSync(path.join(RULE_ROOT, 'install.mjs'), path.join(repo, 'install.mjs'));
    fs.cpSync(path.join(RULE_ROOT, 'lib'), path.join(repo, 'lib'), { recursive: true });
    initRepo(repo);
    release(repo, '1.0.0');
    const dir = installProject(t, repo);
    const shared = read(repo, 'template/.claude/rules/shared.md');
    release(repo, '1.1.0', { 'template/.claude/rules/shared.md': `${shared}\n- UPDATE_MARKER 範本新加的規則\n` });

    const r = update(repo, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /✓ 重新產生 \.cursor\/rules/);
    assert.match(r.out, /✓ 防護自我檢查/);
    assert.match(read(dir, '.cursor/rules/shared.mdc'), /UPDATE_MARKER/);
    const check = sync(dir, '--check');
    assert.equal(check.code, 0, check.out);
  });
});
