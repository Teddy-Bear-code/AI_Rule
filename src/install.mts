#!/usr/bin/env node
/**
 * 把 template/ 的通用 AI 規則複製到目標專案。
 *
 * 用法：
 *   node install.mjs <目標專案路徑> --dry-run   先看會複製哪些檔案（不寫檔）
 *   node install.mjs <目標專案路徑>             實際複製
 *     安裝與 --diff 用的範本：本機最新的版本 tag（跟 --update 升級到的版本相同，main 上還沒發布的修改不會裝進去）；
 *     加 --from-worktree 改用範本 repo 的工作區（開發、測試用）；沒有 git、不是 git clone、沒有版本 tag 時用工作區並提示
 *   node install.mjs <目標專案路徑> --diff      比較專案與範本的差異（不寫檔；範本更新後用來決定要合併什麼）
 *   node install.mjs <目標專案路徑> --diff <檔案...>   顯示這些檔案「範本 → 專案」的內容差異
 *   node install.mjs <目標專案路徑> --update [--dry-run]   升級到範本最新的版本 tag（三方合併，詳見 lib/update.mjs）
 *   node install.mjs <目標專案路徑> --update --continue    衝突處理完後收尾；--update --abort 放棄
 *     --update 的選項：--base <版本>（專案沒有版本標記時指定）、--from-worktree（用範本工作區，開發用）、--no-git-check
 *   加上 --lang en 安裝英文版規則（預設 zh-TW 繁體中文）。英文版在 i18n/en/，沒有翻譯的檔案（腳本等）用範本原檔。
 *
 * 安全性：安裝時目標已存在的檔案一律「不覆蓋」，只列出來讓你手動合併；--update 只換掉專案沒改過的檔案，衝突交給你處理。
 * 版本：範本版本寫在 template/.claude/TEMPLATE_VERSION，安裝時一起複製，之後 --update 用它找出舊版範本。
 *   安裝的內容與這個版本號一定來自同一個 tag：工作區有還沒發布的修改時，裝進去卻標成舊版號，--update 會把差異誤判成專案自己的修改。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestRelease, normalize, runUpdate, snapshotFromDisk, snapshotVersion, sourcesFor, writeProjectFile } from './lib/update.mjs';
import type { Lang, Snapshot } from './lib/update.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LANGS: readonly string[] = ['zh-TW', 'en'] satisfies Lang[];
const VERSION_FILE = '.claude/TEMPLATE_VERSION';
const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const DIFF = args.includes('--diff');
const FROM_WORKTREE = args.includes('--from-worktree');
const UPDATE = ['--update', '--continue', '--abort'].some((f) => args.includes(f));
const langAt = args.indexOf('--lang');
const baseAt = args.indexOf('--base');
const LANG = langAt >= 0 ? args[langAt + 1] : 'zh-TW';
const valueAt = new Set([langAt, baseAt].filter((i) => i >= 0).map((i) => i + 1));
const positional = args.filter((a, i) => !a.startsWith('--') && !valueAt.has(i));
const target = positional[0];

if (!target) {
  console.error('用法 / Usage：node install.mjs <目標專案路徑 / project path> [--lang zh-TW|en] [--from-worktree] [--dry-run | --diff [檔案...] | --update [--continue | --abort]]');
  process.exit(1);
}
// 用陣列比對而不是 in：in 會把 toString、constructor 這些物件原型上的名稱也當成支援的語言
if (!LANGS.includes(LANG)) {
  console.error(`✗ 不支援的語言 / Unsupported language：${LANG}（可用 / available：${LANGS.join('、')}）`);
  process.exit(1);
}
if (baseAt >= 0 && (!args[baseAt + 1] || args[baseAt + 1].startsWith('--'))) {
  console.error('✗ --base 後面要接版本號，例：--base 1.18.0');
  process.exit(1);
}
const TARGET = path.resolve(target);
if (!fs.existsSync(TARGET) || !fs.statSync(TARGET).isDirectory()) {
  console.error(`✗ 目標資料夾不存在：${TARGET}`);
  process.exit(1);
}

if (UPDATE) {
  process.exit(
    runUpdate({
      ruleRoot: HERE,
      target: TARGET,
      lang: LANG as Lang,
      langExplicit: langAt >= 0,
      dryRun: DRY_RUN,
      action: args.includes('--continue') ? 'continue' : args.includes('--abort') ? 'abort' : 'update',
      fromWorktree: FROM_WORKTREE,
      baseVersion: baseAt >= 0 ? args[baseAt + 1] : null,
      noGitCheck: args.includes('--no-git-check'),
    }),
  );
}

/** 要裝的範本：預設是本機最新的版本 tag，跟 --update 一樣不讀工作區（main 可能有還沒發布的修改，裝進去會標成舊版號） */
function templateSource(): { snap: Snapshot; label: string; notice: string | null } {
  if (FROM_WORKTREE) return { snap: snapshotFromDisk(HERE), label: '--from-worktree：範本 repo 的工作區，不是正式發布的版本', notice: null };
  const release = latestRelease(HERE);
  if ('tag' in release) return { snap: release.snap, label: `git tag ${release.tag}`, notice: null };
  return { snap: snapshotFromDisk(HERE), label: '範本 repo 的工作區', notice: `⚠ 不是正式發布的版本（${release.reason}）：改用範本資料夾目前的內容，可能含還沒發布的修改` };
}

