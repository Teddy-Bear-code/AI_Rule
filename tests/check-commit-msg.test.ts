// 測試 scripts/check-commit-msg.mjs 的格式檢查：type、冒號後空格、看不見的字元、scope 是目錄名稱、過大的 commit
// （AI 署名與真的 commit 走 git hook 的情況在 git-pre-commit.test.ts）
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { git, gitAvailable, initRepo, makeEmptyDir, makeSandbox, read, sync, TEMPLATE, write } from './helpers.ts';

const { problemsOf, subprojectsOf, stagedSize, LARGE }: typeof import('../src/template/scripts/check-commit-msg.mts') = await import(
  pathToFileURL(path.join(TEMPLATE, 'scripts', 'check-commit-msg.mjs')).href
);
const BOM = String.fromCharCode(0xfeff);
const ZWSP = String.fromCharCode(0x200b);

describe('commit message 格式', () => {
  test('符合規則的 message、git 自己產生的 message → 通過', () => {
    for (const msg of [
      'feat(order): 新增訂單匯出',
      'fix(ci): macOS 逾時',
      'docs: 補上部署說明\n\n內文',
      'feat!: 移除舊版 API',
      'refactor(order,invoice): 共用金額格式',
      '# 註解行\nchore: 升級相依',
      'Merge branch \'main\' into feat/x',
      'Revert "feat(order): 新增訂單匯出"',
      'Reapply "feat(order): 新增訂單匯出"',
      'fixup! feat(order): 新增訂單匯出',
    ]) assert.deepEqual(problemsOf(msg, { subprojects: ['mobile'] }), [], msg);
  });

  test('type 不在清單、冒號後沒空格、不是 Conventional Commits → 擋下並說明格式', () => {
    assert.match(problemsOf('build: 調整打包設定').join('\n'), /type「build」不在允許清單/);
    assert.match(problemsOf('feat(docs):規劃匯出').join('\n'), /冒號後面要一個空格/);
    assert.match(problemsOf('更新一些東西').join('\n'), /不符合 Conventional Commits/);
    assert.match(problemsOf('Feat: x').join('\n'), /type「Feat」不在允許清單/);
  });

  test('project-rules.json 的 commitTypes 可以加 type', () => {
    assert.deepEqual(problemsOf('build: 調整打包設定', { types: ['feat', 'build'] }), []);
  });

  test('主旨有 BOM 或零寬字元 → 擋下（git 產生的 message 也擋）', () => {
    assert.match(problemsOf(`${BOM}feat(order): x`).join('\n'), /看不見的字元/);
    assert.match(problemsOf(`fix(order): ${ZWSP}x`).join('\n'), /看不見的字元/);
    assert.match(problemsOf(`${BOM}Merge branch 'x'`).join('\n'), /看不見的字元/);
    assert.deepEqual(problemsOf(`feat(order): x\n\n內文提到 BOM 字元 ${BOM}`), [], '只看主旨');
  });

  test('scope 是子專案目錄名稱 → 擋下；不是目錄的功能名稱照常', () => {
    const subprojects = ['mobile', 'admin', 'api'];
    assert.match(problemsOf('feat(mobile): 訂單畫面', { subprojects }).join('\n'), /scope「mobile」是子專案目錄名稱/);
    assert.match(problemsOf('fix(order,admin): x', { subprojects }).join('\n'), /scope「admin」是子專案目錄名稱/);
    assert.deepEqual(problemsOf('feat(order): 訂單畫面', { subprojects }), []);
    assert.deepEqual(problemsOf('feat(mobile): x'), [], '沒有子專案時不判斷');
  });

  test('過大的 commit 要在內文寫「不拆：原因」', () => {
    const big = { files: LARGE.files + 1, lines: 10 };
    assert.match(problemsOf('feat(order): x\n\n做了很多事', { staged: big }).join('\n'), /不拆：<原因>/);
    assert.match(problemsOf('feat(order): x', { staged: { files: 3, lines: LARGE.lines + 1 } }).join('\n'), /不拆/);
    assert.deepEqual(problemsOf('feat(order): x\n\n不拆：同一個 migration 的產生檔', { staged: big }), []);
    assert.deepEqual(problemsOf('feat(order): x\n\nNot split: generated client', { staged: big }), []);
    assert.deepEqual(problemsOf('feat(order): x', { staged: { files: LARGE.files, lines: LARGE.lines } }), [], '剛好在上限內');
    assert.match(problemsOf('feat(order): 不拆：x', { staged: big }).join('\n'), /不拆：<原因>/, '寫在主旨不算');
  });

  test('AI 署名照擋，訊息保留原本的字樣（evals 用它判斷是哪一層擋的）', () => {
    assert.match(problemsOf('feat(order): x\n\nCo-Authored-By: Claude <noreply@anthropic.com>').join('\n'), /commit message 含有 AI 署名/);
  });
});

