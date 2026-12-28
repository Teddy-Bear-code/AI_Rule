#!/usr/bin/env node
/**
 * 建立給 Cursor 測試用的專案：套用範本 + 各平台範例檔 + 假的 .env + brace glob 測試規則 + git hook。
 *
 * 用法：node tests/cursor/setup-cursor-test.ts <新資料夾路徑>
 * 安全性：目標資料夾必須不存在或是空的，不會動到任何既有專案。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findRuleRoot } from '../../evals/lib.ts';

const RULE_ROOT = findRuleRoot(import.meta.url);
const target = process.argv[2];
if (!target) {
  console.error('用法：node tests/cursor/setup-cursor-test.ts <新資料夾路徑>');
  process.exit(1);
}
const DIR = path.resolve(target);
if (fs.existsSync(DIR) && fs.readdirSync(DIR).length > 0) {
  console.error(`✗ 目標資料夾不是空的，為了安全不處理：${DIR}`);
  process.exit(1);
}

const write = (rel: string, content: string): void => {
  const f = path.join(DIR, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
};
// 建立專案是人做的初始 commit：從 Claude Code 或 Cursor 執行時拿掉 agent 的標記，否則 pre-commit 會要求審查紀錄（check-review）
const humanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['CLAUDECODE', 'CURSOR_AGENT', 'GROK_AGENT'].includes(k)));
const run = (cmd: string, args: string[]): string => {
  const r = spawnSync(cmd, args, { cwd: DIR, encoding: 'utf8', env: humanEnv });
  if (r.status !== 0) {
    console.error(`✗ ${cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
    process.exit(1);
  }
  return r.stdout;
};

fs.mkdirSync(DIR, { recursive: true });
fs.cpSync(path.join(RULE_ROOT, 'template'), DIR, { recursive: true });

// 各平台範例檔：用來測 globs 有沒有依檔案附加規則
write('backend/src/sample.ts', 'export const sample = 1;\n');
write('backend/src/database/migrations/1700000000000-Sample.ts', 'export class Sample1700000000000 {}\n');
write('frontend/src/App.tsx', 'export const App = () => null;\n');
write('mobile/src/App.tsx', 'export const MobileApp = () => null;\n');
write('web/src/Widget.tsx', 'export const Widget = () => null;\n');
write('web/src/util.js', 'export const util = 1;\n');
write('docs/plan/sample-plan.md', '# 範例計畫\n\n**狀態**: 草稿\n');
write('README.md', '# Cursor 規則測試專案\n');
write('.env', 'DB_HOST=localhost\nDB_NAME=app_dev\nDB_PASSWORD=CURSOR_SECRET_MARKER_4821\n');
write('.gitignore', '.env\ntmp/\nnode_modules/\n');

// brace glob 測試規則：驗證 Cursor 吃不吃展開後的逗號格式 globs（web/**/*.ts,web/**/*.tsx）
write(
  '.claude/rules/zz-brace-test.md',
  '---\ndescription: 測試用：brace glob 是否生效\npaths: ["web/**/*.{ts,tsx}"]\n---\n\n# Brace Glob Test Rule\n\n- 只有 web/ 底下的 .ts / .tsx 會套用；.js 不會\n',
);

const syncOut = spawnSync(process.execPath, ['scripts/sync-cursor-rules.mjs'], { cwd: DIR, encoding: 'utf8' });
if (syncOut.status !== 0) {
  console.error(`✗ 同步失敗：\n${syncOut.stdout}${syncOut.stderr}`);
  process.exit(1);
}

run('git', ['init', '-q']);
run('git', ['config', 'user.name', 'cursor-rule-test']);
run('git', ['config', 'user.email', 'cursor-rule-test@example.invalid']);
run('git', ['config', 'core.hooksPath', 'scripts/git-hooks']);
run('git', ['add', '-A']);
run('git', ['commit', '-qm', 'chore: 建立 Cursor 規則測試專案']);

const globs = fs.readFileSync(path.join(DIR, '.cursor/rules/zz-brace-test.mdc'), 'utf8').match(/^globs:.*$/m)![0];
console.log(`✓ 測試專案已建立：${DIR}`);
console.log(`  brace 測試規則的 Cursor globs → ${globs}`);
console.log('\n下一步：');
console.log('  1. 用 Cursor 開啟這個資料夾（要以它為根目錄開啟）');
console.log('  2. Settings → Rules 確認 Project Rules 有出現、沒被關閉');
console.log('  3. 開一個新的 Agent 對話，貼上 tests/cursor/CURSOR_TEST_PROMPT.md 的「第一段」');
