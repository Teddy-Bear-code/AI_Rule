#!/usr/bin/env node
/**
 * 把 template/ 的通用 AI 規則複製到目標專案。
 *
 * 用法：
 *   node install.mjs <目標專案路徑> --dry-run   先看會複製哪些檔案（不寫檔）
 *   node install.mjs <目標專案路徑>             實際複製
 *
 * 安全性：目標已存在的檔案一律「不覆蓋」，只列出來讓你手動合併。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.join(HERE, 'template');
const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const target = args.find((a) => !a.startsWith('--'));

if (!target) {
  console.error('用法：node install.mjs <目標專案路徑> [--dry-run]');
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

// 已存在而沒被覆蓋時，會讓範本功能失效的檔案 → 額外說明影響與要合併什麼
const MERGE_HINTS = {
  '.claude/settings.json': 'hooks（機密攔截、改完規則自動同步）與 permissions（危險指令要確認、禁讀 .env）沒有註冊 → 請把範本的 hooks / permissions 區塊合併進去',
  'CLAUDE.md': '最高原則、FORBIDDEN、踩坑回饋等章節沒有加入 → 請對照範本合併',
  'scripts/sync-cursor-rules.mjs': '仍是舊版同步腳本（可能沒有手動修改保護、大小檢查）→ 請比對後換成範本版本',
  'scripts/git-hooks/pre-commit': 'commit 時的同步檢查可能不同 → 請比對後合併',
  'AGENTS.md': 'Cursor 的同步說明沒有加入 → 請對照範本合併',
};

const copied = [];
const skipped = [];
for (const src of walk(TEMPLATE)) {
  const rel = path.relative(TEMPLATE, src);
  const dest = path.join(TARGET, rel);
  if (fs.existsSync(dest)) {
    skipped.push(rel);
    continue;
  }
  if (!DRY_RUN) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  copied.push(rel);
}

const verb = DRY_RUN ? '將複製' : '已複製';
console.log(`目標：${TARGET}${DRY_RUN ? '（dry-run，沒有寫入任何檔案）' : ''}\n`);
console.log(`✓ ${verb} ${copied.length} 個檔案`);
copied.forEach((f) => console.log(`  + ${f}`));
if (skipped.length) {
  console.log(`\n⚠ ${skipped.length} 個檔案已存在，未覆蓋（請手動對照 template/ 合併）：`);
  skipped.forEach((f) => console.log(`  = ${f}`));
  const hints = skipped.map((f) => [f.split(path.sep).join('/'), f]).filter(([p]) => MERGE_HINTS[p]);
  if (hints.length) {
    console.log('\n⚠ 以下檔案沒有覆蓋，會影響範本功能，請優先處理：');
    hints.forEach(([p]) => console.log(`  - ${p}：${MERGE_HINTS[p]}`));
  }
}
if (!DRY_RUN) {
  console.log('\n下一步（詳見 README.md「套用到新專案」）：');
  console.log('  1. 搜尋【填寫 並逐一填完、刪掉用不到的規則檔');
  console.log('  2. 依專案目錄調整 .claude/rules/*.md 的 paths');
  console.log('  3. node scripts/sync-cursor-rules.mjs');
  console.log('  4. 把 tmp/ 加進 .gitignore（mockup 用）');
}
