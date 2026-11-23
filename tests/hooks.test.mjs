// 測試 .claude/hooks：block-inline-secrets（PreToolUse）與 sync-cursor-rules-on-edit（PostToolUse）
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { append, makeSandbox, read, remove, runHook, sync, TEMPLATE, lines, write } from './helpers.mjs';

const SECRETS_HOOK = path.join(TEMPLATE, '.claude', 'hooks', 'block-inline-secrets.mjs');

describe('block-inline-secrets：機密不可寫進命令列', () => {
  const decide = (command) => runHook(SECRETS_HOOK, { tool_name: 'Bash', tool_input: { command } });

  const DENY = [
    'DB_PASSWORD=abc123 node x.mjs',
    'export API_KEY=sk-live-123456',
    'PGPASSWORD=secret psql -h db -U app',
    'docker run -e POSTGRES_PASSWORD=secret postgres:16',
    'JWT_SECRET="abc" pnpm dev',
    '$env:API_KEY="xyz"; node a.mjs',
    "$env:DB_PASSWORD = 'abc'",
    'psql postgres://user:pw123@db.local/app',
    'git clone https://user:ghp_abcdef123456@github.com/org/repo.git',
    'curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghij" http://localhost:3000/api',
    'mysql --password=Secret123 -u root app',
    'some-cli --token=abc123def login',
    'curl -u admin:S3cret http://localhost:3000/api',
    'curl -H "Authorization: Basic YWRtaW46c2VjcmV0MTIz" http://localhost:3000',
    '$env:api_key = "lowercase-too"',
  ];

  const ALLOW = [
    'git status',
    'node scripts/sync-cursor-rules.mjs --check',
    'TOKEN=$(cat .tmp-token) curl http://localhost:3000',
    'DB_PASSWORD=$DB_PASSWORD node x.mjs',
    'TOKEN="$(cat ./tmp/.token)" node x.mjs',
    'TOKEN=`cat ./tmp/.token` node x.mjs',
    '$env:API_KEY = (Get-Content .key)',
    '$env:API_KEY = $secret',
    'curl -H "Authorization: Bearer $(cat ./tmp/.token)" http://localhost:3000/api',
    'curl -H "Authorization: Bearer $TOKEN" http://localhost:3000/api',
    'grep DB_PASSWORD= .env.example',
    'grep -E "^(DB_HOST|DB_NAME)=" .env',
    "Select-String -Path .env -Pattern '^(DB_HOST|DB_PORT|DB_NAME)='",
    'psql "postgres://user:$PGPASSWORD@db.local/app"',
    'git commit -m "docs: 說明 API_KEY 要放在 .env"',
    'echo $env:API_KEY',
    'curl http://localhost:3000/api/v1/health',
    'psql --password -h localhost app',
    'git push -u origin main',
    'docker run -u 1000:1000 node:22',
    'curl -u "$API_USER:$API_PASS" http://localhost:3000',
    'some-cli --token=$(cat .tmp-token) login',
    'grep -rn "Bearer" src/',
    'SORT_ORDER=asc pnpm test',
  ];

  for (const command of DENY) {
    test(`擋下：${command}`, () => {
      const r = decide(command);
      assert.equal(r.code, 0);
      assert.equal(r.json?.hookSpecificOutput?.permissionDecision, 'deny', `應擋下但放行了：${command}`);
    });
  }

  for (const command of ALLOW) {
    test(`放行：${command}`, () => {
      const r = decide(command);
      assert.equal(r.code, 0);
      assert.equal(r.json, null, `應放行但被擋：${command}`);
    });
  }

  test('PowerShell 工具的輸入格式相同 → 一樣擋', () => {
    const r = runHook(SECRETS_HOOK, { tool_name: 'PowerShell', tool_input: { command: '$env:DB_PASSWORD="x"' } });
    assert.equal(r.json?.hookSpecificOutput?.permissionDecision, 'deny');
  });

  test('輸入不是 JSON 或沒有 command → 安靜放行', () => {
    for (const input of ['not json', '{}', JSON.stringify({ tool_input: {} })]) {
      const r = runHook(SECRETS_HOOK, input);
      assert.equal(r.code, 0);
      assert.equal(r.stdout.trim(), '');
    }
  });
});

