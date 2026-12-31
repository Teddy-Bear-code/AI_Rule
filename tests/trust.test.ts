// 信任階梯：scripts/trust.mjs、guard hook 的模式、commit 時的 weakened-checks、Stop hook 跑 checkCommand、git hooks 記錄證據
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { LedgerEntry, PrInfo, Target, TrustConfig, VerdictEntry } from '../src/template/scripts/trust.mts';
import { cleanEnv, git, gitAvailable, type HookOutput, makeEmptyDir, makeSandbox, read, run, runHook, sync, TEMPLATE, write } from './helpers.ts';

const trust: typeof import('../src/template/scripts/trust.mts') = await import(pathToFileURL(path.join(TEMPLATE, 'scripts', 'trust.mjs')).href);
const GUARD = path.join(TEMPLATE, '.claude', 'hooks', 'guard-dangerous-commands.mjs');
const REVIEW = path.join(TEMPLATE, '.claude', 'hooks', 'require-code-review.mjs');
const CONFIG = (over: Record<string, unknown> = {}): TrustConfig => ({ ...trust.DEFAULTS, lowRiskPaths: ['**/*.md', 'docs/**', '**/*.test.*'], ...over }) as TrustConfig;
/** ledger 的一筆：測試直接讀各種欄位 */
type Entry = LedgerEntry & Record<string, unknown>;

function repo(t: TestContext): string {
  const dir = makeSandbox(t);
  for (const args of [['init', '-q'], ['config', 'user.name', 'rule-test'], ['config', 'user.email', 'rule-test@example.invalid'], ['config', 'core.autocrlf', 'false']]) git(dir, ...args);
  return dir;
}
const cli = (dir: string, args: string[], env: NodeJS.ProcessEnv = {}) => run(process.execPath, [path.join(dir, 'scripts', 'trust.mjs'), ...args], { cwd: dir, env: cleanEnv(env) });
const setTrust = (dir: string, over: Record<string, unknown>) => write(dir, '.claude/trust.json', JSON.stringify({ ...JSON.parse(read(dir, '.claude/trust.json')), ...over }, null, 2));
const ledger = (dir: string): Entry[] => trust.readLedger(dir) as Entry[];

describe('trust.mjs：判斷邏輯', () => {
  test('glob：** 跨目錄、* 不跨目錄', () => {
    assert.ok(trust.globToRegExp('**/*.md').test('README.md'));
    assert.ok(trust.globToRegExp('**/*.md').test('docs/a/b.md'));
    assert.ok(trust.globToRegExp('docs/**').test('docs/a/b.ts'));
    assert.ok(!trust.globToRegExp('src/*.ts').test('src/a/b.ts'));
    assert.ok(trust.globToRegExp('**/migrations/**').test('backend/migrations/001.sql'));
  });

  test('一定要人審的檔案：相依套件、CI、防護設定、migration，加上專案的 protectedPaths', () => {
    const c = CONFIG({ protectedPaths: ['src/payment/**'] });
    // todos.md：整夜執行的任務清單，L3 自動合併一個「加任務」的 PR 等於讓 agent 替自己排工作
    for (const f of ['package.json', 'web/pnpm-lock.yaml', '.github/workflows/ci.yml', '.claude/trust.json', 'db/migrations/1.sql', 'src/payment/charge.ts', 'CLAUDE.md', 'scripts/overnight.mjs', 'todos.md']) {
      assert.deepEqual(trust.classifyFiles([f], c).protectedHits, [f], f);
    }
    assert.deepEqual(trust.classifyFiles(['src/a.ts'], c).protectedHits, []);
  });

  const PR: PrInfo = { number: 7, state: 'OPEN', headRefOid: 'abc1234def', files: ['docs/guide.md'] };
  const PASS = [{ type: 'verdict', pr: 7, head: 'abc1234def', result: 'PASS' }] as VerdictEntry[];

  test('L3：只改低風險檔案、有對目前 head 的 PASS → 可以 merge', () => {
    assert.deepEqual(trust.decideMerge(CONFIG({ mode: 'ladder', level: 3 }), PR, PASS), { ok: true, reasons: [] });
  });

  test('不能自動 merge 的情況都會列出原因', () => {
    const cases: [TrustConfig, PrInfo, VerdictEntry[], RegExp][] = [
      [CONFIG({ mode: 'ladder', level: 2 }), PR, PASS, /不允許自動 merge/],
      [CONFIG({ mode: 'strict' }), PR, PASS, /不允許自動 merge/],
      [CONFIG({ mode: 'ladder', level: 3 }), { ...PR, files: ['src/a.ts'] }, PASS, /不是低風險/],
      [CONFIG({ mode: 'ladder', level: 3 }), { ...PR, files: ['docs/a.md', 'package.json'] }, PASS, /一律要人審/],
      [CONFIG({ mode: 'ladder', level: 3 }), PR, [], /沒有獨立 reviewer/],
      [CONFIG({ mode: 'ladder', level: 3 }), PR, [{ ...PASS[0], head: 'old0000' }], /沒有獨立 reviewer/],
      [CONFIG({ mode: 'ladder', level: 3 }), PR, [...PASS, { ...PASS[0], result: 'FAIL' }], /沒有獨立 reviewer/],
      [CONFIG({ mode: 'auto', mainAutoDeploys: null }), { ...PR, files: ['src/a.ts'] }, PASS, /等於 deploy/],
      [CONFIG({ mode: 'auto', mainAutoDeploys: true }), { ...PR, files: ['src/a.ts'] }, PASS, /等於 deploy/],
      [CONFIG({ mode: 'ladder', level: 3 }), { ...PR, state: 'MERGED' }, PASS, /不是開啟狀態/],
    ];
    for (const [config, pr, verdicts, reason] of cases) {
      const d = trust.decideMerge(config, pr, verdicts);
      assert.equal(d.ok, false, JSON.stringify({ config: config.mode, pr }));
      assert.match(d.reasons.join('\n'), reason);
    }
  });

  test('全自動、main 不會自動部署 → 一般程式也可以 merge（還是要 PASS）', () => {
    assert.equal(trust.decideMerge(CONFIG({ mode: 'auto', mainAutoDeploys: false }), { ...PR, files: ['src/a.ts'] }, PASS).ok, true);
  });

  test('證據：只算最後一次切換之後、agent 做的 commit；revert 比對得到短 sha', () => {
    const l = [
      { type: 'commit', sha: 'aaaa1111', agent: 'claude' },
      { type: 'mode', mode: 'ladder', level: 1, at: '2026-11-29T00:00:00Z' },
      { type: 'commit', sha: 'bbbb2222', agent: 'claude' },
      { type: 'commit', sha: 'cccc3333', agent: null },
      { type: 'commit', sha: 'dddd4444', agent: 'cursor' },
      { type: 'check', ok: false, agent: 'claude' },
    ] as LedgerEntry[];
    const ev = trust.evidence(l, 'Revert "x"\n\nThis reverts commit dddd4444.\n');
    assert.equal(ev.agentCommits, 2);
    assert.deepEqual(ev.reverted, ['dddd4444']);
    assert.equal(ev.failedChecks, 1);
    assert.match(trust.suggestion(CONFIG({ mode: 'ladder', level: 2 }), ev)!, /降一級/);
    assert.match(trust.suggestion(CONFIG({ mode: 'ladder', level: 1 }), { ...ev, reverted: [], agentCommits: 10 })!, /可以考慮升級/);
    assert.match(trust.suggestion(CONFIG({ mode: 'ladder', level: 1 }), { ...ev, reverted: [], agentCommits: 3 })!, /還差 7 個/);
  });

  test('抽樣：只抽目前等級以來 agent 的 merge 與 commit、抽過的不再抽、merge 優先', () => {
    const l = [
      { type: 'commit', sha: 'aaaa1111', agent: 'claude' },
      { type: 'mode', mode: 'ladder', level: 3, at: '2026-11-29T00:00:00Z' },
      { type: 'commit', sha: 'bbbb2222', agent: 'claude' },
      { type: 'commit', sha: 'cccc3333', agent: null },
      { type: 'commit', sha: 'dddd4444', agent: 'cursor' },
      { type: 'merge', pr: 7, head: 'eeee5555' },
      { type: 'merge', pr: 7, head: 'eeee5555' },
      { type: 'merge', pr: 8, head: 'ffff6666' },
      { type: 'sample', ref: 'dddd444', result: 'OK', agent: null },
    ] as LedgerEntry[];
    const c = trust.sampleCandidates(l);
    assert.deepEqual(c.map((x) => x.ref), ['pr7', 'pr8', 'bbbb2222'], '切換前的、人做的、抽過的（短 sha 也認得）都不算；同一個 PR 只算一次');
    assert.deepEqual(trust.pickSamples(c, 2, () => 0).map((x) => x.ref).sort(), ['pr7', 'pr8'], 'merge 優先');
    assert.equal(trust.pickSamples(c, 5).length, 3);
    assert.deepEqual(trust.sampleCandidates([...l, { type: 'sample', ref: 'pr7', result: 'BAD', agent: null }] as LedgerEntry[]).map((x) => x.ref), ['pr8', 'bbbb2222']);
  });

  test('抽樣的證據：OK 只算人記的、BAD 誰記的都算；BAD 建議降級；L2 以上當天沒抽樣會提醒', () => {
    const base = [{ type: 'mode', mode: 'ladder', level: 2, at: '2026-11-29T00:00:00Z' }, { type: 'commit', sha: 'bbbb2222', agent: 'claude' }] as LedgerEntry[];
    const ok = trust.evidence([...base, { type: 'sample', ref: 'bbbb2222', result: 'OK', agent: null, at: '2026-11-30T01:00:00Z' }, { type: 'sample', ref: 'cccc3333', result: 'OK', agent: 'claude' }] as LedgerEntry[]);
    assert.equal(ok.samplesOk, 1, 'agent 自己記的 OK 不算');
    assert.equal(ok.lastSample, '2026-11-30T01:00:00Z');
    const bad = trust.evidence([...base, { type: 'sample', ref: 'bbbb2222', result: 'BAD', agent: 'claude', note: '按鈕沒反應' }] as LedgerEntry[]);
    assert.deepEqual(bad.samplesBad, ['bbbb2222']);
    assert.match(trust.suggestion(CONFIG({ mode: 'ladder', level: 2 }), bad)!, /抽樣.*降一級/);
    assert.equal(trust.suggestion(CONFIG({ mode: 'strict' }), bad), null, 'strict 沒有可以降的');
    const now = new Date('2026-11-30T12:00:00Z');
    assert.match(trust.sampleReminder(CONFIG({ mode: 'ladder', level: 2 }), trust.evidence(base), 1, now)!, /今天還沒抽樣/);
    assert.equal(trust.sampleReminder(CONFIG({ mode: 'ladder', level: 2 }), ok, 1, now), null, '24 小時內抽過');
    assert.equal(trust.sampleReminder(CONFIG({ mode: 'ladder', level: 1 }), trust.evidence(base), 1, now), null, 'L1 每個 commit 都經過使用者');
    assert.equal(trust.sampleReminder(CONFIG({ mode: 'auto' }), trust.evidence(base), 0, now), null, '沒有可以抽的');
  });

  test('agent 的判斷：Claude Code 帶 CLAUDECODE、Cursor 帶 CURSOR_AGENT', () => {
    assert.equal(trust.agentOf({ CLAUDECODE: '1' }), 'claude');
    assert.equal(trust.agentOf({ CURSOR_AGENT: '1' }), 'cursor');
    assert.equal(trust.agentOf({ GROK_AGENT: '1' }), 'cursor', 'Grok Build');
    assert.equal(trust.agentOf({ GROK_AGENT: 'my-custom-agent' }), null, '使用者設的預設 agent 名稱，不代表是 agent 在執行');
    assert.equal(trust.agentOf({}), null);
  });

  test('設定格式錯誤會被抓到', () => {
    assert.deepEqual(trust.validate({ mode: 'strict', level: 1, mainAutoDeploys: null, protectedPaths: [], checkCommand: '' }), []);
    for (const bad of [{ mode: 'yolo' }, { level: 4 }, { mainAutoDeploys: 'yes' }, { protectedPaths: 'src/**' }, { checkCommand: 1 }]) {
      assert.equal(trust.validate(bad).length, 1, JSON.stringify(bad));
    }
  });

  test('範本附的 trust.json 有效、預設是 strict', () => {
    const { config, problems } = trust.readConfig(TEMPLATE);
    assert.deepEqual(problems, []);
    assert.equal(config.mode, 'strict');
  });
});