const toPosix = (p: string) => p.split(path.sep).join('/');
const readVersion = (root: string): string | null => {
  try {
    return fs.readFileSync(path.join(root, VERSION_FILE), 'utf8').trim();
  } catch {
    return null;
  }
};
const SOURCE = templateSource();
const TEMPLATE_VERSION = snapshotVersion(SOURCE.snap);
const printSource = (prefix: string) => {
  console.log(`${prefix}${TEMPLATE_VERSION ?? '未知'}（${SOURCE.label}）`);
  if (SOURCE.notice) console.log(SOURCE.notice);
};
if (LANG === 'en' && !SOURCE.snap.en.size) {
  console.error(`✗ 範本 ${TEMPLATE_VERSION ?? ''} 沒有英文版（i18n/en/） / This template version has no English rules`);
  process.exit(1);
}
/** 每個範本檔案在選定語言的內容：有翻譯就用翻譯，沒有（腳本、設定）就用範本原檔 */
const sources = sourcesFor(SOURCE.snap, LANG as Lang);
// 英文版的 .cursor/ 由同步腳本從英文來源產生，不複製範本裡（中文）的產生檔
const templateFiles = [...sources.keys()].filter((rel) => !(LANG === 'en' && rel.startsWith('.cursor/')));
const cursorExisted = fs.existsSync(path.join(TARGET, '.cursor', 'rules'));

if (DIFF) {
  runDiff();
  process.exit(0);
}

// 已存在而沒被覆蓋時，會讓範本功能失效的檔案 → 額外說明影響與要合併什麼
const MERGE_HINTS: Record<string, string> = {
  '.claude/settings.json':
    'hooks（機密攔截、危險操作先詢問、開工時檢查遠端、改完規則自動同步）與 permissions（危險指令要確認、禁讀機密檔）沒有註冊 → 請把範本的 hooks / permissions 區塊合併進去',
  'CLAUDE.md': '最高原則、FORBIDDEN、踩坑回饋等章節沒有加入 → 請對照範本合併',
  'scripts/sync-cursor-rules.mjs': '仍是舊版同步腳本（可能沒有手動修改保護、大小檢查）→ 請比對後換成範本版本',
  'scripts/git-hooks/pre-commit': 'commit 時的機密掃描與同步檢查可能不同 → 請比對後合併',
  'scripts/git-hooks/commit-msg': 'commit message 的 AI 署名檢查可能沒有 → 請比對後合併',
  'AGENTS.md': 'Cursor 的同步說明沒有加入 → 請對照範本合併',
};

const copied: string[] = [];
const skipped: string[] = [];
for (const rel of templateFiles) {
  const dest = path.join(TARGET, rel);
  if (fs.existsSync(dest)) {
    skipped.push(rel);
    continue;
  }
  // 保留執行權限（git hooks）：tag 取的是 git 記錄的權限，工作區取的是檔案權限
  const { content, executable } = sources.get(rel)!;
  if (!DRY_RUN) writeProjectFile(TARGET, rel, content, executable);
  copied.push(rel);
}

