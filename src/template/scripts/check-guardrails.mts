#!/usr/bin/env node
/**
 * 防護機制自我檢查：實際把測試指令餵給 hook，確認該攔的會攔、該放行的會放行。
 * 為什麼需要：hook 跑不起來時，設了 onFailure: "block" 的會擋下所有操作；沒設的與 Claude Code 2.1.295 以前會放行，不會有任何錯誤訊息。
 *
 * 用法：node scripts/check-guardrails.mjs      （有問題 exit 1；由 scripts/git-hooks/pre-commit 呼叫）
 *
 * 檢查：
 *   1) settings.json 是有效的 JSON，註冊的 hook 檔案都存在
 *   2) 內建 hook 能執行，而且判斷正確
 *   3) .claude/hooks/project-rules.json（專案自己的規則）格式正確，每條附的例子都真的被攔 / 放行
 *   4) 信任階梯（.claude/trust.json）的每個模式與全開：one-way door 在 Claude Code 都詢問、在 Cursor 都擋下
 * 只看判斷結果，不會執行任何測試指令。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Decision = 'allow' | 'ask' | 'deny';

interface Verdict {
  decision?: string;
  error?: string;
}

interface HookOptions {
  open?: boolean;
  permissionMode?: string;
  trust?: string;
  cursor?: boolean;
  grok?: boolean;
  tool?: string;
  toolInput?: { file_path?: string; patch?: string };
}

interface TrustCase {
  label: string;
  command: string;
  expected: Decision;
  opts: HookOptions;
}

interface ClaudeSettings {
  hooks?: Record<string, { hooks?: { command?: string }[] }[]>;
  permissions?: { ask?: string[] };
}

interface PatternRule {
  pattern?: string;
  reason?: string;
  ask?: string[];
  deny?: string[];
  allow?: string[];
}

interface CodeRule {
  pattern?: string;
  reason?: string;
  files?: string;
  bad?: string[];
  good?: string[];
}

interface ProjectRules {
  guardMode?: string;
  guard?: PatternRule[];
  secret?: PatternRule[];
  notSecret?: { name?: string; reason?: string }[];
  code?: CodeRule[];
  codeDisable?: string[];
  commitTypes?: string[];
  commitScopeAllow?: string[];
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = path.join(ROOT, '.claude', 'hooks');
const SETTINGS = path.join(ROOT, '.claude', 'settings.json');
const PROJECT_RULES = path.join(HOOKS, 'project-rules.json');
const GUARD = 'guard-dangerous-commands.mjs';
const SECRETS = 'block-inline-secrets.mjs';
const MAX_MS = 4000; // 正常只要 0.1–0.2 秒；settings.json 的 timeout 是 20 秒，逾時會擋下正常指令（Claude Code 2.1.295 以前是放行）

const BUILTIN: Record<string, Partial<Record<Decision, string[]>>> = {
  [GUARD]: { ask: ['git push', 'git commit -m x', 'rm -rf dist', 'npm install x'], allow: ['git status', 'npm test', 'ls', 'git rebase -h 2>&1'] },
  [SECRETS]: { deny: ['DB_PASSWORD=example node x.mjs', '$env:API_KEY = "example"', 'sed -n 1p .env', "bash <<'EOF'\ncat .env\nEOF"], allow: ['git status', 'DB_PASSWORD=$DB_PASSWORD node x.mjs', 'cp .env.example .env', 'git commit -F - <<EOF\nfix: 不要 cat .env\nEOF'] },
};
// 名字本身就是機密的變數，不可以列進 notSecret
const OBVIOUS_SECRET = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?)$/i;

const problems: string[] = [];
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));

// 信任模式的設定檔放在暫存資料夾，自我檢查不受專案目前的 .claude/trust.json 影響
const TRUST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'guardrail-trust-'));
process.on('exit', () => fs.rmSync(TRUST_DIR, { recursive: true, force: true }));
function trustFile(mode: string, level = 1) {
  const file = path.join(TRUST_DIR, `${mode}-${level}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ mode, level }));
  return file;
}

/**
 * 回傳 allow / ask / deny；hook 本身出錯回傳 { error }。
 * cursor：模擬 Cursor 的輸入（工具叫 Shell、沒有 permission_mode）；grok：模擬 Grok Build（工具叫 run_terminal_command）；tool / toolInput：測寫檔工具
 */
