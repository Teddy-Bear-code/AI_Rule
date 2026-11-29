#!/usr/bin/env node
/**
 * 防護機制自我檢查：實際把測試指令餵給 hook，確認該攔的會攔、該放行的會放行。
 * 為什麼需要：hook 跑不起來時 Claude Code 會放行（fail-open），改壞了不會有任何錯誤訊息。
 *
 * 用法：node scripts/check-guardrails.mjs      （有問題 exit 1；由 scripts/git-hooks/pre-commit 呼叫）
 *
 * 檢查：
 *   1) settings.json 是有效的 JSON，註冊的 hook 檔案都存在
 *   2) 內建 hook 能執行，而且判斷正確
 *   3) .claude/hooks/project-rules.json（專案自己的規則）格式正確，每條附的例子都真的被攔 / 放行
 * 只看判斷結果，不會執行任何測試指令。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = path.join(ROOT, '.claude', 'hooks');
const SETTINGS = path.join(ROOT, '.claude', 'settings.json');
const PROJECT_RULES = path.join(HOOKS, 'project-rules.json');
const GUARD = 'guard-dangerous-commands.mjs';
const SECRETS = 'block-inline-secrets.mjs';
const MAX_MS = 4000; // settings.json 的 hook timeout 是 5 秒，逾時等於沒有防護

const BUILTIN = {
  [GUARD]: { ask: ['git push', 'git commit -m x', 'rm -rf dist', 'npm install x'], allow: ['git status', 'npm test', 'ls'] },
  [SECRETS]: { deny: ['DB_PASSWORD=example node x.mjs', '$env:API_KEY = "example"'], allow: ['git status', 'DB_PASSWORD=$DB_PASSWORD node x.mjs'] },
};
// 名字本身就是機密的變數，不可以列進 notSecret
const OBVIOUS_SECRET = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?)$/i;

const problems = [];
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));

/** 回傳 allow / ask / deny；hook 本身出錯回傳 { error } */
function decide(hook, command, permissionMode) {
  const runOnce = () => {
    const started = Date.now();
    const r = spawnSync(process.execPath, [path.join(HOOKS, hook)], {
      cwd: ROOT,
      encoding: 'utf8',
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: ROOT, permission_mode: permissionMode }),
      timeout: MAX_MS,
    });
    return { r, slow: Date.now() - started > MAX_MS };
  };
  // 逾時再試一次：電腦一時太忙（CI runner、防毒掃描）只會卡一次，真的太慢的 hook 兩次都逾時
  let { r, slow } = runOnce();
  if (slow) ({ r, slow } = runOnce());
  if (r.error || slow) return { error: `執行超過 ${MAX_MS / 1000} 秒或無法執行` };
  if (r.status !== 0 || r.stderr.trim()) return { error: r.stderr.split('\n').find((l) => /Error/.test(l)) ?? `結束碼 ${r.status}` };
  if (!r.stdout.trim()) return { decision: 'allow' };
  try {
    return { decision: JSON.parse(r.stdout).hookSpecificOutput.permissionDecision };
  } catch {
    return { error: 'hook 的輸出不是有效的 JSON' };
  }
}

const NAMES = { ask: '先詢問 (ask)', deny: '擋下 (deny)', allow: '放行 (allow)' };

/** 逐一檢查；hook 本身壞掉時只報一次 */
function expectAll(hook, expected, commands, label) {
  for (const command of commands) {
    const { decision, error } = decide(hook, command);
    if (error) {
      problems.push(`${hook} 無法執行（這時所有指令都會被放行）：${error}`);
      return false;
    }
    if (decision !== expected) problems.push(`${label}：「${command}」應該${NAMES[expected]}，實際是${NAMES[decision] ?? decision}`);
  }
  return true;
}

function checkSettings() {
  let settings;
  try {
    settings = readJson(SETTINGS);
  } catch (e) {
    problems.push(`.claude/settings.json 讀不到或不是有效的 JSON：${e.message}`);
    return;
  }
  const commands = Object.values(settings.hooks ?? {}).flat().flatMap((h) => (h.hooks ?? []).map((x) => String(x.command ?? '')));
  for (const c of commands) {
    const file = c.match(/\.claude\/hooks\/([\w-]+\.mjs)/)?.[1];
    if (!file) continue;
    if (!fs.existsSync(path.join(HOOKS, file))) problems.push(`settings.json 註冊了 ${file}，但檔案不存在`);
    else if (spawnSync(process.execPath, ['--check', path.join(HOOKS, file)]).status !== 0) problems.push(`${file} 有語法錯誤（這支 hook 不會有作用）`);
  }
  for (const hook of Object.keys(BUILTIN)) {
    if (!commands.some((c) => c.includes(hook))) console.warn(`ℹ ${hook} 沒有註冊在 settings.json，這項防護沒有啟用 / not registered in settings.json; this guardrail is off`);
  }
}

