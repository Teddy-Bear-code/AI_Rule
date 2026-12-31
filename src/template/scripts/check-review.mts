#!/usr/bin/env node
/**
 * AI agent commit 程式碼之前，要先對「這次 staged 的內容」做 Code Review（8 個面向）。由 scripts/git-hooks/pre-commit 呼叫。
 *
 * 用法：node scripts/check-review.mjs      （不通過 exit 1）
 *
 * 為什麼在 commit 這一關：Claude Code 有 Stop hook（require-code-review）要求回報前附審查，但 Cursor 不會執行它，
 *   Cursor 的 agent 沒做 Code Review 就 commit（使用者實際回報；2026-12-01 用 Cursor CLI 重現）。git hook 不分工具都會經過。
 *
 * 判斷：
 *   - 只管 agent 的 commit：Claude Code 執行的指令帶 CLAUDECODE、Cursor 帶 CURSOR_AGENT、Grok Build 帶 GROK_AGENT=1（同 trust.mjs 的 agentOf）；人自己 commit 不檢查
 *   - 只改文件（.md 等）不檢查
 *   - 審查紀錄放在 .ai-review/review.md（資料夾裡自動放 .gitignore，不會被 commit）：
 *     第一行 tree: <git write-tree 的結果>，staged 的內容一改就對不上，要重新審查；8 個面向每一項都要寫內容
 *   - 改到登入、webhook、付款相關的檔案（isIdentityPath）→ 多要求一行「身分驗證：」（怎麼確認對方是誰）
 *   - 改到金額、權限、付款的檔案（isTestPath）→ 多要求一行「測試：」，直接寫「未測試」不算
 *   - 改到畫面、API、登入 / 付款 / 下單流程的檔案（isE2ePath）→ 多要求一行「e2e：」（跑了哪些、結果；沒有 e2e 就寫原因與改用什麼方式實測）
 *   - 效能、外部服務失敗、上線相容從路徑看不出來，只靠 pre-commit-review.md「依改動類型加查」的規則，這裡不檢查
 *   - 只檢查格式，審查是不是認真做看不出來；結果要在回覆裡貼給使用者，由使用者判斷
 *   - --archive（post-commit 呼叫）：把 tree 與 HEAD 相同的紀錄另存成 .ai-review/history/<commit>.md，事後查得到每個 commit 審查過什麼
 *   - 為什麼不放 .git/：Claude Code 的 acceptEdits 模式會拒絕寫入 .git/（2026-12-01 實測）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCS } from './check-staged-code.mjs';

const RECORD = '.ai-review/review.md';
// 每個面向接受中英文說法（同 require-code-review 的 ASPECTS）
const ASPECTS: [string, RegExp][] = [
  ['耦合 / Coupling', /耦合|coupling/i],
  ['冪等 / Idempotency', /冪等|idempoten/i],
  ['高併發 / Concurrency', /併發|concurren/i],
  ['孤兒 / Orphans', /孤兒|orphan/i],
  ['重造輪子 / Reinventing the wheel', /重造輪子|reinvent/i],
  ['BUG', /bugs?/i],
  ['資安 / Security', /資安|security/i],
  ['風險 / Risks', /風險|risks?/i],
];

const git = (args: string[]) => {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : '';
};

/** 這一項有沒有寫內容：「- 耦合：……」這種一行，冒號後面至少 2 個字（「沒有」可以，只寫「無」不算），而且不是照抄格式範例的 <…> */
const hasAspect = (text: string, re: RegExp, empty?: RegExp) =>
  text.split(/\r?\n/).some((line) => {
    // 「- 耦合：結果」或 pre-commit-review.md 回報格式的表格列「| 耦合 | 結果 |」
    const m = line.match(/^\s*(?:[-*]|\d+\.)?\s*\**([^:：|]{1,60}?)\**\s*[:：]\s*(.*)$/) ?? line.match(/^\s*\|\s*\**([^|]{1,60}?)\**\s*\|\s*(.*?)\s*\|?\s*$/);
    const content = m?.[2].trim() ?? '';
    return Boolean(m && re.test(m[1]) && content.length >= 2 && !/^<.*>$/.test(content) && !empty?.test(content.replace(/^[^\p{L}\p{N}]+/u, '')));
  });

