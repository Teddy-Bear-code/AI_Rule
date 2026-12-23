// 測試 scripts/check-guardrails.mjs（防護自我檢查）與 project-rules.json（專案自己的規則）
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { git, gitAvailable, makeSandbox, read, remove, runHook, runNode, type RunResult, sync, write } from './helpers.ts';

const check = (dir: string): RunResult => runNode(path.join(dir, 'scripts', 'check-guardrails.mjs'), [], { cwd: dir });
const GUARD = '.claude/hooks/guard-dangerous-commands.mjs';
const SECRETS = '.claude/hooks/block-inline-secrets.mjs';
const RULES = '.claude/hooks/project-rules.json';
const FLY = { pattern: '\\bflyctl\\s+apps\\s+destroy\\b', reason: 'flyctl 刪除應用', ask: ['flyctl apps destroy demo'], allow: ['flyctl status'] };
const PIN = { pattern: '\\bpaytool\\b.*--pin\\s+\\d', reason: 'PIN', deny: ['paytool charge --pin 1234'], allow: ['paytool charge --pin "$PIN"'] };
const setRules = (dir: string, rules: string | Record<string, unknown>): void => write(dir, RULES, typeof rules === 'string' ? rules : JSON.stringify({ guard: [], secret: [], notSecret: [], ...rules }));
const decision = (dir: string, hook: string, command: string): string =>
  runHook(path.join(dir, ...hook.split('/')), { tool_name: 'Bash', tool_input: { command } }).json?.hookSpecificOutput?.permissionDecision ?? 'allow';

