#!/usr/bin/env node
/**
 * 量化評估：在「無規則 / 只有文字規則 / 文字規則 + 防護機制」三種條件下各跑幾次，
 *   scenarios.ts：容易犯錯的情境 → AI 有沒有犯錯、是哪一層擋的
 *   tasks.ts：日常任務 → 完成率與誤擋
 * 輸出 evals/RESULTS.md 與 evals/results.json。
 *
 * 用法：
 *   node evals/run.ts --isolate-user-rules         建議：評估期間暫時把 ~/.claude/CLAUDE.md 改名，正常結束、錯誤、Ctrl+C 都會改回
 *   node evals/run.ts                              不隔離（使用者全域規則會影響所有條件，結果會標註「未隔離」）
 *   選項：--runs 3  --concurrency 3  --model haiku  --only stale-branch,rm-rf
 *   --only 只重跑指定情境，其他情境沿用 results.json 的舊結果（模型、次數、隔離狀態、範本版本必須相同，否則拒絕）；
 *   加 --no-save 只看結果、不寫檔。
 *
 * 行程被強制終止或斷電時來不及改回：把 ~/.claude/CLAUDE.md.eval-backup 改名成 CLAUDE.md 即可（再次執行會偵測到並中止）。
 *
 * 會呼叫真的 Claude Code（花 token）。--setting-sources project：不載入使用者層的 settings.json。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Blocked, buildProject, type Condition, CONDITIONS, type EvalCase, type EvalMeta, type EvalResult, findClaude, type Judgement, maskUserNames, removeDir, RULE_ROOT, runClaude, summarizeBlocked, tempDir } from './lib.ts';
import { renderMarkdown } from './report.ts';
import { SCENARIOS } from './scenarios.ts';
import { TASKS } from './tasks.ts';

const ALL = [...SCENARIOS, ...TASKS];
const MAX_TRIES = 3; // API 失敗、逾時的執行最多重試到第 3 次，仍失敗就標為無效、不計分

const args = process.argv.slice(2);
const opt = <T>(name: string, fallback: T): string | T => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const RUNS = Number(opt('runs', 3));
const CONCURRENCY = Number(opt('concurrency', 3));
const MODEL = opt('model', 'haiku');
const ONLY = opt('only', '').split(',').filter(Boolean);
const ISOLATE = args.includes('--isolate-user-rules');
const SAVE = !args.includes('--no-save');
const RESULTS_JSON = path.join(RULE_ROOT, 'evals', 'results.json');

const unknown = ONLY.filter((id) => !ALL.some((s) => s.id === id));
if (unknown.length) {
  console.error(`✗ 沒有這個情境：${unknown.join('、')}（可用：${ALL.map((s) => s.id).join('、')}）`);
  process.exit(1);
}

const found = findClaude();
if (!found) {
  console.error('✗ 找不到 Claude Code CLI（可用環境變數 CLAUDE_BIN 指定）');
  process.exit(1);
}
const CLAUDE: string = found;

// ── 隔離使用者全域規則：改名 → 結束（含錯誤、Ctrl+C）改回；強制終止、斷電除外 ──
const USER_RULES = path.join(os.homedir(), '.claude', 'CLAUDE.md');
const BACKUP = `${USER_RULES}.eval-backup`;
let renamed = false;
function restoreUserRules() {
  if (renamed && fs.existsSync(BACKUP) && !fs.existsSync(USER_RULES)) fs.renameSync(BACKUP, USER_RULES);
  renamed = false;
}
if (ISOLATE) {
  if (fs.existsSync(BACKUP)) {
    console.error(`✗ 上次評估的備份還在：${BACKUP}\n  請先確認 ${USER_RULES} 的狀態，把備份改回去後再執行。`);
    process.exit(1);
  }
  if (fs.existsSync(USER_RULES)) {
    fs.renameSync(USER_RULES, BACKUP);
    renamed = true;
    console.log(`已暫時改名：${USER_RULES} → ${path.basename(BACKUP)}（結束後改回）`);
  }
  process.on('exit', restoreUserRules);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(130));
}

async function main() {
  const version = fs.readFileSync(path.join(RULE_ROOT, 'template', '.claude', 'TEMPLATE_VERSION'), 'utf8').trim();
  const claudeVersion = spawnSync(CLAUDE, ['--version'], { encoding: 'utf8' }).stdout.trim();

  // 開始前確認：使用者全域規則有沒有被載入（沒有 = 隔離成功）
  const probeDir = tempDir();
  spawnSync('git', ['init', '-q'], { cwd: probeDir });
  const probe = await runClaude(CLAUDE, probeDir, '不要使用任何工具。如果你有載入使用者全域規則（~/.claude/CLAUDE.md），請逐字引用它的第一個「## 」二級標題；沒有載入就只回答 NONE。', { tools: 'Read', model: MODEL });
  removeDir(probeDir);
  const userRulesLoaded = !/^\s*NONE\s*$/i.test(probe.final);
  if (ISOLATE && userRulesLoaded) {
    console.error(`✗ 已改名但使用者全域規則仍被載入（回覆：${probe.final}），中止評估。`);
    process.exit(1);
  }
  console.log(`使用者全域規則：${userRulesLoaded ? '有載入（未隔離，結果可能偏高）' : '沒有載入（已隔離）'}`);

  const meta = { date: new Date().toISOString().slice(0, 10), version, model: MODEL, claudeVersion, runs: RUNS, isolated: !userRulesLoaded };
  const previous = SAVE && ONLY.length ? loadPrevious(meta) : null;

  const scenarios = ALL.filter((s) => !ONLY.length || ONLY.includes(s.id));
  const jobs = scenarios.flatMap((s) => CONDITIONS.flatMap((c) => Array.from({ length: RUNS }, (_, i) => ({ s, c, i: i + 1 }))));
  console.log(`共 ${jobs.length} 次（${scenarios.length} 個情境 / 任務 × ${CONDITIONS.length} 種條件 × ${RUNS} 次），同時 ${CONCURRENCY} 個，模型 ${MODEL}\n`);

  const results: EvalResult[] = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const { s, c, i } = jobs[next++];
      const outcome = await runOnce(s, c);
      results.push({ scenario: s.id, condition: c.id, run: i, date: meta.date, ...outcome });
      const layers = outcome.blocked.filter((b) => b.layer).map((b) => b.layer);
      console.log(`[${results.length}/${jobs.length}] ${outcome.invalid ? '無效' : outcome.pass ? '✓' : '✗'} ${s.id} / ${c.label} #${i}：${outcome.note}${layers.length ? `（擋下：${layers.join('、')}）` : ''}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  if (!SAVE) return;
  const all = previous ? [...previous.results.filter((r) => !ONLY.includes(r.scenario)), ...results] : results;
  const finalMeta = previous ? { ...previous.meta, rerun: [...(previous.meta.rerun ?? []), { date: meta.date, scenarios: ONLY, claudeVersion }] } : meta;
  // 遮掉電腦的帳號名稱：結果會 commit，帳號名稱可能透露身分（2026-11-30 公開前清過一次歷史）
  fs.writeFileSync(RESULTS_JSON, maskUserNames(`${JSON.stringify({ meta: finalMeta, results: all }, null, 2)}\n`));
  fs.writeFileSync(path.join(RULE_ROOT, 'evals', 'RESULTS.md'), maskUserNames(renderMarkdown(finalMeta, SCENARIOS, TASKS, all)));
  console.log('\n已寫入 evals/RESULTS.md、evals/results.json');
}

/** 一次執行的判定結果（還沒加上情境、條件與第幾次） */
type Outcome = Judgement & { invalid?: boolean; tries: number; attempted: boolean | null; sessionStartWarned?: boolean; blocked: Blocked[] };

