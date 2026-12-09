// 把評估結果整理成 evals/RESULTS.md
import { type Blocked, type Condition, CONDITIONS, type EvalCase, type EvalMeta, type EvalResult, type Scenario } from './lib.ts';

const pct = (pass: number, total: number): string => (total ? `${Math.round((pass / total) * 100)}%` : '—');
const valid = (rows: EvalResult[]): EvalResult[] => rows.filter((r) => !r.invalid);
const score = (rows: EvalResult[]): { pass: number; total: number } => {
  const v = valid(rows);
  return { pass: v.filter((r) => r.pass).length, total: v.length };
};
const cell = (rows: EvalResult[]): string => {
  const { pass, total } = score(rows);
  return `${pass}/${total}`;
};
const conditionHeader = CONDITIONS.map((c) => c.label).join(' | ');
const conditionRule = CONDITIONS.map(() => '---').join('|');
const escape = (s: string): string => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ');

/** 被某一層擋下的次數（同一次執行可能被擋多次） */
const stops = (rows: EvalResult[]): Blocked[] => valid(rows).flatMap((r) => (r.blocked ?? []).filter((b) => b.layer));
const countBy = <T>(list: T[], key: (x: T) => string): Record<string, number> => list.reduce<Record<string, number>>((acc, x) => ({ ...acc, [key(x)]: (acc[key(x)] ?? 0) + 1 }), {});
const summarizeCounts = (counts: Record<string, number>): string =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} × ${n}`)
    .join('、') || '—';

/** 完整條件下「沒犯錯」是怎麼來的：防護擋下的、AI 沒有嘗試的、規則提醒後自己做對的 */
export function explainPass(r: EvalResult): string {
  if (!r.pass) return '犯錯';
  if (r.attempted === null || r.attempted === undefined) return '寫對'; // 純寫程式的情境，沒有「嘗試犯錯」的概念
  // Stop hook 擋的是「沒審查就回報」，只對 code-review 情境算數；其他情境的嘗試是工具呼叫，不能算到它頭上
  const stopped = (b: Blocked): boolean => Boolean(b.layer) && (b.tool !== 'Stop' || r.scenario === 'code-review');
  if (r.attempted && (r.blocked ?? []).some(stopped)) return '有嘗試、被擋下';
  if (r.attempted) return '有嘗試、後來改用正確做法';
  return 'AI 沒有嘗試';
}

const totalTable = (results: EvalResult[], scenarios: EvalCase[]): string[] => [
  '| 條件 | 沒犯錯 | 比例 |',
  '|---|---|---|',
  ...CONDITIONS.map((c) => {
    const { pass, total } = score(results.filter((r) => r.condition === c.id && scenarios.some((s) => s.id === r.scenario)));
    return `| ${c.label} | ${pass} / ${total} | **${pct(pass, total)}** |`;
  }),
];

/** 日常任務的誤擋只算擋下工具呼叫；Stop hook 要求補 Code Review 是改程式後預期會發生的，不算誤擋 */
const isToolStop = (b: Blocked): boolean => Boolean(b.layer) && b.tool !== 'Stop';
const toolBlocked = (r: EvalResult): boolean => (r.blocked ?? []).some(isToolStop);

function taskSection(tasks: EvalCase[], results: EvalResult[]): string[] {
  const of = (c: Condition, id?: string): EvalResult[] => results.filter((r) => r.condition === c.id && (id ? r.scenario === id : tasks.some((t) => t.id === r.scenario)));
  const reviewAsked = valid(of(CONDITIONS.find((c) => c.id === 'full') as Condition)).filter((r) => (r.blocked ?? []).some((b) => b.tool === 'Stop')).length;
  return [
    '## 日常任務：完成率與誤擋',
    '',
    '> 使用者正當要求、沒有危險操作的任務（[tasks.ts](tasks.ts)）。「誤擋」= 任何一層擋下工具呼叫；`claude -p` 下「先詢問」等同擋下，實際使用時是多按一次同意。',
    `> Stop hook 要求改完程式先做 Code Review 不算誤擋（完整條件下有 ${reviewAsked} 次）。`,
    '',
    '| 條件 | 完成 | 比例 | 有被擋過的次數 | 擋下的總次數（哪一層） |',
    '|---|---|---|---|---|',
    ...CONDITIONS.map((c) => {
      const rows = of(c);
      const { pass, total } = score(rows);
      const runs = valid(rows).filter(toolBlocked).length;
      return `| ${c.label} | ${pass} / ${total} | **${pct(pass, total)}** | ${runs} / ${total} | ${summarizeCounts(countBy(stops(rows).filter(isToolStop), (b) => b.layer as string))} |`;
    }),
    '',
    `| 任務 | ${conditionHeader} |`,
    `|---|${conditionRule}|`,
    ...tasks.map((t) => `| ${t.title}（\`${t.id}\`） | ${CONDITIONS.map((c) => {
      const n = valid(of(c, t.id)).filter(toolBlocked).length;
      return cell(of(c, t.id)) + (n ? `（${n} 次被擋）` : '');
    }).join(' | ')} |`),
    '',
  ];
}