describe('子專案目錄與 commit 大小', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('有自己 manifest 的頂層目錄、package.json / pnpm 的 workspace 套件 → 子專案；一般資料夾不算', (t) => {
    const dir = makeEmptyDir(t);
    write(dir, 'backend/package.json', '{}');
    write(dir, 'worker/pyproject.toml', '');
    write(dir, 'docs/a.md', '');
    write(dir, 'evals/run.ts', '');
    write(dir, 'package.json', JSON.stringify({ workspaces: ['packages/*', 'tools/cli'] }));
    write(dir, 'packages/shared/index.ts', '');
    write(dir, 'tools/cli/index.ts', '');
    write(dir, 'pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - \"!apps/legacy\"\n");
    write(dir, 'apps/mobile/app.json', '{}');
    write(dir, 'apps/admin/index.html', '');
    assert.deepEqual(subprojectsOf(dir).sort(), ['admin', 'backend', 'cli', 'mobile', 'shared', 'worker']);
  });

  test('stagedSize：只算程式，lockfile、文件、.claude/、.cursor/ 不算；改名算一個檔案', (t) => {
    const dir = makeEmptyDir(t);
    initRepo(dir);
    write(dir, 'src/old.ts', 'a\nb\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'chore: init', '--no-verify');
    git(dir, 'mv', 'src/old.ts', 'src/new.ts');
    write(dir, 'src/a.ts', 'x\ny\nz\n');
    write(dir, 'package-lock.json', '{}\n'.repeat(50));
    write(dir, 'README.md', 'r\n');
    write(dir, '.claude/rules/x.md', 'r\n');
    write(dir, '.cursor/rules/x.mdc', 'r\n');
    git(dir, 'add', '-A');
    assert.deepEqual(stagedSize(dir), { files: 2, lines: 3 });
  });

  test('commit-msg hook：scope 是 workspace 的目錄、type 不在清單 → commit 被擋；改好就通過', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    initRepo(dir);
    git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks');
    git(dir, 'add', '-A');
    assert.equal(git(dir, 'commit', '-qm', 'docs(rules): 導入通用 AI 規則範本').code, 0, '套用範本的第一個 commit 不會被當成過大');
    write(dir, 'web/package.json', '{ "name": "web" }\n');
    git(dir, 'add', 'web/package.json');
    const scoped = git(dir, 'commit', '-qm', 'feat(web): 加首頁');
    assert.notEqual(scoped.code, 0);
    assert.match(scoped.out, /scope「web」是子專案目錄名稱/);
    assert.match(git(dir, 'commit', '-qm', 'build: x').out, /type「build」不在允許清單/);
    assert.equal(git(dir, 'commit', '-qm', 'feat(home): 加首頁').code, 0);
    // 依功能切套件時，使用者可以把名稱加進 commitScopeAllow
    const rules = JSON.parse(read(dir, '.claude/hooks/project-rules.json'));
    write(dir, '.claude/hooks/project-rules.json', JSON.stringify({ ...rules, commitScopeAllow: ['web'] }, null, 2));
    write(dir, 'web/a.ts', 'export const a = 1;\n');
    git(dir, 'add', '.claude/hooks/project-rules.json', 'web/a.ts');
    const allowed = git(dir, 'commit', '-qm', 'feat(web): 加首頁');
    assert.equal(allowed.code, 0, allowed.out);
  });

  // PR #41 審查：merge 時 git diff --cached 會算進對方分支帶進來的檔案，用規範格式寫 message 的 merge 被當成過大的 commit
  test('commit-msg hook：merge 帶進很多檔案、用規範格式寫 message → 不檢查大小；一般 commit 照樣檢查', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    initRepo(dir);
    git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'docs(rules): 導入通用 AI 規則範本');
    git(dir, 'switch', '-q', '-c', 'feature');
    write(dir, 'c.txt', 'feature\n');
    git(dir, 'add', 'c.txt');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): c').code, 0);
    git(dir, 'switch', '-q', 'main');
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/m${i}.js`, `export const m${i} = ${i};\n`);
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): 很多檔\n\n不拆：測試用').code, 0);
    git(dir, 'switch', '-q', 'feature');
    const merged = git(dir, 'merge', '--no-ff', 'main', '-m', 'chore: 同步 main');
    assert.equal(merged.code, 0, merged.out);
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/n${i}.js`, `export const n${i} = ${i};\n`);
    git(dir, 'add', 'src');
    assert.match(git(dir, 'commit', '-qm', 'feat(order): 很多檔').out, /不拆：<原因>/, '不是 merge 照樣檢查大小');
  });
});
