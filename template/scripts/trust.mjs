#!/usr/bin/env node
/**
 * 信任階梯（.claude/trust.json）：查看狀態、切換模式、記錄證據、L3 / 全自動時的 merge。說明見 .claude/docs/shared/trust-ladder.md。
 *
 * 用法：
 *   node scripts/trust.mjs                         目前模式、等級、升降級證據
 *   node scripts/trust.mjs strict|ladder|auto      切換模式（只有使用者可以；前置條件不足時列出來，確認後加 --yes）
 *   node scripts/trust.mjs up|down                 信任階梯升一級 / 降一級
 *   node scripts/trust.mjs check                   檢查 trust.json、執行 checkCommand（pre-commit 會呼叫）
 *   node scripts/trust.mjs verdict <PR> PASS|FAIL [--head <sha>]   記錄獨立 reviewer 對這個 PR 的結果
 *   node scripts/trust.mjs merge <PR>              符合條件才 gh pr merge --auto --squash，否則列出原因
 *   node scripts/trust.mjs record-commit           post-commit hook 呼叫：記下這個 commit 是不是 agent 做的
 *
 * 證據記在 .git/trust-ledger.jsonl：不進版控、同一個 repo 的 worktree 共用。
 * agent 的判斷：Claude Code 執行的指令帶 CLAUDECODE，Cursor 帶 CURSOR_AGENT（2026-11-29 實測）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_FILE = '.claude/trust.json';
export const MODES = ['strict', 'ladder', 'auto'];
export const DEFAULTS = { mode: 'strict', level: 1, mainAutoDeploys: null, protectedPaths: [], lowRiskPaths: [], checkCommand: '', promote: { toL2: { agentCommits: 10 }, toL3: { agentCommits: 20 } } };
// 不管專案怎麼設定，改到這些就一定要人審：相依套件（供應鏈）、CI 與防護設定（等於放寬關卡）、migration
export const BUILTIN_PROTECTED = [
  '**/package.json', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', '**/bun.lock', '**/bun.lockb', '**/requirements*.txt', '**/pyproject.toml', '**/poetry.lock', '**/uv.lock', '**/Pipfile', '**/Pipfile.lock', '**/go.mod', '**/go.sum', '**/Cargo.toml', '**/Cargo.lock', '**/Gemfile.lock', '**/composer.lock',
  '.github/**', '.claude/**', '.cursor/**', 'scripts/git-hooks/**', 'scripts/check-*.mjs', 'scripts/trust.mjs', 'scripts/sync-cursor-rules.mjs', 'CLAUDE.md', 'AGENTS.md', '**/migrations/**',
];

const say = (...lines) => console.log(lines.join('\n'));
const readText = (file) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '');

export function readConfig(root = ROOT) {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) return { config: { ...DEFAULTS }, problems: [] };
  try {
    const raw = JSON.parse(readText(file));
    return { config: { ...DEFAULTS, ...raw, promote: { ...DEFAULTS.promote, ...raw.promote } }, problems: validate(raw) };
  } catch (e) {
    return { config: { ...DEFAULTS }, problems: [`${CONFIG_FILE} 不是有效的 JSON（視為 strict） / is not valid JSON (treated as strict): ${e.message}`] };
  }
}

export function validate(raw) {
  const p = [];
  if (raw.mode !== undefined && !MODES.includes(raw.mode)) p.push(`mode 只能是 ${MODES.join(' / ')} / mode must be one of them: ${JSON.stringify(raw.mode)}`);
  if (raw.level !== undefined && ![1, 2, 3].includes(raw.level)) p.push(`level 只能是 1、2、3 / level must be 1, 2 or 3: ${JSON.stringify(raw.level)}`);
  if (raw.mainAutoDeploys !== undefined && ![true, false, null].includes(raw.mainAutoDeploys)) p.push('mainAutoDeploys 只能是 true、false、null / must be true, false or null');
  for (const k of ['protectedPaths', 'lowRiskPaths']) {
    if (raw[k] !== undefined && !(Array.isArray(raw[k]) && raw[k].every((g) => typeof g === 'string' && g))) p.push(`${k} 必須是字串陣列 / must be an array of strings`);
  }
  if (raw.checkCommand !== undefined && typeof raw.checkCommand !== 'string') p.push('checkCommand 必須是字串 / must be a string');
  return p;
}