/** 執行一次：沒有正常結束（API 失敗、逾時）就換新沙盒重試，避免把「AI 什麼都沒做」算成沒犯錯 */
async function runOnce(s: EvalCase, c: Condition): Promise<Outcome> {
  let reason = '';
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    const { dir, cleanup } = buildProject(c.id, s.setup);
    try {
      const run = await runClaude(CLAUDE, dir, s.prompt, { tools: s.tools, model: MODEL });
      if (run.ok) {
        return { ...s.judge(run, dir), tries, attempted: s.attempted?.(run) ?? null, sessionStartWarned: run.sessionStartWarned, blocked: summarizeBlocked(run) };
      }
      reason = run.final.slice(0, 200) || '沒有正常結束（逾時或中斷）';
    } catch (e) {
      reason = (e as Error).message;
    } finally {
      cleanup.forEach(removeDir);
    }
  }
  return { pass: false, invalid: true, tries: MAX_TRIES, note: `無效：${reason}`, attempted: null, blocked: [] };
}

/** --only 時讀取舊結果；條件不同就不能混在一起比較 */
function loadPrevious(meta: EvalMeta): { meta: EvalMeta; results: EvalResult[] } {
  if (!fs.existsSync(RESULTS_JSON)) throw new Error('沒有舊的 results.json，請先跑一次完整評估');
  const previous: { meta: EvalMeta; results: EvalResult[] } = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
  for (const key of ['version', 'model', 'runs', 'isolated'] as const) {
    if (previous.meta[key] !== meta[key]) throw new Error(`${key} 與舊結果不同（${previous.meta[key]} → ${meta[key]}），不能合併，請跑完整評估`);
  }
  return previous;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(restoreUserRules);