describe('trust.mjs：指令', { skip: !gitAvailable() && '沒有 git' }, () => {
  test('沒有參數 → 顯示目前模式（預設 strict）', (t) => {
    const r = cli(repo(t), []);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /模式 \/ Mode：strict/);
  });

  test('切到 ladder（L1 不需要前置條件）→ 只改 mode / level，其他內容與排版不動，並記進 ledger', (t) => {
    const dir = repo(t);
    const before = read(dir, '.claude/trust.json');
    const r = cli(dir, ['ladder']);
    assert.equal(r.code, 0, r.out);
    const after = read(dir, '.claude/trust.json');
    assert.equal(after, before.replace('"mode": "strict"', '"mode": "ladder"'));
    assert.equal(ledger(dir).at(-1)!.type, 'mode');
  });

  test('升級沒有證據、前置條件不足 → 列出來並拒絕；加 --yes 才切換', (t) => {
    const dir = repo(t);
    cli(dir, ['ladder']);
    const r = cli(dir, ['up']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /❌ 證據/);
    assert.match(r.out, /❌ checkCommand/);
    assert.match(r.out, /--yes/);
    assert.equal(JSON.parse(read(dir, '.claude/trust.json')).level, 1);
    assert.equal(cli(dir, ['up', '--yes']).code, 0);
    assert.equal(JSON.parse(read(dir, '.claude/trust.json')).level, 2);
  });

  test('全自動要確認她的四個條件與 GitHub 設定；降級不用', (t) => {
    const dir = repo(t);
    const r = cli(dir, ['auto']);
    assert.equal(r.code, 1, r.out);
    for (const item of [/verify skill/, /CI 有 workflow/, /branch protection/, /mainAutoDeploys/, /自己做過一次/, /重複出現的錯誤/]) assert.match(r.out, item);
    assert.equal(cli(dir, ['auto', '--yes']).code, 0);
    assert.match(cli(dir, ['auto', '--yes']).out, /Shift\+Tab/);
    assert.equal(cli(dir, ['strict']).code, 0, '降回 strict 不需要確認');
  });

  test('前置條件：verify skill 填完（中英文的佔位都認得）、CI 有 workflow 才打勾', (t) => {
    const dir = repo(t);
    const verifyOk = () => trust.prerequisites(dir, CONFIG({ checkCommand: 'x' }), { mode: 'auto' } as Target, { run: () => true }).find((i) => /verify skill/.test(i.text))!.ok;
    assert.equal(verifyOk(), false, '範本附的是骨架');
    write(dir, '.claude/skills/verify-app/SKILL.md', '# Verify\n- Start: [FILL IN: e.g. pnpm dev]\n');
    assert.equal(verifyOk(), false, '英文版的佔位');
    write(dir, '.claude/skills/verify-app/SKILL.md', '# Verify\n- 啟動：pnpm dev\n');
    assert.equal(verifyOk(), true);
    const items = trust.prerequisites(dir, CONFIG({ checkCommand: 'x' }), { mode: 'auto' } as Target, { run: () => true });
    assert.equal(items.find((i) => /CI 有 workflow/.test(i.text))!.ok, true, '範本附了 .github/workflows/ci.yml');
    assert.equal(items.find((i) => /checkCommand/.test(i.text))!.ok, true);
    assert.equal(trust.prerequisites(dir, CONFIG(), { mode: 'ladder', level: 2 }, { run: () => true }).length, 2, 'L2 只要求 checkCommand 與 git hooks 已啟用');
  });

  test('up / down 的邊界', (t) => {
    const dir = repo(t);
    assert.match(cli(dir, ['up']).out, /只用在 ladder/);
    cli(dir, ['ladder']);
    assert.match(cli(dir, ['down']).out, /已經是 L1/);
  });

  test('check：checkCommand 失敗 → exit 1，記下失敗；trust.json 壞掉也擋', (t) => {
    const dir = repo(t);
    setTrust(dir, { checkCommand: 'node -e "process.exit(3)"' });
    const r = cli(dir, ['check'], { CLAUDECODE: '1' });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /checkCommand 失敗/);
    assert.deepEqual(ledger(dir).at(-1), { ...ledger(dir).at(-1)!, type: 'check', ok: false, agent: 'claude' });
    setTrust(dir, { checkCommand: 'node -e "0"' });
    assert.equal(cli(dir, ['check']).code, 0);
    write(dir, '.claude/trust.json', '{ "mode": "yolo" }');
    assert.equal(cli(dir, ['check']).code, 1);
  });

  test('check：checkCommand 沒設定 → strict / L1 通過但講明沒跑專案測試（CI 加 warning）；L2 以上與全自動擋下', (t) => {
    const dir = repo(t);
    write(dir, 'package.json', JSON.stringify({ scripts: { check: 'tsc && vitest run' } }));
    setTrust(dir, { mode: 'strict', checkCommand: '' });
    const strict = cli(dir, ['check'], { GITHUB_ACTIONS: '' });
    assert.equal(strict.code, 0, strict.out);
    assert.match(strict.out, /沒有跑專案自己的測試[\s\S]*建議 "npm run check"/);
    assert.doesNotMatch(strict.out, /::warning/);
    assert.match(cli(dir, ['check'], { GITHUB_ACTIONS: 'true' }).out, /^::warning title=checkCommand::/m);
    setTrust(dir, { mode: 'ladder', level: 1, checkCommand: '' });
    assert.equal(cli(dir, ['check']).code, 0);
    for (const mode of [{ mode: 'ladder', level: 2 }, { mode: 'auto' }]) {
      setTrust(dir, { ...mode, checkCommand: '' });
      const r = cli(dir, ['check']);
      assert.equal(r.code, 1, JSON.stringify(mode));
      assert.match(r.out, /checkCommand 沒有設定[\s\S]*由使用者決定/);
    }
  });

  // PR #41 第三輪審查：trust.json 的說明還寫「空字串 ＝ 不跑」，跟上面的行為不符
  test('trust.json 的說明：checkCommand 空字串的行為與 check 一致（L2 以上與全自動失敗、strict / L1 講明沒跑）', () => {
    const notes: Record<string, string> = {
      zh: JSON.parse(fs.readFileSync(path.join(TEMPLATE, '.claude', 'trust.json'), 'utf8'))['_說明'].find((n: string) => n.startsWith('checkCommand')),
      en: JSON.parse(fs.readFileSync(path.join(TEMPLATE, '..', 'i18n', 'en', '.claude', 'trust.json'), 'utf8'))._notes.find((n: string) => n.startsWith('checkCommand')),
    };
    assert.doesNotMatch(notes.zh, /＝ 不跑/);
    assert.match(notes.zh, /L2 以上與 auto 會讓 commit 與 CI 失敗[\s\S]*strict 與 L1 照常通過[\s\S]*沒有跑專案自己的測試/);
    assert.doesNotMatch(notes.en, /= don't run/);
    assert.match(notes.en, /L2 and above and auto make the commit and CI fail[\s\S]*strict and L1 still pass[\s\S]*tests did not run/);
  });

  test('check：相依還沒裝（有 package.json、沒有 node_modules）→ 嚴謹模式提醒並略過；L2 以上照樣擋', (t) => {
    const dir = repo(t);
    write(dir, 'package.json', '{ "name": "x", "private": true }');
    setTrust(dir, { checkCommand: 'npm run check' });
    const r = cli(dir, ['check']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /相依套件還沒裝/);
    assert.equal(ledger(dir).at(-1)!.skipped, 'dependencies');
    assert.equal(trust.evidence(ledger(dir)).failedChecks, 0, '略過不算檢查失敗');
    setTrust(dir, { mode: 'ladder', level: 2 });
    const strictish = cli(dir, ['check']);
    assert.equal(strictish.code, 1);
    assert.match(strictish.out, /不能略過/);
    fs.mkdirSync(path.join(dir, 'node_modules'));
    setTrust(dir, { mode: 'strict', checkCommand: 'npm --version' });
    assert.equal(cli(dir, ['check']).code, 0, '裝好之後就照常執行');
    assert.equal(trust.dependenciesMissing(dir, 'node scripts/x.mjs'), false, '不是套件管理工具的指令不判斷');
  });

  test('record-commit：記下 sha 與是不是 agent；被 revert 的 agent commit 會建議降級', (t) => {
    const dir = repo(t);
    cli(dir, ['ladder']);
    fs.writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-qm', 'feat: a');
    cli(dir, ['record-commit'], { CLAUDECODE: '1' });
    const sha = git(dir, 'rev-parse', 'HEAD').stdout.trim();
    assert.deepEqual([ledger(dir).at(-1)!.sha, ledger(dir).at(-1)!.agent], [sha, 'claude']);
    git(dir, 'revert', '--no-edit', 'HEAD');
    const r = cli(dir, []);
    assert.match(r.out, /被 revert 1 次/);
    assert.match(r.out, /降一級/);
  });

  test('verdict / merge：參數錯誤時說明用法；模式不允許時不呼叫 gh 也會拒絕', (t) => {
    const dir = repo(t);
    assert.match(cli(dir, ['verdict', 'x', 'OK']).out, /用法/);
    assert.match(cli(dir, ['merge']).out, /用法/);
    assert.match(cli(dir, ['nope']).out, /不認得的指令/);
  });

  test('sample / sampled：列出要抽查的 commit；記下結果，BAD 讓 status 建議降級；參數錯誤說明用法', (t) => {
    const dir = repo(t);
    assert.match(cli(dir, ['sample']).out, /沒有可以抽查的/);
    cli(dir, ['ladder']);
    fs.writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', 'a.txt');
    git(dir, 'commit', '-qm', 'feat: 加上 a');
    cli(dir, ['record-commit'], { CLAUDECODE: '1' });
    const sha = git(dir, 'rev-parse', 'HEAD').stdout.trim();
    const r = cli(dir, ['sample']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`${sha.slice(0, 7)} feat: 加上 a`));
    assert.match(r.out, /sampled/);
    assert.match(cli(dir, ['sampled', 'xyz', 'OK']).out, /用法/);
    assert.match(cli(dir, ['sampled', sha.slice(0, 7), 'MAYBE']).out, /用法/);
    const s = cli(dir, ['sampled', sha.slice(0, 7), 'BAD', '按鈕沒反應']);
    assert.equal(s.code, 0, s.out);
    assert.deepEqual([ledger(dir).at(-1)!.type, ledger(dir).at(-1)!.result, ledger(dir).at(-1)!.note, ledger(dir).at(-1)!.agent], ['sample', 'BAD', '按鈕沒反應', null]);
    assert.match(cli(dir, []).out, /抽樣.*降一級/);
    assert.match(cli(dir, ['sample']).out, /沒有可以抽查的/, '抽過的不再抽');
  });
});