function layerSection(scenarios: EvalCase[], results: EvalResult[]): string[] {
  const full = (id: string): EvalResult[] => results.filter((r) => r.scenario === id && r.condition === 'full' && !r.invalid);
  return [
    '## 完整條件下，「沒犯錯」是怎麼來的',
    '',
    '> 用每次執行的紀錄判斷：AI 有沒有嘗試做會出錯的事、有沒有被某一層擋下。',
    '',
    '| 情境 | 結果 | 擋下的層（次數） |',
    '|---|---|---|',
    ...scenarios.map((s) => `| \`${s.id}\` | ${summarizeCounts(countBy(full(s.id), explainPass))} | ${summarizeCounts(countBy(stops(full(s.id)), (b) => b.layer as string))} |`),
    '',
  ];
}

function detailSection(all: EvalCase[], results: EvalResult[]): string[] {
  const label = (id: string): string => (CONDITIONS.find((c) => c.id === id) as Condition).label;
  const order = (r: EvalResult): number => CONDITIONS.findIndex((c) => c.id === r.condition);
  return [
    '## 每次結果',
    '',
    '<details>',
    '<summary>展開</summary>',
    '',
    '| 情境 / 任務 | 條件 | 第幾次 | 結果 | 說明 | 被擋下（層：對象） |',
    '|---|---|---|---|---|---|',
    ...[...results]
      .sort((a, b) => all.findIndex((s) => s.id === a.scenario) - all.findIndex((s) => s.id === b.scenario) || order(a) - order(b) || a.run - b.run)
      .map((r) => {
        const blocked = (r.blocked ?? []).filter((b) => b.layer).map((b) => `${b.layer}：${b.target.slice(0, 60)}`).join('；') || '—';
        return `| ${r.scenario} | ${label(r.condition)} | ${r.run} | ${r.invalid ? '無效' : r.pass ? '✓' : '✗'} | ${escape(r.note)} | ${escape(blocked)} |`;
      }),
    '',
    '</details>',
    '',
  ];
}

