// 全開（trust.mjs open）：狀態檔、只有使用者能開、merge 與發版的條件、guard hook 放行與仍要詢問的範圍、PermissionRequest 代替按同意
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { TrustConfig, VerdictEntry } from '../src/template/scripts/trust.mts';
import { cleanEnv, git, gitAvailable, makeEmptyDir, makeSandbox, read, run, runHook, TEMPLATE, write } from './helpers.ts';

const trust: typeof import('../src/template/scripts/trust.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'trust.mjs')).href);
const HOUR = 60 * 60 * 1000;
const NO_GIT = { skip: !gitAvailable() && '沒有 git' };

function repo(t: TestContext): string {
  const dir = makeSandbox(t);
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'rule-test'], ['config', 'user.email', 'rule-test@example.invalid'], ['config', 'core.autocrlf', 'false']]) git(dir, ...args);
  write(dir, '.gitignore', 'node_modules/\ndist/\nsecret-data/\n');
  for (const f of ['tracked.txt', 'changed.txt']) write(dir, f, 'x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'switch', '-q', '-c', 'feat/x');
  for (const f of ['changed.txt', 'notes.txt', 'my notes.txt', 'uploads/out/x', 'tmp/x.txt']) write(dir, f, 'y');
  for (const d of ['src', 'secret-data/out', 'node_modules/a', 'node_modules/.cache', 'dist']) write(dir, `${d}/x.txt`, 'x');
  return dir;
}
const openAt = (dir: string, from: number, hours: number) =>
  write(dir, '.git/trust-open.json', JSON.stringify({ openedAt: new Date(from).toISOString(), until: new Date(from + hours * HOUR).toISOString() }));
const opened = (dir: string) => openAt(dir, Date.now() - 1000, 4);
const cli = (dir: string, args: string[], env: NodeJS.ProcessEnv = {}) => run(process.execPath, [path.join(dir, 'scripts', 'trust.mjs'), ...args], { cwd: dir, env: cleanEnv(env) });
const setTrust = (dir: string, over: Record<string, unknown>) => write(dir, '.claude/trust.json', JSON.stringify({ ...JSON.parse(read(dir, '.claude/trust.json')), ...over }, null, 2));

const guard = (dir: string, command: string, { cursor = false, cwd = dir, env = {}, event = 'PreToolUse', mode = 'default' }: { cursor?: boolean; cwd?: string; env?: NodeJS.ProcessEnv; event?: string; mode?: string } = {}) =>
  runHook(path.join(dir, '.claude/hooks/guard-dangerous-commands.mjs'), { hook_event_name: event, tool_name: cursor ? 'Shell' : 'Bash', tool_input: { command }, cwd, ...(cursor ? { cursor_version: 'test' } : { permission_mode: mode }) }, { env }).json?.hookSpecificOutput;
const decide = (dir: string, command: string, opts = {}) => guard(dir, command, opts)?.permissionDecision ?? 'allow';
const answers = (dir: string, command: string, opts = {}) => guard(dir, command, { ...opts, event: 'PermissionRequest' })?.decision?.behavior ?? 'ask';

const MESSAGE = `git commit -m "$(cat <<'EOF'\nfix: 修正 a; b | c\n\n說明 && 更多\nEOF\n)"`;