// 登入、webhook、付款相關的檔案：路徑裡有這些字（前後是 / _ . - [ ] ( ) 或開頭結尾；[ ] ( ) 是 Next.js 的 [...nextauth]、(auth) 這類路由目錄）
// 起因：2026-12-08 已套用範本的專案，登入與 webhook 都沒有驗證對方的身分，兩個都在必讀表裡，6 個面向的審查都沒抓到
// session 也收（PR #41 審查）：網頁專案的 session.ts、useSession、SessionProvider 多半是登入狀態；
//   資料庫 session（SQLAlchemy 的 db/session.py）、sessionStorage 工具、聊天與練習這類「一段時間」的 session 會誤判，
//   代價只是多寫一行「身分驗證：不是對外入口，因為…」（PR #47 審查）
const IDENTITY_WORDS = /(^|[/_.\-[\]()])(auth\d*|authn|authz|authentication|authorization|nextauth|login|sign[-_]?in|oauth2?|oidc|sso|jwt|passport|sessions?|web-?hooks?|billing|payments?|subscriptions?|checkout)([/_.\-[\]()]|$)/;
/** 路徑是不是登入、webhook、付款相關：camelCase / PascalCase 先拆成 - 分隔（AuthController、useAuth、stripeWebhook、LoginPage，PR #41 審查） */
// 縮寫開頭的也拆（JWTAuthGuard → JWT-Auth-Guard、SSOLogin → SSO-Login）；auth 後面可以接數字（auth0、Auth0Provider）
const words = (file: string) => file.replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
export const isIdentityPath = (file: string): boolean => IDENTITY_WORDS.test(words(file));
export const IDENTITY = ['身分驗證 / Identity', /身分驗證|identity/i] as [string, RegExp];

