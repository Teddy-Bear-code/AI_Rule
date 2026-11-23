// 測試 scripts/git-hooks/pre-commit：Claude、Cursor、手動 commit 都要擋下沒同步的規則
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { append, git, gitAvailable, lines, makeSandbox, read, sync, write } from './helpers.mjs';

function setupRepo(t) {
  const dir = makeSandbox(t);
  sync(dir);
  for (const args of [
    ['init', '-q'],
    ['config', 'user.name', 'rule-test'],
    ['config', 'user.email', 'rule-test@example.invalid'],
    ['config', 'core.autocrlf', 'false'],
    ['config', 'core.hooksPath', 'scripts/git-hooks'],
    ['add', '-A'],
  ]) {
    assert.equal(git(dir, ...args).code, 0, `git ${args.join(' ')}`);
  }
  const init = git(dir, 'commit', '-qm', 'init');
  assert.equal(init.code, 0, `同步狀態下的第一個 commit 應成功：${init.out}`);
  return dir;
}

const commit = (dir, msg = 'docs(rules): test') => git(dir, 'commit', '-qm', msg);

describe('git pre-commit hook', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('改了規則沒同步就 commit → 擋下', (t) => {
    const dir = setupRepo(t);
    append(dir, '.claude/rules/backend.md', '- 新規則\n');
    git(dir, 'add', '.claude/rules/backend.md');
    const r = commit(dir);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /AI 規則檢查未通過/);
  });

  test('同步了，但產生的 .cursor/ 沒有 git add → 擋下', (t) => {
    const dir = setupRepo(t);
    append(dir, '.claude/rules/backend.md', '- 新規則\n');
    sync(dir);
    git(dir, 'add', '.claude/rules/backend.md');
    const r = commit(dir);
    assert.notEqual(r.code, 0, '來源進了 commit、產生檔沒進，commit 後兩邊就不一致');
    assert.match(r.out, /\.cursor/);
  });

  test('新增規則檔：同步了，但新產生的 .mdc 沒有 git add → 擋下', (t) => {
    const dir = setupRepo(t);
    write(dir, '.claude/docs/shared/zz-new.md', '# 新指南\n');
    sync(dir);
    git(dir, 'add', '.claude/docs/shared/zz-new.md');
    assert.notEqual(commit(dir).code, 0);
  });

  test('同步並且一起 git add → 通過', (t) => {
    const dir = setupRepo(t);
    append(dir, '.claude/rules/backend.md', '- 新規則\n');
    sync(dir);
    git(dir, 'add', '.claude/rules/backend.md', '.cursor');
    const r = commit(dir);
    assert.equal(r.code, 0, r.out);
  });

  test('只 commit 程式碼、規則沒動 → 通過', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/app.ts', 'export const x = 1;\n');
    git(dir, 'add', 'src/app.ts');
    assert.equal(commit(dir, 'feat(app): x').code, 0);
  });

  test('.mdc 被手動改過 → 擋下', (t) => {
    const dir = setupRepo(t);
    append(dir, '.cursor/rules/backend.mdc', '- 手改\n');
    git(dir, 'add', '.cursor/rules/backend.mdc');
    const r = commit(dir);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /被手動修改過/);
  });

  test('規則檔超過大小上限 → 擋下', (t) => {
    const dir = setupRepo(t);
    write(dir, '.claude/docs/gotchas/zz.md', `# 太長\n${lines(200)}`);
    sync(dir);
    git(dir, 'add', '-A');
    const r = commit(dir);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /超過踩坑紀錄上限/);
  });

  // 只有 Windows（autocrlf）會 checkout 出 CRLF；macOS / Linux 本來就無法執行 CRLF 的 shell 腳本
  // （shebang 會變成 "/bin/sh\r"），那邊靠 .gitattributes 的 eol=lf 避免
  test('hook 檔是 CRLF（Windows autocrlf checkout）→ 該擋的擋、該過的過', { skip: process.platform !== 'win32' && 'CRLF 只會在 Windows 出現' }, (t) => {
    const dir = setupRepo(t);
    write(dir, 'scripts/git-hooks/pre-commit', read(dir, 'scripts/git-hooks/pre-commit').replace(/\n/g, '\r\n'));
    git(dir, 'add', 'scripts/git-hooks/pre-commit');
    const ok = commit(dir, 'chore(hooks): crlf');
    assert.equal(ok.code, 0, `同步狀態下的 commit 不可被擋（CRLF 讓腳本壞掉時會全部擋）：${ok.out}`);
    append(dir, '.claude/rules/backend.md', '- 新規則\n');
    sync(dir);
    git(dir, 'add', '.claude/rules/backend.md');
    assert.notEqual(commit(dir).code, 0, '沒 add .cursor 也要擋下');
  });});
