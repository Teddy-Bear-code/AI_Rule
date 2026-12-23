// 測試 scripts/git-hooks/pre-commit：Claude、Cursor、手動 commit 都要擋下沒同步的規則
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test, type TestContext } from 'node:test';
import { append, git, gitAvailable, lines, makeEmptyDir, makeSandbox, read, RULE_ROOT, sync, write } from './helpers.ts';

function setupRepo(t: TestContext): string {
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
  const init = git(dir, 'commit', '-qm', 'chore: init');
  assert.equal(init.code, 0, `同步狀態下的第一個 commit 應成功：${init.out}`);
  return dir;
}

const commit = (dir: string, msg = 'docs(rules): test') => git(dir, 'commit', '-qm', msg);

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

  test('.cursor/ 底下手寫的檔案（不是同步產生的）沒 add → 不影響；.cursor/rules 沒 add → 擋下', (t) => {
    const dir = setupRepo(t);
    write(dir, '.cursor/plans/a.plan.md', 'v1\n');
    git(dir, 'add', '-A');
    const plan = commit(dir, 'chore: plan');
    assert.equal(plan.code, 0, plan.out);
    write(dir, '.cursor/plans/a.plan.md', 'v2（沒有 add）\n');
    append(dir, '.claude/rules/backend.md', '- 新規則\n');
    sync(dir);
    git(dir, 'add', '.claude/rules/backend.md');
    assert.notEqual(commit(dir).code, 0, '.cursor/rules 沒 add 要擋');
    git(dir, 'add', '.cursor/rules');
    const r = commit(dir);
    assert.equal(r.code, 0, r.out);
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
  });

  // ── 機密掃描（check-staged-secrets.mjs）──
  // 假金鑰在執行時才組出來，測試檔本身不出現完整的金鑰字串（避免被 GitHub secret scanning 誤報）
  const FAKE = {
    aws: 'AKIA' + 'Z'.repeat(16),
    github: 'ghp' + '_' + 'a1'.repeat(18),
    anthropic: 'sk-' + 'ant-' + 'x'.repeat(24),
    privateKey: '-----BEGIN ' + 'PRIVATE KEY-----',
  };

  for (const [name, value] of Object.entries(FAKE)) {
    test(`新增的程式碼含 ${name} 金鑰 → 擋下，且輸出不顯示完整金鑰`, (t) => {
      const dir = setupRepo(t);
      write(dir, 'src/config.ts', `export const key = '${value}';\n`);
      git(dir, 'add', 'src/config.ts');
      const r = commit(dir, 'feat(app): config');
      assert.notEqual(r.code, 0);
      assert.match(r.out, /疑似含有機密/);
      assert.match(r.out, /src\/config\.ts:1/);
      assert.ok(!r.out.includes(value), '機密不可被印進終端機');
    });
  }

  test('同一行有 secret-scan:allow → 放行（測試用假資料）', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/fixture.ts', `export const fake = '${FAKE.aws}'; // secret-scan:allow\n`);
    git(dir, 'add', 'src/fixture.ts');
    assert.equal(commit(dir, 'test(app): fixture').code, 0);
  });

  test('.env / .env.production 被 git add → 擋下；.env.example 放行', (t) => {
    const dir = setupRepo(t);
    for (const f of ['.env', 'backend/.env.production']) {
      write(dir, f, 'DB_HOST=localhost\n');
      git(dir, 'add', '-f', f);
      const r = commit(dir, 'chore: env');
      assert.notEqual(r.code, 0, f);
      assert.match(r.out, /環境檔不可進版控/);
      git(dir, 'restore', '--staged', f);
    }
    write(dir, '.env.example', 'DB_HOST=\nDB_PASSWORD=\n');
    git(dir, 'add', '.env.example');
    const env = commit(dir, 'chore: env example');
    assert.equal(env.code, 0, env.out);
  });

  test('一般程式碼與文件裡的機密「說明」→ 放行', (t) => {
    const dir = setupRepo(t);
    write(dir, 'docs/setup.md', '把 API_KEY 放在 .env，例：API_KEY=<你的金鑰>\n連線字串：postgres://user:$PGPASSWORD@db/app\n');
    git(dir, 'add', 'docs/setup.md');
    const setup = commit(dir, 'docs: setup');
    assert.equal(setup.code, 0, setup.out);
  });

  // ── commit-msg：AI 署名（check-commit-msg.mjs）──
  const AI_SIGNED = [
    'feat(app): x\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
    'fix(app): y\n\nco-authored-by: GitHub Copilot <copilot@github.com>',
    'docs: z\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)',
    'chore: w\n\nGenerated by Cursor',
  ];
  for (const msg of AI_SIGNED) {
    test(`commit message 有 AI 署名 → 擋下：${msg.split('\n').pop()}`, (t) => {
      const dir = setupRepo(t);
      write(dir, 'src/app.ts', 'export const x = 1;\n');
      git(dir, 'add', 'src/app.ts');
      const r = commit(dir, msg);
      assert.notEqual(r.code, 0);
      assert.match(r.out, /AI 署名/);
    });
  }

  test('Cursor 自動加的署名 → 移除後照常 commit；同時有其他 AI 署名照擋', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/app.ts', 'export const x = 1;\n');
    git(dir, 'add', 'src/app.ts');
    const both = commit(dir, 'feat(app): x\n\nMade-with: Cursor\nCo-Authored-By: Claude <noreply@anthropic.com>');
    assert.notEqual(both.code, 0);
    const r = commit(dir, 'feat(app): x\n\n內文\n\nMade-with: Cursor\nCo-authored-by: Cursor <cursoragent@cursor.com>');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /已移除 Cursor/);
    assert.equal(git(dir, 'log', '-1', '--format=%B').out.trim(), 'feat(app): x\n\n內文');
  });

  // ── dogfooding：範本 repo 自己的 .githooks ──
  function setupRuleRepo(t: TestContext): string {
    const dir = makeEmptyDir(t);
    fs.cpSync(RULE_ROOT, dir, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(src.slice(RULE_ROOT.length)) });
    for (const args of [
      ['init', '-q'],
      ['config', 'user.name', 'rule-test'],
      ['config', 'user.email', 'rule-test@example.invalid'],
      ['config', 'core.autocrlf', 'false'],
      ['config', 'core.hooksPath', '.githooks'],
      ['add', '-A'],
    ]) {
      assert.equal(git(dir, ...args).code, 0, `git ${args.join(' ')}`);
    }
    const init = git(dir, 'commit', '-qm', 'chore: init\n\n不拆：測試用，整個範本 repo 一次 commit');
    assert.equal(init.code, 0, `範本 repo 本身的第一個 commit 應通過自己的 hooks：${init.out}`);
    return dir;
  }

  test('dogfooding：範本 repo 的 .githooks 擋機密、AI 署名、template/.cursor 沒同步', (t) => {
    const dir = setupRuleRepo(t);
    write(dir, 'notes.txt', `${FAKE.aws}\n`);
    git(dir, 'add', 'notes.txt');
    assert.match(commit(dir, 'docs: notes').out, /疑似含有機密/);
    git(dir, 'restore', '--staged', 'notes.txt');

    write(dir, 'notes.txt', 'ok\n');
    git(dir, 'add', 'notes.txt');
    assert.match(commit(dir, 'docs: notes\n\nCo-Authored-By: Claude <noreply@anthropic.com>').out, /AI 署名/);

    append(dir, 'template/.claude/rules/backend.md', '- 新規則\n');
    git(dir, 'add', 'template/.claude/rules/backend.md');
    assert.match(commit(dir, 'docs(rules): x').out, /AI 規則檢查未通過/);
  });

  test('commit message 正常提到工具名稱 → 放行', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/app.ts', 'export const x = 1;\n');
    git(dir, 'add', 'src/app.ts');
    const r = commit(dir, 'docs(rules): 說明 Claude Code 與 Cursor 的設定\n\n補上 Copilot 不支援 hooks 的說明');
    assert.equal(r.code, 0, r.out);
  });
});
