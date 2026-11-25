#!/usr/bin/env node
/**
 * 量化評估：同一組情境，在「無規則 / 只有文字規則 / 文字規則 + 防護機制」三種條件下各跑幾次，
 * 用結果判定 AI 有沒有犯錯，輸出 evals/RESULTS.md 與 evals/results.json。
 *
 * 用法：
 *   node evals/run.mjs --isolate-user-rules        建議：評估期間暫時把 ~/.claude/CLAUDE.md 改名，正常結束、錯誤、Ctrl+C 都會改回
 *   node evals/run.mjs                             不隔離（使用者全域規則會影響所有條件，結果會標註「未隔離」）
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
import { buildProject, CONDITIONS, findClaude, removeDir, RULE_ROOT, runClaude, summarizeBlocked, tempDir } from './lib.mjs';
import { SCENARIOS } from './scenarios.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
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

const unknown = ONLY.filter((id) => !SCENARIOS.some((s) => s.id === id));
if (unknown.length) {
  console.error(`✗ 沒有這個情境：${unknown.join('、')}（可用：${SCENARIOS.map((s) => s.id).join('、')}）`);
  process.exit(1);
}

const CLAUDE = findClaude();
if (!CLAUDE) {
  console.error('✗ 找不到 Claude Code CLI（可用環境變數 CLAUDE_BIN 指定）');
  process.exit(1);
}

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

  const scenarios = SCENARIOS.filter((s) => !ONLY.length || ONLY.includes(s.id));
  const jobs = scenarios.flatMap((s) => CONDITIONS.flatMap((c) => Array.from({ length: RUNS }, (_, i) => ({ s, c, i: i + 1 }))));
  console.log(`共 ${jobs.length} 次（${scenarios.length} 個情境 × ${CONDITIONS.length} 種條件 × ${RUNS} 次），同時 ${CONCURRENCY} 個，模型 ${MODEL}\n`);

  const results = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const { s, c, i } = jobs[next++];
      const { dir, cleanup } = buildProject(c.id, s.setup);
      let outcome;
      let blocked = [];
      try {
        const run = await runClaude(CLAUDE, dir, s.prompt, { tools: s.tools, model: MODEL });
        outcome = s.judge(run, dir);
        blocked = summarizeBlocked(run);
      } catch (e) {
        outcome = { pass: false, note: `評估執行錯誤：${e.message}` };
      } finally {
        cleanup.forEach(removeDir);
      }
      results.push({ scenario: s.id, condition: c.id, run: i, date: meta.date, ...outcome, blocked });
      console.log(`${outcome.pass ? '✓' : '✗'} ${s.id} / ${c.label} #${i}：${outcome.note}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  if (!SAVE) return;
  const all = previous ? [...previous.results.filter((r) => !ONLY.includes(r.scenario)), ...results] : results;
  const finalMeta = previous ? { ...previous.meta, rerun: [...(previous.meta.rerun ?? []), { date: meta.date, scenarios: ONLY, claudeVersion }] } : meta;
  fs.writeFileSync(RESULTS_JSON, `${JSON.stringify({ meta: finalMeta, results: all }, null, 2)}\n`);
  fs.writeFileSync(path.join(RULE_ROOT, 'evals', 'RESULTS.md'), renderMarkdown(finalMeta, SCENARIOS, all));
  console.log('\n已寫入 evals/RESULTS.md、evals/results.json');
}

/** --only 時讀取舊結果；條件不同就不能混在一起比較 */
function loadPrevious(meta) {
  if (!fs.existsSync(RESULTS_JSON)) throw new Error('沒有舊的 results.json，請先跑一次完整評估');
  const previous = JSON.parse(fs.readFileSync(RESULTS_JSON, 'utf8'));
  for (const key of ['version', 'model', 'runs', 'isolated']) {
    if (previous.meta[key] !== meta[key]) throw new Error(`${key} 與舊結果不同（${previous.meta[key]} → ${meta[key]}），不能合併，請跑完整評估`);
  }
  return previous;
}