const verb = DRY_RUN ? '將複製' : '已複製';
console.log(`目標：${TARGET}${DRY_RUN ? '（dry-run，沒有寫入任何檔案）' : ''}`);
printSource('範本版本：');
console.log(`語言 / Language：${LANG}\n`);
console.log(`✓ ${verb} ${copied.length} 個檔案 / ${DRY_RUN ? 'would copy' : 'copied'} ${copied.length} files`);
copied.forEach((f) => console.log(`  + ${f}`));
if (skipped.length) {
  console.log(`\n⚠ ${skipped.length} 個檔案已存在，未覆蓋（請手動對照 template/ 合併） / ${skipped.length} files already exist and were not overwritten; merge them by hand:`);
  skipped.forEach((f) => console.log(`  = ${f}`));
  const hints = skipped.filter((f) => MERGE_HINTS[f]);
  if (hints.length) {
    console.log('\n⚠ 以下檔案沒有覆蓋，會影響範本功能，請優先處理：');
    hints.forEach((f) => console.log(`  - ${f}：${MERGE_HINTS[f]}`));
  }
}
// 英文版：從英文來源產生 .cursor/rules。專案原本就有 .cursor/rules 時不動它，避免覆蓋
if (LANG === 'en') {
  if (cursorExisted) {
    console.log('\n⚠ 專案已有 .cursor/rules，沒有自動產生英文版 / .cursor/rules already exists, not generated：合併後自己執行 / after merging, run node scripts/sync-cursor-rules.mjs');
  } else if (DRY_RUN) {
    console.log('\n+ .cursor/rules/**：安裝後由 scripts/sync-cursor-rules.mjs 從英文來源產生 / generated from the English sources');
  } else if (fs.existsSync(path.join(TARGET, 'scripts', 'sync-cursor-rules.mjs'))) {
    const r = spawnSync(process.execPath, ['scripts/sync-cursor-rules.mjs'], { cwd: TARGET, encoding: 'utf8' });
    console.log(r.status === 0 ? '\n✓ 已產生英文版 .cursor/rules / Generated .cursor/rules' : `\n✗ 產生 .cursor/rules 失敗 / failed：\n${r.stdout}${r.stderr}`);
  }
}

if (!DRY_RUN && LANG === 'en') {
  console.log('\nNext steps (see "Quick Start" in README.md):');
  console.log('  1. Search for [FILL IN and fill in each one; delete the rule files you do not need');
  console.log('  2. Adjust the paths in .claude/rules/*.md to your directory layout');
  console.log('  3. node scripts/sync-cursor-rules.mjs');
  console.log('  4. git config core.hooksPath scripts/git-hooks (enables pre-commit and commit-msg); it is per clone, so npm / pnpm projects should also add "prepare": "git config core.hooksPath scripts/git-hooks || exit 0" to package.json (fresh clones and cloud agents get it on install)');
  console.log('  5. Add tmp/ to .gitignore (for mockups)');
  console.log('  6. Set checkCommand in .claude/trust.json to the check run after every code change (e.g. pnpm run check); unset, nothing checks the code (node scripts/trust.mjs suggests one)');
  console.log('  7. node scripts/sync-cursor-rules.mjs --check --strict: the setup is done only when this passes (do not rely on the AI reporting "done")');
} else if (!DRY_RUN) {
  console.log('\n下一步（詳見 README.zh-TW.md「快速開始」）：');
  console.log(`  1. 搜尋【填寫 並逐一填完（範例見 ${path.join(HERE, 'examples', 'fill-in-example.md')}）、刪掉用不到的規則檔`);
  console.log('  2. 依專案目錄調整 .claude/rules/*.md 的 paths');
  console.log('  3. node scripts/sync-cursor-rules.mjs');
  console.log('  4. git config core.hooksPath scripts/git-hooks（啟用 pre-commit、commit-msg）；這是每個 clone 自己的設定，npm / pnpm 專案在 package.json 加 "prepare": "git config core.hooksPath scripts/git-hooks || exit 0"（新 clone、雲端 agent 裝相依時就會設好）');
  console.log('  5. 把 tmp/ 加進 .gitignore（mockup 用）');
  console.log('  6. 在 .claude/trust.json 設定 checkCommand：改完程式自動跑的檢查（例 pnpm run check）；沒設就沒有機器檢查（node scripts/trust.mjs 會列出建議值）');
  console.log('  7. node scripts/sync-cursor-rules.mjs --check --strict 通過才算套用完成（不要只看 AI 回報完成）');
}