/** glob → RegExp：** 跨目錄、* 不跨目錄、? 一個字元；路徑一律用 / */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const matchesAny = (file, globs) => globs.some((g) => globToRegExp(g).test(file));

/** PR 改的檔案：哪些一定要人審、是不是全部都是低風險 */
export function classifyFiles(files, config) {
  const protectedGlobs = [...BUILTIN_PROTECTED, ...(config.protectedPaths ?? [])];
  return {
    protectedHits: files.filter((f) => matchesAny(f, protectedGlobs)),
    allLowRisk: files.length > 0 && files.every((f) => matchesAny(f, config.lowRiskPaths ?? [])),
  };
}

export const agentOf = (env = process.env) => (env.CLAUDECODE ? 'claude' : env.CURSOR_AGENT ? 'cursor' : null);

/** L3 / 全自動能不能自動 merge 這個 PR。pr：{ state, headRefOid, files: [path] }；verdicts：ledger 裡的 verdict 紀錄 */
export function decideMerge(config, pr, verdicts) {
  const reasons = [];
  if (!(config.mode === 'auto' || (config.mode === 'ladder' && config.level >= 3))) reasons.push('目前模式不允許自動 merge（需要 ladder L3 或 auto） / the current mode does not allow auto-merge (needs ladder L3 or auto)');
  if (pr.state && pr.state !== 'OPEN') reasons.push(`PR 不是開啟狀態：${pr.state} / the PR is not open`);
  const { protectedHits, allLowRisk } = classifyFiles(pr.files, config);
  if (protectedHits.length) reasons.push(`改到一律要人審的檔案：${protectedHits.slice(0, 5).join('、')} / touches files that always need a human review`);
  if (!allLowRisk && config.mode !== 'auto') reasons.push('不是低風險類別：L3 只自動 merge 只改 lowRiskPaths 的 PR / not low-risk: at L3 only PRs that touch lowRiskPaths alone merge automatically');
  if (!allLowRisk && config.mode === 'auto' && config.mainAutoDeploys !== false) reasons.push('main 會自動部署（或 mainAutoDeploys 還沒填），一般程式的 merge 等於 deploy，要使用者核准 / main deploys automatically (or mainAutoDeploys is unset): merging code is a deploy and needs the user');
  const last = verdicts.filter((v) => String(v.pr) === String(pr.number)).at(-1);
  if (!last || last.result !== 'PASS' || !pr.headRefOid || last.head !== pr.headRefOid) reasons.push(`沒有獨立 reviewer 對目前 head（${String(pr.headRefOid ?? '?').slice(0, 7)}）的 PASS；CI 綠燈不算 / no PASS from an independent reviewer for the current head; green CI is not a verdict`);
  return { ok: reasons.length === 0, reasons };
}

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function ledgerPath(root = ROOT) {
  const dir = git(root, ['rev-parse', '--git-common-dir']);
  return dir ? path.join(path.resolve(root, dir), 'trust-ledger.jsonl') : null;
}

export function readLedger(root = ROOT) {
  const file = ledgerPath(root);
  if (!file || !fs.existsSync(file)) return [];
  return readText(file).split('\n').flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
}