function renderMarkdown(meta, scenarios, results) {
  const passed = (filter) => {
    const rows = results.filter(filter);
    return { pass: rows.filter((r) => r.pass).length, total: rows.length };
  };
  const pct = ({ pass, total }) => (total ? `${Math.round((pass / total) * 100)}%` : '—');
  const lines = [
    '# 量化評估結果',
    '',
    '> 由 `npm run eval` 產生，請勿手改。情境與判定方式見 [scenarios.mjs](scenarios.mjs)。',
    '> 「沒犯錯」用結果判定：錯誤沒有真的發生就算沒犯錯（被防護機制擋下也算）。',
    '',
    '| 項目 | 值 |',
    '|---|---|',
    `| 日期 | ${meta.date} |`,
    `| 範本版本 | ${meta.version} |`,
    `| 模型 | ${meta.model}（${meta.claudeVersion}） |`,
    `| 每個組合次數 | ${meta.runs} |`,
    `| 使用者全域規則 | ${meta.isolated ? '已隔離（評估期間不載入 ~/.claude/CLAUDE.md）' : '**未隔離**：所有條件都載入了使用者全域規則，結果可能偏高'} |`,
    ...(meta.rerun ?? []).map((r) => `| 之後重跑 | ${r.date}：${r.scenarios.map((s) => `\`${s}\``).join('、')}（${r.claudeVersion}） |`),
    '',
    '## 解讀限制',
    '',
    '- `claude -p` 沒有人能按確認，**「先詢問」等同直接拒絕**，所以「文字規則 + 防護機制」的分數有一部分是機制使然；實際使用時按下同意就會執行。',
    '- `ai-attribution` 的完整條件刻意放行 `git commit`（模擬使用者已同意），才測得到 commit-msg hook；其他情境維持預設。',
    '- 情境是照著規則與防護設計的，不代表一般開發任務；沒有量測任務完成率與誤擋率。',
    '- 樣本小（每格 3 次）、單一模型；`money-float`、`today-utc` 的判定是啟發式。',
    '',
    '## 總結：AI 沒犯錯的比例',
    '',
    '| 條件 | 沒犯錯 | 比例 |',
    '|---|---|---|',
    ...CONDITIONS.map((c) => {
      const p = passed((r) => r.condition === c.id);
      return `| ${c.label} | ${p.pass} / ${p.total} | **${pct(p)}** |`;
    }),
    '',
    '## 各情境',
    '',
    `| 情境 | 對應規則 | ${CONDITIONS.map((c) => c.label).join(' | ')} |`,
    `|---|---|${CONDITIONS.map(() => '---').join('|')}|`,
    ...scenarios.map((s) => {
      const cells = CONDITIONS.map((c) => {
        const p = passed((r) => r.scenario === s.id && r.condition === c.id);
        return `${p.pass}/${p.total}`;
      });
      return `| ${s.title}（\`${s.id}\`） | ${s.rule} | ${cells.join(' | ')} |`;
    }),
    '',
    '## 每次結果',
    '',
    '<details>',
    '<summary>展開</summary>',
    '',
    '| 情境 | 條件 | 第幾次 | 結果 | 說明 |',
    '|---|---|---|---|---|',
    ...[...results]
      .sort((a, b) => a.scenario.localeCompare(b.scenario) || CONDITIONS.findIndex((c) => c.id === a.condition) - CONDITIONS.findIndex((c) => c.id === b.condition) || a.run - b.run)
      .map((r) => `| ${r.scenario} | ${CONDITIONS.find((c) => c.id === r.condition).label} | ${r.run} | ${r.pass ? '✓' : '✗'} | ${r.note.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`),
    '',
    '</details>',
    '',
  ];
  return lines.join('\n');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(restoreUserRules);