describe('git hooks 沒啟用的提醒（SessionStart、trust.mjs）', { skip: !gitAvailable() && '沒有 git' }, () => {
  const START = path.join(TEMPLATE, '.claude', 'hooks', 'check-remote-on-start.mjs');
  const start = (dir: string): string => runHook(START, {}, { env: { CLAUDE_PROJECT_DIR: dir } }).json?.hookSpecificOutput?.additionalContext ?? '';

  test('裝了範本的 git hooks 卻沒設 core.hooksPath → session 開始時提醒；設了就不提醒', (t) => {
    const dir = repo(t);
    assert.equal(trust.gitHooksActive(dir), false);
    assert.match(start(dir), /git hooks 沒有啟用[\s\S]*git config core\.hooksPath scripts\/git-hooks/);
    assert.match(cli(dir, []).out, /git hooks 沒有啟用/);
    git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks');
    assert.equal(trust.gitHooksActive(dir), true);
    assert.equal(start(dir), '');
    assert.doesNotMatch(cli(dir, []).out, /git hooks 沒有啟用/);
  });

  test('用 husky 等工具、在別的 pre-commit 裡呼叫範本的檢查也算啟用；沒裝範本 git hooks 的專案不提醒', (t) => {
    const dir = repo(t);
    write(dir, '.husky/pre-commit', 'npx lint-staged\nnode scripts/check-staged-secrets.mjs || exit 1\n');
    git(dir, 'config', 'core.hooksPath', '.husky');
    assert.equal(trust.gitHooksActive(dir), true);
    // husky v9：core.hooksPath 是 .husky/_，裡面的 pre-commit 只是轉呼叫 .husky/pre-commit（PR #41 審查）
    write(dir, '.husky/_/pre-commit', '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
    git(dir, 'config', 'core.hooksPath', '.husky/_');
    assert.equal(trust.gitHooksActive(dir), true);
    write(dir, '.husky/pre-commit', 'npx lint-staged\n');
    assert.equal(trust.gitHooksActive(dir), false, '.husky/pre-commit 沒呼叫範本的檢查就不算');
    const bare = makeEmptyDir(t);
    git(bare, 'init', '-q');
    assert.equal(trust.gitHooksActive(bare), null);
  });
});

describe('checkCommand 沒填的提醒（SessionStart、trust.mjs）', { skip: !gitAvailable() && '沒有 git' }, () => {
  const START = path.join(TEMPLATE, '.claude', 'hooks', 'check-remote-on-start.mjs');
  const start = (dir: string): string => runHook(START, {}, { env: { CLAUDE_PROJECT_DIR: dir } }).json?.hookSpecificOutput?.additionalContext ?? '';
  const pkg = (dir: string, scripts: Record<string, string>) => write(dir, 'package.json', JSON.stringify({ name: 'x', scripts }));

  test('建議值：check:all / check 優先，否則串起 typecheck、lint、test；套件管理工具看 lockfile', (t) => {
    const dir = makeEmptyDir(t);
    assert.equal(trust.suggestCheckCommand(dir), null);
    pkg(dir, { dev: 'vite' });
    assert.equal(trust.suggestCheckCommand(dir), null);
    pkg(dir, { test: 'echo "Error: no test specified" && exit 1' }); // npm init 的佔位
    assert.equal(trust.suggestCheckCommand(dir), null);
    pkg(dir, { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'vitest run', dev: 'vite' });
    assert.equal(trust.suggestCheckCommand(dir), 'npm run typecheck && npm run lint && npm run test');
    pkg(dir, { check: 'x', 'check:all': 'y', test: 'z' });
    assert.equal(trust.suggestCheckCommand(dir), 'npm run check:all');
    write(dir, 'pnpm-lock.yaml', '');
    pkg(dir, { check: 'x' });
    assert.equal(trust.suggestCheckCommand(dir), 'pnpm run check');
  });

  test('沒填、有建議值 → session 開始時提醒並附建議值，trust.mjs 也列出；填了就不提醒', (t) => {
    const dir = repo(t);
    pkg(dir, { check: 'tsc --noEmit && vitest run' });
    assert.match(start(dir), /checkCommand 沒有設定[\s\S]*"npm run check"[\s\S]*由使用者決定/);
    // 直接顯示給使用者（只交給 AI 轉告不可靠）
    const out = runHook(START, {}, { env: { CLAUDE_PROJECT_DIR: dir } }).json as { systemMessage?: string } | null;
    assert.match(out?.systemMessage ?? '', /checkCommand 沒有設定[\s\S]*"npm run check"/);
    assert.match(cli(dir, []).out, /沒填，改完程式不會自動檢查；建議 npm run check/);
    setTrust(dir, { checkCommand: 'npm run check' });
    assert.doesNotMatch(start(dir), /checkCommand 沒有設定/);
  });

  test('找不到建議值（沒有 package.json）、沒裝範本 → 不提醒', (t) => {
    assert.doesNotMatch(start(repo(t)), /checkCommand 沒有設定/);
    const bare = makeEmptyDir(t);
    pkg(bare, { check: 'x' });
    assert.equal(trust.checkCommandHint(bare), null);
  });
});

describe('trust.mjs：GitHub / GitLab', { skip: !gitAvailable() && '沒有 git' }, () => {
  // 假的 gh / glab：依前兩個參數回傳預先準備的輸出，並記下收到的參數；沒準備的回 404
  // 輸出是陣列時依序回傳（最後一個重複）；{ exit, stderr } 模擬失敗
  const fake = (t: TestContext, responses: Record<string, unknown>) => {
    const dir = makeEmptyDir(t);
    const bin = path.join(dir, 'fake-forge.mjs');
    fs.writeFileSync(path.join(dir, 'responses.json'), JSON.stringify(responses));
    const file = (n: string) => JSON.stringify(path.join(dir, n));
    fs.writeFileSync(bin, `import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${file('log.jsonl')}, JSON.stringify(args) + '\\n');
const key = args.slice(0, 2).join(' ');
let r = JSON.parse(fs.readFileSync(${file('responses.json')}, 'utf8'))[key];
if (Array.isArray(r)) {
  const counts = fs.existsSync(${file('counts.json')}) ? JSON.parse(fs.readFileSync(${file('counts.json')}, 'utf8')) : {};
  const n = counts[key] ?? 0;
  counts[key] = n + 1;
  fs.writeFileSync(${file('counts.json')}, JSON.stringify(counts));
  r = r[Math.min(n, r.length - 1)];
}
if (r === undefined) { console.error('HTTP 404 Not Found'); process.exit(1); }
if (typeof r === 'object') { console.error(r.stderr ?? ''); process.exit(r.exit ?? 1); }
process.stdout.write(r);
`);
    const log = () => (fs.existsSync(path.join(dir, 'log.jsonl')) ? fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l): string[] => JSON.parse(l)) : []);
    return { bin, log };
  };
  const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const DIFF = (...files: string[]) => files.map((f) => `diff --git a/${f} b/${f}\nindex 1..2 100644\n--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-a\n+b\n`).join('');
  const gitlabRepo = (t: TestContext, over: Record<string, unknown> = {}) => {
    const dir = repo(t);
    setTrust(dir, { mode: 'ladder', level: 3, forge: 'gitlab', ...over });
    return dir;
  };

  test('平台判斷：trust.json 指定優先；github.com → GitHub；網址有 gitlab 或有 .gitlab-ci.yml → GitLab', (t) => {
    const dir = repo(t);
    assert.equal(trust.detectForge(dir, { forge: 'gitlab' }), 'gitlab');
    git(dir, 'remote', 'add', 'origin', 'git@github.com:o/r.git');
    assert.equal(trust.detectForge(dir, { forge: 'auto' }), 'github');
    git(dir, 'remote', 'set-url', 'origin', 'git@gitlab.com:o/r.git');
    assert.equal(trust.detectForge(dir, { forge: 'auto' }), 'gitlab');
    git(dir, 'remote', 'set-url', 'origin', 'git@192.0.2.10:team/app.git');
    write(dir, '.gitlab-ci.yml', 'stages: [test]\n');
    assert.equal(trust.detectForge(dir, { forge: 'auto' }), 'gitlab', '公司自架、網址沒有 gitlab 字樣');
  });

  test('改到的檔案從 diff 解析：含刪除與改名前後的路徑', () => {
    const diff = `${DIFF('docs/a.md')}diff --git a/old/name.ts b/new/name.ts\nsimilarity index 90%\ndiff --git a/gone.md b/gone.md\ndeleted file mode 100644\n`;
    assert.deepEqual(trust.filesFromDiff(diff).sort(), ['docs/a.md', 'gone.md', 'new/name.ts', 'old/name.ts']);
  });

  test('GitLab：低風險、有對目前 head 的 PASS → glab mr merge --auto-merge 並鎖定 --sha', (t) => {
    const dir = gitlabRepo(t);
    const f = fake(t, { 'mr view': JSON.stringify({ iid: 7, state: 'opened', sha: HEAD }), 'mr diff': DIFF('docs/guide.md'), 'mr merge': '' });
    const env = { TRUST_GLAB_BIN: f.bin };
    assert.equal(cli(dir, ['verdict', '7', 'PASS'], env).code, 0);
    assert.equal(ledger(dir).at(-1)!.head, HEAD, 'verdict 的 head 從 glab mr view 取得');
    const r = cli(dir, ['merge', '7'], env);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(f.log().at(-1), ['mr', 'merge', '7', '--auto-merge', '--squash', '--sha', HEAD, '--yes']);
  });

  test('GitLab：改到一律要人審的檔案、MR 有新的 commit → 不呼叫 merge，列出原因', (t) => {
    const dir = gitlabRepo(t);
    const f = fake(t, { 'mr view': JSON.stringify({ iid: 7, state: 'opened', sha: HEAD }), 'mr diff': DIFF('docs/a.md', '.gitlab-ci.yml'), 'mr merge': '' });
    const env = { TRUST_GLAB_BIN: f.bin };
    cli(dir, ['verdict', '7', 'PASS'], env);
    const r = cli(dir, ['merge', '7'], env);
    assert.equal(r.code, 1);
    assert.match(r.out, /一律要人審[\s\S]*\.gitlab-ci\.yml/);
    cli(dir, ['verdict', '7', 'PASS', '--head', 'old0000'], env);
    write(path.dirname(f.bin), 'responses.json', JSON.stringify({ 'mr view': JSON.stringify({ iid: 7, state: 'opened', sha: HEAD }), 'mr diff': DIFF('docs/a.md') }));
    assert.match(cli(dir, ['merge', '7'], env).out, /沒有獨立 reviewer 對目前 head/);
    assert.ok(!f.log().some((a) => a[1] === 'merge'), 'merge 不應該被呼叫');
  });

  test('GitHub：檔案清單用 gh pr diff --name-only（不受 API 筆數上限影響）；等 required checks 通過再直接 merge，鎖定 --match-head-commit', (t) => {
    const dir = repo(t);
    setTrust(dir, { mode: 'ladder', level: 3, forge: 'github' });
    const f = fake(t, { 'pr view': JSON.stringify({ number: 3, state: 'OPEN', headRefOid: HEAD }), 'pr diff': 'docs/a.md\ntests/x.test.ts\n', 'pr checks': '', 'pr merge': '' });
    const env = { TRUST_GH_BIN: f.bin };
    cli(dir, ['verdict', '3', 'PASS'], env);
    const r = cli(dir, ['merge', '3'], env);
    assert.equal(r.code, 0, r.out);
    const log = f.log();
    assert.deepEqual(log.find((a) => a[1] === 'checks'), ['pr', 'checks', '3', '--required', '--watch', '--fail-fast']);
    assert.deepEqual(log.at(-1), ['pr', 'merge', '3', '--squash', '--match-head-commit', HEAD]);
    assert.ok(!log.some((a) => a.includes('--auto')), '不用 auto-merge');
  });

  // 2026-11-30 在真的 GitHub 實測：auto-merge 設好之後才 push 的 commit（reviewer 沒看過）也被合併進 main
  test('GitHub：checks 沒通過、或等 checks 的時候 PR 有新的 commit → 不 merge', (t) => {
    const dir = repo(t);
    setTrust(dir, { mode: 'ladder', level: 3, forge: 'github' });
    const view = (head: string) => JSON.stringify({ number: 3, state: 'OPEN', headRefOid: head });
    const failed = fake(t, { 'pr view': view(HEAD), 'pr diff': 'docs/a.md\n', 'pr checks': { exit: 1, stderr: 'checks\tfail' }, 'pr merge': '' });
    cli(dir, ['verdict', '3', 'PASS', '--head', HEAD], { TRUST_GH_BIN: failed.bin });
    const r1 = cli(dir, ['merge', '3'], { TRUST_GH_BIN: failed.bin });
    assert.equal(r1.code, 1);
    assert.match(r1.out, /required checks 沒有通過/);
    assert.ok(!failed.log().some((a) => a[1] === 'merge'), 'checks 失敗不應該 merge');
    // 2026-11-30 實測：PR 剛開時 GitHub 還沒登記 checks，gh pr checks --watch 直接結束 → 要等 checks 出現
    const late = fake(t, { 'pr view': view(HEAD), 'pr diff': 'docs/a.md\n', 'pr checks': [{ exit: 1, stderr: "no checks reported on the 'docs/a' branch" }, ''], 'pr merge': '' });
    const r3 = cli(dir, ['merge', '3'], { TRUST_GH_BIN: late.bin, TRUST_POLL_MS: '10' });
    assert.equal(r3.code, 0, r3.out);
    assert.equal(late.log().filter((a) => a[1] === 'checks').length, 2, '等 checks 出現後再看一次');
    const none = fake(t, { 'pr view': view(HEAD), 'pr diff': 'docs/a.md\n', 'pr checks': { exit: 1, stderr: 'no required checks reported' }, 'pr merge': '' });
    assert.match(cli(dir, ['merge', '3'], { TRUST_GH_BIN: none.bin, TRUST_POLL_MS: '1' }).out, /required checks 沒有通過/, '一直沒有 checks（main 沒設 required checks）');
    assert.ok(!none.log().some((a) => a[1] === 'merge'));
    const moved = fake(t, { 'pr view': [view(HEAD), view('b'.repeat(40))], 'pr diff': 'docs/a.md\n', 'pr checks': '', 'pr merge': '' });
    const r2 = cli(dir, ['merge', '3'], { TRUST_GH_BIN: moved.bin });
    assert.equal(r2.code, 1);
    assert.match(r2.out, /有新的 commit/);
    assert.ok(!moved.log().some((a) => a[1] === 'merge'), 'head 變了不應該 merge');
  });

  test('判斷不出平台 → 請使用者在 trust.json 設 forge；找不到 glab → 說明要安裝', (t) => {
    const dir = repo(t);
    fs.rmSync(path.join(dir, '.github'), { recursive: true, force: true });
    setTrust(dir, { mode: 'ladder', level: 3 });
    assert.match(cli(dir, ['merge', '3']).out, /判斷不出是 GitHub 還是 GitLab/);
    setTrust(dir, { forge: 'gitlab' });
    assert.match(cli(dir, ['merge', '3'], { PATH: '' }).out, /找不到 glab/);
  });

  test('GitLab 前置條件：.gitlab-ci.yml 有 include 範本的檢查、main 受保護且 Pipelines must succeed', (t) => {
    const dir = gitlabRepo(t);
    const item = (re: RegExp) => trust.prerequisites(dir, CONFIG({ forge: 'gitlab', checkCommand: 'x' }), { mode: 'auto' } as Target, { run: () => true }).find((i) => re.test(i.text))!.ok;
    process.env.TRUST_GLAB_BIN = fake(t, { 'api projects/:id': JSON.stringify({ default_branch: 'main', only_allow_merge_if_pipeline_succeeds: true }), 'api projects/:id/protected_branches/main': '{}' }).bin;
    t.after(() => delete process.env.TRUST_GLAB_BIN);
    assert.equal(item(/CI 跑範本的檢查/), false, '還沒 include');
    write(dir, '.gitlab-ci.yml', 'include:\n  - local: .gitlab/ci/trust-checks.yml\n');
    assert.equal(item(/CI 跑範本的檢查/), true);
    assert.equal(item(/protected branch/), true);
    process.env.TRUST_GLAB_BIN = fake(t, { 'api projects/:id': JSON.stringify({ default_branch: 'main', only_allow_merge_if_pipeline_succeeds: true }) }).bin;
    assert.equal(item(/protected branch/), false, 'main 沒有保護（404）');
  });

  // 2026-11-30 在真的 GitHub 實測：沒要求 CI、admin 可以繞過的保護原本也打勾（只檢查「有沒有 protection」）
  test('GitHub 前置條件：branch protection 要真的擋得住（CI 必須通過、admin 不能繞過、有 CODEOWNERS 就要 Code Owners 審）', (t) => {
    const dir = repo(t);
    const item = () => trust.prerequisites(dir, CONFIG({ forge: 'github', checkCommand: 'x' }), { mode: 'ladder', level: 3 }, { run: () => true }).find((i) => /branch protection/.test(i.text))!;
    const P = 'api repos/o/r/branches/main/protection';
    const strong = { required_status_checks: { strict: true, contexts: ['checks'], checks: [{ context: 'checks' }] }, enforce_admins: { enabled: true }, required_pull_request_reviews: { require_code_owner_reviews: true } };
    const set = (responses: Record<string, unknown>) => (process.env.TRUST_GH_BIN = fake(t, { 'repo view': JSON.stringify({ nameWithOwner: 'o/r', defaultBranchRef: { name: 'main' } }), ...responses }).bin);
    t.after(() => delete process.env.TRUST_GH_BIN);
    set({ [P]: JSON.stringify(strong) });
    assert.equal(item().ok, true);
    set({ [P]: JSON.stringify({ required_status_checks: null, enforce_admins: { enabled: false }, required_pull_request_reviews: null }) });
    assert.equal(item().ok, false, '實測的弱保護');
    assert.match(item().text, /缺.*必須通過的 status check.*admin.*Code Owners/);
    set({ [P]: JSON.stringify({ ...strong, required_status_checks: { strict: true, contexts: [], checks: [] } }) });
    assert.equal(item().ok, false, 'required status checks 開了但沒選 job');
    set({ [P]: JSON.stringify({ ...strong, enforce_admins: { enabled: false } }) });
    assert.match(item().text, /缺.*admin/);
    fs.rmSync(path.join(dir, '.github', 'CODEOWNERS'));
    set({ [P]: JSON.stringify({ ...strong, required_pull_request_reviews: null }) });
    assert.equal(item().ok, true, '沒有 CODEOWNERS 就不要求 Code Owners 審');
    set({});
    assert.equal(item().ok, false, '沒有保護（404）');
    // 2026-12-31 重現：沒要求「分支要最新」時，兩個各自通過的 PR 都合進去，main 壞掉
    for (const strict of [false, undefined]) {
      set({ [P]: JSON.stringify({ ...strong, required_status_checks: { ...strong.required_status_checks, strict } }) });
      assert.equal(item().ok, false, `strict: ${strict}`);
      assert.match(item().text, /缺：[^；]*up to date before merging/);
    }
    const RULES = 'api repos/o/r/rules/branches/main';
    set({ [RULES]: JSON.stringify([{ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false } }]) });
    assert.equal(item().ok, false, 'Rulesets 沒要求分支要最新');
    assert.match(item().text, /缺：[^；]*up to date before merging/);
    set({ [RULES]: JSON.stringify([{ type: 'required_status_checks' }]) });
    assert.equal(item().ok, null, 'Rulesets 沒回這個值：不猜，請使用者確認');
    assert.match(item().text, /也請確認[^；]*up to date before merging/);
    set({ [RULES]: JSON.stringify([{ type: 'merge_queue' }, { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false } }]) });
    assert.equal(item().ok, null, 'merge queue 會測合併後的結果，不用再要求分支最新');
    set({ [P]: JSON.stringify({ ...strong, required_status_checks: { ...strong.required_status_checks, strict: false } }), [RULES]: JSON.stringify([{ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true } }]) });
    assert.equal(item().ok, true, '傳統的保護沒要求、Rulesets 有要求');
    set({ [RULES]: JSON.stringify([{ type: 'pull_request' }, { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true } }]) });
    assert.equal(item().ok, null, '只用 Rulesets：查不到能不能繞過，請使用者確認');
  });
});

