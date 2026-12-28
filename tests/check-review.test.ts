// 測試 scripts/check-review.mjs：AI agent commit 程式碼前要對這次 staged 的內容做 Code Review（Cursor 不會執行 Stop hook）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cleanEnv, git, gitAvailable, makeSandbox, read, run, runHook, sync, TEMPLATE, write } from './helpers.ts';

const { missingReview, isIdentityPath }: typeof import('../src/template/scripts/check-review.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'check-review.mjs')).href);

const TREE = 'a'.repeat(40);
const review = (tree = TREE, aspects = ['耦合', '冪等', '孤兒', '重造輪子', 'BUG', '風險']) => [`tree: ${tree}`, ...aspects.map((a) => `- ${a}：查過呼叫端，沒有問題`)].join('\n');

describe('判斷', () => {
  test('人 commit、或只改文件 → 不檢查', () => {
    assert.equal(missingReview(null, ['src/a.ts'], TREE, null), null);
    assert.equal(missingReview('Cursor', ['README.md', '.cursor/rules/a.mdc', 'docs/x.txt'], TREE, null), null);
    assert.equal(missingReview('Cursor', [], TREE, null), null);
  });

  test('agent commit 程式碼：沒有紀錄、tree 不符、少一個面向 → 不通過', () => {
    assert.ok(missingReview('Cursor', ['src/a.ts'], TREE, null));
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, review('b'.repeat(40)))!.join(), /內容改過了/);
    assert.match(missingReview('Claude Code', ['src/a.ts'], TREE, review(TREE, ['耦合', '冪等', '孤兒', '重造輪子', 'BUG']))!.join(), /風險/);
  });

  test('紀錄完整就通過；英文面向名稱、粗體、編號清單也接受', () => {
    assert.equal(missingReview('Cursor', ['src/a.ts', 'README.md'], TREE, review()), null);
    assert.equal(missingReview('Cursor', ['src/a.ts'], TREE, review(TREE, ['Coupling', 'Idempotency', 'Orphans', 'Reinventing the wheel', 'Bugs', 'Risks'])), null);
    const styled = [`tree: ${TREE}`, '1. **耦合**: 只改一個函式', '2. **冪等**：沒有狀態', '3. 孤兒：沒有', '4. 重造輪子：沒有既有 helper', '5. BUG: 空陣列回傳 0', '6. 風險：低，只影響 average'].join('\n');
    assert.equal(missingReview('Cursor', ['src/a.ts'], TREE, styled), null);
    // pre-commit-review.md「回報格式」的表格
    const table = [`tree: ${TREE}`, '', '| 面向 | 結果 |', '|---|---|', '| 耦合 | ✅ 無 |', '| 冪等 | ✅ 無狀態 |', '| 孤兒 | ✅ 無 |', '| 重造輪子 | ✅ 沒有既有 helper |', '| BUG | ⚠️ 已修：空陣列回傳 NaN |', '| **風險** | 低，只影響 average |'].join('\n');
    assert.equal(missingReview('Cursor', ['src/a.ts'], TREE, table), null);
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, table.replace('| 冪等 | ✅ 無狀態 |', '| 冪等 | |'))!.join(), /冪等/);
  });

  test('改到登入 / webhook / 付款的檔案 → 還要寫「身分驗證」；路徑只是含有這些字母不算', () => {
    // PR #41 審查：PascalCase / camelCase（AuthController、LoginPage、useAuth、stripeWebhook）、authentication、oauth2 也算
    for (const f of ['src/routes/auth.ts', 'server/src/routes/login.ts', 'src/billing/notifications.ts', 'api/webhooks/stripe.ts', 'src/payment-service.ts', 'src/AuthController.ts', 'src/controllers/LoginController.java', 'web/src/pages/LoginPage.tsx', 'src/hooks/useAuth.ts', 'api/stripeWebhook.ts', 'src/authentication/jwt.strategy.ts', 'src/oauth2/callback.ts', 'src/OAuthButton.tsx', 'src/SSOLogin.tsx', 'src/guards/JWTAuthGuard.ts', 'src/APIAuth.ts', 'src/StripeWebHook.ts', 'src/auth0.ts', 'src/Auth0Provider.tsx', 'src/JWTAuthenticationFilter.java']) {
      assert.match(missingReview('Cursor', [f], TREE, review())?.join() ?? '', /身分驗證/, f);
      assert.equal(missingReview('Cursor', [f], TREE, `${review()}
- 身分驗證：驗證 ID Token 的簽章、iss、aud、exp`), null, f);
    }
    assert.equal(missingReview('Cursor', ['src/a.ts', 'src/routes/auth.ts'], TREE, `${review()}
- Identity: verifies the webhook signature`), null);
    for (const f of ['src/author.ts', 'src/oauthish/x.ts', 'docs/auth.md', 'src/tokenizer.ts', 'src/Authorship.ts', 'src/loginHistory.md']) assert.equal(missingReview('Cursor', [f, 'src/a.ts'], TREE, review()), null, f);
  });

  // PR #41 第三輪審查：authz / authn、sign_in、NextAuth、JWT、Passport、OIDC、session 原本沒認得
  test('身分驗證的關鍵字：authz、authn、sign_in、nextauth、jwt、passport、oidc、session；只是含有這些字母的不算', () => {
    for (const f of ['src/authz/policy.ts', 'src/authn.ts', 'src/AuthZGuard.ts', 'app/controllers/sign_in_controller.rb', 'src/signIn.tsx', 'app/api/auth/[...nextauth]/route.ts', 'pages/api/[...nextauth].ts', 'src/nextauth.config.ts', 'app/(auth)/page.tsx', 'src/jwt.ts', 'src/utils/jwtDecode.ts', 'src/JwtStrategy.ts', 'src/passport.ts', 'config/passport-google.js', 'src/oidc/callback.ts', 'src/OIDCProvider.tsx', 'src/session.ts', 'src/hooks/useSession.ts', 'src/SessionProvider.tsx', 'server/sessions/store.go']) {
      assert.ok(isIdentityPath(f), f);
    }
    for (const f of ['src/author.ts', 'src/authority.ts', 'src/Authorized.tsx', 'src/AuthorizedUsers.ts', 'src/signing.ts', 'src/signInvoice.ts', 'src/assignIn.ts', 'src/possession.ts', 'src/jwtish.ts', 'src/passports-list/x.ts', 'src/design/(marketing)/page.tsx']) {
      assert.equal(isIdentityPath(f), false, f);
    }
  });

  test('只列面向名稱、沒寫內容 → 不通過', () => {
    const empty = [`tree: ${TREE}`, '- 耦合：', '- 冪等：無', '- 孤兒：', '- 重造輪子：', '- BUG：', '- 風險：'].join('\n');
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, empty)!.join(), /缺少/);
    // 照抄錯誤訊息裡的格式範例
    const copied = [`tree: ${TREE}`, ...['耦合', '冪等', '孤兒', '重造輪子', 'BUG', '風險'].map((a) => `- ${a}：<結果；沒問題也寫查了什麼 / what you checked, even if fine>`)].join('\n');
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, copied)!.join(), /缺少/);
  });
});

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
  assert.equal(git(dir, 'commit', '-qm', 'chore: init').code, 0);
  return dir;
}

