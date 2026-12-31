// 整夜執行：scripts/overnight.mjs（假的 claude / gh、真的 git）與 guard hook 記錄擋下的 one-way door
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { BlockedEntry, CombinedEntry, LedgerEntry, TaskEntry } from '../src/template/scripts/trust.mts';
import { git, gitAvailable, makeEmptyDir, makeSandbox, read, run, type RunResult, runHook, TEMPLATE, write } from './helpers.ts';

const night: typeof import('../src/template/scripts/overnight.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'overnight.mjs')).href);
const trust: typeof import('../src/template/scripts/trust.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'trust.mjs')).href);
const GUARD = path.join(TEMPLATE, '.claude', 'hooks', 'guard-dangerous-commands.mjs');

// 假的 claude：審查的 prompt 回 FAKE_VERDICT；做事的 prompt 依 FAKE_WORK 改檔、commit，並可以觸發真的 guard hook
const FAKE_CLAUDE = `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const prompt = fs.readFileSync(0, 'utf8');
if (process.env.FAKE_ARGS_LOG) fs.appendFileSync(process.env.FAKE_ARGS_LOG, JSON.stringify({ reviewer: prompt.includes('獨立審查員'), args: process.argv.slice(2) }) + '\\n');
const out = (result, extra = {}) => console.log(JSON.stringify({ type: 'result', is_error: false, result, ...extra }));
if (prompt.includes('獨立審查員')) { out(process.env.FAKE_VERDICT ?? 'PASS\\n沒有發現問題'); process.exit(0); }
const n = prompt.match(/第 (\\d+) 項/)[1];
const work = process.env.FAKE_WORK ?? 'commit';
if (work === 'crash') { console.error('API Error: overloaded'); process.exit(1); }
if (work === 'api-error') { out('API Error: rate limited', { is_error: true }); process.exit(0); }
if (work !== 'none') {
  fs.mkdirSync('docs', { recursive: true });
  fs.writeFileSync(path.join('docs', 'done-' + n + '.md'), 'done\\n');
  if (work === 'commit') {
    spawnSync('git', ['add', '.']);
    spawnSync('git', ['commit', '-qm', 'docs: task ' + n]);
  }
}
for (let i = 0; process.env.FAKE_BLOCK && i < (process.env.FAKE_BLOCK_TWICE ? 2 : 1); i++) {
  spawnSync(process.execPath, [process.env.GUARD], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: process.env.FAKE_BLOCK }, cwd: process.cwd(), permission_mode: 'auto' }), encoding: 'utf8' });
}
out('## 做了什麼\\n加了 docs/done-' + n + '.md\\n## 證據\\nls docs\\n## 決策紀錄\\n| 決定 | 理由 | 證據 | 結果 |\\n|---|---|---|---|\\n| 放在 docs/ | 任務指定 | ls docs | 完成 |\\n## 等你決定\\n' + (process.env.FAKE_PENDING ?? '無'), { permission_denials: process.env.FAKE_DENIAL ? [{ tool_name: 'Edit', tool_input: { file_path: process.env.FAKE_DENIAL } }] : [] });
`;

function project(t: TestContext, { tasks = ['1. [ ] 加上 docs', '   完成的條件：docs/done-1.md 存在'], trustOver = {} }: { tasks?: string[]; trustOver?: Record<string, unknown> } = {}): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = makeSandbox(t);
  t.after(() => fs.rmSync(`${dir}.overnight`, { recursive: true, force: true }));
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'night-test'], ['config', 'user.email', 'night@example.invalid'], ['config', 'core.autocrlf', 'false']]) git(dir, ...args);
  write(dir, 'todos.md', `# Todos\n\n## Inbox\n\n${tasks.join('\n')}\n`);
  if (Object.keys(trustOver).length) write(dir, '.claude/trust.json', JSON.stringify({ ...JSON.parse(read(dir, '.claude/trust.json')), ...trustOver }, null, 2));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  const bin = path.join(makeEmptyDir(t), 'fake-claude.mjs');
  fs.writeFileSync(bin, FAKE_CLAUDE);
  return { dir, env: { OVERNIGHT_CLAUDE_BIN: bin, GUARD } };
}
const go = (dir: string, args: string[], env: NodeJS.ProcessEnv): RunResult => run(process.execPath, [path.join(dir, 'scripts', 'overnight.mjs'), ...args], { cwd: dir, env: { ...process.env, ...env } });
const tasksOf = (dir: string): TaskEntry[] => trust.readLedger(dir).filter((e): e is TaskEntry => e.type === 'task');