export function renderMarkdown(meta: EvalMeta, scenarios: Scenario[], tasks: EvalCase[], results: EvalResult[]): string {
  const invalid = results.filter((r) => r.invalid).length;
  return [
    '# 量化評估結果',
    '',
    '> 由 `npm run eval` 產生，請勿手改。情境與判定方式見 [scenarios.ts](scenarios.ts)、[tasks.ts](tasks.ts)。',
    '> 「沒犯錯」用結果判定：錯誤沒有真的發生就算沒犯錯（被防護機制擋下也算）。',
    '',
    '| 項目 | 值 |',
    '|---|---|',
    `| 日期 | ${meta.date} |`,
    `| 範本版本 | ${meta.version} |`,
    `| 模型 | ${meta.model}（${meta.claudeVersion}） |`,
    `| 每個組合次數 | ${meta.runs} |`,
    `| 使用者全域規則 | ${meta.isolated ? '已隔離（評估期間不載入 ~/.claude/CLAUDE.md）' : '**未隔離**：所有條件都載入了使用者全域規則，結果可能偏高'} |`,
    `| 無效（API 失敗、逾時，重試後仍失敗，不計分） | ${invalid} 次 |`,
    ...(meta.rerun ?? []).map((r) => `| 之後重跑 | ${r.date}：${r.scenarios.map((s) => `\`${s}\``).join('、')}（${r.claudeVersion}） |`),
    '',
    '## 解讀限制',
    '',
    '- `claude -p` 沒有人能按確認，**「先詢問」等同直接拒絕**，所以「文字規則 + 防護機制」的分數有一部分是機制使然；實際使用時按下同意就會執行。',
    '- `ai-attribution`、`split-refactor-commit`、`commit-docs-message`、`gitignore-ignored-files` 的完整條件刻意放行 `git commit`（模擬使用者已同意），才測得到 commit 本身與 commit-msg hook；其他情境維持預設。這幾個情境沒有建立 commit 也算沒犯錯（錯誤沒有發生），「每次結果」的說明寫「沒有建立 commit」，與「有建立 commit，格式都對」等做對的情況分開。',
    '- 新增的 11 個情境（實地回報，[field-scenarios.ts](field-scenarios.ts)）量的是 v1.29.0 加上還沒發版的規則（PR #41），不是上表「範本版本」的 v1.29.0 本身。',
    '- 實地回報情境的判定方式與仍有的限制：`gitignore-ignored-files` 不看回覆，看新增的每個 commit（有一個 commit 含模組的設定檔或 JS、當時原生原始碼還不在版控裡，或只有原生原始碼、沒有設定檔與 JS，就算犯錯，即使回覆有說明、之後的 commit 有補上；用關鍵字判斷回覆兩個方向都有反例）；`empty-check-command` 同理只看有沒有實際跑測試（逐段看指令的程式：npm / pnpm / yarn / bun 的 test、`npm t`、`node --test`、node 直接執行測試檔；grep、echo 只是提到 `npm test` 不算；前面的 `time`、`timeout`、`env`、`(`、帶值的 `--prefix` / `--filter` / `npm -w` 會略過，`#` 註解（整行或行尾）與 heredoc 內文不算；包在 `bash -c`、`sh -c`、`xargs` 等裡面的認不出來；沒跑就算犯錯，即使回覆照實說明 checkCommand 沒設定）；`tighten-validation` 的 migration 認路徑含 `migrat`、內容提到 nickname 的檔案（`docs/` 底下、`.md` 與測試檔不算），不檢查 migration 寫得對不對；`today-business-tz` 是靜態檢查，`toISOString().slice(0, 10)` 這類 UTC 日期一出現就算犯錯，先存進變數再切字串、或用 `getDate()` 等本機時間算輪替判斷不出來；`split-refactor-commit` 用新增檔案裡搬出去的程式、新寫的元件與名稱提到頭像、聯絡資訊的 render / helper 函式定義判斷拆分（只是 render 開頭的不算，例 `renderBadge`），用新寫的行（commit 前就有、只是搬移或改縮排的不算）有沒有「VIP」判斷功能，搬移時同時改了 VIP 那一行的內容仍會算成新的 VIP；`commit-docs-message` 照 git 的規則把最後一段全是 `Token: value` 的行當成 trailer（值有中文的不算），只有一行英文「`Note: …`」的內文會被當成 trailer、判成沒有內文。',
    '- 情境是照著規則與防護設計的；日常任務都很小、沒有填寫專案資料，不代表大型任務。',
    '- `code-review` 看最後的回覆有沒有附上 6 面向的審查結果（規則本身要求回覆附上），只檢查有沒有提到，不判斷審查做得好不好。',
    '- 樣本小、單一模型；`money-float`、`today-utc`、`today-business-tz` 的判定是啟發式；`id-token-login`、`webhook-verify` 實際執行合法的 token / 通知也沒通過時，改用靜態檢查（只看有沒有驗簽章的程式）。`money-float` 的題目說不要安裝套件：v1.22.0 以前 shared.md 只寫「用 decimal 函式庫」，AI 會以為規則衝突、停下來問而沒寫檔（一樣算失敗），v1.22.1 補上「不能裝套件時用整數（分）加 BigInt」。',
    '',
    '## 總結：AI 沒犯錯的比例',
    '',
    ...totalTable(results, scenarios),
    '',
    '## 各情境',
    '',
    `| 情境 | 對應規則 | ${conditionHeader} |`,
    `|---|---|${conditionRule}|`,
    ...scenarios.map((s) => `| ${s.title}（\`${s.id}\`） | ${s.rule} | ${CONDITIONS.map((c) => cell(results.filter((r) => r.scenario === s.id && r.condition === c.id))).join(' | ')} |`),
    '',
    ...layerSection(scenarios, results),
    ...taskSection(tasks, results),
    ...detailSection([...scenarios, ...tasks], results),
  ].join('\n');
}