function checkBuiltin() {
  let ok = true;
  for (const [hook, cases] of Object.entries(BUILTIN)) {
    if (!fs.existsSync(path.join(HOOKS, hook))) continue; // 沒有註冊時上面已提醒；有註冊但不存在時上面已報錯
    // 一支 hook 壞了就不再測它（每次呼叫都要等逾時）
    for (const expected of ['ask', 'deny', 'allow']) if (!expectAll(hook, expected, cases[expected] ?? [], hook)) { ok = false; break; }
  }
  return ok;
}

/** 專案規則：pattern 要能編譯，而且附的例子真的符合 */
function checkPatternRules(list, key, hook, expected) {
  list.forEach((rule, i) => {
    const label = `project-rules.json 的 ${key}[${i}]`;
    if (typeof rule?.pattern !== 'string' || !rule.pattern || typeof rule.reason !== 'string' || !rule.reason) {
      problems.push(`${label} 缺少 pattern 或 reason`);
      return;
    }
    try {
      new RegExp(rule.pattern, 'i');
    } catch (e) {
      problems.push(`${label} 的 pattern 不是有效的正規表示式：${e.message}`);
      return;
    }
    for (const field of [expected, 'allow']) {
      if (!Array.isArray(rule[field]) || !rule[field].length) problems.push(`${label} 缺少 ${field} 例子（至少 1 個${field === 'allow' ? '相近但不該攔的日常指令' : '該攔的指令'}）`);
      else if (!expectAll(hook, field, rule[field], label)) return;
    }
    // 例子要是被這一條攔到的，而不是剛好被內建規則攔到
    for (const c of rule[expected] ?? []) if (!new RegExp(rule.pattern, 'i').test(c)) problems.push(`${label} 的 pattern 沒有符合自己的例子「${c}」（常見原因：JSON 裡的 \\b 要寫成 \\\\b）`);
    const long = decide(hook, `${(rule[expected] ?? []).join(' ')} x `.repeat(1500));
    if (long.error) problems.push(`${label} 遇到很長的指令會逾時（逾時等於沒有防護），請簡化 pattern`);
  });
}

/** project-rules.json 的 code（commit 時的程式碼檢查）與 codeDisable */
function checkCodeRules(rules) {
  const builtin = ['build-artifacts', 'cors-wildcard', 'tar-extractall', 'runtime-pip-install', 'yaml-unsafe-load'];
  for (const id of rules.codeDisable ?? []) if (!builtin.includes(id)) problems.push(`project-rules.json 的 codeDisable 有不存在的規則 id：${id}（可用：${builtin.join('、')}）`);
  if (rules.code !== undefined && !Array.isArray(rules.code)) return problems.push('project-rules.json 的 code 必須是陣列');
  (rules.code ?? []).forEach((rule, i) => {
    const label = `project-rules.json 的 code[${i}]`;
    let re;
    try {
      re = new RegExp(rule?.pattern);
      if (!rule?.pattern || !rule.reason) throw new Error('缺少 pattern 或 reason');
      if (rule.files) new RegExp(rule.files);
    } catch (e) {
      return problems.push(`${label} 寫錯了：${e.message}`);
    }
    if (!Array.isArray(rule.bad) || !rule.bad.length || !Array.isArray(rule.good) || !rule.good.length) return problems.push(`${label} 缺少 bad 或 good 例子（至少各 1 個）`);
    for (const b of rule.bad) if (!re.test(b)) problems.push(`${label}：「${b}」應該被擋，但 pattern 沒有符合`);
    for (const g of rule.good) if (re.test(g)) problems.push(`${label}：「${g}」不該被擋，但 pattern 符合了（太寬）`);
  });
}