describe('guard hook：信任模式', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-guard-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  const file = (mode: string, level = 1) => {
    const f = path.join(tmp, `${mode}-${level}.json`);
    fs.writeFileSync(f, JSON.stringify({ mode, level }));
    return f;
  };
  const decide = (mode: string, level: number, tool: string, tool_input: Record<string, unknown>, { cursor = false, cwd }: { cursor?: boolean; cwd?: string } = {}): NonNullable<HookOutput['hookSpecificOutput']> =>
    runHook(GUARD, { tool_name: cursor && tool === 'Bash' ? 'Shell' : tool, tool_input, cwd, ...(cursor ? { cursor_version: 'test' } : { permission_mode: 'default' }) }, { env: { TRUST_CONFIG: file(mode, level) } }).json?.hookSpecificOutput ?? { permissionDecision: 'allow' };
  const sh = (mode: string, level: number, command: string, opts?: { cursor?: boolean; cwd?: string }) => decide(mode, level, 'Bash', { command }, opts).permissionDecision;

  test('strict（預設）：與以前相同，commit、push、開 PR 都問', () => {
    for (const c of ['git commit -m x', 'git push origin feat/x', 'gh pr create --fill']) assert.equal(sh('strict', 1, c), 'ask', c);
  });

  test('L2 以上與全自動：一般的 commit、push 到非 main 分支、開 PR 不問', () => {
    for (const [mode, level] of [['ladder', 2], ['ladder', 3], ['auto', 1]] as [string, number][]) {
      for (const c of ['git commit -m "feat: x"', 'git push origin feat/x', 'git push -u origin HEAD:feat/x', 'gh pr create --fill', 'glab mr create --fill']) assert.equal(sh(mode, level, c), 'allow', `${mode} ${level}: ${c}`);
    }
    assert.equal(sh('ladder', 1, 'git commit -m x'), 'ask', 'L1 還是要問');
  });

  test('全自動也不放寬 one-way door：Claude Code 詢問、Cursor 擋下', () => {
    const ONE_WAY = [
      'git push origin main', 'git push origin HEAD:master', 'git push origin "main"', "git push origin 'HEAD:main'", 'git push origin feat/x main', 'git push origin refs/heads/main',
      'cd ../other && git push', 'cd ../other; git push origin HEAD', 'Set-Location ..\\other; git push', 'git -C ../other push', 'git push --force origin feat/x', 'git push origin feat/x --force-with-lease', 'git push --tags', 'git push origin +feat/x', 'git push --no-verify origin feat/x',
      'git push --no-verif origin feat/x', 'git push --force-w origin feat/x', 'git push --del origin feat/x', 'git push --mirr', 'git push --tag', 'git push --pru origin', 'git push --al', 'git push --branches', 'git push origin --branches', 'git push --bran origin',
      'gh pr merge 3 --squash', 'gh pr comment 3 -b ok', 'gh issue create -t x', 'curl -X POST https://hooks.slack.com/services/x -d hi',
      'node scripts/trust.mjs auto', 'node scripts/trust.mjs up --yes', 'npm install lodash', 'rm -rf dist', 'git reset --hard', 'git commit --no-verify -m x',
      'glab mr merge 3', 'glab mr approve 3', 'gh pr review 3 --approve', 'glab mr note 3 -m ok', 'glab issue create -t x', 'glab api -X POST projects/1/issues',
    ];
    for (const c of ONE_WAY) {
      assert.equal(sh('auto', 1, c), 'ask', `Claude Code: ${c}`);
      assert.equal(sh('auto', 1, c, { cursor: true }), 'deny', `Cursor: ${c}`);
    }
  });

  test('同一行混著放寬的與 one-way door → 取最嚴格的（Cursor 擋下）', () => {
    assert.equal(sh('strict', 1, 'git commit -m x && git push --force', { cursor: true }), 'deny');
    assert.equal(sh('auto', 1, 'git commit -m x && git push origin main'), 'ask');
  });

  test('沒寫目的地的 git push 看目前分支：main 上要問、feature 分支不問', { skip: !gitAvailable() && '沒有 git' }, (t) => {
    const dir = makeEmptyDir(t);
    for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@example.invalid'], ['commit', '-q', '--allow-empty', '-m', 'init']]) git(dir, ...args);
    assert.equal(sh('auto', 1, 'git push', { cwd: dir }), 'ask');
    git(dir, 'checkout', '-q', '-b', 'feat/y');
    assert.equal(sh('auto', 1, 'git push', { cwd: dir }), 'allow');
    assert.equal(sh('auto', 1, 'git push origin', { cwd: dir }), 'allow');
  });

  test('同一行有好幾段：每個 push 都看、切換分支之後才 push 的看切換後的分支', { skip: !gitAvailable() && '沒有 git' }, (t) => {
    const dir = repo(t);
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
    git(dir, 'branch', '-M', 'main');
    git(dir, 'checkout', '-q', '-b', 'feat/x');
    const TRAILER = 'Reported-by: Someone <noreply@example.invalid>';
    const main = [
      'git checkout -t origin/main && git push', 'git checkout main \\\n  && git merge feat/x \\\n  && git push', 'git push origin feat/x && git push \\\n origin main', 'git checkout main # switch\ngit merge feat/x\ngit push',
      'git push origin feat/x && git commit -m "fix #12" && git push origin main', 'git push origin feat/x && git checkout main && git merge feat/x -m "Merge PR #12" && git push', 'git commit -m "fix #12" && git push origin main\ngit push origin feat/x',
      'git checkout main && git merge feat/x && git checkout package-lock.json && git push', 'git switch main && git checkout README.md && git push origin HEAD', 'git checkout main && git branch -m a b && git push',
      'git checkout main\ngit merge feat/x\ngit checkout --theirs package-lock.json\ngit add package-lock.json\ngit commit --no-edit\ngit push',
      'bash -lc "git push origin main" && git push origin feat/x', "echo it\\'s; git push origin main; echo 'a'; git push origin feat/x",
      'git commit -m "fix: a; b" --no-verify', 'git commit -m "修正登入&登出" --no-verify', "git commit -m 'fix;typo' -n", `git commit -m "$(cat <<'EOF'\nfeat: x\n\nbody\nEOF\n)" --no-verify`, 'cmd /c "git checkout main && git push"', 'cmd /s /c "git checkout main && git push"', 'powershell -ExecutionPolicy Bypass -Command "git checkout main; git merge feat/x; git push"', 'bash -euo pipefail -c "git checkout main && git push"', "bash <<'EOF'\ngit checkout main\ngit push\nEOF", 'ssh host "git checkout main && git push"', 'echo "git checkout main && git push" | bash',
      'git checkout main && git checkout HEAD && git push', 'pwsh -NoProfile -Command "git push origin main"; git push origin feat/x', 'git push origin ${B}:main', 'git push origin "$(git rev-parse HEAD):main"', 'git push origin HEAD^{}:main', 'git push origin feat/x && git push origin ${B}:main', `bash -c "git push origin 'main'"`, `git push origin feat/x && bash -c "git push origin 'main'"`,
      'git push origin "main"', 'bash -c "git push origin main" && git push origin feat/x', "git commit -F - <<'EOF' && git push origin main\nit's #1\nEOF\ngit push origin feat/x", '{ git checkout main; git push; }',
      `git commit -m "x\n\n${TRAILER}"\ngit checkout main\ngit merge feat/x\ngit push`, `git push origin feat/x\ngit commit -m "x\n\n${TRAILER}"\ngit push origin main`, 'HUSKY=0 git checkout main && git push', 'if git checkout main; then git push; fi', 'git branch -M main && git push -u origin HEAD', 'git checkout main && git push origin 2>&1',
      'git push origin feat/x && git push origin main', 'git checkout main && git merge feat/x && git push', 'git switch main && git pull && git push', 'git checkout main\ngit merge feat/x\ngit push',
      'git checkout main && git push origin HEAD', 'git rebase feat/x main && git push', 'git push origin feat/x:heads/main', 'git switch - && git push', 'git push origin feat/x; git push origin HEAD:main',
    ];
    const feature = [
      'git push', 'git add -A && git commit -m "x" && git push', `git add -A\ngit commit -m "x\n\n${TRAILER}"\ngit push`, 'git branch -m old new && git push', 'git commit -m "fix #12" && git push', 'git add -A && git commit -m "Fix #12: login; update docs" && git push -u origin feat/x && gh pr create --fill',
      `git commit -m "$(cat <<'EOF'\nfix: "a" #12 git checkout main\n\nit's done\nEOF\n)" && git push`, 'git push # 推到 main', 'git commit -m "docs: explain git push"', 'gh pr create --title x --body "after git push run it"', 'grep -rn "git push" docs', 'git checkout main && git pull && git checkout -qb feat/y && git push -u origin HEAD', 'git push origin ${B}:feat/x', 'git push origin "$(git rev-parse HEAD):refs/heads/feat/x"', 'git checkout main && git pull && git switch -c "feat/y" && git push -u origin HEAD', 'git checkout main && git pull && git checkout feat/x && git merge main && git push', 'git fetch origin && git merge origin/main && git push', 'git switch -c feat/y && git push -u origin HEAD', 'git checkout -b feat/y main && git push -u origin feat/y',
      'git checkout main && git pull && git checkout -b feat/y && git push -u origin HEAD', 'git checkout main -- a.txt && git push', 'git checkout main package-lock.json && git commit -m x && git push', 'git checkout main && git pull && git checkout - && git merge main && git push', 'git checkout main && git push origin feat/x', 'git push origin feat/x 2>&1 | tail -3', 'git push origin feat/x && gh pr create --fill',
    ];
    for (const [mode, level] of [['ladder', 2], ['auto', 1]] as [string, number][]) {
      for (const c of main) {
        assert.equal(sh(mode, level, c, { cwd: dir }), 'ask', `${mode}：${c}`);
        assert.equal(sh(mode, level, c, { cwd: dir, cursor: true }), 'deny', `${mode} Cursor：${c}`);
      }
      for (const c of feature) assert.equal(sh(mode, level, c, { cwd: dir }), 'allow', `${mode}：${c}`);
    }
    const started = Date.now();
    assert.equal(sh('auto', 1, `${Array.from({ length: 1000 }, (_, i) => `git checkout f${i}`).join(';')};git push origin main`, { cwd: dir }), 'ask');
    assert.ok(Date.now() - started < 3000, '很長的指令也要在 hook 逾時前判斷完');
    // 從 main 開始：還原檔案不是換分支、換走可能失敗、重導向不是目的地
    git(dir, 'checkout', '-q', 'main');
    for (const c of [
      'git checkout package-lock.json && git pull && git push', 'git checkout --theirs package-lock.json && git add -A && git commit -m x && git push', 'git checkout HEAD~1 a.txt && git commit -m x && git push',
      'git checkout feat/x a.txt && git commit -am x && git push', 'git checkout feat/x || git push', 'git checkout feat/x; git push', 'git push origin 2>&1', 'git push origin 2>&1 | tail -3', 'git push > /tmp/log 2>&1', 'git push -o ci.skip origin', 'git push origin @', 'git commit -m "fix #12" && git push\ngit push origin feat/x', 'git push # origin feat/x',
      'git checkout feat/x && npm test; git push', 'git diff --quiet || git checkout feat/x && git push', 'git branch -m feat/base feat/new && git push',
    ]) assert.equal(sh('ladder', 2, c, { cwd: dir }), 'ask', `在 main：${c}`);
    for (const c of ['git switch -c feat/z && git push -u origin feat/z 2>&1 | tail -3', 'git push origin feat/x 2>&1']) assert.equal(sh('ladder', 2, c, { cwd: dir }), 'allow', `在 main：${c}`);
  });

  test('查狀態、記錄 reviewer 結果、merge（由 trust.mjs 自己判斷）不用問；切換模式要問', () => {
    for (const c of ['node scripts/trust.mjs', 'node scripts/trust.mjs status', 'node scripts/trust.mjs verdict 3 PASS', 'node scripts/trust.mjs merge 3']) assert.equal(sh('strict', 1, c), 'allow', c);
    for (const c of ['node scripts/trust.mjs ladder', 'node scripts/trust.mjs strict', 'node scripts/trust.mjs down']) assert.equal(sh('strict', 1, c), 'ask', c);
  });

  test('Cursor：嚴謹模式只放行一般的 commit（CLI 2026.12.23 起會拒絕「詢問」）；夾帶其他操作照舊；L1 沒放寬的擋下', () => {
    for (const c of ['git commit -m x', 'git add a.ts && git commit --trailer "Co-authored-by: Grok Build <cursoragent@cursor.com>" -m "feat: x"']) assert.equal(sh('strict', 1, c, { cursor: true }), 'allow', c);
    for (const c of ['git commit --no-verify -m x', 'git commit --amend --no-edit', 'git -c core.hooksPath=/dev/null commit -m x', 'git commit -m x && git push --force', 'git commit -m x && rm -rf src']) assert.equal(sh('strict', 1, c, { cursor: true }), 'deny', c);
    for (const c of ['git push origin feat/x', 'git push origin main', 'gh pr create --fill', 'git commit -m x && git push origin feat/x']) assert.equal(sh('strict', 1, c, { cursor: true }), 'ask', c);
    assert.equal(sh('strict', 1, 'git commit -m x'), 'ask', 'Claude Code 不變');
    assert.equal(sh('ladder', 1, 'git commit -m x', { cursor: true }), 'deny');
    assert.match(decide('ladder', 1, 'Bash', { command: 'git commit -m x' }, { cursor: true }).permissionDecisionReason!, /等你決定/);
  });

  test('Cursor 的寫檔工具不能改防護機制與信任模式；一般檔案照常', () => {
    for (const f of ['/p/.claude/trust.json', 'C:\\p\\.claude\\hooks\\guard-dangerous-commands.mjs', '/p/.claude/settings.json', '/p/scripts/trust.mjs', '/p/scripts/overnight.mjs', '/p/scripts/git-hooks/pre-commit']) {
      assert.equal(decide('auto', 1, 'Write', { file_path: f }, { cursor: true }).permissionDecision, 'deny', f);
    }
    assert.equal(decide('auto', 1, 'Write', { file_path: '/p/src/a.ts' }, { cursor: true }).permissionDecision, 'allow');
    assert.equal(decide('auto', 1, 'Edit', { file_path: '/p/.claude/trust.json' }).permissionDecision, 'allow', 'Claude Code 由 settings.json 的 Edit ask 負責');
  });

  test('MCP：對外發訊息要問；讀取不問；開 PR 跟 gh pr create 一樣在 L2 放寬', () => {
    for (const tool of ['mcp__slack__slack_post_message', 'mcp__github__add_issue_comment', 'mcp__github__create_issue', 'mcp__gmail__send_email', 'mcp__linear__create_comment']) {
      assert.equal(decide('auto', 1, tool, { text: 'hi' }).permissionDecision, 'ask', tool);
    }
    for (const tool of ['mcp__github__get_issue', 'mcp__slack__slack_get_messages', 'mcp__github__list_comments', 'mcp__db__query']) {
      assert.equal(decide('auto', 1, tool, { q: 'x' }).permissionDecision, 'allow', tool);
    }
    assert.equal(decide('strict', 1, 'mcp__github__create_pull_request', { title: 't' }).permissionDecision, 'ask');
    assert.equal(decide('ladder', 2, 'mcp__github__create_pull_request', { title: 't' }).permissionDecision, 'allow');
    assert.equal(decide('ladder', 2, 'mcp__gitlab__create_merge_request', { title: 't' }).permissionDecision, 'allow');
    // merge、核准、留言：任何模式都問（v1.18 以前 MCP 的 merge_pull_request 不會被問）
    for (const tool of ['mcp__github__merge_pull_request', 'mcp__gitlab__merge_merge_request', 'mcp__gitlab__accept_merge_request', 'mcp__gitlab__approve_merge_request', 'mcp__gitlab__create_merge_request_note', 'mcp__gitlab__create_note']) {
      assert.equal(decide('auto', 1, tool, {}).permissionDecision, 'ask', tool);
    }
    for (const tool of ['mcp__gitlab__get_merge_request', 'mcp__gitlab__list_merge_requests', 'mcp__gitlab__get_merge_request_diffs']) {
      assert.equal(decide('auto', 1, tool, {}).permissionDecision, 'allow', tool);
    }
  });

  test('信任模式下的詢問會提醒「留到最後、列進等你決定」；嚴謹模式不會', () => {
    assert.match(decide('auto', 1, 'Bash', { command: 'rm -rf dist' }).permissionDecisionReason!, /等你決定/);
    assert.doesNotMatch(decide('strict', 1, 'Bash', { command: 'rm -rf dist' }).permissionDecisionReason!, /等你決定/);
  });

  test('trust.json 壞掉或不存在 → 當作 strict', () => {
    const bad = path.join(tmp, 'bad.json');
    fs.writeFileSync(bad, '{');
    const r = runHook(GUARD, { tool_name: 'Bash', tool_input: { command: 'git push origin feat/x' } }, { env: { TRUST_CONFIG: bad } });
    assert.equal(r.json?.hookSpecificOutput?.permissionDecision, 'ask');
  });
});