describe('sync-cursor-rules-on-edit：改完規則自動同步', () => {
  const hookOf = (dir) => path.join(dir, '.claude', 'hooks', 'sync-cursor-rules-on-edit.mjs');
  const editInput = (dir, filePath) => ({ cwd: dir, tool_name: 'Edit', tool_input: { file_path: filePath } });

  const WATCHED = [
    { src: 'CLAUDE.md', dest: '.cursor/rules/00-project-overview.mdc' },
    { src: '.claude/rules/backend.md', dest: '.cursor/rules/backend.mdc' },
    { src: '.claude/docs/gotchas/windows.md', dest: '.cursor/rules/docs/gotchas/windows.mdc' },
  ];

  for (const { src, dest } of WATCHED) {
    test(`改 ${src} → 自動同步到 ${dest}`, (t) => {
      const dir = makeSandbox(t);
      append(dir, src, '\n- HOOK_SYNC_MARKER\n');
      const r = runHook(hookOf(dir), editInput(dir, path.join(dir, ...src.split('/'))));
      assert.equal(r.code, 0);
      assert.match(r.json?.hookSpecificOutput?.additionalContext ?? '', /已自動同步/);
      assert.equal(r.json.hookSpecificOutput.hookEventName, 'PostToolUse');
      assert.match(read(dir, dest), /HOOK_SYNC_MARKER/);
    });
  }

  test('路徑寫法：Windows 反斜線、磁碟代號大小寫不同、相對路徑都要認得', (t) => {
    const dir = makeSandbox(t);
    const variants = [
      path.join(dir, '.claude', 'rules', 'backend.md'),
      path.join(dir, '.claude', 'rules', 'backend.md').replace(/\\/g, '/'),
      '.claude/rules/backend.md',
    ];
    if (process.platform === 'win32') {
      const p = path.join(dir, '.claude', 'rules', 'backend.md');
      variants.push(p[0] === p[0].toUpperCase() ? p[0].toLowerCase() + p.slice(1) : p[0].toUpperCase() + p.slice(1));
    }
    for (const [i, filePath] of variants.entries()) {
      append(dir, '.claude/rules/backend.md', `- VARIANT_${i}\n`);
      const r = runHook(hookOf(dir), editInput(dir, filePath));
      assert.match(r.json?.hookSpecificOutput?.additionalContext ?? '', /已自動同步/, `沒認得：${filePath}`);
      assert.match(read(dir, '.cursor/rules/backend.mdc'), new RegExp(`VARIANT_${i}`));
    }
  });

  test('CLAUDE_PROJECT_DIR 優先於 input.cwd', (t) => {
    const dir = makeSandbox(t);
    append(dir, '.claude/rules/backend.md', '- ENV_MARKER\n');
    const r = runHook(hookOf(dir), editInput(path.dirname(dir), '.claude/rules/backend.md'), {
      env: { CLAUDE_PROJECT_DIR: dir },
    });
    assert.match(r.json?.hookSpecificOutput?.additionalContext ?? '', /已自動同步/);
  });

  for (const rel of ['src/app.ts', '.claude/settings.json', '.claude/hooks/x.mjs', '.cursor/rules/backend.mdc', '../other/CLAUDE.md']) {
    test(`不相關的檔案不觸發：${rel}`, (t) => {
      const dir = makeSandbox(t);
      const r = runHook(hookOf(dir), editInput(dir, path.resolve(dir, rel)));
      assert.equal(r.code, 0);
      assert.equal(r.stdout.trim(), '');
    });
  }

  test('同步有問題（超過大小上限）→ 回報 ⚠ 給 Claude，但不阻擋（exit 0）', (t) => {
    const dir = makeSandbox(t);
    write(dir, '.claude/docs/gotchas/zz.md', `# 太長\n${lines(200)}`);
    const r = runHook(hookOf(dir), editInput(dir, path.join(dir, '.claude', 'docs', 'gotchas', 'zz.md')));
    assert.equal(r.code, 0);
    assert.match(r.json?.hookSpecificOutput?.additionalContext ?? '', /⚠.*自動同步 \.cursor\/ 有問題[\s\S]*超過踩坑紀錄上限/);
  });

  test('專案沒有同步腳本 → 安靜跳過', (t) => {
    const dir = makeSandbox(t);
    remove(dir, 'scripts/sync-cursor-rules.mjs');
    const r = runHook(hookOf(dir), editInput(dir, path.join(dir, 'CLAUDE.md')));
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), '');
  });

  test('輸入不是 JSON → 安靜放行', (t) => {
    const dir = makeSandbox(t);
    const r = runHook(hookOf(dir), 'not json');
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), '');
  });

  test('hook 同步後 --check 通過', (t) => {
    const dir = makeSandbox(t);
    append(dir, '.claude/rules/frontend.md', '- X\n');
    runHook(hookOf(dir), editInput(dir, path.join(dir, '.claude', 'rules', 'frontend.md')));
    assert.equal(sync(dir, '--check').code, 0);
  });
});