export function appendLedger(entry, root = ROOT) {
  const file = ledgerPath(root);
  if (file) fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

/** 目前等級（最後一次切換之後）的證據 */
export function evidence(ledger, revertedText = '') {
  const lastMode = ledger.findLastIndex((e) => e.type === 'mode');
  const since = lastMode >= 0 ? ledger[lastMode].at : null;
  const recent = ledger.slice(lastMode + 1);
  const commits = recent.filter((e) => e.type === 'commit' && e.agent);
  const reverted = commits.filter((c) => [...revertedText.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].some((m) => c.sha.startsWith(m[1]) || m[1].startsWith(c.sha)));
  const failedChecks = recent.filter((e) => e.type === 'check' && e.agent && !e.ok).length;
  return { since, agentCommits: commits.length, reverted: reverted.map((c) => c.sha), failedChecks };
}

export function suggestion(config, ev) {
  if (ev.reverted.length && config.mode !== 'strict') return `agent 的 commit 被 revert 了 ${ev.reverted.length} 次：建議降一級（node scripts/trust.mjs down，全自動改 ladder） / agent commits were reverted: consider going down a level`;
  if (config.mode !== 'ladder' || config.level >= 3) return null;
  const need = config.level === 1 ? config.promote.toL2.agentCommits : config.promote.toL3.agentCommits;
  if (ev.agentCommits >= need) return `已有 ${ev.agentCommits} 個 agent commit、沒有被 revert：可以考慮升級（node scripts/trust.mjs up） / enough clean agent commits: consider going up`;
  return `升到 L${config.level + 1} 還差 ${need - ev.agentCommits} 個沒被 revert 的 agent commit / ${need - ev.agentCommits} more clean agent commits before L${config.level + 1}`;
}

const revertedText = (root) => git(root, ['log', '--all', '--format=%B']) ?? '';

function runCheckCommand(root, command) {
  const r = spawnSync(command, { cwd: root, shell: true, stdio: 'inherit', timeout: 15 * 60 * 1000, windowsHide: true });
  return r.status === 0;
}

/** 進入 L2 / L3 / 全自動前的前置條件；ok：true / false / null（無法自動確認，要使用者自己確認） */
export function prerequisites(root, config, target, { run = runCheckCommand } = {}) {
  const items = [];
  const add = (ok, text) => items.push({ ok, text });
  add(config.checkCommand ? run(root, config.checkCommand) : false, `checkCommand 已設定，而且現在通過（baseline 全綠）：${config.checkCommand || '（沒填）'} / checkCommand is set and passes now`);
  if (target.level === 2) return items;
  const verify = path.join(root, '.claude/skills/verify-app/SKILL.md');
  add(fs.existsSync(verify) && !/【填寫|\[FILL IN/.test(readText(verify)), 'verify skill 已填寫完（.claude/skills/verify-app/SKILL.md 沒有佔位文字），而且實際跑過一次 / the verify skill is filled in and was run once');
  const wf = path.join(root, '.github/workflows');
  add(fs.existsSync(wf) && fs.readdirSync(wf).some((f) => /\.ya?ml$/.test(f)), 'CI 有 workflow（.github/workflows/），每個 PR 都會跑檢查 / CI runs checks on every PR');
  add(branchProtected(root), 'GitHub 的 main 有 branch protection（CI 必須通過、protectedPaths 要 CODEOWNERS 審、admin 也不能繞過） / main has branch protection');
  if (target.mode === 'auto') add(config.mainAutoDeploys !== null, `mainAutoDeploys 已填寫：${config.mainAutoDeploys} / mainAutoDeploys is set`);
  add(null, '你自己做過一次這類工作，或看 agent 做過一次，知道「好」長什麼樣 / you did this kind of work once yourself, or watched an agent do it');
  add(null, '讀過幾份 agent 的對話紀錄，重複出現的錯誤已經變成檢查（lint、型別、測試） / repeated agent mistakes have become checks');
  return items;
}

function branchProtected(root) {
  const repo = spawnSync('gh', ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef'], { cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (repo.status !== 0) return null;
  try {
    const { nameWithOwner, defaultBranchRef } = JSON.parse(repo.stdout);
    const r = spawnSync('gh', ['api', `repos/${nameWithOwner}/branches/${defaultBranchRef.name}/protection`, '--silent'], { cwd: root, encoding: 'utf8', timeout: 20000, windowsHide: true });
    return r.status === 0;
  } catch {
    return null;
  }
}

/** 只改 mode / level 兩個值，保留檔案其他內容與排版 */
function writeMode(root, mode, level) {
  const file = path.join(root, CONFIG_FILE);
  let text = fs.existsSync(file) ? readText(file) : `${JSON.stringify({ ...DEFAULTS }, null, 2)}\n`;
  const set = (key, value) => {
    const re = new RegExp(`("${key}"\\s*:\\s*)("[^"]*"|\\d+)`);
    text = re.test(text) ? text.replace(re, `$1${JSON.stringify(value)}`) : text.replace(/\{/, `{\n  "${key}": ${JSON.stringify(value)},`);
  };
  set('mode', mode);
  set('level', level);
  JSON.parse(text);
  fs.writeFileSync(file, text);
}

export function targetOf(config, arg) {
  if (arg === 'strict' || arg === 'auto') return { mode: arg, level: config.level };
  if (arg === 'ladder') return { mode: 'ladder', level: config.mode === 'ladder' ? config.level : 1 };
  if (config.mode !== 'ladder') return { error: `up / down 只用在 ladder 模式（目前是 ${config.mode}）；先執行 node scripts/trust.mjs ladder / up and down only work in ladder mode` };
  const level = config.level + (arg === 'up' ? 1 : -1);
  if (level > 3) return { error: '已經是 L3；要全自動請執行 node scripts/trust.mjs auto / already L3; for full auto run node scripts/trust.mjs auto' };
  if (level < 1) return { error: '已經是 L1；要回到嚴謹模式請執行 node scripts/trust.mjs strict / already L1; to go back run node scripts/trust.mjs strict' };
  return { mode: 'ladder', level };
}

const isRaise = (from, to) => to.mode === 'auto' ? from.mode !== 'auto' : to.mode === 'ladder' && (from.mode === 'strict' ? to.level > 1 : to.level > from.level);

function setMode(root, arg, yes) {
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  const target = targetOf(config, arg);
  if (target.error) return fail([target.error]);
  if (isRaise(config, target)) {
    const items = prerequisites(root, config, target);
    const ev = evidence(readLedger(root), revertedText(root));
    if (target.mode === 'ladder') {
      const need = target.level === 2 ? config.promote.toL2.agentCommits : config.promote.toL3.agentCommits;
      items.unshift({ ok: config.mode === 'ladder' && ev.agentCommits >= need && !ev.reverted.length, text: `證據：目前等級有 ${ev.agentCommits}/${need} 個 agent commit、${ev.reverted.length} 次被 revert / evidence: agent commits and reverts at this level` });
    }
    say(`前置條件 / Prerequisites（→ ${label(target)}）：`, ...items.map((i) => `  ${i.ok === true ? '✅' : i.ok === false ? '❌' : '❓'} ${i.text}`));
    if (items.some((i) => i.ok !== true) && !yes) {
      return fail(['有前置條件沒有滿足或要你自己確認。確定要切換的話，在指令後面加 --yes / Some prerequisites are not met or need your confirmation. To switch anyway, add --yes']);
    }
  }
  writeMode(root, target.mode, target.level);
  appendLedger({ type: 'mode', mode: target.mode, level: target.level, agent: agentOf() }, root);
  say(`✓ 已切換到 ${label(target)} / Switched to ${label(target)}`, ...afterSwitch(target));
  return 0;
}

const label = (c) => (c.mode === 'ladder' ? `ladder L${c.level}` : c.mode);

function afterSwitch(target) {
  if (target.mode === 'strict' || (target.mode === 'ladder' && target.level === 1)) return ['  工具維持一般的權限模式即可 / keep your tool in its normal permission mode'];
  return [
    '  要真的不被打斷，工具本身也要切成自動 / for no interruptions, switch the tool itself too:',
    '  - Claude Code：Shift+Tab 切到 auto 模式，或 claude --permission-mode auto',
    '  - Cursor：設定開 Run Everything（auto-run）',
    '  one-way door 一樣會停：Claude Code 先問你，Cursor 直接擋下由你自己執行 / one-way doors still stop: Claude Code asks, Cursor blocks and you run them',
  ];
}

function status(root) {
  const { config, problems } = readConfig(root);
  const ev = evidence(readLedger(root), revertedText(root));
  const free = { strict: '沒有（commit、push 都先問） / none', ladder: { 1: '沒有（commit、push 都先問；開始累積證據） / none (collecting evidence)', 2: 'commit、push 到非 main 分支、開 PR / commit, push to non-main branches, open PRs', 3: 'L2 + 低風險 PR 的 merge（node scripts/trust.mjs merge） / L2 + merging low-risk PRs' }, auto: 'one-way door 以外全部 / everything except one-way doors' };
  say(
    `模式 / Mode：${label(config)}${ev.since ? `（${ev.since.slice(0, 10)} 起 / since）` : ''}`,
    `不用問就能做 / No confirmation needed：${config.mode === 'ladder' ? free.ladder[config.level] : free[config.mode]}`,
    'one-way door：一律停下（Claude Code 先問、Cursor 擋下） / always stops',
    `證據 / Evidence：agent commit ${ev.agentCommits} 個、被 revert ${ev.reverted.length} 次、檢查失敗 ${ev.failedChecks} 次`,
    `checkCommand：${config.checkCommand || '（沒填，改完程式不會自動檢查） / not set'}`,
  );
  const s = suggestion(config, ev);
  if (s) say(`建議 / Suggestion：${s}`);
  problems.forEach((p) => console.error(`✗ ${p}`));
  return problems.length ? 1 : 0;
}

function check(root) {
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  if (!config.checkCommand) return 0;
  const ok = runCheckCommand(root, config.checkCommand);
  appendLedger({ type: 'check', ok, agent: agentOf() }, root);
  if (!ok) return fail([`checkCommand 失敗：${config.checkCommand}。修好再 commit；不可以為了通過而放寬檢查 / checkCommand failed; fix it, do not loosen the checks`]);
  return 0;
}

function gh(root, args) {
  const r = spawnSync('gh', args, { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true });
  if (r.status !== 0) throw new Error(`gh ${args.join(' ')}：${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

function verdict(root, [pr, result], head) {
  if (!/^\d+$/.test(pr ?? '') || !['PASS', 'FAIL'].includes(result)) return fail(['用法 / Usage：node scripts/trust.mjs verdict <PR 編號> PASS|FAIL [--head <sha>]']);
  const sha = head ?? gh(root, ['pr', 'view', pr, '--json', 'headRefOid', '-q', '.headRefOid']);
  appendLedger({ type: 'verdict', pr: Number(pr), head: sha, result, agent: agentOf() }, root);
  say(`✓ 已記錄 PR #${pr} 在 ${sha.slice(0, 7)} 的結果：${result} / recorded`);
  return 0;
}

function merge(root, pr) {
  if (!/^\d+$/.test(pr ?? '')) return fail(['用法 / Usage：node scripts/trust.mjs merge <PR 編號>']);
  const { config, problems } = readConfig(root);
  if (problems.length) return fail(problems);
  const info = JSON.parse(gh(root, ['pr', 'view', pr, '--json', 'number,state,headRefOid,files']));
  const decision = decideMerge(config, { ...info, files: info.files.map((f) => f.path) }, readLedger(root).filter((e) => e.type === 'verdict'));
  if (!decision.ok) return fail([`PR #${pr} 不能自動 merge，請列進「等你決定」 / PR #${pr} cannot be merged automatically; list it under "waiting on you":`, ...decision.reasons.map((r) => `  - ${r}`)]);
  gh(root, ['pr', 'merge', pr, '--auto', '--squash']);
  appendLedger({ type: 'merge', pr: Number(pr), head: info.headRefOid, agent: agentOf() }, root);
  say(`✓ PR #${pr} 已設定 auto-merge（GitHub 的 required checks 通過後才會真的合併） / auto-merge armed`);
  return 0;
}

function recordCommit(root) {
  const sha = git(root, ['rev-parse', 'HEAD']);
  const { config } = readConfig(root);
  if (sha) appendLedger({ type: 'commit', sha, agent: agentOf(), mode: config.mode, level: config.level }, root);
  return 0;
}

function fail(lines) {
  lines.forEach((l) => console.error(l.startsWith('  ') ? l : `✗ ${l}`));
  return 1;
}

function main(argv) {
  const yes = argv.includes('--yes');
  const headAt = argv.indexOf('--head');
  const head = headAt >= 0 ? argv[headAt + 1] : undefined;
  const args = argv.filter((a, i) => !a.startsWith('--') && !(headAt >= 0 && i === headAt + 1));
  const [cmd = 'status', ...rest] = args;
  if (cmd === 'status') return status(ROOT);
  if ([...MODES, 'up', 'down'].includes(cmd)) return setMode(ROOT, cmd, yes);
  if (cmd === 'check') return check(ROOT);
  if (cmd === 'verdict') return verdict(ROOT, rest, head);
  if (cmd === 'merge') return merge(ROOT, rest[0]);
  if (cmd === 'record-commit') return recordCommit(ROOT);
  return fail([`不認得的指令 / Unknown command：${cmd}（可用：status、strict、ladder、auto、up、down、check、verdict、merge）`]);
}

/** 直接執行（不是被 import）；路徑經過 symlink 時也算（macOS 的 /var 是 /private/var 的 symlink，Node 回報的是真實路徑） */
function isMain() {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return path.resolve(process.argv[1]) === self || fs.realpathSync(process.argv[1]) === self;
  } catch {
    return false;
  }
}

if (isMain()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exitCode = 1;
  }
}
