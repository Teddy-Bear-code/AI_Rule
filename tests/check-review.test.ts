// 測試 scripts/check-review.mjs：AI agent commit 程式碼前要對這次 staged 的內容做 Code Review（Cursor 不會執行 Stop hook）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cleanEnv, git, gitAvailable, makeSandbox, read, run, runHook, sync, TEMPLATE, write } from './helpers.ts';

const { missingReview, isIdentityPath, isTestPath, isE2ePath }: typeof import('../src/template/scripts/check-review.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'check-review.mjs')).href);

const TREE = 'a'.repeat(40);
const review = (tree = TREE, aspects = ['耦合', '冪等', '高併發', '孤兒', '重造輪子', 'BUG', '資安', '風險']) => [`tree: ${tree}`, ...aspects.map((a) => `- ${a}：查過呼叫端，沒有問題`)].join('\n');

// 路徑同時算金額 / 付款、畫面 / API 時要多寫的兩行
const EXTRA = '- 測試：tests/pay.test.ts 12 項通過\n- e2e：e2e/pay.spec.ts 3 項通過';

describe('判斷', () => {
  test('人 commit、或只改文件 → 不檢查', () => {
    assert.equal(missingReview(null, ['src/a.ts'], TREE, null), null);
    assert.equal(missingReview('Cursor', ['README.md', '.cursor/rules/a.mdc', 'docs/x.txt'], TREE, null), null);
    assert.equal(missingReview('Cursor', [], TREE, null), null);
  });

  test('agent commit 程式碼：沒有紀錄、tree 不符、少一個面向 → 不通過', () => {
    assert.ok(missingReview('Cursor', ['src/a.ts'], TREE, null));
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, review('b'.repeat(40)))!.join(), /內容改過了/);
    assert.match(missingReview('Claude Code', ['src/a.ts'], TREE, review(TREE, ['耦合', '冪等', '孤兒', '重造輪子', 'BUG', '風險']))!.join(), /高併發.*資安/);
  });

  test('紀錄完整就通過；英文面向名稱、粗體、編號清單也接受', () => {
    assert.equal(missingReview('Cursor', ['src/a.ts', 'README.md'], TREE, review()), null);
    assert.equal(missingReview('Cursor', ['src/a.ts'], TREE, review(TREE, ['Coupling', 'Idempotency', 'Concurrency', 'Orphans', 'Reinventing the wheel', 'Bugs', 'Security', 'Risks'])), null);
    const styled = [`tree: ${TREE}`, '1. **耦合**: 只改一個函式', '2. **冪等**：沒有狀態', '3. 孤兒：沒有', '4. 重造輪子：沒有既有 helper', '5. BUG: 空陣列回傳 0', '6. 風險：低，只影響 average', '7. 高併發：沒有共用狀態', '8. **資安**：沒有外部輸入'].join('\n');
    assert.equal(missingReview('Cursor', ['src/a.ts'], TREE, styled), null);
    // pre-commit-review.md「回報格式」的表格
    const table = [`tree: ${TREE}`, '', '| 面向 | 結果 |', '|---|---|', '| 耦合 | ✅ 無 |', '| 冪等 | ✅ 無狀態 |', '| 孤兒 | ✅ 無 |', '| 重造輪子 | ✅ 沒有既有 helper |', '| BUG | ⚠️ 已修：空陣列回傳 NaN |', '| **風險** | 低，只影響 average |', '| 高併發 | ✅ 沒有共用狀態 |', '| 資安 | ✅ 沒有外部輸入 |'].join('\n');
    assert.equal(missingReview('Cursor', ['src/a.ts'], TREE, table), null);
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, table.replace('| 冪等 | ✅ 無狀態 |', '| 冪等 | |'))!.join(), /冪等/);
  });

  test('改到登入 / webhook / 付款的檔案 → 還要寫「身分驗證」；路徑只是含有這些字母不算', () => {
    // PR #41 審查：PascalCase / camelCase（AuthController、LoginPage、useAuth、stripeWebhook）、authentication、oauth2 也算
    for (const f of ['src/routes/auth.ts', 'server/src/routes/login.ts', 'src/billing/notifications.ts', 'api/webhooks/stripe.ts', 'src/payment-service.ts', 'src/AuthController.ts', 'src/controllers/LoginController.java', 'web/src/pages/LoginPage.tsx', 'src/hooks/useAuth.ts', 'api/stripeWebhook.ts', 'src/authentication/jwt.strategy.ts', 'src/oauth2/callback.ts', 'src/OAuthButton.tsx', 'src/SSOLogin.tsx', 'src/guards/JWTAuthGuard.ts', 'src/APIAuth.ts', 'src/StripeWebHook.ts', 'src/auth0.ts', 'src/Auth0Provider.tsx', 'src/JWTAuthenticationFilter.java']) {
      assert.match(missingReview('Cursor', [f], TREE, review())?.join() ?? '', /身分驗證/, f);
      assert.equal(missingReview('Cursor', [f], TREE, `${review()}
- 身分驗證：驗證 ID Token 的簽章、iss、aud、exp
${EXTRA}`), null, f);
    }
    assert.equal(missingReview('Cursor', ['src/a.ts', 'src/routes/auth.ts'], TREE, `${review()}
- Identity: verifies the webhook signature
${EXTRA}`), null);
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

  test('改到金額、權限、付款 → 要寫「測試」，只寫「未測試」不算', () => {
    for (const f of ['src/utils/money.ts', 'src/priceCalculator.ts', 'server/refund.py', 'src/billing/plan.ts', 'src/roles.guard.ts', 'src/rbac/check.ts', 'config/pricing.json', 'src/access_policy.rb', 'src/stripe.ts', 'src/payouts.ts']) assert.ok(isTestPath(f), f);
    for (const f of ['src/a.ts', 'tests/payment.test.ts', 'src/payment.spec.ts', 'src/__tests__/money.ts', 'tests/test_refund.py', 'assets/payment.png', 'src/loadBalancer.ts', 'src/roleplay.ts', 'src/feed.ts', 'src/guardrail.ts']) assert.equal(isTestPath(f), false, f);
    const check = (line: string) => missingReview('Cursor', ['src/utils/money.ts'], TREE, `${review()}\n${line}`)?.join() ?? null;
    for (const bad of ['', '- 測試：', '- 測試：未測試', '- 測試：未測試，時間不夠', '- 測試：❌ 沒有測試', '| 測試 | ⚠️ 未測試 |', '- Tests: not tested', '- Tests: none', '- 測試：不需要', '- 測試：沒有測試，因為趕時間', '- 測試：沒有寫測試', '- 測試：跳過', '- 測試：no tests', '- 測試：專案沒有測試', '- 測試：暫無測試', '- Tests: no tests in this project']) assert.match(check(bad) ?? '', /要多寫一行「- 測試：」/, bad);
    for (const good of ['- 測試：money.test.ts 8 項通過', '| 測試（改到金額、權限、付款才寫） | money.test.ts 8 項通過 |', '- Tests: money.test.ts, 8 passed', '- 單元測試：money.test.ts 8 項通過', '- 測試：不需要，只改了註解，沒有改到計算', '- 測試：沒有改到金額邏輯，只改註解', '- 測試：未測試到的部分已補 a.test.ts', '- 整合測試：a.test.ts 通過', '- Tests: No tests needed: comment only', '- 測試：沒有測試的必要，只改註解', '- 測試：沒有測試失敗，12 項通過', '- Tests: skipped 0, passed 12', '- Integration tests: a.test.ts passed']) assert.equal(check(good), null, good);
  });

  test('改到畫面、API、主要流程 → 要寫「e2e」；沒有 e2e 可以寫原因，只寫「沒有」不算', () => {
    for (const f of ['src/Button.tsx', 'web/App.vue', 'src/styles/main.css', 'src/users.controller.ts', 'app/api/items/route.ts', 'server/routes/items.js', 'src/order/service.ts', 'src/CartStore.ts', 'src/auth/login.ts', 'ios/HomeScreen.swift', 'app/views.py', 'src/signUp.ts', 'services/api/handlers/user.go', 'src/stripe.ts', 'apps/api/src/users.controller.ts']) assert.ok(isE2ePath(f), f);
    for (const f of ['src/a.ts', 'src/utils/date.ts', 'e2e/order.spec.ts', 'src/Button.test.tsx', 'src/Button.stories.tsx', 'apps/api/package.json', 'apps/api/src/utils/date.ts', 'apps/api/Dockerfile', 'src/locales/pages/zh.json', 'src/border.ts', 'src/reorder.ts', 'src/overview.ts', 'public/pages/logo.svg', 'db/migrations/001_orders.sql']) assert.equal(isE2ePath(f), false, f);
    const check = (line: string) => missingReview('Cursor', ['src/Button.tsx'], TREE, `${review()}\n${line}`)?.join() ?? null;
    for (const bad of ['', '- e2e：', '- e2e：沒有', '- e2e：未實測', '- e2e：沒有 e2e。', '- E2E: n/a', '- e2e：專案沒有 e2e', '- e2e：沒有跑', '- e2e：未執行', '- e2e：skipped', '- e2e：No e2e in the project', '- e2e：無 e2e']) assert.match(check(bad) ?? '', /要多寫一行「- e2e：」/, bad);
    for (const good of ['- e2e：button.spec.ts 2 項通過', '- E2E 測試：button.spec.ts 2 項通過', '| e2e（改到畫面、API、主要流程才寫） | 專案沒有 e2e，用瀏覽器操作過送出與取消 |', '- End-to-end: 2 passed', '- e2e：專案沒有 e2e，用瀏覽器走過一次', '- e2e：沒有 e2e，改用 curl 打三種輸入並讀 log']) assert.equal(check(good), null, good);
  });

  test('中英文規則的「回報格式」表格填好內容 → 每一項都認得', () => {
    for (const root of [TEMPLATE, path.join(TEMPLATE, '..', 'i18n', 'en')]) {
      const table = read(root, '.claude/docs/shared/pre-commit-review.md').match(/```markdown\n([\s\S]*?)```/)![1].replace(/^(\| [^|]+ \|) .* \|$/gm, '$1 a.test.ts 2 項通過 |');
      assert.equal(missingReview('Cursor', ['src/checkout/Price.tsx'], TREE, `tree: ${TREE}\n${table}\n- 身分驗證：不是對外入口，只顯示價格`), null, root);
    }
  });

  test('只列面向名稱、沒寫內容 → 不通過', () => {
    const empty = [`tree: ${TREE}`, '- 耦合：', '- 冪等：無', '- 孤兒：', '- 重造輪子：', '- BUG：', '- 風險：', '- 高併發：', '- 資安：'].join('\n');
    assert.match(missingReview('Cursor', ['src/a.ts'], TREE, empty)!.join(), /缺少/);
    // 照抄錯誤訊息裡的格式範例
    const copied = [`tree: ${TREE}`, ...['耦合', '冪等', '高併發', '孤兒', '重造輪子', 'BUG', '資安', '風險'].map((a) => `- ${a}：<結果；沒問題也寫查了什麼 / what you checked, even if fine>`)].join('\n');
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

  test('改到付款頁面：只有 8 個面向還不能 commit，錯誤訊息附上要多寫的項目，補上後通過', (t) => {
    const dir = setupRepo(t);
    write(dir, 'src/checkout/Total.tsx', 'export const Total = () => null;\n');
    git(dir, 'add', '-A');
    const record = review(git(dir, 'write-tree').out.trim());
    write(dir, '.ai-review/review.md', record);
    const blocked = agentGit(dir, CURSOR, 'commit', '-qm', 'feat: total');
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.out, /- 身分驗證：<[\s\S]*- 測試：<[\s\S]*- e2e：</);
    write(dir, '.ai-review/review.md', `${record}\n- 身分驗證：不是對外入口，只顯示金額\n${EXTRA}`);
    const ok = agentGit(dir, CURSOR, 'commit', '-qm', 'feat: total');
    assert.equal(ok.code, 0, ok.out);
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