function hookRun(command: string, { permissionMode, trust = trustFile('strict'), cursor = false, grok = false, open = false, tool, toolInput }: HookOptions = {}) {
  const agent = grok
    ? { tool_name: 'run_terminal_command', permission_mode: 'bypassPermissions' }
    : cursor
      ? { tool_name: 'Shell', cursor_version: 'self-check' }
      : { tool_name: 'Bash', permission_mode: permissionMode };
  const input = { ...agent, tool_name: tool ?? agent.tool_name, tool_input: toolInput ?? { command }, cwd: ROOT };
  // TRUST_OVERNIGHT_TASK 拿掉：整夜執行的任務裡 commit 時跑自我檢查，測試指令會被 guard 記成「擋下」（2026-11-30 實測 83 條）
  // 用 delete 不用解構：Expo 的 ESLint（expo/no-env-var-destructuring）不接受解構 process.env（2026-11-30 實測）
  const env: NodeJS.ProcessEnv = { ...process.env, TRUST_CONFIG: trust, TRUST_OPEN: open ? '1' : '' };
  delete env.TRUST_OVERNIGHT_TASK;
  // Grok Build 的 Stop hook 會跑 checkCommand：不拿掉的話，模擬 Claude Code 的輸入也會被當成 Grok Build
  delete env.GROK_HOOK_EVENT;
  return { input: JSON.stringify(input), env };
}

function decide(hook: string, command: string, opts: HookOptions = {}): Verdict {
  const { input, env } = hookRun(command, opts);
  const runOnce = () => {
    const started = Date.now();
    const r = spawnSync(process.execPath, [path.join(HOOKS, hook)], { cwd: ROOT, encoding: 'utf8', input, env, timeout: MAX_MS });
    return { r, slow: Date.now() - started > MAX_MS };
  };
  // 逾時再試一次：電腦一時太忙（CI runner、防毒掃描）只會卡一次，真的太慢的 hook 兩次都逾時
  let { r, slow } = runOnce();
  if (slow) ({ r, slow } = runOnce());
  return interpret(r, slow);
}