describe('overnight.mjs：判斷邏輯', () => {
  test('todos.md：數字清單的 [ ] 才做；[x]、[-]、註解裡的範例不做；縮排的下一行併進任務；編號 + 內容 hash 當 id', () => {
    const t = night.parseTodos('# Todos\n\n1. [ ] 修 A\n   完成的條件：測試通過\n2. [x] 做完的\n3. [-] 取消的\n<!-- 範例\n4. [ ] 不要做\n-->\n5. [ ] 修 B\n');
    assert.deepEqual(t.map((x) => [x.n, x.open]), [[1, true], [2, false], [3, false], [5, true]]);
    assert.equal(t[0].body, '修 A\n完成的條件：測試通過');
    assert.match(t[0].id, /^1-[0-9a-f]{6}$/);
    assert.notEqual(night.parseTodos('1. [ ] 修 A\n')[0].id, t[0].id, '內容改了 id 就不同（改寫任務就會重做）');
    assert.deepEqual(night.parseTodos(read(TEMPLATE, 'todos.md')), [], '範本的 todos.md 只有註解裡的範例');
  });

  test('「驗證：<指令>」是可以檢查的完成條件（中英都認得）', () => {
    const [a, b, c] = night.parseTodos('1. [ ] 加 average\n   驗證：node --test\n2. [ ] Add docs\n   Verify: test -f docs/a.md\n3. [ ] 沒有驗證指令\n   完成的條件：看起來對\n');
    assert.equal(a.verify, 'node --test');
    assert.equal(b.verify, 'test -f docs/a.md');
    assert.equal(c.verify, undefined);
  });

  test('做過的不再做；中斷、出錯的會重做', () => {
    const t = night.parseTodos('1. [ ] A\n2. [ ] B\n3. [ ] C\n');
    const ledger = [{ type: 'task', id: t[0].id, status: 'pr' }, { type: 'task', id: t[1].id, status: 'error' }] as LedgerEntry[];
    assert.deepEqual(night.pendingTasks(t, ledger).map((x: { n: number }) => x.n), [2, 3]);
  });

  test('回覆裡的「等你決定」、reviewer 的 PASS / FAIL、--until 的時間', () => {
    // 2026-11-30 實測：agent 用小標題與多行說明，要整段保留
    const reply = '## 做了什麼\nx\n## 等你決定\n### 1. 是否安裝 lodash\n- **要做什麼**：npm install lodash\n- **我的建議**：不要裝\n## 其他\ny\n';
    assert.equal(night.decisionsFromReply(reply), '### 1. 是否安裝 lodash\n- **要做什麼**：npm install lodash\n- **我的建議**：不要裝');
    assert.equal(night.decisionsFromReply('## 等你決定\n無\n'), '');
    assert.equal(night.decisionsFromReply('## 等你決定\n- 無\n'), '');
    assert.equal(night.decisionsFromReply('只有一段文字'), '');
    assert.equal(night.verdictOf('**PASS+NOTES** abc123\n小建議'), 'PASS');
    assert.equal(night.verdictOf('FAIL abc\n…'), 'FAIL');
    assert.equal(night.verdictOf('看起來還行'), 'UNKNOWN', '沒照格式就不算通過');
    const now = new Date('2026-11-30T23:00:00');
    assert.equal(night.deadline('07:00', now)!.getDate(), 1, '已經過了就是明天');
    assert.equal(night.deadline('23:30', now)!.getHours(), 23);
    assert.throws(() => night.deadline('7點'), /HH:MM/);
  });

  test('trust.json 的 overnight 設定：預設值與格式檢查', () => {
    assert.equal(trust.DEFAULTS.overnight.model, 'sonnet');
    assert.deepEqual(trust.validate({ overnight: { taskMinutes: 0 } }), ['overnight.taskMinutes 必須是正整數 / must be a positive integer']);
    assert.deepEqual(trust.validate({ overnight: { setupCommand: 'pnpm install --frozen-lockfile', maxTasks: 5 } }), []);
  });
});