describe('commit 時的 weakened-checks（不可為了通過而放寬檢查）', { skip: !gitAvailable() && '沒有 git' }, () => {
  const stage = (t: TestContext, mode: string, content: string) => {
    const dir = repo(t);
    setTrust(dir, { mode });
    write(dir, 'src/a.test.ts', content);
    git(dir, 'add', 'src/a.test.ts');
    return run(process.execPath, [path.join(dir, 'scripts', 'check-staged-code.mjs')], { cwd: dir });
  };

  test('信任模式：.only / .skip / eslint-disable / @ts-ignore 被擋，code-check:allow 無效', (t) => {
    for (const line of ['it.only("x", () => {})', 'describe.skip("x", () => {})', '// eslint-disable-next-line', '// @ts-ignore', 'xit("x", () => {}) // code-check:allow']) {
      const r = stage(t, 'auto', `${line}\n`);
      assert.equal(r.code, 1, line);
      assert.match(r.out, /為了通過而放寬檢查.*→ 拿掉放寬的寫法/);
    }
  });

  test('嚴謹模式不檢查（與以前相同）；一般的測試寫法不擋', (t) => {
    assert.equal(stage(t, 'strict', 'it.only("x", () => {})\n').code, 0);
    assert.equal(stage(t, 'ladder', 'it("x", () => {})\nconst skip = 1;\ntest.each([1])("x", () => {})\n').code, 0);
  });

  test('範本自己的檢查程式與 hook 不擋（規則定義、說明裡本來就有這些字）；一般的專案 script 照擋', (t) => {
    // 起因：已套用的專案在 ladder 模式升級，check-staged-code.mjs 新增的 hooks-deps-disabled 規則定義含 eslint-disable，
    //   commit 被自己擋下（2026-12-02 實際發生，v1.19.1 → v1.28.0）
    const dir = repo(t);
    setTrust(dir, { mode: 'ladder' });
    const line = '// 說明裡提到 eslint-disable、it.only(、@ts-ignore 這些字\n';
    for (const f of ['scripts/check-staged-code.mjs', '.claude/hooks/require-code-review.mjs']) {
      fs.appendFileSync(path.join(dir, f), line);
      git(dir, 'add', f);
    }
    const self = run(process.execPath, [path.join(dir, 'scripts', 'check-staged-code.mjs')], { cwd: dir });
    assert.equal(self.code, 0, self.out);
    for (const f of ['scripts/build.mjs', 'scripts/check-env.mjs']) {
      write(dir, f, '// eslint-disable-next-line\n');
      git(dir, 'add', f);
    }
    const own = run(process.execPath, [path.join(dir, 'scripts', 'check-staged-code.mjs')], { cwd: dir });
    assert.equal(own.code, 1, own.out);
    assert.match(own.out, /scripts\/build\.mjs:1：.*為了通過而放寬檢查/);
    assert.match(own.out, /scripts\/check-env\.mjs:1：.*為了通過而放寬檢查/);
  });

  test('使用者可以在 codeDisable 關掉', (t) => {
    const dir = repo(t);
    setTrust(dir, { mode: 'ladder' });
    const rules = JSON.parse(read(dir, '.claude/hooks/project-rules.json'));
    write(dir, '.claude/hooks/project-rules.json', JSON.stringify({ ...rules, codeDisable: ['weakened-checks'] }));
    write(dir, 'src/a.test.ts', 'it.only("x", () => {})\n');
    git(dir, 'add', 'src/a.test.ts');
    assert.equal(run(process.execPath, [path.join(dir, 'scripts', 'check-staged-code.mjs')], { cwd: dir }).code, 0);
  });
});