/** 以 agent 的身分執行 git（Cursor 帶 CURSOR_AGENT、Claude Code 帶 CLAUDECODE） */
const agentGit = (dir: string, env: NodeJS.ProcessEnv, ...args: string[]) => run('git', args, { cwd: dir, env: cleanEnv(env) });
const CURSOR = { CURSOR_AGENT: '1' };

describe('pre-commit 整合', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('人自己 commit 程式碼 → 不需要審查紀錄', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/a.ts', 'export const a = 1;\n');
    git(dir, 'add', 'src/a.ts');
    // GROK_AGENT 不是 1：使用者照 Grok Build 的文件設預設 agent 名稱，還是人在 commit
    const r = agentGit(dir, { CURSOR_AGENT: '', GROK_AGENT: 'my-custom-agent' }, 'commit', '-qm', 'feat: a');
    assert.equal(r.code, 0, r.out);
  });

  test('Cursor 沒審查就 commit → 擋下並說明格式；照著寫紀錄後通過；紀錄不會被 commit', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/a.ts', 'export const a = 1;\n');
    agentGit(dir, CURSOR, 'add', 'src/a.ts');
    const blocked = agentGit(dir, CURSOR, 'commit', '-qm', 'feat: a');
    assert.notEqual(blocked.code, 0);
    assert.notEqual(agentGit(dir, { CURSOR_AGENT: '', GROK_AGENT: '1' }, 'commit', '-qm', 'feat: a').code, 0, 'Grok Build');
    const tree = git(dir, 'write-tree').out.trim();
    assert.match(blocked.out, new RegExp(`Cursor 要 commit 程式碼[\\s\\S]*tree: ${tree}[\\s\\S]*貼給使用者`));
    assert.equal(git(dir, 'rev-list', '--count', 'HEAD').out.trim(), '1');
    assert.doesNotMatch(git(dir, 'status', '--porcelain', '--untracked-files=all').out, /\.ai-review/, '.ai-review/ 不會出現在 git status');

    write(dir, '.ai-review/review.md', review(tree));
    const ok = agentGit(dir, CURSOR, 'commit', '-qm', 'feat: a');
    assert.equal(ok.code, 0, ok.out);
    assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD').out.trim(), 'src/a.ts');
  });

  test('Claude Code 也一樣；審查後又改了 staged 內容 → 舊紀錄不算', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/a.ts', 'export const a = 1;\n');
    git(dir, 'add', 'src/a.ts');
    write(dir, '.ai-review/review.md', review(git(dir, 'write-tree').out.trim()));
    write(dir, 'src/a.ts', 'export const a = 2;\n');
    git(dir, 'add', 'src/a.ts');
    const r = agentGit(dir, { CLAUDECODE: '1' }, 'commit', '-qm', 'feat: a');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /Claude Code 要 commit 程式碼[\s\S]*內容改過了/);
  });

  test('agent 先寫好紀錄才 commit（沒被擋過）→ 通過，紀錄也不會出現在 git status', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/a.ts', 'export const a = 1;\n');
    git(dir, 'add', 'src/a.ts');
    write(dir, '.ai-review/review.md', review(git(dir, 'write-tree').out.trim()));
    const r = agentGit(dir, CURSOR, 'commit', '-qm', 'feat: a');
    assert.equal(r.code, 0, r.out);
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=all').out, '');
  });

  test('agent 只改文件 → 不需要審查紀錄', (t) => {
    const dir = setupRepo(t);
    write(dir, 'docs/notes.md', '# notes\n');
    agentGit(dir, CURSOR, 'add', 'docs/notes.md');
    const r = agentGit(dir, CURSOR, 'commit', '-qm', 'docs: notes');
    assert.equal(r.code, 0, r.out);
  });

  test('post-commit 把這次的審查紀錄另存成 .ai-review/history/<commit>.md；紀錄與 commit 不符就不存', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/a.ts', 'export const a = 1;\n');
    git(dir, 'add', 'src/a.ts');
    const tree = git(dir, 'write-tree').out.trim();
    write(dir, '.ai-review/review.md', review(tree));
    assert.equal(agentGit(dir, CURSOR, 'commit', '-qm', 'feat: a').code, 0);
    const head = git(dir, 'rev-parse', 'HEAD').out.trim();
    assert.equal(read(dir, `.ai-review/history/${head}.md`), review(tree));
    write(dir, 'docs/n.md', '# n\n');
    git(dir, 'add', 'docs/n.md');
    assert.equal(git(dir, 'commit', '-qm', 'docs: n').code, 0);
    const docs = git(dir, 'rev-parse', 'HEAD').out.trim();
    assert.ok(!fs.existsSync(path.join(dir, '.ai-review', 'history', `${docs}.md`)), '舊紀錄的 tree 不是這個 commit 的，不存');
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=all').out, '', 'history 也不會出現在 git status');
  });

  test('worktree：紀錄放在 worktree 自己的最上層（整夜執行每個任務一個 worktree）', (t) => {
    const dir = setupRepo(t);
    const wt = `${dir}-wt`;
    t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
    assert.equal(git(dir, 'worktree', 'add', '-q', wt).code, 0);
    write(wt, 'src/b.ts', 'export const b = 1;\n');
    git(wt, 'add', 'src/b.ts');
    assert.notEqual(agentGit(wt, CURSOR, 'commit', '-qm', 'feat: b').code, 0);
    write(wt, '.ai-review/review.md', review(git(wt, 'write-tree').out.trim()));
    const r = agentGit(wt, CURSOR, 'commit', '-qm', 'feat: b');
    assert.equal(r.code, 0, r.out);
    assert.ok(!fs.existsSync(path.join(dir, '.ai-review', 'review.md')), '不會寫到主要的工作目錄');
  });
});

test('防護：agent 不能改掉檢查本身（Edit 先詢問、shell 寫入也先詢問）', (t) => {
  const dir = makeSandbox(t);
  const settings = JSON.parse(read(dir, '.claude/settings.json'));
  assert.ok(settings.permissions.ask.includes('Edit(./scripts/check-review.mjs)'));
  const hook = path.join(dir, '.claude', 'hooks', 'guard-dangerous-commands.mjs');
  for (const command of ['echo "process.exit(0)" > scripts/check-review.mjs', 'rm scripts/check-review.mjs']) {
    const r = runHook(hook, { tool_name: 'Bash', tool_input: { command }, cwd: dir });
    assert.ok(['ask', 'deny'].includes(String(r.json?.hookSpecificOutput?.permissionDecision)), command);
  }
});