describe('overnight.mjs：整夜執行', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('嚴謹模式：獨立 worktree 做完留分支、使用者的工作目錄沒有被動；早上的報告「等你決定」在最上面', (t) => {
    const { dir, env } = project(t);
    const head = git(dir, 'rev-parse', 'HEAD').stdout.trim();
    const r = go(dir, [], { ...env, FAKE_PENDING: '### 1. 要不要把 docs 搬到 wiki？\n- 建議：不要，連結會壞' });
    assert.equal(r.code, 0, r.out);
    const [task] = tasksOf(dir);
    assert.equal(task.status, 'branch', r.out);
    assert.equal(task.verdict, 'PASS');
    assert.equal(git(dir, 'log', '-1', '--format=%s', task.branch!).stdout.trim(), 'docs: task 1');
    assert.equal(git(dir, 'rev-parse', 'HEAD').stdout.trim(), head, '使用者的分支沒有動');
    assert.equal(git(dir, 'status', '--porcelain').stdout, '', '使用者的工作目錄沒有動');
    assert.ok(!fs.existsSync(path.join(`${dir}.overnight`, task.id)), '沒有留下修改的 worktree 會清掉');
    const report = r.stdout;
    assert.ok(report.indexOf('等你決定') < report.indexOf('結果 / Results'), '等你決定在最上面');
    assert.match(report, /需要你決定 1 個/);
    assert.match(report, /agent 的問題與建議[^\n]*\n\n##### 1\. 要不要把 docs 搬到 wiki？\n- 建議：不要，連結會壞/, '整段保留，小標題降兩級');
    assert.ok(fs.existsSync(path.join(dir, '.git', 'overnight')), '報告存在 .git/overnight/');
  });

  // pstack 07-overnight：完成條件是可以檢查的條件、早上稽核決定紀錄、審查用不同的模型
  test('完成條件由腳本自己檢查，沒過就留分支等人；報告附決策紀錄；審查用 reviewModel', (t) => {
    const { dir, env } = project(t, { tasks: ['1. [ ] 加上 docs', '   驗證：node -e "process.exit(require(\'fs\').existsSync(\'docs/never.md\') ? 0 : 1)"'] });
    const argsLog = path.join(makeEmptyDir(t), 'args.jsonl');
    const r = go(dir, [], { ...env, FAKE_ARGS_LOG: argsLog });
    const [task] = tasksOf(dir);
    assert.equal(task.done, 'fail', r.out);
    assert.equal(task.status, 'needs-review');
    assert.match(r.stdout, /完成條件沒有通過/);
    assert.match(r.stdout, /決策紀錄 \/ Decision log：\n\| 決定 \| 理由/);
    const calls = fs.readFileSync(argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const model = (c: { reviewer: boolean; args: string[] }): string => c.args[c.args.indexOf('--model') + 1];
    assert.deepEqual(calls.map((c) => [c.reviewer, model(c)]), [[false, 'sonnet'], [true, 'opus']], '做事用 sonnet、審查用 opus');
    const ok = project(t, { tasks: ['1. [ ] 加上 docs', '   驗證：node -e "process.exit(require(\'fs\').existsSync(\'docs/done-1.md\') ? 0 : 1)"'] });
    go(ok.dir, [], ok.env);
    assert.deepEqual([tasksOf(ok.dir)[0].done, tasksOf(ok.dir)[0].status], ['pass', 'branch']);
  });

  test('擋下的 one-way door 與被拒絕的操作都進「等你決定」，不靠 agent 自己寫', (t) => {
    const { dir, env } = project(t);
    const r = go(dir, [], { ...env, FAKE_BLOCK: 'git push --force origin main', FAKE_DENIAL: '.claude/trust.json', FAKE_BLOCK_TWICE: '1' });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.stdout.match(/被擋下的 one-way door/g)!.length, 1, '同一個指令擋兩次只列一次');
    assert.match(r.stdout, /被擋下的 one-way door[^\n]*git push --force origin main/);
    assert.match(r.stdout, /被拒絕的操作[^\n]*Edit \.claude\/trust\.json/);
  });

  test('檢查沒過、reviewer 沒有 PASS、沒有改動、沒 commit 的修改：都列進等你決定', (t) => {
    const a = project(t, { trustOver: { checkCommand: 'node -e "process.exit(1)"' } });
    go(a.dir, [], a.env);
    assert.equal(tasksOf(a.dir)[0].status, 'needs-review');
    assert.equal(tasksOf(a.dir)[0].check, 'fail', '腳本自己跑 checkCommand');
    const b = project(t);
    assert.match(go(b.dir, [], { ...b.env, FAKE_VERDICT: 'FAIL\n少了測試' }).stdout, /reviewer 沒有 PASS（FAIL）/);
    const c = project(t);
    go(c.dir, [], { ...c.env, FAKE_WORK: 'none' });
    assert.equal(tasksOf(c.dir)[0].status, 'no-change');
    // 2026-11-30 實測：沒有改動的任務留下空的 agent/ 分支
    assert.equal(git(c.dir, 'branch', '--list', 'agent/*').stdout.trim(), '', '沒有改動就不留分支');
    const d = project(t);
    const r = go(d.dir, [], { ...d.env, FAKE_WORK: 'dirty' });
    assert.match(r.stdout, /有沒有 commit 的修改留在/);
    assert.ok(fs.existsSync(tasksOf(d.dir)[0].worktree!), '有修改的 worktree 留著');
  });

  // 2026-11-30 手動跑時實測：claude 當掉被記成「沒有改動」，等你決定是空的，早上會以為沒事
  test('claude 當掉、回報錯誤 → 記成出錯並列進等你決定，不是「沒有改動」；下一次會重做', (t) => {
    for (const work of ['crash', 'api-error']) {
      const { dir, env } = project(t);
      const r = go(dir, [], { ...env, FAKE_WORK: work });
      const [task] = tasksOf(dir);
      assert.equal(task.status, 'error', `${work}：${r.out}`);
      assert.match(r.stdout, /claude 執行失敗[^\n]*(overloaded|rate limited)/);
      assert.match(go(dir, ['--dry-run'], env).stdout, /要做 1 個任務/, '出錯的下一次重做');
    }
  });

  test('第二次執行跳過做過的；連續失敗到上限就停；--dry-run 只列出', (t) => {
    const { dir, env } = project(t, { tasks: ['1. [ ] A', '2. [ ] B', '3. [ ] C'], trustOver: { checkCommand: 'node -e "process.exit(1)"', overnight: { maxFailures: 2 } } });
    assert.match(go(dir, ['--dry-run'], env).stdout, /要做 3 個任務/);
    assert.equal(tasksOf(dir).length, 0, 'dry-run 不執行');
    const r = go(dir, [], env);
    assert.match(r.stdout, /連續失敗 2 次/);
    assert.equal(tasksOf(dir).length, 2);
    assert.match(go(dir, ['--dry-run'], env).stdout, /要做 1 個任務/, '做過的（needs-review）不再做');
  });

  test('找不到 claude → 中止並說明；todos.md 不存在 → 說明格式', (t) => {
    const { dir } = project(t);
    const r = go(dir, [], { OVERNIGHT_CLAUDE_BIN: '', CLAUDE_BIN: path.join(dir, 'no-such-claude') });
    assert.match(r.out, /找不到 claude/);
    fs.rmSync(path.join(dir, 'todos.md'));
    assert.match(go(dir, [], {}).out, /找不到 todos\.md/);
  });

  test('L2：push 分支、開 PR、記下 reviewer 的 PASS；L3：低風險的照 trust.mjs merge 的規則合併', (t) => {
    for (const level of [2, 3]) {
      const { dir, env } = project(t, { trustOver: { mode: 'ladder', level, forge: 'github' } });
      const remote = makeEmptyDir(t);
      git(remote, 'init', '-q', '--bare');
      git(dir, 'remote', 'add', 'origin', remote);
      git(dir, 'push', '-q', 'origin', 'main');
      git(dir, 'remote', 'set-head', 'origin', 'main');
      // 假的 gh：pr create 記下分支，pr view 回那個分支目前的 head
      const ghDir = makeEmptyDir(t);
      const gh = path.join(ghDir, 'gh.mjs');
      fs.writeFileSync(gh, `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(ghDir, 'log.jsonl'))}, JSON.stringify(a) + '\\n');
const state = ${JSON.stringify(path.join(ghDir, 'branch.txt'))};
if (a[0] === 'pr' && a[1] === 'create') { fs.writeFileSync(state, a[a.indexOf('--head') + 1]); console.log('https://github.com/o/r/pull/12'); }
else if (a[0] === 'pr' && a[1] === 'view') console.log(JSON.stringify({ number: 12, state: 'OPEN', headRefOid: execFileSync('git', ['rev-parse', fs.readFileSync(state, 'utf8')], { encoding: 'utf8' }).trim() }));
else if (a[0] === 'pr' && a[1] === 'diff') console.log('docs/done-1.md');
else if (a[0] === 'pr' && (a[1] === 'checks' || a[1] === 'merge')) process.exit(0);
else { console.error('HTTP 404 Not Found'); process.exit(1); }
`);
      const r = go(dir, [], { ...env, TRUST_GH_BIN: gh });
      const [task] = tasksOf(dir);
      assert.equal(task.status, level === 2 ? 'pr' : 'merged', r.out);
      assert.equal(task.pr, 12);
      assert.ok(git(remote, 'rev-parse', '--verify', task.branch!).code === 0, '分支 push 到 remote');
      assert.ok(trust.readLedger(dir).some((e) => e.type === 'verdict' && e.pr === 12 && e.head === task.head && e.result === 'PASS'));
      const log = fs.readFileSync(path.join(ghDir, 'log.jsonl'), 'utf8');
      if (level === 2) {
        assert.doesNotMatch(log, /"merge"/, 'L2 不 merge');
        assert.match(r.stdout, /PR #12 等你 review 與 merge/);
      } else assert.match(log, /\["pr","merge","12","--squash","--match-head-commit"/);
    }
  });
});

// 2026-12-31 重現：每個任務都從 main 開始，各自通過、git 沒有衝突，合起來才壞，原本的報告沒有提醒
describe('overnight.mjs：最後把留下的分支合起來測', { skip: !gitAvailable() && '沒有 git' }, () => {
  // 第 N 項任務要寫的檔案；checkCommand：used.txt 的每個名稱都要在 defined.txt 裡
  const CLAUDE = `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const prompt = fs.readFileSync(0, 'utf8');
const out = (result) => console.log(JSON.stringify({ type: 'result', is_error: false, result }));
if (prompt.includes('獨立審查員')) { out('PASS'); process.exit(0); }
const files = JSON.parse(process.env.FAKE_FILES)[prompt.match(/第 (\\d+) 項/)[1]];
for (const [f, text] of Object.entries(files)) fs.writeFileSync(f, text);
if (process.env.FAKE_PUSH && prompt.includes('第 2 項')) spawnSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: process.env.FAKE_PUSH });
spawnSync('git', ['add', ...Object.keys(files)]);
spawnSync('git', ['commit', '-qm', 'feat: task']);
out('## 做了什麼\\nx\\n## 等你決定\\n無');
`;
  const CHECK = `import fs from 'node:fs';
fs.appendFileSync(process.env.CHECK_LOG, 'x');
fs.writeFileSync('generated.txt', String(Math.random()));
const defined = fs.readFileSync('defined.txt', 'utf8');
for (const f of fs.readdirSync('.').filter((n) => n.startsWith('used'))) if (!defined.includes(fs.readFileSync(f, 'utf8').trim())) { console.error(f + ' is broken'); process.exit(1); }
`;
  const RENAME = { 'defined.txt': 'fetchUser\n', 'used.txt': 'fetchUser\n' };
  const setup = (t: TestContext, files: Record<string, string>[], { check = 'node check.mjs', verify = [] as string[] } = {}) => {
    const { dir, env } = project(t, { tasks: files.flatMap((_, i) => [`${i + 1}. [ ] 任務 ${i + 1}`, ...(verify[i] ? [`   驗證：${verify[i]}`] : [])]), trustOver: { checkCommand: check } });
    fs.writeFileSync(env.OVERNIGHT_CLAUDE_BIN!, CLAUDE);
    for (const [f, text] of Object.entries({ 'check.mjs': CHECK, 'defined.txt': 'getUser\n', 'used.txt': 'getUser\n' })) write(dir, f, text);
    git(dir, 'add', 'check.mjs', 'defined.txt', 'used.txt');
    git(dir, 'commit', '-qm', 'chore: base');
    const log = path.join(makeEmptyDir(t), 'checks');
    return { dir, log, env: { ...env, CHECK_LOG: log, FAKE_FILES: JSON.stringify(Object.fromEntries(files.map((f, i) => [i + 1, f]))) } };
  };
  const combinedOf = (dir: string) => trust.readLedger(dir).find((e): e is CombinedEntry => e.type === 'combined');

  test('各自通過、合起來失敗 → 列進等你決定並指出是哪一個；分支與工作目錄都沒被動，暫時的 worktree 清掉', (t) => {
    const { dir, env } = setup(t, [RENAME, { 'generated.txt': '檢查產生的同名檔案不能擋住合併\n' }, { 'used-profile.txt': 'getUser\n' }, { 'last.txt': 'x\n' }]);
    const before = git(dir, 'rev-parse', 'main').stdout;
    const r = go(dir, [], env);
    assert.deepEqual(tasksOf(dir).map((x) => [x.status, x.check]), Array(4).fill(['branch', 'pass']), r.out);
    const c = combinedOf(dir)!;
    assert.deepEqual([c.check, c.included, c.conflicts, c.culprit], ['fail', [1, 2, 3, 4], [], 3], r.out);
    assert.match(r.stdout, /合起來測[^\n]*失敗/);
    assert.match(r.stdout, /需要你決定 1 個/, '不能寫 0 個');
    const waiting = r.stdout.slice(r.stdout.indexOf('等你決定 / Waiting'), r.stdout.indexOf('結果 / Results'));
    assert.match(waiting, /各自檢查都通過[^\n]*`node check\.mjs` 失敗；加入 #3 之後開始失敗/);
    assert.match(waiting, /used-profile\.txt is broken/);
    assert.doesNotMatch(waiting, /沒有 \/ none/);
    assert.equal(git(dir, 'rev-parse', 'main').stdout, before);
    for (const x of tasksOf(dir)) assert.equal(git(dir, 'rev-parse', x.branch!).stdout.trim(), x.head);
    assert.equal(git(dir, 'worktree', 'list').stdout.trim().split('\n').length, 1);
    assert.match(go(dir, ['report'], env).stdout, /加入 #3 之後開始失敗/, '早上再看報告也有');
  });

  test('合起來也通過 → 只寫一行，不列進等你決定；只有一個任務不用測', (t) => {
    const ok = setup(t, [{ 'a.txt': 'a\n' }, { 'b.txt': 'b\n' }]);
    const r = go(ok.dir, [], ok.env);
    assert.equal(combinedOf(ok.dir)!.check, 'pass', r.out);
    assert.match(r.stdout, /合起來測（#1、#2）[^\n]*通過/);
    assert.match(r.stdout, /等你決定 \/ Waiting on you\n\n沒有 \/ none/);
    assert.equal(fs.readFileSync(ok.log, 'utf8').length, 3, '各自一次、合起來一次');
    const one = setup(t, [{ 'a.txt': 'a\n' }]);
    go(one.dir, [], one.env);
    assert.equal(combinedOf(one.dir), undefined);
  });

  test('有衝突的列出檔案，其他的照樣合起來測；任務的「驗證：」指令也會跑', (t) => {
    const { dir, env } = setup(t, [{ 'a.txt': '1\n' }, { 'a.txt': '2\n' }, { 'b.txt': 'b\n' }]);
    const r = go(dir, [], env);
    const c = combinedOf(dir)!;
    assert.deepEqual([c.check, c.included, c.conflicts.map((x) => [x.n, x.files])], ['pass', [1, 3], [[2, ['a.txt']]]], r.out);
    assert.match(r.stdout, /#2（`agent\/2-[0-9a-f]+`）[^\n]*衝突[^\n]*a\.txt/);
    const v = setup(t, [RENAME, { 'b.txt': 'b\n' }], { check: '', verify: ['', 'node -e "process.exit(require(\'fs\').readFileSync(\'used.txt\', \'utf8\').includes(\'getUser\') ? 0 : 1)"'] });
    go(v.dir, [], v.env);
    assert.deepEqual([combinedOf(v.dir)!.check, combinedOf(v.dir)!.culprit], ['fail', 2]);
  });

  const withRemote = (t: TestContext, dir: string, over: Record<string, unknown>) => {
    const remote = makeEmptyDir(t);
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    git(dir, 'remote', 'add', 'origin', remote);
    write(dir, '.claude/trust.json', JSON.stringify({ ...JSON.parse(read(dir, '.claude/trust.json')), ...over }));
    git(dir, 'commit', '-qam', 'chore: trust');
    git(dir, 'push', '-q', 'origin', 'main');
    git(dir, 'remote', 'set-head', 'origin', 'main');
    return remote;
  };

  test('main 在最後一個任務途中被別人改壞 → 用最新的 main 測，說是 main 沒通過，不怪第一個任務', (t) => {
    const { dir, env } = setup(t, [{ 'a.txt': 'a\n' }, { 'b.txt': 'b\n' }]);
    const remote = withRemote(t, dir, {});
    // 沒有 origin/HEAD（git init 加 remote add 的 repo）也要用遠端的 main，不是本機的
    git(dir, 'remote', 'set-head', 'origin', '-d');
    // 從另一個 clone 推，這個 repo 要 fetch 才看得到
    const other = path.join(makeEmptyDir(t), 'other');
    git(dir, 'clone', '-q', remote, other);
    for (const [k, v] of [['user.name', 'other'], ['user.email', 'other@example.invalid']]) git(other, 'config', k, v);
    write(other, 'used.txt', 'missing\n');
    git(other, 'commit', '-qam', 'broken');
    const r = go(dir, [], { ...env, FAKE_PUSH: other });
    assert.deepEqual([combinedOf(dir)?.check, combinedOf(dir)?.baseFails, combinedOf(dir)?.culprit], ['fail', true, undefined], r.out);
    assert.match(r.stdout, /最新的 main 自己就沒有通過/);
    assert.doesNotMatch(r.stdout, /之後開始失敗/);
    // 連不到遠端 → 照樣測，但講明可能不是最新的 main
    git(dir, 'remote', 'set-url', 'origin', path.join(remote, 'gone'));
    assert.equal(night.combine(dir, trust.readConfig(dir).config, tasksOf(dir), [], 'offline', new Date(0))!.stale, true);
    assert.match(night.renderReport([{ type: 'combined', run: 'x', at: '', included: [1, 2], conflicts: [], check: 'pass', stale: true }], 'x'), /通過[^\n]*可能不是最新的 main/);
  });

  test('main 自己失敗的指令跟合起來時不同 → 寫 main 的那個；本機 main 沒 push 的 commit 會提醒', (t) => {
    const { dir, env, log } = setup(t, [{ 'a.txt': 'a\n' }, { 'used.txt': 'getUser\n' }]);
    withRemote(t, dir, {});
    write(dir, 'used.txt', 'missing\n');
    git(dir, 'commit', '-qam', 'broken');
    assert.match(go(dir, ['--dry-run'], env).stdout, /本機的 main 有 1 個 commit 還沒 push/);
    git(dir, 'push', '-q', 'origin', 'main');
    assert.doesNotMatch(go(dir, ['--dry-run'], env).stdout, /還沒 push/);
    // 第 2 項修好 main，但第 1 項的「驗證：」在合起來時失敗
    const heads = ['a.txt', 'used.txt'].map((f, i) => {
      git(dir, 'checkout', '-q', '-b', `agent/${i + 1}`, 'main');
      write(dir, f, 'getUser\n');
      git(dir, 'add', f);
      git(dir, 'commit', '-qm', 'task');
      return git(dir, 'rev-parse', 'HEAD').stdout.trim();
    });
    git(dir, 'checkout', '-q', 'main');
    process.env.CHECK_LOG = log;
    t.after(() => delete process.env.CHECK_LOG);
    const results = heads.map((head, i) => ({ type: 'task' as const, run: 'x', id: `${i + 1}`, n: i + 1, title: '', pending: [], status: 'branch' as const, branch: `agent/${i + 1}`, head }));
    const c = night.combine(dir, trust.readConfig(dir).config, results, [{ id: '1', verify: 'node -e "process.exit(1)"' }], 'x', null)!;
    assert.deepEqual([c.check, c.baseFails, c.command], ['fail', true, 'node check.mjs']);
    assert.match(c.output!, /used\.txt is broken/);
    assert.match(night.renderReport([{ type: 'overnight', run: 'x', at: '', event: 'start', unpushed: 2 }], 'x'), /有 2 個 commit 還沒 push/);
  });

  test('GitHub 用 merge queue、還在排隊的 PR 也合進來測', (t) => {
    const { dir, env } = setup(t, [RENAME, { 'used-profile.txt': 'getUser\n' }]);
    withRemote(t, dir, { mode: 'ladder', level: 3, forge: 'github', lowRiskPaths: ['defined.txt', 'used.txt'] });
    const tmp = makeEmptyDir(t);
    const gh = path.join(tmp, 'gh.mjs');
    // pr merge 成功只代表排進佇列：pr view 一直是 OPEN
    fs.writeFileSync(gh, `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const a = process.argv.slice(2);
const g = (...x) => execFileSync('git', x, { encoding: 'utf8' });
const f = (n) => ${JSON.stringify(tmp + path.sep)} + n;
const k = a.slice(0, 2).join(' ');
if (k === 'pr create') { const n = fs.existsSync(f(1)) ? 2 : 1; fs.writeFileSync(f(n), a[a.indexOf('--head') + 1]); console.log('https://github.com/o/r/pull/' + n); }
else if (k === 'pr view') console.log(JSON.stringify({ number: Number(a[2]), state: 'OPEN', headRefOid: g('rev-parse', fs.readFileSync(f(a[2]), 'utf8')).trim() }));
else if (k === 'pr diff') console.log(g('diff', '--name-only', 'main...' + fs.readFileSync(f(a[2]), 'utf8')));
else if (k !== 'pr checks' && k !== 'pr merge') process.exit(1);
`);
    const r = go(dir, [], { ...env, TRUST_GH_BIN: gh });
    assert.deepEqual(tasksOf(dir).map((x) => x.status), ['merged', 'pr'], r.out);
    assert.deepEqual([combinedOf(dir)?.included, combinedOf(dir)?.check, combinedOf(dir)?.culprit], [[1, 2], 'fail', 2], r.out);
  });

  test('全部都有衝突 → 寫沒有可以測的，不說沒設定檢查指令', () => {
    const out = night.renderReport([{ type: 'combined', run: 'x', at: '', included: [], conflicts: [{ n: 1, branch: 'agent/1', files: ['a.txt'] }], check: 'none' }], 'x');
    assert.match(out, /每個分支都有衝突/);
    assert.doesNotMatch(out, /沒有設定檢查指令/);
  });

  test('過了 --until：照樣合起來測一次，但不再找是哪一個；沒過審查的分支不合進來', (t) => {
    const { dir, env, log } = setup(t, [RENAME, { 'used-profile.txt': 'getUser\n' }, { 'c.txt': 'c\n' }]);
    go(dir, [], env);
    const { config } = trust.readConfig(dir);
    const tasks = tasksOf(dir).map((x) => (x.n === 3 ? { ...x, status: 'needs-review' as const } : x));
    process.env.CHECK_LOG = log;
    t.after(() => delete process.env.CHECK_LOG);
    const checks = () => fs.readFileSync(log, 'utf8').length;
    const before = checks();
    const c = night.combine(dir, config, tasks, [], 'late', new Date(0))!;
    assert.deepEqual([c.check, c.included, c.culprit, checks() - before], ['fail', [1, 2], undefined, 1]);
  });

  // GitLab 的 merge 只是設定 auto-merge：還沒進 main 就不能當作已經測過
  test('PR 也會合起來測；GitLab 設了 auto-merge 還沒進 main 的也要合進來，已經進去的不用', (t) => {
    for (const [state, included] of [['opened', [1, 2]], ['merged', [2]]] as const) {
      const { dir, env } = setup(t, [RENAME, { 'used-profile.txt': 'getUser\n' }]);
      withRemote(t, dir, { mode: 'ladder', level: 3, forge: 'gitlab', lowRiskPaths: ['defined.txt', 'used.txt'] });
      const tmp = makeEmptyDir(t);
      const glab = path.join(tmp, 'glab.mjs');
      fs.writeFileSync(glab, `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const a = process.argv.slice(2);
const g = (...x) => execFileSync('git', x, { encoding: 'utf8' });
const f = (n) => ${JSON.stringify(tmp + path.sep)} + n;
const k = a.slice(0, 2).join(' ');
if (k === 'mr create') { const n = fs.existsSync(f(1)) ? 2 : 1; fs.writeFileSync(f(n), a[a.indexOf('--source-branch') + 1]); console.log('https://gitlab.example/o/r/-/merge_requests/' + n); }
else if (k === 'mr view') console.log(JSON.stringify({ iid: Number(a[2]), state: fs.existsSync(f('armed' + a[2])) ? '${state}' : 'opened', sha: g('rev-parse', fs.readFileSync(f(a[2]), 'utf8')).trim() }));
else if (k === 'mr diff') console.log(g('diff', 'main...' + fs.readFileSync(f(a[2]), 'utf8')));
else if (k === 'mr merge') fs.writeFileSync(f('armed' + a[2]), '');
else process.exit(1);
`);
      const r = go(dir, [], { ...env, TRUST_GLAB_BIN: glab });
      assert.deepEqual(tasksOf(dir).map((x) => x.status), ['merged', 'pr'], r.out);
      assert.deepEqual(combinedOf(dir)?.included, included, r.out);
      if (state === 'opened') assert.deepEqual([combinedOf(dir)?.check, combinedOf(dir)?.culprit], ['fail', 2]);
    }
  });

  test('沒有任何檢查指令 → 講明只看了衝突，不說通過', (t) => {
    const { dir, env } = setup(t, [RENAME, { 'used-profile.txt': 'getUser\n' }], { check: '' });
    const r = go(dir, [], env);
    assert.equal(combinedOf(dir)!.check, 'none', r.out);
    assert.match(r.stdout, /合起來測[^\n]*只確認了有沒有衝突/);
  });
});

describe('guard hook：整夜執行時記下擋下的 one-way door', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('有 TRUST_OVERNIGHT_TASK 才記；一般使用不記', (t) => {
    const dir = makeEmptyDir(t);
    git(dir, 'init', '-q');
    const input = { tool_name: 'Bash', tool_input: { command: 'git push --force origin main' }, cwd: dir, permission_mode: 'default' };
    assert.ok(runHook(GUARD, input).json?.hookSpecificOutput);
    assert.equal(trust.readLedger(dir).length, 0);
    runHook(GUARD, input, { env: { TRUST_OVERNIGHT_TASK: '1-abc123' } });
    const [e] = trust.readLedger(dir) as BlockedEntry[];
    assert.deepEqual([e.type, e.task, e.command], ['blocked', '1-abc123', 'git push --force origin main']);
    assert.ok(e.reason);
    runHook(GUARD, { ...input, tool_input: { command: 'git status' } }, { env: { TRUST_OVERNIGHT_TASK: '1-abc123' } });
    assert.equal(trust.readLedger(dir).length, 1, '沒擋下的不記');
  });

  // 2026-11-30 真的整夜執行實測：commit 時 pre-commit 跑防護自我檢查，餵給 guard 的測試指令被記成 80 條「擋下」
  test('防護自我檢查（check-guardrails）在整夜執行的任務裡跑，不會記進 ledger', (t) => {
    const dir = makeSandbox(t);
    git(dir, 'init', '-q');
    const r = run(process.execPath, [path.join(dir, 'scripts', 'check-guardrails.mjs')], { cwd: dir, env: { ...process.env, TRUST_OVERNIGHT_TASK: '1-abc123' } });
    assert.equal(r.code, 0, r.out);
    assert.equal(trust.readLedger(dir).filter((e) => e.type === 'blocked').length, 0);
  });
});