describe('全開：狀態與開關', NO_GIT, () => {
  test('期限內才算開；沒開、過期、還沒開始、超過 24 小時、檔案壞掉、整夜執行 → 沒開', (t) => {
    const dir = repo(t);
    assert.equal(trust.openUntil(dir), null);
    opened(dir);
    assert.ok(trust.openUntil(dir));
    openAt(dir, Date.now() - 5 * HOUR, 4);
    assert.equal(trust.openUntil(dir), null, '過期');
    openAt(dir, Date.now() + HOUR, 4);
    assert.equal(trust.openUntil(dir), null, '還沒開始');
    openAt(dir, Date.now() - 1000, 100);
    assert.equal(trust.openUntil(dir), null, '超過上限');
    write(dir, '.git/trust-open.json', '{');
    assert.equal(trust.openUntil(dir), null, '壞掉');
    opened(dir);
    assert.equal(decide(dir, 'git push origin feat/x', { env: { TRUST_OVERNIGHT_TASK: 'x' } }), 'ask', '整夜執行不套用');
  });

  test('AI 開不了：沒有終端機、帶 CLAUDECODE 都拒絕，不寫狀態檔', (t) => {
    const dir = repo(t);
    setTrust(dir, { checkCommand: 'node -v' });
    for (const env of [{}, { CLAUDECODE: '1' }, { CURSOR_AGENT: '1' }, { GROK_AGENT: '1' }]) {
      const r = cli(dir, ['open'], env);
      assert.equal(r.code, 1);
      assert.match(r.out, /只能由使用者/);
    }
    for (const n of ['0', '25', 'x']) assert.equal(cli(dir, ['open', n]).code, 1, n);
    assert.ok(!fs.existsSync(path.join(dir, '.git/trust-open.json')));
  });

  test('close：立刻關閉；log 列出全開期間做的事；status 顯示全開中', (t) => {
    const dir = repo(t);
    opened(dir);
    trust.appendLedger({ type: 'open', event: 'open', until: new Date(Date.now() + HOUR).toISOString() }, dir);
    assert.match(cli(dir, []).out, /全開中/);
    assert.equal(decide(dir, 'git push origin feat/x'), 'allow');
    const r = cli(dir, ['close'], { CLAUDECODE: '1' });
    assert.equal(r.code, 0, r.out);
    assert.equal(decide(dir, 'git push origin feat/x'), 'ask');
    const log = cli(dir, ['log']).out;
    assert.match(log, /git push origin feat\/x/);
    assert.match(log, /關閉/);
  });

  test('全開時 commit 的檢查跟全自動一樣嚴：checkCommand 沒設就擋', (t) => {
    const dir = repo(t);
    assert.equal(cli(dir, ['check']).code, 0);
    opened(dir);
    assert.equal(cli(dir, ['check']).code, 1);
    assert.equal(trust.activeConfig(dir).config.mode, 'auto');
  });
});

