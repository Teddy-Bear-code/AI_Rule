// 測試 scripts/check-commit-msg.mjs 的格式檢查：type、冒號後空格、看不見的字元、scope 是目錄名稱、過大的 commit
// （AI 署名與真的 commit 走 git hook 的情況在 git-pre-commit.test.ts）
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cleanEnv, git, gitAvailable, initRepo, makeEmptyDir, makeSandbox, read, run, sync, TEMPLATE, write } from './helpers.ts';

const { problemsOf, stripCursorTrailers, subprojectsOf, stagedSize, unsplittable, LARGE }: typeof import('../src/template/scripts/check-commit-msg.mts') = await import(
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

  test('Cursor 自動加的署名行移除；其他內容與其他 AI 的署名不動', () => {
    for (const line of ['Co-authored-by: Cursor <cursoragent@cursor.com>', 'Co-authored-by: Cursor Agent <cursoragent@cursor.com>', 'Made-with: Cursor', 'Made-with: Cursor <cursoragent@cursor.com>', 'Generated-by: Cursor', 'Co-authored-by: Grok Build <cursoragent@cursor.com>', 'co-authored-by: Composer 9 <CursorAgent@cursor.com>']) {
      assert.equal(stripCursorTrailers(`feat(order): x\n\n內文\n\n${line}\n`), 'feat(order): x\n\n內文\n', line);
    }
    for (const same of [
      'feat(order): x\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n',
      'feat(order): x\n\nCo-authored-by: Cursor Chen <chen@example.com>\n',
      'feat(order): x\n\nCo-authored-by: Grok Build <cursoragent@cursor.com.evil.com>\n',
      'feat(order): x\n\nCo-authored-by: Grok Build <xcursoragent@cursor.com>\n',
      'feat(order): x\n\nCo-authored-by: Claude <noreply@anthropic.com> <cursoragent@cursor.com>\n',
      'feat(order): x\n\nCo-authored-by: Grok Build <cursoragent@cursor.com> 其他文字\n',
      'docs: 說明 Made-with: Cursor 這一行\n',
      'feat(order): x\n\n\n內文  \n\n',
    ]) assert.equal(stripCursorTrailers(same), same);
  });

  test('信箱只是像 Cursor 的署名照擋', () => {
    for (const mail of ['cursoragent@cursor.com.evil.com', 'xcursoragent@cursor.com']) assert.match(problemsOf(stripCursorTrailers(`feat(order): x\n\nCo-authored-by: Cursor <${mail}>\n`)).join('\n'), /AI 署名/, mail);
  });

  test('Made-with / Generated-by 接 AI 工具 → 擋下；不是 AI 的照常', () => {
    assert.match(problemsOf('feat(order): x\n\nMade-with: Claude Code').join('\n'), /AI 署名/);
    assert.match(problemsOf('feat(order): x\n\nGenerated-by: Gemini 3').join('\n'), /AI 署名/);
    assert.deepEqual(problemsOf('feat(order): x\n\nGenerated-by: openapi-generator'), []);
    assert.deepEqual(problemsOf('docs: x\n\nMade-with: Cursor、Generated-by: Cursor 這兩種原本放行'), [], '說明文字換行後剛好在行首');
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

  // PR #41 審查：git commit -v 的 diff 放在 scissors 線下面、不是 # 開頭，diff 裡的字被當成 message
  test('git commit -v：scissors 線以下只略過 diff 行；主旨、「不拆：原因」、AI 署名其他照樣看（-m 不經編輯器時線以下會存進 commit）', () => {
    const SCISSORS_LINE = '# ------------------------ >8 ------------------------';
    const verbose = (msg: string, diff: string) => [msg, '# Please enter the commit message for your changes.', SCISSORS_LINE, '# Do not modify or remove the line above.', '# Everything below it will be ignored.', 'diff --git a/src/a.ts b/src/a.ts', diff, ''].join('\n');
    assert.deepEqual(problemsOf(verbose('feat(order): x', '+export const a = 1;')), []);
    assert.match(problemsOf(verbose('feat(order): x\n\nCo-Authored-By: Claude <noreply@anthropic.com>', '+export const a = 1;')).join('\n'), /AI 署名/, '線以上的署名照擋');
    // staged 的程式裡有署名的字樣（例：署名檢查自己的測試資料）→ 是 diff，不是 message
    assert.deepEqual(problemsOf(verbose('feat(order): x', "@@ -1 +1,2 @@\n+const sample = 'Co-Authored-By: Claude <noreply@anthropic.com>';\n-// Generated with Claude Code\n const keep = 1;")), []);
    // 線以下有 diff，但另外夾一行不是 diff 的署名 → 照擋
    assert.match(problemsOf(verbose('feat(order): x', '+export const a = 1;\nCo-Authored-By: Claude <noreply@anthropic.com>')).join('\n'), /AI 署名/);
    assert.match(problemsOf(verbose('更新', '+export const a = 1;')).join('\n'), /不符合 Conventional Commits/);
    // diff 裡的「不拆：」不算內文的原因
    const big = { files: LARGE.files + 1, lines: 10 };
    assert.match(problemsOf(verbose('feat(order): x', '+// 不拆：diff 裡的字'), { staged: big }).join('\n'), /不拆：<原因>/);
    assert.deepEqual(problemsOf(verbose('feat(order): x\n\n不拆：同一個 migration', '+export const a = 1;'), { staged: big }), []);
    // PR #47 審查：scissors 線放在最前面（--cleanup=strip 時這條線只是註解，線以下就是 message）→ 主旨與大小照樣檢查
    const stripped = `${SCISSORS_LINE}\nWhatever bad subject no type\n`;
    assert.match(problemsOf(stripped).join('\n'), /不符合 Conventional Commits/);
    assert.match(problemsOf(stripped.replace('Whatever bad subject no type', 'feat(order): x'), { staged: big }).join('\n'), /不拆：<原因>/);
    // PR #47 第二輪審查：線以上是空的時，主旨是線以下第一個非 # 行，diff 樣式的行也算（git 存進 commit 的主旨就是它）
    assert.match(problemsOf(`${SCISSORS_LINE}\nfeat(x) bad\n`).join('\n'), /不符合 Conventional Commits：feat\(x\) bad/);
    // 線以下有 diff --git（-v 在編輯器留空、或 --cleanup=strip -F 自己寫的）→ 擋，訊息是「線以上沒有主旨」，不拿 diff 行當主旨
    for (const raw of [`${SCISSORS_LINE}\ndiff --git a b\nfeat(x): ok\n`, `${SCISSORS_LINE}\n+ bad subject here\nfeat(x): ok\ndiff --git a b\n`, verbose('', '+export const a = 1;')]) {
      const p = problemsOf(raw).join('\n');
      assert.match(p, /scissors 線以上沒有主旨/, raw);
      assert.doesNotMatch(p, /不符合 Conventional Commits/, raw);
    }
    assert.deepEqual(problemsOf(`${SCISSORS_LINE}\nfeat(x): ok\n\n不拆：同一個 migration\n`, { staged: big }), []);
    // 自己寫一條 scissors 線、把署名藏在下面：-m / -F 時 git 會原樣存進 commit，照擋
    assert.match(problemsOf(`feat(order): x\n\n${SCISSORS_LINE}\nCo-Authored-By: Claude <noreply@anthropic.com>`).join('\n'), /AI 署名/);
    assert.match(problemsOf('feat(order): x\n\n# ------------------------ 8< ------------------------\nnoreply@anthropic.com').join('\n'), /AI 署名/);
  });

  // PR #41 第三輪審查：hook 的註解還寫只擋 AI 署名
  test('commit-msg hook 的註解列出現在檢查的項目', () => {
    const hook = fs.readFileSync(path.join(TEMPLATE, 'scripts', 'git-hooks', 'commit-msg'), 'utf8');
    for (const what of [/AI 署名/, /看不見的字元/, /type\(scope\): 主旨/, /過大的 commit/]) assert.match(hook, what);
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

  test('stagedSize：只算程式，lockfile、文件、.claude/、.cursor/ 不算；內容沒變的改名不算，有改內容的改名算一個檔案', (t) => {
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
    assert.deepEqual(stagedSize(dir), { files: 1, lines: 3 }, '純改名的 src/new.ts 不算');
    write(dir, 'src/new.ts', 'a\nb\nc\n');
    git(dir, 'add', '-A');
    assert.deepEqual(stagedSize(dir), { files: 2, lines: 4 }, '改名又改內容 → 算 1 個檔案、1 行');
  });

  // PR #41 審查：搬目錄的 commit（全部是內容沒變的改名）被當成過大
  test('commit-msg hook：搬目錄（超過上限的純改名）→ 不算過大；改名之外的程式照樣算', (t) => {
    const dir = hookedRepo(t);
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/old/m${i}.js`, `export const m${i} = ${i};\n`);
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): 很多檔\n\n不拆：測試用').code, 0);
    assert.equal(git(dir, 'mv', 'src/old', 'src/new').code, 0);
    assert.equal(stagedSize(dir)!.files, 0);
    const moved = git(dir, 'commit', '-qm', 'refactor(order): 搬到 src/new');
    assert.equal(moved.code, 0, moved.out);
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/new/m${i}.js`, `export const m${i} = ${i + 1};\n`);
    git(dir, 'add', 'src');
    assert.match(git(dir, 'commit', '-qm', 'feat(order): 改很多檔').out, /不拆：<原因>/, '改內容照樣算');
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

  // PR #41 審查：cherry-pick / revert 有衝突時，git diff --cached 是原本 commit 的全部檔案，拆不了
  test('commit-msg hook：cherry-pick 有衝突、解完用原本的 message commit → 不檢查大小', (t) => {
    const dir = hookedRepo(t);
    write(dir, 'src/x.js', 'export const x = 0;\n');
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): x').code, 0);
    git(dir, 'switch', '-q', '-c', 'side');
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/p${i}.js`, `export const p${i} = ${i};\n`);
    write(dir, 'src/x.js', 'export const x = 1;\n');
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): 很多檔', '--no-verify').code, 0);
    git(dir, 'switch', '-q', 'main');
    write(dir, 'src/x.js', 'export const x = 2;\n');
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'fix(order): x 改成 2').code, 0);
    assert.notEqual(git(dir, 'cherry-pick', 'side').code, 0, '要有衝突');
    write(dir, 'src/x.js', 'export const x = 3;\n');
    git(dir, 'add', 'src/x.js');
    assert.ok(stagedSize(dir)!.files > LARGE.files);
    assert.equal(unsplittable(dir), 'CHERRY_PICK_HEAD');
    const picked = git(dir, 'commit', '--no-edit');
    assert.equal(picked.code, 0, picked.out);
    assert.equal(unsplittable(dir), null, 'cherry-pick 結束就恢復檢查');
  });

  test('commit-msg hook：revert 有衝突、改用規範格式的 message → 不檢查大小', (t) => {
    const dir = hookedRepo(t);
    write(dir, 'src/x.js', 'export const x = 0;\n');
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): x').code, 0);
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/p${i}.js`, `export const p${i} = ${i};\n`);
    write(dir, 'src/x.js', 'export const x = 1;\n');
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): 很多檔\n\n不拆：測試用').code, 0);
    write(dir, 'src/x.js', 'export const x = 2;\n');
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'fix(order): x 改成 2').code, 0);
    assert.notEqual(git(dir, 'revert', '--no-edit', 'HEAD~1').code, 0, '要有衝突');
    write(dir, 'src/x.js', 'export const x = 3;\n');
    git(dir, 'add', 'src/x.js');
    assert.ok(stagedSize(dir)!.files > LARGE.files);
    assert.equal(unsplittable(dir), 'REVERT_HEAD');
    const reverted = git(dir, 'commit', '-qm', 'fix(order): 還原很多檔');
    assert.equal(reverted.code, 0, reverted.out);
    assert.equal(unsplittable(dir), null);
  });

  // PR #41 審查：merge --squash 沒有 MERGE_HEAD，整個分支的檔案被當成一個過大的 commit
  test('commit-msg hook：merge --squash → 不檢查大小；預設的「Squashed commit of the following:」照樣要改成規範格式', (t) => {
    const dir = hookedRepo(t);
    git(dir, 'switch', '-q', '-c', 'feature');
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/p${i}.js`, `export const p${i} = ${i};\n`);
    git(dir, 'add', 'src');
    assert.equal(git(dir, 'commit', '-qm', 'feat(order): 很多檔\n\n不拆：測試用').code, 0);
    git(dir, 'switch', '-q', 'main');
    assert.equal(git(dir, 'merge', '--squash', 'feature').code, 0);
    assert.equal(unsplittable(dir), 'SQUASH_MSG');
    const generated = git(dir, 'commit', '--no-edit');
    assert.notEqual(generated.code, 0);
    assert.match(generated.out, /不符合 Conventional Commits/);
    assert.doesNotMatch(generated.out, /不拆：<原因>/);
    const squashed = git(dir, 'commit', '-qm', 'feat(order): 合併 feature');
    assert.equal(squashed.code, 0, squashed.out);
    assert.equal(unsplittable(dir), null, 'commit 之後 git 刪掉 SQUASH_MSG');
    for (let i = 0; i < LARGE.files + 5; i++) write(dir, `src/n${i}.js`, `export const n${i} = ${i};\n`);
    git(dir, 'add', 'src');
    assert.match(git(dir, 'commit', '-qm', 'feat(order): 很多檔').out, /不拆：<原因>/, '之後的一般 commit 照樣檢查大小');
  });

  test('commit-msg hook：git commit -v，diff 在 scissors 線下面（含署名字樣的程式）→ 主旨照常檢查、commit 通過；寫進 commit 的 message 沒有 diff', (t) => {
    const dir = hookedRepo(t);
    // 編輯器：在 git 準備好的 message（註解、scissors 線與 diff）前面加上主旨
    const editor = path.join(makeEmptyDir(t), 'editor.mjs');
    fs.writeFileSync(editor, "import fs from 'node:fs';\nconst f = process.argv[2];\nfs.writeFileSync(f, 'feat(order): 詳細模式\\n' + fs.readFileSync(f, 'utf8'));\n");
    write(dir, 'src/a.js', "// 不拆：這是程式裡的字，不是 commit 內文\nexport const sample = 'Generated with Claude Code <noreply@anthropic.com>';\n");
    git(dir, 'add', 'src');
    const r = run('git', ['commit', '-v'], { cwd: dir, env: cleanEnv({ GIT_EDITOR: `node "${editor.replace(/\\/g, '/')}"` }) });
    assert.equal(r.code, 0, r.out);
    assert.match(fs.readFileSync(path.join(dir, '.git', 'COMMIT_EDITMSG'), 'utf8'), />8[\s\S]*不拆：這是程式裡的字/, 'hook 收到的檔案確實帶著 diff');
    assert.equal(git(dir, 'log', '-1', '--format=%B').stdout.trim(), 'feat(order): 詳細模式');
  });

  // -m 不經編輯器時 git 只整理空白：自己寫的 scissors 線與下面的內容會原樣存進 commit，所以署名照擋
  test('commit-msg hook：用 -m 把 AI 署名藏在 scissors 線下面 → 照擋', (t) => {
    const dir = hookedRepo(t);
    write(dir, 'src/b.js', 'export const b = 1;\n');
    git(dir, 'add', 'src');
    const r = git(dir, 'commit', '-m', 'feat(order): b\n\n# ------------------------ >8 ------------------------\nCo-Authored-By: Claude <noreply@anthropic.com>');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /AI 署名/);
  });
});

/** 套用範本、啟用 git hooks、commit 一次的暫存 repo */
function hookedRepo(t: TestContext): string {
  const dir = makeSandbox(t);
  sync(dir);
  initRepo(dir);
  git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks');
  git(dir, 'add', '-A');
  assert.equal(git(dir, 'commit', '-qm', 'docs(rules): 導入通用 AI 規則範本').code, 0);
  return dir;
}
