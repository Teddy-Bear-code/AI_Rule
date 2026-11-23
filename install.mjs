#!/usr/bin/env node
/**
 * 把 template/ 的通用 AI 規則複製到目標專案。
 *
 * 用法：
 *   node install.mjs <目標專案路徑> --dry-run   先看會複製哪些檔案（不寫檔）
 *   node install.mjs <目標專案路徑>             實際複製
 *   node install.mjs <目標專案路徑> --diff      比較專案與範本的差異（不寫檔；範本更新後用來決定要合併什麼）
 *   node install.mjs <目標專案路徑> --diff <檔案...>   顯示這些檔案「範本 → 專案」的內容差異
 *
 * 安全性：目標已存在的檔案一律「不覆蓋」，只列出來讓你手動合併。
 * 版本：範本版本寫在 template/.claude/TEMPLATE_VERSION，安裝時一起複製，之後可用 --diff 看專案落後多少。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(HERE, 'template');
const VERSION_FILE = '.claude/TEMPLATE_VERSION';
const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const DIFF = args.includes('--diff');
const target = args.find((a) => !a.startsWith('--'));

if (!target) {
  console.error('用法：node install.mjs <目標專案路徑> [--dry-run | --diff [檔案...]]');
  process.exit(1);
}
const TARGET = path.resolve(target);
if (!fs.existsSync(TARGET) || !fs.statSync(TARGET).isDirectory()) {
  console.error(`✗ 目標資料夾不存在：${TARGET}`);
  process.exit(1);
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = path.join(dir, ent.name);
    return ent.isDirectory() ? walk(full) : [full];
  });
}

const toPosix = (p) => p.split(path.sep).join('/');
const readVersion = (root) => {
  try {
    return fs.readFileSync(path.join(root, VERSION_FILE), 'utf8').trim();
  } catch {
    return null;
  }
};
const TEMPLATE_VERSION = readVersion(TEMPLATE);
const templateFiles = walk(TEMPLATE).map((f) => toPosix(path.relative(TEMPLATE, f)));

if (DIFF) {
  runDiff();
  process.exit(0);
}

// 已存在而沒被覆蓋時，會讓範本功能失效的檔案 → 額外說明影響與要合併什麼
const MERGE_HINTS = {
  '.claude/settings.json':
    'hooks（機密攔截、危險操作先詢問、開工時檢查遠端、改完規則自動同步）與 permissions（危險指令要確認、禁讀機密檔）沒有註冊 → 請把範本的 hooks / permissions 區塊合併進去',
  'CLAUDE.md': '最高原則、FORBIDDEN、踩坑回饋等章節沒有加入 → 請對照範本合併',
  'scripts/sync-cursor-rules.mjs': '仍是舊版同步腳本（可能沒有手動修改保護、大小檢查）→ 請比對後換成範本版本',
  'scripts/git-hooks/pre-commit': 'commit 時的機密掃描與同步檢查可能不同 → 請比對後合併',
  'scripts/git-hooks/commit-msg': 'commit message 的 AI 署名檢查可能沒有 → 請比對後合併',
  'AGENTS.md': 'Cursor 的同步說明沒有加入 → 請對照範本合併',
};

const copied = [];
const skipped = [];
for (const rel of templateFiles) {
  const dest = path.join(TARGET, rel);
  if (fs.existsSync(dest)) {
    skipped.push(rel);
    continue;
  }
  if (!DRY_RUN) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(TEMPLATE, rel), dest);
  }
  copied.push(rel);
}

const verb = DRY_RUN ? '將複製' : '已複製';
console.log(`目標：${TARGET}${DRY_RUN ? '（dry-run，沒有寫入任何檔案）' : ''}`);
console.log(`範本版本：${TEMPLATE_VERSION ?? '未知'}\n`);
console.log(`✓ ${verb} ${copied.length} 個檔案`);
copied.forEach((f) => console.log(`  + ${f}`));
if (skipped.length) {
  console.log(`\n⚠ ${skipped.length} 個檔案已存在，未覆蓋（請手動對照 template/ 合併）：`);
  skipped.forEach((f) => console.log(`  = ${f}`));
  const hints = skipped.filter((f) => MERGE_HINTS[f]);
  if (hints.length) {
    console.log('\n⚠ 以下檔案沒有覆蓋，會影響範本功能，請優先處理：');
    hints.forEach((f) => console.log(`  - ${f}：${MERGE_HINTS[f]}`));
  }
}
if (!DRY_RUN) {
  console.log('\n下一步（詳見 README.md「Quick Start」）：');
  console.log(`  1. 搜尋【填寫 並逐一填完（範例見 ${path.join(HERE, 'examples', 'fill-in-example.md')}）、刪掉用不到的規則檔`);
  console.log('  2. 依專案目錄調整 .claude/rules/*.md 的 paths');
  console.log('  3. node scripts/sync-cursor-rules.mjs');
  console.log('  4. git config core.hooksPath scripts/git-hooks（啟用 pre-commit、commit-msg）');
  console.log('  5. 把 tmp/ 加進 .gitignore（mockup 用）');
}

/** 比較專案與範本：哪些檔案範本有專案沒有、哪些內容不同。不寫任何檔案 */
function runDiff() {
  const files = args.filter((a) => !a.startsWith('--')).slice(1).map(toPosix);
  if (files.length) return showContentDiff(files);
  const normalize = (file) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const missing = [];
  const changed = [];
  let same = 0;
  // .cursor/ 由 sync 腳本從 .claude/ 產生，比較來源就夠了
  for (const rel of templateFiles.filter((f) => !f.startsWith('.cursor/'))) {
    const dest = path.join(TARGET, rel);
    if (!fs.existsSync(dest)) missing.push(rel);
    else if (normalize(dest) !== normalize(path.join(TEMPLATE, rel))) changed.push(rel);
    else same += 1;
  }

  const projectVersion = readVersion(TARGET);
  console.log(`目標：${TARGET}（--diff，沒有寫入任何檔案）`);
  console.log(`範本版本：${TEMPLATE_VERSION ?? '未知'}`);
  console.log(`專案版本：${projectVersion ?? '沒有版本標記（在加入版本標記之前安裝，或沒有安裝過）'}`);
  if (projectVersion && projectVersion === TEMPLATE_VERSION) console.log('✓ 版本相同');
  else console.log('→ 依 CHANGELOG.md 查看這段期間範本改了什麼');

  console.log(`\n＋ 範本有、專案沒有（${missing.length}）：可以直接複製（再跑一次 install 只會補這些）`);
  missing.forEach((f) => console.log(`  + ${f}`));
  console.log(`\n≠ 內容不同（${changed.length}）：專案填寫 / 客製過，或範本有更新 → 逐一比對後手動合併，以專案現有內容為準`);
  changed.forEach((f) => console.log(`  ≠ ${f}`));
  console.log(`\n＝ 內容相同：${same} 個`);
  if (changed.length) console.log(`\n看某個檔案的內容差異：node install.mjs ${target} --diff ${changed[0]}`);
  console.log(`\n合併完成後，把專案的 ${VERSION_FILE} 改成 ${TEMPLATE_VERSION ?? '範本版本'}，再跑 node scripts/sync-cursor-rules.mjs。`);
}

/** 顯示指定檔案「範本 → 專案」的內容差異（用 git diff --no-index，不需要安裝套件；忽略 CRLF 差異） */
function showContentDiff(files) {
  console.log(`範本：${TEMPLATE}\n專案：${TARGET}\n（- 是範本的內容，+ 是專案的內容）`);
  for (const rel of files) {
    console.log(`\n──── ${rel} ────`);
    const src = path.join(TEMPLATE, rel);
    const dest = path.join(TARGET, rel);
    if (!fs.existsSync(src)) {
      console.log('範本沒有這個檔案');
      continue;
    }
    if (!fs.existsSync(dest)) {
      console.log('專案沒有這個檔案（可以直接複製）');
      continue;
    }
    const r = spawnSync('git', ['diff', '--no-index', '--no-color', '--ignore-cr-at-eol', '--', src, dest], { encoding: 'utf8' });
    if (r.error) {
      console.log(`無法執行 git diff（需要安裝 git）：${r.error.message}`);
      continue;
    }
    console.log(r.status === 0 ? '內容相同' : r.stdout.trimEnd());
  }
}