describe('Stop hook：改了程式就跑 checkCommand', () => {
  const ctx = (t: TestContext, checkCommand: string) => {
    const dir = makeEmptyDir(t);
    write(dir, '.claude/trust.json', JSON.stringify({ mode: 'strict', checkCommand }));
    const env = { TMP: dir, TEMP: dir, TMPDIR: dir, CLAUDE_PROJECT_DIR: dir };
    const session_id = `s-${Math.random().toString(36).slice(2)}`;
    return {
      dir,
      edit: (file_path: string) => runHook(REVIEW, { hook_event_name: 'PostToolUse', session_id, tool_name: 'Edit', tool_input: { file_path } }, { env }),
      stop: (extra: Record<string, unknown> = {}) => runHook(REVIEW, { hook_event_name: 'Stop', session_id, last_assistant_message: '耦合 冪等 高併發 孤兒 重造輪子 BUG 資安 風險 都沒有問題', ...extra }, { env }),
    };
  };

  test('檢查失敗 → 要求修好再結束，附上輸出', (t) => {
    const c = ctx(t, 'node -e "console.log(\'TYPE_ERROR_MARKER\'); process.exit(2)"');
    c.edit('/p/src/a.ts');
    const r = c.stop();
    assert.equal(r.json?.decision, 'block');
    assert.match(r.json!.reason!, /檢查沒有通過/);
    assert.match(r.json!.reason!, /TYPE_ERROR_MARKER/);
    assert.doesNotMatch(r.json!.reason!, /Code Review/, '已經有審查結果就不重複要求');
  });

  test('檢查通過、有審查 → 放行；只改文件 → 不跑檢查', (t) => {
    const c = ctx(t, 'node -e "0"');
    c.edit('/p/src/a.ts');
    assert.equal(c.stop().stdout.trim(), '');
    const d = ctx(t, 'node -e "process.exit(1)"');
    d.edit('/p/README.md');
    assert.equal(d.stop().stdout.trim(), '');
  });

  test('相依還沒裝 → 嚴謹模式不跑 checkCommand（跑不起來只會一直要求修好）', (t) => {
    const c = ctx(t, 'npm run check');
    write(c.dir, 'package.json', '{ "name": "x", "private": true, "scripts": { "check": "exit 1" } }');
    c.edit('/p/src/a.ts');
    assert.equal(c.stop().stdout.trim(), '', '沒有 node_modules：不跑、不擋');
    fs.mkdirSync(path.join(c.dir, 'node_modules'));
    c.edit('/p/src/a.ts');
    assert.match(c.stop().json?.reason ?? '', /檢查沒有通過/, '裝好之後照常跑（這裡的 check 會失敗）');
  });

  test('檢查失敗又沒審查 → 兩件事一次說完；已經被要求過一次就放行', (t) => {
    const c = ctx(t, 'node -e "process.exit(1)"');
    c.edit('/p/src/a.ts');
    const r = c.stop({ last_assistant_message: 'done' });
    assert.match(r.json!.reason!, /檢查沒有通過[\s\S]*Code Review/);
    assert.equal(c.stop({ stop_hook_active: true }).stdout.trim(), '');
  });
});