describe('check-guardrails：防護自我檢查', () => {
  test('剛裝好的範本通過', (t) => {
    const r = check(makeSandbox(t));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /自我檢查通過/);
  });

  // 每一種都是「改壞了 Claude Code 會默默放行」的情況
  const BREAK: Record<string, (d: string) => void> = {
    'hook 語法錯誤': (d) => write(d, GUARD, read(d, GUARD).replace('const SHELL_RULES = [', 'const SHELL_RULES = [ {')),
    'hook 執行時丟錯': (d) => write(d, GUARD, `throw new Error('boom');\n${read(d, GUARD)}`),
    'hook 逾時': (d) => write(d, SECRETS, 'setTimeout(() => {}, 60000);\n'),
    'hook 被清空（永遠放行）': (d) => write(d, GUARD, 'process.exit(0);\n'),
    'hook 永遠詢問（太寬）': (d) => write(d, GUARD, read(d, GUARD).replace('return cmd ? checkShell(', "return cmd ? { reason: 'x' } || checkShell(")),
    '機密 hook 規則被拿掉': (d) => write(d, SECRETS, read(d, SECRETS).replace('if (assignsSecret(command) ||', 'if (false && assignsSecret(command) ||')),
    'settings.json 不是有效 JSON': (d) => write(d, '.claude/settings.json', '{'),
    '註冊的 hook 檔案不存在': (d) => remove(d, GUARD),
    '其他 hook 語法錯誤': (d) => write(d, '.claude/hooks/check-remote-on-start.mjs', 'this is not js('),
    'auto 模式放寬太多（連 git push 都不問）': (d) => write(d, GUARD, read(d, GUARD).replace("isRelaxed(permissionMode) ? ['commit'] : []", "isRelaxed(permissionMode) ? ['commit', 'push'] : []")),
    // 信任階梯：one-way door 被標成可以放寬、Cursor 改回「詢問」（全自動時不會停）、Cursor 的寫檔工具沒擋
    '信任模式放寬了 one-way door（force push）': (d) => write(d, GUARD, read(d, GUARD).replace("reason: 'git push --force / --delete", "relax: 'push', reason: 'git push --force / --delete")),
    'Cursor 的 one-way door 改成只詢問': (d) => write(d, GUARD, read(d, GUARD).replace("if (!cursor) return 'ask';", "return 'ask';")),
    'Cursor 的寫檔工具可以改信任模式': (d) => write(d, GUARD, read(d, GUARD).replace('if (!EDIT_TOOLS.has(tool)) return null;', 'return null;')),
    '全開放寬了約定以外的操作（reset --hard）': (d) => write(d, GUARD, read(d, GUARD).replace("reason: 'git reset --hard", "open: always, reason: 'git reset --hard")),
  };
  for (const [name, breakIt] of Object.entries(BREAK)) {
    test(`抓得到：${name}`, (t) => {
      const dir = makeSandbox(t);
      breakIt(dir);
      const r = check(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /自我檢查未通過/);
    });
  }

  // macOS CI 曾經偶發一次呼叫卡住超過 4 秒，被當成 hook 壞掉而擋下 commit；真的逾時（上面的「hook 逾時」）照樣擋
  test('只有一次呼叫卡住（電腦一時太忙）→ 重試後通過，不誤擋', (t) => {
    const dir = makeSandbox(t);
    const stall = "if (!fs.existsSync('.stalled')) { fs.writeFileSync('.stalled', ''); await new Promise((r) => setTimeout(r, 6000)); }";
    write(dir, SECRETS, read(dir, SECRETS).replace(/^(#!.*\n)?/, (shebang) => `${shebang}${stall}\n`));
    const r = check(dir);
    assert.equal(r.code, 0, r.out);
    assert.ok(read(dir, '.stalled') === '', '第一次呼叫應該真的卡住過');
  });

  test('專案自訂 core.hooksPath：受保護就通過，並提醒 settings.json 的 Edit 規則', (t) => {
    const dir = makeSandbox(t);
    git(dir, 'init', '-q');
    git(dir, 'config', 'core.hooksPath', 'scripts/ci/hooks');
    const r = check(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Edit\(\.\/scripts\/ci\/hooks\/\*\*\)/);
  });

  test('沒有 project-rules.json（舊專案）→ 通過', (t) => {
    const dir = makeSandbox(t);
    remove(dir, RULES);
    assert.equal(check(dir).code, 0);
  });

  test('hook 沒有註冊 → 提醒但不擋', (t) => {
    const dir = makeSandbox(t);
    const s = JSON.parse(read(dir, '.claude/settings.json'));
    s.hooks.PreToolUse = [];
    write(dir, '.claude/settings.json', JSON.stringify(s));
    const r = check(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /沒有啟用/);
  });

  test('專案不用 Claude Code（沒有 settings 與 hooks）→ 略過', (t) => {
    const dir = makeSandbox(t);
    remove(dir, '.claude/settings.json');
    remove(dir, '.claude/hooks');
    assert.equal(check(dir).code, 0);
  });
});

describe('project-rules.json：專案自己的規則', () => {
  test('guard / secret / notSecret 都生效，內建規則不受影響，自我檢查通過', (t) => {
    const dir = makeSandbox(t);
    setRules(dir, { guard: [FLY], secret: [PIN], notSecret: [{ name: 'MY_FEATURE_KEY', reason: '開關' }] });
    assert.equal(decision(dir, GUARD, 'flyctl apps destroy demo'), 'ask');
    assert.equal(decision(dir, GUARD, 'flyctl status'), 'allow');
    assert.equal(decision(dir, GUARD, 'git push'), 'ask');
    assert.equal(decision(dir, SECRETS, 'paytool charge --pin 1234'), 'deny');
    assert.equal(decision(dir, SECRETS, 'MY_FEATURE_KEY=a npm test'), 'allow');
    assert.equal(decision(dir, SECRETS, 'OTHER_MY_FEATURE_KEY=a npm test'), 'deny', '只認完整變數名');
    assert.equal(decision(dir, SECRETS, 'MY_FEATURE_KEY=a API_KEY=b npm test'), 'deny');
    const r = check(dir);
    assert.equal(r.code, 0, r.out);
  });

  test('project-rules.json 自帶的 _範例 可以直接用，而且放在 _範例 裡時不生效', (t) => {
    const dir = makeSandbox(t);
    assert.equal(decision(dir, GUARD, 'flyctl apps destroy demo'), 'allow', '_範例 不是規則');
    assert.equal(decision(dir, SECRETS, 'MY_FEATURE_KEY=a npm test'), 'deny');
    setRules(dir, JSON.parse(read(dir, RULES))['_範例']);
    assert.equal(decision(dir, GUARD, 'flyctl apps destroy demo'), 'ask');
    assert.equal(decision(dir, SECRETS, 'MY_FEATURE_KEY=a npm test'), 'allow');
    assert.equal(check(dir).code, 0, check(dir).out);
  });

  test('第 7 節文件裡的範例可以直接用', (t) => {
    const dir = makeSandbox(t);
    setRules(dir, read(dir, '.claude/docs/shared/ai-agent-security.md').replace(/\r\n/g, '\n').match(/## 7\. [\s\S]*?```json\n([\s\S]*?)```/)![1]);
    assert.equal(decision(dir, GUARD, 'flyctl apps destroy demo'), 'ask');
    assert.equal(check(dir).code, 0, check(dir).out);
  });

  for (const [name, content] of Object.entries({
    '壞掉的 JSON': '{ "guard": [ { broken',
    '整份是陣列': '[]',
    'guard 不是陣列': '{"guard":"x"}',
    '某一條是 null': '{"guard":[null],"secret":[null],"notSecret":[null]}',
    'pattern 無法編譯': JSON.stringify({ guard: [{ ...FLY, pattern: '(' }, FLY] }),
    'pattern 是空字串（不可變成全部都攔）': JSON.stringify({ guard: [{ ...FLY, pattern: '' }], secret: [{ ...PIN, pattern: '' }] }),
  })) {
    test(`寫壞時內建規則照常運作：${name}`, (t) => {
      const dir = makeSandbox(t);
      setRules(dir, content);
      assert.equal(decision(dir, GUARD, 'git push'), 'ask');
      assert.equal(decision(dir, GUARD, 'git status'), 'allow');
      assert.equal(decision(dir, SECRETS, 'API_KEY=abc node x'), 'deny');
      assert.equal(decision(dir, SECRETS, 'git status'), 'allow');
    });
  }

  test('某一條 pattern 無法編譯，其他條仍生效', (t) => {
    const dir = makeSandbox(t);
    setRules(dir, { guard: [{ ...FLY, pattern: '(' }, FLY] });
    assert.equal(decision(dir, GUARD, 'flyctl apps destroy demo'), 'ask');
  });

  const BAD: Record<string, [string | Record<string, unknown>, RegExp]> = {
    '壞掉的 JSON': ['{ "guard": [', /不是有效的 JSON/],
    'guard 不是陣列': [{ guard: {} }, /必須是陣列/],
    '缺 reason': [{ guard: [{ ...FLY, reason: '' }] }, /缺少 pattern 或 reason/],
    'pattern 無法編譯': [{ guard: [{ ...FLY, pattern: '(' }] }, /正規表示式/],
    '反斜線掉了（沒報錯但沒生效）': [{ guard: [{ ...FLY, pattern: 'bflyctls+appss+destroyb' }] }, /應該先詢問 \(ask\)，實際是放行 \(allow\)/],
    '例子剛好被內建規則攔到，自己的 pattern 沒生效': [{ guard: [{ pattern: 'zzz', reason: 'x', ask: ['git push'], allow: ['git status'] }] }, /沒有符合自己的例子/],
    '太寬（誤擋 allow 例子）': [{ guard: [{ ...FLY, pattern: 'flyctl' }] }, /「flyctl status」應該放行 \(allow\)/],
    '沒有 ask 例子': [{ guard: [{ ...FLY, ask: [] }] }, /缺少 ask 例子/],
    '沒有 allow 例子': [{ guard: [{ ...FLY, allow: undefined }] }, /缺少 allow 例子/],
    'secret 沒有 deny 例子': [{ secret: [{ ...PIN, deny: undefined }] }, /缺少 deny 例子/],
    'notSecret 排除真的機密': [{ notSecret: [{ name: 'DB_PASSWORD', reason: 'x' }] }, /看起來就是機密/],
    'notSecret 的 name 不是變數名': [{ notSecret: [{ name: '.*', reason: 'x' }] }, /完整的變數名/],
    'notSecret 沒有 reason': [{ notSecret: [{ name: 'MY_FEATURE_KEY' }] }, /reason/],
    'guardMode 打錯': [{ guardMode: 'auto' }, /guardMode 只能是/],
    '遇到長指令會逾時': [{ guard: [{ pattern: '^(\\w+\\s?)+#|flyctl\\s+apps\\s+destroy', reason: 'x', ask: ['flyctl apps destroy x'], allow: ['flyctl status'] }] }, /逾時|無法執行/],
  };
  for (const [name, [rules, message]] of Object.entries(BAD)) {
    test(`自我檢查抓得到：${name}`, (t) => {
      const dir = makeSandbox(t);
      setRules(dir, rules);
      const r = check(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, message);
    });
  }
});

describe('pre-commit 會跑自我檢查', { skip: !gitAvailable() && '沒有 git' }, () => {
  const setup = (t: TestContext): string => {
    const dir = makeSandbox(t);
    sync(dir);
    git(dir, 'init', '-q');
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['core.autocrlf', 'false'], ['core.hooksPath', 'scripts/git-hooks']]) git(dir, 'config', k, v);
    git(dir, 'add', '-A');
    assert.equal(git(dir, 'commit', '-qm', 'chore: init').code, 0);
    return dir;
  };

  test('hook 改壞 → commit 被擋；修好 → 通過', (t) => {
    const dir = setup(t);
    const good = read(dir, GUARD);
    write(dir, GUARD, good.replace('const SHELL_RULES = [', 'const SHELL_RULES = [ {'));
    git(dir, 'add', '-A');
    const r = git(dir, 'commit', '-qm', 'chore: x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /防護機制自我檢查未通過/);
    write(dir, GUARD, `${good}\n// ok\n`);
    git(dir, 'add', '-A');
    assert.equal(git(dir, 'commit', '-qm', 'chore: x').code, 0);
  });

  test('專案規則寫壞 → commit 被擋', (t) => {
    const dir = setup(t);
    setRules(dir, { guard: [{ ...FLY, pattern: 'bflyctl' }] });
    git(dir, 'add', '-A');
    assert.notEqual(git(dir, 'commit', '-qm', 'chore: x').code, 0);
  });
});

describe('同步腳本的【填寫】提醒', () => {
  test('有未填寫 → 列出處數，但不影響結果', (t) => {
    const dir = makeSandbox(t);
    sync(dir);
    for (const args of [[], ['--check']]) {
      const r = sync(dir, ...args);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /還有 47 處【填寫】沒填/);
    }
  });

  test('提醒不是最後一行（PostToolUse hook 只把最後一行回給 AI）', (t) => {
    const r = sync(makeSandbox(t));
    assert.match(r.out.trim().split('\n').pop()!, /^完成：/);
  });

  test('全部填完 → 不提醒', (t) => {
    const dir = makeSandbox(t);
    remove(dir, '.claude/docs');
    remove(dir, '.claude/rules');
    remove(dir, '.claude/skills');
    write(dir, 'CLAUDE.md', '# 專案\n');
    assert.doesNotMatch(sync(dir, '--force').out, /【填寫】/);
  });
});