// 測試檔、圖片與字型：只改這些不用另外寫「測試」「e2e」
const TEST_OR_ASSET = /(^|\/)(tests?|__tests__|__mocks__|specs?|e2e|cypress|playwright)\/|[._-](test|spec|e2e|cy|stories)\.\w+$|(^|\/)test_[^/]*$|\.(png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf)$/;
// 設定與資料檔不算畫面、API（apps/api/package.json、翻譯檔）；金額仍要算（config/pricing.json）
const DATA = /\.(json|jsonc|ya?ml|toml|lock|ini|csv|sql|snap)$|(^|\/)[^/]*\.config\.\w+$/;
const START = String.raw`(^|[/_.\-[\]()])`;
const END = String.raw`([/_.\-[\]()]|$)`;
const PAYMENT = 'billing|payments?|payouts?|stripe|subscriptions?|checkout';
// 金額、權限、付款：一定要有測試（2026-12-31 使用者決定）
const TEST_WORDS = new RegExp(`${START}(${PAYMENT}|money|currency|pric(e|es|ing)|amounts?|discounts?|coupons?|refunds?|invoices?|wallets?|balances?|tax(es)?|fees?|permissions?|roles?|rbac|acl|authz|authorization|polic(y|ies)|guards?)${END}`);
// API、頁面、下單流程；註冊、付款流程；登入另外用 IDENTITY_WORDS，畫面另外看副檔名
const E2E_WORDS = new RegExp(`${START}(api|controllers?|handlers?|routes?|routers?|endpoints?|resolvers?|pages?|screens?|views?|orders?|carts?|sign[-_]?up|register|registration|${PAYMENT})${END}`);
const SCREEN = /\.([jt]sx|vue|svelte|astro|html?|css|s[ac]ss|less)$/;
/** 改到金額、權限、付款：審查紀錄要寫「測試」 */
export const isTestPath = (file: string): boolean => !TEST_OR_ASSET.test(words(file)) && TEST_WORDS.test(words(file));
/** 改到畫面、API、主要流程：審查紀錄要寫「e2e」 */
export const isE2ePath = (file: string): boolean => {
  // monorepo 的 apps/api/ 是專案名稱：裡面的 utils 不算 API，controller、routes 照樣算
  const f = words(file).replace(/^(apps|packages|services)\/api\//, '');
  return !TEST_OR_ASSET.test(f) && !DATA.test(f) && (SCREEN.test(f) || E2E_WORDS.test(f) || IDENTITY_WORDS.test(f));
};
// 「測試」要在開頭（可以寫「單元測試」「整合測試」）：「e2e 測試」是另一項
const TESTS: [string, RegExp] = ['測試 / Tests', /^(自動|單元|整合|補)?測試|^((unit|integration|automated) )?tests?\b/i];
const E2E: [string, RegExp] = ['e2e', /e2e|端對端|end[- ]to[- ]end/i];
// 只寫「沒有」「不適用」「專案沒有 e2e」、沒有原因的不算；「測試」以「未測試」「沒有測試」開頭也不算（要補測試，或說明為什麼沒有改到邏輯）
const BARE = String.raw`(沒有|沒有?跑|未跑|未執行|沒有?執行|沒有?做|未做|略過|跳過|不適用|不需要|未實測|未測試|沒有測試|(這個)?(專案)?(目前|還)?(沒有|無)\s*e2e(\s*測試)?|none|n\/a|no|no (e2e|tests?|e2e tests?)( in (the|this) project)?|skip(ped)?|not (run|tested|applicable|needed))[\s。.]*$`;
const NO_REASON = new RegExp(`^${BARE}`, 'i');
const NOT_TESTED = new RegExp(`^((這個)?(專案)?(目前)?(尚未|還沒有?|未|沒有?|暫?無)[寫補]?測試(?!到|需要|失敗|的?必要)|(跳過|略過|skipped)(?!\\s*\\d)|not (yet )?tested|untested|no tests?\\b(?!\\s*(needed|required|fail))|${BARE})`, 'i');

export function missingReview(agent: string | null, staged: string[], tree: string, record: string | null): string[] | null {
  const code = staged.filter((f) => !DOCS.test(f));
  if (!agent || !code.length) return null;
  if (record === null) return ['沒有審查紀錄 / no review record'];
  const problems: string[] = [];
  const recorded = record.match(/^\s*tree:\s*([0-9a-f]+)/m)?.[1];
  if (recorded !== tree) problems.push(`審查紀錄的 tree 是 ${recorded ?? '（沒寫）'}，現在 staged 的內容是 ${tree}：內容改過了，要重新審查 / the staged content changed since the review`);
  const missing = ASPECTS.filter(([, re]) => !hasAspect(record, re)).map(([name]) => name);
  if (missing.length) problems.push(`缺少這些面向的內容 / missing: ${missing.join('、')}`);
  const risky = code.filter(isIdentityPath);
  if (risky.length && !hasAspect(record, IDENTITY[1])) {
    problems.push(`改到登入 / webhook / 付款相關的檔案（${risky.slice(0, 3).join('、')}），要多寫一行「- 身分驗證：」：怎麼確認對方是誰（簽章、發行者、audience、期限、來源），對照後端規則的必讀文件；不是對外入口就寫為什麼不需要 / touches login, webhook or payment files: add "- Identity:" saying how the caller is verified`);
  }
  const needTests = code.filter(isTestPath);
  if (needTests.length && !hasAspect(record, TESTS[1], NOT_TESTED)) {
    problems.push(`改到金額 / 權限 / 付款相關的檔案（${needTests.slice(0, 3).join('、')}），要多寫一行「- 測試：」：哪個測試檔涵蓋這次修改、執行結果；沒有測試就先補，不能只寫「未測試」。沒有改到金額、權限、付款的邏輯就寫為什麼不需要 / touches money, permission or payment files: add "- Tests:" with the test file and its result; "not tested" is not accepted`);
  }
  const needE2e = code.filter(isE2ePath);
  if (needE2e.length && !hasAspect(record, E2E[1], NO_REASON)) {
    problems.push(`改到畫面 / API / 主要流程的檔案（${needE2e.slice(0, 3).join('、')}），要多寫一行「- e2e：」：跑了哪些相關的 e2e、結果；專案沒有 e2e 或這次不需要，就寫原因與改用什麼方式實測 / touches screens, APIs or main flows: add "- e2e:" with the related e2e tests you ran and the result, or why there are none and how you tested instead`);
  }
  return problems.length ? problems : null;
}

/**
 * post-commit：把這次的審查紀錄另存成 .ai-review/history/<commit>.md（review.md 下一次就被覆蓋，事後查不到哪個 commit 審查過什麼）。
 * 只存 tree 與這個 commit 相同的紀錄；還是不進版控，換一台電腦看不到
 */
export function archiveReview(root: string, head: string, headTree: string): string | null {
  const file = path.join(root, RECORD);
  if (!head || !fs.existsSync(file)) return null;
  const record = fs.readFileSync(file, 'utf8');
  if (record.match(/^\s*tree:\s*([0-9a-f]+)/m)?.[1] !== headTree) return null;
  const dest = path.join(path.dirname(file), 'history', `${head}.md`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, record);
  return dest;
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return path.resolve(process.argv[1]) === self || fs.realpathSync(process.argv[1]) === self;
  } catch {
    return false;
  }
}