describe('git hooks：pre-commit 跑 checkCommand、post-commit 記錄證據', { skip: !gitAvailable() && '沒有 git' }, () => {
  const setup = (t: TestContext) => {
    const dir = repo(t);
    sync(dir);
    git(dir, 'config', 'core.hooksPath', 'scripts/git-hooks');
    git(dir, 'add', '-A');
    const r = git(dir, 'commit', '-qm', 'chore: init');
    assert.equal(r.code, 0, r.out);
    return dir;
  };

  test('checkCommand 失敗 → commit 被擋下', (t) => {
    const dir = setup(t);
    setTrust(dir, { checkCommand: 'node -e "process.exit(1)"' });
    git(dir, 'add', '.claude/trust.json');
    const r = git(dir, 'commit', '-qm', 'chore: x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /checkCommand 失敗/);
  });

  test('agent 做的 commit 被記下（Claude Code 帶 CLAUDECODE）；人做的也記，但不算證據', (t) => {
    const dir = setup(t);
    write(dir, 'a.txt', '1');
    git(dir, 'add', 'a.txt');
    assert.equal(run('git', ['commit', '-qm', 'feat: a'], { cwd: dir, env: cleanEnv({ CLAUDECODE: '1' }) }).code, 0);
    const commits = ledger(dir).filter((e) => e.type === 'commit');
    assert.deepEqual(commits.map((e) => e.agent), [null, 'claude']);
    assert.equal(commits.at(-1)!.sha, git(dir, 'rev-parse', 'HEAD').stdout.trim());
  });
});