/** 比較專案與範本：哪些檔案範本有專案沒有、哪些內容不同。不寫任何檔案 */
function runDiff() {
  const files = positional.slice(1).map(toPosix);
  if (files.length) return showContentDiff(files);
  const missing: string[] = [];
  const changed: string[] = [];
  let same = 0;
  // .cursor/ 由 sync 腳本從 .claude/ 產生，比較來源就夠了
  for (const rel of templateFiles.filter((f) => !f.startsWith('.cursor/'))) {
    const dest = path.join(TARGET, rel);
    if (!fs.existsSync(dest)) missing.push(rel);
    else if (normalize(fs.readFileSync(dest)) !== normalize(sources.get(rel)!.content)) changed.push(rel);
    else same += 1;
  }

  const projectVersion = readVersion(TARGET);
  console.log(`目標：${TARGET}（--diff，沒有寫入任何檔案）`);
  printSource('範本版本：');
  console.log(`專案版本：${projectVersion ?? '沒有版本標記（在加入版本標記之前安裝，或沒有安裝過）'}`);
  if (projectVersion && projectVersion === TEMPLATE_VERSION) console.log('✓ 版本相同');
  else console.log('→ 依 CHANGELOG.md 查看這段期間範本改了什麼');

  console.log(`\n＋ 範本有、專案沒有（${missing.length}）：可以直接複製（再跑一次 install 只會補這些）`);
  missing.forEach((f) => console.log(`  + ${f}`));
  console.log(`\n≠ 內容不同（${changed.length}）：專案填寫 / 客製過，或範本有更新 → 逐一比對後手動合併，以專案現有內容為準`);
  changed.forEach((f) => console.log(`  ≠ ${f}`));
  console.log(`\n＝ 內容相同：${same} 個`);
  if (changed.length) console.log(`\n看某個檔案的內容差異：node install.mjs ${target} --diff ${changed[0]}`);
  if (projectVersion && projectVersion !== TEMPLATE_VERSION) console.log(`\n要自動合併：node ${path.join(HERE, 'install.mjs')} ${target} --update --dry-run（三方合併，只換掉專案沒改過的檔案）`);
  console.log(`\n手動合併完成後，把專案的 ${VERSION_FILE} 改成 ${TEMPLATE_VERSION ?? '範本版本'}，再跑 node scripts/sync-cursor-rules.mjs。`);
}

/** 顯示指定檔案「範本 → 專案」的內容差異（用 git diff --no-index，不需要安裝套件；忽略 CRLF 差異） */
function showContentDiff(files: string[]) {
  printSource('範本：');
  console.log(`專案：${TARGET}\n（- 是範本的內容，+ 是專案的內容）`);
  // 範本內容可能來自 git tag，先寫到暫存資料夾才能給 git diff 比
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-diff-'));
  try {
    for (const rel of files) {
      console.log(`\n──── ${rel} ────`);
      const entry = sources.get(rel);
      const dest = path.join(TARGET, rel);
      if (!entry) {
        console.log('範本沒有這個檔案');
        continue;
      }
      if (!fs.existsSync(dest)) {
        console.log('專案沒有這個檔案（可以直接複製）');
        continue;
      }
      // rel 一定是範本裡的路徑（上面已檢查），不會寫到暫存資料夾外面
      const src = path.join(tmp, 'template', ...rel.split('/'));
      fs.mkdirSync(path.dirname(src), { recursive: true });
      fs.writeFileSync(src, entry.content);
      const r = spawnSync('git', ['diff', '--no-index', '--no-color', '--ignore-cr-at-eol', '--', src, dest], { encoding: 'utf8' });
      if (r.error) {
        console.log(`無法執行 git diff（需要安裝 git）：${r.error.message}`);
        continue;
      }
      console.log(r.status === 0 ? '內容相同' : r.stdout.trimEnd());
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