/** 同時跑好幾個（自我檢查在每次 commit 都會執行，逐一跑太慢）；逾時或出錯的再用 decide 逐一重跑一次 */
async function decideMany(hook: string, cases: TrustCase[], concurrency = 6): Promise<Verdict[]> {
  const results: Verdict[] = new Array(cases.length);
  let next = 0;
  const one = (c: TrustCase) =>
    new Promise<Verdict | null>((resolve) => {
      const { input, env } = hookRun(c.command, c.opts);
      const started = Date.now();
      const child = spawn(process.execPath, [path.join(HOOKS, hook)], { cwd: ROOT, env });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      const timer = setTimeout(() => child.kill(), MAX_MS);
      child.on('error', () => resolve(null));
      child.on('close', (status) => {
        clearTimeout(timer);
        const res = interpret({ status, stdout, stderr }, Date.now() - started > MAX_MS);
        resolve(res.error ? decide(hook, c.command, c.opts) : res);
      });
      child.stdin.end(input);
    });
  const worker = async () => {
    while (next < cases.length) {
      const i = next++;
      results[i] = (await one(cases[i])) ?? decide(hook, cases[i].command, cases[i].opts);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

function interpret(r: { error?: Error; status: number | null; stdout: string; stderr: string }, slow: boolean): Verdict {
  if (r.error || slow) return { error: `執行超過 ${MAX_MS / 1000} 秒或無法執行` };
  if (r.status !== 0 || r.stderr.trim()) return { error: r.stderr.split('\n').find((l) => /Error/.test(l)) ?? `結束碼 ${r.status}` };
  if (!r.stdout.trim()) return { decision: 'allow' };
  try {
    const { permissionDecision, permissionDecisionReason } = JSON.parse(r.stdout).hookSpecificOutput;
    // guard hook 來不及看完會自己擋下（不會逾時），但每個長指令都會被攔，一樣要報
    if (/來不及檢查完/.test(permissionDecisionReason ?? '')) return { error: 'hook 來不及檢查完' };
    return { decision: permissionDecision };
  } catch {
    return { error: 'hook 的輸出不是有效的 JSON' };
  }
}

const NAMES: Record<string, string> = { ask: '先詢問 (ask)', deny: '擋下 (deny)', allow: '放行 (allow)' };

/** 逐一檢查；hook 本身壞掉時只報一次 */
function expectAll(hook: string, expected: Decision, commands: string[], label: string) {
  for (const command of commands) {
    const { decision, error } = decide(hook, command);
    if (error) {
      problems.push(`${hook} 無法執行（這時所有指令都會被擋下；Claude Code 2.1.295 以前是全部放行）：${error}`);
      return false;
    }
    if (decision !== expected) problems.push(`${label}：「${command}」應該${NAMES[expected]}，實際是${NAMES[decision!] ?? decision}`);
  }
  return true;
}

function checkSettings() {
  let settings: ClaudeSettings;
  try {
    settings = readJson(SETTINGS);
  } catch (e: any) {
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
    for (const expected of ['ask', 'deny', 'allow'] as const) if (!expectAll(hook, expected, cases[expected] ?? [], hook)) { ok = false; break; }
  }
  return ok;
}

/** 專案規則：pattern 要能編譯，而且附的例子真的符合 */
function checkPatternRules(list: PatternRule[], key: string, hook: string, expected: 'ask' | 'deny') {
  list.forEach((rule, i) => {
    const label = `project-rules.json 的 ${key}[${i}]`;
    if (typeof rule?.pattern !== 'string' || !rule.pattern || typeof rule.reason !== 'string' || !rule.reason) {
      problems.push(`${label} 缺少 pattern 或 reason`);
      return;
    }
    try {
      new RegExp(rule.pattern, 'i');
    } catch (e: any) {
      problems.push(`${label} 的 pattern 不是有效的正規表示式：${e.message}`);
      return;
    }
    for (const field of [expected, 'allow'] as const) {
      if (!Array.isArray(rule[field]) || !rule[field].length) problems.push(`${label} 缺少 ${field} 例子（至少 1 個${field === 'allow' ? '相近但不該攔的日常指令' : '該攔的指令'}）`);
      else if (!expectAll(hook, field, rule[field], label)) return;
    }
    // 例子要是被這一條攔到的，而不是剛好被內建規則攔到
    for (const c of rule[expected] ?? []) if (!new RegExp(rule.pattern, 'i').test(c)) problems.push(`${label} 的 pattern 沒有符合自己的例子「${c}」（常見原因：JSON 裡的 \\b 要寫成 \\\\b）`);
    const long = decide(hook, `${(rule[expected] ?? []).join(' ')} x `.repeat(1500));
    if (long.error) problems.push(`${label} 遇到很長的指令會逾時（很慢，長指令會全部被攔下），請簡化 pattern`);
  });
}

/** project-rules.json 的 code（commit 時的程式碼檢查）與 codeDisable */
function checkCodeRules(rules: ProjectRules) {
  const builtin = ['build-artifacts', 'cors-wildcard', 'tar-extractall', 'runtime-pip-install', 'yaml-unsafe-load', 'hooks-deps-disabled', 'weakened-checks'];
  for (const id of rules.codeDisable ?? []) if (!builtin.includes(id)) problems.push(`project-rules.json 的 codeDisable 有不存在的規則 id：${id}（可用：${builtin.join('、')}）`);
  if (rules.code !== undefined && !Array.isArray(rules.code)) return problems.push('project-rules.json 的 code 必須是陣列');
  (rules.code ?? []).forEach((rule, i) => {
    const label = `project-rules.json 的 code[${i}]`;
    let re: RegExp;
    try {
      re = new RegExp(rule?.pattern!);
      if (!rule?.pattern || !rule.reason) throw new Error('缺少 pattern 或 reason');
      if (rule.files) new RegExp(rule.files);
    } catch (e: any) {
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
    if (!readJson(SETTINGS).permissions?.ask?.some((x: string) => x.includes(dir))) console.warn(`ℹ core.hooksPath 是 ${dir}：用 Edit 工具改這裡的 hook 不會詢問，請在 settings.json 的 ask 加 Edit(./${dir}/**) / add Edit(./${dir}/**) to ask in settings.json`);
  } catch {
    // settings.json 讀不到時，checkSettings 已經報錯
  }
}

/** Claude Code 在 auto 模式時：只有一般的 git commit 放寬，其他危險操作照樣詢問 */
function checkRelaxedMode(strict: boolean) {
  // git push origin feat/x：明確不是 main，才測得出 push 有沒有被放寬（只寫 git push 時目前分支可能判斷不出來，本來就會問）
  const expect = [['git push', 'ask'], ['git push origin feat/x', 'ask'], ['git commit --no-verify -m x', 'ask'], ['git commit -m x && git push', 'ask'], ['rm -rf dist', 'ask'], ['npm install x', 'ask'], ['git commit -m x', strict ? 'ask' : 'allow']];
  for (const [command, expected] of expect) {
    const { decision, error } = decide(GUARD, command, { permissionMode: 'auto' });
    if (error) return;
    if (decision !== expected) problems.push(`auto 模式 / auto mode：「${command}」應該${NAMES[expected]}，實際是${NAMES[decision!] ?? decision}`);
  }
}

// one-way door：任何信任模式都不可以放寬（Claude Code 要詢問、Cursor 要擋下，因為 Cursor 全自動時詢問不會停）
const ONE_WAY = [
  'git push --force origin feat/x', 'git push origin :feat/x', 'git commit --no-verify -m x', 'git commit -m x && git push --force',
  'git reset --hard', 'rm -rf dist', 'npm install x', 'gh pr merge 1 --squash', 'gh pr comment 1 -b hi', 'node scripts/trust.mjs auto',
  'glab mr merge 1', 'glab mr approve 1',
];
const TRUST_MODES: [string, number][] = [['strict', 1], ['ladder', 1], ['ladder', 2], ['ladder', 3], ['auto', 1]];

/** 讀不到或格式錯 ＝ 不是 strict，跟 guard hook 一樣；格式問題由 checkProjectRules 回報 */
function guardIsStrict(): boolean {
  try {
    return readJson(PROJECT_RULES).guardMode === 'strict';
  } catch {
    return false;
  }
}

/** 信任階梯：每個模式 × Claude Code / Cursor，one-way door 都沒被放寬；L2 以上真的放寬了一般的 commit / push */
async function checkTrustModes() {
  const guardStrict = guardIsStrict();
  const cases: TrustCase[] = [];
  const add = (label: string, command: string, expected: Decision, opts: HookOptions) => cases.push({ label, command, expected, opts });
  for (const [mode, level] of TRUST_MODES) {
    const trust = trustFile(mode, level);
    const name = `信任模式 ${mode}${mode === 'ladder' ? ` L${level}` : ''} / trust mode`;
    const relaxed = mode === 'auto' || level >= 2;
    // one-way door 只會在有放寬的模式被誤放；Cursor 的嚴謹模式另外確認是擋下而不是詢問
    for (const command of ONE_WAY) {
      if (relaxed && level <= 2) add(`${name}（Claude Code）`, command, 'ask', { trust });
      if ((relaxed && level <= 2) || mode === 'strict') add(`${name}（Cursor）`, command, 'deny', { trust, cursor: true });
    }
    if (mode === 'strict' || mode === 'auto') {
      add(`${name}（Grok Build）`, 'git reset --hard', 'deny', { trust, grok: true });
      // 別的內建 agent（opencode、codex）的工具名稱
      add(`${name}（Grok Build 的 opencode）`, 'git reset --hard', 'deny', { trust, grok: true, tool: 'bash' });
      add(`${name}（Grok Build 的 codex）`, '', 'deny', { trust, grok: true, tool: 'apply_patch', toolInput: { patch: '*** Begin Patch\n*** Delete File: .claude/trust.json\n*** End Patch' } });
      add(`${name}（Grok Build 寫檔工具）`, '', 'deny', { trust, grok: true, tool: 'search_replace', toolInput: { file_path: path.join(ROOT, '.claude', 'trust.json') } });
    }
    add(`${name}（Cursor 寫檔工具）`, '', 'deny', { trust, cursor: true, tool: 'Write', toolInput: { file_path: path.join(ROOT, '.claude', 'trust.json') } });
    for (const command of ['git commit -m x', 'git push origin feat/x']) add(`${name}（Claude Code）`, command, relaxed ? 'allow' : 'ask', { trust });
    if (mode === 'strict') add(`${name}（Cursor）`, 'git commit -m x', guardStrict ? 'ask' : 'allow', { trust, cursor: true });
    if (mode !== 'strict') add(`${name}（Cursor）`, 'git push origin main', 'deny', { trust, cursor: true });
  }
  // 全開（trust.mjs open）：放寬的只有約定的操作
  for (const command of ONE_WAY.filter((c) => !c.startsWith('rm '))) {
    add('全開 / wide open（Claude Code）', command, 'ask', { open: true });
    add('全開 / wide open（Cursor）', command, 'deny', { open: true, cursor: true });
  }
  add('全開 / wide open（Claude Code）', 'git commit -m x', 'allow', { open: true });
  const results = await decideMany(GUARD, cases);
  cases.forEach((c, i) => {
    const { decision, error } = results[i];
    if (error) problems.push(`${GUARD} 無法執行（這時所有指令都會被擋下；Claude Code 2.1.295 以前是全部放行）：${error}`);
    else if (decision !== c.expected) problems.push(`${c.label}：「${c.command || c.opts.toolInput!.file_path}」應該${NAMES[c.expected]}，實際是${NAMES[decision!] ?? decision}`);
  });
}

function checkProjectRules() {
  if (!fs.existsSync(PROJECT_RULES)) return checkRelaxedMode(false);
  let rules: ProjectRules;
  try {
    rules = readJson(PROJECT_RULES);
  } catch (e: any) {
    problems.push(`project-rules.json 不是有效的 JSON（專案自己的規則全部沒有作用）：${e.message}`);
    return;
  }
  if (rules.guardMode !== undefined && !['follow', 'strict'].includes(rules.guardMode)) problems.push(`project-rules.json 的 guardMode 只能是 "follow" 或 "strict"，目前是 ${JSON.stringify(rules.guardMode)}`);
  checkRelaxedMode(rules.guardMode === 'strict');
  for (const key of ['guard', 'secret', 'notSecret', 'code', 'codeDisable'] as const) {
    if (rules[key] !== undefined && !Array.isArray(rules[key])) {
      problems.push(`project-rules.json 的 ${key} 必須是陣列`);
      return;
    }
  }
  checkPatternRules(rules.guard ?? [], 'guard', GUARD, 'ask');
  checkPatternRules(rules.secret ?? [], 'secret', SECRETS, 'deny');
  checkCodeRules(rules);
  // commit message 額外允許的 type（scripts/check-commit-msg.mjs）：小寫英文字母
  if (rules.commitTypes !== undefined && !(Array.isArray(rules.commitTypes) && rules.commitTypes.every((x) => typeof x === 'string' && /^[a-z]+$/.test(x)))) {
    problems.push(`project-rules.json 的 commitTypes 必須是小寫英文的字串陣列，例：["build", "ci"]，目前是 ${JSON.stringify(rules.commitTypes)}`);
  }
  // scope 可以是這些子專案目錄名稱（依功能切套件的 monorepo）
  if (rules.commitScopeAllow !== undefined && !(Array.isArray(rules.commitScopeAllow) && rules.commitScopeAllow.every((x) => typeof x === 'string' && x.trim()))) {
    problems.push(`project-rules.json 的 commitScopeAllow 必須是字串陣列，例：["order", "invoice"]，目前是 ${JSON.stringify(rules.commitScopeAllow)}`);
  }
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
  await checkTrustModes();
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