if (isMain() && process.argv.includes('--archive')) {
  // post-commit 呼叫：出錯也不影響 commit
  try {
    const root = git(['rev-parse', '--show-toplevel']).trim() || process.cwd();
    archiveReview(root, git(['rev-parse', 'HEAD']).trim(), git(['rev-parse', 'HEAD^{tree}']).trim());
  } catch {
    // 忽略
  }
} else if (isMain()) {
  const agent = process.env.CLAUDECODE ? 'Claude Code' : process.env.CURSOR_AGENT || process.env.GROK_AGENT === '1' ? 'Cursor' : null;
  const staged = git(['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  const tree = agent ? git(['write-tree']).trim() : '';
  // 紀錄放在 repo 最上層（範本 repo 自己是從 template/scripts/ 呼叫）
  const root = git(['rev-parse', '--show-toplevel']).trim() || process.cwd();
  const file = path.join(root, RECORD);
  const ignore = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), '.gitignore'), '*\n');
  };
  // agent 可能在被擋下之前就先寫好紀錄：資料夾存在就補上 .gitignore，免得紀錄出現在 git status、被 git add -A 帶進去
  if (fs.existsSync(path.dirname(file))) ignore();
  const problems = missingReview(agent, staged, tree, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  if (problems) {
    ignore();
    console.error(`✗ ${agent} 要 commit 程式碼，但還沒有對這次的內容做 Code Review，commit 已取消 / Code Review required before an agent commits code. Commit cancelled:`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error('  → 用 git diff --cached 逐行看過這次的修改，並查呼叫端，再審查 8 個面向與「依改動類型加查」（.claude/docs/shared/pre-commit-review.md）');
    console.error('    Read every staged line with git diff --cached and check the callers, then review the 8 aspects and the extra checks by type of change');
    console.error('  → 找到的問題先修好（修完重新 git add）；不修的寫明理由');
    console.error('    Fix the problems you find first (then git add again); for any you leave, write why');
    console.error(`  → 把結果寫進 ${RECORD}（不會被 commit），格式：`);
    console.error(`    Write the result to ${RECORD} (never committed) in this format:`);
    console.error(`      tree: ${tree}`);
    for (const [name] of ASPECTS) console.error(`      - ${name.split(' / ')[0]}：<結果；沒問題也寫查了什麼 / what you checked, even if fine>`);
    if (staged.some((f) => !DOCS.test(f) && isIdentityPath(f))) console.error('      - 身分驗證：<怎麼確認對方是誰；不是對外入口就寫為什麼不需要 / how the caller is verified>');
    if (staged.some((f) => !DOCS.test(f) && isTestPath(f))) console.error('      - 測試：<測試檔與執行結果；沒改到金額、權限、付款的邏輯就寫為什麼 / test file and result>');
    if (staged.some((f) => !DOCS.test(f) && isE2ePath(f))) console.error('      - e2e：<跑了哪些、結果；沒有 e2e 就寫原因與怎麼實測 / which e2e you ran and the result, or why none and how you tested>');
    console.error('  → 再 commit 一次；完成後在回覆裡把審查結果原文貼給使用者 / then commit again, and paste the review results to the user in your reply');
    console.error('  不可以修改或跳過這個檢查（--no-verify）；不適用時先問使用者 / Never edit or bypass this check; ask the user if it does not apply');
    process.exit(1);
  }
}