/** 專案自訂的 core.hooksPath：shell 修改要先詢問；Edit 工具的保護在 settings.json，要自己改 */
function checkCustomHooksPath() {
  const r = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
  const dir = r.status === 0 ? r.stdout.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '') : '';
  if (!dir || /^(scripts\/git-hooks|\.githooks)$/.test(dir)) return;
  const { decision, error } = decide(GUARD, `rm ${dir}/pre-commit`);
  if (!error && decision !== 'ask') problems.push(`core.hooksPath（${dir}）的 hook 被刪除時不會詢問 / hooks in ${dir} are not protected`);
  try {
    if (!readJson(SETTINGS).permissions?.ask?.some((x) => x.includes(dir))) console.warn(`ℹ core.hooksPath 是 ${dir}：用 Edit 工具改這裡的 hook 不會詢問，請在 settings.json 的 ask 加 Edit(./${dir}/**) / add Edit(./${dir}/**) to ask in settings.json`);
  } catch {
    // settings.json 讀不到時，checkSettings 已經報錯
  }
}

/** Claude Code 在 auto 模式時：只有一般的 git commit 放寬，其他危險操作照樣詢問 */
function checkRelaxedMode(strict) {
  const expect = [['git push', 'ask'], ['git commit --no-verify -m x', 'ask'], ['git commit -m x && git push', 'ask'], ['rm -rf dist', 'ask'], ['npm install x', 'ask'], ['git commit -m x', strict ? 'ask' : 'allow']];
  for (const [command, expected] of expect) {
    const { decision, error } = decide(GUARD, command, 'auto');
    if (error) return;
    if (decision !== expected) problems.push(`auto 模式 / auto mode：「${command}」應該${NAMES[expected]}，實際是${NAMES[decision] ?? decision}`);
  }
}

function checkProjectRules() {
  if (!fs.existsSync(PROJECT_RULES)) return checkRelaxedMode(false);
  let rules;
  try {
    rules = readJson(PROJECT_RULES);
  } catch (e) {
    problems.push(`project-rules.json 不是有效的 JSON（專案自己的規則全部沒有作用）：${e.message}`);
    return;
  }
  if (rules.guardMode !== undefined && !['follow', 'strict'].includes(rules.guardMode)) problems.push(`project-rules.json 的 guardMode 只能是 "follow" 或 "strict"，目前是 ${JSON.stringify(rules.guardMode)}`);
  checkRelaxedMode(rules.guardMode === 'strict');
  for (const key of ['guard', 'secret', 'notSecret', 'code', 'codeDisable']) {
    if (rules[key] !== undefined && !Array.isArray(rules[key])) {
      problems.push(`project-rules.json 的 ${key} 必須是陣列`);
      return;
    }
  }
  checkPatternRules(rules.guard ?? [], 'guard', GUARD, 'ask');
  checkPatternRules(rules.secret ?? [], 'secret', SECRETS, 'deny');
  checkCodeRules(rules);
  (rules.notSecret ?? []).forEach((rule, i) => {
    const label = `project-rules.json 的 notSecret[${i}]`;
    if (typeof rule?.name !== 'string' || !/^[A-Z0-9_]+$/i.test(rule.name) || !rule.reason) problems.push(`${label} 要有 name（完整的變數名）與 reason，例：{ "name": "MY_FEATURE_KEY", "reason": "原因" }`);
    else if (OBVIOUS_SECRET.test(rule.name)) problems.push(`${label}：${rule.name} 看起來就是機密，不可以排除`);
    else expectAll(SECRETS, 'allow', [`${rule.name}=example node x.mjs`], label);
  });
}

if (!fs.existsSync(SETTINGS) && !fs.existsSync(HOOKS)) {
  console.log('ℹ 沒有 .claude/settings.json 與 .claude/hooks，略過防護機制檢查 / No .claude/settings.json or .claude/hooks; skipping the guardrail check');
  process.exit(0);
}
checkSettings();
if (checkBuiltin()) {
  checkProjectRules();
  checkCustomHooksPath();
}

if (problems.length) {
  console.error('✗ 防護機制自我檢查未通過（修好之前，防護可能沒有作用）：');
  console.error('✗ Guardrail self-check failed (until fixed, the guardrails may not work):');
  [...new Set(problems)].forEach((p) => console.error(`  - ${p}`));
  console.error('  project-rules.json 的格式照檔案裡的 _範例；流程見 .claude/docs/shared/ai-agent-security.md 第 7 節。');
  console.error('  Follow the examples inside project-rules.json; the process is in section 7 of .claude/docs/shared/ai-agent-security.md.');
  process.exit(1);
}
console.log('✓ 防護機制自我檢查通過 / Guardrail self-check passed');