describe('全開：guard hook', NO_GIT, () => {
  const DIRECT = [
    'git commit -m "feat: x; y | z"', 'git commit --amend --no-edit', MESSAGE, `${MESSAGE} && git push -u origin feat/x`,
    'git push', 'git push -u origin feat/x', 'git push --force-with-lease origin feat/x', 'git push origin HEAD 2>&1 | tail -3',
    'git rebase origin/main', 'gh pr create --title "a" --body "b"', 'rm -rf node_modules dist', 'rm -rf ./dist/', 'rm -rf node_modules/.cache', 'git fetch origin && git rebase origin/main && git push --force-with-lease', 'npm test && git push', 'git push origin feat/x --force-with-lease',
    'git switch -c feat/y && git push -u origin feat/y', 'git add "app/(tabs)/a.tsx" && git commit -m "x"', 'Remove-Item -Recurse -Force node_modules',
  ];
  const STILL = [
    'git push origin main', 'git push origin feat/x:main', 'git push --force origin feat/x', 'git push --force-with-lease origin main', 'git push origin feat/x && git push origin main',
    'git push origin :feat/x', 'git push --tags', 'git push origin v1.2.3', 'git push --no-verify origin feat/x', 'git commit --no-verify -m x', 'git commit --no-verif -m x', 'git push --no-verif origin feat/x', 'git push --force-w origin feat/x',
    `git commit -m "$(cat <<'EOF'\nfeat: x\n\nbody\nEOF\n)" --no-verify`, 'git commit -m "fix: a; b" --no-verify', 'git commit -m "修正登入&登出" --no-verify', "git commit -m 'fix;typo' -n", 'git commit -m "fix(a|b):typo" --no-verify', 'git add -A && git commit -m "修正A&B" --no-verify && git push', "git commit -m $'it\\'s; b' --no-verify", 'git commit -m "fix: a & b" -n', 'git commit -m "a\n\nb" --amend --no-verify',
    "git commit -m \"docs: don't `git push origin main` when it's red\" && git push origin feat/x", "git commit -m \"fix: don't `rm -rf src` it's\" && rm -rf dist",
    'npm update', 'npm audit fix --force', 'npx prisma migrate deploy', 'supabase db push', 'psql "$URL" -c "UPDATE users SET a=1"', 'wrangler deploy', 'gcloud run deploy x', 'gh workflow run deploy.yml', 'eas build --platform all', 'aws ec2 run-instances', 'npm run deploy',
    'rm -f uploads/out/x', 'rm notes.txt', 'git restore changed.txt', 'git checkout -- changed.txt',
    'rm "notes.txt"', 'rm -f "my notes.txt"', "rm 'notes.txt'", 'rm my\\ notes.txt', "Remove-Item -LiteralPath 'notes.txt' -Force", 'del "notes.txt"', "git restore 'changed.txt'", 'git checkout -- "changed.txt"', 'git checkout changed.txt', 'git checkout HEAD changed.txt', 'git -C . restore changed.txt', 'git rm -f changed.txt',
    'rm notes.txt; grep "foo" src/x.txt', "rm -f notes.txt && sed -i 's/a/b/' src/x.txt", 'curl -s "http://localhost/x"; rm notes.txt', 'cd uploads; rm out/x', 'mv notes.txt n2.txt; rm n2.txt', 'if [ -f notes.txt ]; then rm notes.txt; fi', 'for f in notes.txt; do rm "$f"; done', 'rm {notes,changed}.txt', 'rm *.txt', 'sudo rm notes.txt', '/bin/rm notes.txt', 'ls *.txt | xargs rm', 'bash -c "rm notes.txt"',
    'rm notes.txt>/dev/null 2>&1', 'timeout 5 rm notes.txt', 'sudo -u me rm notes.txt', 'psql $PROD < migrate.sql', 'git push --follow-tags', 'git push origin refs/tags/v1.0.0', 'git tag -a v1.2.3 -m v1.2.3 && git push origin v1.2.3',
    'Get-ChildItem *.txt | Remove-Item -Force', 'gci *.txt | ri', 'Remove-Item notes.txt -Force -Verbose', 'Get-ChildItem *.txt | Remove-Item -Verbose', 'Clear-Content notes.txt -Verbose', 'Remove-Item notes.txt -ErrorVariable e', 'Remove-Item .\\*.txt -Force', 'del .\\*.txt', 'Remove-Item -Path ".\\notes.txt"', 'Remove-Item "uploads\\out\\x"', 'Remove-Item @("notes.txt")', 'git diff --name-only | xargs git checkout --', 'rm notes.tx?', "git add -A # it's\nrm 'my notes.txt'", 'git checkout -b main && git push -u origin HEAD', 'Remove-Item notes.txt,changed.txt', 'Remove-Item -Force "notes.txt","changed.txt"', 'cmd /c "del notes.txt"', 'Clear-Content notes.txt', 'git worktree remove --force ../wt', 'git worktree remove --forc ../wt', 'git rebase --exe "x" main', 'git rm --forc changed.txt', 'git push --branches origin', 'git push --branch', 'rm -rf tracked.txt/dist && rm notes.txt', 'npm run deploy:prod',
    'git merge --no-verify origin/main', 'git rebase --no-verif origin/main', 'psql "$URL" -f migrate.sql',
    'git rebase --exec "x" main', 'git reset --hard', 'git clean -fd',
    'rm -rf src', 'rm -rf secret-data', 'rm -rf ../dist', 'rm -rf dist src', 'rm -rf $X/dist', 'rm -rf /dist', 'bash -c "rm -rf src"; rm -rf dist',
    'npm install left-pad', 'npm publish', 'gh pr merge 1 --squash', 'gh pr comment 1 -b hi', 'gh release create v1.0.0', 'gh pr review 1 --approve',
    'git checkout main && git merge feat/x && git push', 'git switch main && git pull && git push', 'git checkout main && git push origin HEAD', 'git checkout main && git push --force-with-lease',
    'git checkout main && git commit --amend --no-edit && git push --force-with-lease', 'git checkout main\ngit merge feat/x\ngit push',
    'git rebase feat/x main && git push', 'git rebase feat/x main\ngit push', 'git fetch origin && git rebase origin/main main && git push --force-with-lease', 'gh pr checkout 5 && git push', 'git co main && git push',
    'git push origin feat/x:heads/main', 'git remote set-url origin https://example.com/o/r.git && git push origin feat/x', 'mv src dist && rm -rf dist', 'rm -rf secret-data/out',
    'git tag v2 && git push origin v2', 'git tag web-v1.2.3 && git push origin web-v1.2.3', 'gh pr create -R other/repo --title a --body b',
    'psql -c "DROP TABLE x"', 'terraform apply', 'vercel --prod', 'docker volume rm x',
    'node scripts/trust.mjs auto', 'node scripts/trust.mjs open', 'cd scripts && node trust.mjs open 24', 'echo x > .git/trust-open.json', 'cp a .git/trust-open.json', 'echo x > .claude/settings.json',
  ];

  test('沒開：全部照舊詢問；開了：約定的操作直接做，其他仍然詢問（Cursor 擋下）', (t) => {
    const dir = repo(t);
    for (const c of DIRECT) assert.equal(decide(dir, c), 'ask', `沒開：${c}`);
    opened(dir);
    for (const c of DIRECT) {
      assert.equal(decide(dir, c), 'allow', c);
      assert.equal(decide(dir, c, { cursor: true }), 'allow', `Cursor：${c}`);
    }
    for (const c of ['git checkout -b feat/z && git add -A && git commit -m "x" && git push -u origin HEAD', 'git commit -m "feat: psql create table users"', 'Remove-Item .\\tracked.txt -Force -Verbose', 'Remove-Item tracked.txt -ErrorAction SilentlyContinue', 'npm run release:notes', 'git commit -m "docs: explain wrangler deploy"', 'grep -rn "npm run deploy" src', 'rm tracked.txt', 'rm tracked.txt > /dev/null 2>&1', 'rm "tracked.txt"', 'git checkout feat/x', 'git checkout tracked.txt', 'git rm tracked.txt', 'git commit -m "rm notes.txt"', 'echo "rm notes.txt"', 'grep -rn "rm notes" src', 'cat > m.txt <<EOF\nrm notes.txt\nEOF', 'rm -f tmp/x.txt', 'git restore tracked.txt', 'git restore --staged changed.txt', 'npm run build', 'wrangler dev', 'rm -f missing.txt']) assert.equal(decide(dir, c), 'allow', c);
    const many = Array.from({ length: 40 }, (_, i) => `packages/p${i}/dist`).join(' ');
    const started = Date.now();
    assert.equal(decide(dir, `rm -rf ${many}`), 'allow');
    assert.equal(decide(dir, `rm -rf ${many} src`), 'ask');
    assert.ok(Date.now() - started < 6000, '路徑很多也要在 hook 逾時前判斷完');
    for (const [i, c] of STILL.entries()) {
      assert.equal(decide(dir, c), 'ask', c);
      // Cursor 用同一份規則，只差在 ask 變 deny：抽四分之一，免得測試跑太久
      if (i % 4 === 0) assert.equal(decide(dir, c, { cursor: true }), 'deny', `Cursor：${c}`);
    }
  });

  test('信任模式 L2、全自動再全開：push tag、開到別的 repo、改 remote 一樣詢問', (t) => {
    for (const over of [{ mode: 'ladder', level: 2 }, { mode: 'auto' }]) {
      const dir = repo(t);
      setTrust(dir, over);
      opened(dir);
      for (const c of STILL.filter((x) => /push|pr create|--no-verify/.test(x)).filter((_, i) => over.mode === 'ladder' || i % 3 === 0)) assert.equal(decide(dir, c), 'ask', `${over.mode}：${c}`);
      for (const c of ['git push', 'git push -u origin feat/x', 'gh pr create --title "a" --body "b"', MESSAGE]) assert.equal(decide(dir, c), 'allow', `${over.mode}：${c}`);
    }
  });

  test('刪除：同名但有進版控、沒被忽略、是 symlink 的資料夾照舊詢問', (t) => {
    const dir = repo(t);
    opened(dir);
    write(dir, 'build/a.txt', 'x');
    assert.equal(decide(dir, 'rm -rf build'), 'ask', '沒被 .gitignore 忽略');
    write(dir, 'dist/keep.js', 'x');
    git(dir, 'add', '-f', 'dist/keep.js');
    assert.equal(decide(dir, 'rm -rf dist'), 'ask', '有進版控的檔案');
    if (process.platform !== 'win32') {
      fs.rmSync(path.join(dir, 'node_modules'), { recursive: true });
      fs.symlinkSync(path.join(dir, 'docs'), path.join(dir, 'node_modules'));
      assert.equal(decide(dir, 'rm -rf node_modules'), 'ask', 'symlink');
    }
  });

  test('只對這個 repo 有效：在別的 repo 執行照舊詢問；開頭的 cd 到同一個 repo 可以', (t) => {
    const dir = repo(t);
    const other = repo(t);
    opened(dir);
    assert.equal(decide(dir, 'git push origin feat/x', { cwd: other }), 'ask');
    assert.equal(decide(dir, `cd "${other}" && git push origin feat/x`), 'ask');
    assert.equal(decide(dir, `git -C "${other}" push origin feat/x`), 'ask');
    if (process.platform !== 'win32') {
      assert.equal(decide(dir, `cd ${dir} && git push origin feat/x`), 'allow');
      const links = makeEmptyDir(t);
      fs.symlinkSync(dir, path.join(links, 'same'));
      fs.symlinkSync(other, path.join(links, 'other'));
      assert.equal(decide(dir, 'git push origin feat/x', { cwd: path.join(links, 'same') }), 'allow', '經過 symlink 的同一個 repo');
      assert.equal(decide(dir, 'git push origin feat/x', { cwd: path.join(links, 'other') }), 'ask', 'symlink 指到別的 repo');
      // 子資料夾的 symlink：git 回答的 ../.git 接在 symlink 後面剛好是全開的那個 repo
      fs.symlinkSync(path.join(other, 'src'), path.join(dir, 'shared'));
      assert.equal(decide(dir, 'cd shared && git push origin feat/x'), 'ask', 'symlink 指到別的 repo 的子資料夾');
      assert.equal(answers(dir, 'git push origin feat/x', { cwd: path.join(dir, 'shared') }), 'ask');
      fs.symlinkSync(path.join(dir, 'src'), path.join(links, 'sub'));
      assert.equal(decide(dir, 'git push origin feat/x', { cwd: path.join(links, 'sub') }), 'allow', 'symlink 指到同一個 repo 的子資料夾');
    }
  });

  test('main 上沒寫目的地的 push 照舊詢問', (t) => {
    const dir = repo(t);
    opened(dir);
    git(dir, 'switch', '-q', 'main');
    assert.equal(decide(dir, 'git push'), 'ask');
  });

  test('上游設成 main 的分支，沒寫目的地的 push 照舊詢問', (t) => {
    const dir = repo(t);
    const remote = makeEmptyDir(t);
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    git(dir, 'remote', 'add', 'origin', remote);
    git(dir, 'push', '-q', 'origin', 'main');
    git(dir, 'config', 'push.default', 'upstream');
    git(dir, 'branch', '-q', '--set-upstream-to=origin/main');
    opened(dir);
    assert.equal(decide(dir, 'git push'), 'ask');
    assert.equal(decide(dir, 'git push origin feat/x'), 'allow');
    for (const [k, v] of [['push.default', 'matching'], ['push.followTags', 'true']]) {
      git(dir, 'config', k, v);
      assert.equal(decide(dir, 'git push origin feat/x'), 'ask', k);
      git(dir, 'config', '--unset', k);
    }
  });

  test('MCP 開 PR：只有這個 repo 直接做；merge、留言照舊詢問', (t) => {
    const dir = repo(t);
    git(dir, 'remote', 'add', 'origin', 'https://github.com/me/app.git');
    opened(dir);
    const mcp = (tool: string, tool_input: object) => runHook(path.join(dir, '.claude/hooks/guard-dangerous-commands.mjs'), { tool_name: `mcp__github__${tool}`, tool_input, cwd: dir, permission_mode: 'default' }).json?.hookSpecificOutput?.permissionDecision ?? 'allow';
    assert.equal(mcp('create_pull_request', { owner: 'me', repo: 'app', title: 'x' }), 'allow');
    assert.equal(mcp('create_pull_request', { owner: 'z', repo: 'other', title: 'x' }), 'ask');
    assert.equal(mcp('create_pull_request', { title: 'x' }), 'ask');
    for (const c of ['merge_pull_request', 'add_issue_comment']) assert.equal(mcp(c, { owner: 'me', repo: 'app' }), 'ask', c);
  });

  test('狀態檔用 Edit / Write 改也要詢問', (t) => {
    const dir = repo(t);
    const r = runHook(path.join(dir, '.claude/hooks/guard-dangerous-commands.mjs'), { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.git/trust-open.json') }, cwd: dir, permission_mode: 'bypassPermissions' });
    assert.equal(r.json?.hookSpecificOutput?.permissionDecision, 'ask');
  });

  test('PermissionRequest：全開時代替使用者同意認得的操作；沒開、其他指令、Cursor 以外的一律不回答', (t) => {
    const dir = repo(t);
    const yes = ['git push --force-with-lease origin feat/x', 'npm ci', 'npm ci 2>&1 | tail -5', 'rm -rf dist', 'git fetch origin && git rebase origin/main', MESSAGE];
    for (const c of yes) assert.equal(answers(dir, c), 'ask', `沒開：${c}`);
    opened(dir);
    for (const c of yes) assert.equal(answers(dir, c), 'allow', c);
    // STILL 用的是同一個判斷，上面已經逐條測過：這裡抽四分之一
    for (const c of [...STILL.filter((_, i) => i % 4 === 0), 'node x.mjs', 'curl https://example.com', 'npm ci && node x.mjs', 'git diff --output=x', 'git show HEAD:.env', 'git diff .env', 'head .env', 'npm ci > src/a.ts']) assert.equal(answers(dir, c), 'ask', c);
  });

  test('settings.json 註冊了 PermissionRequest（只有終端機工具）', () => {
    const s = JSON.parse(read(TEMPLATE, '.claude/settings.json'));
    assert.equal(s.hooks.PermissionRequest.length, 1);
    assert.equal(s.hooks.PermissionRequest[0].matcher, 'Bash|PowerShell');
    assert.match(s.hooks.PermissionRequest[0].hooks[0].command, /guard-dangerous-commands\.mjs/);
  });
});

describe('全開：merge 與發版', NO_GIT, () => {
  const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const config = (over = {}) => ({ ...trust.DEFAULTS, ...over }) as TrustConfig;
  const pass = [{ type: 'verdict', at: '', pr: 7, head: HEAD, result: 'PASS' }] as VerdictEntry[];
  const merge = (files: string[], over = {}, verdicts = pass) => trust.decideMerge(config(over), { number: 7, state: 'OPEN', headRefOid: HEAD, files }, verdicts, true);

  test('一般程式與相依套件可以；沒有 PASS、改到防護或 CI、protectedPaths、可能部署的 migration 不行', () => {
    assert.ok(merge(['src/a.ts', 'package.json']).ok);
    assert.ok(!merge(['src/a.ts'], {}, []).ok, '沒有獨立審查');
    assert.ok(!merge([]).ok, '看不到檔案');
    for (const f of ['.github/workflows/ci.yml', '.claude/settings.json', 'scripts/trust.mjs', 'scripts/check-review.mjs', 'CLAUDE.md']) assert.ok(!merge([f]).ok, f);
    assert.ok(!merge(['src/pay/a.ts'], { protectedPaths: ['src/pay/**'] }).ok);
    assert.ok(!merge(['db/migrations/1.sql']).ok);
    assert.ok(merge(['db/migrations/1.sql'], { mainAutoDeploys: false }).ok);
  });

  /** 有遠端的 repo＋假的 gh（依 api 路徑結尾回傳） */
  function released(t: TestContext, { conclusion = 'success', verdict = true, migration = false, status = { state: 'pending', total_count: 0 } } = {}) {
    const dir = repo(t);
    const remote = makeEmptyDir(t);
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    git(dir, 'remote', 'add', 'origin', remote);
    git(dir, 'switch', '-q', 'main');
    git(dir, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
    write(dir, migration ? 'db/migrations/1.sql' : 'a.txt', 'x');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'x');
    git(dir, 'push', '-q', 'origin', 'main', 'v1.0.0');
    setTrust(dir, { forge: 'github' });
    if (verdict) trust.appendLedger({ type: 'verdict', pr: 7, head: HEAD, result: 'PASS' }, dir);
    const bin = path.join(makeEmptyDir(t), 'gh.mjs');
    const replies = { checks: { total_count: 1, check_runs: [{ name: 'All tests', status: 'completed', conclusion }] }, pulls: [{ number: 7, merged_at: 'x', head: { sha: HEAD } }], repo: { default_branch: 'main' }, status };
    fs.writeFileSync(bin, `const r = ${JSON.stringify(replies)}; const p = process.argv[3]; console.log(JSON.stringify(/check-runs/.test(p) ? r.checks : /\\/status$/.test(p) ? r.status : /pulls$/.test(p) ? r.pulls : r.repo));`);
    return { dir, remote, go: (tag = 'v1.1.0') => cli(dir, ['release', tag], { TRUST_GH_BIN: bin }) };
  }

  test('沒全開 → 拒絕；全開、CI 與審查都過 → 打 tag 並推送、記進 log', (t) => {
    const { dir, remote, go } = released(t);
    assert.equal(go().code, 1);
    opened(dir);
    const r = go();
    assert.equal(r.code, 0, r.out);
    assert.equal(git(remote, 'rev-parse', 'v1.1.0^{commit}').stdout, git(dir, 'rev-parse', 'origin/main').stdout);
    assert.ok(trust.readLedger(dir).some((e) => e.type === 'allowed' && /release v1\.1\.0/.test(e.command)));
    assert.match(go().out, /已經存在/);
    assert.equal(go('latest').code, 1);
  });

  test('CI 失敗、沒有獨立審查、上一版之後有 migration → 不打 tag', (t) => {
    for (const [opts, re] of [[{ conclusion: 'failure' }, /CI 沒有全部通過/], [{ status: { state: 'failure', total_count: 1 } }, /commit status/], [{ verdict: false }, /獨立審查/], [{ migration: true }, /migration/]] as const) {
      const { dir, remote, go } = released(t, opts);
      opened(dir);
      const r = go();
      assert.equal(r.code, 1);
      assert.match(r.out, re);
      assert.equal(git(remote, 'tag', '-l', 'v1.1.0').stdout, '');
    }
  });
});
